# TRACE — Kurumsal Kullanım Kılavuzu

Ürün: TRACE · Sürüm: `1.8.0` · Tarih: 10 Kasım 2026

## 1. Ne Yapar?

TRACE, kurum içinde (on-premises) ve tamamen çevrimdışı çalışan deterministik bir yazılım izlenebilirlik aracıdır. Bir web uygulamasındaki kullanıcı arayüzü etkileşimini (buton, bağlantı veya form gönderimi) kaynak koddan veritabanı tablosuna kadar adım adım bağlar:

`UI → HANDLER → ACTION → ENDPOINT → WEB_ACTION → REFIT → API_ACTION → SERVICE → REPOSITORY → DBSET/ENTITY_CONFIG → TABLE`

Her halkada göreli `dosya:satır`, metot/rota/tablo sembolü (`symbol`), halka bazlı güven puanı ve gerekçe kodları gösterilir. Kanıtlanamayan veya belirsiz halkalarda tahmin yürütülmez; düşük güven puanı ve `İNCELE` uyarısı verilir. Kendi test setlerimizde yüksek güvenli yanlış bağlama 0'dır; sizin kodunuzda bu ölçülemez, bu yüzden emin olmadığımız yerde "İncele" gösteririz (ayrıntı: `DOGRULUK-VE-SINIRLAR.md`).

---

## 2. Sistem Gereksinimleri

### Gerekenler (Gerçek Ön Koşullar)
- **İşletim Sistemi:** Windows 10 / 11 veya Windows Server 2019+ (`x64`).
- **Donanım:** En az 8 GB RAM (büyük kurumsal depolar için 16 GB önerilir; varsayılan analiz bellek sınırı 4096 MiB olup gerekirse `$env:TRACE_MAP_HEAP_MB="8192"` ile artırılabilir) ve ~500 MB boş disk alanı.
- **`START_TRACE_BROWSER.cmd` (Sağ Panel Görünümü) için:** Microsoft Edge WebView2 Runtime (güncel kurumsal Windows 10/11 sistemlerde yerleşik olarak bulunur).
- **`START_TRACE_PILOT.cmd` (Canlı Oturum Sunucusu) için:** Yerel `git` (Git for Windows) ve C# projeleri içeren depolarda yerel `.NET SDK` (8.0+); hedef web uygulamasının kendi geliştirici ortamınızda çalıştırılabilmesi.

### NE GEREKMEZ?
- Yönetici (`Administrator`) yetkisi, MSI/kurulum sihirbazı veya kayıt defteri değişikliği **gerekmez**.
- İnternet bağlantısı, dış ağ erişimi veya NuGet paket indirmesi (`dotnet restore`) **gerekmez**.
- `RUN_TRACE_MAP.cmd` ve `RUN.cmd` (çevrimdışı statik tarama ve ortam ölçümü) için makinede Node.js, .NET SDK, Git kurulu olması veya uygulamanın çalışıyor olması **gerekmez**; Node.js çalışma zamanı, .NET çalışma zamanı, Roslyn analiz araçları ve çevrimdışı referans paketleri paketin içinde gömülüdür.
- Google Chrome veya Microsoft Edge tarayıcısına geliştirici eklentisi kurmak **gerekmez**; taşınabilir `TRACE_BROWSER.exe` paketin içindedir.
- Müşteri kaynak kodunda hiçbir değişiklik veya yeniden derleme **gerekmez**; müşteri deposu **salt okunur** kullanılır.

---

## 3. Kullanım — TRACE.cmd dosyasına çift tıklayın

1. Paketi müşteri kaynak deposunun **dışındaki** yazılabilir yerel bir klasöre çıkarın.
2. **TRACE.cmd dosyasına çift tıklayın.** Klasör penceresinden Web, API ve ortak projeleri kapsayan kod klasörünü seçin. Son klasör hatırlanır; sonraki açılışta Enter aynı klasörü seçer.
3. Güncel tarama atlanır; kaynak değişmişse aynı pencerede tarama yapılır. Birden fazla çalıştırılabilir proje varsa `1,3` gibi numaralarla seçin. Önceki seçim kod klasörü başına hatırlanır.
4. Hazır derleme yoksa `Hazır derleme yok. Kopyada derleyeyim mi? (E/H)` sorusu gelir. E yalnız çıktı klasöründeki kopyayı derler; H açıklamalı durur. Müşteri deposuna yazılmaz.
5. TRACE Browser açılınca alttaki durum satırında **Hazır — tıklayabilirsiniz** yazısını bekleyin; bu yazı çıkmadan tıklamayın. Bir tıklama algılanamazsa panel "tıklama algılanamadı, tekrar tıklayın" der — aynı düğmeye bir kez daha tıklayın. Ardından uygulamadaki düğmelere siz tıklayın. Sağ panelde gözlenen zincir, tablolar ve son 10 tıklama gösterilir.
6. Browser'ı kapatın veya aynı konsolda Ctrl+C kullanın. Çocuk süreçler kapanır, span dosyaları silinir. Yeniden başlatmak için TRACE.cmd dosyasına çift tıklayın. Hata varsa mesajı okuyabilmeniz için pencere açık kalır.

Uygulamanın launchSettings.json dosyasındaki loopback adresi korunur. Adres yoksa, dışa açıksa veya port doluysa uyarıyla boş bir 127.0.0.1 portu seçilir; Web/API adres ayarlarınızı kontrol edin.

---

## 4. Sonuçları Okuma (Güven Puanı ve `İNCELE`)

- **`>= 0.90` (Yeşil — Yüksek Güven):** Zincirdeki bütün halkalar kaynak kod, Roslyn semantik modeli, EF Core modeli veya doğrulanmış referanslarla tekil olarak bağlanmıştır.
- **`0.65 – 0.89` (Sarı — `İNCELE`):** Bağlantı güçlü bir statik adaydır ancak sürüm ikamesi, sözdizimi yedeklemesi veya kısmi referans nedeniyle uzman kontrolü önerilir.
- **`< 0.65` (Gri — `İNCELE`):** Çoklu aday (overload/DI belirsizliği), dinamik rota, görünmeyen harici DLL gövdesi veya çözülemeyen devam halkası (`UNRESOLVED` / `0.000`) mevcuttur; insan incelemesi gerekir.
- **Zincir Güveni (`chainConfidence`):** Zincirdeki tüm halkaların **minimum** puanıdır (`min(coreConfidence, dataConfidence)`). En düşük güvenli ilk halkadan sonraki halkalar panelde soluk gösterilir.
- **`gözlendi` Rozeti:** Gerçek tıklamada elemanın canlı DOM'da tekil görüldüğünü veya tıklamayı izleyen ~2 saniye içinde aynı kökende tek bir HTTP/form isteğinin method+rota olarak gözlendiğini belirtir (`OBSERVED_REQUEST_RESOLVES_ACTION`, `OBSERVED_FORM_SUBMIT_RESOLVES_OWNER`, `OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION`). Gözlenen tekil istek statik rotayla çelişirse kırmızı çerçeve ve `İNCELE: gözlenen istek statik zincirle uyuşmuyor` uyarısı verilir; zincir güveni en çok `0.50` olur.
- **Sınır İlkesi:** Kanal daima `STATIC_ESTIMATE` kalır. Güven puanı kalibre edilmiş olasılık veya gerçekleşmiş SQL kanıtı değildir; `CONFIRMED` üretmez. Desteklenen kalıplar ve ölçüm tabloları için **`DOGRULUK-VE-SINIRLAR.md`** belgesini inceleyin.

---

## 5. Gizlilik ve Dışarı Dönüş

- **Salt Okunur Kaynak:** Müşteri kaynak kod deposuna hiçbir dosya yazılmaz ve kaynak dosyalar değiştirilmez. Paket veya çıktı dizini müşteri deposunun içindeyse araç çalışmayı reddeder (`CONF_MAP_OUTPUT_OVERLAP`).
- **Sıfır Ağ Erişimi:** Araçlar dış ağa veya internete hiçbir bağlantı kurmaz.
- **Kurumda Kalan Veriler:** Dosya yolları, sınıf/metot sembolleri, rota şablonları ve seçiciler içeren `rapor.html`, `zincirler.json`, `cases.json`, `motor/` klasörü ve `%LOCALAPPDATA%\TRACE` altındaki tüm dosyalar **kurum içinde kalır**. Parola, token, cookie, istek/yanıt gövdesi (`request/response body`), veritabanı bağlantı dizgesi veya kişisel veri (PII) okunmaz ve kaydedilmez.
- **Paylaşılabilecek Tek Özet Dosyaları:** Kurumun çıkış kontrolünden sonra yalnızca anonim tam sayı/oran sayaçları ve tekil `MOTOR_SHA=<40-haneli-hex>` motor kimliği taşıyan **`TRACE-MAP-OZET.txt`** ile **`results\TRACE-TIKLAMA-OZET.txt`** (ve kullanıldıysa `measurement.json` / `OWNER-OZET.txt`) paylaşılabilir. Bu dosyalarda hiçbir dosya yolu, URL, seçici veya kaynak metni yer almaz.

---

## 6. Sorun Giderme ve Hata Kodları Tablosu

| Kod | Anlamı | Çözüm / Kullanıcı Aksiyonu |
|---|---|---|
| `CONF_MAP_SOURCES_EMPTY` | Verilen klasörde `.cs` veya `.cshtml` kaynak dosyası bulunamadı. | Web, API ve ortak projeleri içeren doğru üst kaynak klasörünü seçin. Önceki geçerli tarama işaretçisi korunur. |
| `CONF_MAP_PATH_NOT_FOUND` | Belirtilen kaynak dizini veya paket bileşeni bulunamadı. | Klasör yolunu (tırnak içinde) ve paketin eksiksiz ayıklandığını kontrol edin. |
| `CONF_MAP_ACCESS_DENIED` | Kaynak okuma veya çıktı klasörüne yazma izni reddedildi. | `%LOCALAPPDATA%\TRACE` ve çıktı klasörü için kullanıcı yazma iznini kontrol edin. |
| `CONF_MAP_OUTPUT_OVERLAP` | Paket veya çıktı klasörü müşteri kaynak deposunun içinde/üstünde. | Paketi ve çıktı yolunu müşteri kaynak deposunun tamamen dışındaki bir klasöre taşıyın. |
| `CONF_MAP_TIMEOUT` | Tarama veya tekil analiz zaman aşımına uğradı. | Daha dar bir kaynak kökü seçin veya `TRACE_MAP_SCAN_TIMEOUT_MS` / `TRACE_MAP_CASE_TIMEOUT_MS` süresini artırın. |
| `TRACE_MAP_SCAN_FAILED` | Tarama beklenmeyen bir alt süreç hatasıyla durdu. | Konsolda gösterilen `%LOCALAPPDATA%\TRACE\trace-map\trace-map-error.log` dosyasındaki çıkış kodunu kontrol edin. |
| `TRACE_MAP_NOT_READY` | Sağ panel için geçerli tarama işaretçisi (`current.json`) yok veya farklı depo seçili. | `.\RUN_TRACE_MAP.cmd "<REPO_KOK>"` komutunu çalıştırın veya Pilot'u aynı kullanıcıyla başlatın. |
| `TRACE_MAP_SOURCE_CHANGED` | Taramadan sonra müşteri kaynak dosyalarında değişiklik algılandı. | Güncel kaynaklarla eşleşmesi için `.\RUN_TRACE_MAP.cmd "<REPO_KOK>"` ile yeniden tarayın. |
| `TRACE_MAP_BUSY` | Sağ panelde önceki tekil tıklama analizi halen devam ediyor. | Mevcut analizin tamamlanmasını bekleyip tekrar tıklayın. |
| `SAYFA_ESLESMEDI` | Seçici bulundu ancak farklı bir sayfa rotasına bağlı. | Adaylar en çok `0.65` güven ve `İNCELE` notuyla gösterilir; sayfa rotasını kontrol edin. |
| `PAGE_UNKNOWN` | Şablonu (`.cshtml`) sunan GET controller/sayfa rotası statik olarak çözülemedi. | Dinamik rota veya paylaşılan partial kullanımıdır; URL uydurulmaz, güven `0.000` (`İNCELE`) kalır. |
| `CONF_MAP_SEMANTIC_MODEL_INCOMPLETE` | Bazı projelerde yerel derleme referansları eksik veya özel MSBuild koşulu var. | Ortak projeleri veya `bin`/`lib` altındaki DLL'leri kaynak köküne dahil edin; araç güvenli sözdizimi yedeğiyle çalışmaya devam eder. |
| `CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE` | Başvurulan bir projenin hem kaynağı hem yerel DLL dosyası bulunamadı. | Ortak kütüphane kaynaklarını veya derlenmiş DLL dosyalarını aynı üst kök altında bulundurun. |
| `CONF_MAP_EF_MODEL_UNAVAILABLE` | Çevrimdışı EF Core modeli bazı projeler için kurulamadı. | İlgili veri halkaları açık gerekçeyle düşük güvende (`<= 0.65`) bırakılır; yerel EF referanslarını kontrol edin. |
| `PILOT_GIT_NOT_FOUND` | `START_TRACE_PILOT.cmd` için sistemde `git` komutu bulunamadı. | Git for Windows yükleyin veya yalnız çevrimdışı `.\RUN_TRACE_MAP.cmd` akışını kullanın. |
| `PILOT_DOTNET_SDK_NOT_FOUND` | `START_TRACE_PILOT.cmd` C# analizi için yerel `.NET SDK` bulamadı. | .NET SDK 8.0+ kurun veya gömülü çalışma zamanı kullanan `.\RUN_TRACE_MAP.cmd` akışını çalıştırın. |
| `PILOT_PORT_IN_USE` | Yerel `127.0.0.1:8082` portu başka bir süreç tarafından kullanılıyor. | Açık kalan eski Pilot penceresini kapatın veya `-Port <numara>` parametresiyle farklı port seçin. |
| `WEBVIEW2_RUNTIME_NOT_AVAILABLE` | Makinede Microsoft Edge WebView2 Runtime kurulu değil. | Kurum BT ekibinden standart Microsoft WebView2 Runtime bileşenini talep edin; yerel analiz için `rapor.html` dosyasını kullanabilirsiniz. |
| `BANK_TRACE_ARGUMENT_ERROR` | `START_BANK_APP_WITH_TRACE.cmd` eksik veya geçersiz argümanla çağrıldı. | `--role WEB\|API --project "<Web.csproj>" [--profile <ad> \| --urls <adres>]` sözdizimini kullanın. |

---

## 7. Kaldırma ve Temizlik (`KALDIR.cmd`)

Değerlendirme tamamlandığında yerel makinede oluşturulan tüm çalışma verilerini temizlemek için:

1. Açık olan `TRACE Browser` penceresini kapatın ve `TRACE Pilot` konsolunu `Ctrl+C` ile durdurun.
2. Paket kök dizinindeki **`.\KALDIR.cmd`** aracını çalıştırın (onay sorusuna `EVET` yazın veya otomatik temizlik için `.\KALDIR.cmd --yes` kullanın).
   - Bu araç yalnız `%LOCALAPPDATA%\TRACE` dizinini (tarama önbellekleri, Pilot oturumları ve yerel hata günlükleri) ve paket klasörü içindeki `results\`, `logs\`, `measurement.json`, `OWNER-OZET.txt` çıktılarını siler.
   - **Müşteri kaynak kod depolarına kesinlikle dokunmaz.**
3. Son olarak paketi çıkardığınız klasörü (örnek: `C:\TRACE-Paket`) Windows Dosya Gezgini'nden silebilirsiniz; sistemde hiçbir servis, sürücü veya kayıt defteri girdisi kalmaz.

---

## 8. Gözlem Modu (Gozlem modu — `TRACE_GOZLEM.cmd`)

Gözlem modu, bankanın **çalışan** uygulamasında **sizin tıkladığınız** düğmenin gerçekte hangi HTTP isteğini, hangi controller/servis katmanını ve hangi veritabanı tablolarını (YAZILAN / OKUNAN) çalıştırdığını gösterir. Uygulamayı kaynak koduna dokunmadan OpenTelemetry (OTel Auto-Instrumentation `1.17.0` + paket içi yerleşik Node OTLP/HTTP alıcısı) ile yerel olarak başlatır.

> Komutları `.\` ön ekiyle çalıştırın (`NoDefaultCurrentDirectoryInExePath` uyumu): `.\TRACE_GOZLEM.cmd ...`

### 8.1. Etkileşimli akış (varsayılan) — adım adım

1. **Ön koşul:** Uygulama bir kez **derlenmiş** olmalıdır (Visual Studio → *Build > Build Solution*; `bin\<Config>\<TFM>` altında `.dll` + `.runtimeconfig.json` oluşur; `net5.0` … `net9.0`, Release veya Debug kabul edilir). Derleme yoksa bkz. 8.2.
2. **Başlatın:**
   ```powershell
   .\TRACE_GOZLEM.cmd --project "D:\Banka\Banka.sln"
   ```
   `.sln` (veya klasör) verirseniz çözümdeki **tüm projeler okunur**; yalnız çalıştırılabilir olanlar (`Sdk.Web`, `OutputType Exe`, `launchSettings.json`) listelenir, kütüphane ve test projeleri elenir. Birden çok aday varsa komut adayları yazar ve durur; hangisini gözlemek istediğinizi seçin:
   ```powershell
   .\TRACE_GOZLEM.cmd --project "D:\Banka\Banka.sln" --select "Banka.Api,Banka.Web"
   ```
   Tek aday varsa otomatik seçilir. Hiç çalıştırılabilir proje yoksa bulunan projeler ve nedenleri Türkçe yazılır.
3. **TRACE Browser açılır** ve uygulamanın başlangıç sayfasını gösterir (son `--project` adresi; farklı sayfa için `--url`).
4. **İstediğiniz düğmeye siz tıklayın** (gerçek fare/klavye; form gönderimi dahil). Betik, “varsayılan tıklama” veya sabit seçici yoktur — hiçbir tıklama uydurulmaz.
5. **Sağ panel o tıklamayı gösterir:** önce `BEKLİYOR` (tıklama algılandı, sunucu izleri toplanıyor), birkaç saniye içinde o tıklamanın gözlenen zinciri: üst özet kartı, **YAZILANLAR** / **OKUNANLAR** tablolar, ana yol (`Arayüz → HTTP → Web aksiyonu → API → Servis → Depo → Tablo`), yan çağrılar ve teknik ayrıntılar. En üstte **Tıklama geçmişi (son 10 tıklama)** listelenir; `>` işareti paneldeki tıklamayı gösterir.
6. **Sonraki tıklama → yeni zincir.** İstediğiniz kadar devam edin.
7. **Bitirmek için** TRACE Browser penceresini kapatın (veya konsolda `Ctrl+C`). Uygulama süreçleri ve yerel OTel alıcısı kapanır (bkz. 8.5).

**Panel notları:**
- **Nedensel Tıklama İzleyicisi:** Tıklamanın senkron işleyicisi, Promise/mikrogörev zinciri, `XHR.onload` ve kısa tek seferlik `setTimeout` (`<=1000 ms`, derinlik `<=3`) çağrılarını W3C `traceparent` ile damgalar; damgasız meşru istekler için tek aktif tıklama zaman penceresi (`OBSERVED_TIME_WINDOW`, `<=2000 ms`) yedeği çalışır. `MutationObserver`/`ResizeObserver`/`IntersectionObserver` ve periyodik zamanlayıcılar (`setInterval`) bağlam taşımaz (çapraz bulaşma `0`).
- **Profesyonel Sağ Panel ve `rapor.html`:** Üst özet kartında (`"Bu tıklama: <HTTP metot+yol> → <controller.action> | YAZILAN tablolar: A (INSERT), B (UPDATE) | OKUNAN: N tablo"` ve `"bu çalıştırmada gözlendi"`), `YAZILANLAR` (`INSERT`/`UPDATE`/`DELETE`/`MERGE`/`SP`) ve katlanabilir `OKUNANLAR` (`SELECT` + oturum içi `"Ortak okumalar"` gruplaması) ayrıştırılır. Ana zincir (`Arayuz → HTTP istegi → Web aksiyonu → API → Servis → Depo → Tablo`) kısa tutulur; `Log`, `Cache`, `Filter`, `Olay (Event)` yan çağrıları ve `span id` / teknik durum kodları katlanabilir bölümler altında korunur. Sağ panelde ve `rapor.html` içinde `Kopyala (Düz Metin)`, `Dışa Aktar (JSON)` ve `Dışa Aktar (Markdown)` düğmeleri yer alır.

Panelin dürüstlük kuralları: Sunucuya hiç istek gitmediyse `İSTEK YOK` (“bu tıklama sunucuya istek göndermedi”) yazar. Tıklanan öğe statik kaynak haritasında bulunamazsa zincir yine **gözlenen** halkalarla gösterilir; UI halkası “kaynak eşleşmedi, incele” (güven `0.65`) olarak işaretlenir. Aynı tıklamadan birden fazla istek **aynı izle** çıkarsa eşleştirme belirsiz sayılır (hata vermez, bağlamaz). Yalnız bu tıklamanın `traceparent` damgasını taşıyan istekler bağlanır; arka plan/poll istekleri, alt çerçeve (iframe) ve yeni pencere (`target=_blank`) istekleri **bağlanmaz**. Bir tıklamanın ürettiği bütün dallar tek çalıştırmada görülür; koşullu dallar başka girdide farklı tablo üretebilir.

> **Uyarı:** Uygulama kendi `appsettings.json` bağlantı dizesiyle açılır. Tıkladığınız işlem (havale, kayıt silme vb.) o veritabanında **gerçekten çalışır**. Gözlem için test/geliştirme veritabanı kullanın. Gerekirse `--env ANAHTAR=DEGER` (ör. `--env ConnectionStrings__Default="..."`) ve `--app-args "--Anahtar:Alt=deger"` ile önceki `--project/--exe/--dll` hedefine **yalnız çocuk sürece** geçerli ortam/argüman verebilirsiniz.

### 8.2. Hedefi verme biçimleri ve derleme ön koşulu

| Biçim | Komut |
|---|---|
| Çözüm / klasör (tüm projeleri okur) | `--project "D:\Banka\Banka.sln" [--select Proje1,Proje2]` |
| Proje dosyası (birden çok için tekrarlayın; **sıra başlatma sırasıdır**, ör. önce API sonra Web) | `--project "...\Banka.Api.csproj" --project "...\Banka.Web.csproj"` |
| Derlenmiş exe / dll | `--exe "D:\Derleme\Banka.Web.exe"` / `--dll "D:\Derleme\Banka.Web.dll"` |
| Visual Studio / IIS Express | `--vs "D:\Banka\Banka.sln"` (VS’i OTel ortamıyla açar; F5 ile gelen süreç miras alır) |

- **Hazır derleme gerekir.** `--project` için `bin\<Config>\<TFM>\<Uygulama>.dll` aranır (Release önce, sonra Debug; birden çok TFM varsa en yenisi). Bulunamazsa `OBSERVE_BUILD_REQUIRED` hatası verilir; uygulamayı Visual Studio’da derleyin ya da `--exe/--dll` verin.
- **`--build` (isteğe bağlı):** Hazır derleme yoksa kaynak ağacı **TRACE çıktı klasörüne kopyalanır** ve derleme **kopyada** yapılır (`bin/obj/restore` yalnız çıktı klasörüne yazılır). NuGet paketlerine erişim gerekir (çevrimdışı bankada genelde kullanılmaz).
- `--urls` yoksa `appsettings.json` / `launchSettings.json` adresi, o da yoksa boş bir yerel port kullanılır. **Yalnız `127.0.0.1` / `localhost` kabul edilir**; `0.0.0.0`, `+`, `*`, dış IP veya ana bilgisayar adı `OBSERVE_URLS_NOT_LOOPBACK` ile reddedilir.
- .NET Framework (`net4x`) uygulamaları için `--exe` veya `--vs` kullanın (hata kodu `OBSERVE_H3_NETFX_APP`, bkz. 8.7).

### 8.3. Müşteri deposuna yazma

Gözlem modu müşteri klasörlerine **dosya yazmaz**: `runtimeconfig.json`, `appsettings.json`, `launchSettings.json`, `.csproj` ve kaynak kodu değişmez; `bin/obj` oluşturulmaz. Hedef framework yoksa daha yeni bir ana sürüme yuvarlanma `DOTNET_ROLL_FORWARD=Major` ortam değişkeniyle **yalnız çocuk sürece** verilir. Bu, otomatik testte çalıştırma öncesi/sonrası dosya sayısı + `mtime` + içerik özetiyle doğrulanır. Sistem ve kullanıcı ortamı da kirletilmez: `CORECLR_*`, `COR_*`, `DOTNET_STARTUP_HOOKS`, `OTEL_*` yalnız çocuk süreçte tanımlanır.

### 8.4. Gizlilik

- Yerel OTLP alıcısı yalnız `127.0.0.1`’de dinler; dış exporter adresi `OBSERVE_H3_EXPORTER_HOST_FORBIDDEN` hata koduyla reddedilir (bkz. 8.7).
- **Çıktı klasörü** varsayılan `%LOCALAPPDATA%\TRACE\observe` (paket klasörü salt okunur olabilir); `--out <klasor>` ile değişir.
- **Span dosyaları** (`otel-spans.jsonl`, `otel-clicked-spans.jsonl`; SQL metni içerebilir) oturum sonunda **varsayılan olarak SİLİNİR**. Kalmasını istiyorsanız `--keep-spans`.
- `hybrid-output\click-<n>\` klasörleri **yerel** raporlardır ve tablo/dosya adlarını içerir (operatör içindir; dışarı göndermeyin). `TRACE-MAP-OZET.txt` yalnız **izin listesi (allowlist)** satırlarından oluşabilir: sayaçlar, `ANAHTAR=sayı` ve hex; aksi halde oturum `PRIVACY_VIOLATION_OZET` ile durur.
- Form alanlarından yalnız **alan adları** alınır (parola alanları ve doğrulama belirteçleri hariç); değerler saklanmaz.

### 8.5. Kapanış

TRACE Browser penceresini kapattığınızda veya konsolda `Ctrl+C` / `SIGTERM` aldığınızda uygulama süreçleri (ağaçlarıyla) ve yerel OTLP/HTTP alıcısı (paket içi Node alıcı) sonlandırılır; hata ve beklenmedik çıkışta da kalan çocuk süreçler kapatılır. `--no-browser --hold` (tarayıcısız, `Ctrl+C`’ye kadar açık) yalnız tanılama içindir.

Konsol penceresi **X ile zorla kapatılırsa** ham gözlem dosyası (`otel-spans.jsonl`; db sorgu metni içerebilir) `%LOCALAPPDATA%\TRACE\observe` altında kalabilir. Bir sonraki `TRACE.cmd` açılışında otomatik silinir; hemen silmek için `KALDIR.cmd` çalıştırın (`%LOCALAPPDATA%\TRACE` klasörünün tamamını siler).

### 8.6. Betikli mod (yalnız otomasyon / demo)

`--clicks <dosya.json>` (`[{ "selector": "#kaydet", "interaction": "click" }]`) veya `--click "#kaydet:click"` verilirse tarayıcı listedeki öğelere **betikle** tıklar ve tek seferlik özet üretir. Bu mod test ve demo içindir; operatör akışı 8.1’dir. Tıklama listesi vermezseniz hiçbir tıklama uydurulmaz.

### 8.7. Hata mesajları ve çözümleri

Her hata `HATA [KOD]: Ne oldu … Ne yapmalı …` biçimindedir ve bu bölüme yönlendirir. `OBSERVE_H3_` ile başlayan kodlar yerel OpenTelemetry gözlem altyapısının (profiler, yerel alıcı, port, mimari) hatalarıdır; anlamları aşağıdaki tabloda açıklanır.

| Hata Kodu | Ne Oldu? | Ne Yapmalı? |
|---|---|---|
| `OBSERVE_NO_RUNNABLE_PROJECT` | Çözümde/klasörde çalıştırılabilir (`Sdk.Web` / `OutputType Exe`) proje yok veya proje bulunamadı. | Mesajdaki proje listesine bakın; `--project <Uygulama.csproj>` veya `--exe/--dll` verin. |
| `OBSERVE_PROJECT_SELECTION_REQUIRED` | Birden çok çalıştırılabilir proje bulundu. | `--select Proje1,Proje2` ile seçin. |
| `OBSERVE_BUILD_REQUIRED` | `bin\<Config>\<TFM>` altında hazır derleme yok. | Visual Studio’da bir kez derleyin ya da `--exe/--dll` verin; kaynaktan kopyada derlemek için `--build`. |
| `OBSERVE_BUILD_FAILED` | `--build` kopyası derlenemedi. | Visual Studio’da derleyip tekrar deneyin; NuGet erişimini kontrol edin. |
| `OBSERVE_URLS_NOT_LOOPBACK` | `--urls` yerel olmayan bir adres içeriyor. | `http://127.0.0.1:<port>` veya `http://localhost:<port>` kullanın. |
| `OBSERVE_COLLECTOR_FAILED` | Yerel OTel alıcısı başlamadı. | OTLP portunu (`--otlp-port`) başka süreç kullanıyor olabilir; boş port verin. |
| `OBSERVE_H3_PROFILER_LOAD_FAILED` | CORECLR profiler (`Native.dll` / `StartupHook.dll`) yüklenemedi. | Paketteki `tools-ext/otel-dotnet-auto-1.17.0/dist` dosyalarını ve güvenlik yazılımı engelini kontrol edin. |
| `OBSERVE_H3_NETFX_APP` | Hedef `.NET Framework (net4x)`. | `--exe <App.exe>` veya `--vs <Cozum.sln>` kullanın. |
| `OBSERVE_H3_PORT_IN_USE` | Uygulama veya OTLP yerel portu dolu. | Eski süreci kapatın veya `--urls http://127.0.0.1:<bos-port>` / `--otlp-port <bos-port>` verin. |
| `OBSERVE_H3_NO_SPANS_RECEIVED` | Uygulama çalıştı ama hiç OTel span gelmedi. | Uygulamayı doğrudan değil `.\TRACE_GOZLEM.cmd` ile başlattığınızı ve en az bir işlem yaptığınızı doğrulayın. |
| `OBSERVE_H3_ARCH_MISMATCH` | Uygulama ile çalıştırıcı mimarisi (`x86`/`x64`) uyumsuz. | Uygun mimariyi (AnyCPU/x64) kullanın. |
| `OBSERVE_H3_EXPORTER_HOST_FORBIDDEN` | `127.0.0.1` dışında bir OTLP exporter adresi verildi. | `--otlp-endpoint http://127.0.0.1:14318` kullanın; dış host ortam değişkenlerini kaldırın. |
| `PRIVACY_VIOLATION_OZET` | Özet dosyasında izin listesi dışı satır çıktı. | Oturum durdu; `--keep-spans` kullanmayın, çıktıyı paylaşmayın ve geliştiriciye bildirin. |

### 8.8. Doğrulama durumu ve bilinen sınırlar

Etkileşimli akış gerçek WebView2 + işletim sistemi fare girdisiyle (ExecuteScript kullanmadan) test uygulamasında doğrulandı; kurum uygulamasında ilk çalıştırmada panelin gerçek düğmelerle verdiği sonuçları ve `İSTEK YOK` / `kaynak eşleşmedi` durumlarını kontrol edin. Doğrulanmamış alanlar: iframe içi tıklamalar, çoklu sekme/pencere, çift tıklama ve geri/ileri gezinmesi, çok büyük depolarda statik analiz süresi (her tıklamada kaynak yeniden taranır; panel bu sürede `BEKLİYOR` gösterir).

## 9. İleri kullanım — eski komutlar

### Üç Adımda Kullanım (`Tara → Pilot + Browser → Tıkla`)

Paketi müşteri kaynak deposunun **dışındaki** yazılabilir yerel bir klasöre çıkarın (örnek: `C:\TRACE-Paket`). Kurumsal güvenlik politikalarında (`NoDefaultCurrentDirectoryInExePath=1`) sorun yaşamamak için komutları PowerShell veya CMD içinde `.\` ön ekiyle ya da doğrudan `.cmd` dosyasına çift tıklayarak çalıştırın.

#### Adım 1 — Kaynak Kodunu Tarayın (`RUN_TRACE_MAP.cmd`)

Web, API ve ortak kütüphane projelerinin tamamını kapsayan üst kaynak klasörünü vererek çevrimdışı taramayı başlatın:

```powershell
cd C:\TRACE-Paket
.\RUN_TRACE_MAP.cmd "D:\BankaKaynak"
```

- Dosyaya çift tıklarsanız kaynak dizinini etkileşimli olarak sorar ve bitişte pencere açık kalır.
- Tarama sırasında aşama, sabit aday paydası (`aday X/N`) ve düzenli kalp atışı (`(çalışıyor)`) mesajları doğrudan konsola (`stdout`) yazılır.
- Çıktılar müşteri deposuna yazılmaz; `%LOCALAPPDATA%\TRACE\trace-map\scan-...` altında oluşturulur ve bitişte `rapor.html` ile `TRACE-MAP-OZET.txt` tam yolları ekranda gösterilir.

#### Adım 2 — TRACE Pilot ve TRACE Browser'ı Başlatın

1. **`.\START_TRACE_PILOT.cmd`** dosyasını çalıştırın. Web, API ve ortak projelerin Git repository kök dizinlerini girin (tamamlamak için boş bırakıp Enter'a basın).
   - Adım 1'de oluşturulmuş geçerli bir tarama varsa yeniden tarama yapılmaz (`Mevcut tarama kullaniliyor`). Kaynak değişmişse otomatik yeniden taranır.
   - Pilot yerel `127.0.0.1:8082` adresinde başlar ve tek kullanımlık oturum anahtarını (`session-token.txt`) gösterir. Pilot penceresini açık bırakın.
2. **`.\START_TRACE_BROWSER.cmd`** dosyasını çalıştırın.
   - Pilot konsolunda gösterilen oturum anahtarını TRACE Browser sağ panelindeki anahtar alanına yapıştırıp bağlantıyı açın.
   - Banka web uygulamasını kurumunuzun mevcut yöntemiyle çalıştırın ve uygulama adresini TRACE Browser adres çubuğunda açın.

*(İsteğe bağlı eski statik ölçüm ve canlı oturum başlatıcı komutları:)*

```cmd
.\RUN.cmd "D:\BankaKaynak" [--trace-evidence latest]
.\START_BANK_APP_WITH_TRACE.cmd --package-pin <PAKET_SHA256> --role WEB --project "D:\BankaKaynak\Web\Web.csproj" [--profile <ProfilAdi> | --urls <Adres> [--environment <Ortam>]]
```

#### Adım 3 — Tıklayın ve Sağ Panelde Zinciri Görün

TRACE Browser içinde uygulamadaki herhangi bir butona, bağlantıya veya forma tıklayın (`NEXT INTERACTION` gibi ek bir düğmeye basmanız gerekmez).
- Sağ panelde tıklanan elemanın `UI → HANDLER → ACTION → ENDPOINT → WEB_ACTION → REFIT → API_ACTION → SERVICE → REPOSITORY → DBSET/ENTITY_CONFIG → TABLE` zinciri otomatik olarak görüntülenir.
- Ön tarama dizininde bulunmayan dinamik bir seçiciye ilk kez tıklandığında tekil analiz 1–2 dakika sürebilir (varsayılan zaman sınırı 90 saniyedir; `TRACE_MAP_CASE_TIMEOUT_MS` ile `10000`–`600000` ms arasında ayarlanabilir) ve sonuç sonraki tıklamalar için önbelleğe alınır.

---


Argümanla başlatma: `.\TRACE.cmd "D:\BankaKaynak"`. Eski komutlar ve §8 gözlem parametreleri desteklenmeye devam eder.
