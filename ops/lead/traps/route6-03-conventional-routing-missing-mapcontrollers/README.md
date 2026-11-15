# Hakem Kararı ve Düzeltme Gerekçesi: route6-03

## 1. Orijinal Tuzağın Hatası ve Hakem Kararı
Orijinal tuzakta `Program.cs` içinde:
```csharp
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.MapDefaultControllerRoute();
app.Run();
```
çağrılmış, `app.MapControllers()` çağrılmadığı için `[HttpGet("api/secret")]` attribute rotalı `ApiController.GetSecret` eyleminin HTTP 404 döneceği iddia edilmişti.

Ancak ASP.NET Core Endpoint Routing mimarisinde (`Microsoft.AspNetCore.Mvc.Core` `ControllerEndpointRouteBuilderExtensions`), `MapDefaultControllerRoute`, `MapControllerRoute` ve `MapControllers` çağrılarının tamamı dahili olarak aynı `ControllerActionEndpointDataSource`'u kaydeder ve bu veri kaynağı projedeki attribute rotalı TÜM eylemleri otomatik olarak etkinleştirir. Dolayısıyla `/api/secret` isteği çalışma zamanında HTTP 200 döner. Tuzağın 404 beklentisi çalışma zamanı gerçeğiyle çelişmiştir (`orchestrator/agy-audit-route7-report.md`, Hakem Kararı 2: CODEX HAKLI).

## 2. Düzeltme ve Korunan Amaç
Hakem gerekçesi ve brief doğrultusunda tuzağın AMACI (etkin olmayan attribute rota senaryosunun fail-closed olarak teyit edilmemesi) korunarak güncellenmiştir:
1. Uygulamadan attribute rotaları etkinleştirebilecek TÜM `MapController*` çağrıları (`MapDefaultControllerRoute` dahil) kaldırılmıştır.
2. Proje yalnızca controller servislerini (`AddControllersWithViews`) ekler ancak hiçbir controller endpoint kaydı yapmaz (`app.Run()`).
3. Çalışma zamanında hiçbir controller endpoint veri kaynağı bağlanmadığı için attribute rota gerçekten etkinleşmez ve `/api/secret` isteği HTTP 404 döner.
4. TRACE `coreAttributeRouting` analiziyle hiçbir aktif endpoint kaydı olmadığını tespit eder ve güveni 0 üretir (`chainConfidence = 0`, `low_confidence`).
