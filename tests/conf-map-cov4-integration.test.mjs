import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const script = "<script>function send(){fetch('/harbor/send',{method:'POST'});}</script>";
const complementary = (first=script,second=script) => `<environment include="Development">${first}</environment><environment exclude="Development">${second}</environment>`;
function run(markup,ui='<button id="go" onclick="send()">Go</button>') {
  const sources = new Map([
    ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['App/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
    ['App/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("harbor")]public class HarborController:Controller{[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
    ['App/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['App/Views/Harbor/Index.cshtml',`${ui}${markup}`],
  ]);
  return createConfidenceMapper(sources,{semantic:false,efModel:null})({id:'cov4-integration',page:'/harbor',selector:'#go',interaction:'click'});
}

test('cov4/gen4 complementary environments retain named main-flow script evidence',()=>{
  const result=run(complementary());
  assert.ok(result.coreConfidence>=.9,JSON.stringify(result));
});
test('cov4/gen4 environment UI does not prove an unloaded jQuery library',()=>{
  const result=run("<script>$('#go').on('click',function(){fetch('/harbor/send',{method:'POST'});});</script>",
    '<environment include="Development"><button id="go">Go</button></environment>');
  assert.ok(result.coreConfidence<.9,JSON.stringify(result));
  assert.ok(result.links.some(l=>l.reasons.includes('JQUERY_LIBRARY_UNVERIFIED')),JSON.stringify(result));
});
for(const [name,markup] of [
  ['Razor branch',`@if(ViewBag.Enabled){${complementary()}}`],
  ['prior conditional return',`@if(ViewBag.Enabled){return;}${complementary()}`],
  ['conditional complementary include',`<environment exclude="Development">${script}</environment>@if(ViewBag.Enabled){<environment include="Development">${script}</environment>}`],
  ['conditional complementary exclude',`<environment include="Development">${script}</environment>@if(ViewBag.Enabled){<environment exclude="Development">${script}</environment>}`],
  ['template',`<template>${complementary()}</template>`],
  ['noscript',`<noscript>${complementary()}</noscript>`],
  ['different script attributes',complementary(script,script.replace('<script>','<script type="module">'))],
  ['different string literals',complementary(script.replace('/harbor/send','/harbor/ send'),script.replace('/harbor/send','/harbor/  send'))],
]) test('cov4/gen4 environment coverage does not bypass '+name,()=>{
  const result=run(markup);
  assert.ok(result.coreConfidence<.9,JSON.stringify(result));
  assert.ok(!result.links.some(l=>['HANDLER','ENDPOINT','WEB_ACTION'].includes(l.kind)&&l.confidence>=.9),JSON.stringify(result));
});
