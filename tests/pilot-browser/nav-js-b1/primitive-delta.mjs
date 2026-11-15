import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
// Reuse B1 DOM scaffolding; all decisions run in the real product closure.
async function prefix(file, marker, exports) {
  const source = readFileSync(file, 'utf8');
  const offset = source.indexOf(marker);
  assert.ok(offset >= 0);
  return import('data:text/javascript;base64,' + Buffer.from(source.slice(0, offset) + '\nexport {' + exports + '};').toString('base64'));
}
const click = await prefix('tests/pilot-browser/nav-js-b1/closure.mjs', "run('P01 baseline'", 'run,rows,fixture,entry');
const select = await prefix('tests/pilot-browser/nav-js-b1/select.mjs', "check('P select primitive baseline'", 'check,rows');
const invalidCounts = [['undefined', undefined], ['null', null], ['string', '1'], ['boxed', new Number(1)],
  ['boolean', true], ['fraction', 0.5], ['negative', -1], ['NaN', NaN], ['Infinity', Infinity],
  ['-Infinity', -Infinity], ['array', [1]], ['object', {}], ['Symbol', Symbol('fixture')], ['bigint', 1n],
  ['proxy', new Proxy(new Number(1), {})], ['coercible', { valueOf() { throw Error('COERCION_MUST_NOT_RUN'); } }],
  ['coercible matching', { valueOf() { return 1; } }]];
for (const [label, value] of invalidCounts) {
  click.run('N inventory count ' + label, false, null,
    { before: ({ Collection }) => Object.defineProperty(Collection.prototype, 'length', { get: () => value }) });
  for (const kind of ['options', 'baseline']) select.check('N ' + kind + ' count ' + label, false, {
    before: ({ context, Collection, node }) => {
      context.Document.prototype.getElementsByTagName = function(tag) { const c = new Collection([node]); c.kind = tag; return c; };
      Object.defineProperty(Collection.prototype, 'length', { get() {
        return (kind === 'options' ? this === node.opts : this.kind === 'select') ? value : this.nodes.length;
      } });
    }
  });
}
for (const [label, value] of [['boxed false', new Boolean(false)], ['boxed true', new Boolean(true)],
  ['NaN', NaN], ['Infinity', Infinity], ['symbol', Symbol('fixture')], ['bigint', 1n],
  ['array', []], ['proxy', new Proxy({}, {})], ['coercible', { toString() { throw Error('COERCION_MUST_NOT_RUN'); } }]])
  select.check('N selected primitive ' + label, false, { selected: () => value });
for (const [label, value] of [['NaN', NaN], ['Infinity', Infinity], ['negative', -2], ['range', 2],
  ['false', false], ['bigint', 1n], ['symbol', Symbol('fixture')], ['proxy', new Proxy({}, {})]])
  select.check('N index primitive ' + label, false, { index: () => value });
select.check('N index fractional within range', false, { index: () => 0.5 });
select.check('N inconsistent no selection index', false, { index: () => -1 });
select.check('N inconsistent first selected option', false, { selected: () => true });
for (const [label, value] of [['boxed string', new String('1')], ['false', false], ['NaN', NaN],
  ['symbol', Symbol('fixture')], ['bigint', 1n], ['array', ['1']], ['proxy', new Proxy(new String('1'), {})],
  ['coercible', { toString() { throw Error('COERCION_MUST_NOT_RUN'); } }]])
  select.check('N value primitive ' + label, false, { value: () => value });
select.check('N value getter throws', false, { value: () => { throw Error('fixture'); } });
select.check('N value read changes selection', false, { before: ({ Select, node }) => {
  Object.defineProperty(Select.prototype, 'value', { get() { node.opts.nodes[1].s = false; return '1'; }, set(_) {} });
} });
select.check('P empty primitive value', true, { value: () => '' });
select.check('P initially no selected option', true, { before: ({ node }) => { node.idx = -1; node.opts.nodes[0].s = false; } });
select.check('P multiple selection first index', true, { index: () => 0, before: ({ Option, node }) => {
  Object.defineProperty(Option.prototype, 'selected', { get() { return node.idx === 0 ? this.s : true; }, set(v) { this.s = v; } });
} });
select.check('P captured numeric intrinsics', true, {}, p => {
  p.context.Number = { isInteger() { return false; }, isFinite() { return false; } };
});
for (const count of [1, 20000]) click.run('P integer inventory limit ' + count, true, null, {
  before: ({ Collection, Html, node }) => {
    const empty = new Html(); empty.attrs = {};
    Object.defineProperty(Collection.prototype, 'length', { get: () => count });
    Collection.prototype.item = i => i === 0 ? node : empty;
  }
});
click.run('N inventory above limit', false, null, { before: ({ Collection }) => {
  Object.defineProperty(Collection.prototype, 'length', { get: () => 20001 });
} });
click.run('N inventory missing item', false, null, { before: ({ Collection }) => { Collection.prototype.item = () => null; } });
click.run('N inventory item throws', false, null, { before: ({ Collection }) => { Collection.prototype.item = () => { throw Error('fixture'); }; } });
for (const kind of ['array-like', 'Proxy']) click.run('N inventory collection brand ' + kind, false, null, { before: ({ Document, Collection, node }) => {
  Document.prototype.getElementsByTagName = () => kind === 'array-like' ? { nodes: [node], length: 1 } : new Proxy(new Collection([node]), {});
} });
for (const kind of ['array-like', 'Proxy']) select.check('N options collection brand ' + kind, false, { before: ({ node }) => {
  node.opts = kind === 'array-like' ? { nodes: node.opts.nodes, length: 2 } : new Proxy(node.opts, {});
} });
select.check('N option receiver brand', false, { before: ({ node }) => {
  node.opts.nodes[0] = { s: true, selected: true };
} });
click.run('N inventory count changes during read', false, null, { before: ({ Collection }) => {
  let calls = 0; Object.defineProperty(Collection.prototype, 'length', { get: () => ++calls === 1 ? 1 : '1' });
} });
select.check('N options missing item', false, { before: ({ Collection, node }) => {
  const original = Collection.prototype.item;
  Collection.prototype.item = function(i) { return this === node.opts ? null : original.call(this, i); };
} });
select.check('N options count changes during read', false, { before: ({ Collection, node }) => {
  let calls = 0; Object.defineProperty(Collection.prototype, 'length', { get() {
    return this === node.opts ? (++calls === 1 ? 2 : '2') : this.nodes.length;
  } });
} });
select.check('N baseline count changes during read', false, { before: ({ context, Collection, node }) => {
  let calls = 0;
  context.Document.prototype.getElementsByTagName = function(tag) { const c = new Collection([node]); c.kind = tag; return c; };
  Object.defineProperty(Collection.prototype, 'length', { get() {
    return this.kind === 'select' ? (++calls === 1 ? 1 : '1') : this.nodes.length;
  } });
} });
for (const [label, value] of [['null', null], ['object', {}], ['string count', { length: '0' }], ['array-like', { length: 0 }]]) select.check('N mutation records array witness ' + label, false, {
  before: ({ context }) => { context.MutationObserver.prototype.takeRecords = () => value; }
});
// Successful empty inventory, and failed re-inventory must revoke old plans.
for (const mode of ['empty', 'revoke']) {
  let count = mode === 'empty' ? 0 : 1;
  const p = click.fixture({ before: ({ Collection }) => Object.defineProperty(Collection.prototype, 'length', { get: () => count }) });
  const plans = p.prepare();
  if (mode === 'empty') assert.equal(plans.length, 0);
  else {
    assert.equal(plans.length, 1);
    count = new Number(1);
    assert.equal(p.prepare(), null);
    p.dispatch(() => click.entry(p, plans[0].token));
    assert.ok(!p.messages.some(m => m.includes('|ENTRY|')));
  }
  click.rows.push({ name: 'P inventory ' + mode, expectedEntry: false, actualEntry: false, passed: true, messages: [] });
}
const rows = [...click.rows.map(r => ({ ...r, eventType: 'click' })), ...select.rows.map(r => ({ ...r, eventType: 'change' }))];
const result = { layer: 'PRIMITIVE_WITNESS_DELTA', tests: rows.length, passed: rows.filter(r => r.passed).length,
  failed: rows.filter(r => !r.passed).length, entryCounterexamples: rows.filter(r => !r.expectedEntry && r.actualEntry).length, rows };
writeFileSync('.trace/nav-js-fix/primitive-witness.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ ...result, rows: undefined }));
process.exitCode = result.failed ? 1 : 0;
