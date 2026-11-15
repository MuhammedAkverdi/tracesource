// V12.7-A4: the attribute origin index (source half of dynamic attribute
// provenance). Oracle checks of the attribute grammar, exact spans, duplicate,
// injection, splat and tag-helper flags, whole-set correspondence with the A3
// index, determinism, privacy, and freshness of the browser self-test fixture sets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';
import { buildTemplateOriginIndex } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import {
  attributeSyntax, buildAttributeOriginIndex, mergeAttributeOriginIndexes, rawCapable, CANDIDATE_INJECTION, CANDIDATE_SPREAD, CANDIDATE_TAG_HELPER,
  ATTRIBUTE_CHARACTER_REFERENCE, ATTRIBUTE_CARRIAGE_RETURN, ATTRIBUTE_RAW_CAPABLE, ATTRIBUTE_URL_RESOLUTION, ATTRIBUTE_TAG_HELPER
} from '../../packages/multi-repo-workspace/src/attribute-origin-index.js';
import { a4FixtureBodies, a4FixtureEvidence } from '../../pilot/browser/tests/generate-a4-attribute-origins.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', 'pilot', 'browser', 'tests', 'fixtures', 'v127-a4');

function index(files) {
  const sources = new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text, 'utf8')]));
  const templateIndex = buildTemplateOriginIndex({ repoId: 'bank-web', sources, localSnapshot: null });
  return { templateIndex, text: new Map(Object.entries(files)), attributes: buildAttributeOriginIndex({ repoId: 'bank-web', sources, templateIndex }) };
}

// Source slice of a [line 1-based, column 0-based UTF-16] span.
function slice(text, start, end) {
  const lines = text.split('\n');
  const offset = position => lines.slice(0, position.line - 1).reduce((total, line) => total + line.length + 1, 0) + position.column;
  return text.slice(offset(start), offset(end));
}

test('A4 I1: attribute grammar oracle - only a whole quoted `@member.chain` is RAZOR_MEMBER', () => {
  const syntax = (value, dynamic = value.includes('@'), razor = true) => attributeSyntax({ value, dynamic }, razor);
  assert.equal(syntax('history-action'), 'LITERAL');
  assert.equal(syntax('@Model.AccountId'), 'RAZOR_MEMBER');
  assert.equal(syntax('@account.Id'), 'RAZOR_MEMBER');
  assert.equal(syntax('@ViewBag.Section'), 'RAZOR_MEMBER');
  assert.equal(syntax('@(Model.Flag ? "a" : "b")'), 'RAZOR_EXPLICIT');
  assert.equal(syntax('@(Model.Id)'), 'RAZOR_EXPLICIT');
  for (const value of ['history-action @Model.State', '@Model.A @Model.B', 'x@(Model.A)y', '@Model.A-x', 'a@b.com', '~/x/@Model.P']) {
    assert.equal(syntax(value), 'RAZOR_MIXED', value);
  }
  for (const value of ['@Model.Get()', '@Model.Items[0]', '@ViewData["x"]', '@true', '@false', '@null', '@if', '@Model.X.', '@@escaped', '@Html.Raw(x)', '@await Model.X']) {
    assert.notEqual(syntax(value), 'RAZOR_MEMBER', value);
  }
  assert.equal(syntax('@Model.X', true, false), 'RAZOR_OTHER', "'@' in a static .html file is not Razor");
});

test('A4 I1b: raw-capable Razor fragments (may render raw content that closes the value)', () => {
  // 'a@b.com' is literal text to Razor (email rule); its fragment is member-shaped either way.
  for (const value of ['@Model.AccountId', 'history-action @Model.State', '@Model.A @Model.B', 'x @@ y', 'plain', 'a@b.com']) assert.equal(rawCapable(value), false, value);
  for (const value of ['@RenderBody()', '@(Model.Flag ? "a" : "b")', '@Model.Items[0]', 'x @b(item)', '@Html.Raw(x)', '@true', '@Model.X.', '@ ']) {
    assert.equal(rawCapable(value), true, value);
  }
  const { attributes } = index({ 'Web/Views/Home/Raw.cshtml': '<a class="x" title="@RenderBody()" data-id="@Model.Id">r</a>\n' });
  const flags = Object.fromEntries(attributes.candidates[0].attributes.map(item => [item.name, item.flags & ATTRIBUTE_RAW_CAPABLE]));
  assert.deepEqual(flags, { class: 0, title: ATTRIBUTE_RAW_CAPABLE, 'data-id': 0 });
});

test('A4 I2: exact definition spans, duplicates, quoting and flags from the snapshot bytes', () => {
  const view = [
    '<a class="history-action @Model.State" data-account-id="@Model.AccountId" id=\'@Model.Id\'>',
    '<button class="dup" data-x="one" data-x="@Model.X" disabled>Dup</button>',
    '<mark title=@Model.T>Unquoted</mark>',
    '<b title="Fish &amp; Chips" lang=tr>Enc</b>',
    // Opt out of helper targeting: an unproved start-tag splat otherwise has
    // ComponentTagHelper as a possible producer and is intentionally omitted.
    '<!aside class="spread" @Model.Attributes>Spread</!aside>',
    '<a class="helper" asp-action="History" data-mode="@Model.Mode">Helper</a>',
    '<img src="~/img/logo.png" alt="logo" />'
  ].join('\n') + '\n';
  const { templateIndex, attributes, text } = index({ 'Web/Views/Home/Index.cshtml': view, 'Web/Views/_ViewImports.cshtml': '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n' });
  const source = text.get('Web/Views/Home/Index.cshtml');
  const byLine = new Map(attributes.candidates.filter(item => item.file.endsWith('Index.cshtml'))
    .map(item => [templateIndex.candidates.find(candidate => candidate.candidateId === item.candidateId).start.line, item]));
  for (const record of attributes.candidates) {
    const template = templateIndex.candidates.find(candidate => candidate.candidateId === record.candidateId);
    assert.ok(template, 'every A4 record is an A3 candidate');
    for (const attribute of record.attributes) {
      const definition = slice(record.file.endsWith('Index.cshtml') ? source : text.get(record.file), attribute.start, attribute.end);
      assert.ok(definition.toLowerCase().startsWith(attribute.name), `span starts at the name: ${definition}`);
      if (attribute.valueStart) {
        const value = slice(source, attribute.valueStart, attribute.valueEnd);
        assert.ok(definition.includes(value), 'value span lies inside the definition span');
      }
    }
  }
  const anchor = byLine.get(1);
  assert.deepEqual(anchor.attributes.map(item => [item.name, item.syntax, item.quote]),
    [['class', 'RAZOR_MIXED', '"'], ['data-account-id', 'RAZOR_MEMBER', '"'], ['id', 'RAZOR_MEMBER', '\'']]);
  assert.equal(slice(source, anchor.attributes[1].start, anchor.attributes[1].end), 'data-account-id="@Model.AccountId"');
  assert.equal(slice(source, anchor.attributes[1].valueStart, anchor.attributes[1].valueEnd), '@Model.AccountId');
  assert.equal(anchor.flags, 0);
  const duplicate = byLine.get(2);
  assert.deepEqual(duplicate.attributes.map(item => [item.name, item.occurrences, item.syntax, item.quote]),
    [['class', 1, 'LITERAL', '"'], ['data-x', 2, 'LITERAL', '"'], ['data-x', 2, 'RAZOR_MEMBER', '"'], ['disabled', 1, 'LITERAL', 'NONE']]);
  assert.equal(slice(source, duplicate.attributes[3].start, duplicate.attributes[3].end), 'disabled');
  assert.equal(byLine.get(3).flags & CANDIDATE_INJECTION, CANDIDATE_INJECTION, 'unquoted Razor value can inject attributes');
  const encoded = byLine.get(4).attributes;
  assert.equal(encoded[0].flags & ATTRIBUTE_CHARACTER_REFERENCE, ATTRIBUTE_CHARACTER_REFERENCE);
  assert.equal(encoded[1].quote, 'UNQUOTED');
  assert.equal(byLine.get(5).flags & CANDIDATE_SPREAD, CANDIDATE_SPREAD, 'Razor in the start tag outside values is a splat');
  const helper = byLine.get(6);
  assert.equal(helper.flags & CANDIDATE_TAG_HELPER, CANDIDATE_TAG_HELPER);
  assert.equal(helper.attributes.find(item => item.name === 'asp-action').flags & ATTRIBUTE_TAG_HELPER, ATTRIBUTE_TAG_HELPER);
  assert.equal(byLine.get(7).attributes.find(item => item.name === 'src').flags & ATTRIBUTE_URL_RESOLUTION, ATTRIBUTE_URL_RESOLUTION);
  const cr = index({ 'Web/Views/Home/Cr.cshtml': '<b title="a\r\nb">x</b>\n' }).attributes.candidates[0].attributes[0];
  assert.equal(cr.flags & ATTRIBUTE_CARRIAGE_RETURN, ATTRIBUTE_CARRIAGE_RETURN);
});

test('A4 I3: one record per A3 candidate, deterministic, dictionary guard, no values', () => {
  const files = {
    'Web/Views/Home/Index.cshtml': '<a class="history-action" data-account-id="@Model.AccountId">TR330006100519786457841326</a>\n<p>@Model.Secret</p>\n',
    'Web/Models/Model.cs': 'public class M { public IDictionary<string, object> Attrs { get; } }\n',
    'Web/Helpers/Builder.cs': 'class B { void X() { var t = new TagBuilder("a"); t.MergeAttribute("data-x", "CfDJ8-secret"); } }\n',
    'Web/Views/Home/Plain.html': '<a href="mailto:x@y.z">mail</a>\n'
  };
  const first = index(files);
  const second = index(files);
  assert.equal(canonicalJson(first.attributes), canonicalJson(second.attributes), 'deterministic');
  assert.deepEqual(first.attributes.candidates.map(item => item.candidateId), first.templateIndex.candidates.map(item => item.candidateId).sort());
  assert.deepEqual(first.attributes.guards.map(item => [item.file, item.reason]),
    [['Web/Helpers/Builder.cs', 'ATTRIBUTE_DICTIONARY_PRODUCER'], ['Web/Models/Model.cs', 'ATTRIBUTE_DICTIONARY_PRODUCER']]);
  const merged = mergeAttributeOriginIndexes([first.attributes]);
  assert.equal(merged.candidateSetSha256, sha256(merged.candidates.map(item => item.candidateId).join('\n')));
  const json = canonicalJson(merged);
  for (const value of ['TR330006100519786457841326', 'CfDJ8', 'history-action', 'mailto', 'Secret']) assert.ok(!json.includes(value), value);
  const mail = merged.candidates.find(item => item.file.endsWith('Plain.html'));
  assert.equal(mail.attributes[0].syntax, 'RAZOR_OTHER', "'@' in static HTML is never a Razor member");
});

// HOTFIX-013 x A4: the production analyzers produce the shapes the host A4 cross tests
// assume. A4 confirms only through an exact A3 candidate, so an open PARSER_REPAIR
// candidate of a tag leaves every element of that tag without A4 authority.
test('A4 I5: A3-F1 after HOTFIX-013 - unsafe tags reach A4 only as open PARSER_REPAIR candidates', () => {
  const candidateAt = (built, line) => built.templateIndex.candidates.find(item => item.start.line === line);
  const recordOf = (built, candidate) => built.attributes.candidates.find(item => item.candidateId === candidate.candidateId);
  // A: unsafe unquoted Razor value; C: its literal twin right next to it.
  const unsafe = index({ 'Web/Views/Shared/_Marks.cshtml': '<mark title=@Model.T>Unquoted</mark>\n<mark class="mark-literal" title="x">Literal</mark>\n' });
  const repair = candidateAt(unsafe, 1);
  assert.deepEqual([repair.candidateClass, repair.reason, repair.openAttributes], ['PARSER_REPAIR', 'UNVERIFIED_PARSER_REPAIR', true]);
  assert.equal(recordOf(unsafe, repair).flags & CANDIDATE_INJECTION, CANDIDATE_INJECTION, 'A4 injection flag kept as defense in depth');
  assert.deepEqual(recordOf(unsafe, repair).attributes.map(item => [item.name, item.syntax, item.quote]), [['title', 'RAZOR_MEMBER', 'UNQUOTED']]);
  const twin = candidateAt(unsafe, 2);
  assert.equal(twin.candidateClass, 'LITERAL');
  assert.ok(unsafe.templateIndex.candidates.some(item => item !== twin && item.tag === twin.tag && item.openAttributes),
    'C: an open same-tag candidate coexists with the twin, so A3 cannot select the twin uniquely');
  // B: safe quoted direct member stays a DYNAMIC_ATTRIBUTE candidate with an A4-R3 shaped definition.
  const safe = index({ 'Web/Views/Shared/_Quoted.cshtml': '<mark title="@Model.T">Quoted</mark>\n' });
  const quoted = candidateAt(safe, 1);
  assert.deepEqual([quoted.candidateClass, quoted.openAttributes], ['DYNAMIC_ATTRIBUTE', false]);
  assert.equal(recordOf(safe, quoted).flags, 0);
  assert.deepEqual(recordOf(safe, quoted).attributes.map(item => [item.name, item.syntax, item.quote]), [['title', 'RAZOR_MEMBER', '"']]);
  // D: parser-sensitive whitespace the HTML tokenizer and the scanner read differently.
  for (const [name, separator] of [['VT', '\u000b'], ['NBSP', ' '], ['U+2028', ' ']]) {
    const built = index({ 'Web/wwwroot/t.html': `<mark title=a${separator}class=k>x</mark>\n` });
    const tag = candidateAt(built, 1);
    assert.deepEqual([tag.candidateClass, tag.openAttributes], ['PARSER_REPAIR', true], `${name}: A3 fails closed`);
    assert.ok(recordOf(built, tag), `${name}: the A4 set still covers the candidate (whole-set binding)`);
  }
});

test('A4 I3b: dynamic Anchor/Form source definitions stay outside the closed A3 identity profile', () => {
  const view = [
    '<a id="anchor" asp-action="Index" data-mode="@Model.Mode">x</a>',
    '<form id="form" asp-action="Index" data-mode="@Model.Mode"></form>',
    '<a id="identity" asp-action="Index">x</a>',
    '<form id="form-identity" asp-action="Index" method="post"></form>',
    '<form id="action" asp-action="Index" action="/fixed"></form>',
    '<!a id="optout" data-mode="@Model.Mode">x</!a>',
  ].join('\n') + '\n';
  const built = index({ 'Web/Views/Home/Index.cshtml': view,
    'Web/Views/_ViewImports.cshtml': '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n' });
  const candidateAt = line => built.templateIndex.candidates.find(c => c.file.endsWith('Index.cshtml') && c.start.line === line);
  const recordAt = line => built.attributes.candidates.find(r => r.candidateId === candidateAt(line).candidateId);
  for (const line of [1, 2, 5]) {
    assert.equal(candidateAt(line).candidateClass, 'TRANSFORM');
    assert.equal(candidateAt(line).reason, 'UNVERIFIED_TEMPLATE_TRANSFORM');
    assert.equal(recordAt(line).flags & CANDIDATE_TAG_HELPER, CANDIDATE_TAG_HELPER);
    assert.ok(recordAt(line).attributes.some(a => a.name === 'asp-action'), 'A4 retains the source definition');
  }
  for (const line of [3, 4]) assert.equal(candidateAt(line).candidateClass, 'IDENTITY_TRANSFORM', 'literal identity positives survive');
  assert.equal(candidateAt(6).candidateClass, 'DYNAMIC_ATTRIBUTE', 'opt-out dynamic provenance keeps its ordinary A3 class');
  assert.equal(recordAt(6).flags & CANDIDATE_TAG_HELPER, 0);
  assert.equal(recordAt(1).attributes.find(a => a.name === 'data-mode').syntax, 'RAZOR_MEMBER');
  assert.equal(recordAt(1).attributes.some(a => a.name === 'href'), false, 'generated href has no source attribute span');
});

test('A4 I4: committed self-test fixture sets equal a fresh production build', () => {
  assert.equal(a4FixtureEvidence().workspace.templateOriginIndex.emitters.some(e => e.tags.includes('*')), false,
    'the attribute oracle fixture must not accidentally activate wildcard ComponentTagHelper through its splat');
  const { template, attribute } = a4FixtureBodies();
  assert.equal(readFileSync(join(fixtures, 'a4-template-origins.json'), 'utf8').replace(/\r\n?/gu, '\n'), template + '\n',
    'regenerate with: node pilot/browser/tests/generate-a4-attribute-origins.mjs');
  assert.equal(readFileSync(join(fixtures, 'a4-attribute-origins.json'), 'utf8').replace(/\r\n?/gu, '\n'), attribute + '\n');
  const templates = JSON.parse(template);
  const attributes = JSON.parse(attribute);
  assert.equal(attributes.set.templateSetSha256, templates.setSha256, 'A4 set is bound to the exact A3 set bytes');
  assert.equal(attributes.set.candidates.length, templates.set.candidates.length);
  const evidence = a4FixtureEvidence().workspace.attributeOriginIndex;
  assert.ok(evidence.counts.RAZOR_MEMBER > 20 && evidence.counts.RAZOR_MIXED >= 3 && evidence.counts.injectionCandidates === 1);
  for (const value of ['TR330006100519786457841326', 'CUST-SECRET-9921', 'ACC-100001', 'view', 'accounts']) assert.ok(!attribute.includes(value), value);
});
