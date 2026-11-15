// R46: different modern targets, no restored packages, real MVC/Refit/EF flow.
export function substitutedFixture() {
  const project = (sdk, tfm, packages = '') => `<Project Sdk="Microsoft.NET.Sdk${sdk}"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${packages}</ItemGroup></Project>`;
  return new Map([
    ['Kurum.sln', `Microsoft Visual Studio Solution File, Format Version 12.00
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Portal", "Portal/Portal.csproj", "{11111111-1111-1111-1111-111111111111}"
EndProject
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "Api/Api.csproj", "{22222222-2222-2222-2222-222222222222}"
EndProject
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Control", "Control/Control.csproj", "{33333333-3333-3333-3333-333333333333}"
EndProject
Global
EndGlobal`],
    ['Portal/Portal.csproj', project('.Web', 'net6.0', '<PackageReference Include="Refit.HttpClientFactory" Version="7.0.0" />')],
    ['Portal/Program.cs', `using Portal; using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<AramaService>();
builder.Services.AddRefitClient<IAramaApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri("https://arama.invalid"));
var app = builder.Build(); app.UseStaticFiles();
app.MapControllerRoute("default", "{controller=Arama}/{action=Index}/{id?}"); app.Run();`],
    ['Portal/AramaController.cs', `using Microsoft.AspNetCore.Mvc; using Refit;
namespace Portal;
public abstract class KurumController : Controller { }
public class AramaDto { public int Id { get; set; } }
public interface IAramaApi { [Post("/api/arama/liste")] Task<List<AramaDto>> ListeAsync(); }
public class AramaService {
    private readonly IAramaApi _api;
    public AramaService(IAramaApi api) { _api = api; }
    public Task<List<AramaDto>> ListeAsync() => _api.ListeAsync();
}
public class AramaController : KurumController {
    private readonly AramaService _service;
    public AramaController(AramaService service) { _service = service; }
    public IActionResult Index() => View();
    [HttpPost] public async Task<IActionResult> Liste() => Json(await _service.ListeAsync());
}`],
    ['Portal/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Portal\n'],
    ['Portal/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body><main>@RenderBody()</main><script src="/lib/jquery/jquery.min.js"></script>@await RenderSectionAsync("Scripts", required: false)</body></html>'],
    ['Portal/Views/Arama/Index.cshtml', '<h1>Arama</h1><button type="button" id="liste">Listele</button>\n@section Scripts { <script src="/js/arama.js"></script> }'],
    ['Portal/wwwroot/js/arama.js', "$(document).on('click', '#liste', function () { $.post('/Arama/Liste'); });"],
    ['Api/Api.csproj', project('.Web', 'net7.0', '<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="7.0.20" />')],
    ['Api/Program.cs', `using Api; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers();
builder.Services.AddDbContext<AramaDbContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Kurum")));
builder.Services.AddScoped<AramaService>(); builder.Services.AddScoped<AramaRepository>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/AramaController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Api;
[ApiController] [Route("api/arama")] public class AramaApiController : ControllerBase {
    private readonly AramaService _service;
    public AramaApiController(AramaService service) { _service = service; }
    [HttpPost("liste")] public async Task<IActionResult> Liste() => Ok(await _service.ListeAsync());
}`],
    ['Api/AramaModel.cs', `using Microsoft.EntityFrameworkCore;
namespace Api;
public class Arama { public int Id { get; set; } }
public class AramaDbContext : DbContext {
    public AramaDbContext(DbContextOptions<AramaDbContext> options) : base(options) { }
    public DbSet<Arama> Aramalar { get; set; }
    protected override void OnModelCreating(ModelBuilder builder) { builder.Entity<Arama>().ToTable("KurumAramalari"); }
}
public class AramaRepository {
    private readonly AramaDbContext _db;
    public AramaRepository(AramaDbContext db) { _db = db; }
    public Task<List<Arama>> ListeAsync() => _db.Aramalar.ToListAsync();
}
public class AramaService {
    private readonly AramaRepository _repo;
    public AramaService(AramaRepository repo) { _repo = repo; }
    public Task<List<Arama>> ListeAsync() => _repo.ListeAsync();
}`],
    ['Control/Control.csproj', project('.Web', 'net8.0')],
    ['Control/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllerRoute("default", "{controller=Control}/{action=Index}/{id?}"); app.Run();'],
    ['Control/ControlController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Control; public class ControlController : Controller { public IActionResult Index() => View(); [HttpPost] public IActionResult Read() => Json(1); }'],
    ['Control/Views/Control/Index.cshtml', '<button id="control" onclick="fetch(\'/Control/Read\', {method: \'POST\'})">Read</button>'],
  ]);
}
export const substitutedInput = { id: 'R46', page: '/Arama/Index', selector: '#liste', interaction: 'click' };
export const controlInput = { id: 'R46-control', page: '/Control/Index', selector: '#control', interaction: 'click' };
