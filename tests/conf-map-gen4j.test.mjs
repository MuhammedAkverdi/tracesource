import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {fixture as mvcFixture,input as mvcInput} from './conf-map-mvc5-fixtures.mjs';

const button='<button id="go" type="button"></button>';
const client="<script src='/js/client.js'></script>";
const registration="document.getElementById('go').addEventListener('click',function(){fetch('/harbor/send',{method:'POST'});});";
const view='Portal/Views/Harbor/Index.cshtml';
function check(markup,high){
  const sources=new Map([
    ['Portal/Portal.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Portal/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
    [view,markup],['Portal/wwwroot/js/client.js',registration]
  ]);
  const r=createConfidenceMapper(sources,{semantic:false,efModel:null})({id:'gen4j',page:'/harbor',selector:'#go',interaction:'click'});
  assert.equal(r.coreConfidence>=.9,high,JSON.stringify(r));
  if(!high)assert.ok(!r.links.some(l=>['HANDLER','ENDPOINT','WEB_ACTION'].includes(l.kind)&&l.confidence>=.9),JSON.stringify(r));
  else assert.ok(r.links.some(l=>l.kind==='HANDLER'&&l.confidence>=.9),JSON.stringify(r));
  return r;
}

// H01/H02: general boundary, regardless of invocation or C# string syntax.
const generated=[
  `@Html.Raw("${client}")`,
  `@(Html.Raw("${client}"))`,
  `@Html.Raw($"{Foo("x")}${client}")`,
  `@{Html.Raw("${client}");}`,
  `@{var s="${client}";}`,
  `@{var s=@"${client}";}`,
  `@{var s="""${client}""";}`,
  `@{var s=$"{Foo("x")}${client}";}`,
  `@try{var s=$"{Foo("x")}${client}";}finally{}`,
  `@using(Html.BeginForm()){var s=$"{Foo("x")}${client}";}`,
  `@{System.Func<object> f=()=>Html.Raw("${client}");}`,
  `@{object F()=>Html.Raw("${client}");}`,
  `@{object F()=>Html.Raw("${client}");F();}`,
  `@{ViewBag.Scripts=Html.Raw("${client}");}@ViewBag.Scripts`,
  `@{ViewData["Scripts"]="${client}";}@Html.Raw(ViewData["Scripts"])`,
  `@{System.Func<dynamic,object> f=@<text>${client}</text>;}@f(null)`,
  `@{System.Action f=()=>{${client}};}`,
  `@{var s="<script>${registration}</script>";}`,
  `@Html.Raw("<script>${registration}</script>")`,
  `@ViewData[$"{Foo("${client}")}"]`,
  `@Html.Foo("x").Raw($"{Foo("${client}")}")`,
  `@try{if(ViewBag.Flag){}var s=$"{Foo("${client}")}";}finally{}`
];
for(const [i,code] of generated.entries())test('gen4j generated script is never evidence '+i,()=>{
  check(button+code,false);
  // The generated occurrence cannot hide the later genuine include of the
  // same file, and cannot independently contribute a high handler link.
  check(button+code+client,true);
});

test('gen4j plain external and inline main-flow script provide evidence',()=>{
  check(button+client,true);
  check(button+`<script>${registration}</script>`,true);
  check(button+'@{var s="<script>";}',false);
});

for(const flow of [
  '@try{throw new System.Exception();}catch(System.Exception){}',
  '@try{throw new System.Exception();}catch{}',
  '@try{throw new System.InvalidOperationException();}catch(System.Exception e){}',
  '@try{throw new System.Exception();}catch(System.Exception){<p>recovered</p>}finally{var x=1;}',
  '@{try{throw new System.Exception();}catch(System.Exception){}}',
  '@try{try{throw new System.Exception();}finally{var x=1;}}catch(System.Exception){}'
])test('gen4j caught throw preserves subsequent markup: '+flow,()=>{
  const r=check(flow+button+client,true);
  assert.ok(!r.links.some(l=>l.reasons.includes('RAZOR_MARKUP_UNREACHABLE')));
});

for(const flow of [
  '@{throw new System.Exception();}',
  '@try{throw new System.Exception();}finally{var x=1;}',
  '@try{throw new System.Exception();}catch(System.InvalidOperationException){}',
  '@try{throw new System.Exception();}catch(System.Exception)when(ViewBag.Flag){}',
  '@try{throw new System.Exception();}catch(System.Exception){return;}',
  '@try{throw new System.Exception();}catch(System.Exception){}finally{return;}',
  '@try{throw new System.Exception();}catch(System.Exception){throw;}'
])test('gen4j uncaught or exiting recovery still blocks: '+flow,()=>{
  check(button+flow+client,false);
});

test('gen4j caught throw cannot prove markup after throw inside try or catch',()=>{
  check(button+'@try{throw new System.Exception();'+client+'}catch(System.Exception){}',false);
  check(button+'@try{throw new System.Exception();}catch(System.Exception){'+client+'}',false);
});

test('gen4j empty standalone while and do-while keep later main-flow script',()=>{
  for(const flow of ['@while(ViewBag.Done);','@while(false);','@{while(ViewBag.Done);}','@do{var x=1;}while(ViewBag.Done);'])check(button+flow+client,true);
});

test('gen4j actual while body remains conditional and a real exit still blocks',()=>{
  check(button+'@while(ViewBag.Done){'+client+'}',false);
  check(button+'@while(ViewBag.Done);@{return;}'+client,false);
});

test('gen4j C# bundle helper output is not plain script evidence',()=>{
  const s=mvcFixture();
  const run=()=>createConfidenceMapper(s,{semantic:false,efModel:null})(mvcInput).links.filter(l=>l.kind==='HANDLER'&&l.confidence>=.9);
  assert.equal(run().length,0);
  s.set('Web/Views/Shared/_Layout.cshtml',s.get('Web/Views/Shared/_Layout.cshtml').replace('@Scripts.Render("~/bundles/dock")','<script src="~/Scripts/dock.js"></script>'));
  assert.equal(run().length,1);
});
