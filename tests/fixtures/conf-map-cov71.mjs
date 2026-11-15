// Literal r69 reproduction: three complete source applications, no oracle data.
export const sourceEntries = [
  [
    "app1-talep/app1-talep.sln",
    "Microsoft Visual Studio Solution File, Format Version 12.00\n# Visual Studio Version 17\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Talep.Web\", \"Talep.Web\\Talep.Web.csproj\", \"{42104FAF-E52D-537E-A154-DA8A181FFC07}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Talep.Api\", \"Talep.Api\\Talep.Api.csproj\", \"{DC6BA428-FB3F-5C85-97B1-F033346956A8}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Talep.Application\", \"Talep.Application\\Talep.Application.csproj\", \"{36A48D10-A284-52D3-95D5-DFD9612F888E}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Talep.Infrastructure\", \"Talep.Infrastructure\\Talep.Infrastructure.csproj\", \"{74FC25D4-E813-5C34-B0D7-ABDB1681A2F6}\"\nEndProject\nGlobal\n\tGlobalSection(SolutionConfigurationPlatforms) = preSolution\n\t\tDebug|Any CPU = Debug|Any CPU\n\t\tRelease|Any CPU = Release|Any CPU\n\tEndGlobalSection\n\tGlobalSection(ProjectConfigurationPlatforms) = postSolution\n\t\t{42104FAF-E52D-537E-A154-DA8A181FFC07}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{42104FAF-E52D-537E-A154-DA8A181FFC07}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{42104FAF-E52D-537E-A154-DA8A181FFC07}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{42104FAF-E52D-537E-A154-DA8A181FFC07}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{DC6BA428-FB3F-5C85-97B1-F033346956A8}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{DC6BA428-FB3F-5C85-97B1-F033346956A8}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{DC6BA428-FB3F-5C85-97B1-F033346956A8}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{DC6BA428-FB3F-5C85-97B1-F033346956A8}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{36A48D10-A284-52D3-95D5-DFD9612F888E}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{36A48D10-A284-52D3-95D5-DFD9612F888E}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{36A48D10-A284-52D3-95D5-DFD9612F888E}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{36A48D10-A284-52D3-95D5-DFD9612F888E}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{74FC25D4-E813-5C34-B0D7-ABDB1681A2F6}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{74FC25D4-E813-5C34-B0D7-ABDB1681A2F6}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{74FC25D4-E813-5C34-B0D7-ABDB1681A2F6}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{74FC25D4-E813-5C34-B0D7-ABDB1681A2F6}.Release|Any CPU.Build.0 = Release|Any CPU\n\tEndGlobalSection\nEndGlobal\n"
  ],
  [
    "app1-talep/Talep.Api/ClaimsController.cs",
    "using Asp.Versioning;\nusing Talep.Application;\nusing MediatR;\nusing Microsoft.AspNetCore.Mvc;\nnamespace Talep.Api;\n\n[ApiController]\npublic abstract class OperationsApiController : ControllerBase { }\n[ApiVersion(\"1.0\")]\n[Route(\"api/v{version:apiVersion}/Claims\")]\npublic sealed class ClaimsController(ISender sender, IClaimRepository repo) : OperationsApiController\n{\n    [HttpGet(\"{id:int}\")]\n    public Task<IReadOnlyList<ClaimDto>> Detail(int id, CancellationToken ct)\n        => sender.Send(new ReadClaims(id), ct);\n    [HttpGet(\"active\")]\n    public Task<IReadOnlyList<ClaimDto>> Active(CancellationToken ct)\n        => sender.Send(new ReadClaims(null), ct);\n    [HttpGet(\"{id:int}/attachments\")]\n    public Task<IEnumerable<string>> Attachments(int id)\n        => repo.AttachmentsAsync(id);\n    [HttpPost(\"{id:int}/create\")]\n    public Task<int> Create(int id, CancellationToken ct)\n        => sender.Send(new ChangeClaim(id, \"Active\"), ct);\n    [HttpPost(\"{id:int}/approve\")]\n    public Task<int> Approve(int id, CancellationToken ct)\n        => sender.Send(new ChangeClaim(id, \"Approved\"), ct);\n    [HttpPost(\"{id:int}/reject\")]\n    public Task<int> Reject(int id, CancellationToken ct)\n        => sender.Send(new ChangeClaim(id, \"Rejected\"), ct);\n    [HttpPost(\"{id:int}/escalate\")]\n    public Task<int> Escalate(int id, CancellationToken ct)\n        => sender.Send(new EscalateClaim(id), ct);\n}\n"
  ],
  [
    "app1-talep/Talep.Api/Program.cs",
    "using Asp.Versioning;\nusing Talep.Application;\nusing Talep.Infrastructure;\nusing MediatR;\nusing Microsoft.EntityFrameworkCore;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllers();\nbuilder.Services.AddApiVersioning(o => o.ApiVersionReader = new UrlSegmentApiVersionReader()).AddMvc();\nbuilder.Services.AddDbContext<ClaimContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString(\"Fixture\")));\nbuilder.Services.AddScoped<IClaimRepository, ClaimRepository>();\nbuilder.Services.AddMediatR(c => {\n    c.RegisterServicesFromAssemblyContaining<ReadClaims>();\n    c.AddOpenBehavior(typeof(ValidationBehavior<,>));\n});\n// Deliberately retain both registrations: the blind case must not choose a handler by name.\nbuilder.Services.AddTransient<IRequestHandler<EscalateClaim, int>, FirstEscalationHandler>();\nbuilder.Services.AddTransient<IRequestHandler<EscalateClaim, int>, SecondEscalationHandler>();\nvar app = builder.Build();\napp.MapControllers();\napp.Run();\n"
  ],
  [
    "app1-talep/Talep.Api/Talep.Api.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Talep.Application/Talep.Application.csproj\" />\n    <ProjectReference Include=\"../Talep.Infrastructure/Talep.Infrastructure.csproj\" />\n    <PackageReference Include=\"Asp.Versioning.Mvc\" Version=\"7.1.0\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app1-talep/Talep.Application/Claims.cs",
    "namespace Talep.Application;\n\npublic sealed class Claim\n{\n    public int Id { get; set; }\n    public required string Reference { get; set; }\n    public string Status { get; set; } = \"Active\";\n}\npublic readonly record struct ClaimId(int Value);\npublic sealed record ClaimDto(int Id, string Reference, string Status);\npublic sealed record ActiveClaimsSpec(int? Id);\npublic interface IClaimRepository\n{\n    Task<IReadOnlyList<ClaimDto>> ListAsync(ActiveClaimsSpec spec, CancellationToken ct);\n    Task<int> SaveAsync(int id, string state, CancellationToken ct);\n    Task<IEnumerable<string>> AttachmentsAsync(int id);\n}\npublic sealed record ReadClaims(int? Id) : IRequest<IReadOnlyList<ClaimDto>>;\npublic sealed record ChangeClaim(int Id, string State) : IRequest<int>;\npublic sealed record EscalateClaim(int Id) : IRequest<int>;\npublic sealed class ReadClaimsHandler(IClaimRepository repo) : IRequestHandler<ReadClaims, IReadOnlyList<ClaimDto>>\n{\n    public Task<IReadOnlyList<ClaimDto>> Handle(ReadClaims request, CancellationToken ct)\n        => repo.ListAsync(new ActiveClaimsSpec(request.Id), ct);\n}\npublic sealed class ChangeClaimHandler(IClaimRepository repo) : IRequestHandler<ChangeClaim, int>\n{\n    public Task<int> Handle(ChangeClaim request, CancellationToken ct)\n        => repo.SaveAsync(request.Id, request.State, ct);\n}\npublic sealed class FirstEscalationHandler(IClaimRepository repo) : IRequestHandler<EscalateClaim, int>\n{\n    public Task<int> Handle(EscalateClaim request, CancellationToken ct)\n        => repo.SaveAsync(request.Id, \"FirstReview\", ct);\n}\npublic sealed class SecondEscalationHandler(IClaimRepository repo) : IRequestHandler<EscalateClaim, int>\n{\n    public Task<int> Handle(EscalateClaim request, CancellationToken ct)\n        => repo.SaveAsync(request.Id, \"SecondReview\", ct);\n}\npublic sealed class ValidationBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> where TRequest : notnull\n{\n    public Task<TResponse> Handle(TRequest request, RequestHandlerDelegate<TResponse> next, CancellationToken ct)\n    {\n        ArgumentNullException.ThrowIfNull(request);\n        return next();\n    }\n}\n"
  ],
  [
    "app1-talep/Talep.Application/GlobalUsings.cs",
    "global using MediatR;\nglobal using System.Collections.Generic;\nglobal using System.Threading;\nglobal using System.Threading.Tasks;\n"
  ],
  [
    "app1-talep/Talep.Application/Talep.Application.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n  <ItemGroup>\n\n    <PackageReference Include=\"MediatR\" Version=\"12.2.0\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app1-talep/Talep.Infrastructure/ClaimStore.cs",
    "using Dapper;\nusing Talep.Application;\nusing Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Metadata.Builders;\nnamespace Talep.Infrastructure;\n\npublic abstract class OperationsContext(DbContextOptions options) : DbContext(options)\n{\n    protected override void OnModelCreating(ModelBuilder modelBuilder)\n        => modelBuilder.ApplyConfigurationsFromAssembly(typeof(ClaimContext).Assembly);\n}\npublic sealed class ClaimContext(DbContextOptions<ClaimContext> options) : OperationsContext(options)\n{\n    public DbSet<Claim> Claims => Set<Claim>();\n}\npublic sealed class ClaimConfiguration : IEntityTypeConfiguration<Claim>\n{\n    public void Configure(EntityTypeBuilder<Claim> builder)\n    {\n        builder.ToTable(\"card_Claim_register\");\n        builder.HasKey(x => x.Id);\n        builder.Property(x => x.Reference).HasMaxLength(40);\n    }\n}\npublic sealed class ClaimRepository(ClaimContext db) : IClaimRepository\n{\n    public async Task<IReadOnlyList<ClaimDto>> ListAsync(ActiveClaimsSpec spec, CancellationToken ct)\n        => await db.Claims.Where(x => x.Status == \"Active\" && (spec.Id == null || x.Id == spec.Id))\n            .Select(x => new ClaimDto(x.Id, x.Reference, x.Status)).ToListAsync(ct);\n    public async Task<int> SaveAsync(int id, string state, CancellationToken ct)\n    {\n        var entity = await db.Claims.FindAsync(new object[] { id }, ct);\n        if (entity is null) db.Claims.Add(new Claim { Id = id, Reference = \"SYNTHETIC\", Status = state });\n        else entity.Status = state;\n        return await db.SaveChangesAsync(ct);\n    }\n    public Task<IEnumerable<string>> AttachmentsAsync(int id)\n        => db.Database.GetDbConnection().QueryAsync<string>(\n            \"SELECT object_key FROM card_Claim_documents WHERE Claim_id = @id\", new { id });\n}\n"
  ],
  [
    "app1-talep/Talep.Infrastructure/Talep.Infrastructure.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Talep.Application/Talep.Application.csproj\" />\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"8.0.11\" />\n    <PackageReference Include=\"Dapper\" Version=\"2.1.35\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app1-talep/Talep.Web/Clients.cs",
    "using Refit;\nnamespace Talep.Web;\n\npublic sealed record ClaimView(int Id, string Reference, string Status);\npublic interface IClaimsClient\n{\n    [Get(\"/api/v1/Claims/{id}\")]\n    Task<List<ClaimView>> Detail(int id);\n    [Get(\"/api/v1/Claims/active\")]\n    Task<List<ClaimView>> Active();\n    [Post(\"/api/v1/Claims/{id}/create\")]\n    Task<int> Create(int id);\n    [Post(\"/api/v1/Claims/{id}/approve\")]\n    Task<int> Approve(int id);\n    [Post(\"/api/v1/Claims/{id}/reject\")]\n    Task<int> Reject(int id);\n    [Post(\"/api/v1/Claims/{id}/escalate\")]\n    Task<int> Escalate(int id);\n}\npublic sealed class AttachmentClient(IHttpClientFactory factory)\n{\n    public Task<string> Read(int id)\n        => factory.CreateClient(\"talep\").GetStringAsync($\"/api/v1/Claims/{id}/attachments\");\n}\npublic interface IRegistrationClient { Task<int> Register(int id); }\npublic sealed class StandardRegistration(IClaimsClient client) : IRegistrationClient\n{\n    public Task<int> Register(int id) => client.Create(id);\n}\npublic sealed class PriorityRegistration(IClaimsClient client) : IRegistrationClient\n{\n    public Task<int> Register(int id) => client.Escalate(id);\n}\npublic sealed class RegistrationOptions { public bool Priority { get; set; } }\n"
  ],
  [
    "app1-talep/Talep.Web/Components/ClaimSummaryViewComponent.cs",
    "using Microsoft.AspNetCore.Mvc;\nnamespace Talep.Web.Components;\npublic sealed class ClaimSummaryViewComponent(IClaimsClient client) : ViewComponent\n{\n    public async Task<IViewComponentResult> InvokeAsync()\n        => View(await client.Active());\n}\n"
  ],
  [
    "app1-talep/Talep.Web/Controllers/ReviewController.cs",
    "using Microsoft.AspNetCore.Mvc;\nnamespace Talep.Web.Controllers;\n\npublic abstract class OperationsWebController : Controller { }\n[Route(\"talep\")]\npublic sealed class ReviewController(IClaimsClient client, AttachmentClient attachments, IRegistrationClient registration) : OperationsWebController\n{\n    [HttpGet(\"\")]\n    public IActionResult Index() => View();\n    [HttpGet(\"detay/{id:int}\")]\n    public async Task<IActionResult> Detail(int id) => Json(await client.Detail(id));\n    [HttpGet(\"aktif\")]\n    public async Task<IActionResult> Active() => Json(await client.Active());\n    [HttpGet(\"belgeler/{id:int}\")]\n    public async Task<IActionResult> Attachments(int id) => Content(await attachments.Read(id), \"application/json\");\n    [HttpGet(\"ozet\")]\n    public IActionResult Summary() => View();\n    [HttpPost(\"olustur/{id:int}\")]\n    public async Task<IActionResult> Create(int id) => Json(await client.Create(id));\n    [HttpPost(\"onay/{id:int}\")]\n    public async Task<IActionResult> Approve(int id) => Json(await client.Approve(id));\n    [HttpPost(\"ret/{id:int}\")]\n    public async Task<IActionResult> Reject(int id) => Json(await client.Reject(id));\n    [HttpPost(\"kaydet/{id:int}\")]\n    public async Task<IActionResult> Register(int id) => Json(await registration.Register(id));\n    [HttpPost(\"ustinceleme/{id:int}\")]\n    public async Task<IActionResult> Escalate(int id) => Json(await client.Escalate(id));\n}\n"
  ],
  [
    "app1-talep/Talep.Web/Program.cs",
    "using Talep.Web;\nusing Microsoft.Extensions.Options;\nusing Refit;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllersWithViews();\nbuilder.Services.Configure<RegistrationOptions>(builder.Configuration.GetSection(\"Registration\"));\nbuilder.Services.AddRefitClient<IClaimsClient>().ConfigureHttpClient(c => c.BaseAddress = new Uri(\"http://127.0.0.1:7311\"));\nbuilder.Services.AddHttpClient(\"talep\", c => c.BaseAddress = new Uri(\"http://127.0.0.1:7311\"));\nbuilder.Services.AddScoped<AttachmentClient>();\nbuilder.Services.AddScoped<StandardRegistration>();\nbuilder.Services.AddScoped<PriorityRegistration>();\nbuilder.Services.AddScoped<IRegistrationClient>(sp => sp.GetRequiredService<IOptions<RegistrationOptions>>().Value.Priority\n    ? sp.GetRequiredService<PriorityRegistration>() : sp.GetRequiredService<StandardRegistration>());\nvar app = builder.Build();\napp.UseStaticFiles();\napp.MapControllers();\napp.Run();\n"
  ],
  [
    "app1-talep/Talep.Web/Talep.Web.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n  <ItemGroup>\n\n    <PackageReference Include=\"Refit.HttpClientFactory\" Version=\"7.0.0\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app1-talep/Talep.Web/Views/_ViewImports.cshtml",
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n"
  ],
  [
    "app1-talep/Talep.Web/Views/Review/Index.cshtml",
    "<h1>Kart talep operasyonu</h1>\n<button id=\"help-toggle\">Yardım</button>\n<button id=\"density-toggle\">Görünüm</button>\n<section id=\"help\" hidden>İtiraz işlem açıklamaları</section>\n<div id=\"review-grid\">\n  <button id=\"Claim-detail\">Detay</button>\n  <button id=\"Claim-active\">Aktif taleplar</button>\n  <button id=\"Claim-docs\">Belgeler</button>\n  <button id=\"Claim-summary\">Özet</button>\n  <button id=\"Claim-approve\">Onayla</button>\n  <button id=\"Claim-reject\">Reddet</button>\n  <button id=\"Claim-register\">Kaydet</button>\n  <button id=\"Claim-escalate\">Üst inceleme</button>\n</div>\n<form asp-controller=\"Review\" asp-action=\"Create\" asp-route-id=\"41\" method=\"post\">\n  <button id=\"Claim-create\" type=\"submit\">İtiraz oluştur</button>\n</form>\n<script src=\"/_content/Kurum.OrtakUi/vendor/jquery.min.js\"></script>\n<script src=\"/js/review.js\"></script>\n"
  ],
  [
    "app1-talep/Talep.Web/Views/Review/Summary.cshtml",
    "@await Component.InvokeAsync(\"ClaimSummary\")\n"
  ],
  [
    "app1-talep/Talep.Web/Views/Shared/_SummaryRows.cshtml",
    "@model List<Talep.Web.ClaimView>\n<ul>@foreach (var item in Model) { <li>@item.Reference</li> }</ul>\n"
  ],
  [
    "app1-talep/Talep.Web/Views/Shared/Components/ClaimSummary/Default.cshtml",
    "@model List<Talep.Web.ClaimView>\n<partial name=\"_SummaryRows\" model=\"Model\" />\n"
  ],
  [
    "app1-talep/Talep.Web/wwwroot/js/review.js",
    "$('#help-toggle').on('click', function () { $('#help').prop('hidden', !$('#help').prop('hidden')); });\n$('#density-toggle').on('click', function () { $('body').toggleClass('compact'); });\n$('#review-grid').on('click', '#Claim-detail', function () { location.href = '/talep/detay/41'; });\n$('#Claim-active').on('click', function () { location.href = '/talep/aktif'; });\n$('#review-grid').on('click', '#Claim-docs', function () { location.href = '/talep/belgeler/41'; });\n$('#Claim-summary').on('click', function () { location.href = '/talep/ozet'; });\n$('#review-grid').on('click', '#Claim-approve', function () { $.ajax({ url: '/talep/onay/41', method: 'POST' }); });\n$('#Claim-reject').on('click', function () { fetch('/talep/ret/41', { method: 'POST' }); });\n$('#Claim-register').on('click', function () { $.ajax({ url: '/talep/kaydet/41', method: 'POST' }); });\n$('#review-grid').on('click', '#Claim-escalate', function () { $.ajax({ url: '/talep/ustinceleme/41', method: 'POST' }); });\n"
  ],
  [
    "app2-varlik/app2-varlik.sln",
    "Microsoft Visual Studio Solution File, Format Version 12.00\n# Visual Studio Version 17\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Varlik.Portal\", \"Varlik.Portal\\Varlik.Portal.csproj\", \"{703DD6F6-9659-5832-8B80-81A13E627A55}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Varlik.Api\", \"Varlik.Api\\Varlik.Api.csproj\", \"{3C812E49-8271-55CF-B584-F424D87CDE6D}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Varlik.Contracts\", \"Varlik.Contracts\\Varlik.Contracts.csproj\", \"{5BBE26E5-7454-5170-983A-337C1B47CDDD}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Varlik.Persistence\", \"Varlik.Persistence\\Varlik.Persistence.csproj\", \"{C906E8DD-9D35-5EAB-96C5-214D0AC119FD}\"\nEndProject\nGlobal\n\tGlobalSection(SolutionConfigurationPlatforms) = preSolution\n\t\tDebug|Any CPU = Debug|Any CPU\n\t\tRelease|Any CPU = Release|Any CPU\n\tEndGlobalSection\n\tGlobalSection(ProjectConfigurationPlatforms) = postSolution\n\t\t{703DD6F6-9659-5832-8B80-81A13E627A55}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{703DD6F6-9659-5832-8B80-81A13E627A55}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{703DD6F6-9659-5832-8B80-81A13E627A55}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{703DD6F6-9659-5832-8B80-81A13E627A55}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{3C812E49-8271-55CF-B584-F424D87CDE6D}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{3C812E49-8271-55CF-B584-F424D87CDE6D}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{3C812E49-8271-55CF-B584-F424D87CDE6D}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{3C812E49-8271-55CF-B584-F424D87CDE6D}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{5BBE26E5-7454-5170-983A-337C1B47CDDD}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{5BBE26E5-7454-5170-983A-337C1B47CDDD}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{5BBE26E5-7454-5170-983A-337C1B47CDDD}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{5BBE26E5-7454-5170-983A-337C1B47CDDD}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{C906E8DD-9D35-5EAB-96C5-214D0AC119FD}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{C906E8DD-9D35-5EAB-96C5-214D0AC119FD}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{C906E8DD-9D35-5EAB-96C5-214D0AC119FD}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{C906E8DD-9D35-5EAB-96C5-214D0AC119FD}.Release|Any CPU.Build.0 = Release|Any CPU\n\tEndGlobalSection\nEndGlobal\n"
  ],
  [
    "app2-varlik/Varlik.Api/AssetsController.cs",
    "using Asp.Versioning;\nusing Varlik.Persistence;\nusing Microsoft.AspNetCore.Mvc;\nnamespace Varlik.Api;\n[ApiController]\npublic abstract class PortfolioApiController : ControllerBase { }\n[ApiVersion(\"2.0\")]\n[Route(\"api/[controller]\")]\npublic sealed class AssetsController : PortfolioApiController\n{\n    private readonly AssetService _service;\n    public AssetsController(AssetService service) { _service = service; }\n    [HttpGet(\"overview\")]\n    public async Task<IActionResult> Overview() => Ok(await _service.Overview());\n    [HttpGet(\"{id:int}\")]\n    public async Task<IActionResult> Holding(int id) => Ok(await _service.Holding(id));\n    [HttpGet(\"export\")]\n    public async Task<IActionResult> Export() => Ok(await _service.Export());\n    [HttpPost(\"{id:int}/rebalance\")]\n    public async Task<IActionResult> Rebalance(int id) => Ok(await _service.Rebalance(id));\n    [HttpPost(\"{id:int}/freeze\")]\n    public async Task<IActionResult> Freeze(int id) => Ok(await _service.Freeze(id));\n    [HttpPost(\"{id:int}/redeem\")]\n    public async Task<IActionResult> Redeem(int id) => Ok(await _service.Redeem(id));\n    [HttpPost(\"{id:int}/subscribe\")]\n    public async Task<IActionResult> Subscribe(int id) => Ok(await _service.Subscribe(id));\n}\n[ApiVersion(\"2.0\")]\n[Route(\"api/v{version:apiVersion}/assets\")]\npublic sealed class AssetLookupController : PortfolioApiController\n{\n    private readonly AssetService _service;\n    public AssetLookupController(AssetService service) { _service = service; }\n    [HttpGet(\"{id:int}\")]\n    public async Task<IActionResult> Lookup(int id) => Ok(await _service.Holding(id));\n}\n"
  ],
  [
    "app2-varlik/Varlik.Api/Program.cs",
    "using Asp.Versioning;\nusing Varlik.Persistence;\nusing Microsoft.EntityFrameworkCore;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllers();\nbuilder.Services.AddApiVersioning(o => o.ApiVersionReader = ApiVersionReader.Combine(new UrlSegmentApiVersionReader(), new QueryStringApiVersionReader(\"api-version\"))).AddMvc();\nbuilder.Services.AddDbContext<AssetContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString(\"Fixture\")));\nbuilder.Services.AddAutoMapper(typeof(AssetProfile));\nbuilder.Services.AddScoped<AssetRepository>();\nbuilder.Services.AddScoped<AssetService>();\nvar app = builder.Build();\napp.MapControllers();\napp.Run();\n"
  ],
  [
    "app2-varlik/Varlik.Api/Varlik.Api.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net7.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>11</LangVersion></PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Varlik.Persistence/Varlik.Persistence.csproj\" />\n    <ProjectReference Include=\"../Varlik.Contracts/Varlik.Contracts.csproj\" />\n    <PackageReference Include=\"Asp.Versioning.Mvc\" Version=\"7.1.0\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app2-varlik/Varlik.Contracts/AssetDto.cs",
    "namespace Varlik.Contracts;\npublic sealed class AssetDto\n{\n    public int Id { get; set; }\n    public string Code { get; set; } = \"\";\n}\npublic readonly record struct PortfolioId(int Value);\n"
  ],
  [
    "app2-varlik/Varlik.Contracts/Varlik.Contracts.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup><TargetFramework>net7.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>11</LangVersion></PropertyGroup>\n  <ItemGroup>\n\n\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app2-varlik/Varlik.Persistence/AssetStore.cs",
    "using AutoMapper;\nusing AutoMapper.QueryableExtensions;\nusing Dapper;\nusing Varlik.Contracts;\nusing Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Metadata.Builders;\nusing System.Data;\nnamespace Varlik.Persistence;\npublic sealed class AssetPosition\n{\n    public int Id { get; set; }\n    public string Code { get; set; } = \"\";\n    public bool Frozen { get; set; }\n    public decimal Units { get; set; }\n}\npublic abstract class PortfolioContextBase : DbContext\n{\n    protected PortfolioContextBase(DbContextOptions options) : base(options) { }\n    protected override void OnModelCreating(ModelBuilder builder)\n        => builder.ApplyConfigurationsFromAssembly(typeof(AssetContext).Assembly);\n}\npublic sealed class AssetContext : PortfolioContextBase\n{\n    public AssetContext(DbContextOptions<AssetContext> options) : base(options) { }\n    public DbSet<AssetPosition> Positions => Set<AssetPosition>();\n}\npublic sealed class AssetConfiguration : IEntityTypeConfiguration<AssetPosition>\n{\n    public void Configure(EntityTypeBuilder<AssetPosition> builder)\n    {\n        builder.ToTable(\"holding_asset_positions\");\n        builder.HasKey(x => x.Id);\n    }\n}\npublic sealed class AssetProfile : Profile\n{\n    public AssetProfile() => CreateMap<AssetPosition, AssetDto>();\n}\npublic sealed class AssetRepository\n{\n    private readonly AssetContext _db;\n    private readonly IConfigurationProvider _mapping;\n    public AssetRepository(AssetContext db, IConfigurationProvider mapping) { _db = db; _mapping = mapping; }\n    public Task<List<AssetDto>> Overview()\n        => _db.Positions.ProjectTo<AssetDto>(_mapping).ToListAsync();\n    public Task<AssetPosition?> Holding(int id)\n        => _db.Positions.SingleOrDefaultAsync(x => x.Id == id);\n    public Task<IEnumerable<string>> Export()\n        => _db.Database.GetDbConnection().QueryAsync<string>(\n            \"usp_holding_position_export\", commandType: CommandType.StoredProcedure);\n    public Task<int> Freeze(int id)\n        => _db.Positions.Where(x => x.Id == id).ExecuteUpdateAsync(s => s.SetProperty(x => x.Frozen, true));\n    public async Task<int> Change(int id, decimal units)\n    {\n        var position = await _db.Positions.SingleAsync(x => x.Id == id);\n        position.Units += units;\n        return await _db.SaveChangesAsync();\n    }\n}\npublic sealed class AssetService\n{\n    private readonly AssetRepository _repo;\n    public AssetService(AssetRepository repo) { _repo = repo; }\n    public Task<List<AssetDto>> Overview() => _repo.Overview();\n    public Task<AssetPosition?> Holding(int id) => _repo.Holding(id);\n    public Task<IEnumerable<string>> Export() => _repo.Export();\n    public Task<int> Freeze(int id) => _repo.Freeze(id);\n    public Task<int> Rebalance(int id) => _repo.Change(id, 2);\n    public Task<int> Redeem(int id) => _repo.Change(id, -1);\n    public Task<int> Subscribe(int id) => _repo.Change(id, 1);\n}\n"
  ],
  [
    "app2-varlik/Varlik.Persistence/Varlik.Persistence.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup><TargetFramework>net7.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>11</LangVersion></PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Varlik.Contracts/Varlik.Contracts.csproj\" />\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"7.0.20\" />\n    <PackageReference Include=\"AutoMapper.Extensions.Microsoft.DependencyInjection\" Version=\"12.0.1\" />\n    <PackageReference Include=\"Dapper\" Version=\"2.1.35\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Areas/_ViewImports.cshtml",
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Areas/Finans/Controllers/PositionsController.cs",
    "using Microsoft.AspNetCore.Mvc;\nnamespace Varlik.Portal.Areas.Finans.Controllers;\npublic abstract class PortfolioWebController : Controller { }\n[Area(\"Finans\")]\npublic sealed class PositionsController : PortfolioWebController\n{\n    private readonly IAssetClient _client;\n    private readonly PortfolioHttpClient _typed;\n    private readonly IConfiguration _configuration;\n    public PositionsController(IAssetClient client, PortfolioHttpClient typed, IConfiguration configuration)\n    { _client = client; _typed = typed; _configuration = configuration; }\n    public IActionResult Index() => View();\n    [HttpGet(\"varlik/genel\")]\n    public async Task<IActionResult> Overview() => Json(await _client.Overview());\n    [HttpGet(\"varlik/pozisyon/{id:int}\")]\n    public async Task<IActionResult> Holding(int id) => Content(await _typed.Holding(id), \"application/json\");\n    [HttpGet(\"varlik/disari\")]\n    public async Task<IActionResult> Export() => Content(await _typed.Export(), \"application/json\");\n    [HttpPost(\"varlik/denge/{id:int}\")]\n    public async Task<IActionResult> Rebalance(int id) => Json(await _client.Rebalance(id));\n    [HttpPost(\"varlik/dondur/{id:int}\")]\n    public async Task<IActionResult> Freeze(int id) => Json(await _client.Freeze(id));\n    [HttpPost(\"varlik/sat/{id:int}\")]\n    public async Task<IActionResult> Redeem(int id) => Json(await _client.Redeem(id));\n    [HttpPost(\"varlik/al/{id:int}\")]\n    public async Task<IActionResult> Subscribe(int id) => Json(await _client.Subscribe(id));\n    [HttpGet(\"varlik/islem\")]\n    public IActionResult Review() => View(_configuration.GetValue<bool>(\"Review:Alternate\") ? \"ReviewB\" : \"ReviewA\");\n}\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Areas/Finans/Views/Positions/Index.cshtml",
    "<h1>Varlik pozisyonları</h1>\n<button id=\"asset-filter\">Filtre paneli</button>\n<aside id=\"filter-panel\" hidden>Portföy filtresi</aside>\n<div id=\"asset-grid\">\n  <button id=\"asset-overview\">Genel görünüm</button>\n  <button id=\"asset-holding\">Pozisyon</button>\n  <button id=\"asset-export\">Dışarı aktar</button>\n  <button id=\"asset-dynamic\">Seçili varlik</button>\n  <button id=\"asset-rebalance\">Dengele</button>\n  <button id=\"asset-freeze\">Dondur</button>\n  <button id=\"asset-redeem\">Sat</button>\n  <button id=\"asset-subscribe\">Al</button>\n</div>\n<input id=\"selected-asset\" value=\"73\" />\n<script src=\"/_content/Kurum.OrtakUi/vendor/jquery.min.js\"></script>\n<script src=\"/js/assets.js\"></script>\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Areas/Finans/Views/Positions/ReviewA.cshtml",
    "<section id=\"review-container\" data-target=\"/varlik/denge/73\">\n  <partial name=\"_ReviewButton\" />\n</section>\n<script src=\"/_content/Kurum.OrtakUi/vendor/jquery.min.js\"></script>\n<script src=\"/js/review-shared.js\"></script>\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Areas/Finans/Views/Positions/ReviewB.cshtml",
    "<section id=\"review-container\" data-target=\"/varlik/dondur/73\">\n  <partial name=\"_ReviewButton\" />\n</section>\n<script src=\"/_content/Kurum.OrtakUi/vendor/jquery.min.js\"></script>\n<script src=\"/js/review-shared.js\"></script>\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Areas/Finans/Views/Shared/_ReviewButton.cshtml",
    "<button id=\"asset-review-save\">İşlemi kaydet</button>\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Clients.cs",
    "using Varlik.Contracts;\nusing Refit;\nnamespace Varlik.Portal;\npublic interface IAssetClient\n{\n    [Get(\"/api/Assets/overview?api-version=2.0\")]\n    Task<List<AssetDto>> Overview();\n    [Post(\"/api/Assets/{id}/rebalance?api-version=2.0\")]\n    Task<int> Rebalance(int id);\n    [Post(\"/api/Assets/{id}/freeze?api-version=2.0\")]\n    Task<int> Freeze(int id);\n    [Post(\"/api/Assets/{id}/redeem?api-version=2.0\")]\n    Task<int> Redeem(int id);\n    [Post(\"/api/Assets/{id}/subscribe?api-version=2.0\")]\n    Task<int> Subscribe(int id);\n}\n// Hand-written typed client alongside Refit.\npublic sealed class PortfolioHttpClient\n{\n    private readonly HttpClient _http;\n    public PortfolioHttpClient(HttpClient http) { _http = http; }\n    public Task<string> Holding(int id) => _http.GetStringAsync($\"/api/Assets/{id}?api-version=2.0\");\n    public Task<string> Export() => _http.GetStringAsync(\"/api/Assets/export?api-version=2.0\");\n}\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Program.cs",
    "using Varlik.Portal;\nusing Refit;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllersWithViews();\nbuilder.Services.AddRefitClient<IAssetClient>().ConfigureHttpClient(c => c.BaseAddress = new Uri(\"http://127.0.0.1:7321\"));\nbuilder.Services.AddHttpClient<PortfolioHttpClient>(c => c.BaseAddress = new Uri(\"http://127.0.0.1:7321\"));\nvar app = builder.Build();\napp.UseStaticFiles();\n// Same-origin browser API calls are forwarded locally, without changing the browser URL.\napp.MapGet(\"/api/v2/assets/{id:int}\", async (int id, PortfolioHttpClient client) => Results.Content(await client.Holding(id), \"application/json\"));\napp.MapControllers();\napp.MapControllerRoute(\"areas\", \"{area:exists}/{controller=Positions}/{action=Index}/{id?}\");\napp.Run();\n"
  ],
  [
    "app2-varlik/Varlik.Portal/Varlik.Portal.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net7.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>11</LangVersion></PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Varlik.Contracts/Varlik.Contracts.csproj\" />\n    <PackageReference Include=\"Refit.HttpClientFactory\" Version=\"7.0.0\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app2-varlik/Varlik.Portal/wwwroot/js/assets.js",
    "$('#asset-filter').on('click', function () { $('#filter-panel').prop('hidden', !$('#filter-panel').prop('hidden')); });\n$('#asset-grid').on('click', '#asset-overview', function () { location.href = '/varlik/genel'; });\n$('#asset-holding').on('click', function () { location.href = '/varlik/pozisyon/73'; });\n$('#asset-grid').on('click', '#asset-export', function () { location.href = '/varlik/disari'; });\n$('#asset-dynamic').on('click', function () { const activeAsset = $('#selected-asset').val(); fetch('/api/v2/assets/' + activeAsset); });\n$('#asset-grid').on('click', '#asset-rebalance', function () { $.ajax({ url: '/varlik/denge/73', method: 'POST' }); });\n$('#asset-freeze').on('click', function () { $.ajax({ url: '/varlik/dondur/73', method: 'POST' }); });\n$('#asset-redeem').on('click', function () { $.post('/varlik/sat/73'); });\n$('#asset-grid').on('click', '#asset-subscribe', function () { fetch('/varlik/al/73', { method: 'POST' }); });\n"
  ],
  [
    "app2-varlik/Varlik.Portal/wwwroot/js/review-shared.js",
    "$('#review-container').on('click', '#asset-review-save', function () { $.ajax({ url: $('#review-container').data('target'), method: 'POST' }); });\n"
  ],
  [
    "app3-belge/app3-belge.sln",
    "Microsoft Visual Studio Solution File, Format Version 12.00\n# Visual Studio Version 17\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Belge.Merkez\", \"Belge.Merkez\\Belge.Merkez.csproj\", \"{2733BA25-1BCA-568B-95A3-B71C88CF8174}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Belge.Storage\", \"Belge.Storage\\Belge.Storage.csproj\", \"{60CD07C8-BB2B-5C66-AD8C-FC73357A734A}\"\nEndProject\nGlobal\n\tGlobalSection(SolutionConfigurationPlatforms) = preSolution\n\t\tDebug|Any CPU = Debug|Any CPU\n\t\tRelease|Any CPU = Release|Any CPU\n\tEndGlobalSection\n\tGlobalSection(ProjectConfigurationPlatforms) = postSolution\n\t\t{2733BA25-1BCA-568B-95A3-B71C88CF8174}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{2733BA25-1BCA-568B-95A3-B71C88CF8174}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{2733BA25-1BCA-568B-95A3-B71C88CF8174}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{2733BA25-1BCA-568B-95A3-B71C88CF8174}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{60CD07C8-BB2B-5C66-AD8C-FC73357A734A}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{60CD07C8-BB2B-5C66-AD8C-FC73357A734A}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{60CD07C8-BB2B-5C66-AD8C-FC73357A734A}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{60CD07C8-BB2B-5C66-AD8C-FC73357A734A}.Release|Any CPU.Build.0 = Release|Any CPU\n\tEndGlobalSection\nEndGlobal\n"
  ],
  [
    "app3-belge/Belge.Merkez/Belge.Merkez.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Belge.Storage/Belge.Storage.csproj\" />\n\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app3-belge/Belge.Merkez/Pages/Records/Index.cshtml",
    "@page \"/sube/belgelar\"\n@model Belge.Merkez.Pages.Records.IndexModel\n<h1>Şube kasa belgeları</h1>\n<button id=\"record-columns\">Sütunlar</button>\n<button id=\"record-legend\">Açıklama</button>\n<aside id=\"legend\" hidden>Durum açıklaması</aside>\n<div id=\"record-grid\">\n  <button id=\"record-preview\">Önizle</button>\n  <button id=\"record-read\">Belge oku</button>\n  <button id=\"record-approve\">Onayla</button>\n  <button id=\"record-reopen\">Yeniden aç</button>\n  <button id=\"record-reject\">Reddet</button>\n  <button id=\"record-reconcile\">Kontrol et</button>\n  <button id=\"record-archive\">Arşivle</button>\n</div>\n<script src=\"/_content/Kurum.OrtakUi/vendor/jquery.min.js\"></script>\n<script src=\"/js/records.js\"></script>\n"
  ],
  [
    "app3-belge/Belge.Merkez/Pages/Records/Index.cshtml.cs",
    "using Microsoft.AspNetCore.Mvc;\nusing Microsoft.AspNetCore.Mvc.RazorPages;\nusing Belge.Storage;\nnamespace Belge.Merkez.Pages.Records;\npublic sealed class IndexModel : PageModel\n{\n    private readonly RecordService _service;\n    public IndexModel(RecordService service) { _service = service; }\n    public void OnGet() { }\n    public async Task<IActionResult> OnGetPreviewAsync(int id) => new JsonResult(await _service.Preview(id));\n    public async Task<IActionResult> OnPostApproveAsync(int id) => new JsonResult(await _service.Approve(id));\n    public async Task<IActionResult> OnPostRejectAsync(int id) => new JsonResult(await _service.Reject(id));\n    public async Task<IActionResult> OnPostArchiveAsync(int id) => new JsonResult(await _service.Archive(id));\n}\n"
  ],
  [
    "app3-belge/Belge.Merkez/Program.cs",
    "using Microsoft.EntityFrameworkCore;\nusing Belge.Storage;\nusing Belge.Merkez;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddRazorPages(o => o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()));\nbuilder.Services.AddDbContext<RecordContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString(\"Fixture\")));\nbuilder.Services.AddScoped<RecordRepository>();\nbuilder.Services.AddScoped<RecordService>();\nvar app = builder.Build();\napp.UseStaticFiles();\napp.MapRazorPages();\napp.MapRecordGroup();\napp.Run();\n"
  ],
  [
    "app3-belge/Belge.Merkez/RecordEndpoints.cs",
    "using Belge.Storage;\nnamespace Belge.Merkez;\npublic static class RecordEndpoints\n{\n    public static void MapRecordGroup(this WebApplication app)\n    {\n        app.MapGroup(\"/api/v1/records\").MapGet(\"/{id:int}\", ReadRecord);\n        app.MapPost(\"/api/v1/records/{id:int}/reopen\", ReopenRecord);\n        app.MapPut(\"/api/v1/records/{id:int}/reconcile\", ReconcileRecord);\n    }\n    public static async Task<IResult> ReadRecord(int id, RecordService service)\n        => Results.Ok(await service.Read(id));\n    public static async Task<IResult> ReopenRecord(int id, RecordService service)\n        => Results.Ok(await service.Reopen(id));\n    public static async Task<IResult> ReconcileRecord(int id, RecordService service)\n        => Results.Ok(await service.Reconcile(id));\n}\n"
  ],
  [
    "app3-belge/Belge.Merkez/wwwroot/js/records.js",
    "$('#record-columns').on('click', function () { $('#record-grid').toggleClass('wide-columns'); });\n$('#record-legend').on('click', function () { $('#legend').prop('hidden', !$('#legend').prop('hidden')); });\n$('#record-grid').on('click', '#record-preview', function () { location.href = '/sube/belgelar?handler=Preview&id=89'; });\n$('#record-read').on('click', function () { fetch('/api/v1/records/89'); });\n$('#record-grid').on('click', '#record-approve', function () { $.ajax({ url: '/sube/belgelar?handler=Approve&id=89', method: 'POST' }); });\n$('#record-reopen').on('click', function () { fetch('/api/v1/records/89/reopen', { method: 'POST' }); });\n$('#record-grid').on('click', '#record-reject', function () { $.ajax({ url: '/sube/belgelar?handler=Reject&id=89', method: 'POST' }); });\n$('#record-reconcile').on('click', function () { fetch('/api/v1/records/89/reconcile', { method: 'PUT' }); });\n$('#record-grid').on('click', '#record-archive', function () { $.ajax({ url: '/sube/belgelar?handler=Archive&id=89', method: 'POST' }); });\n"
  ],
  [
    "app3-belge/Belge.Storage/Belge.Storage.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup><TargetFramework>net6.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n  <ItemGroup>\n\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.SqlServer\" Version=\"6.0.36\" />\n    <PackageReference Include=\"Dapper\" Version=\"2.1.35\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "app3-belge/Belge.Storage/RecordStore.cs",
    "using Dapper;\nusing Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Metadata.Builders;\nusing System.Data;\nnamespace Belge.Storage;\npublic sealed class BranchRecord\n{\n    public int Id { get; set; }\n    public string State { get; set; } = \"Draft\";\n}\npublic abstract class RecordingContextBase : DbContext\n{\n    protected RecordingContextBase(DbContextOptions options) : base(options) { }\n    protected override void OnModelCreating(ModelBuilder builder)\n        => builder.ApplyConfigurationsFromAssembly(typeof(RecordContext).Assembly);\n}\npublic sealed class RecordContext : RecordingContextBase\n{\n    public RecordContext(DbContextOptions<RecordContext> options) : base(options) { }\n    public DbSet<BranchRecord> Records => Set<BranchRecord>();\n}\npublic sealed class RecordConfiguration : IEntityTypeConfiguration<BranchRecord>\n{\n    public void Configure(EntityTypeBuilder<BranchRecord> builder)\n    {\n        builder.ToTable(\"office_cash_records\");\n        builder.HasKey(x => x.Id);\n    }\n}\npublic sealed class RecordRepository\n{\n    private readonly RecordContext _db;\n    public RecordRepository(RecordContext db) { _db = db; }\n    public Task<IEnumerable<string>> Preview(int id)\n        => _db.Database.GetDbConnection().QueryAsync<string>(\n            \"SELECT state FROM office_cash_records WHERE id = @id\", new { id });\n    public Task<BranchRecord?> Read(int id) => _db.Records.SingleOrDefaultAsync(x => x.Id == id);\n    public async Task<int> Save(int id, string state)\n    {\n        var record = await _db.Records.SingleAsync(x => x.Id == id);\n        record.State = state;\n        return await _db.SaveChangesAsync();\n    }\n    public Task<int> Archive(int id)\n        => _db.Database.GetDbConnection().ExecuteAsync(\n            \"usp_office_record_archive\", new { id }, commandType: CommandType.StoredProcedure);\n}\npublic sealed class RecordService\n{\n    private readonly RecordRepository _repo;\n    public RecordService(RecordRepository repo) { _repo = repo; }\n    public Task<IEnumerable<string>> Preview(int id) => _repo.Preview(id);\n    public Task<BranchRecord?> Read(int id) => _repo.Read(id);\n    public Task<int> Approve(int id) => _repo.Save(id, \"Approved\");\n    public Task<int> Reject(int id) => _repo.Save(id, \"Rejected\");\n    public Task<int> Reopen(int id) => _repo.Save(id, \"Draft\");\n    public Task<int> Reconcile(int id) => _repo.Save(id, \"Reconciled\");\n    public Task<int> Archive(int id) => _repo.Archive(id);\n}\n"
  ]
];
export const cases = [
  {
    "id": "R69-K1",
    "page": "/talep",
    "selector": "#help-toggle",
    "interaction": "click"
  },
  {
    "id": "R69-K2",
    "page": "/talep",
    "selector": "#density-toggle",
    "interaction": "click"
  },
  {
    "id": "R69-K3",
    "page": "/Finans/Positions",
    "selector": "#asset-filter",
    "interaction": "click"
  },
  {
    "id": "R69-K4",
    "page": "/sube/belgelar",
    "selector": "#record-columns",
    "interaction": "click"
  },
  {
    "id": "R69-K5",
    "page": "/sube/belgelar",
    "selector": "#record-legend",
    "interaction": "click"
  },
  {
    "id": "R69-K6",
    "page": "/talep",
    "selector": "#Claim-detail",
    "interaction": "click"
  },
  {
    "id": "R69-K7",
    "page": "/talep",
    "selector": "#Claim-active",
    "interaction": "click"
  },
  {
    "id": "R69-K8",
    "page": "/talep",
    "selector": "#Claim-docs",
    "interaction": "click"
  },
  {
    "id": "R69-K9",
    "page": "/talep",
    "selector": "#Claim-summary",
    "interaction": "click"
  },
  {
    "id": "R69-K10",
    "page": "/Finans/Positions",
    "selector": "#asset-overview",
    "interaction": "click"
  },
  {
    "id": "R69-K11",
    "page": "/Finans/Positions",
    "selector": "#asset-holding",
    "interaction": "click"
  },
  {
    "id": "R69-K12",
    "page": "/Finans/Positions",
    "selector": "#asset-export",
    "interaction": "click"
  },
  {
    "id": "R69-K13",
    "page": "/sube/belgelar",
    "selector": "#record-preview",
    "interaction": "click"
  },
  {
    "id": "R69-K14",
    "page": "/sube/belgelar",
    "selector": "#record-read",
    "interaction": "click"
  },
  {
    "id": "R69-K15",
    "page": "/Finans/Positions",
    "selector": "#asset-dynamic",
    "interaction": "click"
  },
  {
    "id": "R69-K16",
    "page": "/talep",
    "selector": "#Claim-create",
    "interaction": "click"
  },
  {
    "id": "R69-K17",
    "page": "/talep",
    "selector": "#Claim-approve",
    "interaction": "click"
  },
  {
    "id": "R69-K18",
    "page": "/talep",
    "selector": "#Claim-reject",
    "interaction": "click"
  },
  {
    "id": "R69-K19",
    "page": "/talep",
    "selector": "#Claim-register",
    "interaction": "click"
  },
  {
    "id": "R69-K20",
    "page": "/talep",
    "selector": "#Claim-escalate",
    "interaction": "click"
  },
  {
    "id": "R69-K21",
    "page": "/Finans/Positions",
    "selector": "#asset-rebalance",
    "interaction": "click"
  },
  {
    "id": "R69-K22",
    "page": "/Finans/Positions",
    "selector": "#asset-freeze",
    "interaction": "click"
  },
  {
    "id": "R69-K23",
    "page": "/Finans/Positions",
    "selector": "#asset-redeem",
    "interaction": "click"
  },
  {
    "id": "R69-K24",
    "page": "/Finans/Positions",
    "selector": "#asset-subscribe",
    "interaction": "click"
  },
  {
    "id": "R69-K25",
    "page": "/varlik/islem",
    "selector": "#asset-review-save",
    "interaction": "click"
  },
  {
    "id": "R69-K26",
    "page": "/sube/belgelar",
    "selector": "#record-approve",
    "interaction": "click"
  },
  {
    "id": "R69-K27",
    "page": "/sube/belgelar",
    "selector": "#record-reopen",
    "interaction": "click"
  },
  {
    "id": "R69-K28",
    "page": "/sube/belgelar",
    "selector": "#record-reject",
    "interaction": "click"
  },
  {
    "id": "R69-K29",
    "page": "/sube/belgelar",
    "selector": "#record-reconcile",
    "interaction": "click"
  },
  {
    "id": "R69-K30",
    "page": "/sube/belgelar",
    "selector": "#record-archive",
    "interaction": "click"
  }
];
export const sources = () => new Map(sourceEntries);
