import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

const metadataRoot = mkdtempSync(join(tmpdir(), 'trace-cov38-meta-'));
const emptyNuget = mkdtempSync(join(tmpdir(), 'trace-cov38-empty-nuget-'));

function fixture({ body = 'return await _context.Set<T>().Where(x => x != null).ToListAsync();',
  returnType = 'Task<List<T>>', extra = '', contextExtra = '', registrations = '',
  controllerType = 'Pozisyon', constraints = 'where T : class', parameter = '', argument = '',
  contextType = 'XDbContext', controllerGeneric = '', declaredDbSet = true } = {}) {
  return new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>
      <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.8" />
      <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8" />
      <PackageReference Include="Microsoft.EntityFrameworkCore.Design" Version="8.0.8" />
    </ItemGroup></Project>`],
    ['App/Program.cs', `using App; using Microsoft.EntityFrameworkCore;
      var builder = WebApplication.CreateBuilder(args);
      builder.Services.AddControllersWithViews();
      builder.Services.AddDbContext<XDbContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("X")));
      builder.Services.AddScoped(typeof(IXRepository<>), typeof(XRepository<>));
      ${registrations}
      var app = builder.Build();
      app.MapControllerRoute(name: "default", pattern: "{controller=Pozisyon}/{action=Index}/{id?}"); app.Run();`],
    ['App/Source.cs', `namespace App;
      using Microsoft.AspNetCore.Mvc;
      using Microsoft.EntityFrameworkCore;
      using Microsoft.EntityFrameworkCore.Metadata.Builders;
      public class Pozisyon { public int Id { get; set; } }
      public class Diger { public int Id { get; set; } }
      public class XDbContext : DbContext {
        public XDbContext(DbContextOptions<XDbContext> options) : base(options) {}
        ${declaredDbSet ? 'public DbSet<Pozisyon> Pozisyonlar { get; set; } = null!;' : ''}
        public DbSet<Diger> Digerler { get; set; } = null!;
        protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfiguration(new PozisyonConfiguration()); }
        ${contextExtra}
      }
      public class PozisyonConfiguration : IEntityTypeConfiguration<Pozisyon> {
        public void Configure(EntityTypeBuilder<Pozisyon> b) { b.ToTable("tbl_pozisyon"); }
      }
      public interface IXRepository<T> ${constraints} {
        ${returnType} GetAktifListeAsync(${parameter});
        Task<T?> GetByIdAsync(int id);
      }
      public class XRepository<T> : IXRepository<T> ${constraints} {
        private readonly ${contextType} _context;
        public XRepository(${contextType} c) { _context = c; }
        public async Task<T?> GetByIdAsync(int id) => await _context.Set<T>().FindAsync(id);
        public async ${returnType} GetAktifListeAsync(${parameter}) { ${body} }
      }
      public class PozisyonController${controllerGeneric} : Controller ${controllerGeneric ? constraints : ''} {
        private readonly IXRepository<${controllerType}> _repo;
        public PozisyonController(IXRepository<${controllerType}> repo) { _repo = repo; }
        public async Task<IActionResult> Index() => View(await _repo.GetAktifListeAsync(${argument}));
        public async Task<IActionResult> Detay(int id) => View(await _repo.GetByIdAsync(id));
      }
      ${extra}`],
    ['App/Views/Pozisyon/Index.cshtml', '<a id="detay" href="/Pozisyon/Detay/1">Detay</a>'],
    ['App/Views/Pozisyon/Detay.cshtml', '<a id="liste" href="/Pozisyon/Index">Liste</a>'],
  ]);
}

function run(options = {}, { empty = true, full = false } = {}) {
  const sources = fixture(options);
  if (full) {
    sources.set('App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup>
      <TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable>
      </PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>`);
    sources.set('App/Program.cs', sources.get('App/Program.cs').replace(
      'builder.Services.AddDbContext<XDbContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("X")));',
      'builder.Services.AddDbContext<XDbContext>();'));
  }
  const previous = process.env.NUGET_PACKAGES;
  let metadata;
  try {
    if (empty) process.env.NUGET_PACKAGES = emptyNuget;
    metadata = discoverConfMapMetadata(metadataRoot, sources);
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
  }
  let catalog;
  const map = createConfidenceMapper(sources, { semantic: true, metadata, onCatalog: c => { catalog = c; } });
  return {
    catalog,
    index: map({ id: 'idx', page: '/Pozisyon/Detay/1', selector: '#liste', interaction: 'click' }),
    detay: map({ id: 'det', page: '/Pozisyon/Index', selector: '#detay', interaction: 'click' }),
  };
}

function high(result) {
  for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const links = result.links.filter(l => l.kind === kind);
    assert.ok(links.length > 0 && links.every(l => l.confidence >= .92), JSON.stringify(links));
  }
  assert.equal(result.links.find(l => l.kind === 'TABLE')?.symbol, 'tbl_pozisyon');
}

test('COV38 R36: closed Set<T>().Where(x => x != null).ToListAsync preserves FindAsync data target', () => {
  const { index, detay } = run();
  high(detay);
  high(index);
});

for (const [name, chain, returnType] of [
  ['constant predicate', 'Where(x => true).ToListAsync()', 'Task<List<T>>'],
  ['ordering and paging', 'Where(x => x != null).OrderBy(x => x != null).ThenByDescending(x => x != null).Skip(1).Take(2).ToListAsync()', 'Task<List<T>>'],
  ['identity projection', 'Where(x => x != null).Select(x => x).ToListAsync()', 'Task<List<T>>'],
  ['tracking and first', 'AsNoTracking().FirstOrDefaultAsync()', 'Task<T?>'],
  ['single', 'SingleOrDefaultAsync()', 'Task<T?>'],
  ['count', 'CountAsync()', 'Task<int>'],
  ['any', 'AnyAsync()', 'Task<bool>'],
  ['first with entity null predicate', 'FirstOrDefaultAsync(x => x != null)', 'Task<T?>'],
  ['single with entity null predicate', 'SingleOrDefaultAsync(x => x != null)', 'Task<T?>'],
  ['count with entity null predicate', 'CountAsync(x => x != null)', 'Task<int>'],
  ['any with entity null predicate', 'AnyAsync(x => x != null)', 'Task<bool>'],
  ['sync list', 'ToList()', 'Task<List<T>>'],
]) {
  test(`COV38 R36: ${name}`, () => high(run({
    body: `return ${chain.includes('Async(') ? 'await ' : ''}_context.Set<T>().${chain};`, returnType,
  }).index));
}

test('COV38 R36: ambient package cache preserves both targets', () => {
  const { index, detay } = run({}, { empty: false });
  high(detay);
  high(index);
});

test('COV38 R36: ApplyConfiguration enrolls Set<T>() without a DbSet property', () => {
  const { index, detay } = run({ declaredDbSet: false });
  high(index);
  high(detay);
});

test('COV38 boundary: resolved EF binaries preserve the conservative FindAsync configuration boundary', () => {
  const { catalog, index, detay } = run({}, { empty: false, full: true });
  assert.equal(catalog.types.find(t => t.name === 'PozisyonController')?.semantic?.status, 'RESOLVED');
  // At 450d995b this resolved-binary + ApplyConfiguration fixture has an
  // unproven FindAsync data path too. R36 must preserve that boundary.
  for (const kind of ['DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const list = index.links.find(l => l.kind === kind);
    const detail = detay.links.find(l => l.kind === kind);
    assert.ok(list && detail);
    assert.equal(list.symbol, detail.symbol);
    assert.equal(list.confidence, .65);
    assert.equal(detail.confidence, .65);
    assert.ok(list.reasons.includes('EF_METHOD_UNRESOLVED'));
    assert.ok(detail.reasons.includes('EF_METHOD_UNRESOLVED'));
  }
});

for (const [name, options] of [
  ['raw SQL replaces the target', { body: 'return await _context.Set<T>().FromSqlRaw("select * from baska_tablo").ToListAsync();' }],
  ['join has two data roots', { body: 'return await _context.Set<T>().Join(_context.Set<Diger>(), x => 1, y => 1, (x, y) => x).ToListAsync();' }],
  ['non-generic Set overload', { body: 'return await _context.Set(typeof(T)).Where(x => x != null).ToListAsync();' }],
  ['object is not the closed entity', { body: 'return await _context.Set<object>().Where(x => x != null).ToListAsync();', returnType: 'Task<List<object>>' }],
  ['open unconstrained type', { controllerGeneric: '<T>', controllerType: 'T', constraints: '' }],
  ['external IQueryable', { body: 'return await query.Where(x => x != null).ToListAsync();', parameter: 'IQueryable<T> query', argument: 'null!' }],
  ['two possible DbContexts', { contextType: 'DbContext', registrations: 'builder.Services.AddDbContext<OtherDbContext>();', extra: `public class OtherDbContext : DbContext {
      public OtherDbContext(DbContextOptions<OtherDbContext> o) : base(o) {}
      public DbSet<Pozisyon> Pozisyonlar { get; set; } = null!;
    }` }],
  ['predicate reads another DbSet', { body: 'return await _context.Set<T>().Where(x => _context.Digerler.Any(y => y.Id > 0)).ToListAsync();' }],
  ['null comparison and foreign subquery', { body: 'return await _context.Set<T>().Where(x => x != null && _context.Digerler.Any(y => y.Id > 0)).ToListAsync();' }],
  ['source ToListAsync shadows EF', { extra: `public static class LocalExtensions {
      public static Task<List<T>> ToListAsync<T>(this IQueryable<T> query) => throw new NotSupportedException();
    }` }],
]) {
  test(`COV38 negative: ${name}`, () => {
    const result = run(options).index;
    const data = result.links.filter(l => ['DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind));
    assert.ok(data.every(l => l.confidence < .9), JSON.stringify(data));
    assert.ok(result.dataConfidence === null || result.dataConfidence < .9, String(result.dataConfidence));
  });
}

for (const [operation, expected] of [['Add', 'INSERT'], ['Update', 'UPDATE'], ['Remove', 'DELETE']]) {
  test(`COV38 R36: ${operation} and SaveChanges retain the table`, () => {
    const { index } = run({ body: `_context.Set<T>().${operation}(item); return await _context.SaveChangesAsync();`,
      returnType: 'Task<int>', parameter: 'T item', argument: 'new Pozisyon()' });
    high(index);
    assert.equal(index.links.find(l => l.kind === 'TABLE')?.op, expected);
  });
}
