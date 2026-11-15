export const input = selector => ({ id: selector, page: '/Desk', selector, interaction: 'click' });
export function fixture() {
  return new Map([
    ['Web/Web.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>`],
    ['Web/Program.cs', `using Refit; using Microsoft.Extensions.DependencyInjection;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<DeskGateway>();
builder.Services.AddTransient<PortalHeaderHandler>();
builder.Services.AddRefitClient<IDeskApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri(builder.Configuration["DeskApi:BaseUrl"] ?? "https://desk-api.invalid")).AddHttpMessageHandler<PortalHeaderHandler>();
builder.Services.AddHttpClient<HistoryClient>(c => c.BaseAddress = new Uri(builder.Configuration["DeskApi:BaseUrl"] ?? "https://desk-api.invalid"));
builder.Services.AddHttpClient<VaultDetailClient>(c => c.BaseAddress = new Uri(builder.Configuration["DeskApi:BaseUrl"] ?? "https://desk-api.invalid"));
var app = builder.Build(); app.MapControllers();`],
    ['Web/Desk.cs', `using Microsoft.AspNetCore.Mvc; using Refit; using System.Net.Http; using System.Net.Http.Json;
public record DeskDto(int Id);
public interface IDeskApi { [Get("/api/v1/Guarantees")] Task<List<DeskDto>> BrowseAsync(CancellationToken ct); }
public class PortalHeaderHandler : DelegatingHandler {}
public class DeskGateway {
 private readonly IDeskApi _api;
 public DeskGateway(IDeskApi api) { _api = api; }
 public async Task<List<DeskDto>> BrowseAsync(CancellationToken ct) { return await _api.BrowseAsync(ct); }
}
public class HistoryClient {
 private readonly HttpClient _http;
 public HistoryClient(HttpClient http) { _http = http; }
 public async Task<List<DeskDto>> ReadAsync(CancellationToken ct) => await _http.GetFromJsonAsync<List<DeskDto>>("/api/v1/VaultOrders/history", ct) ?? new();
}
public class VaultDetailClient { public VaultDetailClient(HttpClient http) {} }
[Route("desk")] public class DeskController : Controller {
 private readonly DeskGateway _gateway; private readonly IDeskApi _api; private readonly HistoryClient _history;
 public DeskController(DeskGateway gateway, IDeskApi api, HistoryClient history) { _gateway = gateway; _api = api; _history = history; }
 [HttpGet] public IActionResult Index() => View();
 [HttpGet("browse")] public async Task<IActionResult> Browse(CancellationToken ct) => Json(await _gateway.BrowseAsync(ct));
 [HttpGet("direct")] public async Task<IActionResult> Direct(CancellationToken ct) => Json(await _api.BrowseAsync(ct));
 [HttpGet("history")] public async Task<IActionResult> History(CancellationToken ct) => Json(await _history.ReadAsync(ct));
}
`],
    ['Api/Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Api/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); var app = builder.Build(); app.MapControllers();'],
    ['Api/Controllers.cs', `using Microsoft.AspNetCore.Mvc;
[Route("api/v1/Guarantees")] public class GuaranteesController : ControllerBase { [HttpGet] public object Read() => null; }
[Route("api/v1/VaultOrders/history")] public class VaultOrdersController : ControllerBase { [HttpGet] public object Read() => null; }`],
    ['Web/Views/Desk/Index.cshtml', `<button id="browse" onclick="fetch('/desk/browse')">Browse</button>
<button id="direct" onclick="fetch('/desk/direct')">Direct</button>
<button id="history" onclick="fetch('/desk/history')">History</button>
<button id="filter" class="desk-filter" type="button">Filter</button><div id="desk-filter"></div>
<button id="help" onclick="showDeskHelp()" type="button">Help</button><dialog id="desk-help"></dialog>
<button id="teminat-expand" type="button">Expand</button><div id="desk-counts"></div>
<button id="teminat-reset" type="button">Reset</button><input id="desk-query"/>
<script src="/lib/jquery.js"></script><script src="/js/desk.js"></script>`],
    ['Web/wwwroot/js/desk.js', `$(document).on('click', '.desk-filter', function () { $('#desk-filter').prop('hidden', function (_, value) { return !value; }); });
function showDeskHelp() { document.getElementById('desk-help').showModal(); }
$('#teminat-expand').on('click', function () { $('#desk-counts').prop('hidden', false); });
$('#teminat-reset').on('click', function () { $('#desk-query').val(''); });`]
  ]);
}
