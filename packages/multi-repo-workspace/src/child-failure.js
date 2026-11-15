// BANK HOTFIX 005: normalized, privacy-safe inner cause for PILOT_CHILD_REJECTED.
// Diagnostics only: nothing here can create, upgrade or preserve CONFIRMED evidence.

export const CHILD_FAILURE_CODES = Object.freeze({
  AUTHORITY_UNAVAILABLE: 'CSHARP_SEMANTIC_AUTHORITY_UNAVAILABLE',
  INVALID_CANDIDATE: 'CSHARP_INVALID_SEMANTIC_CANDIDATE',
  UNSUPPORTED_KIND: 'CSHARP_UNSUPPORTED_SEMANTIC_KIND',
  RELATION_ENDPOINT_UNVERIFIED: 'CSHARP_RELATION_ENDPOINT_UNVERIFIED',
  VERIFICATION_REJECTED: 'CSHARP_SEMANTIC_VERIFICATION_REJECTED',
  VERIFICATION_NONDETERMINISTIC: 'CSHARP_SEMANTIC_VERIFICATION_NONDETERMINISTIC',
  HTTP_EVIDENCE_ANALYSIS_FAILED: 'CSHARP_HTTP_EVIDENCE_ANALYSIS_FAILED',
  HTTP_EVIDENCE_VERIFICATION_FAILED: 'CSHARP_HTTP_EVIDENCE_VERIFICATION_FAILED',
  HTTP_EVIDENCE_VERIFICATION_REJECTED: 'CSHARP_HTTP_EVIDENCE_VERIFICATION_REJECTED',
  HTTP_EVIDENCE_UNKNOWN_SOURCE: 'CSHARP_HTTP_EVIDENCE_UNKNOWN_SOURCE',
  HTTP_EVIDENCE_SOURCE_UNDECODABLE: 'CSHARP_HTTP_EVIDENCE_SOURCE_UNDECODABLE',
  ENGINE_REQUEST_TIMEOUT: 'CSHARP_ENGINE_REQUEST_TIMEOUT',
  ENGINE_REQUEST_FAILED: 'CSHARP_ENGINE_REQUEST_FAILED',
  ENGINE_PROTOCOL_CORRUPT: 'CSHARP_ENGINE_PROTOCOL_CORRUPT',
  ENGINE_START_FAILED: 'CSHARP_ENGINE_START_FAILED',
  ENGINE_PIPE_CLOSED: 'CSHARP_ENGINE_PIPE_CLOSED',
  ENGINE_EXITED: 'CSHARP_ENGINE_EXITED_NONZERO',
  ENGINE_SIGNALLED: 'CSHARP_ENGINE_SIGNALLED',
  ENGINE_DISPOSED: 'CSHARP_ENGINE_DISPOSED',
  UNKNOWN: 'PILOT_CHILD_REJECTED'
});

const WORKER_CODE_MAP = Object.freeze({
  ERR_CSHARP_ENGINE_REQUEST_TIMEOUT: CHILD_FAILURE_CODES.ENGINE_REQUEST_TIMEOUT,
  ERR_CSHARP_ENGINE_REQUEST_FAILED: CHILD_FAILURE_CODES.ENGINE_REQUEST_FAILED,
  ERR_CSHARP_ENGINE_PROTOCOL_CORRUPT: CHILD_FAILURE_CODES.ENGINE_PROTOCOL_CORRUPT,
  ERR_CSHARP_PARSE_FAILED: CHILD_FAILURE_CODES.ENGINE_REQUEST_FAILED,
  ERR_CSHARP_ENGINE_START_FAILED: CHILD_FAILURE_CODES.ENGINE_START_FAILED,
  ERR_CSHARP_ENGINE_PIPE_CLOSED: CHILD_FAILURE_CODES.ENGINE_PIPE_CLOSED,
  ERR_CSHARP_ENGINE_DISPOSED: CHILD_FAILURE_CODES.ENGINE_DISPOSED
});

// Keep only a short, path-free, file-name-free tail; source text, identifiers in
// paths and absolute locations never leave the process through diagnostics.
export function sanitizeDiagnosticText(value, limit = 200) {
  if (typeof value !== 'string' || value === '') return '';
  const cleaned = value
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/[A-Za-z]:[\\/][^\s"'<>|]*/gu, '[PATH]')
    .replace(/\\\\[^\s"'<>|]+/gu, '[PATH]')
    .replace(/[^\s"'<>|()]*[\\/][^\s"'<>|()]*/gu, '[PATH]')
    .replace(/[^\s"'<>|()]+\.(?:cs|csproj|sln|props|targets|[cm]?js|jsx|[cm]?ts|tsx|json|ya?ml|dll|exe)\b/giu, '[FILE]')
    .replace(/\s{2,}/gu, ' ')
    .trim();
  return cleaned.length > limit ? cleaned.slice(cleaned.length - limit) : cleaned;
}

function safeInteger(value) {
  return Number.isInteger(value) ? value : null;
}

export function normalizeChildFailure(error) {
  const diagnostics = error?.diagnostics || {};
  const exitCode = safeInteger(diagnostics.exitCode);
  const signal = typeof diagnostics.signalCode === 'string' ? diagnostics.signalCode : null;
  let innerCode = WORKER_CODE_MAP[error?.code] || null;
  if (!innerCode && /^ERR_CSHARP_ENGINE_EXITED/u.test(error?.code || '')) {
    innerCode = signal ? CHILD_FAILURE_CODES.ENGINE_SIGNALLED : CHILD_FAILURE_CODES.ENGINE_EXITED;
  }
  if (innerCode === CHILD_FAILURE_CODES.ENGINE_PIPE_CLOSED && signal) innerCode = CHILD_FAILURE_CODES.ENGINE_SIGNALLED;
  return Object.freeze({
    innerCode: innerCode || CHILD_FAILURE_CODES.UNKNOWN,
    workerCode: typeof error?.code === 'string' ? sanitizeDiagnosticText(error.code, 64) : null,
    action: typeof diagnostics.action === 'string' ? diagnostics.action : null,
    exitCode,
    signal,
    timedOut: diagnostics.timedOut === true,
    elapsedMs: safeInteger(diagnostics.elapsedMs),
    timeoutMs: safeInteger(diagnostics.timeoutMs),
    stderrTail: sanitizeDiagnosticText(diagnostics.stderrSummary || '')
  });
}
