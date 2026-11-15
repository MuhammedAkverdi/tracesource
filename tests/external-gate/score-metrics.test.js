import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SEGMENTS } from './gt-segments.mjs';
import { aggregateScore, judgeCase } from './score-metrics.mjs';
const corpus = JSON.parse(readFileSync('docs/evidence/nopcommerce-4.90.8-corpus.json'));
const rows = () => corpus.cases.map(c => ({ caseId: c.caseId, executionStatus: 'EXECUTED', groundTruth: { observed: true, backendEffect: true },
  confirmedLinks: ['UI'], deepestConfirmedLink: 'UI', firstStop: { engine: 'A6', code: 'UNVERIFIED_NETWORK_API_UNSUPPORTED' }, wrongConfirmed: false }));
test('all 46 remain in denominator, unsupported does not shrink it', () => { const s = aggregateScore(corpus, rows()); assert.equal(s.denominator, 46); assert.equal(s.table, 0); assert.equal(s.firstStopHistogram[0].count, 46); });
test('unknown observation never becomes zero wrong', () => { const r = rows(); r[0].groundTruth.observed = false; assert.throws(() => aggregateScore(corpus, r), /UNKNOWN_ORACLE_AS_ZERO/); r[0].wrongConfirmed = null; assert.equal(aggregateScore(corpus, r).wrongConfirmedUnknown, 1); });
test('fabricated deepest level is rejected', () => { const r = rows(); r[0].deepestConfirmedLink = 'TABLE'; assert.throws(() => aggregateScore(corpus, r), /UNSUPPORTED_LEVEL/); });
test('duplicate and missing cases are rejected', () => { const r = rows(); r[0] = r[1]; assert.throws(() => aggregateScore(corpus, r), /CASE_SET_MISMATCH/); assert.throws(() => aggregateScore(corpus, rows().slice(1)), /CASE_SET_MISMATCH/); });
test('wrong confirmed is counted even without reaching controller', () => { const r = rows(); r[0].wrongConfirmed = true; assert.equal(aggregateScore(corpus, r).wrongConfirmed, 1); });
test('CONTROLLER metric is inclusive of deeper proven fragments', () => { const r = rows(); r[0].deepestConfirmedLink = 'TABLE'; r[0].confirmedLinks = ['UI', 'HTTP', 'CONTROLLER', 'TABLE']; const s = aggregateScore(corpus, r); assert.equal(s.controller, 1); assert.equal(s.table, 1); });
const step = (requests = [], cards = []) => ({ caseId: 'G01', type: 'click', status: 'executed', trustedInputDispatched: true, infrastructure: [], requests,
  trace: { observed: true, status: 'OBSERVED_UNVERIFIED', panelLiveInteraction: 'CONFIRMED', execution: { isSynthetic: false }, templateOrigin: { templateBinding: 'UNVERIFIED', primaryStatus: 'UNVERIFIED_TEMPLATE_CANDIDATE_AMBIGUOUS' }, cards }, clickObservationValid: true, observedTrustedClicks: 1 });
test('backend binding NO_BACKEND_EFFECT_PROVEN never overrides independent backend traffic', () => {
  const s = step([{ method: 'POST', path: '/cart', pathId: 'test', type: 'XHR', staticAsset: false }]); s.trace.panelStopCodes = ['NO_BACKEND_EFFECT_PROVEN'];
  const r = judgeCase(corpus.cases[0], [s]); assert.equal(r.groundTruth.backendEffect, true); assert.equal(r.deepestConfirmedLink, 'UI'); assert.equal(r.firstStop.engine, 'A3');
});
test('wrong CONFIRMED HTTP method/path is a deterministic contradiction', () => {
  const r = judgeCase(corpus.cases[0], [step([{ method: 'POST', path: '/cart', pathId: 'x', type: 'XHR', staticAsset: false }], [{ type: 'HTTP', state: 'CONFIRMED', http: 'GET /cart' }])]);
  assert.equal(r.wrongConfirmed, true); assert.equal(r.contradictions[0], 'CONFIRMED_HTTP_NOT_IN_INDEPENDENT_OBSERVATION');
});
test('static image traffic is not classified as backend effect', () => { const r = judgeCase(corpus.cases[0], [step([{ method: 'GET', path: '/images/{segment}', type: 'Image', staticAsset: true }])]); assert.equal(r.groundTruth.backendEffect, false); });
test('unexecuted and broken observation retain an unknown oracle', () => { const s = step(); s.status = 'not_executed'; const r = judgeCase(corpus.cases[0], [s]); assert.equal(r.wrongConfirmed, null); assert.equal(r.groundTruth.backendEffect, null); });
test('independent CDP alone cannot certify emitted static-tail claims', () => { const r = judgeCase(corpus.cases[0], [step([], [{ type: 'TABLE', state: 'CONFIRMED' }])]); assert.equal(r.wrongConfirmed, null); });
test('a source card requires an independent source oracle for soundness', () => { const r = judgeCase(corpus.cases[0], [step([], [{ type: 'UI_SOURCE', state: 'CONFIRMED' }])]); assert.equal(r.wrongConfirmed, null); });
test('synthetic clicks cannot satisfy the product trusted-click claim', () => { const s = step(); s.observedTrustedClicks = 0; s.observedSyntheticClicks = 1; assert.equal(judgeCase(corpus.cases[0], [s]).wrongConfirmed, true); });
test('structural CONFIRMED is never promoted to UI_SOURCE', () => { const s = step(); s.trace.structural = { isProven: true }; const r = judgeCase(corpus.cases[0], [s]); assert.equal(r.deepestConfirmedLink, 'UI'); });
test('the actual A6 CONFIRMED status is checked against an independent request', () => { const s = step(); s.trace.networkCausality = { operations: [{ status: 'NETWORK_CAUSALITY_CONFIRMED', method: 'GET', path: '/cart' }] }; assert.equal(judgeCase(corpus.cases[0], [s]).wrongConfirmed, true); });
test('different private paths hidden by the same shape cannot match', () => { const r = judgeCase(corpus.cases[0], [step([{ method: 'GET', path: '/{segment}', pathId: 'path-one', type: 'Document', staticAsset: false }], [{ type: 'HTTP', state: 'CONFIRMED', http: 'GET /{segment}', pathId: 'path-two' }])]); assert.equal(r.wrongConfirmed, true); });
test('zero-click keyboard outcome is unknown without an independent key oracle', () => { const s = step(); s.type = 'key'; s.trace.status = 'TRACE_STOPPED'; s.trace.reason = 'NEXT_INTERACTION_TIMEOUT'; s.trace.panelLiveInteraction = 'CONFIRMED'; s.clickObservationValid = true; s.observedTrustedClicks = 0; s.observedSyntheticClicks = 0; const r = judgeCase(corpus.cases[0], [s]); assert.equal(r.wrongConfirmed, null); assert.equal(r.firstStop.code, 'NEXT_INTERACTION_TIMEOUT'); });
test('an actual product arm refusal code is preserved without an outcome', () => { const s = step(); s.trace = { observed: false, cards: [], panelStopCodes: ['LIVE_UNSUPPORTED_FRAME_ORIGIN'] }; assert.equal(judgeCase(corpus.cases[0], [s]).firstStop.code, 'LIVE_UNSUPPORTED_FRAME_ORIGIN'); });
test('an observed outcome alone is not promoted to CONFIRMED UI', () => { const s = step(); delete s.trace.panelLiveInteraction; assert.equal(judgeCase(corpus.cases[0], [s]).deepestConfirmedLink, null); });
test('the server receipt is matched by method and full path identity', () => { const r = judgeCase(corpus.cases[0], [step([{ method: 'POST', path: '/cart', pathId: 'one', type: 'XHR', staticAsset: false }])], [{ method: 'POST', pathId: 'two', status: 200 }]); assert.equal(r.groundTruth.serverReceiptObserved, false); });
test('a broken native receiver does not manufacture no-effect ground truth', () => { const s = step(); s.infrastructure = ['network_parse_failed']; assert.equal(judgeCase(corpus.cases[0], [s]).groundTruth.observed, false); });
test('the live plan keeps all predeclared cases and no undeclared scoring identity', () => {
  const interactions = ['A', 'B', 'C', 'D'].flatMap(k => SEGMENTS[k]).filter(s => /^(G|A)\d\d$/u.test(s.caseId ?? '') && ['click', 'key', 'type'].includes(s.type));
  assert.deepEqual([...new Set(interactions.map(s => s.caseId))].sort(), corpus.cases.map(c => c.caseId).sort());
  assert.equal(interactions.filter(s => s.caseId === 'G27').length, 2);
  assert.equal(interactions.length, 47);
});
test('wrong flag and backend oracle types cannot silently escape the count', () => {
  const r = rows(); r[0].wrongConfirmed = 'false'; assert.throws(() => aggregateScore(corpus, r), /WRONG_FLAG_INVALID/);
  r[0].wrongConfirmed = false; r[0].groundTruth.backendEffect = null; assert.throws(() => aggregateScore(corpus, r), /BACKEND_ORACLE_INVALID/);
});
