// R44: one shared library consumed simultaneously by three different targets.
export function multiTargetFixture() {
  const project = (sdk, tfm, items) => `<Project Sdk="${sdk}"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>latest</LangVersion></PropertyGroup><ItemGroup>${items}</ItemGroup></Project>`;
  const ortak = '<ProjectReference Include="../Ortak/Ortak.csproj" />';
  return new Map([
    ['Ortak/Ortak.csproj', `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFrameworks>net6.0;net7.0;net8.0</TargetFrameworks><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings><LangVersion>latest</LangVersion></PropertyGroup>
  <ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup>
  <ItemGroup Condition="'$(TargetFramework)' == 'net6.0'"><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="6.0.36" /></ItemGroup>
  <ItemGroup Condition="'$(TargetFramework)' == 'net7.0'"><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="7.0.20" /></ItemGroup>
  <ItemGroup Condition="'$(TargetFramework)' == 'net8.0'"><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="8.0.11" /></ItemGroup>
</Project>`],
    ['Ortak/Temeller.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
namespace Ortak;
public abstract class KurumController : Controller { }
[ApiController] public abstract class KurumApiController : ControllerBase { }
public class KalemDto { public int Id { get; set; } }
public abstract class KurumDbContext : DbContext {
    protected KurumDbContext(DbContextOptions options) : base(options) { }
}
public static class ModelExtensions {
    public static void ApplyKurumConfiguration<T>(this ModelBuilder builder, IEntityTypeConfiguration<T> configuration) where T : class {
        builder.ApplyConfiguration(configuration);
    }
}`],
    ['Web/Web.csproj', project('Microsoft.NET.Sdk.Web', 'net8.0', ortak + '<PackageReference Include="Refit.HttpClientFactory" Version="7.0.0" />')],
    ['Web/Program.cs', `using Web; using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<IKalemApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri("https://kalem.invalid"));
var app = builder.Build();
app.UseStaticFiles();
app.MapControllerRoute("default", "{controller=Kalem}/{action=Index}/{id?}");
app.Run();`],
    ['Web/KalemController.cs', `using Microsoft.AspNetCore.Mvc; using Ortak; using Refit;
namespace Web;
public interface IKalemApi { [Post("/api/kalem/liste")] Task<List<KalemDto>> ListeAsync(); }
public class KalemController : KurumController {
    private readonly IKalemApi _api;
    public KalemController(IKalemApi api) { _api = api; }
    public IActionResult Index() => View();
    [HttpPost] public async Task<IActionResult> Liste() => Json(await _api.ListeAsync());
}`],
    ['Web/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web\n'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body><main>@RenderBody()</main><script src="/lib/jquery/jquery.min.js"></script>@await RenderSectionAsync("Scripts", required: false)</body></html>'],
    ['Web/Views/Kalem/Index.cshtml', '<h1>Kalemler</h1><button type="button" id="liste">Listele</button>\n@section Scripts { <script src="/js/kalem.js"></script> }'],
    ['Web/wwwroot/js/kalem.js', "$(document).on('click', '#liste', function () { $.post('/Kalem/Liste'); });"],
    ['Api/Api.csproj', project('Microsoft.NET.Sdk.Web', 'net7.0', ortak + '<ProjectReference Include="../Domain/Domain.csproj" /><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="7.0.20" />')],
    ['Api/Program.cs', `using Domain; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddDbContext<KalemDbContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Kurum")));
builder.Services.AddScoped<KalemService>();
builder.Services.AddScoped<KalemRepository>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/KalemApiController.cs', `using Microsoft.AspNetCore.Mvc; using Ortak; using Domain;
namespace Api;
[Route("api/kalem")] public class KalemApiController : KurumApiController {
    private readonly KalemService _service;
    public KalemApiController(KalemService service) { _service = service; }
    [HttpPost("liste")] public async Task<IActionResult> Liste() => Ok(await _service.ListeAsync());
}`],
    ['Domain/Domain.csproj', project('Microsoft.NET.Sdk', 'net7.0', ortak + '<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="7.0.20" />')],
    ['Domain/Kalemler.cs', `using Ortak; using Microsoft.EntityFrameworkCore; using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Domain;
public class Kalem { public int Id { get; set; } }
public class KalemDbContext : KurumDbContext {
    public KalemDbContext(DbContextOptions<KalemDbContext> options) : base(options) { }
    public DbSet<Kalem> Kalemler { get; set; }
    protected override void OnModelCreating(ModelBuilder builder) { builder.ApplyConfiguration(new KalemConfiguration()); }
}
public class KalemConfiguration : IEntityTypeConfiguration<Kalem> {
    public void Configure(EntityTypeBuilder<Kalem> builder) { builder.ToTable("KurumKalemleri"); }
}
public class KalemRepository {
    private readonly KalemDbContext _db;
    public KalemRepository(KalemDbContext db) { _db = db; }
    public Task<List<Kalem>> ListeAsync() => _db.Kalemler.ToListAsync();
}
public class KalemService {
    private readonly KalemRepository _repo;
    public KalemService(KalemRepository repo) { _repo = repo; }
    public Task<List<Kalem>> ListeAsync() => _repo.ListeAsync();
}`],
    ['Portal/Portal.csproj', project('Microsoft.NET.Sdk.Web', 'net6.0', ortak)],
    ['Portal/Program.cs', `var builder = WebApplication.CreateBuilder(args); builder.Services.AddRazorPages();
var app = builder.Build(); app.MapRazorPages(); app.Run();`],
    ['Portal/Pages/_ViewImports.cshtml', '@using Portal\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Portal/Pages/Islem.cshtml', '@page "/islem"\n@model Portal.IslemModel\n<form method="post"><button id="kaydet" asp-page-handler="Kaydet">Kaydet</button></form>'],
    ['Portal/Pages/Islem.cshtml.cs', `using Microsoft.AspNetCore.Mvc; using Microsoft.AspNetCore.Mvc.RazorPages;
namespace Portal;
public class IslemModel : PageModel { public IActionResult OnPostKaydet() => Page(); }`],
  ]);
}
export const webInput = { id: 'R44-web', page: '/Kalem/Index', selector: '#liste', interaction: 'click' };
export const pageInput = { id: 'R44-page', page: '/islem', selector: '#kaydet', interaction: 'click' };
