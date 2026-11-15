import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {discoverConfMapMetadata} from '../packages/cli/src/conf-map-metadata.js';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture({name='Repository',receiver='IDataPort<Entry>',open=true,body='public object Read()=>db.Set<T>().Find(1);',sets=true,config=false}={}) {
 return new Map([
  ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
  ['App/Source.cs',`using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore; using Microsoft.EntityFrameworkCore.Metadata.Builders; using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Route("ledger")] public class LedgerController:Controller {private readonly ${receiver} store;public LedgerController(${receiver} input){store=input;}
[HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>store.Read();}
[Table("Entries",Schema="ledger")] public class Entry {public int Id {get;set;}}
public class Database:DbContext {${sets?'public DbSet<Entry> Entries {get;set;}':''}${config?'protected override void OnModelCreating(ModelBuilder b){b.ApplyConfiguration(new Config());}':''}}
${config?'public class Config:IEntityTypeConfiguration<Entry>{public void Configure(EntityTypeBuilder<Entry> b){b.ToTable("Configured","ledger");}}':''}
public interface IDataPort<T> {object Read();}
public class ${name}<T>:IDataPort<T> where T:class {protected readonly Database db;public ${name}(Database input){db=input;} ${body}}`],
  ['App/Program.cs',`using Microsoft.Extensions.DependencyInjection; using Example;
var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddScoped<Database>();builder.Services.AddScoped${open?'(typeof(IDataPort<>),typeof('+name+'<>))':'<IDataPort<Entry>,'+name+'<Entry>>()'};
var app=builder.Build();app.MapControllers();app.Run();`],
  ['App/Views/Ledger/Index.cshtml','<a id="go" href="/ledger/read">Read</a>']
 ]);
}
const run=s=>createConfidenceMapper(s,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:[]}})({id:'cov7a',page:'/ledger',selector:'#go',interaction:'click'});
const change=(s,from,to,file='App/Source.cs')=>{assert.ok(s.get(file).includes(from),from);s.set(file,s.get(file).replace(from,to));};
const tables=r=>r.links.filter(l=>l.kind==='TABLE');
const high=(r,table='ledger.Entries',op='READ')=>{
 assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
 assert.deepEqual(tables(r).map(l=>[l.symbol,l.op]),[[table,op]]);
 assert.ok(r.links.some(l=>l.kind==='REPOSITORY'&&l.confidence>=.9));
 assert.ok(r.links.some(l=>l.kind==='DBSET'&&l.confidence>=.9));
};
for(const open of [true,false])test('cov7a direct Set<T> closes unique '+(open?'open':'closed')+' DI at the Roslyn call site',()=>high(run(fixture({open}))));
test('cov7a direct constructed generic receiver',()=>high(run(fixture({receiver:'Repository<Entry>'}))));
test('cov7a inherited closed generic receiver',()=>{
 const s=fixture({receiver:'EntryRepository'});s.set('App/Source.cs',s.get('App/Source.cs')+' public class EntryRepository:Repository<Entry>{public EntryRepository(Database db):base(db){}}');high(run(s));
});
test('cov7a configuration-only entity model binds Set<T>',()=>high(run(fixture({sets:false,config:true})),'ledger.Configured'));
test('cov7a model enrollment and attribute table mapping are independent proofs',()=>{
 const s=fixture({sets:false,config:true});change(s,'b.ToTable("Configured","ledger");','b.HasKey(e=>e.Id);');high(run(s));
});
test('cov7a non-generic KartDeposu is classified from its own EF operation',()=>{
 const s=fixture({name:'KartDeposu',receiver:'KartDeposu'});
 change(s,'public class KartDeposu<T>:IDataPort<T> where T:class','public class KartDeposu:IDataPort<Entry>');
 change(s,'db.Set<T>().Find(1)','db.Set<Entry>().Find(1)');
 change(s,'builder.Services.AddScoped(typeof(IDataPort<>),typeof(KartDeposu<>));','builder.Services.AddScoped<KartDeposu>();','App/Program.cs');high(run(s));
});
test('cov7a async FindAsync AsTask retains READ',()=>{
 const s=fixture({body:'public Task<T> Read()=>db.Set<T>().FindAsync(1).AsTask();'});change(s,'object Read();','Task<T> Read();');high(run(s));
});
test('cov7a Set<T> Where ToListAsync retains READ',()=>high(run(fixture({body:'public object Read()=>db.Set<T>().Where(e=>true).ToListAsync();'}))));
for(const [method,op] of [['Add','INSERT'],['Update','UPDATE'],['Remove','DELETE']])test('cov7a Set<T> '+method+' plus SaveChanges proves '+op,()=>{
 const s=fixture({body:`public object Read(){db.Set<T>().${method}(new Entry() as T);db.SaveChanges();return null;}`});
 // Use an exactly typed method parameter so argument identity is source-bound.
 change(s,'object Read();','object Read(T row);');change(s,'store.Read()','store.Read(new Entry())');
 change(s,'public object Read(){','public object Read(T row){');change(s,'new Entry() as T','row');high(run(s),'ledger.Entries',op);
});
for(const name of ['KartDeposu','EntryStore','EntryDao','EntryGateway'])test('cov7a behavior classifies '+name+' data method as REPOSITORY',()=>high(run(fixture({name}))));
test('cov7a mixed class classifies each method by its own data behavior',()=>{
 const s=fixture({name:'KartDeposu'});change(s,'object Read();','object Read(); object Ping();');change(s,'public object Read()=>db.Set<T>().Find(1);','public object Read()=>db.Set<T>().Find(1); public object Ping()=>42;');
 high(run(s));change(s,'store.Read()','store.Ping()');const r=run(s);assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.symbol?.includes('Ping')));assert.ok(!r.links.some(l=>l.kind==='REPOSITORY'));
});
test('cov7a cached generic DbSet remains capped without framework constructor semantics',()=>{
 const s=fixture();change(s,'db=input;}','db=input;rows=db.Set<T>();}');
 change(s,'protected readonly Database db;','protected readonly Database db;private readonly DbSet<T> rows;');
 change(s,'public object Read()=>db.Set<T>().Find(1);','public object Read()=>rows.Find(1);');
 const r=run(s);assert.ok(r.links.some(l=>l.kind==='REPOSITORY'));assert.ok(r.dataConfidence<.9);
});
test('cov7a DbSet constructor field supplies method behavior without inventing a context binding',()=>{
 const s=fixture({name:'EntryStore'});change(s,'Database input){db=input;}','DbSet<T> input){rows=input;}');
 change(s,'protected readonly Database db;','private readonly DbSet<T> rows;');change(s,'db.Set<T>().Find(1)','rows.Find(1)');
 const r=run(s);assert.ok(r.links.some(l=>l.kind==='REPOSITORY'));assert.ok(r.dataConfidence<.9);
});
for(const [label,body] of [
 ['Dapper','return conn.Query<Entry>("SELECT * FROM ledger.Entries");'],
 ['ADO','using var cmd=new System.Data.SqlClient.SqlCommand("SELECT * FROM ledger.Entries",conn);return cmd.ExecuteScalar();']
])test('cov7a '+label+' behavior classifies a non-generic EntryGateway',()=>{
 const s=fixture({name:'EntryGateway',receiver:'EntryGateway'});
 change(s,'using Microsoft.AspNetCore.Mvc;','using System.Data; using Dapper; using Microsoft.AspNetCore.Mvc;');
 change(s,'protected readonly Database db;public EntryGateway(Database input){db=input;} public object Read()=>db.Set<T>().Find(1);',
  `private readonly IDbConnection conn;public EntryGateway(IDbConnection input){conn=input;} public object Read(){${body}}`);
 change(s,'public class EntryGateway<T>:IDataPort<T> where T:class','public class EntryGateway:IDataPort<Entry>');
 change(s,'builder.Services.AddScoped(typeof(IDataPort<>),typeof(EntryGateway<>));','builder.Services.AddScoped<EntryGateway>();','App/Program.cs');
 if(label==='ADO')s.set('App/Source.cs',s.get('App/Source.cs').replaceAll('IDbConnection','System.Data.SqlClient.SqlConnection'));
 const r=run(s);
 assert.ok(r.links.some(l=>l.kind==='REPOSITORY'),JSON.stringify(r));
 // Classification must not manufacture a connection/DI binding without DLLs.
 assert.ok(r.dataConfidence<.9);
});
for(const [label,mutate] of [
 ['unbound generic receiver',s=>change(s,'IDataPort<Entry> store','IDataPort<T> store')],
 ['fake Set owner',s=>{change(s,'Database:DbContext','Database');s.set('App/Source.cs',s.get('App/Source.cs')+' public class FakeSet<T>{public object Find(int key)=>null;}');change(s,'public DbSet<Entry> Entries {get;set;}','public FakeSet<T> Set<T>()=>new FakeSet<T>();');}],
 ['entity absent from context model',s=>change(s,'public DbSet<Entry> Entries {get;set;}','')],
 ['raw SQL mixed with Set',s=>change(s,'public object Read()=>db.Set<T>().Find(1);','public object Read(){db.Database.ExecuteSqlRaw("DELETE FROM Other");return db.Set<T>().Find(1);}')],
 ['custom Set on context',s=>change(s,'Database:DbContext {','Database:DbContext {public DbSet<T> Set<T>() where T:class=>null;')],
 ['generic constraint mismatch',s=>change(s,'where T:class','where T:class,IDisposable')],
 ['multiple concrete contexts',s=>s.set('App/Source.cs',s.get('App/Source.cs')+' public class OtherDatabase:Database{}')],
 ['dynamic receiver',s=>change(s,'IDataPort<Entry> store','dynamic store')],
 ['unsaved write',s=>change(s,'public object Read()=>db.Set<T>().Find(1);','public object Read(){db.Set<T>().Add(null);return null;}')]
])test('cov7a generic path fails closed: '+label,()=>{const s=fixture();mutate(s);const r=run(s);assert.ok(r.dataConfidence<.9,JSON.stringify(r));assert.ok(tables(r).every(l=>l.confidence<.9));});
test('cov7a R9 last unconditional open registration wins',()=>{
 const s=fixture();
 s.set('App/Source.cs',s.get('App/Source.cs')+' public class Other<T>:Repository<T> where T:class {public Other(Database db):base(db){}}');
 change(s,'var app=','builder.Services.AddScoped(typeof(IDataPort<>),typeof(Other<>));var app=','App/Program.cs');
 const r=run(s);high(r);
 assert.ok(r.links.some(l=>l.kind==='REPOSITORY'&&l.reasons.includes('DI_LAST_REGISTRATION_WINS')),JSON.stringify(r.links));
});
for(const [name,body,extra] of [
 ['KartDeposu','public object Read()=>rows.ToList();','private readonly List<T> rows=new List<T>();'],
 ['Repository','public object Read()=>client.GetStringAsync("https://example.invalid");','private readonly System.Net.Http.HttpClient client=new System.Net.Http.HttpClient();']
])test('cov7a '+name+' without database behavior preserves its historical role and supplies no table proof',()=>{
 const s=fixture({name,body:extra+body});const r=run(s);assert.equal(r.links.some(l=>l.kind==='REPOSITORY'),name==='Repository',JSON.stringify(r));assert.equal(tables(r).some(l=>l.confidence>=.9),false);
});
for(const body of ['public object Read()=>db.Entries;','public object Read()=>db;'])test('cov7a holding a context without an executed data method is SERVICE: '+body,()=>{
 const s=fixture({name:'EntryGateway',body});const r=run(s);assert.equal(r.links.some(l=>l.kind==='REPOSITORY'),false,JSON.stringify(r));
});
for(const [label,mutate] of [
 ['direct Set',()=>{}],
 ['closed DI',s=>change(s,'builder.Services.AddScoped(typeof(IDataPort<>),typeof(Repository<>));','builder.Services.AddScoped<IDataPort<Entry>,Repository<Entry>>();','App/Program.cs')],
 ['cached DbSet',s=>{
  change(s,'db=input;}','db=input;rows=db.Set<T>();}');
  change(s,'protected readonly Database db;','protected readonly Database db;private readonly DbSet<T> rows;');
  change(s,'public object Read()=>db.Set<T>().Find(1);','public object Read()=>rows.Find(1);');
 }],
 ['configuration-only model',s=>{change(s,'public DbSet<Entry> Entries {get;set;}','protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Entries","ledger");}');}],
 ['FindAsync AsTask',s=>{change(s,'object Read();','Task<T> Read();');change(s,'public object Read()=>db.Set<T>().Find(1);','public Task<T> Read()=>db.Set<T>().FindAsync(1).AsTask();');}],
 ['Where ToListAsync',s=>change(s,'db.Set<T>().Find(1)','db.Set<T>().Where(e=>true).ToListAsync()')],
 ['reject absent model',s=>change(s,'public DbSet<Entry> Entries {get;set;}','')],
 ['reject custom Set',s=>change(s,'Database:DbContext {','Database:DbContext {public DbSet<T> Set<T>() where T:class=>null;')],
 ['reject raw SQL',s=>change(s,'public object Read()=>db.Set<T>().Find(1);','public object Read(){db.Database.ExecuteSqlRaw("DELETE FROM Other");return db.Set<T>().Find(1);}')],
 ['R9 last unconditional open registration',s=>{
  s.set('App/Source.cs',s.get('App/Source.cs')+' public class Other<T>:Repository<T> where T:class{public Other(Database db):base(db){}}');
  change(s,'var app=','builder.Services.AddScoped(typeof(IDataPort<>),typeof(Other<>));var app=','App/Program.cs');
 }]
])test('cov7a '+label+' uses real offline EF metadata when available',t=>{
 const root=mkdtempSync(join(tmpdir(),'trace-cov7a-'));
 try{
  const s=fixture();mutate(s);const metadata=discoverConfMapMetadata(root,s);
  if(!metadata.semanticBinaries.length){t.skip('offline EF metadata unavailable');return;}
  const r=createConfidenceMapper(s,{semantic:true,metadata})({id:'cov7a-binary',page:'/ledger',selector:'#go',interaction:'click'});
  if(label.startsWith('reject')){assert.ok(r.dataConfidence<.9,JSON.stringify(r));assert.ok(tables(r).every(l=>l.confidence<.9));}
  else {high(r);if(label.startsWith('R9'))assert.ok(r.links.some(l=>l.kind==='REPOSITORY'&&l.reasons.includes('DI_LAST_REGISTRATION_WINS')),JSON.stringify(r.links));}
 }finally{assert.ok(root.startsWith(join(tmpdir(),'trace-cov7a-')));rmSync(root,{recursive:true,force:true});}
});
