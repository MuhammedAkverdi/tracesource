import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function r7Fixture({
  layoutSection = '@await RenderSectionAsync("Scripts", required: false)',
  viewSectionName = 'Scripts',
  scriptCall = `fetch('@Url.Action("Load", "Orders")')`,
  viewStart = '@{ Layout = "_Layout"; }',
  area = false
} = {}) {
  const files = {
    'src/Web/Web.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>',
    'src/Web/Program.cs': 'using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();app.Run();',
    'src/Web/Views/_ViewStart.cshtml': viewStart,
    'src/Web/Views/Shared/_Layout.cshtml': `<html><body>@RenderBody()<script src="/lib/jquery.js"></script>${layoutSection}</body></html>`,
    'src/Web/Views/Orders/Index.cshtml': `<button id="go" type="button">Go</button>\n@section ${viewSectionName} {\n<script>\ndocument.getElementById('go').addEventListener('click', function() { ${scriptCall}; });\n</script>\n}`,
    'src/Web/Controllers/OrdersController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("orders")]
public class OrdersController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("/api/orders/load")] public IActionResult Load() => Ok();
  [HttpPost("/api/orders/save/{id:int}")] public IActionResult Save(int id) => Ok();
}`
  };
  if (area) {
    files['src/Web/Areas/Admin/Controllers/ReportsController.cs'] = `using Microsoft.AspNetCore.Mvc;
namespace Web.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/reports")]
public class ReportsController : Controller {
  [HttpPost("export")] public IActionResult Export() => Ok();
}`;
  }
  return new Map(Object.entries(files));
}

test('R7 positive: @section Scripts rendered by _Layout and @Url.Action literal arguments resolve at high confidence', () => {
  for (const scriptCall of [
    `fetch('@Url.Action("Load", "Orders")')`,
    `fetch('@(Url.Action("Load", "Orders"))')`,
    `fetch('@Html.Raw(Url.Action("Load", "Orders"))')`,
    `fetch('@Url.Action("Save", "Orders", new { id = 42 })', { method: 'POST' })`
  ]) {
    const mapper = createConfidenceMapper(r7Fixture({ scriptCall }), { semantic: true });
    const res = mapper({ id: 'r7_pos', page: '/orders', selector: '#go', interaction: 'click' });
    assert.ok(res.chainConfidence >= 0.9, `Expected >= 0.9 for ${scriptCall}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.ok(!res.links.some(l => l.reasons.includes('SCRIPT_MARKUP_CONDITIONAL')));
  }
  const areaMapper = createConfidenceMapper(r7Fixture({
    layoutSection: '@RenderSection("PageScripts", required: false)',
    viewSectionName: 'PageScripts',
    scriptCall: `fetch('@Url.Action("Export", "Reports", new { area = "Admin" })', { method: 'POST' })`,
    area: true
  }), { semantic: true });
  const areaRes = areaMapper({ id: 'r7_area', page: '/orders', selector: '#go', interaction: 'click' });
  assert.ok(areaRes.chainConfidence >= 0.9, JSON.stringify(areaRes.links));
  assert.equal(areaRes.links.find(l => l.kind === 'ENDPOINT')?.route, '/admin/reports/export');
});

test('R7 negative 1: conditional RenderSection or IsSectionDefined guard fails closed with SCRIPT_MARKUP_CONDITIONAL', () => {
  for (const layoutSection of [
    '@if (User.Identity.IsAuthenticated) { @RenderSection("Scripts", required: false) }',
    '@if (IsSectionDefined("Scripts")) { @RenderSection("Scripts") }'
  ]) {
    const mapper = createConfidenceMapper(r7Fixture({ layoutSection }), { semantic: true });
    const res = mapper({ id: 'r7_neg1', page: '/orders', selector: '#go', interaction: 'click' });
    assert.ok(res.chainConfidence < 0.7, `Expected < 0.7 for ${layoutSection}, got ${res.chainConfidence}`);
    assert.ok(!res.links.some(l => l.kind === 'ENDPOINT' && l.confidence >= 0.9), JSON.stringify(res.links));
  }
});

test('R7 negative 2: dynamic layout, unrendered section name, or dynamic @Url.Action argument fails closed', () => {
  const dynamicLayout = createConfidenceMapper(r7Fixture({ viewStart: '@{ Layout = flag ? "_Layout" : "_AltLayout"; }' }), { semantic: true })({
    id: 'r7_neg_layout', page: '/orders', selector: '#go', interaction: 'click'
  });
  assert.ok(dynamicLayout.chainConfidence < 0.7);

  const wrongSection = createConfidenceMapper(r7Fixture({ viewSectionName: 'UnrenderedSection' }), { semantic: true })({
    id: 'r7_neg_section', page: '/orders', selector: '#go', interaction: 'click'
  });
  assert.ok(wrongSection.chainConfidence < 0.7);

  const dynamicUrl = createConfidenceMapper(r7Fixture({ scriptCall: `fetch('@Url.Action(targetAction, "Orders")')` }), { semantic: true })({
    id: 'r7_neg_url', page: '/orders', selector: '#go', interaction: 'click'
  });
  assert.ok(dynamicUrl.chainConfidence < 0.7);
});

test('R7 delegated jQuery section handler uses the proven layout rendering order', () => {
  const s = r7Fixture({ layoutSection: '@RenderSection("Scripts", false)' });
  s.set('src/Web/wwwroot/lib/jquery.js', '');
  s.set('src/Web/Views/Orders/Index.cshtml', `<button id="go">Go</button>
@section Scripts { <script>$(document).on('click', '#go', function() { $.get('@Url.Action("Load", "Orders")'); });</script> }`);
  const res = createConfidenceMapper(s, { semantic: true })({ id: 'r7_jquery', page: '/orders', selector: '#go', interaction: 'click' });
  assert.ok(res.chainConfidence >= .9, JSON.stringify(res.links));
});

test('R7 unresolved or dynamically nested layout cannot prove section execution', () => {
  for (const layout of ['"_MissingLayout"', 'flag ? "_Outer" : "_Other"']) {
    const s = r7Fixture();
    s.set('src/Web/Views/Shared/_Layout.cshtml', `@{ Layout = ${layout}; }<html>@RenderBody()@RenderSection("Scripts", false)</html>`);
    const res = createConfidenceMapper(s, { semantic: true })({ id: 'r7_nested', page: '/orders', selector: '#go', interaction: 'click' });
    assert.ok(res.chainConfidence < .7, JSON.stringify(res.links));
  }
});

test('R7 a static nested layout chain must emit its body unconditionally', () => {
  for (const conditional of [false, true]) {
    const s = r7Fixture();
    s.set('src/Web/Views/Shared/_Layout.cshtml', '@{ Layout = "_Outer"; }@RenderBody()@RenderSection("Scripts", false)');
    s.set('src/Web/Views/Shared/_Outer.cshtml', conditional ? '@if (flag) { @RenderBody() }' : '<main>@RenderBody()</main>');
    const res = createConfidenceMapper(s, { semantic: true })({ id: 'r7_static_nested', page: '/orders', selector: '#go', interaction: 'click' });
    assert.ok(conditional ? res.chainConfidence < .7 : res.chainConfidence >= .9, JSON.stringify(res.links));
  }
});

test('R7 Url.Action does not infer an area or trust a shadowed Html.Raw helper', () => {
  const absentArea = r7Fixture({ area: true, scriptCall: `fetch('@Url.Action("Export", "Reports")', { method: 'POST' })` });
  const shadowedHtml = r7Fixture({ scriptCall: `fetch('@Html.Raw(Url.Action("Load", "Orders"))')` });
  shadowedHtml.set('src/Web/Views/_ViewImports.cshtml', '@inject CustomHtml Html');
  for (const s of [absentArea, shadowedHtml]) {
    const res = createConfidenceMapper(s, { semantic: true })({ id: 'r7_helper_context', page: '/orders', selector: '#go', interaction: 'click' });
    assert.ok(res.chainConfidence < .7, JSON.stringify(res.links));
    assert.ok(!res.links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));
  }
});

function r8Fixture({
  registration = 'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(b.Configuration["RemoteApi:BaseUrl"]));',
  appsettings = '{ "RemoteApi": { "BaseUrl": "https://localhost:7190" } }',
  devAppsettings = null,
  clientCall = '_http.GetFromJsonAsync<ItemDto>("api/items/7")'
} = {}) {
  const files = {
    'src/Web/Web.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>',
    'src/Web/Properties/launchSettings.json': '{ "profiles": { "Web": { "applicationUrl": "https://localhost:7180" } } }',
    'src/Web/Program.cs': `using System;using System.Net.Http;using System.Net.Http.Json;using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.Configuration;using Microsoft.Extensions.DependencyInjection;using Web;
var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
${registration}
var app = b.Build();
app.MapControllers();
app.Run();`,
    'src/Web/Views/Home/Index.cshtml': '<a id="load-item" href="/home/item">Item</a>',
    'src/Web/Controllers/HomeController.cs': `using System.Net.Http;using System.Net.Http.Json;using System.Threading.Tasks;using Microsoft.AspNetCore.Mvc;
namespace Web;
public record ItemDto(int Id);
public interface IRemoteClient { Task<ItemDto> GetItem(); }
public class RemoteClient : IRemoteClient {
  private readonly HttpClient _http;
  public RemoteClient(HttpClient http) { _http = http; }
  public Task<ItemDto> GetItem() => ${clientCall};
}
[Route("home")]
public class HomeController : Controller {
  private readonly IRemoteClient _client;
  public HomeController(IRemoteClient client) { _client = client; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("item")] public Task<ItemDto> Item() => _client.GetItem();
}`,
    'src/Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>',
    'src/Api/Properties/launchSettings.json': '{ "profiles": { "Api": { "applicationUrl": "https://localhost:7190" } } }',
    'src/Api/Program.cs': 'using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;var b=WebApplication.CreateBuilder(args);b.Services.AddControllers();var app=b.Build();app.MapControllers();app.Run();',
    'src/Api/Controllers/ItemsController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Api.Controllers;
[Route("api/items")]
public class ItemsController : ControllerBase {
  [HttpGet("{id:int}")] public object GetById(int id) => null;
}`
  };
  if (appsettings !== null) files['src/Web/appsettings.json'] = appsettings;
  if (devAppsettings !== null) files['src/Web/appsettings.Development.json'] = devAppsettings;
  return new Map(Object.entries(files));
}

test('R8 positive: typed HttpClient BaseAddress from literal or appsettings.json resolves API route at high confidence', () => {
  for (const registration of [
    'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(b.Configuration["RemoteApi:BaseUrl"]));',
    'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(b.Configuration.GetValue<string>("RemoteApi:BaseUrl")));',
    'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(b.Configuration.GetSection("RemoteApi")["BaseUrl"]));',
    'b.Services.AddHttpClient<IRemoteClient, RemoteClient>().ConfigureHttpClient(c => c.BaseAddress = new Uri("https://localhost:7190"));'
  ]) {
    const mapper = createConfidenceMapper(r8Fixture({ registration }), { semantic: true });
    const res = mapper({ id: 'r8_pos', page: '/home', selector: '#load-item', interaction: 'click' });
    assert.ok(res.chainConfidence >= 0.9, `Expected >= 0.9 for ${registration}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.ok(res.links.some(l => l.kind === 'API_ACTION' && l.symbol.startsWith('ItemsController.GetById')));
  }
});

test('R8 negative 1: conflicting appsettings.Development.json or missing base appsettings.json fails closed', () => {
  const conflictingEnv = createConfidenceMapper(r8Fixture({
    devAppsettings: '{ "RemoteApi": { "BaseUrl": "https://localhost:7199" } }'
  }), { semantic: true })({ id: 'r8_neg_conflict', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(conflictingEnv.chainConfidence < 0.7);
  assert.ok(conflictingEnv.links.some(l => l.reasons.includes('HTTPCLIENT_CONFIGURATION_AMBIGUOUS')), JSON.stringify(conflictingEnv.links));
  const caseOverride = createConfidenceMapper(r8Fixture({ devAppsettings: '{ "remoteapi": { "baseurl": "https://outside.example" } }' }), { semantic: true })({ id: 'r8_neg_case', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(caseOverride.chainConfidence < .7, JSON.stringify(caseOverride.links));

  const devOnly = createConfidenceMapper(r8Fixture({
    appsettings: null,
    devAppsettings: '{ "RemoteApi": { "BaseUrl": "https://localhost:7190" } }'
  }), { semantic: true })({ id: 'r8_neg_devonly', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(devOnly.chainConfidence < 0.7);
  assert.ok(devOnly.links.some(l => l.reasons.includes('HTTPCLIENT_CONFIGURATION_AMBIGUOUS')), JSON.stringify(devOnly.links));

  const envVar = createConfidenceMapper(r8Fixture({
    registration: 'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(Environment.GetEnvironmentVariable("REMOTE_API_URL")));'
  }), { semantic: true })({ id: 'r8_neg_envvar', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(envVar.chainConfidence < 0.7);
});

test('R8 negative 2: external domain emits EXTERNAL_ENDPOINT and stops the chain below high confidence', () => {
  const external = createConfidenceMapper(r8Fixture({
    appsettings: '{ "RemoteApi": { "BaseUrl": "https://api.external-partner.example" } }'
  }), { semantic: true })({ id: 'r8_neg_ext', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(external.chainConfidence < 0.7);
  const httpLink = external.links.find(l => l.kind === 'SERVICE' && l.symbol === 'RemoteClient.GetItem()');
  assert.ok(httpLink?.reasons.includes('EXTERNAL_ENDPOINT'), JSON.stringify(external.links));
  assert.ok(!external.links.some(l => l.kind === 'API_ACTION' && l.confidence >= 0.9));
});

test('R8 concrete typed client combines a literal base path with a relative JSON POST', () => {
  const s = r8Fixture({ registration: 'b.Services.AddHttpClient<RemoteClient>(c => c.BaseAddress = new Uri("https://localhost:7190/api/"));', clientCall: '_http.PostAsJsonAsync("items", new ItemDto(7))' });
  s.set('src/Web/Controllers/HomeController.cs', s.get('src/Web/Controllers/HomeController.cs')
    .replace('Task<ItemDto>', 'Task<HttpResponseMessage>').replaceAll('Task<ItemDto>', 'Task<HttpResponseMessage>')
    .replace('readonly IRemoteClient _client', 'readonly RemoteClient _client').replace('HomeController(IRemoteClient client)', 'HomeController(RemoteClient client)'));
  s.set('src/Api/Controllers/ItemsController.cs', s.get('src/Api/Controllers/ItemsController.cs').replace('[HttpGet("{id:int}")]', '[HttpPost("")]'));
  const res = createConfidenceMapper(s, { semantic: true })({ id: 'r8_concrete', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(res.chainConfidence >= .9, JSON.stringify(res.links));
  assert.ok(res.links.some(l => l.kind === 'API_ACTION' && l.confidence >= .9));
});

test('R8 dynamic relative path and conditional BaseAddress assignment fail closed', () => {
  for (const options of [
    { clientCall: '_http.GetFromJsonAsync<ItemDto>(Environment.GetEnvironmentVariable("API_PATH"))' },
    { registration: 'var address = "https://localhost:7190"; Change(ref address); b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(address)); void Change(ref string value) { value = "https://outside.example"; }' },
    { registration: 'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => { if (args.Length > 0) c.BaseAddress = new Uri("https://localhost:7190"); });' }
  ]) {
    const res = createConfidenceMapper(r8Fixture(options), { semantic: true })({ id: 'r8_dynamic', page: '/home', selector: '#load-item', interaction: 'click' });
    assert.ok(res.chainConfidence < .7, JSON.stringify(res.links));
    assert.ok(!res.links.some(l => l.kind === 'API_ACTION' && l.confidence >= .9));
  }
});

test('R8 a dictionary indexer cannot stand in for appsettings configuration evidence', () => {
  const s = r8Fixture({ registration: 'var config = new System.Collections.Generic.Dictionary<string,string> { ["RemoteApi:BaseUrl"] = "https://outside.example" }; b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(config["RemoteApi:BaseUrl"]));' });
  const res = createConfidenceMapper(s, { semantic: true })({ id: 'r8_indexer_shadow', page: '/home', selector: '#load-item', interaction: 'click' });
  assert.ok(res.chainConfidence < .7, JSON.stringify(res.links));
  assert.ok(!res.links.some(l => l.kind === 'API_ACTION' && l.confidence >= .9));
});

test('R8 explicit configuration overrides cannot certify the base appsettings value', () => {
  for (const setup of ['b.Configuration["RemoteApi:BaseUrl"] = Environment.GetEnvironmentVariable("API_URL");', 'b.Configuration.AddInMemoryCollection(new System.Collections.Generic.Dictionary<string,string> { ["RemoteApi:BaseUrl"] = "https://outside.example" });']) {
    const s = r8Fixture({ registration: setup + 'b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(b.Configuration["RemoteApi:BaseUrl"]));' });
    const res = createConfidenceMapper(s, { semantic: true })({ id: 'r8_override', page: '/home', selector: '#load-item', interaction: 'click' });
    assert.ok(res.chainConfidence < .7, JSON.stringify(res.links));
    assert.ok(!res.links.some(l => l.kind === 'API_ACTION' && l.confidence >= .9));
  }
});

function diFixture(registrations, controllerParam = 'IStore store', extraTypes = '') {
  return new Map(Object.entries({
    'src/App/App.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>',
    'src/App/Program.cs': `using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;using App;
var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
${registrations}
var app = b.Build();
app.MapControllers();
app.Run();`,
    'src/App/Views/Probe/Index.cshtml': '<a id="trigger" href="/probe/run">Run</a>',
    'src/App/Types.cs': `using System.Collections.Generic;using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;
namespace App;
public interface IStore { object Execute(); }
public class FirstStore : IStore { public object Execute() => null; }
public class SecondStore : IStore { public object Execute() => null; }
${extraTypes}
[Route("probe")]
public class ProbeController : Controller {
  private readonly IStore _store;
  public ProbeController(${controllerParam}) { _store = store; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public object Run() => _store.Execute();
}`
  }));
}

test('R9 positive: sequential unconditional AddScoped selects the last registration with DI_LAST_REGISTRATION_WINS; TryAddScoped preserves the first', () => {
  const lastWins = createConfidenceMapper(diFixture(
    'b.Services.AddScoped<IStore, FirstStore>(); b.Services.AddScoped<IStore, SecondStore>();'
  ), { semantic: true })({ id: 'r9_pos_last', page: '/probe', selector: '#trigger', interaction: 'click' });
  assert.ok(lastWins.chainConfidence >= 0.9, JSON.stringify(lastWins.links));
  const svc = lastWins.links.find(l => l.kind === 'SERVICE');
  assert.equal(svc?.symbol, 'SecondStore.Execute()');
  assert.ok(svc?.reasons.includes('DI_LAST_REGISTRATION_WINS'), JSON.stringify(svc));
  assert.ok(!lastWins.links.some(l => l.symbol?.startsWith('FirstStore.')));

  const tryAddFirstWins = createConfidenceMapper(diFixture(
    'b.Services.AddScoped<IStore, FirstStore>(); b.Services.TryAddScoped<IStore, SecondStore>();'
  ), { semantic: true })({ id: 'r9_pos_tryadd', page: '/probe', selector: '#trigger', interaction: 'click' });
  assert.ok(tryAddFirstWins.chainConfidence >= 0.9, JSON.stringify(tryAddFirstWins.links));
  assert.equal(tryAddFirstWins.links.find(l => l.kind === 'SERVICE')?.symbol, 'FirstStore.Execute()');
  const bothTry = createConfidenceMapper(diFixture('b.Services.TryAddScoped<IStore, FirstStore>(); b.Services.TryAddScoped<IStore, SecondStore>();'), { semantic: true })({ id: 'r9_try_both', page: '/probe', selector: '#trigger', interaction: 'click' });
  assert.ok(bothTry.chainConfidence >= .9, JSON.stringify(bothTry.links));
  assert.equal(bothTry.links.find(l => l.kind === 'SERVICE')?.symbol, 'FirstStore.Execute()');
});

test('R9 negative: conditional registration, separate extension methods, or Replace/RemoveAll fails closed', () => {
  for (const registrations of [
    'b.Services.AddScoped<IStore, FirstStore>(); if (args.Length > 0) b.Services.AddScoped<IStore, SecondStore>();',
    'b.Services.AddScoped<IStore, FirstStore>(); if (args.Length > 0) b.Services.AddScoped<IStore, SecondStore>(); b.Services.AddScoped<IStore, FirstStore>();',
    'b.Services.AddScoped<IStore, FirstStore>(); Extra.Register(b.Services);',
    'b.Services.AddScoped<IStore, FirstStore>(); b.Services.Replace(ServiceDescriptor.Scoped<IStore, SecondStore>());',
    'b.Services.AddScoped<IStore, FirstStore>(); b.Services.RemoveAll<IStore>();'
  ]) {
    const res = createConfidenceMapper(diFixture(
      registrations,
      'IStore store',
      registrations.includes('Extra.Register') ? 'public static class Extra { public static void Register(IServiceCollection s) => s.AddScoped<IStore, SecondStore>(); }' : ''
    ), { semantic: true })({ id: 'r9_neg', page: '/probe', selector: '#trigger', interaction: 'click' });
    assert.ok(res.chainConfidence < 0.7, `Expected < 0.7 for ${registrations}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.ok(!res.links.some(l => l.kind === 'SERVICE' && l.confidence >= 0.9));
  }
  const enumFixture = diFixture('b.Services.AddScoped<IStore, FirstStore>(); b.Services.AddScoped<IStore, SecondStore>();');
  enumFixture.set('src/App/Types.cs', enumFixture.get('src/App/Types.cs').replace('private readonly IStore _store;\n  public ProbeController(IStore store) { _store = store; }\n  [HttpGet("")] public IActionResult Index() => View();\n  [HttpGet("run")] public object Run() => _store.Execute();', 'private readonly IEnumerable<IStore> _stores;\n  public ProbeController(IEnumerable<IStore> stores) { _stores = stores; }\n  [HttpGet("")] public IActionResult Index() => View();\n  [HttpGet("run")] public object Run() { foreach (var s in _stores) s.Execute(); return null; }'));
  const enumRes = createConfidenceMapper(enumFixture, { semantic: true })({ id: 'r9_neg_enum', page: '/probe', selector: '#trigger', interaction: 'click' });
  assert.ok(enumRes.chainConfidence < 0.7);
});

test('R9 dormant getter registrations cannot form an unconditional main-flow order', () => {
  const s = diFixture('b.Services.AddScoped<IStore, FirstStore>();');
  s.set('src/App/Program.cs', s.get('src/App/Program.cs') + '\nclass Dormant { public object Value { get { var b = WebApplication.CreateBuilder(); b.Services.AddScoped<IStore, SecondStore>(); return b; } } }');
  const res = createConfidenceMapper(s, { semantic: true })({ id: 'r9_getter', page: '/probe', selector: '#trigger', interaction: 'click' });
  assert.ok(res.chainConfidence < .7, JSON.stringify(res.links));
  assert.ok(!res.links.some(l=>l.kind==='SERVICE'&&l.confidence>=.9));
});

test('R10 positive: AddKeyedScoped with matching literal [FromKeyedServices] key resolves the keyed implementation at high confidence', () => {
  const res = createConfidenceMapper(diFixture(
    'b.Services.AddKeyedScoped<IStore, FirstStore>("primary"); b.Services.AddKeyedScoped<IStore, SecondStore>("secondary");',
    '[FromKeyedServices("secondary")] IStore store'
  ), { semantic: true })({ id: 'r10_pos', page: '/probe', selector: '#trigger', interaction: 'click' });
  assert.ok(res.chainConfidence >= 0.9, JSON.stringify(res.links));
  const svc = res.links.find(l => l.kind === 'SERVICE');
  assert.equal(svc?.symbol, 'SecondStore.Execute()');
  assert.ok(!res.links.some(l => l.symbol?.startsWith('FirstStore.')));
});

test('R10 positive: unconditional duplicate literal keys use the last registration', () => {
  for (const lifetime of ['Scoped', 'Transient', 'Singleton']) {
    const res = createConfidenceMapper(diFixture(
      `b.Services.AddKeyed${lifetime}<IStore, FirstStore>("dup"); b.Services.AddKeyed${lifetime}<IStore, SecondStore>("dup");`,
      '[FromKeyedServices("dup")] IStore store'
    ), { semantic: true })({ id: 'r10_last', page: '/probe', selector: '#trigger', interaction: 'click' });
    assert.ok(res.chainConfidence >= 0.9, JSON.stringify(res.links));
    assert.equal(res.links.find(l => l.kind === 'SERVICE')?.symbol, 'SecondStore.Execute()');
    assert.ok(res.links.find(l => l.kind === 'SERVICE')?.reasons.includes('DI_LAST_REGISTRATION_WINS'));
  }
});

test('R10 equivalent escaped string keys and numeric spellings select the same last descriptor', () => {
  for (const [first, second, requested] of [['"dup"', String.raw`"\u0064up"`, '"dup"'], ['1', '0x1', '01'], ["'a'", String.raw`'\u0061'`, "'a'"]]) {
    const res = createConfidenceMapper(diFixture(
      `b.Services.AddKeyedScoped<IStore, FirstStore>(${first}); b.Services.AddKeyedScoped<IStore, SecondStore>(${second});`,
      `[FromKeyedServices(${requested})] IStore store`
    ), { semantic: true })({ id: 'r10_equal_key', page: '/probe', selector: '#trigger', interaction: 'click' });
    assert.ok(res.chainConfidence >= .9, JSON.stringify(res.links));
    assert.equal(res.links.find(l => l.kind === 'SERVICE')?.symbol, 'SecondStore.Execute()');
  }
});

test('R10 negative: non-literal key, KeyedService.AnyKey, or conditional duplicate key fails closed', () => {
  for (const [registrations, param] of [
    ['var k = args[0]; b.Services.AddKeyedScoped<IStore, FirstStore>(k);', '[FromKeyedServices("primary")] IStore store'],
    ['b.Services.AddKeyedScoped<IStore, FirstStore>(KeyedService.AnyKey);', '[FromKeyedServices("primary")] IStore store'],
    ['b.Services.AddKeyedScoped<IStore, FirstStore>("dup"); if (args.Length > 0) b.Services.AddKeyedScoped<IStore, SecondStore>("dup");', '[FromKeyedServices("dup")] IStore store'],
    ['b.Services.AddKeyedScoped<IStore, FirstStore>("primary");', '[FromKeyedServices("missing")] IStore store']
  ]) {
    const res = createConfidenceMapper(diFixture(registrations, param), { semantic: true })({
      id: 'r10_neg', page: '/probe', selector: '#trigger', interaction: 'click'
    });
    assert.ok(res.chainConfidence < 0.7, `Expected < 0.7 for ${registrations} / ${param}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.ok(!res.links.some(l => l.kind === 'SERVICE' && l.confidence >= 0.9));
  }
});
