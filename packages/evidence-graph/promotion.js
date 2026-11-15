import { createReadonlyCanonicalMap } from './assembler.js';
import {
  EVIDENCE_GRAPH_ERROR_CODES,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import { computeEffectClosure } from './closure.js';
import { computeObligationId } from './identity.js';
import {
  EVIDENCE_KIND_CAP_V1,
  PROMOTION_POLICY_V1,
  validatePromotionPolicy
} from './policy.js';
import {
  validateInteraction,
  validateLegacyCap,
  validateScope,
  validateSha256Hex,
  validateTraceClaim
} from './schema.js';

const SCOPE_OPTIONAL_KEYS = Object.freeze([
  'compositionRootId',
  'contractId',
  'serviceKey',
  'consumerSymbolId',
  'requestVerb',
  'routeId',
  'methodId',
  'viewId',
  'renderBranchId',
  'dbContextId',
  'connectionId',
  'operationId'
]);

const DATA_EDGE_KINDS = new Set([
  'QUERIES_DBSET',
  'MAPS_ENTITY',
  'MAPS_TABLE',
  'EXECUTES_SQL',
  'CALLS_PROCEDURE'
]);

const DATA_NODE_KINDS = new Set([
  'EF_CONTEXT',
  'DBSET',
  'ENTITY_CONFIG',
  'ENTITY',
  'TABLE',
  'STORED_PROCEDURE'
]);

const NON_DATA_TERMINAL_KINDS = new Set([
  'LOCAL_UI_EFFECT',
  'PURE_RETURN',
  'VERIFIED_EXTERNAL'
]);

export function scaleCapToInt100(value, fieldPath = 'cap') {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    value < 0 ||
    value > 1
  ) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Confidence/cap must be a finite number in [0, 1].',
      fieldPath
    );
  }
  if (value <= 0) return 0;
  if (value >= 1) return 100;
  const fixed = value.toFixed(12);
  const dotIdx = fixed.indexOf('.');
  if (dotIdx === -1) {
    return fixed === '1' ? 100 : 0;
  }
  const intPart = Number(fixed.slice(0, dotIdx));
  if (intPart >= 1) return 100;
  const d1 = fixed.charCodeAt(dotIdx + 1) - 48;
  const d2 = fixed.charCodeAt(dotIdx + 2) - 48;
  return d1 * 10 + d2;
}

export function int100ToScore(scaledInt) {
  if (!Number.isSafeInteger(scaledInt) || scaledInt < 0 || scaledInt > 100) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      `Scaled score integer must be in [0, 100], got ${String(scaledInt)}.`,
      'scaledInt'
    );
  }
  return Number((scaledInt / 100).toFixed(2));
}

export function roundDownTo2Decimals(value) {
  const scaled = scaleCapToInt100(value, 'roundDownTo2Decimals');
  return int100ToScore(scaled);
}

function isDiScope(scope) {
  return (
    scope.compositionRootId !== undefined ||
    scope.contractId !== undefined ||
    scope.serviceKey !== undefined ||
    scope.consumerSymbolId !== undefined
  );
}

function countConcreteOptionalKeys(scope) {
  let count = 0;
  for (const key of SCOPE_OPTIONAL_KEYS) {
    if (scope[key] !== undefined && scope[key] !== null) {
      count++;
    }
  }
  return count;
}

export function scopesAreCompatible(scopeA, scopeB) {
  validateScope(scopeA, 'scopeA');
  validateScope(scopeB, 'scopeB');
  if (scopeA.projectId !== scopeB.projectId) {
    return false;
  }
  for (const key of SCOPE_OPTIONAL_KEYS) {
    const aVal = scopeA[key];
    const bVal = scopeB[key];
    if (aVal !== undefined && aVal !== null && bVal !== undefined && bVal !== null) {
      if (aVal !== bVal) {
        return false;
      }
    }
  }
  return true;
}

/**
 * RFC-001 §2.2 Scope intersection:
 * Determines whether a blockerScope (from a Contradiction) intersects a targetScope
 * (from an Edge or Obligation).
 * - Unspecified / unknown fields (null or undefined) on blockerScope broaden its scope
 *   across all values of that dimension ("belirsiz alan -> genis kapsam; pozitif daraltma
 *   kaniti yoksa daraltma YOK").
 * - Positively narrowed fields on blockerScope only hit targetScopes that match that value
 *   (or have an explicitly unknown/broad value on the same axis, e.g. serviceKey: null/undefined
 *   for the same contract).
 */
export function scopesIntersect(blockerScope, targetScope) {
  validateScope(blockerScope, 'blockerScope');
  validateScope(targetScope, 'targetScope');

  if (blockerScope.projectId !== targetScope.projectId) {
    return false;
  }

  const blockerConcreteCount = countConcreteOptionalKeys(blockerScope);
  const targetIsDi = isDiScope(targetScope);

  for (const key of SCOPE_OPTIONAL_KEYS) {
    const bVal = blockerScope[key];
    const tVal = targetScope[key];

    // If blocker is unspecified/null on this dimension, it covers all values of this dimension.
    if (bVal === undefined || bVal === null) {
      continue;
    }

    // Both blocker and target specify a concrete value: must match.
    if (tVal !== undefined && tVal !== null) {
      if (bVal !== tVal) {
        return false;
      }
      continue;
    }

    // Blocker has a concrete value `bVal`, while target has `null` or `undefined`:
    if (tVal === null) {
      // Target explicitly declared unknown/wildcard (`null`, e.g. serviceKey: null).
      continue;
    }

    if (key === 'serviceKey' && targetIsDi) {
      // Target is a DI scope with unspecified serviceKey -> broad across keys for matching contract.
      continue;
    }

    if (
      key === 'compositionRootId' &&
      (targetIsDi ||
        (blockerConcreteCount === 1 && blockerScope.compositionRootId !== undefined))
    ) {
      // Composition-root-wide unknown registration or DI target that omitted compositionRootId.
      continue;
    }

    if (key === 'consumerSymbolId' && targetScope.contractId !== undefined) {
      continue;
    }

    if (key === 'renderBranchId' && targetScope.viewId !== undefined) {
      continue;
    }

    if (
      key === 'operationId' &&
      (targetScope.dbContextId !== undefined || targetScope.connectionId !== undefined)
    ) {
      continue;
    }

    // Otherwise blocker is positively narrowed to `key = bVal` and target does not participate in `key`.
    return false;
  }

  return true;
}

export const scopeIntersects = scopesIntersect;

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

export function collectEdgeObligationScopes(edge, graph) {
  const scopes = [];
  const seenScopeJson = new Set();

  const addScope = (scope) => {
    const key = JSON.stringify(scope);
    if (!seenScopeJson.has(key)) {
      seenScopeJson.add(key);
      scopes.push(scope);
    }
  };

  const obligationScopesMap =
    graph.obligationScopes instanceof Map ? graph.obligationScopes : new Map();

  const edgeObligationCodes = Array.isArray(edge.obligations) ? edge.obligations : [];
  for (const item of edgeObligationCodes) {
    if (obligationScopesMap.has(item)) {
      addScope(obligationScopesMap.get(item));
    }
  }
  const candidateSubjects = [edge.id, edge.to, edge.from];

  for (const subjectId of candidateSubjects) {
    const graphCodes = graph.obligations.get(subjectId) ?? [];
    const combinedCodes = new Set([...graphCodes, ...edgeObligationCodes]);

    for (const code of combinedCodes) {
      for (const [oblId, oblScope] of obligationScopesMap.entries()) {
        const computedId = computeObligationId({
          subjectId,
          code,
          scope: oblScope
        });
        if (computedId !== oblId) {
          continue;
        }
        if (subjectId === edge.id || edgeObligationCodes.includes(code)) {
          addScope(oblScope);
        } else if (subjectId === edge.to && scopesAreCompatible(oblScope, edge.scope)) {
          addScope(oblScope);
        } else if (subjectId === edge.from && scopesIntersect(oblScope, edge.scope)) {
          addScope(oblScope);
        }
      }
    }
  }

  if (edgeObligationCodes.length > 0 && scopes.length === 0) {
    addScope(edge.scope);
  }

  return scopes;
}

function getWitnessCapInt(evidence, policy) {
  if (evidence.kind === 'LEGACY_MAPPER') {
    if (
      !evidence.facts ||
      typeof evidence.facts !== 'object' ||
      !Object.prototype.hasOwnProperty.call(evidence.facts, 'legacyCap')
    ) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'LEGACY_MAPPER evidence requires facts.legacyCap.',
        `evidence[${evidence.id}].facts.legacyCap`
      );
    }
    validateLegacyCap(
      evidence.facts.legacyCap,
      `evidence[${evidence.id}].facts.legacyCap`,
      { lossless: evidence.facts.legacyPrecision === 'SOURCE' }
    );
    return scaleCapToInt100(
      evidence.facts.legacyCap,
      `evidence[${evidence.id}].facts.legacyCap`
    );
  }

  if (Object.prototype.hasOwnProperty.call(EVIDENCE_KIND_CAP_V1, evidence.kind)) {
    return scaleCapToInt100(EVIDENCE_KIND_CAP_V1[evidence.kind], `evidenceKindCap.${evidence.kind}`);
  }

  // Fallback for any custom policy single-kind profile
  let maxSingleCap = 0;
  for (const profile of Object.values(policy.proofProfiles)) {
    if (profile.requiredKinds.length === 1 && profile.requiredKinds[0] === evidence.kind) {
      const capInt = scaleCapToInt100(profile.cap);
      if (capInt > maxSingleCap) maxSingleCap = capInt;
    }
  }
  return maxSingleCap;
}

function witnessConfidence(evidence, capInt) {
  return evidence.kind === 'LEGACY_MAPPER' && evidence.facts.legacyPrecision === 'SOURCE'
    ? evidence.facts.legacyCap : int100ToScore(capInt);
}

function hasSourceDigestConflict(edge, fromNode, toNode, witnesses) {
  const fileDigests = new Map();
  const checkLocation = (loc) => {
    if (!loc || typeof loc !== 'object') return false;
    if (typeof loc.file !== 'string' || typeof loc.sourceSha256 !== 'string') return false;
    const prev = fileDigests.get(loc.file);
    if (prev !== undefined && prev !== loc.sourceSha256) {
      return true;
    }
    fileDigests.set(loc.file, loc.sourceSha256);
    return false;
  };

  if (checkLocation(edge.location)) return true;
  if (fromNode && checkLocation(fromNode.location)) return true;
  if (toNode && checkLocation(toNode.location)) return true;
  for (const w of witnesses) {
    if (checkLocation(w.location)) return true;
  }
  return false;
}

function enumerateCompatibleWitnessTuples(witnessBuckets) {
  const results = [];

  function backtrack(depth, currentTuple) {
    if (depth === witnessBuckets.length) {
      results.push(currentTuple.slice());
      return;
    }
    const bucket = witnessBuckets[depth];
    for (let i = 0; i < bucket.length; i++) {
      const candidate = bucket[i];
      let compatible = true;
      for (let j = 0; j < currentTuple.length; j++) {
        if (
          currentTuple[j].id === candidate.id ||
          !scopesAreCompatible(currentTuple[j].scope, candidate.scope)
        ) {
          compatible = false;
          break;
        }
      }
      if (compatible) {
        currentTuple.push(candidate);
        backtrack(depth + 1, currentTuple);
        currentTuple.pop();
      }
    }
  }

  backtrack(0, []);
  return results;
}

function createEdgeScoreResult({
  confidence,
  proofStatus,
  scoreInt,
  legacyEvidenceIds
}) {
  const result = {
    confidence,
    proofStatus
  };
  Object.defineProperties(result, {
    score: { value: confidence, enumerable: false, writable: false, configurable: false },
    status: { value: proofStatus, enumerable: false, writable: false, configurable: false },
    scoreInt: { value: scoreInt, enumerable: false, writable: false, configurable: false },
    legacyEvidenceCount: {
      value: legacyEvidenceIds.size,
      enumerable: false,
      writable: false,
      configurable: false
    },
    legacyEvidenceIds: {
      value: Object.freeze(Array.from(legacyEvidenceIds).sort(compareCanonicalStrings)),
      enumerable: false,
      writable: false,
      configurable: false
    }
  });
  return Object.freeze(result);
}

function evaluateEdgeInternal(edgeOrId, graph, policy, memo, visitingEdges) {
  let edge = edgeOrId;
  if (typeof edgeOrId === 'string') {
    validateSha256Hex(edgeOrId, 'edgeId');
    edge = graph.edges.get(edgeOrId);
    if (!edge) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `Edge "${edgeOrId}" does not exist in EvidenceGraph.`,
        'edgeId'
      );
    }
  } else if (!edge || typeof edge !== 'object' || typeof edge.id !== 'string') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected an Edge object or edgeId string.',
      'edge'
    );
  }

  if (memo.has(edge.id)) {
    return memo.get(edge.id);
  }

  if (visitingEdges.has(edge.id)) {
    // Dependency cycle -> fail-closed
    return createEdgeScoreResult({
      confidence: 0,
      proofStatus: 'INCOMPLETE',
      scoreInt: 0,
      legacyEvidenceIds: new Set()
    });
  }

  visitingEdges.add(edge.id);
  try {
    const fromNode = graph.nodes.get(edge.from);
    const toNode = graph.nodes.get(edge.to);
    if (!fromNode || !toNode) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
        `Edge "${edge.id}" references missing from/to node in EvidenceGraph.`,
        `edges[${edge.id}]`
      );
    }

    const legacyEvidenceIds = new Set();
    const witnesses = [];
    let snapshotConflict = false;

    if (
      Object.prototype.hasOwnProperty.call(edge, 'snapshotHash') &&
      graph.snapshotHash &&
      edge.snapshotHash !== graph.snapshotHash
    ) {
      snapshotConflict = true;
    }

    const sortedEvidenceIds = [...edge.evidence].sort(compareCanonicalStrings);
    for (const evId of sortedEvidenceIds) {
      const ev = graph.evidence.get(evId);
      if (!ev) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
          `Edge "${edge.id}" references unknown evidence "${evId}".`,
          `edges[${edge.id}].evidence`
        );
      }
      if (graph.snapshotHash && ev.snapshotHash !== graph.snapshotHash) {
        snapshotConflict = true;
      }
      if (ev.kind === 'LEGACY_MAPPER') {
        getWitnessCapInt(ev, policy);
        legacyEvidenceIds.add(ev.id);
      }
      witnesses.push(ev);
    }

    if (hasSourceDigestConflict(edge, fromNode, toNode, witnesses)) {
      snapshotConflict = true;
    }

    if (snapshotConflict || edge.status === 'REJECTED') {
      const contradictedRes = createEdgeScoreResult({
        confidence: 0,
        proofStatus: 'CONTRADICTED',
        scoreInt: 0,
        legacyEvidenceIds
      });
      memo.set(edge.id, contradictedRes);
      return contradictedRes;
    }

    // Evaluate witness dependency chain
    const evaluateWitnessDependency = ( witness, visitingEv ) => {
      if (visitingEv.has(witness.id)) {
        return { scoreInt: 0, confidence: 0, isStatic: false, contradicted: false };
      }
      visitingEv.add(witness.id);
      let depMinScoreInt = 100;
      let depMinConfidence = 1;
      let depStatic = witness.kind !== 'RUNTIME_OBSERVATION' && witness.kind !== 'LEGACY_MAPPER';
      let depContradicted = false;

      const sortedDeps = [...witness.dependencies].sort(compareCanonicalStrings);
      for (const depId of sortedDeps) {
        if (graph.edges.has(depId)) {
          const depEdgeRes = evaluateEdgeInternal(
            graph.edges.get(depId),
            graph,
            policy,
            memo,
            visitingEdges
          );
          for (const legId of depEdgeRes.legacyEvidenceIds) {
            legacyEvidenceIds.add(legId);
          }
          if (depEdgeRes.proofStatus === 'CONTRADICTED') {
            depContradicted = true;
            depMinScoreInt = 0;
            depMinConfidence = 0;
          } else {
            depMinScoreInt = Math.min(depMinScoreInt, depEdgeRes.scoreInt);
            depMinConfidence = Math.min(depMinConfidence, depEdgeRes.confidence);
            if (depEdgeRes.proofStatus !== 'PROVEN_STATIC') {
              depStatic = false;
            }
          }
        } else if (graph.evidence.has(depId)) {
          const depEv = graph.evidence.get(depId);
          if (graph.snapshotHash && depEv.snapshotHash !== graph.snapshotHash) {
            depContradicted = true;
            depMinScoreInt = 0;
            depMinConfidence = 0;
          } else {
            if (depEv.kind === 'LEGACY_MAPPER') {
              legacyEvidenceIds.add(depEv.id);
            }
            const capInt = getWitnessCapInt(depEv, policy);
            depMinScoreInt = Math.min(depMinScoreInt, capInt);
            depMinConfidence = Math.min(depMinConfidence, witnessConfidence(depEv, capInt));
            const nested = evaluateWitnessDependency(depEv, visitingEv);
            if (nested.contradicted) {
              depContradicted = true;
              depMinScoreInt = 0;
              depMinConfidence = 0;
            } else {
              depMinScoreInt = Math.min(depMinScoreInt, nested.scoreInt);
              depMinConfidence = Math.min(depMinConfidence, nested.confidence);
              if (!nested.isStatic) {
                depStatic = false;
              }
            }
          }
        } else if (!graph.nodes.has(depId)) {
          failEvidenceGraph(
            EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
            `Evidence "${witness.id}" references unknown dependency "${depId}".`,
            `evidence[${witness.id}].dependencies`
          );
        }
      }

      visitingEv.delete(witness.id);
      return {
        scoreInt: depMinScoreInt,
        confidence: depMinConfidence,
        isStatic: depStatic,
        contradicted: depContradicted
      };
    };

    const eligibleWitnesses = witnesses.filter((w) => scopesAreCompatible(w.scope, edge.scope));
    const kindCapInt = scaleCapToInt100(
      policy.kindCap[edge.kind],
      `policy.kindCap.${edge.kind}`
    );

    const bundles = [];
    let anyDepContradicted = false;
    const sortedProfileNames = Object.keys(policy.proofProfiles).sort(compareCanonicalStrings);

    for (const profileName of sortedProfileNames) {
      const profile = policy.proofProfiles[profileName];
      const profileCapInt = scaleCapToInt100(
        profile.cap,
        `policy.proofProfiles.${profileName}.cap`
      );
      const buckets = [];
      let missingRequiredKind = false;

      for (const reqKind of profile.requiredKinds) {
        const matching = eligibleWitnesses.filter((w) => w.kind === reqKind);
        if (matching.length === 0) {
          missingRequiredKind = true;
          break;
        }
        buckets.push(matching);
      }

      if (missingRequiredKind) {
        continue;
      }

      const tuples = enumerateCompatibleWitnessTuples(buckets);
      for (const tuple of tuples) {
        let minWitnessCapInt = 100;
        let minDepScoreInt = 100;
        let minWitnessConfidence = 1;
        let minDependencyConfidence = 1;
        let tupleStatic =
          profileName !== 'RUNTIME_OBSERVATION_ONLY' &&
          profileName !== 'LEGACY_PASSTHROUGH';
        let tupleContradicted = false;

        for (const w of tuple) {
          const wCapInt = getWitnessCapInt(w, policy);
          minWitnessCapInt = Math.min(minWitnessCapInt, wCapInt);
          minWitnessConfidence = Math.min(minWitnessConfidence, witnessConfidence(w, wCapInt));
          if (w.kind === 'RUNTIME_OBSERVATION' || w.kind === 'LEGACY_MAPPER') {
            tupleStatic = false;
          }
          const depInfo = evaluateWitnessDependency(w, new Set());
          if (depInfo.contradicted) {
            tupleContradicted = true;
            anyDepContradicted = true;
          }
          minDepScoreInt = Math.min(minDepScoreInt, depInfo.scoreInt);
          minDependencyConfidence = Math.min(minDependencyConfidence, depInfo.confidence);
          if (!depInfo.isStatic) {
            tupleStatic = false;
          }
        }

        if (tupleContradicted) {
          continue;
        }

        const bundleScoreInt = Math.min(
          kindCapInt,
          profileCapInt,
          minWitnessCapInt,
          minDepScoreInt
        );

        bundles.push({
          profileName,
          scoreInt: bundleScoreInt,
          confidence: Math.min(policy.kindCap[edge.kind], profile.cap, minWitnessConfidence, minDependencyConfidence),
          isStatic: tupleStatic && profileCapInt >= 90
        });
      }
    }

    const baseInt =
      bundles.length > 0 ? Math.max(...bundles.map((b) => b.scoreInt)) : 0;

    // Collect applicable blockers (contradictions) whose exact Scope intersects edge or an obligation
    const obligationScopes = collectEdgeObligationScopes(edge, graph);
    const directContradictionIds = new Set(edge.contradictions);
    const effects = [];

    for (const contradiction of graph.contradictions.values()) {
      const isDirect = directContradictionIds.has(contradiction.id);
      const intersectsEdge = scopesIntersect(contradiction.scope, edge.scope);
      const intersectsObligation = obligationScopes.some((oblScope) =>
        scopesIntersect(contradiction.scope, oblScope)
      );

      if (isDirect || intersectsEdge || intersectsObligation) {
        effects.push(contradiction);
      }
    }

    const hasHardConflict =
      anyDepContradicted ||
      effects.some(
        (blocker) => blocker.kind === 'HARD_CONFLICT' || blocker.impact === 'VETO'
      );

    let vetoInt = 100;
    if (hasHardConflict) {
      vetoInt = 0;
    } else if (effects.length > 0) {
      vetoInt = Math.min(
        ...effects.map((blocker) =>
          scaleCapToInt100(
            policy.blockerCap[blocker.impact],
            `policy.blockerCap.${blocker.impact}`
          )
        )
      );
    }

    if (
      edge.status === 'BLOCKED' ||
      edge.status === 'AMBIGUOUS' ||
      edge.kind === 'BLOCKS_PROOF'
    ) {
      vetoInt = Math.min(vetoInt, 65);
    }

    const subjectCap = policy.subjectCaps?.[edge.to] ?? 1;
    const scoreInt = hasHardConflict ? 0 : Math.min(baseInt, vetoInt, scaleCapToInt100(subjectCap));
    const hasStaticCompleteBundle = bundles.some(
      (b) => b.isStatic && b.scoreInt >= 90
    );
    const onlyRuntimeWitnesses =
      witnesses.length > 0 &&
      witnesses.every((w) => w.kind === 'RUNTIME_OBSERVATION');

    let proofStatus;
    if (hasHardConflict) {
      proofStatus = 'CONTRADICTED';
    } else if (
      hasStaticCompleteBundle &&
      effects.length === 0 &&
      edge.status === 'SUPPORTED' &&
      edge.kind !== 'BLOCKS_PROOF' &&
      legacyEvidenceIds.size === 0 &&
      scoreInt >= 90
    ) {
      proofStatus = 'PROVEN_STATIC';
    } else if (onlyRuntimeWitnesses) {
      proofStatus = 'OBSERVED_ONLY';
    } else {
      proofStatus = 'INCOMPLETE';
    }

    // K6 transports source precision through the same min/max/veto expression.
    // Integer x100 decisions, thresholds, native scores and proof rules stay unchanged.
    const confidence = legacyEvidenceIds.size > 0
      ? hasHardConflict ? 0 : Math.min(
        bundles.length > 0 ? Math.max(...bundles.map((bundle) => bundle.confidence)) : 0,
        int100ToScore(vetoInt), subjectCap)
      : Math.min(int100ToScore(scoreInt), subjectCap);
    const result = createEdgeScoreResult({
      confidence,
      proofStatus,
      scoreInt,
      legacyEvidenceIds
    });
    memo.set(edge.id, result);
    return result;
  } finally {
    visitingEdges.delete(edge.id);
  }
}

export function evaluateEdge(edge, graph, policy = PROMOTION_POLICY_V1) {
  assertValidEvidenceGraph(graph, 'graph');
  validatePromotionPolicy(policy, 'policy');
  return evaluateEdgeInternal(edge, graph, policy, new Map(), new Set());
}

export function evaluateRootNodeConfidence(rootNodeId, graph, policy = PROMOTION_POLICY_V1) {
  assertValidEvidenceGraph(graph, 'graph');
  validatePromotionPolicy(policy, 'policy');
  const root = graph.nodes.get(rootNodeId);
  const witnesses = Array.from(graph.evidence.values()).filter(
    (ev) => ev.subjectId === rootNodeId && (root?.attributes.nativeRender === true ? ev.providerId === 'native.render' :
      ev.kind === 'LEGACY_MAPPER' || root?.attributes.nativeUijs === true || root?.attributes.nativeDi === true || root?.attributes.nativeHttp === true || root?.attributes.nativeData === true)
  ).sort((a, b) => compareCanonicalStrings(a.id, b.id));
  if (witnesses.length === 0) return null;
  // The root has no incoming edge. Evaluate its mapped evidence through the same
  // bundle/dependency/snapshot/veto rules as links with an incoming edge.
  return evaluateEdge({
    id: rootNodeId,
    from: rootNodeId,
    to: rootNodeId,
    kind: root?.attributes.nativeDi === true ? 'DI_RESOLVES' : root?.attributes.nativeHttp === true ? 'HTTP_DISPATCH' : 'CALLS',
    location: root?.location ?? null,
    status: 'SUPPORTED',
    scope: root?.attributes.nativeUijs === true || root?.attributes.nativeDi === true || root?.attributes.nativeHttp === true || root?.attributes.nativeData === true || root?.attributes.nativeRender === true ? witnesses[0].scope : { projectId: root?.projectId },
    evidence: witnesses.map((ev) => ev.id),
    contradictions: [],
    obligations: []
  }, graph, policy).confidence;
}

function normalizeClaimInputs(arg1, arg2, arg3, arg4) {
  // Support both:
  // 1) evaluateClaim(interaction, rootNodeId, graph, policy)
  // 2) evaluateClaim(claimOrInteraction, graph, policy)
  if (arg2 && typeof arg2 === 'object' && arg2.nodes instanceof Map && arg2.edges instanceof Map) {
    const graph = arg2;
    const policy = arg3 ?? PROMOTION_POLICY_V1;
    if (!arg1 || typeof arg1 !== 'object') {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'Expected claim or interaction object as first argument.',
        'claim'
      );
    }
    const interactionId =
      typeof arg1.interactionId === 'string'
        ? arg1.interactionId
        : typeof arg1.id === 'string'
          ? arg1.id
          : null;
    if (!interactionId || interactionId.trim() !== interactionId) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'Missing valid interactionId on claim/interaction.',
        'claim.interactionId'
      );
    }
    let rootNodeId = arg1.rootNodeId;
    if (!rootNodeId) {
      for (const node of graph.nodes.values()) {
        if (node.kind === 'UI_ELEMENT') {
          rootNodeId = node.id;
          break;
        }
      }
    }
    validateSha256Hex(rootNodeId, 'rootNodeId');
    return { interactionId, rootNodeId, graph, policy };
  }

  const graph = arg3;
  const policy = arg4 ?? PROMOTION_POLICY_V1;
  let interactionId = null;

  if (typeof arg1 === 'string') {
    if (arg1.length === 0 || arg1.trim() !== arg1) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'interactionId must be a non-empty trimmed string.',
        'interaction'
      );
    }
    interactionId = arg1;
  } else if (arg1 && typeof arg1 === 'object') {
    if (
      Object.prototype.hasOwnProperty.call(arg1, 'page') &&
      Object.prototype.hasOwnProperty.call(arg1, 'selector') &&
      Object.prototype.hasOwnProperty.call(arg1, 'interaction')
    ) {
      validateInteraction(arg1, 'interaction');
      interactionId = arg1.id;
    } else if (typeof arg1.interactionId === 'string' && arg1.interactionId.trim().length > 0) {
      interactionId = arg1.interactionId.trim();
    } else if (typeof arg1.id === 'string' && arg1.id.trim().length > 0) {
      interactionId = arg1.id.trim();
    } else {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'Invalid interaction object.',
        'interaction'
      );
    }
  } else {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected interaction string or Interaction object.',
      'interaction'
    );
  }

  const rootNodeId = validateSha256Hex(arg2, 'rootNodeId');
  return { interactionId, rootNodeId, graph, policy };
}

function hasLegacyMapperEvidence(nodeId, edge, graph) {
  if (edge && Array.isArray(edge.evidence)) {
    for (const evId of edge.evidence) {
      const ev = graph.evidence.get(evId);
      if (ev && ev.kind === 'LEGACY_MAPPER' &&
        (ev.subjectId === nodeId || ev.subjectId === edge.id) &&
        ev.snapshotHash === graph.snapshotHash) {
        return true;
      }
    }
  }
  for (const ev of graph.evidence.values()) {
    if (ev.subjectId === nodeId && ev.kind === 'LEGACY_MAPPER' &&
      ev.snapshotHash === graph.snapshotHash) {
      return true;
    }
  }
  return false;
}

function isDataEdge(edge, graph, policy) {
  // Migration segmentation is query policy, not evidence of a data effect.
  // Terminal closure and the minimum chain score remain mandatory.
  if (policy.dataSubjectIds?.includes(edge.to)) return true;
  if (DATA_EDGE_KINDS.has(edge.kind)) {
    return true;
  }
  const toNode = graph.nodes.get(edge.to);
  if (toNode) {
    if (DATA_NODE_KINDS.has(toNode.kind)) {
      return true;
    }
    if (
      (toNode.attributes?.legacySegment === 'DATA' ||
        toNode.attributes?.legacyLinkKind === 'REPOSITORY') &&
      hasLegacyMapperEvidence(toNode.id, edge, graph)
    ) {
      return true;
    }
  }
  const termKind = graph.terminals.get(edge.to);
  if (termKind === 'TABLE' || termKind === 'STORED_PROCEDURE_BOUNDARY') {
    return true;
  }
  return false;
}

export function evaluateClaim(arg1, arg2, arg3 = undefined, arg4 = undefined) {
  const { interactionId, rootNodeId, graph, policy } = normalizeClaimInputs(
    arg1,
    arg2,
    arg3,
    arg4
  );
  assertValidEvidenceGraph(graph, 'graph');
  validatePromotionPolicy(policy, 'policy');

  const rootNode = graph.nodes.get(rootNodeId);
  if (!rootNode) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE,
      `rootNodeId "${rootNodeId}" does not exist in EvidenceGraph.`,
      'rootNodeId'
    );
  }

  const closure = computeEffectClosure(graph, rootNodeId, policy);
  const chosenEdgeIds = closure.chosenEdgeIds;
  const requiredEffectIds = closure.requiredEffectIds;
  const terminalIds = closure.terminalIds;

  let hasBlocksProof = !closure.complete || closure.blockers.length > 0;

  const memo = new Map();
  const edgeScoresEntries = [];
  const legacyEvidenceIds = new Set();

  const coreEdgeScoresInt = [];
  const dataEdgeScoresInt = [];
  const coreConfidenceValues = [];
  const dataConfidenceValues = [];
  const functionalEdgeResults = [];

  const rootNodeConfidence = evaluateRootNodeConfidence(rootNodeId, graph, policy);
  for (const ev of graph.evidence.values()) {
    if (ev.subjectId === rootNodeId && ev.kind === 'LEGACY_MAPPER') {
      legacyEvidenceIds.add(ev.id);
    }
  }
  if (rootNodeConfidence !== null) {
    coreEdgeScoresInt.push(scaleCapToInt100(rootNodeConfidence));
    coreConfidenceValues.push(rootNodeConfidence);
  }

  let anyHardConflict = false;
  let anyRuntimeObserved = false;
  let anyStaticPositive = false;

  for (const eId of chosenEdgeIds) {
    const edge = graph.edges.get(eId);
    const edgeRes = evaluateEdgeInternal(edge, graph, policy, memo, new Set());
    edgeScoresEntries.push([
      eId,
      Object.freeze({
        confidence: edgeRes.confidence,
        proofStatus: edgeRes.proofStatus
      })
    ]);

    for (const legId of edgeRes.legacyEvidenceIds) {
      legacyEvidenceIds.add(legId);
    }

    if (edgeRes.proofStatus === 'CONTRADICTED') {
      anyHardConflict = true;
    }
    if (edgeRes.proofStatus === 'OBSERVED_ONLY') {
      anyRuntimeObserved = true;
    }
    if (edgeRes.scoreInt > 0 && edgeRes.proofStatus !== 'OBSERVED_ONLY') {
      anyStaticPositive = true;
    }

    const belongsToData = isDataEdge(edge, graph, policy);
    (belongsToData ? dataConfidenceValues : coreConfidenceValues).push(edgeRes.confidence);
    if (edge.kind === 'BLOCKS_PROOF') {
      hasBlocksProof = true;
      // A required stopped link still constrains the claim. Skipping it can
      // raise a zero legacy cap to the generic incomplete-closure cap (.65).
      if (belongsToData) {
        dataEdgeScoresInt.push(edgeRes.scoreInt);
      } else {
        coreEdgeScoresInt.push(edgeRes.scoreInt);
      }
      continue;
    }

    if (edge.status !== 'SUPPORTED') {
      hasBlocksProof = true;
    }

    functionalEdgeResults.push(edgeRes);
    if (belongsToData) {
      dataEdgeScoresInt.push(edgeRes.scoreInt);
    } else {
      coreEdgeScoresInt.push(edgeRes.scoreInt);
    }
  }

  // Check if any HARD_CONFLICT / VETO contradiction directly targets rootNode scope when no edges exist
  if (chosenEdgeIds.length === 0) {
    for (const contradiction of graph.contradictions.values()) {
      if (
        (contradiction.kind === 'HARD_CONFLICT' || contradiction.impact === 'VETO') &&
        contradiction.witnessIds.includes(rootNodeId)
      ) {
        anyHardConflict = true;
      }
    }
  }

  const hasFunctionalEdges = functionalEdgeResults.length > 0;
  const complete =
    closure.complete &&
    hasFunctionalEdges &&
    terminalIds.length > 0 &&
    !hasBlocksProof;

  const dataApplicable =
    closure.dataApplicable ||
    dataEdgeScoresInt.length > 0 ||
    !complete;

  let coreInt;
  let dataInt;
  if (!hasFunctionalEdges) {
    coreInt = 0;
    dataInt = 0;
  } else {
    coreInt = coreEdgeScoresInt.length > 0 ? Math.min(...coreEdgeScoresInt) : 100;
    if (dataEdgeScoresInt.length > 0) {
      dataInt = Math.min(...dataEdgeScoresInt);
    } else if (!dataApplicable) {
      dataInt = 100;
    } else {
      // RFC-001 §3: missing data proof when dataApplicable=true cannot be hidden with dataConfidence=1
      dataInt = 65;
    }
  }

  const terminalCapInt = scaleCapToInt100(
    closure.maxConfidenceCap,
    'closure.maxConfidenceCap'
  );

  // Ek A Decision 1: STORED_PROCEDURE_BOUNDARY accepted terminal cap <= 0.92
  const hasStoredProcedureBoundary = terminalIds.some(
    (tId) => graph.terminals.get(tId) === 'STORED_PROCEDURE_BOUNDARY'
  );
  if (hasStoredProcedureBoundary && hasFunctionalEdges) {
    dataInt = Math.min(dataInt, 92);
  }

  const completenessCapInt = complete ? Math.min(100, terminalCapInt) : 65;
  const conflictCapInt = anyHardConflict ? 0 : 100;

  const chainInt = hasFunctionalEdges
    ? Math.min(coreInt, dataInt, completenessCapInt, conflictCapInt)
    : 0;

  if (anyHardConflict) {
    coreInt = 0;
    dataInt = 0;
  }

  const allFunctionalEdgesProvenStatic =
    hasFunctionalEdges &&
    functionalEdgeResults.every(
      (r) => r.proofStatus === 'PROVEN_STATIC' && r.scoreInt >= 90
    );

  let proofStatus;
  if (anyHardConflict) {
    proofStatus = 'CONTRADICTED';
  } else if (
    complete &&
    allFunctionalEdgesProvenStatic &&
    legacyEvidenceIds.size === 0 &&
    chainInt >= 90
  ) {
    proofStatus = 'PROVEN_STATIC';
  } else if (!anyStaticPositive && anyRuntimeObserved) {
    proofStatus = 'OBSERVED_ONLY';
  } else {
    proofStatus = 'INCOMPLETE';
  }

  const completeness = complete && !anyHardConflict ? 'COMPLETE' : 'INCOMPLETE';
  let coreConfidence = int100ToScore(coreInt);
  let dataConfidence = int100ToScore(dataInt);
  let chainConfidence = int100ToScore(chainInt);
  if (legacyEvidenceIds.size > 0 && hasFunctionalEdges && !anyHardConflict) {
    coreConfidence = coreConfidenceValues.length > 0 ? Math.min(...coreConfidenceValues) : 1;
    dataConfidence = dataConfidenceValues.length > 0
      ? Math.min(...dataConfidenceValues) : dataApplicable ? 0.65 : 1;
    if (hasStoredProcedureBoundary) dataConfidence = Math.min(dataConfidence, 0.92);
    chainConfidence = Math.min(coreConfidence, dataConfidence, int100ToScore(completenessCapInt), int100ToScore(conflictCapInt));
  }
  const reviewRequired = chainInt < 90 || proofStatus !== 'PROVEN_STATIC';

  const trace = Object.freeze({
    interactionId,
    rootNodeId,
    requiredEffectIds: Object.freeze(requiredEffectIds),
    chosenEdgeIds: Object.freeze(chosenEdgeIds),
    terminalIds: Object.freeze(terminalIds),
    proofStatus,
    completeness,
    coreConfidence,
    dataConfidence,
    dataApplicable,
    chainConfidence,
    reviewRequired
  });

  validateTraceClaim(trace, 'promotionResult.trace');

  const edgeScores = createReadonlyCanonicalMap(edgeScoresEntries);
  const legacyEvidenceCount = legacyEvidenceIds.size;

  const promotionResult = {
    trace,
    edgeScores,
    legacyEvidenceCount
  };

  Object.defineProperties(promotionResult, {
    interactionId: { value: trace.interactionId, enumerable: false },
    rootNodeId: { value: trace.rootNodeId, enumerable: false },
    requiredEffectIds: { value: trace.requiredEffectIds, enumerable: false },
    chosenEdgeIds: { value: trace.chosenEdgeIds, enumerable: false },
    terminalIds: { value: trace.terminalIds, enumerable: false },
    proofStatus: { value: trace.proofStatus, enumerable: false },
    status: { value: trace.proofStatus, enumerable: false },
    completeness: { value: trace.completeness, enumerable: false },
    coreConfidence: { value: trace.coreConfidence, enumerable: false },
    dataConfidence: { value: trace.dataConfidence, enumerable: false },
    dataApplicable: { value: trace.dataApplicable, enumerable: false },
    chainConfidence: { value: trace.chainConfidence, enumerable: false },
    score: { value: trace.chainConfidence, enumerable: false },
    confidence: { value: trace.chainConfidence, enumerable: false },
    reviewRequired: { value: trace.reviewRequired, enumerable: false },
    rootNodeConfidence: { value: rootNodeConfidence, enumerable: false },
    closure: { value: closure, enumerable: false }
  });

  return Object.freeze(promotionResult);
}

export class PromotionEngine {
  constructor(policy = PROMOTION_POLICY_V1) {
    validatePromotionPolicy(policy, 'policy');
    this.policy = policy;
    Object.freeze(this);
  }

  evaluateEdge(edge, graph, overridePolicy = undefined) {
    return evaluateEdge(edge, graph, overridePolicy ?? this.policy);
  }

  evaluateClaim(arg1, arg2, arg3 = undefined, arg4 = undefined) {
    if (arg2 && typeof arg2 === 'object' && arg2.nodes instanceof Map) {
      return evaluateClaim(arg1, arg2, arg3 ?? this.policy);
    }
    return evaluateClaim(arg1, arg2, arg3, arg4 ?? this.policy);
  }

  evaluate(arg1, arg2, arg3 = undefined, arg4 = undefined) {
    return this.evaluateClaim(arg1, arg2, arg3, arg4);
  }

  static evaluateEdge(edge, graph, policy = PROMOTION_POLICY_V1) {
    return evaluateEdge(edge, graph, policy);
  }

  static evaluateClaim(arg1, arg2, arg3 = undefined, arg4 = undefined) {
    return evaluateClaim(arg1, arg2, arg3, arg4);
  }

  static evaluate(arg1, arg2, arg3 = undefined, arg4 = undefined) {
    return evaluateClaim(arg1, arg2, arg3, arg4);
  }
}
