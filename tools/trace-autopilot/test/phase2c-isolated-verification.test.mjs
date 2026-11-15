import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

import { runIsolatedCandidateVerification } from '../src/isolated-verifier.mjs';
import { runProcess } from '../src/process-runner.mjs';
import { computeFailureFingerprint, extractFailureComponents, normalizeFailureText } from '../src/failure-fingerprint.mjs';
import { isProtectedPolicyPath, validateMutationScope, buildInitialRepairScope } from '../src/scope-guard.mjs';
import { shouldTriggerEscalation, buildOpusDiagnosisPrompt, buildTargetedRepairPrompt } from '../src/escalation.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { AutopilotState } from '../src/state-machine.mjs';
import { ErrorClassification } from '../src/classification.mjs';
import { loadConfig } from '../src/config.mjs';

function createTempGitRepo(prefix = 'phase2c-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'TRACE Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@trace.invalid'], { cwd: root });
  
  // Create base files
  writeFileSync(join(root, 'README.md'), '# Test Repo\n', 'utf8');
  writeFileSync(join(root, 'run-all-tests.ps1'), '# Mock verifier\nexit 0\n', 'utf8');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), '# Roadmap\n', 'utf8');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), '# State\n', 'utf8');
  writeFileSync(join(root, 'docs', 'HANDOFF.md'), '# Handoff\n', 'utf8');
  
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Initial commit'], { cwd: root });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

  return { root, head };
}

// 1. ISOLATED VERIFICATION: dirty active candidate materialized to clean verification worktree
test('isolated verification: materializes uncommitted candidate into clean ephemeral worktree', async (t) => {
  const { root, head } = createTempGitRepo('iso-verify-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Create dirty candidate file in active checkout
  const candidatePath = 'src/feature.js';
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, candidatePath), 'export const feature = 42;\n', 'utf8');

  const config = {
    repositoryRoot: root,
    paths: {
      stateDirectory: join(root, '.trace-autopilot'),
      verifierEntrypoint: join(root, 'run-all-tests.ps1')
    },
    verifier: {
      executable: 'node',
      args: ['-e', 'process.exit(0)'],
      timeoutMs: 10000
    }
  };

  const evidence = await runIsolatedCandidateVerification({
    config,
    baselineHead: head,
    candidateFiles: [{ path: candidatePath, sha256: createHash('sha256').update('export const feature = 42;\n').digest('hex') }],
    runId: 'test-run-1',
    createLayout: () => ({
      runId: 'test-run-1',
      stdoutPath: join(root, '.trace-autopilot', 'stdout.log'),
      stderrPath: join(root, '.trace-autopilot', 'stderr.log')
    })
  });

  assert.equal(evidence.status, 'PASS');
  assert.equal(evidence.cleanupStatus, 'CLEAN');
  assert.equal(evidence.baselineHead, head);
  assert.match(evidence.ephemeralCommitHash, /^[0-9a-f]{40}$/);
  assert.notEqual(evidence.ephemeralCommitHash, head);

  // Active checkout must remain dirty and unchanged
  assert.equal(readFileSync(join(root, candidatePath), 'utf8'), 'export const feature = 42;\n');
  const activeStatus = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
  assert.match(activeStatus, /feature\.js/);
});

// 2. ISOLATED VERIFICATION: verifier FAIL propagates and worktree is cleaned up safely
test('isolated verification: verifier failure propagates and worktree is removed', async (t) => {
  const { root, head } = createTempGitRepo('iso-fail-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/broken.js'), 'throw new Error("fail");\n', 'utf8');

  const config = {
    repositoryRoot: root,
    paths: {
      stateDirectory: join(root, '.trace-autopilot'),
      verifierEntrypoint: join(root, 'run-all-tests.ps1')
    },
    verifier: {
      executable: 'node',
      args: ['-e', 'console.error("Run-Step : Step failed with exit code 1: test step\\n[ERR_TRACE_REPOSITORY_DIRTY] failed"); process.exit(1)'],
      timeoutMs: 10000
    }
  };

  const evidence = await runIsolatedCandidateVerification({
    config,
    baselineHead: head,
    candidateFiles: [{ path: 'src/broken.js', sha256: 'abc' }],
    runId: 'test-fail-1',
    createLayout: () => ({
      runId: 'test-fail-1',
      stdoutPath: join(root, '.trace-autopilot', 'stdout.log'),
      stderrPath: join(root, '.trace-autopilot', 'stderr.log')
    })
  });

  assert.equal(evidence.status, 'FAIL');
  assert.equal(evidence.exitCode, 1);
  assert.equal(evidence.cleanupStatus, 'CLEAN');
  assert.ok(evidence.failureFingerprint);
  assert.equal(evidence.failureFingerprint.errorCode, 'ERR_TRACE_REPOSITORY_DIRTY');
  assert.ok(!existsSync(evidence.verificationWorktreePath));
});

// 3. TRACE CLEAN-GIT GUARANTEE: Ephemeral verification commit satisfies strict clean git check
test('trace clean-git guarantee: ephemeral commit satisfies git status clean check without bypass', async (t) => {
  const { root, head } = createTempGitRepo('clean-git-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Candidate adds a file
  writeFileSync(join(root, 'new-file.txt'), 'clean content\n', 'utf8');

  const config = {
    repositoryRoot: root,
    paths: {
      stateDirectory: join(root, '.trace-autopilot'),
      verifierEntrypoint: join(root, 'run-all-tests.ps1')
    },
    verifier: {
      // Execute git status --porcelain inside worktree to prove it is clean
      executable: 'git',
      args: ['status', '--porcelain'],
      timeoutMs: 10000
    }
  };

  const evidence = await runIsolatedCandidateVerification({
    config,
    baselineHead: head,
    candidateFiles: [{ path: 'new-file.txt', sha256: '123' }],
    runId: 'clean-check-1',
    createLayout: () => ({
      runId: 'clean-check-1',
      stdoutPath: join(root, '.trace-autopilot', 'stdout.log'),
      stderrPath: join(root, '.trace-autopilot', 'stderr.log')
    })
  });

  assert.equal(evidence.status, 'PASS');
  const stdout = readFileSync(evidence.stdoutPath, 'utf8');
  assert.equal(stdout.trim(), '', 'Git status in verification worktree must be strictly clean');
});

// 4. SCOPE CONTROL: PROJECT_STATE, ROADMAP, HANDOFF write protection
test('scope control: rejects provider mutation of protected roadmap and state documents', () => {
  assert.equal(isProtectedPolicyPath('docs/PROJECT_STATE.md'), true);
  assert.equal(isProtectedPolicyPath('docs/ROADMAP.md'), true);
  assert.equal(isProtectedPolicyPath('docs/HANDOFF.md'), true);
  assert.equal(isProtectedPolicyPath('tools/trace-autopilot/src/orchestrator.mjs'), true);
  assert.equal(isProtectedPolicyPath('src/normal-code.js'), false);

  // Implementer attempting to modify PROJECT_STATE fails closed
  assert.throws(
    () => validateMutationScope({ role: 'IMPLEMENTER', mutatedPaths: ['docs/PROJECT_STATE.md', 'src/code.js'] }),
    (err) => err?.code === 'ERR_AUTOPILOT_PROTECTED_PATH'
  );

  // Repairer attempting to modify ROADMAP fails closed
  assert.throws(
    () => validateMutationScope({ role: 'REPAIRER', mutatedPaths: ['docs/ROADMAP.md'], approvedScope: ['docs/ROADMAP.md'] }),
    (err) => err?.code === 'ERR_AUTOPILOT_PROTECTED_PATH'
  );

  // Repairer attempting modification outside approved scope fails closed
  assert.throws(
    () => validateMutationScope({
      role: 'REPAIRER',
      mutatedPaths: ['packages/unrelated/src/other.js'],
      approvedScope: ['tests/harness.test.js']
    }),
    (err) => err?.code === 'ERR_AUTOPILOT_SCOPE_VIOLATION'
  );

  // Approved paths pass cleanly
  const result = validateMutationScope({
    role: 'REPAIRER',
    mutatedPaths: ['tests/harness.test.js'],
    approvedScope: ['tests/harness.test.js']
  });
  assert.equal(result.valid, true);
});

// 5. FAILURE FINGERPRINTING: deterministic, stable across timestamps and local paths
test('failure fingerprinting: produces stable fingerprint irrespective of timestamps and paths', () => {
  const stdout1 = `
Running: demo-frontend playwright test
Error: Process from config.webServer was not able to start. Exit code: 1 (1234.56ms)
  `;
  const stderr1 = `
Run-Step : Step failed with exit code 1: demo-frontend playwright test
At C:\\Users\\ALİ\\Desktop\\banka\\run-all-tests.ps1:52 char:1
[WebServer] [ERR_TRACE_REPOSITORY_DIRTY] TRACE artifact generation failed closed.
  `;

  const stdout2 = `
Running: demo-frontend playwright test
Error: Process from config.webServer was not able to start. Exit code: 1 (9876.54ms)
  `;
  const stderr2 = `
Run-Step : Step failed with exit code 1: demo-frontend playwright test
At D:\\Jenkins\\workspace\\runner-2\\run-all-tests.ps1:52 char:1
[WebServer] [ERR_TRACE_REPOSITORY_DIRTY] TRACE artifact generation failed closed.
  `;

  const fp1 = computeFailureFingerprint({ status: 'FAIL', exitCode: 1, stdout: stdout1, stderr: stderr1 });
  const fp2 = computeFailureFingerprint({ status: 'FAIL', exitCode: 1, stdout: stdout2, stderr: stderr2 });

  assert.equal(fp1.failingStep, 'demo-frontend playwright test');
  assert.equal(fp1.errorCode, 'ERR_TRACE_REPOSITORY_DIRTY');
  assert.equal(fp1.fingerprint, fp2.fingerprint, 'Fingerprints must match across different paths and durations');

  // Different error code produces different fingerprint
  const stderrDiff = `
Run-Step : Step failed with exit code 1: distribution devtools-native-harness.test.js
Error [NativeDevToolsError]: Expected exactly one registered TRACE panel. Observed: {"error":"NO_INSPECTOR_VIEW"}
  `;
  const fpDiff = computeFailureFingerprint({ status: 'FAIL', exitCode: 1, stdout: '', stderr: stderrDiff });
  assert.notEqual(fp1.fingerprint, fpDiff.fingerprint);
});

// 5B. REAL INCIDENT AUDIT: Historical failure shapes must produce 3 distinct fingerprints
test('incident audit: historical failures V0, V1, V2 produce distinct fingerprints', () => {
  // Shape 0: Native DevTools panel missing
  const v0Evidence = {
    exitCode: 1,
    status: 'FAIL',
    stdout: `Running: distribution devtools-native-harness.test.js\nError [NativeDevToolsError]: Expected exactly one registered TRACE panel. Observed: {"error":"NO_INSPECTOR_VIEW"}`,
    stderr: `Run-Step : Step failed with exit code 1: distribution devtools-native-harness.test.js\nAt C:\\Users\\ALİ\\Desktop\\banka\\run-all-tests.ps1:24 char:1`
  };

  // Shape 1: Java indexer dirty repository error
  const v1Evidence = {
    exitCode: 1,
    status: 'FAIL',
    stdout: `Running: frontend-instrumenter java-index-validity.test.js\nC:\\Users\\ALİ\\Desktop\\banka\\scripts\\generate-java-index.ps1 : Repository is dirty. Cannot generate CONFIRMED Java index.\nError: Java index generation failed with status 1`,
    stderr: `Run-Step : Step failed with exit code 1: frontend-instrumenter java-index-validity.test.js\nAt C:\\Users\\ALİ\\Desktop\\banka\\run-all-tests.ps1:32 char:1`
  };

  // Shape 2: Playwright webServer dirty repository error
  const v2Evidence = {
    exitCode: 1,
    status: 'FAIL',
    stdout: `Running: demo-frontend playwright test\nError: Process from config.webServer was not able to start. Exit code: 1`,
    stderr: `[WebServer] [ERR_TRACE_REPOSITORY_DIRTY] TRACE artifact generation failed closed.\nRun-Step : Step failed with exit code 1: demo-frontend playwright test\nAt C:\\Users\\ALİ\\Desktop\\banka\\run-all-tests.ps1:52 char:1`
  };

  const fp0 = computeFailureFingerprint(v0Evidence);
  const fp1 = computeFailureFingerprint(v1Evidence);
  const fp2 = computeFailureFingerprint(v2Evidence);

  assert.equal(fp0.errorCode, 'ERR_NO_INSPECTOR_VIEW');
  assert.equal(fp1.errorCode, 'ERR_JAVA_INDEX_DIRTY');
  assert.equal(fp2.errorCode, 'ERR_TRACE_REPOSITORY_DIRTY');

  assert.notEqual(fp0.fingerprint, fp1.fingerprint, 'V0 and V1 must have distinct fingerprints');
  assert.notEqual(fp1.fingerprint, fp2.fingerprint, 'V1 and V2 must have distinct fingerprints');
  assert.notEqual(fp0.fingerprint, fp2.fingerprint, 'V0 and V2 must have distinct fingerprints');
});

// 6. ESCALATION: Repeated failure triggers Opus escalation
test('escalation policy: triggers escalation when identical failure repeats', () => {
  const fp = { fingerprint: 'sha-abc', summary: 'test error' };
  const fpOther = { fingerprint: 'sha-xyz', summary: 'other error' };
  
  // 1 failure does not escalate
  const check1 = shouldTriggerEscalation({ failureFingerprints: [fp], sameFailureThreshold: 2, repairAttempts: 1, maxRepairAttempts: 2 });
  assert.equal(check1.escalate, false);

  // V0 -> Repair -> V1 (different failures) does NOT escalate as repeated failure
  const checkDifferent = shouldTriggerEscalation({ failureFingerprints: [fp, fpOther], sameFailureThreshold: 2, repairAttempts: 1, maxRepairAttempts: 2 });
  assert.equal(checkDifferent.escalate, false);

  // 2 identical failures triggers escalation
  const check2 = shouldTriggerEscalation({ failureFingerprints: [fp, fp], sameFailureThreshold: 2, repairAttempts: 1, maxRepairAttempts: 2 });
  assert.equal(check2.escalate, true);
  assert.match(check2.reason, /REPEATED_FAILURE_FINGERPRINT/);

  // Budget exhaustion triggers escalation
  const check3 = shouldTriggerEscalation({ failureFingerprints: [fp, fpOther], sameFailureThreshold: 2, repairAttempts: 2, maxRepairAttempts: 2 });
  assert.equal(check3.escalate, true);
  assert.equal(check3.reason, 'REPAIR_BUDGET_EXHAUSTED');
});

// 7. ESCALATION: Targeted repair prompt injects Opus diagnosis
test('escalation: targeted repair prompt contains structured diagnosis', () => {
  const diagnosis = {
    rootCauseClassification: 'IMPLEMENTATION_DEFECT',
    rootCause: 'Panel registry key missing timeout wait in CDP helper',
    evidence: ['Observed NO_INSPECTOR_VIEW in verifier 0'],
    recommendedRepairPaths: ['tests/distribution/helpers/native-devtools-cdp.mjs'],
    pathsToProtect: ['docs/PROJECT_STATE.md'],
    repairStrategy: 'Wait for UI.panels to register extension key',
    confidence: 0.95,
    requiresHuman: false
  };

  const prompt = buildTargetedRepairPrompt({
    milestone: 'TRACE-016A',
    verifierEvidence: { exitCode: 1, status: 'FAIL' },
    opusDiagnosis: diagnosis,
    attempt: 1
  });

  assert.match(prompt, /TRACE POST-ESCALATION TARGETED REPAIR/);
  assert.match(prompt, /Panel registry key missing timeout wait/);
  assert.match(prompt, /tests\/distribution\/helpers\/native-devtools-cdp\.mjs/);
  assert.match(prompt, /docs\/PROJECT_STATE\.md/);
});

// 8. REGRESSION FIXTURE: Full incident regression proves isolated candidate verification avoids dirty repo failure
test('incident regression: isolated candidate verification avoids ERR_TRACE_REPOSITORY_DIRTY without weakening TRACE', async (t) => {
  const { root, head } = createTempGitRepo('incident-regress-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Simulate strict production artifact generator script that fails if repo is dirty
  const generatorScript = join(root, 'generate-artifacts.js');
  writeFileSync(generatorScript, `
    import { execSync } from 'child_process';
    const status = execSync('git status --porcelain', { encoding: 'utf8' });
    if (status.trim() !== '') {
      console.error('[ERR_TRACE_REPOSITORY_DIRTY] CONFIRMED TRACE artifacts require clean Git identity.');
      process.exit(1);
    }
    console.log('Artifacts generated successfully.');
  `, 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Add strict generator'], { cwd: root });
  const cleanHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

  // Now create an uncommitted candidate file in active checkout (active repo becomes dirty)
  writeFileSync(join(root, 'candidate-change.js'), 'export const v = 1;\n', 'utf8');

  // Verify that running generator directly in the active dirty repo FAILS closed
  const directRun = spawnSync('node', [generatorScript], { cwd: root, encoding: 'utf8' });
  assert.equal(directRun.status, 1);
  assert.match(directRun.stderr, /ERR_TRACE_REPOSITORY_DIRTY/);

  // Now run through isolated candidate verification worktree
  const config = {
    repositoryRoot: root,
    paths: {
      stateDirectory: join(root, '.trace-autopilot'),
      verifierEntrypoint: generatorScript
    },
    verifier: {
      executable: 'node',
      args: [generatorScript],
      timeoutMs: 10000
    }
  };

  const isolatedEvidence = await runIsolatedCandidateVerification({
    config,
    baselineHead: cleanHead,
    candidateFiles: [{ path: 'candidate-change.js', sha256: 'dummy' }],
    runId: 'incident-test-run',
    createLayout: () => ({
      runId: 'incident-test-run',
      stdoutPath: join(root, '.trace-autopilot', 'stdout.log'),
      stderrPath: join(root, '.trace-autopilot', 'stderr.log')
    })
  });

  // The isolated verification PASSES because it created a clean ephemeral commit in the worktree!
  assert.equal(isolatedEvidence.status, 'PASS');
  assert.equal(isolatedEvidence.cleanupStatus, 'CLEAN');

  // And the active checkout is STILL dirty with candidate change!
  const statusAfter = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  assert.match(statusAfter, /candidate-change\.js/);
});

// 10. Shortened worktree path & dependency mounting
test('isolated verification: uses shortened worktree path to prevent Windows MAX_PATH overflow', async (t) => {
  const { root, head } = createTempGitRepo('iso-shortpath-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const candidatePath = 'src/test-short.js';
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, candidatePath), 'export const x = 1;\n', 'utf8');

  let observedWorktreePath = null;
  const config = {
    repositoryRoot: root,
    paths: {
      stateDirectory: join(root, '.trace-autopilot'),
      verifierEntrypoint: join(root, 'run-all-tests.ps1')
    },
    verifier: {
      executable: 'node',
      args: ['-e', 'process.exit(0)'],
      timeoutMs: 10000
    }
  };

  const longRunId = 'dce98a4a-d50e-4418-83d2-8b7a9f87a2a4';
  const evidence = await runIsolatedCandidateVerification({
    config,
    baselineHead: head,
    candidateFiles: [{ path: candidatePath, sha256: 'dummy' }],
    runId: longRunId,
    runner: async (options) => {
      if (options.args?.includes('add') && options.args?.includes('--detach')) {
        observedWorktreePath = options.args[options.args.indexOf('--detach') + 1];
      }
      return runProcess(options);
    },
    createLayout: () => ({
      runId: longRunId,
      stdoutPath: join(root, '.trace-autopilot', 'stdout.log'),
      stderrPath: join(root, '.trace-autopilot', 'stderr.log')
    })
  });

  assert.equal(evidence.status, 'PASS');
  assert.ok(observedWorktreePath);
  assert.match(observedWorktreePath, /v-dce98a4a$/);
  assert.ok(observedWorktreePath.length < join(root, '.trace-autopilot', 'worktrees', `verify-${longRunId}-1234567890123`).length - 20);
});

test('isolated verification: mounts existing node_modules as junctions and cleans them safely', async (t) => {
  const { root, head } = createTempGitRepo('iso-junctions-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const candidatePath = 'src/test-junc.js';
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, candidatePath), 'export const j = 1;\n', 'utf8');

  // Create fake node_modules in repository root
  const depPath = join(root, 'apps', 'demo-frontend', 'node_modules');
  mkdirSync(depPath, { recursive: true });
  writeFileSync(join(depPath, 'sentinel.txt'), 'ORIGINAL_PRESERVED', 'utf8');

  let worktreeJunctionChecked = false;

  const config = {
    repositoryRoot: root,
    paths: {
      stateDirectory: join(root, '.trace-autopilot'),
      verifierEntrypoint: join(root, 'run-all-tests.ps1')
    },
    verifier: {
      executable: 'node',
      args: ['-e', 'process.exit(0)'],
      timeoutMs: 10000
    }
  };

  const evidence = await runIsolatedCandidateVerification({
    config,
    baselineHead: head,
    candidateFiles: [{ path: candidatePath, sha256: 'dummy' }],
    runId: 'junc-test-1',
    runner: async (options) => {
      if (options.executable === 'node' && options.args?.[1] === 'process.exit(0)') {
        // Inspect worktree before verifier finishes
        const wtJunction = join(options.cwd, 'apps', 'demo-frontend', 'node_modules', 'sentinel.txt');
        assert.ok(existsSync(wtJunction), 'Dependency junction must be mounted in worktree during verification');
        assert.equal(readFileSync(wtJunction, 'utf8'), 'ORIGINAL_PRESERVED');
        worktreeJunctionChecked = true;
      }
      return runProcess(options);
    },
    createLayout: () => ({
      runId: 'junc-test-1',
      stdoutPath: join(root, '.trace-autopilot', 'stdout.log'),
      stderrPath: join(root, '.trace-autopilot', 'stderr.log')
    })
  });

  assert.equal(evidence.status, 'PASS');
  assert.equal(evidence.cleanupStatus, 'CLEAN');
  assert.equal(worktreeJunctionChecked, true);

  // Original repository dependency must be untouched
  assert.ok(existsSync(join(depPath, 'sentinel.txt')));
  assert.equal(readFileSync(join(depPath, 'sentinel.txt'), 'utf8'), 'ORIGINAL_PRESERVED');
});

