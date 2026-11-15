# `@trace/evidence-graph`

RFC-001 (M3-02, M3-03 & M3-04) kapsamında deterministik kanıt grafiği (`EvidenceGraph`) veri modeli, kapalı şema doğrulayıcıları, kanonik kimlik üretimi, `GraphAssembler`, `PromotionPolicy v1`, `computeEffectClosure` (etki kapanımı ve terminal doğrulayıcıları) ve `PromotionEngine v1` bileşenlerini sağlar.

## Modüller

M3-06 yerel DI API'si: `diFacts(snapshot, catalog)` mevcut DI analizini salt okunur
olarak `DI_REGISTRATION`, `DI_CONTRACT`, `DI_IMPLEMENTATION`, `DI_REGISTERS`,
`DI_RESOLVES`, `ACTIVATES`, `DI_HISTORY` ve `ACTIVATION_PROOF` olgularına dönüştürür.
Ctor/factory parametre çözümü aktivasyonun açık bağımlılığıdır. Belirsizlikler
composition root/kontrat/key/consumer kapsamında `UNKNOWN_EFFECT` ve yükümlülük
üretir; birden çok ctor arasından seçim uydurulmaz. R48 paket aileleri kendi
kontrat kapsamlarında kalır. Sağlayıcı puan üretmez.

`legacyCaseToFacts(snapshot, result, { nativeDi: true, diAnalysis: catalog })`
DI halkalarının legacy kanıtlarını yerel kanıtlarla değiştirir. Bayraksız API
geriye uyumludur. `nativeDiShadowPolicy(facts, result)` eski halka puanlarını
yalnız üst sınır olarak politikaya taşır (`subjectCaps`); bu sınırlar kanıt
oluşturamaz ve puan yükseltemez. Projeksiyon kaynak/neden/dal alanlarını korur.
Shadow raporu `legacyEvidenceCountByFamily` ve yükümlülük koduyla açıklanan
`NATIVE_DI_STRICTER` sınıfını içerir. Gerçek CLI girişinde
`node packages/cli/src/conf-map.js ... --shadow-out <klasör>` yalnız gölge yolunda
bu adaptörü ve politikayı kullanır; bayraksız çıktı akışı korunur.

M3-07 yerel HTTP API'si: `httpFacts(snapshot, httpAnalysis)` mevcut mapper'ın
`onHttpAnalysis` salt okunur gözlemcisinden gelen rota adaylarını, seçilmiş
action'ları, verb/şablon/sürüm/order, origin ve handler zincirini olgulara çevirir.
Rota çözümlemesi tekrarlanmaz; sağlayıcı puan üretmez. Kaybeden rota adayları
ikinci bir seçilmiş dispatch oluşturmaz. CORS yanıt okunabilirliği, uyuşmayan
origin, handler URI değişimi, dinamik yol ve doğrulanmamış kısıtlar yalnız ilgili
request/client operasyonunda `HTTP_*` yükümlülüğü ve `UNKNOWN_EFFECT` oluşturur.

`legacyCaseToFacts(snapshot, result, { nativeDi: true, diAnalysis: catalog,
nativeHttp: true, httpAnalysis })` transport ailesini de yerel kanıta taşır.
DI aktivasyonu ve HTTP wrapper girdisi birbirini atlayabilen alternatif demetler
değildir; iki kanıt zorunlu bağımlılıklarla bağlanır. `nativeHttpShadowPolicy`
DI ve HTTP için yalnız geçiş tavanı sağlar. CLI bunu yalnız `--shadow-out`
yolunda etkinleştirir. `ROUTE_TRANSPORT` legacy sayısı sıfırdır; yerel HTTP'den
kaynaklanan düşüşler gerçek yükümlülük kodlarıyla `NATIVE_HTTP_STRICTER` olarak
sınıflandırılır. Yapı farkı, puan artışı veya sınıflanmayan fark kapıyı kapatır.

- `canonical-json.js`: Anahtar sıralı, deterministik JSON serileştirici (`NaN`, `Infinity`, `undefined`, döngüsel referans ve düz olmayan nesneler fail-closed hata üretir).
- `schema.js`: RFC-001 §1.1, §4.1 ve Ek A tipleri (`SourceLocation`, `Node`, `NodeKind`, `EdgeKind`, `EdgeStatus`, `ProofStatus`, `Completion`, `EvidenceKind` (`LEGACY_MAPPER` ve `EXCLUSIVITY_PROOF` dahil), `ExclusivityGuardKind`, `Scope`, `Evidence`, `Contradiction`, `Edge`, `TerminalKind`, `TraceClaim`, `GraphFact`) için dondurulmuş (`Object.freeze`) enum listeleri ve kapalı doğrulayıcılar (`EVIDENCE_GRAPH_SCHEMA_INVALID`).
- `identity.js`: `snapshotHash`, `nodeId`, `edgeId`, `evidenceId`, `contradictionId` ve `obligationId` SHA-256 hesaplayıcıları, kısa sembol adı yasağı ve repo-göreli POSIX yol doğrulaması.
- `assembler.js`: `GraphAssembler.ingest(facts)` ile kanonik sıralı `ReadonlyMap` koleksiyonlarından (`obligations`, `obligationScopes` ve `terminalProofs` dahil) oluşan `EvidenceGraph` inşası, tekil birleştirme, `EVIDENCE_GRAPH_ID_CONFLICT`, sarkan referans ve snapshot uyumsuzluğu kontrolleri.
- `policy.js`: RFC-001 §1.2 normatif tavanlarına, K4 `LEGACY_PASSTHROUGH` kuralına ve M3-04 kapanım bütçesi (`budget`) / saf dönüş beyaz listesi (`PURE_RETURN_WHITELIST_V1`) kurallarına uygun dondurulmuş `PROMOTION_POLICY_V1` ve kapalı doğrulayıcı `validatePromotionPolicy`.
- `closure.js`: RFC-001 §3, §2.1, §2.2 ve Ek A (1, 5, 6) kurallarına uygun `computeEffectClosure(graph, rootNodeId, policy)`, `ANY` + `EXCLUSIVITY_PROOF` dışlayıcılık çözümlemesi, Tarjan SCC/döngü tespiti (`UNRESOLVED_EFFECT(CYCLE)`), bütçe sınırı (`UNRESOLVED_EFFECT(BUDGET_EXCEEDED)`), `Publish` fan-out (`UNRESOLVED_EFFECT(PUBLISH_FANOUT)`), `return View()/PartialView()` render kapanımı ve beş terminal doğrulayıcısı (`TABLE`, `VERIFIED_EXTERNAL`, `LOCAL_UI_EFFECT`, `PURE_RETURN`, `STORED_PROCEDURE_BOUNDARY`).
- `promotion.js`: RFC-001 §2.1, §2.2, §3 ve §6 kurallarına birebir uygun, `computeEffectClosure` ile entegre tam sayı ölçekli (x100) `evaluateEdge`, `evaluateClaim`, `scopesIntersect` ve `PromotionEngine`.
- `legacy-adapter.js`: RFC-001 §4.1 ve Ek A Madde 1 kapsamında eski `trace.conf-map/1` vaka çıktılarını deterministik `GraphFact` kayıtlarına (`NODE`, `EDGE`, `LEGACY_MAPPER` `EVIDENCE`, `TERMINAL`) dönüştüren `legacyCaseToFacts` ve `LegacyFactAdapter`.
- `legacy-projector.js`: RFC-001 §4.1, §5 ve Ek A Madde 1–2 kapsamında `(TraceClaim, EvidenceGraph)` çiftini `trace.conf-map/1` biçimine yansıtan `toConfMapV1` (`LegacyProjector`) ve `trace.conf-map-shadow-diff/1` gölge fark raporlayıcısı (`computeShadowDiff`, `buildShadowDiffSummary`). Hesaplanan alanlar yalnız `PromotionEngine` sonucundan; kaynak, neden sırası ve dal yapısı yapılandırılmış grafik alanlarından gelir. Hex-JSON zarfı saklanmaz.
- `index.js`: Tüm genel API dışa aktarımları.

M3-05b K5–K8 (lider kararı, `orchestrator/m3-decisions.md`): kabul kapısı K7 shadow güvenliğidir. Twin 40 ve fixture 57 ayrı ayrı değerlendirilir: kaynak/yapı farkı 0, halka/zincir puan artışı 0 ve her fark kapalı sınıflardan biri olmalıdır (`K4_LEGACY_REVIEW`, `POLICY_EDGE_CAP`, `CLOSURE_TERMINAL_UNPROVEN`, `BLOCKS_PROOF_MIN`). `shadow-safety.js` bu nedenleri engine sonucu ve gerçek grafikle doğrular; sınıflanamayan fark veya engine ile uyuşmayan çıktı fail-closed reddedilir. `golden-bytes` ölçümü bilgi amaçlı korunur.

`LEGACY_MAPPER` bulunan claim `PROVEN_STATIC` olamaz ve `reviewRequired=true` kalır; yalnız bundan kaynaklanan false→true farkı K5 kapsamında beklenendir. K6 kaynak cap'i `legacyPrecision=SOURCE` ile kayıpsız taşır; min/max, policy, bağımlılık, veto ve x100 terfi kontrolleri korunurken engine çıktısı kaynak hassasiyetini korur. Eski `validateLegacyCap` çağrılarının varsayılan iki-ondalık doğrulaması ve policy cap şeması geriye uyumludur; kayıpsız taşıma açık seçenektir. `legacySegment` / `legacyLinkKind` veri istisnaları yalnız ilgili düğüme veya kenara bağlı, aynı snapshot'taki `LEGACY_MAPPER` kanıtıyla uygulanır.


M3-09: `dataFacts(snapshot, dataAnalysis)` mevcut EF/SQL çözümünün dondurulmuş,
puansız okuma export'unu kullanır. `nativeData` yalnız CLI `--shadow-out` yolunda
DBSET/ENTITY_CONFIG/TABLE tanıklarını değiştirir; DI ve HTTP yerel kalır.
DbContext/DbSet/Set<T>, uygulanan eşlemeler, EF model etkileri ve SQL grammar sonucu
ayrı olgulardır. Belirsizlikler DATA_* yükümlülüğü üretir. Interceptor etkisi ek
zorunlu bilinmeyen etki olarak kalır. SP gövdesi yoksa terminal yoktur; tekil,
parametresiz ve tek deyimli kaynak gövdesi mevcut `staticSqlTable` ile okunur.
Desteklenmeyen gövde bilinmez kalır. SQL dosyaları yalnız shadow snapshot'ına eklenir.
`nativeDataShadowPolicy` eski puanı yalnız üst sınır olarak taşır. K7 düşüşleri
kanıta bağlı `NATIVE_DATA_STRICTER` veya mevcut kapanım sınıfıyla açıklanır.

M3-08: `renderFacts(snapshot, renderAnalysis)` mevcut Razor çözümünün salt okunur,
dondurulmuş `onRenderAnalysis` çıktısını kullanır; view seçimi veya render çözümü
yeniden yazılmaz. Gerçek `_ViewStart`, layout, partial ve component bağları
`viewId + renderBranchId` kapsamında yerel olgudur. Dönen action view'ının tam
kompozisyonu da aynı mevcut resolver ile yalnız callback yolunda okunur.
`Layout=null` layout kenarı üretmez; dinamik view adayları açık yükümlülüktür.
Kaynağı/etkisi kanıtlanamayan component ve TagHelper devamları fail-closed kalır.
Legacy actionData analizinin incelemediği layout etkileri ve saf terminal kanıtı
eksikliği açık `RENDER_*` yükümlülükleridir; `WEB_ACTION` sessiz terminal olmaz.
`nativeRender` yalnız CLI `--shadow-out` yolunda UI/VIEW_COMPONENT/TAG_HELPER
tanıklarını ve dönen view action'larının render bağını değiştirir. Mevcut HTTP
tanıkları render kanıtının zorunlu bağımlılığıdır; alternatif demet olamaz.
UI/JS seçici tanığı yerel render tanığına zorunlu bağımlılıkla bağlanır;
tek başına render kanıtını sağlayamaz.
`nativeRenderShadowPolicy` eski puanı ve mevcut Razor politika tavanını yalnız
üst sınır olarak kullanır. K7 sınıfı `NATIVE_RENDER_STRICTER` grafik yükümlülüğüne
dayanır; native kökte başka ailenin tanığı render kanıtını atlayamaz.

M3-11: `uijsFacts(snapshot, uijsAnalysis)` mevcut seçici/handler/etki çözümünün
dondurulmuş `onUijsAnalysis` projeksiyonunu tüketir. JS çözümü yeniden yazılmaz;
sağlayıcı puan üretmez. Seçici, script etkinliği, form sahibi, yerel DOM etkileri
ve yöntem/URL kaynağı yerel olgudur. Dinamik URL, çoklu handler/istek, eksik script
ve boş action üzerindeki JS submit etkisi `UIJS_*` yükümlülükleriyle düşük kalır.
UI/JS köprüsü render'dan önce çalışır; HTTP ENDPOINT tanıkları yerel UI/JS
akışını zorunlu bağımlılık olarak tüketir. Sunucu Refit/HttpClient origin
kanıtının yerine tarayıcı akışı konmaz. `nativeUijsShadowPolicy` mevcut model,
akış ve kimlik kanıtlarını birlikte ister; legacy güven yalnız üst sınırdır.
CLI entegrasyonu yalnız `--shadow-out` yolundadır; K7 düşüşleri
`NATIVE_UIJS_STRICTER` ile grafik yükümlülüğüne dayanarak açıklanır.
