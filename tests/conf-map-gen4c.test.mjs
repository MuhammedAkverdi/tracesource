import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {inferAdoAdapterFacts} from '../packages/multi-repo-workspace/src/confidence-ado-adapter.js';
import {inferAdoReaderTypes} from '../packages/multi-repo-workspace/src/confidence-ado-reader.js';
import {KNOWN_PLATFORM_MEMBERS} from '../packages/multi-repo-workspace/src/known-api-model.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const library='<script src="/lib/jquery-3.7.1.min.js"></script>';
const input={id:'synthetic',page:'/harbor',selector:'#go',interaction:'click'};
function frontend(script="$.post($(this).data('targetUrl'));") {
  return new Map([
    ['Portal/Portal.csproj',project],
    ['Portal/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("harbor")] public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
    ['Portal/Views/Harbor/Index.cshtml','<button id="go" type="button" data-target-url="/harbor/send"></button>'+library+'<script src="/js/client.js"></script>'],
    ['Portal/wwwroot/js/client.js',"$('#go').on('click',function(){"+script+'});']
  ]);
}
const map=s=>createConfidenceMapper(s,{semantic:false,efModel:null})(input);
const high=s=>{const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));return r;};
const low=s=>{const r=map(s);assert.ok(r.coreConfidence<.9,JSON.stringify(r));return r;};

test('gen4c immutable camelCase data key resolves kebab-case markup',()=>high(frontend()));
for (const mutation of [
  "$('#go').data('targetUrl','/other');",
  "$('#go').data('target-url','/other');",
  "if(flag){$('#go').attr('data-target-url','/other');}",
  "document.getElementById('go').dataset.targetUrl='/other';",
  "document.querySelector('#go').setAttribute('data-target-url','/other');",
  "document.querySelector('#go').dataset['targetUrl']='/other';",
  "$('#go').attr({'data-target-url':'/other'});",
  "$('#go').data({targetUrl:'/other'});",
  "$('#go').attr(key,'/other');",
  "function later(){document.getElementById('go').dataset.targetUrl='/other';}",
  "$('#go').removeData('targetUrl');"
]) test('gen4c data lifetime write stops initial destination: '+mutation,()=>{
  const s=frontend();s.set('Portal/wwwroot/js/client.js',mutation+s.get('Portal/wwwroot/js/client.js'));
  const r=low(s);assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9));
});
test('gen4c writes in another rendered script invalidate data reads',()=>{
  const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml',s.get('Portal/Views/Harbor/Index.cshtml')+"<script>if(flag){$('#go').data('targetUrl','/other');}</script>");low(s);
});
test('gen4c a library-shaped filename does not exempt attribute mutation checks',()=>{
  const s=frontend();s.set('Portal/wwwroot/lib/jquery-3.7.1.min.js',"$('#go').attr('data-target-url','/other');");low(s);
});
test('gen4c dataset and getAttribute reads share the lifetime gate',()=>{
  for(const read of ["this.dataset.targetUrl","this.getAttribute('data-target-url')","$(this).attr('data-target-url')"]){
    const s=frontend('$.post('+read+');');high(s);
    s.set('Portal/wwwroot/js/client.js',"document.getElementById('go').dataset.targetUrl='/other';"+s.get('Portal/wwwroot/js/client.js'));low(s);
  }
});
test('gen4c missing library or unrelated library file cannot activate jQuery',()=>{
  const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml',s.get('Portal/Views/Harbor/Index.cshtml').replace(library,''));
  s.set('Portal/wwwroot/lib/jquery-3.7.1.min.js','/* not rendered */');
  const r=low(s);assert.ok(r.links.some(l=>l.kind==='HANDLER'&&l.confidence<.9&&l.reasons.includes('JQUERY_LIBRARY_UNVERIFIED')));
});
test('gen4c jQuery in selected layout activates the page; unselected layout does not',()=>{
  const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml','@{Layout="_Layout";}'+s.get('Portal/Views/Harbor/Index.cshtml').replace(library,''));
  s.set('Portal/Views/Shared/_Layout.cshtml',library+'\n@RenderBody()');high(s);
  s.set('Portal/Views/Harbor/Index.cshtml',s.get('Portal/Views/Harbor/Index.cshtml').replace('Layout="_Layout"','Layout=null'));low(s);
});
for(const tag of ['<script src="/lib/jquery.plugin.js"></script>','<script src="/lib/jquery.slim.min.js"></script>','<script async src="/lib/jquery.js"></script>','<script type="text/plain" src="/lib/jquery.js"></script>','@if(flag){'+library+'}'])
  test('gen4c conditional or non-library script is insufficient: '+tag,()=>{const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml',s.get('Portal/Views/Harbor/Index.cshtml').replace(library,tag));low(s);});
test('gen4c inline jQuery transport also requires a rendered library',()=>{
  const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml',`<button id="go" type="button" onclick="$.post('/harbor/send')"></button>`);low(s);
});
test('gen4c a library loaded after handler registration is insufficient',()=>{
  const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml',s.get('Portal/Views/Harbor/Index.cshtml').replace(library,'')+library);low(s);
});
test('gen4c layout footer cannot activate a handler already executed in the view',()=>{
  const s=frontend();s.set('Portal/Views/Harbor/Index.cshtml','@{Layout="_Layout";}'+s.get('Portal/Views/Harbor/Index.cshtml').replace(library,''));
  s.set('Portal/Views/Shared/_Layout.cshtml','@RenderBody()\n'+library);low(s);
});
test('gen4c noConflict prevents assuming a stable global jQuery API',()=>{
  const s=frontend();s.set('Portal/wwwroot/js/client.js','jQuery.noConflict(true);'+s.get('Portal/wwwroot/js/client.js'));low(s);
});

function api({attribute=false,registered=true,attrs='',name='GetEntries',result='Ok()',extra=''}={}) {
  const s=frontend("$.ajax({url:'/api/Ledger',method:'GET'});");
  s.set('Portal/Api.cs',`using System.Web.Http;public class LedgerController:ApiController {${attribute?'[Route("api/Ledger")]':''}${attrs}public object ${name}()=>${result};}${extra}`);
  if(registered)s.set('Portal/Global.asax.cs','using System.Web.Http;public class App:System.Web.HttpApplication {protected void Application_Start(){GlobalConfiguration.Configure(ApiConfig.Register);}}');
  s.set('Portal/ApiConfig.cs','using System.Web.Http;public static class ApiConfig {public static void Register(HttpConfiguration config){'+(attribute?'config.MapHttpAttributeRoutes();':'config.Routes.MapHttpRoute(name:"DefaultApi",routeTemplate:"api/{controller}/{id}",defaults:new {id=RouteParameter.Optional});')+'}}');
  return s;
}
test('gen4c Route without RoutePrefix requires Web API registration',()=>{high(api({attribute:true}));low(api({attribute:true,registered:false}));});
test('gen4c conventional controller name collision cannot be disambiguated by HTTP verb',()=>{
  const s=api();s.set('Portal/Other.cs','using System.Web.Http;namespace Other {public class LedgerController:ApiController {public object PostEntries()=>Ok();}}');low(s);
});
test('gen4c AcceptVerbs overrides a conflicting method-name prefix',()=>{
  const s=api({attrs:'[AcceptVerbs("POST")]'});low(s);
  s.set('Portal/wwwroot/js/client.js',s.get('Portal/wwwroot/js/client.js').replace("method:'GET'","method:'POST'"));high(s);
});
test('gen4c multiple literal AcceptVerbs are supported on attribute routes',()=>{
  const s=api({attribute:true,attrs:'[AcceptVerbs("GET", "POST")]',name:'Entries'});high(s);
  s.set('Portal/wwwroot/js/client.js',s.get('Portal/wwwroot/js/client.js').replace("method:'GET'","method:'POST'"));high(s);
});
for(const attrs of ['[AcceptVerbs(Verb)]','[AcceptVerbs("POST")]'])test('gen4c AcceptVerbs never falls back to Get prefix: '+attrs,()=>low(api({attribute:true,attrs})));
test('gen4c a source AcceptVerbsAttribute cannot certify Web API routes',()=>low(api({attrs:'[AcceptVerbs("GET")]',extra:'public class AcceptVerbsAttribute:System.Attribute {public AcceptVerbsAttribute(string v){}}'})));
for(const result of ['Ok()','NotFound()','BadRequest()','Created("/new",new object())','Json(new object())','Conflict()','Unauthorized()'])
  test('gen4c Web API standard result: '+result,()=>high(api({result})));

function adapter(body='adapter.Fill(table);',sql='SELECT Id FROM Ledger',extra='') {
  return new Map([['Portal/Portal.csproj',project],['Portal/Store.cs',`using System.Data;using System.Data.SqlClient;class Store {public void Load(){var table=new DataTable();var adapter=new SqlDataAdapter("${sql}",connection);${body}}}${extra}`]]);
}
test('gen4c adapter Fill retains a SQL execution fact, never a harmless call',()=>{
  const s=adapter(),c=buildConfidenceCatalog(s,{semantic:false});inferAdoAdapterFacts(c,s);
  const call=c.types.find(t=>t.name==='Store').methods[0].calls.find(c=>c.name==='Fill');assert.ok(call.adoAdapter);
  assert.ok(!KNOWN_PLATFORM_MEMBERS['System.Data.SqlClient.SqlDataAdapter']?.includes('Fill'));
});
for(const [name,s]of [
  ['reassigned',adapter('adapter=Other();adapter.Fill(table);')],
  ['escaped',adapter('Use(adapter);adapter.Fill(table);')],
  ['shadow adapter',adapter('adapter.Fill(table);','SELECT Id FROM Ledger','class SqlDataAdapter {}')],
  ['shadow table',adapter('adapter.Fill(table);','SELECT Id FROM Ledger','class DataTable {}')]
])test('gen4c adapter negative: '+name,()=>{
  const c=buildConfidenceCatalog(s,{semantic:false});inferAdoAdapterFacts(c,s);assert.ok(c.types.flatMap(t=>t.methods.flatMap(m=>m.calls)).every(c=>!c.adoAdapter));
});

function dataAction(body,extra='') {
  const s=frontend("$.post('/harbor/send');");
  s.set('Portal/Controller.cs',`using Microsoft.AspNetCore.Mvc;using System.Data;using System.Data.SqlClient;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send(){${body}return Ok();}}${extra}`);
  return s;
}
test('gen4c reader NextResult and DataTable.Load preserve bounded SQL continuation',()=>{
  const r=map(dataAction('var cmd=new SqlCommand("SELECT Id FROM Ledger");var reader=cmd.ExecuteReader();reader.Read();reader.NextResult();var table=new DataTable();table.Load(reader);reader.Close();'));
  assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='Ledger'&&l.confidence===.65),JSON.stringify(r));
  assert.ok(!r.links.some(l=>l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')),JSON.stringify(r));
});
for(const [name,extra,change]of [
  ['shadow DataTable','class DataTable {}',''],
  ['reassigned table','','table=Other();'],
  ['escaped table','','Use(table);']
])test('gen4c materializer does not exempt an ambiguous reader escape: '+name,()=>{
  const s=dataAction('var cmd=new SqlCommand("SELECT Id FROM Ledger");var reader=cmd.ExecuteReader();var table=new DataTable();'+change+'table.Load(reader);reader.Read();',extra);
  const c=buildConfidenceCatalog(s,{semantic:false});inferAdoReaderTypes(c,s);
  assert.ok(c.types.find(t=>t.name==='HarborController').methods.find(m=>m.name==='Send').calls.filter(c=>c.receiver==='reader').every(c=>!c.receiverType));
});
for(const table of ['DataTable','DataSet'])test('gen4c adapter Fill('+table+') emits a bounded table effect',()=>{
  const r=map(dataAction(`var table=new ${table}();var adapter=new SqlDataAdapter("SELECT Id FROM Ledger",connection);adapter.Fill(table);table.Clear();`));
  assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='Ledger'&&l.confidence===.65&&l.reasons.includes('ADO_ADAPTER_FILL')),JSON.stringify(r));
  assert.ok(!r.links.some(l=>l.symbol==='Fill'&&l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')),JSON.stringify(r));
  assert.ok(r.chainConfidence<.9);
});
test('gen4c adapter dynamic SQL and multiple tables remain unresolved',()=>{
  for(const sql of ['sql','"SELECT Id FROM Ledger JOIN Other ON Ledger.Id=Other.Id"']){
    const r=map(dataAction(`var table=new DataTable();var adapter=new SqlDataAdapter(${sql},connection);adapter.Fill(table);`));
    assert.ok(r.chainConfidence<.9);assert.ok(!r.links.some(l=>l.kind==='TABLE'&&l.confidence>=.9));
  }
});
test('gen4c source result method is followed instead of treating its name as platform',()=>{
  const s=api({result:'Conflict()'});s.set('Portal/Api.cs',s.get('Portal/Api.cs').replace('public object GetEntries()', 'public object Conflict()=>Unknown();public object GetEntries()'));
  low(s);
});
test('gen4c Conflict does not become a platform method on an MVC5 controller',()=>{
  const s=frontend("$.post('/harbor/send');");s.set('Portal/Controller.cs',s.get('Portal/Controller.cs').replace('Microsoft.AspNetCore.Mvc','System.Web.Mvc').replace('Send()=>Ok()','Send()=>Conflict()'));low(s);
});
