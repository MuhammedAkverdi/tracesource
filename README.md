# TRACE Source

**Bir butona tıklayın; hangi koddan geçip hangi veritabanı tablosuna yazdığını görün.**

TRACE, kurumsal .NET uygulamalarında bir ekran etkileşimini kaynak koda ve veritabanına bağlayan,
tamamen kurum içinde (internetsiz) çalışan bir izlenebilirlik aracıdır.

```text
UI butonu → JS handler → HTTP isteği → Controller action → Servis → Repository → DbSet → TABLO
```

![TRACE Browser: tıklamanın zinciri sağ panelde](docs/img/panel.png)

*Açık kaynak Smartstore uygulamasında "sepete ekle" tıklaması: istek, controller, servis ve yazılan
tablo (`ShoppingCartItem`, UPDATE) dosya ve satır numarasıyla sağ panelde.*

## Hangi soruyu cevaplar

- Bu ekrandaki buton hangi tablolara yazıyor, hangilerini okuyor?
- Bu servisi ya da tabloyu değiştirirsem hangi ekranlar etkilenir?
- Yeni gelen geliştirici, bir ekranın arkasındaki kodu dakikalar içinde nasıl bulur?

## Nasıl çalışır

TRACE iki kaynağı tek zincirde birleştirir ve her halkada hangisinin kullanıldığını yazar.

| Katman | Ne yapar | Panelde etiketi |
|---|---|---|
| **Kod okuma (statik)** | Bütün depoyu tarar (Razor, jQuery, Refit, ASP.NET Core, EF Core); her halkaya 0–1 arası güven verir. | `Kod okuma (güven 0.94)` |
| **Gözlem (çalışma zamanı)** | Uygulamayı `127.0.0.1` üzerinde OpenTelemetry ile başlatır; TRACE Browser'da yapılan gerçek tıklamanın isteğini, action'ını ve SQL tablolarını yakalar. | `Gözlendi` |

- Tıklamanın zinciri panelde yaklaşık 2–3 saniyede görünür; kod okuma ayrıntıları arkadan eklenir.
- Güven 0.90'ın altındaysa halka **"İncele"** diye işaretlenir. Emin olunmayan yerde bağlantı
  kurulmaz; nedeni yazılır.
- Müşteri kodu değiştirilmez, sunucuya ajan kurulmaz, hiçbir veri makineden çıkmaz.

## Temel ilke: yanlış yeşil yok

Yanlış bir "doğrulandı", eksik bir zincirden daha zararlıdır. Bu yüzden:

- Kendi test setlerimizde yüksek güvenle (≥0.90) verilmiş yanlış bağlama sayısı **0** olmak zorundadır;
  bu koşul sağlanmadan hiçbir değişiklik birleştirilmez.
- Yapay zekâ çıktısı kanıt sayılmaz; zincir yalnız kaynak koddan ve gözlenen çalışmadan kurulur.
- Müşterinin kendi kodunda doğruluk ölçülemediği için, belirsiz her halka açıkça "İncele" kalır.

## Kalite kapıları

Her değişiklik, birleştirilmeden önce aşağıdaki kapılardan geçer (v1.8 kaynağı + dalga 1 için sonuçlar):

| Kapı | Sonuç |
|---|---|
| Golden çıktı karşılaştırması | 102 / 102 aynı |
| Sentetik banka ikizi (`tests/bank-twin-v3`, 40 etkileşim) | önceki sürümle bayt düzeyinde aynı |
| Tuzak testleri (yanlış yeşile zorlayan küçük depolar: `ops/lead/traps` altında 174, ayrıca 14 ek tuzak) | hepsi geçti, yüksek güvenli yanlış 0 |
| Bağımsız denetim regresyonu | 554 test, yeni hata 0 |
| Gözlem demoları (açık kaynak uygulamalar) | Smartstore 8 / 8, eShopOnWeb 7 / 7 tıklama |

Geliştirme, yapay zekâ kodlama ajanlarıyla yürütülür; her iş ayrı bir ajan tarafından bağımsız
denetlenir ve ölçümü üçüncü bir taraf yapar. Kodlayan ajan test cevaplarını göremez.

## Bugünkü durum ve sınırlar

- **Hazır:** `TRACE.cmd` ile tek pencereden çalışma, serbest tıklama gözlemi, SQL Server desteği,
  statik tarama raporu, ters indeks (`trace.index/1`) ve IDE'ler için yerel servis (`trace.ide/1`).
- **Geliştiriliyor:** VS Code ve Visual Studio eklentisi (bir metoda ya da tabloya tıklayıp zinciri
  görmek), controller'dan aşağı zincir, .NET 10'a geçiş.
- **Sınırlar:** Yalnız Windows. Gerçek büyük depolarda hiç tıklanmamış butonlar için statik zincir
  çoğunlukla "İncele" kalır; gözlem bu boşluğu tıklanan etkileşimler için kapatır. Büyük bir deponun
  ilk taraması 10–17 dakika sürer. Programlar henüz dijital imzalı değildir.

## Depo yapısı

| Dizin | İçerik |
|---|---|
| `packages/` | Analiz motoru: C#/.NET (Roslyn) ve JS/TS adaptörleri, çok projeli zincir çözümleme, kanıt modeli, CLI |
| `pilot/` | TRACE Browser (WebView2), gözlem altyapısı, çalışma zamanı bileşenleri |
| `scripts/` | Tarama (`trace-map.mjs`), gözlem demosu, paketleme ve doğrulama betikleri |
| `tools/` | Operatör paketi (`bank-measure`: `TRACE.cmd`, kılavuz), ölçüm ve paket araçları |
| `tests/` | Birim ve uçtan uca testler, sentetik banka ikizleri (`bank-twin*`; gerçek kurum verisi içermez) |
| `ops/lead/traps/` | Yanlış yeşile zorlayan tuzak depoları ve koşucusu |
| `docs/` | Kılavuzlar, kurumsal belgeler, indeks ve IDE protokolü |

## Belgeler

- Operatör kılavuzları: [paket kılavuzu](tools/bank-measure/KILAVUZ.md), [statik tarama](docs/KILAVUZ-TRACE-MAP.md), [gözlem](docs/KILAVUZ-GOZLEM.md)
- [Yönetici özeti](docs/kurumsal/yonetici-ozeti.md) · [Güvenlik belgesi](docs/kurumsal/guvenlik-beyaz-kagidi.md) ·
  [Rakip karşılaştırması](docs/kurumsal/rakip-karsilastirma.md)
- Geliştirici: [ters indeks](docs/trace-index.md), [IDE protokolü](docs/trace-ide-protocol.md),
  [kanıt modeli](docs/EVIDENCE_MODEL.md), [mimari RFC](docs/architecture/RFC-001-evidence-graph.md)

## Çalıştırma

Operatörün kullandığı yol pakettir: ZIP açılır, `TRACE.cmd` dosyasına çift tıklanır, kod klasörü ve
proje seçilir, TRACE Browser açılır. Adımlar [paket kılavuzunda](tools/bank-measure/KILAVUZ.md) anlatılır.

Bu depo inceleme amaçlı bir kaynak kopyasıdır. Kaynaktan çalıştırmak Node.js 20+, .NET SDK ve
`node scripts/test-prepare.mjs` ile hazırlanan yerel önbellekleri gerektirir; tek komutluk kurulum
henüz yoktur. Ana komutlar:

```text
node scripts/trace-map.mjs run --repo <kaynak-kökü> --out <yeni-boş-klasör>     statik tarama
node scripts/trace-map.mjs index query --index <klasör> --table <tablo-adı>     ters sorgu
node scripts/observe-demo.mjs --app eshop                                        gözlem demosu
```

## Lisans

© 2026 Muhammed Akverdi. Tüm hakları saklıdır. Kaynak kod inceleme ve değerlendirme amacıyla
paylaşılmıştır; ayrıntı için [LICENSE](LICENSE). Üçüncü taraf bileşenler kendi lisanslarına tabidir.
