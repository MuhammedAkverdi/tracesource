# NAV-FORMS B2/A3 kalıcı corpus

`node tests/pilot-browser/nav-forms-b2/run.mjs`: exact HEAD/temizlik/kaynak digest
makbuzu ile B1 **149**, değişmeyen B2 **42** (30 negatif + 12 pozitif), ayrıca
A3 native accessor/tri-state ve host token karşı-örnekleri. Yerel NuGet cache,
internet yok. Eksik sayım, nonzero exit veya beklenmeyen CONFIRMED koşuyu düşürür.

B2 kaynak: `audit/nav-forms-b2` @ `a3773dc`; `delta-vm.mjs` ve `Delta.cs`.
42 vakanın beklentileri korunmuştur; yollar kalıcı test dizinine uyarlanmıştır.
K6 aynı altı authenticated host/CDP replay için 6/6 VERIFIED/CONFIRMED ister.
Bu koşu gerçek UA/native davranışı veya bağımsız audit PASS kanıtı değildir.

Native B1 33 kontrol ve ürün NAV/WebView2/Full koşuları ayrıca lider gate isteğinde.
