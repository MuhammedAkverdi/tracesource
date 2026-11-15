import {
  EVIDENCE_GRAPH_ERROR_CODES,
  canonicalJson,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import { computeObligationId, sha256Hex } from './identity.js';
import {
  canonicalizeRecord,
  canonicalizeScope,
  canonicalizeSourceLocation,
  canonicalizeStringArray,
  validateGraphFact,
  validateSha256Hex
} from './schema.js';

function throwReadonlyMapError() {
  throw new TypeError('EvidenceGraph Map is read-only and cannot be mutated.');
}

export function createReadonlyCanonicalMap(entries) {
  const sorted = Array.from(entries).sort((a, b) => compareCanonicalStrings(a[0], b[0]));
  const map = new Map(sorted);
  Object.defineProperties(map, {
    set: { value: throwReadonlyMapError, writable: false, configurable: false },
    delete: { value: throwReadonlyMapError, writable: false, configurable: false },
    clear: { value: throwReadonlyMapError, writable: false, configurable: false }
  });
  return Object.freeze(map);
}

function canonicalizeNode(node) {
  return Object.freeze({
    id: node.id,
    kind: node.kind,
    projectId: node.projectId,
    canonicalIdentity: node.canonicalIdentity,
    location: canonicalizeSourceLocation(node.location),
    attributes: canonicalizeRecord(node.attributes)
  });
}

function canonicalizeEdge(edge) {
  return Object.freeze({
    id: edge.id,
    from: edge.from,
    to: edge.to,
    kind: edge.kind,
    location: canonicalizeSourceLocation(edge.location),
    evidence: canonicalizeStringArray(edge.evidence),
    contradictions: canonicalizeStringArray(edge.contradictions),
    status: edge.status,
    scope: canonicalizeScope(edge.scope),
    obligations: canonicalizeStringArray(edge.obligations),
    reasonCodes: canonicalizeStringArray(edge.reasonCodes)
  });
}

function canonicalizeEvidence(evidence) {
  const out = {
    id: evidence.id,
    kind: evidence.kind,
    providerId: evidence.providerId,
    ruleIds: canonicalizeStringArray(evidence.ruleIds),
    subjectId: evidence.subjectId,
    location: canonicalizeSourceLocation(evidence.location),
    snapshotHash: evidence.snapshotHash,
    scope: canonicalizeScope(evidence.scope),
    facts: canonicalizeRecord(evidence.facts),
    dependencies: canonicalizeStringArray(evidence.dependencies),
    ...(Object.prototype.hasOwnProperty.call(evidence, 'modelVersion')
      ? { modelVersion: evidence.modelVersion }
      : {}),
    reasonCodes: canonicalizeStringArray(evidence.reasonCodes)
  };
  return Object.freeze(out);
}

function canonicalizeContradiction(contradiction) {
  return Object.freeze({
    id: contradiction.id,
    kind: contradiction.kind,
    scope: canonicalizeScope(contradiction.scope),
    witnessIds: canonicalizeStringArray(contradiction.witnessIds),
    location: canonicalizeSourceLocation(contradiction.location),
    reasonCode: contradiction.reasonCode,
    impact: contradiction.impact
  });
}

function mergeById(store, serializedStore, id, canonicalEntity, fieldPath) {
  const serialized = canonicalJson(canonicalEntity);
  if (store.has(id)) {
    const existingSerialized = serializedStore.get(id);
    if (existingSerialized !== serialized) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT,
        `Conflicting content for identical ID "${id}".`,
        fieldPath,
        { id }
      );
    }
    return;
  }
  store.set(id, canonicalEntity);
  serializedStore.set(id, serialized);
}

export function assembleEvidenceGraph(facts, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'options must be a plain object.',
      'options'
    );
  }
  for (const key of Object.keys(options)) {
    if (key !== 'snapshotHash') {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `Unknown option "${key}".`,
        `options.${key}`
      );
    }
  }

  let expectedSnapshotHash = null;
  if (Object.prototype.hasOwnProperty.call(options, 'snapshotHash') && options.snapshotHash !== undefined) {
    expectedSnapshotHash = validateSha256Hex(options.snapshotHash, 'options.snapshotHash');
  }

  if (
    facts === null ||
    facts === undefined ||
    typeof facts === 'string' ||
    typeof facts[Symbol.iterator] !== 'function'
  ) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'facts must be an Iterable<GraphFact>.',
      'facts'
    );
  }

  const nodeStore = new Map();
  const nodeSerialized = new Map();

  const edgeStore = new Map();
  const edgeSerialized = new Map();

  const evidenceStore = new Map();
  const evidenceSerialized = new Map();

  const contradictionStore = new Map();
  const contradictionSerialized = new Map();

  const obligationMap = new Map();
  const obligationScopesStore = new Map();
  const obligationScopesSerialized = new Map();

  const terminalStore = new Map();
  const terminalSerialized = new Map();

  const checkSnapshot = (factSnapshotHash, fieldPath) => {
    if (!factSnapshotHash) return;
    if (expectedSnapshotHash === null) {
      expectedSnapshotHash = factSnapshotHash;
      return;
    }
    if (expectedSnapshotHash !== factSnapshotHash) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SNAPSHOT_MISMATCH,
        `Snapshot hash mismatch: expected "${expectedSnapshotHash}", received "${factSnapshotHash}".`,
        fieldPath
      );
    }
  };

  let index = 0;
  for (const rawFact of facts) {
    const factPath = `facts[${index}]`;
    validateGraphFact(rawFact, factPath);

    if (Object.prototype.hasOwnProperty.call(rawFact, 'snapshotHash')) {
      checkSnapshot(rawFact.snapshotHash, `${factPath}.snapshotHash`);
    }

    switch (rawFact.type) {
      case 'NODE': {
        const node = canonicalizeNode(rawFact.node);
        mergeById(nodeStore, nodeSerialized, node.id, node, `${factPath}.node`);
        break;
      }
      case 'EDGE': {
        const edge = canonicalizeEdge(rawFact.edge);
        mergeById(edgeStore, edgeSerialized, edge.id, edge, `${factPath}.edge`);
        break;
      }
      case 'EVIDENCE': {
        const ev = canonicalizeEvidence(rawFact.evidence);
        checkSnapshot(ev.snapshotHash, `${factPath}.evidence.snapshotHash`);
        mergeById(evidenceStore, evidenceSerialized, ev.id, ev, `${factPath}.evidence`);
        break;
      }
      case 'CONTRADICTION': {
        const contradiction = canonicalizeContradiction(rawFact.contradiction);
        mergeById(
          contradictionStore,
          contradictionSerialized,
          contradiction.id,
          contradiction,
          `${factPath}.contradiction`
        );
        break;
      }
      case 'OBLIGATION': {
        const subjectId = rawFact.subjectId;
        const code = rawFact.code;
        const canonicalScope = canonicalizeScope(rawFact.scope);
        const oblId = computeObligationId({
          subjectId,
          code,
          scope: canonicalScope
        });
        mergeById(
          obligationScopesStore,
          obligationScopesSerialized,
          oblId,
          canonicalScope,
          factPath
        );
        let codeSet = obligationMap.get(subjectId);
        if (!codeSet) {
          codeSet = new Set();
          obligationMap.set(subjectId, codeSet);
        }
        codeSet.add(code);
        break;
      }
      case 'TERMINAL': {
        const normalizedTerminal = Object.freeze({
          nodeId: rawFact.nodeId,
          kind: rawFact.kind,
          proofIds: canonicalizeStringArray(rawFact.proofIds)
        });
        mergeById(
          terminalStore,
          terminalSerialized,
          rawFact.nodeId,
          normalizedTerminal,
          factPath
        );
        break;
      }
    }
    index++;
  }

  for (const [edgeId, edge] of edgeStore.entries()) {
    if (!nodeStore.has(edge.from)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `edge.from "${edge.from}" references an unknown node.`,
        `edges[${edgeId}].from`
      );
    }
    if (!nodeStore.has(edge.to)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `edge.to "${edge.to}" references an unknown node.`,
        `edges[${edgeId}].to`
      );
    }
    for (let i = 0; i < edge.evidence.length; i++) {
      const evId = edge.evidence[i];
      if (!evidenceStore.has(evId)) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
          `edge.evidence[${i}] "${evId}" references an unknown evidence record.`,
          `edges[${edgeId}].evidence[${i}]`
        );
      }
    }
    for (let i = 0; i < edge.contradictions.length; i++) {
      const cId = edge.contradictions[i];
      if (!contradictionStore.has(cId)) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
          `edge.contradictions[${i}] "${cId}" references an unknown contradiction record.`,
          `edges[${edgeId}].contradictions[${i}]`
        );
      }
    }
  }

  for (const [evId, ev] of evidenceStore.entries()) {
    if (!nodeStore.has(ev.subjectId)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `evidence.subjectId "${ev.subjectId}" references an unknown node.`,
        `evidence[${evId}].subjectId`
      );
    }
    for (let i = 0; i < ev.dependencies.length; i++) {
      const depId = ev.dependencies[i];
      if (!evidenceStore.has(depId) && !nodeStore.has(depId) && !edgeStore.has(depId)) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
          `evidence.dependencies[${i}] "${depId}" references an unknown record.`,
          `evidence[${evId}].dependencies[${i}]`
        );
      }
    }
  }

  for (const [cId, contradiction] of contradictionStore.entries()) {
    for (let i = 0; i < contradiction.witnessIds.length; i++) {
      const wId = contradiction.witnessIds[i];
      if (!nodeStore.has(wId)) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
          `contradiction.witnessIds[${i}] "${wId}" references an unknown node.`,
          `contradictions[${cId}].witnessIds[${i}]`
        );
      }
    }
  }

  for (const [subjectId] of obligationMap.entries()) {
    if (!nodeStore.has(subjectId) && !edgeStore.has(subjectId)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `obligation.subjectId "${subjectId}" references an unknown node or edge.`,
        `obligations[${subjectId}].subjectId`
      );
    }
  }

  for (const [nodeId, terminal] of terminalStore.entries()) {
    if (!nodeStore.has(nodeId)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `terminal.nodeId "${nodeId}" references an unknown node.`,
        `terminals[${nodeId}].nodeId`
      );
    }
    for (let i = 0; i < terminal.proofIds.length; i++) {
      const proofId = terminal.proofIds[i];
      if (!evidenceStore.has(proofId)) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
          `terminal.proofIds[${i}] "${proofId}" references an unknown evidence record.`,
          `terminals[${nodeId}].proofIds[${i}]`
        );
      }
    }
  }

  const obligationsEntries = [];
  for (const [subjectId, codeSet] of obligationMap.entries()) {
    obligationsEntries.push([
      subjectId,
      Object.freeze(Array.from(codeSet).sort(compareCanonicalStrings))
    ]);
  }

  const terminalsEntries = [];
  const terminalProofsEntries = [];
  for (const [nodeId, terminal] of terminalStore.entries()) {
    terminalsEntries.push([nodeId, terminal.kind]);
    terminalProofsEntries.push([nodeId, terminal.proofIds]);
  }

  const graph = {
    snapshotHash: expectedSnapshotHash ?? '',
    nodes: createReadonlyCanonicalMap(nodeStore.entries()),
    edges: createReadonlyCanonicalMap(edgeStore.entries()),
    evidence: createReadonlyCanonicalMap(evidenceStore.entries()),
    contradictions: createReadonlyCanonicalMap(contradictionStore.entries()),
    obligations: createReadonlyCanonicalMap(obligationsEntries),
    obligationScopes: createReadonlyCanonicalMap(obligationScopesStore.entries()),
    terminals: createReadonlyCanonicalMap(terminalsEntries)
  };

  Object.defineProperty(graph, 'terminalProofs', {
    value: createReadonlyCanonicalMap(terminalProofsEntries),
    enumerable: false,
    writable: false,
    configurable: false
  });

  return Object.freeze(graph);
}

export function serializeEvidenceGraph(graph) {
  return canonicalJson(graph);
}

export function hashEvidenceGraph(graph) {
  return sha256Hex(serializeEvidenceGraph(graph));
}

export class GraphAssembler {
  constructor(options = {}) {
    this.options = Object.freeze({ ...options });
    Object.freeze(this);
  }

  ingest(facts, overrideOptions = undefined) {
    const mergedOptions =
      overrideOptions !== undefined ? { ...this.options, ...overrideOptions } : this.options;
    return assembleEvidenceGraph(facts, mergedOptions);
  }

  static ingest(facts, options = {}) {
    return assembleEvidenceGraph(facts, options);
  }
}
