import { diFacts, DI_PROVIDER_ID, DI_PROVIDER_VERSION } from './di-provider.js';
import { computeNodeId, computeEdgeId, computeEvidenceId, computeContradictionId } from '../identity.js';
import { validateGraphFact } from '../schema.js';

/** Replace DI-owned legacy witnesses, retaining only v1 presentation metadata. */
export function replaceLegacyDiFacts(snapshot, legacyFacts, analysis) {
  const native = diFacts(snapshot, analysis);
  const hash = snapshot.snapshotHash;
  const facts = [...legacyFacts];
  const nodes = facts.filter(f => f.type === 'NODE').map(f => f.node);
  const nativeEvidence = native.filter(f => f.type === 'EVIDENCE').map(f => f.evidence);
  const nativeRegistrations = native.filter(f => f.type === 'NODE' && f.node.kind === 'DI_REGISTRATION').map(f => f.node);
  const groupBy = (rows, keyOf) => {
    const index = new Map();
    for (const row of rows) { const key = keyOf(row); if (!index.has(key)) index.set(key, []); index.get(key).push(row); }
    return index;
  };
  const typesByFile = groupBy(analysis?.types ?? [], t => t.file);
  const singlesByImplementation = groupBy(analysis?.singleServiceRegistrations ?? [], r => r.implementation);
  const evidenceBySubject = groupBy(nativeEvidence, e => e.subjectId);
  const evidenceById = new Map(nativeEvidence.map(e => [e.id, e]));
  const edgesByFrom = groupBy(native.filter(f => f.type === 'EDGE').map(f => f.edge), e => e.from);
  const actionKey = (file, line, symbol) => `${file}:${line}::${symbol}`;
  const actionsByKey = groupBy(native.filter(f => f.type === 'NODE' && f.node.attributes.actionSymbol).map(f => f.node),
    n => actionKey(n.location?.file, n.location?.line, n.attributes.actionSymbol));
  const legacyBySubject = new Map(facts.filter(f => f.type === 'EVIDENCE' && f.evidence.kind === 'LEGACY_MAPPER').map(f => [f.evidence.subjectId, f.evidence]));
  const httpBySubject = groupBy(facts.filter(f => f.type === 'EVIDENCE' && f.evidence.providerId === 'native.http').map(f => f.evidence), e => e.subjectId);
  const obligationsBySubject = groupBy(native.filter(f => f.type === 'OBLIGATION'), f => f.subjectId);
  const registrationKey = r => `${r.file}:${r.column ?? r.line ?? 0}::${r.contract}::${r.implementation}`;
  const rootMarker = '::composition::';
  const registrationsByKey = groupBy(nativeRegistrations, r =>
    r.canonicalIdentity.slice(r.canonicalIdentity.indexOf(rootMarker) + rootMarker.length));
  const replacements = new Map();
  const removed = new Set();
  // Root-wide DI blockers are materialized on each DI subject below. They must
  // not be applied to the still-legacy UI/transport paths of the shared graph.
  const extra = native.filter(f => !(f.type === 'CONTRADICTION' && !f.contradiction.scope.contractId));
  for (const n of nodes) {
    const kind = n.attributes.legacyLinkKind;
    const httpWitnesses = n.attributes.nativeHttp ? httpBySubject.get(n.id) ?? [] : [];
    const old = legacyBySubject.get(n.id) ?? (httpWitnesses.length ? { facts: n.attributes, reasonCodes: [] } : null);
    const actions = actionsByKey.get(actionKey(n.attributes.file, n.attributes.line, n.attributes.symbol)) ?? [];
    const actionEdges = actions.flatMap(a => edgesByFrom.get(a.id) ?? []).filter(e => e.kind === 'DI_RESOLVES');
    if (!['SERVICE', 'REPOSITORY'].includes(kind) && !(kind === 'API_ACTION' &&
        (n.attributes.hasBinding || actionEdges.length || old?.reasonCodes.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED')))) continue;
    if (!old) continue;
    if (old.id) removed.add(old.id);
    for (const w of httpWitnesses) removed.add(w.id);
    // Presentation data is never a scoring witness.
    const attrs = { ...n.attributes, nativeDi: true, reasonCount: old.facts.reasonCount };
    for (let i = 0; i < old.facts.reasonCount; i++) attrs[`reason_${i}`] = old.facts[`reason_${i}`];
    const match = [...new Set((typesByFile.get(attrs.file) ?? []).filter(t => typeof attrs.symbol === 'string' &&
      (attrs.symbol.startsWith(t.qualifiedName + '.') || attrs.symbol.startsWith(t.name + '.')))
      .flatMap(t => singlesByImplementation.get(t.qualifiedName) ?? []))];
    const regCandidates = match.length === 1 ? registrationsByKey.get(registrationKey(match[0])) ?? [] : [];
    const reg = regCandidates.length === 1 ? regCandidates[0] : null;
    const witnesses = actionEdges.length ? actionEdges[0].evidence.map(id => evidenceById.get(id)) :
      reg ? evidenceBySubject.get(reg.id) ?? [] : [];
    const history = witnesses.find(e => e.kind === 'DI_HISTORY');
    const activation = witnesses.find(e => e.kind === 'ACTIVATION_PROOF');
    const scope = history?.scope ?? { projectId: n.attributes.legacyProjectId, compositionRootId: `${n.attributes.legacyProjectId}::composition`, contractId: n.id };
    const codes = actionEdges.length ? actions.flatMap(a => (obligationsBySubject.get(a.id) ?? []).map(f => f.code)) :
      reg ? (obligationsBySubject.get(reg.id) ?? []).map(f => f.code) : ['DI_LINK_RESOLUTION_UNVERIFIED'];
    if (actionEdges.some(e => !e.evidence.some(id => evidenceById.get(id)?.kind === 'ACTIVATION_PROOF'))) codes.push('DI_ACTION_SERVICE_PROOF_INCOMPLETE');
    if ((analysis?.diUnverifiedProjects ?? []).includes(scope.projectId)) codes.push('DI_UNKNOWN_COMPOSITION_EFFECT');
    const routeDependencies = [];
    const httpDependencies = [];
    if (kind === 'API_ACTION') {
      // Only the DI input is migrated. Route-to-action identity remains owned
      // by the legacy route family, as a mandatory dependency (never an
      // alternative bundle that could bypass an unresolved DI input).
      const route = { kind: 'ACTION', projectId: n.projectId,
        canonicalIdentity: `native.di.route::${n.id}`, location: n.location, attributes: { legacyRouteWitness: true } };
      route.id = computeNodeId({ snapshotHash: hash, ...route });
      extra.push({ type: 'NODE', snapshotHash: hash, node: route });
      for (const source of httpWitnesses.length ? httpWitnesses : [old]) {
        const routeWitness = { ...source, subjectId: route.id };
        routeWitness.id = computeEvidenceId(routeWitness);
        extra.push({ type: 'EVIDENCE', snapshotHash: hash, evidence: routeWitness });
        routeDependencies.push(routeWitness.id);
      }
    }
    // Transport wrapper proofs stay mandatory, never alternative DI bundles.
    if (kind !== 'API_ACTION' && httpWitnesses.length) {
      const inputNode = { kind: 'HTTP_CLIENT', projectId:n.projectId, canonicalIdentity:`native.di.transport::${n.id}`,
        location:n.location, attributes:{transportInput:true} };
      inputNode.id=computeNodeId({snapshotHash:hash,...inputNode});
      extra.push({type:'NODE',snapshotHash:hash,node:inputNode});
      for (const source of httpWitnesses) {
        const input = { ...source, subjectId:inputNode.id };
        input.id=computeEvidenceId(input);
        extra.push({ type: 'EVIDENCE', snapshotHash: hash, evidence: input });
        httpDependencies.push(input.id);
      }
    }
    const cloned = witnesses.map(w => {
      const e = { ...w, subjectId: n.id, location: n.location,
        dependencies: [w.id, ...actionEdges.map(edge => edge.id), ...routeDependencies, ...httpDependencies] };
      e.id = computeEvidenceId(e); extra.push({ type: 'EVIDENCE', snapshotHash: hash, evidence: e }); return e.id;
    });
    if (!activation && !codes.length) codes.push('DI_ACTIVATION_PROOF_MISSING');
    if (!history) {
      const e = { kind: 'CONVENTION', providerId: DI_PROVIDER_ID, ruleIds: ['DI'], subjectId: n.id,
        location: n.location, snapshotHash: hash, scope, facts: { unresolved: true }, dependencies: [...routeDependencies, ...httpDependencies],
        modelVersion: DI_PROVIDER_VERSION, reasonCodes: ['DI_LINK_RESOLUTION_UNVERIFIED'] };
      e.id = computeEvidenceId(e); extra.push({ type: 'EVIDENCE', snapshotHash: hash, evidence: e }); cloned.push(e.id);
    }
    for (const code of codes) {
      extra.push({ type: 'OBLIGATION', snapshotHash: hash, subjectId: n.id, code, scope });
      const c = { kind: 'UNKNOWN_EFFECT', scope, witnessIds: [n.id], location: n.location, reasonCode: code, impact: 'CAP_065' };
      c.id = computeContradictionId({ snapshotHash: hash, ...c }); extra.push({ type: 'CONTRADICTION', snapshotHash: hash, contradiction: c });
    }
    replacements.set(n.id, { node: { ...n, attributes: attrs }, scope, witnesses: cloned, codes });
  }
  const result = facts.flatMap(f => {
    if (f.type === 'EVIDENCE' && removed.has(f.evidence.id)) return [];
    if (f.type === 'NODE' && replacements.has(f.node.id)) return [{ ...f, node: replacements.get(f.node.id).node }];
    if (f.type === 'EDGE' && replacements.has(f.edge.to)) {
      const replacement = replacements.get(f.edge.to);
      const edge = { ...f.edge, kind: 'DI_RESOLVES', scope: replacement.scope,
        evidence: replacement.witnesses, status: replacement.codes.length ? 'AMBIGUOUS' : 'SUPPORTED' };
      edge.id = computeEdgeId({ snapshotHash: hash, ...edge });
      return [{ ...f, edge }];
    }
    if (f.type === 'TERMINAL' && replacements.has(f.nodeId)) return [{ ...f, proofIds: replacements.get(f.nodeId).witnesses }];
    return [f];
  });
  result.push(...extra);
  result.forEach(validateGraphFact);
  return Object.freeze(result);
}
