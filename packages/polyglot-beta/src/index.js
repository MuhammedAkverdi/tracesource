import {
  POLYGLOT_BETA_ERROR_CODES,
  PolyglotBetaError
} from './errors.js';
import {
  POLYGLOT_BETA_FORMAT_VERSION,
  SUPPORTED_POLYGLOT_LANGUAGES,
  LANGUAGE_EXTENSIONS,
  EXPECTED_ADAPTERS,
  EXPECTED_VERIFIERS,
  canonicalJson,
  sha256
} from './manifest.js';
import { runPolyglotBetaAnalysis } from './orchestrator.js';
import { verifyPolyglotBetaResult } from './verifier.js';

export {
  POLYGLOT_BETA_FORMAT_VERSION,
  SUPPORTED_POLYGLOT_LANGUAGES,
  LANGUAGE_EXTENSIONS,
  EXPECTED_ADAPTERS,
  EXPECTED_VERIFIERS,
  POLYGLOT_BETA_ERROR_CODES,
  PolyglotBetaError,
  runPolyglotBetaAnalysis,
  verifyPolyglotBetaResult,
  canonicalJson,
  sha256
};

export async function runPolyglotBetaContract({
  targets,
  adapterRegistry,
  verifierRegistry,
  context
}) {
  const first = await runPolyglotBetaAnalysis({
    targets,
    adapterRegistry,
    verifierRegistry,
    context
  });

  const second = await runPolyglotBetaAnalysis({
    targets,
    adapterRegistry,
    verifierRegistry,
    context
  });

  if (canonicalJson(first) !== canonicalJson(second)) {
    throw new PolyglotBetaError(
      POLYGLOT_BETA_ERROR_CODES.NONDETERMINISTIC,
      'Repeated polyglot analysis output is not byte-identical.'
    );
  }

  await verifyPolyglotBetaResult(first, {
    adapterRegistry,
    verifierRegistry,
    context
  });

  let wrongConfirmed = 0;
  for (const child of Object.values(first.childResults)) {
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

  if (wrongConfirmed !== 0) {
    throw new PolyglotBetaError(
      POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED,
      `WRONG CONFIRMED invariant failed: found ${wrongConfirmed} unverified confirmed elements.`
    );
  }

  return Object.freeze({
    pass: true,
    deterministic: true,
    wrongConfirmed: 0,
    aggregateSha256: first.aggregateSha256,
    participatingLanguages: [...first.participatingLanguages],
    targetCount: first.targets.length
  });
}
