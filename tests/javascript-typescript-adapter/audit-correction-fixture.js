// Test-only attacker serialization: the SDK repairs every receipt and IR hash.
// Deep verification always uses the real, separately registered production authority.
import {
  createLanguageAdapterRegistry, createLanguageVerifierRegistry, runLanguageAdapter
} from '../../packages/language-adapter-sdk/src/index.js';

export async function repairedSemanticForgery(adapter, verifier, context, kind) {
  const raw = await adapter.analyze(context);
  const changed = structuredClone(raw);
  const candidate = changed.candidates.find(c => kind === 'callsite'
    ? c.relationKind === 'calls' : c.nodeKind === 'module');
  if (!candidate) throw new Error('Genuine attack control missing.');
  if (kind === 'callsite') {
    const exact = candidate.evidence.find(e => e.proof === 'EXACT_CALL');
    exact.sourceAnchor.line = 999;
    exact.sourceAnchor.column = 999;
  } else {
    candidate.canonicalSymbol = 'nonexistent/repository/Module';
  }
  const genuine = raw.candidates.find(c => c.candidateKey === candidate.candidateKey);
  const serializationVerifier = {
    descriptor: verifier.descriptor,
    async verifyClaim(request, ctx) {
      const restored = structuredClone(request);
      if (restored.claim.candidateKey === candidate.candidateKey) {
        if (kind === 'callsite') restored.claim.evidence = genuine.evidence;
        else restored.claim.canonicalSymbol = genuine.canonicalSymbol;
      }
      if (kind === 'module') {
        for (const endpoint of Object.values(restored.claim.endpoints || {})) {
          if (endpoint.candidateKey === candidate.candidateKey) endpoint.canonicalSymbol = genuine.canonicalSymbol;
        }
      }
      return verifier.verifyClaim(restored, ctx);
    }
  };
  return runLanguageAdapter({
    registry: createLanguageAdapterRegistry([{ descriptor: adapter.descriptor, analyze: async () => changed }]),
    adapterId: adapter.descriptor.adapterId, context,
    verifierRegistry: createLanguageVerifierRegistry([serializationVerifier]),
    verifierId: verifier.descriptor.verifierId
  });
}
