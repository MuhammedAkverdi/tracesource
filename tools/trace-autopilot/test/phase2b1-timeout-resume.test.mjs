import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runProcess } from '../src/process-runner.mjs';
import { classifyProcessFailure, ErrorClassification } from '../src/classification.mjs';
import { recordCandidateDiffManifest, verifyCandidateDiffOwnership, isApprovedInfrastructurePath } from '../src/diff-manifest.mjs';
import { adoptOwnedDiffForResume, recoverFailedSafeMilestone } from '../src/recovery.mjs';
import { runResumePreflight } from '../src/resume-preflight.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { StateStore } from '../src/state-store.mjs';
import { validateConfig } from '../src/config.mjs';
import { AutopilotState } from '../src/state-machine.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));

function temporaryDirectory(prefix = 'trace-timeout-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeMilestones(root) {
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), '# TRACE Roadmap\n### TRACE-016A — Automated Harness\nStatus: **DESIGNED / NOT IMPLEMENTED**\n\nCURRENT: TRACE-016 — DESIGNED / NOT IMPLEMENTED\nNEXT ELIGIBLE WORK: TRACE-016A — Automated Harness\n', 'utf8');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), 'Next milestone:         TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# TRACE-016 — Spec\n\n> **Status:** DESIGNED / NOT IMPLEMENTED\n\n## Acceptance Criteria\n- [ ] AC-1: Native DevTools element selection harness is activated\n', 'utf8');
  writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md rules\n', 'utf8');
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n', 'utf8');
}

function fixtureConfig(root, overrides = {}) {
  writeMilestones(root);
  new StateStore(join(root, '.trace-autopilot')).load({ initialize: true });

  return validateConfig({
    schemaVersion: 2,
    phase: 'PHASE_2B',
    stateDirectory: '.trace-autopilot',
    milestones: {
      roadmap: 'docs/ROADMAP.md',
      projectState: 'docs/PROJECT_STATE.md',
      documentationDirectory: 'docs'
    },
    verifier: {
      executable: 'powershell.exe',
      args: ['-ExecutionPolicy', 'Bypass', '-File', 'run-all-tests.ps1'],
      entrypoint: 'run-all-tests.ps1',
      timeoutMs: 7200000
    },
    providerHosts: {
      codex: { type: 'codex-cli', executable: 'codex', versionArgs: ['--version'], authenticationProbeArgs: ['login', 'status'] },
      antigravity: {
        type: 'antigravity-cli',
        executable: 'agy',
        versionArgs: ['--version'],
        modelsArgs: ['models'],
        disallowedEnvironmentFlags: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY']
      }
    },
    executionProfiles: {
      'codex-primary': {
        host: 'codex',
        priority: 1,
        enabled: true,
        implementationEligible: true,
        reviewerEligible: false,
        escalationOnly: false,
        rateLimitClassification: 'RATE_LIMIT',
        reasoningEffort: null,
        modelSelector: null
      },
      'antigravity-gemini-3.8-flash-high': {
        host: 'antigravity',
        priority: 2,
        enabled: true,
        implementationEligible: true,
        reviewerEligible: true,
        escalationOnly: false,
        rateLimitClassification: 'RATE_LIMIT',
        reasoningEffort: 'high',
        modelSelector: {
          exactSlug: 'gemini-3.8-flash-high',
          allTerms: ['gemini', '3.8', 'flash', 'high'],
          noneTerms: ['pro', 'opus', 'medium', 'low', '3.7', '3.6', '3.1']
        }
      },
      'antigravity-opus': {
        host: 'antigravity',
        priority: 3,
        enabled: true,
        implementationEligible: true,
        reviewerEligible: true,
        escalationOnly: true,
        rateLimitClassification: 'RATE_LIMIT',
        reasoningEffort: 'high',
        modelSelector: {
          exactSlug: 'claude-opus-4-6-thinking',
          allTerms: ['claude', 'opus'],
          noneTerms: ['sonnet']
        }
      }
    },
    retryPolicy: { maxImplementationAttempts: 1, maxRepairAttempts: 2, maxReviewAttempts: 2, maxEscalationAttempts: 1 },
    permissionPolicy: { allowedWorkspaceDirectory: '.', reviewerReadOnly: true, disallowedCommandPatterns: ['push', 'reset --hard', 'clean -f', 'branch -D'] },
    pilotPolicy: { singleMilestoneOnly: true, requireExplicitAuthorization: true, authorizedForRealInference: true },
    timeouts: {
      implementer: { idleTimeoutMs: 300000, hardTimeoutMs: 1800000 },
      repairer: { idleTimeoutMs: 300000, hardTimeoutMs: 1800000 },
      reviewer: { idleTimeoutMs: 300000, hardTimeoutMs: 900000 },
      escalation: { idleTimeoutMs: 300000, hardTimeoutMs: 1200000 }
    },
    ...overrides
  }, root);
}

// -----------------------------------------------------------------------------------------
// 1. PROGRESS-AWARE TIMEOUTS
// -----------------------------------------------------------------------------------------

test('progress-aware runner: active stdout refreshes idle timeout and completes successfully', async () => {
  // Writes stdout every 40ms for 4 cycles (total ~160ms).
  // Each write refreshes the 300ms idle timer.
  const script = 'let count = 0; const iv = setInterval(() => { process.stdout.write("tick\\n"); count++; if (count >= 4) { clearInterval(iv); process.exit(0); } }, 40);';
  const res = await runProcess({
    executable: process.execPath,
    args: ['-e', script],
    idleTimeoutMs: 300,
    hardTimeoutMs: 3000
  });

  assert.equal(res.ok, true);
  assert.equal(res.timedOut, false);
  assert.equal(res.terminationReason, null);
  assert.ok(res.stdout.includes('tick'));
});

test('progress-aware runner: active stderr refreshes idle timeout', async () => {
  const script = 'let count = 0; const iv = setInterval(() => { process.stderr.write("err-tick\\n"); count++; if (count >= 4) { clearInterval(iv); process.exit(0); } }, 40);';
  const res = await runProcess({
    executable: process.execPath,
    args: ['-e', script],
    idleTimeoutMs: 300,
    hardTimeoutMs: 3000
  });

  assert.equal(res.ok, true);
  assert.equal(res.timedOut, false);
  assert.equal(res.terminationReason, null);
  assert.ok(res.stderr.includes('err-tick'));
});

test('progress-aware runner: silent process triggers IDLE_TIMEOUT', async () => {
  // Process sleeps 300ms without emitting output. Idle timeout is 80ms.
  const script = 'setTimeout(() => { process.exit(0); }, 300);';
  const res = await runProcess({
    executable: process.execPath,
    args: ['-e', script],
    idleTimeoutMs: 80,
    hardTimeoutMs: 2000
  });

  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.terminationReason, 'IDLE_TIMEOUT');
});

test('progress-aware runner: continuously active process eventually hits HARD_TIMEOUT', async () => {
  // Process writes every 20ms indefinitely.
  // Idle timeout is 200ms, Hard timeout is 100ms.
  const script = 'setInterval(() => { process.stdout.write("spam\\n"); }, 20);';
  const res = await runProcess({
    executable: process.execPath,
    args: ['-e', script],
    idleTimeoutMs: 200,
    hardTimeoutMs: 100
  });

  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.terminationReason, 'HARD_TIMEOUT');
});

test('progress-aware classification: classifies IDLE_TIMEOUT and HARD_TIMEOUT separately', () => {
  assert.equal(
    classifyProcessFailure({ ok: false, timedOut: true, terminationReason: 'IDLE_TIMEOUT' }),
    ErrorClassification.IDLE_TIMEOUT
  );
  assert.equal(
    classifyProcessFailure({ ok: false, timedOut: true, terminationReason: 'HARD_TIMEOUT' }),
    ErrorClassification.HARD_TIMEOUT
  );
  assert.equal(
    classifyProcessFailure({ ok: false, timedOut: true, terminationReason: null }),
    ErrorClassification.TIMEOUT
  );
});

// -----------------------------------------------------------------------------------------
// 2. OWNED DIFF MANIFEST & RECOVERY
// -----------------------------------------------------------------------------------------

test('approved infrastructure path helper correctly classifies paths', () => {
  assert.equal(isApprovedInfrastructurePath('tools/trace-autopilot/src/orchestrator.mjs'), true);
  assert.equal(isApprovedInfrastructurePath('tools/trace-autopilot/autopilot.config.json'), true);
  assert.equal(isApprovedInfrastructurePath('docs/TRACE-AUTOPILOT.md'), true);
  assert.equal(isApprovedInfrastructurePath('docs/PROJECT_STATE.md'), true);
  assert.equal(isApprovedInfrastructurePath('.gitignore'), true);
  assert.equal(isApprovedInfrastructurePath('packages/frontend-instrumenter/src/index.js'), false);
  assert.equal(isApprovedInfrastructurePath('run-all-tests.ps1'), false);
});

test('candidate diff ownership: verifies valid manifest and rejects extra dirty paths', async () => {
  const root = temporaryDirectory();
  try {
    const content1 = 'content1\n';
    const hash1 = createHash('sha256').update(content1).digest('hex');
    writeFileSync(join(root, 'file1.txt'), content1, 'utf8');
    writeFileSync(join(root, 'file2.txt'), 'content2\n', 'utf8');

    const manifest = {
      schemaVersion: 1,
      runId: 'run-123',
      milestone: 'TRACE-016A',
      baselineHead: 'head-abc',
      files: [
        { path: 'file1.txt', status: 'M', sha256: hash1 }
      ]
    };

    // Fake runner returning git status with an EXTRA dirty path (file2.txt)
    const fakeRunnerExtra = async ({ args }) => {
      if (args.includes('status')) {
        return { ok: true, stdout: ' M file1.txt\n?? file2.txt\n' };
      }
      return { ok: true, stdout: '' };
    };

    await assert.rejects(
      async () => verifyCandidateDiffOwnership({ manifest, repositoryRoot: root, runner: fakeRunnerExtra, baselineHeadCheck: false }),
      (err) => err.code === 'ERR_AUTOPILOT_UNOWNED_DIFF'
    );

    // Fake runner returning exact matching dirty path
    const fakeRunnerExact = async ({ args }) => {
      if (args.includes('status')) {
        return { ok: true, stdout: ' M file1.txt\n' };
      }
      return { ok: true, stdout: '' };
    };

    const verified = await verifyCandidateDiffOwnership({
      manifest,
      repositoryRoot: root,
      runner: fakeRunnerExact,
      baselineHeadCheck: false
    });
    assert.equal(verified.valid, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('candidate diff ownership: rejects hash mismatch on candidate file', async () => {
  const root = temporaryDirectory();
  try {
    const content1 = 'content1\n';
    const hash1 = createHash('sha256').update(content1).digest('hex');
    writeFileSync(join(root, 'file1.txt'), 'tampered_content\n', 'utf8');

    const manifest = {
      schemaVersion: 1,
      runId: 'run-123',
      milestone: 'TRACE-016A',
      baselineHead: 'head-abc',
      files: [
        { path: 'file1.txt', status: 'M', sha256: hash1 }
      ]
    };

    const fakeRunner = async ({ args }) => {
      if (args.includes('status')) return { ok: true, stdout: ' M file1.txt\n' };
      return { ok: true, stdout: '' };
    };

    await assert.rejects(
      async () => verifyCandidateDiffOwnership({ manifest, repositoryRoot: root, runner: fakeRunner, baselineHeadCheck: false }),
      (err) => err.code === 'ERR_AUTOPILOT_DIFF_HASH_MISMATCH'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('candidate diff ownership: blocks adoption if intervening commit touched product code', async () => {
  const root = temporaryDirectory();
  try {
    const content1 = 'content1\n';
    const hash1 = createHash('sha256').update(content1).digest('hex');
    writeFileSync(join(root, 'file1.txt'), content1, 'utf8');

    const manifest = {
      schemaVersion: 1,
      runId: 'run-123',
      milestone: 'TRACE-016A',
      baselineHead: 'head-abc',
      files: [
        { path: 'file1.txt', status: 'M', sha256: hash1 }
      ]
    };

    const fakeRunner = async ({ args }) => {
      if (args.includes('status')) return { ok: true, stdout: ' M file1.txt\n' };
      if (args.includes('log')) {
        // Log output shows a commit that touched packages/product-code.js!
        return {
          ok: true,
          stdout: '__COMMIT__:1111111111111111111111111111111111111111\npackages/frontend-instrumenter/index.js\n'
        };
      }
      return { ok: true, stdout: '' };
    };

    await assert.rejects(
      async () => verifyCandidateDiffOwnership({ manifest, repositoryRoot: root, runner: fakeRunner, baselineHeadCheck: true }),
      (err) => err.code === 'ERR_AUTOPILOT_BASELINE_POLLUTED'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('adoptOwnedDiffForResume: adopts owned diff from timed-out run and sets resumeStage: VERIFYING', async () => {
  const root = temporaryDirectory();
  try {
    const config = fixtureConfig(root);
    const store = new StateStore(config.paths.stateDirectory);

    const runId = 'test-run-timed-out';
    const runDir = join(config.paths.stateDirectory, 'runs', runId);
    mkdirSync(runDir, { recursive: true });

    const cand = 'candidate code\n';
    const hash = createHash('sha256').update(cand).digest('hex');
    writeFileSync(join(root, 'candidate.js'), cand, 'utf8');

    const manifest = {
      schemaVersion: 1,
      runId,
      milestone: 'TRACE-016A',
      baselineHead: 'head-000',
      recordedAt: new Date().toISOString(),
      files: [{ path: 'candidate.js', status: 'M', sha256: hash }]
    };
    writeFileSync(join(runDir, 'candidate-diff-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    // Prepare FAILED_SAFE state with classification TIMEOUT
    let state = store.load({ initialize: true });
    state = {
      ...state,
      status: AutopilotState.FAILED_SAFE,
      phase: 'PHASE_2B',
      currentMilestone: 'TRACE-016A',
      lastErrorClassification: 'TIMEOUT',
      runIdentifier: runId,
      activeOperation: null
    };
    store.save(state);

    const fakeRunner = async ({ args }) => {
      if (args.includes('status')) return { ok: true, stdout: ' M candidate.js\n' };
      if (args.includes('log')) {
        // Intervening commit touched only approved infrastructure
        return { ok: true, stdout: '__COMMIT__:2222222222222222222222222222222222222222\ntools/trace-autopilot/src/config.mjs\n' };
      }
      return { ok: true, stdout: '' };
    };

    const res = await adoptOwnedDiffForResume({
      config,
      stateStore: store,
      repositoryRoot: root,
      runner: fakeRunner,
      runId,
      adoptOwnedDiff: true
    });

    assert.equal(res.success, true);
    assert.equal(res.status, AutopilotState.READY);
    assert.equal(res.resumeStage, 'VERIFYING');
    assert.equal(res.ownedCandidateDiff, true);

    const reloaded = store.load({ initialize: false });
    assert.equal(reloaded.status, AutopilotState.READY);
    assert.equal(reloaded.resumeStage, 'VERIFYING');
    assert.equal(reloaded.ownedCandidateDiff, true);
    assert.equal(reloaded.lastRecoveryEvent?.type, 'ADOPT_OWNED_DIFF');
    assert.deepEqual(reloaded.lastRecoveryEvent?.files, ['candidate.js']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// -----------------------------------------------------------------------------------------
// 3. RESUME FLOW IN ORCHESTRATOR
// -----------------------------------------------------------------------------------------

test('orchestrator resume flow: resumes directly at VERIFYING without invoking implementer', async () => {
  const root = temporaryDirectory();
  try {
    const config = fixtureConfig(root);
    const store = new StateStore(config.paths.stateDirectory);

    const runId = 'prev-run-id';
    const runDir = join(config.paths.stateDirectory, 'runs', runId);
    mkdirSync(runDir, { recursive: true });

    const cand = 'candidate code\n';
    const hash = createHash('sha256').update(cand).digest('hex');
    writeFileSync(join(root, 'candidate.js'), cand, 'utf8');

    const manifest = {
      schemaVersion: 1,
      runId,
      milestone: 'TRACE-016A',
      baselineHead: 'head-000',
      files: [{ path: 'candidate.js', status: 'M', sha256: hash }]
    };

    // Set state to adopted resume state
    let state = store.load({ initialize: true });
    state = {
      ...state,
      status: AutopilotState.READY,
      phase: 'PHASE_2B',
      currentMilestone: 'TRACE-016A',
      resumeStage: 'VERIFYING',
      ownedCandidateDiff: true,
      candidateDiffManifest: manifest,
      runIdentifier: null,
      activeOperation: null
    };
    store.save(state);

    let implementerCalled = false;
    let verifierCalled = false;

    const fakeRunner = async ({ args }) => {
      if (args.includes('--show-toplevel')) return { ok: true, stdout: `${root}\n` };
      if (args.includes('status') && !args.includes('login')) return { ok: true, stdout: ' M candidate.js\n' };
      if (args.includes('rev-parse')) return { ok: true, stdout: '49a0cfdab5b95ed59ff70b781dee522e7ca581d7\n' };
      if (args.includes('diff')) return { ok: true, stdout: '' };
      if (args.includes('models')) return { ok: true, stdout: 'gemini-3.8-flash-high Gemini 3.8 Flash (High)\n' };
      if (args.includes('--version')) return { ok: true, stdout: '1.1.24\n' };
      if (args.includes('login')) return { ok: true, stdout: 'Logged in\n' };
      return { ok: true, stdout: '' };
    };

    const orchestrator = new Orchestrator(config, {
      repositoryRoot: root,
      runner: fakeRunner,
      stateStore: store,
      verifier: {
        verify: async () => {
          verifierCalled = true;
          return { status: 'PASS', exitCode: 0, stdoutPath: null, stderrPath: null, classification: null };
        }
      }
    });

    const result = await orchestrator.runMilestone({
      mode: 'SIMULATE',
      simulatedHandlers: {
        implementer: async () => {
          implementerCalled = true;
          return null;
        },
        reviewer: async () => ({
          runId: 'sim-review',
          providerHost: 'antigravity',
          executionProfile: 'antigravity-gemini-3.8-flash-high',
          exitCode: 0,
          terminalStatus: 'SUCCESS',
          structuredResult: {
            verdict: 'PASS',
            findings: [],
            acceptanceCriteriaAssessment: [{ criterion: 'AC1', satisfied: true }],
            unsafeChanges: [],
            recommendedRepairs: []
          },
          fileMutationExpected: false,
          inferenceInvoked: false
        }),
        checkpoint: async ({ milestone }) => ({
          success: true,
          commitHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          commitMessage: `feat(trace): complete ${milestone}`,
          workingTreeClean: true
        })
      }
    });

    assert.equal(implementerCalled, false, 'Implementer must NOT be invoked when resuming owned candidate diff');
    assert.equal(verifierCalled, true, 'Verifier must be invoked directly upon resumption');
    assert.equal(result.status, AutopilotState.COMPLETED);
    assert.equal(result.checkpointCommit, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

    const finalState = store.load({ initialize: false });
    assert.equal(finalState.status, AutopilotState.COMPLETED);
    assert.equal(finalState.ownedCandidateDiff, false);
    assert.equal(finalState.resumeStage, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('current incident fixture: run b05d91c6 timed out and satisfies resume-preflight', async () => {
  const root = temporaryDirectory();
  try {
    const config = fixtureConfig(root);
    const store = new StateStore(config.paths.stateDirectory);

    const runId = 'b05d91c6-e2a3-42b1-84da-be5b490c32d1';
    const runDir = join(config.paths.stateDirectory, 'runs', runId);
    mkdirSync(runDir, { recursive: true });

    // Write candidate files
    const p1 = 'run-all-tests.ps1';
    const p2 = 'tests/distribution/devtools-native-harness.test.js';
    const p3 = 'tests/distribution/helpers/native-devtools-cdp.mjs';

    mkdirSync(dirname(join(root, p2)), { recursive: true });
    mkdirSync(dirname(join(root, p3)), { recursive: true });

    writeFileSync(join(root, p1), 'content-p1\n', 'utf8');
    writeFileSync(join(root, p2), 'content-p2\n', 'utf8');
    writeFileSync(join(root, p3), 'content-p3\n', 'utf8');

    const h1 = createHash('sha256').update('content-p1\n').digest('hex');
    const h2 = createHash('sha256').update('content-p2\n').digest('hex');
    const h3 = createHash('sha256').update('content-p3\n').digest('hex');

    const manifest = {
      schemaVersion: 1,
      runId,
      milestone: 'TRACE-016A',
      baselineHead: '49a0cfdab5b95ed59ff70b781dee522e7ca581d7',
      recordedAt: '2026-09-03T13:29:14.170Z',
      files: [
        { path: p1, status: 'M', sha256: h1, correlatedWithProviderEvent: true },
        { path: p2, status: '??', sha256: h2, correlatedWithProviderEvent: true },
        { path: p3, status: '??', sha256: h3, correlatedWithProviderEvent: true }
      ]
    };
    writeFileSync(join(runDir, 'candidate-diff-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    writeFileSync(join(runDir, 'implementer-stdout.log'), 'item 10 file_change...\n', 'utf8');
    writeFileSync(join(runDir, 'task-package.json'), '{}', 'utf8');

    // State FAILED_SAFE with TIMEOUT
    let state = store.load({ initialize: true });
    state = {
      ...state,
      status: AutopilotState.FAILED_SAFE,
      phase: 'PHASE_2B',
      currentMilestone: 'TRACE-016A',
      attempt: 1,
      lastErrorClassification: 'TIMEOUT',
      runIdentifier: runId,
      activeOperation: null
    };
    store.save(state);

    const fakeRunner = async ({ args }) => {
      if (args.includes('status') && !args.includes('login')) {
        return { ok: true, stdout: ` M ${p1}\n?? ${p2}\n?? ${p3}\n` };
      }
      if (args.includes('log')) {
        return { ok: true, stdout: '__COMMIT__:2222222222222222222222222222222222222222\ntools/trace-autopilot/src/config.mjs\n' };
      }
      if (args.includes('login')) return { ok: true, stdout: 'Logged in using ChatGPT\n' };
      if (args.includes('models')) return { ok: true, stdout: 'gemini-3.8-flash-high Gemini 3.8 Flash (High)\n' };
      if (args.includes('--version')) return { ok: true, stdout: '0.150.1\n' };
      return { ok: true, stdout: '' };
    };

    const preflight = await runResumePreflight(config, {
      repositoryRoot: root,
      runner: fakeRunner,
      stateStore: store,
      runId
    });

    assert.equal(preflight.READY_TO_RESUME_OWNED_DIFF, true);
    assert.equal(preflight.checks.previousEvidenceExists.pass, true);
    assert.equal(preflight.checks.stateEligible.pass, true);
    assert.equal(preflight.checks.candidateManifestValid.pass, true);
    assert.equal(preflight.checks.infrastructureOnlyHeadAdvancement.pass, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

