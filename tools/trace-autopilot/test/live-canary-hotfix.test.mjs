import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { ProcessIdentityInspector, DaemonLeaseManager } from '../src/daemon-lease.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';
import { createInitialState, AutopilotState } from '../src/state-machine.mjs';
import { parseCanonicalAcceptedState, resolveAuthoritativeAcceptedState } from '../src/accepted-state-bootstrap.mjs';
import { RunToEngine, RunState } from '../src/run-to-engine.mjs';
import { HybridRuntime } from '../src/runtime/hybrid-runtime.mjs';
import { ExecutionRole, validateExecutionRequest } from '../src/execution-contract.mjs';
import { TASK_PLAN_SCHEMA_VERSION, DEFAULT_PLANNER_PROFILE } from '../src/task-planner.mjs';
import { RuntimeSupervisor } from '../src/runtime-supervisor.mjs';

const roots = [];
test.after(() => { for (const root of roots) { try { rmSync(root, { recursive: true, force: true }); } catch {} } });

function git(root, args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }
function makeRepo({ accepted = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trace-live-hotfix-İ space-')); roots.push(root);
  git(root, ['init', '--quiet']); git(root, ['config', 'user.name', 'TRACE Test']); git(root, ['config', 'user.email', 'trace@invalid.example']); git(root, ['config', 'core.autocrlf', 'false']);
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), '.trace-autopilot/\n', 'utf8');
  writeFileSync(join(root, 'README.md'), 'accepted source\n', 'utf8');
  writeFileSync(join(root, 'docs', 'TRACE-000-100-CANONICAL.md'), '# placeholder\n', 'utf8');
  git(root, ['add', '-A']); git(root, ['commit', '--quiet', '-m', 'accepted product']);
  const acceptedHead = git(root, ['rev-parse', 'HEAD']);
  const status = accepted ? `* **TRACE-001A:** \`LOCKED_PASS\`  \n  - Accepted Milestone Commit: \`${acceptedHead.slice(0, 7)}\` (*accepted product*)\n* **TRACE-001B:** \`DESIGNED\` (Not Implemented)  \n` : '* **TRACE-001A:** `DESIGNED` (Not Implemented)  \n';
  const canonical = `# Canonical\n\n## 4. Current Product & Infrastructure State\n\n${status}\n## 5. Canonical Roadmap Invariants\n\n### TRACE-001A — Candidate\n\n### TRACE-001B — Audit\n`;
  writeFileSync(join(root, 'docs', 'TRACE-000-100-CANONICAL.md'), canonical, 'utf8');
  git(root, ['add', '-A']); git(root, ['commit', '--quiet', '-m', 'runtime documentation']);
  const stateDirectory = join(root, '.trace-autopilot');
  const memory = new FileMemoryKernel({ repositoryRoot: root, stateDirectory });
  if (accepted) {
    const base = createInitialState('2026-01-01T00:00:00.000Z');
    memory.persistState({ ...base, phase: 'PHASE_2C', status: AutopilotState.COMPLETED, currentMilestone: 'TRACE-001A', acceptedHead, lastSuccessfulCheckpoint: acceptedHead });
  }
  return { root, acceptedHead, stateDirectory, memory, roadmap: ['TRACE-001A', 'TRACE-001B'] };
}

function plannerConfig() {
  return {
    runtime: { default: 'current-cli', profiles: { [DEFAULT_PLANNER_PROFILE]: 'current-cli' }, requireExplicitProfileMapping: true },
    executionProfiles: {
      [DEFAULT_PLANNER_PROFILE]: { enabled: true, host: 'antigravity', reasoningEffort: 'high', modelSelector: { exactSlug: 'gemini-3.8-flash-high' } }
    },
    timeouts: { reviewer: { hardTimeoutMs: 900000 } }
  };
}

test('H1 H2: normal Windows process identity uses a fixed shell-free probe without preload', { skip: process.platform !== 'win32' }, () => {
  const identity = new ProcessIdentityInspector().getIdentity(process.pid);
  assert.match(identity, /^\d{4}-\d{2}-\d{2}T/iu);
  let captured;
  const inspector = new ProcessIdentityInspector({ platform: 'win32', environment: {}, spawn: (executable, args, options) => {
    captured = { executable, args, options }; return { status: 0, stdout: '2026-01-01T00:00:00.0000000Z\n' };
  } });
  assert.ok(inspector.getIdentity(1234));
  assert.equal(captured.options.shell, false);
  assert.equal(captured.options.env.TRACE_AUTOPILOT_INSPECT_PID, '1234');
  assert.equal(captured.args.some((arg) => arg === '1234'), false);
  assert.doesNotMatch(captured.args.at(-1), /1234/u);
});

test('H3 H4: PID reuse remains stale and a matching healthy daemon remains exclusive', () => {
  const { root, stateDirectory } = makeRepo({ accepted: false }); let identity = 'process-start-A';
  const processInspector = { getIdentity: () => identity };
  const first = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory, processInspector });
  first.acquire({ daemonId: 'one', pid: 101 });
  const second = new DaemonLeaseManager({ repositoryRoot: root, stateDirectory, processInspector });
  assert.throws(() => second.acquire({ daemonId: 'two', pid: 202 }), { code: 'DAEMON_ALREADY_RUNNING' });
  identity = 'process-start-B'; assert.equal(second.inspect().stale, true);
});

test('H5 H6 H8: absent RunToEngine state bootstraps accepted stage/source and restart preserves authority', () => {
  const fixture = makeRepo();
  const first = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory });
  assert.equal(first.state.lastAcceptedStage, 'TRACE-001A');
  assert.equal(first.state.lastAcceptedHead, fixture.acceptedHead);
  assert.equal(first.state.lastAcceptedCheckpoint, fixture.acceptedHead);
  assert.equal(first.state.acceptedStateAuthority.gitAncestryVerified, true);
  assert.equal(existsSync(first.runToStatePath), true);
  const restarted = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory });
  assert.deepEqual(restarted.state.acceptedStateAuthority, first.state.acceptedStateAuthority);
});

test('H7: conflicting RunToEngine and MemoryKernel accepted sources fail closed', () => {
  const fixture = makeRepo();
  writeFileSync(join(fixture.stateDirectory, 'run-to-state.json'), JSON.stringify({ schemaVersion: '1.0.0', runState: RunState.IDLE, lastAcceptedStage: 'TRACE-001B', lastAcceptedHead: 'f'.repeat(40), lastAcceptedCheckpoint: 'f'.repeat(40) }), 'utf8');
  assert.throws(() => new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory }), { code: 'ERR_AUTOPILOT_ACCEPTED_STATE_CONFLICT' });
});

test('H7 stale accepted HEAD: non-ancestor authority fails closed', () => {
  const fixture = makeRepo();
  const original = parseCanonicalAcceptedState(readFileSync(join(fixture.root, 'docs', 'TRACE-000-100-CANONICAL.md'), 'utf8'));
  const fakeSpawn = (_exe, args) => {
    if (args.includes('merge-base')) return { status: 1, stdout: '', stderr: '' };
    if (args.includes(`${original.acceptedCommit}^{commit}`)) return { status: 0, stdout: `${fixture.acceptedHead}\n`, stderr: '' };
    return { status: 0, stdout: `${git(fixture.root, ['rev-parse', 'HEAD'])}\n`, stderr: '' };
  };
  assert.throws(() => resolveAuthoritativeAcceptedState({ repositoryRoot: fixture.root, roadmap: fixture.roadmap.map((id) => ({ id })), memoryKernel: fixture.memory, spawn: fakeSpawn }), { code: 'ERR_AUTOPILOT_ACCEPTED_STATE_STALE' });
});

test('H8 no accepted state is fabricated when canonical authority declares none', () => {
  const fixture = makeRepo({ accepted: false });
  const engine = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory });
  assert.equal(engine.state.lastAcceptedStage, null);
  assert.equal(engine.state.lastAcceptedHead, null);
  assert.equal(existsSync(engine.runToStatePath), false);
});

test('H9 H10 H12 H13: exact planning chain supplies Antigravity host and locked Gemini profile without inference', async () => {
  const fixture = makeRepo({ accepted: false }); const captured = [];
  const endpoint = {
    id: 'current-cli',
    async execute(request) {
      validateExecutionRequest(request); captured.push(request);
      return { runId: request.runId, terminalStatus: 'SUCCESS', exitCode: 0, durationMs: 0, fileMutationExpected: false, inferenceInvoked: false,
        structuredResult: { schemaVersion: TASK_PLAN_SCHEMA_VERSION, runId: request.runId, milestone: request.milestone, stage: request.stage, taskId: 'hotfix-plan', objective: 'Validate the production planning route', allowedScope: ['work/**'], dependencies: [], complexity: 'MEDIUM', verificationRequirements: ['DIFF_CHECK'] } };
    }
  };
  const config = plannerConfig();
  const runtime = new HybridRuntime(config, { runtimeFactory: () => endpoint });
  const engine = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory, config, agentRuntime: runtime });
  engine.startRunTo('TRACE-001A'); await engine.executeNextStep();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].role, ExecutionRole.PLANNER);
  assert.equal(captured[0].providerHost, 'antigravity');
  assert.equal(captured[0].executionProfile, DEFAULT_PLANNER_PROFILE);
  assert.equal(captured[0].operationPolicy.allowsFileMutation, false);
  assert.equal(engine.state.taskPlan.taskId, 'hotfix-plan');
  assert.equal(engine.state.runState, RunState.PLAN_READY);
  assert.equal(globalThis.__TRACE_RUNTIME_GEMINI_INFERENCE__ || 0, 0);
});

test('H11 H12: execution contract still rejects missing providerHost and mutable planner requests', () => {
  const base = { runId: 'run-test', milestone: 'TRACE-001', role: ExecutionRole.PLANNER, providerHost: 'antigravity', executionProfile: DEFAULT_PLANNER_PROFILE, workingDirectory: process.cwd(), prompt: 'plan', timeoutMs: 1000, attempt: 0, operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' } };
  assert.throws(() => validateExecutionRequest({ ...base, providerHost: undefined }), /providerHost must be a non-empty string/u);
  assert.throws(() => validateExecutionRequest({ ...base, operationPolicy: { allowsFileMutation: true, sandboxMode: 'read-only' } }), /Planner operations require strict read-only policy/u);
});

test('legacy active canary with no accepted-state provenance is invalidated fail-closed, not resumed', () => {
  const fixture = makeRepo();
  writeFileSync(join(fixture.stateDirectory, 'run-to-state.json'), JSON.stringify({ schemaVersion: '1.0.0', runId: 'old-canary', target: 'TRACE-001B', targetStage: 'TRACE-001B', runState: RunState.PLANNING, currentMilestone: 'TRACE-001', currentStage: 'TRACE-001B', lastAcceptedMilestone: 'TRACE-001', lastAcceptedStage: 'TRACE-001A', lastAcceptedCheckpoint: fixture.acceptedHead, lastAcceptedHead: fixture.acceptedHead }), 'utf8');
  const engine = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory });
  assert.equal(engine.state.runId, 'old-canary');
  assert.equal(engine.state.runState, RunState.FAILED_SAFE);
  assert.equal(engine.state.pauseReason, 'LEGACY_ACTIVE_RUN_ACCEPTANCE_PROVENANCE_MISSING');
  assert.equal(engine.memoryKernel.readEvents().at(-1).eventType, 'RECOVERY_FAILED_SAFE');
});

test('H14: RuntimeSupervisor starts a new run when previous state is FAILED_SAFE', async () => {
  const fixture = makeRepo();
  writeFileSync(join(fixture.stateDirectory, 'run-to-state.json'), JSON.stringify({ schemaVersion: '1.0.0', runId: 'old-canary', target: 'TRACE-001B', targetStage: 'TRACE-001B', runState: RunState.FAILED_SAFE, currentMilestone: 'TRACE-001', currentStage: 'TRACE-001B', lastAcceptedMilestone: 'TRACE-001', lastAcceptedStage: 'TRACE-001A', lastAcceptedCheckpoint: fixture.acceptedHead, lastAcceptedHead: fixture.acceptedHead }), 'utf8');
  const engine = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory });
  const supervisor = new RuntimeSupervisor({ runToEngine: engine });
  supervisor.start();
  const status = await supervisor.runTo('TRACE-001B');
  assert.notEqual(status.runId, 'old-canary');
  assert.equal(status.target, 'TRACE-001B');
  assert.equal(status.runState, RunState.PLANNING);
  await supervisor.shutdownGracefully();
});

test('H15: RunToEngine _getBaselineHead uses current git HEAD when current HEAD is descendant of acceptedHead', async () => {
  const fixture = makeRepo();
  writeFileSync(join(fixture.root, 'infra.txt'), 'runtime commit\n', 'utf8');
  git(fixture.root, ['add', '-A']);
  git(fixture.root, ['commit', '--quiet', '-m', 'runtime infrastructure commit']);
  const currentHead = git(fixture.root, ['rev-parse', 'HEAD']);
  assert.notEqual(currentHead, fixture.acceptedHead);
  const engine = new RunToEngine({ repositoryRoot: fixture.root, roadmap: fixture.roadmap, stateDirectory: fixture.stateDirectory, memoryKernel: fixture.memory });
  const baseline = await engine._getBaselineHead();
  assert.equal(baseline, currentHead);
});
