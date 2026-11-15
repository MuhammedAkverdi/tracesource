export const JS_TS_ERROR_CODES = Object.freeze({
  PARSE_FAILED: 'ERR_JS_TS_PARSE_FAILED',
  CONFIG_UNSUPPORTED: 'ERR_JS_TS_CONFIG_UNSUPPORTED',
  SYMBOL_UNRESOLVED: 'ERR_JS_TS_SYMBOL_UNRESOLVED',
  CALL_AMBIGUSUS: 'ERR_JS_TS_CALL_AMBIGUSUS',
  NODE_DYNAMIC_REQUIRE: 'ERR_NODE_DYNAMIC_REQUIRE',
  NEST_ROUTE_DYNAMIC: 'ERR_NEST_ROUTE_DYNAMIC',
  NEST_DECORATOR_UNVERIFIED: 'ERR_NEST_DECORATOR_UNVERIFIED',
  LANGUAGE_MISMATCH: 'ERR_JS_TS_LANGUAGE_MISMATCH',
  FILE_NOT_FOUND: 'ERR_JS_TS_FILE_NOT_FOUND',
  VERIFICATION_FAILED: 'ERR_JS_TS_VERIFICATION_FAILED'
});

const SENSITIVE_VALUES = /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{12,}|ghp_[a-z0-9]{36}(?![a-z0-9])/iu;
const HOST_PATH_PATTERN = /(?:(?<![a-zA-Z0-9_])[a-zA-Z]:[\\/]|(?<![a-zA-Z0-9_.])[\\/](?:users|home)[\\/]|\\\\)/iu;

function sanitizeErrorMessage(message) {
  if (typeof message !== 'string') return '';
  if (SENSITIVE_VALUES.test(message) || HOST_PATH_PATTERN.test(message)) {
    return 'Operation rejected due to invalid or sensitive content.';
  }
  return message;
}

export class JsTsAdapterError extends Error {
  constructor(code, message) {
    super(sanitizeErrorMessage(message));
    this.name = 'JsTsAdapterError';
    this.code = code;
  }
}
