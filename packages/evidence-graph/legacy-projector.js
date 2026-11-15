import {
  EVIDENCE_GRAPH_ERROR_CODES,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import { PROMOTION_POLICY_V1 } from './policy.js';
import {
  evaluateClaim,
  evaluateEdge,
  evaluateRootNodeConfidence,
  roundDownTo2Decimals
} from './promotion.js';
import { validateSha256Hex, validateTraceClaim } from './schema.js';
import { assessLegacyShadowSafety, summarizeShadowSafety } from './shadow-safety.js';

export const CONF_MAP_V1_SCHEMA_VERSION = 'trace.conf-map/1';
export const SHADOW_DIFF_SCHEMA_VERSION = 'trace.conf-map-shadow-diff/1';

export const SHADOW_DIFF_CATEGORIES = Object.freeze([
  'UNCHANGED',
  'SAFE_UPGRADE',
  'SAFETY_DOWNGRADE',
  'UNEXPECTED_REGRESSION',
  'HIGH_WRONG',
  'HIGH_MISSING',
  'SHAPE_CHANGE',
  'PERFORMANCE_REGRESSION'
]);

const SHADOW_DIFF_CATEGORY_SET = new Set(SHADOW_DIFF_CATEGORIES);

export const NODE_KIND_TO_LEGACY_LINK_KIND = Object.freeze({
  UI_ELEMENT: 'UI',
  JS_HANDLER: 'HANDLER',
  LOCAL_EFFECT: 'ACTION',
  SYMBOL: 'SERVICE',
  METHOD: 'SERVICE',
  HTTP_REQUEST: 'ENDPOINT',
  ROUTE: 'ENDPOINT',
  ACTION: 'WEB_ACTION',
  VIEW: 'VIEW_COMPONENT',
  LAYOUT: 'VIEW_COMPONENT',
  PARTIAL: 'VIEW_COMPONENT',
  VIEW_COMPONENT: 'VIEW_COMPONENT',
  TAG_HELPER: 'TAG_HELPER',
  DI_REGISTRATION: 'SERVICE',
  DI_CONTRACT: 'SERVICE',
  DI_IMPLEMENTATION: 'SERVICE',
  HTTP_CLIENT: 'HTTP_CLIENT',
  REFIT_METHOD: 'REFIT',
  EF_CONTEXT: 'DBSET',
  DBSET: 'DBSET',
  ENTITY_CONFIG: 'ENTITY_CONFIG',
  ENTITY: 'ENTITY_CONFIG',
  TABLE: 'TABLE',
  STORED_PROCEDURE: 'TABLE',
  EXTERNAL_SERVICE: 'EXTERNAL_SERVICE',
  TERMINAL: 'TABLE',
  UNRESOLVED_EFFECT: 'UNRESOLVED'
});

function assertValidEvidenceGraph(graph, fieldPath = 'graph') {
  if (
    graph === null ||
    typeof graph !== 'object' ||
    !(graph.nodes instanceof Map) ||
    !(graph.edges instanceof Map) ||
    !(graph.evidence instanceof Map) ||
    !(graph.contradictions instanceof Map) ||
    !(graph.obligations instanceof Map) ||
    !(graph.terminals instanceof Map)
  ) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected a valid EvidenceGraph instance.',
      fieldPath
    );
  }
}

function extractTraceClaim(traceInput) {
  if (!traceInput || typeof traceInput !== 'object') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected a TraceClaim or PromotionResult object.',
      'trace'
    );
  }
  if (traceInput.trace && typeof traceInput.trace === 'object') {
    validateTraceClaim(traceInput.trace, 'trace.trace');
    return {
      claim: traceInput.trace,
      edgeScores: traceInput.edgeScores instanceof Map ? traceInput.edgeScores : null,
      rootNodeConfidence:
        typeof traceInput.rootNodeConfidence === 'number'
          ? traceInput.rootNodeConfidence
          : null
    };
  }
  validateTraceClaim(traceInput, 'trace');
  return {
    claim: traceInput,
    edgeScores: null,
    rootNodeConfidence: null
  };
}

function findNodeLegacyEvidence(nodeId, graph) {
  const matches = [];
  for (const ev of graph.evidence.values()) {
    if (ev.subjectId === nodeId && ev.kind === 'LEGACY_MAPPER') {
      matches.push(ev);
    }
  }
  if (matches.length === 0) return null;
  matches.sort((a, b) => compareCanonicalStrings(a.id, b.id));
  return matches[0];
}

// Only property names are stored for byte-format compatibility. Values always
// come from the structured graph projection or PromotionEngine result above it.
function orderProjectedFields(projected, attrs, prefix) {
  const count = attrs[`${prefix}FieldCount`];
  if (!Number.isSafeInteger(count) || count < 0) return projected;
  const ordered = {};
  for (let index = 0; index < count; index++) {
    const key = attrs[`${prefix}Field_${index}`];
    if (Object.hasOwn(projected, key)) {
      Object.defineProperty(ordered, key, {
        value: projected[key], enumerable: true, configurable: true, writable: true
      });
    }
  }
  for (const key of Object.keys(projected)) {
    if (!Object.hasOwn(ordered, key)) {
      Object.defineProperty(ordered, key, {
        value: projected[key], enumerable: true, configurable: true, writable: true
      });
    }
  }
  return ordered;
}

function extractOrderedReasonsForNode(node, incEdge, legacyEv, graph) {
  if (node.attributes.nativeUijs === true || node.attributes.nativeDi === true || node.attributes.nativeHttp === true || node.attributes.nativeData === true || node.attributes.nativeRender === true) {
    return Array.from({ length: node.attributes.reasonCount }, (_, i) => node.attributes[`reason_${i}`]);
  }
  const ordered = [];
  const seen = new Set();
  const addReason = (code) => {
    if (typeof code === 'string' && code.length > 0 && !seen.has(code)) {
      seen.add(code);
      ordered.push(code);
    }
  };

  const evFacts = legacyEv?.facts ?? {};
  const allowedLegacyReasons = new Set(Array.isArray(legacyEv?.reasonCodes) ? legacyEv.reasonCodes : []);
  if (
    legacyEv &&
    Number.isSafeInteger(evFacts.reasonCount) &&
    evFacts.reasonCount >= 0
  ) {
    for (let i = 0; i < evFacts.reasonCount; i++) {
      const code = evFacts[`reason_${i}`];
      if (typeof code === 'string' && allowedLegacyReasons.has(code)) {
        ordered.push(code);
        seen.add(code);
      }
    }
  } else if (legacyEv) {
    for (const code of allowedLegacyReasons) {
      addReason(code);
    }
  }

  if (incEdge) {
    if (!legacyEv) {
      for (const r of incEdge.reasonCodes) addReason(r);
    }
    for (const evId of incEdge.evidence) {
      const ev = graph.evidence.get(evId);
      if (ev && ev.kind !== 'LEGACY_MAPPER') {
        for (const r of ev.reasonCodes) addReason(r);
      }
    }
    for (const cId of incEdge.contradictions) {
      const c = graph.contradictions.get(cId);
      if (c) addReason(c.reasonCode);
    }
  } else if (!legacyEv) {
    for (const ev of graph.evidence.values()) {
      if (ev.subjectId === node.id) {
        for (const r of ev.reasonCodes) addReason(r);
      }
    }
  }

  for (const contradiction of graph.contradictions.values()) {
    if (contradiction.witnessIds.includes(node.id)) {
      addReason(contradiction.reasonCode);
    }
  }

  if (ordered.length === 0 && !legacyEv) {
    ordered.push('GRAPH_PROJECTED_LINK');
  }

  return ordered;
}

function projectNodeToConfMapLink(
  node,
  incomingEdgeByNode,
  claim,
  edgeScores,
  rootNodeConfidence,
  graph
) {
  const attrs = node.attributes ?? {};
  const legacyEv = findNodeLegacyEvidence(node.id, graph);

  const kind =
    typeof attrs.legacyLinkKind === 'string'
      ? attrs.legacyLinkKind
      : NODE_KIND_TO_LEGACY_LINK_KIND[node.kind] || 'UNRESOLVED';

  const file =
    Object.prototype.hasOwnProperty.call(attrs, 'file')
      ? attrs.file
      : attrs.legacyFile !== undefined
        ? attrs.legacyFile
        : node.location?.file ?? null;

  const line =
    Object.prototype.hasOwnProperty.call(attrs, 'line')
      ? attrs.line
      : attrs.legacyLine !== undefined
        ? attrs.legacyLine
        : node.location?.line ?? null;

  const hasSymbol =
    typeof attrs.hasSymbol === 'boolean'
      ? attrs.hasSymbol
      : typeof attrs.legacyHasSymbol === 'boolean'
        ? attrs.legacyHasSymbol
        : true;

  let symbol = null;
  if (Object.prototype.hasOwnProperty.call(attrs, 'symbol')) {
    symbol = attrs.symbol;
  } else if (typeof node.canonicalIdentity === 'string') {
    const sepIdx = node.canonicalIdentity.lastIndexOf('::');
    symbol = sepIdx !== -1 ? node.canonicalIdentity.slice(sepIdx + 2) : node.canonicalIdentity;
  }

  const incEdge = incomingEdgeByNode.get(node.id) ?? null;
  let rawConf;
  if (incEdge) {
    const scoreObj =
      edgeScores?.get(incEdge.id) ?? evaluateEdge(incEdge, graph, PROMOTION_POLICY_V1);
    rawConf = scoreObj.confidence;
  } else {
    rawConf =
      typeof rootNodeConfidence === 'number'
        ? rootNodeConfidence
        : evaluateRootNodeConfidence(node.id, graph, PROMOTION_POLICY_V1) ??
          claim.coreConfidence;
  }

  const reasons = extractOrderedReasonsForNode(node, incEdge, legacyEv, graph);
  const confidence = rawConf;

  const outLink = {
    kind,
    file,
    line,
    ...(hasSymbol ? { symbol } : {}),
    confidence,
    reasons
  };

  if (typeof attrs.candidateCount === 'number' && Number.isFinite(attrs.candidateCount)) {
    outLink.candidateCount = attrs.candidateCount;
  }
  if (
    attrs.hasFormOwner === true ||
    attrs.formOwnerFile !== undefined ||
    attrs.formOwnerLine !== undefined
  ) {
    outLink.formOwner = {
      file: attrs.formOwnerFile ?? null,
      line: attrs.formOwnerLine ?? null
    };
  }
  if (
    attrs.hasBinding === true ||
    attrs.bindingFile !== undefined ||
    attrs.bindingLine !== undefined ||
    attrs.bindingSymbol !== undefined
  ) {
    outLink.binding = {
      file: attrs.bindingFile ?? null,
      line: attrs.bindingLine ?? null,
      symbol: attrs.bindingSymbol ?? null
    };
  }
  if (typeof attrs.scriptSource === 'string') {
    outLink.scriptSource = attrs.scriptSource;
  }
  if (typeof attrs.method === 'string') {
    outLink.method = attrs.method;
  }
  if (typeof attrs.route === 'string') {
    outLink.route = attrs.route;
  }
  if (typeof attrs.op === 'string') {
    outLink.op = attrs.op;
  }
  if (Object.prototype.hasOwnProperty.call(attrs, 'entity')) {
    outLink.entity = attrs.entity;
  }
  if (Object.prototype.hasOwnProperty.call(attrs, 'context')) {
    outLink.context = attrs.context;
  }
  if (attrs.hasLinkSchema === true) {
    outLink.schema = attrs.linkSchema ?? null;
  }
  if (typeof attrs.targetKind === 'string') {
    outLink.targetKind = attrs.targetKind;
  }
  if (typeof attrs.role === 'string') {
    outLink.role = attrs.role;
  }
  if (typeof attrs.legacySegment === 'string') {
    outLink.segment = attrs.legacySegment;
  }

  return orderProjectedFields(outLink, attrs, 'link');
}

function buildGraphTraversalAndIncomingMap(claim, graph) {
  const chosenSet = new Set(claim.chosenEdgeIds);
  const outgoingByNode = new Map();
  const incomingEdgeByNode = new Map();

  for (const edge of graph.edges.values()) {
    if (!chosenSet.has(edge.id)) continue;
    if (!incomingEdgeByNode.has(edge.to) || chosenSet.has(edge.id)) {
      incomingEdgeByNode.set(edge.to, edge);
    }
    if (!outgoingByNode.has(edge.from)) {
      outgoingByNode.set(edge.from, []);
    }
    outgoingByNode.get(edge.from).push(edge);
  }

  const reachable = new Set();
  const pending = [claim.rootNodeId];
  while (pending.length > 0) {
    const nodeId = pending.pop();
    if (reachable.has(nodeId)) continue;
    reachable.add(nodeId);
    for (const edge of outgoingByNode.get(nodeId) ?? []) pending.push(edge.to);
  }

  for (const list of outgoingByNode.values()) {
    list.sort((a, b) => {
      const toA = graph.nodes.get(a.to);
      const toB = graph.nodes.get(b.to);
      const idxA = toA?.attributes?.legacyLinkIndex;
      const idxB = toB?.attributes?.legacyLinkIndex;
      if (typeof idxA === 'number' && typeof idxB === 'number' && idxA !== idxB) {
        return idxA - idxB;
      }
      return compareCanonicalStrings(a.id, b.id);
    });
  }

  const indexedMainNodes = [];
  for (const node of graph.nodes.values()) {
    if (
      typeof node.attributes?.legacyLinkIndex === 'number' &&
      node.attributes?.legacyBranchIndex === undefined &&
      reachable.has(node.id)
    ) {
      indexedMainNodes.push(node);
    }
  }

  let orderedMainNodes;
  if (indexedMainNodes.length > 0) {
    indexedMainNodes.sort((a, b) => a.attributes.legacyLinkIndex - b.attributes.legacyLinkIndex);
    orderedMainNodes = indexedMainNodes;
  } else {
    orderedMainNodes = [];
    const visitedNodeIds = new Set();
    const rootNode = graph.nodes.get(claim.rootNodeId);
    if (rootNode) {
      orderedMainNodes.push(rootNode);
      visitedNodeIds.add(rootNode.id);
    }
    function visit(nodeId) {
      const edges = outgoingByNode.get(nodeId) ?? [];
      for (const edge of edges) {
        if (!visitedNodeIds.has(edge.to)) {
          visitedNodeIds.add(edge.to);
          const toNode = graph.nodes.get(edge.to);
          if (toNode && toNode.attributes?.legacyBranchIndex === undefined) {
            orderedMainNodes.push(toNode);
            visit(edge.to);
          }
        }
      }
    }
    visit(claim.rootNodeId);
  }

  return { orderedMainNodes, incomingEdgeByNode, reachable };
}

function projectStructuredBranches(
  incomingEdgeByNode,
  claim,
  edgeScores,
  rootNodeConfidence,
  graph,
  reachable
) {
  const branchGroups = new Map();
  for (const node of graph.nodes.values()) {
    if (!reachable.has(node.id)) continue;
    const bIdx = node.attributes?.legacyBranchIndex;
    if (typeof bIdx === 'number' && Number.isSafeInteger(bIdx) && bIdx >= 0) {
      if (!branchGroups.has(bIdx)) {
        branchGroups.set(bIdx, []);
      }
      branchGroups.get(bIdx).push(node);
    }
  }
  if (branchGroups.size === 0) {
    return undefined;
  }

  const sortedBranchIndices = Array.from(branchGroups.keys()).sort((a, b) => a - b);
  const branches = [];

  for (const bIdx of sortedBranchIndices) {
    const groupNodes = branchGroups.get(bIdx);
    groupNodes.sort(
      (a, b) =>
        (a.attributes?.legacyBranchStepIndex ?? 0) -
        (b.attributes?.legacyBranchStepIndex ?? 0)
    );
    const firstNode = groupNodes[0];
    const firstIncEdge = incomingEdgeByNode.get(firstNode.id);
    const parentNode = firstIncEdge ? graph.nodes.get(firstIncEdge.from) : null;
    const fromIndex =
      typeof parentNode?.attributes?.legacyLinkIndex === 'number'
        ? parentNode.attributes.legacyLinkIndex
        : typeof firstNode.attributes?.legacyBranchFromIndex === 'number'
          ? firstNode.attributes.legacyBranchFromIndex
          : 0;

    const branchLinks = groupNodes.map((bNode) =>
      projectNodeToConfMapLink(
        bNode,
        incomingEdgeByNode,
        claim,
        edgeScores,
        rootNodeConfidence,
        graph
      )
    );

    if (firstNode.attributes?.legacyBranchArrayOnly === true) {
      branches.push(branchLinks);
    } else {
      branches.push({
        fromIndex,
        links: branchLinks
      });
    }
  }

  return branches;
}

function attachEvaluationDefaultsNonEnumerable(target) {
  for (const [k, v] of [
    ['confirmed', null],
    ['wrongConfirmed', null],
    ['wrongEvaluation', 'NOT_EVALUATED']
  ]) {
    if (!Object.prototype.hasOwnProperty.call(target, k)) {
      Object.defineProperty(target, k, {
        value: v,
        enumerable: false,
        writable: false,
        configurable: true
      });
    }
  }
  return target;
}

/**
 * Projects a `(TraceClaim, EvidenceGraph)` pair into a `trace.conf-map/1` (`ConfMapV1Case`) JSON object.
 * All computed confidence/review fields (`coreConfidence`, `dataConfidence`, `chainConfidence`,
 * `reviewRequired`, and each link's `confidence`) are produced strictly from `PromotionEngine`.
 * Source/definition structure is projected from structured `EvidenceGraph` nodes/edges/evidence.
 * Sets `confirmed: null`, `wrongConfirmed: null`, `wrongEvaluation: 'NOT_EVALUATED'` (RFC-001 Ek A Madde 2).
 */
export function toConfMapV1(trace, graph) {
  const { claim, edgeScores, rootNodeConfidence } = extractTraceClaim(trace);
  assertValidEvidenceGraph(graph, 'graph');

  const rootNode = graph.nodes.get(claim.rootNodeId);
  if (!rootNode) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
      `rootNodeId "${claim.rootNodeId}" does not exist in EvidenceGraph.`,
      'trace.rootNodeId'
    );
  }

  const { orderedMainNodes, incomingEdgeByNode, reachable } = buildGraphTraversalAndIncomingMap(
    claim,
    graph
  );

  const links = orderedMainNodes.map((node) =>
    projectNodeToConfMapLink(
      node,
      incomingEdgeByNode,
      claim,
      edgeScores,
      rootNodeConfidence,
      graph
    )
  );

  const branches = projectStructuredBranches(
    incomingEdgeByNode,
    claim,
    edgeScores,
    rootNodeConfidence,
    graph,
    reachable
  );

  const rootAttrs = rootNode.attributes ?? {};
  const id =
    typeof rootAttrs.caseId === 'string'
      ? rootAttrs.caseId
      : typeof rootAttrs.legacyCaseId === 'string'
        ? rootAttrs.legacyCaseId
        : claim.interactionId;
  const endpoint =
    typeof rootAttrs.endpoint === 'string'
      ? rootAttrs.endpoint
      : rootAttrs.hasEndpoint === true
        ? null
        : typeof rootAttrs.legacyEndpoint === 'string'
          ? rootAttrs.legacyEndpoint
          : undefined;
  const evidenceClass =
    typeof rootAttrs.evidenceClass === 'string'
      ? rootAttrs.evidenceClass
      : 'STATIC_ESTIMATE';

  // Decision A: Computed confidence & review fields come EXCLUSIVELY from PromotionEngine (`claim`)
  const coreConfidence = claim.coreConfidence;
  const dataConfidence = claim.dataConfidence;
  const dataApplicable = claim.dataApplicable;
  const chainConfidence = claim.chainConfidence;
  const reviewRequired = claim.reviewRequired;

  const projected = {
    id,
    ...(endpoint !== undefined ? { endpoint } : {}),
    links,
    coreConfidence,
    dataConfidence,
    dataApplicable,
    chainConfidence,
    reviewRequired,
    evidenceClass,
    ...(branches !== undefined ? { branches } : {})
  };

  return attachEvaluationDefaultsNonEnumerable(orderProjectedFields(projected, rootAttrs, 'case'));
}

/**
 * Serializes a `ConfMapV1Case` object to the exact byte format written by `packages/cli/src/conf-map.js`.
 */
export function serializeConfMapV1Case(confMapCase) {
  return JSON.stringify(confMapCase, null, 2) + '\n';
}

/**
 * Projects a collection of `ConfMapV1Case` results into a `trace.conf-map/1` summary object
 * with `confirmed: null`, `wrongConfirmed: null`, `wrongEvaluation: 'NOT_EVALUATED'` (Ek A Madde 2).
 */
export function toConfMapV1Summary(results, options = {}) {
  if (!Array.isArray(results)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'results must be an array of ConfMapV1Case objects.',
      'results'
    );
  }
  return {
    schemaVersion: CONF_MAP_V1_SCHEMA_VERSION,
    total: results.length,
    highConfidence: results.filter((r) => r.chainConfidence >= 0.9).length,
    coreHighConfidence: results.filter((r) => r.coreConfidence >= 0.9).length,
    dataApplicable: results.filter((r) => r.dataApplicable).length,
    dataHighConfidence: results.filter((r) => r.dataApplicable && r.dataConfidence >= 0.9).length,
    reviewRequired: results.filter((r) => r.reviewRequired).length,
    unresolved: results.filter((r) => r.chainConfidence === 0).length,
    confirmed: null,
    wrongConfirmed: null,
    wrongEvaluation: 'NOT_EVALUATED',
    ...(options.sourceWarnings ? { sourceWarnings: options.sourceWarnings } : {}),
    ...(options.semanticProjects ? { semanticProjects: options.semanticProjects } : {}),
    ...(options.efModel ? { efModel: options.efModel } : {}),
    ...(options.binaryFiles ? { binaryFiles: options.binaryFiles } : {}),
    ...(options.binarySha256 ? { binarySha256: options.binarySha256 } : {}),
    ...(options.metadataAssemblies ? { metadataAssemblies: options.metadataAssemblies } : {}),
    ...(options.inputSha256 ? { inputSha256: options.inputSha256 } : {}),
    ...(options.sourceSha256 ? { sourceSha256: options.sourceSha256 } : {}),
    ...(options.sourceFiles ? { sourceFiles: options.sourceFiles } : {}),
    cases: results.map(
      ({ id, coreConfidence, dataConfidence, dataApplicable, chainConfidence, reviewRequired }) => ({
        id,
        file: `${id}.json`,
        coreConfidence,
        dataConfidence,
        dataApplicable,
        chainConfidence,
        reviewRequired
      })
    )
  };
}

function formatPrefixedSha256(rawHash, fieldPath = 'snapshotHash') {
  if (typeof rawHash !== 'string') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected SHA-256 string.',
      fieldPath
    );
  }
  const stripped = rawHash.startsWith('sha256:') ? rawHash.slice(7) : rawHash;
  validateSha256Hex(stripped, fieldPath);
  return `sha256:${stripped}`;
}

/**
 * K12: Extracts side-branch render nodes (components/views outside the main path) with their own
 * independent confidence, status, completeness, reviewRequired, obligation codes, and effect calls.
 */
export function extractSideBranches(graph, policy = PROMOTION_POLICY_V1) {
  if (!graph || !(graph.nodes instanceof Map)) return Object.freeze([]);
  const branches = [];
  for (const node of graph.nodes.values()) {
    if (node.attributes?.sideBranchRoot !== true) continue;
    const sideId = node.attributes.sideBranchId;
    const obligationCodes = [...(graph.obligations.get(node.id) ?? [])];
    for (const c of graph.contradictions.values()) {
      if (c.witnessIds.includes(node.id) || (sideId && c.scope?.operationId === sideId)) {
        obligationCodes.push(c.reasonCode);
      }
    }
    const effectCalls = [];
    for (const n of graph.nodes.values()) {
      if (
        n.kind === 'UNRESOLVED_EFFECT' &&
        n.attributes?.componentId === node.id &&
        typeof n.attributes.callName === 'string'
      ) {
        effectCalls.push(n.attributes.callName);
      }
    }
    const sortedCodes = Array.from(new Set(obligationCodes)).sort(compareCanonicalStrings);
    const sortedCalls = Array.from(new Set(effectCalls)).sort(compareCanonicalStrings);
    // Selection evidence proves a render relationship, not effect closure.
    // Each extra branch must satisfy the same engine/terminal rules as a claim.
    const result = evaluateClaim(`render-side-branch:${node.id}`, node.id, graph, policy);
    const { chainConfidence: confidence, reviewRequired, proofStatus: status, completeness } = result.trace;
    const closureBlockerCodes = Array.from(new Set(result.closure.blockers.flatMap(b => b.reasonCodes)))
      .sort(compareCanonicalStrings);
    branches.push(
      Object.freeze({
        id: `sha256:${node.id}`,
        kind: node.kind,
        mode: node.attributes.renderMode ?? 'UI',
        file: node.attributes.file ?? node.location?.file ?? null,
        line: node.location?.line ?? null,
        symbol: node.attributes.symbol ?? node.attributes.name ?? null,
        renderViewFile: node.attributes.renderViewFile ?? null,
        confidence,
        status,
        completeness,
        reviewRequired,
        obligationCodes: Object.freeze(sortedCodes),
        closureBlockerCodes: Object.freeze(closureBlockerCodes),
        effectCalls: Object.freeze(sortedCalls)
      })
    );
  }
  branches.sort(
    (a, b) =>
      compareCanonicalStrings(a.file ?? '', b.file ?? '') ||
      compareCanonicalStrings(a.symbol ?? '', b.symbol ?? '') ||
      compareCanonicalStrings(a.mode ?? '', b.mode ?? '') ||
      compareCanonicalStrings(a.id, b.id)
  );
  return Object.freeze(branches);
}

/**
 * RFC-001 §5: Computes a `trace.conf-map-shadow-diff/1` record comparing the legacy mapper
 * output with `PromotionEngine`'s evaluation and `LegacyProjector`'s v1 projection.
 * Contains ONLY paths/IDs/hashes/summaries/reasonCodes (no customer source or SQL text).
 */
export function computeShadowDiff(
  snapshot,
  legacyCase,
  promotionResult,
  projectedCase,
  options = {}
) {
  const rawSnapHash =
    typeof snapshot === 'string'
      ? snapshot
      : snapshot?.snapshotHash ?? snapshot?.sourceSha256 ?? '';
  const snapshotHash = formatPrefixedSha256(rawSnapHash, 'snapshot.snapshotHash');

  const { claim } = extractTraceClaim(promotionResult);
  const legacyEvidenceCount =
    typeof promotionResult?.legacyEvidenceCount === 'number'
      ? promotionResult.legacyEvidenceCount
      : 0;
  const legacyEvidenceCountByFamily = { DI: 0, ROUTE_TRANSPORT: 0, RAZOR: 0, DATA: 0, UI_JS: 0, OTHER: 0 };
  if (options.graph) for (const ev of options.graph.evidence.values()) if (ev.kind === 'LEGACY_MAPPER') {
    const kind = ev.facts.legacyLinkKind;
    const family = ['SERVICE', 'REPOSITORY'].includes(kind) ? 'DI' :
      ['ENDPOINT', 'WEB_ACTION', 'API_ACTION', 'REFIT', 'HTTP_CLIENT', 'EXTERNAL_SERVICE'].includes(kind) ? 'ROUTE_TRANSPORT' :
      ['VIEW_COMPONENT', 'TAG_HELPER'].includes(kind) ? 'RAZOR' :
      ['DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(kind) ? 'DATA' :
      ['UI', 'FORM', 'HANDLER', 'ACTION'].includes(kind) ? 'UI_JS' : 'OTHER';
    legacyEvidenceCountByFamily[family]++;
  }
  const closure = promotionResult?.closure ?? null;

  const legacySerialized = serializeConfMapV1Case(legacyCase);
  const projectedSerialized = serializeConfMapV1Case(projectedCase);
  const projectorByteEqual = legacySerialized === projectedSerialized;
  const effectivePolicy = options.policy ?? PROMOTION_POLICY_V1;
  const safety = options.graph
    ? assessLegacyShadowSafety(legacyCase, promotionResult, projectedCase, options.graph, effectivePolicy)
    : null;
  const sideBranches = options.graph ? extractSideBranches(options.graph, effectivePolicy) : null;

  const legacyChain = roundDownTo2Decimals(legacyCase.chainConfidence);
  const graphChain = roundDownTo2Decimals(claim.chainConfidence);
  const legacyLinksCount = Array.isArray(legacyCase.links) ? legacyCase.links.length : 0;
  const graphLinksCount = Array.isArray(projectedCase?.links) ? projectedCase.links.length : 0;

  const shapeChanged =
    legacyLinksCount !== graphLinksCount ||
    (safety ? safety.structuralDifferences.length > 0 : !projectorByteEqual) ||
    Boolean(options.shapeChange);

  const performanceRegression =
    Boolean(closure?.budgetExceeded) || Boolean(options.performanceRegression);

  const highWrong =
    graphChain >= 0.9 &&
    (claim.proofStatus === 'CONTRADICTED' || Boolean(options.oracleWrong))
      ? 1
      : 0;

  const highMissing =
    graphChain >= 0.9 &&
    (claim.completeness === 'INCOMPLETE' || Boolean(options.oracleIncomplete))
      ? 1
      : 0;

  const blockerReasonCodes = Array.isArray(closure?.blockers)
    ? Array.from(
        new Set(
          closure.blockers
            .flatMap((b) => [b.code, ...(Array.isArray(b.reasonCodes) ? b.reasonCodes : [])])
            .filter((c) => typeof c === 'string' && c.length > 0)
        )
      ).sort(compareCanonicalStrings)
    : [];

  let category;
  if (highWrong > 0) {
    category = 'HIGH_WRONG';
  } else if (highMissing > 0) {
    category = 'HIGH_MISSING';
  } else if (performanceRegression) {
    category = 'PERFORMANCE_REGRESSION';
  } else if (shapeChanged && !options.allowShapeChange) {
    category = 'SHAPE_CHANGE';
  } else if (safety && !safety.gate.passed) {
    category = 'UNEXPECTED_REGRESSION';
  } else if (safety && safety.changes.some((change) => change.class !== 'K4_LEGACY_REVIEW')) {
    category = 'SAFETY_DOWNGRADE';
  } else if (graphChain < legacyChain) {
    const hasSafetyJustification =
      claim.completeness === 'INCOMPLETE' ||
      claim.proofStatus === 'CONTRADICTED' ||
      blockerReasonCodes.length > 0 ||
      Boolean(options.expectedCorrection);
    category = hasSafetyJustification ? 'SAFETY_DOWNGRADE' : 'UNEXPECTED_REGRESSION';
  } else if (graphChain > legacyChain) {
    category =
      claim.completeness === 'COMPLETE' && claim.proofStatus !== 'CONTRADICTED'
        ? 'SAFE_UPGRADE'
        : 'UNEXPECTED_REGRESSION';
  } else {
    category = 'UNCHANGED';
  }

  if (
    typeof options.overrideCategory === 'string' &&
    SHADOW_DIFF_CATEGORY_SET.has(options.overrideCategory)
  ) {
    category = options.overrideCategory;
  }

  const changes = [];
  if (category !== 'UNCHANGED') {
    const primaryEdgeId =
      Array.isArray(claim.chosenEdgeIds) && claim.chosenEdgeIds.length > 0
        ? `sha256:${claim.chosenEdgeIds[claim.chosenEdgeIds.length - 1]}`
        : `sha256:${claim.rootNodeId}`;
    const oldReasonCodes = Array.from(
      new Set(
        (legacyCase.links ?? []).flatMap((l) =>
          Array.isArray(l?.reasons) ? l.reasons.filter((r) => typeof r === 'string') : []
        )
      )
    );
    const newReasonCodes =
      blockerReasonCodes.length > 0
        ? blockerReasonCodes
        : Array.isArray(options.newReasonCodes)
          ? [...options.newReasonCodes]
          : [];

    changes.push(
      Object.freeze({
        type: category,
        edgeId: primaryEdgeId,
        oldReasonCodes: Object.freeze(oldReasonCodes),
        newReasonCodes: Object.freeze(newReasonCodes)
      })
    );
  }

  const expectedCorrection =
    category === 'SAFETY_DOWNGRADE' ? true : Boolean(options.expectedCorrection);
  const isNoGoCategory =
    category === 'HIGH_WRONG' ||
    category === 'HIGH_MISSING' ||
    category === 'SHAPE_CHANGE' ||
    category === 'PERFORMANCE_REGRESSION' ||
    category === 'UNEXPECTED_REGRESSION';

  const accepted = isNoGoCategory
    ? false
    : category === 'SAFETY_DOWNGRADE'
      ? Boolean(safety?.gate.passed || options.oracleApproved)
      : true;

  const legacyVersion =
    typeof options.legacyVersion === 'string' && options.legacyVersion.trim().length > 0
      ? options.legacyVersion.trim()
      : 'main@v1.3';
  const graphPolicyVersion =
    typeof options.graphPolicyVersion === 'string' && options.graphPolicyVersion.trim().length > 0
      ? options.graphPolicyVersion.trim()
      : PROMOTION_POLICY_V1.version;

  return Object.freeze({
    schema: SHADOW_DIFF_SCHEMA_VERSION,
    snapshotHash,
    legacyVersion,
    graphPolicyVersion,
    caseId: legacyCase.id,
    category,
    legacy: Object.freeze({
      chain: legacyCase.chainConfidence,
      core: legacyCase.coreConfidence,
      data: legacyCase.dataConfidence,
      dataApplicable: legacyCase.dataApplicable,
      reviewRequired: legacyCase.reviewRequired,
      links: legacyLinksCount
    }),
    graph: Object.freeze({
      chain: claim.chainConfidence,
      core: claim.coreConfidence,
      data: claim.dataConfidence,
      dataApplicable: claim.dataApplicable,
      reviewRequired: claim.reviewRequired,
      proofStatus: claim.proofStatus,
      completeness: claim.completeness,
      links: graphLinksCount,
      legacyEvidenceCount,
      ...(options.graph ? { legacyEvidenceCountByFamily: Object.freeze(legacyEvidenceCountByFamily) } : {}),
      ...(sideBranches ? { sideBranches } : {})
    }),
    ...(sideBranches ? { sideBranches } : {}),
    projectorByteEqual,
    ...(safety ? { safety } : {}),
    changes: Object.freeze(changes),
    gate: Object.freeze({
      highWrong,
      highMissing,
      expectedCorrection,
      accepted: accepted && (safety === null || safety.gate.passed)
    })
  });
}

/**
 * Aggregates per-case `trace.conf-map-shadow-diff/1` records into a deterministic summary report.
 */
export function buildShadowDiffSummary(diffs, options = {}) {
  if (!Array.isArray(diffs)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'diffs must be an array of shadow diff records.',
      'diffs'
    );
  }

  const categoryCounts = {};
  for (const cat of SHADOW_DIFF_CATEGORIES) {
    categoryCounts[cat] = 0;
  }

  const proofStatusCounts = {
    PROVEN_STATIC: 0,
    INCOMPLETE: 0,
    CONTRADICTED: 0,
    OBSERVED_ONLY: 0
  };

  const completenessCounts = {
    COMPLETE: 0,
    INCOMPLETE: 0,
    NOT_APPLICABLE: 0
  };

  let totalLegacyEvidenceCount = 0;
  let projectorByteEqualCount = 0;
  let totalHighWrong = 0;
  let totalHighMissing = 0;
  let anyExpectedCorrection = false;
  let allAccepted = true;
  let sideBranchCount = 0;
  let sideBranchReviewCount = 0;

  for (const diff of diffs) {
    if (diff && typeof diff.category === 'string' && Object.prototype.hasOwnProperty.call(categoryCounts, diff.category)) {
      categoryCounts[diff.category]++;
    }
    const ps = diff?.graph?.proofStatus;
    if (typeof ps === 'string' && Object.prototype.hasOwnProperty.call(proofStatusCounts, ps)) {
      proofStatusCounts[ps]++;
    }
    const comp = diff?.graph?.completeness;
    if (typeof comp === 'string' && Object.prototype.hasOwnProperty.call(completenessCounts, comp)) {
      completenessCounts[comp]++;
    }
    if (typeof diff?.graph?.legacyEvidenceCount === 'number') {
      totalLegacyEvidenceCount += diff.graph.legacyEvidenceCount;
    }
    if (diff?.projectorByteEqual === true) {
      projectorByteEqualCount++;
    }
    if (typeof diff?.gate?.highWrong === 'number') {
      totalHighWrong += diff.gate.highWrong;
    }
    if (typeof diff?.gate?.highMissing === 'number') {
      totalHighMissing += diff.gate.highMissing;
    }
    if (diff?.gate?.expectedCorrection === true) {
      anyExpectedCorrection = true;
    }
    if (diff?.gate?.accepted !== true) {
      allAccepted = false;
    }
    const sbs = diff?.sideBranches ?? diff?.graph?.sideBranches;
    if (Array.isArray(sbs)) {
      sideBranchCount += sbs.length;
      sideBranchReviewCount += sbs.filter((b) => b.reviewRequired).length;
    }
  }

  const snapshotHash =
    typeof options.snapshotHash === 'string'
      ? formatPrefixedSha256(options.snapshotHash, 'options.snapshotHash')
      : diffs[0]?.snapshotHash ?? `sha256:${'0'.repeat(64)}`;

  const legacyVersion =
    typeof options.legacyVersion === 'string' && options.legacyVersion.trim().length > 0
      ? options.legacyVersion.trim()
      : diffs[0]?.legacyVersion ?? 'main@v1.3';

  const graphPolicyVersion =
    typeof options.graphPolicyVersion === 'string' && options.graphPolicyVersion.trim().length > 0
      ? options.graphPolicyVersion.trim()
      : diffs[0]?.graphPolicyVersion ?? PROMOTION_POLICY_V1.version;

  return Object.freeze({
    schema: SHADOW_DIFF_SCHEMA_VERSION,
    snapshotHash,
    legacyVersion,
    graphPolicyVersion,
    total: diffs.length,
    confirmed: null,
    wrongConfirmed: null,
    wrongEvaluation: 'NOT_EVALUATED',
    categoryCounts: Object.freeze(categoryCounts),
    proofStatusCounts: Object.freeze(proofStatusCounts),
    completenessCounts: Object.freeze(completenessCounts),
    legacyEvidenceCount: totalLegacyEvidenceCount,
    legacyEvidenceCountByFamily: Object.freeze(diffs.reduce((counts, d) => {
      for (const [family, count] of Object.entries(d.graph?.legacyEvidenceCountByFamily ?? {})) counts[family] = (counts[family] ?? 0) + count;
      return counts;
    }, { DI: 0, ROUTE_TRANSPORT: 0, RAZOR: 0, DATA: 0, UI_JS: 0, OTHER: 0 })),
    sideBranchCount,
    sideBranchReviewCount,
    projectorByteEqualCount,
    ...(diffs.some((diff) => diff.safety) ? {
      safety: summarizeShadowSafety(diffs.filter((diff) => diff.safety).map((diff) => diff.safety))
    } : {}),
    gate: Object.freeze({
      highWrong: totalHighWrong,
      highMissing: totalHighMissing,
      expectedCorrection: anyExpectedCorrection,
      accepted: allAccepted && totalHighWrong === 0 && totalHighMissing === 0
    }),
    cases: Object.freeze(
      diffs.map((d) =>
        Object.freeze({
          caseId: d.caseId,
          file: `${d.caseId}.json`,
          category: d.category,
          legacy: d.legacy,
          graph: d.graph,
          ...(Array.isArray(d.sideBranches) ? { sideBranches: d.sideBranches } : {}),
          projectorByteEqual: d.projectorByteEqual,
          ...(d.safety ? { safety: d.safety } : {}),
          changes: d.changes,
          gate: d.gate
        })
      )
    )
  });
}

export class LegacyProjector {
  toConfMapV1(trace, graph) {
    return toConfMapV1(trace, graph);
  }

  toConfMapV1Summary(results, options = {}) {
    return toConfMapV1Summary(results, options);
  }

  computeShadowDiff(snapshot, legacyCase, promotionResult, projectedCase, options = {}) {
    return computeShadowDiff(snapshot, legacyCase, promotionResult, projectedCase, options);
  }

  static toConfMapV1(trace, graph) {
    return toConfMapV1(trace, graph);
  }

  static toConfMapV1Summary(results, options = {}) {
    return toConfMapV1Summary(results, options);
  }

  static computeShadowDiff(snapshot, legacyCase, promotionResult, projectedCase, options = {}) {
    return computeShadowDiff(snapshot, legacyCase, promotionResult, projectedCase, options);
  }
}
