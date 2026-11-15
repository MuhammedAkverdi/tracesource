// V12.7-A8: the served-source contract of snapshot-authorized JavaScript.
//
// The set is derived from the pinned LOCAL_WORKTREE_SNAPSHOT manifest and the exact
// bytes of each manifest file, never from an analysis projection (A3-A6 indexes are
// projections of this root). For every eligible file it states the only transform
// A8 accepts between the snapshot bytes and the text V8 executes:
//
//   strict UTF-8 bytes -> one leading UTF-8 BOM removed -> V8 source text,
//   liveSha256 = SHA-256 of the UTF-8 encoding of that text.
//
// Measured in real WebView2 (A8 probe): V8 keeps CR and non-ASCII text, drops one
// UTF-8 BOM, decodes Content-Encoding before parsing, and reports scriptParsed.hash
// as SHA-256 of the UTF-8 encoding of the source text. Any other decoding (a
// declared legacy charset, invalid UTF-8) yields different text, so equality with
// liveSha256 fails closed. No line-ending or other normalization is applied.
import { readFileSync } from 'node:fs';
import { canonicalJson, sha256 } from './canonical.js';
import { resolveLocalSource } from './local-worktree-snapshot.js';
import { wwwrootUrlPath } from './dynamic-dom-origin-index.js';
import { fail } from './errors.js';

export const LIVE_SOURCE_AUTHORITY_SCHEMA = 'trace.pilot.live-source-authority/1';
export const LIVE_SOURCE_CONTRACT = 'trace.a8.direct-served-utf8/1';
export const LIVE_SOURCE_LIMITS = Object.freeze({ files: 20000, fileBytes: 8 * 1024 * 1024, setBytes: 16 * 1024 * 1024 });
export const LIVE_SOURCE_FLAGS = Object.freeze(['FILE_NOT_UTF8', 'FILE_TOO_LARGE', 'URL_PATH_AMBIGUOUS', 'URL_PATH_UNMODELED']);
// Only unreserved URL characters: the browser sends the path unchanged and a
// server has nothing to decode, so the pathname names exactly one file path.
const EXACT_URL_PATH = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/u;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function liveText(bytes) {
  const flags = [];
  let text = null;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { flags.push('FILE_NOT_UTF8'); }
  if (bytes.length > LIVE_SOURCE_LIMITS.fileBytes) flags.push('FILE_TOO_LARGE');
  if (text === null) return { flags, liveSha256: null };
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { flags, liveSha256: sha256(hasBom ? bytes.subarray(3) : bytes) };
}

/**
 * Pure projection of manifest records and their exact bytes. `read(repoId, file)`
 * returns the bytes; each must equal the manifest content SHA-256 or the whole
 * build stops at SOURCE_CHANGED_AFTER_SNAPSHOT.
 */
export function buildLiveSourceAuthoritySet(manifest, read) {
  if (manifest?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !/^[a-f0-9]{64}$/u.test(manifest?.snapshotSha256 || '')) {
    fail('PILOT_FORGED_AUTHORITY', 'Live source authority requires the pinned local snapshot.');
  }
  const records = [];
  for (const repository of manifest.repositories) {
    for (const item of repository.files) {
      if (!/\.js$/iu.test(item.relativePath)) continue;
      if (records.length >= LIVE_SOURCE_LIMITS.files) return { state: 'LIMIT', reason: 'LIVE_SOURCE_FILE_LIMIT', set: null };
      const bytes = read(repository.repositoryId, item.relativePath);
      if (bytes.length !== item.size || sha256(bytes) !== item.contentSha256) fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Source bytes changed after initial pilot snapshot.');
      // The existing A5/A6 wwwroot mapping, restricted to paths a browser sends verbatim.
      const parts = item.relativePath.split('/');
      const root = parts.findIndex(part => part.toLowerCase() === 'wwwroot');
      const served = root >= 0 && root < parts.length - 1 ? parts.slice(root + 1).join('/') : null;
      const exact = served !== null && wwwrootUrlPath(item.relativePath) === served && EXACT_URL_PATH.test(served) &&
        !served.split('/').some(part => part === '.' || part === '..');
      const text = liveText(bytes);
      records.push({ repoId: repository.repositoryId, file: item.relativePath, contentSha256: item.contentSha256, gitStatus: item.gitStatus,
        urlPath: exact ? served : null, liveSha256: text.liveSha256, flags: exact || served === null ? text.flags : [...text.flags, 'URL_PATH_UNMODELED'] });
    }
  }
  // A static file server on Windows answers paths case-insensitively: two files whose
  // URL paths differ only in case (or are equal, across folders or repositories) can
  // answer the same request. Neither is then the unique owner of that URL.
  const owners = new Map();
  for (const record of records) if (record.urlPath !== null) {
    const key = record.urlPath.toLowerCase();
    owners.set(key, (owners.get(key) || 0) + 1);
  }
  for (const record of records) {
    if (record.urlPath !== null && owners.get(record.urlPath.toLowerCase()) > 1) record.flags.push('URL_PATH_AMBIGUOUS');
    record.flags = [...new Set(record.flags)].sort(byText);
  }
  records.sort((a, b) => byText(`${a.repoId}\0${a.file}`, `${b.repoId}\0${b.file}`));
  const set = { contract: LIVE_SOURCE_CONTRACT, files: records, snapshotSha256: manifest.snapshotSha256 };
  const setJson = canonicalJson(set);
  if (Buffer.byteLength(setJson, 'utf8') > LIVE_SOURCE_LIMITS.setBytes) return { state: 'LIMIT', reason: 'LIVE_SOURCE_SET_TOO_LARGE', set: null };
  return { state: 'READY', reason: null, set, setJson, setSha256: sha256(setJson) };
}

/** The pilot server's build: pinned manifest + selected repository roots (physical-path protections apply). */
export function buildLocalLiveSourceAuthority(config, manifest) {
  const roots = new Map(config.repositories.map(item => [item.repoId, item.root]));
  return buildLiveSourceAuthoritySet(manifest, (repoId, file) => {
    if (!roots.has(repoId)) fail('PILOT_FORGED_AUTHORITY', 'Live source repository is not selected.');
    return readFileSync(resolveLocalSource(roots.get(repoId), file));
  });
}

export function liveSourceAuthorityResponse(served) {
  const body = served.state === 'READY'
    ? `{"schemaVersion":${JSON.stringify(LIVE_SOURCE_AUTHORITY_SCHEMA)},"set":${served.setJson},"setSha256":${JSON.stringify(served.setSha256)},"state":"READY"}`
    : `{"reason":${JSON.stringify(served.reason)},"schemaVersion":${JSON.stringify(LIVE_SOURCE_AUTHORITY_SCHEMA)},"state":${JSON.stringify(served.state)}}`;
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}

export function liveSourceAuthorityStatus(served) {
  const files = served.set?.files || [];
  return { state: served.state, reason: served.reason, setSha256: served.setSha256 || null, files: files.length,
    eligible: files.filter(item => item.flags.length === 0 && item.urlPath !== null && item.liveSha256 !== null).length };
}
