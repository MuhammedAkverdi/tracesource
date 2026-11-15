import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyParseInertSource as classify, buildParseInertPolicy } from '../../packages/multi-repo-workspace/src/parse-inert-policy.js';
import { sha256, canonicalJson } from '../../packages/multi-repo-workspace/src/canonical.js';
import { readFileSync } from 'node:fs';
import { m2Cases } from '../../pilot/browser/tests/generate-m2-parse-inert.mjs';

const positives = [
  'function work(){ document.write("later"); }',
  'const config = {name:"x", list:[1, false, null], callback:function(){alert(1)}};',
  'let fn = () => document.open();', 'var freshM2 = [1,2,3];',
  'let config = {}; config = {x:1};',
  '$(function(){ document.write("ready"); });', 'jQuery(function(){});', '$(document).ready(function(){});',
  'document.addEventListener("DOMContentLoaded", function(){});', 'window.addEventListener("load", ()=>{});',
  'function cb(){} $(cb);', 'const cb = function(){}; $(cb);'
];
for (const source of positives) test('source AST accepts inert form ' + positives.indexOf(source), () => assert.ok(classify(source)));
const negatives = [
  'alert(1);', 'eval("x")', '(function(){document.write("x")})()',
  'const x = document.body;', 'const x = someGetter;', 'const x = {...object};', 'const x = {[call()]:1};',
  'const x = {get value(){return 1}};', 'const x = [call()];', 'var name = "new"; name = "again";',
  'window.config = {};', 'unknown = 1;', 'class X extends makeBase(){}', 'class X {static {document.write("x")}}',
  '$(document).ready(getCallback());', '$(getCallback());', '$(function(){}, 2);',
  'document.addEventListener("click", function(){});', 'window.addEventListener("DOMContentLoaded", function(){});',
  'const $ = function(){};', 'function jQuery(){}', 'function define(){}',
  'const x = "@Html.Raw(Model.Text)";', 'const x = "@T(\"Key\")";', 'const x = "@Model.Text";',
  'const x = `prefix${call()}`;', 'const x: string = "typed";', 'if (true) {}'
];
for (const source of negatives) test('source AST rejects active/unknown form ' + negatives.indexOf(source), () => assert.equal(classify(source), null));
function authority(text) {
  const bytes = Buffer.from(text);
  return { manifest: { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: sha256('snapshot'), repositories: [{ repositoryId: 'test',
    files: [{relativePath:'page.html', contentSha256:sha256(bytes), size:bytes.length, gitStatus:'TRACKED_CLEAN'}] }] }, bytes };
}
test('source authority is hashed exactly, while HTML CRLF preprocessing is explicit', () => {
  const {manifest, bytes} = authority('<script>\r\nfunction work() {}\r\n</script>');
  const policy = buildParseInertPolicy(manifest, () => bytes);
  assert.equal(policy.policy.inline[0].hash, sha256('\nfunction work() {}\n'));
  assert.equal(policy.policySha256, sha256(canonicalJson(policy.policy)));
});
test('a changed source cannot supply an AST policy', () => {
  const {manifest} = authority('<script>function work(){}</script>');
  assert.throws(() => buildParseInertPolicy(manifest, () => Buffer.from('changed')), e => e.code === 'SOURCE_CHANGED_AFTER_SNAPSHOT');
});
test('raw Razor and unbound rendered values supply no live-source profile', () => {
  const {manifest,bytes} = authority('<script>const x="@Html.Raw(Model.Text)";</script>');
  assert.equal(buildParseInertPolicy(manifest, () => bytes).policy.inline.length, 0);
});
test('permanent M2 fixtures are a fresh source authority projection', () => {
  const committed = JSON.parse(readFileSync(new URL('../../pilot/browser/tests/fixtures/v127-m2/m2-cases.json', import.meta.url), 'utf8'));
  assert.deepEqual(committed, m2Cases());
});
test('all 26 independent B1/B2 regressions remain present with all four historical WRONG IDs', () => {
  const cases = JSON.parse(readFileSync(new URL('../../pilot/browser/tests/fixtures/v127-m2/b1-b2-regressions.json', import.meta.url), 'utf8'));
  assert.equal(cases.length, 26);
  for (const id of ['shadowScriptIndexedForge', 'd2-closedShadowCrossFileForgeNoHeadScript', 'd-documentTitleForge', 'd-documentTitleForgeMicrotask']) assert.ok(cases.some(c => c.id === id));
});
test('library profiles are full hashes and exact jQuery fixture bytes match the audited profile', () => {
  const profiles = JSON.parse(readFileSync(new URL('../../packages/multi-repo-workspace/src/parse-inert-libraries.json', import.meta.url), 'utf8'));
  assert.ok(profiles.every(p => /^[a-f0-9]{64}$/u.test(p.hash)));
  const jquery = readFileSync(new URL('../../pilot/browser/tests/fixtures/v127-m2/jquery.min.js', import.meta.url));
  assert.equal(profiles.find(p => p.profile === 'JQUERY_371_TRANSIENT').hash, sha256(jquery));
});
test('declarative shadow source closes the whole provisional prefix', () => {
  const {manifest,bytes} = authority('<div><template shadowrootmode="closed"></template></div>');
  assert.equal(buildParseInertPolicy(manifest, () => bytes).policy.shadow, true);
});
