import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture({ input = 'configuration.GetConnectionString("DefaultConnection") ?? ""', parameter = 'IConfiguration configuration', serviceRegistration = 'builder.Services.AddScoped<IXServisi,XServisi>();', body, imports = 'using Microsoft.Extensions.Configuration;' } = {}) {
  return new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Dapper" Version="2.1.28"/><PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6"/><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>'],
    ['App/Program.cs', `using Refit; using Microsoft.Extensions.DependencyInjection; using Microsoft.Extensions.Configuration; using Microsoft.AspNetCore.Builder;
var builder=WebApplication.CreateBuilder(args);
builder.Services.AddRazorPages();
${serviceRegistration}
builder.Services.AddRefitClient<IYRefitApi>();
var app=builder.Build(); app.MapRazorPages();`],
    ['App/Pages/Save.cshtml', '@page\n@model SaveModel\n<form method="post"><button id="save" type="submit">Save</button></form>'],
    ['App/Pages/Save.cshtml.cs', `using Microsoft.AspNetCore.Mvc.RazorPages; using System.Threading.Tasks;
public class SaveModel:PageModel {
 private readonly IXServisi _service;
 public SaveModel(IXServisi service){_service=service;}
 public async Task OnPost(int a,string b,string c){await _service.KaydetAsync(a,b,c);}
}`],
    ['App/Api.cs', 'using Refit; using System.Threading.Tasks; public interface IYRefitApi { [Get("/remote/{c}")] Task<object> GetAsync(string c); }'],
    ['App/Store.cs', `using Dapper; using System.Data; using Microsoft.Data.SqlClient; using System.Threading.Tasks; ${imports} using Microsoft.Extensions.Options;
public class ConnectionOptions { public string ConnectionString {get;set;} }
public interface IXServisi { Task<bool> KaydetAsync(int a,string b,string c); }
public class XServisi : IXServisi {
 private readonly IYRefitApi _refitApi; private readonly string _connectionString;
 public XServisi(IYRefitApi refitApi,${parameter}) {
   _refitApi=refitApi;
   _connectionString=${input};
 }
 public async Task<bool> KaydetAsync(int a,string b,string c) {
   var bilgi=await _refitApi.GetAsync(c); if(bilgi==null)return false;
   using IDbConnection conn=new SqlConnection(_connectionString);
   ${body ?? `var rows=await conn.ExecuteAsync(
       "sp_Y",
       new { A=a, B=b, C=c },
       commandType:CommandType.StoredProcedure);
   return rows>=0;`}
 }
}`],
  ]);
}

function run(options, edit = () => {}) {
  const sources=fixture(options);
  edit(sources);
  return { sources, result:createConfidenceMapper(sources,{semantic:true,efModel:null})({id:'cov41',page:'/Save',selector:'#save',interaction:'click'}) };
}

for (const [name, options] of [
  ['constructor IConfiguration with fallback', {}],
  ['constructor IConfiguration without fallback', {input:'configuration.GetConnectionString("DefaultConnection")'}],
  ['Web SDK implicit IConfiguration with fallback', {imports:''}],
  ['Web SDK implicit IConfiguration without fallback', {imports:'',input:'configuration.GetConnectionString("DefaultConnection")'}],
  ['fully qualified IConfiguration', {imports:'',parameter:'global::Microsoft.Extensions.Configuration.IConfiguration configuration'}],
  ['constructor IOptions value', {parameter:'IOptions<ConnectionOptions> options',input:'options.Value.ConnectionString'}],
  ['constructor literal', {input:'""'}],
  ['DI string from builder configuration', {parameter:'string connectionString',input:'connectionString',serviceRegistration:'builder.Services.AddScoped<IXServisi>(sp=>new XServisi(sp.GetRequiredService<IYRefitApi>(),builder.Configuration.GetConnectionString("DefaultConnection")));'}],
]) test('COV41 upgrade-only: '+name, () => {
  const {sources,result}=run(options);
  const tables=result.links.filter(l=>l.kind==='TABLE');
  assert.equal(tables.length,1,JSON.stringify(result.links));
  assert.equal(tables[0].symbol,'sp_Y');
  assert.equal(tables[0].targetKind,'STORED_PROCEDURE');
  assert.ok(tables[0].confidence>=.92,JSON.stringify(result.links));
  assert.equal(tables[0].line,sources.get('App/Store.cs').split('\n').findIndex(l=>l.includes('"sp_Y"'))+1);
  assert.ok(result.links.some(l=>l.kind==='SERVICE'&&l.confidence>=.92),JSON.stringify(result.links));
  assert.equal(result.links.filter(l=>l.kind==='EXTERNAL_SERVICE').length,1);
  assert.ok(!result.links.some(l=>l.reasons.includes('SQL_METHOD_EFFECTS_UNVERIFIED')||l.reasons.includes('HTTP_WRITE_TARGET_UNVERIFIED')));
});

test('COV41 project-scoped global IConfiguration import', () => {
  const {result}=run({imports:''}, sources=>{
    sources.set('App/App.csproj',sources.get('App/App.csproj').replace('<ImplicitUsings>enable</ImplicitUsings>','<ImplicitUsings>disable</ImplicitUsings>'));
    sources.set('App/Imports.cs','global using Microsoft.Extensions.Configuration;');
  });
  assert.equal(result.links.find(l=>l.symbol==='sp_Y')?.confidence,.92,JSON.stringify(result.links));
});

for(const [name,options,edit] of [
  ['missing command type', {}, s=>s.replace(',\n       commandType:CommandType.StoredProcedure','')],
  ['variable procedure name', {}, s=>s.replace('var rows=await','var procedure="sp_Y"; var rows=await').replace('"sp_Y",','procedure,')],
  ['two conditional procedure targets', {body:'if(a>0) await conn.ExecuteAsync("sp_Y",new {A=a},commandType:CommandType.StoredProcedure); else await conn.ExecuteAsync("sp_Z",new {A=a},commandType:CommandType.StoredProcedure); return true;'}, s=>s],
  ['empty constructor then connection mutation', {}, s=>s.replace('new SqlConnection(_connectionString);','new SqlConnection(); conn.ConnectionString=_connectionString;')],
  ['configuration parameter reassigned', {}, s=>s.replace('_refitApi=refitApi;','_refitApi=refitApi; configuration=null;')],
  ['mutable connection field', {}, s=>s.replace('readonly string','string')],
  ['unknown options method', {parameter:'IOptions<ConnectionOptions> options',input:'options.ToString()'}, s=>s],
  ['source-defined options contract', {parameter:'IOptions<ConnectionOptions> options',input:'options.Value.ConnectionString'}, s=>s+'\npublic interface IOptions<T> { T Value {get;} }'],
  ['source-defined configuration contract', {}, s=>s+'\npublic interface IConfiguration { string GetConnectionString(string name); }'],
]) test('COV41 fails closed: '+name, () => {
  const {result}=run(options, sources=>sources.set('App/Store.cs',edit(sources.get('App/Store.cs'))));
  assert.ok(!result.links.some(l=>l.kind==='TABLE'&&l.confidence>=.9),JSON.stringify(result.links));
});

for(const foreignGlobal of [false,true]) test('COV41 fails closed: disabled implicit imports'+(foreignGlobal?' with foreign global using':''), () => {
  const {result}=run({imports:''}, sources=>{
    sources.set('App/App.csproj',sources.get('App/App.csproj').replace('<ImplicitUsings>enable</ImplicitUsings>','<ImplicitUsings>disable</ImplicitUsings>'));
    if(foreignGlobal){
      sources.set('Other/Other.csproj','<Project Sdk="Microsoft.NET.Sdk"/>');
      sources.set('Other/Imports.cs','global using Microsoft.Extensions.Configuration;');
    }
  });
  assert.ok(!result.links.some(l=>l.kind==='TABLE'&&l.confidence>=.9),JSON.stringify(result.links));
});
