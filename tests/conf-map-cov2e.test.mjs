import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {bindGeneratedRoute} from '../packages/multi-repo-workspace/src/confidence-route-generation.js';
import {sourceProjectClosure,razorProjectClosure} from '../packages/multi-repo-workspace/src/confidence-projects.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const library='<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const input={id:'cov2e',page:'/dock',selector:'#go',interaction:'click'};
const reference=name=>`<ItemGroup><ProjectReference Include="../${name}/${name}.csproj" /></ItemGroup>`;
const withReference=(xml,name)=>xml.replace('</Project>',reference(name)+'</Project>');
function fixture(view,route='result') {return new Map([
 ['Web/Web.csproj',project],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
 ['Web/Controllers/DockController.cs',`using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("${route}")]public object Result()=>Ok();[HttpPost("save")]public object Save()=>Ok();}`],
 ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Views/Dock/Index.cshtml',view.replace('<script ', '<script src="/lib/jquery.js"></script><script ')],
 ['Web/wwwroot/lib/jquery.js','']
]);}
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true})(i);
const ring=(r,kind)=>r.links.find(l=>l.kind===kind);

test('COV2D-01: standard-library components suppress children through transitive ProjectReference only',()=>{
 const s=fixture('<vc:status><button id="go" onclick="fetch(\'/dock/result\')">Hidden</button></vc:status>');
 s.set('Web/Web.csproj',withReference(project,'Bridge'));
 s.set('Bridge/Bridge.csproj',withReference(library,'Shared'));
 s.set('Shared/Shared.csproj',library);
 s.set('Shared/StatusViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Shared;public class StatusViewComponent:ViewComponent{public IViewComponentResult Invoke()=>Content("status");}');
 s.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, sHaReD');
 assert.deepEqual([...sourceProjectClosure(s)('Web')].sort(),['Bridge','Shared']);
 assert.equal(razorProjectClosure(s)('Web').size,0);
 const r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(ring(r,'UI').reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'));
 s.set('Web/Views/_ViewImports.cshtml',s.get('Web/Views/_ViewImports.cshtml')+'\n@removeTagHelper *, SHARED');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Shared');
 s.set('Web/Web.csproj',project);
 assert.ok(!ring(map(s),'UI').reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'));
});

test('COV2D-02: generated dynamic routes retain their dynamic identity',()=>{
 const target={route:'/dock/{id}',type:{name:'DockController'},method:{name:'Result',attributes:[]}};
 assert.equal(bindGeneratedRoute(target,{id:'@Model.Id'}).dynamic,true);
 assert.equal(bindGeneratedRoute(target,{id:'7'}).dynamic,false);
});

for(const [name,property,model,high] of [
 ['unknown',null,'Offline.Model',false],['string','string','Feature',false],['nullable int','int?','Feature',false],
 ['nullable Guid','System.Guid?','Feature',false],['int','int','Feature',true],['Guid','System.Guid','Feature',true],
 ['unknown expression','int','Feature',false]
])test('COV2D-02: unconstrained required dynamic parameter '+name,()=>{
 const expression=name==='unknown expression'?'@Other.Id':'@Model.Id';
 const s=fixture(`@model ${model}\n<a id="go" asp-controller="Dock" asp-action="Result" asp-route-id="${expression}">Go</a>`,'result/{id}');
 if(property)s.set('Web/Feature.cs',`public class Feature{public ${property} Id{get;set;}}`);
 const r=map(s);assert.equal(r.coreConfidence>=.9,high);assert.equal(ring(r,'ENDPOINT').confidence>=.9,high);
 if(!high){assert.equal(r.reviewRequired,true);assert.ok(ring(r,'WEB_ACTION').confidence<.9);assert.ok(ring(r,'ACTION').confidence<.9);}
 assert.ok(!ring(r,'ENDPOINT').reasons.includes('LITERAL_ROUTE'));
});

test('COV2D-03: direct ancestor IDs detect shared bindings and preserve isolated page scripts',()=>{
 const s=fixture('<div id="panel"><button class="btn" type="button">Go</button></div><script src="/js/dock.js"></script>');
 s.set('Web/wwwroot/js/dock.js',"$('#panel .btn').on('click',function(){fetch('/dock/result');});");
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('[HttpGet("result")]','[HttpGet("other")]public object Other()=>View("Other");[HttpGet("result")]'));
 const i={...input,selector:'.btn'};assert.ok(map(s,i).coreConfidence>=.9);
 s.set('Web/Views/Dock/Other.cshtml','<script src="/lib/jquery.js"></script><div id="panel"><button class="btn">Other</button></div><script src="/js/dock.js"></script>');
 const r=map(s,i);assert.ok(r.coreConfidence<.9);assert.ok(ring(r,'UI').reasons.includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'));
 s.set('Web/Views/Dock/Other.cshtml',s.get('Web/Views/Dock/Other.cshtml').replace('dock.js','other.js'));
 s.set('Web/wwwroot/js/other.js',"$('#panel .btn').on('click',function(){alert('other');});");
 assert.ok(map(s,i).coreConfidence>=.9);
 const other=map(s,{...i,page:'/dock/other'});
 assert.ok(other.coreConfidence>=.9);assert.equal(ring(other,'HANDLER').file,'Web/wwwroot/js/other.js');
 assert.ok(!other.links.some(l=>l.kind==='ENDPOINT'));
});

for(const [name,property,prefix,suffix,high] of [
 ['direct nested int','int','@if(Model != null) { foreach(var row in Model) {','}}',true],
 ['standalone int','int','@foreach(var row in Model) {','}',true],
 ['nested nullable','int?','@if(Model != null) { foreach(var row in Model) {','}}',false],
 ['nested string','string','@if(Model != null) { foreach(var row in Model) {','}}',false],
 ['plain text','int','foreach(var row in Model) {','}',false],
 ['after markup','int','@if(Model != null) { <p>Other</p> foreach(var row in Model) {','}}',false],
 ['shadowed','int','@if(Model != null) { foreach(var row in Model) { @{var row = unknown;}','}}',false],
 ['outside loop','int','@if(Model != null) { foreach(var row in Model) {}','}',false]
])test('typed dynamic URL uses only proven foreach scope: '+name,()=>{
 const s=fixture(`@model IEnumerable<RowModel>\n${prefix}<div class="row" data-href="/dock/result/@row.Id">Go</div>${suffix}<script src="/js/rows.js"></script>`,'result/{id}');
 s.set('Web/RowModel.cs',`public class RowModel{public ${property} Id{get;set;}}`);
 s.set('Web/wwwroot/js/rows.js',"$(document).on('click','.row',function(){var href=$(this).data('href');if(href){window.location.href=href;}});");
 const r=map(s,{...input,selector:'.row'});assert.equal(r.coreConfidence>=.9,high,name);
 assert.equal(ring(r,'ENDPOINT').confidence>=.9,high,name);
});

test('COV2D-04: model and route type proofs require current project or transitive ProjectReference',()=>{
 const s=fixture('@model Other.Feature\n@if(Model.Enabled) {<button id="go" onclick="fetch(\'/dock/result\')">Go</button>}');
 s.set('Other/Other.csproj',library);
 s.set('Other/Feature.cs','namespace Other;public class Feature{public bool Enabled{get;set;}public int Id{get;set;}}');
 let r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(ring(r,'UI').reasons.includes('MODEL_TYPE_UNRESOLVED'));
 s.set('Web/Web.csproj',withReference(project,'Bridge'));
 s.set('Bridge/Bridge.csproj',withReference(library,'Other'));
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Views/Dock/Index.cshtml','@model Other.Feature\n<a id="go" asp-action="Result" asp-route-id="@Model.Id">Go</a>');
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('"result"','"result/{id:int}"'));
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Web.csproj',project);
 assert.ok(map(s).coreConfidence<.9);
});

test('MED-5 objection: action-link normalization preserves ambient action across explicit controller change',()=>{
 const s=fixture('<a id="go" asp-controller="Other">Go</a>');
 s.set('Web/Controllers/OtherController.cs','using Microsoft.AspNetCore.Mvc;[Route("other")]public class OtherController:Controller{[HttpGet("index")]public object Index()=>Ok();}');
 const r=map(s);assert.ok(r.coreConfidence>=.9);assert.equal(ring(r,'ENDPOINT').route,'/other/index');
 s.set('Web/Controllers/OtherController.cs',s.get('Web/Controllers/OtherController.cs').replace('Index()=>','Missing()=>'));
 assert.ok(map(s).coreConfidence<.9);
 // Non-special ambient values still cannot cross controller/action identity.
 s.set('Web/Controllers/OtherController.cs','using Microsoft.AspNetCore.Mvc;[Route("other")]public class OtherController:Controller{[HttpGet("index/{id}")]public object Index()=>Ok();}');
 assert.ok(map(s).coreConfidence<.9);
});

test('MED-6: Html.BeginForm requires MVC5 or supported Core MVC project proof',()=>{
 const s=fixture('@using(Html.BeginForm("Save","Dock",FormMethod.Post,new {id="owner"})) {<button id="go">Save</button>}');
 assert.ok(map(s).coreConfidence>=.9);
 const mvc='<Project><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup><ItemGroup><Reference Include="System.Web.Mvc" /></ItemGroup></Project>';
 s.set('Web/Web.csproj',mvc);s.delete('Web/Program.cs');
 s.set('Web/Controllers/DockController.cs','using System.Web.Mvc;public class DockController:Controller{public object Index()=>View();[HttpPost]public object Save()=>null;}');
 s.set('Web/App_Start/RouteConfig.cs','using System.Web.Mvc;using System.Web.Routing;public class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Dock",action="Index",id=UrlParameter.Optional});}}');
 assert.ok(map(s).links.some(l=>l.reasons.includes('NATIVE_FORM_SUBMIT_HTML_BEGIN_FORM')));
 s.set('Web/Web.csproj',mvc.replace('<Reference Include="System.Web.Mvc" />',''));
 const r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(ring(r,'UI').reasons.includes('UNSUPPORTED_FRAMEWORK_HELPER'));
 assert.ok(!r.links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));
});

test('MED-7: builtin assembly names are case insensitive for ordered add/remove/readd',()=>{
 const s=fixture('<a id="go" asp-controller="Dock" asp-action="Result">Go</a>');
 s.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, MICROSOFT.ASPNETCORE.MVC.TAGHELPERS');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Views/_ViewImports.cshtml',s.get('Web/Views/_ViewImports.cshtml')+'\n@removeTagHelper *, microsoft.aspnetcore.mvc.taghelpers');
 assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/_ViewImports.cshtml',s.get('Web/Views/_ViewImports.cshtml')+'\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
 assert.ok(map(s).coreConfidence>=.9);
});

test('MED-8: antiforgery protection follows transitive source base-controller hierarchy',()=>{
 const s=fixture('<form method="post" asp-action="Save" asp-antiforgery="false"><button id="go">Go</button></form>');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Web.csproj',withReference(project,'Shared'));
 s.set('Shared/Shared.csproj',library.replace('</Project>','<ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>'));
 s.set('Shared/BaseController.cs','using Microsoft.AspNetCore.Mvc;namespace Shared;[ValidateAntiForgeryToken]public abstract class BaseController:Controller{}public abstract class MiddleController:BaseController{}');
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('DockController:Controller','DockController:Shared.MiddleController'));
 const r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(ring(r,'ENDPOINT').reasons.includes('ANTIFORGERY_TOKEN_UNVERIFIED'));
 s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replace('"false"','"true"'));
 const enabled=map(s);assert.ok(enabled.coreConfidence>=.9,JSON.stringify(enabled.links.filter(l=>l.confidence<.9)));
});
