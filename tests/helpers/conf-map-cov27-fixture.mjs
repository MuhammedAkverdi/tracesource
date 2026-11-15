import { buildConfidenceCatalog } from '../../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../../packages/multi-repo-workspace/src/confidence-backend.js';

export function runCov27({ keyed = true, open = true, constraint = true, ef = true, packages = true,
  key = '"a"', registrations = '', field = 'private readonly IRepository<Item> _repo;',
  assignments = '_repo = repo; _motor = motor;', extraCtor = '', extra = '',
  entity = 'public class Item { public int Id { get; set; } }', attribute = null,
  setup = '', motorRegistration = null, motorCtor = '', controllerFirst = false,
  repoMethod = 'public async Task<T?> GetByIdAsync(int id) => await _db.Set<T>().FindAsync(id);',
} = {}, buildCatalog = buildConfidenceCatalog) {
  const where = constraint ? 'where T : class' : '';
  const sources = new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>${ef && packages ? '<ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8" /></ItemGroup>' : ''}</Project>`],
    ['App/Program.cs', `using App; using Microsoft.Extensions.DependencyInjection; ${ef ? 'using Microsoft.EntityFrameworkCore;' : ''}
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${ef ? 'builder.Services.AddDbContext<AppDbContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Synthetic")));' : ''}
${open ? 'builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));' : 'builder.Services.AddScoped<IRepository<Item>, Repository<Item>>();'}
builder.Services.AddScoped<IOtherRepository, OtherRepository>();
${motorRegistration ?? (keyed ? 'builder.Services.AddKeyedScoped<IMotor, Motor>("a");' : 'builder.Services.AddScoped<IMotor, Motor>();')}
${registrations} ${setup}
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['App/Source.cs', `using Microsoft.AspNetCore.Mvc; using Microsoft.Extensions.DependencyInjection; ${ef ? 'using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema;' : ''}
namespace App;
${ef ? '[Table("items")]' : ''} ${entity}
${ef ? 'public class AppDbContext : DbContext { public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) {} public DbSet<Item> Items { get; set; } = null!; }' : ''}
public interface IRepository<T> ${where} { Task<T?> GetByIdAsync(int id); }
public class Repository<T> : IRepository<T> where T : class {
${ef ? 'private readonly AppDbContext _db; public Repository(AppDbContext db) { _db = db; }' : ''}
${ef ? repoMethod : 'public Task<T?> GetByIdAsync(int id) => Task.FromResult<T?>(default);'}
}
public interface IOtherRepository {} public class OtherRepository : IOtherRepository {}
public interface IMotor { void Run(); } public class Motor : IMotor { ${motorCtor} public void Run() {} } public class OtherMotor : IMotor { public void Run() {} }
[Area("A")] public class ProbeController : Controller {
${field} private readonly IMotor _motor;
public ProbeController(IRepository<Item> repo, ${attribute ?? (keyed ? `[FromKeyedServices(${key})] ` : '')}IMotor motor) { ${assignments} }
${extraCtor}
[HttpGet("/items/{id}")] public async Task<IActionResult> Read(int id) { var item = await _repo.GetByIdAsync(id); return Ok(item); }
[HttpPost("/items/run")] public IActionResult ExecuteMotor() { _motor.Run(); return Ok(); }
${extra}
}`],
  ]);
  if (controllerFirst) {
    const source = sources.get('App/Source.cs'), prefix = source.indexOf('namespace App;') + 'namespace App;'.length;
    const controller = source.indexOf('[Area("A")]');
    sources.set('App/Source.cs', source.slice(0, prefix) + '\n' + source.slice(controller) + '\n' + source.slice(prefix, controller));
  }
  const catalog = buildCatalog(sources, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } });
  const type = catalog.types.find(t => t.name === 'ProbeController');
  const method = type.methods.find(m => m.name === 'Read');
  const motorMethod = type.methods.find(m => m.name === 'ExecuteMotor');
  const links = [], motorLinks = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  const mapper = createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) });
  mapper({ type, method, verb: 'GET' }, links, { controller: true });
  if (motorMethod) mapper({ type, method: motorMethod, verb: 'POST' }, motorLinks, { controller: true });
  return { catalog, type, method, motorMethod, links, motorLinks, sources };
}

export function summarizeCov27(result) {
  return { constructorSimple: result.type.diConstructors.map(c => c.simple), activationUnverified: result.type.diActivationUnverified,
    semantic: result.type.semantic?.status, keyed: result.type.semantic?.keyedParameters,
    receiver: result.method.calls.find(c => c.name === 'GetByIdAsync')?.receiverFlow,
    links: result.links.filter(l => ['REPOSITORY', 'DBSET', 'TABLE'].includes(l.kind)) };
}
