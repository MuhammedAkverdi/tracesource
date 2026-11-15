import { KOTLIN_VERIFIER_DESCRIPTOR } from './descriptors.js';
import { createCompiler, sha256, canonicalJson } from './compiler.js';
import { candidatesFromRecords, assertion, endpointIdentity, same } from './candidates.js';

export function createKotlinVerifier(options) {
  const compiler = createCompiler(options);
  // Verifier-owned memoization only. Every decision re-reads all source/classpath/toolchain bytes.
  // Adapter output and persisted generated artifacts never populate this cache.
  let verifiedKey = null;
  let verifiedCandidates = null;
  return Object.freeze({
    descriptor: KOTLIN_VERIFIER_DESCRIPTOR,
    async verifyClaim(request, context) {
      const rejected = { verified: false, evidence: null };
      try {
        if (!request?.claim || request.claim.languageId !== 'kotlin') return rejected;
        const snapshot = await compiler.snapshot(context);
        if (snapshot.key !== verifiedKey) {
          const fresh = candidatesFromRecords(compiler.compile(snapshot), snapshot);
          verifiedCandidates = new Map(fresh.map(c => [c.candidateKey, c]));
          verifiedKey = snapshot.key;
        }
        const claim = request.claim;
        const candidate = verifiedCandidates.get(claim.candidateKey);
        if (!candidate) return rejected;
        const expected = assertion(candidate);
        if (candidate.candidateType === 'RELATION') {
          const from = verifiedCandidates.get(candidate.from);
          const to = verifiedCandidates.get(candidate.to);
          if (from?.candidateType !== 'NODE' || to?.candidateType !== 'NODE') return rejected;
          expected.endpoints = { from: endpointIdentity(from), to: endpointIdentity(to) };
        }
        if (!same(claim, expected)) return rejected;
        const inputs = snapshot.environment;
        return { verified: true, evidence: { verifier: KOTLIN_VERIFIER_DESCRIPTOR.verifierId,
          established: candidate.candidateKey, semanticInputSha256: snapshot.key,
          compilerIdentity: { compilerVersion: inputs.compilerVersion, jvmTarget: inputs.jvmTarget,
            compilerRuntimeSha256: sha256(canonicalJson(inputs.compilerRuntime)), jdkSha256: sha256(canonicalJson(inputs.jdk)),
            engineSourceSha256: inputs.engineSourceSha256, classpathSha256: sha256(canonicalJson(inputs.classpath)),
            sourceUniverseSha256: sha256(canonicalJson(inputs.sources)), commitHash: inputs.commitHash } } };
      } catch { return rejected; }
    }
  });
}
