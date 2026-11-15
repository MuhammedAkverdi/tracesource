# TRACE Kotlin/JVM adapter

TRACE-029A first review slice. Local Kotlin 2.4.20 K2/FIR analysis and a separately
registered semantic verifier reuse the locked TRACE-026 SDK and TRACE-025 IR.
No new IR kinds, validators, framework semantics or runtime hooks are introduced.

```js
import { createKotlinAdapter, createKotlinVerifier } from '@trace/kotlin-jvm-adapter';

const tools = { kotlinHome: '/tools/kotlinc', javaHome: '/tools/jdk-21' };
const adapter = createKotlinAdapter(tools);
const verifier = createKotlinVerifier(tools);
// Register each through the existing SDK registries, selecting their exact IDs.
// createLanguageAnalysisContext configuration:
const configuration = {
  sourceFiles: ['src/Main.kt'],
  jvmTarget: '21',
  classpath: [] // Each additional JAR: { file: 'lib/input.jar', sha256: '<64 hex>' }
};
```

Tool paths are host configuration and are never persisted. No discovery, downloads,
Gradle invocation, plugins or compiler binary override is supported. The source list
is the complete supported Kotlin-owned universe for one compiler invocation. Unknown
configuration keys are rejected. JVM targets: `1.8`, `11`, `17`, `21`; the engine
itself requires JDK 21. Only UTF-8 `.kt` files and explicit SHA-256-bound `.jar`
classpath inputs are supported. The compiler's exact local stdlib is an explicit
classpath entry. Classpath ordering is canonical by repository-relative file path.

The SDK host must establish the real clean consumer Git SHA and implement a
filesystem-contained, symlink-safe read-only reader that returns the committed
source bytes. An injected `git.isClean` assertion does not itself inspect Git;
this is the existing SDK host responsibility, not Kotlin compiler evidence.

Source-backed `module`, `type`, `callable`, `member`, direct `contains` and static
`calls` claims carry exact file, one-based line, zero-based UTF-16 column, source
SHA-256 and Git SHA. Offset metadata uses original-source UTF-16 start/end offsets.
K2 normalizes CRLF/CR input to LF. An exact full compiler-tree text equality check
binds that normalization to the original source; a deterministic boundary map
converts compiler offsets and calculates original-source line/column. Missing or
mismatching compiler source text rejects analysis. Hashes remain over original bytes.
Declaration identities include exact source offsets to distinguish overloads and
local declarations. FIR resolved symbol object identity, never a symbol-name match,
establishes call targets within the same frontend output.

Unsupported FIR declarations and anonymous function expressions are containment
barriers. Exact supported declarations beneath them remain standalone source nodes;
no direct `contains` crosses the barrier. Such nodes may own their directly
represented children. No parent is inferred or required.

For safe calls, only the compiler's direct `FirSafeCallExpression.selector` may use
the enclosing real safe-call source anchor. This does not authorize other synthetic
call nodes. Endpoint identities and exact offsets/coordinates remain verifier-bound.

The verifier independently compiles all inputs and compares the complete claim,
including exact endpoints, callsite evidence and offset/input metadata. Its private
in-memory cache is keyed by all input content hashes; every decision re-reads all
source, JAR and toolchain bytes. Adapter assertions never populate that cache.
SDK-created receipts bind compiler version/target and digests of compiler runtime,
JDK, engine source, ordered classpath and complete source universe. Analysis metadata
provides the corresponding file/hash inventory; receipts provide independent authority.

Compiler errors, unresolved/ambiguous inputs, corrupt JARs, duplicate classes or
paths/content, and hidden manifest classpaths reject analysis with a bounded error
code. No partial confirmed graph is returned for a broken compilation. Multi-release
class overlays are rejected (module descriptors are ignored). Every ZIP entry is
validated for duplicate names, size and CRC, including unused resources. Ambient
`JAVA_TOOL_OPTIONS`, `JDK_JAVA_OPTIONS` and `_JAVA_OPTIONS` are rejected without
recording their values. Calls to Java/library,
generated/inherited wrapper symbols, constructors, lambdas/function values and
initializer-owned calls are omitted. `calls` denotes the statically resolved source
declaration, not an observed invocation or a concrete virtual-dispatch target.

Spring, Ktor, endpoints, routing, DI, persistence, Gradle discovery/custom source sets,
Android, Multiplatform, cross-language chains and JVM runtime identity correlation
are intentionally unsupported in this slice.

Only engine source is shipped. Engine JARs are built in ignored `node_modules/.cache`
with content-bound build identities and in-process artifact hash receipts; existing
unreceipted/tampered artifacts are rebuilt. Consumer sources/JARs are temporarily
staged there and removed in `finally`. Compiler diagnostic bodies and source text
never appear in semantic output or evidence. Execution is local and offline.

Test prerequisites: explicitly set `TRACE_KOTLIN_HOME` to the local Kotlin 2.4.20
compiler distribution and `TRACE_KOTLIN_JAVA_HOME` to the local JDK 21 home. Missing
variables fail immediately with a deterministic prerequisite message. Tests perform
no toolchain discovery or downloads. Production factories still require host-owned
`kotlinHome`/`javaHome` options.

Focused command (with both variables set):
`node --test tests/kotlin-jvm-adapter/kotlin-jvm-adapter.test.js`.
The canonical test manifest registers this suite in Core/Full; Full is deferred
until owner review. No candidate commit or independent audit lock exists yet.
