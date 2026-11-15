# G8 CDP yeniden ayrıştırma prototipi

DEVAM NOTU9 kapsamında offline, sentetik fixture için OBSERVED uygulanabilirlik dilimi.
`DocumentObservation` hiçbir S2 capability, A3 guard veya CONFIRMED receipt üretmez.
Admission/K1 dosyalarına bağlanmaz. `candidateObserved` yalnız bu prototipteki
karşılaştırmaların geçtiğini gösterir; parser/source sertifikası değildir.

Gerçek G8 fixture üreticisi: pinli Razor compiled view → `OwnedMvcBufferTree`
UTF8 byte aralıkları → `ReceivingMvcResponse` HTTP1 penceresi →
`CompletedResponseLedger` SAME native completed request. Fixture managed byte'ları
geçici bellekte tutar. CDP `Network.getResponseBody` çıktısı local anonymous pipe
üzerinden bu byte'larla karşılaştırılır. Özgün producer baytları aynı pipe'ta
geçici tutulur; BOM kaldırılmış CDP text için strict decoder eşliği ayrıca
denetlenir. Kopyalar silinir. Üretici
gözlemi veya eşitlik, native socket/actual decoder consumption sertifikası değildir.

CDP `Page.navigate` frame/loader ile tek Document response ve tek document-start
isolated-world context seçilir. HTML/HTTP1/status200/UTF8/no-compression/no-cache
profili dışı kapanır. `DecoderWitness` Content-Type charset, UTF8 BOM ve ilk1024
özgün byte'taki meta/pragma declaration'larını okur. BOM→transport→meta önceliği
ve live `document.characterSet` eşliği gerekir; varsayılan encoding tahmin edilmez.
Destek UTF8 ile sınırlıdır; bozuk/duplicate/eksik authority ret olur.
Script çalıştırmayan Chromium `DOMParser` aynı input'u
yeniden ayrıştırır; CDP `DOM.getDocument` node türü/adı/metni/attribute/doctype/
templateContent/child sırası ile birebir karşılaştırılır. İlk karşılaştırma
eşitsizliği o navigation için kalıcıdır. Sonraki sibling değişimi hedefte
eşitlik/path/kimlik gözlemi korunursa yalnız ilgili subtree'yi durdurur.

Document-start isolated `MutationObserver` attribute/characterData değişimlerini,
çıkarılan alt ağaçları ve parse sonrası childList değişimlerini WeakSet tombstone
olarak tutar. Eski DOM'a döndürmek hedefi temizlemez. Hedefte mutation varsa sonuç
`G8_BROWSER_TARGET_MUTATED`; yeni navigation bağımsız temiz gözlem sağlar. CDP
DOM mutation olayları ayrıca sayılır; DOM enumeration öncesinde lazy tree
aboneliği tam değildir. İki observer okuması arasında mutation/revision değişirse
okuma geçmez. Limitler: body256000 byte, tree8192 node, mutation8192 record.

## Açık sertifika sınırları

- CDP string response UTF8 ile tekrar kodlanır; browser socket byte'ları/decoder
  invocation'ı değildir. Base64 dönüş de actual parser consumption kanıtı değildir.
- UTF8 header + live `document.characterSet` eşitliği encoding gözlemidir;
  BOM/transport/meta seçimi özgün producer baytlarında denetlenir. Browser'ın
  socket input'u/decoder invocation'ı ve redirects/compression/TLS kapanışı yoktur.
- DOMParser scripting-disabled context'tir. `noscript`, fragment/AJAX,
  custom element/shadow DOM/foreign-content profilleri sertifikalı değildir.
- Parser initial childList ile script childList müdahalesi observer tek başına
  ayıramaz. Navigation öncesi Debugger.scriptParsed + actual context takibi bu
  nedenle ilk complete okumada scriptsiz profili zorunlu kılar. Script/unsupported
  HTML context adayı durur. innerHTML/outerHTML restore, attribute/text/child
  değişimi ve document.write retleri vardır. Bu bounded profil engine sertifikası
  değildir; CDP lazy event boşluğu tam mutasyonsuzluk kanıtı sayılmaz.
- Konumlu parse5 source offsets → emitter subtree → actual CDP backendNodeId
  eşlemesi sağlar. Aynı içerikli unbound navigation eski frame/loader tanığını
  kullanamaz; loader ve isolated context iki okumada yeniden denetlenir.
  Selector/path sentetik hedef seçimidir; clicked raw-node/session arm/seal
  ve future mutation revocation ürün host'una bağlıdır.
- C# retained row ile CDP response bağlantısı serial sentetik driver gözlemidir;
  host-ledger/socket instance sertifikası veya müşteri repo build closure değildir.
- CompletedResponseLedger.ReadEmitter SAME actual native ticket'in OnCompleted
  kaynak geçmişini okur. Tree'nin private EmitterHistory'si actual page/occurrence,
  compiled binding ve mevcut emitter epoch'u saklar; source lease kapanışı,
  epoch reset, foreign ticket/replay/ledger close yükselmeyi durdurur. Retired
  HttpContext source lease yerine kullanılmaz. HostCertificate UNVERIFIED'dır.
- Main-world native prototype/DOMParser getter bütünlüğü ve engine offline pin
  sertifikası ürün host'u tarafından kapatılmalıdır. Bu modül opt-in fixture'dır.

Bu nedenle tüm sonuçlarda `state=UNVERIFIED`, `parserLineage=UNVERIFIED`,
`productCapability=DISABLED`, `confirmedClaims=0`. Body/değer/payload hash'i
çıktı veya dosyaya girmez. Ürün claim sayısı değişmez.

## Onaylı konumlu ayrıştırıcı — DEVAM NOTU10

Lider parse5 7.2.1 (MIT) ve entities 4.5.0 (BSD-2-Clause) kullanımını onayladı.
Dağıtımlar LICENSE ile `../vendor/` altında; SHA256 manifesti ve startup pin
doğrulayıcısı tek otoritedir. node_modules import/fallback, npm veya indirme yok.

`LocatedParser` parse5 kaynak UTF16 konumlarını strict UTF8 byte aralıklarına
çevirir. CRLF/entity/emoji konumları özgün baytlarda kalır; surrogate içi boundary,
invalid UTF8, eksik/end-tag repair, implicit target child, foster/clone/overlap
ve emitter boşluğu ret alır. Script/noscript/on* handler/custom element/foreign/
iframe/object/embed bağlamları offset adayı üretmez; template hedefi desteklenmez.
Bağımsız repaired sibling, açık ve tekil literal hedefin eşlemesini bozmaz.

Actual Chromium DOMParser replay ağacı parse5 ağacıyla da eşleşir. Canlı hedefin
tree path'i ve CDP backendNodeId'si, aynı retained G8 response byte-range'lerinin
tam coverage'ıyla kesiştirilir. Her gerçek output write'ın occurrence/page/site ve
Razor source region aralığı korunur; source precision `EMITTER_REGION`'dır,
source dosyasında elemanın daha dar aralığı tahmin edilmez. Helper kaynaklı
write varsa disposition `TRANSFORM`, tüm write'lar literal ise `LITERAL`.

`offsetCandidateObserved` yalnız aynı fixture karşılaştırmalarının geçtiği anlamına
gelir. Mutasyon/eşitsizlik/unsupported durumda mapping silinir. Adayın state'i
OBSERVED; dış sonuç UNVERIFIED/claims0/DISABLED kalır. Source/body/tree değerleri
local transient bellekte/pipe'ta; çıktı yalnız offset/identity/boolean/count'tur.
Selector/backendNodeId gerçek click receipt'i değildir; managed history ve CDP
eşitliği host-ledger/actual consumption sertifikası değildir. Tam script-time
mutasyon coverage, build/helper closure ve genuine admission/A3 E2E açık kalır.
Yukarıdaki tarihsel offset yokluğu yalnız DOMParser prototipi için geçerlidir.

Çalıştırma: `tests/runtime-witness/s2-g8-browser/test.ps1` (yerel .NET9/Chromium;
native profil offline mevcut kaynaklardan build edilir veya explicit path ile verilir).

## Tamamlanmış helper geçmişi

Aynı native completion ticket'i artık her compiler-bound emitter için private,
revocable helper lease'ini taşır. Retired HttpContext okunmaz; actual helper
instance/Init/ProcessAsync/sıra kayıtları ve literal NO_HELPERS yeniden doğrulanır.
Browser yalnız hedefin byte aralıklarına değen occurrence/page/site kümelerini
kullanır. Eksik helper kümesi ilgili hedefi durdurur; bağımsız literal sibling
OBSERVED adayı korunur. Helper reset eski lease'leri kalıcı geri çeker; yeni
render yeni epoch ile çalışır. Execution dizisi kopyası kayıt otoritesi değildir.

helperSetObserved küme gözlemidir. helperOutputCoverage ayrı ve sınırlıdır:
IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY işlem izi değildir;
SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY tam çıktı değeri kanıtı değildir.
Her iki profil OBSERVED kalır; hostCertificate UNVERIFIED ve capability DISABLED.
Banka build/socket/browser tüketimi ve tam helper sertifikası kapanmadan bu
alanlar A3 CONFIRMED facts'e dönüştürülemez. Exact sözleşme:
.trace/rw-s2-g8-admission-contract.md.
