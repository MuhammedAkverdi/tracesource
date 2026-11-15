// S1 observations are deliberately separate from resolveTrace/provenance claims.
const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const trace = /^[a-f0-9]{32}$/u, span = /^[a-f0-9]{16}$/u;
export function runtimeWitnessFailure(suffix, gate, stopped = false) {
  return Object.freeze({ state: stopped ? 'TRACE_STOPPED' : 'UNVERIFIED',
    code: `${stopped ? 'TRACE_STOPPED' : 'UNVERIFIED'}_RW_S1_${suffix}`, gate, confirmedClaims: 0 });
}
const fail = (suffix, gate = 'S1_G_09_PARENT') => runtimeWitnessFailure(suffix, gate);
export function assertObservedOnly(value = {}) {
  if (value.level === 'CONFIRMED' || value.state === 'CONFIRMED' || value.confirmedClaims > 0 ||
      value.source || value.table || value.repository || value.service)
    return fail('PROMOTION_FORBIDDEN', 'S1_G_11_CLASSIFICATION');
  if (value.uiRoot || value.sealedRoot || value.trustedTraceRoot)
    return fail('UI_ROOT_UNVERIFIED', 'S1_G_11_CLASSIFICATION');
  if (value.inputVerified === false) return fail('INPUT_UNVERIFIED', 'S1_G_11_CLASSIFICATION');
  return { state: 'OBSERVED', confirmedClaims: 0 };
}
export function composeRuntimeWitness({ web, outgoing, api, siblings = [], request = {} } = {}) {
  const classification = assertObservedOnly(request);
  if (classification.state !== 'OBSERVED') return classification;
  const records = [web, outgoing, api];
  if (records.some(r => !r || !r.started || !r.stopped || !r.actionStarted || !r.actionStopped))
    return fail('INCOMPLETE_CHAIN', 'S1_G_08_LIFETIME');
  if (records.some(r => !guid.test(r.processInstanceId) || !trace.test(r.traceId) || /^0+$/u.test(r.traceId) ||
      !span.test(r.spanId) || /^0+$/u.test(r.spanId) || !span.test(r.parentSpanId))) return fail('W3C_REQUIRED');
  if (web.role !== 'WEB' || api.role !== 'API' || outgoing.processInstanceId !== web.processInstanceId ||
      api.processInstanceId === web.processInstanceId) return fail('ROOT_CROSS_LINK');
  if (records.some(r => r.rootAmbiguous)) return fail('ROOT_AMBIGUOUS');
  if (outgoing.background) return fail('BACKGROUND_ROOT');
  if (outgoing.redirect && !outgoing.separateAttempt) return fail('REDIRECT_ATTEMPT');
  if (web.traceId !== outgoing.traceId || outgoing.traceId !== api.traceId) return fail('TRACE_MISMATCH');
  if (outgoing.requestId !== web.requestId || outgoing.ownerSpanId !== web.spanId ||
      outgoing.startedAt < web.actionStartedAt || outgoing.stoppedAt > web.actionStoppedAt) return fail('ROOT_CROSS_LINK');
  if (request.requestId !== undefined && request.requestId !== web.requestId) return fail('REQUEST_IDENTITY_MISMATCH');
  if (outgoing.parentSpanId !== web.spanId || api.parentSpanId !== outgoing.spanId) return fail('ATTEMPT_PARENT');
  if (new Set(records.map(r => r.spanId)).size !== 3 || siblings.some(r =>
      r.traceId === outgoing.traceId && (r.spanId === outgoing.spanId || r.parentSpanId === outgoing.spanId)))
    return fail('SPAN_AMBIGUOUS');
  return Object.freeze({ state: 'OBSERVED', confirmedClaims: 0, uiRoot: null,
    methodBinding: outgoing.refitMvid && outgoing.refitToken ? 'OBSERVED' : 'UNVERIFIED',
    nodes: records.map(r => Object.freeze({ kind: r === outgoing ? 'HTTP_OUT' : 'MVC_ACTION', level: 'OBSERVED',
      processInstanceId: r.processInstanceId, requestId: r.requestId, traceId: r.traceId, spanId: r.spanId,
      mvid: r.actionMvid ?? r.refitMvid ?? null, metadataToken: r.actionToken ?? r.refitToken ?? null })),
    edges: [{ from: 0, to: 1, level: 'OBSERVED' }, { from: 1, to: 2, level: 'OBSERVED' }] });
}
export function composeBackgroundWitness({ outgoing, api } = {}) {
  if (!outgoing?.started || !outgoing.stopped || !api?.started || !api.stopped || !api.actionStopped)
    return fail('INCOMPLETE_CHAIN', 'S1_G_08_LIFETIME');
  if (!trace.test(outgoing.traceId) || !span.test(outgoing.spanId) || !span.test(api.parentSpanId)) return fail('W3C_REQUIRED');
  if (outgoing.traceId !== api.traceId) return fail('TRACE_MISMATCH');
  if (outgoing.spanId !== api.parentSpanId || outgoing.processInstanceId === api.processInstanceId) return fail('ATTEMPT_PARENT');
  return Object.freeze({ state: 'OBSERVED', confirmedClaims: 0, uiRoot: null, background: true,
    methodBinding: outgoing.refitMvid ? 'OBSERVED' : 'UNVERIFIED',
    nodes: [{ kind: 'HTTP_OUT', level: 'OBSERVED', processInstanceId: outgoing.processInstanceId },
      { kind: 'MVC_ACTION', level: 'OBSERVED', processInstanceId: api.processInstanceId }],
    edges: [{ from: 0, to: 1, level: 'OBSERVED' }] });
}
// Only bounded counts/enums can cross the bank measurement boundary.
export function exportRuntimeWitnessCounts(value) {
  const keys = ['observed', 'unverified', 'stopped', 'rejected', 'confirmedClaims'];
  if (!value || Object.keys(value).some(k => !keys.includes(k)) ||
      keys.some(k => !Number.isSafeInteger(value[k]) || value[k] < 0) || value.confirmedClaims !== 0)
    return runtimeWitnessFailure('EXPORT_ALLOWLIST', 'S1_G_12_EXPORT', true);
  return Object.freeze(Object.fromEntries(keys.map(k => [k, value[k]])));
}
