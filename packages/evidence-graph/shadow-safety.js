import { evaluateClaim, roundDownTo2Decimals, scopesIntersect, collectEdgeObligationScopes } from './promotion.js';
import { PROMOTION_POLICY_V1 } from './policy.js';

export const SHADOW_SAFETY_CLASSES = Object.freeze([
  'K4_LEGACY_REVIEW', 'POLICY_EDGE_CAP', 'CLOSURE_TERMINAL_UNPROVEN', 'BLOCKS_PROOF_MIN', 'NATIVE_DI_STRICTER', 'NATIVE_HTTP_STRICTER', 'NATIVE_DATA_STRICTER', 'NATIVE_RENDER_STRICTER', 'NATIVE_UIJS_STRICTER'
]);
const CLAIM_FIELDS = new Set([
  'coreConfidence', 'dataConfidence', 'dataApplicable', 'chainConfidence', 'reviewRequired'
]);
const linkPath = /^(links\.\d+|branches\.\d+(?:\.links)?\.\d+)\.confidence$/u;

function nativeDependencyObligations(nodeId, edge, graph) {
  const rootWitnesses = edge ? [] : [...graph.evidence.values()].filter(e => e.subjectId === nodeId).map(e => e.id);
  const pending = [nodeId, ...(edge ? [edge.id] : rootWitnesses)], seen = new Set(), codes = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const code of graph.obligations.get(id) ?? []) codes.add(code);
    const witness = graph.evidence.get(id);
    if (witness) pending.push(witness.subjectId, ...witness.dependencies);
    const dependency = graph.edges.get(id);
    if (dependency) pending.push(dependency.to, ...dependency.evidence);
    const targetScope = dependency?.scope ?? (!edge && witness?.subjectId === nodeId ? witness.scope : null);
    if (targetScope) {
      const obligations = dependency ? collectEdgeObligationScopes(dependency, graph) : [];
      for (const blocker of graph.contradictions.values()) if (
        dependency?.contradictions.includes(blocker.id) || scopesIntersect(blocker.scope, targetScope) ||
        obligations.some(scope => scopesIntersect(blocker.scope, scope))) pending.push(...blocker.witnessIds);
    }
  }
  return [...codes].sort();
}

function differences(legacy, projected, path, result) {
  if (Object.is(legacy, projected)) return;
  if (legacy && projected && typeof legacy === 'object' && typeof projected === 'object') {
    const oldKeys = Object.keys(legacy), newKeys = Object.keys(projected);
    if (JSON.stringify(oldKeys) !== JSON.stringify(newKeys)) {
      result.push({ path: `${path}.@keys`, structural: true });
    }
    for (const key of new Set([...oldKeys, ...newKeys])) {
      differences(legacy[key], projected[key], path ? `${path}.${key}` : key, result);
    }
    return;
  }
  const computed = CLAIM_FIELDS.has(path) || linkPath.test(path);
  result.push(computed ? { path, legacy, projected } : { path, structural: true });
}

/** K5/K7: classify every difference by a closed, graph-backed cause; never infer proof from a score. */
export function assessLegacyShadowSafety(legacyCase, promotion, projected, graph, policy = PROMOTION_POLICY_V1) {
  const claim = promotion.trace ?? promotion;
  const fresh = evaluateClaim(claim.interactionId, claim.rootNodeId, graph, policy);
  const authorityMismatches = [];
  if (JSON.stringify(claim) !== JSON.stringify(fresh.trace)) authorityMismatches.push('trace');
  for (const field of CLAIM_FIELDS) {
    if (!Object.is(projected[field], fresh.trace[field])) authorityMismatches.push(field);
  }
  const chosen = new Set(fresh.trace.chosenEdgeIds);
  const incoming = new Map();
  for (const edge of graph.edges.values()) if (chosen.has(edge.id)) incoming.set(edge.to, edge);
  const links = new Map();
  for (const node of graph.nodes.values()) {
    const attrs = node.attributes;
    let path;
    let original;
    if (Number.isSafeInteger(attrs.legacyLinkIndex)) {
      path = `links.${attrs.legacyLinkIndex}.confidence`;
      original = legacyCase.links?.[attrs.legacyLinkIndex];
    } else if (Number.isSafeInteger(attrs.legacyBranchIndex)) {
      const branch = legacyCase.branches?.[attrs.legacyBranchIndex];
      path = `branches.${attrs.legacyBranchIndex}${Array.isArray(branch) ? '' : '.links'}.${attrs.legacyBranchStepIndex}.confidence`;
      original = (Array.isArray(branch) ? branch : branch?.links)?.[attrs.legacyBranchStepIndex];
    } else continue;
    if (!original) continue;
    const edge = incoming.get(node.id);
    const confidence = edge ? fresh.edgeScores.get(edge.id)?.confidence :
      node.id === claim.rootNodeId ? fresh.rootNodeConfidence : undefined;
    links.set(path, {
      edgeId: edge?.id ?? node.id,
      edgeKind: edge?.kind ?? 'CALLS',
      policyCap: Math.min(policy.kindCap[edge?.kind ?? 'CALLS'],
        roundDownTo2Decimals(policy.subjectCaps?.[node.id] ?? 1)),
      legacy: original.confidence,
      confidence,
      stopped: edge?.kind === 'BLOCKS_PROOF'
    });
  }
  // Check unchanged links as well: a forged projection cannot hide an engine difference.
  for (const [path, proof] of links) {
    const value = path.split('.').reduce((object, key) => object?.[key], projected);
    if (!Object.is(value, proof.confidence)) authorityMismatches.push(path);
  }
  const all = [];
  differences(legacyCase, projected, '', all);
  const structuralDifferences = all.filter((diff) => diff.structural).map((diff) => diff.path);
  const changes = [];
  const unclassified = [];
  const confidenceIncreases = [];
  const policyReductions = [...links.values()].filter((p) => p.legacy > p.policyCap && p.confidence === p.policyCap);
  const stops = [...links.values()].filter((p) => p.stopped);
  const nativeStops = [...graph.nodes.values()].filter(n => n.attributes.nativeUijs === true || n.attributes.nativeDi === true || n.attributes.nativeHttp === true || n.attributes.nativeData === true || n.attributes.nativeRender === true).flatMap(n => {
    const edge = incoming.get(n.id);
    const codes = nativeDependencyObligations(n.id, edge, graph);
    return codes.length ? [{ edgeId: edge?.id ?? n.id,
      confidence: edge ? fresh.edgeScores.get(edge.id)?.confidence : fresh.rootNodeConfidence, codes: [...codes],
      family: codes.some(code=>code.startsWith('UIJS_')) ? 'UIJS' :
        n.attributes.nativeRender === true && codes.some(code=>code.startsWith('RENDER_')) ? 'RENDER' :
        n.attributes.nativeData === true && codes.some(code=>code.startsWith('DATA_')) ? 'DATA' :
        n.attributes.nativeHttp === true && codes.some(code=>code.startsWith('HTTP_')) ? 'HTTP' : 'DI' }] : [];
  });
  const terminalUnproven = fresh.closure.branches.length === 0 || fresh.closure.branches.some(b => !b.terminalVerified);
  const closureUnproven = fresh.trace.completeness === 'INCOMPLETE' &&
    fresh.closure.complete === false && fresh.closure.blockers.length > 0 &&
    (terminalUnproven || nativeStops.length === 0);
  for (const diff of all.filter((item) => !item.structural)) {
    const { path, legacy, projected: value } = diff;
    if (typeof value === 'number' && value > legacy) confidenceIncreases.push(path);
    let classification;
    let cause = {};
    const proof = links.get(path);
    if (path === 'reviewRequired' && legacy === false && value === true &&
      fresh.legacyEvidenceCount > 0 && fresh.trace.proofStatus !== 'PROVEN_STATIC') {
      classification = 'K4_LEGACY_REVIEW';
    } else if (proof && legacy > value && value === proof.policyCap && legacy > proof.policyCap) {
      classification = 'POLICY_EDGE_CAP';
      cause = { edgeId: proof.edgeId, edgeKind: proof.edgeKind, policyCap: proof.policyCap };
    } else if (['coreConfidence', 'dataConfidence', 'chainConfidence'].includes(path) && legacy > value &&
      stops.some((stop) => stop.confidence === value)) {
      classification = 'BLOCKS_PROOF_MIN';
      const stop = stops.find((item) => item.confidence === value);
      cause = { edgeId: stop.edgeId, edgeKind: stop.edgeKind };
    } else if (closureUnproven &&
      ((path === 'dataApplicable' && legacy === false && value === true) ||
       (path === 'reviewRequired' && legacy === false && value === true) ||
       (['dataConfidence', 'coreConfidence', 'chainConfidence'].includes(path) && legacy > value && value === 0.65))) {
      classification = 'CLOSURE_TERMINAL_UNPROVEN';
      cause = { terminalCap: 0.65, blockerCodes: [...new Set(fresh.closure.blockers.map((b) => b.code))].sort() };
    } else if (['coreConfidence', 'dataConfidence', 'chainConfidence'].includes(path) && legacy > value &&
      policyReductions.some((proof) => proof.confidence === value)) {
      classification = 'POLICY_EDGE_CAP';
      const proof = policyReductions.find((item) => item.confidence === value);
      cause = { edgeId: proof.edgeId, edgeKind: proof.edgeKind, policyCap: proof.policyCap };
    }
    if (!classification && (legacy > value || (path === 'reviewRequired' || path === 'dataApplicable') && legacy === false && value === true)) {
      const stop = nativeStops.find(s => ((path === 'reviewRequired' || path === 'dataApplicable' || (path === 'dataConfidence' && legacy === 1 && value === 0.65)) ? fresh.trace.reviewRequired && s.confidence < 0.9 : s.confidence === value) && (!proof || s.edgeId === proof.edgeId));
      if (stop) {
        classification = stop.family === 'UIJS' ? 'NATIVE_UIJS_STRICTER' : stop.family === 'RENDER' ? 'NATIVE_RENDER_STRICTER' : stop.family === 'DATA' ? 'NATIVE_DATA_STRICTER' : stop.family === 'HTTP' ? 'NATIVE_HTTP_STRICTER' : 'NATIVE_DI_STRICTER';
        cause = { edgeId: stop.edgeId, obligationCodes: stop.codes.sort() };
      }
    }
    if (classification) changes.push({ ...diff, class: classification, ...cause });
    else unclassified.push(diff);
  }
  const classCounts = Object.fromEntries(SHADOW_SAFETY_CLASSES.map((name) =>
    [name, changes.filter((change) => change.class === name).length]));
  return {
    caseId: legacyCase.id,
    goldenBytesEqual: JSON.stringify(legacyCase, null, 2) === JSON.stringify(projected, null, 2),
    classCounts, changes, structuralDifferences, confidenceIncreases, unclassified, authorityMismatches,
    gate: { passed: structuralDifferences.length === 0 && confidenceIncreases.length === 0 &&
      unclassified.length === 0 && authorityMismatches.length === 0 }
  };
}

export function summarizeShadowSafety(records) {
  const classCounts = Object.fromEntries(SHADOW_SAFETY_CLASSES.map((name) =>
    [name, records.reduce((sum, record) => sum + record.classCounts[name], 0)]));
  const classCaseCounts = Object.fromEntries(SHADOW_SAFETY_CLASSES.map((name) =>
    [name, records.filter((record) => record.classCounts[name] > 0).length]));
  return {
    total: records.length,
    classCounts, classCaseCounts,
    'golden-bytes': { equal: records.filter((record) => record.goldenBytesEqual).length, total: records.length, informational: true },
    structuralDifferences: records.reduce((sum, record) => sum + record.structuralDifferences.length, 0),
    confidenceIncreases: records.reduce((sum, record) => sum + record.confidenceIncreases.length, 0),
    unclassified: records.reduce((sum, record) => sum + record.unclassified.length, 0),
    authorityMismatches: records.reduce((sum, record) => sum + record.authorityMismatches.length, 0),
    gate: { passed: records.every((record) => record.gate.passed) }
  };
}
