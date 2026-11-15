# TRACE — Güvenlik ve Mimari Beyaz Kâğıdı (Security White Paper)

**Sürüm:** 1.8.0 · **Tarih:** Kasım 2026  
**Hedef Kitle:** Kurum Bilgi Güvenliği, Siber Güvenlik Değerlendirme, BT Operasyon ve Risk Ekipleri  
**Teknik Dayanaklar:**  
- `release/TRACE-v1.8.0/KILAVUZ.md`
- `release/TRACE-v1.8.0/DOGRULUK-VE-SINIRLAR.md`
- `release/TRACE-v1.8.0/THIRD-PARTY-NOTICES.txt`
- `release/TRACE-v1.8.0/VERSION.json`
- `packages/cli/src/trace-map/otlp-http-receiver.js`
- `packages/cli/src/trace-map/observe-launcher.js`
- `packages/cli/src/trace-map-report.js`

---

## 1. Giriş ve Temel Güvenlik İlkeleri

TRACE, kurum içinde geliştirilen .NET tabanlı kurumsal uygulamalarda değişiklik etki analizi yürütmek üzere tasarlanmış, tamamen kurum içinde (on-premises) ve çevrimdışı çalışan bir analiz aracıdır. Aracın tasarımında şu değişmez güvenlik ilkeleri esas alınmıştır `[KILAVUZ.md §2, §5]`:

1. **Sıfır Dış Ağ Erişimi:** İnternete veya kurum dışındaki herhangi bir ağ kaynağına hiçbir bağlantı açılmaz.
2. **Müşteri Deposuna Salt Okunur Erişim:** Müşterinin kaynak kod deposuna hiçbir dosya yazılmaz, kaynak kod ve konfigürasyon dosyaları değiştirilmez `[KILAVUZ.md §5, §8.3]`.
3. **Veri Minimizasyonu:** Kaynak kod metinleri, dosya yolları, iş mantığı ve veritabanı şemaları kurum ortamında kalır; dışarıya yalnızca onaylı sayısal sayaçlar çıkar `[KILAVUZ.md §5]`.
4. **En Düşük Ayrıcalık:** Çalışmak için işletim sistemi düzeyinde yönetici (`Administrator`) yetkisi gerekmez `[KILAVUZ.md §2]`.

---

## 2. Sistem Mimarisi ve Süreç İzolasyonu

TRACE paketi, Windows x64 işletim sistemi üzerinde aşağıdaki izole süreçlerden oluşur `[THIRD-PARTY-NOTICES.txt §1-§4; KILAVUZ.md §2, §8.1]`:

| Süreç Adı | Yürütülebilir Dosya | Rol ve Görev | Yetki Düzeyi |
|---|---|---|---|
| **Ana Başlatıcı** | `TRACE.cmd` / CMD | Operatör arayüzü, klasör ve proje seçimi | Standart Kullanıcı |
| **TRACE CLI Motoru** | `trace-map/runtime/node/node.exe` (v24.18.0) | Statik analiz orkestrasyonu, oturum yönetimi, yerel OTLP alıcısı | Standart Kullanıcı |
| **C# Roslyn İşçisi** | `ConfidenceEngineWorker.exe` (`dotnet.exe`) | Roslyn AST ve semantik model analizi, EF Core model çözümleme | Standart Kullanıcı |
| **Gözlem Tarayıcısı** | `pilot/browser/TRACE_BROWSER.exe` | Microsoft Edge WebView2 tabanlı kullanıcı arayüzü ve sağ panel | Standart Kullanıcı |
| **Hedef Kurum Uygulaması** | Kurumun Web/API süreçleri | Gözlem modunda yerel olarak çalıştırılan hedef uygulama | Standart Kullanıcı |

### Dinlenen Yerel Portlar ve Ağ Yüzeyi
TRACE bileşenleri dış ağa kesinlikle açılmaz. Yalnızca aşağıdaki yerel adreslerde dinleme yapılır `[KILAVUZ.md §6:83, §8.4:153]`:
- **Pilot Oturum Portu:** `127.0.0.1:8082` (oturum anahtarı doğrulamalı).
- **Yerel OTLP/HTTP Alıcısı:** `127.0.0.1:14318` (veya işletim sisteminden alınan boş bir dinamik loopback portu). Dış IP veya `0.0.0.0` bağlanma talepleri `OBSERVE_H3_EXPORTER_HOST_FORBIDDEN` hatası ile anında reddedilir `[KILAVUZ.md §8.4:153, §8.7:186]`.

### Dosya Yaşam Döngüsü ve Temizlik
- **Müşteri Kaynak Deposu:** Salt okunur. Paket veya çıktı dizini müşteri deposu ile çakışırsa analiz başlamaz (`CONF_MAP_OUTPUT_OVERLAP`) `[KILAVUZ.md §5:56, §6:70]`.
- **Geçici Çalışma Dizini:** Tüm geçici dosyalar kullanıcı profilinde `%LOCALAPPDATA%\TRACE\` altında saklanır `[KILAVUZ.md §5:58, §8.4:154]`.
- **Span Dosyaları:** Çalışma zamanında üretilen ham iz dosyaları (`otel-spans.jsonl`), oturum sonlandırıldığında varsayılan olarak otomatik silinir (`observe-launcher.js:1663-1664; KILAVUZ.md §8.4:155`).
- **Tam Kaldırma:** Paket kökündeki `KALDIR.cmd` betiği çalıştırıldığında, `%LOCALAPPDATA%\TRACE` dizini ve yerel tüm geçici kayıtlar sistemden tamamen temizlenir `[KILAVUZ.md §7:89-98]`.

---

## 3. Veri Akış Şeması (Data Flow Diagram)

Aşağıdaki şemada, TRACE bileşenleri arasındaki veri hareketleri, süreç sınırları ve kurum dışına veri çıkış kısıtı gösterilmektedir:

```mermaid
flowchart TD
    subgraph KurumiciOrtam["KURUM İÇİ ORTAM (Air-Gapped / Çevrimdışı Makine)"]
        User["Geliştirici / Test Uzmanı"]
        
        subgraph KaynakDepo["Müşteri Kaynak Deposu (SALT OKUNUR)"]
            Src[".cs / .cshtml / .csproj / appsettings.json"]
        end

        subgraph TRACEPaket["TRACE Çalışma Zamanı Süreçleri"]
            CLI["TRACE Motoru (node.exe)"]
            Worker["Roslyn Analiz İşçisi (ConfidenceEngineWorker.exe)"]
            OTLPRec["Yerel OTLP Alıcısı (127.0.0.1:14318)"]
            Browser["TRACE Browser (WebView2)"]
        end

        subgraph HedefUygulama["Hedef Web/API Uygulaması"]
            AppInstance["Uygulama Süreci (Localhost) + OTel Profiler"]
            TestDB[("Test / Geliştirme Veritabanı")]
        end

        subgraph YerelDisk["Yerel Kullanıcı Alanı (%LOCALAPPDATA%\\TRACE)"]
            LocalCache["Önbellek & Raporlar (rapor.html, zincirler.json)"]
            SpanFiles["Geçici Span Dosyaları (Kapanışta Silinir)"]
        end
    end

    subgraph DisDunya["KURUM DIŞINA ÇIKIŞ (Güvenlik İncelemesine Tabi)"]
        OzetDosyasi["Yalnızca İzin Listeli Sayaç Özeti: TRACE-MAP-OZET.txt"]
    end

    %% Akışlar
    User -->|"1. Başlatır (TRACE.cmd)"| CLI
    CLI -->|"2. Salt okunur tarar"| Src
    CLI <-->|"3. AST & Semantik Model"| Worker
    CLI -->|"4. Ön izleme & panel"| Browser
    
    User -->|"5. Gerçek tıklama"| Browser
    Browser -->|"6. HTTP İsteği (W3C traceparent damgalı)"| AppInstance
    AppInstance -->|"7. SQL Sorgusu"| TestDB
    AppInstance -->|"8. Telemetri Spans (Yalnızca 127.0.0.1)"| OTLPRec
    OTLPRec -->|"9. İşlenmiş olaylar"| CLI
    
    CLI -->|"10. Yerel rapor yazar"| LocalCache
    OTLPRec -.->|"Geçici span kaydı"| SpanFiles
    
    LocalCache -.->|"KAYNAK KOD, SQL, PII ÇIKIŞI YASAKTIR"| DisDunya
    LocalCache -->|"11. Sıkı Denetim / Allowlist Filtresi"| OzetDosyasi
```

---

## 4. Makineden Ne Çıkar? (Veri Minimizasyonu ve Çıkış Kontrolü)

Kurum dışına veya TRACE geliştiricisine teknik destek amacıyla gönderilebilecek veriler sıkı bir **izin listesi (allowlist)** filtresine tabidir `[KILAVUZ.md §5:59, §8.4:156; packages/cli/src/trace-map-report.js]`:

- **Kurum Dışına Çıkışı YASAK Olanlar:** Müşteri kaynak kodu, dosya yolları, metot/sınıf adları, URL şablonları, CSS seçicileri, SQL sorgu metinleri, veritabanı bağlantı dizgeleri, kullanıcı parolaları, tokenlar, çerezler veya kişisel veriler (PII). Bu verileri içeren `rapor.html`, `zincirler.json` ve `cases.json` dosyaları kesinlikle kurum içinde kalır `[KILAVUZ.md §5:58]`.
- **Paylaşılabilecek Tek Dosya (`TRACE-MAP-OZET.txt`):** Yalnızca genel sayısal sayaçlar (ör. taranan toplam aday sayısı, tamamlanan zincir sayısı, süre) ve tekil 40-haneli SHA motor kimliğini (`MOTOR_SHA=...`) içerir `[KILAVUZ.md §5:59; packages/cli/src/trace-map-report.js]`. Dosyada izin listesi dışı tek bir satır dahi algılanırsa oturum `PRIVACY_VIOLATION_OZET` hatası ile kendiliğinden durdurulur `[KILAVUZ.md §8.4:156, §8.7:187]`.

---

## 5. Kısa Tehdit Modeli (STRIDE Matrisi)

TRACE'in çalışma modeli için yürütülen tehdit modelleme analizi aşağıda özetlenmiştir:

| Tehdit Unsuru / Bileşen | STRIDE Kategorisi | Olası Tehdit Senaryosu | Mevcut Koruma ve Mimari Kontrol |
|---|---|---|---|
| **Profiler Yükleme** (`CORECLR_ENABLE_PROFILING`) | **Tampering / Elevation of Privilege** | Hedef .NET sürecine izinsiz kod veya DLL enjeksiyonu riski. | Profiler ortam değişkenleri (`CORECLR_*`, `COR_*`, `DOTNET_STARTUP_HOOKS`) makine veya kullanıcı geneline yazılmaz; **yalnızca başlatılan çocuk sürece** verilir. Paketteki OpenTelemetry bileşeni sabittir (`tools-ext/otel-dotnet-auto-1.17.0`) `[KILAVUZ.md §8.3:149]`. |
| **Yerel OTLP Alıcısı** (`otlp-http-receiver.js`) | **Spoofing / Denial of Service** | Yerel ağdaki başka bir sürecin alıcıya sahte telemetri göndermesi. | Alıcı yalnızca `127.0.0.1` dinler. Gelen isteklerin `traceparent` korelasyonu ve tıklama zaman penceresi eşleşmeyen veriler ayrıştırılır `[KILAVUZ.md §8.1:125, §8.4:153]`. |
| **Gözlem Tarayıcısı** (WebView2) | **Information Disclosure** | Tarayıcı üzerinden kurum içi hassas web oturumu verilerinin sızması. | `TRACE_BROWSER.exe` yerel döngü dışına bağlantı kurmaz. Form gönderimlerinde yalnızca alan adları okunur; parola alanları ve tokenlar filtrelenir `[KILAVUZ.md §8.4:157]`. |
| **Diskteki Gözlem Dosyası** (`otel-spans.jsonl`) | **Information Disclosure** | Çalışma zamanı span kayıtlarında yer alan ham SQL metinlerinin diskte kalması. | Dosyalar normal kapanışta otomatik silinir `[KILAVUZ.md §8.4:155]`. Beklenmeyen kapanma senaryoları için planlanan iyileştirme mevcuttur (bkz. Bölüm 6). |
| **`--build` Yolunda NuGet** | **Elevation of Privilege** | Derleme sırasında dış kaynaktan doğrulanmamış paket çekilmesi. | Kurumsal çevrimdışı kullanımda `--build` parametresi kullanılmaz; Visual Studio'da önceden derlenmiş (`bin/`) ikili dosyalar üzerinden çalıştırılır `[KILAVUZ.md §8.2:141, §8.2:143]`. |

---

## 6. Bilinen Güvenlik Durumları ve İyileştirme Yol Haritası (Dürüst Açıklama)

Kurumsal şeffaflık ilkemiz gereği, mevcut sürümdeki bilinen durumlar ve çözüm planları aşağıda açıkça paylaşılmaktadır:

### 1. Çalıştırılabilir Dosyaların İmza Durumu (Authenticode)
- **Mevcut Durum:** Paketteki `TRACE_BROWSER.exe` ve `ConfidenceEngineWorker.exe` dosyaları henüz Authenticode dijital sertifikasıyla imzalanmamıştır (`Get-AuthenticodeSignature` kontrolünde durum `NotSigned` olarak dönmektedir) `[release/TRACE-v1.8.0/bin/win-x64/TRACE_BROWSER.exe; release/TRACE-v1.8.0/bin/win-x64/ConfidenceEngineWorker.exe]`. Pakette yer alan üçüncü taraf `node.exe` ve `dotnet.exe` dosyaları ise kendi resmi üreticileri tarafından imzalıdır `[release/TRACE-v1.8.0/bin/win-x64/node.exe; release/TRACE-v1.8.0/dotnet-runtime/dotnet.exe]`.
- **Eylem Planı:** Kurumsal şirketleşme sürecinin tamamlanmasının ardından donanım tabanlı (HSM / USB token) kurumsal kod imzalama sertifikası temin edilerek tüm EXE, DLL ve PowerShell betikleri imzalanacaktır (planlanan iyileştirme).

### 2. Gömülü .NET Çalışma Zamanı Desteği (.NET 9 Sonu)
- **Mevcut Durum:** TRACE 1.8.0 paketi içinde yerel C# analiz işçisi için gömülü `.NET 9.0.20` çalışma zamanı bulunmaktadır `[THIRD-PARTY-NOTICES.txt §2:15]`. Microsoft'un resmi yayın takvimine göre .NET 9 (kısa destekli sürüm - STS) desteği 10 Kasım 2026 tarihinde sona ermiştir.
- **Eylem Planı:** Yol haritası kapsamında taşınabilir çalışma zamanı ve motor araçları doğrudan uzun vadeli destekli (LTS) olan **.NET 10** sürümüne taşınacaktır (planlanan iyileştirme).

### 3. Gözlem Dosyasında SQL Metinlerinin Saklanması
- **Mevcut Durum:** Gözlem modunda OTLP alıcısına gelen span'lerdeki veritabanı sorgu metinleri geçici olarak `%LOCALAPPDATA%\TRACE\observe\otel-spans.jsonl` dosyasına yazılmaktadır `[KILAVUZ.md §8.5:163; packages/cli/src/trace-map/otlp-http-receiver.js:822]`. Normal kapanışta dosya silinse de, konsol penceresinin zorla kapatılması (`X` ile) durumunda dosya sonraki açılışa kadar diskte kalabilmektedir `[KILAVUZ.md §8.5:163]`.
- **Eylem Planı:** Planlanan gizlilik iyileştirmesi ile gelen telemetri verileri doğrudan bellekte çözümlenerek "tablo adı + işlem türü" (INSERT/UPDATE/DELETE/SELECT) düzeyine indirgenecek; ham SQL metinleri ve sorgu parametreleri diske hiç yazılmayacaktır (planlanan iyileştirme).

---

## 7. Sonuç ve Özet Değerlendirme

TRACE, kurumunuzun iç ağında, kaynak kodlara dokunmadan ve dışarıya hiçbir hassas teknik veri sızdırmadan çalışabilecek kapalı devre bir mimariye sahiptir. Bilinen iyileştirme maddeleri şeffaf biçimde planlanmış olup, kurumunuzun izole test/geliştirme ortamında yürütülecek bir teknik pilot çalışma için gerekli güvenlik ön koşullarını sağlamaktadır.
