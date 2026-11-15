import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'synthetic',page:'/harbor',selector:'#go',interaction:'click'};
const reasons=r=>r.links.flatMap(l=>l.reasons);
function fixture(view='<button type="button" id="go" onclick="alert(1)"></button>',area=''){
 const folder='Portal/'+(area?'Areas/'+area+'/':'')+'Views/Harbor/';
 return new Map([
  ['Portal/Portal.csproj',project],
  ['Portal/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
  ['Portal/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();builder.Services.AddHttpClient();var app=builder.Build();app.MapControllers();'],
  ['Portal/HarborController.cs',`using Microsoft.AspNetCore.Mvc;namespace Dock;${area?'[Area("'+area+'")]':''}[Route("harbor")]public class HarborController:Controller { [HttpGet]public object Index()=>View();[HttpGet("result")]public object Result()=>Ok(); }`],
  [folder+'Index.cshtml',view]
 ]);
}
const map=s=>createConfidenceMapper(s,{semantic:true,efModel:null})(input);
const high=s=>{const r=map(s);assert.ok(r.chainConfidence>=.9,JSON.stringify(r));return r;};
const low=s=>{const r=map(s);assert.ok(r.chainConfidence<.7,JSON.stringify(r));return r;};
test('B3-H01: Area view lookup excludes root controller folder, preserves legal shared and explicit paths',()=>{
 const s=fixture(undefined,'Staff'),file='Portal/Areas/Staff/Views/Harbor/Index.cshtml',view=s.get(file);
 s.delete(file);s.set('Portal/Views/Harbor/Index.cshtml',view);low(s);
 const inherited=new Map(s);inherited.set('Portal/HarborController.cs',inherited.get('Portal/HarborController.cs').replace('[Area("Staff")]','').replace('HarborController:Controller','HarborController:ScopedBaseController')+'\n[Area("Staff")]public abstract class ScopedBaseController:Controller {}');low(inherited);inherited.set(file,view);high(inherited);
 const unknown=new Map(s);unknown.set('Portal/HarborController.cs',unknown.get('Portal/HarborController.cs').replace('Area("Staff")','Area(Region)').replace('HarborController:Controller {','HarborController:Controller {private const string Region="Staff";'));low(unknown);
 const custom=fixture(undefined,'Staff');custom.set('Portal/CustomArea.cs','namespace Dock;public class AreaAttribute:System.Attribute {public AreaAttribute(string value){}}');low(custom);
 s.set(file,view);high(s);s.delete(file);
 s.set('Portal/Areas/Staff/Views/Shared/Index.cshtml',view);high(s);s.delete('Portal/Areas/Staff/Views/Shared/Index.cshtml');
 s.set('Portal/Views/Shared/Index.cshtml',view);high(s);s.delete('Portal/Views/Shared/Index.cshtml');
 s.set('Portal/HarborController.cs',s.get('Portal/HarborController.cs').replace('View()','View("~/Views/Harbor/Index.cshtml")'));high(s);
});
test('B3-H03: absent asp-area inherits the request area, explicit empty area clears it',()=>{
 const link='<a id="go" asp-controller="Restricted" asp-action="Dashboard"></a>',s=fixture(link);
 s.set('Portal/RestrictedController.cs','using Microsoft.AspNetCore.Mvc;namespace Dock;[Area("Staff"),Route("staff/restricted")]public class RestrictedController:Controller { [HttpGet("dashboard")]public object Dashboard()=>Ok(); }');
 low(s);s.set('Portal/Views/Harbor/Index.cshtml',link.replace('asp-action','asp-area="Staff" asp-action'));high(s);
 const ambient=fixture('<a id="go" asp-controller="Harbor" asp-action="Result"></a>','Staff');high(ambient);
 ambient.set('Portal/Areas/Staff/Views/Harbor/Index.cshtml','<a id="go" asp-area="" asp-controller="Harbor" asp-action="Result"></a>');low(ambient);
 const normal=fixture('<a id="go" asp-controller="Harbor" asp-action="Result"></a>');high(normal);
});
test('B3-H03: same-named controller from an unrelated application cannot supply TagHelper destination',()=>{
 const s=fixture('<a id="go" asp-area="Staff" asp-controller="Restricted" asp-action="Dashboard"></a>');
 s.set('Other/Other.csproj',project);s.set('Other/RestrictedController.cs','using Microsoft.AspNetCore.Mvc;namespace Elsewhere;[Area("Staff"),Route("staff/restricted")]public class RestrictedController:Controller { [HttpGet("dashboard")]public object Dashboard()=>Ok(); }');
 low(s);s.set('Portal/RestrictedController.cs',s.get('Other/RestrictedController.cs'));s.delete('Other/RestrictedController.cs');high(s);
});
function component(reference=''){
 const s=fixture('@await Component.InvokeAsync("Signal")');
 s.set('Shared/Shared.csproj','<Project Sdk="Microsoft.NET.Sdk.Razor"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AddRazorSupportForMvc>true</AddRazorSupportForMvc></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>');
 s.set('Shared/SignalViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Widgets;public class SignalViewComponent:ViewComponent {public IViewComponentResult Invoke()=>View();}');
 s.set('Shared/Views/Shared/Components/Signal/Default.cshtml','<button type="button" id="go" onclick="alert(1)"></button>');
 if(reference)s.set('Portal/Portal.csproj',project.replace('</Project>','<ItemGroup>'+reference+'</ItemGroup></Project>'));
 return s;
}
test('B3-H04: component templates require an active reference to an actual source RCL',()=>{
 low(component());
 high(component('<ProjectReference Include="../Shared/Shared.csproj" />'));
 low(component('<ProjectReference Include="../Shared/Shared.csproj" Condition="\'$(Configuration)\' == \'Release\'" />'));
 const web=component('<ProjectReference Include="../Shared/Shared.csproj" />');web.set('Shared/Shared.csproj',project);low(web);
 const disabled=component('<ProjectReference Include="../Shared/Shared.csproj" />');disabled.set('Shared/Shared.csproj',disabled.get('Shared/Shared.csproj').replace('</PropertyGroup>','<RazorCompileOnBuild>false</RazorCompileOnBuild></PropertyGroup>'));low(disabled);
 const wrongArea=component('<ProjectReference Include="../Shared/Shared.csproj" />');wrongArea.set('Shared/Areas/Other/Views/Shared/Components/Signal/Default.cshtml',wrongArea.get('Shared/Views/Shared/Components/Signal/Default.cshtml'));wrongArea.delete('Shared/Views/Shared/Components/Signal/Default.cshtml');low(wrongArea);
 const absolute=new Map([...component('<ProjectReference Include="/Widgets/Shared.csproj" />')].map(([file,text])=>[file.replace(/^Shared\//,'Portal/Widgets/'),text]));low(absolute);
 const local=component();local.set('Portal/Views/Shared/Components/Signal/Default.cshtml',local.get('Shared/Views/Shared/Components/Signal/Default.cshtml'));local.set('Portal/SignalViewComponent.cs',local.get('Shared/SignalViewComponent.cs'));local.delete('Shared/SignalViewComponent.cs');high(local);
});
function externalMenu(invocation='@await Component.InvokeAsync("Signal")'){
 const s=component('<ProjectReference Include="../src-external/Widgets/Shared.csproj" />');
 for(const [file,text]of [...s])if(file.startsWith('Shared/')){s.delete(file);s.set(file.replace(/^Shared\//,'src-external/Widgets/'),text);}
 s.set('Portal/Views/Harbor/Index.cshtml',invocation);
 s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Shared');
 s.set('src-external/Widgets/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
 s.set('src-external/Widgets/Views/Shared/Components/Signal/Default.cshtml','<nav>\n<a id="go" asp-controller="Harbor" asp-action="Result">Result</a>\n</nav>');
 return s;
}
test('external referenced component links resolve in the rendering application for InvokeAsync and vc tags',()=>{
 for(const invocation of ['@await Component.InvokeAsync("Signal")','<vc:signal></vc:signal>']){
  const s=externalMenu(invocation),r=high(s);
  assert.equal(r.links[0].file,'src-external/Widgets/Views/Shared/Components/Signal/Default.cshtml');assert.equal(r.links[0].line,2);
  assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.file==='Portal/HarborController.cs'&&l.symbol.includes('Result')));
  s.set('Portal/Portal.csproj',project);low(s);
 }
});
test('vc component tags require imports and respect removals, prefixes and source project closure',()=>{
 const s=externalMenu('<vc:signal></vc:signal>');
 s.delete('Portal/Views/_ViewImports.cshtml');low(s);
 s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Shared\n@removeTagHelper *, Shared');low(s);
 s.set('Portal/Views/_ViewImports.cshtml','@* @addTagHelper *, Shared *@');low(s);
 s.set('Portal/Views/_ViewImports.cshtml','@addTagHelper *, Shared\n@tagHelperPrefix x:');low(s);
 s.set('Portal/Views/Harbor/Index.cshtml','<x:vc:signal></x:vc:signal>');high(s);
 s.set('Portal/Portal.csproj',project.replace('</Project>','<ItemGroup><ProjectReference Include="../src-external/Widgets/Shared.csproj" Condition="false" /></ItemGroup></Project>'));low(s);
});
test('external component lookup follows transitive references and keeps application overrides first',()=>{
 const s=externalMenu();
 s.set('Portal/Portal.csproj',project.replace('</Project>','<ItemGroup><ProjectReference Include="../Bridge/Bridge.csproj" /></ItemGroup></Project>'));
 s.set('Bridge/Bridge.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include="../src-external/Widgets/Shared.csproj" /></ItemGroup></Project>');high(s);
 s.set('Portal/Views/Shared/Components/Signal/Default.cshtml','<a id="go" href="/harbor/result">Local</a>');
 assert.equal(high(s).links[0].file,'Portal/Views/Shared/Components/Signal/Default.cshtml');
});
test('vc component tags never assume Default for an explicit different or dynamic template',()=>{
 for(const expression of ['View("Other")','View(templateName)']){
  const s=externalMenu('<vc:signal></vc:signal>');
  const file='src-external/Widgets/SignalViewComponent.cs';s.set(file,s.get(file).replace('View()',expression));low(s);
 }
});
test('vc component name collisions and matching source tag helpers stop template discovery',()=>{
 const collision=externalMenu('<vc:signal></vc:signal>');
 collision.set('Portal/SignalViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Local;public class SignalViewComponent:ViewComponent{public IViewComponentResult Invoke()=>View("Other");}');low(collision);
 const helper=externalMenu('<vc:signal></vc:signal>');
 helper.set('src-external/Widgets/SignalTagHelper.cs','using Microsoft.AspNetCore.Razor.TagHelpers;[HtmlTargetElement("vc:signal")]public class SignalTagHelper:TagHelper{public override void Process(TagHelperContext context,TagHelperOutput output){output.SuppressOutput();}}');low(helper);
});
test('B3-H04: assembly references bind a unique RCL identity, never an ambiguous same-name project',()=>{
 const s=component('<Reference Include="Shared"><HintPath>../lib/Shared.dll</HintPath></Reference>');high(s);
 s.set('Other/Other.csproj',s.get('Shared/Shared.csproj').replace('<TargetFramework>','<AssemblyName>Shared</AssemblyName><TargetFramework>'));low(s);
});
function http(url='https://service.invalid/api/items',urls='https://service.invalid'){
 const s=fixture('<a id="go" href="/harbor/send"></a>');
 s.set('Portal/HarborController.cs',s.get('Portal/HarborController.cs').replace('[HttpGet]','private readonly System.Net.Http.HttpClient client;public HarborController(System.Net.Http.HttpClient value){client=value;}[HttpGet("send")]public async System.Threading.Tasks.Task<object> Send(){await client.GetAsync("'+url+'");return Ok();}[HttpGet]'));
 s.set('Api/Api.csproj',project);s.set('Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();var app=builder.Build();app.MapControllers();');
 s.set('Api/ItemsController.cs','using Microsoft.AspNetCore.Mvc;namespace Remote;[Route("api/items")]public class ItemsController:Controller { [HttpGet]public object Read()=>Ok(); }');
 if(urls!==null)s.set('Api/appsettings.json',JSON.stringify({Urls:urls}));return s;
}
test('B3-H02: HttpClient URI origin must be declared by the unique target application',()=>{
 const missing=low(http(undefined,null));assert.ok(reasons(missing).includes('HTTPCLIENT_ORIGIN_UNVERIFIED'));assert.ok(!missing.links.some(l=>l.kind==='API_ACTION'&&l.file));
 const external=low(http('https://external.invalid/api/items'));assert.ok(reasons(external).includes('HTTPCLIENT_ORIGIN_MISMATCH'));assert.ok(!external.links.some(l=>l.kind==='API_ACTION'&&l.file));
 const r=high(http('https://service.invalid/api/items?token=never-output-this'));
 assert.ok(reasons(r).includes('HTTPCLIENT_API_ORIGIN_UNIQUE'));assert.ok(!JSON.stringify(r).includes('service.invalid'));assert.ok(!JSON.stringify(r).includes('never-output-this'));
});
test('B3-H02: scheme and port are part of origin, environment or host override stays unverified',()=>{
 high(http('https://service.invalid:5443/api/items','https://service.invalid:5443'));
 low(http('http://service.invalid/api/items'));low(http('https://service.invalid:5443/api/items'));
 const conflicting=http();conflicting.set('Api/appsettings.Production.json',JSON.stringify({Urls:'https://different.invalid'}));low(conflicting);
 const override=http();override.set('Api/Program.cs',override.get('Api/Program.cs').replace('var app=','builder.WebHost.UseUrls("https://different.invalid");var app='));low(override);
 const kestrel=http();kestrel.set('Api/appsettings.json',JSON.stringify({Urls:'https://service.invalid',Kestrel:{Endpoints:{Other:{Url:'https://different.invalid'}}}}));low(kestrel);
});
test('B3-H02: unknown competing application origin cannot be discarded to obtain a unique match',()=>{
 const s=http();s.set('Other/Other.csproj',project);s.set('Other/ItemsController.cs',s.get('Api/ItemsController.cs').replace('Remote','Other'));low(s);
 s.set('Other/appsettings.json',JSON.stringify({Urls:'https://elsewhere.invalid'}));high(s);
 s.set('Other/appsettings.json',JSON.stringify({Urls:'https://service.invalid'}));low(s);
});
