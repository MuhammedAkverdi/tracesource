import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { razorPortalFixture, razorPortalInput } from './fixtures/conf-map-cov55.mjs';

const packages = mkdtempSync(join(tmpdir(), 'trace-cov55-empty-packages-'));
const savedPackages = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = packages;
test.after(() => {
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES;
  else process.env.NUGET_PACKAGES = savedPackages;
  assert.deepEqual(readdirSync(packages), [], 'analysis must not restore packages');
  rmSync(packages, { recursive: true, force: true });
});
const pageFile = 'Portal/Pages/X.cshtml';
const edit = (s, file, from, to) => {
  assert.ok(s.get(file)?.includes(from), 'fixture mutation: ' + from);
  s.set(file, s.get(file).replace(from, to)); return s;
};
function run(s = razorPortalFixture(), input = {}) {
  return createConfidenceMapper(s, { semantic: true, efModel: null,
    metadata: { types: [], assemblies: [], semanticBinaries: [] } })({ ...razorPortalInput, ...input });
}
function high(result, kinds = ['UI', 'HANDLER', 'ACTION', 'WEB_ACTION']) {
  for (const kind of kinds) assert.ok(result.links.some(l => l.kind === kind && l.confidence >= .90), kind + ': ' + JSON.stringify(result.links));
  assert.ok(!result.links.some(l => l.reasons.includes('PAGE_SCOPE_UNRESOLVED')), JSON.stringify(result.links));
}
function low(result) { assert.ok(result.chainConfidence < .90, JSON.stringify(result.links)); }
function lowHandler(result) {
  low(result);
  assert.ok(!result.links.some(l => ['HANDLER', 'ACTION', 'WEB_ACTION'].includes(l.kind) && l.confidence >= .90), JSON.stringify(result.links));
}

test('COV55 layoutsuz portal: @namespace + short @model reaches the same scores as qualified source', () => {
  const actual = run(); high(actual);
  const control = run(edit(razorPortalFixture(), pageFile, '@model XModel', '@model Portal.Pages.XModel'));
  assert.deepEqual(actual.links.map(l => [l.kind, l.confidence]), control.links.map(l => [l.kind, l.confidence]));
  for (const [kind, confidence] of [['UI', .98], ['HANDLER', .96], ['ACTION', .92]]) assert.equal(actual.links.find(l => l.kind === kind).confidence, confidence);
});

test('COV55 direct page scripts retain the existing MVC UI/HANDLER/ACTION confidence', () => {
  const mvc = razorPortalFixture();
  mvc.set('Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllerRoute("default", "{controller=X}/{action=Index}/{id?}"); app.Run();');
  mvc.set('Portal/XController.cs', 'using Microsoft.AspNetCore.Mvc; public class XController : Controller { public IActionResult Index() => View(); }');
  mvc.set('Portal/Views/X/Index.cshtml', '<html><body><button type="button" id="btn">Liste</button><script src="/_content/Portal.Library/jquery.min.js"></script><script src="/js/x.js"></script></body></html>');
  const control = run(mvc), actual = run();
  for (const kind of ['UI', 'HANDLER', 'ACTION']) {
    const expected = control.links.find(l => l.kind === kind);
    assert.ok(expected?.confidence >= .90, JSON.stringify(control.links));
    assert.equal(actual.links.find(l => l.kind === kind)?.confidence, expected.confidence, kind);
  }
});

for (const [name, mutate] of [
  ['delegated jQuery', s => edit(s, 'Portal/wwwroot/js/x.js', "$('#btn').on('click',", "$(document).on('click', '#btn',")],
  ['local jQuery path', s => edit(s, pageFile, '/_content/Portal.Library/jquery.min.js', '/lib/jquery/jquery.min.js')],
  ['without partial', s => edit(s, pageFile, '<partial name="_A" />', '')],
  ['without unavailable package', s => edit(s, 'Portal/Portal.csproj', '<PackageReference Include="Unavailable.Portal.Package" Version="1.0.0" />', '')],
  ['without other app reference', s => edit(s, 'Portal/Portal.csproj', '<ProjectReference Include="../Other/Other.csproj" />', '')],
  ['explicit layout null', s => edit(s, pageFile, '<!doctype', '@{ Layout = null; }\n<!doctype')],
  ['explicit absolute route', s => edit(s, pageFile, '@page\n', '@page "/X"\n')],
  ['global-qualified model', s => edit(s, pageFile, '@model XModel', '@model global::Portal.Pages.XModel')],
  ['partial selector', s => { edit(s, pageFile, '<button type="button" id="btn">Liste</button>', ''); s.set('Portal/Pages/_A.cshtml', '<button type="button" id="btn">Liste</button>'); }],
]) test('COV55 positive isolation: ' + name, () => { const s = razorPortalFixture(); mutate(s); high(run(s)); });

test('COV55 asp-page + asp-page-handler form binds OnPostOnay', () => {
  const r = run(razorPortalFixture(), { selector: '#onay' }); high(r, ['UI', 'WEB_ACTION']);
  assert.ok(r.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.includes('OnPostOnay')));
});

for (const [path, directive, request, ns] of [
  ['Index', '@page', '/', 'Portal.Pages'],
  ['Index', '@page', '/Index', 'Portal.Pages'],
  ['Nested/X', '@page', '/Nested/X', 'Portal.Pages.Nested'],
  ['Nested/Index', '@page', '/Nested', 'Portal.Pages.Nested'],
  ['Nested/Index', '@page', '/Nested/Index', 'Portal.Pages.Nested'],
  ['X', '@page "{id?}"', '/X', 'Portal.Pages'],
  ['X', '@page "{id?}"', '/X/7', 'Portal.Pages'],
  ['X', '@page "/ozel"', '/ozel', 'Portal.Pages'],
  ['X', '@page "~/ozel"', '/ozel', 'Portal.Pages'],
]) test('COV55 route convention: ' + path + ' ' + directive + ' -> ' + request, () => {
  const s = razorPortalFixture(), target = 'Portal/Pages/' + path + '.cshtml';
  const markup = s.get(pageFile).replace('@page', directive);
  s.delete(pageFile); s.set(target, markup);
  if(path.includes('/')) s.set('Portal/Pages/' + path.slice(0, path.lastIndexOf('/')) + '/_A.cshtml', s.get('Portal/Pages/_A.cshtml'));
  edit(s, 'Portal/Pages/X.cshtml.cs', 'namespace Portal.Pages;', 'namespace ' + ns + ';');
  s.set('Portal/wwwroot/js/x.js', "$('#btn').on('click', function () { location.href = '" + request + "?handler=Liste'; });");
  high(run(s, { page: request }));
});

test('COV55 page-local namespace overrides inherited namespace without a folder suffix', () => {
  const s = razorPortalFixture(), target = 'Portal/Pages/Nested/X.cshtml';
  s.set(target, s.get(pageFile).replace('@model', '@namespace Portal.Pages\n@model')); s.delete(pageFile);
  s.set('Portal/Pages/Nested/_A.cshtml', s.get('Portal/Pages/_A.cshtml'));
  s.set('Portal/wwwroot/js/x.js', "$('#btn').on('click', function () { location.href='/Nested/X?handler=Liste'; });");
  high(run(s, { page: '/Nested/X' }));
});

test('COV55 nearest namespace import wins independently of source enumeration order', () => {
  const s = razorPortalFixture(); s.set('Portal/_ViewImports.cshtml', '@namespace Wrong\n');
  high(run(s)); high(run(new Map([...s].reverse())));
});

test('COV55 explicit @using resolves short model without global short-name guessing', () => {
  const s = razorPortalFixture(); edit(s, 'Portal/Pages/_ViewImports.cshtml', '@namespace Portal.Pages', '@using Portal.Pages');
  high(run(s));
  edit(s, 'Portal/Pages/_ViewImports.cshtml', '@using Portal.Pages', ''); low(run(s));
});

test('COV55 NEG shared JS cannot transfer a selector from X to another page', () => {
  const s = razorPortalFixture();
  s.set('Portal/Pages/Y.cshtml', s.get(pageFile).replace('@model XModel', '@model YModel').replace('id="btn"', 'id="other"').replace('id="onay"', 'id="other-form"'));
  s.set('Portal/Pages/Y.cshtml.cs', s.get('Portal/Pages/X.cshtml.cs').replace('class XModel', 'class YModel'));
  high(run(s)); lowHandler(run(s, { page: '/Y' }));
});

test('COV55 NEG absolute @page route replaces the conventional /X route', () => {
  const s = edit(razorPortalFixture(), pageFile, '@page\n', '@page "/ozel"\n');
  lowHandler(run(s));
});

test('COV55 NEG Area and root Pages with the same filename stay in their route scope', () => {
  const s = razorPortalFixture(); edit(s, pageFile, 'id="btn"', 'id="root-only"');
  s.set('Portal/Areas/Admin/Pages/_ViewImports.cshtml', '@namespace Portal.Areas.Admin.Pages\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n');
  s.set('Portal/Areas/Admin/Pages/X.cshtml', s.get(pageFile).replace('id="root-only"', 'id="btn"').replace('<partial name="_A" />', ''));
  s.set('Portal/Areas/Admin/Pages/X.cshtml.cs', s.get('Portal/Pages/X.cshtml.cs').replace('namespace Portal.Pages;', 'namespace Portal.Areas.Admin.Pages;'));
  lowHandler(run(s));
  const area = run(s, { page: '/Admin/X' });
  assert.equal(area.links.find(l => l.kind === 'UI').file, 'Portal/Areas/Admin/Pages/X.cshtml');
  assert.ok(area.links.find(l => l.kind === 'UI').confidence >= .90);
});

test('COV55 NEG Scripts section without a layout does not register the handler', () => {
  const s = edit(razorPortalFixture(), pageFile, '<script src="/js/x.js"></script>', '@section Scripts { <script src="/js/x.js"></script> }');
  lowHandler(run(s));
});

test('COV55 NEG _ViewStart layout loads another script and omits the page Scripts section', () => {
  const s = edit(razorPortalFixture(), pageFile, '<script src="/js/x.js"></script>', '@section Scripts { <script src="/js/x.js"></script> }');
  s.set('Portal/_ViewStart.cshtml', '@{ Layout = "_Layout"; }');
  s.set('Portal/Pages/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/js/x.js"></script></body></html>');
  s.set('Portal/Pages/_ViewStart.cshtml', '@{ Layout = "_Other"; }');
  s.set('Portal/Pages/Shared/_Other.cshtml', '<html><body>@RenderBody()<script src="/js/other.js"></script></body></html>');
  s.set('Portal/wwwroot/js/other.js', "$('#other').on('click', function () { location.href='/X?handler=Liste'; });");
  lowHandler(run(s));
});

test('COV55 NEG MapRazorPages is required in the owning application', () => {
  const s = edit(razorPortalFixture(), 'Portal/Program.cs', 'app.MapRazorPages();', '');
  edit(s, 'Other/Program.cs', 'app.Run();', 'app.MapRazorPages(); app.Run();');
  lowHandler(run(s));
});

for (const [name, mutate] of [
  ['wrong namespace', s => edit(s, 'Portal/Pages/_ViewImports.cshtml', 'Portal.Pages', 'Missing.Pages')],
  ['duplicate namespace directive', s => edit(s, 'Portal/Pages/_ViewImports.cshtml', '@namespace Portal.Pages', '@namespace Portal.Pages\n@namespace Alternative')],
  ['namespace text in Razor string', s => { edit(s, 'Portal/Pages/_ViewImports.cshtml', '@namespace Portal.Pages', ''); edit(s, pageFile, '<!doctype', '@{ var value = @"\n@namespace Portal.Pages\n"; }\n<!doctype'); }],
  ['ambiguous imported model', s => { edit(s, 'Portal/Pages/_ViewImports.cshtml', '@namespace Portal.Pages', '@using Portal.Pages\n@using Alternative'); s.set('Portal/Alternative.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages; namespace Alternative; public class XModel : PageModel {}'); }],
  ['model only in another project', s => { const model = s.get('Portal/Pages/X.cshtml.cs'); s.delete('Portal/Pages/X.cshtml.cs'); s.set('Other/X.cs', model); }],
  ['conditional registration', s => edit(s, 'Portal/Program.cs', 'app.MapRazorPages();', 'if (DateTime.Now.Ticks > 0) { app.MapRazorPages(); }')],
  ['jQuery load after consumer', s => edit(s, pageFile, '<script src="/_content/Portal.Library/jquery.min.js"></script><script src="/js/x.js"></script>', '<script src="/js/x.js"></script><script src="/_content/Portal.Library/jquery.min.js"></script>')],
]) test('COV55 NEG ' + name, () => { const s = razorPortalFixture(); mutate(s); low(run(s)); });
