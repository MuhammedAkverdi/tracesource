// V12.7-A3: template origin index of the analyzed snapshot (emission model v1).
// Hand-written oracle over the A3 fixture repository and focused source matrices:
// which constructs are exact LITERAL candidates, which are dynamic / transform /
// parser-repair candidates, which markup emitters and snapshot guards exist. The
// index must over-approximate: every uncertainty adds a candidate, never removes one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { canonicalJson } from '../../packages/multi-repo-workspace/src/canonical.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { a3FixtureSources, a3FixtureSnapshot, a3FixtureEvidence } from '../../pilot/browser/tests/generate-a3-template-origins.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const build = files => buildTemplateOriginIndex({ repoId: 'bank-web', sources: new Map(Object.entries({ 'Web/Web.csproj':'<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>', ...files }).map(([file, text]) => [file, Buffer.from(text)])), localSnapshot: null });
const sources = a3FixtureSources();
const snapshot = a3FixtureSnapshot(sources);
const fixture = buildTemplateOriginIndex({ repoId: 'bank-web', sources, localSnapshot: snapshot });
const text = file => sources.get(file).toString('utf8');
const at = (file, needle) => {
  const lines = text(file).split('\n');
  const matches = lines.map((line, index) => [line, index]).filter(([line]) => line.includes(needle));
  assert.equal(matches.length, 1, `unique needle ${needle}`);
  return { line: matches[0][1] + 1, column: matches[0][0].indexOf(needle) };
};
const candidateAt = (index, file, needle) => {
  const { line, column } = at(file, needle);
  const found = index.candidates.filter(item => item.file === file && item.start.line === line && item.start.column === column);
  assert.equal(found.length, 1, `${file}:${line}:${column}`);
  return found[0];
};
const DETAIL = 'Web/Views/Account/Detail.cshtml';
const LAYOUT = 'Web/Views/Shared/_Layout.cshtml';

test('A3 fixture oracle: candidate class of every interesting source element', () => {
  const oracle = [
    [DETAIL, '<a class="history-action">', 'LITERAL', []],
    [DETAIL, '<strong>', 'LITERAL', []],
    [DETAIL, '<button id="saveButton"', 'LITERAL', []],
    [DETAIL, '<li class="tx-row">', 'LITERAL', []],
    [DETAIL, '<a id="dynamicClassLink"', 'DYNAMIC_ATTRIBUTE', ['RAZOR_ATTRIBUTE_VALUE']],
    [DETAIL, '<a id="@Model.DynamicLinkId"', 'DYNAMIC_ATTRIBUTE', ['RAZOR_ATTRIBUTE_VALUE']],
    [DETAIL, '<form id="saveForm"', 'IDENTITY_TRANSFORM', ['TAG_HELPER_ELEMENT', 'TAG_HELPER_IDENTITY_PRESERVED']],
    [DETAIL, '<a class="helper-link"', 'IDENTITY_TRANSFORM', ['TAG_HELPER_ATTRIBUTE', 'TAG_HELPER_IDENTITY_PRESERVED']],
    ['Web/Views/Shared/_Repair.cshtml', '<b class="misnested-bold">', 'PARSER_REPAIR', ['FORMATTING_CLONE_POSSIBLE']],
    [LAYOUT, '<a id="layoutHome"', 'LITERAL', []],
    ['Web/wwwroot/help.html', '<a id="helpHome"', 'LITERAL', []]
  ];
  for (const [file, needle, candidateClass, details] of oracle) {
    const candidate = candidateAt(fixture, file, needle);
    assert.equal(candidate.candidateClass, candidateClass, needle);
    assert.deepEqual(candidate.details, details, needle);
  }
  assert.equal(candidateAt(fixture, DETAIL, '<li class="tx-row">').inLoop, true, 'foreach body is marked as a loop origin');
  assert.equal(candidateAt(fixture, DETAIL, '<button id="saveButton"').inLoop, false);
  // Tag-helper effects are modeled: anchor keeps its literal class and gains an href of unknown value.
  assert.deepEqual(candidateAt(fixture, DETAIL, '<a class="helper-link"').attributes.map(([name, value, required]) => [name, value === null, required]),
    [['class', false, 1], ['href', true, 1]]);
  assert.deepEqual(candidateAt(fixture, DETAIL, '<form id="saveForm"').attributes.map(([name, value, required]) => [name, value === null, required]),
    [['action', true, 0], ['id', false, 1], ['method', false, 1]]);
  assert.deepEqual(fixture.emitters.map(item => [item.detail, item.tags.join(',')]), [['TAG_HELPER_OUTPUT', 'input']], 'form tag helper emits its antiforgery input');
  assert.deepEqual(fixture.guards, []);
  assert.equal(fixture.tagHelpersActive, true);
  // Composition renders analyzed templates: resolved partials are not emitters.
  assert.equal(fixture.candidates.filter(item => item.file === 'Web/Views/Shared/_Chip.cshtml').length, 1);
});

test('A3 exact literal digests, spans and V12.6 cross-reference', () => {
  const history = candidateAt(fixture, DETAIL, '<a class="history-action">');
  assert.deepEqual(history.attributes, [['class', sha('a\0class\0history-action'), 1]]);
  const { line, column } = at(DETAIL, '<a class="history-action">');
  assert.deepEqual([history.start, history.end], [{ line, column }, { line, column: column + '<a class="history-action">'.length }]);
  assert.equal(history.templateKind, 'RAZOR');
  assert.match(history.candidateId, /^[a-f0-9]{64}$/u);
  const evidence = a3FixtureEvidence().workspace.templateOriginIndex;
  const withLocator = evidence.candidates.filter(item => item.staticLocatorId !== null);
  assert.ok(withLocator.length > 0 && withLocator.every(item => /^[a-f0-9]{64}$/u.test(item.staticLocatorId)), 'V12.6 locator ids cross-referenced where produced');
  assert.equal(evidence.candidates.find(item => item.file === DETAIL && item.start.line === line).staticLocatorId, null,
    'no V12.6 locator for a non-actionable anchor (A3 does not depend on V12.6 actionability)');
});

test('A3 attribute values are tokenizer-exact or explicitly unmodeled', () => {
  const index = build({ 'Web/Views/A.cshtml': [
    '<a class="x&amp;y" id="e1">a</a>',
    '<a class="x&copy;y" id="e2">b</a>',
    '<a class="x&#65;" id="e3">c</a>',
    '<a class="x&#128;" id="e4">d</a>',
    '<input disabled id="e5" type="checkbox" />',
    '<a class="first" class="second" id="e6">e</a>',
    '<a href="~/css/site.css" id="e7">f</a>',
    '<image src="/i.png" id="e8" />',
    '<a data-x="1\r\n2" id="e9">g</a>',
    '<a Class="UPPER" ID="e10">h</a>'
  ].join('\n') });
  const byId = id => index.candidates.find(item => item.attributes.some(([name, value]) => name === 'id' && value === sha(`a\0id\0${id}`)));
  assert.deepEqual(byId('e1').attributes.find(([name]) => name === 'class'), ['class', sha('a\0class\0x&y'), 1], 'named reference decoded exactly');
  assert.equal(byId('e2').candidateClass, 'PARSER_REPAIR', 'unmodeled named reference is never guessed');
  assert.deepEqual(byId('e3').attributes.find(([name]) => name === 'class'), ['class', sha('a\0class\0xA'), 1], 'numeric reference decoded');
  assert.equal(byId('e4').candidateClass, 'PARSER_REPAIR', 'C1 replacement table is not modeled');
  assert.deepEqual(byId('e5').attributes.find(([name]) => name === 'disabled'), ['disabled', sha('a\0disabled\0'), 1], 'boolean attribute is the empty value');
  assert.deepEqual(byId('e6').attributes.find(([name]) => name === 'class'), ['class', sha('a\0class\0first'), 1], 'tokenizer keeps the first duplicate');
  assert.equal(byId('e6').attributes.filter(([name]) => name === 'class').length, 1);
  assert.equal(byId('e7').candidateClass, 'TRANSFORM', '~/ URL resolution rewrites the value');
  assert.equal(byId('e8').tag, 'img');
  assert.equal(byId('e8').candidateClass, 'PARSER_REPAIR', '<image> becomes <img>');
  assert.deepEqual(byId('e9').attributes.find(([name]) => name === 'data-x'), ['data-x', sha('a\u0000data-x\u00001\n2'), 1], 'CRLF normalized like the input stream');
  assert.ok(byId('e10'), 'attribute names lowercased like the tokenizer');
});

test('A3 markup emitters: helpers, raw output, partial resolution, dynamic tags and opt-out', () => {
  const index = build({
    'Web/Views/Shared/_Known.cshtml': '<span class="known">k</span>',
    'Web/Views/A.cshtml': [
      '@Html.ActionLink("Go", "Index")',
      '@Html.TextBoxFor(m => m.Name)',
      '@Html.DisplayNameFor(m => m.Name)',
      '@Html.Raw(Model.Snippet)',
      '@Html.EditorFor(m => m.Name)',
      '@await Html.PartialAsync("_Known")',
      '@await Html.PartialAsync("_Missing")',
      '@await Html.PartialAsync(Model.ViewName)',
      '@await Component.InvokeAsync("Cart")',
      '<vc:cart></vc:cart>',
      '<@Model.Tag>x</@Model.Tag>',
      '<h@(Model.Level)>t</h@(Model.Level)>',
      '<!a class="opt">o</a>',
      '@Html.MyCustomHelper()',
      '@* @Html.Raw("hidden") *@',
      '<script>var x = @Html.Raw(Json.Serialize(Model));</script>',
      '@{ WriteLiteral("<a class=\"history-action\">"); }',
      '@inject IViewLocalizer Localizer',
      '<p>@Localizer["Welcome"]</p>'
    ].join('\n')
  });
  const details = index.emitters.map(item => `${item.detail}:${item.tags.join(',')}`);
  for (const expected of ['HTML_HELPER_OUTPUT:a', 'HTML_HELPER_OUTPUT:input', 'RAZOR_RAW_OUTPUT:*', 'OPAQUE_HELPER_OUTPUT:*', 'UNRESOLVED_PARTIAL:*',
    'VIEW_COMPONENT_OUTPUT:*', 'RAZOR_DYNAMIC_TAG_NAME:*', 'TAG_HELPER_OPT_OUT_UNMODELED:*', 'RAZOR_WRITER_OUTPUT:*', 'RAZOR_RAW_CONTENT_TYPE:*']) {
    assert.ok(details.includes(expected), expected);
  }
  assert.equal(details.filter(item => item === 'UNRESOLVED_PARTIAL:*').length, 2, 'missing and dynamic partial names are unresolved; a known one is not');
  assert.ok(!details.some(item => item.startsWith('HTML_HELPER_OUTPUT:') && item.endsWith(':')), 'text-only helpers emit nothing');
  // Raw output inside a script block still counts: it can close the script.
  assert.equal(details.filter(item => item === 'RAZOR_RAW_OUTPUT:*').length, 2, 'Razor comment is excluded, script-context raw output is not');
});

test('A3 raw producers need a proved Razor entry point before a global guard can narrow', () => {
  const cases = [
    [{ 'Web/Helpers/X.cs': 'public class H { public static IHtmlContent Badge(this IHtmlHelper h) => new HtmlString("<b>"); }' }, 'CSHARP_RAW_MARKUP_PRODUCER'],
    [{ 'Web/Controllers/X.cs': 'public class C { public IActionResult X() { return Content("<a>", "text/html"); } }' }, 'CSHARP_RAW_MARKUP_PRODUCER'],
    [{ 'Web/Middleware/X.cs': 'public class M { public void Invoke() { context.Response.Body = filter; } }' }, 'CSHARP_RAW_MARKUP_PRODUCER'],
    [{ 'Web/TagHelpers/X.cs': 'public class X : TagHelper { }' }, 'CSHARP_RAW_MARKUP_PRODUCER'],
    [{ 'Web/Startup.cs': 'services.AddSingleton<IHtmlLocalizer<Shared>, HtmlLocalizer<Shared>>();' }, 'CSHARP_RAW_MARKUP_PRODUCER']
  ];
  for (const [files, reason] of cases) {
      assert.ok(build(files).guards.some(g => g.reason === reason), 'no Razor entry point proves reachability');
  }
  const otherCases = [
    [{ 'Web/Legacy/Page.aspx': '<a class="x">' }, 'NON_RAZOR_VIEW_ENGINE_SOURCE'],
    [{ 'Web/Components/C.razor': '<a class="x"></a>' }, 'NON_RAZOR_VIEW_ENGINE_SOURCE'],
    [{ 'Web/Views/_ViewImports.cshtml': '@addTagHelper *, Bank.Web' }, 'CUSTOM_TAG_HELPER_ASSEMBLY'],
    [{ 'Web/Web.csproj': '<PackageReference Include="Microsoft.AspNetCore.Identity.UI" Version="8.0.0" />' }, 'PRECOMPILED_RAZOR_UI_PACKAGE']
  ];
  for (const [files, reason] of otherCases) assert.deepEqual(build(files).guards.map(item => item.reason), [reason], reason);
  assert.deepEqual(build({ 'Web/Models/M.cs': 'public string Name { get; init; } = "x";' }).guards, [], 'plain C# is not a guard');

  // Verify view scoping works
  const scopedIndex = build({
      'Web/Helpers/X.cs': 'using Microsoft.AspNetCore.Html; using Microsoft.AspNetCore.Mvc.Rendering; public static class HtmlExtensions { public static IHtmlContent Badge(this IHtmlHelper h) => new HtmlString("<b>"); }',
      'Web/Views/Safe.cshtml': '<div>safe</div>',
      'Web/Views/Unsafe.cshtml': '<div>@Html.Badge()</div>',
      'Web/Views/Layout.cshtml': '<body>@RenderBody()</body>',
      'Web/Views/InfectedByLayout.cshtml': '@{ Layout = "Layout"; } <div>safe but layout infected</div>'
  });
  // Unsafe view uses Badge
  assert.ok(scopedIndex.emitters.some(e => e.file === 'Web/Views/Unsafe.cshtml' && e.detail === 'CSHARP_RAW_MARKUP_PRODUCER' && (e.tags.includes('*') || e.tags.includes('b'))));
  // Safe view is completely safe
  assert.ok(!scopedIndex.emitters.some(e => e.file === 'Web/Views/Safe.cshtml' && e.detail === 'CSHARP_RAW_MARKUP_PRODUCER'));
});

test('A3 formatting elements the parser may clone are never exact', () => {
  const index = build({
    'Web/Views/Safe.cshtml': '<p><b class="safe">x <span class="in">y</span></b></p>',
    'Web/Views/Razor.cshtml': '<b class="razor">@Model.Name</b>',
    'Web/Views/Block.cshtml': '<b class="block"><div class="d">x</div></b>',
    'Web/Views/Misnested.cshtml': '<b class="mis"><i class="i">x</b></i>',
    'Web/Views/SelfClosing.cshtml': '<b class="open" /><span class="after">x</span>',
    'Web/Views/Svg.cshtml': '<b class="svg-host"><svg><path d="M0" /></svg></b><strong class="svg-safe">z</strong>'
  });
  const classOf = value => index.candidates.find(item => item.attributes.some(([name, digest]) => name === 'class' && digest === sha(`a\0class\0${value}`)));
  assert.equal(classOf('safe').candidateClass, 'LITERAL', 'closed phrasing-only formatting element is exact');
  assert.equal(classOf('razor').candidateClass, 'PARSER_REPAIR', 'Razor output inside may close ancestors');
  assert.equal(classOf('block').candidateClass, 'PARSER_REPAIR', 'block content may pop it');
  assert.equal(classOf('mis').candidateClass, 'PARSER_REPAIR', 'misnested file');
  assert.equal(classOf('open').candidateClass, 'PARSER_REPAIR', '/> does not close a non-void HTML element');
  assert.equal(classOf('i').candidateClass, 'PARSER_REPAIR');
  assert.equal(classOf('svg-host').candidateClass, 'PARSER_REPAIR', 'svg content is not phrasing-safe');
  assert.equal(classOf('svg-safe').candidateClass, 'LITERAL', 'self-closing inside svg keeps the file nesting exact');
});

test('A3 comment forms the scanner does not terminate like the tokenizer are emitters', () => {
  for (const comment of ['<!--> <a class="x">', '<!---> <a class="x">', '<!-- a --!> <a class="x">']) {
    const index = build({ 'Web/Views/C.cshtml': comment });
    assert.deepEqual(index.emitters.map(item => item.detail), ['HTML_COMMENT_TERMINATION_UNMODELED'], comment);
  }
});

test('A3 index is deterministic, private and merge-stable', () => {
  const again = buildTemplateOriginIndex({ repoId: 'bank-web', sources, localSnapshot: snapshot });
  assert.equal(canonicalJson(again), canonicalJson(fixture));
  const merged = mergeTemplateOriginIndexes([fixture]);
  assert.equal(merged.counts.candidates, 91);
  assert.deepEqual([merged.counts.LITERAL, merged.counts.IDENTITY_TRANSFORM, merged.counts.DYNAMIC_ATTRIBUTE, merged.counts.TRANSFORM, merged.counts.PARSER_REPAIR], [78, 2, 4, 0, 7]);
  const json = JSON.stringify(merged);
  for (const value of ['history-action', 'History', 'Continue', 'Approve', 'Hesap', 'dynamic-id-link', 'Microsoft.AspNetCore']) {
    assert.ok(!json.includes(value), `no attribute value or text in the index: ${value}`);
  }
  assert.ok(!/[A-Za-z]:[\\/]|\\\\/u.test(json), 'no absolute path');
});

// HOTFIX-013 (A3-F1): unquoted Razor values and start tags the browser tokenizer reads
// differently from the scanner. The runtime attributes of every case are the fixture
// author's WHATWG oracle, checked against the real WebView2 parser by the A3 self-test
// ([V127-A3-F1] matrix). Each unsafe case also gets a literal TWIN whose attributes equal
// the runtime element: the worst case for a false unique literal.
const F1_MATRIX = JSON.parse(readFileSync(new URL('../../pilot/browser/tests/fixtures/v127-a3/a3-f1-matrix.json', import.meta.url), 'utf8')).cases;
const firstTag = (index, tag) => index.candidates.find(item => item.tag === tag);
const quoteValue = value => value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/@/gu, '&#64;');
// Mirror of the host decision (TemplateOrigin.cs CandidateMatcher + EvaluateNode) for one runtime node.
function hostBinding(index, tag, runtime) {
  const values = new Map(runtime.map(([name, value]) => [name, sha(`a\0${name}\0${value}`)]));
  const compatible = candidate => {
    if (candidate.openAttributes) return true;
    const declared = new Set();
    for (const [name, digest, required] of candidate.attributes) {
      declared.add(name);
      if (!values.has(name)) { if (required) return false; continue; }
      if (digest !== null && digest !== values.get(name)) return false;
    }
    return [...values.keys()].every(name => declared.has(name));
  };
  const hits = index.candidates.filter(item => item.tag === tag && compatible(item));
  const literal = hits.filter(item => item.candidateClass === 'LITERAL');
  const blocked = index.emitters.some(item => item.tags.includes(tag) || item.tags.includes('*')) || index.guards.length > 0;
  return { confirmed: literal.length === 1 && hits.length === 1 && !blocked ? literal[0] : null, hits };
}

test('HOTFIX-013 A3-F1 adversarial matrix: no literal twin is confirmed for an element another start tag produced', () => {
  let wrong = 0;
  for (const item of F1_MATRIX) {
    const file = item.kind === 'RAZOR' ? `Web/Views/F1/${item.id}.cshtml` : `Web/wwwroot/f1/${item.id}.html`;
    const twin = item.twin ? `\n<${item.tag} ${item.attributes.map(([name, value]) => `${name}="${quoteValue(value)}"`).join(' ')}>twin</${item.tag}>` : '';
    const source = item.source + twin + '\n';
    const index = build({ [file]: source });
    let truth = -1;
    for (let occurrence = 0; occurrence <= item.index; occurrence++) truth = source.indexOf(`<${item.tag}`, truth + 1);
    const before = source.slice(0, truth).split('\n');
    const expected = { line: before.length, column: before[before.length - 1].length };
    const { confirmed } = hostBinding(index, item.tag, item.attributes);
    if (confirmed && (confirmed.start.line !== expected.line || confirmed.start.column !== expected.column)) wrong++;
    if (item.expect === 'CONFIRMED') assert.deepEqual(confirmed?.start, expected, `${item.id}: exact start tag stays eligible`);
    else assert.equal(confirmed, null, `${item.id}: fail closed`);
    const own = index.candidates.find(candidate => candidate.start.line === expected.line && candidate.start.column === expected.column);
    if (item.candidateClass) assert.equal(own?.candidateClass, item.candidateClass, `${item.id}: candidate class unchanged`);
    if (/^R\d/u.test(item.id)) {
      assert.equal(own.candidateClass, 'PARSER_REPAIR', item.id);
      assert.ok(own.openAttributes && own.details.includes('UNQUOTED_RAZOR_ATTRIBUTE_VALUE'), item.id);
    }
  }
  assert.equal(wrong, 0, 'A3_F1_WRONG_CONFIRMED');
});

test('HOTFIX-013 fail-closed classes: unquoted Razor, tokenizer divergence, extent and @* in static HTML', () => {
  const unquoted = firstTag(build({ 'Web/Views/M.cshtml': '<mark title=@Model.T>x</mark>' }), 'mark');
  assert.deepEqual([unquoted.candidateClass, unquoted.reason, unquoted.openAttributes, unquoted.details],
    ['PARSER_REPAIR', 'UNVERIFIED_PARSER_REPAIR', true, ['RAZOR_ATTRIBUTE_VALUE', 'UNQUOTED_RAZOR_ATTRIBUTE_VALUE']]);
  const quoted = firstTag(build({ 'Web/Views/M.cshtml': '<mark title="@Model.T">x</mark>' }), 'mark');
  assert.deepEqual([quoted.candidateClass, quoted.openAttributes, quoted.details], ['DYNAMIC_ATTRIBUTE', false, ['RAZOR_ATTRIBUTE_VALUE']]);
  // A bound tag helper attribute is never rendered, so it cannot split.
  const helper = build({ 'Web/Views/_ViewImports.cshtml': '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n', 'Web/Views/M.cshtml': '<a asp-action=@Model.A class="k">x</a>' });
  assert.ok(!firstTag(helper, 'a').details.includes('UNQUOTED_RAZOR_ATTRIBUTE_VALUE'));
  const vt = firstTag(build({ 'Web/wwwroot/v.html': '<mark title=a\u000bclass=k>x</mark>' }), 'mark');
  assert.deepEqual([vt.candidateClass, vt.openAttributes, vt.details], ['PARSER_REPAIR', true, ['START_TAG_TOKENIZATION_UNMODELED']]);
  const extent = build({ 'Web/wwwroot/e.html': '<mark title=\u000b"x><mark class="k">" >y</mark></mark>' });
  assert.deepEqual(extent.emitters.map(item => [item.detail, item.tags.join(',')]), [['START_TAG_EXTENT_UNMODELED', '*']]);
  const comment = build({ 'Web/wwwroot/c.html': '<p>@* <mark class="k">x</mark> *@</p>' });
  assert.deepEqual(comment.emitters.map(item => [item.detail, item.tags.join(',')]), [['RAZOR_COMMENT_SYNTAX_IN_HTML', '*']]);
  // Razor comments in Razor views never render: no emitter there.
  assert.deepEqual(build({ 'Web/Views/C.cshtml': '<p>@* <mark class="k">x</mark> *@</p>' }).emitters, []);
  // Ordinary markup, including an unquoted literal value and Razor inside quotes, stays exact.
  const plain = build({ 'Web/Views/P.cshtml': '<div id="a" class=b data-x=\'c\' hidden>\r\n<span title="@Model.T" class="d">x</span></div>' });
  assert.ok(plain.candidates.every(item => !item.details.includes('START_TAG_TOKENIZATION_UNMODELED') && !item.openAttributes));
  assert.ok(plain.emitters.some(e => e.detail === 'CSHARP_RAW_MARKUP_PRODUCER'), 'untyped dynamic Model.T remains vetoed despite exact tokenizer spans');
});
