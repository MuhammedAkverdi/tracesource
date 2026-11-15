import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Actual independently maintained A3 consumer, read-only. No policy double,
// module mock, enable switch or fabricated host-certified facts.
const a3 = process.env.TRACE_G8_A3_WORKTREE ? resolve(process.env.TRACE_G8_A3_WORKTREE) : null;
const pinned = 'a7d82472bd6c9ad5e233ffc67062c59fc50fe169';
const external = { skip: a3 ? false : 'G8_A3_EXTERNAL_FIXTURE_NOT_CONFIGURED' };
let consumeA3RuntimeWitness, a3RuntimeConsumerStatus;
if (a3) {
  assert.equal(execFileSync('git', ['-C', a3, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), pinned, 'A3_CANDIDATE_CHANGED');
  assert.equal(execFileSync('git', ['-C', a3, 'status', '--porcelain'], { encoding: 'utf8' }).trim(), '', 'A3_DIRTY_CANDIDATE');
  ({ consumeA3RuntimeWitness, a3RuntimeConsumerStatus } = await import(pathToFileURL(resolve(a3, 'pilot/runtime/a3-runtime-consumer.mjs'))));
}

for (const [name, receipt] of [
  ['literal', { renderInstance: 1, pageInstance: 2, emitterInstance: 3 }],
  ['helper', { renderInstance: 1, pageInstance: 2, emitterInstance: 4, segmentInstance: 5 }],
  ['same-view-second-render', { renderInstance: 6, pageInstance: 7, emitterInstance: 8 }],
]) test(`actual A3: ${name} observation cannot replace missing byte/parser/source proof`, external, () => {
  const result = consumeA3RuntimeWitness({ receipt });
  assert.equal(result.state, 'UNVERIFIED');
  assert.equal(result.code, 'UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING');
  assert.equal(result.classification, null);
  assert.deepEqual(result.guardReplacement, []);
  assert.equal(result.confirmedClaims, 0);
});
test('actual A3: helper/checksum metadata is not caller certificate ingress', external, () => {
  for (const key of ['CompiledView', 'SourceChecksum', 'Executions', 'Regions', 'helperLineage']) {
    const result = consumeA3RuntimeWitness({ receipt: { [key]: 'SYNTHETIC_G8_CANARY' } });
    assert.equal(result.state, 'TRACE_STOPPED');
    assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
    assert.equal(result.confirmedClaims, 0);
    assert.ok(!JSON.stringify(result).includes('SYNTHETIC_G8_CANARY'));
  }
});
test('actual A3: forged UI_SOURCE edge stops and replaces no guard', external, () => {
  const result = consumeA3RuntimeWitness({ forgedEdge: true });
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_UNPROVEN_EDGE');
  assert.equal(result.confirmedClaims, 0);
  assert.deepEqual(result.guardReplacement, []);
});
test('actual A3: source and consumed parser blockers remain explicit', external, () => {
  const status = a3RuntimeConsumerStatus();
  assert.equal(status.g8, 'UNVERIFIED_RW_S2_BUILD_CLOSURE_MISSING');
  assert.equal(status.parser, 'UNVERIFIED_RW_S2_DOM_BINDING_MISSING');
  assert.equal(status.liveSourceAuthority, 'UNVERIFIED_LIVE_SOURCE_SERVER_TEMPLATE_UNSUPPORTED');
  assert.equal(status.productCapability, 'DISABLED');
  assert.equal(status.guardReplacements, 0);
});

test('actual A3: complete opaque reference still stops before the classification policy', external, () => {
  const receipt = Object.fromEntries(['responseInstance', 'renderInstance', 'pageInstance', 'segmentInstance',
    'nodeInstance', 'documentInstance', 'attempt', 'snapshotInstance', 'emitterInstance'].map((key, i) => [key, i + 1]));
  receipt.generation = 0;
  const result = consumeA3RuntimeWitness({ receipt });
  assert.equal(result.state, 'UNVERIFIED');
  assert.equal(result.code, 'UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING');
  assert.equal(result.classification, null);
  assert.equal(result.confirmedClaims, 0);
  assert.deepEqual(result.guardReplacement, []);
});

test('actual A3: immutable helper output delta does not authenticate a host certificate', external, () => {
  const result = consumeA3RuntimeWitness({ receipt: { renderInstance: 1, OutputDelta: {
    ChangedSlots: 31, UnknownSlots: 0, AttributesChanged: true, AttributesUnknown: false,
  }, MutationCoverage: 'IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY' } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.deepEqual(result.guardReplacement, []);
});

test('actual A3: actual MVC tree and managed response write are not host parser ingress', external, () => {
  for (const receipt of [
    { renderInstance: 1, SinkProfile: 'OWNED_ACTUAL_MVC_BUFFER_TREE_UTF8', ByteLength: 128 },
    { responseInstance: 2, State: 'OBSERVED', SourceByteLength: 128, Completed: true },
  ]) {
    const result = consumeA3RuntimeWitness({ receipt });
    assert.equal(result.state, 'TRACE_STOPPED');
    assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
    assert.equal(result.confirmedClaims, 0);
    assert.deepEqual(result.guardReplacement, []);
  }
});

test('actual A3: client byte equality and parser-shaped assertions cannot establish raw node authority', external, () => {
  const result = consumeA3RuntimeWitness({ receipt: {
    responseInstance: 1, nodeInstance: 2, documentInstance: 3, generation: 0,
    ClientBytesEqual: true, ParserInputEqual: true, RawNodeLineage: 'CONFIRMED',
  } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.equal(result.classification, null);
  assert.deepEqual(result.guardReplacement, []);
});

for (const classification of ['LITERAL', 'TRANSFORM']) test(`actual A3: managed UTF8 ${classification} offsets cannot certify HTTP/parser facts`, external, () => {
  const result = consumeA3RuntimeWitness({ receipt: {
    renderInstance: 1, pageInstance: 2, emitterInstance: 3,
    Disposition: classification,
    SinkProfile: 'OWNED_UTF8_ENCODER', ByteOffsetUnit: 'MANAGED_UTF8_ENCODER_OUTPUT',
    ByteRanges: [{ Start: 0, Length: 4, Occurrence: 3, Page: 2, Site: 1 }],
  } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.deepEqual(result.guardReplacement, []);
  assert.ok(!JSON.stringify(result).includes('MANAGED_UTF8_ENCODER_OUTPUT'));
});

for (const classification of ['LITERAL', 'TRANSFORM']) test(`actual A3: MVC buffer ${classification} lineage requires independent HTTP/parser authority`, external, () => {
  const result = consumeA3RuntimeWitness({ receipt: {
    renderInstance: 1, pageInstance: 2, emitterInstance: 3,
    Disposition: classification, SinkProfile: 'OWNED_MVC_VIEW_BUFFER_UTF8',
    ByteOffsetUnit: 'MANAGED_UTF8_ENCODER_OUTPUT',
    ByteRanges: [{ Start: 0, Length: 4, Occurrence: 3, Page: 2, Site: 1 }],
  } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.deepEqual(result.guardReplacement, []);
  assert.ok(!JSON.stringify(result).includes('OWNED_MVC_VIEW_BUFFER_UTF8'));
});

for (const classification of ['LITERAL', 'TRANSFORM']) test(`actual A3: native receiving ${classification} composition cannot certify browser parser lineage`, external, () => {
  const result = consumeA3RuntimeWitness({ receipt: {
    renderInstance: 1, pageInstance: 2, emitterInstance: 3, responseInstance: 4,
    Disposition: classification, NativeReceivingOwner: 5,
    State: 'OBSERVED', Completed: true, SourceByteLength: 4,
    Scope: 'NATIVE_RECEIVING_MANAGED_MVC_RESPONSE_ONLY',
  } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.equal(result.classification, null);
  assert.deepEqual(result.guardReplacement, []);
  assert.ok(!JSON.stringify(result).includes('NATIVE_RECEIVING_MANAGED_MVC_RESPONSE_ONLY'));
});

for (const classification of ['LITERAL', 'TRANSFORM']) test(`actual A3: HTTP1 response ${classification} counters cannot authenticate decoder or node ownership`, external, () => {
  const result = consumeA3RuntimeWitness({ receipt: {
    renderInstance: 1, pageInstance: 2, emitterInstance: 3, responseInstance: 4,
    Disposition: classification, NativeReceivingOwner: 5,
    State: 'OBSERVED', Completed: true, SourceByteLength: 4,
    ResponseBytesWritten: 4, UnflushedBytes: 0, Http1WindowComplete: true,
  } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.equal(result.classification, null);
  assert.deepEqual(result.guardReplacement, []);
  assert.ok(!JSON.stringify(result).includes('Http1WindowComplete'));
});

for (const classification of ['LITERAL', 'TRANSFORM']) test(`actual A3: native completed ${classification} located observation is not a parser or source certificate`, external, () => {
  const result = consumeA3RuntimeWitness({ receipt: {
    renderInstance: 1, responseInstance: 2, Disposition: classification,
    State: 'OBSERVED', Code: 'G8_COMPLETION_MANAGED_HISTORY_ONLY',
    SourceByteLength: 4, NativeCompleted: true,
    ProductCapability: 'DISABLED', ParserLineage: 'UNVERIFIED', SourceClosure: 'UNVERIFIED',
    locatedTarget: { disposition: classification, backendNodeId: 1, byteRange: { start: 0, length: 4 },
      offsetUnit: 'STRICT_UTF8_RESPONSE_BYTES', sourcePrecision: 'EMITTER_REGION', state: 'OBSERVED' },
  } });
  assert.equal(result.state, 'TRACE_STOPPED');
  assert.equal(result.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(result.confirmedClaims, 0);
  assert.equal(result.classification, null);
  assert.deepEqual(result.guardReplacement, []);
  assert.ok(!JSON.stringify(result).includes('G8_COMPLETION_MANAGED_HISTORY_ONLY'));
  assert.ok(!JSON.stringify(result).includes('STRICT_UTF8_RESPONSE_BYTES'));
  const locatedOnly = consumeA3RuntimeWitness({ receipt: { locatedTarget: {
    disposition: classification, backendNodeId: 1, byteRange: { start: 0, length: 4 }, state: 'OBSERVED'
  } } });
  assert.equal(locatedOnly.state, 'TRACE_STOPPED');
  assert.equal(locatedOnly.code, 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD');
  assert.equal(locatedOnly.confirmedClaims, 0);
  assert.equal(locatedOnly.classification, null);
});
