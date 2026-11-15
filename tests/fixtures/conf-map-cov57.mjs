export function packageFixture(tfm = 'net8.0', version = '8.0.11') {
  return new Map([
    ['Domain/Domain.csproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="${version}"/><PackageReference Include="FluentValidation" Version="11.11.0"/></ItemGroup></Project>`],
    ['Domain/Data.cs', `using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Domain;
public class Record { public int Id {get;set;} }
public class KurumDbContext : DbContext {
 public DbSet<Record> Records {get;set;}
 protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfiguration(new RecordConfiguration()); }
}
public class RecordConfiguration : IEntityTypeConfiguration<Record> {
 public void Configure(EntityTypeBuilder<Record> b) { b.ToTable("records"); }
}
public interface IRepository<T> where T:class { Task<List<T>> Read(); }
public class Repository<T> : IRepository<T> where T:class {
 private readonly KurumDbContext _db;
 public Repository(KurumDbContext db) { _db=db; }
 public Task<List<T>> Read() => _db.Set<T>().ToListAsync();
}
public class UnitOfWork {
 private readonly KurumDbContext _db;
 public UnitOfWork(KurumDbContext db) { _db=db; }
 public Task<int> Save() => _db.SaveChangesAsync();
}
public class ReadService {
 private readonly IRepository<Record> _repo;
 public ReadService(IRepository<Record> repo) { _repo=repo; }
 public Task<List<Record>> Read() => _repo.Read();
}
public class Validator : FluentValidation.AbstractValidator<Record> { }
public class Unrelated { public int Read() => 1; }`],
    ['Api/Api.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../Domain/Domain.csproj"/></ItemGroup></Project>`],
    ['Api/Program.cs', `using Domain; using Microsoft.EntityFrameworkCore;
var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers();
builder.Services.AddDbContext<KurumDbContext>(); builder.Services.AddScoped<ReadService>();
builder.Services.AddScoped(typeof(IRepository<>),typeof(Repository<>));
var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/ReadController.cs', `using Domain; using Microsoft.AspNetCore.Mvc;
namespace Api;
[ApiController][Route("api/read")] public class ReadController : ControllerBase {
 private readonly ReadService _service;
 public ReadController(ReadService service) { _service=service; }
 [HttpGet] public async Task<IActionResult> Read() => Ok(await _service.Read());
}`],
  ]);
}
export const packageInput = {id:'R49',page:'/api/read',selector:'GET /api/read',interaction:'http'};

export const efContract = `using System; using System.Collections.Generic; using System.Threading.Tasks;
namespace Microsoft.EntityFrameworkCore {
 public class DbContext {
  public DbSet<TEntity> Set<TEntity>() where TEntity:class => throw new Exception("DO_NOT_EXECUTE");
  public Task<int> SaveChangesAsync() => throw new Exception("DO_NOT_EXECUTE");
  protected virtual void OnModelCreating(ModelBuilder b) { throw new Exception("DO_NOT_EXECUTE"); }
 }
 public class DbSet<TEntity> : List<TEntity> where TEntity:class { }
 public interface IEntityTypeConfiguration<TEntity> where TEntity:class { void Configure(Metadata.Builders.EntityTypeBuilder<TEntity> builder); }
 public class ModelBuilder { public ModelBuilder ApplyConfiguration<TEntity>(IEntityTypeConfiguration<TEntity> c) where TEntity:class => throw new Exception("DO_NOT_EXECUTE"); }
 public static class EntityFrameworkQueryableExtensions {
  public static Task<List<TEntity>> ToListAsync<TEntity>(this IEnumerable<TEntity> q) => throw new Exception("DO_NOT_EXECUTE");
 }
 public static class RelationalEntityTypeBuilderExtensions {
  public static Metadata.Builders.EntityTypeBuilder<TEntity> ToTable<TEntity>(this Metadata.Builders.EntityTypeBuilder<TEntity> b,string name) where TEntity:class => throw new Exception("DO_NOT_EXECUTE");
 }
}
namespace Microsoft.EntityFrameworkCore.Metadata.Builders { public class EntityTypeBuilder<TEntity> where TEntity:class {} }
namespace Microsoft.Extensions.DependencyInjection { public static class EntityFrameworkServiceCollectionExtensions {
 public static IServiceCollection AddDbContext<T>(this IServiceCollection services) where T:Microsoft.EntityFrameworkCore.DbContext => throw new Exception("DO_NOT_EXECUTE");
} }`;
