import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

import {
  buildEscalationWorkspace,
  computeDirectoryFingerprint,
  assertWorkspaceUnchanged,
  normalizeRepoPath,
  buildOpusDiagnosisPrompt,
  executeOpusDiagnosis
} from '../src/escalation.mjs';
import { validateOpusDiagnosisResult } from '../src/agent-result.mjs';
import { assertTreeUnchanged } from '../src/tree-fingerprint.mjs';
import { AutopilotState, createInitialState, transitionState } from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';
import { ErrorClassification } from '../src/classification.mjs';
import { ExecutionRole } from '../src/execution-contract.mjs';

function tempDir(name) {
  return mkdtempSync(join(tmpdir(), 'trace-phase2c3-' + name + '-'));
}

test('1. Escalation workspace contains required evidence', async () => {
  const root = tempDir('evidence');
  try {
    const runDir = join(root, 'run-1');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(root, 'candidate-file.txt'), 'candidate content\n');

    const result = await buildEscalationWorkspace({
      runId: 'run-1',
      milestone: 'TRACE-016A',
      repositoryRoot: root,
      baselineHead: '0123456789abcdef0123456789abcdef01234567',
      candidateDiff: 'diff --git a/file b/file\n',
      candidateFiles: ['candidate-file.txt'],
      verifierHistories: [{ status: 'FAILED', exitCode: 1, classification: 'VERIFICATION_FAILED' }],
      failureFingerprints: [{ fingerprint: 'abc123hash', summary: 'test failure' }],
      repairHistories: [{ targeted: false, response: { terminalStatus: 'SUCCESS' } }],
      runDir
    });

    assert.ok(existsSync(result.escalationWorkspaceDir));
    assert.ok(existsSync(join(result.escalationWorkspaceDir, 'escalation-package.json')));
    assert.ok(existsSync(join(result.escalationWorkspaceDir, 'candidate.patch')));
    assert.ok(existsSync(join(result.escalationWorkspaceDir, 'milestone-spec.md')));
    assert.ok(existsSync(join(result.escalationWorkspaceDir, 'verifier-summary.md')));
    assert.ok(existsSync(join(result.escalationWorkspaceDir, 'repair-summary.md')));
    assert.ok(existsSync(join(result.escalationWorkspaceDir, 'candidate-snapshots')));
    assert.ok(existsSync(join(runDir, 'escalation-package-hash.txt')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('2. Active TRACE checkout files are not copied writable into provider context', async () => {
  const root = tempDir('writable-check');
  try {
    const runDir = join(root, 'run-1');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(root, 'source.txt'), 'original content\n');

    const result = await buildEscalationWorkspace({
      runId: 'run-1',
      milestone: 'TRACE-016A',
      repositoryRoot: root,
      candidateFiles: ['source.txt'],
      runDir
    });

    const snapshotFile = join(result.escalationWorkspaceDir, 'candidate-snapshots', 'source.txt');
    assert.ok(existsSync(snapshotFile));
    writeFileSync(snapshotFile, 'mutated snapshot\n');

    // Original file in root must NOT have changed
    assert.equal(readFileSync(join(root, 'source.txt'), 'utf8'), 'original content\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('3. Opus workingDirectory points to populated diagnosis workspace', async () => {
  const root = tempDir('cwd-check');
  try {
    const runDir = join(root, 'run-1');
    mkdirSync(runDir, { recursive: true });
    const { escalationWorkspaceDir } = await buildEscalationWorkspace({
      runId: 'run-1',
      milestone: 'TRACE-016A',
      repositoryRoot: root,
      runDir
    });

    let executedRequest = null;
    const mockHost = {
      execute: async (req) => {
        executedRequest = req;
        return { ok: true, terminalStatus: 'SUCCESS' };
      }
    };

    await executeOpusDiagnosis({
      host: mockHost,
      runId: 'run-1',
      milestone: 'TRACE-016A',
      prompt: 'diagnose',
      outputSchemaPath: 'schema.json',
      runDir,
      escalationWorkspaceDir,
      config: { repositoryRoot: root, timeouts: {} }
    });

    assert.equal(executedRequest.workingDirectory, escalationWorkspaceDir);
    assert.equal(executedRequest.role, ExecutionRole.ESCALATION);
    assert.equal(executedRequest.operationPolicy.useSandbox, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('4. Workspace is not empty', async () => {
  const root = tempDir('non-empty');
  try {
    const runDir = join(root, 'run-1');
    mkdirSync(runDir, { recursive: true });

    const { escalationWorkspaceDir } = await buildEscalationWorkspace({
      runId: 'run-1',
      milestone: 'TRACE-016A',
      repositoryRoot: root,
      candidateDiff: 'unified diff content',
      runDir
    });

    const fp = computeDirectoryFingerprint(escalationWorkspaceDir);
    assert.ok(fp && fp.length === 64);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('5. Prompt explicitly says not to search for another repository', () => {
  const prompt = buildOpusDiagnosisPrompt({
    milestone: 'TRACE-016A',
    candidateDiff: 'diff --git a b',
    failureFingerprints: []
  });

  assert.match(prompt, /read-only TRACE escalation evidence workspace/i);
  assert.match(prompt, /Do not search for another project root/i);
  assert.match(prompt, /strictly read-only/i);
});

test('6. Structured schema path is supplied correctly', async () => {
  const root = tempDir('schema-check');
  try {
    const runDir = join(root, 'run-1');
    mkdirSync(runDir, { recursive: true });

    let receivedSchema = null;
    const mockHost = {
      execute: async (req) => {
        receivedSchema = req.outputSchemaPath;
        return { ok: true, terminalStatus: 'SUCCESS' };
      }
    };

    await executeOpusDiagnosis({
      host: mockHost,
      runId: 'run-1',
      milestone: 'TRACE-016A',
      prompt: 'diagnose',
      outputSchemaPath: '/path/to/opus-diagnosis.schema.json',
      runDir,
      escalationWorkspaceDir: runDir,
      config: { repositoryRoot: root, timeouts: {} }
    });

    assert.equal(receivedSchema, '/path/to/opus-diagnosis.schema.json');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('7. Valid structured diagnosis is accepted', () => {
  const valid = {
    rootCauseClassification: 'IMPLEMENTATION_DEFECT',
    rootCause: 'Artifact generator fails on dirty worktree',
    evidence: ['test log output snippet'],
    recommendedRepairPaths: ['run-all-tests.ps1'],
    pathsToProtect: ['docs/ROADMAP.md'],
    repairStrategy: 'Isolate artifact generation',
    confidence: 0.95,
    requiresHuman: false
  };

  const result = validateOpusDiagnosisResult(valid);
  assert.equal(result.rootCauseClassification, 'IMPLEMENTATION_DEFECT');
  assert.equal(result.confidence, 0.95);
});

test('8. Plain prose is INVALID_OUTPUT', () => {
  assert.throws(
    () => validateOpusDiagnosisResult('The scratch directory is empty. Let me search for the actual project workspace.'),
    (err) => err.code === 'ERR_AUTOPILOT_INVALID_AGENT_OUTPUT'
  );
  assert.throws(
    () => validateOpusDiagnosisResult(null),
    (err) => err.code === 'ERR_AUTOPILOT_INVALID_AGENT_OUTPUT'
  );
  assert.throws(
    () => validateOpusDiagnosisResult({ rootCauseClassification: 'INVALID_ENUM' }),
    (err) => err.code === 'ERR_AUTOPILOT_INVALID_AGENT_OUTPUT'
  );
});

test('9. Escalation workspace mutation is detected', () => {
  const beforeFp = '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff';
  const afterFp = 'ffff222233334444555566667777888899990000aaaabbbbccccddddeeee1111';

  assert.throws(
    () => assertWorkspaceUnchanged(beforeFp, afterFp, 'Escalation workspace'),
    (err) => err.code === 'ERR_AUTOPILOT_ESCALATION_MUTATION'
  );
});

test('10. Active checkout mutation during diagnosis is detected', () => {
  const before = { fingerprint: 'fp1' };
  const after = { fingerprint: 'fp2' };

  assert.throws(
    () => assertTreeUnchanged(before, after, 'escalation'),
    (err) => err.code === 'ERR_AUTOPILOT_ESCALATION_MUTATION'
  );
});

test('11. Machine-specific absolute paths are normalized in package', () => {
  const repoRoot = 'C:\\Users\\User\\Desktop\\banka';
  const absPath = 'C:\\Users\\User\\Desktop\\banka\\tests\\onboarding.test.js';

  const normalized = normalizeRepoPath(absPath, repoRoot);
  assert.equal(normalized, 'tests/onboarding.test.js');
});

test('12. Package hash is deterministic', async () => {
  const root = tempDir('deterministic-hash');
  try {
    const runDir1 = join(root, 'run-1');
    const runDir2 = join(root, 'run-2');
    mkdirSync(runDir1, { recursive: true });
    mkdirSync(runDir2, { recursive: true });

    const res1 = await buildEscalationWorkspace({
      runId: 'deterministic-run',
      milestone: 'TRACE-016A',
      repositoryRoot: root,
      baselineHead: 'head-123',
      candidateDiff: 'diff-content',
      runDir: runDir1
    });

    const res2 = await buildEscalationWorkspace({
      runId: 'deterministic-run',
      milestone: 'TRACE-016A',
      repositoryRoot: root,
      baselineHead: 'head-123',
      candidateDiff: 'diff-content',
      runDir: runDir2
    });

    assert.equal(res1.escalationPackageHash, res2.escalationPackageHash);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('13. Rate-limit retry preserves the same logical escalation package hash', () => {
  const state = createInitialState();
  state.status = AutopilotState.ESCALATING;
  state.currentMilestone = 'TRACE-016A';

  const hash = 'a'.repeat(64);
  const updated = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
    pendingStage: 'ESCALATING',
    pendingEscalationPackageHash: hash
  });

  assert.equal(updated.pendingEscalationPackageHash, hash);
  assert.equal(updated.pendingStage, 'ESCALATING');
  assert.equal(updated.status, AutopilotState.PAUSED_RATE_LIMIT);
});

test('14. Crash/restart preserves escalation package hash and evidence', () => {
  const root = tempDir('crash-state');
  try {
    const store = new StateStore(root);
    let state = createInitialState();
    state.status = AutopilotState.PAUSED_RATE_LIMIT;
    state.currentMilestone = 'TRACE-016A';
    state.pendingStage = 'ESCALATING';
    state.pendingEscalationPackageHash = 'e'.repeat(64);

    store.save(state);

    const reloaded = store.load({ initialize: false });
    assert.equal(reloaded.pendingEscalationPackageHash, 'e'.repeat(64));
    assert.equal(reloaded.pendingStage, 'ESCALATING');
    assert.equal(reloaded.status, AutopilotState.PAUSED_RATE_LIMIT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
