import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createConfidenceMapper, routeMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { projectInteractions, traceConfMap } from '../packages/cli/src/conf-map.js';

// Entirely synthetic; no twin files, expected annotations or GT imports.
const sources = new Map(Object.entries({
  'src/Shop/Shop.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include="../Lib/Lib.csproj" /></ItemGroup></Project>',
  'src/Lib/Lib.csproj':'<Project Sdk="Microsoft.NET.Sdk.Razor"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AddRazorSupportForMvc>true</AddRazorSupportForMvc></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>',
  'src/Lib/NoteViewComponent.cs':'using Microsoft.AspNetCore.Mvc;namespace Widgets;public class NoteViewComponent:ViewComponent { public IViewComponentResult Invoke()=>View(); }',
  'src/Shop/Models/Row.cs':'namespace Shop.Models;public class Row {public int Id {get;set;}}',
  'src/Shop/Controllers/OrdersController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Shop;
[Route("orders")]
public class OrdersController : Controller {
  private readonly IRemote _remote;
  [HttpGet("")] public object List() { return View(); }
  [HttpGet("{id:int}")] public object Details(int id) { return _remote.Find(id); }
  [HttpPost("save")] public object Save() { return _remote.Save(); }
  [HttpGet("alias")] public object Alias() { return View("List"); }
  [HttpGet("elsewhere")] public object Other() { return View("Other"); }
  [HttpGet(UnknownRoute)] public object Dynamic() { return View(); }
}
public interface IRemote {
  [Get("/api/orders/{id}")] object Find(int id);
  [Post("/api/orders")] object Save();
}
[Route("api/orders")]
public class RemoteController {
  [HttpGet("{id:int}")] public object Find(int id) { return null; }
  [HttpPost("")] public object Save() { return null; }
}`,
  'src/Shop/Views/_ViewStart.cshtml': '@{ Layout = "_Layout"; }',
  'src/Shop/Views/_ViewImports.cshtml': '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Shop',
  'src/Shop/Views/Shared/_Layout.cshtml': '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="~/js/app.js"></script>@await Component.InvokeAsync("Note")</body></html>',
  'src/Shop/Views/Orders/List.cshtml': `@model List<Shop.Models.Row>
<div>
  <button type="button" id="local" class="switcher">Open</button>
  <a id="literal" href="/orders/7">Seven</a>
  <a id="order-@row.Id" asp-controller="Orders" asp-action="Details" asp-route-id="@row.Id">Details</a>
  <form method="post" asp-controller="Orders" asp-action="Save" id="save-form"><input id="query"><button type="submit" id="save">Save</button></form>
  <form method="post" asp-controller="Orders" asp-action="Save"><button id="save-handler" type="submit" onclick="alert(1)">Save</button><button id="cancel-handler" type="submit" onclick="event.preventDefault()">Cancel</button></form>
  <button id="inline" type="button" onclick="location.href='/orders/7'">Inline</button>
  <select id="select" onchange="location.href='/orders?sort='+this.value"></select>
  <button id="unknown" type="button" onclick="mystery()">Unknown</button>
  <button id="broken" type="button" onclick="location.href = ">Broken</button>
  <button id="multi" type="button">Multiple</button>
  <button id="wrong-event" type="button" onclick="location.href='/orders/7'">Click only</button>
  <button id="remote" type="button">Fetch</button>
  <button id="query-local" type="button">Click</button>
  <partial name="_Tools" />
  <x-note note-id="notice"></x-note>
  <button id="duplicate" type="button"></button><button id="duplicate" type="button"></button>
</div>`,
  'src/Shop/Views/Orders/Other.cshtml': '<button id="exclusive" type="button" onclick="alert(1)"></button>',
  'src/Shop/Views/Shared/_Tools.cshtml': '<button id="partial" type="button" onclick="alert(1)"></button>',
  'src/Lib/Views/Shared/Components/Note/Default.cshtml': '<button id="component" type="button" onclick="alert(1)"></button>',
  'src/Shop/NoteTagHelper.cs': `using Microsoft.AspNetCore.Razor.TagHelpers;
namespace Shop;
[HtmlTargetElement("x-note")]
public class NoteTagHelper : TagHelper {
  public string NoteId {get;set;}
  public override void Process(TagHelperContext context, TagHelperOutput output) {
    output.Attributes.SetAttribute("id", NoteId);
    output.PostContent.AppendHtml("<button class=\\"dismiss\\" onclick=\\"alert(1)\\"></button>");
  }
}`,
  'src/Shop/wwwroot/js/app.js': `$(document).on('click', '.switcher', function() { $('#panel').toggle(); });
$(document).on('click', '#multi', function() { alert(1); });
$(document).on('click', '#multi', function() { location.href='/orders/7'; });
$(document).on('click', '#remote', function() { fetch('/api/orders', {method:'POST'}); });
$(document).on('keyup', '#query-local', function() { alert(1); });`
}));
let map;
test.before(() => { map = createConfidenceMapper(sources); });
const input = (selector, interaction = 'click', page = '/orders') => ({ id: 'synthetic', page, selector, interaction });
const kinds = r => r.links.map(l => l.kind);
const endpoint = r => r.links.find(l => l.kind === 'ENDPOINT');

test('local delegated handler resolves on the page', () => {
  const r = map(input('#local'));
  assert.equal(r.endpoint, 'YEREL_UI'); assert.equal(endpoint(r), undefined); assert.ok(r.chainConfidence >= .9); assert.equal(r.reviewRequired, false);
});
test('an unavailable explicit view model cannot inherit the local handler confidence', () => {
  const fixture=new Map(sources);fixture.delete('src/Shop/Models/Row.cs');
  const r=createConfidenceMapper(fixture)(input('#local'));
  assert.ok(r.chainConfidence<.9);assert.equal(r.reviewRequired,true);
  assert.ok(r.links.some(l=>l.kind==='UI'&&l.reasons.includes('MODEL_TYPE_UNRESOLVED')));
});
test('literal anchor includes typed Refit and API action', () => {
  const r = map(input('#literal'));
  assert.deepEqual(kinds(r), ['UI', 'ACTION', 'ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION']);
  assert.equal(endpoint(r).symbol, 'GET /orders/{id:int}');
  assert.match(r.links.at(-1).symbol, /^RemoteController.Find/);
});
test('unique Razor source preserves the template but untyped constrained parameters require review', () => {
  const r = map(input('#order-7'));
  assert.equal(endpoint(r).route, '/orders/{id:int}'); assert.ok(r.chainConfidence < .7);
  assert.ok(endpoint(r).reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
  assert.ok(endpoint(r).reasons.includes('DYNAMIC_ROUTE_EXPRESSION'));
  assert.ok(!endpoint(r).reasons.includes('LITERAL_ROUTE'));
  assert.ok(!endpoint(r).reasons.includes('ROUTE_PARAMETER_BINDING_UNIQUE'));
  assert.ok(r.links[0].reasons.includes('DYNAMIC_SELECTOR_OR_LOOP'));
});
test('native form posts and enter submission resolve the same action', () => {
  for (const i of [input('#save'), input('#save-form button[type="submit"]'), input('#query', 'enter-submit')]) {
    const r = map(i); assert.equal(endpoint(r).symbol, 'POST /orders/save');
    assert.match(r.links.find(l => l.kind === 'REFIT').symbol, /^IRemote.Save/);
  }
});
test('inline location assignment resolves an endpoint', () => {
  const r = map(input('#inline')); assert.equal(endpoint(r).route, '/orders/{id:int}'); assert.ok(kinds(r).includes('HANDLER'));
});
test('local onclick on a submit button does not erase native HTTP effect', () => {
  const r = map(input('#save-handler')); assert.equal(endpoint(r).symbol, 'POST /orders/save'); assert.notEqual(endpoint(r).symbol, 'YEREL_UI');
});
test('default-action cancellation remains a low-confidence candidate', () => {
  const r = map(input('#cancel-handler')); assert.ok(r.chainConfidence < .9); assert.ok(endpoint(r).reasons.includes('DEFAULT_ACTION_CANCELLATION_UNVERIFIED'));
});
test('dynamic query values do not make a literal path ambiguous and never enter output', () => {
  const r = map(input('#select', 'change')); assert.equal(endpoint(r).route, '/orders'); assert.ok(endpoint(r).confidence >= .9);
  assert.ok(endpoint(r).reasons.includes('STATIC_ROUTE_DYNAMIC_QUERY'));
  assert.equal(JSON.stringify(r).includes('?sort='), false);
});

test('dynamic path segments still require review even when query-only dynamics do not', () => {
  const fixture = new Map(sources), file = 'src/Shop/Views/Orders/List.cshtml';
  fixture.set(file, fixture.get(file).replace("location.href='/orders?sort='+this.value", "location.href='/orders/'+this.value"));
  const r = createConfidenceMapper(fixture)(input('#select', 'change'));
  assert.ok(r.chainConfidence < .7); assert.ok(endpoint(r).reasons.includes('DYNAMIC_ROUTE_EXPRESSION'));
});
test('unknown effect and malformed JS do not become local UI', () => {
  for (const id of ['unknown', 'broken']) { const r = map(input('#' + id)); assert.equal(r.chainConfidence, 0); assert.equal(endpoint(r), undefined); }
});
test('partial source is located with composition depth', () => {
  const r = map(input('#partial')); assert.match(r.links[0].file, /_Tools.cshtml$/); assert.ok(r.links[0].reasons.some(r => r.startsWith('COMPOSITION_DEPTH_')));
});
test('external ViewComponent source is reached only via invocation', () => {
  const r = map(input('#component')); assert.match(r.links[0].file, /Components\/Note\/Default.cshtml$/);
});
test('TagHelper generated element preserves invocation and generator origins', () => {
  const r = map(input('#notice .dismiss')); assert.equal(r.links[0].symbol, 'button #notice .dismiss');
  const view = 'src/Shop/Views/Orders/List.cshtml', helper = 'src/Shop/NoteTagHelper.cs';
  assert.equal(r.links.filter(l => l.kind === 'UI').length, 1);
  assert.equal(r.links[0].file, view);
  assert.equal(r.links[0].line, sources.get(view).split('\n').findIndex(l => l.includes('<x-note')) + 1);
  assert.equal(r.links[1].kind, 'TAG_HELPER');
  assert.equal(r.links[1].file, helper);
  assert.equal(r.links[1].line, sources.get(helper).split('\n').findIndex(l => l.includes('public class NoteTagHelper')) + 1);
  assert.equal(r.links[1].symbol, 'Shop.NoteTagHelper');
  assert.ok(r.links.filter(l => l.kind === 'UI').every(l => l.confidence >= .9));
});

test('TagHelper inside a ViewComponent binds UI to its multiline invocation in the template', () => {
  const fixture = new Map(sources), view = 'src/Lib/Views/Shared/Components/Note/Default.cshtml';
  fixture.set(view, '@addTagHelper *, Shop\n<div>\n  <x-note\n    note-id="component-notice">\n  </x-note>\n</div>');
  const r = createConfidenceMapper(fixture)(input('#component-notice .dismiss'));
  assert.equal(r.links.filter(l => l.kind === 'UI').length, 1);
  assert.equal(r.links[0].file, view); assert.equal(r.links[0].line, 3);
  assert.equal(r.links[1].kind, 'TAG_HELPER'); assert.equal(r.links[1].symbol, 'Shop.NoteTagHelper');
  assert.ok(r.links[0].confidence >= .9);
  assert.ok(r.links[0].reasons.includes('COMPOSITION_DEPTH_2'));
});

test('TagHelper inside a partial binds UI to the partial invocation rather than the generator', () => {
  const fixture = new Map(sources), view = 'src/Shop/Views/Shared/_Tools.cshtml';
  fixture.set(view, '<div>\n\n<x-note note-id="partial-notice"></x-note>\n</div>');
  const r = createConfidenceMapper(fixture)(input('#partial-notice .dismiss'));
  assert.deepEqual(r.links.filter(l => l.kind === 'UI').map(l => [l.file, l.line]), [[view, 3]]);
  assert.equal(r.links[1].kind, 'TAG_HELPER'); assert.ok(r.chainConfidence >= .9);
});

test('missing, repeated and unresolved-page TagHelper invocations cannot claim a certain template', () => {
  const file = 'src/Shop/Views/Orders/List.cshtml';
  for (const [markup, page] of [
    ['', '/orders'],
    ['<x-note note-id="notice"></x-note>\n<x-note note-id="notice"></x-note>', '/orders'],
    ['<x-note note-id="notice"></x-note>', '/absent']
  ]) {
    const fixture = new Map(sources); fixture.set(file, markup);
    const r = createConfidenceMapper(fixture)(input('#notice .dismiss', 'click', page));
    assert.ok(r.chainConfidence < .7);
    assert.ok(r.links.filter(l => l.kind === 'UI').every(l => l.file === null || l.file.endsWith('.cshtml')));
    assert.ok(r.links.filter(l => l.kind === 'UI').every(l => l.confidence < .7));
  }
});

test('simple Razor path segments bind to one route template for data-href and inline navigation', () => {
  for (const expression of ['@Model.Id', '@(Model.Id)']) {
    const fixture = new Map(sources), file = 'src/Shop/Views/Orders/List.cshtml';
    fixture.set('src/Shop/Models/RouteModel.cs', 'namespace Shop.Models; public class RouteModel { public int Id {get;set;} }');
    fixture.set(file, fixture.get(file).replace('@model List<Shop.Models.Row>', '@model Shop.Models.RouteModel') + `<button id="data-route" data-href="/orders/${expression}"></button><button id="inline-route" onclick="location.href='/orders/${expression}'"></button>`);
    fixture.set('src/Shop/wwwroot/js/app.js', fixture.get('src/Shop/wwwroot/js/app.js') + `\n$(document).on('click', '#data-route', function(){ location.href=$(this).data('href'); });`);
    const mapper = createConfidenceMapper(fixture);
    for (const selector of ['#data-route', '#inline-route']) {
      const r = mapper(input(selector));
      assert.equal(endpoint(r).route, '/orders/{id:int}'); assert.ok(endpoint(r).confidence >= .9);
      assert.ok(endpoint(r).reasons.includes('RAZOR_ROUTE_TEMPLATE_UNIQUE'));
    }
  }
});

test('Razor method calls, partial segments and ambiguous route templates remain low', () => {
  for (const path of ['/orders/@Model.GetId()', '/orders/x-@Model.Id', '/@Model.Path']) {
    const fixture = new Map(sources), file = 'src/Shop/Views/Orders/List.cshtml';
    fixture.set(file, fixture.get(file) + `<button id="unsafe-route" onclick="location.href='${path}'"></button>`);
    assert.ok(createConfidenceMapper(fixture)(input('#unsafe-route')).chainConfidence < .7);
  }
  const fixture = new Map(sources);
  fixture.set('src/Shop/Controllers/DuplicateController.cs', 'class DuplicateController { [HttpGet("/orders/{key:int}")] object Other(int key) => null; }');
  fixture.set('src/Shop/Views/Orders/List.cshtml', sources.get('src/Shop/Views/Orders/List.cshtml') + '<a id="ambiguous-route" href="/orders/@Model.Id"></a>');
  assert.ok(createConfidenceMapper(fixture)(input('#ambiguous-route')).chainConfidence < .7);
});

test('Razor-looking literals in external JavaScript are not rendered Razor route parameters', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', sources.get('src/Shop/Views/Orders/List.cshtml') + '<button id="external-razor" type="button"></button>');
  fixture.set('src/Shop/wwwroot/js/app.js', sources.get('src/Shop/wwwroot/js/app.js') + `\n$(document).on('click', '#external-razor', function(){ location.href='/orders/@Model.Id'; });`);
  const r = createConfidenceMapper(fixture)(input('#external-razor'));
  assert.ok(r.chainConfidence < .7);
  assert.ok(!endpoint(r).reasons.includes('RAZOR_ROUTE_TEMPLATE_UNIQUE'));
});

test('visibility-only TagHelper if retains a unique template origin; replacement branches do not', () => {
  const file = 'src/Shop/NoteTagHelper.cs';
  for (const visibilityOnly of [true, false]) {
    const fixture = new Map(sources);
    fixture.set(file, sources.get(file).replace('output.PostContent.AppendHtml(', 'if (NoteId != null) { output.PostContent.AppendHtml(')
      .replace('  }\n}', visibilityOnly ? '    }\n  }\n}' : '    } else { output.SuppressOutput(); }\n  }\n}'));
    const r = createConfidenceMapper(fixture)(input('#notice .dismiss'));
    assert.equal(r.links.filter(l => l.kind === 'UI').every(l => l.confidence >= .9), visibilityOnly);
    if (!visibilityOnly) assert.ok(r.chainConfidence < .7);
  }
});

test('two conditional fragments with the same selector cannot claim one origin', () => {
  const fixture = new Map(sources), file = 'src/Shop/NoteTagHelper.cs';
  fixture.set(file, sources.get(file).replace('  }\n}', '    if (NoteId != null) output.PostContent.AppendHtml("<button class=\\"dismiss\\"></button>");\n  }\n}'));
  assert.ok(createConfidenceMapper(fixture)(input('#notice .dismiss')).chainConfidence < .7);
});

test('fixed TagHelper wrapper names preserve descendant origin and the rendered tag selector', () => {
  const fixture = new Map(sources), file = 'src/Shop/NoteTagHelper.cs';
  fixture.set(file, sources.get(file).replace('output.Attributes.SetAttribute', 'output.TagName="section";\n    output.Attributes.SetAttribute'));
  const mapper = createConfidenceMapper(fixture);
  const r = mapper(input('section#notice .dismiss'));
  assert.ok(r.links.filter(l => l.kind === 'UI').every(l => l.confidence >= .9));
  assert.equal(mapper(input('x-note#notice .dismiss')).chainConfidence, 0);
  const opaque = new Map(fixture);
  opaque.set('src/Shop/Views/Orders/List.cshtml', sources.get('src/Shop/Views/Orders/List.cshtml') + '<x-note id="wrapper-literal" onclick="alert(1)"></x-note>');
  opaque.set(file, fixture.get(file).replace('output.TagName="section";', 'output.TagName="section"; Mutate(output);'));
  assert.ok(createConfidenceMapper(opaque)(input('section#wrapper-literal')).links[0].confidence < .7);
  fixture.set(file, fixture.get(file).replace('output.TagName="section"', 'output.TagName=GetTagName()'));
  assert.ok(createConfidenceMapper(fixture)(input('#notice .dismiss')).chainConfidence < .7);
});

test('opaque fragment producers and competing attribute setters keep TagHelper origins low', () => {
  const file = 'src/Shop/NoteTagHelper.cs';
  for (const statement of ['output.PostContent.AppendHtml(GetMarkup());', 'output.Attributes.SetAttribute("id", "other");', 'Mutate(output);']) {
    const fixture = new Map(sources);
    fixture.set(file, sources.get(file).replace('  }\n}', `    ${statement}\n  }\n}`));
    const r = createConfidenceMapper(fixture)(input('#notice .dismiss'));
    assert.ok(r.chainConfidence < .7);
  }
});
test('duplicate selector remains unresolved', () => { const r = map(input('#duplicate')); assert.equal(r.chainConfidence, 0); assert.equal(r.links[0].candidateCount, 2); });
test('another page cannot supply an otherwise unique selector', () => { const r = map(input('#exclusive')); assert.equal(r.chainConfidence, 0); });
test('unknown page is marked for review rather than assigned high confidence', () => { const r = map(input('#partial', 'click', '/absent')); assert.ok(r.chainConfidence < .9); });
test('wrong interaction does not use onclick', () => { const r = map(input('#wrong-event', 'change')); assert.equal(r.chainConfidence, 0); });
test('multiple handlers reduce confidence', () => { const r = map(input('#multi')); assert.equal(r.links.filter(l => l.kind === 'HANDLER').length, 2); assert.ok(r.chainConfidence < .9); });
test('fetch uses explicit HTTP method', () => { const r = map(input('#remote')); assert.equal(endpoint(r).method, 'POST'); });
test('action delegation returns the delegated template', () => { const r = map(input('#local', 'click', '/orders/alias')); assert.equal(r.endpoint, 'YEREL_UI'); assert.equal(endpoint(r), undefined); });
test('unsupported selector and missing source remain unresolved', () => { for (const s of ['button:nth-child(1)', '#missing']) assert.equal(map(input(s)).chainConfidence, 0); });
test('route matching respects integer constraints, query and unsupported constraints', () => {
  assert.equal(routeMatches('/orders/{id:int}', '/orders/7?x=y'), true);
  assert.equal(routeMatches('/orders/{id:int}', '/orders/no'), false);
  assert.equal(routeMatches('/orders/{id:int}', '/orders/{dynamic}'), true);
  assert.equal(routeMatches('/orders/{id:custom}', '/orders/7'), false);
});
test('ID is only output identity; all link results are independent of it', () => {
  const a = map({ ...input('#local'), id: 'first' }), b = map({ ...input('#local'), id: 'second' });
  assert.deepEqual(a.links, b.links); assert.equal(a.chainConfidence, b.chainConfidence);
});
test('only the four allowlisted properties are accessed', () => {
  const row = { ...input('#local') }; Object.defineProperty(row, 'forbiddenAnnotation', { get() { throw new Error('annotation read'); } });
  assert.deepEqual(projectInteractions([row]), [input('#local')]);
});
test('invalid/traversal/duplicate IDs fail before writes', () => {
  for (const id of ['../escape', 'summary', '', 'a/b', 'NUL', 'con', 'LPT1']) assert.throws(() => projectInteractions([{ ...input('#local'), id }]), /CONF_MAP_ID_INVALID/);
  assert.throws(() => projectInteractions([input('#local'), input('#local')]), /CONF_MAP_ID_INVALID/);
  assert.throws(() => projectInteractions([{ ...input('#local'), id: 'Case' }, { ...input('#local'), id: 'case' }]), /CONF_MAP_ID_INVALID/);
});
test('same snapshot produces byte-equivalent mappings', () => { assert.deepEqual(map(input('#literal')), map(input('#literal'))); });
test('unsupported multi-part child selector does not broaden to descendants', () => { assert.equal(map(input('div > #save-form > button')).chainConfidence, 0); });
test('nonliteral route attribute cannot be promoted to root route', () => { assert.equal(map(input('#local', 'click', '/')).chainConfidence < .9, true); });
test('forbidden annotations do not change projected inputs', () => {
  assert.deepEqual(projectInteractions([{ ...input('#local'), privateEvaluation: 'first' }]), projectInteractions([{ ...input('#local'), privateEvaluation: 'second' }]));
});
test('CLI creates deterministic case and summary artifacts, refuses stale output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conf-map-test-'));
  try {
    for (const [path, text] of sources) { const file = join(dir, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); }
    writeFileSync(join(dir, 'corpus.json'), JSON.stringify([input('#local'), { ...input('#literal'), id: 'other' }]));
    const summary = traceConfMap({ twin: dir, out: join(dir, 'result-a') });
    const other = traceConfMap({ twin: dir, out: join(dir, 'result-b') });
    assert.equal(summary.total, 2); assert.equal(summary.confirmed, null); assert.equal(summary.wrongConfirmed, null); assert.equal(summary.wrongEvaluation, 'NOT_EVALUATED'); assert.deepEqual(summary, other);
    // The local UI's source declaration is independent of missing Refit
    // attributes; the remote branch still requires those missing symbols.
    assert.equal(summary.coreHighConfidence, 1); assert.equal(summary.dataApplicable, 0); assert.equal(summary.dataHighConfidence, 0);
    assert.ok(summary.cases.find(c=>c.id==='synthetic').coreConfidence>=.9);
    assert.equal(summary.cases.find(c=>c.id==='other').coreConfidence,.88);
    assert.ok(summary.cases.every(c => c.coreConfidence === c.chainConfidence && c.dataConfidence === 1 && !c.dataApplicable));
    assert.deepEqual(readdirSync(join(dir, 'result-a')), ['other.json', 'summary.json', 'synthetic.json']);
    assert.equal(readFileSync(join(dir, 'result-a/other.json'), 'utf8'), readFileSync(join(dir, 'result-b/other.json'), 'utf8'));
    assert.throws(() => traceConfMap({ twin: dir, out: join(dir, 'result-a') }), /CONF_MAP_OUTPUT_NOT_EMPTY/);
    assert.throws(() => traceConfMap({ twin: dir, out: join(dir, 'src/nested') }), /CONF_MAP_OUTPUT_OVERLAP/);
    // Explicit cases input works without any corpus file and cannot be overwritten.
    rmSync(join(dir, 'corpus.json'));
    writeFileSync(join(dir, 'inputs.json'), JSON.stringify([input('#local')]));
    const fromCases = traceConfMap({ twin: dir, cases: join(dir, 'inputs.json'), out: join(dir, 'result-a'), overwrite: true });
    assert.equal(fromCases.total, 1);
    assert.deepEqual(readdirSync(join(dir, 'result-a')), ['summary.json', 'synthetic.json']);
    assert.throws(() => traceConfMap({ twin: dir, cases: join(dir, 'inputs.json'), out: dir, overwrite: true }), /CONF_MAP_OUTPUT_OVERLAP/);
    writeFileSync(join(dir, 'result-a/foreign.txt'), 'preserve');
    assert.throws(() => traceConfMap({ twin: dir, cases: join(dir, 'inputs.json'), out: join(dir, 'result-a'), overwrite: true }), /CONF_MAP_OUTPUT_INVALID/);
    assert.equal(readFileSync(join(dir, 'result-a/foreign.txt'), 'utf8'), 'preserve');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('handler registration and action expression retain separate exact lines', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/wwwroot/js/app.js', `$(document).on('click', '#local',
  function() {
    $('#panel').show();
  });`);
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.equal(result.links.find(l => l.kind === 'HANDLER').line, 1);
  assert.equal(result.links.find(l => l.kind === 'ACTION').line, 3);
  assert.equal(result.endpoint, 'YEREL_UI');
  assert.equal(result.chainConfidence, Math.min(...result.links.map(l => l.confidence)));
});

test('local classification requires an effect, and absent handler stays low confidence', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/wwwroot/js/app.js', `$(document).on('click', '#local', function() { $('#panel').val(); });`);
  const mapper = createConfidenceMapper(fixture);
  for (const selector of ['#local', '#multi']) {
    const result = mapper(input(selector));
    assert.ok(result.chainConfidence < .7);
    assert.equal(result.links.some(l => l.kind === 'ENDPOINT'), false);
  }
});

test('named inline function action points into its own script', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<button id="local"
  onclick="openPanel()">Open</button>`);
  fixture.set('src/Shop/wwwroot/js/app.js', `function openPanel() {
  $('#panel').show();
}`);
  const result = createConfidenceMapper(fixture)(input('#local'));
  const handler = result.links.find(l => l.kind === 'HANDLER'), action = result.links.find(l => l.kind === 'ACTION');
  assert.equal(handler.line, 1); assert.match(handler.file, /app.js$/);
  assert.equal(handler.binding.line, 2); assert.match(handler.binding.file, /List.cshtml$/);
  assert.ok(handler.reasons.includes('NAMED_HANDLER_UNIQUE'));
  assert.equal(action.line, 2); assert.match(action.file, /app.js$/);
});

test('inline effects retain the Razor binding while named forwarding resolves the external body', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<button id="local" onclick="alert(1)"></button>`);
  let result = createConfidenceMapper(fixture)(input('#local'));
  assert.equal(result.links.find(l => l.kind === 'HANDLER').file, 'src/Shop/Views/Orders/List.cshtml');
  assert.ok(result.links.find(l => l.kind === 'HANDLER').reasons.includes('INLINE_EVENT'));
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<button id="local" onclick="return openPanel('x')"></button>`);
  fixture.set('src/Shop/wwwroot/js/app.js', `\nfunction openPanel(value) { alert(value); }`);
  result = createConfidenceMapper(fixture)(input('#local'));
  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.equal(handler.file, 'src/Shop/wwwroot/js/app.js'); assert.equal(handler.line, 2);
  assert.equal(handler.binding.file, 'src/Shop/Views/Orders/List.cshtml'); assert.equal(handler.binding.line, 1);
  assert.ok(result.chainConfidence >= .9);
});

test('ambiguous or unloaded forwarding declarations cannot claim a unique external handler', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<button id="local" onclick="openPanel()"></button><script src="/lib/jquery.js"></script><script src="~/js/extra.js"></script>`);
  fixture.set('src/Shop/wwwroot/js/app.js', 'function openPanel() { alert(1); }');
  fixture.set('src/Shop/wwwroot/js/extra.js', 'function openPanel() { alert(2); }');
  let result = createConfidenceMapper(fixture)(input('#local'));
  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler.confidence < .7); assert.ok(handler.reasons.includes('NAMED_HANDLER_AMBIGUOUS'));
  assert.equal(handler.binding, undefined); assert.ok(result.chainConfidence < .7);
  fixture.set('src/Shop/Views/Shared/_Layout.cshtml', '@RenderBody()');
  fixture.set('src/Shop/Views/Orders/List.cshtml', '<button id="local" onclick="openPanel()"></button>');
  result = createConfidenceMapper(fixture)(input('#local'));
  assert.equal(result.chainConfidence, 0);
  assert.equal(result.links.find(l => l.kind === 'HANDLER').binding, undefined);
});

test('syntax errors in the forwarded handler script prevent high confidence', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', '<button id="local" onclick="openPanel()"></button>');
  fixture.set('src/Shop/wwwroot/js/app.js', 'function openPanel() { alert(1); }\nconst broken = ;');
  const result = createConfidenceMapper(fixture)(input('#local'));
  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler.confidence < .7); assert.ok(handler.reasons.includes('JAVASCRIPT_SYNTAX_ERRORS'));
  assert.equal(result.chainConfidence, 0);
});

const backendProgram=registrations=>`using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;using Shop;
var builder=WebApplication.CreateBuilder();var services=builder.Services;services.AddControllersWithViews();
${registrations}
var app=builder.Build();app.MapControllers();`;
function backendFixture({ duplicateDi = false, dynamicTable = false, apply = true, missingDi = false } = {}) {
  const fixture = new Map(sources);
  const file = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('public class RemoteController {', 'public class RemoteController { private readonly IOrderService _service; public RemoteController(IOrderService service){_service=service;}')
    .replace('[HttpGet("{id:int}")] public object Find(int id) { return null; }', '[HttpGet("{id:int}")]\n  public object Find(int id) { return _service.Load(id); }'));
  fixture.set('src/Shop/Backend.cs', `namespace Shop;
public interface IOrderService { object Load(int id); }
public class OrderService : IOrderService {
  private readonly IOrderRepository _repository; public OrderService(IOrderRepository repository){_repository=repository;}
  [Marker]
  public object Load(int id) => _repository.Read(id);
}
public interface IOrderRepository { object Read(int id); }
public class OrderRepository : IOrderRepository {
  private readonly OrdersContext _context;
  [Marker]
  public object Read(int id) { return _context.Orders.Find(id); }
}
public class Order { }
public class OrdersContext {
  public DbSet<Order> Orders {get;set;}
  public void OnModelCreating(ModelBuilder builder) { ${apply ? 'builder.ApplyConfiguration(new OrderConfiguration());' : ''} }
}
public class OrderConfiguration : IEntityTypeConfiguration<Order> {
  public void Configure(EntityTypeBuilder<Order> builder) { builder.ToTable(${dynamicTable ? 'TableName' : '"OrderRows", "ledger"'}); }
}
${duplicateDi ? 'public class OtherService : IOrderService { public object Load(int id) => null; }' : ''}`);
  fixture.set('src/Shop/Program.cs', backendProgram(`${missingDi ? '' : 'services.AddScoped<IOrderService, OrderService>();'}
services.AddScoped<IOrderRepository, OrderRepository>();
${duplicateDi ? 'services.AddScoped<IOrderService, OtherService>();' : ''}`));
  return fixture;
}

test('DI call chain extends through repository, context, configuration and literal schema.table', () => {
  const fixture = backendFixture(), result = createConfidenceMapper(fixture)(input('#literal'));
  assert.deepEqual(kinds(result).slice(-5), ['SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']);
  assert.equal(result.links.at(-1).symbol, 'ledger.OrderRows');
  for (const kind of ['WEB_ACTION', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'ENTITY_CONFIG']) {
    const l = result.links.find(l => l.kind === kind);
    const line = fixture.get(l.file).split('\n')[l.line - 1];
    assert.match(line, /public .*\(/);
    if (kind !== 'WEB_ACTION') assert.doesNotMatch(line.trimStart(), /^\[/);
  }
});

test('copied markup resolves through the page action and its own project view', () => {
  const fixture = new Map(sources);
  fixture.set('src/Other/Other.csproj', '<Project />');
  fixture.set('src/Other/Views/Orders/List.cshtml', '<button id="local" onclick="alert(2)"></button>');
  fixture.set('src/Shop/Views/Orders/Other.cshtml', '<button id="local" onclick="alert(3)"></button>');
  const mapper = createConfidenceMapper(fixture);
  const first = mapper(input('#local')), second = mapper(input('#local', 'click', '/orders/elsewhere'));
  assert.equal(first.links[0].file, 'src/Shop/Views/Orders/List.cshtml');
  assert.equal(second.links[0].file, 'src/Shop/Views/Orders/Other.cshtml');
  assert.ok(first.links[0].confidence >= .9);
});

test('a selector unique to one conditional view cannot resolve the page at high confidence', () => {
  const fixture = new Map(sources), file = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('return View();', 'if (flag) return View("Other"); return View();'));
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.ok(result.links[0].reasons.includes('PAGE_VIEW_AMBIGUOUS'));
  assert.ok(result.links[0].confidence < .7); assert.ok(result.chainConfidence < .7);
});

test('dynamic view names and side-effect action calls cannot prove a rendered view', () => {
  for (const body of ['string name = GetViewName(); return View(name);', 'List(); return NotFound();']) {
    const fixture = new Map(sources), file = 'src/Shop/Controllers/OrdersController.cs';
    fixture.set(file, fixture.get(file).replace('return View("List");', body));
    const result = createConfidenceMapper(fixture)(input('#local', 'click', '/orders/alias'));
    assert.ok(result.links[0].confidence < .7);
    assert.ok(!result.links[0].reasons.includes('PAGE_ROUTE_MATCH'));
  }
});

test('an untyped View argument cannot silently prove the conventional view', () => {
  const fixture = new Map(sources), file = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('return View();', 'var name = ComputeName(); return View(name);'));
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.ok(result.links[0].reasons.includes('VIEW_ARGUMENT_TYPE_UNRESOLVED'));
  assert.ok(result.links[0].confidence < .7); assert.ok(result.chainConfidence < .7);
});

test('partial lookup prefers the current view directory and excludes unrelated views', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/_Tools.cshtml', '<button id="scoped" onclick="alert(1)"></button>');
  fixture.set('src/Shop/Views/Unrelated/_Tools.cshtml', '<button id="other-scope" onclick="alert(1)"></button>');
  const mapper = createConfidenceMapper(fixture);
  assert.equal(mapper(input('#scoped')).links[0].file, 'src/Shop/Views/Orders/_Tools.cshtml');
  assert.equal(mapper(input('#other-scope')).chainConfidence, 0);
  assert.equal(mapper(input('#partial')).chainConfidence, 0);
});

test('unresolved composition and all uncertain layers cap the chain below .70', () => {
  const fixture = new Map(sources);
  fixture.delete('src/Shop/Views/Shared/_Tools.cshtml');
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.ok(result.links[0].reasons.includes('COMPOSITION_UNRESOLVED'));
  assert.ok(result.chainConfidence < .7);
  for (const selector of ['#multi', '#unknown']) {
    const r = map(input(selector));
    assert.ok(r.chainConfidence < .7);
    assert.equal(r.chainConfidence, Math.min(...r.links.map(l => l.confidence)));
  }
});

test('native submit keeps selected control UI and the owning form on distinct exact lines', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<form id="owner" method="post" action="/orders/save">
  <input id="enter">
  <button id="default-submit">Send</button>
</form>
<button id="external-submit" form="owner" type="submit">Send</button>`);
  const mapper = createConfidenceMapper(fixture);
  for (const [selector, interaction, line] of [['#default-submit', 'click', 3], ['#enter', 'enter-submit', 2], ['#external-submit', 'click', 5]]) {
    const result = mapper(input(selector, interaction));
    assert.equal(result.links[0].line, line);
    assert.equal(result.links[0].formOwner.line, 1);
    assert.equal(result.links.filter(l=>l.kind==='FORM'&&l.line===1).length,1);
    assert.ok(!result.links.some(l=>l.symbol==='native form submit'));
    assert.equal(endpoint(result).symbol, 'POST /orders/save');
  }
});

test('call argument types select the exact repository overload through DI', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('object Read(int id);', 'object Read(int id); object Read(string id);')
    .replace('public object Read(int id)', 'public object Read(string id) { return _context.Wrong.Find(id); }\n  public object Read(int id)')
    .replace('public DbSet<Order> Orders', 'public DbSet<Order> Wrong {get;set;}\n  public DbSet<Order> Orders'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const repositories = result.links.filter(l => l.kind === 'REPOSITORY');
  assert.equal(repositories.length, 1); assert.match(repositories[0].symbol, /Read\(int id\)/);
  assert.ok(repositories[0].reasons.includes('CALL_ARGUMENT_TYPES_SYNTAX'));
  assert.ok(repositories[0].reasons.includes('INTERFACE_METHOD_SIGNATURE_MATCH'));
  assert.equal(result.links.filter(l => l.kind === 'DBSET').length, 1);
  assert.match(result.links.find(l => l.kind === 'DBSET').symbol, /\.Orders:/);
});

test('unknown repository argument types retain overload candidates with reduced confidence', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('_repository.Read(id)', '_repository.Read(GetValue())')
    .replace('object Read(int id);', 'object Read(int id); object Read(string id);')
    .replace('public object Read(int id)', 'public object Read(string id) { return null; }\n  public object Read(int id)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const repositories = result.links.filter(l => l.kind === 'REPOSITORY');
  assert.equal(repositories.length, 2);
  assert.ok(repositories.every(l => l.confidence < .7 && l.reasons.includes('BACKEND_OVERLOAD_AMBIGUOUS')));
});

test('named arguments select the repository signature by parameter name and type', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('_repository.Read(id)', '_repository.Read(id: id)')
    .replace('object Read(int id);', 'object Read(int id); object Read(string value);')
    .replace('public object Read(int id)', 'public object Read(string value) { return null; }\n  public object Read(int id)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const repositories = result.links.filter(l => l.kind === 'REPOSITORY');
  assert.equal(repositories.length, 1); assert.match(repositories[0].symbol, /Read\(int id\)/);
});

test('an unresolved form destination still retains the form owner and selected control lines', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<form asp-controller="Missing" asp-action="Missing">
<button id="control">Send</button>
</form>`);
  const result = createConfidenceMapper(fixture)(input('#control'));
  assert.equal(result.links[0].line, 2);
  assert.equal(result.links[0].formOwner.line, 1);
  assert.ok(result.chainConfidence < .7);
});

test('DI binds the declared interface signature before implementation-only overloads', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('object Read(int id);', 'object Read(long id);')
    .replace('_repository.Read(id)', '_repository.Read(id: id)')
    .replace('public object Read(int id)', 'public object Read(int id) { return null; }\n  public object Read(long key)')
    .replace('return _context.Orders.Find(id)', 'return _context.Orders.Find(key)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const repositories = result.links.filter(l => l.kind === 'REPOSITORY');
  assert.equal(repositories.length, 1); assert.match(repositories[0].symbol, /Read\(long key\)/);
  assert.ok(repositories[0].reasons.includes('INTERFACE_METHOD_SIGNATURE_MATCH'));
  assert.equal(result.links.filter(l => l.kind === 'DBSET').length, 1);
});

test('parameterless DI methods keep the complete database chain', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs', controller = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(controller, fixture.get(controller).replace('_service.Load(id)', '_service.Load()'));
  fixture.set(file, fixture.get(file).replaceAll('Load(int id)', 'Load()').replace('_repository.Read(id)', '_repository.Read(1)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.match(result.links.find(l => l.kind === 'SERVICE').symbol, /Load\(\)/);
  assert.equal(result.links.at(-1).symbol, 'ledger.OrderRows');
});

test('ambiguous explicit form owners cannot become a high-confidence local action', () => {
  const fixture = new Map(sources);
  fixture.set('src/Shop/Views/Orders/List.cshtml', `<form id="owner"></form><form id="owner"></form>
<button id="control" form="owner" onclick="alert(1)">Send</button>`);
  const result = createConfidenceMapper(fixture)(input('#control'));
  assert.ok(result.links.some(l => l.kind === 'FORM' && l.reasons.includes('FORM_OWNER_UNRESOLVED')));
  assert.equal(result.chainConfidence, 0);
});

test('multiple DI implementations are retained as distinct low-confidence candidates', () => {
  const result = createConfidenceMapper(backendFixture({ duplicateDi: true }))(input('#literal'));
  const serviceLinks = result.links.filter(l => l.kind === 'SERVICE');
  assert.equal(serviceLinks.length, 2);
  assert.ok(serviceLinks.every(l => l.confidence < .7 && l.reasons.includes('DI_MULTIPLE_IMPLEMENTATIONS')));
  assert.ok(result.chainConfidence < .7);
});

test('missing DI, dynamic table and unbound configuration cannot claim high confidence', () => {
  const noDi = createConfidenceMapper(backendFixture({ missingDi: true }))(input('#literal'));
  const candidates=noDi.links.filter(l=>l.kind==='SERVICE');
  assert.ok(candidates.some(l=>l.reasons.includes('SINGLE_CONCRETE_IMPLEMENTATION_INFERRED')));
  assert.ok(candidates.every(l=>l.confidence<.7));assert.ok(noDi.chainConfidence<.7);assert.equal(noDi.reviewRequired,true);
  const dynamic = createConfidenceMapper(backendFixture({ dynamicTable: true }))(input('#literal'));
  assert.ok(dynamic.links.some(l => l.reasons.includes('TABLE_NAME_DYNAMIC'))); assert.equal(dynamic.chainConfidence, 0);
  const unbound = createConfidenceMapper(backendFixture({ apply: false }))(input('#literal'));
  assert.ok(unbound.links.some(l => l.reasons.includes('CONFIG_APPLICATION_UNVERIFIED'))); assert.ok(unbound.chainConfidence < .7);
});

test('all called Refit routes appear with separate call reasons', () => {
  const fixture = new Map(sources), file = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('return _remote.Find(id);', '_remote.Save(); return _remote.Find(id);'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const refits = result.links.filter(l => l.kind === 'REFIT');
  assert.equal(refits.length, 2);
  assert.ok(refits.every(l => l.reasons.includes('MULTIPLE_API_CALLS')));
  assert.notEqual(refits[0].reasons.find(r => r.startsWith('API_CALL_')), refits[1].reasons.find(r => r.startsWith('API_CALL_')));
  assert.equal(result.links.filter(l => l.kind === 'API_ACTION').length, 2);
});

test('delegated conventional View uses the requested action and external handler from that view', () => {
  const fixture = new Map(sources), controller = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(controller, fixture.get(controller).replace('return View("List");', 'return List();'));
  fixture.set('src/Shop/Views/Orders/Alias.cshtml', '<button id="local" type="button" class="switcher"></button>');
  fixture.set('src/Shop/Views/Orders/List.cshtml', '<button id="local" onclick="alert(1)"></button>');
  const result = createConfidenceMapper(fixture)(input('#local', 'click', '/orders/alias'));
  assert.equal(result.links[0].file, 'src/Shop/Views/Orders/Alias.cshtml');
  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.equal(handler.file, 'src/Shop/wwwroot/js/app.js');
  assert.ok(handler.reasons.includes('JQUERY_SELECTOR_BINDING'));
  assert.ok(result.chainConfidence >= .9);
});

test('delegated conventional view cannot fall back to the called action markup', () => {
  const fixture = new Map(sources), controller = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(controller, fixture.get(controller).replace('return View("List");', 'return List();'));
  fixture.set('src/Shop/Views/Orders/Alias.cshtml', '<span id="different"></span>');
  assert.equal(createConfidenceMapper(fixture)(input('#local', 'click', '/orders/alias')).chainConfidence, 0);
  fixture.delete('src/Shop/Views/Orders/Alias.cshtml');
  assert.ok(createConfidenceMapper(fixture)(input('#local', 'click', '/orders/alias')).links[0].confidence < .7);
});

test('a script path is scoped to its view project when other projects have the same asset name', () => {
  const fixture = new Map(sources);
  fixture.set('src/Other/wwwroot/js/app.js', "$(document).on('click', '.switcher', function() { alert(2); });");
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.equal(result.links.filter(l => l.kind === 'HANDLER').length, 1);
  assert.equal(result.links.find(l => l.kind === 'HANDLER').file, 'src/Shop/wwwroot/js/app.js');
});

test('awaited unique declared return type distinguishes a View model from a dynamic view name', () => {
  const fixture = new Map(sources), controller = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(controller, fixture.get(controller).replace('return View();', 'var rows = await _remote.Rows(); return View(rows);')
    .replace('public interface IRemote {', 'public interface IRemote { Task<List<Row>> Rows();'));
  assert.ok(createConfidenceMapper(fixture)(input('#local')).chainConfidence >= .9);
  fixture.set(controller, fixture.get(controller).replace('Task<List<Row>> Rows()', 'Task<string> Rows()'));
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.ok(result.chainConfidence < .7);
  assert.ok(result.links[0].reasons.includes('VIEW_NAME_DYNAMIC'));
});

test('a uniquely resolved static DI database chain can reach the high band', () => {
  const result = createConfidenceMapper(backendFixture())(input('#literal'));
  assert.ok(result.chainConfidence >= .9);
  for (const kind of ['REFIT', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    assert.ok(result.links.find(l => l.kind === kind).confidence >= .9, kind);
  }
});

test('multiple uniquely resolved API branches retain each call without an ambiguity penalty', () => {
  const fixture = new Map(sources), controller = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(controller, fixture.get(controller).replace('return _remote.Find(id);', '_remote.Save(); return _remote.Find(id);'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.chainConfidence >= .9);
  assert.equal(result.links.filter(l => l.kind === 'REFIT').length, 2);
  assert.ok(result.links.filter(l => l.kind === 'REFIT').every(l => l.confidence >= .9 && l.reasons.includes('API_BRANCH_TARGET_UNIQUE')));
});

test('one missing route among multiple API branches cannot be hidden by a resolved sibling', () => {
  const fixture = new Map(sources), controller = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(controller, fixture.get(controller).replace('return _remote.Find(id);', '_remote.Save(); return _remote.Find(id);').replace('[Post("/api/orders")]', '[Post("/api/missing")]'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.equal(result.links.filter(l => l.kind === 'REFIT').length, 2);
  assert.equal(result.chainConfidence, 0); assert.ok(result.links.some(l => l.reasons.includes('API_ROUTE_UNRESOLVED')));
});

test('explicit model argument and a project at repository root retain conventional view lookup', () => {
  const fixture = new Map([...sources].map(([file, text]) => [file.startsWith('src/Shop/') ? file.slice('src/Shop/'.length) : file.replace('src/Lib/', 'libraries/Widgets/'), text.replace('../Lib/Lib.csproj','libraries/Widgets/Lib.csproj')]));
  const file = 'Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('return View();', 'return View(model: "a model string");'));
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.equal(result.links[0].file, 'Views/Orders/List.cshtml');
  assert.ok(result.chainConfidence >= .9);
});

test('generic repo mode discovers arbitrary project paths and requires external output and explicit cases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conf-map-repo-'));
  try {
    const root = join(dir, 'arbitrary-source');
    for (const [path, text] of sources) {
      const file = join(root, path.replace('src/Shop/', 'apps/Portal/').replace('src/Lib/', 'libraries/Widgets/'));
      mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text.replace('../Lib/Lib.csproj','../../libraries/Widgets/Lib.csproj'));
    }
    const cases = join(dir, 'inputs.json'); writeFileSync(cases, JSON.stringify([input('#local')]));
    assert.throws(() => traceConfMap({ repo: root, out: join(dir, 'missing-cases') }), /CONF_MAP_ARGUMENTS_REQUIRED/);
    assert.throws(() => traceConfMap({ repo: root, twin: root, cases, out: join(dir, 'both') }), /CONF_MAP_ARGUMENTS_INVALID/);
    assert.throws(() => traceConfMap({ repo: root, cases, out: join(root, 'output') }), /CONF_MAP_OUTPUT_OVERLAP/);
    const summary = traceConfMap({ repo: root, cases, out: join(dir, 'result') });
    assert.equal(summary.total, 1);
    const result = JSON.parse(readFileSync(join(dir, 'result/synthetic.json')));
    assert.equal(result.links[0].file, 'apps/Portal/Views/Orders/List.cshtml');
    assert.ok(result.chainConfidence >= .9);
    assert.ok(result.links.some(l => l.reasons.includes('ROSLYN_SOURCE_DECLARATION_INDEPENDENT')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the API composition root retains DI ownership through a separate Core project', () => {
  const fixture = backendFixture(), backend = 'src/Shop/Backend.cs';
  fixture.set('libraries/Domain/Domain.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  fixture.set('libraries/Domain/Backend.cs', fixture.get(backend)); fixture.delete(backend);
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.chainConfidence >= .9);
  for (const kind of ['SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) assert.ok(result.links.some(l => l.kind === kind && l.file === 'libraries/Domain/Backend.cs'));
  const wrongProject = 'libraries/Other/Program.cs';
  fixture.set('libraries/Other/Other.csproj', '<Project />');
  fixture.set(wrongProject, fixture.get('src/Shop/Program.cs')); fixture.delete('src/Shop/Program.cs');
  const unresolved = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(unresolved.chainConfidence < .7);assert.equal(unresolved.reviewRequired,true);
  const candidates=unresolved.links.filter(l=>l.kind==='SERVICE');
  assert.ok(candidates.some(l=>l.reasons.includes('SINGLE_CONCRETE_IMPLEMENTATION_INFERRED')));
  assert.ok(candidates.every(l=>l.confidence<.7));
});

test('identical complete snapshots at ASCII and Turkish spaced paths are byte equivalent; missing shared sources are diagnosed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conf-map-relocation-'));
  try {
    const fixture = backendFixture(), backend = 'src/Shop/Backend.cs';
    fixture.set('libraries/Domain/Domain.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AssemblyName>Domain</AssemblyName></PropertyGroup></Project>');
    fixture.set('libraries/Domain/Backend.cs', fixture.get(backend)); fixture.delete(backend);
    fixture.set('src/Shop/Shop.csproj', fixture.get('src/Shop/Shop.csproj').replace('</Project>', '<ItemGroup><Reference Include="Domain"><HintPath>../../lib/Domain.dll</HintPath></Reference></ItemGroup></Project>'));
    const cases = join(dir, 'inputs.json');
    writeFileSync(cases, JSON.stringify([input('#literal'), { ...input('#local'), id: 'local' }]));
    const roots = ['ascii/source', 'Türkçe İıŞş boşluklu/kaynak', 'incomplete/source'];
    const summaries = roots.map((name, index) => {
      const root = join(dir, name), out = join(dir, 'out-' + index);
      for (const [path, text] of fixture) {
        if (index === 2 && path.startsWith('libraries/Domain/')) continue;
        const file = join(root, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text);
      }
      const summary = traceConfMap({ repo: root, cases, out });
      assert.equal(summary.total, 2);
      return summary;
    });
    assert.ok(summaries[0].sourceWarnings.every(w => w.code === 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE'));
    assert.equal(summaries[0].highConfidence, 1);
    assert.ok(summaries[0].cases.find(c => c.id === 'local').chainConfidence >= .9);
    for (const file of readdirSync(join(dir, 'out-0'))) assert.deepEqual(readFileSync(join(dir, 'out-0', file)), readFileSync(join(dir, 'out-1', file)), file);
    assert.notEqual(summaries[0].sourceSha256, summaries[2].sourceSha256);
    assert.deepEqual(summaries[2].sourceWarnings.filter(w => w.code !== 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE'), [{ code: 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE', file: 'src/Shop/Shop.csproj', reference: 'Domain' }]);
    assert.equal(summaries[2].unresolved, 1);
    // A missing project reference also stays a warning even without a DLL hint.
    const project = join(dir, roots[2], 'src/Shop/Shop.csproj');
    writeFileSync(project, fixture.get('src/Shop/Shop.csproj').replace('<Reference Include="Domain"><HintPath>../../lib/Domain.dll</HintPath></Reference>', '<ProjectReference Include="../../libraries/Domain/Domain.csproj" />'));
    const missingProject = traceConfMap({ repo: join(dir, roots[2]), cases, out: join(dir, 'out-project') });
    assert.equal(missingProject.sourceWarnings[0].code, 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE');
    assert.equal(missingProject.unresolved, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Turkish CLI help and safe errors preserve codes and exit status', () => {
  const run = args => spawnSync(process.execPath, ['scripts/conf-map.mjs', ...args], { encoding: 'utf8', windowsHide: true });
  const help = run(['--help']); assert.equal(help.status, 0); assert.match(help.stdout, /Kullanım:/); assert.match(help.stdout, /bütün kaynak projeleri/);
  const invalid = run(['--unknown']); assert.equal(invalid.status, 1); assert.match(invalid.stderr, /CONF_MAP_ARGUMENTS_INVALID: Komut seçenekleri/); assert.equal(invalid.stdout, '');
  const missing = run([]); assert.equal(missing.status, 1); assert.match(missing.stderr, /CONF_MAP_ARGUMENTS_REQUIRED:/);
  const packageError = spawnSync(process.execPath, ['scripts/package-conf-map.mjs'], { encoding: 'utf8', windowsHide: true });
  assert.equal(packageError.status, 1); assert.match(packageError.stderr, /CONF_MAP_PACKAGE_ARGUMENTS_INVALID: Paketleme/); assert.doesNotMatch(packageError.stderr, /at file:|Error:/);
});

test('core and data minima are separate and absent data is explicitly neutral', () => {
  for (const result of [map(input('#local')), map(input('#literal')), createConfidenceMapper(backendFixture())(input('#literal'))]) {
    const data = result.links.filter(l => ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind));
    const core = result.links.filter(l => !data.includes(l));
    assert.equal(result.coreConfidence, Math.min(...core.map(l => l.confidence)));
    assert.equal(result.dataConfidence, data.length ? Math.min(...data.map(l => l.confidence)) : 1);
    assert.equal(result.dataApplicable, data.length > 0);
    assert.equal(result.chainConfidence, Math.min(result.coreConfidence, result.dataConfidence));
    assert.equal(result.chainConfidence, Math.min(...result.links.map(l => l.confidence)));
  }
});

function twoTableFixture() {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('public DbSet<Order> Orders', 'public DbSet<AuditRow> Logs {get;set;}\n  public DbSet<Order> Orders')
    .replace('builder.ApplyConfiguration(new OrderConfiguration());', 'builder.ApplyConfiguration(new OrderConfiguration()); builder.ApplyConfiguration(new AuditConfiguration());') + `
public class AuditRow { }
public class AuditConfiguration : IEntityTypeConfiguration<AuditRow> {
  public void Configure(EntityTypeBuilder<AuditRow> builder) { builder.ToTable("AuditRows"); }
}`);
  return fixture;
}

test('multiple repositories retain every table and lower only the data segment', () => {
  const fixture = twoTableFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('private readonly IOrderRepository _repository;', 'private readonly IOrderRepository _repository; private readonly IAuditRepository _audit;')
    .replace('OrderService(IOrderRepository repository){_repository=repository;}', 'OrderService(IOrderRepository repository,IAuditRepository audit){_repository=repository;_audit=audit;}')
    .replace('=> _repository.Read(id);', '{ _audit.Read(id); return _repository.Read(id); }') + `
public interface IAuditRepository { object Read(int id); }
public class AuditRepository : IAuditRepository {
  private readonly OrdersContext _context;
  public object Read(int id) => _context.Logs.Find(id);
}`);
  fixture.set('src/Shop/Program.cs', fixture.get('src/Shop/Program.cs').replace('var app=','services.AddScoped<IAuditRepository, AuditRepository>();\nvar app='));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.deepEqual(result.links.filter(l => l.kind === 'TABLE').map(l => l.symbol).sort(), ['AuditRows', 'ledger.OrderRows']);
  assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
  assert.ok(result.links.filter(l => l.kind === 'REPOSITORY').every(l => l.reasons.includes('MULTIPLE_REPOSITORY_CALLS')));
});

test('writes expose all touched tables without claiming a complete EF write effect', () => {
  const fixture = twoTableFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('return _context.Orders.Find(id);', '_context.Logs.Add(new AuditRow()); _context.SaveChangesAsync(); return _context.Orders.Find(id);'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
  assert.deepEqual(result.links.filter(l => l.kind === 'TABLE').map(l => l.symbol).sort(), ['AuditRows', 'ledger.OrderRows']);
  assert.ok(result.links.filter(l => l.kind === 'TABLE').every(l => l.reasons.includes('DATA_WRITE_EFFECTS_UNVERIFIED')));
});

test('a write HTTP action cannot borrow a read path to certify its affected table', () => {
  const fixture = backendFixture(), file = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('[HttpPost("")] public object Save() { return null; }', '[HttpPost("")] public object Save() { return _service.Load(1); }'));
  const result = createConfidenceMapper(fixture)(input('#save'));
  assert.ok(result.dataApplicable); assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
  assert.ok(result.links.find(l => l.kind === 'TABLE').reasons.includes('HTTP_WRITE_TARGET_UNVERIFIED'));
});

test('DTO member argument types select a repository overload without choosing its sibling table', () => {
  const fixture = twoTableFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('_repository.Read(id)', '_repository.Read(new Query { Key = id }.Key)')
    .replace('object Read(int id);', 'object Read(int id); object Read(string id);')
    .replace('public object Read(int id)', 'public object Read(string id) => _context.Logs.Find(id);\n  public object Read(int id)') + '\npublic class Query { public int Key {get;set;} }');
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.equal(result.links.filter(l => l.kind === 'REPOSITORY').length, 1);
  assert.match(result.links.find(l => l.kind === 'REPOSITORY').symbol, /Read\(int id\)/);
  assert.deepEqual(result.links.filter(l => l.kind === 'TABLE').map(l => l.symbol), ['ledger.OrderRows']);
  assert.ok(result.dataConfidence >= .9);
});

test('unknown overload arguments preserve both data branches and cap their table confidence', () => {
  const fixture = twoTableFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('_repository.Read(id)', '_repository.Read(GetUnknown())')
    .replace('object Read(int id);', 'object Read(int id); object Read(string id);')
    .replace('public object Read(int id)', 'public object Read(string id) => _context.Logs.Find(id);\n  public object Read(int id)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const tables = result.links.filter(l => l.kind === 'TABLE' && l.symbol !== null);
  assert.deepEqual(tables.map(l => l.symbol).sort(), ['AuditRows', 'ledger.OrderRows']);
  assert.ok(tables.every(l => l.confidence < .7 && l.reasons.includes('DATA_CALL_TARGET_AMBIGUOUS')));
  assert.equal(result.coreConfidence, 0); assert.equal(result.dataConfidence, 0);
  assert.ok(result.links.some(l => l.kind === 'UNRESOLVED')); // GetUnknown() has no visible implementation.
});

test('named reordered arguments and argument counts bind the declared signature', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('_repository.Read(id)', '_repository.Read(label: "x", id: id)')
    .replace('object Read(int id);', 'object Read(int id); object Read(int id, string label); object Read(string id, int label);')
    .replace('public object Read(int id)', 'public object Read(int id) => null;\n  public object Read(string id, int label) => null;\n  public object Read(int id, string label)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  const repositories = result.links.filter(l => l.kind === 'REPOSITORY');
  assert.equal(repositories.length, 1); assert.match(repositories[0].symbol, /Read\(int id, string label\)/);
  assert.ok(result.dataConfidence >= .9);
});

test('closed generic DI substitutes entity types and preserves literal table names', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replaceAll('IOrderRepository', 'IRepository<Order>').replaceAll('OrderRepository', 'Repository<T>')
    .replace('public interface IRepository<Order>', 'public interface IRepository<T>')
    .replace('Repository<T> : IRepository<Order>', 'Repository<T> : IRepository<T>')
    .replace('_context.Orders.Find(id)', '_context.Set<T>().Find(id)'));
  fixture.set('src/Shop/Program.cs', backendProgram('services.AddScoped<IOrderService, OrderService>(); services.AddScoped<IRepository<Order>, Repository<Order>>();'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
  assert.ok(result.links.some(l => l.kind === 'REPOSITORY' && /Repository<(?:Shop\.)?Order>/.test(l.symbol)));
  assert.deepEqual(result.links.filter(l => l.kind === 'TABLE').map(l => l.symbol), ['ledger.OrderRows']);
  assert.ok(result.links.find(l => l.kind === 'TABLE').reasons.includes('GENERIC_REPOSITORY_SEMANTICS_UNVERIFIED'));
  const set = result.links.find(l => l.kind === 'DBSET');
  assert.match(fixture.get(set.file).split('\n')[set.line - 1], /DbSet<Order> Orders/);
});

test('unresolved generic repository is an explicit data gap', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('private readonly IOrderRepository _repository;', 'private readonly IRepository<Order> _repository;'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.dataApplicable); assert.equal(result.dataConfidence, 0); assert.ok(result.coreConfidence < .9);
  assert.equal(result.reviewRequired,true);
  assert.ok(result.links.some(l=>l.kind==='UNRESOLVED'&&l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')));
  assert.ok(result.links.some(l => l.reasons.includes('GENERIC_REPOSITORY_BINDING_UNRESOLVED')));
});

test('direct service DbContext access retains its service and exposes low confidence data', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('private readonly IOrderRepository _repository;', 'private readonly OrdersContext _context;')
    .replace('OrderService(IOrderRepository repository){_repository=repository;}', 'OrderService(OrdersContext context){_context=context;}')
    .replace('=> _repository.Read(id);', '=> _context.Orders.Find(id);'));
  fixture.set('src/Shop/Program.cs', fixture.get('src/Shop/Program.cs') + '\nservices.AddScoped<Shop.OrdersContext>();');
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.match(result.links.find(l => l.kind === 'SERVICE').symbol, /^OrderService\.Load/);
  assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
  assert.equal(result.links.find(l => l.kind === 'TABLE').symbol, 'ledger.OrderRows');
  assert.ok(result.links.find(l => l.kind === 'TABLE').reasons.includes('DIRECT_CONTEXT_ACCESS'));
});

test('context writes infer known entity tables but unresolved entity writes fail closed', () => {
  for (const known of [true, false]) {
    const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
    fixture.set(file, fixture.get(file).replace('return _context.Orders.Find(id);', `_context.Add(${known ? 'new Order()' : 'GetUnknown()'}); _context.SaveChangesAsync(); return null;`));
    const result = createConfidenceMapper(fixture)(input('#literal'));
    assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
    if (known) assert.equal(result.links.find(l => l.kind === 'TABLE').symbol, 'ledger.OrderRows');
    else { assert.equal(result.dataConfidence, 0); assert.ok(result.links.some(l => l.reasons.includes('CONTEXT_ENTITY_UNRESOLVED'))); }
  }
});

test('repository opaque data access is a visible data gap', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('return _context.Orders.Find(id);', 'return ExternalQuery(id);'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.coreConfidence >= .9); assert.equal(result.dataConfidence, 0);
  assert.ok(result.links.some(l => l.reasons.includes('REPOSITORY_DATA_ACCESS_UNRESOLVED')));
});

test('repeated calls to one repository retain their origins and require data review', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('=> _repository.Read(id);', '{ _repository.Read(1); return _repository.Read(id); }'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.equal(result.links.filter(l => l.kind === 'REPOSITORY').length, 2);
  assert.equal(result.links.filter(l => l.kind === 'TABLE').length, 2);
  assert.ok(result.coreConfidence >= .9); assert.ok(result.dataConfidence < .7);
});

test('context Set entity without a declared DbSet property still resolves its table', () => {
  const fixture = backendFixture(), file = 'src/Shop/Backend.cs';
  fixture.set(file, fixture.get(file).replace('class OrdersContext {', 'class OrdersContext : DbContext {')
    .replace('public DbSet<Order> Orders {get;set;}', '').replace('_context.Orders.Find(id)', '_context.Set<Order>().Find(id)'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.equal(result.links.find(l => l.kind === 'TABLE').symbol, 'ledger.OrderRows');
  const dbset = result.links.find(l => l.kind === 'DBSET');
  assert.match(fixture.get(dbset.file).split('\n')[dbset.line - 1], /Set<Order>/);
});

test('B1-H01 direct Web service calls traverse visible implementations and database links', () => {
  const fixture = backendFixture(), file = 'src/Shop/Controllers/OrdersController.cs';
  fixture.set(file, fixture.get(file).replace('private readonly IRemote _remote;', 'private readonly IOrderService _service; public OrdersController(IOrderService service){_service=service;}')
    .replace('return _remote.Find(id);', 'return _service.Load(id);'));
  const result = createConfidenceMapper(fixture)(input('#literal'));
  assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.symbol.startsWith('OrderService.Load')));
  assert.ok(result.links.some(l => l.kind === 'TABLE' && l.symbol === 'ledger.OrderRows'));
  assert.ok(result.chainConfidence >= .9);
});

test('B1-H01 omitted Refit and backend sources without DI remain explicit unknown continuations', () => {
  const file = 'src/Shop/Controllers/OrdersController.cs';
  const refitMissing = new Map(sources);
  refitMissing.set(file, refitMissing.get(file).replace(/public interface IRemote \{[\s\S]*?\n\}/, ''));
  const serviceMissing = backendFixture();
  serviceMissing.delete('src/Shop/Backend.cs'); serviceMissing.delete('src/Shop/Program.cs');
  for (const fixture of [refitMissing, serviceMissing]) {
    const result = createConfidenceMapper(fixture)(input('#literal'));
    assert.ok(result.links.some(l => l.kind === 'UNRESOLVED' && l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')));
    assert.equal(result.chainConfidence, 0); assert.equal(result.dataConfidence, 0);
    assert.ok(result.dataApplicable); assert.ok(result.reviewRequired);
  }
});

test('B1-H02 delegation validates strict ancestor roots including missing and sibling containers', () => {
  for (const [root, valid] of [['document', true], ["'#actual'", true], ["'#missing'", false], ["'#sibling'", false], ["'#delegated'", false]]) {
    const fixture = new Map(sources);
    fixture.set('src/Shop/Views/Orders/List.cshtml', '<div id="actual"><button id="delegated" type="button"></button></div><div id="sibling"></div>');
    fixture.set('src/Shop/wwwroot/js/app.js', `$(${root}).on('click','#delegated',function(){alert(1);});`);
    const result = createConfidenceMapper(fixture)(input('#delegated'));
    const handler = result.links.find(l => l.kind === 'HANDLER');
    assert.ok(handler.reasons.includes(valid ? 'JQUERY_ROOT_VERIFIED' : 'JQUERY_ROOT_UNRESOLVED'));
    assert.equal(result.chainConfidence >= .9, valid);
  }
});

test('B1-H03 source literals, query, fragment and receiver arguments never leave the mapper', () => {
  const fixture = new Map(sources), marker = 'AUDIT_NON_SECRET_MARKER';
  fixture.set('src/Shop/wwwroot/js/app.js', `$(document).on('click','#local',function(){ $('#${marker}').hide(); fetch('/orders/7?token=${marker}#${marker}'); });`);
  const result = createConfidenceMapper(fixture)(input('#local'));
  assert.equal(JSON.stringify(result).includes(marker), false);
  assert.equal(result.links.find(l => l.kind === 'ACTION').symbol, 'fetch(...)');
  assert.equal(endpoint(result).route, '/orders/{id:int}');
  const local = new Map(fixture);
  local.set('src/Shop/wwwroot/js/app.js', `$(document).on('click','#local',function(){ $('#${marker}').hide(); });`);
  const localResult = createConfidenceMapper(local)(input('#local'));
  assert.equal(JSON.stringify(localResult).includes(marker), false);
  assert.equal(localResult.links.find(l => l.kind === 'ACTION').symbol, '$().hide(...)');
  const unknown = new Map(fixture);
  unknown.set('src/Shop/wwwroot/js/app.js', `$(document).on('click','#local',function(){fetch('/${marker}?q=${marker}');});`);
  assert.equal(JSON.stringify(createConfidenceMapper(unknown)(input('#local'))).includes(marker), false);
  const form = new Map(sources);
  form.set('src/Shop/Views/Orders/List.cshtml', `<form id="${marker}" action="/orders/7" method="post"><button id="go" type="submit"></button></form>`);
  assert.equal(JSON.stringify(createConfidenceMapper(form)(input('#go'))).includes(marker), false);
  const verb = new Map(fixture);
  verb.set('src/Shop/wwwroot/js/app.js', `$(document).on('click','#local',function(){fetch('/orders/7', {method:'${marker}'});});`);
  assert.equal(JSON.stringify(createConfidenceMapper(verb)(input('#local'))).includes(marker), false);
  const typed = backendFixture(), backend = 'src/Shop/Backend.cs';
  typed.set(backend, typed.get(backend).replaceAll('int id', `int /*${marker}*/ id`).replace('DbSet<Order> Orders', `DbSet<Order /*${marker}*/> Orders`));
  assert.equal(JSON.stringify(createConfidenceMapper(typed)(input('#literal'))).includes(marker), false);
});

test('B1-H01 a constructed external dependency and opaque data continuation stay unresolved', () => {
  const file = 'src/Shop/Controllers/OrdersController.cs';
  for(const continuation of ['new MissingGateway().Load(id)', 'MissingGateway.Load(id)', 'Bank.Hidden.MissingGateway.Load(id)']) {
    const constructed = new Map(sources);
    constructed.set(file, constructed.get(file).replace('return _remote.Find(id);', 'return '+continuation+';'));
    const result = createConfidenceMapper(constructed)(input('#literal'));
    assert.ok(result.links.some(l => l.kind === 'UNRESOLVED')); assert.equal(result.chainConfidence, 0);
  }
  const data = backendFixture(), backend = 'src/Shop/Backend.cs';
  data.set(backend, data.get(backend).replace('return _context.Orders.Find(id);', 'return _missing.Read();').replace('private readonly OrdersContext _context;', 'private readonly OrdersContext _context; private readonly MissingStore _missing;'));
  const mapped = createConfidenceMapper(data)(input('#literal'));
  assert.ok(mapped.links.some(l => l.kind === 'UNRESOLVED' && l.segment === 'DATA'));
  assert.equal(mapped.dataConfidence, 0);
});
