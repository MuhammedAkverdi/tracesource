import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper, disambiguateByPrecedence, actionMatches, routeMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { conventionalActions, verifyMvc5Routing, resolveOriginProject, checkTargetProjectCors, parseNormalizedOrigin, getWebProjectOrigins, stripJsonComments, httpOriginStatus } from '../packages/multi-repo-workspace/src/confidence-conventions.js';
import { hostsControllerProject, coreAttributeRouting, sourceCalls } from '../packages/multi-repo-workspace/src/confidence-hosting.js';
import { corsHeaderSafelisted } from '../packages/multi-repo-workspace/src/confidence-cors.js';

function mvc(body = '') {
  return new Map([
    ['Web/Web.csproj', '<Project/>'],
    ['Web/Global.asax.cs', 'class App { void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);} }'],
    ['Web/RouteConfig.cs', 'using System.Web.Mvc; class RouteConfig { public static void RegisterRoutes(RouteCollection routes){' + body + '} }'],
    ['Web/HomeController.cs', 'using System.Web.Mvc; public class HomeController:Controller { public object Index()=>View(); [Route("custom/hello")] public object Hello()=>null; }'],
    ['Web/Views/Home/Index.cshtml', '<a id="go" href="/custom/hello">go</a>']
  ]);
}
const run = s => createConfidenceMapper(s, { semantic: false })({ id:'route4', page:'/Home/Index', selector:'#go', interaction:'click' });
const route = 'routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Home",action="Index",id=UrlParameter.Optional});';

test('MVC5 first matching conventional registration wins over literal specificity', () => {
  const candidates = [{mvc5:true,conventional:true,registrationOrder:0,route:'/shop/{category}'}, {mvc5:true,conventional:true,registrationOrder:1,route:'/shop/special'}];
  assert.deepEqual(disambiguateByPrecedence(candidates,'/shop/special'),[candidates[0]]);
});
test('MVC5 first route consumes the URL even when its action is absent', () => {
  const s=mvc('routes.MapRoute("Dead","custom/{name}",new{controller="Missing",action="Absent"});routes.MapRoute("Live","custom/hello",new{controller="Home",action="Hello"});'+route);
  assert.ok(!run(s).links.some(l=>l.kind==='WEB_ACTION' && l.symbol?.includes('Hello')));
});
test('MVC5 helper registrations follow call order and uncalled routes stay inactive', () => {
  const s=mvc('Helpers.Register(routes);routes.MapRoute("Special","custom/hello",new{controller="Home",action="Hello"});'+route);
  s.set('Web/Helpers.cs','using System.Web.Mvc;class Helpers { public static void Register(RouteCollection routes){routes.MapRoute("General","custom/{name}",new{controller="Missing",action="Absent"});} public static void Uncalled(RouteCollection routes){routes.MapRoute("Dead","custom/hello",new{controller="Home",action="Hello"});}}');
  assert.ok(!run(s).links.some(l=>l.kind==='WEB_ACTION' && l.symbol?.includes('Hello')));
  s.set('Web/RouteConfig.cs',s.get('Web/RouteConfig.cs').replace('Helpers.Register(routes);',''));
  assert.ok(run(s).links.some(l=>l.kind==='WEB_ACTION' && l.symbol?.includes('Hello') && l.confidence>=.9));
});
test('MVC5 standard constraints plus namespaces overload remains proven', () => {
  const s=mvc('routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Home",action="Index",id=UrlParameter.Optional},new{id="[0-9]+"},new[]{"App.Controllers"});');
  s.set('Web/HomeController.cs',s.get('Web/HomeController.cs').replace('public class','namespace App.Controllers; public class'));
  s.set('Web/Views/Home/Index.cshtml','<a id="go" href="/Home/Hello/123">go</a>');
  const r=run(s);
  assert.ok(r.links.some(l=>l.kind==='WEB_ACTION' && l.symbol?.includes('Hello') && l.confidence>=.9));
});
test('MVC5 named namespaces overload without constraints remains proven', () => {
  const s=mvc('routes.MapRoute("Default","{controller}/{action}/{id}",new{controller="Home",action="Index",id=UrlParameter.Optional},namespaces:new[]{"App.Controllers"});');
  s.set('Web/HomeController.cs',s.get('Web/HomeController.cs').replace('public class','namespace App.Controllers; public class'));
  s.set('Web/Views/Home/Index.cshtml','<a id="go" href="/Home/Hello/123">go</a>');
  assert.ok(run(s).links.some(l=>l.kind==='WEB_ACTION' && l.symbol?.includes('Hello') && l.confidence>=.9));
});
test('MVC5 earlier defaults consume a shortened URL even when the selected action is absent', () => {
  assert.equal(actionMatches({ route:'/Home', precedingConventionalRoutes:[{pattern:'{controller}/{action}/{id}',defaults:{controller:'Missing',action:'Absent'},optionalParameters:['id']}] },'/Home'),false);
});
test('MVC5 Route attributes activate only with unconditional MapMvcAttributeRoutes', () => {
  const s = mvc(route);
  assert.ok(!run(s).links.some(l => l.kind === 'WEB_ACTION' && l.symbol?.includes('Hello')));
  s.set('Web/Views/Home/Index.cshtml','<a id="go" href="/Home/Hello">go</a>');
  assert.ok(run(s).links.some(l => l.kind === 'WEB_ACTION' && l.symbol?.includes('Hello') && l.confidence >= .9));
  s.set('Web/Views/Home/Index.cshtml','<a id="go" href="/custom/hello">go</a>');
  s.set('Web/RouteConfig.cs',s.get('Web/RouteConfig.cs').replace(route,'routes.MapMvcAttributeRoutes();'+route));
  assert.ok(run(s).links.some(l => l.kind === 'WEB_ACTION' && l.symbol?.includes('Hello') && l.confidence >= .9));
  s.set('Web/RouteConfig.cs',s.get('Web/RouteConfig.cs').replace('routes.MapMvcAttributeRoutes();','if(flag) routes.MapMvcAttributeRoutes();'));
  assert.ok(!run(s).links.some(l => l.kind === 'WEB_ACTION' && l.symbol?.includes('Hello') && l.confidence >= .9));
});
test('Global RouteTable mutations stop conventional proof', () => {
  for(const mutation of ['RouteTable.Routes.Add(new CustomRoute());','RouteTable.Routes.Insert(0,new CustomRoute());','RouteTable.Routes.RemoveAt(0);','RouteTable.Routes[0]=other;','var alias=RouteTable.Routes;alias.Clear();']) {
    const s=mvc(route); s.set('Web/Global.asax.cs',s.get('Web/Global.asax.cs').replace(';}',';'+mutation+'}'));
    assert.equal(verifyMvc5Routing('Web',s,{}).proven,false,mutation);
  }
});
test('Unregistered AreaRegistration does not activate area routes or poison ordinary proof', () => {
  const s=mvc(route); s.set('Web/Areas/Admin/AdminAreaRegistration.cs','using System.Web.Mvc; class AdminAreaRegistration:AreaRegistration { public override string AreaName=>"Admin"; public override void RegisterArea(AreaRegistrationContext context){ context.MapRoute("A","Admin/{controller}/{action}"); }}');
  const catalog={types:[],conventionalRoutes:[{file:'Web/Areas/Admin/AdminAreaRegistration.cs',kind:'MapRoute',pattern:'Admin/{controller}/{action}'}]};
  assert.equal(verifyMvc5Routing('Web',s,catalog).proven,true);
  assert.deepEqual(conventionalActions(catalog,s),[]);
});
test('Core controller endpoint registration controls attribute routing', () => {
  for(const map of ['MapControllers()','MapDefaultControllerRoute()','UseMvc()','UseMvcWithDefaultRoute()']) {
    const s=new Map([['Web/Web.csproj','<Project/>'],['Web/Program.cs','var app=builder.Build();app.'+map+';']]);
    assert.equal(coreAttributeRouting(s,'Web'),true,map);
    s.set('Web/Program.cs','var app=builder.Build();app.Run();');
    assert.equal(coreAttributeRouting(s,'Web'),false);
  }
});
test('Host control flow is scoped: unrelated development branches do not disable later registration', () => {
  const s=new Map([['Web/Web.csproj','<Project/>'],['Web/Program.cs','var app=builder.Build();if(app.Environment.IsDevelopment()){app.UseDeveloperExceptionPage();}app.MapControllers();']]);
  assert.equal(coreAttributeRouting(s,'Web'),true);
  s.set('Web/Program.cs','var app=builder.Build();if(flag){app.MapControllers();}');
  assert.equal(coreAttributeRouting(s,'Web'),false);
  s.set('Web/Program.cs','var app=builder.Build();void Uncalled(){app.MapControllers();}');
  assert.equal(coreAttributeRouting(s,'Web'),false);
  s.set('Web/Startup.cs','class Startup { public void ConfigureServices(IServiceCollection services){services.AddControllers();} public void Configure(IApplicationBuilder app){ if(dev){app.UseDeveloperExceptionPage();} app.UseMvc();} void Uncalled(){app.MapControllers();}}');
  s.delete('Web/Program.cs');
  assert.equal(coreAttributeRouting(s,'Web'),true);
});

function hosting(tail='') {
  return new Map([
    ['Web/Web.csproj','<Project><ProjectReference Include="../Api/Api.csproj"/></Project>'],['Api/Api.csproj','<Project/>'],
    ['Web/Program.cs','builder.Services.AddControllers()'+tail+';var app=builder.Build();app.MapControllers();']
  ]);
}
const types=[{name:'StatusController',qualifiedName:'Api.StatusController',file:'Api/StatusController.cs'}];
test('ApplicationParts clear/remove/add compute the hosted assembly set in order', () => {
  assert.equal(hostsControllerProject(hosting(),'Web','Api',types),true);
  assert.equal(hostsControllerProject(hosting('.ConfigureApplicationPartManager(m=>m.ApplicationParts.Clear())'),'Web','Api',types),false);
  assert.equal(hostsControllerProject(hosting('.ConfigureApplicationPartManager(m=>m.ApplicationParts.Clear()).AddApplicationPart(typeof(StatusController).Assembly)'),'Web','Api',types),true);
  assert.equal(hostsControllerProject(hosting('.AddApplicationPart(typeof(StatusController).Assembly).ConfigureApplicationPartManager(m=>m.ApplicationParts.Clear())'),'Web','Api',types),false);
  assert.equal(hostsControllerProject(hosting('.ConfigureApplicationPartManager(m=>m.ApplicationParts.Remove(new AssemblyPart(typeof(StatusController).Assembly)))'),'Web','Api',types),false);
  assert.equal(hostsControllerProject(hosting('.ConfigureApplicationPartManager(m=>m.ApplicationParts.Clear()).ConfigureApplicationPartManager(m=>m.ApplicationParts.Add(new AssemblyPart(typeof(StatusController).Assembly)))'),'Web','Api',types),true);
  const s=hosting('.ConfigureApplicationPartManager(m=>m.ApplicationParts.Clear())');
  s.set('Web/Program.cs',s.get('Web/Program.cs')+'void Uncalled(){builder.Services.AddControllers().AddApplicationPart(typeof(StatusController).Assembly);}');
  assert.equal(hostsControllerProject(s,'Web','Api',types),false);
});
test('Conditional ProjectReference does not establish an unconditional hosted controller assembly', () => {
  const s=hosting();s.set('Web/Web.csproj','<Project><ProjectReference Include="../Api/Api.csproj" Condition="flag"/></Project>');
  assert.equal(hostsControllerProject(s,'Web','Api',types),false);
});
test('Adding an assembly cannot prove controller discovery after unsupported feature-provider mutations', () => {
  const s=hosting('.ConfigureApplicationPartManager(m=>{m.ApplicationParts.Clear();m.FeatureProviders.Clear();}).AddApplicationPart(typeof(StatusController).Assembly)');
  assert.equal(hostsControllerProject(s,'Web','Api',types),false);
});
test('Conflicting launch profiles are ambiguous; wildcard binding matches concrete host', () => {
  const s=new Map([['Api/Api.csproj','<Project/>'],['Api/Properties/launchSettings.json',JSON.stringify({profiles:{first:{applicationUrl:'http://localhost:5100'},second:{applicationUrl:'http://localhost:5200'}}})]]);
  assert.equal(resolveOriginProject(s,'http://localhost:5100').targetProject,null);
  assert.equal(resolveOriginProject(s,'http://localhost:5200').targetProject,null);
  s.delete('Api/Properties/launchSettings.json');
  for(const host of ['0.0.0.0','*','+']) {
    s.set('Api/appsettings.json',JSON.stringify({Kestrel:{Endpoints:{Http:{Url:'http://'+host+':5300'}}}}));
    assert.equal(resolveOriginProject(s,'http://localhost:5300').targetProject,'Api',host);
  }
});

const origins=[parseNormalizedOrigin('http://localhost:5000')];
const policy='p=>p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader()';
function cors(definition='AddPolicy("X",'+policy+')',use='app.UseCors();',extra={}) {
  const s=new Map([['Api/Api.csproj','<Project/>'],['Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddCors(o=>o.'+definition+');var app=builder.Build();app.UseRouting();'+use+'app.MapControllers();']]);
  return checkTargetProjectCors(s,'Api',origins,{verb:'POST',hasJson:true,...extra});
}
test('Named CORS policy must be selected by middleware or endpoint metadata', () => {
  assert.equal(cors().blocked,true);
  assert.equal(cors(undefined,'app.UseCors("X");').allowed,true);
  assert.equal(cors('AddDefaultPolicy('+policy+')').allowed,true);
  assert.equal(cors(undefined,undefined,{action:{type:{attributes:[{name:'EnableCors',value:'X'}]}}}).allowed,true);
  assert.equal(cors(undefined,'app.UseCors();app.MapControllers().RequireCors("X");').allowed,true);
  assert.equal(cors(undefined,'app.UseCors("Other");').blocked,true);
  assert.equal(cors(undefined,'app.UseCors("X");',{action:{method:{attributes:[{name:'DisableCors'}]}}}).blocked,true);
});
test('CORS does not borrow origins from inactive policies; verbs, headers and pipeline order are checked', () => {
  assert.equal(cors('AddPolicy("X",p=>p.WithOrigins("http://localhost:6000").AllowAnyMethod().AllowAnyHeader())','app.UseCors("X");').blocked,true);
  assert.equal(cors('AddPolicy("X",p=>p.AllowAnyOrigin().WithMethods("GET").AllowAnyHeader())','app.UseCors("X");').blocked,true);
  assert.equal(cors('AddPolicy("X",p=>p.AllowAnyOrigin().AllowAnyMethod())','app.UseCors("X");').blocked,true);
  const s=new Map([['Api/Api.csproj','<Project/>'],['Api/Program.cs','builder.Services.AddCors(o=>o.AddDefaultPolicy('+policy+'));app.UseCors();app.UseRouting();app.MapControllers();']]);
  assert.equal(checkTargetProjectCors(s,'Api',origins,{verb:'DELETE'}).reason,'CORS_MIDDLEWARE_ORDER_UNVERIFIED');
});
test('Loopback aliases may match listening bindings but are distinct browser CORS origins', () => {
  const s=new Map([['Api/Api.csproj','<Project/>'],['Api/Program.cs','builder.Services.AddCors(o=>o.AddDefaultPolicy('+policy+'));app.UseCors();']]);
  assert.equal(checkTargetProjectCors(s,'Api',[parseNormalizedOrigin('http://127.0.0.1:5000')],{verb:'DELETE'}).blocked,true);
  assert.equal(parseNormalizedOrigin('http://127.0.0.1:5000').key,parseNormalizedOrigin('http://localhost:5000').key);
});
test('Simple GET/HEAD/form POST reach the server without permission to read the response', () => {
  for(const verb of ['GET','HEAD','POST']) {
    const result=checkTargetProjectCors(new Map(),'Api',origins,{verb});
    assert.equal(result.blocked,false); assert.equal(result.responseReadable,null);
  }
  assert.equal(checkTargetProjectCors(new Map(),'Api',origins,{verb:'POST',hasJson:true}).blocked,true);
  assert.equal(checkTargetProjectCors(new Map(),'Api',origins,{verb:'GET',hasJson:true}).blocked,true);
});
test('CORS safelisted content types include forms and plain text; JSON/XML/unknown types need preflight', () => {
  for(const value of ['application/x-www-form-urlencoded','multipart/form-data; boundary=fixture','text/plain; charset=UTF-8']) assert.equal(corsHeaderSafelisted('content-type',value),true);
  for(const value of ['application/json','application/xml',null,'text/plain\nunsafe']) assert.equal(corsHeaderSafelisted('content-type',value),false);
});
test('C# registration scanning ignores comments/strings and preserves nested calls', () => {
  assert.equal(sourceCalls('// app.UseCors("X");\nvar s="UseCors(\\"X\\")"; app.UseCors("X");',['UseCors']).length,1);
  assert.deepEqual(sourceCalls('o.AddPolicy("X",p=>p.WithOrigins("http://localhost:5000"))',['AddPolicy'])[0].args,['"X"','p=>p.WithOrigins("http://localhost:5000")']);
});

test('HIGH-1: ASP.NET catch-all and optional segments match zero or more segments', () => {
  assert.equal(routeMatches('admin/{*pathInfo}', '/admin'), true);
  assert.equal(routeMatches('admin/{*pathInfo}', '/admin/'), true);
  assert.equal(routeMatches('admin/{*pathInfo}', '/admin/a/b'), true);
  assert.equal(routeMatches('admin/{*pathInfo}', '/administrator'), false);
  assert.equal(routeMatches('{*pathInfo}', '/anything/goes'), true);
  assert.equal(routeMatches('{*pathInfo}', ''), true);
  assert.equal(routeMatches('shop/{category?}/{id?}', '/shop'), true);
  assert.equal(routeMatches('shop/{category?}/{id?}', '/shop/shoes'), true);
  assert.equal(routeMatches('shop/{category?}/{id?}', '/shop/shoes/123'), true);
});

test('HIGH-1: Earlier catch-all conventional route makes subsequent specific route dead', () => {
  const earlier = [{ pattern: 'admin/{*pathInfo}' }];
  const action = { route: '/admin', precedingConventionalRoutes: earlier };
  assert.equal(actionMatches(action, '/admin'), false);
});

test('HIGH-2: app.Map is only middleware branching and does not prove cross-project proxy', () => {
  const s = new Map([
    ['Web/Web.csproj', '<Project/>'],
    ['Web/Program.cs', 'var app = builder.Build(); app.Map("/api", branch => {}); app.Run();'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'/api/customers\')">go</button>'],
    ['Api/Api.csproj', '<Project/>'],
    ['Api/Controllers/CustomersController.cs', 'public class CustomersController:Controller { public object Get()=>null; }']
  ]);
  const mapper = createConfidenceMapper(s, { semantic: false });
  const result = mapper({ id: 'test_app_map', page: '/Home/Index', selector: '#btn', interaction: 'click' });
  assert.ok(!result.links.some(l => l.kind === 'API_ACTION' && l.symbol?.includes('CustomersController') && l.confidence >= 0.90));
});

test('MED-2: Port conflict between two projects causes ambiguous origin resolution', () => {
  const s = new Map([
    ['ServiceA/ServiceA.csproj', '<Project/>'],
    ['ServiceA/appsettings.json', JSON.stringify({ Urls: 'http://localhost:6001' })],
    ['ServiceB/ServiceB.csproj', '<Project/>'],
    ['ServiceB/appsettings.json', JSON.stringify({ Urls: 'http://localhost:6001' })]
  ]);
  const res = resolveOriginProject(s, 'http://localhost:6001');
  assert.equal(res.ambiguous, true);
  assert.equal(res.targetProject, null);
  const dummyTarget = { type: { file: 'ServiceA/Controllers/AController.cs' } };
  assert.equal(httpOriginStatus('http://localhost:6001', dummyTarget, s), 'UNVERIFIED');
});

test('LOW-1: launchSettings.json supports UTF-8 BOM, comments and trailing commas', () => {
  const rawWithBomAndComments = '\uFEFF// Comment\n{\n  "profiles": {\n    "Web": {\n      "applicationUrl": "http://localhost:7050",\n    },\n  },\n}';
  const stripped = stripJsonComments(rawWithBomAndComments);
  const parsed = JSON.parse(stripped);
  assert.equal(parsed.profiles.Web.applicationUrl, 'http://localhost:7050');
});

test('LOW-2: Parameterless RequireCors selects default policy', () => {
  const s = new Map([
    ['Api/Api.csproj', '<Project/>'],
    ['Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader())); var app = builder.Build(); app.UseRouting(); app.UseCors(); app.MapControllers().RequireCors();']
  ]);
  const targetOrigins = [parseNormalizedOrigin('http://localhost:5000')];
  const res = checkTargetProjectCors(s, 'Api', targetOrigins, { verb: 'POST', hasJson: true });
  assert.equal(res.allowed, true);
  assert.equal(res.blocked, false);
});
