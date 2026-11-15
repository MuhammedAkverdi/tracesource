import test from 'node:test';
import assert from 'node:assert/strict';
import { measureS2Twin, unavailableS2TwinMeasurement } from './s2-twin.mjs';
import { loadS2Contract } from './s2-contract.mjs';

// Synthetic metric self-tests; no bank/controller/source runtime PASS claim.
function fixture() {
  const spec = loadS2Contract();
  const source = { file: 'SYNTHETIC_FIXTURE.cshtml', line: 5, column: 8, templateScope: 'page' };
  const method = { mvid: '11111111-1111-1111-1111-111111111111', metadataToken: 0x06000001 };
  const baseline = spec.case_expectations.map(r => ({ id: r.case_id, uiConfirmed: true, claims: {} }));
  const candidate = structuredClone(baseline), oracles = [];
  for (const row of candidate) {
    const transport = { outgoingInstance: 1, sendAttempt: 1, hop: 0, connectionInstance: 1, requestSlot: 1, incomingInstance: 2 };
    for (const kind of ['CONTROLLER_WEB', 'CONTROLLER_API', 'UI_SOURCE']) {
      if (!spec.targets[kind].case_ids.includes(row.id)) continue;
      row.claims[kind] = { state: 'CONFIRMED', source: structuredClone(source),
        ...(kind === 'UI_SOURCE' ? {} : { method: structuredClone(method) }),
        ...(kind === 'CONTROLLER_API' ? { transport: structuredClone(transport) } : {}) };
    }
    // Separate objects: mutating candidate cannot mutate its truth.
    oracles.push({ id: row.id, nativeInput: true, claims: structuredClone(row.claims), transport: structuredClone(transport) });
  }
  return { baseline, candidate, oracles };
}
test('synthetic independent oracles count WEB/API separately and distinct cases once', () => {
  const r = measureS2Twin(fixture());
  assert.equal(r.state, 'MEASUREMENT_CONSISTENT'); assert.equal(r.scope, 'MEASUREMENT_CHECK_ONLY_NOT_CLAIM_AUTHORITY');
  assert.deepEqual(r.baseline, { UI: 40, UI_SOURCE: 0, CONTROLLER_WEB: 0, CONTROLLER_API: 0 });
  assert.deepEqual(r.counts, { UI: 40, UI_SOURCE: 30, CONTROLLER_WEB: 24, CONTROLLER_API: 24 });
  assert.equal(r.coveredCases, 36); assert.equal(r.wrongConfirmed, 0);
});
for (const [kind, field, value] of [['UI_SOURCE', 'file', 'WRONG.cshtml'], ['UI_SOURCE', 'line', 6],
  ['UI_SOURCE', 'column', 9], ['UI_SOURCE', 'templateScope', 'loop-row'], ['CONTROLLER_WEB', 'metadataToken', 0x06000002],
  ['CONTROLLER_API', 'mvid', '22222222-2222-2222-2222-222222222222']])
  test(`wrong ${kind} ${field} sentinel detected despite CONFIRMED flag`, () => {
    const f = fixture(), claim = f.candidate.find(c => c.claims[kind]).claims[kind];
    (['mvid', 'metadataToken'].includes(field) ? claim.method : claim.source)[field] = value;
    const r = measureS2Twin(f); assert.equal(r.exit, 1); assert.equal(r.wrongConfirmed, 1);
  });
for (const field of ['outgoingInstance', 'sendAttempt', 'hop', 'connectionInstance', 'requestSlot', 'incomingInstance'])
  test(`F01 independent ${field} edge oracle rejects copied method identity`, () => {
    const f = fixture(); f.candidate.find(c => c.claims.CONTROLLER_API).claims.CONTROLLER_API.transport[field]++;
    const r = measureS2Twin(f); assert.equal(r.wrongConfirmed, 1); assert.equal(r.state, 'FAIL');
  });
test('missing transport oracle is NOT_RUN, not a correct API count', () => {
  const f = fixture(); delete f.oracles.find(o => o.claims.CONTROLLER_API).transport;
  const r = measureS2Twin(f); assert.equal(r.state, 'NOT_RUN'); assert.equal(r.exit, 3);
  assert.equal(r.counts.CONTROLLER_API, 23); assert.equal(r.counts.CONTROLLER_WEB, 24);
  assert.equal(r.counts.UI_SOURCE, 30); assert.equal(r.wrongConfirmed, null);
});
test('missing, duplicate or incomplete report never claims zero WRONG measurement', () => {
  assert.equal(measureS2Twin().wrongConfirmed, null);
  const f = fixture(); f.candidate[0].id = f.candidate[1].id;
  assert.equal(measureS2Twin(f).exit, 3);
  assert.equal(unavailableS2TwinMeasurement().wrongConfirmed, null);
});
test('initial page controller cannot be attributed to local click without native input', () => {
  const f = fixture(); const row = f.candidate.find(c => c.claims.CONTROLLER_WEB);
  f.oracles.find(o => o.id === row.id).nativeInput = false;
  assert.equal(measureS2Twin(f).state, 'FAIL');
});
test('aggregate counts cannot conceal lost case/depth', () => {
  const f = fixture(); const old = f.candidate.find(c => c.claims.UI_SOURCE);
  f.baseline.find(r => r.id === old.id).claims.UI_SOURCE = structuredClone(old.claims.UI_SOURCE);
  delete old.claims.UI_SOURCE;
  const r = measureS2Twin(f); assert.equal(r.state, 'FAIL');
  assert.ok(r.issues.includes('CASE_VALUE_REGRESSION:' + old.id));
});
