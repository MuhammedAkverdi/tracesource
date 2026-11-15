import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const efCoreCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
    <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0" />
    <PackageReference Include="Microsoft.AspNetCore.Identity.EntityFrameworkCore" Version="8.0.0" />
  </ItemGroup>
</Project>`;

const link = (kind, file, line, symbol, confidence, reasons, extra = {}) => ({ kind, file, line, symbol, confidence, reasons, ...extra });
const missing = (kind, reason) => link(kind, null, null, null, 0, [reason]);

let posMapper;
let negCatalog, negMapper, negSources;

test.before(() => {
  const posSources = new Map([
    ['App/App.csproj', efCoreCsproj],
    ['App/Program.cs', `using App;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddDbContext<MusteriDbContext>(options =>
    options.UseSqlServer("Server=(localdb)\\\\mssqllocaldb;Database=MusteriDb;Trusted_Connection=True;"));
builder.Services.AddScoped<MusteriServisLogik>();
builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Fatura}/{action=Index}/{id?}");
app.MapControllers();
app.Run();`],
    ['App/Source.cs', `namespace App;

using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

public class FaturaKaydi
{
    public int Id { get; set; }
    public int MusteriId { get; set; }
    public decimal Tutar { get; set; }
    public DateTime Tarih { get; set; }
}

[Table("tbl_Dekontlar")]
public class DekontKaydi
{
    public int Id { get; set; }
    public string Kod { get; set; } = "";
}

public class VarsayilanKayit
{
    public int Id { get; set; }
    public bool Aktif { get; set; }
}

public class AppUser { public int Id { get; set; } }

[Table("tbl_IdentityAudit")]
public class IdentityAudit { public int Id { get; set; } }

public class AppIdentityDbContext : IdentityDbContext<AppUser>
{
    public DbSet<IdentityAudit> Audits { get; set; } = null!;
}

public class MusteriDbContext : DbContext
{
    public MusteriDbContext(DbContextOptions<MusteriDbContext> options) : base(options) {}

    public DbSet<FaturaKaydi> FaturaKayitlari { get; set; } = null!;
    public DbSet<DekontKaydi> Dekontlar { get; set; } = null!;
    public DbSet<VarsayilanKayit> VarsayilanKayitlar { get; set; } = null!;

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.Entity<FaturaKaydi>().ToTable("tbl_FaturaKayitlari");
    }
}

public interface IRepository<T> where T : class
{
    Task<T?> GetByIdAsync(int id);
    Task AddAsync(T entity);
}

public class Repository<T> : IRepository<T> where T : class
{
    private readonly MusteriDbContext _context;
    public Repository(MusteriDbContext context) { _context = context; }

    public async Task<T?> GetByIdAsync(int id) => await _context.Set<T>().FindAsync(id);

    public async Task AddAsync(T entity)
    {
        await _context.Set<T>().AddAsync(entity);
        await _context.SaveChangesAsync();
    }
}

public class MusteriServisLogik
{
    private readonly MusteriDbContext _context;
    public MusteriServisLogik(MusteriDbContext context) { _context = context; }

    public async Task<decimal> HesaplaOzetAsync(int id)
    {
        var kayitlar = await _context.FaturaKayitlari
            .AsNoTracking()
            .Where(x => x.MusteriId == id)
            .OrderByDescending(x => x.Tarih)
            .ToListAsync();
        return kayitlar.Sum(x => x.Tutar);
    }

    public async Task<int> VarsayilanSayAsync()
    {
        return await _context.VarsayilanKayitlar.Where(x => x.Aktif).CountAsync();
    }

    public async Task TopluKaydetAsync(List<FaturaKaydi> yeniKayitlar)
    {
        _context.FaturaKayitlari.AddRange(yeniKayitlar);
        await _context.SaveChangesAsync();
    }
}

public class FaturaController : Controller
{
    private readonly MusteriServisLogik _logik;
    private readonly IRepository<DekontKaydi> _dekontRepo;

    public FaturaController(MusteriServisLogik logik, IRepository<DekontKaydi> dekontRepo)
    {
        _logik = logik;
        _dekontRepo = dekontRepo;
    }

    [HttpGet("/fatura")]
    public IActionResult Index() => View();

    [HttpPost("/fatura/ode")]
    public async Task<IActionResult> Ode(int faturaId, [FromServices] MusteriDbContext context)
    {
        var fatura = await context.FaturaKayitlari.FindAsync(faturaId);
        await context.SaveChangesAsync();
        return RedirectToAction(nameof(Index));
    }

    [HttpGet("/fatura/ozet/{id:int}")]
    public async Task<IActionResult> Ozet(int id)
    {
        var toplam = await _logik.HesaplaOzetAsync(id);
        return Ok(toplam);
    }

    [HttpGet("/fatura/varsayilan")]
    public async Task<IActionResult> Varsayilan()
    {
        var adet = await _logik.VarsayilanSayAsync();
        return Ok(adet);
    }

    [HttpPost("/fatura/toplu")]
    public async Task<IActionResult> Toplu()
    {
        await _logik.TopluKaydetAsync(new List<FaturaKaydi>());
        return RedirectToAction(nameof(Index));
    }

    [HttpPost("/fatura/dekont-ekle")]
    public async Task<IActionResult> DekontEkle(DekontKaydi dto)
    {
        await _dekontRepo.AddAsync(dto);
        return RedirectToAction(nameof(Index));
    }

    [HttpGet("/fatura/identity-audit")]
    public async Task<IActionResult> IdentityAuditList()
    {
        var localCtx = new AppIdentityDbContext();
        var rows = await localCtx.Audits.Include(x => x.Id).Select(x => x.Id).ToArrayAsync();
        return Ok(rows);
    }
}`],
    ['App/Views/Fatura/Index.cshtml', `<form id="frm-ode" action="/fatura/ode" method="post"><button id="btn-ode" type="submit">Ode</button></form>
<a id="lnk-ozet" href="/fatura/ozet/10">Ozet</a>
<a id="lnk-varsayilan" href="/fatura/varsayilan">Varsayilan</a>
<form id="frm-toplu" action="/fatura/toplu" method="post"><button id="btn-toplu" type="submit">Toplu</button></form>
<form id="frm-dekont" action="/fatura/dekont-ekle" method="post"><button id="btn-dekont" type="submit">Dekont</button></form>
<a id="lnk-identity" href="/fatura/identity-audit">Identity</a>`]
  ]);

  posMapper = createConfidenceMapper(posSources, {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  });

  negSources = new Map([
    ['App/App.csproj', efCoreCsproj],
    ['App/Source.cs', `namespace App;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

[Table("tbl_Item")]
public class Item { public int Id { get; set; } public string Name { get; set; } = ""; }

[Table("tbl_DupSet")]
public class DupSetEntity { public int Id { get; set; } }

public class MultiTableEntity { public int Id { get; set; } }

public class DynamicTableEntity { public int Id { get; set; } }

public class UnmappedSetEntity { public int Id { get; set; } }

public class MultiTableCleanContext : DbContext
{
    public DbSet<MultiTableEntity> MultiEntities { get; set; } = null!;
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<MultiTableEntity>().ToTable("tbl_Bir");
        modelBuilder.Entity<MultiTableEntity>().ToTable("tbl_Iki");
    }
}

public class DynamicTableContext : DbContext
{
    public DbSet<DynamicTableEntity> DynamicEntities { get; set; } = null!;
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        var tbl = System.Environment.GetEnvironmentVariable("TBL");
        modelBuilder.Entity<DynamicTableEntity>().ToTable(tbl);
    }
}

public class CleanDbContext : DbContext
{
    public DbSet<Item> Items { get; set; } = null!;
    public DbSet<DupSetEntity> AktifDup { get; set; } = null!;
    public DbSet<DupSetEntity> ArsivDup { get; set; } = null!;
}

public class FakeDbContext
{
    public DbSet<Item> Items { get; set; } = null!;
    public int SaveChanges() => 0;
}

public class NegScenarios
{
    private readonly CleanDbContext _db;
    private readonly CleanDbContext _otherDb;
    private readonly MultiTableCleanContext _multiDb;
    private readonly DynamicTableContext _dynTableDb;
    private readonly FakeDbContext _fakeDb;
    private readonly object _objDb;
    private readonly dynamic _dynDb;

    public NegScenarios(CleanDbContext db, CleanDbContext otherDb, MultiTableCleanContext multiDb, DynamicTableContext dynTableDb, FakeDbContext fakeDb, object objDb, dynamic dynDb)
    {
        _db = db; _otherDb = otherDb; _multiDb = multiDb; _dynTableDb = dynTableDb; _fakeDb = fakeDb; _objDb = objDb; _dynDb = dynDb;
    }

    public async Task<object?> NegTwoDbSetsForSameEntity(int id) => await _db.AktifDup.FindAsync(id);
    public async Task<object?> NegTwoToTables(int id) => await _multiDb.MultiEntities.FindAsync(id);
    public async Task<object?> NegDynamicToTable(int id) => await _dynTableDb.DynamicEntities.FindAsync(id);
    public async Task<object?> NegNoDbContextInheritance(int id) => await _fakeDb.Items.FindAsync(id);
    public object? NegObjectReceiver() => _objDb.ToString();
    public async Task<object?> NegDynamicReceiver(int id) => await _dynDb.Items.FindAsync(id);
    public async Task<object> NegFromSqlRaw() => await _db.Items.FromSqlRaw("SELECT * FROM tbl_Item").ToListAsync();
    public async Task<int> NegExecuteSqlRaw() => await _db.Database.ExecuteSqlRawAsync("DELETE FROM tbl_Item");
    public async Task<object?> NegUnmappedSetEntity(int id) => await _db.Set<UnmappedSetEntity>().FindAsync(id);

    public async Task NegSaveChangesInIf(Item x, bool flag)
    {
        await _db.Items.AddAsync(x);
        if (flag) await _db.SaveChangesAsync();
    }

    public async Task NegSaveChangesInTryCatch(Item x)
    {
        try
        {
            await _db.Items.AddAsync(x);
            await _db.SaveChangesAsync();
        }
        catch
        {
        }
    }

    public async Task NegWriteWithoutSaveChanges(Item x)
    {
        await _db.Items.AddAsync(x);
    }

    public async Task NegSaveChangesOnDifferentContext(Item x)
    {
        await _db.Items.AddAsync(x);
        await _otherDb.SaveChangesAsync();
    }
}`]
  ]);
  negCatalog = buildConfidenceCatalog(negSources, { semantic: true });
  negMapper = createBackendMapper(negCatalog, negSources, { link, missing });
});

function assertNegMethodFailClosed(methodName) {
  const type = negCatalog.types.find(t => t.name === 'NegScenarios');
  const method = type.methods.find(m => m.name === methodName);
  const links = [];
  negMapper({ type, method, verb: 'POST' }, links);
  const dataLinks = links.filter(l => ['DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind));
  assert.ok(
    dataLinks.every(l => l.confidence < 0.90 && !l.reasons?.includes('EF_API_RECIPE_PACKAGE_REFERENCE')),
    `Expected ${methodName} to fail closed (<0.90), got: ${JSON.stringify(dataLinks)}`
  );
}

test('R20 (a)/(b)/(d)/(e) pozitif 1: [FromServices] MusteriDbContext + FindAsync + SaveChangesAsync + OnModelCreating ToTable -> 0.92', () => {
  const odeRes = posMapper({ id: 'ode', page: '/fatura', selector: '#btn-ode', interaction: 'click' });
  assert.equal(odeRes.dataConfidence, 0.92, JSON.stringify(odeRes.links));
  for (const kind of ['DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const l = odeRes.links.find(x => x.kind === kind);
    assert.ok(l && l.confidence === 0.92, `Expected ${kind} 0.92, got ${JSON.stringify(l)}`);
    assert.ok(l.reasons.includes('EF_API_RECIPE_PACKAGE_REFERENCE'), JSON.stringify(l));
    assert.ok(!l.reasons.includes('EF_METHOD_UNRESOLVED'), JSON.stringify(l));
  }
  assert.equal(odeRes.links.find(x => x.kind === 'TABLE')?.symbol, 'tbl_FaturaKayitlari');
});

test('R20 (b)/(c) pozitif 2: ctor alan _context + AsNoTracking/Where/OrderByDescending/ToListAsync + yerel LINQ Sum -> 0.92', () => {
  const ozetRes = posMapper({ id: 'ozet', page: '/fatura', selector: '#lnk-ozet', interaction: 'click' });
  assert.equal(ozetRes.dataConfidence, 0.92, JSON.stringify(ozetRes.links));
  assert.equal(ozetRes.links.find(x => x.kind === 'TABLE')?.symbol, 'tbl_FaturaKayitlari');
  assert.ok(ozetRes.links.find(x => x.kind === 'TABLE')?.reasons.includes('EF_API_RECIPE_PACKAGE_REFERENCE'));
});

test('R20 (c)/(d) pozitif 3: AddRange + SaveChangesAsync -> 0.92 INSERT', () => {
  const topluRes = posMapper({ id: 'toplu', page: '/fatura', selector: '#btn-toplu', interaction: 'click' });
  assert.equal(topluRes.dataConfidence, 0.92, JSON.stringify(topluRes.links));
  const tbl = topluRes.links.find(x => x.kind === 'TABLE');
  assert.equal(tbl?.symbol, 'tbl_FaturaKayitlari');
  assert.equal(tbl?.op, 'INSERT');
  assert.equal(tbl?.confidence, 0.92);
});

test('R20 (e) pozitif 4: OnModelCreating veya [Table] eslemesi yoksa EF varsayilan ad (DbSet ozellik adi) -> TABLE 0.90, DBSET 0.92', () => {
  const defRes = posMapper({ id: 'varsayilan', page: '/fatura', selector: '#lnk-varsayilan', interaction: 'click' });
  assert.equal(defRes.dataConfidence, 0.90, JSON.stringify(defRes.links));
  assert.equal(defRes.links.find(x => x.kind === 'DBSET')?.confidence, 0.92);
  const defTable = defRes.links.find(x => x.kind === 'TABLE');
  assert.equal(defTable?.symbol, 'VarsayilanKayitlar');
  assert.equal(defTable?.confidence, 0.90);
  assert.ok(defTable?.reasons.includes('EF_API_RECIPE_PACKAGE_REFERENCE'));
});

test('R20 (f) pozitif 5: kapali generic IRepository<DekontKaydi> -> Repository<DekontKaydi> Set<T>() + [Table] -> 0.92', () => {
  const dekontRes = posMapper({ id: 'dekont', page: '/fatura', selector: '#btn-dekont', interaction: 'click' });
  assert.equal(dekontRes.dataConfidence, 0.92, JSON.stringify(dekontRes.links));
  const repoLink = dekontRes.links.find(x => x.kind === 'REPOSITORY');
  assert.equal(repoLink?.confidence, 0.92);
  assert.ok(!repoLink?.reasons.includes('GENERIC_REPOSITORY_SEMANTICS_UNVERIFIED'), JSON.stringify(repoLink));
  assert.equal(dekontRes.links.find(x => x.kind === 'TABLE')?.symbol, 'tbl_Dekontlar');
});

test('R20 (a)/(b)/(c) pozitif 6: IdentityDbContext<AppUser> + tek atamali yerel context + Include/Select/ToArrayAsync -> 0.92', () => {
  const idRes = posMapper({ id: 'identity', page: '/fatura', selector: '#lnk-identity', interaction: 'click' });
  assert.equal(idRes.dataConfidence, 0.92, JSON.stringify(idRes.links));
  assert.equal(idRes.links.find(x => x.kind === 'TABLE')?.symbol, 'tbl_IdentityAudit');
});

test('R20 (a) pozitif 7: EF6 System.Data.Entity.DbContext + packages.config / HintPath EntityFramework referansi -> 0.92', () => {
  const sources = new Map([
    ['LegacyApp/LegacyApp.csproj', `<Project ToolsVersion="15.0">
  <PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup>
  <ItemGroup>
    <Reference Include="EntityFramework">
      <HintPath>..\\packages\\EntityFramework.6.4.4\\lib\\net45\\EntityFramework.dll</HintPath>
    </Reference>
  </ItemGroup>
</Project>`],
    ['LegacyApp/packages.config', `<?xml version="1.0" encoding="utf-8"?>
<packages>
  <package id="EntityFramework" version="6.4.4" targetFramework="net48" />
</packages>`],
    ['LegacyApp/Source.cs', `namespace LegacyApp;
using System.ComponentModel.DataAnnotations.Schema;
using System.Data.Entity;

[Table("tbl_EskiHesap")]
public class EskiHesap { public int Id { get; set; } }
public class LegacyDbContext : System.Data.Entity.DbContext { public DbSet<EskiHesap> EskiHesaplar { get; set; } }
public class HesapRepository {
  private readonly LegacyDbContext _db = new LegacyDbContext();
  public void Ekle(EskiHesap h) { _db.EskiHesaplar.Add(h); _db.SaveChanges(); }
}`]
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'HesapRepository');
  const links = [];
  createBackendMapper(catalog, sources, { link, missing })({ type, method: type.methods[0], verb: 'POST' }, links);
  const table = links.find(l => l.kind === 'TABLE');
  assert.equal(table?.symbol, 'tbl_EskiHesap');
  assert.equal(table?.confidence, 0.92);
  assert.ok(table?.reasons.includes('EF_API_RECIPE_PACKAGE_REFERENCE'));
});

test('R20 (a) negatif 1: DbContext kalitimi kaynakta yok (yalniz ad benzerligi) -> fail-closed', () => {
  assertNegMethodFailClosed('NegNoDbContextInheritance');
});

test('R20 (a) negatif 2: csproj icinde EF referansi yok -> fail-closed', () => {
  const noEfSources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Source.cs', `namespace App;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;
[Table("tbl_Item")] public class Item { public int Id { get; set; } }
public class AppDb : DbContext { public DbSet<Item> Items { get; set; } = null!; }
public class Repo { private readonly AppDb _db; public Repo(AppDb db) { _db = db; } public async Task<Item?> GetAsync(int id) => await _db.Items.FindAsync(id); }`]
  ]);
  const cat = buildConfidenceCatalog(noEfSources, { semantic: true });
  const type = cat.types.find(t => t.name === 'Repo');
  const links = [];
  createBackendMapper(cat, noEfSources, { link, missing })({ type, method: type.methods[0], verb: 'GET' }, links);
  assert.ok(links.filter(l => l.kind === 'TABLE').every(l => l.confidence < 0.90), JSON.stringify(links));
});

test('R20 (a) negatif 3: ayni projede EF6 + EF Core karisik -> fail-closed', () => {
  const mixedSources = new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
    <PackageReference Include="EntityFramework" Version="6.4.4" />
  </ItemGroup>
</Project>`],
    ['App/Source.cs', `namespace App;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;
[Table("tbl_Item")] public class Item { public int Id { get; set; } }
public class AppDb : DbContext { public DbSet<Item> Items { get; set; } = null!; }
public class Repo { private readonly AppDb _db; public Repo(AppDb db) { _db = db; } public async Task<Item?> GetAsync(int id) => await _db.Items.FindAsync(id); }`]
  ]);
  const cat = buildConfidenceCatalog(mixedSources, { semantic: true });
  const type = cat.types.find(t => t.name === 'Repo');
  const links = [];
  createBackendMapper(cat, mixedSources, { link, missing })({ type, method: type.methods[0], verb: 'GET' }, links);
  assert.ok(links.filter(l => l.kind === 'TABLE').every(l => l.confidence < 0.90), JSON.stringify(links));
});

test('R20 (b) negatif 1: ayni entity icin iki DbSet -> fail-closed', () => {
  assertNegMethodFailClosed('NegTwoDbSetsForSameEntity');
});

test('R20 (b) negatif 2: alici tipi object veya dynamic -> fail-closed', () => {
  assertNegMethodFailClosed('NegObjectReceiver');
  assertNegMethodFailClosed('NegDynamicReceiver');
});

test('R20 (c) negatif 1: kaynakta ayni adli ozel extension (ornek kendi FindAsync metodu) -> fail-closed', () => {
  const extSources = new Map([
    ['App/App.csproj', efCoreCsproj],
    ['App/Source.cs', `namespace App;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;
[Table("tbl_Item")] public class Item { public int Id { get; set; } }
public class AppDb : DbContext { public DbSet<Item> Items { get; set; } = null!; }
public static class CustomExt { public static ValueTask<T?> FindAsync<T>(this DbSet<T> set, int id) where T : class => default; }
public class Repo { private readonly AppDb _db; public Repo(AppDb db) { _db = db; } public async Task<Item?> GetAsync(int id) => await _db.Items.FindAsync(id); }`]
  ]);
  const cat = buildConfidenceCatalog(extSources, { semantic: true });
  const type = cat.types.find(t => t.name === 'Repo');
  const links = [];
  createBackendMapper(cat, extSources, { link, missing })({ type, method: type.methods[0], verb: 'GET' }, links);
  assert.ok(links.filter(l => l.kind === 'TABLE').every(l => l.confidence < 0.90), JSON.stringify(links));
});

test('R20 (c) negatif 2: FromSqlRaw ve ExecuteSqlRaw -> mevcut fail-closed davranis', () => {
  assertNegMethodFailClosed('NegFromSqlRaw');
  assertNegMethodFailClosed('NegExecuteSqlRaw');
});

test('R20 (d) negatif 1: SaveChanges yalniz if veya try-catch dalinda -> fail-closed', () => {
  assertNegMethodFailClosed('NegSaveChangesInIf');
  assertNegMethodFailClosed('NegSaveChangesInTryCatch');
});

test('R20 (d) negatif 2: yazma etkisi var ama SaveChanges yok veya farkli baglam uzerinde -> fail-closed', () => {
  assertNegMethodFailClosed('NegWriteWithoutSaveChanges');
  assertNegMethodFailClosed('NegSaveChangesOnDifferentContext');
});

test('R20 (e) negatif 1: ayni entity icin iki farkli ToTable -> fail-closed', () => {
  assertNegMethodFailClosed('NegTwoToTables');
});

test('R20 (e) negatif 2: dinamik (literal olmayan) ToTable argumani -> fail-closed', () => {
  assertNegMethodFailClosed('NegDynamicToTable');
});

test('R20 (f) negatif 1: T cozulemeyen / acik generic repository -> fail-closed (0.65)', () => {
  const openRepoSources = new Map([
    ['App/App.csproj', efCoreCsproj],
    ['App/Program.cs', 'using App; var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); b.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>)); var app = b.Build(); app.MapControllers(); app.Run();'],
    ['App/Source.cs', `namespace App;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
[Table("tbl_Item")] public class Item { public int Id { get; set; } }
public class AppDb : DbContext { public DbSet<Item> Items { get; set; } = null!; }
public interface IRepository<T> where T : class { Task<T?> GetAsync(int id); }
public class Repository<T> : IRepository<T> where T : class {
  private readonly AppDb _db;
  public Repository(AppDb db) { _db = db; }
  public async Task<T?> GetAsync(int id) => await _db.Set<T>().FindAsync(id);
}
public class BaseController<T> : Controller where T : class {
  private readonly IRepository<T> _repo;
  public BaseController(IRepository<T> repo) { _repo = repo; }
  [HttpGet("/open")] public IActionResult Index() => View();
  [HttpGet("/open/{id}")] public async Task<IActionResult> Detay(int id) => Ok(await _repo.GetAsync(id));
}`],
    ['App/Views/Base/Index.cshtml', '<a id="go" href="/open/1">Go</a>']
  ]);
  const mapper = createConfidenceMapper(openRepoSources, {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  });
  const res = mapper({ id: 'open-neg', page: '/open', selector: '#go', interaction: 'click' });
  assert.ok(res.dataConfidence < 0.90, JSON.stringify(res.links));
});

test('R20 (f) negatif 2: DbSet ozelligi ve OnModelCreating kaydi olmayan entity uzerinde Set<T>() -> fail-closed', () => {
  assertNegMethodFailClosed('NegUnmappedSetEntity');
});

function entityMappingLinks({ attributes = '', model = '', extra = '', imports = '', properties = '' } = {}) {
  const sources = new Map([
    ['App/App.csproj', efCoreCsproj],
    ['App/Source.cs', `namespace App;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;
${imports}
${attributes}
public class Item { public int Id { get; set; } ${properties} }
${extra}
public class AppDb : DbContext {
  public DbSet<Item> Items { get; set; } = null!;
  ${model ? `protected override void OnModelCreating(ModelBuilder modelBuilder) { ${model} }` : ''}
}
public class Repo {
  private readonly AppDb _db;
  public Repo(AppDb db) { _db = db; }
  public async Task<Item?> GetAsync(int id) => await _db.Items.FindAsync(id);
}`]
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'Repo');
  assert.ok(type?.methods.some(m => m.name === 'GetAsync'));
  const links = [];
  createBackendMapper(catalog, sources, { link, missing })({ type, method: type.methods.find(m => m.name === 'GetAsync'), verb: 'GET' }, links);
  assert.ok(links.length > 0);
  return links;
}

for (const [name, fixture] of [
  ['NotMapped varsayilan tablo', { attributes: '[NotMapped]' }],
  ['NotMappedAttribute varsayilan tablo', { attributes: '[NotMappedAttribute]' }],
  ['tam adli NotMapped varsayilan tablo', { attributes: '[global::System.ComponentModel.DataAnnotations.Schema.NotMappedAttribute]' }],
  ['alias NotMapped varsayilan tablo', { imports: 'using Excluded = System.ComponentModel.DataAnnotations.Schema.NotMappedAttribute;', attributes: '[Excluded]' }],
  ['NotMapped + Table', { attributes: '[NotMapped, Table("tbl_Item")]' }],
  ['NotMapped + ToTable', { attributes: '[NotMapped]', model: 'modelBuilder.Entity<Item>().ToTable("tbl_Item");' }],
  ['Ignore<T> varsayilan tablo', { model: 'modelBuilder.Ignore<Item>();' }],
  ['Ignore<T> + Table', { attributes: '[Table("tbl_Item")]', model: 'modelBuilder.Ignore<Item>();' }],
  ['Ignore<T> + ToTable', { model: 'modelBuilder.Entity<Item>().ToTable("tbl_Item"); modelBuilder.Ignore<Item>();' }],
  ['HasNoKey + ToView', { model: 'modelBuilder.Entity<Item>().HasNoKey().ToView("v_Items");' }],
  ['HasNoKey + ToSqlQuery', { model: 'modelBuilder.Entity<Item>().HasNoKey().ToSqlQuery("SELECT Id FROM Items");' }],
  ['ToView', { model: 'modelBuilder.Entity<Item>().ToView("v_Items");' }],
  ['Table + ToView', { attributes: '[Table("tbl_Item")]', model: 'modelBuilder.Entity<Item>().ToView("v_Items");' }],
  ['Table + HasNoKey + ToSqlQuery', { attributes: '[Table("tbl_Item")]', model: 'modelBuilder.Entity<Item>().HasNoKey().ToSqlQuery("SELECT Id FROM Items");' }],
  ['OwnsOne tablo yok', { extra: 'public class Owner { public int Id { get; set; } public Item Detail { get; set; } = null!; }', model: 'modelBuilder.Entity<Owner>().OwnsOne(x => x.Detail);' }],
  ['OwnsMany tablo yok', { extra: 'public class Owner { public int Id { get; set; } public System.Collections.Generic.List<Item> Details { get; set; } = new(); }', model: 'modelBuilder.Entity<Owner>().OwnsMany(x => x.Details);' }],
  ['Table + OwnsOne', { attributes: '[Table("tbl_Item")]', extra: 'public class Owner { public int Id { get; set; } public Item Detail { get; set; } = null!; }', model: 'modelBuilder.Entity<Owner>().OwnsOne(x => x.Detail);' }]
]) {
  test(`R20 model dislama negatif: ${name} -> TABLE < 0.90 veya yok`, () => {
    const tables = entityMappingLinks(fixture).filter(l => l.kind === 'TABLE');
    assert.ok(tables.every(l => l.confidence < 0.90), JSON.stringify(tables));
  });
}

for (const [name, fixture, symbol, confidence] of [
  ['varsayilan', {}, 'Items', 0.90],
  ['Table', { attributes: '[Table("tbl_Item")]' }, 'tbl_Item', 0.92],
  ['ToTable', { model: 'modelBuilder.Entity<Item>().ToTable("tbl_Item");' }, 'tbl_Item', 0.92],
  ['yalniz ozellik NotMapped', { properties: '[NotMapped] public string Transient { get; set; } = "";' }, 'Items', 0.90]
]) {
  test(`R20 model dislama kontrol pozitif: ${name}`, () => {
    const table = entityMappingLinks(fixture).find(l => l.kind === 'TABLE');
    assert.equal(table?.symbol, symbol);
    assert.equal(table?.confidence, confidence);
    assert.ok(table.reasons.includes('EF_API_RECIPE_PACKAGE_REFERENCE'));
  });
}
