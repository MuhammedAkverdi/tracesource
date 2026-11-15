# Razor physical subtree — S2 G8/A3 uygulanabilirlik dilimi

Bu üretici `S2_GE_EMITTER` veya `S2_GD_DOM` sertifikası değildir. Ürün S2
capability'lerini açmaz, A3 V2/V3 guard'larını gevşetmez ve UI_SOURCE kartı üretmez.
Windows x64 CLR9 ve kendi fixture'ımız üzerinde opt-in çalışır. Müşteri uygulaması
instrument edilmez, müşteri kaynağı yeniden derlenmez; internet/uzak bağımlılık yoktur.

Gerçek SDK Razor compiler'ının derlediği layout/partial/loop/section, custom
tag helper, suppression, `Html.Raw` ve async sayfalar gerçek MVC/HTTP üzerinden
render edilir. Değişmeyen NativeProfilerSpike, gerçek loaded framework/page/custom
method MVID/token'lerini seçer. İsim, S1 PAGE, DiagnosticSource veya elle oluşturulan
receipt actual method yürütmesi olarak sayılmaz. Native olaylar ve HTTP body yalnız
fixture belleğinde tutulur; kalıcı çıktı sayaç, enum ve artefakt SHA256'dır.

`RazorPhysicalSubtree.Read` gerçek native prefix'in contiguous sequence, tekil
invocation, thread'e özel stack, exact parent, paired STOP/target/outcome ve
kapasite sınırlarını denetler. Hatalı veya eksik prefix hiç occurrence döndürmez.
`Descendants` yalnız seçilmiş CLR method'larının fiziksel çağrı ağacıdır. Async
kickoff/continuation lifetime, request/page nesne sahibi veya render zinciri değildir.
Thread ID join anahtarı, timestamp seçimi veya lexical parent üzerinden render
kimliği türetmek yasaktır. Public JSON girdisi yoktur; sınıflar assembly-internal'dır.

## A3/G8 tüketim protokolü ve otorite sınırı

Observation'ın sınıfı `OBSERVED`, scope'u `PHYSICAL_CLR_CALLS_ONLY` olur. Yapısal
occurrence; native invocation/parent/thread + sabit `EmitterKind` + STOP outcome
taşır. Opaque process-local kimlikler yalnız bellekte kalır; body/value, URL/header,
source path, payload hash/HMAC veya object address ihraç edilmez. `EmitterKind`
PageKickoff/PageContinuation, LiteralWrite/EncodedWrite, TagHelperRun/TagHelperProcess,
RawContentWrite, BufferAppend/BufferMove/BufferWrite enum'larından biridir.

A3 V2/V3 bu gözlemi bir helper/raw method'un çalıştığına ilişkin araştırma girdisi
olarak kullanabilir. Bir source guard'ını kaldırmak için bu observation yeterli
değildir. `verifyRuntimeRazorSubtreeWitness` ayrı G8 seam'idir: yalnız mevcut opaque
receipt referanslarının gizlilik kontrolünü yapar; henüz her zaman
`UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING` döner. Sahte source edge ve yasak alan
canonical `TRACE_STOPPED` kodlarıyla reddedilir. Public receipt veya balanced native
tree doğrulanmış source region/subtree diye sunulamaz.

V2/V3 için gerekli gerçek sertifika ayrıca aşağıdaki zinciri tamamlamalıdır:

1. Exact host process epoch + actual owning request/render/page instance;
   async ExecutionContext/continuation ve layout/partial/component parent zinciri.
2. Güvenilir compiler/build/source/import/dependency closure'dan exact executed
   emitter callsite/source span'e kayıtlı kimlik. Method token sayfa içindeki literal
   callsite değildir; PDB/metadata/checksum tek başına build closure oluşturmaz.
3. Occurrence → buffer segment append/move/discard/reorder → final response decoded
   byte range. Suppressed veya discard edilen child markup son response'un alt ağacı
   sayılmaz. Aynı partial/loop'daki bütün occurrence'lar ayrı tutulur.
4. Kaynak document response/loader/generation → gerçekten tüketilen parser input →
   exact raw node; repair/encoding/fragment insertion ve mutation lineage.

Eksik halka atlanmaz. Opaque observation kimliklerini caller'ın source span/DOM
etiketiyle birleştirmek tanık üretmez. Bu producer'ın balanced call prefix'i bile
render hâlâ beklerken tamamlanmış olabilir; final output bu prefix'ten çıkarılamaz.

CLR9/SDK9.0.318 fixture'ının actual IL/Portable PDB ölçümü: 15 `WriteLiteral`
call instruction ve 10 `Write` call instruction için görünür source sequence
point'i 0; `.cshtml` içinde görünür diğer sequence point sayısı 6. Kaynak expression
ve statement symbol'ü emitter callsite/source span'i yerine kullanılamaz. Bu ölçüm
yalnız bu compiled fixture/profil içindir; bütün Razor compiler sürümleri için
genellenmez. GE için güvenilir compiler emitter instrumentation/callsite receipt'i
ve buffer segment hareketlerinin actual tanığı ayrıca gerekir.

## Yeniden üretim

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File tests/runtime-witness/s2-razor-emitter/test.ps1
```

Betik temiz exact commit ister; mevcut offline CLR9/ref packs ve MinGW kullanır.
Diğer ağır gate'lerden bağımsız küçük fixture testidir. Uzun matris/Full/ikiz
koşuları liderin gate-run/GATE_REQUEST akışındadır. CLR5–8 profili, WebView2 parser,
111 actual S2 kontrolü, 40-vaka kazanımı ve genel ürün CONFIRMED sertifikası bu odak
deneyin kapsamı değildir. Rapor ayrıntıları `.trace/rw-s2-impl-report.md` dosyasındadır.
