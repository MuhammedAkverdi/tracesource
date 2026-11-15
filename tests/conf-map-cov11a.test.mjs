import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const csproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.35" />
    <PackageReference Include="Refit.HttpClientFactory" Version="7.1.2" />
  </ItemGroup>
</Project>`;

function buildBaseSources() {
  return new Map([
    ['Web/Web.csproj', csproj],
    ['Web/Properties/launchSettings.json', JSON.stringify({
      profiles: { Web: { commandName: 'Project', applicationUrl: 'http://localhost:5000' } }
    })],
    ['Web/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Refit;
using Web.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<IKlinikServisi, KlinikServisi>();
builder.Services.AddRefitClient<ITahlilRefitApi>()
    .ConfigureHttpClient(c => c.BaseAddress = new System.Uri("http://localhost:5200/api/v1/"));
var app = builder.Build();
app.UseStaticFiles();
app.UseRouting();
app.MapControllerRoute(name: "default", pattern: "{controller=Musteri}/{action=Index}/{id?}");
app.MapControllers();
app.Run();`],
    ['Web/Models/Musteri.cs', `namespace Web.Models;
public class Musteri {
  public int Id { get; set; }
  public string Unvan { get; set; } = "";
}`],
    ['Web/Services/ITahlilRefitApi.cs', `using System.Threading.Tasks;
using Refit;
namespace Web.Services;
public interface ITahlilRefitApi {
  [Get("/tahliller/{kod}")]
  Task<string> GetTahlilAsync(string kod);
}
public interface IKlinikServisi {
  Task<string> SorgulaAsync(string kod);
}
public class KlinikServisi : IKlinikServisi {
  private readonly ITahlilRefitApi _api;
  public KlinikServisi(ITahlilRefitApi api) { _api = api; }
  public Task<string> SorgulaAsync(string kod) => _api.GetTahlilAsync(kod);
}`],
    ['Web/Controllers/MusteriController.cs', `using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Web.Models;
using Web.Services;
namespace Web.Controllers;
public class MusteriController : Controller {
  private readonly ITahlilRefitApi _klinik;
  public MusteriController(ITahlilRefitApi klinik) { _klinik = klinik; }
  public IActionResult Index() => View(new Musteri { Id = 101, Unvan = "ACME" });
  public IActionResult Detay(int id) => Ok(id);
  [HttpGet("/raporlar/ozet/{id:int}")]
  public IActionResult Ozet(int id) => Ok(id);
  [HttpGet("/raporlar/dinamik/{kategori}")]
  public IActionResult Dinamik(string kategori) => Ok(kategori);
  [HttpPost("/api/tarife/sanayi")]
  public IActionResult SanayiTarife() => Ok();
  [HttpPost("/tahlil/sorgula")]
  public async Task<IActionResult> TahlilSorgula(string kod) => Ok(await _klinik.GetTahlilAsync(kod));
}`],
    ['Web/Views/Shared/_Layout.cshtml', `<html><body>@RenderBody()<script src="/js/jquery.min.js"></script><script src="/js/app.js"></script></body></html>`],
    ['Web/Views/_ViewStart.cshtml', `@{ Layout = "_Layout"; }`],
    ['Web/Views/Musteri/Index.cshtml', `@model Web.Models.Musteri
<div>
  <a id="vc-coalesce-ok" href="/musteri/detay/@(Model?.Id ?? 101)">Detay</a>
  <a id="vc-nullcond-only" href="/musteri/detay/@(Model?.Id)">Eksik</a>
  <a id="vc-wrong-type" href="/raporlar/ozet/@(Model?.Unvan ?? 101)">YanlisTip</a>
  <a id="vc-overflow-int" href="/raporlar/ozet/@(Model?.Id ?? 999999999999)">Overflow</a>
  <button id="btn-abs-delete" type="button" data-id="@Model.Id">Sil</button>
  <button id="btn-abs-tmpl" type="button" data-id="@Model.Id">SilTmpl</button>
  <button id="btn-abs-badtype" type="button" data-kod="@Model.Unvan">SilYanlis</button>
  <button id="btn-abs-confirm" type="button" data-id="@Model.Id">SilConfirm</button>
  <button id="btn-date-static" type="button">RaporStatic</button>
  <button id="btn-date-dynamic" type="button">RaporDynamic</button>
  <button id="btn-data-fallback" type="button" data-tur="sanayi">Tarife</button>
  <form action="/tahlil/sorgula" method="post"><button id="btn-refit-base" type="submit">Tahlil</button></form>
</div>`],
    ['Web/wwwroot/js/jquery.min.js', '/* jquery */'],
    ['Web/wwwroot/js/app.js', `$(document).on('click', '#btn-abs-delete', function() {
  var id = $(this).data('id');
  fetch('http://localhost:5200/api/v1/sayaclar/' + id, { method: 'DELETE' });
});
$(document).on('click', '#btn-abs-tmpl', function() {
  var id = $(this).data('id');
  fetch(\`http://localhost:5200/api/v1/sayaclar/\${id}\`, { method: 'DELETE' });
});
$(document).on('click', '#btn-abs-badtype', function() {
  var kod = $(this).data('kod');
  fetch('http://localhost:5200/api/v1/sayaclar/' + kod, { method: 'DELETE' });
});
$(document).on('click', '#btn-abs-confirm', function() {
  var id = $(this).data('id');
  if (confirm('Silinsin mi?')) {
    fetch('http://localhost:5200/api/v1/sayaclar/' + id, { method: 'DELETE' });
  }
});
$(document).on('click', '#btn-date-static', function() {
  window.location.href = '/raporlar/ozet/101?ts=' + Date.now();
});
$(document).on('click', '#btn-date-dynamic', function() {
  var tip = window.__raporTip || 'finans';
  window.location.href = '/raporlar/dinamik/' + tip + '?ts=' + Date.now();
});
$(document).on('click', '#btn-data-fallback', function() {
  var tur = $(this).data('tur') || 'genel';
  fetch('/api/tarife/' + tur, { method: 'POST' });
});`],
    ['Api/Api.csproj', csproj],
    ['Api/Properties/launchSettings.json', JSON.stringify({
      profiles: { Api: { commandName: 'Project', applicationUrl: 'http://localhost:5200' } }
    })],
    ['Api/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyHeader().AllowAnyMethod()));
var app = builder.Build();
app.UseRouting();
app.UseCors();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) =>
{
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.MapGet("/api/v1/sayaclar-direct/{id:int}", async (int id, IKesintiServisi service) =>
    Results.Ok(await service.GetSayacByIdAsync(id)));
app.MapGet("/api/v1/sayaclar-untyped/{id:int}", async (string id, IKesintiServisi service) =>
{
    var sayac = await service.GetSayacByIdAsync(1);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.MapGet("/api/v1/sayaclar-computed/{id:int}", async (int id, IKesintiServisi service) =>
{
    var sayac = await service.GetSayacByIdAsync(id + 1);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.MapControllers();
app.Run();`],
    ['Api/Services/KesintiServisi.cs', `using System.Data;
using System.Threading.Tasks;
using Dapper;
using Microsoft.Data.SqlClient;
namespace Api.Services;
public class Sayac { public int Id { get; set; } }
public interface IKesintiServisi { Task<Sayac?> GetSayacByIdAsync(int id); }
public class KesintiServisi : IKesintiServisi {
  public async Task<Sayac?> GetSayacByIdAsync(int id) {
    using IDbConnection conn = new SqlConnection("Server=localhost;Database=EnerjiDb;Trusted_Connection=True;");
    return await conn.QueryFirstOrDefaultAsync<Sayac>("SELECT * FROM tbl_sayac_tanim WHERE Id = @Id", new { Id = id });
  }
}`],
    ['Api/Controllers/SayacApiController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Api.Controllers;
[ApiController]
[Route("api/v1/sayaclar")]
public class SayacApiController : ControllerBase {
  [HttpDelete("{id:int}")]
  public IActionResult Sil(int id) => NoContent();
}
[ApiController]
[Route("api/v1/tahliller")]
public class TahlilApiController : ControllerBase {
  [HttpGet("{kod}")]
  public IActionResult GetTahlil(string kod) => Ok(kod);
}`]
  ]);
}

let sharedMapper;
test.before(() => {
  sharedMapper = createConfidenceMapper(buildBaseSources(), { semantic: true });
});

test('cov11a Rule 1 positive: Razor null-coalescing int model property with int fallback proves route template', () => {
  const res = sharedMapper({ id: 'r1_pos', page: '/Musteri/Index', selector: '#vc-coalesce-ok', interaction: 'click' });
  const ep = res.links.find(l => l.kind === 'ENDPOINT');
  const act = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(ep && ep.confidence >= 0.94, JSON.stringify(ep));
  assert.ok(ep.reasons.includes('RAZOR_ROUTE_TEMPLATE_UNIQUE'));
  assert.ok(!ep.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
  assert.ok(act && act.confidence >= 0.94, JSON.stringify(act));
  assert.ok(res.chainConfidence >= 0.9);
});

test('cov11a Rule 1 negatives: null-conditional without fallback, string property on int constraint, and int overflow stay capped', () => {
  for (const selector of ['#vc-nullcond-only', '#vc-wrong-type', '#vc-overflow-int']) {
    const res = sharedMapper({ id: 'r1_neg_' + selector.slice(1), page: '/Musteri/Index', selector, interaction: 'click' });
    const ep = res.links.find(l => l.kind === 'ENDPOINT');
    assert.ok(ep && ep.confidence <= 0.65, `${selector}: ${JSON.stringify(ep)}`);
    assert.ok(ep.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
    assert.ok(res.chainConfidence < 0.7);
  }
});

test('cov11a Rule 2 positive: absolute cross-origin URL with Razor int data attribute verifies route constraint in concat and template literal', () => {
  for (const selector of ['#btn-abs-delete', '#btn-abs-tmpl']) {
    const res = sharedMapper({ id: 'r2_pos_' + selector.slice(1), page: '/Musteri/Index', selector, interaction: 'click' });
    const ep = res.links.find(l => l.kind === 'ENDPOINT');
    const api = res.links.find(l => l.kind === 'API_ACTION');
    assert.ok(ep && ep.confidence >= 0.94, JSON.stringify(ep));
    assert.ok(ep.reasons.includes('RAZOR_ROUTE_TEMPLATE_UNIQUE'));
    assert.ok(!ep.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
    assert.ok(api && api.confidence >= 0.94, JSON.stringify(api));
    assert.ok(res.chainConfidence >= 0.9);
  }
});

test('cov11a Rule 2 negative: incompatible string data attribute against int constraint stays below 0.9', () => {
  const badType = sharedMapper({ id: 'r2_neg_type', page: '/Musteri/Index', selector: '#btn-abs-badtype', interaction: 'click' });
  const badEp = badType.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(badEp && badEp.confidence <= 0.65, JSON.stringify(badEp));
  assert.ok(badEp.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
  assert.ok(badType.chainConfidence < 0.7);
});

test('cov11a Rule 2 positive R14: confirm() main flow preserves proven int route constraint', () => {
  const confirmGuard = sharedMapper({ id: 'r2_pos_confirm', page: '/Musteri/Index', selector: '#btn-abs-confirm', interaction: 'click' });
  const confirmEp = confirmGuard.links.find(l => l.kind === 'ENDPOINT');
  assert.equal(confirmEp?.confidence, 0.96); // LIDER-HAKEM 2026-10-22 R14
  assert.ok(confirmEp.reasons.includes('RAZOR_ROUTE_TEMPLATE_UNIQUE'));
  assert.ok(!confirmEp.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
  assert.ok(confirmEp.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW')); // LIDER-HAKEM 2026-10-22 R14
  assert.ok(!confirmEp.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL')); // LIDER-HAKEM 2026-10-22 R14
  assert.equal(confirmGuard.links.find(l => l.kind === 'API_ACTION')?.confidence, 0.94); // LIDER-HAKEM 2026-10-22 R14
  assert.equal(confirmGuard.chainConfidence, 0.92); // LIDER-HAKEM 2026-10-22 R14
});

test('cov11a Rule 3 positive: Date.now() in query string and known data attribute with logical OR fallback resolve without CALL_EFFECT_UNRESOLVED', () => {
  const dateStatic = sharedMapper({ id: 'r3_pos_date', page: '/Musteri/Index', selector: '#btn-date-static', interaction: 'click' });
  const ep1 = dateStatic.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(ep1 && ep1.confidence >= 0.94, JSON.stringify(ep1));
  assert.ok(ep1.reasons.includes('STATIC_ROUTE_DYNAMIC_QUERY'));
  assert.ok(!ep1.reasons.includes('CALL_EFFECT_UNRESOLVED'));
  assert.ok(dateStatic.chainConfidence >= 0.9);

  const dataFallback = sharedMapper({ id: 'r3_pos_data', page: '/Musteri/Index', selector: '#btn-data-fallback', interaction: 'click' });
  const ep2 = dataFallback.links.find(l => l.kind === 'ENDPOINT');
  const act2 = dataFallback.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(ep2 && ep2.confidence >= 0.94, JSON.stringify(ep2));
  assert.ok(act2 && act2.confidence >= 0.94, JSON.stringify(act2));
  assert.ok(dataFallback.chainConfidence >= 0.9);
});

test('cov11a Rule 3 negatives: window.__raporTip global stays 0.65 dynamic route and mutated Date.now emits CALL_EFFECT_UNRESOLVED', () => {
  const dyn = sharedMapper({ id: 'r3_neg_window', page: '/Musteri/Index', selector: '#btn-date-dynamic', interaction: 'click' });
  const dynEp = dyn.links.find(l => l.kind === 'ENDPOINT');
  assert.equal(dynEp?.confidence, 0.65, JSON.stringify(dynEp));
  assert.ok(dynEp.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED'));
  assert.ok(dynEp.reasons.includes('DYNAMIC_ROUTE_EXPRESSION'));
  assert.ok(!dynEp.reasons.includes('CALL_EFFECT_UNRESOLVED'));
  assert.ok(dyn.chainConfidence < 0.7);

  const mutatedSources = buildBaseSources();
  mutatedSources.set('Web/wwwroot/js/app.js', `Date.now = function() { return 0; };\n` + mutatedSources.get('Web/wwwroot/js/app.js'));
  const mutatedMapper = createConfidenceMapper(mutatedSources, { semantic: false, efModel: null });
  const mutated = mutatedMapper({ id: 'r3_neg_mutated', page: '/Musteri/Index', selector: '#btn-date-static', interaction: 'click' });
  const mutEp = mutated.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(mutEp && mutEp.confidence <= 0.45, JSON.stringify(mutEp));
  assert.ok(mutEp.reasons.includes('CALL_EFFECT_UNRESOLVED'));
});

test('cov11a Rule 4 positive: Minimal API lambda with Results.Ok/NotFound ternary or direct Results.Ok proves single DI delegation', () => {
  for (const [id, page, selector] of [
    ['r4_pos_ternary', '/api/v1/sayaclar/1', 'GET /api/v1/sayaclar/{id}'],
    ['r4_pos_direct', '/api/v1/sayaclar-direct/1', 'GET /api/v1/sayaclar-direct/{id}']
  ]) {
    const res = sharedMapper({ id, page, selector, interaction: 'click' });
    const api = res.links.find(l => l.kind === 'API_ACTION');
    const svc = res.links.find(l => l.kind === 'SERVICE');
    const tbl = res.links.find(l => l.kind === 'TABLE');
    assert.equal(api?.confidence, 0.92, JSON.stringify(res.links));
    assert.ok(api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
    assert.ok(svc && svc.confidence >= 0.92, JSON.stringify(svc));
    assert.ok(tbl && tbl.symbol === 'tbl_sayac_tanim' && tbl.confidence >= 0.92, JSON.stringify(tbl));
    assert.ok(res.chainConfidence >= 0.9);
  }
});

test('cov11a Rule 4 negatives: Minimal API with mismatched route parameter type or computed argument stays MINIMAL_API_BINDING_UNVERIFIED', () => {
  for (const [id, page, selector] of [
    ['r4_neg_type', '/api/v1/sayaclar-untyped/1', 'GET /api/v1/sayaclar-untyped/{id}'],
    ['r4_neg_computed', '/api/v1/sayaclar-computed/1', 'GET /api/v1/sayaclar-computed/{id}']
  ]) {
    const res = sharedMapper({ id, page, selector, interaction: 'click' });
    const api = res.links.find(l => l.kind === 'API_ACTION');
    assert.equal(api?.confidence, 0.65, JSON.stringify(api));
    assert.ok(api.reasons.includes('MINIMAL_API_BINDING_UNVERIFIED'));
    assert.ok(res.chainConfidence < 0.7);
  }
});

test('cov11a Rule 5 positive and negatives: Refit BaseAddress path prefix resolves internal API and fails closed on external or conditional BaseAddress', () => {
  const pos = createConfidenceMapper(buildBaseSources())({ id: 'r5_pos', page: '/Musteri/Index', selector: '#btn-refit-base', interaction: 'click' });
  const refit = pos.links.find(l => l.kind === 'REFIT');
  const api = pos.links.find(l => l.kind === 'API_ACTION');
  assert.ok(refit && refit.confidence >= 0.94, JSON.stringify(pos.links));
  assert.ok(api && api.symbol?.startsWith('TahlilApiController.GetTahlil') && api.confidence >= 0.9, JSON.stringify(pos.links));
  assert.ok(pos.chainConfidence >= 0.9);

  const extSources = buildBaseSources();
  extSources.set('Web/Program.cs', extSources.get('Web/Program.cs').replace('http://localhost:5200/api/v1/', 'http://localhost:5300/api/v1/'));
  const extRes = createConfidenceMapper(extSources, { semantic: false, efModel: null })({ id: 'r5_neg_ext', page: '/Musteri/Index', selector: '#btn-refit-base', interaction: 'click' });
  assert.ok(extRes.links.some(l => l.kind === 'API_ACTION' && l.reasons.includes('API_ROUTE_UNRESOLVED')));
  assert.equal(extRes.chainConfidence, 0);

  const condSources = buildBaseSources();
  condSources.set('Web/Program.cs', condSources.get('Web/Program.cs').replace(
    'c => c.BaseAddress = new System.Uri("http://localhost:5200/api/v1/")',
    'c => { if (args.Length > 0) c.BaseAddress = new System.Uri("http://localhost:5200/api/v1/"); }'
  ));
  const condRes = createConfidenceMapper(condSources, { semantic: false, efModel: null })({ id: 'r5_neg_cond', page: '/Musteri/Index', selector: '#btn-refit-base', interaction: 'click' });
  assert.ok(condRes.links.some(l => l.kind === 'API_ACTION' && l.reasons.includes('API_ROUTE_UNRESOLVED')));
  assert.equal(condRes.chainConfidence, 0);
});
