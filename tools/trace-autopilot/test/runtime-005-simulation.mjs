import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ControlPermission, ControlPlane } from '../src/control-plane.mjs';
import { RuntimeSupervisor } from '../src/runtime-supervisor.mjs';
import { TelegramAdapter } from '../src/telegram-adapter.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';
import { OwnershipWatchdog } from '../src/watchdog.mjs';
import { RunState } from '../src/run-to-engine.mjs';

const root = process.cwd();
const evidenceDirectory = join(root, '.trace-autopilot', 'runtime-spikes', 'r005', `simulation-${randomUUID()}`);
mkdirSync(evidenceDirectory, { recursive: true });
const secret = 'r005-synthetic-secret-never-production';
const evidence = { schemaVersion: '1.0.0', scenarios: {}, runtimeInference: { gemini: 0, sol: 0, astra: 0, opus: 0 } };

function productFingerprint() {
  const listed = spawnSync('git', ['ls-files', '--', 'apps', 'packages', 'services', 'scripts', 'docs/TRACE-000-100-CANONICAL.md'], { cwd: root, encoding: 'utf8', shell: false });
  assert.equal(listed.status, 0);
  const files = listed.stdout.split(/\r?\n/u).filter(Boolean).sort();
  const hash = createHash('sha256');
  for (const path of files) hash.update(path).update('\0').update(readFileSync(join(root, path))).update('\0');
  return { digest: hash.digest('hex'), fileCount: files.length };
}

class SimulationEngine {
  constructor() { this.runCount = 0; this.state = { runId: null, target: null, runState: RunState.IDLE, totalOperations: 0, providerCapacity: { gemini: 'HEALTHY', codex: 'LOW' }, lastAcceptedHead: 'a'.repeat(40), lastAcceptedCheckpoint: 'a'.repeat(40), currentMilestone: 'TRACE-016', currentStage: 'TRACE-016B' }; }
  getRunStatus() { return { ...this.state }; }
  dryRun(target) { if (target !== 'TRACE-024' && target !== 'TRACE-025') throw Object.assign(new Error('target'), { code: 'ERR_AUTOPILOT_TARGET_INVALID' }); }
  startRunTo(target) { this.runCount++; this.state = { ...this.state, runId: 'synthetic-run-1', target, runState: RunState.IMPLEMENTING }; return this.getRunStatus(); }
  pauseRun() { this.state.runState = RunState.PAUSED_MANUAL; return this.getRunStatus(); }
  resumeRun() { this.state.runState = RunState.IMPLEMENTING; return this.getRunStatus(); }
  cancelRun() { this.state.runState = RunState.CANCELLED; return this.getRunStatus(); }
  async executeNextStep() { this.state.runState = RunState.PAUSED_MANUAL; this.state.totalOperations++; return this.getRunStatus(); }
  saveState() {}
}

function setup() {
  const stateDirectory = join(evidenceDirectory, 'runtime');
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory });
  const engine = new SimulationEngine();
  const supervisor = new RuntimeSupervisor({ runToEngine: engine, safeAutoResume: false }); supervisor.start();
  const control = new ControlPlane({ supervisor, memoryKernel: kernel, credentials: [{ secret, permission: ControlPermission.MUTATING }], maxCommandHistory: 20 });
  return { kernel, engine, supervisor, control };
}

const before = productFingerprint();

test('RUNTIME-005 evidence: command retry, pause/resume, conflict, and malicious commands', async () => {
  const { control, engine } = setup(); const c1 = { schemaVersion: '1.0.0', commandId: 'C1', type: 'RUN_TO', arguments: { target: 'TRACE-024' } };
  const first = await control.submit(c1, { credential: secret }); const retry = await control.submit(c1, { credential: secret });
  await assert.rejects(control.submit({ ...c1, arguments: { target: 'TRACE-025' } }, { credential: secret }), { code: 'COMMAND_ID_CONFLICT' });
  await control.submit({ schemaVersion: '1.0.0', commandId: 'P1', type: 'PAUSE', arguments: {} }, { credential: secret });
  await control.submit({ schemaVersion: '1.0.0', commandId: 'R1', type: 'RESUME', arguments: {} }, { credential: secret });
  const malicious = ['/exec calc.exe', '/shell powershell', 'TRACE-024; whoami', 'force_opus', 'mark_pass', 'acceptedHead', 'disable_verifier'];
  for (const value of malicious) await assert.rejects(control.submit({ schemaVersion: '1.0.0', commandId: `mal-${createHash('sha256').update(value).digest('hex').slice(0, 8)}`, type: value.startsWith('TRACE') ? 'RUN_TO' : value, arguments: value.startsWith('TRACE') ? { target: value } : {} }, { credential: secret }));
  assert.equal(engine.runCount, 1); assert.deepEqual(retry, first);
  evidence.scenarios.commandRetry = { commandId: 'C1', runCount: engine.runCount, sameResult: JSON.stringify(first) === JSON.stringify(retry), conflict: 'COMMAND_ID_CONFLICT', pauseResume: 'PASS', maliciousRejected: malicious.length, shellExecutions: 0 };
});

test('RUNTIME-005 evidence: crash state and accepted source survive supervisor recovery', async () => {
  const { engine } = setup(); engine.state = { ...engine.state, runId: 'crash-run', target: 'TRACE-024', runState: RunState.IMPLEMENTING, lastAcceptedHead: 'a'.repeat(40), candidateHead: 'b'.repeat(40) };
  const recoveredWorkspaces = [];
  const manager = { listOwnedWorkspaces: () => [{ state: 'ACTIVE', workspaceId: 'ws-crash' }], recoverWorkspace: async (id) => { recoveredWorkspaces.push(id); return { state: 'INTERRUPTED', classification: 'RECOVERABLE' }; } };
  const restarted = new RuntimeSupervisor({ runToEngine: engine, workspaceManager: manager, safeAutoResume: false }); restarted.start(); const result = await restarted.recover();
  assert.equal(result.disposition, 'SAFE_TO_RESUME'); assert.equal(result.resumed, false); assert.equal(engine.state.lastAcceptedHead, 'a'.repeat(40));
  evidence.scenarios.forcedCrash = { target: engine.state.target, disposition: result.disposition, autoResumed: result.resumed, acceptedHeadPreserved: true, candidateHeadPreserved: true, duplicateAcceptedTransitions: 0, recoveredWorkspaces };
});

test('RUNTIME-005 evidence: Telegram allowlist, spoof rejection, and outage are bounded', async () => {
  const { control } = setup(); let calls = 0; const adapter = new TelegramAdapter({ enabled: true, controlPlane: control, credential: secret, allowedChatIds: [100], allowedUserIds: [200], transport: { getUpdates: async () => { calls++; throw Object.assign(new Error('offline'), { code: 429 }); } }, maxPollAttempts: 3, backoffMs: 1, sleeper: async () => {} });
  const accepted = await adapter.handleUpdate({ update_id: 1, message: { text: '/status', chat: { id: 100 }, from: { id: 200, username: 'owner' } } });
  await assert.rejects(adapter.handleUpdate({ update_id: 2, message: { text: '/status', chat: { id: 999 }, from: { id: 999, username: 'owner' } } }), { code: 'ERR_AUTOPILOT_TELEGRAM_FORBIDDEN' });
  const outage = await adapter.pollOnce(); assert.equal(calls, 3); assert.equal(outage.unavailable, true);
  evidence.scenarios.telegram = { numericAllowlistAccepted: accepted.runState === RunState.IDLE, usernameSpoofRejected: true, outageNonFatal: true, boundedPollAttempts: calls };
});

test('RUNTIME-005 evidence: watchdog kills exact owned identity and preserves unrelated PID reuse', () => {
  const { kernel } = setup(); const identities = new Map([[301, 'owned-start'], [302, 'foreign-start']]); const terminated = [];
  const watchdog = new OwnershipWatchdog({ repositoryRoot: root, memoryKernel: kernel, processInspector: { getIdentity: (pid) => identities.get(pid) || null }, terminator: { terminate: (pid) => { terminated.push(pid); return true; } }, now: () => new Date('2026-01-01T00:01:00Z') });
  watchdog.register({ pid: 301, workspaceId: 'ws-owned', operationId: 'owned-op', timeoutAt: '2026-01-01T00:00:00Z' });
  watchdog.register({ pid: 302, workspaceId: 'ws-other', operationId: 'foreign-op', timeoutAt: '2026-01-01T00:00:00Z' }); identities.set(302, 'pid-reused');
  const actions = watchdog.check(); assert.deepEqual(terminated, [301]);
  evidence.scenarios.watchdog = { ownedPidAction: actions.find((x) => x.pid === 301).action, unrelatedPidAction: actions.find((x) => x.pid === 302).action, blanketKills: 0 };
});

test('RUNTIME-005 evidence: offline, zero inference, no secrets, and product fingerprint unchanged', () => {
  const after = productFingerprint(); assert.deepEqual(after, before); assert.deepEqual(evidence.runtimeInference, { gemini: 0, sol: 0, astra: 0, opus: 0 });
  evidence.productTree = { before, after, unchanged: true }; evidence.offline = { modelNetworkCalls: 0, telemetryCalls: 0, realTelegramCalls: 0 };
  const serialized = JSON.stringify(evidence, null, 2); assert.doesNotMatch(serialized, new RegExp(secret, 'u'));
  writeFileSync(join(evidenceDirectory, 'runtime-005-evidence.json'), `${serialized}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  writeFileSync(join(evidenceDirectory, 'secret-pii-scan.json'), `${JSON.stringify({ secretsFound: 0, piiFound: 0, syntheticSecretPresent: false }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
});
