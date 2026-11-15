import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {inferAdoReaderTypes} from '../packages/multi-repo-workspace/src/confidence-ado-reader.js';
import {inferAdoAdapterFacts} from '../packages/multi-repo-workspace/src/confidence-ado-adapter.js';
import {fixture as mvcFixture} from './conf-map-mvc5-fixtures.mjs';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const library='<script src="/lib/jquery.js"></script>',client='<script src="/js/client.js"></script>';
const button='<button id="go" type="button" data-url="/harbor/send"></button>';
const registration="$('#go').on('click',function(){$.post($(this).data('url'));});";
const input={id:'gen4d',page:'/harbor',selector:'#go',interaction:'click'};
function frontend(markup=button+library+client,script=registration) {
  return new Map([
    ['Portal/Portal.csproj',project],
    ['Portal/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
    ['Portal/Views/Harbor/Index.cshtml',markup],['Portal/wwwroot/js/client.js',script]
  ]);
}
const map=s=>createConfidenceMapper(s,{semantic:false,efModel:null})(input);
const high=s=>{const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));return r;};
const low=s=>{const r=map(s);assert.ok(r.coreConfidence<.9,JSON.stringify(r));assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9),JSON.stringify(r));return r;};
function layout(view,body) {const s=frontend('@{Layout="_Layout";}'+view);s.set('Portal/Views/Shared/_Layout.cshtml',body);return s;}

for(const section of ['Scripts','scripts'])test('gen4d section emission order overrides lexical source order: '+section,()=>{
  low(layout(`@section ${section} {${library}}`+button+client,`@RenderBody()\n@RenderSection("${section}",required:false)`));
  high(layout(`@section ${section} {${client}}`+button+library,`@RenderBody()\n@RenderSection("${section}",false)`));
  low(layout(`@section ${section} {${client}}`+button+library,`@RenderSection("${section}",false)\n@RenderBody()`));
  high(layout(`@section ${section} {${library}}`+button+client,`@RenderSection("${section}",false)\n@RenderBody()`));
});
test('gen4d layout library must precede a section at its actual render site',()=>{
  const view=button+`@section Scripts {${client}}`;
  high(layout(view,'@RenderBody()'+library+'@await RenderSectionAsync("Scripts",required:false)'));
  low(layout(view,'@RenderBody()@RenderSection("Scripts",false)'+library));
  low(layout(view,library+'@RenderBody()@RenderSection("Other",false)'));
});
test('gen4d inline script blocks obey execution order too',()=>{
  high(frontend(button+library+'<script>'+registration+'</script>'));
  low(frontend(button+'<script>'+registration+'</script>'+library));
});
for(const wrapper of [s=>s,s=>'$(function(){'+s+'});',s=>'$(document).ready(function(){'+s+'});'])test('gen4d late library cannot rescue immediate or jQuery ready registration: '+wrapper('x'),()=>{
  low(frontend(button+client+library,wrapper(registration)));
});
test('gen4d DOMContentLoaded safely waits for blocking and deferred libraries',()=>{
  const ready='document.addEventListener("DOMContentLoaded",function(){'+registration+'});';
  high(frontend(button+client+library,ready));
  high(frontend(button+client+library.replace(' src=',' defer src='),ready));
  low(frontend(button+client+library.replace(' src=',' async src='),ready));
  low(frontend(button+client+library,'$(function(){});'+ready));
});
test('gen4d defer order differs from markup order; async never certifies',()=>{
  const deferClient=client.replace(' src=',' defer src='),deferLibrary=library.replace(' src=',' defer src=');
  high(frontend(button+deferClient+library));
  high(frontend(button+deferLibrary+deferClient));
  low(frontend(button+deferClient+deferLibrary));
  low(frontend(button+deferLibrary+client));
  low(frontend(button+library+client.replace(' src=',' async src=')));
});
for(const helper of ['@Html.Partial("_Scripts")','@await Html.PartialAsync("_Scripts")','<partial name="_Scripts" />'])test('gen4d partial jQuery inherits its render-site order: '+helper,()=>{
  const s=frontend(button+helper+client);s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');s.set('Portal/Views/Shared/_Scripts.cshtml',library);high(s);
  if(helper.startsWith('<partial')){s.delete('Portal/Views/_ViewImports.cshtml');low(s);s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');}
  s.set('Portal/Views/Harbor/Index.cshtml',button+client+helper);low(s);
  s.set('Portal/Views/Harbor/Index.cshtml',button+'@if(flag){'+helper+'}'+client);low(s);
});
test('gen4d partial inside a layout or section retains nested render order',()=>{
  const s=layout(button+client,'@Html.Partial("_Scripts")@RenderBody()');s.set('Portal/Views/Shared/_Scripts.cshtml',library);high(s);
  s.set('Portal/Views/Shared/_Layout.cshtml','@RenderBody()@Html.Partial("_Scripts")');low(s);
  s.set('Portal/Views/Harbor/Index.cshtml','@{Layout="_Layout";}@section Scripts {@Html.Partial("_Scripts")}'+button+client);
  s.set('Portal/Views/Shared/_Layout.cshtml','@RenderBody()@RenderSection("Scripts",false)');low(s);
  s.set('Portal/Views/Shared/_Layout.cshtml','@RenderSection("Scripts",false)@RenderBody()');high(s);
});
test('gen4d repeated partial or render site cannot prove order',()=>{
  const s=frontend(button+'@Html.Partial("_Scripts")'+client+'@Html.Partial("_Scripts")');s.set('Portal/Views/Shared/_Scripts.cshtml',library);low(s);
  low(layout(button+`@section Scripts {${library}${client}}`,'@RenderBody()@RenderSection("Scripts",false)@RenderSection("Scripts",false)'));
});
test('gen4d conditional hosting environment is not a loaded-library fact',()=>{
  low(frontend(button+'<environment include="Development">'+library+'</environment>'+client));
  low(frontend(button+library+'<environment exclude="Production">'+client+'</environment>'));
});
test('gen4d enabled ScriptTagHelper single local include participates in order',()=>{
  const include='<script asp-src-include="~/lib/jquery*.js"></script>';
  const s=frontend(button+include+client);s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  s.set('Portal/wwwroot/lib/jquery.js','/* synthetic declared library */');high(s);
  s.set('Portal/Views/Harbor/Index.cshtml',button+client+include);low(s);
  s.set('Portal/Views/Harbor/Index.cshtml',button+include+client);s.delete('Portal/Views/_ViewImports.cshtml');low(s);
});
test('gen4d MVC5 bundle expressions lose proof while plain section scripts preserve order',()=>{
  const s=mvcFixture("$(document).on('click','#go',function(){$.post('/Dock/Save');});");
  s.set('Web/Scripts/jquery.js','/* synthetic library */');
  s.set('Web/App_Start/BundleConfig.cs','using System.Web.Optimization;public class BundleConfig{public static void RegisterBundles(BundleCollection bundles){bundles.Add(new ScriptBundle("~/bundles/dock").Include("~/Scripts/jquery.js","~/Scripts/dock.js"));}}');
  const run=()=>createConfidenceMapper(s,{semantic:false})({...input,page:'/Dock'}).links.find(l=>l.kind==='HANDLER')?.confidence||0;
  assert.ok(run()<.9);
  s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody()\n@RenderSection("scripts",false)');
  s.set('Web/Views/Dock/Index.cshtml','@section scripts {\n@Scripts.Render("~/bundles/dock")\n}\n<button id="go" type="button"></button>');
  assert.ok(run()<.9);
  s.set('Web/Views/Dock/Index.cshtml','@section scripts {\n<script src="~/Scripts/jquery.js"></script><script src="~/Scripts/dock.js"></script>\n}\n<button id="go" type="button"></button>');
  assert.ok(run()>=.9);
  s.set('Web/App_Start/BundleConfig.cs',s.get('Web/App_Start/BundleConfig.cs').replace('"~/Scripts/jquery.js","~/Scripts/dock.js"','"~/Scripts/dock.js","~/Scripts/jquery.js"'));
  assert.ok(run()>=.9); // C# bundle order cannot affect these direct includes.
  s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replace('<script src="~/Scripts/jquery.js"></script><script src="~/Scripts/dock.js"></script>','<script src="~/Scripts/dock.js"></script><script src="~/Scripts/jquery.js"></script>'));
  assert.ok(run()<.9);
});

for(const mutation of [
  "document.getElementById('go').attributes['data-url'].value='/other';",
  "document.getElementById('go').attributes.getNamedItem('data-url').value='/other';",
  "document.getElementById('go')['attributes']['data-url']['value']='/other';",
  "document.getElementById('go').attributes[0].nodeValue='/other';",
  "document.getElementById('go').setAttributeNode(attr);",
  "document.getElementById('go').setAttributeNodeNS(attr);",
  "document.getElementById('go').attributes.setNamedItem(attr);",
  "document.getElementById('go').attributes.removeNamedItem('data-url');",
  "var attrs=document.getElementById('go').attributes;attrs[0].value='/other';",
  "var attr=document.getElementById('go').attributes.getNamedItem('data-url');attr.value='/other';"
])test('gen4d NamedNodeMap/Attr mutation stops initial URL: '+mutation,()=>{
  const r=low(frontend(undefined,mutation+registration));assert.ok(r.links.some(l=>l.reasons.includes('DATA_ATTRIBUTE_MUTATED')),JSON.stringify(r));
});
test('gen4d mutation in another reachable script invalidates initial URL',()=>{
  low(frontend(button+library+client+"<script>function later(){document.getElementById('go').attributes['data-url'].value='/other';}</script>"));
  high(frontend(undefined,"var value=document.getElementById('go').attributes.getNamedItem('data-url').value;"+registration));
});

function ado(body,extra='') {return new Map([['Portal/Portal.csproj',project],['Portal/Store.cs',`using System.Data;using System.Data.SqlClient;class Store {public void Load(){${body}}}${extra}`]]);}
function readerCalls(s) {const c=buildConfidenceCatalog(s,{semantic:false});inferAdoReaderTypes(c,s);return c.types.find(t=>t.name==='Store').methods[0].calls;}
for(const body of [
  'var reader=cmd.ExecuteReader();using(reader){reader.Read();reader.Close();}',
  'using var reader=cmd.ExecuteReader();reader.Read();reader.Close();',
  'using(var reader=cmd.ExecuteReader(CommandBehavior.CloseConnection)){reader.Read();reader.Close();}',
  'var reader=cmd.ExecuteReader(System.Data.CommandBehavior.SequentialAccess | CommandBehavior.CloseConnection);reader.Read();'
])test('gen4d bounded reader disposal and CommandBehavior: '+body,()=>{
  const calls=readerCalls(ado('var cmd=new SqlCommand("SELECT Id FROM Ledger");'+body));
  assert.ok(calls.filter(c=>c.receiver==='reader').length);assert.ok(calls.filter(c=>c.receiver==='reader').every(c=>c.receiverType==='System.Data.SqlClient.SqlDataReader'));
});
test('gen4d reader string indexer resolves its System.Object continuation',()=>{
  const calls=readerCalls(ado('var cmd=new SqlCommand("SELECT Id FROM Ledger");var reader=cmd.ExecuteReader();reader.Read();var text=reader["Id"].ToString();'));
  assert.equal(calls.find(c=>c.name==='ToString').receiverType,'System.Object');
});
for(const [body,extra] of [
  ['var reader=cmd.ExecuteReader(behavior);reader.Read();',''],
  ['var reader=cmd.ExecuteReader(CommandBehavior.CloseConnection);reader.Read();','class CommandBehavior {}'],
  ['var reader=cmd.ExecuteReader();Use(reader);using(reader){reader.Read();}',''],
  ['var reader=cmd.ExecuteReader();using(reader){reader=Other();reader.Read();}','']
])test('gen4d reader escapes, writes and behavior shadows remain unresolved: '+body+extra,()=>{
  assert.ok(readerCalls(ado('var cmd=new SqlCommand("SELECT Id FROM Ledger");'+body,extra)).filter(c=>c.receiver==='reader').every(c=>!c.receiverType));
});
function adapterCalls(s) {const c=buildConfidenceCatalog(s,{semantic:false});inferAdoAdapterFacts(c,s);return c.types.flatMap(t=>t.methods.flatMap(m=>m.calls)).filter(c=>c.name==='Fill');}
for(const table of ['DataTable','DataSet'])for(const ctor of ['"SELECT Id FROM Ledger",connection','cmd'])test('gen4d adapter '+ctor+' Fill('+table+') retains bounded SQL effect',()=>{
  const calls=adapterCalls(ado('var cmd=new SqlCommand("SELECT Id FROM Ledger",connection);var table=new '+table+'();var adapter=new SqlDataAdapter('+ctor+');adapter.Fill(table);'));
  assert.equal(calls.length,1);assert.equal(calls[0].adoAdapter?.sql,'SELECT Id FROM Ledger');
});
for(const [change,extra]of [['cmd.CommandText="SELECT Id FROM Other";',''],['Use(cmd);',''],['cmd=Other();',''],['','class SqlCommand {}']])test('gen4d adapter command cannot certify stale SQL: '+change+extra,()=>{
  const calls=adapterCalls(ado('var cmd=new SqlCommand("SELECT Id FROM Ledger");'+change+'var table=new DataTable();var adapter=new SqlDataAdapter(cmd);adapter.Fill(table);',extra));assert.ok(calls.every(c=>!c.adoAdapter));
});
for(const body of [
  'var cmd=new SqlCommand("SELECT Id FROM Ledger");var reader=cmd.ExecuteReader();using(reader){reader.Read();reader.Close();}',
  'var cmd=new SqlCommand("SELECT Id FROM Ledger");using var reader=cmd.ExecuteReader(CommandBehavior.CloseConnection);reader.Read();reader.Close();',
  'var cmd=new SqlCommand("SELECT Id FROM Ledger",connection);var table=new DataTable();var adapter=new SqlDataAdapter(cmd);adapter.Fill(table);',
  'var cmd=new SqlCommand("SELECT Id FROM Ledger",connection);var table=new DataSet();var adapter=new SqlDataAdapter(cmd);adapter.Fill(table);'
])test('gen4d ADO disposal/command overload keeps SQL bounded without unresolved application call: '+body,()=>{
  const s=frontend();s.set('Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;using System.Data;using System.Data.SqlClient;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send(){'+body+'return Ok();}}');
  const r=map(s);assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='Ledger'&&l.confidence===.65),JSON.stringify(r));
  assert.ok(!r.links.some(l=>l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')),JSON.stringify(r));assert.ok(r.chainConfidence<.9);
});
test('gen4d Web API attribute and conventional registration coexist',()=>{
  const s=frontend(undefined,"$('#go').on('click',function(){$.ajax({url:'/api/Ledger',method:'GET'});});");
  s.set('Portal/Global.asax.cs','using System.Web.Http;class App:System.Web.HttpApplication {protected void Application_Start(){GlobalConfiguration.Configure(ApiConfig.Register);}}');
  s.set('Portal/ApiConfig.cs','using System.Web.Http;static class ApiConfig {public static void Register(HttpConfiguration config){config.MapHttpAttributeRoutes();config.Routes.MapHttpRoute(name:"DefaultApi",routeTemplate:"api/{controller}/{id}",defaults:new {id=RouteParameter.Optional});}}');
  for(const result of ['Content(System.Net.HttpStatusCode.OK,new object())','RedirectToRoute("DefaultApi",new {id=1})','StatusCode(System.Net.HttpStatusCode.OK)','ResponseMessage(new System.Net.Http.HttpResponseMessage())']) {
    s.set('Portal/Api.cs','using System.Web.Http;class LedgerController:ApiController {public object GetEntries()=>'+result+';[HttpPost][Route("api/ledger-special")]public object Send()=>Ok();}');high(s);
    s.set('Portal/wwwroot/js/client.js',"$('#go').on('click',function(){$.post('/api/ledger-special');});");high(s);
    s.set('Portal/wwwroot/js/client.js',"$('#go').on('click',function(){$.ajax({url:'/api/Ledger',method:'GET'});});");
  }
  s.set('Portal/Api.cs',s.get('Portal/Api.cs').replace('public object GetEntries()', 'public object Content(object a,object b)=>Unknown();public object GetEntries()').replace('ResponseMessage(new System.Net.Http.HttpResponseMessage())','Content(null,null)'));low(s);
});
