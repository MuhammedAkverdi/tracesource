# CONF-EFMODEL A uygulama raporu

Tarih: 2026-10-15. Dal: `feat/conf-efmodel`.
Başlangıç commit'i: `d9cf75a77d98640db1fff8a001204a5200020f1e`.
Verdict: **A modül uygulaması ve kaynak testleri PASS**.
Bağımsız B audit'i, OWNER kabulü veya final sertifikasyon iddiası yoktur.

## Teslim

- Tek fonksiyon: `scripts/conf-efmodel/index.mjs` → `buildEfModel(sources, options)`.
- Roslyn analizörü: `scripts/conf-efmodel/EfModelAnalyzer.cs`.
- Entegrasyon sözleşmesi: `.trace/conf-efmodel-contract.md`.
- Testler: `scripts/conf-efmodel/tests/`; çalıştırıcılar `verify.ps1` ve
  `regression.ps1`.
- İkiz kaynak okuyucu/örnek: `twin-source.mjs`, `example.mjs`,
  `example-output.json`.

Mevcut `ConfidenceSemantics.cs` proje/reference çözümü, doğrulanan tek bir çıkış
hook'u üzerinden kullanılır. Paylaşılan üretici kodunda değişiklik yoktur.
Kaynak C# kodu Roslyn ile analiz edilir; müşteri kodu, constructor, initializer,
design-time factory veya DbContext modeli çalıştırılmaz. Ağ/DB bağlantısı,
NuGet restore veya müşteri MSBuild yürütmesi eklenmemiştir.

Kaynak modeli DbContext/BaseDbContext kalıtımını, DbSet/Set<T>, uygulanmış
IEntityTypeConfiguration, OnModelCreating/base çağrısını, ToTable/attribute,
schema, TPH/TPT ve owned adaylarını kapsar. Reflection configuration keşfi,
custom HasTable/helper ve naming convention adayları düşük güvende kalır.
CRUD; DbSet/context Add/Update/Remove, LINQ, ham SQL tablo adayları, tracked
mutation ve SaveChanges kapsam belirsizliğini ayrı gösterir. TPT ve owned
ilişkili tablo adayları korunur. Metot kimlikleri overload parametre tipleri ve
kaynak offset'i taşır; snapshot kaynak/DLL/analizör hash'leri içerir.

## Gate sonuçları

Bütün derleme/test/ikiz komutları makine genelindeki `gate-run.mjs` kuyruğunda
çalıştırıldı. Çıktılar dosyaya yönlendirilip yalnız özetleri okundu.

- `conf-efmodel-validation`: `verify.ps1`, **28/28 PASS, fail=0, skipped=0,
  exit=0**, `duration_ms=25408.9059`.
  Kanıt: `.trace/conf-efmodel/unit.log`.
- `conf-efmodel-regression`: `regression.ps1`, **224/224 PASS, fail=0,
  skipped=0, exit=0**, `duration_ms=159830.413`.
  Kanıt: `.trace/conf-efmodel/regression.log`.
  Kapsam: `conf-map.test.mjs`, `conf-map-metadata.test.mjs`,
  `conf-map-semantics.test.mjs`, C# adapter ve compiler-reference-path testleri.
- `conf-efmodel-example-delivery`: `example.mjs`, **exit=0**.
  Dört proje `AVAILABLE`, toplam Roslyn error **0**; context **2**, mapping **5**,
  metot **17**, CRUD etki **28**.
- JS sözdizimi kontrolleri ve `git diff --cached --check`: **exit=0**.

Toplam **252/252** test PASS. Sentetik pozitif/negatif fixture gerçek yerel EF
9.0.9 metadata'sıyla bağlanır. Ek ikiz testi sadece `src` ve `src-external`
kaynaklarıyla beş mapping'i, kalıtımı, repository READ/INSERT/UPDATE etkilerini,
transferin bütün çoklu tablo adaylarını ve veri sızıntısı sınırını doğrular.
GT ve corpus beklenen sonuçları okunmamış veya oracle olarak kullanılmamıştır.

Negatif testler; kullanılmayan configuration, literal/model çatışması, koşullu
model/configuration, eksik referans, bozuk proje, belirsiz DbContext, custom
helper/convention, reflection predicate, dinamik/procedure SQL, context'siz
DbSet, Local/Attach ve ertelenmiş lambda durumlarını kapsar. Müşteri module
initializer'ındaki dosya yazma yan etkisinin gerçekleşmediği de test edilir.

## Kanıt sınıflandırması ve kilit sayılar

**PROVEN:** Test exit/count sonuçları, kaynak ilişkileri ve sabit snapshot
hash'leri. İkiz çıktısında mapping **5 RESOLVED**; metotlar **11 RESOLVED /
6 UNVERIFIED**; etkiler **15 RESOLVED / 13 UNVERIFIED**.

**OBSERVED:** Statik tablo/CRUD adayları; özellikle raw SQL, tracker mutation,
owned/TPT ve özel model yapılandırmaları. RESOLVED bir kaynak bağı, çalışan
uygulamadaki DB olayına veya gerçek tablonun varlığına kanıt oluşturmaz.

**HYPOTHESIS:** OWNER'ın veri katmanı doğruluğunun >=%90'a ulaşması. Puanlayıcı
ve GT kullanılmadığından bu yüzde ölçülmemiştir.

**WRONG CONFIRMED = 0**: Modül hiçbir `CONFIRMED` sonucu üretmez; negatif ve
gizlilik testleri bu sınırı denetler. Bu sayı bağımsız accuracy skoru değildir.
Çoklu tablo/belirsizlikte bütün adaylar korunur ve güven en çok `.45` olur.
SaveChanges tek başına tablo veya başarılı yazma kanıtı oluşturmaz.

## Örnek snapshot SHA-256

- Sources: `711b765a3c6a31f2fb7585ceb91c776cd0140b107b7ea0fc04f2e6fcbd5cc269`
- Binaries: `54761345f9c668ca63b6cdc4366597653039dbfb05410f5d542a6179a7513acc`
- Shared semantic host: `9f632ca9761f4f0cbba4d0f0b3efbef41731144326e07848d1fceb0e4eaa2112`
- Analyzer: `2f2565764d14f4543fbeec9a0fc6984e959f40887b9a9d043777a29e92e26968`
- `example-output.json`: `91f107db709dd10e4acf67f826e8c0bebbc2432b90c2267339cf21297c955c41`
- SDK: `9.0.318`; framework: `net9.0`.

## Açık aşamalar ve sınırlar

1. conf-map entegrasyonunu ana üretici ekibi yapacaktır. Bu modül üretim zincirine
   bağlanmamış ve puanlayıcı değiştirilmemiştir.
2. Bağımsız B audit'i ve OWNER kabulü yapılmadı; ACCEPTED/FROZEN yazılmadı.
   Canonical Full/final sertifikasyon çalıştırılmadı. Paylaşılan üretici
   semantiği değiştirilmeden, izole modül için geniş regresyon çalıştırıldı.
3. Opsiyonel assembly → runtime IModel yolu uygulanmadı;
   `EF_MODEL_EXECUTION_DISABLED` ile reddedilir. Kaynak/runtime model çatışma
   karşılaştırması bu sürümde yoktur. Yalnız izolasyon/süre sınırı eklemek,
   constructor'ın ağ/DB yan etkisini önlediğini kanıtlamaz.
4. Provider default schema uydurulmaz (`null`). Dinamik model, reflection,
   custom convention, karmaşık SQL/procedure/CTE ve önceki tracker çağrıları
   tam modellenmez; hata/düşük güven durumu korunur. Statik CRUD niyeti runtime
   SQL veya başarılı persistence sonucu değildir.
5. Görev brifinin özel sınırı gereği `kesin_bilgiler/` güncellenmedi. Müşteri
   kaynakları, `tools/conf-score`, GT ve mevcut diğer çalışmalar değiştirilmedi.
   Push/amend/reset/clean yapılmadı.
