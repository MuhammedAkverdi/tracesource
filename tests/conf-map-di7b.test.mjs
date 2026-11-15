import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

// Source-only EF/Refit reproduces the metadata conditions of the lost generic
// repository path without importing customer sources or an expected score set.
function fixture({ closed = true, refit = true, context = true, callback = 'c=>c.BaseAddress=new Uri("https://example.invalid/")', body = 'db=input;rows=input.Set<T>();', field = '', accessibility = 'public', input = 'IStore<Entry>', inherited = false } = {}) {
  return new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="9.0.0"/><PackageReference Include="Refit.HttpClientFactory" Version="7.0.0"/></ItemGroup></Project>'],
    ['App/Program.cs', `using Example;using Refit;using Microsoft.EntityFrameworkCore;using Microsoft.Extensions.DependencyInjection;
var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();
${context ? 'builder.Services.AddDbContext<Database>(o=>o.UseSqlServer("test-source-contract"));' : ''}
builder.Services.AddScoped(typeof(IStore<>),typeof(EntryRepository<>));${closed ? 'builder.Services.AddScoped<EntryRepository<Entry>>();' : ''}
${refit ? `builder.Services.AddRefitClient<IApi>().ConfigureHttpClient(${callback});` : ''}
var app=builder.Build();app.MapControllers();`],
    ['App/Source.cs', `using Microsoft.AspNetCore.Mvc;using Microsoft.EntityFrameworkCore;using Microsoft.Extensions.DependencyInjection;using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Route("ledger")]public class LedgerController:Controller{private readonly ${input} store;public LedgerController(${input} value){store=value;}[HttpGet("")]public object Index()=>View();[HttpGet("read")]public object Read()=>store.Read();}
[Table("Entries",Schema="ledger")]public class Entry{public int Id{get;set;}}
public class Database:DbContext{public Database(DbContextOptions<Database> options):base(options){}public DbSet<Entry> Entries{get;set;}}
public interface IStore<T> where T:class{object Read();}
public class EntryRepository<T>:${inherited ? 'Base,' : ''}IStore<T> where T:class{private readonly Database db;private readonly DbSet<T> rows;${field}${accessibility} EntryRepository(Database input){${body}}public object Read()=>rows.Find(1);}
${inherited ? 'public class Base{private Base(){}}' : ''}
public interface IApi{}public static class Hidden{public static int Value()=>1;public static void Configure(IServiceCollection services){}}`],
    ['App/Views/Ledger/Index.cshtml', '<a id="go" href="/ledger/read">Read</a>'],
  ]);
}
const run = options => createConfidenceMapper(fixture(options), { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } })
  ({ id: 'di7b', page: '/ledger', selector: '#go', interaction: 'click' });
for (const closed of [false, true]) for (const refit of [false, true]) test(`DI7B generic modeled data survives closed=${closed} refit=${refit}`, () => {
  const r = run({ closed, refit });
  assert.ok(r.dataConfidence >= .9, JSON.stringify(r.links.map(l => ({ kind: l.kind, confidence: l.confidence, reasons: l.reasons }))));
  assert.deepEqual(r.links.filter(l => l.kind === 'TABLE').map(l => [l.symbol, l.op]), [['ledger.Entries', 'READ']]);
  assert.ok(r.links.some(l => l.kind === 'REPOSITORY' && l.confidence >= .9));
  assert.ok(r.links.filter(l => ['REPOSITORY', 'DBSET'].includes(l.kind)).every(l => l.confidence >= .9));
  assert.ok(!r.links.some(l => l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
});
for (const [name, options] of [
  ['missing context registration', { context: false }],
  ['opaque captured callback', { callback: 'c=>Hidden.Configure(builder.Services)' }],
  ['captured collection mutation', { callback: 'c=>{builder.Services.Clear();}' }],
  ['private constructor', { accessibility: 'private' }],
  ['additional constructor effect', { body: 'db=input;rows=input.Set<T>();Hidden.Value();' }],
  ['field initializer effect', { field: 'private readonly int value=Hidden.Value();' }],
  ['reference constraint violation', { input: 'IStore<int>' }],
  ['unsupported implicit base constructor', { inherited: true }],
]) test('DI7B source repository remains fail closed: ' + name, () => {
  const r = run(options);
  assert.ok(r.dataConfidence < .9);
  assert.ok(r.links.filter(l => l.kind === 'TABLE').every(l => l.confidence < .9));
});
