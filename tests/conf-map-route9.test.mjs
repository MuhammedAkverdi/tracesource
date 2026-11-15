import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { getProjectListeningOrigins, resolveOriginProject, checkTargetProjectCors, parseNormalizedOrigin } from '../packages/multi-repo-workspace/src/confidence-conventions.js';

const launch = url => JSON.stringify({profiles:{App:{commandName:'Project',applicationUrl:url}}});
function app(script, policy='p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()', verb='POST') {
  return new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();app.Run();'],
    ['Web/Properties/launchSettings.json',launch('http://localhost:5000')],
    ['Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{public IActionResult Index()=>View();}'],
    ['Web/Views/Home/Index.cshtml','<button id="go">go</button><script src="/lib/jquery.js"></script><script>document.getElementById("go").addEventListener("click",function(){'+script+'});</script>'],
    ['Web/wwwroot/lib/jquery.js',''],
    ['Api/Api.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Api/Properties/launchSettings.json',launch('http://localhost:5001')],
    ['Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddCors(o=>o.AddDefaultPolicy(p=>'+policy+'));var app=builder.Build();app.UseRouting();app.UseCors();app.MapControllers();app.Run();'],
    ['Api/DataController.cs','using Microsoft.AspNetCore.Mvc;public class DataController:ControllerBase{[Http'+verb[0]+verb.slice(1).toLowerCase()+'("api/data")]public IActionResult Send()=>Ok();}']
  ]);
}
const run = s => createConfidenceMapper(s)({id:'route9',page:'/Home/Index',selector:'#go',interaction:'click'});
const confirmed = r => r.links.some(l=>l.kind==='API_ACTION'&&l.symbol?.includes('Send')&&l.confidence>=.9);
const request = options => 'fetch("http://localhost:5001/api/data",'+options+');';
const explicit = 'p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader()';

test('Different launch and appsettings URL bindings fail closed for both origins',()=>{
  const s=app(request('{method:"POST",headers:{"Content-Type":"application/json"}}'));
  s.set('Api/appsettings.json',JSON.stringify({Urls:'http://localhost:9000'}));
  assert.deepEqual(getProjectListeningOrigins(s,'Api'),[]);
  for(const port of [5001,9000]) {
    assert.equal(resolveOriginProject(s,'http://localhost:'+port).ambiguous,true);
    s.set('Web/Views/Home/Index.cshtml',s.get('Web/Views/Home/Index.cshtml').replace(/localhost:\d+\/api/,'localhost:'+port+'/api'));
    const r=run(s);assert.equal(confirmed(r),false);
    assert.ok(r.links.some(l=>l.reasons?.includes('ORIGIN_LISTENING_AMBIGUOUS')));
  }
});
test('Identical launch and config URLs still prove the binding',()=>{
  const s=app('');s.set('Api/appsettings.json',JSON.stringify({URLS:'http://localhost:5001'}));
  assert.deepEqual(getProjectListeningOrigins(s,'Api').map(o=>o.port),[5001]);
});
test('Explicit code URL overrides conflicting launch and config URLs',()=>{
  const s=app('');s.set('Api/appsettings.json',JSON.stringify({Urls:'http://localhost:9000'}));
  s.set('Api/Program.cs',s.get('Api/Program.cs').replace('var app=', 'builder.WebHost.UseUrls("http://localhost:9100");var app='));
  assert.deepEqual(getProjectListeningOrigins(s,'Api').map(o=>o.port),[9100]);
});
for(const config of [
  {KESTREL:{ENDPOINTS:{Http:{URL:'http://localhost:9100'}}}},
  {'kEsTrEl:eNdPoInTs:Http:uRl':'http://localhost:9100'}
]) test('Kestrel configuration keys use .NET case-insensitive paths '+JSON.stringify(config),()=>{
  const s=app('');s.set('Api/appsettings.json',JSON.stringify(config));
  assert.deepEqual(getProjectListeningOrigins(s,'Api').map(o=>o.port),[9100]);
});
test('Conflicting profiles are ambiguous rather than proven absent',()=>{
  const s=app('');s.set('Api/Properties/launchSettings.json',JSON.stringify({profiles:{a:{commandName:'Project',applicationUrl:'http://localhost:5001'},b:{commandName:'Project',applicationUrl:'http://localhost:9000'}}}));
  assert.deepEqual(getProjectListeningOrigins(s,'Api'),[]);
  assert.equal(resolveOriginProject(s,'http://localhost:5001').ambiguous,true);
});
test('Profile consensus preserves browser origin identity for CORS',()=>{
  const s=app('');s.set('Web/Properties/launchSettings.json',JSON.stringify({profiles:{a:{commandName:'Project',applicationUrl:'http://localhost:5000'},b:{commandName:'Project',applicationUrl:'http://127.0.0.1:5000'}}}));
  assert.deepEqual(getProjectListeningOrigins(s,'Web'),[]);
});
for(const config of [{Kestrel:{Endpoints:{Http:{}}}},{Kestrel:{Endpoints:{Http:{Protocols:'Http2'}}}},{Urls:'http://localhost:5001',URLS:'http://localhost:9000'}])
  test('Invalid or duplicate binding configuration cannot revive launch ports '+JSON.stringify(config),()=>{
    const s=app('');s.set('Api/appsettings.json',JSON.stringify(config));
    assert.deepEqual(getProjectListeningOrigins(s,'Api'),[]);
  });
for(const [name,options] of [
  ['fetch include','{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"}}'],
  ['fetch quoted','{method:"POST","credentials":"include",headers:{"Content-Type":"application/json"}}']
]) for(const [policy,expected] of [
  ['p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()',false],
  [explicit,false],[explicit+'.AllowCredentials()',true],
  ['p.AllowAnyOrigin().AllowCredentials().AllowAnyMethod().AllowAnyHeader()',false]
]) test(name+' requires explicit origin and credentials permission '+policy,()=>assert.equal(confirmed(run(app(request(options),policy))),expected));
for(const mode of ['omit','same-origin']) test('Fetch '+mode+' accepts wildcard without credentials',()=>{
  assert.equal(confirmed(run(app(request('{method:"POST",credentials:"'+mode+'",headers:{"Content-Type":"application/json"}}')))),true);
});
for(const options of [
  '{method:"POST",credentials:mode,headers:{"Content-Type":"application/json"}}',
  '{method:"POST",credentials:"omit",credentials:"include",headers:{"Content-Type":"application/json"}}'
]) test('Unproven credential option cannot confirm '+options,()=>assert.equal(confirmed(run(app(request(options)))),false));
for(const [value,expected] of [['true',false],['false',true],['flag',false]]) test('jQuery xhrFields.withCredentials '+value,()=>{
  const script='$.ajax({url:"http://localhost:5001/api/data",method:"POST",contentType:"application/json",xhrFields:{withCredentials:'+value+'}});';
  assert.equal(confirmed(run(app(script))),expected);
});
test('jQuery transport without a loaded library remains unverified',()=>{
 const s=app('$.ajax({url:"http://localhost:5001/api/data",method:"POST",contentType:"application/json",xhrFields:{withCredentials:false}});');
 s.delete('Web/wwwroot/lib/jquery.js');
 const view='Web/Views/Home/Index.cshtml';s.set(view,s.get(view).replace('<script src="/lib/jquery.js"></script>',''));
 assert.equal(confirmed(run(s)),false);
});
test('Credentialed simple request reaches action with unreadable response and DisableCors',()=>{
  const s=app(request('{credentials:"include"}'),explicit,'GET');
  s.set('Api/DataController.cs',s.get('Api/DataController.cs').replace('[HttpGet','[DisableCors][HttpGet'));
  const r=run(s);assert.equal(confirmed(r),true);
  assert.ok(r.links.some(l=>l.reasons?.includes('CORS_SIMPLE_REQUEST_SERVER_REACHABLE_RESPONSE_UNVERIFIED')));
  const cors=checkTargetProjectCors(s,'Api',[parseNormalizedOrigin('http://localhost:5000')],{verb:'GET',credentials:'include',action:{method:{attributes:[{name:'DisableCors'}]}}});
  assert.equal(cors.blocked,false);assert.equal(cors.responseReadable,false);
  assert.equal(cors.responseReason,'CORS_DISABLED');
});
test('XHR withCredentials must not bypass preflight policy',()=>{
  const script='var xhr=new XMLHttpRequest();xhr.open("POST","http://localhost:5001/api/data");xhr.withCredentials=true;xhr.setRequestHeader("Content-Type","application/json");xhr.send();';
  const r=run(app(script));assert.equal(confirmed(r),false);
  assert.ok(r.links.some(l=>l.reasons?.includes('CORS_CREDENTIALS_WILDCARD_ORIGIN')));
});
for(const [name,script] of [
  ['jquery','$.ajax({url:"http://localhost:5001/api/data",method:"POST",contentType:"application/json",xhrFields:{withCredentials:true}});'],
  ['axios','axios.post("http://localhost:5001/api/data",{}, {withCredentials:true});']
]) for(const [policy,expected] of [[explicit,false],[explicit+'.AllowCredentials()',true]])
  test(name+' credentialed preflight '+policy,()=>assert.equal(confirmed(run(app(script,policy))),expected));
test('DisallowCredentials revokes a previous AllowCredentials',()=>{
  const s=app('',explicit+'.AllowCredentials().DisallowCredentials()');
  const result=checkTargetProjectCors(s,'Api',[parseNormalizedOrigin('http://localhost:5000')],{verb:'POST',hasJson:true,credentials:'include'});
  assert.equal(result.allowed,false);assert.equal(result.reason,'CORS_CREDENTIALS_NOT_ALLOWED');
});
test('Invalid wildcard plus credentials policy cannot confirm even a simple request',()=>{
  assert.equal(confirmed(run(app(request('{}'),'p.AllowAnyOrigin().AllowCredentials()','GET'))),false);
});
test('Dynamic fetch credentials are unverified even for a simple request',()=>{
  assert.equal(confirmed(run(app(request('{credentials:mode}'),explicit,'GET'))),false);
});
test('A same-origin credentialed request needs no CORS permission',()=>{
  const s=app('');const origin=parseNormalizedOrigin('http://localhost:5001');
  const r=checkTargetProjectCors(s,'Api',[origin],{verb:'POST',hasJson:true,credentials:'include',targetOrigin:origin.browserKey});
  assert.equal(r.allowed,true);assert.equal(r.requiresPreflight,false);
});
