import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {fixture as mvc5Fixture,input as mvc5Input} from './conf-map-mvc5-fixtures.mjs';

const button='<button id="go" onclick="send()">Go</button>';
const script='<script>function send(){fetch("/dock/result");}</script>';
const input={id:'rendered',page:'/dock',selector:'#go',interaction:'click'};
function fixture(markup){return new Map([
 ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
 ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("result")]public object Result()=>Ok();}'],
 ['Web/Views/Dock/Index.cshtml',markup]
]);}
const map=s=>createConfidenceMapper(s,{semantic:true})(input);
const high=s=>{const r=map(s);assert.ok(r.coreConfidence>=.9,JSON.stringify(r.links));};
const low=s=>{const r=map(s);assert.ok(r.coreConfidence<.9,JSON.stringify(r.links));};

for(const [name,wrap] of [
 ['if',x=>`@if(Model.Enabled){${x}}`],
 ['switch',x=>`@switch(Model.Mode){case 1:${x} break;default:<span>Other</span> break;}`],
 ['foreach',x=>`@foreach(var row in Model.Items){${x}}`],
 ['for',x=>`@for(var i=0; i < Model.Count; i++){${x}}`],
 ['while',x=>`@while(Model.Enabled){${x}}`]
]){
 test('rendered UI presence retains its unique chain in '+name,()=>{
  for(const model of ['@model dynamic\n','']) high(fixture(model+wrap(button)+script));
 });
 test('conditional handler declaration remains unverified in '+name,()=>{
  const s=fixture('@model dynamic\n'+button+wrap(script));low(s);
  const r=map(s);assert.ok(r.links.some(l=>l.reasons.includes('SCRIPT_MARKUP_CONDITIONAL')),JSON.stringify(r.links));
 });
 test('conditional handler registration remains unverified in '+name,()=>{
  low(fixture('@model dynamic\n<button id="go">Go</button>'+wrap('<script>document.getElementById("go").addEventListener("click",function(){fetch("/dock/result");});</script>')));
 });
}
test('literal branches retain the main-flow plain script proof requirement',()=>{
 for(const branch of ['@if(true){'+script+'}','@if(false){<span>Other</span>}else{'+script+'}']) {
  low(fixture(button+branch));
  low(fixture(button+branch+script));
  high(fixture(button+branch.replaceAll('send','other')+script));
 }
 low(fixture(button+'@if(false){'+script+'}'));
});
test('branch-dependent duplicate selector remains ambiguous',()=>{
 low(fixture('@if(Model.Enabled){'+button+'}else{'+button.replace('send()','other()')+'}'+script));
});
test('unavailable explicit model type blocks even unconditional UI',()=>{
 const s=fixture('@model Offline.Feature\n'+button+script);low(s);
 assert.ok(map(s).links.some(l=>l.kind==='UI'&&l.reasons.includes('MODEL_TYPE_UNRESOLVED')));
});
test('conditional called helper script cannot certify an unconditional handler',()=>{
 low(fixture(button.replace('send()','handle()')+'<script>function handle(){send();}</script>@if(Model.Enabled){'+script+'}'));
});
test('conditional partial cannot supply an unconditional named handler',()=>{
 const s=fixture(button+'@if(Model.Enabled){@await Html.PartialAsync("_Handler")}');
 s.set('Web/Views/Dock/_Handler.cshtml',script);low(s);
});
test('unique UI in a branch-selected partial retains the unconditional handler',()=>{
 const s=fixture('@if(Model.Enabled){@await Html.PartialAsync("_Target")}else{@await Html.PartialAsync("_Other")}'+script);
 s.set('Web/Views/Dock/_Target.cshtml',button);
 s.set('Web/Views/Dock/_Other.cshtml','<span>Other</span>');high(s);
 s.set('Web/Views/Dock/_Other.cshtml',button.replace('send()','other()'));low(s);
});
test('external handler loaded unconditionally retains its proof',()=>{
 const s=fixture(button+'@if(Model.Enabled){<script src="/js/send.js"></script>}<script src="/js/send.js"></script>');
 s.set('Web/wwwroot/js/send.js','function send(){fetch("/dock/result");}');high(s);
 s.set('Web/Views/Dock/Index.cshtml',button+'@if(Model.Enabled){<script src="/js/send.js"></script>}');low(s);
});
test('a bundle supplied by a conditional partial requires its own render proof',()=>{
 const s=mvc5Fixture();
 s.set('Web/Views/Shared/_Layout.cshtml','<script src="/lib/jquery.js"></script>@RenderBody()');
 s.set('Web/Views/Dock/Index.cshtml','@model dynamic\n<button id="go" type="button"></button>\n@if(Model.Enabled){@await Html.PartialAsync("_Binding")}');
 s.set('Web/Views/Dock/_Binding.cshtml','@Scripts.Render("~/bundles/dock")');
 const run=()=>createConfidenceMapper(s,{semantic:true})(mvc5Input);
 const r=run();assert.ok(r.coreConfidence<.9);
 assert.ok(!r.links.some(l=>l.kind==='HANDLER'&&l.confidence>=.9));
 s.set('Web/Views/Dock/_Binding.cshtml','<script src="~/Scripts/dock.js"></script>');
 const plain=run();assert.ok(plain.coreConfidence<.9);
 assert.ok(plain.links.some(l=>l.kind==='HANDLER'&&l.reasons.includes('SCRIPT_MARKUP_CONDITIONAL')));
 s.set('Web/Views/Dock/Index.cshtml','<button id="go" type="button"></button>\n@await Html.PartialAsync("_Binding")');
 assert.ok(run().coreConfidence>=.9);
});
