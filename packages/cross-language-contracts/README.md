# `@trace/cross-language-contracts`

Deterministic, fail-closed cross-language OpenAPI contract orchestrator for the TRACE Developer Traceability Platform.

## Scope & Architectural Principles

`@trace/cross-language-contracts` implements the canonical milestone **TRACE-031: Cross-Language / OpenAPI Contracts**. It builds directly on top of the locked **TRACE-030 Polyglot Beta** foundation.

In TRACE-030, each supported language (JavaScript, TypeScript, C#, Kotlin) is analyzed independently through the TRACE-026 Language Adapter SDK, with cross-language relationships strictly forbidden in individual child results.

`@trace/cross-language-contracts` provides the contract layer that deterministically connects independently verified language elements across language boundaries **only when backed by explicit, verified OpenAPI specifications** in the repository.

### Core Invariants

1. **WRONG CONFIRMED = 0**: Incorrect or unverified relationships are never promoted to `CONFIRMED`. AI models, heuristics, similarity scoring, or name resemblances cannot mint a confirmed edge.
2. **Layered Trust Boundary**: TRACE-031 does not alter or weaken language adapter SDK verification, compiler proofs, or single-language source-universe ownership. Child results remain single-language and independently verified.
3. **OpenAPI as Explicit Contract Evidence**: A cross-language link is confirmed if and only if:
   - The OpenAPI contract specification exists in the repository with verified clean Git provenance and SHA-256 digest.
   - The contract explicitly declares the exact HTTP method and route path (`GET /api/v1/customers`).
   - The provider endpoint is independently confirmed by its language verifier (e.g. C# ASP.NET Core or TypeScript NestJS).
   - A confirmed callable has an independently verified `calls` relation targeting the exact confirmed endpoint. An endpoint alone or role/client/HTTP-target metadata is insufficient.
   - There is no provider ambiguity in the repository (exactly one provider implements the contract operation).
4. **Fail Closed**: Any ambiguous provider, undeclared endpoint, missing contract, corrupted checksum, or conflicting contract fails closed (`ERR_CONTRACT_AMBIGUOUS_PROVIDER`, `ERR_CONTRACT_UNDECLARED_ENDPOINT`, etc.).
5. **Input Order Invariance**: The order in which analysis targets or contract specifications are passed does not alter the manifest bytes or aggregate SHA-256 checksum.
6. **Strict Privacy**: Contract manifests reject full source bodies, meaningful contiguous source fragments, credentials, tokens, and absolute host/user paths.

---

## Technical Highlights & Plain Turkish Explanations (Teknik Açıklamalar)

1. **Açık Sözleşme Tabanlı Diller Arası Bağlama (OpenAPI Contract Binding)**:
   - *Teknik Anlamı*: TRACE mimarisinde diller arası ilişkiler tahmine (heuristic) veya benzerlik puanlarına (similarity score) dayandırılamaz. Bir TypeScript istemcisinin bir C# ASP.NET uç noktasını çağırdığını kanıtlamak için, repoda doğrulanmış bir OpenAPI (Swagger) sözleşme dosyasının (`openapi.json`) bulunması ve bu uç noktanın (`GET /api/v1/customers`) sözleşmede açıkça tanımlanmış olması şarttır.
   - *Sonuç*: Sözleşmede yer almayan veya belirsiz olan hiçbir çağrı `CONFIRMED` yapılamaz; `WRONG CONFIRMED = 0` garantisi korunur.

2. **Tekil Sağlayıcı Güvencesi (Single Provider Guarantee & Ambiguity Rejection)**:
   - *Teknik Anlamı*: Eğer repoda aynı OpenAPI operasyonunu sağladığını iddia eden birden fazla uç nokta (örneğin iki farklı C# denetleyicisi) varsa, sistem bunu tahminle çözmeye çalışmaz, doğrudan fail-closed çalışarak işlemi durdurur (`ERR_CONTRACT_AMBIGUOUS_PROVIDER`).

3. **Girdi Sırasından Bağımsız Determinizm (Input Order Invariance)**:
   - *Teknik Anlamı*: Hedef diller veya sözleşmeler hangi sırada verilirse verilsin, orkestratör bunları kanonik olarak sıralar. Çıktı bit seviyesinde tamamen aynı kalır ve `aggregateSha256` doğrulaması deterministiktir.

Supplied `polyglotResult` is always snapshotted and deep-verified through TRACE-030 before stitching. The independent verifier reconstructs the entire derived graph through the same pure derivation routine and compares canonical payloads; recomputing the aggregate hash does not authorize changed evidence.

Current production adapters do not prove HTTP client consumption, so unsupported consumption yields no confirmed cross-language edge. Nonempty bridge fixtures use dedicated contract verification authorities to verify the existing explicit relation model.

Contract syntax normalization is separate from code endpoint identity. Verified source routes bind literally to the parsed contract identity; source duplicate/trailing/leading slash spellings are never rewritten to infer equivalence. JSON contracts reject duplicate decoded member names before information loss, and require exactly one supported full-string version declaration. TRACE-031 errors do not reflect caller keys/values or native parser messages; host privacy also rejects filesystem file: URIs in values and keys while preserving HTTP/HTTPS signatures.

Filesystem URI detection applies at URI token starts, delimited by whitespace, quoting, grouping or assignment. Slash and colon stay within a token: `/qa/file:read`, `GET:/qa/file:read` and HTTP/HTTPS paths remain accepted, while `file:relative/private`, `(file:///var/private)` and `value=file://host/share/private` reject. Contract raw bytes, produced manifests and independent verification share this classifier.
