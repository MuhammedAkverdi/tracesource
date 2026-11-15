# Gerçek S2 receiving startup — ürün admission henüz kapalı

## Dilim30 — kaynak tarifinden sahipli application entry kurulumu
`ControllerApplicationRecipe`, source/reference/runtime listelerini ve compiler
defines dizisini constructor'da kopyalar. Tarif bir kanıt veya capability bayrağı
değildir. `ControllerApplicationAdmission.Open` kaynakları gerçek diskten yeniden
derler, pinli PE/PDB ile byte eşitliğini kurar, runtime AssemblyRef grafiğini yükler
ve entry'yi zorunlu actual Receiver parent/S1 yaşamına bağlar. Eksik/kapanmış parent
yüklemeden önce reddedilir; standalone overload'a fallback yoktur. Başarısız kurulum
yalnız kendi pinlerini kapatır; Default-context'e yüklenen görüntüler unload edilemez.

`RunAsync` Main'i bir kez çalıştırır. Tekrar retained source okumalarını geri çeker;
Main tamamlanınca başarı dahil bu executable kaynak ömrü kapanır. Receiver EOF veya
parent kapanışı, Main beklerken de `Subject` okumalarını monotonik geri çeker.
Borrowed parent kapanmaz, bağımsız wrapper'lar korunur. Dispose uygulama Task'ını
iptal etmez veya süreç öldürmez; actual child process sahipliği Receiver'dadır.
`ApplicationName` loaded entry'nin exact assembly ismidir; normal ASP.NET identity
kurulumunu veya framework/runtime/compiler sertifikasını tek başına kanıtlamaz.

S2 hook aynı üretim sınıflarını içerir; `ReceivingHost.OpenApplication` yalnız pinli,
başlatılmış ve kapanmamış startup epoch'unda typed host-local tarif kabul eder.
Env/JSON enable veya caller-created source lease kabul yolu eklenmedi. Mevcut Receiver
normal `dotnet app.dll` launch'ı bu giriş noktasını henüz çağırmaz: gerçek bootstrap
consumer + application config/deps/default resolver/ApplicationName kurulumu açık.
Yeni Roslyn assembly referansları için offline bootstrap/compiler dependency paket
kapanışı ve pin kabulü ayrıca gerekir; fixture'nin mevcut Roslyn deps grafiği bankanın
ürün paketi değildir. Bu giriş noktası capability/kart yetkisi açmaz.

Odak: gerçek Receiver child'ında tarif girdilerinin sonradan değiştirilmesi,
source checksum retleri, missing parent/wrong Receiver pin, replay, Main completion,
foreign module ve actual EOF/parent-close/fresh-independent kontrolleri. S2 kaynak
kurulum kodu test host'unda link edilerek çalıştırılır; hook'un `OpenApplication`
girişini tüketen gerçek bootstrap E2E henüz yoktur. NAV kökü sözleşmesi değişmez:
immutable identity + native sealed/ACK + bağımsız oracle + revocable Read; URL/Activity
veya navigasyon gerçekleşmiş olması CertifiedProduct yetkisi vermez.

## Dilim26 — actual Receiver host/S1/application yaşam bağı
`ControllerApplicationLease`, child'ın gerçekten seçtiği bootstrap PE/runtimeconfig/deps
lease'ini pinli S1 hook, actual OS parent/pipe server Receiver PID/start/mapped PE ve
authenticated session/processInstance ile aynı kontrollü application entry/dependency/source
lease'ine bağlar. Literal `dotnet --roll-forward LatestPatch` Receiver profili native
command line ve actual `Environment.ProcessPath` ile doğrulanır; LatestMajor, yinelenen
switch ve roll-forward resolver override reddedilir. Argv[0] path otoritesi değildir.
Her source okumasında bütün yaşamlar tekrar okunur; host/config/deps, S1 EOF,
source/build/entry/dependency veya wrapper kapanışı monotonik geri çeker. Wrapper
yalnız kendi host/bridge'ini kapatır; borrowed application entry ve bağımsız wrapper korunur.
Runtime dependency grafiği olmayan iki-argümanlı fixture loader bu bağı alamaz.

Bu sınıf OBSERVED/IControllerSourceLease önkoşuludur; ürün startup/broker henüz kurmaz.
Mevcut Receiver process creation öncesi bootstrap DLL'lerini pinler; host/config/deps
quartet snapshot'ını child'a bağlayan S2 transcript üretmez. ControllerParentLaunchLease
actual Receiver tarafından tüketilen bir producer haline gelmedi. Child tarafında geç
alınan config/deps pinleri bunun yerine geçmez. Compiler/framework/runtime/native
sertifikası, application deps/default resolver ve normal ASP.NET ApplicationName/assembly
identity, async request ownership, trusted browser/NAV/OS ve broker/card admission açık.
S1 hello.entryMvid bootstrap olarak kalır. Kaynakları aynı kalan fixture S1/Receiver
binaries'i Git InformationalVersion yüzünden yeniden hashlenebilir; ürün kabulü değildir.

Sonraki en dar üretici işi Receiver'ın opt-in actual own-child pre-creation quartet
pin snapshot/lifetime'ını mevcut parent protokolüne vermesidir; bağımsız standalone
lease veya caller JSON ile origin atlanmaz. Receiver kaynak değişirse offline
package→CLR5–9 matrix→pin zinciri yeniden gerekir. Bu tamamlanmadan capability açılmaz.
G8/NAV dalları bu değişikliğe dahil değildir; F01 ve111/40 gerçek ölçüm sonra.


Dilim21/22 managed dependency bağı: üç argümanlı
`ControllerSourceClosure.LoadEntryPinned(image,pdb,runtime)` gerçek PE AssemblyRef
grafiğini exact runtime dosya/hash/identity pinleriyle kapatır; compile reference
listesi bu grafiğin yerine geçmez. Private Default-context modülleri önceden
yüklenmişse ret edilir; shared runtime ailesindeki framework modülleri exact
location/MVID/identity ile bağlanır. Kopyalanmış framework dosyası bu rolü almaz.
Private mixed-mode/PInvoke/multimodule profilleri kapalıdır; framework native
implementation ve compiler/runtime sertifikası ayrıca gereklidir. Source PE/PDB
uyuşmazlığı private dependency yüklerinden önce reddedilir. Yükleme başladıktan
sonra bir hata olursa Default context unload edilemez; yeni süreç gerekir.

Entry, retained source, K1 composer ve authenticated S1 bridge aynı dependency
lease'inin yaşamını okur. Lease kapanışı loaded source/build canlıyken de ilgili
controller/bridge kanıtını geri çeker; aynı Receiver epoch'undaki bağımsız entry
korunur. Gerçek K1 executable fixture'ı test host'una AssemblyRef taşımaz; oracles
framework delegate callback'leriyle bağlanır. Bu callback'ler fixture içindir ve
ürün source/runtime otoritesi değildir. İki argümanlı eski loader yalnız fixture
uyumluluğu içindir. Üretim bootstrap executable/runtimeconfig/deps kurulumu,
async action sahipliği ve browser/OS/broker/card admission hâlâ açıktır.

Dilim20 bootstrap/source bağı: `ControllerBootstrapLease` mevcut pinli S1 hook'un
authenticated ACK/session/processInstance durumunu gerçek pipe server PID/start,
child parent/PID/start, Receiver PE rolü/mapped-image pini ve gerçek
`Assembly.GetEntryAssembly().ManifestModule` bootstrap referansıyla tekrar okur.
Trusted host, launch paketinden S1 hook, bootstrap ve Receiver dosya/hash çiftlerini
ve kontrollü `ControllerEntryLease` nesnesini verir; ortam değişkeni, JSON veya pin
tek başına capability değildir. S1 `hello.entryMvid` sözleşmesi aynen korunur;
uygulama modülü bootstrap'ın yerine geçirilmez. Köprü `Session` ve
`ProcessInstance` kimliklerini exact epoch eşleştirmesi için, `IControllerSourceLease`
arayüzünü aynı application Module kaynak okuması için sunar. Her okumada kanal OS
handle'ı veri tüketmeyen `PeekNamedPipe` ile kontrol edilir. Kaynak/build/entry,
wrapper, kanal veya süreç kapanışı retained okumaları kalıcı geri çeker; wrapper
kapanışı bağımsız application lease'ini kapatmaz. Bu bağ `OBSERVED` düzeyindedir.
Üretim HostingStartup/pilot henüz bunu kurmaz: gerçek pinli bootstrap executable
launch'ı, application entry/source lifetime, deps/runtimeconfig/default-context
dependency closure, genuine async request ownership ve runtime sertifikaları
tamamlanmadan ürün `METHOD_INVOCATION`/CONTROLLER admission açılmaz. S1/Receiver
kaynakları değişmedi; fixture build'lerinde SDK Git informational version nedeniyle
bit hashleri değişir ve fixture paketi fresh hash ile pinlenir. Ürün bitleri değişirse
ayrı package→runtime matrix→pin zinciri gerekir.

Bu ayrı `net9.0` CLR startup hook, normal ASP.NET Core uygulamasına kaynak/build
değişikliği yapmadan gerçek receiving/native üreticisini kurar. Odak kapsamı
Windows x64, CLR9, pinli framework Kestrel/HTTP1, loopback TCP ve senkron action'dır.
`HostBuilding` yalnız kurulumu tetikler; DiagnosticListener payload'ı request,
controller invocation veya CONFIRMED kanıtı olmaz.

Başlatma koşulları: aynı yeni uygulama alt sürecinde `DOTNET_STARTUP_HOOKS` gerçek
`TraceRuntimeWitnessS2Hook.dll` yolunu içermeli; `TRACE_RW_S2_ENABLE=1`,
`TRACE_RW_S2_HOOK_SHA256`, `TRACE_RW_S2_NATIVE_PATH`, `TRACE_RW_S2_NATIVE_SHA256`
pinli yerel dosyalarla eşleşmeli. `CORECLR_ENABLE_PROFILING=1`,
`CORECLR_PROFILER={27DC5775-369D-4AAF-9A82-3FC3D75D8832}` ve
`CORECLR_PROFILER_PATH_64` aynı native dosyayı göstermeli.
`TRACE_RW_SPIKE_CALLSITE=1`, `TRACE_RW_SPIKE_CALLSITE_EXACT=1`,
`TRACE_RW_SPIKE_REQUEST_TARGET=1`, `COMPlus_ReadyToRun=0`,
`COMPlus_TieredCompilation=0` gerekir; `DOTNET_MODIFIABLE_ASSEMBLIES` kapalıdır.
`TRACE_RW_SPIKE_TARGETS` ilk sırada çalışan pinli framework parser `MoveNext`
MVID/token'ını, sonra gerçek action MVID/token'larını taşır (2–64 tekil hedef).
Bu launch seçimi kaynak/build sertifikası değildir. Env kalıcı değiştirilmez;
geçerli pinler veya bu değişkenlerin varlığı ürün capability'sini açmaz.

Kestrel socket seçenekleri korunur. Wildcard/Unix/named-pipe dinleyiciler ve özel
`CreateBoundListenSocket` callback'i normal uygulama davranışını sürdürür; bu
dinleyicilere receiving otoritesi verilmez. Desteklenen loopback kardeş isteklerin
kanıtı korunur. Foreign server/transport kaydı aynı şekilde admission alamaz.
`Task`, `ValueTask` ve awaiter döndüren action'lar senkron profilden reddedilir.

`ReceivingHost.Read()` yalnız aynı süreçte canlı `OBSERVED` request/method
subject'ları verir; serialized receipt/boolean/fixture scope ürün otoritesi değildir.
Host durması bütün okumaları kapatır. Ham URL/header/body/exception metni çıkmaz.

Ürün yolu için hâlâ gerçek browser root/raw-target ve S1 authenticated process/package
epoch, independently certified invocation profili, operator source/build closure,
trusted broker taşıması ve controller kart kompozisyonu gerekir. S1 manifest/handshake
protokolü korunur. Pilot'ta yalnız operator `TRACE_RW_S2_LAUNCH_PROFILE` ve bağımsız
`TRACE_RW_S2_LAUNCH_PIN` çiftini verdiğinde `--serve-s2` başlar. S2 profil, hook ve
native dosyaları S1 paket kökünün içinde olmalı; reparse/escape, bozuk hash/MVID,
CLR9 dışı WEB ve uygulama metadata'sında bulunmayan hedef launch'tan önce reddedilir.
Receiver bu dosyaları `FileShare.Read` ile epoch boyunca kilitler ve WEB çocuğunda
S1 + S2 hook'larını, yukarıdaki sabit bounded native ayarlarla kurar. API S1-only
kalır. Bilinmeyen inherited startup hook/profiler kabul edilmez. Profil biçimi:
`protocol:1, runtime:9, hook:{file,sha256,mvid}, native:{file,sha256}, targets:[{mvid,token}]`;
ilk hedef gerçek framework parser, sonraki hedefler pinli action method'larıdır.
Profil/manifest pinleri yalnız deployment bütünlüğüdür; runtime capability, source/build
veya CONFIRMED sertifikası değildir. `tests/runtime-witness/s2-launch/test.ps1`
gerçek authenticated receiver→uygulama→native receiving/method ve S1 handshake'i doğrular.
K1 fixture source derleyicisi müşteri/operator build otoritesi yerine kullanılamaz.

K1 kaynak adapter'ı `ControllerComposition/ControllerSourceClosure.cs`, gerçek disk
snapshot'ını ve açık referans listesini salt okunur `FileShare.Read` ile pinler;
yerel host Roslyn'iyle C#12/13 deterministik DLL/portable PDB'yi iki kez bellekte
üretir. Her iki PE ve PDB pinli hedefle byte düzeyinde eşleşmelidir. Kaynak hash'i,
relative document adı ve method span'ı gerçek syntax/semantic model ve PDB'den
gelir. Aynı checksum/MVID, caller manifest'i, env veya JSON eşitlik yerine geçmez.
`LoadPinned` yalnız kanıtlanan byte'ları kontrollü load context'e yükler; önceden
yüklenmiş assembly'ye yalnız MVID üzerinden kaynak otoritesi atanmaz. Kaynak,
referans, compiler, PE/PDB pinleri build ömrü boyunca korunur; source/build kapanışı
canlı okumaları geri çeker. Gerçek receiving/native K1 fixture'ı bu lease'i tüketir.

Bu dar adapter MSBuild/restore/analyzer/generator çalıştırmaz ve müşteri reposuna
yazmaz. UTF8 BOM, source remap, generic/nested/overloaded method, UNC/device/ADS,
reparse ve byte eşitliği kurulamayan build profilleri reddedilir; hata çıktısına
kaynak veya compiler diagnostic metni girmez. Compiler reference display path ve
PDB adı gerçek deterministik girdilerdir; bunları değiştirmek byte karşılaştırmasını
atlamaz. Operator'ın mevcut entry assembly'sinin gerçek yüklenmesini aynı source
lease'e bağlayan host loader/receiver taşıması ve compiler/framework capability
sertifikası hâlâ gereklidir. Bu adapter `BUILD_CLOSURE` ürün capability'sini açmaz;
async/NAV/root/OS/broker admission ayrıca kapanmalıdır. Fixture'nin `OwnedFixture`
root'u ürün root otoritesine yükselmez. Odak:
`tests/runtime-witness/s2-source-closure/test.ps1`.

NAV tüketici sözleşmesi: lider NAV dallarını birleştirdiğinde aynı host-only
`ITrustedBrowserRequest` arayüzünü üretir. Immutable `BrowserRequestIdentity`
alanları `Session, Interaction, Arm, BrowserTarget, Frame, Document, Generation,
RequestInstance, Attempt, Hop, ProcessInstance, Trace, Parent` aynı gerçek paused
document request'e aittir; GUID alanları host ledger kimliğidir, URL veya object hash
değildir. `Trace/Parent` aynı isteğe host tarafından enjekte edilen transport kimliğidir.
`Read()` native ACK/root/seal/generation/send/response/completion/replay durumunu
yeniden okumalı; retained proof kapanıştan sonra Complete kalamaz. `Authority`
ancak G1/G2/G6/GR/GP/GL bağımsız kapanınca `CertifiedProduct` olabilir; mevcut
direct-fetch adaptörü `Unavailable`, fixture `OwnedFixture` kalır. NAV için form,
anchor/Enter veya JS initiation olayı yeni document request'e deterministik bağlanır;
yalnız navigasyon URL'si, document yüklenmesi veya aynı trace yeterli değildir.
Bu dal NAV implementasyonu/merge veya G8 dosyası içermez.

Odak: `tests/runtime-witness/s2-hosting-startup/test.ps1` (gerçek generic/minimal host,
native method/body oracle, filter/async/ValueTask, pin/startup retleri, gerçek
wildcard/named-pipe ve desteklenen sibling korunumu).
`.trace/rw-s2-impl/s2-nav-twin.ps1` S2 + NAV v3 hazırlığıdır; eksik root/transport/
invocation/build admission veya NAV entegrasyonunda `NOT_RUN/exit3`, sayılar `null`.
Hazır aday ölçümü liderin detached measurement worktree'sinde, gate-run ile yapılır.

Dilim19 kontrollü entry-loader: ControllerCompilerProfile.Output=ConsoleApplication
profili exact deterministic PE/PDB yeniden üretimi ister. LoadEntryPinned, önce
pinli byte eşitliğini kontrol eder, Default AssemblyLoadContext içinde aynı basit
isimli önceden yüklenmiş assembly varsa ENTRY_PRELOADED ile reddeder, ardından
kanıtlanan byte'ları kendisi yükler. ControllerEntryLease.RunAsync gerçek PE entry
point'ini bir kez çağırır; source lease yalnız bu çağrı başladıktan sonra aynı
Module nesnesindeki controller'ı okuyabilir. Replay hem önceki source okumalarını
hem pending entry sonucunu iptal eder; build/lease kapanışı ve uygulama exception'ı
fail-closed olur. Hata çıktısı exception mesajı/stack/argument taşımaz. Async Main
beklemesi async controller/request ownership sertifikası değildir.

Bu loader mevcut normal `dotnet app.dll` yüklemesinin attestation'ı değildir:
Assembly.GetEntryAssembly bootstrap modülü olarak kalır. Receiver'ın authenticated
S1 entryMvid/hello kontrolünü gevşetmeden bootstrap→gerçek uygulama modülü→source
lease bağı ve runtimeconfig/deps/default dependency çözümü ayrıca uygulanmalıdır.
Mevcut ürün başlatma şartı değişmedi: S1/S2 pinli hook/native launch + receiving
HTTP1/CLR9/senkron profil; env/JSON loader seçimi ürün capability açmaz. Ürün
ROOT/async/NAV/browser/OS/broker/card admission hâlâ kapalıdır. Kontrollü loader
fixture'ında gerçek Kestrel/native receiving controller ve exact entry source
birleşir; AuthorityScope=OWNED_FIXTURE_K1_COMPOSITION kalır, productClaims=0.

Dilim23 host seçimi prerequisite: `ControllerHostLaunchLease`, Windows native
komut satırındaki absolute `dotnet app.dll` veya `dotnet exec --runtimeconfig
<absolute> --depsfile <absolute> <absolute-bootstrap.dll>` dosya seçimini mevcut
bootstrap/`APP_CONTEXT_DEPS_FILES` bağlamıyla karşılaştırır. Regular yerel PE,
runtimeconfig ve deps dosyaları exact SHA256 ile canlı Read pinleri taşır; ek
resolver seçenekleri/env, runtimeconfig.dev, duplicate JSON ve desteklenmeyen
framework/TFM/config property profili fail-closed'dur. Uygulama argümanları,
komut satırı, env ve JSON içerikleri export edilmez. Retler yalnız sabit
`UNVERIFIED_RW_S2_HOST_LAUNCH_*` kodlarıdır; bu sınıf ürün admission açmaz.

Bu `OBSERVED` bağ host'un başlatılırken tükettiği byte'ları veya loaded PE'nin
exact byte kimliğini sertifikalandırmaz. Gerçek trusted parent PE/config/deps
pinlerini process creation öncesinde tutmalı; bootstrap application entry'nin
selected deps/root identity ve private/lazy/native/resource çözümünü kapatmalı.
Normal ASP.NET application name/entry identity ayrıca korunmalıdır. Geç pinleme,
MVID veya config JSON bunu kanıtlayamaz. `Live` yalnız bu seçim lease'inin yaşamıdır;
G1/G6/GC/G8 veya `CertifiedProduct` otoritesine yükseltilemez. Sonraki ürün işi
bu parent→bootstrap→application bağlantısıdır; async/NAV/browser/OS/broker/card
admission da açık kalır. Gerçek15 dotnet child profili kaynak odağına dahildir.

Dilim24 parent pin prerequisite: `ControllerPinnedLaunchLease` trusted parent'ta
pinli dotnet host + bootstrap PE + runtimeconfig + deps dosyalarını process creation
ÖNCESİ regular yerel path, exact SHA256 ve FileShare.Read ile tutar. Sabit `dotnet
exec --runtimeconfig ... --depsfile ... bootstrap.dll` seçimi kendi snapshot'ından
kurulur; caller ProcessStartInfo/callback kabul edilmez. Child PID/start/OS parent
bağı tekrar okunur. Dispose önce yalnız own child tree'yi durdurup bekler, sonra
pinleri bırakır; stop başarısızsa pinleri tutar. Child exit/Dispose Live'i kalıcı
geri çeker. Output/diagnostics drain edilip atılır; args/env/exception export edilmez.
Retler yalnız `UNVERIFIED_RW_S2_PINNED_LAUNCH_*` sabit kodlarıdır.

Bu standalone yardımcı hâlâ OBSERVED prerequisite'dir: Receiver launch'ına veya
ürün capability/kart yoluna entegre edilmedi. Unpinned startup hook/profiler/runtime
env ve var olan runtimeconfig.dev bu bounded profil dışında kalır. Parent pin
yaşamını authenticated bootstrap/application/S1 source lease'ine taşıyan bağ,
hostfxr/CLR/framework/loaded byte/compiler sertifikası, application deps/default
resolver ve normal ASP.NET application identity ayrıca gerekir. Sonradan yaratılıp
silinen dev config veya lazy/native/resource resolver tarihsel tüketimi bu sınıftan
kanıtlanmaz. İki bağımsız parent/child lease'i consumed-byte/Product otoritesine
yükseltme. S1 entegrasyonu Receiver kaynak değişikliği gerektirirse package→matrix→pin
zorunludur. Async/NAV/browser/OS/broker-card açık kalır. Kaynak odağı child'ın ilk
write/rename retlerini (geç child pininden önce), aynı MVID ile PE byte drift'ini,
independent launch korunumu, doğal/harici exit, Dispose ve fresh-clean'i kapsar.
Dilim25 parent/bootstrap lifetime: parent `ControllerPinnedLaunchLease.BindAsync`
pre-creation pin snapshot'ından first-instance yerel OS pipe üretir ve yalnız kendi
actual child PID/start peer'ına 273-byte version/process-start/path-digest/file-digest
transcript'i yollar. Child `ControllerParentLaunchLease`, actual OS parent/server
PID/start ve `ControllerHostLaunchLease` seçimiyle bunu eşleştirir. Pipe adı tek
kullanımlıdır; parent disconnect/child Dispose/selected-host Dispose Live'i kalıcı
geri çeker. Disconnect parent pinlerini veya child sürecini silmez. Caller
cancellation wait/write'a taşınır; child connect/read ayrı 10000ms sınırındadır.
Wire path/args/env/body/secret içermez. Retler sabit
`UNVERIFIED_RW_S2_PARENT_LAUNCH_BINDING` / `UNVERIFIED_RW_S2_PINNED_LAUNCH_BINDING`.

Bu join hâlâ OBSERVED host-local prerequisite'dir. Actual parent'ın geçerli biçimli
kendi transcript'ini yazabilmesi kalıcı karşı-örnektir: OS peer identity trusted
producer/code origin admission değildir ve productClaims0 kalır. Receiver/S1'in
pinli üretici otoritesi, gerçek application source/build/entry/dependency kurulumu,
application deps/default resolver ve normal ASP.NET identity ile tüketilmeden bu
lease capability veya CONFIRMED girişi olamaz. Receiver/S1 kaynakları/paket pinleri
bu dilimde değişmedi; entegrasyon kaynak değiştirirse package→matrix→pin gerekir.
G8/NAV/async/browser/OS/broker/card ve111/40 actual gate'ler ayrıca açık kalır.

Dilim31 actual bootstrap consumer: Bootstrap/Bootstrap.csproj normal CLR9 executable,
actual Receiver WEB çocuğu olarak pinli S1+S2 hook'un RunApplicationAsync girişini
çağırır. CLI: recipe.json s1Sha256 bootstrapSha256 receiver.dll receiverSha256 --
applicationArguments. Recipe, sınırlı yerel build girdisidir; JSON proof/capability
olarak tüketilmez. Duplicate/unknown fields, source drift, yanlış peer pini, eksik
actual action target ve bootstrap deployment dışındaki application image reddedilir.
Recipe Read pin→actual rebuild/PE/PDB→Default loader→authenticated Receiver parent/S1
application admission→gerçek Main ömrü korunur. Application PE, bootstrap ile aynı
Receiver pre-launch module-pin dizininde olmalıdır; kaynak root'u ayrı olabilir.
ASPNETCORE_APPLICATIONNAME ve DOTNET_APPLICATIONNAME gerçek loaded app ismine Main
öncesi kurulur, ömür sonunda eski değerlere döner. Normal CreateBuilder/MVC discovery
owned fixture'da çalışır; Assembly.GetEntryAssembly hâlâ bootstrap'tır, S1 hello
gevşetilmez. Launch profile parser+bootstrap marker+actual application action MVID/token
slotlarını ayrı pinler. Marker invocation/controller kanıtı değildir.

ReadApplication yalnız host-local OBSERVED live/method/source-count okumasıdır;
JSON kart otoritesi değildir. EOF/parent/source yaşamı kaybolunca source subject'leri
kalıcı kapanır; uygulama Main'in ayrı süreç sahipliği Receiver'dadır. Native sync
method+source closure pozitifinin ürün claim sayısı0'dır. Async ownership, certified
CLR/framework/compiler/loaded byte + bootstrap/Roslyn/dependency offline package
admission, sealed bağımsız NAV/browser/OS ve broker/card kompozisyonu hâlâ açıktır.
G8/A3 pozitif tüketim ve API F01 transport ayrıca gerekir; capability registry kapalı.
## Actual application K1 typed root seam (Dilim32)
`ReceivingHost.ReadController(ITrustedBrowserRequest)` joins the real bootstrap
application's revocable authenticated S1 session/process, receiving runtime,
native launch-indexed method and source lease. The actual launch positions are
retained, including the non-controller bootstrap marker. `ReadApplication` exposes
only `boundSubjects` counts; they are observations, never product cards.
The shared reader refuses incomplete/ambiguous native calls, mismatched descriptor,
missing/revoked source and asynchronous actions. All selected invocations are
counted before source lookup. A missing-source sibling cannot establish uniqueness.
Only the bounded owned-fixture composer can produce `OWNED_FIXTURE_K1_COMPOSITION`.
`CertifiedProduct` still returns `UNVERIFIED_RW_S2_INVOCATION_CAPABILITY`; JSON,
Activity, environment flags and a proof-shaped object cannot enable it. NAV must
supply a live immutable typed identity and independently approved sealed root,
request/attempt/document/process/transport/lifetime gates. The seam is in-process;
authenticated broker/card integration and genuine async ownership remain open.
The test app's proxy root is fixture-only and is never a production browser oracle.
