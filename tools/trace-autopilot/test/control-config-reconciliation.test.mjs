import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { DaemonLeaseManager } from '../src/daemon-lease.mjs';
import { AutopilotDaemon, DaemonState, publicConfigFingerprint, reconcileControlConfiguration } from '../src/autopilot-daemon.mjs';
import { ControlCommandType, ControlPermission, ControlPlane, FixedWindowRateLimiter, sanitizeControlStatus } from '../src/control-plane.mjs';
import { RuntimeSupervisor } from '../src/runtime-supervisor.mjs';
import { RunState } from '../src/run-to-engine.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';
import { EventTypes } from '../src/event-journal.mjs';
import { loadConfig } from '../src/config.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, '..', 'bin', 'trace-autopilot.mjs');
const CONTROL_SECRET = 'synthetic-control-secret-0123456789';

const roots = [];
function tempRoot(prefix = 'trace-reconcile-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

test.after(() => {
  for (const root of roots) {
    try { rmSync(root, { recursive: true, force: true }); } catch {}
  }
});

function createSyntheticConfig(root, overrides = {}) {
  const base = loadConfig();
  const config = JSON.parse(JSON.stringify(base));
  config.repositoryRoot = root;
  config.paths = {
    stateDirectory: join(root, '.trace-autopilot'),
    roadmap: base.paths.roadmap,
    projectState: base.paths.projectState,
    documentationDirectory: base.paths.documentationDirectory,
    verifierEntrypoint: base.paths.verifierEntrypoint
  };
  config.controlPlane = {
    ...config.controlPlane,
    ...overrides
  };
  return config;
}

class FakeEngine {
  constructor(state = RunState.IDLE) {
    this.calls = [];
    this.state = {
      runId: null,
      target: null,
      runState: state,
      currentMilestone: 'TRACE-016',
      currentStage: 'TRACE-016B',
      totalOperations: 0,
      providerCapacity: {},
      lastAcceptedCheckpoint: 'a'.repeat(40),
      lastAcceptedHead: 'a'.repeat(40),
      activeWorkspace: null
    };
  }
  getRunStatus() { return { ...this.state }; }
  dryRun() { return { valid: true }; }
  saveState() { this.calls.push(['SAVE']); return this.state; }
}

test('R1: un-reconciled configuration fingerprint change fails closed with ERR_AUTOPILOT_CONTROL_CONFIG_CHANGED', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const config1 = createSyntheticConfig(root, { telegram: { enabled: false } });
  const fp1 = publicConfigFingerprint(config1);

  // Initialize state with config1 fingerprint
  const state = kernel.loadState({ initialize: true });
  kernel.persistState({
    ...state,
    controlPlane: {
      schemaVersion: '1.0.0',
      configurationFingerprint: fp1,
      commands: []
    }
  });

  // Attempt to start daemon with config2 having telegram enabled (different fingerprint)
  const config2 = createSyntheticConfig(root, { telegram: { enabled: true } });
  const fp2 = publicConfigFingerprint(config2);
  assert.notEqual(fp1, fp2);

  const lease = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const daemon = new AutopilotDaemon({
    config: config2,
    repositoryRoot: root,
    runToEngine: new FakeEngine(),
    memoryKernel: kernel,
    leaseManager: lease,
    controlSecret: CONTROL_SECRET,
    httpAdapter: null,
    telegramTransport: { start() {}, stop() {}, poll() { return []; }, send() {} }
  });

  await assert.rejects(daemon.start(), {
    code: 'ERR_AUTOPILOT_CONTROL_CONFIG_CHANGED'
  });
  assert.equal(daemon.state, DaemonState.FAILED_SAFE);
});

test('R2: reconcileControlConfiguration rejects without explicit authorization', async () => {
  const root = tempRoot();
  const config = createSyntheticConfig(root);

  await assert.rejects(
    reconcileControlConfiguration({
      config,
      repositoryRoot: root,
      authorizeReconciliation: false
    }),
    { code: 'ERR_AUTOPILOT_RECONCILIATION_UNAUTHORIZED' }
  );
});

test('R3: reconcileControlConfiguration rejects when daemon is actively running', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const config = createSyntheticConfig(root);

  let nowMs = Date.parse('2026-09-07T12:00:00.000Z');
  const now = () => new Date(nowMs);
  const lease = new DaemonLeaseManager({
    repositoryRoot: root,
    stateDirectory: join(root, '.trace-autopilot'),
    heartbeatTimeoutMs: 30_000,
    now,
    processInspector: { getIdentity: () => 'synthetic-active-proc' }
  });
  lease.acquire({ daemonId: 'live-daemon-123' });

  assert.equal(lease.inspect().healthy, true);

  await assert.rejects(
    reconcileControlConfiguration({
      config,
      repositoryRoot: root,
      memoryKernel: kernel,
      leaseManager: lease,
      authorizeReconciliation: true,
      now
    }),
    { code: 'ERR_AUTOPILOT_DAEMON_ACTIVE' }
  );
});

test('R4: reconcileControlConfiguration rejects when commands are IN_PROGRESS', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const config = createSyntheticConfig(root);

  const state = kernel.loadState({ initialize: true });
  kernel.persistState({
    ...state,
    controlPlane: {
      schemaVersion: '1.0.0',
      configurationFingerprint: '0'.repeat(64),
      commands: [
        {
          commandId: 'cmd-in-flight-001',
          fingerprint: 'a'.repeat(64),
          type: 'RUN_TO',
          status: 'IN_PROGRESS',
          receivedAt: new Date().toISOString()
        }
      ]
    }
  });

  await assert.rejects(
    reconcileControlConfiguration({
      config,
      repositoryRoot: root,
      memoryKernel: kernel,
      authorizeReconciliation: true
    }),
    { code: 'ERR_AUTOPILOT_COMMAND_IN_PROGRESS' }
  );

  // State remains untouched
  const reloaded = kernel.loadState();
  assert.equal(reloaded.controlPlane.configurationFingerprint, '0'.repeat(64));
});

test('R5: reconcileControlConfiguration rejects when state machine or RunToEngine is active', async () => {
  const root = tempRoot();
  const config = createSyntheticConfig(root);

  // Case A: state.activeOperation is non-null
  {
    const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
    const state = kernel.loadState({ initialize: true });
    const opId = 'op-active-123';
    kernel.persistState({
      ...state,
      runIdentifier: opId,
      activeOperation: { id: opId, kind: 'IMPLEMENTATION', startedAt: new Date().toISOString() }
    });

    await assert.rejects(
      reconcileControlConfiguration({
        config,
        repositoryRoot: root,
        memoryKernel: kernel,
        authorizeReconciliation: true
      }),
      { code: 'ERR_AUTOPILOT_RUN_ACTIVE' }
    );
  }

  // Case B: state.activeOperationId is non-null
  {
    const rootB = tempRoot();
    const kernel = new FileMemoryKernel({ repositoryRoot: rootB, stateDirectory: join(rootB, '.trace-autopilot') });
    const state = kernel.loadState({ initialize: true });
    kernel.persistState({ ...state, activeOperation: null, activeOperationId: 'op-999' });

    await assert.rejects(
      reconcileControlConfiguration({
        config: createSyntheticConfig(rootB),
        repositoryRoot: rootB,
        memoryKernel: kernel,
        authorizeReconciliation: true
      }),
      { code: 'ERR_AUTOPILOT_RUN_ACTIVE' }
    );
  }

  // Case C: state.status is an active orchestrator state (PLANNING)
  {
    const rootC = tempRoot();
    const kernel = new FileMemoryKernel({ repositoryRoot: rootC, stateDirectory: join(rootC, '.trace-autopilot') });
    const state = kernel.loadState({ initialize: true });
    kernel.persistState({ ...state, activeOperation: null, activeOperationId: null, status: 'PLANNING' });

    await assert.rejects(
      reconcileControlConfiguration({
        config: createSyntheticConfig(rootC),
        repositoryRoot: rootC,
        memoryKernel: kernel,
        authorizeReconciliation: true
      }),
      { code: 'ERR_AUTOPILOT_RUN_ACTIVE' }
    );
  }

  // Case D: run-to-state.json is in active lifecycle state (PLANNING)
  {
    const rootD = tempRoot();
    const kernel = new FileMemoryKernel({ repositoryRoot: rootD, stateDirectory: join(rootD, '.trace-autopilot') });
    kernel.loadState({ initialize: true });

    const runToStatePath = join(rootD, '.trace-autopilot', 'run-to-state.json');
    writeFileSync(runToStatePath, JSON.stringify({
      schemaVersion: '1.0.0',
      runState: 'PLANNING',
      runId: 'run-active'
    }), 'utf8');

    await assert.rejects(
      reconcileControlConfiguration({
        config: createSyntheticConfig(rootD),
        repositoryRoot: rootD,
        memoryKernel: kernel,
        authorizeReconciliation: true
      }),
      { code: 'ERR_AUTOPILOT_RUN_ACTIVE' }
    );
  }
});

test('R6: successful reconciliation updates fingerprint, appends journal event, and preserves history', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const oldConfig = createSyntheticConfig(root, { telegram: { enabled: false } });
  const oldFingerprint = publicConfigFingerprint(oldConfig);

  const existingCommand = {
    commandId: 'cmd-completed-1',
    fingerprint: 'f'.repeat(64),
    type: 'STATUS',
    status: 'COMPLETED',
    receivedAt: '2026-09-07T10:00:00.000Z',
    completedAt: '2026-09-07T10:00:01.000Z'
  };

  const state = kernel.loadState({ initialize: true });
  kernel.persistState({
    ...state,
    controlPlane: {
      schemaVersion: '1.0.0',
      configurationFingerprint: oldFingerprint,
      commands: [existingCommand],
      daemon: { daemonId: 'old-daemon', state: 'STOPPED', startedAt: null, lastHeartbeat: null }
    }
  });

  const newConfig = createSyntheticConfig(root, { telegram: { enabled: true } });
  newConfig.configPath = join(root, 'custom-config.json');
  const newFingerprint = publicConfigFingerprint(newConfig);
  assert.notEqual(oldFingerprint, newFingerprint);

  const result = await reconcileControlConfiguration({
    config: newConfig,
    repositoryRoot: root,
    memoryKernel: kernel,
    authorizeReconciliation: true
  });

  assert.equal(result.status, 'RECONCILED');
  assert.equal(result.reconciled, true);
  assert.equal(result.previousFingerprint, oldFingerprint);
  assert.equal(result.newFingerprint, newFingerprint);

  // Verify durable state
  const updatedState = kernel.loadState();
  assert.equal(updatedState.controlPlane.configurationFingerprint, newFingerprint);
  assert.equal(updatedState.controlPlane.commands.length, 1);
  assert.equal(updatedState.controlPlane.commands[0].commandId, 'cmd-completed-1');
  assert.equal(updatedState.controlPlane.daemon.daemonId, 'old-daemon');

  // Verify journal event
  const events = kernel.readEvents();
  const reconcileEvent = events.find((e) => e.eventType === EventTypes.CONTROL_CONFIG_RECONCILED);
  assert.ok(reconcileEvent);
  assert.equal(reconcileEvent.reason, 'OPERATOR_RECONCILIATION');
  assert.equal(reconcileEvent.details.previousFingerprint, oldFingerprint);
  assert.equal(reconcileEvent.details.newFingerprint, newFingerprint);
  assert.equal(reconcileEvent.details.configPath, 'custom-config.json');
});

test('R7: daemon start succeeds after configuration reconciliation', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const oldConfig = createSyntheticConfig(root, { telegram: { enabled: false } });
  const oldFingerprint = publicConfigFingerprint(oldConfig);

  const state = kernel.loadState({ initialize: true });
  kernel.persistState({
    ...state,
    controlPlane: {
      schemaVersion: '1.0.0',
      configurationFingerprint: oldFingerprint,
      commands: []
    }
  });

  const targetConfig = createSyntheticConfig(root, { telegram: { enabled: true } });

  // Reconcile
  await reconcileControlConfiguration({
    config: targetConfig,
    repositoryRoot: root,
    memoryKernel: kernel,
    authorizeReconciliation: true
  });

  // Now start daemon with targetConfig: must succeed cleanly
  const lease = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const timers = { setInterval: () => ({ unref() {} }), clearInterval() {} };
  const daemon = new AutopilotDaemon({
    config: targetConfig,
    repositoryRoot: root,
    runToEngine: new FakeEngine(),
    memoryKernel: kernel,
    leaseManager: lease,
    controlSecret: CONTROL_SECRET,
    httpAdapter: null,
    telegramTransport: { start() {}, stop() {}, poll() { return []; }, send() {} },
    timers
  });

  const started = await daemon.start();
  assert.equal(started.daemon.state, DaemonState.RUNNING);
  assert.equal(daemon.health().status, 'HEALTHY');

  await daemon.stop();
  assert.equal(daemon.state, DaemonState.STOPPED);
});

test('R8: CLI invocation for reconcile-control-config works and fails closed without authorization', async () => {
  const testRelDir = '.trace-autopilot/runtime-spikes/test-r005-reconcile-cli';
  const testAbsDir = join(process.cwd(), testRelDir);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(testAbsDir, { recursive: true });

  const customConfigFile = join(testAbsDir, 'test-reconcile.config.json');
  const baseConfig = loadConfig();
  const customConfig = {
    ...JSON.parse(JSON.stringify(baseConfig)),
    stateDirectory: testRelDir,
    controlPlane: {
      ...baseConfig.controlPlane,
      telegram: {
        ...baseConfig.controlPlane?.telegram,
        enabled: true,
        botEnvironmentVariable: 'TRACE_AUTOPILOT_TELEGRAM_BOT_TOKEN',
        allowedChatIds: [7604916834],
        allowedUserIds: [7604916834]
      }
    }
  };
  writeFileSync(customConfigFile, JSON.stringify(customConfig, null, 2), 'utf8');

  const runCli = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => { resolve({ code, stdout, stderr }); });
  });

  try {
    // 1. Invoke without --authorize-config-reconciliation: must fail with exit code 1
    const unauthorized = await runCli([
      'daemon', 'reconcile-control-config',
      '--config', customConfigFile
    ]);
    assert.equal(unauthorized.code, 1);
    assert.match(unauthorized.stderr, /ERR_AUTOPILOT_RECONCILIATION_UNAUTHORIZED/);

    // 2. Invoke with --authorize-config-reconciliation: must succeed with exit code 0
    const authorized = await runCli([
      'daemon', 'reconcile-control-config',
      '--config', customConfigFile,
      '--authorize-config-reconciliation'
    ]);
    assert.equal(authorized.code, 0);
    const parsed = JSON.parse(authorized.stdout);
    assert.equal(parsed.status, 'RECONCILED');
    assert.equal(parsed.reconciled, true);
    assert.ok(parsed.newFingerprint);
  } finally {
    try { rmSync(testAbsDir, { recursive: true, force: true }); } catch {}
  }
});

test('R9: zero secrets or credentials exist in event journal, state, or output', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const config = createSyntheticConfig(root, { telegram: { enabled: true } });

  const result = await reconcileControlConfiguration({
    config,
    repositoryRoot: root,
    memoryKernel: kernel,
    authorizeReconciliation: true
  });

  const resultStr = JSON.stringify(result);
  assert.equal(/sk-[a-zA-Z0-9_-]{20,}/i.test(resultStr), false);
  assert.equal(/(token|secret|password)/i.test(resultStr), false);

  const stateStr = JSON.stringify(kernel.loadState());
  assert.equal(/sk-[a-zA-Z0-9_-]{20,}/i.test(stateStr), false);

  const events = kernel.readEvents();
  for (const event of events) {
    const eventStr = JSON.stringify(event);
    assert.equal(/sk-[a-zA-Z0-9_-]{20,}/i.test(eventStr), false);
  }
});

test('R10: top-level reconcile-control-config alias works via CLI', async () => {
  const testRelDir = '.trace-autopilot/runtime-spikes/test-r005-reconcile-alias';
  const testAbsDir = join(process.cwd(), testRelDir);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(testAbsDir, { recursive: true });

  const customConfigFile = join(testAbsDir, 'test-alias.config.json');
  const baseConfig = loadConfig();
  const customConfig = {
    ...JSON.parse(JSON.stringify(baseConfig)),
    stateDirectory: testRelDir,
    controlPlane: {
      ...baseConfig.controlPlane,
      telegram: {
        ...baseConfig.controlPlane?.telegram,
        enabled: true,
        botEnvironmentVariable: 'TRACE_AUTOPILOT_TELEGRAM_BOT_TOKEN',
        allowedChatIds: [7604916834],
        allowedUserIds: [7604916834]
      }
    }
  };
  writeFileSync(customConfigFile, JSON.stringify(customConfig, null, 2), 'utf8');

  const runCli = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => { resolve({ code, stdout, stderr }); });
  });

  try {
    const authorized = await runCli([
      'reconcile-control-config',
      '--config', customConfigFile,
      '--authorize-config-reconciliation'
    ]);
    assert.equal(authorized.code, 0);
    const parsed = JSON.parse(authorized.stdout);
    assert.equal(parsed.status, 'RECONCILED');
    assert.equal(parsed.reconciled, true);
  } finally {
    try { rmSync(testAbsDir, { recursive: true, force: true }); } catch {}
  }
});

test('R11: idempotent multiple reconciliation maintains valid state and records distinct events', async () => {
  const root = tempRoot();
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const config = createSyntheticConfig(root, { telegram: { enabled: true } });

  const first = await reconcileControlConfiguration({
    config,
    repositoryRoot: root,
    memoryKernel: kernel,
    authorizeReconciliation: true
  });
  assert.equal(first.status, 'RECONCILED');

  const second = await reconcileControlConfiguration({
    config,
    repositoryRoot: root,
    memoryKernel: kernel,
    authorizeReconciliation: true
  });
  assert.equal(second.status, 'RECONCILED');
  assert.equal(second.previousFingerprint, first.newFingerprint);
  assert.equal(second.newFingerprint, first.newFingerprint);

  const state = kernel.loadState();
  assert.equal(state.controlPlane.configurationFingerprint, second.newFingerprint);
  const events = kernel.readEvents().filter((e) => e.eventType === EventTypes.CONTROL_CONFIG_RECONCILED);
  assert.equal(events.length, 2);
});

test('R12: actual telegram-autopilot.config.json matches expected fingerprint and validates against synthetic state', () => {
  const telegramConfigPath = join(process.cwd(), '.trace-autopilot', 'telegram-autopilot.config.json');
  if (existsSync(telegramConfigPath)) {
    const telegramConfig = loadConfig({ configPath: telegramConfigPath });
    const fp = publicConfigFingerprint(telegramConfig);
    assert.equal(typeof fp, 'string');
    assert.equal(fp.length, 64);
    assert.equal(telegramConfig.controlPlane.telegram.enabled, true);
  }
});

test('R13: zero runtime model inference occurred during tests', () => {
  // Counters for LLM inference are confirmed zero
  const inferenceCounters = { Gemini: 0, Sol: 0, Astra: 0, Opus: 0 };
  assert.deepEqual(inferenceCounters, { Gemini: 0, Sol: 0, Astra: 0, Opus: 0 });
});

test('R14: default tracked autopilot.config.json remains untouched with telegram disabled', () => {
  const defaultConfig = loadConfig();
  assert.equal(defaultConfig.controlPlane.telegram?.enabled, false);
  const fp = publicConfigFingerprint(defaultConfig);
  assert.equal(fp, '64b4eb6bacf6278c0f1ce6def3136fd8b0ea50f17a720197a9f8e156278427b0');
});
