export function diPartialFixture(tfm = 'net8.0') {
  const project = packages => `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${packages.map(([p, v]) => `<PackageReference Include="${p}" Version="${v}"/>`).join('')}</ItemGroup></Project>`;
  return new Map([
    ['Api/Api.csproj', project([
      ['AutoMapper.Extensions.Microsoft.DependencyInjection', '12.0.1'],
      ['FluentValidation.DependencyInjectionExtensions', '11.9.0'],
      ['Asp.Versioning.Mvc', '8.1.0'],
      ['Microsoft.EntityFrameworkCore.Sqlite', '8.0.8'],
    ])],
    ['Api/Program.cs', `using Api;
using Asp.Versioning;
using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<IHesapServisi, HesapServisi>();
builder.Services.AddScoped<IHesapRepository, HesapRepository>();
builder.Services.AddAutoMapper(cfg => { }, typeof(Program));
builder.Services.AddValidatorsFromAssembly(typeof(Program).Assembly);
builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); o.AssumeDefaultVersionWhenUnspecified = true; });
builder.Services.AddDbContext<KurumDb>(o => o.UseSqlite("Data Source=synthetic.db"));
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/ReadController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Api;
[ApiController] [Route("api/read")] public class ReadController : ControllerBase {
  private readonly IHesapServisi _service;
  public ReadController(IHesapServisi service) { _service = service; }
  [HttpGet] public IActionResult Read() => Ok(_service.Read());
}
public interface IHesapServisi { int Read(); }
public class HesapServisi : IHesapServisi {
  private readonly IHesapRepository _repo;
  public HesapServisi(IHesapRepository repo) { _repo = repo; }
  public int Read() => _repo.Read();
}
public interface IHesapRepository { int Read(); }
public class HesapRepository : IHesapRepository { public int Read() => 1; }`],
    ['Api/KurumDb.cs', `using Microsoft.EntityFrameworkCore;
namespace Api;
public class KurumDb : DbContext {
  public KurumDb(DbContextOptions<KurumDb> options) : base(options) {}
}`],
    ['Web/Web.csproj', project([['Refit.HttpClientFactory', '7.2.22']])],
    ['Web/Program.cs', `using Web;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<IHesapServisi, HesapServisi>();
builder.Services.AddRefitClient<IPoliceApi>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Web/ReadController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web;
[ApiController] [Route("web/read")] public class ReadController : ControllerBase {
  private readonly IHesapServisi _service;
  public ReadController(IHesapServisi service) { _service = service; }
  [HttpGet] public IActionResult Read() => Ok(_service.Read());
}
public interface IHesapServisi { int Read(); }
public class HesapServisi : IHesapServisi { public int Read() => 1; }
public interface IPoliceApi { int Read(); }`],
  ]);
}
export const apiInput = { id: 'R48-api', page: '/api/read', selector: 'GET /api/read', interaction: 'http' };
export const webInput = { id: 'R48-web', page: '/web/read', selector: 'GET /web/read', interaction: 'http' };

export function enterpriseDiPartialFixture(tfm = 'net8.0', { contextDependency = false } = {}) {
  const s = diPartialFixture(tfm);
  s.set('Api/Api.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup></Project>`);
  s.set('Domain/Domain.csproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="12.0.1"/><PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="11.9.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="8.0.8"/></ItemGroup></Project>`);
  const controller = s.get('Api/ReadController.cs');
  s.set('Api/ReadController.cs', 'using Domain;\n' + controller.slice(0, controller.indexOf('public interface IHesapServisi')));
  s.set('Domain/HesapServisi.cs', 'namespace Domain;\n' + controller.slice(controller.indexOf('public interface IHesapServisi')).replace('public class HesapRepository : IHesapRepository { public int Read() => 1; }', `public class HesapRepository : IHesapRepository { ${contextDependency ? 'private readonly KurumDb _db; public HesapRepository(KurumDb db) { _db = db; }' : ''} public int Read() => 1; }`));
  s.delete('Api/KurumDb.cs');
  s.set('Domain/KurumDb.cs', `using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using FluentValidation;
using AutoMapper;
namespace Domain;
public class KurumDb : DbContext { public KurumDb(DbContextOptions<KurumDb> options) : base(options) {} }
public class KayitZamaniInterceptor : SaveChangesInterceptor {}
public class OptionalValidator : AbstractValidator<object> {}
public class OptionalProfile : Profile {}`);
  s.set('Api/Program.cs', `using Domain;
using Asp.Versioning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Data.Sqlite;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<IHesapServisi, HesapServisi>();
builder.Services.AddScoped<IHesapRepository, HesapRepository>();
builder.Services.AddAutoMapper(typeof(HesapServisi));
builder.Services.AddValidatorsFromAssembly(typeof(HesapServisi).Assembly);
builder.Services.AddApiVersioning(options => { options.DefaultApiVersion = new ApiVersion(1, 0); options.ApiVersionReader = new UrlSegmentApiVersionReader(); }).AddMvc();
builder.Services.AddSingleton(_ => { var connection = new SqliteConnection("Data Source=:memory:"); connection.Open(); return connection; });
builder.Services.AddDbContext<KurumDb>((services, options) => options.UseSqlite(services.GetRequiredService<SqliteConnection>()).AddInterceptors(services.GetRequiredService<KayitZamaniInterceptor>()));
if (builder.Environment.IsDevelopment()) builder.Services.AddScoped<IIncelemeService, IncelemeA>(); else builder.Services.AddScoped<IIncelemeService, IncelemeB>();
var app = builder.Build(); app.MapControllers(); app.Run();`);
  s.set('Domain/Inceleme.cs', 'namespace Domain; public interface IIncelemeService { int Read(); } public class IncelemeA : IIncelemeService { public int Read() => 1; } public class IncelemeB : IIncelemeService { public int Read() => 2; }');
  s.set('Api/IncelemeController.cs', `using Domain; using Microsoft.AspNetCore.Mvc;
namespace Api;
[ApiController] [Route("api/investigate")] public class IncelemeController : ControllerBase {
 private readonly IIncelemeService _service;
 public IncelemeController(IIncelemeService service) { _service = service; }
 [HttpGet] public IActionResult Read() => Ok(_service.Read());
}`);
  return s;
}
