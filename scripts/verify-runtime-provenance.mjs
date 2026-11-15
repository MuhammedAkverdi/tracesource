import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { verifyRuntimeProvenance } from '../packages/evidence-model/src/provenance.js';

const optionNames = ['--repository-root', '--manifest', '--java-index'];
const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;
const MAX_ENTRY_BYTES = 5 * 1024 * 1024;

function parseArguments(values) {
  if (values.length !== optionNames.length * 2) throw new Error('ERR_PROVENANCE_USAGE');
  const options = new Map();
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!optionNames.includes(name) || options.has(name) || !value || value.startsWith('--')) {
      throw new Error('ERR_PROVENANCE_USAGE');
    }
    options.set(name, value);
  }
  return options;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readLimited(path, maximumBytes, code) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    throw new Error(code);
  }
  if (!stat.isFile() || stat.size > maximumBytes) throw new Error(code);
  return readFileSync(path);
}

function decodeJson(bytes, code) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw new Error(code);
  }
}

function resolveContained(repositoryRoot, candidate, code) {
  let canonical;
  try {
    canonical = realpathSync(candidate);
  } catch {
    throw new Error(code);
  }
  const rel = relative(repositoryRoot, canonical);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(code);
  return canonical;
}

function resolveEntry(repositoryRoot, value) {
  if (
    typeof value !== 'string'
    || value.length === 0
    || isAbsolute(value)
    || value.startsWith('/')
    || value.startsWith('\\')
    || value.split(/[\\/]/u).includes('..')
  ) {
    throw new Error('ERR_PROVENANCE_ENTRY_PATH');
  }
  return resolveContained(repositoryRoot, resolve(repositoryRoot, value), 'ERR_PROVENANCE_ENTRY_PATH');
}

function readRuntimeIdentity(htmlBytes) {
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(htmlBytes);
  const matches = [...html.matchAll(/<script id="__trace-build-identity" type="application\/json">([^<]*)<\/script>/gu)];
  if (matches.length !== 1) throw new Error('MISSING_RUNTIME_BUILD_IDENTITY');
  try {
    return JSON.parse(matches[0][1]);
  } catch {
    throw new Error('MALFORMED_RUNTIME_BUILD_IDENTITY');
  }
}

function verifyRepository(repositoryRoot, commitHash) {
  try {
    const head = execFileSync('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim();
    if (head !== commitHash || status) throw new Error('identity mismatch');
  } catch {
    throw new Error('ERR_PROVENANCE_GIT_IDENTITY');
  }
}

try {
  const options = parseArguments(process.argv.slice(2));
  const repositoryRoot = realpathSync(options.get('--repository-root'));
  const manifestPath = resolveContained(repositoryRoot, options.get('--manifest'), 'ERR_PROVENANCE_ARTIFACT_PATH');
  const javaIndexPath = resolveContained(repositoryRoot, options.get('--java-index'), 'ERR_PROVENANCE_ARTIFACT_PATH');
  const manifestBytes = readLimited(manifestPath, MAX_ARTIFACT_BYTES, 'ERR_PROVENANCE_ARTIFACT_LIMIT');
  const javaIndexBytes = readLimited(javaIndexPath, MAX_ARTIFACT_BYTES, 'ERR_PROVENANCE_ARTIFACT_LIMIT');
  const frontendManifest = decodeJson(manifestBytes, 'ERR_PROVENANCE_MANIFEST_JSON');
  const javaIndex = decodeJson(javaIndexBytes, 'ERR_PROVENANCE_JAVA_JSON');
  const entryPath = resolveEntry(repositoryRoot, frontendManifest?.runtime?.entryHtml);
  const runtimeIdentity = readRuntimeIdentity(readLimited(entryPath, MAX_ENTRY_BYTES, 'ERR_PROVENANCE_ENTRY_LIMIT'));

  verifyRepository(repositoryRoot, frontendManifest?.git?.commitHash);
  const result = verifyRuntimeProvenance({
    frontendRuntimeIdentity: runtimeIdentity,
    frontendManifest,
    javaIndex,
    artifactIntegrity: {
      manifestSha256: sha256(manifestBytes),
      javaIndexSha256: sha256(javaIndexBytes)
    }
  });
  if (result.level !== 'CONFIRMED') throw new Error(result.stopReason);
  console.log('[OK] TRACE runtime provenance verified.');
} catch (error) {
  const code = typeof error?.message === 'string' && /^(?:ERR_[A-Z0-9_]+|[A-Z][A-Z0-9_]+)$/u.test(error.message)
    ? error.message
    : 'ERR_PROVENANCE_INVALID';
  console.error(`[${code}] TRACE runtime provenance verification failed closed.`);
  process.exitCode = 1;
}
