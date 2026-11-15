import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { projectInteractions } from '../packages/cli/src/conf-map.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),'cov73-')), repo=join(base,'repo'), sources=new Map();
  const put=(file,text)=>{const full=join(repo,file);mkdirSync(dirname(full),{recursive:true});writeFileSync(full,text);sources.set(file,text);};
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  put('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  put('Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();');
  put('Web/OrdersController.cs','using Microsoft.AspNetCore.Mvc; [Route("orders")] public class OrdersController:Controller { [HttpGet("")] public IActionResult Index()=>View(); [HttpGet("done")] public IActionResult Done()=>Ok(); [HttpPost("save")] public IActionResult Save()=>Ok(); }');
  return {base,repo,put,sources};
}
const quiet=()=>{};
const discover=f=>discoverTraceMap({repo:f.repo,progress:quiet});
function sourceCase(file,line=1,selector='#go') { return {id:'case1',page:'',selector,interaction:'click',source:{file,line}}; }

test('cov73 S1: unknown page retains a local handler despite duplicate selectors in other files',t=>{
  const f=fixture(t);
  f.put('Web/Views/Shared/One.cshtml','\n<button id="go" onclick="alert(\'ok\')">Go</button>');
  f.put('Web/Views/Shared/Two.cshtml','<button id="go" onclick="alert(\'other\')">Go</button>');
  const mapper=createConfidenceMapper(f.sources), input=sourceCase('Web/Views/Shared/One.cshtml',2);
  const r=mapper(input);
  assert.ok(r.links.some(l=>l.kind==='UI'&&l.file===input.source.file&&l.line===2));
  assert.ok(r.links.some(l=>l.kind==='HANDLER'&&l.file===input.source.file));
  assert.ok(r.chainConfidence<=.65);
  assert.deepEqual(mapper(input),r);
  for(const source of [{file:'Web/Views/Shared/Missing.cshtml',line:2},{...input.source,line:1}]) {
    const failed=mapper({...input,source});
    assert.ok(failed.links.some(l=>l.reasons.includes('UI_UNRESOLVED')));
    assert.ok(!failed.links.some(l=>l.kind==='HANDLER'));
  }
  f.sources.set('Web/Views/Orders/Index.cshtml','<button id="go" onclick="alert(\'index\')">Go</button>');
  const conflicting=createConfidenceMapper(f.sources)({...input,page:'/orders'});
  assert.ok(conflicting.links.some(l=>l.reasons.includes('UI_UNRESOLVED')));
  assert.ok(!conflicting.links.some(l=>l.kind==='HANDLER'));
  const file='Web/Views/Orders/Index.cshtml';
  f.sources.set(file,'<button id="go"></button>\n<button id="go"></button>');
  const duplicate=createConfidenceMapper(f.sources)({...input,page:'/orders',source:{file,line:1}});
  assert.ok(duplicate.links.some(l=>l.reasons.includes('UI_AMBIGUOUS')));
  assert.ok(duplicate.chainConfidence<.9);
});

test('cov73 S1: source-known absolute form continues to the backend; UI remains capped',t=>{
  const f=fixture(t);
  f.put('Web/Views/Shared/Save.cshtml','<form method="post" action="/orders/save"><button id="go">Save</button></form>');
  const r=createConfidenceMapper(f.sources)(sourceCase('Web/Views/Shared/Save.cshtml'));
  assert.ok(r.links.some(l=>l.kind==='FORM'&&l.confidence>=.9));
  assert.ok(r.links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9&&!l.reasons.includes('PAGE_SCOPE_UNRESOLVED')));
  assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.file==='Web/OrdersController.cs'));
  assert.ok(r.chainConfidence<=.65);
});

for(const form of ['<form method="post">','<form method="post" asp-controller="Orders">']) test('cov73 S1 negative: shared view without explicit action: '+form,t=>{
  const f=fixture(t);
  f.put('Web/Views/Shared/Common.cshtml',form+'<button id="go">Save</button></form>');
  f.put('Web/OtherController.cs','[Route("other")] public class OtherController:Controller { [HttpGet("one")] public object One()=>View("~/Views/Shared/Common.cshtml"); [HttpGet("two")] public object Two()=>View("~/Views/Shared/Common.cshtml"); }');
  const r=createConfidenceMapper(f.sources)(sourceCase('Web/Views/Shared/Common.cshtml'));
  assert.ok(r.chainConfidence<=.65);
  assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9));
});

test('cov73 S1: real run sends every unknown candidate and keeps motor links in reports',t=>{
  const f=fixture(t);
  f.put('Web/Views/Shared/Local.cshtml','<button id="go" onclick="alert(\'ok\')">Go</button>');
  const stages=[],out=join(f.base,'out');
  const summary=runTraceMap({repo:f.repo,out,progress:code=>stages.push(code)});
  assert.equal(summary.total,1);assert.equal(summary.pageUnknown,1);assert.equal(summary.highConfidence,0);
  assert.ok(stages.some(s=>s.startsWith('Zincir analizi')));
  const [c]=JSON.parse(readFileSync(join(out,'zincirler.json'))).cases;
  assert.ok(c.links.some(l=>l.kind==='HANDLER'));
  assert.ok(c.links.some(l=>l.kind==='UI'&&l.confidence<=.65&&l.reasons.includes('PAGE_UNKNOWN')));
  assert.equal(summary.wrongConfirmed,0);
});

test('cov73 S1: source input is allowlisted; invalid locations and empty-page old inputs fail closed',()=>{
  const c=sourceCase('Web/Views/Shared/Local.cshtml');
  assert.deepEqual(projectInteractions([{...c,expected:'ignored',source:{...c.source,expected:'ignored'}}]),[c]);
  for(const file of ['../local.cshtml','C:/local.cshtml','/local.cshtml','Web\\local.cshtml','Web//local.cshtml','Web/code.cs']) assert.throws(()=>projectInteractions([{...c,source:{file,line:1}}]),/INPUT_INVALID/);
  assert.throws(()=>projectInteractions([{...c,source:undefined}]),/INPUT_INVALID/);
});

test('cov73 S1 negative: an HTTP selector cannot bypass unknown-page UI evidence at the root route',t=>{
  const f=fixture(t);
  f.put('Web/OrdersController.cs','using Microsoft.AspNetCore.Mvc; [Route("/")] public class OrdersController:Controller { [HttpGet] public IActionResult Index()=>Ok(); }');
  f.put('Web/Views/Shared/Local.cshtml','<button id="go">Go</button>');
  const mapper=createConfidenceMapper(f.sources,{semantic:true});
  const input=sourceCase('Web/Views/Shared/Local.cshtml',1,'GET /');
  const r=mapper(input);
  assert.ok(r.chainConfidence<=.65);
  assert.ok(r.links.some(l=>l.kind==='UI'&&l.reasons.includes('UI_UNRESOLVED')));
  assert.ok(!r.links.some(l=>l.kind==='ENDPOINT'));
  const {source,...http}=input;
  assert.ok(mapper({...http,page:'/'}).chainConfidence>=.9,'Existing explicit HTTP entries retain their proof');
});

test('cov73 S2: fixed MapControllerRoute defaults bind only the named controller/action and View("X")',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapControllerRoute(name: "fixed", pattern: "signin", defaults: new { controller = "Account", action = "Enter" });');
  f.put('Web/AccountController.cs','public class AccountController:Controller { public object Enter()=>View("Login"); public object Other()=>View(); }');
  f.put('Web/Views/Account/Login.cshtml','<button id="login"></button>');
  f.put('Web/Views/Account/Other.cshtml','<button id="other"></button>');
  const cases=discover(f).cases;
  assert.equal(cases.find(c=>c.selector==='#login').page,'/signin');
  assert.equal(cases.find(c=>c.selector==='#other').page,'');
  assert.deepEqual(discover(f).cases,cases);
});

test('cov73 S2: constant interpolated pattern and area routes are supported',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapAreaControllerRoute(name:"ops",areaName:"Ops",pattern:$"Ops/{{controller=Desk}}/{{action=Start}}/{{id?}}");');
  f.put('Web/DeskController.cs','[Area("Ops")] public class DeskController:Controller { public object Start()=>View(); }');
  f.put('Web/Areas/Ops/Views/Desk/Start.cshtml','<button id="go"></button>');
  assert.equal(discover(f).cases[0].page,'/Ops/Desk/Start');
});

test('cov73 S2 negative: two routes to one action remain PAGE_AMBIGUOUS',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapControllerRoute(name:"one",pattern:"one",defaults:new {controller="Orders",action="Index"});app.MapControllerRoute(name:"two",pattern:"two",defaults:new {controller="Orders",action="Index"});');
  f.put('Web/OrdersController.cs','public class OrdersController:Controller { public object Index()=>View(); }');
  f.put('Web/Views/Orders/Index.cshtml','<button id="go" onclick="alert(\'ok\')"></button>');
  const c=discover(f).cases[0];assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_AMBIGUOUS'));
  const out=join(f.base,'out');assert.equal(runTraceMap({repo:f.repo,out,progress:quiet}).highConfidence,0);
});

for(const pattern of ['"{slug}"','$"{lang}/login"','genericPattern','"fixed" + suffix']) test('cov73 S2 negative: dynamic route '+pattern,t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapControllerRoute(name:"dynamic",pattern:'+pattern+',defaults:new {controller="Orders",action="Index"});');
  f.put('Web/OrdersController.cs','public class OrdersController:Controller { public object Index()=>View(); }');
  f.put('Web/Views/Orders/Index.cshtml','<button id="go"></button>');
  const c=discover(f).cases[0];assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_DYNAMIC'));
});

test('cov73 S2 negative: custom view locations, themes and plugin views never invent URLs',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapDefaultControllerRoute(); class Custom : IViewLocationExpander {}');
  for(const file of ['Views/Orders/Index.cshtml','Themes/Blue/Views/Orders/Index.cshtml','Plugins/Pay/Views/Configure.cshtml']) f.put('Web/'+file,'<button id="go"></button>');
  const cases=discover(f).cases;assert.equal(cases.length,3);
  assert.ok(cases.every(c=>!c.page&&c.flags.includes('PAGE_VIEW_LOCATION_UNVERIFIED')));
});

test('cov73 S2 negative: commented mappings and string contents cannot register routes',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','// app.MapDefaultControllerRoute();\nvar text="IViewLocationExpander";');
  f.put('Web/OrdersController.cs','public class OrdersController:Controller { public object Index()=>View(); }');
  f.put('Web/Views/Orders/Index.cshtml','<button id="go"></button>');
  const c=discover(f).cases[0];assert.equal(c.page,'');assert.ok(!c.flags.includes('PAGE_VIEW_LOCATION_UNVERIFIED'));
});

test('cov73 S2 negative: a literal pattern without controller/action defaults does not bind every view',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapControllerRoute(name:"x",pattern:"fixed");');
  f.put('Web/PlainController.cs','public class PlainController:Controller { public object Index()=>View(); }');
  f.put('Web/Views/Plain/Index.cshtml','<button id="go"></button>');
  assert.equal(discover(f).cases[0].page,'');
});

test('cov73 S2: view location extensions follow project references and keep unrelated projects isolated',t=>{
  const f=fixture(t);
  f.put('Library/Library.csproj','<Project/>');
  f.put('Library/Custom.cs','class Custom : IViewLocationExpander {}');
  f.put('Web/Views/Orders/Index.cshtml','<button id="go"></button>');
  assert.equal(discover(f).cases[0].page,'/orders');
  f.put('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><ProjectReference Include="../Library/Library.csproj" /></ItemGroup></Project>');
  const c=discover(f).cases[0];assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_VIEW_LOCATION_UNVERIFIED'));
});

test('cov73 S2: bare HttpGet preserves conventional routing and positional defaults remain scoped',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapControllerRoute("fixed","signin",new {controller="Plain",action="Index"});');
  f.put('Web/PlainController.cs','public class PlainController:Controller { [HttpGet] public object Index()=>View(); public object Other()=>View(); }');
  f.put('Web/Views/Plain/Index.cshtml','<button id="go"></button>');
  assert.equal(discover(f).cases[0].page,'/signin');
  f.put('Web/Program.cs','app.MapControllerRoute("default","{controller=Home}/{action=Index}/{id?}");');
  assert.equal(discover(f).cases[0].page,'/Plain/Index');
});

test('cov73 S2 negative: a static alias cannot hide a second dynamic page route',t=>{
  const f=fixture(t);
  f.put('Web/Program.cs','app.MapControllerRoute("fixed","home",new {controller="Plain",action="Index"});app.MapControllerRoute("slug","{slug}",new {controller="Plain",action="Index"});');
  f.put('Web/PlainController.cs','public class PlainController:Controller { public object Index()=>View(); }');
  f.put('Web/Views/Plain/Index.cshtml','<button id="go"></button>');
  const c=discover(f).cases[0];assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_DYNAMIC'));assert.ok(c.flags.includes('PAGE_AMBIGUOUS'));
});
