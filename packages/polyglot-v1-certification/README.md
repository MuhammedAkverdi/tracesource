# @trace/polyglot-v1-certification

TRACE-032 A1 candidate. See [canonical design](../../docs/TRACE-032-POLYGLOT-V1-CERTIFICATION.md).

`certifyPolyglotV1({ repositoryPath, manifest, kotlinOptions })` certifies a clean
local Git snapshot with four explicit language targets and nonempty OpenAPI
contracts. Manifest: `{ expectedCommit, targets, contracts }`; target/contract
declarations use the existing TRACE-030/031 fields. Kotlin options are the existing
local `{ kotlinHome, javaHome }`, kept out of evidence.

`verifyPolyglotV1Certificate(certificate, options)` requires the independent
expected manifest and actual local repository again. It reconstructs all authority
and evidence. A caller PASS, version, digest or child summary cannot establish trust.

Failures throw `PolyglotCertificationError` with fixed `code`, `state:
TRACE_STOPPED` and privacy-safe message. Success is bounded evidence confirmation,
not B1 acceptance or a release lock. Existing production HTTP consumer evidence
remains unsupported; no OpenAPI match can mint consumer/cross-language coverage.
