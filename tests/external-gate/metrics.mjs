const CASE_CLASSES = new Set([
  'FULLY_VERIFIED',
  'PARTIAL',
  'UNVERIFIED',
  'TRACE_STOPPED',
  'LOCAL_UI_ONLY',
  'UNSUPPORTED',
]);

export const EXTERNAL_METRIC_ENGINES = Object.freeze([
  'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8',
  'BACKEND_BRIDGE', 'BACKEND_STATIC_TAIL',
]);

const fail = code => { throw new TypeError(`METRICS_INVALID_${code}`); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isExactReason = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9_.-]{0,127}$/u.test(value);
const blankCounts = () => ({
  allInteractionCount: null,
  backendAffectingCount: null,
  supportedBackendAffectingCount: null,
  fullyVerifiedSupportedCount: null,
  partialVerifiedCount: null,
  unverifiedCount: null,
  traceStoppedCount: null,
  localUiOnlyCount: null,
  unsupportedCount: null,
  wrongConfirmedCount: null,
  supportedCoveragePct: null,
});

function validateUnexecutedCases(cases) {
  if (!Array.isArray(cases)) fail('CASES_REQUIRED');
  const ids = new Set();
  for (const item of cases) {
    if (!isRecord(item) || typeof item.caseId !== 'string' || item.caseId.length === 0) fail('CASE_ID_REQUIRED');
    if (ids.has(item.caseId)) fail('DUPLICATE_CASE_ID');
    ids.add(item.caseId);
  }
}

function validateCase(item, ids, supportPlan, applicabilityPlan) {
  if (!isRecord(item) || typeof item.caseId !== 'string' || item.caseId.length === 0) fail('CASE_ID_REQUIRED');
  if (ids.has(item.caseId)) fail('DUPLICATE_CASE_ID');
  ids.add(item.caseId);
  if (item.executionStatus !== 'EXECUTED') fail('EXECUTION_INCOMPLETE');
  if (item.trusted !== true) fail('CASE_NOT_TRUSTED');
  if (!isRecord(item.groundTruth) || item.groundTruth.observed !== true || typeof item.groundTruth.backendEffect !== 'boolean') fail('GROUND_TRUTH_INCOMPLETE');
  if (typeof item.wrongConfirmed !== 'boolean') fail('WRONG_CONFIRMED_INVALID');
  if (typeof item.supported !== 'boolean' || item.supported !== supportPlan[item.caseId]) fail('SUPPORT_PLAN_MISMATCH');
  if (!CASE_CLASSES.has(item.classification)) fail('CLASSIFICATION_INVALID');
  if (!Array.isArray(item.reasonCodes) || item.reasonCodes.some(code => !isExactReason(code))) fail('REASON_CODES_INVALID');
  if (new Set(item.reasonCodes).size !== item.reasonCodes.length) fail('DUPLICATE_REASON_CODE');

  const localOnly = item.groundTruth.backendEffect === false;
  if (localOnly) {
    if (item.classification !== 'LOCAL_UI_ONLY' || item.supported) fail('LOCAL_UI_CLASSIFICATION_INVALID');
  } else {
    if (item.classification === 'LOCAL_UI_ONLY') fail('LOCAL_UI_CLASSIFICATION_INVALID');
    if (item.supported && item.classification === 'UNSUPPORTED') fail('SUPPORTED_CASE_MARKED_UNSUPPORTED');
    if (!item.supported && item.classification !== 'UNSUPPORTED') fail('UNSUPPORTED_CLASSIFICATION_INVALID');
  }

  if (['PARTIAL', 'UNVERIFIED', 'TRACE_STOPPED', 'UNSUPPORTED'].includes(item.classification) && item.reasonCodes.length === 0) fail('REASON_REQUIRED');

  if (!isRecord(item.engines) || !isRecord(applicabilityPlan[item.caseId])) fail('ENGINE_APPLICABILITY_REQUIRED');
  for (const engine of EXTERNAL_METRIC_ENGINES) {
    const evidence = item.engines[engine];
    const applicable = applicabilityPlan[item.caseId][engine];
    if (!isRecord(evidence) || typeof applicable !== 'boolean' || typeof evidence.applicable !== 'boolean') fail('ENGINE_APPLICABILITY_REQUIRED');
    if (evidence.applicable !== applicable) fail('ENGINE_APPLICABILITY_PLAN_MISMATCH');
    if (applicable) {
      if (typeof evidence.verified !== 'boolean') fail('ENGINE_VERIFICATION_INCOMPLETE');
    } else if (evidence.verified !== null) {
      fail('ENGINE_NOT_APPLICABLE_HAS_VERDICT');
    }
  }
}

function zeroResult() {
  return {
    status: 'COMPLETED',
    primaryOutcome: 'EXTERNAL_GATE_MEASURED',
    stopForSoundness: false,
    counts: {
      allInteractionCount: 0,
      backendAffectingCount: 0,
      supportedBackendAffectingCount: 0,
      fullyVerifiedSupportedCount: 0,
      partialVerifiedCount: 0,
      unverifiedCount: 0,
      traceStoppedCount: 0,
      localUiOnlyCount: 0,
      unsupportedCount: 0,
      wrongConfirmedCount: 0,
      supportedCoveragePct: null,
    },
    engineCoverage: Object.fromEntries(EXTERNAL_METRIC_ENGINES.map(engine => [engine, { applicableCount: 0, verifiedCount: 0, coveragePct: null }])),
    reasonDistribution: [],
  };
}

/**
 * Aggregates only complete, trusted observations. The function returns only
 * allowlisted metrics, reason codes, and case IDs; it never forwards case payloads.
 */
export function aggregateExternalMetrics({ measurementState, cases, supportPlan, applicabilityPlan } = {}) {
  if (measurementState === 'UNEXECUTED') {
    validateUnexecutedCases(cases);
    return {
      status: 'UNEXECUTED',
      primaryOutcome: 'NOT_MEASURED',
      stopForSoundness: false,
      counts: blankCounts(),
      engineCoverage: null,
      reasonDistribution: null,
    };
  }
  if (measurementState !== 'COMPLETED') fail('MEASUREMENT_STATE_INVALID');
  if (!Array.isArray(cases) || cases.length === 0) fail('CASES_REQUIRED');

  const ids = new Set();
  if (!isRecord(supportPlan) || !isRecord(applicabilityPlan)) fail('PREDECLARED_PLANS_REQUIRED');
  for (const item of cases) validateCase(item, ids, supportPlan, applicabilityPlan);
  const caseIds = [...ids].sort();
  if (Object.keys(supportPlan).sort().join('\0') !== caseIds.join('\0') || Object.keys(applicabilityPlan).sort().join('\0') !== caseIds.join('\0')) fail('PREDECLARED_PLAN_CASE_SET_MISMATCH');
  for (const id of caseIds) {
    if (typeof supportPlan[id] !== 'boolean' || !isRecord(applicabilityPlan[id])) fail('PREDECLARED_PLAN_INVALID');
    for (const engine of EXTERNAL_METRIC_ENGINES) if (typeof applicabilityPlan[id][engine] !== 'boolean') fail('PREDECLARED_PLAN_INVALID');
  }
  const result = zeroResult();
  const reasons = new Map();

  for (const item of cases) {
    const counts = result.counts;
    counts.allInteractionCount += 1;
    if (item.wrongConfirmed) counts.wrongConfirmedCount += 1;

    if (!item.groundTruth.backendEffect) {
      counts.localUiOnlyCount += 1;
    } else {
      counts.backendAffectingCount += 1;
      if (item.supported) {
        counts.supportedBackendAffectingCount += 1;
        if (item.classification === 'FULLY_VERIFIED') counts.fullyVerifiedSupportedCount += 1;
        else if (item.classification === 'PARTIAL') counts.partialVerifiedCount += 1;
        else if (item.classification === 'UNVERIFIED') counts.unverifiedCount += 1;
        else if (item.classification === 'TRACE_STOPPED') counts.traceStoppedCount += 1;
      } else {
        counts.unsupportedCount += 1;
      }
    }

    for (const engine of EXTERNAL_METRIC_ENGINES) {
      const evidence = item.engines[engine];
      if (evidence.applicable) {
        const coverage = result.engineCoverage[engine];
        coverage.applicableCount += 1;
        if (evidence.verified) coverage.verifiedCount += 1;
      }
    }

    for (const code of item.reasonCodes) {
      let entry = reasons.get(code);
      if (!entry) {
        entry = { reasonCode: code, count: 0, caseIds: [] };
        reasons.set(code, entry);
      }
      entry.count += 1;
      if (entry.caseIds.length < 5) entry.caseIds.push(item.caseId);
    }
  }

  const counts = result.counts;
  counts.supportedCoveragePct = counts.supportedBackendAffectingCount === 0
    ? null
    : (counts.fullyVerifiedSupportedCount / counts.supportedBackendAffectingCount) * 100;
  for (const coverage of Object.values(result.engineCoverage)) {
    coverage.coveragePct = coverage.applicableCount === 0
      ? null
      : (coverage.verifiedCount / coverage.applicableCount) * 100;
  }
  result.reasonDistribution = [...reasons.values()].sort((a, b) => a.reasonCode.localeCompare(b.reasonCode));
  if (counts.wrongConfirmedCount > 0) {
    result.primaryOutcome = 'NO_GO_EXTERNAL_REPO_SOUNDNESS';
    result.stopForSoundness = true;
  }
  return result;
}
