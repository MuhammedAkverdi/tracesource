import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper,routeMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'synthetic',page:'/harbor',selector:'#go',interaction:'click'};
function fixture(view,script=''){
 return new Map([
  ['Portal/Portal.csproj',project],
  ['Portal/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
  ['Portal/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
  ['Portal/HarborController.cs','using Microsoft.AspNetCore.Mvc; namespace Coastal; [Route("harbor")] public class HarborController:Controller { [HttpGet] public object Index()=>View(); [HttpPost("send")] public object Send()=>Ok(); [HttpGet("result")] public object Result()=>Ok(); }'],
  ['Portal/Views/Harbor/Index.cshtml',view+'<script src="/lib/jquery.js"></script><script src="/js/client.js"></script>'],
  ['Portal/wwwroot/js/client.js',script]
 ]);
}
const map=(s,i=input,semantic=false)=>createConfidenceMapper(s,{semantic,efModel:null})(i);
const high=(s,i,semantic)=>{const r=map(s,i,semantic);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));return r;};
const low=(s,i,semantic)=>{const r=map(s,i,semantic);assert.ok(r.coreConfidence<.9,JSON.stringify(r));return r;};
test('matching local framework packs preserve exact target and report unavailable targets',()=>{
 const tool=locateDotnetSdk(),sets=confidenceReferenceSets(tool);
 assert.ok(sets.some(s=>s.framework===tool.targetFramework&&s.references.every(f=>f.includes('packs'))));
 assert.deepEqual(confidenceReferenceSets(tool,[]),[]);
 const s=fixture('<a id="go" href="/harbor/result"></a>');
 high(s,input,true);
 if(sets.some(r=>r.framework==='net8.0')){
  s.set('Portal/Portal.csproj',project.replace('net9.0','net8.0'));
  assert.equal(buildConfidenceCatalog(s,{semantic:true}).semanticProjects[0].status,'AVAILABLE');
  high(s,input,true);
 }
 s.set('Portal/Portal.csproj',project.replace('net9.0','net99.0'));
 assert.equal(buildConfidenceCatalog(s,{semantic:true}).semanticProjects[0].status,'TARGET_FRAMEWORK_UNAVAILABLE');
});
test('CSS literal attribute prefix is matched without broadening unsupported syntax',()=>{
 const s=fixture('<a id="go" href="/harbor/result"></a>');
 high(s,{...input,selector:'a[href^="/harbor/"]'});
 low(s,{...input,selector:'a[href^="/other/"]'});
 low(s,{...input,selector:'a[href*="harbor"]'});
});
test('async fetch JSON serialization and primitive conversion have a source-bound POST',()=>{
 const script=`document.addEventListener('DOMContentLoaded',function(){const button=document.getElementById('go');if(button)button.addEventListener('click',async function(){const id=this.getAttribute('data-id');const payload={id:parseInt(id,10)};const response=await fetch('/harbor/send',{method:'POST',body:JSON.stringify(payload)});if(response.ok)alert('done');});});`;
 const s=fixture('<button type="button" id="go" data-id="7"></button>',script);
 assert.ok(high(s,input,true).links.some(l=>l.kind==='WEB_ACTION'&&l.method==='POST'));
 s.set('Portal/wwwroot/js/client.js',script+'\nconst JSON={stringify:unknown};');low(s,input,true);
 s.set('Portal/wwwroot/js/client.js',script+'\nJSON.stringify=unknown;');low(s,input,true);
 s.set('Portal/wwwroot/js/client.js',script.replace('const payload={id:parseInt(id,10)}','const payload={get id(){return unknown();}}'));low(s,input,true);
});
test('fetch spread options and duplicate method properties never pick a favorable verb',()=>{
 for(const options of ["{method:'POST',...unknown}","{method:'GET',method:'POST'}","{['method']:'POST'}"])
  low(fixture(`<button type="button" id="go" onclick="fetch('/harbor/send',${options})"></button>`));
});
test('DOM collection callbacks prove local input clearing and reject opaque receivers',()=>{
 const view='<button type="button" id="go"></button><div id="filter"><input /></div>';
 const script=`document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',function(){const fields=document.querySelectorAll('#filter input');fields.forEach(function(field){field.value='';});});});`;
 high(fixture(view,script));
 low(fixture(view,script.replace("document.querySelectorAll('#filter input')",'unknownFields')));
 low(fixture(view,script.replace("field.value='';","field.value='';fetch('/harbor/result');")));
});
test('DOM numeric calculation and formatting stays local; unknown formatters remain opaque',()=>{
 const view='<button type="button" id="go"></button><input id="amount" /><span id="total"></span>';
 const script=`document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',function(){const amount=parseFloat(document.getElementById('amount').value)||0;const total=amount*3.5;document.getElementById('total').innerText=total.toFixed(2)+' units';});});`;
 high(fixture(view,script));low(fixture(view,script.replace('total.toFixed(2)','formatter(total)')));
});
test('querySelectorAll forEach binds each selected element and does not activate an opaque collection',()=>{
 const view='<button type="button" class="send" id="go"></button>';
 const script=`document.addEventListener('DOMContentLoaded',function(){const buttons=document.querySelectorAll('.send');buttons.forEach(function(button){button.addEventListener('click',async function(){await fetch('/harbor/send',{method:'POST'});});});});`;
 high(fixture(view,script));low(fixture(view,script.replace("document.querySelectorAll('.send')",'unknownCollection')));
 low(fixture(view,script.replace("document.addEventListener('DOMContentLoaded',",'function never(')));
 low(fixture(view,script.replace('buttons.forEach','buttons=unknownCollection;buttons.forEach')));
});
test('jQuery POST callback local effects preserve the endpoint but callback HTTP cannot hide',()=>{
 const script=`$(document).on('click','#go',function(){$.post('/harbor/send',{value:7},function(data){$('#result').text(data.Value);});});`;
 const view='<button type="button" id="go"></button><span id="result"></span>';
 high(fixture(view,script));low(fixture(view,script.replace("$('#result').text(data.Value);","fetch('/harbor/result');")));
 low(fixture(view,script+'\nfunction $(x){return unknown(x);}'));
});
function pages({handler='OnPostStoreAsync',directive='@page "/harbor/enroll"',area='',registration='app.MapRazorPages();'}={}){
 const s=fixture('<a id="go" asp-page="/Enroll"'+(area?' asp-area="'+area+'"':'')+'></a>');
 s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace('var app=builder.Build();','builder.Services.AddRazorPages();var app=builder.Build();')+registration);
 const folder='Portal/'+(area?'Areas/'+area+'/':'')+'Pages/';
 s.set(folder+'Enroll.cshtml',directive+'\n@model Coastal.EnrollModel\n<form id="enroll" method="post" asp-page-handler="Store"><button type="submit" id="save"></button></form>');
 s.set(folder+'Enroll.cshtml.cs','using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Mvc.RazorPages;using System.Threading.Tasks; namespace Coastal; public class EnrollModel:PageModel {public void OnGet(){} public async Task<IActionResult> '+handler+'(){await Task.CompletedTask;return Page();}}');
 return s;
}
test('Razor page link, explicit route and async named POST handler retain source locations',()=>{
 const s=pages();high(s,input,true);
 const r=high(s,{...input,page:'/harbor/enroll',selector:'#save'},true);
 assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol.includes('OnPostStoreAsync')));
 assert.ok(r.links.some(l=>l.kind==='UI'&&l.file==='Portal/Pages/Enroll.cshtml'));
});
test('Razor Pages missing registration, wrong handler, conflicting model and source lookalikes stay low',()=>{
 low(pages({registration:''}),input,true);
 low(pages({handler:'OnPostOtherAsync'}),{...input,page:'/harbor/enroll',selector:'#save'},true);
 low(pages({handler:'OnPostStoreAsync<T>'}),{...input,page:'/harbor/enroll',selector:'#save'},true);
 const s=pages();s.set('Portal/Other.cs','namespace Coastal; public class EnrollModel {}');low(s,input,true);
 const lookalike=pages();lookalike.set('Portal/Fake.cs','namespace Coastal;public class PageModel {}');low(lookalike,input,true);
 low(pages({directive:'<div>not a directive</div>\n@page "/harbor/enroll"'}),input,true);
 const conflict=pages();conflict.set('Portal/Views/Harbor/Index.cshtml','<a id="go" asp-page="/Enroll" href="/other"></a>');low(conflict,input,true);
 const override=pages();override.set('Portal/Pages/Enroll.cshtml',override.get('Portal/Pages/Enroll.cshtml').replace('id="save"','id="save" formaction="/other"'));
 low(override,{...input,page:'/harbor/enroll',selector:'#save'},true);
});
test('Area Razor Pages lookup honors asp-area and cannot borrow another project model',()=>{
 const s=pages({area:'Staff'});high(s,input,true);
 high(s,{...input,page:'/harbor/enroll',selector:'#save'},true);
 s.set('Portal/Views/Harbor/Index.cshtml','<a id="go" asp-page="/Enroll" asp-area="Other"></a>');low(s,input,true);
});
test('FormData request construction is local and a shadowed constructor remains opaque',()=>{
 const script=`document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',async function(){const form=new FormData();form.append('item','7');await fetch('/harbor/send',{method:'POST',body:form});});});`;
 const view='<button type="button" id="go"></button>';high(fixture(view,script));
 low(fixture(view,script+'\nclass FormData { append(){ unknown(); } }'));
});
for(const [name,registration,destination]of[
 ['GET','app.MapGet("/remote/info",()=>Results.Ok());','/remote/info'],
 ['POST','app.MapPost("/remote/info",()=>Results.Ok());','/remote/info'],
 ['group','var group=app.MapGroup("/remote");group.MapPost("/info",()=>Results.Ok());','/remote/info'],
 ['nested group','var group=app.MapGroup("/remote").MapGroup("/v2");group.MapPost("/info",()=>Results.Ok());','/remote/v2/info']
])test('Minimal API '+name+' proves endpoint identity and explicitly stops body continuation',()=>{
 const verb=name==='GET'?'GET':'POST';
 const s=fixture(`<button type="button" id="go" onclick="fetch('${destination}',{method:'${verb}'})"></button>`);
 s.set('Portal/Program.cs',s.get('Portal/Program.cs')+registration);
 const r=high(s,input,true);assert.equal(r.dataConfidence,0);assert.equal(r.chainConfidence,0);
 assert.ok(r.links.some(l=>l.reasons.includes('MINIMAL_HANDLER_CONTINUATION_UNRESOLVED')));
 assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.file==='Portal/Program.cs'));
 s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace(registration,'if(System.DateTime.Now.Ticks>0){'+registration+'}'));
 low(s,input,true);
});
test('Minimal API unknown route, mutated group, ambiguous route and lookalike registration stay low',()=>{
 for(const registration of[
  'app.MapPost(System.Environment.GetEnvironmentVariable("ROUTE"),()=>Results.Ok());',
  'var group=app.MapGroup("/remote");group=app.MapGroup("/other");group.MapPost("/info",()=>Results.Ok());',
  'var group=System.DateTime.Now.Ticks>0?app.MapGroup("/remote"):app.MapGroup("/other");group.MapPost("/info",()=>Results.Ok());',
  'app.Run();app.MapPost("/remote/info",()=>Results.Ok());',
  'if(System.DateTime.Now.Ticks>0)return;app.MapPost("/remote/info",()=>Results.Ok());',
  'app.MapPost("/remote/info?wrong=value",()=>Results.Ok());',
  'app.MapPost("/remote/info",()=>Results.Ok());app.MapPost("/remote/info",()=>Results.Ok());',
  'var fake=new Fake();fake.MapPost("/remote/info",()=>Results.Ok());'
 ]){
  const s=fixture('<button type="button" id="go" onclick="fetch(\'/remote/info\',{method:\'POST\'})"></button>');
  s.set('Portal/Program.cs',s.get('Portal/Program.cs')+registration);
  if(registration.includes('new Fake'))s.set('Portal/Fake.cs','using System;public class Fake { public void MapPost(string route,Func<object> handler){} }');
  low(s,input,true);
 }
});
test('HTTP entry inputs require matching verb, route shape and concrete request path',()=>{
 const s=fixture('<button type="button" id="go"></button>');
 high(s,{...input,page:'/harbor/result',selector:'GET /harbor/result'},true);
 low(s,{...input,page:'/harbor/result',selector:'POST /harbor/result'},true);
 low(s,{...input,page:'/harbor/other',selector:'GET /harbor/result'},true);
});
test('optional route matching preserves constraints and does not consume query separators inside tokens',()=>{
 assert.ok(routeMatches('/remote/{id:int?}','/remote'));
 assert.ok(routeMatches('/remote/{id:int?}','/remote/12?ignored=value'));
 assert.ok(!routeMatches('/remote/{id:int?}','/remote/wrong'));
 assert.ok(!routeMatches('/remote/{id:int?}','/remote/2147483648'));
});
test('Razor optional route chooses omitted or explicitly bound segment and rejects invalid constraints',()=>{
 const s=pages({directive:'@page "/harbor/enroll/{id:int?}"'});
 high(s,input,true);
 s.set('Portal/Views/Harbor/Index.cshtml','<a id="go" asp-page="/Enroll" asp-route-id="18"></a>');high(s,input,true);
 s.set('Portal/Views/Harbor/Index.cshtml','<a id="go" asp-page="/Enroll" asp-route-id="wrong"></a>');low(s,input,true);
});
test('missing references do not certify extension route registration or same-named source types',()=>{
 const s=fixture('<button type="button" id="go" onclick="alert(1)"></button>');
 s.set('Portal/Program.cs','using Unknown.Extensions;var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();');
 s.set('Portal/HarborController.cs',s.get('Portal/HarborController.cs').replace('[Route("harbor")]','').replace('[HttpGet]',''));
 low(s,{...input,page:'/Harbor'},true);
 const types=fixture('<button type="button" id="go" onclick="alert(1)"></button>');
 types.set('Portal/Unknown.cs','using Unknown.Framework;namespace Other;public class HarborController:MissingBase {}');
 low(types,input,true);
});
test('Razor Pages shared layout and partial source composition stays inside the project',()=>{
 const s=pages();s.set('Portal/Pages/_ViewStart.cshtml','@{Layout="_Layout";}');
 s.set('Portal/Pages/Shared/_Layout.cshtml','<body>@RenderBody()<partial name="_Tools" /></body>');
 s.set('Portal/Pages/Shared/_Tools.cshtml','<button type="button" id="tools" onclick="alert(1)"></button>');
 high(s,{...input,page:'/harbor/enroll',selector:'#tools'},true);
 s.delete('Portal/Pages/Shared/_Tools.cshtml');
 s.set('Other/Other.csproj',project);s.set('Other/Pages/Shared/_Tools.cshtml','<button type="button" id="tools" onclick="alert(1)"></button>');
 low(s,{...input,page:'/harbor/enroll',selector:'#tools'},true);
});
