// BANK HOTFIX 010: deterministic UI -> handler -> HTTP coverage for the pilot.
// JSX (React) patterns and server-rendered ASP.NET MVC Razor / static JavaScript.
// Every positive proves exactly one handler and one rendered element; every
// negative must stay out of the CONFIRMED evidence with an exact reason code.
// Synthetic sources only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeJavaScriptHttpEvidence } from '../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { parseServerMarkup, inlineScriptProjection } from '../../packages/frontend-instrumenter/src/server-rendered.js';
import { instrumentSource } from '../../packages/frontend-instrumenter/src/index.js';
import { validRuntimeLocator } from '../../pilot/runtime/pilot-interaction-index.mjs';

const analyze = files => analyzeJavaScriptHttpEvidence({ repoId: 'bank', commitHash: 'a'.repeat(40),
  sourceFiles: new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)])) });
// Elements traced to an HTTP call, as "METHOD path <- tag@file:line".
const traced = result => result.evidence.flatMap(item => item.traceElements.map(element =>
  `${item.httpMethod} ${item.path} <- ${element.sourceAnchor.tag}@${element.sourceAnchor.file}:${element.sourceAnchor.line}`)).sort();
const API = { 'src/api.ts': "export const loadHistory = () => fetch('/api/history', { method: 'GET' });\n" };

test('HOTFIX010 V10 defect: a prop handler is never attached to the component\'s own HTTP call (WRONG CONFIRMED regression)', () => {
  const result = analyze({ 'src/Panel.tsx': "import { useEffect } from 'react';\nexport function Panel({ onSave }) {\n  useEffect(() => { fetch('/api/audit-log', { method: 'GET' }); }, []);\n  return <button onClick={onSave}>Save</button>;\n}\n" });
  assert.equal(result.evidence.length, 1, 'the effect fetch itself is still HTTP evidence');
  assert.deepEqual(result.evidence[0].traceElements, [], 'but no UI element is bound to it');
  assert.equal(result.coverage.dropped.HANDLER_PROP_OR_PARAMETER_UNPROVEN, 1);
});

test('HOTFIX010 JSX positives: native, inline, async inline, cross-file, handler->helper->HTTP, useCallback, event wrapper', () => {
  const result = analyze({ ...API,
    'src/helpers.ts': "import { loadHistory } from './api';\nexport const refresh = () => loadHistory();\n",
    'src/Page.tsx': "import { useCallback } from 'react';\nimport { loadHistory } from './api';\nimport { refresh } from './helpers';\nexport function Page() {\n  const cb = useCallback(async () => { await loadHistory(); }, []);\n  return <div>\n    <button onClick={loadHistory}>1</button>\n    <button onClick={() => loadHistory()}>2</button>\n    <button onClick={async () => await loadHistory()}>3</button>\n    <button onClick={refresh}>5</button>\n    <button onClick={cb}>F</button>\n    <button onClick={e => { e.preventDefault(); loadHistory(); }}>G</button>\n  </div>;\n}\n" });
  assert.deepEqual(traced(result), [7, 8, 9, 10, 11, 12].map(line => `GET /api/history <- button@src/Page.tsx:${line}`).sort());
  assert.equal(result.coverage.traceElementsProduced, 6);
});

test('HOTFIX010 JSX negatives: ambiguous / member / factory / multi-call inline stay out with exact reasons', () => {
  const result = analyze({ ...API,
    'src/Page.tsx': "import { loadHistory } from './api';\nfunction twice() {}\nfunction twice() {}\nexport function Page({ api }) {\n  const make = () => () => loadHistory();\n  return <div>\n    <button onClick={twice}>a</button>\n    <button onClick={api.load}>b</button>\n    <button onClick={make()}>c</button>\n    <button onClick={() => { loadHistory(); loadHistory(); }}>d</button>\n    <button onClick={() => loadHistory(fetch('/x'))}>e</button>\n  </div>;\n}\n" });
  assert.deepEqual(traced(result), []);
  const dropped = result.coverage.dropped;
  assert.equal(dropped.HANDLER_SYMBOL_AMBIGUOUS, 1);
  assert.equal(dropped.HANDLER_MEMBER_EXPRESSION_UNSUPPORTED, 1);
  assert.equal(dropped.HANDLER_FACTORY_CALL_UNSUPPORTED, 1);
  assert.equal(dropped.INLINE_HANDLER_UNSUPPORTED, 2);
});

test('HOTFIX010 custom components: exact forwarding PASS; two targets / not forwarding / library STOP', () => {
  const result = analyze({ ...API,
    'src/ui.tsx': "import { forwardRef } from 'react';\nexport function Button(props) { return <button className=\"btn\" {...props}>{props.children}</button>; }\nexport const Primary = ({ variant, ...rest }) => <Button {...rest}/>;\nexport const IconButton = forwardRef((props, ref) => <span><button ref={ref} {...props}/></span>);\nexport const Twice = ({ primary, ...rest }) => (primary ? <button {...rest}/> : <a {...rest}/>);\nexport function NoFwd({ onClick, children }) { return <button onClick={onClick}>{children}</button>; }\nexport function Wraps(props) { return <button {...props} onClick={() => track()}/>; }\nfunction track() {}\n",
    'src/Page.tsx': "import { loadHistory } from './api';\nimport { Button, Primary, IconButton, Twice, NoFwd, Wraps } from './ui';\nimport { Fancy } from '@design/system';\nexport const Page = () => <div>\n  <Button onClick={loadHistory}>7</Button>\n  <Primary onClick={loadHistory}/>\n  <IconButton onClick={loadHistory}/>\n  <Twice onClick={loadHistory}/>\n  <NoFwd onClick={loadHistory}/>\n  <Wraps onClick={loadHistory}/>\n  <Fancy onClick={loadHistory}/>\n</div>;\n" });
  assert.deepEqual(traced(result), ['GET /api/history <- Button@src/Page.tsx:5', 'GET /api/history <- IconButton@src/Page.tsx:7', 'GET /api/history <- Primary@src/Page.tsx:6']);
  assert.equal(result.coverage.dropped.CUSTOM_COMPONENT_UI_BINDING_UNVERIFIED, 4);
  assert.deepEqual(result.coverage.customComponentReasons, { COMPONENT_LIBRARY_EXTERNAL: 1, COMPONENT_NOT_FORWARDING: 1, COMPONENT_RENDER_CONDITIONAL: 1, COMPONENT_TARGET_OVERRIDES_PROPS: 1 });
});

test('HOTFIX010 pilot JSX injection is AST-only: generics and comparisons are never instrumented', () => {
  const text = "import { useState } from 'react';\nexport function A(props) {\n  const [v] = useState<string>('');\n  const lt = 1 < 2 && v.length<3;\n  return <div><button onClick={() => fetch('/api/x', { method: 'GET' })}>x</button><Unknown/></div>;\n}\n";
  const result = instrumentSource(text, 'src/A.tsx', null, null, '', null, { pilotUiCoverage: true });
  assert.equal(result.mappings.length, 2, 'div and button only');
  assert.match(result.code, /useState<string>\(''\)/u);
  assert.match(result.code, /v\.length<3/u);
  assert.equal((result.code.match(/data-trace-id=/gu) || []).length, 2);
  const legacy = instrumentSource(text, 'src/A.tsx', null, null, '', null);
  assert.equal(legacy.code, instrumentSource(text, 'src/A.tsx', null, null, '', null).code, 'flag-off path is untouched and deterministic');
});

const VIEW = `@model AccountVm
<h2>@Model.Title</h2>
<button id="btnHistory" type="button" class="btn">Islem Gecmisi</button>
<button id="btnStatement" type="button">Ekstre</button>
<button type="button" onclick="loadLimits(); return false;">Limit</button>
<a id="lnkXhr" href="#">xhr</a>
<button id="btnDup">x</button>
<button id="btnTwice">t</button>
@foreach (var item in Model.Items) {
  <button id="btnLoop">@item.Name</button>
}
<button id="@Model.DynId">d</button>
<button id="btnCreated">c</button>
<button id="btnOrphanBound">o</button>
<script>
  function loadLimits() { $.get('/api/accounts/limits'); }
</script>
<script>
  var url = '@Url.Action("X")';
</script>
`;
const SCRIPT = `$(function () {
  $('#btnHistory').off('click').on('click', loadHistory);
  document.getElementById('btnStatement').addEventListener('click', function () {
    $.ajax({ url: '/api/accounts/statement', type: 'POST', data: { a: 1 } });
  });
  const link = document.querySelector('#lnkXhr');
  link.onclick = function () {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/accounts/xhr');
    xhr.send();
  };
  $('#btnDup').click(loadHistory);
  $('#btnLoop').click(loadHistory);
  $('#btnTwice').click(loadHistory);
  $('#btnCreated').click(loadHistory);
  $('.row-btn').click(loadHistory);
  $('#btnOrphanBound').on('click', loadHistory);
});
$(document).on('click', '#btnTwice', loadHistory);
if (window.flag) { $('#btnOrphanBound').click(loadHistory); }
function loadHistory() {
  $.ajax({ url: '/api/accounts/history', type: 'GET', dataType: 'json' });
}
document.body.insertAdjacentHTML('beforeend', '<button id="btnCreated">late</button>');
`;
const RAZOR = { 'Web/Views/Account/Detail.cshtml': VIEW, 'Web/Views/Shared/_Other.cshtml': '<button id="btnDup">y</button>\n', 'Web/wwwroot/js/account.js': SCRIPT };

test('HOTFIX010 Razor + wwwroot JS: exact id bindings, inline onclick, jQuery ajax, XHR', () => {
  const result = analyze(RAZOR);
  assert.deepEqual(traced(result), [
    'GET /api/accounts/history <- button@Web/Views/Account/Detail.cshtml:3',
    'GET /api/accounts/limits <- button@Web/Views/Account/Detail.cshtml:5',
    'GET /api/accounts/xhr <- a@Web/Views/Account/Detail.cshtml:6',
    'POST /api/accounts/statement <- button@Web/Views/Account/Detail.cshtml:4'
  ]);
  const byPath = path => result.evidence.find(item => item.path === path).traceElements[0].runtimeLocator;
  assert.deepEqual(byPath('/api/accounts/history'), { schemaVersion: 'trace.pilot.runtime-locator/1', kind: 'ELEMENT_ID', tag: 'button', id: 'btnHistory',
    attributes: { id: 'btnHistory', type: 'button' }, scripts: [{ kind: 'SCRIPT', path: 'js/account.js', sha256: result.evidence.find(item => item.path === '/api/accounts/history').sourceAnchor.sourceSha256 }] });
  assert.equal(byPath('/api/accounts/limits').kind, 'ONCLICK_ATTRIBUTE');
  assert.equal(byPath('/api/accounts/limits').scripts[0].kind, 'INLINE_SCRIPT');
  assert.equal(result.evidence.find(item => item.path === '/api/accounts/limits').sourceAnchor.file, 'Web/Views/Account/Detail.cshtml', 'inline script claim anchors to the view');
  for (const item of result.evidence) for (const element of item.traceElements) assert.ok(validRuntimeLocator(element.runtimeLocator), 'server grammar accepts every locator');
});

test('HOTFIX010 Razor negatives: duplicate / loop / dynamic id / two bindings / conditional binding / script-created id / class selector', () => {
  const dropped = analyze(RAZOR).coverage.dropped;
  assert.equal(dropped.ELEMENT_ID_NOT_UNIQUE_IN_SOURCE, 1, 'btnDup is in two views');
  assert.equal(dropped.ELEMENT_RENDERED_IN_LOOP, 1, 'btnLoop renders 0..n times');
  assert.equal(dropped.MULTIPLE_CLICK_BINDINGS, 2, 'btnTwice has two bindings; btnOrphanBound has an uncertain one');
  assert.equal(dropped.ELEMENT_ID_ALSO_CREATED_BY_SCRIPT, 1);
  assert.equal(dropped.DOM_SELECTOR_NOT_EXACT_ID, 1);
  assert.equal(dropped.DOM_BINDING_NOT_IN_BOOT_CONTEXT, 1);
});

test('HOTFIX010 jQuery ajax fails closed on a URL-rewriting global hook, stays proven for header-only setup and read-only prefilters', () => {
  const withHook = hook => analyze({ ...RAZOR, 'Web/wwwroot/js/setup.js': hook });
  assert.equal(traced(withHook("$.ajaxSetup({ headers: { 'X-Requested-With': 'XMLHttpRequest' } });\n")).length, 4);
  assert.equal(traced(withHook("(function ($) { $.ajaxPrefilter(function (settings, _, xhr) { var port = settings.port; if (settings.mode === 'abort') { xhr.abort(); } }); })(jQuery);\n")).length, 4);
  for (const hook of [
    "$.ajaxSetup({ url: '/other' });\n",
    "$.ajaxPrefilter(function (options) { options.url = '/v2' + options.url; });\n",
    "(function ($) { $.ajaxPrefilter(function (o) { rewrite(o); }); })(jQuery);\n",
    "$.ajaxTransport('json', function () {});\n",
    "$.ajaxSetup({ beforeSend: function (xhr, settings) { settings.url = '/x'; } });\n"
  ]) {
    const result = withHook(hook);
    assert.deepEqual(traced(result).filter(line => /history|statement/u.test(line)), [], hook);
    assert.ok(result.coverage.httpCallsites.unsupported.JQUERY_AJAX_GLOBALLY_MODIFIED >= 1, hook);
  }
});

test('HOTFIX010 markup scanner: positions are exact, Razor transitions are dynamic, projection keeps offsets', () => {
  const text = '<div>\r\n  <button id="a" type="button" onclick="go(1)">x</button>\r\n  <input id="@x" value="@Model.V">\r\n</div>';
  const parsed = parseServerMarkup(text);
  const button = parsed.elements.find(element => element.tag === 'button');
  assert.deepEqual([button.line, button.column], [2, 2]);
  assert.equal(parsed.elements.find(element => element.tag === 'input').attributes.every(item => item.dynamic), true);
  const projection = inlineScriptProjection(text, parsed);
  assert.equal(projection.text.length, text.length);
  assert.equal(projection.text.indexOf('go(1);'), text.indexOf('go(1)'));
  assert.equal(projection.text.replace(/[\s;]/gu, ''), 'go(1)');
});

test('HOTFIX010 frontend evidence is deterministic and diagnostics are name-free', () => {
  const first = analyze({ ...RAZOR, ...API });
  const second = analyze({ ...RAZOR, ...API });
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  const diagnostics = JSON.stringify(first.coverage);
  for (const secret of ['btnHistory', 'loadHistory', 'Detail.cshtml', 'Islem', 'api/accounts', 'account.js']) assert.equal(diagnostics.includes(secret), false, secret);
});
