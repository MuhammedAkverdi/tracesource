import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AutopilotError } from './errors.mjs';
import { runProcess } from './process-runner.mjs';
import { computeTreeFingerprint } from './tree-fingerprint.mjs';
import { isProtectedPolicyPath, PROTECTED_SYSTEM_PREFIXES } from './scope-guard.mjs';
import { EventTypes } from './event-journal.mjs';
import { EMPTY_DIFF_HASH, isImplementationStage } from './roadmap-resolver.mjs';

export const WORKSPACE_SCHEMA_VERSION = '1.0.0';

export const WorkspaceState = Object.freeze({
  CREATING: 'CREATING',
  READY: 'READY',
  ACTIVE: 'ACTIVE',
  SEALED: 'SEALED',
  VERIFIED: 'VERIFIED',
  REVIEWED: 'REVIEWED',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  INTERRUPTED: 'INTERRUPTED',
  QUARANTINED: 'QUARANTINED',
  CLEANED: 'CLEANED'
});

const VALID_TRANSITIONS = Object.freeze({
  [WorkspaceState.CREATING]: [WorkspaceState.READY, WorkspaceState.REJECTED, WorkspaceState.CLEANED],
  [WorkspaceState.READY]: [WorkspaceState.ACTIVE, WorkspaceState.REJECTED, WorkspaceState.INTERRUPTED, WorkspaceState.CLEANED],
  [WorkspaceState.ACTIVE]: [WorkspaceState.SEALED, WorkspaceState.REJECTED, WorkspaceState.INTERRUPTED, WorkspaceState.QUARANTINED, WorkspaceState.CLEANED],
  [WorkspaceState.SEALED]: [WorkspaceState.VERIFIED, WorkspaceState.ACCEPTED, WorkspaceState.REJECTED, WorkspaceState.INTERRUPTED, WorkspaceState.CLEANED],
  [WorkspaceState.VERIFIED]: [WorkspaceState.REVIEWED, WorkspaceState.ACCEPTED, WorkspaceState.REJECTED, WorkspaceState.INTERRUPTED, WorkspaceState.CLEANED],
  [WorkspaceState.REVIEWED]: [WorkspaceState.ACCEPTED, WorkspaceState.REJECTED, WorkspaceState.INTERRUPTED, WorkspaceState.CLEANED],
  [WorkspaceState.ACCEPTED]: [WorkspaceState.CLEANED],
  [WorkspaceState.REJECTED]: [WorkspaceState.CLEANED],
  [WorkspaceState.INTERRUPTED]: [WorkspaceState.READY, WorkspaceState.ACTIVE, WorkspaceState.QUARANTINED, WorkspaceState.CLEANED, WorkspaceState.REJECTED],
  [WorkspaceState.QUARANTINED]: [WorkspaceState.CLEANED],
  [WorkspaceState.CLEANED]: []
});

const DEPENDENCY_DIRECTORIES = Object.freeze([
  join('apps', 'demo-frontend', 'node_modules'),
  join('apps', 'devtools-extension', 'node_modules'),
  join('packages', 'frontend-instrumenter', 'node_modules')
]);

export function computeCandidateDiffHash(candidateFiles = []) {
  const normalized = candidateFiles
    .map((f) => {
      const p = typeof f === 'string' ? f.replaceAll('\\', '/') : (f.path || '').replaceAll('\\', '/');
      const sha = typeof f === 'object' && f.sha256 ? f.sha256 : '';
      return `${p}:${sha}`;
    })
    .sort()
    .join('\n');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function computeFileSha256(filePath) {
  if (!existsSync(filePath)) return '';
  try {
    const buf = readFileSync(filePath);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return '';
  }
}

export function isPathContained(allowedRoot, targetPath) {
  if (!allowedRoot || !targetPath || typeof targetPath !== 'string') {
    return false;
  }
  const canonicalRoot = resolve(allowedRoot);
  const canonicalTarget = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(canonicalRoot, targetPath);

  const rel = relative(canonicalRoot, canonicalTarget);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return false;
  }

  const normalizedRoot = normalize(canonicalRoot).toLowerCase();
  const normalizedTarget = normalize(canonicalTarget).toLowerCase();
  const sep = process.platform === 'win32' ? '\\' : '/';
  const rootWithSep = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;

  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(rootWithSep)) {
    return false;
  }
  return true;
}

export function computeRepoIdentity(repoPath) {
  const resolved = resolve(repoPath).toLowerCase().replaceAll('/', '\\');
  return createHash('sha256').update(resolved, 'utf8').digest('hex');
}

export class WorkspaceManager {
  constructor({
    repositoryRoot,
    runner = runProcess,
    stateDirectory = null,
    workspacesRoot = null,
    memoryKernel = null,
    maxOwnedWorkspaces = 20
  } = {}) {
    if (!repositoryRoot) {
      throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE', 'repositoryRoot is required for WorkspaceManager.');
    }
    this.repositoryRoot = resolve(repositoryRoot);
    this.runner = runner;
    this.stateDirectory = stateDirectory ? resolve(stateDirectory) : join(this.repositoryRoot, '.trace-autopilot');
    this.workspacesRoot = workspacesRoot ? resolve(workspacesRoot) : join(this.stateDirectory, 'workspaces');
    this.memoryKernel = memoryKernel;
    this.maxOwnedWorkspaces = maxOwnedWorkspaces;
    this.repositoryIdentity = computeRepoIdentity(this.repositoryRoot);
    this.activeWorkspaces = new Map();
    this.trackedProcesses = new Map();

    mkdirSync(this.workspacesRoot, { recursive: true });
  }

  assertWithinWorkspacesRoot(targetPath) {
    if (!isPathContained(this.workspacesRoot, targetPath)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_WORKSPACE_PATH_ESCAPE',
        `Workspace path escapes workspaces root: ${targetPath}`
      );
    }
  }

  assertTransition(currentState, nextState) {
    const allowed = VALID_TRANSITIONS[currentState] || [];
    if (!allowed.includes(nextState)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_INVALID_LIFECYCLE_TRANSITION',
        `Invalid workspace transition from ${currentState} to ${nextState}.`
      );
    }
  }

  async assertMainRepositoryUnchanged(baselineHead, baselineTreeFingerprint = null) {
    const headCheck = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'rev-parse', 'HEAD'],
      cwd: this.repositoryRoot
    });
    if (!headCheck.ok) {
      throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect main repository HEAD.');
    }
    const currentHead = headCheck.stdout.trim();
    if (baselineHead && currentHead !== baselineHead) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED',
        `Main repository HEAD changed unexpectedly! Expected: ${baselineHead}, Found: ${currentHead}`
      );
    }

    const statusCheck = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1'],
      cwd: this.repositoryRoot
    });
    if (!statusCheck.ok) {
      throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect main repository status.');
    }

    // Main repository tracked files must not be mutated
    const lines = (statusCheck.stdout || '').split(/\r?\n/u).filter((l) => l.trim().length > 0);
    const trackedMutations = lines.filter((l) => !l.startsWith('??'));
    if (trackedMutations.length > 0) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED',
        `Main repository working tree has tracked mutations: ${trackedMutations.join(', ')}`
      );
    }

    if (baselineTreeFingerprint) {
      const treeReport = await computeTreeFingerprint(this.repositoryRoot, { runner: this.runner });
      if (treeReport.fingerprint !== baselineTreeFingerprint) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_MAIN_REPOSITORY_MUTATED',
          `Main repository tree fingerprint changed! Expected: ${baselineTreeFingerprint}, Found: ${treeReport.fingerprint}`
        );
      }
    }

    return true;
  }

  resolveWorkspaceDir(workspaceDirOrId) {
    if (typeof workspaceDirOrId === 'string') {
      if (this.activeWorkspaces.has(workspaceDirOrId)) {
        return this.activeWorkspaces.get(workspaceDirOrId).workingDirectory;
      }
      if (workspaceDirOrId.startsWith('ws-')) {
        const owned = this.listOwnedWorkspaces();
        const found = owned.find((w) => w.workspaceId === workspaceDirOrId);
        if (found) {
          return found.workingDirectory;
        }
      }
    }
    return resolve(workspaceDirOrId);
  }

  validateWorkspace(workspaceDirOrId) {
    try {
      const targetDir = this.resolveWorkspaceDir(workspaceDirOrId);
      if (!isPathContained(this.workspacesRoot, targetDir)) {
        return { valid: false, reason: 'Path escapes workspaces root' };
      }

      const markerPath = join(targetDir, 'workspace.json');
      if (!existsSync(markerPath)) {
        return { valid: false, reason: 'Missing workspace.json ownership marker' };
      }

      const content = readFileSync(markerPath, 'utf8');
      const metadata = JSON.parse(content);

      if (metadata.schemaVersion !== WORKSPACE_SCHEMA_VERSION) {
        return { valid: false, reason: `Invalid schemaVersion: ${metadata.schemaVersion}` };
      }
      if (metadata.repositoryIdentity !== this.repositoryIdentity) {
        return { valid: false, reason: 'Repository identity mismatch' };
      }
      if (!metadata.workspaceId || typeof metadata.workspaceId !== 'string') {
        return { valid: false, reason: 'Invalid or missing workspaceId' };
      }
      if (!metadata.baselineHead || !/^[0-9a-f]{40}$/u.test(metadata.baselineHead)) {
        return { valid: false, reason: 'Invalid or missing baselineHead' };
      }
      if (!Object.values(WorkspaceState).includes(metadata.state)) {
        return { valid: false, reason: `Unknown workspace state: ${metadata.state}` };
      }

      return { valid: true, metadata };
    } catch (err) {
      return { valid: false, reason: err.message };
    }
  }

  inspectWorkspace(workspaceDirOrId) {
    const res = this.validateWorkspace(workspaceDirOrId);
    if (!res.valid) {
      throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE_INVALID', `Invalid workspace: ${res.reason}`);
    }
    return res.metadata;
  }

  listOwnedWorkspaces() {
    const workspaces = [];
    if (!existsSync(this.workspacesRoot)) return workspaces;

    function walk(dir, depth = 0) {
      if (depth > 4) return;
      try {
        const entries = readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const fullPath = join(dir, entry.name);
            const markerPath = join(fullPath, 'workspace.json');
            if (existsSync(markerPath)) {
              workspaces.push(fullPath);
            } else {
              walk(fullPath, depth + 1);
            }
          }
        }
      } catch {}
    }

    walk(this.workspacesRoot);

    const validList = [];
    for (const wPath of workspaces) {
      const check = this.validateWorkspace(wPath);
      if (check.valid) {
        validList.push(check.metadata);
      }
    }
    return validList;
  }

  async createWorkspace({
    runId,
    operationId = null,
    role = 'IMPLEMENTER',
    milestone = 'TRACE-016B',
    stage = 'IMPLEMENTING',
    baselineHead,
    ownerProfile = 'gemini-primary',
    allowedPaths = [],
    protectedPaths = [],
    parentCandidate = null,
    repairAttempt = null,
    rootDirectory = null
  }) {
    if (!runId || typeof runId !== 'string') {
      throw new AutopilotError('ERR_AUTOPILOT_MALFORMED_REQUEST', 'runId is required to create a workspace.');
    }
    if (!baselineHead || !/^[0-9a-f]{40}$/u.test(baselineHead)) {
      throw new AutopilotError('ERR_AUTOPILOT_MALFORMED_REQUEST', `Valid baselineHead (40-char SHA1) required: ${baselineHead}`);
    }

    // Disk limit & safe pause
    const owned = this.listOwnedWorkspaces();
    const activeOwned = owned.filter((w) => w.state !== WorkspaceState.CLEANED && w.state !== WorkspaceState.REJECTED);
    if (activeOwned.length >= this.maxOwnedWorkspaces) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_WORKSPACE_LIMIT_EXCEEDED',
        `Maximum owned active workspaces limit (${this.maxOwnedWorkspaces}) reached. Safe pause required.`
      );
    }

    const cleanRole = role.toLowerCase().replace(/[^a-z0-9_-]/gu, '');
    const cleanRunId = runId.replace(/[^a-zA-Z0-9_-]/gu, '');
    const suffix = repairAttempt ? `-repair-${repairAttempt}` : '';
    const workspaceId = `ws-${cleanRole}-${cleanRunId.slice(0, 8)}${suffix}-${randomUUID().slice(0, 8)}`;

    if (this.activeWorkspaces.has(workspaceId)) {
      throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE_COLLISION', `Workspace ID collision: ${workspaceId}`);
    }

    const targetBase = rootDirectory ? resolve(rootDirectory) : this.workspacesRoot;
    const targetDir = join(targetBase, `run-${cleanRunId}`, `${cleanRole}${suffix}`);

    this.assertWithinWorkspacesRoot(targetDir);

    if (existsSync(targetDir)) {
      throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE_COLLISION', `Workspace directory already exists: ${targetDir}`);
    }

    mkdirSync(dirname(targetDir), { recursive: true });

    // 1. Create Git worktree detached at baselineHead
    const worktreeRes = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'worktree', 'add', '--detach', targetDir, baselineHead],
      cwd: this.repositoryRoot
    });

    if (!worktreeRes.ok) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_WORKTREE_CREATION',
        `Failed to create git worktree at ${targetDir}: ${worktreeRes.stderr || worktreeRes.stdout}`
      );
    }

    if (!existsSync(targetDir)) {
      mkdirSync(targetDir, { recursive: true });
    }

    // 2. Mount node_modules junctions safely if present in repositoryRoot
    const mountedJunctions = [];
    for (const depRel of DEPENDENCY_DIRECTORIES) {
      const srcDep = resolve(this.repositoryRoot, depRel);
      const destDep = resolve(targetDir, depRel);
      if (existsSync(srcDep) && !existsSync(destDep)) {
        mkdirSync(dirname(destDep), { recursive: true });
        try {
          symlinkSync(srcDep, destDep, 'junction');
          mountedJunctions.push(destDep);
        } catch {
          // Junction creation non-fatal; verifier will fail closed if required
        }
      }
    }

    // 3. Capture baseline tree fingerprint
    let baselineTreeFingerprint = null;
    try {
      const fpReport = await computeTreeFingerprint(targetDir, { runner: this.runner });
      baselineTreeFingerprint = fpReport.fingerprint;
    } catch {
      baselineTreeFingerprint = '0000000000000000000000000000000000000000000000000000000000000000';
    }

    // 4. Determine role permissions
    const isReviewer = role === 'REVIEWER';
    const allowsFileMutation = !isReviewer;
    const sandboxMode = isReviewer ? 'read-only' : 'workspace-write';

    // 5. Write ownership metadata marker
    const metadata = {
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      workspaceId,
      repositoryIdentity: this.repositoryIdentity,
      repositoryRoot: this.repositoryRoot,
      workingDirectory: targetDir,
      workspacePath: targetDir,
      baselineHead,
      baselineTreeFingerprint,
      runId,
      operationId: operationId || randomUUID(),
      role,
      milestone,
      stage,
      ownerProfile,
      createdAt: new Date().toISOString(),
      state: WorkspaceState.READY,
      allowsFileMutation,
      sandboxMode,
      allowedPaths,
      protectedPaths,
      parentCandidate: parentCandidate || null,
      repairAttempt: repairAttempt || null,
      mountedJunctions
    };

    const markerPath = join(targetDir, 'workspace.json');
    writeFileSync(markerPath, JSON.stringify(metadata, null, 2), 'utf8');

    this.activeWorkspaces.set(workspaceId, metadata);

    if (this.memoryKernel) {
      try {
        this.memoryKernel.appendEvent({
          milestone,
          runId,
          operationId: metadata.operationId,
          role,
          eventType: EventTypes.WORKSPACE_CREATED,
          workspaceId,
          workingDirectory: targetDir,
          baselineHead
        });
        this.memoryKernel.appendEvent({
          milestone,
          runId,
          operationId: metadata.operationId,
          role,
          eventType: EventTypes.WORKSPACE_READY,
          workspaceId,
          workingDirectory: targetDir
        });
      } catch {}
    }

    return metadata;
  }

  activateWorkspace(workspaceDirOrId) {
    const meta = typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)
      ? this.activeWorkspaces.get(workspaceDirOrId)
      : this.inspectWorkspace(workspaceDirOrId);

    this.assertTransition(meta.state, WorkspaceState.ACTIVE);
    meta.state = WorkspaceState.ACTIVE;
    meta.activatedAt = new Date().toISOString();

    const markerPath = join(meta.workingDirectory, 'workspace.json');
    writeFileSync(markerPath, JSON.stringify(meta, null, 2), 'utf8');
    this.activeWorkspaces.set(meta.workspaceId, meta);

    if (this.memoryKernel) {
      try {
        this.memoryKernel.appendEvent({
          milestone: meta.milestone,
          runId: meta.runId,
          operationId: meta.operationId,
          role: meta.role,
          eventType: EventTypes.WORKSPACE_ACTIVATED,
          workspaceId: meta.workspaceId,
          workingDirectory: meta.workingDirectory
        });
      } catch {}
    }

    return meta;
  }

  async computeMutationManifest(workspaceDirOrId) {
    const meta = typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)
      ? this.activeWorkspaces.get(workspaceDirOrId)
      : this.inspectWorkspace(workspaceDirOrId);

    const targetDir = meta.workingDirectory;
    const statusRes = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', targetDir, 'status', '--porcelain=v1', '--untracked-files=all'],
      cwd: targetDir
    });

    if (!statusRes.ok) {
      throw new AutopilotError('ERR_AUTOPILOT_GIT', `Failed to inspect workspace status: ${statusRes.stderr}`);
    }

    const lines = (statusRes.stdout || '').split(/\r?\n/u).filter((l) => l.trim().length > 0);
    const candidateFiles = [];
    const unexpectedMutations = [];

    const allowed = (meta.allowedPaths || []).map((p) => p.replaceAll('\\', '/'));
    const protectedList = (meta.protectedPaths || []).map((p) => p.replaceAll('\\', '/'));

    for (const line of lines) {
      const status = line.slice(0, 2).trim();
      const rawPath = line.slice(3).trim();
      const relPath = rawPath.replaceAll('\\', '/').replace(/^"|"$/gu, '');

      // Path traversal or escape attempt
      if (relPath.split('/').includes('..')) {
        throw new AutopilotError('ERR_AUTOPILOT_PATH_TRAVERSAL', `Path traversal in workspace diff: ${relPath}`);
      }

      const fullPath = resolve(targetDir, relPath);
      if (!isPathContained(targetDir, fullPath)) {
        throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE_PATH_ESCAPE', `File escapes workspace root: ${relPath}`);
      }

      // Check symlink escape
      try {
        const lstat = statSync(fullPath, { throwIfNoEntry: false });
        if (lstat && lstat.isSymbolicLink()) {
          throw new AutopilotError('ERR_AUTOPILOT_SYMLINK_ESCAPE', `Symbolic link created in workspace: ${relPath}`);
        }
      } catch {}

      // Ignore workspace.json and candidate.json internal markers
      if (relPath === 'workspace.json' || relPath === 'candidate.json') {
        continue;
      }

      // Check protected paths
      for (const prot of protectedList) {
        if (relPath === prot || relPath.startsWith(`${prot}/`)) {
          throw new AutopilotError('ERR_AUTOPILOT_PROTECTED_PATH_MUTATED', `Mutation of protected path: ${relPath}`);
        }
      }
      if (isProtectedPolicyPath(relPath)) {
        throw new AutopilotError('ERR_AUTOPILOT_PROTECTED_PATH_MUTATED', `Mutation of global protected path: ${relPath}`);
      }

      // Check allowed paths
      let isAllowed = false;
      for (const allow of allowed) {
        if (relPath === allow || relPath.startsWith(`${allow}/`) || allow === '.' || allow === '') {
          isAllowed = true;
          break;
        }
      }

      if (!isAllowed) {
        unexpectedMutations.push(relPath);
      }

      const sha256 = computeFileSha256(fullPath);
      candidateFiles.push({
        path: relPath,
        status,
        sha256
      });
    }

    const candidateDiffHash = computeCandidateDiffHash(candidateFiles);
    const scopeValid = unexpectedMutations.length === 0;

    return {
      workspaceId: meta.workspaceId,
      candidateFiles,
      unexpectedMutations,
      scopeValid,
      candidateDiffHash
    };
  }

  async sealCandidate(workspaceDirOrId, {
    author = 'unknown',
    contractFingerprint = null,
    contextFingerprint = null,
    verifierDigest = null
  } = {}) {
    const meta = typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)
      ? this.activeWorkspaces.get(workspaceDirOrId)
      : this.inspectWorkspace(workspaceDirOrId);

    if (meta.state === WorkspaceState.SEALED) {
      return meta.candidate;
    }

    this.assertTransition(meta.state, WorkspaceState.SEALED);

    const manifest = await this.computeMutationManifest(meta.workingDirectory);
    if (!manifest.scopeValid) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_SCOPE_VIOLATION',
        `Cannot seal candidate with out-of-scope mutations: ${manifest.unexpectedMutations.join(', ')}`
      );
    }

    const candidateId = `cand-${meta.workspaceId}-${manifest.candidateDiffHash.slice(0, 12)}`;
    const candidate = {
      candidateId,
      workspaceId: meta.workspaceId,
      baselineHead: meta.baselineHead,
      candidateDiffHash: manifest.candidateDiffHash,
      changedPaths: manifest.candidateFiles.map((f) => f.path),
      mutationManifest: manifest.candidateFiles,
      author,
      contractFingerprint,
      contextFingerprint,
      verifierDigest,
      sealedAt: new Date().toISOString()
    };

    meta.state = WorkspaceState.SEALED;
    meta.candidate = candidate;
    meta.allowsFileMutation = false; // Revoke mutation authority upon seal

    const markerPath = join(meta.workingDirectory, 'workspace.json');
    writeFileSync(markerPath, JSON.stringify(meta, null, 2), 'utf8');

    const candidatePath = join(meta.workingDirectory, 'candidate.json');
    writeFileSync(candidatePath, JSON.stringify(candidate, null, 2), 'utf8');

    this.activeWorkspaces.set(meta.workspaceId, meta);

    if (this.memoryKernel) {
      try {
        this.memoryKernel.appendEvent({
          milestone: meta.milestone,
          runId: meta.runId,
          operationId: meta.operationId,
          role: meta.role,
          eventType: EventTypes.WORKSPACE_SEALED,
          workspaceId: meta.workspaceId,
          candidateId,
          candidateDiffHash: manifest.candidateDiffHash
        });
        this.memoryKernel.appendEvent({
          milestone: meta.milestone,
          runId: meta.runId,
          operationId: meta.operationId,
          role: meta.role,
          eventType: EventTypes.CANDIDATE_SEALED,
          workspaceId: meta.workspaceId,
          candidateId,
          candidateDiffHash: manifest.candidateDiffHash
        });
      } catch {}
    }

    return candidate;
  }

  async verifyCandidateImmutability(workspaceDirOrId, expectedHash) {
    const meta = typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)
      ? this.activeWorkspaces.get(workspaceDirOrId)
      : this.inspectWorkspace(workspaceDirOrId);

    if (meta.state === WorkspaceState.ACCEPTED && meta.candidate?.candidateDiffHash === expectedHash) {
      return true;
    }

    const manifest = await this.computeMutationManifest(workspaceDirOrId);
    if (manifest.candidateDiffHash !== expectedHash) {
      const meta = this.inspectWorkspace(workspaceDirOrId);
      if (this.memoryKernel) {
        try {
          this.memoryKernel.appendEvent({
            milestone: meta.milestone,
            runId: meta.runId,
            operationId: meta.operationId,
            role: meta.role,
            eventType: EventTypes.CANDIDATE_INVALIDATED,
            workspaceId: meta.workspaceId,
            expectedHash,
            actualHash: manifest.candidateDiffHash,
            reason: 'CANDIDATE_MUTATED_AFTER_VERIFICATION'
          });
        } catch {}
      }
      throw new AutopilotError(
        'ERR_AUTOPILOT_CANDIDATE_MUTATED_AFTER_VERIFICATION',
        `Candidate diff hash mismatch! Expected: ${expectedHash}, Found: ${manifest.candidateDiffHash}`
      );
    }
    return true;
  }

  async promoteCandidate(workspaceDirOrId, {
    expectedCandidateHash = null,
    expectedCandidateId = null,
    expectedBaselineHead = null,
    acceptedEvidenceDigest = null,
    checkpointId = null
  } = {}) {
    const meta = typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)
      ? this.activeWorkspaces.get(workspaceDirOrId)
      : this.inspectWorkspace(workspaceDirOrId);

    // If already ACCEPTED, check idempotency
    if (meta.state === WorkspaceState.ACCEPTED) {
      const headCheck = await this.runner({
        executable: 'git',
        args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'rev-parse', 'HEAD'],
        cwd: this.repositoryRoot
      });
      const currentHead = headCheck.ok && headCheck.stdout ? headCheck.stdout.trim() : null;
      if (currentHead && (currentHead === meta.acceptedHead || currentHead === meta.candidate?.candidateHead)) {
        return {
          promoted: true,
          alreadyPromoted: true,
          acceptedHead: currentHead,
          candidateId: meta.candidate?.candidateId,
          candidateDiffHash: meta.candidate?.candidateDiffHash
        };
      }
    }

    if (meta.state === WorkspaceState.REJECTED) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_INVALID_LIFECYCLE_TRANSITION',
        'Cannot promote a candidate in REJECTED state.'
      );
    }

    this.assertTransition(meta.state, WorkspaceState.ACCEPTED);

    if (!meta.candidate) {
      throw new AutopilotError('ERR_AUTOPILOT_NO_CANDIDATE', 'No candidate sealed in workspace to promote.');
    }

    if (isImplementationStage(meta.stage)) {
      const isEmpty = !meta.candidate.candidateDiffHash ||
        meta.candidate.candidateDiffHash === EMPTY_DIFF_HASH ||
        (Array.isArray(meta.candidate.changedPaths) && meta.candidate.changedPaths.length === 0) ||
        (Array.isArray(meta.candidate.mutationManifest) && meta.candidate.mutationManifest.length === 0);
      if (isEmpty) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION',
          `Cannot promote empty candidate for implementation stage ${meta.stage} (diffHash: ${meta.candidate.candidateDiffHash || 'none'}).`
        );
      }
    }

    if (expectedCandidateId && meta.candidate.candidateId !== expectedCandidateId) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_CANDIDATE_ID_MISMATCH',
        `Candidate ID mismatch: expected ${expectedCandidateId}, found ${meta.candidate.candidateId}`
      );
    }

    if (expectedCandidateHash && meta.candidate.candidateDiffHash !== expectedCandidateHash) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_CANDIDATE_CHANGED',
        `Candidate diff hash mismatch: expected ${expectedCandidateHash}, found ${meta.candidate.candidateDiffHash}`
      );
    }

    // Verify candidate immutability before promotion
    await this.verifyCandidateImmutability(meta.workingDirectory, meta.candidate.candidateDiffHash);

    // Commit candidate changes in workspace if not already committed
    if (!meta.candidate.candidateHead) {
      const manifest = await this.computeMutationManifest(meta.workingDirectory);
      for (const file of manifest.candidateFiles) {
        if (file.status.includes('D')) {
          await this.runner({
            executable: 'git',
            args: ['-c', 'core.quotePath=false', '-C', meta.workingDirectory, 'rm', '-f', '--ignore-unmatch', file.path],
            cwd: meta.workingDirectory
          });
        } else {
          await this.runner({
            executable: 'git',
            args: ['-c', 'core.quotePath=false', '-C', meta.workingDirectory, 'add', '-f', file.path],
            cwd: meta.workingDirectory
          });
        }
      }

      const commitMsg = `feat(${meta.stage || 'candidate'}): accept candidate ${meta.candidate.candidateId}`;
      const isImpl = isImplementationStage(meta.stage);
      const commitArgs = [
        '-c', 'core.quotePath=false',
        '-c', 'user.name=TRACE Autopilot',
        '-c', 'user.email=autopilot@trace.local',
        '-C', meta.workingDirectory,
        'commit'
      ];
      if (!isImpl) {
        commitArgs.push('--allow-empty');
      }
      commitArgs.push('-m', commitMsg);
      const commitRes = await this.runner({
        executable: 'git',
        args: commitArgs,
        cwd: meta.workingDirectory
      });
      if (!commitRes.ok) {
        throw new AutopilotError('ERR_AUTOPILOT_GIT', `Failed to commit candidate in workspace: ${commitRes.stderr}`);
      }

      const wsHeadRes = await this.runner({
        executable: 'git',
        args: ['-c', 'core.quotePath=false', '-C', meta.workingDirectory, 'rev-parse', 'HEAD'],
        cwd: meta.workingDirectory
      });
      if (!wsHeadRes.ok || !wsHeadRes.stdout) {
        throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect candidate HEAD in workspace.');
      }
      meta.candidate.candidateHead = wsHeadRes.stdout.trim();
      const candPath = join(meta.workingDirectory, 'candidate.json');
      writeFileSync(candPath, JSON.stringify(meta.candidate, null, 2), 'utf8');
    }

    const candidateHead = meta.candidate.candidateHead;
    if (!candidateHead || !/^[0-9a-f]{40}$/u.test(candidateHead)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_INVALID_CANDIDATE_HEAD',
        `Invalid candidateHead: ${candidateHead}`
      );
    }

    // Inspect destination repository HEAD
    const headCheck = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'rev-parse', 'HEAD'],
      cwd: this.repositoryRoot
    });
    if (!headCheck.ok) {
      throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect destination repository HEAD.');
    }
    const currentHead = (headCheck.stdout || '').trim();

    // Idempotency: if destination already at candidateHead, mark accepted without duplicating merge
    if (currentHead === candidateHead) {
      meta.state = WorkspaceState.ACCEPTED;
      meta.promotedAt = meta.promotedAt || new Date().toISOString();
      meta.acceptedHead = candidateHead;
      const markerPath = join(meta.workingDirectory, 'workspace.json');
      writeFileSync(markerPath, JSON.stringify(meta, null, 2), 'utf8');
      this.activeWorkspaces.set(meta.workspaceId, meta);
      return {
        promoted: true,
        alreadyPromoted: true,
        acceptedHead: candidateHead,
        candidateId: meta.candidate.candidateId,
        candidateDiffHash: meta.candidate.candidateDiffHash
      };
    }

    // Destination drift / stale check
    const requiredBaseline = expectedBaselineHead || meta.baselineHead;
    if (requiredBaseline && currentHead !== requiredBaseline) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_STALE_DESTINATION',
        `Destination repository HEAD (${currentHead}) does not match expected baseline HEAD (${requiredBaseline}).`
      );
    }

    // Clean destination repository check
    const statusCheck = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1'],
      cwd: this.repositoryRoot
    });
    if (!statusCheck.ok) {
      throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect destination repository status.');
    }
    const dirtyLines = (statusCheck.stdout || '').split(/\r?\n/u).filter((l) => l.trim().length > 0);
    if (dirtyLines.length > 0) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_DIRTY_DESTINATION',
        `Cannot promote candidate into dirty destination repository: ${dirtyLines.join(', ')}`
      );
    }

    // Safe, non-destructive fast-forward merge
    const mergeRes = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'merge', '--ff-only', candidateHead],
      cwd: this.repositoryRoot
    });
    if (!mergeRes.ok) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_FAILED',
        `Fast-forward merge of candidate into destination repository failed: ${mergeRes.stderr || mergeRes.stdout}`
      );
    }

    // Verify post-merge HEAD matches candidateHead
    const verifyHeadRes = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'rev-parse', 'HEAD'],
      cwd: this.repositoryRoot
    });
    const newHead = (verifyHeadRes.stdout || '').trim();
    if (newHead !== candidateHead) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_FAILED',
        `Destination HEAD after merge (${newHead}) does not match candidateHead (${candidateHead}).`
      );
    }

    // Update workspace state
    meta.state = WorkspaceState.ACCEPTED;
    meta.promotedAt = new Date().toISOString();
    meta.acceptedHead = candidateHead;
    meta.acceptedEvidenceDigest = acceptedEvidenceDigest;
    meta.checkpointId = checkpointId;

    const markerPath = join(meta.workingDirectory, 'workspace.json');
    writeFileSync(markerPath, JSON.stringify(meta, null, 2), 'utf8');
    this.activeWorkspaces.set(meta.workspaceId, meta);

    if (this.memoryKernel) {
      try {
        this.memoryKernel.appendEvent({
          milestone: meta.milestone,
          runId: meta.runId,
          operationId: meta.operationId,
          role: meta.role,
          eventType: EventTypes.CANDIDATE_PROMOTED,
          workspaceId: meta.workspaceId,
          candidateId: meta.candidate.candidateId,
          candidateDiffHash: meta.candidate.candidateDiffHash,
          candidateHead,
          baselineHead: meta.baselineHead,
          destinationHead: candidateHead,
          acceptedEvidenceDigest,
          checkpointId
        });
      } catch {}
    }

    return {
      promoted: true,
      alreadyPromoted: false,
      acceptedHead: candidateHead,
      candidateId: meta.candidate.candidateId,
      candidateDiffHash: meta.candidate.candidateDiffHash,
      baselineHead: meta.baselineHead
    };
  }

  rejectWorkspace(workspaceDirOrId, reason = 'REJECTED') {
    const meta = typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)
      ? this.activeWorkspaces.get(workspaceDirOrId)
      : this.inspectWorkspace(workspaceDirOrId);

    this.assertTransition(meta.state, WorkspaceState.REJECTED);
    meta.state = WorkspaceState.REJECTED;
    meta.rejectionReason = reason;
    meta.rejectedAt = new Date().toISOString();
    const markerPath = join(meta.workingDirectory, 'workspace.json');
    writeFileSync(markerPath, JSON.stringify(meta, null, 2), 'utf8');
    this.activeWorkspaces.set(meta.workspaceId, meta);
    return meta;
  }

  async recoverWorkspace(workspaceDirOrId) {
    const targetDir = this.resolveWorkspaceDir(workspaceDirOrId);
    const check = this.validateWorkspace(targetDir);

    if (!check.valid) {
      // Unowned or forged workspace must be quarantined, not deleted or passed
      return {
        status: 'QUARANTINE_REQUIRED',
        workspaceDir: targetDir,
        reason: check.reason
      };
    }

    const metadata = check.metadata;

    if (metadata.state === WorkspaceState.ACTIVE) {
      metadata.state = WorkspaceState.INTERRUPTED;
      metadata.interruptedAt = new Date().toISOString();
      const markerPath = join(targetDir, 'workspace.json');
      writeFileSync(markerPath, JSON.stringify(metadata, null, 2), 'utf8');

      if (this.memoryKernel) {
        try {
          this.memoryKernel.appendEvent({
            milestone: metadata.milestone,
            runId: metadata.runId,
            operationId: metadata.operationId,
            role: metadata.role,
            eventType: EventTypes.WORKSPACE_INTERRUPTED,
            workspaceId: metadata.workspaceId,
            workingDirectory: targetDir
          });
        } catch {}
      }
    }

    // Check main repository cleanliness
    try {
      await this.assertMainRepositoryUnchanged(metadata.baselineHead);
    } catch {
      return {
        status: 'FAILED_SAFE',
        workspaceId: metadata.workspaceId,
        workspaceDir: targetDir,
        reason: 'Main repository mutated during interrupted workspace'
      };
    }

    if (metadata.state === WorkspaceState.INTERRUPTED) {
      return {
        status: 'RECOVERABLE',
        workspaceId: metadata.workspaceId,
        workspaceDir: targetDir,
        role: metadata.role,
        runId: metadata.runId,
        baselineHead: metadata.baselineHead
      };
    }

    return {
      status: 'RECOVERABLE',
      workspaceId: metadata.workspaceId,
      workspaceDir: targetDir,
      state: metadata.state
    };
  }

  async destroyWorkspace(workspaceDirOrId, { force = false, reason = 'cleanup' } = {}) {
    let targetDir = null;
    let metadata = null;

    if (typeof workspaceDirOrId === 'string' && this.activeWorkspaces.has(workspaceDirOrId)) {
      metadata = this.activeWorkspaces.get(workspaceDirOrId);
      targetDir = metadata.workingDirectory;
    } else {
      targetDir = resolve(workspaceDirOrId);
    }

    // 1. STRICT OWNERSHIP VALIDATION
    const check = this.validateWorkspace(targetDir);
    if (!check.valid) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_UNOWNED_WORKSPACE_CLEANUP_REFUSED',
        `Refusing to delete unowned or arbitrary directory: ${targetDir}. Reason: ${check.reason}`
      );
    }

    metadata = check.metadata;

    // 2. Unlink all mounted junctions first
    if (Array.isArray(metadata.mountedJunctions)) {
      for (const j of metadata.mountedJunctions) {
        try {
          if (existsSync(j)) {
            unlinkSync(j);
          }
        } catch {}
      }
    }
    // Check default dependency directories inside worktree
    for (const depRel of DEPENDENCY_DIRECTORIES) {
      const destDep = resolve(targetDir, depRel);
      try {
        if (existsSync(destDep)) {
          unlinkSync(destDep);
        }
      } catch {}
    }

    // 3. Remove Git worktree safely
    try {
      await this.runner({
        executable: 'git',
        args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'worktree', 'remove', '--force', targetDir],
        cwd: this.repositoryRoot
      });
      await this.runner({
        executable: 'git',
        args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'worktree', 'prune'],
        cwd: this.repositoryRoot
      });
    } catch {}

    // 4. Clean residual files if worktree removal left unmanaged files
    if (existsSync(targetDir)) {
      try {
        rmSync(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {}
    }

    this.activeWorkspaces.delete(metadata.workspaceId);

    if (this.memoryKernel) {
      try {
        this.memoryKernel.appendEvent({
          milestone: metadata.milestone,
          runId: metadata.runId,
          operationId: metadata.operationId,
          role: metadata.role,
          eventType: EventTypes.WORKSPACE_CLEANED,
          workspaceId: metadata.workspaceId,
          workingDirectory: targetDir,
          reason
        });
      } catch {}
    }

    return { cleaned: !existsSync(targetDir), workspaceId: metadata.workspaceId };
  }

  async cleanupWorkspaces({
    retentionPolicy = 'SAFE',
    maxRetainedRejected = 5,
    preserveAccepted = true
  } = {}) {
    const owned = this.listOwnedWorkspaces();
    const results = [];

    for (const w of owned) {
      // Never delete accepted evidence workspaces if preserveAccepted
      if (preserveAccepted && w.state === WorkspaceState.ACCEPTED) {
        continue;
      }
      // Never delete quarantined workspaces automatically
      if (w.state === WorkspaceState.QUARANTINED) {
        continue;
      }

      // Eligible: REJECTED, CLEANED, or explicitly safe
      if (w.state === WorkspaceState.REJECTED || w.state === WorkspaceState.CLEANED) {
        const res = await this.destroyWorkspace(w.workingDirectory, { force: true, reason: 'retention_cleanup' });
        results.push(res);
      }
    }

    return results;
  }

  registerChildProcess(workspaceId, childPid) {
    if (!this.trackedProcesses.has(workspaceId)) {
      this.trackedProcesses.set(workspaceId, new Set());
    }
    this.trackedProcesses.get(workspaceId).add(childPid);
  }

  terminateWorkspaceProcesses(workspaceId) {
    const pids = this.trackedProcesses.get(workspaceId);
    if (!pids || pids.size === 0) return;

    for (const pid of pids) {
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
          });
        } catch {}
      } else {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
    this.trackedProcesses.delete(workspaceId);
  }
}
