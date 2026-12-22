# TRACE Source

**Bir butona tıklayın; hangi koddan geçip hangi veritabanı tablosuna yazdığını görün.**

TRACE, kurumsal .NET web uygulamalarında bir ekran etkileşimini kaynak koda ve veritabanı tablosuna
bağlayan bir izlenebilirlik aracıdır. Değişiklik öncesi etki araştıran geliştiriciler ve test uzmanları
içindir; kurumun kendi Windows bilgisayarında çalışır, internet bağlantısı gerektirmez.

```text
UI butonu → JS handler → HTTP isteği → Controller action → Servis → Repository → DbSet → TABLO
```

![TRACE Browser: tıklamanın zinciri sağ panelde](docs/img/panel.png)

*Açık kaynak Smartstore uygulamasında "sepete ekle" tıklaması. İstek, controller ve yazılan tablo
(`ShoppingCartItem`, UPDATE) gözlenmiş; servis halkası kod okumasından gelmiş; buton halkası 0.88 güvenle
"İncele" işaretli.*

## Hangi soruyu cevaplar

- Bu ekrandaki buton hangi tablolara yazıyor, hangilerini okuyor?
- Bu servisi ya da tabloyu değiştirirsem hangi ekranlar etkilenir?
- Bu ekranın arkasındaki kod hangi dosya ve satırlarda?

## Nasıl çalışır

TRACE iki kaynağı tek zincirde birleştirir ve her halkada hangisinin kullanıldığını yazar.

| Katman | Ne yapar | Panelde etiketi |
|---|---|---|
| **Kod okuma (statik)** | Kaynak klasörünü uygulamayı çalıştırmadan okur (Razor, JavaScript/jQuery, Refit, ASP.NET Core rotaları, bağımlılık kayıtları, EF Core); her halkaya 0–1 arası güven puanı verir. | `Kod okuma (güven 0.94)` |
| **Gözlem (çalışma zamanı)** | Uygulamayı `127.0.0.1` üzerinde OpenTelemetry ile başlatır; TRACE Browser'da yapılan gerçek tıklamanın isteğini, action'ını ve SQL tablolarını yakalar. | `Gozlendi` |

- Gözlenen zincir tıklamadan yaklaşık 2–3 saniye sonra panele gelir; kod okuma ayrıntıları arkadan eklenir.
- Güveni 0.90'ın altındaki kod okuma halkası **"İncele"** diye işaretlenir ve gerekçesi yazılır.
  Çözülemeyen halka tahminle doldurulmaz.
- Güven puanı kuralların verdiği bir puandır; olasılık ya da doğruluk garantisi değildir.

Desteklenen ve kısmen desteklenen kod kalıplarının tam listesi:
[doğruluk ve sınırlar belgesi](tools/bank-measure/DOGRULUK-VE-SINIRLAR.md).

## Temel ilke: yanlış yeşil yok

Yanlış bir "doğrulandı", eksik bir zincirden daha zararlıdır. Bu yüzden:

- Kendi test setlerimizde yüksek güvenle (≥0.90) verilmiş yanlış bağlama için kabul edilen sayı **0**'dır;
  tuzak koşucusu bir tane bile bulursa hatayla çıkar.
- Yapay zekâ çıktısı kanıt sayılmaz; zincir yalnız kaynak koddan ve gözlenen çalışmadan kurulur.
- Motor, test vakalarındaki beklenen cevapları okumaz; yalnız vaka kimliği, sayfa, seçici, etkileşim ve
  kaynak konumu alanlarını alır.
- Müşterinin kendi kodunda doğruluk ölçülemediği için, belirsiz her halka açıkça "İncele" kalır.

## Ölçümler

Sonuçlar 10 Kasım 2026 tarihli [1.8.0 belgesinden](tools/bank-measure/DOGRULUK-VE-SINIRLAR.md) alınmıştır
ve geliştiricinin kendi ölçümüdür. Ham koşu çıktıları ve bağımsız bir doğrulama kaydı bu depoda yoktur.
Bu kopya 1.8.0'dan sonraki ilk geliştirme dalgasını da içerir.

| Ölçüm | Bu depodaki karşılığı | 1.8.0 sonucu |
|---|---|---|
| Golden çıktı karşılaştırması | `scripts/golden-check.mjs`, `tests/golden` (102 kayıt) | 102 / 102 aynı |
| Sentetik banka ikizi | `tests/bank-twin-v3` (kurgusal uygulama, 40 etkileşim) | 40 / 40 zincir ≥0.90 |
| Yanlış yeşile zorlayan tuzaklar | `ops/lead/traps` (174 tuzak) | 188 / 188 geçti, yüksek güvenli yanlış 0 (ek 14 tuzak bu kopyada yok) |

İlk dalgayla birlikte geliştiricinin bildirdiği, ama **koşu kaydı bu depoda bulunmayan** sonuçlar:

- Bağımsız denetim regresyonu: 554 test, yeni hata 0
- Gözlem demoları (`scripts/observe-demo.mjs`): Smartstore 8 / 8, eShopOnWeb 7 / 7 tıklama

Geliştirme, yapay zekâ kodlama ajanlarıyla yürütülür.

## Bugünkü durum ve sınırlar

**Bu depoda olanlar:** `TRACE.cmd` ile tek pencereden çalışma, serbest tıklama gözlemi, SQL Server
ifadelerinden tablo çıkarma, statik tarama raporu, ters indeks (`trace.index/1`) ve IDE'ler için yerel
servis (`trace.ide/1`).

**Henüz olmayanlar:** VS Code ve Visual Studio eklentisi (yalnız bağlanacakları yerel servis var) ve
.NET 10'a geçiş. 1.8.0 paketi, Microsoft desteği 10 Kasım 2026'da biten .NET 9 çalışma zamanını taşır.

**Sınırlar:**

- Yalnız Windows x64 (10, 11 veya Server 2019+). TRACE Browser için WebView2 Runtime gerekir.
- Gerçek depolarda, hiç tıklanmamış butonlar için statik zincir çoğunlukla "İncele" kalır: 1.8.0 ölçümünde eShopOnWeb'deki 58 adayın ve
  nopCommerce'teki 8626 adayın hiçbiri 0.90'a ulaşmadı; Smartstore taraması hatayla durdu. Gözlem bu
  boşluğu yalnız tıklanan etkileşimler için kapatır.
- Tarama süresi depoya göre değişir: aynı ölçümde eShopOnWeb 31–46 saniye, nopCommerce 105 saniye sürdü;
  Smartstore yaklaşık 10 dakika sonra durdu.
- Gözlem, uygulamanın önceden derlenmiş olmasını ister; belgelenen aralık .NET 5–9'dur. .NET Framework
  uygulamaları yalnız `--exe` veya `--vs` ile başlatılır.
- Gözlemde SQL testleri SQL Server ve SQLite ifadelerini kapsar; SQL Server testleri canlı sunucuyla
  değil, hazır ifade metinleriyle yapılır.
- iframe içi tıklama, çoklu sekme, çift tıklama ve geri/ileri gezinme doğrulanmamıştır.
- TRACE'in kendi programları henüz dijital imzalı değildir.

## Güvenlik ve gizlilik

- **Gözlemde tıkladığınız işlem gerçekten çalışır.** Uygulama kendi bağlantı ayarıyla açılır; kayıt
  silen veya para aktaran bir düğme veritabanını değiştirir. Yalnız test veritabanıyla kullanın.
- Müşterinin kaynak klasörüne yazılmaz; paket veya çıktı klasörü bu klasörün içindeyse araç durur.
- Sunucuya servis kurulmaz. OpenTelemetry yalnız TRACE'in başlattığı uygulama sürecine yüklenir; alıcı
  yalnız `127.0.0.1` adresini dinler.
- Raporlar bilgisayarda kalır. Dışarıya verilebilecek olanlar yalnız sayaç ve motor kimliği taşıyan özet
  dosyalarıdır; TRACE bunları kendisi göndermez.
- Ham gözlem dosyaları SQL metni içerebilir. Oturum sonunda silinir; pencere zorla kapatılırsa sonraki
  açılışa kadar diskte kalabilir.
- İki istisna: hazır derleme yokken kopyada derleme seçilirse NuGet erişimi gerekebilir; TRACE Browser
  yazılan her http/https adresini açar ve uygulamanın kendi dış isteklerini engellemez.

Kurumun bunu kendi ağında sınaması için [sıfır dış ağ test yöntemi](docs/kurumsal/sifir-ag-kanit-testi.md)
vardır; belge yöntemi anlatır, sonuç içermez.

## Depo yapısı

| Dizin | İçerik |
|---|---|
| `packages/` | Analiz motoru: C#/.NET (Roslyn) ve JS/TS adaptörleri, çok projeli zincir çözümleme, kanıt modeli, CLI |
| `pilot/` | TRACE Browser (WebView2), gözlem altyapısı, çalışma zamanı bileşenleri |
| `scripts/` | Tarama (`trace-map.mjs`), gözlem demosu, paketleme ve doğrulama betikleri |
| `tools/` | Operatör paketi (`bank-measure`: `TRACE.cmd`, kılavuz), ölçüm ve paket araçları |
| `tests/` | Birim ve uçtan uca testler, sentetik banka ikizleri (`bank-twin*`; gerçek kurum verisi içermez) |
| `ops/lead/traps/` | Yanlış yeşile zorlayan tuzak depoları ve koşucusu |
| `apps/`, `services/` | React ve Java/Spring demo uygulamaları, tarayıcı DevTools eklentisi, Java indeksleyici |
| `docs/` | Kılavuzlar, kurumsal belgeler, indeks ve IDE protokolü |

## Belgeler

- Operatör kılavuzları: [paket ve gözlem kılavuzu](tools/bank-measure/KILAVUZ.md), [statik tarama](docs/KILAVUZ-TRACE-MAP.md)
- [Doğruluk ve sınırlar](tools/bank-measure/DOGRULUK-VE-SINIRLAR.md) · [Değişiklik günlüğü](tools/bank-measure/CHANGELOG.md)
- [Yönetici özeti](docs/kurumsal/yonetici-ozeti.md) · [Güvenlik belgesi](docs/kurumsal/guvenlik-beyaz-kagidi.md) ·
  [Rakip karşılaştırması](docs/kurumsal/rakip-karsilastirma.md) (kendi değerlendirmemiz; bazı kalemler "doğrulanmalı" etiketli)
- Geliştirici: [ters indeks](docs/trace-index.md), [IDE protokolü](docs/trace-ide-protocol.md),
  [mimari RFC](docs/architecture/RFC-001-evidence-graph.md),
  [kanıt durumları](docs/EVIDENCE_MODEL.md) (İngilizce; JSX/Spring hattı için yazılmış, güven puanını anlatmaz)

## Çalıştırma

Operatörün kullandığı yol pakettir: ZIP açılır, `TRACE.cmd` dosyasına çift tıklanır, kod klasörü ve
proje seçilir, TRACE Browser açılır. "Hazır — tıklayabilirsiniz" yazısından sonra uygulamadaki düğmelere
tıklanır. Adımlar [paket kılavuzunda](tools/bank-measure/KILAVUZ.md) anlatılır. Paketin kendisi bu depoda yoktur.

Bu depo inceleme amaçlı bir kaynak kopyasıdır; tek komutluk kurulum yoktur. Statik taramayı kaynaktan
çalıştırmak Node.js 18.16+, .NET SDK 8+ ve `packages/frontend-instrumenter` altında kurulu TypeScript
(`npm ci`) gerektirir. Komutlar depo kökünden verilir; çıktı klasörü taranan kaynağın dışında olmalıdır:

```text
node scripts/trace-map.mjs run --repo <kaynak-kökü> --out <yeni-boş-klasör>     statik tarama
node scripts/trace-map.mjs index query --index <klasör> --table <tablo-adı>     ters sorgu
node scripts/trace-map.mjs serve --index <klasör> --repo <kaynak-kökü>          IDE servisi
```

Gözlem ve testlerin bir kısmı bu kopyada olmayan yerel bileşenler ister: hazır bir `.nuget-cache` ve
OpenTelemetry .NET Auto-Instrumentation 1.17.0. `scripts/test-prepare.mjs` bunları indirmez.
`scripts/observe-demo.mjs` geliştiricinin bilgisayarındaki sabit yolları kullandığı için başka bir
bilgisayarda olduğu gibi çalışmaz.

## Lisans

© 2026 Muhammed Akverdi. Tüm hakları saklıdır. Bu depo açık kaynak lisanslı değildir: kod ve belgeler
yalnız inceleme ve değerlendirme amacıyla görüntülenebilir; yazılı izin olmadan kopyalanamaz,
değiştirilemez, dağıtılamaz ve hiçbir ürün ya da hizmette kullanılamaz. Ayrıntı için [LICENSE](LICENSE).
Üçüncü taraf bileşenler kendi lisanslarına tabidir.
