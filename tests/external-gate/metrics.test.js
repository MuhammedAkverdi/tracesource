import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateExternalMetrics, EXTERNAL_METRIC_ENGINES } from './metrics.mjs';

const engineEvidence = (applicable = false, verified = null) => Object.fromEntries(
  EXTERNAL_METRIC_ENGINES.map(engine => [engine, { applicable, verified }]),
);

const completed = (cases, { supportPlan: supportOverrides, applicabilityPlan: applicabilityOverrides } = {}) => {
  const supportPlan = Object.fromEntries(cases.map(item => [item.caseId, item.supported]));
  Object.assign(supportPlan, supportOverrides);
  const applicabilityPlan = Object.fromEntries(cases.map(item => [
    item.caseId,
    Object.fromEntries(EXTERNAL_METRIC_ENGINES.map(engine => [engine, item.engines[engine].applicable])),
  ]));
  if (applicabilityOverrides) Object.assign(applicabilityPlan, applicabilityOverrides);
  return aggregateExternalMetrics({ measurementState: 'COMPLETED', cases, supportPlan, applicabilityPlan });
};

const backendCase = (overrides = {}) => ({
  caseId: 'case-1',
  executionStatus: 'EXECUTED',
  trusted: true,
  groundTruth: { observed: true, backendEffect: true },
  supported: true,
  classification: 'FULLY_VERIFIED',
  wrongConfirmed: false,
  reasonCodes: [],
  engines: engineEvidence(true, true),
  ...overrides,
});

test('counts trusted outcomes and engine denominators independently', () => {
  const result = completed([
    backendCase({ caseId: 'full' }),
    backendCase({ caseId: 'partial', classification: 'PARTIAL', reasonCodes: ['A5_DOM_GAP'], engines: engineEvidence(true, false) }),
    backendCase({ caseId: 'unsupported', supported: false, classification: 'UNSUPPORTED', reasonCodes: ['FROZEN_SCOPE_UNSUPPORTED'], engines: engineEvidence(false, null) }),
    {
      caseId: 'local', executionStatus: 'EXECUTED', trusted: true,
      groundTruth: { observed: true, backendEffect: false }, supported: false,
      classification: 'LOCAL_UI_ONLY', wrongConfirmed: false, reasonCodes: [], engines: engineEvidence(false, null),
    },
  ]);
  assert.deepEqual(result.counts, {
    allInteractionCount: 4,
    backendAffectingCount: 3,
    supportedBackendAffectingCount: 2,
    fullyVerifiedSupportedCount: 1,
    partialVerifiedCount: 1,
    unverifiedCount: 0,
    traceStoppedCount: 0,
    localUiOnlyCount: 1,
    unsupportedCount: 1,
    wrongConfirmedCount: 0,
    supportedCoveragePct: 50,
  });
  assert.equal(result.engineCoverage.A5.applicableCount, 2);
  assert.equal(result.engineCoverage.A5.verifiedCount, 1);
  assert.equal(result.engineCoverage.A5.coveragePct, 50);
  assert.equal(result.engineCoverage.A6.applicableCount, 2);
});

test('unexecuted corpus has null measurements rather than fabricated zero coverage', () => {
  const result = aggregateExternalMetrics({ measurementState: 'UNEXECUTED', cases: [{ caseId: 'planned-1' }] });
  assert.equal(result.primaryOutcome, 'NOT_MEASURED');
  assert.equal(result.counts.allInteractionCount, null);
  assert.equal(result.counts.supportedCoveragePct, null);
  assert.equal(result.engineCoverage, null);
  assert.equal(result.reasonDistribution, null);
});

test('zero denominator remains null and distinct exact reasons retain bounded case samples', () => {
  const cases = Array.from({ length: 7 }, (_, index) => backendCase({
    caseId: `stop-${index}`,
    classification: 'TRACE_STOPPED',
    reasonCodes: ['HTTP_CONTROLLER_LINK_UNVERIFIED'],
    engines: engineEvidence(false, null),
  }));
  const result = completed(cases);
  assert.equal(result.counts.supportedCoveragePct, 0);
  assert.equal(result.engineCoverage.A3.coveragePct, null);
  assert.deepEqual(result.reasonDistribution, [{
    reasonCode: 'HTTP_CONTROLLER_LINK_UNVERIFIED', count: 7,
    caseIds: ['stop-0', 'stop-1', 'stop-2', 'stop-3', 'stop-4'],
  }]);
});

test('wrong confirmed stops the primary outcome regardless of coverage', () => {
  const result = completed([backendCase({ wrongConfirmed: true })]);
  assert.equal(result.primaryOutcome, 'NO_GO_EXTERNAL_REPO_SOUNDNESS');
  assert.equal(result.stopForSoundness, true);
  assert.equal(result.counts.wrongConfirmedCount, 1);
});

test('does not let failed TRACE results retroactively lower frozen supported scope', () => {
  const result = completed([
    backendCase({ classification: 'UNVERIFIED', reasonCodes: ['A8_SOURCE_UNVERIFIED'] }),
  ]);
  assert.equal(result.counts.supportedBackendAffectingCount, 1);
  assert.equal(result.counts.unverifiedCount, 1);
  assert.equal(result.counts.unsupportedCount, 0);
});

test('keeps unverified, stopped, and unsupported categories distinct', () => {
  const result = completed([
    backendCase({ caseId: 'u', classification: 'UNVERIFIED', reasonCodes: ['A8_SOURCE_UNVERIFIED'] }),
    backendCase({ caseId: 's', classification: 'TRACE_STOPPED', reasonCodes: ['HTTP_CONTROLLER_LINK_UNVERIFIED'] }),
    backendCase({ caseId: 'x', supported: false, classification: 'UNSUPPORTED', reasonCodes: ['FROZEN_SCOPE_UNSUPPORTED'] }),
  ]);
  assert.equal(result.counts.unverifiedCount, 1);
  assert.equal(result.counts.traceStoppedCount, 1);
  assert.equal(result.counts.unsupportedCount, 1);
  assert.equal(result.counts.supportedBackendAffectingCount, 2);
});

test('rejects duplicate IDs, incomplete ground truth, unknown statuses, and wrong bool types', () => {
  assert.throws(() => completed([backendCase(), backendCase()]), /METRICS_INVALID_DUPLICATE_CASE_ID/u);
  assert.throws(() => completed([backendCase({ groundTruth: { observed: true } })]), /METRICS_INVALID_GROUND_TRUTH_INCOMPLETE/u);
  assert.throws(() => completed([backendCase({ classification: 'MAYBE' })]), /METRICS_INVALID_CLASSIFICATION_INVALID/u);
  assert.throws(() => completed([backendCase({ wrongConfirmed: 0 })]), /METRICS_INVALID_WRONG_CONFIRMED_INVALID/u);
});

test('local UI classification requires positive observed no-effect ground truth', () => {
  const local = {
    caseId: 'local', executionStatus: 'EXECUTED', trusted: true,
    groundTruth: { observed: true, backendEffect: false }, supported: false,
    classification: 'LOCAL_UI_ONLY', wrongConfirmed: false, reasonCodes: [], engines: engineEvidence(false, null),
  };
  assert.equal(completed([local]).counts.localUiOnlyCount, 1);
  assert.throws(() => completed([{ ...local, groundTruth: { observed: false, backendEffect: false } }]), /METRICS_INVALID_GROUND_TRUTH_INCOMPLETE/u);
  assert.throws(() => completed([{ ...local, groundTruth: { observed: true, backendEffect: true } }]), /METRICS_INVALID_LOCAL_UI_CLASSIFICATION_INVALID/u);
});

test('requires predeclared supported disposition and applicable engine verdicts', () => {
  assert.throws(() => completed([backendCase()], { supportPlan: { 'case-1': false } }), /METRICS_INVALID_SUPPORT_PLAN_MISMATCH/u);
  assert.throws(() => completed([backendCase({ engines: { ...engineEvidence(true, true), A3: { applicable: true, verified: null } } })]), /METRICS_INVALID_ENGINE_VERIFICATION_INCOMPLETE/u);
  assert.throws(() => completed([backendCase({ engines: { ...engineEvidence(true, true), A3: { applicable: false, verified: false } } })]), /METRICS_INVALID_ENGINE_NOT_APPLICABLE_HAS_VERDICT/u);
  assert.throws(() => completed([backendCase()], { applicabilityPlan: { 'case-1': { ...Object.fromEntries(EXTERNAL_METRIC_ENGINES.map(engine => [engine, true])), A3: false } } }), /METRICS_INVALID_ENGINE_APPLICABILITY_PLAN_MISMATCH/u);
  assert.throws(() => completed([backendCase()], { applicabilityPlan: { 'case-1': { A3: true } } }), /METRICS_INVALID_ENGINE_APPLICABILITY_REQUIRED/u);
});

test('rejects incomplete execution and refuses an empty completed corpus', () => {
  assert.throws(() => completed([backendCase({ executionStatus: 'UNEXECUTED' })]), /METRICS_INVALID_EXECUTION_INCOMPLETE/u);
  assert.throws(() => completed([]), /METRICS_INVALID_CASES_REQUIRED/u);
});

test('returns only aggregated allowlisted values, not case descriptions', () => {
  const result = completed([backendCase({ page: 'synthetic page', actionDescription: 'synthetic action' })]);
  assert.equal(JSON.stringify(result).includes('synthetic page'), false);
  assert.equal(JSON.stringify(result).includes('synthetic action'), false);
  assert.deepEqual(Object.keys(result.counts), [
    'allInteractionCount', 'backendAffectingCount', 'supportedBackendAffectingCount',
    'fullyVerifiedSupportedCount', 'partialVerifiedCount', 'unverifiedCount',
    'traceStoppedCount', 'localUiOnlyCount', 'unsupportedCount', 'wrongConfirmedCount',
    'supportedCoveragePct',
  ]);
});
