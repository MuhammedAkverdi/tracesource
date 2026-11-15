// Literal reproduction of the FIX2 brief; no package binaries are supplied.
export function enterpriseFixture() {
  return new Map([
    ['Ornek.Api/Ornek.Api.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>12.0</LangVersion></PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="../Ornek.Core/Ornek.Core.csproj" />
    <PackageReference Include="Asp.Versioning.Mvc" Version="6.4.1" />
  </ItemGroup>
</Project>`],
    ['Ornek.Api/Program.cs', `using Ornek.Core;
using Asp.Versioning;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); o.ApiVersionReader = new UrlSegmentApiVersionReader(); }).AddMvc();
builder.Services.AddOrnekCore();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Ornek.Core/Ornek.Core.csproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>
<PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="8.0.0" />
<PackageReference Include="Microsoft.Extensions.Configuration.Abstractions" Version="8.0.0" />
<PackageReference Include="MediatR" Version="12.2.0" />
<PackageReference Include="AutoMapper" Version="12.0.1" />
<PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="11.7.1" />
<PackageReference Include="Dapper" Version="2.1.35" />
<PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.5" />
</ItemGroup></Project>`],
    ['Ornek.Core/Registration.cs', `using AutoMapper;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
namespace Ornek.Core;
public static class Registration
{
    public static IServiceCollection AddOrnekCore(this IServiceCollection services)
    {
        services.AddDbContext<KalemDbContext>(o => o.UseSqlite("Data Source=:memory:"));
        services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
        services.AddScoped<IUnitOfWork, UnitOfWork>();
        services.AddScoped<KalemRepository>();
        services.AddScoped<KalemService>();
        services.AddMediatR(c => c.RegisterServicesFromAssemblyContaining<BrowseQuery>());
        services.AddSingleton<IMapper>(new MapperConfiguration(c => c.AddProfile<KalemProfile>()).CreateMapper());
        services.AddValidatorsFromAssemblyContaining<SaveValidator>();
        services.AddKeyedScoped<IApproval, ManualApproval>("manual");
        services.AddScoped<ProcedureService>();


        return services;
    }
}`],
    ['Ornek.Core/Domain.cs', `using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
using MediatR;
using AutoMapper;
using FluentValidation;
namespace Ornek.Core;
[Table("kalemler")] public class KalemDto { public int Id { get; set; } }
public class KalemDbContext : DbContext { public KalemDbContext(DbContextOptions<KalemDbContext> options):base(options) {} public DbSet<KalemDto> Kalemler { get; set; } }
public interface IRepository<T> where T:class { Task<T?> GetByIdAsync(int id); }
public class Repository<T> : IRepository<T> where T:class { private readonly KalemDbContext _db; public Repository(KalemDbContext db) { _db=db; } public Task<T?> GetByIdAsync(int id) => _db.Set<T>().FindAsync(id).AsTask(); }
public interface IUnitOfWork { Task<int> SaveAsync(); }
public class UnitOfWork : IUnitOfWork { private readonly KalemDbContext _db; public UnitOfWork(KalemDbContext db) { _db=db; } public Task<int> SaveAsync() => _db.SaveChangesAsync(); }
public class KalemRepository { private readonly KalemDbContext _db; public KalemRepository(KalemDbContext db) { _db=db; } public Task<List<KalemDto>> BrowseAsync() => _db.Kalemler.ToListAsync(); }
public class KalemService { private readonly KalemRepository _repo; public KalemService(KalemRepository repo) { _repo=repo; } public Task<List<KalemDto>> BrowseAsync() => _repo.BrowseAsync(); }
public class BrowseQuery : IRequest<List<KalemDto>> {}
public class BrowseHandler : IRequestHandler<BrowseQuery, List<KalemDto>> { private readonly KalemRepository _repo; public BrowseHandler(KalemRepository repo) { _repo=repo; } public Task<List<KalemDto>> Handle(BrowseQuery request, CancellationToken ct) => _repo.BrowseAsync(); }
public class KalemProfile : Profile {}
public class SaveRequest {}
public class SaveValidator : AbstractValidator<SaveRequest> {}
public interface IApproval {} public class ManualApproval : IApproval {}
public class ProcedureService {}`],
    ['Ornek.Api/KalemlerController.cs', `using Microsoft.AspNetCore.Mvc;
using MediatR;
using Ornek.Core;
namespace Ornek.Api;
[Route("api/v1/Kalemler")] public class KalemlerController : ControllerBase { private readonly IMediator _mediator; public KalemlerController(IMediator mediator) { _mediator=mediator; } [HttpGet] public async Task<IActionResult> Browse() { var command = new BrowseQuery {}; var result = await _mediator.Send(command); return Ok(result); } }`],
    ['Ornek.Web/Ornek.Web.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../Ornek.Core/Ornek.Core.csproj" /><PackageReference Include="Refit.HttpClientFactory" Version="7.0.0" /><PackageReference Include="Asp.Versioning.Mvc" Version="6.4.1" /></ItemGroup></Project>`],
    ['Ornek.Web/Program.cs', `using Ornek.Web.Clients;
using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddTransient<PortalHeaderHandler>();
builder.Services.AddScoped<KalemGateway>();
builder.Services.AddRefitClient<IKalemApi>().ConfigureHttpClient(c =>
    c.BaseAddress = new Uri(builder.Configuration["KalemApi:BaseUrl"] ?? "https://kalem-api.invalid"))
    .AddHttpMessageHandler<PortalHeaderHandler>();

var app = builder.Build();
app.UseStaticFiles();
app.UseRouting();
app.MapControllers();

app.Run();`],
    ['Ornek.Web/Clients/PortalHeaderHandler.cs', `namespace Ornek.Web.Clients;
public class PortalHeaderHandler : DelegatingHandler { protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) { request.Headers.TryAddWithoutValidation("X-Ch", "office"); return await base.SendAsync(request, ct); } }`],
    ['Ornek.Web/Clients/KalemGateway.cs', `using Refit;
using Ornek.Core;
namespace Ornek.Web.Clients;
public interface IKalemApi { [Get("/api/v1/Kalemler")] Task<List<KalemDto>> BrowseAsync(CancellationToken ct); }
public class KalemGateway { private readonly IKalemApi _api; public KalemGateway(IKalemApi api) { _api=api; } public async Task<List<KalemDto>> BrowseAsync(CancellationToken ct) { return await _api.BrowseAsync(ct); } }`],
    ['Ornek.Web/DeskController.cs', `using Microsoft.AspNetCore.Mvc;
using Ornek.Web.Clients;
namespace Ornek.Web;
[Route("desk")] public class DeskController : Controller { private readonly KalemGateway _gateway; public DeskController(KalemGateway gateway) { _gateway=gateway; } [HttpGet] public IActionResult Index() => View(); [HttpGet("browse")] public async Task<IActionResult> Browse(CancellationToken ct) => Json(await _gateway.BrowseAsync(ct)); }`],
    ['Ornek.Web/Views/Desk/Index.cshtml', '<button id="browse" onclick="fetch(\'/desk/browse\')">Browse</button>'],
  ]);
}
