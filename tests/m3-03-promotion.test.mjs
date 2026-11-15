import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BLOCKER_CAP_V1,
  CONTRADICTION_IMPACTS,
  EDGE_KINDS,
  EVIDENCE_GRAPH_ERROR_CODES,
  EVIDENCE_KINDS,
  EvidenceGraphError,
  GraphAssembler,
  KIND_CAP_V1,
  PROMOTION_POLICY_V1,
  PROMOTION_POLICY_VERSION,
  PROOF_PROFILES_V1,
  PromotionEngine,
  canonicalJson,
  computeContradictionId,
  computeEdgeId,
  computeEvidenceId,
  computeNodeId,
  computeObligationId,
  computeSnapshotHash,
  createPromotionPolicy,
  evaluateClaim,
  evaluateEdge,
  roundDownTo2Decimals,
  scopesIntersect,
  validateEvidence,
  validateGraphFact,
  validateLegacyCap,
  validatePromotionPolicy
} from '../packages/evidence-graph/index.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function createMulberry32(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(prng, min, maxInclusive) {
  return min + Math.floor(prng() * (maxInclusive - min + 1));
}

function pickOne(prng, items) {
  return items[Math.floor(prng() * items.length)];
}

function shuffleWithPrng(items, prng) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(prng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

const SNAP_HASH = computeSnapshotHash({
  repoRoot: '/virtual/bank-m3-03',
  files: {
    'src/Web/Views/Orders/Approve.cshtml': {
      sha256: '1111111111111111111111111111111111111111111111111111111111111111',
      bytes: 400
    },
    'src/Web/Controllers/OrdersController.cs': {
      sha256: '2222222222222222222222222222222222222222222222222222222222222222',
      bytes: 900
    },
    'src/Data/OrdersRepository.cs': {
      sha256: '3333333333333333333333333333333333333333333333333333333333333333',
      bytes: 1200
    }
  },
  projectIds: ['Bank.Web', 'Bank.Data'],
  catalogVersion: 'm3-v1'
});

const DEFAULT_LOC = Object.freeze({
  file: 'src/Web/Controllers/OrdersController.cs',
  line: 10,
  column: 4,
  sourceSha256: '2222222222222222222222222222222222222222222222222222222222222222'
});

function makeNode(snapHash, projectId, kind, canonicalIdentity, location = DEFAULT_LOC, attributes = {}) {
  const id = computeNodeId({
    snapshotHash: snapHash,
    projectId,
    kind,
    canonicalIdentity,
    location
  });
  return {
    id,
    kind,
    projectId,
    canonicalIdentity,
    location,
    attributes
  };
}

function makeEvidence(
  snapHash,
  kind,
  subjectId,
  scope,
  {
    providerId = 'provider.test',
    ruleIds = ['R1'],
    location = DEFAULT_LOC,
    facts = {},
    dependencies = [],
    reasonCodes = ['STATIC_PROOF']
  } = {}
) {
  const id = computeEvidenceId({
    snapshotHash: snapHash,
    kind,
    providerId,
    ruleIds,
    subjectId,
    location,
    scope,
    facts,
    dependencies,
    reasonCodes
  });
  return {
    id,
    kind,
    providerId,
    ruleIds,
    subjectId,
    location,
    snapshotHash: snapHash,
    scope,
    facts,
    dependencies,
    reasonCodes
  };
}

function makeEdge(
  snapHash,
  from,
  to,
  kind,
  scope,
  {
    location = DEFAULT_LOC,
    evidence = [],
    contradictions = [],
    status = 'SUPPORTED',
    obligations = [],
    reasonCodes = ['EDGE_RESOLVED']
  } = {}
) {
  const id = computeEdgeId({
    snapshotHash: snapHash,
    from,
    to,
    kind,
    location,
    scope,
    status,
    evidence,
    contradictions,
    obligations,
    reasonCodes
  });
  return {
    id,
    from,
    to,
    kind,
    location,
    evidence,
    contradictions,
    status,
    scope,
    obligations,
    reasonCodes
  };
}

function makeContradiction(
  snapHash,
  kind,
  scope,
  witnessIds,
  impact,
  reasonCode = 'BLOCKER_REASON',
  location = DEFAULT_LOC
) {
  const id = computeContradictionId({
    snapshotHash: snapHash,
    kind,
    scope,
    witnessIds,
    location,
    reasonCode,
    impact
  });
  return {
    id,
    kind,
    scope,
    witnessIds,
    location,
    reasonCode,
    impact
  };
}

describe('M3-03 K1, K2, K3 & PromotionPolicy v1 Contract Tests', () => {
  it('K1: requires snapshotHash on every GraphFact variant and fails closed when omitted', () => {
    const scope = { projectId: 'Bank.Web' };
    const n1 = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btn');
    const n2 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Approve(int)#1');
    const ev = makeEvidence(SNAP_HASH, 'ROSLYN_SYMBOL', n2.id, scope);
    const edge = makeEdge(SNAP_HASH, n1.id, n2.id, 'CALLS', scope, { evidence: [ev.id] });
    const contradiction = makeContradiction(SNAP_HASH, 'UNKNOWN_EFFECT', scope, [n2.id], 'CAP_065');

    const missingSnapshotFacts = [
      { type: 'NODE', node: n1 },
      { type: 'EDGE', edge },
      { type: 'EVIDENCE', evidence: ev },
      { type: 'CONTRADICTION', contradiction },
      { type: 'OBLIGATION', subjectId: n2.id, code: 'VERIFY_DI', scope },
      { type: 'TERMINAL', nodeId: n2.id, kind: 'PURE_RETURN', proofIds: [ev.id] }
    ];

    for (const badFact of missingSnapshotFacts) {
      assert.throws(
        () => validateGraphFact(badFact, 'fact'),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
          err.fieldPath === 'fact.snapshotHash',
        `Expected ${badFact.type} without snapshotHash to fail closed`
      );
      assert.throws(
        () => GraphAssembler.ingest([badFact]),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );
    }
  });

  it('K2: preserves EvidenceGraph.obligations and populates ReadonlyMap obligationScopes keyed by canonical SHA(subjectId|code|scope)', () => {
    const scopeA = { projectId: 'Bank.Web', contractId: 'Bank.Web.IServiceA' };
    const scopeB = { projectId: 'Bank.Web', contractId: 'Bank.Web.IServiceB' };
    const n1 = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btn');
    const n2 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Approve(int)#1');
    const edge = makeEdge(SNAP_HASH, n1.id, n2.id, 'CALLS', { projectId: 'Bank.Web' });

    const oblIdA = computeObligationId({
      subjectId: edge.id,
      code: 'VERIFY_DI_CONTRACT',
      scope: scopeA
    });
    const oblIdB = computeObligationId(edge.id, 'VERIFY_DI_CONTRACT', scopeB);
    assert.notEqual(oblIdA, oblIdB);

    const graph = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: n1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: n2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge },
      {
        type: 'OBLIGATION',
        snapshotHash: SNAP_HASH,
        subjectId: edge.id,
        code: 'VERIFY_DI_CONTRACT',
        scope: scopeA
      },
      {
        type: 'OBLIGATION',
        snapshotHash: SNAP_HASH,
        subjectId: edge.id,
        code: 'VERIFY_DI_CONTRACT',
        scope: scopeB
      }
    ]);

    assert.deepEqual(graph.obligations.get(edge.id), ['VERIFY_DI_CONTRACT']);
    assert.equal(graph.obligationScopes instanceof Map, true);
    assert.equal(graph.obligationScopes.size, 2);
    assert.deepEqual(graph.obligationScopes.get(oblIdA), scopeA);
    assert.deepEqual(graph.obligationScopes.get(oblIdB), scopeB);
    assert.throws(() => graph.obligationScopes.set('x', scopeA), TypeError);
  });

  it('K3: removes legacy src/*.js forwarding copies and ./src/* package.json exports', () => {
    const srcDir = join(REPO_ROOT, 'packages', 'evidence-graph', 'src');
    assert.equal(existsSync(srcDir), false, 'legacy src forwarding directory must not exist');

    const pkgJsonPath = join(REPO_ROOT, 'packages', 'evidence-graph', 'package.json');
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));

    for (const exportKey of Object.keys(pkgJson.exports)) {
      assert.equal(
        exportKey.startsWith('./src/'),
        false,
        `Forbidden ./src/* export "${exportKey}" in package.json`
      );
    }
    assert.equal(pkgJson.files.includes('src'), false);
    assert.equal(pkgJson.exports['./policy'], './policy.js');
    assert.equal(pkgJson.exports['./promotion'], './promotion.js');
  });

  it('validates PromotionPolicy v1 as a frozen closed object covering all EdgeKinds, proofProfiles, and blockerCaps', () => {
    assert.equal(PROMOTION_POLICY_V1.version, PROMOTION_POLICY_VERSION);
    assert.equal(PROMOTION_POLICY_V1.version, '1');
    assert.equal(Object.isFrozen(PROMOTION_POLICY_V1), true);
    assert.equal(Object.isFrozen(PROMOTION_POLICY_V1.kindCap), true);
    assert.equal(Object.isFrozen(PROMOTION_POLICY_V1.proofProfiles), true);
    assert.equal(Object.isFrozen(PROMOTION_POLICY_V1.blockerCap), true);

    assert.equal(validatePromotionPolicy(PROMOTION_POLICY_V1), PROMOTION_POLICY_V1);

    for (const edgeKind of EDGE_KINDS) {
      assert.equal(typeof KIND_CAP_V1[edgeKind], 'number');
    }
    assert.deepEqual(BLOCKER_CAP_V1, { VETO: 0, CAP_065: 0.65, CAP_045: 0.45 });

    // K4: LEGACY_PASSTHROUGH uses LEGACY_MAPPER, not KNOWN_API_MODEL
    assert.equal(EVIDENCE_KINDS.includes('LEGACY_MAPPER'), true);
    assert.deepEqual(PROOF_PROFILES_V1.LEGACY_PASSTHROUGH.requiredKinds, ['LEGACY_MAPPER']);

    // Closed validation negatives
    assert.throws(
      () =>
        validatePromotionPolicy({
          ...PROMOTION_POLICY_V1,
          extraField: true
        }),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
    );
    assert.throws(
      () =>
        createPromotionPolicy({
          ...PROMOTION_POLICY_V1,
          proofProfiles: {
            ...PROMOTION_POLICY_V1.proofProfiles,
            LEGACY_PASSTHROUGH: { requiredKinds: ['KNOWN_API_MODEL'], cap: 0.94 }
          }
        }),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
    );
  });
});

describe('M3-03 Semantic Removal Metamorphic Tests (RFC-001 §6 Item 3)', () => {
  it('downgrades to <= 0.88 when ROSLYN_SYMBOL/OPERATION are removed and SYNTAX_UNIQUE remains without an independent complete bundle', () => {
    const scope = { projectId: 'Bank.Web', methodId: 'OrdersController.Approve' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btn');
    const actionNode = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Approve(int)#1');

    const evRoslyn = makeEvidence(SNAP_HASH, 'ROSLYN_SYMBOL', actionNode.id, scope);
    const evTarget = makeEvidence(SNAP_HASH, 'SOURCE_TARGET_IDENTITY', actionNode.id, scope);
    const evSyntax = makeEvidence(SNAP_HASH, 'SYNTAX_UNIQUE', actionNode.id, scope);

    const edgeFull = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'CALLS', scope, {
      evidence: [evRoslyn.id, evTarget.id, evSyntax.id]
    });

    const graphFull = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRoslyn },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTarget },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSyntax },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeFull },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: actionNode.id,
        kind: 'PURE_RETURN',
        proofIds: [evTarget.id]
      }
    ]);

    const resFull = evaluateClaim('INT-SEM-1', uiNode.id, graphFull, PROMOTION_POLICY_V1);
    assert.equal(resFull.trace.chainConfidence, 0.98);
    assert.equal(resFull.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(resFull.trace.reviewRequired, false);

    // Remove ROSLYN_SYMBOL (leaving SOURCE_TARGET_IDENTITY + SYNTAX_UNIQUE)
    const edgeWithoutRoslyn = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'CALLS', scope, {
      evidence: [evTarget.id, evSyntax.id]
    });
    const graphDegraded = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTarget },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSyntax },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeWithoutRoslyn },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: actionNode.id,
        kind: 'PURE_RETURN',
        proofIds: [evTarget.id]
      }
    ]);

    const resDegraded = evaluateClaim('INT-SEM-1', uiNode.id, graphDegraded, PROMOTION_POLICY_V1);
    assert.equal(resDegraded.trace.chainConfidence, 0.88);
    assert.ok(resDegraded.trace.chainConfidence <= 0.88);
    assert.equal(resDegraded.trace.proofStatus, 'INCOMPLETE');
    assert.equal(resDegraded.trace.reviewRequired, true);
  });

  it('downgrades to <= 0.65 when ROSLYN_SYMBOL/OPERATION are removed and static completeness is absent', () => {
    const scope = { projectId: 'Bank.Web', methodId: 'OrdersController.Approve' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btn');
    const actionNode = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Approve(int)#1');

    const evRoslynOp = makeEvidence(SNAP_HASH, 'ROSLYN_OPERATION', actionNode.id, scope);
    const evFlow = makeEvidence(SNAP_HASH, 'SOURCE_FLOW', actionNode.id, scope);
    const evConvention = makeEvidence(SNAP_HASH, 'CONVENTION', actionNode.id, scope);

    // Without ROSLYN_OPERATION, only SOURCE_FLOW + CONVENTION remain (and missing terminal completeness)
    const edgeWithoutSemantic = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'CALLS', scope, {
      evidence: [evFlow.id, evConvention.id]
    });

    const graphIncomplete = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRoslynOp },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evFlow },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evConvention },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeWithoutSemantic }
    ]);

    const res = evaluateClaim('INT-SEM-2', uiNode.id, graphIncomplete, PROMOTION_POLICY_V1);
    assert.equal(res.trace.chainConfidence, 0.65);
    assert.ok(res.trace.chainConfidence <= 0.65);
    assert.equal(res.trace.proofStatus, 'INCOMPLETE');
    assert.equal(res.trace.completeness, 'INCOMPLETE');
    assert.equal(res.trace.reviewRequired, true);
  });

  it('preserves >= 0.90 PROVEN_STATIC when ROSLYN_SYMBOL/OPERATION are removed but an independent complete PACKAGE_RECIPE or METADATA bundle exists', () => {
    const scope = { projectId: 'Bank.Web', methodId: 'OrdersController.Approve' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btn');
    const clientNode = makeNode(SNAP_HASH, 'Bank.Web', 'REFIT_METHOD', 'Bank.Web::IOrdersApi.ApproveAsync(int)#1');

    const evTarget = makeEvidence(SNAP_HASH, 'SOURCE_TARGET_IDENTITY', clientNode.id, scope);
    const evRecipe = makeEvidence(SNAP_HASH, 'PACKAGE_RECIPE', clientNode.id, scope);

    const edgeRecipe = makeEdge(SNAP_HASH, uiNode.id, clientNode.id, 'REFIT_DISPATCH', scope, {
      evidence: [evRecipe.id, evTarget.id]
    });

    const graphRecipe = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: clientNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTarget },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRecipe },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeRecipe },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: clientNode.id,
        kind: 'VERIFIED_EXTERNAL',
        proofIds: [evRecipe.id]
      }
    ]);

    const res = evaluateClaim('INT-SEM-3', uiNode.id, graphRecipe, PROMOTION_POLICY_V1);
    assert.equal(res.trace.chainConfidence, 0.92);
    assert.equal(res.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(res.trace.reviewRequired, false);
  });
});

describe('M3-03 Scope Intersection & Negative Pairs (RFC-001 §2.2 & §6 Item 4)', () => {
  it('DI unknown on Contract A downgrades Contract A to 0.65 and leaves Contract B at 0.94 PROVEN_STATIC', () => {
    const scopeA = {
      projectId: 'Bank.Web',
      compositionRootId: 'Bank.Web::Program.ConfigureServices',
      contractId: 'Bank.Web::IOrderService',
      consumerSymbolId: 'Bank.Web::OrdersController'
    };
    const scopeB = {
      projectId: 'Bank.Web',
      compositionRootId: 'Bank.Web::Program.ConfigureServices',
      contractId: 'Bank.Web::IPaymentService',
      consumerSymbolId: 'Bank.Web::PaymentsController'
    };
    const blockerScopeA = {
      projectId: 'Bank.Web',
      compositionRootId: 'Bank.Web::Program.ConfigureServices',
      contractId: 'Bank.Web::IOrderService'
    };

    assert.equal(scopesIntersect(blockerScopeA, scopeA), true);
    assert.equal(scopesIntersect(blockerScopeA, scopeB), false);

    const uiA = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btnA');
    const svcA = makeNode(SNAP_HASH, 'Bank.Web', 'DI_IMPLEMENTATION', 'Bank.Web::OrderService');
    const uiB = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btnB');
    const svcB = makeNode(SNAP_HASH, 'Bank.Web', 'DI_IMPLEMENTATION', 'Bank.Web::PaymentService');

    const evDiHistA = makeEvidence(SNAP_HASH, 'DI_HISTORY', svcA.id, scopeA);
    const evActA = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', svcA.id, scopeA);
    const evDiHistB = makeEvidence(SNAP_HASH, 'DI_HISTORY', svcB.id, scopeB);
    const evActB = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', svcB.id, scopeB);

    const edgeA = makeEdge(SNAP_HASH, uiA.id, svcA.id, 'DI_RESOLVES', { projectId: 'Bank.Web' }, {
      evidence: [evDiHistA.id, evActA.id],
      obligations: ['VERIFY_DI_CONTRACT_A']
    });
    const edgeB = makeEdge(SNAP_HASH, uiB.id, svcB.id, 'DI_RESOLVES', { projectId: 'Bank.Web' }, {
      evidence: [evDiHistB.id, evActB.id],
      obligations: ['VERIFY_DI_CONTRACT_B']
    });

    const blockerOnA = makeContradiction(
      SNAP_HASH,
      'UNKNOWN_EFFECT',
      blockerScopeA,
      [svcA.id],
      'CAP_065',
      'DI_MUTATION_UNVERIFIED_ON_A'
    );

    const graph = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiA },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: svcA },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiB },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: svcB },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDiHistA },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActA },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDiHistB },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActB },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeA },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeB },
      {
        type: 'OBLIGATION',
        snapshotHash: SNAP_HASH,
        subjectId: edgeA.id,
        code: 'VERIFY_DI_CONTRACT_A',
        scope: scopeA
      },
      {
        type: 'OBLIGATION',
        snapshotHash: SNAP_HASH,
        subjectId: edgeB.id,
        code: 'VERIFY_DI_CONTRACT_B',
        scope: scopeB
      },
      { type: 'CONTRADICTION', snapshotHash: SNAP_HASH, contradiction: blockerOnA },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: svcA.id,
        kind: 'PURE_RETURN',
        proofIds: [evActA.id]
      },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: svcB.id,
        kind: 'PURE_RETURN',
        proofIds: [evActB.id]
      }
    ]);

    const resA = evaluateClaim('INT-DI-A', uiA.id, graph, PROMOTION_POLICY_V1);
    const resB = evaluateClaim('INT-DI-B', uiB.id, graph, PROMOTION_POLICY_V1);

    assert.equal(resA.trace.chainConfidence, 0.65);
    assert.equal(resA.trace.proofStatus, 'INCOMPLETE');
    assert.equal(resA.trace.reviewRequired, true);

    assert.equal(resB.trace.chainConfidence, 0.94);
    assert.equal(resB.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(resB.trace.reviewRequired, false);
  });

  it('unknown global registration in compositionRoot downgrades BOTH Contract A and Contract B', () => {
    const scopeA = {
      projectId: 'Bank.Web',
      compositionRootId: 'Bank.Web::Program.ConfigureServices',
      contractId: 'Bank.Web::IOrderService'
    };
    const scopeB = {
      projectId: 'Bank.Web',
      compositionRootId: 'Bank.Web::Program.ConfigureServices',
      contractId: 'Bank.Web::IPaymentService'
    };
    const globalBlockerScope = {
      projectId: 'Bank.Web',
      compositionRootId: 'Bank.Web::Program.ConfigureServices'
    };

    assert.equal(scopesIntersect(globalBlockerScope, scopeA), true);
    assert.equal(scopesIntersect(globalBlockerScope, scopeB), true);

    const uiA = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btnA');
    const svcA = makeNode(SNAP_HASH, 'Bank.Web', 'DI_IMPLEMENTATION', 'Bank.Web::OrderService');
    const uiB = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btnB');
    const svcB = makeNode(SNAP_HASH, 'Bank.Web', 'DI_IMPLEMENTATION', 'Bank.Web::PaymentService');

    const evDiHistA = makeEvidence(SNAP_HASH, 'DI_HISTORY', svcA.id, scopeA);
    const evActA = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', svcA.id, scopeA);
    const evDiHistB = makeEvidence(SNAP_HASH, 'DI_HISTORY', svcB.id, scopeB);
    const evActB = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', svcB.id, scopeB);

    const edgeA = makeEdge(SNAP_HASH, uiA.id, svcA.id, 'DI_RESOLVES', scopeA, {
      evidence: [evDiHistA.id, evActA.id]
    });
    const edgeB = makeEdge(SNAP_HASH, uiB.id, svcB.id, 'DI_RESOLVES', scopeB, {
      evidence: [evDiHistB.id, evActB.id]
    });

    const globalBlocker = makeContradiction(
      SNAP_HASH,
      'UNKNOWN_EFFECT',
      globalBlockerScope,
      [svcA.id, svcB.id],
      'CAP_065',
      'DI_GLOBAL_SCAN_UNVERIFIED'
    );

    const graph = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiA },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: svcA },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiB },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: svcB },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDiHistA },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActA },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDiHistB },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActB },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeA },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeB },
      { type: 'CONTRADICTION', snapshotHash: SNAP_HASH, contradiction: globalBlocker }
    ]);

    const edgeResA = evaluateEdge(edgeA, graph, PROMOTION_POLICY_V1);
    const edgeResB = evaluateEdge(edgeB, graph, PROMOTION_POLICY_V1);

    assert.equal(edgeResA.confidence, 0.65);
    assert.equal(edgeResA.proofStatus, 'INCOMPLETE');
    assert.equal(edgeResB.confidence, 0.65);
    assert.equal(edgeResB.proofStatus, 'INCOMPLETE');
  });

  it('keyed DI with serviceKey: null expands across all keys on the same contract, while concrete key narrows', () => {
    const scopeFast = {
      projectId: 'Bank.Web',
      contractId: 'Bank.Web::IGateway',
      serviceKey: 'fast'
    };
    const scopeSlow = {
      projectId: 'Bank.Web',
      contractId: 'Bank.Web::IGateway',
      serviceKey: 'slow'
    };
    const blockerKeyNull = {
      projectId: 'Bank.Web',
      contractId: 'Bank.Web::IGateway',
      serviceKey: null
    };
    const blockerKeyFast = {
      projectId: 'Bank.Web',
      contractId: 'Bank.Web::IGateway',
      serviceKey: 'fast'
    };

    assert.equal(scopesIntersect(blockerKeyNull, scopeFast), true);
    assert.equal(scopesIntersect(blockerKeyNull, scopeSlow), true);
    assert.equal(scopesIntersect(blockerKeyFast, scopeFast), true);
    assert.equal(scopesIntersect(blockerKeyFast, scopeSlow), false);

    const n1 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Send()#1');
    const nFast = makeNode(SNAP_HASH, 'Bank.Web', 'DI_IMPLEMENTATION', 'Bank.Web::FastGateway');
    const nSlow = makeNode(SNAP_HASH, 'Bank.Web', 'DI_IMPLEMENTATION', 'Bank.Web::SlowGateway');

    const evHistFast = makeEvidence(SNAP_HASH, 'DI_HISTORY', nFast.id, scopeFast);
    const evActFast = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', nFast.id, scopeFast);
    const evHistSlow = makeEvidence(SNAP_HASH, 'DI_HISTORY', nSlow.id, scopeSlow);
    const evActSlow = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', nSlow.id, scopeSlow);

    const edgeFast = makeEdge(SNAP_HASH, n1.id, nFast.id, 'DI_RESOLVES', scopeFast, {
      evidence: [evHistFast.id, evActFast.id]
    });
    const edgeSlow = makeEdge(SNAP_HASH, n1.id, nSlow.id, 'DI_RESOLVES', scopeSlow, {
      evidence: [evHistSlow.id, evActSlow.id]
    });

    const nullKeyContradiction = makeContradiction(
      SNAP_HASH,
      'AMBIGUOUS_TARGET',
      blockerKeyNull,
      [nFast.id, nSlow.id],
      'CAP_065',
      'KEYED_DI_KEY_DYNAMIC_NULL'
    );

    const graphWithNullKeyBlocker = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: n1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: nFast },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: nSlow },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evHistFast },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActFast },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evHistSlow },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActSlow },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeFast },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeSlow },
      { type: 'CONTRADICTION', snapshotHash: SNAP_HASH, contradiction: nullKeyContradiction }
    ]);

    assert.equal(evaluateEdge(edgeFast, graphWithNullKeyBlocker).confidence, 0.65);
    assert.equal(evaluateEdge(edgeSlow, graphWithNullKeyBlocker).confidence, 0.65);
  });
});

describe('M3-03 K4 LEGACY_MAPPER & LEGACY_PASSTHROUGH Tests', () => {
  it('scores legacyCap 0.92 as confidence 0.92 with proofStatus INCOMPLETE and legacyEvidenceCount = 1', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btn');
    const tableNode = makeNode(SNAP_HASH, 'Bank.Data', 'TABLE', 'Bank.Data::dbo.Orders');

    const evLegacy = makeEvidence(SNAP_HASH, 'LEGACY_MAPPER', tableNode.id, scope, {
      facts: { legacyCap: 0.92, ruleFamily: 'R20' },
      reasonCodes: ['LEGACY_R20_PASSTHROUGH']
    });

    const edge = makeEdge(SNAP_HASH, uiNode.id, tableNode.id, 'MAPS_TABLE', scope, {
      evidence: [evLegacy.id]
    });

    const graph = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evLegacy },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: tableNode.id,
        kind: 'TABLE',
        proofIds: [evLegacy.id]
      }
    ]);

    const edgeRes = evaluateEdge(edge, graph, PROMOTION_POLICY_V1);
    assert.equal(edgeRes.confidence, 0.92);
    assert.equal(edgeRes.proofStatus, 'INCOMPLETE');
    assert.equal(edgeRes.legacyEvidenceCount, 1);

    const claimRes = evaluateClaim('INT-LEGACY-1', uiNode.id, graph, PROMOTION_POLICY_V1);
    assert.equal(claimRes.trace.chainConfidence, 0.92);
    assert.equal(claimRes.trace.proofStatus, 'INCOMPLETE');
    assert.equal(claimRes.trace.reviewRequired, true);
    assert.equal(claimRes.legacyEvidenceCount, 1);
  });

  it('rejects invalid legacyCap values (>1, <0, NaN, Infinity, 3 decimals, missing)', () => {
    const scope = { projectId: 'Bank.Web' };
    const node = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Approve(int)#1');

    const badCaps = [1.01, 1.5, -0.01, Number.NaN, Number.POSITIVE_INFINITY, 0.925, 0.123, '0.92', null];
    for (const badCap of badCaps) {
      assert.throws(
        () => validateLegacyCap(badCap),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `Expected legacyCap=${String(badCap)} to be rejected`
      );

      assert.throws(
        () =>
          validateEvidence({
            id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            kind: 'LEGACY_MAPPER',
            providerId: 'prov.legacy',
            ruleIds: ['R1'],
            subjectId: node.id,
            location: DEFAULT_LOC,
            snapshotHash: SNAP_HASH,
            scope,
            facts: { legacyCap: badCap },
            dependencies: [],
            reasonCodes: ['LEGACY']
          }),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );
    }

    // Missing legacyCap on LEGACY_MAPPER
    assert.throws(
      () =>
        validateEvidence({
          id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          kind: 'LEGACY_MAPPER',
          providerId: 'prov.legacy',
          ruleIds: ['R1'],
          subjectId: node.id,
          location: DEFAULT_LOC,
          snapshotHash: SNAP_HASH,
          scope,
          facts: {},
          dependencies: [],
          reasonCodes: ['LEGACY']
        }),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
    );
  });
});

describe('M3-03 Property Tests: >= 1000 Seeded Random Graphs (Monotonicity, Hard Conflict, Permutation, Half-Bundles, >=0.90 Soundness)', () => {
  const STATIC_HIGH_PAIRS = [
    ['ROSLYN_SYMBOL', 'SOURCE_TARGET_IDENTITY'],
    ['ROSLYN_OPERATION', 'SOURCE_FLOW'],
    ['METADATA', 'SOURCE_TARGET_IDENTITY'],
    ['DI_HISTORY', 'ACTIVATION_PROOF'],
    ['ROUTE_REGISTRATION', 'SOURCE_TARGET_IDENTITY'],
    ['EF_MODEL_EFFECT', 'SOURCE_TARGET_IDENTITY'],
    ['STATIC_SQL_GRAMMAR', 'SOURCE_FLOW'],
    ['PACKAGE_RECIPE', 'SOURCE_TARGET_IDENTITY'],
    ['RAZOR_RENDER_PROOF', 'SOURCE_TARGET_IDENTITY'],
    ['EXPLICIT_TERMINAL', 'SOURCE_TARGET_IDENTITY']
  ];

  const HALF_INCOMPATIBLE_PAIRS = [
    ['ROSLYN_SYMBOL', 'ACTIVATION_PROOF'],
    ['DI_HISTORY', 'SOURCE_FLOW'],
    ['PACKAGE_RECIPE', 'SOURCE_FLOW'],
    ['STATIC_SQL_GRAMMAR', 'ACTIVATION_PROOF'],
    ['EF_MODEL_EFFECT', 'SOURCE_FLOW'],
    ['RAZOR_RENDER_PROOF', 'SOURCE_FLOW']
  ];

  function generateRandomScenario(prng, index) {
    const scopeMain = {
      projectId: 'Bank.Web',
      contractId: `Bank.Web::IService_${index % 5}`,
      routeId: `POST /api/v1/items/${index % 7}`
    };
    const scopeData = {
      projectId: 'Bank.Data',
      dbContextId: `Bank.Data::Ctx_${index % 3}`,
      operationId: 'SaveChangesAsync'
    };

    const uiNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'UI_ELEMENT',
      `src/Web/Views/Orders/Approve.cshtml#btn_${index}`
    );
    const actionNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'ACTION',
      `Bank.Web::OrdersController.Action_${index}(int)#1`
    );
    const tableNode = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'TABLE',
      `Bank.Data::dbo.Table_${index}`
    );

    const facts = [
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableNode }
    ];

    const buildEdgeEvidence = (subjectNode, scope, mode) => {
      const evList = [];
      if (mode === 0) {
        // Complete static bundle
        const [k1, k2] = pickOne(prng, STATIC_HIGH_PAIRS);
        evList.push(makeEvidence(SNAP_HASH, k1, subjectNode.id, scope));
        evList.push(makeEvidence(SNAP_HASH, k2, subjectNode.id, scope));
      } else if (mode === 1) {
        // Two incompatible half-bundles
        const [k1, k2] = pickOne(prng, HALF_INCOMPATIBLE_PAIRS);
        evList.push(makeEvidence(SNAP_HASH, k1, subjectNode.id, scope));
        evList.push(makeEvidence(SNAP_HASH, k2, subjectNode.id, scope));
      } else if (mode === 2) {
        // Single SYNTAX_UNIQUE (0.88) or CONVENTION (0.65)
        const k = prng() < 0.5 ? 'SYNTAX_UNIQUE' : 'CONVENTION';
        evList.push(makeEvidence(SNAP_HASH, k, subjectNode.id, scope));
      } else if (mode === 3) {
        // RUNTIME_OBSERVATION only
        evList.push(makeEvidence(SNAP_HASH, 'RUNTIME_OBSERVATION', subjectNode.id, scope));
      } else {
        // LEGACY_MAPPER
        const capCents = pickOne(prng, [45, 65, 88, 92, 94]);
        evList.push(
          makeEvidence(SNAP_HASH, 'LEGACY_MAPPER', subjectNode.id, scope, {
            facts: { legacyCap: Number((capCents / 100).toFixed(2)) }
          })
        );
      }
      return evList;
    };

    // Give mode 0 (complete static bundle) 40% probability so ~100+ full chains are PROVEN_STATIC
    const pickMode = () => {
      const r = prng();
      if (r < 0.4) return 0;
      if (r < 0.6) return 1;
      if (r < 0.75) return 2;
      if (r < 0.88) return 3;
      return 4;
    };
    const modeCore = pickMode();
    const modeData = pickMode();

    const evCore = buildEdgeEvidence(actionNode, scopeMain, modeCore);
    const evData = buildEdgeEvidence(tableNode, scopeData, modeData);

    for (const ev of [...evCore, ...evData]) {
      facts.push({ type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev });
    }

    const edgeCore = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scopeMain, {
      evidence: evCore.map((e) => e.id),
      obligations: ['OBL_CORE']
    });
    const edgeData = makeEdge(SNAP_HASH, actionNode.id, tableNode.id, 'MAPS_TABLE', scopeData, {
      evidence: evData.map((e) => e.id),
      obligations: ['OBL_DATA']
    });

    facts.push({ type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeCore });
    facts.push({ type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeData });
    facts.push({
      type: 'OBLIGATION',
      snapshotHash: SNAP_HASH,
      subjectId: edgeCore.id,
      code: 'OBL_CORE',
      scope: scopeMain
    });
    facts.push({
      type: 'OBLIGATION',
      snapshotHash: SNAP_HASH,
      subjectId: edgeData.id,
      code: 'OBL_DATA',
      scope: scopeData
    });

    const includeTerminal = prng() < 0.75;
    if (includeTerminal) {
      const termKind = prng() < 0.8 ? 'TABLE' : 'STORED_PROCEDURE_BOUNDARY';
      facts.push({
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: tableNode.id,
        kind: termKind,
        proofIds: [evData[0].id]
      });
    }

    if (prng() < 0.25) {
      const existingContradiction = makeContradiction(
        SNAP_HASH,
        pickOne(prng, ['UNKNOWN_EFFECT', 'MISSING_DEPENDENCY', 'UNCOVERED_BRANCH']),
        prng() < 0.5 ? scopeMain : scopeData,
        [actionNode.id],
        pickOne(prng, ['CAP_065', 'CAP_045']),
        `INITIAL_BLOCKER_${index}`
      );
      facts.push({
        type: 'CONTRADICTION',
        snapshotHash: SNAP_HASH,
        contradiction: existingContradiction
      });
    }

    return {
      index,
      uiNode,
      actionNode,
      tableNode,
      scopeMain,
      scopeData,
      edgeCore,
      edgeData,
      modeCore,
      modeData,
      facts
    };
  }

  it('verifies properties (a)-(e) across 1,050 seeded random graphs', () => {
    const prng = createMulberry32(0x20261025);
    const totalGraphs = 1050;
    let provenStaticCount = 0;
    let halfBundleCount = 0;

    for (let i = 0; i < totalGraphs; i++) {
      const scenario = generateRandomScenario(prng, i);
      const baseGraph = GraphAssembler.ingest(scenario.facts);
      const baseResult = PromotionEngine.evaluate(
        `INT-PROP-${i}`,
        scenario.uiNode.id,
        baseGraph,
        PROMOTION_POLICY_V1
      );

      // Property (d): Half-bundles never combine into a full bundle score (score == 0)
      if (scenario.modeCore === 1) {
        halfBundleCount++;
        const coreEdgeScore = baseResult.edgeScores.get(scenario.edgeCore.id);
        assert.equal(coreEdgeScore.confidence, 0);
        assert.notEqual(coreEdgeScore.proofStatus, 'PROVEN_STATIC');
      }
      if (scenario.modeData === 1) {
        halfBundleCount++;
        const dataEdgeScore = baseResult.edgeScores.get(scenario.edgeData.id);
        assert.equal(dataEdgeScore.confidence, 0);
        assert.notEqual(dataEdgeScore.proofStatus, 'PROVEN_STATIC');
      }

      // Property (e): Every result >= 0.90 with PROVEN_STATIC has a complete static bundle on all edges
      if (baseResult.trace.proofStatus === 'PROVEN_STATIC' || (baseResult.trace.chainConfidence >= 0.9 && baseResult.legacyEvidenceCount === 0)) {
        provenStaticCount++;
        assert.equal(baseResult.trace.proofStatus, 'PROVEN_STATIC');
        assert.equal(baseResult.legacyEvidenceCount, 0);
        assert.equal(scenario.modeCore, 0);
        assert.equal(scenario.modeData, 0);
        for (const [, edgeScore] of baseResult.edgeScores.entries()) {
          assert.ok(edgeScore.confidence >= 0.9);
          assert.equal(edgeScore.proofStatus, 'PROVEN_STATIC');
        }
      }

      // Property (a): Adding a Contradiction NEVER increases any edge or claim score
      const addedImpact = pickOne(prng, CONTRADICTION_IMPACTS);
      const addedScope = prng() < 0.5 ? scenario.scopeMain : scenario.scopeData;
      const addedContradiction = makeContradiction(
        SNAP_HASH,
        addedImpact === 'VETO' ? 'HARD_CONFLICT' : 'UNKNOWN_EFFECT',
        addedScope,
        [scenario.actionNode.id],
        addedImpact,
        `ADDED_CONTRADICTION_${i}`
      );
      const graphWithContradiction = GraphAssembler.ingest([
        ...scenario.facts,
        {
          type: 'CONTRADICTION',
          snapshotHash: SNAP_HASH,
          contradiction: addedContradiction
        }
      ]);
      const resultWithContradiction = PromotionEngine.evaluate(
        `INT-PROP-${i}`,
        scenario.uiNode.id,
        graphWithContradiction,
        PROMOTION_POLICY_V1
      );

      assert.ok(
        resultWithContradiction.trace.chainConfidence <= baseResult.trace.chainConfidence,
        `Claim score increased after adding contradiction at seed index ${i}`
      );
      for (const [edgeId, baseEdgeScore] of baseResult.edgeScores.entries()) {
        const afterEdgeScore = resultWithContradiction.edgeScores.get(edgeId);
        assert.ok(
          afterEdgeScore.confidence <= baseEdgeScore.confidence,
          `Edge score increased after adding contradiction at seed index ${i}`
        );
      }

      // Property (b): Hard conflict -> 0 + CONTRADICTED
      if (addedImpact === 'VETO') {
        assert.equal(resultWithContradiction.trace.chainConfidence, 0);
        assert.equal(resultWithContradiction.trace.proofStatus, 'CONTRADICTED');
        assert.equal(resultWithContradiction.trace.reviewRequired, true);
      }

      // Property (c): Fact order permutation invariance -> byte-equal PromotionResult
      const shuffledFacts = shuffleWithPrng(scenario.facts, prng);
      const shuffledGraph = GraphAssembler.ingest(shuffledFacts);
      const shuffledResult = PromotionEngine.evaluate(
        `INT-PROP-${i}`,
        scenario.uiNode.id,
        shuffledGraph,
        PROMOTION_POLICY_V1
      );
      assert.equal(
        canonicalJson(shuffledResult),
        canonicalJson(baseResult),
        `PromotionResult permutation mismatch at seed index ${i}`
      );
    }

    assert.ok(provenStaticCount > 50, 'Expected sufficient PROVEN_STATIC scenarios');
    assert.ok(halfBundleCount > 100, 'Expected sufficient half-bundle scenarios');
  });

  it('verifies integer-scaled roundDownTo2Decimals without IEEE-754 floating-point drift', () => {
    assert.equal(roundDownTo2Decimals(0.29), 0.29);
    assert.equal(roundDownTo2Decimals(0.58), 0.58);
    assert.equal(roundDownTo2Decimals(0.929), 0.92);
    assert.equal(roundDownTo2Decimals(0.8999), 0.89);
    assert.equal(roundDownTo2Decimals(0), 0);
    assert.equal(roundDownTo2Decimals(1), 1);
  });

  it('verifies claim ALL-branches min-aggregation, .65 completeness cap, BLOCKS_PROOF/cycle handling, OBSERVED_ONLY, and scope-disjoint half-bundles', () => {
    const scope = { projectId: 'Bank.Web' };
    const scopeA = { projectId: 'Bank.Web', contractId: 'Bank.Web::IServiceA' };
    const scopeB = { projectId: 'Bank.Web', contractId: 'Bank.Web::IServiceB' };

    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Approve.cshtml#btnAll');
    const actionNode = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.AllBranches()#1');
    const table1 = makeNode(SNAP_HASH, 'Bank.Data', 'TABLE', 'Bank.Data::dbo.Orders');
    const table2 = makeNode(SNAP_HASH, 'Bank.Data', 'TABLE', 'Bank.Data::dbo.AuditLogs');

    // 1. Disjoint-scope half-bundles on the same edge do not combine into DI_DETERMINISTIC_ACTIVATION
    const evDiA = makeEvidence(SNAP_HASH, 'DI_HISTORY', actionNode.id, scopeA);
    const evActB = makeEvidence(SNAP_HASH, 'ACTIVATION_PROOF', actionNode.id, scopeB);
    const edgeDisjointHalves = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'DI_RESOLVES', scope, {
      evidence: [evDiA.id, evActB.id]
    });
    const graphDisjoint = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDiA },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evActB },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeDisjointHalves }
    ]);
    const disjointRes = evaluateEdge(edgeDisjointHalves, graphDisjoint, PROMOTION_POLICY_V1);
    assert.equal(disjointRes.confidence, 0);
    assert.equal(disjointRes.proofStatus, 'INCOMPLETE');

    // 2. Multi-branch ALL claim: Branch 1 (0.94) + Branch 2 (missing terminal) -> capped at 0.65 INCOMPLETE
    const evRoslyn = makeEvidence(SNAP_HASH, 'ROSLYN_SYMBOL', actionNode.id, scope);
    const evTarget = makeEvidence(SNAP_HASH, 'SOURCE_TARGET_IDENTITY', actionNode.id, scope);
    const evEf1 = makeEvidence(SNAP_HASH, 'EF_MODEL_EFFECT', table1.id, { projectId: 'Bank.Data' });
    const evEfTarget1 = makeEvidence(SNAP_HASH, 'SOURCE_TARGET_IDENTITY', table1.id, { projectId: 'Bank.Data' });
    const evEf2 = makeEvidence(SNAP_HASH, 'EF_MODEL_EFFECT', table2.id, { projectId: 'Bank.Data' });
    const evEfTarget2 = makeEvidence(SNAP_HASH, 'SOURCE_TARGET_IDENTITY', table2.id, { projectId: 'Bank.Data' });

    const edgeUiToAction = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scope, {
      evidence: [evRoslyn.id, evTarget.id]
    });
    const edgeToTable1 = makeEdge(SNAP_HASH, actionNode.id, table1.id, 'MAPS_TABLE', { projectId: 'Bank.Data' }, {
      evidence: [evEf1.id, evEfTarget1.id]
    });
    const edgeToTable2 = makeEdge(SNAP_HASH, actionNode.id, table2.id, 'MAPS_TABLE', { projectId: 'Bank.Data' }, {
      evidence: [evEf2.id, evEfTarget2.id]
    });

    const graphMissingSecondTerminal = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: table1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: table2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRoslyn },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTarget },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evEf1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evEfTarget1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evEf2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evEfTarget2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToAction },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeToTable1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeToTable2 },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: table1.id,
        kind: 'TABLE',
        proofIds: [evEf1.id]
      }
    ]);

    const resMissingBranch = evaluateClaim(
      'INT-BRANCH-INCOMPLETE',
      uiNode.id,
      graphMissingSecondTerminal,
      PROMOTION_POLICY_V1
    );
    assert.equal(resMissingBranch.trace.chainConfidence, 0.65);
    assert.equal(resMissingBranch.trace.completeness, 'INCOMPLETE');
    assert.equal(resMissingBranch.trace.proofStatus, 'INCOMPLETE');
    assert.equal(resMissingBranch.trace.reviewRequired, true);

    // 3. Cycle detection -> BLOCKS_PROOF (capped at 0.65, INCOMPLETE)
    const edgeCycleBack = makeEdge(SNAP_HASH, actionNode.id, uiNode.id, 'CALLS', scope, {
      evidence: [evRoslyn.id, evTarget.id]
    });
    const graphWithCycle = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: table1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRoslyn },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTarget },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evEf1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evEfTarget1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToAction },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeToTable1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeCycleBack },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: table1.id,
        kind: 'TABLE',
        proofIds: [evEf1.id]
      }
    ]);
    const resCycle = evaluateClaim('INT-CYCLE', uiNode.id, graphWithCycle, PROMOTION_POLICY_V1);
    assert.equal(resCycle.trace.chainConfidence, 0.65);
    assert.equal(resCycle.trace.completeness, 'INCOMPLETE');
    assert.equal(resCycle.trace.proofStatus, 'INCOMPLETE');

    // 4. RUNTIME_OBSERVATION only -> 0 + OBSERVED_ONLY
    const evRuntime = makeEvidence(SNAP_HASH, 'RUNTIME_OBSERVATION', actionNode.id, scope);
    const edgeRuntime = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'HTTP_DISPATCH', scope, {
      evidence: [evRuntime.id]
    });
    const graphRuntime = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRuntime },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeRuntime }
    ]);
    const resRuntime = evaluateClaim('INT-RUNTIME', uiNode.id, graphRuntime, PROMOTION_POLICY_V1);
    assert.equal(resRuntime.trace.chainConfidence, 0);
    assert.equal(resRuntime.trace.proofStatus, 'OBSERVED_ONLY');
    assert.equal(resRuntime.trace.reviewRequired, true);
  });
});
