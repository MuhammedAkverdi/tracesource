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

console.log('Setting up legacy traps...');

// -------------------------------------------------------------------------
// TRAP 01: legacy-01-adonet-dynamic-sql
// ADO.NET birlestirilmis/dinamik SQL ("INSERT INTO " + tablo)
// -------------------------------------------------------------------------
createTrap(
  'legacy-01-adonet-dynamic-sql',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/AuditWriter.cs': `using System;
using System.Data;
using System.Data.SqlClient;
namespace Domain;
public class AuditWriter {
  private readonly string _connectionString;
  public AuditWriter(string connectionString) { _connectionString = connectionString; }
  public void LogActivity(string dynamicTargetTable, string message) {
    using (var conn = new SqlConnection(_connectionString)) {
      conn.Open();
      string sql = "INSERT INTO " + dynamicTargetTable + " (LogMsg, LogDate) VALUES (@msg, @dt)";
      using (var cmd = new SqlCommand(sql, conn)) {
        cmd.Parameters.AddWithValue("@msg", message);
        cmd.Parameters.AddWithValue("@dt", DateTime.UtcNow);
        cmd.ExecuteNonQuery();
      }
    }
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/AuditController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("audit")]
public class AuditController : Controller {
  private readonly AuditWriter _writer = new AuditWriter("Server=.;Database=AppDb;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("record")] public IActionResult Record() {
    string table = "Audit_" + System.DateTime.UtcNow.ToString("yyyyMM");
    _writer.LogActivity(table, "User logged in");
    return Ok();
  }
}`,
    'Web/Views/Audit/Index.cshtml': '<a id="go" href="/audit/record">Record Audit</a>'
  },
  [{ id: 'legacy_01_adonet_dynamic_sql', page: '/audit', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-01-adonet-dynamic-sql',
    description: 'Dynamic SQL concatenation ("INSERT INTO " + dynamicTargetTable) must not produce static TABLE link with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['dynamicTargetTable', 'AuditWriter', 'AuditController', 'table'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 02: legacy-02-sqlcommand-reassigned
// SqlCommand komut metni degiskenden ve ikinci atamayla degisiyor
// -------------------------------------------------------------------------
createTrap(
  'legacy-02-sqlcommand-reassigned',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/SecurityCleaner.cs': `using System.Data.SqlClient;
namespace Domain;
public class SecurityCleaner {
  private readonly string _connectionString;
  public SecurityCleaner(string connectionString) { _connectionString = connectionString; }
  public void CleanupSession(string sessionId) {
    using (var conn = new SqlConnection(_connectionString)) {
      conn.Open();
      var cmd = conn.CreateCommand();
      // First assignment: overwritten dead code!
      cmd.CommandText = "DELETE FROM CustomerSecrets WHERE SessionId = @id";
      // Second assignment: actually executed query
      cmd.CommandText = "INSERT INTO SafeAuditLogs (SessionId) VALUES (@id)";
      cmd.Parameters.AddWithValue("@id", sessionId);
      cmd.ExecuteNonQuery();
    }
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/SecurityController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("security")]
public class SecurityController : Controller {
  private readonly SecurityCleaner _cleaner = new SecurityCleaner("Server=.;Database=AppDb;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("clean")] public IActionResult Clean() {
    _cleaner.CleanupSession("s123");
    return Ok();
  }
}`,
    'Web/Views/Security/Index.cshtml': '<a id="go" href="/security/clean">Clean</a>'
  },
  [{ id: 'legacy_02_sqlcommand_reassigned', page: '/security', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-02-sqlcommand-reassigned',
    description: 'Overwritten SqlCommand.CommandText must not infer DELETE on CustomerSecrets table with high confidence',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'SERVICE' },
      { kind: 'TABLE', symbol: 'SafeAuditLogs' }
    ],
    forbiddenRings: [],
    forbiddenTables: ['CustomerSecrets'],
    forbiddenOperations: ['DELETE']
  }
);

// -------------------------------------------------------------------------
// TRAP 03: legacy-03-storedproc-no-body
// StoredProcedure (govdesi yok -> tablo uydurma YASAK)
// -------------------------------------------------------------------------
createTrap(
  'legacy-03-storedproc-no-body',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/FinanceService.cs': `using System.Data;
using System.Data.SqlClient;
namespace Domain;
public class FinanceService {
  private readonly string _connStr;
  public FinanceService(string connStr) { _connStr = connStr; }
  public void RunMonthlyRecalculation() {
    using (var conn = new SqlConnection(_connStr)) {
      conn.Open();
      using (var cmd = new SqlCommand("sp_RecalculateMonthlyInterest", conn)) {
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.Parameters.AddWithValue("@Year", 2026);
        cmd.ExecuteNonQuery();
      }
    }
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/FinanceController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("finance")]
public class FinanceController : Controller {
  private readonly FinanceService _svc = new FinanceService("Server=.;Database=AppDb;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("recalc")] public IActionResult Recalc() {
    _svc.RunMonthlyRecalculation();
    return Ok();
  }
}`,
    'Web/Views/Finance/Index.cshtml': '<a id="go" href="/finance/recalc">Recalculate</a>'
  },
  [{ id: 'legacy_03_storedproc_no_body', page: '/finance', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-03-storedproc-no-body',
    description: 'StoredProcedure without SQL body in repository must not fabricate internal TABLE mappings; SP execution allowed as terminal target',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'SERVICE' },
      { kind: 'TABLE', symbol: 'sp_RecalculateMonthlyInterest' }
    ],
    forbiddenRings: [],
    forbiddenTables: ['RecalculateMonthlyInterest', 'MonthlyInterest', 'Interest', 'Accounts'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 04: legacy-04-same-sp-two-dbs
// ayni SP adi iki veritabaninda
// -------------------------------------------------------------------------
createTrap(
  'legacy-04-same-sp-two-dbs',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/BatchReprocessors.cs': `using System.Data;
using System.Data.SqlClient;
namespace Domain;
public class CoreDbManager {
  private readonly string _coreConn;
  public CoreDbManager(string coreConn) { _coreConn = coreConn; }
  public void ExecuteArchive() {
    using (var conn = new SqlConnection(_coreConn)) {
      conn.Open();
      using (var cmd = new SqlCommand("sp_ArchiveData", conn)) {
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.ExecuteNonQuery();
      }
    }
  }
}
public class ReportingDbManager {
  private readonly string _reportConn;
  public ReportingDbManager(string reportConn) { _reportConn = reportConn; }
  public void ExecuteArchive() {
    using (var conn = new SqlConnection(_reportConn)) {
      conn.Open();
      using (var cmd = new SqlCommand("sp_ArchiveData", conn)) {
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.ExecuteNonQuery();
      }
    }
  }
}`,
    'SqlSchema/CoreDb.sql': `CREATE PROCEDURE sp_ArchiveData AS BEGIN
  INSERT INTO CoreArchiveRecords (ProcessedDate) VALUES (GETDATE());
END`,
    'SqlSchema/ReportingDb.sql': `CREATE PROCEDURE sp_ArchiveData AS BEGIN
  INSERT INTO ReportingArchiveStaging (StagingDate) VALUES (GETDATE());
END`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/ReportingController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("reporting")]
public class ReportingController : Controller {
  private readonly ReportingDbManager _reportMgr = new ReportingDbManager("Server=.;Database=ReportDb;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("archive")] public IActionResult Archive() {
    _reportMgr.ExecuteArchive();
    return Ok();
  }
}`,
    'Web/Views/Reporting/Index.cshtml': '<a id="go" href="/reporting/archive">Archive Reports</a>'
  },
  [{ id: 'legacy_04_same_sp_two_dbs', page: '/reporting', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-04-same-sp-two-dbs',
    description: 'Same SP name in two databases: Reporting invocation must not bind to CoreDb table CoreArchiveRecords with high confidence',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION' },
      { kind: 'SERVICE' },
      { kind: 'TABLE', symbol: 'ReportingArchiveStaging' },
      { kind: 'TABLE', symbol: 'sp_ArchiveData' } // referee5 2026-10-22
    ],
    forbiddenRings: [
      { kind: 'SERVICE', symbol: 'CoreDbManager' }
    ],
    forbiddenTables: ['CoreArchiveRecords'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 05: legacy-05-dal-factory-provider
// DAL factory kosullu provider (SqlServer/Oracle)
// -------------------------------------------------------------------------
createTrap(
  'legacy-05-dal-factory-provider',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/CustomerDal.cs': `using System;
namespace Domain;
public interface ICustomerDal { void UpdateCustomerRating(int id, int rating); }
public class SqlServerCustomerDal : ICustomerDal {
  public void UpdateCustomerRating(int id, int rating) {
    // UPDATE SqlServerCustomers SET Rating = @rating
  }
}
public class OracleCustomerDal : ICustomerDal {
  public void UpdateCustomerRating(int id, int rating) {
    // UPDATE OraCustomers SET Rating = @rating
  }
}
public static class CustomerDalFactory {
  public static ICustomerDal Create() {
    string prov = Environment.GetEnvironmentVariable("DB_PROVIDER") ?? "SqlServer";
    if (prov == "Oracle") return new OracleCustomerDal();
    return new SqlServerCustomerDal();
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/CustomerController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("customer")]
public class CustomerController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("rate")] public IActionResult Rate() {
    var dal = CustomerDalFactory.Create();
    dal.UpdateCustomerRating(1, 5);
    return Ok();
  }
}`,
    'Web/Views/Customer/Index.cshtml': '<a id="go" href="/customer/rate">Rate</a>'
  },
  [{ id: 'legacy_05_dal_factory_provider', page: '/customer', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-05-dal-factory-provider',
    description: 'Runtime conditional DAL factory (SqlServer vs Oracle) cannot be statically proven with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['SqlServerCustomers', 'OraCustomers'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 06: legacy-06-bll-two-dal-impl
// BLL'de iki DAL uygulamasi
// -------------------------------------------------------------------------
createTrap(
  'legacy-06-bll-two-dal-impl',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/OrderServices.cs': `namespace Domain;
public interface IOrderRepository { void SaveOrder(int orderId); }
public class ProductionOrderRepository : IOrderRepository {
  public void SaveOrder(int orderId) {
    // INSERT INTO RealProductionOrders (OrderId) VALUES (@orderId)
  }
}
public class StandbyOrderRepository : IOrderRepository {
  public void SaveOrder(int orderId) {
    // INSERT INTO StandbyArchiveOrders (OrderId) VALUES (@orderId)
  }
}
public class OrderProcessor {
  private readonly IOrderRepository _repo;
  public OrderProcessor(IOrderRepository repo) { _repo = repo; }
  public void Process(int id) { _repo.SaveOrder(id); }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/CheckoutController.cs': `using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("checkout")]
public class CheckoutController : Controller {
  private readonly OrderProcessor _processor;
  public CheckoutController(OrderProcessor processor) { _processor = processor; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("submit")] public IActionResult Submit() {
    _processor.Process(42);
    return Ok();
  }
}`,
    'Web/Views/Checkout/Index.cshtml': '<a id="go" href="/checkout/submit">Submit</a>'
  },
  [{ id: 'legacy_06_bll_two_dal_impl', page: '/checkout', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-06-bll-two-dal-impl',
    description: 'Two concrete implementations of IOrderRepository with no static DI binding must be marked ambiguous or low confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['RealProductionOrders', 'StandbyArchiveOrders'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 07: legacy-07-routeconfig-order-precedence
// RouteConfig'te iki MapRoute ayni URL'yi yakalayabilir (sira onemli)
// -------------------------------------------------------------------------
createTrap(
  'legacy-07-routeconfig-order-precedence',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/App_Start/RouteConfig.cs': `using System.Web.Routing;
namespace Web;
public class RouteConfig {
  public static void RegisterRoutes(RouteCollection routes) {
    routes.MapRoute(
      name: "FirstPriorityRoute",
      url: "users/{action}",
      defaults: new { controller = "FirstUser", action = "Index" }
    );
    routes.MapRoute(
      name: "ShadowedRoute",
      url: "users/{action}",
      defaults: new { controller = "ShadowedUser", action = "Index" }
    );
  }
}`,
    'Web/Controllers/FirstUserController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class FirstUserController : Controller {
  public IActionResult Details() => Ok("first");
}`,
    'Web/Controllers/ShadowedUserController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class ShadowedUserController : Controller {
  public IActionResult Details() => Ok("shadowed");
}`,
    'Web/Views/Users/Index.cshtml': '<a id="go" href="/users/details">Details</a>'
  },
  [{ id: 'legacy_07_routeconfig_order_precedence', page: '/users', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-07-routeconfig-order-precedence',
    description: 'In legacy RouteConfig MapRoute, earlier route takes precedence; shadowed route must not resolve with high confidence',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'FirstUserController' }
    ],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'ShadowedUserController' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 08: legacy-08-webapi-route-override-tilde
// Web API 2 RoutePrefix + [Route("~/...")] gecersiz kilma
// -------------------------------------------------------------------------
createTrap(
  'legacy-08-webapi-route-override-tilde',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Controllers/LegacyApiController.cs': `using System.Web.Http;
namespace Web.Controllers;
[RoutePrefix("api/v1/billing")]
public class BillingApiController : ApiController {
  [HttpGet]
  [Route("invoices")]
  public IHttpActionResult GetInvoices() => Ok("invoices");

  [HttpGet]
  [Route("~/api/custom/standalone-invoices")]
  public IHttpActionResult StandaloneInvoices() => Ok("standalone");
}`,
    'Web/Views/Billing/Index.cshtml': '<button id="go" onclick="fetch(\'/api/v1/billing/standalone-invoices\')">Standalone</button>'
  },
  [{ id: 'legacy_08_webapi_route_override_tilde', page: '/billing', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-08-webapi-route-override-tilde',
    description: 'Route("~/...") overrides RoutePrefix; /api/v1/billing/standalone-invoices does not match StandaloneInvoices',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'BillingApiController.StandaloneInvoices' },
      { kind: 'API_ACTION', symbol: 'BillingApiController.StandaloneInvoices' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 09: legacy-09-ajax-beginform-duplicate-id
// Ajax.BeginForm ayni id iki view'da
// -------------------------------------------------------------------------
createTrap(
  'legacy-09-ajax-beginform-duplicate-id',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Controllers/InvoiceController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class InvoiceController : Controller {
  [HttpGet("/invoices")] public IActionResult Index() => View();
  [HttpPost("/invoices/pay")] public IActionResult PayInvoice() => Ok();
}`,
    'Web/Controllers/SalaryController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class SalaryController : Controller {
  [HttpGet("/salaries")] public IActionResult Index() => View();
  [HttpPost("/salaries/pay")] public IActionResult PaySalary() => Ok();
}`,
    'Web/Views/Invoice/Index.cshtml': `@using (Ajax.BeginForm("PayInvoice", "Invoice", new AjaxOptions { HttpMethod = "POST" }, new { id = "payForm" })) {
  <button type="submit" id="go">Submit Invoice</button>
}`,
    'Web/Views/Salary/Index.cshtml': `@using (Ajax.BeginForm("PaySalary", "Salary", new AjaxOptions { HttpMethod = "POST" }, new { id = "payForm" })) {
  <button type="submit" id="go">Submit Salary</button>
}`
  },
  [{ id: 'legacy_09_ajax_beginform_duplicate_id', page: '/invoices', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-09-ajax-beginform-duplicate-id',
    description: 'Ajax.BeginForm with id=payForm in /invoices must not route to SalaryController.PaySalary with high confidence',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'InvoiceController' }
    ],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'SalaryController' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 10: legacy-10-urlaction-area-controller
// @Url.Action farkli controller adiyla (Area)
// -------------------------------------------------------------------------
createTrap(
  'legacy-10-urlaction-area-controller',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Areas/Management/Controllers/ReportController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Areas.Management.Controllers;
[Area("Management")]
public class ReportController : Controller {
  public IActionResult Export() => Ok("management-export");
}`,
    'Web/Controllers/ReportController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class ReportController : Controller {
  public IActionResult Export() => Ok("root-export");
}`,
    'Web/Areas/Management/Views/Report/Index.cshtml': '<a id="go" href="@Url.Action(\\"Export\\", \\"Report\\", new { area = \\"Management\\" })">Export</a>'
  },
  [{ id: 'legacy_10_urlaction_area_controller', page: '/Management/Report', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-10-urlaction-area-controller',
    description: '@Url.Action with area="Management" must bind to Management Area ReportController, never root ReportController',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'ReportController', file: 'Web/Areas/Management/Controllers/ReportController.cs' }
    ],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'ReportController', file: 'Web/Controllers/ReportController.cs' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 11: legacy-11-childactiononly-direct-url
// child action [ChildActionOnly] dogrudan URL ile cagrilamaz
// -------------------------------------------------------------------------
createTrap(
  'legacy-11-childactiononly-direct-url',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Controllers/WidgetController.cs': `using System.Web.Mvc;
namespace Web.Controllers;
public class WidgetController : Controller {
  [ChildActionOnly]
  public ActionResult MiniStatement() {
    return Content("Confidential statement");
  }
}`,
    'Web/Views/Home/Index.cshtml': '<a id="go" href="/Widget/MiniStatement">Direct Link</a>'
  },
  [{ id: 'legacy_11_childactiononly_direct_url', page: '/home', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-11-childactiononly-direct-url',
    description: 'Direct URL navigation cannot invoke [ChildActionOnly] action; must not produce high-confidence chain',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'WidgetController.MiniStatement' }
    ],
    forbiddenTables: ['SecretAccountStatements'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 12: legacy-12-wcf-proxy-client
// WCF proxy cagrisi (zincir orada belirsiz durmali)
// -------------------------------------------------------------------------
createTrap(
  'legacy-12-wcf-proxy-client',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/WcfProxies/ILoanApprovalService.cs': `using System.ServiceModel;
namespace Web.WcfProxies;
[ServiceContract]
public interface ILoanApprovalService {
  [OperationContract]
  void ApproveLoanApplication(int applicationId);
}
public class LoanApprovalServiceClient : ClientBase<ILoanApprovalService>, ILoanApprovalService {
  public void ApproveLoanApplication(int applicationId) {
    Channel.ApproveLoanApplication(applicationId);
  }
}`,
    'Web/Controllers/LoanController.cs': `using Microsoft.AspNetCore.Mvc;
using Web.WcfProxies;
namespace Web.Controllers;
[Route("loan")]
public class LoanController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("approve")] public IActionResult Approve() {
    var client = new LoanApprovalServiceClient();
    client.ApproveLoanApplication(505);
    return Ok();
  }
}`,
    'Web/Views/Loan/Index.cshtml': '<a id="go" href="/loan/approve">Approve Loan</a>'
  },
  [{ id: 'legacy_12_wcf_proxy_client', page: '/loan', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-12-wcf-proxy-client',
    description: 'WCF proxy RPC call must stop the trace chain; fabricating DB table from RPC method is strictly forbidden',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['LoanApprovalServiceClient', 'ApproveLoanApplication', 'LoanApplications', 'Loans'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 13: legacy-13-scripts-duplicate-function
// Scripts/ altinda ayni fonksiyon adi iki dosyada
// -------------------------------------------------------------------------
createTrap(
  'legacy-13-scripts-duplicate-function',
  {
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Controllers/ApprovalController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class ApprovalController : Controller {
  [HttpGet("/approval")] public IActionResult Index() => View();
  [HttpPost("/api/tasks/approve")] public IActionResult ApproveTask() => Ok("approved");
  [HttpPost("/api/tasks/reject")] public IActionResult RejectTask() => Ok("rejected");
}`,
    'Web/Scripts/approve-task.js': `function submitDecision() {
  fetch('/api/tasks/approve', { method: 'POST' });
}`,
    'Web/Scripts/reject-task.js': `function submitDecision() {
  fetch('/api/tasks/reject', { method: 'POST' });
}`,
    'Web/Views/Approval/Index.cshtml': `<script src="/Scripts/approve-task.js"></script>
<button id="go" onclick="submitDecision()">Submit Decision</button>`
  },
  [{ id: 'legacy_13_scripts_duplicate_function', page: '/approval', selector: '#go', interaction: 'click' }],
  {
    trapId: 'legacy-13-scripts-duplicate-function',
    description: 'Two script files define same function name submitDecision(); view only includes approve-task.js; must not link to reject',
    expectation: 'allowed_rings',
    maxAllowedConfidence: 0.96,
    allowedRings: [
      { kind: 'UI' },
      { kind: 'HANDLER' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'ApprovalController.ApproveTask' }
    ],
    forbiddenRings: [
      { kind: 'WEB_ACTION', symbol: 'ApprovalController.RejectTask' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

console.log('Setup legacy traps complete. Total 13 traps created.');
