# TRACE — Doğruluk Ölçümleri ve Bilinen Sınırlar

Ürün: TRACE · Sürüm: `1.8.0` · Tarih: 10 Kasım 2026

## 1. Temel Doğruluk İlkesi (`WRONG CONFIRMED = 0`)

TRACE, kullanıcı arayüzünden (`UI`) veritabanı tablosuna (`TABLE`) uzanan yazılım zincirini deterministik derleyici (Roslyn AST + SemanticModel), TypeScript/JavaScript AST ve EF Core model kurallarıyla analiz eder.

- **Ölçülen ve ölçülemeyen:** Kendi test setlerimizde (bölüm 3) yüksek güvenli yanlış bağlama 0'dır (`WRONG CONFIRMED = 0`). Sizin kodunuzda bu sayı ölçülemez; çünkü doğru cevabı bilmeden bir bağlamanın yanlış olduğunu saptayamayız. Bu yüzden emin olmadığımız yerde zinciri yüksek güvenle göstermez, **`İNCELE`** gösteririz. Eksik, belirsiz veya çelişkili kanıt bulunan halkalar düşük güven puanıyla (`< 0.90`) işaretlenir.
- **Tahmin Yasağı (Fail-Closed):** İsim benzerliği, yapay zeka tahmini veya olasılıksal çıkarım kullanılmaz.
- **Sorumluluk Sınırı:** Üretilen güven puanları (`STATIC_ESTIMATE`), kaynak koddaki statik bağların yapısal kesinlik derecesini gösterir; çalışma zamanı çağrı/SQL kanıtı veya doğruluk garantisi değildir. Tarama özetindeki `CONFIRMED=0` satırı da bunu söyler: statik tarama kesin (kanıtlanmış) sonuç üretmez.

---

## 2. Desteklenen Mimari ve Kod Kalıpları

| Katman | Desteklenen Kalıplar (Yüksek Güven `>= 0.90` Adayı) | Kısmi / Düşük Güven (`< 0.90` — `İNCELE`) |
|---|---|---|
| **UI & Şablon (Razor / HTML)** | `.cshtml` MVC View, Razor Pages (`@page "/rota"`), Layout (`_ViewStart`), Partial, TagHelper (`asp-controller`, `asp-action`, `asp-page`, `asp-page-handler`, `asp-route-*`), kaynak veya saf RCL `ViewComponent`, `<form>`, `<button>`, `<a>`, `[data-href]` | Çoklu eşleşen CSS seçicileri (`SELECTOR_NON_UNIQUE`), dinamik view adı (`View(degisken)`), kaynağı görünmeyen karmaşık DLL ViewComponent gövdeleri |
| **İstemci Etkileşimi (JS / TS)** | jQuery (`.on`, `.click`, `.change`, `.submit`), Vanilla DOM (`addEventListener`, `getElementById`, `querySelector`), satır içi `onclick` tekil fonksiyon çağrısı, `fetch`, `$.ajax`, `$.get`/`$.post`, `location.href` | Koşullu/ölü dal içindeki olay kayıtları (`JQUERY_REGISTRATION_CONDITIONAL`), birden fazla aynı adlı JS fonksiyonu (`NAMED_HANDLER_AMBIGUOUS`), dinamik URL birleştirme |
| **Web → API Geçişi** | Attribute routing (`[Route]`, `[HttpGet]`, `[HttpPost]` vb.), konvansiyonel MVC rotaları (`MapControllerRoute`), Minimal API (`MapGet`/`MapPost`), **Refit** arayüzleri (`[Get]`, `[Post]` + `AddRefitClient<T>`), `HttpClient` / `IHttpClientFactory` (tekil `BaseAddress` ile) | Çelişkili ortam (`appsettings.*.json`) adresleri, çalışma zamanında değiştirilen `RequestUri`, özel `IRouteProvider` veya eklenti tabanlı dinamik rotalar |
| **Servis ve DI Katmanı** | `AddScoped`, `AddTransient`, `AddSingleton` (kapalı/açık generic ve `typeof` dahil), constructor enjeksiyonu, tekil arayüz → sınıf metot imzası, yerel DLL metadata ve 63 çevrimdışı `reference-packs` paketi | Aynı arayüz için birden fazla DI kaydı (`DI_MULTIPLE_IMPLEMENTATIONS`), çalışma zamanı lambda/factory (`sp => ...`) kayıtları |
| **Veri Katmanı (EF Core)** | `DbContext` (`DbSet<T>`, `Set<T>()`), `IEntityTypeConfiguration<T>.Configure`, `OnModelCreating` / `ToTable`, LINQ sorguları ve aynı örnekte `SaveChanges` / `SaveChangesAsync` (`READ`, `INSERT`, `UPDATE`, `DELETE`) | Bağsız `SaveChanges`, farklı `DbContext` örnekleri arası varlık taşıma, dinamik ham SQL / saklı yordam (Stored Procedure) çağrıları |

---

## 3. Doğrulama ve Ölçüm Sonuçları

### A. İç Doğrulama, Altın Regresyon ve Negatif Tuzak Setleri

| Doğrulama Paketi | Kapsam ve İçerik | Vaka / Test Sayısı | Sonuç | Yüksek güvenli yanlış bağlama |
|---|---|---:|---|---|
| **Kurumsal Banka Referans Uygulaması** | 4 projeli (.NET Web + Ortak UI RCL + API + Core/EF Core), jQuery + Refit + Attribute Route + `IEntityTypeConfiguration` | `40` zincir (`24` veri katmanlı) | `40 / 40` tam zincir `>= 0.90`, `24 / 24` veri zinciri `>= 0.90` | `0` |
| **Altın Regresyon Paketleri (`golden-check`)** | Rota, Razor, TagHelper, RCL, Refit, HttpClient, DI, EF Core ve kısmi paket referansı senaryoları | `102` vaka | `102 / 102` birebir eşleşme (`DÜŞÜŞ = 0`, `YAPI FARKI = 0`) | `0` |
| **Adversarial Tuzak Setleri (`traps` + `traps-ext1`)** | Gölgelenmiş değişkenler, sahte/çakışan rotalar, belirsiz DI/overload, yanıltıcı tablo/metot adları | `188` tuzak (`174` + `14`) | `188 / 188 PASS` (`HIGH_WRONG = 0`) | `0` |
| **Taşınabilir Tarayıcı ve Panel (`TRACE_BROWSER.exe --test-suite`)** | Sağ panel kart görünümü, canlı DOM/istek gözlemi, form sahipliği ve güvenlik/izolasyon testleri | `1822` test | `1822 / 1822 PASS` (`FAILED = 0`) | `0` |

### B. Açık Kaynak Gerçek Dünya Projeleri (`wild/OZET.md` — Salt Okunur Ölçüm)

Standart kurumsal C#/.NET mimarisi dışındaki açık kaynak projelerde yapılan çevrimdışı tarama ölçümlerimizde, desteklenmeyen kalıplarda yüksek güvenli yanlış bağlama gözlenmemiştir. Bu ölçüm yalnız aşağıdaki projeleri kapsar; sizin kodunuz için sonuç ayrıca doğrulanamaz:

| Proje | Mimari Özellikler | Kaynak (`.cs` / `.cshtml`) | Süre | Aday Sayısı | `>= 0.90` | `PAGE_UNKNOWN` | Yüksek güvenli yanlış bağlama | Teknik Açıklama ve Gözlenen Sınır |
|---|---|---:|---:|---:|---:|---:|---:|---|
| **eShopOnWeb** (Microsoft) | Razor Pages + MVC + MediatR + EF Core | `254 / 48` | `31–46 sn` | `58` | `0` | `25` | `0` | Parametresiz `@page` şablonları ve çözülemeyen yardımcı/log dalları nedeniyle zincirler güvenli biçimde `0.000 — İncele` olarak raporlanır. İlk ölçümde 49 aday ve 33 `PAGE_UNKNOWN` görülmüştü; tablo güncel ölçümü gösterir. |
| **nopCommerce** | MVC + Özel `IRouteProvider` + Eklenti Mimarisi | `3665 / 986` | `105 sn` | `8626` | `0` | `8626` | `0` | Rotalar çalışma zamanında eklenti ve özel rota sağlayıcı sınıflarından kurulduğu için statik URL uydurulmaz; tüm adaylar `PAGE_UNKNOWN` kalır. |
| **Smartstore** | Çok Modüllü MVC + Dinamik Tema Motoru | `3381 / 863` | `~10 dk` | `-` | `-` | `-` | `-` | Tarama `CONF_MAP_FAILED` ile durdu; sonuç üretilmediği için aday ve yanlış-bağlama sayısı ölçülemedi. Çoklu dinamik modül ağacı çevrimdışı analiz sınırlarını aştığında araç tahmin yürütmez. |

---

## 4. Bilinen Sınırlar

1. **Özel ve Çalışma Zamanı Yönlendirme (`PAGE_UNKNOWN`):** Veritabanından, eklenti dizinlerinden veya özel `IRouteProvider` sınıflarından çalışma zamanında üretilen rotalar statik analizle kanıtlanamaz.
2. **MediatR / Dinamik İstek Hattı (`PipelineBehavior`) ve Çoklu DI:** Çağrı hedefinin çalışma zamanı DI konteynerinde birden fazla somut sınıfa veya dinamik boru hattına bağlandığı durumlarda zincir güveni `<= 0.65` (`İNCELE`) tavanında tutulur.
3. **Derlenmiş Harici DLL Gövdeleri:** Kaynak kodu verilmeyen ve yalnızca derlenmiş DLL olarak bulunan üçüncü taraf/kurum içi paketlerde metot imzası ve kalıtım doğrulanır; ancak metot içindeki görünmeyen tablo/HTTP etkisi tahmin edilmez (`DLL_BODY_UNAVAILABLE`). Canlı tıklamada tekil UI + HTTP isteği gözlenirse yalnız kompozisyon halkası en çok `0.90` olur.
4. **Dosya ve Bellek Tavanları:** Performans ve güvenlik için 16 MiB üstü kaynak dosyaları (`CONF_MAP_FILE_LIMIT`), 64 MiB üstü DLL dosyaları (`CONF_MAP_BIN_FILE_LIMIT`) ve 2048 adedi aşan DLL envanterleri (`CONF_MAP_METADATA_LIMIT`) otomatik sınırlandırılır.
