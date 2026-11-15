import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {httpDestination} from '../packages/multi-repo-workspace/src/confidence-conventions.js';
import {selectWebApiActions} from '../packages/multi-repo-workspace/src/confidence-webapi.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

const button='<button id="go" type="button"></button>';
const client='<script src="/js/client.js"></script>';
const registration="document.getElementById('go').addEventListener('click',function(){fetch('/harbor/send',{method:'POST'});});";
const view='Portal/Views/Harbor/Index.cshtml',layout='Portal/Views/Shared/_Layout.cshtml';
function sources(markup=button+client){return new Map([
  ['Portal/Portal.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
  ['Portal/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
  ['Portal/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("harbor")]public class HarborController:Controller {[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
  [view,markup],['Portal/wwwroot/js/client.js',registration]
]);}
function check(s,high){
  const r=createConfidenceMapper(s,{semantic:false,efModel:null})({id:'gen4g',page:'/harbor',selector:'#go',interaction:'click'});
  assert.equal(r.coreConfidence>=.9,high,JSON.stringify(r));
  if(!high)assert.ok(!r.links.some(l=>['HANDLER','ENDPOINT','WEB_ACTION'].includes(l.kind)&&l.confidence>=.9),JSON.stringify(r));
  return r;
}
for(const exit of ['@{return;}','@if(ViewBag.Flag){return;}','@{if(ViewBag.Flag){return;}}','@if(ViewBag.Flag){return;}else{<span/>}','@if(ViewBag.Flag){throw new System.Exception();}']){
  test('gen4g earlier Razor exit blocks later consumer: '+exit,()=>{
    check(sources(button+exit+client),false);
    check(sources(button+exit+`<script>${registration}</script>`),false);
    check(sources(button+client+exit),true);
  });
}
test('gen4g partial exit is local but blocks later partial script',()=>{
  const s=sources(button+'@await Html.PartialAsync("_Events")');
  s.set('Portal/Views/Shared/_Events.cshtml','@{return;}'+client);check(s,false);
  s.set('Portal/Views/Shared/_Events.cshtml','@{return;}');s.set(view,button+'@await Html.PartialAsync("_Events")'+client);check(s,true);
  s.set(view,button+'@if(ViewBag.Flag){return;}@await Html.PartialAsync("_Events")');
  s.set('Portal/Views/Shared/_Events.cshtml',client);check(s,false);
});
test('gen4g section exit blocks later script without leaking to body',()=>{
  const s=sources('@{Layout="_Layout";}'+button+'@section Scripts {@{return;}'+client+'}');
  s.set(layout,'@RenderBody()@RenderSection("Scripts",required:false)');check(s,false);
  s.set(view,'@{Layout="_Layout";}'+button+'@section Scripts {@if(ViewBag.Flag){return;}'+client+'}');check(s,false);
  s.set(view,'@{Layout="_Layout";}'+button+'@section Scripts {@{return;}}'+client);check(s,true);
});
test('gen4g layout UI condition is independent of section render site',()=>{
  const s=sources('@{Layout="_Layout";}'+button+'@section Scripts {'+client+'}');
  for(const render of ['@RenderSection("Scripts",required:false)','@await RenderSectionAsync("Scripts",required:false)']){
    s.set(layout,'@if(ViewBag.Flag){<p>optional</p>}@RenderBody()'+render);check(s,true);
    s.set(layout,'@RenderBody()@if(ViewBag.Flag){'+render+'}');check(s,false);
    s.set(layout,'@RenderBody()@if(ViewBag.Flag){return;}'+render);check(s,false);
  }
});
test('gen4g unrelated markup, comments, and strings do not become exits',()=>{
  for(const before of ['@* @{return;} *@','<!-- @{return;} -->','@{var message="return;";}','@{ /* return; */ }','@if(ViewBag.Flag){<p>return;</p>}'])check(sources(button+before+client),true);
  check(sources(button+'@if(ViewBag.Flag){return;'+client+'}else{'+client+'}'),false);
});
test('gen4g definite exits contradict later UI while conditional presence remains valid',()=>{
  const inline='<button id="go" onclick="fetch(\'/harbor/send\',{method:\'POST\'})"></button>';
  assert.ok(check(sources('@{return;}'+inline),false).links.some(l=>l.reasons.includes('RAZOR_MARKUP_UNREACHABLE')));
  check(sources('@if(ViewBag.Flag){return;}'+inline),true);
  const s=sources('@{return;}@await Html.PartialAsync("_Button")');
  s.set('Portal/Views/Shared/_Button.cshtml',inline);check(s,false);
  s.set(view,'@{Layout="_Layout";}'+inline);s.set(layout,'@{return;}@RenderBody()');check(s,false);
});

const type={file:'Portal/Controller.cs'},httpSources=new Map([['Portal/Portal.csproj','<Project/>']]);
const catalog={types:[],httpClients:[]};
const actions=[{type,legacyApi:true,route:'/api/Ledger',requiredUri:[],name:'Get()'},{type,legacyApi:true,route:'/api/Ledger',requiredUri:['id'],name:'Get(int id)'}];
const destination=raw=>httpDestination({receiverType:'System.Net.Http.HttpClient',semantic:{status:'RESOLVED',framework:true},http:{verb:'GET',path:raw}},{type},catalog,httpSources);
test('gen4g dynamic query cannot select a single Web API overload',()=>{
  for(const raw of ['https://internal.invalid/api/Ledger?q={code}','https://internal.invalid/api/Ledger?{key}=2']){
    const request=destination(raw);assert.equal(request.dynamic,true);assert.deepEqual(selectWebApiActions(actions,request),[]);
  }
  for(const [query,expected] of [['q=x','Get()'],['q=&id=5','Get(int id)'],['q=%26id%3D5','Get()'],['q=%7Bcode%7D','Get()']]){
    const request=destination('https://internal.invalid/api/Ledger?'+query);assert.equal(request.dynamic,false);
    assert.deepEqual(selectWebApiActions(actions,request).map(a=>a.name),[expected]);
  }
});
for(const expression of ['$"https://internal.invalid/api/Ledger?q={code}"','"https://internal.invalid/api/Ledger?q="+code'])test('gen4g backend query expression preserves dynamic destination: '+expression,()=>{
  const s=sources();s.set('Portal/Controller.cs','using System.Net.Http;using System.Threading.Tasks;public class HarborController {private readonly HttpClient client;public HarborController(HttpClient value){client=value;}public async Task Send(string code){await client.GetAsync('+expression+');}}');
  const c=buildConfidenceCatalog(s,{semantic:false}),owner=c.types.find(t=>t.name==='HarborController'),method=owner.methods.find(m=>m.name==='Send');
  const call=method.calls.find(c=>c.name==='GetAsync');assert.ok(call?.http);
  const request=httpDestination(call,{type:owner},c,s);assert.equal(request.dynamic,true);assert.deepEqual(selectWebApiActions(actions,request),[]);
});
