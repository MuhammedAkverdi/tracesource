import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {legacyForms,legacyMvcProject} from '../packages/multi-repo-workspace/src/confidence-legacy.js';
import {modelDependencies} from '../packages/multi-repo-workspace/src/confidence-razor-flow.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const mvc5='<Project><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup><ItemGroup><Reference Include="System.Web.Mvc" /></ItemGroup></Project>';
const input={id:'regression',page:'/dock',selector:'#go',interaction:'click'};
function fixture(view){return new Map([
 ['Web/Web.csproj',project],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();b.Services.AddRazorPages();var app=b.Build();app.MapControllers();app.MapRazorPages();'],
 ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("result")]public object Result()=>Ok();[HttpPost("save")]public object Save()=>Ok();}'],
 ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Views/Dock/Index.cshtml',view.replace('<script ', '<script src="/lib/jquery.js"></script><script ')],
 ['Web/wwwroot/lib/jquery.js','']
]);}
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true})(i);
const ui=r=>r.links.find(l=>l.kind==='UI');

test('COV2B-01: exact qualified TagHelper patterns and assembly identity, ordered add/remove',()=>{
 const s=fixture('<a id="go" asp-controller="Dock" asp-action="Result">Go</a>');
 for(const [directive,high] of [
  ['@addTagHelper AnchorTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers',false],
  ['@addTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.AnchorTagHelper, Wrong.Assembly',false],
  ['@addTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.AnchorTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers',true],
  ['@addTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.*, Microsoft.AspNetCore.Mvc.TagHelpers',true],
  ['@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@removeTagHelper AnchorTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers',true],
  ['@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@removeTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.AnchorTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers',false]
 ]){
  s.set('Web/Views/_ViewImports.cshtml',directive);
  const r=map(s);assert.equal(r.coreConfidence>=.9,high,directive);
 }
});

test('COV2B-02: component output replaces its call body and retains Default.cshtml provenance',()=>{
 for(const prefix of ['', 'th:']){
  const s=fixture(`<${prefix}vc:status><a id="go" href="/dock/result">Never rendered</a></${prefix}vc:status>`);
  s.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web'+(prefix?'\n@tagHelperPrefix '+prefix:''));
  s.set('Web/StatusViewComponent.cs','using Microsoft.AspNetCore.Mvc;public class StatusViewComponent:ViewComponent{public IViewComponentResult Invoke()=>View();}');
  s.set('Web/Views/Shared/Components/Status/Default.cshtml','<p>Status</p>');
  const suppressed=map(s);assert.equal(ui(suppressed).confidence,0);assert.ok(ui(suppressed).reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'));
  s.set('Web/Views/Shared/Components/Status/Default.cshtml','<a id="out" href="/dock/result">Output</a>');
  const rendered=map(s,{...input,selector:'#out'});assert.ok(rendered.coreConfidence>=.9);assert.match(ui(rendered).file,/Components\/Status\/Default.cshtml$/);
  s.set('Web/StatusViewComponent.cs',s.get('Web/StatusViewComponent.cs').replace('View()','Content("replacement")'));
  assert.ok(map(s).coreConfidence<.9);
  assert.equal(ui(map(s)).confidence,0);
  s.set('Web/Views/_ViewImports.cshtml','');
  assert.ok(map(s).coreConfidence>=.9,'unimported component markup keeps ordinary child HTML');
  s.set('Web/Views/Dock/Index.cshtml','<div><a id="go" href="/dock/result">Plain</a></div>');assert.ok(map(s).coreConfidence>=.9);
 }
});

for(const [name,body]of[
 ['alias','@{ var feature = Model; } @if (feature.Enabled)'],
 ['transitive alias','@{ var feature = Model; var enabled = feature.Enabled; } @if (enabled)'],
 ['typed alias assignment','@{ object feature; feature = Model; } @if (feature != null)'],
 ['coalescing assignment','@{ object feature = null; feature ??= Model; } @if(feature != null)'],
 ['loop item alias','@foreach (var feature in Model.Items)'],
 ['aliased collection loop','@{ var items = Model.Items; } @foreach (var feature in items)'],
 ['loop with alias predicate','@{ var items = Model.Items; } @foreach (var feature in items) { @if(feature.Enabled)'],
 ['for predicate','@{ var count = Model.Count; } @for(var i=0; i<count; i++)'],
 ['switch alias','@{ var feature = Model; } @switch (feature.Kind)'],
 ['local function','@{ bool Enabled() { return Model.Enabled; } } @if(Enabled())'],
 ['unproved call result','@{ var feature = ResolveFeature(); } @if(feature.Enabled)'],
 ['out alias','@{ object feature; Assign(Model, out feature); } @if(feature != null)'],
 ['initialized out alias','@{ bool enabled = false; Assign(Model, out enabled); } @if(enabled)'],
 ['initialized ref alias','@{ bool enabled = false; Assign(Model, ref enabled); } @if(enabled)'],
 ['interpolated alias','@{ var feature = $"{Model.Enabled}"; } @if(feature != null)'],
 ['deconstructed alias','@{ var (feature, other) = (Model, 1); } @if(feature.Enabled)']
])test('unavailable explicit model type prevents view compilation through '+name,()=>{
 const s=fixture('@model Offline.FeatureModel\n'+body+' { <a id="go" href="/dock/result">Go</a> }'+(name==='loop with alias predicate'?'}':''));
 const r=map(s);assert.ok(ui(r).confidence<.9);assert.ok(ui(r).reasons.includes('MODEL_TYPE_UNRESOLVED'),name);
});

test('model-independent conditions and resolved model aliases retain coverage',()=>{
 const s=fixture('@model dynamic\n@{ var feature = Model; var enabled = true; } @if(enabled) { <a id="go" href="/dock/result">Go</a> }');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Feature.cs','public class FeatureModel{public bool Enabled{get;set;}}');
 s.set('Web/Views/Dock/Index.cshtml','@model FeatureModel\n@{ var feature = Model; } @if(feature.Enabled) { <a id="go" href="/dock/result">Go</a> }');assert.ok(map(s).coreConfidence>=.9);
 assert.equal(modelDependencies('@{var feature = "Model"; /* var x = Model; */}').dependsOnModel('feature'),false);
 for(const keyword of ['ref','out'])assert.equal(modelDependencies(`@{ bool enabled = false; Assign(Model, ${keyword} enabled); }`).provenIndependent('enabled'),false);
});

test('COV2B-04: Ajax.BeginForm requires a positively identified MVC5 project',()=>{
 const block='@using (Ajax.BeginForm("Save", "Dock", new AjaxOptions { HttpMethod = "POST" }, new { id = "owner" })) { <button id="go" type="submit">Save</button> }';
 const s=fixture(block),r=map(s);assert.equal(ui(r).confidence,0);assert.ok(ui(r).reasons.includes('UNSUPPORTED_FRAMEWORK_HELPER'));
 assert.equal(legacyForms(block,[],[]).length,0);
 assert.equal(legacyForms(block,[],[],block,{mvc5:true}).length,1);
 s.set('Web/Web.csproj',mvc5);assert.equal(legacyMvcProject(s,'Web/Views/Dock/Index.cshtml'),true);
 for(const xml of [project,mvc5.replace('v4.8','v9.0'),mvc5.replace('<Reference Include="System.Web.Mvc" />',''),mvc5.replace('<TargetFrameworkVersion>','<TargetFrameworkVersion Condition="true">')]){
  s.set('Web/Web.csproj',xml);assert.equal(legacyMvcProject(s,'Web/Views/Dock/Index.cshtml'),false);
 }
});

test('MED-05: literal MVC5 ActionLink retains source candidate without framework metadata',()=>{
 const s=fixture('@Html.ActionLink("Go", "Result", "Dock", null, new { id = "go" })');
 s.set('Web/Web.csproj',mvc5);s.delete('Web/Program.cs');
 s.set('Web/Controllers/DockController.cs','using System.Web.Mvc;public class DockController:Controller{public object Index()=>View();[HttpGet]public object Result()=>null;}');
 s.set('Web/App_Start/RouteConfig.cs','using System.Web.Mvc;using System.Web.Routing;public class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Dock",action="Index",id=UrlParameter.Optional});}}');
 const r=map(s);assert.ok(ui(r).confidence>0);assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol.includes('Result')));
 s.set('Web/Views/_ViewImports.cshtml','@inject CustomHtml Html');assert.equal(ui(map(s)).confidence,0);
});

test('MED-06: missing Razor Page handler caps UI and FORM while valid handler stays high',()=>{
 const s=fixture('');s.set('Web/Pages/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
 s.set('Web/Pages/Dispatch.cshtml','@page "/dispatch"\n@model DispatchModel\n<form method="post" asp-page-handler="Missing"><button id="go">Go</button></form>');
 s.set('Web/Pages/Dispatch.cshtml.cs','using Microsoft.AspNetCore.Mvc.RazorPages;public class DispatchModel:PageModel{public void OnGet(){}public void OnPostSave(){}}');
 const r=map(s,{...input,page:'/dispatch'});assert.ok(ui(r).confidence<.9);assert.ok(r.links.find(l=>l.kind==='FORM').confidence<.9);
 s.set('Web/Pages/Dispatch.cshtml',s.get('Web/Pages/Dispatch.cshtml').replace('Missing','Save'));assert.ok(map(s,{...input,page:'/dispatch'}).coreConfidence>=.9);
});

test('MED-07: separate page scripts prove equal IDs are isolated; shared or missing scripts stay capped',()=>{
 const s=fixture('<button id="go" type="button">Go</button><script src="/js/dock.js"></script>');
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('[HttpGet("result")]','[HttpGet("other")]public object Other()=>View("Other");[HttpGet("result")]'));
 s.set('Web/Views/Dock/Other.cshtml','<button id="go" type="button">Other</button><script src="/js/other.js"></script>');
 s.set('Web/wwwroot/js/dock.js',"$('#go').on('click',function(){fetch('/dock/result');});");
 s.set('Web/wwwroot/js/other.js',"$('#go').on('click',function(){alert('other');});");
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Views/Dock/Other.cshtml',s.get('Web/Views/Dock/Other.cshtml').replace('other.js','dock.js'));
 assert.ok(ui(map(s)).reasons.includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'));
 s.set('Web/Views/Dock/Other.cshtml',s.get('Web/Views/Dock/Other.cshtml').replace('dock.js','missing.js'));
 assert.ok(ui(map(s)).reasons.includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'));
 s.set('Web/Views/Dock/Other.cshtml','<button id="go" type="button">Other</button>');
 assert.ok(ui(map(s)).reasons.includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'),'absence of scripts alone is not a separate binding witness');
});
