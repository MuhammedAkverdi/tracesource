import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const fixtureRoot = 'tests/fixtures/cov9a-generic-repo';
const baseProj = readFileSync(fixtureRoot + '/App/App.csproj', 'utf8');
const baseProg = readFileSync(fixtureRoot + '/App/Program.cs', 'utf8');
const baseCs = readFileSync(fixtureRoot + '/App/Source.cs', 'utf8').replace(/\r\n/g, '\n');
const baseView = readFileSync(fixtureRoot + '/App/Views/Kart/Index.cshtml', 'utf8');
const [defaultCase] = JSON.parse(readFileSync(fixtureRoot + '/cases.json', 'utf8'));

function makeSources({ cs = baseCs, prog = baseProg, proj = baseProj, view = baseView } = {}) {
  return new Map([
    ['App/App.csproj', proj],
    ['App/Program.cs', prog],
    ['App/Source.cs', cs],
    ['App/Views/Kart/Index.cshtml', view]
  ]);
}

function run(sources, { withMetadata = false } = {}) {
  const metadata = withMetadata
    ? discoverConfMapMetadata(fixtureRoot, sources)
    : { types: [], assemblies: [], semanticBinaries: [] };
  return createConfidenceMapper(sources, { semantic: true, metadata })(defaultCase);
}

const tables = r => r.links.filter(l => l.kind === 'TABLE');

function assertHighRead(r, expectedTable = 'tbl_kart') {
  assert.ok(r.dataConfidence >= 0.9, JSON.stringify(r));
  assert.ok(r.chainConfidence >= 0.9, JSON.stringify(r));
  assert.equal(r.links.some(l => l.kind === 'UNRESOLVED'), false, JSON.stringify(r));
  assert.ok(r.links.some(l => l.kind === 'REPOSITORY' && l.confidence >= 0.9), JSON.stringify(r));
  assert.ok(r.links.some(l => l.kind === 'DBSET' && l.confidence >= 0.9), JSON.stringify(r));
  assert.ok(r.links.some(l => l.kind === 'ENTITY_CONFIG' && l.confidence >= 0.9), JSON.stringify(r));
  assert.deepEqual(tables(r).map(l => [l.symbol, l.op]), [[expectedTable, 'READ']]);
}

function assertFailClosed(r) {
  assert.ok(r.dataConfidence < 0.9, JSON.stringify(r));
  assert.ok(tables(r).every(l => l.confidence < 0.9), JSON.stringify(r));
}

function derivedSources(body = '') {
  const cs = baseCs.replace('public async Task<T?> GetByIdAsync', 'public virtual async Task<T?> GetByIdAsync')
    .replaceAll('IRepository<Kart>', 'KartRepository') +
    '\npublic class KartRepository : Repository<Kart> { public KartRepository(XDbContext context) : base(context) { } ' + body + ' }';
  const prog = baseProg.replace('builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));',
    'builder.Services.AddScoped<KartRepository>();');
  return makeSources({ cs, prog });
}

test('cov9a pozitif: virtual generic metot override olmadan miras alinir', () => {
  assertHighRead(run(derivedSources()));
  assertHighRead(run(derivedSources(), { withMetadata: true }));
});

for (const body of [
  'public override Task<Kart?> GetByIdAsync(int id) => base.GetByIdAsync(id);',
  'public override async Task<Kart?> GetByIdAsync(int id) { return await base.GetByIdAsync(id); }'
]) test('cov9a pozitif: override yalniz base metoduna duz iletim ' + body, () => {
  assertHighRead(run(derivedSources(body)));
  assertHighRead(run(derivedSources(body), { withMetadata: true }));
});

for (const body of ['', 'public override Task<Kart?> GetByIdAsync(int id) => base.GetByIdAsync(id);'])
  test('cov9a pozitif: arayuz DI kapali generic turetilmis repository ' + (body ? 'override' : 'miras'), () => {
    const sources = makeSources({
      cs: baseCs.replace('public async Task<T?> GetByIdAsync', 'public virtual async Task<T?> GetByIdAsync') +
        '\npublic class KartRepository : Repository<Kart> { public KartRepository(XDbContext db) : base(db) {} ' + body + ' }',
      prog: baseProg.replace('builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));',
        'builder.Services.AddScoped<IRepository<Kart>, KartRepository>();')
    });
    assertHighRead(run(sources));
    assertHighRead(run(sources, { withMetadata: true }));
  });

for (const body of [
  'public override Task<Kart?> GetByIdAsync(int id) => base.GetByIdAsync(id + 1);',
  'public override async Task<Kart?> GetByIdAsync(int id) { if (id > 0) return await base.GetByIdAsync(id); return null; }',
  'public override async Task<Kart?> GetByIdAsync(int id) { Audit(); return await base.GetByIdAsync(id); } private void Audit() {}',
  'public override Task<Kart?> GetByIdAsync(int id) => Task.FromResult<Kart?>(null);'
]) test('cov9a negatif: override duz iletim degil ' + body, () => {
  assertFailClosed(run(derivedSources(body)));
  assertFailClosed(run(derivedSources(body), { withMetadata: true }));
});

for (const global of [false, true]) test('cov9a pozitif: ' + (global ? 'global using' : 'using') + ' ile farkli dosyadaki entity cozulur', () => {
  const cs = baseCs.replace('public class Kart\n{\n    public int Id { get; set; }\n}', '')
    .replace('namespace Cov9aApp;', (global ? '' : 'using Model;\n') + 'namespace Cov9aApp;');
  const sources = makeSources({ cs });
  sources.set('App/Entity.cs', 'namespace Model; public class Kart { public int Id { get; set; } }');
  if (global) sources.set('App/GlobalUsings.cs', 'global using Model;');
  assertHighRead(run(sources));
});

test('cov9a negatif: Set adli kullanici uzantisi EF kaniti sayilmaz', () => {
  const cs = baseCs + '\npublic static class UserExtensions { public static DbSet<T> Set<T>(this XDbContext db) where T : class => null!; }';
  assertFailClosed(run(makeSources({ cs })));
});

test('cov9a pozitif: namespace icindeki using ust ad alanindaki es adli entityden once gelir', () => {
  const cs = baseCs.replace('public class Kart\n{\n    public int Id { get; set; }\n}', '')
    .replace('namespace Cov9aApp;', 'namespace Parent.Cov9aApp { using Model;') +
    '\n} namespace Parent { public class Kart { public int Id { get; set; } } }';
  const sources = makeSources({ cs, prog: baseProg.replace('using Cov9aApp;', 'using Parent.Cov9aApp;') });
  sources.set('App/Entity.cs', 'namespace Model; public class Kart { public int Id { get; set; } }');
  assertHighRead(run(sources));
});

test('cov9a negatif: iki using ayni entity adini belirsizlestirir', () => {
  const cs = baseCs.replace('public class Kart\n{\n    public int Id { get; set; }\n}', '')
    .replace('namespace Cov9aApp;', 'using One; using Two; namespace Cov9aApp;');
  const sources = makeSources({ cs });
  sources.set('App/Entity.cs', 'namespace One { public class Kart {} } namespace Two { public class Kart {} }');
  assertFailClosed(run(sources));
});

test('cov9a negatif: baska projenin global using bildirimi gorunurluk saglamaz', () => {
  const cs = baseCs.replace('public class Kart\n{\n    public int Id { get; set; }\n}', '');
  const sources = makeSources({ cs });
  sources.set('App/Entity.cs', 'namespace Model; public class Kart { public int Id { get; set; } }');
  sources.set('Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  sources.set('Other/GlobalUsings.cs', 'global using Model;');
  assertFailClosed(run(sources));
});

test('cov9a DbContext alan tipi: metadata ile baglanir, eksik tip donusum kaniti fail-closed kalir', () => {
  const cs = baseCs.replace('private readonly XDbContext _context;', 'private readonly DbContext _context;');
  assertFailClosed(run(makeSources({ cs })));
  assertHighRead(run(makeSources({ cs }), { withMetadata: true }));
  assertFailClosed(run(makeSources({ cs: cs + '\npublic class YDbContext : DbContext {}' })));
});

test('cov9a negatif: DbContext alaninda yeni taban context kaynak XDbContext modeliyle eslestirilmez', () => {
  const cs = baseCs.replace('private readonly XDbContext _context;', 'private readonly DbContext _context;')
    .replace('_context = context;', '_context = new DbContext(new DbContextOptionsBuilder().Options);');
  assertFailClosed(run(makeSources({ cs }), { withMetadata: true }));
});

test('cov9a negatif: baska alt siniftaki degistirilmis override generic tabanin kaniti sayilmaz', () => {
  const sources = derivedSources();
  sources.set('App/Source.cs', sources.get('App/Source.cs') +
    '\npublic class OtherRepository : Repository<Kart> { public OtherRepository(XDbContext db) : base(db) {} public override Task<Kart?> GetByIdAsync(int id) => base.GetByIdAsync(id + 1); }');
  assertFailClosed(run(sources));
});

for (const forward of [true, false]) test('cov9a generic alt sinif override ' + (forward ? 'duz iletim' : 'degistirilmis arguman'), () => {
  const sources = derivedSources();
  sources.set('App/Source.cs', sources.get('App/Source.cs') +
    '\npublic class GenericChild<T> : Repository<T> where T : class { public GenericChild(XDbContext db) : base(db) {} public override Task<T?> GetByIdAsync(int id) => base.GetByIdAsync(' + (forward ? 'id' : 'id + 1') + '); }');
  for (const withMetadata of [false, true]) {
    if (forward) assertHighRead(run(sources, { withMetadata }));
    else assertFailClosed(run(sources, { withMetadata }));
  }
});

test('cov9a pozitif: DbSet<Kart> ozelligi ile kapali generic Repository<Kart>.GetByIdAsync -> _context.Set<T>().FindAsync(id)', () => {
  assertHighRead(run(makeSources(), { withMetadata: false }));
  assertHighRead(run(makeSources(), { withMetadata: true }));
});

test('cov9a pozitif: alt ad alanindaki Repository<T> ust ad alanindaki XDbContext ve Kart tiplerini cozer', () => {
  const cs = `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Cov9aApp {
  public class Kart { public int Id { get; set; } }
  public class XDbContext : DbContext {
    public DbSet<Kart> Kartlar { get; set; } = null!;
    protected override void OnModelCreating(ModelBuilder modelBuilder) {
      modelBuilder.Entity<Kart>().ToTable("tbl_kart");
    }
  }
}

namespace Cov9aApp.Repositories {
  public interface IRepository<T> where T : class { Task<T?> GetByIdAsync(int id); }
  public class Repository<T> : IRepository<T> where T : class {
    private readonly XDbContext _context;
    public Repository(XDbContext context) { _context = context; }
    public async Task<T?> GetByIdAsync(int id) { return await _context.Set<T>().FindAsync(id); }
  }
}

namespace Cov9aApp.Controllers {
  using Cov9aApp.Repositories;
  public class KartController : Controller {
    private readonly IRepository<Kart> _repo;
    public KartController(IRepository<Kart> repo) { _repo = repo; }
    [HttpGet("/kart")] public IActionResult Index() => View();
    [HttpGet("/kart/{id}")] public async Task<IActionResult> Detay(int id) {
      var kart = await _repo.GetByIdAsync(id);
      return Ok(kart);
    }
  }
}`;
  const prog = 'using Cov9aApp.Repositories;\n' + baseProg;
  assertHighRead(run(makeSources({ cs, prog }), { withMetadata: false }));
});

test('cov9a pozitif: yalniz Entity<Kart>() (DbSet ozelligi olmadan OnModelCreating uzerinden)', () => {
  const cs = baseCs.replace('public DbSet<Kart> Kartlar { get; set; } = null!;', '');
  assertHighRead(run(makeSources({ cs }), { withMetadata: false }));
  assertHighRead(run(makeSources({ cs }), { withMetadata: true }));

  const lambdaCs = cs.replace(
    'modelBuilder.Entity<Kart>().ToTable("tbl_kart");',
    'modelBuilder.Entity<Kart>(b => b.ToTable("tbl_kart"));'
  );
  assertHighRead(run(makeSources({ cs: lambdaCs }), { withMetadata: false }));
});

test('cov9a pozitif: KartRepository : Repository<Kart> ve HazineRepository<T> taban sinifi', () => {
  const derivedCs = baseCs.replaceAll('IRepository<Kart>', 'KartRepository') +
    '\npublic class KartRepository : Repository<Kart> { public KartRepository(XDbContext context) : base(context) { } }';
  const derivedProg = baseProg.replace(
    'builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));',
    'builder.Services.AddScoped<KartRepository>();'
  );
  assertHighRead(run(makeSources({ cs: derivedCs, prog: derivedProg }), { withMetadata: false }));

  const hazineCs = baseCs
    .replace('public class Repository<T>', 'public class HazineRepository<T>')
    .replace('public Repository(XDbContext context)', 'public HazineRepository(XDbContext context)')
    .replaceAll('IRepository<Kart>', 'IKartRepository') +
    '\npublic interface IKartRepository : IRepository<Kart> { }' +
    '\npublic class KartRepository : HazineRepository<Kart>, IKartRepository { public KartRepository(XDbContext context) : base(context) { } }';
  const hazineProg = baseProg.replace(
    'builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));',
    'builder.Services.AddScoped<IKartRepository, KartRepository>();'
  );
  assertHighRead(run(makeSources({ cs: hazineCs, prog: hazineProg }), { withMetadata: false }));
});

test('cov9a negatif: T acik (baglanmamis generic parametre fail-closed)', () => {
  const openCs = baseCs
    .replace('public class KartController : Controller', 'public class KartController<T> : Controller where T : class')
    .replaceAll('IRepository<Kart>', 'IRepository<T>');
  assertFailClosed(run(makeSources({ cs: openCs }), { withMetadata: false }));
});

test('cov9a negatif: X modelde yok (DbSet, Entity<X>() ve IEntityTypeConfiguration<X> yok)', () => {
  const absentCs = baseCs
    .replace('public DbSet<Kart> Kartlar { get; set; } = null!;', '')
    .replace('modelBuilder.Entity<Kart>().ToTable("tbl_kart");', '');
  assertFailClosed(run(makeSources({ cs: absentCs }), { withMetadata: false }));
  assertFailClosed(run(makeSources({ cs: absentCs }), { withMetadata: true }));
});

test('cov9a negatif: iki DbContext (belirsiz context fail-closed)', () => {
  const twoContextsCs = baseCs.replace('private readonly XDbContext _context;', 'private readonly DbContext _context;') +
    '\npublic class YDbContext : DbContext { public DbSet<Kart> Kartlar { get; set; } = null!; }';
  assertFailClosed(run(makeSources({ cs: twoContextsCs }), { withMetadata: false }));
  assertFailClosed(run(makeSources({ cs: twoContextsCs }), { withMetadata: true }));

  const derivedContextCs = baseCs + '\npublic class DerivedDbContext : XDbContext { }';
  assertFailClosed(run(makeSources({ cs: derivedContextCs }), { withMetadata: false }));
});

for (const virtual of [false, true]) for (const [operation, signature, body, invocation, op] of [
  ['find', 'Task<T?> GetByIdAsync(int id)', 'return await _dbSet.FindAsync(id);', '_repo.GetByIdAsync(id)', 'READ'],
  ['list', 'Task<List<T>> ListAsync()', 'return await _dbSet.ToListAsync();', '_repo.ListAsync()', 'READ'],
  ['add', 'Task AddAsync(T entity)', 'await _dbSet.AddAsync(entity); await _context.SaveChangesAsync();', '_repo.AddAsync(new Kart())', 'INSERT']
]) test('cov9a monotonik: semantik model yok, somut context + cached generic repository ' + operation + (virtual ? ' virtual' : ''), () => {
  const cs = baseCs
    .replace('public class XDbContext : DbContext\n{', 'public class XDbContext : DbContext\n{\n    public XDbContext(DbContextOptions<XDbContext> options) : base(options) {}')
    .replace('Task<T?> GetByIdAsync(int id);', signature + ';')
    .replace('private readonly XDbContext _context;', 'private readonly XDbContext _context; private readonly DbSet<T> _dbSet;')
    .replace('_context = context;', '_context = context; _dbSet = ' + (virtual ? 'context' : '_context') + '.Set<T>();')
    .replace('public async Task<T?> GetByIdAsync(int id) { return await _context.Set<T>().FindAsync(id); }',
      'public ' + (virtual ? 'virtual ' : '') + 'async ' + signature + ' { ' + body + ' }')
    .replace('var kart = await _repo.GetByIdAsync(id);', 'await ' + invocation + '; var kart = new Kart();') +
    '\npublic class YDbContext : DbContext { public DbSet<Kart> Kartlar { get; set; } = null!; }';
  const sources = makeSources({ cs,
    proj: baseProj.replace('Microsoft.EntityFrameworkCore.Relational', 'Microsoft.EntityFrameworkCore.SqlServer'),
    prog: 'using Microsoft.EntityFrameworkCore;\n' +
      baseProg.replace('AddScoped<XDbContext>()', 'AddDbContext<XDbContext>(options => options.UseSqlServer("fixture"))') });
  let catalog;
  const r = createConfidenceMapper(sources, { semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }, onCatalog: c => { catalog = c; } })(defaultCase);
  assert.equal(catalog.hasEfBinary, false);
  const repository = catalog.types.find(t => t.name === 'Repository');
  assert.equal(repository.methods.find(m => m.name === signature.split(' ')[1].split('(')[0]).semantic.status, 'UNAVAILABLE');
  assert.ok(r.links.some(l => l.kind === 'REPOSITORY' && l.reasons.includes('SEMANTIC_CALL_UNAVAILABLE')));
  for (const kind of ['REPOSITORY', 'DBSET', 'TABLE']) {
    assert.ok(r.links.some(l => l.kind === kind && l.confidence === .92), kind + ': ' + JSON.stringify(r));
  }
  assert.deepEqual(tables(r).map(l => [l.symbol, l.op]), [['tbl_kart', op]]);
});
