import { createHash } from 'node:crypto';
import { safePath as safeKotlinPath } from '../../kotlin-jvm-adapter/src/compiler.js';
import { POLYGLOT_BETA_ERROR_CODES, PolyglotBetaError } from './errors.js';

export const POLYGLOT_BETA_FORMAT_VERSION = '1.0.0';

export const SUPPORTED_POLYGLOT_LANGUAGES = Object.freeze([
  'csharp',
  'javascript',
  'kotlin',
  'typescript'
]);

export const LANGUAGE_EXTENSIONS = Object.freeze({
  csharp: Object.freeze(['.cs']),
  javascript: Object.freeze(['.js', '.jsx']),
  kotlin: Object.freeze(['.kt']),
  typescript: Object.freeze(['.ts', '.tsx'])
});

export const EXPECTED_ADAPTERS = Object.freeze({
  csharp: 'trace.csharp-adapter',
  javascript: 'trace.javascript-adapter',
  kotlin: 'trace.kotlin-adapter',
  typescript: 'trace.typescript-adapter'
});

export const EXPECTED_VERIFIERS = Object.freeze({
  csharp: 'trace.csharp-semantic-verifier',
  javascript: 'trace.javascript-semantic-verifier',
  kotlin: 'trace.kotlin-semantic-verifier',
  typescript: 'trace.typescript-semantic-verifier'
});

export const HEX_40 = /^[a-f0-9]{40}$/u;
export const HEX_64 = /^[a-f0-9]{64}$/u;

const SENSITIVE_KEYS = /authorization|cookies?|credentials?|password|passwd|secrets?|tokens?|api[_-]?key|private[_-]?key|client[_-]?secret|connection[_-]?string|database[_-]?url|db[_-]?password|source[_-]?body|request[_-]?body|response[_-]?body|environment/iu;
const SENSITIVE_VALUES = /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{12,}|ghp_[a-z0-9]{36}(?![a-z0-9])/iu;

export function fail(code, message) {
  throw new PolyglotBetaError(code, message);
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

export function scanForSecrets(value) {
  if (typeof value === 'string') {
    if (SENSITIVE_VALUES.test(value)) {
      fail(POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED, 'Sensitive value forbidden in polyglot output.');
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    scanForSecrets(key);
    if (SENSITIVE_KEYS.test(key) && child !== null && child !== '' && child !== 'OMITTED_SENSITIVE_VALUE') {
      fail(POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED, 'Sensitive field forbidden in polyglot output.');
    }
    scanForSecrets(child);
  }
}

export function assertNoSourceBody(value, sourceBodies = []) {
  const uniqueBodies = new Set();
  for (const raw of sourceBodies) {
    if (!raw) continue;
    const str = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
    if (str.length >= 8) {
      uniqueBodies.add(str);
      const normalized = str.replace(/\r\n/gu, '\n');
      if (normalized !== str && normalized.length >= 8) {
        uniqueBodies.add(normalized);
      }
    }
  }
  const bodies = [...uniqueBodies];
  const visit = (item) => {
    if (typeof item === 'string') {
      const itemNormalized = item.replace(/\r\n/gu, '\n');
      if (
        bodies.some(
          (body) =>
            item === body ||
            item.includes(body) ||
            itemNormalized === body ||
            itemNormalized.includes(body)
        )
      ) {
        fail(POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED, 'Source body persistence is forbidden in polyglot output.');
      }
      // Normalize both sides. Every contiguous 64-character output window is
      // checked against current source bytes; no fragment is reflected in errors.
      for (let offset = 0; offset + 64 <= itemNormalized.length; offset++) {
        const window = itemNormalized.slice(offset, offset + 64);
        if (/\S/u.test(window) && bodies.some(body => body.includes(window))) {
          fail(POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED, 'Source fragment persistence is forbidden in polyglot output.');
        }
      }
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) { visit(key); visit(child); }
    }
  };
  visit(value);
}

export function assertNoHostPaths(value) {
  const HOST_PATH_PATTERN = /(?:(?<![a-zA-Z0-9_])[a-zA-Z]:[\\/]|(?<![a-zA-Z0-9_.])[\\/](?:users|home)[\\/]|\\\\)/iu;
  const visit = (item) => {
    if (typeof item === 'string') {
      if (HOST_PATH_PATTERN.test(item)) {
        fail(POLYGLOT_BETA_ERROR_CODES.PATH_INVALID, 'Host absolute or user path leaked into polyglot output.');
      }
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) { visit(key); visit(child); }
    }
  };
  visit(value);
}

export function safeRelativePath(file) {
  if (file === '.') return '.';
  if (typeof file !== 'string' || file.trim() === '' || /^file:/iu.test(file)) {
    fail(POLYGLOT_BETA_ERROR_CODES.PATH_INVALID, 'Repository-relative source path required.');
  }
  const normalized = file.replace(/\\+/gu, '/');
  if (/^[a-z]:\//iu.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//')) {
    fail(POLYGLOT_BETA_ERROR_CODES.PATH_INVALID, 'Absolute and UNC source paths are forbidden.');
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..' || segment === '' || segment === '.')) {
    fail(POLYGLOT_BETA_ERROR_CODES.PATH_INVALID, 'Source path traversal is forbidden.');
  }
  return normalized;
}

export function exactKeys(value, allowed, code = POLYGLOT_BETA_ERROR_CODES.INVALID) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(code, 'Expected a contract object.');
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(code, 'Unexpected contract field.');
    }
  }
}

// Only existing production compiler inputs may enter authenticated targets.
export function canonicalLanguageConfiguration(languageId, value) {
  if (value === undefined || value === null) return null;
  exactKeys(value, languageId === 'kotlin' ? new Set(['classpath', 'jvmTarget']) : new Set());
  if (Object.keys(value).length === 0) return null;
  if (!Array.isArray(value.classpath) || !['1.8', '11', '17', '21'].includes(value.jvmTarget)) {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Invalid Kotlin semantic configuration.');
  }
  const classpath = value.classpath.map(entry => {
    exactKeys(entry, new Set(['file', 'sha256']));
    let file;
    try { file = safeKotlinPath(entry.file, '.jar'); }
    catch { fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Invalid Kotlin classpath entry.'); }
    if (!HEX_64.test(entry.sha256 || '')) {
      fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Invalid Kotlin classpath entry.');
    }
    return { file, sha256: entry.sha256 };
  }).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  scanForSecrets(value);
  assertNoHostPaths(value);
  return { classpath, jvmTarget: value.jvmTarget };
}
