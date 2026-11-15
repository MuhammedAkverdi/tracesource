import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { runCachedEngineSync, compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { buildEfModel } from '../scripts/conf-efmodel/index.mjs';
import { diTokens } from '../packages/csharp-dotnet-adapter/src/confidence-di.js';
import { sourceContextRecipes } from '../packages/csharp-dotnet-adapter/src/confidence-di-source-context.js';

const refit = '<PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/>';
const ef = '<PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="8.0.8"/>';
const http = '<PackageReference Include="Microsoft.Extensions.Http" Version="8.0.0"/>';
const configuration = 'c=>c.BaseAddress=new Uri("http://localhost:5200")';
const emptyPackages = mkdtempSync(join(tmpdir(), 'trace-cov22-empty-nuget-'));
const metadataRoot = mkdtempSync(join(tmpdir(), 'trace-cov22-metadata-'));
const packageSource = process.env.TRACE_COV22_PACKAGE_ROOT || process.env.NUGET_PACKAGES || join(process.env.USERPROFILE, '.nuget/packages');
const efAssemblies = ['Microsoft.EntityFrameworkCore', 'Microsoft.EntityFrameworkCore.Abstractions', 'Microsoft.EntityFrameworkCore.Relational', 'Microsoft.EntityFrameworkCore.SqlServer'];
const cachedEfVersion = ['8.0.8', '9.0.9'].find(v => efAssemblies.every(name => existsSync(join(packageSource, name.toLowerCase(), v, 'lib/net8.0/' + name + '.dll'))));
// Keep the fixture's package state exact: only EF binaries are present, while
// Dapper/SqlClient remain unrestored. Never alter the user's NuGet cache.
const cachedPackages = mkdtempSync(join(tmpdir(), 'trace-cov22-cached-nuget-'));
if (cachedEfVersion) for (const name of efAssemblies) {
  const path = join(name.toLowerCase(), cachedEfVersion, 'lib/net8.0', name + '.dll');
  mkdirSync(join(cachedPackages, name.toLowerCase(), cachedEfVersion, 'lib/net8.0'), { recursive: true });
  copyFileSync(join(packageSource, path), join(cachedPackages, path));
}

function run({ setup = '', packages = refit + ef + http, extra = '', constructors = '', input = 'IStore', topLevel = false, packageCache = false, setupFirst = false, targetFramework = 'net8.0', additionalSources = [], routes = 'app.MapControllers();', withEfModel = false, entryType = 'ProbeController', entryMethod = 'Read', sourceUsings = '', knownApiBlocked = [] } = {}) {
  const registrations = 'builder.Services.AddScoped<IStore,Store>();builder.Services.AddScoped<IProbeRepository,ProbeRepository>();';
  const body = `var builder=WebApplication.CreateBuilder(args);${setupFirst ? setup + registrations : registrations + setup}var app=builder.Build();${routes}`;
  const sources = new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${targetFramework}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${packages}</ItemGroup></Project>`],
    ['App/Program.cs', `${sourceUsings}using System;using System.Net.Http;using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;${packages.includes('Refit') ? 'using Refit;' : ''}${packages.includes('EntityFrameworkCore') ? 'using Microsoft.EntityFrameworkCore;' : ''}${topLevel ? body : `public class Program{public static void Main(string[] args){${body}}}`}`],
    ['App/Types.cs', `${sourceUsings}using System;using System.Net.Http;using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;
public interface IStore{object Read();}public class Store:IStore{${constructors}public object Read()=>null;}
public interface IProbeRepository{object Read();}public class ProbeRepository:IProbeRepository{public object Read()=>null;}
public interface IApi{object Read();}public class Api:IApi{public Api(HttpClient client){}public object Read()=>null;}
public class ProbeController:Controller{private readonly ${input} store;public ProbeController(${input} value){store=value;}[HttpGet]public object Read()=>store.Read();}
${extra}`],
    ...additionalSources,
  ]);
  const previous = process.env.NUGET_PACKAGES;
  let metadata;
  try {
    process.env.NUGET_PACKAGES = packageCache ? cachedPackages : emptyPackages;
    metadata = discoverConfMapMetadata(metadataRoot, sources);
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
  }
  assert.deepEqual(readdirSync(emptyPackages), []);
  if (packageCache) {
    for (const name of ['Microsoft.EntityFrameworkCore.dll', 'Microsoft.EntityFrameworkCore.SqlServer.dll']) {
      assert.ok(metadata.semanticBinaries.some(b => b.file.endsWith('/' + name)), 'cached binary missing: ' + name);
    }
  } else assert.ok(metadata.semanticBinaries.every(b => !/Refit|EntityFrameworkCore/i.test(b.file)));
  const catalog = buildConfidenceCatalog(sources, { semantic: true, binaries: metadata.semanticBinaries, knownApiBlocked });
  const type = catalog.types.find(t => t.name === entryType), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]),
    efModel: withEfModel ? buildEfModel(sources, { binaries: metadata.semanticBinaries }) : undefined })
    ({ type, method: type.methods.find(m => m.name === entryMethod), verb: 'GET' }, links, { controller: true });
  return { catalog, sources, metadata, allLinks: links, links: links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind)) };
}
const high = r => {
  assert.ok(r.links.length && r.links.every(l => l.confidence >= .92), JSON.stringify(r.links));
  assert.deepEqual(r.catalog.diUnverifiedProjects, []);
};
const low = r => assert.ok(r.links.length && r.links.every(l => l.confidence < .9), JSON.stringify(r.links));

const targetPackages = '<PackageReference Include="Dapper" Version="2.1.28"/><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="8.0.0"/><PackageReference Include="Refit" Version="7.0.0"/><PackageReference Include="Refit.HttpClientFactory" Version="7.0.0"/>';
const targetSetup = 'builder.Services.AddControllersWithViews();builder.Services.AddRazorPages();builder.Services.AddDbContext<XDbContext>(options=>options.UseInMemoryDatabase("XDb"));builder.Services.AddScoped<IXRepository,XRepository>();builder.Services.AddScoped<IXServisi,XServisi>();builder.Services.AddRefitClient<IXApi>().ConfigureHttpClient(c=>c.BaseAddress=new Uri("http://localhost:5200"));';
const targetRoutes = 'app.MapRazorPages();app.MapControllerRoute(name:"areas",pattern:"{area:exists}/{controller=Home}/{action=Index}/{id?}");app.MapControllerRoute(name:"default",pattern:"{controller=Home}/{action=Index}/{id?}");app.Run();';
const targetSources = [
  ['App/Data.cs', `using System.Collections.Generic;using System.Data;using Dapper;using Microsoft.EntityFrameworkCore;
public class XEntity{public int Id{get;set;}}public class XDbContext:DbContext{public XDbContext(DbContextOptions<XDbContext> options):base(options){}public DbSet<XEntity> Entities{get;set;}protected override void OnModelCreating(ModelBuilder modelBuilder){modelBuilder.Entity<XEntity>().ToTable("XEntities");}}
public interface IXRepository{object Read();}public class XRepository:IXRepository{private readonly XDbContext db;public XRepository(XDbContext db){this.db=db;}public object Read()=>db.Entities.ToListAsync();public object Query(IDbConnection connection)=>connection.Query<XEntity>("SELECT Id FROM XEntities");}
public interface IXServisi{object Read();}public class XServisi:IXServisi{private readonly IXRepository repo;public XServisi(IXRepository repo){this.repo=repo;}public object Read()=>repo.Read();}public interface IXApi{object Read();}`],
  ['App/Areas/Backoffice/Controllers/XController.cs', 'using Microsoft.AspNetCore.Mvc;[Area("Backoffice")]public class XController:Controller{private readonly IXRepository repo;public XController(IXRepository repo){this.repo=repo;}public object Index()=>repo.Read();}'],
  ['App/Pages/X.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages;public class XModel:PageModel{private readonly IXServisi service;public XModel(IXServisi service){this.service=service;}public void OnGet(){service.Read();}}'],
];
const runTarget = options => run({ setup: targetSetup, packages: targetPackages, topLevel: true, setupFirst: true, routes: targetRoutes, additionalSources: targetSources, input: 'IXRepository', ...options });
const detailedSources = [
  ['App/Data.cs', `using System.Collections.Generic;using System.Threading.Tasks;using Microsoft.EntityFrameworkCore;
public class XEntity{public int Id{get;set;}}public class XDbContext:DbContext{public XDbContext(DbContextOptions<XDbContext> options):base(options){}public DbSet<XEntity> Items{get;set;}protected override void OnModelCreating(ModelBuilder modelBuilder){modelBuilder.Entity<XEntity>().ToTable("XItems");}}
public interface IXRepository{Task<List<XEntity>> Read();}public class XRepository:IXRepository{private readonly XDbContext _context;public XRepository(XDbContext context){_context=context;}public async Task<List<XEntity>> Read(){return await _context.Items.ToListAsync();}}`],
  ['App/Services/XServisi.cs', 'using Dapper;public interface IXServisi{object Read();}public class XServisi:IXServisi{public object Read(){var parameters=new DynamicParameters();return parameters;}}'],
  ['App/Services/IXApi.cs', 'using Refit;using System.Threading.Tasks;public interface IXApi{[Get("/items")]Task<string> Read();}'],
  ['App/Areas/Backoffice/Controllers/XController.cs', 'using Microsoft.AspNetCore.Mvc;[Area("Backoffice")]public class XController:Controller{private readonly IXRepository repo;private readonly IXServisi service;public XController(IXRepository repo,IXServisi service){this.repo=repo;this.service=service;}public object Index()=>repo.Read();}'],
  ['App/Areas/Other/Controllers/OtherController.cs', 'using Microsoft.AspNetCore.Mvc;[Area("Other")]public class OtherController:Controller{public IActionResult Index()=>View();}'],
  ['App/Pages/X.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages;public class XModel:PageModel{private readonly IXRepository repo;public XModel(IXRepository repo){this.repo=repo;}public object OnGet()=>repo.Read();}'],
];
for (const [entryType, entryMethod] of [['ProbeController', 'Read'], ['XController', 'Index'], ['XModel', 'OnGet']]) {
  test('cov22 fix3 detailed unrestored composition ' + entryType, () => {
    const result = runTarget({ additionalSources: detailedSources, entryType, entryMethod, withEfModel: true });
    high(result);
    for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) assert.ok(result.allLinks.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(result.allLinks));
  });
}
const namespacedSources = detailedSources.flatMap(([file, source]) => {
  if (file === 'App/Data.cs') {
    const split = source.indexOf('public interface IXRepository');
    return [['App/Data/XDbContext.cs', 'using System.Collections.Generic;using Microsoft.EntityFrameworkCore;namespace Sample.Data;' + source.slice(source.indexOf('public class XEntity'), split)],
      ['App/Repositories/XRepository.cs', 'using System.Collections.Generic;using System.Threading.Tasks;using Microsoft.EntityFrameworkCore;using Sample.Data;namespace Sample.Repositories;' + source.slice(split)]];
  }
  const space = file.includes('/Services/') ? 'Sample.Services' : file.includes('/Pages/') ? 'Sample.Pages' : 'Sample.Areas.Controllers';
  return [[file, 'using Sample.Repositories;using Sample.Services;namespace ' + space + ';' + source]];
});
const fix5CachedPackages = targetPackages.replaceAll('Version="8.0.0"', `Version="${cachedEfVersion}"`) + `<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="${cachedEfVersion}"/>`;
const fix5CachedOptions = { packageCache: true, packages: fix5CachedPackages,
  targetFramework: cachedEfVersion?.startsWith('9.') ? 'net9.0' : 'net8.0' };
const fix5Usings = 'using System.Data;using Sample.Data;using Sample.Repositories;using Sample.Services;';
const fix6Sources = member => namespacedSources.map(([file, source]) => [file,
  file === 'App/Data/XDbContext.cs' ? source.replace('public DbSet<XEntity> Items{get;set;}', member) : source]);
test('int4 cov22 Razor OnPost uses Deposu repository role with bounded Set getter', () => {
  const result = run({ packages: ef, topLevel: true, withEfModel: true,
    setup: 'builder.Services.AddRazorPages();builder.Services.AddDbContext<XDbContext>(o=>o.UseInMemoryDatabase("fixture"));builder.Services.AddScoped<XDeposu>();',
    routes: 'app.MapRazorPages();', entryType: 'EkleModel', entryMethod: 'OnPost',
    sourceUsings: 'using Sample.Data;using Sample.Data.Repositories;',
    additionalSources: [
      ['App/Data/XDbContext.cs', 'using Microsoft.EntityFrameworkCore;namespace Sample.Data;public class XEntity{public int Id{get;set;}}public class XDbContext:DbContext{public XDbContext(DbContextOptions<XDbContext> options):base(options){}public DbSet<XEntity> Items=>Set<XEntity>();protected override void OnModelCreating(ModelBuilder modelBuilder){modelBuilder.Entity<XEntity>().ToTable("XItems");}}'],
      ['App/Data/Repositories/XDeposu.cs', 'using Microsoft.EntityFrameworkCore;using Sample.Data;namespace Sample.Data.Repositories;public class XDeposu{private readonly XDbContext db;public XDeposu(XDbContext db){this.db=db;}public object Ekle(){var value=new XEntity();db.Items.Add(value);db.SaveChanges();return null;}}'],
      ['App/Pages/Ekle.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages;using Sample.Data.Repositories;public class EkleModel:PageModel{private readonly XDeposu depo;public EkleModel(XDeposu depo){this.depo=depo;}public object OnPost()=>depo.Ekle();}'],
    ] });
  assert.ok(!result.allLinks.some(l => l.kind === 'SERVICE' && l.symbol?.includes('XDeposu')), JSON.stringify(result.allLinks));
  for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const links = result.allLinks.filter(l => l.kind === kind);
    assert.ok(links.length && links.every(l => l.confidence === .92), JSON.stringify({ kind, links, allLinks: result.allLinks }));
  }
});
for (const argument of ['"fixture"', 'builder.Configuration.GetConnectionString("Db")', 'builder.Configuration["Db"]']) {
  test('int4 cov22 preserves bounded provider block: ' + argument, () => {
    const result = runTarget({ additionalSources: fix6Sources('public DbSet<XEntity> Items => Set<XEntity>();'),
      sourceUsings: fix5Usings, withEfModel: true,
      setup: targetSetup.replace('options=>options.UseInMemoryDatabase("XDb")', `options=>{options.UseInMemoryDatabase(${argument});}`) });
    high(result);
    for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
      assert.ok(result.allLinks.some(l => l.kind === kind && l.confidence === .92), JSON.stringify(result.allLinks));
    }
  });
}
for (const member of ['public DbSet<XEntity> Items => Set<XEntity>();',
  'public DbSet<XEntity> Items { get; set; } = null!;',
  'public DbSet<XEntity> Items { get; set; } = default!;']) {
  test('cov22 fix6 simple context activation: ' + member, () => {
    const additionalSources = fix6Sources(member).map(([file, source]) => [file, source.replace(
      'protected override void OnModelCreating(ModelBuilder modelBuilder){modelBuilder.Entity<XEntity>().ToTable("XItems");}', '')]);
    const result = runTarget({ additionalSources, sourceUsings: fix5Usings });
    high(result);
    assert.equal(result.catalog.registrations.find(r => r.contract === 'Sample.Repositories.IXRepository').activationStatus, 'RESOLVED');
  });
}
for (const packageCache of [false, true]) for (const member of [
  'public DbSet<XEntity> Items => Set<XEntity>();',
  'public DbSet<XEntity> Items { get; set; } = null!;',
  'public DbSet<XEntity> Items { get; set; } = default!;',
  'public DbSet<Sample.Data.XEntity> Items => Set<Sample.Data.XEntity>();',
]) test(`cov22 fix6 bounded DbSet activates ${packageCache ? 'repository with partial EF metadata' : 'complete source repository chain'}: ${member}`, () => {
  assert.ok(!packageCache || cachedEfVersion, 'read-only EF cache required');
  const result = runTarget({ additionalSources: fix6Sources(member), sourceUsings: fix5Usings,
    ...(packageCache ? fix5CachedOptions : {}), withEfModel: true });
  high(result);
  assert.equal(result.catalog.registrations.find(r => r.contract === 'Sample.Repositories.IXRepository').activationStatus, 'RESOLVED');
  // Partial EF metadata must prove DI activation; it does not replace the
  // separate EF method/effects proof. The source-only fixture proves all links.
  for (const kind of packageCache ? ['REPOSITORY'] : ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const links = result.allLinks.filter(l => l.kind === kind);
    assert.ok(links.length && links.every(l => l.confidence === .92), JSON.stringify({ kind, links }));
  }
});
for (const [name, member] of [
  ['different entity', 'public DbSet<XEntity> Items => Set<OtherEntity>();'],
  ['different type tokens', 'public DbSet<XEntity> Items => Set<Sample.Data.XEntity>();'],
  ['coalescing expression', 'public DbSet<XEntity> Items => _set ?? Set<XEntity>();'],
  ['custom factory', 'public DbSet<XEntity> Items => CreateSet();'],
  ['shadowed Set method', 'public DbSet<XEntity> Items => Set<XEntity>(); public DbSet<T> Set<T>() => Other();'],
  ['new initializer', 'public DbSet<XEntity> Items { get; set; } = new DbSet<XEntity>();'],
  ['call initializer', 'public DbSet<XEntity> Items { get; set; } = Other();'],
  ['static expression', 'public static DbSet<XEntity> Items => Set<XEntity>();'],
  ['static initializer', 'public static DbSet<XEntity> Items { get; set; } = null!;'],
  ['private expression with other member', 'private DbSet<XEntity> Items => Set<XEntity>(); public int Value { get; set; }'],
  ['protected expression with other member', 'protected DbSet<XEntity> Items => Set<XEntity>(); public int Value { get; set; }'],
  ['chained expression', 'public DbSet<XEntity> Items => Set<XEntity>().Where(x => true);'],
  ['getter expression', 'public DbSet<XEntity> Items { get => Set<XEntity>(); }'],
  ['null without suppression', 'public DbSet<XEntity> Items { get; set; } = null;'],
  ['extra initializer expression', 'public DbSet<XEntity> Items { get; set; } = default! ?? Other();'],
]) test('cov22 fix6 DbSet fails closed: ' + name, () => {
  const result = runTarget({ additionalSources: fix6Sources(member), sourceUsings: fix5Usings, withEfModel: true });
  low(result);
  assert.ok(result.allLinks.filter(l => ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind))
    .every(l => l.confidence < .9), JSON.stringify(result.allLinks));
});
test('cov22 fix6 unregistered IDbConnection still blocks Refit service', () => {
  const additionalSources = fix6Sources('public DbSet<XEntity> Items => Set<XEntity>();').map(([file, source]) =>
    [file, file === 'App/Services/XServisi.cs' ? source.replace('public object Read()',
      'public XServisi(IXApi api, System.Data.IDbConnection conn){}public object Read()') : source]);
  const result = runTarget({ additionalSources, sourceUsings: fix5Usings, input: 'IXServisi' });
  low(result);
  assert.notEqual(result.catalog.registrations.find(r => r.contract === 'Sample.Services.IXServisi').activationStatus, 'RESOLVED');
  assert.equal(result.catalog.registrations.find(r => r.contract === 'Sample.Repositories.IXRepository').activationStatus, 'RESOLVED');
});
for (const packageCache of [false, true]) for (const dependency of ['IConfiguration', 'ILogger<XServisi>', 'IOptions<Settings>']) {
  test(`cov22 fix5 unavailable composition activates context and ${dependency}, cached EF=${packageCache}`, () => {
    const additionalSources = namespacedSources.map(([file, source]) => [file, file === 'App/Services/XServisi.cs'
      ? `using Dapper;using Microsoft.Extensions.Configuration;using Microsoft.Extensions.Logging;using Microsoft.Extensions.Options;namespace Sample.Services;
public class Settings{}public interface IXServisi{object Read();}public class XServisi:IXServisi{private readonly ${dependency} dependency;public XServisi(${dependency} dependency){this.dependency=dependency;}public object Read(){var parameters=new DynamicParameters();return parameters;}}`
      : source]);
    assert.ok(!packageCache || cachedEfVersion, 'read-only EF cache required');
    const result = runTarget({ additionalSources, ...(packageCache ? fix5CachedOptions : {}),
      entryType: 'XController', entryMethod: 'Index', withEfModel: true,
      sourceUsings: fix5Usings });
    const registrations = result.catalog.registrations.filter(r => r.file === 'App/Program.cs');
    assert.ok(registrations.every(r => r.semantic?.status === 'UNAVAILABLE'));
    const contexts = sourceContextRecipes(result.catalog, result.sources,
      new Map([...result.sources].filter(([file]) => file.endsWith('.cs')).map(([file, text]) => [file, diTokens(text)])),
      file => file.split('/')[0], false);
    assert.equal(contexts.length, 1, JSON.stringify({ contexts, projects: result.catalog.semanticProjects,
      context: result.catalog.types.find(t => t.name === 'XDbContext') }));
    for (const contract of ['Sample.Repositories.IXRepository', 'Sample.Services.IXServisi']) {
      const registration = registrations.find(r => r.contract === contract);
      assert.equal(registration.activationStatus, 'RESOLVED', JSON.stringify({ contract, registration }));
      assert.equal(registration.mutationUnverified, false);
    }
    high(result);
  });
}
for (const [name, options] of [
  ['rejected metadata without loaded core', { packageCache: false, packages: targetPackages, knownApiBlocked: ['microsoft.entityframeworkcore'] }],
  ['missing provider reference', { packages: fix5CachedPackages.replace(/<PackageReference Include="Microsoft.EntityFrameworkCore.InMemory"[^>]+\/>/, '') }],
  ['duplicate context', { setup: targetSetup + 'builder.Services.AddDbContext<XDbContext>(o=>o.UseInMemoryDatabase("other"));' }],
  ['captured mutation', { setup: targetSetup.replace('options=>options.UseInMemoryDatabase("XDb")', 'options=>{builder.Services.Clear();options.UseInMemoryDatabase("XDb");}') }],
  ['context initializer', { additionalSources: namespacedSources.map(([f,s]) => [f,s.replace('XDbContext:DbContext{', 'XDbContext:DbContext{private int failure=int.Parse("invalid");')]) }],
  ['SQL literal context initializer', { setup: targetSetup.replace('UseInMemoryDatabase', 'UseSqlServer'), additionalSources: namespacedSources.map(([f,s]) => [f,s.replace('XDbContext:DbContext{', 'XDbContext:DbContext{private int failure=int.Parse("invalid");')]) }],
  ['singleton context capture', { setup: targetSetup.replace('AddScoped<IXRepository,XRepository>', 'AddSingleton<IXRepository,XRepository>') }],
]) test('cov22 fix5 partial metadata fails closed ' + name, () => low(runTarget({
  ...fix5CachedOptions, additionalSources: namespacedSources, sourceUsings: fix5Usings,
  entryType: 'XController', entryMethod: 'Index', ...options })));
for (const dependency of ['System.Data.IDbConnection', 'string', 'Dapper.DynamicParameters']) {
  test('cov22 fix5 unregistered or opaque service dependency stays capped ' + dependency, () => {
    const result = runTarget({ input: 'IXServisi', additionalSources: namespacedSources.map(([file, source]) =>
      [file, file === 'App/Services/XServisi.cs' ? source.replace('public object Read()', `public XServisi(${dependency} dependency){}public object Read()`) : source]),
      sourceUsings: fix5Usings });
    low(result);
    assert.notEqual(result.catalog.registrations.find(r => r.contract === 'Sample.Services.IXServisi').activationStatus, 'RESOLVED');
  });
}
test('cov22 fix4 real Roslyn marks every top-level DI invocation UNAVAILABLE', () => {
  const result = runTarget({ additionalSources: namespacedSources,
    sourceUsings: 'using System.Data;using Sample.Data;using Sample.Repositories;using Sample.Services;' });
  const toolchain = locateDotnetSdk();
  const tool = compileWithDotnetSdk(fileURLToPath(new URL('../packages/csharp-dotnet-adapter/src/ConfidenceSemantics.cs', import.meta.url)), { toolchain });
  const references = dir => readdirSync(dir).filter(f => f.endsWith('.dll')).map(f => join(dir, f));
  const semantics = JSON.parse(runCachedEngineSync(tool.executable, [], {
    input: JSON.stringify({ sources: [...result.sources].filter(([p]) => p.endsWith('.cs')).map(([path,text]) => ({path,text})),
      projects: [...result.sources].filter(([p]) => p.endsWith('.csproj')).map(([path,text]) => ({path,text})),
      binaries: result.metadata.semanticBinaries, references: references(toolchain.facadeDir),
      aspNetReferences: references(toolchain.aspNetCoreReferenceDir), framework: toolchain.targetFramework,
      referenceSets: confidenceReferenceSets(toolchain), configurationFiles: [] }),
    encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe','pipe','pipe'] }));
  const program = result.sources.get('App/Program.cs');
  const calls = semantics.calls.filter(c => c.file === 'App/Program.cs' && program.slice(c.column, c.column + c.spanLength).startsWith('builder.Services.'));
  assert.ok(calls.length >= 8);
  assert.ok(calls.every(c => c.status === 'UNAVAILABLE' && c.framework === false && c.activationRoot === true && c.target === null));
  high(result);
});
for (const [provider, packageName] of [['InMemoryDatabase', 'Microsoft.EntityFrameworkCore.InMemory'], ['SqlServer', 'Microsoft.EntityFrameworkCore.SqlServer'], ['Npgsql', 'Npgsql.EntityFrameworkCore.PostgreSQL']]) {
  for (const argument of ['"fixture"', 'builder.Configuration.GetConnectionString("Db")', '"fixture);value"']) {
    test(`cov22 fix4 unavailable top-level DI ${provider} ${argument}`, () => {
      const result = runTarget({ additionalSources: namespacedSources, entryType: 'XController', entryMethod: 'Index',
        sourceUsings: 'using System.Data;using Sample.Data;using Sample.Repositories;using Sample.Services;',
        setup: targetSetup.replace('options.UseInMemoryDatabase("XDb")', `options.Use${provider}(${argument})`),
        packages: targetPackages.replace('Microsoft.EntityFrameworkCore.InMemory', packageName), withEfModel: true });
      // This is the unrestored top-level path, not a resolved Main call.
      const registrations = result.catalog.registrations.filter(r => r.file === 'App/Program.cs');
      assert.ok(registrations.length >= 4);
      assert.ok(registrations.every(r => r.semantic?.status === 'UNAVAILABLE'));
      assert.equal(result.catalog.hasEfBinary, false);
      const repository = registrations.find(r => r.contract === 'Sample.Repositories.IXRepository');
      assert.equal(repository.mutationUnverified, false);
      assert.equal(repository.activationStatus, 'RESOLVED');
      high(result);
      for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) assert.ok(result.allLinks.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(result.allLinks));
    });
  }
}
for (const configuration of ['options.UseInMemoryDatabase("XDb")', 'options.UseInMemoryDatabase(builder.Configuration.GetConnectionString("Db"))']) {
  test('cov22 fix4 opaque repository options construction stays capped ' + configuration, () => {
    const result = runTarget({ additionalSources: namespacedSources.map(([f,s]) => [f,s.replace('XRepository(XDbContext context)', 'XRepository(XDbContext context,DbContextOptions<XDbContext> options,DbContextOptions untyped)')]),
      sourceUsings: 'using System.Data;using Sample.Data;using Sample.Repositories;using Sample.Services;', setup: targetSetup.replace('options.UseInMemoryDatabase("XDb")', configuration) });
    low(result);
    const repository = result.catalog.registrations.find(r => r.contract === 'Sample.Repositories.IXRepository');
    assert.equal(repository.semantic.status, 'UNAVAILABLE');
    assert.equal(repository.activationStatus, 'UNKNOWN');
    assert.equal(repository.mutationUnverified, true);
  });
}
for (const [name, options] of [
  ['no EF package references', { packages: targetPackages.replace(/<PackageReference Include="Microsoft.EntityFrameworkCore[^>]+\/>/g, '') }],
  ['services mutation', { setup: targetSetup.replace('options=>options.UseInMemoryDatabase("XDb")', 'options=>{builder.Services.Clear();options.UseInMemoryDatabase("XDb");}') }],
  ['configuration receiver alias', { setup: 'var other=builder;' + targetSetup.replace('options.UseInMemoryDatabase("XDb")', 'options.UseSqlServer(other.Configuration.GetConnectionString("Db"))'), packages: targetPackages.replace('InMemory', 'SqlServer') }],
  ['Npgsql wrong provider reference', { setup: targetSetup.replace('UseInMemoryDatabase', 'UseNpgsql') }],
  ['Npgsql duplicate registration', { setup: targetSetup.replace('UseInMemoryDatabase', 'UseNpgsql') + 'builder.Services.AddDbContext<XDbContext>(o=>o.UseNpgsql("other"));', packages: targetPackages.replace('Microsoft.EntityFrameworkCore.InMemory', 'Npgsql.EntityFrameworkCore.PostgreSQL') }],
  ['Npgsql mixed factory registration', { setup: targetSetup.replace('UseInMemoryDatabase', 'UseNpgsql') + 'builder.Services.AddDbContextFactory<XDbContext>(o=>o.UseNpgsql("other"));', packages: targetPackages.replace('Microsoft.EntityFrameworkCore.InMemory', 'Npgsql.EntityFrameworkCore.PostgreSQL') }],
  ['Npgsql local provider extension', { setup: targetSetup.replace('UseInMemoryDatabase', 'UseNpgsql'), packages: targetPackages.replace('Microsoft.EntityFrameworkCore.InMemory', 'Npgsql.EntityFrameworkCore.PostgreSQL'), extra: 'public static class Local{public static Microsoft.EntityFrameworkCore.DbContextOptionsBuilder UseNpgsql(this Microsoft.EntityFrameworkCore.DbContextOptionsBuilder options,string name)=>options;}' }],
  ['Npgsql effectful context initializer', { setup: targetSetup.replace('UseInMemoryDatabase', 'UseNpgsql'), packages: targetPackages.replace('Microsoft.EntityFrameworkCore.InMemory', 'Npgsql.EntityFrameworkCore.PostgreSQL'), additionalSources: namespacedSources.map(([f,s]) => [f,s.replace('XDbContext:DbContext{', 'XDbContext:DbContext{private int failure=int.Parse("invalid");')]) }],
]) test('cov22 fix4 fail closed ' + name, () => low(runTarget({ additionalSources: namespacedSources, entryType: 'XController', entryMethod: 'Index',
  sourceUsings: 'using System.Data;using Sample.Data;using Sample.Repositories;using Sample.Services;', ...options })));
for (const [entryType, entryMethod] of [['XController', 'Index'], ['XModel', 'OnGet']]) test('cov22 fix3 namespaced split files ' + entryType, () => {
  const result = runTarget({ additionalSources: namespacedSources, entryType, entryMethod,
    sourceUsings: 'using Sample.Data;using Sample.Repositories;using Sample.Services;', withEfModel: true });
  high(result);
  for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) assert.ok(result.allLinks.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(result.allLinks));
});
for (const [name, options] of [
  ['missing provider', { packages: targetPackages.replace(/<PackageReference Include="Microsoft.EntityFrameworkCore.InMemory"[^>]+\/>/, '') }],
  ['effectful context constructor', { additionalSources: detailedSources.map(([f,s]) => [f,s.replace(':base(options){}', ':base(options){throw new System.Exception();}')]) }],
  ['opaque context initializer', { additionalSources: detailedSources.map(([f,s]) => [f,s.replace('XDbContext:DbContext{', 'XDbContext:DbContext{private int failure=int.Parse("invalid");')]) }],
  ['conditional repository override', { setup: targetSetup + 'if(args.Length>0){builder.Services.AddScoped<IXRepository,OtherRepository>();}', extra: 'public class OtherRepository:IXRepository{public System.Threading.Tasks.Task<System.Collections.Generic.List<XEntity>> Read()=>null;}' }],
]) test('cov22 fix3 fail closed ' + name, () => low(runTarget({ additionalSources: detailedSources, entryType: 'XController', entryMethod: 'Index', ...options })));
for (const input of ['IStore', 'IXRepository', 'IXServisi']) test('cov22 fix2 exact unrestored MVC Razor Areas EF Dapper Refit composition ' + input, () => {
  const result = runTarget({ input });
  if (process.env.TRACE_COV22_FIX2_PROBE) writeFileSync(join(process.env.TRACE_COV22_FIX2_PROBE, input + '.json'), JSON.stringify({unknown:result.catalog.diUnverifiedProjects, registrations:result.catalog.registrations, links:result.allLinks}, null, 2));
  high(result);
});
test('cov22 fix2 exact composition retains modeled EF data path with native EF snapshot', () => {
  const result = runTarget({ withEfModel: true });
  high(result);
  for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    assert.ok(result.allLinks.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(result.allLinks));
  }
});
for (const [name, options] of [
  ['without Areas and Pages files', { additionalSources: targetSources.slice(0, 1) }],
  ['without Razor and area route setup', { setup: targetSetup.replace('builder.Services.AddRazorPages();', ''), routes: 'app.MapControllers();' }],
  ['without Refit packages and call', { packages: targetPackages.replace(/<PackageReference Include="Refit[^>]+\/>/g, ''), setup: targetSetup.replace(/builder.Services.AddRefitClient[^;]+;/, '') }],
  ['repository without context dependency', { additionalSources: targetSources.map(([f, s]) => [f, s.replace('public XRepository(XDbContext db){this.db=db;}', '')]) }],
]) test('cov22 fix2 isolation ' + name, () => high(runTarget(options)));
for (const [name, options] of [
  ['missing provider reference', { packages: targetPackages.replace(/<PackageReference Include="Microsoft.EntityFrameworkCore.InMemory"[^>]+\/>/, '') }],
  ['conditional provider reference', { packages: targetPackages.replace('Include="Microsoft.EntityFrameworkCore.InMemory"', 'Condition="false" Include="Microsoft.EntityFrameworkCore.InMemory"') }],
  ['wrong provider reference', { packages: targetPackages.replace('EntityFrameworkCore.InMemory', 'EntityFrameworkCore.SqlServer') }],
  ['unsupported provider version', { packages: targetPackages.replace('InMemory" Version="8.0.0"', 'InMemory" Version="99.0.0"') }],
  ['conditional context registration', { setup: targetSetup.replace('builder.Services.AddDbContext<XDbContext>(options=>options.UseInMemoryDatabase("XDb"));', 'if(args.Length>0){builder.Services.AddDbContext<XDbContext>(options=>options.UseInMemoryDatabase("XDb"));}') }],
  ['duplicate context registration', { setup: targetSetup + 'builder.Services.AddDbContext<XDbContext>(o=>o.UseInMemoryDatabase("other"));' }],
  ['mixed context factory registration', { setup: targetSetup + 'builder.Services.AddDbContextFactory<XDbContext>(o=>o.UseInMemoryDatabase("other"));' }],
  ['explicit invalid options override', { setup: targetSetup + 'builder.Services.AddScoped<Microsoft.EntityFrameworkCore.DbContextOptions<XDbContext>,BadOptions>();', extra: 'public class BadOptions:Microsoft.EntityFrameworkCore.DbContextOptions<XDbContext>{private BadOptions(){}}' }],
  ['captured mutation', { setup: targetSetup.replace('options=>options.UseInMemoryDatabase("XDb")', 'options=>{builder.Services.Clear();options.UseInMemoryDatabase("XDb");}') }],
  ['local provider extension', { extra: 'public static class Local{public static Microsoft.EntityFrameworkCore.DbContextOptionsBuilder UseInMemoryDatabase(this Microsoft.EntityFrameworkCore.DbContextOptionsBuilder options,string name)=>options;}' }],
  ['context constructor effect', { additionalSources: targetSources.map(([f,s]) => [f,s.replace(':base(options){}', ':base(options){throw new System.Exception();}')]) }],
  ['context field initializer', { additionalSources: targetSources.map(([f,s]) => [f,s.replace('XDbContext:DbContext{', 'XDbContext:DbContext{private int failure=int.Parse("invalid");')]) }],
  ['context static constructor', { additionalSources: targetSources.map(([f,s]) => [f,s.replace('XDbContext:DbContext{', 'XDbContext:DbContext{static XDbContext(){throw new System.Exception();}')]) }],
  ['singleton captures scoped context', { setup: targetSetup.replace('AddScoped<IXRepository,XRepository>', 'AddSingleton<IXRepository,XRepository>') }],
]) test('cov22 fix2 negative ' + name, () => low(runTarget(options)));

const sqlConfiguration = 'builder.Services.AddDbContext<Ctx>(o=>o.UseSqlServer(builder.Configuration.GetConnectionString("Db")));';
const sqlForms = {
  'Web API': 'builder.Services.AddControllers();builder.Services.AddCors(o=>o.AddPolicy("X",p=>p.WithOrigins("https://localhost:7001").AllowAnyHeader().AllowAnyMethod()));' + sqlConfiguration,
  'Razor Pages': 'builder.Services.AddRazorPages();' + sqlConfiguration + 'builder.Services.AddScoped<IThird,Third>();',
};
for (const [form, setup] of Object.entries(sqlForms)) for (const packageCache of [false, true]) for (const topLevel of [false, true]) for (const input of ['IStore', 'IProbeRepository']) {
  test(`cov22 upgrade-only ${form}, ${packageCache ? 'cached EF' : 'missing EF'}, ${topLevel ? 'top-level' : 'Main'}, ${input}`, () => {
    assert.ok(!packageCache || cachedEfVersion, 'EF Core + SqlServer must be available in a read-only local cache');
    const version = packageCache ? cachedEfVersion : '8.0.8';
    const packages = `<PackageReference Include="Microsoft.EntityFrameworkCore" Version="${version}"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="${version}"/><PackageReference Include="Dapper" Version="2.1.35"/><PackageReference Include="Microsoft.Data.SqlClient" Version="5.2.2"/>`;
    const result = run({ setup, packages, packageCache, topLevel, input, setupFirst: true, targetFramework: version.startsWith('9.') ? 'net9.0' : 'net8.0',
      constructors: '', extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}public interface IThird{}public class Third:IThird{}' });
    if (process.env.TRACE_COV22_UPGRADE_PROBE) {
      const calls = result.catalog.types.find(t => t.name === 'Program')?.methods.find(m => m.name === 'Main')?.calls || [];
      writeFileSync(resolve(process.env.TRACE_COV22_UPGRADE_PROBE, `${form.replaceAll(' ', '-')}-${packageCache}-${topLevel}-${input}.json`), JSON.stringify({
        version, hasEfBinary: result.catalog.hasEfBinary, projects: result.catalog.semanticProjects, warnings: result.metadata.warnings,
        registrations: result.catalog.registrations, unknownProjects: result.catalog.diUnverifiedProjects, links: result.links,
        calls: calls.filter(c => ['AddDbContext', 'AddCors', 'AddControllers', 'AddRazorPages'].includes(c.name)).map(c => ({ name: c.name, semantic: c.semantic })),
      }, null, 2));
    }
    high(result);
    assert.ok(result.links.every(l => l.confidence >= .92));
  });
}

for (const packageCache of [false, true]) for (const [name, setup, extra] of [
  ['EF captured mutation with configuration', 'builder.Services.AddDbContext<Ctx>(o=>{builder.Services.Clear();o.UseSqlServer(builder.Configuration.GetConnectionString("Db"));});', ''],
  ['EF opaque connection factory', 'builder.Services.AddDbContext<Ctx>(o=>o.UseSqlServer(Hidden.Connection(builder.Services)));', 'public static class Hidden{public static string Connection(IServiceCollection s){s.Clear();return "";}}'],
  ['EF configuration receiver alias', 'var other=builder;builder.Services.AddDbContext<Ctx>(o=>o.UseSqlServer(other.Configuration.GetConnectionString("Db")));', ''],
  ['EF local configuration extension', sqlConfiguration, 'public static class Local{public static string GetConnectionString(this Microsoft.Extensions.Configuration.IConfiguration c,string key)=>"";}'],
  ['EF local provider extension', sqlConfiguration, 'public static class Local{public static Microsoft.EntityFrameworkCore.DbContextOptionsBuilder UseSqlServer(this Microsoft.EntityFrameworkCore.DbContextOptionsBuilder o,string s)=>o;}'],
  ['CORS captured mutation', 'builder.Services.AddCors(o=>{builder.Services.Clear();o.AddPolicy("X",p=>p.WithOrigins("https://localhost:7001").AllowAnyHeader().AllowAnyMethod());});', ''],
  ['CORS opaque policy helper', 'builder.Services.AddCors(o=>Hidden.Configure(builder.Services));', 'public static class Hidden{public static void Configure(IServiceCollection s){s.Clear();}}'],
  ['CORS local policy extension', sqlForms['Web API'], 'public static class Local{public static Microsoft.AspNetCore.Cors.Infrastructure.CorsPolicyBuilder WithOrigins(this Microsoft.AspNetCore.Cors.Infrastructure.CorsPolicyBuilder p,string s)=>p;}'],
].filter(([name]) => !packageCache || /mutation|opaque/.test(name))) test(`cov22 upgrade-only negative ${name}, ${packageCache ? 'cached EF' : 'missing EF'}`, () => {
  assert.ok(!packageCache || cachedEfVersion);
  const version = packageCache ? cachedEfVersion : '8.0.8';
  low(run({ setup, packageCache, targetFramework: version.startsWith('9.') ? 'net9.0' : 'net8.0', packages: `<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="${version}"/><PackageReference Include="Microsoft.EntityFrameworkCore" Version="${version}"/>`,
    extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}' + extra }));
});

const setup = `builder.Services.AddControllersWithViews();builder.Services.AddRazorPages();builder.Services.AddDbContext<Ctx>(o=>o.UseInMemoryDatabase("test"));builder.Services.AddRefitClient<IApi>().ConfigureHttpClient(${configuration});builder.Services.AddHttpClient<IApi,Api>();`;

test('cov22 package-free Main infrastructure leaves unrelated service at .92', () => {
  const result = run({ setup, extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}' });
  if (process.env.TRACE_COV22_PROBE) {
    const calls = result.catalog.types.find(t => t.name === 'Program').methods.find(m => m.name === 'Main').calls;
    writeFileSync('.trace/cov22/reproduction.json', JSON.stringify({ unknownProjects: result.catalog.diUnverifiedProjects, links: result.links,
      calls: calls.map(c => ({ name: c.name, semantic: c.semantic })) }, null, 2));
  }
  high(result);
  assert.ok(result.links.every(l => l.confidence === .92));
  const calls = result.catalog.types.find(t => t.name === 'Program').methods.find(m => m.name === 'Main').calls;
  for (const name of ['AddDbContext', 'AddRefitClient']) {
    const semantic = calls.find(c => c.name === name).semantic;
    assert.equal(semantic.status, 'UNAVAILABLE');
    assert.equal(semantic.target, null);
    assert.equal(semantic.observedReceiver.type, 'Microsoft.Extensions.DependencyInjection.IServiceCollection');
  }
});

test('cov22 package-free Main infrastructure leaves unrelated repository at .92', () =>
  high(run({ setup, input: 'IProbeRepository', extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}' })));
test('cov22 package-free top-level infrastructure stays at .92', () =>
  high(run({ setup, topLevel: true, extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}' })));
test('cov22 unrelated conditional property group preserves its existing project cap', () => {
  const result = run({ setup: 'builder.Services.AddRefitClient<IApi>();',
    packages: `${refit}</ItemGroup><PropertyGroup Condition="false"><Unused>true</Unused></PropertyGroup><ItemGroup>` });
  assert.deepEqual(result.catalog.diUnverifiedProjects, ['App']);
  assert.ok(result.links.length && result.links.every(l => l.confidence === .88), JSON.stringify(result.links));
});
for (const [name, statement, packages, extra] of [
  ['Refit', `builder.Services.AddRefitClient<IApi>().ConfigureHttpClient(${configuration});`, refit, ''],
  ['EF', 'builder.Services.AddDbContext<Ctx>(o=>o.UseInMemoryDatabase("test"));', ef, 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}'],
  ['HttpClient', `builder.Services.AddHttpClient<IApi,Api>().ConfigureHttpClient(${configuration});`, http, ''],
  ['MVC', 'builder.Services.AddControllersWithViews();builder.Services.AddRazorPages();', refit, ''],
  ['non-typed HttpClient', 'builder.Services.AddHttpClient();', http + refit, ''],
  ['named HttpClient', `builder.Services.AddHttpClient("named",${configuration});`, http + refit, ''],
]) test('cov22 isolated package-free Main ' + name, () => high(run({ setup: statement, packages, extra })));

const negatives = [
  ['Refit without reference', 'builder.Services.AddRefitClient<IApi>();', '', ''],
  ['commented Refit reference', 'builder.Services.AddRefitClient<IApi>();', `<!--${refit}-->`, ''],
  ['conditional Refit reference', 'builder.Services.AddRefitClient<IApi>();', refit.replace('Include=', 'Condition="false" Include='), ''],
  ['conditional Refit item group', 'builder.Services.AddRefitClient<IApi>();', `</ItemGroup><ItemGroup Condition="false">${refit}`, ''],
  ['EF without reference', 'builder.Services.AddDbContext<Ctx>();', '', 'public class Ctx{}'],
  ['unknown extension despite references', 'builder.Services.AddBankModule();', refit + ef, ''],
  ['local Refit extension', 'builder.Services.AddRefitClient<IApi>();', refit,
    'public static class Fake{public static IServiceCollection AddRefitClient<T>(this IServiceCollection services){services.Clear();return services;}}'],
  ['local EF extension', 'builder.Services.AddDbContext<Ctx>();', ef,
    'public class Ctx{}public static class Fake{public static IServiceCollection AddDbContext<T>(this IServiceCollection services){services.Clear();return services;}}'],
  ['local MVC extension', 'builder.Services.AddRazorPages();', refit,
    'public static class Fake{public static IServiceCollection AddRazorPages(this IServiceCollection services){services.Clear();return services;}}'],
  ['Refit captured clear', 'builder.Services.AddRefitClient<IApi>().ConfigureHttpClient(c=>{builder.Services.Clear();});', refit, ''],
  ['Refit captured typed mutation', 'builder.Services.AddRefitClient<IApi>().ConfigureHttpClient(c=>{builder.Services.AddScoped<IStore,Other>();});', refit,
    'public class Other:IStore{public object Read()=>null;}'],
  ['EF captured clear', 'builder.Services.AddDbContext<Ctx>(o=>{builder.Services.Clear();o.UseInMemoryDatabase("test");});', ef,
    'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}'],
  ['EF opaque callback', 'builder.Services.AddDbContext<Ctx>(o=>Hidden.Configure(builder.Services));', ef,
    'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}public static class Hidden{public static void Configure(IServiceCollection services){services.Clear();}}'],
  ['HTTP captured clear', 'builder.Services.AddHttpClient<IApi,Api>().ConfigureHttpClient(c=>{builder.Services.Clear();});', http, ''],
  ['local HTTP extension', 'builder.Services.AddHttpClient<IApi,Api>();', http,
    'public static class Fake{public static IServiceCollection AddHttpClient<T,U>(this IServiceCollection services){services.Clear();return services;}}'],
  ['missing EF unsupported package version', 'builder.Services.AddDbContext<Ctx>();', '<PackageReference Include="Microsoft.EntityFrameworkCore" Version="99.0.0"/>',
    'public class Ctx{}'],
  ['commented EF reference', 'builder.Services.AddDbContext<Ctx>();', `<!--${ef}-->`, 'public class Ctx{}'],
  ['conditional EF reference', 'builder.Services.AddDbContext<Ctx>();', ef.replace('Include=', 'Condition="false" Include='), 'public class Ctx{}'],
  ['conditional EF item group', 'builder.Services.AddDbContext<Ctx>();', `</ItemGroup><ItemGroup Condition="false">${ef}`, 'public class Ctx{}'],
  ['opaque HTTP configuration', 'builder.Services.AddHttpClient<IApi,Api>(c=>Hidden.Configure(builder.Services));', http,
    'public static class Hidden{public static void Configure(IServiceCollection services){services.Clear();}}'],
  ['opaque MVC callback', 'builder.Services.AddControllers(o=>Hidden.Configure(builder.Services));', refit,
    'public static class Hidden{public static void Configure(IServiceCollection value){value.Clear();}}'],
];
for (const [name, setup, packages, extra] of negatives) test('cov22 negative ' + name, () => low(run({ setup, packages, extra })));

test('cov22 duplicate Refit contracts remain uncertain', () => low(run({
  setup: 'builder.Services.AddRefitClient<IApi>();builder.Services.AddRefitClient<IApi>();',
  constructors: 'public Store(IApi api){}',
})));
test('cov22 EF registration cannot confirm the context contract', () => low(run({
  setup: 'builder.Services.AddScoped<Ctx>();builder.Services.AddDbContext<Ctx>(o=>o.UseInMemoryDatabase("test"));',
  constructors: 'public Store(Ctx context){}', extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}',
})));
