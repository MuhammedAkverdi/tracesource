# NAV-JS K5 üretim zinciri ve ölçümleri

Üretim `NavigationJs.cs` ve `event-registry.js` ile inline single-statement
`location.href`, `assign`, `replace`, `window.location` yolunu uygular. Kaynak
attribute hash'i, native handler function nesnesi, A1 trusted root, pristine
Location/getter kimliği, aynı görevde giriş/mühür ve CDP script initiator zorunludur.
Genel A2 handler sonucu yükseltilmez. Snapshot/A3 kaynak bağı yoksa fail-closed.

`HostReplay.csproj`: kaynakla linkli 75 host kontrolü; `witness.test.mjs`: üretim
closure'ının DOM modeli; `Live.cs --native`: 27 gerçek WebView2 vaka (7 pozitif,
20 negatif). Native koşu yalnız `.trace/nav-js/gates.ps1` ile kuyruğa verilir.
Bu betik Full Node/Host/WebView2 ve iki exact detached NAV ikiz ölçümü de içerir.
Canlı sonuçlar native gate öncesi NOT_RUN'dır; host/model başarıları yerine geçmez.
BT2-039 delegated jQuery için eksik K7 zinciri UNVERIFIED kalır.

## Tarihsel P0 fizibilite probe'u

Bu bir K5 hazırlık ölçümüdür; üretim NAV motoru değildir.
`Probe.csproj` yalnız yerel NuGet önbelleğinden derlenir. WebView2 koşusu makine
kilidiyle `.trace/nav-js/gates.ps1` üzerinden yapılır. UI penceresi ekranda gösterilmez.

Beş entry denemesi (JavaScript kontrolü + dört Location native fonksiyonu), dört
JS gezinme pozitifi ve 17 negatif fixture var. Negatifler brifteki timer, ikinci
etkileşim, popup, iframe, history, reload, hash, aynı URL, beforeunload, Proxy,
başka realm, eval/Function ve synthetic select olaylarını kapsar; Promise,
replaceState ve synthetic click ekleri de vardır. Bunlar native koşu yapılana
kadar **NOT_RUN** olarak kalır; fixture sayısı başarılı ürün testi sayısı değildir.

CDP `Debugger.setBreakpointOnFunctionCall` gerçekten çağrı girişini gösteriyor mu,
yalnız kaydı mı kabul ediyor, yoksa native fonksiyonu reddediyor mu ölçülür.
Chronology yalnız olay türlerini ve stack frame sayısını tutar; URL, query, input
değeri, body, header, cookie veya call-frame metni tutulmaz. CDP Document
isteklerinin initiator stack yüzeyi ayrıca OBSERVED olarak kaydedilir.

`probe-results.mjs` eksik/çift/yanlış veya privacy allow-list dışındaki ölçümü reddeder.
Başarılı entry gözlemi **OBSERVED_NOT_AUTHORITY** kalır; A1 kök + A2/inline kimliği +
aynı görev + callsite/setter kimliği + gap-free stream + CDP request bağlaması henüz
üretilmez. BT2-039 jQuery delegated handler kimliği ayrıca çözülmelidir.

Gate sonucu COMPLETE yalnız fizibilite ölçümünün tamamlandığını söyler. Bu ifade
A1/B audit PASS, NAV VERIFIED veya canlı WRONG CONFIRMED=0 anlamına gelmez.

Kalıcı NAV-JS B1/A2 regresyonu: repo kökünde
`node --test tests/pilot-browser/nav-js-b1/regression.test.mjs`.
Offline NuGet cache ile güncel üretim closure ve C# verifier derlenir; 17 bulgu,
64 host/CDP delta, 190 form kontrolü ve ilkel tür/sınır/brand vakaları çalışır.
K6 6/6 ve geçerli inline click/select replay korunmalıdır. Yanlış tür,
eksik getter, coercion, değişen sayım veya tutarsız selection ENTRY üretemez.
Makbuzlar `.trace/nav-js-fix2/regression-results.json` altında; native/live
ölçümler bu model regresyonuyla kanıtlanmaz. Full Node gate bu testi de kapsar.
