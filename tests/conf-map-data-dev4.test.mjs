import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {discoverConfMapMetadata} from '../packages/cli/src/conf-map-metadata.js';

function fixture({field=false,open=false}={}) {
 return new Map([
  ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
  ['App/Source.cs',`using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Route("ledger")] public class LedgerController:Controller {private readonly IStore<Entry> store;public LedgerController(IStore<Entry> input){store=input;}
[HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>store.Read();}
[Table("Entries",Schema="ledger")] public class Entry {public int Id {get;set;}}
public class Database:DbContext {public DbSet<Entry> Entries {get;set;}}
public interface IStore<T> {object Read();}
public class Store<T>:IStore<T> where T:class {private readonly Database db; private readonly DbSet<T> rows;
public Store(Database input){db=input; rows=${field?'db':'input'}.Set<T>();}
public object Read()=>rows.Find(1);}`],
  ['App/Program.cs',`using Microsoft.Extensions.DependencyInjection; using Example;
var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers(); builder.Services.AddScoped${open?'(typeof(IStore<>),typeof(Store<>))':'<IStore<Entry>,Store<Entry>>()'};
var app=builder.Build(); app.MapControllers(); app.Run();`],
  ['App/Views/Ledger/Index.cshtml','<a id="go" href="/ledger/read">Read</a>']
 ]);
}
const run=s=>createConfidenceMapper(s,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:[]}})({id:'dev4',page:'/ledger',selector:'#go',interaction:'click'});
const change=(s,from,to)=>{const before=s.get('App/Source.cs');assert.ok(before.includes(from),'fixture mutation must apply: '+from);s.set('App/Source.cs',before.replace(from,to));};
for(const [field,open] of [[false,false],[true,false],[true,true]])test('closed generic source + unique '+(open?'open':'closed')+' DI + readonly '+(field?'context field':'constructor parameter')+' preserves one explicit table',()=>{
 const r=run(fixture({field,open}));
 // Closed MS.DI activation now requires a registered context and constructor
 // evidence. This source-only fixture deliberately provides neither.
 assert.ok(open ? r.dataConfidence>=.9 : r.dataConfidence<.9,JSON.stringify(r));
 if(!open)assert.ok(r.links.some(l=>l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
 assert.deepEqual(r.links.filter(l=>l.kind==='TABLE').map(l=>l.symbol),['ledger.Entries']);
 assert.ok(r.links.filter(l=>l.kind==='TABLE').every(l=>l.reasons.includes('CLOSED_GENERIC_SOURCE_BINDING')));
 if(open)assert.ok(r.links.some(l=>l.reasons.includes('DI_SOURCE_BINDING_INDEPENDENT')));
});
test('async virtual generic implementation retains a proven closed DI and cached-set path',()=>{
 const s=fixture({field:true,open:true});
 change(s,'object Read();','Task<T> Read();');
 change(s,'public object Read()=>rows.Find(1);','public virtual async Task<T> Read()=>await rows.FindAsync(1);');
 const r=run(s);assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
 assert.deepEqual(r.links.filter(l=>l.kind==='TABLE').map(l=>[l.symbol,l.op]),[['ledger.Entries','READ']]);
});
test('a direct nonvirtual closed generic source call uses its exact declaration and modeled data',()=>{
 const s=fixture();change(s,'IStore<Entry> store','Store<Entry> store');change(s,'LedgerController(IStore<Entry> input)','LedgerController(Store<Entry> input)');const r=run(s);
 assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
 assert.ok(r.links.some(l=>l.reasons.includes('SOURCE_CALL_WITH_MODELED_DATA')));
});
for(const [name,mutate] of [
 ['shadow DbSet',s=>s.set('App/Shadow.cs','namespace Example; public class DbSet<T>{public object Find(int id)=>null;}')],
 ['duplicate entity identity',s=>s.set('App/Shadow.cs','namespace Example; public class Entry{}')],
 ['ambiguous entity name',s=>{s.set('App/Shadow.cs','namespace Other; public class Entry{}');change(s,'namespace Example;','using Other; namespace Example;');}],
 ['local terminal extension',s=>s.set('App/Shadow.cs','public static class Shadow {public static object Find<T>(this object x,int id)=>null;}')],
 ['custom context Set',s=>change(s,'Database:DbContext {','Database:DbContext {public DbSet<T> Set<T>() where T:class => null;')],
 ['local Set extension',s=>s.set('App/Shadow.cs','using Example; public static class Shadow {public static object Set<T>(this Database db)=>null;}')],
 ['conditional DI',s=>s.set('App/Program.cs',s.get('App/Program.cs').replace('builder.Services.AddScoped','if(args.Length>0)builder.Services.AddScoped'))],
 ['two DI implementations',s=>{s.set('App/Program.cs',s.get('App/Program.cs').replace('var app=', 'if(args.Length>0)builder.Services.AddScoped<IStore<Entry>,OtherStore>(); var app='));s.set('App/Other.cs','using Example; public class OtherStore:IStore<Entry>{public object Read()=>null;}');}],
 ['two registrations of one implementation',s=>s.set('App/Program.cs',s.get('App/Program.cs').replace('var app=', 'builder.Services.AddScoped<IStore<Entry>,Store<Entry>>(); var app='))],
 ['conditional cached set',s=>change(s,'rows=input.Set<T>();','if(input!=null)rows=input.Set<T>();')],
 ['early constructor exit',s=>change(s,'db=input; rows=input.Set<T>();','db=input; if(input==null)return; rows=input.Set<T>();')],
 ['reassigned constructor parameter',s=>change(s,'db=input; rows=input.Set<T>();','db=input; input=null; rows=input.Set<T>();')],
 ['context passed by ref',s=>change(s,'rows=input.Set<T>();','Mutate(ref db); rows=db.Set<T>();')],
 ['cached set passed by ref',s=>change(s,'rows=input.Set<T>();','rows=input.Set<T>(); Mutate(ref rows);')],
 ['derived context can override the model',s=>s.set('App/Other.cs','using Microsoft.EntityFrameworkCore; namespace Example; public class OtherDatabase:Database{protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Other");}}')],
 ['two constructors',s=>change(s,'public Store(Database input)', 'public Store(){} public Store(Database input)')],
 ['reassigned context',s=>change(s,'db=input; rows=db.Set<T>();','db=input; db=null; rows=db.Set<T>();')],
 ['unknown generic argument',s=>change(s,'IStore<Entry> store','IStore<Missing> store')],
 ['abstract DI implementation',s=>change(s,'public class Store<T>','public abstract class Store<T>')],
 ['different EF major',s=>s.set('App/App.csproj',s.get('App/App.csproj').replace('9.0.9','88.0.0'))]
])test('generic evidence remains fail-closed: '+name,()=>{
 const s=fixture({field:name==='reassigned context'});mutate(s);const r=run(s);
 assert.ok(r.chainConfidence<.9,JSON.stringify(r));
 assert.ok(r.links.filter(l=>l.kind==='TABLE').every(l=>l.confidence<.9));
});
for(const [label,mutate] of [
 ['extra implementation constraint',s=>change(s,'where T:class','where T:class,new()')],
 ['non-assignable implementation',s=>change(s,'Store<T>:IStore<T>','Store<T>')]
])test('open DI contract stops: '+label,()=>{
 const s=fixture({open:true});mutate(s);const r=run(s);
 assert.ok(r.dataConfidence<.9,JSON.stringify(r));
});
test('open DI rejects reordered generic contract arguments',()=>{
 const s=fixture({open:true});
 s.set('App/Source.cs',s.get('App/Source.cs').replaceAll('IStore<Entry>','IStore<Entry,OtherEntry>')
  .replace('interface IStore<T>','interface IStore<T,U>').replace('Store<T>:IStore<T>','Store<T,U>:IStore<U,T>')+' public class OtherEntry{}');
 s.set('App/Program.cs',s.get('App/Program.cs').replace('typeof(IStore<>)','typeof(IStore<,>)').replace('typeof(Store<>)','typeof(Store<,>)'));
 const r=run(s);assert.ok(r.dataConfidence<.9,JSON.stringify(r));
});

function configuredFixture(other=false){
 const s=fixture({field:true,open:true});
 change(s,'Database:DbContext {','Database:DbContext {protected override void OnModelCreating(ModelBuilder b){base.OnModelCreating(b);b.ApplyConfiguration(new Config());}');
 s.set('App/Source.cs',s.get('App/Source.cs')+`
 public class OtherEntry {public int Id {get;set;}}
 public class Config:IEntityTypeConfiguration<${other?'OtherEntry':'Entry'}> {
 public void Configure(Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<${other?'OtherEntry':'Entry'}> b){
 b.ToTable("Override","ledger"); b.HasKey(x=>x.Id); b.Property(x=>x.Id).IsRequired().HasMaxLength(20);
 }}`);
 return s;
}
for(const other of [false,true])test('declarative ApplyConfiguration proves '+(other?'an unrelated entity leaves the attribute intact':'the explicit table override'),()=>{
 const r=run(configuredFixture(other));assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
 assert.deepEqual(r.links.filter(l=>l.kind==='TABLE').map(l=>l.symbol),[other?'ledger.Entries':'ledger.Override']);
});
for(const [name,mutate] of [
 ['conditional application',s=>change(s,'b.ApplyConfiguration(new Config());','if(System.DateTime.Now.Ticks>0)b.ApplyConfiguration(new Config());')],
 ['conditional mapping',s=>change(s,'b.ToTable("Override","ledger");','if(System.DateTime.Now.Ticks>0)b.ToTable("Override","ledger");')],
 ['unknown model effects',s=>change(s,'b.ToTable("Override","ledger");','b.Metadata.Model.ToString(); b.ToTable("Override","ledger");')],
 ['dynamic table',s=>change(s,'b.ToTable("Override","ledger");','b.ToTable(System.DateTime.Now.ToString(),"ledger");')],
 ['empty table',s=>change(s,'b.ToTable("Override","ledger");','b.ToTable("","ledger");')],
 ['unknown entity property',s=>change(s,'b.HasKey(x=>x.Id);','b.HasKey(x=>x.Missing);')],
 ['unsupported generic HasKey',s=>change(s,'b.HasKey(x=>x.Id);','b.HasKey<Entry>(x=>x.Id);')],
 ['custom config constructor',s=>change(s,'public class Config:IEntityTypeConfiguration<Entry> {','public class Config:IEntityTypeConfiguration<Entry> {public Config(){}')],
 ['missing Configure contract',s=>change(s,'public void Configure(','private void Configure(')],
 ['shadow configuration interface',s=>s.set('App/Shadow.cs','namespace Example; public interface IEntityTypeConfiguration<T>{}')],
 ['shadow configuration extension',s=>s.set('App/Shadow.cs','public static class Shadow{public static void ApplyConfiguration(this object b,object c){}}')],
 ['two competing tables',s=>change(s,'b.ApplyConfiguration(new Config());','b.ApplyConfiguration(new Config());b.Entity<Entry>().ToTable("Other");')],
 ['inactive model method',s=>change(s,'protected override void OnModelCreating','protected void OnModelCreating')]
])test('declarative config fails closed: '+name,()=>{
 const s=configuredFixture();mutate(s);const r=run(s);assert.ok(r.dataConfidence<.9,JSON.stringify(r));
 assert.ok(r.links.filter(l=>l.kind==='TABLE').every(l=>l.confidence<.9));
});
for(const [name,requested,cached,high] of [
 ['foreign-major bytes stay unused; supported source contract', '8.0.0','9.0.9',true],
 ['compatible but corrupt cache blocks source fallback','8.0.0','8.0.1',false],
 ['unknown cache entry blocks source fallback','8.0.0','broken',false],
 ['unsupported declared major cannot use the source contract','88.0.0','9.0.9',false]
])test('EF source contract versus package substitution: '+name,()=>{
 const root=mkdtempSync(join(tmpdir(),'trace-dev4-cache-')),previous=process.env.NUGET_PACKAGES;
 try{
  process.env.NUGET_PACKAGES=root;mkdirSync(join(root,'microsoft.entityframeworkcore.relational',cached),{recursive:true});
  const s=configuredFixture();s.set('App/App.csproj',s.get('App/App.csproj').replace('9.0.9',requested));
  const metadata=discoverConfMapMetadata(root,s);
  assert.equal(metadata.semanticBinaries.length,0);
  assert.equal(metadata.semanticBinaries.some(b=>b.evidence==='PACKAGE_VERSION_SUBSTITUTED'),false);
  const r=createConfidenceMapper(s,{semantic:true,metadata})({id:'cache',page:'/ledger',selector:'#go',interaction:'click'});
  assert.equal(r.dataConfidence>=.9,high,JSON.stringify(r));
  if(high){assert.ok(metadata.warnings.some(w=>w.code==='CONF_MAP_SOURCE_API_CONTRACT_ONLY'));assert.ok(r.links.filter(l=>l.kind==='TABLE').every(l=>l.reasons.includes('KNOWN_API_MODEL')));}
 }finally{if(previous===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=previous;
  assert.ok(root.startsWith(join(tmpdir(),'trace-dev4-cache-')));rmSync(root,{recursive:true,force:true});}
});
for(const parameter of ['T','TEntity'])test('generic namespace token preserves fail-closed identity: '+parameter,()=>{
 const s=new Map([
  ['App/App.csproj',fixture().get('App/App.csproj')],
  ['App/Source.cs',`using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore;
 namespace Example {
 [Route("ledger")] public class LedgerController:Controller {private readonly IStore<Row> store;public LedgerController(IStore<Row> input){store=input;}
 [HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>store.Read();}
 public class Row{public int Id{get;set;}} public interface IStore<${parameter}>{object Read();}
 public class Store<${parameter}>:IStore<${parameter}> where ${parameter}:class {private readonly DbSet<${parameter}> rows;
 public Store(Anchor.T.Database db){rows=db.Set<${parameter}>();} public object Read()=>rows.Find(1);}
 }
 namespace Anchor.T {public class Database:DbContext {public DbSet<global::Example.Row> Rows{get;set;}
 protected override void OnModelCreating(ModelBuilder b){b.Entity<global::Example.Row>().ToTable("Actual");}}}
 namespace Anchor.Example.Row {public class Database:DbContext {public DbSet<global::Example.Row> Rows{get;set;}
 protected override void OnModelCreating(ModelBuilder b){b.Entity<global::Example.Row>().ToTable("Wrong");}}}`],
  ['App/Program.cs','using Microsoft.Extensions.DependencyInjection; using Example; var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddScoped<IStore<Row>,Store<Row>>();var app=builder.Build();app.MapControllers();app.Run();'],
  ['App/Views/Ledger/Index.cshtml','<a id="go" href="/ledger/read">Read</a>']
 ]);
 const r=run(s),tables=r.links.filter(l=>l.kind==='TABLE');
 if(parameter==='T'){
  assert.ok(r.dataConfidence<.9,JSON.stringify(r));assert.ok(tables.every(l=>l.confidence<.9));
  assert.ok(r.links.some(l=>l.reasons.includes('GENERIC_TYPE_SUBSTITUTION_UNVERIFIED')));
 }else{
  assert.ok(r.dataConfidence<.9,JSON.stringify(r));assert.deepEqual(tables.map(l=>l.symbol),['Actual']);
  assert.ok(r.links.some(l=>l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
 }
});
