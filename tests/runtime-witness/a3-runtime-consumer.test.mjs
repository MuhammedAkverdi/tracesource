import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { consumeA3RuntimeWitness, a3RuntimeConsumerStatus } from '../../pilot/runtime/a3-runtime-consumer.mjs';
import { classifyA3RuntimeFacts } from '../../pilot/runtime/a3-runtime-policy.mjs';

// Synthetic certified-host fixtures exercise policy, not native S2 certification.
// They do not count as UI_SOURCE claims or actual twin coverage.
function fixture() {
  const expected = { responseInstance: 1, renderInstance: 2, pageInstance: 3, segmentInstance: 4,
    nodeInstance: 5, documentInstance: 6, generation: 0, attempt: 7, snapshotInstance: 8, emitterInstance: 9,
    domRevision: 0, parserRange: { start: 10, length: 20 },
    source: { snapshotSha256: 'a'.repeat(64), candidateId: 'b'.repeat(64), sourceSha256: 'c'.repeat(64),
      compiledViewInstance: 11, candidateClass: 'LITERAL', regions: [{ start: 40, length: 12 }, { start: 80, length: 8 }] } };
  const facts = { ...structuredClone(expected), state: 'CONFIRMED', closed: true, fault: false,
    sourceClosure: 'CONFIRMED', outputLineage: 'CONFIRMED', parserLineage: 'CONFIRMED', helperLineage: 'CONFIRMED',
    nodeBinding: 'EXACT', candidateIds: [expected.source.candidateId], helpers: { state: 'COMPLETE', count: 0, executions: [] },
    ranges: [{ Start: 10, Length: 12, Occurrence: 12, Page: 3, Site: 13, Kind: 'Literal',
      Regions: [{ start: 40, length: 12, candidateId: expected.source.candidateId, sourceSha256: expected.source.sourceSha256 }] },
    { Start: 22, Length: 8, Occurrence: 14, Page: 3, Site: 15, Kind: 'Literal',
      Regions: [{ start: 80, length: 8, candidateId: expected.source.candidateId, sourceSha256: expected.source.sourceSha256 }] }] };
  return { expected, facts };
}
const policy = ({ facts, expected }) => classifyA3RuntimeFacts(facts, expected);
const rejected = (value, reason) => {
  assert.deepEqual(value, { usable: false, reason, classification: null });
};

test('production: absent/opaque receipts preserve S2 veto and replace no guards', () => {
  for (const receipt of [undefined, {}, { renderInstance: 2, nodeInstance: 5, generation: 0 }]) {
    const result = consumeA3RuntimeWitness({ receipt, expected: fixture().expected });
    assert.equal(result.state, 'UNVERIFIED');
    assert.equal(result.code, 'UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING');
    assert.deepEqual(result.guardReplacement, []);
    assert.equal(result.confirmedClaims, 0);
  }
});
for (const key of ['certified', 'state', 'facts', 'helpers', 'ranges', 'body'])
  test(`production: caller ${key} cannot promote a receipt or expose its data`, () => {
    const result = consumeA3RuntimeWitness({ receipt: { [key]: 'SYNTHETIC_CANARY' } });
    assert.equal(result.state, 'TRACE_STOPPED');
    assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
    assert.equal(result.confirmedClaims, 0);
    assert.deepEqual(result.guardReplacement, []);
    assert.ok(!JSON.stringify(result).includes('SYNTHETIC_CANARY'));
  });
test('production: forged edge preserves canonical stop', () => {
  assert.equal(consumeA3RuntimeWitness({ forgedEdge: true }).code, 'TRACE_STOPPED_RW_S2_UNPROVEN_EDGE');
});
test('production: diag environment does not enable honest consumer or G8', () => {
  const old = process.env.TRACE_DIAG_TREAT_OBSERVED_AS_CONFIRMED;
  try {
    process.env.TRACE_DIAG_TREAT_OBSERVED_AS_CONFIRMED = '1';
    const status = a3RuntimeConsumerStatus();
    assert.equal(status.productCapability, 'DISABLED');
    assert.equal(status.g8, 'UNVERIFIED_RW_S2_BUILD_CLOSURE_MISSING');
    assert.equal(status.parser, 'UNVERIFIED_RW_S2_DOM_BINDING_MISSING');
    assert.equal(status.liveSourceAuthority, 'UNVERIFIED_LIVE_SOURCE_SERVER_TEMPLATE_UNSUPPORTED');
    assert.equal(status.guardReplacements, 0);
  } finally {
    if (old === undefined) delete process.env.TRACE_DIAG_TREAT_OBSERVED_AS_CONFIRMED;
    else process.env.TRACE_DIAG_TREAT_OBSERVED_AS_CONFIRMED = old;
  }
});
test('policy only: complete literal subtree with no custom helper is LITERAL', () => {
  assert.deepEqual(policy(fixture()), { usable: true, reason: null, classification: 'LITERAL' });
});
for (const kind of ['Expression', 'TagHelper']) test(`policy only: ${kind} subtree is TRANSFORM`, () => {
  const value = fixture(); value.facts.ranges[0].Kind = kind;
  assert.equal(policy(value).classification, 'TRANSFORM');
});
test('policy only: custom helper execution makes unchanged-looking output TRANSFORM', () => {
  const value = fixture(); value.facts.helpers = { state: 'COMPLETE', count: 1, executions: [{ instance: 20, kind: 'CUSTOM' }] };
  assert.equal(policy(value).classification, 'TRANSFORM');
});
for (const candidateClass of ['TRANSFORM', 'DYNAMIC_ATTRIBUTE', 'PARSER_REPAIR'])
  test(`policy only: ${candidateClass} source cannot become LITERAL`, () => {
    const value = fixture(); value.expected.source.candidateClass = candidateClass;
    assert.equal(policy(value).classification, 'TRANSFORM');
  });

const negatives = [
  ['different render', value => value.facts.renderInstance++, 'A3_RUNTIME_RENDER_IDENTITY_MISMATCH'],
  ['different response', value => value.facts.responseInstance++, 'A3_RUNTIME_RENDER_IDENTITY_MISMATCH'],
  ['different document generation', value => value.facts.generation++, 'A3_RUNTIME_RENDER_IDENTITY_MISMATCH'],
  ['different attempt', value => value.facts.attempt++, 'A3_RUNTIME_RENDER_IDENTITY_MISMATCH'],
  ['missing element', value => delete value.facts.nodeInstance, 'A3_RUNTIME_RENDER_IDENTITY_MISMATCH'],
  ['partial element binding', value => value.facts.nodeBinding = 'PARTIAL', 'A3_RUNTIME_ELEMENT_MISSING'],
  ['DOM changed after render', value => value.expected.domRevision++, 'A3_RUNTIME_DOM_CHANGED'],
  ['partial helper set', value => value.facts.helpers.state = 'PARTIAL', 'A3_RUNTIME_HELPER_SET_INCOMPLETE'],
  ['omitted helper execution', value => value.facts.helpers.count = 1, 'A3_RUNTIME_HELPER_SET_INCOMPLETE'],
  ['duplicate helper', value => value.facts.helpers = { state: 'COMPLETE', count: 2, executions: [
    { instance: 20, kind: 'CUSTOM' }, { instance: 20, kind: 'CUSTOM' }] }, 'A3_RUNTIME_HELPER_SET_INCOMPLETE'],
  ['two views with identical output', value => value.facts.candidateIds.push('d'.repeat(64)), 'A3_RUNTIME_SOURCE_AMBIGUOUS'],
  ['identical output from foreign compiled view', value => value.facts.source.compiledViewInstance++, 'A3_RUNTIME_SOURCE_IDENTITY_MISMATCH'],
  ['source checksum drift', value => value.facts.source.sourceSha256 = 'd'.repeat(64), 'A3_RUNTIME_SOURCE_IDENTITY_MISMATCH'],
  ['snapshot drift', value => value.facts.source.snapshotSha256 = 'd'.repeat(64), 'A3_RUNTIME_SOURCE_IDENTITY_MISMATCH'],
  ['OBSERVED witness', value => value.facts.state = 'OBSERVED', 'A3_RUNTIME_WITNESS_UNCONFIRMED'],
  ['open render', value => value.facts.closed = false, 'A3_RUNTIME_RENDER_INCOMPLETE'],
  ['faulted render', value => value.facts.fault = true, 'A3_RUNTIME_RENDER_INCOMPLETE'],
  ['parser lineage missing', value => value.facts.parserLineage = 'UNVERIFIED', 'A3_RUNTIME_LINEAGE_MISSING'],
  ['source closure missing', value => value.facts.sourceClosure = 'UNVERIFIED', 'A3_RUNTIME_LINEAGE_MISSING'],
  ['output lineage missing', value => value.facts.outputLineage = 'UNVERIFIED', 'A3_RUNTIME_LINEAGE_MISSING'],
  ['helper lineage missing', value => value.facts.helperLineage = 'UNVERIFIED', 'A3_RUNTIME_LINEAGE_MISSING'],
  ['partial subtree', value => value.facts.ranges.pop(), 'A3_RUNTIME_OUTPUT_INCOMPLETE'],
  ['output gap', value => value.facts.ranges[1].Start++, 'A3_RUNTIME_OUTPUT_INCOMPLETE'],
  ['output overlap', value => value.facts.ranges[1].Start--, 'A3_RUNTIME_OUTPUT_INCOMPLETE'],
  ['foreign source region', value => value.facts.ranges[0].Regions[0].candidateId = 'd'.repeat(64), 'A3_RUNTIME_SOURCE_REGION_MISMATCH'],
  ['bounding source region', value => value.facts.ranges[0].Regions[0].length = 48, 'A3_RUNTIME_SOURCE_REGION_MISMATCH'],
  ['foreign page range', value => value.facts.ranges[0].Page++, 'A3_RUNTIME_OUTPUT_INCOMPLETE'],
  ['overlapping pinned source regions', value => value.expected.source.regions[1].start = 41, 'A3_RUNTIME_SOURCE_CONTEXT_INVALID']
];
for (const [name, mutate, reason] of negatives) test(`policy only negative: ${name}`, () => {
  const value = fixture(); mutate(value); rejected(policy(value), reason);
});
test('policy only: actual S2 v0 snapshot is not a certified node/helper/source witness', () => {
  const value = fixture(); value.facts = { RenderId: 2, Fault: false, Closed: true, Length: 20, Ranges: value.facts.ranges };
  rejected(policy(value), 'A3_RUNTIME_WITNESS_UNCONFIRMED');
});

test('host double only: consumer applies certified per-node decision, never a UI_SOURCE claim', async () => {
  // Ordinary repo test commands need no experimental flag. Isolate the host
  // double in a child process; production imports in this process stay genuine.
  if (!process.execArgv.includes('--experimental-test-module-mocks')) {
    const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--test',
      '--test-name-pattern=host double only:', fileURLToPath(import.meta.url)], { windowsHide: true, encoding: 'utf8' });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, child.stdout + child.stderr);
    return;
  }
  let witness;
  const host = mock.module('../../pilot/runtime/ui-source-claim-verifier.mjs', {
    namedExports: { verifyRuntimeRazorSubtreeWitness: () => witness }
  });
  try {
    const consumer = await import('../../pilot/runtime/a3-runtime-consumer.mjs?certified-host-test');
    for (const [name, mutate] of [['literal', () => {}], ['custom', value => {
      value.facts.helpers = { state: 'COMPLETE', count: 1, executions: [{ instance: 20, kind: 'CUSTOM' }] };
    }]]) {
      const value = fixture(); mutate(value); witness = { state: 'CONFIRMED', facts: value.facts };
      const result = consumer.consumeA3RuntimeWitness({ expected: value.expected });
      assert.equal(result.state, 'CONFIRMED');
      assert.equal(result.classification, name === 'literal' ? 'LITERAL' : 'TRANSFORM');
      assert.equal(result.confirmedClaims, 0);
      // Generation uncertainty is already folded into this real A3 guard.
      assert.deepEqual(result.guardReplacement, ['CUSTOM_TAG_HELPER_ASSEMBLY']);
    }
    for (const [, mutate, reason] of negatives) {
      const value = fixture(); mutate(value); witness = { state: 'CONFIRMED', facts: value.facts };
      const result = consumer.consumeA3RuntimeWitness({ expected: value.expected });
      assert.equal(result.state, 'UNVERIFIED'); assert.equal(result.code, reason);
      assert.deepEqual(result.guardReplacement, []); assert.equal(result.confirmedClaims, 0);
    }
  } finally { host.restore(); }
});
