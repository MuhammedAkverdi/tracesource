import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { buildEfModel } from '../scripts/conf-efmodel/index.mjs';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

// Independent synthetic application, real locally available EF reference metadata.
const sources = new Map([
 ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
 ['App/Source.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Microsoft.Extensions.DependencyInjection;
namespace Sample;
[Route("items")] public class ItemsController : Controller {
 private readonly ReaderService reader;
 [HttpGet("")] public object Index() => View();
 [HttpGet("read")] public object Read() => reader.Read();
 [HttpGet("alias")] public object Alias() => reader.Alias();
 [HttpGet("two")] public object Two() => reader.Two();
 [HttpGet("direct")] public object Direct() => reader.Direct();
 [HttpPost("insert")] public object Insert() { reader.Insert(new Row()); return Ok(); }
 [HttpPost("mutate")] public object Mutate() { reader.Mutate(); return Ok(); }
 [HttpGet("multi")] public object Multi() => reader.Multi();
}
public class ReaderService {
 private readonly IStockRepository repo; private readonly StoreContext db; public ReaderService(IStockRepository input,StoreContext context){repo=input;db=context;}
 public object Read() => repo.Read(1);
 public object Alias() => repo.Alias();
 public object Two() => new { Left = repo.Read(1), Right = repo.Read(2) };
 public object Direct() => db.Rows.ToList();
 public void Insert(Row row) => repo.Insert(row);
 public void Mutate() => repo.Mutate();
 public object Multi() => repo.Multi();
}
public interface IStockRepository { object Read(int key); object Read(string key); object Alias(); void Insert(Row row); void Mutate(); object Multi(); }
public class StockRepository : IStockRepository {
 private readonly StoreContext db;
 public object Read(int key) => db.Rows.Where(r => r.Id == key).ToList();
 public object Read(string key) => db.Logs.ToList();
 public object Alias() { var query = db.Rows; return query.ToList(); }
 public void Insert(Row row) { db.Rows.Add(row); db.SaveChanges(); }
 public void Mutate() { var row = db.Rows.First(); row.Value = "PRIVATE_VALUE"; db.SaveChanges(); }
 public object Multi() => new { Rows = db.Rows.ToList(), Logs = db.Logs.ToList() };
}
public class Row { public int Id {get;set;} public string Value {get;set;} }
public class Log { public int Id {get;set;} }
public class StoreContext : DbContext {
 public DbSet<Row> Rows {get;set;} public DbSet<Log> Logs {get;set;}
 protected override void OnModelCreating(ModelBuilder model) { model.ApplyConfiguration(new RowConfig()); model.ApplyConfiguration(new LogConfig()); }
}
public class RowConfig : IEntityTypeConfiguration<Row> { public void Configure(EntityTypeBuilder<Row> b) => b.ToTable("Items", "store"); }
public class LogConfig : IEntityTypeConfiguration<Log> { public void Configure(EntityTypeBuilder<Log> b) => b.ToTable("Events", "store"); }
public class Startup { public void Configure(IServiceCollection services) { services.AddScoped<IStockRepository, StockRepository>(); services.AddScoped<ReaderService>(); services.AddScoped<StoreContext>(); } }
`],
 ['App/Views/Items/Index.cshtml', '<a id="read" href="/items/read"></a><a id="alias" href="/items/alias"></a><a id="two" href="/items/two"></a><a id="direct" href="/items/direct"></a><a id="multi" href="/items/multi"></a><form method="post" action="/items/insert"><button id="insert" type="submit"></button></form><form method="post" action="/items/mutate"><button id="mutate" type="submit"></button></form>']
]);
const root = mkdtempSync(join(tmpdir(), 'trace-map-ef-'));
let metadata, model, mapper;
test.before(() => {
 metadata = discoverConfMapMetadata(root, sources);
 model = buildEfModel(sources, { binaries: metadata.semanticBinaries });
 assert.ok(model.projects.every(p => p.status === 'AVAILABLE' && p.errors === 0));
 mapper = createConfidenceMapper(sources, { semantic: true, metadata, efModel: model });
});
test.after(() => rmSync(root, { recursive: true, force: true }));
const input = name => ({ id: 'synthetic', page: '/items', selector: '#' + name, interaction: 'click' });
const tables = result => result.links.filter(l => l.kind === 'TABLE');

test('semantic overload + DI + EF CRUD select only the actual read table', () => {
 const r = mapper(input('read'));
 assert.deepEqual(tables(r).map(l => [l.symbol, l.op]), [['store.Items', 'READ']]);
 assert.ok(r.chainConfidence >= .9);
 assert.ok(r.links.find(l => l.kind === 'REPOSITORY').symbol.includes('Read(int'));
 assert.ok(tables(r).every(l => l.reasons.includes('EF_STATIC_DATA_PATH_RESOLVED')));
});
test('EF aliases and direct service contexts resolve without a repository-name heuristic', () => {
 for (const name of ['alias', 'direct']) {
  const r = mapper(input(name));
  assert.deepEqual(tables(r).map(l => [l.symbol, l.op]), [['store.Items', 'READ']]);
  assert.ok(r.chainConfidence >= .9, name);
 }
});
test('multiple fully resolved repository calls retain all source branches without a blanket penalty', () => {
 const r = mapper(input('two'));
 assert.equal(r.links.filter(l => l.kind === 'REPOSITORY').length, 2);
 assert.equal(tables(r).length, 2); assert.ok(r.chainConfidence >= .9);
});
test('same-context local write effects and SaveChanges resolve every CRUD effect', () => {
 for (const [name, ops] of [['insert',['INSERT']], ['mutate',['READ','UPDATE']]]) {
  const r = mapper(input(name));
  assert.deepEqual(tables(r).map(l => l.op).sort(), ops);
  assert.ok(r.dataConfidence >= .9); assert.ok(r.coreConfidence >= .9);
  assert.ok(!r.links.some(l => l.reasons.includes('EF_SAVE_CHANGES_TRACKER_SCOPE_UNKNOWN')));
  assert.equal(JSON.stringify(r).includes('PRIVATE_VALUE'), false);
 }
});
test('independently resolved multi-table effects retain every table without a count penalty', () => {
 const r = mapper(input('multi'));
 assert.deepEqual(tables(r).map(l => [l.symbol, l.op]).sort(), [['store.Events','READ'],['store.Items','READ']]);
 assert.ok(r.dataConfidence >= .9); assert.ok(tables(r).every(l => l.confidence >= .9));
});

test('an unverified EF method never promotes its individually resolved table effects', () => {
 const partial = structuredClone(model);
 const method = partial.methods.find(m => m.type === 'Sample.StockRepository' && m.method === 'Multi');
 assert.ok(method.effects.every(e => e.status === 'RESOLVED'));
 method.status = 'UNVERIFIED'; method.reasons.push('EF_TRACKER_CALL_SCOPE_UNKNOWN');
 const r = createConfidenceMapper(sources, { semantic: true, metadata, efModel: partial })(input('multi'));
 assert.ok(r.dataConfidence < .7); assert.ok(tables(r).every(l => l.confidence < .7));
 assert.ok(r.links.some(l => l.kind === 'UNRESOLVED' && l.segment === 'DATA'));
});
test('source/EF mapping disagreement keeps both candidates low instead of selecting a winner', () => {
 const conflict = structuredClone(model);
 const method = conflict.methods.find(m => m.type === 'Sample.StockRepository' && m.method === 'Read' && m.parameterTypes[0] === 'int');
 method.effects[0].table = 'Other';
 const r = createConfidenceMapper(sources, { semantic: true, metadata, efModel: conflict })(input('read'));
 assert.deepEqual(tables(r).map(l => l.symbol).sort(), ['store.Items','store.Other']);
 assert.ok(r.dataConfidence < .7); assert.ok(tables(r).every(l => l.reasons.includes('SOURCE_EF_MAPPING_CONFLICT')));
});
test('missing EF method identity falls back explicitly and cannot reuse a sibling overload', () => {
 const missing = structuredClone(model);
 missing.methods = missing.methods.filter(m => !(m.type === 'Sample.StockRepository' && m.method === 'Read' && m.parameterTypes[0] === 'int'));
 const r = createConfidenceMapper(sources, { semantic: true, metadata, efModel: missing })(input('read'));
 assert.ok(r.dataConfidence < .7); assert.ok(r.links.some(l => l.reasons.includes('EF_METHOD_UNRESOLVED')));
 assert.ok(tables(r).every(l => l.symbol !== 'store.Events'));
});

test('a source ToTable without schema agrees with the semantic default schema', () => {
 const inherited = new Map(sources);
 inherited.set('App/Source.cs', inherited.get('App/Source.cs').replace('model.ApplyConfiguration(new RowConfig());', 'model.HasDefaultSchema("store"); model.ApplyConfiguration(new RowConfig());').replace('b.ToTable("Items", "store")', 'b.ToTable("Items")'));
 const r = createConfidenceMapper(inherited, { semantic: true, metadata })(input('read'));
 assert.deepEqual(tables(r).map(l => [l.symbol,l.op]), [['store.Items','READ']]);
 assert.ok(r.chainConfidence >= .9); assert.equal(JSON.stringify(r).includes('SOURCE_EF_MAPPING_CONFLICT'), false);
});

test('R9 resolved EF effects follow the last unconditional DI implementation', () => {
 const ambiguous = new Map(sources);
 ambiguous.set('App/Source.cs', ambiguous.get('App/Source.cs').replace('services.AddScoped<IStockRepository, StockRepository>();', 'services.AddScoped<IStockRepository, StockRepository>(); services.AddScoped<IStockRepository, OtherRepository>();') + '\npublic class OtherRepository : StockRepository {}');
 const r = createConfidenceMapper(ambiguous, { semantic: true, metadata })(input('read'));
 assert.ok(r.chainConfidence >= .9,JSON.stringify(r.links)); assert.ok(r.dataConfidence >= .9);
 assert.ok(r.links.some(l => l.reasons.includes('DI_LAST_REGISTRATION_WINS')));
 assert.ok(!r.links.some(l => l.reasons.includes('DI_MULTIPLE_IMPLEMENTATIONS')));
 assert.ok(tables(r).every(l => l.confidence >= .9));
});
