import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { getWebProjectOrigins, checkTargetProjectCors, parseNormalizedOrigin, verifyMvc5Routing } from '../packages/multi-repo-workspace/src/confidence-conventions.js';

const launch = url => JSON.stringify({profiles:{Web:{commandName:'Project',applicationUrl:url}}});
function host(code='', config={}) {
  return new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);'+code+'var app=builder.Build();app.MapDefaultControllerRoute();app.Run();'],
    ['Web/Properties/launchSettings.json',launch('http://localhost:5000')],
    ['Web/appsettings.json',JSON.stringify(config)]
  ]);
}
for (const [code,config,port] of [
  ['builder.WebHost.UseUrls("http://localhost:9000");',{},9000],
  ['',{Kestrel:{Endpoints:{Http:{Url:'http://localhost:9100'}}}},9100],
  ['builder.WebHost.UseUrls("http://localhost:9000");',{Kestrel:{Endpoints:{Http:{Url:'http://localhost:9100'}}}},9100]
]) test('Web binding precedence '+JSON.stringify([code,config]),()=>assert.deepEqual(getWebProjectOrigins(host(code,config),'Web').map(o=>o.port),[port]));
for (const code of ['builder.WebHost.UseUrls(port);','if(flag){builder.WebHost.UseUrls("http://localhost:9000");}'])
  test('Unproven web override cannot revive launch port '+code,()=>assert.deepEqual(getWebProjectOrigins(host(code),'Web'),[]));
test('Web profiles require consensus; inactive IIS settings do not supply browser origins',()=>{
  const s=host();
  s.set('Web/Properties/launchSettings.json',JSON.stringify({iisSettings:{iisExpress:{applicationUrl:'http://localhost:1234'}},profiles:{Web:{commandName:'Project',applicationUrl:'http://localhost:5000'}}}));
  assert.deepEqual(getWebProjectOrigins(s,'Web').map(o=>o.port),[5000]);
  const j=JSON.parse(s.get('Web/Properties/launchSettings.json'));j.profiles.Other={commandName:'Project',applicationUrl:'http://localhost:9000'};
  s.set('Web/Properties/launchSettings.json',JSON.stringify(j));assert.deepEqual(getWebProjectOrigins(s,'Web'),[]);
  j.profiles.Other={commandName:'IISExpress'};s.set('Web/Properties/launchSettings.json',JSON.stringify(j));assert.deepEqual(getWebProjectOrigins(s,'Web'),[]);
});
function core(registration, attribute=false){
  const s=host();
  s.set('Web/Program.cs','using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();'+registration+'app.Run();');
  s.set('Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{[HttpGet("/Home/Index")]public IActionResult Index()=>View();'+(attribute?'[HttpGet("api/secret")]':'')+'public IActionResult GetSecret()=>Ok();}');
  s.set('Web/Views/Home/Index.cshtml','<a id="go" href="'+(attribute?'/api/secret':'/Home/GetSecret')+'">go</a>');
  return s;
}
const run=(s,semantic=true)=>createConfidenceMapper(s,{semantic})({id:'route8',page:'/Home/Index',selector:'#go',interaction:'click'});
const secret=r=>r.links.some(l=>['WEB_ACTION','API_ACTION'].includes(l.kind)&&l.symbol?.includes('GetSecret')&&l.confidence>=.9);
const map='app.MapControllerRoute("main","{controller}/{action}");';
for(const [name,wrap] of [
  ['while',m=>'while(false){'+m+'}'],['for',m=>'for(int i=0;i<0;i++){'+m+'}'],
  ['foreach',m=>'foreach(var x in Array.Empty<string>()){'+m+'}'],['switch',m=>'switch(0){case 1:'+m+'break;}'],
  ['do',m=>'do{'+m+'}while(flag);'],['try',m=>'try{'+m+'}catch{}'],['if',m=>'if(false){'+m+'}']
]) test('Conditional conventional registration cannot confirm '+name,()=>assert.equal(secret(run(core(wrap(map)))),false));
test('Unconditional conventional registration still resolves',()=>{const r=run(core(map));assert.equal(secret(r),true,JSON.stringify(r.links.map(l=>({kind:l.kind,symbol:l.symbol,confidence:l.confidence,reasons:l.reasons}))));});
for(const registration of ['app.MapDefaultControllerRoute();',map,'app.MapControllers();'])
  test('Shared MVC endpoint data source activates attribute actions '+registration,()=>assert.equal(secret(run(core(registration,true))),true));
test('A dead custom registration does not disable an independently live default route',()=>{
 const s=core('while(false){app.MapControllerRoute("dead","orphan/{action}",new{controller="Home"});}app.MapDefaultControllerRoute();');
 assert.equal(secret(run(s)),true);
 s.set('Web/Views/Home/Index.cshtml','<a id="go" href="/orphan/GetSecret">go</a>');
 assert.equal(secret(run(s)),false);
});
test('Absent or conditional MVC data source does not activate attribute actions',()=>{
  assert.equal(secret(run(core('',true))),false);
  assert.equal(secret(run(core('while(false){app.MapDefaultControllerRoute();}',true))),false);
});
function mvc(body){return new Map([
  ['Web/Web.csproj','<Project/>'],['Web/Global.asax.cs','class App{void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
  ['Web/RouteConfig.cs','using System.Web.Mvc;class RouteConfig{public static void RegisterRoutes(RouteCollection routes){'+body+'}}'],
  ['Web/HomeController.cs','using System.Web.Mvc;public class HomeController:Controller{public object Index()=>View();[Route("trace.axd/hello")]public object GetSecret()=>null;}'],
  ['Web/Views/Home/Index.cshtml','<a id="go" href="/trace.axd/hello">go</a>']
]);}
test('MVC5 ignores mask attribute routes only when registered before attribute collection',()=>{
  const ignore='routes.IgnoreRoute("{resource}.axd/{*pathInfo}");',attr='routes.MapMvcAttributeRoutes();';
  const route='routes.MapRoute("default","{controller}/{action}");';
  assert.equal(secret(run(mvc(ignore+attr+route),false)),false);
  const r=run(mvc(attr+ignore+route),false);assert.equal(secret(r),true,JSON.stringify(r.links.map(l=>({kind:l.kind,symbol:l.symbol,confidence:l.confidence,reasons:l.reasons}))));
});
for(const mutation of ['routes.Clear();','routes.Insert(0,custom);','routes.Remove(custom);','routes.RemoveAt(0);'])
  test('MVC5 collection mutation remains unproven '+mutation,()=>assert.equal(verifyMvc5Routing('Web',mvc(mutation+'routes.MapMvcAttributeRoutes();'),{conventionalRoutes:[]}).proven,false));
function cors(origin,headers,request={}){
 const s=new Map([['Api/Api.csproj','<Project/>'],['Api/Program.cs','builder.Services.AddCors(o=>o.AddDefaultPolicy(p=>p.WithOrigins("'+origin+'").AllowAnyMethod().WithHeaders('+headers.map(h=>JSON.stringify(h)).join(',')+')));app.UseCors();app.MapControllers();']]);
 return checkTargetProjectCors(s,'Api',[parseNormalizedOrigin(request.webOrigin || origin)],{verb:'POST',hasJson:true,...request});
}
test('CORS explicit headers are case insensitive and require every proven request header',()=>{
 assert.equal(cors('http://localhost:5000',['Content-Type','X-Custom'],{customHeaders:true,headerNames:['x-custom']}).allowed,true);
 for(const headerNames of [['x-other'],['x-custom','x-other'],null,[]]) assert.equal(cors('http://localhost:5000',['Content-Type','X-Custom'],{customHeaders:true,headerNames}).allowed,false);
});
test('IPv6 CORS keeps browser origin identity',()=>{
 assert.equal(cors('http://[::1]:5000',['Content-Type']).allowed,true);
 assert.equal(cors('http://localhost:5000',['Content-Type'],{webOrigin:'http://[::1]:5000'}).allowed,false);
});
function browserRequest(script,policy='p.WithOrigins("http://localhost:5000").AllowAnyMethod().WithHeaders("X-Custom")',webCode=''){
 const s=core('app.MapDefaultControllerRoute();');
 s.set('Web/Program.cs',s.get('Web/Program.cs').replace('var app=builder.Build();',webCode+'var app=builder.Build();'));
 s.set('Web/Views/Home/Index.cshtml','<button id="go">go</button><script>document.getElementById("go").addEventListener("click",function(){'+script+'});</script>');
 s.set('Api/Api.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>');
 s.set('Api/Properties/launchSettings.json',launch('http://localhost:5001'));
 s.set('Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddCors(o=>o.AddDefaultPolicy(p=>'+policy+'));var app=builder.Build();app.UseRouting();app.UseCors();app.MapControllers();');
 s.set('Api/ValuesController.cs','using Microsoft.AspNetCore.Mvc;public class ValuesController:ControllerBase{[HttpPut("api/secret")]public IActionResult GetSecret()=>Ok();}');
 return s;
}
test('Fetch explicit CORS header reaches the action only with complete header permission',()=>{
 const fetch=headers=>'fetch("http://localhost:5001/api/secret",{method:"PUT",headers:'+headers+'});';
 assert.equal(secret(run(browserRequest(fetch('{"X-Custom":"a"}')))),true);
 for(const headers of ['{"X-Other":"a"}','{"X-Custom":"a","X-Other":"b"}','headers','{...headers,"X-Custom":"a"}'])
   assert.equal(secret(run(browserRequest(fetch(headers)))),false,headers);
});
test('Quoted header option keys carry the same explicit CORS permission',()=>{
 assert.equal(secret(run(browserRequest('fetch("http://localhost:5001/api/secret",{method:"PUT","headers":{"X-Custom":"a"}});'))),true);
 assert.equal(secret(run(browserRequest('fetch("http://localhost:5001/api/secret",{method:"PUT","headers":{"X-Other":"a"}});'))),false);
});
test('Duplicate or spread request options cannot prove a CORS header list',()=>{
 for(const options of ['{method:"PUT",headers:{"X-Custom":"a"},headers:{"X-Other":"b"}}','{method:"PUT",headers:{"X-Custom":"a"},...options}'])
  assert.equal(secret(run(browserRequest('fetch("http://localhost:5001/api/secret",'+options+');'))),false);
});
test('Browser origin follows UseUrls, preventing stale launch origin from passing CORS',()=>{
 const request='fetch("http://localhost:5001/api/secret",{method:"PUT"});';
 assert.equal(secret(run(browserRequest(request))),true);
 assert.equal(secret(run(browserRequest(request,undefined,'builder.WebHost.UseUrls("http://localhost:9000");'))),false);
});
