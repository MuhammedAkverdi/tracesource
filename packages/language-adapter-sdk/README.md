# TRACE Language Adapter SDK

Deterministic, fail-closed contract for converting language-specific analysis candidates into the TRACE language-neutral IR. The package provides separate adapter and semantic-verifier descriptor validation, exact registries, constrained read-only analysis contexts, deep semantic result verification, and a reusable adapter contract harness.

Adapters emit assertions; they cannot emit trusted IR or verification receipts. `CONFIRMED` semantic nodes and relations require an explicitly selected, separately registered language verifier to establish the exact claim, plus exact Git-bound and source-hash-verified evidence. Deep result verification reruns that verifier. A source hash proves file integrity, not symbol existence, and a proof label does not prove a relation. SDK format `1.x` grants one language authority per adapter/verifier pair and forbids cross-language relations.
