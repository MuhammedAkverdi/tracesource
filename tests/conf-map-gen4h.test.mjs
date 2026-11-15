import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const button='<button id="go" type="button"></button>';
const client='<script src="/js/client.js"></script>';
const registration="document.getElementById('go').addEventListener('click',function(){fetch('/harbor/send',{method:'POST'});});";
const view='Portal/Views/Harbor/Index.cshtml';
function sources(markup=button+client){return new Map([
  ['Portal/Portal.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
  ['Portal/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
  ['Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
  [view,markup],['Portal/wwwroot/js/client.js',registration]
]);}
function check(s,high){
  const r=createConfidenceMapper(s,{semantic:false,efModel:null})({id:'gen4h',page:'/harbor',selector:'#go',interaction:'click'});
  assert.equal(r.coreConfidence>=.9,high,JSON.stringify(r));
  if(!high)assert.ok(!r.links.some(l=>['HANDLER','ENDPOINT','WEB_ACTION'].includes(l.kind)&&l.confidence>=.9),JSON.stringify(r));
  return r;
}

// H01: a return inside any Razor block kind ends the view's render.
for(const exit of [
  '@using(Html.BeginForm()){return;}',
  '@using (Html.BeginForm())\n{\n    return;\n}',
  '@lock(new object()){return;}',
  '@using(Html.BeginForm()){if(ViewBag.Flag){return;}}',
  '@lock(new object()){if(ViewBag.Flag){return;}}',
  '@try{<span/>}finally{return;}',
  '@try{return;}catch(System.Exception){<span/>}',
  '@using(Html.BeginForm()){throw new System.Exception();}'
])test('gen4h exit inside Razor block blocks later consumer: '+exit.replace(/\s+/g,' '),()=>{
  check(sources(button+exit+client),false);
  if(exit.startsWith('@lock(new object()){return'))check(sources(button+client+exit),true);
});

test('gen4h using directive and exit-free using/lock bodies stay positive',()=>{
  check(sources('@using System.Text\n'+button+client),true);
  check(sources('@using Alias = System.Text.StringBuilder;\n'+button+client),true);
  check(sources(button+'@using(Html.BeginForm()){<span/>}'+client),true);
  check(sources(button+'@lock(new object()){var x=1;}'+client),true);
});

// M01: return inside a deferred body does not end the view's render.
for(const deferred of [
  '@{void Helper(){return;}Helper();}',
  '@{static int Helper(int v){if(v>0){return 1;}return 0;}Helper(1);}',
  '@{async System.Threading.Tasks.Task Helper(){await System.Threading.Tasks.Task.Delay(1);return;}}',
  '@{System.Action action=()=>{return;};action();}',
  '@{System.Func<int,int> fn=(v)=>{if(v>0){return 1;}return 0;};fn(1);}',
  '@{System.Action action=delegate(){return;};action();}',
  '@{System.Action action=delegate{return;};action();}',
  '@functions{void Helper(){return;}}',
  '@functions{int Helper(int v){if(v>0){return 1;}return 0;}void Other(){return;}}',
  '@if(ViewBag.Flag){void Helper(){return;}Helper();}else{<span/>}'
])test('gen4h deferred return does not block later consumer: '+deferred,()=>{
  check(sources(button+deferred+client),true);
});

test('gen4h real exit next to a deferred return still blocks',()=>{
  for(const exit of [
    '@{void Helper(){return;}return;}',
    '@{System.Action action=()=>{return;};return;}',
    '@{System.Action action=()=>{return;};if(ViewBag.Flag){return;}}',
    '@functions{void Helper(){return;}}@{return;}',
    '@using(Html.BeginForm()){void Helper(){return;}return;}'
  ])check(sources(button+exit+client),false);
});
