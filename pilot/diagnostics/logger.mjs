import { existsSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';

const SENSITIVE_PATTERNS = [
  /ghp_[a-zA-Z0-9]{36}/gu,
  /\b[a-f0-9]{64}\b/gu,
  /\bBearer\s+[A-Za-z0-9\-_.]+/gu,
  /(?:password|pwd|secret|api[_-]?key|token)\s*[:=]\s*["']?[^"'\s;]+["']?/giu,
  /(?:Data\s+Source|Server|Initial\s+Catalog|User\s+ID|Password)\s*=\s*[^;\r\n]+/giu,
  /(?:cookie|authorization)\s*:\s*["']?[^"'\r\n]+["']?/giu
];

const USER_PATH_PATTERNS = [
  /[a-zA-Z]:\\Users\\[^\\]+/giu,
  /\/Users\/[^/]+/giu,
  /\/home\/[^/]+/giu
];

export function sanitizeText(text) {
  if (typeof text !== 'string') return text;
  let sanitized = text;
  for (const pattern of SENSITIVE_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  for (const pattern of USER_PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, '<USER_DIR>');
  }
  return sanitized;
}

export function sanitizeObject(obj) {
  if (obj === null || typeof obj !== 'object') {
    return typeof obj === 'string' ? sanitizeText(obj) : obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(sanitizeObject);
  }
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    if (/token|secret|password|pwd|credential|cookie|auth|body|dom|row|sourcecode/iu.test(lowerKey)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = sanitizeObject(value);
    }
  }
  return result;
}

export class PilotLogger {
  constructor(logDir = 'logs') {
    this.logDir = resolve(logDir);
    this.textLogPath = join(this.logDir, 'trace-pilot.log');
    this.jsonLogPath = join(this.logDir, 'trace-pilot-diagnostics.json');
    this._ensureDir();
  }

  _ensureDir() {
    if (!existsSync(this.logDir)) {
      mkdirSync(this.logDir, { recursive: true });
    }
  }

  _log(level, code, message, extra = null) {
    this._ensureDir();
    const timestamp = new Date().toISOString();
    const sanitizedMsg = sanitizeText(message);
    const line = `[${timestamp}] [${level}] [${code}] ${sanitizedMsg}${extra ? ' ' + JSON.stringify(sanitizeObject(extra)) : ''}\n`;
    appendFileSync(this.textLogPath, line, 'utf8');
  }

  info(code, message, extra = null) {
    this._log('INFO', code, message, extra);
  }

  warn(code, message, extra = null) {
    this._log('WARN', code, message, extra);
  }

  error(code, message, extra = null) {
    this._log('ERROR', code, message, extra);
  }

  writeDiagnostics(diagnosticsData) {
    this._ensureDir();
    const sanitized = sanitizeObject(diagnosticsData);
    writeFileSync(this.jsonLogPath, JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
  }
}

export function createPilotLogger(logDir = 'logs') {
  return new PilotLogger(logDir);
}
