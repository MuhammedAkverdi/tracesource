// BANK HOTFIX 010: reuse of an unchanged previous pilot analysis.
//
// Authority is never a timestamp. A cache entry is addressed by the exact key
//   sha256({ workspaceKey, configSha256, analysisIdentitySha256, snapshotSha256 })
// where snapshotSha256 is the LOCAL_WORKTREE_SNAPSHOT this run has just computed
// from current bytes (every eligible file's SHA-256, HEAD, tree, branch, git status
// and index). LastWriteTime + size is recorded only as an operator hint and can
// neither authorize nor refuse reuse.
//
// Cache lives outside customer repositories (default %LOCALAPPDATA%\TRACE\cache).
// It stores codes, hashes, counts and the already-portable pilot evidence only.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';
import { assertTraceOutputOutsideRepositories } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';

export const ANALYSIS_CACHE_SCHEMA = 'trace.pilot.analysis-cache/1';
export const CACHE_DIAGNOSTICS_FILE = 'pilot-analysis-cache-diagnostics.json';
// Schemas the cached evidence was produced under. A change here is SCHEMA_CHANGED.
export const EVIDENCE_SCHEMAS = Object.freeze({
  evidence: 'trace.real-bank-pilot/1',
  snapshot: 'trace.pilot.local-worktree-snapshot/1',
  analysis: 'trace.pilot.local-worktree-analysis/1',
  bridge: 'trace.pilot.cross-repo-openapi/1',
  interactionSlice: 'trace.pilot.interaction-slice/1'
});
export const SKIPPED_PHASES = Object.freeze(['CSHARP_ANALYSIS', 'CSHARP_VERIFICATION', 'CSHARP_HTTP_EVIDENCE', 'FRONTEND_EVIDENCE', 'EVIDENCE_GRAPH']);
export const CACHE_REASON_CODES = Object.freeze([
  'CACHE_DISABLED', 'CACHE_UNAVAILABLE', 'NO_PREVIOUS_ANALYSIS', 'SCHEMA_CHANGED', 'TRACE_VERSION_CHANGED',
  'ANALYZER_VERSION_CHANGED', 'CONFIG_CHANGED', 'HEAD_CHANGED', 'SOURCE_CHANGED', 'SOURCE_SET_CHANGED',
  'WORKTREE_CHANGED', 'SNAPSHOT_CHANGED', 'CACHE_TAMPERED', 'CACHE_EVIDENCE_CORRUPTED'
]);

const TRACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Every directory whose code participates in producing pilot evidence.
const IMPLEMENTATION_DIRECTORIES = Object.freeze([
  'packages/multi-repo-workspace', 'packages/language-adapter-sdk', 'packages/csharp-dotnet-adapter',
  'packages/javascript-typescript-adapter', 'packages/frontend-instrumenter', 'packages/cross-language-contracts',
  'packages/evidence-model', 'pilot/runtime'
]);
// Same exclusion the package builder applies, so the digest covers shipped code only.
const NON_IMPLEMENTATION = /(?:^|\/)(?:__tests__|test|tests|test-results|fixtures?|dist|node_modules)(?:\/|$)/u;
const HEX_64 = /^[a-f0-9]{64}$/u;

function filesUnder(directory) {
  const result = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const rel = relative(TRACE_ROOT, full).split(sep).join('/');
      if (NON_IMPLEMENTATION.test(rel)) continue;
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) result.push(rel);
    }
  };
  if (existsSync(directory)) visit(directory);
  return result.sort((a, b) => a.localeCompare(b, 'en'));
}

let implementationCache = null;
// Digest of the exact TRACE code that produces evidence (not a version label).
export function traceImplementationSha256() {
  if (implementationCache) return implementationCache;
  const files = IMPLEMENTATION_DIRECTORIES.flatMap(directory => filesUnder(join(TRACE_ROOT, directory)));
  // Line endings are normalized so a CRLF checkout and the LF package agree.
  const entries = files.map(file => {
    const bytes = readFileSync(join(TRACE_ROOT, ...file.split('/')));
    const text = /\.(?:[cm]?js|json|cs|ts)$/iu.test(file) ? Buffer.from(bytes.toString('utf8').replace(/\r\n?/gu, '\n'), 'utf8') : bytes;
    return { file, sha256: sha256(text) };
  });
  implementationCache = { fileCount: entries.length, sha256: sha256(canonicalJson(entries)) };
  return implementationCache;
}

function fileSha256OrNull(path) {
  try { return sha256(readFileSync(path)); } catch { return null; }
}

// Roslyn toolchain bytes the C# analysis ran with; a different compiler is a
// different analyzer even when TRACE code is unchanged.
export function roslynToolchainIdentity(toolchain) {
  if (!toolchain) return null;
  const razorDirectory = join(dirname(toolchain.newtonsoftJson), 'Sdks', 'Microsoft.NET.Sdk.Razor', 'source-generators');
  return {
    backend: toolchain.backend,
    sdkVersion: toolchain.sdkVersion,
    targetFramework: toolchain.targetFramework,
    referencePackVersion: toolchain.referencePackVersion,
    aspNetCoreReferencePackVersion: toolchain.aspNetCoreReferencePackVersion ?? null,
    codeAnalysis: fileSha256OrNull(toolchain.codeAnalysis),
    codeAnalysisCsharp: fileSha256OrNull(toolchain.codeAnalysisCsharp),
    newtonsoftJson: fileSha256OrNull(toolchain.newtonsoftJson),
    razorCompiler: fileSha256OrNull(join(razorDirectory, 'Microsoft.CodeAnalysis.Razor.Compiler.dll')),
    razorUtilities: fileSha256OrNull(join(razorDirectory, 'Microsoft.AspNetCore.Razor.Utilities.Shared.dll')),
    razorObjectPool: fileSha256OrNull(join(razorDirectory, 'Microsoft.Extensions.ObjectPool.dll')),
    razorImmutable: fileSha256OrNull(join(razorDirectory, 'System.Collections.Immutable.dll'))
  };
}

export function computeAnalysisIdentity({ adapters = [], verifiers = [], typescriptVersion = null, roslyn = null } = {}) {
  const implementation = traceImplementationSha256();
  const identity = {
    cacheSchema: ANALYSIS_CACHE_SCHEMA,
    implementationSha256: implementation.sha256,
    implementationFiles: implementation.fileCount,
    analyzers: {
      adapters: adapters.map(item => ({ id: item.descriptor?.adapterId || null, version: item.descriptor?.adapterVersion || null }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id), 'en')),
      verifiers: verifiers.map(item => ({ id: item.descriptor?.verifierId || null, version: item.descriptor?.verifierVersion || null }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id), 'en')),
      typescript: typescriptVersion,
      node: process.version,
      roslyn
    },
    schemas: { ...EVIDENCE_SCHEMAS }
  };
  return { identity, analysisIdentitySha256: sha256(canonicalJson(identity)) };
}

export function resolveAnalysisCacheRoot(env = process.env) {
  if (env.TRACE_ANALYSIS_CACHE === 'off') return { root: null, reason: 'CACHE_DISABLED' };
  if (env.TRACE_ANALYSIS_CACHE_DIR) return { root: resolve(env.TRACE_ANALYSIS_CACHE_DIR), reason: null };
  if (!env.LOCALAPPDATA) return { root: null, reason: 'CACHE_UNAVAILABLE' };
  return { root: join(env.LOCALAPPDATA, 'TRACE', 'cache', 'analysis'), reason: null };
}

// Operator hint only (never authority): size + LastWriteTime per eligible file.
export function sourceMetadata(config, snapshot) {
  const roots = new Map(config.repositories.map(repository => [repository.repoId, repository.root]));
  const files = [];
  for (const repository of snapshot.repositories) {
    const root = roots.get(repository.repositoryId);
    for (const file of repository.files) {
      let size = null; let mtimeMs = null;
      // LastWriteTime as Windows shows it (seconds); a hint, so precision is irrelevant to authority.
      try { const stat = statSync(join(root, ...file.relativePath.split('/'))); size = stat.size; mtimeMs = Math.floor(stat.mtimeMs / 1000) * 1000; } catch { /* reported as changed */ }
      files.push([repository.repositoryId, file.relativePath, size, mtimeMs]);
    }
  }
  return files;
}

function compareMetadata(previous, current) {
  if (!Array.isArray(previous)) return { state: 'UNKNOWN', changed: null, added: null, removed: null };
  const key = item => `${item[0]}\0${item[1]}`;
  const before = new Map(previous.map(item => [key(item), item]));
  const after = new Map(current.map(item => [key(item), item]));
  let changed = 0; let added = 0; let removed = 0;
  for (const [name, item] of after) {
    const old = before.get(name);
    if (!old) added += 1;
    else if (old[2] !== item[2] || old[3] !== item[3]) changed += 1;
  }
  for (const name of before.keys()) if (!after.has(name)) removed += 1;
  return { state: changed + added + removed === 0 ? 'UNCHANGED' : 'CHANGED', changed, added, removed };
}

function workspaceKeyOf(snapshot) {
  return sha256(canonicalJson(snapshot.repositories.map(item => item.repositoryRootIdentity).sort()));
}

function entryKeyOf({ workspaceKey, configSha256, analysisIdentitySha256, snapshotSha256 }) {
  return sha256(canonicalJson({ workspaceKey, configSha256, analysisIdentitySha256, snapshotSha256 }));
}

// Streams large evidence (~255 MB on the real bank) instead of buffering it.
function hashFile(path) {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    let size = 0;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      size += read;
    }
    return { sha256: hash.digest('hex'), bytes: size };
  } finally { closeSync(fd); }
}

function manifestPayload(manifest) {
  const { manifestSha256, ...payload } = manifest || {};
  return { manifestSha256, payload };
}

function readManifest(entryDir) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(entryDir, 'cache-manifest.json'), 'utf8')); } catch { return { manifest: null, valid: false }; }
  const { manifestSha256, payload } = manifestPayload(manifest);
  const valid = payload.schemaVersion === ANALYSIS_CACHE_SCHEMA && typeof manifestSha256 === 'string' &&
    manifestSha256 === sha256(canonicalJson(payload));
  return { manifest, valid };
}

function readCachedSnapshot(entryDir, manifest) {
  try {
    const path = join(entryDir, 'local-worktree-snapshot.json');
    if (fileSha256OrNull(path) !== manifest.snapshotFileSha256) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch { return null; }
}

function readCachedMetadata(entryDir, manifest) {
  try {
    const path = join(entryDir, 'source-metadata.json');
    if (fileSha256OrNull(path) !== manifest.metadataSha256) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch { return null; }
}

// Why a previous (different-key) analysis of the same repositories cannot be reused.
function missReason(previous, current) {
  const { manifest, snapshot } = previous;
  const was = manifest.analysisIdentity || {};
  const now = current.identity;
  if (was.cacheSchema !== now.cacheSchema || canonicalJson(was.schemas) !== canonicalJson(now.schemas)) return 'SCHEMA_CHANGED';
  if (was.implementationSha256 !== now.implementationSha256) return 'TRACE_VERSION_CHANGED';
  if (canonicalJson(was.analyzers) !== canonicalJson(now.analyzers)) return 'ANALYZER_VERSION_CHANGED';
  // expectedCommit follows HEAD; a HEAD move is reported as HEAD_CHANGED below.
  if ((manifest.configShapeSha256 || manifest.configSha256) !== current.configShapeSha256) return 'CONFIG_CHANGED';
  if (!snapshot) return 'CACHE_TAMPERED';
  const before = new Map(snapshot.repositories.map(item => [item.repositoryId, item]));
  let sourceChanged = false; let setChanged = false; let worktreeChanged = false;
  for (const repository of current.snapshot.repositories) {
    const old = before.get(repository.repositoryId);
    if (!old || old.headCommit !== repository.headCommit || old.headTree !== repository.headTree ||
        old.branch !== repository.branch || old.detached !== repository.detached) return 'HEAD_CHANGED';
    const oldFiles = new Map(old.files.map(file => [file.relativePath, file]));
    const newFiles = new Map(repository.files.map(file => [file.relativePath, file]));
    for (const [path, file] of newFiles) {
      const oldFile = oldFiles.get(path);
      if (!oldFile) setChanged = true;
      else if (oldFile.contentSha256 !== file.contentSha256 || oldFile.size !== file.size) sourceChanged = true;
      else if (oldFile.gitStatus !== file.gitStatus || oldFile.headBlobSha !== file.headBlobSha) worktreeChanged = true;
    }
    for (const path of oldFiles.keys()) if (!newFiles.has(path)) setChanged = true;
    if (old.statusSha256 !== repository.statusSha256 || old.indexSha256 !== repository.indexSha256 || old.isClean !== repository.isClean) worktreeChanged = true;
  }
  if (sourceChanged) return 'SOURCE_CHANGED';
  if (setChanged) return 'SOURCE_SET_CHANGED';
  if (worktreeChanged) return 'WORKTREE_CHANGED';
  return 'SNAPSHOT_CHANGED';
}

function safeEntryPath(cacheRoot, ...parts) {
  const target = resolve(cacheRoot, ...parts);
  const prefix = resolve(cacheRoot) + sep;
  if (!target.startsWith(prefix)) throw new Error('Refusing cache path outside the TRACE analysis cache.');
  return target;
}

function removeEntry(cacheRoot, ...parts) {
  try { rmSync(safeEntryPath(cacheRoot, ...parts), { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ }
}

export function sourceCounts(snapshot) {
  const files = snapshot.repositories.flatMap(repository => repository.files);
  const count = pattern => files.filter(file => pattern.test(file.relativePath)).length;
  return { repositories: snapshot.repositories.length, eligibleFiles: files.length, csharpFiles: count(/\.cs$/iu),
    csharpProjects: count(/\.csproj$/iu), frontendFiles: count(/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/iu),
    trackedModified: files.filter(file => ['TRACKED_MODIFIED', 'TRACKED_STAGED'].includes(file.gitStatus)).length,
    untracked: files.filter(file => file.gitStatus === 'UNTRACKED').length };
}

/**
 * Opens the cache for one run. The current snapshot must already have been created
 * (and asserted) from current bytes by createLocalWorktreeSnapshot.
 */
export function openAnalysisCache({ config, snapshot, identity, analysisIdentitySha256, env = process.env, repoRoots, startedAt = process.hrtime.bigint() }) {
  // Validation time includes the snapshot re-hash that authorizes reuse.
  const started = startedAt;
  const location = resolveAnalysisCacheRoot(env);
  const configSha256 = sha256(canonicalJson(config));
  const configShapeSha256 = sha256(canonicalJson({ ...config, repositories: config.repositories.map(item => ({ ...item, expectedCommit: null })) }));
  const workspaceKey = workspaceKeyOf(snapshot);
  const entryKey = entryKeyOf({ workspaceKey, configSha256, analysisIdentitySha256, snapshotSha256: snapshot.snapshotSha256 });
  const metadata = sourceMetadata(config, snapshot);
  const elapsedMs = () => Number((process.hrtime.bigint() - started) / 1000000n);
  let cacheRoot = location.root;
  let unavailable = location.reason;
  if (cacheRoot) {
    try {
      mkdirSync(cacheRoot, { recursive: true });
      cacheRoot = realpathSync.native(cacheRoot);
      // Cache must stay outside customer repository and Git metadata authority.
      assertTraceOutputOutsideRepositories(repoRoots, join(cacheRoot, 'probe'));
    } catch { cacheRoot = null; unavailable = unavailable || 'CACHE_UNAVAILABLE'; }
  }

  const base = { cacheSchema: ANALYSIS_CACHE_SCHEMA, workspaceKey, entryKey, configSha256, analysisIdentitySha256,
    analysisIdentity: identity, currentSnapshotSha256: snapshot.snapshotSha256, sourceCounts: sourceCounts(snapshot) };

  function previousEntry() {
    if (!cacheRoot) return null;
    const workspaceDir = join(cacheRoot, workspaceKey);
    let names = [];
    try { names = readdirSync(workspaceDir).filter(name => HEX_64.test(name)); } catch { return null; }
    const entries = names.map(name => {
      const dir = join(workspaceDir, name);
      const { manifest, valid } = readManifest(dir);
      return { name, dir, manifest, valid };
    });
    if (entries.length === 0) return null;
    entries.sort((a, b) => String(b.manifest?.createdAt || '').localeCompare(String(a.manifest?.createdAt || ''), 'en'));
    return entries[0];
  }

  return {
    entryKey,
    metadata,
    /** Exact-key lookup. On a hit the verified evidence copy is at outputPath. */
    lookup(outputPath) {
      if (!cacheRoot) return { hit: false, reasonCode: unavailable || 'CACHE_UNAVAILABLE', validationMs: elapsedMs(), ...base, metadataHint: { state: 'UNKNOWN' } };
      const entryDir = safeEntryPath(cacheRoot, workspaceKey, entryKey);
      const previous = previousEntry();
      const previousSnapshot = previous?.valid ? readCachedSnapshot(previous.dir, previous.manifest) : null;
      const metadataHint = compareMetadata(previous?.valid ? readCachedMetadata(previous.dir, previous.manifest) : null, metadata);
      const miss = (reasonCode, extra = {}) => ({ hit: false, reasonCode, validationMs: elapsedMs(), ...base, metadataHint,
        previousSnapshotSha256: previous?.valid ? previous.manifest.snapshotSha256 : null, ...extra });
      if (!existsSync(entryDir)) {
        if (!previous) return miss('NO_PREVIOUS_ANALYSIS');
        if (!previous.valid) { removeEntry(cacheRoot, workspaceKey, previous.name); return miss('CACHE_TAMPERED'); }
        return miss(missReason({ manifest: previous.manifest, snapshot: previousSnapshot }, { identity, configShapeSha256, snapshot }));
      }
      const { manifest, valid } = readManifest(entryDir);
      const expected = manifest && valid && manifest.entryKey === entryKey && manifest.workspaceKey === workspaceKey &&
        manifest.configSha256 === configSha256 && manifest.analysisIdentitySha256 === analysisIdentitySha256 &&
        manifest.snapshotSha256 === snapshot.snapshotSha256 && sha256(canonicalJson(manifest.analysisIdentity)) === analysisIdentitySha256 &&
        HEX_64.test(manifest.evidence?.sha256 || '') && Number.isInteger(manifest.evidence?.bytes);
      if (!expected) { removeEntry(cacheRoot, workspaceKey, entryKey); return miss('CACHE_TAMPERED'); }
      const cachedSnapshot = readCachedSnapshot(entryDir, manifest);
      // The previous snapshot must be byte-for-byte the canonical snapshot of now.
      if (!cachedSnapshot || cachedSnapshot.snapshotSha256 !== snapshot.snapshotSha256 || canonicalJson(cachedSnapshot) !== canonicalJson(snapshot)) {
        removeEntry(cacheRoot, workspaceKey, entryKey); return miss('CACHE_TAMPERED');
      }
      // Copy first, then hash the copy: the bytes the server will read are the bytes verified.
      try { copyFileSync(join(entryDir, 'pilot-evidence.json'), outputPath, constants.COPYFILE_EXCL); }
      catch { removeEntry(cacheRoot, workspaceKey, entryKey); return miss('CACHE_EVIDENCE_CORRUPTED'); }
      const copied = hashFile(outputPath);
      if (copied.sha256 !== manifest.evidence.sha256 || copied.bytes !== manifest.evidence.bytes) {
        rmSync(outputPath, { force: true });
        removeEntry(cacheRoot, workspaceKey, entryKey);
        return miss('CACHE_EVIDENCE_CORRUPTED');
      }
      return { hit: true, reasonCode: 'EXACT_SNAPSHOT_AND_IDENTITY_MATCH', validationMs: elapsedMs(), ...base, metadataHint,
        previousSnapshotSha256: manifest.snapshotSha256, evidenceSha256: copied.sha256, evidenceBytes: copied.bytes,
        previousAnalysisMs: Number.isInteger(manifest.analysisElapsedMs) ? manifest.analysisElapsedMs : null,
        summary: manifest.summary || null, frontendCoverage: manifest.frontendCoverage || null, createdAt: manifest.createdAt || null };
    },
    /** Stores a successful full analysis. Failure to store never fails the pilot. */
    store({ evidencePath, snapshotPath, analysisElapsedMs, summary = null, frontendCoverage = null }) {
      if (!cacheRoot) return { stored: false, reasonCode: unavailable || 'CACHE_UNAVAILABLE' };
      const workspaceDir = safeEntryPath(cacheRoot, workspaceKey);
      const temporary = safeEntryPath(cacheRoot, workspaceKey, `.tmp-${randomBytes(8).toString('hex')}`);
      try {
        mkdirSync(temporary, { recursive: true });
        copyFileSync(evidencePath, join(temporary, 'pilot-evidence.json'), constants.COPYFILE_EXCL);
        const original = hashFile(evidencePath);
        const copy = hashFile(join(temporary, 'pilot-evidence.json'));
        if (original.sha256 !== copy.sha256 || original.bytes !== copy.bytes) throw new Error('evidence copy mismatch');
        const snapshotBytes = readFileSync(snapshotPath);
        if (JSON.parse(snapshotBytes.toString('utf8')).snapshotSha256 !== snapshot.snapshotSha256) throw new Error('snapshot mismatch');
        writeFileSync(join(temporary, 'local-worktree-snapshot.json'), snapshotBytes, { flag: 'wx' });
        const metadataBytes = Buffer.from(`${JSON.stringify(metadata)}\n`, 'utf8');
        writeFileSync(join(temporary, 'source-metadata.json'), metadataBytes, { flag: 'wx' });
        const payload = { schemaVersion: ANALYSIS_CACHE_SCHEMA, workspaceKey, entryKey, configSha256, configShapeSha256, analysisIdentitySha256,
          analysisIdentity: identity, snapshotSha256: snapshot.snapshotSha256, snapshotFileSha256: sha256(snapshotBytes),
          metadataSha256: sha256(metadataBytes), evidence: { sha256: original.sha256, bytes: original.bytes },
          analysisElapsedMs: Number.isInteger(analysisElapsedMs) ? analysisElapsedMs : null, summary, frontendCoverage,
          sourceCounts: sourceCounts(snapshot), createdAt: new Date().toISOString() };
        const manifest = { ...payload, manifestSha256: sha256(canonicalJson(payload)) };
        writeFileSync(join(temporary, 'cache-manifest.json'), `${canonicalJson(manifest)}\n`, { flag: 'wx' });
        const target = safeEntryPath(cacheRoot, workspaceKey, entryKey);
        if (existsSync(target)) removeEntry(cacheRoot, workspaceKey, entryKey);
        renameSync(temporary, target);
        // One reusable analysis per repository set: evidence can be ~255 MB.
        for (const name of readdirSync(workspaceDir)) if (name !== entryKey) removeEntry(cacheRoot, workspaceKey, name);
        return { stored: true, entryKey };
      } catch {
        removeEntry(cacheRoot, workspaceKey, relative(workspaceDir, temporary));
        return { stored: false, reasonCode: 'CACHE_STORE_FAILED' };
      }
    }
  };
}

// Privacy-safe record: codes, hashes, counts and timings only.
export function cacheDiagnostics(result, extra = {}) {
  return {
    schemaVersion: 'trace.pilot.analysis-cache-diagnostics/1',
    cacheHit: result.hit === true,
    reasonCode: result.reasonCode,
    validationMs: result.validationMs ?? null,
    previousSnapshotSha256: result.previousSnapshotSha256 ?? null,
    currentSnapshotSha256: result.currentSnapshotSha256 ?? null,
    metadataHint: result.metadataHint ?? null,
    metadataIsAuthority: false,
    finalAuthority: 'LOCAL_WORKTREE_SNAPSHOT_SHA256+CONFIG+TRACE_ANALYSIS_IDENTITY',
    sourceCounts: result.sourceCounts ?? null,
    skippedPhases: result.hit ? [...SKIPPED_PHASES] : [],
    previousAnalysisMs: result.previousAnalysisMs ?? null,
    evidenceSha256: result.evidenceSha256 ?? null,
    analysisIdentitySha256: result.analysisIdentitySha256 ?? null,
    analysisIdentity: result.analysisIdentity ?? null,
    ...extra
  };
}
