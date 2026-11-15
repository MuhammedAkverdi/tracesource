import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture({ service = false, connection = '_connectionString', declaration = 'await using var', body } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Dapper" Version="2.1.28"/><PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6"/><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>'],
    ['App/Program.cs', `using Refit; using Microsoft.Extensions.DependencyInjection;
var builder=WebApplication.CreateBuilder(args);
builder.Services.AddRazorPages();
builder.Services.AddScoped<IXDeposu,XDeposu>();
builder.Services.AddScoped<IYServisi,YServisi>();
builder.Services.AddRefitClient<IYRefitApi>();
var app=builder.Build(); app.MapRazorPages();`],
    ['App/Pages/Close.cshtml', '@page\n@model CloseModel\n<form method="post"><button id="close" type="submit">Close</button></form>'],
    ['App/Pages/Close.cshtml.cs', `using Microsoft.AspNetCore.Mvc.RazorPages; using System.Threading.Tasks;
public class CloseModel:PageModel {
 private readonly ${service ? 'IYServisi' : 'IXDeposu'} _depo;
 public CloseModel(${service ? 'IYServisi' : 'IXDeposu'} depo){_depo=depo;}
 public async Task OnPost(int id){await _depo.BlokeCozAsync(id);}
}`],
    ['App/Api.cs', 'using Refit; using System.Threading.Tasks; public interface IYRefitApi { [Get("/remote/{kod}")] Task<object> GetAsync(int kod); }'],
    ['App/Store.cs', `using Dapper; using System.Data; using Microsoft.Data.SqlClient; using System.Threading.Tasks; using Microsoft.Extensions.Configuration;
public interface IXDeposu { Task BlokeCozAsync(int id); }
public interface IYServisi { Task<bool> BlokeCozAsync(int id); }
public class ${service ? 'YServisi:IYServisi' : 'XDeposu:IXDeposu'} {
 private readonly string _connectionString${service ? ';' : ' = "";'}
 ${service ? 'private readonly IYRefitApi _refitApi; public YServisi(IYRefitApi refitApi,IConfiguration configuration){_refitApi=refitApi;_connectionString=configuration.GetConnectionString("DefaultConnection") ?? "";}' : ''}
 public async Task${service ? '<bool>' : ''} BlokeCozAsync(int id) {
 ${service ? 'var b=await _refitApi.GetAsync(id); if(b==null)return false;' : ''}
 ${declaration} conn=new SqlConnection(${connection});
 ${body ?? `await conn.ExecuteAsync(
     "${service ? 'sp_Y' : 'sp_X'}",
     new { Id=id${service ? ', B=id' : ''} },
     commandType: CommandType.StoredProcedure);`}
 ${service ? 'return true;' : ''}
 }
}`],
  ]);
  return sources;
}

function run(options, edit = () => {}) {
  const sources=fixture(options);
  edit(sources);
  return { sources, result:createConfidenceMapper(sources,{semantic:true,efModel:null})({id:'cov39',page:'/Close',selector:'#close',interaction:'click'}) };
}

for (const service of [false,true]) test(`R34 upgrade-only: ${service ? 'Refit service + IDbConnection + constructor config' : 'DI repository + await using + readonly literal field'}`, () => {
  const {sources,result}=run({service,declaration:service ? 'using IDbConnection' : 'await using var'});
  const sp=result.links.find(l=>l.symbol===(service ? 'sp_Y' : 'sp_X'));
  assert.ok(sp?.confidence>=.92,JSON.stringify(result.links));
  assert.equal(sp.targetKind,'STORED_PROCEDURE');
  assert.equal(sp.line,sources.get('App/Store.cs').split('\n').findIndex(l=>l.includes(`"${sp.symbol}"`))+1);
  assert.ok(result.links.some(l=>l.kind===(service ? 'SERVICE' : 'REPOSITORY') && l.confidence>=.92),JSON.stringify(result.links));
  assert.equal(result.links.filter(l=>l.kind==='TABLE').length,1);
  assert.ok(!result.links.some(l=>l.reasons.includes('HTTP_WRITE_TARGET_UNVERIFIED') || l.reasons.includes('SQL_METHOD_EFFECTS_UNVERIFIED')));
  if(service) assert.equal(result.links.filter(l=>l.kind==='EXTERNAL_SERVICE').length,1);
});

for(const [name,options,edit] of [
  ['local literal', {connection:'""'}, () => {}],
  ['this-qualified readonly field', {connection:'this._connectionString'}, () => {}],
  ['local IDbConnection with literal field', {declaration:'using IDbConnection'}, () => {}],
  ['R25 without Dapper package metadata', {}, s=>s.set('App/App.csproj',s.get('App/App.csproj').replace('<PackageReference Include="Dapper" Version="2.1.28"/>',''))],
]) test('R34 upgrade-only local connection: '+name, () => {
  const {result}=run(options,edit);
  assert.equal(result.links.find(l=>l.symbol==='sp_X')?.confidence,.92,JSON.stringify(result.links));
  assert.equal(result.links.find(l=>l.kind==='REPOSITORY')?.confidence,.92,JSON.stringify(result.links));
});

for(const [name,edit] of [
  ['unknown local value', s=>s.replace('await using var conn=new SqlConnection(_connectionString);','var cfg=id.ToString(); using var conn=new SqlConnection(cfg);')],
  ['mutable field', s=>s.replace('readonly string','string')],
  ['unknown field initializer', s=>s.replace('string _connectionString = ""','string _connectionString = System.Environment.GetEnvironmentVariable("CONNECTION")')],
  ['reassigned connection', s=>s.replace('await using var conn=', 'var conn=').replace('await conn.ExecuteAsync(', 'conn=new SqlConnection(""); await conn.ExecuteAsync(')],
  ['mutated connection string', s=>s.replace('await conn.ExecuteAsync(', 'conn.ConnectionString=""; await conn.ExecuteAsync(')],
  ['unknown constructor configuration', s=>s.replace('configuration.GetConnectionString("DefaultConnection") ?? ""','configuration.ToString()')],
]) test('R34 local connection fails closed: '+name, () => {
  const {result}=run({service:name==='unknown constructor configuration'}, sources=>sources.set('App/Store.cs',edit(sources.get('App/Store.cs'))));
  assert.ok(!result.links.some(l=>l.targetKind==='STORED_PROCEDURE' && l.confidence>=.9),JSON.stringify(result.links));
});
