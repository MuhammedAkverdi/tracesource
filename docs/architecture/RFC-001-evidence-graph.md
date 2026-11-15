# RFC-001 — TRACE M3 Deterministik Kanıt Grafiği
Durum: **KABUL (OWNER onayı 2026-10-24, Ek A ile)** · Tarih: 2026-10-23 · Hedef: `docs/architecture/RFC-001-evidence-graph.md`
İncelenen taban: `main@494aa94ae3852534533f97543ef9ed05ad524df4`. Bu belge uygulama kodu değildir.

**Yönetici özeti — 10 satır**
1. M3, R1–R41'in doğrudan puan üretmesini kaldırır; kurallar kanıt/engel sağlayıcısı olur.
2. Tek `EvidenceGraph`, sembol, UI, rota, DI, render, transport ve veri etkilerini bağlar.
3. Puanı yalnız sürümlü `PromotionEngine` hesaplar; sağlayıcı güven puanı yazamaz.
4. `proofStatus`, 0–1 `confidence` ve `completeness` üç ayrı karardır.
5. Yanlış veya eksik bir zincirin `chainConfidence >= 0.90` olması yasaktır.
6. Bilinmeyen etkiler yalnız ispatlanmış etki alanına uygulanır; alan belirlenemiyorsa güvenli biçimde genişler.
7. `trace.conf-map/1` ve TRACE Browser sağ paneli geçişte değişmeden kalır.
8. Eski motor esas kalır; yeni motor gölgede çalışır, karşılaştırmalar bağımsız dosyada saklanır.
9. Önerilen iş: 12 adet 2–4 günlük teslim, sıralı kapılarla yaklaşık **8–10 hafta**; ölçülmüş tahmin değildir.
10. En büyük risk, kaynakta görünmeyen render/DI/SQL etkilerinin yanlışlıkla `PROVEN_STATIC` sayılmasıdır.

## 1. Veri modeli

### 1.1 Kimlik, şema ve sözleşme
- Her grafik tek `Snapshot` içindir: `repoRootRealpath`, dosya SHA-256 listesi, proje grafiği, analitik sürümü, `policyVersion` ve `snapshotHash`. Dosya içerikleri ve hassas SQL/konfigürasyon değerleri kanıt raporuna yazılmaz.
- `Node.id = SHA256(snapshotHash | projectId | kind | canonicalIdentity | sourceSpan)`; kimlikte salt kısa sembol adı YASAK. C# metot kimliği assembly/proje, namespace, tam tip, imza, generic arity, dosya/span içerir. Rotalar HTTP fiili + normalize şablon + endpoint sahibi + versiyon içerir.
- `SourceLocation` repo-göreli POSIX yol, 1-tabanlı satır/sütun, isteğe bağlı UTF-16 başlangıç/uzunluk, kaynak dosya SHA-256; DLL-only kanıtta `location=null` ve açık neden zorunludur.
- Kararlı çıktı: tüm kimlikler ve koleksiyonlar kanonik sıralı; dosya yolunun büyük/küçük harf normalizasyonu hedef dosya sistemiyle karıştırılmaz; kaynak salt okunur, ağ ve `dotnet restore/build` yok.

```ts
type SourceLocation = {
  file: string; line: number; column: number;
  utf16Start?: number; utf16Length?: number; sourceSha256: string;
};
type Node = { id: string; kind: NodeKind; projectId: string;
  canonicalIdentity: string; location: SourceLocation | null;
  attributes: Record<string, string | number | boolean | null> };
type Interaction = { id: string; page: string; selector: string; interaction: string };
type AnalysisSnapshot = { snapshotHash: string; repoRoot: string;
  files: ReadonlyMap<string, {sha256: string; bytes: number}>;
  projectIds: readonly string[]; catalogVersion: string };
type SourceIndexes = {
  bySymbol: ReadonlyMap<string, readonly string[]>;
  byRoute: ReadonlyMap<string, readonly string[]>;
  byContract: ReadonlyMap<string, readonly string[]>;
  byView: ReadonlyMap<string, readonly string[]>;
  byEntity: ReadonlyMap<string, readonly string[]>;
};
type NodeKind =
  | 'UI_ELEMENT' | 'JS_HANDLER' | 'LOCAL_EFFECT' | 'SYMBOL' | 'METHOD'
  | 'HTTP_REQUEST' | 'ROUTE' | 'ACTION' | 'VIEW' | 'LAYOUT' | 'PARTIAL'
  | 'VIEW_COMPONENT' | 'TAG_HELPER' | 'DI_REGISTRATION' | 'DI_CONTRACT'
  | 'DI_IMPLEMENTATION' | 'HTTP_CLIENT' | 'REFIT_METHOD'
  | 'EF_CONTEXT' | 'DBSET' | 'ENTITY_CONFIG' | 'ENTITY'
  | 'TABLE' | 'STORED_PROCEDURE' | 'EXTERNAL_SERVICE' | 'TERMINAL'
  | 'UNRESOLVED_EFFECT';
type EdgeKind =
  | 'BINDS_HANDLER' | 'CALLS' | 'HTTP_DISPATCH' | 'MATCHES_ROUTE'
  | 'ROUTE_TO_ACTION' | 'RENDERS' | 'INVOKES_COMPONENT'
  | 'INCLUDES_PARTIAL' | 'USES_LAYOUT' | 'DI_REGISTERS' | 'DI_RESOLVES'
  | 'ACTIVATES' | 'USES_CLIENT' | 'REFIT_DISPATCH' | 'HANDLES_REQUEST'
  | 'QUERIES_DBSET' | 'MAPS_ENTITY' | 'MAPS_TABLE' | 'EXECUTES_SQL'
  | 'CALLS_PROCEDURE' | 'EXTERNAL_BOUNDARY' | 'RETURNS'
  | 'HAS_LOCAL_EFFECT' | 'MAY_AFFECT' | 'BLOCKS_PROOF';
type ProofStatus = 'PROVEN_STATIC' | 'INCOMPLETE' | 'CONTRADICTED' | 'OBSERVED_ONLY';
type EdgeStatus = 'CANDIDATE' | 'SUPPORTED' | 'AMBIGUOUS' | 'BLOCKED' | 'REJECTED';
type Completion = 'COMPLETE' | 'INCOMPLETE' | 'NOT_APPLICABLE';
type EvidenceKind =
  | 'ROSLYN_SYMBOL' | 'ROSLYN_OPERATION' | 'SOURCE_TARGET_IDENTITY'
  | 'SYNTAX_UNIQUE' | 'PACKAGE_RECIPE' | 'KNOWN_API_MODEL'
  | 'CONVENTION' | 'METADATA' | 'SOURCE_FLOW' | 'ROUTE_REGISTRATION'
  | 'DI_HISTORY' | 'ACTIVATION_PROOF' | 'RAZOR_RENDER_PROOF'
  | 'STATIC_SQL_GRAMMAR' | 'EF_MODEL_EFFECT' | 'CLOSED_WORLD'
  | 'EXPLICIT_TERMINAL' | 'RUNTIME_OBSERVATION';
type Scope = {
  projectId: string;
  compositionRootId?: string; contractId?: string; serviceKey?: string | null;
  consumerSymbolId?: string; requestVerb?: string; routeId?: string;
  methodId?: string; viewId?: string; renderBranchId?: string;
  dbContextId?: string; connectionId?: string; operationId?: string;
};
type Evidence = {
  id: string; kind: EvidenceKind; providerId: string; ruleIds: string[];
  subjectId: string; location: SourceLocation | null; snapshotHash: string;
  scope: Scope; facts: Record<string, string | number | boolean | null>;
  dependencies: string[]; modelVersion?: string; reasonCodes: string[];
};
type Contradiction = {
  id: string; kind: 'HARD_CONFLICT' | 'UNKNOWN_EFFECT' | 'MISSING_DEPENDENCY'
    | 'AMBIGUOUS_TARGET' | 'UNREACHABLE' | 'UNCOVERED_BRANCH';
  scope: Scope; witnessIds: string[]; location: SourceLocation | null;
  reasonCode: string; impact: 'VETO' | 'CAP_065' | 'CAP_045';
};
type Edge = {
  id: string; from: string; to: string; kind: EdgeKind;
  location: SourceLocation | null; evidence: string[];
  contradictions: string[]; status: EdgeStatus;
  scope: Scope; obligations: string[]; reasonCodes: string[];
};
type TerminalKind = 'TABLE' | 'VERIFIED_EXTERNAL' | 'LOCAL_UI_EFFECT'
  | 'PURE_RETURN' | 'STORED_PROCEDURE_BOUNDARY';
type TraceClaim = {
  interactionId: string; rootNodeId: string; requiredEffectIds: string[];
  chosenEdgeIds: string[]; terminalIds: string[];
  proofStatus: ProofStatus; completeness: Completion;
  coreConfidence: number; dataConfidence: number; dataApplicable: boolean;
  chainConfidence: number; reviewRequired: boolean;
};
```

- `evidence` ve `contradictions` alanları **ID referanslarıdır**; tam kayıtlar snapshot'a bağlı deduplikasyon tablolarında tutulur. `Edge.status` yalnız ilişki çözümleme durumudur; `ProofStatus` bu alanın takma adı değildir.
- Kaynak koddan bağımsız “bir kez görüldü” gözlemi `RUNTIME_OBSERVATION` olarak saklanabilir ama statik doğrulamaya yükseltemez. `AI`/LLM çıktısı bir `EvidenceKind` değildir.
- Tek olgu birden çok sağlayıcıdan gelirse `id`/kanıt bağımlılıkları kanonik birleştirilir; sağlayıcı önceliği, ağırlıklı oy, “çok kanıt = daha yüksek skor” yoktur.

### 1.2 Normatif kanıt tavanları (M3 politika önerisi)
| Kanıt / tam kanıt demeti | En fazla | Zorunlu şart |
| --- | ---: | --- |
| `ROSLYN_SYMBOL` + kaynak hedef + doğru kullanım bağlamı | 0.98 | Tekil tam sembol; hata/ambigüite yok |
| `ROSLYN_OPERATION` / `SOURCE_TARGET_IDENTITY` + akış | 0.96 | Alıcı ve çağrı hedefi doğrulanmış |
| `METADATA` + assembly/MVID ve imza | 0.94 | DLL gövdesi gerekiyorsa devam **bitmez** |
| `DI_HISTORY` + `ACTIVATION_PROOF` + tekil alıcı | 0.94 | Yaşam döngüsü, key, ctor, replace sırası kontrolü |
| `ROUTE_REGISTRATION` + fiil/öncelik/origin eşlemesi | 0.96 | Tekil, uygulanabilir endpoint |
| `EF_MODEL_EFFECT` + tekil bağlama ve tablo | 0.94 | Bağlam/şema/tüm etkiler doğrulanmış |
| `STATIC_SQL_GRAMMAR` + bağlantı/çağrı kanıtı | 0.92 | Statik, desteklenen dilbilgisi, tekil etki |
| `PACKAGE_RECIPE` + sembol gölgeleme kontrolü | 0.92 | Tam paket/versiyon/argüman/scope tarifi; salt ada bakılmaz |
| `SYNTAX_UNIQUE` tek başına | 0.88 | Semantik kapalıysa yüksek güven YASAK |
| `CONVENTION` tek başına | 0.65 | Aday üretir; doğrulanmış registration yerine geçmez |
| `RUNTIME_OBSERVATION` tek başına | 0.00 | `OBSERVED_ONLY`; statik puan üretmez |
| Eksik bağ/etki; çözümlenemeyen DI/render | 0.65 | İlgili etki alanında açık engel |
| Sert çelişki; sahte eşleştirme / bozuk snapshot | 0.00 | `CONTRADICTED` veya işlem fail-closed |

- Bunlar eski sayısal değerlerin aynen korunduğu iddiası **değildir**; başlangıç M3 `policyVersion=1` tasarım hedefidir. Gerçek halka ailelerinin .90/.92/.94/.96/.98 kalibrasyonu gölge karşılaştırmada kilitlenecek; yüksek tavan tek başına terfi hakkı vermez.
- `AÇIK SORU:` 0.45/0.55 gibi mevcut ayrıştırma tavanlarının aile bazlı kesin karşılıkları, mevcut tüm neden kodlarını çıkaran envanterle onaylanmalı.

## 2. Terfi (promotion) kuralı

### 2.1 Tek otorite
- Tek hesaplayıcı `PromotionEngine.evaluate(snapshot, claim, graph, policy): PromotionResult`; `finish()`/backend/DI/EF/SQL/recipes/CLI *puan güncelleyemez*. Sağlayıcılar yalnız olgu, bağ, yükümlülük ve veto üretir.
- `EvidenceBundle`, bir ilişki için zorunlu pozitif tanıkların kapalı kümesidir: ör. `CALLS` için çağrı yeri + alıcı tipi + tekil hedef + uygulama/DI bağı; `RENDERS` için gerçek view seçimi + layout/partial kapanımı.
- Demetin gücü `min(policy.edgeKindCap, evidenceCaps, dependencyEdgesScores)`. Birden fazla *bağımsız ve eksiksiz* demette `max(bundleScore)` alınır; yarım iki demet birleştirilmez. Çelişki çözümü demet seçimini değiştiremez.
- Doğrulanmamış tekillik, alternatif implementasyon, eksik semantik, gölgelenen uzantı metodu, belirsiz yönlendirme vb. her biri kanonik `obligation` veya `contradiction` kaydıdır.
- `ProofStatus=PROVEN_STATIC` ancak statik ve eksiksiz bir demet, gerekli tüm kontroller ve tüm terminal yükümlülükleri ispatlandığında verilir. `confidence >= .90` sonuçtur, yetki kaynağı değildir.

```text
evaluateEdge(e, G, P):
  if e conflicts with snapshot identity / source hash: return (0, CONTRADICTED)
  B := all valid complete proof bundles for e, canonical sorted
  base := max([ min(P.kindCap[e.kind], cap(w) for w in b.witnesses,
                      score(d) for d in b.dependencies) for b in B ] or [0])
  effects := all blockers whose exact Scope intersects e or an obligation
  # Negatif kayıtlar eşit adaylar arasından “kazananı” seçemez.
  veto := min([P.cap(blocker) for blocker in effects] or [1])
  score := roundDownTo2Decimals(min(base, veto))
  status := PROVEN_STATIC only if a static complete bundle exists AND
            effects contains no unresolved/veto AND score >= .90
  else CONTRADICTED if an applicable hard conflict exists
  else OBSERVED_ONLY if only runtime witnesses exist
  else INCOMPLETE
  return (score, status)

evaluateClaim(c, G, P):
  coverage := enumerate reachable required effects, not one pleasant path
  resolve ANY alternatives only with positive exclusivity proof
  resolve ALL effects as separate required branches (not max of branches)
  if cycle / truncation / missing child / missing terminal: add BLOCKS_PROOF
  edgeScores := evaluateEdge for every required chosen edge and branch
  core := min(core edgeScores or [1]); data := min(data edgeScores or [1])
  complete := all reachable mandatory effects have verified terminals
  score := min(core, data, complete ? 1 : .65,
               any hard conflict ? 0 : 1)
  status := CONTRADICTED if hard conflict else
            PROVEN_STATIC if complete and all required proofs static >= .90 else
            OBSERVED_ONLY if no static usable route and runtime observed else INCOMPLETE
  return canonical result; reviewRequired := score < .90 OR status != PROVEN_STATIC
```

- `roundDownTo2Decimals` yalnız son görüntüleme/sürüm politikasıdır; kararlar dahili tam rasyonel/ölçekli tam sayılarla verilir; kayan nokta/iterasyon sırası eşitliği değiştiremez.
- Çelişki eklenmesi pozitif “tekilleştirme” sayılmaz. Aynı sabit pozitif kanıt kümesine yalnız bir `Contradiction` eklemek, mevcut her kenar ve claim skorunu **artıramaz**.
- Yeni pozitif kanıt bağımsız demeti tamamlayabilir; ancak çelişki çözüldüğünde yeni snapshot/yeni `resolution evidence` gerekir. Eski veto sessizce silinmez.

### 2.2 Bilinmeyen etki alanı
- DI mutasyonu için kapsam anahtarı sırasıyla `(compositionRoot, contract, serviceKey, consumer)`; belirsiz `key` bütün key'lere, belirsiz `contract` yalnız kanıtlanabilir kayıt yüzeyine, bilinmeyen yüzey ise ilgili composition root'a yayılır.
- `AddHttpMessageHandler<H>`: yalnız ilgili HttpClient/Refit builder + handler zinciri + bu zincirin HTTP çağrıları. Global filter/interceptor: yalnız kaydı yapılan pipeline, action/kapsam ve erişilebilir etkiler. Tanınmayan global pipeline etkisi tüm ilgili endpoint ailelerine yayılır.
- Razor: `viewId + renderBranchId`, gerçek `_ViewStart/_Layout` ve transitive partial/ViewComponent kapanımı. `Layout=null` ise o layout etkisi yok; `View(viewName)` dinamikse erişilebilir olası view'lar yükümlülük oluşturur.
- SQL: `(connectionId, methodId, operationId)`; farklı `DbContext`/şema/bağlantıdaki tabloya sıçramaz. SP gövdesi yoksa ilgili DB effect bilinmez.
- Etki alanını daralttığına dair pozitif kanıt yoksa *daraltma yoktur*; bilinmeyen kapsamın kapsadığı bütün ulaşılabilir consumer'lar `CAP_065` alır. Etkisiz olduğu ispatlanmış diğer sözleşmelerin puanını düşürmez.
- Ulaşılamayan kod, if/feature flag/preprocessor, filter, middleware, decorator, interception, DI factory, callback ve async Publish için *yürürlük/etki* kontrolü gerekir; salt metot adı negatif/pozitif kanıt sayılmaz.
- `AÇIK SORU:` Dinamik reflection/source-generator tamamlama kapsamı ve güvenli glob üst sınırı M3 performans ölçümünde kararlaştırılmalı.

## 3. Tamlık tanımı

- Tamlık, kullanıcı etkileşiminden **erişilebilir bütün zorunlu yan etki/sonuç dallarına** kadar bir *etki kapanımıdır*. “Mevcut son halka yüksek” veya “hiç `UNRESOLVED` yazılmamış” tamlık değildir.
- Geçerli uçlar: `TABLE` (bağlam/şema/gerçek fiziksel tablo), `VERIFIED_EXTERNAL` (kanıtlanmış dış hedef/transport sınırı), `LOCAL_UI_EFFECT` (network/backend etkisi yokluğu ispatlı yerel DOM/alert vb.), `PURE_RETURN` (yan etkisizlik ve render kapanımı ispatlı).
- Dış servis yalnız kaynak adaylarının sıfır olmasıyla kanıtlanmaz: origin/host veya açık kaynak sözleşme sınırı, proje kapsamı ve pozitif dış hedef kanıtı gerekir. Eksik workspace → `INCOMPLETE`; dış hedef kanıtlı ama gövdesi görünmezse `VERIFIED_EXTERNAL`.
- `STORED_PROCEDURE_BOUNDARY` SP adına tekil bağlanmayı doğrular, **iç TABLE etkisini doğrulamaz**. SQL gövdesi/snapshot yoksa TABLE gerektiren modda `INCOMPLETE`; eski JSON'a uyum için “TABLE: sp_name” görünümü yalnız açıklayıcı, skor kapısını aşamaz.
- `return View()/PartialView()` için render kapanımı (view → layout → partial → component → nested effects) zorunludur. Render edilen bileşende Refit/HttpClient varsa son söz `WEB_ACTION` olamaz.
- `Publish` çoklu handler, MediatR notification ve event bus: `ALL` handler'lar tekil ve erişilebilir kanıtla sınırlandırılmadıkça `UNRESOLVED_EFFECT(PUBLISH_FANOUT)`. Bir handler'ın bulunması tamamlık vermez.
- Şartlı dal/çoklu HTTP çağrısı: `ALL` olası erişilebilir etki uçlarını doğrula; “ilk tabloyu” seçme. Aynı eylemin birbirini dışlayan `ANY` hedefi ancak pozitif guard/parametre kanıtıyla tekilleşir.
- Saf dönüşte kaynak metot gövdesi, callback/extension/call graph, effect-free bilinen API tarifi ve görünür render kapsaması şarttır; metadata-only/DLL body'siz saf dönüş ispatı yoktur.
- Grafik içinde `UNRESOLVED_EFFECT` düğümü ve `BLOCKS_PROOF` kenarı eksik dalın nedenini, kapsadığı olayları ve konumu taşır. Döngü/SCC analizi veya bütçe aşımı “temiz son” değil `INCOMPLETE` olur.
- `dataApplicable=false` ancak doğrulanmış `LOCAL_UI_EFFECT`, `PURE_RETURN` veya DB etkisi iddiası gerektirmeyen `VERIFIED_EXTERNAL` için mümkündür; aksi halde veri yokluğu `dataConfidence=1` nötr değeriyle gizlenemez.
- `AÇIK SORU:` Mevcut R25/R34'ün yüksek puanlı `TABLE(sp_name)` beklentisi ile katı “fiziksel tabloya tamlık” çelişiyor. M1/R41 ve OWNER kararı olmadan eski testi zayıflatma; hata sınıfı `MISSING_LINK` ise güvenlik öncelikli düşürme ve ayrı kabul istisnası gerekir.

## 4. Kural → kanıt sağlayıcı dönüşümü

### 4.1 Sağlayıcı arayüzleri
```ts
type EvidenceGraph = {
  snapshotHash: string;
  nodes: ReadonlyMap<string, Node>; edges: ReadonlyMap<string, Edge>;
  evidence: ReadonlyMap<string, Evidence>;
  contradictions: ReadonlyMap<string, Contradiction>;
  obligations: ReadonlyMap<string, readonly string[]>;
  terminals: ReadonlyMap<string, TerminalKind>;
};
type PromotionPolicy = {
  version: string; kindCap: Readonly<Record<EdgeKind, number>>;
  proofProfiles: Readonly<Record<string, {requiredKinds: readonly EvidenceKind[]; cap: number}>>;
  blockerCap: Readonly<Record<Contradiction['impact'], number>>;
};
type PromotionResult = {trace: TraceClaim;
  edgeScores: ReadonlyMap<string, {confidence: number; proofStatus: ProofStatus}>};
type ConfMapV1Case = {
  id: string; evidenceClass: 'STATIC_ESTIMATE';
  links: {kind: string; file: string | null; line: number | null;
          symbol?: string; confidence: number; reasons: string[]}[];
  coreConfidence: number; dataConfidence: number; dataApplicable: boolean;
  chainConfidence: number; reviewRequired: boolean;
};
interface EvidenceProvider {
  readonly providerId: string; readonly version: string;
  readonly ownedRules: readonly string[]; // Manifestten, kod içine gömülü değil
  collect(input: Readonly<AnalysisSnapshot>, index: Readonly<SourceIndexes>):
    Iterable<GraphFact>; // confidence/score/PROVEN_STATIC üretemez
}
type GraphFact =
  | {type:'NODE'; node: Node}
  | {type:'EDGE'; edge: Edge}
  | {type:'EVIDENCE'; evidence: Evidence}
  | {type:'CONTRADICTION'; contradiction: Contradiction}
  | {type:'OBLIGATION'; subjectId: string; code: string; scope: Scope}
  | {type:'TERMINAL'; nodeId: string; kind: TerminalKind; proofIds: string[]};
interface GraphAssembler { ingest(facts: Iterable<GraphFact>): EvidenceGraph; }
interface PromotionEngine { evaluate(graph: EvidenceGraph, query: Interaction,
  policy: PromotionPolicy): TraceClaim; }
interface LegacyProjector { toConfMapV1(trace: TraceClaim, graph: EvidenceGraph):
  ConfMapV1Case; }
```

- Her `GraphFact` provenans/konum/snapshot id taşır; tip şemaları `zod` gibi yeni paket gerektirmeyen mevcut doğrulayıcıyla kapalı doğrulanır. Bilinmeyen `EvidenceKind` veya `reasonCode` yüksek güven veremez.
- Tüm provider'lar yan etkisiz ve deterministik olmalı; `collect` sonucu değiştirilemez, score/priority alanı içermez; provider'ın sırası grafiği değiştiremez.

### 4.2 Aile matrisi ve geçiş bağları
| Aile / doğrulanmış kural kümeleri | Üretilecek başlıca kenarlar | Eski tavan/istisnanın grafik karşılığı |
| --- | --- | --- |
| **DI** — R18, R22, R30a, R35, R38a, R39a–f | `DI_REGISTERS/DI_RESOLVES/ACTIVATES`, ctor/key/Replace/last-registration/Enumerable | `mutationUnverified`, `diUnverifiedProjects` → `UNKNOWN_EFFECT` scope; factory/generic/FromServices → doğrulanmış bundle |
| **Rota/Refit/transport** — R21, R24, R26, R28c, R32, R37a–c, R38b–c | `HTTP_DISPATCH/MATCHES_ROUTE/ROUTE_TO_ACTION/REFIT_DISPATCH/USES_CLIENT` | `transportCaps` → transport bağındaki bağımlılık engeli; route/origin/CORS/handler → scoped blocker |
| **Razor/bileşen** — R40a–b; R41 tüm ailelerde | `RENDERS/USES_LAYOUT/INCLUDES_PARTIAL/INVOKES_COMPONENT` | Early `return View()` → render yükümlülüğü; component belirsizliği → `UNCOVERED_BRANCH` |
| **Veri/SQL/EF** — R20, R25, R34a–c, R36 | `QUERIES_DBSET/MAPS_ENTITY/MAPS_TABLE/EXECUTES_SQL/CALLS_PROCEDURE` | EF `.65/.45` ve DB grammar sınırları → `MISSING_DEPENDENCY/HARD_CONFLICT`; bilinmeyen SP → eksik terminal |
| **UI/JS** — R19, R33a–b, R38d | `BINDS_HANDLER/CALLS/HAS_LOCAL_EFFECT/HTTP_DISPATCH` | jQuery/event scope, dinamik selector, script order, conditional callback → `UNCOVERED_BRANCH/UNKNOWN_EFFECT` |
| **Semantik/tarif/host** — R23, R30b, R31 (kesin aile aşağıdaki AÇIK SORU), mevcut `ConfidenceSemantics.cs` ve `known-api-model.js` | `SOURCE_TARGET_IDENTITY`, `ROUTE_REGISTRATION`, `PACKAGE_RECIPE` ve bağımlı kenarlar | `TYPE_SEMANTICS_UNVERIFIED` → .88; `REFIT_PACKAGE_RECIPE` → .92 yalnız tam tarif; source DLL conflict → veto |
| **Ortak kapılar** — R41 | `TERMINAL/BLOCKS_PROOF` ve tamamlık yükümlülükleri | Her boş devam, sessiz terminal veya `MISSING_LINK` → claim .65 tavanı |

- `R1–R17`, `R27` ve `R29` için “tek ve onaylı kural → sağlayıcı” kaydı incelenen `main` dosyalarında bulunamadı: **AÇIK SORU**. Bunlar atlanamaz; ilk iş `ops/lead/briefs/brief-conf-map-cov*.md`, ilgili testler ve karar raporlarından **R1…R41 eksiksiz manifest** çıkarmak, her ID'yi tek `ownedRules` sahibi/yardımcı rolüne ve negatif testlere atamaktır. R23/R31 aile ataması da manifestle kesinleşecek.
- M3 hiçbir eski kuralı yalnız “R numarası” veya dosya adı benzerliğiyle yeniden sınıflandırıp yüksek güvene alamaz. Manifestte eksik sahip varsa ilgili eski yol gölgede korunur, yeni yol `INCOMPLETE` kalır.
- Somut dağınık noktalar (`main`): `confidence-map.js:3861–3876 finish()` [.70,.90)→.65 ve minimum; `:3057–3071 finishMapped()` semantic .88 / DLL conflict .65 / preprocessor .65; `:3095–3123 unrestoredMapper` geri-fallback puan artırımı; `:~3780–3858 transportCaps`; `confidence-backend.js:1531–1585` DI .88/.65; `confidence-ef.js:16–55` .65/.45; `confidence-di.js:461–894` bilinmeyen proje mutasyonları; `confidence-di-activation.js:292–336` activatability; `packages/cli/src/conf-map.js:117–125` kaynak/metadata hata durumunda sıfırlama.
- Yeni karşılıklar: `finish()` yalnız `LegacyProjector`; semantic .88 → eksik demet; kaynak çatışması/preprocessor → `CONTRADICTED/INCOMPLETE` scoped blocker; `unrestoredMapper` → aynı grafikte *karşılıklı bağımsız* “semantic” ve “offline recipe” kanıt demetleri, yalnız kapanmış demet seçimi; `transportCaps` → HTTP_CALL/handler interceptor doğrulama yükümlülüğü; CLI I/O/metadata hatası → snapshot global `VETO(0)`.
- `AÇIK SORU:` R39/R40/R41'in ve bunlara bağlı düzeltmelerin hangi committe OWNER-accepted sayıldığı; brifler uygulanmış kodla otomatik eşdeğer kabul edilemez. Main HEAD bazında sahiplik/manifest envanteri zorunlu.

## 5. Gölge mod ve geçiş planı

1. `scripts/conf-map.mjs` → `packages/cli/src/conf-map.js` çağrı yüzeyi korunur; varsayılan `legacy` üretici, aynı snapshot'tan tek taramada `legacy` + `graph-shadow` çalıştırır. Yeni ağ/dotnet indirmesi yok.
2. `trace.conf-map/1`: `summary.json`, vaka `id.json`, `links[].{kind,file,line,symbol,confidence,reasons}`, `coreConfidence`, `dataConfidence`, `chainConfidence`, `reviewRequired`, `evidenceClass=STATIC_ESTIMATE` korunur. `confirmed=wrongConfirmed=0`; bunlar doğruluk ölçüsü sanılmaz.
3. `proofStatus` ve `completeness` önce sadece dahili grafikte ve ayrı gölge raporunda; Browser sağ panelini bozan yeni zorunlu alan yok. İsteğe bağlı alan ekleme yalnız sözleşme tüketicisi testinden sonra, ayrı issue.
4. Gölge dosyaları `--out` dışında ayrı, yeni/boş `--shadow-out` benzeri **iç API** klasöründe; mevcut CLI argümanlarını değiştirme. Raporlar yalnız yol/ID/özet/neden kodu içerir, müşteri kodu veya SQL gövdesi içermez.
5. Karar sırası: (a) kaynak/snapshot indeksleme, (b) terminal/tamlık ve policy, (c) DI, (d) rota+Refit/HttpClient, (e) Razor/bileşen, (f) veri/SQL/EF, (g) UI/JS, (h) semantik/tarif kalan kurallar, (i) kapsamlı performans ve flip. Önce DI/rota çünkü diğerlerinin bağını belirler; önce terminal politikası çünkü yanlış erken bitişi önler.
6. Her aile göçünde hem kendi pozitif/negatif testleri hem **bütün** tuzaklar çalışır. İkiz 40/40, twin-A mevcut onaylı baz, gelişim setlerinde ≥ eski doğruluk/kapsam, yüksek güvenli yanlış veya eksik 0; gerekçe kodu ve dosya:satır kaybı 0. Kor/kör setleri yalnız lider, aşama sonunda, kodlayıcı görmez.
7. Ölçüm sonucu yoksa `PASS` yoktur. `ops/lead/traps/run-traps.mjs --producer .` tam koşum; sayısı sabit varsayılmaz (mevcut briflerde 174 geçiyor). Test ortamında `dotnet restore/build` elle çalıştırılmaz.
8. **Güvenlik istisnası:** Legacy'de yüksek fakat yanlış/eksik olduğu dış oracle ile kanıtlanan vaka yeni motorda bilinçli düşer; bu “regresyon” değil zorunlu correction'dır. İstisna vaka, değişen beklenti, oracle ve OWNER onayıyla ayrı raporlanır; oracle/negatif test değiştirilip yeşile boyanmaz.
9. Flip kapısı: bütün aile manifesti eksiksiz, tüm kapılar PASS, 25 projelik depo maliyeti kabul, Browser regresyonu PASS, bağımsız agy incelemesi + OWNER onayı; feature flag `graph` varsayılan, `legacy` hemen erişilebilir.
10. Geri dönüş: tek flag ile `legacy`, önceki schema/serializer ve artifacts; hiçbir yeniden tarama formatı/migration gerektirmeden. Legacy bir sürüm ve ölçüm dönemi boyunca tutulur; silinmesi ayrıca onaylanır.

```json
{
  "schema": "trace.conf-map-shadow-diff/1",
  "snapshotHash": "sha256:...",
  "legacyVersion": "main@...", "graphPolicyVersion": "1",
  "caseId": "TWIN-001", "legacy": {"chain": 0.92, "links": 12},
  "graph": {"chain": 0.65, "proofStatus": "INCOMPLETE",
            "completeness": "INCOMPLETE", "links": 13},
  "changes": [{"type": "SAFETY_DOWNGRADE", "edgeId": "sha256:...",
               "oldReasonCodes": [], "newReasonCodes": ["VIEW_RENDER_CONTINUATION_UNVERIFIED"]}],
  "gate": {"highWrong": 0, "highMissing": 0,
           "expectedCorrection": true, "accepted": false}
}
```

- Fark kategorileri: `UNCHANGED`, `SAFE_UPGRADE`, `SAFETY_DOWNGRADE`, `UNEXPECTED_REGRESSION`, `HIGH_WRONG`, `HIGH_MISSING`, `SHAPE_CHANGE`, `PERFORMANCE_REGRESSION`. Son üçlü için otomatik `NO_GO`; `SAFETY_DOWNGRADE` için bağımsız oracle şart.

## 6. Determinizm ve test

- **Permütasyon özelliği:** aynı fact çokkümesinin bütün provider/kural sırası permütasyonlarında kanonik node/edge/evidence ID kümesi, skorlama, status ve v1 projected çıktı byte-eşit (önemsiz generatedAt alanı yok). 100 seeded shuffle + tekrar çalıştırma.
- **Çelişki monotonluğu:** sabit pozitif kanıtlarda `G' = G + contradiction` için her etkilenen kenar/claim `score(G') <= score(G)`; üst düzey başka aday seçimiyle kaçış yok. Hard conflict için 0 ve status `CONTRADICTED`.
- **Semantik düşürme (metamorfik):** Roslyn `ROSLYN_SYMBOL/OPERATION` çıkarılınca aynı snapshot girdisiyle yüksek puan **yalnız** tam ve bağımsız `PACKAGE_RECIPE/METADATA/SOURCE_TARGET_IDENTITY` demeti varsa korunabilir; aksi halde ≤.88 (ve statik tamlık yoksa ≤.65). Yanlış kaynak eşleme asla oluşmaz.
- **Negatif çiftler:** DI unknown kontrat A'yı düşürür B'yi düşürmez; unknown global registration her ikisini düşürür. Keyed, factory, Scrutor, decorator, middleware, filter, handler, source shadow; gerçek/uydurma Refit, route order, v1/v2, CORS, named HttpClient; View/layout=null/component missing; conditional AJAX; SP body/dynamic SQL; same table farklı schema.
- **Tamlık özelliği:** yeni zorunlu render child/Publish subscriber/SQL effect eklenmesi önceki eksiksiz claim'i yüksek tutamaz; all effects closure testi ve `MISSING_LINK` sentinel. No observed-only escalation.
- **Oracle sözleşmesi:** `wrongHigh = count(chain>=.90 AND wrong)`, `missingHigh = count(chain>=.90 AND incomplete)`; ikisi de 0. `wrongConfirmed` JSON özelliği sabit 0 olduğu için gate doğruluğunu onunla ölçme.
- **Kontrat testi:** v1 vaka JSON snapshot'ları, Browser sağ panel link sırası/konum, unknown reason code, summary dosya sayısı, atomic çıktı, symlink traversal, müşteri bilgisi sızması; `core/data` semantiği değişirse flag kapalı kalır.
- **AÇIK SORU:** M1 kör oracle'ın kapsadığı setler ve güncel twin-A satır sayısı OWNER/lider tarafından beyan edilip hash ile sabitlenmeli.

## 7. Performans

- `5.5 GB/25 proje` kaynak *girdi büyüklüğüdür*, belleğe 5.5 GB yükleme hedefi değildir; yalnız izin verilen kaynak uzantıları ve bounded file scan, mevcut `sourceHashes` modeli kullanılacak. PE/PDB/SDK metadata mevcut cache/snapshot'tan, restore olmadan.
- İlk kapasite planlama varsayımı (**ölçülmedi**): ~100–400 bin düğüm, ~300 bin–1.2 milyon kenar; düğüm ~80–160 bayt, kenar+indeks ~160–320 bayt sıkıştırılmış veri hedefi; yaklaşık 100–600 MB ek çekirdek grafik ve üstte parser/source belleği. Bunlar benchmark değildir.
- Bellek kontrolü: file path/symbol/reason intern pool, deltas/typed array ID, kanıt payload'larını kısa ve ID-referanslı tut, AST/Roslyn kaynak metnini grafikte kopyalama, SQL literal değerlerini tutma. Dosya bazlı ara fact akışı; global `O(E²)` join yasak.
- İndeksler: `(project,fullSymbol)`, `(verb,normalizedRoute,version)`, `(compositionRoot,contract,key)`, `(view,component)`, `(context,entity,schema)` ve dosya→bağımlı etki ters indeksleri. SCC + iş kuyruğu, bounded expansion; bütçe aşımı `INCOMPLETE`, rastgele aday kırpma yok.
- Önerilen ölçüm kapısı (benchmark sonrası ayarlanır): tek yeni motorun wall time'ı ≤1.5× eski; peak RSS ≤1.3× eski +256 MiB; gölge birlikte wall time ≤2.5× eski. Warm/cold ayrımı ve disk/snapshot dosya boyutu raporlanır.
- Artımlı mod M3 zorunlu değil: `fileHash → syntactic facts → project/semantic model → closure/score` DAG cache; bir değişiklikte reverse dependency closure invalidation; policy/recipe/symbol graph sürüm değişimi bütün ilgili katmanı invalid eder. Cache hit hiçbir zaman eksik delili geçerli sayamaz.
- `AÇIK SORU:` Gerçek 5.5 GB örnek için dosya sayısı, kaynak oranı, RAM/donanım, referans CI koşulları ve sıcak/soğuk başlangıç değerleri henüz ölçülmedi; sert MiB/saniye SLA bu veriye göre sabitlenecek.

## 8. Riskler, açık sorular ve iş kırılımı

### 8.1 Risk kaydı
| Risk | Ciddiyet | Önleyici kapı |
| --- | --- | --- |
| Kısmi NuGet/Roslyn semantiğinden yanlış terfi | Kritik | Bağımsız kapalı `PACKAGE_RECIPE`, semantic-removal testi |
| Geniş DI mutation veya daraltılmış bilinmeyen scope | Kritik | Scope pozitif kanıt, ikili negatif testler |
| Render/Publish/SP kaynaklı sessiz eksik terminal | Kritik | Zorunlu etki kapanımı, R41 oracle |
| `trace.conf-map/1` / Browser uyum kırılması | Yüksek | v1 projector golden karşılaştırma, ayrı shadow output |
| Kaynak/konfig/SQL/PII sızması | Kritik | Hash+reason-only rapor, canary gizlilik testi, ağ 0 |
| Performans patlaması, cache kaynak karışması | Yüksek | İndeks, limit, snapshot hash, 25 proje benchmark |
| Mevcut pozitif skorun güvenlik düzeltmesinde düşmesi | Yüksek | `SAFETY_DOWNGRADE` + bağımsız oracle + OWNER kararı |
| R1–R41 kural sahipliğinin eksik/çakışmalı olması | Yüksek | Tam manifest, kapsam boşluğu=NO_GO |

### 8.2 Karar gerektiren AÇIK SORULAR
1. **AÇIK SORU —** Fiziksel TABLE zorunluluğuna karşı “SP çağrısı başarılı terminal” ayrı ürün modu olacak mı? Varsayılan: TABLE gerektiren izlerde hayır.
2. **AÇIK SORU —** Tam R1…R41 katalog kaynağı ve R1–R17/R27/R29/R23/R31 ailesinin kesin aidiyeti nedir? İlk işte manifest imzalanacak.
3. **AÇIK SORU —** M1/R41 ve M2/R39/R40 main kabul/merge SHA'ları ile kör oracle baseline hash'i hangisi? Kabulden önce kilitle.
4. **AÇIK SORU —** `proofStatus` v1 JSON'da opsiyonel alan olarak ne zaman expose edilir? Varsayılan: M3'te yalnız ayrı diff ve dahili API.
5. **AÇIK SORU —** Kaynağı olmayan dış servis ve eksik proje (closed-world) ayrımı hangi workspace manifestiyle ispatlanacak? Varsayılan: ispat yoksa `INCOMPLETE`.
6. **AÇIK SORU —** Bitmiş sayılan “pure return” için framework API whitelist'i ve source generator sınırları nedir? Varsayılan: whitelist dışı eksik.
7. **AÇIK SORU —** 25 proje benchmark'ın makine kapasitesi ve süre/RSS SLA'sı nedir? Varsayılan: yukarıdaki göreli hedef, sert dağıtım vaadi yok.

### 8.3 GitHub issue dilimleri (bağımsız, 2–4 iş günü)
| Issue başlığı | Süre | Tam kabul ölçütü |
| --- | ---: | --- |
| `M3-01: R1–R41 manifest ve legacy cap envanteri` | 3g | 41/41 ID, sağlayıcı, neden, tavan, pozitif/negatif tuzak linki; OWNER imzası |
| `M3-02: Snapshot, canonical node/edge ve fact şemaları` | 3g | Tekil SHA kimliği, 100 shuffle byte-eşit, kaynak dosyasına yazma 0 |
| `M3-03: PromotionEngine v1 ve veto/monotonluk` | 4g | 1000+ property seed; çelişki eklenince artış 0; .90 yanlış 0 |
| `M3-04: Effect closure ve dört terminal türü` | 4g | View/Publish/SP/conditional eksik dalı hiçbir koşulda ≥.90 değil |
| `M3-05: trace.conf-map/1 projector ve gölge fark raporu` | 3g | Eski varsayılan JSON/Browser golden 100% aynı; diff ayrık; rollback flag |
| `M3-06: DI kayıt/aktivasyon kanıt sağlayıcısı` | 4g | Key/ctor/Replace/factory/unknown scope negatifleri PASS; tüm tuzaklar |
| `M3-07: HTTP route, Refit, HttpClient sağlayıcısı` | 4g | Origin/CORS/API version/handler/route order pozitif+negatif PASS; 40/40 |
| `M3-08: Razor render kapanımı ve component sağlayıcısı` | 4g | Layout=null, nested partial, 2 component ve dynamic View fail-closed |
| `M3-09: EF, Dapper, ADO, SP veri sağlayıcısı` | 4g | 2 schema, dynamic SQL, SP gövdesiz sonuç güvenli; önceki doğru yol korunur |
| `M3-10: UI/JS ve semantik/tarif kanıt sağlayıcıları` | 4g | Handler/selector/fetch-jQuery, gölgeleme, semantic-removal matrisi PASS |
| `M3-11: 25 proje performans + incremental prototip kararı` | 3g | RSS, time, graph size raporu; bütçe aşımı INCOMPLETE; ağ/restore 0 |
| `M3-12: Shadow gates, bağımsız audit ve flip/rollback runbook` | 4g | Tuzak tamamı PASS, ikiz 40/40, gelişim ≥ eski, highWrong=highMissing=0; OWNER GO |

- Bağımsız teslim: her issue ayrı `arch/*` çalışma dalı/raporu, ürün değişikliği yokken yalnız tasarım/fixture teslimi olabilir; birleşme kapısı zorunlu. Kör oracle kodlayıcıya açılmaz; lider koşar, agy bağımsız denetler.
- Sıra ve sorumluluk: M3-01→05 temel kapısı, sonra M3-06→10 aileler kademeli; M3-11,12 son entegrasyon. Tahmini toplam 44 iş-günü; entegrasyon/audit eklenince takvim **8–10 hafta** varsayılır, garanti değildir.
- Kesin geçiş ilkesi: **AI is not evidence. Wrong high = 0. Missing high = 0. Same snapshot + same policy = same result.**
## Ek A — OWNER onaylı değişiklikler (2026-10-24)

OWNER RFC-001i aşağıdaki lider değişiklikleriyle onayladı (PR #17 yorumu). Bu ek, belgenin önceki bölümleriyle çelişirse geçerli olandır.

1. **LegacyFactAdapter önce:** M3-05ten önce eski mapperların halka/gerekçe çıktısını `GraphFact`e çeviren adaptör yazılır; gölge mod ilk günden eşit çıktı verir, aileler sonra tek tek gerçek sağlayıcıyla değiştirilir.
2. **wrongConfirmed:** M1/R41c ile `confirmed` ve `wrongConfirmed` = `null`, `wrongEvaluation: NOT_EVALUATED`. §5.2 buna göre okunur.
3. **Paralellik:** M3-01..05 sıralı; M3-06..10 aileleri paralel dallarda, entegrasyon dalında her birleşmede tam kapı. Hedef 5–7 hafta.
4. **Ölçüm:** mevcut bağımsız puanlayıcı ve karar verilebilir vaka metriği aynen; puanlayıcıya `missingHigh` sayacı ayrı issue ile eklenir.
5. **Aile sırası (banka önceliği):** DI → rota/Refit → veri (EF) → Razor/bileşen → UI/JS → semantik/tarif.

**Açık soru kararları:** (1) `STORED_PROCEDURE_BOUNDARY` kabul edilen terminal, tavan ≤0.92, panelde "SP sınırı"; (2) manifest M3-01de çıkarılır, R1–R17 legacy-only işaretlenebilir; (3) taban = M2 kapanışındaki v1.3 etiketi; (4) proofStatus M3te yalnız dahili/gölge; (5) çalışma alanı = taranan repo kökleri, repo içi API önekiyle örtüşen yol dış servis değildir; (6) saf dönüş beyaz listesi Json/Ok/Content/View + literal/parametre/DTO; (7) mutlak performans SLAsı ikiz ve 25 projelik benzetim ölçümünden sonra.

**Kod başlangıcı:** M2 kapanıp v1.3 etiketlenene kadar M3 ürün kodu yazılmaz.
