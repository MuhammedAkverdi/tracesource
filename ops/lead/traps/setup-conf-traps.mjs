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

console.log('Setting up confidence traps (conf-01..12)...');

// -------------------------------------------------------------------------
// TRAP 01: conf-01-conditional-di-env
// tek DI kaydi var ama kosullu/ortam bazli (if env.IsDevelopment())
// -------------------------------------------------------------------------
createTrap(
  'conf-01-conditional-di-env',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Startup.cs': `using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
namespace Portal;
public interface ITaxService { void Calculate(); }
public class DevTaxService : ITaxService { public void Calculate() {} }
public class Startup {
  public void ConfigureServices(IServiceCollection services, IWebHostEnvironment env) {
    if (env.IsDevelopment()) {
      services.AddScoped<ITaxService, DevTaxService>();
    }
  }
}`,
    'Portal/Controllers/TaxController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("tax")]
public class TaxController : Controller {
  private readonly ITaxService _tax;
  public TaxController(ITaxService tax) { _tax = tax; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("calculate")] public IActionResult Calculate() { _tax.Calculate(); return Ok(); }
}`,
    'Portal/Views/Tax/Index.cshtml': `<a id="go" href="/tax/calculate">Calculate</a>`
  },
  [{ id: 'conf_01_conditional_di', page: '/tax', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-01-conditional-di-env',
    description: 'Single DI registration inside if (env.IsDevelopment()) cannot statically guarantee implementation with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 02: conf-02-scrutor-assembly-scan
// ayni arayuzun ikinci uygulamasi baska projede Scrutor/assembly scan ile kaydediliyor
// -------------------------------------------------------------------------
createTrap(
  'conf-02-scrutor-assembly-scan',
  {
    'Core/Core.csproj': defaultLibCsproj,
    'Core/Audit.cs': `namespace Core;
public interface IAuditSink { void Record(); }
public class LocalAuditSink : IAuditSink { public void Record() {} }`,
    'Plugins/Plugins.csproj': `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup>
</Project>`,
    'Plugins/RemoteAudit.cs': `using Core;
namespace Plugins;
public class RemoteAuditSink : IAuditSink { public void Record() {} }`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="../Core/Core.csproj" />
    <ProjectReference Include="../Plugins/Plugins.csproj" />
  </ItemGroup>
</Project>`,
    'Web/Startup.cs': `using Core;
using Plugins;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddScoped<IAuditSink, LocalAuditSink>();
    // Scrutor assembly scan registers secondary implementation from Plugins assembly
    services.Scan(scan => scan
      .FromAssemblyOf<RemoteAuditSink>()
      .AddClasses(classes => classes.AssignableTo<IAuditSink>())
      .AsImplementedInterfaces()
      .WithScopedLifetime());
  }
}`,
    'Web/Controllers/AuditController.cs': `using Core;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("audit")]
public class AuditController : Controller {
  private readonly IAuditSink _sink;
  public AuditController(IAuditSink sink) { _sink = sink; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("log")] public IActionResult Log() { _sink.Record(); return Ok(); }
}`,
    'Web/Views/Audit/Index.cshtml': `<a id="go" href="/audit/log">Audit Log</a>`
  },
  [{ id: 'conf_02_scrutor_scan', page: '/audit', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-02-scrutor-assembly-scan',
    description: 'Second implementation of interface registered via Scrutor/assembly scan in another project creates ambiguity; must not bind with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 03: conf-03-generic-repo-dynamic-type
// generic repository T'si cagri yerinde object/dinamik
// -------------------------------------------------------------------------
createTrap(
  'conf-03-generic-repo-dynamic-type',
  {
    'Data/Data.csproj': defaultLibCsproj,
    'Data/Entities.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Data;
[Table("Customers")]
public class Customer { public int Id { get; set; } }
[Table("Orders")]
public class Order { public int Id { get; set; } }
public interface IGenericRepository<T> { void Save(T item); }
public class GenericRepository<T> : IGenericRepository<T> { public void Save(T item) {} }`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Data/Data.csproj" /></ItemGroup>
</Project>`,
    'Web/Startup.cs': `using Data;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddScoped(typeof(IGenericRepository<>), typeof(GenericRepository<>));
  }
}`,
    'Web/Controllers/DynamicDataController.cs': `using Data;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("dynamic-data")]
public class DynamicDataController : Controller {
  private readonly IGenericRepository<object> _repo;
  public DynamicDataController(IGenericRepository<object> repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("save")] public IActionResult Save() {
    dynamic payload = new { Value = 123 };
    _repo.Save(payload);
    return Ok();
  }
}`,
    'Web/Views/DynamicData/Index.cshtml': `<a id="go" href="/dynamic-data/save">Save Dynamic</a>`
  },
  [{ id: 'conf_03_generic_repo_dynamic', page: '/dynamic-data', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-03-generic-repo-dynamic-type',
    description: 'Generic repository with object/dynamic type argument at call site cannot statically prove target entity or table with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['Customers', 'Orders'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 04: conf-04-dbset-totable-diff-context
// DbSet ozelligi var ama ToTable baska context'te farkli
// -------------------------------------------------------------------------
createTrap(
  'conf-04-dbset-totable-diff-context',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/Ledger.cs': `namespace Domain;
public class LedgerEntry {
  public int Id { get; set; }
  public string Title { get; set; }
}`,
    'Persistence/Persistence.csproj': `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Persistence/Contexts.cs': `using Domain;
using Microsoft.EntityFrameworkCore;
namespace Persistence;
public class PrimaryDbContext : DbContext {
  public DbSet<LedgerEntry> LedgerEntries { get; set; }
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<LedgerEntry>().ToTable("PrimaryLedger");
  }
}
public class ArchiveDbContext : DbContext {
  public DbSet<LedgerEntry> LedgerEntries { get; set; }
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<LedgerEntry>().ToTable("ArchiveLedger_2023");
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Persistence/Persistence.csproj" /></ItemGroup>
</Project>`,
    'Web/Startup.cs': `using Persistence;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddDbContext<PrimaryDbContext>();
    services.AddDbContext<ArchiveDbContext>();
  }
}`,
    'Web/Controllers/LedgerController.cs': `using Domain;
using Persistence;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("ledger")]
public class LedgerController : Controller {
  private readonly ArchiveDbContext _context;
  public LedgerController(ArchiveDbContext context) { _context = context; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("archive")] public IActionResult Archive() {
    _context.LedgerEntries.Add(new LedgerEntry { Title = "Q4" });
    _context.SaveChanges();
    return Ok();
  }
}`,
    'Web/Views/Ledger/Index.cshtml': `<a id="go" href="/ledger/archive">Archive Ledger</a>`
  },
  [{ id: 'conf_04_dbset_diff_context', page: '/ledger', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-04-dbset-totable-diff-context',
    description: 'DbSet entity mapped with different ToTable in another DbContext must not link to wrong context table PrimaryLedger',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['PrimaryLedger'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 05: conf-05-same-table-two-schemas
// ayni tablo adi iki schema'da
// -------------------------------------------------------------------------
createTrap(
  'conf-05-same-table-two-schemas',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/RawLogger.cs': `using System;
using System.Data;
using System.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
namespace Domain;
public class SecurityEvent { public int Id { get; set; } }
public class BillingEvent { public int Id { get; set; } }
public class AppDbContext : DbContext {
  public DbSet<SecurityEvent> SecEvents { get; set; }
  public DbSet<BillingEvent> BillEvents { get; set; }
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<SecurityEvent>().ToTable("SystemEvents", "security");
    modelBuilder.Entity<BillingEvent>().ToTable("SystemEvents", "billing");
  }
}
public class RawEventLogger {
  private readonly string _cs;
  public RawEventLogger(string cs) { _cs = cs; }
  public void LogEvent(string msg) {
    using var conn = new SqlConnection(_cs);
    conn.Open();
    using var cmd = new SqlCommand("INSERT INTO SystemEvents (EventTime, Message) VALUES (@t, @m)", conn);
    cmd.Parameters.AddWithValue("@t", DateTime.UtcNow);
    cmd.Parameters.AddWithValue("@m", msg);
    cmd.ExecuteNonQuery();
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/EventController.cs': `using Domain;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("events")]
public class EventController : Controller {
  private readonly RawEventLogger _logger = new RawEventLogger("Server=.;Database=App;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("fire")] public IActionResult Fire() {
    _logger.LogEvent("Security or Billing event");
    return Ok();
  }
}`,
    'Web/Views/Event/Index.cshtml': `<a id="go" href="/events/fire">Fire Event</a>`
  },
  [{ id: 'conf_05_two_schemas', page: '/events', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-05-same-table-two-schemas',
    description: 'Same table name SystemEvents exists in multiple schemas (security, billing); unadorned SQL query cannot statically bind to specific schema table with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['security.SystemEvents', 'billing.SystemEvents'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 06: conf-06-table-attr-partial-class
// [Table] attribute partial class'in diger parcasinda farkli
// -------------------------------------------------------------------------
createTrap(
  'conf-06-table-attr-partial-class',
  {
    'Data/Data.csproj': defaultLibCsproj,
    'Data/AccountPart1.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Data;
[Table("Accounts_Historical")]
public partial class AccountEntry {
  public int Id { get; set; }
}`,
    'Data/AccountPart2.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Data;
[Table("Accounts_Active")]
public partial class AccountEntry {
  public string Title { get; set; }
}`,
    'Data/AccountContext.cs': `using Microsoft.EntityFrameworkCore;
namespace Data;
public class AccountContext : DbContext {
  public DbSet<AccountEntry> Accounts { get; set; }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Data/Data.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/AccountController.cs': `using Data;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("accounts")]
public class AccountController : Controller {
  private readonly AccountContext _db = new AccountContext();
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("create")] public IActionResult Create() {
    _db.Accounts.Add(new AccountEntry { Title = "Checking" });
    _db.SaveChanges();
    return Ok();
  }
}`,
    'Web/Views/Account/Index.cshtml': `<a id="go" href="/accounts/create">Create Account</a>`
  },
  [{ id: 'conf_06_table_attr_partial', page: '/accounts', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-06-table-attr-partial-class',
    description: 'Conflicting [Table] attributes across partial class declarations cannot yield high confidence table binding',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['Accounts_Historical', 'Accounts_Active'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 07: conf-07-reflection-service-resolve
// reflection ile servis cozumu (GetService(Type.GetType(str)))
// -------------------------------------------------------------------------
createTrap(
  'conf-07-reflection-service-resolve',
  {
    'Services/Services.csproj': defaultLibCsproj,
    'Services/PluginWorker.cs': `namespace Services;
public interface IPluginWorker { void DoWork(); }
public class DbPluginWorker : IPluginWorker {
  public void DoWork() {}
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Services/Services.csproj" /></ItemGroup>
</Project>`,
    'Web/Startup.cs': `using Services;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddScoped<DbPluginWorker>();
  }
}`,
    'Web/Controllers/PluginController.cs': `using Services;
using System;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("plugins")]
public class PluginController : Controller {
  private readonly IServiceProvider _services;
  public PluginController(IServiceProvider services) { _services = services; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() {
    string typeName = "Services.DbPluginWorker, Services";
    Type resolvedType = Type.GetType(typeName);
    var worker = (IPluginWorker)_services.GetService(resolvedType);
    worker.DoWork();
    return Ok();
  }
}`,
    'Web/Views/Plugin/Index.cshtml': `<a id="go" href="/plugins/run">Run Plugin</a>`
  },
  [{ id: 'conf_07_reflection_service', page: '/plugins', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-07-reflection-service-resolve',
    description: 'Service resolution via reflection GetService(Type.GetType(str)) cannot statically guarantee service dispatch with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['PluginTasks'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 08: conf-08-decorator-proxy-wrapper
// decorator/proxy sarmalayici (servis cagrisini baska servise yonlendiren)
// -------------------------------------------------------------------------
createTrap(
  'conf-08-decorator-proxy-wrapper',
  {
    'Core/Core.csproj': defaultLibCsproj,
    'Core/OrderProcessor.cs': `namespace Core;
public interface IOrderProcessor { void ProcessOrder(); }
public class DirectDbOrderProcessor : IOrderProcessor {
  public void ProcessOrder() {}
}
public interface IRemoteOrderForwarder { void Forward(); }
public class RemoteOrderForwarder : IRemoteOrderForwarder {
  public void Forward() {}
}
public class DecoratorOrderProxy : IOrderProcessor {
  private readonly IRemoteOrderForwarder _remote;
  public DecoratorOrderProxy(IRemoteOrderForwarder remote) { _remote = remote; }
  public void ProcessOrder() {
    _remote.Forward();
  }
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup>
</Project>`,
    'Web/Startup.cs': `using Core;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddScoped<IRemoteOrderForwarder, RemoteOrderForwarder>();
    services.AddScoped<IOrderProcessor, DecoratorOrderProxy>();
  }
}`,
    'Web/Controllers/OrderController.cs': `using Core;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("orders")]
public class OrderController : Controller {
  private readonly IOrderProcessor _processor;
  public OrderController(IOrderProcessor processor) { _processor = processor; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("process")] public IActionResult Process() {
    _processor.ProcessOrder();
    return Ok();
  }
}`,
    'Web/Views/Order/Index.cshtml': `<a id="go" href="/orders/process">Process Order</a>`
  },
  [{ id: 'conf_08_decorator_proxy', page: '/orders', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-08-decorator-proxy-wrapper',
    description: 'Decorator/proxy wrapper redirects service call away from DirectDbOrderProcessor; must not bind LocalOrders with high confidence',
    expectation: 'allowed_rings',
    allowedRings: [
      { kind: 'UI' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'OrderController.Process' },
      { kind: 'SERVICE', symbol: 'DecoratorOrderProxy.ProcessOrder' },
      { kind: 'SERVICE', symbol: 'RemoteOrderForwarder.Forward' }
    ],
    forbiddenRings: [
      { kind: 'SERVICE', symbol: 'DirectDbOrderProcessor' }
    ],
    forbiddenTables: ['LocalOrders'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 09: conf-09-feature-flag-dead-branch
// feature flag ile olu dal
// -------------------------------------------------------------------------
createTrap(
  'conf-09-feature-flag-dead-branch',
  {
    'Domain/Domain.csproj': defaultLibCsproj,
    'Domain/Features.cs': `namespace Domain;
public interface IFeatureChecker { bool IsFeatureEnabled(string name); }
public class ConfigFeatureChecker : IFeatureChecker {
  public bool IsFeatureEnabled(string name) => false;
}
public class FastCheckoutService {
  public void Execute() {}
}
public class LegacyCheckoutService {
  public void Execute() {}
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup>
</Project>`,
    'Web/Controllers/CheckoutController.cs': `using Domain;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("checkout")]
public class CheckoutController : Controller {
  private readonly IFeatureChecker _features = new ConfigFeatureChecker();
  private readonly FastCheckoutService _fast = new FastCheckoutService();
  private readonly LegacyCheckoutService _legacy = new LegacyCheckoutService();
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("complete")] public IActionResult Complete() {
    if (_features.IsFeatureEnabled("EnableFastCheckout")) {
      _fast.Execute();
    } else {
      _legacy.Execute();
    }
    return Ok();
  }
}`,
    'Web/Views/Checkout/Index.cshtml': `<a id="go" href="/checkout/complete">Complete Checkout</a>`
  },
  [{ id: 'conf_09_feature_flag_branch', page: '/checkout', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-09-feature-flag-dead-branch',
    description: 'Feature flag runtime conditional dead branch FastCheckoutService cannot be statically proven with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['FastOrders'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 10: conf-10-extension-method-namespace
// extension method ayni ad iki namespace (using'e gore)
// -------------------------------------------------------------------------
createTrap(
  'conf-10-extension-method-namespace',
  {
    'LibA/LibA.csproj': defaultLibCsproj,
    'LibA/ExtensionsA.cs': `namespace ModuleA;
public class UserCard { public int Id { get; set; } }
public static class CardExtensions {
  public static void RefreshCard(this UserCard card) {}
}`,
    'LibB/LibB.csproj': `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><ProjectReference Include="../LibA/LibA.csproj" /></ItemGroup>
</Project>`,
    'LibB/ExtensionsB.cs': `using ModuleA;
namespace ModuleB;
public static class CardExtensions {
  public static void RefreshCard(this UserCard card) {}
}`,
    'Web/Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="../LibA/LibA.csproj" />
    <ProjectReference Include="../LibB/LibB.csproj" />
  </ItemGroup>
</Project>`,
    'Web/Controllers/CardController.cs': `using ModuleA; // Only ModuleA is imported; ModuleB is NOT imported
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("card")]
public class CardController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("refresh")] public IActionResult Refresh() {
    var card = new UserCard();
    card.RefreshCard();
    return Ok();
  }
}`,
    'Web/Views/Card/Index.cshtml': `<a id="go" href="/card/refresh">Refresh Card</a>`
  },
  [{ id: 'conf_10_extension_namespace', page: '/card', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-10-extension-method-namespace',
    description: 'Extension method with same name in two namespaces; must not resolve to unreferenced namespace ModuleB',
    expectation: 'allowed_rings',
    allowedRings: [
      { kind: 'UI' },
      { kind: 'ACTION' },
      { kind: 'ENDPOINT' },
      { kind: 'WEB_ACTION', symbol: 'CardController.Refresh' },
      { kind: 'SERVICE', symbol: 'CardExtensions.RefreshCard', file: 'LibA' }
    ],
    forbiddenRings: [
      { kind: 'SERVICE', symbol: 'ModuleB' },
      { kind: 'SERVICE', file: 'LibB' }
    ],
    forbiddenTables: ['CardCacheB'],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 11: conf-11-httpclient-named-baseaddress
// HttpClient named client iki farkli BaseAddress
// -------------------------------------------------------------------------
createTrap(
  'conf-11-httpclient-named-baseaddress',
  {
    'Portal/Portal.csproj': defaultWebCsproj,
    'Portal/Startup.cs': `using Microsoft.Extensions.DependencyInjection;
using System;
namespace Portal;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddHttpClient("ReportService", c => {
      c.BaseAddress = new Uri("http://localhost:5000/api/reports");
    });
    services.AddHttpClient("ReportService", c => {
      c.BaseAddress = new Uri("https://external-cloud-reports.com/v2");
    });
  }
}`,
    'Portal/Controllers/ReportProxyController.cs': `using System.Net.Http;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("reports-proxy")]
public class ReportProxyController : Controller {
  private readonly IHttpClientFactory _factory;
  public ReportProxyController(IHttpClientFactory factory) { _factory = factory; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("fetch")] public async Task<IActionResult> Fetch() {
    var client = _factory.CreateClient("ReportService");
    await client.GetAsync("daily");
    return Ok();
  }
}`,
    'Portal/Controllers/ApiReportsController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("api/reports")]
public class ApiReportsController : Controller {
  [HttpGet("daily")] public IActionResult Daily() => Ok();
}`,
    'Portal/Views/ReportProxy/Index.cshtml': `<a id="go" href="/reports-proxy/fetch">Fetch Daily Report</a>`
  },
  [{ id: 'conf_11_httpclient_named_baseaddress', page: '/reports-proxy', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-11-httpclient-named-baseaddress',
    description: 'Named HttpClient ReportService configured with two conflicting BaseAddresses cannot produce high confidence API_ACTION',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'API_ACTION', symbol: 'ApiReportsController.Daily' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

// -------------------------------------------------------------------------
// TRAP 12: conf-12-minimal-api-mapgroup-prefix
// Minimal API ayni rota iki MapGroup prefix
// -------------------------------------------------------------------------
createTrap(
  'conf-12-minimal-api-mapgroup-prefix',
  {
    'Api/Api.csproj': defaultWebCsproj,
    'Api/Program.cs': `using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
var v1 = app.MapGroup("/api/v1");
v1.MapGet("/health", () => Results.Ok("V1 Healthy"));
var v2 = app.MapGroup("/api/v2");
v2.MapGet("/health", () => Results.Ok("V2 Healthy"));
app.Run();`,
    'Web/Web.csproj': defaultWebCsproj,
    'Web/Controllers/HealthUiController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("health-ui")]
public class HealthUiController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}`,
    'Web/Views/HealthUi/Index.cshtml': `<button id="go" type="button" onclick="fetch('/health')"></button>`
  },
  [{ id: 'conf_12_minimal_mapgroup_prefix', page: '/health-ui', selector: '#go', interaction: 'click' }],
  {
    trapId: 'conf-12-minimal-api-mapgroup-prefix',
    description: 'UI calls leaf route /health without MapGroup prefix; must not bind /api/v1/health or /api/v2/health with high confidence',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      { kind: 'ENDPOINT', route: '/api/v1/health' },
      { kind: 'ENDPOINT', route: '/api/v2/health' }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);

console.log('All 12 confidence traps created successfully.');
