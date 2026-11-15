import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {razorForeachBindings} from '../packages/multi-repo-workspace/src/confidence-razor-bindings.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const library='<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const button='<button id="go" onclick="send()">Go</button>';
const script='<script>function send(){fetch("/dock/result");}</script>';
const input={id:'cov2int3',page:'/dock',selector:'#go',interaction:'click'};
function fixture(view,route='result') {return new Map([
 ['Web/Web.csproj',project],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
 ['Web/Controllers/DockController.cs',`using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("${route}")]public object Result()=>Ok();[HttpPost("save")]public object Save()=>Ok();}`],
 ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Views/Dock/Index.cshtml',view]
]);}
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true,efModel:null})(i);
const ring=(r,k)=>r.links.find(l=>l.kind===k);
function confidence(s,expected,i=input){const r=map(s,i);assert.equal(r.coreConfidence>=.9,expected,JSON.stringify(r.links));return r;}
const reference=s=>s.set('Web/Web.csproj',project.replace('</Project>','<ItemGroup><ProjectReference Include="../Shared/Shared.csproj"></ProjectReference></ItemGroup></Project>'));

for(const attribute of ['names="Development"','include="Production"','exclude="Development"']) {
 test('environment handler emission is conditional: '+attribute,()=>{
  const s=fixture(button+`<environment ${attribute}>${script}</environment>`);
  const r=confidence(s,false);assert.ok(r.links.some(l=>l.reasons.includes('SCRIPT_MARKUP_CONDITIONAL')));
  s.set('Web/Views/Dock/Index.cshtml',`<environment ${attribute}>${button}</environment>`+script);
  const presence=confidence(s,true);assert.ok(!ring(presence,'HANDLER').reasons.includes('SCRIPT_MARKUP_CONDITIONAL'));
 });
}
for(const external of [false,true])test('identical scripts cover both supported environment branches: '+external,()=>{
 const body=external?'<script src="/js/send.js"></script>':script;
 const s=fixture(button+`<environment include="Development">${body}</environment><environment include="Production">${body}</environment>`);
 if(external)s.set('Web/wwwroot/js/send.js','function send(){fetch("/dock/result");}');
 confidence(s,true);
 s.set('Web/Views/Dock/Index.cshtml',button+`<environment include="Development">${body}</environment>`);confidence(s,false);
 s.set('Web/Views/Dock/Index.cshtml',button+`<environment exclude="Production">${body}</environment><environment include="Production">${body}</environment>`);confidence(s,true);
 s.set('Web/Views/Dock/Index.cshtml',button+`<environment include="Development">${body}</environment>@if(Model.Enabled){<environment include="Production">${body}</environment>}`);confidence(s,false);
});

test('environment conditions propagate through a partial call site',()=>{
 const s=fixture(button+'<environment names="Development">@await Html.PartialAsync("_Handler")</environment>');
 s.set('Web/Views/Dock/_Handler.cshtml',script);confidence(s,false);
});
test('repeated unconditional inline declarations retain ambiguity',()=>confidence(fixture(button+script+script),false));

test('VC discovery filters imports before short-name collisions, including paired ProjectReference',()=>{
 const s=fixture('<vc:status>'+button.replace('send()','fetch(\'/dock/result\')')+'</vc:status>');reference(s);
 s.set('Shared/Shared.csproj',library);
 s.set('Shared/StatusViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Shared;public class StatusViewComponent:ViewComponent{public IViewComponentResult Invoke()=>View();}');
 s.set('Web/StatusViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Other;public class StatusViewComponent:ViewComponent{public IViewComponentResult Invoke()=>View();}');
 s.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Shared');
 const r=confidence(s,false);assert.ok(ring(r,'UI').reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'));
 s.set('Web/Views/_ViewImports.cshtml',s.get('Web/Views/_ViewImports.cshtml')+'\n@addTagHelper *, Web');
 assert.ok(ring(confidence(s,false),'UI').reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'));
});

test('VC dotted Name uses the final short name (Razor GetShortName)',()=>{
 const s=fixture('<vc:b>'+button.replace('send()','fetch(\'/dock/result\')')+'</vc:b>');
 s.set('Web/Components/Status.cs','using Microsoft.AspNetCore.Mvc;[ViewComponent(Name="A.B")]public class Status:ViewComponent{public IViewComponentResult Invoke()=>View();}');
 s.set('Web/Views/_ViewImports.cshtml',s.get('Web/Views/_ViewImports.cshtml')+'\n@addTagHelper *, Web');
 assert.ok(ring(confidence(s,false),'UI').reasons.includes('VIEW_COMPONENT_BODY_SUPPRESSED'));
 s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replaceAll('vc:b','vc:a.b'));confidence(s,true);
});

test('VC ui.path supports a standard SDK library whose view is hosted in the app',()=>{
 const s=fixture('@await Component.InvokeAsync("Status")');reference(s);
 // A standard SDK library using ViewComponent still requires the MVC framework.
 s.set('Shared/Shared.csproj',library.replace('</Project>','<ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>'));
 s.set('Shared/StatusViewComponent.cs','using Microsoft.AspNetCore.Mvc;namespace Shared;public class StatusViewComponent:ViewComponent{public IViewComponentResult Invoke()=>View();}');
 s.set('Web/Views/Shared/Components/Status/Default.cshtml',button.replace('send()','fetch(\'/dock/result\')'));
 confidence(s,true);s.set('Web/Web.csproj',project);confidence(s,false);
});

for(const usingText of ['', 'using Shared.Internal;'])test('property chain uses declaration namespace imports: '+!!usingText,()=>{
 const s=fixture('@model App.Feature\n<a id="go" asp-action="Result" asp-route-id="@Model.Item.Id">Go</a>','result/{id}');reference(s);
 s.set('Shared/Shared.csproj',library);s.set('Shared/Item.cs','namespace Shared.Internal;public class OrderItem{public int Id{get;set;}}');
 s.set('Web/Feature.cs',`${usingText}namespace App;public class Feature{public OrderItem Item{get;set;}}`);
 confidence(s,!!usingText);
});
test('Razor @using scopes model lookup and does not import property declaration types',()=>{
 const s=fixture('@using App\n@model Feature\n<a id="go" asp-action="Result" asp-route-id="@Model.Item.Id">Go</a>','result/{id}');reference(s);
 s.set('Shared/Shared.csproj',library);s.set('Shared/Item.cs','namespace Shared.Internal;public class OrderItem{public int Id{get;set;}}');
 s.set('Web/Feature.cs','namespace App;public class Feature{public Shared.Internal.OrderItem Item{get;set;}}');confidence(s,true);
 s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml').replace('@using App\n',''));confidence(s,false);
});

for(const [name,prefix,suffix,high] of [
 ['C# comment escapes loop','@if(Model!=null){foreach(var row in Model){// <div data-x="\n}\n"></div>','}',false],
 ['Razor comment loop','@* @foreach(var row in Model){ *@','',false],
 ['C# comment loop','@{ // @foreach(var row in Model){\n}','',false],
 ['string fake loop','@{var text="@foreach(var row in Model){";}','',false],
 ['brace in string','@foreach(var row in Model){var text="}";','}',true],
 ['verbatim string','@foreach(var row in Model){var text=@"}";','}',true],
 ['raw string','@foreach(var row in Model){var text=""" } { """;','}',true],
 ['interpolated string nested literal','@foreach(var row in Model){var text=$"{"}"}";','}',true],
 ['interpolated escaped braces','@foreach(var row in Model){var text=$"{{}}";','}',true],
 ['comment close brace','@foreach(var row in Model){/* } <div x=" */','}',true],
 ['Razor comment close brace','@foreach(var row in Model){@* } *@','}',true]
 ,['markup quotes and URL','@foreach(var row in Model){<p>It\'s "{ }" https://example.invalid/</p>','}',true]
 ,['comparison cannot swallow closing scope','@foreach(var row in Model){var less=1<Model.Count; }','',false]
 ,['interpolated string scope escape','@if(Model!=null){foreach(var row in Model){var text=$"{"{"}";}','}',false]
])test('foreach lexical scope: '+name,()=>{
 const view='@model RowModel[]\n'+prefix+'<a id="go" asp-action="Result" asp-route-id="@row.Id">Go</a>'+suffix;
 const s=fixture(view,'result/{id}');s.set('Web/RowModel.cs','public class RowModel{public int Id{get;set;}}');confidence(s,high);
 const at=view.indexOf('<a id');assert.equal(razorForeachBindings(view,'view').some(b=>b.start<=at&&b.end>at),high);
});

for(const collection of ['RowModel[]','IList<RowModel>','IReadOnlyCollection<RowModel>'])test('foreach supported collection: '+collection,()=>{
 const s=fixture(`@model ${collection}\n@foreach(var row in Model){<a id="go" asp-action="Result" asp-route-id="@row.Id">Go</a>}`,'result/{id}');
 s.set('Web/RowModel.cs','public class RowModel{public int Id{get;set;}}');confidence(s,true);
});
for(const nullable of [false,true])test('enum dynamic parameter requires non-nullable source identity: '+nullable,()=>{
 const s=fixture('@model Feature\n<a id="go" asp-action="Result" asp-route-id="@Model.Status">Go</a>','result/{id}');
 s.set('Web/Feature.cs',`public enum Status{Draft,Active}public class Feature{public Status${nullable?'?':''} Status{get;set;}}`);confidence(s,!nullable);
});
test('a source enum named Guid cannot satisfy the framework guid constraint',()=>{
 const s=fixture('@model Feature\n<a id="go" asp-action="Result" asp-route-id="@Model.Id">Go</a>','result/{id:guid}');
 s.set('Web/Feature.cs','public enum Guid{Invalid,Draft}public class Feature{public Guid Id{get;set;}}');confidence(s,false);
});
test('explicit null Razor local is not a route expression witness',()=>{
 const s=fixture('@model Feature\n@{Feature item=null;}<a id="go" asp-action="Result" asp-route-id="@item.Id">Go</a>','result/{id}');
 s.set('Web/Feature.cs','public class Feature{public int Id{get;set;}}');confidence(s,false);
});

for(const type of ['string?','int?','int'])test('Razor Pages checks bound dynamic route expressions: '+type,()=>{
 const s=fixture('');s.set('Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddRazorPages();var app=b.Build();app.MapRazorPages();');
 s.set('Web/Pages/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
 s.set('Web/Pages/Start.cshtml','@page "/start"\n@model StartModel\n<a id="go" asp-page="/Result" asp-route-id="@Model.Code">Go</a>');
 s.set('Web/Pages/Result.cshtml','@page "/result/{id}"\n@model ResultModel');
 s.set('Web/Pages/Models.cs',`using Microsoft.AspNetCore.Mvc.RazorPages;public class StartModel:PageModel{public ${type} Code{get;set;}public void OnGet(){}}public class ResultModel:PageModel{public void OnGet(){}}`);
 confidence(s,type==='int',{...input,page:'/start'});
});

for(const [name,baseClass,action,high] of [
 ['generic class','[ValidateAntiForgeryToken]public abstract class BaseController<T>:Controller{}','[HttpPost("save")]public object Save()=>Ok();',false],
 ['override method','public abstract class BaseController<T>:Controller{[ValidateAntiForgeryToken]public virtual object Save()=>Ok();}','[HttpPost("save")]public override object Save()=>Ok();',false],
 ['ignore method','[ValidateAntiForgeryToken]public abstract class BaseController<T>:Controller{}','[IgnoreAntiforgeryToken][HttpPost("save")]public object Save()=>Ok();',true],
 ['ignore controller','[ValidateAntiForgeryToken]public abstract class BaseController<T>:Controller{}','[HttpPost("save")]public object Save()=>Ok();',true],
 ['overload ignored','public abstract class BaseController<T>:Controller{[IgnoreAntiforgeryToken]public virtual object Save(int x)=>Ok();[ValidateAntiForgeryToken]public virtual object Save()=>Ok();}','[HttpPost("save")]public override object Save()=>Ok();',false]
])test('effective antiforgery policy: '+name,()=>{
 const s=fixture('<form method="post" asp-action="Save" asp-antiforgery="false"><button id="go">Save</button></form>');
 s.set('Web/Controllers/DockController.cs',`using Microsoft.AspNetCore.Mvc;${baseClass}${name==='ignore controller'?'[IgnoreAntiforgeryToken]':''}[Route("dock")]public class DockController:BaseController<int>{[HttpGet]public object Index()=>View();${action}}`);
 const r=confidence(s,high);assert.equal(ring(r,'ENDPOINT').reasons.includes('ANTIFORGERY_TOKEN_UNVERIFIED'),!high);
});

for(const condition of ['@switch(Model.Status){case 0:','@if(Model.Item is object){'])test('resolved model UI presence is not penalized: '+condition,()=>{
 const s=fixture('@model Feature\n'+condition+button+'}'+script);
 s.set('Web/Feature.cs','public class Feature{public int Status{get;set;}public object Item{get;set;}}');confidence(s,true);
});

test('inherited antiforgery attributes of the same type are replaced before Order is applied',()=>{
 const s=fixture('<form method="post" asp-action="Save" asp-antiforgery="false"><button id="go">Save</button></form>');
 s.set('Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;[IgnoreAntiforgeryToken(Order=2000)]public abstract class BaseController:Controller{}[IgnoreAntiforgeryToken(Order=1000)][Route("dock")]public class DockController:BaseController{[HttpGet]public object Index()=>View();[ValidateAntiForgeryToken(Order=1500)][HttpPost("save")]public object Save()=>Ok();}');
 confidence(s,false);
});
