import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {inferAdoReaderTypes} from '../packages/multi-repo-workspace/src/confidence-ado-reader.js';
import {inferAdoAdapterFacts} from '../packages/multi-repo-workspace/src/confidence-ado-adapter.js';
import {conventionalActions} from '../packages/multi-repo-workspace/src/confidence-conventions.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const button='<button id="go" type="button" data-url="/harbor/send"></button>';
const library='<script src="/lib/jquery.js"></script>',client='<script src="/js/client.js"></script>';
const registration="$('#go').on('click',function(){$.post($(this).data('url'));});";
const input={id:'gen4e',page:'/harbor',selector:'#go',interaction:'click'};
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
const low=s=>{const r=map(s);assert.ok(r.coreConfidence<.9,JSON.stringify(r));assert.ok(!r.links.some(l=>['WEB_ACTION','API_ACTION','ENDPOINT'].includes(l.kind)&&l.confidence>=.9),JSON.stringify(r));return r;};

function api(methods,url='/api/Ledger') {
  const s=frontend(undefined,`$('#go').on('click',function(){$.ajax({url:'${url}',method:'GET'});});`);
  s.set('Portal/Global.asax.cs','using System.Web.Http;class App:System.Web.HttpApplication {protected void Application_Start(){GlobalConfiguration.Configure(ApiConfig.Register);}}');
  s.set('Portal/ApiConfig.cs','using System.Web.Http;static class ApiConfig {public static void Register(HttpConfiguration config){config.MapHttpAttributeRoutes();config.Routes.MapHttpRoute(name:"DefaultApi",routeTemplate:"api/{controller}/{id}",defaults:new {id=RouteParameter.Optional});}}');
  s.set('Portal/Api.cs',`using System.Web.Http;class LedgerController:ApiController {${methods}}`);return s;
}
for(const param of ['int id','[FromUri] int id','[System.Web.Http.FromUri] string id'])test('gen4e required URI parameter disqualifies missing key: '+param,()=>{
  low(api(`public object Get(${param})=>Ok();`));
  high(api(`public object Get(${param})=>Ok();`,'/api/Ledger/5'));
  high(api(`public object Get(${param})=>Ok();`,'/api/Ledger?ID=5'));
  low(api(`public object Get(${param})=>Ok();`,'/api/Ledger?other=5'));
});
test('gen4e Web API overloads use matched required parameter count',()=>{
  const methods='public object Get()=>Ok();public object Get(int id)=>Ok();';
  assert.equal(high(api(methods)).links.find(l=>l.kind==='API_ACTION').symbol,'LedgerController.Get()');
  assert.equal(high(api(methods,'/api/Ledger/5')).links.find(l=>l.kind==='API_ACTION').symbol,'LedgerController.Get(int id)');
  assert.equal(high(api(methods,'/api/Ledger?id=5')).links.find(l=>l.kind==='API_ACTION').symbol,'LedgerController.Get(int id)');
  low(api('public object Get(int id)=>Ok();public object Get(string id)=>Ok();','/api/Ledger/5'));
});
test('gen4e a source simple-type or binding attribute shadow cannot select around an overload',()=>{
  const s=api('public object Get()=>Ok();public object Get(Guid id)=>Ok();');s.set('Portal/Shadow.cs','public class Guid {}');low(s);
  s.set('Portal/Api.cs','using System.Web.Http;class LedgerController:ApiController {public object Get()=>Ok();public object Get([FromBody] int id)=>Ok();}');
  s.set('Portal/Shadow.cs','public class FromBodyAttribute:System.Attribute {}');low(s);
});
for(const param of ['int id=0','string id="x"','[FromBody] object model'])test('gen4e optional/default/body parameter does not require URI key: '+param,()=>high(api(`public object Get(${param})=>Ok();`)));
test('gen4e declared plain DTO is not a required simple URI parameter',()=>{
  const s=api('[HttpGet][Route("api/Ledger")]public object Get(Dto dto)=>Ok();');s.set('Portal/Dto.cs','public class Dto {public int Id {get;set;}}');high(s);
  s.set('Portal/Dto.cs','[System.ComponentModel.TypeConverter(typeof(CustomConverter))]public class Dto {public int Id {get;set;}}');low(s);
  s.set('Portal/Dto.cs','public class Dto:Unknown {}');low(s);
});
test('gen4e required query and route parameter union; unknown signatures cannot be skipped',()=>{
  high(api('public object Get(int id,string code)=>Ok();','/api/Ledger/5?code=x'));
  low(api('public object Get(int id,string code)=>Ok();','/api/Ledger/5'));
  low(api('public object Get()=>Ok();public object Get([FromUri] Custom value)=>Ok();'));
  low(api('[HttpGet][Route("api/Ledger")]public object Get(int id)=>Ok();'));
  high(api('[HttpGet][Route("api/Ledger")]public object Get(int id)=>Ok();','/api/Ledger?id=5'));
  const s=api('public object Get(int id)=>Ok();');
  const r=createConfidenceMapper(s,{semantic:false,efModel:null})({...input,page:'/api/Ledger',selector:'GET /api/Ledger'});
  assert.ok(!r.links.some(l=>['API_ACTION','ENDPOINT'].includes(l.kind)&&l.confidence>=.9));
  s.set('Portal/wwwroot/js/client.js',"$('#go').on('click',function(){$.get('/api/Ledger?other='+window.value);});");low(s);
});
test('gen4e AcceptVerbs requires a literal or a proven const string',()=>{
  const s=api('[AcceptVerbs(HttpVerbs.Post)]public object Send()=>Ok();');
  s.set('Portal/wwwroot/js/client.js',"$('#go').on('click',function(){$.post('/api/Ledger');});");
  s.set('Portal/Verbs.cs','public static class HttpVerbs {public const string Post="POST";}');high(s);
  s.set('Portal/Verbs.cs','public static class HttpVerbs {public static readonly string Post="POST";}');low(s);
  s.set('Portal/Verbs.cs','public enum HttpVerbs {Post=2}');low(s);
  s.delete('Portal/Verbs.cs');s.set('Portal/Api.cs','using System.Web.Http;class LedgerController:ApiController {const string Verb="POST";[AcceptVerbs(Verb)]public object Send()=>Ok();}');high(s);
});
test('gen4e MVC5 HttpVerbs flags constrain conventional actions',()=>{
  const s=new Map([['Web/Web.csproj',project],['Web/Routes.cs','using System.Web.Mvc;using System.Web.Routing;class Routes {public static void Register(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}/{id}",new {controller="Dock",action="Index",id=UrlParameter.Optional});}}'],['Web/DockController.cs','using System.Web.Mvc;public class DockController:Controller {[AcceptVerbs(HttpVerbs.Post | HttpVerbs.Put)]public object Save()=>null;}']]);
  const get=()=>new Set(conventionalActions(buildConfidenceCatalog(s,{semantic:false}),s).filter(a=>a.method.name==='Save').map(a=>a.verb));
  assert.deepEqual(get(),new Set(['POST','PUT']));
  s.set('Web/Shadow.cs','public enum HttpVerbs {Post=2,Put=4}');assert.deepEqual(get(),new Set());
});

for(const markup of [
  `@if(ViewBag.Flag){<span>x</span>}else{${library}}`,
  `@if(Model.Flag){<span>x</span>}else if(ViewBag.Other){${library}}else{<span>y</span>}`,
  `@if(ViewBag.Flag){${library}}else{<span>x</span>}`,
  `@switch(Model.Mode){case 1:${library} break;default:<span>x</span> break;}`,
  `@foreach(var x in Model.Items){${library}}`,
  `@while(ViewBag.Flag){${library}}`,
  `@{if(ViewBag.Flag){<span>x</span>}else{${library}}}`,
  `@if(false){<span>x</span>}else{${library}}`,
  `@if(ViewBag.Flag){${library}}else if(ViewBag.Other){${library}}`,
  `@if(ViewBag.Flag){@if(ViewBag.Other){${library}}}else{${library}}`
])test('gen4e conditional Razor library does not certify markup: '+markup,()=>low(frontend(button+markup+client)));
for(const markup of [
  `@if(ViewBag.Flag){${library}}else{${library}}`,
  `@switch(Model.Mode){case 1:${library} break;default:${library} break;}`,
  `@if(ViewBag.Flag){<span>a</span>${library}}else if(Model.Other){${library}}else{<span>b</span>${library}}`
])test('gen4e identical direct script in every branch is universally emitted: '+markup,()=>high(frontend(button+markup+client)));
test('gen4e Razor condition governs consumers independently of UI presence',()=>{
  high(frontend(`@if(ViewBag.Flag){${button}}else{<span>x</span>}`+library+client));
  low(frontend(button+library+`@if(ViewBag.Flag){<span>x</span>}else{${client}}`));
  low(frontend(button+`@if(ViewBag.Flag){${library}}else{${library.replace('></script>',' defer></script>')}}`+client));
  low(frontend(button+`@if(ViewBag.Flag){<template>${library}</template>}else{${library}}`+client));
  low(frontend(button+`@switch(Model.Mode){case 1:${library} break;case 2:${library} break;}`+client));
  low(frontend(button+`@if(ViewBag.Flag){<span>x</span>}else{${client}}`,'document.getElementById("go").addEventListener("click",function(){fetch("/harbor/send",{method:"POST"});});'));
});
test('gen4e a conditional script cannot provide a called source function',()=>{
  const helper='<script src="/js/helper.js"></script>',s=frontend(button+library+helper+client,"$('#go').on('click',function(){send();});");
  s.set('Portal/wwwroot/js/helper.js',"function send(){$.post('/harbor/send');}");high(s);
  s.set('Portal/Views/Harbor/Index.cshtml',button+library+'@if(ViewBag.Flag){'+helper+'}'+client);low(s);
});

for(const wrap of [
  x=>`@if(Model.Flag){${x}}else{<span>x</span>}`,
  x=>`@switch(Model.Mode){case 1:${x} break;default:<span>x</span> break;}`,
  x=>`@foreach(var item in Model.Items){${x}}`,
  x=>`@for(var i=0;i<Model.Count;i++){${x}}`,
  x=>`@while(Model.Flag){${x}}`,
  x=>`@{if(Model.Flag){${x}}}`
].entries())test('gen4f rendered UI preserves the unique chain: '+wrap[0],()=>{
  const r=high(frontend(wrap[1](button)+library+client));
  assert.ok(!r.links.some(l=>l.reasons.includes('RAZOR_MARKUP_CONDITIONAL')));
});

test('gen4f branch-dependent selector targets remain ambiguous',()=>{
  for(const markup of [
    `@if(Model.Flag){${button}}else{${button.replace('/harbor/send','/harbor/other')}}`,
    `@switch(Model.Mode){case 1:${button} break;default:${button.replace('data-url','data-other')} break;}`
  ])assert.ok(low(frontend(markup+library+client)).links.some(l=>l.reasons.includes('UI_AMBIGUOUS')));
});

test('gen4f handler scripts in a possibly empty loop cannot certify a chain',()=>{
  for(const wrap of [x=>`@foreach(var item in Model.Items){${x}}`,x=>`@for(var i=0;i<Model.Count;i++){${x}}`,x=>`@while(Model.Flag){${x}}`]){
    low(frontend(button+library+wrap(client)));
    low(frontend(button+library+wrap(`<script>${registration}</script>`)));
  }
});

test('gen4f identical consumer scripts in every branch remain proven',()=>{
  for(const script of [client,`<script>${registration}</script>`]){
    high(frontend(button+library+`@if(Model.Flag){${script}}else{${script}}`));
    high(frontend(button+library+`@switch(Model.Mode){case 1:${script} break;default:${script} break;}`));
  }
});

test('gen4f distinct emitted inline scripts are not merged by body alone',()=>{
  const script=`<script>${registration}</script>`,deferred=`<script defer>${registration}</script>`;
  const ambiguous=markup=>{
    const r=map(frontend(button+library+markup));
    assert.ok(r.coreConfidence<.9,JSON.stringify(r));
    assert.ok(r.links.some(l=>l.reasons.includes('MULTIPLE_HANDLERS')||l.reasons.includes('SCRIPT_MARKUP_CONDITIONAL')),JSON.stringify(r));
  };
  ambiguous(`@if(Model.Flag){${script}${deferred}}else{${script}${deferred}}`);
  const alternateClose=script.replace('</script>','</script >');
  ambiguous(`@if(Model.Flag){${script}${alternateClose}}else{${script}${alternateClose}}`);
  ambiguous(script+script);
  ambiguous(`@if(Model.Flag){${script}${script}}else{${script}${script}}`);
});

for(const mutation of [
  "document.getElementById('go').getAttributeNode('data-url').value='/other';",
  "document.getElementById('go').getAttributeNode('data-url').nodeValue='/other';",
  "document.getElementById('go').getAttributeNode('data-url').textContent='/other';",
  "document.getElementById('go').getAttributeNodeNS(null,'data-url').value='/other';",
  "document.getElementById('go')['getAttributeNode']('data-url')['value']='/other';",
  "var node=document.getElementById('go').getAttributeNode('data-url');node.value='/other';",
  "document.getElementById('go').setAttributeNS(null,'data-url','/other');",
  "document.getElementById('go').setAttributeNS(null,key,'/other');",
  "document.getElementById('go').attributes.setNamedItem(node);"
])test('gen4e Attr/namespace mutation invalidates initial URL: '+mutation,()=>{
  assert.ok(low(frontend(undefined,mutation+registration)).links.some(l=>l.reasons.includes('DATA_ATTRIBUTE_MUTATED')));
});
test('gen4e Attr scalar reads and unrelated namespace attribute writes remain usable',()=>{
  high(frontend(undefined,"var url=document.getElementById('go').getAttributeNode('data-url').value;"+registration));
  high(frontend(undefined,"document.getElementById('go').setAttributeNS(null,'title','other');"+registration));
});
for(const expression of ["this.dataset['url']","this.dataset[`url`]","this.dataset['u'+'rl']"])test('gen4e dataset bracket read: '+expression,()=>{
  high(frontend(undefined,`$('#go').on('click',function(){$.post(${expression});});`));
  low(frontend(undefined,`document.getElementById('go').dataset.url='/other';$('#go').on('click',function(){$.post(${expression});});`));
});

function ado(body,helpers='') {return new Map([['Portal/Portal.csproj',project],['Portal/Store.cs',`using System.Data;using System.Data.SqlClient;class Store {public void Load(){${body}}${helpers}}`]]);}
function catalog(s) {return buildConfidenceCatalog(s,{semantic:false});}
function readerCalls(s) {const c=catalog(s);inferAdoReaderTypes(c,s);return c.types.find(t=>t.name==='Store').methods[0].calls;}
function adapterCalls(s) {const c=catalog(s);inferAdoAdapterFacts(c,s);return c.types.find(t=>t.name==='Store').methods[0].calls.filter(c=>c.name==='Fill');}
const command='var cmd=new SqlCommand("SELECT Id FROM Ledger");';
for(const body of [
  'var adapter=new SqlDataAdapter(cmd);using(adapter){adapter.Fill(table);}',
  'var adapter=new SqlDataAdapter();adapter.SelectCommand=cmd;adapter.Fill(table);',
  'var adapter=new SqlDataAdapter();adapter.SelectCommand=cmd;using(adapter){adapter.Fill(table);}'
])test('gen4e adapter using/SelectCommand retains explicit SQL effect: '+body,()=>{
  assert.equal(adapterCalls(ado(command+'var table=new DataTable();'+body))[0]?.adoAdapter?.sql,'SELECT Id FROM Ledger');
});
for(const body of [
  'if(flag){adapter.SelectCommand=cmd;}adapter.Fill(table);',
  'adapter.SelectCommand=cmd;adapter.SelectCommand=other;adapter.Fill(table);',
  'adapter.Fill(table);adapter.SelectCommand=cmd;',
  'adapter.SelectCommand=cmd;cmd.CommandText="other";adapter.Fill(table);',
  'adapter.SelectCommand=cmd;Use(cmd);adapter.Fill(table);',
  'adapter.SelectCommand=cmd;Use(adapter);adapter.Fill(table);'
])test('gen4e adapter uncertain assignment/mutation/escape never certifies SQL: '+body,()=>{
  assert.ok(adapterCalls(ado(command+'var table=new DataTable();var adapter=new SqlDataAdapter();'+body)).every(c=>!c.adoAdapter));
});
test('gen4e reader passing follows unique read-only helpers transitively',()=>{
  const calls=readerCalls(ado(command+'var reader=cmd.ExecuteReader();Map(reader);reader.Close();','void Map(IDataReader r){Next(r);}void Next(IDataReader row){row.Read();row["Id"].ToString();}'));
  assert.equal(calls.find(c=>c.name==='Close').receiverType,'System.Data.SqlClient.SqlDataReader');
});
for(const helpers of [
  'void Map(IDataReader r){Escape(r);}',
  'void Map(IDataReader r){Map(r);}',
  'void Map(IDataReader r){r=Other();r.Read();}',
  'void Map(IDataReader r){Read(ref r);}',
  'void Map(IDataReader r){Next(r);}void Next(IDataReader row){Escape(row);}',
  'void Map(IDataReader r){}void Map(SqlDataReader r){}'
])test('gen4e reader helper escape/rebind/cycle/overload stops inference: '+helpers,()=>{
  assert.ok(!readerCalls(ado(command+'var reader=cmd.ExecuteReader();Map(reader);reader.Close();',helpers)).find(c=>c.name==='Close').receiverType);
});
test('gen4e variable reader index preserves Object continuation',()=>{
  assert.equal(readerCalls(ado(command+'var reader=cmd.ExecuteReader();string colName="Id";reader[colName].ToString();')).find(c=>c.name==='ToString').receiverType,'System.Object');
});
test('gen4e ADO adapter and transitive reader retain bounded SQL without unresolved continuation',()=>{
  for(const [body,helpers]of [
    ['var table=new DataTable();var adapter=new SqlDataAdapter(cmd);using(adapter){adapter.Fill(table);}'],
    ['var table=new DataTable();var adapter=new SqlDataAdapter();adapter.SelectCommand=cmd;adapter.Fill(table);'],
    ['var reader=cmd.ExecuteReader();MapReader(reader);reader.Close();','void MapReader(IDataReader r){Next(r);}void Next(IDataReader r){r.Read();string column="Id";r[column].ToString();}']
  ]){
    const s=frontend();s.set('Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;using System.Data;using System.Data.SqlClient;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send(){'+command+body+'return Ok();}'+(helpers||'')+'}');
    const r=map(s);assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='Ledger'&&l.confidence===.65),JSON.stringify(r));
    assert.ok(!r.links.some(l=>l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')),JSON.stringify(r));assert.ok(r.chainConfidence<.9);
  }
});
