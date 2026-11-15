export const enterpriseReader = 'ApiVersionReader.Combine(new UrlSegmentApiVersionReader(), new QueryStringApiVersionReader("api-version"))';
export function enterpriseQueryFixture() {
  const project = (tfm, items = '', web = false) => `<Project Sdk="Microsoft.NET.Sdk${web ? '.Web' : ''}"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><LangVersion>11</LangVersion><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${items}</ItemGroup></Project>`;
  return new Map([
    ['Api/Api.csproj', project('net7.0','<ProjectReference Include="../Kalici/Kalici.csproj"/><ProjectReference Include="../Sozlesme/Sozlesme.csproj"/><PackageReference Include="Asp.Versioning.Mvc" Version="7.1.0"/>',true)],
    ['Api/Program.cs', `using Asp.Versioning;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => o.ApiVersionReader = ${enterpriseReader}).AddMvc();
builder.Services.AddDbContext<HesapContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Fixture")));
builder.Services.AddScoped<HesapRepository>();
builder.Services.AddScoped<HesapService>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/GlobalUsings.cs', 'global using Kurum.Api; global using Kurum.Kalici; global using Microsoft.EntityFrameworkCore;'],
    ['Api/HesaplarController.cs', `using Asp.Versioning; using Microsoft.AspNetCore.Mvc;
namespace Kurum.Api;
[ApiController]
public abstract class KurumApiController : ControllerBase { }
[ApiVersion("2.0")]
[Route("api/[controller]")]
public sealed class HesaplarController : KurumApiController
{
    private readonly HesapService _service;
    public HesaplarController(HesapService service) { _service = service; }
    [HttpGet("ozet")] public async Task<IActionResult> Ozet() => Ok(await _service.Ozet());
    [HttpGet("{id:int}")] public async Task<IActionResult> Detay(int id) => Ok(await _service.Detay(id));
    [HttpPost("{id:int}/dondur")] public async Task<IActionResult> Dondur(int id) => Ok(await _service.Dondur(id));
}
[ApiVersion("2.0")]
[Route("api/v{version:apiVersion}/hesaplar")]
public sealed class HesapAramaController : KurumApiController
{
    private readonly HesapService _service;
    public HesapAramaController(HesapService service) { _service = service; }
    [HttpGet("{id:int}")] public async Task<IActionResult> Ara(int id) => Ok(await _service.Detay(id));
}`],
    ['Api/HesapService.cs', `using Kurum.Kalici; using Kurum.Sozlesme; namespace Kurum.Api;
public sealed class HesapService { private readonly HesapRepository _repository; public HesapService(HesapRepository repository){_repository=repository;} public Task<List<HesapDto>> Ozet()=>_repository.Ozet(); public Task<HesapDto> Detay(int id)=>_repository.Detay(id); public Task<int> Dondur(int id)=>_repository.Dondur(id); }`],
    ['Kalici/Kalici.csproj', project('net7.0','<ProjectReference Include="../Sozlesme/Sozlesme.csproj"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="7.0.20"/>')],
    ['Kalici/HesapContext.cs', `using Microsoft.EntityFrameworkCore; namespace Kurum.Kalici;
public sealed class Hesap { public int Id {get;set;} public bool Donuk {get;set;} }
public sealed class HesapContext:DbContext { public HesapContext(DbContextOptions<HesapContext> options):base(options){} public DbSet<Hesap> Hesaplar {get;set;} protected override void OnModelCreating(ModelBuilder modelBuilder){modelBuilder.Entity<Hesap>().ToTable("Hesaplar","fixture");} }`],
    ['Kalici/HesapRepository.cs', `using Microsoft.EntityFrameworkCore; using Kurum.Sozlesme; namespace Kurum.Kalici;
public sealed class HesapRepository { private readonly HesapContext _context; public HesapRepository(HesapContext context){_context=context;} public Task<List<HesapDto>> Ozet()=>_context.Hesaplar.Select(h=>new HesapDto {Id=h.Id}).ToListAsync(); public Task<HesapDto> Detay(int id)=>_context.Hesaplar.Where(h=>h.Id==id).Select(h=>new HesapDto {Id=h.Id}).SingleAsync(); public async Task<int> Dondur(int id){var hesap=await _context.Hesaplar.FindAsync(id); hesap.Donuk=true; return await _context.SaveChangesAsync();} }`],
    ['Sozlesme/Sozlesme.csproj', project('net7.0')],
    ['Sozlesme/HesapDto.cs', 'namespace Kurum.Sozlesme; public sealed class HesapDto { public int Id {get;set;} }'],
    ['Portal/Portal.csproj', project('net8.0','<ProjectReference Include="../Sozlesme/Sozlesme.csproj"/><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/>',true)],
    ['Portal/Program.cs', `using Refit; using Kurum.Portal;
var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<IHesapClient>().ConfigureHttpClient(c => c.BaseAddress = new Uri("http://127.0.0.1:7321"));
builder.Services.AddHttpClient<HesapHttpClient>(c => c.BaseAddress = new Uri("http://127.0.0.1:7321"));
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Portal/Clients.cs', `using Refit; using Kurum.Sozlesme; using System.Net.Http.Json; namespace Kurum.Portal;
public interface IHesapClient { [Get("/api/Hesaplar/ozet?api-version=2.0")] Task<List<HesapDto>> Ozet(); [Post("/api/Hesaplar/{id}/dondur?api-version=2.0")] Task<int> Dondur(int id); }
public sealed class HesapHttpClient { private readonly HttpClient _client; public HesapHttpClient(HttpClient client){_client=client;} public Task<List<HesapDto>> Ozet()=>_client.GetFromJsonAsync<List<HesapDto>>("/api/Hesaplar/ozet?api-version=2.0"); public Task<HesapDto> Detay(int id)=>_client.GetFromJsonAsync<HesapDto>($"/api/Hesaplar/{id}?api-version=2.0"); }`],
    ['Portal/ProbeController.cs', `using Microsoft.AspNetCore.Mvc; namespace Kurum.Portal;
[Route("probe")] public sealed class ProbeController:Controller { private readonly IHesapClient _api; private readonly HesapHttpClient _http; public ProbeController(IHesapClient api,HesapHttpClient http){_api=api;_http=http;} [HttpGet] public IActionResult Index()=>View(); [HttpGet("ozet")] public async Task<IActionResult> Ozet()=>Ok(await _api.Ozet()); [HttpGet("dondur")] public async Task<IActionResult> Dondur()=>Ok(await _api.Dondur(7)); [HttpGet("http")] public async Task<IActionResult> Http()=>Ok(await _http.Ozet()); [HttpGet("detay")] public async Task<IActionResult> Detay()=>Ok(await _http.Detay(7)); }`],
    ['Portal/Views/Probe/Index.cshtml', '<a id="ozet" href="/probe/ozet">Ozet</a><a id="dondur" href="/probe/dondur">Dondur</a><a id="http" href="/probe/http">Http</a><a id="detay" href="/probe/detay">Detay</a>']
  ]);
}
