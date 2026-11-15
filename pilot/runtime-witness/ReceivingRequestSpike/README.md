# Accepted transport → parser → request araştırma dilimi

Bu üretici yalnız TRACE fixture'ında Windows x64 / CLR9, yerel düz HTTP/1.1 ve
pinli Kestrel framework profilinde çalışır. Ürün startup/receiver/S1/root/card
yoluna bağlanmaz. `CONFIRMED` claim üretmez; müşteri source/build/attach yapılmaz.

`ReceivingRequestRuntime` kendi framework `SocketTransportFactory` nesnesini
kurar. Gerçek `AcceptAsync` sonucu `SocketConnection._socket`, taşıma pipe'ı ve
connection feature collection kimliklerini yalnız bellekte tutar. OS socket
loopback/TCP/handle kontrolü adresleri kaydetmez. Uygulamanın seçtiği factory,
socket-feature beyanı veya `ConnectionId` string'i otorite değildir.

`IHttpApplication<T>` adaptöründeki Create/Process/Dispose çağrılarında native
CLR stack'in ilk üç managed frame'i eksiksiz okunur. Immediate caller pinli
`HttpProtocol.ProcessRequests<T>.MoveNext` olmalı. Return IL konumu ilgili
`IHttpApplication<T>` çağrısının tam ardılıysa kabul edilir. CLR birkaç IL
talimatını birleştirdiyse actual live native IP'nin tekil, sonlu IL aralığının
**bütün çağrıları** decoded loaded IL'den sayılır: aralıkta yalnız bir çağrı ve
o çağrı beklenen interface işlemi olmalıdır. Birden çok/başka/eksik çağrı veya
belirsiz aralık kabul edilmez. Ancestor araması ve nearest-offset yoktur. Request feature gerçek
HTTP1 parser nesnesi olmalı; onun private connection context'indeki pipe ve
features, host'un gerçek accepted connection kaydıyla aynı nesneler olmalıdır.

Her Create yeni opaque request occurrence ve connection-local ordinal üretir.
Process başlamadan owning context verilmez. Task ömrü boyunca request active'dir;
async method/box kökeni gerektiği varsayılmaz. Native parser Dispose occurrence'ı
request'i kapatır. HTTP1 keepalive'da pooled framework context yeniden kullanılsa
da request kimliği/ordinal yeniden kullanılmaz. Native eksik/bozuk/kapalı, destek
dışı server/protocol, feature/pipe çelişkisi, capacity ve teardown fail-closed'dur.

`TRACE_RW_SPIKE_CALLSITE_ONLY=1` ayrı opt-in native profilidir. Launch'taki exact
MVID/token'lar için JIT IL haritası tutar, ELT/owner event üretmez. Böylece bütün
Kestrel modülünü 512-entry cache'e doldurmaz. Request-owner veya async profil ile
karıştırılmaz. `TRACE_RW_SPIKE_CALLSITE_EXACT=1` exact cache'i mevcut ELT/owner ile
birlikte kullanır. Eski Event40/Owner56/Callsite32 ABI ve varsayılan politika aynı
kalır; IL aralığı ayrı identity-only Range40 export'undadır.

Senkron method diliminde Create ve Process aynı actual parser native root
occurrence'ında olmalıdır. `SpikeCurrentRequestOwner` TLS'deki actual native root
index'ini opaque invocation'a çevirir; caller-supplied owner yoktur. Kapanmış,
tekil, nested-ambiguity taşımayan root ve aynı root'un actual method START/STOP
çifti receiving request occurrence'ına bağlanır. Mutable ControllerContext bu
native bağı seçmez. Known method exception STOP yürütmeyi gösterir; başarı iddiası
vermez. Async middleware sonrası native parent yoksa method bağı verilmez.

`MethodOccurrences` yalnız pinli native target slot'larının physical invocation
kimliklerini verir. MVC dispatch/ActionDescriptor, async logical body, source
span veya CONTROLLER rol sertifikası değildir; consumer bunları ayrıca doğrular.

Bu dilim browser ticket/S1 OS process epoch, artifact/source closure, actual
controller method/source role ve claim composition sertifikası değildir. `Owning`
yalnız bu trusted adaptörün aktif framework HttpContext'i için yerel host handle
verir; DiagnosticListener veya caller-created receipt owner yaratamaz. Aktif
context referansı tek başına method invocation sertifikası değildir.

A3 tüketici sözleşmesi: bu request occurrence v0 host-certified subtree fact
değildir; sourceClosure/callsiteAuthority/outputLineage/parserLineage ve exact
render/document/node/helper kapsamının CONFIRMED önkoşulları korunur. G8/A3 guard
ve UI_SOURCE kartlarını açmak için kullanılamaz.
