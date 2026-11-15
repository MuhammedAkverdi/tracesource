import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GraphAssembler, PromotionEngine, legacyCaseToFacts,
  toConfMapV1, computeEffectClosure, evaluateEdge, validateLocalUiEffectTerminal
} from '../packages/evidence-graph/index.js';

const snapshotHash = '1'.repeat(64);
const sourceHash = '2'.repeat(64);
const snapshot = { snapshotHash, sourceFiles: [{ file: 'app.js', sha256: sourceHash }], projectIds: ['Web'] };
function makeCase(overrides = {}) {
  return {
    id: 'FIX-LOCAL', endpoint: 'YEREL_UI',
    links: [
      { kind: 'UI', file: 'app.js', line: 1, symbol: 'button', confidence: 0.95, reasons: ['Z_REASON', 'A_REASON', 'Z_REASON'] },
      { kind: 'ACTION', file: 'app.js', line: 2, symbol: 'panel.hidden', confidence: 0.94, reasons: ['LOCAL_UI_EFFECT'] }
    ],
    coreConfidence: 0.94, dataConfidence: 1, dataApplicable: false,
    chainConfidence: 0.94, reviewRequired: false, evidenceClass: 'STATIC_ESTIMATE',
    ...overrides
  };
}
function adapt(legacyCase = makeCase()) {
  const facts = legacyCaseToFacts(snapshot, legacyCase);
  const graph = GraphAssembler.ingest(facts);
  const root = facts.find((f) => f.type === 'NODE').node.id;
  const promotion = PromotionEngine.evaluate(legacyCase.id, root, graph);
  return { facts, graph, root, promotion, projected: toConfMapV1(promotion, graph) };
}
function changeNode(graph, nodeId, attributes) {
  const nodes = new Map(graph.nodes);
  nodes.set(nodeId, { ...nodes.get(nodeId), attributes });
  return { ...graph, nodes };
}

test('M3-05b A: all computed fields come from PromotionEngine, including reviewRequired', () => {
  const { graph, root, promotion, projected } = adapt();
  for (const key of ['coreConfidence', 'dataConfidence', 'dataApplicable', 'chainConfidence', 'reviewRequired']) {
    assert.equal(projected[key], promotion.trace[key], key);
  }
  assert.equal(projected.reviewRequired, true);
  const attrs = graph.nodes.get(root).attributes;
  const poisoned = changeNode(graph, root, {
    ...attrs, legacyCore: 1, legacyData: 1, legacyChain: 1, legacyReview: false,
    legacyCoreHex: '31', legacyBranchesHex: Buffer.from('[{"fake":true}]').toString('hex')
  });
  assert.deepEqual(toConfMapV1(promotion, poisoned), projected);
  for (const node of graph.nodes.values()) {
    for (const key of Object.keys(node.attributes)) {
      assert.doesNotMatch(key, /Hex$|^legacy(Core|Data|Chain|Review)/u);
    }
  }
  for (const ev of graph.evidence.values()) {
    assert.equal(Object.keys(ev.facts).some((key) => key.endsWith('Hex')), false);
  }
});

test('M3-05b A: lowering legacyCap changes the edge, claim and projected confidence', () => {
  const { graph, root } = adapt();
  const edge = [...graph.edges.values()][0];
  const ev = graph.evidence.get(edge.evidence[0]);
  const evidence = new Map(graph.evidence);
  evidence.set(ev.id, { ...ev, facts: { ...ev.facts, legacyCap: 0.42 } });
  const lowered = { ...graph, evidence };
  const promotion = PromotionEngine.evaluate('FIX-LOCAL', root, lowered);
  const projected = toConfMapV1(promotion, lowered);
  assert.equal(projected.links[1].confidence, evaluateEdge(edge, lowered).confidence);
  assert.equal(projected.links[1].confidence, 0.42);
  assert.equal(projected.coreConfidence, 0.42);
  assert.equal(projected.chainConfidence, 0.42);
  assert.deepEqual(toConfMapV1(promotion.trace, lowered), projected);
});

test('M3-05b A: root evidence uses engine snapshot, dependency and veto rules', () => {
  const { graph, root } = adapt();
  const rootEvidence = [...graph.evidence.values()].find((ev) => ev.subjectId === root);
  const evidence = new Map(graph.evidence);
  evidence.set(rootEvidence.id, { ...rootEvidence, snapshotHash: '3'.repeat(64) });
  const stale = { ...graph, evidence };
  const promotion = PromotionEngine.evaluate('FIX-LOCAL', root, stale);
  assert.equal(promotion.rootNodeConfidence, 0);
  assert.equal(promotion.trace.chainConfidence, 0);
  assert.equal(toConfMapV1(promotion, stale).links[0].confidence, 0);
});

test('M3-05b A: reason order, duplicate reasons and structured link metadata survive canonical assembly', () => {
  const legacyCase = makeCase();
  const { projected } = adapt(legacyCase);
  assert.deepEqual(projected.links[0].reasons, legacyCase.links[0].reasons);
  assert.deepEqual(Object.keys(projected), Object.keys(legacyCase));
  assert.deepEqual(Object.keys(projected.links[0]), Object.keys(legacyCase.links[0]));
  assert.equal(projected.links[0].symbol, 'button');
});

test('M3-05b A: structured metadata preserves exact bytes when computed values agree with the engine', () => {
  const legacyCase = makeCase({ reviewRequired: true, endpoint: null });
  legacyCase.links[0] = {
    ...legacyCase.links[0], symbol: null, candidateCount: 1,
    formOwner: { file: 'app.js', line: 1 }
  };
  legacyCase.links[1] = {
    ...legacyCase.links[1], binding: { file: 'app.js', line: 1, symbol: 'onclick' },
    scriptSource: 'app.js', role: 'LOCAL', segment: 'CORE'
  };
  const { facts, projected } = adapt(legacyCase);
  assert.equal(JSON.stringify(projected, null, 2), JSON.stringify(legacyCase, null, 2));
  const reversed = GraphAssembler.ingest([...facts].reverse());
  const root = facts.find((f) => f.type === 'NODE').node.id;
  const promotion = PromotionEngine.evaluate(legacyCase.id, root, reversed);
  assert.equal(JSON.stringify(toConfMapV1(promotion, reversed)), JSON.stringify(projected));
});

test('M3-05b A: three-decimal legacy values cannot raise the engine score above legacyCap', () => {
  const legacyCase = makeCase();
  legacyCase.links[1].confidence = 0.945;
  const { graph, promotion, projected } = adapt(legacyCase);
  assert.equal(projected.links[1].confidence, 0.94);
  for (const edge of graph.edges.values()) {
    const res = evaluateEdge(edge, graph);
    assert.ok(res.confidence <= graph.evidence.get(edge.evidence[0]).facts.legacyCap);
  }
  assert.equal(projected.chainConfidence, promotion.trace.chainConfidence);
});

test('M3-05b A: high legacy confidence cannot change edge kind to evade a policy cap', () => {
  const local = makeCase();
  local.links[1].confidence = 0.98;
  const localResult = adapt(local);
  assert.equal([...localResult.graph.edges.values()][0].kind, 'HAS_LOCAL_EFFECT');
  assert.equal(localResult.projected.links[1].confidence, 0.94);
  const transport = makeCase({ endpoint: 'GET /probe' });
  transport.links[1] = { kind: 'REFIT', file: 'app.js', line: 2, symbol: 'Probe.Get', confidence: 0.98, reasons: ['REFIT_INTERFACE'] };
  const transportResult = adapt(transport);
  assert.equal([...transportResult.graph.edges.values()][0].kind, 'REFIT_DISPATCH');
  assert.equal(transportResult.projected.links[1].confidence, 0.92);
  const metadata = makeCase({ endpoint: 'GET /probe' });
  metadata.links[1] = { kind: 'WEB_ACTION', file: 'lib/Web.dll', line: null, symbol: 'Web.BaseController', confidence: 0.98,
    reasons: ['DLL_METADATA'], role: 'BASE_TYPE' };
  const metadataResult = adapt(metadata);
  assert.equal(metadataResult.graph.terminals.size, 0);
  assert.equal(metadataResult.promotion.trace.completeness, 'INCOMPLETE');
  assert.ok(metadataResult.projected.chainConfidence <= 0.65);
});

test('M3-05b A: a required BLOCKS_PROOF link with a zero cap cannot be raised to 0.65', () => {
  const legacyCase = makeCase({ coreConfidence: 0, chainConfidence: 0, reviewRequired: true });
  legacyCase.links.push({ kind: 'UNRESOLVED', file: null, line: null, confidence: 0, reasons: ['ACTION_EFFECT_UNRESOLVED'] });
  const { promotion, projected } = adapt(legacyCase);
  assert.equal(promotion.trace.coreConfidence, 0);
  assert.equal(projected.chainConfidence, 0);
  assert.equal(projected.links.at(-1).confidence, 0);
});

test('M3-05b A: branches are projected from reachable graph nodes and edges', () => {
  const legacyCase = makeCase({ branches: [{ fromIndex: 0, links: [
    { kind: 'ACTION', file: 'app.js', line: 4, symbol: 'badge.hidden', confidence: 0.93, reasons: ['LOCAL_UI_EFFECT'] }
  ] }] });
  const { graph, root, promotion, projected } = adapt(legacyCase);
  assert.deepEqual(projected.branches, legacyCase.branches);
  const branchNode = [...graph.nodes.values()].find((n) => n.attributes.legacyBranchIndex === 0);
  const changed = changeNode(graph, branchNode.id, { ...branchNode.attributes, symbol: 'other.hidden' });
  assert.equal(toConfMapV1(promotion, changed).branches[0].links[0].symbol, 'other.hidden');
  const edges = new Map([...graph.edges].filter(([, e]) => e.to !== branchNode.id));
  const detached = { ...graph, edges };
  const detachedPromotion = PromotionEngine.evaluate('FIX-LOCAL', root, detached);
  assert.equal(toConfMapV1(detachedPromotion, detached).branches, undefined);
});

test('M3-05b B: fetch and axios in ordinary and legacy-prefixed attributes/facts reject LOCAL_UI_EFFECT', () => {
  const { graph } = adapt();
  const edge = [...graph.edges.values()][0];
  const leaf = graph.nodes.get(edge.to);
  const ev = graph.evidence.get(edge.evidence[0]);
  const branch = { nodeIds: [leaf.id], edgeIds: [edge.id] };
  for (const key of ['snippet', 'legacyCodeSnippet', 'legacyPayload']) {
    for (const token of ['fetch("/api/probe")', 'axios.post("/api/probe")']) {
      for (const target of ['attributes', 'facts']) {
        const testLeaf = target === 'attributes' ? { ...leaf, attributes: { ...leaf.attributes, [key]: token } } : leaf;
        const testEv = target === 'facts' ? { ...ev, facts: { ...ev.facts, [key]: token } } : ev;
        const nodes = new Map(graph.nodes); nodes.set(leaf.id, testLeaf);
        const evidence = new Map(graph.evidence); evidence.set(ev.id, testEv);
        const testGraph = { ...graph, nodes, evidence };
        const result = validateLocalUiEffectTerminal(testLeaf, branch, [edge], [testEv], testGraph);
        assert.equal(result.verified, false, `${target}.${key}`);
        assert.equal(result.blockerCode, 'UNRESOLVED_EFFECT(LOCAL_UI_NETWORK_EFFECT)');
        assert.equal(result.maxConfidenceCap, 0.65);
        assert.equal(result.dataApplicable, true);
        const promotion = PromotionEngine.evaluate('FIX-LOCAL', edge.from, testGraph);
        assert.ok(promotion.trace.chainConfidence <= 0.65);
        assert.equal(promotion.trace.completeness, 'INCOMPLETE');
      }
    }
  }
});

test('M3-05b C: legacy data annotations have no effect on native nodes or unrelated legacy evidence', () => {
  const { graph, root } = adapt();
  const nativeEvidence = new Map([...graph.evidence].map(([id, ev]) => [id, {
    ...ev, kind: 'STATIC_COMPILATION', facts: {}
  }]));
  const native = { ...graph, evidence: nativeEvidence };
  const edge = [...native.edges.values()][0];
  const leaf = native.nodes.get(edge.to);
  const annotated = changeNode(native, leaf.id, { ...leaf.attributes, legacySegment: 'DATA', legacyLinkKind: 'REPOSITORY' });
  assert.deepEqual(computeEffectClosure(annotated, root), computeEffectClosure(native, root));
  assert.deepEqual(PromotionEngine.evaluate('FIX-LOCAL', root, annotated).trace,
    PromotionEngine.evaluate('FIX-LOCAL', root, native).trace);
  const unrelated = [...graph.evidence.values()].find((ev) => ev.subjectId === root);
  const evidence = new Map(annotated.evidence); evidence.set(unrelated.id, unrelated);
  const mixed = { ...annotated, evidence };
  assert.equal(computeEffectClosure(mixed, root).dataApplicable, false);
  assert.equal(PromotionEngine.evaluate('FIX-LOCAL', root, mixed).trace.dataApplicable, false);
  const edges = new Map(mixed.edges);
  edges.set(edge.id, { ...edge, evidence: [...edge.evidence, unrelated.id] });
  const forgedAssociation = { ...mixed, edges };
  assert.equal(computeEffectClosure(forgedAssociation, root).dataApplicable, false);
  assert.equal(PromotionEngine.evaluate('FIX-LOCAL', root, forgedAssociation).trace.dataApplicable, false);
  const legacyAnnotated = changeNode(graph, leaf.id, { ...leaf.attributes, legacySegment: 'DATA' });
  assert.equal(computeEffectClosure(legacyAnnotated, root).dataApplicable, true);
  assert.equal(PromotionEngine.evaluate('FIX-LOCAL', root, legacyAnnotated).trace.dataApplicable, true);
});
