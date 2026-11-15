# Native request çağrı penceresi — S2 araştırma sınırı

`TRACE_RW_SPIKE_REQUEST_TARGET` sadece ayrı fixture sürecinde, launch'ta pinlenen
`TRACE_RW_SPIKE_TARGETS` listesindeki 1-based target'ı seçer. Gerçek CLR Mapper
MVID/token eşlemesi gerekir. Standart profil seçeneği kapalıdır. Ürün startup,
S1 receiver/wire, G8, A3 ve claim yolları bunu tüketmez.

`SpikeOwnerRead` native Event40 sırasıyla birebir aynı sequence/invocation'ı taşıyan
56-byte identity-only kayıt verir: Event40 + ownerInvocation uint64 + relation
uint32 + lifetime uint32. URL, header, payload, object/native address yoktur.
ownerInvocation gerçek native START'tan doğar; page/application ID kabul edilmez.

- relation1 ROOT: seçilmiş request METHOD invocation occurrence'ı.
- relation2 DESCENDANT: aynı actual CLR TLS stack'inde bu root'un altındaki method.
- relation3 ABSENT: actual selected invocation var, root ancestor yok; owner0.
- relation4 AMBIGUOUS: nested request invocation ilgili eski/yeni root'ları iptal etti.
- lifetime1 OPEN /2 CLOSED /3 INVALID: yalnız native method penceresinin durumu.

STOP, exception unwindLeave dahil, CLR method gövdesinin kapanışıdır.
`CLOSED` HTTP request completion veya async logical ownership değildir. Async
kickoff'tan sonra root'un ID'si thread/method/Activity/HttpContext benzerliğiyle
continuation'a aktarılmaz. Body içindeki OPEN snapshot sonradan nested invocation
ile INVALID olabilir; snapshot ve JSON receipt ürün kanıt otoritesi değildir.

Nested ambiguity yalnız ilgili native root occurrence'larını iptal eder; sonradan
fresh sibling hâlâ relation2 verebilir. Owner256/ring8192 bounded'dır; owner capacity
fault snapshot'ı kapatır, mevcut Event40 invocation kanalı korunur. Eski native
stack/unload/channel fault'unda ownerRead de0 olur. Eski kayıtlar tüketilip dirilmez.

Gerçek local Kestrel/Hosting/MVC deneyleri lexical sınırı kanıtlar. Ayrı delivery
oracle, HostingApplication'ın AYNI gerçek nesnesine doğrudan çağrının transport
olmaksızın gerçek framework root + controller + eşit HttpContext üretebildiğini
kanıtlar. Bu nedenle framework invocation + nesne eşitliği actual receiving request
sertifikası değildir. ControllerContext değişimi de native parent'ı değiştirmez;
mutable context, owner authority olarak kullanılamaz.

Request ownership sertifikası hâlâ NOT_PROVEN: OS-pinli server transport/parser
instance→framework context/request lifetime ve async continuation occurrence'ın
aynı request'e actual CLR object/flow lineage bağı gerekir. Allocation/Task/getter
ve propagation metadata'sı tek başına bu eksikleri kapatamaz. Bu belge yeni
CONFIRMED kriteri getirmez; S2_GC/GL/GP/GR sözleşmesi ve A3 v0 wire değişmez.

A3 tüketici sözleşmesi: bu native çağrı penceresi G8 veya host-certified subtree
fact değildir; tüketici mevcut sourceClosure/callsiteAuthority/outputLineage/
parserLineage CONFIRMED ve exact render/request/document/node/helper kapsamı
önkoşullarını korur. `OBSERVED` subtree ile ROOT/DESCENDANT join'i guard kaldırmaz.
