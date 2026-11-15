import { existsSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { Orchestrator } from './orchestrator.mjs';
import { FileMemoryKernel } from './memory-kernel.mjs';
import { DaemonLeaseManager } from './daemon-lease.mjs';
import { RuntimeSupervisor } from './runtime-supervisor.mjs';
import { ControlPermission, ControlPlane, FixedWindowRateLimiter, sanitizeControlStatus, validateControlState } from './control-plane.mjs';
import { DEFAULT_CONTROL_HOST, DEFAULT_CONTROL_PORT, LocalHttpControlAdapter } from './local-control-adapter.mjs';
import { TelegramAdapter, TelegramBotTransport } from './telegram-adapter.mjs';
import { OwnershipWatchdog } from './watchdog.mjs';
import { EventTypes, redactSensitiveData } from './event-journal.mjs';

export const DaemonState = Object.freeze({ STOPPED: 'STOPPED', STARTING: 'STARTING', RUNNING: 'RUNNING', STOPPING: 'STOPPING', FAILED_SAFE: 'FAILED_SAFE' });

export function publicConfigFingerprint(config) {
  const value = {
    schemaVersion: config.controlPlane?.schemaVersion || '1.0.0',
    bind: config.controlPlane?.bind || DEFAULT_CONTROL_HOST,
    port: config.controlPlane?.port || DEFAULT_CONTROL_PORT,
    safeAutoResume: config.controlPlane?.safeAutoResume === true,
    maxCommandHistory: config.controlPlane?.maxCommandHistory || 100,
    telegramEnabled: config.controlPlane?.telegram?.enabled === true
  };
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

export class AutopilotDaemon {
  constructor({ config, repositoryRoot = config?.repositoryRoot || process.cwd(), orchestrator = null, runToEngine = null, memoryKernel = null, supervisor = null, leaseManager = null, controlSecret, httpAdapter = undefined, telegramAdapter = undefined, telegramSecret = null, telegramTransport = null, watchdog = null, daemonId = randomUUID(), now = () => new Date(), timers = { setInterval, clearInterval } } = {}) {
    if (!config || typeof controlSecret !== 'string' || controlSecret.length < 16) throw new AutopilotError('ERR_AUTOPILOT_DAEMON_CONFIG', 'Daemon config and local control secret are required.');
    this.config = config; this.repositoryRoot = resolve(repositoryRoot); this.stateDirectory = config.paths?.stateDirectory || join(this.repositoryRoot, '.trace-autopilot');
    this.memoryKernel = memoryKernel || new FileMemoryKernel({ repositoryRoot: this.repositoryRoot, stateDirectory: this.stateDirectory });
    this.orchestrator = orchestrator || (!runToEngine ? new Orchestrator(config, { repositoryRoot: this.repositoryRoot, memoryKernel: this.memoryKernel }) : null);
    this.runToEngine = runToEngine || this.orchestrator.getRunToEngine();
    this.supervisor = supervisor || new RuntimeSupervisor({
      runToEngine: this.runToEngine,
      workspaceManager: this.runToEngine.workspaceManager,
      safeAutoResume: config.controlPlane?.safeAutoResume === true,
      providerRecovery: (capacity) => Object.values(capacity || {}).some((value) => ['HEALTHY', 'LIMITED', 'LOW', 'UNKNOWN'].includes(typeof value === 'string' ? value : value?.state))
    });
    this.leaseManager = leaseManager || new DaemonLeaseManager({ repositoryRoot: this.repositoryRoot, stateDirectory: this.stateDirectory, heartbeatTimeoutMs: config.controlPlane?.leaseTimeoutMs || 30_000, now });
    this.daemonId = daemonId; this.now = now; this.timers = timers; this.state = DaemonState.STOPPED; this.startedAt = null; this.lastHeartbeat = null; this.heartbeatTimer = null;
    this.stopPromise = new Promise((resolvePromise) => { this.resolveStopped = resolvePromise; });
    const fingerprint = publicConfigFingerprint(config);
    this.controlPlane = new ControlPlane({
      supervisor: this.supervisor, memoryKernel: this.memoryKernel,
      statusProvider: () => this.getStatus(), healthProvider: () => this.health(),
      credentials: [{ secret: controlSecret, permission: ControlPermission.MUTATING, id: 'local-control' }],
      maxCommandHistory: config.controlPlane?.maxCommandHistory || 100,
      rateLimiter: new FixedWindowRateLimiter({ limit: config.controlPlane?.rateLimit?.limit || 60, windowMs: config.controlPlane?.rateLimit?.windowMs || 60_000 }),
      configurationFingerprint: fingerprint
    });
    const httpEnabled = config.controlPlane?.http?.enabled !== false;
    this.httpAdapter = httpAdapter === undefined && httpEnabled
      ? new LocalHttpControlAdapter({ controlPlane: this.controlPlane, credential: controlSecret, host: config.controlPlane?.bind || DEFAULT_CONTROL_HOST, port: config.controlPlane?.port || DEFAULT_CONTROL_PORT, onShutdown: () => this.shutdownGracefully() })
      : httpAdapter || null;
    const telegramConfig = config.controlPlane?.telegram || { enabled: false };
    this.telegramAdapter = telegramAdapter === undefined
      ? new TelegramAdapter({
        enabled: telegramConfig.enabled === true,
        controlPlane: this.controlPlane,
        credential: controlSecret,
        allowedChatIds: telegramConfig.allowedChatIds || [],
        allowedUserIds: telegramConfig.allowedUserIds || [],
        transport: telegramConfig.enabled === true ? (telegramTransport || new TelegramBotTransport({ botSecret: telegramSecret })) : null,
        eventJournal: this.memoryKernel,
        maxPollAttempts: telegramConfig.maxPollAttempts || 3,
        backoffMs: telegramConfig.backoffMs ?? 250
      })
      : telegramAdapter;
    this.watchdog = watchdog || new OwnershipWatchdog({ repositoryRoot: this.repositoryRoot, memoryKernel: this.memoryKernel });
    this.signalHandlers = new Map();
  }

  _event(eventType, reason = null, details = null) { return this.memoryKernel.appendEvent({ eventType, operationId: this.daemonId, reason, details }); }

  _persistDaemonMetadata() {
    const state = this.memoryKernel.loadState({ initialize: true });
    const controlPlane = state.controlPlane || { schemaVersion: '1.0.0', commands: [] };
    this.memoryKernel.persistState({ ...state, controlPlane: { ...controlPlane, schemaVersion: '1.0.0', configurationFingerprint: this.controlPlane.configurationFingerprint, commands: controlPlane.commands || [], daemon: { daemonId: this.daemonId, state: this.state, startedAt: this.startedAt, lastHeartbeat: this.lastHeartbeat, leaseVersion: this.leaseManager.ownedLease?.leaseVersion || null } } });
  }

  async start() {
    if (this.state !== DaemonState.STOPPED) throw new AutopilotError('ERR_AUTOPILOT_DAEMON_STATE', 'Daemon is not stopped.');
    this.state = DaemonState.STARTING;
    const prior = this.leaseManager.inspect();
    const lease = this.leaseManager.acquire({ daemonId: this.daemonId });
    this.startedAt = lease.startedAt; this.lastHeartbeat = lease.lastHeartbeat;
    try {
      this.controlPlane.initializeDurableState();
      this.supervisor.start();
      const recovery = await this.recover();
      if (this.httpAdapter) await this.httpAdapter.start();
      this.state = DaemonState.RUNNING;
      this._persistDaemonMetadata();
      if (prior.stale) this._event(EventTypes.DAEMON_LEASE_STALE, 'STALE_LEASE_RECOVERED', { previousDaemonId: prior.lease.daemonId });
      this._event(EventTypes.DAEMON_STARTED, null, { recoveryDisposition: recovery.disposition });
      const intervalMs = this.config.controlPlane?.heartbeatIntervalMs || 10_000;
      this.heartbeatTimer = this.timers.setInterval(() => {
        try { this.heartbeat(); this.watchdog.check(); this.telegramAdapter?.pollOnce?.().catch(() => {}); }
        catch { this.state = DaemonState.FAILED_SAFE; this.controlPlane.acceptingCommands = false; this.supervisor.acceptingMutations = false; }
      }, intervalMs);
      this.heartbeatTimer?.unref?.();
      return this.getStatus();
    } catch (error) {
      this.state = DaemonState.FAILED_SAFE;
      try { this.leaseManager.release(); } catch {}
      throw error;
    }
  }

  async recover() {
    const result = await this.supervisor.recover();
    const watchdog = this.watchdog.recover();
    this._event(EventTypes.DAEMON_RECOVERED, result.disposition, { resumed: result.resumed, workspaceRecoveries: result.workspaces.length, watchdogRecoveries: watchdog.length });
    return result;
  }

  heartbeat() {
    if (this.state !== DaemonState.RUNNING) throw new AutopilotError('ERR_AUTOPILOT_DAEMON_STATE', 'Heartbeat requires a running daemon.');
    const lease = this.leaseManager.heartbeat(); this.lastHeartbeat = lease.lastHeartbeat; this._persistDaemonMetadata(); return { lastHeartbeat: this.lastHeartbeat, leaseVersion: lease.leaseVersion };
  }

  health() {
    const lease = this.leaseManager.inspect();
    return { status: this.state === DaemonState.RUNNING && lease.healthy ? 'HEALTHY' : 'UNHEALTHY', daemonState: this.state, lease: lease.status, supervisor: this.supervisor.getStatus().stopping ? 'STOPPING' : 'READY' };
  }

  getStatus() {
    const run = this.supervisor.getStatus().run;
    return redactSensitiveData({
      daemon: { daemonId: this.daemonId, state: this.state, uptimeMs: this.startedAt ? Math.max(0, this.now().getTime() - Date.parse(this.startedAt)) : 0, heartbeat: this.lastHeartbeat },
      run: sanitizeControlStatus(run),
      providers: sanitizeControlStatus(run).providers
    });
  }

  installSignalHandlers() {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const handler = () => { this.shutdownGracefully().catch(() => { process.exitCode = 1; }); };
      this.signalHandlers.set(signal, handler); process.once(signal, handler);
    }
  }

  removeSignalHandlers() { for (const [signal, handler] of this.signalHandlers) process.removeListener(signal, handler); this.signalHandlers.clear(); }

  async shutdownGracefully() {
    if ([DaemonState.STOPPING, DaemonState.STOPPED].includes(this.state)) return this.getStatus();
    this.state = DaemonState.STOPPING; this.controlPlane.acceptingCommands = false; this._event(EventTypes.DAEMON_STOPPING);
    if (this.heartbeatTimer) { this.timers.clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
    this.telegramAdapter?.stop?.();
    if (this.httpAdapter) await this.httpAdapter.stop();
    await this.supervisor.shutdownGracefully();
    this.lastHeartbeat = this.now().toISOString(); this._persistDaemonMetadata();
    this.leaseManager.release();
    this.state = DaemonState.STOPPED; this._event(EventTypes.DAEMON_STOPPED); this.removeSignalHandlers(); this.resolveStopped(this.getStatus());
    return this.getStatus();
  }

  stop() { return this.shutdownGracefully(); }
  waitUntilStopped() { return this.stopPromise; }
}

export async function reconcileControlConfiguration({
  config,
  repositoryRoot = config?.repositoryRoot || process.cwd(),
  memoryKernel = null,
  leaseManager = null,
  authorizeReconciliation = false,
  now = () => new Date()
} = {}) {
  if (!authorizeReconciliation) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECONCILIATION_UNAUTHORIZED',
      'Explicit authorization is required to reconcile control-plane configuration. Pass --authorize-config-reconciliation.'
    );
  }

  if (!config || typeof config !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Valid configuration is required for reconciliation.');
  }

  const resolvedRoot = resolve(repositoryRoot);
  const stateDirectory = config.paths?.stateDirectory || join(resolvedRoot, '.trace-autopilot');

  // 1. Daemon active check
  const lm = leaseManager || new DaemonLeaseManager({
    repositoryRoot: resolvedRoot,
    stateDirectory,
    heartbeatTimeoutMs: config.controlPlane?.leaseTimeoutMs || 30_000,
    now
  });
  const leaseInspection = lm.inspect();
  if (leaseInspection.healthy) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_DAEMON_ACTIVE',
      'Cannot reconcile configuration while an autopilot daemon is actively running.'
    );
  }

  // 2. Load state and check in-progress commands
  const kernel = memoryKernel || new FileMemoryKernel({ repositoryRoot: resolvedRoot, stateDirectory });
  const state = kernel.loadState({ initialize: true });
  const control = state.controlPlane || { schemaVersion: '1.0.0', commands: [] };

  const inProgressCommands = (control.commands || []).filter((cmd) => cmd && cmd.status === 'IN_PROGRESS');
  if (inProgressCommands.length > 0) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_COMMAND_IN_PROGRESS',
      `Cannot reconcile configuration while ${inProgressCommands.length} command(s) are in progress.`
    );
  }

  // 3. Check active run states
  if (state.activeOperation !== null && state.activeOperation !== undefined) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RUN_ACTIVE',
      `Cannot reconcile configuration while an orchestrator operation is active (${state.activeOperation.id || 'unidentified'}).`
    );
  }
  if (state.activeOperationId !== null && state.activeOperationId !== undefined) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RUN_ACTIVE',
      `Cannot reconcile configuration while activeOperationId is set (${state.activeOperationId}).`
    );
  }
  const ACTIVE_ORCHESTRATOR_STATES = new Set([
    'PRECHECK', 'READY', 'PLANNING', 'IMPLEMENTING', 'VERIFYING',
    'REVIEWING', 'REPAIRING', 'ESCALATING', 'CHECKPOINTING'
  ]);
  if (ACTIVE_ORCHESTRATOR_STATES.has(state.status)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RUN_ACTIVE',
      `Cannot reconcile configuration while state status is ${state.status}.`
    );
  }

  const ACTIVE_RUN_STATES = new Set([
    'STARTING', 'PLANNING', 'PLAN_READY', 'IMPLEMENTING',
    'VERIFYING', 'REPAIRING', 'REVIEWING', 'ACCEPTING',
    'CHECKPOINTING', 'ADVANCING'
  ]);

  const runToStatePath = join(stateDirectory, 'run-to-state.json');
  if (existsSync(runToStatePath)) {
    try {
      const runStateData = JSON.parse(readFileSync(runToStatePath, 'utf8'));
      if (runStateData && ACTIVE_RUN_STATES.has(runStateData.runState)) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_RUN_ACTIVE',
          `Cannot reconcile configuration while RunToEngine is in active state (${runStateData.runState}).`
        );
      }
    } catch (error) {
      if (error instanceof AutopilotError) throw error;
    }
  }

  // 4. Compute fingerprint and update durable state
  const previousFingerprint = control.configurationFingerprint || null;
  const newFingerprint = publicConfigFingerprint(config);

  const updatedControlPlane = {
    ...control,
    schemaVersion: '1.0.0',
    configurationFingerprint: newFingerprint
  };

  validateControlState(updatedControlPlane, config.controlPlane?.maxCommandHistory || 100);

  const updatedState = {
    ...state,
    controlPlane: updatedControlPlane
  };

  kernel.persistState(updatedState);

  const relativeConfigPath = config.configPath ? relative(resolvedRoot, config.configPath) : null;

  kernel.appendEvent({
    eventType: EventTypes.CONTROL_CONFIG_RECONCILED,
    operationId: null,
    reason: 'OPERATOR_RECONCILIATION',
    details: {
      previousFingerprint,
      newFingerprint,
      configPath: relativeConfigPath
    }
  });

  return {
    status: 'RECONCILED',
    reconciled: true,
    previousFingerprint,
    newFingerprint,
    configPath: relativeConfigPath,
    timestamp: now().toISOString()
  };
}
