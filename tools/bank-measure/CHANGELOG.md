# TRACE — Değişiklik Günlüğü (CHANGELOG)

## `1.8.0` (Kasım 2026)

- **Tek giriş TRACE.cmd:** Çift tıklamayla klasör ve çoklu proje seçimi, hatırlanan seçimler, güncel taramayı kullanma, loopback adresleri ve etkileşimli gözlem tek pencerede birleştirildi.

### 1. Statik Zincir Kapsamı ve Derlenmiş Bileşen Çözümleme (`cov70..75`)
- **Derlenmiş Razor ve RCL Bileşenleri:** Harici DLL / NuGet paketlerindeki (`ViewComponent`, `TagHelper`) derlenmiş bileşenlerin IL ve metadata analizi güçlendirildi; saf görünüm bileşenleri ile yan etkili (HTTP/DB) bileşenler deterministik olarak ayrıştırıldı.
- **Çok Katmanlı Kurumsal .NET Mimarileri:** Ortak temel denetleyici sınıfları (`Controller` kalıtımı), `ProjectReference` ve `HintPath` üzerinden paylaşılan katmanlar, Refit arayüzleri ve DI (`AddScoped`/`AddTransient`/`AddSingleton`) kayıtları için çözümleme kapsamı genişletildi.
- **EF Core Veri Katmanı:** `DbSet<T>`, `IEntityTypeConfiguration<T>` ve izlenen varlık (`SaveChanges` / `SaveChangesAsync`) yazma/okuma (`READ`, `INSERT`, `UPDATE`, `DELETE`) etkilerinin tablo eşlemesi iyileştirildi.

### 2. Kalıcı Analiz İşçisi ve Performans (`M3-15`)
- **Kalıcı Roslyn/EF İşçisi (`ConfidenceEngineWorker`):** Çoklu aday analizlerinde her seferinde yeni süreç başlatmak yerine paylaşımlı derleme önbelleği kullanan kalıcı arka plan işçisi devreye alındı; analiz hızı artırıldı ve bellek üst sınırı (watchdog) koruması eklendi.

### 3. Kurumsal Paketleme, Konsol Deneyimi ve Boyut İyileştirmeleri (`PRO-0 / PRO-1a / PRO-1b`)
- **Tek Kaynak Paket ve Sürüm (`1.8.0`):** `VERSION.json`, `TRACE_BROWSER.exe`, `measure.mjs` ve özet dosyalarındaki `MOTOR_SHA` biçimi tek kaynaktan üretilecek şekilde birleştirildi.
- **Canlı Konsol İlerlemesi ve Hata Yönetimi (`RUN_TRACE_MAP.cmd`):**
  - İlerleme ve kalp atışı (`(çalışıyor)`) mesajları sabit aday paydasıyla doğrudan `stdout` akışına alındı.
  - Boş kaynak klasörü (`CONF_MAP_SOURCES_EMPTY`), bulunamayan yol (`CONF_MAP_PATH_NOT_FOUND`) ve yazma izni (`CONF_MAP_ACCESS_DENIED`) hataları keşif başlamadan önce Türkçe açıklamalarla raporlanacak şekilde düzeltildi; önceki geçerli tarama işaretçisinin (`current.json`) ezilmesi engellendi.
- **Boyut Optimizasyonu:** Analiz araçlarının ortak Roslyn kütüphaneleri tek dizinde (`trace-map/runtime/tools/shared`) birleştirildi, gereksiz yabancı dil uydu klasörleri ve mükerrer `node_modules` / `packages` kopyaları kaldırıldı.
- **Kurumsal Belgeler ve Temizlik Aracı:** Tek müşteri kılavuzu (`KILAVUZ.md`), doğruluk ve sınırlar belgesi (`DOGRULUK-VE-SINIRLAR.md`), lisans (`LICENSE.txt`, `THIRD-PARTY-NOTICES.txt`) ve yerel veri temizleme betiği (`KALDIR.cmd`) eklendi.

### 4. Hibrit Çalışma Zamanı Gözlem Hattı ve Profesyonel Gözlem Paneli (`TRACE_GOZLEM.cmd`)
- **Tek Komutla Kodsuz OTel Gözlemi (`TRACE_GOZLEM.cmd`):** Müşteri kaynak koduna ve yapılandırma dosyalarına dokunmadan OpenTelemetry .NET Auto-Instrumentation (`1.17.0`) ve paket içi yerleşik Node OTLP/HTTP alıcısı (yalnız `127.0.0.1`, `POST /v1/traces`) ile çoklu proje (`--project`, `--dll`, `--exe`, `--vs`) başlatma desteği eklendi.
- **Nedensel Tıklama İzleyicisi ve Zaman Penceresi Yedeği:** Tarayıcı tıklamaları asenkron Promise/`XHR.onload`/`setTimeout` bağlamında W3C `traceparent` ile damgalanır; `MutationObserver`/`ResizeObserver`/`IntersectionObserver` ve periyodik zamanlayıcılar izole edilir; tek aktif tıklamada damgasız istekler `OBSERVED_TIME_WINDOW` olarak bağlanır.
- **Profesyonel Gözlem Paneli ve `rapor.html`:** Gözlenen tıklamalarda `YAZILANLAR` (`INSERT`/`UPDATE`/`DELETE`/`MERGE`/`SP`) ve `OKUNANLAR` (`SELECT` + oturum içi `"Ortak okumalar"` gruplaması), Türkçe halka etiketleri (`Ana Yol` vs `Yan Çağrılar`) ve `Kopyala (Düz Metin)` / `Dışa Aktar (JSON / Markdown)` özellikleri eklendi.

---

## `1.7.0` (Ekim 2026)

- Çevrimdışı `RUN_TRACE_MAP.cmd` statik zincir haritası tarayıcısı ve `TRACE-MAP-OZET.txt` sayısal özet çıktısı.
- `START_TRACE_PILOT.cmd` ve taşınabilir `START_TRACE_BROWSER.cmd` sağ panel güven zinciri görünümü.
- Tıklama anında canlı DOM elemanı ve tekil HTTP/form isteği gözlemiyle (`gozlendi` rozeti) statik zincir doğrulaması ve `results\TRACE-TIKLAMA-OZET.txt` oturum özeti.
