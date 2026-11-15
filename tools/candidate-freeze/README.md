# TRACE-032.6 — Pilot Candidate Freeze

## Purpose

Freeze one exact TRACE real-system closure candidate so that TRACE-032.7 can independently audit a stable, immutable subject.

The candidate has an exact cryptographic identity. No later implementation change may silently remain part of the same candidate.

Core Invariant: `WRONG CONFIRMED = 0`.

---

## Candidate Identity & Bound Authority Fields

The freeze binds the candidate to all authority-relevant inputs:

1. **TRACE Candidate Git Identity**:
   - Commit: `e5ac15e101e8e5a33b3ee2548990471c4b33d33c`
   - Tree: `6461f4a01b654a1abd34e55ab9fa1c76f0129198`
   - Branch: `trace/032x-real-system-closure`

2. **External Conductor Git Identity**:
   - Commit: `24ac3cb4db112a3bcd70d6eef6eaf3dc91f70a77`
   - Tree: `b74ae7a0201d10b76349215dc477aef302de2572`
   - Branch: `main`
   - Origin: `https://github.com/conductor-oss/conductor.git`
   - History count: 6041 commits
   - Status: Clean

3. **Packaged Release Artifact Hashes**:
   - `evidence-model@1.0.0`: `evidence-model-1.0.0.tgz` (`135fc8734e6855eb438d169e094da83660a25230d903101183a6f9851e06e1d5`)
   - `@trace/frontend-instrumenter@1.0.0`: `trace-frontend-instrumenter-1.0.0.tgz` (`cb91ee1396744a5d5e78115bebfed5a29be78bef27f93c609662339554193415`)
   - `dev.trace:java-indexer:1.0.0`: `java-indexer-1.0.0.jar` (`c7745594f488270c144567ff48db8346d544cc6ee382a7690779912dd7bf04d1`)
   - `typescript@5.9.3`: `typescript-5.9.3.tgz` (`532f4e91bd9f085adeed88cf61fe5304f90c42e6f97d1aab6f3c942e6de2d420`)

4. **TypeScript Pinned Cryptographic Authority**:
   - Version: `5.9.3`
   - lib SHA-256: `3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675`
   - package content SHA-256: `df9d39a25d3473078d27b3c45f13929a97495746f3b2dfd6404563f101471afc`

5. **Acceptance Evidence Envelopes**:
   - TRACE-032.1: `docs/acceptance/TRACE-0321-CONDUCTOR.json` (gitBlob: `0b551db10ed38f7744c969eb0b54d5e07b3be6df`)
   - TRACE-032.2: `docs/acceptance/TRACE-0322-OPERATOR.json` (gitBlob: `b087aaf1b10e50afa815b58f0111ecc3fb295437`)
   - TRACE-032.3: `docs/acceptance/TRACE-0323-ZERO-NETWORK.json` (gitBlob: `a3a032e864d2776bbdca0023a4328783cf502d8b`)
   - TRACE-032.4: `docs/acceptance/TRACE-0324-COLD-START.json` (gitBlob: `f2c84e82e2d9ab3a10b19616c5e18bd2d1666128`)
   - TRACE-032.5: `docs/acceptance/TRACE-0325-FAIL-CLOSED.json` (gitBlob: `db0edc0092574be3d34c7869bbd20b30985a9fa5`)

6. **Canonical Document Identities**:
   - `AGENTS.md` (gitBlob: `1d7e51d85e19957b30877122953c46ccb69fdb69`)
   - `docs/HANDOFF.md` (gitBlob: `6ab4f1ecf81bdd83418e3e9a3d013bf66cb5279a`)
   - `docs/PROJECT_STATE.md` (gitBlob: `4bdea2d7b93c27facd428eeeee4f07532a9c51fe`)
   - `docs/TRACE-000-100-CANONICAL.md` (gitBlob: `0adaa4b88b27295ba07f88cf3b01687ddc127a22`)
   - `docs/TRACE-0321-REAL-EXTERNAL-ACCEPTANCE.md` (gitBlob: `8cc1a5ceb1fa40efc4a65bd31263645bfed537c2`)
   - `docs/TRACE-0322-REAL-OPERATOR-INDEPENDENCE.md` (gitBlob: `4ea6654c0c23be744d178130657ed77e0da3ec84`)
   - `docs/TRACE-0323-ZERO-NETWORK-GATE.md` (gitBlob: `2c98f1b1c5703c8af2265ecaff326b3cc2ba3c47`)
   - `docs/TRACE-0324-COLD-START.md` (gitBlob: `39fb1137081c38c61a3aab363fb88103632638fa`)
   - `docs/TRACE-0325-FAIL-CLOSED-MATRIX.md` (gitBlob: `68ca1b89e32a7d7aebd90f6b6e89db50b960805b`)

7. **Boundaries**:
   - `Explicit source subset; no Gradle build graph, Java call/persistence or cross-language/HTTP closure.` -> `TRACE_STOPPED`
   - `TSX source mapping only; application runtime, callbacks and imported React/MUI semantics not confirmed.` -> `UNVERIFIED`

8. **Invariants**:
   - `aiIsNotEvidence`: true
   - `failClosed`: true
   - `wrongConfirmed`: 0

---

## Canonical Execution Procedure

Execute under zero-network Linux namespace denial (`unshare --user --map-root-user --net`):

```sh
unshare --user --map-root-user --net node tools/candidate-freeze/check-real.mjs \
  <CONDUCTOR_ROOT> docs/acceptance/TRACE-0326-PILOT-CANDIDATE.json
```

Run focused freeze integrity verification:

```sh
unshare --user --map-root-user --net node --test tools/candidate-freeze/freeze-integrity.test.mjs
```

---

## Freeze Integrity Guarantees (11/11 Proved)

1. Current clean committed candidate can be frozen.
2. Deterministic: re-running freeze produces the exact same manifest and SHA-256 hash.
3. TRACE HEAD change rejects with `TRACE_HEAD_MISMATCH`.
4. TRACE tree/content drift rejects with `TRACE_TREE_MISMATCH`.
5. External Conductor drift rejects with `EXTERNAL_IDENTITY_REJECTED` or `EXTERNAL_TREE_MISMATCH`.
6. Release artifact tamper rejects with `PACKAGED_ARTIFACT_HASH_MISMATCH`.
7. Acceptance evidence tamper rejects with `ACCEPTANCE_EVIDENCE_TAMPER_REJECTED`.
8. Missing required candidate component fails explicitly with `MISSING_CANDIDATE_COMPONENT` or `RUNTIME_<X>_UNAVAILABLE`.
9. Machine path and temp root differences do not alter portable canonical authority.
10. Preserves `UNVERIFIED` and `TRACE_STOPPED` boundaries without upgrading to `CONFIRMED`.
11. `WRONG CONFIRMED` remains 0 across all positive and negative checks.

---

## Output Locations

- Frozen Candidate Manifest: `docs/acceptance/TRACE-0326-PILOT-CANDIDATE.json`
- Milestone Evidence Document: `docs/TRACE-0326-PILOT-CANDIDATE-FREEZE.md`

---

## Known Limitations

- Candidate freeze bounds only the explicit real-system closure subset (Conductor annotations + UI TSX).
- Full Maven multi-module dependency resolution and Gradle build graph remain outside this milestone boundary (`TRACE_STOPPED`).
- Application runtime, dynamic callbacks, and React prop semantics remain unverified (`UNVERIFIED`).

---

## Cleanup Procedure

The candidate freeze harness creates no persistent daemon processes or caches. All temporary verification directories are transient or discarded immediately.
The external Conductor repository is accessed read-only; no modifications or branch creations occur in the authoritative checkout.
