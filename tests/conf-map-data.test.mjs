import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { compileWithDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { buildDataSyntax } from '../packages/csharp-dotnet-adapter/src/confidence-data-syntax.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { staticSqlTable } from '../packages/multi-repo-workspace/src/confidence-sql.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

for (const [sql,table,op] of [
 ['SELECT * FROM [ledger].[Entries] WHERE Id = @Id','ledger.Entries','READ'],
 ['SELECT Id, Name FROM Entries','Entries','READ'],
 ['INSERT INTO ledger.Entries (Id, Name) VALUES (@Id, @Name)','ledger.Entries','INSERT'],
 ['UPDATE Entries SET Name = @Name WHERE Id = @Id','Entries','UPDATE'],
 ['DELETE FROM Entries WHERE Id = @Id;','Entries','DELETE']
 ,['SELECT TOP 1 Id FROM ledger.Entries WHERE Id = @Id ORDER BY Id DESC','ledger.Entries','READ']
 ,['SELECT Id FROM Entries ORDER BY Id, Name ASC','Entries','READ']
 ,['UPDATE Entries SET Amount = Amount + @Delta WHERE Id = @Id','Entries','UPDATE']
 ,['INSERT INTO Entries (Id) VALUES (@Id); SELECT SCOPE_IDENTITY();','Entries','INSERT']
]) test('SQL bounded single-table grammar: '+op+' '+sql,()=>assert.deepEqual(staticSqlTable(sql),{table,op}));
for(const sql of [
 'dbo.ReadEntries','EXEC dbo.ReadEntries','SELECT * FROM A JOIN B ON A.Id=B.Id',
 'SELECT * FROM A, B','SELECT * FROM A WHERE Id IN (SELECT Id FROM B)',
 'SELECT * INTO B FROM A','SELECT * FROM A; DELETE FROM B',
 'WITH x AS (SELECT * FROM A) SELECT * FROM x','SELECT * FROM @table',
 'SELECT * FROM [database].[dbo].[Entries]','SELECT * FROM A -- ignored',
 'INSERT INTO A (Id) SELECT Id FROM B','UPDATE A SET Id = (SELECT Id FROM B)',
 'DELETE a FROM A a JOIN B b ON a.Id=b.Id', 'SELECT * FROM A UNION SELECT * FROM B',
 'SELECT TOP (SELECT Id FROM B) Id FROM A','SELECT Id FROM A ORDER BY (SELECT Id FROM B)',
 'INSERT INTO A (Id) VALUES (@Id); SELECT SCOPE_IDENTITY(); DELETE FROM B',
 'UPDATE A SET Id = B.Id + @Id',
 'SELECT * FROM A WHERE Name = \'unterminated', 'SELECT * FROM A WHERE Id = 1 EXEC p',
 'SELECT * FROM A WHERE Id = 1 MERGE INTO B USING C ON B.Id=C.Id WHEN MATCHED THEN DELETE;',
 'SELECT * FROM A WHERE Id = 1 TRUNCATE TABLE B'
]) test('unsupported SQL stays unresolved: '+sql,()=>assert.equal(staticSqlTable(sql),null));

let temp, binary;
test.before(()=>{
 temp=mkdtempSync(join(tmpdir(),'trace-data-ref-'));
 const file=join(temp,'Dapper.cs');
 // Independent synthetic reference contract; its body must never execute.
 writeFileSync(file,`using System; using System.Data; using System.Collections.Generic; using System.Threading.Tasks;
 namespace Dapper { public static class SqlMapper {
 public static Task<IEnumerable<T>> QueryAsync<T>(this IDbConnection c,string sql,object param=null) => throw new Exception("DO_NOT_EXECUTE");
 public static Task<int> ExecuteAsync(this IDbConnection c,string sql,object param=null,int? commandTimeout=null,CommandType? commandType=null) => throw new Exception("DO_NOT_EXECUTE");
 } } class Program { static void Main() => throw new Exception("DO_NOT_EXECUTE"); }`);
 const tool=compileWithDotnetSdk(file);
 binary={file:'lib/Dapper.dll',image:readFileSync(join(dirname(tool.executable),'Dapper.dll')).toString('base64'),projects:['App/App.csproj']};
});
test.after(()=>rmSync(temp,{recursive:true,force:true}));
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><Reference Include="Dapper" /></ItemGroup></Project>';
function fixture(body='return await conn.QueryAsync<Row>("SELECT * FROM ledger.Entries WHERE Id = @Id", new { Id = id });') {
 return new Map([
 ['App/App.csproj',project],
 ['App/Source.cs',`using Dapper; using System.Data; using Microsoft.AspNetCore.Mvc; namespace Example;
 [Route("ledger")] public class LedgerController : Controller {
 private readonly LedgerRepository repo;
 [HttpGet("")] public object Index()=>View();
 [HttpGet("read")] public object Read()=>repo.Read(1);
 [HttpPost("write")] public object Write()=>repo.Read(1);
 }
 public class Row {public int Id {get;set;}}
 public class LedgerRepository { private readonly IDbConnection conn; public async Task<object> Read(int id) { ${body} } }`],
 ['App/Views/Ledger/Index.cshtml','<a id="go" href="/ledger/read"></a><form method="post" action="/ledger/write"><button id="write" type="submit"></button></form>']
 ]);
}
function map(s,selector='#go',reference=true) {
 return createConfidenceMapper(s,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:reference?[binary]:[]}})({id:'synthetic',page:'/ledger',selector,interaction:'click'});
}
const tables=r=>r.links.filter(l=>l.kind==='TABLE');
test('metadata-bound Dapper read proves the exact table without recording SQL or parameter values',()=>{
 const r=map(fixture());
 assert.deepEqual(tables(r).map(l=>[l.symbol,l.op]),[['ledger.Entries','READ']]);
 assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
 assert.equal(JSON.stringify(r).includes('WHERE'),false);
});
test('Dapper Execute SELECT remains a low-confidence effect with and without a binary',()=>{
 for(const reference of [false,true]){
  const r=map(fixture('return await conn.ExecuteAsync("SELECT * FROM ledger.Entries");'),'#go',reference);
  assert.ok(r.dataConfidence<.9);assert.ok(tables(r).every(l=>l.confidence<.9));
  assert.ok(tables(r).some(l=>l.reasons.includes('DAPPER_EXECUTE_READ_EFFECT_UNVERIFIED')));
 }
});
test('unsupported Dapper major without a cache cannot bypass the package contract through the API model',()=>{
 const cache=join(temp,'absent-dapper-cache');mkdirSync(cache,{recursive:true});
 const previous=process.env.NUGET_PACKAGES;process.env.NUGET_PACKAGES=cache;
 try {
  const s=fixture();s.set('App/App.csproj',project.replace('<Reference Include="Dapper" />','<PackageReference Include="Dapper" Version="1.50.0" />'));
  const metadata=discoverConfMapMetadata(temp,s);assert.ok(metadata.knownApiBlocked.includes('dapper'));
  const r=createConfidenceMapper(s,{semantic:true,metadata})({id:'unsupported-major',page:'/ledger',selector:'#go',interaction:'click'});
  assert.ok(r.dataConfidence<.9);assert.ok(!tables(r).some(l=>l.confidence>=.9));
 } finally {if(previous===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=previous;}
});
test('direct backend API modeling also rejects an unsupported declared Dapper major',()=>{
 const s=fixture();s.set('App/App.csproj',project.replace('<Reference Include="Dapper" />','<PackageReference Include="Dapper" Version="1.50.0" />'));
 assert.ok(rootData(s,'LedgerRepository').every(l=>l.confidence<.9));
});
test('metadata-bound Dapper write is certified through repository and HTTP write gates',()=>{
 const r=map(fixture('var sql = "INSERT INTO ledger.Entries (Id) VALUES (@Id)"; return await conn.ExecuteAsync(sql, new { Id = id });'),'#write');
 assert.deepEqual(tables(r).map(l=>[l.symbol,l.op]),[['ledger.Entries','INSERT']]);
 assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
});
test('a literal local passed through a named SQL argument retains its static identity',()=>{
 const r=map(fixture('var sql="DELETE FROM ledger.Entries"; return await conn.ExecuteAsync(sql:sql);'));
 assert.deepEqual(tables(r).map(l=>[l.symbol,l.op]),[['ledger.Entries','DELETE']]);
 assert.ok(r.dataConfidence>=.9);
});
for(const [name,body] of [
 ['concatenated','return await conn.QueryAsync<Row>("SELECT * FROM " + "ledger.Entries");'],
 ['interpolated','return await conn.QueryAsync<Row>($"SELECT * FROM ledger.Entries WHERE Id = {id}");'],
 ['mutated','var sql="SELECT * FROM ledger.Entries"; sql="SELECT * FROM Other"; return await conn.QueryAsync<Row>(sql);'],
 ['dynamic command type','return await conn.ExecuteAsync("DELETE FROM ledger.Entries", commandType:(CommandType)id);'],
 ['second table','return await conn.QueryAsync<Row>("SELECT * FROM ledger.Entries JOIN Other ON 1=1");']
])test('Dapper '+name+' cannot claim a table',()=>{
 const r=map(fixture(body)); assert.ok(r.dataConfidence<.9);
 assert.ok(tables(r).every(l=>!l.symbol));
});

test('metadata-bound Dapper stored procedure terminates at the SP without inferring body tables',()=>{
 const r=map(fixture('return await conn.ExecuteAsync("ledger.ReadEntries", commandType:CommandType.StoredProcedure);'));
 assert.equal(r.dataConfidence,.92);
 assert.deepEqual(tables(r).map(l=>[l.symbol,l.targetKind,l.op,l.confidence]),[['ledger.ReadEntries','STORED_PROCEDURE','EXECUTE',.92]]);
});
test('missing Dapper reference uses the bounded API model through an exact source signature',()=>{
 const r=map(fixture(),'#go',false); assert.ok(r.dataConfidence>=.9,JSON.stringify(r));assert.ok(r.dataConfidence<=.92);
 assert.ok(tables(r).some(l=>l.symbol==='ledger.Entries'&&l.reasons.includes('KNOWN_API_MODEL')),JSON.stringify(r));
 assert.ok(r.links.some(l=>l.reasons.includes('SOURCE_CALL_WITH_MODELED_DATA')));
});

function rootData(s,typeName,methodName='Read') {
 const catalog=buildConfidenceCatalog(s,{semantic:true});
 const type=catalog.types.find(t=>t.name===typeName),method=type.methods.find(m=>m.name===methodName),links=[];
 const link=(kind,file,line,symbol,confidence,reasons,extra={})=>({kind,file,line,symbol,confidence,reasons,...extra});
 const missing=(kind,reason)=>({kind,symbol:null,confidence:0,reasons:[reason]});
 createBackendMapper(catalog,s,{link,missing})({type,method,verb:'GET'},links);
 return links.filter(l=>l.kind==='TABLE');
}
test('KNOWN_API_MODEL v1 binds a direct IDbConnection QueryAsync without a DLL at .92',()=>{
 const rows=rootData(fixture(),'LedgerRepository');
 assert.equal(rows.length,1);assert.equal(rows[0].confidence,.92);
 assert.ok(rows[0].reasons.includes('KNOWN_API_MODEL'));
});
for(const [member,body,op]of [
 ['Query','return conn.Query<Row>("SELECT * FROM ledger.Entries");','READ'],
 ['Execute','return conn.Execute("DELETE FROM ledger.Entries");','DELETE'],
 ['ExecuteAsync','return await conn.ExecuteAsync("DELETE FROM ledger.Entries");','DELETE']
])test('KNOWN_API_MODEL supports '+member+' with its bounded signature',()=>{
 assert.deepEqual(rootData(fixture(body),'LedgerRepository').map(l=>[l.symbol,l.op,l.confidence]),[['ledger.Entries',op,.92]]);
});
test('KNOWN_API_MODEL cannot override unevaluated project source selection',()=>{
 const s=fixture();s.set('App/App.csproj',project.replace('<TargetFramework>','<TargetFramework Condition="true">'));
 assert.ok(rootData(s,'LedgerRepository').every(l=>l.confidence<.9));
 const ef=efFixture();ef.set('App/Source.cs',ef.get('App/Source.cs').replace('.ToList()','.Find(1)'));
 ef.set('App/App.csproj',ef.get('App/App.csproj').replace('<TargetFramework>','<TargetFramework Condition="true">'));
 assert.ok(rootData(ef,'Store').every(l=>l.confidence<.9));
});
for(const [name,change] of [
 ['same named extension',s=>s.set('App/Shadow.cs','using System.Data; public static class UserExtensions { public static object QueryAsync<T>(this IDbConnection c,string sql,object param=null)=>null; }')],
 ['own Execute class',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('IDbConnection conn','UserConnection conn').replace('QueryAsync<Row>','Execute')+' public class UserConnection {public Task<object> Execute(string sql,object param=null)=>null;}')],
 ['dynamic SQL',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('"SELECT * FROM ledger.Entries WHERE Id = @Id"','"SELECT * FROM "+id'))],
 ['stored procedure',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('"SELECT * FROM ledger.Entries WHERE Id = @Id", new { Id = id }','"ledger.Procedure", commandType:CommandType.StoredProcedure'))],
 ['missing import',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('using Dapper;',''))],
 ['source connection type',s=>s.set('App/Shadow.cs','public interface IDbConnection {}')]
 ,['aliased connection',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('using Dapper;','using Dapper; using IDbConnection=Example.UserConnection;')+' public class UserConnection {}')]
 ,['delegate connection',s=>s.set('App/Shadow.cs','namespace Example; public delegate void IDbConnection();')]
 ,['duplicate named slot',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('"SELECT * FROM ledger.Entries WHERE Id = @Id", new { Id = id }','sql:"SELECT * FROM ledger.Entries", sql:"SELECT * FROM Other"'))]
 ,['unresolved parameter expression',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('new { Id = id }','new { Id = unknownValue }'))]
 ,['unresolved parameter member',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('new { Id = id }','new { Id = new Row().MissingValue }'))]
])test('KNOWN_API_MODEL rejects '+name,()=>{
 const s=fixture();change(s);assert.ok(rootData(s,'LedgerRepository').every(l=>l.confidence<.9));
});

for(const [label,version,source,shadow,expected,requested] of [
 ['same major','2.1.35','https://api.nuget.org/v3/index.json',false,true,'2.0.0'],
 ['adjacent major','2.0.0','https://api.nuget.org/v3/index.json',false,true,'1.0.0'],
 ['distant major','4.0.0','https://api.nuget.org/v3/index.json',false,true,'1.0.0'],
 ['untrusted origin','2.1.35','https://untrusted.invalid/v3/index.json',false,false,'2.0.0'],
 ['source shadow','2.1.35','https://api.nuget.org/v3/index.json',true,false,'2.0.0']
])test('PACKAGE_VERSION_SUBSTITUTED: '+label,()=>{
 const root=join(temp,'project-'+label.replaceAll(' ','-')),cache=join(temp,'cache-'+label.replaceAll(' ','-')),folder=join(cache,'dapper',version,'lib','net9.0');mkdirSync(root,{recursive:true});mkdirSync(folder,{recursive:true});
 writeFileSync(join(folder,'Dapper.dll'),Buffer.from(binary.image,'base64'));
 writeFileSync(join(cache,'dapper',version,'.nupkg.metadata'),JSON.stringify({source}));
 writeFileSync(join(cache,'dapper',version,'dapper.nuspec'),`<package><metadata><id>Dapper</id><version>${version}</version></metadata></package>`);
 const s=fixture();s.set('App/App.csproj',project.replace('<Reference Include="Dapper" />',`<PackageReference Include="Dapper" Version="${requested}" />`));
 if(shadow)s.set('App/Shadow.cs','public class SqlMapper {}');
 const previous=process.env.NUGET_PACKAGES;process.env.NUGET_PACKAGES=cache;
 try {const meta=discoverConfMapMetadata(root,s);assert.equal(meta.semanticBinaries.some(b=>b.evidence==='PACKAGE_VERSION_SUBSTITUTED'),expected);
 const majorSubstituted=version.split('.')[0]!==requested.split('.')[0];
 if(expected&&majorSubstituted){
  assert.ok(meta.warnings.some(w=>w.code==='PACKAGE_VERSION_SUBSTITUTED'&&w.majorSubstituted));
  const blocked=createConfidenceMapper(s,{semantic:true,metadata:meta})({id:'blocked-substitute',page:'/ledger',selector:'#go',interaction:'click'});
  assert.ok(blocked.dataConfidence<.9);assert.ok(tables(blocked).every(l=>l.confidence<=.88));
  assert.ok(!tables(blocked).some(l=>l.reasons.includes('KNOWN_API_MODEL')));
 }
 if(expected&&!majorSubstituted){const r=createConfidenceMapper(s,{semantic:true,metadata:meta})({id:'substitute',page:'/ledger',selector:'#go',interaction:'click'});assert.ok(r.links.some(l=>l.reasons.includes('PACKAGE_VERSION_SUBSTITUTED')));assert.ok(r.dataConfidence>=.9&&r.dataConfidence<=.92,JSON.stringify(r));
 const missing=new Map(s);missing.set('App/Source.cs',missing.get('App/Source.cs').replace('QueryAsync<Row>','Query<Row>'));
 const failed=createConfidenceMapper(missing,{semantic:true,metadata:meta})({id:'missing-member',page:'/ledger',selector:'#go',interaction:'click'});
 assert.ok(failed.dataConfidence<.9);assert.ok(!tables(failed).some(l=>l.reasons.includes('KNOWN_API_MODEL')));
 }
 if(!expected){const blocked=createConfidenceMapper(s,{semantic:true,metadata:meta})({id:'blocked-substitute',page:'/ledger',selector:'#go',interaction:'click'});assert.ok(blocked.dataConfidence<.9);assert.ok(!tables(blocked).some(l=>l.reasons.includes('KNOWN_API_MODEL')));}
 } finally {if(previous===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=previous;}
});
test('a source-defined QueryAsync method is followed as application code',()=>{
 const s=fixture(); s.set('App/Source.cs',s.get('App/Source.cs').replace('IDbConnection conn','MyConnection conn')+'\npublic class MyConnection { public Task<object> QueryAsync<T>(string sql,object param=null)=>Task.FromResult<object>(null); }');
 const r=map(s); assert.ok(tables(r).every(l=>l.symbol!=='ledger.Entries'));
 assert.ok(!r.links.some(l=>l.reasons.includes('DAPPER_SEMANTIC_CALL_TARGET')));
});
test('SQL syntax producer rejects shadowed, escaped and conditionally initialized local values',()=>{
 const bodies=[
  'string sql="SELECT * FROM A"; if(id>0) sql="SELECT * FROM B"; return conn.ExecuteAsync(sql);',
  'string sql="SELECT * FROM A"; Rewrite(ref sql); return conn.ExecuteAsync(sql);',
  'if(id>0) {string sql="SELECT * FROM A";} return conn.ExecuteAsync(sql);',
  'string sql="SELECT * FROM A"; Action f=()=>Rewrite(ref sql); return conn.ExecuteAsync(sql);'
 ];
 for(const body of bodies)assert.ok(buildDataSyntax(fixture(body)).calls.every(c=>c.sql===null));
});

test('a second unresolved SQL effect caps the whole method including its known table',()=>{
 const r=map(fixture('await conn.ExecuteAsync("DELETE FROM ledger.Entries"); return await conn.ExecuteAsync("ledger.Procedure",commandType:(CommandType)id);'));
 assert.ok(r.dataConfidence<.9); assert.ok(tables(r).every(l=>l.confidence<.9));
 assert.ok(tables(r).some(l=>l.symbol==='ledger.Entries'));
 assert.ok(tables(r).some(l=>!l.symbol));
});
test('metadata-bound SQL write and literal SP remain separate data targets',()=>{
 const r=map(fixture('await conn.ExecuteAsync("DELETE FROM ledger.Entries"); return await conn.ExecuteAsync("ledger.Procedure",commandType:CommandType.StoredProcedure);'));
 assert.ok(r.dataConfidence>=.9);
 assert.deepEqual(tables(r).map(l=>[l.symbol,l.targetKind||null,l.op]),[['ledger.Entries',null,'DELETE'],['ledger.Procedure','STORED_PROCEDURE','EXECUTE']]);
});
for (const body of [
 'if(id>0) return await conn.ExecuteAsync("DELETE FROM ledger.Entries"); return null;',
 'Func<Task<int>> uncalled=()=>conn.ExecuteAsync("DELETE FROM ledger.Entries"); return null;',
 'if(id>0) return null; return await conn.ExecuteAsync("DELETE FROM ledger.Entries");',
 'return null; return await conn.ExecuteAsync("DELETE FROM ledger.Entries");'
]) test('conditional or deferred SQL cannot certify an executed data path: '+body,()=>{
 const r=map(fixture(body)); assert.ok(r.dataConfidence<.9); assert.ok(tables(r).every(l=>l.confidence<.9));
});

function efFixture({conditional=false,multiple=false,generic=false,fluent=false}={}) {
 const s=fixture();
 s.set('App/App.csproj',project.replace('<Reference Include="Dapper" />','<PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" />'));
 s.set('App/Source.cs',`using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema;
 namespace Example;
 [Route("ledger")] public class LedgerController:Controller {
 private readonly ${generic?'IStore<Entry>':'IStore'} repo; public LedgerController(${generic?'IStore<Entry>':'IStore'} input){repo=input;}
 [HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>repo.Read(); }
 [Table("Entries",Schema="ledger")] public class Entry { public int Id {get;set;} }
 public class Database:DbContext { public DbSet<Entry> Entries {get;set;}
 ${fluent?'protected override void OnModelCreating(ModelBuilder b) { b.Entity<Entry>().ToTable("Overrides","ledger"); }':''} }
 public interface IStore${generic?'<T>':''} {object Read();}
 public class Store${generic?'<T>':''}:IStore${generic?'<T> where T:class':''} {
 private readonly Database db; ${generic?'private readonly DbSet<T> rows; public Store(Database db) { this.db=db; rows=db.Set<T>(); }':''}
 public object Read()=>${generic?'rows':'db.Entries'}.ToList(); }
 ${multiple?'public class OtherStore:IStore {private readonly Database db; public object Read()=>db.Entries.ToList();}':''}`);
 s.set('App/Program.cs',`using Microsoft.Extensions.DependencyInjection; using Example;
 var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();
 ${conditional?'if(args.Length>0)':''}builder.Services.AddScoped<${generic?'IStore<Entry>,Store<Entry>':'IStore,Store'}>();
 ${multiple?'builder.Services.AddScoped<IStore,OtherStore>();':''}
 var app=builder.Build(); app.MapControllers(); app.Run();`);
 return s;
}
async function efMap(s,metadata=true) {
 const { discoverConfMapMetadata }=await import('../packages/cli/src/conf-map-metadata.js');
 const meta=metadata?discoverConfMapMetadata(temp,s):{types:[],assemblies:[],semanticBinaries:[]};
 return createConfidenceMapper(s,{semantic:true,metadata:meta})({id:'synthetic',page:'/ledger',selector:'#go',interaction:'click'});
}
test('real EF metadata resolves a Table attribute and respects a Fluent ToTable override',async()=>{
 for(const fluent of [false,true]) {
  const r=await efMap(efFixture({fluent}));
  assert.deepEqual([...new Set(tables(r).map(l=>l.symbol))],[fluent?'ledger.Overrides':'ledger.Entries']);
  assert.ok(r.dataConfidence>=.9,JSON.stringify(r));
 }
});
test('missing EF package uses the bounded terminal model with one DbSet and Table attribute',async()=>{
 const r=await efMap(efFixture(),false);
 assert.ok(r.dataConfidence>=.9);
 assert.ok(tables(r).some(l=>l.symbol==='ledger.Entries'),JSON.stringify(r));
 assert.ok(tables(r).every(l=>l.reasons.includes('KNOWN_API_MODEL')));
});

test('KNOWN_API_MODEL EF Find uses one declared DbSet and explicit table mapping',()=>{
 const s=efFixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('.ToList()','.Find(1)'));
 const rows=rootData(s,'Store');assert.deepEqual(rows.map(l=>[l.symbol,l.op,l.confidence]),[['ledger.Entries','READ',.92]]);
 assert.ok(rows[0].reasons.includes('KNOWN_API_MODEL'));
 s.set('App/Shadow.cs','public static class LocalApi {public static object Find<T>(this object x,int id)=>null;}');
 assert.ok(rootData(s,'Store').every(l=>l.confidence<.9));
});
test('KNOWN_API_MODEL binds DbContext Find<T> to one entity mapping',()=>{
 const s=efFixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('db.Entries.ToList()','db.Find<Entry>(1)'));
 assert.deepEqual(rootData(s,'Store').map(l=>[l.symbol,l.op,l.confidence]),[['ledger.Entries','READ',.92]]);
});
test('KNOWN_API_MODEL EF Entity + ToTable has precedence over an attribute',()=>{
 const s=efFixture({fluent:true});s.set('App/Source.cs',s.get('App/Source.cs').replace('.ToList()','.Find(1)'));
 assert.deepEqual(rootData(s,'Store').map(l=>[l.symbol,l.op,l.confidence]),[['ledger.Overrides','READ',.92]]);
});

for(const body of ['db.Entries.Add(value); db.SaveChanges(); return null;','db.Add(value); db.SaveChanges(); return null;'])test('KNOWN_API_MODEL EF saves only a direct local write: '+body,()=>{
 const s=efFixture();s.set('App/Source.cs',s.get('App/Source.cs').replace('interface IStore {object Read();}','interface IStore {object Read(Entry value);}').replace('repo.Read()','repo.Read(new Entry())').replace('public object Read()=>db.Entries.ToList();',`public object Read(Entry value){${body}}`));
 const rows=rootData(s,'Store');assert.deepEqual(rows.map(l=>[l.symbol,l.op,l.confidence]),[['ledger.Entries','INSERT',.92]]);
});
for(const [label,change] of [
 ['custom getter',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('Entries {get;set;}','Entries => GetEntries(); public DbSet<Entry> GetEntries()=>null;'))],
 ['conditional mapping',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('b.Entity<Entry>().ToTable','if(System.DateTime.Now.Ticks>0)b.Entity<Entry>().ToTable'))],
 ['custom context member',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public DbSet<Entry> Entries','public object Find(int id)=>null; public DbSet<Entry> Entries'))],
 ['unproven tracker',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public object Read()=>db.Entries.Find(1);','public object Read(){db.Entries.Find(1); db.SaveChanges(); return null;}'))]
 ,['invalid source declaration',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('interface IStore {object Read();}','interface IStore {object MissingContract();}'))]
 ,['invisible entity namespace',s=>{s.set('App/Source.cs',s.get('App/Source.cs').replace('[Table("Entries",Schema="ledger")] public class Entry { public int Id {get;set;} }',''));s.set('App/Entity.cs','using System.ComponentModel.DataAnnotations.Schema; namespace Foreign; [Table("Entries",Schema="ledger")] public class Entry {public int Id {get;set;}}');}]
 ,['unproven base model activation',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Database:DbContext {','public class ParentDatabase:DbContext {protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Other","ledger");}} public class Database:ParentDatabase {protected override void OnModelCreating(ModelBuilder b){}'))]
 ,['interface entity',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Entry','public interface Entry'))]
 ,['polymorphic entity tables',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public DbSet<Entry> Entries','public DbSet<SpecialEntry> OtherEntries {get;set;} public DbSet<Entry> Entries')+' [Table("Other")] public class SpecialEntry:Entry {}')]
])test('KNOWN_API_MODEL EF rejects '+label,()=>{
 const s=efFixture({fluent:label==='conditional mapping'});s.set('App/Source.cs',s.get('App/Source.cs').replace('.ToList()','.Find(1)'));change(s);
 assert.ok(rootData(s,'Store').every(l=>l.confidence<.9));
});
test('generic repository retains its cached DbSet identity without certifying missing context activation',async()=>{
 const r=await efMap(efFixture({generic:true}),false);
 assert.ok(r.dataConfidence<.9,JSON.stringify(r));
 assert.ok(r.links.some(l=>l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
 assert.ok(r.links.some(l=>l.kind==='DBSET'&&l.symbol?.includes('Entry')),JSON.stringify(r));
 assert.ok(tables(r).some(l=>l.symbol==='ledger.Entries'));
 assert.ok(tables(r).every(l=>l.reasons.includes('CLOSED_GENERIC_SOURCE_BINDING')));
});
for(const choice of ['conditional'])test('resolved table never erases '+choice+' DI uncertainty',async()=>{
 const r=await efMap(efFixture({[choice]:true}));
 assert.ok(r.dataConfidence<.9); assert.ok(tables(r).every(l=>l.confidence<.9));
 assert.ok(r.links.some(l=>l.reasons.includes(choice==='conditional'?'DI_REGISTRATION_ACTIVATION_UNVERIFIED':'DI_MULTIPLE_IMPLEMENTATIONS')));
});
test('resolved table follows the last unconditional R9 registration',async()=>{
 const r=await efMap(efFixture({multiple:true}));
 assert.ok(r.dataConfidence>=.9); assert.ok(tables(r).some(l=>l.symbol==='ledger.Entries'&&l.confidence>=.9));
 assert.ok(r.links.some(l=>l.symbol?.startsWith('OtherStore.Read')&&l.reasons.includes('DI_LAST_REGISTRATION_WINS')));
 assert.ok(!r.links.some(l=>l.symbol?.startsWith('Store.Read')));
});
test('R9 Replace remains capped even when the selected repository has a known API table model',async()=>{
 const s=efFixture({multiple:true});
 s.set('App/Program.cs','using Microsoft.Extensions.DependencyInjection.Extensions;\n'+s.get('App/Program.cs').replace('var app=builder.Build();','builder.Services.Replace(ServiceDescriptor.Scoped<IStore,Store>()); var app=builder.Build();'));
 const r=await efMap(s,false);
 assert.ok(tables(r).some(l=>l.reasons.includes('KNOWN_API_MODEL')),JSON.stringify(r.links));
 assert.ok(r.dataConfidence<.9,JSON.stringify(r.links));
 assert.ok(r.links.filter(l=>['SERVICE','REPOSITORY','TABLE'].includes(l.kind)).every(l=>l.confidence<.9),JSON.stringify(r.links));
});

function mediatorFixture({duplicate=false,registered=true}={}) {
 const s=fixture();
 s.set('App/Source.cs',`using Dapper; using System.Data; using Microsoft.AspNetCore.Mvc;
 namespace Example;
 [Route("ledger")] public class LedgerController:Controller {private readonly IMediator bus;
 [HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>bus.Send(new Command());}
 public interface IRequest<T> {} public class Command:IRequest<int> {}
 public interface IRequestHandler<T,R> {Task<R> Handle(T command);}
 public interface IMediator {Task<R> Send<R>(IRequest<R> command);}
 public class MessageHandler:IRequestHandler<Command,int> { private readonly IDbConnection conn;
 public Task<int> Handle(Command command)=>conn.ExecuteAsync("DELETE FROM ledger.Entries");}
 ${duplicate?'public class OtherHandler:IRequestHandler<Command,int> {private readonly IDbConnection conn; public Task<int> Handle(Command command)=>conn.ExecuteAsync("DELETE FROM Other");}':''}`);
 s.set('App/Program.cs',`using Example; var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();
 ${registered?'builder.Services.AddScoped<IRequestHandler<Command,int>,MessageHandler>();':''}
 ${duplicate?'builder.Services.AddScoped<IRequestHandler<Command,int>,OtherHandler>();':''}
 var app=builder.Build(); app.MapControllers(); app.Run();`);
 return s;
}
test('source mediator exposes the sole registered command handler but never certifies reflection dispatch',()=>{
 const r=map(mediatorFixture());
 assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.symbol?.startsWith('MessageHandler.Handle')),JSON.stringify(r));
 assert.ok(tables(r).some(l=>l.symbol==='ledger.Entries'));
 assert.ok(r.dataConfidence<.9); assert.ok(tables(r).every(l=>l.confidence<.9));
});
test('multiple handlers retain both candidates and cap both table paths',()=>{
 const r=map(mediatorFixture({duplicate:true}));
 assert.deepEqual(tables(r).map(l=>l.symbol).sort(),['Other','ledger.Entries']);
 assert.ok(r.links.some(l=>l.reasons.includes('MEDIATOR_HANDLER_AMBIGUOUS')));
 assert.ok(tables(r).every(l=>l.confidence<.9));
});
test('an unregistered handler cannot establish command dispatch',()=>{
 const r=map(mediatorFixture({registered:false}));
 assert.ok(r.links.some(l=>l.reasons.includes('MEDIATOR_HANDLER_UNRESOLVED')));
 assert.ok(tables(r).every(l=>!l.symbol));
});
