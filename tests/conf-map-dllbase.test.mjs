import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {compileWithDotnetSdk,locateDotnetSdk} from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import {discoverConfMapMetadata} from '../packages/cli/src/conf-map-metadata.js';
import {buildEfModel} from '../scripts/conf-efmodel/index.mjs';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
const root=mkdtempSync(join(tmpdir(),'trace-dllbase-test-'));
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>';
const inputs=new Map([['App/App.csproj',project],['App/Source.cs','class Empty {}']]);
let binaries, fixtures;
const cases=[
 ['Pass','protected override void OnModelCreating(ModelBuilder b) { base.OnModelCreating(b); }',true],
 ['Empty','',true],
 ['Inherited','',true],
 ['Apply','protected override void OnModelCreating(ModelBuilder b) { base.OnModelCreating(b); b.ApplyConfigurationsFromAssembly(GetType().Assembly); }',true],
 ['Filter','protected override void OnModelCreating(ModelBuilder b) { base.OnModelCreating(b); b.Entity<Row>().HasQueryFilter(r=>r.Id>0); }',true],
 ['EmptyNoBase','protected override void OnModelCreating(ModelBuilder b) {}',false],
 ['FilterNoBase','protected override void OnModelCreating(ModelBuilder b) { b.Entity<Row>().HasQueryFilter(r=>r.Id>0); }',false],
 ['MiddleDropsBase','protected override void OnModelCreating(ModelBuilder b) {}',false],
 ['Table','protected override void OnModelCreating(ModelBuilder b) { b.Entity<Row>().ToTable("Other"); }',false],
 ['Schema','protected override void OnModelCreating(ModelBuilder b) { b.HasDefaultSchema("other"); }',false],
 ['Convention','protected override void ConfigureConventions(ModelConfigurationBuilder b) { b.Properties<string>().HaveMaxLength(10); }',false],
 ['ConventionHelper','protected override void ConfigureConventions(ModelConfigurationBuilder b) { Helper(b); } static void Helper(ModelConfigurationBuilder b) {}',false],
 ['SaveAdd','public override int SaveChanges() { Set<AuditLog>().Add(new AuditLog()); return base.SaveChanges(); }',true,false],
 ['SaveSql','public override int SaveChanges() { Database.ExecuteSqlRaw("DELETE FROM Other"); return base.SaveChanges(); }',true,false],
 ['SaveSqlAsync','public override System.Threading.Tasks.Task<int> SaveChangesAsync(System.Threading.CancellationToken token=default) { Database.ExecuteSqlRaw("DELETE FROM Other"); return base.SaveChangesAsync(token); }',true,false],
 ['SaveAddAsync','public override System.Threading.Tasks.Task<int> SaveChangesAsync(System.Threading.CancellationToken token=default) { Set<AuditLog>().Add(new AuditLog()); return base.SaveChangesAsync(token); }',true,false],
 ['SaveUnknown','public override int SaveChanges() { Unknown(); return base.SaveChanges(); } static void Unknown() {}',true,false],
 ['Audit','public override int SaveChanges() { foreach(var e in ChangeTracker.Entries<Row>()) e.Entity.Value = "audit"; return base.SaveChanges(); }',true,true],
 ['AuditAsync','public override System.Threading.Tasks.Task<int> SaveChangesAsync(System.Threading.CancellationToken cancellationToken=default) { foreach(var e in ChangeTracker.Entries<Row>()) e.Entity.Value = "audit"; return base.SaveChangesAsync(cancellationToken); }',true,true],
 ['SaveState','public override int SaveChanges() { foreach(var e in ChangeTracker.Entries<Row>()) e.State = EntityState.Added; return base.SaveChanges(); }',true,false],
 ['SaveAttach','public override int SaveChanges() { Attach(new AuditLog()); return base.SaveChanges(); }',true,false],
 ['SavePass','public override int SaveChanges(bool acceptAllChangesOnSuccess) => base.SaveChanges(acceptAllChangesOnSuccess);',true,true],
 ['SaveChangedArg','public override int SaveChanges(bool acceptAllChangesOnSuccess) => base.SaveChanges(!acceptAllChangesOnSuccess);',true,false],
 ['SaveConstantArg','public override int SaveChanges(bool acceptAllChangesOnSuccess) => base.SaveChanges(true);',true,false],
 ['SaveReordered','public override System.Threading.Tasks.Task<int> SaveChangesAsync(bool accept, System.Threading.CancellationToken token=default) => base.SaveChangesAsync(accept,token);',true,false],
 ['SaveReorderedReceiver','public override System.Threading.Tasks.Task<int> SaveChangesAsync(bool accept, System.Threading.CancellationToken token=default) => base.SaveChangesAsync(accept,token);',true,false],
 ['WrongAssembly','protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfigurationsFromAssembly(typeof(Base).Assembly); }',false],
 ['DiscoveryPredicate','protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfigurationsFromAssembly(GetType().Assembly,t=>false); }',false],
 ['Unknown','protected override void OnModelCreating(ModelBuilder b) { Unknown(b); } static void Unknown(ModelBuilder b) {}',false],
 ['Reflection','protected override void OnModelCreating(ModelBuilder b) { foreach(var t in GetType().Assembly.GetTypes()) System.Activator.CreateInstance(t); }',false],
 ['Ref','protected override void OnModelCreating(ModelBuilder b) { base.OnModelCreating(b); }',false],
 ['RefEmpty','',false],
 ['Disconnected','',false],
 ['DisconnectedModel','protected virtual void OnModelCreating(ModelBuilder b) {}',false],
 ['Conflict','',true],
 ['ConflictSecond','',true],
 ['GenericForward','public override DbSet<T> Set<T>() => base.Set<T>();',true],
 ['GenericWrong','public override DbSet<T> Set<T>() { throw new Exception(); }',false],
 ['Middle','',true],
 ['MiddleBad','',false],
];
const fixtureHost=`using System; using System.IO; using System.Linq; using Microsoft.CodeAnalysis; using Microsoft.CodeAnalysis.CSharp; using Newtonsoft.Json;
class FixtureHost { class Request {public string[] references; public Item[] items;} class Item {public string name;public string source;public bool reference;} static void Main(){var r=JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());var refs=r.references.Select(p=>MetadataReference.CreateFromFile(p)).ToArray();foreach(var i in r.items){var c=CSharpCompilation.Create(i.name,new[]{CSharpSyntaxTree.ParseText(i.source)},refs,new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary,optimizationLevel:OptimizationLevel.Release));using var s=File.Create(i.name+".dll");var e=c.Emit(s,options:i.reference?new Microsoft.CodeAnalysis.Emit.EmitOptions(metadataOnly:true,includePrivateMembers:false):null);if(!e.Success)throw new Exception(string.Join(";",e.Diagnostics.Where(d=>d.Severity==DiagnosticSeverity.Error)));}}}`;
test.before(()=>{
 binaries=discoverConfMapMetadata(root,inputs).semanticBinaries;
 const sdk=locateDotnetSdk();const path=join(root,'FixtureHost.cs');writeFileSync(path,fixtureHost);
 const tool=compileWithDotnetSdk(path,{toolchain:sdk});
 const references=readdirSync(sdk.facadeDir).filter(f=>f.endsWith('.dll')).map(f=>join(sdk.facadeDir,f));
 for(const [n,b] of binaries.entries()){const p=join(root,'Ref'+n+'.dll');writeFileSync(p,Buffer.from(b.image,'base64'));references.push(p);}
 const items=cases.map(([name,body])=>({name:'Dll'+name,reference:name.startsWith('Ref')&&name!=='Reflection',source:`using System;using System.Linq;using Microsoft.EntityFrameworkCore;
 namespace Fixture {public class Row {public int Id{get;set;}public string Value{get;set;}} public class AuditLog {public int Id{get;set;}}
 ${name.startsWith('Middle')?'public class Parent : DbContext {protected override void OnModelCreating(ModelBuilder b){'+(name==='MiddleBad'?'b.HasDefaultSchema("other");':'base.OnModelCreating(b);')+'}}':''}
 public class Base : ${name.startsWith('Disconnected')?'object':name.startsWith('Middle')?'Parent':'DbContext'} {public DbSet<Row> Rows{get;set;} ${body}}
 }`}));
 execFileSync(tool.executable,[],{cwd:root,input:JSON.stringify({references,items}),encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']});
 fixtures=new Map(cases.map(([name])=>[name,{file:'lib/Dll'+name+'.dll',image:readFileSync(join(root,'Dll'+name+'.dll')).toString('base64'),projects:['App/App.csproj']} ]));
 // Roslyn emits ldarg.0/ldarg.1/ldarg.2/call/ret. Mutate only the argument
 // loads: metadata still binds, but the IL forwarding proof must reject it.
 for (const name of ['SaveReordered','SaveReorderedReceiver']) {
   const fixture=fixtures.get(name), bytes=Buffer.from(fixture.image,'base64');
   const candidates=[];
   for(let n=0;n<bytes.length-10;n++) if(bytes[n]===0x02&&bytes[n+1]===0x03&&bytes[n+2]===0x04&&bytes[n+3]===0x28&&bytes[n+8]===0x2a) candidates.push(n);
   assert.equal(candidates.length,1,'unique forwarding IL fixture');
   const offset=candidates[0], left=name==='SaveReordered'?1:0;
   [bytes[offset+left],bytes[offset+2]]=[bytes[offset+2],bytes[offset+left]];
   fixture.image=bytes.toString('base64');
 }
});
test.after(()=>rmSync(root,{recursive:true,force:true}));
function source(name){return `using System.Linq;using Microsoft.AspNetCore.Mvc;using Microsoft.EntityFrameworkCore;using Microsoft.EntityFrameworkCore.Metadata.Builders;using Microsoft.Extensions.DependencyInjection;using Fixture;
 namespace App;
 public class StoreContext : Base { ${name==='Inherited'?'':`public DbSet<Row> ${name.startsWith('Conflict')?'OtherRows':'Rows'}{get;set;}`}
 protected ${name.startsWith('Disconnected')?'new virtual':'override'} void OnModelCreating(ModelBuilder b){base.OnModelCreating(b); ${name==='Apply'?'':'b.ApplyConfiguration(new RowConfig());'}} }
 public class RowConfig : IEntityTypeConfiguration<Row>{public void Configure(EntityTypeBuilder<Row> b)=>b.ToTable("Rows","store");}
 public class Repository {readonly StoreContext db;public Repository(StoreContext context){db=context;}public object Read()=>db.${name.startsWith('Conflict')?'OtherRows':'Rows'}.ToList();public void Insert(){db.${name.startsWith('Conflict')?'OtherRows':'Rows'}.Add(new Row());db.SaveChanges();}}
 public class ReaderService {readonly Repository repo;public ReaderService(Repository repository){repo=repository;}public object Read()=>repo.Read();}
 [Route("items")]public class ItemsController : Controller {readonly ReaderService reader;public ItemsController(ReaderService service){reader=service;}[HttpGet("")]public object Index()=>View();[HttpGet("read")]public object Read()=>reader.Read();}
 public class Startup{public void Configure(IServiceCollection services){services.AddScoped<StoreContext>();services.AddScoped<Repository>();services.AddScoped<ReaderService>();}}
 `;}
function run(name){const sources=new Map([['App/App.csproj',project],['App/Source.cs',source(name)]]);const model=buildEfModel(sources,{binaries:[...binaries,fixtures.get(name)]});return {sources,model,context:model.contexts.find(c=>c.name==='App.StoreContext')};}
for(const [name,,safe,writeSafe=safe] of cases){test('DLL base '+name,()=>{const {model,context}=run(name);if(name.startsWith('Disconnected')){assert.equal(context,undefined);return;}
 assert.equal(model.projects[0].errors,0,JSON.stringify(model.projects));assert.equal(context.dllBase.modelSafe,safe,JSON.stringify(context));assert.equal(context.dllBase.writeSafe,writeSafe,JSON.stringify(context));
 const mapping=model.mappings.find(m=>m.context==='App.StoreContext'&&m.entity==='Fixture.Row');assert.equal(mapping.status,safe&&!name.startsWith('Conflict')?'RESOLVED':'UNVERIFIED',JSON.stringify(mapping));
 const insert=model.methods.find(m=>m.type==='App.Repository'&&m.method==='Insert');assert.equal(insert.status,safe&&writeSafe&&!name.startsWith('Conflict')?'RESOLVED':'UNVERIFIED',JSON.stringify(insert));
 if(name.startsWith('Conflict'))assert.ok(mapping.reasons.includes('DLL_BASE_DBSET_MAPPING_CONFLICT'));
 if(name==='Apply') assert.ok(context.reasons.includes('DLL_BASE_CONTEXT_APPLY_DERIVED_CONFIGS'));
 if(name.startsWith('Audit'))assert.ok(insert.reasons.includes('DLL_BASE_SAVECHANGES_AUDIT_ONLY'));
 if(name==='Filter') assert.ok(context.reasons.includes('DLL_BASE_CONTEXT_QUERY_FILTER_ONLY'));
 if(['EmptyNoBase','FilterNoBase','MiddleDropsBase'].includes(name)) {
  assert.equal(context.status,'UNVERIFIED');
  assert.ok(context.reasons.includes('DLL_BASE_CONTEXT_EFFECT_UNAVAILABLE'));
  assert.ok(mapping.reasons.includes('EF_MODEL_INCOMPLETE'));
  assert.equal(context.reasons.includes('DLL_BASE_CONTEXT_IL_PASSTHROUGH'),false);
 }
 if(!writeSafe&&safe)assert.ok(insert.reasons.includes('DLL_BASE_SAVECHANGES_SIDE_EFFECT'));
 if(name==='Inherited')assert.ok(context.dbSets.some(s=>s.property==='Rows'&&s.entity==='Fixture.Row'));
});}

for(const variant of ['missing','corrupt'])test('DLL base '+variant+' image fails closed',()=>{
 const sources=new Map([['App/App.csproj',project],['App/Source.cs',source('Pass')]]);
 const model=buildEfModel(sources,{binaries:variant==='missing'?binaries:[...binaries,{...fixtures.get('Pass'),image:Buffer.from('invalid PE image').toString('base64')}]});
 assert.equal(model.mappings.some(m=>m.status==='RESOLVED'),false);
 assert.equal(model.methods.some(m=>m.type==='App.Repository'&&m.status==='RESOLVED'),false);
});
for(const name of ['Pass','EmptyNoBase','FilterNoBase','MiddleDropsBase'])test('DLL base confidence '+name,()=>{const repo=join(root,'integration-'+name);mkdirSync(repo);const {sources,model}=run(name);sources.set('App/Views/Items/Index.cshtml','<a id="read" href="/items/read">Read</a>');
 // Persist only the synthetic repository so the real metadata reader can see its HintPath.
 sources.set('App/App.csproj',project.replace('</ItemGroup>',`<Reference Include="Dll${name}"><HintPath>../lib/Dll${name}.dll</HintPath></Reference></ItemGroup>`));
 for(const [f,s] of sources){mkdirSync(join(repo,f,'..'),{recursive:true});writeFileSync(join(repo,f),s);}mkdirSync(join(repo,'lib'),{recursive:true});writeFileSync(join(repo,'lib/Dll'+name+'.dll'),Buffer.from(fixtures.get(name).image,'base64'));
 const metadata=discoverConfMapMetadata(repo,sources);const mapper=createConfidenceMapper(sources,{semantic:true,metadata,efModel:model});const result=mapper({id:'dllbase',page:'/items',selector:'#read',interaction:'click'});
 for(const kind of ['DBSET','ENTITY_CONFIG','TABLE']){const links=result.links.filter(l=>l.kind===kind&&l.role!=='BASE_TYPE');assert.ok(links.length,kind+JSON.stringify(result));assert.ok(links.every(l=>name==='Pass'?l.confidence>=.9:l.confidence<.9),kind+JSON.stringify(links));}
 assert.equal(result.links.some(l=>l.reasons.includes('DLL_BASE_CONTEXT_EFFECT_UNAVAILABLE')),name!=='Pass');
 assert.equal(result.links.some(l=>l.reasons.includes('DLL_BASE_CONTEXT_IL_PASSTHROUGH')),name==='Pass');
});
