import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute, dirname, basename } from 'node:path';
import { canonicalJson, canonicalPhysicalKey, deepFreeze, sha256, safeRelativePath } from './canonical.js';
import { fail } from './errors.js';
import { validateLocalWorkspaceConfig } from './local-worktree-config.js';
import { snapshotPackageInputs } from './snapshot-package-inputs.js';

function packageIdentity(root, files) {
  const projects = new Map(files.filter(file => /\.csproj$/iu.test(file.relativePath))
    .map(file => [file.relativePath, readFileSync(resolveLocalSource(root, file.relativePath))]));
  return snapshotPackageInputs(root, projects);
}

const EXCLUDED = new Set(['.git', 'node_modules', 'bin', 'obj', 'dist', 'build', 'coverage', '.trace', '.trace-autopilot', '.tmp', 'tmp', 'temp', '.cache', 'test-results']);
// BANK HOTFIX 010: server-rendered UI (Razor views, static HTML) is UI source, so it
// is snapshot authority too (and source drift in a view now stops the trace).
// V12.7-A3: markup of other view engines (WebForms, VB Razor, Razor components) is
// snapshot authority too, so the template origin index can see that it exists.
const SOURCE = /\.(?:cs|[cm]?js|jsx|[cm]?ts|tsx|csproj|props|targets|json|ya?ml|cshtml|html?|aspx|ascx|master|vbhtml|razor|dll)$/iu;

// Measurement only: number of full working-tree traversals (Git discovery plus
// re-hashing every eligible file) performed by this process.
let fullTraversals = 0;
export function getLocalSnapshotTraversalCount() {
  return fullTraversals;
}

function snapshotFiles(root, contracts) {
  fullTraversals += 1;
  const configured = contracts.map(item => item.file);
  for (const file of configured) {
    resolveLocalSource(root, file);
    if (file.split('/').some(part => EXCLUDED.has(part.toLowerCase())) ||
        localGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], 'utf8', file + '\0') !== '') {
      fail('PILOT_CONTRACT_MISMATCH', 'Ignored/generated contract is outside eligible source authority.');
    }
  }
  return [...new Set([...discoverLocalFiles(root), ...configured])].sort((a, b) => a.localeCompare(b, 'en'));
}

export function localGit(root, args, encoding = 'utf8', input) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding, input, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  } catch (error) {
    if (args[0] === 'check-ignore' && error.status === 1) return encoding === 'buffer' ? Buffer.alloc(0) : '';
    if (error.status === 1 && ((args[0] === 'rev-parse' && args.includes('--quiet')) || (args[0] === 'symbolic-ref' && args.includes('--quiet')))) return '';
    fail('PILOT_REPOSITORY_INVALID', 'Local read-only Git inspection failed.');
  }
}

function contained(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'));
}

export function assertTraceOutputOutsideRepositories(repoPaths, outputPath) {
  let ancestor = resolve(outputPath);
  const suffix = [];
  while (!existsSync(ancestor)) {
    suffix.unshift(basename(ancestor));
    const parent = dirname(ancestor);
    if (parent === ancestor) fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'TRACE workspace is unavailable.');
    ancestor = parent;
  }
  const physicalOutput = resolve(realpathSync.native(ancestor), ...suffix);
  for (const selected of repoPaths) {
    if (!existsSync(selected)) continue;
    const root = realpathSync.native(selected);
    const boundaries = [root];
    try {
      boundaries.push(realpathSync.native(resolve(root, localGit(root, ['rev-parse', '--git-common-dir']).trim())));
    } catch { /* Invalid repo is reported by discovery; its selected root remains protected. */ }
    if (boundaries.some(boundary => contained(boundary, physicalOutput))) fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'TRACE output must live outside customer repository authority.');
  }
  return true;
}

export function resolveLocalSource(root, file) {
  root = realpathSync.native(root);
  let clean;
  try { clean = safeRelativePath(file); } catch { fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'Source path escapes local authority.'); }
  const absolute = resolve(root, ...clean.split('/'));
  if (!contained(root, absolute)) fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'Source path escapes local authority.');
  let physical;
  try { physical = realpathSync.native(absolute); }
  catch { fail('SOURCE_MISSING_AFTER_SNAPSHOT', 'Snapshot source is unavailable.'); }
  if (!contained(root, physical) || physical.startsWith('\\\\')) {
    fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'Physical source escapes local authority.');
  }
  if (!lstatSync(physical).isFile()) fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'Only regular local source files are supported.');
  return physical;
}

export function discoverLocalFiles(root) {
  const files = [...new Set(localGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .split('\0').filter(Boolean))].filter(file => SOURCE.test(file) && !file.split('/').some(part => EXCLUDED.has(part.toLowerCase())) && existsSync(resolve(root, file)));
  const ignored = files.length ? new Set(localGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], 'utf8', files.join('\0') + '\0')
    .split('\0').filter(Boolean)) : new Set();
  return files.filter(file => !ignored.has(file)).sort((a, b) => a.localeCompare(b, 'en'));
}

function inspection(repository) {
  const root = realpathSync.native(repository.root);
  const top = localGit(root, ['rev-parse', '--show-toplevel']).trim();
  if (canonicalPhysicalKey(top) !== canonicalPhysicalKey(root)) fail('PILOT_REPOSITORY_INVALID', 'Exact local Git root is required.');
  const headCommit = localGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).trim() || null;
  if (headCommit !== repository.expectedCommit) fail('PILOT_HEAD_MISMATCH', 'Local HEAD baseline changed.');
  const headTree = headCommit ? localGit(root, ['rev-parse', 'HEAD^{tree}']).trim() : null;
  const branch = localGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).trim() || null;
  const status = localGit(root, ['status', '--porcelain=v1', '--untracked-files=all', '-z']);
  const index = localGit(root, ['ls-files', '--stage', '-z']);
  const headEntries = headCommit ? localGit(root, ['ls-tree', '-r', '-z', 'HEAD']).split('\0').filter(Boolean) : [];
  const headBlobs = new Map(headEntries.map(entry => { const tab = entry.indexOf('\t'); return [entry.slice(tab + 1), entry.slice(0, tab).split(' ')[2]]; }));
  const indexEntries = index.split('\0').filter(Boolean);
  const tracked = new Set(indexEntries.map(entry => entry.slice(entry.indexOf('\t') + 1)));
  const statuses = new Map();
  const entries = status.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]; if (!entry) continue;
    const xy = entry.slice(0, 2); statuses.set(entry.slice(3), xy);
    if (/[RC]/u.test(xy)) i++;
  }
  const gitDir = realpathSync.native(resolve(root, localGit(root, ['rev-parse', '--git-dir']).trim()));
  const commonDir = realpathSync.native(resolve(root, localGit(root, ['rev-parse', '--git-common-dir']).trim()));
  return { root, headCommit, headTree, branch, status, index, tracked, statuses, headBlobs, gitDir, commonDir };
}

function statusOf(state, file) {
  if (!state.tracked.has(file)) return 'UNTRACKED';
  const xy = state.statuses.get(file);
  if (!xy) return 'TRACKED_CLEAN';
  return xy[0] !== ' ' && xy[0] !== '?' ? 'TRACKED_STAGED' : 'TRACKED_MODIFIED';
}

export function createLocalWorktreeSnapshot(config, manifestPath) {
  config = validateLocalWorkspaceConfig(config);
  const states = config.repositories.map(inspection);
  // Resolve the output parent before writing; junction aliases cannot hide an in-repo output.
  const output = resolve(realpathSync.native(dirname(resolve(manifestPath))), resolve(manifestPath).split(/[\\/]/u).pop());
  for (const state of states) {
    if ([state.root, state.gitDir, state.commonDir].some(root => contained(root, output))) {
      fail('SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'TRACE workspace must be outside customer repository and Git metadata.');
    }
  }
  for (let i = 0; i < states.length; i++) for (let j = i + 1; j < states.length; j++) {
    if (contained(states[i].root, states[j].root) || contained(states[j].root, states[i].root) ||
        canonicalPhysicalKey(states[i].commonDir) === canonicalPhysicalKey(states[j].commonDir)) {
      fail('PILOT_DUPLICATE_REPOSITORY_ROOT', 'Overlapping local repository authority.');
    }
  }
  const repositories = states.map((state, i) => {
    const eligible = snapshotFiles(state.root, (config.contracts || []).filter(item => item.repoId === config.repositories[i].repoId));
    const files = eligible.map(relativePath => {
      const bytes = readFileSync(resolveLocalSource(state.root, relativePath));
      return { relativePath, gitStatus: statusOf(state, relativePath), contentSha256: sha256(bytes), size: bytes.length,
        headBlobSha: state.headBlobs.get(relativePath) || null };
    });
    const packages = packageIdentity(state.root, files);
    return { repositoryId: config.repositories[i].repoId, repositoryRootIdentity: sha256(canonicalPhysicalKey(state.root)),
      headCommit: state.headCommit, headTree: state.headTree, branch: state.branch,
      detached: state.branch === null, isClean: state.status === '', statusSha256: sha256(state.status), indexSha256: sha256(state.index), files,
      packageClosureSha256: packages.closureSha256, packageTagHelperAuthority: packages.authority };
  });
  const payload = { schemaVersion: 'trace.pilot.local-worktree-snapshot/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', repositories };
  const manifest = deepFreeze({ ...payload, snapshotSha256: sha256(canonicalJson(payload)) });
  assertLocalWorktreeSnapshot(config, manifest);
  writeFileSync(output, canonicalJson(manifest) + '\n', { encoding: 'utf8', flag: 'wx' });
  return manifest;
}

export function assertLocalWorktreeSnapshot(config, manifest) {
  const { snapshotSha256, ...payload } = manifest || {};
  if (payload.schemaVersion !== 'trace.pilot.local-worktree-snapshot/1' || payload.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' ||
      snapshotSha256 !== sha256(canonicalJson(payload)) || payload.repositories?.length !== config.repositories.length) {
    fail('PILOT_FORGED_AUTHORITY', 'Local snapshot manifest is invalid.');
  }
  for (const repository of config.repositories) {
    const baseline = manifest.repositories.find(item => item.repositoryId === repository.repoId);
    const state = inspection(repository);
    if (!baseline || baseline.repositoryRootIdentity !== sha256(canonicalPhysicalKey(state.root)) || baseline.headCommit !== state.headCommit || baseline.headTree !== state.headTree ||
        baseline.branch !== state.branch || baseline.detached !== (state.branch === null)) {
      fail('PILOT_HEAD_DRIFT', 'Local repository baseline drifted.');
    }
    for (const file of baseline.files) {
      const bytes = readFileSync(resolveLocalSource(state.root, file.relativePath));
      if (bytes.length !== file.size || sha256(bytes) !== file.contentSha256) {
        fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Source bytes changed after initial pilot snapshot.');
      }
    }
    const packages = packageIdentity(state.root, baseline.files);
    if (baseline.packageClosureSha256 !== packages.closureSha256 ||
        canonicalJson(baseline.packageTagHelperAuthority ?? null) !== canonicalJson(packages.authority)) {
      fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Offline package closure changed after snapshot.');
    }
    if (baseline.statusSha256 !== sha256(state.status) || baseline.indexSha256 !== sha256(state.index) ||
        canonicalJson(baseline.files.map(file => file.relativePath)) !== canonicalJson(snapshotFiles(state.root, (config.contracts || []).filter(item => item.repoId === repository.repoId)))) {
      fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Local working tree or index changed after snapshot.');
    }
  }
  return true;
}

// Manifests are deep-frozen, so an identity-keyed index is exactly equivalent to
// scanning repository.files (relativePath is unique within one repository).
const fileIndexes = new WeakMap();
function fileIndex(repository) {
  let index = fileIndexes.get(repository);
  if (!index) {
    index = new Map();
    for (const item of repository.files) if (!index.has(item.relativePath)) index.set(item.relativePath, item);
    if (Object.isFrozen(repository) && Object.isFrozen(repository.files)) fileIndexes.set(repository, index);
  }
  return index;
}

export function snapshotSourceAnchor(manifest, repoId, anchor) {
  const repository = manifest.repositories.find(item => item.repositoryId === repoId);
  const file = repository ? fileIndex(repository).get(anchor.file) : undefined;
  if (!file || anchor.sourceSha256 !== file.contentSha256) fail('PILOT_FORGED_AUTHORITY', 'Source fact is not snapshot bound.');
  return { ...anchor, commitHash: null, authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: manifest.snapshotSha256,
    baselineCommitHash: repository.headCommit, gitStatus: file.gitStatus, headBlobSha: file.headBlobSha };
}
