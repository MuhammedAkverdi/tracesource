# `@trace/polyglot-beta`

Polyglot Beta orchestration and aggregate verification layer for the TRACE Developer Traceability Platform.

## Scope & Architectural Principles

`@trace/polyglot-beta` provides deterministic, fail-closed multi-language static analysis orchestration for supported production language adapters in the TRACE Multi-Language Ecosystem:

- `javascript` (`trace.javascript-adapter`, `trace.javascript-semantic-verifier`)
- `typescript` (`trace.typescript-adapter`, `trace.typescript-semantic-verifier`)
- `csharp` (`trace.csharp-adapter`, `trace.csharp-semantic-verifier`)
- `kotlin` (`trace.kotlin-adapter`, `trace.kotlin-semantic-verifier`)

### Invariants & Separation of Powers

1. **WRONG CONFIRMED = 0**: Incorrect or unverified relationships are never promoted to `CONFIRMED`.
2. **Deterministic Aggregation**: Analysis results from individual language adapters are preserved as language-scoped child results and combined into a canonically sorted, byte-identical aggregate manifest with SHA-256 verification.
3. **No Cross-Language Relation Synthesis**: In Polyglot Beta, language boundaries remain strictly isolated. No cross-language edge (`calls`, `contains`, `references`, etc.) can be formed or confirmed. Any cross-language reference fails closed.
4. **Input Order Invariance**: The order in which analysis targets are supplied has zero effect on the aggregate manifest bytes or checksum.
5. **Deep Verification**: Verifying the aggregate reruns each exact production adapter/verifier pair through TRACE-026 SDK on the canonical target source universe, requires entire canonical child equality, and independently revalidates child semantics. Recorded hashes alone cannot establish completeness or truth.
6. **Strict Privacy**: Aggregate manifests reject full source bodies, meaningful normalized contiguous source fragments of at least 64 characters, credentials, standard GitHub-token shapes, and absolute host/user paths. Attacker-controlled errors are generic.
7. **Existing Configuration Only**: JS/TS/C# target configuration is null; Kotlin allows only existing classpath/jvmTarget inputs with exact file/sha256 JAR entries. Empty input objects normalize to null; empty output objects and unknown keys reject. JS/TS correction authority is exactly 1.0.5 after the failed v5 audit findings (001-004). Previous 1.0.4/1.0.3/1.0.2/1.0.1/1.0.0 adapter/verifier claims reject with repaired hashes; historical V1 (9), V2 (8), V3 (1), V4 (1), V5 (4) failed audit counts and SDK format are unchanged.

---

## Technical Highlights & Plain Turkish Explanations (Teknik Açıklamalar)

1. **Çok Dilli Ayrık Otorite (Polyglot Separation of Powers)**:
   - *Teknik Anlamı*: Her dilin analizi ve semantik doğrulaması kendi bağımsız adaptör ve doğrulayıcı çifti üzerinden (TRACE-026 SDK kurallarına göre) bağımsız olarak çalışır. Orkestratör bu sonuçları dil bazında izole tutar ve deterministik bir üst bildirge (manifest) altında birleştirir.
   - *Sonuç*: Diller birbirinin sınırlarını ihlal edemez, `WRONG CONFIRMED = 0` garantisi korunur.

2. **Diller Arası İlişki Yasağı (No Cross-Language Edges in Beta)**:
   - *Teknik Anlamı*: TRACE-030 kapsamında bir dilden diğerine doğrudan çağrı (`calls`) veya sahiplik (`contains`) ilişkisi üretilemez; bu tür ilişkiler TRACE-031 (OpenAPI / Cross-Language Contracts) aşamasına aittir. İzinsiz veya sahte çapraz ilişkiler doğrudan hata (`ERR_POLYGLOT_CROSS_LANGUAGE_EDGE`) üretir.

3. **Giriş Sırasından Bağımsızlık (Input Order Invariance)**:
   - *Teknik Anlamı*: Analiz edilecek dillerin hangi sırada verildiği (örneğin önce Kotlin sonra JavaScript ya da tam tersi) nihai çıktıyı ve SHA-256 özetini hiçbir şekilde değiştirmez. Çıktı her zaman alfabetik olarak sıralanmış kanonik biçimdedir.
