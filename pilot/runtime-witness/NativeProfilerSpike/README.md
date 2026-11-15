# Actual CLR invocation üreticisi — çevrimdışı spike

Bu DLL S2_GC_CONTROLLER sertifikası veya ürün capability'si değildir. S1 Hook,
receiver, wire, index ve CONFIRMED yollarına bağlı değildir. Yalnız TRACE'in kendi
fixture sürecinde, startup'ta ayrı opt-in CoreCLR profiler olarak yüklenir.

Üretici Windows x64 CLR callback v1/v2 ve ICorProfilerInfo v1 ABI'sinin küçük bir
adapter'ını içerir. Actual FunctionID → runtime module metadata MVID/token eşlemesi
çalışır; isim/route/DiagnosticSource veya caller-supplied event method yürütmesi
olarak kullanılmaz. Metadata pinleri fixture'ın exact assembly'sinden alınır.
Bağımsız native ABI incelemesi ve offline profiler/framework/package pini henüz yoktur.

Legacy enter/leave hook assembly'si volatile integer/SSE register'ları, flag'leri,
shadow space ve stack alignment'ı korur; native callback'ler Win32 LastError'ı
saklayıp geri yükler. Runtime mapper yalnız exact MVID/token
hedeflerini seçer; diğer method'lar kayda girmez. Optimizasyon, inlining, ReadyToRun
ve tiering fixture profilinde kapalıdır. Müşteri uygulaması bu spike ile başlatılmaz.

Exception unwind'ın başlangıcı method STOP değildir: finally gövdesi kapanışa kadar
çalışabilir. STOP `ExceptionUnwindFunctionLeave`'da üretilir; catching method kendi
normal leave'ında kapanır. Recursive catch'in gerçek frame occurrence'ı v1 FunctionID
ile ayırt edilemiyorsa bütün spike kayıtları kullanıma kapanır. Async kickoff'un
normal STOP'u Task completion, continuation veya owning request kanıtı değildir.

Catcher unwind ziyaretinde CLR paired function-exit bildirimi üretmez: seçilmiş
veya seçilmemiş catcher için unwind slot'u ayrılmaz. 80 rethrow + nested
first-pass filter tekrarı exact body/event çiftlerini, sıfır pending unwind slot'unu
ve ardından yeni normal method'u doğrular. `SpikeFaultSite` yalnız yapısal hata
yeri enum'udur; `SpikePendingUnwind` yalnız atomik açık slot sayımıdır.

`async-requests` profili aynı async MVC action'a iki gerçek HTTP isteği gönderir;
ikisinin method kickoff STOP'u da HTTP tamamlanmadan gelir. İkinci istek önce
tamamlanır, ilk istek askıda kalır; continuation/completion kickoff kaydını uzatmaz.
HTTP body karşılaştırması yalnız fixture belleğindedir. Request slot/Task/HttpContext
bu native kayıtlara aktarılmaz; thread, method token veya parent invocation üzerinden
request sahibi seçmek bu deneyle kanıtlanmış değildir.

Native ring 8192 event, 256 function mapping, 32 metadata pin, 64 TLS thread, 64
invocation/unwind depth ve 16 exception depth ile bounded'dır. Kapasite/gap/lock
contention/unload/tailcall/stack ambiguity sticky fault üretir; incomplete kayıtlar
ihraç edilmez. Event'ler yalnız process belleğinde kalır; argüman, object address,
exception, header, body, URL ve payload digest'i içermez. Test raporu sayaç/enum ve
native/fixture artefakt SHA256'sıdır; bunlar source/build closure receipt'i değildir.

Tek CLR9 odak testi:

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File tests/runtime-witness/s2-clr-invocation/test.ps1
```

CLR5–9 matrisini lider `gate-run.mjs` altında `matrix.ps1` ile çalıştırır. Matris
PASS olsa da owning request, S1 process/channel pini, build→source closure ve
browser→OS receiver composition eksikleri kapanmaz. Ürün capability'si kapalıdır.
# Opt-in request çağrı penceresi (dilim 11)

`TRACE_RW_SPIKE_REQUEST_TARGET` native exact target listesinde gerçek Hosting
request method'unu seçer. `RequestOwner.h` actual CLR frame ancestor occurrence'ını
Event40 kanalını değiştirmeden ayrı identity-only wire56'da tutar. Senkron MVC,
await öncesi/sonrası, reverse completion, direct framework call, context değişimi,
nested scope ve capacity gerçek HTTP fixture'larında sınanır.
Sertifikalı request/async ownership değildir; ayrıntı [REQUEST-CALL-WINDOW.md](REQUEST-CALL-WINDOW.md).
Odak: `tests/runtime-witness/s2-request-ownership/test.ps1`, yalnız offline CLR9.

# Opt-in native çağrı noktası uygulanabilirliği (dilim 9)

`TRACE_RW_SPIKE_CALLSITE=1` yalnız kendi CLR9 fixture çocuk sürecinde ICorProfilerInfo2
stack snapshot ve JIT map profilini açar. Varsayılan invocation ABI/maske korunur.
`Callsite.h` gerçek ModuleLoadFinished MVID ve selected-module JITCompilationFinished
IP→IL cache'lerini kullanır. Export `SpikeCallsite(destination, capacity, requested,
count)` sadece istenen tam immediate managed prefix'i verir; eksik/ambiguous/unknown
prefix veya metadata profilinde çıktı yoktur. Native IP/FunctionID/module adresleri
kalıcı kayda veya managed wire'a çıkmaz; wire32 byte MVID/token/IL offset/flags'tır.
Maps512 function×256 region, module1024, prefix64 sınırları; unload eski invocation
kanalının sticky fault kuralını korur. JIT map duplicate/unsupported ise flags0 olur.

GetModuleMetaData ve GetILToNativeMapping application P/Invoke sınırında kullanılmaz:
kimlik/map producer'ları actual CLR callback'lerdir. Stack callback intentional stop
yalnız bütün requested prefix yakalandığında CORPROF_E_STACKSNAPSHOT_ABORTED
0x80131361 ile kabul edilir; başka abort/partial prefix ret. LastError korunur.

Test: `tests/runtime-witness/s2-native-callsite/test.ps1`, offline mevcut toolchain.
Gerçek Razor generated çağrı/async ve public marker retleri vardır. Bu araştırma
profilinin product capability'si DISABLED'dır; source/module instance/HTTP ownership,
buffer/byte/parser lineage sertifikası yoktur. CLR5–8 opt-in profil sertifikalı değildir.

# Opt-in async box kimliği (dilim12)

TRACE_RW_SPIKE_ASYNC_TARGETS=builder,box,boxThread yalnız exact MVID/token listesindeki CLR builder return ve box receiver için ELT2 açar. Native adresler yalnız process belleğinde tutulur; wire64 Event40 + opaque owner/box + relation/epoch içerir. Builder gerçek return range, receiver gerçek CLR argument range üzerinden gelir; thread/Activity/HttpContext eşlemesi yapılmaz.

GC öncesi unowned registry temizlenir ve epoch ilerler; ilk owner kaydı sonrası GC tüm async lane'i sticky kapatır. Bu profil relocation desteklemez; runtime GC kapatılmaz. Fixture yalnız bounded NoGCRegion ile olumlu kimlik uygulanabilirliğini sınar; zorunlu GC negatifinde actual controller tamamlanır, lane0 kayıt verir. Default legacy ELT/Event40/Owner56 ve S1/product aynı kalır.

Native memory critical section'ları ELT2 altında kısa blocking SRW lock kullanır; içeride CLR/managed callback/I/O yoktur. Default legacy contention fail-closed davranışı değişmez. Actual async box join NATIVE_ASYNC_BOX_CANDIDATE'dir; certified scheduler dispatch, request teardown, receiving parser ve native-module/source closure sertifikası değildir. Custom awaiter ve detached task karşı-örnekleri bunu otomatik sınar.

Odak: tests/runtime-witness/s2-async-lineage/test.ps1; yalnız çevrimdışı kendi CLR9 fixture'ı. A3 v0/G8 sözleşmesi ve ürün CONFIRMED kriterleri değişmez.

FULL_GC ek profili: TRACE_RW_SPIKE_ASYNC_GC=full, actual ICorProfilerCallback2 GCStarted/MovedReferences/SurvivingReferences/GCFinished aralıklarını eski native box adresleriyle tekil birleştirir. Her full GC gen0/1/2'yi kapsamalıdır; canlı box'ın opaque ID'si korunur, toplanan box kalıcı INVALID/tombstone ve address0 olur. Yeni box yeni ID alır. Geçici adresler ve CLR GC aralıkları dışarı çıkmaz; yalnız gcCount/gcMoves/gcRetired sayaçları görünür.

GC devam ederken Read0; eksik/nested/partial/belirsiz harita sticky ret. İlk owner öncesi GC yalnız unowned registry'yi temizleyip epoch ilerletir; startup GC'sinden kanıt devralınmaz. Gen0-only/automatic/background profilleri sertifikalı değildir. Default async GC kapanışı hâlâ geçerlidir. Aynı full GC'de exact move/survive haritası PROVEN olsa da bu request dispatch/lifetime veya product sertifikası değildir.
# S2 receiving request opt-in profilleri

`TRACE_RW_SPIKE_CALLSITE_ONLY=1`, `TRACE_RW_SPIKE_CALLSITE=1` ile birlikte exact
launch MVID/token'ları için JIT haritası tutar ve ELT invocation hook üretmez.
Request-owner/async profiliyle karışım veya bozuk seçenek fail-closed'dur.
`TRACE_RW_SPIKE_CALLSITE_EXACT=1` aynı dar JIT cache'ini mevcut ELT/owner ile
birlikte kullanır; kısa native memory kritik bölümleri bu opt-in'de seri okunur.
Varsayılan ABI/mask/owner/async/GC politikası aynı kalır.

`SpikeCallsiteRanges` ayrı 40-byte identity-only ABI'dir: eski Frame32 ve actual
CLR map'ten sonlu IL bitiş sınırı. Adresler ihraç edilmez. Consumer bütün decoded
IL çağrılarını saymalı; çoklu/bilinmeyen/eksik aralık tek site sayılmaz. Frame32
API'si aynı kalır. `SpikeCurrentRequestOwner` yalnız actual TLS ancestor'ın açık,
ambiguity taşımayan owner index'ini opaque root invocation'a çevirir. Input ID
almaz; owner yok/kapalı/bozuksa0'dır. Native event/source veya ürün sertifikası
yaratmaz. Ayrıntı `../ReceivingRequestSpike/README.md`; odak
`tests/runtime-witness/s2-receiving-request/test.ps1`.

`TRACE_RW_SPIKE_ASYNC_CALLSITE=1` ayrı deneysel opt-in: yalnız async box lane +
exact callsite (CALLSITE_ONLY kapalı) birlikte açıksa iki gözlem aynı epoch'ta
çalışabilir. Eksik/bozuk/nonexact profil ve opt-in'siz mixed mode Config ret verir.
Async box kimliği ve exact stack'in birlikte bulunması receiving request veya
genuine runtime dispatch otoritesi değildir; manual box invocation karşı-örneği
korunur. Ürün/S1/G8 capability ve claim yetkisi açılmaz. Odak s2-async-lineage.
