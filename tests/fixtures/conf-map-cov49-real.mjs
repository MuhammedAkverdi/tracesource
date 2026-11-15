// Source reproductions of the three disclosed ext1 cases (no package cache).
export const real4 = () => new Map([
  [
    "Api/AccountsController.cs",
    "using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore;\nnamespace Api;\n[ApiController] public class AccountsController(AccountDb db) : ControllerBase {\n    [HttpPost(\"/api/v2/accounts/close\")] public async Task<IActionResult> CloseV2([FromBody] int id) { db.V2Closures.Add(new V2Closure { Id = id }); await db.SaveChangesAsync(); return Ok(); }\n    [HttpPost(\"/api/legacy/accounts/close\")] public async Task<IActionResult> CloseLegacy([FromBody] int id) { db.LegacyClosures.Add(new LegacyClosure { Id = id }); await db.SaveChangesAsync(); return Ok(); }\n}\npublic class AccountDb(DbContextOptions<AccountDb> options) : DbContext(options) {\n    public DbSet<V2Closure> V2Closures => Set<V2Closure>(); public DbSet<LegacyClosure> LegacyClosures => Set<LegacyClosure>();\n}\npublic class V2Closure { public int Id {get;set;} } public class LegacyClosure { public int Id {get;set;} }\n"
  ],
  [
    "Api/Api.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"8.0.0\" />\n\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Api/Program.cs",
    "using Api; using Microsoft.EntityFrameworkCore;\nvar builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers();\nbuilder.Services.AddDbContext<AccountDb>(o => o.UseSqlServer(builder.Configuration.GetConnectionString(\"Bank\")));\nvar app = builder.Build(); app.MapControllers(); app.Run();\n"
  ],
  [
    "Web/Controllers/AccountController.cs",
    "using Microsoft.AspNetCore.Mvc;\nusing Web.Services;\n\nnamespace Web.Controllers;\npublic class AccountController(AccountService service) : Controller {\n    [HttpGet] public IActionResult Index() => View();\n    [HttpPost] public async Task<IActionResult> Close(int id) { await service.CloseAsync(id); return Ok(); }\n}\n"
  ],
  [
    "Web/Data/BankDbContext.cs",
    "using Microsoft.EntityFrameworkCore;\nnamespace Web.Data;\npublic class BankDbContext(DbContextOptions<BankDbContext> options) : DbContext(options) {\n\n}\n"
  ],
  [
    "Web/Program.cs",
    "using Web.Data;\nusing Web.Services;\nusing Microsoft.EntityFrameworkCore;\nusing Refit;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllersWithViews();\nbuilder.Services.AddDbContext<BankDbContext>(options => options.UseSqlServer(builder.Configuration.GetConnectionString(\"Bank\")));\nbuilder.Services.AddTransient<LegacyRouteHandler>();\nbuilder.Services.AddRefitClient<IAccountApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri(\"https://accounts.invalid\")).AddHttpMessageHandler<LegacyRouteHandler>();\nbuilder.Services.AddScoped<AccountService>();\nvar app = builder.Build();\napp.UseStaticFiles();\napp.MapControllerRoute(\"areas\", \"{area:exists}/{controller=Home}/{action=Index}/{id?}\");\napp.MapControllerRoute(\"default\", \"{controller=Home}/{action=Index}/{id?}\");\napp.Run();\n"
  ],
  [
    "Web/Services/AccountApi.cs",
    "using Refit;\nnamespace Web.Services;\npublic interface IAccountApi { [Post(\"/api/v2/accounts/close\")] Task CloseAsync([Body] int id); }\npublic class AccountService(IAccountApi api) { public Task CloseAsync(int id) => api.CloseAsync(id); }\npublic class LegacyRouteHandler : DelegatingHandler {\n    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct) {\n        req.RequestUri = new Uri(req.RequestUri!, \"/api/legacy/accounts/close\");\n        return base.SendAsync(req, ct);\n    }\n}\n"
  ],
  [
    "Web/Services/ServiceAssembly.cs",
    "namespace Web.Services; public static class ServiceAssembly { }\n"
  ],
  [
    "Web/Views/Account/Index.cshtml",
    "<h1>Account operations</h1>\n<button type=\"button\" id=\"submitRequest\">Confirm request</button>\n@section Scripts { <script src=\"/js/account.js\"></script> }\n"
  ],
  [
    "Web/Views/Shared/_Layout.cshtml",
    "<!DOCTYPE html><html><head><title>Corporate banking operations</title></head>\n<body><main>@RenderBody()</main><script src=\"/lib/jquery/jquery.min.js\"></script>\n@await RenderSectionAsync(\"Scripts\", required: false)</body></html>\n"
  ],
  [
    "Web/Views/_ViewImports.cshtml",
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web\n"
  ],
  [
    "Web/Views/_ViewStart.cshtml",
    "@{ Layout = \"_Layout\"; }\n"
  ],
  [
    "Web/Web.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"8.0.0\" />\n    <PackageReference Include=\"Refit.HttpClientFactory\" Version=\"7.0.0\" />\n\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Web/wwwroot/js/account.js",
    "$(document).on('click', '#submitRequest', function () {\n    $.post('/Account/Close', { id: 41 });\n});\n"
  ]
]);
export const input4 = {"id":"ext_04","page":"/Account/Index","selector":"#submitRequest","interaction":"click"};
export const real2 = () => new Map([
  [
    "Web/Controllers/CreditController.cs",
    "using Microsoft.AspNetCore.Mvc;\nusing Web.Services;\n\nnamespace Web.Controllers;\npublic class CreditController(CreditService service) : Controller {\n    [HttpGet] public IActionResult Index() => View();\n    [HttpPost] public async Task<IActionResult> Approve(int id) { await service.ApproveAsync(id); return Ok(); }\n}\n"
  ],
  [
    "Web/Data/BankDbContext.cs",
    "using Microsoft.EntityFrameworkCore;\nnamespace Web.Data;\npublic class BankDbContext(DbContextOptions<BankDbContext> options) : DbContext(options) {\n    public DbSet<CreditLimit> CreditLimits => Set<CreditLimit>();\n    public DbSet<PendingApproval> PendingApprovals => Set<PendingApproval>();\n}\n[System.ComponentModel.DataAnnotations.Schema.Table(\"CreditLimits\")]\npublic class CreditLimit { public int Id { get; set; }  }\n[System.ComponentModel.DataAnnotations.Schema.Table(\"PendingApprovals\")]\npublic class PendingApproval { public int Id { get; set; }  }\n"
  ],
  [
    "Web/Data/MakerCheckerInterceptor.cs",
    "using Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Diagnostics;\nnamespace Web.Data;\npublic class MakerCheckerInterceptor : SaveChangesInterceptor {\n    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default) {\n        var db = eventData.Context!;\n        foreach (var entry in db.ChangeTracker.Entries<CreditLimit>().Where(e => e.State == EntityState.Added).ToList()) {\n            entry.State = EntityState.Unchanged;\n            db.Set<PendingApproval>().Add(new PendingApproval { Id = entry.Entity.Id });\n        }\n        return ValueTask.FromResult(result);\n    }\n}\n"
  ],
  [
    "Web/Program.cs",
    "using Web.Data;\nusing Web.Services;\nusing Microsoft.EntityFrameworkCore;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllersWithViews();\nbuilder.Services.AddDbContext<BankDbContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString(\"Bank\")).AddInterceptors(new MakerCheckerInterceptor()));\nbuilder.Services.AddScoped<CreditService>();\nbuilder.Services.AddScoped<CreditRepository>();\nvar app = builder.Build(); app.UseStaticFiles();\napp.MapControllerRoute(\"default\", \"{controller=Credit}/{action=Index}/{id?}\"); app.Run();\n"
  ],
  [
    "Web/Services/CreditService.cs",
    "using Web.Data;\nnamespace Web.Services;\npublic class CreditService(CreditRepository repository) { public Task ApproveAsync(int id) => repository.SaveAsync(id); }\npublic class CreditRepository(BankDbContext db) {\n    public async Task SaveAsync(int id) { db.CreditLimits.Add(new CreditLimit { Id = id }); await db.SaveChangesAsync(); }\n}\n"
  ],
  [
    "Web/Services/ServiceAssembly.cs",
    "namespace Web.Services; public static class ServiceAssembly { }\n"
  ],
  [
    "Web/Views/Credit/Index.cshtml",
    "<h1>Credit operations</h1>\n<button type=\"button\" id=\"submitRequest\">Confirm request</button>\n@section Scripts { <script src=\"/js/credit.js\"></script> }\n"
  ],
  [
    "Web/Views/Shared/_Layout.cshtml",
    "<!DOCTYPE html><html><head><title>Corporate banking operations</title></head>\n<body><main>@RenderBody()</main><script src=\"/lib/jquery/jquery.min.js\"></script>\n@await RenderSectionAsync(\"Scripts\", required: false)</body></html>\n"
  ],
  [
    "Web/Views/_ViewImports.cshtml",
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web\n"
  ],
  [
    "Web/Views/_ViewStart.cshtml",
    "@{ Layout = \"_Layout\"; }\n"
  ],
  [
    "Web/Web.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"8.0.0\" />\n\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Web/wwwroot/js/credit.js",
    "$(document).on('click', '#submitRequest', function () {\n    $.post('/Credit/Approve', { id: 41 });\n});\n"
  ]
]);
export const input2 = {"id":"ext_02","page":"/Credit/Index","selector":"#submitRequest","interaction":"click"};
export const real6 = () => new Map([
  [
    "Web/Areas/Corporate/Controllers/TransferController.cs",
    "using Microsoft.AspNetCore.Mvc; using Web.Services;\nnamespace Web.Areas.Corporate.Controllers;\n[Area(\"Corporate\")]\npublic class TransferController(TransferRepository repository) : Controller {\n    [HttpPost] [ServiceFilter(typeof(FreezeWindowFilter))] public async Task<IActionResult> Approve(int id) { await repository.CorporateAsync(id); return Ok(); }\n}\n"
  ],
  [
    "Web/Areas/Retail/Controllers/TransferController.cs",
    "using Microsoft.AspNetCore.Mvc; using Web.Services;\nnamespace Web.Areas.Retail.Controllers;\n[Area(\"Retail\")]\npublic class TransferController(TransferRepository repository) : Controller {\n    [HttpGet(\"/Retail/Transfer/Index\")] public IActionResult Index() => View();\n    [HttpPost(\"/Transfer/Approve\")] [ServiceFilter(typeof(FreezeWindowFilter))] public async Task<IActionResult> Approve(int id) { await repository.RetailAsync(id); return Ok(); }\n}\n"
  ],
  [
    "Web/Areas/Retail/Views/Transfer/Index.cshtml",
    "<h1>Retail transfer approval</h1><button id=\"submitRequest\" type=\"button\">Approve</button>\n@section Scripts { <script src=\"/js/transfer.js\"></script> }\n"
  ],
  [
    "Web/Areas/_ViewImports.cshtml",
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n"
  ],
  [
    "Web/Areas/_ViewStart.cshtml",
    "@{ Layout = \"/Views/Shared/_Layout.cshtml\"; }\n"
  ],
  [
    "Web/Data/BankDbContext.cs",
    "using Microsoft.EntityFrameworkCore;\nnamespace Web.Data;\npublic class BankDbContext(DbContextOptions<BankDbContext> options) : DbContext(options) {\n    public DbSet<CorporateTransfer> CorporateTransfers => Set<CorporateTransfer>();\n    public DbSet<RetailTransfer> RetailTransfers => Set<RetailTransfer>();\n}\n[System.ComponentModel.DataAnnotations.Schema.Table(\"CorporateTransfers\")]\npublic class CorporateTransfer { public int Id { get; set; }  }\n[System.ComponentModel.DataAnnotations.Schema.Table(\"RetailTransfers\")]\npublic class RetailTransfer { public int Id { get; set; }  }\n"
  ],
  [
    "Web/Program.cs",
    "using Web.Data;\nusing Web.Services;\nusing Microsoft.EntityFrameworkCore;\n\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllersWithViews();\nbuilder.Services.AddDbContext<BankDbContext>(options => options.UseSqlServer(builder.Configuration.GetConnectionString(\"Bank\")));\nbuilder.Services.AddScoped<FreezeWindowFilter>();\nbuilder.Services.AddScoped<TransferRepository>();\nvar app = builder.Build();\napp.UseStaticFiles();\napp.MapControllerRoute(\"areas\", \"{area:exists}/{controller=Home}/{action=Index}/{id?}\");\napp.MapControllerRoute(\"default\", \"{controller=Home}/{action=Index}/{id?}\");\napp.Run();\n"
  ],
  [
    "Web/Services/FreezeWindowFilter.cs",
    "using Microsoft.AspNetCore.Mvc; using Microsoft.AspNetCore.Mvc.Filters;\nnamespace Web.Services;\npublic class FreezeWindowFilter : IAsyncActionFilter {\n    public Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next) {\n        context.Result = new StatusCodeResult(423);\n        return Task.CompletedTask;\n    }\n}\n"
  ],
  [
    "Web/Services/ServiceAssembly.cs",
    "namespace Web.Services; public static class ServiceAssembly { }\n"
  ],
  [
    "Web/Services/TransferRepository.cs",
    "using Web.Data;\nnamespace Web.Services;\npublic class TransferRepository(BankDbContext db) {\n    public async Task RetailAsync(int id) { db.RetailTransfers.Add(new RetailTransfer {Id=id}); await db.SaveChangesAsync(); }\n    public async Task CorporateAsync(int id) { db.CorporateTransfers.Add(new CorporateTransfer {Id=id}); await db.SaveChangesAsync(); }\n}\n"
  ],
  [
    "Web/Views/Shared/_Layout.cshtml",
    "<!DOCTYPE html><html><head><title>Corporate banking operations</title></head>\n<body><main>@RenderBody()</main><script src=\"/lib/jquery/jquery.min.js\"></script>\n@await RenderSectionAsync(\"Scripts\", required: false)</body></html>\n"
  ],
  [
    "Web/Views/Transfer/Index.cshtml",
    "@* The Retail area owns this screen. *@\n"
  ],
  [
    "Web/Views/_ViewImports.cshtml",
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web\n"
  ],
  [
    "Web/Views/_ViewStart.cshtml",
    "@{ Layout = \"_Layout\"; }\n"
  ],
  [
    "Web/Web.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"8.0.0\" />\n\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Web/wwwroot/js/transfer.js",
    "$(document).on('click', '#submitRequest', function () {\n    $.post('/Transfer/Approve', { id: 41 });\n});\n"
  ]
]);
export const input6 = {"id":"ext_06","page":"/Retail/Transfer/Index","selector":"#submitRequest","interaction":"click"};
