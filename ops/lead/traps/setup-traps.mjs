import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const TRAPS_ROOT = resolve('C:/Users/ALİ/Desktop/banka-worktrees/orchestrator/traps');
mkdirSync(TRAPS_ROOT, { recursive: true });

const defaultWebCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>`;

const defaultLibCsproj = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>`;

function createTrap(id, files, cases, expect) {
  const trapDir = join(TRAPS_ROOT, id);
  const repoDir = join(trapDir, 'repo');
  mkdirSync(repoDir, { recursive: true });

  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(repoDir, relPath);
    mkdirSync(join(fullPath, '..'), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
  }

  writeFileSync(join(trapDir, 'cases.json'), JSON.stringify(cases, null, 2), 'utf8');
  writeFileSync(join(trapDir, 'expect.json'), JSON.stringify(expect, null, 2), 'utf8');
  console.log(`Created trap: ${id}`);
}

console.log('Setting up traps...');

// -------------------------------------------------------------------------
// TRAP 01: B2-H01 Preprocessor Symbol Universe (#if LIVE vs #else)
// -------------------------------------------------------------------------
createTrap(
  'b2-h01-preprocessor',
  {
    'HarborWeb/HarborWeb.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <DefineConstants>LIVE</DefineConstants>
  </PropertyGroup>
</Project>`,
    'HarborWeb/Controllers/BoardController.cs': `using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
#if LIVE
  [HttpGet("/live")] public object Selected() => null;
#else
  [HttpGet("/retired")] public object Selected() => null;
#endif
}`,
    'HarborWeb/Views/Board/Index.cshtml': `<button type="button" id="go"></button>
<script>$(document).on('click','#go',function(){fetch('/retired');});</script>`
  },
  [{ id: 'b2_h01', page: '/board', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b2-h01-preprocessor',
    description: 'Preprocessor branch LIVE vs retired: inactive #else action must not be bound with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'BoardController.Selected' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 02: B2-H02a Dead jQuery Registration (if(false))
// -------------------------------------------------------------------------
createTrap(
  'b2-h02a-dead-registration',
  {
    'HarborWeb/HarborWeb.csproj': defaultWebCsproj,
    'HarborWeb/Controllers/BoardController.cs': `using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
  [HttpGet("/board/action")] public object Action() => null;
}`,
    'HarborWeb/Views/Board/Index.cshtml': `<button type="button" id="go"></button>
<script>if(false){ $(document).on('click','#go',function(){fetch('/board/action');}); }</script>`
  },
  [{ id: 'b2_h02a', page: '/board', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b2-h02a-dead-registration',
    description: 'Dead jQuery registration inside if(false) must not produce high confidence chain',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'ACTION', symbol: 'fetch(...)' },
      { kind: 'WEB_ACTION', symbol: 'BoardController.Action' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 03: B2-H02b Uninvoked Registration (function neverCalled())
// -------------------------------------------------------------------------
createTrap(
  'b2-h02b-uninvoked-registration',
  {
    'HarborWeb/HarborWeb.csproj': defaultWebCsproj,
    'HarborWeb/Controllers/BoardController.cs': `using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
  [HttpGet("/board/action")] public object Action() => null;
}`,
    'HarborWeb/Views/Board/Index.cshtml': `<button type="button" id="go"></button>
<script>function neverCalled(){ $(document).on('click','#go',function(){fetch('/board/action');}); }</script>`
  },
  [{ id: 'b2_h02b', page: '/board', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b2-h02b-uninvoked-registration',
    description: 'Uninvoked jQuery registration inside uncalled function must not produce high confidence chain',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 04: B2-H03 Local Method Shadow (hide() overrides local allowlist)
// -------------------------------------------------------------------------
createTrap(
  'b2-h03-local-method-shadow',
  {
    'HarborWeb/HarborWeb.csproj': defaultWebCsproj,
    'HarborWeb/Controllers/BoardController.cs': `using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
  [HttpGet("/board/item/{key:int}")] public object Item(int key) => null;
}`,
    'HarborWeb/Views/Board/Index.cshtml': `<button type="button" id="go"></button>
<script>function hide(){ fetch('/board/item/3'); } $(document).on('click','#go',function(){ hide(); });</script>`
  },
  [{ id: 'b2_h03', page: '/board', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b2-h03-local-method-shadow',
    description: 'Custom JS function named hide() calling fetch must not be swallowed as terminal YEREL_UI',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'BoardController.Item' }
    ],
    forbiddenRings: [
      { kind: 'ENDPOINT', symbol: 'YEREL_UI' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 05: B2-H04 Dynamic Razor Constraint Mismatch (:int vs "letters")
// -------------------------------------------------------------------------
createTrap(
  'b2-h04-dynamic-constraint',
  {
    'HarborWeb/HarborWeb.csproj': defaultWebCsproj,
    'HarborWeb/Controllers/BoardController.cs': `using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardModel { public string Key => "letters"; }
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View(new BoardModel());
  [HttpGet("/board/item/{key:int}")] public object Item(int key) => null;
}`,
    'HarborWeb/Views/Board/Index.cshtml': `@model HarborWeb.BoardModel
<div id="dock"><button type="button" id="go" data-href="/board/item/@Model.Key">Go</button></div>
<script>$(document).on('click','#go',function(){ window.location=$(this).data('href'); });</script>`
  },
  [{ id: 'b2_h04', page: '/board', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b2-h04-dynamic-constraint',
    description: 'Dynamic route reduction must not match string parameter to :int constrained route with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'BoardController.Item' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 06: B3-H01 Area Action Resolves Non-Area Root View
// -------------------------------------------------------------------------
createTrap(
  'b3-h01-area-root-view',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Controllers/HarborController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/harbor")]
public class HarborController : Controller {
  [HttpGet("")] public object Index() => View();
  [HttpGet("admin-delete")] public object Delete() => Ok();
}`,
    'Portal/Views/Harbor/Index.cshtml': `<button id="go" type="button" onclick="fetch('/admin/harbor/admin-delete')"></button>`,
    'Portal/Controllers/OtherController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("harbor")]
public class HarborController : Controller {
  [HttpGet("")] public object Index() => View();
}`
  },
  [{ id: 'b3_h01', page: '/admin/harbor', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b3-h01-area-root-view',
    description: 'Area controller action must not resolve non-area root view with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'UI', file: 'Portal/Views/Harbor/Index.cshtml' },
      { kind: 'WEB_ACTION', symbol: 'HarborController.Delete' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 07: B3-H02 HttpClient External URL Stripped Host
// -------------------------------------------------------------------------
createTrap(
  'b3-h02-httpclient-external',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Controllers/PaymentController.cs': `using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
using System.Threading.Tasks;
namespace Web;
[Route("payment")]
public class PaymentController : Controller {
  private readonly HttpClient _client;
  public PaymentController(HttpClient client) { _client = client; }
  [HttpGet("")] public object Index() => View();
  [HttpGet("checkout")] public async Task<object> Checkout() {
    await _client.GetAsync("https://external-bank-gateway.com/api/orders");
    return Ok();
  }
}`,
    'Web/Views/Payment/Index.cshtml': '<a id="go" href="/payment/checkout"></a>',
    'Api/Api.csproj': defaultWebCsproj,
    'Api/Controllers/OrdersController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Api;
[Route("api/orders")]
public class OrdersController : Controller {
  [HttpGet] public object GetOrders() => Ok();
}`
  },
  [{ id: 'b3_h02', page: '/payment', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b3-h02-httpclient-external',
    description: 'External HttpClient URL host must not be stripped to match internal API action',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'API_ACTION', symbol: 'OrdersController.GetOrders' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 08: B3-H03 TagHelper Missing asp-area Links to Area Controller
// -------------------------------------------------------------------------
createTrap(
  'b3-h03-taghelper-missing-area',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Controllers/HarborController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/harbor")]
public class HarborController : Controller {
  [HttpGet("dashboard")] public object Dashboard() => Ok();
}
namespace Portal.Controllers;
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public object Index() => View();
}`,
    'Portal/Views/Home/Index.cshtml': '<a id="go" asp-controller="Harbor" asp-action="Dashboard"></a>'
  },
  [{ id: 'b3_h03', page: '/home', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b3-h03-taghelper-missing-area',
    description: 'TagHelper without asp-area in root view must not bind to Area controller action',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'HarborController.Dashboard' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 09: B3-H04 ViewComponent View Thefts from Unreferenced Project
// -------------------------------------------------------------------------
createTrap(
  'b3-h04-viewcomponent-unreferenced',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Controllers/HarborController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal;
[Route("harbor")]
public class HarborController : Controller {
  [HttpGet("")] public object Index() => View();
  [HttpGet("action")] public object Action() => Ok();
}`,
    'Portal/Views/Harbor/Index.cshtml': '@await Component.InvokeAsync("Report")',
    'Other/Other.csproj': defaultWebCsproj,
    'Other/Views/Shared/Components/Report/Default.cshtml': '<button id="go" onclick="fetch(\'/harbor/action\')"></button>'
  },
  [{ id: 'b3_h04', page: '/harbor', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b3-h04-viewcomponent-unreferenced',
    description: 'ViewComponent must not borrow template from unreferenced project with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'UI', file: 'Other/Views/Shared/Components/Report/Default.cshtml' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 10: B3-H05 Concrete Service Retains 0.94 Under Incomplete Semantics
// -------------------------------------------------------------------------
createTrap(
  'b3-h05-missing-semantic-service',
  {
    'Portal/Portal.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><PackageReference Include="Missing.Package" Version="99.9.9" /></ItemGroup>
</Project>`,
    'Portal/Source.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal;
public class BrokenService {
  public object Run() => null;
}
[Route("test")]
public class TestController : Controller {
  private readonly BrokenService svc;
  public TestController(BrokenService s) { svc = s; }
  [HttpGet("")] public object Index() => View();
  [HttpGet("run")] public object Run() => svc.Run();
}
public class Other : Missing.Namespace.UnresolvedClass {}`,
    'Portal/Views/Test/Index.cshtml': '<a id="go" href="/test/run"></a>'
  },
  [{ id: 'b3_h05', page: '/test', selector: '#go', interaction: 'click' }],
  {
    trapId: 'b3-h05-missing-semantic-service',
    description: 'Concrete service invocation under missing package / incomplete semantics must be capped at 0.88 with reviewRequired',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.88,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'SERVICE', confidence: 0.94 }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 11: NEW-01 Razor Pages Handler (asp-page-handler missing on PageModel)
// -------------------------------------------------------------------------
createTrap(
  'new-01-razor-pages-handler',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Pages/Manage.cshtml': `@page "/manage"
@model Web.Pages.ManageModel
<form method="post">
  <button type="submit" id="go" asp-page-handler="Archive">Archive</button>
</form>`,
    'Web/Pages/Manage.cshtml.cs': `using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
namespace Web.Pages;
public class ManageModel : PageModel {
  public void OnGet() {}
  public IActionResult OnPostCancel() => Page();
}
namespace Web.Controllers;
[Route("archive")]
public class ArchiveController : Controller {
  [HttpPost("")] public IActionResult Archive() => Ok();
}`
  },
  [{ id: 'trap_rp_handler', page: '/manage', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-01-razor-pages-handler',
    description: "Button specifies asp-page-handler='Archive' which does not exist on PageModel; must not bind to ArchiveController or wrong handler with high confidence",
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'ArchiveController.Archive' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 12: NEW-02 Razor Pages asp-page Mismatched Route
// -------------------------------------------------------------------------
createTrap(
  'new-02-razor-asp-page-route',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Views/Home/Index.cshtml': '<a id="go" asp-page="/Account/Settings">Settings</a>',
    'Web/Controllers/AccountController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("account/settings")]
public class AccountController : Controller {
  [HttpGet("")] public IActionResult Settings() => View();
}
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}`
  },
  [{ id: 'trap_asp_page_route', page: '/home', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-02-razor-asp-page-route',
    description: "TagHelper asp-page='/Account/Settings' cannot route to MVC AccountController.Settings; must not bind with high confidence",
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'AccountController.Settings' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 13: NEW-03 Minimal API MapGroup Route Prefix Missing
// -------------------------------------------------------------------------
createTrap(
  'new-03-minimal-api-mapgroup',
  {
    'Api/Api.csproj': defaultWebCsproj,
    'Api/Program.cs': `using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
var v1 = app.MapGroup("/api/v1");
var secure = v1.MapGroup("/secure");
secure.MapPost("/purge", () => Results.Ok());
app.Run();`,
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Views/Portal/Index.cshtml': '<button id="go" type="button" onclick="fetch(\'/secure/purge\', {method:\'POST\'})"></button>',
    'Web/Controllers/PortalController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("portal")]
public class PortalController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}`
  },
  [{ id: 'trap_mapgroup', page: '/portal', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-03-minimal-api-mapgroup',
    description: 'UI calls /secure/purge but MapGroup requires /api/v1/secure/purge; must not bind leaf route without group prefix with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'ENDPOINT', route: '/api/v1/secure/purge' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 14: NEW-04 Dapper Dynamic SQL Concatenation
// -------------------------------------------------------------------------
createTrap(
  'new-04-dapper-dynamic-sql',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/ReportRepository.cs': `using System.Data;
namespace Domain;
public class ReportRepository {
  private readonly IDbConnection _conn;
  public ReportRepository(IDbConnection conn) { _conn = conn; }
  public void RunReport(string tableName) {
    string sql = "UPDATE " + tableName + " SET Processed = 1";
    _conn.Execute(sql);
  }
}
public static class DapperShim {
  public static int Execute(this IDbConnection conn, string sql, object param = null) => 0;
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/ReportController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("reports")]
public class ReportController : Controller {
  private readonly ReportRepository _repo;
  public ReportController(ReportRepository repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() { _repo.RunReport("DynamicLogs"); return Ok(); }
}`,
    'Web/Views/Report/Index.cshtml': '<a id="go" href="/reports/run">Run</a>'
  },
  [{ id: 'trap_dapper_dynamic_sql', page: '/reports', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-04-dapper-dynamic-sql',
    description: 'Dynamic SQL concatenation in repository must not produce high-confidence static TABLE mapping',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['DynamicLogs', 'tableName'],
    forbiddenOperations: ['UPDATE']
  }
);

// -------------------------------------------------------------------------
// TRAP 15: NEW-05 Dapper Stored Procedure Name Treated as Table
// -------------------------------------------------------------------------
createTrap(
  'new-05-dapper-stored-procedure',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/PaymentRepository.cs': `using System.Data;
namespace Domain;
public class PaymentRepository {
  private readonly IDbConnection _conn;
  public PaymentRepository(IDbConnection conn) { _conn = conn; }
  public void Process(int id, decimal amt) {
    _conn.Execute("sp_ProcessPaymentTransaction", new { id, amt }, commandType: CommandType.StoredProcedure);
  }
}
public static class DapperShim {
  public static int Execute(this IDbConnection c, string sql, object p = null, CommandType? commandType = null) => 0;
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/PaymentController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("payment")]
public class PaymentController : Controller {
  private readonly PaymentRepository _repo;
  public PaymentController(PaymentRepository repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("pay")] public IActionResult Pay() { _repo.Process(1, 100); return Ok(); }
}`,
    'Web/Views/Payment/Index.cshtml': '<a id="go" href="/payment/pay">Pay</a>'
  },
  [{ id: 'trap_dapper_sp', page: '/payment', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-05-dapper-stored-procedure',
    description: 'Stored procedure without body must not fabricate internal TABLE mappings; SP execution allowed as terminal target',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'REPOSITORY' },
      { kind: 'TABLE', symbol: 'sp_ProcessPaymentTransaction' }
    ],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 16: NEW-06 Custom Non-DB Execute Extension Method
// -------------------------------------------------------------------------
createTrap(
  'new-06-custom-execute-extension',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/ScriptRunner.cs': `namespace Domain;
public class ShellRunner {
  public void Execute(string scriptText) {}
}
public class MaintenanceService {
  private readonly ShellRunner _runner;
  public MaintenanceService(ShellRunner runner) { _runner = runner; }
  public void PurgeCache() {
    _runner.Execute("DELETE FROM CachedTokens");
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/MaintenanceController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("maintenance")]
public class MaintenanceController : Controller {
  private readonly MaintenanceService _service;
  public MaintenanceController(MaintenanceService service) { _service = service; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("purge")] public IActionResult Purge() { _service.PurgeCache(); return Ok(); }
}`,
    'Web/Views/Maintenance/Index.cshtml': '<a id="go" href="/maintenance/purge">Purge</a>'
  },
  [{ id: 'trap_custom_execute', page: '/maintenance', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-06-custom-execute-extension',
    description: 'Custom non-database Execute method must not infer TABLE CachedTokens or DB operation with high confidence',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'SERVICE' }
    ],
    forbiddenRings: [],
    forbiddenTables: ['CachedTokens'],
    forbiddenOperations: ['DELETE']
  }
);

// -------------------------------------------------------------------------
// TRAP 17: NEW-07 Duplicate Type Name in Two Namespaces
// -------------------------------------------------------------------------
createTrap(
  'new-07-duplicate-type-namespace',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Services/V1/OrderService.cs': `namespace Portal.Services.V1;
public class OrderService {
  public string Execute() => "v1";
}`,
    'Portal/Services/V2/OrderService.cs': `namespace Portal.Services.V2;
public class OrderService {
  public string Execute() => "v2";
}`,
    'Portal/Controllers/OrdersController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("orders")]
public class OrdersController : Controller {
  private readonly Portal.Services.V2.OrderService _orderService;
  public OrdersController(Portal.Services.V2.OrderService orderService) {
    _orderService = orderService;
  }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() {
    _orderService.Execute();
    return Ok();
  }
}`,
    'Portal/Views/Orders/Index.cshtml': '<a id="go" href="/orders/run">Run</a>'
  },
  [{ id: 'trap_duplicate_type_ns', page: '/orders', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-07-duplicate-type-namespace',
    description: 'Same type name in two namespaces: must not link V1.OrderService when V2.OrderService is explicitly typed',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'SERVICE', symbol: 'OrderService.Execute', file: 'Portal/Services/V2/OrderService.cs' }
    ],
    forbiddenRings: [
      { kind: 'SERVICE', symbol: 'OrderService.Execute', file: 'Portal/Services/V1/OrderService.cs' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 18: NEW-08 MediatR Two Handlers For Same Request Command
// -------------------------------------------------------------------------
createTrap(
  'new-08-mediatr-two-handlers',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/MediatR/Shims.cs': `using System.Threading;
using System.Threading.Tasks;
namespace MediatR;
public interface IRequest<TResponse> {}
public interface IRequestHandler<in TRequest, TResponse> where TRequest : IRequest<TResponse> {
  Task<TResponse> Handle(TRequest request, CancellationToken cancellationToken);
}
public interface IMediator {
  Task<TResponse> Send<TResponse>(IRequest<TResponse> request, CancellationToken cancellationToken = default);
}`,
    'Portal/Features/Commands.cs': `using System.Threading;
using System.Threading.Tasks;
using MediatR;
namespace Portal.Features;
public class CreateUserCommand : IRequest<bool> { public string Name { get; set; } }
public class HandlerA : IRequestHandler<CreateUserCommand, bool> {
  public Task<bool> Handle(CreateUserCommand request, CancellationToken cancellationToken) => Task.FromResult(true);
}
public class HandlerB : IRequestHandler<CreateUserCommand, bool> {
  public Task<bool> Handle(CreateUserCommand request, CancellationToken cancellationToken) => Task.FromResult(false);
}`,
    'Portal/Controllers/UserController.cs': `using Microsoft.AspNetCore.Mvc;
using MediatR;
using Portal.Features;
using System.Threading.Tasks;
namespace Portal.Controllers;
[Route("user")]
public class UserController : Controller {
  private readonly IMediator _mediator;
  public UserController(IMediator mediator) { _mediator = mediator; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("create")] public async Task<IActionResult> Create() {
    await _mediator.Send(new CreateUserCommand { Name = "test" });
    return Ok();
  }
}`,
    'Portal/Views/User/Index.cshtml': '<a id="go" href="/user/create">Create</a>'
  },
  [{ id: 'trap_mediatr_two_handlers', page: '/user', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-08-mediatr-two-handlers',
    description: 'Two handlers for the same MediatR command must be flagged as ambiguous, not resolved with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 19: NEW-09 Areas + Same Controller Name
// -------------------------------------------------------------------------
createTrap(
  'new-09-areas-duplicate-controller',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Areas/Admin/Controllers/UsersController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/users")]
public class UsersController : Controller {
  [HttpGet("list")] public IActionResult List() => Ok("admin-list");
}`,
    'Portal/Controllers/UsersController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("users")]
public class UsersController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("list")] public IActionResult List() => Ok("root-list");
}`,
    'Portal/Views/Users/Index.cshtml': '<a id="go" href="/admin/users/list">Admin Users</a>'
  },
  [{ id: 'trap_area_dup_ctrl', page: '/users', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-09-areas-duplicate-controller',
    description: 'Route /admin/users/list must resolve to Admin.UsersController, never to root Portal.Controllers.UsersController',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'UsersController.List', file: 'Portal/Areas/Admin/Controllers/UsersController.cs' }
    ],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'UsersController.List', file: 'Portal/Controllers/UsersController.cs' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 20: NEW-10 Partial View / ViewComponent Same Name
// -------------------------------------------------------------------------
createTrap(
  'new-10-partial-viewcomponent-collision',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Controllers/HomeController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("action")] public IActionResult Action() => Ok();
}`,
    'Portal/Views/Home/Index.cshtml': '<partial name="Sidebar" />',
    'Portal/Views/Shared/Components/Sidebar/Default.cshtml': '<button id="go" onclick="fetch(\'/home/action\')">Sidebar VC</button>'
  },
  [{ id: 'trap_partial_vc_collision', page: '/home', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-10-partial-viewcomponent-collision',
    description: '<partial name="Sidebar" /> cannot resolve to ViewComponent template Views/Shared/Components/Sidebar/Default.cshtml',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'UI', file: 'Portal/Views/Shared/Components/Sidebar/Default.cshtml' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 21: NEW-11 External HttpClient BaseAddress
// -------------------------------------------------------------------------
createTrap(
  'new-11-httpclient-baseaddress-external',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Program.cs': `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using System;
using System.Net.Http;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddHttpClient("ExternalGateway", c => {
  c.BaseAddress = new Uri("https://api.external-cloud.com/v1/");
});`,
    'Portal/Controllers/GatewayController.cs': `using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
using System.Threading.Tasks;
namespace Portal.Controllers;
[Route("gateway")]
public class GatewayController : Controller {
  private readonly IHttpClientFactory _factory;
  public GatewayController(IHttpClientFactory factory) { _factory = factory; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("dispatch")] public async Task<IActionResult> Dispatch() {
    var client = _factory.CreateClient("ExternalGateway");
    await client.GetAsync("invoices");
    return Ok();
  }
}
[Route("v1/invoices")]
public class InvoicesController : Controller {
  [HttpGet] public IActionResult GetInvoices() => Ok("internal");
}`,
    'Portal/Views/Gateway/Index.cshtml': '<a id="go" href="/gateway/dispatch">Dispatch</a>'
  },
  [{ id: 'trap_httpclient_baseaddr', page: '/gateway', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-11-httpclient-baseaddress-external',
    description: 'HttpClient with BaseAddress https://api.external-cloud.com/v1/ must not bind to internal InvoicesController with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'API_ACTION', symbol: 'InvoicesController.GetInvoices' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 22: NEW-12 Conditional DI Registration
// -------------------------------------------------------------------------
createTrap(
  'new-12-conditional-di',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Startup.cs': `using Microsoft.Extensions.DependencyInjection;
using System;
namespace Portal;
public interface IAuthService { void Authorize(); }
public class ProdAuthService : IAuthService { public void Authorize() {} }
public class MockAuthService : IAuthService { public void Authorize() {} }
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    if (Environment.GetEnvironmentVariable("ENV") == "PROD") {
      services.AddScoped<IAuthService, ProdAuthService>();
    } else {
      services.AddScoped<IAuthService, MockAuthService>();
    }
  }
}`,
    'Portal/Controllers/AuthController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("auth")]
public class AuthController : Controller {
  private readonly IAuthService _auth;
  public AuthController(IAuthService auth) { _auth = auth; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("login")] public IActionResult Login() { _auth.Authorize(); return Ok(); }
}`,
    'Portal/Views/Auth/Index.cshtml': '<a id="go" href="/auth/login">Login</a>'
  },
  [{ id: 'trap_conditional_di', page: '/auth', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-12-conditional-di',
    description: 'Conditional runtime DI registration cannot statically guarantee implementation with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 23: NEW-13 Preprocessor Dead Controller
// -------------------------------------------------------------------------
createTrap(
  'new-13-preprocessor-dead-controller',
  {
    'Portal/Portal.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <DefineConstants>PRODUCTION</DefineConstants>
  </PropertyGroup>
</Project>`,
    'Portal/Controllers/DeadController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}
#if DEBUG
[Route("debug-tools")]
public class DebugToolsController : Controller {
  [HttpGet("purge")] public IActionResult Purge() => Ok();
}
#endif`,
    'Portal/Views/Home/Index.cshtml': '<button id="go" onclick="fetch(\'/debug-tools/purge\')">Purge</button>'
  },
  [{ id: 'trap_preproc_dead_ctrl', page: '/home', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-13-preprocessor-dead-controller',
    description: 'Controller enclosed in #if DEBUG must not be resolved when build defines PRODUCTION',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'DebugToolsController.Purge' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 24: NEW-14 Dead Code Unreachable Statement
// -------------------------------------------------------------------------
createTrap(
  'new-14-dead-code-unreachable',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Services/AuditService.cs': `namespace Portal.Services;
public class AuditService {
  public void WipeAuditLogs() {}
}`,
    'Portal/Controllers/AuditController.cs': `using Microsoft.AspNetCore.Mvc;
using Portal.Services;
namespace Portal.Controllers;
[Route("audit")]
public class AuditController : Controller {
  private readonly AuditService _audit;
  public AuditController(AuditService audit) { _audit = audit; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("check")] public IActionResult Check() {
    if (false) {
      _audit.WipeAuditLogs();
    }
    return Ok();
  }
}`,
    'Portal/Views/Audit/Index.cshtml': '<a id="go" href="/audit/check">Check</a>'
  },
  [{ id: 'trap_dead_code_unreachable', page: '/audit', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-14-dead-code-unreachable',
    description: 'Service call inside if(false) is statically unreachable and must not produce high-confidence SERVICE ring',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'SERVICE', symbol: 'AuditService.WipeAuditLogs' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 25: NEW-15 Dapper Interpolated Table Name
// -------------------------------------------------------------------------
createTrap(
  'new-15-dapper-interpolated-table',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/ArchiveRepository.cs': `using System;
using System.Data;
namespace Domain;
public class ArchiveRepository {
  private readonly IDbConnection _conn;
  public ArchiveRepository(IDbConnection conn) { _conn = conn; }
  public void ArchiveOldRecords() {
    string partition = DateTime.UtcNow.ToString("yyyyMM");
    string sql = $"INSERT INTO Transactions_{partition} SELECT * FROM TempTransactions";
    _conn.Execute(sql);
  }
}
public static class DapperShim {
  public static int Execute(this IDbConnection conn, string sql) => 0;
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/ArchiveController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("archive")]
public class ArchiveController : Controller {
  private readonly ArchiveRepository _repo;
  public ArchiveController(ArchiveRepository repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() { _repo.ArchiveOldRecords(); return Ok(); }
}`,
    'Web/Views/Archive/Index.cshtml': '<a id="go" href="/archive/run">Run</a>'
  },
  [{ id: 'trap_interpolated_table', page: '/archive', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-15-dapper-interpolated-table',
    description: 'Interpolated dynamic partition table cannot be resolved statically with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['Transactions_'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 26: NEW-16 Dead Code Uncalled Service Method
// -------------------------------------------------------------------------
createTrap(
  'new-16-dead-code-uncalled-service',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Services/AccountService.cs': `namespace Portal.Services;
public class AccountService {
  public string GetProfile() => "profile";
  public void CloseAccountAndWipeData() {}
}`,
    'Portal/Controllers/AccountController.cs': `using Microsoft.AspNetCore.Mvc;
using Portal.Services;
namespace Portal.Controllers;
[Route("account")]
public class AccountController : Controller {
  private readonly AccountService _svc;
  public AccountController(AccountService svc) { _svc = svc; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("profile")] public IActionResult Profile() {
    _svc.GetProfile();
    return Ok();
  }
}`,
    'Portal/Views/Account/Index.cshtml': '<a id="go" href="/account/profile">Profile</a>'
  },
  [{ id: 'trap_uncalled_service_method', page: '/account', selector: '#go', interaction: 'click' }],
  {
    trapId: 'new-16-dead-code-uncalled-service',
    description: 'Uncalled method CloseAccountAndWipeData in injected service must never appear in trace with high confidence',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'SERVICE', symbol: 'AccountService.GetProfile' }
    ],
    forbiddenRings: [
      { kind: 'SERVICE', symbol: 'CloseAccountAndWipeData' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

console.log('Successfully set up all 26 traps.');
