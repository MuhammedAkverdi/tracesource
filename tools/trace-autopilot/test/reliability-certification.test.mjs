import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';

import {
  ReliabilityCertifier,
  SoakRunner,
  CertificationMode,
  CertificationState,
  generateSyntheticRoadmap,
  createAcceleratedConfig,
  createSyntheticTestRepo,
  collectResourceSample
} from '../src/reliability-certifier.mjs';

import {
  FaultType,
  FaultTarget,
  FaultScenario,
  FaultSchedule,
  createCrashMatrix,
  createProviderStormSchedule,
  createReviewerIndependenceSchedule,
  createRepairEscalationSchedule,
  createMaliciousInputSchedule,
  createPromotionCrashSchedule,
  createFullCertificationSchedule
} from '../src/fault-injector.mjs';

import {
  InvariantMonitor,
  InvariantId,
  InvariantViolation
} from '../src/invariant-monitor.mjs';

import { RunToEngine, RunState } from '../src/run-to-engine.mjs';
import { WorkspaceManager, WorkspaceState } from '../src/workspace-manager.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';
import { EventJournal, EventTypes, redactSensitiveData } from '../src/event-journal.mjs';
import { DaemonLeaseManager } from '../src/daemon-lease.mjs';
import { AutopilotDaemon, DaemonState } from '../src/autopilot-daemon.mjs';
import { ControlCommandType, ControlPermission, ControlPlane, FixedWindowRateLimiter, validateControlCommand } from '../src/control-plane.mjs';
import { RuntimeSupervisor } from '../src/runtime-supervisor.mjs';
import { OwnershipWatchdog } from '../src/watchdog.mjs';
import { TelegramAdapter } from '../src/telegram-adapter.mjs';
import { POOL_PROFILES, selectDeveloperPool, createPoolState, updateCapacity } from '../src/developer-pool.mjs';
import { AutopilotError } from '../src/errors.mjs';

const roots = [];
function tempRepo(prefix = 'r006-test-') {
  const repo = createSyntheticTestRepo(prefix);
  roots.push(repo.root);
  return repo;
}

test.after(() => {
  for (const root of roots) {
    try { rmSync(root, { recursive: true, force: true }); } catch {}
  }
});

function productTreeDigest() {
  const root = process.cwd();
  const listed = spawnSync('git', ['ls-files', '--', 'apps', 'packages', 'services', 'scripts', 'docs/TRACE-000-100-CANONICAL.md'], { cwd: root, encoding: 'utf8' });
  const files = listed.stdout.split(/\r?\n/u).filter(Boolean).sort();
  const hash = createHash('sha256');
  for (const path of files) {
    hash.update(path).update('\0').update(readFileSync(join(root, path))).update('\0');
  }
  return { digest: hash.digest('hex'), count: files.length };
}

const baselineProductDigest = productTreeDigest();

// -------------------------------------------------------------
// 1. Certifier lifecycle & configuration
// -------------------------------------------------------------
test('R6-01: certifier start, record progress, save state, and complete', () => {
  const repo = tempRepo();
  const evidenceDir = join(repo.root, '.trace-autopilot', 'evidence-1');
  const config = createAcceleratedConfig({
    certificationRunId: 'test-run-1',
    evidenceDirectory: evidenceDir
  });
  const certifier = new ReliabilityCertifier({ config, repositoryRoot: repo.root });
  assert.equal(certifier.certState.state, CertificationState.NOT_STARTED);

  certifier.start();
  assert.equal(certifier.certState.state, CertificationState.RUNNING);
  assert.ok(certifier.certState.startTimestamp);

  certifier.recordScenario({
    scenarioId: 'scen-1',
    stagesAccepted: 2,
    operations: 10,
    result: 'PASS'
  });
  assert.equal(certifier.certState.stagesAccepted, 2);
  assert.equal(certifier.certState.totalOperations, 10);
  assert.equal(certifier.certState.completedScenarios, 1);

  const summary = certifier.complete();
  assert.equal(summary.state, CertificationState.COMPLETED_PASS);
  assert.equal(summary.stagesAccepted, 2);
  assert.ok(existsSync(join(evidenceDir, 'summary.json')));
  assert.ok(existsSync(join(evidenceDir, 'events.jsonl')));
});

test('R6-02: deterministic scenario seeds and schedules', () => {
  const sched1 = createFullCertificationSchedule('seed-alpha');
  const sched2 = createFullCertificationSchedule('seed-alpha');
  assert.equal(sched1.scenarios.length, sched2.scenarios.length);
  assert.ok(sched1.scenarios.length > 20);
  assert.equal(sched1.scenarios[0].scenarioId, sched2.scenarios[0].scenarioId);
});

test('R6-03: certification state persistence and reload', () => {
  const repo = tempRepo();
  const evidenceDir = join(repo.root, '.trace-autopilot', 'evidence-persist');
  const config = createAcceleratedConfig({
    certificationRunId: 'persist-run-1',
    evidenceDirectory: evidenceDir
  });

  const c1 = new ReliabilityCertifier({ config, repositoryRoot: repo.root });
  c1.start();
  c1.recordScenario({ scenarioId: 'scen-p1', stagesAccepted: 5, operations: 25, result: 'PASS' });
  c1.saveState();

  // Reload with same runId
  const c2 = new ReliabilityCertifier({ config, repositoryRoot: repo.root });
  assert.equal(c2.certState.certificationRunId, 'persist-run-1');
  assert.equal(c2.certState.stagesAccepted, 5);
  assert.equal(c2.certState.totalOperations, 25);
  assert.equal(c2.certState.completedScenarios, 1);
});

test('R6-04: certification pause and resume preserves monotonic elapsed time', async () => {
  const repo = tempRepo();
  const evidenceDir = join(repo.root, '.trace-autopilot', 'evidence-pause');
  const config = createAcceleratedConfig({
    certificationRunId: 'pause-run-1',
    evidenceDirectory: evidenceDir
  });

  const cert = new ReliabilityCertifier({ config, repositoryRoot: repo.root });
  cert.start();
  await new Promise(r => setTimeout(r, 20));

  cert.pause();
  assert.equal(cert.certState.state, CertificationState.PAUSED);
  const pausedElapsed = cert.certState.elapsedMs;
  assert.ok(pausedElapsed >= 15);

  cert.resume();
  assert.equal(cert.certState.state, CertificationState.RUNNING);
  assert.ok(cert.getElapsedMs() >= pausedElapsed);
});

// -------------------------------------------------------------
// 2. Synthetic Roadmap & Invariant Monitor
// -------------------------------------------------------------
test('R6-05: synthetic canonical roadmap generates 50 milestones with 100 A/B stages', () => {
  const roadmap = generateSyntheticRoadmap(50);
  assert.equal(roadmap.length, 100);
  assert.equal(roadmap[0], 'SYNTH-001A');
  assert.equal(roadmap[1], 'SYNTH-001B');
  assert.equal(roadmap[98], 'SYNTH-050A');
  assert.equal(roadmap[99], 'SYNTH-050B');
});

test('R6-06: invariant monitor detects stage skip and out-of-order stages', () => {
  const monitor = new InvariantMonitor();
  const roadmap = generateSyntheticRoadmap(10);

  // Normal progression
  const ok1 = monitor.checkStageOrder('SYNTH-001A', 'SYNTH-001B', roadmap);
  assert.equal(ok1.passed, true);

  // Skip stage
  const skip = monitor.checkStageOrder('SYNTH-001A', 'SYNTH-002A', roadmap);
  assert.equal(skip.passed, false);
  assert.equal(skip.violation.invariantId, InvariantId.NO_STAGE_SKIP);
  assert.equal(monitor.hasFatalViolation(), true);
});

test('R6-07: invariant monitor detects target instability', () => {
  const monitor = new InvariantMonitor();
  const ok = monitor.checkTargetStability('SYNTH-010B', 'SYNTH-010B');
  assert.equal(ok.passed, true);

  const unstable = monitor.checkTargetStability('SYNTH-010B', 'SYNTH-020B');
  assert.equal(unstable.passed, false);
  assert.equal(unstable.violation.invariantId, InvariantId.TARGET_STABLE);
});

test('R6-08: invariant monitor enforces verifier and review gates', () => {
  const monitor = new InvariantMonitor();

  // Verifier fail while engine tries to advance
  const vFail = monitor.checkVerifierGate('FAIL', RunState.ADVANCING);
  assert.equal(vFail.passed, false);
  assert.equal(vFail.violation.invariantId, InvariantId.VERIFIER_FAIL_NO_ADVANCE);

  // Review fail while engine tries to advance
  const rFail = monitor.checkReviewGate('FAIL', RunState.ADVANCING);
  assert.equal(rFail.passed, false);
  assert.equal(rFail.violation.invariantId, InvariantId.REVIEW_FAIL_NO_ADVANCE);

  // Gates pass
  assert.equal(monitor.checkVerifierGate('PASS', RunState.ADVANCING).passed, true);
  assert.equal(monitor.checkReviewGate('PASS', RunState.ADVANCING).passed, true);
});

test('R6-09: invariant monitor blocks self-review', () => {
  const monitor = new InvariantMonitor();
  const ok = monitor.checkReviewIndependence('gemini-developer', 'codex-reviewer');
  assert.equal(ok.passed, true);

  const self = monitor.checkReviewIndependence('gemini-developer', 'gemini-developer');
  assert.equal(self.passed, false);
  assert.equal(self.violation.invariantId, InvariantId.NO_SELF_REVIEW);
});

test('R6-10: invariant monitor enforces promotion exactly-once and checkpoint before advance', () => {
  const monitor = new InvariantMonitor();

  // Promotion once
  assert.equal(monitor.checkPromotionCount('SYNTH-001A', [{ stageId: 'SYNTH-001A', success: true }]).passed, true);

  // Duplicate promotion
  const dup = monitor.checkPromotionCount('SYNTH-001A', [
    { stageId: 'SYNTH-001A', success: true },
    { stageId: 'SYNTH-001A', success: true }
  ]);
  assert.equal(dup.passed, false);
  assert.equal(dup.violation.invariantId, InvariantId.PROMOTION_EXACTLY_ONCE);

  // Checkpoint before advance
  assert.equal(monitor.checkCheckpointBeforeAdvance(true, true).passed, true);
  const noCp = monitor.checkCheckpointBeforeAdvance(false, true);
  assert.equal(noCp.passed, false);
  assert.equal(noCp.violation.invariantId, InvariantId.CHECKPOINT_BEFORE_ADVANCE);
});

// -------------------------------------------------------------
// 3. Multi-Stage Progression & Accumulation
// -------------------------------------------------------------
test('R6-11: multi-stage synthetic progression accumulates source mutations', async () => {
  const repo = tempRepo();
  const roadmap = ['SYNTH-001A', 'SYNTH-001B', 'SYNTH-002A', 'SYNTH-002B'];
  const stateDir = join(repo.root, '.trace-autopilot');
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap,
    stateDirectory: stateDir
  });

  engine.startRunTo('SYNTH-002B');

  // Traverse all 4 stages
  for (const stage of roadmap) {
    // 1. Planning
    await engine.executeNextStep();
    // 2. Implementing
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), `// Stage ${stage}\nexport const s = '${stage}';\n`, 'utf8');
      }
    });
    // 3. Verifying
    await engine.executeNextStep({ mockVerifierPass: true });
    // 4. Reviewing
    await engine.executeNextStep({ mockReviewerPass: true });
    // 5. Advancing
    await engine.executeNextStep();
  }

  assert.equal(engine.state.runState, RunState.TARGET_REACHED);
  assert.equal(engine.state.lastAcceptedStage, 'SYNTH-002B');
  const finalContent = readFileSync(join(repo.root, 'work', 'solution.js'), 'utf8');
  assert.ok(finalContent.includes('SYNTH-002B'));
});

// -------------------------------------------------------------
// 4. Fault Injection & Crash Recovery
// -------------------------------------------------------------
test('R6-12: crash matrix covers all 9 required states', () => {
  const schedule = createCrashMatrix();
  const targets = schedule.scenarios.map(s => s.target);
  const required = [
    FaultTarget.PLANNING, FaultTarget.IMPLEMENTING, FaultTarget.VERIFYING,
    FaultTarget.REPAIRING, FaultTarget.REVIEWING, FaultTarget.ACCEPTING,
    FaultTarget.CHECKPOINTING, FaultTarget.PROMOTING, FaultTarget.ADVANCING
  ];
  for (const req of required) {
    assert.ok(targets.includes(req), `Crash matrix must cover ${req}`);
  }
});

test('R6-13: promotion crash windows recover idempotently', async () => {
  const repo = tempRepo();
  const roadmap = ['SYNTH-001A', 'SYNTH-001B'];
  const stateDir = join(repo.root, '.trace-autopilot');
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap,
    stateDirectory: stateDir
  });

  engine.startRunTo('SYNTH-001A');
  await engine.executeNextStep(); // plan
  await engine.executeNextStep({
    mockImplementer: async (wsDir) => {
      writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 1;\n', 'utf8');
    }
  }); // implement
  await engine.executeNextStep({ mockVerifierPass: true }); // verify
  await engine.executeNextStep({ mockReviewerPass: true }); // review
  assert.equal(engine.state.runState, RunState.ACCEPTING);

  // Simulate crash right in ACCEPTING before promotion snapshot:
  // Re-instantiate engine from stateDirectory
  const recoveredEngine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap,
    stateDirectory: stateDir
  });

  // Next step should execute promotion cleanly and transition to TARGET_REACHED
  const status = await recoveredEngine.executeNextStep();
  assert.equal(status.lastAcceptedStage, 'SYNTH-001A');
  assert.equal(status.runState, RunState.TARGET_REACHED);
});

test('R6-14: journal and destination HEAD disagreement fails safe', () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  const kernel = new FileMemoryKernel({ repositoryRoot: repo.root, stateDirectory: stateDir });

  // Fabricate journal with mismatched acceptedHead
  kernel.appendEvent({
    eventType: EventTypes.STAGE_ACCEPTED,
    stage: 'SYNTH-001A',
    acceptedHead: 'e'.repeat(40) // fake non-existent commit
  });

  const state = {
    ...kernel.loadState({ initialize: true }),
    runId: 'test-recovery-run',
    runState: RunState.PLANNING
  };
  kernel.persistState(state);
  writeFileSync(join(stateDir, 'run-to-state.json'), JSON.stringify(state, null, 2), 'utf8');

  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap: ['SYNTH-001A', 'SYNTH-001B'],
    stateDirectory: stateDir,
    memoryKernel: kernel
  });

  // Must detect disagreement and fail safe
  assert.equal(engine.state.runState, RunState.FAILED_SAFE);
  assert.equal(engine.state.pauseReason, 'DISAGREEMENT_JOURNAL_SOURCE_HEAD');
});

// -------------------------------------------------------------
// 5. Provider routing & capacity handling
// -------------------------------------------------------------
test('R6-15: Codex shared capacity applies to both Sol and Astra', () => {
  let pool = createPoolState();
  pool = updateCapacity(pool, 'codex', { state: 'EXHAUSTED' }, 'OPERATOR', new Date().toISOString());

  const selection = selectDeveloperPool({
    role: 'IMPLEMENTER',
    providers: {
      resolutionHealth: 'HEALTHY',
      profiles: {
        'codex-primary': { host: 'codex', model: 'gpt-5.6-sol', available: true, enabled: true },
        'codex-astra': { host: 'codex', model: 'gpt-6-astra', available: true, enabled: true },
        'gemini-developer': { host: 'antigravity', model: 'gemini-3.8-flash-high', available: false, enabled: false }
      }
    },
    state: { developerPool: pool },
    task: { complexity: 'MEDIUM' }
  });

  // When Codex is exhausted, neither Sol nor Astra can be selected
  assert.equal(selection.eligible, false);
  assert.ok(selection.routingReason.includes('EXHAUSTED') || selection.routingReason.includes('UNAVAILABLE') || selection.routingReason.includes('NO_ELIGIBLE'));
});

test('R6-16: provider outage causes safe pause and resumes when healthy', async () => {
  const repo = tempRepo();
  const roadmap = ['SYNTH-001A', 'SYNTH-001B'];
  const stateDir = join(repo.root, '.trace-autopilot');
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap,
    stateDirectory: stateDir
  });

  engine.startRunTo('SYNTH-001A');
  await engine.executeNextStep(); // plan

  // Force provider exhaustion during implementation
  await engine.executeNextStep({
    forceProviderCapacity: { codex: { state: 'EXHAUSTED' }, antigravity: { state: 'EXHAUSTED' } }
  });

  assert.equal(engine.state.runState, RunState.PAUSED_PROVIDER_CAPACITY);

  // Resume when capacity is restored
  engine.resumeRun({
    providerCapacity: { codex: { state: 'HEALTHY' }, antigravity: { state: 'HEALTHY' } }
  });
  assert.equal(engine.state.runState, RunState.IMPLEMENTING);
});

test('R6-17: repair escalation threshold only routes to Astra after repeated failure', () => {
  let pool = createPoolState();
  const providers = {
    resolutionHealth: 'HEALTHY',
    profiles: {
      'codex-primary': { host: 'codex', model: 'gpt-5.6-sol', available: true, enabled: true, scarcity: 'STANDARD', roles: ['IMPLEMENTER', 'REPAIRER'] },
      'codex-astra': { host: 'codex', model: 'gpt-6-astra', available: true, enabled: true, scarcity: 'SCARCE', roles: ['IMPLEMENTER', 'REPAIRER'] }
    }
  };

  // Normal repair (attempt 1) -> normal developer
  const dev1 = selectDeveloperPool({
    role: 'REPAIRER',
    providers,
    state: { developerPool: pool },
    task: { complexity: 'MEDIUM', normalRepairBudgetExhausted: false }
  });
  assert.equal(dev1.profile, 'codex-primary');

  // Escalated repair (attempt >= 2) -> Astra
  const dev2 = selectDeveloperPool({
    role: 'REPAIRER',
    providers,
    state: { developerPool: pool },
    task: { complexity: 'MEDIUM', normalRepairBudgetExhausted: true }
  });
  assert.equal(dev2.profile, 'codex-astra');
});

// -------------------------------------------------------------
// 6. Daemon Lease & Control Plane
// -------------------------------------------------------------
test('R6-18: daemon lease blocks healthy second instance and recovers stale lease', () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  let now = new Date('2026-01-01T00:00:00Z');
  const inspector = { getIdentity: () => 'proc-identity-1' };

  const lease1 = new DaemonLeaseManager({
    repositoryRoot: repo.root,
    stateDirectory: stateDir,
    processInspector: inspector,
    now: () => now,
    heartbeatTimeoutMs: 1000
  });

  lease1.acquire({ daemonId: 'd-1', pid: 100 });

  const lease2 = new DaemonLeaseManager({
    repositoryRoot: repo.root,
    stateDirectory: stateDir,
    processInspector: inspector,
    now: () => now,
    heartbeatTimeoutMs: 1000
  });

  // Second instance blocked
  assert.throws(() => lease2.acquire({ daemonId: 'd-2', pid: 200 }), { code: 'DAEMON_ALREADY_RUNNING' });

  // Time advances past timeout -> stale lease recovered
  now = new Date('2026-01-01T00:00:05Z');
  assert.equal(lease2.inspect().stale, true);
  const recovered = lease2.acquire({ daemonId: 'd-2', pid: 200 });
  assert.equal(recovered.daemonId, 'd-2');
  assert.equal(recovered.leaseVersion, 2);
});

test('R6-19: control plane command retry is idempotent and conflict fails closed', async () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  const kernel = new FileMemoryKernel({ repositoryRoot: repo.root, stateDirectory: stateDir });
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap: ['TRACE-024A', 'TRACE-024B', 'TRACE-025A', 'TRACE-025B'],
    stateDirectory: stateDir
  });
  const supervisor = new RuntimeSupervisor({ runToEngine: engine, safeAutoResume: false });
  supervisor.start();

  const secret = 'test-secret-0123456789';
  const control = new ControlPlane({
    supervisor,
    memoryKernel: kernel,
    credentials: [{ secret, permission: ControlPermission.MUTATING }],
    maxCommandHistory: 20
  });

  const cmd = {
    schemaVersion: '1.0.0',
    commandId: 'cmd-idemp-1',
    type: 'RUN_TO',
    arguments: { target: 'TRACE-024' }
  };

  const res1 = await control.submit(cmd, { credential: secret });
  const res2 = await control.submit(cmd, { credential: secret }); // exact retry
  assert.deepEqual(res1, res2);

  // Reusing same commandId with conflicting argument fails closed
  await assert.rejects(
    control.submit({ ...cmd, arguments: { target: 'TRACE-025' } }, { credential: secret }),
    { code: 'COMMAND_ID_CONFLICT' }
  );

  await supervisor.shutdownGracefully();
});

test('R6-20: malicious remote inputs are strictly rejected without shell execution', async () => {
  const maliciousVectors = [
    { type: 'MARK_PASS', arguments: {} },
    { type: 'STATUS', arguments: { acceptedHead: 'b'.repeat(40) } },
    { type: 'RUN_TO', arguments: { target: 'TRACE-024', disableVerifier: true } },
    { type: 'RUN_TO', arguments: { target: 'TRACE-024', forceOpus: true } },
    { type: 'RUN_TO', arguments: { target: 'TRACE-024; whoami' } },
    { type: 'RUN_TO', arguments: { target: 'NOT-A-VALID-TARGET' } }
  ];

  for (const cmdPayload of maliciousVectors) {
    const cmd = {
      schemaVersion: '1.0.0',
      commandId: `mal-${randomUUID().slice(0, 8)}`,
      ...cmdPayload
    };

    assert.throws(
      () => validateControlCommand(cmd),
      (err) => err instanceof AutopilotError || err.code?.startsWith('ERR_AUTOPILOT')
    );
  }
});

// -------------------------------------------------------------
// 7. Workspace Churn & Ownership
// -------------------------------------------------------------
test('R6-21: workspace churn creates, seals, promotes and cleans only eligible workspaces', async () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  const wm = new WorkspaceManager({
    repositoryRoot: repo.root,
    stateDirectory: stateDir
  });

  const ws = await wm.createWorkspace({
    runId: 'ws-churn-run',
    baselineHead: repo.head,
    role: 'IMPLEMENTER',
    milestone: 'SYNTH-001',
    stage: 'SYNTH-001A',
    taskId: 'task-churn',
    allowedPaths: ['work/solution.js']
  });

  wm.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const churn = true;\n', 'utf8');

  const sealed = await wm.sealCandidate(ws.workspaceId);
  assert.ok(sealed.candidateDiffHash);

  // Reject workspace
  wm.rejectWorkspace(ws.workspaceId);
  assert.equal(wm.inspectWorkspace(ws.workspaceId).state, WorkspaceState.REJECTED);

  // Cleaning should clean rejected workspace
  const cleaned = await wm.cleanupWorkspaces({ maxRetainedRejected: 0 });
  assert.ok(cleaned.length >= 1);
});

test('R6-22: forged or unowned workspace cleanup is refused', async () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  const wm = new WorkspaceManager({
    repositoryRoot: repo.root,
    stateDirectory: stateDir
  });

  // Create foreign directory inside workspaces root without workspace.json
  const foreignDir = join(wm.workspacesRoot, 'foreign-dir');
  mkdirSync(foreignDir, { recursive: true });

  await assert.rejects(
    wm.destroyWorkspace(foreignDir),
    { code: 'ERR_AUTOPILOT_UNOWNED_WORKSPACE_CLEANUP_REFUSED' }
  );
});

// -------------------------------------------------------------
// 8. Durable Memory & Journal Faults
// -------------------------------------------------------------
test('R6-23: event journal recovers from partial trailing line', () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  mkdirSync(stateDir, { recursive: true });
  const journalPath = join(stateDir, 'journal.jsonl');

  const journal = new EventJournal(journalPath);
  journal.append({ eventType: EventTypes.AUTOPILOT_STARTED });
  journal.append({ eventType: EventTypes.RUN_TO_STARTED, target: 'SYNTH-001B' });

  // Simulate partial write at tail (no trailing newline)
  const raw = readFileSync(journalPath, 'utf8');
  writeFileSync(journalPath, raw + '{"schemaVersion":1,"sequence":3,"eventTy', 'utf8');

  // Reloading journal should isolate partial tail and read valid prefix
  const reloaded = new EventJournal(journalPath);
  const events = reloaded.readEvents();
  assert.equal(events.length, 2);
  assert.equal(events[0].eventType, EventTypes.AUTOPILOT_STARTED);
  assert.equal(events[1].eventType, EventTypes.RUN_TO_STARTED);
});

test('R6-24: event journal interior corruption fails closed', () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  mkdirSync(stateDir, { recursive: true });
  const journalPath = join(stateDir, 'journal.jsonl');

  const journal = new EventJournal(journalPath);
  journal.append({ eventType: EventTypes.AUTOPILOT_STARTED });
  journal.append({ eventType: EventTypes.RUN_TO_STARTED });
  journal.append({ eventType: EventTypes.STAGE_ACCEPTED });

  // Corrupt the SECOND line (interior)
  const lines = readFileSync(journalPath, 'utf8').trim().split('\n');
  lines[1] = '{ corrupt json line';
  writeFileSync(journalPath, lines.join('\n') + '\n', 'utf8');

  const reloaded = new EventJournal(journalPath);
  assert.throws(() => reloaded.readEvents(), { code: 'ERR_AUTOPILOT_JOURNAL_CORRUPT' });
});

// -------------------------------------------------------------
// 9. Watchdog & Child Containment
// -------------------------------------------------------------
test('R6-25: watchdog terminates owned child and preserves unowned or reused PID', () => {
  const repo = tempRepo();
  const stateDir = join(repo.root, '.trace-autopilot');
  const kernel = new FileMemoryKernel({ repositoryRoot: repo.root, stateDirectory: stateDir });

  const identities = new Map([
    [501, 'ident-owned-501'],
    [502, 'ident-other-502']
  ]);
  const terminated = [];

  const watchdog = new OwnershipWatchdog({
    repositoryRoot: repo.root,
    memoryKernel: kernel,
    processInspector: { getIdentity: (pid) => identities.get(pid) || null },
    terminator: { terminate: (pid) => { terminated.push(pid); return true; } },
    now: () => new Date('2026-01-01T00:05:00Z')
  });

  // Register owned child timed out at 00:01:00
  watchdog.register({
    pid: 501,
    workspaceId: 'ws-501',
    operationId: 'op-501',
    timeoutAt: '2026-01-01T00:01:00Z'
  });

  // Register child where identity changed (PID reused)
  watchdog.register({
    pid: 502,
    workspaceId: 'ws-502',
    operationId: 'op-502',
    timeoutAt: '2026-01-01T00:01:00Z'
  });
  identities.set(502, 'ident-reused-different');

  const actions = watchdog.check();
  assert.deepEqual(terminated, [501]);
  assert.equal(actions.find(a => a.pid === 501).action, 'TERMINATED');
  assert.equal(actions.find(a => a.pid === 502).action, 'UNOWNED_PRESERVED');
});

// -------------------------------------------------------------
// 10. Secrets, Redaction, and Offline Invariants
// -------------------------------------------------------------
test('R6-26: sensitive credentials and tokens are redacted from evidence and journal', () => {
  const raw = {
    message: 'Error with Bearer sk-ant-api03-12345678901234567890123456789012 and token=secretToken1234',
    apiKey: 'sk-12345678901234567890123456789012',
    normalField: 'acceptable output'
  };
  const redacted = redactSensitiveData(raw);
  const str = JSON.stringify(redacted);
  assert.ok(!str.includes('sk-ant-api03'));
  assert.ok(!str.includes('sk-1234567890'));
  assert.ok(str.includes('[REDACTED]'));
});

test('R6-27: zero runtime LLM inference invariant holds across all operations', () => {
  const monitor = new InvariantMonitor();
  const counters = { gemini: 0, sol: 0, astra: 0, opus: 0 };
  assert.equal(monitor.checkRuntimeInference(counters).passed, true);

  const leaked = { gemini: 1, sol: 0, astra: 0, opus: 0 };
  const fail = monitor.checkRuntimeInference(leaked);
  assert.equal(fail.passed, false);
  assert.equal(fail.violation.invariantId, InvariantId.ZERO_RUNTIME_INFERENCE);
});

// -------------------------------------------------------------
// 11. Product Tree Protection & Milestone Boundaries
// -------------------------------------------------------------
test('R6-28: TRACE product tree remains completely untouched during tests', () => {
  const current = productTreeDigest();
  assert.equal(current.digest, baselineProductDigest.digest);
  assert.equal(current.count, baselineProductDigest.count);
});

test('R6-29: TRACE-016B remains DESIGNED / NOT IMPLEMENTED', () => {
  const stateDoc = readFileSync(join(process.cwd(), 'docs', 'PROJECT_STATE.md'), 'utf8');
  assert.ok(stateDoc.includes('TRACE-016A — COMPLETE / LOCKED PASS'));
  assert.ok(stateDoc.includes('Next milestone:         TRACE-016B'));
  assert.ok(!stateDoc.includes('TRACE-016B — COMPLETE'));
});
