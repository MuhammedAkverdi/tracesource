export {
  EVIDENCE_GRAPH_ERROR_CODES,
  EvidenceGraphError,
  canonicalJson,
  compareCanonicalStrings,
  failEvidenceGraph,
  serializeCanonicalJson,
  stringifyCanonicalJson
} from './canonical-json.js';

export {
  COMPLETIONS,
  CONTRADICTION_IMPACTS,
  CONTRADICTION_KINDS,
  Completion,
  ContradictionImpact,
  ContradictionKind,
  EDGE_KINDS,
  EDGE_STATUSES,
  EVIDENCE_GRAPH_ENUMS,
  EVIDENCE_KINDS,
  EXCLUSIVITY_GUARD_KINDS,
  EdgeKind,
  EdgeStatus,
  EvidenceKind,
  ExclusivityGuardKind,
  FORBIDDEN_PROVIDER_AUTHORITY_KEYS,
  GRAPH_FACT_TYPES,
  GraphFactType,
  NODE_KINDS,
  NodeKind,
  PROOF_STATUSES,
  ProofStatus,
  SCHEMA_VALIDATORS,
  SHA256_HEX_PATTERN,
  TERMINAL_KINDS,
  TerminalKind,
  canonicalizeRecord,
  canonicalizeScope,
  canonicalizeSourceLocation,
  canonicalizeStringArray,
  validateAnalysisSnapshot,
  validateCanonicalIdentity,
  validateCompletion,
  validateContradiction,
  validateContradictionImpact,
  validateContradictionKind,
  validateEdge,
  validateEdgeKind,
  validateEdgeStatus,
  validateEvidence,
  validateEvidenceKind,
  validateExclusivityGuardKind,
  validateGraphFact,
  validateGraphFactType,
  validateInteraction,
  validateLegacyCap,
  validateNode,
  validateNodeKind,
  validateProofStatus,
  validateRepoRelativePosixPath,
  validateSchemaType,
  validateScope,
  validateSha256Hex,
  validateSourceLocation,
  validateTerminalKind,
  validateTraceClaim,
  validateTwoDecimalCap
} from './schema.js';

export {
  computeContradictionId,
  computeEdgeId,
  computeEvidenceId,
  computeNodeId,
  computeObligationId,
  computeSnapshotHash,
  contradictionId,
  createContradictionId,
  createEdgeId,
  createEvidenceId,
  createNodeId,
  createObligationId,
  createSnapshotHash,
  edgeId,
  evidenceId,
  nodeId,
  normalizeRepoRelativePosixPath,
  obligationId,
  sha256Hex,
  snapshotHash
} from './identity.js';

export {
  GraphAssembler,
  assembleEvidenceGraph,
  createReadonlyCanonicalMap,
  hashEvidenceGraph,
  serializeEvidenceGraph
} from './assembler.js';

export {
  BLOCKER_CAP_V1,
  CLOSURE_BUDGET_V1,
  DEFAULT_PROMOTION_POLICY,
  EVIDENCE_KIND_CAP_V1,
  KIND_CAP_V1,
  PROMOTION_POLICY_V1,
  PROMOTION_POLICY_VERSION,
  PROOF_PROFILES_V1,
  PURE_RETURN_WHITELIST_V1,
  PromotionPolicyV1,
  createPromotionPolicy,
  validateClosureBudget,
  validatePromotionPolicy
} from './policy.js';

export {
  CLOSURE_BLOCKER_CODES,
  DATA_EDGE_KINDS,
  DATA_NODE_KINDS,
  HTTP_TRANSPORT_EDGE_KINDS,
  HTTP_TRANSPORT_NODE_KINDS,
  PURE_RETURN_ALLOWED_METHODS,
  PURE_RETURN_ALLOWED_PAYLOADS,
  RENDER_EDGE_KINDS,
  RENDER_NODE_KINDS,
  collectWorkspaceApiPrefixes,
  computeEffectClosure,
  validateLocalUiEffectTerminal,
  validatePureReturnTerminal,
  validateStoredProcedureBoundaryTerminal,
  validateTableTerminal,
  validateTerminalNode,
  validateVerifiedExternalTerminal
} from './closure.js';

export {
  PromotionEngine,
  collectEdgeObligationScopes,
  evaluateClaim,
  evaluateEdge,
  int100ToScore,
  roundDownTo2Decimals,
  scaleCapToInt100,
  scopeIntersects,
  scopesAreCompatible,
  scopesIntersect
} from './promotion.js';

export {
  LEGACY_LINK_KIND_TO_NODE_KIND,
  LEGACY_MAPPER_MODEL_VERSION,
  LEGACY_MAPPER_PROVIDER_ID,
  LegacyFactAdapter,
  legacyCaseToFacts,
  mapLegacyLinkKindToNodeKind,
  resolveLegacyActionNodeKind
} from './legacy-adapter.js';

export {
  CONF_MAP_V1_SCHEMA_VERSION,
  NODE_KIND_TO_LEGACY_LINK_KIND,
  SHADOW_DIFF_CATEGORIES,
  SHADOW_DIFF_SCHEMA_VERSION,
  LegacyProjector,
  buildShadowDiffSummary,
  computeShadowDiff,
  extractSideBranches,
  serializeConfMapV1Case,
  toConfMapV1,
  toConfMapV1Summary
} from './legacy-projector.js';

export { SHADOW_SAFETY_CLASSES, assessLegacyShadowSafety, summarizeShadowSafety } from './shadow-safety.js';
export { diFacts, DI_PROVIDER_ID, DI_PROVIDER_VERSION } from './providers/di-provider.js';
export { nativeDiShadowPolicy } from './providers/di-shadow-policy.js';
export { httpFacts, HTTP_PROVIDER_ID, HTTP_PROVIDER_VERSION } from './providers/http-provider.js';
export { nativeHttpShadowPolicy } from './providers/http-shadow-policy.js';
export { dataFacts, DATA_PROVIDER_ID, DATA_PROVIDER_VERSION } from './providers/data-provider.js';
export { nativeDataShadowPolicy } from './providers/data-shadow-policy.js';
export { renderFacts, RENDER_PROVIDER_ID, RENDER_PROVIDER_VERSION } from './providers/render-provider.js';
export { nativeRenderShadowPolicy } from './providers/render-shadow-policy.js';
export { uijsFacts, UIJS_PROVIDER_ID, UIJS_PROVIDER_VERSION } from './providers/uijs-provider.js';
export { nativeUijsShadowPolicy } from './providers/uijs-shadow-policy.js';
