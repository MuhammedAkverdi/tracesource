import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {wcfBoundary} from '../packages/multi-repo-workspace/src/confidence-external-service.js';

function fixture({caller='using Decoy;', declaration='using Effects;', statement='Task.Run();', parameter=''}={}) {
  const runner=(ns,table)=>`using System.Data.SqlClient; namespace ${ns} {public class CustomRunner {public void Run(){using var c=new SqlConnection("fixture");c.Open();using var cmd=new SqlCommand("INSERT INTO ${table} (Id) VALUES (1)",c);cmd.ExecuteNonQuery();}}}`;
  return new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Web/Effects.cs',runner('Effects','tbl_declared')],
    ['Web/Decoy.cs',runner('Decoy','tbl_decoy')],
    ['Web/Controllers/HomeController.cs',`using Microsoft.AspNetCore.Mvc; ${caller} namespace Web.Controllers {[Route("Home")]public partial class HomeController:Controller {[HttpGet("")]public object Index()=>View();[HttpPost("Run")]public object Run(${parameter}){${statement}return Ok();}}}`],
    ['Web/Controllers/HomeController.Worker.cs',`${declaration} namespace Web.Controllers {public partial class HomeController {private CustomRunner Task=new CustomRunner();}}`],
    ['Web/Views/Home/Index.cshtml','<form action="/Home/Run" method="post"><button id="run" type="submit">Run</button></form>']
  ]);
}
const run=s=>createConfidenceMapper(s,{semantic:false})({id:'partial-scope',page:'/Home',selector:'#run',interaction:'click'});
const tables=r=>r.links.filter(l=>l.kind==='TABLE' && l.symbol).map(l=>l.symbol);

test('triage: partial field resolves in its declaration scope despite a caller homonym',()=>{
  const r=run(fixture());
  assert.deepEqual(tables(r),['tbl_declared']);
  assert.ok(r.links.filter(l=>l.kind==='TABLE').every(l=>l.confidence<.9),'unproven SQL effects retain their cap');
});
test('triage: missing declaration import cannot borrow the caller import',()=>{
  const r=run(fixture({caller:'using Effects;',declaration:''}));
  assert.deepEqual(tables(r),[]);
  assert.ok(r.links.some(l=>l.kind==='UNRESOLVED'));
  assert.ok(r.chainConfidence<.9);
});
test('triage: ambiguous partial field type cannot select either body',()=>{
  const r=run(fixture({declaration:'using Effects; using Decoy;'}));
  assert.deepEqual(tables(r),[]);
  assert.ok(r.links.some(l=>l.kind==='UNRESOLVED'));
});
test('triage: unresolved partial field cannot become a same-spelled static receiver',()=>{
  const s=fixture({caller:'using Effects;',declaration:''});
  s.set('Web/StaticDecoy.cs','using System.Data.SqlClient; namespace Web.Controllers {public static class Task {public static void Run(){using var c=new SqlConnection("fixture");c.Open();using var cmd=new SqlCommand("INSERT INTO tbl_wrong_static (Id) VALUES (1)",c);cmd.ExecuteNonQuery();}}}');
  const r=run(s);assert.deepEqual(tables(r),[]);assert.ok(r.links.some(l=>l.kind==='UNRESOLVED'));
});
test('triage: a parameter shadows an unqualified partial field',()=>{
  const r=run(fixture({parameter:'CustomRunner Task'}));
  assert.deepEqual(tables(r),['tbl_decoy']);
  assert.ok(r.chainConfidence<.9);
});
test('triage: catalog retains declaration ownership before merging partial fields',()=>{
  const c=buildConfidenceCatalog(fixture(),{semantic:false});
  const parts=c.types.filter(t=>t.qualifiedName==='Web.Controllers.HomeController');
  assert.equal(parts.length,2);
  assert.equal(Object.hasOwn(parts.find(t=>t.file.endsWith('HomeController.cs')).declaredFields,'Task'),false);
  assert.equal(Object.hasOwn(parts.find(t=>t.file.endsWith('HomeController.Worker.cs')).declaredFields,'Task'),true);
  assert.ok(parts.every(t=>Object.hasOwn(t.fields,'Task')));
});

test('triage: incomplete synthetic types cannot certify WCF or throw',()=>{
  for(const receiver of ['store','base.Channel'])
    assert.equal(wcfBoundary({type:{},method:{}},{receiver},{}),false);
  assert.equal(wcfBoundary({type:{minimalApi:true,aliases:[]},method:{}},{receiver:'base.Channel'},{}),false);
});

for(const [name,script,confidence] of [
  // COV17 R14 kaniti: tek literal confirm + ayni POST/Run hedefi yukselir;
  // prompt ve kanitlanmamis/yeniden atanmis kosullar eski tavanlarini korur.
  ['direct confirm',"if(confirm('Continue?'))$.post('/Home/Run');",.96],
  ['saved prompt',"const answer=prompt('Value:');if(answer)$.post('/Home/Run');",.65],
  ['unknown condition',"if(flag)$.post('/Home/Run');",.45],
  ['unrelated confirm',"confirm('Continue?');if(flag)$.post('/Home/Run');",.45],
  ['reassigned input',"let answer=prompt('Value:');answer=flag;if(answer)$.post('/Home/Run');",.45],
])test('triage: conditional HTTP distinguishes '+name,()=>{
  const s=fixture({statement:''});
  s.set('Web/Views/Home/Index.cshtml','<button id="run" type="button">Run</button><script src="/lib/jquery.js"></script><script src="/app.js"></script>');
  s.set('Web/wwwroot/lib/jquery.js','');
  s.set('Web/wwwroot/app.js',`$(document).on('click','#run',function(){${script}});`);
  const r=run(s), endpoint=r.links.find(l=>l.kind==='ENDPOINT');
  assert.equal(endpoint?.symbol,'POST /Home/Run');
  assert.equal(endpoint.confidence,confidence);
  if(confidence>=.9){
    assert.ok(r.chainConfidence>=.9);
    const target=r.links.find(l=>l.kind==='WEB_ACTION');
    assert.equal(target?.file,'Web/Controllers/HomeController.cs');
    assert.equal(target?.symbol,'HomeController.Run()');
    assert.ok(target?.confidence>=.9);
    assert.ok(endpoint.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'));
    assert.ok(!endpoint.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL'));
  }else assert.ok(r.chainConfidence<.9);
  assert.equal(endpoint.reasons.includes('CONDITIONAL_HTTP_EFFECT_UNVERIFIED'),confidence===.45);
});

for(const [name,script,high] of [
  ['inline callback', 'const btn=$("#run");btn.on("click",function(){btn.hide();});',true],
  ['named lexical callback', 'const btn=$("#run");function fn(){btn.hide();}btn.on("click",fn);',true],
  ['shadowed callback parameter', 'const btn=$("#run");btn.on("click",function(btn){btn.hide();});',false],
  ['mutated receiver method', 'const btn=$("#run");btn.hide=other;btn.on("click",function(){btn.hide();});',false],
])test('triage: cached library receiver '+name,()=>{
  const s=fixture({statement:''});
  s.set('Web/Views/Home/Index.cshtml','<button id="run" type="button">Run</button><script src="/lib/jquery.js"></script><script src="/app.js"></script>');
  s.set('Web/wwwroot/lib/jquery.js','');s.set('Web/wwwroot/app.js',script);
  const r=run(s);assert.equal(r.chainConfidence>=.9,high,JSON.stringify(r.links));
});

for(const [name,registration,high] of [
  ['preceding literal const','const string pattern="{area:exists}/{controller=Harbor}/{action=Index}/{id?}";app.MapControllerRoute("areas",pattern);',true],
  ['mutable pattern','string pattern="{area:exists}/{controller=Harbor}/{action=Index}/{id?}";app.MapControllerRoute("areas",pattern);',false],
  ['late const','app.MapControllerRoute("areas",pattern);const string pattern="{area:exists}/{controller=Harbor}/{action=Index}/{id?}";',false],
  ['written const','const string pattern="{area:exists}/{controller=Harbor}/{action=Index}/{id?}";pattern="changed";app.MapControllerRoute("areas",pattern);',false],
  ['duplicate declaration','const string pattern="{area:exists}/{controller=Harbor}/{action=Index}/{id?}";const string pattern="other";app.MapControllerRoute("areas",pattern);',false],
])test('triage: conventional route '+name,()=>{
  const s=new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Web/Program.cs',`using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();${registration}`],
    ['Web/Controller.cs','using Microsoft.AspNetCore.Mvc;[Area("Ops")]public class HarborController:Controller{public object Index()=>View();}'],
    ['Web/Areas/Ops/Views/Harbor/Index.cshtml','<button id="go" onclick="alert(1)">Go</button>'],
  ]);
  const r=createConfidenceMapper(s,{semantic:true})({id:'const-route',page:'/Ops',selector:'#go',interaction:'click'});
  assert.equal(r.coreConfidence>=.9,high,JSON.stringify(r.links));
});

for(const [name,credentials,change,prefix,high,blocked] of [
  ['literal credential-free request',false,s=>s,'',true,false],
  ['credentialed wildcard blocked',true,s=>s,'',false,true],
  ['shadowed constructor',false,s=>s,'function XMLHttpRequest(){}',false,false],
  ['overwritten instance send',false,s=>s.replace('xhr.send();','xhr.send=other;xhr.send();'),'',false,false],
  ['missing send',false,s=>s.replace('xhr.send();',''),'',false,false],
  ['conditional send',false,s=>s.replace('xhr.send();','if(flag)xhr.send();'),'',false,false],
  ['overwritten prototype',false,s=>s,'XMLHttpRequest.prototype.send=other;',false,false],
  ['overwritten window prototype',false,s=>s,'window.XMLHttpRequest.prototype.send=other;',false,false],
  ['overwritten globalThis prototype',false,s=>s,'globalThis.XMLHttpRequest.prototype.send=other;',false,false],
  ['overwritten self prototype',false,s=>s,'self.XMLHttpRequest.prototype.send=other;',false,false],
  ['overwritten indexed constructor',false,s=>s,'window["XMLHttpRequest"]=other;',false,false],
  ['unknown indexed global write',false,s=>s,'globalThis[unknown]=other;',false,false],
])test('triage: XHR recipe '+name,()=>{
  const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
  const launch=url=>JSON.stringify({profiles:{App:{commandName:'Project',applicationUrl:url}}});
  const script=change(`var xhr=new XMLHttpRequest();xhr.open("POST","http://localhost:5001/api/data");xhr.withCredentials=${credentials};xhr.setRequestHeader("Content-Type","application/json");xhr.send();`);
  const s=new Map([
    ['Web/Web.csproj',project],['Api/Api.csproj',project],
    ['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();app.Run();'],
    ['Web/Properties/launchSettings.json',launch('http://localhost:5000')],
    ['Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{public object Index()=>View();}'],
    ['Web/Views/Home/Index.cshtml',`<button id="go">Go</button><script>${prefix}document.getElementById("go").addEventListener("click",function(){${script}});</script>`],
    ['Api/Properties/launchSettings.json',launch('http://localhost:5001')],
    ['Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddCors(o=>o.AddDefaultPolicy(p=>p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));var app=builder.Build();app.UseRouting();app.UseCors();app.MapControllers();app.Run();'],
    ['Api/DataController.cs','using Microsoft.AspNetCore.Mvc;public class DataController:ControllerBase{[HttpPost("api/data")]public object Send()=>Ok();}'],
  ]);
  const r=createConfidenceMapper(s)({id:'xhr-recipe',page:'/Home/Index',selector:'#go',interaction:'click'});
  assert.equal(r.links.some(l=>l.kind==='API_ACTION'&&l.file==='Api/DataController.cs'&&l.symbol==='DataController.Send()'&&l.confidence>=.9),high,JSON.stringify(r.links));
  if(blocked)assert.ok(r.links.some(l=>l.reasons.includes('CORS_CREDENTIALS_WILDCARD_ORIGIN')));
});
