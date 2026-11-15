import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateProbe, entryOperations, positiveCases, negativeCases } from './probe-results.mjs';

const receipt = () => ({ failures: 0, results: [
  ...entryOperations.map(operation => ({ operation, function: true, registered: true, hits: 1, pauses: 0 })),
  ...[...positiveCases, ...negativeCases].map(operation => ({ operation, layer: 'NATIVE_FEASIBILITY_OBSERVED',
    expectedSupported: positiveCases.includes(operation), registered: true, hits: 1,
    trusted: !operation.startsWith('synthetic-'), order: ['SETTER_BREAKPOINT'] }))
] });
test('complete native observations never grant NAV authority or live WRONG=0', () => {
  const r = evaluateProbe(receipt());
  assert.equal(r.cases, 26); assert.equal(r.negativeFixtures, 17);
  assert.equal(r.nativeEntryWitness, 'OBSERVED_NOT_AUTHORITY');
  assert.equal(r.navImplementation, 'PENDING'); assert.equal(r.liveWrongConfirmed, 'NOT_RUN');
});
test('registered native breakpoints without actual hits are insufficient', () => {
  const input = receipt(); input.results.find(r => r.operation === 'href-setter').hits = 0;
  assert.equal(evaluateProbe(input).nativeEntryWitness, 'NOT_ESTABLISHED');
});
test('all native breakpoints refused retains the successful JavaScript control', () => {
  const input = receipt(); for (const row of input.results.slice(1)) { row.registered = false; row.hits = 0; }
  assert.equal(evaluateProbe(input).nativeEntryWitness, 'NOT_ESTABLISHED');
});
for (const [name, change] of [
  ['missing case', x => x.results.pop()],
  ['duplicate case', x => x.results[1] = { ...x.results[0] }],
  ['unknown case', x => x.results[1].operation = 'unknown'],
  ['broken JavaScript control', x => x.results[0].hits = 0],
  ['unexpected pause', x => x.results[0].pauses = 1],
  ['native run failed', x => x.failures = 1],
  ['missing root', x => x.results.find(r => r.operation === 'select-inline').trusted = null],
  ['synthetic root promoted', x => x.results.find(r => r.operation === 'synthetic-click').trusted = true],
  ['negative fixture relabeled', x => x.results.find(r => r.operation === 'window-open').expectedSupported = true],
  ['non-private chronology', x => x.results.at(-1).order = ['http://local.invalid/private-value']],
  ['fractional count', x => x.results[2].hits = 0.5],
  ['overflow count', x => x.results[2].hits = 65],
  ['missing layer', x => delete x.results.at(-1).layer],
  ['extra private field', x => x.results[1].url = 'http://local.invalid/private-value'],
  ['unknown refusal', x => x.results[1].refusal = 'unclassified message'],
  ['unbounded chronology', x => x.results.at(-1).order = Array(257).fill('SETTER_BREAKPOINT')],
]) test(name + ' refuses incomplete evidence', () => {
  const input = receipt(); change(input); assert.throws(() => evaluateProbe(input));
});
