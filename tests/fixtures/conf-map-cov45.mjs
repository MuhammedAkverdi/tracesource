import { fixture as webFixture, input } from './conf-map-cov44.mjs';
export { input };
export function fixture() {
  const s = webFixture();
  s.set('Api/Api.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../Core/Core.csproj"/><PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/><PackageReference Include="MediatR" Version="12.2.0"/></ItemGroup></Project>`);
  s.set('Core/Core.csproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8"/><PackageReference Include="MediatR" Version="12.2.0"/><PackageReference Include="AutoMapper" Version="13.0.1"/><PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="11.9.0"/></ItemGroup></Project>`);
  s.set('Api/Program.cs', `using Microsoft.Extensions.DependencyInjection; using Asp.Versioning;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); o.AssumeDefaultVersionWhenUnspecified = true; }).AddMvc();
builder.Services.AddXCore();
var app = builder.Build(); app.MapControllers();`);
  s.set('Core/Registration.cs', `using Microsoft.Extensions.DependencyInjection; using Microsoft.EntityFrameworkCore; using MediatR; using AutoMapper; using FluentValidation;
public static class Registration {
 public static IServiceCollection AddXCore(this IServiceCollection services) {
  services.AddDbContext<XDbContext>(o => o.UseSqlServer("synthetic"));
  services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
  services.AddScoped<IUnitOfWork, UnitOfWork>();
  services.AddScoped<XRepository>();
  services.AddScoped<XService>();
  services.AddMediatR(c => c.RegisterServicesFromAssembly(typeof(Registration).Assembly));
  services.AddSingleton<IMapper>(new Mapper(new MapperConfiguration(c => c.AddProfile<XProfile>())));
  services.AddValidatorsFromAssemblyContaining<CreateValidator>();
  services.AddKeyedScoped<IApproval, ManualApproval>("manual");
  return services;
 }
}`);
  s.set('Core/Domain.cs', `using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema; using MediatR; using AutoMapper; using FluentValidation;
[Table("items")] public class Item { public int Id { get; set; } }
public class XDbContext : DbContext { public XDbContext(DbContextOptions<XDbContext> options):base(options) {} public DbSet<Item> Items { get; set; } }
public interface IRepository<T> where T:class { Task<T?> GetByIdAsync(int id); }
public class Repository<T> : IRepository<T> where T:class { private readonly XDbContext _db; public Repository(XDbContext db) { _db=db; } public Task<T?> GetByIdAsync(int id) => _db.Set<T>().FindAsync(id).AsTask(); }
public interface IUnitOfWork { Task<int> SaveAsync(); }
public class UnitOfWork : IUnitOfWork { private readonly XDbContext _db; public UnitOfWork(XDbContext db) { _db=db; } public Task<int> SaveAsync() => _db.SaveChangesAsync(); }
public class XRepository { private readonly XDbContext _db; public XRepository(XDbContext db) { _db=db; } public Task<Item> ReadAsync() => _db.Items.FirstOrDefaultAsync(); }
public class XService { private readonly XRepository _repo; public XService(XRepository repo) { _repo=repo; } public Task<Item> ReadAsync() => _repo.ReadAsync(); }
public class ReadItems : IRequest<Item> {}
public class ReadItemsHandler : IRequestHandler<ReadItems, Item> { private readonly XRepository _repo; public ReadItemsHandler(XRepository repo) { _repo=repo; } public Task<Item> Handle(ReadItems request, CancellationToken ct) => _repo.ReadAsync(); }
public class XProfile : Profile {}
public class CreateValidator : AbstractValidator<Item> {}
public interface IApproval {} public class ManualApproval : IApproval {}
`);
  s.set('Api/ProbeController.cs', `using Microsoft.AspNetCore.Mvc; using MediatR;
[Route("api/probe")] public class ProbeController : ControllerBase { private readonly IMediator _mediator; public ProbeController(IMediator mediator) { _mediator=mediator; } [HttpGet] public async Task<IActionResult> Read() { var command = new ReadItems {}; var result = await _mediator.Send(command); return Ok(result); } }
`);
  return s;
}
