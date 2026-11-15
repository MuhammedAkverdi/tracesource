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
  const r=createConfidenceMapper(s,{semantic:false,efModel:null})({id:'gen4i',page:'/harbor',selector:'#go',interaction:'click'});
  assert.equal(r.coreConfidence>=.9,high,JSON.stringify(r));
  if(!high)assert.ok(!r.links.some(l=>['HANDLER','ENDPOINT','WEB_ACTION'].includes(l.kind)&&l.confidence>=.9),JSON.stringify(r));
  return r;
}

// H01: a script inside a deferred body (template delegate, helper, lambda...) is not rendered.
for(const deferred of [
  '@{System.Func<dynamic,object> t=@<text>'+client+'</text>;}',
  '@{System.Func<dynamic,object> t=@<div><div></div>'+client+'</div>;}',
  '@{System.Func<dynamic,object> t=item=>@<text>'+client+'</text>;}',
  '@{System.Action action=()=>{WriteLiteral("x");};System.Func<dynamic,object> t=@<text>'+client+'</text>;}',
  '@helper Show(){'+client+'}',
  '@functions{System.Func<dynamic,object> T=@<text>'+client+'</text>;}'
])test('gen4i script inside deferred body is not a rendered consumer: '+deferred.slice(0,60),()=>{
  check(sources(button+deferred),false);
});

test('gen4i unterminated template delegate fails closed for later markup',()=>{
  check(sources(button+'@{System.Func<dynamic,object> t=@<text>}'+client),false);
});

test('gen4i template delegate declared but script rendered in the main flow stays positive',()=>{
  check(sources(button+'@{System.Func<dynamic,object> t=@<text><span></span></text>;}'+client),true);
  check(sources(button+'@{System.Func<dynamic,object> t=@<text><span></span></text>;}'+client+'@{System.Func<dynamic,object> u=@<text>'+client+'</text>;}'),true);
});

// M01: a return inside a template delegate does not end the view's render.
for(const deferred of [
  '@{System.Func<dynamic,object> t=@<text>@{return;}</text>;}',
  '@{System.Func<dynamic,object> t=@<text>@if(ViewBag.Flag){return;}</text>;}',
  '@{System.Func<dynamic,object> t=@<div>@{throw new System.Exception();}</div>;}',
  '@helper Show(){@{return;}}'
])test('gen4i return inside template delegate keeps later outer script: '+deferred,()=>{
  check(sources(button+deferred+client),true);
});

test('gen4i real exit next to a template delegate still blocks',()=>{
  check(sources(button+'@{System.Func<dynamic,object> t=@<text>@{return;}</text>;return;}'+client),false);
});

// M02: try/catch/finally without return/throw does not hide later markup.
for(const flow of [
  '@try{var x=1;}catch(System.Exception){var y=2;}',
  '@try{<span></span>}catch(System.Exception){<em></em>}finally{<b></b>}',
  '@try{var x=1;}finally{var y=2;}',
  '@{try{var x=1;}catch(System.Exception e){var y=2;}}',
  '@try{var x=1;}catch(System.Exception){}catch{}',
  '@do{var x=1;}while(false);',
  '@{do{var x=1;}while(false);}'
])test('gen4i returnless flow keeps later script: '+flow,()=>{
  check(sources(button+flow+client),true);
});

test('gen4i script in try or finally body is rendered',()=>{
  check(sources(button+'@try{'+client+'}catch(System.Exception){<span></span>}'),true);
  check(sources(button+'@try{<span></span>}finally{'+client+'}'),true);
});

test('gen4i script in catch body is conditional',()=>{
  check(sources(button+'@try{<span></span>}catch(System.Exception){'+client+'}'),false);
  check(sources(button+'@{try{var x=1;}catch(System.Exception){'+client+'}}'),false);
});

test('gen4i exits in try/catch/finally still block',()=>{
  for(const flow of [
    '@try{return;}catch(System.Exception){<span></span>}',
    '@try{<span></span>}catch(System.Exception){return;}',
    '@try{<span></span>}finally{return;}',
    '@{do{return;}while(false);}'
  ])check(sources(button+flow+client),false);
});
