# G8 kaynak-aware Razor compiler üreticisi — dilim 7

Dilim8 `FinalOutputSubtree`: gerçek final yazıcıya iletilen source-site/occurrence
ve ayrı UTF16 aralık gözlemleri. Kendi exact StringWriter fixture profilinde
literal/raw/helper byte-identical çıktılar ayrılır; suppressed child final range
üretmez, sonradan aktarılan buffer konservatif olarak final raw/helper region'ına
aittir. A3 tüketim kuralları `OUTPUT-SUBTREE-CONTRACT.md` içindedir. Public marker,
request/page/async reference bağı ve final-writer range GE/GD sertifikası değildir;
V2/V3 bypass kapalıdır. Custom/response/ViewBuffer writer profilleri UNVERIFIED.

Bu opt-in deney yalnız TRACE'ın kendi bellekte derlenen fixture'larını işler.
Müşteri kaynağı okunmaz/değiştirilmez/derlenmez; internet veya yeni dependency yoktur.
SDK9.0.318'in yerel gerçek Razor compiler ve Roslyn assembly'leri kullanılır.
S2 capability DISABLED, CLAIM_PROMOTIONS=0; UI_SOURCE kart/A3 guard yolu değişmez.

`SourceEmitterPass`, gerçek MVC Razor optimization IR aşamasında literal,
expression ve taghelper execute node'larını scope ile sarar. Ayrı token source
span'leri korunur; comment gap veya escaped transition için nearestline/bounding
span otoritesi yoktur. Taghelper span'i sayfadaki kullanım bölgesidir; custom
helper C# çıktı bölgesinin veya ürettiği son DOM alt ağacının kaynağı değildir.

`GeneratedCallsiteVerifier`, gerçek generated C# semantic model'inde her scope'un
tek doğru `RazorPageBase.Write`/`WriteLiteral` çağrısı, tekil site ID'si, `this`
receiver'ı ve completion çağrısını doğrular. Unwrapped attribute/direct/nested
Write, eksik/yanlış marker veya çoklu write içeren IR node bu dar profilde reddedilir.
Source/import/dependency/build kapanışı veya bağımsız G8/GV sertifikası üretilmez.

`EmitterRuntime` assembly-local registry'de actual page ve before/after Output
TextWriter nesnelerine process-local opaque IDs verir. Scope await boyunca açık
kalır; completion yalnız generated Write döndükten sonra, exception ise aborted
olarak kapanır. Thread/timestamp/Activity üzerinden join yapılmaz. ID/site/replay,
8192 occurrence /1024 page /1024 writer sınırlarında sticky fault tüm observation'ı
boşaltır. Epoch reset eski scope'un yeni occurrence'ı kapatmasına izin vermez.
Bu spike yeni product ledger/bağımsız claim-retention politikası değildir.

Public marker application tarafından gerçek Write olmadan çağrılabilir. Kalıcı
negatif bu olayı actual empty-output oracle ile gösterir. Marker/closed scope
OBSERVED'dır; hostile-application authenticated native runtime tanığı değildir.
Compiler geçişinin varlığı tek başına GE runtime otoritesini açmaz.

Gerçek framework taghelper suppression testi child literal'in ayrı ViewBuffer
writer'da tamamlandığını, final output'ta olmadığını gösterir. Writer kimliği veya
before/after eşitliği segment append/move/discard/flush/final byte lineage değildir:
expression içinde writer değiştirme ve geçici writer'a yazıp eski writer'a dönme
negatifleri bunu ayrıca gösterir. Exception sonrası aborted scope bile kısmi çıktı
yazmış olabilir; `IHtmlContent.WriteTo` içinde write→throw negatifi bunu sınar.
Owning request/render, async framework lineage,
layout/partial parent, output range ve actual parser/raw node hâlâ UNVERIFIED.

Generated source, source regions, PE image, actual renderer çıktı ve writer/page
nesneleri yalnız fixture belleğinde tutulur. Kalıcı JSON yalnız enum/sayaç/test kodu
ve fixture/compiler artefakt SHA256 taşır; kaynak/body/object address/URL/header yoktur.
Wire/public JSON ingress veya receipt ile certified state oluşturma yolu yoktur.

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File tests/runtime-witness/s2-razor-compiler/test.ps1
```

Betik temiz exact commit, aynı yerel .NET kökü ve SDK9.0.318 ister. Her run taze
output dizini kullanır; default dizin timestamp'le ayrıdır. Eski sonuçlar ezilmez.
Receipt commit/compiler SHA/build/native exit bilgilerini doğrular; source closure
sertifikası değildir. Uzun product/runtime/Full/ikiz gate'leri lider gate betiğindedir.
111 actual S2 saldırı/pozitif/negatif ve 40-vaka ölçümü bu testlerin yerine geçmez.

`tests/runtime-witness/s2-razor-compiler/gate-exit.test.ps1`, gate.ps1'in actual
Step fonksiyonunu ayrı küçük Node stderr/exit oracle'ıyla test eder. 0/3/7 exit,
exit dosyası, PASS/NOT_RUN/FAIL sınıflaması ve EAP restoration doğrulanır;
gate-run/Full/product gate çalıştırmaz. PowerShell5.1 native LASTEXITCODE global
scope'tadır; yerel shadow variable kullanımı gerçek exit'i gizlememelidir.
# Dilim 9 native çağrı filtresi

`NativeEmitterCallsite.cs` ayrı opt-in fixture profiliyle gerçek CLR immediate
caller + loaded IL site expression eşlemesi yapar; fixture girişi
`tests/runtime-witness/s2-native-callsite/test.ps1` dosyasıdır. Varsayılan observation
yolu ve ürün G3/G8 kapıları değişmez. Native caller, source/build/request/buffer/parser
closure yerine geçmez; detay ve source-alias karşı-örneği
`OUTPUT-SUBTREE-CONTRACT.md` sonunda açıklanır.

## Dilim 10 — fixture source/artifact bağı

`GeneratedBuildOutput`, gerçek fixture Razor IR + semantic compiler emit sonucunu,
source checksum ve site/kind/ayrı source span listesini host belleğinde özel immutable
kopya olarak tutar. Ayrı süreç aynı açık deterministic compile profiliyle yeniden
üretir; PE'nin bütün byte'ları selected read-only pinned dosyayla eşleşmeden yükleme
yapılmaz. Aynı MVID'ye sahip değiştirilmiş PE de reddedilir. Yükleme özel process-lifetime
ALC üzerinden yapılır; `RegisterBound` yalnız aynı actual Assembly reference + aynı
source/manifest ile çalışır. Pin dispose edilince occurrence/final-range Read durur;
output ve exception davranışı korunur. JSON/certificate/enable boolean ingress yoktur.

Bu kaynak otoritesi TRACE'in kendi fixture compiler/snapshot'ı kapsamındadır.
Bankanın trusted build/source/import/dependency/compiler closure'ı, native module
instance authentication, loaded helper execution seti, HTTP ownership, buffer/byte
ve parser/raw-node kanıtı hâlâ açık. `sourceClosure=UNVERIFIED`, ürün capability
DISABLED; A3 guard replacement veya G8 CONFIRMED üretmez. Legacy unbound native
source-alias karşı-örneği kalıcı testte korunur. Detay tüketici sözleşmesindedir.
