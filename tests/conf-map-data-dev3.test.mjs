import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

function fixture({ body='db.Entries.Find(1)', registration='builder.Services.AddScoped<IStore,Store>();', declaration='public DbSet<Entry> Entries {get;set;}' }={}) {
 return new Map([
  ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
  ['App/Source.cs',`using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Route("ledger")] public class LedgerController:Controller {private readonly IStore store;public LedgerController(IStore input){store=input;}
[HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>store.Read();}
[Table("Entries",Schema="ledger")] public class Entry {public int Id {get;set;}}
public class Database:DbContext {
${declaration}
}
public interface IStore {object Read();}
public class Store:IStore {private readonly Database db; public object Read()=>${body};}`],
  ['App/Program.cs',`using Microsoft.Extensions.DependencyInjection; using Example;
var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers(); ${registration} var app=builder.Build(); app.MapControllers(); app.Run();`],
  ['App/Views/Ledger/Index.cshtml','<a id="go" href="/ledger/read">Read</a>']
 ]);
}
const run=s=>createConfidenceMapper(s,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:[]}})({id:'dev3',page:'/ledger',selector:'#go',interaction:'click'});
const rows=(r,kind)=>r.links.filter(l=>l.kind===kind&&l.symbol);
function backend(s, name='Store') {
 const catalog=buildConfidenceCatalog(s,{semantic:true});
 const link=(kind,file,line,symbol,confidence,reasons,extra={})=>({kind,file,line,symbol,confidence,reasons,...extra});
 const missing=(kind,reason)=>link(kind,null,null,null,0,[reason]);
 const type=catalog.types.find(t=>t.name===name),links=[];
 createBackendMapper(catalog,s,{link,missing})({type,method:type.methods.find(m=>m.name==='Read'),verb:'GET'},links);
 return {links};
}
test('Set<T> uses the declared DbSet property line, including cached generic fields',()=>{
 for(const cached of [false,true]) {
  const s=fixture({body:'db.Set<Entry>().Find(1)'});
  if(cached)s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Store:IStore {private readonly Database db; public object Read()=>db.Set<Entry>().Find(1);}',
   'public class Store<T>:IStore {private readonly DbSet<T> rows; public Store(Database db){rows=db.Set<T>();} public object Read()=>rows.Find(1);}'));
  if(cached)s.set('App/Program.cs',s.get('App/Program.cs').replace('IStore,Store>','IStore,Store<Entry>>'));
  const r=cached?run(s):backend(s),set=rows(r,'DBSET');
  assert.equal(set.length,1,JSON.stringify(r));assert.equal(set[0].file,'App/Source.cs');assert.equal(set[0].line,7);
  assert.match(set[0].symbol,/Database\.Entries: DbSet<Entry>/);
  assert.deepEqual(rows(r,'TABLE').map(l=>l.symbol),['ledger.Entries']);
 }
});
test('Set<T> without a DbSet property retains call location and explicit fallback reason',()=>{
 const r=backend(fixture({body:'db.Set<Entry>().Find(1)',declaration:''})),set=rows(r,'DBSET');
 assert.equal(set.length,1);assert.match(set[0].symbol,/Set<Entry>/);assert.ok(set[0].reasons.includes('DBSET_PROPERTY_NOT_DECLARED'));
});
test('Set<T> declaration location follows the context file, not the caller file',()=>{
 const s=fixture({body:'db.Set<Entry>().Find(1)'});
 s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Database:DbContext {\npublic DbSet<Entry> Entries {get;set;}\n}',''));
 s.set('App/Database.cs','using Microsoft.EntityFrameworkCore; namespace Example;\npublic class Database:DbContext {\npublic DbSet<Entry> Entries {get;set;}\n}');
 const set=rows(backend(s),'DBSET');assert.equal(set.length,1);assert.equal(set[0].file,'App/Database.cs');assert.equal(set[0].line,3);
});
test('inline context mapping takes precedence over an inactive configuration from another context',()=>{
 const s=fixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('public DbSet<Entry> Entries {get;set;}',
  'public DbSet<Entry> Entries {get;set;} protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Active","ledger");}')+
  ' public class OtherConfig:IEntityTypeConfiguration<Entry>{public void Configure(Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<Entry> b){b.ToTable("Wrong");}} public class OtherDatabase:DbContext{protected override void OnModelCreating(ModelBuilder b){b.ApplyConfiguration(new OtherConfig());}}');
 assert.deepEqual(rows(backend(s),'TABLE').map(l=>l.symbol),['ledger.Active']);
});
test('a same-name entity in another namespace never contributes its table',()=>{
 const s=fixture();s.set('App/Other.cs','using System.ComponentModel.DataAnnotations.Schema; namespace Other; [Table("Wrong")] public class Entry {}');
 assert.deepEqual(rows(backend(s),'TABLE').map(l=>l.symbol),['ledger.Entries']);
});
test('Table attribute identity includes namespace even when both entities share one file',()=>{
 const s=fixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('namespace Example;','namespace Example {')+
  '} namespace Other { [System.ComponentModel.DataAnnotations.Schema.Table("Wrong")] public class Entry{} }');
 assert.deepEqual(rows(backend(s),'TABLE').map(l=>l.symbol),['ledger.Entries']);
});
test('direct context access is a REPOSITORY from behavior even when the type is named Store',()=>{
 const r=run(fixture());assert.deepEqual(rows(r,'REPOSITORY').map(l=>l.symbol),['Store.Read()']);assert.equal(rows(r,'SERVICE').length,0);
});
test('a unique framework DI registration plus modeled EF path removes the .88 ceiling',()=>{
 const r=run(fixture());assert.ok(r.chainConfidence>=.9,JSON.stringify(r));
 assert.equal(rows(r,'TABLE').length,1);assert.ok(rows(r,'REPOSITORY')[0].reasons.includes('DI_SOURCE_BINDING_INDEPENDENT'));
});
test('typeof DI cannot prove a same-signature class that does not implement the contract',()=>{
 const s=fixture({registration:'builder.Services.AddScoped(typeof(IStore),typeof(Store));'});
 s.set('App/Source.cs',s.get('App/Source.cs').replace('class Store:IStore','class Store'));
 assert.ok(run(s).chainConfidence<.9);
});
test('typeof DI may bind a unique assignable implementation with a modeled EF path',()=>{
 assert.ok(run(fixture({registration:'builder.Services.AddScoped(typeof(IStore),typeof(Store));'})).chainConfidence>=.9);
});
for(const [label,registration]of [
 ['conditional','if(args.Length>0)builder.Services.AddScoped<IStore,Store>();'],
 ['absent',''],
 ['dormant','var unused=0;']
])test('modeled EF path cannot bypass '+label+' DI',()=>{
 const s=fixture({registration});if(label==='dormant')s.set('App/Dormant.cs','using Microsoft.Extensions.DependencyInjection; using Example; class Dormant{public void Setup(IServiceCollection services){services.AddScoped<IStore,Store>();}}');
 const r=run(s);assert.ok(r.chainConfidence<.9,JSON.stringify(r));assert.ok(!rows(r,'REPOSITORY').some(l=>l.reasons.includes('DI_SOURCE_BINDING_INDEPENDENT')));
});
test('R9 modeled EF path follows the last unconditional duplicate registration',()=>{
 const r=run(fixture({registration:'builder.Services.AddScoped<IStore,Store>(); builder.Services.AddScoped<IStore,Store>();'}));
 assert.ok(r.chainConfidence>=.9,JSON.stringify(r));
 assert.ok(rows(r,'REPOSITORY').some(l=>l.reasons.includes('DI_LAST_REGISTRATION_WINS')));
});
test('a reachable call after an if(false) block is retained exactly once',()=>{
 const s=fixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('public object Read()=>store.Read();','public object Read(){if(false){store.Read();} return store.Read();}'));
 const r=run(s);assert.equal(rows(r,'REPOSITORY').length,1);assert.equal(rows(r,'TABLE').length,1);
});
for(const [label,condition]of [['false','false'],['parenthesized false','(false)'],['negated true','!true'],['unknown','System.DateTime.Now.Ticks>0']])test('dead-code calls: '+label,()=>{
 const s=fixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('public object Read()=>store.Read();',
  `public object Read(){if(${condition}){store.Read();} return Ok();}`));
 const r=run(s);assert.equal(rows(r,'REPOSITORY').length,label==='unknown'?1:0);assert.equal(rows(r,'TABLE').length,label==='unknown'?1:0);
 if(label!=='unknown'){assert.ok(r.chainConfidence<.9);assert.ok(r.links.some(l=>l.reasons.includes('ONLY_UNREACHABLE_CONTINUATION')));}
});
test('EF semantic snapshot also omits calls and DbSet accesses inside if(false)',()=>{
 const s=fixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('public object Read()=>db.Entries.Find(1);','public object Read(){if(false){db.Entries.Find(1);} return null;}'));
 const metadata=discoverConfMapMetadata(process.cwd(),s);
 const r=createConfidenceMapper(s,{semantic:true,metadata})({id:'dead-ef',page:'/ledger',selector:'#go',interaction:'click'});
 assert.equal(rows(r,'DBSET').length,0);assert.equal(rows(r,'TABLE').length,0);
});

function adoFixture(body, extra='') {
 const s=fixture();
 s.set('App/Source.cs',s.get('App/Source.cs')+`\npublic class LedgerDal { public object Read(){ ${body} } } ${extra}`);
 s.set('App/Source.cs','using System.Data; using System.Data.SqlClient;\n'+s.get('App/Source.cs'));
 return s;
}
for(const [sql,table,op] of [
 ['SELECT Id FROM ledger.Entries WHERE Id = @Id','ledger.Entries','READ'],
 ['INSERT INTO ledger.Entries (Id) VALUES (@Id)','ledger.Entries','INSERT'],
 ['UPDATE ledger.Entries SET Id = @Id','ledger.Entries','UPDATE']
])test('ADO executed literal command: '+op,()=>{
 const s=adoFixture(`using(var cmd=new SqlCommand("${sql}",null)){return cmd.ExecuteScalar();}`);
 const r=backend(s,'LedgerDal'),t=rows(r,'TABLE');
 assert.deepEqual(t.map(l=>[l.symbol,l.op]),[[table,op]]);assert.ok(t.every(l=>l.confidence<.9));
 assert.ok(!JSON.stringify(r).includes('SELECT '));assert.equal(r.links.some(l=>l.kind==='DBSET'),false);
});
test('ADO stored procedure retains only the typed SP target and unresolved table reason',()=>{
 const r=backend(adoFixture('using(var cmd=new SqlCommand("ledger.Reprice",null)){cmd.CommandType=CommandType.StoredProcedure;return cmd.ExecuteNonQuery();}'),'LedgerDal');
 const t=rows(r,'TABLE');assert.equal(t.length,1);assert.equal(t[0].symbol,'ledger.Reprice');assert.equal(t[0].targetKind,'STORED_PROCEDURE');
 assert.ok(t[0].confidence<.9);assert.ok(t[0].reasons.includes('STORED_PROCEDURE_TABLE_UNRESOLVED'));
});
for(const [label,body,extra]of [
 ['unused','using(var cmd=new SqlCommand("SELECT * FROM Wrong",null)){} return null;'],
 ['dead','if(false){using(var cmd=new SqlCommand("SELECT * FROM Wrong",null)){return cmd.ExecuteScalar();}}return null;'],
 ['dynamic','using(var cmd=new SqlCommand("SELECT * FROM "+nameof(Entry),null)){return cmd.ExecuteScalar();}'],
 ['mutated','using(var cmd=new SqlCommand("SELECT * FROM Wrong",null)){cmd.CommandText="SELECT * FROM Actual";return cmd.ExecuteScalar();}'],
 ['escaped','using(var cmd=new SqlCommand("SELECT * FROM Wrong",null)){Rewrite(cmd);return cmd.ExecuteScalar();}'],
 ['conditional command type','using(var cmd=new SqlCommand("SELECT * FROM Wrong",null)){if(DateTime.Now.Ticks>0)cmd.CommandType=CommandType.StoredProcedure;return cmd.ExecuteScalar();}'],
 ['shadow','using(var cmd=new SqlCommand("SELECT * FROM Wrong",null)){return cmd.ExecuteScalar();}','public class SqlCommand {public SqlCommand(string s,object c){} public object ExecuteScalar()=>null;}'],
 ['batch','using(var cmd=new SqlCommand("SELECT * FROM Wrong;DELETE FROM Actual",null)){return cmd.ExecuteScalar();}'],
 ['initializer','using(var cmd=new SqlCommand("SELECT * FROM Wrong",null){CommandType=CommandType.StoredProcedure}){return cmd.ExecuteScalar();}']
])test('ADO negative: '+label,()=>{
 assert.equal(rows(backend(adoFixture(body,extra),'LedgerDal'),'TABLE').length,0);
});
test('BLL DI call to a Dal retains REPOSITORY without a held connection, with no inferred DbSet',()=>{
 const s=fixture({body:'dal.Read()',registration:'builder.Services.AddScoped<IStore,Store>(); builder.Services.AddScoped<ILedgerDal,LedgerDal>();'});
 s.set('App/Source.cs',s.get('App/Source.cs').replace('private readonly Database db;','private readonly ILedgerDal dal;')+
  ' public interface ILedgerDal{object Read();} public class LedgerDal:ILedgerDal{public object Read(){using(var cmd=new System.Data.SqlClient.SqlCommand("SELECT * FROM ledger.Entries",null)){return cmd.ExecuteScalar();}}}');
 const r=run(s);assert.deepEqual(rows(r,'SERVICE').map(l=>l.symbol),['Store.Read()']);assert.deepEqual(rows(r,'REPOSITORY').map(l=>l.symbol),['LedgerDal.Read()']);
 assert.deepEqual(rows(r,'TABLE').map(l=>l.symbol),['ledger.Entries']);assert.equal(r.links.some(l=>l.kind==='DBSET'),false);assert.ok(r.chainConfidence<.9);
});
test('a conditional DAL factory cannot select a concrete implementation without DI evidence',()=>{
 const s=fixture({body:'dal.Read()'});
 s.set('App/Source.cs',s.get('App/Source.cs').replace('private readonly Database db;','private readonly ILedgerDal dal = Factory.Create();')+
  ' public interface ILedgerDal{object Read();} public class FirstDal:ILedgerDal{public object Read()=>null;} public class SecondDal:ILedgerDal{public object Read()=>null;} public static class Factory{public static ILedgerDal Create()=>DateTime.Now.Ticks>0?new FirstDal():new SecondDal();}');
 const r=run(s);assert.equal(rows(r,'REPOSITORY').length,2);assert.ok(rows(r,'REPOSITORY').every(l=>l.confidence<.9));assert.equal(rows(r,'TABLE').length,0);assert.ok(r.chainConfidence<.9);
});
test('legacy parameterless constructor forwarding retains the concrete DAL as an unverified candidate',()=>{
 const s=adoFixture('using(var cmd=new SqlCommand("SELECT * FROM ledger.Entries",null)){return cmd.ExecuteScalar();}');
 s.set('App/Source.cs',s.get('App/Source.cs').replace('public class LedgerDal {','public interface ILedgerDal{object Read();} public class LedgerDal:ILedgerDal {')
  .replace('public class Store:IStore {private readonly Database db; public object Read()=>db.Entries.Find(1);}',
   'public class Store:IStore{private readonly ILedgerDal dal;public Store():this(new LedgerDal()){}public Store(ILedgerDal dal){this.dal=dal;}public object Read()=>dal.Read();}'));
 const r=run(s);assert.deepEqual(rows(r,'SERVICE').map(l=>l.symbol),['Store.Read()']);assert.deepEqual(rows(r,'REPOSITORY').map(l=>l.symbol),['LedgerDal.Read()']);assert.deepEqual(rows(r,'TABLE').map(l=>l.symbol),['ledger.Entries']);
 assert.ok(r.chainConfidence<.9);assert.ok(rows(r,'REPOSITORY').find(l=>l.symbol==='LedgerDal.Read()').reasons.includes('FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED'));
});

for(const expression of ['db.Entries.ToListAsync()','db.Entries.FindAsync(1)','db.Entries.Where(e=>e.Id==1).ToListAsync()'])test('EF terminal continues from its DbSet without unresolved application calls: '+expression,()=>{
 const r=backend(fixture({body:expression}));assert.equal(rows(r,'DBSET').length,1);assert.deepEqual(rows(r,'TABLE').map(l=>l.symbol),['ledger.Entries']);
 assert.equal(r.links.some(l=>l.kind==='UNRESOLVED'||l.kind==='TABLE'&&!l.symbol),false);
});
test('a source terminal extension is traced as application code',()=>{
 const s=fixture({body:'db.Entries.ToListAsync()'});
 s.set('App/Source.cs',s.get('App/Source.cs')+' public static class Overrides{public static object ToListAsync(this DbSet<Entry> rows)=>Mystery.Read();}');
 const r=backend(s);assert.ok(r.links.some(l=>l.kind==='UNRESOLVED'));assert.ok(r.links.every(l=>l.confidence<.9||l.kind!=='TABLE'));
});
function minimalFixture(mediator=false){
 const s=fixture();
 s.set('App/Program.cs',`using Microsoft.Extensions.DependencyInjection; using Microsoft.AspNetCore.Builder; using Example;
 var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddScoped<IStore,Store>();
 ${mediator?'builder.Services.AddScoped<IRequestHandler<ReadCommand,object>,ReadHandler>();':''}
 var app=builder.Build();app.MapControllers();app.MapGet("/ledger/read",(${mediator?'IMediator mediator':'IStore store'})=>{return ${mediator?'mediator.Send(new ReadCommand())':'store.Read()'};});app.Run();`);
 s.set('App/Source.cs',s.get('App/Source.cs').replace('[HttpGet("read")] public object Read()=>store.Read();',''));
 if(mediator)s.set('App/Source.cs',s.get('App/Source.cs')+`
 public interface IRequest<T>{} public interface IMediator{T Send<T>(IRequest<T> command);}
 public interface IRequestHandler<T,R>{R Handle(T command);} public class ReadCommand:IRequest<object>{}
 public class ReadHandler:IRequestHandler<ReadCommand,object>{private readonly Database db;public object Handle(ReadCommand command)=>db.Entries.Find(1);}`);
 return s;
}
test('Minimal API lambda parameters continue into a DI service and its table',()=>{
 const r=run(minimalFixture());assert.deepEqual(rows(r,'REPOSITORY').map(l=>l.symbol),['Store.Read()'],JSON.stringify(r));assert.deepEqual(rows(r,'TABLE').map(l=>l.symbol),['ledger.Entries']);
 assert.ok(r.chainConfidence>=.9,JSON.stringify(r));assert.ok(r.links.some(l=>l.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN')));
});
test('Minimal API MediatR lambda follows a registered source handler as a candidate',()=>{
 const r=run(minimalFixture(true));assert.deepEqual(rows(r,'SERVICE').map(l=>l.symbol),['ReadHandler.Handle(ReadCommand command)'],JSON.stringify(r));
 assert.deepEqual(rows(r,'TABLE').map(l=>l.symbol),['ledger.Entries']);assert.ok(r.chainConfidence<.9);
});
test('a fake Minimal API mapper cannot create a route',()=>{
 const s=minimalFixture();s.set('App/Fake.cs','class WebApplication{public static object CreateBuilder(object a)=>null;}');
 const r=run(s);assert.equal(rows(r,'SERVICE').length,0);assert.equal(rows(r,'TABLE').length,0);assert.ok(r.chainConfidence<.9);
});
test('an unregistered Minimal API service retains only a low-confidence source candidate',()=>{
 const s=minimalFixture();s.set('App/Program.cs',s.get('App/Program.cs').replace('builder.Services.AddScoped<IStore,Store>();',''));
 const r=run(s),services=rows(r,'REPOSITORY');assert.deepEqual(services.map(l=>l.symbol),['Store.Read()']);
 assert.ok(services.every(l=>l.confidence<.9&&l.reasons.includes('SINGLE_CONCRETE_IMPLEMENTATION_INFERRED')));
 assert.ok(r.chainConfidence<.9);assert.ok(r.coreConfidence<.9);assert.equal(r.reviewRequired,true);
});
test('an omitted using preserves syntax candidates without proving semantic DI binding',()=>{
 const s=fixture();s.set('App/Program.cs',s.get('App/Program.cs').replace('using Example;',''));
 const r=createConfidenceMapper(s)({id:'syntax-di',page:'/ledger',selector:'#go',interaction:'click'});
 assert.deepEqual(rows(r,'REPOSITORY').map(l=>l.symbol),['Store.Read()']);
 const semantic=run(s),services=rows(semantic,'REPOSITORY');
 assert.deepEqual(services.map(l=>l.symbol),['Store.Read()']);
 assert.ok(services.every(l=>l.confidence<.9&&l.reasons.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE')));
 // Store.Read now belongs to the data segment; its unproven binding still caps
 // that segment and the complete chain.
 assert.ok(semantic.chainConfidence<.9);assert.ok(semantic.dataConfidence<.9);assert.equal(semantic.reviewRequired,true);
});
