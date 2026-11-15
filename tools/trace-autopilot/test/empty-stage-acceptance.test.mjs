import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { RunToEngine, RunState } from '../src/run-to-engine.mjs';
import { AcceptanceContract, AcceptanceEvaluator } from '../src/acceptance-contract.mjs';
import { WorkspaceManager } from '../src/workspace-manager.mjs';
import { reopenStageAcceptance } from '../src/stage-reopen.mjs';
import { EMPTY_DIFF_HASH, isImplementationStage, isAuditStage } from '../src/roadmap-resolver.mjs';
import { EventTypes, EventJournal } from '../src/event-journal.mjs';

const SYNTHETIC_ROADMAP = [
  'TEST-001A',
  'TEST-001B',
  'TEST-002A',
  'TEST-002B'
];

function createTestRepo(prefix = 'empty-stage-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'TRACE Autopilot Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'autopilot-test@trace.invalid'], { cwd: root });
  writeFileSync(join(root, '.gitignore'), '.trace-autopilot/\n', 'utf8');
  writeFileSync(join(root, 'README.md'), '# Test Repo\n', 'utf8');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'TRACE-000-100-CANONICAL.md'), '# Canonical Roadmap\n', 'utf8');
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
      try {
        rmSync(repo.root, { recursive: true, force: true });
      } catch {}
    }
  };
}

// 1. Classification constants & helpers
test('E01: EMPTY_DIFF_HASH is exactly SHA-256 of empty diff', () => {
  assert.equal(EMPTY_DIFF_HASH, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(isImplementationStage('TRACE-017A'), true);
  assert.equal(isImplementationStage('TRACE-017B'), false);
  assert.equal(isImplementationStage('TEST-001A'), true);
  assert.equal(isAuditStage('TRACE-017B'), true);
  assert.equal(isAuditStage('TRACE-017A'), false);
  assert.equal(isAuditStage('TEST-001B'), true);
});

// 2. AcceptanceEvaluator fails closed on empty diff for A-stage
test('E02: AcceptanceEvaluator fails closed with ERR_AUTOPILOT_EMPTY_IMPLEMENTATION on empty A-stage diff', () => {
  const evaluator = new AcceptanceEvaluator();
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    milestone: 'TRACE-017A',
    stage: 'IMPLEMENTING',
    verification: { requiredVerifiers: ['DIFF_CHECK'] },
    evidence: { required: ['VERIFIER_PASS', 'NON_EMPTY_DIFF'] }
  });

  const evalResult = evaluator.evaluate({
    contract,
    evidence: {
      candidateDiffHash: EMPTY_DIFF_HASH,
      changedPaths: [],
      verifiers: { DIFF_CHECK: { status: 'PASS', exitCode: 0 } }
    }
  });

  assert.equal(evalResult.status, 'FAIL');
  assert.ok(evalResult.failedChecks.includes('NON_EMPTY_DIFF'));
  assert.ok(evalResult.failedChecks.includes('ERR_AUTOPILOT_EMPTY_IMPLEMENTATION'));
});

// 3. Reviewer PASS cannot override empty implementation diff
test('E03: Reviewer PASS cannot override empty diff failure on A-stage', () => {
  const evaluator = new AcceptanceEvaluator();
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    milestone: 'TRACE-017A',
    stage: 'IMPLEMENTING',
    verification: { requiredVerifiers: ['DIFF_CHECK'] },
    evidence: { required: ['VERIFIER_PASS'] },
    review: { required: true, acceptedVerdicts: ['PASS'] }
  });

  const evalResult = evaluator.evaluate({
    contract,
    evidence: {
      candidateDiffHash: EMPTY_DIFF_HASH,
      changedPaths: [],
      verifiers: { DIFF_CHECK: { status: 'PASS', exitCode: 0 } },
      reviewer: { verdict: 'PASS' }
    }
  });

  assert.equal(evalResult.status, 'FAIL');
  assert.ok(evalResult.failedChecks.includes('ERR_AUTOPILOT_EMPTY_IMPLEMENTATION'));
});

// 4. Verifier PASS cannot override empty implementation diff
test('E04: Verifier cannot pass an empty candidate on an implementation stage', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    // implement without mockImplementer -> produces empty candidate
    await engine.executeNextStep();
    assert.equal(engine.state.candidateDiffHash, EMPTY_DIFF_HASH);

    // execute verifying step with mockVerifierPass = true
    await engine.executeNextStep({ mockVerifierPass: true });

    // Verifier must have failed closed and transitioned to REPAIRING instead of REVIEWING
    assert.equal(engine.state.runState, RunState.REPAIRING);
    assert.equal(engine.state.consecutiveFailures, 1);
  } finally {
    cleanup();
  }
});

// 5. WorkspaceManager.promoteCandidate rejects empty candidate for A-stage
test('E05: WorkspaceManager.promoteCandidate rejects empty diff for implementation stage', async () => {
  const repo = createTestRepo();
  const wsMgr = new WorkspaceManager({ repositoryRoot: repo.root });
  try {
    const ws = await wsMgr.createWorkspace({
      runId: 'test-ws-empty-run',
      baselineHead: repo.head,
      role: 'IMPLEMENTER',
      stage: 'TEST-001A',
      allowedPaths: ['work/solution.js']
    });
    wsMgr.activateWorkspace(ws.workspaceId);
    // Seal without modifications -> empty candidate
    const sealed = await wsMgr.sealCandidate(ws.workspaceId, { commitMessage: 'empty test' });
    assert.equal(sealed.candidateDiffHash, EMPTY_DIFF_HASH);

    await assert.rejects(
      async () => {
        await wsMgr.promoteCandidate(ws.workspaceId, {
          expectedCandidateHash: sealed.candidateDiffHash,
          expectedCandidateId: sealed.candidateId
        });
      },
      (err) => {
        assert.equal(err.code, 'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION');
        return true;
      }
    );
  } finally {
    try { rmSync(repo.root, { recursive: true, force: true }); } catch {}
  }
});

// 6. RunToEngine._stepAdvancing rejects empty diff for A-stage and blocks promotion & checkpoints
test('E06: RunToEngine._stepAdvancing blocks promotion, checkpoint, and advance on empty diff', async () => {
  const { engine, testDir, head, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep(); // implement (empty)
    // Manually force candidate state to test advancing gate
    engine.state.candidateDiffHash = EMPTY_DIFF_HASH;
    engine.state.runState = RunState.ACCEPTING;
    engine.state.reviewBinding = {
      reviewerVerdict: 'PASS',
      verifierEvidence: { verifierPass: true },
      candidateDiffHash: EMPTY_DIFF_HASH
    };

    await assert.rejects(
      async () => {
        await engine.executeNextStep(); // advance
      },
      (err) => {
        assert.equal(err.code, 'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION');
        return true;
      }
    );

    // State must be PAUSED_FAILURE, no checkpoint, no advance
    assert.equal(engine.state.runState, RunState.PAUSED_FAILURE);
    assert.equal(engine.state.lastAcceptedCheckpoint, null);
    assert.equal(engine.state.lastAcceptedStage, null);

    // Git HEAD must remain unchanged
    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    assert.equal(currentHead, head);
  } finally {
    cleanup();
  }
});

// 7. Non-empty implementation candidate on A-stage successfully advances
test('E07: Non-empty valid implementation candidate on A-stage advances normally', async () => {
  const { engine, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 42;\n', 'utf8');
      }
    }); // implement
    assert.notEqual(engine.state.candidateDiffHash, EMPTY_DIFF_HASH);

    await engine.executeNextStep({ mockVerifierPass: true }); // verify
    await engine.executeNextStep({ mockReviewerPass: true }); // review
    const status = await engine.executeNextStep(); // advance

    assert.equal(status.runState, RunState.TARGET_REACHED);
    assert.equal(engine.state.lastAcceptedStage, 'TEST-001A');
    assert.ok(engine.state.lastAcceptedCheckpoint);
    assert.ok(engine.state.lastAcceptedHead);
  } finally {
    cleanup();
  }
});

// 8. B-stage audit candidate with empty diff is permitted when contract allows
test('E08: B-stage audit stage permits empty diff when contract allows', () => {
  const evaluator = new AcceptanceEvaluator();
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    milestone: 'TRACE-016B',
    stage: 'VERIFYING',
    verification: { requiredVerifiers: ['DIFF_CHECK'] },
    evidence: { required: ['VERIFIER_PASS'] } // does not require NON_EMPTY_DIFF
  });

  const evalResult = evaluator.evaluate({
    contract,
    evidence: {
      candidateDiffHash: EMPTY_DIFF_HASH,
      changedPaths: [],
      verifiers: { DIFF_CHECK: { status: 'PASS', exitCode: 0 } }
    }
  });

  assert.equal(evalResult.status, 'PASS');
  assert.equal(evalResult.failedChecks.length, 0);
});

// 9. Stage reopen requires explicit authorization flag
test('E09: Stage reopen fails closed without --authorize-stage-reopen', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    // Establish accepted state
    engine.startRunTo('TEST-001A');
    await engine.executeNextStep(); // plan
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance -> TEST-001A accepted

    await assert.rejects(
      async () => {
        await reopenStageAcceptance({
          repositoryRoot: testDir,
          stateDirectory: engine.stateDirectory,
          stage: 'TEST-001A',
          reason: 'Test reopen',
          authorizeReopen: false // Unauthorized
        });
      },
      (err) => {
        assert.equal(err.code, 'ERR_AUTOPILOT_RECOVERY_UNAUTHORIZED');
        return true;
      }
    );
  } finally {
    cleanup();
  }
});

// 10. Stage reopen only permits reopening the latest accepted stage
test('E10: Stage reopen rejects attempts to reopen earlier accepted stages', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    // Advance TEST-001A then TEST-001B
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan 001A
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance to 001B

    await engine.executeNextStep(); // plan 001B
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 3;\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance 001B -> lastAcceptedStage is TEST-001B

    assert.equal(engine.state.lastAcceptedStage, 'TEST-001B');

    // Attempting to reopen TEST-001A (earlier stage) must fail closed
    await assert.rejects(
      async () => {
        await reopenStageAcceptance({
          repositoryRoot: testDir,
          stateDirectory: engine.stateDirectory,
          stage: 'TEST-001A',
          reason: 'Attempt earlier stage reopen',
          authorizeReopen: true,
          roadmap: SYNTHETIC_ROADMAP
        });
      },
      (err) => {
        assert.equal(err.code, 'ERR_AUTOPILOT_REOPEN_INVALID_STAGE');
        return true;
      }
    );
  } finally {
    cleanup();
  }
});

// 11. Stage reopen succeeds for latest stage and preserves Git history
test('E11: Authorized stage reopen restores predecessor stage and records STAGE_REOPENED event without git rewrite', async () => {
  const { engine, testDir, cleanup } = createTestContext();
  try {
    engine.startRunTo('TEST-001B');
    await engine.executeNextStep(); // plan 001A
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 2;\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance 001A

    await engine.executeNextStep(); // plan 001B
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const x = 3;\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance 001B

    assert.equal(engine.state.lastAcceptedStage, 'TEST-001B');
    const headBeforeReopen = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();

    // Reopen TEST-001B
    const reopenResult = await reopenStageAcceptance({
      repositoryRoot: testDir,
      stateDirectory: engine.stateDirectory,
      stage: 'TEST-001B',
      reason: 'Test reopen latest stage',
      authorizeReopen: true,
      roadmap: SYNTHETIC_ROADMAP
    });

    assert.equal(reopenResult.success, true);
    assert.equal(reopenResult.reopenedStage, 'TEST-001B');
    assert.equal(reopenResult.restoredAcceptedStage, 'TEST-001A');
    assert.equal(reopenResult.currentStage, 'TEST-001B');

    // Verify durable state file
    const savedState = JSON.parse(readFileSync(join(engine.stateDirectory, 'run-to-state.json'), 'utf8'));
    assert.equal(savedState.lastAcceptedStage, 'TEST-001A');
    assert.equal(savedState.currentStage, 'TEST-001B');
    assert.equal(savedState.runState, RunState.IDLE);
    assert.equal(savedState.candidateDiffHash, null);

    // Git history must NOT be reset or rebased
    const headAfterReopen = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: testDir, encoding: 'utf8' }).trim();
    assert.equal(headAfterReopen, headBeforeReopen);

    // Event journal must contain STAGE_REOPENED event
    const journal = new EventJournal(join(engine.stateDirectory, 'memory', 'journal.jsonl'));
    const events = journal.readEvents();
    const reopenEvent = events.find((e) => e.eventType === EventTypes.STAGE_REOPENED);
    assert.ok(reopenEvent);
    assert.equal(reopenEvent.stage, 'TEST-001B');
    assert.equal(reopenEvent.details?.predecessorStage || reopenEvent.predecessorStage, 'TEST-001A');
    assert.equal(reopenEvent.details?.operatorConfirmed ?? reopenEvent.operatorConfirmed, true);
  } finally {
    cleanup();
  }
});

// 12. Regression test: candidateDiffHash = e3b0c442... on TRACE-017A never reaches TARGET_REACHED
test('E12: Regression: empty candidateDiffHash on TRACE-017A never reaches TARGET_REACHED', async () => {
  const repo = createTestRepo();
  const engine = new RunToEngine({
    repositoryRoot: repo.root,
    roadmap: ['TRACE-016B', 'TRACE-017A', 'TRACE-017B'],
    stateDirectory: join(repo.root, '.trace-autopilot')
  });
  try {
    engine.startRunTo('TRACE-017A');
    await engine.executeNextStep(); // plan TRACE-016B
    await engine.executeNextStep({
      mockImplementer: async (wsDir) => {
        writeFileSync(join(wsDir, 'work', 'solution.js'), 'export const b = 1;\n', 'utf8');
      }
    });
    await engine.executeNextStep({ mockVerifierPass: true });
    await engine.executeNextStep({ mockReviewerPass: true });
    await engine.executeNextStep(); // advance TRACE-016B

    assert.equal(engine.state.lastAcceptedStage, 'TRACE-016B');
    assert.equal(engine.state.currentStage, 'TRACE-017A');

    // Now TRACE-017A implementation runs with empty diff
    await engine.executeNextStep(); // plan TRACE-017A
    await engine.executeNextStep(); // implement (empty!)

    assert.equal(engine.state.candidateDiffHash, EMPTY_DIFF_HASH);

    // Verify rejects empty candidate
    await engine.executeNextStep({ mockVerifierPass: true });
    assert.notEqual(engine.state.runState, RunState.TARGET_REACHED);
    assert.notEqual(engine.state.lastAcceptedStage, 'TRACE-017A');

    // Even if forced to advancing with verifier pass and reviewer pass:
    engine.state.runState = RunState.ACCEPTING;
    engine.state.reviewBinding = {
      reviewerVerdict: 'PASS',
      verifierEvidence: { verifierPass: true },
      candidateDiffHash: EMPTY_DIFF_HASH
    };

    await assert.rejects(
      async () => {
        await engine.executeNextStep();
      },
      (err) => {
        assert.equal(err.code, 'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION');
        return true;
      }
    );

    assert.notEqual(engine.state.lastAcceptedStage, 'TRACE-017A');
    assert.notEqual(engine.state.runState, RunState.TARGET_REACHED);
  } finally {
    try { rmSync(repo.root, { recursive: true, force: true }); } catch {}
  }
});
