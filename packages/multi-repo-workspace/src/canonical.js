import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { PILOT_ERROR_CODES, fail } from './errors.js';

export function canonicalPhysicalPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Repository root path is required.');
  }
  try {
    return realpathSync.native(resolve(rawPath));
  } catch {
    fail(PILOT_ERROR_CODES.REPOSITORY_INVALID, 'Repository root cannot be resolved to a physical path.');
  }
}

export function canonicalPhysicalKey(rawPath) {
  const physical = canonicalPhysicalPath(rawPath);
  return process.platform === 'win32' ? physical.toLowerCase() : physical;
}

export const HEX_40 = /^[a-f0-9]{40}$/u;
export const HEX_64 = /^[a-f0-9]{64}$/u;
const ABSOLUTE_PATH = /(?:(?<![a-zA-Z0-9_])[a-zA-Z]:[\\/]|(?<![a-zA-Z0-9_.])[\\/](?:users|home)[\\/]|\\\\)/iu;
const SENSITIVE_KEY = /authorization|cookies?|credentials?|password|passwd|secrets?|tokens?|api[_-]?key|private[_-]?key|client[_-]?secret|connection[_-]?string|database[_-]?url|request[_-]?body|response[_-]?body|query[_-]?parameters?|customer[_-]?data|account[_-]?data/iu;
const SENSITIVE_VALUE = /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{12,}|(?:password|pwd)\s*=|server\s*=.*(?:database|initial catalog)\s*=/iu;

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function safeRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim() || /^file:/iu.test(value)) {
    fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Repository-relative path required.');
  }
  const normalized = value.replace(/\\+/gu, '/');
  if (normalized.startsWith('/') || /^[a-z]:\//iu.test(normalized) || normalized.startsWith('//')) {
    fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Absolute paths are forbidden in portable evidence.');
  }
  if (normalized.split('/').some(part => part === '' || part === '.' || part === '..')) {
    fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Path traversal is forbidden.');
  }
  return normalized;
}

export function scanPortableEvidence(value) {
  const visit = (item, key = '') => {
    if (SENSITIVE_KEY.test(key) && item !== null && item !== '' && item !== 'OMITTED_SENSITIVE_VALUE') {
      fail(PILOT_ERROR_CODES.PRIVACY_REJECTED, 'Sensitive field is forbidden in portable pilot evidence.');
    }
    if (typeof item === 'string') {
      if (ABSOLUTE_PATH.test(item) || SENSITIVE_VALUE.test(item)) {
        fail(PILOT_ERROR_CODES.PRIVACY_REJECTED, 'Host path or sensitive value is forbidden in portable pilot evidence.');
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const child of item) visit(child, key);
      return;
    }
    if (item && typeof item === 'object') {
      for (const [childKey, child] of Object.entries(item)) visit(child, childKey);
    }
  };
  visit(value);
}

export function exactKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Configuration object required.');
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Unexpected configuration field.');
  }
}
