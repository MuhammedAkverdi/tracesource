import { enterpriseFixture } from './conf-map-cov45-fix2.mjs';

// FIX3 changes only Web/Core target properties and the literal additions in
// the brief. Api deliberately retains FIX2's net8.0 target.
export function enterpriseLegacyFixture(major = 7) {
  const s = enterpriseFixture();
  for (const name of ['Core', 'Web']) {
    const file = `Ornek.${name}/Ornek.${name}.csproj`;
    s.set(file, s.get(file).replace(/<PropertyGroup>.*?<\/PropertyGroup>/s,
      `<PropertyGroup><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>`)
      .replaceAll('Version="8.0.0"', `Version="${major}.0.0"`));
  }
  s.set('Ornek.Core/Registration.cs', s.get('Ornek.Core/Registration.cs')
    .replace('        services.AddKeyedScoped<IApproval, ManualApproval>("manual");', '')
    .replace('services.AddScoped<ProcedureService>();\n\n\n', 'services.AddScoped<ProcedureService>();\n\n'));
  s.set('Ornek.Web/Program.cs', s.get('Ornek.Web/Program.cs')
    .replace('\nvar app =', '\nbuilder.Services.AddHttpClient<HistoryClient>(c => c.BaseAddress = new Uri(builder.Configuration["KalemApi:BaseUrl"] ?? "https://kalem-api.invalid"));\nbuilder.Services.AddHttpClient<DetailClient>(c => c.BaseAddress = new Uri(builder.Configuration["KalemApi:BaseUrl"] ?? "https://kalem-api.invalid"));\n\nvar app =')
    .replace('app.MapControllers();', 'app.MapControllers();\napp.MapControllerRoute("areas", "{area:exists}/{controller=Kalem}/{action=Index}/{id?}");'));
  for (const [name, path] of [['HistoryClient', 'history'], ['DetailClient', 'detail']]) {
    s.set(`Ornek.Web/Clients/${name}.cs`, `using Ornek.Core;
namespace Ornek.Web.Clients;
public class ${name} { private readonly HttpClient _http; public ${name}(HttpClient http) { _http = http; } public async Task<List<KalemDto>> ReadAsync(CancellationToken ct) { return await _http.GetFromJsonAsync<List<KalemDto>>("/api/v1/Kalemler/${path}", ct) ?? new(); } }`);
  }
  s.set('Ornek.Web/DeskController.cs', s.get('Ornek.Web/DeskController.cs') + `
[Route("client")] public class ClientController : Controller { private readonly HistoryClient _history; private readonly DetailClient _detail; public ClientController(HistoryClient history, DetailClient detail) { _history = history; _detail = detail; } [HttpGet("history")] public async Task<IActionResult> History(CancellationToken ct) => Json(await _history.ReadAsync(ct)); [HttpGet("detail")] public async Task<IActionResult> Detail(CancellationToken ct) => Json(await _detail.ReadAsync(ct)); }`);
  s.set('Ornek.Api/ClientController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Ornek.Api;
[Route("api/v1/Kalemler")] public class KalemClientController : ControllerBase { [HttpGet("history")] public object History() => null; [HttpGet("detail")] public object Detail() => null; }`);
  s.set('Ornek.Web/Views/Desk/Index.cshtml', s.get('Ornek.Web/Views/Desk/Index.cshtml') + '<button id="history" onclick="fetch(\'/client/history\')">History</button><button id="detail" onclick="fetch(\'/client/detail\')">Detail</button>');
  return s;
}
