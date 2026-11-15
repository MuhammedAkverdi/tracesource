# BankTwin v2 — Sentetik Banka İkizi (TEST ALTYAPISI)

Gerçek banka profiline (D-039) göre uyarlanmış ASP.NET Core 9 (Web MVC + Web API + UiKit) sentetik
ikiz ve 40 vakalık TRACE ölçüm seti. Ürün kodu değildir; gerçek banka adı, kodu veya verisi içermez.

## Banka Profili Uyumu (D-039)
- %100 Attribute Route (konvansiyonel 0).
- Bank.Web MVC frontend ve Bank.Api [ApiController] ayrı süreçler (C# typed HttpClient ile sunucu taraflı iletişim).
- Tarayıcıda $.ajax/fetch/XHR 0; jQuery 3.7.1 yerel CDN klasöründe (`wwwroot/cdn/jquery`).
- jQuery `.on` yoğun yerel UI (sekme, akordeon, filtre, modal), inline handler'lar, ViewComponent'ler, Html.Raw.
- Bank.UiKit: Ayrı kütüphanede özel tag helper'lar (`lib/Bank.UiKit.dll` HintPath taklidi).
- EF Core yok; bankada gerçek: Yerel NuGet önbelleğinde EF Core paketi olmadığından veri katmanı EF benzeri sahte DbSet/DbContext arayüzü ile kurulmuştur. SP 0.

## Çalıştırma (İnternet Yok)

Offline restore + build (yerel NuGet önbelleği):
```powershell
dotnet build tests/bank-twin-v2/BankTwinV2.sln -p:RestoreSources="$env:USERPROFILE\.nuget\packages"
```

Sunucu ASLA ön planda beklenerek çalıştırılmaz; arka planda başlat, test et, kapat:
```powershell
# 1. API ve Web arka planda başlat
$pApi = Start-Process dotnet -ArgumentList 'run','--no-build','--project','tests\bank-twin-v2\src\Bank.Api\Bank.Api.csproj','--urls','http://127.0.0.1:5188' -PassThru -WindowStyle Hidden
$pWeb = Start-Process dotnet -ArgumentList 'run','--no-build','--project','tests\bank-twin-v2\src\Bank.Web\Bank.Web.csproj','--urls','http://127.0.0.1:5199' -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 5

# 2. Doğrulama (Invoke-WebRequest) veya otomatik betik
powershell -ExecutionPolicy Bypass -File tests\bank-twin-v2\verify.ps1

# 3. Süreçleri kapat
Stop-Process -Id $pWeb.Id -Force; Stop-Process -Id $pApi.Id -Force
Get-Process Bank.Api, Bank.Web -ErrorAction SilentlyContinue | Stop-Process -Force
```

## Vaka Seti (corpus.json)
40 etkileşim vakası (OWNER hedefi 35/40):
- 15 Yerel UI (jQuery .on, ViewComponent, TagHelper, modal, akordeon, filtre).
- 16 Form & Link Navigasyonu (Web Controller → Typed HttpClient → API Controller → Service → Repository → DbSet → Tablo).
- 9 Diğer (Inline onclick, select onchange, enter submit, satır tıklama).
Beklenen zincirler kaynak kod satır numaralarıyla EL ile yazılmıştır (ground truth).
