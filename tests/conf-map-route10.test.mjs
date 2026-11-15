import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper, disambiguateByPrecedence } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { conventionalActions, parseNormalizedOrigin } from '../packages/multi-repo-workspace/src/confidence-conventions.js';
import { appliedCorsPolicy } from '../packages/multi-repo-workspace/src/confidence-cors.js';
import { minimalActions } from '../packages/multi-repo-workspace/src/confidence-minimal.js';

const attr = (name, value = null) => ({ name, value, hasArguments: value !== null });
function corsApp(mapping = 'app.MapControllers();', routing = '') {
  return new Map([
    ['Api/Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"/>'],
    ['Api/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddCors(o=>{o.AddPolicy("Public",p=>p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader());o.AddPolicy("Private",p=>p.WithOrigins("http://localhost:9000").AllowAnyMethod().AllowAnyHeader());});var app=builder.Build();'+routing+'app.UseCors();'+mapping+'app.Run();']
  ]);
}
const check = (sources, action) => appliedCorsPolicy(sources, 'Api', [parseNormalizedOrigin('http://localhost:5000')], {verb:'POST',hasJson:true,action}, parseNormalizedOrigin);
const action = (controller, method) => ({type:{attributes:controller},method:{attributes:method}});

test('Minimal hosting auto-routing exposes named action CORS metadata without explicit UseRouting', () => {
  assert.equal(check(corsApp(), action([], [attr('EnableCors','Public')])).allowed, true);
});
test('Explicit UseRouting after UseCors still fails closed', () => {
  const s=corsApp();s.set('Api/Program.cs',s.get('Api/Program.cs').replace('app.UseCors();','app.UseCors();app.UseRouting();'));
  assert.equal(check(s,action([], [attr('EnableCors','Public')])).reason,'CORS_MIDDLEWARE_ORDER_UNVERIFIED');
});
test('Legacy hosting without UseRouting cannot prove endpoint CORS metadata', () => {
  const s=corsApp();s.set('Api/Program.cs',s.get('Api/Program.cs').replace('WebApplication.CreateBuilder(args)','Legacy.CreateBuilder(args)'));
  assert.equal(check(s,action([], [attr('EnableCors','Public')])).reason,'CORS_ENDPOINT_ROUTING_UNVERIFIED');
});
for (const [name,controller,method,allowed,reason] of [
  ['method enable overrides controller disable',[attr('DisableCors')],[attr('EnableCors','Public')],true],
  ['method disable overrides controller enable',[attr('EnableCors','Public')],[attr('DisableCors')],false,'CORS_DISABLED'],
  ['controller disable inherited',[attr('DisableCors')],[],false,'CORS_DISABLED'],
  ['method policy overrides controller policy',[attr('EnableCors','Private')],[attr('EnableCors','Public')],true],
  ['method rejecting policy overrides controller policy',[attr('EnableCors','Public')],[attr('EnableCors','Private')],false,'CORS_ORIGIN_FORBIDDEN'],
  ['mixed metadata at same level is unverified',[],[attr('DisableCors'),attr('EnableCors','Public')],false,'CORS_POLICY_AMBIGUOUS']
]) test('CORS metadata: '+name,()=>{
  const r=check(corsApp(),action(controller,method));assert.equal(r.allowed,allowed);if(reason)assert.equal(r.reason,reason);
});

for(const [label,first,second,winner] of [
  ['attribute default order precedes conventional literal',{route:'/calc/{id}'},{route:'/calc/special',conventional:true,order:1},0],
  ['conventional wins when attribute Order is larger',{route:'/calc/{id}',order:2},{route:'/calc/special',conventional:true,order:1},1],
  ['equal Order uses literal precedence',{route:'/calc/{id}',order:1},{route:'/calc/special',conventional:true,order:1},1],
  ['equal Order uses constrained precedence',{route:'/calc/{id}',order:1},{route:'/calc/{id:int}',conventional:true,order:1},1],
  ['conventional registration Order precedes pattern specificity',{route:'/calc/{id}',conventional:true,order:1},{route:'/calc/special',conventional:true,order:2},0],
  ['MVC5 registration order stays separate',{route:'/calc/{id}',conventional:true,mvc5:true,registrationOrder:0},{route:'/calc/special',conventional:true,mvc5:true,registrationOrder:1},0]
]) test('Endpoint routing: '+label,()=>assert.deepEqual(disambiguateByPrecedence([first,second],'/calc/special'),[winner?second:first]));
test('Equal endpoint Order and shape remain ambiguous',()=>{
  const candidates=[{route:'/calc/{id}',order:1},{route:'/calc/{slug}',order:1,conventional:true}];
  assert.equal(disambiguateByPrecedence(candidates,'/calc/special').length,2);
});
test('Unknown conventional registration Order cannot discard a competing endpoint',()=>{
  const candidates=[{route:'/calc/{id}',order:1},{route:'/calc/special',conventional:true,order:2,orderUnverified:true}];
  assert.equal(disambiguateByPrecedence(candidates,'/calc/special').length,2);
});

function mvcApp(first, second, maps='app.MapControllers();') {
  return new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();'+maps+'app.MapDefaultControllerRoute();app.Run();'],
    ['Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{public IActionResult Index()=>View();}'],
    ['Web/OneController.cs','using Microsoft.AspNetCore.Mvc;'+first],
    ['Web/TwoController.cs','using Microsoft.AspNetCore.Mvc;'+second],
    ['Web/Views/Home/Index.cshtml','<a id="go" href="/calc/special">go</a>']
  ]);
}
const map = s=>createConfidenceMapper(s)({id:'route10',page:'/Home/Index',selector:'#go',interaction:'click'});
function expectAction(s, expected, minimum = .9) {
  const r=map(s), links=r.links.filter(l=>l.kind==='WEB_ACTION'&&l.symbol?.startsWith(expected+'.'));
  assert.ok(links.some(l=>l.confidence>=minimum),JSON.stringify(r.links.map(l=>({kind:l.kind,symbol:l.symbol,confidence:l.confidence,reasons:l.reasons}))));
  assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&!l.symbol?.startsWith(expected+'.')&&l.confidence>=.9));
}
for(const [label,one,two,expected] of [
  ['controller Order inherited','[Route("calc",Order=2)]public class OneController:Controller{[HttpGet("{id}")]public IActionResult Read()=>Ok();}','[Route("calc",Order=1)]public class TwoController:Controller{[HttpGet("{id}")]public IActionResult Read()=>Ok();}','TwoController'],
  ['parameterless HttpGet inherits controller Order','[Route("calc/special",Order=2)]public class OneController:Controller{[HttpGet]public IActionResult Read()=>Ok();}','[Route("calc/special",Order=1)]public class TwoController:Controller{[HttpGet]public IActionResult Read()=>Ok();}','TwoController'],
  ['method Order overrides controller','[Route("calc",Order=-2)]public class OneController:Controller{[HttpGet("{id}",Order=3)]public IActionResult Read()=>Ok();}','[Route("calc",Order=1)]public class TwoController:Controller{[HttpGet("{id}")]public IActionResult Read()=>Ok();}','TwoController'],
  ['absolute method template ignores controller Order','[Route("ignored",Order=-2)]public class OneController:Controller{[HttpGet("/calc/{id}")]public IActionResult Read()=>Ok();}','[Route("calc",Order=-1)]public class TwoController:Controller{[HttpGet("{id}")]public IActionResult Read()=>Ok();}','TwoController'],
  ['each controller prefix retains its own Order','[Route("calc",Order=2)][Route("elsewhere",Order=-2)]public class OneController:Controller{[HttpGet("{id}")]public IActionResult Read()=>Ok();}','[Route("calc",Order=1)]public class TwoController:Controller{[HttpGet("{id}")]public IActionResult Read()=>Ok();}','TwoController']
])test('MVC composed route: '+label,()=>expectAction(mvcApp(one,two),expected));
for(const [order,expected] of [['','TwoController'],[',Order=2','TwoController'],[',Order=1','TwoController']])test('MVC conventional versus attribute effective Order '+(order||'default'),()=>{
  const s=mvcApp('public class OneController:Controller{[HttpGet("calc/{id}"'+order+')]public IActionResult Read()=>Ok();}','public class TwoController:Controller{public IActionResult Read()=>Ok();}', 'app.MapControllerRoute("special","calc/special",new{controller="Two",action="Read"});app.MapControllers();');
  expectAction(s,expected);
});
test('Core conventional registration order does not synthesize endpoint Order in any project',()=>{
  const s=mvcApp('public class OneController:Controller{public IActionResult Read()=>Ok();}','public class TwoController:Controller{}','app.MapControllerRoute("general","calc/{id}",new{controller="One",action="Read"});app.MapControllerRoute("special","calc/special",new{controller="One",action="Read"});');
  s.set('Api/Api.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>');
  s.set('Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();var app=builder.Build();app.MapControllerRoute("api","api/{id}",new{controller="Api",action="Read"});');
  s.set('Api/ApiController.cs','using Microsoft.AspNetCore.Mvc;public class ApiController:Controller{public IActionResult Read()=>Ok();}');
  const routes=conventionalActions(buildConfidenceCatalog(s,{semantic:false}),s);
  assert.deepEqual([...new Set(routes.filter(r=>r.type.file.startsWith('Web/')&&r.registration.kind==='MapControllerRoute').map(r=>r.order))],[undefined]);
  assert.deepEqual([...new Set(routes.filter(r=>r.type.file.startsWith('Api/')).map(r=>r.order))],[undefined]);
});

for(const [name,mapping,expected] of [
  ['selected named policy','app.MapPost("/data",()=>Results.Ok()).RequireCors("Public");',true],
  ['MapGet named policy','app.MapGet("/data",()=>Results.Ok()).RequireCors("Public");',true],
  ['policy after unrelated convention','app.MapPost("/data",()=>Results.Ok()).WithName("data").RequireCors("Public");',true],
  ['unrelated endpoint policy cannot leak','app.MapPost("/other",()=>Results.Ok()).RequireCors("Public");app.MapPost("/data",()=>Results.Ok());',false],
  ['selected rejecting policy','app.MapPost("/other",()=>Results.Ok()).RequireCors("Public");app.MapPost("/data",()=>Results.Ok()).RequireCors("Private");',false],
  ['dynamic policy fails closed','app.MapPost("/data",()=>Results.Ok()).RequireCors(policy);',false],
  ['duplicate metadata fails closed','app.MapPost("/data",()=>Results.Ok()).RequireCors("Public").RequireCors("Private");',false]
])test('Minimal API RequireCors: '+name,()=>{
  const s=corsApp(mapping), catalog=buildConfidenceCatalog(s,{semantic:false});
  const selected=minimalActions(catalog).find(a=>a.route==='/data');assert.ok(selected);
  assert.equal(check(s,selected).allowed,expected);
});

function crossOriginApp(mapping) {
  const s=corsApp(mapping), project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
  s.set('Api/Api.csproj',project);
  s.set('Api/Properties/launchSettings.json',JSON.stringify({profiles:{local:{commandName:'Project',applicationUrl:'http://localhost:5001'}}}));
  s.set('Web/Web.csproj',project);
  s.set('Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();app.Run();');
  s.set('Web/Properties/launchSettings.json',JSON.stringify({profiles:{local:{commandName:'Project',applicationUrl:'http://localhost:5000'}}}));
  s.set('Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{public IActionResult Index()=>View();}');
  s.set('Web/Views/Home/Index.cshtml','<button id="go" onclick=\'fetch("http://localhost:5001/data",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})\'>go</button>');
  return s;
}
const highApi = r=>r.links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.9);
for(const [name,mapping,allowed] of [
  ['selected policy','app.MapPost("/data",()=>Results.Ok()).RequireCors("Public");',true],
  ['policy on other endpoint','app.MapPost("/other",()=>Results.Ok()).RequireCors("Public");app.MapPost("/data",()=>Results.Ok());',false],
  ['rejecting policy','app.MapPost("/data",()=>Results.Ok()).RequireCors("Private");',false],
  ['dynamic policy','app.MapPost("/data",()=>Results.Ok()).RequireCors(policy);',false]
])test('UI to Minimal API CORS: '+name,()=>{
  const r=map(crossOriginApp(mapping));
  assert.equal(r.links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.88&&l.reasons.includes('CORS_PREFLIGHT_ALLOWED')),allowed,JSON.stringify(r.links.map(l=>({kind:l.kind,symbol:l.symbol,confidence:l.confidence,reasons:l.reasons}))));
});
for(const disable of [false,true])test('UI to controller named CORS with automatic routing, class DisableCors='+disable,()=>{
  const s=crossOriginApp('app.MapControllers();');
  s.set('Api/DataController.cs','using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Cors;'+(disable?'[DisableCors]':'')+'public class DataController:ControllerBase{[EnableCors("Public")][HttpPost("data")]public IActionResult Send()=>Ok();}');
  assert.equal(highApi(map(s)),true);
});
test('Dynamic Minimal API policy cannot fall back to permissive middleware default',()=>{
  const s=corsApp('app.MapPost("/data",()=>Results.Ok()).RequireCors(policy);');
  s.set('Api/Program.cs',s.get('Api/Program.cs').replace('o.AddPolicy("Public",','o.AddDefaultPolicy(p=>p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader());o.AddPolicy("Public",'));
  const selected=minimalActions(buildConfidenceCatalog(s,{semantic:false}))[0];
  assert.equal(check(s,selected).allowed,false);
});
test('Conditional MVC registration cannot prove relative endpoint Order',()=>{
  const s=mvcApp('public class OneController:Controller{[HttpGet("calc/{id}",Order=1)]public IActionResult Read()=>Ok();}','public class TwoController:Controller{public IActionResult Read()=>Ok();}', 'if(flag)app.MapDefaultControllerRoute();app.MapControllerRoute("special","calc/special",new{controller="Two",action="Read"});app.MapControllers();');
  assert.ok(!map(s).links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9));
});

for (const [label, attributes, expected] of [
  ['disabled action', [attr('DisableCors')], 'CORS_DISABLED'],
  ['rejecting action policy', [attr('EnableCors','Private')], 'CORS_ORIGIN_FORBIDDEN'],
  ['unconfigured action', [], 'CORS_POLICY_UNAPPLIED']
]) test('Unrelated conventional RequireCors cannot authorize '+label,()=>{
  const s=corsApp('app.MapControllerRoute("other","other",new{controller="Other",action="Read"}).RequireCors("Public");app.MapControllers();');
  const result=check(s,action(attributes,[]));
  assert.equal(result.allowed,false);assert.equal(result.reason,expected);
});

test('MapControllers RequireCors remains global and overrides controller metadata',()=>{
  assert.equal(check(corsApp('app.MapControllers().RequireCors("Public");'),action([attr('DisableCors')],[])).allowed,true);
});

for(const [selected,other,expected] of [['Public','Private',true],['Private','Public',false]])
test('Conventional RequireCors binds only selected route: '+selected,()=>{
  const s=corsApp('app.MapControllerRoute("data","data",new{controller="Data",action="Read"}).RequireCors("'+selected+'");app.MapControllerRoute("other","other",new{controller="Data",action="Read"}).RequireCors("'+other+'");');
  s.set('Api/DataController.cs','using Microsoft.AspNetCore.Mvc;public class DataController:Controller{public IActionResult Read()=>Ok();}');
  const selectedAction=conventionalActions(buildConfidenceCatalog(s,{semantic:false}),s).find(a=>a.route==='/data');
  assert.ok(selectedAction);assert.equal(check(s,selectedAction).allowed,expected);
});

test('Conditional global RequireCors cannot silently fall back to permissive middleware policy',()=>{
  const s=corsApp('if(flag)app.MapControllers().RequireCors("Private");app.MapControllers();');
  s.set('Api/Program.cs',s.get('Api/Program.cs').replace('app.UseCors();','app.UseCors("Public");'));
  assert.equal(check(s,action([],[])).reason,'CORS_REGISTRATION_UNVERIFIED');
});

test('Conditional conventional RequireCors cannot authorize endpoint',()=>{
  const s=corsApp('if(flag)app.MapControllerRoute("data","data",new{controller="Data",action="Read"}).RequireCors("Public");');
  s.set('Api/DataController.cs','using Microsoft.AspNetCore.Mvc;public class DataController:Controller{public IActionResult Read()=>Ok();}');
  const selectedAction=conventionalActions(buildConfidenceCatalog(s,{semantic:false}),s).find(a=>a.route==='/data');
  assert.ok(selectedAction);assert.equal(check(s,selectedAction).allowed,false);
});

for(const metadata of ['[DisableCors]','[EnableCors("Private")]'])
test('UI to controller cannot borrow unrelated conventional CORS: '+metadata,()=>{
  const s=crossOriginApp('app.MapControllerRoute("other","other",new{controller="Other",action="Read"}).RequireCors("Public");app.MapControllers();');
  s.set('Api/DataController.cs','using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Cors;'+metadata+'public class DataController:ControllerBase{[HttpPost("data")]public IActionResult Send()=>Ok();}');
  assert.equal(highApi(map(s)),false);
});

test('Conventional CORS source binding preserves CRLF line and column coordinates',()=>{
  const s=corsApp('app.MapControllerRoute("data","data",new{controller="Data",action="Read"}).RequireCors("Public");');
  s.set('Api/Program.cs',s.get('Api/Program.cs').replaceAll(';',';\r\n'));
  s.set('Api/DataController.cs','using Microsoft.AspNetCore.Mvc;public class DataController:Controller{public IActionResult Read()=>Ok();}');
  const selectedAction=conventionalActions(buildConfidenceCatalog(s,{semantic:false}),s).find(a=>a.route==='/data');
  assert.ok(selectedAction);assert.equal(check(s,selectedAction).allowed,true);
});
