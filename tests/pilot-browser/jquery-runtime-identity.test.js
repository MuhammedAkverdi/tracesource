import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runtimeCatalog } from '../../pilot/browser/tests/generate-jquery-runtime-catalog.mjs';

const read = p => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const catalog = JSON.parse(read('pilot/browser/tests/fixtures/jquery-runtime-catalog.json'));
const engine = read('pilot/browser/src/TraceBrowser/Trace/JqueryRuntimeIdentity.cs');
const execution = read('pilot/browser/src/TraceBrowser/Trace/ExecutionProvenance.cs');
const controller = read('pilot/browser/src/TraceBrowser/Trace/NextInteractionController.cs');

test('runtime projection is reproducible from exact catalog/profile binding and official source AST', () => {
  assert.deepEqual(catalog, runtimeCatalog());
  assert.equal(catalog.entries.length, 228);
  assert.equal(catalog.bindings.length, 304);
  assert.equal(catalog.authority, 'HASH_INDEX_ONLY_NOT_CALLBACK_PROOF');
  const supported = catalog.bindings.filter(b => b.on && b.add && b.dispatch);
  assert.ok(supported.length > 250, `supported=${supported.length}`);
  for (const b of supported) for (const loc of [b.on, b.add, b.dispatch]) {
    assert.match(loc.scriptHash, /^[a-f0-9]{64}$/u);
    assert.ok(Number.isInteger(loc.lineNumber) && loc.lineNumber >= 0);
    assert.ok(Number.isInteger(loc.columnNumber) && loc.columnNumber >= 0);
    const members = [b.jquery, b.migrate].filter(Boolean).map(id => catalog.entries.find(e => e.id === id).sha256);
    assert.ok(members.includes(loc.scriptHash));
  }
});

test('official enum projection retains bank-measure parity including slim and migrate', () => {
  const bank = JSON.parse(read('tools/bank-measure/jquery-catalog.json')).entries;
  for (const e of catalog.entries) {
    assert.ok(bank.some(b => b.sha256 === e.sha256 && b.lfSha256 === e.lfSha256 && b.match === e.match));
    assert.match(e.match, /^MATCH_OFFICIAL_[A-Za-z0-9_.-]+$/u);
  }
  for (const tuple of [['3.7.1', false], ['3.6.4', true]]) {
    assert.ok(catalog.entries.some(e => e.id.startsWith(`jquery@${tuple[0]}:`) && !!e.id.includes('.slim') === tuple[1] && e.on));
  }
});

test('host collection forbids body reads, getter execution, source output and callback authority', () => {
  for (const forbidden of ['Network.getResponseBody', 'getRequestPostData', 'Function.prototype.toString',
    'Runtime.callFunctionOn', 'ExecuteScriptAsync', 'File.Write', 'Console.Write', 'WebMessage', 'Debugger.pause', 'setBreakpoint'])
    assert.ok(!engine.includes(forbidden), forbidden);
  assert.ok(engine.includes('[[FunctionLocation]]'));
  assert.ok(engine.includes('throwOnSideEffect = true'));
  assert.ok(engine.includes('ownProperties = true'));
  assert.ok(engine.includes('generatePreview = false'));
  const exported = engine.slice(engine.indexOf('record JqueryScriptIdentity'), engine.indexOf('record JqueryFunctionLocation'));
  for (const forbidden of ['Url', 'Path', 'Source', 'ScriptId', 'ContextId'])
    assert.ok(!new RegExp(`\\b${forbidden}\\b`, 'u').test(exported), forbidden);
  assert.match(exported, /Observation => "OBSERVED"/u);
});

test('A2 identity is observational and is bound to the armed document epoch', () => {
  assert.match(execution, /JQueryDispatch => Unverified/u);
  assert.match(execution, /ApplicationHandler => Unverified/u);
  assert.match(execution, /SourceAuthority => Unverified/u);
  assert.match(execution, /JqueryPageIdentity\? JqueryIdentity = null/u);
  assert.match(controller, /JqueryIdentity = await _jqueryIdentity.ObserveAsync\(jqueryEpoch\)/u);
  assert.match(engine, /expected != _epoch/u);
});
