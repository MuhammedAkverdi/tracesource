import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper, actionMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { apiVersionModel } from '../packages/multi-repo-workspace/src/confidence-api-version.js';

const project = `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/><PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/></ItemGroup></Project>`;
const controller = (name, version, methods, ns = 'V1') => `using Microsoft.AspNetCore.Mvc; using Asp.Versioning; using Api.Services;
namespace Api.Controllers.${ns};
[ApiController] ${version} [Route("api/v{version:apiVersion}/[controller]")]
public class ${name} : BaseApiController {
 private readonly IStoreService store; public ${name}(IStoreService value){store=value;}
 ${methods}
}`;
const get = (name, route = '') => `[HttpGet${route ? `("${route}")` : ''}] public object ${name}(int id = 7) => store.Read(id);`;
function fixture() {
  return new Map([
    ['Web/Web.csproj', project.replace('<PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/>','').replace('</ItemGroup>', '<ProjectReference Include="../Api/Api.csproj"/></ItemGroup>')],
    ['Api/Api.csproj', project.replace('</ItemGroup>','<PackageReference Include="Dapper" Version="2.1.35"/><PackageReference Include="Microsoft.Data.SqlClient" Version="5.2.2"/></ItemGroup>')],
    ['Web/Program.cs', `using Refit; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); builder.Services.AddRefitClient<IRemote>(); builder.Services.AddHttpClient<IVaultClient,VaultClient>(client=>{client.BaseAddress=new System.Uri("http://localhost:5200");}); var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/Program.cs', `using Api.Services; using Asp.Versioning; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers(); builder.Services.AddScoped<IStoreService,StoreService>(); builder.Services.AddScoped<IStoreRepository,StoreRepository>(); builder.Services.AddApiVersioning(o=>{o.DefaultApiVersion=new ApiVersion(1,0); o.AssumeDefaultVersionWhenUnspecified=true; o.ReportApiVersions=true;}).AddMvc(); var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Web/Source.cs', `using Microsoft.AspNetCore.Mvc; using Refit; using System.Net.Http.Json;
public interface IRemote {
 [Get("/api/v1/Guarantees")] Task<object> Browse();
 [Get("/api/v1/Guarantees/{id}")] Task<object> Detail(int id);
 [Post("/api/v1/Guarantees/{id}/release")] Task<object> Release(int id);
 [Get("/api/v2/Guarantees/{id}")] Task<object> DetailV2(int id);
}
public interface IVaultClient { Task<object> History(); }
public class VaultClient:IVaultClient { private readonly HttpClient client; public VaultClient(HttpClient client){this.client=client;} public async Task<object> History()=>await client.GetFromJsonAsync<object>("/api/v1/VaultOrders/history"); }
[Route("probe")] public class ProbeController:Controller {
 private readonly IRemote api; private readonly IVaultClient vault; public ProbeController(IRemote api, IVaultClient vault){this.api=api; this.vault=vault;}
 [HttpGet] public IActionResult Index()=>View();
 [HttpGet("browse")] public async Task<object> Browse()=>await api.Browse();
 [HttpGet("detail")] public async Task<object> Detail()=>await api.Detail(7);
 [HttpGet("release")] public async Task<object> Release()=>await api.Release(7);
 [HttpGet("v2")] public async Task<object> DetailV2()=>await api.DetailV2(7);
 [HttpGet("history")] public async Task<object> History()=>await vault.History();
}`],
    ['Web/Views/Probe/Index.cshtml', `<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script><a id="browse" href="/probe/browse">Browse</a><a id="detail" href="/probe/detail">Detail</a><a id="release" href="/probe/release">Release</a><a id="v2" href="/probe/v2">V2</a><a id="history" href="/probe/history">History</a>
<button id="direct" onclick="location.href='/api/v1/ClearingBatches/7'">Direct</button>
<button id="close" onclick="$.ajax({url:'/api/v1/ClearingBatches/7/close',method:'POST'})">Close</button>`],
    ['Api/Base.cs', 'using Microsoft.AspNetCore.Mvc; public abstract class BaseApiController:ControllerBase {}'],
    ['Api/GuaranteesV1.cs', controller('GuaranteesController', '[ApiVersion("1.0")]', `${get('Browse')} ${get('Detail','{id:int}')} [HttpPost("{id:int}/release")] public object Release(int id)=>store.Read(id);`)],
    ['Api/GuaranteesV2.cs', controller('GuaranteesController', '[ApiVersion("2.0")]', get('Detail','{id:int}'), 'V2')],
    ['Api/Vault.cs', controller('VaultOrdersController', '[ApiVersion("1.0")]', get('History','history'))],
    ['Api/Clearing.cs', controller('ClearingBatchesController', '[ApiVersion("1.0")]', `${get('Detail','{id:int}')} [HttpPost("{id:int}/close")] public object Close(int id)=>store.Read(id);`)],
    ['Api/Store.cs', `using Dapper; using System.Data; using Microsoft.Data.SqlClient; namespace Api.Services;
public interface IStoreService { object Read(int id); }
public class StoreService:IStoreService { private readonly IStoreRepository repository; public StoreService(IStoreRepository value){repository=value;} public object Read(int id)=>repository.Read(id); }
public interface IStoreRepository { object Read(int id); }
public class StoreRepository:IStoreRepository { public object Read(int id){ using IDbConnection conn=new SqlConnection(""); return conn.Execute("ledger.Read",new {Id=id},commandType:CommandType.StoredProcedure); } }`]
  ]);
}
const edit = (s,f,a,b) => s.set(f,s.get(f).replaceAll(a,b));
const mapper = s => createConfidenceMapper(s,{semantic:true,efModel:null});
const run = (s,selector='#browse') => mapper(s)({id:'cov43',page:'/probe',selector,interaction:'click'});
const api = r => r.links.filter(l=>l.kind==='API_ACTION');
const closed = r => assert.ok(!api(r).some(l=>l.confidence>=.9),JSON.stringify(r.links));
const queryReaderDefault = s => {
  edit(s,'Api/GuaranteesV1.cs','api/v{version:apiVersion}/','api/');
  edit(s,'Web/Source.cs','/api/v1/Guarantees','/api/Guarantees?api-version=1.0');
};

test('R37 seven entry paths select V1/V2 by namespace and continue through service/repository',()=>{
  const map=mapper(fixture());
  for(const [selector,file,symbol] of [['browse','GuaranteesV1','Browse'],['detail','GuaranteesV1','Detail'],['release','GuaranteesV1','Release'],['v2','GuaranteesV2','Detail'],['history','Vault','History'],['direct','Clearing','Detail'],['close','Clearing','Close']]){
    const r=map({id:selector,page:'/probe',selector:'#'+selector,interaction:'click'});
    assert.ok(api(r).some(l=>l.file===`Api/${file}.cs`&&l.symbol.includes('.'+symbol+'(')&&l.confidence>=.92),JSON.stringify(r.links));
    for(const kind of ['SERVICE','REPOSITORY']) assert.ok(r.links.some(l=>l.kind===kind&&l.file==='Api/Store.cs'&&l.confidence>0),JSON.stringify(r.links));
    assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='ledger.Read'&&l.confidence>0),JSON.stringify(r.links));
  }
});

for(const [name,mutate,selector] of [
  ['undeclared v3',s=>edit(s,'Web/Source.cs','/api/v1/Guarantees','/api/v3/Guarantees')],
  ['missing version declaration',s=>edit(s,'Api/GuaranteesV1.cs','[ApiVersion("1.0")]','')],
  ['duplicate controller same version',s=>s.set('Api/Duplicate.cs',s.get('Api/GuaranteesV1.cs').replace('namespace Api.Controllers.V1','namespace Api.Controllers.Other'))],
  ['int literal rejects abc',s=>edit(s,'Web/Source.cs','/api/v1/Guarantees/{id}','/api/v1/Guarantees/abc'),'#detail'],
  ['NonController',s=>edit(s,'Api/GuaranteesV1.cs','[ApiController]','[ApiController] [NonController]')],
  ['unknown declaration expression',s=>edit(s,'Api/GuaranteesV1.cs','[ApiVersion("1.0")]','[ApiVersion(Versions.Current)]')],
  // lider karari COV58-CONTRACT-01 (orchestrator/brief-conf-map-cov58.md)
  ['query excluded by URL-segment-only reader',s=>{queryReaderDefault(s);edit(s,'Api/Program.cs','o.ReportApiVersions=true;','o.ReportApiVersions=true; o.ApiVersionReader=new UrlSegmentApiVersionReader();');}],
  ['custom query reader name does not consume api-version',s=>{queryReaderDefault(s);edit(s,'Api/Program.cs','o.ReportApiVersions=true;','o.ReportApiVersions=true; o.ApiVersionReader=new QueryStringApiVersionReader("v");');}],
  ['action mapping contradicts controller',s=>edit(s,'Api/GuaranteesV1.cs','[HttpGet]','[MapToApiVersion("2.0")] [HttpGet]')],
  ['browser invalid constrained id',s=>edit(s,'Web/Views/Probe/Index.cshtml','ClearingBatches/7','ClearingBatches/abc'),'#direct'],
  ['browser undeclared version',s=>edit(s,'Web/Views/Probe/Index.cshtml','/api/v1/','/api/v3/'),'#close']
  ,['Refit string cannot prove int constraint',s=>edit(s,'Web/Source.cs','Task<object> Detail(int id)','Task<object> Detail(string id)'),'#detail']
  ,['source version attribute shadow',s=>s.set('Api/Shadow.cs','public class ApiVersionAttribute:System.Attribute { public ApiVersionAttribute(string value){} }')]
  ,['unsupported version package cannot certify missing attribute',s=>edit(s,'Api/Api.csproj','Asp.Versioning.Mvc" Version="8.1.0','Asp.Versioning.Mvc" Version="9.0.0')]
]) test('R37 fail closed: '+name,()=>closed(run((s=>{mutate(s);return s;})(fixture()),selector)));

// lider karari COV58-CONTRACT-01 (orchestrator/brief-conf-map-cov58.md)
test('R50 supersedes R37 query-reader default',()=>{
  const s=fixture();queryReaderDefault(s);
  const result=run(s), actions=api(result);
  assert.equal(actions.length,1,JSON.stringify(result.links));
  assert.ok(actions[0].confidence>=.90,JSON.stringify(actions));
  assert.equal(actions[0].file,'Api/GuaranteesV1.cs');
  assert.match(actions[0].symbol,/^GuaranteesController\.Browse\(/);
  assert.ok(!result.links.some(l=>l.reasons.includes('API_ROUTE_AMBIGUOUS')),JSON.stringify(result.links));
});

test('R37 R26 undeclared version ends at external service',()=>{
  const s=fixture();edit(s,'Web/Source.cs','/api/v1/Guarantees','/api/v3/Guarantees');
  const r=run(s);assert.ok(r.links.some(l=>l.kind==='EXTERNAL_SERVICE'&&l.reasons.includes('API_ROUTE_ZERO_CANDIDATES')));closed(r);
});
test('R37 numeric declaration, major equivalence, ActionName and suffix-free Controller',()=>{
  const s=fixture();edit(s,'Api/GuaranteesV1.cs','[ApiVersion("1.0")]','[ApiVersion(1.0)]');
  edit(s,'Api/GuaranteesV1.cs','GuaranteesController','Guarantees');edit(s,'Api/GuaranteesV1.cs','[ApiController]','[ApiController] [Controller]');
  edit(s,'Api/GuaranteesV1.cs','[HttpGet]','[HttpGet("[action]")] [ActionName("all")]');
  edit(s,'Web/Source.cs','[Get("/api/v1/Guarantees")]','[Get("/api/v1.0/Guarantees/all")]');
  assert.ok(api(run(s)).some(l=>l.confidence>=.92&&l.symbol.startsWith('Guarantees.Browse')));
});
test('R37 ApiVersionNeutral accepts valid unknown versions and preserves ambiguity',()=>{
  const s=fixture();edit(s,'Api/GuaranteesV1.cs','[ApiVersion("1.0")]','[ApiVersionNeutral]');edit(s,'Web/Source.cs','/api/v1/Guarantees','/api/v3/Guarantees');
  assert.ok(api(run(s)).some(l=>l.confidence>=.92));
  s.set('Api/Duplicate.cs',s.get('Api/GuaranteesV1.cs').replace('namespace Api.Controllers.V1','namespace Api.Controllers.Other'));
  closed(run(s));
});
test('R37 MapToApiVersion selects action among declared controller versions',()=>{
  const s=fixture();edit(s,'Api/GuaranteesV1.cs','[ApiVersion("1.0")]','[ApiVersion("1.0")] [ApiVersion("2.0")]');
  edit(s,'Api/GuaranteesV1.cs','[HttpGet]','[MapToApiVersion("1.0")] [HttpGet]');
  assert.ok(api(run(s)).some(l=>l.confidence>=.92));
  edit(s,'Web/Source.cs','[Get("/api/v1/Guarantees")]','[Get("/api/v2/Guarantees")]');closed(run(s));
});
test('R37 Minimal API MapGroup uses the shared version and int constraint matcher',()=>{
  const s=fixture();
  edit(s,'Api/Program.cs','app.MapControllers();',`var group=app.MapGroup("/api/v{version:apiVersion}"); group.MapGet("/minimal/{id:int}",(int id)=>Results.Ok(id)).MapToApiVersion(1.0); app.MapControllers();`);
  edit(s,'Web/Views/Probe/Index.cshtml','/api/v1/ClearingBatches/7','/api/v1/minimal/7');
  const r=run(s,'#direct'); assert.ok(api(r).some(l=>l.reasons.includes('MINIMAL_API_ROUTE_UNIQUE')&&l.confidence>=.92),JSON.stringify(r.links));
  edit(s,'Web/Views/Probe/Index.cshtml','/api/v1/minimal/7','/api/v2/minimal/7');closed(run(s,'#direct'));
});
test('R37 Minimal API constructor versions and neutral endpoints use the group prefix',()=>{
  const s=fixture();
  edit(s,'Api/Program.cs','app.MapControllers();',`var group=app.MapGroup("/api/v{version:apiVersion}"); group.MapGet("/minimal/{id:int}",(int id)=>Results.Ok(id)).MapToApiVersion(new ApiVersion(1,0)); app.MapControllers();`);
  edit(s,'Web/Views/Probe/Index.cshtml','/api/v1/ClearingBatches/7','/api/v1/minimal/7');
  assert.ok(api(run(s,'#direct')).some(l=>l.confidence>=.92));
  edit(s,'Api/Program.cs','.MapToApiVersion(new ApiVersion(1,0))','.IsApiVersionNeutral()');
  edit(s,'Web/Views/Probe/Index.cshtml','/api/v1/minimal/7','/api/v3/minimal/7');
  assert.ok(api(run(s,'#direct')).some(l=>l.confidence>=.92));
});
test('R37 shared matcher rejects GUID/int violations and malformed or absent versions',()=>{
  for(const [route,url,expected] of [
    ['/api/v{version:apiVersion}/items/{id:guid}','/api/v1/items/123',false],
    ['/api/v{version:apiVersion}/items/{id:guid}','/api/v1/items/12345678-1234-1234-1234-123456789abc',true],
    ['/api/v{version:apiVersion}/items/{id:int}','/api/v1/items/2147483648',false],
    ['/api/v{version:apiVersion}/items','/api/v01/items',false],
    ['/api/v{version:apiVersion}/items','/api/v{dynamic}/items',false]
  ]) assert.equal(actionMatches({route,apiVersion:apiVersionModel([{name:'ApiVersion',value:'1.0'}])},url),expected);
});
