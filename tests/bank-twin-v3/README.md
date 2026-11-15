# BankTwin v3 — Sentetik Banka İkizi (TEST ALTYAPISI)

Gerçek banka profiline (D-039 ve Refit / EF Core eki) göre uyarlanmış ASP.NET Core 9
(Web MVC + Web API + UiKit + Bank.Core RCL) sentetik ikiz ve 40 vakalık TRACE ölçüm seti.
Ürün kodu değildir; gerçek banka adı, kodu veya hassas veri içermez.

## Banka Profili Uyumu (D-039 ve Ekler)
- **Refit 8.0.0**: Bank.Web → Bank.Api iletişimi Refit arayüzleri (`IBankApi`) ve `AddRefitClient<T>()` ile yapılır.
- **Gerçek EF Core 9.0.9**: `BaseDbContext` türetimi, `DbSet<T>`, `IEntityTypeConfiguration<T>` ve `ToTable("...")`.
- **Bank.Core Dış DLL (RCL)**: `BaseController`, `BaseApiController`, `BaseDbContext`, ViewComponent'ler ve jQuery 3.7.1 RCL static web asset (`_content/Bank.Core/lib/jquery.min.js`).
- **Frontend Navigasyon**: `location.href` yönlendirmeleri (inline `onclick` ve jQuery `.on` içinde).
- **Attribute Route**: Tüm controller'lar attribute route kullanır.

## Çalıştırma (İnternet Yok, Offline)

Offline derleme (yerel NuGet önbelleği):
```powershell
dotnet build tests/bank-twin-v3/BankTwinV3.sln -c Release -p:RestoreSources="$env:USERPROFILE\.nuget\packages"
```

Sunucu ASLA ön planda beklenerek çalıştırılmaz; arka planda başlat, test et, kapat:
```powershell
# 1. API ve Web arka planda başlat
$pApi = Start-Process dotnet -ArgumentList 'run','--no-build','--project','tests\bank-twin-v3\src\Bank.Api\Bank.Api.csproj','--urls','http://127.0.0.1:5188' -PassThru -WindowStyle Hidden
$pWeb = Start-Process dotnet -ArgumentList 'run','--no-build','--project','tests\bank-twin-v3\src\Bank.Web\Bank.Web.csproj','--urls','http://127.0.0.1:5199' -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 3

# 2. Test / Ölçüm
node tests/bank-twin/run-twin-score.mjs --v3

# 3. Süreçleri kapat
Stop-Process -Id $pWeb.Id, $pApi.Id -Force -ErrorAction SilentlyContinue
Get-Process Bank.Api, Bank.Web -ErrorAction SilentlyContinue | Stop-Process -Force
```

## Vaka Seti (corpus.json)
40 etkileşim vakası:
- 15 Yerel UI (jQuery .on, ViewComponent, TagHelper, modal, akordeon, filtre).
- 15 Navigasyon (Web Controller → Refit IBankApi → API Controller → Service → Repository → DbSet → EntityTypeConfiguration → Tablo).
- 10 Diğer (Inline onclick, select onchange, enter submit, kart/satır tıklama, location.href).
Beklenen zincirler kaynak kod satır numaralarıyla elle yazılmıştır (ground truth).

## UI Şablon Kaynak Ground Truth (template-source-gt.json)

Her 40 corpus vakası için tıklanan ham UI öğesinin (raw target; ata/form değil) Razor şablonundaki bağımsız kaynak konumu `tests/bank-twin-v3/template-source-gt.json` dosyasındadır.

- **Kapsam**: 40/40 vaka CONFIRMED, 0 UNKNOWN, WRONG CONFIRMED = 0.
- **Şema**: `{ file, line, column, templateScope, loop }`
  - `column`: Başlangıç `<` etiketinin sıfır tabanlı UTF-16 sütun indisi.
  - `templateScope`: `"page"` (31), `"partial"` (8), `"taghelper-output"` (1).
  - `loop`: Öğenin `@foreach` döngüsü içinde olup olmadığı (10 loop=true, 30 loop=false).
- **Tag Helper Çıktısı (BT2-011)**: Şablonda literal `<button>` yoktur; `BankAlertTagHelper` tarafından üretilir. Konum olarak `<bank-alert>` kullanım satırı (`NotificationAlerts/Default.cshtml:6`) ve `templateScope: "taghelper-output"` verilmiştir.
- **Corpus Hataları / Ayrışmaları (Corpus değiştirilmedi)**:
  - `BT2-012`: Corpus line 54 kardeş butonu (`#btn-quick-amount-2500`) gösteriyordu; gerçek hedef `#btn-quick-amount-100` satır 51'dedir.
  - `BT2-020`: Corpus line 14 ata formu (`#form-account-settings`) gösteriyordu; gerçek ham buton `#btn-save-account-settings` satır 25'tedir.
  - `BT2-024`: Corpus line 34 ata formu (`#form-update-card-limit`) gösteriyordu; gerçek ham buton `#btn-submit-card-limit` satır 39'dadır.
  - `BT2-025`: Corpus line 46 ata formu (`#form-freeze-card`) gösteriyordu; gerçek ham buton `#btn-toggle-card-freeze` satır 47'dedir.
  - `BT2-026`: Corpus line 25 ata formu (`#form-main-transfer`) gösteriyordu; gerçek ham buton `#btn-confirm-transfer-submit` satır 79'dadır.
  - `BT2-027`: Corpus line 115 ata formu (`#form-quick-transfer`) gösteriyordu; gerçek ham buton `#btn-submit-quick-transfer` satır 129'dadır.
  - `BT2-011`: Corpus line 6'da literal `button.alert-dismiss-btn` belirtiyordu; şablonda tag helper `<bank-alert>` yer alır.
- **Doğrulama**: `node tests/bank-twin-v3/validate-template-source-gt.mjs` (40/40 PASS).

