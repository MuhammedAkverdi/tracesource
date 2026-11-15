import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {bindGeneratedRoute,ambientRouteValues} from '../packages/multi-repo-workspace/src/confidence-route-generation.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'cov2d',page:'/dock',selector:'#go',interaction:'click'};
function fixture(view,route='result') {return new Map([
 ['Web/Web.csproj',project],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();b.Services.AddRazorPages();var app=b.Build();app.MapControllers();app.MapRazorPages();'],
 ['Web/Controllers/DockController.cs',`using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("${route}")]public object Result()=>Ok();[HttpPost("save")]public object Save()=>Ok();}`],
 ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Views/Dock/Index.cshtml',view.replace('<script ', '<script src="/lib/jquery.js"></script><script ')],
 ['Web/wwwroot/lib/jquery.js','']
]);}
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true})(i);
const ui=r=>r.links.find(l=>l.kind==='UI');

test('COV2C-01: anchor, form and Url.Action require every mandatory outbound value',()=>{
 for(const [route,values,high] of [['result/{id}','',false],['result/{id}',' asp-route-id="7"',true],['result/{id:int}',' asp-route-id="7"',true],['result/{id:int}',' asp-route-id="bad"',false],['result/{id?}','',true],['result/{id=7}','',true],['result/{id}',' asp-route-id=""',false],['result/{id}',' asp-route-id="@Resolve()"',false]]){
  const s=fixture(`<a id="go" asp-controller="Dock" asp-action="Result"${values}>Go</a>`,route);
  const r=map(s);assert.equal(r.coreConfidence>=.9,high,route+values);
  if(!high)assert.equal(r.reviewRequired,true);
  if(r.links.some(l=>l.reasons.includes('ROUTE_GENERATION_UNVERIFIED'))){
   assert.ok(r.links.filter(l=>['UI','ACTION'].includes(l.kind)).every(l=>l.confidence<.9));
  }
 }
 const s=fixture('<a id="go" href=\'@Url.Action("Result", "Dock")\'>Go</a>','result/{id}');
 assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/Dock/Index.cshtml','<a id="go" href=\'@Url.Action("Result", "Dock", new { id = 7 })\'>Go</a>');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('HttpPost("save")','HttpPost("save/{id}")'));
 s.set('Web/Views/Dock/Index.cshtml','<form method="post" asp-controller="Dock" asp-action="Save"><button id="go">Go</button></form>');
 assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replace('asp-action="Save"','asp-action="Save" asp-route-id="7"'));
 assert.ok(map(s).coreConfidence>=.9);
});

test('outbound proof computes literals/defaults and restricts ambient reuse to proven identity',()=>{
 const target={route:'/dock/{id}',type:{name:'DockController'},method:{name:'Index',attributes:[]}};
 const ambient={route:target.route,controller:'Dock',action:'Index',values:ambientRouteValues(target.route,'/dock/7?x=1')};
 assert.equal(bindGeneratedRoute(target,{},ambient).generatedUrl,'/dock/7');
 assert.equal(bindGeneratedRoute(target,{id:'9'},ambient).generatedUrl,'/dock/9');
 assert.equal(bindGeneratedRoute(target,{}, {...ambient,action:'Other'}),null);
 assert.equal(bindGeneratedRoute({...target,route:'/dock/{id=7}'},{}).generatedUrl,'/dock/7');
 assert.equal(bindGeneratedRoute({...target,route:'/dock/{id?}'},{}).generatedUrl,'/dock');
 assert.equal(bindGeneratedRoute({...target,route:'/dock/{*path}'},{path:'a'}),null);
 assert.equal(bindGeneratedRoute({...target,route:'/dock/{id:unknown?}'},{}),null);
 assert.equal(bindGeneratedRoute({...target,route:'/dock/{id?}/detail'},{}),null);
 assert.equal(bindGeneratedRoute(target,{id:'../bad'}),null);
 const pair={...target,route:'/dock/{group}/{id}'};
 const pairAmbient={...ambient,route:pair.route,values:{group:'old',id:'7'}};
 assert.equal(bindGeneratedRoute(pair,{group:'new'},pairAmbient),null);
 assert.equal(bindGeneratedRoute(pair,{group:'old'},pairAmbient).generatedUrl,'/dock/old/7');
 assert.equal(bindGeneratedRoute(pair,{id:'9'},pairAmbient).generatedUrl,'/dock/old/9');
 assert.equal(bindGeneratedRoute(pair,{group:'new',id:'9'},pairAmbient).generatedUrl,'/dock/new/9');
});

test('COV2C-02: namespace/FQN component imports replace child HTML, with ordered removal and assembly checks',()=>{
 for(const [directive,enabled] of [
  ['@addTagHelper App.*, Web',true],['@addTagHelper App.StatusViewComponent, Web',true],
  ['@addTagHelper App.StatusViewComponent, Other',false],
  ['@addTagHelper App.*, Web\n@removeTagHelper App.StatusViewComponent, Web',false],
  ['@addTagHelper App.*, Web\n@removeTagHelper App.*, Web\n@addTagHelper App.StatusViewComponent, Web',true]
 ]){
  const s=fixture('<vc:status><button id="go" onclick="fetch(\'/dock/result\')">Hidden</button></vc:status>');
  s.set('Web/StatusViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace App;public class StatusViewComponent:ViewComponent{public IViewComponentResult Invoke()=>View();}');
  s.set('Web/Views/_ViewImports.cshtml',directive);
  s.set('Web/Views/Shared/Components/Status/Default.cshtml','<a id="out" href="/dock/result">Output</a>');
  const r=map(s);assert.equal(ui(r).reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'),enabled,directive);
  if(enabled)assert.ok(r.coreConfidence<.9,directive);
  else assert.ok(ui(r).confidence>0,directive);
  if(enabled)assert.ok(map(s,{...input,selector:'#out'}).coreConfidence>=.9);
 }
});

for(const [name,model,body] of [
 ['if','Offline.Feature','@if(Model.Enabled)'],['foreach','Offline.Feature','@foreach(var item in Model.Items)'],
 ['alias','Offline.Feature','@{var enabled=Model.Enabled;} @if(enabled)'],
 ['dynamic','dynamic','@if(Model.Enabled) {'],['dynamic alias','dynamic','@{var enabled=Model.Enabled;} @if(enabled) {'],
 ['else single statement','Offline.Feature','@if (false) { <p>Other</p> } else if(Model.Enabled)']
])test('rendered UI requires an available explicit model type for '+name,()=>{
 const r=map(fixture(`@model ${model}\n${body}\n<button id="go" onclick="fetch('/dock/result')">Go</button>${body.endsWith('{')?'}':''}`));
 assert.equal(r.coreConfidence>=.9,model==='dynamic');
 assert.equal(ui(r).reasons.includes('MODEL_TYPE_UNRESOLVED'),model!=='dynamic');
 assert.ok(!ui(r).reasons.includes('MODEL_CONDITIONAL_RENDER_UNVERIFIED'));
});

test('independent literal predicate and unconditional dynamic model keep existing confidence',()=>{
 for(const body of ['@if(true) { <button id="go" onclick="fetch(\'/dock/result\')">Go</button> }','<button id="go" onclick="fetch(\'/dock/result\')">Go</button>']){
  assert.ok(map(fixture('@model dynamic\n'+body)).coreConfidence>=.9);
 }
});

test('MED delegated root IDs need the same isolation proof as target IDs',()=>{
 const s=fixture('<div id="panel"><button class="btn" type="button">Go</button></div><script src="/js/dock.js"></script>');
 s.set('Web/wwwroot/js/dock.js',"$('#panel').on('click','.btn',function(){fetch('/dock/result');});");
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('[HttpGet("result")]','[HttpGet("other")]public object Other()=>View("Other");[HttpGet("result")]'));
 const i={...input,selector:'.btn'};assert.ok(map(s,i).coreConfidence>=.9);
 s.set('Web/Views/Dock/Other.cshtml','<div id="panel"><button class="btn">Other</button></div>');
 assert.ok(ui(map(s,i)).reasons.includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'));
 s.set('Web/Views/Dock/Other.cshtml',s.get('Web/Views/Dock/Other.cshtml')+'<script src="/js/other.js"></script>');
 s.set('Web/wwwroot/js/other.js',"$('#panel').on('click','.btn',function(){alert('other');});");
 assert.ok(map(s,i).coreConfidence>=.9);
});

test('MED explicit antiforgery disabling cannot prove protected POST execution',()=>{
 const s=fixture('<form method="post" asp-controller="Dock" asp-action="Save" asp-antiforgery="false"><button id="go">Go</button></form>');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('[HttpPost("save")]','[ValidateAntiForgeryToken][HttpPost("save")]'));
 const r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(r.links.find(l=>l.kind==='ENDPOINT').reasons.includes('ANTIFORGERY_TOKEN_UNVERIFIED'));
 s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replace('asp-antiforgery="false"','asp-antiforgery="true"'));
 assert.ok(map(s).coreConfidence>=.9);
});

test('MED Razor Page handler matching is case insensitive and rejects case-only duplicates',()=>{
 const s=fixture('');s.set('Web/Pages/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
 s.set('Web/Pages/Dispatch.cshtml','@page "/dispatch"\n@model DispatchModel\n<form method="post" asp-page-handler="sAvE"><button id="go">Go</button></form>');
 s.set('Web/Pages/Dispatch.cshtml.cs','using Microsoft.AspNetCore.Mvc.RazorPages;public class DispatchModel:PageModel{public void OnGet(){}public void OnPostSave(){}}');
 const i={...input,page:'/dispatch'};assert.ok(map(s,i).coreConfidence>=.9);
 s.set('Web/Pages/Dispatch.cshtml.cs',s.get('Web/Pages/Dispatch.cshtml.cs').replace('public void OnPostSave(){}','public void OnPostSave(){}public void OnPostsave(){}'));
 assert.ok(map(s,i).coreConfidence<.9);
});

test('MED MVC5 BeginForm keeps helper provenance without a TagHelper label',()=>{
 const s=fixture('@using(Html.BeginForm("Save","Dock",FormMethod.Post,new {id="owner"})) {<button id="go">Save</button>}');
 s.set('Web/Web.csproj','<Project><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup><ItemGroup><Reference Include="System.Web.Mvc" /></ItemGroup></Project>');
 s.delete('Web/Program.cs');
 s.set('Web/Controllers/DockController.cs','using System.Web.Mvc;public class DockController:Controller{public object Index()=>View();[HttpPost]public object Save()=>null;}');
 s.set('Web/App_Start/RouteConfig.cs','using System.Web.Mvc;using System.Web.Routing;public class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Dock",action="Index",id=UrlParameter.Optional});}}');
 const r=map(s);assert.ok(r.links.some(l=>l.reasons.includes('NATIVE_FORM_SUBMIT_HTML_BEGIN_FORM')));
 assert.ok(!r.links.some(l=>l.reasons.includes('NATIVE_FORM_SUBMIT_TAG_HELPER')));
});
