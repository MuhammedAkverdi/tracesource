export function partialPackageFixture(tfm = 'net6.0') {
  const project = name => `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="${name}" Version="99.0.0" /></ItemGroup></Project>`;
  return new Map([
    ['Web/Web.csproj', project('Refit.HttpClientFactory')],
    ['Web/Program.cs', `using Web;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews(); builder.Services.AddScoped<SearchService>();
var app = builder.Build(); app.UseStaticFiles(); app.MapControllers(); app.Run();`],
    ['Web/SearchController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web;
[Route("search")] public class SearchController : Controller {
    private readonly SearchService _service;
    public SearchController(SearchService service) { _service = service; }
    [HttpGet("")] public IActionResult Index() => View();
    [HttpGet("read")] public IActionResult Read() => Json(_service.Read());
}
public class SearchService { public int Read() => 1; }`],
    ['Web/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, Web\n'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery/jquery.min.js"></script>@await RenderSectionAsync("Scripts", required: false)</body></html>'],
    ['Web/Views/Search/Index.cshtml', '<button id="read" type="button">Read</button>\n@section Scripts { <script src="/js/search.js"></script> }'],
    ['Web/wwwroot/js/search.js', "$(document).on('click', '#read', function () { fetch('/search/read'); });"],
    ['Api/Api.csproj', project('Microsoft.EntityFrameworkCore.Relational')],
    ['Api/Program.cs', `using Api;
var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers();
builder.Services.AddScoped<ReadService>(); builder.Services.AddScoped<ReadRepository>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/ReadController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Api;
[ApiController] [Route("api/read")] public class ReadController : ControllerBase {
    private readonly ReadService _service;
    public ReadController(ReadService service) { _service = service; }
    [HttpGet] public IActionResult Read() => Ok(_service.Read());
}
public class ReadService {
    private readonly ReadRepository _repo;
    public ReadService(ReadRepository repo) { _repo = repo; }
    public int Read() => _repo.Read();
}
public class ReadRepository { public int Read() => 1; }`],
  ]);
}
export const partialUiInput = { id: 'R47-ui', page: '/search', selector: '#read', interaction: 'click' };
export const partialApiInput = { id: 'R47-api', page: '/api/read', selector: 'GET /api/read', interaction: 'http' };
