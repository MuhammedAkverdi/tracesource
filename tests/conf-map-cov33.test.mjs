import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { normalizeServiceKey, isLiteralServiceKey } from '../packages/csharp-dotnet-adapter/src/confidence-di-activation.js';

const metadataRoot = mkdtempSync(join(tmpdir(), 'trace-cov33-meta-'));
const emptyNuget = mkdtempSync(join(tmpdir(), 'trace-cov33-empty-nuget-'));

function buildPortfoyFixture({
  partialSemantics = true,
  addDbContext = true,
  motorRegistrations = `
    builder.Services.AddKeyedScoped<IMotor, AMotoru>("a");
    builder.Services.AddKeyedScoped<IMotor, BMotoru>("b");`,
  extraRegistrations = '',
  controllerKeyAttr = '[FromKeyedServices("a")] ',
  controllerCtorPrefix = '',
  extraControllerCtors = '',
  aMotorCtor = 'public AMotoru(IYDeposu depo) { _depo = depo; }',
  extraTypes = '',
} = {}) {
  const packages = partialSemantics
    ? `<ItemGroup>
        <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.8" />
        <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8" />
        <PackageReference Include="Microsoft.EntityFrameworkCore.Design" Version="8.0.8" />
        <PackageReference Include="Dapper" Version="2.1.35" />
        <PackageReference Include="Microsoft.Data.SqlClient" Version="5.2.2" />
      </ItemGroup>`
    : `<ItemGroup>
        <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8" />
      </ItemGroup>`;

  return new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
  ${packages}
</Project>`],
    ['App/Program.cs', `using App;
using Microsoft.AspNetCore.Builder;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${addDbContext ? 'builder.Services.AddDbContext<XDbContext>(options => options.UseSqlServer(builder.Configuration.GetConnectionString("XDb")));' : ''}
builder.Services.AddScoped(typeof(IXRepository<>), typeof(XRepository<>));
builder.Services.AddScoped<IYDeposu, YDeposu>();
${motorRegistrations}
${extraRegistrations}
var app = builder.Build();
app.MapControllerRoute(name: "areas", pattern: "{area:exists}/{controller=Portfoy}/{action=Index}/{id?}");
app.Run();
`],
    ['App/Domain.cs', `using System.Collections.Generic;
using System.ComponentModel.DataAnnotations.Schema;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace App;

[Table("pozisyonlar")]
public class Pozisyon {
  public int Id { get; set; }
  public string Kod { get; set; } = "";
}

[Table("degerleme_kayitlari")]
public class Kayit {
  public int Id { get; set; }
  public decimal Tutar { get; set; }
}

public class XDbContext : DbContext {
  public XDbContext(DbContextOptions<XDbContext> options) : base(options) {}
  public DbSet<Pozisyon> Pozisyonlar { get; set; } = null!;
  public DbSet<Kayit> Kayitlar { get; set; } = null!;
}

public interface IXRepository<T> where T : class {
  Task<T?> GetByIdAsync(int id);
  Task<List<T>> GetAktifListeAsync();
}

public class XRepository<T> : IXRepository<T> where T : class {
  private readonly XDbContext _ctx;
  public XRepository(XDbContext ctx) { _ctx = ctx; }
  public async Task<T?> GetByIdAsync(int id) => await _ctx.Set<T>().FindAsync(id);
  public async Task<List<T>> GetAktifListeAsync() => await _ctx.Set<T>().ToListAsync();
}

public interface IYDeposu {
  void Kaydet(decimal tutar);
}

public class YDeposu : IYDeposu {
  private readonly XDbContext _ctx;
  public YDeposu(XDbContext ctx) { _ctx = ctx; }
  public void Kaydet(decimal tutar) {
    _ctx.Kayitlar.Add(new Kayit { Tutar = tutar });
    _ctx.SaveChanges();
  }
}

public interface IMotor {
  void Calistir(decimal tutar);
}

public class AMotoru : IMotor {
  private readonly IYDeposu _depo;
  ${aMotorCtor}
  public void Calistir(decimal tutar) => _depo.Kaydet(tutar);
}

public class BMotoru : IMotor {
  private readonly IYDeposu _depo;
  public BMotoru(IYDeposu depo) { _depo = depo; }
  public void Calistir(decimal tutar) => _depo.Kaydet(tutar);
}

${extraTypes}

[Area("Z")]
public class PortfoyController : Controller {
  private readonly IXRepository<Pozisyon> _repo;
  private readonly IMotor _motor;
  public PortfoyController(${controllerCtorPrefix}IXRepository<Pozisyon> repo, ${controllerKeyAttr}IMotor motor) {
    _repo = repo;
    _motor = motor;
  }
  ${extraControllerCtors}
  [HttpGet]
  public async Task<IActionResult> Index() {
    var liste = await _repo.GetAktifListeAsync();
    return View(liste);
  }
  [HttpGet]
  public async Task<IActionResult> Detay(int id) {
    var item = await _repo.GetByIdAsync(id);
    return View(item);
  }
  [HttpPost]
  public IActionResult BonoDegerle(decimal tutar) {
    _motor.Calistir(tutar);
    return RedirectToAction("Index");
  }
}
`],
    ['App/Areas/Z/Views/Portfoy/Index.cshtml', `<a id="detay-link" href="/Z/Portfoy/Detay/1">Detay</a>
<form id="bono-form" method="post" action="/Z/Portfoy/BonoDegerle">
  <button id="bono-btn" type="submit">Degerle</button>
</form>`],
    ['App/Areas/Z/Views/Portfoy/Detay.cshtml', `<a id="liste-link" href="/Z/Portfoy/Index">Liste</a>`],
  ]);
}

function runPortfoy(options = {}, { useEmptyNuget = false } = {}) {
  const sources = buildPortfoyFixture(options);
  const prev = process.env.NUGET_PACKAGES;
  let metadata;
  try {
    if (useEmptyNuget) process.env.NUGET_PACKAGES = emptyNuget;
    metadata = discoverConfMapMetadata(metadataRoot, sources);
  } finally {
    if (prev === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = prev;
  }
  let catalog;
  const map = createConfidenceMapper(sources, { semantic: true, metadata, onCatalog: c => { catalog = c; } });
  return {
    catalog,
    index: map({ id: 'idx', page: '/Z/Portfoy/Detay/1', selector: '#liste-link', interaction: 'click' }),
    detay: map({ id: 'det', page: '/Z/Portfoy/Index', selector: '#detay-link', interaction: 'click' }),
    bono: map({ id: 'bono', page: '/Z/Portfoy/Index', selector: '#bono-btn', interaction: 'click' }),
  };
}

function assertRepoChainHigh(traceResult, expectedTable = 'pozisyonlar', minConf = 0.90) {
  for (const kind of ['REPOSITORY', 'DBSET', 'TABLE']) {
    const link = traceResult.links.find(l => l.kind === kind);
    assert.ok(link, `Missing ${kind} in ${JSON.stringify(traceResult.links)}`);
    assert.ok(link.confidence >= minConf, `Expected ${kind} >= ${minConf}, got ${link.confidence}: ${JSON.stringify(link)}`);
    assert.ok(!link.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'), `Unexpected DI_REGISTRATION_MUTATION_UNVERIFIED on ${kind}: ${JSON.stringify(link)}`);
  }
  const entityCfg = traceResult.links.find(l => l.kind === 'ENTITY_CONFIG');
  if (entityCfg) assert.ok(entityCfg.confidence >= minConf, `Expected ENTITY_CONFIG >= ${minConf}, got ${entityCfg.confidence}`);
  assert.ok(traceResult.links.some(l => l.kind === 'TABLE' && l.symbol?.includes(expectedTable)));
}

function assertMotorChainHigh(traceResult, expectedImpl = 'AMotoru.Calistir', expectedTable = 'degerleme_kayitlari', minConf = 0.90) {
  const svc = traceResult.links.find(l => l.kind === 'SERVICE');
  assert.ok(svc, `Missing SERVICE in ${JSON.stringify(traceResult.links)}`);
  assert.ok(svc.symbol?.startsWith(expectedImpl), `Expected ${expectedImpl}, got ${svc.symbol}`);
  assert.ok(svc.confidence >= minConf, `Expected SERVICE >= ${minConf}, got ${svc.confidence}: ${JSON.stringify(svc)}`);
  for (const kind of ['REPOSITORY', 'DBSET', 'TABLE']) {
    const link = traceResult.links.find(l => l.kind === kind);
    assert.ok(link, `Missing ${kind} in ${JSON.stringify(traceResult.links)}`);
    assert.ok(link.confidence >= minConf, `Expected ${kind} >= ${minConf}, got ${link.confidence}: ${JSON.stringify(link)}`);
  }
  const entityCfg = traceResult.links.find(l => l.kind === 'ENTITY_CONFIG');
  if (entityCfg) assert.ok(entityCfg.confidence >= minConf, `Expected ENTITY_CONFIG >= ${minConf}, got ${entityCfg.confidence}`);
  assert.ok(traceResult.links.some(l => l.kind === 'TABLE' && l.symbol?.includes(expectedTable)));
}

function assertBackendLow(traceResult, maxConf = 0.65) {
  const backendLinks = traceResult.links.filter(l => ['SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind));
  assert.ok(backendLinks.length > 0, `Expected backend links in ${JSON.stringify(traceResult.links)}`);
  assert.ok(backendLinks.every(l => l.confidence <= maxConf), `Expected backend links <= ${maxConf}, got: ${JSON.stringify(backendLinks)}`);
}

test('cov33 R31a unit: normalizeServiceKey normalizes quoted, unquoted, verbatim, escaped, numeric and char literals identically', () => {
  assert.equal(normalizeServiceKey('"a"'), '"a"');
  assert.equal(normalizeServiceKey('a'), '"a"');
  assert.equal(normalizeServiceKey('@"a"'), '"a"');
  assert.equal(normalizeServiceKey('"\\u0061"'), '"a"');
  assert.equal(normalizeServiceKey('7'), '7');
  assert.equal(normalizeServiceKey(7), '7');
  assert.equal(normalizeServiceKey('07'), '7');
  assert.equal(normalizeServiceKey('0x7'), '7');
  assert.equal(normalizeServiceKey("'a'"), "'a'");
  assert.equal(normalizeServiceKey("'\\u0061'"), "'a'");
  assert.equal(normalizeServiceKey(null), null);
  assert.equal(isLiteralServiceKey('"a"'), true);
  assert.equal(isLiteralServiceKey('@"a"'), true);
  assert.equal(isLiteralServiceKey('0x7'), true);
  assert.equal(isLiteralServiceKey('Keys.Value'), false);
  assert.equal(isLiteralServiceKey('args[0]'), false);
});

test('cov33 positive: partial-semantic and full-semantic PortfoyController resolves both repo chains and keyed "a" motor chain >= 0.90', () => {
  // 1. Partial-semantic variant with empty NuGet cache (packages absent from local cache)
  const partialEmpty = runPortfoy({ partialSemantics: true }, { useEmptyNuget: true });
  assert.equal(partialEmpty.catalog.types.find(t => t.name === 'PortfoyController')?.semantic?.status, 'UNAVAILABLE');
  assertRepoChainHigh(partialEmpty.index);
  assertRepoChainHigh(partialEmpty.detay);
  assertMotorChainHigh(partialEmpty.bono);

  // 2. Partial-semantic variant with ambient NuGet cache
  const partialAmbient = runPortfoy({ partialSemantics: true }, { useEmptyNuget: false });
  assertRepoChainHigh(partialAmbient.index);
  assertRepoChainHigh(partialAmbient.detay);
  assertMotorChainHigh(partialAmbient.bono);

  // 3. Full-semantic variant (Microsoft.EntityFrameworkCore.Relational 9.0.9 in cache -> RESOLVED semantic model)
  const fullSources = buildPortfoyFixture({ partialSemantics: false });
  fullSources.set('App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" />
  </ItemGroup>
</Project>`);
  fullSources.set('App/Program.cs', fullSources.get('App/Program.cs').replace(
    'builder.Services.AddDbContext<XDbContext>(options => options.UseSqlServer(builder.Configuration.GetConnectionString("XDb")));',
    'builder.Services.AddDbContext<XDbContext>();'
  ));
  const fullMeta = discoverConfMapMetadata(metadataRoot, fullSources);
  let fullCatalog;
  const fullMap = createConfidenceMapper(fullSources, { semantic: true, metadata: fullMeta, onCatalog: c => { fullCatalog = c; } });
  assert.equal(fullCatalog.types.find(t => t.name === 'PortfoyController')?.semantic?.status, 'RESOLVED');
  assertRepoChainHigh(fullMap({ id: 'idx', page: '/Z/Portfoy/Detay/1', selector: '#liste-link', interaction: 'click' }));
  assertRepoChainHigh(fullMap({ id: 'det', page: '/Z/Portfoy/Index', selector: '#detay-link', interaction: 'click' }));
  assertMotorChainHigh(fullMap({ id: 'bono', page: '/Z/Portfoy/Index', selector: '#bono-btn', interaction: 'click' }));

  // 4. Verbatim and escaped key spellings resolve identically to "a"
  const verbatimKey = runPortfoy({
    controllerKeyAttr: '[FromKeyedServices(@"a")] ',
    motorRegistrations: `
      builder.Services.AddKeyedScoped<IMotor, AMotoru>("\\u0061");
      builder.Services.AddKeyedScoped<IMotor, BMotoru>("b");`,
  });
  assertRepoChainHigh(verbatimKey.detay);
  assertMotorChainHigh(verbatimKey.bono);
});

test('cov33 negative 1: unregistered key ("c") keeps motor chain <= 0.65 while sibling repo chains stay 0.92', () => {
  const res = runPortfoy({ controllerKeyAttr: '[FromKeyedServices("c")] ' });
  assertRepoChainHigh(res.index, 'pozisyonlar', 0.92);
  assertRepoChainHigh(res.detay, 'pozisyonlar', 0.92);
  assertBackendLow(res.bono, 0.65);
});

test('cov33 negative 2: duplicate registrations for the same key ("a") keep motor chain 0.65 while sibling repo chains stay 0.92', () => {
  const res = runPortfoy({
    motorRegistrations: `
      builder.Services.AddKeyedScoped<IMotor, AMotoru>("a");
      builder.Services.AddKeyedScoped<IMotor, BMotoru>("a");`,
  });
  assertRepoChainHigh(res.index, 'pozisyonlar', 0.92);
  assertRepoChainHigh(res.detay, 'pozisyonlar', 0.92);
  assertBackendLow(res.bono, 0.65);
  assert.equal(res.bono.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
});

test('cov33 negative 3a: non-literal expression in [FromKeyedServices(Keys.Default)] or nameof(...) keeps motor chain <= 0.65 while sibling repo chains stay 0.92', () => {
  for (const [controllerKeyAttr, extraTypes] of [
    ['[FromKeyedServices(Keys.Default)] ', 'public static class Keys { public const string Default = "a"; }'],
    ['[FromKeyedServices(nameof(Pozisyon))] ', ''],
  ]) {
    const res = runPortfoy({ controllerKeyAttr, extraTypes });
    assertRepoChainHigh(res.index, 'pozisyonlar', 0.92);
    assertRepoChainHigh(res.detay, 'pozisyonlar', 0.92);
    assertBackendLow(res.bono, 0.65);
  }
});

test('cov33 negative 3b: non-constant key in AddKeyedScoped registration keeps motor chain <= 0.65 while sibling repo chains stay 0.92', () => {
  const res = runPortfoy({
    motorRegistrations: `
      var dynamicKey = args.Length > 0 ? "a" : "b";
      builder.Services.AddKeyedScoped<IMotor, AMotoru>(dynamicKey);`,
  });
  assertRepoChainHigh(res.index, 'pozisyonlar', 0.92);
  assertRepoChainHigh(res.detay, 'pozisyonlar', 0.92);
  assertBackendLow(res.bono, 0.65);
});

test('cov33 negative 4: [ServiceKey] constructor parameter marks controller unverified and lowers all controller chains to 0.65', () => {
  const res = runPortfoy({
    controllerCtorPrefix: '[ServiceKey] string serviceKey, ',
  });
  assertBackendLow(res.index, 0.65);
  assertBackendLow(res.detay, 0.65);
  assertBackendLow(res.bono, 0.65);
});

test('cov33 negative 5: [ActivatorUtilitiesConstructor] with multiple constructors marks controller unverified and lowers all chains to 0.65', () => {
  const res = runPortfoy({
    extraControllerCtors: '[ActivatorUtilitiesConstructor] public PortfoyController(IXRepository<Pozisyon> repo) { _repo = repo; _motor = null!; }',
  });
  assertBackendLow(res.index, 0.65);
  assertBackendLow(res.detay, 0.65);
  assertBackendLow(res.bono, 0.65);
});

test('cov33 negative 6: unregistered dependency on keyed implementation constructor lowers only motor chain to 0.65 while repo stays 0.92', () => {
  const res = runPortfoy({
    aMotorCtor: 'public AMotoru(IYDeposu depo, IMissingService missing) { _depo = depo; }',
    extraTypes: 'public interface IMissingService {}',
  });
  assertRepoChainHigh(res.index, 'pozisyonlar', 0.92);
  assertRepoChainHigh(res.detay, 'pozisyonlar', 0.92);
  assertBackendLow(res.bono, 0.65);
  assert.equal(res.bono.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
});

test('cov33 negative 7: missing AddDbContext when DbContext is expected in dependency chains lowers both repo and motor chains to 0.65', () => {
  const res = runPortfoy({ addDbContext: false });
  assertBackendLow(res.index, 0.65);
  assertBackendLow(res.detay, 0.65);
  assertBackendLow(res.bono, 0.65);
});

test('cov33 negative 8: RemoveAll / Replace keyed registration mutation lowers motor chain <= 0.65 while sibling repo stays 0.92', () => {
  for (const mutation of [
    'builder.Services.RemoveAllKeyed<IMotor>("a");',
    'builder.Services.Replace(ServiceDescriptor.KeyedScoped<IMotor, BMotoru>("a"));',
    'builder.Services.RemoveAll<IMotor>();',
  ]) {
    const res = runPortfoy({ extraRegistrations: mutation });
    assertRepoChainHigh(res.index, 'pozisyonlar', 0.92);
    assertRepoChainHigh(res.detay, 'pozisyonlar', 0.92);
    assertBackendLow(res.bono, 0.65);
  }
});
