import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { componentResultCalls } from '../packages/multi-repo-workspace/src/confidence-projects.js';
import { realComponentFixture, realComponentInput } from './fixtures/conf-map-cov46-real.mjs';
import { wrapperFixture, wrapperInput } from './fixtures/conf-map-cov34.mjs';

// Synthetic only: no twin sources, GT, package downloads or customer builds.
const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="8.0.0"/></ItemGroup></Project>';
function fixture() {
  return new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'using Microsoft.AspNetCore.Builder; using Microsoft.Extensions.DependencyInjection; using Refit; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); builder.Services.AddRazorPages(); builder.Services.AddRefitClient<IItemsClient>(); var app=builder.Build(); app.MapControllers(); app.MapRazorPages();'],
    ['Web/Controllers.cs', `using Microsoft.AspNetCore.Mvc; using Refit; using System.Threading.Tasks;
public interface IItemsClient { [Get("/api/v1/items/active")] Task<object> Active(); }
public class BaseWebController : Controller { }
[Route("x")] public sealed class ReportController(IItemsClient client) : BaseWebController {
 [HttpGet("")] public IActionResult Index() => View();
 [HttpGet("ozet")] public IActionResult Summary() => View();
}
public sealed class ItemSummaryViewComponent(IItemsClient client) : ViewComponent {
 public async Task<IViewComponentResult> InvokeAsync() => View(await client.Active());
}`],
    ['Web/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web'],
    ['Web/Views/Report/Index.cshtml', '<button id="go" onclick="location.href=\'/x/ozet\'">Go</button>'],
    ['Web/Views/Report/Summary.cshtml', '@await Component.InvokeAsync("ItemSummary")'],
    ['Web/Views/Shared/Components/ItemSummary/Default.cshtml', '<p>Items</p>'],
    ['Api/Api.csproj', project],
    ['Api/Program.cs', 'using Microsoft.AspNetCore.Builder; using Microsoft.Extensions.DependencyInjection; using Microsoft.EntityFrameworkCore; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers(); builder.Services.AddScoped<ItemService>(); builder.Services.AddScoped<IItemRepository,ItemRepository>(); builder.Services.AddDbContext<ItemContext>(o=>o.UseInMemoryDatabase("items")); var app=builder.Build(); app.MapControllers();'],
    ['Api/Items.cs', `using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore; using System.Linq;
[ApiController] [Route("api/v1/items")] public class ItemsController : ControllerBase {
 private readonly ItemService service; public ItemsController(ItemService service) { this.service=service; }
 [HttpGet("active")] public object Active() => service.Active();
}
public class ItemService { private readonly IItemRepository repository; public ItemService(IItemRepository repository) { this.repository=repository; } public object Active() => repository.Active(); }
public interface IItemRepository { object Active(); }
public class ItemRepository : IItemRepository { private readonly ItemContext db; public ItemRepository(ItemContext db) { this.db=db; } public object Active() => db.Items.ToList(); }
public class ItemContext : DbContext {
 public ItemContext(DbContextOptions<ItemContext> options) : base(options) { }
 public DbSet<Item> Items { get; set; }
 protected override void OnModelCreating(ModelBuilder builder) { builder.Entity<Item>().ToTable("items"); }
}
public class Item { public int Id { get; set; } }`]
  ]);
}
const input = { id: 'cov46', page: '/x', selector: '#go', interaction: 'click' };
const metadataRoot = mkdtempSync(join(tmpdir(), 'trace-cov46-'));
const metadata = discoverConfMapMetadata(metadataRoot, fixture());
test.after(() => rmSync(metadataRoot, { recursive: true, force: true }));
const run = sources => createConfidenceMapper(sources, { semantic: true, metadata, efModel: null })(input);
const closed = result => {
  assert.ok(result.chainConfidence < .9, JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED')));
};
function full(result) {
  const kinds = result.links.map(l => l.kind);
  let previous = -1;
  for (const kind of ['WEB_ACTION', 'VIEW_COMPONENT', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const at = kinds.indexOf(kind);
    assert.ok(at > previous, kind + ': ' + JSON.stringify(result.links)); previous = at;
  }
  assert.ok(result.chainConfidence >= .9, JSON.stringify(result.links));
  assert.equal(result.links.find(l => l.kind === 'VIEW_COMPONENT').confidence, .94);
}
test('R40 direct ViewComponent continues through Refit, API and EF table', () => full(run(fixture())));
test('R40 multiline View model invocation retains one outer result', () => {
  const s = fixture(); s.set('Web/Controllers.cs', s.get('Web/Controllers.cs').replace('View(await client.Active())', 'View(\n await client.Active()\n )')); full(run(s));
});
test('R40 result span containment never merges unrelated return lines', () => {
  const parent={ name:'View', returnsResult:true, line:1, column:2, spanLength:30, expression:'x'.repeat(30) };
  const other={ name:'Other', returnsResult:true, line:3, column:2, spanLength:7, expression:'Other()' };
  assert.deepEqual(componentResultCalls({calls:[parent,other]}), [parent,other]);
});
test('R40 enabled kebab-case component tag continues the same data path', () => {
  const s = fixture(); s.set('Web/Views/Report/Summary.cshtml', '<vc:item-summary></vc:item-summary>'); full(run(s));
});
test('R40 nameof preserves the actual runtime component name', () => {
  const s = fixture(); s.set('Web/Controllers.cs', s.get('Web/Controllers.cs').replace('class ItemSummaryViewComponent(', 'class ItemSummary('));
  s.set('Web/Views/Report/Summary.cshtml', '@await Component.InvokeAsync(nameof(ItemSummary))'); full(run(s));
});
test('R40 explicit component alias is source bound', () => {
  const s = fixture(); s.set('Web/Controllers.cs', s.get('Web/Controllers.cs').replace('public sealed class ItemSummaryViewComponent', '[ViewComponent(Name="Badge")] public sealed class ItemSummaryViewComponent'));
  s.set('Web/Views/Report/Summary.cshtml', '@await Component.InvokeAsync("Badge")');
  s.set('Web/Views/Shared/Components/Badge/Default.cshtml', '<p>Items</p>'); full(run(s));
});
test('R40 partial within partial reaches the component at composition depth two', () => {
  const s = fixture(); s.set('Web/Views/Report/Summary.cshtml', '@await Html.PartialAsync("_One")');
  s.set('Web/Views/Shared/_One.cshtml', '@await Html.PartialAsync("_Two")');
  s.set('Web/Views/Shared/_Two.cshtml', '@await Component.InvokeAsync("ItemSummary")'); full(run(s));
});
for (const [name, mutate] of [
  ['dynamic component name', s => s.set('Web/Views/Report/Summary.cshtml', '@await Component.InvokeAsync(name)')],
  ['unresolved nameof type', s => s.set('Web/Views/Report/Summary.cshtml', '@await Component.InvokeAsync(nameof(Missing.ItemSummary))')],
  ['duplicate effective component names', s => s.set('Web/Duplicate.cs', 'using Microsoft.AspNetCore.Mvc; namespace Other; public class ItemSummaryViewComponent:ViewComponent { public IViewComponentResult Invoke()=>View(); }')],
  ['dynamic view name', s => s.set('Web/Controllers.cs', s.get('Web/Controllers.cs').replace('Summary() => View();', 'Summary(string viewName) => View(viewName);'))],
  ['missing view file', s => s.delete('Web/Views/Report/Summary.cshtml')],
  ['conditional component invocation', s => s.set('Web/Views/Report/Summary.cshtml', '@if (Model.Enabled) { @await Component.InvokeAsync("ItemSummary") }')],
  ['multiple data components', s => s.set('Web/Views/Report/Summary.cshtml', '@await Component.InvokeAsync("ItemSummary")\n@await Component.InvokeAsync("ItemSummary")')],
  ['injected service call', s => s.set('Web/Views/Report/Summary.cshtml', '@inject IItemsClient client\n@await client.Active()')],
  ['missing partial', s => s.set('Web/Views/Report/Summary.cshtml', '@await Html.PartialAsync("_Missing")')],
  ['conditional partial', s => { s.set('Web/Views/Report/Summary.cshtml', '@if(Model.Enabled){ @await Html.PartialAsync("_One") }'); s.set('Web/Views/Shared/_One.cshtml', '@await Component.InvokeAsync("ItemSummary")'); }],
  ['unbound component tag', s => s.set('Web/Views/Report/Summary.cshtml', '<vc:missing></vc:missing>')],
  ['child action', s => s.set('Web/Views/Report/Summary.cshtml', '@Html.Action("Read", "Items")')],
  ['component call cycle', s => s.set('Web/Views/Shared/Components/ItemSummary/Default.cshtml', '@await Component.InvokeAsync("ItemSummary")')],
  ['deferred component call', s => s.set('Web/Views/Report/Summary.cshtml', '@{ System.Func<object> read = () => Component.InvokeAsync("ItemSummary"); }')],
  ['server call in Razor code block', s => s.set('Web/Views/Report/Summary.cshtml', '@{ var items=service.Read(); }<p>@items</p>')],
  ['dynamic Razor Page component', s => { s.set('Web/Views/Report/Index.cshtml', '<button id="go" onclick="location.href=\'/Summary\'">Go</button>'); s.set('Web/Pages/Summary.cshtml', '@page\n@model SummaryModel\n@await Component.InvokeAsync(name)'); s.set('Web/Pages/Summary.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages; public class SummaryModel:PageModel { public void OnGet(){} }'); }],
  ['conditional action view result', s => s.set('Web/Controllers.cs', s.get('Web/Controllers.cs').replace('Summary() => View();', 'Summary(bool show) { if(show) return View(); return Ok(); }'))],
  ['component with an alternative non-view result', s => s.set('Web/Controllers.cs', s.get('Web/Controllers.cs').replace('InvokeAsync() => View(await client.Active());', 'InvokeAsync() { if(System.DateTime.Now.Ticks>0) return View(await client.Active());\n return Other(); } private IViewComponentResult Other()=>null;'))],
  ['component unresolved view argument', s => s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('View(await client.Active())','View(templateName)'))],
  ['tag helper custom activator', s => { s.set('Web/Views/Report/Summary.cshtml', '<vc:item-summary></vc:item-summary>'); s.set('Web/Activation.cs','class Custom { Microsoft.AspNetCore.Mvc.ViewComponents.IViewComponentActivator activator; }'); }],
  ['tag helper unresolved import', s => { s.set('Web/Views/Report/Summary.cshtml', '@addTagHelper *, Missing\n<vc:item-summary></vc:item-summary>'); }],
  ['tag helper unsupported package version', s => { s.set('Web/Views/Report/Summary.cshtml', '<vc:item-summary></vc:item-summary>'); s.set('Web/Web.csproj',project.replaceAll('7.1.2','99.0.0')); }],

]) test('R40 fail closed: ' + name, () => { const s = fixture(); mutate(s); closed(run(s)); });
test('R40 static markup and model fields may terminate at WEB_ACTION', () => {
  const s = fixture(); s.set('Web/Views/Report/Summary.cshtml', '<p>@Model.Title</p>');
  const r = run(s); assert.ok(r.chainConfidence >= .9, JSON.stringify(r.links)); assert.equal(r.links.at(-1).kind, 'WEB_ACTION');
});
test('R40 Layout=null suppresses a layout data component', () => {
  const s = fixture(); s.set('Web/Views/_ViewStart.cshtml', '@{ Layout="_Layout"; }');
  s.set('Web/Views/Shared/_Layout.cshtml', '@RenderBody() @await Component.InvokeAsync("ItemSummary")');
  s.set('Web/Views/Report/Summary.cshtml', '@{ Layout=null; }<p>Static</p>');
  const r = run(s); assert.ok(r.chainConfidence >= .9, JSON.stringify(r.links)); assert.equal(r.links.at(-1).kind, 'WEB_ACTION');
});
test('R40a prime layout component is outside the clicked action data path', () => {
  const s = fixture(); s.set('Web/Views/_ViewStart.cshtml', '@{ Layout="_Layout"; }');
  s.set('Web/Views/Shared/_Layout.cshtml', '@RenderBody() @await Component.InvokeAsync("ItemSummary")');
  s.set('Web/Views/Report/Summary.cshtml', '<p>Static</p>');
  const r=run(s); assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links)); assert.equal(r.links.at(-1).kind,'WEB_ACTION');
});
test('R40 explicit view name continues the selected template', () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('Summary() => View();','Summary() => View("Detail");'));
  s.set('Web/Views/Report/Detail.cshtml',s.get('Web/Views/Report/Summary.cshtml')); s.delete('Web/Views/Report/Summary.cshtml'); full(run(s));
});
test('R40 Area view convention continues the source component', () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('[Route("x")]', '[Area("Backoffice")] [Route("x")]'));
  for(const name of ['Index','Summary']){ const file='Web/Views/Report/'+name+'.cshtml'; s.set('Web/Areas/Backoffice/Views/Report/'+name+'.cshtml',s.get(file)); s.delete(file); } full(run(s));
});
test('R40 PartialView does not execute ViewStart or its layout component', () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('Summary() => View();','Summary() => PartialView();'));
  s.set('Web/Views/_ViewStart.cshtml','@{Layout="_Layout";}'); s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody() @await Component.InvokeAsync("ItemSummary")'); s.set('Web/Views/Report/Summary.cshtml','<p>Static</p>');
  const r=run(s); assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links)); assert.equal(r.links.at(-1).kind,'WEB_ACTION');
});
test('R40 Razor Pages OnGet follows the page component', () => {
  const s = fixture(); s.set('Web/Views/Report/Index.cshtml', '<button id="go" onclick="location.href=\'/Summary\'">Go</button>');
  s.set('Web/Pages/Summary.cshtml', '@page\n@model SummaryModel\n@await Component.InvokeAsync("ItemSummary")');
  s.set('Web/Pages/Summary.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages; public class SummaryModel:PageModel { public void OnGet(){} }'); full(run(s));
});
test('R40 / R32 component typed client retains a SERVICE declaration ring', () => {
  const s = wrapperFixture();
  s.set('Web/Controller.cs', s.get('Web/Controller.cs').replace('return await _client.ReadAsync(id);', 'return View();') + '\npublic class ItemSummaryViewComponent(IItemClient client):Microsoft.AspNetCore.Mvc.ViewComponent { public async System.Threading.Tasks.Task<Microsoft.AspNetCore.Mvc.IViewComponentResult> InvokeAsync()=>View(model: await client.ReadAsync(1)); }');
  s.set('Web/Views/Home/Load.cshtml', '@await Component.InvokeAsync("ItemSummary")');
  s.set('Web/Views/Shared/Components/ItemSummary/Default.cshtml', '<p>Summary</p>');
  const r=createConfidenceMapper(s,{semantic:true,efModel:null})(wrapperInput);
  assert.ok(r.links.some(l=>l.kind==='VIEW_COMPONENT'&&l.confidence===.94));
  assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.symbol==='ItemClient.ReadAsync(int id)'&&l.confidence===.92),JSON.stringify(r.links));
  assert.ok(!r.links.some(l=>l.kind==='HTTP_CLIENT'));
});

test('R40b prime separate namespace files and unrelated conditional DI preserve the complete component data path', () => {
  const s=realComponentFixture();
  const m=discoverConfMapMetadata(metadataRoot,s);
  const r=createConfidenceMapper(s,{semantic:true,metadata:m})(realComponentInput);
  full(r); assert.equal(r.links.find(l=>l.kind==='TABLE').symbol,'dbo.ornek_kayit');
});
test('R40b prime component dispatch does not require its result markup to prove its data call', () => {
  const s=fixture(); s.delete('Web/Views/Shared/Components/ItemSummary/Default.cshtml'); full(run(s));
});
for (const view of ['@await Component.InvokeAsync(name)', '@if(Model.Enabled){ @await Component.InvokeAsync("ItemSummary") }', '<p>Static</p>']) test('R40a prime own Refit path survives optional render: '+view, () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('Summary() => View();','Summary() => View(model: client.Active());'));
  s.set('Web/Views/Report/Summary.cshtml',view); const r=run(s);
  assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links)); assert.ok(r.links.some(l=>l.kind==='TABLE')); assert.ok(!r.links.some(l=>l.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED')));
});
test('R40a prime missing own view cannot cap a proven action data path', () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('Summary() => View();','Summary() => View(model: client.Active());')); s.delete('Web/Views/Report/Summary.cshtml');
  const r=run(s); assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links)); assert.ok(r.links.some(l=>l.kind==='TABLE'));
});
test('R40a prime layout and ViewStart calls do not enter the action data path', () => {
  const s=fixture(); s.set('Web/Views/Report/Index.cshtml','@{Layout=null;}'+s.get('Web/Views/Report/Index.cshtml')); s.set('Web/Views/_ViewStart.cshtml','@{ var rows=service.Read(); Layout="_Layout"; }'); s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody() @await Component.InvokeAsync(name)'); full(run(s));
});
test('R40a prime a proven optional component remains an additional data branch', () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('Summary() => View();','Summary() => View(model: client.Active());'));
  const r=run(s),component=r.links.findIndex(l=>l.kind==='VIEW_COMPONENT');
  assert.ok(component>r.links.findIndex(l=>l.kind==='WEB_ACTION'));
  full({...r,links:[r.links.find(l=>l.kind==='WEB_ACTION'),...r.links.slice(component)]});
  assert.equal(r.links.filter(l=>l.kind==='TABLE').length,2);
});
test('R40a prime an untraceable optional component cannot lower the own action path', () => {
  const s=fixture(); s.set('Web/Controllers.cs',s.get('Web/Controllers.cs').replace('Summary() => View();','Summary() => View(model: client.Active());').replace('View(await client.Active())','View(model: missing.Read())'));
  const r=run(s); assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links)); assert.equal(r.links.filter(l=>l.kind==='TABLE').length,1); assert.ok(!r.links.some(l=>l.kind==='VIEW_COMPONENT'));
});
test('R40b prime the conditional factory contract itself still fails closed', () => {
  const s=realComponentFixture();
  s.set('Ornek.Web/Components/OrnekOzetViewComponent.cs',s.get('Ornek.Web/Components/OrnekOzetViewComponent.cs').replace('IOrnekClient client','IKayitClient client'));
  s.set('Ornek.Web/Clients.cs',s.get('Ornek.Web/Clients.cs').replace('interface IKayitClient {}','interface IKayitClient { Task<List<OrnekView>> Active(); }').replaceAll(':IKayitClient {}',':IKayitClient { public Task<List<OrnekView>> Active()=>Task.FromResult(new List<OrnekView>()); }'));
  const r=createConfidenceMapper(s,{semantic:true,metadata:discoverConfMapMetadata(metadataRoot,s)})(realComponentInput);
  assert.ok(r.chainConfidence<.9,JSON.stringify(r.links)); assert.ok(!r.links.some(l=>l.kind==='REFIT'));
});
