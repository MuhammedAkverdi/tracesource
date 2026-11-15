import { createHash, timingSafeEqual } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { EventTypes, redactSensitiveData } from './event-journal.mjs';

export const CONTROL_COMMAND_SCHEMA_VERSION = '1.0.0';
export const ControlCommandType = Object.freeze({
  STATUS: 'STATUS', HEALTH: 'HEALTH', RUN_TO: 'RUN_TO', PAUSE: 'PAUSE', RESUME: 'RESUME', CANCEL: 'CANCEL',
  CURRENT_RUN: 'CURRENT_RUN', PROVIDERS: 'PROVIDERS', LAST_FAILURE: 'LAST_FAILURE', LAST_CHECKPOINT: 'LAST_CHECKPOINT',
  RECENT_EVENTS: 'RECENT_EVENTS'
});
export const ControlPermission = Object.freeze({ READ: 'READ', MUTATING: 'MUTATING' });
const MUTATING_COMMANDS = new Set([ControlCommandType.RUN_TO, ControlCommandType.PAUSE, ControlCommandType.RESUME, ControlCommandType.CANCEL]);
const ALLOWED_PROVIDER_STATES = new Set(['HEALTHY', 'LIMITED', 'LOW', 'EXHAUSTED', 'RATE_LIMITED', 'COOLDOWN', 'UNAVAILABLE', 'UNKNOWN']);

function exactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join('|') !== [...keys].sort().join('|')) {
    throw new AutopilotError('ERR_AUTOPILOT_CONTROL_SCHEMA', `${label} contains missing or unknown fields.`);
  }
}

export function validateControlCommand(command) {
  exactKeys(command, ['schemaVersion', 'commandId', 'type', 'arguments'], 'Control command');
  if (command.schemaVersion !== CONTROL_COMMAND_SCHEMA_VERSION) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_SCHEMA', 'Unsupported control command schemaVersion.');
  if (typeof command.commandId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(command.commandId)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONTROL_SCHEMA', 'commandId is invalid.');
  }
  if (!Object.values(ControlCommandType).includes(command.type)) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_COMMAND', 'Unknown control command type.');
  if (command.type === ControlCommandType.RUN_TO) {
    exactKeys(command.arguments, ['target'], 'RUN_TO arguments');
    if (typeof command.arguments.target !== 'string' || !/^TRACE-\d{3}(?:[A-Z])?$/u.test(command.arguments.target)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTROL_TARGET', 'RUN_TO target is invalid.');
    }
  } else if (command.type === ControlCommandType.RECENT_EVENTS) {
    const keys = Object.keys(command.arguments || {});
    if (keys.some((key) => key !== 'limit') || (command.arguments.limit !== undefined && (!Number.isInteger(command.arguments.limit) || command.arguments.limit < 1 || command.arguments.limit > 50))) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTROL_SCHEMA', 'RECENT_EVENTS arguments are invalid.');
    }
  } else {
    exactKeys(command.arguments, [], `${command.type} arguments`);
  }
  return command;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  return value;
}

export function computeCommandFingerprint(command) {
  return createHash('sha256').update(JSON.stringify(canonicalize({ schemaVersion: command.schemaVersion, type: command.type, arguments: command.arguments })), 'utf8').digest('hex');
}

function secretDigest(value) { return createHash('sha256').update(String(value), 'utf8').digest(); }

export class FixedWindowRateLimiter {
  constructor({ limit = 60, windowMs = 60_000, now = () => Date.now() } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowMs) || windowMs < 1) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_RATE_LIMIT', 'Rate limit configuration is invalid.');
    this.limit = limit; this.windowMs = windowMs; this.now = now; this.buckets = new Map();
  }
  consume(key = 'anonymous') {
    const current = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket || current - bucket.startedAt >= this.windowMs) bucket = { startedAt: current, count: 0 };
    bucket.count += 1; this.buckets.set(key, bucket);
    if (bucket.count > this.limit) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_RATE_LIMIT', 'Control command rate limit exceeded.');
    return { remaining: Math.max(0, this.limit - bucket.count), resetAt: new Date(bucket.startedAt + this.windowMs).toISOString() };
  }
}

export function validateControlState(control, maxHistory = 100) {
  const candidate = control || { schemaVersion: CONTROL_COMMAND_SCHEMA_VERSION, commands: [] };
  if (candidate.schemaVersion !== CONTROL_COMMAND_SCHEMA_VERSION || !Array.isArray(candidate.commands) || candidate.commands.length > maxHistory) {
    throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Durable control state is malformed or exceeds its bound.');
  }
  for (const record of candidate.commands) {
    if (!record || typeof record.commandId !== 'string' || !/^[a-f0-9]{64}$/u.test(record.fingerprint)
      || !['IN_PROGRESS', 'COMPLETED', 'REJECTED'].includes(record.status) || Number.isNaN(Date.parse(record.receivedAt))) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Durable command record is malformed.');
    }
  }
  if (candidate.configurationFingerprint !== undefined && !/^[a-f0-9]{64}$/u.test(candidate.configurationFingerprint)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Control configuration fingerprint is malformed.');
  }
  if (candidate.daemon !== undefined) {
    const daemon = candidate.daemon;
    if (!daemon || typeof daemon.daemonId !== 'string' || typeof daemon.state !== 'string'
      || (daemon.startedAt !== null && Number.isNaN(Date.parse(daemon.startedAt)))
      || (daemon.lastHeartbeat !== null && Number.isNaN(Date.parse(daemon.lastHeartbeat)))) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Durable daemon metadata is malformed.');
    }
  }
  if (candidate.ownedProcesses !== undefined) {
    if (!Array.isArray(candidate.ownedProcesses) || candidate.ownedProcesses.length > 32) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Owned process history is malformed or unbounded.');
    for (const record of candidate.ownedProcesses) {
      if (!record || !Number.isInteger(record.pid) || record.pid <= 0 || typeof record.processIdentity !== 'string'
        || !/^[a-f0-9]{64}$/u.test(record.repositoryIdentity) || typeof record.workspaceId !== 'string'
        || typeof record.operationId !== 'string' || Number.isNaN(Date.parse(record.timeoutAt)) || typeof record.status !== 'string') {
        throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Owned process metadata is malformed.');
      }
    }
  }
  return candidate;
}

export function sanitizeProviderCapacity(capacity = {}) {
  const result = {};
  for (const [profile, value] of Object.entries(capacity || {})) {
    const state = typeof value === 'string' ? value : value?.state;
    result[profile] = ALLOWED_PROVIDER_STATES.has(state) ? state : 'UNKNOWN';
  }
  return result;
}

export function sanitizeControlStatus(status = {}) {
  const run = status.run || status;
  return redactSensitiveData({
    runId: run.runId ?? null,
    target: run.target ?? null,
    currentMilestone: run.currentMilestone ?? null,
    currentStage: run.currentStage ?? null,
    runState: run.runState ?? null,
    attempt: run.attempt ?? run.totalOperations ?? 0,
    selectedDeveloper: run.activeDeveloper?.profile || run.activeDeveloper || run.selectedDeveloper || null,
    selectedReviewer: run.activeReviewer?.profile || run.activeReviewer || run.selectedReviewer || null,
    workspaceId: run.activeWorkspace || run.workspaceId || null,
    lastCheckpoint: run.lastAcceptedCheckpoint || null,
    nextAction: run.nextLegalAction || null,
    providers: run.providers ? sanitizeProviderCapacity(run.providers) : sanitizeProviderCapacity(run.providerCapacity)
  });
}

export function sanitizeSystemStatus(status = {}) {
  if (!status.daemon) return sanitizeControlStatus(status);
  const run = sanitizeControlStatus(status.run || {});
  return {
    daemon: {
      daemonId: typeof status.daemon.daemonId === 'string' ? status.daemon.daemonId : null,
      state: typeof status.daemon.state === 'string' ? status.daemon.state : 'UNKNOWN',
      uptimeMs: Number.isFinite(status.daemon.uptimeMs) ? Math.max(0, status.daemon.uptimeMs) : 0,
      heartbeat: typeof status.daemon.heartbeat === 'string' ? status.daemon.heartbeat : null
    },
    run,
    providers: run.providers
  };
}

function sanitizeCommandResult(type, result) {
  if (type === ControlCommandType.STATUS) return sanitizeSystemStatus(result);
  if ([ControlCommandType.CURRENT_RUN, ControlCommandType.RUN_TO, ControlCommandType.PAUSE, ControlCommandType.RESUME, ControlCommandType.CANCEL].includes(type)) return sanitizeControlStatus(result);
  if (type === ControlCommandType.PROVIDERS) return sanitizeProviderCapacity(result);
  if (type === ControlCommandType.HEALTH) return {
    status: typeof result?.status === 'string' ? result.status : 'UNKNOWN',
    daemonState: typeof result?.daemonState === 'string' ? result.daemonState : undefined,
    lease: typeof result?.lease === 'string' ? result.lease : undefined,
    supervisor: typeof result?.supervisor === 'string' ? result.supervisor : undefined
  };
  if (type === ControlCommandType.LAST_FAILURE) return { classification: typeof result?.classification === 'string' ? result.classification : null, fingerprint: /^[a-f0-9]{64}$/u.test(result?.fingerprint || '') ? result.fingerprint : null };
  if (type === ControlCommandType.LAST_CHECKPOINT) return { checkpoint: /^[a-f0-9]{40}$/u.test(result?.checkpoint || '') ? result.checkpoint : null };
  if (type === ControlCommandType.RECENT_EVENTS) return (Array.isArray(result) ? result : []).slice(-50).map((event) => ({
    sequence: Number.isInteger(event?.sequence) ? event.sequence : null,
    eventType: typeof event?.eventType === 'string' ? event.eventType : 'UNKNOWN',
    timestamp: typeof event?.timestamp === 'string' ? event.timestamp : null,
    milestone: typeof event?.milestone === 'string' ? event.milestone : null,
    stage: typeof event?.stage === 'string' ? event.stage : null,
    target: typeof event?.target === 'string' ? event.target : null,
    runId: typeof event?.runId === 'string' ? event.runId : null
  }));
  throw new AutopilotError('ERR_AUTOPILOT_CONTROL_COMMAND', 'Unknown result command type.');
}

export class ControlPlane {
  constructor({ supervisor, memoryKernel, eventJournal = null, statusProvider = null, healthProvider = null, credentials = [], maxCommandHistory = 100, rateLimiter = new FixedWindowRateLimiter(), configurationFingerprint = null } = {}) {
    if (!supervisor || !memoryKernel) throw new AutopilotError('ERR_AUTOPILOT_CONTROL', 'supervisor and memoryKernel are required.');
    if (!Number.isInteger(maxCommandHistory) || maxCommandHistory < 1 || maxCommandHistory > 1000) throw new AutopilotError('ERR_AUTOPILOT_CONTROL', 'maxCommandHistory is invalid.');
    this.supervisor = supervisor; this.memoryKernel = memoryKernel; this.eventJournal = eventJournal || memoryKernel;
    this.statusProvider = statusProvider || (() => supervisor.getStatus());
    this.healthProvider = healthProvider || (() => ({ status: 'HEALTHY' }));
    this.maxCommandHistory = maxCommandHistory; this.rateLimiter = rateLimiter;
    this.credentials = credentials.map((entry) => {
      if (!entry || typeof entry.secret !== 'string' || entry.secret.length < 16 || !Object.values(ControlPermission).includes(entry.permission)) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_AUTH', 'Control credential configuration is invalid.');
      return { digest: secretDigest(entry.secret), permission: entry.permission, id: entry.id || createHash('sha256').update(entry.secret).digest('hex').slice(0, 16) };
    });
    this.configurationFingerprint = configurationFingerprint || createHash('sha256').update(JSON.stringify({ maxCommandHistory, credentialCount: this.credentials.length })).digest('hex');
    this.admissionRateLimiter = new FixedWindowRateLimiter({ limit: Math.max(20, (rateLimiter.limit || 60) * 2), windowMs: rateLimiter.windowMs || 60_000 });
    this.acceptingCommands = true;
  }

  authenticate(secret) {
    if (typeof secret !== 'string' || secret.length > 4096) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_AUTH', 'Control authentication is required.');
    const presented = secretDigest(secret);
    let match = null;
    for (const credential of this.credentials) if (timingSafeEqual(presented, credential.digest)) match = credential;
    if (!match) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_AUTH', 'Control authentication failed.');
    return match;
  }

  _loadControl() {
    const state = this.memoryKernel.loadState({ initialize: true });
    const control = validateControlState(state.controlPlane, this.maxCommandHistory);
    if (control.configurationFingerprint && control.configurationFingerprint !== this.configurationFingerprint) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTROL_CONFIG_CHANGED', 'Control-plane configuration changed and requires explicit operator reconciliation.');
    }
    return { state, control };
  }

  _persistControl(state, control) {
    const inProgress = control.commands.filter((item) => item.status === 'IN_PROGRESS');
    if (inProgress.length > this.maxCommandHistory) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Too many unresolved control commands to preserve safely.');
    const retainedIds = new Set(inProgress.map((item) => item.commandId));
    const completed = control.commands.filter((item) => !retainedIds.has(item.commandId)).slice(-(this.maxCommandHistory - inProgress.length));
    const bounded = { ...control, schemaVersion: CONTROL_COMMAND_SCHEMA_VERSION, configurationFingerprint: this.configurationFingerprint, commands: [...completed, ...inProgress].sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt) || a.commandId.localeCompare(b.commandId)) };
    validateControlState(bounded, this.maxCommandHistory);
    this.memoryKernel.persistState({ ...state, controlPlane: bounded });
    return bounded;
  }

  initializeDurableState() {
    const { state, control } = this._loadControl();
    return this._persistControl(state, control);
  }

  _journal(eventType, command, reason = null) {
    const operationId = typeof command?.commandId === 'string' && command.commandId.length <= 128 ? command.commandId : null;
    const commandType = Object.values(ControlCommandType).includes(command?.type) ? command.type : 'INVALID';
    this.eventJournal.appendEvent({ eventType, operationId, reason, details: command ? { commandType } : undefined });
  }

  async submit(rawCommand, { credential } = {}) {
    this.admissionRateLimiter.consume('all-requests');
    let command;
    try { command = validateControlCommand(rawCommand); }
    catch (error) { this._journal(EventTypes.CONTROL_COMMAND_REJECTED, rawCommand && typeof rawCommand === 'object' ? { commandId: rawCommand.commandId, type: rawCommand.type } : null, error.code || 'INVALID'); throw error; }
    if (!this.acceptingCommands && MUTATING_COMMANDS.has(command.type)) throw new AutopilotError('ERR_AUTOPILOT_DAEMON_STOPPING', 'Mutation commands are not accepted during shutdown.');
    const principal = this.authenticate(credential);
    this.rateLimiter.consume(principal.id);
    if (MUTATING_COMMANDS.has(command.type) && principal.permission !== ControlPermission.MUTATING) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_FORBIDDEN', 'Mutation permission is required.');
    this._journal(EventTypes.CONTROL_COMMAND_RECEIVED, command);
    const fingerprint = computeCommandFingerprint(command);
    let { state, control } = this._loadControl();
    const previous = control.commands.find((record) => record.commandId === command.commandId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        this._journal(EventTypes.CONTROL_COMMAND_REJECTED, command, 'COMMAND_ID_CONFLICT');
        throw new AutopilotError('COMMAND_ID_CONFLICT', 'commandId was already used with a different semantic payload.');
      }
      if (previous.status === 'COMPLETED') return sanitizeCommandResult(command.type, previous.result);
      if (previous.status === 'REJECTED') throw new AutopilotError(previous.errorCode || 'ERR_AUTOPILOT_CONTROL_REJECTED', 'The command previously failed.');
      const recovered = this._recoverInProgress(command);
      if (recovered !== null) {
        previous.status = 'COMPLETED'; previous.result = sanitizeCommandResult(command.type, recovered); previous.completedAt = new Date().toISOString();
        this._persistControl(state, control); return previous.result;
      }
      throw new AutopilotError('ERR_AUTOPILOT_COMMAND_IN_PROGRESS', 'The command is durably in progress and cannot be safely repeated yet.');
    }
    const record = { commandId: command.commandId, fingerprint, type: command.type, status: 'IN_PROGRESS', receivedAt: new Date().toISOString() };
    control.commands.push(record);
    control = this._persistControl(state, control);
    try {
      const result = sanitizeCommandResult(command.type, await this._dispatch(command));
      ({ state, control } = this._loadControl());
      const durable = control.commands.find((item) => item.commandId === command.commandId);
      if (!durable || durable.fingerprint !== fingerprint) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_STATE', 'Command reservation was lost.');
      durable.status = 'COMPLETED'; durable.result = result; durable.completedAt = new Date().toISOString();
      this._persistControl(state, control);
      this._journal(EventTypes.CONTROL_COMMAND_ACCEPTED, command);
      return result;
    } catch (error) {
      ({ state, control } = this._loadControl());
      const durable = control.commands.find((item) => item.commandId === command.commandId);
      if (durable) { durable.status = 'REJECTED'; durable.errorCode = error.code || 'ERR_AUTOPILOT_CONTROL'; durable.completedAt = new Date().toISOString(); this._persistControl(state, control); }
      this._journal(EventTypes.CONTROL_COMMAND_REJECTED, command, error.code || 'FAILED');
      throw error;
    }
  }

  _recoverInProgress(command) {
    const status = this.supervisor.getStatus().run || this.supervisor.getStatus();
    if (command.type === ControlCommandType.RUN_TO && status.target === command.arguments.target && status.runId) return sanitizeControlStatus(status);
    if (command.type === ControlCommandType.PAUSE && status.runState === 'PAUSED_MANUAL') return sanitizeControlStatus(status);
    if (command.type === ControlCommandType.CANCEL && status.runState === 'CANCELLED') return sanitizeControlStatus(status);
    if (command.type === ControlCommandType.RESUME && !['PAUSED_MANUAL', 'PAUSED_PROVIDER_CAPACITY'].includes(status.runState)) return sanitizeControlStatus(status);
    return null;
  }

  async _dispatch(command) {
    switch (command.type) {
      case ControlCommandType.STATUS: return sanitizeSystemStatus(await this.statusProvider());
      case ControlCommandType.HEALTH: return redactSensitiveData(await this.healthProvider());
      case ControlCommandType.CURRENT_RUN: return sanitizeControlStatus(this.supervisor.getStatus());
      case ControlCommandType.PROVIDERS: return sanitizeProviderCapacity((this.supervisor.getStatus().run || {}).providerCapacity);
      case ControlCommandType.LAST_FAILURE: {
        const run = this.supervisor.getStatus().run || {}; return { classification: run.pauseReason || null, fingerprint: run.failureFingerprint || null };
      }
      case ControlCommandType.LAST_CHECKPOINT: return { checkpoint: (this.supervisor.getStatus().run || {}).lastAcceptedCheckpoint || null };
      case ControlCommandType.RECENT_EVENTS: return this.memoryKernel.readEvents({ limit: command.arguments.limit || 20 }).slice(-(command.arguments.limit || 20)).map((event) => redactSensitiveData(event));
      case ControlCommandType.RUN_TO:
        this.supervisor.runToEngine?.dryRun?.(command.arguments.target);
        return sanitizeControlStatus(await this.supervisor.runTo(command.arguments.target));
      case ControlCommandType.PAUSE: return sanitizeControlStatus(this.supervisor.pause());
      case ControlCommandType.RESUME: return sanitizeControlStatus(this.supervisor.resume());
      case ControlCommandType.CANCEL: return sanitizeControlStatus(this.supervisor.cancel());
      default: throw new AutopilotError('ERR_AUTOPILOT_CONTROL_COMMAND', 'Unknown control command type.');
    }
  }
}
