import { createReadonlyCanonicalMap } from './assembler.js';
import {
  EVIDENCE_GRAPH_ERROR_CODES,
  canonicalJson,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import { sha256Hex } from './identity.js';
import {
  CLOSURE_BUDGET_V1,
  PROMOTION_POLICY_V1,
  PURE_RETURN_WHITELIST_V1,
  validatePromotionPolicy
} from './policy.js';
import {
  EXCLUSIVITY_GUARD_KINDS,
  validateExclusivityGuardKind,
  validateSha256Hex
} from './schema.js';

export const CLOSURE_BLOCKER_CODES = Object.freeze({
  CYCLE: 'UNRESOLVED_EFFECT(CYCLE)',
  MISSING_TERMINAL: 'UNRESOLVED_EFFECT(MISSING_TERMINAL)',
  PUBLISH_FANOUT: 'UNRESOLVED_EFFECT(PUBLISH_FANOUT)',
  BUDGET_EXCEEDED: 'UNRESOLVED_EFFECT(BUDGET_EXCEEDED)',
  SP_TABLE_UNVERIFIED: 'UNRESOLVED_EFFECT(SP_TABLE_UNVERIFIED)',
  INTERNAL_API_PREFIX_COLLISION: 'UNRESOLVED_EFFECT(INTERNAL_API_PREFIX_COLLISION)',
  LOCAL_UI_NETWORK_EFFECT: 'UNRESOLVED_EFFECT(LOCAL_UI_NETWORK_EFFECT)',
  PURE_RETURN_NOT_WHITELISTED: 'UNRESOLVED_EFFECT(PURE_RETURN_NOT_WHITELISTED)',
  RENDER_CLOSURE_INCOMPLETE: 'UNRESOLVED_EFFECT(RENDER_CLOSURE_INCOMPLETE)',
  WEB_ACTION_AFTER_RENDER_HTTP: 'UNRESOLVED_EFFECT(WEB_ACTION_AFTER_RENDER_HTTP)',
  AMBIGUOUS_EXCLUSIVITY_PROOF: 'UNRESOLVED_EFFECT(AMBIGUOUS_EXCLUSIVITY_PROOF)'
});

export const RENDER_EDGE_KINDS = Object.freeze([
  'RENDERS',
  'USES_LAYOUT',
  'INCLUDES_PARTIAL',
  'INVOKES_COMPONENT'
]);

export const RENDER_NODE_KINDS = Object.freeze([
  'VIEW',
  'LAYOUT',
  'PARTIAL',
  'VIEW_COMPONENT',
  'TAG_HELPER'
]);

export const DATA_EDGE_KINDS = Object.freeze([
  'QUERIES_DBSET',
  'MAPS_ENTITY',
  'MAPS_TABLE',
  'EXECUTES_SQL',
  'CALLS_PROCEDURE'
]);

export const DATA_NODE_KINDS = Object.freeze([
  'EF_CONTEXT',
  'DBSET',
  'ENTITY_CONFIG',
  'ENTITY',
  'TABLE',
  'STORED_PROCEDURE'
]);

export const HTTP_TRANSPORT_EDGE_KINDS = Object.freeze([
  'HTTP_DISPATCH',
  'REFIT_DISPATCH',
  'USES_CLIENT',
  'MATCHES_ROUTE',
  'ROUTE_TO_ACTION',
  'HANDLES_REQUEST'
]);

export const HTTP_TRANSPORT_NODE_KINDS = Object.freeze([
  'HTTP_REQUEST',
  'HTTP_CLIENT',
  'REFIT_METHOD',
  'ROUTE'
]);

export const PURE_RETURN_ALLOWED_METHODS = Object.freeze([
  'Json',
  'JsonResult',
  'Ok',
  'OkObjectResult',
  'Content',
  'ContentResult',
  'View',
  'ViewResult',
  'PartialView',
  'PartialViewResult',
  'literal',
  'parameter',
  'parametre',
  'DTO',
  'Dto'
]);

export const PURE_RETURN_ALLOWED_PAYLOADS = Object.freeze([
  'literal',
  'parameter',
  'parametre',
  'dto',
  'none',
  'void',
  'constant',
  'view',
  'partialview'
]);

const RENDER_EDGE_KIND_SET = new Set(RENDER_EDGE_KINDS);
const RENDER_NODE_KIND_SET = new Set(RENDER_NODE_KINDS);
const DATA_EDGE_KIND_SET = new Set(DATA_EDGE_KINDS);
const DATA_NODE_KIND_SET = new Set(DATA_NODE_KINDS);
const HTTP_TRANSPORT_EDGE_KIND_SET = new Set(HTTP_TRANSPORT_EDGE_KINDS);
const HTTP_TRANSPORT_NODE_KIND_SET = new Set(HTTP_TRANSPORT_NODE_KINDS);

const NORMALIZED_PURE_RETURN_METHODS = new Set(
  PURE_RETURN_ALLOWED_METHODS.map((m) => m.toLowerCase())
);
const NORMALIZED_PURE_RETURN_PAYLOADS = new Set(
  PURE_RETURN_ALLOWED_PAYLOADS.map((p) => p.toLowerCase())
);

const NETWORK_CALL_TOKEN_PATTERN =
  /(?:^|[^a-zA-Z0-9_])(?:fetch|xmlhttprequest|xhr|\$\.ajax|\$\.post|\$\.get|axios|sendbeacon|httpclient|refit)(?:[^a-zA-Z0-9_]|$)/iu;

const PUBLISH_IDENTITY_PATTERN =
  /(?:^|[.:/#])(?:Publish|PublishAsync|PublishNotification|INotificationHandler|EventBus\.Publish|IMediator\.Publish|IPublisher\.Publish)(?:\(|<|$|#|::)/u;

const TABLE_OBLIGATION_CODES = new Set([
  'REQUIRE_TABLE',
  'REQUIRE_PHYSICAL_TABLE',
  'TABLE_REQUIRED',
  'VERIFY_TABLE_EFFECT',
  'PHYSICAL_TABLE_REQUIRED'
]);

const RENDER_OBLIGATION_CODES = new Set([
  'REQUIRE_RENDER_CLOSURE',
  'VIEW_RENDER_CONTINUATION_UNVERIFIED',
  'VIEW_LAYOUT_CLOSURE_MISSING',
  'VIEW_PARTIAL_CLOSURE_MISSING',
  'VIEW_COMPONENT_CLOSURE_MISSING'
]);

const PUBLISH_OBLIGATION_CODES = new Set([
  'PUBLISH_FANOUT',
  'UNRESOLVED_PUBLISH_FANOUT',
  'PUBLISH_FANOUT_UNVERIFIED',
  'MEDIATR_PUBLISH_FANOUT'
]);

function assertValidGraph(graph, fieldPath = 'graph') {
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

function normalizeClosureArgs(arg1, arg2, arg3) {
  if (typeof arg1 === 'string' && arg2 && typeof arg2 === 'object' && arg2.nodes instanceof Map) {
    return {
      graph: arg2,
      rootNodeId: arg1,
      policy: arg3 ?? PROMOTION_POLICY_V1
    };
  }
  return {
    graph: arg1,
    rootNodeId: arg2,
    policy: arg3 ?? PROMOTION_POLICY_V1
  };
}

function getTerminalProofIds(graph, nodeId) {
  if (graph.terminalProofs instanceof Map && graph.terminalProofs.has(nodeId)) {
    return graph.terminalProofs.get(nodeId) ?? [];
  }
  const fallbackIds = [];
  for (const ev of graph.evidence.values()) {
    if (ev.subjectId === nodeId && ev.kind !== 'EXCLUSIVITY_PROOF') {
      fallbackIds.push(ev.id);
    }
  }
  fallbackIds.sort(compareCanonicalStrings);
  return fallbackIds;
}

function isStaticValidEvidence(ev, graph, visitedEv = new Set()) {
  if (!ev || typeof ev !== 'object') return false;
  if (visitedEv.has(ev.id)) return false;
  if (graph.snapshotHash && ev.snapshotHash !== graph.snapshotHash) return false;
  if (ev.kind === 'RUNTIME_OBSERVATION') return false;

  visitedEv.add(ev.id);
  for (const depId of ev.dependencies ?? []) {
    if (graph.evidence.has(depId)) {
      const depEv = graph.evidence.get(depId);
      if (!isStaticValidEvidence(depEv, graph, visitedEv)) {
        visitedEv.delete(ev.id);
        return false;
      }
    } else if (graph.edges.has(depId)) {
      const depEdge = graph.edges.get(depId);
      if (
        (depEdge.status !== 'SUPPORTED' && depEdge.status !== 'AMBIGUOUS') ||
        depEdge.kind === 'BLOCKS_PROOF' ||
        depEdge.evidence.length === 0
      ) {
        visitedEv.delete(ev.id);
        return false;
      }
      const hasStaticEdgeEv = depEdge.evidence.some((eId) => {
        const edgeEv = graph.evidence.get(eId);
        return edgeEv && isStaticValidEvidence(edgeEv, graph, new Set(visitedEv));
      });
      if (!hasStaticEdgeEv) {
        visitedEv.delete(ev.id);
        return false;
      }
    } else if (graph.nodes.has(depId)) {
      const depNode = graph.nodes.get(depId);
      if (!depNode || depNode.kind === 'UNRESOLVED_EFFECT') {
        visitedEv.delete(ev.id);
        return false;
      }
    } else {
      visitedEv.delete(ev.id);
      return false;
    }
  }
  visitedEv.delete(ev.id);
  return true;
}

function isStrictGuardEvidence(ev, graph) {
  if (!isStaticValidEvidence(ev, graph)) return false;
  if (ev.kind === 'LEGACY_MAPPER' || ev.kind === 'CONVENTION') return false;
  return true;
}

function normalizeApiPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;
  let pathPart = trimmed;
  let hostPart = null;

  const verbMatch = /^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|ANY)\s+(\S+)/iu.exec(pathPart);
  if (verbMatch) {
    pathPart = verbMatch[1];
  }

  const arrowIdx = pathPart.indexOf('->');
  if (arrowIdx !== -1) {
    pathPart = pathPart.slice(0, arrowIdx).trim();
  }
  const atIdx = pathPart.indexOf('@');
  if (atIdx !== -1 && !pathPart.includes('://')) {
    pathPart = pathPart.slice(0, atIdx).trim();
  }

  if (/^https?:\/\//iu.test(pathPart)) {
    try {
      const parsed = new URL(pathPart);
      hostPart = parsed.hostname.toLowerCase();
      pathPart = parsed.pathname;
    } catch {
      return null;
    }
  }

  const qIdx = pathPart.indexOf('?');
  if (qIdx !== -1) {
    pathPart = pathPart.slice(0, qIdx);
  }
  const hashIdx = pathPart.indexOf('#');
  if (hashIdx !== -1) {
    pathPart = pathPart.slice(0, hashIdx);
  }

  if (!pathPart.startsWith('/')) {
    return null;
  }
  const normalized = pathPart.replace(/\/+/gu, '/').replace(/\/$/u, '') || '/';
  return {
    host: hostPart,
    path: normalized.toLowerCase()
  };
}

function derivePrefixFromRoutePath(normalizedRoutePath) {
  if (!normalizedRoutePath || normalizedRoutePath === '/') return null;
  const segments = normalizedRoutePath
    .split('/')
    .filter((s) => s.length > 0 && !s.startsWith('{') && !s.startsWith(':'));
  if (segments.length === 0) return null;
  if (segments.length >= 2 && (segments[0] === 'api' || /^v\d+$/iu.test(segments[1]))) {
    const takeCount =
      segments[0] === 'api' && /^v\d+$/iu.test(segments[1])
        ? Math.min(segments.length, 3)
        : Math.min(segments.length, 2);
    return `/${segments.slice(0, takeCount).join('/')}`;
  }
  return `/${segments.slice(0, Math.min(segments.length, 2)).join('/')}`;
}

export function collectWorkspaceApiPrefixes(graph, policy = PROMOTION_POLICY_V1) {
  const prefixes = new Set();

  const addPrefix = (raw) => {
    const parsed = normalizeApiPath(raw);
    if (parsed && parsed.path !== '/') {
      prefixes.add(parsed.path);
    }
  };

  if (Array.isArray(policy?.workspaceApiPrefixes)) {
    for (const p of policy.workspaceApiPrefixes) addPrefix(p);
  }
  if (Array.isArray(policy?.internalApiPrefixes)) {
    for (const p of policy.internalApiPrefixes) addPrefix(p);
  }

  for (const node of graph.nodes.values()) {
    const attrs = node.attributes ?? {};
    if (typeof attrs.workspaceApiPrefix === 'string') addPrefix(attrs.workspaceApiPrefix);
    if (typeof attrs.internalApiPrefix === 'string') addPrefix(attrs.internalApiPrefix);
    if (typeof attrs.apiPrefix === 'string') addPrefix(attrs.apiPrefix);
    if (typeof attrs.routePrefix === 'string') addPrefix(attrs.routePrefix);

    if (node.kind === 'ROUTE') {
      for (const candidate of [attrs.template, attrs.route, attrs.path, node.canonicalIdentity]) {
        const parsed = normalizeApiPath(candidate);
        if (parsed && parsed.path !== '/') {
          prefixes.add(parsed.path);
          const derived = derivePrefixFromRoutePath(parsed.path);
          if (derived) prefixes.add(derived);
        }
      }
    }
  }

  for (const ev of graph.evidence.values()) {
    const facts = ev.facts ?? {};
    if (typeof facts.workspaceApiPrefix === 'string') addPrefix(facts.workspaceApiPrefix);
    if (typeof facts.internalApiPrefix === 'string') addPrefix(facts.internalApiPrefix);
  }

  return Array.from(prefixes).sort(compareCanonicalStrings);
}

function pathOverlapsPrefix(targetPath, prefix) {
  if (!targetPath || !prefix || prefix === '/') return false;
  if (targetPath === prefix) return true;
  return targetPath.startsWith(`${prefix}/`);
}

function extractSchemaAndTableFromIdentity(canonicalIdentity) {
  if (typeof canonicalIdentity !== 'string') return { schema: null, table: null };
  const sepIdx = canonicalIdentity.lastIndexOf('::');
  const tail = sepIdx !== -1 ? canonicalIdentity.slice(sepIdx + 2).trim() : canonicalIdentity.trim();
  if (/^TABLE\s*:\s*sp_/iu.test(tail) || /^sp_/iu.test(tail)) {
    return { schema: null, table: null, isSpMasquerade: true };
  }
  const dotParts = tail.split('.').filter((p) => p.length > 0);
  if (dotParts.length >= 2) {
    const schema = dotParts[dotParts.length - 2];
    const table = dotParts[dotParts.length - 1];
    if (/^sp_/iu.test(table)) {
      return { schema, table, isSpMasquerade: true };
    }
    return { schema, table, isSpMasquerade: false };
  }
  return { schema: null, table: dotParts[0] ?? null, isSpMasquerade: false };
}

/**
 * 1. TABLE Terminal Validator (RFC-001 §3):
 * Requires context/connection, schema, and physical table proof.
 * Rejects stored procedures masquerading as TABLE ("TABLE: sp_name").
 */
export function validateTableTerminal(node, branch, incomingEdges, proofEvidences, graph) {
  const reasonCodes = [];
  if (!node || (node.kind !== 'TABLE' && node.kind !== 'TERMINAL')) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_INVALID_NODE_KIND']
    };
  }

  const attrs = node.attributes ?? {};
  const parsedIdentity = extractSchemaAndTableFromIdentity(node.canonicalIdentity);

  if (
    parsedIdentity.isSpMasquerade ||
    attrs.isStoredProcedure === true ||
    attrs.tableKind === 'STORED_PROCEDURE' ||
    (typeof attrs.table === 'string' && /^TABLE\s*:\s*sp_|^sp_/iu.test(attrs.table.trim())) ||
    proofEvidences.some(
      (ev) =>
        ev.facts?.isStoredProcedure === true ||
        ev.facts?.tableKind === 'STORED_PROCEDURE' ||
        (typeof ev.facts?.table === 'string' && /^TABLE\s*:\s*sp_|^sp_/iu.test(ev.facts.table.trim()))
    )
  ) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.SP_TABLE_UNVERIFIED,
      reasonCodes: ['STORED_PROCEDURE_MASQUERADING_AS_TABLE']
    };
  }

  const staticProofs = proofEvidences.filter((ev) => isStaticValidEvidence(ev, graph));
  if (staticProofs.length === 0) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_STATIC_PROOF_MISSING']
    };
  }

  if (
    attrs.physicalTable === false ||
    attrs.unverifiedSchema === true ||
    attrs.missingContext === true ||
    attrs.dynamicSql === true ||
    staticProofs.some(
      (ev) =>
        ev.facts?.physicalTable === false ||
        ev.facts?.unverifiedSchema === true ||
        ev.facts?.missingContext === true ||
        ev.facts?.dynamicSql === true
    )
  ) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_SCHEMA_OR_CONTEXT_UNVERIFIED']
    };
  }

  const explicitSchemaNull =
    (Object.prototype.hasOwnProperty.call(attrs, 'schema') &&
      (attrs.schema === null || String(attrs.schema).trim() === '')) ||
    staticProofs.some(
      (ev) =>
        Object.prototype.hasOwnProperty.call(ev.facts ?? {}, 'schema') &&
        (ev.facts.schema === null || String(ev.facts.schema).trim() === '')
    );

  const explicitTableNull =
    (Object.prototype.hasOwnProperty.call(attrs, 'table') &&
      (attrs.table === null || String(attrs.table).trim() === '')) ||
    staticProofs.some(
      (ev) =>
        Object.prototype.hasOwnProperty.call(ev.facts ?? {}, 'table') &&
        (ev.facts.table === null || String(ev.facts.table).trim() === '')
    );

  if (explicitSchemaNull || explicitTableNull) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_SCHEMA_OR_NAME_NULL']
    };
  }

  const resolvedSchema =
    (typeof attrs.schema === 'string' && attrs.schema.trim()) ||
    staticProofs.map((ev) => ev.facts?.schema).find((s) => typeof s === 'string' && s.trim()) ||
    parsedIdentity.schema;

  const resolvedTable =
    (typeof attrs.table === 'string' && attrs.table.trim()) ||
    (typeof attrs.tableName === 'string' && attrs.tableName.trim()) ||
    staticProofs
      .map((ev) => ev.facts?.table ?? ev.facts?.tableName)
      .find((t) => typeof t === 'string' && t.trim()) ||
    parsedIdentity.table;

  if (!resolvedSchema || !resolvedTable) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_SCHEMA_OR_PHYSICAL_NAME_MISSING']
    };
  }

  // Check schema consistency if specified in multiple places
  if (
    typeof attrs.schema === 'string' &&
    staticProofs.some(
      (ev) => typeof ev.facts?.schema === 'string' && ev.facts.schema !== attrs.schema
    )
  ) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_SCHEMA_CONFLICT']
    };
  }

  // Check DbContext / connection consistency along incoming data edges (RFC-001 §2.2)
  const edgeContexts = incomingEdges
    .map((e) => e.scope?.dbContextId)
    .filter((v) => typeof v === 'string' && v.length > 0);
  const proofContexts = staticProofs
    .map((ev) => ev.scope?.dbContextId ?? ev.facts?.dbContextId)
    .filter((v) => typeof v === 'string' && v.length > 0);
  if (
    edgeContexts.length > 0 &&
    proofContexts.length > 0 &&
    !edgeContexts.some((ec) => proofContexts.includes(ec))
  ) {
    return {
      verified: false,
      kind: 'TABLE',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['TABLE_DBCONTEXT_MISMATCH']
    };
  }

  reasonCodes.push('TABLE_TERMINAL_VERIFIED');
  return {
    verified: true,
    kind: 'TABLE',
    maxConfidenceCap: 1.0,
    dataApplicable: true,
    blockerCode: null,
    reasonCodes: Object.freeze(reasonCodes)
  };
}

/**
 * 2. VERIFIED_EXTERNAL Terminal Validator (RFC-001 §3, Ek A Karar 5):
 * Requires positive external target proof and NO overlap with internal workspace API prefixes.
 * Rejects zero-candidates-only or missing-workspace claims.
 */
export function validateVerifiedExternalTerminal(
  node,
  branch,
  incomingEdges,
  proofEvidences,
  graph,
  policy = PROMOTION_POLICY_V1
) {
  if (!node || node.kind === 'UNRESOLVED_EFFECT') {
    return {
      verified: false,
      kind: 'VERIFIED_EXTERNAL',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['EXTERNAL_INVALID_NODE']
    };
  }

  const attrs = node.attributes ?? {};
  const staticProofs = proofEvidences.filter(
    (ev) => isStaticValidEvidence(ev, graph) && ev.kind !== 'CONVENTION'
  );
  if (staticProofs.length === 0) {
    return {
      verified: false,
      kind: 'VERIFIED_EXTERNAL',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['EXTERNAL_POSITIVE_PROOF_MISSING']
    };
  }

  if (
    attrs.zeroCandidatesOnly === true ||
    attrs.missingWorkspace === true ||
    attrs.positiveExternalProof === false ||
    staticProofs.some(
      (ev) =>
        ev.facts?.zeroCandidatesOnly === true ||
        ev.facts?.missingWorkspace === true ||
        ev.facts?.positiveExternalProof === false ||
        ev.reasonCodes?.includes('ZERO_CANDIDATES_ONLY') ||
        ev.reasonCodes?.includes('MISSING_WORKSPACE')
    )
  ) {
    return {
      verified: false,
      kind: 'VERIFIED_EXTERNAL',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['EXTERNAL_ZERO_CANDIDATES_OR_MISSING_WORKSPACE']
    };
  }

  if (
    attrs.overlapsInternalApiPrefix === true ||
    attrs.isInternalRepoRoute === true ||
    staticProofs.some(
      (ev) =>
        ev.facts?.overlapsInternalApiPrefix === true ||
        ev.facts?.isInternalRepoRoute === true
    )
  ) {
    return {
      verified: false,
      kind: 'VERIFIED_EXTERNAL',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.INTERNAL_API_PREFIX_COLLISION,
      reasonCodes: ['INTERNAL_API_PREFIX_COLLISION']
    };
  }

  const workspacePrefixes = collectWorkspaceApiPrefixes(graph, policy);
  const candidateTargets = [
    attrs.url,
    attrs.path,
    attrs.route,
    attrs.targetPath,
    attrs.endpoint,
    node.canonicalIdentity,
    ...staticProofs.flatMap((ev) => [
      ev.facts?.url,
      ev.facts?.path,
      ev.facts?.route,
      ev.facts?.targetPath,
      ev.facts?.endpoint
    ])
  ].filter((v) => typeof v === 'string' && v.length > 0);

  for (const rawTarget of candidateTargets) {
    const parsedTarget = normalizeApiPath(rawTarget);
    if (!parsedTarget) continue;
    for (const prefix of workspacePrefixes) {
      if (pathOverlapsPrefix(parsedTarget.path, prefix)) {
        return {
          verified: false,
          kind: 'VERIFIED_EXTERNAL',
          maxConfidenceCap: 0.65,
          dataApplicable: true,
          blockerCode: CLOSURE_BLOCKER_CODES.INTERNAL_API_PREFIX_COLLISION,
          reasonCodes: ['INTERNAL_API_PREFIX_COLLISION']
        };
      }
    }
  }

  const requiresDataClaim =
    attrs.requiresDataClaim === true ||
    attrs.dataApplicable === true ||
    staticProofs.some(
      (ev) => ev.facts?.requiresDataClaim === true || ev.facts?.dataApplicable === true
    );

  return {
    verified: true,
    kind: 'VERIFIED_EXTERNAL',
    maxConfidenceCap: 1.0,
    dataApplicable: requiresDataClaim,
    blockerCode: null,
    reasonCodes: Object.freeze(['VERIFIED_EXTERNAL_TERMINAL_OK'])
  };
}

/**
 * 3. LOCAL_UI_EFFECT Terminal Validator (RFC-001 §3):
 * Requires proof of absence of network/backend effects.
 * Rejects any hidden fetch / XHR / HTTP / backend dispatch on the node or branch.
 */
export function validateLocalUiEffectTerminal(
  node,
  branch,
  incomingEdges,
  proofEvidences,
  graph
) {
  const allowedNodeKinds = new Set([
    'LOCAL_EFFECT',
    'JS_HANDLER',
    'UI_ELEMENT',
    'SYMBOL',
    'METHOD',
    'TERMINAL'
  ]);
  if (!node || !allowedNodeKinds.has(node.kind)) {
    return {
      verified: false,
      kind: 'LOCAL_UI_EFFECT',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.LOCAL_UI_NETWORK_EFFECT,
      reasonCodes: ['LOCAL_UI_INVALID_NODE_KIND']
    };
  }

  const staticProofs = proofEvidences.filter((ev) => isStaticValidEvidence(ev, graph));
  if (staticProofs.length === 0) {
    return {
      verified: false,
      kind: 'LOCAL_UI_EFFECT',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['LOCAL_UI_STATIC_PROOF_MISSING']
    };
  }

  // Check all nodes and edges on this branch for any network or backend effect
  const branchNodeIds = branch?.nodeIds ?? [node.id];
  const branchEdgeIds = branch?.edgeIds ?? incomingEdges.map((e) => e.id);

  for (const eId of branchEdgeIds) {
    const edge = graph.edges.get(eId);
    if (!edge) continue;
    if (
      HTTP_TRANSPORT_EDGE_KIND_SET.has(edge.kind) ||
      DATA_EDGE_KIND_SET.has(edge.kind) ||
      edge.kind === 'EXTERNAL_BOUNDARY' ||
      edge.reasonCodes.some((r) => NETWORK_CALL_TOKEN_PATTERN.test(r)) ||
      edge.obligations.some((o) => NETWORK_CALL_TOKEN_PATTERN.test(o))
    ) {
      return {
        verified: false,
        kind: 'LOCAL_UI_EFFECT',
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.LOCAL_UI_NETWORK_EFFECT,
        reasonCodes: ['LOCAL_UI_HIDDEN_NETWORK_OR_BACKEND_EDGE']
      };
    }
  }

  for (const nId of branchNodeIds) {
    const bNode = graph.nodes.get(nId);
    if (!bNode) continue;
    if (
      HTTP_TRANSPORT_NODE_KIND_SET.has(bNode.kind) ||
      DATA_NODE_KIND_SET.has(bNode.kind) ||
      bNode.kind === 'ACTION' ||
      bNode.kind === 'EXTERNAL_SERVICE'
    ) {
      return {
        verified: false,
        kind: 'LOCAL_UI_EFFECT',
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.LOCAL_UI_NETWORK_EFFECT,
        reasonCodes: ['LOCAL_UI_BRANCH_HAS_BACKEND_NODE']
      };
    }
    const bAttrs = bNode.attributes ?? {};
    if (
      bAttrs.hasNetworkEffect === true ||
      bAttrs.hasBackendEffect === true ||
      bAttrs.hiddenFetch === true ||
      bAttrs.callsFetch === true ||
      bAttrs.networkFree === false ||
      bAttrs.noNetworkEffect === false ||
      Object.entries(bAttrs).some(
        ([, v]) =>
          typeof v === 'string' &&
          NETWORK_CALL_TOKEN_PATTERN.test(v)
      )
    ) {
      return {
        verified: false,
        kind: 'LOCAL_UI_EFFECT',
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.LOCAL_UI_NETWORK_EFFECT,
        reasonCodes: ['LOCAL_UI_HIDDEN_FETCH_DETECTED']
      };
    }
  }

  for (const ev of staticProofs) {
    const facts = ev.facts ?? {};
    if (
      facts.hasNetworkEffect === true ||
      facts.hasBackendEffect === true ||
      facts.hiddenFetch === true ||
      facts.callsFetch === true ||
      facts.networkFree === false ||
      facts.noNetworkEffect === false ||
      Object.entries(facts).some(
        ([, v]) =>
          typeof v === 'string' &&
          NETWORK_CALL_TOKEN_PATTERN.test(v)
      )
    ) {
      return {
        verified: false,
        kind: 'LOCAL_UI_EFFECT',
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.LOCAL_UI_NETWORK_EFFECT,
        reasonCodes: ['LOCAL_UI_HIDDEN_FETCH_IN_EVIDENCE']
      };
    }
  }

  return {
    verified: true,
    kind: 'LOCAL_UI_EFFECT',
    maxConfidenceCap: 1.0,
    dataApplicable: false,
    blockerCode: null,
    reasonCodes: Object.freeze(['LOCAL_UI_EFFECT_VERIFIED'])
  };
}

function isWhitelistedPureReturnToken(token, allowedMethodsSet, allowedPayloadsSet) {
  if (typeof token !== 'string' || token.trim().length === 0) return false;
  const cleaned = token.trim();
  const lower = cleaned.toLowerCase();
  if (allowedMethodsSet.has(lower) || allowedPayloadsSet.has(lower)) {
    return true;
  }
  // Support combined forms such as "Json(DTO)", "Ok(parameter)", "Content(literal)", "View(DTO)"
  const callMatch = /^([a-zA-Z0-9_]+)\s*\(\s*([a-zA-Z0-9_]*)\s*\)$/u.exec(cleaned);
  if (callMatch) {
    const methodPart = callMatch[1].toLowerCase();
    const argPart = callMatch[2].toLowerCase();
    if (!allowedMethodsSet.has(methodPart)) return false;
    if (argPart.length === 0) return true;
    return allowedPayloadsSet.has(argPart);
  }
  return false;
}

/**
 * 4. PURE_RETURN Terminal Validator (RFC-001 §3, Ek A Karar 6):
 * Whitelist: Json / Ok / Content / View (+ PartialView) + literal / parameter / DTO.
 * Rejects metadata-only / DLL body-less nodes, non-whitelisted return kinds,
 * and unclosed View()/PartialView() render chains or rendered components with HTTP/Refit ending at WEB_ACTION.
 */
export function validatePureReturnTerminal(
  node,
  branch,
  incomingEdges,
  proofEvidences,
  graph,
  policy = PROMOTION_POLICY_V1
) {
  if (!node || node.kind === 'UNRESOLVED_EFFECT') {
    return {
      verified: false,
      kind: 'PURE_RETURN',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['PURE_RETURN_INVALID_NODE']
    };
  }

  const attrs = node.attributes ?? {};

  // RFC-001 §3: metadata-only / DLL body'siz saf dönüş ispatı yoktur.
  if (
    node.location === null ||
    attrs.metadataOnly === true ||
    attrs.hasSourceBody === false
  ) {
    return {
      verified: false,
      kind: 'PURE_RETURN',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.PURE_RETURN_NOT_WHITELISTED,
      reasonCodes: ['PURE_RETURN_METADATA_ONLY_FORBIDDEN']
    };
  }

  const staticProofs = proofEvidences.filter(
    (ev) => isStaticValidEvidence(ev, graph) && ev.kind !== 'METADATA'
  );
  if (staticProofs.length === 0) {
    return {
      verified: false,
      kind: 'PURE_RETURN',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['PURE_RETURN_STATIC_SOURCE_PROOF_MISSING']
    };
  }

  if (
    attrs.whitelisted === false ||
    attrs.hasSideEffect === true ||
    staticProofs.some(
      (ev) =>
        ev.facts?.whitelisted === false ||
        ev.facts?.hasSideEffect === true ||
        ev.facts?.metadataOnly === true
    )
  ) {
    return {
      verified: false,
      kind: 'PURE_RETURN',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.PURE_RETURN_NOT_WHITELISTED,
      reasonCodes: ['PURE_RETURN_SIDE_EFFECT_OR_NON_WHITELISTED']
    };
  }

  const customMethods = Array.isArray(policy?.pureReturnWhitelist?.methods)
    ? new Set(policy.pureReturnWhitelist.methods.map((m) => String(m).toLowerCase()))
    : NORMALIZED_PURE_RETURN_METHODS;
  const customPayloads = Array.isArray(policy?.pureReturnWhitelist?.payloads)
    ? new Set(policy.pureReturnWhitelist.payloads.map((p) => String(p).toLowerCase()))
    : NORMALIZED_PURE_RETURN_PAYLOADS;

  const returnKindCandidates = [
    attrs.returnKind,
    attrs.returnMethod,
    attrs.returnType,
    attrs.returnExpression,
    ...staticProofs.flatMap((ev) => [
      ev.facts?.returnKind,
      ev.facts?.returnMethod,
      ev.facts?.returnType,
      ev.facts?.returnExpression
    ])
  ].filter((v) => v !== undefined && v !== null);

  for (const candidate of returnKindCandidates) {
    if (
      typeof candidate !== 'string' ||
      !isWhitelistedPureReturnToken(candidate, customMethods, customPayloads)
    ) {
      return {
        verified: false,
        kind: 'PURE_RETURN',
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.PURE_RETURN_NOT_WHITELISTED,
        reasonCodes: ['PURE_RETURN_METHOD_NOT_WHITELISTED']
      };
    }
  }

  const payloadCandidates = [
    attrs.payloadKind,
    attrs.returnValueKind,
    attrs.argumentKind,
    ...staticProofs.flatMap((ev) => [
      ev.facts?.payloadKind,
      ev.facts?.returnValueKind,
      ev.facts?.argumentKind
    ])
  ].filter((v) => v !== undefined && v !== null);

  for (const payload of payloadCandidates) {
    if (
      typeof payload !== 'string' ||
      !customPayloads.has(payload.trim().toLowerCase())
    ) {
      return {
        verified: false,
        kind: 'PURE_RETURN',
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.PURE_RETURN_NOT_WHITELISTED,
        reasonCodes: ['PURE_RETURN_PAYLOAD_NOT_WHITELISTED']
      };
    }
  }

  // RFC-001 §3: return View()/PartialView() render closure is mandatory;
  // an ACTION node returning View/PartialView cannot itself be the final PURE_RETURN leaf.
  const isViewReturnOnAction =
    node.kind === 'ACTION' &&
    (attrs.returnsView === true ||
      returnKindCandidates.some((c) =>
        /^(?:view|viewresult|partialview|partialviewresult)(?:\(.*\))?$/iu.test(String(c).trim())
      ));
  if (isViewReturnOnAction) {
    return {
      verified: false,
      kind: 'PURE_RETURN',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.RENDER_CLOSURE_INCOMPLETE,
      reasonCodes: ['VIEW_RENDER_CONTINUATION_UNVERIFIED']
    };
  }

  // RFC-001 §3: If a rendered component has HTTP/Refit, the final link cannot be WEB_ACTION (ACTION).
  const branchNodeIds = branch?.nodeIds ?? [node.id];
  const branchEdgeIds = branch?.edgeIds ?? incomingEdges.map((e) => e.id);
  const hasRenderedComponentInBranch =
    branchNodeIds.some((nId) => {
      const n = graph.nodes.get(nId);
      return n ? RENDER_NODE_KIND_SET.has(n.kind) : false;
    }) ||
    branchEdgeIds.some((eId) => {
      const e = graph.edges.get(eId);
      return e ? RENDER_EDGE_KIND_SET.has(e.kind) : false;
    });

  const hasHttpOrRefitAfterRender = (() => {
    let seenRender = false;
    for (let i = 0; i < branchNodeIds.length; i++) {
      const n = graph.nodes.get(branchNodeIds[i]);
      if (n && RENDER_NODE_KIND_SET.has(n.kind)) {
        seenRender = true;
      }
      if (
        seenRender &&
        n &&
        (n.kind === 'HTTP_CLIENT' ||
          n.kind === 'REFIT_METHOD' ||
          n.kind === 'HTTP_REQUEST' ||
          n.attributes?.hasHttpCall === true ||
          n.attributes?.hasRefitCall === true)
      ) {
        return true;
      }
      if (i < branchEdgeIds.length) {
        const e = graph.edges.get(branchEdgeIds[i]);
        if (e && RENDER_EDGE_KIND_SET.has(e.kind)) {
          seenRender = true;
        }
        if (
          seenRender &&
          e &&
          (e.kind === 'HTTP_DISPATCH' ||
            e.kind === 'REFIT_DISPATCH' ||
            e.kind === 'USES_CLIENT')
        ) {
          return true;
        }
      }
    }
    return false;
  })();

  if (
    hasRenderedComponentInBranch &&
    hasHttpOrRefitAfterRender &&
    (node.kind === 'ACTION' ||
      RENDER_NODE_KIND_SET.has(node.kind) ||
      attrs.linkKind === 'WEB_ACTION')
  ) {
    return {
      verified: false,
      kind: 'PURE_RETURN',
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.WEB_ACTION_AFTER_RENDER_HTTP,
      reasonCodes: ['RENDERED_COMPONENT_HTTP_CANNOT_END_AT_WEB_ACTION']
    };
  }

  return {
    verified: true,
    kind: 'PURE_RETURN',
    maxConfidenceCap: 1.0,
    dataApplicable: false,
    blockerCode: null,
    reasonCodes: Object.freeze(['PURE_RETURN_TERMINAL_VERIFIED'])
  };
}

function branchRequiresPhysicalTable(branch, graph, policy) {
  if (policy?.requirePhysicalTable === true) {
    return true;
  }
  const nodeIds = branch?.nodeIds ?? [];
  const edgeIds = branch?.edgeIds ?? [];

  for (const nId of nodeIds) {
    const n = graph.nodes.get(nId);
    if (!n) continue;
    const attrs = n.attributes ?? {};
    if (
      attrs.requiresTable === true ||
      attrs.requirePhysicalTable === true ||
      attrs.tableRequired === true
    ) {
      return true;
    }
    if (
      n.kind === 'EF_CONTEXT' ||
      n.kind === 'DBSET' ||
      n.kind === 'ENTITY_CONFIG' ||
      n.kind === 'ENTITY'
    ) {
      return true;
    }
    const oblCodes = graph.obligations.get(nId) ?? [];
    if (oblCodes.some((c) => TABLE_OBLIGATION_CODES.has(c))) {
      return true;
    }
  }

  for (const eId of edgeIds) {
    const e = graph.edges.get(eId);
    if (!e) continue;
    if (e.kind === 'QUERIES_DBSET' || e.kind === 'MAPS_ENTITY') {
      return true;
    }
    if (e.obligations.some((c) => TABLE_OBLIGATION_CODES.has(c))) {
      return true;
    }
    const oblCodes = graph.obligations.get(eId) ?? [];
    if (oblCodes.some((c) => TABLE_OBLIGATION_CODES.has(c))) {
      return true;
    }
    for (const evId of e.evidence) {
      const ev = graph.evidence.get(evId);
      if (
        ev &&
        (ev.facts?.requiresTable === true || ev.facts?.requirePhysicalTable === true)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 5. STORED_PROCEDURE_BOUNDARY Terminal Validator (RFC-001 §3, Ek A Karar 1):
 * Accepted terminal with cap <= 0.92 ("SP sınırı" in panel),
 * but does NOT verify physical TABLE effect and does NOT grant completeness
 * on a branch that requires a physical TABLE.
 */
export function validateStoredProcedureBoundaryTerminal(
  node,
  branch,
  incomingEdges,
  proofEvidences,
  graph,
  policy = PROMOTION_POLICY_V1
) {
  if (!node || node.kind === 'UNRESOLVED_EFFECT') {
    return {
      verified: false,
      kind: 'STORED_PROCEDURE_BOUNDARY',
      panelLabel: 'SP sınırı',
      verifiesTableEffect: false,
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['SP_BOUNDARY_INVALID_NODE']
    };
  }

  const attrs = node.attributes ?? {};
  const staticProofs = proofEvidences.filter((ev) => isStaticValidEvidence(ev, graph));
  if (staticProofs.length === 0) {
    return {
      verified: false,
      kind: 'STORED_PROCEDURE_BOUNDARY',
      panelLabel: 'SP sınırı',
      verifiesTableEffect: false,
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['SP_BOUNDARY_STATIC_PROOF_MISSING']
    };
  }

  if (
    attrs.dynamicSql === true ||
    attrs.unverifiedProcedure === true ||
    staticProofs.some(
      (ev) =>
        ev.facts?.dynamicSql === true ||
        ev.facts?.dynamicProcedureName === true ||
        ev.facts?.unverifiedProcedure === true
    )
  ) {
    return {
      verified: false,
      kind: 'STORED_PROCEDURE_BOUNDARY',
      panelLabel: 'SP sınırı',
      verifiesTableEffect: false,
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: ['SP_BOUNDARY_DYNAMIC_OR_UNVERIFIED']
    };
  }

  if (branchRequiresPhysicalTable(branch, graph, policy)) {
    return {
      verified: false,
      kind: 'STORED_PROCEDURE_BOUNDARY',
      panelLabel: 'SP sınırı',
      verifiesTableEffect: false,
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.SP_TABLE_UNVERIFIED,
      reasonCodes: ['STORED_PROCEDURE_TABLE_EFFECT_UNVERIFIED']
    };
  }

  return {
    verified: true,
    kind: 'STORED_PROCEDURE_BOUNDARY',
    panelLabel: 'SP sınırı',
    verifiesTableEffect: false,
    maxConfidenceCap: 0.92,
    dataApplicable: true,
    blockerCode: null,
    reasonCodes: Object.freeze(['STORED_PROCEDURE_BOUNDARY_VERIFIED'])
  };
}

export function validateTerminalNode(
  nodeId,
  branch,
  graph,
  policy = PROMOTION_POLICY_V1,
  incomingEdges = []
) {
  const node = graph.nodes.get(nodeId);
  const terminalKind = graph.terminals.get(nodeId) ?? null;
  if (!node || !terminalKind) {
    return Object.freeze({
      branchId: branch?.branchId ?? null,
      nodeId,
      terminalId: null,
      kind: null,
      verified: false,
      maxConfidenceCap: 0.65,
      dataApplicable: true,
      blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
      reasonCodes: Object.freeze([CLOSURE_BLOCKER_CODES.MISSING_TERMINAL])
    });
  }

  const proofIds = getTerminalProofIds(graph, nodeId);
  const proofEvidences = proofIds
    .map((id) => graph.evidence.get(id))
    .filter((ev) => ev !== undefined);

  let evaluation;
  switch (terminalKind) {
    case 'TABLE':
      evaluation = validateTableTerminal(node, branch, incomingEdges, proofEvidences, graph);
      break;
    case 'VERIFIED_EXTERNAL':
      evaluation = validateVerifiedExternalTerminal(
        node,
        branch,
        incomingEdges,
        proofEvidences,
        graph,
        policy
      );
      break;
    case 'LOCAL_UI_EFFECT':
      evaluation = validateLocalUiEffectTerminal(
        node,
        branch,
        incomingEdges,
        proofEvidences,
        graph
      );
      break;
    case 'PURE_RETURN':
      evaluation = validatePureReturnTerminal(
        node,
        branch,
        incomingEdges,
        proofEvidences,
        graph,
        policy
      );
      break;
    case 'STORED_PROCEDURE_BOUNDARY':
      evaluation = validateStoredProcedureBoundaryTerminal(
        node,
        branch,
        incomingEdges,
        proofEvidences,
        graph,
        policy
      );
      break;
    default:
      evaluation = {
        verified: false,
        kind: terminalKind,
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
        reasonCodes: ['UNKNOWN_TERMINAL_KIND']
      };
      break;
  }

  return Object.freeze({
    branchId: branch?.branchId ?? null,
    nodeId,
    terminalId: evaluation.verified ? nodeId : null,
    kind: terminalKind,
    verified: evaluation.verified,
    ...(evaluation.panelLabel ? { panelLabel: evaluation.panelLabel } : {}),
    ...(typeof evaluation.verifiesTableEffect === 'boolean'
      ? { verifiesTableEffect: evaluation.verifiesTableEffect }
      : {}),
    maxConfidenceCap: evaluation.maxConfidenceCap,
    dataApplicable: evaluation.dataApplicable,
    blockerCode: evaluation.blockerCode,
    reasonCodes: Object.freeze([...evaluation.reasonCodes])
  });
}

function prevalidateExclusivityFacts(graph) {
  for (const [evId, ev] of graph.evidence.entries()) {
    const facts = ev.facts ?? {};
    if (ev.kind === 'EXCLUSIVITY_PROOF') {
      if (
        typeof facts.groupId !== 'string' ||
        facts.groupId.trim().length === 0 ||
        facts.groupId.trim() !== facts.groupId
      ) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
          'EXCLUSIVITY_PROOF requires non-empty facts.groupId.',
          `evidence[${evId}].facts.groupId`
        );
      }
      validateExclusivityGuardKind(
        facts.guardKind,
        `evidence[${evId}].facts.guardKind`
      );
      validateSha256Hex(
        facts.chosenEdgeId,
        `evidence[${evId}].facts.chosenEdgeId`
      );
    } else if (Object.prototype.hasOwnProperty.call(facts, 'guardKind')) {
      validateExclusivityGuardKind(
        facts.guardKind,
        `evidence[${evId}].facts.guardKind`
      );
    }
  }

  for (const [nodeId, node] of graph.nodes.entries()) {
    const attrs = node.attributes ?? {};
    if (Object.prototype.hasOwnProperty.call(attrs, 'guardKind') && attrs.guardKind !== null) {
      validateExclusivityGuardKind(
        attrs.guardKind,
        `nodes[${nodeId}].attributes.guardKind`
      );
    }
  }
}

function detectEdgeExplicitGroupId(edge, graph) {
  for (const evId of edge.evidence) {
    const ev = graph.evidence.get(evId);
    if (!ev) continue;
    if (typeof ev.facts?.groupId === 'string' && ev.facts.groupId.trim().length > 0) {
      return ev.facts.groupId.trim();
    }
    if (typeof ev.facts?.anyGroupId === 'string' && ev.facts.anyGroupId.trim().length > 0) {
      return ev.facts.anyGroupId.trim();
    }
  }

  for (const code of [...edge.obligations, ...edge.reasonCodes]) {
    const match = /^(?:ANY_GROUP|EXCLUSIVITY_GROUP|GROUP|ANY):(.+)$/u.exec(code);
    if (match && match[1].trim().length > 0) {
      return match[1].trim();
    }
  }

  const toNode = graph.nodes.get(edge.to);
  if (toNode) {
    const toAttrs = toNode.attributes ?? {};
    if (typeof toAttrs.groupId === 'string' && toAttrs.groupId.trim().length > 0) {
      return toAttrs.groupId.trim();
    }
    if (typeof toAttrs.anyGroupId === 'string' && toAttrs.anyGroupId.trim().length > 0) {
      return toAttrs.anyGroupId.trim();
    }
  }

  return null;
}

/**
 * Resolves ANY exclusivity groups at `node` using positive `EXCLUSIVITY_PROOF` evidence.
 * Unproven ANY groups behave identically to ALL (all branches remain mandatory).
 */
function resolveNodeOutgoingEdges(node, outgoingEdges, graph) {
  if (outgoingEdges.length <= 1) {
    return {
      activeEdges: outgoingEdges,
      blockers: []
    };
  }

  const outgoingEdgeIdSet = new Set(outgoingEdges.map((e) => e.id));
  const outgoingToNodeIdSet = new Set(outgoingEdges.map((e) => e.to));

  // Collect all EXCLUSIVITY_PROOF records relevant to this node's outgoing edges
  const relevantProofs = [];
  for (const ev of graph.evidence.values()) {
    if (ev.kind !== 'EXCLUSIVITY_PROOF') continue;
    const chosenEdgeId = ev.facts?.chosenEdgeId;
    const relatesToNode =
      ev.subjectId === node.id ||
      outgoingEdgeIdSet.has(chosenEdgeId) ||
      outgoingToNodeIdSet.has(ev.subjectId) ||
      outgoingEdges.some((e) => e.evidence.includes(ev.id));
    if (relatesToNode) {
      relevantProofs.push(ev);
    }
  }
  relevantProofs.sort((a, b) => compareCanonicalStrings(a.id, b.id));

  // Group edges by explicit groupId
  const explicitGroupByEdgeId = new Map();
  const edgesByGroup = new Map();
  for (const edge of outgoingEdges) {
    const gId = detectEdgeExplicitGroupId(edge, graph);
    if (gId) {
      explicitGroupByEdgeId.set(edge.id, gId);
      if (!edgesByGroup.has(gId)) {
        edgesByGroup.set(gId, []);
      }
      edgesByGroup.get(gId).push(edge);
    }
  }

  // Also register groupIds from EXCLUSIVITY_PROOF facts
  for (const proof of relevantProofs) {
    const gId = proof.facts.groupId;
    if (!edgesByGroup.has(gId)) {
      edgesByGroup.set(gId, []);
    }
    const existingGroupEdges = edgesByGroup.get(gId);
    if (existingGroupEdges.length < 2) {
      // If sibling edges weren't explicitly tagged with groupId, include all functional outgoing edges
      // that don't belong to a different explicit group.
      for (const edge of outgoingEdges) {
        if (edge.kind === 'BLOCKS_PROOF') continue;
        const otherGroup = explicitGroupByEdgeId.get(edge.id);
        if (!otherGroup || otherGroup === gId) {
          if (!existingGroupEdges.some((e) => e.id === edge.id)) {
            existingGroupEdges.push(edge);
          }
        }
      }
    }
  }

  if (edgesByGroup.size === 0) {
    return {
      activeEdges: outgoingEdges,
      blockers: []
    };
  }

  const excludedEdgeIds = new Set();
  const blockers = [];

  const sortedGroupIds = Array.from(edgesByGroup.keys()).sort(compareCanonicalStrings);
  for (const groupId of sortedGroupIds) {
    const groupEdges = edgesByGroup.get(groupId);
    if (groupEdges.length < 2) continue;

    const groupEdgeIdSet = new Set(groupEdges.map((e) => e.id));
    const groupProofs = relevantProofs.filter((ev) => ev.facts.groupId === groupId);

    const validChosenEdgeIds = new Set();
    for (const proof of groupProofs) {
      const chosenEdgeId = proof.facts.chosenEdgeId;
      if (!groupEdgeIdSet.has(chosenEdgeId)) {
        continue;
      }
      if (!Array.isArray(proof.dependencies) || proof.dependencies.length === 0) {
        continue;
      }
      const allDepsValid = proof.dependencies.every((depId) => {
        if (graph.evidence.has(depId)) {
          return isStrictGuardEvidence(graph.evidence.get(depId), graph);
        }
        if (graph.edges.has(depId)) {
          const depEdge = graph.edges.get(depId);
          return (
            depEdge.status === 'SUPPORTED' &&
            depEdge.kind !== 'BLOCKS_PROOF' &&
            depEdge.evidence.some((eId) => {
              const ev = graph.evidence.get(eId);
              return ev && isStrictGuardEvidence(ev, graph);
            })
          );
        }
        return false;
      });
      if (!allDepsValid) {
        continue;
      }
      validChosenEdgeIds.add(chosenEdgeId);
    }

    if (validChosenEdgeIds.size === 1) {
      const [chosenId] = Array.from(validChosenEdgeIds);
      for (const edge of groupEdges) {
        if (edge.id !== chosenId) {
          excludedEdgeIds.add(edge.id);
        }
      }
    } else if (validChosenEdgeIds.size > 1) {
      // Conflicting EXCLUSIVITY_PROOF records choosing different edges -> fail closed (ALL + blocker)
      blockers.push({
        code: CLOSURE_BLOCKER_CODES.AMBIGUOUS_EXCLUSIVITY_PROOF,
        reasonCode: CLOSURE_BLOCKER_CODES.AMBIGUOUS_EXCLUSIVITY_PROOF,
        kind: 'BLOCKS_PROOF',
        effectKind: 'UNRESOLVED_EFFECT',
        reason: 'AMBIGUOUS_EXCLUSIVITY_PROOF',
        nodeId: node.id,
        edgeId: null,
        branchId: null,
        reasonCodes: Object.freeze([
          'BLOCKS_PROOF',
          'UNRESOLVED_EFFECT',
          CLOSURE_BLOCKER_CODES.AMBIGUOUS_EXCLUSIVITY_PROOF
        ])
      });
    }
    // If validChosenEdgeIds.size === 0: unproven ANY group behaves as ALL (no edges excluded).
  }

  const activeEdges = outgoingEdges.filter((e) => !excludedEdgeIds.has(e.id));
  return {
    activeEdges,
    blockers
  };
}

function isPublishDispatchNode(node, outgoingEdges, graph) {
  const attrs = node.attributes ?? {};
  if (
    attrs.isPublish === true ||
    attrs.publishFanout === true ||
    attrs.mediatorPublish === true ||
    attrs.eventBusPublish === true ||
    attrs.dispatchKind === 'PUBLISH'
  ) {
    return true;
  }
  if (PUBLISH_IDENTITY_PATTERN.test(node.canonicalIdentity)) {
    return true;
  }
  const nodeObls = graph.obligations.get(node.id) ?? [];
  if (nodeObls.some((c) => PUBLISH_OBLIGATION_CODES.has(c))) {
    return true;
  }
  for (const edge of outgoingEdges) {
    if (
      edge.reasonCodes.some((c) => PUBLISH_OBLIGATION_CODES.has(c) || c === 'MEDIATR_PUBLISH') ||
      edge.obligations.some((c) => PUBLISH_OBLIGATION_CODES.has(c))
    ) {
      return true;
    }
    for (const evId of edge.evidence) {
      const ev = graph.evidence.get(evId);
      if (ev && (ev.facts?.isPublish === true || ev.facts?.publishFanout === true)) {
        return true;
      }
    }
  }
  return false;
}

function evaluatePublishFanoutAtNode(node, activeEdges, graph) {
  if (!isPublishDispatchNode(node, activeEdges, graph)) {
    return { isPublish: false, verified: true, reasonCodes: [] };
  }

  const attrs = node.attributes ?? {};
  const functionalEdges = activeEdges.filter((e) => e.kind !== 'BLOCKS_PROOF');
  const nodeObls = graph.obligations.get(node.id) ?? [];

  if (
    attrs.openFanout === true ||
    attrs.unverifiedSubscribers === true ||
    attrs.allHandlersVerified === false ||
    attrs.closedHandlerSet === false ||
    nodeObls.includes('UNRESOLVED_PUBLISH_FANOUT') ||
    nodeObls.includes('PUBLISH_FANOUT_UNVERIFIED')
  ) {
    return {
      isPublish: true,
      verified: false,
      reasonCodes: ['PUBLISH_FANOUT_OPEN_OR_UNVERIFIED']
    };
  }

  if (functionalEdges.length === 0) {
    return {
      isPublish: true,
      verified: false,
      reasonCodes: ['PUBLISH_FANOUT_NO_HANDLERS']
    };
  }

  const expectedCount =
    attrs.expectedHandlers ?? attrs.handlerCount ?? attrs.subscriberCount ?? null;
  if (typeof expectedCount === 'number' && functionalEdges.length !== expectedCount) {
    return {
      isPublish: true,
      verified: false,
      reasonCodes: ['PUBLISH_FANOUT_HANDLER_COUNT_MISMATCH']
    };
  }

  // Every handler edge must be SUPPORTED and backed by static evidence
  for (const edge of functionalEdges) {
    if (edge.status !== 'SUPPORTED' || edge.evidence.length === 0) {
      return {
        isPublish: true,
        verified: false,
        reasonCodes: ['PUBLISH_FANOUT_HANDLER_EDGE_UNSUPPORTED']
      };
    }
    const edgeEvs = edge.evidence
      .map((id) => graph.evidence.get(id))
      .filter((ev) => ev !== undefined);
    const hasStatic = edgeEvs.some((ev) => isStaticValidEvidence(ev, graph));
    if (!hasStatic) {
      return {
        isPublish: true,
        verified: false,
        reasonCodes: ['PUBLISH_FANOUT_HANDLER_STATIC_PROOF_MISSING']
      };
    }
    if (
      edgeEvs.some(
        (ev) => ev.facts?.openFanout === true || ev.facts?.closedHandlerSet === false
      )
    ) {
      return {
        isPublish: true,
        verified: false,
        reasonCodes: ['PUBLISH_FANOUT_EVIDENCE_UNCLOSED']
      };
    }
  }

  // Multi-handler Publish / MediatR notification requires closed-world or explicit closed handler set proof
  if (functionalEdges.length > 1 || attrs.publishFanout === true || attrs.mediatorPublish === true) {
    const nodeEvs = [];
    for (const ev of graph.evidence.values()) {
      if (
        ev.subjectId === node.id ||
        functionalEdges.some((e) => e.to === ev.subjectId || e.evidence.includes(ev.id))
      ) {
        nodeEvs.push(ev);
      }
    }
    const hasClosedProof =
      attrs.closedHandlerSet === true ||
      attrs.allHandlersVerified === true ||
      nodeEvs.some(
        (ev) =>
          isStaticValidEvidence(ev, graph) &&
          (ev.kind === 'CLOSED_WORLD' ||
            ev.facts?.closedHandlerSet === true ||
            ev.facts?.allHandlersResolved === true ||
            ev.facts?.uniqueReachableHandlers === true)
      );
    if (!hasClosedProof) {
      return {
        isPublish: true,
        verified: false,
        reasonCodes: ['PUBLISH_FANOUT_CLOSED_WORLD_PROOF_MISSING']
      };
    }
  }

  return {
    isPublish: true,
    verified: true,
    reasonCodes: ['PUBLISH_FANOUT_VERIFIED']
  };
}

function evaluateRenderObligationsAtNode(node, activeEdges, graph) {
  const attrs = node.attributes ?? {};
  const nodeObls = graph.obligations.get(node.id) ?? [];

  if (
    attrs.missingLayout === true ||
    attrs.missingPartial === true ||
    attrs.missingComponent === true ||
    attrs.dynamicView === true ||
    attrs.unverifiedRenderChild === true ||
    nodeObls.some((c) => RENDER_OBLIGATION_CODES.has(c))
  ) {
    return {
      verified: false,
      reasonCodes: ['VIEW_RENDER_CONTINUATION_UNVERIFIED']
    };
  }

  if (
    RENDER_NODE_KIND_SET.has(node.kind) &&
    attrs.requiresLayout === true &&
    attrs.layout !== null &&
    !activeEdges.some((e) => e.kind === 'USES_LAYOUT')
  ) {
    return {
      verified: false,
      reasonCodes: ['VIEW_LAYOUT_CLOSURE_MISSING']
    };
  }

  if (
    RENDER_NODE_KIND_SET.has(node.kind) &&
    (attrs.hasHttpCall === true ||
      attrs.hasRefitCall === true ||
      attrs.dispatchesHttp === true) &&
    !activeEdges.some(
      (e) =>
        e.kind === 'HTTP_DISPATCH' ||
        e.kind === 'REFIT_DISPATCH' ||
        e.kind === 'USES_CLIENT'
    )
  ) {
    return {
      verified: false,
      reasonCodes: ['RENDERED_COMPONENT_HTTP_DISPATCH_MISSING']
    };
  }

  if (
    node.kind === 'ACTION' &&
    (attrs.returnsView === true ||
      attrs.returnKind === 'View' ||
      attrs.returnKind === 'PartialView' ||
      attrs.returnMethod === 'View' ||
      attrs.returnMethod === 'PartialView') &&
    !activeEdges.some((e) => RENDER_EDGE_KIND_SET.has(e.kind))
  ) {
    return {
      verified: false,
      reasonCodes: ['ACTION_VIEW_RENDER_EDGE_MISSING']
    };
  }

  return { verified: true, reasonCodes: [] };
}

/**
 * Tarjan's Strongly Connected Components (SCC) on the active reachable subgraph.
 */
function findCyclicNodesInActiveGraph(rootNodeId, activeOutgoingByNode) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cyclicNodeIds = new Set();
  const sccByNode = new Map();

  function strongConnect(nodeId) {
    indices.set(nodeId, index);
    lowlink.set(nodeId, index);
    index++;
    stack.push(nodeId);
    onStack.add(nodeId);

    const edges = activeOutgoingByNode.get(nodeId) ?? [];
    for (const edge of edges) {
      const targetId = edge.to;
      if (!indices.has(targetId)) {
        strongConnect(targetId);
        lowlink.set(nodeId, Math.min(lowlink.get(nodeId), lowlink.get(targetId)));
      } else if (onStack.has(targetId)) {
        lowlink.set(nodeId, Math.min(lowlink.get(nodeId), indices.get(targetId)));
      }
    }

    if (lowlink.get(nodeId) === indices.get(nodeId)) {
      const scc = [];
      while (stack.length > 0) {
        const w = stack.pop();
        onStack.delete(w);
        scc.push(w);
        if (w === nodeId) break;
      }
      scc.sort(compareCanonicalStrings);
      const frozenScc = Object.freeze(scc);
      const hasSelfLoop =
        scc.length === 1 &&
        (activeOutgoingByNode.get(scc[0]) ?? []).some((e) => e.to === scc[0]);
      if (scc.length > 1 || hasSelfLoop) {
        for (const memberId of scc) {
          cyclicNodeIds.add(memberId);
          sccByNode.set(memberId, frozenScc);
        }
      }
    }
  }

  strongConnect(rootNodeId);
  return { cyclicNodeIds, sccByNode };
}

function createBlockerRecord({
  code,
  reason,
  nodeId,
  edgeId = null,
  branchId = null,
  extraReasonCodes = []
}) {
  const combinedCodes = Array.from(
    new Set(['BLOCKS_PROOF', 'UNRESOLVED_EFFECT', code, reason, ...extraReasonCodes])
  ).sort(compareCanonicalStrings);

  return Object.freeze({
    code,
    reasonCode: code,
    kind: 'BLOCKS_PROOF',
    effectKind: 'UNRESOLVED_EFFECT',
    reason,
    nodeId,
    edgeId,
    branchId,
    reasonCodes: Object.freeze(combinedCodes)
  });
}

function createReadonlyTerminalsByBranchMap(entries) {
  const sorted = Array.from(entries).sort((a, b) => compareCanonicalStrings(a[0], b[0]));
  const map = new Map(sorted);
  const throwMutate = () => {
    throw new TypeError('terminalsByBranch Map is read-only and cannot be mutated.');
  };
  Object.defineProperties(map, {
    set: { value: throwMutate, writable: false, configurable: false },
    delete: { value: throwMutate, writable: false, configurable: false },
    clear: { value: throwMutate, writable: false, configurable: false }
  });
  for (const [k, v] of sorted) {
    if (!Object.prototype.hasOwnProperty.call(map, k)) {
      Object.defineProperty(map, k, {
        value: v,
        enumerable: true,
        writable: false,
        configurable: false
      });
    }
  }
  return Object.freeze(map);
}

/**
 * RFC-001 §3 & §2.1: Effect Closure (`computeEffectClosure`)
 */
export function computeEffectClosure(arg1, arg2, arg3 = undefined) {
  const { graph, rootNodeId, policy } = normalizeClosureArgs(arg1, arg2, arg3);
  assertValidGraph(graph, 'graph');
  validateSha256Hex(rootNodeId, 'rootNodeId');
  validatePromotionPolicy(policy, 'policy');
  prevalidateExclusivityFacts(graph);

  const rootNode = graph.nodes.get(rootNodeId);
  if (!rootNode) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
      `rootNodeId "${rootNodeId}" does not exist in EvidenceGraph.`,
      'rootNodeId'
    );
  }

  const maxNodes = policy.maxNodes ?? policy.budget?.maxNodes ?? CLOSURE_BUDGET_V1.maxNodes;
  const maxEdges = policy.maxEdges ?? policy.budget?.maxEdges ?? CLOSURE_BUDGET_V1.maxEdges;
  const maxBranches = policy.budget?.maxBranches ?? Math.max(maxEdges, 1024);

  // Build canonical sorted outgoing and incoming edge maps
  const rawOutgoingByNode = new Map();
  const incomingByNode = new Map();
  for (const nodeId of graph.nodes.keys()) {
    rawOutgoingByNode.set(nodeId, []);
    incomingByNode.set(nodeId, []);
  }
  for (const edge of graph.edges.values()) {
    rawOutgoingByNode.get(edge.from)?.push(edge);
    incomingByNode.get(edge.to)?.push(edge);
  }
  for (const list of rawOutgoingByNode.values()) {
    list.sort((a, b) => compareCanonicalStrings(a.id, b.id));
  }
  for (const list of incomingByNode.values()) {
    list.sort((a, b) => compareCanonicalStrings(a.id, b.id));
  }

  // Resolve ANY exclusivity groups at each node
  const activeOutgoingByNode = new Map();
  const preBlockers = [];
  for (const [nodeId, node] of graph.nodes.entries()) {
    const rawOutgoing = rawOutgoingByNode.get(nodeId) ?? [];
    const { activeEdges, blockers } = resolveNodeOutgoingEdges(node, rawOutgoing, graph);
    activeOutgoingByNode.set(nodeId, activeEdges);
    for (const b of blockers) {
      preBlockers.push(b);
    }
  }

  // Run Tarjan's SCC on the active graph from rootNodeId
  const { cyclicNodeIds, sccByNode } = findCyclicNodesInActiveGraph(
    rootNodeId,
    activeOutgoingByNode
  );

  const visitedNodes = new Set();
  const traversedEdges = new Set();
  const chosenEdgeIdsSet = new Set();
  const requiredEffectIdsSet = new Set();
  const rawBranches = [];
  const blockersList = [];

  let budgetExceeded = false;
  let hasCycle = false;

  if (maxNodes < 1) {
    budgetExceeded = true;
  } else {
    visitedNodes.add(rootNodeId);
  }

  function dfs(currentNodeId, pathNodes, pathEdges, activeSet) {
    if (budgetExceeded) {
      return;
    }

    const currentNode = graph.nodes.get(currentNodeId);
    if (!currentNode) {
      rawBranches.push({
        nodeIds: pathNodes,
        edgeIds: pathEdges,
        leafNodeId: currentNodeId,
        terminatedBy: 'MISSING_NODE',
        cycleEdgeId: null
      });
      return;
    }

    const activeEdges = activeOutgoingByNode.get(currentNodeId) ?? [];
    if (activeEdges.length === 0) {
      rawBranches.push({
        nodeIds: pathNodes,
        edgeIds: pathEdges,
        leafNodeId: currentNodeId,
        terminatedBy: 'LEAF',
        cycleEdgeId: null
      });
      return;
    }

    for (const edge of activeEdges) {
      if (!traversedEdges.has(edge.id)) {
        if (traversedEdges.size >= maxEdges) {
          budgetExceeded = true;
          requiredEffectIdsSet.add(currentNodeId);
          blockersList.push(
            createBlockerRecord({
              code: CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED,
              reason: 'BUDGET_EXCEEDED',
              nodeId: currentNodeId,
              edgeId: edge.id,
              extraReasonCodes: ['MAX_EDGES_BUDGET_EXCEEDED']
            })
          );
          rawBranches.push({
            nodeIds: pathNodes,
            edgeIds: pathEdges,
            leafNodeId: currentNodeId,
            terminatedBy: 'BUDGET_EXCEEDED',
            cycleEdgeId: edge.id
          });
          return;
        }
        traversedEdges.add(edge.id);
      }

      chosenEdgeIdsSet.add(edge.id);
      const nextEdges = [...pathEdges, edge.id];
      const nextNodes = [...pathNodes, edge.to];

      if (activeSet.has(edge.to)) {
        hasCycle = true;
        requiredEffectIdsSet.add(edge.to);
        rawBranches.push({
          nodeIds: nextNodes,
          edgeIds: nextEdges,
          leafNodeId: edge.to,
          terminatedBy: 'CYCLE',
          cycleEdgeId: edge.id
        });
        continue;
      }

      if (!visitedNodes.has(edge.to)) {
        if (visitedNodes.size >= maxNodes) {
          budgetExceeded = true;
          requiredEffectIdsSet.add(edge.to);
          blockersList.push(
            createBlockerRecord({
              code: CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED,
              reason: 'BUDGET_EXCEEDED',
              nodeId: edge.to,
              edgeId: edge.id,
              extraReasonCodes: ['MAX_NODES_BUDGET_EXCEEDED']
            })
          );
          rawBranches.push({
            nodeIds: nextNodes,
            edgeIds: nextEdges,
            leafNodeId: edge.to,
            terminatedBy: 'BUDGET_EXCEEDED',
            cycleEdgeId: edge.id
          });
          return;
        }
        visitedNodes.add(edge.to);
      }

      if (rawBranches.length >= maxBranches) {
        budgetExceeded = true;
        requiredEffectIdsSet.add(edge.to);
        blockersList.push(
          createBlockerRecord({
            code: CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED,
            reason: 'BUDGET_EXCEEDED',
            nodeId: edge.to,
            edgeId: edge.id,
            extraReasonCodes: ['MAX_BRANCHES_BUDGET_EXCEEDED']
          })
        );
        rawBranches.push({
          nodeIds: nextNodes,
          edgeIds: nextEdges,
          leafNodeId: edge.to,
          terminatedBy: 'BUDGET_EXCEEDED',
          cycleEdgeId: edge.id
        });
        return;
      }

      const nextActive = new Set(activeSet);
      nextActive.add(edge.to);
      dfs(edge.to, nextNodes, nextEdges, nextActive);
      if (budgetExceeded) {
        return;
      }
    }
  }

  dfs(rootNodeId, [rootNodeId], [], new Set([rootNodeId]));

  // Attach any pre-blockers on reachable nodes
  for (const b of preBlockers) {
    if (visitedNodes.has(b.nodeId)) {
      blockersList.push(b);
    }
  }

  // Evaluate node-level Publish fan-out & Render obligations across all visited nodes
  const sortedVisitedNodes = Array.from(visitedNodes).sort(compareCanonicalStrings);
  const nodeLevelBlockersByNode = new Map();

  for (const nId of sortedVisitedNodes) {
    const node = graph.nodes.get(nId);
    if (!node) continue;
    const activeEdges = activeOutgoingByNode.get(nId) ?? [];

    const addNodeBlocker = (blocker) => {
      blockersList.push(blocker);
      if (!nodeLevelBlockersByNode.has(nId)) {
        nodeLevelBlockersByNode.set(nId, []);
      }
      nodeLevelBlockersByNode.get(nId).push(blocker);
      requiredEffectIdsSet.add(nId);
    };

    if (
      node.kind === 'UNRESOLVED_EFFECT' ||
      node.attributes?.truncated === true ||
      node.attributes?.missingChild === true
    ) {
      addNodeBlocker(
        createBlockerRecord({
          code: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
          reason: 'MISSING_TERMINAL',
          nodeId: nId,
          extraReasonCodes: ['NODE_UNRESOLVED_EFFECT']
        })
      );
    }

    if (node.attributes?.cycle === true || cyclicNodeIds.has(nId)) {
      hasCycle = true;
      const sccMembers = sccByNode.get(nId) ?? [nId];
      addNodeBlocker(
        createBlockerRecord({
          code: CLOSURE_BLOCKER_CODES.CYCLE,
          reason: 'CYCLE',
          nodeId: nId,
          extraReasonCodes: [`SCC_SIZE_${sccMembers.length}`]
        })
      );
    }

    const publishEval = evaluatePublishFanoutAtNode(node, activeEdges, graph);
    if (publishEval.isPublish && !publishEval.verified) {
      addNodeBlocker(
        createBlockerRecord({
          code: CLOSURE_BLOCKER_CODES.PUBLISH_FANOUT,
          reason: 'PUBLISH_FANOUT',
          nodeId: nId,
          extraReasonCodes: publishEval.reasonCodes
        })
      );
    }

    const renderEval = evaluateRenderObligationsAtNode(node, activeEdges, graph);
    if (!renderEval.verified) {
      addNodeBlocker(
        createBlockerRecord({
          code: CLOSURE_BLOCKER_CODES.RENDER_CLOSURE_INCOMPLETE,
          reason: 'RENDER_CLOSURE_INCOMPLETE',
          nodeId: nId,
          extraReasonCodes: [
            CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
            ...renderEval.reasonCodes
          ]
        })
      );
    }
  }

  // Evaluate branches and terminals
  const branchesById = new Map();
  const terminalsByBranchEntries = [];
  const verifiedTerminalIdsSet = new Set();

  for (const rawBranch of rawBranches) {
    const branchId = sha256Hex(
      canonicalJson({
        type: 'CLOSURE_BRANCH',
        rootNodeId,
        nodeIds: rawBranch.nodeIds,
        edgeIds: rawBranch.edgeIds
      })
    );
    if (branchesById.has(branchId)) {
      continue;
    }

    const leafNodeId = rawBranch.leafNodeId;
    requiredEffectIdsSet.add(leafNodeId);

    const branchBlockerCodesSet = new Set();
    let branchHasEdgeBlocker = false;
    const hasFunctionalEdgesInBranch = rawBranch.edgeIds.some((eId) => {
      const e = graph.edges.get(eId);
      return e && e.kind !== 'BLOCKS_PROOF';
    });

    // Collect node-level blockers along this branch
    for (const nId of rawBranch.nodeIds) {
      const nBlockers = nodeLevelBlockersByNode.get(nId) ?? [];
      for (const nb of nBlockers) {
        branchBlockerCodesSet.add(nb.code);
      }
    }

    // Collect edge-level blockers along this branch
    for (const eId of rawBranch.edgeIds) {
      const edge = graph.edges.get(eId);
      if (!edge) continue;
      if (
        edge.kind === 'BLOCKS_PROOF' ||
        edge.status === 'BLOCKED' ||
        edge.status === 'AMBIGUOUS' ||
        edge.status === 'REJECTED' ||
        edge.status === 'CANDIDATE'
      ) {
        branchHasEdgeBlocker = true;
        const code = CLOSURE_BLOCKER_CODES.MISSING_TERMINAL;
        branchBlockerCodesSet.add(code);
        blockersList.push(
          createBlockerRecord({
            code,
            reason: 'EDGE_BLOCKS_PROOF',
            nodeId: edge.to,
            edgeId: edge.id,
            branchId,
            extraReasonCodes: [edge.kind, edge.status, ...edge.reasonCodes]
          })
        );
      }
    }

    let terminalEval;
    if (rawBranch.terminatedBy === 'CYCLE') {
      branchBlockerCodesSet.add(CLOSURE_BLOCKER_CODES.CYCLE);
      blockersList.push(
        createBlockerRecord({
          code: CLOSURE_BLOCKER_CODES.CYCLE,
          reason: 'CYCLE',
          nodeId: leafNodeId,
          edgeId: rawBranch.cycleEdgeId,
          branchId
        })
      );
      terminalEval = Object.freeze({
        branchId,
        nodeId: leafNodeId,
        terminalId: null,
        kind: null,
        verified: false,
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.CYCLE,
        reasonCodes: Object.freeze([CLOSURE_BLOCKER_CODES.CYCLE])
      });
    } else if (rawBranch.terminatedBy === 'BUDGET_EXCEEDED') {
      branchBlockerCodesSet.add(CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED);
      terminalEval = Object.freeze({
        branchId,
        nodeId: leafNodeId,
        terminalId: null,
        kind: null,
        verified: false,
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED,
        reasonCodes: Object.freeze([CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED])
      });
    } else if (!hasFunctionalEdgesInBranch) {
      branchBlockerCodesSet.add(CLOSURE_BLOCKER_CODES.MISSING_TERMINAL);
      blockersList.push(
        createBlockerRecord({
          code: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
          reason: 'MISSING_TERMINAL',
          nodeId: leafNodeId,
          branchId,
          extraReasonCodes: ['ROOT_HAS_NO_FUNCTIONAL_EDGES']
        })
      );
      terminalEval = Object.freeze({
        branchId,
        nodeId: leafNodeId,
        terminalId: null,
        kind: null,
        verified: false,
        maxConfidenceCap: 0.65,
        dataApplicable: true,
        blockerCode: CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
        reasonCodes: Object.freeze([CLOSURE_BLOCKER_CODES.MISSING_TERMINAL])
      });
    } else {
      const incomingToLeaf = incomingByNode.get(leafNodeId) ?? [];
      const branchContext = {
        branchId,
        nodeIds: rawBranch.nodeIds,
        edgeIds: rawBranch.edgeIds,
        leafNodeId
      };
      terminalEval = validateTerminalNode(
        leafNodeId,
        branchContext,
        graph,
        policy,
        incomingToLeaf
      );

      if (!terminalEval.verified) {
        const bCode = terminalEval.blockerCode ?? CLOSURE_BLOCKER_CODES.MISSING_TERMINAL;
        branchBlockerCodesSet.add(bCode);
        branchBlockerCodesSet.add(CLOSURE_BLOCKER_CODES.MISSING_TERMINAL);
        blockersList.push(
          createBlockerRecord({
            code: bCode,
            reason: 'MISSING_TERMINAL',
            nodeId: leafNodeId,
            branchId,
            extraReasonCodes: [
              CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
              ...terminalEval.reasonCodes
            ]
          })
        );
      } else {
        // Also check if a rendered component on this branch made an HTTP/Refit call
        // and the branch terminated at an ACTION (WEB_ACTION) node.
        const hasRenderInBranch =
          rawBranch.nodeIds.some((nId) => {
            const n = graph.nodes.get(nId);
            return n ? RENDER_NODE_KIND_SET.has(n.kind) : false;
          }) ||
          rawBranch.edgeIds.some((eId) => {
            const e = graph.edges.get(eId);
            return e ? RENDER_EDGE_KIND_SET.has(e.kind) : false;
          });
        const hasHttpInBranchAfterRender = (() => {
          let afterRender = false;
          for (let i = 0; i < rawBranch.nodeIds.length; i++) {
            const n = graph.nodes.get(rawBranch.nodeIds[i]);
            if (n && RENDER_NODE_KIND_SET.has(n.kind)) afterRender = true;
            if (
              afterRender &&
              n &&
              (HTTP_TRANSPORT_NODE_KIND_SET.has(n.kind) ||
                n.attributes?.hasHttpCall === true ||
                n.attributes?.hasRefitCall === true)
            ) {
              return true;
            }
            if (i < rawBranch.edgeIds.length) {
              const e = graph.edges.get(rawBranch.edgeIds[i]);
              if (e && RENDER_EDGE_KIND_SET.has(e.kind)) afterRender = true;
              if (
                afterRender &&
                e &&
                (e.kind === 'HTTP_DISPATCH' ||
                  e.kind === 'REFIT_DISPATCH' ||
                  e.kind === 'USES_CLIENT')
              ) {
                return true;
              }
            }
          }
          return false;
        })();
        const leafNode = graph.nodes.get(leafNodeId);
        if (
          hasRenderInBranch &&
          hasHttpInBranchAfterRender &&
          leafNode &&
          (leafNode.kind === 'ACTION' || leafNode.attributes?.linkKind === 'WEB_ACTION')
        ) {
          const bCode = CLOSURE_BLOCKER_CODES.WEB_ACTION_AFTER_RENDER_HTTP;
          branchBlockerCodesSet.add(bCode);
          branchBlockerCodesSet.add(CLOSURE_BLOCKER_CODES.MISSING_TERMINAL);
          blockersList.push(
            createBlockerRecord({
              code: bCode,
              reason: 'WEB_ACTION_AFTER_RENDER_HTTP',
              nodeId: leafNodeId,
              branchId,
              extraReasonCodes: [
                CLOSURE_BLOCKER_CODES.MISSING_TERMINAL,
                'RENDERED_COMPONENT_HTTP_CANNOT_END_AT_WEB_ACTION'
              ]
            })
          );
          terminalEval = Object.freeze({
            ...terminalEval,
            terminalId: null,
            verified: false,
            maxConfidenceCap: 0.65,
            dataApplicable: true,
            blockerCode: bCode
          });
        } else {
          verifiedTerminalIdsSet.add(leafNodeId);
        }
      }
    }

    const branchComplete =
      hasFunctionalEdgesInBranch &&
      terminalEval.verified &&
      !branchHasEdgeBlocker &&
      branchBlockerCodesSet.size === 0 &&
      !budgetExceeded;

    const requiresTable = branchRequiresPhysicalTable(
      { nodeIds: rawBranch.nodeIds, edgeIds: rawBranch.edgeIds },
      graph,
      policy
    );

    const branchRecord = Object.freeze({
      branchId,
      nodeIds: Object.freeze([...rawBranch.nodeIds]),
      edgeIds: Object.freeze([...rawBranch.edgeIds]),
      leafNodeId,
      terminalId: terminalEval.verified ? leafNodeId : null,
      terminalKind: terminalEval.kind,
      terminalVerified: terminalEval.verified,
      requiresTable,
      complete: branchComplete,
      status: branchComplete ? 'COMPLETE' : 'INCOMPLETE',
      blockerCodes: Object.freeze(
        Array.from(branchBlockerCodesSet).sort(compareCanonicalStrings)
      )
    });

    branchesById.set(branchId, branchRecord);
    terminalsByBranchEntries.push([branchId, terminalEval]);
  }

  // Deduplicate and canonically sort blockers
  const blockerByKey = new Map();
  for (const blocker of blockersList) {
    const key = canonicalJson(blocker);
    if (!blockerByKey.has(key)) {
      blockerByKey.set(key, blocker);
    }
  }
  const canonicalBlockers = Object.freeze(
    Array.from(blockerByKey.keys())
      .sort(compareCanonicalStrings)
      .map((k) => blockerByKey.get(k))
  );

  const canonicalBranches = Object.freeze(
    Array.from(branchesById.keys())
      .sort(compareCanonicalStrings)
      .map((id) => branchesById.get(id))
  );

  const terminalsByBranch = createReadonlyTerminalsByBranchMap(terminalsByBranchEntries);

  const requiredEffectIds = Object.freeze(
    Array.from(requiredEffectIdsSet).sort(compareCanonicalStrings)
  );
  const chosenEdgeIds = Object.freeze(
    Array.from(chosenEdgeIdsSet).sort(compareCanonicalStrings)
  );
  const terminalIds = Object.freeze(
    Array.from(verifiedTerminalIdsSet).sort(compareCanonicalStrings)
  );

  const complete =
    canonicalBranches.length > 0 &&
    !budgetExceeded &&
    !hasCycle &&
    canonicalBlockers.length === 0 &&
    canonicalBranches.every((b) => b.complete && b.terminalVerified);

  const completeness = complete ? 'COMPLETE' : 'INCOMPLETE';

  // RFC-001 §3: dataApplicable=false ONLY for verified LOCAL_UI_EFFECT, PURE_RETURN,
  // or VERIFIED_EXTERNAL that does not require a data claim.
  // Decision C: legacySegment / legacyLinkKind data exceptions apply ONLY to LEGACY_MAPPER-backed nodes.
  const hasLegacyMapperEvidenceOnNodeOrEdge = (nodeId, edge) => {
    if (edge && Array.isArray(edge.evidence)) {
      for (const evId of edge.evidence) {
        const ev = graph.evidence.get(evId);
        if (ev && ev.kind === 'LEGACY_MAPPER' &&
          (ev.subjectId === nodeId || ev.subjectId === edge.id) &&
          ev.snapshotHash === graph.snapshotHash) return true;
      }
    }
    for (const ev of graph.evidence.values()) {
      if (ev.subjectId === nodeId && ev.kind === 'LEGACY_MAPPER' &&
        ev.snapshotHash === graph.snapshotHash) return true;
    }
    return false;
  };
  const hasAnyDataEdge = chosenEdgeIds.some((eId) => {
    const e = graph.edges.get(eId);
    if (!e) return false;
    if (DATA_EDGE_KIND_SET.has(e.kind)) return true;
    const toNode = graph.nodes.get(e.to);
    if (
      toNode &&
      (toNode.attributes?.legacySegment === 'DATA' ||
        toNode.attributes?.legacyLinkKind === 'REPOSITORY') &&
      hasLegacyMapperEvidenceOnNodeOrEdge(toNode.id, e)
    ) {
      return true;
    }
    return false;
  });
  const hasAnyDataNode = Array.from(visitedNodes).some((nId) => {
    const n = graph.nodes.get(nId);
    if (!n) return false;
    if (DATA_NODE_KIND_SET.has(n.kind)) return true;
    if (
      (n.attributes?.legacySegment === 'DATA' ||
        n.attributes?.legacyLinkKind === 'REPOSITORY') &&
      hasLegacyMapperEvidenceOnNodeOrEdge(nId, null)
    ) {
      return true;
    }
    return false;
  });
  const anyTerminalRequiresData = Array.from(terminalsByBranch.values()).some(
    (t) => t.dataApplicable === true
  );

  const dataApplicable =
    !complete || hasAnyDataEdge || hasAnyDataNode || anyTerminalRequiresData;

  let maxConfidenceCap = complete ? 1.0 : 0.65;
  if (complete) {
    for (const termEval of terminalsByBranch.values()) {
      if (termEval.maxConfidenceCap < maxConfidenceCap) {
        maxConfidenceCap = termEval.maxConfidenceCap;
      }
    }
  }

  return Object.freeze({
    rootNodeId,
    requiredEffectIds,
    chosenEdgeIds,
    terminalIds,
    branches: canonicalBranches,
    terminalsByBranch,
    blockers: canonicalBlockers,
    complete,
    completeness,
    dataApplicable,
    maxConfidenceCap,
    budgetExceeded,
    hasCycle
  });
}
