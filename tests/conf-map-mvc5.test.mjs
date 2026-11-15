import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {prepareRazorScript,layoutSelection} from '../packages/multi-repo-workspace/src/confidence-scripts.js';
import {traceConfMap} from '../packages/cli/src/conf-map.js';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,dirname,resolve,relative,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {fixture,input,local} from './conf-map-mvc5-fixtures.mjs';
const run=s=>createConfidenceMapper(s,{semantic:true})(input);
const handlers=r=>r.links.filter(l=>l.kind==='HANDLER'&&l.file&&l.confidence>=.9);
test('MVC5 source bundle expression cannot replace a plain script include',()=>{
 const s=fixture();assert.equal(handlers(run(s)).length,0);
 s.set('Web/Views/Shared/_Layout.cshtml',s.get('Web/Views/Shared/_Layout.cshtml').replace('@Scripts.Render("~/bundles/dock")','<script src="~/Scripts/dock.js"></script>'));
 const r=run(s);assert.equal(handlers(r).length,1,JSON.stringify(r));
 assert.equal(handlers(r)[0].file,'Web/Scripts/dock.js');assert.equal(handlers(r)[0].line,1);
 assert.ok(!handlers(r)[0].reasons.includes('MVC5_BUNDLE_SOURCE_CHAIN'));
});
test('MVC5 bundle requires an explicit page to layout edge',()=>{
 const s=fixture();s.delete('Web/Views/_ViewStart.cshtml');assert.equal(handlers(run(s)).length,0);
 s.set('Web/Views/Dock/Index.cshtml','@{Layout=null;}<button id="go" type="button"></button>');assert.equal(handlers(run(s)).length,0);
});
test('commented, conditional and dynamically overridden Layout assignments do not activate scripts',()=>{
 assert.equal(layoutSelection(['@* @{Layout="_Layout";} *@']),null);
 assert.equal(layoutSelection(['@{Layout="_Layout";}','@{Layout=GetLayout();}']),null);
 assert.equal(layoutSelection(['@{if(flag){Layout="_Layout";}}']),null);
 assert.equal(layoutSelection(['@{Layout="_Layout";}','@if(flag){Layout=null;}']),null);
 assert.equal(layoutSelection(['@{ViewBag.Title="Layout = wrong;";Layout="_Layout";}']),'_Layout');
 const s=fixture();s.set('Web/Views/Dock/Index.cshtml','@{Layout=GetLayout();}<button id="go" type="button"></button>');assert.equal(handlers(run(s)).length,0);
});
test('MVC5 global registry mutations and nested project scripts stop the bundle chain',()=>{
 const mutated=fixture();mutated.set('Web/Global.asax.cs',mutated.get('Web/Global.asax.cs').replace('BundleConfig.RegisterBundles(BundleTable.Bundles);','BundleConfig.RegisterBundles(BundleTable.Bundles);BundleTable.Bundles.Clear();'));assert.equal(handlers(run(mutated)).length,0);
 const nested=fixture();nested.set('Web/Scripts/Nested.csproj','<Project/>');assert.equal(handlers(run(nested)).length,0);
 const variants=fixture();variants.set('Web/Scripts/dock.min.js',local.replace('ok','other'));assert.equal(handlers(run(variants)).length,0);
});
test('MVC5 bundle activation respects the plain markup boundary with imports and aliases',()=>{
 const s=fixture();s.set('Web/App_Start/BundleConfig.cs','using System.Web.Optimization;namespace Assets{'+s.get('Web/App_Start/BundleConfig.cs').replace('using System.Web.Optimization;','')+'}');
 assert.equal(handlers(run(s)).length,0);
 s.set('Web/Global.asax.cs','using Assets;'+s.get('Web/Global.asax.cs'));assert.equal(handlers(run(s)).length,0);
 s.set('Web/Alias.cs','using BundleConfig=Foreign.Configuration;');assert.equal(handlers(run(s)).length,0);
});
test('MVC5 MapRoute resolves literal URL, Html and Ajax targets without claiming missing references',()=>{
 for(const markup of ['<a id="go" href="@Url.Action("Result", "Dock")">go</a>','@using (Html.BeginForm("Save", "Dock", FormMethod.Post, new { id = "owner" }))\n{\n<button id="go" type="submit"></button>\n}','@using (Ajax.BeginForm("Save", "Dock", new AjaxOptions { HttpMethod = "POST", UpdateTargetId = "out" }, new { id = "owner" }))\n{\n<button id="go" type="submit"></button>\n}']){
  const s=fixture();s.set('Web/Web.csproj','<Project><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup><ItemGroup><Reference Include="System.Web.Mvc" /></ItemGroup></Project>');s.delete('Web/Program.cs');s.set('Web/Controller.cs','using System.Web.Mvc;public class DockController:Controller{public object Index()=>View();[HttpGet]public object Result()=>null;[HttpPost]public object Save()=>null;}');
  s.set('Web/App_Start/RouteConfig.cs','using System.Web.Mvc;using System.Web.Routing;public class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Dock",action="Index",id=UrlParameter.Optional});}}');
  s.set('Web/Views/Dock/Index.cshtml',markup);const r=run(s);assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&/Result|Save/.test(l.symbol)),JSON.stringify(r));assert.ok(r.coreConfidence<.9);
  s.set('Web/App_Start/RouteConfig.cs',s.get('Web/App_Start/RouteConfig.cs').replace('"{controller}/{action}/{id}"','UnknownRoute'));assert.ok(!run(s).links.some(l=>l.kind==='WEB_ACTION'&&/Result|Save/.test(l.symbol)));
 }
});
test('MVC5 bundle requires a direct unconditional application setup call',()=>{
 for(const body of ['', 'if(ready)BundleConfig.RegisterBundles(BundleTable.Bundles);','return;BundleConfig.RegisterBundles(BundleTable.Bundles);']){
  const s=fixture();s.set('Web/Global.asax.cs','using System.Web.Optimization;public class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){'+body+'}}');assert.equal(handlers(run(s)).length,0);
 }
});
test('MVC5 duplicate, mutable, wildcard and dynamic bundle declarations stop discovery',()=>{
 for(const replacement of ['"~/Scripts/*.js"','path','"~/Scripts/../Scripts/dock.js"']){
  const s=fixture();s.set('Web/App_Start/BundleConfig.cs',s.get('Web/App_Start/BundleConfig.cs').replace('"~/Scripts/dock.js"',replacement));assert.equal(handlers(run(s)).length,0);
 }
 for(const statement of ['bundles.Clear();','bundles.Add(new ScriptBundle("~/bundles/dock").Include("~/Scripts/dock.js"));']){
  const s=fixture();s.set('Web/App_Start/BundleConfig.cs',s.get('Web/App_Start/BundleConfig.cs').replace('));}}','));'+statement+'}}'));assert.equal(handlers(run(s)).length,0);
 }
});
test('MVC5 bundle cannot consume a foreign project script or framework lookalike',()=>{
 const s=fixture();s.delete('Web/Scripts/dock.js');s.set('Foreign/Foreign.csproj','<Project/>');s.set('Foreign/Scripts/dock.js',local);assert.equal(handlers(run(s)).length,0);
 for(const source of ['public class ScriptBundle{}','public class Scripts{public static object Render(string name)=>null;}']){
  const s=fixture();s.set('Web/Shadow.cs',source);assert.equal(handlers(run(s)).length,0);
 }
});
test('MVC5 section bundle stays unproven and direct includes require RenderSection',()=>{
 const s=fixture();s.set('Web/Views/Dock/Index.cshtml','<button id="go" type="button"></button>\n@section scripts { @Scripts.Render("~/bundles/dock") }');
 s.set('Web/Views/Shared/_Layout.cshtml','<script src="/lib/jquery.js"></script>@RenderBody()\n@RenderSection("scripts", required: false)');assert.equal(handlers(run(s)).length,0);
 s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replace('@Scripts.Render("~/bundles/dock")','<script src="~/Scripts/dock.js"></script>'));assert.equal(handlers(run(s)).length,1);
 for(const layout of ['@RenderBody()','@RenderBody()\n@* @RenderSection("scripts",false) *@','@RenderBody()\n@RenderSection("other",false)']){s.set('Web/Views/Shared/_Layout.cshtml',layout);assert.equal(handlers(run(s)).length,0);}
});
test('direct Scripts files in sections need RenderSection and preserve direct handlers',()=>{
 const s=fixture();s.set('Web/Views/Dock/Index.cshtml','<button id="go" type="button"></button>\n@section scripts { <script src="/lib/jquery.js"></script><script src="~/Scripts/dock.js"></script> }');
 s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody()\n@RenderSection("scripts",false)');assert.equal(handlers(run(s)).length,1);
 s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody()');assert.equal(handlers(run(s)).length,0);
});
test('inline ajax and post Url.Action strings retain literal helper routing and source lines',()=>{
 for(const effect of ["$.ajax({url:'@Url.Action(\"Result\", \"Dock\")',method:'GET'});","$.post('@Url.Action(\"Save\", \"Dock\")');"]){
  const s=fixture();s.set('Web/Views/Dock/Index.cshtml','<button id="go" type="button"></button><script src="/lib/jquery.js"></script>\n<script>\n$(document).on(\'click\',\'#go\',function(){'+effect+'});\n</script>');
  s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody()');const r=run(s);assert.equal(handlers(r).length,1,JSON.stringify(r));assert.equal(handlers(r)[0].line,3);
  assert.ok(r.links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&/Result|Save/.test(l.symbol)));
  s.set('Web/Shadow.cs','public class CustomUrl{public string Action(string a,string c)=>"/wrong";}');assert.ok(!run(s).links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));
 }
});
test('Razor script masking rejects arbitrary expressions and unquoted helpers',()=>{
 for(const text of ["$.post(@Url.Action(\"Save\",\"Dock\"));", "$.post('@Model.Destination');", "$.post('@Url.Action(\"Save\",\"Dock\")/suffix');"]){assert.equal(prepareRazorScript(text),null);}
 const s=fixture("$.post('@Url.Action(\"Save\",\"Dock\")');");assert.ok(!run(s).links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9),'external JS never evaluates Razor');
 const raw='@Url.Action("Save","Dock")',token='R0'.padEnd(raw.length,'_');assert.equal(prepareRazorScript("const collision='"+token+"';$.post('"+raw+"');"),null);
});
test('jQuery ajax method, URL, callback and transport mutations stop uncertain endpoints',()=>{
 const calls=[
  "$.ajax({url:'/Dock/Result',method:method});",
  "$.ajax({url:'/Dock/Result',type:'GET',method:'POST'});",
  "$.ajax({url:'/Dock/Result',url:'/wrong'});",
  "$.ajax({url:'/Dock/Result',beforeSend:function(){}});",
  "$.ajax({url:'/Dock/Result',dataType:'jsonp'});",
  "$.ajax({url:'/Dock/Result',dataType:format});",
  "$.ajax({url:'/Dock/Result',success:function(){fetch('/hidden');}});",
  "$.ajax({url:'/Dock/Result',success:externalCallback});",
  "$.ajaxSetup({type:'POST'});$.ajax({url:'/Dock/Result'});",
  "$.ajax=function(){};$.ajax({url:'/Dock/Result'});"
 ];
 for(const call of calls){const s=fixture("$(document).on('click','#go',function(){"+call+"});");assert.ok(!run(s).links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9),call);}
 const s=fixture("$(document).on('click','#go',function(){$.ajax({url:'/Dock/Result',type:'GET',success:function(data){alert('done');}});});");
 s.set('Web/Views/Shared/_Layout.cshtml',s.get('Web/Views/Shared/_Layout.cshtml').replace('@Scripts.Render("~/bundles/dock")','<script src="~/Scripts/dock.js"></script>'));assert.ok(run(s).links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));
});
test('Global.asax must select the application class that activates the bundle',()=>{
 for(const text of ['', '<%@ Application Inherits="OtherApplication" %>']){const s=fixture();s.set('Web/Global.asax',text);assert.equal(handlers(run(s)).length,0);}
});
test('CLI hashes Global.asax while bundle expressions stay unproven',()=>{
 const dir=mkdtempSync(join(tmpdir(),'trace-mvc5-')),repo=join(dir,'source'),cases=join(dir,'cases.json');
 try {
  for(const [file,text] of fixture()){const target=join(repo,file);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,text);}
  writeFileSync(cases,JSON.stringify([input]));
  const first=traceConfMap({repo,cases,out:join(dir,'first')});assert.ok(first.sourceFiles.some(f=>f.file==='Web/Global.asax'));
  assert.equal(handlers(JSON.parse(readFileSync(join(dir,'first',input.id+'.json'),'utf8'))).length,0);
  writeFileSync(join(repo,'Web/Global.asax'),'<%@ Application Inherits="Other" %>');
  const second=traceConfMap({repo,cases,out:join(dir,'second')});assert.notEqual(first.sourceSha256,second.sourceSha256);
  assert.equal(handlers(JSON.parse(readFileSync(join(dir,'second',input.id+'.json'),'utf8'))).length,0);
 } finally {
  const rel=relative(resolve(tmpdir()),resolve(dir));assert.ok(!isAbsolute(rel)&&!rel.startsWith('..')&&rel.startsWith('trace-mvc5-'));
  rmSync(dir,{recursive:true,force:true});
 }
});
