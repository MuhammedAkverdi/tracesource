import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

function v48MultiProjectFixture({
  dalCode = '',
  bllCode = '',
  webControllerCode = '',
  scriptCode = '',
  viewHtml = '<button id="btn-act" type="button" data-id="5">Act</button>',
  sqlClientNamespace = 'System.Data.SqlClient',
  extraWebCode = '',
  dalCsprojExtra = '',
  webProgramExtra = ''
} = {}) {
  const defaultDal = dalCode || `using System;
using System.Collections.Generic;
using System.Data;
using ${sqlClientNamespace};
namespace Bank.Dal {
  public class AccountEntity {
    public int Id { get; set; }
    public string Code { get; set; }
    public decimal Balance { get; set; }
  }
  public interface IAccountDal {
    AccountEntity GetById(int id);
    int UpdateBalance(int id, decimal amount, string prefix);
  }
  public class SqlAccountDal : IAccountDal {
    private readonly string _connStr = "Server=.;Database=BankDb;Integrated Security=True;";
    public AccountEntity GetById(int id) {
      using (var conn = new SqlConnection(_connStr)) {
        conn.Open();
        using (var cmd = new SqlCommand("SELECT Id, Code, Balance FROM tbl_account WHERE Id = @Id", conn)) {
          cmd.Parameters.AddWithValue("@Id", id);
          using (var reader = cmd.ExecuteReader()) {
            if (reader.Read()) {
              return new AccountEntity {
                Id = Convert.ToInt32(reader["Id"]),
                Code = reader["Code"].ToString(),
                Balance = Convert.ToDecimal(reader["Balance"])
              };
            }
          }
        }
      }
      return null;
    }
    public int UpdateBalance(int id, decimal amount, string prefix) {
      using (var conn = new SqlConnection(_connStr)) {
        conn.Open();
        using (var cmd = new SqlCommand("UPDATE tbl_account SET Balance = @Amount, Code = @Prefix WHERE Id = @Id", conn)) {
          cmd.Parameters.AddWithValue("@Id", id);
          cmd.Parameters.AddWithValue("@Amount", amount);
          cmd.Parameters.AddWithValue("@Prefix", prefix);
          return cmd.ExecuteNonQuery();
        }
      }
    }
  }
}`;

  const defaultBll = bllCode || `using System;
using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService {
    AccountEntity GetAccount(int id);
    bool ResetBalance(int id);
  }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
    public bool ResetBalance(int id) {
      var prefix = Guid.NewGuid().ToString("N")[..8].ToUpperInvariant();
      return _dal.UpdateBalance(id, 0, prefix) > 0;
    }
  }
}`;

  const defaultController = webControllerCode || `using System.Web.Mvc;
using Bank.Bll;
namespace Bank.Web.Controllers {
  public class AccountController : Controller {
    private readonly IAccountService _service;
    public AccountController() : this(new AccountService()) { }
    public AccountController(IAccountService service) { _service = service; }
    public ActionResult Index() => View();
    public ActionResult Detail(int id) {
      var acc = _service.GetAccount(id);
      if (acc == null) return HttpNotFound();
      return Json(acc, JsonRequestBehavior.AllowGet);
    }
    [HttpPost]
    public ActionResult Reset(int id) {
      var ok = _service.ResetBalance(id);
      return Json(new { success = ok });
    }
  }
}`;

  const defaultScript = scriptCode || `$(document).ready(function () {
  $(document).on('click', '#btn-act', function () {
    var id = $(this).data('id');
    confirm('Proceed?');
    prompt('Reason:');
    $.ajax({
      url: '/Account/Reset',
      type: 'POST',
      data: { id: id },
      success: function (res) {
        console.log('Reset result:', res);
        alert('Completed');
        location.reload();
      }
    });
  });
});`;

  const entries = [
    ['Bank.Dal/Bank.Dal.csproj', `<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion><AssemblyName>Bank.Dal</AssemblyName></PropertyGroup>
  ${dalCsprojExtra}
</Project>`],
    ['Bank.Dal/AccountDal.cs', defaultDal],
    ['Bank.Bll/Bank.Bll.csproj', `<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion><AssemblyName>Bank.Bll</AssemblyName></PropertyGroup>
  <ItemGroup><ProjectReference Include="..\\Bank.Dal\\Bank.Dal.csproj" /></ItemGroup>
</Project>`],
    ['Bank.Bll/AccountService.cs', defaultBll],
    ['Bank.Web/Bank.Web.csproj', `<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion><AssemblyName>Bank.Web</AssemblyName></PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="..\\Bank.Bll\\Bank.Bll.csproj" />
    <ProjectReference Include="..\\Bank.Dal\\Bank.Dal.csproj" />
  </ItemGroup>
</Project>`],
    ['Bank.Web/Global.asax.cs', `using System.Web.Mvc; using System.Web.Routing;
namespace Bank.Web {
  public class MvcApplication : System.Web.HttpApplication {
    protected void Application_Start() {
      RouteConfig.RegisterRoutes(RouteTable.Routes);
    }
  }
}`],
    ['Bank.Web/App_Start/RouteConfig.cs', `using System.Web.Mvc; using System.Web.Routing;
namespace Bank.Web {
  public class RouteConfig {
    public static void RegisterRoutes(RouteCollection routes) {
      routes.IgnoreRoute("{resource}.axd/{*pathInfo}");
      routes.MapRoute(name: "Default", url: "{controller}/{action}/{id}", defaults: new { controller = "Account", action = "Index", id = UrlParameter.Optional });
    }
  }
}`],
    ['Bank.Web/Controllers/AccountController.cs', defaultController],
    ['Bank.Web/Views/Shared/_Layout.cshtml', '<html><head><script src="~/Scripts/jquery-3.6.0.min.js"></script><script src="~/Scripts/app.js"></script></head><body>@RenderBody()</body></html>'],
    ['Bank.Web/Views/_ViewStart.cshtml', '@{ Layout = "~/Views/Shared/_Layout.cshtml"; }'],
    ['Bank.Web/Views/Account/Index.cshtml', viewHtml],
    ['Bank.Web/Scripts/jquery-3.6.0.min.js', '/* jQuery v3.6.0 */'],
    ['Bank.Web/Scripts/app.js', defaultScript]
  ];
  if (extraWebCode) entries.push(['Bank.Web/Extra.cs', extraWebCode]);
  if (webProgramExtra) entries.push(['Bank.Web/Setup.cs', webProgramExtra]);
  return new Map(entries);
}

function mapCase(sources, { id = 'cov5', page = '/Account/Index', selector = '#btn-act', interaction = 'click' } = {}) {
  const mapper = createConfidenceMapper(sources, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } });
  return mapper({ id, page, selector, interaction });
}

test('P3.1 + P3.2 + P3.3 + P3.4 + P4.1 positive: System.Data.SqlClient ExecuteReader, Convert.ToX(reader[..]), string range [..n], poor mans DI, v4.8 multi-project and browser builtins', () => {
  const sources = v48MultiProjectFixture({
    viewHtml: `
      <button id="btn-act" type="button" data-id="5">Reset</button>
      <a id="lnk-detail" href="/Account/Detail/5">Detail</a>
    `
  });

  const detailRes = mapCase(sources, { id: 'p3-detail', selector: '#lnk-detail' });
  assert.ok(detailRes.chainConfidence >= 0.90, `Expected detail chainConfidence >= 0.90, got ${detailRes.chainConfidence}: ${JSON.stringify(detailRes.links)}`);
  assert.equal(detailRes.links.some(l => l.kind === 'UNRESOLVED'), false);
  const readTable = detailRes.links.find(l => l.kind === 'TABLE');
  assert.equal(readTable?.symbol, 'tbl_account');
  assert.equal(readTable?.op, 'READ');
  assert.ok(readTable?.confidence >= 0.90);

  const resetRes = mapCase(sources, { id: 'p3-reset', selector: '#btn-act' });
  assert.ok(resetRes.chainConfidence >= 0.90, `Expected reset chainConfidence >= 0.90, got ${resetRes.chainConfidence}: ${JSON.stringify(resetRes.links)}`);
  assert.equal(resetRes.links.some(l => l.kind === 'UNRESOLVED'), false);
  const updateTable = resetRes.links.find(l => l.kind === 'TABLE');
  assert.equal(updateTable?.symbol, 'tbl_account');
  assert.equal(updateTable?.op, 'UPDATE');
  assert.ok(updateTable?.confidence >= 0.90);
});

test('P3.1 + P3.2 positive: Microsoft.Data.SqlClient ExecuteReaderAsync, ReadAsync, reader[0], Substring + range', () => {
  const sources = v48MultiProjectFixture({
    sqlClientNamespace: 'Microsoft.Data.SqlClient',
    dalCode: `using System;
using System.Data;
using System.Threading.Tasks;
using Microsoft.Data.SqlClient;
namespace Bank.Dal {
  public class AccountEntity { public int Id { get; set; } public string Code { get; set; } }
  public interface IAccountDal { Task<AccountEntity> GetAsync(int id); }
  public class SqlAccountDal : IAccountDal {
    private readonly string _connStr = "Server=.;Database=BankDb;";
    public async Task<AccountEntity> GetAsync(int id) {
      using (var conn = new SqlConnection(_connStr)) {
        await conn.OpenAsync();
        using (var cmd = new SqlCommand("SELECT Id, Code FROM tbl_ms_account WHERE Id = @Id", conn)) {
          cmd.Parameters.Add(new SqlParameter("@Id", id));
          using (var reader = await cmd.ExecuteReaderAsync()) {
            if (await reader.ReadAsync()) {
              var raw = reader[1].ToString().Substring(0, 4)[..2].ToUpperInvariant();
              return new AccountEntity { Id = Convert.ToInt32(reader[0]), Code = raw };
            }
          }
        }
      }
      return null;
    }
  }
}`,
    bllCode: `using System.Threading.Tasks;
using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { Task<AccountEntity> GetAccountAsync(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public Task<AccountEntity> GetAccountAsync(int id) => _dal.GetAsync(id);
  }
}`,
    webControllerCode: `using System.Threading.Tasks;
using System.Web.Mvc;
using Bank.Bll;
namespace Bank.Web.Controllers {
  public class AccountController : Controller {
    private readonly IAccountService _service;
    public AccountController() : this(new AccountService()) { }
    public AccountController(IAccountService service) { _service = service; }
    public ActionResult Index() => View();
    public async Task<ActionResult> Detail(int id) {
      var item = await _service.GetAccountAsync(id);
      return Json(item, JsonRequestBehavior.AllowGet);
    }
  }
}`,
    viewHtml: '<a id="lnk-async-detail" href="/Account/Detail/5">Detail</a>'
  });

  const res = mapCase(sources, { selector: '#lnk-async-detail' });
  assert.ok(res.chainConfidence >= 0.90, `Expected chainConfidence >= 0.90, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
  assert.equal(res.links.some(l => l.kind === 'UNRESOLVED'), false);
  assert.equal(res.links.find(l => l.kind === 'TABLE')?.symbol, 'tbl_ms_account');
});

test('P3.1 negatives (at least 2): passing SqlDataReader to another method and calling unknown method on reader fail closed', () => {
  // Negative 1: reader passed to another method in source
  const escapedReaderSources = v48MultiProjectFixture({
    dalCode: `using System;
using System.Data.SqlClient;
namespace Bank.Dal {
  public class AccountEntity { public int Id { get; set; } }
  public interface IAccountDal { AccountEntity GetById(int id); }
  public class SqlAccountDal : IAccountDal {
    private AccountEntity MapFromReader(SqlDataReader r) => new AccountEntity { Id = 1 };
    public AccountEntity GetById(int id) {
      using (var conn = new SqlConnection("Server=.;")) {
        conn.Open();
        using (var cmd = new SqlCommand("SELECT Id FROM tbl_account WHERE Id = @Id", conn)) {
          cmd.Parameters.AddWithValue("@Id", id);
          using (var reader = cmd.ExecuteReader()) {
            return MapFromReader(reader);
          }
        }
      }
    }
  }
}`,
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { AccountEntity GetAccount(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
  }
}`,
    webControllerCode: `using System.Web.Mvc; using Bank.Bll;
namespace Bank.Web.Controllers {
  public class AccountController : Controller {
    private readonly IAccountService _service;
    public AccountController() : this(new AccountService()) { }
    public AccountController(IAccountService service) { _service = service; }
    public ActionResult Index() => View();
    public ActionResult Detail(int id) => Json(_service.GetAccount(id), JsonRequestBehavior.AllowGet);
  }
}`,
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  const escapedRes = mapCase(escapedReaderSources);
  assert.ok(escapedRes.chainConfidence < 0.90, `Expected < 0.90 when reader is passed to another method, got ${escapedRes.chainConfidence}`);
  assert.ok(escapedRes.links.some(l => l.kind === 'UNRESOLVED' && l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')));

  // Negative 2: unverified custom call on reader[col] or reader itself
  const unknownReaderCallSources = v48MultiProjectFixture({
    dalCode: `using System;
using System.Data.SqlClient;
namespace Bank.Dal {
  public class AccountEntity { public int Id { get; set; } }
  public interface IAccountDal { AccountEntity GetById(int id); }
  public class SqlAccountDal : IAccountDal {
    public AccountEntity GetById(int id) {
      using (var conn = new SqlConnection("Server=.;")) {
        conn.Open();
        using (var cmd = new SqlCommand("SELECT Id FROM tbl_account WHERE Id = @Id", conn)) {
          cmd.Parameters.AddWithValue("@Id", id);
          using (var reader = cmd.ExecuteReader()) {
            if (reader.Read()) {
              reader.CustomAdvance();
              return new AccountEntity { Id = (int)reader["Id"] };
            }
          }
        }
      }
      return null;
    }
  }
}`,
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { AccountEntity GetAccount(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
  }
}`,
    webControllerCode: `using System.Web.Mvc; using Bank.Bll;
namespace Bank.Web.Controllers {
  public class AccountController : Controller {
    private readonly IAccountService _service;
    public AccountController() : this(new AccountService()) { }
    public AccountController(IAccountService service) { _service = service; }
    public ActionResult Index() => View();
    public ActionResult Detail(int id) => Json(_service.GetAccount(id), JsonRequestBehavior.AllowGet);
  }
}`,
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  const unknownRes = mapCase(unknownReaderCallSources);
  assert.ok(unknownRes.chainConfidence < 0.90, `Expected < 0.90 for unknown reader method, got ${unknownRes.chainConfidence}`);
  assert.ok(unknownRes.links.some(l => l.kind === 'UNRESOLVED'));
});

test('P3.2 negatives (at least 3): dynamic SQL concatenation/interpolation, StoredProcedure, and multi-table JOIN fail closed', () => {
  function makeDalWithCommand(cmdBody) {
    return v48MultiProjectFixture({
      dalCode: `using System;
using System.Data;
using System.Data.SqlClient;
namespace Bank.Dal {
  public class AccountEntity { public int Id { get; set; } }
  public interface IAccountDal { AccountEntity GetById(int id); }
  public class SqlAccountDal : IAccountDal {
    public AccountEntity GetById(int id) {
      using (var conn = new SqlConnection("Server=.;")) {
        conn.Open();
        ${cmdBody}
      }
      return null;
    }
  }
}`,
      bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { AccountEntity GetAccount(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
  }
}`,
      webControllerCode: `using System.Web.Mvc; using Bank.Bll;
namespace Bank.Web.Controllers {
  public class AccountController : Controller {
    private readonly IAccountService _service;
    public AccountController() : this(new AccountService()) { }
    public AccountController(IAccountService service) { _service = service; }
    public ActionResult Index() => View();
    public ActionResult Detail(int id) => Json(_service.GetAccount(id), JsonRequestBehavior.AllowGet);
  }
}`,
      viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
    });
  }

  // 1a. Dynamic SQL concatenation
  const dynConcat = mapCase(makeDalWithCommand(`
    using (var cmd = new SqlCommand("SELECT Id FROM tbl_account WHERE Id = " + id, conn)) {
      using (var reader = cmd.ExecuteReader()) { if (reader.Read()) return new AccountEntity { Id = (int)reader["Id"] }; }
    }
  `));
  assert.ok(dynConcat.chainConfidence < 0.90);
  assert.ok(dynConcat.links.some(l => l.kind === 'TABLE' && l.reasons.includes('SQL_STATIC_TABLE_UNRESOLVED')));

  // 1b. Dynamic SQL interpolation
  const dynInterp = mapCase(makeDalWithCommand(`
    using (var cmd = new SqlCommand($"SELECT Id FROM tbl_account WHERE Id = {id}", conn)) {
      using (var reader = cmd.ExecuteReader()) { if (reader.Read()) return new AccountEntity { Id = (int)reader["Id"] }; }
    }
  `));
  assert.ok(dynInterp.chainConfidence < 0.90);
  assert.ok(dynInterp.links.some(l => l.kind === 'TABLE' && l.reasons.includes('SQL_STATIC_TABLE_UNRESOLVED')));

  // 2. Stored Procedure
  const spRes = mapCase(makeDalWithCommand(`
    using (var cmd = new SqlCommand("sp_GetAccountById", conn)) {
      cmd.CommandType = CommandType.StoredProcedure;
      cmd.Parameters.AddWithValue("@Id", id);
      using (var reader = cmd.ExecuteReader()) { if (reader.Read()) return new AccountEntity { Id = (int)reader["Id"] }; }
    }
  `));
  assert.ok(spRes.chainConfidence < 0.90);
  const spTable = spRes.links.find(l => l.kind === 'TABLE');
  assert.equal(spTable?.targetKind, 'STORED_PROCEDURE');
  assert.ok(spTable?.reasons.includes('STORED_PROCEDURE_TABLE_UNRESOLVED'));

  // 3. Multi-table JOIN
  const joinRes = mapCase(makeDalWithCommand(`
    using (var cmd = new SqlCommand("SELECT a.Id FROM tbl_account a INNER JOIN tbl_customer c ON a.CustomerId = c.Id WHERE a.Id = @Id", conn)) {
      cmd.Parameters.AddWithValue("@Id", id);
      using (var reader = cmd.ExecuteReader()) { if (reader.Read()) return new AccountEntity { Id = (int)reader["Id"] }; }
    }
  `));
  assert.ok(joinRes.chainConfidence < 0.90);
  assert.ok(joinRes.links.some(l => l.kind === 'TABLE' && l.reasons.includes('SQL_STATIC_TABLE_UNRESOLVED')));
});

test('P3.3 negatives (at least 3): conditional ctor chain, multiple parameterized ctors, DI conflict, and MVC5 DependencyResolver.SetResolver fail closed', () => {
  // 1. Conditional ctor chain
  const condCtor = v48MultiProjectFixture({
    bllCode: `using System; using Bank.Dal;
namespace Bank.Bll {
  public class FallbackAccountDal : IAccountDal {
    public AccountEntity GetById(int id) => null;
    public int UpdateBalance(int id, decimal amount, string prefix) => 0;
  }
  public interface IAccountService { AccountEntity GetAccount(int id); bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(DateTime.Now.Ticks > 0 ? (IAccountDal)new SqlAccountDal() : new FallbackAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`,
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  assert.ok(mapCase(condCtor).chainConfidence < 0.90);

  // 2. Multiple parameterized ctors (3 constructors total)
  const multiCtor = v48MultiProjectFixture({
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { AccountEntity GetAccount(int id); bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountService(IAccountDal dal, string tag) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`,
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  assert.ok(mapCase(multiCtor).chainConfidence < 0.90);

  // 3. DI registration conflict with poor man's DI
  const diConflict = v48MultiProjectFixture({
    extraWebCode: `using Microsoft.Extensions.DependencyInjection; using Bank.Bll;
namespace Bank.Web {
  public class OtherAccountService : IAccountService {
    public Bank.Dal.AccountEntity GetAccount(int id) => null;
    public bool ResetBalance(int id) => false;
  }
  public class Startup {
    public void ConfigureServices(IServiceCollection services) {
      services.AddScoped<IAccountService, OtherAccountService>();
    }
  }
}`,
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  assert.ok(mapCase(diConflict).chainConfidence < 0.90);

  // 4. MVC5 DependencyResolver.SetResolver present -> prioritizes DI rule (disables default poor man's DI activation)
  const setResolverSources = v48MultiProjectFixture({
    extraWebCode: `using System.Web.Mvc;
namespace Bank.Web {
  public static class DiConfig {
    public static void Register() {
      DependencyResolver.SetResolver(null);
    }
  }
}`,
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  assert.ok(mapCase(setResolverSources).chainConfidence < 0.90);
});

test('P3.4 positive & negatives (at least 2): v4.8 project reference preserves TARGET_FRAMEWORK_UNAVAILABLE, while conditional or missing project reference fails closed', () => {
  const validSources = v48MultiProjectFixture({
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  const catalog = buildConfidenceCatalog(validSources, { semantic: true });
  assert.ok(catalog.semanticProjects.every(p => p.status === 'TARGET_FRAMEWORK_UNAVAILABLE'), JSON.stringify(catalog.semanticProjects));

  // Negative 1: Lower project has MSBuild Condition -> PROJECT_EVALUATION_UNSUPPORTED -> upper project gets PROJECT_REFERENCE_UNAVAILABLE
  const conditionalDal = v48MultiProjectFixture({
    dalCsprojExtra: '<ItemGroup Condition="\'$(Configuration)\'==\'Debug\'"><Reference Include="System" /></ItemGroup>',
    viewHtml: '<a id="btn-act" href="/Account/Detail/5">Detail</a>'
  });
  const condCatalog = buildConfidenceCatalog(conditionalDal, { semantic: true });
  assert.ok(condCatalog.semanticProjects.some(p => p.status === 'PROJECT_REFERENCE_UNAVAILABLE'));
  assert.ok(mapCase(conditionalDal).chainConfidence < 0.90);

  // Negative 2: Missing lower project .csproj -> PROJECT_REFERENCE_UNAVAILABLE and fails closed
  const missingDal = new Map(validSources);
  missingDal.delete('Bank.Dal/Bank.Dal.csproj');
  const missingCatalog = buildConfidenceCatalog(missingDal, { semantic: true });
  assert.ok(missingCatalog.semanticProjects.some(p => p.status === 'PROJECT_REFERENCE_UNAVAILABLE'));
  assert.ok(mapCase(missingDal).chainConfidence < 0.90);
});

test('P4.1 negatives (at least 2): location.href assignment and unresolved/shadowed calls in callback or handler fail closed', () => {
  // Negative 1: location.href assignment inside AJAX success callback (side-effecting navigation!)
  const callbackHrefSources = v48MultiProjectFixture({
    scriptCode: `$(document).ready(function () {
  $(document).on('click', '#btn-act', function () {
    var id = $(this).data('id');
    $.ajax({
      url: '/Account/Reset',
      type: 'POST',
      data: { id: id },
      success: function (res) {
        console.log(res);
        window.location.href = '/Account/Detail/5';
      }
    });
  });
});`
  });
  const callbackHrefRes = mapCase(callbackHrefSources);
  assert.ok(callbackHrefRes.chainConfidence < 0.90, `Expected < 0.90 when location.href is assigned in callback, got ${callbackHrefRes.chainConfidence}`);
  assert.ok(callbackHrefRes.links.some(l => l.reasons?.includes('CALLBACK_EFFECT_UNRESOLVED')));

  // Negative 2: location.href assignment alongside AJAX in handler (multiple HTTP destinations)
  const handlerHrefSources = v48MultiProjectFixture({
    scriptCode: `$(document).ready(function () {
  $(document).on('click', '#btn-act', function () {
    var id = $(this).data('id');
    $.post('/Account/Reset', { id: id });
    location.href = '/Account/Detail/5';
  });
});`
  });
  const handlerHrefRes = mapCase(handlerHrefSources);
  assert.ok(handlerHrefRes.chainConfidence < 0.90, `Expected < 0.90 when location.href is assigned alongside $.post, got ${handlerHrefRes.chainConfidence}`);

  // Negative 3: Unresolved call inside console.log(...) argument in callback
  const nestedUnresolvedSources = v48MultiProjectFixture({
    scriptCode: `$(document).ready(function () {
  $(document).on('click', '#btn-act', function () {
    var id = $(this).data('id');
    $.ajax({
      url: '/Account/Reset',
      type: 'POST',
      data: { id: id },
      success: function (res) {
        console.log(unknownExternalTracker(res));
      }
    });
  });
});`
  });
  const nestedRes = mapCase(nestedUnresolvedSources);
  assert.ok(nestedRes.chainConfidence < 0.90, `Expected < 0.90 when console.log contains an unresolved call, got ${nestedRes.chainConfidence}`);
});

test('COV5B Hakem Karari: configuration-dependent factory (AppSettings ??, Web.config present/absent, IConfiguration["x"]) stays low as FACTORY_SELECTION_CONDITIONAL; unconditional single-return factory stays high', () => {
  const dalWithOracleAndSql = `using System;
using System.Data.SqlClient;
namespace Bank.Dal {
  public class AccountEntity { public int Id { get; set; } }
  public interface IAccountDal {
    AccountEntity GetById(int id);
    int UpdateBalance(int id, decimal amount, string prefix);
  }
  public class SqlAccountDal : IAccountDal {
    private readonly string _connStr = "Server=.;Database=BankDb;";
    public AccountEntity GetById(int id) => null;
    public int UpdateBalance(int id, decimal amount, string prefix) {
      using (var conn = new SqlConnection(_connStr)) {
        conn.Open();
        using (var cmd = new SqlCommand("UPDATE tbl_account SET Balance = @Amount WHERE Id = @Id", conn)) {
          cmd.Parameters.AddWithValue("@Id", id);
          cmd.Parameters.AddWithValue("@Amount", amount);
          return cmd.ExecuteNonQuery();
        }
      }
    }
  }
  public class OracleAccountDal : IAccountDal {
    public AccountEntity GetById(int id) => null;
    public int UpdateBalance(int id, decimal amount, string prefix) => 0;
  }
}`;

  const configFactoryBll = `using System.Configuration;
using Bank.Dal;
namespace Bank.Bll {
  public static class DalFactory {
    public static IAccountDal Create() {
      var provider = ConfigurationManager.AppSettings["DalProvider"] ?? "SqlServer";
      if (provider == "Oracle") return new OracleAccountDal();
      return new SqlAccountDal();
    }
  }
  public interface IAccountService { AccountEntity GetAccount(int id); bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(DalFactory.Create()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`;

  // 1. AppSettings ?? default (key absent in Web.config) -> low (< 0.90) + FACTORY_SELECTION_CONDITIONAL
  const absentSources = v48MultiProjectFixture({ dalCode: dalWithOracleAndSql, bllCode: configFactoryBll });
  absentSources.set('Bank.Web/Web.config', '<configuration><appSettings/></configuration>');
  const absentRes = mapCase(absentSources);
  assert.ok(absentRes.chainConfidence < 0.90, `Expected < 0.90 for AppSettings ?? default, got ${absentRes.chainConfidence}`);
  const absentRepos = absentRes.links.filter(l => l.kind === 'REPOSITORY');
  assert.equal(absentRepos.length, 2, 'Candidate factory branches should be listed');
  assert.ok(absentRepos.every(l => l.confidence < 0.90 && l.reasons.includes('FACTORY_SELECTION_CONDITIONAL')));
  assert.ok(absentRes.links.filter(l => l.kind === 'TABLE').every(l => l.confidence < 0.90));

  // 2. Key present in Web.config -> still low (< 0.90) + FACTORY_SELECTION_CONDITIONAL (deploy transform / environment override possible)
  const presentSources = v48MultiProjectFixture({ dalCode: dalWithOracleAndSql, bllCode: configFactoryBll });
  presentSources.set('Bank.Web/Web.config', '<configuration><appSettings><add key="DalProvider" value="SqlServer"/></appSettings></configuration>');
  const presentRes = mapCase(presentSources);
  assert.ok(presentRes.chainConfidence < 0.90, `Expected < 0.90 even when key is in Web.config, got ${presentRes.chainConfidence}`);
  assert.ok(presentRes.links.filter(l => l.kind === 'REPOSITORY').every(l => l.confidence < 0.90 && l.reasons.includes('FACTORY_SELECTION_CONDITIONAL')));

  // 3. IConfiguration["x"] branching -> low (< 0.90) + FACTORY_SELECTION_CONDITIONAL
  const coreSources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app = b.Build(); app.MapControllers(); app.Run();'],
    ['App/appsettings.json', '{"DalProvider":"SqlServer"}'],
    ['App/Source.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using System.Data.SqlClient;
namespace App;
public interface IAccountDal { void Reset(int id); }
public class SqlAccountDal : IAccountDal {
  public void Reset(int id) {
    using var conn = new SqlConnection("Server=.;");
    conn.Open();
    using var cmd = new SqlCommand("UPDATE tbl_account SET Balance = 0 WHERE Id = @Id", conn);
    cmd.Parameters.AddWithValue("@Id", id);
    cmd.ExecuteNonQuery();
  }
}
public class OracleAccountDal : IAccountDal { public void Reset(int id) { } }
public static class DalFactory {
  public static IAccountDal Create(IConfiguration cfg) {
    var p = cfg["DalProvider"] ?? "SqlServer";
    if (p == "Oracle") return new OracleAccountDal();
    return new SqlAccountDal();
  }
}
[Route("account")]
public class AccountController : Controller {
  private readonly IAccountDal _dal;
  public AccountController(IConfiguration cfg) { _dal = DalFactory.Create(cfg); }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpPost("reset")] public IActionResult Reset(int id) { _dal.Reset(id); return Ok(); }
}`],
    ['App/Views/Account/Index.cshtml', '<button id="btn-act" type="button">Reset</button><script>$(document).on("click", "#btn-act", function() { $.post("/account/reset", { id: 1 }); });</script>']
  ]);
  const coreRes = createConfidenceMapper(coreSources, { semantic: true })({ id: 'icfg-factory', page: '/account', selector: '#btn-act', interaction: 'click' });
  assert.ok(coreRes.chainConfidence < 0.90, `Expected < 0.90 for IConfiguration factory branching, got ${coreRes.chainConfidence}`);
  assert.ok(coreRes.links.filter(l => l.kind === 'REPOSITORY').every(l => l.confidence < 0.90 && l.reasons.includes('FACTORY_SELECTION_CONDITIONAL')));

  // 4. Unconditional single-return factory -> high (>= 0.90)
  const singleFactoryBll = `using Bank.Dal;
namespace Bank.Bll {
  public static class DalFactory {
    public static IAccountDal Create() => new SqlAccountDal();
  }
  public interface IAccountService { AccountEntity GetAccount(int id); bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(DalFactory.Create()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public AccountEntity GetAccount(int id) => _dal.GetById(id);
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`;
  const singleRes = mapCase(v48MultiProjectFixture({ dalCode: dalWithOracleAndSql, bllCode: singleFactoryBll }));
  assert.ok(singleRes.chainConfidence >= 0.90, `Expected >= 0.90 for unconditional single-return factory, got ${singleRes.chainConfidence}`);
});

test('HIGH-01 & HIGH-02: browser builtins with used return values (if(alert), ternary alert, && / ||, confirm/prompt) never produce high confidence or dead-code confirmed rings', () => {
  const cases = [
    ['#btn-dead-if', 'if(alert)', `if (alert('Are you sure?')) { $.post('/Account/Reset', { id: 5 }); }`, true],
    ['#btn-dead-tern', 'ternary alert', `alert('Are you sure?') ? $.post('/Account/Reset', { id: 5 }) : null;`, true],
    ['#btn-dead-and', 'console.log &&', `console.log('check') && $.post('/Account/Reset', { id: 5 });`, true],
    ['#btn-neg-alert', 'if(!alert)', `if (!alert('Are you sure?')) { $.post('/Account/Reset', { id: 5 }); }`, false],
    ['#btn-or-alert', 'alert ||', `alert('Are you sure?') || $.post('/Account/Reset', { id: 5 });`, false],
    ['#btn-confirm', 'if(confirm)', `if (confirm('Proceed?')) { $.post('/Account/Reset', { id: 5 }); }`, false],
    ['#btn-prompt', 'var x = prompt', `var note = prompt('Reason:'); if (note) { $.post('/Account/Reset', { id: 5, note: note }); }`, false]
  ];
  const sources = v48MultiProjectFixture({
    viewHtml: cases.map(([sel]) => `<button id="${sel.slice(1)}" type="button" data-id="5">Act</button>`).join('\n'),
    scriptCode: cases.map(([sel, , expr]) => `$(document).on('click', '${sel}', function () { ${expr} });`).join('\n')
  });
  const mapper = createConfidenceMapper(sources, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } });
  for (const [selector, label, , isDead] of cases) {
    const res = mapper({ id: label, page: '/Account/Index', selector, interaction: 'click' });
    assert.ok(res.chainConfidence < 0.90, `Expected < 0.90 for ${label}, got ${res.chainConfidence}`);
    for (const ringKind of ['ACTION', 'ENDPOINT', 'WEB_ACTION', 'SERVICE', 'REPOSITORY', 'TABLE']) {
      assert.equal(res.links.some(l => l.kind === ringKind && l.confidence >= 0.90), false, `Ring ${ringKind} must not be >= 0.90 for ${label}`);
    }
    if (isDead) {
      assert.equal(res.links.some(l => l.kind === 'TABLE' && l.symbol === 'tbl_account'), false, `Dead code ${label} must not emit tbl_account`);
    }
  }
});

test('MED-01..04: nested : this(new A(new B())), static readonly = new X(), Lazy<T>(() => new X()), and two-table ADO.NET transaction', () => {
  // MED-01: nested : this(new AccountService(new SqlAccountDal())) where AccountService has no parameterless ctor
  const med01Sources = v48MultiProjectFixture({
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService(IAccountDal dal) { _dal = dal; }
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`,
    webControllerCode: `using System.Web.Mvc; using Bank.Bll; using Bank.Dal;
namespace Bank.Web.Controllers {
  public class AccountController : Controller {
    private readonly IAccountService _service;
    public AccountController() : this(new AccountService(new SqlAccountDal())) { }
    public AccountController(IAccountService service) { _service = service; }
    public ActionResult Index() => View();
    [HttpPost] public ActionResult Reset(int id) => Json(new { success = _service.ResetBalance(id) });
  }
}`
  });
  const med01Res = mapCase(med01Sources, { id: 'med-01' });
  assert.ok(med01Res.chainConfidence >= 0.90, `MED-01 expected >= 0.90, got ${med01Res.chainConfidence}`);

  // MED-02: private static readonly IAccountDal _dal = new SqlAccountDal();
  const med02Sources = v48MultiProjectFixture({
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private static readonly IAccountDal _dal = new SqlAccountDal();
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`
  });
  const med02Res = mapCase(med02Sources, { id: 'med-02' });
  assert.ok(med02Res.chainConfidence >= 0.90, `MED-02 expected >= 0.90, got ${med02Res.chainConfidence}`);

  // MED-03: Lazy<IAccountDal>(() => new SqlAccountDal())
  const med03Sources = v48MultiProjectFixture({
    bllCode: `using System; using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly Lazy<IAccountDal> _dal = new Lazy<IAccountDal>(() => new SqlAccountDal());
    public bool ResetBalance(int id) => _dal.Value.UpdateBalance(id, 0, "A") > 0;
  }
}`
  });
  const med03Res = mapCase(med03Sources, { id: 'med-03' });
  assert.ok(med03Res.chainConfidence >= 0.90, `MED-03 expected >= 0.90, got ${med03Res.chainConfidence}`);

  // MED-04 positive: transaction writing to two different tables (tbl_accounts UPDATE and tbl_audit_log INSERT)
  const med04Sources = v48MultiProjectFixture({
    dalCode: `using System.Data.SqlClient;
namespace Bank.Dal {
  public interface IAccountDal { int UpdateBalance(int id, decimal amount, string prefix); }
  public class SqlAccountDal : IAccountDal {
    private readonly string _connStr = "Server=.;Database=BankDb;";
    public int UpdateBalance(int id, decimal amount, string prefix) {
      using (var conn = new SqlConnection(_connStr)) {
        conn.Open();
        using (var tx = conn.BeginTransaction()) {
          try {
            using (var cmd = new SqlCommand("UPDATE tbl_accounts SET Balance = @Amount WHERE Id = @Id", conn, tx)) {
              cmd.Parameters.AddWithValue("@Amount", amount);
              cmd.Parameters.AddWithValue("@Id", id);
              cmd.ExecuteNonQuery();
            }
            using (var cmd = new SqlCommand("INSERT INTO tbl_audit_log (AccountId, Prefix) VALUES (@Id, @Prefix)", conn, tx)) {
              cmd.Parameters.AddWithValue("@Id", id);
              cmd.Parameters.AddWithValue("@Prefix", prefix);
              cmd.ExecuteNonQuery();
            }
            tx.Commit();
            return 1;
          } catch {
            tx.Rollback();
            throw;
          }
        }
      }
    }
  }
}`,
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`
  });
  const med04Res = mapCase(med04Sources, { id: 'med-04' });
  assert.ok(med04Res.chainConfidence >= 0.90, `MED-04 expected >= 0.90, got ${med04Res.chainConfidence}`);
  const med04Tables = med04Res.links.filter(l => l.kind === 'TABLE');
  assert.deepEqual(med04Tables.map(t => [t.symbol, t.op, t.confidence]), [
    ['tbl_accounts', 'UPDATE', 0.92],
    ['tbl_audit_log', 'INSERT', 0.92]
  ]);

  // MED-04 negative: one of the two writes in the transaction is ambiguous/dynamic -> low (< 0.90)
  const med04AmbigSources = v48MultiProjectFixture({
    dalCode: `using System.Data.SqlClient;
namespace Bank.Dal {
  public interface IAccountDal { int UpdateBalance(int id, decimal amount, string prefix); }
  public class SqlAccountDal : IAccountDal {
    private readonly string _connStr = "Server=.;Database=BankDb;";
    public int UpdateBalance(int id, decimal amount, string prefix) {
      using (var conn = new SqlConnection(_connStr)) {
        conn.Open();
        using (var tx = conn.BeginTransaction()) {
          using (var cmd1 = new SqlCommand("UPDATE tbl_accounts SET Balance = @Amount WHERE Id = @Id", conn, tx)) {
            cmd1.Parameters.AddWithValue("@Amount", amount);
            cmd1.Parameters.AddWithValue("@Id", id);
            cmd1.ExecuteNonQuery();
          }
          using (var cmd2 = new SqlCommand("INSERT INTO " + prefix + " (AccountId) VALUES (@Id)", conn, tx)) {
            cmd2.Parameters.AddWithValue("@Id", id);
            cmd2.ExecuteNonQuery();
          }
          tx.Commit();
          return 1;
        }
      }
    }
  }
}`,
    bllCode: `using Bank.Dal;
namespace Bank.Bll {
  public interface IAccountService { bool ResetBalance(int id); }
  public class AccountService : IAccountService {
    private readonly IAccountDal _dal;
    public AccountService() : this(new SqlAccountDal()) { }
    public AccountService(IAccountDal dal) { _dal = dal; }
    public bool ResetBalance(int id) => _dal.UpdateBalance(id, 0, "A") > 0;
  }
}`
  });
  const med04AmbigRes = mapCase(med04AmbigSources, { id: 'med-04-ambig' });
  assert.ok(med04AmbigRes.chainConfidence < 0.90, `MED-04 ambiguous write must cap chain < 0.90, got ${med04AmbigRes.chainConfidence}`);
  assert.ok(med04AmbigRes.links.filter(l => l.kind === 'TABLE').every(l => l.confidence < 0.90));
});
