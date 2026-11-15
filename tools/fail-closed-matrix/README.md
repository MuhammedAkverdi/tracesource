# TRACE-032.5 Real-World Fail-Closed Matrix

## Purpose

Prove that the real external-repository evidence path (Conductor checkout) fails closed under controlled, realistic failure modes without ever promoting unverified or ambiguous relations to `CONFIRMED`.

Core Invariant: `WRONG CONFIRMED = 0`.

## Canonical Fail-Closed Cases

The harness executes 11 canonical failure cases:

1. **DIRTY_GIT**: Controlled untracked file in disposable external repository clone rejects with `TRACE_STOPPED / EXTERNAL_TREE_DIRTY`, exit 1.
2. **CHANGED_SOURCE_STALE_ARTIFACT**: Modifying tracked source bytes while retaining old committed Git authority rejects with `TRACE_STOPPED / EXTERNAL_TREE_DIRTY`, exit 1.
3. **MISSING_MANIFEST**: Missing required manifest `trusted-release.json` rejects with `TRACE_STOPPED / OPERATOR_ACCEPTANCE_REJECTED`, exit 1.
4. **CHECKSUM_TAMPER**: Tampered artifact SHA-256 rejects with `TRACE_STOPPED / PACKAGED_ARTIFACT_HASH_MISMATCH`, exit 1.
5. **AMBIGUOUS_ENDPOINT_OR_CALL_TARGET**: Colliding trace IDs or duplicate OpenAPI endpoints fail closed with `TRACE_STOPPED / ERR_CONTRACT_SYNTAX_INVALID`, exit 1, never choosing an arbitrary candidate.
6. **UNSUPPORTED_DYNAMIC_REFLECTION**: Dynamic runtime callbacks and unverified props fail closed to `UNVERIFIED` boundary with 0 confirmed edges.
7. **MALFORMED_OPENAPI**: Malformed JSON or invalid syntax in OpenAPI contracts rejects with `TRACE_STOPPED / ERR_CONTRACT_SYNTAX_INVALID`.
8. **CONFLICTING_LANGUAGE_EVIDENCE**: Conflicting endpoint providers across multiple language adapters fail closed with `TRACE_STOPPED / ERR_CONTRACT_AMBIGUOUS_PROVIDER`.
9. **MISSING_COMPILER_OR_RUNTIME**: Hidden required compiler (`javac`) rejects with `TRACE_STOPPED / RUNTIME_JAVAC_UNAVAILABLE`, exit 1.
10. **RENAMED_OR_MOVED_SOURCE**: Renaming or deleting tracked source file rejects with `TRACE_STOPPED / EXTERNAL_TREE_DIRTY` or `SOURCE_PATH_INVALID`, exit 1.
11. **UNICODE_AND_SPACE_PATHS**: Illegal path traversal containing Turkish Unicode (`İ`) and spaces rejects with `TRACE_STOPPED / RELATIVE_PATH_REQUIRED`, exit 1.

## Execution

Run under Linux network namespace denial (`unshare --user --map-root-user --net`):

```sh
unshare --user --map-root-user --net node tools/fail-closed-matrix/check-real.mjs \
  <CONDUCTOR_ROOT> <TYPESCRIPT_ROOT> docs/acceptance/TRACE-0325-FAIL-CLOSED.json
```

## Guarantees

- **Zero Network**: Outbound network connections are blocked (`NETWORK_DENIAL=PASS`).
- **Pristine External Repository**: Conductor repository is cloned/accessed in disposable temporary directories for mutating cases; original checkout remains 100% clean and untouched.
- **Privacy**: No `/tmp/`, `C:\Users\`, usernames, tokens, cookies, passwords, or credentials in portable output.
