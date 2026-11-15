export const ErrorClassification = Object.freeze({
  RATE_LIMIT: 'RATE_LIMIT',
  ASTRA_RATE_LIMITED: 'ASTRA_RATE_LIMITED',
  ASTRA_QUOTA_EXHAUSTED: 'ASTRA_QUOTA_EXHAUSTED',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  INVALID_OUTPUT: 'INVALID_OUTPUT',
  INVALID_OUTPUT_SCHEMA: 'INVALID_OUTPUT_SCHEMA',
  TIMEOUT: 'TIMEOUT',
  IDLE_TIMEOUT: 'IDLE_TIMEOUT',
  HARD_TIMEOUT: 'HARD_TIMEOUT',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  SCOPE_VIOLATION: 'SCOPE_VIOLATION',
  ESCALATION_EXHAUSTED: 'ESCALATION_EXHAUSTED',
  PROCESS_FAILED: 'PROCESS_FAILED',
  INTERRUPTED: 'INTERRUPTED',
  UNKNOWN: 'UNKNOWN'
});

export function isRateLimitClassification(classification) {
  return [
    ErrorClassification.RATE_LIMIT,
    ErrorClassification.ASTRA_RATE_LIMITED,
    ErrorClassification.ASTRA_QUOTA_EXHAUSTED
  ].includes(classification);
}

export function classifyProcessFailure(result, { verification = false, profile = null, model = null } = {}) {
  const text = `${result.stdout || ''}\n${result.stderr || ''}`.toLocaleLowerCase('en-US');
  if (result.terminationReason === 'IDLE_TIMEOUT') return ErrorClassification.IDLE_TIMEOUT;
  if (result.terminationReason === 'HARD_TIMEOUT') return ErrorClassification.HARD_TIMEOUT;
  if (result.timedOut) return ErrorClassification.TIMEOUT;
  if (verification && result.exitCode !== 0) return ErrorClassification.VERIFICATION_FAILED;
  if (result.errorCode === 'ENOENT' || /not recognized|command not found|executable not found/u.test(text)) {
    return ErrorClassification.PROVIDER_UNAVAILABLE;
  }
  if (/invalid_json_schema|invalid schema for response_format|invalid_output_schema/u.test(text)) {
    return ErrorClassification.INVALID_OUTPUT_SCHEMA;
  }
  if (
    /\b429\b|rate[ -]?limit|quota (?:exceeded|exhausted|reached)|individual quota reached|resource[_ -]?exhausted|too many requests|resets in \d+/u.test(text)
  ) {
    if (profile === 'codex-astra' || model === 'gpt-6-astra' || /astra/u.test(text)) {
      if (/quota (?:exceeded|exhausted|reached)|individual quota reached/u.test(text)) {
        return ErrorClassification.ASTRA_QUOTA_EXHAUSTED;
      }
      return ErrorClassification.ASTRA_RATE_LIMITED;
    }
    return ErrorClassification.RATE_LIMIT;
  }
  if (/authentication required|login required|not authenticated|unauthorized|unauthenticated/u.test(text)) {
    return ErrorClassification.AUTH_REQUIRED;
  }
  if (/permission denied|access denied|operation not permitted|forbidden/u.test(text)) {
    return ErrorClassification.PERMISSION_DENIED;
  }
  if (/invalid output|schema violation|unparseable/u.test(text)) {
    return ErrorClassification.INVALID_OUTPUT;
  }
  if (result.exitCode !== 0 || result.errorCode) return ErrorClassification.PROCESS_FAILED;
  return ErrorClassification.UNKNOWN;
}

export function parseResetHint(text, { defaultCooldownMs = 300000, now = new Date() } = {}) {
  if (!text || typeof text !== 'string') return null;
  const raw = text.toLowerCase();

  // Match "resets in <duration>" e.g. "9m7s", "10m", "45s", "1h30m"
  const resetsMatch = raw.match(/resets in\s+([0-9hms\s]+)/i);
  if (resetsMatch) {
    const durationStr = resetsMatch[1].trim();
    let totalMs = 0;
    const hours = durationStr.match(/(\d+)\s*h/);
    const minutes = durationStr.match(/(\d+)\s*m(?!s)/);
    const seconds = durationStr.match(/(\d+)\s*s/);
    if (hours) totalMs += parseInt(hours[1], 10) * 3600 * 1000;
    if (minutes) totalMs += parseInt(minutes[1], 10) * 60 * 1000;
    if (seconds) totalMs += parseInt(seconds[1], 10) * 1000;
    if (totalMs > 0) {
      const detectedAt = now.toISOString();
      const nextEligibleAt = new Date(now.getTime() + totalMs).toISOString();
      return {
        retryAfterMs: totalMs,
        detectedAt,
        nextEligibleAt,
        source: 'provider'
      };
    }
  }

  const retryAfterMatch = raw.match(/retry[- ]after[:\s]+(\d+)/i);
  if (retryAfterMatch) {
    const seconds = parseInt(retryAfterMatch[1], 10);
    const totalMs = seconds * 1000;
    const detectedAt = now.toISOString();
    const nextEligibleAt = new Date(now.getTime() + totalMs).toISOString();
    return {
      retryAfterMs: totalMs,
      detectedAt,
      nextEligibleAt,
      source: 'provider'
    };
  }

  if (classifyProcessFailure({ stdout: text, stderr: '' }) === ErrorClassification.RATE_LIMIT) {
    const detectedAt = now.toISOString();
    const nextEligibleAt = new Date(now.getTime() + defaultCooldownMs).toISOString();
    return {
      retryAfterMs: defaultCooldownMs,
      detectedAt,
      nextEligibleAt,
      source: 'default'
    };
  }

  return null;
}
