import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const baseCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.8" />
    <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8" />
  </ItemGroup>
</Project>`;

function makeApp({
  registrations = `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
builder.Services.AddScoped<IPoliceRepository, PoliceRepository>();`,
  dbRegistration = `builder.Services.AddDbContext<AppDbContext>(options => options.UseSqlServer(builder.Configuration.GetConnectionString("DefaultConnection")));`,
  dbCtor = 'public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) {}',
  extraProgram = '',
  interfaceWhere = 'where T : class',
  repoWhere = 'where T : class',
  repoModifier = 'public',
  repoBases = 'IRepository<T>',
  entityBases = '',
  entityCtor = '',
  extraTypes = '',
  controllerDecl = 'public class PoliceController : Controller',
  controllerField = 'private readonly IRepository<Police> _repo;',
  controllerCtor = 'public PoliceController(IRepository<Police> repo) => _repo = repo;',
  detayAction = '[HttpGet("/police/{id}")] public async Task<IActionResult> Detay(int id) { var p = await _repo.GetByIdAsync(id); return Ok(p); }'
} = {}) {
  const prog = `using App;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${dbRegistration}
${registrations}
var app = builder.Build();
app.MapControllers();
app.Run();
${extraProgram}`;

  const cs = `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;

namespace App;

public interface IEntity { int Id { get; set; } }

[Table("tbl_police")]
public class Police${entityBases ? ' : ' + entityBases : ''} {
    ${entityCtor}
    public int Id { get; set; }
    public string PoliceNo { get; set; } = "";
}

[Table("tbl_musteri")]
public class Musteri : IEntity {
    public int Id { get; set; }
}

public class AppDbContext : DbContext {
    ${dbCtor}
    public DbSet<Police> Policeler { get; set; } = null!;
    public DbSet<Musteri> Musteriler { get; set; } = null!;
}

public interface IRepository<T> ${interfaceWhere} {
    Task<T?> GetByIdAsync(int id);
    Task AddAsync(T e);
    Task DeleteAsync(int id);
}

${repoModifier} class Repository<T> : ${repoBases} ${repoWhere} {
    protected readonly AppDbContext _db;
    public Repository(AppDbContext db) { _db = db; }
    public async Task<T?> GetByIdAsync(int id) => await _db.Set<T>().FindAsync(id);
    public async Task AddAsync(T e) { await _db.Set<T>().AddAsync(e); await _db.SaveChangesAsync(); }
    public async Task DeleteAsync(int id) {
        var e = await _db.Set<T>().FindAsync(id);
        if (e != null) { _db.Set<T>().Remove(e); await _db.SaveChangesAsync(); }
    }
}

public interface IPoliceRepository : IRepository<Police> {
    Task<Police?> GetByNoAsync(string no);
}

public class PoliceRepository : Repository<Police>, IPoliceRepository {
    public PoliceRepository(AppDbContext db) : base(db) {}
    public async Task<Police?> GetByNoAsync(string no) => await _db.Policeler.FirstOrDefaultAsync(p => p.PoliceNo == no);
}

${extraTypes}

${controllerDecl} {
    ${controllerField}
    ${controllerCtor}
    [HttpGet("/police")] public IActionResult Index() => View();
    ${detayAction}
    [HttpPost("/police/ekle")] public async Task<IActionResult> Ekle(Police p) { await _repo.AddAsync(p); return RedirectToAction(nameof(Index)); }
    [HttpPost("/police/sil/{id}")] public async Task<IActionResult> Sil(int id) { await _repo.DeleteAsync(id); return RedirectToAction(nameof(Index)); }
}`;

  const view = `<a id="detay" href="/police/1">Detay</a>
<form id="ekle" action="/police/ekle" method="post"><button type="submit">Ekle</button></form>
<form id="sil" action="/police/sil/1" method="post"><button type="submit">Sil</button></form>`;

  return new Map([
    ['App/App.csproj', baseCsproj],
    ['App/Program.cs', prog],
    ['App/Source.cs', cs],
    ['App/Views/Police/Index.cshtml', view]
  ]);
}

const cases = {
  detay: { id: 'detay', page: '/police', selector: '#detay', interaction: 'click' },
  ekle: { id: 'ekle', page: '/police', selector: '#ekle', interaction: 'submit' },
  sil: { id: 'sil', page: '/police', selector: '#sil', interaction: 'submit' }
};

function runMapper(sources) {
  return createConfidenceMapper(sources, {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  });
}

function assertProvenOpenGeneric(r, expectedTable = 'tbl_police', expectedOp = 'READ', expectedRepoPrefix = 'Repository<App.Police>.') {
  assert.ok(r.dataConfidence >= 0.9, JSON.stringify(r.links));
  assert.ok(r.chainConfidence >= 0.9, JSON.stringify(r.links));
  const repo = r.links.find(l => l.kind === 'REPOSITORY');
  assert.ok(repo && repo.confidence >= 0.9, JSON.stringify(r.links));
  assert.ok(repo.symbol.startsWith(expectedRepoPrefix), JSON.stringify(repo));
  assert.ok(repo.reasons.includes('DI_OPEN_GENERIC_BINDING_PROVEN'), JSON.stringify(repo));
  assert.ok(!repo.reasons.includes('DI_REGISTRATION_BINDING_UNVERIFIED'), JSON.stringify(repo));
  assert.ok(!repo.reasons.includes('GENERIC_REPOSITORY_SEMANTICS_UNVERIFIED'), JSON.stringify(repo));
  assert.ok(r.links.some(l => l.kind === 'DBSET' && l.confidence >= 0.9), JSON.stringify(r.links));
  assert.ok(r.links.some(l => l.kind === 'ENTITY_CONFIG' && l.confidence >= 0.9), JSON.stringify(r.links));
  assert.deepEqual(r.links.filter(l => l.kind === 'TABLE').map(l => [l.symbol, l.op]), [[expectedTable, expectedOp]]);
}

function assertFailClosed(r) {
  assert.ok(r.chainConfidence < 0.7, JSON.stringify(r.links));
  assert.ok(r.links.filter(l => ['REPOSITORY', 'DBSET', 'TABLE'].includes(l.kind)).every(l => l.confidence < 0.9), JSON.stringify(r.links));
}

test('R17 pozitif 1: AddScoped/AddTransient/AddSingleton ve TryAdd ilk kayit ile acik generic Repository<T> Set<T>() CRUD halkalari kesinlesir', () => {
  for (const [reg, dbReg, dbCtor] of [
    ['builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>)); builder.Services.AddScoped<IPoliceRepository, PoliceRepository>();', undefined, undefined],
    ['builder.Services.AddTransient(typeof(IRepository<>), typeof(Repository<>));', undefined, undefined],
    ['builder.Services.AddSingleton(typeof(IRepository<>), typeof(Repository<>));', 'builder.Services.AddSingleton<AppDbContext>();', ''],
    ['builder.Services.TryAddScoped(typeof(IRepository<>), typeof(Repository<>));', undefined, undefined]
  ]) {
    const map = runMapper(makeApp({ registrations: reg, ...(dbReg ? { dbRegistration: dbReg, dbCtor } : {}) }));
    assertProvenOpenGeneric(map(cases.detay), 'tbl_police', 'READ', 'Repository<App.Police>.GetByIdAsync');
    assertProvenOpenGeneric(map(cases.ekle), 'tbl_police', 'INSERT', 'Repository<App.Police>.AddAsync');
    assertProvenOpenGeneric(map(cases.sil), 'tbl_police', 'DELETE', 'Repository<App.Police>.DeleteAsync');
  }
});

test('R17 pozitif 2: acik + kapali kayit bir arada oldugunda kapali tip icin kapali kayit kazanir (MS DI), diger kapali tip acik genericten cozulur ve TryAdd ikinci kayit ilk kaydi ezmez', () => {
  const extraTypes = `
public class OzelPoliceRepository : IRepository<Police> {
    private readonly AppDbContext _db;
    public OzelPoliceRepository(AppDbContext db) { _db = db; }
    public async Task<Police?> GetByIdAsync(int id) => await _db.Policeler.FindAsync(id);
    public async Task AddAsync(Police e) { await _db.Policeler.AddAsync(e); await _db.SaveChangesAsync(); }
    public async Task DeleteAsync(int id) { var e = await _db.Policeler.FindAsync(id); if (e != null) { _db.Policeler.Remove(e); await _db.SaveChangesAsync(); } }
}
public class SecondRepository<T> : IRepository<T> where T : class {
    public SecondRepository(AppDbContext db) {}
    public Task<T?> GetByIdAsync(int id) => Task.FromResult<T?>(null);
    public Task AddAsync(T e) => Task.CompletedTask;
    public Task DeleteAsync(int id) => Task.CompletedTask;
}`;
  const sources = makeApp({
    registrations: `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
builder.Services.TryAddScoped(typeof(IRepository<>), typeof(SecondRepository<>));
builder.Services.AddScoped<IRepository<Police>, OzelPoliceRepository>();`,
    extraTypes,
    controllerField: 'private readonly IRepository<Police> _repo; private readonly IRepository<Musteri> _musteriRepo;',
    controllerCtor: 'public PoliceController(IRepository<Police> repo, IRepository<Musteri> musteriRepo) { _repo = repo; _musteriRepo = musteriRepo; }',
    detayAction: `[HttpGet("/police/{id}")] public async Task<IActionResult> Detay(int id) { var p = await _repo.GetByIdAsync(id); return Ok(p); }
    [HttpGet("/musteri/{id}")] public async Task<IActionResult> MusteriDetay(int id) { var m = await _musteriRepo.GetByIdAsync(id); return Ok(m); }`
  });
  sources.set('App/Views/Police/Index.cshtml', sources.get('App/Views/Police/Index.cshtml') + '\n<a id="musteri" href="/musteri/1">Musteri</a>');
  const map = runMapper(sources);

  const closedRes = map(cases.detay);
  assert.ok(closedRes.dataConfidence >= 0.9, JSON.stringify(closedRes.links));
  const closedRepo = closedRes.links.find(l => l.kind === 'REPOSITORY');
  assert.equal(closedRepo?.symbol, 'OzelPoliceRepository.GetByIdAsync(int id)');
  assert.ok(closedRepo?.confidence >= 0.9);
  assert.deepEqual(closedRes.links.filter(l => l.kind === 'TABLE').map(l => [l.symbol, l.op]), [['tbl_police', 'READ']]);

  const openRes = map({ id: 'musteri', page: '/police', selector: '#musteri', interaction: 'click' });
  assertProvenOpenGeneric(openRes, 'tbl_musteri', 'READ', 'Repository<App.Musteri>.GetByIdAsync');
});

test('R17 pozitif 3: coklu proje / coklu uygulama iceren repoda es adli IRepository<T>, Repository<T> ve AppDbContext cakismaz; kisitlar (where T : class, IEntity, new()) kapali tiple kanitlanir', () => {
  const sources = makeApp({
    interfaceWhere: 'where T : class, IEntity, new()',
    repoWhere: 'where T : class, IEntity, new()',
    entityBases: 'IEntity'
  });
  for (const [k, v] of [...sources.entries()]) {
    sources.delete(k);
    sources.set('app1/' + k, v);
  }
  const app2Sources = makeApp();
  for (const [k, v] of app2Sources.entries()) {
    sources.set('app2/' + k, v.replaceAll('namespace App;', 'namespace App2;').replaceAll('using App;', 'using App2;').replaceAll('/police', '/app2-police').replaceAll('tbl_police', 'tbl_app2_police'));
  }
  const map = runMapper(sources);
  assertProvenOpenGeneric(map(cases.detay), 'tbl_police', 'READ', 'Repository<App.Police>.GetByIdAsync');
  assertProvenOpenGeneric(map({ id: 'app2', page: '/app2-police', selector: '#detay', interaction: 'click' }), 'tbl_app2_police', 'READ', 'Repository<App2.Police>.GetByIdAsync');
});

for (const [label, opts] of [
  ['kosullu acik kayit (if blogu icinde AddScoped typeof)', {
    registrations: 'if (args.Length > 0) builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));'
  }],
  ['iki acik kayit (R9 kosullari yoksa ayri kayit metodu ile belirsiz)', {
    registrations: `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
ExtraReg.Register(builder.Services);`,
    extraProgram: `public static class ExtraReg { public static void Register(IServiceCollection s) => s.AddScoped(typeof(IRepository<>), typeof(AltRepository<>)); }`,
    extraTypes: `public class AltRepository<T> : Repository<T> where T : class { public AltRepository(AppDbContext db) : base(db) {} }`
  }],
  ['iki acik kayit (Replace ile ikinci acik generic kayit)', {
    registrations: `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
builder.Services.Replace(ServiceDescriptor.Scoped(typeof(IRepository<>), typeof(AltRepository<>)));`,
    extraTypes: `public class AltRepository<T> : Repository<T> where T : class { public AltRepository(AppDbContext db) : base(db) {} }`
  }],
  ['kisit uyusmazligi (where T : IEntity, new() ama tuketici tipi IEntity uygulamiyor)', {
    interfaceWhere: 'where T : class',
    repoWhere: 'where T : class, IEntity, new()',
    entityBases: ''
  }],
  ['kisit uyusmazligi (where T : IEntity, new() ama tuketici tipinde parametresiz ctor yok)', {
    interfaceWhere: 'where T : class, IEntity',
    repoWhere: 'where T : class, IEntity, new()',
    entityBases: 'IEntity',
    entityCtor: 'public Police(string policeNo) { PoliceNo = policeNo; }'
  }],
  ['abstract X<T> (soyut generic uygulama sinifi)', {
    repoModifier: 'public abstract'
  }],
  ['birden fazla arayuz-uygulama zinciri belirsiz', {
    extraTypes: 'public interface ISubRepo1<T> : IRepository<T> where T : class {} public interface ISubRepo2<T> : IRepository<T> where T : class {}',
    repoBases: 'ISubRepo1<T>, ISubRepo2<T>'
  }],
  ['tuketici generic sinif icinde acik T', {
    controllerDecl: 'public class PoliceController<T> : Controller where T : class',
    controllerField: 'private readonly IRepository<T> _repo;',
    controllerCtor: 'public PoliceController(IRepository<T> repo) => _repo = repo;'
  }],
  ['tuketici generic metot icinde acik T', {
    detayAction: '[HttpGet("/police/{id}")] public async Task<IActionResult> Detay<T>(int id) where T : class { var p = await _repo.GetByIdAsync(id); return Ok(p); }'
  }],
  ['Decorate<> ile sarmalanmis acik generic kayit', {
    registrations: `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
builder.Services.Decorate(typeof(IRepository<>), typeof(DecoratedRepository<>));`,
    extraTypes: `public class DecoratedRepository<T> : IRepository<T> where T : class {
      public DecoratedRepository(IRepository<T> inner) {}
      public Task<T?> GetByIdAsync(int id) => Task.FromResult<T?>(null);
      public Task AddAsync(T e) => Task.CompletedTask;
      public Task DeleteAsync(int id) => Task.CompletedTask;
    }`
  }],
  ['Scrutor / Scan ile kayit', {
    registrations: `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
builder.Services.Scan(scan => scan.FromCallingAssembly());`
  }],
  ['acik + kosullu kapali kayit (kapali kayit kosullu oldugu icin belirsiz)', {
    registrations: `builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
if (args.Length > 0) builder.Services.AddScoped<IRepository<Police>, PoliceRepository>();`
  }]
]) {
  test('R17 negatif: ' + label, () => {
    assertFailClosed(runMapper(makeApp(opts))(cases.detay));
  });
}
