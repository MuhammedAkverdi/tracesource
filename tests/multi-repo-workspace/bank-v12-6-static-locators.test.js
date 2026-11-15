// BANK V12.6: static interaction locators of server-rendered views.
// Real bank V12.5 startup: runtimeLocators.count = 0, rejected = 0. Locators were
// produced only for view elements whose click reaches a CONFIRMED JS HTTP call;
// ordinary Razor buttons / submit inputs / links never became candidates. These
// tests pin the new structural producer with a hand-written expected-outcome
// oracle. A structural locator is never HTTP / source-chain evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { analyzeJavaScriptHttpEvidence } from '../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { markupParents, parseServerMarkup } from '../../packages/frontend-instrumenter/src/server-rendered.js';
import { STATIC_LOCATOR_REJECTIONS } from '../../packages/multi-repo-workspace/src/static-interaction-locators.js';
import { validStaticLocator } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { FILES, INPUT_VALUE, VISIBLE_TEXT } from './fixtures/v12-6-razor/fixture.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const analyze = files => analyzeJavaScriptHttpEvidence({ repoId: 'bank', commitHash: 'a'.repeat(40),
  sourceFiles: new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)])) });
const result = analyze(FILES);
const locators = result.staticLocators.locators;
// "file:line" -> locator, for the oracle.
const byPosition = new Map(locators.map(item => [`${item.sourceAnchor.file}:${item.sourceAnchor.line}`, item.locator]));
const INDEX = 'Web/Views/Approvals/Index.cshtml';
const lineOf = (file, needle) => FILES[file].split('\n').findIndex(line => line.includes(needle)) + 1;

// Hand-written oracle: every supported / unsupported fixture element.
const PRODUCED = [
  { name: 'CASE A button#approveButton', file: INDEX, needle: '<button id="approveButton"',
    locator: { action: 'BUTTON', ancestry: null, attributes: { id: 'approveButton', type: 'submit' }, binding: null, href: false, onclickSha256: null, tag: 'button' } },
  { name: 'submit input by literal name', file: INDEX, needle: 'name="rejectAction"',
    locator: { action: 'SUBMIT_INPUT', ancestry: null, attributes: { name: 'rejectAction', type: 'submit' }, binding: null, href: false, onclickSha256: null, tag: 'input' } },
  { name: 'CASE B a#detailsLink[href]', file: INDEX, needle: '<a id="detailsLink"',
    locator: { action: 'LINK', ancestry: null, attributes: { id: 'detailsLink' }, binding: null, href: true, onclickSha256: null, tag: 'a' } },
  { name: 'anchor tag helper asp-action', file: INDEX, needle: '<a id="historyLink"',
    locator: { action: 'LINK', ancestry: null, attributes: { id: 'historyLink' }, binding: null, href: true, onclickSha256: null, tag: 'a' } },
  { name: 'ancestry to literal-id ancestor', file: INDEX, needle: '<div id="toolbar">',
    locator: { action: 'BUTTON', ancestry: { anchorId: 'toolbar', anchorTag: 'div', tags: ['span'] }, attributes: { type: 'button' }, binding: null, href: false, onclickSha256: null, tag: 'button' } },
  { name: 'inline onclick with exact handler', file: INDEX, needle: 'id="limitsButton"',
    locator: { action: 'BUTTON', ancestry: null, attributes: { id: 'limitsButton', type: 'button' }, binding: 'INLINE_ONCLICK', href: false, onclickSha256: sha('loadLimits()'), tag: 'button' } },
  { name: 'CASE E jQuery direct by id', file: INDEX, needle: '<div id="refreshPanel">',
    locator: { action: 'BOUND_ELEMENT', ancestry: null, attributes: { id: 'refreshPanel' }, binding: 'JQUERY_DIRECT', href: false, onclickSha256: null, tag: 'div' } },
  { name: 'CASE F delegated by exact id selector', file: INDEX, needle: '<span id="exportTrigger">',
    locator: { action: 'BOUND_ELEMENT', ancestry: null, attributes: { id: 'exportTrigger' }, binding: 'JQUERY_DELEGATED', href: false, onclickSha256: null, tag: 'span' } },
  { name: 'sensitive name excluded, ancestry used', file: INDEX, needle: 'name="passwordConfirm"',
    locator: { action: 'SUBMIT_INPUT', ancestry: { anchorId: 'secureBox', anchorTag: 'div', tags: [] }, attributes: { type: 'submit' }, binding: null, href: false, onclickSha256: null, tag: 'input' } },
  { name: 'CASE C twin A', file: 'Web/Views/Shared/_TwinA.cshtml', needle: 'confirmTwin',
    locator: { action: 'BUTTON', ancestry: null, attributes: { id: 'confirmTwin', type: 'button' }, binding: null, href: false, onclickSha256: null, tag: 'button' } },
  { name: 'CASE C twin B', file: 'Web/Views/Shared/_TwinB.cshtml', needle: 'confirmTwin',
    locator: { action: 'BUTTON', ancestry: null, attributes: { id: 'confirmTwin', type: 'button' }, binding: null, href: false, onclickSha256: null, tag: 'button' } },
  { name: 'static HTML link', file: 'Web/wwwroot/help.html', needle: 'helpHome',
    locator: { action: 'LINK', ancestry: null, attributes: { id: 'helpHome' }, binding: null, href: true, onclickSha256: null, tag: 'a' } }
];
const REJECTED = {
  RUNTIME_LOCATOR_DYNAMIC_ID_UNSUPPORTED: 1, // id="@Model.DynamicId"
  RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE: 2, // type="@Model.Kind"; onclick="loadLimits(@Model.Id)"
  RUNTIME_LOCATOR_UNSUPPORTED_RAZOR_CONSTRUCT: 1, // <button ... @Model.ExtraAttributes>
  RUNTIME_LOCATOR_BINDING_AMBIGUOUS: 1, // two click bindings on #ambiguousPanel
  RUNTIME_LOCATOR_RENDERED_IN_LOOP: 1, // @foreach body
  RUNTIME_LOCATOR_ELEMENT_NOT_ACTIONABLE: 1, // <a name> without href
  RUNTIME_LOCATOR_NESTED_ACTIONABLE: 1, // button inside a[href]
  RUNTIME_LOCATOR_NOT_DISCRIMINATING: 2 // <section><button>; the outer a[href] of the nested pair
};

test('V12.6 1-3,5: supported Razor button, link, submit input, inline onclick, jQuery direct/delegated produce exact locators (oracle)', () => {
  assert.equal(locators.length, PRODUCED.length, 'runtimeLocators produced for exactly the supported subset');
  for (const expected of PRODUCED) {
    const line = lineOf(expected.file, expected.needle);
    assert.ok(line > 0, expected.name);
    assert.deepEqual(byPosition.get(`${expected.file}:${line}`), expected.locator, expected.name);
  }
  for (const item of locators) {
    assert.ok(validStaticLocator(item.locator), 'the server grammar accepts every produced locator');
    assert.match(item.locatorId, /^[a-f0-9]{64}$/u);
    assert.equal(item.viewKind, item.sourceAnchor.file.endsWith('.cshtml') ? 'RAZOR' : 'HTML');
  }
  assert.equal(new Set(locators.map(item => item.locatorId)).size, locators.length, 'locatorIds are distinct source positions');
  assert.equal(locators.find(item => item.locator.attributes.id === 'historyLink').mvcTagHelper, true);
  assert.equal(result.coverage.staticLocators.produced, PRODUCED.length);
});

test('V12.6 4,6: unsupported / dynamic candidates are rejected with exact reasons; rejected count is exact', () => {
  assert.deepEqual(result.staticLocators.rejected, REJECTED);
  assert.deepEqual(result.coverage.staticLocators.rejected, REJECTED);
  const total = Object.values(result.staticLocators.rejected).reduce((a, b) => a + b, 0);
  assert.equal(total, 10);
  for (const reason of Object.keys(result.staticLocators.rejected)) assert.ok(STATIC_LOCATOR_REJECTIONS.includes(reason), reason);
  // No rejected element slipped into the produced set.
  for (const needle of ['@Model.DynamicId', 'saveButton', 'shareButton', 'ambiguousPanel', 'rowButton', 'bookmark', 'nestedButton']) {
    assert.ok(!JSON.stringify(result.staticLocators.locators).includes(needle.replace('@Model.', '')), needle);
  }
});

test('V12.6 C: two identical static structures are both kept, so a live click on either is ambiguous (never first-picked)', () => {
  const twins = locators.filter(item => item.locator.attributes.id === 'confirmTwin');
  assert.equal(twins.length, 2);
  assert.deepEqual(twins[0].locator, twins[1].locator);
  assert.notEqual(twins[0].locatorId, twins[1].locatorId);
});

test('V12.6 E/F negatives: inexact jQuery evidence never produces a bound-element locator', () => {
  const negative = analyze({
    'Web/Views/Home/Index.cshtml': '<div id="panelA">a</div>\n<span class="exportRow">b</span>\n<div id="panelB">c</div>\n<button id="classBound" class="approve" type="button">d</button>\n',
    'Web/wwwroot/js/site.js': "$(function () {\n  $(document).on('click', '.exportRow', go);\n  $(document).on('click', '.approve', go);\n});\nfunction later() { $('#panelB').on('click', go); }\nfunction go() { return 1; }\n$(function () { $('#panelA').on('click', unknownHandler); });\n"
  });
  const tags = negative.staticLocators.locators.map(item => `${item.locator.tag}#${item.locator.attributes.id || ''}:${item.locator.binding}`);
  // Only the native button survives, structurally, with no binding claimed.
  assert.deepEqual(tags, ['button#classBound:null']);
  assert.ok(negative.staticLocators.rejected.RUNTIME_LOCATOR_BINDING_AMBIGUOUS >= 1, 'uncertain id bindings are rejected explicitly');
});

test('V12.6 WRONG CONFIRMED: structural locators never create HTTP evidence, trace elements or runtime traceIds', () => {
  assert.deepEqual(result.evidence, [], 'no HTTP call in the fixture: no CONFIRMED HTTP evidence');
  const withoutViews = analyze(Object.fromEntries(Object.entries(FILES).filter(([file]) => file.endsWith('.js'))));
  assert.equal(withoutViews.evidenceSha256, result.evidenceSha256, 'the HTTP evidence hash is independent of static locators');
  const json = JSON.stringify(result.staticLocators);
  assert.ok(!/traceId|buildIdentity|verificationState|CONFIRMED/u.test(json), 'no evidence vocabulary in the structural set');
});

test('V12.6 16: no visible text, form value, source body or host path in locators or coverage', () => {
  const json = JSON.stringify({ staticLocators: result.staticLocators, coverage: result.coverage });
  for (const secret of [...VISIBLE_TEXT, INPUT_VALUE, 'loadLimits()', 'ApprovalsModel', 'refresh()', 'C:\\', '/Users/']) {
    assert.equal(json.includes(secret), false, secret);
  }
  // Browser-facing locator fields are structure only.
  for (const item of locators) {
    assert.deepEqual(Object.keys(item.locator).sort(), ['action', 'ancestry', 'attributes', 'binding', 'href', 'onclickSha256', 'tag']);
    for (const name of Object.keys(item.locator.attributes)) assert.ok(['id', 'name', 'type'].includes(name));
  }
});

test('V12.6 determinism: identical input gives an identical locator set', () => {
  assert.equal(JSON.stringify(analyze(FILES).staticLocators), JSON.stringify(result.staticLocators));
});

test('V12.6 nesting: exact parents only; any imbalance means no ancestry, never a guessed parent', () => {
  const balanced = '<div id="a"><span><button type="button">x</button></span><input type="submit" /><br></div>';
  const parsed = parseServerMarkup(balanced);
  const parents = markupParents(balanced, parsed);
  assert.deepEqual(parents, [null, 0, 1, 0, 0]);
  const branch = '@if (x) { <div class="a"> } else { <div class="b"> }\n<button type="button">y</button>\n</div>';
  assert.equal(markupParents(branch, parseServerMarkup(branch)), null);
  const implied = '<ul id="u"><li><button type="button">z</button></ul>';
  assert.equal(markupParents(implied, parseServerMarkup(implied)), null);
  const commented = '<div id="c"><!-- </div> --><button type="button">w</button></div>';
  assert.deepEqual(markupParents(commented, parseServerMarkup(commented)), [null, 0]);
  // Without resolvable nesting an id-less, name-less element is rejected, not guessed.
  const unresolved = analyze({ 'Web/Views/X.cshtml': '<p id="p"><button type="button">q</button>\n' });
  assert.equal(unresolved.staticLocators.locators.length, 0);
  assert.equal(unresolved.staticLocators.rejected.RUNTIME_LOCATOR_ANCESTRY_UNRESOLVED, 1);
});

test('V12.6 4: an input whose type is Razor-dynamic is rejected explicitly, text inputs are not candidates', () => {
  const dynamic = analyze({ 'Web/Views/Y.cshtml': '<input id="go" type="@Model.InputType" />\n<input id="q" type="text" />\n' });
  assert.equal(dynamic.staticLocators.locators.length, 0);
  assert.deepEqual(dynamic.staticLocators.rejected, { RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE: 1 });
});
