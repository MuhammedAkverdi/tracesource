import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

test('MVC5 child action preserves conditional partial ancestry for handler scripts',()=>{
 const s=fixture();
 s.set('Web/Views/Dock/Index.cshtml','<button id="go" onclick="send()">Go</button>@Html.Partial("_Child")');
 s.set('Web/Views/Dock/_Child.cshtml','@Html.Action("Badge", "Dock")');
 s.set('Web/Views/Dock/_Badge.cshtml','<script>function send(){fetch("/Dock/Done");}</script>');
 assert.ok(map(s,'#go','click').links.some(l=>l.kind==='HANDLER'&&l.confidence>=.9));
 s.set('Web/Views/Dock/Index.cshtml','<button id="go" onclick="send()">Go</button>@if(Model.Enabled){@Html.Partial("_Child")}');
 const result=map(s,'#go','click');
 assert.ok(result.coreConfidence<.9);
 assert.ok(result.links.some(l=>l.reasons.includes('SCRIPT_MARKUP_CONDITIONAL')));
});

test('MVC5 child action preserves rendered UI presence through a conditional partial',()=>{
 const s=fixture();
 s.set('Web/Views/Dock/Index.cshtml','@if(Model.Enabled){@Html.Partial("_Child")}<script>function send(){fetch("/Dock/Done");}</script>');
 s.set('Web/Views/Dock/_Child.cshtml','@Html.Action("Badge", "Dock")');
 s.set('Web/Views/Dock/_Badge.cshtml','<button id="go" onclick="send()">Go</button>');
 const result=map(s,'#go','click');
 assert.ok(result.links.some(l=>l.kind==='UI'&&l.confidence>=.9));
 assert.ok(result.links.some(l=>l.kind==='HANDLER'&&l.confidence>=.9));
});
function fixture(helper='@Html.Action("Badge", "Dock")') {
 return new Map([
  ['Web/Web.csproj','<Project><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup></Project>'],
  ['Web/Global.asax','<%@ Application Language="C#" Inherits="App" %>'],
  ['Web/Global.asax.cs','using System.Web.Mvc;using System.Web.Routing;class App:System.Web.HttpApplication {protected void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
  ['Web/RouteConfig.cs','using System.Web.Mvc;using System.Web.Routing;class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute(name:"Default",url:"{controller}/{action}/{id}",defaults:new{controller="Dock",action="Index",id=UrlParameter.Optional});}}'],
  ['Web/Controllers/DockController.cs','using System.Web.Mvc;public class DockController:Controller{public object Index()=>View();[ChildActionOnly]public object Badge()=>PartialView("_Badge");public object Done()=>null;}'],
  ['Web/Views/Dock/Index.cshtml',helper],
  ['Web/Views/Dock/_Badge.cshtml','<a id="go" href="/Dock/Done">Go</a>']
 ]);
}
const map=(s,selector,interaction='render')=>createConfidenceMapper(s,{semantic:true})({id:'child',page:'/Dock',selector,interaction});
for(const helper of ['@Html.Action("Badge", "Dock")','@Html.Action("Badge", new { controller="Dock" })','@Html.Action("Badge")','@Html.RenderAction("Badge", "Dock")','Html.RenderAction("Badge", "Dock")'])test('MVC5 child action literal source chain: '+helper,()=>{
 const s=fixture(helper.startsWith('@')?helper:'@{ '+helper+'; }');const result=map(s,helper);
 assert.ok(result.coreConfidence>=.9,JSON.stringify(result));assert.ok(result.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol.startsWith('DockController.Badge')));
 assert.ok(!result.links.some(l=>l.kind==='ENDPOINT'));
 const element=map(s,'#go','click');
 assert.ok(element.links.some(l=>l.kind==='UI'&&l.file.endsWith('_Badge.cshtml')));
});
for(const [label,change] of [
 ['dynamic action',s=>s.set('Web/Views/Dock/Index.cshtml','@Html.Action(Model.Action, "Dock")')],
 ['dynamic controller',s=>s.set('Web/Views/Dock/Index.cshtml','@Html.Action("Badge", new {controller=Model.Controller})')],
 ['wrong area',s=>s.set('Web/Views/Dock/Index.cshtml','@Html.Action("Badge", "Dock",new{area="Other"})')],
 ['overloaded target',s=>s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('public object Done','public object Badge(int id)=>PartialView("_Badge");public object Done'))],
 ['helper shadow',s=>s.set('Web/Views/_ViewImports.cshtml','@inject Custom Html')],
 ['comment',s=>s.set('Web/Views/Dock/Index.cshtml','@* @Html.Action("Badge", "Dock") *@')],
 ['conditional render',s=>s.set('Web/Views/Dock/Index.cshtml','@if(Model.Show){ @Html.Action("Badge", "Dock") }')],
 ['Core host',s=>s.set('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>')],
 ['custom controller factory',s=>s.set('Web/Factory.cs','class CustomFactory:System.Web.Mvc.IControllerFactory{}')],
 ['escaped Razor helper',s=>s.set('Web/Views/Dock/Index.cshtml','@@Html.Action("Badge", "Dock")')],
 ['plain render text',s=>s.set('Web/Views/Dock/Index.cshtml','Html.RenderAction("Badge", "Dock")')],
 ['raw string helper',s=>s.set('Web/Views/Dock/Index.cshtml','@{ var text="""@Html.Action("Badge", "Dock")"""; }')],
 ['inactive render delegate',s=>s.set('Web/Views/Dock/Index.cshtml','@{ System.Action callback=()=>Html.RenderAction("Badge", "Dock"); }')],
 ['wrong application identity',s=>s.set('Web/Global.asax','<%@ Application Inherits="Other" %>')],
 ['source action attribute lookalike',s=>s.set('Web/Fake.cs','public class ChildActionOnlyAttribute:System.Attribute{}')],
 ['global controller alias',s=>s.set('Web/GlobalUsing.cs','global using Controller=OtherController;public class OtherController{}')],
 ['startup framework field shadow',s=>s.set('Web/Global.asax.cs',s.get('Web/Global.asax.cs').replace('protected void Application_Start','private object RouteTable;protected void Application_Start'))],
 ['internal controller',s=>s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('public class DockController','internal class DockController'))],
 ['constructor activation unavailable',s=>s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('public object Index','public DockController(int value){}public object Index'))],
 ['open generic controller',s=>s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('class DockController:','class DockController<T>:'))],
 ['static controller',s=>s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('public class DockController','public static class DockController'))],
 ['primary constructor controller',s=>s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs').replace('class DockController:','class DockController(int value):'))],
])test('MVC5 child action fail closed: '+label,()=>{const s=fixture();change(s);
 const mapper=createConfidenceMapper(s,{semantic:true});
 for(const selector of ['@Html.Action("Badge", "Dock")','Html.RenderAction("Badge", "Dock")']){
  const result=mapper({id:'negative',page:'/Dock',selector,interaction:'render'});assert.ok(result.coreConfidence<.9,JSON.stringify(result));
 }
});
test('MVC5 child action normal method and registered explicit area resolve rendered partials',()=>{
 const helper='@Html.Action("Badge", "Panel", new { area="Admin" })',s=fixture(helper);
 s.set('Web/Global.asax.cs',s.get('Web/Global.asax.cs').replace('RouteConfig.RegisterRoutes','AreaRegistration.RegisterAllAreas();RouteConfig.RegisterRoutes'));
 s.set('Web/Areas/Admin/AdminAreaRegistration.cs','using System.Web.Mvc;public class AdminAreaRegistration:AreaRegistration{public override string AreaName=>"Admin";public override void RegisterArea(AreaRegistrationContext context){context.MapRoute("Admin_default","Admin/{controller}/{action}/{id}",new{action="Index",id=UrlParameter.Optional});}}');
 s.set('Web/Areas/Admin/Controllers/PanelController.cs','using System.Web.Mvc;public class PanelController:Controller{public object Badge()=>PartialView("_Badge");}');
 s.set('Web/Areas/Admin/Views/Panel/_Badge.cshtml','<button id="area-child"></button>');
 const result=map(s,helper);assert.ok(result.coreConfidence>=.9,JSON.stringify(result));
 assert.ok(map(s,'#area-child','click').links.some(l=>l.kind==='UI'&&l.file?.includes('Areas/Admin/Views/Panel')));
 s.delete('Web/Areas/Admin/AdminAreaRegistration.cs');assert.ok(map(s,helper).coreConfidence<.9);
});
test('MVC5 literal helper selector may omit source route payload only when the invocation remains unique',()=>{
 const selector='@Html.Action("Badge", "Dock")',source='@Html.Action("Badge", "Dock", new {id=Model.Id})',s=fixture(source);
 const result=map(s,selector);assert.ok(result.coreConfidence>=.9,JSON.stringify(result));
 s.set('Web/Views/Dock/Index.cshtml',source+'\n'+source.replace('Model.Id','Model.Other'));
 assert.ok(map(s,selector).coreConfidence<.9);
});
test('MVC5 child scope accepts bounded disjoint WebApi startup and rejects custom callback effects',()=>{
 const helper='@Html.Action("Badge", "Dock")',s=fixture(helper);
 s.set('Web/Global.asax.cs','using System.Web.Http;'+s.get('Web/Global.asax.cs').replace('RouteConfig.RegisterRoutes','GlobalConfiguration.Configure(ApiConfig.Register);RouteConfig.RegisterRoutes'));
 s.set('Web/ApiConfig.cs','using System.Web.Http;static class ApiConfig{public static void Register(HttpConfiguration config){config.MapHttpAttributeRoutes();config.Routes.MapHttpRoute("DefaultApi","api/{controller}/{id}",new{id=RouteParameter.Optional});}}');
 assert.ok(map(s,helper).coreConfidence>=.9);
 s.set('Web/ApiConfig.cs',s.get('Web/ApiConfig.cs').replace('config.MapHttpAttributeRoutes();','Mutate();config.MapHttpAttributeRoutes();'));
 assert.ok(map(s,helper).coreConfidence<.9);
});
