import {
  CROSS_LANGUAGE_CONTRACT_ERROR_CODES,
  CrossLanguageContractError
} from './errors.js';
import {
  CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION,
  SUPPORTED_CONTRACT_TYPES,
  SUPPORTED_OPENAPI_VERSIONS,
  canonicalJson,
  sha256
} from './manifest.js';
import {
  normalizeOpenApiPath,
  parseOpenApiContract
} from './openapi-parser.js';
import { runCrossLanguageContractAnalysis } from './orchestrator.js';
import { verifyCrossLanguageContractResult } from './verifier.js';

export {
  CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION,
  SUPPORTED_CONTRACT_TYPES,
  SUPPORTED_OPENAPI_VERSIONS,
  CROSS_LANGUAGE_CONTRACT_ERROR_CODES,
  CrossLanguageContractError,
  normalizeOpenApiPath,
  parseOpenApiContract,
  runCrossLanguageContractAnalysis,
  verifyCrossLanguageContractResult,
  canonicalJson,
  sha256
};

export async function runCrossLanguageContract({
  targets,
  contracts,
  adapterRegistry,
  verifierRegistry,
  context,
  polyglotResult = null
}) {
  const first = await runCrossLanguageContractAnalysis({
    targets,
    contracts,
    adapterRegistry,
    verifierRegistry,
    context,
    polyglotResult
  });

  const second = await runCrossLanguageContractAnalysis({
    targets,
    contracts,
    adapterRegistry,
    verifierRegistry,
    context,
    polyglotResult
  });

  if (canonicalJson(first) !== canonicalJson(second)) {
    throw new CrossLanguageContractError(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.NONDETERMINISTIC,
      'Repeated cross-language contract analysis output is not byte-identical.'
    );
  }

  await verifyCrossLanguageContractResult(first, {
    adapterRegistry,
    verifierRegistry,
    context
  });

  // Strict check on WRONG CONFIRMED = 0 across child results and cross-language evidence
  let wrongConfirmed = 0;

  for (const child of Object.values(first.polyglot.childResults)) {
    const independentlyVerified = new Set(
      child.candidates
        .filter((c) => c.verificationState === 'CONFIRMED' && c.verificationReceipt)
        .map((c) => c.candidateKey)
    );
    wrongConfirmed +=
      child.candidates.filter(
        (c) => c.verificationState === 'CONFIRMED' && !c.verificationReceipt
      ).length +
      child.ir.nodes.filter(
        (n) => n.verificationState === 'CONFIRMED' && !independentlyVerified.has(n.metadata?.candidateKey)
      ).length +
      child.ir.edges.filter(
        (e) => e.verificationState === 'CONFIRMED' && !independentlyVerified.has(e.metadata?.candidateKey)
      ).length;
  }

  // Cross-language edges must all have valid evidence and be CONFIRMED
  for (const edge of first.crossLanguageEvidence.crossLanguageEdges) {
    if (edge.verificationState === 'CONFIRMED' && (!edge.evidence || !edge.evidence.contractId)) {
      wrongConfirmed++;
    }
  }

  if (wrongConfirmed !== 0) {
    throw new CrossLanguageContractError(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_REJECTED,
      `WRONG CONFIRMED invariant failed: found ${wrongConfirmed} unverified confirmed elements.`
    );
  }

  return Object.freeze({
    pass: true,
    deterministic: true,
    wrongConfirmed: 0,
    aggregateSha256: first.aggregateSha256,
    contractCount: first.contracts.length,
    contractNodeCount: first.crossLanguageEvidence.contractNodes.length,
    crossLanguageEdgeCount: first.crossLanguageEvidence.crossLanguageEdges.length,
    confirmedBindingCount: first.crossLanguageEvidence.bindings.length,
    participatingLanguages: [...first.polyglot.participatingLanguages]
  });
}
