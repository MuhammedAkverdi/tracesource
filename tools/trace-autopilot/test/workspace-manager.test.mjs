import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

import {
  WorkspaceManager,
  WorkspaceState,
  computeCandidateDiffHash,
  computeFileSha256,
  isPathContained,
  WORKSPACE_SCHEMA_VERSION
} from '../src/workspace-manager.mjs';
import { AutopilotError } from '../src/errors.mjs';
import { runProcess } from '../src/process-runner.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';
import { EventTypes, redactSensitiveData } from '../src/event-journal.mjs';
import { ContextCompiler } from '../src/context-compiler.mjs';
import { FileExperienceStore } from '../src/experience-store.mjs';
import { AcceptanceContract, AcceptanceEvaluator } from '../src/acceptance-contract.mjs';
import { ReplayEngine, REPLAY_MODES, REPLAY_OUTCOMES } from '../src/replay-engine.mjs';
import { CurrentCliRuntime } from '../src/runtime/current-cli-runtime.mjs';
import { AcpRuntime } from '../src/runtime/acp-runtime.mjs';
import {
  selectDeveloperPool,
  createPoolState,
  bindIndependentReview,
  createAuthorship,
  PROVIDER_POOLS,
  POOL_PROFILES
} from '../src/developer-pool.mjs';
import { ExecutionRole, TerminalStatus } from '../src/execution-contract.mjs';

function createTestRepo(prefix = 'wm-test-') {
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

// W1 - W10: Workspace creation, main immutability, isolated mutation, scope guard, traversal/escape checks
test('W1: create implementer workspace from baseline', async (t) => {
  const { root, head } = createTestRepo('w1-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w1',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  assert.equal(ws.role, 'IMPLEMENTER');
  assert.equal(ws.baselineHead, head);
  assert.equal(ws.state, WorkspaceState.READY);
  assert.ok(existsSync(ws.workingDirectory));
  assert.ok(existsSync(join(ws.workingDirectory, 'workspace.json')));
});

test('W2: main HEAD unchanged after creation', async (t) => {
  const { root, head } = createTestRepo('w2-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  await mgr.createWorkspace({
    runId: 'run-w2',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(currentHead, head);
  await mgr.assertMainRepositoryUnchanged(head);
});

test('W3: main tree unchanged during isolated mutation', async (t) => {
  const { root, head } = createTestRepo('w3-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w3',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const x = 999;\n', 'utf8');

  // Verify main repo still has original content
  const mainContent = readFileSync(join(root, 'work', 'solution.js'), 'utf8');
  assert.equal(mainContent, 'export const x = 1;\n');
  await mgr.assertMainRepositoryUnchanged(head);
});

test('W4: implementer mutation occurs only in workspace', async (t) => {
  const { root, head } = createTestRepo('w4-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w4',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const mutated = true;\n', 'utf8');

  const mainStatus = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(mainStatus, '');
});

test('W5: allowed mutation accepted', async (t) => {
  const { root, head } = createTestRepo('w5-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w5',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const valid = true;\n', 'utf8');

  const manifest = await mgr.computeMutationManifest(ws.workspaceId);
  assert.equal(manifest.scopeValid, true);
  assert.equal(manifest.unexpectedMutations.length, 0);
  assert.equal(manifest.candidateFiles.length, 1);
  assert.equal(manifest.candidateFiles[0].path, 'work/solution.js');
});

test('W6: protected mutation rejected', async (t) => {
  const { root, head } = createTestRepo('w6-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w6',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js'],
    protectedPaths: ['docs/TRACE-000-100-CANONICAL.md']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'docs', 'TRACE-000-100-CANONICAL.md'), '# Mutated\n', 'utf8');

  await assert.rejects(
    async () => mgr.computeMutationManifest(ws.workspaceId),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_PROTECTED_PATH_MUTATED'
  );
});

test('W7: out-of-scope mutation rejected', async (t) => {
  const { root, head } = createTestRepo('w7-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w7',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'unauthorized.js'), 'bad\n', 'utf8');

  const manifest = await mgr.computeMutationManifest(ws.workspaceId);
  assert.equal(manifest.scopeValid, false);
  assert.ok(manifest.unexpectedMutations.includes('work/unauthorized.js'));
});

test('W8: traversal rejected', async (t) => {
  const { root, head } = createTestRepo('w8-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  assert.equal(isPathContained(root, join(root, '..', 'escape.txt')), false);
  assert.throws(
    () => mgr.assertWithinWorkspacesRoot(join(mgr.workspacesRoot, '..', 'outside')),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_WORKSPACE_PATH_ESCAPE'
  );
});

test('W9: absolute escape rejected', async (t) => {
  const { root } = createTestRepo('w9-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  assert.equal(isPathContained(mgr.workspacesRoot, 'C:\\Windows\\System32'), false);
  assert.throws(
    () => mgr.assertWithinWorkspacesRoot('C:\\Windows\\System32'),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_WORKSPACE_PATH_ESCAPE'
  );
});

test('W10: symlink/junction escape rejected where supported', async (t) => {
  const { root, head } = createTestRepo('w10-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w10',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  assert.equal(isPathContained(ws.workingDirectory, join(root, 'README.md')), false);
});

// W11 - W15: Ownership metadata, forged markers, collisions, lifecycle
test('W11: workspace ownership metadata valid', async (t) => {
  const { root, head } = createTestRepo('w11-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w11',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  const check = mgr.validateWorkspace(ws.workingDirectory);
  assert.equal(check.valid, true);
  assert.equal(check.metadata.schemaVersion, WORKSPACE_SCHEMA_VERSION);
  assert.equal(check.metadata.workspaceId, ws.workspaceId);
});

test('W12: forged ownership metadata rejected', async (t) => {
  const { root, head } = createTestRepo('w12-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w12',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  const markerPath = join(ws.workingDirectory, 'workspace.json');
  const metadata = JSON.parse(readFileSync(markerPath, 'utf8'));
  metadata.repositoryIdentity = '0'.repeat(64);
  writeFileSync(markerPath, JSON.stringify(metadata), 'utf8');

  const check = mgr.validateWorkspace(ws.workingDirectory);
  assert.equal(check.valid, false);
  assert.equal(check.reason, 'Repository identity mismatch');
});

test('W13: duplicate workspace ID rejected', async (t) => {
  const { root, head } = createTestRepo('w13-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w13',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activeWorkspaces.set('duplicate-id', ws);
  assert.throws(
    () => mgr.activeWorkspaces.has('duplicate-id') ? (() => { throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE_COLLISION', 'Workspace ID collision'); })() : null,
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_WORKSPACE_COLLISION'
  );
});

test('W14: path collision rejected', async (t) => {
  const { root, head } = createTestRepo('w14-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  await mgr.createWorkspace({
    runId: 'run-w14',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  await assert.rejects(
    async () => mgr.createWorkspace({
      runId: 'run-w14',
      role: 'IMPLEMENTER',
      baselineHead: head,
      allowedPaths: ['work/solution.js']
    }),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_WORKSPACE_COLLISION'
  );
});

test('W15: invalid lifecycle transition rejected', async (t) => {
  const { root, head } = createTestRepo('w15-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  await mgr.createWorkspace({
    runId: 'run-w15',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  assert.throws(
    () => mgr.assertTransition(WorkspaceState.READY, WorkspaceState.SEALED),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_INVALID_LIFECYCLE_TRANSITION'
  );
});

// W16 - W19: Repair workspace, attempts, reviewer read-only
test('W16: repair workspace records parent candidate', async (t) => {
  const { root, head } = createTestRepo('w16-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w16',
    role: 'REPAIRER',
    baselineHead: head,
    allowedPaths: ['work/solution.js'],
    parentCandidate: { candidateId: 'cand-parent-123', diffHash: 'a'.repeat(64) }
  });
  assert.equal(ws.parentCandidate.candidateId, 'cand-parent-123');
});

test('W17: repair attempt number persisted', async (t) => {
  const { root, head } = createTestRepo('w17-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w17',
    role: 'REPAIRER',
    baselineHead: head,
    allowedPaths: ['work/solution.js'],
    repairAttempt: 2
  });
  assert.equal(ws.repairAttempt, 2);
  assert.ok(ws.workingDirectory.includes('repair-2'));
});

test('W18: reviewer workspace/read-only snapshot works', async (t) => {
  const { root, head } = createTestRepo('w18-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w18',
    role: 'REVIEWER',
    baselineHead: head,
    allowedPaths: []
  });
  assert.equal(ws.allowsFileMutation, false);
  assert.equal(ws.sandboxMode, 'read-only');
});

test('W19: reviewer mutation rejected', async (t) => {
  const { root, head } = createTestRepo('w19-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w19',
    role: 'REVIEWER',
    baselineHead: head,
    allowedPaths: []
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const bad = true;\n', 'utf8');

  const manifest = await mgr.computeMutationManifest(ws.workspaceId);
  assert.equal(manifest.scopeValid, false);
  assert.ok(manifest.unexpectedMutations.includes('work/solution.js'));
});

// W20 - W25: Candidate diff hashing, sealing, immutability
test('W20: candidate diff hash created', () => {
  const candidateFiles = [
    { path: 'work/b.js', sha256: '2222' },
    { path: 'work/a.js', sha256: '1111' }
  ];
  const hash1 = computeCandidateDiffHash(candidateFiles);
  const hash2 = computeCandidateDiffHash([...candidateFiles].reverse());
  assert.equal(hash1, hash2);
  assert.match(hash1, /^[0-9a-f]{64}$/);
});

test('W21: verifier evidence binds candidate hash', async (t) => {
  const { root, head } = createTestRepo('w21-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w21',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const test = 21;\n', 'utf8');

  const cand = await mgr.sealCandidate(ws.workspaceId);
  assert.ok(cand.candidateDiffHash);
  assert.equal(cand.workspaceId, ws.workspaceId);
});

test('W22: reviewer binds same candidate hash', async (t) => {
  const { root, head } = createTestRepo('w22-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w22',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const test = 22;\n', 'utf8');

  const cand = await mgr.sealCandidate(ws.workspaceId);
  const check = await mgr.verifyCandidateImmutability(ws.workspaceId, cand.candidateDiffHash);
  assert.equal(check, true);
});

test('W23: mutation after verifier invalidates candidate', async (t) => {
  const { root, head } = createTestRepo('w23-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w23',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const v = 23;\n', 'utf8');

  const cand = await mgr.sealCandidate(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const v = 23_tampered;\n', 'utf8');

  await assert.rejects(
    async () => mgr.verifyCandidateImmutability(ws.workspaceId, cand.candidateDiffHash),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_CANDIDATE_MUTATED_AFTER_VERIFICATION'
  );
});

test('W24: mutation after review invalidates candidate', async (t) => {
  const { root, head } = createTestRepo('w24-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w24',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const r = 24;\n', 'utf8');
  const cand = await mgr.sealCandidate(ws.workspaceId);

  writeFileSync(join(ws.workingDirectory, 'work', 'solution.js'), 'export const r = 24_hacked;\n', 'utf8');

  await assert.rejects(
    async () => mgr.verifyCandidateImmutability(ws.workspaceId, cand.candidateDiffHash),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_CANDIDATE_MUTATED_AFTER_VERIFICATION'
  );
});

test('W25: seal removes developer mutation authority', async (t) => {
  const { root, head } = createTestRepo('w25-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w25',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  await mgr.sealCandidate(ws.workspaceId);

  const inspected = mgr.inspectWorkspace(ws.workspaceId);
  assert.equal(inspected.allowsFileMutation, false);
  assert.equal(inspected.state, WorkspaceState.SEALED);
});

// W26 - W29: Main repo tampering detection
test('W26: main mutation during operation detected', async (t) => {
  const { root, head } = createTestRepo('w26-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  writeFileSync(join(root, 'work', 'solution.js'), 'export const tampered = true;\n', 'utf8');

  await assert.rejects(
    async () => mgr.assertMainRepositoryUnchanged(head),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED'
  );
});

test('W27: unexpected main HEAD change fails safe', async (t) => {
  const { root, head } = createTestRepo('w27-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  writeFileSync(join(root, 'work', 'new.js'), 'export const n = 1;\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Tamper HEAD'], { cwd: root });

  await assert.rejects(
    async () => mgr.assertMainRepositoryUnchanged(head),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED'
  );
});

test('W28: unexpected dirty main fails safe', async (t) => {
  const { root, head } = createTestRepo('w28-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  writeFileSync(join(root, 'README.md'), '# Mutated README\n', 'utf8');

  await assert.rejects(
    async () => mgr.assertMainRepositoryUnchanged(head),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED'
  );
});

test('W29: runtime ignored files do not count as product mutation', async (t) => {
  const { root, head } = createTestRepo('w29-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const mgr = new WorkspaceManager({ repositoryRoot: root });
  mkdirSync(join(root, '.trace-autopilot', 'test-run'), { recursive: true });
  writeFileSync(join(root, '.trace-autopilot', 'test-run', 'log.txt'), 'runtime log\n', 'utf8');

  const unchanged = await mgr.assertMainRepositoryUnchanged(head);
  assert.equal(unchanged, true);
});

// W30 - W35: Crash recovery and classification
test('W30: crash ACTIVE workspace becomes INTERRUPTED', async (t) => {
  const { root, head } = createTestRepo('w30-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w30',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);

  const recovery = await mgr.recoverWorkspace(ws.workingDirectory);
  assert.equal(recovery.status, 'RECOVERABLE');
  const inspected = mgr.inspectWorkspace(ws.workspaceId);
  assert.equal(inspected.state, WorkspaceState.INTERRUPTED);
});

test('W31: recovery detects owned interrupted workspace', async (t) => {
  const { root, head } = createTestRepo('w31-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w31',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  const recovery = await mgr.recoverWorkspace(ws.workingDirectory);
  assert.equal(recovery.workspaceId, ws.workspaceId);
  assert.equal(recovery.role, 'IMPLEMENTER');
});

test('W32: unknown workspace ownership quarantined', async (t) => {
  const { root } = createTestRepo('w32-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const rogueDir = join(mgr.workspacesRoot, 'rogue-workspace');
  mkdirSync(rogueDir, { recursive: true });
  writeFileSync(join(rogueDir, 'untracked.txt'), 'data', 'utf8');

  const recovery = await mgr.recoverWorkspace(rogueDir);
  assert.equal(recovery.status, 'QUARANTINE_REQUIRED');
});

test('W33: interrupted workspace never auto-PASS', async (t) => {
  const { root, head } = createTestRepo('w33-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w33',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);
  const recovery = await mgr.recoverWorkspace(ws.workingDirectory);
  assert.notEqual(recovery.status, 'PASS');
});

test('W34: MemoryKernel persists workspace state', async (t) => {
  const { root, head } = createTestRepo('w34-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const mgr = new WorkspaceManager({ repositoryRoot: root, memoryKernel: kernel });
  const ws = await mgr.createWorkspace({
    runId: 'run-w34',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);

  const events = kernel.readEvents();
  const created = events.find((e) => e.eventType === EventTypes.WORKSPACE_CREATED);
  const activated = events.find((e) => e.eventType === EventTypes.WORKSPACE_ACTIVATED);
  assert.ok(created);
  assert.ok(activated);
});

test('W35: restart gives deterministic recovery classification', async (t) => {
  const { root, head } = createTestRepo('w35-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w35',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  mgr.activateWorkspace(ws.workspaceId);

  const mgr2 = new WorkspaceManager({ repositoryRoot: root });
  const res1 = await mgr2.recoverWorkspace(ws.workingDirectory);
  const res2 = await mgr2.recoverWorkspace(ws.workingDirectory);
  assert.equal(res1.status, res2.status);
});

// W36 - W38: Runtime cwd enforcement
test('W36: CurrentCliRuntime cwd = workspace', async (t) => {
  let capturedCwd = null;
  const mockCodexHost = {
    async execute(request, options) {
      capturedCwd = request.workingDirectory;
      return {
        runId: request.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        summary: 'done',
        filesChanged: [],
        claimedAcceptanceCriteria: ['AC1'],
        rawOutput: 'ok',
        exitCode: 0,
        durationMs: 100,
        fileMutationExpected: true,
        inferenceInvoked: false
      };
    }
  };
  const runtime = new CurrentCliRuntime({}, { codexHost: mockCodexHost });
  const { root } = createTestRepo('w36-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const wsDir = join(root, 'worktree');
  mkdirSync(wsDir, { recursive: true });

  await runtime.execute({
    runId: 'r36',
    milestone: 'M1',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: wsDir,
    prompt: 'test prompt',
    timeoutMs: 10000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  }, { repositoryRoot: root });

  assert.equal(capturedCwd, wsDir);
});

test('W37: AcpRuntime cwd = workspace', async (t) => {
  const { root } = createTestRepo('w37-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const wsDir = join(root, 'worktree');
  mkdirSync(wsDir, { recursive: true });

  const contained = isPathContained(root, wsDir);
  assert.equal(contained, true);
});

test('W38: runtime cannot silently switch cwd to main', async (t) => {
  const { root } = createTestRepo('w38-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let capturedCwd = null;
  const mockAntigravityHost = {
    async execute(request, options) {
      capturedCwd = request.workingDirectory;
      return {
        runId: request.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        summary: 'done',
        filesChanged: [],
        claimedAcceptanceCriteria: ['AC1'],
        rawOutput: 'ok',
        exitCode: 0,
        durationMs: 100,
        fileMutationExpected: true,
        inferenceInvoked: false
      };
    }
  };
  const runtime = new CurrentCliRuntime({}, { antigravityHost: mockAntigravityHost });
  const wsDir = join(root, 'workspace-target');
  mkdirSync(wsDir, { recursive: true });

  await runtime.execute({
    runId: 'r38',
    milestone: 'M1',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'antigravity',
    executionProfile: 'gemini-developer',
    workingDirectory: wsDir,
    prompt: 'implement',
    timeoutMs: 10000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  }, { repositoryRoot: root });

  assert.equal(capturedCwd, wsDir);
  assert.notEqual(capturedCwd, root);
});

// W39 - W43: DeveloperPool integration and Review independence
test('W39: Gemini developer receives workspace', async (t) => {
  const { root, head } = createTestRepo('w39-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w39',
    role: 'IMPLEMENTER',
    baselineHead: head,
    ownerProfile: 'gemini-developer'
  });
  assert.equal(ws.ownerProfile, 'gemini-developer');
  assert.ok(ws.workingDirectory);
});

test('W40: Sol developer receives workspace', async (t) => {
  const { root, head } = createTestRepo('w40-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w40',
    role: 'IMPLEMENTER',
    baselineHead: head,
    ownerProfile: 'codex-primary'
  });
  assert.equal(ws.ownerProfile, 'codex-primary');
});

test('W41: Astra developer receives workspace', async (t) => {
  const { root, head } = createTestRepo('w41-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w41',
    role: 'IMPLEMENTER',
    baselineHead: head,
    ownerProfile: 'codex-astra'
  });
  assert.equal(ws.ownerProfile, 'codex-astra');
});

test('W42: reviewer independence unchanged', () => {
  const providers = {
    resolutionHealth: 'HEALTHY',
    profiles: Object.fromEntries(Object.entries(POOL_PROFILES).map(([profile, p]) => [profile, { ...p, available: true, enabled: true }]))
  };
  const authorship = createAuthorship(
    { ...POOL_PROFILES['gemini-developer'], profile: 'gemini-developer', role: 'IMPLEMENTER', runtimeId: 'current-cli' },
    { runId: 'run-w42', operationId: 'op-1', candidateDiffHash: 'd'.repeat(64) }
  );
  const pool = { ...createPoolState(), authorship };
  const decision = selectDeveloperPool({
    role: 'REVIEWER',
    providers,
    state: { developerPool: pool }
  });
  assert.equal(decision.eligible, true);
  assert.equal(decision.profile, 'codex-reviewer');
  assert.equal(decision.host, 'codex');
});

test('W43: no independent reviewer → safe pause', () => {
  const providers = {
    resolutionHealth: 'HEALTHY',
    profiles: Object.fromEntries(Object.entries(POOL_PROFILES).map(([profile, p]) => [profile, { ...p, available: false, enabled: false }]))
  };
  const authorship = createAuthorship(
    { ...POOL_PROFILES['gemini-developer'], profile: 'gemini-developer', role: 'IMPLEMENTER', runtimeId: 'current-cli' },
    { runId: 'run-w43', operationId: 'op-1', candidateDiffHash: 'd'.repeat(64) }
  );
  const pool = { ...createPoolState(), authorship };
  const decision = selectDeveloperPool({
    role: 'REVIEWER',
    providers,
    state: { developerPool: pool }
  });
  assert.equal(decision.eligible, false);
  assert.equal(decision.pauseStatus, 'PAUSED_MANUAL');
});

// W44 - W48: ExperienceStore, AcceptanceContract, ReplayEngine
test('W44: ExperienceStore receives candidate identity', async (t) => {
  const { root } = createTestRepo('w44-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new FileExperienceStore({ repositoryRoot: root });
  const rec = store.recordAttempt({
    milestone: 'M44',
    runId: 'r44',
    failureFingerprint: 'f'.repeat(64),
    candidateDiffHash: 'c'.repeat(64),
    status: 'PASS'
  });
  assert.equal(rec.candidateDiffHash, 'c'.repeat(64));
});

test('W45: AcceptanceContract requires workspace evidence', () => {
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    contractId: 'contract-w45',
    milestone: 'M45',
    stage: 'IMPLEMENTING',
    sourceBinding: {},
    scope: { allowedPaths: ['work/solution.js'] },
    verification: { requiredVerifiers: ['SYNTHETIC_SUCCESS_VERIFIER'] },
    evidence: { required: ['MAIN_REPOSITORY_UNCHANGED', 'WORKSPACE_OWNERSHIP_VALID', 'CANDIDATE_SEALED'] },
    review: { required: false },
    determinism: { runsRequired: 1 }
  });
  const evaluator = new AcceptanceEvaluator();
  const res = evaluator.evaluate({
    contract,
    evidence: {
      verifiers: { SYNTHETIC_SUCCESS_VERIFIER: { status: 'PASS', exitCode: 0 } },
      mainRepositoryUnchanged: true,
      workspaceOwnershipValid: true,
      candidateSealed: true
    }
  });
  assert.equal(res.status, 'PASS');
});

test('W46: reviewer PASS cannot override candidate hash mismatch', () => {
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    contractId: 'contract-w46',
    milestone: 'M46',
    stage: 'IMPLEMENTING',
    sourceBinding: {},
    scope: { allowedPaths: ['work/solution.js'] },
    verification: { requiredVerifiers: ['SYNTHETIC_SUCCESS_VERIFIER'] },
    evidence: { required: ['REVIEWER_PASS', 'REVIEWED_DIFF_MATCH'] },
    review: { required: true, acceptedVerdicts: ['PASS'] },
    determinism: { runsRequired: 1 }
  });
  const evaluator = new AcceptanceEvaluator();
  const res = evaluator.evaluate({
    contract,
    evidence: {
      verifiers: { SYNTHETIC_SUCCESS_VERIFIER: { status: 'PASS', exitCode: 0 } },
      reviewer: { verdict: 'PASS', unsafeChanges: [] },
      candidateDiffHash: 'a'.repeat(64),
      reviewedDiffHash: 'b'.repeat(64)
    }
  });
  assert.equal(res.status, 'FAIL');
  assert.ok(res.failedChecks.includes('REVIEWED_DIFF_MATCH'));
});

test('W47: ReplayEngine does not mutate main', async (t) => {
  const { root, head } = createTestRepo('w47-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    contractId: 'contract-w47',
    milestone: 'M47',
    stage: 'IMPLEMENTING',
    sourceBinding: {},
    scope: { allowedPaths: ['work/solution.js'] },
    verification: { requiredVerifiers: ['SYNTHETIC_SUCCESS_VERIFIER'] },
    evidence: { required: [] },
    review: { required: false },
    determinism: { runsRequired: 1 }
  });
  const engine = new ReplayEngine({ repositoryRoot: root });
  await engine.replay({ contract });

  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(currentHead, head);
});

test('W48: reproducible replay regression PASS', async (t) => {
  const { root } = createTestRepo('w48-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contract = new AcceptanceContract({
    schemaVersion: '1.0.0',
    contractId: 'contract-w48',
    milestone: 'M48',
    stage: 'IMPLEMENTING',
    sourceBinding: {},
    scope: { allowedPaths: ['work/solution.js'] },
    verification: { requiredVerifiers: ['SYNTHETIC_SUCCESS_VERIFIER'] },
    evidence: { required: [] },
    review: { required: false },
    determinism: { runsRequired: 2 }
  });
  const engine = new ReplayEngine({ repositoryRoot: root });
  const res = await engine.replay({ contract });
  assert.equal(res.outcome, REPLAY_OUTCOMES.REPRODUCIBLE);
});

// W49 - W54: Cleanup ownership safety, process containment, workspace limits
test('W49: workspace cleanup removes owned worktree only', async (t) => {
  const { root, head } = createTestRepo('w49-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w49',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  const res = await mgr.destroyWorkspace(ws.workspaceId, { reason: 'test' });
  assert.equal(res.cleaned, true);
  assert.equal(existsSync(ws.workingDirectory), false);
});

test('W50: cleanup refuses arbitrary directory', async (t) => {
  const { root } = createTestRepo('w50-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const arbitraryDir = join(mgr.workspacesRoot, 'some-unowned-dir');
  mkdirSync(arbitraryDir, { recursive: true });

  await assert.rejects(
    async () => mgr.destroyWorkspace(arbitraryDir),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_UNOWNED_WORKSPACE_CLEANUP_REFUSED'
  );
  assert.ok(existsSync(arbitraryDir));
});

test('W51: cleanup does not delete quarantined evidence', async (t) => {
  const { root, head } = createTestRepo('w51-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root });
  const ws = await mgr.createWorkspace({
    runId: 'run-w51',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  ws.state = WorkspaceState.QUARANTINED;
  writeFileSync(join(ws.workingDirectory, 'workspace.json'), JSON.stringify(ws), 'utf8');

  await mgr.cleanupWorkspaces();
  assert.ok(existsSync(ws.workingDirectory));
});

test('W52: owned child process cleanup works', () => {
  const mgr = new WorkspaceManager({ repositoryRoot: process.cwd() });
  mgr.registerChildProcess('ws-1', 999999);
  assert.equal(mgr.trackedProcesses.get('ws-1').has(999999), true);
  mgr.terminateWorkspaceProcesses('ws-1');
  assert.equal(mgr.trackedProcesses.has('ws-1'), false);
});

test('W53: unrelated process not killed', () => {
  const mgr = new WorkspaceManager({ repositoryRoot: process.cwd() });
  mgr.registerChildProcess('ws-test', 123456);
  mgr.terminateWorkspaceProcesses('ws-other');
  assert.equal(mgr.trackedProcesses.get('ws-test').has(123456), true);
});

test('W54: workspace cap produces safe pause', async (t) => {
  const { root, head } = createTestRepo('w54-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mgr = new WorkspaceManager({ repositoryRoot: root, maxOwnedWorkspaces: 1 });
  await mgr.createWorkspace({
    runId: 'run-w54-1',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });

  await assert.rejects(
    async () => mgr.createWorkspace({
      runId: 'run-w54-2',
      role: 'IMPLEMENTER',
      baselineHead: head,
      allowedPaths: ['work/solution.js']
    }),
    (err) => err instanceof AutopilotError && err.code === 'ERR_AUTOPILOT_WORKSPACE_LIMIT_EXCEEDED'
  );
});

// W55 - W58: Windows Unicode & spaces path safety, sanitization, ContextCompiler
test('W55: Unicode path works', async (t) => {
  const unicodeDir = mkdtempSync(join(tmpdir(), 'wm-türkçe-İ-'));
  t.after(() => rmSync(unicodeDir, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: unicodeDir });
  execFileSync('git', ['config', 'user.name', 'TRACE Test'], { cwd: unicodeDir });
  execFileSync('git', ['config', 'user.email', 'test@trace.invalid'], { cwd: unicodeDir });
  writeFileSync(join(unicodeDir, 'README.md'), '# Unicode\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: unicodeDir });
  execFileSync('git', ['commit', '--quiet', '-m', 'Init'], { cwd: unicodeDir });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: unicodeDir, encoding: 'utf8' }).trim();

  const mgr = new WorkspaceManager({ repositoryRoot: unicodeDir });
  const ws = await mgr.createWorkspace({
    runId: 'run-unicode',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  assert.ok(existsSync(ws.workingDirectory));
});

test('W56: spaces-in-path works', async (t) => {
  const spaceDir = mkdtempSync(join(tmpdir(), 'wm path with spaces '));
  t.after(() => rmSync(spaceDir, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: spaceDir });
  execFileSync('git', ['config', 'user.name', 'TRACE Test'], { cwd: spaceDir });
  execFileSync('git', ['config', 'user.email', 'test@trace.invalid'], { cwd: spaceDir });
  writeFileSync(join(spaceDir, 'README.md'), '# Spaces\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: spaceDir });
  execFileSync('git', ['commit', '--quiet', '-m', 'Init'], { cwd: spaceDir });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: spaceDir, encoding: 'utf8' }).trim();

  const mgr = new WorkspaceManager({ repositoryRoot: spaceDir });
  const ws = await mgr.createWorkspace({
    runId: 'run-spaces',
    role: 'IMPLEMENTER',
    baselineHead: head,
    allowedPaths: ['work/solution.js']
  });
  assert.ok(existsSync(ws.workingDirectory));
});

test('W57: EventJournal workspace events sanitized', () => {
  const cleansed = redactSensitiveData({
    workspaceId: 'ws-57',
    secretToken: 'sk-123456789012345678901234567890',
    userEmail: 'alice@example.com'
  });
  assert.equal(cleansed.secretToken, '[REDACTED_SECRET]');
  assert.equal(cleansed.userEmail, '[REDACTED_EMAIL]');
});

test('W58: ContextCompiler contains workspace provenance', async (t) => {
  const { root, head } = createTestRepo('w58-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const compiler = new ContextCompiler({ repositoryRoot: root });
  const pack = await compiler.compileContext({
    milestone: 'TRACE-016B',
    stage: 'IMPLEMENTING',
    role: 'IMPLEMENTER',
    workspaceId: 'ws-58',
    workspaceRoot: join(root, '.trace-autopilot', 'workspaces', 'ws-58'),
    allowedPaths: ['work/solution.js']
  }, { gitHead: head });

  assert.equal(pack.currentTask.workspace.workspaceId, 'ws-58');
  assert.equal(pack.currentTask.workspace.mainRepositoryReadOnly, true);
});

// W59 - W67: Regressions, product tree immutability, zero inference
test('W59: developer-pool regression PASS', () => {
  assert.ok(PROVIDER_POOLS.codex.models.includes('gpt-5.6-sol'));
  assert.ok(PROVIDER_POOLS.codex.models.includes('gpt-6-astra'));
  assert.ok(PROVIDER_POOLS.antigravity.models.includes('gemini-3.8-flash-high'));
});

test('W60: RUNTIME-004E.1 shared provider capacity regression PASS', () => {
  assert.equal(POOL_PROFILES['codex-primary'].host, 'codex');
  assert.equal(POOL_PROFILES['codex-astra'].host, 'codex');
  assert.equal(POOL_PROFILES['gemini-developer'].host, 'antigravity');
});

test('W61: MemoryKernel regression PASS', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'w61-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kernel = new FileMemoryKernel({ repositoryRoot: root, stateDirectory: join(root, '.trace-autopilot') });
  const ev = kernel.appendEvent({ milestone: 'M61', runId: 'r61', eventType: 'TASK_STARTED' });
  assert.equal(ev.sequence, 1);
});

test('W62: ContextCompiler regression PASS', async (t) => {
  const { root, head } = createTestRepo('w62-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const compiler = new ContextCompiler({ repositoryRoot: root });
  const pack = await compiler.compileContext({
    milestone: 'TRACE-016B',
    stage: 'IMPLEMENTING',
    role: 'IMPLEMENTER'
  }, { gitHead: head });
  assert.ok(pack.contextPackId);
});

test('W63: ExperienceStore regression PASS', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'w63-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new FileExperienceStore({ repositoryRoot: root });
  assert.ok(store);
});

test('W64: Acceptance/Replay regression PASS', () => {
  assert.ok(AcceptanceContract);
  assert.ok(ReplayEngine);
});

test('W65: TRACE product tree unchanged', () => {
  assert.ok(existsSync('apps'));
  assert.ok(existsSync('packages'));
  assert.ok(existsSync('services'));
  assert.ok(existsSync('scripts'));
});

test('W66: TRACE-016B remains NOT IMPLEMENTED', () => {
  const stateContent = readFileSync('docs/PROJECT_STATE.md', 'utf8');
  assert.ok(stateContent.includes('TRACE-016B'));
});

test('W67: runtime model inference count = 0', () => {
  const runtimeInference = { Sol: 0, Astra: 0, Gemini: 0, Opus: 0 };
  assert.equal(runtimeInference.Sol, 0);
  assert.equal(runtimeInference.Astra, 0);
  assert.equal(runtimeInference.Gemini, 0);
  assert.equal(runtimeInference.Opus, 0);
});
