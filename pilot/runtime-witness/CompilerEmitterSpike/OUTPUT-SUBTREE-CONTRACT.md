# A3 V2/V3 runtime çıktı bölgesi tüketim sözleşmesi — v0 OBSERVED

Bu arayüz `FinalOutputSubtree` tarafından yalnız opt-in fixture belleğinde
üretilir. Ürün G3/G8 otoritesi veya V2/V3 veto kaldırma yetkisi değildir.
`productCapability=DISABLED`, `sourceClosure/outputLineage/parserLineage=UNVERIFIED`.

## Canlı compiler/helper/final-writer birleşimi

`EmitterSubtreeWitness.Read(actual internal Render, occurrence)` caller snapshot'ı
almaz. Render/source lease, actual page reference, completed emitter ve current
helper registry yeniden okunur. Compiled view subject aynı actual pinned loaded
Type'tan gelir; helper source bölgeleri ve final write bölgeleri exact eşleşir.
Helper emitter için tek, closed/fault-free, tüm Init/ProcessAsync çağrıları
tamamlanmış ve ordinal kümesi eksiksiz kayıt gerekir. Literal/expression emitter
için compiler helper seti boş olmalıdır. Bu, parser elementi için helper0 kanıtı
değildir: bir compiler literal write birden fazla HTML node içerebilir.

Range'ler UTF16 final StringWriter birimindedir; discontiguous actual writes
birleştirilmez. Final sink'te bulunmayan completed emitter `NOT_IN_FINAL_SINK`
taşır; bunu SuppressOutput çağrısı, visible node veya literal source claim'i
diye yorumlamak yasaktır. Kaynak kapanışı/reset/cross-render/eksik helper seti
sonuçta Observation=null döndürür; retained OBSERVED record otorite değildir.
`HelperSetState=COMPLETE` bounded fixture dispatcher kapanışıdır; `State=OBSERVED`,
`ProductCapability=DISABLED` kalır. Bu kayıt A3 wire certificate adapter'ı değildir.

Helper execution actual Type MVID/token ve Init/ProcessAsync/sınırlı framework
Process dispatch subject'lerini taşır. Before/After slot IsModified bilgisine ek
olarak attribute object kimlik sırası, Content object replacement ve null tag
gözlenir. Aynı sayıda attribute değiştirilmesi count eşitliğiyle kaçırılmaz.
Karşılaştırılan attribute/content referansları yalnız actual çağrı boyunca
yereldir; gözleme ad/değer/content/body/hash yazılmaz.

`HelperOutputBoundary` exact net9 `DefaultTagHelperContent` storage alanlarını
şekil kontrolüyle okur. Beş slotta string/exact `HtmlString` immutable değerleri
ve encoding türü before/after karşılaştırılır; `IsModified` zaten true olsa da
değişim ayrılır. Attribute adı/style/sırası ve yalnız exact immutable primitive
değerleri karşılaştırılır. Geçici değerler Complete/Dispose sonrası lease'den
silinir; `OutputDelta` yalnız ChangedSlots/UnknownSlots/AttributesChanged/
AttributesUnknown taşır. GetContent/CopyTo/MoveTo/WriteTo veya custom Equals/
ToString çalıştırılmaz. Slot başına 1024 entry/1048576 karakter, attribute için
1024 entry/1048576 karakter sınırı vardır.

`MutationCoverage=IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY` yalnız bütün helper
çağrılarının iki sınırı karşılaştırılabildiğinde verilir. Custom content/container,
content subclass, mutable attribute veya kapasite aşımı kendi karşılaştırmasını
UNVERIFIED yapar; coverage `SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY` kalır. Bağımsız
sibling etkilenmez. Helper yoksa `NO_HELPERS` olur; bu parser-node helper0 kanıtı
değildir. Bu profil çağrı içindeki her mutasyonu, geç async değişimi, component
çağrılarını veya native host otoritesini sertifikalandırmaz. State OBSERVED ve
ProductCapability DISABLED korunur; full helper certificate hâlâ eksiktir.

## Kimlik ve alanlar

## Kapalı managed UTF8 profili (dilim7, OBSERVED)

`OwnedUtf8Output` sealed yazıcı kendi özel MemoryStream'ini ve gerçek framework
StreamWriter/UTF8Encoding(false,false) encoder'ını tutar. AutoFlush gerçek byte
çıktısını her yazım sonunda görünür yapar; byte offset'i UTF16'dan hesaplanmaz.
`OutputByteRange(Start,Length,Occurrence,Page,Site)` gerçek sink Length farkını
taşır. Payload yalnız geçici yazıcı belleğindedir; snapshot/receipt/log body veya
body hash taşımaz. `CopyBytes` yalnız yerel fixture baseline karşılaştırması içindir.

Kaynak/helper birleşiminde `SinkProfile=OWNED_UTF8_ENCODER`,
`OffsetUnit=UTF16_OWNED_UTF8_WRITER`, `ByteOffsetUnit=MANAGED_UTF8_ENCODER_OUTPUT`
kullanılır. Byte aralıkları tam, sıralı, disjoint ve writer bölgelerinin aynı
occurrence/page/site kimliklerine bağlı olmalıdır. Literal/raw/helper/suppression
ayrımı korunur. Aynı byte'ı üreten iki render ayrı offset uzayları taşır.

Orijinal sink alias'ına doğrudan yazım, reuse/dispose, marker dışı yazım, capacity,
source revoke ve canceled write aralıkları iptal eder; uygulama çıktısı korunur.
Surrogate çifti aynı occurrence'ın iki sync/async yazımına bölünebilir. Başka
occurrence'a bölünme, malformed surrogate, pending high-surrogate ile flush veya
render kapanışı proof'u durdurur; framework replacement/output semantiği değişmez.
Sink reuse ilk owner'ı da iptal eder; bağımsız sink/render etkilenmez.

Bu profil ASP.NET ViewBuffer/request/response stream, encoding/compression hop,
HTTP socket teslimi veya gerçek browser parser girdisi değildir. `State=OBSERVED`,
`ProductCapability=DISABLED`, source/output/parser UNVERIFIED kalır. A3 ingress
sertifikası veya 16 local vaka için UI_SOURCE kazanımı üretmez. Exact StringWriter
fixture profili önceki sınırlarıyla korunur.

`Begin(actual RazorPageBase, actual compiler sites)` bir render lease yaratır;
aynı page reference'ın ikinci lease'i reddedilir. Lease actual `HttpContext`
reference'ını ve mevcut final `TextWriter` reference'ını pinler. Bunlar native
request/runtime authentication sertifikası değildir. `RenderId` process-local
opaque counter; source view ve offset bölgeleri actual Razor IR manifest'indendir.
Hiçbir metin/body/attribute değeri, adres, URL, cookie veya header kaydedilmez.
Bu dilimde destekli final sink yalnız exact framework `StringWriter` tipidir.
Alt sınıf/custom writer'ın karakterleri değiştirmediği veya buffer'ı aynen
ilettiği varsayılmaz: Fault/Ranges=[] olur, uygulama yazımı korunur. ASP.NET
response/ViewBuffer writer profili ve byte/encoding transfer henüz destekli değildir.
Manifest aynı loaded page assembly için producer registry'deki site/kind/ayrı
view-offset region listesiyle birebir eşleşir. Caller'ın farklı manifest'i veya
aynı çıktıyı veren foreign assembly'si Fault olur. Registry yalnız fixture'ın
gerçek semantic compiler doğrulaması sonrası internal Register ile doldurulur;
128 assembly sınırı ve epoch reset vardır. Bu managed registry native/runtime
authentication veya loaded artifact→müşteri snapshot sertifikası değildir.

`OutputSubtreeRange`:
- `Start`, `Length`: final TextWriter'a başarıyla iletilen UTF16 karakter aralığı.
  Response byte offset'i/encoding/parser input/node id değildir.
- `Occurrence`, `Page`, `Site`: actual emitter registry occurrence/page ve compiler
  site kimliği. AsyncLocal immutable frame parent zinciri await boyunca scope'u
  taşır; thread, zaman veya Activity eşitliğine göre join yapılmaz.
- `Kind`: `Literal`, `Expression`, `TagHelper`.
- `Regions`: ayrı compiler source region'ları (view + absolute UTF16 offset/length).
  Discontiguous token'lar tek bounding range'e genişletilmez.

`OutputSubtreeSnapshot`: opaque `RenderId`, `Fault`, `Closed`, `Length`, `Ranges`.
Sadece `!Fault && Closed` final-writer gözlemi olarak kullanılabilir. Bu şartlar
CONFIRMED üretmez. Source/manifest/lease JSON'dan yüklenmez; wire ingress yoktur.

## Alt ağaç değerlendirme kuralı

Bir helper/raw producer birden fazla final writer call üretebilir; aynı occurrence
aralıkları sıra ile taşınır, aralarındaki başka occurrence'a ait karakterler
producer'ın bounding alt ağacına katılmaz. Literal source bölgesi ayrı kalır.
Actual `GetChildContentAsync` çıktısı buffer'a yazılıp helper tarafından final
writer'a iletilirse final range konservatif olarak enclosing helper usage
bölgesine aittir; buffer child'ın literal kökeni kanıtlanmış sayılmaz.
`SuppressOutput` ile atılan child'ın completed emitter scope'u final range vermez.
Raw markup ile byte-identical literal, occurrence/site/region düzeyinde ayrıdır.

Gelecekte A3 yalnız **ayrıca sertifikalı** request/render/source/compiler/runtime,
buffer/final-byte ve consumed-parser/raw-node lineage ile aynı raw-node'un
parser-input aralığını bütün bu final aralıklara birebir bağladıktan sonra
`Expression`/`TagHelper` intersection'ını ilgili node subtree'de TRANSFORM
sayabilir. Diğer node'larda literal devamı ayrıca literal source-node proof ister.
Parser repair, kısmi node, açık tag'in başka occurrence ile kapanması veya
aralıklar arasında ambiguity varsa global veto kaldırılmaz. Aralıklar DOM alt
ağaç kimliği değildir. Bu v0 ile A3 V2/V3 daraltması **yasaktır**.

## Fail-closed ve açık üretici sınırları

128 active render /1024 site /4096 source region /8192 final-write range sınırları
vardır. Active render limitinde yeni lease reddedilir; existing lease korunur.
Emitter registry fault/reset açık render'ları geçersiz kılar; Noop inner emitter
çıktısı outer literal'in kaynağına yeniden atanmaz.
Capacity, attribution eksikliği, foreign request/page, writer değişimi, concurrent
write, stale emitter reset, sink kısmi-write exception ve geç/tekrarlı dispose
yalnız ilgili render'ı Fault yapar; Ranges boş döner. Uygulama yazımı/exception'ı
aynen iletilir, collector uygulamanın writer'ını kapatmaz. Writer değiştirilmişse
dispose o writer'ı ezmez. Kapalı retained wrapper'a geç yazım tombstone'u
geçersiz kılar. Final response stream flush/encoding ve nested render parent
zinciri henüz sertifikalı değildir.

Application public marker'ı taklit edip gerçek final writer'a yazabilir; collector
o gerçek yazımı OBSERVED olarak kaydeder. Empty marker tek başına range yaratmaz.
Public marker + actual write native executed compiler callsite authenticity
yerine geçmez. Hostile uygulama writer'ı gizlice değiştirebilir veya buffer yazımını
scope içine sonradan sokabilir: compiler/native/build closure ve buffer lineage
çözülmeden bu protokol kaynak kanıtı olamaz. Kısmi çıktıyı yazdıktan sonra emitter
throw ederse range görülebilir; aborted occurrence başarılı render sertifikası
değildir. A3/G8 tüketimi bu v0'da da UNVERIFIED kalır.
Original StringWriter/StringBuilder alias'ına dışarıdan yapılan yazım veya aynı
uzunlukta rewrite de bu sarmalayıcıyı atlayabilir. In-memory baseline/output oracle
kendi fixture'ındaki aralıkları doğrular; genel mutation/buffer/authentication
sertifikası üretmez. Consumer lease'i yeniden okumadan eski snapshot'a güvenmez.

## Dilim 9 — opt-in native çağrı noktası filtresi

`NativeEmitterCallsite` yalnız kendi CLR9 fixture sürecinde açıkça etkinleştirilir.
Varsayılan compiler/subtree gözlem yolu aynıdır. Native CLR `ModuleLoadFinished`
method MVID kökünü, `JITCompilationFinished` seçilmiş modüllerin IP→IL haritasını
üretir. Reader→`EmitterRuntime.Enter`→generated `MoveNext` üç ardışık managed frame
zorunludur; ancestor araması ve nearest IL/line seçimi yoktur. Tam prefix yoksa,
metadata/JIT map eksikse veya map çelişkiliyse marker observation verilmez.

Loaded IL'deki tek sabit site argümanı, exact page-type local load ve actual
`EmitterRuntime.Enter` method token'i okunur. Sadece bu call expression'ın decoded
instruction offset'leri ve immediate successor tanınır. Await-spanning scope için
yalnız aynı state machine'in `IEmitterScope` field'ına immediate store ile bağlı
receiver load offset'i de tanınır. Arbitrary offset aralığı genişletilmez. Native
adresler bellekte kalır; wire yalnız MVID/token/IL offset/flags taşır. DLL ürüne
yüklenmez, müşteri uygulamasına attach/build/restore yapılmaz.

Fixture PROVEN: literal/raw/helper/loop çağrıları ve reverse async completion gerçek
native caller ile eşleşir; registered actual page/site kullanarak dışarıdan çağrılan
public marker reddedilir. Eksik native capability uygulama çıktısını değiştirmez.
Bu filtre owning HTTP request/page object, source/build closure, final buffer/byte
ve consumed parser/raw node sertifikası değildir. Metadata MVID/token eşitliği,
host-pinned runtime module instance/artefact authentication yerine geçmez.

Kalıcı karşı-örnek: aynı actual native caller/site, internal registry'ye farklı view
region manifest'i verilirse OBSERVED range'de o region görülebilir. Native callsite
eşleşmesi tek başına source closure değildir. Alias fixture'i CONFIRMED üretmez;
`productCapability=DISABLED`, `callsiteAuthority=UNVERIFIED`, G8/A3 V2/V3 retleri
devam eder. Source receipt tüketicisi bu native gözlemi source authority sayamaz.

## Dilim 10 — host fixture rebuild/load ilişkisi, v0 değişmez

Yeni private `GeneratedBuildOutput`/`SourceArtifactBinding`, TRACE'in gerçek fixture
compiler emit'ini özel kopyayla tutar; başka süreçte aynı deterministic profil ile
üretilen PE'yi bütün byte'larda doğrular ve read-only file lease altında kendi ALC'sine
yükler. Actual Assembly reference/source checksum/site manifest eşleşmesi zorunludur.
Source/view aliası, site/kind/offset değişimi, foreign assembly, aynı MVID'li değiştirilmiş
PE, bozuk UTF16 ve closed lease ret üretir. Malformed source normalizasyon/replacement
ile kabul edilmez. Final range lease kapandıktan sonra doğrudan Read ile de boşalır.
Bu private build bağı fixture içinde PROVEN bir rebuild/load ilişkisidir; mevcut
`OutputSubtreeSnapshot`/`OutputSubtreeRange` alanlarına veya OBSERVED seviyesine değişiklik
getirmez. Public/legacy unbound native marker source closure sağlamaz.

**A3 tüketici sözleşmesi:** tüketici `verifyRuntimeRazorSubtreeWitness` üzerinden yalnız
host-certified facts kullanabilir; `sourceClosure`, `outputLineage`, `parserLineage` ve
tam eleman-başı `helperLineage` CONFIRMED olmadan replacement yoktur. Aynı snapshot/source
checksum/compiled-view, request/response/attempt/render/page/segment, loader/document/
generation/raw-node kimlikleri ve actual executed helper seti eksiksiz eşleşmeli; her
node aralığı final parser-input bytes ve source bölgeleriyle ambiguity olmadan kapanmalıdır.
Literal ve helper/raw subtree ayrımı bu kapanıştan sonra yalnız ilgili node'da uygulanır.
Dilim10 yalnız fixture PE/source-manifest bağı üretir; native loaded module instance,
bank source/import/dependency/compiler closure, request ownership, buffer/final bytes,
consumed parser/raw-node ve helper execution completeness hâlâ UNVERIFIED/NOT_PROVEN.
Bu nedenle A3 mevcut OBSERVED/eksik tanığı reddetmeye devam eder; G3/G8/V1/V2/V3 ve
CONFIRMED sayaçları değişmez. Receipt, nativeMatches veya source hash tek başına
host-certified facts seviyesine yükseltilmez.

## G8 helper lineage — compiled view metadata, OBSERVED sınırı

Compiler source item'ın FilePath/RelativePhysicalPath bilgisi gerçek Razor
`RazorCompiledItemAttribute` ve `RazorSourceChecksumAttribute` üretimini açar.
`SourceArtifactBinding.TryDescribe` yalnız private rebuild PE lease'indeki actual
loaded page Type, tek `mvc.1.0.view` compiled item, parametresiz declared ExecuteAsync,
SHA256 kaynak checksum'u ve tüm emitter region view yolları eşleşirse fixture-local
`CompiledViewSubject` verir. MVID/type/Execute token + identifier/source checksum
metadata'sı response body hash'i veya bank build-closure certificate değildir.
Foreign page Type ve closed source lease subject vermez. Unbound observation null
subject taşır; source lease kapanınca helper satırının region/set/subject'i geri çekilir.

Gerçek framework runner'a verilen delegating ITagHelper'lar her element occurrence
için actual helper instance, Init/ProcessAsync method subject, complete/order ve beş
output slot IsModified snapshot'ını gözlemler. Framework TagHelper.ProcessAsync
base dispatch'i dışındaki arbitrary async override'ın iç Process çağrıları bilinmez.
IsModified/count değişimi her content/attribute mutasyonunun eksiksiz kanıtı değildir.
Exact compiler descriptor seti ile actual helper tipi eşleşmelidir; activator subclass,
ITagHelperComponent ve incomplete set yalnız kendi element'ini fault yapar.
İlk ret kodu korunur; snapshot array'i retained seti değiştiremez.

Gerçek MVC HtmlHelper.PartialAsync / ViewComponent invoker / RazorView.RenderAsync
fixture'larında aynı partial'ın iki render'ı ve component iç helper'ı ayrı page ve
occurrence alır. İç source region'lar parent view'a mal edilmez; buffer'dan final
writer'a taşınan çıktı parent Expression olarak konservatif kalır. View name resolver
fixture seam'idir; nested request/render/buffer identity sertifikası değildir.
Flush ile UTF8 byte dönüşümü ve ters chunk sırası fixture'ları mevcut exact StringWriter
profilinin dışında fault/empty ranges alır; uygulama çıktısı aynen korunur.

Yeni alanlar iç gözlem tiplerindedir; public/wire/A3 v0 sertifika şeması genişlemez.
`sourceClosure/outputLineage/parserLineage/helperLineage=CONFIRMED` veya ürün
UI_SOURCE yükseltmesi yapılmaz. Gerçek A3 tüketicisi opaque OBSERVED referansları
`UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING` ile, caller checksum/helper alanlarını
`TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD` ile reddeder. Bu entegrasyon
literal/helper CONFIRMED kabulünün kanıtı değildir.

## Kapalı MVC ViewBuffer profili

`OWNED_MVC_VIEW_BUFFER_UTF8` gerçek offline framework `ViewBuffer` üzerinde
private `IHtmlContent` segment kimlikleri taşır. Framework tipi net9'da internal
olduğundan tam adla kendi framework assembly'sinden oluşturulur; uygulama tipi
veya alternatif builder seçilmez. Actual `MoveTo`, `CopyTo`, `Clear`, `WriteTo`
işlemleri çalışır; segmentler actual owned encoder'a boşaltıldığında byte aralığı
üretilir. Kuyruğa ekleme sırası final byte offset'i sayılmaz. Flush'tan önce
discard edilmiş ve suppressed segmentler final aralık üretmez.

Kopya segmentin ikinci drain'i, marker dışı alias, sink reuse, kapasite, writer
değişimi, source lease kapanışı ve reset fault/empty ranges verir. Aynı view'un
async ters tamamlanan render'ları ayrı source/helper/byte offset uzayları taşır.
Payload yalnız private geçici buffer/encoder belleğindedir; receipt metadata'dır.

Bu profil fixture'ın sahip olduğu buffer'ı kapatır. MVC'nin gerçek request/root
RazorView/layout/partial/component buffer ağacının sahipliği veya native caller
sertifikası değildir; HTTP response/compression/socket ve consumed parser/raw
node zinciri açık kalır. State OBSERVED, ProductCapability DISABLED korunur.

## Actual MVC buffer ağacı / managed response write

`OwnedMvcBufferTree` actual `RazorView.RenderAsync`, layout `RenderBody`,
`HtmlHelper.PartialAsync` ve ViewComponent invoker'ının kullandığı exact framework
`ViewBufferTextWriter.Buffer` içine private source-labelled `IHtmlContent` leaf
koyar. Scope yalnız aynı actual `HttpContext` referansındaki sayfayı kabul eder;
emitter/page/source kimliği mevcut registry'den gelir. Render kimliği mevcut
`FinalOutputSubtree` sayacını paylaşır; receiving request için yeni ID üretilmez.
Scope wrapper'ı `CaptureSink` için gerçek underlying MVC writer'a açılır.

Fixture-owned `BufferScope` gerçek framework pool'un page/return işlemlerini
devralır; final writer geçişini doğrudan kapalı UTF8 encoder'a verir. Default
MVC `PagedBufferedTextWriter` source leaf'ini materialize eder ve UNVERIFIED
kalır. Bu explicit renderer profili default MVC/banka sertifikası değildir.
Nested leaf'ler actual buffer movement'ta kökenini korur; queue sırası final
offset sayılmaz. Aynı partial iki render ayrı occurrence/page, duplicate
RenderBody iki drain'de ret, IgnoreBody ve SuppressOutput final aralık0 verir.
Alias/capacity/context replacement/source revoke/reset eski ranges'i geri çeker.

`OwnedMvcResponseOutput` yalnız kapalı ve live tree'yi aynı actual context'in
`IHttpResponseBodyFeature.Writer.WriteAsync` çağrısına bir kez taşır. Source/body
feature/writer ve cancellation before/after tekrar okunur; replay, foreign
context, late feature replacement ve failed flush receipt üretmez. Geçici byte
kopyası finally'de sıfırlanır. Snapshot yalnız State/Code/SourceByteLength/
Completed/disabled capability/unverified parser taşır; body/hash/header yoktur.
Yerel Kestrel fixture client-byte eşitliği bağımsız OBSERVED oracle'dır.

`G8ResponseSpike.ReceivingMvcResponse` aynı actual context'i mevcut
`ReceivingRequestRuntime.Owning(context)` native receiving occurrence'a render
kapanmadan bağlar; before/after/Read aynı live owner'ı tekrar okur. Yeni receiving
ID veya caller certificate alınmaz. Retired/pool reuse, feature replacement,
receiver disposal ve replay monotonik UNVERIFIED'dır. Retired Features okuması
ObjectDisposedException yerine false'a kapanır. Bu bounded native HTTP1 fixture
üreticisidir; host startup/admission'a henüz bağlanmadı.
Managed context/body feature nesne kimliği certified response/socket,
compression/framing veya accepted browser delivery'nin yerine geçmez.
ResponseByteLength downstream HTTP offset değildir. Default pipeline'da
unowned write/middleware transformation ve context pool reuse authority eksikleri
açık kalır. Host source/build, helper/native callsite ve consumed parser/raw-node
sertifikası olmadan A3/G8/UI_SOURCE CONFIRMED açılmaz; admission'ı lider birleştirecek.

OPEN-G8-03 için required producer hâlâ actual browser decoder/parser invocation
input → tokenizer/raw-node occurrence → parser repair/clone → live DOM revision
bağıdır. Client received bytes, DOM/text eşitliği ve CDP response-body okumaları
bu consumer hook'u vermez. AJAX/innerHTML için ayrı insertion/fragment parser
ownership gerekir; mevcut `UNVERIFIED_RW_S2_DOM_BINDING_MISSING` korunur.

## HTTP1 managed response penceresi

`G8ResponseSpike.Http1ResponseWindow`, mevcut native receiver'ın SAME actual
HttpContext/HTTP1 protocol nesnesini kullanır. Exact offline framework
`Http1Connection<HostingApplication.Context>`, native request/response/body
features, `HttpResponsePipeWriter` ve `Http1OutputProducer` nesneleri eşleşmelidir.
Render öncesinde ve actual write öncesinde `_responseBytesWritten=0` ve
`UnflushedBytes=0`; write sonrası ve her Read'de written counter source byte
length'e eşit ve pending counter0 olmalıdır. Beklenmeyen prefix/suffix/queued
write yalnız ilgili response'u `G8_HTTP1_RESPONSE_WINDOW_CHANGED` ile durdurur.
Render/write başlangıcında HasStarted=false ayrıca gerekir; started→empty flush
sonrası written/pending0 olması response'u yeniden geçerli yapmaz. Post-write
Read'de HasStarted doğal olarak true olabilir; byte sayaçları tekrar doğrulanır.

HEAD/body'siz status, Content-Encoding veya varsa farklı Content-Length
`G8_HTTP1_RESPONSE_SEMANTICS_UNSUPPORTED`; custom/değişmiş body, protocol feature,
writer/output profile `G8_HTTP1_RESPONSE_PROFILE_UNSUPPORTED` verir. Feature veya
header geri alınsa da görülen ret canlanmaz. Exact Content-Length, boş flush,
fresh-clean ve bağımsız held sibling OBSERVED pozitifleri korunur.

Bu sayaçlar actual managed HTTP1 response window'u daraltır. Byte içeriğini,
edinilmiş mutable memory alias'larını, socket delivery/framing, client decoder,
tokenizer/raw-node veya tamamlanmış request için host ledger seal'i kanıtlamaz.
Window tek başına authority değildir; aynı native receiver lifetime'ı zorunludur.
Snapshot alanları değişmez; capability DISABLED/parser UNVERIFIED korunur.
Host-only compiler/build/helper/parser certificate ve admission'ı lider
birleştirecek; bu sınıf bankada CONFIRMED açmak için kullanılamaz.

## Native tamamlanma / tarihsel managed gözlem

`G8ResponseSpike.CompletedResponseLedger` yalnız canlı `ReceivingMvcResponse`
üreticisinden bir kez kayıt alır; actual `HttpResponse.OnCompleted` callback'inde
source/body/HTTP1 window yeniden okunur. Aynı receiver'ın `ReceiveRecord`
request/connection/ordinal kimliği ve native `Completed`/başarılı outcome'ı
ayrıca gerekir. Context emekli olduktan sonra kayıt pooled context'i okumaz;
native retained record/epoch her okumada tekrar doğrulanır. Bounded kayıtlar ve
retler epoch boyunca tahliye edilmez; kapasite yalnız yeni kayıtları reddeder.
Yabancı receiver önceki gözlemi iptal edemez. Aynı üreticinin tekrar kaydı önceki
ticket'i monotonik geri çeker; native epoch veya ledger kapanışı eski kaydı açmaz.

Bu sınıf host certificate/seal değildir. OnCompleted uygulama callback'idir;
başka callback'ler, pending mutable memory alias veya native socket write/read
sınırlarının tamlığını kanıtlamaz. `OBSERVED/G8_COMPLETION_MANAGED_HISTORY_ONLY`
yalnız o callback anındaki managed geçmiş + native request tamamlanma bağıdır.
Source lease'in ileride geçerli olduğu iddia edilmez: SourceClosure UNVERIFIED,
ParserLineage UNVERIFIED/ProductCapability DISABLED kalır. A3 tüketicisi bu
alanları certificate ingress olarak kabul etmez. OPEN-G8-02 socket/host seal,
OPEN-G8-03 browser decoder/tokenizer/raw-node ve bank build/helper hâlâ açıktır.
