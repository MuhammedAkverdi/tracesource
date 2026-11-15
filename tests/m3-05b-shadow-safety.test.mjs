import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GraphAssembler, legacyCaseToFacts, evaluateClaim, toConfMapV1,
  assessLegacyShadowSafety, summarizeShadowSafety, computeShadowDiff,
  evaluateEdge, validateLegacyCap, validateEvidence
} from '../packages/evidence-graph/index.js';

const snapshot = 'a'.repeat(64);
function run(overrides = {}, links = null) {
  const legacy = {
    id: 'K7-LOCAL', endpoint: 'YEREL_UI', links: links ?? [
      { kind: 'UI', file: 'app.js', line: 1, symbol: 'button', confidence: 0.95, reasons: ['UI_INTERACTION'] },
      { kind: 'ACTION', file: 'app.js', line: 2, symbol: 'panel.hidden', confidence: 0.94, reasons: ['LOCAL_UI_EFFECT'] }
    ], coreConfidence: 0.94, dataConfidence: 1, dataApplicable: false,
    chainConfidence: 0.94, reviewRequired: false, evidenceClass: 'STATIC_ESTIMATE', ...overrides
  };
  const facts = legacyCaseToFacts(snapshot, legacy);
  const graph = GraphAssembler.ingest(facts);
  const root = facts.find((fact) => fact.type === 'NODE').node.id;
  const promotion = evaluateClaim(legacy.id, root, graph);
  const projected = toConfMapV1(promotion, graph);
  const assess = (value = projected, result = promotion) => assessLegacyShadowSafety(legacy, result, value, graph);
  return { legacy, facts, graph, root, promotion, projected, assess };
}

test('K5/K7: only K4 false-to-true review is expected; raw false cannot bypass engine authority', () => {
  const item = run();
  const report = item.assess();
  assert.equal(report.gate.passed, true);
  assert.equal(report.goldenBytesEqual, false);
  assert.deepEqual(report.changes.map((change) => change.class), ['K4_LEGACY_REVIEW']);
  const rawReview = item.assess({ ...item.projected, reviewRequired: false });
  assert.equal(rawReview.gate.passed, false);
  assert.deepEqual(rawReview.authorityMismatches, ['reviewRequired']);
  const diff = computeShadowDiff(snapshot, item.legacy, item.promotion, item.projected, { graph: item.graph });
  assert.equal(diff.category, 'UNCHANGED');
  assert.equal(diff.gate.accepted, true);
  assert.equal(diff.projectorByteEqual, false);
  assert.equal(diff.safety.classCounts.K4_LEGACY_REVIEW, 1);
});

test('K6: source cap and engine result preserve .965/.925/.899; strict legacy validator remains compatible', () => {
  for (const cap of [0.965, 0.925, 0.899, 0.635, 0.1234567890123456]) {
    const links = run().legacy.links;
    links[0] = { ...links[0], confidence: cap };
    const item = run({}, links);
    const evidence = [...item.graph.evidence.values()].find((ev) => ev.subjectId === item.root);
    assert.equal(evidence.facts.legacyCap, cap);
    assert.equal(evidence.facts.legacyPrecision, 'SOURCE');
    assert.equal(item.projected.links[0].confidence, cap);
    assert.equal(item.promotion.rootNodeConfidence, cap);
    assert.equal(item.promotion.trace.coreConfidence, Math.min(cap, 0.94));
    assert.equal(item.promotion.trace.chainConfidence, Math.min(cap, 0.94));
    assert.equal(item.promotion.trace.reviewRequired, true);
    assert.notEqual(item.promotion.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(validateLegacyCap(cap, 'cap', { lossless: true }), cap);
    assert.throws(() => validateLegacyCap(cap), { code: 'EVIDENCE_GRAPH_SCHEMA_INVALID' });
    assert.doesNotThrow(() => validateEvidence(evidence));
  }
});

test('K6: precise caps cannot bypass dependency, policy, hard conflict or numeric validation', () => {
  const item = run();
  const rootEvidence = [...item.graph.evidence.values()].find((ev) => ev.subjectId === item.root);
  const edge = [...item.graph.edges.values()][0];
  const targetEvidence = item.graph.evidence.get(edge.evidence[0]);
  const evidence = new Map(item.graph.evidence);
  evidence.set(rootEvidence.id, { ...rootEvidence, facts: { ...rootEvidence.facts, legacyCap: 0.895 } });
  evidence.set(targetEvidence.id, {
    ...targetEvidence, facts: { ...targetEvidence.facts, legacyCap: 0.965 }, dependencies: [rootEvidence.id]
  });
  const dependent = { ...item.graph, evidence };
  assert.equal(evaluateEdge(edge, dependent).confidence, 0.895);
  assert.equal(evaluateClaim(item.legacy.id, item.root, dependent).trace.chainConfidence, 0.895);
  const veto = { id: 'b'.repeat(64), kind: 'HARD_CONFLICT', impact: 'VETO', scope: edge.scope,
    witnessIds: [edge.id], reasonCode: 'PRECISION_VETO' };
  const contradicted = { ...dependent, contradictions: new Map([[veto.id, veto]]) };
  assert.equal(evaluateEdge(edge, contradicted).confidence, 0);
  assert.equal(evaluateEdge(edge, contradicted).proofStatus, 'CONTRADICTED');
  assert.equal(evaluateClaim(item.legacy.id, item.root, contradicted).trace.chainConfidence, 0);
  for (const cap of [NaN, Infinity, -Infinity, -0, -0.001, 1.001, '0.965', null]) {
    assert.throws(() => validateLegacyCap(cap, 'cap', { lossless: true }), { code: 'EVIDENCE_GRAPH_SCHEMA_INVALID' });
  }
  assert.throws(() => validateEvidence({ ...rootEvidence,
    facts: { ...rootEvidence.facts, legacyPrecision: 'UNKNOWN' } }), { code: 'EVIDENCE_GRAPH_SCHEMA_INVALID' });
});

test('K6: explicit branch caps retain source precision through graph assembly and projection', () => {
  const item = run({ branches: [{ fromIndex: 0, links: [
    { kind: 'HANDLER', file: 'app.js', line: 4, symbol: 'branchHandler', confidence: 0.965, reasons: ['NAMED_HANDLER_UNIQUE'] },
    { kind: 'ACTION', file: 'app.js', line: 5, symbol: 'badge.hidden', confidence: 0.94, reasons: ['LOCAL_UI_EFFECT'] }
  ] }] });
  const branchNode = [...item.graph.nodes.values()].find((node) =>
    node.attributes.legacyBranchIndex === 0 && node.attributes.legacyBranchStepIndex === 0);
  const branchEvidence = [...item.graph.evidence.values()].find((ev) => ev.subjectId === branchNode.id);
  assert.equal(branchEvidence.facts.legacyCap, 0.965);
  assert.equal(item.projected.branches[0].links[0].confidence, 0.965);
  assert.equal(item.assess().gate.passed, true);
});

test('K7: policy reduction records the real edge kind, ID and policy cap', () => {
  const links = run().legacy.links.map((link) => ({ ...link, confidence: 0.98 }));
  const item = run({ coreConfidence: 0.98, chainConfidence: 0.98 }, links);
  const report = item.assess();
  assert.equal(report.gate.passed, true);
  assert.equal(report.unclassified.length, 0);
  for (const change of report.changes.filter((change) => change.class === 'POLICY_EDGE_CAP')) {
    assert.equal(change.edgeKind, 'HAS_LOCAL_EFFECT');
    assert.equal(change.policyCap, 0.94);
    assert.equal(change.projected, 0.94);
    assert.ok(item.graph.edges.has(change.edgeId));
  }
  assert.equal(report.classCounts.POLICY_EDGE_CAP, 3);
});

test('K7: incomplete closure with .65 cap classifies data applicability and lower confidence', () => {
  const links = run().legacy.links;
  links[1] = { ...links[1], symbol: 'fetch("/probe")' };
  const item = run({}, links);
  const report = item.assess();
  assert.equal(item.promotion.trace.completeness, 'INCOMPLETE');
  assert.equal(report.gate.passed, true);
  assert.ok(report.classCounts.CLOSURE_TERMINAL_UNPROVEN >= 2);
  for (const change of report.changes.filter((change) => change.class === 'CLOSURE_TERMINAL_UNPROVEN')) {
    assert.equal(change.terminalCap, 0.65);
    assert.ok(change.blockerCodes.length > 0);
  }
});

test('K7: a required stopped zero cap has its own BLOCKS_PROOF_MIN cause', () => {
  const links = [...run().legacy.links,
    { kind: 'UNRESOLVED', file: null, line: null, confidence: 0, reasons: ['ACTION_EFFECT_UNRESOLVED'] }];
  const item = run({}, links);
  const report = item.assess();
  assert.equal(report.gate.passed, true);
  assert.equal(report.classCounts.BLOCKS_PROOF_MIN, 2);
  for (const change of report.changes.filter((change) => change.class === 'BLOCKS_PROOF_MIN')) {
    assert.equal(change.edgeKind, 'BLOCKS_PROOF');
    assert.equal(change.projected, 0);
  }
});

test('K7 negative: source and branch shape changes fail without exposing changed source values', () => {
  const item = run();
  const modified = structuredClone(item.projected);
  modified.links[0].symbol = 'private-source-marker';
  modified.branches = [{ fromIndex: 0, links: [] }];
  const report = item.assess(modified);
  assert.equal(report.gate.passed, false);
  assert.ok(report.structuralDifferences.includes('links.0.symbol'));
  assert.ok(report.structuralDifferences.length > 1);
  assert.doesNotMatch(JSON.stringify(report), /private-source-marker/u);
});

test('K7 negative: both raised and arbitrarily lowered link scores fail; options cannot whitelist them', () => {
  const item = run();
  for (const confidence of [0.99, 0.41]) {
    const modified = structuredClone(item.projected);
    modified.links[1].confidence = confidence;
    const report = item.assess(modified);
    assert.equal(report.gate.passed, false);
    assert.ok(report.unclassified.some((diff) => diff.path === 'links.1.confidence'));
    assert.ok(report.authorityMismatches.includes('links.1.confidence'));
    if (confidence > 0.94) assert.ok(report.confidenceIncreases.includes('links.1.confidence'));
    const diff = computeShadowDiff(snapshot, item.legacy, item.promotion, modified,
      { graph: item.graph, allowShapeChange: true, oracleApproved: true, overrideCategory: 'UNCHANGED' });
    assert.equal(diff.gate.accepted, false);
  }
});

test('K7 negative: a forged claim cannot manufacture an otherwise plausible policy cause', () => {
  const item = run();
  const forged = { ...item.promotion, trace: { ...item.promotion.trace, chainConfidence: 0.5 } };
  const report = item.assess({ ...item.projected, chainConfidence: 0.5 }, forged);
  assert.equal(report.gate.passed, false);
  assert.ok(report.authorityMismatches.includes('trace'));
  assert.ok(report.authorityMismatches.includes('chainConfidence'));
});

test('K7: summary counts field occurrences and affected cases separately; fact order is deterministic', () => {
  const item = run();
  const reversed = GraphAssembler.ingest([...item.facts].reverse());
  const promotion = evaluateClaim(item.legacy.id, item.root, reversed);
  const report = assessLegacyShadowSafety(item.legacy, promotion, toConfMapV1(promotion, reversed), reversed);
  assert.deepEqual(report, item.assess());
  const summary = summarizeShadowSafety([report, report]);
  assert.equal(summary.total, 2);
  assert.equal(summary.classCounts.K4_LEGACY_REVIEW, 2);
  assert.equal(summary.classCaseCounts.K4_LEGACY_REVIEW, 2);
  assert.equal(summary['golden-bytes'].informational, true);
  assert.equal(summary.gate.passed, true);
});
