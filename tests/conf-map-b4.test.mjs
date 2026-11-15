import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper,routeMatches} from '../packages/multi-repo-workspace/src/confidence-map.js';
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'synthetic',page:'/dock',selector:'#go',interaction:'click'};
function fixture(view,script='') {return new Map([
 ['Web/Web.csproj',project],
 ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Pages/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();builder.Services.AddRazorPages();var app=builder.Build();app.MapControllers();app.MapRazorPages();'],
 ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpPost("save")]public object Save()=>Ok();[HttpPost("erase")]public object Erase()=>Ok();[HttpGet("result")]public object Result()=>Ok();}'],
 ['Web/Views/Dock/Index.cshtml',view+'<script src="/lib/jquery.js"></script><script src="/js/client.js"></script>'],['Web/wwwroot/js/client.js',script]
]);}
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true})(i);
const action=r=>r.links.find(l=>l.kind==='WEB_ACTION');
test('B4-H01 clicked Razor submitter selects its own named handler',()=>{
 const s=fixture('');
 s.set('Web/Pages/Dispatch.cshtml','@page "/dispatch"\n@model DispatchModel\n<form method="post"><button id="go" asp-page-handler="Cancel">Cancel</button></form>');
 s.set('Web/Pages/Dispatch.cshtml.cs','using Microsoft.AspNetCore.Mvc.RazorPages;public class DispatchModel:PageModel{public void OnGet(){}public void OnPost(){}public void OnPostCancel(){}}');
 const r=map(s,{...input,page:'/dispatch'});assert.ok(r.coreConfidence>=.9);assert.match(action(r).symbol,/OnPostCancel/);
 s.set('Web/Pages/Dispatch.cshtml',s.get('Web/Pages/Dispatch.cshtml').replace('Cancel"','Missing"'));
 assert.ok(map(s,{...input,page:'/dispatch'}).coreConfidence<.9);
});
test('Razor handler query aliases and duplicates never fall back to the default handler',()=>{
 const s=fixture('');
 s.set('Web/Pages/Dispatch.cshtml','@page "/dispatch"\n@model DispatchModel\n<form method="post"><button id="go" formaction="/dispatch?handler=Cancel">Cancel</button></form>');
 s.set('Web/Pages/Dispatch.cshtml.cs','using Microsoft.AspNetCore.Mvc.RazorPages;public class DispatchModel:PageModel{public void OnGet(){}public void OnPost(){}public void OnPostCancel(){}}');
 assert.match(action(map(s,{...input,page:'/dispatch'})).symbol,/OnPostCancel/);
 for(const query of ['Handler=Cancel','handler=Cancel&handler=Other','handler=Cancel&Handler=Other','handler=Cancel&amp;handler=Other','&#72;andler=Cancel']){
  s.set('Web/Pages/Dispatch.cshtml','@page "/dispatch"\n@model DispatchModel\n<form method="post"><button id="go" formaction="/dispatch?'+query+'">Cancel</button></form>');
  const r=map(s,{...input,page:'/dispatch'});assert.ok(r.coreConfidence<.9);assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol?.includes('OnPost()')));
 }
});
test('B4-H02 button action overrides form and inherits request controller',()=>{
 const s=fixture('<form method="post" asp-controller="Dock" asp-action="Save"><button id="go" asp-action="Erase">Erase</button></form>');
 const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.match(action(r).symbol,/Erase/);
 s.delete('Web/Views/_ViewImports.cshtml');assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
 s.set('Web/Views/Dock/Index.cshtml','<form method="post" asp-controller="Dock" asp-action="Save"><button id="go" asp-action="Missing">?</button></form>');
 assert.ok(map(s).coreConfidence<.9);
});
test('B4-H02 literal formaction and formmethod override independently, conflicts close',()=>{
 const s=fixture('<form method="get" action="/dock/result"><button id="go" formaction="/dock/erase" formmethod="post">Erase</button></form>');
 assert.match(action(map(s)).symbol,/Erase/);
 s.set('Web/Views/Dock/Index.cshtml','<form method="post" action="/dock/save"><button id="go" formmethod="get" formaction="/dock/result">Result</button></form>');
 assert.match(action(map(s)).symbol,/Result/);
 s.set('Web/Views/Dock/Index.cshtml','<form method="post"><button id="go" formaction="/dock/save" asp-action="Erase">?</button></form>');
 assert.ok(map(s).coreConfidence<.9);
});
test('native form keeps a distinct submitter owner but never duplicates the form UI',()=>{
 const s=fixture('<form id="owner" action="/dock/save" method="post">\n<button id="go">Save</button>\n</form>');
 for(const i of [input,{...input,selector:'#owner',interaction:'submit'}]){
  const r=map(s,i);assert.ok(r.coreConfidence>=.9);assert.equal(r.links.filter(l=>l.kind==='UI').length,1);
  assert.ok(!r.links.some(l=>['HANDLER','ACTION'].includes(l.kind)));assert.equal(r.links[0].formOwner.line,1);
  const forms=r.links.filter(l=>l.kind==='FORM');assert.equal(forms.length,i.interaction==='click'?1:0);
  assert.equal(r.links[0].line,i.interaction==='click'?2:1);
  if(forms.length){assert.equal(forms[0].line,1);assert.equal(forms[0].file,r.links[0].file);assert.ok(forms[0].confidence>=.9);}
 }
});
test('submitter overrides keep the same UI and FORM source locations',()=>{
 for(const override of ['', 'asp-action="Erase"', 'formaction="/dock/erase"']){
  const s=fixture('<form method="post" asp-controller="Dock" asp-action="Save">\n<button id="go" '+override+'>Save</button>\n</form>');
  const r=map(s);assert.ok(r.coreConfidence>=.9);assert.match(action(r).symbol,override?/Erase/:/Save/);
  assert.deepEqual(r.links.filter(l=>['UI','FORM'].includes(l.kind)).map(l=>[l.kind,l.file,l.line]),[
   ['UI','Web/Views/Dock/Index.cshtml',2],['FORM','Web/Views/Dock/Index.cshtml',1]
  ]);
  assert.ok(!r.links.some(l=>['HANDLER','ACTION'].includes(l.kind)));
 }
});
test('unknown implicit submitter and named route do not fall back to form action',()=>{
 const s=fixture('<form id="owner" method="post" action="/dock/save"><input id="go"><button asp-action="Erase">Erase</button></form>');
 assert.ok(map(s,{...input,interaction:'enter-submit'}).coreConfidence<.9);
 s.set('Web/Views/Dock/Index.cshtml','<form method="post" action="/dock/save"><button id="go" asp-route="unknown">?</button></form>');assert.ok(map(s).coreConfidence<.9);
 s.set('Web/Views/Dock/Index.cshtml','<form method="post" action="/dock/save" asp-action="Erase" asp-controller="Dock"><button id="go">?</button></form>');assert.ok(map(s).coreConfidence<.9);
});
test('B4-H03 relative anchor and fetch remain in the rendering application',()=>{
 for(const [view,script]of [['<a id="go" href="/secret"></a>',''],['<button type="button" id="go"></button>',"$(document).on('click','#go',function(){fetch('/secret');});"]]){
  const s=fixture(view,script);s.set('Other/Other.csproj',project);s.set('Other/SecretController.cs','using Microsoft.AspNetCore.Mvc;[Route("secret")]public class SecretController:Controller{[HttpGet]public object Secret()=>Ok();}');
  const r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(!r.links.some(l=>l.file?.startsWith('Other/')));
  s.set('Web/LocalController.cs','using Microsoft.AspNetCore.Mvc;[Route("secret")]public class LocalController:Controller{[HttpGet]public object Secret()=>Ok();}');
  const local=map(s);assert.ok(local.coreConfidence>=.9);assert.match(action(local).file,/^Web\//);
 }
});
test('B4-O01 optional constrained parameter can be absent but invalid literal stays low',()=>{
 const s=fixture('<a id="go" href="/dock/items"></a>');
 s.set('Web/ItemsController.cs','using Microsoft.AspNetCore.Mvc;public class ItemsController:Controller{[HttpGet("/dock/items/{id:int?}")]public object Read(int? id)=>Ok();}');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Web/Views/Dock/Index.cshtml','<a id="go" href="/dock/items/nope"></a>');assert.ok(map(s).coreConfidence<.9);
});
test('B4-O02 separate area defaults constrain conventional controller candidates',()=>{
 const s=fixture('<button type="button" id="go" onclick="alert(1)"></button>');
 s.set('Web/Program.cs',s.get('Web/Program.cs')+'app.MapControllerRoute("ops","ops/{controller}/{action}",new {area="Ops"});');
 s.set('Web/OpsController.cs','using Microsoft.AspNetCore.Mvc;[Area("Ops")]public class BoardController:Controller{public object Index()=>View();}');
 s.set('Web/Areas/Ops/Views/Board/Index.cshtml','<button id="go" type="button" onclick="alert(1)"></button>');
 const r=map(s,{...input,page:'/ops/Board/Index'});assert.ok(r.coreConfidence>=.9,JSON.stringify(r));
 s.set('Web/Program.cs',s.get('Web/Program.cs').replace('area="Ops"','area="Other"'));assert.ok(map(s,{...input,page:'/ops/Board/Index'}).coreConfidence<.9);
});
test('B4-O03 multiple optional constraints expand the last token first',()=>{
 for(const url of ['/reports','/reports/2026','/reports/2026/10'])assert.equal(routeMatches('/reports/{year:int?}/{month:int?}',url),true,url);
 for(const url of ['/reports/nope/10','/reports/2026/nope','/reports/2147483648/1','/reports/1/2/3'])assert.equal(routeMatches('/reports/{year:int?}/{month:int?}',url),false,url);
});
