import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { HEX_40, canonicalJson, canonicalPhysicalKey, canonicalPhysicalPath, sha256 } from './canonical.js';
import { PILOT_ERROR_CODES, fail } from './errors.js';

function git(root, args, encoding = 'utf8') {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000
    });
  } catch {
    fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Repository Git command failed.');
  }
}

export function proveRepositoryAuthority(repository) {
  let root;
  let physicalKey;
  try {
    root = canonicalPhysicalPath(repository.root);
    physicalKey = canonicalPhysicalKey(repository.root);
    if (!statSync(root).isDirectory()) throw new Error('not-directory');
  } catch {
    fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Repository root is unavailable.');
  }

  const prefix = git(root, ['rev-parse', '--show-prefix']).trim();
  if (prefix !== '') fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Repository root must be the exact Git top level.');

  const topLevel = git(root, ['rev-parse', '--show-toplevel']).trim();
  const canonicalTopLevelKey = canonicalPhysicalKey(topLevel);
  if (canonicalTopLevelKey !== physicalKey) {
    fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Repository root does not match canonical Git top level.');
  }

  const gitDir = git(root, ['rev-parse', '--git-dir']).trim();
  const canonicalGitDirKey = canonicalPhysicalKey(resolve(root, gitDir));

  const gitCommonDir = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const canonicalGitCommonDirKey = canonicalPhysicalKey(gitCommonDir);

  const commitHash = git(root, ['rev-parse', 'HEAD']).trim();
  if (!HEX_40.test(commitHash)) fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Exact Git HEAD is required.');
  if (commitHash !== repository.expectedCommit) fail(PILOT_ERROR_CODES.HEAD_MISMATCH, 'Repository HEAD does not match expectedCommit.');

  const status = git(root, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (status !== '') fail(PILOT_ERROR_CODES.REPOSITORY_DIRTY, 'Dirty repository cannot produce pilot authority.');

  const treeHash = git(root, ['rev-parse', 'HEAD^{tree}']).trim();

  // Read git ls-files with stage/mode info to detect tracked symlinks (mode 120000)
  const lsFilesBuffer = git(root, ['ls-files', '-s', '-z'], 'buffer');
  const lsEntries = lsFilesBuffer.toString('utf8').split('\0').filter(Boolean);
  const tracked = [];
  const gitBlobShas = new Map();

  for (const entry of lsEntries) {
    // Format: "<mode> <sha> <stage>\t<path>"
    const tabIndex = entry.indexOf('\t');
    if (tabIndex < 0) continue;
    const meta = entry.slice(0, tabIndex).trim().split(/\s+/u);
    const mode = meta[0];
    const blobSha = meta[1];
    const filePath = entry.slice(tabIndex + 1).replace(/\\+/gu, '/');

    if (mode === '120000') {
      fail(PILOT_ERROR_CODES.AUTHORITATIVE_SYMLINK_FORBIDDEN, `Tracked symlink or reparse point is forbidden: ${filePath}`);
    }

    tracked.push(filePath);
    gitBlobShas.set(filePath, blobSha);
  }

  tracked.sort((a, b) => a.localeCompare(b, 'en'));
  const trackedSourceDigest = sha256(canonicalJson(tracked));

  return Object.freeze({
    root,
    physicalKey,
    canonicalGitDirKey,
    canonicalGitCommonDirKey,
    commitHash,
    treeHash,
    tracked,
    gitBlobShas,
    trackedSourceDigest
  });
}

export function validateRepositoriesNoOverlap(authoritiesInput) {
  const entries = authoritiesInput instanceof Map
    ? [...authoritiesInput.entries()]
    : Array.isArray(authoritiesInput)
      ? authoritiesInput.map((item, idx) => {
          const repoId = item.repoId || String(idx);
          const auth = item.physicalKey ? item : proveRepositoryAuthority(item);
          return [repoId, auth];
        })
      : [];

  const physicalKeys = new Map();
  const gitDirKeys = new Map();
  const gitCommonDirKeys = new Map();

  for (const [repoId, authority] of entries) {
    if (physicalKeys.has(authority.physicalKey)) {
      fail(PILOT_ERROR_CODES.DUPLICATE_REPOSITORY_ROOT,
        `Duplicate physical repository configured under multiple repoIds: ${repoId} and ${physicalKeys.get(authority.physicalKey)}`);
    }
    physicalKeys.set(authority.physicalKey, repoId);

    if (gitDirKeys.has(authority.canonicalGitDirKey)) {
      fail(PILOT_ERROR_CODES.DUPLICATE_REPOSITORY_ROOT,
        `Duplicate Git worktree or repository configured under multiple repoIds: ${repoId} and ${gitDirKeys.get(authority.canonicalGitDirKey)}`);
    }
    gitDirKeys.set(authority.canonicalGitDirKey, repoId);

    if (authority.canonicalGitCommonDirKey !== undefined &&
        gitCommonDirKeys.has(authority.canonicalGitCommonDirKey)) {
      fail(PILOT_ERROR_CODES.DUPLICATE_GIT_COMMON_DIR,
        `Linked worktree shares the same underlying Git repository as another configured repoId: ${repoId} and ${gitCommonDirKeys.get(authority.canonicalGitCommonDirKey)}`);
    }
    if (authority.canonicalGitCommonDirKey !== undefined) {
      gitCommonDirKeys.set(authority.canonicalGitCommonDirKey, repoId);
    }
  }

  // Check nested repositories
  const normalizedRoots = entries.map(([repoId, auth]) => ({
    repoId,
    key: auth.physicalKey.replace(/\\+/gu, '/').replace(/\/+$/u, '')
  }));

  for (let i = 0; i < normalizedRoots.length; i++) {
    for (let j = 0; j < normalizedRoots.length; j++) {
      if (i === j) continue;
      const rootA = normalizedRoots[i];
      const rootB = normalizedRoots[j];
      if (rootB.key.startsWith(`${rootA.key}/`)) {
        fail(PILOT_ERROR_CODES.NESTED_REPOSITORY,
          `Nested repository authority overlap: ${rootB.repoId} is inside ${rootA.repoId}`);
      }
    }
  }
}

export function assertRepositoryUnchanged(repository, before) {
  const after = proveRepositoryAuthority(repository);
  if (after.commitHash !== before.commitHash || after.treeHash !== before.treeHash ||
      after.trackedSourceDigest !== before.trackedSourceDigest ||
      after.physicalKey !== before.physicalKey) {
    fail(PILOT_ERROR_CODES.HEAD_DRIFT, 'Repository identity drifted during analysis.');
  }
  return after;
}

export function assertAllRepositoriesUnchanged(repositories, beforeMap) {
  for (const repository of repositories) {
    const before = beforeMap.get(repository.repoId);
    if (!before) fail(PILOT_ERROR_CODES.HEAD_DRIFT, `Missing baseline authority for repository ${repository.repoId}`);
    assertRepositoryUnchanged(repository, before);
  }
}
