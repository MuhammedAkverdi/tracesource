# E1 ölçümünü tekrar çalıştırma

46 vakanın otoritesi `docs/evidence/nopcommerce-4.90.8-corpus.json` dosyasıdır.
Bu dosya eski hazırlıktan byte bazında aynen alınmıştır; payda sabittir.
Koşucu ürün koduna veya nopCommerce kaynaklarına yazmaz.

Yerel ön koşullar: `codex/e1-score` dalı, `main` ve HEAD içinde HOTFIX-015
(`5851d32`), Node, offline .NET 9 SDK/paketleri, WebView2, mevcut
`trace-nopcommerce-e1-db` container'ı ve hazırlanmış runtime.
İki nopCommerce kopyası `C:/Users/ALİ/Desktop/trace-external` altındadır.
Özel kurulum değerleri `%TEMP%/trace-nopcommerce-e1-private/private.json`
dosyasından okunur; bu dosya repoya alınmaz.

```powershell
node tests/external-gate/run-score.mjs
node --test tests/external-gate/metrics.test.js tests/external-gate/score-metrics.test.js
node tests/external-gate/privacy-scan.mjs
```

Analiz, driver build'i ve dört tarayıcı segmenti seri çalışır. Her koşu yeni
profil ve sentetik hesap kullanır. G38'in normal ödeme seçimi ekranına ulaşması
için disposable runtime'ın tek ödeme yöntemini ve tek kargo yöntemini atlama ayarları
geçici kapatılır; DOM kurulum adımı radyo girdilerini ve adım geçişini hazırlar.
G25/G26'nın galeri bağlantıları için zoom ayarı geçici açılır. Uygulama
kapandıktan sonra ayarlar eski değerine alınır. Kaynak dosyası değişmez.
Hızlı ölçüm veya başarılı analizin yeniden kullanımı için:

```powershell
node tests/external-gate/run-score.mjs --quick
# veya belirli dizin ile:
$env:E1_ANALYSIS_DIR = 'dist/nopcommerce-e1/analysis-resume'
node tests/external-gate/run-score.mjs --reuse-analysis
```

Yeniden kullanım, analiz başlangıç kimliği, gerçek exit 0 makbuzu ve değişmemiş
ürün digest'i gerektirir. Eksik makbuz başarı sayılmaz. Varsayılan komut yeni
analiz üretir. `prepare-score-driver.mjs`, bağımsız observer'dan driver kaynak
dosyasını tekrar üretir; mevcut ürün uygulamasını referans alır ve değiştirmez.

Çıktılar: `docs/evidence/E1-SCOREBOARD.json`, kısa `.md` ve ignored
`dist/nopcommerce-e1/latest-run.json`. Metrics komutu aynı makbuzdan tekrar üretir:

```powershell
node tests/external-gate/score-metrics.mjs dist/nopcommerce-e1/latest-run.json
```

Native CDP Network receiver'ı, TRACE'in A6/A7 çıktısından bağımsızdır. Yalnızca
method, query'siz güvenli path şekli ve path SHA-256 saklanır. Sunucu başlangıç,
endpoint ve bitiş olayları ayrıca eşleştirilir. Body, header veya cookie okunmaz.
Backend etkisi bu ölçümde uygulama HTTP isteği başlatılmasıdır; DB mutasyonu
iddiası değildir. Trafik yokluğu yalnızca kaydedilen sınırlı pencere için OBSERVED
sayılır; girdinin nedenselliği zaman yakınlığıyla PROVEN yapılmaz.

UI seviyesi ürünün yayımladığı CONFIRMED iddiasıdır. Hatalı iddia skor tablosundan
silinmez; WRONG CONFIRMED olarak işaretlenir. UI_SOURCE yalnızca ilgili kaynak
kartı CONFIRMED ise sayılır. Statik eşleşme, template adayı veya diğer tanı
alanları kendiliğinden kaynak zinciri sayılmaz. Kuyruk kartı için bağımsız oracle
yoksa WRONG null kalır. Gerçek stop kodu bulunamazsa `E1_*` HARNESS kodu kullanılır;
ürün stop kodu olarak sunulmaz.

Exit 0: tam ölçüm ve WRONG 0; exit 1: eksik ölçüm/altyapı; exit 2: tam ölçümde
WRONG pozitif. `NO_GO_WRONG_CONFIRMED` bir ürün bulgusudur, ölçüm araçları ürün
düzeltmesi yapmaz. Full/Canonical bu görevde çalıştırılmaz.
