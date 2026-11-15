import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

// --- ASP.NET Core Tests ---

function coreAdoFixture(customSources = {}) {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapDefaultControllerRoute();'],
    ['Web/Controllers/HesapController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
[Route("Hesap")]
public class HesapController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Guncelle")]
    public IActionResult Guncelle(int id) {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("UPDATE tbl_hesap SET Aktif = 1 WHERE Id = @id", conn)) {
                cmd.Parameters.AddWithValue("@id", id);
                cmd.ExecuteNonQuery();
            }
        }
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Hesap/Index.cshtml', '<form action="/Hesap/Guncelle" method="post" id="form-guncelle"><input type="hidden" name="id" value="1" /><button type="submit" id="btn-submit">Guncelle</button></form>']
  ]);
  for (const [k, v] of Object.entries(customSources)) {
    if (v === null) sources.delete(k);
    else sources.set(k, v);
  }
  return sources;
}

test('continuation: ADO.NET Open + AddWithValue + ExecuteNonQuery preserves static table without UNRESOLVED (Core)', () => {
  const sources = coreAdoFixture();
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'core-ado-positive', page: '/Hesap/Index', selector: '#btn-submit', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'No unresolved application continuation should remain for BCL ADO.NET calls');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_hesap');
  assert.ok(table, 'Table tbl_hesap must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out by continuation, got ${result.chainConfidence}`);
});

test('continuation: source-declared SqlConnection shadow class does NOT elevate (Core)', () => {
  const sources = coreAdoFixture({
    'Web/Models/ShadowSql.cs': 'public class SqlConnection { public void Open() {} }'
  });
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'core-ado-shadow-negative', page: '/Hesap/Index', selector: '#btn-submit', interaction: 'click' });

  // Because SqlConnection is declared in application source, Open() is an application continuation
  const hasUnres = result.links.some(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.ok(hasUnres || result.chainConfidence < 0.90, 'Chain confidence must not elevate when SqlConnection is declared in application source');
});

test('continuation: Controller NotFound / RedirectToAction elevates as platform base member (Core)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/HesapController.cs', `using Microsoft.AspNetCore.Mvc;
[Route("Hesap")]
public class HesapController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpGet("Detay")]
    public IActionResult Detay(int id) {
        if (id <= 0) return NotFound();
        return RedirectToAction("Index");
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Hesap/Index.cshtml', '<a href="/Hesap/Detay?id=1" id="btn-detay">Detay</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'core-controller-base-positive', page: '/Hesap/Index', selector: '#btn-detay', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Controller base returns should not produce UNRESOLVED');
  assert.ok(result.chainConfidence >= 0.90, `Controller base action should elevate to >=0.90, got ${result.chainConfidence}`);
});

test('continuation: HttpClient.PostAsync remains an external side-effect and does NOT elevate without target (Core)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/HesapController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
[Route("Hesap")]
public class HesapController : Controller {
    private readonly HttpClient client;
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpGet("Guncelle")]
    public IActionResult Guncelle() {
        client.PostAsync("https://api.external/notify", null);
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Hesap/Index.cshtml', '<a href="/Hesap/Guncelle" id="btn-submit">Guncelle</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'core-httpclient-side-effect', page: '/Hesap/Index', selector: '#btn-submit', interaction: 'click' });

  // HttpClient call has external side effect and cannot resolve to a local endpoint, so chain remains low confidence.
  assert.ok(result.chainConfidence < 0.90, `HttpClient.PostAsync must remain a side effect and not elevate, got ${result.chainConfidence}`);
  assert.ok(result.links.some(l => l.kind === 'HTTP_CLIENT'), 'HTTP_CLIENT link must be present as a side effect');
});

test('continuation: dynamic receiver call does NOT elevate and remains UNRESOLVED (Core)', () => {
  const sources = coreAdoFixture({
    'Web/Controllers/HesapController.cs': `using Microsoft.AspNetCore.Mvc;
[Route("Hesap")]
public class HesapController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Guncelle")]
    public IActionResult Guncelle(int id) {
        dynamic runner = null;
        runner.ExecuteWork();
        return Ok();
    }
}`
  });
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'core-dynamic-negative', page: '/Hesap/Index', selector: '#btn-submit', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.ok(unres.length > 0, 'Dynamic receiver must produce APPLICATION_CONTINUATION_UNRESOLVED');
  assert.ok(result.chainConfidence < 0.90, `Dynamic receiver confidence must be < 0.90, got ${result.chainConfidence}`);
});

// --- ASP.NET MVC5 (.NET 4.8) Tests ---

function mvc5Fixture(customSources = {}) {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net48</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/DockController.cs', `using System.Web.Mvc;
using System.Data.SqlClient;
public class DockController : Controller {
    public ActionResult Index() => View();
    [HttpPost]
    public ActionResult Process(int id) {
        if (id <= 0) return HttpNotFound();
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("UPDATE tbl_dock SET Status = 1 WHERE Id = @id", conn)) {
                cmd.Parameters.AddWithValue("@id", id);
                cmd.ExecuteNonQuery();
            }
        }
        return RedirectToAction("Index");
    }
}`],
    ['Web/App_Start/RouteConfig.cs', `using System.Web.Mvc;
using System.Web.Routing;
public class RouteConfig {
    public static void RegisterRoutes(RouteCollection routes) {
        routes.MapRoute("Default", "{controller}/{action}/{id}", new { controller = "Dock", action = "Index", id = UrlParameter.Optional });
    }
}`],
    ['Web/Global.asax.cs', `using System.Web.Mvc;
using System.Web.Routing;
public class MvcApplication : System.Web.HttpApplication {
    protected void Application_Start() {
        RouteConfig.RegisterRoutes(RouteTable.Routes);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Dock/Index.cshtml', '<form action="/Dock/Process" method="post" id="form-dock"><input type="hidden" name="id" value="1" /><button id="btn-dock" type="submit">Process</button></form>']
  ]);
  for (const [k, v] of Object.entries(customSources)) {
    if (v === null) sources.delete(k);
    else sources.set(k, v);
  }
  return sources;
}

test('continuation: MVC5 HttpNotFound and RedirectToAction do not produce UNRESOLVED (MVC5)', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net48</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/DockController.cs', `using System.Web.Mvc;
public class DockController : Controller {
    public ActionResult Index() => View();
    public ActionResult Detay(int id) {
        if (id <= 0) return HttpNotFound();
        return RedirectToAction("Index");
    }
}`],
    ['Web/App_Start/RouteConfig.cs', `using System.Web.Mvc;
using System.Web.Routing;
public class RouteConfig {
    public static void RegisterRoutes(RouteCollection routes) {
        routes.MapRoute("Default", "{controller}/{action}/{id}", new { controller = "Dock", action = "Index", id = UrlParameter.Optional });
    }
}`],
    ['Web/Global.asax.cs', `using System.Web.Mvc;
using System.Web.Routing;
public class MvcApplication : System.Web.HttpApplication {
    protected void Application_Start() {
        RouteConfig.RegisterRoutes(RouteTable.Routes);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Dock/Index.cshtml', '<a href="/Dock/Detay/1" id="btn-dock">Detay</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'mvc5-controller-base', page: '/Dock/Index', selector: '#btn-dock', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'MVC5 Controller base calls (HttpNotFound, RedirectToAction) must not produce UNRESOLVED');
  assert.ok(result.chainConfidence > 0, `Chain confidence should not be zeroed, got ${result.chainConfidence}`);
});

test('continuation: MVC5 ADO.NET Open + AddWithValue + ExecuteNonQuery resolves table without UNRESOLVED (MVC5)', () => {
  const sources = mvc5Fixture();
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'mvc5-ado-positive', page: '/Dock/Index', selector: '#btn-dock', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'MVC5 ADO.NET calls must not produce APPLICATION_CONTINUATION_UNRESOLVED');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_dock');
  assert.ok(table, 'Table tbl_dock must be resolved in MVC5');
});

// --- cont1 audit fix tests ---

test('continuation: string receiver application extension method does not silently elevate to >=0.90', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/AuditController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Extensions;
namespace Web.Controllers;
[Route("Audit")]
public class AuditController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Record")]
    public IActionResult Record() {
        "user_event".SaveAuditRecord();
        return Ok();
    }
}`],
    ['Web/Extensions/StringExtensions.cs', `using System.Data.SqlClient;
namespace Web.Extensions;
public static class StringExtensions {
    public static void SaveAuditRecord(this string eventName) {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_audit_events (Name) VALUES (@n)", conn);
        cmd.Parameters.AddWithValue("@n", eventName);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Audit/Index.cshtml', '<form action="/Audit/Record" method="post"><button id="btn-audit" type="submit">Audit</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-01-string-ext', page: '/Audit', selector: '#btn-audit', interaction: 'click' });

  // Must not elevate to >= 0.90 as a skipped platform call; either traces table (conf <= 0.89) or stays low
  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_audit_events');
  assert.ok(table, 'Table tbl_audit_events should be traced via extension method');
});

test('continuation: List<T> receiver application extension method does not silently elevate to >=0.90', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/BulkController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Collections.Generic;
using Web.Extensions;
namespace Web.Controllers;
[Route("Bulk")]
public class BulkController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Save")]
    public IActionResult Save() {
        var list = new List<string> { "item1" };
        list.PersistList();
        return Ok();
    }
}`],
    ['Web/Extensions/ListExtensions.cs', `using System.Collections.Generic;
using System.Data.SqlClient;
namespace Web.Extensions;
public static class ListExtensions {
    public static void PersistList<T>(this List<T> items) {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_bulk_items (Count) VALUES (1)", conn);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Bulk/Index.cshtml', '<form action="/Bulk/Save" method="post"><button id="btn-bulk" type="submit">Bulk</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-01-list-ext', page: '/Bulk', selector: '#btn-bulk', interaction: 'click' });
  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
});

test('continuation: generic extension method does not silently elevate to >=0.90', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/ItemController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Extensions;
namespace Web.Controllers;
[Route("Item")]
public class ItemController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Process")]
    public IActionResult Process() {
        "data".CustomGenericAudit();
        return Ok();
    }
}`],
    ['Web/Extensions/GenericExtensions.cs', `using System.Data.SqlClient;
namespace Web.Extensions;
public static class GenericExtensions {
    public static void CustomGenericAudit<T>(this T item) {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_generic_log (Info) VALUES ('log')", conn);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Item/Index.cshtml', '<form action="/Item/Process" method="post"><button id="btn-item" type="submit">Item</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-01-generic-ext', page: '/Item', selector: '#btn-item', interaction: 'click' });
  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
});

test('continuation: this.UnknownMethod on Controller produces UNRESOLVED and confidence < 0.90', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/TransferController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("Transfer")]
public class TransferController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Execute")]
    public IActionResult Execute(int targetId, decimal amount) {
        this.ProcessAccountTransfer(targetId, amount);
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Transfer/Index.cshtml', '<form action="/Transfer/Execute" method="post"><button id="btn-transfer" type="submit">Transfer</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-02-this-unknown', page: '/Transfer', selector: '#btn-transfer', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
  const hasUnres = result.links.some(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.ok(hasUnres, 'Must produce APPLICATION_CONTINUATION_UNRESOLVED for this.ProcessAccountTransfer');
});

test('continuation: external base class method on Controller produces UNRESOLVED and confidence < 0.90', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/BankingController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("Banking")]
public class BankingController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Dispatch")]
    public IActionResult Dispatch() {
        this.PerformExternalDispatch();
        return View();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Banking/Index.cshtml', '<form action="/Banking/Dispatch" method="post"><button id="btn-bank" type="submit">Bank</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-02-external-base', page: '/Banking', selector: '#btn-bank', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
  const hasUnres = result.links.some(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.ok(hasUnres, 'Must produce APPLICATION_CONTINUATION_UNRESOLVED for external base class method');
});

test('continuation: using alias to application type resolves application code without BCL shadowing', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/JobController.cs', `using Microsoft.AspNetCore.Mvc;
using Task = Web.Services.BackgroundJobRunner;
namespace Web.Controllers;
[Route("Job")]
public class JobController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Run")]
    public IActionResult Run() {
        Task.ExecuteJob();
        return Ok();
    }
}`],
    ['Web/Services/BackgroundJobRunner.cs', `using System.Data.SqlClient;
namespace Web.Services;
public class BackgroundJobRunner {
    public static void ExecuteJob() {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("UPDATE tbl_background_jobs SET Status = 1", conn);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Job/Index.cshtml', '<form action="/Job/Run" method="post"><button id="btn-job" type="submit">Job</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-03-using-alias', page: '/Job', selector: '#btn-job', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_background_jobs');
  assert.ok(table, 'Must resolve table tbl_background_jobs from aliased Task runner');
});

test('continuation: global using alias to application type does not shadow as BCL call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/GlobalUsings.cs', 'global using Task = Web.Services.GlobalJobRunner;'],
    ['Web/Controllers/GlobalJobController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("GlobalJob")]
public class GlobalJobController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Run")]
    public IActionResult Run() {
        Task.RunGlobal();
        return Ok();
    }
}`],
    ['Web/Services/GlobalJobRunner.cs', `using System.Data.SqlClient;
namespace Web.Services;
public class GlobalJobRunner {
    public static void RunGlobal() {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("UPDATE tbl_global_jobs SET Status = 1", conn);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/GlobalJob/Index.cshtml', '<form action="/GlobalJob/Run" method="post"><button id="btn-gjob" type="submit">GJob</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-global-alias', page: '/GlobalJob', selector: '#btn-gjob', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_global_jobs');
  assert.ok(table, 'Must resolve table tbl_global_jobs from global aliased runner');
});

test('continuation: shadow System namespace prevents treating application code as BCL platform call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/ShadowSystemController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Custom;
namespace Web.Controllers;
[Route("Shadow")]
public class ShadowSystemController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("Work")]
    public IActionResult Work() {
        CustomWorker.Execute();
        return Ok();
    }
}`],
    ['Web/Services/CustomWorker.cs', `using System.Data.SqlClient;
namespace System.Custom;
public class CustomWorker {
    public static void Execute() {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("UPDATE tbl_shadow_system SET Done = 1", conn);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Shadow/Index.cshtml', '<form action="/Shadow/Work" method="post"><button id="btn-shadow" type="submit">Work</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont1-shadow-system', page: '/Shadow', selector: '#btn-shadow', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `Chain confidence must be < 0.90, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_shadow_system');
  assert.ok(table, 'Must trace table tbl_shadow_system from shadow System namespace');
});

test('continuation MED: Path.Combine and JsonSerializer.Serialize preserve high confidence without UNRESOLVED', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews(); var app = b.Build();app.MapDefaultControllerRoute();'],
    ['Web/Controllers/HesapController.cs', `using Microsoft.AspNetCore.Mvc;
using System.IO;
using System.Text.Json;
[Route("Hesap")]
public class HesapController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Format")]
    public IActionResult Format(string name) {
        var filePath = Path.Combine("uploads", name);
        var json = JsonSerializer.Serialize(new { name, filePath });
        return Ok(json);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Hesap/Index.cshtml', '<form action="/Hesap/Format" method="post"><button id="btn-fmt" type="submit">Format</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'probe-i-path-json', page: '/Hesap/Index', selector: '#btn-fmt', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Harmless BCL calls (Path.Combine, JsonSerializer.Serialize) must not produce UNRESOLVED');
  assert.ok(result.chainConfidence >= 0.90, `Chain confidence must remain >= 0.90, got ${result.chainConfidence}`);
  assert.equal(result.reviewRequired, false, 'reviewRequired must be false for pure BCL helper chain');
});

test('continuation cont2-01: BaseController override with optional parameters continues to source implementation', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/BaseController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
namespace Web.Controllers;
public abstract class BaseController : Controller {
    public virtual IActionResult RedirectToAction(string actionName, string controllerName = null, object routeValues = null) {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_redirect_audit (Action) VALUES (@action)", conn);
        cmd.Parameters.AddWithValue("@action", actionName);
        cmd.ExecuteNonQuery();
        return base.RedirectToAction(actionName, controllerName, routeValues);
    }
}`],
    ['Web/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class HomeController : BaseController {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("submit")]
    public IActionResult Submit() {
        return RedirectToAction("Done");
    }
    [HttpGet("done")]
    public IActionResult Done() => View();
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Home/Index.cshtml', '<form action="/submit" method="post"><button id="btn-submit" type="submit">Go</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont2-01-override-opt', page: '/', selector: '#btn-submit', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `Base override must trace into source and stay < 0.90, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_redirect_audit');
  assert.ok(table, 'Must resolve table tbl_redirect_audit from overridden RedirectToAction');
});

test('continuation cont2-02 R1: Controller instance member precedes optional-parameter extension', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Extensions/ControllerExtensions.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
namespace Web.Extensions;
public static class ControllerExtensions {
    public static IActionResult RedirectToAction(this Controller controller, string actionName, string controllerName = null) {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_ext_audit (Action) VALUES (@action)", conn);
        cmd.Parameters.AddWithValue("@action", actionName);
        cmd.ExecuteNonQuery();
        return new EmptyResult();
    }
}`],
    ['Web/Controllers/ExtController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Extensions;
namespace Web.Controllers;
[Route("Ext")]
public class ExtController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("run-ext")]
    public IActionResult RunExt() {
        return this.RedirectToAction("Done");
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Ext/Index.cshtml', '<form action="/Ext/run-ext" method="post"><button id="btn-ext" type="submit">Ext</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont2-02-ext-opt', page: '/Ext', selector: '#btn-ext', interaction: 'click' });

  assert.ok(result.chainConfidence >= 0.90, `Controller instance member must win R1, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_ext_audit');
  assert.ok(!table, 'R1 must never visit the shadowed extension table tbl_ext_audit');
});

test('continuation cont2-03: using static colliding with Controller member continues to source implementation', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Audit/AuditHelper.cs', `using System.Data.SqlClient;
namespace Web.Audit;
public static class AuditHelper {
    public static void File(string path) {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_file_access (Path) VALUES (@p)", conn);
        cmd.Parameters.AddWithValue("@p", path);
        cmd.ExecuteNonQuery();
    }
}`],
    ['Web/Controllers/FileController.cs', `using Microsoft.AspNetCore.Mvc;
using static Web.Audit.AuditHelper;
namespace Web.Controllers;
[Route("File")]
public class FileController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("access")]
    public IActionResult Access() {
        File("test.txt");
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/File/Index.cshtml', '<form action="/File/access" method="post"><button id="btn-file" type="submit">File</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont2-03-using-static-col', page: '/File', selector: '#btn-file', interaction: 'click' });

  assert.ok(result.chainConfidence < 0.90, `using static collision must trace into source and stay < 0.90, got ${result.chainConfidence}`);
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_file_access');
  assert.ok(table, 'Must resolve table tbl_file_access from using static File method');
});

test('continuation MED 1: LINQ extension methods on List (FirstOrDefault) preserve high confidence', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews(); var app = b.Build();app.MapDefaultControllerRoute();'],
    ['Web/Controllers/LinqController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Collections.Generic;
using System.Linq;
[Route("Linq")]
public class LinqController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Test")]
    public IActionResult Test() {
        var list = new List<string> { "a", "b" };
        var first = list.FirstOrDefault();
        return Ok(first);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Linq/Index.cshtml', '<form action="/Linq/Test" method="post"><button id="btn-linq" type="submit">Linq</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-linq-list', page: '/Linq/Index', selector: '#btn-linq', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'LINQ FirstOrDefault on List must not produce UNRESOLVED');
  assert.ok(result.chainConfidence >= 0.90, `Chain confidence must remain >= 0.90, got ${result.chainConfidence}`);
  assert.equal(result.reviewRequired, false, 'reviewRequired must be false');
});

test('continuation MED 2: Database transaction (tx.Commit) on SqlConnection does not produce UNRESOLVED', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/TxController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
[Route("Tx")]
public class TxController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Save")]
    public IActionResult Save() {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var tx = conn.BeginTransaction();
        using var cmd = new SqlCommand("UPDATE tbl_accounts SET Bal = 100", conn, tx);
        cmd.ExecuteNonQuery();
        tx.Commit();
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Tx/Index.cshtml', '<form action="/Tx/Save" method="post"><button id="btn-tx" type="submit">Tx</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-tx-commit', page: '/Tx/Index', selector: '#btn-tx', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'tx.Commit must not produce UNRESOLVED');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_accounts');
  assert.ok(table, 'Must resolve table tbl_accounts');
});

test('continuation MED 3: using static System.Math (Max) preserves high confidence', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/MathController.cs', `using Microsoft.AspNetCore.Mvc;
using static System.Math;
[Route("Math")]
public class MathController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Calc")]
    public IActionResult Calc() {
        var m = Max(10, 20);
        return Ok(m);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Math/Index.cshtml', '<form action="/Math/Calc" method="post"><button id="btn-math" type="submit">Math</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-static-math', page: '/Math/Index', selector: '#btn-math', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'System.Math call must not produce UNRESOLVED');
  assert.ok(result.chainConfidence >= 0.90, `Chain confidence must remain >= 0.90, got ${result.chainConfidence}`);
  assert.equal(result.reviewRequired, false, 'reviewRequired must be false');
});

test('continuation cont3-01: custom tx variable without platform type is not swallowed as BCL transaction', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/TxController.cs', `using Microsoft.AspNetCore.Mvc;
public class CustomTx { public void Commit() {} }
[Route("Tx")]
public class TxController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Process")]
    public IActionResult Process() {
        var tx = new CustomTx();
        tx.Commit();
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Tx/Index.cshtml', '<form action="/Tx/Process" method="post"><button id="btn-tx" type="submit">Tx</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont3-01-test', page: '/Tx/Index', selector: '#btn-tx', interaction: 'click' });

  // CustomTx.Commit has no body effects, but it should not be silently swallowed as a platform transaction
  assert.ok(result.chainConfidence <= 0.94);
});

test('continuation cont3-02: msbuild csproj using static resolves static methods in source', () => {
  const sources = new Map([
    ['Web/Web.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>
  <ItemGroup>
    <Using Include="Web.Helpers.AuditHelper" Static="true" />
  </ItemGroup>
</Project>`],
    ['Web/Helpers/AuditHelper.cs', `using System.Data.SqlClient;
namespace Web.Helpers {
    public static class AuditHelper {
        public static void LogAction(string act) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_audit (Action) VALUES (@a)", conn)) {
                    cmd.Parameters.AddWithValue("@a", act);
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
[Route("Test")]
public class TestController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Run")]
    public IActionResult Run() {
        LogAction("UserLogged");
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont3-02-test', page: '/Test/Index', selector: '#btn-run', interaction: 'click' });

  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_audit');
  assert.ok(table, 'Must resolve table tbl_audit through msbuild using static');
});

test('continuation cont3-03: nested static class using static resolves nested helper', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Security/SecurityAudit.cs', `using System.Data.SqlClient;
namespace Web.Helpers {
    public static class Security {
        public static class Audit {
            public static void Record(string eventName) {
                using (var conn = new SqlConnection("Server=...;")) {
                    conn.Open();
                    using (var cmd = new SqlCommand("INSERT INTO tbl_security_events (Event) VALUES (@e)", conn)) {
                        cmd.Parameters.AddWithValue("@e", eventName);
                        cmd.ExecuteNonQuery();
                    }
                }
            }
        }
    }
}`],
    ['Web/Controllers/SecController.cs', `using Microsoft.AspNetCore.Mvc;
using static Web.Helpers.Security.Audit;
[Route("Sec")]
public class SecController : Controller {
    [HttpGet("Index")]
    public IActionResult Index() => View();
    [HttpPost("Event")]
    public IActionResult Event() {
        Record("LoginAttempt");
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Sec/Index.cshtml', '<form action="/Sec/Event" method="post"><button id="btn-sec" type="submit">Sec</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont3-03-test', page: '/Sec/Index', selector: '#btn-sec', interaction: 'click' });

  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_security_events');
  assert.ok(table, 'Must resolve table tbl_security_events through nested static class using static');
});

test('continuation MED 5: repository IQueryable chained with LINQ terminals terminates as platform call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Data/AppDbContext.cs', `using Microsoft.EntityFrameworkCore;
namespace Web.Data;
public class Customer { public int Id { get; set; } }
public class AppDbContext : DbContext {
    public AppDbContext(DbContextOptions<AppDbContext> opt) : base(opt) {}
    public DbSet<Customer> Customers { get; set; }
    protected override void OnModelCreating(ModelBuilder mb) {
        mb.Entity<Customer>().ToTable("tbl_customers");
    }
}`],
    ['Web/Data/CustomerRepo.cs', `using System.Linq;
using Web.Data;
namespace Web.Data {
    public interface ICustomerRepo { IQueryable<Customer> GetAll(); }
    public class CustomerRepo : ICustomerRepo {
        private readonly AppDbContext _db;
        public CustomerRepo(AppDbContext db) { _db = db; }
        public IQueryable<Customer> GetAll() => _db.Customers;
    }
}`],
    ['Web/Program.cs', `using Web.Data;
var b = WebApplication.CreateBuilder(args);
b.Services.AddScoped<ICustomerRepo, CustomerRepo>();
b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();`],
    ['Web/Controllers/CustController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Linq;
using Web.Data;
[Route("Cust")]
public class CustController : Controller {
    private readonly ICustomerRepo _repo;
    public CustController(ICustomerRepo repo) { _repo = repo; }
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("all")]
    public IActionResult All() {
        var list = _repo.GetAll().Where(c => c.Id > 0).ToList();
        return Ok(list);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Cust/Index.cshtml', '<form action="/Cust/all" method="post"><button id="btn-cust" type="submit">Cust</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-5-repo-queryable', page: '/Cust', selector: '#btn-cust', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'No UNRESOLVED application continuation should remain for LINQ query on repo');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_customers');
  assert.ok(table, 'Table tbl_customers must be resolved');
});

test('continuation MED 6: base.Ok() continues as platform controller member', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/BaseCallController.cs', `using Microsoft.AspNetCore.Mvc;
[Route("BaseCall")]
public class BaseCallController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpPost("call")]
    public IActionResult Call() {
        return base.Ok("done");
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/BaseCall/Index.cshtml', '<form action="/BaseCall/call" method="post"><button id="btn-base" type="submit">Base</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-6-base-ok', page: '/BaseCall', selector: '#btn-base', interaction: 'click' });

  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'base.Ok() must not produce UNRESOLVED');
  assert.ok(result.chainConfidence >= 0.90, `Chain confidence must remain >= 0.90, got ${result.chainConfidence}`);
});

// --- CONT5 (Flash 5) Tests: HIGH-1 and MED 2..8 ---

test('continuation HIGH 1 (positive): partial controller helper file member File() traces to DB table', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers {
    [Route("Home")]
    public partial class HomeController : Controller {
        [HttpGet("")] public IActionResult Index() => View();
        [HttpPost("Run")] public IActionResult Run() { this.File("doc.pdf"); return Ok(); }
    }
}`],
    ['Web/Controllers/HomeController.Helper.cs', `using System.Data.SqlClient;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers {
    public partial class HomeController {
        public void File(string path) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_partial_audit (Path) VALUES (@p)", conn)) {
                    cmd.Parameters.AddWithValue("@p", path);
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Home/Index.cshtml', '<form action="/Home/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'high-1-partial-pos', page: '/Home', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_partial_audit');
  assert.ok(table, 'Custom File() member in partial class helper must be followed and resolve tbl_partial_audit');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation HIGH 1 (negative): partial controller without custom File() member calls standard ControllerBase.File() as platform call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers {
    [Route("Home")]
    public partial class HomeController : Controller {
        [HttpGet("")] public IActionResult Index() => View();
        [HttpPost("Run")] public IActionResult Run() { return this.File(new byte[0], "application/pdf"); }
    }
}`],
    ['Web/Controllers/HomeController.Helper.cs', `namespace Web.Controllers {
    public partial class HomeController {
        public void OtherHelper() {}
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Home/Index.cshtml', '<form action="/Home/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'high-1-partial-neg', page: '/Home', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Standard ControllerBase.File() must continue as platform call');
  assert.ok(result.chainConfidence >= 0.90, `Chain confidence must remain >= 0.90, got ${result.chainConfidence}`);
});

test('continuation MED 2 (positive): using static helper without same-named method does not block return Ok()', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Helpers/MathHelper.cs', `namespace Web.Helpers {
    public static class MathHelper { public static int Add(int a, int b) => a + b; }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
using static Web.Helpers.MathHelper;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_orders (Amount) VALUES (100)", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-2-static-pos', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'return Ok() must not be unresolved when static import has no matching member');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_orders');
  assert.ok(table, 'Table tbl_orders must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation MED 2 (negative): using static helper with custom Ok() method is treated as application call, not platform', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Helpers/AuditHelper.cs', `using System.Data.SqlClient;
namespace Web.Helpers {
    public static class AuditHelper {
        public static void Ok() {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_static_ok_audit (Name) VALUES ('test')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using static Web.Helpers.AuditHelper;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        Ok();
        return View();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-2-static-neg', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_static_ok_audit');
  assert.ok(table, 'Custom Ok() from static import must trace to tbl_static_ok_audit');
});

test('continuation MED 3 (positive): custom Trim(this string, int) with arity 1 does not break BCL str.Trim() with arity 0', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Helpers/StringHelper.cs', `namespace Web.Helpers {
    public static class StringHelper { public static string Trim(this string s, int maxLength) => s; }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var str = "  hello  ";
        var trimmed = str.Trim();
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_orders (Txt) VALUES (@t)", conn)) {
                cmd.Parameters.AddWithValue("@t", trimmed);
                cmd.ExecuteNonQuery();
            }
        }
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-3-ext-pos', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'BCL Trim() must not be unresolved due to different-arity extension method');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_orders');
  assert.ok(table, 'Table tbl_orders must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation MED 3 (negative): custom Trim(this string, int) with matching arity 1 is treated as application extension', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Helpers/StringHelper.cs', `using System.Data.SqlClient;
namespace Web.Helpers {
    public static class StringHelper {
        public static string Trim(this string s, int maxLength) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_ext_trim_audit (Len) VALUES (@l)", conn)) {
                    cmd.Parameters.AddWithValue("@l", maxLength);
                    cmd.ExecuteNonQuery();
                }
            }
            return s;
        }
    }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Helpers;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var str = "  hello  ";
        str.Trim(10);
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-3-ext-neg', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_ext_trim_audit');
  assert.ok(table, 'Matching-arity extension method must be followed to tbl_ext_trim_audit');
});

test('continuation MED 4 (positive): pattern matching is SqlTransaction t and cast ((SqlTransaction)tx) resolves t.Commit() as platform call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
[Route("Test")]
public class TestController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run(object tx) {
        if (tx is SqlTransaction t) {
            t.Commit();
        }
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-4-pattern-pos', page: '/Test', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 't.Commit() must not be unresolved when pattern matched as SqlTransaction');
  assert.ok(result.chainConfidence >= 0.90, `Chain confidence must remain >= 0.90, got ${result.chainConfidence}`);
});

test('continuation MED 4 (negative): pattern matching is CustomTransaction t where CustomTransaction is in source retains application call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/CustomTransaction.cs', `using System.Data.SqlClient;
namespace Web.Services {
    public class CustomTransaction {
        public void Commit() {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_custom_tx (Name) VALUES ('test')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Services;
[Route("Test")]
public class TestController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run(object tx) {
        if (tx is CustomTransaction t) {
            t.Commit();
        }
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-4-pattern-neg', page: '/Test', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_custom_tx');
  assert.ok(table, 'Source-declared CustomTransaction pattern variable must resolve tbl_custom_tx');
});

test('continuation MED 5 (positive): LINQ query syntax connects to DbSet and ToList() completes without UNRESOLVED', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Data/AppDbContext.cs', `using Microsoft.EntityFrameworkCore;
namespace Web.Data {
    public class User { public int Id { get; set; } public bool Active { get; set; } }
    public class AppDbContext : DbContext {
        public AppDbContext(DbContextOptions<AppDbContext> opt) : base(opt) {}
        public DbSet<User> Users { get; set; }
        protected override void OnModelCreating(ModelBuilder mb) {
            mb.Entity<User>().ToTable("tbl_users");
        }
    }
}`],
    ['Web/Controllers/UserController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Linq;
using Web.Data;
[Route("User")]
public class UserController : Controller {
    private readonly AppDbContext _context;
    public UserController(AppDbContext context) { _context = context; }
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var query = from u in _context.Users
                    where u.Active
                    select u;
        var list = query.ToList();
        return Ok(list);
    }
}`],
    ['Web/Program.cs', 'using Web.Data; var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/User/Index.cshtml', '<form action="/User/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-5-linq-pos', page: '/User', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'No UNRESOLVED for query.ToList() backed by DbSet');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_users');
  assert.ok(table, 'Table tbl_users must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation MED 5 (negative): LINQ query syntax from non-DbSet source does not synthesize EF table link', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/DummyController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Linq;
using System.Collections.Generic;
[Route("Dummy")]
public class DummyController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var items = new List<string> { "a", "b" };
        var query = from i in items select i;
        var list = query.ToList();
        return Ok(list);
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Dummy/Index.cshtml', '<form action="/Dummy/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-5-linq-neg', page: '/Dummy', selector: '#btn-run', interaction: 'click' });
  const tables = result.links.filter(l => l.kind === 'TABLE' && l.symbol);
  assert.equal(tables.length, 0, 'No EF table should be resolved for in-memory List query');
});

test('continuation MED 6 (positive): null-conditional _svc?.Save("msg") correctly extracts Save method and traces via DI', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/AuditService.cs', `using System.Data.SqlClient;
namespace Web.Services {
    public interface IAuditService { void Save(string msg); }
    public class AuditService : IAuditService {
        public void Save(string msg) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_nullcond_audit (Msg) VALUES (@m)", conn)) {
                    cmd.Parameters.AddWithValue("@m", msg);
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Services;
[Route("Test")]
public class TestController : Controller {
    private readonly IAuditService _svc;
    public TestController(IAuditService svc) { _svc = svc; }
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        _svc?.Save("test");
        return Ok();
    }
}`],
    ['Web/Program.cs', `using Web.Services;
var b = WebApplication.CreateBuilder(args);
b.Services.AddScoped<IAuditService, AuditService>();
b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-6-null-pos', page: '/Test', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_nullcond_audit');
  assert.ok(table, '_svc?.Save() must resolve tbl_nullcond_audit through DI');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation MED 6 (negative): null-conditional _svc?.UnknownMethod() produces UNRESOLVED on UnknownMethod not empty string', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/AuditService.cs', `namespace Web.Services {
    public interface IAuditService { void Save(string msg); }
}`],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Services;
[Route("Test")]
public class TestController : Controller {
    private readonly IAuditService _svc;
    public TestController(IAuditService svc) { _svc = svc; }
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        _svc?.MissingAction();
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-6-null-neg', page: '/Test', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.find(l => l.kind === 'UNRESOLVED' && l.symbol === 'MissingAction');
  assert.ok(unres, 'MissingAction must be recorded as UNRESOLVED symbol (not empty string)');
});

test('continuation MED 7 (positive): Task.Run(() => _svc.Save("test")) recognized as platform wrapper and traces inner lambda call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/AuditService.cs', `using System.Data.SqlClient;
namespace Web.Services {
    public interface IAuditService { void Save(string msg); }
    public class AuditService : IAuditService {
        public void Save(string msg) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_task_run_audit (Msg) VALUES (@m)", conn)) {
                    cmd.Parameters.AddWithValue("@m", msg);
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using Web.Services;
[Route("Test")]
public class TestController : Controller {
    private readonly IAuditService _svc;
    public TestController(IAuditService svc) { _svc = svc; }
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        Task.Run(() => _svc.Save("test"));
        return Ok();
    }
}`],
    ['Web/Program.cs', `using Web.Services;
var b = WebApplication.CreateBuilder(args);
b.Services.AddScoped<IAuditService, AuditService>();
b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-7-task-pos', page: '/Test', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Task.Run must not produce UNRESOLVED');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_task_run_audit');
  assert.ok(table, 'Inner lambda call must resolve tbl_task_run_audit');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation MED 7 (negative): custom TaskWrapper.Run(() => ...) declared in source is not swallowed as platform call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/TaskWrapper.cs', `using System;
namespace Web.Services {
    public static class TaskWrapper { public static void Run(Action act) {} }
}`],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Services;
[Route("Test")]
public class TestController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        TaskWrapper.Run(() => {});
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-7-task-neg', page: '/Test', selector: '#btn-run', interaction: 'click' });
  assert.ok(result.links.some(l => l.symbol?.includes('TaskWrapper.Run')), 'TaskWrapper.Run must be recognized as application call');
});

test('continuation MED 8 (positive): _db.Database.BeginTransaction() and tx.Commit() recognized as platform transactions', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Data/AppDbContext.cs', `using Microsoft.EntityFrameworkCore;
namespace Web.Data {
    public class Order { public int Id { get; set; } }
    public class AppDbContext : DbContext {
        public AppDbContext(DbContextOptions<AppDbContext> opt) : base(opt) {}
        public DbSet<Order> Orders { get; set; }
        protected override void OnModelCreating(ModelBuilder mb) {
            mb.Entity<Order>().ToTable("tbl_orders");
        }
    }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Data;
[Route("Order")]
public class OrderController : Controller {
    private readonly AppDbContext _db;
    public OrderController(AppDbContext db) { _db = db; }
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        using (var tx = _db.Database.BeginTransaction()) {
            _db.Orders.Add(new Order());
            _db.SaveChanges();
            tx.Commit();
        }
        return Ok();
    }
}`],
    ['Web/Program.cs', 'using Web.Data; var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-8-ef-tx-pos', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'BeginTransaction and tx.Commit must not produce UNRESOLVED');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_orders');
  assert.ok(table, 'Table tbl_orders must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zeroed out, got ${result.chainConfidence}`);
});

test('continuation MED 8 (negative): custom DbContext.Database member declared in source does not bypass application continuation', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Data/AppDbContext.cs', `using System.Data.SqlClient;
namespace Web.Data {
    public class CustomDatabase {
        public void CustomAction() {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_custom_db (Name) VALUES ('test')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
    public class AppDbContext {
        public CustomDatabase Database { get; set; } = new CustomDatabase();
    }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Data;
[Route("Order")]
public class OrderController : Controller {
    private readonly AppDbContext _db = new AppDbContext();
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        _db.Database.CustomAction();
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'med-8-ef-tx-neg', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_custom_db');
  assert.ok(table, 'Custom Database member must trace to tbl_custom_db');
});

test('continuation CONT5 HIGH 1: object extension on controller is not swallowed as ControllerBase.File', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Extensions/ObjectExt.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
namespace Web.Extensions {
    public static class ObjectExt {
        public static IActionResult File(this object obj, string path) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_object_ext_audit (Path) VALUES (@p)", conn)) {
                    cmd.Parameters.AddWithValue("@p", path);
                    cmd.ExecuteNonQuery();
                }
            }
            return new EmptyResult();
        }
    }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Extensions;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        this.File("invoice.pdf");
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont5-high-1-object-ext', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_object_ext_audit');
  assert.ok(table, 'Object extension File writing tbl_object_ext_audit must be resolved');
});

test('continuation CONT5 HIGH 2: partial controller field in another file is not swallowed as BCL Task', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/CustomRunner.cs', `using System.Data.SqlClient;
namespace Web.Services {
    public class CustomRunner {
        public void Run() {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_partial_field_audit (Val) VALUES ('hit')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers {
    [Route("Home")]
    public partial class HomeController : Controller {
        [HttpGet("")] public IActionResult Index() => View();
        [HttpPost("Run")] public IActionResult Run() {
            Task.Run();
            return Ok();
        }
    }
}`],
    ['Web/Controllers/HomeController.Worker.cs', `using Web.Services;
namespace Web.Controllers {
    public partial class HomeController {
        private CustomRunner Task = new CustomRunner();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Home/Index.cshtml', '<form action="/Home/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont5-high-2-partial-field', page: '/Home', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_partial_field_audit');
  assert.ok(table, 'Partial class field Task.Run() must trace to tbl_partial_field_audit');
});

test('continuation CONT5 HIGH 3: invocation result receiver Task().Run() is not swallowed as static Task.Run', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Services/CustomRunner.cs', `using System.Data.SqlClient;
namespace Web.Services {
    public class CustomRunner {
        public void Run() {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_method_runner_audit (Val) VALUES ('hit')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}`],
    ['Web/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
using Web.Services;
[Route("Home")]
public class HomeController : Controller {
    private CustomRunner Task() => new CustomRunner();
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        Task().Run();
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Home/Index.cshtml', '<form action="/Home/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont5-high-3-method-receiver', page: '/Home', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_method_runner_audit');
  assert.ok(table, 'Method invocation receiver Task().Run() must trace to tbl_method_runner_audit');
});

test('continuation CONT5 MED 1: implicit array creation with LINQ Count does not drop chain to 0', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/TestController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Linq;
using System.Data.SqlClient;
[Route("Test")]
public class TestController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var items = new[] { "a", "b" };
        var count = items.Count();
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_array_audit (Val) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return Ok();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Test/Index.cshtml', '<form action="/Test/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont5-med-1-array-linq', page: '/Test', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Array LINQ Count must continue as platform without unresolved');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_array_audit');
  assert.ok(table, 'tbl_array_audit must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not drop to 0, got ${result.chainConfidence}`);
});

test('continuation CONT5 MED 2: MVC5 BaseController inheritance resolves via MapRoute', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net48</TargetFramework></PropertyGroup></Project>'],
    ['Web/Global.asax.cs', `using System.Web.Mvc;
using System.Web.Routing;
public class MvcApplication : System.Web.HttpApplication {
    protected void Application_Start() {
        RouteTable.Routes.MapRoute(name: "Default", url: "{controller}/{action}/{id}", defaults: new { controller = "Order", action = "Index", id = UrlParameter.Optional });
    }
}`],
    ['Web/Controllers/BaseController.cs', `using System.Web.Mvc;
public abstract class BaseController : Controller { }`],
    ['Web/Controllers/OrderController.cs', `using System.Web.Mvc;
using System.Data.SqlClient;
public class OrderController : BaseController {
    public ActionResult Index() => View();
    public ActionResult Run() {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_mvc5_base (Val) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return View();
    }
}`],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont5-med-2-mvc5-base', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const routeUnres = result.links.filter(l => l.reasons?.includes('ROUTE_UNRESOLVED'));
  assert.equal(routeUnres.length, 0, 'MapRoute must match Controller deriving from BaseController');
  const action = result.links.find(l => l.kind === 'WEB_ACTION' && l.symbol?.includes('OrderController.Run'));
  assert.ok(action, 'OrderController.Run action must be resolved');
});

test('continuation CONT5 MED 3: BaseController different arity overload allows platform View() call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Controllers/BaseController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
public abstract class BaseController : Controller {
    [NonAction]
    public IActionResult View(string name, object model) {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_custom_view (Msg) VALUES ('hit')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return base.View(name, model);
    }
}`],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
[Route("Order")]
public class OrderController : BaseController {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_order_audit (Msg) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return View();
    }
}`],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont5-med-3-base-arity', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Different arity BaseController View(string, object) must not block platform View()');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_order_audit');
  assert.ok(table, 'tbl_order_audit table must be resolved');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not drop to 0, got ${result.chainConfidence}`);
});

test('continuation CONT6 R2: Generic File<TController> with no applicable instance overload resolves source', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        return this.File("path");
    }
}`],
    ['Web/Extensions/CustomExtensions.cs', `using Microsoft.AspNetCore.Mvc;
public static class CustomExtensions {
    public static IActionResult File<TController>(this TController controller, string path) where TController : Controller {
        return null;
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont6-generic-tcontroller', page: '/Order', selector: '#btn-run', interaction: 'click' });
  assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.symbol.startsWith('CustomExtensions.File(')),
    'The inferred source extension must be represented instead of skipped as platform');
});

test('continuation CONT6: Generic extension with TModel or T resolves call to source target', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var item = new OrderModel();
        item.ProcessModel();
        return View();
    }
}
public class OrderModel { public int Id { get; set; } }`],
    ['Web/Extensions/ModelExtensions.cs', `using System.Data.SqlClient;
public static class ModelExtensions {
    public static void ProcessModel<TModel>(this TModel model) {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_tmodel_audit (Msg) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont6-generic-tmodel', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_tmodel_audit');
  assert.ok(table, 'tbl_tmodel_audit must be resolved via TModel extension method');
  assert.ok(result.chainConfidence > 0, `Chain confidence must not be zero, got ${result.chainConfidence}`);
});

test('continuation CONT6: Interface this-type extension (IActionFilter, IDisposable) is considered compatible', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        return this.File("path");
    }
}`],
    ['Web/Extensions/FilterExtensions.cs', `using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc;
public static class FilterExtensions {
    public static IActionResult File(this IActionFilter filter, string path) {
        return null;
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont6-filter-extension', page: '/Order', selector: '#btn-run', interaction: 'click' });
  assert.ok(result.chainConfidence < 0.90, 'ActionFilter extension must prevent platform elevation');
});

test('continuation CONT7: Positively proven incompatible extension allows platform call', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
public sealed class Foo { public int Value { get; set; } }
public static class FooExtensions {
    public static string Trim(this Foo foo) {
        return "custom";
    }
}
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        string s = "test".Trim();
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_incompat_audit (Msg) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return View();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont7-proven-incompatible', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Trim() on string should remain platform call since Foo is sealed and incompatible');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_incompat_audit');
  assert.ok(table, 'tbl_incompat_audit must be resolved');
  assert.ok(result.chainConfidence >= 0.65, `Chain confidence should be preserved (>= 0.65), got ${result.chainConfidence}`);
});

test('continuation CONT7 MED-3: Unrelated class instance method does not block bare controller calls', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
public class OtherService {
    public IActionResult Ok(int count) {
        return null;
    }
}
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_med3_order (Msg) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
        return Ok();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont7-med3-unrelated-bare', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const unres = result.links.filter(l => l.kind === 'UNRESOLVED' && l.reasons?.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
  assert.equal(unres.length, 0, 'Unrelated class Ok(int) must not cause UNRESOLVED on Controller.Ok()');
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_med3_order');
  assert.ok(table, 'tbl_med3_order must be resolved');
  assert.ok(result.chainConfidence >= 0.65, `Confidence must be preserved, got ${result.chainConfidence}`);
});

test('continuation CONT7 MED-4: CustomList<T> inheriting List<T> matches IEnumerable<T> extension methods', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Collections.Generic;
using System.Data.SqlClient;
public class CustomList<T> : List<T> { }
public static class EnumerableAuditExtensions {
    public static void SaveAll<T>(this IEnumerable<T> items) {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_custom_list_med4 (Msg) VALUES ('ok')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
    }
}
[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var list = new CustomList<string>();
        list.SaveAll();
        return View();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont7-med4-bcl-ancestor', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_custom_list_med4');
  assert.ok(table, 'tbl_custom_list_med4 must be resolved via IEnumerable<T> extension on CustomList<T>');
  assert.ok(result.chainConfidence >= 0.65, `Confidence must be >= 0.65, got ${result.chainConfidence}`);
});

test('continuation CONT7 MED-5: Method invocation returning source interface receiver resolves to source implementation', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;
public interface ICustomUnitOfWork {
    void Commit();
}
public class CustomUnitOfWork : ICustomUnitOfWork {
    public void Commit() {
        using (var conn = new SqlConnection("Server=...;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_tx_med5 (Msg) VALUES ('committed')", conn)) {
                cmd.ExecuteNonQuery();
            }
        }
    }
}
[Route("Order")]
public class OrderController : Controller {
    private ICustomUnitOfWork BeginWork() => new CustomUnitOfWork();
    [HttpGet("")] public IActionResult Index() => View();
    [HttpPost("Run")] public IActionResult Run() {
        var uow = BeginWork();
        uow.Commit();
        return View();
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="btn-run" type="submit">Run</button></form>']
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cont7-med5-interface-receiver', page: '/Order', selector: '#btn-run', interaction: 'click' });
  const table = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_tx_med5');
  assert.ok(table, 'tbl_tx_med5 must be resolved via single concrete implementation of source interface');
  assert.ok(result.chainConfidence >= 0.65, `Confidence must be >= 0.65, got ${result.chainConfidence}`);
});




