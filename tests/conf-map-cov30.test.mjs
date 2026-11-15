import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const view='Web/Views/Dock/Detail.cshtml',layout='Web/Views/Shared/_Layout.cshtml';
const library='<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>';
const form='<form id="form-dock-refresh" asp-controller="Dock" asp-action="Refresh" asp-route-id="@Model.Id" method="post"><button type="submit">Refresh</button></form>';
const section=`@section Scripts {
 <script>
 $(document).on('click', '#btn-dock-delete', function () {
   var selectedId = $(this).data('dock-id') || 101;
   $.ajax({ url: '@Url.Action("Delete", "Dock")', type: 'POST', data: { dockId: selectedId } });
 });
 </script>
}`;
function fixture(markup=form) {return new Map([
 ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapDefaultControllerRoute();'],
 ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Web/Models/DockModel.cs','public class DockModel { public int Id { get; set; } }'],
 ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;public class DockController:Controller{[HttpGet]public IActionResult Detail()=>View();[HttpPost]public IActionResult Refresh(int id)=>Ok();[HttpPost]public IActionResult Delete(int dockId)=>Ok();}'],
 [view,'@model DockModel\n@{Layout="_Layout";}\n'+markup],
 [layout,'@RenderBody()\n'+library+'\n@await RenderSectionAsync("Scripts", required: false)']
]);}
const button='<button id="btn-dock-delete" type="button" data-dock-id="@Model.Id">Delete</button>\n';
function run(s,kind='form') {return createConfidenceMapper(s,{semantic:true})({id:'synthetic',page:'/Dock/Detail',selector:kind==='form'?'form#form-dock-refresh button[type=submit]':'#btn-dock-delete',interaction:'click'});}
function high(r,kinds) {
 assert.ok(r.coreConfidence>=.9&&r.chainConfidence>=.9,JSON.stringify(r));
 for(const kind of kinds)assert.ok(r.links.some(l=>l.kind===kind&&l.confidence>=.9),kind+': '+JSON.stringify(r));
 const expected=kinds.includes('FORM')?'Refresh':'Delete';
 const action=r.links.find(l=>l.kind==='WEB_ACTION');
 assert.match(action.symbol,new RegExp('DockController\\.'+expected+'\\('));
 assert.equal(action.method,'POST');
 assert.match(action.route,new RegExp('^/Dock/'+expected+'(?:/|$)'));
}
function low(r) {assert.ok(r.coreConfidence<.9,JSON.stringify(r));assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9),JSON.stringify(r));}

test('COV30 A: TagHelper route id and anonymous unique submitter',()=>high(run(fixture()),['UI','FORM','ENDPOINT','WEB_ACTION']));
test('COV30 B: inline Scripts section after layout jQuery and body-only data fallback',()=>high(run(fixture(button+section),'section'),['UI','HANDLER','ENDPOINT','WEB_ACTION']));

for(const [name,markup] of [
 ['self-closing resolved partial before form','<partial name="_Note" model="Model"/>\n'+form],
 ['conditional sibling before form','@if(Model.Id > 0){<p>Available</p>}\n'+form],
 ['observed form inside Razor condition','@if(Model.Id > 0){\n'+form+'\n}'],
 ['conditional siblings and partial','@if(Model.Id > 0){<partial name="_Note" model="Model"/>}\n'+form]
])test('COV30 A composition: '+name,()=>{const s=fixture(markup);s.set('Web/Views/Dock/_Note.cshtml','@model DockModel\n<p>Note</p>');high(run(s),['UI','FORM','ENDPOINT','WEB_ACTION']);});

test('COV30 B composition: conditional sibling and resolved partial do not suppress later section',()=>{
 const s=fixture('@if(Model.Id > 0){<partial name="_Note" model="Model"/>}\n'+button+section);
 s.set('Web/Views/Dock/_Note.cshtml','@model DockModel\n<p>Note</p>');
 high(run(s,'section'),['UI','HANDLER','ENDPOINT','WEB_ACTION']);
});

for(const kind of ['form','section'])test('COV30 literal routing with async Task<IActionResult>: '+kind,()=>{
 const s=fixture(kind==='form'?form:button+section);
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs')
   .replace('using Microsoft.AspNetCore.Mvc;','using Microsoft.AspNetCore.Mvc;using System.Threading.Tasks;')
   .replace('public IActionResult Refresh(int id)=>Ok();','public async Task<IActionResult> Refresh(int id){await Task.CompletedTask;return Ok();}')
   .replace('public IActionResult Delete(int dockId)=>Ok();','public async Task<IActionResult> Delete(int dockId){await Task.CompletedTask;return Ok();}'));
 high(run(s,kind),['UI',kind==='form'?'FORM':'HANDLER','ENDPOINT','WEB_ACTION']);
});

for(const kind of ['form','section'])test('COV30 literal TagHelper and Url.Action attribute routing: '+kind,()=>{
 const s=fixture(kind==='form'?form:button+section);
 s.set('Web/Program.cs',s.get('Web/Program.cs').replace('app.MapDefaultControllerRoute()','app.MapControllers()'));
 s.set('Web/Controllers/DockController.cs',s.get('Web/Controllers/DockController.cs')
   .replace('public class DockController','[Route("Dock")]public class DockController')
   .replace('[HttpGet]','[HttpGet("Detail")]')
   .replace('[HttpPost]public IActionResult Refresh','[HttpPost("Refresh/{id:int}")]public IActionResult Refresh')
   .replace('[HttpPost]public IActionResult Delete','[HttpPost("Delete")]public IActionResult Delete'));
 high(run(s,kind),['UI',kind==='form'?'FORM':'HANDLER','ENDPOINT','WEB_ACTION']);
});

for(const [name,edit] of [
 ['no MVC TagHelpers',s=>s.delete('Web/Views/_ViewImports.cshtml')],
 ['dynamic action',s=>s.set(view,s.get(view).replace('asp-action="Refresh"','asp-action="@ViewBag.Action"'))],
 ['two matching submitters with different destinations',s=>s.set(view,s.get(view).replace('</form>','<button type="submit" formaction="/Dock/Delete">Delete</button></form>'))]
])test('COV30 A fail-closed: '+name,()=>{const s=fixture();edit(s);low(run(s));});

for(const [name,edit] of [
 ['missing RenderSection',s=>s.set(layout,'@RenderBody()'+library)],
 ['conditional RenderSection',s=>s.set(layout,'@RenderBody()'+library+'@if(flag){@await RenderSectionAsync("Scripts", required:false)}')],
 ['jQuery after section',s=>s.set(layout,'@RenderBody()@await RenderSectionAsync("Scripts",required:false)'+library)],
 ['missing jQuery',s=>s.set(layout,'@RenderBody()@await RenderSectionAsync("Scripts",required:false)')],
 ['dynamic Url.Action',s=>s.set(view,s.get(view).replace('"Delete", "Dock"','ViewBag.Action, "Dock"'))],
 ['duplicate section',s=>s.set(view,s.get(view)+'\n'+section)],
 ['section in partial',s=>{s.set('Web/Views/Dock/_Buttons.cshtml',section);s.set(view,'@model DockModel\n@{Layout="_Layout";}\n'+button+'@await Html.PartialAsync("_Buttons")');}]
])test('COV30 B fail-closed: '+name,()=>{const s=fixture(button+section);edit(s);low(run(s,'section'));});
