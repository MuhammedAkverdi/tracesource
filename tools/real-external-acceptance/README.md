# TRACE-032.1 real external acceptance

Local acceptance infrastructure for an explicitly declared source subset. It
uses the locked TypeScript SDK adapter/verifier, the existing Java indexer and
Java-to-IR bridge, and TRACE-032's clean Git/committed-byte repository reader.
It does not issue the four-language TRACE-032 certificate, introduce a Java SDK
adapter, discover Gradle dependencies, or certify an entire application.

Supply a JSON manifest outside the external source tree:

```json
{
  "expectedHead": "<EXACT_EXTERNAL_COMMIT>",
  "expectedOrigin": "<EXPECTED_ORIGIN_URL>",
  "expectedBranch": "<EXPECTED_BRANCH>",
  "javaBackendRoot": "<RELATIVE_BACKEND_ROOT>",
  "typescriptFiles": ["<RELATIVE_TYPESCRIPT_SOURCE>"]
}
```

Precreate an output directory outside the external repository. From the TRACE
worktree, using already available Node/JDK/TypeScript dependencies:

```powershell
node tools/real-external-acceptance/runner.mjs <EXTERNAL_ROOT> <MANIFEST_JSON> <OUTPUT_DIRECTORY>
```

Optional `java` and `javac` manifest entries select existing local executables.
No dependency installation, build of the external application, or network
operation occurs. Only TRACE's four existing Java indexer runtime sources are
compiled into the output directory. Java parsing/analyzing uses `-proc:none`
and never invokes compiler generation against external sources. All Java files
under the specified backend's `src/main/java` are explicit authority inputs;
the physical Java file universe must exactly match tracked ordinary blobs before
and after analysis, preventing ignored/untracked dependency substitution.
Unresolved compilation rejects. Java source bytes must literally equal the
committed blobs. The locked reader also supports legitimate Git EOL checkout
for TypeScript, while analysis hashes canonical committed bytes.

The runner checks external root containment, expected origin/branch/HEAD, real
history, clean Git before/after, tracked ordinary blobs, containment and hashes.
It runs both language paths twice, deep-verifies TypeScript receipts and IR,
and validates Java declaration relationships against reproduced compiler records.
Java call/persistence relationships reject this bounded slice. No cross-language
edge is created. Root and execution paths remain ephemeral. The portable report
contains relative paths, Git identities, hashes and existing verified evidence;
its authority excludes timestamps and execution-directory names. The Java
bridge's type nodes use method source anchors, as defined by the locked bridge;
node counts are evidence instances, not distinct classes.

Git `safe.directory` is scoped to the process and exact provided root; no
global configuration changes. `GIT_OPTIONAL_LOCKS=0` suppresses index refreshes.
The imported runner temporarily changes its process environment and must run
serially in a dedicated CLI/test process. Git and the installed local toolchains
remain trusted execution authorities. This is reconstruction, not signing or
independent release certification. `report.json` is created exclusively; a
previous file is never overwritten. A rejected rerun does not validate any
previous report: use a fresh output directory and require native exit 0.

Unit controls are in the canonical test plan. Real checks require explicit
runtime inputs and deliberately have no fixture/default external repository:

```powershell
node --test tests/real-external-acceptance/runner.test.js
$env:TRACE_REAL_EXTERNAL_ROOT='<EXTERNAL_ROOT>'
$env:TRACE_REAL_EXTERNAL_MANIFEST='<MANIFEST_JSON>'
$env:TRACE_REAL_EXTERNAL_REPORT='<SUCCESS_REPORT_JSON>'
$env:TRACE_REAL_EXTERNAL_OUTPUT='<OWNED_OUTPUT_DIRECTORY>'
node --test tools/real-external-acceptance/check-real.mjs
```

`check-real.mjs` reconstructs the entire report and checks every confirmed IR
item. Its dirty test copies only the Git index to owned output and removes one
tracked entry from that alternate index. It verifies the real index bytes and
real status are unchanged. The untracked negative presents `.git/HEAD` as source
authority; it cannot pass `ls-tree` and its bytes are never used as evidence.
The callback negative is specific to Conductor's real `array.ts` helper, while
the acceptance runner itself contains no Conductor filename or commit constant.

Only an original real-repository success run plus real reconstruction/negative
checks can establish TRACE-032.1 evidence. Unit data, owned indexes and cached
dependencies are never success source authority. Later independent audit,
operator/package, cold-start and full adversarial gates remain separate.
