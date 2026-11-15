import { requireS2Capability } from './runtime-witness-s2-capabilities.mjs';

const failure = (state, code, gate, scope) => Object.freeze({ state, code, gate, scope, confirmedClaims: 0 });
const safeFields = new Set(['responseInstance', 'renderInstance', 'pageInstance', 'segmentInstance',
  'nodeInstance', 'documentInstance', 'generation', 'attempt', 'snapshotInstance', 'emitterInstance']);
const channelScope = 'İlgili witness channel/process epoch; ham ret kaydı yok.';
const claimScope = 'Yalnız ilgili claim/attempt/document; bağımsız kanıtlı claims korunur.';
const opaqueId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

// G8 integration boundary for the parallel UI_SOURCE implementation. It does
// not build cards, bind page names to source, or return an A8 authority decision.
// S1 PAGE records and public receipts cannot substitute for renderer/parser
// collectors. Never retain/echo a rejected receipt (including canary values).
export function verifyRuntimeUiSourceReceipt({ receipt, forgedEdge = false } = {}) {
  if (receipt != null && (typeof receipt !== 'object' || Array.isArray(receipt) ||
      Object.keys(receipt).some(key => !safeFields.has(key)) ||
      Object.values(receipt).some(value => value !== null && typeof value === 'object')))
    return failure('TRACE_STOPPED', 'TRACE_STOPPED_RW_S2_FORBIDDEN_WITNESS_FIELD',
      'S2_GX_PRIVACY', channelScope);
  if (receipt != null && Object.entries(receipt).some(([key, value]) =>
    !(Number.isSafeInteger(value) && value >= (key === 'generation' ? 0 : 1) ||
      !['generation', 'attempt'].includes(key) && typeof value === 'string' && opaqueId.test(value))))
    return failure('TRACE_STOPPED', 'TRACE_STOPPED_RW_S2_INVALID_WITNESS_TYPE', 'S2_GX_PRIVACY', channelScope);
  if (forgedEdge)
    return failure('TRACE_STOPPED', 'TRACE_STOPPED_RW_S2_UNPROVEN_EDGE',
      'S2_GK_COMPOSITION', claimScope);
  // A structural object is not proof of origin, completeness, or exact source
  // span. Opaque identifiers only become authority through a host-only ledger.
  return requireS2Capability('PARSER_NODE');
}

// A3 V2/V3 integration seam. The native physical-call producer can observe
// custom tag-helper/raw writers, but cannot certify their source region or
// emitted subtree. Even balanced calls lack render/async/buffer/parser lineage.
// Reuse the strict opaque-reference privacy/forged-edge boundary. Never accept
// method names, public native events, source spans or caller capability flags.
export function verifyRuntimeRazorSubtreeWitness({ receipt, forgedEdge = false } = {}) {
  const boundary = verifyRuntimeUiSourceReceipt({ receipt, forgedEdge });
  if (boundary.state === 'TRACE_STOPPED') return boundary;
  return requireS2Capability('RAZOR_EMITTER');
}
