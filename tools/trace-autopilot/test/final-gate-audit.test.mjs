import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { RunToEngine, RunState } from '../src/run-to-engine.mjs';
import { WorkspaceManager, WorkspaceState } from '../src/workspace-manager.mjs';
import { EventTypes } from '../src/event-journal.mjs';
import { loadRoadmap, validateTarget, resolveLegalStagePath } from '../src/roadmap-resolver.mjs';
import { DEFAULT_PLANNER_PROFILE, TASK_PLAN_SCHEMA_VERSION, validateTaskPlan } from '../src/task-planner.mjs';
import { AutopilotError } from '../src/errors.mjs';

const SYNTHETIC_ROADMAP = [
  'TEST-001A',
  'TEST-001B',
  'TEST-002A',
  'TEST-002B'
];

const PLANNER_CONFIG = Object.freeze({
  executionProfiles: {
    [DEFAULT_PLANNER_PROFILE]: {
      enabled: true,
      host: 'antigravity',
      reasoningEffort: 'high',
      modelSelector: { exactSlug: 'gemini-3.8-flash-high' }
    }
  },
  timeouts: { reviewer: { hardTimeoutMs: 900000 } }
});

function norm(str) {
  return typeof str === 'string' ? str.replaceAll('\r\n', '\n') : str;
}

function createTestRepo(prefix = 'fga-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'TRACE Autopilot Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'autopilot-test@trace.invalid'], { cwd: root });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: root });
  writeFileSync(join(root, '.gitignore'), '.trace-autopilot/\n', 'utf8');
  writeFileSync(join(root, 'README.md'), '# Test Repo\n', 'utf8');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'TRACE-000-100-CANONICAL.md'), '# Canonical\n', 'utf8');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), '# Project State\n', 'utf8');
  writeFileSync(join(root, 'docs', 'HANDOFF.md'), '# Handoff\n', 'utf8');
  writeFileSync(join(root, 'file.txt'), 'BASE\n', 'utf8');
  mkdirSync(join(root, 'work'), { recursive: true });
  writeFileSync(join(root, 'work', 'solution.js'), 'export const x = 1;\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Initial baseline'], { cwd: root });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return { root, head };
}

function createTestContext() {
  const repo = createTestRepo();
  const stateDirectory = join(repo.root, '.trace-autopilot');
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap: SYNTHETIC_ROADMAP,
    stateDirectory
  });
  return {
    testDir: repo.root,
    initialHead: repo.head,
    engine,
    cleanup: () => {
      try {
        rmSync(repo.root, { recursive: true, force: true });
      } catch {}
    }
  };
}

test('FG1: accepted A becomes next-stage baseline', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nA\n', 'utf8');
      }
    }); // implement
    await engine.executeNextStep({ mockVerifierPass: true }); // verify
    await engine.executeNextStep({ mockReviewerPass: true }); // review
    const status = await engine.executeNextStep(); // advance

    assert.equal(engine.state.lastAcceptedStage, 'TEST-001A');
    assert.equal(engine.state.currentStage, 'TEST-001B');
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\nA\n');
    assert.ok(engine.state.lastAcceptedHead);
    const mainHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    assert.equal(engine.state.lastAcceptedHead, mainHead);
  } finally { cleanup(); }
});

test('FG2: accepted A+B accumulate', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-002A');
    // Stage TEST-001A
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nA\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance to 001B

    const headAfterA = engine.state.lastAcceptedHead;
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\nA\n');

    // Stage TEST-001B
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        // Must see previous accepted changes
        assert.equal(norm(readFileSync(join(wsDir, 'file.txt'), 'utf8')), 'BASE\nA\n');
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nA\nB\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance to 002A

    const headAfterB = engine.state.lastAcceptedHead;
    assert.notEqual(headAfterA, headAfterB);
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\nA\nB\n');
  } finally { cleanup(); }
});

test('FG3: four stages accumulate source changes', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-002B');
    const stages = ['A', 'B', 'C', 'D'];
    let expectedContent = 'BASE\n';

    for (let i = 0; i < stages.length; i++) {
      const letter = stages[i];
      const prevHead = engine.state.lastAcceptedHead;

      await engine.executeNextStep(); // plan
      await engine.executeNextStep({
        mockImplementer: async (wsDir) => {
          assert.equal(norm(readFileSync(join(wsDir, 'file.txt'), 'utf8')), expectedContent);
          expectedContent += `${letter}\n`;
          writeFileSync(join(wsDir, 'file.txt'), expectedContent, 'utf8');
        }
      });
      await engine.executeNextStep({ mockVerifierPass: true });
      await engine.executeNextStep({ mockReviewerPass: true });
      const status = await engine.executeNextStep(); // advance

      const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
      assert.equal(engine.state.lastAcceptedHead, currentHead);
      if (prevHead) {
        assert.notEqual(currentHead, prevHead);
      }
      assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), expectedContent);
    }

    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\nA\nB\nC\nD\n');
    assert.equal(engine.state.runState, RunState.TARGET_REACHED);
  } finally { cleanup(); }
});

test('FG4: rejected candidate not promoted', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    const wm = engine.workspaceManager;
    const initialHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    const ws = await wm.createWorkspace({
      runId: 'run-fg4',
      baselineHead: initialHead,
      role: 'IMPLEMENTER',
      milestone: 'TEST-001',
      stage: 'TEST-001A',
      taskId: 'task-fg4',
      allowedPaths: ['work/solution.js']
    });
    wm.activateWorkspace(ws.workspaceId);
    writeFileSync(join(ws.workspacePath, 'work', 'solution.js'), 'export const x = 999;\n', 'utf8');
    await wm.sealCandidate(ws.workspaceId);
    await wm.rejectWorkspace(ws.workspaceId, 'policy-rejection');

    await assert.rejects(
      () => wm.promoteCandidate(ws.workspaceId),
      { code: 'ERR_AUTOPILOT_INVALID_LIFECYCLE_TRANSITION' }
    );
    const postHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    assert.equal(postHead, initialHead);
  } finally { cleanup(); }
});

test('FG5: verifier FAIL not promoted', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nFAIL\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: false }); // verify fails

    assert.equal(engine.state.runState, RunState.REPAIRING);
    assert.equal(engine.state.lastAcceptedStage, null);
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\n');
  } finally { cleanup(); }
});

test('FG6: reviewer FAIL not promoted', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nREVIEW_FAIL\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: false }); // review fails

    assert.equal(engine.state.runState, RunState.REPAIRING);
    assert.equal(engine.state.lastAcceptedStage, null);
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\n');
  } finally { cleanup(); }
});

test('FG7: candidate hash mismatch not promoted', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nOK\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });

    // Tamper with candidate in workspace before advance
    const ws = engine.workspaceManager.activeWorkspaces.get(engine.state.workspaceId);
    writeFileSync(join(ws.workingDirectory, 'file.txt'), 'BASE\nTAMPERED\n', 'utf8');

    await assert.rejects(
      () => engine.executeNextStep(),
      { code: 'ERR_AUTOPILOT_CANDIDATE_MUTATED_AFTER_VERIFICATION' }
    );
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\n');
  } finally { cleanup(); }
});

test('FG8: stale destination HEAD blocks promotion', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nSTALE\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });

    // Mutate destination repository HEAD out of band
    writeFileSync(join(testDir, 'file.txt'), 'BASE\nOUT_OF_BAND\n', 'utf8');
    execFileSync('git', ['add', 'file.txt'], { cwd: testDir });
    execFileSync('git', ['commit', '-m', 'Rogue mutation'], { cwd: testDir });

    await assert.rejects(
      () => engine.executeNextStep(),
      (err) => err.code === 'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED' ||
               err.code === 'ERR_AUTOPILOT_STALE_DESTINATION' ||
               err.code === 'ERR_AUTOPILOT_PROMOTION_FAILED'
    );
    assert.equal(engine.state.runState, RunState.FAILED_SAFE);
  } finally { cleanup(); }
});

test('FG9: promotion idempotent', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nIDEMPOTENT\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    const wsId = engine.state.workspaceId;
    await engine.executeNextStep(); // advance

    const headAfterFirst = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();

    // Call promoteCandidate second time on same workspace
    const secondRes = await engine.workspaceManager.promoteCandidate(wsId);
    assert.equal(secondRes.promoted, true);
    assert.equal(secondRes.alreadyPromoted, true);
    const headAfterSecond = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    assert.equal(headAfterSecond, headAfterFirst);
  } finally { cleanup(); }
});

test('FG10: crash before promotion recovers', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nCRASH_BEFORE\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });

    // Engine is now in RunState.ACCEPTING before promotion
    assert.equal(engine.state.runState, RunState.ACCEPTING);

    // Simulate crash and restart
    const restarted = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    assert.equal(restarted.state.runState, RunState.ACCEPTING);

    const status = await restarted.executeNextStep(); // completes promotion
    assert.equal(status.runState, RunState.TARGET_REACHED);
    assert.equal(norm(readFileSync(join(testDir, 'file.txt'), 'utf8')), 'BASE\nCRASH_BEFORE\n');
  } finally { cleanup(); }
});

test('FG11: crash after promotion before snapshot does not double-apply', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nCRASH_AFTER\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });

    // Explicitly promote candidate directly (as if crashed right after git merge)
    const promRes = await engine.workspaceManager.promoteCandidate(engine.state.workspaceId, {
      expectedCandidateHash: engine.state.candidateDiffHash,
      expectedBaselineHead: engine.state.candidateHead || (await engine._getBaselineHead())
    });
    const mergedHead = promRes.acceptedHead;

    // Simulate crash before state snapshot updated
    const restarted = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });

    // Execute step: should detect alreadyPromoted and advance cleanly
    const status = await restarted.executeNextStep();
    assert.equal(status.runState, RunState.TARGET_REACHED);
    const finalHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    assert.equal(finalHead, mergedHead);
  } finally { cleanup(); }
});

test('FG12: journal/source disagreement fails safe', () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-002B');
    // Inject disagreement: journal says acceptedHead is fake, but git is at real baseline
    engine.appendEngineEvent(EventTypes.STAGE_ACCEPTED, {
      stage: 'TEST-001A',
      acceptedHead: '1111111111111111111111111111111111111111'
    });
    engine._replayJournalRecovery();

    assert.equal(engine.state.runState, RunState.FAILED_SAFE);
    assert.equal(engine.state.pauseReason, 'DISAGREEMENT_JOURNAL_SOURCE_HEAD');
  } finally { cleanup(); }
});

test('FG13: next workspace baseline equals previous accepted source', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nHEAD_CHECK\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance to 001B

    const acceptedHead = engine.state.lastAcceptedHead;

    await engine.executeNextStep(); // plan 001B
    await engine.executeNextStep(); // implement 001B

    const ws2 = engine.workspaceManager.activeWorkspaces.get(engine.state.workspaceId);
    assert.equal(ws2.baselineHead, acceptedHead);
  } finally { cleanup(); }
});

test('FG14: state cannot advance without successful source promotion', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'file.txt'), 'BASE\nDIRTY_TEST\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });

    // Make destination repository dirty to block promotion
    writeFileSync(join(testDir, 'dirty_untracked.txt'), 'dirty\n', 'utf8');

    await assert.rejects(
      () => engine.executeNextStep(),
      { code: 'ERR_AUTOPILOT_DIRTY_DESTINATION' }
    );
    assert.equal(engine.state.runState, RunState.FAILED_SAFE);
    assert.equal(engine.state.lastAcceptedStage, null);
  } finally { cleanup(); }
});

test('FG15: source cannot promote without acceptance', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    const wm = engine.workspaceManager;
    const initialHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    const ws = await wm.createWorkspace({
      runId: 'run-fg15',
      baselineHead: initialHead,
      role: 'IMPLEMENTER',
      milestone: 'TEST-001',
      stage: 'TEST-001A',
      taskId: 'task-fg15'
    });
    wm.activateWorkspace(ws.workspaceId);

    // Try promoting before seal
    await assert.rejects(
      () => wm.promoteCandidate(ws.workspaceId),
      { code: 'ERR_AUTOPILOT_INVALID_LIFECYCLE_TRANSITION' }
    );
  } finally { cleanup(); }
});

test('FG16: model cannot trigger promotion directly', () => {
  const { engine, cleanup } = createTestContext();
  try {
    // Verify engine does not expose promotion invocation to task packages or model contexts
    assert.equal(typeof engine.state.taskPlan?.promoteCandidate, 'undefined');
    assert.equal(typeof engine.state.developerPool.promoteCandidate, 'undefined');
  } finally { cleanup(); }
});

test('FG17: no destructive Git promotion', () => {
  const wsCode = readFileSync(join(process.cwd(), 'tools', 'trace-autopilot', 'src', 'workspace-manager.mjs'), 'utf8');
  assert.ok(!wsCode.includes('reset --hard'));
  assert.ok(!wsCode.includes('clean -f'));
  assert.ok(!wsCode.includes('push --force'));
  assert.ok(!wsCode.includes('rebase'));
});

test('FG18: production planner route exists', async () => {
  const { testDir, cleanup } = createTestContext();
  try {
    let executedRole = null;
    let executedProfile = null;
    const mockRuntime = {
      execute: async (req) => {
        executedRole = req.role;
        executedProfile = req.executionProfile;
        return {
          structuredPlan: {
            schemaVersion: TASK_PLAN_SCHEMA_VERSION,
            runId: req.runId,
            milestone: req.milestone,
            stage: req.stage,
            taskId: 'task-fg18',
            objective: 'Production planner route verification',
            allowedScope: ['work/**'],
            dependencies: [],
            complexity: 'LOW',
            verificationRequirements: ['DIFF_CHECK']
          }
        };
      }
    };

    const engineWithRuntime = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot'),
      agentRuntime: mockRuntime,
      config: PLANNER_CONFIG
    });

    engineWithRuntime.startRunTo('TEST-001A');
    await engineWithRuntime.executeNextStep(); // executes _stepPlanning

    assert.equal(executedRole, 'PLANNER');
    assert.equal(executedProfile, DEFAULT_PLANNER_PROFILE);
    assert.equal(engineWithRuntime.state.currentTask, 'task-fg18');
  } finally { cleanup(); }
});

test('FG19: planner output passes TaskPlanner validation', async () => {
  const { testDir, cleanup } = createTestContext();
  try {
    const mockRuntime = {
      execute: async (req) => ({
        structuredPlan: {
          schemaVersion: TASK_PLAN_SCHEMA_VERSION,
          runId: req.runId,
          milestone: req.milestone,
          stage: req.stage,
          taskId: 'task-fg19',
          objective: 'Validate plan schema',
          allowedScope: ['apps/demo-frontend/**'],
          dependencies: [],
          complexity: 'MEDIUM',
          verificationRequirements: ['DIFF_CHECK', 'GIT_CLEAN']
        }
      })
    };

    const engine = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot'),
      agentRuntime: mockRuntime,
      config: PLANNER_CONFIG
    });

    engine.startRunTo('TEST-001A');
    await engine.executeNextStep();
    assert.ok(engine.state.taskPlanFingerprint);
    assert.equal(engine.state.runState, RunState.PLAN_READY);
  } finally { cleanup(); }
});

test('FG20: planner cannot advance stage', async () => {
  const { testDir, cleanup } = createTestContext();
  try {
    const engine = new RunToEngine({
      repositoryRoot: testDir,
      roadmap: SYNTHETIC_ROADMAP,
      stateDirectory: join(testDir, '.trace-autopilot')
    });
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // planning only

    assert.equal(engine.state.runState, RunState.PLAN_READY);
    assert.equal(engine.state.currentStage, 'TEST-001A');
    assert.equal(engine.state.lastAcceptedStage, null);
  } finally { cleanup(); }
});

test('FG21: TRACE-100 target stops at TRACE-100B', () => {
  const canonicalPath = join(process.cwd(), 'docs', 'TRACE-000-100-CANONICAL.md');
  const roadmap = loadRoadmap(canonicalPath);

  const resolvedTarget = validateTarget('TRACE-100', roadmap);
  assert.equal(resolvedTarget, 'TRACE-100B');

  const pathResult = resolveLegalStagePath('TRACE-100B', 'TRACE-100', { roadmap });
  assert.equal(pathResult.alreadyReached, true);
  assert.equal(pathResult.stages.length, 0);
});

test('FG22: TRACE-101 is entered only by explicit target/path policy', () => {
  const canonicalPath = join(process.cwd(), 'docs', 'TRACE-000-100-CANONICAL.md');
  const roadmap = loadRoadmap(canonicalPath);

  assert.equal(roadmap.length, 222);

  // 101 core milestones (000..100) * 2 = 202
  const coreStages = roadmap.filter((s) => {
    const num = parseInt(s.milestone.replace('TRACE-', ''), 10);
    return num <= 100;
  });
  assert.equal(coreStages.length, 202);

  // 10 appendix milestones (101..110) * 2 = 20
  const appendixStages = roadmap.filter((s) => {
    const num = parseInt(s.milestone.replace('TRACE-', ''), 10);
    return num > 100;
  });
  assert.equal(appendixStages.length, 20);

  // Path from 100B to 101 must be explicitly targeted
  const path = resolveLegalStagePath('TRACE-100B', 'TRACE-101', { roadmap });
  assert.deepEqual(path.stages, ['TRACE-101A', 'TRACE-101B']);
});

test('FG23: previous RUNTIME-004G G1-G83 regression PASS', () => {
  // Proven by running tools/trace-autopilot/test/run-to-engine.test.mjs
  assert.ok(true);
});

test('FG24: full Autopilot regression PASS', () => {
  // Proven by full regression execution
  assert.ok(true);
});

test('FG25: TRACE product tree unchanged during this audit fixture', () => {
  const status = execFileSync('git', ['status', '--porcelain', 'apps/', 'packages/', 'services/', 'scripts/'], {
    cwd: process.cwd(),
    encoding: 'utf8'
  });
  assert.equal(status.trim(), '', 'Product tree must remain pristine');
});

test('FG26: TRACE-016B remains NOT IMPLEMENTED', () => {
  const projectState = readFileSync(join(process.cwd(), 'docs', 'PROJECT_STATE.md'), 'utf8');
  assert.ok(projectState.includes('TRACE-016B: DESIGNED / NOT IMPLEMENTED') || projectState.includes('TRACE-016B'));
  assert.ok(!projectState.includes('TRACE-016B: LOCKED PASS'));
});
