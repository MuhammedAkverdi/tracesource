import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {legacyForms,urlActionEndpoint} from '../packages/multi-repo-workspace/src/confidence-legacy.js';
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'synthetic',page:'/Dock',selector:'#go',interaction:'click'};
function fixture(view,script='') {return new Map([
 ['Web/Web.csproj',project],['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();'],
 ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;public class DockController:Controller{public object Index()=>View();[HttpGet]public object Result(int id)=>Ok();[HttpPost]public object Save()=>Ok();public object Badge(int id)=>PartialView("_Badge");}'],
 ['Web/Views/Dock/Index.cshtml',view],['Web/Views/_ViewStart.cshtml','@{ Layout="_Layout"; }'],
 ['Web/Views/Shared/_Layout.cshtml','@RenderBody()\n<script src="/lib/jquery.js"></script><script src="~/Scripts/client.js"></script>'],['Web/Scripts/client.js',script]
]);}
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true})(i);
const action=r=>r.links.find(l=>['WEB_ACTION','API_ACTION'].includes(l.kind));
test('P-UI-SCRIPTS layout includes project Scripts and does not import a foreign script',()=>{
 const s=fixture('<button id="go" type="button"></button>',"$(document).on('click','#go',function(){alert('ok');});");
 assert.ok(map(s).coreConfidence>=.9);
 s.delete('Web/Scripts/client.js');s.set('Other/Scripts/client.js',"$(document).on('click','#go',function(){alert('wrong');});");
 assert.ok(map(s).coreConfidence<.9);
});
test('P-UI-URLACTION nested Razor quotes resolve a literal route and area stays explicit',()=>{
 const s=fixture('<a id="go" href="@Url.Action("Result", "Dock", new { id = 37 })">Result</a>');
 const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.match(action(r).symbol,/Result/);
 s.set('Web/Views/Dock/Index.cshtml','<a id="go" href="@Url.Action("Result", "Dock", new { area = "Other", id = 37 })">?</a>');
 assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/Dock/Index.cshtml','<a id="go" href="@Url.Action("Result", "Dock", new { id = GetValue() })">?</a>');assert.ok(map(s).coreConfidence<.9);
});
test('delegated class navigation resolves source data-href including Url.Action',()=>{
 const script="$(document).on('click','tr.entry',function(){var url=$(this).data('href');if(url){window.location.href=url;}});";
 for(const href of ['/Dock/Result/37','@Url.Action("Result", "Dock", new { id = 37 })']){
  const s=fixture('<table><tr id="go" class="entry" data-href="'+href+'"><td>entry</td></tr></table>',script);
  const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.match(action(r).symbol,/Result/);
  s.set('Web/Views/Dock/Index.cshtml','<table><tr id="go" class="other" data-href="'+href+'"></tr></table>');assert.ok(map(s).coreConfidence<.9);
 }
});
test('P-UI-URLACTION inline window.location keeps the helper bound to this project',()=>{
 const view=`<button id="go" type="button" onclick="window.location = '@Url.Action("Result", "Dock", new { id = 37 })'">Result</button>`;
 const s=fixture(view),r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.match(action(r).symbol,/Result/);
 s.set('Web/Views/Dock/Index.cshtml',view.replace('new { id = 37 }','new { id = 37 }, "https"'));assert.ok(map(s).coreConfidence<.9);
});
test('Razor helper source overloads and inherited injections never inherit framework meaning',()=>{
 const view='<a id="go" href="@Url.Action("Result", "Dock", new { id = 37 })">?</a>',s=fixture(view);
 s.set('Web/Views/_ViewImports.cshtml','@inject CustomUrl Url');assert.ok(map(s).coreConfidence<.9);
 s.delete('Web/Views/_ViewImports.cshtml');s.set('Web/CustomUrl.cs','public class CustomUrl{public string Action(string action,string controller,object values)=>"/other";}');assert.ok(map(s).coreConfidence<.9);
});
test('P-UI-FORM supported Razor using blocks retain selector ancestry and original lines',()=>{
 for(const helper of ['Html.BeginForm("Save", "Dock", FormMethod.Post, new { id = "owner" })']){
  const s=fixture('@using ('+helper+')\n{\n<button id="go" type="submit">Save</button>\n}');
  for(const i of [{...input,selector:'form#owner button[type=submit]'},{...input,selector:'#owner',interaction:'submit'}]){
   const r=map(s,i);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.match(action(r).symbol,/Save/);assert.equal(r.links[0].formOwner.line,1);
   assert.ok(!r.links.some(l=>['HANDLER','ACTION'].includes(l.kind)));
   assert.equal(r.links.filter(l=>l.kind==='FORM').length,0);
  }
  s.set('Web/Views/Dock/Index.cshtml','@using ('+helper.replace('"Save"','UnknownAction')+')\n{\n<button id="go">?</button>\n}');assert.ok(map(s).coreConfidence<.9);
 }
});
test('unsupported, commented, unbalanced and helper-shadowed form syntax is not synthesized',()=>{
 const call='@using (Html.BeginForm("Save", "Dock", FormMethod.Post, new { id="owner" }))\n{\n<button id="go"></button>\n}';
 const parse=(text,excluded=[],types=[])=>legacyForms(text,excluded,types,text,{coreMvc:true});
 assert.equal(legacyForms(call,[],[]).length,0,'missing project proof stays closed');
 assert.equal(parse(call).length,1);
 for(const text of [call.replace('id="owner"','id=GetId()'),call.slice(0,-1),call.replace('FormMethod.Post','Unknown.Post'),call.replace('id="owner"','id="owner", id="duplicate"')])assert.equal(parse(text).length,0);
 assert.equal(parse(call,[[0,call.length]]).length,0);
 assert.equal(parse(call,[],[{name:'Html'}]).length,0);
 assert.equal(parse(call,[],[{name:'CustomHelpers',methods:[{name:'BeginForm'}]}]).length,0);
});
test('P-UI-ROUTE MVC5 MapRoute defaults and optional id yield source candidates',()=>{
 const s=fixture('<a id="go" href="/Dock/Result/37"></a>');
 s.set('Web/Program.cs','');s.set('Web/App_Start/RouteConfig.cs','using System.Web.Mvc;using System.Web.Routing;public class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute(name:"Default",url:"{controller}/{action}/{id}",defaults:new{controller="Dock",action="Index",id=UrlParameter.Optional});}}');
 s.set('Web/Controllers/DockController.cs','using System.Web.Mvc;public class DockController:Controller{public object Index()=>View();[HttpGet]public object Result(int id)=>null;}');
 const r=map(s);assert.match(action(r).symbol,/Result/);assert.ok(r.links[0].reasons.includes('PAGE_ROUTE_MATCH'));assert.ok(r.coreConfidence<.9,'unverified legacy registration stays below high');
 s.set('Web/App_Start/RouteConfig.cs',s.get('Web/App_Start/RouteConfig.cs').replace('"{controller}/{action}/{id}"','UnknownRoute'));assert.ok(!action(map(s))?.symbol);
});
test('P-UI-ROUTE Web API2 RoutePrefix joins method Route and honors HTTP verb',()=>{
 const s=fixture('<button id="go" type="button" onclick="fetch(\'/api/dock/rates\')"></button>');
 s.set('Web/ApiController.cs','using System.Web.Http;[RoutePrefix("api/dock")]public class RatesController:ApiController{[HttpGet][Route("rates")]public object Read()=>null;[HttpPost][Route("rates")]public object Write()=>null;}');
 const r=map(s);assert.match(action(r).symbol,/Read/);assert.equal(action(r).route,'/api/dock/rates');assert.equal(action(r).kind,'API_ACTION');
 s.set('Web/Views/Dock/Index.cshtml','<button id="go" type="button" onclick="fetch(\'/rates\')"></button>');assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/Dock/Index.cshtml','<button id="go" type="button" onclick="fetch(\'/api/dock/rates\')"></button>');
 s.set('Web/Shadow.cs','using System;public class RoutePrefixAttribute:Attribute{public RoutePrefixAttribute(string value){}}');assert.ok(!action(map(s))?.symbol);
});
test('P-UI-CHILD renders a source action without inventing an HTTP endpoint',()=>{
 const selector='@Html.Action("Badge", "Dock", new { id = 37 })',s=fixture(selector);
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('public object Badge','[ChildActionOnly]public object Badge'));
 const r=map(s,{...input,selector,interaction:'render'});assert.match(action(r).symbol,/Badge/);assert.ok(!r.links.some(l=>l.kind==='ENDPOINT'));assert.ok(r.coreConfidence<.9,'Razor activation is explicitly unverified');
 const http=map(s,{...input,page:'/Dock/Badge/37',selector:'GET /Dock/Badge/{id}'});assert.ok(!action(http));
 s.set('Web/Views/Dock/Index.cshtml','@* '+selector+' *@');assert.ok(!action(map(s,{...input,selector,interaction:'render'})));
});
test('DOMContentLoaded local element alias proves clipboard effect and missing element stays low',()=>{
 const script="document.addEventListener('DOMContentLoaded',function(){var button=document.getElementById('go');if(button){button.addEventListener('click',function(){var code=this.getAttribute('data-code');navigator.clipboard.writeText(code);});}});";
 const s=fixture('<button id="go" type="button" data-code="example"></button>',script);assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Scripts/client.js',script.replace("getElementById('go')","getElementById('other')"));assert.ok(map(s).coreConfidence<.9);
});
test('confirm guarded DELETE scans local response callbacks and rejects hidden HTTP callbacks',()=>{
 const script="$(document).on('click','#go',function(){var id=$(this).data('id');if(confirm('Proceed?')){fetch('/api/dock/'+id,{method:'DELETE'}).then(function(res){if(res.ok)alert('done');});}});";
 const s=fixture('<button id="go" type="button" data-id="37"></button>',script);
 s.set('Web/DeleteController.cs','using Microsoft.AspNetCore.Mvc;public class DeleteController:Controller{[HttpDelete("/api/dock/{id:int}")]public object Erase(int id)=>Ok();}');
 const r=map(s);assert.ok(r.coreConfidence<.9,JSON.stringify(r));assert.match(action(r).symbol,/Erase/);
 assert.ok(r.links.some(l=>l.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL')||l.reasons.includes('CALL_EFFECT_UNRESOLVED')));
 s.set('Web/Scripts/client.js',script.replace("if(confirm('Proceed?'))",''));assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Scripts/client.js',script.replace("alert('done')","fetch('/unknown')"));assert.ok(map(s).coreConfidence<.9);
});
