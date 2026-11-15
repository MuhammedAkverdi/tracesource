import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project = `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>`;
function fixture({ body = 'return await api.Read(id);', registration = 'builder.Services.AddRefitClient<IRemote>();', packages = project, attribute = '[Get("/remote/{id}")]', extra = '', apiRoute = '', service = false } = {}) {
  return new Map([
    ['App/App.csproj', packages],
    ['App/Program.cs', `using Refit; using Microsoft.Extensions.DependencyInjection; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); ${service ? '' : registration} var app=builder.Build(); app.MapControllers();`],
    ['App/Source.cs', `using Microsoft.AspNetCore.Mvc; using Refit; using System.Data; using Microsoft.Data.SqlClient; using Dapper; using System.Threading.Tasks;
public interface IRemote { ${attribute} Task<object> Read(int id); }
[Route("probe")] public class ProbeController:Controller {
 ${service ? 'readonly ILedgerRepository store = new LedgerRepository();' : 'readonly IRemote api; public ProbeController(IRemote value){api=value;}'}
 [HttpGet] public object Index()=>View();
 [HttpPost("go")] public async Task<object> Go(int id){ ${service ? 'return await store.Write(id);' : body} }
}
public interface ILedgerRepository { Task<object> Write(int id); }
public class LedgerRepository:ILedgerRepository { public LedgerRepository(){} public async Task<object> Write(int id){ ${service ? body : 'return null;'} } }
${apiRoute ? `[Route("remote")] public class RemoteController:ControllerBase { [HttpGet("{id}")] public object Read(int id)=>null; }` : ''}
${extra}`],
    ['App/Views/Probe/Index.cshtml', '<button id="go" onclick="fetch(\'/probe/go\',{method:\'POST\'});">Go</button>'],
  ]);
}
const run = options => createConfidenceMapper(fixture(options), {semantic:true, efModel:null})({id:'cov28', page:'/Probe', selector:'#go', interaction:'click'});
const rows = (r, kind) => r.links.filter(l => l.kind === kind);
const upgraded = r => rows(r, 'TABLE').some(l => l.reasons.includes('STORED_PROCEDURE_LITERAL_TARGET'));
const closed = r => assert.ok(r.chainConfidence < .9, JSON.stringify(r.links));

test('R24 package recipe lifts missing Refit metadata to .92', () => {
  const r = run({apiRoute:true});
  assert.equal(rows(r,'REFIT')[0]?.confidence, .92, JSON.stringify(r.links));
  assert.ok(rows(r,'REFIT')[0].reasons.includes('REFIT_PACKAGE_RECIPE'));
  assert.ok(r.chainConfidence >= .9, JSON.stringify(r.links));
});
for (const [name, options] of [
  ['no package', {packages:project.replace(/<ItemGroup>[\s\S]*<\/ItemGroup>/,'')}],
  ['duplicate registration', {registration:'builder.Services.AddRefitClient<IRemote>(); builder.Services.AddRefitClient<IRemote>();'}],
  ['conditional registration', {registration:'if(builder.Environment.IsDevelopment()) builder.Services.AddRefitClient<IRemote>();'}],
  ['nonliteral attribute', {attribute:'[Get(Path)]',extra:'public static class Paths { public const string Path="/remote/{id}"; }'}],
]) test('R24 negative '+name, () => {
  const r=run(options); assert.ok(!rows(r,'REFIT').some(l=>l.reasons.includes('REFIT_PACKAGE_RECIPE'))); closed(r);
});
test('R24 source attribute keeps existing confidence without new recipe',()=>{
  const r=run({extra:'public class GetAttribute:System.Attribute { public GetAttribute(string path){} }'});
  assert.equal(rows(r,'REFIT')[0]?.confidence,.94);
  assert.ok(!rows(r,'REFIT')[0]?.reasons.includes('REFIT_PACKAGE_RECIPE'));
});

const ado = 'using(var conn=new SqlConnection("")){using(var cmd=new SqlCommand("ledger.Close",conn)){cmd.CommandType=CommandType.StoredProcedure; return cmd.ExecuteNonQuery();}}';
const dapper = 'using IDbConnection conn=new SqlConnection(""); return await conn.ExecuteAsync("ledger.Close",new {Id=id},commandType:CommandType.StoredProcedure);';
for (const [name,body] of [['ADO',ado],['Dapper',dapper]]) test('R25 '+name+' literal procedure target certifies repository and HTTP write', () => {
  const r=run({body,service:true});
  assert.ok(upgraded(r), JSON.stringify(r.links));
  assert.equal(rows(r,'TABLE')[0].confidence,.92,JSON.stringify(r.links));
  assert.equal(rows(r,'TABLE')[0].targetKind,'STORED_PROCEDURE');
  assert.equal(rows(r,'TABLE')[0].symbol,'ledger.Close');
  assert.equal(rows(r,'REPOSITORY')[0]?.confidence,.92,JSON.stringify(r.links));
  assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links));
  assert.ok(!r.links.some(l=>l.reasons.includes('HTTP_WRITE_TARGET_UNVERIFIED')));
});
for (const [name,body] of [
  ['variable command text',ado.replace('new SqlCommand("ledger.Close",conn)','new SqlCommand(name,conn)').replace('using(var conn','var name="ledger.Close"; using(var conn')],
  ['concatenated command text',ado.replace('"ledger.Close",conn','"ledger."+"Close",conn')],
  ['no CommandType',ado.replace('cmd.CommandType=CommandType.StoredProcedure;','')],
  ['CommandType on other object',ado.replace('cmd.CommandType=','other.CommandType=')],
  ['execute other object',ado.replace('return cmd.ExecuteNonQuery()','return other.ExecuteNonQuery()')],
  ['Dapper no commandType',dapper.replace(',commandType:CommandType.StoredProcedure','')],
  ['Dapper config command',dapper.replace('"ledger.Close"','System.Environment.GetEnvironmentVariable("SP")')],
  ['Dapper concatenation',dapper.replace('"ledger.Close"','"ledger."+"Close"')],
  ['Dapper conditional',`if(id>0){${dapper}} return null;`],
]) test('R25 negative '+name,()=>{const r=run({body,service:true}); assert.equal(upgraded(r),false); closed(r);});

test('R26 zero API candidates produces external boundary',()=>{
  const r=run(); assert.equal(rows(r,'EXTERNAL_SERVICE').length,1); assert.equal(rows(r,'API_ACTION').length,0);
  assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links));
});
test('R26 existing API candidate stays internal',()=>{
  const r=run({apiRoute:true}); assert.equal(rows(r,'EXTERNAL_SERVICE').length,0); assert.equal(rows(r,'API_ACTION').length,1);
});
test('R26 multiple API candidates remain ambiguous',()=>{
  const r=run({apiRoute:true,extra:'[Route("remote")] public class OtherController:ControllerBase { [HttpGet("{id}")] public object Read(int id)=>null; }'});
  assert.equal(rows(r,'EXTERNAL_SERVICE').length,0); assert.ok(rows(r,'API_ACTION').some(l=>l.reasons.includes('API_ROUTE_AMBIGUOUS'))); closed(r);
});
test('R26 external call does not certify catch-only SP',()=>{
  const r=run({body:`try { await api.Read(id); } catch { ${dapper} } return null;`});
  assert.equal(upgraded(r),false); closed(r);
});
test('R26 external call null guard continues to the main-flow SP',()=>{
  const r=run({body:`var response=await api.Read(id); if(response==null)return false; ${dapper}`});
  assert.equal(rows(r,'EXTERNAL_SERVICE').length,1);
  assert.ok(upgraded(r),JSON.stringify(r.links));
  assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links));
});
test('R26 same path in another project stays an internal API candidate',()=>{
  const s=fixture();
  s.set('Remote/Remote.csproj',project);
  s.set('Remote/Program.cs','var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app=builder.Build(); app.MapControllers();');
  s.set('Remote/Api.cs','using Microsoft.AspNetCore.Mvc; [Route("remote")] public class RemoteController:ControllerBase { [HttpGet("{id}")] public object Read(int id)=>null; }');
  const r=createConfidenceMapper(s,{semantic:true,efModel:null})({id:'cross-project',page:'/Probe',selector:'#go',interaction:'click'});
  assert.equal(rows(r,'EXTERNAL_SERVICE').length,0);
  assert.equal(rows(r,'API_ACTION').length,1);
});
test('R25 a null guard does not authorize another conditional SP',()=>{
  const r=run({body:`var response=await api.Read(id); if(response==null)return false; if(id>0){${dapper}} return null;`});
  assert.equal(upgraded(r),false); closed(r);
});
test('R25 source CommandType cannot provide the Dapper enum proof',()=>{
  const r=run({body:dapper,service:true,extra:'public enum CommandType { StoredProcedure }'});
  assert.equal(upgraded(r),false); closed(r);
});
function runHttp(body, extra='') {
  const s=fixture({body,extra});
  s.set('App/Source.cs',s.get('App/Source.cs').replace('using Refit;','using Refit; using System.Net.Http;'));
  return createConfidenceMapper(s,{semantic:true,efModel:null})({id:'http',page:'/Probe',selector:'#go',interaction:'click'});
}
test('R26 literal HttpClient external boundary retains following main-flow SP',()=>{
  const r=runHttp(`using var client=new HttpClient(); await client.GetAsync("https://remote.invalid/outside"); ${dapper}`);
  assert.equal(rows(r,'EXTERNAL_SERVICE').length,1,JSON.stringify(r.links));
  assert.equal(rows(r,'API_ACTION').length,0);
  assert.ok(upgraded(r),JSON.stringify(r.links));
  assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links));
});
test('R26 dynamic HttpClient destination remains unresolved',()=>{
  const r=runHttp('using var client=new HttpClient(); return await client.GetAsync(System.Environment.GetEnvironmentVariable("DEST"));');
  assert.equal(rows(r,'EXTERNAL_SERVICE').length,0); closed(r);
});
