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
    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
    <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0" />
  </ItemGroup>
</Project>`;

function buildPortalAndServisSources({
  extraPortalFiles = [],
  apiClientCode = null,
  servisLogicCode = null,
  portalProgramExtra = '',
  servisLaunch = false
} = {}) {
  const files = new Map([
    ['Musteri.Portal/Musteri.Portal.csproj', csproj],
    ['Musteri.Portal/Views/_ViewImports.cshtml', '@using Musteri.Portal\n@using Musteri.Portal.Models\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Musteri.Portal/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Musteri.Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Musteri.Portal/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Musteri.Portal.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${portalProgramExtra || `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(client => { client.BaseAddress = new System.Uri("http://localhost:5200"); });`}
var app = builder.Build();
app.UseStaticFiles();
app.UseRouting();
app.MapControllerRoute(name: "default", pattern: "{controller=Musteri}/{action=Index}/{id?}");
app.MapControllers();
app.Run();`],
    ['Musteri.Portal/Models/Musteri.cs', `namespace Musteri.Portal.Models;
public class Musteri {
  public int Id { get; set; }
  public string Unvan { get; set; } = "";
  public bool Aktif { get; set; }
}
public class MusteriOzetResponse {
  public int MusteriId { get; set; }
  public decimal ToplamHacim { get; set; }
}`],
    ['Musteri.Portal/ViewComponents/MusteriOzetViewComponent.cs', `namespace Musteri.Portal.ViewComponents;
using Microsoft.AspNetCore.Mvc;
using Musteri.Portal.Models;
public class MusteriOzetViewComponent : ViewComponent {
  public async Task<IViewComponentResult> InvokeAsync(int musteriId) {
    await Task.Yield();
    return View(new Musteri { Id = musteriId, Unvan = "ACME", Aktif = true });
  }
}`],
    ['Musteri.Portal/Views/Shared/Components/MusteriOzet/Default.cshtml', `@model Musteri.Portal.Models.Musteri
<div class="vc-musteri-ozet-kutusu" id="vc-ozet-panel">
  <a href="/musteri/detay/@(Model?.Id ?? 101)" id="vc-musteri-ozet-link">Müşteri Detayına Git</a>
</div>`],
    ['Musteri.Portal/Views/Musteri/Index.cshtml', `@model List<Musteri.Portal.Models.Musteri>
<div id="ozet-karti">
  @await Component.InvokeAsync("MusteriOzet", new { musteriId = 101 })
</div>`],
    ['Musteri.Portal/Controllers/MusteriController.cs', `namespace Musteri.Portal.Controllers;
using Microsoft.AspNetCore.Mvc;
using Musteri.Portal.Models;
public class MusteriController : Controller {
  public IActionResult Index() => View(new List<Musteri>());
  public IActionResult Detay(int id) => Ok(id);
}`],
    ['Musteri.Portal/Services/IMusteriApiClient.cs', `namespace Musteri.Portal.Services;
using Musteri.Portal.Models;
public interface IMusteriApiClient {
  Task<MusteriOzetResponse?> GetOzetAsync(int id);
  Task<MusteriOzetResponse?> GetEkstreAsync(int id);
}`],
    ['Musteri.Portal/Services/MusteriApiClient.cs', apiClientCode || `namespace Musteri.Portal.Services;
using System.Net.Http.Json;
using Musteri.Portal.Models;
public class MusteriApiClient : IMusteriApiClient {
  private readonly HttpClient _httpClient;
  public MusteriApiClient(HttpClient httpClient) { _httpClient = httpClient; }
  public async Task<MusteriOzetResponse?> GetOzetAsync(int id) {
    return await _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ozet/{id}");
  }
  public async Task<MusteriOzetResponse?> GetEkstreAsync(int id) {
    return await _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ekstre/{id}");
  }
}`],
    ['Musteri.Portal/Controllers/RaporController.cs', `namespace Musteri.Portal.Controllers;
using Microsoft.AspNetCore.Mvc;
using Musteri.Portal.Services;
[Route("raporlar")]
public class RaporController : Controller {
  private readonly IMusteriApiClient _musteriApiClient;
  public RaporController(IMusteriApiClient musteriApiClient) { _musteriApiClient = musteriApiClient; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("ozet/{id:int}")]
  public async Task<IActionResult> Ozet(int id) {
    var ozet = await _musteriApiClient.GetOzetAsync(id);
    return View(ozet);
  }
  [HttpGet("ekstre/{id:int}")]
  public async Task<IActionResult> Ekstre(int id) {
    var ekstre = await _musteriApiClient.GetEkstreAsync(id);
    return View("Index", ekstre);
  }
}`],
    // R40: retain the transport gate with a complete, data-free view fixture.
    ['Musteri.Portal/Views/Rapor/Ozet.cshtml', '<p>@Model.MusteriId</p>'],
    ['Musteri.Portal/Views/Rapor/Index.cshtml', `<div>
  <a href="/raporlar/ozet/101" id="link-rapor-ozet-101">Özet</a>
  <a href="/raporlar/ekstre/101" id="link-rapor-ekstre-101">Ekstre</a>
</div>`],
    ['Musteri.Servis/Musteri.Servis.csproj', csproj],
    ['Musteri.Servis/Program.cs', `using Microsoft.EntityFrameworkCore;
using Musteri.Servis.Data;
using Musteri.Servis.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddDbContext<ServisDbContext>();
builder.Services.AddScoped<MusteriServisLogik>();
var app = builder.Build();
app.UseRouting();
app.MapControllers();
app.Run();`],
    ['Musteri.Servis/Data/ServisDbContext.cs', `namespace Musteri.Servis.Data;
using Microsoft.EntityFrameworkCore;
public class MusteriKayit { public int Id { get; set; } public int MusteriId { get; set; } public decimal Tutar { get; set; } }
public class ServisDbContext : DbContext {
  public DbSet<MusteriKayit> MusteriKayitlari => Set<MusteriKayit>();
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<MusteriKayit>(entity => { entity.ToTable("tbl_MusteriKayitlari"); });
  }
}`],
    ['Musteri.Servis/Services/MusteriServisLogik.cs', servisLogicCode || `namespace Musteri.Servis.Services;
using Microsoft.EntityFrameworkCore;
using Musteri.Servis.Data;
public class MusteriServisLogik {
  private readonly ServisDbContext _context;
  public MusteriServisLogik(ServisDbContext context) { _context = context; }
  public async Task<object> HesaplaOzetAsync(int id) {
    var kayitlar = await _context.MusteriKayitlari.Where(x => x.MusteriId == id).ToListAsync();
    return kayitlar;
  }
  public async Task<object> HesaplaEkstreAsync(int id) {
    var kayitlar = await _context.MusteriKayitlari.Where(x => x.MusteriId == id).ToListAsync();
    return kayitlar;
  }
}`],
    ['Musteri.Servis/Controllers/MusteriServisApiController.cs', `namespace Musteri.Servis.Controllers;
using Microsoft.AspNetCore.Mvc;
using Musteri.Servis.Services;
[ApiController]
[Route("api/musteri-servis")]
public class MusteriServisApiController : ControllerBase {
  private readonly MusteriServisLogik _logik;
  public MusteriServisApiController(MusteriServisLogik logik) { _logik = logik; }
  [HttpGet("ozet/{id:int}")]
  public async Task<IActionResult> GetOzet(int id) => Ok(await _logik.HesaplaOzetAsync(id));
  [HttpGet("ekstre/{id:int}")]
  public async Task<IActionResult> GetEkstre(int id) => Ok(await _logik.HesaplaEkstreAsync(id));
}`],
    ...extraPortalFiles
  ]);
  if (servisLaunch) {
    files.set('Musteri.Servis/Properties/launchSettings.json', JSON.stringify({
      profiles: { Servis: { commandName: 'Project', applicationUrl: 'http://localhost:5200' } }
    }));
  }
  return files;
}

let baseMapper;
test.before(() => {
  baseMapper = createConfidenceMapper(buildPortalAndServisSources(), { semantic: true, efModel: null });
});

test('SORUN 1 Pozitif: ViewComponent gorunumundeki eleman UI ile ACTION arasina VIEW_COMPONENT halkasi ekler', () => {
  const res = baseMapper({ id: 'G-009', page: '/musteri', selector: '#vc-musteri-ozet-link', interaction: 'click' });
  const kinds = res.links.map(l => l.kind);
  const uiIdx = kinds.indexOf('UI');
  const vcIdx = kinds.indexOf('VIEW_COMPONENT');
  const actIdx = kinds.indexOf('ACTION');
  assert.ok(uiIdx >= 0 && vcIdx > uiIdx && actIdx > vcIdx, `Unexpected ring order: ${kinds.join(' -> ')}`);
  const vcLink = res.links[vcIdx];
  assert.equal(vcLink.file, 'Musteri.Portal/ViewComponents/MusteriOzetViewComponent.cs');
  assert.equal(vcLink.line, 5);
  assert.equal(vcLink.symbol, 'MusteriOzetViewComponent.InvokeAsync(int musteriId)');
  assert.ok(vcLink.confidence >= 0.90, JSON.stringify(vcLink));
  assert.ok(res.chainConfidence >= 0.90, JSON.stringify(res.links));
});

test('SORUN 1 Pozitif 2: Views/<Ctrl>/Components/<Ad>/Default.cshtml ve [ViewComponent(Name=...)]zniteligi VIEW_COMPONENT halkasi uretir', () => {
  const sources = buildPortalAndServisSources({
    extraPortalFiles: [
      ['Musteri.Portal/ViewComponents/OzelOzetComponent.cs', `namespace Musteri.Portal.ViewComponents;
using Microsoft.AspNetCore.Mvc;
[ViewComponent(Name = "OzelOzet")]
public class OzelOzetComponent : ViewComponent {
  public IViewComponentResult Invoke() => View();
}`],
      ['Musteri.Portal/Views/Musteri/Components/OzelOzet/Default.cshtml', '<a href="/musteri/detay/101" id="vc-ctrl-ozel-link">Özel Detay</a>'],
      ['Musteri.Portal/Views/Musteri/Index.cshtml', '@await Component.InvokeAsync("OzelOzet")']
    ]
  });
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  const res = mapper({ id: 'vc-ctrl-pos', page: '/musteri', selector: '#vc-ctrl-ozel-link', interaction: 'click' });
  const vcLink = res.links.find(l => l.kind === 'VIEW_COMPONENT');
  assert.ok(vcLink && vcLink.confidence >= 0.90, JSON.stringify(res.links));
  assert.equal(vcLink.symbol, 'OzelOzetComponent.Invoke()');
  assert.ok(res.chainConfidence >= 0.90, JSON.stringify(res.links));
});

test('SORUN 1 Negatif (>=2): iki ayni adli ViewComponent sinifi veya eksik ViewComponent sinifi zinciri <0.90 tutar', () => {
  // Negatif 1: Iki farkli namespace altinda ayni adli MusteriOzetViewComponent
  const dupSources = buildPortalAndServisSources({
    extraPortalFiles: [
      ['Musteri.Portal/ViewComponents/DuplicateMusteriOzetViewComponent.cs', `namespace Musteri.Portal.OtherComponents;
using Microsoft.AspNetCore.Mvc;
public class MusteriOzetViewComponent : ViewComponent {
  public IViewComponentResult Invoke() => View();
}`]
    ]
  });
  const dupRes = createConfidenceMapper(dupSources, { semantic: true, efModel: null })({
    id: 'vc-dup-neg', page: '/musteri', selector: '#vc-musteri-ozet-link', interaction: 'click'
  });
  assert.ok(dupRes.chainConfidence < 0.90, JSON.stringify(dupRes.links));
  assert.ok(dupRes.links.every(l => l.confidence < 0.90), JSON.stringify(dupRes.links));
  assert.ok(dupRes.links.some(l => l.kind === 'VIEW_COMPONENT' && l.reasons.includes('VIEW_COMPONENT_AMBIGUOUS')));

  // Negatif 2: ViewComponent gorunumu var ama ViewComponent C# sinifi yok
  const missingVcSources = buildPortalAndServisSources();
  missingVcSources.delete('Musteri.Portal/ViewComponents/MusteriOzetViewComponent.cs');
  const missingVcRes = createConfidenceMapper(missingVcSources, { semantic: true, efModel: null })({
    id: 'vc-missing-neg', page: '/musteri', selector: '#vc-musteri-ozet-link', interaction: 'click'
  });
  assert.ok(missingVcRes.chainConfidence < 0.90, JSON.stringify(missingVcRes.links));
  assert.ok(missingVcRes.links.every(l => l.confidence < 0.90), JSON.stringify(missingVcRes.links));
  assert.ok(missingVcRes.links.some(l => l.reasons.includes('VIEW_COMPONENT_SELECTION_UNVERIFIED')));
});

test('SORUN 2 / R32: saf HttpClient sarmalayici bildirimde tek SERVICE ve API tarafi MusteriServisLogik SERVICE olur', () => {
  for (const [id, selector, clientLine, apiMethod, svcMethod] of [
    ['G-011', '#link-rapor-ozet-101', 7, 'MusteriServisApiController.GetOzet(int id)', 'MusteriServisLogik.HesaplaOzetAsync(int id)'],
    ['G-027', '#link-rapor-ekstre-101', 10, 'MusteriServisApiController.GetEkstre(int id)', 'MusteriServisLogik.HesaplaEkstreAsync(int id)']
  ]) {
    const res = baseMapper({ id, page: '/raporlar', selector, interaction: 'click' });
    // R32: transport evidence belongs to the wrapper declaration, exactly once.
    assert.equal(res.links.filter(l => l.kind === 'SERVICE' && l.file?.endsWith('MusteriApiClient.cs')).length, 1);
    assert.ok(!res.links.some(l => l.kind === 'HTTP_CLIENT'));
    const httpLink = res.links.find(l => l.kind === 'SERVICE' && l.file?.endsWith('MusteriApiClient.cs'));
    assert.ok(httpLink, JSON.stringify(res.links));
    assert.equal(httpLink.file, 'Musteri.Portal/Services/MusteriApiClient.cs');
    assert.equal(httpLink.line, clientLine);
    // (b) API tarafinda MusteriServisLogik REPOSITORY degil SERVICE olarak siniflandirilir
    const apiLink = res.links.find(l => l.kind === 'API_ACTION');
    assert.equal(apiLink?.symbol, apiMethod);
    const svcLink = res.links.find(l => l.symbol === svcMethod);
    assert.ok(svcLink, JSON.stringify(res.links));
    assert.equal(svcLink.kind, 'SERVICE');
    assert.ok(!res.links.some(l => l.kind === 'REPOSITORY' && l.symbol?.startsWith('MusteriServisLogik.')), JSON.stringify(res.links));
  }
});

test('SORUN 2 Negatif (>=2): is mantigi (if / hesaplama) iceren HttpClient istemcisi SERVICE kalir; API tarafi Repository adli sinif REPOSITORY kalir', () => {
  // Negatif 1 & 2 (SORUN 2a):GetOzetAsync icinde if kosulu, GetEkstreAsync icinde aritmetik hesaplama -> her ikisi de SERVICE kalir
  const logicClientSources = buildPortalAndServisSources({
    apiClientCode: `namespace Musteri.Portal.Services;
using System.Net.Http.Json;
using Musteri.Portal.Models;
public class MusteriApiClient : IMusteriApiClient {
  private readonly HttpClient _httpClient;
  public MusteriApiClient(HttpClient httpClient) { _httpClient = httpClient; }
  public async Task<MusteriOzetResponse?> GetOzetAsync(int id) {
    if (id <= 0) return null;
    return await _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ozet/{id}");
  }
  public async Task<MusteriOzetResponse?> GetEkstreAsync(int id) {
    var aboneNo = id * 10 + 1;
    return await _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ekstre/{aboneNo}");
  }
}`,
    // Negatif 3 & 4 (SORUN 2b): API tarafinda Repository ve Dal adli siniflar -> REPOSITORY kalir
    servisLogicCode: `namespace Musteri.Servis.Services;
using Microsoft.EntityFrameworkCore;
using Musteri.Servis.Data;
public class MusteriRepository {
  private readonly ServisDbContext _context;
  public MusteriRepository(ServisDbContext context) { _context = context; }
  public async Task<object> GetirAsync(int id) => await _context.MusteriKayitlari.Where(x => x.MusteriId == id).ToListAsync();
}
public class MusteriServisDal {
  private readonly ServisDbContext _context;
  public MusteriServisDal(ServisDbContext context) { _context = context; }
  public async Task<object> ListeleAsync(int id) => await _context.MusteriKayitlari.Where(x => x.MusteriId == id).ToListAsync();
}
public class MusteriServisLogik {
  private readonly MusteriRepository _repo;
  private readonly MusteriServisDal _dal;
  public MusteriServisLogik(MusteriRepository repo, MusteriServisDal dal) { _repo = repo; _dal = dal; }
  public async Task<object> HesaplaOzetAsync(int id) => await _repo.GetirAsync(id);
  public async Task<object> HesaplaEkstreAsync(int id) => await _dal.ListeleAsync(id);
}`
  });
  logicClientSources.set('Musteri.Servis/Program.cs', logicClientSources.get('Musteri.Servis/Program.cs')
    .replace('builder.Services.AddScoped<MusteriServisLogik>();', 'builder.Services.AddScoped<MusteriRepository>();\nbuilder.Services.AddScoped<MusteriServisDal>();\nbuilder.Services.AddScoped<MusteriServisLogik>();'));
  const mapper = createConfidenceMapper(logicClientSources, { semantic: true, efModel: null });

  const ozetRes = mapper({ id: 'neg-if-client', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click' });
  assert.ok(ozetRes.links.some(l => l.kind === 'SERVICE' && l.symbol === 'MusteriApiClient.GetOzetAsync(int id)'), JSON.stringify(ozetRes.links));
  assert.ok(ozetRes.links.some(l => l.kind === 'SERVICE' && l.symbol === 'MusteriServisLogik.HesaplaOzetAsync(int id)'), JSON.stringify(ozetRes.links));
  assert.ok(ozetRes.links.some(l => l.kind === 'REPOSITORY' && l.symbol === 'MusteriRepository.GetirAsync(int id)'), JSON.stringify(ozetRes.links));

  const ekstreRes = mapper({ id: 'neg-calc-client', page: '/raporlar', selector: '#link-rapor-ekstre-101', interaction: 'click' });
  assert.ok(ekstreRes.links.some(l => l.kind === 'SERVICE' && l.symbol === 'MusteriApiClient.GetEkstreAsync(int id)'), JSON.stringify(ekstreRes.links));
  assert.ok(ekstreRes.links.some(l => l.kind === 'REPOSITORY' && l.symbol === 'MusteriServisDal.ListeleAsync(int id)'), JSON.stringify(ekstreRes.links));
});

test('SORUN 2 Ek Negatif: kosullu DI altindaki saf HttpClient sarmalayici ve rolu belirsiz (Service/Repository olmayan) DbContext erisim sinifi <0.90 kalir', () => {
  const sources = buildPortalAndServisSources({
    servisLaunch: true,
    portalProgramExtra: `if (args.Length > 0) { builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(client => { client.BaseAddress = new System.Uri("http://localhost:5200"); }); }`,
    servisLogicCode: `namespace Musteri.Servis.Services;
using Microsoft.EntityFrameworkCore;
using Musteri.Servis.Data;
public class MusteriIslemci {
  private readonly ServisDbContext _context;
  public MusteriIslemci(ServisDbContext context) { _context = context; }
  public async Task<object> GetirAsync(int id) => await _context.MusteriKayitlari.Where(x => x.MusteriId == id).ToListAsync();
}
public class MusteriServisLogik {
  private readonly MusteriIslemci _islemci;
  public MusteriServisLogik(MusteriIslemci islemci) { _islemci = islemci; }
  public async Task<object> HesaplaOzetAsync(int id) => await _islemci.GetirAsync(id);
  public async Task<object> HesaplaEkstreAsync(int id) => await _islemci.GetirAsync(id);
}`
  });
  sources.set('Musteri.Servis/Program.cs', sources.get('Musteri.Servis/Program.cs')
    .replace('builder.Services.AddScoped<MusteriServisLogik>();', 'builder.Services.AddScoped<MusteriIslemci>();\nbuilder.Services.AddScoped<MusteriServisLogik>();'));
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });

  const condClientRes = mapper({ id: 'neg-cond-client', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click' });
  assert.ok(condClientRes.chainConfidence < 0.90, JSON.stringify(condClientRes.links));
  assert.ok(condClientRes.links.find(l => l.kind === 'SERVICE')?.confidence < 0.90);

  const directApiRes = mapper({ id: 'neg-ambig-role', page: '/api/musteri-servis/ozet/101', selector: 'GET /api/musteri-servis/ozet/{id:int}', interaction: 'click' });
  const islemciLink = directApiRes.links.find(l => l.symbol === 'MusteriIslemci.GetirAsync(int id)');
  assert.ok(islemciLink, JSON.stringify(directApiRes.links));
  assert.ok(islemciLink.confidence < 0.90, JSON.stringify(islemciLink));
  assert.ok(islemciLink.reasons.includes('ROLE_CLASSIFICATION_UNVERIFIED'), JSON.stringify(islemciLink));
});
