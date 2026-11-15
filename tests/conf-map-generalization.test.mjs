import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'synthetic',page:'/Harbor',selector:'#go',interaction:'click'};
const reasons=r=>r.links.flatMap(l=>l.reasons);
function fixture({registration='app.MapDefaultControllerRoute();',action='public object Index() => View();',view='<button id="go" onclick="alert(1)"></button>',area='',script=''}={}) {
  return new Map([
    ['Portal/Portal.csproj',project],
    ['Portal/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Portal/Program.cs',`using Microsoft.AspNetCore.Builder; using Microsoft.Extensions.DependencyInjection;
var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app=builder.Build(); ${registration}`],
    ['Portal/Controllers/HarborController.cs',`using Microsoft.AspNetCore.Mvc; using System.Net.Http; using System.Net.Http.Json; using System.Threading.Tasks;
namespace Port; ${area?'[Area("'+area+'")]':''} public class HarborController : Controller {
${action}
[HttpGet("/result")] public object Result() => Ok();
}`],
    [`Portal/${area?'Areas/'+area+'/':''}Views/Harbor/Index.cshtml`,view+(script?'<script src="/lib/jquery.js"></script><script src="~/app.js"></script>':'')],
    ...(script?[['Portal/wwwroot/app.js',script]]:[])
  ]);
}
function map(sources,args=input,semantic=true) {return createConfidenceMapper(sources,{semantic})(args);}
for(const [name,registration,page]of[
  ['default','app.MapDefaultControllerRoute();','/Harbor'],
  ['explicit pattern','app.MapControllerRoute(name:"portal", pattern:"desk/{controller=Harbor}/{action=Index}/{id?}");','/desk'],
  ['separate defaults','app.MapControllerRoute("portal","desk/{controller}/{action}",new { controller="Harbor",action="Index" });','/desk/Harbor/Index'],
  ['literal controller','app.MapControllerRoute("portal","desk/{action=Index}",new { controller="Harbor" });','/desk']
])test('MVC conventional route: '+name,()=>{
  const r=map(fixture({registration}),{...input,page});
  assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.ok(reasons(r).includes('PAGE_ROUTE_MATCH'));
});
test('MVC area route selects only area controller and its view',()=>{
  const s=fixture({area:'Ops',registration:'app.MapAreaControllerRoute("ops","Ops","ops/{controller=Harbor}/{action=Index}/{id?}");'});
  s.set('Portal/Views/Harbor/Index.cshtml','<button id="go" onclick="fetch(\'/wrong\')"></button>');
  const r=map(s,{...input,page:'/ops'});
  assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.match(r.links[0].file,/Areas\/Ops/);
});
for(const [name,registration]of[
 ['no registration',''],
 ['unknown route','app.MapControllerRoute("x",Environment.GetEnvironmentVariable("ROUTE"));'],
 ['conditional registration','if(args.Length>0){app.MapDefaultControllerRoute();}'],
 ['unknown constraint','app.MapControllerRoute("x","{controller=Harbor}/{action=Index}/{id:custom?}");'],
 ['custom constraints','app.MapControllerRoute("x","{controller=Harbor}/{action=Index}/{id?}",constraints:new{id=new UnknownConstraint()});']
])test('MVC conventional negative: '+name,()=>{assert.ok(map(fixture({registration})).coreConfidence<.9);});
test('NonAction/private/attribute-routed actions cannot acquire conventional routes',()=>{
  for(const action of ['[NonAction] public object Index()=>View();','private object Index()=>View();','[HttpGet("/elsewhere")] public object Index()=>View();']) assert.ok(map(fixture({action})).coreConfidence<.9);
});
test('ambiguous overload and competing controller keep page uncertain',()=>{
  const s=fixture({action:'public object Index()=>View(); public object Index(string x)=>View();'});
  assert.ok(map(s).coreConfidence<.9);
});
for(const action of ['public object Index()=>View("Board");','public object Index()=>PartialView("Board");'])test('MVC named view lookup: '+action,()=>{
  const s=fixture({action});const original=s.get('Portal/Views/Harbor/Index.cshtml');s.delete('Portal/Views/Harbor/Index.cshtml');s.set('Portal/Views/Shared/Board.cshtml',original);
  assert.ok(map(s).coreConfidence>=.9);
});
test('area ViewStart, layout, shared partial and ViewComponent resolve inside project',()=>{
  const s=fixture({area:'Ops',registration:'app.MapAreaControllerRoute("ops","Ops","ops/{controller=Harbor}/{action=Index}");',view:'@await Component.InvokeAsync("Signal")'});
  s.set('Portal/SignalViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Port;public class SignalViewComponent:ViewComponent {public IViewComponentResult Invoke()=>View();}');
  s.set('Portal/Areas/Ops/Views/_ViewStart.cshtml','@{ Layout="_Shell"; }');
  s.set('Portal/Areas/Ops/Views/Shared/_Shell.cshtml','<partial name="_Nav" />');
  s.set('Portal/Areas/Ops/Views/Shared/_Nav.cshtml','<button id="nav" onclick="alert(1)"></button>');
  s.set('Portal/Areas/Ops/Views/Shared/Components/Signal/Default.cshtml','<button id="go" onclick="alert(1)"></button>');
  s.set('Other/Other.csproj',project);s.set('Other/Views/Shared/Components/Signal/Default.cshtml','<button id="go"></button>');
  const mapper=createConfidenceMapper(s,{semantic:true});
  assert.ok(mapper({...input,page:'/ops'}).coreConfidence>=.9);
  assert.ok(mapper({...input,page:'/ops',selector:'#nav'}).coreConfidence>=.9);
  const rootProject=new Map([...s].filter(([file])=>!file.startsWith('Other/')).map(([file,text])=>[file.replace(/^Portal\//,''),text]));
  assert.ok(map(rootProject,{...input,page:'/ops'}).coreConfidence>=.9);
  assert.ok(map(rootProject,{...input,page:'/ops',selector:'#nav'}).coreConfidence>=.9);
});
function httpFixture(call='GetAsync("https://internal.invalid/api/stock")',options={}){
  const s=fixture({view:'<button id="go" onclick="fetch(\'/send\')"></button>',action:`private readonly HttpClient _client; public HarborController(HttpClient client){_client=client;}
public object Index()=>View(); [HttpGet("/send")] public async Task<object> Send(){ ${options.before||''} await _client.${call};return Ok();}`});
  s.set('Api/Api.csproj',project);
  s.set('Api/appsettings.json',JSON.stringify({Urls:'https://internal.invalid'}));
  s.set('Api/StockController.cs','using Microsoft.AspNetCore.Mvc; namespace Warehouse; [Route("api/stock")] public class StockController: Controller { [HttpGet] public object Read()=>Ok(); [HttpPost] public object Write()=>Ok(); }');
  return s;
}
for(const [name,call,before]of[
 ['absolute GetAsync','GetAsync("https://internal.invalid/api/stock?ignored=value")',''],
 ['const URL','GetAsync(Destination)','const string Destination="https://internal.invalid/api/stock";'],
 ['constant interpolation','GetAsync($"https://internal.invalid/api/{Section}")','const string Section="stock";'],
 ['PostAsJsonAsync','PostAsJsonAsync("https://internal.invalid/api/stock",new { Value=1 })',''],
 ['SendAsync inline','SendAsync(new HttpRequestMessage(HttpMethod.Get,"https://internal.invalid/api/stock"))',''],
 ['SendAsync local','SendAsync(request)','var request=new HttpRequestMessage(HttpMethod.Get,"https://internal.invalid/api/stock");']
])test('HttpClient web->API: '+name,()=>{
  const r=map(httpFixture(call,{before}));assert.ok(r.coreConfidence>=.9,JSON.stringify(r));
  assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.file==='Api/StockController.cs'));assert.ok(r.links.some(l=>l.kind==='HTTP_CLIENT'));
  assert.ok(!JSON.stringify(r).includes('internal.invalid'));assert.ok(!JSON.stringify(r).includes('ignored=value'));
});
test('IHttpClientFactory named client resolves configured BaseAddress',()=>{
  const s=httpFixture();s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('private readonly HttpClient _client; public HarborController(HttpClient client){_client=client;}','private readonly IHttpClientFactory _factory; public HarborController(IHttpClientFactory factory){_factory=factory;}').replace('await _client.GetAsync("https://internal.invalid/api/stock")','var client=_factory.CreateClient("warehouse"); await client.GetAsync("stock")'));
  s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace('var app=', 'builder.Services.AddHttpClient("warehouse",client=>client.BaseAddress=new System.Uri("https://internal.invalid/api/")); var app='));
  const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.ok(reasons(r).includes('HTTPCLIENT_LITERAL_BASEADDRESS'));
});
test('typed HttpClient BaseAddress from appsettings; environment conflict remains uncertain',()=>{
  const s=httpFixture('GetAsync("stock")');s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace('var app=', 'builder.Services.AddHttpClient<Port.HarborController>(client=>client.BaseAddress=new System.Uri(builder.Configuration["Backends:Stock"])); var app='));
  s.set('Portal/appsettings.json',JSON.stringify({Backends:{Stock:'https://internal.invalid/api/'},Secret:'never-emit-this'}));
  let r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.ok(reasons(r).includes('HTTPCLIENT_CONFIG_BASEADDRESS'));assert.ok(!JSON.stringify(r).includes('never-emit-this'));
  s.set('Portal/appsettings.Production.json',JSON.stringify({Backends:{Stock:'https://internal.invalid/different/'}}));
  r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(reasons(r).includes('HTTPCLIENT_CONFIGURATION_AMBIGUOUS'));
});
for(const [name,call,before]of[
 ['missing base','GetAsync("api/stock")',''],
 ['unknown URL','GetAsync(destination)','string destination=System.Environment.GetEnvironmentVariable("URL");'],
 ['mutable local','GetAsync(destination)','var destination="https://internal.invalid/api/stock";'],
 ['SendAsync mutated','SendAsync(request)','var request=new HttpRequestMessage(HttpMethod.Get,"https://internal.invalid/api/stock");request.RequestUri=new System.Uri("https://internal.invalid/unknown");']
])test('HttpClient negative: '+name,()=>{assert.ok(map(httpFixture(call,{before})).coreConfidence<.9);});
test('HttpClient duplicate API route retains ambiguity',()=>{
 const s=httpFixture();s.set('Api/OtherController.cs',s.get('Api/StockController.cs').replaceAll('StockController','OtherController'));
 const r=map(s);assert.ok(r.coreConfidence<.9);assert.ok(reasons(r).includes('API_ROUTE_AMBIGUOUS'));
});
test('missing NuGet reference retains the .88 syntax target while an unverified page route stays fail-closed',()=>{
 const s=httpFixture();s.set('Portal/Portal.csproj',project.replace('</Project>','<ItemGroup><PackageReference Include="Offline.Unavailable" Version="999.0.0" /></ItemGroup></Project>'));
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('public class HarborController','[Offline.Marker] public class HarborController'));
 const r=map(s);assert.ok(r.coreConfidence<.9,JSON.stringify(r));assert.equal(r.links.find(l=>l.kind==='WEB_ACTION')?.confidence,.88);assert.ok(reasons(r).includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'));
 assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.file));
});
test('unused missing package does not penalize a resolved framework-only chain',()=>{
 const s=httpFixture();s.set('Portal/Portal.csproj',project.replace('</Project>','<ItemGroup><PackageReference Include="Offline.Unavailable" Version="999.0.0" /></ItemGroup></Project>'));
 assert.ok(map(s).coreConfidence>=.9);
});
test('direct HttpClient initializer BaseAddress observes URI trailing slash behavior',()=>{
 const s=httpFixture('GetAsync("stock")',{before:'var client=new HttpClient { BaseAddress=new System.Uri("https://internal.invalid/api/") };'});
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('await _client.GetAsync','await client.GetAsync'));
 const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('invalid/api/','invalid/api'));
 assert.ok(map(s).coreConfidence<.9);
});
test('HttpClient request initializer override and conditional config are not high',()=>{
 const s=httpFixture('SendAsync(new HttpRequestMessage(HttpMethod.Get,"https://internal.invalid/api/stock") { RequestUri=new System.Uri("https://internal.invalid/other") })');
 assert.ok(map(s).coreConfidence<.9);
});
for(const [name,view,script]of[
 ['direct vanilla','<button id="go" data-href="/result"></button>',`document.querySelector('#go').addEventListener('click',function(){location.href=this.dataset.href;});`],
 ['named vanilla','<button id="go" data-href="/result"></button>',`function openRow(){location.href=this.dataset.href;} document.getElementById('go').addEventListener('click',openRow);`],
 ['ready vanilla','<button id="go" data-href="/result"></button>',`document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',function(){location.href=this.dataset.href;});});`],
 ['delegated jQuery','<div class="rows"><button id="go" data-href="/result"></button></div>',`$('.rows').on('click','#go',function(){location.href=$(this).data('href');});`],
 ['inline dataset','<button id="go" data-href="/result" onclick="location.href=this.dataset.href"></button>','']
])test('general UI event: '+name,()=>{const r=map(fixture({view,script}));assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol?.includes('Result')));});
test('vanilla registration in uncalled function remains uncertain',()=>{
 const r=map(fixture({view:'<button id="go"></button>',script:`function never(){document.getElementById('go').addEventListener('click',function(){fetch('/result');});}`}));assert.ok(r.coreConfidence<.9);
});
test('conventional TagHelper URL chooses default action and bound id variants',()=>{
 const s=fixture({view:'<a id="go" asp-controller="Harbor" asp-action="Index"></a>'});
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Portal/Views/Harbor/Index.cshtml','<a id="go" asp-controller="Harbor" asp-action="Index" asp-route-id="12"></a>');
 const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.route.endsWith('/{id}')));
});
test('constant route registration and area exists template use general MVC expansion',()=>{
 const s=fixture({area:'Ops',registration:'const string pattern="{area:exists}/{controller=Harbor}/{action=Index}/{id?}";app.MapControllerRoute("areas",pattern);'});
 assert.ok(map(s,{...input,page:'/Ops'}).coreConfidence>=.9);
});
test('IHttpClientFactory in constructor resolves its named client',()=>{
 const s=httpFixture('GetAsync("stock")');s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('public HarborController(HttpClient client){_client=client;}','public HarborController(IHttpClientFactory factory){_client=factory.CreateClient("warehouse");}'));
 s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace('var app=', 'builder.Services.AddHttpClient("warehouse",client=>client.BaseAddress=new System.Uri("https://internal.invalid/api/")); var app='));
 const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));
});
test('BaseAddress assigned after request and conditional registrations stay uncertain',()=>{
 const s=httpFixture('GetAsync("stock")');s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace(';return Ok();',';_client.BaseAddress=new System.Uri("https://internal.invalid/api/");return Ok();'));
 assert.ok(map(s).coreConfidence<.9);
});
for(const [name,view,script]of[
 ['arrow lexical this','<button id="go" data-href="/result"></button>',`document.getElementById('go').addEventListener('click',()=>{location.href=this.dataset.href;});`],
 ['receiver reassigned','<button id="go" data-href="/result"></button>',`let button=document.getElementById('go');if(window.changed){button=document.querySelector('.other');}button.addEventListener('click',function(){location.href=this.dataset.href;});`],
 ['bare forwarded function this','<button id="go" data-href="/result" onclick="openRow()"></button>',`function openRow(){location.href=this.dataset.href;}`]
])test('UI binding negative: '+name,()=>{assert.ok(map(fixture({view,script})).coreConfidence<.9);});
test('vanilla immediate binding before target markup cannot claim activation',()=>{
 const s=fixture({view:`<script>document.getElementById('go').addEventListener('click',function(){fetch('/result');});</script><button id="go"></button>`});
 assert.ok(map(s).coreConfidence<.9);
});
test('inline forwarding passes the actual element, and arrow currentTarget is source-bound',()=>{
 for(const [view,script]of[
  ['<button id="go" data-href="/result" onclick="openRow(this)"></button>',`function openRow(row){location.href=row.dataset.href;}`],
  ['<button id="go" data-href="/result"></button>',`document.getElementById('go').addEventListener('click',event=>{location.href=event.currentTarget.dataset.href;});`]
 ]) {const r=map(fixture({view,script}));assert.ok(r.coreConfidence>=.9,JSON.stringify(r));}
});
test('verb-only action attributes require a conventional registration',()=>{
 const s=fixture({registration:'',action:'[HttpGet] public object Index()=>View();'});
 assert.ok(map(s,{...input,page:'/'}).coreConfidence<.9);
});
test('qualified const URL is resolved without confusing a shadowing local',()=>{
 const s=httpFixture('GetAsync(ApiRoutes.Stock)');s.set('Portal/ApiRoutes.cs','namespace Port;public static class ApiRoutes {public const string Stock="https://internal.invalid/api/stock";}');
 assert.ok(map(s).coreConfidence>=.9);
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('await _client.','var ApiRoutes=new { Stock="https://internal.invalid/other" };await _client.'));
 assert.ok(map(s).coreConfidence<.9);
});
test('interpolated typed HTTP path validates the API constraint; string and format stay low',()=>{
 const s=httpFixture('GetAsync($"https://internal.invalid/api/stock/{id}")');
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('Send(){','Send(int id){'));
 s.set('Api/StockController.cs',s.get('Api/StockController.cs').replace('[HttpGet]','[HttpGet("{id:int}")]'));
 const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r));assert.ok(reasons(r).includes('HTTPCLIENT_TYPED_PATH_PARAMETER'));
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('Send(int id)','Send(string id)'));
 assert.ok(map(s).coreConfidence<.9);
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('Send(string id)','Send(int id)').replace('/{id}', '/{id:N}'));
 assert.ok(map(s).coreConfidence<.9);
});
test('HttpClient call inside an uncalled local function remains a low candidate',()=>{
 const s=httpFixture();s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('await _client.GetAsync("https://internal.invalid/api/stock");','async Task Never(){await _client.GetAsync("https://internal.invalid/api/stock");}'));
 assert.ok(map(s).coreConfidence<.9);
});
test('vanilla lookup rejects duplicate ids and a locally shadowed document',()=>{
 const script=`document.getElementById('go').addEventListener('click',function(){fetch('/result');});`;
 assert.ok(map(fixture({view:'<div id="go"></div><button id="go"></button>',script}),{...input,selector:'button#go'}).coreConfidence<.9);
 assert.ok(map(fixture({view:'<button id="go"></button>',script:'const document=window.fake;'+script})).coreConfidence<.9);
});
test('PartialView does not execute inherited ViewStart while ordinary View does',()=>{
 const s=fixture({action:'public object Index()=>PartialView();'});
 s.set('Portal/Views/_ViewStart.cshtml','@{Layout="_Shell";}');
 s.set('Portal/Views/Shared/_Shell.cshtml','<button id="layout" onclick="alert(1)"></button>');
 const mapper=createConfidenceMapper(s,{semantic:true});assert.ok(mapper(input).coreConfidence>=.9);assert.ok(mapper({...input,selector:'#layout'}).coreConfidence<.9);
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('()=>PartialView()','()=>View()'));
 assert.ok(map(s,{...input,selector:'#layout'}).coreConfidence>=.9);
});
test('SendAsync cannot reinterpret a shadowed HttpMethod or request type alias',()=>{
 const s=httpFixture('SendAsync(new HttpRequestMessage(HttpMethod.Get,"https://internal.invalid/api/stock"))',{before:'var HttpMethod=new {Get=System.Net.Http.HttpMethod.Post};'});
 assert.ok(map(s).coreConfidence<.9);
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('using Microsoft.AspNetCore.Mvc;','using HttpRequestMessage=Port.OtherRequest;using Microsoft.AspNetCore.Mvc;').replace('var HttpMethod=new {Get=System.Net.Http.HttpMethod.Post};','')+'\npublic class OtherRequest:System.Net.Http.HttpRequestMessage {public OtherRequest(System.Net.Http.HttpMethod m,string p):base(System.Net.Http.HttpMethod.Post,p){}}');
 assert.ok(map(s).coreConfidence<.9);
});
test('typed-client configuration cannot supply BaseAddress to a separate local HttpClient',()=>{
 const s=httpFixture('GetAsync("stock")',{before:'var separate=new HttpClient();'});
 s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace('var app=','builder.Services.AddHttpClient<Port.HarborController>(client=>client.BaseAddress=new System.Uri("https://internal.invalid/api/"));var app='));
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('await _client.GetAsync','await separate.GetAsync'));
 assert.ok(map(s).coreConfidence<.9);
 s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('await separate.GetAsync','await this._client.GetAsync'));
 assert.ok(map(s).coreConfidence>=.9);
});

const missingPkgProject=project.replace('</Project>','<ItemGroup><PackageReference Include="Offline.Unavailable" Version="999.0.0" /></ItemGroup></Project>');
test('T1: plain HTML and built-in asp-action rise when missing package is not imported as TagHelper',()=>{
  const s=fixture({view:'<a id="go" asp-controller="Harbor" asp-action="Result">Go</a>'});
  s.set('Portal/Portal.csproj',missingPkgProject);
  s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  assert.ok(map(s).coreConfidence>=.9);
  s.set('Portal/Views/Harbor/Index.cshtml','<form asp-controller="Harbor" asp-action="Result" method="post"><button id="go" type="submit">Go</button></form>');
  s.set('Portal/Controllers/HarborController.cs',s.get('Portal/Controllers/HarborController.cs').replace('[HttpGet("/result")]','[HttpPost("/Harbor/Result")]'));
  assert.ok(map(s,{...input,interaction:'submit'}).coreConfidence>=.9);
});
test('T1: missing package in @addTagHelper caps unprefixed views and honors @tagHelperPrefix',()=>{
  const s=fixture({view:'<button id="go" onclick="fetch(\'/result\')"></button>'});
  s.set('Portal/Portal.csproj',missingPkgProject);
  s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Offline.Unavailable');
  assert.ok(map(s).coreConfidence<.9);
  s.set('Portal/Views/_ViewImports.cshtml','@tagHelperPrefix th:\n@addTagHelper *, Offline.Unavailable');
  assert.ok(map(s).coreConfidence>=.9);
  s.set('Portal/Views/Harbor/Index.cshtml','<th:button id="go" onclick="fetch(\'/result\')"></th:button>');
  assert.ok(map(s,{...input,selector:'#go'}).coreConfidence<.9);
  s.set('Portal/Views/Harbor/Index.cshtml','<th:panel><button id="go" onclick="fetch(\'/result\')"></button></th:panel>');
  assert.ok(map(s).coreConfidence<.9);
});
test('T1: verified container-safe source TagHelper rises while output-suppressing TagHelper stays capped',()=>{
  const s=fixture({view:'<bank-card title="T"><button id="go" onclick="fetch(\'/result\')"></button></bank-card>'});
  s.set('Portal/Portal.csproj',missingPkgProject);
  s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Portal');
  s.set('Portal/TagHelpers/BankCardTagHelper.cs',`using Microsoft.AspNetCore.Razor.TagHelpers; namespace Port.TagHelpers;
[HtmlTargetElement("bank-card")] public class BankCardTagHelper : TagHelper {
  public string Title { get; set; } = "";
  public override void Process(TagHelperContext context, TagHelperOutput output) { output.TagName = "section"; output.PreContent.SetHtmlContent("<h2>x</h2>"); }
}`);
  assert.ok(map(s).coreConfidence>=.9);
  s.set('Portal/TagHelpers/BankCardTagHelper.cs',s.get('Portal/TagHelpers/BankCardTagHelper.cs').replace('output.TagName = "section";','output.SuppressOutput();'));
  assert.ok(map(s).coreConfidence<.9);
});
test('T2: observed environment UI retains proof; cache and conditional scripts stay capped',()=>{
  for(const [view,high] of[
    ['<environment include="Production"><button id="go" onclick="fetch(\'/result\')"></button></environment>',true],
    ['<cache><button id="go" onclick="fetch(\'/result\')"></button></cache>',false],
    ['<distributed-cache name="k"><button id="go" onclick="fetch(\'/result\')"></button></distributed-cache>',false]
  ]){
    const s=fixture({view});s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
    assert.equal(map(s).coreConfidence>=.9,high,view);
  }
  const p=fixture({view:'<partial name="_Part" />'});
  p.set('Portal/Portal.csproj',missingPkgProject);
  p.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  p.set('Portal/Views/Shared/_Part.cshtml','<button id="go" onclick="fetch(\'/result\')"></button>');
  assert.ok(map(p).coreConfidence>=.9);
  p.set('Portal/Views/Harbor/Index.cshtml','<environment include="Development"><partial name="_Part" /></environment>');
  assert.ok(map(p).coreConfidence>=.9,'observed UI presence in an environment partial does not penalize its inline handler');
  p.set('Portal/Views/Shared/_Part.cshtml','<button id="go" onclick="send()"></button><script>function send(){fetch("/result");}</script>');
  assert.ok(map(p).coreConfidence<.9);
  assert.ok(reasons(map(p)).includes('SCRIPT_MARKUP_CONDITIONAL'));
  p.set('Portal/Views/Shared/_Part.cshtml','<button id="go" onclick="fetch(\'/result\')"></button>');
  p.set('Portal/Views/Harbor/Index.cshtml','<partial name="@ViewBag.Part" /><button id="go" onclick="fetch(\'/result\')"></button>');
  assert.ok(map(p).coreConfidence<.9);
  p.set('Portal/Views/Harbor/Index.cshtml','<partial name="_Part" />');
  p.set('Portal/Views/Shared/_Part.cshtml','@addTagHelper *, Offline.Unavailable\n<button id="go" onclick="fetch(\'/result\')"></button>');
  assert.ok(map(p).coreConfidence<.9);
});
test('T3: unresolved @model with conditional Model branch stays below 0.90 while resolved @model rises',()=>{
  const s=fixture({view:'@model Offline.Unavailable.MissingVm\n@if (Model is SpecialVm) { <button id="go" onclick="fetch(\'/result\')"></button> }'});
  s.set('Portal/Portal.csproj',missingPkgProject);
  assert.ok(map(s).coreConfidence<.9);
  s.set('Portal/Models/KnownVm.cs','namespace Port.Models; public class KnownVm { public bool Active { get; set; } }');
  s.set('Portal/Views/Harbor/Index.cshtml','@model Port.Models.KnownVm\n<button id="go" onclick="fetch(\'/result\')"></button>');
  assert.ok(map(s).coreConfidence>=.9);
});
test('T4: switch and do-while around MapControllerRoute stay below 0.90',()=>{
  for(const registration of[
    'switch(args.Length){ case 1: app.MapDefaultControllerRoute(); break; }',
    'var route = args.Length switch { 1 => app.MapDefaultControllerRoute(), _ => null };',
    'do { app.MapDefaultControllerRoute(); } while (args.Length > 99);'
  ])assert.ok(map(fixture({registration})).coreConfidence<.9,registration);
});
test('COV2A: built-in TagHelpers require active import, honor tagHelperPrefix and removeTagHelper, and fall back to literal href/action',()=>{
  const unimported=fixture({view:'<a id="go" asp-controller="Harbor" asp-action="Result">Go</a>'});
  unimported.delete('Portal/_ViewImports.cshtml');
  assert.ok(map(unimported).coreConfidence<.9);
  const fallbackHref=fixture({view:'<a id="go" asp-controller="Wrong" asp-action="Wrong" href="/result">Go</a>'});
  fallbackHref.delete('Portal/_ViewImports.cshtml');
  assert.ok(map(fallbackHref).coreConfidence>=.9);
  const prefixed=fixture({view:'<a id="go" asp-controller="Harbor" asp-action="Result">Go</a>'});
  prefixed.set('Portal/Views/_ViewImports.cshtml','@tagHelperPrefix th:');
  assert.ok(map(prefixed).coreConfidence<.9);
  prefixed.set('Portal/Views/Harbor/Index.cshtml','<th:a id="go" asp-controller="Harbor" asp-action="Result">Go</th:a>');
  assert.ok(map(prefixed,{...input,selector:'a#go'}).coreConfidence>=.9);
  const removedForm=fixture({view:'<form method="post" asp-controller="Harbor" asp-action="Save"><button id="go" type="submit">Save</button></form>',action:'public object Index()=>View(); [HttpPost("/Harbor/Save")] public object Save()=>Ok();'});
  removedForm.set('Portal/Views/_ViewImports.cshtml','@removeTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.FormTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers');
  assert.ok(map(removedForm).coreConfidence<.9);
  const removedOther=fixture({view:'<form method="post" asp-controller="Harbor" asp-action="Save"><button id="go" type="submit">Save</button></form>',action:'public object Index()=>View(); [HttpPost("/Harbor/Save")] public object Save()=>Ok();'});
  removedOther.set('Portal/Views/_ViewImports.cshtml','@removeTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.CacheTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers');
  assert.ok(map(removedOther).coreConfidence>=.9);
  const removedMissingSpecific=fixture({view:'<button id="go" onclick="fetch(\'/result\')"></button>'});
  removedMissingSpecific.set('Portal/Portal.csproj',missingPkgProject);
  removedMissingSpecific.set('Portal/Views/_ViewImports.cshtml','@addTagHelper Some.CustomTagHelper, Offline.Unavailable\n@removeTagHelper Some.CustomTagHelper, Offline.Unavailable');
  assert.ok(map(removedMissingSpecific).coreConfidence>=.9);
});
test('COV2A: ViewComponent requires unique C# ViewComponent class and Default.cshtml',()=>{
  const missingClass=fixture({view:'@await Component.InvokeAsync("Ghost")'});
  missingClass.set('Portal/Views/Shared/Components/Ghost/Default.cshtml','<button id="go" onclick="fetch(\'/result\')"></button>');
  assert.ok(map(missingClass).coreConfidence<.9);
  assert.ok(reasons(map(missingClass)).includes('VIEW_COMPONENT_SELECTION_UNVERIFIED'));
  missingClass.set('Portal/GhostViewComponent.cs','using Microsoft.AspNetCore.Mvc; namespace Port; public class GhostViewComponent : ViewComponent { public IViewComponentResult Invoke() => View(); }');
  assert.ok(map(missingClass).coreConfidence>=.9);
});
test('COV2A: shared ID across partials or POST view-returning actions caps jQuery #id confidence and BCL @model types resolve',()=>{
  const s=fixture({view:'<button id="go"></button>',script:"$('#go').on('click',function(){fetch('/result');});",action:'public object Index()=>View(); [HttpPost("/other")] public object Other()=>View("Other");'});
  s.set('Portal/Views/Harbor/Other.cshtml','@{ Html.RenderPartial("_Dup"); }');
  s.set('Portal/Views/Shared/_Dup.cshtml','<button id="go"></button>');
  assert.ok(map(s).coreConfidence<.9);
  assert.ok(reasons(map(s)).includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'));
  const bcl=fixture({view:'@model DateOnly\n@if (Model != default) { <button id="go" onclick="fetch(\'/result\')"></button> }'});
  assert.ok(map(bcl).coreConfidence>=.9);
});
