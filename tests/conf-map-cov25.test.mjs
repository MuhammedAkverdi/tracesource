import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { isKnownThirdPartyHost } from '../packages/multi-repo-workspace/src/confidence-conventions.js';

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

function buildCov25Workspace({
  portalRegistration = `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(client => { client.BaseAddress = new System.Uri("http://localhost:5200"); });`,
  portalAppsettings = null,
  portalDevAppsettings = null,
  apiClientCode = null,
  servisLaunchUrl = null,
  secondApiProject = false,
  sameProjectApi = false
} = {}) {
  const files = new Map([
    ['Musteri.Portal/Musteri.Portal.csproj', csproj],
    ['Musteri.Portal/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Musteri.Portal/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Musteri.Portal.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${portalRegistration}
var app = builder.Build();
app.UseStaticFiles();
app.UseRouting();
app.MapControllers();
app.Run();`],
    // R40: this transport-positive fixture must include its rendered template.
    ['Musteri.Portal/Views/Rapor/Ozet.cshtml', '<p>@Model.MusteriId</p>'],
    ['Musteri.Portal/Views/Rapor/Index.cshtml', `<div>
  <a href="/raporlar/ozet/101" id="link-rapor-ozet-101">Ozet</a>
  <a href="/raporlar/ekstre/101" id="link-rapor-ekstre-101">Ekstre</a>
  <a href="/raporlar/kaydet" id="link-rapor-kaydet">Kaydet</a>
</div>`],
    ['Musteri.Portal/Services/IMusteriApiClient.cs', `namespace Musteri.Portal.Services;
using System.Threading.Tasks;
public record MusteriOzetResponse(int MusteriId, decimal ToplamHacim);
public record MusteriIslemIstek(int MusteriId, decimal Tutar);
public interface IMusteriApiClient {
  Task<MusteriOzetResponse?> GetOzetAsync(int id);
  Task<MusteriOzetResponse?> GetEkstreAsync(int id);
  Task<bool> KaydetAsync(MusteriIslemIstek istek);
}`],
    ['Musteri.Portal/Services/MusteriApiClient.cs', apiClientCode || `namespace Musteri.Portal.Services;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
public class MusteriApiClient : IMusteriApiClient {
  private readonly HttpClient _httpClient;
  public MusteriApiClient(HttpClient httpClient) { _httpClient = httpClient; }
  public async Task<MusteriOzetResponse?> GetOzetAsync(int id) {
    return await _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ozet/{id}");
  }
  public async Task<MusteriOzetResponse?> GetEkstreAsync(int id) {
    return await _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ekstre/{id}");
  }
  public async Task<bool> KaydetAsync(MusteriIslemIstek istek) {
    var response = await _httpClient.PostAsJsonAsync("/api/musteri-servis/islem", istek);
    return response.IsSuccessStatusCode;
  }
}`],
    ['Musteri.Portal/Controllers/RaporController.cs', `namespace Musteri.Portal.Controllers;
using System.Threading.Tasks;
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
  [HttpGet("kaydet")]
  public async Task<IActionResult> Kaydet() {
    await _musteriApiClient.KaydetAsync(new MusteriIslemIstek(101, 250m));
    return RedirectToAction(nameof(Index));
  }
}`]
  ]);

  if (portalAppsettings !== null) {
    files.set('Musteri.Portal/appsettings.json', portalAppsettings);
  }
  if (portalDevAppsettings !== null) {
    files.set('Musteri.Portal/appsettings.Development.json', portalDevAppsettings);
  }

  const apiControllerSource = `namespace Musteri.Servis.Controllers;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Musteri.Servis.Services;
[ApiController]
[Route("api/musteri-servis")]
public class MusteriServisApiController : ControllerBase {
  private readonly MusteriServisLogik _logik;
  public MusteriServisApiController(MusteriServisLogik logik) { _logik = logik; }
  [HttpGet("ozet/{id:int}")]
  public async Task<IActionResult> GetOzet(int id) {
    var ozet = await _logik.HesaplaOzetAsync(id);
    return Ok(ozet);
  }
  [HttpGet("ekstre/{id:int}")]
  public async Task<IActionResult> GetEkstre(int id) {
    var ekstre = await _logik.HesaplaEkstreAsync(id);
    return Ok(ekstre);
  }
  [HttpPost("islem")]
  public async Task<IActionResult> IslemKaydet() {
    var sonuc = await _logik.HesaplaOzetAsync(1);
    return Ok(sonuc);
  }
}`;

  if (sameProjectApi) {
    files.set('Musteri.Portal/Controllers/MusteriServisApiController.cs', apiControllerSource.replace('using Musteri.Servis.Services;', ''));
    files.set('Musteri.Portal/Services/MusteriServisLogik.cs', `namespace Musteri.Servis.Controllers;
using System.Threading.Tasks;
public class MusteriServisLogik {
  public Task<object> HesaplaOzetAsync(int id) => Task.FromResult<object>(id);
  public Task<object> HesaplaEkstreAsync(int id) => Task.FromResult<object>(id);
}`);
  } else {
    files.set('Musteri.Servis/Musteri.Servis.csproj', csproj);
    files.set('Musteri.Servis/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Musteri.Servis.Data;
using Musteri.Servis.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddDbContext<ServisDbContext>(o => o.UseSqlServer("Server=(localdb)\\\\mssqllocaldb;Database=MusteriServisDb;"));
builder.Services.AddScoped<MusteriKayitRepository>();
builder.Services.AddScoped<MusteriServisLogik>();
var app = builder.Build();
app.UseRouting();
app.MapControllers();
app.Run();`);
    files.set('Musteri.Servis/Data/ServisDbContext.cs', `namespace Musteri.Servis.Data;
using System.ComponentModel.DataAnnotations.Schema;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
[Table("tbl_MusteriKayitlari")]
public class MusteriKayit { public int Id { get; set; } public int MusteriId { get; set; } public decimal Tutar { get; set; } }
public class ServisDbContext : DbContext {
  public ServisDbContext(DbContextOptions<ServisDbContext> options) : base(options) {}
  public DbSet<MusteriKayit> MusteriKayitlari { get; set; } = null!;
}
public class MusteriKayitRepository {
  private readonly ServisDbContext _db;
  public MusteriKayitRepository(ServisDbContext db) { _db = db; }
  public async Task<MusteriKayit?> GetirAsync(int id) => await _db.MusteriKayitlari.FindAsync(id);
}`);
    files.set('Musteri.Servis/Services/MusteriServisLogik.cs', `namespace Musteri.Servis.Services;
using System.Threading.Tasks;
using Musteri.Servis.Data;
public class MusteriServisLogik {
  private readonly MusteriKayitRepository _repo;
  public MusteriServisLogik(MusteriKayitRepository repo) { _repo = repo; }
  public async Task<object?> HesaplaOzetAsync(int id) => await _repo.GetirAsync(id);
  public async Task<object?> HesaplaEkstreAsync(int id) => await _repo.GetirAsync(id);
}`);
    files.set('Musteri.Servis/Controllers/MusteriServisApiController.cs', apiControllerSource);
    if (servisLaunchUrl) {
      files.set('Musteri.Servis/Properties/launchSettings.json', JSON.stringify({
        profiles: { 'Musteri.Servis': { commandName: 'Project', applicationUrl: servisLaunchUrl } }
      }));
    }
  }

  if (secondApiProject) {
    files.set('Yedek.Servis/Yedek.Servis.csproj', csproj);
    files.set('Yedek.Servis/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
var app = builder.Build();
app.MapControllers();
app.Run();`);
    files.set('Yedek.Servis/Controllers/YedekServisApiController.cs', `namespace Yedek.Servis.Controllers;
using Microsoft.AspNetCore.Mvc;
[ApiController]
[Route("api/musteri-servis")]
public class YedekServisApiController : ControllerBase {
  [HttpGet("ozet/{id:int}")] public IActionResult GetOzet(int id) => Ok();
  [HttpGet("ekstre/{id:int}")] public IActionResult GetEkstre(int id) => Ok();
}`);
  }

  return files;
}

test('R21 Pozitif 1: launchSettings olmayan calisma alaninda AddHttpClient literal BaseAddress + tekil API rotasi 0.92 HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE uretir', () => {
  const sources = buildCov25Workspace();
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });

  for (const [id, selector, expectedApiSymbol, expectedSvcSymbol] of [
    ['G-011', '#link-rapor-ozet-101', 'MusteriServisApiController.GetOzet(int id)', 'MusteriServisLogik.HesaplaOzetAsync(int id)'],
    ['G-027', '#link-rapor-ekstre-101', 'MusteriServisApiController.GetEkstre(int id)', 'MusteriServisLogik.HesaplaEkstreAsync(int id)'],
    ['G-POST', '#link-rapor-kaydet', 'MusteriServisApiController.IslemKaydet()', 'MusteriServisLogik.HesaplaOzetAsync(int id)']
  ]) {
    const res = mapper({ id, page: '/raporlar', selector, interaction: 'click' });
    assert.ok(res.coreConfidence >= 0.92, `Expected coreConfidence >= 0.92 for ${id}, got ${res.coreConfidence}: ${JSON.stringify(res.links)}`);
    assert.ok(res.chainConfidence >= 0.92, `Expected chainConfidence >= 0.92 for ${id}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);

    const httpLink = res.links.find(l => l.kind === 'SERVICE');
    const apiLink = res.links.find(l => l.kind === 'API_ACTION');
    const svcLink = res.links.find(l => l.kind === 'SERVICE' && l.symbol === expectedSvcSymbol);
    const repoLink = res.links.find(l => l.kind === 'REPOSITORY');
    const tableLink = res.links.find(l => l.kind === 'TABLE');

    assert.equal(httpLink?.confidence, 0.92);
    const [clientSymbol, declarationLine] = {
      'G-011': ['MusteriApiClient.GetOzetAsync(int id)', 8],
      'G-027': ['MusteriApiClient.GetEkstreAsync(int id)', 11],
      'G-POST': ['MusteriApiClient.KaydetAsync(MusteriIslemIstek istek)', 14]
    }[id];
    assert.equal(httpLink?.symbol, clientSymbol);
    assert.equal(httpLink?.line, declarationLine);
    assert.ok(!res.links.some(l => l.kind === 'HTTP_CLIENT'));
    assert.ok(httpLink?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'), JSON.stringify(httpLink));
    assert.ok(!httpLink?.reasons.includes('HTTPCLIENT_ORIGIN_UNVERIFIED'), JSON.stringify(httpLink));

    assert.equal(apiLink?.confidence, 0.92);
    assert.equal(apiLink?.symbol, expectedApiSymbol);
    assert.ok(apiLink?.reasons.includes('HTTPCLIENT_API_ROUTE_UNIQUE'), JSON.stringify(apiLink));
    assert.ok(apiLink?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'), JSON.stringify(apiLink));
    assert.ok(!apiLink?.reasons.includes('HTTPCLIENT_ORIGIN_UNVERIFIED'), JSON.stringify(apiLink));

    assert.equal(svcLink?.confidence, 0.92);
    assert.equal(svcLink?.symbol, expectedSvcSymbol);
    assert.ok(!svcLink?.reasons.includes('HTTPCLIENT_ORIGIN_UNVERIFIED'), JSON.stringify(svcLink));
    assert.equal(repoLink?.confidence, 0.92);
    assert.equal(tableLink?.confidence, 0.92);
    assert.equal(tableLink?.symbol, 'tbl_MusteriKayitlari');
  }
});

test('R21 Pozitif 2: ConfigureHttpClient zinciri, appsettings config BaseAddress, uyumlu path tabani ve port eslesmesi (HTTPCLIENT_ORIGIN_PORT_MATCH)', () => {
  for (const registration of [
    `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("http://localhost:5300"));`,
    `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>().ConfigureHttpClient(c => { var url = builder.Configuration["MusteriApi:BaseUrl"] ?? "http://localhost:5200"; c.BaseAddress = new System.Uri(url); });`
  ]) {
    const sources = buildCov25Workspace({
      portalRegistration: registration,
      portalAppsettings: '{ "MusteriApi": { "BaseUrl": "https://api-int.banka.local" } }',
      servisLaunchUrl: 'http://localhost:5200'
    });
    const res = createConfidenceMapper(sources, { semantic: true, efModel: null })({
      id: 'pos-cfg', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
    });
    assert.ok(res.chainConfidence >= 0.92, `Failed for ${registration}: ${JSON.stringify(res.links)}`);
    const httpLink = res.links.find(l => l.kind === 'SERVICE');
    const apiLink = res.links.find(l => l.kind === 'API_ACTION');
    assert.ok(httpLink?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'));
    assert.ok(apiLink?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'));
  }

  // BaseAddress path tabani (/api/) + goreceli cagri yolu ("musteri-servis/ozet/{id}") ve port eslesmesi (HTTPCLIENT_ORIGIN_PORT_MATCH)
  const basePathSources = buildCov25Workspace({
    portalRegistration: `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(c => c.BaseAddress = new System.Uri("http://localhost:5200/api/"));`,
    servisLaunchUrl: 'http://localhost:5200',
    apiClientCode: `namespace Musteri.Portal.Services;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
public class MusteriApiClient : IMusteriApiClient {
  private readonly HttpClient _httpClient;
  public MusteriApiClient(HttpClient httpClient) { _httpClient = httpClient; }
  public Task<MusteriOzetResponse?> GetOzetAsync(int id) => _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"musteri-servis/ozet/{id}");
  public Task<MusteriOzetResponse?> GetEkstreAsync(int id) => _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"musteri-servis/ekstre/{id}");
  public Task<bool> KaydetAsync(MusteriIslemIstek istek) => Task.FromResult(true);
}`
  });
  const portMatchRes = createConfidenceMapper(basePathSources, { semantic: true, efModel: null })({
    id: 'pos-port-match', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
  });
  assert.ok(portMatchRes.chainConfidence >= 0.92, JSON.stringify(portMatchRes.links));
  const pmHttp = portMatchRes.links.find(l => l.kind === 'SERVICE');
  const pmApi = portMatchRes.links.find(l => l.kind === 'API_ACTION');
  assert.ok(pmHttp?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'), JSON.stringify(pmHttp));
  assert.ok(pmHttp?.reasons.includes('HTTPCLIENT_ORIGIN_PORT_MATCH'), JSON.stringify(pmHttp));
  assert.ok(pmApi?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'), JSON.stringify(pmApi));
  assert.ok(pmApi?.reasons.includes('HTTPCLIENT_ORIGIN_PORT_MATCH'), JSON.stringify(pmApi));
});

test('R21 Negatif 1: ayni metod+yol iki API projesinde ise fail-closed (<0.90) kalir', () => {
  const sources = buildCov25Workspace({ secondApiProject: true });
  const res = createConfidenceMapper(sources, { semantic: true, efModel: null })({
    id: 'neg-1-duplicate-api', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
  });
  assert.ok(res.chainConfidence < 0.90, JSON.stringify(res.links));
  assert.ok(!res.links.some(l => l.kind === 'API_ACTION' && l.confidence >= 0.90));
});

test('R21 Negatif 2, 6, 7: bilinmeyen yol birlestirme, degisken HttpMethod (SendAsync) ve kisit tip uyumsuzlugu ({id:int} <- string) fail-closed (<0.90) kalir', () => {
  const sources = buildCov25Workspace({
    apiClientCode: `namespace Musteri.Portal.Services;
using System;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
public class MusteriApiClient : IMusteriApiClient {
  private readonly HttpClient _httpClient;
  public MusteriApiClient(HttpClient httpClient) { _httpClient = httpClient; }
  public Task<MusteriOzetResponse?> GetOzetAsync(int id) {
    var ek = Environment.GetEnvironmentVariable("OZET_SEGMENT");
    return _httpClient.GetFromJsonAsync<MusteriOzetResponse>("/api/musteri-servis/" + ek + "/" + id);
  }
  public async Task<MusteriOzetResponse?> GetEkstreAsync(int id) {
    HttpMethod method = HttpMethod.Get;
    await _httpClient.SendAsync(new HttpRequestMessage(method, $"/api/musteri-servis/ekstre/{id}"));
    return null;
  }
  public Task<MusteriOzetResponse?> GetByKodAsync(string kod) => _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ozet/{kod}");
  public async Task<bool> KaydetAsync(MusteriIslemIstek istek) {
    await GetByKodAsync("ABC");
    return false;
  }
}`
  });
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });

  // Negatif 2: bilinmeyen parcalarla birlestirilmis yol
  const concatRes = mapper({ id: 'neg-2-unknown-concat', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click' });
  assert.ok(concatRes.chainConfidence < 0.90, JSON.stringify(concatRes.links));
  assert.ok(concatRes.links.some(l => l.kind === 'SERVICE' && l.reasons.includes('HTTPCLIENT_DESTINATION_UNRESOLVED')));

  // Negatif 6: HttpMethod degiskenden (SendAsync(new HttpRequestMessage(method, ...)))
  const varMethodRes = mapper({ id: 'neg-6-var-method', page: '/raporlar', selector: '#link-rapor-ekstre-101', interaction: 'click' });
  assert.ok(varMethodRes.chainConfidence < 0.90, JSON.stringify(varMethodRes.links));
  assert.ok(varMethodRes.links.some(l => l.kind === 'SERVICE' && l.reasons.includes('HTTPCLIENT_DESTINATION_UNRESOLVED')));

  // Negatif 7: rota kisiti tip uyumsuz ({id:int} <- string)
  const constraintRes = mapper({ id: 'neg-7-constraint-mismatch', page: '/raporlar', selector: '#link-rapor-kaydet', interaction: 'click' });
  assert.ok(constraintRes.chainConfidence < 0.90, JSON.stringify(constraintRes.links));
  assert.ok(constraintRes.links.some(l => l.kind === 'SERVICE' && l.reasons.includes('HTTPCLIENT_DYNAMIC_PATH_UNVERIFIED')));
});

test('R21 Negatif 3: BaseAddress iki dalda kosullu atanmissa fail-closed (<0.90) kalir', () => {
  const sources = buildCov25Workspace({
    portalRegistration: `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(c => { if (args.Length > 0) c.BaseAddress = new System.Uri("http://localhost:5200"); else c.BaseAddress = new System.Uri("http://localhost:5300"); });`
  });
  const res = createConfidenceMapper(sources, { semantic: true, efModel: null })({
    id: 'neg-3-cond-base', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
  });
  assert.ok(res.chainConfidence < 0.90, JSON.stringify(res.links));
  assert.ok(res.links.some(l => l.kind === 'SERVICE' && l.reasons.includes('HTTPCLIENT_BASEADDRESS_AMBIGUOUS')));
});

test('R21 Negatif 4: BaseAddress path tabani (/gateway/) eslesmeyi degistiriyorsa fail-closed (<0.90) kalir', () => {
  const sources = buildCov25Workspace({
    portalRegistration: `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(c => c.BaseAddress = new System.Uri("https://api-int.banka.local/gateway/"));`,
    apiClientCode: `namespace Musteri.Portal.Services;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
public class MusteriApiClient : IMusteriApiClient {
  private readonly HttpClient _httpClient;
  public MusteriApiClient(HttpClient httpClient) { _httpClient = httpClient; }
  public Task<MusteriOzetResponse?> GetOzetAsync(int id) => _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ozet/{id}");
  public Task<MusteriOzetResponse?> GetEkstreAsync(int id) => _httpClient.GetFromJsonAsync<MusteriOzetResponse>($"api/musteri-servis/ekstre/{id}");
  public Task<bool> KaydetAsync(MusteriIslemIstek istek) => Task.FromResult(false);
}`
  });
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  for (const sel of ['#link-rapor-ozet-101', '#link-rapor-ekstre-101']) {
    const res = mapper({ id: 'neg-4-' + sel, page: '/raporlar', selector: sel, interaction: 'click' });
    assert.ok(res.chainConfidence < 0.90, `Expected < 0.90 for ${sel}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.ok(!res.links.some(l => l.kind === 'API_ACTION' && l.confidence >= 0.90));
  }
});

test('R21 Negatif 5: BaseAddress host bilinen ucuncu taraf alan adi ise EXTERNAL_ENDPOINT kalir (<0.90)', () => {
  for (const hostUrl of [
    'https://storage.googleapis.com',
    'https://s3.amazonaws.com',
    'https://management.azure.com',
    'https://graph.microsoft.com',
    'https://api.github.com'
  ]) {
    assert.equal(isKnownThirdPartyHost(hostUrl), true, hostUrl);
  }
  assert.equal(isKnownThirdPartyHost('https://api-int.banka.local'), false);

  const sources = buildCov25Workspace({
    portalRegistration: `builder.Services.AddHttpClient<IMusteriApiClient, MusteriApiClient>(c => c.BaseAddress = new System.Uri("https://storage.googleapis.com"));`
  });
  const res = createConfidenceMapper(sources, { semantic: true, efModel: null })({
    id: 'neg-5-third-party', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
  });
  assert.ok(res.chainConfidence < 0.90, `Expected < 0.90, got ${res.chainConfidence}`);
  const httpLink = res.links.find(l => l.kind === 'SERVICE');
  assert.ok(httpLink?.reasons.includes('EXTERNAL_ENDPOINT'), JSON.stringify(httpLink));
  assert.ok(!httpLink?.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'));
  assert.ok(!res.links.some(l => l.kind === 'API_ACTION' && l.file));
});

test('R21 Negatif 8 & 9: CreateClient(name) adi degiskenden geliyorsa veya eslesen API ayni projedeyse fail-closed (<0.90) kalir', () => {
  const varClientSources = buildCov25Workspace({
    portalRegistration: `builder.Services.AddHttpClient("MusteriApi", c => c.BaseAddress = new System.Uri("http://localhost:5200"));
builder.Services.AddScoped<IMusteriApiClient, MusteriApiClient>();`,
    apiClientCode: `namespace Musteri.Portal.Services;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
public class MusteriApiClient : IMusteriApiClient {
  private readonly IHttpClientFactory _factory;
  public MusteriApiClient(IHttpClientFactory factory) { _factory = factory; }
  public async Task<MusteriOzetResponse?> GetOzetAsync(int id) {
    string clientName = "MusteriApi";
    var client = _factory.CreateClient(clientName);
    return await client.GetFromJsonAsync<MusteriOzetResponse>($"/api/musteri-servis/ozet/{id}");
  }
  public Task<MusteriOzetResponse?> GetEkstreAsync(int id) => Task.FromResult<MusteriOzetResponse?>(null);
  public Task<bool> KaydetAsync(MusteriIslemIstek istek) => Task.FromResult(false);
}`
  });
  const varClientRes = createConfidenceMapper(varClientSources, { semantic: true, efModel: null })({
    id: 'neg-8-var-createclient', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
  });
  assert.ok(varClientRes.chainConfidence < 0.90, JSON.stringify(varClientRes.links));
  assert.ok(varClientRes.links.some(l => l.kind === 'SERVICE' && l.reasons.includes('HTTPCLIENT_NAME_UNRESOLVED')));

  // Eslesen API projesi cagiran projeyle ayni proje ise R21 uygulanmaz
  const sameProjSources = buildCov25Workspace({ sameProjectApi: true });
  const sameProjRes = createConfidenceMapper(sameProjSources, { semantic: true, efModel: null })({
    id: 'neg-9-same-project', page: '/raporlar', selector: '#link-rapor-ozet-101', interaction: 'click'
  });
  assert.ok(sameProjRes.chainConfidence < 0.90, JSON.stringify(sameProjRes.links));
  assert.ok(!sameProjRes.links.some(l => l.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE')));
});
