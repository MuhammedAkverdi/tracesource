import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const sqlBody = 'using (var conn = new SqlConnection("")) {using (var cmd = new SqlCommand("SELECT * FROM Entries",conn)) {return cmd.ExecuteScalar();}}';
function run({name='EntryGateway',contract=name,body=sqlBody,extra='',bases='',action='Read',imports='using System.Data; using System.Data.Common; using System.Data.SqlClient; using Dapper;'}={}) {
 const sources=new Map([
  ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
  ['App/Source.cs',`${imports} using Microsoft.AspNetCore.Mvc;
namespace Example;
[Route("entries")] public class EntryController:Controller {private readonly ${contract} store; public EntryController(${contract} value){store=value;}
[HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>store.${action}();}
public class ${name}${bases} {public object Read(){${body}} public object Ping()=>42;}
${extra}`],
  ['App/Program.cs',`using Example; using Microsoft.Extensions.DependencyInjection; var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddScoped<${contract}${contract===name?'':','+name}>();var app=builder.Build();app.MapControllers();app.Run();`],
  ['App/Views/Entry/Index.cshtml','<a id="go" href="/entries/read">Read</a>']
 ]);
 return createConfidenceMapper(sources,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:[]}})({id:'role-fix',page:'/entries',selector:'#go',interaction:'click'});
}
const role=(r,name,kind)=>assert.ok(r.links.some(l=>l.kind===kind&&l.symbol?.includes(name+'.')),JSON.stringify(r));
const noTableProof=r=>assert.equal(r.links.some(l=>l.kind==='TABLE'&&l.confidence>=.9),false);

for(const name of ['EntryDal','EntryRepository','EntryGateway'])test('cov7a fix local using SqlConnection: '+name,()=>role(run({name}),name,'REPOSITORY'));
test('cov7a fix local using-var Dapper connection upgrades SERVICE',()=>role(run({body:'using var conn=new SqlConnection("");return conn.Query<int>("SELECT * FROM Entries");'}),'EntryGateway','REPOSITORY'));
test('cov7a fix local DbCommand from provider factory upgrades SERVICE',()=>{
 const r=run({body:'DbProviderFactory factory=DbProviderFactories.GetFactory("offline");using DbCommand cmd=factory.CreateCommand();cmd.CommandText="SELECT * FROM Entries";return cmd.ExecuteScalar();'});
 role(r,'EntryGateway','REPOSITORY');noTableProof(r);
});
for(const name of ['EntryDal','EntryGateway'])test('cov7a fix source static SqlHelper: '+name,()=>{
 const r=run({name,body:'return SqlHelper.ExecuteReader();',extra:`public static class SqlHelper {public static object ExecuteReader(){${sqlBody}}}`});
 role(r,name,'REPOSITORY');
});
for(const name of ['EntryDal','EntryGateway'])test('cov7a fix source BaseDal delegation: '+name,()=>{
 const r=run({name,bases:':BaseDal',body:'return base.Load();',extra:`public class BaseDal {public object Load(){${sqlBody}}}`});
 role(r,name,'REPOSITORY');
});
test('cov7a fix inherited data method retains REPOSITORY',()=>{
 const r=run({name:'EntryDal',bases:':BaseDal',action:'Load',extra:`public class BaseDal {public object Load(){${sqlBody}}}`});role(r,'BaseDal','REPOSITORY');
});
test('cov7a fix historical interface role cannot be downgraded',()=>{
 const r=run({contract:'IEntryRepository',bases:':IEntryRepository',body:'return UnknownHelper.ExecuteReader();',extra:'public interface IEntryRepository {object Read();}'});
 role(r,'EntryGateway','REPOSITORY');noTableProof(r);
});
for(const name of ['EntryDal','EntryGateway'])test('cov7a fix unknown static helper supplies no upgrade: '+name,()=>{
 const r=run({name,body:'return UnknownHelper.ExecuteReader();'});role(r,name,name==='EntryDal'?'REPOSITORY':'SERVICE');noTableProof(r);
});
for(const name of ['EntryDal','EntryGateway'])test('cov7a fix mixed class preserves non-data method role: '+name,()=>{
 const r=run({name,action:'Ping'});role(r,name,name==='EntryDal'?'REPOSITORY':'SERVICE');noTableProof(r);
});
test('cov7a fix source static helper without database behavior cannot upgrade',()=>{
 const r=run({body:'return SqlHelper.ExecuteReader();',extra:'public static class SqlHelper {public static object ExecuteReader()=>42;}'});role(r,'EntryGateway','SERVICE');noTableProof(r);
});
test('cov7a fix fake source SqlCommand cannot upgrade',()=>{
 const r=run({body:'var cmd=new SqlCommand();return cmd.ExecuteScalar();',extra:'public class SqlCommand {public object ExecuteScalar()=>42;}'});role(r,'EntryGateway','SERVICE');noTableProof(r);
});
test('cov7a fix service delegation does not copy downstream data role',()=>{
 const r=run({body:'return new DataAccess().Read();',extra:`public class DataAccess {public object Read(){${sqlBody}}}`});role(r,'EntryGateway','SERVICE');
});
test('cov7a fix recursive static helper fails closed',()=>{
 const r=run({body:'return SqlHelper.ExecuteReader();',extra:'public static class SqlHelper {public static object ExecuteReader()=>SqlHelper.ExecuteReader();}'});role(r,'EntryGateway','SERVICE');noTableProof(r);
});
test('cov7a fix unresolved DbCommand spelling supplies no platform evidence',()=>{
 const r=run({imports:'using UnknownLibrary;',body:'DbCommand cmd=UnknownHelper.CreateCommand();return cmd.ExecuteScalar();'});role(r,'EntryGateway','SERVICE');noTableProof(r);
});
test('cov7a fix invalid platform command namespace supplies no upgrade',()=>{
 const r=run({body:'System.Data.SqlCommand cmd=UnknownHelper.CreateCommand();return cmd.ExecuteScalar();'});role(r,'EntryGateway','SERVICE');noTableProof(r);
});
test('cov7a fix field shadowing a static helper supplies no upgrade',()=>{
 const r=run({bases:':Holder',body:'return SqlHelper.ExecuteReader();',extra:`public class Holder {protected FakeHelper SqlHelper=new FakeHelper();} public class FakeHelper {public object ExecuteReader()=>42;} public static class SqlHelper {public static object ExecuteReader(){${sqlBody}}}`});role(r,'EntryGateway','SERVICE');noTableProof(r);
});
