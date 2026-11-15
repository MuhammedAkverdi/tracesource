const props = tfm => `<PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>`;
const project = (tfm, items = '', web = false) => `<Project Sdk="Microsoft.NET.Sdk${web ? '.Web' : ''}">${props(tfm)}<ItemGroup>${items}</ItemGroup></Project>`;

// Three independent applications under one scan root. Package declarations and
// constructor dependencies deliberately match the enterprise reproduction.
export function compositionFixture({ unrelated = true, razor = true } = {}) {
  const s = new Map([
    ['app2/Api/Api.csproj', project('net7.0', '<ProjectReference Include="../Kalici/Kalici.csproj"/><ProjectReference Include="../Sozlesme/Sozlesme.csproj"/><PackageReference Include="Asp.Versioning.Mvc" Version="7.1.0"/>', true)],
    ['app2/Sozlesme/Sozlesme.csproj', project('net7.0')],
    ['app2/Sozlesme/FonDto.cs', 'namespace Kurum.Sozlesme; public class FonDto { public int Id { get; set; } }'],
    ['app2/Kalici/Kalici.csproj', project('net7.0', '<ProjectReference Include="../Sozlesme/Sozlesme.csproj"/><PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="12.0.1"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="7.0.20"/><PackageReference Include="Dapper" Version="2.1.35"/>')],
    ['app2/Api/Program.cs', `using Asp.Versioning; using Kurum.Kalici; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => o.ApiVersionReader = ApiVersionReader.Combine(new UrlSegmentApiVersionReader(), new QueryStringApiVersionReader("api-version"))).AddMvc();
builder.Services.AddDbContext<FonContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Fixture")));
builder.Services.AddAutoMapper(typeof(FonProfili));
builder.Services.AddScoped<FonRepository>();
builder.Services.AddScoped<FonService>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['app2/Kalici/Types.cs', `using AutoMapper; using Dapper; using Microsoft.EntityFrameworkCore; using Kurum.Sozlesme;
namespace Kurum.Kalici;
public class FonContext : DbContext { public FonContext(DbContextOptions<FonContext> options) : base(options) {} public DbSet<Fon> Fonlar { get; set; } }
public class Fon { public int Id { get; set; } }
public class FonProfili : Profile { public FonProfili() { CreateMap<Fon, FonDto>(); } }
public class FonRepository { private readonly FonContext _db; public FonRepository(FonContext db) { _db = db; } public int Ozet() => 1; public async Task<IEnumerable<Fon>> SqlOku() { const string sql = "SELECT Id FROM Fonlar"; return await _db.Database.GetDbConnection().QueryAsync<Fon>(sql); } }
public class FonService { private readonly FonRepository _repo; private readonly FonContext _db; private readonly IMapper _mapper; public FonService(FonRepository repo, FonContext db, IMapper mapper) { _repo = repo; _db = db; _mapper = mapper; } public int Ozet() => _repo.Ozet(); }`],
    ['app2/Api/FonController.cs', `using Asp.Versioning; using Microsoft.AspNetCore.Mvc; using Kurum.Kalici;
namespace Kurum.Api;
[ApiController] public abstract class KurumController : ControllerBase {}
[ApiVersion("2.0")] [Route("api/[controller]")] public class FonController : KurumController { private readonly FonService _service; public FonController(FonService service) { _service = service; } [HttpGet] public int Ozet() => _service.Ozet(); }`],
  ]);
  if (razor) for (const [f, text] of [
    ['Pages/Pages.csproj', project('net8.0', '<ProjectReference Include="../Storage/Storage.csproj"/>', true)],
    ['Storage/Storage.csproj', project('net8.0', '<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.11"/>')],
    ['Pages/Program.cs', `using Kurum.Storage; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddRazorPages(o => o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()));
builder.Services.AddDbContext<RaporContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Fixture")));
builder.Services.AddScoped<RaporRepository>();
builder.Services.AddScoped<RaporService>();
var app = builder.Build(); app.UseStaticFiles(); app.MapRazorPages(); app.MapRaporGrubu(); app.Run();`],
    ['Storage/Types.cs', `using Microsoft.EntityFrameworkCore; namespace Kurum.Storage;
public class RaporContext : DbContext { public RaporContext(DbContextOptions<RaporContext> options) : base(options) {} public DbSet<Rapor> Raporlar { get; set; } }
public class Rapor { public int Id { get; set; } }
public class RaporRepository { private readonly RaporContext _db; public RaporRepository(RaporContext db) { _db = db; } public int Oku(int id) => id; }
public class RaporService { private readonly RaporRepository _repo; public RaporService(RaporRepository repo) { _repo = repo; } public int Onizle(int id) => _repo.Oku(id); public int Onayla(int id) => _repo.Oku(id); }`],
    ['Pages/RaporUclari.cs', `using Kurum.Storage; public static class RaporUclari { public static void MapRaporGrubu(this WebApplication app) { var g = app.MapGroup("/api/rapor"); g.MapGet("/{id:int}", (int id, RaporService s) => s.Onizle(id)); } }`],
    ['Pages/Pages/Index.cshtml', '@page\n@model IndexModel\n<form method="post" action="/Index?handler=Onayla"><button id="onayla" type="submit">Onayla</button></form>'],
    ['Pages/Pages/Index.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages; using Kurum.Storage; public class IndexModel : PageModel { private readonly RaporService _service; public IndexModel(RaporService service) { _service = service; } public void OnGet() { _service.Onizle(7); } public async Task OnPostOnaylaAsync(int id) { _service.Onayla(id); } }'],
  ]) s.set('app3/' + f, text);
  if (unrelated) for (const [f, text] of [
    ['Web.csproj', project('net8.0', '', true)],
    ['Program.cs', `using Kurum.Kayit; using Microsoft.Extensions.Options;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<OncelikliKayit>(); builder.Services.AddScoped<StandartKayit>();
builder.Services.AddScoped<IKayitIstemcisi>(sp => sp.GetRequiredService<IOptions<KayitAyari>>().Value.Oncelikli ? sp.GetRequiredService<OncelikliKayit>() : sp.GetRequiredService<StandartKayit>());
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Kayit.cs', 'namespace Kurum.Kayit; public class KayitAyari { public bool Oncelikli { get; set; } } public interface IKayitIstemcisi { int Oku(); } public class OncelikliKayit : IKayitIstemcisi { public int Oku() => 1; } public class StandartKayit : IKayitIstemcisi { public int Oku() => 2; }'],
    ['KayitController.cs', 'using Kurum.Kayit; using Microsoft.AspNetCore.Mvc; [ApiController] [Route("api/kayit")] public class KayitController : ControllerBase { private readonly IKayitIstemcisi _service; public KayitController(IKayitIstemcisi service) { _service = service; } [HttpGet] public int Oku() => _service.Oku(); }'],
  ]) s.set('app1/Web/' + f, text);
  return s;
}
export const fonInput = { id: 'cov65-fon', page: '/api/Fon?api-version=2.0', selector: 'GET /api/Fon', interaction: 'http' };
export const minimalInput = { id: 'cov65-rapor-api', page: '/api/rapor/7', selector: 'GET /api/rapor/{id:int}', interaction: 'http' };
export const pageInput = { id: 'cov65-rapor-page', page: '/Index', selector: '#onayla', interaction: 'click' };
export const pageGetInput = { id: 'cov65-rapor-get', page: '/Index', selector: 'GET /Index', interaction: 'http' };
export const kayitInput = { id: 'cov65-kayit', page: '/api/kayit', selector: 'GET /api/kayit', interaction: 'http' };
