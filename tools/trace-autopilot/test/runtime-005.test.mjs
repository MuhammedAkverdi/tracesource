import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DaemonLeaseManager } from '../src/daemon-lease.mjs';
import { AutopilotDaemon, DaemonState } from '../src/autopilot-daemon.mjs';
import { ControlCommandType, ControlPermission, ControlPlane, FixedWindowRateLimiter, sanitizeControlStatus, validateControlCommand } from '../src/control-plane.mjs';
import { LocalHttpControlAdapter, DEFAULT_CONTROL_HOST, sendLocalControlCommand, sendLocalShutdown } from '../src/local-control-adapter.mjs';
import { RuntimeSupervisor, RecoveryDisposition, classifyRunRecovery } from '../src/runtime-supervisor.mjs';
import { RunState } from '../src/run-to-engine.mjs';
import { TelegramAdapter, parseTelegramCommand } from '../src/telegram-adapter.mjs';
import { OwnershipWatchdog } from '../src/watchdog.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';

const SECRET = 'synthetic-control-secret-0123456789';
const roots = [];
function tempRoot(prefix = 'trace-r005-') { const root = mkdtempSync(join(tmpdir(), prefix)); roots.push(root); return root; }
test.after(() => { for (const root of roots) { try { rmSync(root, { recursive: true, force: true }); } catch {} } });

class FakeEngine {
  constructor(state = RunState.IDLE) {
    this.calls = []; this.state = { runId: null, target: null, runState: state, currentMilestone: null, currentStage: null, totalOperations: 0, providerCapacity: {}, lastAcceptedCheckpoint: 'a'.repeat(40), lastAcceptedHead: 'a'.repeat(40), activeWorkspace: null };
  }
  getRunStatus() { return { ...this.state }; }
  dryRun(target) { if (!['TRACE-024', 'TRACE-025'].includes(target)) throw Object.assign(new Error('bad target'), { code: 'ERR_AUTOPILOT_TARGET_INVALID' }); return { valid: true }; }
  startRunTo(target) { this.calls.push(['RUN_TO', target]); this.state = { ...this.state, runId: 'run-1', target, runState: RunState.PLANNING, currentMilestone: 'TRACE-016', currentStage: 'TRACE-016B' }; return this.getRunStatus(); }
  pauseRun() { this.calls.push(['PAUSE']); this.state.runState = RunState.PAUSED_MANUAL; return this.getRunStatus(); }
  resumeRun() { this.calls.push(['RESUME']); this.state.runState = RunState.PLANNING; return this.getRunStatus(); }
  cancelRun() { this.calls.push(['CANCEL']); this.state.runState = RunState.CANCELLED; return this.getRunStatus(); }
  async executeNextStep() { this.calls.push(['STEP']); this.state.totalOperations++; this.state.runState = RunState.PAUSED_MANUAL; return this.getRunStatus(); }
  saveState() { this.calls.push(['SAVE']); return this.state; }
}

function memory(root = tempRoot()) { return new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') }); }
function supervisor(engine = new FakeEngine()) { const value = new RuntimeSupervisor({ runToEngine: engine, safeAutoResume: false }); value.start(); return value; }
function command(type, args = {}, id = `c-${type}`) { return { schemaVersion: '1.0.0', commandId: id, type, arguments: args }; }
function controlFixture(options = {}) {
  const engine = options.engine || new FakeEngine(); const sup = options.supervisor || supervisor(engine); const kernel = options.kernel || memory();
  const plane = new ControlPlane({ supervisor: sup, memoryKernel: kernel, credentials: options.credentials || [{ secret: SECRET, permission: ControlPermission.MUTATING }], maxCommandHistory: options.maxCommandHistory || 10, rateLimiter: options.rateLimiter });
  return { engine, sup, kernel, plane };
}

test('D1 D2 D6 D57: daemon starts, heartbeats, persists, and cleanly stops', async () => {
  const root = tempRoot(); const kernel = memory(root); const engine = new FakeEngine();
  const inspector = { getIdentity: () => 'synthetic-process-start-identity' };
  const lease = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot'), processInspector: inspector });
  const timers = { setInterval: () => ({ unref() {} }), clearInterval() {} };
  const daemon = new AutopilotDaemon({ config: { paths: { stateDirectory: join(root, '.trace-autopilot') }, controlPlane: { http: { enabled: false }, safeAutoResume: false } }, repositoryRoot: root, runToEngine: engine, memoryKernel: kernel, leaseManager: lease, httpAdapter: null, watchdog: { recover: () => [], check: () => [] }, controlSecret: SECRET, timers });
  const started = await daemon.start(); assert.equal(started.daemon.state, DaemonState.RUNNING); assert.equal(daemon.health().status, 'HEALTHY');
  daemon.heartbeat(); assert.ok(daemon.lastHeartbeat); await daemon.stop(); assert.equal(daemon.state, DaemonState.STOPPED); assert.equal(existsSync(lease.leasePath), false); assert.ok(engine.calls.some(([name]) => name === 'SAVE'));
});

test('D3 D4 D5: lease blocks a healthy second instance, detects stale heartbeat and PID reuse', () => {
  const root = tempRoot(); let identity = 'process-start-A'; let now = new Date('2026-01-01T00:00:00Z'); const inspector = { getIdentity: () => identity };
  const first = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot'), processInspector: inspector, now: () => now, heartbeatTimeoutMs: 1000 });
  first.acquire({ daemonId: 'daemon-A', pid: 111 });
  const second = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot'), processInspector: inspector, now: () => now, heartbeatTimeoutMs: 1000 });
  assert.throws(() => second.acquire({ daemonId: 'daemon-B', pid: 222 }), { code: 'DAEMON_ALREADY_RUNNING' });
  identity = 'process-start-reused'; assert.equal(second.inspect().stale, true);
  const recovered = second.acquire({ daemonId: 'daemon-B', pid: 111 }); assert.equal(recovered.leaseVersion, 2);
  now = new Date('2026-01-01T00:00:02Z'); assert.equal(second.inspect().reasons.heartbeatFresh, false);
});

test('D7-D13: recovery classification preserves pauses/terminals and only configured safe state resumes', async () => {
  const cases = [
    [RunState.PAUSED_MANUAL, RecoveryDisposition.MANUAL_PAUSE], [RunState.PAUSED_PROVIDER_CAPACITY, RecoveryDisposition.PROVIDER_PAUSE],
    [RunState.FAILED_SAFE, RecoveryDisposition.FAILED_SAFE], [RunState.CANCELLED, RecoveryDisposition.CANCELLED], [RunState.TARGET_REACHED, RecoveryDisposition.TARGET_REACHED],
    [RunState.IMPLEMENTING, RecoveryDisposition.SAFE_TO_RESUME]
  ];
  for (const [state, expected] of cases) assert.equal(classifyRunRecovery({ runState: state }), expected);
  const engine = new FakeEngine(RunState.IMPLEMENTING); const sup = new RuntimeSupervisor({ runToEngine: engine, safeAutoResume: true }); sup.start();
  const recovery = await sup.recover(); assert.equal(recovery.resumed, true); await new Promise((resolve) => setImmediate(resolve)); assert.ok(engine.calls.some(([name]) => name === 'STEP'));
  const paused = new RuntimeSupervisor({ runToEngine: new FakeEngine(RunState.PAUSED_MANUAL), safeAutoResume: true }); paused.start(); assert.equal((await paused.recover()).resumed, false);
});

test('D14-D20: direct ControlPlane supports status, health, validated run_to, pause, resume, cancel', async () => {
  const { plane, engine } = controlFixture();
  assert.equal((await plane.submit(command('STATUS'), { credential: SECRET })).runState, RunState.IDLE);
  assert.equal((await plane.submit(command('HEALTH', {}, 'c-health'), { credential: SECRET })).status, 'HEALTHY');
  await plane.submit(command('RUN_TO', { target: 'TRACE-024' }, 'c-run'), { credential: SECRET }); assert.equal(engine.calls.filter(([x]) => x === 'RUN_TO').length, 1);
  await plane.submit(command('PAUSE', {}, 'c-pause'), { credential: SECRET }); await plane.submit(command('RESUME', {}, 'c-resume'), { credential: SECRET }); await plane.submit(command('CANCEL', {}, 'c-cancel'), { credential: SECRET });
  assert.deepEqual(engine.calls.filter(([x]) => ['PAUSE', 'RESUME', 'CANCEL'].includes(x)).map(([x]) => x), ['PAUSE', 'RESUME', 'CANCEL']);
  await assert.rejects(plane.submit(command('RUN_TO', { target: 'TRACE-023' }, 'bad-target'), { credential: SECRET }), { code: 'ERR_AUTOPILOT_TARGET_INVALID' });
});

test('D21 D22: command retry is durable/idempotent and semantic conflict fails closed', async () => {
  const root = tempRoot(); const kernel = memory(root); const engine = new FakeEngine(); let fixture = controlFixture({ engine, kernel });
  const c1 = command('RUN_TO', { target: 'TRACE-024' }, 'C1'); const first = await fixture.plane.submit(c1, { credential: SECRET });
  fixture = controlFixture({ engine, kernel }); const retry = await fixture.plane.submit(c1, { credential: SECRET });
  assert.deepEqual(retry, first); assert.equal(engine.calls.filter(([x]) => x === 'RUN_TO').length, 1);
  await assert.rejects(fixture.plane.submit(command('RUN_TO', { target: 'TRACE-025' }, 'C1'), { credential: SECRET }), { code: 'COMMAND_ID_CONFLICT' });
  assert.equal(engine.target, undefined); assert.equal(engine.calls.filter(([x]) => x === 'RUN_TO').length, 1);
});

test('D23-D30 D66-D69: strict schema makes privileged/bypass/force fields impossible', async () => {
  for (const value of [
    { ...command('MARK_PASS'), type: 'MARK_PASS' },
    { ...command('STATUS'), acceptedHead: 'b'.repeat(40) },
    command('RUN_TO', { target: 'TRACE-024', disableVerifier: true }, 'evil-1'),
    command('RUN_TO', { target: 'TRACE-024', forceOpus: true }, 'evil-2'),
    command('RUN_TO', { target: 'TRACE-024', forceSelfReview: true }, 'evil-3')
  ]) assert.throws(() => validateControlCommand(value));
  assert.throws(() => validateControlCommand(command('RUN_TO', { target: 'TRACE-024; whoami' }, 'evil-4')));
  const { plane, engine } = controlFixture(); await assert.rejects(plane.submit(command('RUN_TO', { target: 'TRACE-999' }, 'evil-5'), { credential: SECRET })); assert.equal(engine.calls.length, 0);
});

test('D31-D36: localhost-only adapter and default authentication keep secrets out of journal', async () => {
  const { plane, kernel } = controlFixture();
  assert.throws(() => new LocalHttpControlAdapter({ controlPlane: plane, credential: SECRET, host: '0.0.0.0' }), { code: 'ERR_AUTOPILOT_LOCAL_CONTROL_BIND' });
  assert.equal(DEFAULT_CONTROL_HOST, '127.0.0.1');
  await assert.rejects(plane.submit(command('STATUS'), {}), { code: 'ERR_AUTOPILOT_CONTROL_AUTH' });
  await assert.rejects(plane.submit(command('STATUS'), { credential: 'wrong-secret-value-1234' }), { code: 'ERR_AUTOPILOT_CONTROL_AUTH' });
  await plane.submit(command('STATUS'), { credential: SECRET });
  assert.doesNotMatch(JSON.stringify(kernel.readEvents()), new RegExp(SECRET, 'u'));
  assert.doesNotMatch(JSON.stringify(kernel.loadState()), new RegExp(SECRET, 'u'));
});

test('D31-D34 remote-auth simulation: real loopback adapter rejects missing/wrong auth and accepts correct auth', async () => {
  const { plane } = controlFixture(); const adapter = new LocalHttpControlAdapter({ controlPlane: plane, credential: SECRET, port: 0 });
  const address = await adapter.start();
  try {
    await assert.rejects(sendLocalControlCommand({ command: command('STATUS', {}, 'http-missing'), credential: undefined, port: address.port }), { code: 'ERR_AUTOPILOT_CONTROL_AUTH' });
    await assert.rejects(sendLocalControlCommand({ command: command('STATUS', {}, 'http-wrong'), credential: 'wrong-value-123456789', port: address.port }), { code: 'ERR_AUTOPILOT_CONTROL_AUTH' });
    const result = await sendLocalControlCommand({ command: command('STATUS', {}, 'http-correct'), credential: SECRET, port: address.port }); assert.equal(result.runState, RunState.IDLE);
  } finally { await adapter.stop(); }
});

test('D1 D2 D14 D15: daemon exposes sanitized loopback status and authenticated remote shutdown', async () => {
  const root = tempRoot(); const kernel = memory(root); const engine = new FakeEngine(); const inspector = { getIdentity: () => 'daemon-http-process-start' };
  const lease = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot'), processInspector: inspector });
  const daemon = new AutopilotDaemon({ config: { paths: { stateDirectory: join(root, '.trace-autopilot') }, controlPlane: { bind: '127.0.0.1', port: 0, http: { enabled: true }, safeAutoResume: false } }, repositoryRoot: root, runToEngine: engine, memoryKernel: kernel, leaseManager: lease, watchdog: { recover: () => [], check: () => [] }, controlSecret: SECRET });
  await daemon.start(); const port = daemon.httpAdapter.address().port;
  const status = await sendLocalControlCommand({ command: command('STATUS', {}, 'daemon-http-status'), credential: SECRET, port });
  assert.equal(status.daemon.state, 'RUNNING'); assert.equal(status.run.runState, RunState.IDLE); assert.deepEqual(Object.keys(status.daemon).sort(), ['daemonId', 'heartbeat', 'state', 'uptimeMs']);
  await sendLocalShutdown({ credential: SECRET, port }); await daemon.waitUntilStopped(); assert.equal(daemon.state, DaemonState.STOPPED);
});

test('D37 D38: command history and command rate are bounded', async () => {
  const fixture = controlFixture({ maxCommandHistory: 2 });
  for (let i = 0; i < 3; i++) await fixture.plane.submit(command('STATUS', {}, `history-${i}`), { credential: SECRET });
  assert.equal(fixture.kernel.loadState().controlPlane.commands.length, 2);
  const limited = controlFixture({ rateLimiter: new FixedWindowRateLimiter({ limit: 1, windowMs: 10000 }) });
  await limited.plane.submit(command('STATUS'), { credential: SECRET }); await assert.rejects(limited.plane.submit(command('STATUS', {}, 'second'), { credential: SECRET }), { code: 'ERR_AUTOPILOT_CONTROL_RATE_LIMIT' });
});

test('D39 D40: status and provider output is sanitized and quota is never fabricated', () => {
  const status = sanitizeControlStatus({ runId: 'r', target: 'TRACE-024', providerCapacity: { gemini: { state: 'LOW', remainingPercent: 2 }, codex: { state: 'invented', token: SECRET } }, token: SECRET });
  assert.deepEqual(status.providers, { gemini: 'LOW', codex: 'UNKNOWN' }); assert.doesNotMatch(JSON.stringify(status), /remainingPercent|synthetic-control|token/iu);
});

test('D41-D54: Telegram is optional, numeric-ID authorized, idempotent, bounded, and shell-free', async () => {
  const disabled = new TelegramAdapter({ enabled: false }); assert.deepEqual(await disabled.pollOnce(), { enabled: false, networkCalls: 0, updates: 0 });
  const fixture = controlFixture(); const transport = { getUpdates: async () => [], sendMessage: async () => {} };
  const telegram = new TelegramAdapter({ enabled: true, controlPlane: fixture.plane, credential: SECRET, transport, allowedChatIds: [10], allowedUserIds: [20], eventJournal: fixture.kernel });
  const update = (id, text, chat = 10, user = 20, username = 'trusted-looking') => ({ update_id: id, message: { text, chat: { id: chat }, from: { id: user, username } } });
  await assert.rejects(telegram.handleUpdate(update(1, '/status', 999, 20, 'trusted-looking')), { code: 'ERR_AUTOPILOT_TELEGRAM_FORBIDDEN' });
  assert.equal((await telegram.handleUpdate(update(2, '/status'))).runState, RunState.IDLE);
  assert.equal(parseTelegramCommand('/run_to TRACE-024', 3).type, 'RUN_TO');
  await telegram.handleUpdate(update(3, '/run_to TRACE-024')); await telegram.handleUpdate(update(3, '/run_to TRACE-024')); assert.equal(fixture.engine.calls.filter(([x]) => x === 'RUN_TO').length, 1);
  for (const [id, text] of [[4, '/pause'], [5, '/resume'], [6, '/cancel']]) await telegram.handleUpdate(update(id, text));
  for (const [id, text] of [[7, '/exec calc.exe'], [8, '/shell powershell'], [9, '/run_to TRACE-024;whoami']]) await assert.rejects(telegram.handleUpdate(update(id, text)));
  const all = JSON.stringify({ events: fixture.kernel.readEvents(), state: fixture.kernel.loadState() }); assert.doesNotMatch(all, new RegExp(SECRET, 'u'));
});

test('D55 D56: Telegram outage is non-fatal and retry/backoff is bounded', async () => {
  let calls = 0; const sleeps = []; const telegram = new TelegramAdapter({ enabled: true, controlPlane: controlFixture().plane, credential: SECRET, allowedChatIds: [], allowedUserIds: [], transport: { getUpdates: async () => { calls++; throw Object.assign(new Error('offline'), { code: 429 }); } }, maxPollAttempts: 3, backoffMs: 10, sleeper: async (ms) => sleeps.push(ms) });
  const result = await telegram.pollOnce(); assert.equal(result.unavailable, true); assert.equal(result.classification, 'RATE_LIMITED'); assert.equal(calls, 3); assert.deepEqual(sleeps, [10, 20]);
});

test('D59-D62: watchdog terminates only exact owned timed-out child and preserves PID reuse/unowned process', () => {
  const root = tempRoot(); const kernel = memory(root); const identities = new Map([[101, 'child-A'], [202, 'child-B']]); const terminated = [];
  const watchdog = new OwnershipWatchdog({ repositoryRoot: root, memoryKernel: kernel, processInspector: { getIdentity: (pid) => identities.get(pid) || null }, terminator: { terminate: (pid) => { terminated.push(pid); return true; } }, now: () => new Date('2026-01-01T00:01:00Z') });
  watchdog.register({ pid: 101, workspaceId: 'ws-1', operationId: 'op-1', timeoutAt: '2026-01-01T00:00:00Z' });
  watchdog.register({ pid: 202, workspaceId: 'ws-2', operationId: 'op-2', timeoutAt: '2026-01-01T00:00:00Z' }); identities.set(202, 'reused-child-B');
  const actions = watchdog.check(); assert.deepEqual(terminated, [101]); assert.equal(actions.find((x) => x.pid === 202).action, 'UNOWNED_PRESERVED');
  assert.doesNotMatch(readFileSync(kernel.journalPath, 'utf8'), /taskkill \/IM|node\.exe|codex\.exe|powershell\.exe/iu);
});

test('D58 D63-D65: forced-crash classification preserves workspace/candidate/accepted identity without PASS', async () => {
  const engine = new FakeEngine(RunState.IMPLEMENTING); engine.state.activeWorkspace = 'ws-crash'; engine.state.candidateHead = 'b'.repeat(40); engine.state.lastAcceptedHead = 'a'.repeat(40);
  const recovered = []; const manager = { listOwnedWorkspaces: () => [{ state: 'ACTIVE', workspaceId: 'ws-crash' }], recoverWorkspace: async (id) => { recovered.push(id); return { classification: 'RECOVERABLE', state: 'INTERRUPTED' }; } };
  const sup = new RuntimeSupervisor({ runToEngine: engine, workspaceManager: manager, safeAutoResume: false }); sup.start(); const result = await sup.recover();
  assert.equal(result.disposition, 'SAFE_TO_RESUME'); assert.equal(result.resumed, false); assert.deepEqual(recovered, ['ws-crash']); assert.equal(engine.state.lastAcceptedHead, 'a'.repeat(40)); assert.equal(engine.state.candidateHead, 'b'.repeat(40)); assert.notEqual(engine.state.runState, RunState.TARGET_REACHED);
});

test('D67 D68 D69: control surface has no acceptance, reviewer, workspace, Git, or shell mutation primitive', () => {
  assert.deepEqual(Object.values(ControlCommandType).sort(), ['CANCEL', 'CURRENT_RUN', 'HEALTH', 'LAST_CHECKPOINT', 'LAST_FAILURE', 'PAUSE', 'PROVIDERS', 'RECENT_EVENTS', 'RESUME', 'RUN_TO', 'STATUS'].sort());
});

test('D70-D76: offline core works in Unicode/spaces path and startup support has no install/admin/registry action', async () => {
  const root = tempRoot('TRACE İ daemon space '); const kernel = memory(root); const fixture = controlFixture({ kernel });
  assert.equal((await fixture.plane.submit(command('STATUS'), { credential: SECRET })).runState, RunState.IDLE);
  const launcher = readFileSync(join(process.cwd(), 'tools', 'trace-autopilot', 'start-daemon.ps1'), 'utf8');
  assert.doesNotMatch(launcher, /New-Service|Register-ScheduledTask|reg(?:\.exe)?\s+add|Start-Process\s+-Verb\s+RunAs/iu);
});

test('D77-D82: locked runtime subsystems remain wired through the existing engine/supervisor boundary', async () => {
  const engine = new FakeEngine(); const sup = supervisor(engine); await sup.runTo('TRACE-024'); await new Promise((resolve) => setImmediate(resolve));
  assert.ok(engine.calls.some(([x]) => x === 'RUN_TO')); assert.ok(engine.calls.some(([x]) => x === 'STEP'));
  assert.equal(typeof sup.runToEngine.dryRun, 'function');
});

test('D83-D85: focused suite contains no product mutation and performs zero runtime inference', () => {
  const status = readFileSync(join(process.cwd(), 'tools', 'trace-autopilot', 'test', 'runtime-005.test.mjs'), 'utf8');
  assert.doesNotMatch(status, /agentRuntime\.execute|codex\s+exec|agy\s+run|claude\s+-p/iu);
  assert.equal(globalThis.__TRACE_RUNTIME_GEMINI_INFERENCE__ || 0, 0); assert.equal(globalThis.__TRACE_RUNTIME_SOL_INFERENCE__ || 0, 0); assert.equal(globalThis.__TRACE_RUNTIME_ASTRA_INFERENCE__ || 0, 0); assert.equal(globalThis.__TRACE_RUNTIME_OPUS_INFERENCE__ || 0, 0);
});
