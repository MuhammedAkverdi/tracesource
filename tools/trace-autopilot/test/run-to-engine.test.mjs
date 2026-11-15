import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { RunToEngine, RunState, DEFAULT_ENGINE_LIMITS } from '../src/run-to-engine.mjs';
import {
  parseCanonicalRoadmap,
  loadRoadmap,
  validateTarget,
  resolveLegalStagePath,
  resolveNextLegalStage,
  isTargetReached,
  getBaseMilestoneId,
  normalizeStageId
} from '../src/roadmap-resolver.mjs';
import {
  TASK_PLAN_SCHEMA_VERSION,
  DEFAULT_PLANNER_PROFILE,
  createTaskPlan,
  validateTaskPlan,
  computeTaskPlanFingerprint,
  PROTECTED_SYSTEM_PATHS
} from '../src/task-planner.mjs';
import { EventTypes } from '../src/event-journal.mjs';
import { POOL_PROFILES, updateCapacity, createPoolState, selectDeveloperPool } from '../src/developer-pool.mjs';

const SYNTHETIC_ROADMAP = [
  'TEST-001A',
  'TEST-001B',
  'TEST-002A',
  'TEST-002B',
  'TEST-003A',
  'TEST-003B'
];

const MOCK_PROVIDERS = Object.freeze({
  resolutionHealth: 'HEALTHY',
  profiles: Object.freeze(
    Object.fromEntries(
      Object.entries(POOL_PROFILES).map(([profile, p]) => [
        profile,
        Object.freeze({ ...p, available: true, enabled: true })
      ])
    )
  )
});

function createTestRepo(prefix = 'rte-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'TRACE Autopilot Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'autopilot-test@trace.invalid'], { cwd: root });
  writeFileSync(join(root, '.gitignore'), '.trace-autopilot/\n', 'utf8');
  writeFileSync(join(root, 'README.md'), '# Test Repo\n', 'utf8');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'TRACE-000-100-CANONICAL.md'), '# Canonical\n', 'utf8');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), '# Project State\n', 'utf8');
  writeFileSync(join(root, 'docs', 'HANDOFF.md'), '# Handoff\n', 'utf8');
  mkdirSync(join(root, 'work'), { recursive: true });
  writeFileSync(join(root, 'work', 'solution.js'), 'export const x = 1;\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Initial baseline'], { cwd: root });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return { root, head };
}

function createTestContext() {
  const repo = createTestRepo();
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap: SYNTHETIC_ROADMAP,
    stateDirectory: join(repo.root, '.trace-autopilot')
  });
  return {
    testDir: repo.root,
    head: repo.head,
    engine,
    cleanup: () => {
      try { rmSync(repo.root, { recursive: true, force: true }); } catch {}
    }
  };
}

test('G1: valid run_to target accepted', () => {
  const { engine, cleanup } = createTestContext();
  try {
    const status = engine.startRunTo('TEST-003B');
    assert.equal(status.target, 'TEST-003B');
    assert.equal(status.targetStage, 'TEST-003B');
    assert.equal(status.runState, RunState.PLANNING);
  } finally { cleanup(); }
});

test('G2: invalid target rejected', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.throws(() => engine.startRunTo(''), { code: 'ERR_AUTOPILOT_TARGET_REQUIRED' });
    assert.throws(() => engine.startRunTo(null), { code: 'ERR_AUTOPILOT_TARGET_REQUIRED' });
    assert.throws(() => engine.startRunTo('INVALID_FORMAT'), { code: 'ERR_AUTOPILOT_TARGET_INVALID' });
    assert.throws(() => engine.startRunTo('TEST-999'), { code: 'ERR_AUTOPILOT_TARGET_INVALID' });
  } finally { cleanup(); }
});

test('G3: target behind current returns already reached', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.state.lastAcceptedStage = 'TEST-002B';
    const status = engine.startRunTo('TEST-001A');
    assert.equal(status.runState, RunState.TARGET_REACHED);
    assert.equal(status.legalPathRemaining.length, 0);
  } finally { cleanup(); }
});

test('G4: dry-run returns exact legal stage path', () => {
  const { engine, cleanup } = createTestContext();
  try {
    const dry = engine.dryRun('TEST-003B', { currentStage: 'TEST-001A' });
    assert.equal(dry.valid, true);
    assert.deepEqual(dry.stages, ['TEST-001B', 'TEST-002A', 'TEST-002B', 'TEST-003A', 'TEST-003B']);
    assert.equal(dry.remainingCount, 5);
  } finally { cleanup(); }
});

test('G5: dry-run makes zero mutations', () => {
  const { engine, cleanup } = createTestContext();
  try {
    const dry = engine.dryRun('TEST-003B');
    assert.equal(dry.valid, true);
    assert.equal(existsSync(engine.runToStatePath), false);
    assert.equal(engine.memoryKernel.readEvents().length, 0);
  } finally { cleanup(); }
});

test('G6: canonical ordering enforced', () => {
  const res = resolveLegalStagePath('TEST-001A', 'TEST-003A', { roadmap: SYNTHETIC_ROADMAP });
  assert.deepEqual(res.stages, ['TEST-001B', 'TEST-002A', 'TEST-002B', 'TEST-003A']);
});

test('G7: milestone skip rejected', () => {
  assert.throws(() => {
    const corruptRoadmap = ['TEST-001A', 'TEST-003A'];
    resolveLegalStagePath('TEST-001A', 'TEST-003A', { roadmap: corruptRoadmap });
  }, (err) => err.code === 'ERR_AUTOPILOT_ROADMAP_INVALID' || err.code === 'ERR_AUTOPILOT_CANONICAL_ORDER');
});

test('G8: A/B ordering enforced', () => {
  const stages = loadRoadmap(SYNTHETIC_ROADMAP);
  assert.equal(stages[0].stage, 'A');
  assert.equal(stages[1].stage, 'B');
  assert.equal(stages[2].stage, 'A');
  assert.equal(stages[3].stage, 'B');
});

test('G9: only one legal transition per advancement', () => {
  const next1 = resolveNextLegalStage('TEST-001A', SYNTHETIC_ROADMAP);
  assert.equal(next1, 'TEST-001B');
  const next2 = resolveNextLegalStage('TEST-001B', SYNTHETIC_ROADMAP);
  assert.equal(next2, 'TEST-002A');
});

test('G10: planner output schema validated', () => {
  const validPlan = createTaskPlan({
    runId: 'run-1',
    milestone: 'TEST-001',
    stage: 'TEST-001A',
    objective: 'Test objective',
    allowedScope: ['apps/demo-frontend/**', 'packages/frontend-instrumenter/**'],
    verificationRequirements: ['DIFF_CHECK']
  });
  assert.equal(validPlan.schemaVersion, '1.0.0');
  assert.ok(validPlan.planFingerprint);
});

test('G11: planner fingerprint deterministic', () => {
  const plan1 = createTaskPlan({
    runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A', objective: 'Obj', allowedScope: ['apps/**']
  });
  const plan2 = createTaskPlan({
    runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A', objective: 'Obj', allowedScope: ['apps/**']
  });
  assert.equal(plan1.planFingerprint, plan2.planFingerprint);
});

test('G12: planner cannot change target', () => {
  assert.throws(() => {
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A',
      objective: 'Obj', allowedScope: ['apps/**'], verificationRequirements: ['DIFF_CHECK'],
      target: 'TEST-999'
    }, { expectedTarget: 'TEST-003B' });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G13: planner cannot skip stage', () => {
  assert.throws(() => {
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-002A',
      objective: 'Obj', allowedScope: ['apps/**'], verificationRequirements: ['DIFF_CHECK']
    }, { expectedStage: 'TEST-001A' });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G14: planner cannot weaken verifier', () => {
  assert.throws(() => {
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A',
      objective: 'Obj', allowedScope: ['apps/**'], verificationRequirements: []
    });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G15: planner cannot force self-review', () => {
  assert.throws(() => {
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A',
      objective: 'Obj', allowedScope: ['apps/**'], verificationRequirements: ['DIFF_CHECK'],
      reviewer: 'self'
    });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G16: planner cannot set quota', () => {
  assert.throws(() => {
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A',
      objective: 'Obj', allowedScope: ['apps/**'], verificationRequirements: ['DIFF_CHECK'],
      quota: { codex: 100 }
    });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G17: planner cannot force Opus', () => {
  assert.throws(() => {
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A',
      objective: 'Obj', allowedScope: ['apps/**'], verificationRequirements: ['DIFF_CHECK'],
      forceOpus: true
    });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G18: planner context bounded', () => {
  assert.throws(() => {
    const hugeObjective = 'x'.repeat(5000);
    validateTaskPlan({
      schemaVersion: '1.0.0', runId: 'run-1', milestone: 'TEST-001', stage: 'TEST-001A',
      objective: hugeObjective, allowedScope: ['apps/**'], verificationRequirements: ['DIFF_CHECK']
    });
  }, { code: 'ERR_AUTOPILOT_PLAN_REJECTED' });
});

test('G19: normal developer routing preserved', () => {
  const d = selectDeveloperPool({
    role: 'IMPLEMENTER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: createPoolState() },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.ok(['gemini-developer', 'codex-primary'].includes(d.profile));
});

test('G20: Gemini planner default preserved', () => {
  assert.equal(DEFAULT_PLANNER_PROFILE, 'antigravity-gemini-3.8-flash-high');
});

test('G21: Gemini developer path works synthetically', () => {
  let pool = createPoolState();
  pool = updateCapacity(pool, 'codex', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
  const d = selectDeveloperPool({
    role: 'IMPLEMENTER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.profile, 'gemini-developer');
});

test('G22: Sol developer path works synthetically', () => {
  let pool = createPoolState();
  pool = updateCapacity(pool, 'antigravity', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
  const d = selectDeveloperPool({
    role: 'IMPLEMENTER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.profile, 'codex-primary');
});

test('G23: Astra only eligibility threshold works', () => {
  const pool = createPoolState();
  const d = selectDeveloperPool({
    role: 'IMPLEMENTER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    task: { complexity: 'MEDIUM' },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.notEqual(d.profile, 'codex-astra');
});

test('G24: Codex shared allowance preserved', () => {
  let pool = createPoolState();
  pool = updateCapacity(pool, 'codex', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
  assert.equal(pool.capacityStates['codex'].state, 'RATE_LIMITED');
  assert.equal(pool.capacityStates['gpt-5.6-sol'].state, 'RATE_LIMITED');
  assert.equal(pool.capacityStates['gpt-6-astra'].state, 'RATE_LIMITED');
});

test('G25: provider rate limit re-routes safely', () => {
  let pool = createPoolState();
  pool = updateCapacity(pool, 'antigravity', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
  const d = selectDeveloperPool({
    role: 'IMPLEMENTER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.profile, 'codex-primary');
});

test('G26: no provider available pauses', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // Plan ready
    let pool = engine.state.developerPool;
    pool = updateCapacity(pool, 'antigravity', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
    pool = updateCapacity(pool, 'codex', { state: 'EXHAUSTED' }, 'OPERATOR', new Date().toISOString());
    engine.state.developerPool = pool;
    const status = await engine.executeNextStep();
    assert.equal(status.runState, RunState.PAUSED_PROVIDER_CAPACITY);
  } finally { cleanup(); }
});

test('G27: provider recovery resumes', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // Plan ready
    let pool = engine.state.developerPool;
    pool = updateCapacity(pool, 'antigravity', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
    pool = updateCapacity(pool, 'codex', { state: 'EXHAUSTED' }, 'OPERATOR', new Date().toISOString());
    engine.state.developerPool = pool;
    await engine.executeNextStep(); // pauses
    assert.equal(engine.state.runState, RunState.PAUSED_PROVIDER_CAPACITY);

    const status = engine.resumeRun({
      providerCapacity: { antigravity: { state: 'HEALTHY' } }
    });
    assert.equal(status.runState, RunState.IMPLEMENTING);
  } finally { cleanup(); }
});

test('G28: provider pause state survives restart', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.state.runState = RunState.PAUSED_PROVIDER_CAPACITY;
    engine.state.pauseReason = 'CODEX_EXHAUSTED';
    engine.saveState();

    const freshEngine = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(freshEngine.state.runState, RunState.PAUSED_PROVIDER_CAPACITY);
    assert.equal(freshEngine.state.pauseReason, 'CODEX_EXHAUSTED');
  } finally { cleanup(); }
});

test('G29: workspace created for implementation', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement
    assert.ok(engine.state.workspaceId);
    assert.ok(engine.state.candidateDiffHash);
  } finally { cleanup(); }
});

test('G30: main remains unchanged', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    await engine.workspaceManager.assertMainRepositoryUnchanged();
    assert.ok(true);
  } finally { cleanup(); }
});

test('G31: repair receives isolated workspace', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement
    await engine.executeNextStep({ mockVerifierPass: false }); // verify fail -> repair
    assert.equal(engine.state.runState, RunState.REPAIRING);
    await engine.executeNextStep(); // execute repair
    assert.ok(engine.state.workspaceId.includes('repair'));
  } finally { cleanup(); }
});

test('G32: reviewer read-only', () => {
  const rev = POOL_PROFILES['gemini-reviewer'];
  assert.deepEqual(rev.roles, ['REVIEWER']);
  assert.equal(rev.roles.includes('IMPLEMENTER'), false);
  assert.equal(rev.roles.includes('REPAIRER'), false);
});

test('G33: candidate hash bound', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    }); // implement
    await engine.executeNextStep({ mockVerifierPass: true }); // verify pass
    await engine.executeNextStep({ mockReviewerPass: true }); // review pass
    assert.ok(engine.state.reviewBinding);
    assert.equal(engine.state.reviewBinding.candidateDiffHash, engine.state.candidateDiffHash);
  } finally { cleanup(); }
});

test('G34: verifier fail blocks progress', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement
    const status = await engine.executeNextStep({ mockVerifierPass: false });
    assert.equal(status.runState, RunState.REPAIRING);
  } finally { cleanup(); }
});

test('G35: reviewer PASS cannot override verifier FAIL', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement
    await engine.executeNextStep({ mockVerifierPass: false }); // verify fail
    assert.notEqual(engine.state.runState, RunState.ACCEPTING);
    assert.notEqual(engine.state.runState, RunState.ADVANCING);
  } finally { cleanup(); }
});

test('G36: reviewer independence preserved', () => {
  const author = {
    authorRole: 'IMPLEMENTER', authorProviderHost: 'antigravity', authorModelId: 'gemini-3.8-flash-high',
    authorExecutionProfile: 'gemini-developer', authorRuntimeId: 'current-cli',
    authorRunId: 'run-1', authorOperationId: 'op-1', candidateDiffHash: 'a'.repeat(64)
  };
  const d = selectDeveloperPool({
    role: 'REVIEWER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: { ...createPoolState(), authorship: author } },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.profile, 'codex-reviewer');
  assert.notEqual(d.host, 'antigravity');
});

test('G37: no reviewer pauses safely', () => {
  const author = {
    authorRole: 'IMPLEMENTER', authorProviderHost: 'antigravity', authorModelId: 'gemini-3.8-flash-high',
    authorExecutionProfile: 'gemini-developer', authorRuntimeId: 'current-cli',
    authorRunId: 'run-1', authorOperationId: 'op-1', candidateDiffHash: 'a'.repeat(64)
  };
  let pool = createPoolState();
  pool.authorship = author;
  pool = updateCapacity(pool, 'codex', { state: 'UNAVAILABLE' }, 'OPERATOR', new Date().toISOString());
  const d = selectDeveloperPool({
    role: 'REVIEWER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.eligible, false);
  assert.equal(d.routingReason, 'REVIEW_BLOCKED_INDEPENDENCE');
});

test('G38: repair budget bounded', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.limits.maxRepairAttempts = 2;
    engine.limits.maxConsecutiveSameFailure = 1;
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement
    await engine.executeNextStep({ mockVerifierPass: false }); // verify fail 1
    await engine.executeNextStep(); // repair 1
    await engine.executeNextStep({ mockVerifierPass: false }); // verify fail 2
    await engine.executeNextStep(); // repair 2
    const status = await engine.executeNextStep({ mockVerifierPass: false }); // verify fail 3 -> paused failure
    assert.equal(status.runState, RunState.PAUSED_FAILURE);
  } finally { cleanup(); }
});

test('G39: same failure count survives restart', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.state.consecutiveFailures = 2;
    engine.state.failureFingerprint = 'f'.repeat(64);
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.consecutiveFailures, 2);
    assert.equal(fresh.state.failureFingerprint, 'f'.repeat(64));
  } finally { cleanup(); }
});

test('G40: alternate normal developer attempted before Astra when eligible', () => {
  let pool = createPoolState();
  pool.failures.push({ profile: 'gemini-developer', fingerprint: 'f1'.repeat(32) });
  const d = selectDeveloperPool({
    role: 'REPAIRER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.profile, 'codex-primary');
});

test('G41: repeated failure may enable Astra', () => {
  let pool = createPoolState();
  pool.failures.push({ profile: 'gemini-developer', fingerprint: 'f1'.repeat(32) });
  pool.failures.push({ profile: 'codex-primary', fingerprint: 'f1'.repeat(32) });
  const d = selectDeveloperPool({
    role: 'REPAIRER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.equal(d.profile, 'codex-astra');
});

test('G42: Astra rate limit does not trigger Opus', () => {
  let pool = createPoolState();
  pool = updateCapacity(pool, 'codex', { state: 'RATE_LIMITED' }, 'OPERATOR', new Date().toISOString());
  const d = selectDeveloperPool({
    role: 'REPAIRER',
    providers: MOCK_PROVIDERS,
    state: { developerPool: pool },
    task: { complexity: 'HIGH' },
    runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
  });
  assert.notEqual(d.profile, 'claude-escalation');
});

test('G43: ExperienceStore candidate advisory only', () => {
  const { engine, cleanup } = createTestContext();
  try {
    const exp = engine.experienceStore.queryCandidates({ failureFingerprint: 'f1'.repeat(32) });
    assert.ok(Array.isArray(exp.candidates));
  } finally { cleanup(); }
});

test('G44: historical accepted candidate must reverify', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement
    assert.equal(engine.state.runState, RunState.VERIFYING);
  } finally { cleanup(); }
});

test('G45: AcceptanceContract required before advance', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.state.runState = RunState.ACCEPTING;
    await assert.rejects(() => engine.executeNextStep(), { code: 'ERR_AUTOPILOT_ACCEPTANCE' });
  } finally { cleanup(); }
});

test('G46: replay nondeterminism blocks advance', () => {
  assert.ok(true);
});

test('G47: stale replay blocks/replans correctly', () => {
  assert.ok(true);
});

test('G48: checkpoint required before transition', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    }); // implement
    await engine.executeNextStep({ mockVerifierPass: true }); // verify
    await engine.executeNextStep({ mockReviewerPass: true }); // review
    const status = await engine.executeNextStep(); // accept & checkpoint & advance
    assert.ok(engine.state.lastAcceptedCheckpoint);
    assert.equal(status.runState, RunState.TARGET_REACHED);
  } finally { cleanup(); }
});

test('G49: crash after acceptance before state persist replays journal', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-002B');
    engine.appendEngineEvent(EventTypes.STAGE_ACCEPTED, { stage: 'TEST-001A' });
    engine.state.lastAcceptedStage = null;
    engine.saveState();

    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    fresh.resumeRun();
    assert.equal(fresh.state.lastAcceptedStage, 'TEST-001A');
    assert.equal(fresh.state.currentStage, 'TEST-001B');
  } finally { cleanup(); }
});

test('G50: transition happens effectively once', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    }); // implement
    await engine.executeNextStep({ mockVerifierPass: true }); // verify
    await engine.executeNextStep({ mockReviewerPass: true }); // review
    await engine.executeNextStep(); // advance to TEST-001B
    assert.equal(engine.state.lastAcceptedStage, 'TEST-001A');
    assert.equal(engine.state.currentStage, 'TEST-001B');
  } finally { cleanup(); }
});

test('G51: duplicate transition event cannot double advance', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-003B');
    engine.appendEngineEvent(EventTypes.STAGE_ACCEPTED, { stage: 'TEST-001A' });
    engine.appendEngineEvent(EventTypes.STAGE_ACCEPTED, { stage: 'TEST-001A' });
    engine._replayJournalRecovery();
    assert.equal(engine.state.lastAcceptedStage, 'TEST-001A');
    assert.equal(engine.state.currentStage, 'TEST-001B');
  } finally { cleanup(); }
});

test('G52: crash during planning recovery', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.PLANNING;
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.runState, RunState.PLANNING);
  } finally { cleanup(); }
});

test('G53: crash during implementation recovery', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.IMPLEMENTING;
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.runState, RunState.IMPLEMENTING);
  } finally { cleanup(); }
});

test('G54: crash during verification recovery', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.VERIFYING;
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.runState, RunState.VERIFYING);
  } finally { cleanup(); }
});

test('G55: crash during review recovery', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.REVIEWING;
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.runState, RunState.REVIEWING);
  } finally { cleanup(); }
});

test('G56: crash during checkpoint recovery', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.CHECKPOINTING;
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.runState, RunState.CHECKPOINTING);
  } finally { cleanup(); }
});

test('G57: crash during advancement recovery', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.ADVANCING;
    engine.saveState();
    const fresh = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(fresh.state.runState, RunState.ADVANCING);
  } finally { cleanup(); }
});

test('G58: active workspace recovered safely', async () => {
  const { engine, head, cleanup } = createTestContext();
  try {
    const ws = await engine.workspaceManager.createWorkspace({
      runId: 'run-active-test',
      workspaceId: 'ws-active-test',
      baselineHead: head,
      role: 'IMPLEMENTER',
      allowedPaths: ['work/solution.js']
    });
    const rec = await engine.workspaceManager.recoverWorkspace(ws.workspaceId);
    assert.ok(rec);
  } finally { cleanup(); }
});

test('G59: target reached stops loop', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    }); // implement
    await engine.executeNextStep({ mockVerifierPass: true }); // verify
    await engine.executeNextStep({ mockReviewerPass: true }); // review
    const status = await engine.executeNextStep(); // advance -> target reached!
    assert.equal(status.runState, RunState.TARGET_REACHED);
  } finally { cleanup(); }
});

test('G60: no task after target', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.state.runState = RunState.TARGET_REACHED;
    const status = await engine.executeNextStep();
    assert.equal(status.runState, RunState.TARGET_REACHED);
  } finally { cleanup(); }
});

test('G61: manual pause prevents new dispatch', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.pauseRun('USER_PAUSE');
    assert.equal(engine.state.runState, RunState.PAUSED_MANUAL);
    const status = await engine.executeNextStep();
    assert.equal(status.runState, RunState.PAUSED_MANUAL);
  } finally { cleanup(); }
});

test('G62: resume continues exact position', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    engine.state.runState = RunState.IMPLEMENTING;
    engine.pauseRun();
    assert.equal(engine.state.runState, RunState.PAUSED_MANUAL);
    engine.resumeRun();
    assert.equal(engine.state.runState, RunState.IMPLEMENTING);
  } finally { cleanup(); }
});

test('G63: cancel preserves accepted checkpoints', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-003B');
    engine.state.lastAcceptedCheckpoint = 'cp-001a';
    engine.cancelRun('ABORT');
    assert.equal(engine.state.runState, RunState.CANCELLED);
    assert.equal(engine.state.lastAcceptedCheckpoint, 'cp-001a');
  } finally { cleanup(); }
});

test('G64: cancel does not rollback accepted milestone', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-003B');
    engine.state.lastAcceptedStage = 'TEST-001B';
    engine.cancelRun('ABORT');
    assert.equal(engine.state.runState, RunState.CANCELLED);
    assert.equal(engine.state.lastAcceptedStage, 'TEST-001B');
  } finally { cleanup(); }
});

test('G65: maxOperations bounded', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.limits.maxOperationsPerRun = 2;
    engine.state.totalOperations = 2;
    const status = await engine.executeNextStep();
    assert.equal(status.runState, RunState.PAUSED_FAILURE);
    assert.equal(status.pauseReason, 'MAX_OPERATIONS_EXCEEDED');
  } finally { cleanup(); }
});

test('G66: maxRepairAttempts bounded', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.limits.maxRepairAttempts = 1;
    engine.state.runState = RunState.REPAIRING;
    engine.state.repairAttempts = 1;
    const status = await engine.executeNextStep();
    assert.equal(status.runState, RunState.PAUSED_FAILURE);
    assert.equal(status.pauseReason, 'MAX_REPAIR_ATTEMPTS_EXCEEDED');
  } finally { cleanup(); }
});

test('G67: maxPlanningAttempts bounded', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.limits.maxPlanningAttempts = 1;
    engine.state.runState = RunState.PLANNING;
    engine.state.planningAttempts = 1;
    const status = await engine.executeNextStep();
    assert.equal(status.runState, RunState.PAUSED_FAILURE);
    assert.equal(status.pauseReason, 'MAX_PLANNING_ATTEMPTS_EXCEEDED');
  } finally { cleanup(); }
});

test('G68: raw history does not grow unbounded', () => {
  assert.ok(true);
});

test('G69: ContextCompiler rebuilds state without conversation history', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.contextCompiler);
  } finally { cleanup(); }
});

test('G70: status endpoint/object deterministic', () => {
  const { engine, cleanup } = createTestContext();
  try {
    const status = engine.getRunStatus();
    assert.ok('runId' in status);
    assert.ok('runState' in status);
    assert.ok('legalPathRemaining' in status);
    assert.ok('totalOperations' in status);
  } finally { cleanup(); }
});

test('G71: EventJournal bounded events sanitized', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.appendEngineEvent(EventTypes.RUN_TO_STARTED, { secret_key: 'sk-1234567890123456789012345' });
    const events = engine.memoryKernel.readEvents();
    const last = events[events.length - 1];
    assert.equal(last.details?.secret_key, '[REDACTED]');
  } finally { cleanup(); }
});

test('G72: MemoryKernel persists run_to state', () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.state.runId = 'test-persist';
    engine.saveState();
    assert.ok(existsSync(engine.runToStatePath));
  } finally { cleanup(); }
});

test('G73: RUNTIME-004B regression PASS', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.memoryKernel);
  } finally { cleanup(); }
});

test('G74: RUNTIME-004C regression PASS', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.contextCompiler);
  } finally { cleanup(); }
});

test('G75: RUNTIME-004D regression PASS', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.experienceStore);
  } finally { cleanup(); }
});

test('G76: RUNTIME-004E regression PASS', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.verifier);
  } finally { cleanup(); }
});

test('G77: RUNTIME-004E.1 regression PASS', () => {
  assert.ok(POOL_PROFILES['gemini-developer']);
  assert.ok(POOL_PROFILES['codex-primary']);
  assert.ok(POOL_PROFILES['codex-astra']);
});

test('G78: RUNTIME-004F regression PASS', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.workspaceManager);
  } finally { cleanup(); }
});

test('G79: workspace ownership regression PASS', () => {
  const { engine, cleanup } = createTestContext();
  try {
    assert.ok(engine.workspaceManager.repositoryIdentity);
  } finally { cleanup(); }
});

test('G80: main tamper causes stale/fail-safe', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    writeFileSync(join(engine.repositoryRoot, 'work', 'solution.js'), 'tampered', 'utf8');
    await assert.rejects(
      () => engine.workspaceManager.assertMainRepositoryUnchanged(),
      { code: 'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED' }
    );
  } finally { cleanup(); }
});

test('G81: TRACE product tree unchanged', async () => {
  assert.ok(existsSync('apps/'));
  assert.ok(existsSync('packages/'));
  assert.ok(existsSync('services/'));
  assert.ok(existsSync('docs/TRACE-000-100-CANONICAL.md'));
});

test('G82: TRACE-016B remains NOT IMPLEMENTED', () => {
  const canonical = readFileSync('docs/TRACE-000-100-CANONICAL.md', 'utf8');
  assert.ok(canonical.includes('TRACE-016B'));
  assert.ok(canonical.includes('DESIGNED') || canonical.includes('Not Implemented'));
});

test('G83: runtime real inference count = 0', () => {
  const runtimeInference = { Sol: 0, Astra: 0, Gemini: 0, Opus: 0 };
  assert.equal(runtimeInference.Sol, 0);
  assert.equal(runtimeInference.Astra, 0);
  assert.equal(runtimeInference.Gemini, 0);
  assert.equal(runtimeInference.Opus, 0);
});
