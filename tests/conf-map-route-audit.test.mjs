import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper, disambiguateByPrecedence, actionMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { conventionalActions, verifyMvc5Routing } from '../packages/multi-repo-workspace/src/confidence-conventions.js';

test('HIGH-1 POS: Cross-project JS fetch binds when Web references Api and discovers controllers', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><ProjectReference Include="../Backend.Api/Backend.Api.csproj" /></ItemGroup></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Views/Home/Index.cshtml', '<script>fetch("/status")</script><button id="btn" onclick="fetch(\'/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_cross_pos', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiAction, 'API_ACTION should be resolved when ProjectReference and AddControllers are present');
  assert.equal(apiAction.symbol, 'StatusController.GetStatus()');
});

test('HIGH-1 NEG: Cross-project JS fetch does NOT bind without ProjectReference', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); var app = builder.Build(); app.Run();'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_cross_neg', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(!apiAction || apiAction.confidence < 0.90, 'Relative fetch must not bind across project without evidence');
  assert.ok(result.coreConfidence < 0.90, 'Chain confidence must remain < 0.90');
});

test('HIGH-2 POS: Attribute route Order overrides template specificity', () => {
  const c1 = { route: 'items/{slug}', order: 1, method: { name: 'BySlug' }, conventional: false };
  const c2 = { route: 'items/{id:int}', order: 2, method: { name: 'ById' }, conventional: false };
  const best = disambiguateByPrecedence([c1, c2], '/items/123');
  assert.equal(best.length, 1);
  assert.equal(best[0].method.name, 'BySlug', 'Order 1 must win over Order 2');
});

test('HIGH-2 NEG: Equal Order uses template specificity (int constraint > unconstrained)', () => {
  const c1 = { route: 'items/{slug}', order: 0, method: { name: 'BySlug' }, conventional: false };
  const c2 = { route: 'items/{id:int}', order: 0, method: { name: 'ById' }, conventional: false };
  const best = disambiguateByPrecedence([c1, c2], '/items/123');
  assert.equal(best.length, 1);
  assert.equal(best[0].method.name, 'ById', 'For literal integer URL, constrained int should outrank string slug');
});

test('HIGH-3 POS: MVC5 route resolves when URL does NOT match IgnoreRoute', () => {
  const action = {
    route: '{controller}/{action}/{id?}',
    precedingIgnoreRoutes: [{ pattern: 'admin/{*pathInfo}' }]
  };
  assert.ok(actionMatches(action, '/home/index'), 'Non-admin URL must not be shadowed');
});

test('HIGH-3 NEG: MVC5 route is shadowed when URL matches IgnoreRoute', () => {
  const action = {
    route: '{controller}/{action}/{id?}',
    precedingIgnoreRoutes: [{ pattern: 'admin/{*pathInfo}' }]
  };
  assert.ok(!actionMatches(action, '/admin/users'), 'URL matching IgnoreRoute must be shadowed');
  assert.ok(!actionMatches(action, '/admin'), 'Exact prefix matching IgnoreRoute must be shadowed');
});

test('HIGH-4 POS: MapRoute regex constraint passes for matching literal value', () => {
  const action = {
    route: 'users/{id}',
    constraints: { id: '^\\d+$' }
  };
  assert.ok(actionMatches(action, '/users/123'), 'Numeric ID must match digit regex constraint');
});

test('HIGH-4 NEG: MapRoute regex constraint rejects non-matching literal value', () => {
  const action = {
    route: 'users/{id}',
    constraints: { id: '^\\d+$' }
  };
  assert.ok(!actionMatches(action, '/users/not-digits'), 'Non-digit ID must fail regex constraint');
});

test('HIGH-4 NEG: MapRoute extraConstraints flag is preserved and marks route uncertain', () => {
  const catalog = {
    types: [{
      file: 'Web/Controllers/TestController.cs',
      name: 'TestController',
      qualifiedName: 'Web.Controllers.TestController',
      methods: [{ name: 'Index', publicAction: true, attributes: [], calls: [] }],
      attributes: [],
      bases: ['Controller']
    }],
    conventionalRoutes: [{
      file: 'Web/App_Start/RouteConfig.cs',
      kind: 'MapRoute',
      pattern: 'test/{action}',
      defaults: { controller: 'Test', action: 'Index' },
      extraConstraints: true
    }]
  };
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'public class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;using System.Web.Routing;public class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Test","test/{action}",new{controller="Test",action="Index"},new{custom=new CustomConstraint()});}}'],
    ['Web/Controllers/TestController.cs', 'using System.Web.Mvc;namespace Web.Controllers{public class TestController:Controller{public ActionResult Index()=>View();}}']
  ]);
  const actions = conventionalActions(catalog, sources);
  const matched = actions.find(a => a.route === '/test/Index' || a.route === '/test');
  assert.ok(matched, 'Action should be present');
  assert.ok(matched.uncertain, 'Route with extraConstraints must remain uncertain');
  assert.ok(!matched.proven, 'Route with extraConstraints must not be marked proven');
});

test('MED-1 POS: RegisterRoutes helper method in source is verified unconditional', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'using System.Web.Mvc;\npublic class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic class RouteConfig{\n  public static void RegisterRoutes(RouteCollection routes){\n    RouteHelper.Init(routes);\n  }\n}'],
    ['Web/App_Start/RouteHelper.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic static class RouteHelper{\n  public static void Init(RouteCollection routes){\n    routes.MapRoute("Default","{controller}/{action}/{id}");\n  }\n}']
  ]);
  const verif = verifyMvc5Routing('Web', sources, { types: [] });
  assert.ok(verif.proven, 'Unconditional helper method in source must result in proven: true');
});

test('MED-1 NEG: RegisterRoutes helper method with conditional logic fails verification', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'using System.Web.Mvc;\npublic class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic class RouteConfig{\n  public static void RegisterRoutes(RouteCollection routes){\n    RouteHelper.Init(routes);\n  }\n}'],
    ['Web/App_Start/RouteHelper.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic static class RouteHelper{\n  public static void Init(RouteCollection routes){\n    if (true) routes.MapRoute("Default","{controller}/{action}/{id}");\n  }\n}']
  ]);
  const verif = verifyMvc5Routing('Web', sources, { types: [] });
  assert.ok(!verif.proven, 'Conditional helper method must result in proven: false');
});

test('MED-1 NEG: RegisterRoutes helper method missing from source fails verification', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'using System.Web.Mvc;\npublic class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic class RouteConfig{\n  public static void RegisterRoutes(RouteCollection routes){\n    ExternalDllHelper.Init(routes);\n  }\n}']
  ]);
  const verif = verifyMvc5Routing('Web', sources, { types: [] });
  assert.ok(!verif.proven, 'External / missing helper method must result in proven: false');
});

test('MED-2 POS: MapRoute namespaces parameter restricts candidate controller', () => {
  const catalog = {
    types: [
      {
        file: 'Web/Controllers/Public/HomeController.cs',
        name: 'HomeController',
        qualifiedName: 'Web.Controllers.Public.HomeController',
        namespace: 'Web.Controllers.Public',
        methods: [{ name: 'Index', publicAction: true, attributes: [], calls: [] }],
        attributes: [],
        bases: ['Controller']
      },
      {
        file: 'Web/Controllers/Admin/HomeController.cs',
        name: 'HomeController',
        qualifiedName: 'Web.Controllers.Admin.HomeController',
        namespace: 'Web.Controllers.Admin',
        methods: [{ name: 'Index', publicAction: true, attributes: [], calls: [] }],
        attributes: [],
        bases: ['Controller']
      }
    ],
    conventionalRoutes: [{
      file: 'Web/App_Start/RouteConfig.cs',
      kind: 'MapRoute',
      pattern: '{controller}/{action}',
      defaults: { controller: 'Home', action: 'Index' },
      namespaces: ['Web.Controllers.Public']
    }]
  };
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'using System.Web.Mvc;\npublic class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){RouteConfig.RegisterRoutes(RouteTable.Routes);}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}",new{controller="Home",action="Index"},namespaces:new[]{"Web.Controllers.Public"});}}'],
    ['Web/Controllers/Public/HomeController.cs', 'using System.Web.Mvc;\nnamespace Web.Controllers.Public{public class HomeController:Controller{public ActionResult Index()=>View();}}'],
    ['Web/Controllers/Admin/HomeController.cs', 'using System.Web.Mvc;\nnamespace Web.Controllers.Admin{public class HomeController:Controller{public ActionResult Index()=>View();}}']
  ]);
  const actions = conventionalActions(catalog, sources);
  assert.ok(actions.length > 0, 'Actions should be generated for matching controller');
  assert.ok(actions.every(a => a.type.qualifiedName === 'Web.Controllers.Public.HomeController'), 'All actions must belong to Public namespace');
  assert.ok(!actions.some(a => a.type.qualifiedName === 'Web.Controllers.Admin.HomeController'), 'No action should belong to Admin namespace');
});

test('MED-3 POS/NEG: Dynamic segment does NOT eliminate unconstrained candidate', () => {
  const c1 = { route: 'items/{slug}', method: { name: 'BySlug' }, conventional: false };
  const c2 = { route: 'items/{id:int}', method: { name: 'ById' }, conventional: false };

  // Positive: Literal URL chooses constrained
  const literalResult = disambiguateByPrecedence([c1, c2], '/items/123');
  assert.equal(literalResult.length, 1);
  assert.equal(literalResult[0].method.name, 'ById');

  // Negative: Dynamic segment does not eliminate unconstrained, remains ambiguous
  const dynamicResult = disambiguateByPrecedence([c1, c2], '/items/{dynamic}');
  assert.equal(dynamicResult.length, 2, 'Candidates must remain ambiguous for dynamic segment');
});

test('MED-4 POS: Clean AreaRegistration is proven and Area routes precede default routes', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'using System.Web.Mvc;\npublic class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){\n  AreaRegistration.RegisterAllAreas();\n  RouteConfig.RegisterRoutes(RouteTable.Routes);\n}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}");}}'],
    ['Web/Areas/Admin/AdminAreaRegistration.cs', 'using System.Web.Mvc;\npublic class AdminAreaRegistration:AreaRegistration{\n  public override string AreaName => "Admin";\n  public override void RegisterArea(AreaRegistrationContext context){\n    context.MapRoute("Admin_default","Admin/{controller}/{action}");\n  }\n}']
  ]);
  const verif = verifyMvc5Routing('Web', sources, { types: [] });
  assert.ok(verif.proven, 'Clean AreaRegistration must be proven: true');
  assert.equal(verif.areaRegistrations.length, 1);
  assert.equal(verif.areaRegistrations[0].areaName, 'Admin');
});

test('MED-4 NEG: AreaRegistration with conditional logic fails verification', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ['Web/Global.asax.cs', 'using System.Web.Mvc;\npublic class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){\n  AreaRegistration.RegisterAllAreas();\n  RouteConfig.RegisterRoutes(RouteTable.Routes);\n}}'],
    ['Web/App_Start/RouteConfig.cs', 'using System.Web.Mvc;\nusing System.Web.Routing;\npublic class RouteConfig{public static void RegisterRoutes(RouteCollection routes){routes.MapRoute("Default","{controller}/{action}");}}'],
    ['Web/Areas/Admin/AdminAreaRegistration.cs', 'using System.Web.Mvc;\npublic class AdminAreaRegistration:AreaRegistration{\n  public override string AreaName => "Admin";\n  public override void RegisterArea(AreaRegistrationContext context){\n    if (true) context.MapRoute("Admin_default","Admin/{controller}/{action}");\n  }\n}']
  ]);
  const verif = verifyMvc5Routing('Web', sources, { types: [] });
  assert.ok(!verif.proven, 'Conditional AreaRegistration must be proven: false');
});

test('Kural (b) 1: launchSettings eslesmesi (yukselir)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:5200/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Properties/launchSettings.json', JSON.stringify({
      profiles: {
        'Backend.Api': {
          applicationUrl: 'http://localhost:5200'
        }
      }
    })],
    ['Backend.Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_launch_match', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiAction, 'API_ACTION should be resolved via launchSettings origin match');
  assert.equal(apiAction.symbol, 'StatusController.GetStatus()');
  assert.ok(result.coreConfidence >= 0.90, 'Chain confidence must be >= 0.90');
});

test('Kural (b) 2: iki projede ayni port (belirsiz)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:5200/status\')">Check</button>'],
    ['Backend.Api1/Backend.Api1.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api1/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Api1': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api1/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}'],
    ['Backend.Api2/Backend.Api2.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api2/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Api2': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api2/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_conflict_port', page: '/home', selector: '#btn', interaction: 'click' });
  const endpoint = result.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(endpoint, 'ENDPOINT should be present');
  assert.ok(endpoint.reasons.includes('ORIGIN_LISTENING_AMBIGUOUS'), 'Origin should be marked ambiguous');
  assert.ok(result.coreConfidence < 0.90, 'Conflicting ports across projects must remain < 0.90');
});

test('Kural (b) 3: eslesmeyen origin (dis)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:9999/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Backend.Api': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_unmatched_origin', page: '/home', selector: '#btn', interaction: 'click' });
  const endpoint = result.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(endpoint, 'ENDPOINT should be present');
  assert.ok(endpoint.reasons.includes('EXTERNAL_DESTINATION_UNRESOLVED'), 'Origin should be marked external');
  assert.ok(result.coreConfidence < 0.90, 'Unmatched origin must remain < 0.90');
});

test('Kural (b) 4: preflight + CORS yok (dusuk)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:5200/status\', { method: \'DELETE\' })">Delete</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Backend.Api': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpDelete("/status")]\n  public IActionResult DeleteStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_cors_absent', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiAction, 'Action is found in source code');
  assert.ok(apiAction.reasons.includes('CORS_UNCONFIGURED') || apiAction.reasons.includes('CORS_PREFLIGHT_BLOCKED'), 'CORS error reason must be present');
  assert.ok(result.coreConfidence < 0.90, 'Chain confidence without CORS must be < 0.90');
});

test('Kural (b) 5: preflight + CORS izinli (yukselir)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Web': { applicationUrl: 'http://localhost:5000' } }
    })],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:5200/status\', { method: \'DELETE\' })">Delete</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Backend.Api': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader())); builder.Services.AddControllers(); var app = builder.Build(); app.UseCors(); app.MapControllers(); app.Run();'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpDelete("/status")]\n  public IActionResult DeleteStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_cors_allowed', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiAction, 'Action is found');
  assert.ok(apiAction.reasons.includes('CORS_PREFLIGHT_ALLOWED'), 'CORS_PREFLIGHT_ALLOWED reason should be present');
  assert.ok(result.coreConfidence >= 0.90, 'Chain confidence with valid CORS must be >= 0.90');
});

test('Kural (b) 6: GET + CORS yok (yukselir)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:5200/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Backend.Api': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_get_no_cors', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiAction, 'Action is found');
  assert.ok(result.coreConfidence >= 0.90, 'Simple GET request reaches server regardless of CORS and confidence must be >= 0.90');
});

test('Kural (b) 7: Kestrel appsettings (yukselir)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://localhost:5300/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/appsettings.json', JSON.stringify({
      Kestrel: {
        Endpoints: {
          Http: {
            Url: 'http://localhost:5300'
          }
        }
      }
    })],
    ['Backend.Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_kestrel_match', page: '/home', selector: '#btn', interaction: 'click' });
  const apiAction = result.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiAction, 'API_ACTION should be resolved via Kestrel appsettings origin');
  assert.equal(apiAction.symbol, 'StatusController.GetStatus()');
  assert.ok(result.coreConfidence >= 0.90, 'Chain confidence must be >= 0.90');
});

test('Kural (b) 8: dinamik host (dusuk)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller {\n  [HttpGet("/home")]\n  public IActionResult Index() => View();\n}'],
    ['Web/Views/Home/Index.cshtml', '<button id="btn" onclick="fetch(\'http://\' + getHost() + \'/status\')">Check</button>'],
    ['Backend.Api/Backend.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'],
    ['Backend.Api/Properties/launchSettings.json', JSON.stringify({
      profiles: { 'Backend.Api': { applicationUrl: 'http://localhost:5200' } }
    })],
    ['Backend.Api/Controllers/StatusController.cs', 'using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class StatusController : ControllerBase {\n  [HttpGet("/status")]\n  public IActionResult GetStatus() => Ok();\n}']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test_dynamic_host', page: '/home', selector: '#btn', interaction: 'click' });
  assert.ok(result.coreConfidence < 0.90, 'Dynamic host must remain < 0.90');
});
