import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureTwin } from './s1-twin.mjs';

function fixture() {
  const metadata = [{ mvid: 'web', pages: [{ identity: '/Views/Test.cshtml', metadataToken: 1 }],
    methods: [{ type: 'Bank.TestController', name: 'Index', metadataToken: 2 }, { type: 'Bank.IBankApi', name: 'Get', metadataToken: 3 }] },
  { mvid: 'api', pages: [], methods: [{ type: 'Bank.TestController', name: 'Get', metadataToken: 4 }] }];
  const corpus = Array.from({ length: 40 }, (_, i) => ({ id: `BT2-${String(i + 1).padStart(3, '0')}`,
    expectedEndpoint: i < 16 ? 'YEREL_UI' : 'GET /api/test', expectedChain: [
      'WebController | TestController.Index', 'Refit | IBankApi.Get', 'ApiController | TestController.Get'] }));
  const cases = corpus.map((c, i) => ({ id: c.id, pageTraceId: 'page-' + i, interactionTraceId: 'input-' + i, browserInput: i !== 20 && i !== 27 }));
  const gt = corpus.map(c => ({ id: c.id, file: 'src/Web/Views/Test.cshtml' }));
  const renders = cases.map(c => ({ traceId: c.pageTraceId, pages: [{ pageMvid: 'web', pageToken: 1 }] }));
  const observations = cases.filter((c, i) => i >= 16 && c.browserInput).map(c => ({ state: 'OBSERVED', confirmedClaims: 0, uiRoot: null,
    nodes: [{ traceId: c.interactionTraceId, mvid: 'web', metadataToken: 2 }, { mvid: 'web', metadataToken: 3 }, { mvid: 'api', metadataToken: 4 }] }));
  return { corpus, gt, cases, observations, renders, metadata };
}
test('value count and corpus parser mismatch stay separate; all mismatches are reported', () => {
  const f = fixture(); f.observations[0].nodes[1].metadataToken = 99; f.observations[1].nodes[2].metadataToken = 99;
  const result = measureTwin(f);
  assert.deepEqual(result.counts, { render: 40, webApi: 22, corpusApiMatch: 20, localUi: 16, browserInput: 38 });
  assert.equal(result.valueState, 'PASS'); assert.equal(result.state, 'FAIL'); assert.equal(result.officialVerifyExit, 1);
  assert.equal(result.issues.filter(i => i.startsWith('EXPECTED_ACTION_OR_REFIT_MISMATCH')).length, 2);
  assert.equal(result.confirmedClaims, 0); assert.equal(result.wrongConfirmed, 0);
});
test('initial page trace cannot lend a backend edge to local UI or failed input', () => {
  const f = fixture(); f.observations.push({ ...f.observations[0], nodes: [{ ...f.observations[0].nodes[0], traceId: f.cases[0].pageTraceId }, ...f.observations[0].nodes.slice(1)] });
  assert.equal(measureTwin(f).state, 'PASS');
  f.observations.push({ ...f.observations[0], nodes: [{ ...f.observations[0].nodes[0], traceId: f.cases[0].interactionTraceId }, ...f.observations[0].nodes.slice(1)] });
  f.observations.push({ ...f.observations[0], nodes: [{ ...f.observations[0].nodes[0], traceId: f.cases[20].interactionTraceId }, ...f.observations[0].nodes.slice(1)] });
  const r = measureTwin(f);
  assert.ok(r.issues.includes('LOCAL_UI_MUST_NOT_USE_PAGE_LOAD_BACKEND:BT2-001'));
  assert.ok(r.issues.includes('FAILED_INPUT_HAS_EDGE:BT2-021')); assert.equal(r.counts.webApi, 22);
});
test('missing render, duplicate driver case and a promoted claim fail the gate', () => {
  const f = fixture(); f.renders.pop(); f.cases[0].id = f.cases[1].id;
  f.observations[0].confirmedClaims = 1;
  const r = measureTwin(f);
  assert.equal(r.state, 'FAIL'); assert.equal(r.valueState, 'FAIL'); assert.equal(r.wrongConfirmed, 1);
  assert.ok(r.issues.includes('CASE_COUNT')); assert.ok(r.issues.includes('GT_PAGE_RENDER_MISSING:BT2-040'));
  assert.ok(r.issues.includes('PROMOTION_FORBIDDEN'));
});
