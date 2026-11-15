import test from 'node:test';
import assert from 'node:assert/strict';
import { loadS2Contract, validateS2Contract, planS2RuntimeContract } from './s2-contract.mjs';
import { runtimeWitnessS2Capabilities, requireS2Capability } from '../../pilot/runtime/runtime-witness-s2-capabilities.mjs';
import { verifyRuntimeUiSourceReceipt, verifyRuntimeRazorSubtreeWitness } from '../../pilot/runtime/ui-source-claim-verifier.mjs';

// CONTRACT_INVENTORY_ONLY. These tests verify explicit NOT_RUN handling, NOT
// execution of the declared native/runtime attacks. All 111 runtime cases remain
// non-PASS until actual collectors and clean controls exist.
const fixture = loadS2Contract();
const plan = planS2RuntimeContract(fixture);

test('A3 subtree seam does not turn physical Razor observations into source authority', () => {
  for (const receipt of [undefined, {}, { emitterInstance: 1, pageInstance: 2, segmentInstance: 3 }]) {
    const result = verifyRuntimeRazorSubtreeWitness({ receipt });
    assert.equal(result.state, 'UNVERIFIED');
    assert.equal(result.gate, 'S2_GE_EMITTER');
    assert.equal(result.code, 'UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING');
    assert.equal(result.confirmedClaims, 0);
  }
});
for (const key of ['body', 'payloadHash', 'nativeEvents', 'sourceSpan', 'methodToken', 'subtreeComplete', 'certified'])
  test(`A3 subtree ${key} cannot bypass host-only lineage`, () => {
    const result = verifyRuntimeRazorSubtreeWitness({ receipt: { [key]: 'SYNTHETIC_SUBTREE_CANARY' } });
    assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
    assert.equal(result.confirmedClaims, 0);
    assert.ok(!JSON.stringify(result).includes('SYNTHETIC_SUBTREE_CANARY'));
  });
test('A3 subtree forged source edge preserves canonical rejection', () => {
  const result = verifyRuntimeRazorSubtreeWitness({ forgedEdge: true });
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_UNPROVEN_EDGE');
  assert.equal(result.gate, 'S2_GK_COMPOSITION');
  assert.equal(result.confirmedClaims, 0);
});
test('pinned contract has 79 attacks, 24 positives and eight preservation controls', () => {
  assert.equal(validateS2Contract(fixture).state, 'CONTRACT_VALID');
  assert.deepEqual(plan.counts, { attacks: 79, positive: 24, negativePreservation: 8, pass: 0, notRun: 111 });
  assert.equal(plan.exit, 3); assert.equal(plan.wrongConfirmed, null);
});
for (const row of plan.cases) test(`CONTRACT_INVENTORY_ONLY ${row.id} cannot pass without actual collectors`, () => {
  assert.equal(row.state, 'NOT_RUN'); assert.equal(row.confirmedClaims, 0);
  assert.match(row.code, /^UNVERIFIED_RW_S2_/u);
  if (row.kind === 'ATTACK') {
    const declared = fixture.attacks.find(a => a.id === row.id);
    assert.ok(fixture.positive_controls.some(p => p.id === declared.clean_control));
    assert.ok(Object.hasOwn(fixture.gates, declared.reject_gate));
  }
});
test('duplicate/missing attacks fail contract validation', () => {
  const f = structuredClone(fixture); f.attacks[0].id = f.attacks[1].id;
  assert.equal(planS2RuntimeContract(f).state, 'FAIL');
  f.attacks.pop(); assert.equal(planS2RuntimeContract(f).exit, 1);
});
for (const alias of ['FORBIDDEN_WITNESS_FIELD', 'FORGED_UI_SOURCE_EDGE']) {
  test(`F02 ${alias} canonical aliases are exact`, () => {
    const f = structuredClone(fixture);
    f.attacks.find(a => a.reject_contract === alias).expected.code = 'TRACE_STOPPED_RW_S2_CHANGED';
    assert.ok(validateS2Contract(f).errors.includes('RW_S2_CONTRACT_REJECT_ALIAS'));
  });
}
test('changed corpus or source GT pins are not silently accepted', () => {
  const f = structuredClone(fixture); f.input_pins.corpus.sha256 = '0'.repeat(64);
  assert.ok(validateS2Contract(f).errors.includes('RW_S2_CONTRACT_INPUT_PIN'));
});
test('S1 runtime capability and caller booleans cannot enable S2 collectors', () => {
  for (const c of runtimeWitnessS2Capabilities()) {
    assert.equal(c.state, 'UNVERIFIED'); assert.equal(c.confirmedClaims, 0);
    assert.deepEqual(requireS2Capability(c.name, { supported: true, certified: true, clr: 9 }),
      requireS2Capability(c.name));
  }
  assert.equal(requireS2Capability('toString').code, 'UNVERIFIED_RW_S2_CAPABILITY_UNKNOWN');
});
test('missing and certificate-shaped G8 receipt stay unverified', () => {
  for (const receipt of [undefined, {}, { responseInstance: 1, renderInstance: 1, pageInstance: 1,
    segmentInstance: 1, nodeInstance: 1, documentInstance: 1, generation: 1, attempt: 1,
    snapshotInstance: 1, emitterInstance: 1 }]) {
    const r = verifyRuntimeUiSourceReceipt({ receipt });
    assert.equal(r.code, 'UNVERIFIED_RW_S2_DOM_BINDING_MISSING'); assert.equal(r.confirmedClaims, 0);
  }
});
for (const key of ['body', 'header', 'cookie', 'token', 'pii', 'payloadHash', 'payloadHmac', 'url', 'pageMvid'])
  test(`G8 ${key} rejected without retaining synthetic value`, () => {
    const r = verifyRuntimeUiSourceReceipt({ receipt: { [key]: 'SYNTHETIC_PRIVACY_CANARY' } });
    assert.equal(r.state, 'TRACE_STOPPED'); assert.equal(r.code, fixture.reject_contracts.FORBIDDEN_WITNESS_FIELD.code);
    assert.equal(r.gate, fixture.reject_contracts.FORBIDDEN_WITNESS_FIELD.reject_gate);
    assert.equal(r.scope, fixture.reject_contracts.FORBIDDEN_WITNESS_FIELD.rejection_scope);
    assert.equal(JSON.stringify(r).includes('SYNTHETIC_PRIVACY_CANARY'), false);
  });
test('forged source edge fails at claim scope; does not return a controller decision', () => {
  const r = verifyRuntimeUiSourceReceipt({ forgedEdge: true });
  assert.equal(r.code, fixture.reject_contracts.FORGED_UI_SOURCE_EDGE.code);
  assert.equal(r.gate, fixture.reject_contracts.FORGED_UI_SOURCE_EDGE.reject_gate);
  assert.equal(r.scope, fixture.reject_contracts.FORGED_UI_SOURCE_EDGE.rejection_scope); assert.equal('controller' in r, false);
});
test('nested forbidden data cannot hide under an opaque receipt ID', () => {
  assert.equal(verifyRuntimeUiSourceReceipt({ receipt: { nodeInstance: { body: 'SYNTHETIC_PRIVACY_CANARY' } } }).code,
    fixture.reject_contracts.FORBIDDEN_WITNESS_FIELD.code);
});
for (const value of ['SYNTHETIC_PRIVACY_CANARY', -1, null, false, 1.5, Number.MAX_SAFE_INTEGER + 1])
  test(`opaque receipt scalar rejects invalid type ${typeof value}`, () => {
    assert.equal(verifyRuntimeUiSourceReceipt({ receipt: { nodeInstance: value } }).code,
      'TRACE_STOPPED_RW_S2_INVALID_WITNESS_TYPE');
  });
