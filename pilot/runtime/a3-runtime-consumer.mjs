import { verifyRuntimeRazorSubtreeWitness } from './ui-source-claim-verifier.mjs';
import { requireS2Capability } from './runtime-witness-s2-capabilities.mjs';
import { classifyA3RuntimeFacts } from './a3-runtime-policy.mjs';

const none = Object.freeze([]);
const stop = (state, code, gate) => Object.freeze({ state, code, gate,
  classification: null, guardReplacement: none, confirmedClaims: 0 });

// Only opaque receipt references cross the S2 boundary. Certificate facts must
// originate in the fixed S2 verifier's host ledger. No callback/enable API exists.
export function consumeA3RuntimeWitness({ receipt, expected, forgedEdge = false } = {}) {
  const witness = verifyRuntimeRazorSubtreeWitness({ receipt, forgedEdge });
  if (witness.state !== 'CONFIRMED') return stop(witness.state, witness.code, witness.gate);
  const decision = classifyA3RuntimeFacts(witness.facts, expected);
  if (!decision.usable) return stop('UNVERIFIED', decision.reason, 'A3_RUNTIME_POLICY');
  // This is a per-node guard decision, not a UI_SOURCE claim or an index rewrite.
  // Candidate uniqueness, raw-output vetoes, parser repair and G8 remain required.
  return Object.freeze({ state: 'CONFIRMED', code: null, gate: 'A3_RUNTIME_POLICY',
    classification: decision.classification,
    guardReplacement: Object.freeze(['CUSTOM_TAG_HELPER_ASSEMBLY']), confirmedClaims: 0 });
}

export function a3RuntimeConsumerStatus() {
  const emitter = consumeA3RuntimeWitness();
  const build = requireS2Capability('BUILD_CLOSURE');
  const parser = requireS2Capability('PARSER_NODE');
  return Object.freeze({ schemaVersion: 'trace.a3.runtime-consumer/1',
    productCapability: 'DISABLED', state: emitter.state, code: emitter.code,
    g8: build.code, parser: parser.code, liveSourceAuthority: 'UNVERIFIED_LIVE_SOURCE_SERVER_TEMPLATE_UNSUPPORTED',
    guardReplacements: 0, confirmedClaims: 0 });
}
