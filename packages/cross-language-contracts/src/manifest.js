import { createHash } from 'node:crypto';
import {
  CROSS_LANGUAGE_CONTRACT_ERROR_CODES,
  CrossLanguageContractError
} from './errors.js';

export const CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION = '1.0.0';

export const SUPPORTED_CONTRACT_TYPES = Object.freeze(['openapi']);

export const SUPPORTED_OPENAPI_VERSIONS = Object.freeze([
  '2.0',
  '3.0.0',
  '3.0.1',
  '3.0.2',
  '3.0.3',
  '3.1.0'
]);

export const HEX_40 = /^[a-f0-9]{40}$/u;
export const HEX_64 = /^[a-f0-9]{64}$/u;

const SENSITIVE_KEYS = /authorization|cookies?|credentials?|password|passwd|secrets?|tokens?|api[_-]?key|private[_-]?key|client[_-]?secret|connection[_-]?string|database[_-]?url|db[_-]?password|source[_-]?body|request[_-]?body|response[_-]?body|environment/iu;
const SENSITIVE_VALUES = /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{12,}|ghp_[a-z0-9]{36}(?![a-z0-9])/iu;
const HOST_PATH_PATTERN = /(?:(?<![a-zA-Z0-9_])[a-zA-Z]:[\\/]|(?<![a-zA-Z0-9_.])[\\/](?:users|home)[\\/]|\\\\)/iu;
function containsFileUri(value) {
  // Whitespace, quoting, grouping and assignment delimit URI tokens in plain
  // text and JSON. Slash and colon stay inside a token: /qa/file:read and
  // GET:/qa/file:read are path content, while (file:...) and =file:... begin
  // actual filesystem URI tokens. Authority/path spelling cannot exempt them.
  return value.split(/[\s"'`()\[\]{}<>,;=]+/u).some(token => /^file:/iu.test(token));
}

export function fail(code, message) {
  throw new CrossLanguageContractError(code, message);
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
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SECRET_DETECTED, 'Sensitive value forbidden in contract output.');
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    scanForSecrets(key);
    if (SENSITIVE_KEYS.test(key) && child !== null && child !== '' && child !== 'OMITTED_SENSITIVE_VALUE') {
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SECRET_DETECTED, 'Sensitive field forbidden in contract output.');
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
        fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SECRET_DETECTED, 'Source body persistence is forbidden in contract output.');
      }
      for (let offset = 0; offset + 64 <= itemNormalized.length; offset++) {
        const window = itemNormalized.slice(offset, offset + 64);
        if (/\S/u.test(window) && bodies.some((body) => body.includes(window))) {
          fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SECRET_DETECTED, 'Source fragment persistence is forbidden in contract output.');
        }
      }
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        visit(key);
        visit(child);
      }
    }
  };
  visit(value);
}

export function assertNoHostPaths(value) {
  const visit = (item) => {
    if (typeof item === 'string') {
      if (HOST_PATH_PATTERN.test(item) || containsFileUri(item)) {
        fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID, 'Host absolute or user path leaked into contract output.');
      }
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        visit(key);
        visit(child);
      }
    }
  };
  visit(value);
}

export function safeRelativePath(file) {
  if (file === '.') return '.';
  if (typeof file !== 'string' || file.trim() === '' || /^file:/iu.test(file)) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID, 'Repository-relative path required.');
  }
  const normalized = file.replace(/\\+/gu, '/');
  if (/^[a-z]:\//iu.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//')) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID, 'Absolute and UNC paths are forbidden.');
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..' || segment === '' || segment === '.')) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID, 'Path traversal is forbidden.');
  }
  return normalized;
}

export function exactKeys(value, allowed, code = CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(code, 'Expected a contract object.');
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(code, 'Unexpected contract field.');
    }
  }
}
