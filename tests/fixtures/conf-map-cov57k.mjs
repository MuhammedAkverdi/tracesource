import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// Copy only the explicitly assigned public package inventory. Never restore or
// write into the real cache; the source tree below is entirely synthetic.
export const packageInventory = Object.freeze([
  ['microsoft.entityframeworkcore','9.0.9'], ['microsoft.entityframeworkcore.abstractions','9.0.9'],
  ['microsoft.entityframeworkcore.relational','9.0.9'], ['microsoft.entityframeworkcore.sqlserver','9.0.9'],
  ['microsoft.entityframeworkcore.inmemory','9.0.9'], ['fluentvalidation','11.5.1'],
  ['fluentvalidation.dependencyinjectionextensions','11.5.1'], ['automapper','14.0.0'],
  ['refit','8.0.0'], ['refit.httpclientfactory','8.0.0'],
]);
export function copyPackageInventory(destination, source = join(process.env.USERPROFILE || process.env.HOME,'.nuget','packages')) {
  mkdirSync(destination,{recursive:true});
  const records=[];
  for (const [id,version] of packageInventory) {
    const from=join(source,id,version);
    if (!existsSync(from)) throw new Error('R49K_LOCAL_PACKAGE_REQUIRED:'+id+'/'+version);
    cpSync(from,join(destination,id,version),{recursive:true,errorOnExist:true,force:false});
    const nuspec=readFileSync(join(from,id+'.nuspec'));
    records.push({id,version,nuspecSha256:createHash('sha256').update(nuspec).digest('hex')});
  }
  return records;
}
export function missingParentFixture(tfm='net6.0') {
  const ef={'net6.0':'6.0.36','net7.0':'7.0.20','net8.0':'8.0.11'}[tfm];
  const project=(sdk,refs)=>`<Project Sdk="${sdk}"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><LangVersion>latest</LangVersion><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${refs}</ItemGroup></Project>`;
  return new Map([
    ['Kurum.Framework/Kurum.Framework.csproj',project('Microsoft.NET.Sdk','')],
    ['Kurum.Framework/Marker.cs','namespace Kurum.Framework; public class Marker {}'],
    ['Domain/Domain.csproj',project('Microsoft.NET.Sdk',`<ProjectReference Include="../Kurum.Framework/Kurum.Framework.csproj"/><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="${ef}"/><PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="11.11.0"/><PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="12.0.1"/>`)],
    ['Domain/Services.cs',`using AutoMapper; using FluentValidation; using Microsoft.EntityFrameworkCore;
namespace Kurum.Domain;
public interface IRepository<T> where T:class { Task<List<T>> ListeAsync(); Task<T> BulAsync(int id); Task EkleAsync(T entity); }
public sealed class Repository<T> : IRepository<T> where T:class {
 private readonly KurumDbContext _db; public Repository(KurumDbContext db) => _db=db;
 public Task<List<T>> ListeAsync() => _db.Set<T>().ToListAsync();
 public async Task<T> BulAsync(int id) => await _db.Set<T>().FindAsync(id) ?? throw new KeyNotFoundException();
 public async Task EkleAsync(T entity) { await _db.Set<T>().AddAsync(entity); }
}
public interface IUnitOfWork { Task<int> SaveChangesAsync(); }
public sealed class UnitOfWork : IUnitOfWork { private readonly KurumDbContext _db; public UnitOfWork(KurumDbContext db) => _db=db; public Task<int> SaveChangesAsync() => _db.SaveChangesAsync(); }
public sealed class TalepDogrulayici : AbstractValidator<Talep> { public TalepDogrulayici() { RuleFor(x=>x.Durum).NotEmpty().MaximumLength(24); } }
public sealed class EslemeProfili : Profile { public EslemeProfili() { CreateMap<Kayit,KayitOzeti>(); } }
public interface IKayitService { Task<List<KayitOzeti>> ListeAsync(string bolge); Task KaydetAsync(Talep t); }
public sealed class KayitService : IKayitService {
 private readonly IRepository<Kayit> _repository; private readonly IUnitOfWork _unit; private readonly IMapper _mapper; private readonly IValidator<Talep> _validator;
 public KayitService(IRepository<Kayit> repository,IUnitOfWork unit,IMapper mapper,IValidator<Talep> validator) { _repository=repository; _unit=unit; _mapper=mapper; _validator=validator; }
 public async Task<List<KayitOzeti>> ListeAsync(string bolge) => _mapper.Map<List<KayitOzeti>>((await _repository.ListeAsync()).Where(p=>p.Risk.Bolge==bolge).ToList());
 public async Task KaydetAsync(Talep t) { await _validator.ValidateAndThrowAsync(t); await _repository.EkleAsync(new Kayit { Durum=t.Durum }); await _unit.SaveChangesAsync(); }
}`],
    ['Domain/Data.cs',`using Microsoft.EntityFrameworkCore; using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Kurum.Domain;
public class Risk { public string Bolge {get;set;} }
public class Talep { public string Durum {get;set;} }
public class KayitOzeti { public string Durum {get;set;} }
public class Kayit { public int Id {get;set;} public string Durum {get;set;} public Risk Risk {get;set;} }
public sealed class KurumDbContext : DbContext {
 public DbSet<Kayit> Kayitlar {get;set;}
 protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfigurationsFromAssembly(typeof(KurumDbContext).Assembly); }
}
public sealed class KayitConfig : IEntityTypeConfiguration<Kayit> { public void Configure(EntityTypeBuilder<Kayit> b) { b.ToTable("kayitlar"); } }`],
    ['Api/Api.csproj',project('Microsoft.NET.Sdk.Web',`<ProjectReference Include="../Domain/Domain.csproj"/><PackageReference Include="Asp.Versioning.Mvc" Version="${tfm==='net6.0'?'7.1.0':'8.1.0'}"/>`)],
    ['Api/Program.cs',`using Kurum.Domain; using Asp.Versioning; using Microsoft.EntityFrameworkCore;
var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers();
builder.Services.AddScoped<IKayitService,KayitService>(); builder.Services.AddScoped(typeof(IRepository<>),typeof(Repository<>)); builder.Services.AddScoped<IUnitOfWork,UnitOfWork>();
builder.Services.AddAutoMapper(typeof(KayitService)); builder.Services.AddValidatorsFromAssembly(typeof(KayitService).Assembly);
builder.Services.AddApiVersioning(o=>o.DefaultApiVersion=new ApiVersion(1,0)).AddMvc();
builder.Services.AddDbContext<KurumDbContext>(o=>o.UseSqlite("Data Source=synthetic.db"));
var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/KayitController.cs',`using Kurum.Domain; using Microsoft.AspNetCore.Mvc;
namespace Api;
[ApiController][Route("api/kayit")] public sealed class KayitController : ControllerBase {
 private readonly IKayitService _service; public KayitController(IKayitService service) => _service=service;
 [HttpGet] public async Task<IActionResult> Liste() => Ok(await _service.ListeAsync("sentetik"));
 [HttpPost] public async Task<IActionResult> Kaydet(Talep t) { await _service.KaydetAsync(t); return Ok(); }
}`],
  ]);
}
export const missingParentInput={id:'R49k',page:'/api/kayit',selector:'GET /api/kayit',interaction:'http'};
