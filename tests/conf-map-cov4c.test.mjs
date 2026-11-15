import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>';

function efTables({ property = '[NotMapped] public string Note { get; set; }', config = '', startup = '', imports = '', query = 'FindAsync(id)', writes = 'e.Note = "x";', guard = true, remove = false } = {}) {
  const sources = new Map([
    ['App/App.csproj', project],
    ['App/Program.cs', startup],
    ['App/Source.cs', `using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
${imports}
namespace Example;
[Table("Entries", Schema = "ledger")]
public class Entry { public int Id { get; set; } public decimal Amount { get; set; } ${property} }
public class Database : DbContext { public DbSet<Entry> Entries { get; set; } ${config} }
public class Store {
  private readonly Database _db;
  public Store(Database db) { _db = db; }
  public async Task Save(int id) {
    var e = ${query === 'Find(id)' ? '' : 'await '}_db.Entries.${query};
    ${guard ? 'if (e == null) return;' : ''}
    ${remove ? '_db.Entries.Remove(e);' : writes}
    await _db.SaveChangesAsync();
  }
}`]
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'Store');
  const links = [];
  createBackendMapper(catalog, sources, {
    link: (kind, file, line, symbol, confidence, reasons, extra = {}) => ({ kind, file, line, symbol, confidence, reasons, ...extra }),
    missing: (kind, reason) => ({ kind, confidence: 0, reasons: [reason] })
  })({ type, method: type.methods.find(m => m.name === 'Save'), verb: 'POST' }, links);
  return links.filter(l => l.kind === 'TABLE' && l.confidence >= 0.9);
}

function expectUpdate(options, proven) {
  const rows = efTables(options);
  assert.equal(rows.some(l => l.symbol === 'ledger.Entries' && l.op === 'UPDATE'), proven, JSON.stringify(rows));
  if (!proven) assert.equal(rows.some(l => l.op !== 'READ'), false, JSON.stringify(rows));
}

test('cov4-01: unguarded FindAsync/Remove preserves the proven DELETE target', () => {
  assert.ok(efTables({ guard: false, remove: true }).some(l => l.symbol === 'ledger.Entries' && l.op === 'DELETE'));
  expectUpdate({ writes: 'e.Note = "x";' }, false);
});

test('cov4-02: NotMapped-only mutation cannot prove UPDATE; mapped mutation can', () => {
  expectUpdate({}, false);
  expectUpdate({ property: '[System.ComponentModel.DataAnnotations.Schema.NotMappedAttribute] public string Note { get; set; }' }, false);
  expectUpdate({ imports: 'using NM = System.ComponentModel.DataAnnotations.Schema.NotMappedAttribute;', property: '[NM] public string Note { get; set; }' }, false);
  expectUpdate({ property: '[DatabaseGenerated(DatabaseGeneratedOption.Computed)] public string Note { get; set; }' }, false);
  expectUpdate({ writes: 'e.Note = "x"; e.Amount = 12;' }, true);
  expectUpdate({ property: 'public string Note { get; set; }' }, true);
});

test('cov4-02: Fluent Ignore-only mutation cannot prove UPDATE', () => {
  for (const mapping of ['b.Entity<Entry>().Ignore(x => x.Note);', 'b.Entity<Entry>(e => e.Ignore(x => x.Note));']) {
    const config = `protected override void OnModelCreating(ModelBuilder b) { ${mapping} }`;
    expectUpdate({ property: 'public string Note { get; set; }', config }, false);
    expectUpdate({ property: 'public string Note { get; set; }', config, writes: 'e.Note = "x"; e.Amount = 12;' }, true);
  }
});

test('cov4-03: context-wide NoTracking requires AsTracking for query mutations; Find still tracks', () => {
  const variants = [
    { config: 'protected override void OnConfiguring(DbContextOptionsBuilder b) { b.UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking); }' },
    { config: 'public Database() { ChangeTracker.QueryTrackingBehavior = QueryTrackingBehavior.NoTracking; }' },
    { startup: 'using Microsoft.EntityFrameworkCore; var builder = WebApplication.CreateBuilder(args); builder.Services.AddDbContext<Example.Database>(b => b.UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking));' }
  ];
  for (const variant of variants) {
    const options = { ...variant, writes: 'e.Amount = 12;' };
    expectUpdate({ ...options, query: 'FirstOrDefaultAsync(x => x.Id == id)' }, false);
    expectUpdate({ ...options, query: 'AsTracking().FirstOrDefaultAsync(x => x.Id == id)' }, true);
    expectUpdate({ ...options, query: 'FindAsync(id)' }, true);
    expectUpdate({ ...options, query: 'Find(id)' }, true);
  }
  expectUpdate({ writes: 'e.Amount = 12;', query: 'FirstOrDefaultAsync(x => x.Id == id)' }, true);
  expectUpdate({ writes: 'e.Amount = 12;', query: 'AsNoTracking().FirstOrDefaultAsync(x => x.Id == id)' }, false);
});

function routeResult(body, main = false, minimal = false) {
  const sources = new Map([
    ['App/App.csproj', project],
    ['App/Program.cs', main ? `class Program { static void Main(string[] args) { ${body} } }` : body],
    ['App/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace App.Controllers; public class HomeController : Controller { [HttpPost] public IActionResult Save() => Ok(); public IActionResult Index() => View(); }'],
    ['App/Views/Home/Index.cshtml', `<form id="go" method="post" action="${minimal ? '/save' : '/Home/Save'}"><button>Go</button></form>`]
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } });
  const result = createConfidenceMapper(sources, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } })({ id: 'route', page: '/Home/Index', selector: '#go', interaction: 'submit' });
  return { catalog, result };
}

test('cov4-04: top-level/Main routes after unconditional termination are not registrations', () => {
  const setup = 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build();';
  const map = 'app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");';
  for (const main of [false, true]) {
    const positive = routeResult(`${setup} ${map} app.Run();`, main);
    assert.ok(positive.result.coreConfidence >= 0.9, JSON.stringify(positive.result));
    for (const stop of ['Environment.Exit(0);', 'System.Environment.Exit(0);', 'app.Run();', 'return;', 'throw new System.Exception();', '{ Environment.Exit(0); }']) {
      const { catalog, result } = routeResult(`${setup} ${stop} ${map}`, main);
      assert.equal(catalog.conventionalRoutes.length, 0, `${main}: ${stop}`);
      assert.ok(result.coreConfidence < 0.9, `${main}: ${stop}`);
    }
  }
  const { result } = routeResult(`${setup} if (args.Length > 0) Environment.Exit(0); ${map}`);
  assert.ok(result.coreConfidence < 0.9);
});

test('cov4-04: minimal MapPost after app.Run is excluded, before app.Run is retained', () => {
  const setup = 'var builder = WebApplication.CreateBuilder(args); var app = builder.Build();';
  const map = 'app.MapPost("/save", () => Results.Ok());';
  assert.equal(routeResult(`${setup} app.Run(); ${map}`, false, true).catalog.minimalRoutes.length, 0);
  assert.equal(routeResult(`${setup} ${map} app.Run();`, false, true).catalog.minimalRoutes.length, 1);
});
