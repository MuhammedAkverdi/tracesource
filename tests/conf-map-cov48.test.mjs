import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { exportSummary } from '../packages/cli/src/trace-map-report.js';

const webCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Refit" Version="7.1.2" />
    <PackageReference Include="Refit.HttpClientFactory" Version="7.1.2" />
    <ProjectReference Include="../Api/Api.csproj" />
  </ItemGroup>
</Project>`;

const apiCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.8" />
    <PackageReference Include="Dapper" Version="2.1.35" />
    <PackageReference Include="Microsoft.Data.SqlClient" Version="5.2.2" />
    <PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0" />
  </ItemGroup>
</Project>`;

function corporateWorkspaceFixture() {
  return new Map([
    ['Web/Web.csproj', webCsproj],
    ['Api/Api.csproj', apiCsproj],
    ['Web/Program.cs', `using Refit;
using Kurumsal.Web.Clients;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<ILimitRefitClient>();
builder.Services.AddRefitClient<ITalepRefitClient>();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Web/Clients/ILimitRefitClient.cs', `using Refit;
using System.Threading.Tasks;
namespace Kurumsal.Web.Clients;
public interface ILimitRefitClient {
  [Get("/api/limitler/{id}")]
  Task<object> GetirLimitAsync(int id);
}
public interface ITalepRefitClient {
  [Get("/api/talepler/eksik-rota/{id}")]
  Task<object> GetirTalepAsync(int id);
}`],
    ['Web/Controllers/MusteriLimitController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using Kurumsal.Web.Clients;
namespace Kurumsal.Web.Controllers;
[Route("musteri-limit")]
public class MusteriLimitController : Controller {
  private readonly ILimitRefitClient _limitClient;
  private readonly ITalepRefitClient _talepClient;
  public MusteriLimitController(ILimitRefitClient limitClient, ITalepRefitClient talepClient) {
    _limitClient = limitClient;
    _talepClient = talepClient;
  }
  [HttpGet("")]
  public IActionResult Index() => View();
  [HttpGet("sorgula/{id:int}")]
  public async Task<IActionResult> Sorgula(int id) {
    var sonuc = await _limitClient.GetirLimitAsync(id);
    return Ok(sonuc);
  }
  [HttpGet("talep/{id:int}")]
  public async Task<IActionResult> TalepSorgula(int id) {
    var sonuc = await _talepClient.GetirTalepAsync(id);
    return Ok(sonuc);
  }
  [HttpPost("durum-kontrol")]
  public IActionResult DurumKontrol() => Json(new { ok = true });
}`],
    ['Web/Views/MusteriLimit/Index.cshtml', `<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>
<a id="btn-limit-sorgula" href="/musteri-limit/sorgula/42">Limit Sorgula</a>
<a id="btn-talep-sorgula" href="/musteri-limit/talep/42">Talep Sorgula</a>
<button id="btn-panel-ac" type="button">Panel</button>
<button id="btn-json-kontrol" type="button" onclick="fetch('/musteri-limit/durum-kontrol',{method:'POST'})">Kontrol</button>
<div id="detay-panel" class="kapali"></div>
<script>
$('#btn-panel-ac').on('click', function () {
  $('#detay-panel').toggleClass('acik');
});
</script>`],
    ['Api/Program.cs', `using Kurumsal.Api.Data;
using Kurumsal.Api.Repositories;
using Kurumsal.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddDbContext<KrediDbContext>();
builder.Services.AddScoped<ILimitYonetimServisi, LimitYonetimServisi>();
builder.Services.AddScoped<ILimitRepository, LimitRepository>();
builder.Services.AddScoped<ITalepBatchServisi, TalepBatchServisi>();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Api/Routing/RotaSabitleri.cs', `namespace Kurumsal.Api.Routing;
public static class Segment {
  public const string Limit = "limitler-v2";
}
public static class RotaAdlari {
  public const string Limitler = "api/" + Segment.Limit;
}`],
    ['Api/Controllers/LimitlerController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using Kurumsal.Api.Routing;
using Kurumsal.Api.Services;
namespace Kurumsal.Api.Controllers;
[ApiController]
[Route(RotaAdlari.Limitler)]
public class LimitlerController : ControllerBase {
  private readonly ILimitYonetimServisi _servis;
  public LimitlerController(ILimitYonetimServisi servis) {
    _servis = servis;
  }
  [HttpGet("{id:int}")]
  public Task<int> Getir(int id) => _servis.DurumGuncelleAsync("KREDI_LIMIT", id, 1);
}`],
    ['Api/Controllers/TaleplerController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using Kurumsal.Api.Services;
namespace Kurumsal.Api.Controllers;
[ApiController]
[Route("api/talepler")]
public class TaleplerController : ControllerBase {
  private readonly ILimitYonetimServisi _servis;
  private readonly ITalepBatchServisi _batchServisi;
  public TaleplerController(ILimitYonetimServisi servis, ITalepBatchServisi batchServisi) {
    _servis = servis;
    _batchServisi = batchServisi;
  }
  [HttpPost("durum-guncelle/{id:int}")]
  public async Task<IActionResult> DurumGuncelle(int id, string tablo, int durum) {
    await _servis.DurumGuncelleAsync(tablo, id, durum);
    return Ok();
  }
  [HttpPost("komut-calistir")]
  public async Task<IActionResult> KomutCalistir(string sql) {
    await _batchServisi.KomutCalistirAsync(sql);
    return Ok();
  }
}`],
    ['Api/Data/KrediDbContext.cs', `using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace Kurumsal.Api.Data;
[Table("KREDI_TALEPLERI", Schema = "kredi")]
public class KrediTalepEntity {
  public int Id { get; set; }
  public int Durum { get; set; }
}
public class KrediDbContext : DbContext {
  public KrediDbContext(DbContextOptions<KrediDbContext> options) : base(options) { }
  public DbSet<KrediTalepEntity> KrediTalepleri { get; set; }
}`],
    ['Api/Repositories/LimitRepository.cs', `using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Kurumsal.Api.Data;
namespace Kurumsal.Api.Repositories;
public interface ILimitRepository {
  Task<int> DurumGuncelleAsync(string tablo, int id, int durum);
}
public class LimitRepository : ILimitRepository {
  private readonly KrediDbContext _db;
  public LimitRepository(KrediDbContext db) {
    _db = db;
  }
  public async Task<int> DurumGuncelleAsync(string tablo, int id, int durum) {
    return await _db.Database.ExecuteSqlInterpolatedAsync($"UPDATE {tablo} SET Durum = {durum} WHERE Id = {id}");
  }
}`],
    ['Api/Services/LimitYonetimServisi.cs', `using System.Threading.Tasks;
using Microsoft.Data.SqlClient;
using Kurumsal.Api.Repositories;
namespace Kurumsal.Api.Services;
public interface ILimitYonetimServisi {
  Task<int> DurumGuncelleAsync(string tablo, int id, int durum);
}
public class LimitYonetimServisi : ILimitYonetimServisi {
  private readonly ILimitRepository _repo;
  public LimitYonetimServisi(ILimitRepository repo) {
    _repo = repo;
  }
  public Task<int> DurumGuncelleAsync(string tablo, int id, int durum) =>
    _repo.DurumGuncelleAsync(tablo, id, durum);
}
public interface ITalepBatchServisi {
  Task<int> KomutCalistirAsync(string sql);
}
public class TalepBatchServisi : ITalepBatchServisi {
  private readonly SqlConnection conn = new SqlConnection("");
  public async Task<int> KomutCalistirAsync(string sql) {
    using var cmd = new SqlCommand(sql, conn);
    return await cmd.ExecuteNonQueryAsync();
  }
}`]
  ]);
}

test('N1 (R41a): Web Refit /api/limitler/{id} with non-matching Api [Route(RotaAdlari.Limitler)] caps EXTERNAL_SERVICE to 0.65 with API_IN_WORKSPACE_ROUTE_UNRESOLVED', () => {
  const sources = corporateWorkspaceFixture();
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  const result = mapper({ id: 'n1-limitler', page: '/musteri-limit', selector: '#btn-limit-sorgula', interaction: 'click' });

  const ext = result.links.find(l => l.kind === 'EXTERNAL_SERVICE');
  assert.ok(ext, JSON.stringify(result.links));
  assert.equal(ext.confidence, 0.65);
  assert.ok(ext.reasons.includes('EXTERNAL_SERVICE_SOURCE_UNAVAILABLE'));
  assert.ok(ext.reasons.includes('API_ROUTE_ZERO_CANDIDATES'));
  assert.ok(ext.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(result.chainConfidence < 0.90, `Expected chainConfidence < 0.90, got ${result.chainConfidence}`);
  assert.equal(result.reviewRequired, true);

  const prefixMatch = mapper({ id: 'n1-talepler', page: '/musteri-limit', selector: '#btn-talep-sorgula', interaction: 'click' });
  const extPrefix = prefixMatch.links.find(l => l.kind === 'EXTERNAL_SERVICE');
  assert.ok(extPrefix, JSON.stringify(prefixMatch.links));
  assert.equal(extPrefix.confidence, 0.65);
  assert.ok(extPrefix.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(prefixMatch.chainConfidence < 0.90);
});

test('int6 R41a: configured external origin cannot hide an overlapping unresolved workspace API', () => {
  const sources = corporateWorkspaceFixture();
  sources.set('Web/Program.cs', sources.get('Web/Program.cs').replace(
    'AddRefitClient<ILimitRefitClient>();',
    'AddRefitClient<ILimitRefitClient>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("https://limits.invalid"));'
  ));
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null })({ id: 'origin-overlap', page: '/musteri-limit', selector: '#btn-limit-sorgula', interaction: 'click' });
  const boundary = result.links.find(link => link.kind === 'EXTERNAL_SERVICE');
  assert.ok(boundary, JSON.stringify(result.links));
  assert.equal(boundary.confidence, .65);
  assert.ok(boundary.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(result.chainConfidence < .90);
});

test('int6 R41a: disjoint external route stays external even with an unresolved source API attribute', () => {
  const sources = corporateWorkspaceFixture();
  sources.set('Web/Program.cs', sources.get('Web/Program.cs').replace(
    'AddRefitClient<ILimitRefitClient>();',
    'AddRefitClient<ILimitRefitClient>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("https://rates.invalid"));'
  ));
  sources.set('Web/Clients/ILimitRefitClient.cs', sources.get('Web/Clients/ILimitRefitClient.cs').replace('/api/limitler/{id}', '/rates/spot/{id}'));
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null })({ id: 'origin-disjoint', page: '/musteri-limit', selector: '#btn-limit-sorgula', interaction: 'click' });
  const boundary = result.links.find(link => link.kind === 'EXTERNAL_SERVICE');
  assert.ok(boundary, JSON.stringify(result.links));
  assert.equal(boundary.confidence, .92);
  assert.ok(!boundary.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(result.chainConfidence >= .90, JSON.stringify(result.links));
});

test('int6 R41a: controller name alone cannot override a known incompatible external route prefix', () => {
  const sources = corporateWorkspaceFixture();
  sources.set('Api/Controllers/LimitlerController.cs', sources.get('Api/Controllers/LimitlerController.cs').replace(
    '[Route(RotaAdlari.Limitler)]', '[Route("api/limitler-v2")]'
  ));
  sources.set('Web/Program.cs', sources.get('Web/Program.cs').replace(
    'AddRefitClient<ILimitRefitClient>();',
    'AddRefitClient<ILimitRefitClient>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("https://outside.invalid"));'
  ));
  sources.set('Web/Clients/ILimitRefitClient.cs', sources.get('Web/Clients/ILimitRefitClient.cs').replace('/api/limitler/{id}', '/limitler/{id}'));
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null })({ id: 'origin-controller-name', page: '/musteri-limit', selector: '#btn-limit-sorgula', interaction: 'click' });
  const boundary = result.links.find(link => link.kind === 'EXTERNAL_SERVICE');
  assert.ok(boundary, JSON.stringify(result.links));
  assert.equal(boundary.confidence, .92);
  assert.ok(!boundary.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(result.chainConfidence >= .90, JSON.stringify(result.links));
});

test('int6 R41a: relative controller-name overlap stays unresolved without an external origin', () => {
  const sources = corporateWorkspaceFixture();
  sources.set('Api/Controllers/LimitlerController.cs', sources.get('Api/Controllers/LimitlerController.cs').replace(
    '[Route(RotaAdlari.Limitler)]', '[Route("api/limitler-v2")]'
  ));
  sources.set('Web/Clients/ILimitRefitClient.cs', sources.get('Web/Clients/ILimitRefitClient.cs').replace('/api/limitler/{id}', '/limitler/{id}'));
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null })({ id: 'relative-controller-name', page: '/musteri-limit', selector: '#btn-limit-sorgula', interaction: 'click' });
  const boundary = result.links.find(link => link.kind === 'EXTERNAL_SERVICE');
  assert.ok(boundary, JSON.stringify(result.links));
  assert.equal(boundary.confidence, .65);
  assert.ok(boundary.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(result.chainConfidence < .90);
});

test('R41b coverage: Set<T>() on base DbContext, FromSqlRaw, SaveChangesAsync, Dapper ExecuteAsync and IDbConnection call without table ring append TABLE 0.65 DATA_EFFECT_UNRESOLVED', () => {
  for (const [label, body, expectedToken] of [
    ['Set<T>() on base DbContext', 'return await _rawDb.Set<KrediTalepEntity>().ToListAsync();', 'Set<KrediTalepEntity>()'],
    ['FromSqlInterpolated on base DbContext', 'return await _rawDb.Set<KrediTalepEntity>().FromSqlInterpolated($"SELECT * FROM {tablo}").ToListAsync();', 'FromSqlInterpolated'],
    ['SaveChangesAsync alone', 'return await _db.SaveChangesAsync();', 'SaveChangesAsync'],
    ['Dapper ExecuteAsync via global using', 'return await _conn.ExecuteAsync($"UPDATE {tablo} SET Durum = 1");', 'ExecuteAsync'],
    ['IDbConnection Open and CreateCommand', '_conn.Open(); using var cmd = _conn.CreateCommand(); return 1;', 'Open()']
  ]) {
    const sources = corporateWorkspaceFixture();
    sources.set('Api/GlobalUsings.cs', 'global using Dapper;\nglobal using System.Data;');
    sources.set('Api/Repositories/LimitRepository.cs', `using System.Threading.Tasks;
using System.Linq;
using Microsoft.EntityFrameworkCore;
using Kurumsal.Api.Data;
namespace Kurumsal.Api.Repositories;
public interface ILimitRepository {
  Task<object> DurumGuncelleAsync(string tablo, int id, int durum);
}
public class LimitRepository : ILimitRepository {
  private readonly KrediDbContext _db;
  private readonly DbContext _rawDb;
  private readonly System.Data.IDbConnection _conn;
  public LimitRepository(KrediDbContext db, DbContext rawDb, System.Data.IDbConnection conn) {
    _db = db;
    _rawDb = rawDb;
    _conn = conn;
  }
  public async Task<object> DurumGuncelleAsync(string tablo, int id, int durum) {
    ${body}
  }
}`);
    sources.set('Api/Services/LimitYonetimServisi.cs', sources.get('Api/Services/LimitYonetimServisi.cs').replaceAll('Task<int> DurumGuncelleAsync', 'Task<object> DurumGuncelleAsync'));
    const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
    const result = mapper({
      id: 'r41b-' + label.replace(/\W+/g, '-'),
      page: '/api/talepler/durum-guncelle/7',
      selector: 'POST /api/talepler/durum-guncelle/{id:int}',
      interaction: 'request'
    });
    const last = result.links.at(-1);
    assert.equal(last.kind, 'TABLE', `${label}: ${JSON.stringify(result.links)}`);
    assert.equal(last.confidence, 0.65, label);
    assert.ok(last.reasons.includes('DATA_EFFECT_UNRESOLVED'), `${label}: ${JSON.stringify(last)}`);
    const expectedLine = sources.get('Api/Repositories/LimitRepository.cs').split('\n').findIndex(line => line.includes(expectedToken)) + 1;
    assert.equal(last.line, expectedLine, label);
    assert.ok(result.chainConfidence < 0.90, label);
  }
});

test('N2 (R41b): API action -> service -> repository with _db.Database.ExecuteSqlInterpolatedAsync(dynamic table) appends TABLE 0.65 DATA_EFFECT_UNRESOLVED at call line', () => {
  const sources = corporateWorkspaceFixture();
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  const result = mapper({
    id: 'n2-exec-sql-interp',
    page: '/api/talepler/durum-guncelle/7',
    selector: 'POST /api/talepler/durum-guncelle/{id:int}',
    interaction: 'request'
  });

  assert.ok(result.links.some(l => l.kind === 'API_ACTION'), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'SERVICE'), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'REPOSITORY'), JSON.stringify(result.links));

  const last = result.links.at(-1);
  assert.ok(last, JSON.stringify(result.links));
  assert.equal(last.kind, 'TABLE');
  assert.equal(last.confidence, 0.65);
  assert.ok(last.reasons.includes('DATA_EFFECT_UNRESOLVED'), JSON.stringify(last));
  assert.equal(last.file, 'Api/Repositories/LimitRepository.cs');
  const expectedLine = sources.get('Api/Repositories/LimitRepository.cs').split('\n').findIndex(line => line.includes('ExecuteSqlInterpolatedAsync')) + 1;
  assert.equal(last.line, expectedLine);
  assert.ok(result.chainConfidence < 0.90, `Expected chainConfidence < 0.90, got ${result.chainConfidence}`);
  assert.equal(result.dataApplicable, true);
  assert.equal(result.dataConfidence, 0.65);
});

test('N3 (R41b): service with using var cmd = new SqlCommand(sql, conn); await cmd.ExecuteNonQueryAsync(); (sql parameter) stays < 0.90', () => {
  const sources = corporateWorkspaceFixture();
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  const result = mapper({
    id: 'n3-sql-command-param',
    page: '/api/talepler/komut-calistir',
    selector: 'POST /api/talepler/komut-calistir',
    interaction: 'request'
  });

  assert.ok(result.links.some(l => l.kind === 'API_ACTION'), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'SERVICE'), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'TABLE' && l.confidence < 0.90), JSON.stringify(result.links));
  assert.ok(result.chainConfidence < 0.90, `Expected chainConfidence < 0.90, got ${result.chainConfidence}`);

  // Also verify when SqlCommand is not matched by file-local ADO syntax (e.g. CommandTimeout set on cmd), R41b appends TABLE 0.65 DATA_EFFECT_UNRESOLVED
  const customSources = corporateWorkspaceFixture();
  customSources.set(
    'Api/Services/LimitYonetimServisi.cs',
    customSources.get('Api/Services/LimitYonetimServisi.cs').replace(
      'using var cmd = new SqlCommand(sql, conn);\n    return await cmd.ExecuteNonQueryAsync();',
      'using var cmd = new SqlCommand(sql, conn);\n    cmd.CommandTimeout = 30;\n    return await cmd.ExecuteNonQueryAsync();'
    )
  );
  const customMapper = createConfidenceMapper(customSources, { semantic: true, efModel: null });
  const fallbackResult = customMapper({
    id: 'n3-sql-command-fallback',
    page: '/api/talepler/komut-calistir',
    selector: 'POST /api/talepler/komut-calistir',
    interaction: 'request'
  });
  const last = fallbackResult.links.at(-1);
  assert.equal(last.kind, 'TABLE');
  assert.equal(last.confidence, 0.65);
  assert.ok(last.reasons.includes('DATA_EFFECT_UNRESOLVED'));
  const expectedLine = customSources.get('Api/Services/LimitYonetimServisi.cs').split('\n').findIndex(line => line.includes('ExecuteNonQueryAsync')) + 1;
  assert.equal(last.line, expectedLine);
  assert.ok(fallbackResult.chainConfidence < 0.90);
});

test('P1 (invariant): repo without any API project calling external Refit (https://kur.example.invalid/api/v1/kurlar) keeps EXTERNAL_SERVICE 0.92', () => {
  const sources = new Map([
    ['Web/Web.csproj', webCsproj.replace('<ProjectReference Include="../Api/Api.csproj" />', '')],
    ['Web/Program.cs', `using Refit;
using Kurumsal.Web.Clients;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<IDisKurClient>();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Web/Clients/IDisKurClient.cs', `using Refit;
using System.Threading.Tasks;
namespace Kurumsal.Web.Clients;
public interface IDisKurClient {
  [Get("https://kur.example.invalid/api/v1/kurlar")]
  Task<object> GetirGuncelKurlarAsync();
}`],
    ['Web/Controllers/KurController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using Kurumsal.Web.Clients;
namespace Kurumsal.Web.Controllers;
[Route("kurlar")]
public class KurController : Controller {
  private readonly IDisKurClient _kurClient;
  public KurController(IDisKurClient kurClient) {
    _kurClient = kurClient;
  }
  [HttpGet("")]
  public IActionResult Index() => View();
  [HttpGet("liste")]
  public async Task<IActionResult> Liste() {
    var kurlar = await _kurClient.GetirGuncelKurlarAsync();
    return Ok(kurlar);
  }
}`],
    ['Web/Views/Kur/Index.cshtml', '<a id="btn-kur-liste" href="/kurlar/liste">Güncel Kurlar</a>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  const result = mapper({ id: 'p1-external-refit', page: '/kurlar', selector: '#btn-kur-liste', interaction: 'click' });

  const ext = result.links.find(l => l.kind === 'EXTERNAL_SERVICE');
  assert.ok(ext, JSON.stringify(result.links));
  assert.equal(ext.confidence, 0.92);
  assert.ok(ext.reasons.includes('EXTERNAL_SERVICE_SOURCE_UNAVAILABLE'));
  assert.ok(ext.reasons.includes('API_ROUTE_ZERO_CANDIDATES'));
  assert.ok(!ext.reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED'));
  assert.ok(result.chainConfidence >= 0.90, `Expected chainConfidence >= 0.90, got ${result.chainConfidence}`);
});

test('P2 (invariant): jQuery toggleClass LOCAL_UI_EFFECT 0.92 and WEB_ACTION => Json(new { ok = true }) without data access remain >= 0.90', () => {
  const sources = corporateWorkspaceFixture();
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });

  const uiResult = mapper({ id: 'p2-local-ui', page: '/musteri-limit', selector: '#btn-panel-ac', interaction: 'click' });
  const actionLink = uiResult.links.find(l => l.kind === 'ACTION');
  assert.ok(actionLink, JSON.stringify(uiResult.links));
  assert.equal(actionLink.confidence, 0.92);
  assert.ok(actionLink.reasons.includes('LOCAL_UI_EFFECT'));
  assert.ok(!uiResult.links.some(l => l.kind === 'TABLE'));
  assert.ok(uiResult.chainConfidence >= 0.90, `Expected chainConfidence >= 0.90, got ${uiResult.chainConfidence}`);

  const jsonResult = mapper({ id: 'p2-json-action', page: '/musteri-limit', selector: '#btn-json-kontrol', interaction: 'click' });
  const webAction = jsonResult.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, JSON.stringify(jsonResult.links));
  assert.ok(webAction.confidence >= 0.90);
  assert.ok(!jsonResult.links.some(l => l.kind === 'TABLE'));
  assert.equal(jsonResult.dataApplicable, false);
  assert.ok(jsonResult.chainConfidence >= 0.90, `Expected chainConfidence >= 0.90, got ${jsonResult.chainConfidence}`);
});

test('P3 (invariant): cov43 resolved API version route continues through service and repository to TABLE with >= 0.90', () => {
  const sources = new Map([
    ['Web/Web.csproj', webCsproj],
    ['Api/Api.csproj', apiCsproj],
    ['Web/Program.cs', `using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<ITeminatApiClient>();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Web/TeminatController.cs', `using Microsoft.AspNetCore.Mvc;
using Refit;
using System.Threading.Tasks;
public interface ITeminatApiClient {
  [Get("/api/v1/Teminatlar/{id}")]
  Task<object> GetirDetayAsync(int id);
}
[Route("teminat")]
public class TeminatController : Controller {
  private readonly ITeminatApiClient _api;
  public TeminatController(ITeminatApiClient api) { _api = api; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("detay")] public async Task<object> Detay() => await _api.GetirDetayAsync(7);
}`],
    ['Web/Views/Teminat/Index.cshtml', '<a id="btn-teminat-detay" href="/teminat/detay">Detay</a>'],
    ['Api/Program.cs', `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<ITeminatServisi, TeminatServisi>();
builder.Services.AddScoped<ITeminatRepository, TeminatRepository>();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Api/TeminatlarController.cs', `using Microsoft.AspNetCore.Mvc;
using Asp.Versioning;
using Dapper;
using System.Data;
using Microsoft.Data.SqlClient;
[ApiController]
[ApiVersion("1.0")]
[Route("api/v{version:apiVersion}/[controller]")]
public class TeminatlarController : ControllerBase {
  private readonly ITeminatServisi _servis;
  public TeminatlarController(ITeminatServisi servis) { _servis = servis; }
  [HttpGet("{id:int}")]
  public object Detay(int id) => _servis.Oku(id);
}
public interface ITeminatServisi { object Oku(int id); }
public class TeminatServisi : ITeminatServisi {
  private readonly ITeminatRepository _repo;
  public TeminatServisi(ITeminatRepository repo) { _repo = repo; }
  public object Oku(int id) => _repo.Oku(id);
}
public interface ITeminatRepository { object Oku(int id); }
public class TeminatRepository : ITeminatRepository {
  public object Oku(int id) {
    using IDbConnection conn = new SqlConnection("");
    return conn.Execute("kredi.sp_TeminatDetayGetir", new { Id = id }, commandType: CommandType.StoredProcedure);
  }
}`]
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null });
  const result = mapper({ id: 'p3-version-resolved', page: '/teminat', selector: '#btn-teminat-detay', interaction: 'click' });

  assert.ok(!result.links.some(l => l.kind === 'EXTERNAL_SERVICE'), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'API_ACTION' && l.confidence >= 0.92), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.confidence >= 0.92), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'REPOSITORY' && l.confidence >= 0.92), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.kind === 'TABLE' && l.symbol === 'kredi.sp_TeminatDetayGetir' && l.confidence >= 0.92), JSON.stringify(result.links));
  assert.ok(result.chainConfidence >= 0.90, `Expected chainConfidence >= 0.90, got ${result.chainConfidence}`);
});

test('R41c: CLI summary emits confirmed: null, wrongConfirmed: null, wrongEvaluation: NOT_EVALUATED and TRACE-MAP-OZET preserves public codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conf-map-cov48-cli-'));
  try {
    const repo = join(dir, 'repo'), out = join(dir, 'out'), casesFile = join(dir, 'cases.json');
    for (const [rel, text] of corporateWorkspaceFixture()) {
      const full = join(repo, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
    writeFileSync(casesFile, JSON.stringify([
      { id: 'c1', page: '/musteri-limit', selector: '#btn-limit-sorgula', interaction: 'click' },
      { id: 'c2', page: '/musteri-limit', selector: '#btn-panel-ac', interaction: 'click' }
    ]));

    const summary = traceConfMap({ repo, cases: casesFile, out });
    assert.equal(summary.confirmed, null);
    assert.equal(summary.wrongConfirmed, null);
    assert.equal(summary.wrongEvaluation, 'NOT_EVALUATED');

    const persisted = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
    assert.equal(persisted.confirmed, null);
    assert.equal(persisted.wrongConfirmed, null);
    assert.equal(persisted.wrongEvaluation, 'NOT_EVALUATED');

    const cliOut = join(dir, 'cli-out');
    const cliRun = spawnSync(process.execPath, ['scripts/conf-map.mjs', '--repo', repo, '--cases', casesFile, '--out', cliOut], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(cliRun.status, 0, cliRun.stderr);
    const stdoutJson = JSON.parse(cliRun.stdout.trim());
    assert.equal(stdoutJson.confirmed, null);
    assert.equal(stdoutJson.wrongConfirmed, null);
    assert.equal(stdoutJson.wrongEvaluation, 'NOT_EVALUATED');

    const ozet = exportSummary({
      total: 2,
      highConfidence: 1,
      pageUnknown: 0,
      elapsedMs: 12,
      engineSha: 'a'.repeat(40),
      reasons: ['API_IN_WORKSPACE_ROUTE_UNRESOLVED', 'DATA_EFFECT_UNRESOLVED'],
      kinds: ['EXTERNAL_SERVICE', 'TABLE'],
      warnings: []
    });
    assert.ok(ozet.includes('TAVAN_API_IN_WORKSPACE_ROUTE_UNRESOLVED=1'), ozet);
    assert.ok(ozet.includes('TAVAN_DATA_EFFECT_UNRESOLVED=1'), ozet);
    assert.ok(!ozet.includes('OTHER_REASON'), ozet);
    assert.ok(!ozet.includes('WRONG_CONFIRMED'), ozet);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
