import test from 'node:test';
import assert from 'node:assert/strict';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {createBackendMapper} from '../packages/multi-repo-workspace/src/confidence-backend.js';
import {knownDapperCall} from '../packages/multi-repo-workspace/src/known-api-model.js';
import {httpOriginStatus} from '../packages/multi-repo-workspace/src/confidence-conventions.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const map=(s,input)=>createConfidenceMapper(s,{semantic:true,efModel:null})(input);
const input={id:'cov6',page:'/catalog-entry',selector:'#go',interaction:'click'};
const low=r=>assert.ok(r.chainConfidence<.9,JSON.stringify(r.links.filter(l=>l.confidence>=.9).map(l=>[l.kind,l.symbol])));
const link=(kind,file,line,symbol,confidence,reasons,extra={})=>({kind,file,line,symbol,confidence,reasons,...extra});
const missing=(kind,reason)=>({kind,symbol:null,confidence:0,reasons:[reason]});

function dapper(member='QueryFirstOrDefaultAsync',connection='System.Data.Common.DbConnection',sql='"SELECT * FROM Ledger"'){
 const generic=member.startsWith('Query')||member.startsWith('ExecuteScalar')?'<object>':'';
 const expression=`conn.${member}${generic}(${sql})`;
 return new Map([
  ['App/App.csproj',project],
  ['App/Store.cs',`using System.Threading.Tasks;using Dapper;public class LedgerRepository {
   private readonly ${connection} conn;public LedgerRepository(${connection} c){conn=c;}
   public ${member.endsWith('Async')?'async Task<object>':'object'} Read(string sql)=>${member.endsWith('Async')?'await ':''}${expression};}`]
 ]);
}
function data(s){
 const catalog=buildConfidenceCatalog(s,{semantic:true}),type=catalog.types.find(t=>t.name==='LedgerRepository'),links=[];
 createBackendMapper(catalog,s,{link,missing})({type,method:type.methods.find(m=>m.name==='Read'),verb:'GET'},links);
 return links.filter(l=>l.kind==='TABLE');
}
for(const member of ['QueryFirstOrDefault','QueryFirst','QuerySingleOrDefault','ExecuteScalar'].flatMap(n=>[n,n+'Async'])){
 test('P6 Dapper bounded member '+member,()=>assert.deepEqual(data(dapper(member)).map(l=>[l.symbol,l.confidence]),[['Ledger',.92]]));
}
for(const sql of ['sql','"SELECT * FROM "+sql','"SELECT * FROM Ledger JOIN Other ON Ledger.Id=Other.Id"']){
 test('P6 Dapper rejects dynamic or multiple-table SQL '+sql,()=>assert.ok(data(dapper(undefined,undefined,sql)).every(l=>l.confidence<.9)));
}
for(const [type,assembly,kind]of [
 ['System.Data.IDbConnection','System.Data.Common','Interface'],
 ['System.Data.Common.DbConnection','System.Data.Common','Class'],
 ['Microsoft.Data.SqlClient.SqlConnection','Microsoft.Data.SqlClient','Class'],
 ['System.Data.SqlClient.SqlConnection','System.Data.SqlClient','Class']
])test('P6 connection identity '+type,()=>{
 const call={name:'QueryFirstAsync',receiverType:type,argumentCount:1,argumentNames:[null],genericArguments:['Row'],semantic:{observedReceiver:{type,assembly,kind}}};
 const facts={effectiveDapperImport:true},snapshot={declaredTypes:[],aliases:[],declaredMethods:[]};
 assert.equal(knownDapperCall(call,facts,snapshot,{projectAllowed:true}),true);
 assert.equal(knownDapperCall({...call,semantic:{observedReceiver:{type,assembly:'Lookalike',kind}}},facts,snapshot,{projectAllowed:true}),false);
 if(type.endsWith('.SqlConnection'))assert.equal(knownDapperCall({...call,semantic:{observedReceiver:{type,assembly:assembly==='Microsoft.Data.SqlClient'?'System.Data.SqlClient':'Microsoft.Data.SqlClient',kind}}},facts,snapshot,{projectAllowed:true}),false);
 assert.equal(knownDapperCall(call,facts,{...snapshot,declaredTypes:['SqlConnection']},{projectAllowed:true}),false);
});

function minimal(body='return await repo.Read(id);',registration='builder.Services.AddScoped<IReader,Reader>();'){
 return new Map([
  ['App/App.csproj',project],
  ['App/Program.cs',`var builder=WebApplication.CreateBuilder(args);${registration}var app=builder.Build();app.MapGet("/items/{id:int}",async (int id,IReader repo)=>{${body}});`],
  ['App/Reader.cs','using System.Threading.Tasks;public interface IReader {Task<int> Read(int id);}public class Reader:IReader {public Task<int> Read(int id)=>Task.FromResult(id);}']
 ]);
}
const minimalInput={id:'minimal',page:'/items/4',selector:'GET /items/{id:int}',interaction:'click'};
test('P6 minimal direct single DI delegation proves the API action',()=>{
 const r=map(minimal(),minimalInput),action=r.links.find(l=>l.kind==='API_ACTION');
 assert.equal(action.confidence,.92);assert.ok(action.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
});
test('P6 minimal route and source DI call survive an unrelated missing reference',()=>{
 const s=minimal();s.set('App/Missing.cs','public class Unrelated:MissingPackage.Contract {}');
 const r=map(s,minimalInput);assert.equal(r.links.find(l=>l.kind==='API_ACTION').confidence,.92);
});
test('P6 minimal direct concrete DI service delegation proves the API action',()=>{
 const s=minimal(undefined,'builder.Services.AddScoped<Reader>();');s.set('App/Program.cs',s.get('App/Program.cs').replace('IReader repo','Reader repo'));
 const r=map(s,minimalInput);assert.equal(r.links.find(l=>l.kind==='API_ACTION').confidence,.92);
});
for(const [label,body,registration]of [
 ['two calls','await repo.Read(id);return await repo.Read(id);'],
 ['branch','if(id>0)return await repo.Read(id);return 0;'],
 ['local calculation','var next=id+1;return await repo.Read(next);'],
 ['computed argument','return await repo.Read(id+1);'],
 ['conditional DI','return await repo.Read(id);','if(DateTime.Now.Ticks>0)builder.Services.AddScoped<IReader,Reader>();'],
 ['empty loop DI','return await repo.Read(id);','foreach(var ignored in System.Array.Empty<int>())builder.Services.AddScoped<IReader,Reader>();'],
 ['duplicate DI','return await repo.Read(id);','builder.Services.AddScoped<IReader,Reader>();builder.Services.AddScoped<IReader,Reader>();']
])test('P6 minimal cap remains for '+label,()=>{
 const r=map(minimal(body,registration),minimalInput);low(r);assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.confidence<=.65));
});

for(const [label,change,entry]of [
 ['body-bound service',text=>text.replace('IReader repo','[Microsoft.AspNetCore.Mvc.FromBody] IReader repo'),minimalInput],
 ['route-bound service',text=>text.replace('/items/{id:int}','/items/{repo}'),{...minimalInput,page:'/items/value',selector:'GET /items/{repo}'}]
])test('P6 minimal cap remains for '+label,()=>{
 const s=minimal();s.set('App/Program.cs',change(s.get('App/Program.cs')));
 const r=map(s,entry);low(r);assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.confidence<=.65));
});

function typed({host='launch',address='http://localhost:6401',registration,extra=''}={}){
 return new Map([
  ['Web/Web.csproj',project],['Api/Api.csproj',project],
  ['Web/Program.cs',`var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();${registration??`builder.Services.AddHttpClient<IRemote,Remote>(c=>c.BaseAddress=new Uri("${address}"));`}var app=builder.Build();app.MapControllers();`],
  ['Web/Source.cs',`using Microsoft.AspNetCore.Mvc;using System.Net.Http;using System.Threading.Tasks;
   public interface IRemote{Task<HttpResponseMessage> Read();}public class Remote:IRemote{private readonly HttpClient client;public Remote(HttpClient c){client=c;}public Task<HttpResponseMessage> Read()=>client.GetAsync("/api/items");}
   public class CatalogController:Controller{private readonly IRemote remote;public CatalogController(IRemote r){remote=r;}[HttpGet("catalog-entry")]public object Index()=>View();[HttpGet("catalog-send")]public async Task<object> Send(){await remote.Read();return Ok();}}${extra}`],
  ['Web/Views/Catalog/Index.cshtml','<a id="go" href="/catalog-send">read</a>'],
  ['Api/Program.cs',`var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();${host==='urls'?'builder.WebHost.UseUrls("http://localhost:6401");':''}var app=builder.Build();app.MapControllers();`],
  ['Api/Source.cs','using Microsoft.AspNetCore.Mvc;[ApiController][Route("api/items")]public class ItemsController:ControllerBase{[HttpGet]public object Read()=>Ok();}'],
  ...(host==='launch'?[['Api/Properties/launchSettings.json',JSON.stringify({profiles:{Api:{commandName:'Project',applicationUrl:'http://localhost:6401'}}})]]:[]),
  ...(host==='kestrel'?[['Api/appsettings.json',JSON.stringify({Kestrel:{Endpoints:{Api:{Url:'http://localhost:6401'}}}})]]:[])
 ]);
}
for(const host of ['launch','kestrel','urls'])test('P7 typed client resolves implementation BaseAddress with '+host+' host proof',()=>{
 const s=typed({host}),c=buildConfidenceCatalog(s,{semantic:true});
 assert.equal(c.registrations.find(r=>r.registrationKind==='AddHttpClient').implementation,'Remote');
 const r=map(s,input);assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.symbol==='Remote.Read()'&&l.confidence>=.9),JSON.stringify(r.links.map(l=>[l.kind,l.confidence,l.reasons])));
 assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.file==='Api/Source.cs'&&l.confidence>=.9));
});
for(const [label,options]of [
 ['no listener',{host:null}],['different port',{address:'http://localhost:6402'}],
 ['different scheme',{address:'https://localhost:6401'}],['loopback alias',{address:'http://127.0.0.1:6401'}],
 ['conditional client',{registration:'if(DateTime.Now.Ticks>0)builder.Services.AddHttpClient<IRemote,Remote>(c=>c.BaseAddress=new Uri("http://localhost:6401"));'}],
 ['duplicate client',{registration:'builder.Services.AddHttpClient<IRemote,Remote>(c=>c.BaseAddress=new Uri("http://localhost:6401"));builder.Services.AddHttpClient<IRemote,Remote>(c=>c.BaseAddress=new Uri("http://localhost:6401"));'}]
])test('P7 typed client fails closed for '+label,()=>low(map(typed(options),input)));
test('P7 duplicate route and method cannot identify a unique API',()=>{
 const s=typed();s.set('Api/Other.cs','using Microsoft.AspNetCore.Mvc;[ApiController][Route("api/items")]public class OtherController:ControllerBase{[HttpGet]public object Read()=>Ok();}');low(map(s,input));
});
test('P7 wildcard host is insufficient exact origin proof',()=>{
 const s=typed({host:null});s.set('Api/appsettings.json','{"Urls":"http://0.0.0.0:6401"}');
 assert.equal(httpOriginStatus('http://localhost:6401',{type:{file:'Api/Source.cs'}},s),'MISMATCH');
});

test('P7 page attribute route resolves a kebab path to its real view',()=>{
 const r=map(typed(),input);assert.ok(r.links.some(l=>l.kind==='UI'&&l.confidence>=.9&&l.reasons.includes('PAGE_ROUTE_MATCH')));
});
for(const page of ['/catalog-index','/catalog-entry'])test('P7 no attribute or transformer means no kebab guess '+page,()=>{
 const s=typed();s.set('Web/Source.cs',s.get('Web/Source.cs').replace('[HttpGet("catalog-entry")]','[HttpGet]'));
 s.set('Web/Program.cs',s.get('Web/Program.cs').replace('app.MapControllers();','app.MapControllerRoute("default","{controller}/{action}/{id?}");'));
 const r=map(s,{...input,page});low(r);assert.ok(r.links.some(l=>l.reasons.includes('PAGE_SCOPE_UNRESOLVED')));
});
test('P7 conventional literal page pattern proves the actual controller/action',()=>{
 const s=typed();s.set('Web/Source.cs',s.get('Web/Source.cs').replace('[HttpGet("catalog-entry")]','[HttpGet]'));
 s.set('Web/Program.cs',s.get('Web/Program.cs').replace('app.MapControllers();','app.MapControllerRoute("entry","catalog-entry",new{controller="Catalog",action="Index"});app.MapControllers();'));
 assert.ok(map(s,input).links.some(l=>l.kind==='UI'&&l.confidence>=.9));
});
test('P7 ambiguous page actions remain low',()=>{
 const s=typed({extra:'public class OtherController:Controller{[HttpGet("catalog-entry")]public object Index()=>View();}'});
 s.set('Web/Views/Other/Index.cshtml','<a id="other" href="/catalog-send"></a>');low(map(s,input));
});

function sourceCall(body='return await conn.QueryFirstOrDefaultAsync<object>("SELECT * FROM Ledger");',argument='1'){
 const s=dapper();
 s.set('App/Store.cs',`using System.Threading.Tasks;using Dapper;public class LedgerRepository {
  private readonly System.Data.Common.DbConnection conn;public LedgerRepository(System.Data.Common.DbConnection c){conn=c;}
  public async Task<object> Read(int id){${body}}}
  public class Caller {private readonly LedgerRepository store;public Caller(LedgerRepository s){store=s;}
  public async Task<object> Invoke()=>await store.Read(${argument});}`);
 const c=buildConfidenceCatalog(s,{semantic:true});
 return c.types.find(t=>t.name==='Caller').methods.find(m=>m.name==='Invoke').calls.find(c=>c.name==='Read').semantic;
}
test('P6 await preserves a source signature with only a modeled missing Dapper member',()=>{
 assert.equal(sourceCall().sourceSignatureBound,true);
});
for(const [label,body,argument]of [
 ['argument mismatch',undefined,'"wrong"'],
 ['another compiler error','int number="wrong";return await conn.QueryFirstOrDefaultAsync<object>("SELECT * FROM Ledger");'],
 ['unrelated missing member','return await Missing.Read();']
])test('P6 await does not exempt '+label,()=>assert.equal(sourceCall(body,argument).sourceSignatureBound,false));

function awaiterSignature(base=': MissingContract',extra=''){
 const s=new Map([['App/App.csproj',project],['App/Source.cs',`using System.Threading.Tasks;
  public class Pending ${base}{}public class Store{public Pending Read()=>new Pending();}
  public class Caller{private readonly Store store;public Caller(Store s){store=s;}
   public async Task<object> Invoke(){${extra}return await store.Read();}}`]]);
 return buildConfidenceCatalog(s,{semantic:true}).types.find(t=>t.name==='Caller').methods.find(m=>m.name==='Invoke').calls.find(c=>c.name==='Read').semantic;
}
test('P6 directly awaited GetAwaiter diagnostic from an incomplete reference preserves source signature',()=>{
 const semantic=awaiterSignature();assert.ok(semantic.errorCodes.includes('CS1061'));assert.equal(semantic.sourceSignatureBound,true);
});
test('P6 GetAwaiter on a fully known non-awaitable type is a real error',()=>assert.equal(awaiterSignature('').sourceSignatureBound,false));

test('P6 missing SqlClient reference retains the explicit local connection source contract',()=>{
 const s=dapper();s.set('App/Store.cs','using System.Threading.Tasks;using Dapper;using Microsoft.Data.SqlClient;public class LedgerRepository{public async Task<object> Read(){using var conn=new SqlConnection("synthetic");return await conn.QueryFirstOrDefaultAsync<object>("SELECT * FROM Ledger");}}');
 assert.deepEqual(data(s).map(l=>[l.symbol,l.confidence]),[['Ledger',.92]]);
 for(const change of [
  text=>text+' public class SqlConnection{public SqlConnection(string value){}}',
  text=>text.replace('return await','conn=GetConnection();return await')
 ]){const n=new Map(s);n.set('App/Store.cs',change(s.get('App/Store.cs')));assert.ok(data(n).every(l=>l.confidence<.9));}
});

function slugPage({registered=true,body='return Regex.Replace(value.ToString(),"([a-z])([A-Z])","$1-$2").ToLowerInvariant();',conditional=false}={}){
 const s=typed();
 const convention='options.Conventions.Add(new RouteTokenTransformerConvention(new SlugTransformer()));';
 s.set('Web/Program.cs','using Microsoft.AspNetCore.Mvc.ApplicationModels;'+s.get('Web/Program.cs').replace('AddControllersWithViews()',registered?`AddControllersWithViews(options=>{${conditional?'if(DateTime.Now.Ticks>0)':''}${convention}})`:'AddControllersWithViews()'));
 s.set('Web/Source.cs',s.get('Web/Source.cs').replaceAll('CatalogController','CatalogEntryController').replace('[HttpGet("catalog-entry")]public object Index()','[HttpGet("[controller]/[action]")]public object ReadAll()'));
 s.set('Web/Views/CatalogEntry/ReadAll.cshtml',s.get('Web/Views/Catalog/Index.cshtml'));s.delete('Web/Views/Catalog/Index.cshtml');
 s.set('Web/Slug.cs',`using Microsoft.AspNetCore.Routing;using System.Text.RegularExpressions;public class SlugTransformer:IOutboundParameterTransformer{public string TransformOutbound(object value){${body}}}`);
 return s;
}
const slugInput={...input,page:'/catalog-entry/read-all'};
for(const body of [undefined,'if(value==null)return null;return Regex.Replace(value.ToString(),"([a-z])([A-Z])","$1-$2").ToLowerInvariant();'])test('P7 registered source-proven slug transformer resolves real page tokens '+(body?'guarded':'direct'),()=>{
 const r=map(slugPage({body}),slugInput);assert.ok(r.links.some(l=>l.kind==='UI'&&l.confidence>=.9),JSON.stringify(r.links.map(l=>[l.kind,l.confidence,l.reasons])));
});
for(const [label,options]of [
 ['unregistered',{registered:false}],['conditional',{conditional:true}],
 ['different transform',{body:'return value.ToString().ToLowerInvariant();'}],
 ['computed transform',{body:'var transformed=Regex.Replace(value.ToString(),"([a-z])([A-Z])","$1-$2");return transformed.ToLowerInvariant();'}]
])test('P7 slug route fails closed for '+label,()=>low(map(slugPage(options),slugInput)));
test('P7 an unsupported registered transformer also caps the untransformed token path',()=>{
 low(map(slugPage({body:'return "elsewhere";'}),{...input,page:'/CatalogEntry/ReadAll'}));
});

test('P7 a transformer registration inside an empty loop cannot prove page tokens',()=>{
 const s=slugPage();s.set('Web/Program.cs',s.get('Web/Program.cs').replace('builder.Services.AddControllersWithViews','foreach(var ignored in System.Array.Empty<int>())builder.Services.AddControllersWithViews'));
 assert.equal(buildConfidenceCatalog(s,{semantic:true}).routeTransformers[0].proven,false);
 low(map(s,slugInput));
});
