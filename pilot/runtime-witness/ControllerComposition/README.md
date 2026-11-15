# K1 receiving → controller → kaynak kompozisyonu

`ITrustedBrowserRequest` host arayüzü, root/arm/raw-target/document/request/attempt
kimliği ve tekrar okunabilen collector yaşamını taşır. Direct-fetch ve ilerideki
NAV üreticileri aynı arayüze bağlanabilir. JSON/receipt/deserialized input adaptörü
yoktur. `Read()` implementasyonu gerçek G1/G2/G6/GR/GP/GL otoritelerini kendi native
collector'larından tekrar okumalı; cache/service-worker/redirect/yeniden gönderim
kanıtı olmayan giriş `Complete` olamaz. Root kimlikleri ve trace/parent bellekte
kalır; `ToString`/log/wire olarak kullanılmaz.

Bu dilimin root üreticisi **sentetik trusted document-root fixture seam**'idir.
Gerçek browser input/paused transport/S1 process sertifikası sağlamaz. Bu nedenle
çıktı tipi `OwnedFixtureControllerProof`, zorunlu scope'u
`OWNED_FIXTURE_K1_COMPOSITION`, kararı `RW_S2_CONTROLLER_WEB_OWNED_FIXTURE` olur.
Ürün capability'si **DISABLED** kalır; `CertifiedProduct` root verilmesi native
spike'ı sertifikalandırmaz: `UNVERIFIED_RW_S2_INVOCATION_CAPABILITY` döner. Fixture
CONFIRMED okumaları 40-vaka ikiz sayacı veya ürün CONTROLLER kartı değildir.

Kompozisyonun gerçek sunucu/kaynak bölümü Windows x64/CLR9, loopback düz HTTP1,
senkron MVC method profiliyle sınırlıdır:

- Receiving kimliği, kendi accepted socket/native parser CreateContext girişinde,
  uygulamadan önce okunur. Tamamlanmış occurrence/connection/ordinal gerekir;
  Activity, URL, zaman veya diagnostic payload seçime katılmaz. Incoming identity
  birden fazla occurrence'a aitse eski proof dahil ilgili root iptal edilir.
- Actual native METHOD START/STOP aynı exact receiving root'un çocuğu olmalıdır.
  Native launch target MVID/token, `SpikeTargetSubject` tarafından tekil **loaded**
  module ile döndürülür; caller method map veya aynı MVID'li ikinci PE otorite olmaz.
  MVC descriptor yalnız bağımsız native method ile birebir uyuşursa kullanılabilir.
  Filter short-circuit/async action/async middleware physical parent eksikliği
  `UNVERIFIED`'dır. Exception STOP yalnız yürütmeyi kanıtlar.
- Trusted compiler yalnız TRACE'e ait fixture source'u ve pinli yerel reference /
  Roslyn image'larını kullanır; PE ve portable PDB iki emit'te byte-exact eşleşir.
  Loaded PE/PDB aynı private binding operasyonunda pinlenir; source SHA256 ve
  semantic method spanı, PE↔PDB ID ve PDB document checksum ile bağlanır. Source
  alias, değiştirilmiş PE/PDB, kapanmış build/lease veya farklı module ret verir.
  Banka/operator compiler closure receipt admission'ı bu fixture profili değildir.
- Proof her okumada root, receiving/native/source yaşamını tekrar doğrular;
  kopya root, geç revoke, farklı process/session ve değişen identity kapatır.
  Kapasite eski başarılı entry'yi tahliye etmez. Bağımsız request/root korunur.

`ControllerComposer` UI_SOURCE/G3/G8 üzerinden edge kurmaz; API/Refit veya TABLE
iddiası üretmez. Ürün startup/kart/resolver yoluna henüz bağlanmaz. S1/A3/G8 wire,
karar ve 79+24+8 sözleşmesi değişmez.

Odak: `tests/runtime-witness/s2-controller-composition/test.ps1`.
Client document-root seam → gerçek HTTP1 parser → gerçek MVC gövdesi → actual
native pair → derlenmiş source spanı test edilir. Bağımsız body/token/source oracle
WRONG sayar; fixture source/assembly dışında kaynak veya veri kullanılmaz.

Sonraki ürün entegrasyonu: audited actual browser root adaptörü + S1 OS/paket/process
epoch + independently certified native capability + operator build/source closure
admission → ürün CONTROLLER[WEB] kanıt/kartı → gerçek 24 backend vaka ölçümü.
Ardından G8 buffer/parser ve F01/API/111 runtime kontrolleri. Native GC/box bu
senkron profil için gerekmez; desteklenen gerçek hedef gerekmedikçe ertelenir.
