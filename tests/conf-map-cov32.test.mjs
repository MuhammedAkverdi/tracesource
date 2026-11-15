import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

function baseProject({ extraPackageRefs = '', extraProgramLines = '', extraTypes = '', replaceRepoReg = null } = {}) {
  const csproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.28" />
    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
    <PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="8.0.0" />
    <PackageReference Include="Refit" Version="7.0.0" />
    <PackageReference Include="Refit.HttpClientFactory" Version="7.0.0" />
    ${extraPackageRefs}
  </ItemGroup>
</Project>`;

  const repoRegistration = replaceRepoReg ?? 'builder.Services.AddScoped<IXRepository, XRepository>();';
  const program = `using Microsoft.EntityFrameworkCore;
using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRazorPages();
builder.Services.AddDbContext<XDbContext>(o => o.UseInMemoryDatabase("X"));
${repoRegistration}
builder.Services.AddScoped<IYServisi, YServisi>();
builder.Services.AddRefitClient<IRefitApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri("https://example.com"));
${extraProgramLines}
var app = builder.Build();
app.MapDefaultControllerRoute();
app.MapRazorPages();
app.Run();

public class XEntity { public int Id { get; set; } public string Name { get; set; } = ""; }
public class XDbContext : DbContext {
  public XDbContext(DbContextOptions<XDbContext> options) : base(options) {}
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<XEntity>().ToTable("XTable");
  }
  public DbSet<XEntity> Items { get; set; } = null!;
}
public interface IXRepository { Task<List<XEntity>> GetAllAsync(); }
public class XRepository : IXRepository {
  private readonly XDbContext _ctx;
  public XRepository(XDbContext ctx) { _ctx = ctx; }
  public Task<List<XEntity>> GetAllAsync() => _ctx.Items.ToListAsync();
}
public class AltXRepository : IXRepository {
  private readonly XDbContext _ctx;
  public AltXRepository(XDbContext ctx) { _ctx = ctx; }
  public Task<List<XEntity>> GetAllAsync() => _ctx.Items.ToListAsync();
}
public interface IRefitApi { [Get("/api/ping")] Task<string> PingAsync(); }
public interface IYServisi { Task RunAsync(); }
public class YServisi : IYServisi {
  private readonly IRefitApi _api;
  private readonly System.Data.IDbConnection _conn;
  public YServisi(IRefitApi api, System.Data.IDbConnection conn) { _api = api; _conn = conn; }
  public Task RunAsync() => _api.PingAsync();
}
public class HomeController : Microsoft.AspNetCore.Mvc.Controller {
  private readonly IXRepository _repo;
  public HomeController(IXRepository repo) { _repo = repo; }
  public async Task<Microsoft.AspNetCore.Mvc.IActionResult> Index() {
    var list = await _repo.GetAllAsync();
    return View(list);
  }
}
public class YController : Microsoft.AspNetCore.Mvc.Controller {
  private readonly IYServisi _y;
  public YController(IYServisi y) { _y = y; }
  public async Task<Microsoft.AspNetCore.Mvc.IActionResult> CallY() {
    await _y.RunAsync();
    return Ok();
  }
}
${extraTypes}`;

  const pageCshtml = `@page
@model IndexModel
<form method="post"><button id="btn-save" type="submit">Save</button></form>`;

  const pageCs = `using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
public class IndexModel : PageModel {
  private readonly IXRepository _repo;
  public IndexModel(IXRepository repo) { _repo = repo; }
  public IActionResult OnGet() => Page();
  public async Task<IActionResult> OnPostAsync() {
    await _repo.GetAllAsync();
    return Page();
  }
}`;

  return new Map([
    ['App.csproj', csproj],
    ['Program.cs', program],
    ['Pages/Index.cshtml', pageCshtml],
    ['Pages/Index.cshtml.cs', pageCs],
  ]);
}

function assertHighChain(res, { expectRazorUi = false } = {}) {
  const byKind = Object.fromEntries(res.links.map(l => [l.kind, l]));
  if (expectRazorUi) {
    assert.equal(byKind.UI?.confidence, 0.98, `Expected UI=0.98, got ${JSON.stringify(byKind.UI)}`);
    assert.equal(byKind.WEB_ACTION?.confidence, 0.94, `Expected WEB_ACTION=0.94, got ${JSON.stringify(byKind.WEB_ACTION)}`);
  } else {
    assert.equal(byKind.WEB_ACTION?.confidence, 0.94, `Expected controller WEB_ACTION=0.94, got ${JSON.stringify(res.links)}`);
  }
  for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    assert.equal(byKind[kind]?.confidence, 0.92, `Expected ${kind}=0.92, got ${JSON.stringify(byKind[kind])}`);
    assert.ok(!byKind[kind].reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
    assert.ok(!byKind[kind].reasons.includes('DI_REGISTRATION_BINDING_UNVERIFIED'));
  }
}

test('COV32 R30a positive (a): IDbConnection SqlConnection factory lambda does not pollute XRepository or WEB_ACTION and activates YServisi', () => {
  const withoutFactory = baseProject();
  const withFactory = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;Database=X;Trusted_Connection=True;"));'
  });

  const mapBase = createConfidenceMapper(withoutFactory, { semantic: true });
  const mapFactory = createConfidenceMapper(withFactory, { semantic: true });

  const baseCtrl = mapBase({ id: 'c0', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  const factCtrl = mapFactory({ id: 'c1', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assertHighChain(baseCtrl);
  assertHighChain(factCtrl);

  const factRazor = mapFactory({ id: 'r1', page: '/Index', selector: '#btn-save', interaction: 'click' });
  assertHighChain(factRazor, { expectRazorUi: true });

  // YServisi depends on (IRefitApi, IDbConnection) — with R30a, IDbConnection is resolved so YServisi activates cleanly.
  const yRes = mapFactory({ id: 'y1', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  const yServiceLink = yRes.links.find(l => l.kind === 'SERVICE');
  assert.ok(yServiceLink && yServiceLink.confidence >= 0.9, `Expected SERVICE >= 0.9, got ${JSON.stringify(yRes.links)}`);
});

test('COV32 R30a positive: factory lambda with GetConnectionString, indexer config, and GetRequiredService<T> resolves source and BCL services', () => {
  const sources = baseProject({
    replaceRepoReg: 'builder.Services.AddScoped<IXRepository>(sp => new XRepository(sp.GetRequiredService<XDbContext>()));',
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(sp => new Microsoft.Data.SqlClient.SqlConnection(builder.Configuration.GetConnectionString("Default") ?? "Server=localhost;"));'
  });
  const map = createConfidenceMapper(sources, { semantic: true });
  const ctrl = map({ id: 'c2', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assertHighChain(ctrl);
  const yRes = map({ id: 'y2', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.ok(yRes.links.find(l => l.kind === 'SERVICE')?.confidence >= 0.9);
});

test('COV32 R30b positive (b): cached Microsoft.Data.SqlClient PackageReference preserves UI 0.98, WEB_ACTION 0.94, and XRepository 0.92', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cov32-pos-b-'));
  try {
    const sources = baseProject({
      extraPackageRefs: '<PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6" />',
      extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;Database=X;Trusted_Connection=True;"));'
    });
    mkdirSync(join(tmp, 'Pages'), { recursive: true });
    for (const [rel, text] of sources) writeFileSync(join(tmp, rel), text);

    const metadata = discoverConfMapMetadata(tmp, sources);
    const map = createConfidenceMapper(sources, { semantic: true, metadata });
    const ctrl = map({ id: 'c3', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
    const razor = map({ id: 'r3', page: '/Index', selector: '#btn-save', interaction: 'click' });
    assertHighChain(ctrl);
    assertHighChain(razor, { expectRazorUi: true });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('COV32 R30a fail-closed #1: factory body with ternary or if/else returning two types caps only target contract', () => {
  for (const factoryCode of [
    'builder.Services.AddScoped<IXRepository>(sp => args.Length > 0 ? new XRepository(sp.GetRequiredService<XDbContext>()) : new AltXRepository(sp.GetRequiredService<XDbContext>()));',
    'builder.Services.AddScoped<IXRepository>(sp => { if (args.Length > 0) return new XRepository(sp.GetRequiredService<XDbContext>()); return new AltXRepository(sp.GetRequiredService<XDbContext>()); });'
  ]) {
    const sources = baseProject({
      replaceRepoReg: factoryCode,
      extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;"));'
    });
    const map = createConfidenceMapper(sources, { semantic: true });
    const ctrl = map({ id: 'neg1', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
    const webAction = ctrl.links.find(l => l.kind === 'WEB_ACTION');
    assert.equal(webAction?.confidence, 0.94, 'Controller WEB_ACTION must not be polluted by IXRepository factory ambiguity');
    const repo = ctrl.links.find(l => l.kind === 'REPOSITORY');
    assert.ok(!repo || repo.confidence <= 0.65, `Expected IXRepository to fail closed (<=0.65), got ${JSON.stringify(repo)}`);
    // Unrelated YServisi remains high confidence (R18 contract-scoped isolation).
    const yRes = map({ id: 'neg1-y', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
    assert.ok(yRes.links.find(l => l.kind === 'SERVICE')?.confidence >= 0.9);
  }
});

test('COV32 R30a fail-closed #2: factory using sp.GetService<T>() or unregistered sp.GetRequiredService<T>() fails closed', () => {
  const getServiceSources = baseProject({
    replaceRepoReg: 'builder.Services.AddScoped<IXRepository>(sp => new XRepository(sp.GetService<XDbContext>()!));',
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;"));'
  });
  const mapGetService = createConfidenceMapper(getServiceSources, { semantic: true });
  const r1 = mapGetService({ id: 'neg2a', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assert.equal(r1.links.find(l => l.kind === 'REPOSITORY')?.confidence, 0.65);
  assert.ok(r1.links.find(l => l.kind === 'REPOSITORY')?.reasons.includes('DI_REGISTRATION_BINDING_UNVERIFIED'));

  const unregDepSources = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(sp => { var d = sp.GetRequiredService<IUnregisteredDep>(); return new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;"); });',
    extraTypes: 'public interface IUnregisteredDep {}'
  });
  const mapUnreg = createConfidenceMapper(unregDepSources, { semantic: true });
  const r2 = mapUnreg({ id: 'neg2b', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.equal(r2.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
  // XRepository is still unaffected:
  const r2Home = mapUnreg({ id: 'neg2b-home', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assertHighChain(r2Home);

  // Also test single-expression new XRepository(sp.GetRequiredService<IUnregisteredCtorDep>())
  const unregCtorArgSources = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(sp => new Microsoft.Data.SqlClient.SqlConnection(sp.GetRequiredService<string>()));'
  });
  const mapUnregArg = createConfidenceMapper(unregCtorArgSources, { semantic: true });
  const r3 = mapUnregArg({ id: 'neg2c', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.equal(r3.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
});

test('COV32 R30a fail-closed #3: factory mutating IServiceCollection inside lambda marks project DI unverified', () => {
  const sources = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(sp => { builder.Services.AddScoped<IYServisi, YServisi>(); return new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;"); });'
  });
  const cat = buildConfidenceCatalog(sources, { semantic: true });
  assert.ok(cat.diUnverifiedProjects.includes('.'), 'Expected mutating factory to mark project in diUnverifiedProjects');
  const map = createConfidenceMapper(sources, { semantic: true });
  const ctrl = map({ id: 'neg3', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assert.equal(ctrl.links.find(l => l.kind === 'REPOSITORY')?.confidence, 0.65);
  assert.ok(ctrl.links.find(l => l.kind === 'REPOSITORY')?.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
});

test('COV32 R30a fail-closed #4: factory constructing unknown 3rd-party type fails closed on that contract only', () => {
  const sources = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Acme.CustomDb.AcmeConnection("Server=localhost;"));'
  });
  const map = createConfidenceMapper(sources, { semantic: true });
  const yRes = map({ id: 'neg4-y', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.equal(yRes.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
  const homeRes = map({ id: 'neg4-home', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assertHighChain(homeRes);
});

test('COV32 R30a fail-closed #5: duplicate factories for the same TService fail closed', () => {
  const sources = baseProject({
    replaceRepoReg: `
builder.Services.AddScoped<IXRepository>(sp => new XRepository(sp.GetRequiredService<XDbContext>()));
builder.Services.AddScoped<IXRepository>(sp => new AltXRepository(sp.GetRequiredService<XDbContext>()));`,
    extraProgramLines: `
builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection("Server=A;"));
builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection("Server=B;"));`
  });
  const map = createConfidenceMapper(sources, { semantic: true });
  const ctrl = map({ id: 'neg5-home', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
  assert.equal(ctrl.links.find(l => l.kind === 'REPOSITORY')?.confidence, 0.65);
  assert.ok(ctrl.links.find(l => l.kind === 'REPOSITORY')?.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));

  const yRes = map({ id: 'neg5-y', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.equal(yRes.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
});

test('COV32 R30a fail-closed #6: factory with non-literal / interpolated connection string or mismatched source contract fails closed', () => {
  const interpSources = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection($"Server={args.Length};"));'
  });
  const mapInterp = createConfidenceMapper(interpSources, { semantic: true });
  const yRes = mapInterp({ id: 'neg6a', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.equal(yRes.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);

  const mismatchSources = baseProject({
    extraProgramLines: 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new NonImplementingRepo());',
    extraTypes: 'public class NonImplementingRepo { public NonImplementingRepo() {} }'
  });
  const mapMismatch = createConfidenceMapper(mismatchSources, { semantic: true });
  const yRes2 = mapMismatch({ id: 'neg6b', page: '/Y/CallY', selector: 'GET /Y/CallY', interaction: 'request' });
  assert.equal(yRes2.links.find(l => l.kind === 'SERVICE')?.confidence, 0.65);
});

test('COV32 R30b fail-closed #7: partial semantic model with real target conflict keeps semantic result without upgrade', () => {
  // When a loaded NuGet binary resolves an overload or sees an ambiguous/conflicting call,
  // R30b must NOT overwrite the semantic target or upgrade from an unrestored syntax target.
  const tmp = mkdtempSync(join(tmpdir(), 'cov32-neg7-'));
  try {
    const sources = baseProject({
      extraPackageRefs: '<PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6" />',
      extraProgramLines: 'builder.Services.AddScoped<OverloadService>();',
      extraTypes: `
public class OverloadService {
  public void Process(Microsoft.Data.SqlClient.SqlConnection conn) {}
  public void Process(string conn) {}
}
public class ConflictController : Microsoft.AspNetCore.Mvc.Controller {
  private readonly OverloadService _svc;
  public ConflictController(OverloadService svc) { _svc = svc; }
  public Microsoft.AspNetCore.Mvc.IActionResult Run() {
    _svc.Process(null!);
    return Ok();
  }
}`
    });
    mkdirSync(join(tmp, 'Pages'), { recursive: true });
    for (const [rel, text] of sources) writeFileSync(join(tmp, rel), text);
    const metadata = discoverConfMapMetadata(tmp, sources);
    const map = createConfidenceMapper(sources, { semantic: true, metadata });
    const res = map({ id: 'neg7', page: '/Conflict/Run', selector: 'GET /Conflict/Run', interaction: 'request' });
    // _svc.Process(null!) is ambiguous between Process(SqlConnection) and Process(string) when SqlConnection is resolved!
    assert.ok(res.chainConfidence <= 0.65, `Expected ambiguous overload to stay <= 0.65, got ${JSON.stringify(res.links)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('COV32 R30b fail-closed #8: partial semantic model with missing method (BACKEND_METHOD_UNRESOLVED) stays unresolved', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cov32-neg8-'));
  try {
    const sources = baseProject({
      extraPackageRefs: '<PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6" />'
    });
    sources.set('Program.cs', sources.get('Program.cs').replace('await _repo.GetAllAsync();', 'await _repo.NonExistentMethodAsync();'));
    mkdirSync(join(tmp, 'Pages'), { recursive: true });
    for (const [rel, text] of sources) writeFileSync(join(tmp, rel), text);
    const metadata = discoverConfMapMetadata(tmp, sources);
    const map = createConfidenceMapper(sources, { semantic: true, metadata });
    const res = map({ id: 'neg8', page: '/Home/Index', selector: 'GET /Home/Index', interaction: 'request' });
    const unresolved = res.links.find(l => l.kind === 'UNRESOLVED' || l.reasons?.includes('BACKEND_METHOD_UNRESOLVED'));
    assert.ok(unresolved, `Expected BACKEND_METHOD_UNRESOLVED, got ${JSON.stringify(res.links)}`);
    assert.ok(res.chainConfidence <= 0.65);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('COV32 R30b fail-closed #9: partial semantic model resolving to different overload line than syntax fallback keeps semantic target', () => {
  // Overload 1 takes IDbConnection (line A), Overload 2 takes SqlConnection (line B).
  // With Microsoft.Data.SqlClient loaded, calling Handle(new SqlConnection(...)) resolves semantically to Overload 2.
  const tmp = mkdtempSync(join(tmpdir(), 'cov32-neg9-'));
  try {
    const sources = baseProject({
      extraPackageRefs: '<PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6" />',
      extraProgramLines: 'builder.Services.AddScoped<IOverloadTarget, OverloadTarget>();',
      extraTypes: `
public interface IOverloadTarget {
  void Handle(System.Data.IDbConnection conn);
  void Handle(Microsoft.Data.SqlClient.SqlConnection conn);
}
public class OverloadTarget : IOverloadTarget {
  public void Handle(System.Data.IDbConnection conn) {}
  public void Handle(Microsoft.Data.SqlClient.SqlConnection conn) {}
}
public class OverloadController : Microsoft.AspNetCore.Mvc.Controller {
  private readonly IOverloadTarget _target;
  public OverloadController(IOverloadTarget target) { _target = target; }
  public Microsoft.AspNetCore.Mvc.IActionResult Go() {
    _target.Handle(new Microsoft.Data.SqlClient.SqlConnection("Server=localhost;"));
    return Ok();
  }
}`
    });
    mkdirSync(join(tmp, 'Pages'), { recursive: true });
    for (const [rel, text] of sources) writeFileSync(join(tmp, rel), text);
    const metadata = discoverConfMapMetadata(tmp, sources);
    const map = createConfidenceMapper(sources, { semantic: true, metadata });
    const res = map({ id: 'neg9', page: '/Overload/Go', selector: 'GET /Overload/Go', interaction: 'request' });
    const svc = res.links.find(l => l.kind === 'SERVICE');
    assert.ok(svc, `Expected SERVICE link, got ${JSON.stringify(res.links)}`);
    assert.match(svc.symbol, /SqlConnection/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

