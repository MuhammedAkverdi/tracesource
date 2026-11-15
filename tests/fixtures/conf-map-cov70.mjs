// Disclosed r68 reproduction; sources copied verbatim, no ground truth.
export const real70 = () => new Map([
  [
    "Guvence.sln",
    "Microsoft Visual Studio Solution File, Format Version 12.00\n# Visual Studio Version 17\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Kurum.Framework\", \"Kurum.Framework/Kurum.Framework.csproj\", \"{C02677F0-114D-52FB-BEB6-07D165E83D1F}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Teminat.Domain\", \"Teminat.Domain/Teminat.Domain.csproj\", \"{729F5EA3-E1F5-5C2C-82AE-80C24D5C9EAF}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Teminat.Api\", \"Teminat.Api/Teminat.Api.csproj\", \"{91EA7C1B-6AF1-56F9-AA2D-F3E88E80B779}\"\nEndProject\nProject(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Teminat.Web\", \"Teminat.Web/Teminat.Web.csproj\", \"{F90D879B-77E1-5ED6-97C0-E5106E0425DF}\"\nEndProject\nGlobal\n\tGlobalSection(SolutionConfigurationPlatforms) = preSolution\n\t\tDebug|Any CPU = Debug|Any CPU\n\t\tRelease|Any CPU = Release|Any CPU\n\tEndGlobalSection\n\tGlobalSection(ProjectConfigurationPlatforms) = postSolution\n\t\t{C02677F0-114D-52FB-BEB6-07D165E83D1F}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{C02677F0-114D-52FB-BEB6-07D165E83D1F}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{C02677F0-114D-52FB-BEB6-07D165E83D1F}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{C02677F0-114D-52FB-BEB6-07D165E83D1F}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{729F5EA3-E1F5-5C2C-82AE-80C24D5C9EAF}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{729F5EA3-E1F5-5C2C-82AE-80C24D5C9EAF}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{729F5EA3-E1F5-5C2C-82AE-80C24D5C9EAF}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{729F5EA3-E1F5-5C2C-82AE-80C24D5C9EAF}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{91EA7C1B-6AF1-56F9-AA2D-F3E88E80B779}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{91EA7C1B-6AF1-56F9-AA2D-F3E88E80B779}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{91EA7C1B-6AF1-56F9-AA2D-F3E88E80B779}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{91EA7C1B-6AF1-56F9-AA2D-F3E88E80B779}.Release|Any CPU.Build.0 = Release|Any CPU\n\t\t{F90D879B-77E1-5ED6-97C0-E5106E0425DF}.Debug|Any CPU.ActiveCfg = Debug|Any CPU\n\t\t{F90D879B-77E1-5ED6-97C0-E5106E0425DF}.Debug|Any CPU.Build.0 = Debug|Any CPU\n\t\t{F90D879B-77E1-5ED6-97C0-E5106E0425DF}.Release|Any CPU.ActiveCfg = Release|Any CPU\n\t\t{F90D879B-77E1-5ED6-97C0-E5106E0425DF}.Release|Any CPU.Build.0 = Release|Any CPU\n\tEndGlobalSection\nEndGlobal\n"
  ],
  [
    "Kurum.Framework/Kurum.Framework.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup>\n    <TargetFrameworks>net6.0;net7.0;net8.0</TargetFrameworks>\n    <Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>latest</LangVersion>\n  </PropertyGroup>\n  <ItemGroup><FrameworkReference Include=\"Microsoft.AspNetCore.App\" /></ItemGroup>\n  <ItemGroup Condition=\"'$(TargetFramework)' == 'net6.0'\"><PackageReference Include=\"Microsoft.EntityFrameworkCore.Relational\" Version=\"6.0.36\" /></ItemGroup>\n  <ItemGroup Condition=\"'$(TargetFramework)' == 'net7.0'\"><PackageReference Include=\"Microsoft.EntityFrameworkCore.Relational\" Version=\"7.0.20\" /></ItemGroup>\n  <ItemGroup Condition=\"'$(TargetFramework)' == 'net8.0'\"><PackageReference Include=\"Microsoft.EntityFrameworkCore.Relational\" Version=\"8.0.11\" /></ItemGroup>\n</Project>\n"
  ],
  [
    "Kurum.Framework/KurumTemelleri.cs",
    "using Microsoft.AspNetCore.Mvc;\nusing Microsoft.AspNetCore.Mvc.Filters;\nusing Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Diagnostics;\nusing Microsoft.Extensions.Logging;\n\nnamespace Kurum.Framework;\n\npublic abstract class KurumController : Controller { }\n[ApiController]\npublic abstract class KurumApiController : ControllerBase { }\npublic abstract class KurumDbContext : DbContext\n{\n    protected KurumDbContext(DbContextOptions options) : base(options) { }\n}\npublic interface IKayitZamani { DateTime CreatedAt { get; set; } }\npublic sealed class KayitZamaniInterceptor : SaveChangesInterceptor\n{\n    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)\n    {\n        if (eventData.Context is { } context)\n            foreach (var entry in context.ChangeTracker.Entries<IKayitZamani>().Where(e => e.State == EntityState.Added))\n                entry.Entity.CreatedAt = DateTime.UtcNow;\n        return new ValueTask<InterceptionResult<int>>(result);\n    }\n}\npublic sealed class IstekLogFiltresi : IAsyncActionFilter\n{\n    private readonly ILogger<IstekLogFiltresi> _logger;\n    public IstekLogFiltresi(ILogger<IstekLogFiltresi> logger) => _logger = logger;\n    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)\n    {\n        _logger.LogInformation(\"MVC action invoked\");\n        await next();\n    }\n}\n"
  ],
  [
    "Teminat.Api/Controllers/GuvenceController.cs",
    "using Asp.Versioning;\nusing Kurum.Framework;\nusing Microsoft.AspNetCore.Mvc;\nusing Teminat.Domain;\n\nnamespace Teminat.Api.Controllers;\n\n[ApiVersion(\"1.0\")]\n[Route(\"api/v{version:apiVersion}/teminatler\")]\npublic sealed class GuvenceController : KurumApiController\n{\n    private readonly ITeminatService _service;\n    private readonly IIncelemeService _inceleme;\n    public GuvenceController(ITeminatService service, IIncelemeService inceleme) { _service = service; _inceleme = inceleme; }\n    [HttpGet]\n    public Task<List<TeminatOzeti>> Liste([FromQuery] string bolge = \"IC\") => _service.ListeAsync(bolge);\n    [HttpGet(\"{id:int}\")]\n    public Task<TeminatOzeti> Detay(int id) => _service.DetayAsync(id);\n    [HttpPost]\n    public async Task<IActionResult> Kaydet([FromBody] TeminatTalebi talep) { await _service.KaydetAsync(talep); return Ok(); }\n    [HttpPost(\"{id:int}/yenile\")]\n    public async Task<IActionResult> Yenile(int id) { await _service.YenileAsync(id); return Ok(); }\n    [HttpPost(\"{id:int}/iptal\")]\n    public async Task<IActionResult> Iptal(int id) { await _service.IptalAsync(id); return Ok(); }\n    [HttpPost(\"{id:int}/incele\")]\n    public async Task<IActionResult> Incele(int id) { await _inceleme.InceleAsync(id); return Ok(); }\n}\n[ApiVersion(\"1.0\")]\n[Route(\"api/v{version:apiVersion}/zararlar\")]\npublic sealed class ZararController : KurumApiController\n{\n    private readonly IZararService _service;\n    public ZararController(IZararService service) => _service = service;\n    [HttpGet]\n    public Task<List<ZararOzeti>> Liste() => _service.ListeAsync();\n    [HttpPost]\n    public async Task<IActionResult> Ac([FromBody] ZararTalebi talep) { await _service.AcAsync(talep); return Ok(); }\n    [HttpPost(\"{id:int}/kapat\")]\n    public async Task<IActionResult> Kapat(int id) { await _service.KapatAsync(id); return Ok(); }\n}\n"
  ],
  [
    "Teminat.Api/Program.cs",
    "using Asp.Versioning;\nusing FluentValidation;\nusing Kurum.Framework;\nusing Microsoft.Data.Sqlite;\nusing Microsoft.EntityFrameworkCore;\nusing Teminat.Domain;\n\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddScoped<IstekLogFiltresi>();\nbuilder.Services.AddControllers(options => options.Filters.Add<IstekLogFiltresi>());\nbuilder.Services.AddApiVersioning(options => { options.DefaultApiVersion = new ApiVersion(1, 0); options.ApiVersionReader = new UrlSegmentApiVersionReader(); }).AddMvc();\nbuilder.Services.AddSingleton<KayitZamaniInterceptor>();\nbuilder.Services.AddSingleton(_ => { var connection = new SqliteConnection(\"Data Source=:memory:\"); connection.Open(); return connection; });\nbuilder.Services.AddDbContext<TeminatDbContext>((services, options) => options.UseSqlite(services.GetRequiredService<SqliteConnection>()).AddInterceptors(services.GetRequiredService<KayitZamaniInterceptor>()));\nbuilder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));\nbuilder.Services.AddScoped<IUnitOfWork, UnitOfWork>();\nbuilder.Services.AddScoped<ITeminatService, TeminatService>();\nbuilder.Services.AddScoped<IZararService, ZararService>();\nbuilder.Services.AddValidatorsFromAssembly(typeof(TeminatTalebiDogrulayici).Assembly);\nbuilder.Services.AddAutoMapper(typeof(GuvenceEslemeProfili).Assembly);\nif (builder.Configuration.GetValue<bool>(\"Inceleme:Ayrintili\"))\n    builder.Services.AddScoped<IIncelemeService, AyrintiliIncelemeService>();\nelse\n    builder.Services.AddScoped<IIncelemeService, HizliIncelemeService>();\nvar app = builder.Build();\nusing (var scope = app.Services.CreateScope())\n{\n    var db = scope.ServiceProvider.GetRequiredService<TeminatDbContext>();\n    await db.Database.EnsureCreatedAsync();\n    db.Teminatler.Add(new GuvenceTeminat { Id = 41, Durum = \"Acik\" });\n    db.Zararlar.Add(new ZararDosyasi { Id = 73, Durum = \"Acik\" });\n    await db.SaveChangesAsync();\n}\napp.MapControllers();\napp.Run();\n"
  ],
  [
    "Teminat.Api/Teminat.Api.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup>\n    <TargetFramework>net6.0</TargetFramework>\n    <Nullable>enable</Nullable>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <LangVersion>latest</LangVersion>\n  </PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Teminat.Domain/Teminat.Domain.csproj\" />\n    <PackageReference Include=\"Asp.Versioning.Mvc\" Version=\"7.1.0\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Teminat.Domain/Teminat.Domain.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup>\n    <TargetFramework>net6.0</TargetFramework>\n    <Nullable>enable</Nullable>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <LangVersion>latest</LangVersion>\n  </PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Kurum.Framework/Kurum.Framework.csproj\" />\n    <PackageReference Include=\"Microsoft.EntityFrameworkCore.Sqlite\" Version=\"6.0.36\" />\n    <PackageReference Include=\"FluentValidation.DependencyInjectionExtensions\" Version=\"11.11.0\" />\n    <PackageReference Include=\"AutoMapper.Extensions.Microsoft.DependencyInjection\" Version=\"12.0.1\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Teminat.Domain/TeminatIslemleri.cs",
    "using AutoMapper;\nusing FluentValidation;\nusing Microsoft.EntityFrameworkCore;\n\nnamespace Teminat.Domain;\n\npublic interface IRepository<T> where T : class\n{\n    Task<List<T>> ListeAsync();\n    Task<T> BulAsync(int id);\n    Task EkleAsync(T entity);\n}\npublic sealed class Repository<T> : IRepository<T> where T : class\n{\n    private readonly TeminatDbContext _db;\n    public Repository(TeminatDbContext db) => _db = db;\n    public Task<List<T>> ListeAsync() => _db.Set<T>().ToListAsync();\n    public async Task<T> BulAsync(int id) => await _db.Set<T>().FindAsync(id) ?? throw new KeyNotFoundException();\n    public async Task EkleAsync(T entity) { await _db.Set<T>().AddAsync(entity); }\n}\npublic interface IUnitOfWork { Task<int> SaveChangesAsync(); }\npublic sealed class UnitOfWork : IUnitOfWork\n{\n    private readonly TeminatDbContext _db;\n    public UnitOfWork(TeminatDbContext db) => _db = db;\n    public Task<int> SaveChangesAsync() => _db.SaveChangesAsync();\n}\npublic sealed class TeminatTalebiDogrulayici : AbstractValidator<TeminatTalebi>\n{\n    public TeminatTalebiDogrulayici() { RuleFor(x => x.Durum).NotEmpty().MaximumLength(24); }\n}\npublic sealed class GuvenceEslemeProfili : Profile\n{\n    public GuvenceEslemeProfili() { CreateMap<GuvenceTeminat, TeminatOzeti>(); }\n}\npublic interface ITeminatService\n{\n    Task<List<TeminatOzeti>> ListeAsync(string bolge);\n    Task<TeminatOzeti> DetayAsync(int id);\n    Task KaydetAsync(TeminatTalebi talep);\n    Task YenileAsync(int id);\n    Task IptalAsync(int id);\n}\npublic sealed class TeminatService : ITeminatService\n{\n    private readonly IRepository<GuvenceTeminat> _repository;\n    private readonly IUnitOfWork _unit;\n    private readonly IMapper _mapper;\n    private readonly IValidator<TeminatTalebi> _validator;\n    public TeminatService(IRepository<GuvenceTeminat> repository, IUnitOfWork unit, IMapper mapper, IValidator<TeminatTalebi> validator)\n    { _repository = repository; _unit = unit; _mapper = mapper; _validator = validator; }\n    public async Task<List<TeminatOzeti>> ListeAsync(string bolge)\n    { return _mapper.Map<List<TeminatOzeti>>((await _repository.ListeAsync()).Where(p => p.Risk.Bolge == bolge).ToList()); }\n    public async Task<TeminatOzeti> DetayAsync(int id)\n    { return _mapper.Map<TeminatOzeti>(await _repository.BulAsync(id)); }\n    public async Task KaydetAsync(TeminatTalebi talep)\n    {\n        await _validator.ValidateAndThrowAsync(talep);\n        await _repository.EkleAsync(new GuvenceTeminat { Durum = talep.Durum });\n        await _unit.SaveChangesAsync();\n    }\n    public async Task YenileAsync(int id)\n    { (await _repository.BulAsync(id)).Durum = \"Yenilendi\"; await _unit.SaveChangesAsync(); }\n    public async Task IptalAsync(int id)\n    { (await _repository.BulAsync(id)).Silindi = true; await _unit.SaveChangesAsync(); }\n}\npublic interface IZararService\n{\n    Task<List<ZararOzeti>> ListeAsync();\n    Task AcAsync(ZararTalebi talep);\n    Task KapatAsync(int id);\n}\npublic sealed class ZararService : IZararService\n{\n    private readonly IRepository<ZararDosyasi> _repository;\n    private readonly IUnitOfWork _unit;\n    public ZararService(IRepository<ZararDosyasi> repository, IUnitOfWork unit) { _repository = repository; _unit = unit; }\n    public async Task<List<ZararOzeti>> ListeAsync()\n    { return (await _repository.ListeAsync()).Select(x => new ZararOzeti(x.Id, x.Durum)).ToList(); }\n    public async Task AcAsync(ZararTalebi talep)\n    { await _repository.EkleAsync(new ZararDosyasi { Durum = talep.Durum }); await _unit.SaveChangesAsync(); }\n    public async Task KapatAsync(int id)\n    { (await _repository.BulAsync(id)).Durum = \"Kapali\"; await _unit.SaveChangesAsync(); }\n}\npublic interface IIncelemeService { Task InceleAsync(int id); }\npublic sealed class HizliIncelemeService : IIncelemeService\n{\n    private readonly ITeminatService _teminat;\n    public HizliIncelemeService(ITeminatService teminat) => _teminat = teminat;\n    public Task InceleAsync(int id) => _teminat.YenileAsync(id);\n}\npublic sealed class AyrintiliIncelemeService : IIncelemeService\n{\n    private readonly ITeminatService _teminat;\n    public AyrintiliIncelemeService(ITeminatService teminat) => _teminat = teminat;\n    public Task InceleAsync(int id) => _teminat.IptalAsync(id);\n}\n"
  ],
  [
    "Teminat.Domain/TeminatVerisi.cs",
    "using Kurum.Framework;\nusing Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Metadata.Builders;\n\nnamespace Teminat.Domain;\n\npublic sealed class GuvenceTeminat : IKayitZamani\n{\n    public int Id { get; set; }\n    public string Durum { get; set; } = \"Acik\";\n    public bool Silindi { get; set; }\n    public DateTime CreatedAt { get; set; }\n    public RiskAdresi Risk { get; set; } = new();\n}\npublic sealed class RiskAdresi { public string Bolge { get; set; } = \"IC\"; }\npublic sealed class ZararDosyasi : IKayitZamani\n{\n    public int Id { get; set; }\n    public string Durum { get; set; } = \"Acik\";\n    public DateTime CreatedAt { get; set; }\n}\npublic sealed record TeminatOzeti(int Id, string Durum);\npublic sealed record ZararOzeti(int Id, string Durum);\npublic sealed class TeminatTalebi { public string Durum { get; set; } = \"Acik\"; }\npublic sealed class ZararTalebi { public string Durum { get; set; } = \"Acik\"; }\npublic sealed class TeminatDbContext : KurumDbContext\n{\n    public TeminatDbContext(DbContextOptions<TeminatDbContext> options) : base(options) { }\n    public DbSet<GuvenceTeminat> Teminatler => Set<GuvenceTeminat>();\n    public DbSet<ZararDosyasi> Zararlar => Set<ZararDosyasi>();\n    protected override void OnModelCreating(ModelBuilder builder)\n    {\n        builder.ApplyConfigurationsFromAssembly(typeof(TeminatDbContext).Assembly);\n    }\n}\n// Alternate context is intentionally never registered or injected.\npublic sealed class TeminatArsivDbContext : KurumDbContext\n{\n    public TeminatArsivDbContext(DbContextOptions<TeminatArsivDbContext> options) : base(options) { }\n    public DbSet<GuvenceTeminat> EskiTeminatler => Set<GuvenceTeminat>();\n    protected override void OnModelCreating(ModelBuilder builder)\n    {\n        builder.Entity<GuvenceTeminat>().OwnsOne(p => p.Risk);\n        builder.Entity<GuvenceTeminat>().ToTable(\"SG_TEMINAT_ARSIV\");\n    }\n}\npublic sealed class TeminatEsleme : IEntityTypeConfiguration<GuvenceTeminat>\n{\n    public void Configure(EntityTypeBuilder<GuvenceTeminat> builder)\n    {\n        builder.ToTable(\"SG_TEMINAT\");\n        builder.HasKey(p => p.Id);\n        builder.HasQueryFilter(p => !p.Silindi);\n        builder.OwnsOne(p => p.Risk, owned => owned.Property(a => a.Bolge).HasColumnName(\"RISK_BOLGE\"));\n    }\n}\npublic sealed class ZararEsleme : IEntityTypeConfiguration<ZararDosyasi>\n{\n    public void Configure(EntityTypeBuilder<ZararDosyasi> builder)\n    {\n        builder.ToTable(\"SG_HASAR\");\n        builder.HasKey(p => p.Id);\n    }\n}\n"
  ],
  [
    "Teminat.Web/Clients/GuvenceClients.cs",
    "using System.Net.Http.Json;\nusing Microsoft.Extensions.Options;\nusing Teminat.Domain;\nusing Refit;\n\nnamespace Teminat.Web.Clients;\n\npublic sealed class TeminatApiOptions { public string BaseUrl { get; set; } = \"http://localhost:5181\"; }\npublic sealed class KorelasyonHandler : DelegatingHandler\n{\n    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)\n    {\n        request.Headers.TryAddWithoutValidation(\"X-Correlation-Id\", Guid.NewGuid().ToString(\"N\"));\n        return base.SendAsync(request, cancellationToken);\n    }\n}\npublic interface IBaseApi<T>\n{\n    [Get(\"/api/v1/teminatler/{id}\")]\n    Task<T> DetayAsync(int id);\n}\n[Headers(\"X-Channel: TeminatWeb\")]\npublic interface ITeminatApi : IBaseApi<TeminatOzeti>\n{\n    [Get(\"/api/v1/teminatler\")]\n    Task<List<TeminatOzeti>> ListeAsync([Query] string bolge);\n    [Post(\"/api/v1/teminatler\")]\n    Task KaydetAsync([Body] TeminatTalebi talep);\n    [Post(\"/api/v1/teminatler/{id}/yenile\")]\n    Task YenileAsync(int id);\n    [Post(\"/api/v1/teminatler/{id}/iptal\")]\n    Task IptalAsync(int id);\n    [Post(\"/api/v1/teminatler/{id}/incele\")]\n    Task InceleAsync(int id);\n}\n// Handwritten typed client: no URL transformation or hidden forwarding.\npublic sealed class ZararHttpClient\n{\n    private readonly HttpClient _http;\n    public ZararHttpClient(HttpClient http) => _http = http;\n    public async Task<List<ZararOzeti>> ListeAsync()\n    { return await _http.GetFromJsonAsync<List<ZararOzeti>>(\"/api/v1/zararlar\") ?? new(); }\n    public async Task AcAsync(ZararTalebi talep)\n    { using var response = await _http.PostAsJsonAsync(\"/api/v1/zararlar\", talep); response.EnsureSuccessStatusCode(); }\n    public async Task KapatAsync(int id)\n    { using var response = await _http.PostAsync($\"/api/v1/zararlar/{id}/kapat\", null); response.EnsureSuccessStatusCode(); }\n}\npublic interface IIncelemeAkisi { Task InceleAsync(int id); }\npublic sealed class CanliIncelemeAkisi : IIncelemeAkisi\n{\n    private readonly ITeminatApi _api;\n    public CanliIncelemeAkisi(ITeminatApi api) => _api = api;\n    public Task InceleAsync(int id) => _api.InceleAsync(id);\n}\npublic sealed class DenemeIncelemeAkisi : IIncelemeAkisi\n{\n    private readonly ITeminatApi _api;\n    public DenemeIncelemeAkisi(ITeminatApi api) => _api = api;\n    public Task InceleAsync(int id) => _api.YenileAsync(id);\n}\n"
  ],
  [
    "Teminat.Web/Controllers/TeminatEkraniController.cs",
    "using Kurum.Framework;\nusing Microsoft.AspNetCore.Mvc;\nusing Teminat.Domain;\nusing Teminat.Web.Clients;\n\nnamespace Teminat.Web.Controllers;\n\n[Route(\"teminatler\")]\npublic sealed class TeminatEkraniController : KurumController\n{\n    private readonly ITeminatApi _api;\n    private readonly IIncelemeAkisi _inceleme;\n    public TeminatEkraniController(ITeminatApi api, IIncelemeAkisi inceleme) { _api = api; _inceleme = inceleme; }\n    [HttpGet(\"\")]\n    public IActionResult Index() => View();\n    [HttpGet(\"liste\")]\n    public async Task<IActionResult> Liste() => Json(await _api.ListeAsync(\"IC\"));\n    [HttpGet(\"{id:int}\")]\n    public async Task<IActionResult> Detay(int id) => Json(await _api.DetayAsync(id));\n    [HttpGet(\"prim-ozet\")]\n    public IActionResult PrimOzet() => View();\n    [HttpPost(\"kaydet\")]\n    public async Task<IActionResult> Kaydet([FromForm] TeminatTalebi talep) { await _api.KaydetAsync(talep); return Ok(); }\n    [HttpPost(\"{id:int}/yenile\")]\n    public async Task<IActionResult> Yenile(int id) { await _api.YenileAsync(id); return Ok(); }\n    [HttpPost(\"{id:int}/iptal\")]\n    public async Task<IActionResult> Iptal(int id) { await _api.IptalAsync(id); return Ok(); }\n    [HttpPost(\"{id:int}/incele\")]\n    public async Task<IActionResult> Incele(int id) { await _inceleme.InceleAsync(id); return Ok(); }\n}\n[Route(\"zararlar\")]\npublic sealed class ZararEkraniController : KurumController\n{\n    private readonly ZararHttpClient _client;\n    public ZararEkraniController(ZararHttpClient client) => _client = client;\n    [HttpGet(\"liste\")]\n    public async Task<IActionResult> Liste() => Json(await _client.ListeAsync());\n    [HttpPost(\"ac\")]\n    public async Task<IActionResult> Ac([FromForm] ZararTalebi talep) { await _client.AcAsync(talep); return Ok(); }\n    [HttpPost(\"{id:int}/kapat\")]\n    public async Task<IActionResult> Kapat(int id) { await _client.KapatAsync(id); return Ok(); }\n}\n"
  ],
  [
    "Teminat.Web/Program.cs",
    "using Kurum.Framework;\nusing Microsoft.Extensions.Options;\nusing Teminat.Web.Clients;\nusing Teminat.Web.Services;\nusing Refit;\n\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddScoped<IstekLogFiltresi>();\nbuilder.Services.AddControllersWithViews(options => options.Filters.Add<IstekLogFiltresi>());\nbuilder.Services.Configure<TeminatApiOptions>(options => options.BaseUrl = builder.Configuration[\"TeminatApi:BaseUrl\"] ?? \"http://localhost:5181\");\nbuilder.Services.AddTransient<KorelasyonHandler>();\nbuilder.Services.AddRefitClient<ITeminatApi>()\n    .ConfigureHttpClient((services, client) => client.BaseAddress = new Uri(services.GetRequiredService<IOptions<TeminatApiOptions>>().Value.BaseUrl))\n    .AddHttpMessageHandler<KorelasyonHandler>();\nbuilder.Services.AddHttpClient<ZararHttpClient>((services, client) => client.BaseAddress = new Uri(services.GetRequiredService<IOptions<TeminatApiOptions>>().Value.BaseUrl));\nbuilder.Services.AddScoped<KurumEtiketiService>();\nbuilder.Services.AddScoped<PrimOzetiService>();\nif (builder.Environment.IsDevelopment())\n    builder.Services.AddScoped<IIncelemeAkisi, DenemeIncelemeAkisi>();\nelse\n    builder.Services.AddScoped<IIncelemeAkisi, CanliIncelemeAkisi>();\nvar app = builder.Build();\napp.UseStaticFiles();\napp.MapControllers();\napp.Run();\n"
  ],
  [
    "Teminat.Web/Services/SunumServices.cs",
    "using Teminat.Domain;\nusing Teminat.Web.Clients;\nusing Microsoft.AspNetCore.Mvc;\n\nnamespace Teminat.Web.Services;\n\npublic sealed class KurumEtiketiService\n{\n    public string Oku() => \"Guvence islemleri\";\n}\npublic sealed class PrimOzetiService\n{\n    private readonly ITeminatApi _api;\n    public PrimOzetiService(ITeminatApi api) => _api = api;\n    public Task<List<TeminatOzeti>> OkuAsync() => _api.ListeAsync(\"IC\");\n}\npublic sealed class PrimKutusuViewComponent : ViewComponent\n{\n    private readonly PrimOzetiService _service;\n    public PrimKutusuViewComponent(PrimOzetiService service) => _service = service;\n    public async Task<IViewComponentResult> InvokeAsync() => View(await _service.OkuAsync());\n}\n"
  ],
  [
    "Teminat.Web/Teminat.Web.csproj",
    "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup>\n    <TargetFramework>net6.0</TargetFramework>\n    <Nullable>enable</Nullable>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <LangVersion>latest</LangVersion>\n  </PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include=\"../Teminat.Domain/Teminat.Domain.csproj\" />\n    <PackageReference Include=\"Refit.HttpClientFactory\" Version=\"7.2.1\" />\n  </ItemGroup>\n</Project>\n"
  ],
  [
    "Teminat.Web/Views/Shared/Components/PrimKutusu/Default.cshtml",
    "@model List<TeminatOzeti>\n<p>Acik teminat adedi: @Model.Count</p>\n"
  ],
  [
    "Teminat.Web/Views/TeminatEkrani/Index.cshtml",
    "@inject Teminat.Web.Services.KurumEtiketiService Etiket\n<!doctype html><html lang=\"tr\"><head><meta charset=\"utf-8\" /><title>Teminat</title></head><body>\n<h1>@Etiket.Oku()</h1>\n<button id=\"filtre-ac\" type=\"button\">Filtre</button>\n<button id=\"zarar-sekme\" type=\"button\">Zarar sekmesi</button>\n<section id=\"filtre-panel\" hidden>Bolge: IC</section><section id=\"zarar-panel\" hidden>Zararlar</section>\n<button id=\"teminat-liste\" type=\"button\">Teminatleri getir</button>\n<button id=\"teminat-detay\" type=\"button\" data-id=\"41\">Teminat 41</button>\n<button id=\"zarar-liste\" type=\"button\">Zararlari getir</button>\n<button id=\"prim-ozet\" type=\"button\">Prim ozeti</button>\n<button id=\"teminat-kaydet\" type=\"button\">Teminat olustur</button>\n<form asp-controller=\"TeminatEkrani\" asp-action=\"Yenile\" asp-route-id=\"41\" method=\"post\">\n    <button id=\"teminat-yenile\" type=\"submit\">Teminatyi yenile</button>\n</form>\n<button id=\"teminat-iptal\" type=\"button\">Teminatyi iptal et</button>\n<form id=\"zarar-bilgisi\"><input name=\"Durum\" value=\"Acik\" /></form>\n<button id=\"zarar-ac\" type=\"button\">Zarar ac</button>\n<partial name=\"_ZararSatiri\" />\n<button id=\"kosullu\" type=\"button\">Incele</button>\n<script src=\"/_content/Kurum.Gorsel/jquery.min.js\"></script>\n<script src=\"/js/teminat.js\"></script>\n</body></html>\n"
  ],
  [
    "Teminat.Web/Views/TeminatEkrani/PrimOzet.cshtml",
    "<vc:prim-kutusu></vc:prim-kutusu>\n"
  ],
  [
    "Teminat.Web/Views/TeminatEkrani/_ZararSatiri.cshtml",
    "<button id=\"zarar-kapat\" type=\"button\" data-id=\"73\">Zarar dosyasini kapat</button>\n"
  ],
  [
    "Teminat.Web/Views/_ViewImports.cshtml",
    "@using Teminat.Domain\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Teminat.Web\n"
  ],
  [
    "Teminat.Web/wwwroot/js/teminat.js",
    "$('#filtre-ac').on('click', function () { $('#filtre-panel').prop('hidden', false); });\n$('#zarar-sekme').on('click', function () { $('#zarar-panel').prop('hidden', false); });\n$(document).on('click', '#teminat-liste', function () { window.location.href = '/teminatler/liste'; });\n$(document).on('click', '#teminat-detay', function () { window.location.href = '/teminatler/' + $(this).data('id'); });\n$('#zarar-liste').on('click', function () { window.location.href = '/zararlar/liste'; });\n$('#prim-ozet').on('click', function () { window.location.href = '/teminatler/prim-ozet'; });\n$(document).on('click', '#teminat-kaydet', function () { $.ajax({ url: '/teminatler/kaydet', method: 'POST', data: { Durum: 'Acik' } }); });\n$('#teminat-iptal').on('click', function () { $.post('/teminatler/41/iptal'); });\n$('#zarar-ac').on('click', function () { fetch('/zararlar/ac', { method: 'POST', body: new FormData(document.querySelector('#zarar-bilgisi')) }); });\n$(document).on('click', '#zarar-kapat', function () { $.ajax({ url: '/zararlar/' + $(this).data('id') + '/kapat', method: 'POST' }); });\n$('#kosullu').on('click', function () { $.ajax({ url: '/teminatler/41/incele', method: 'POST' }); });\n"
  ]
]);
export const cases70 = [
  {
    "id": "R68-K1",
    "page": "/teminatler",
    "selector": "#filtre-ac",
    "interaction": "click"
  },
  {
    "id": "R68-K2",
    "page": "/teminatler",
    "selector": "#zarar-sekme",
    "interaction": "click"
  },
  {
    "id": "R68-K3",
    "page": "/teminatler",
    "selector": "#teminat-liste",
    "interaction": "click"
  },
  {
    "id": "R68-K4",
    "page": "/teminatler",
    "selector": "#teminat-detay",
    "interaction": "click"
  },
  {
    "id": "R68-K5",
    "page": "/teminatler",
    "selector": "#zarar-liste",
    "interaction": "click"
  },
  {
    "id": "R68-K6",
    "page": "/teminatler",
    "selector": "#prim-ozet",
    "interaction": "click"
  },
  {
    "id": "R68-K7",
    "page": "/teminatler",
    "selector": "#teminat-kaydet",
    "interaction": "click"
  },
  {
    "id": "R68-K8",
    "page": "/teminatler",
    "selector": "#teminat-yenile",
    "interaction": "click"
  },
  {
    "id": "R68-K9",
    "page": "/teminatler",
    "selector": "#teminat-iptal",
    "interaction": "click"
  },
  {
    "id": "R68-K10",
    "page": "/teminatler",
    "selector": "#zarar-ac",
    "interaction": "click"
  },
  {
    "id": "R68-K11",
    "page": "/teminatler",
    "selector": "#zarar-kapat",
    "interaction": "click"
  },
  {
    "id": "R68-K12",
    "page": "/teminatler",
    "selector": "#kosullu",
    "interaction": "click"
  }
];
