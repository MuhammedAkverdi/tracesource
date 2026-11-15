# BankTwin — sentetik banka ikizi (TEST ALANYAPISI)

ASP.NET Core 9 MVC sentetik banka uygulaması ve TRACE ölçüm vaka seti. Ürün kodu değildir;
gerçek banka adı, kodu veya verisi içermez, tüm veri uydurmadır.

## Çalıştırma (internet yok)

Offline restore + build (yalnız yerel NuGet önbelleği):
`dotnet build tests/bank-twin/app/BankTwin.csproj -p:RestoreSources="%USERPROFILE%\.nuget\packages"`

Sunucu ASLA ön planda beklenerek çalıştırılmaz; arka planda başlat, kontrol et, kapat:
```powershell
$env:ASPNETCORE_URLS = 'http://127.0.0.1:5199'
$p = Start-Process dotnet -ArgumentList 'run','--no-build','--project','tests\bank-twin\app\BankTwin.csproj' -PassThru -WindowStyle Hidden
Start-Sleep 8   # Invoke-WebRequest kontrolleri
Get-Process BankTwin -ErrorAction SilentlyContinue | Stop-Process -Force; Stop-Process -Id $p.Id -Force
```
Sayfalar: `/` hesap listesi (filtre + sayfalama), `/accounts/{id}`, `/customers`, `/customers/details/{id}`,
`/transfers`. Doğrulanan durum: 13 GET uç noktası 200; olmayan hesap 404; POST transfer 302→200.

## Mimari

- Controllers → Services → Repositories → `SqlCommand` (stored procedure) → `InMemorySqlGateway`
  (sahte DB; deterministik seed: 12 müşteri, 24 hesap, 192 işlem, 6 transfer şablonu).
- Route: Home/Customers konvansiyonel; Accounts/Transfers attribute (`[Route]`, `[HttpGet]`).
- Frontend: jQuery 3.7.1 yerel kopya, `$.ajax` + `fetch`, satır içi script, `onclick`/`onchange`/
  `onkeyup`/`onblur`, form POST (antiforgery), tag helper, partial, ViewComponent.

## Vaka seti: corpus.json

20 vaka; sayfa, seçici, kategori, beklenen uç nokta ya da `YEREL_UI`, EL ile kaynak koddan
yazılmış beklenen zincir (ground truth; TRACE çıktısı değildir). Kapsam: 8 stored procedure,
5 tablo, 7 kategori (navigation 6, ajax 4, fetch 3, local-ui 4, keyup 1, form-post 1, page-load 1).
Özellik→vaka: işlem geçmişi BT-006/010/011; hesap özeti BT-007; ViewComponent+partial BT-009;
müşteri arama BT-012/013/014; transfer POST BT-019; yerel UI BT-003/004/018/020; dar zincir BT-016.

## Ölçüm (TRACE twin-score koşucusu)

`node tests/bank-twin/run-twin-score.mjs` — E1 akışını (analiz → driver → tarayıcı
segmenti → metrik) banka ikizinde yeniden kullanır: kaynağı deterministik commit ile
`C:/Users/ALİ/Desktop/trace-external/bank-twin-repo` altına kopyalar, offline build eder,
sunucuyu arka planda başlatır (5199), TRACE analizini çalıştırır, 20 vakayı tıklatır ve
kapatır. Çıktılar: `.trace/twin-score/` (receipt/score JSON) +
`docs/evidence/BANK-TWIN-SCORE.md`. Metrik tek başına: `node tests/bank-twin/twin-metrics.mjs`.
Birim test: `node --test tests/bank-twin/twin-metrics.test.mjs`.

## Çıkarılan özellik

EF Core DbContext/DbSet veri erişimi: yerel NuGet önbelleğinde EF Core paketi yok; veri erişimi
tek biçimde ADO.NET SqlCommand + stored procedure çağrısıdır (in-memory gateway ile simüle).
