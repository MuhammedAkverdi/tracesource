import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createConfidenceMapper,disambiguateByPrecedence} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {conventionalActions} from '../packages/multi-repo-workspace/src/confidence-conventions.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'cov7b',page:'/dock',selector:'#go',interaction:'click'};
function fixture(script='',markup='<button id="go" type="button">Go</button><div id="panel"></div>') {
 return new Map([
  ['Web/Web.csproj',project],
  ['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();app.Run();'],
  ['Web/DockController.cs','using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public IActionResult Index()=>View();[HttpGet("result")]public IActionResult Result()=>Ok();}'],
  ['Web/Views/Dock/Index.cshtml',markup+'<script src="/lib/jquery.js"></script><script>'+script+'</script>'],
  ['Web/wwwroot/lib/jquery.js','']
 ]);
}
const map=(sources,i=input)=>createConfidenceMapper(sources,{semantic:true})(i);
const high=r=>assert.ok(r.chainConfidence>=.9,JSON.stringify(r.links.map(l=>[l.kind,l.confidence,l.reasons])));
const low=r=>assert.ok(r.chainConfidence<.9,JSON.stringify(r.links.map(l=>[l.kind,l.confidence,l.reasons])));
const body='function fn(){fetch("/dock/result");}';

const readyReceivers=`document.addEventListener('DOMContentLoaded', function() {
 var temizleBtn = document.getElementById('btn-filtre-temizle');
 if (temizleBtn) {
  temizleBtn.addEventListener('click', function() {
   var inputs = document.querySelectorAll('#sayac-filtre-paneli input');
   inputs.forEach(function(input) { input.value = ''; });
  });
 }
 var hesaplaBtn = document.getElementById('btn-tuketim-hesapla');
 if (hesaplaBtn) {
  hesaplaBtn.addEventListener('click', function() {
   var kwh = parseFloat(document.getElementById('tuketim-kwh').value) || 0;
   var sonuc = kwh * 2.25;
   document.getElementById('tuketim-sonuc').innerText = sonuc.toFixed(2) + ' TL';
  });
 }
 var kesintiBtn = document.getElementById('btn-kesinti-bildir');
 if (kesintiBtn) {
  kesintiBtn.addEventListener('click', async function() {
   var id = this.getAttribute('data-id');
   var payload = { aboneId: parseInt(id, 10), kesintiNedeni: 'test' };
   var response = await fetch('http://localhost:5200/api/v1/kesinti-bildir', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
   });
   if (response.ok) { alert('Kayit alindi.'); }
  });
 }
});`;
const readyMarkup='<button id="btn-filtre-temizle" type="button">Clear</button><button id="btn-tuketim-hesapla" type="button">Calculate</button><button id="btn-kesinti-bildir" type="button" data-id="7">Send</button><div id="sayac-filtre-paneli"><input id="tuketim-kwh"></div><div id="tuketim-sonuc"></div>';
for(const [selector,reason,symbol] of [
 ['#btn-filtre-temizle','DOM_LOCAL_PROPERTY_ASSIGNMENT','input.value = ...'],
 ['#btn-tuketim-hesapla','DOM_LOCAL_PROPERTY_ASSIGNMENT','document.getElementById().innerText = ...'],
 ['#btn-kesinti-bildir','HTTP_CALL_EXPRESSION','fetch(...)']
])test('R3/R4 ready receivers preserve baseline '+selector,()=>{
 const s=fixture(readyReceivers,readyMarkup);
 s.set('Web/Properties/launchSettings.json','{"profiles":{"Web":{"applicationUrl":"http://localhost:5200"}}}');
 s.set('Web/OutageController.cs','using Microsoft.AspNetCore.Mvc;[ApiController][Route("api/v1/kesinti-bildir")]public class OutageController:ControllerBase{[HttpPost]public IActionResult Send()=>Ok();}');
 const r=map(s,{...input,selector});
 assert.equal(r.links.find(l=>l.kind==='HANDLER')?.confidence,.96);
 const a=r.links.find(l=>l.kind==='ACTION'&&l.reasons.includes(reason));
 assert.equal(a?.confidence,.92);assert.equal(a.symbol,symbol);
 if(selector==='#btn-kesinti-bildir')assert.ok(r.links.some(l=>l.kind==='ENDPOINT'&&l.symbol==='POST /api/v1/kesinti-bildir'));
});

for(const mutation of ['document.getElementById=other','document["getElementById"]=other'])test('R3 returned element distinction still rejects builtin overwrite '+mutation,()=>{
 const script='document.addEventListener("DOMContentLoaded",function(){var btn=document.getElementById("go");if(btn)btn.addEventListener("click",function(){document.getElementById("panel").innerText="x";fetch("/dock/result");});'+mutation+';});';
 low(map(fixture(script)));
});
test('R3 returned element distinction retains jquery chained receiver mutation veto',()=>{
 low(map(fixture('const btn=$("#go");btn.hide().on=other;btn.on("click",function(){fetch("/dock/result");});')));
});

for(const [label,script] of [
 ['var guard','var btn=document.getElementById("go");if(btn)btn.addEventListener("click",fn);'],
 ['let optional','let btn=document.querySelector("#go");btn?.addEventListener("click",fn);'],
 ['const direct','const btn=document.getElementById("go");btn.addEventListener("click",fn);'],
 ['ready scope','document.addEventListener("DOMContentLoaded",()=>{const btn=document.getElementById("go");if(btn)btn.addEventListener("click",fn);});'],
 ['jquery guard','var $btn=$("#go");if($btn.length)$btn.on("click",fn);'],
 ['jquery optional','const $btn=jQuery("#go");$btn?.on("click",fn);']
])test('R3 cached receiver '+label,()=>high(map(fixture(body+script))));

for(const [label,script] of [
 ['reassigned','let btn=document.getElementById("go");btn=document.getElementById("panel");btn.addEventListener("click",fn);'],
 ['compound assignment','let btn=document.getElementById("go");btn||=document.getElementById("panel");btn.addEventListener("click",fn);'],
 ['loop','for(let i=0;i<2;i++){const btn=document.getElementById("go");btn.addEventListener("click",fn);}'],
 ['conditional declaration','if(flag){const btn=document.getElementById("go");btn.addEventListener("click",fn);}'],
 ['class selector','const btn=document.querySelector(".go");btn.addEventListener("click",fn);'],
 ['jquery class selector','const btn=$(".go");btn.on("click",fn);'],
 ['different function','const btn=document.getElementById("go");function register(){btn.addEventListener("click",fn);}register();'],
 ['dynamic selector','const btn=document.querySelector(selector);btn.addEventListener("click",fn);'],
 ['eval','const btn=document.getElementById("go");eval(code);btn.addEventListener("click",fn);'],
 ['reassigned jquery','let btn=$("#go");btn=$("#panel");btn.on("click",fn);'],
 ['shadow document','function ready(document){const btn=document.getElementById("go");btn.addEventListener("click",fn);}ready(fake);'],
 ['callback reassigned','const btn=$("#go");fn=other;btn.on("click",fn);']
])test('R3 fail closed '+label,()=>low(map(fixture(body+script))));

test('R3 stable cached receiver also proves a local callback effect',()=>{
 high(map(fixture('const btn=$("#go");btn.on("click",function(){btn.hide();});')));
 high(map(fixture('const btn=document.getElementById("go");btn.addEventListener("click",function(){btn.textContent="x";});')));
});
test('R3 cached jquery receiver evaluated before markup fails closed',()=>{
 const s=fixture();s.set('Web/Views/Dock/Index.cshtml','<script src="/lib/jquery.js"></script><script>const btn=$("#go");btn.on("click",function(){fetch("/dock/result");});</script><button id="go" type="button">Go</button>');
 low(map(s));
});
test('R3 callback parameter cannot inherit the cached receiver value',()=>low(map(fixture('const btn=$("#go");btn.on("click",function(btn){btn.hide();});'))));
test('R3 named callback cannot inherit a receiver from its caller scope',()=>low(map(fixture('function fn(){btn.hide();}$(function(){const btn=$("#go");btn.on("click",fn);});'))));
test('R3 named local callback retains its own lexical receiver',()=>high(map(fixture('const btn=$("#go");function fn(){btn.hide();}btn.on("click",fn);'))));
test('R3 DOM receiver method overwrite fails closed',()=>low(map(fixture('const btn=document.getElementById("go");btn.addEventListener=other;btn.addEventListener("click",fn);'+body))));
for(const [label,registration] of [
 ['jquery','$(function(){const btn=$("#go");btn.on("click",fn);});'],
 ['DOM','document.addEventListener("DOMContentLoaded",function(){const btn=document.getElementById("go");btn.addEventListener("click",fn);});']
])for(const [mutation,script] of [['declaration','function fn(){fetch(dynamicUrl);}'],['window assignment','window.fn=function(){fetch(dynamicUrl);};']]){
 test('R3 deferred '+label+' callback rejects global '+mutation,()=>{
  const s=fixture(body+registration),file='Web/Views/Dock/Index.cshtml';
  s.set(file,s.get(file)+'<script>'+script+'</script>');low(map(s));
 });
}

for(const effect of ['$("#panel").toggleClass("open")','$("#panel").slideToggle()','$("#panel").show()','$("#panel").hide()',
 '$("#panel").addClass("open").removeClass("closed")','$("#panel").val("x")','$("#panel").text("x")','$("#panel").html("<b>x</b>")',
 'document.getElementById("panel").classList.toggle("open")','document.getElementById("panel").style.display="none"',
 'document.getElementById("panel").textContent="x"','document.getElementById("panel").setAttribute("aria-hidden","true")']) {
 test('R4 local UI '+effect,()=>{
  const r=map(fixture('$("#go").on("click",function(){'+effect+';});'));
  high(r);assert.ok(r.links.some(l=>l.kind==='ACTION'&&l.reasons.includes('LOCAL_UI_EFFECT')));
  assert.ok(!r.links.some(l=>['ENDPOINT','WEB_ACTION','API_ACTION'].includes(l.kind)));
 });
}
for(const effect of ['$("#panel").toggleClass("open");fetch(dynamicUrl)','$("#panel").toggleClass("open");$("#panel").trigger("click")',
 '$("#panel").toggleClass("open");mystery()','fake.classList.toggle("open")','fake.setAttribute("class","open")',
 'document.getElementById("panel").setAttribute("onclick","mystery()")','$("#panel").hide();location.href=dynamicUrl',
 '$("#panel").hide();$("#go").submit()'])test('R4 fail closed '+effect,()=>low(map(fixture('$("#go").on("click",function(){'+effect+';});'))));
test('R4 local effect plus literal fetch retains its server continuation',()=>{
 const r=map(fixture('$("#go").on("click",function(){$("#panel").hide();fetch("/dock/result");});'));
 high(r);assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'));assert.ok(!r.links.some(l=>l.reasons.includes('LOCAL_UI_EFFECT')));
});

for(const selector of ['form#form-x button[type=submit]','form#form-x > button[type="submit"]','#list .delete-btn','section > div .delete-btn','section div > .delete-btn']) {
 test('R5 compound selector '+selector,()=>{
  const markup='<section><form id="form-x" action="/dock/result"><button id="go" type="submit">Go</button></form><div id="list"><a class="delete-btn" href="/dock/result">Delete</a></div></section>';
  high(map(fixture('',markup),{...input,selector}));
 });
}
for(const [selector,markup] of [
 ['#list .delete-btn','<div id="list"><a class="delete-btn" href="/dock/result">1</a><a class="delete-btn" href="/dock/result">2</a></div>'],
 ['#list .delete-btn:nth-child(1)','<div id="list"><a class="delete-btn" href="/dock/result">1</a></div>'],
 ['#list > > .delete-btn','<div id="list"><a class="delete-btn" href="/dock/result">1</a></div>'],
 ['#missing .delete-btn','<div id="list"><a class="delete-btn" href="/dock/result">1</a></div>'],
 ['#list [class=delete-btn]','<div id="list"><a class="delete-btn extra" href="/dock/result">1</a></div>']
])test('R5 fail closed '+selector,()=>{
 const r=map(fixture('',markup),{...input,selector});assert.equal(r.links.find(l=>l.kind==='UI').confidence,0);
});
test('R5 descendant search retries an outer ancestor after a child mismatch',()=>high(map(fixture('',
 '<section><div><aside><div><a class="delete-btn" href="/dock/result">Go</a></div></aside></div></section>'),{...input,selector:'section > div .delete-btn'})));

function auditFixture(name) {
 const sources=new Map();
 function visit(dir,prefix='') {
  for(const e of readdirSync(dir,{withFileTypes:true})) {
   const file=new URL(e.name+(e.isDirectory()?'/':''),dir);
   if(e.isDirectory())visit(file,prefix+e.name+'/');
   else sources.set(prefix+e.name,readFileSync(file,'utf8'));
  }
 }
 visit(new URL('./fixtures/conf-map-cov7b-audit/'+name+'/',import.meta.url));
 return sources;
}
test('R5 audit probe7 loop compound selector fails closed',()=>{
 const r=map(auditFixture('probe7-r5-loop-compound'),{...input,selector:'.card .btn'});
 low(r);const ui=r.links.find(l=>l.kind==='UI');assert.ok(ui.confidence<.9);assert.ok(ui.reasons.includes('SELECTOR_LOOP_REPLICATED'));
});
for(const header of ['@foreach(var item in new[]{1,2})','@for(var i=0;i<2;i++)','@while(flag)']) {
 for(const selector of ['.btn','.card .btn','.card > button[type=button]'])test('R5 loop replicated '+header+' '+selector,()=>{
  const r=map(fixture('$(".btn").on("click",function(){fetch("/dock/result");});',header+'{<div class="card"><button class="btn" type="button">Go</button></div>}'),{...input,selector});
  low(r);const ui=r.links.find(l=>l.kind==='UI');assert.ok(ui.confidence<.9);assert.ok(ui.reasons.includes('SELECTOR_LOOP_REPLICATED'));
 });
}
for(const script of [
 'for(let i=0;i<2;i++){document.getElementById("panel").insertAdjacentHTML("beforeend",markup);}',
 'while(flag){document.getElementById("panel").insertAdjacentHTML("beforeend",markup);}',
 '[1,2].forEach(()=>document.getElementById("panel").insertAdjacentHTML("beforeend",markup));'
])test('R5 JavaScript loop generated markup has no unique template element '+script,()=>{
 const r=map(fixture('const markup=\'<div class="card"><button class="btn" type="button">Go</button></div>\';'+script,'<div id="panel"></div>'),{...input,selector:'.card .btn'});
 low(r);assert.ok(r.links.some(l=>l.kind==='UI'&&l.confidence===0&&l.reasons.includes('UI_UNRESOLVED')));
});

function routes(mapping,options={}) {
 const s=fixture('', '<a id="go" href="/Home/Next">Next</a>');
 s.delete('Web/DockController.cs');s.delete('Web/Views/Dock/Index.cshtml');
 s.set('Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;'+(options.area?'[Area("Admin")]':'')+'public class HomeController:Controller{public IActionResult Index()=>View();public IActionResult Next()=>View();}');
 s.set(options.area?'Web/Areas/Admin/Views/Home/Index.cshtml':'Web/Views/Home/Index.cshtml','<a id="go" href="'+(options.area?'/Admin':'')+'/Home/Next">Next</a>');
 s.set('Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();'+mapping);
 return s;
}
const named='app.MapControllerRoute(name:"default",pattern:"{controller=Home}/{action=Index}/{id?}");';
for(const [label,mapping,options] of [
 ['named',named],['positional','app.MapControllerRoute("default","{controller=Home}/{action=Index}/{id?}");'],
 ['default','app.MapDefaultControllerRoute();'],
 ['UseEndpoints block','app.UseEndpoints(e=>{e.MapControllerRoute(name:"default",pattern:"{controller=Home}/{action=Index}/{id?}");});'],
 ['UseEndpoints expression','app.UseEndpoints(e=>e.MapDefaultControllerRoute());'],
 ['area','app.MapAreaControllerRoute(name:"admin",areaName:"Admin",pattern:"Admin/{controller=Home}/{action=Index}/{id?}");',{area:true}],
 ['area token','app.MapControllerRoute("area","{area:exists}/{controller=Home}/{action=Index}/{id?}");',{area:true}]
])test('R6 proven '+label,()=>{
 const s=routes(mapping+'app.Run();',options),r=map(s,{...input,page:(options?.area?'/Admin':'')+'/Home/Index'});
 high(r);assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol.includes('HomeController.Next')&&l.confidence>=.9));
 assert.ok(!r.links.some(l=>l.reasons.includes('CONVENTIONAL_ROUTE_REGISTRATION_UNVERIFIED')));
});
for(const [label,mapping] of [
 ['conditional','if(flag){'+named+'}'],['after Run','app.Run();'+named],['after Exit','Environment.Exit(0);'+named],
 ['variable pattern','const string pattern="{controller=Home}/{action=Index}/{id?}";app.MapControllerRoute("default",pattern);'],
 ['conditional endpoints','if(flag)app.UseEndpoints(e=>e.MapDefaultControllerRoute());'],
 ['callback condition','app.UseEndpoints(e=>{if(flag)e.MapDefaultControllerRoute();});'],
 ['uninvoked lambda','Action register=()=>{'+named+'};'],
 ['loop','foreach(var x in items){'+named+'}'],
 ['unknown receiver','var other=Unknown();other.MapDefaultControllerRoute();'],
 ['async callback','app.UseEndpoints(async e=>{await Task.Delay(1);e.MapDefaultControllerRoute();});'],
 ['ref callback receiver','app.UseEndpoints(e=>{Replace(ref e);e.MapDefaultControllerRoute();});'],
 ['unsupported named argument','app.MapControllerRoute(name:"default",pattern:"{controller=Home}/{action=Index}/{id?}",bogus:dynamicValue);']
])test('R6 fail closed '+label,()=>{
 const s=routes(mapping);const actions=conventionalActions(buildConfidenceCatalog(s,{semantic:true}),s);
 assert.ok(actions.every(a=>!a.proven),label);low(map(s,{...input,page:'/Home/Index'}));
});
test('R6 conditional registration makes competing order unverified',()=>{
 const s=routes('if(flag)app.MapControllerRoute("a","Home/{id}",new{controller="Other",action="Index"});'+named);
 s.set('Web/OtherController.cs','using Microsoft.AspNetCore.Mvc;public class OtherController:Controller{public IActionResult Index()=>View();}');
 low(map(s,{...input,page:'/Home/Index'}));
});
test('R6 two competing registrations with conditional order fail closed',()=>{
 const s=routes(named+'if(flag)app.MapControllerRoute("other","Home/{id}",new{controller="Other",action="Index"});');
 s.set('Web/OtherController.cs','using Microsoft.AspNetCore.Mvc;public class OtherController:Controller{public IActionResult Index()=>View();}');
 low(map(s,{...input,page:'/Home/Index'}));
});
test('R6 colliding attribute routes fail closed',()=>{
 const s=routes(named+'app.MapControllers();app.Run();');
 s.set('Web/OtherController.cs','using Microsoft.AspNetCore.Mvc;public class OtherController:Controller{[HttpGet("Home/Next")]public IActionResult A()=>Ok();[HttpGet("Home/Next")]public IActionResult B()=>Ok();}');
 low(map(s,{...input,page:'/Home/Index'}));
});
test('R6 audit neg4 colliding literal conventional routes fail closed',()=>{
 const r=map(auditFixture('neg4-r6-colliding-route'),{...input,page:'/Home/Index'});
 low(r);assert.ok(r.links.some(l=>l.confidence<.9&&l.reasons.includes('ROUTE_AMBIGUOUS')));
});
for(const order of ['',',Order=0'])test('R6 literal attribute and conventional collision fails closed '+order,()=>{
 const s=routes(named+'app.MapControllerRoute("literal","Home/Next",new{controller="Home",action="Next"});app.MapControllers();app.Run();');
 s.set('Web/OtherController.cs','using Microsoft.AspNetCore.Mvc;public class OtherController:Controller{[HttpGet("Home/Next"'+order+')]public IActionResult Next()=>Ok();}');
 const r=map(s,{...input,page:'/Home/Index'});low(r);assert.ok(r.links.some(l=>l.confidence<.9&&l.reasons.includes('ROUTE_AMBIGUOUS')));
});
test('R6 only explicit Core Order resolves equal literal patterns',()=>{
 const a={route:'Home/Next',conventional:true,registrationOrder:0},b={route:'Home/Next',conventional:true,registrationOrder:1};
 assert.deepEqual(disambiguateByPrecedence([a,b],'/Home/Next'),[a,b]);
 assert.deepEqual(disambiguateByPrecedence([b,a],'/Home/Next'),[b,a]);
 assert.deepEqual(disambiguateByPrecedence([a,{...b,order:-1}],'/Home/Next'),[{...b,order:-1}]);
 assert.deepEqual(disambiguateByPrecedence([{...a,order:1},b],'/Home/Next'),[b]);
});
test('R6 Core registration ordinal cannot become endpoint Order',()=>{
 const s=routes(named+'app.MapControllerRoute("literal","Home/Next",new{controller="Home",action="Next"});app.Run();');
 const actions=conventionalActions(buildConfidenceCatalog(s,{semantic:true}),s);
 assert.ok(actions.length>0);assert.ok(actions.every(a=>a.order===undefined));
});
for(const order of [-1,1])test('R6 explicit attribute Order resolves a mixed literal collision '+order,()=>{
 const s=routes(named+'app.MapControllerRoute("literal","Home/Next",new{controller="Home",action="Next"});app.MapControllers();app.Run();');
 s.set('Web/OtherController.cs','using Microsoft.AspNetCore.Mvc;public class OtherController:Controller{[HttpGet("Home/Next",Order='+order+')]public IActionResult Next()=>Ok();}');
 const r=map(s,{...input,page:'/Home/Index'});high(r);
 const action=r.links.find(l=>l.kind==='WEB_ACTION');assert.ok(action.symbol.includes((order<0?'Other':'Home')+'Controller.Next'));
});
test('R6 unresolved extension import cannot prove a framework registration',()=>{
 const s=routes(named+'app.Run();');s.set('Web/Program.cs','using Unknown.Extensions;'+s.get('Web/Program.cs'));
 assert.ok(conventionalActions(buildConfidenceCatalog(s,{semantic:true}),s).every(a=>!a.proven));low(map(s,{...input,page:'/Home/Index'}));
});
