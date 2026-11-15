import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CLOSURE_BLOCKER_CODES,
  EVIDENCE_GRAPH_ERROR_CODES,
  EVIDENCE_KINDS,
  EXCLUSIVITY_GUARD_KINDS,
  EvidenceGraphError,
  GraphAssembler,
  PROMOTION_POLICY_V1,
  PromotionEngine,
  canonicalJson,
  computeEdgeId,
  computeEffectClosure,
  computeEvidenceId,
  computeNodeId,
  computeSnapshotHash,
  createPromotionPolicy,
  evaluateClaim,
  validateEvidence,
  validateExclusivityGuardKind
} from '../packages/evidence-graph/index.js';

function createMulberry32(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  repoRoot: '/virtual/bank-m3-04',
  files: {
    'src/Web/Views/Orders/Index.cshtml': {
      sha256: '1111111111111111111111111111111111111111111111111111111111111111',
      bytes: 512
    },
    'src/Web/Controllers/OrdersController.cs': {
      sha256: '2222222222222222222222222222222222222222222222222222222222222222',
      bytes: 1024
    },
    'src/Data/OrdersDbContext.cs': {
      sha256: '3333333333333333333333333333333333333333333333333333333333333333',
      bytes: 2048
    }
  },
  projectIds: ['Bank.Web', 'Bank.Data'],
  catalogVersion: 'm3-v1'
});

const DEFAULT_LOC = Object.freeze({
  file: 'src/Web/Controllers/OrdersController.cs',
  line: 20,
  column: 4,
  sourceSha256: '2222222222222222222222222222222222222222222222222222222222222222'
});

function makeNode(
  snapHash,
  projectId,
  kind,
  canonicalIdentity,
  location = DEFAULT_LOC,
  attributes = {}
) {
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
    providerId = 'provider.m304',
    ruleIds = ['R41'],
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

function makeStaticBundle(snapHash, subjectId, scope, primaryKind = 'ROSLYN_SYMBOL') {
  const ev1 = makeEvidence(snapHash, primaryKind, subjectId, scope);
  const ev2 = makeEvidence(snapHash, 'SOURCE_TARGET_IDENTITY', subjectId, scope);
  return [ev1, ev2];
}

describe('M3-04 RFC §8.3 Acceptance: View / Publish / SP / Conditional Missing Branch NEVER >= 0.90', () => {
  it('View missing render continuation or unverified layout/partial/component never reaches >= 0.90', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnView');
    const actionNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'ACTION',
      'Bank.Web::OrdersController.Details(int)#1',
      DEFAULT_LOC,
      { returnKind: 'View', returnsView: true }
    );

    const [ev1, ev2] = makeStaticBundle(SNAP_HASH, actionNode.id, scope);
    const edgeUiToAction = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scope, {
      evidence: [ev1.id, ev2.id]
    });

    // Case 1: Action returns View() and tries to terminate at ACTION as PURE_RETURN without rendering VIEW
    const graphNoRenderEdge = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToAction },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: actionNode.id,
        kind: 'PURE_RETURN',
        proofIds: [ev1.id]
      }
    ]);

    const closure1 = computeEffectClosure(graphNoRenderEdge, uiNode.id, PROMOTION_POLICY_V1);
    const res1 = evaluateClaim('INT-VIEW-MISSING-1', uiNode.id, graphNoRenderEdge, PROMOTION_POLICY_V1);
    assert.equal(closure1.complete, false);
    assert.ok(res1.trace.chainConfidence <= 0.65);
    assert.ok(res1.trace.chainConfidence < 0.9);
    assert.equal(res1.trace.proofStatus, 'INCOMPLETE');
    assert.equal(res1.trace.completeness, 'INCOMPLETE');

    // Case 2: Action renders View, View includes Partial + invokes ViewComponent, but ViewComponent has no terminal
    const viewNode = makeNode(SNAP_HASH, 'Bank.Web', 'VIEW', 'src/Web/Views/Orders/Details.cshtml');
    const partialNode = makeNode(SNAP_HASH, 'Bank.Web', 'PARTIAL', 'src/Web/Views/Orders/_Summary.cshtml');
    const compNode = makeNode(SNAP_HASH, 'Bank.Web', 'VIEW_COMPONENT', 'Bank.Web::OrderAuditViewComponent');

    const [evView1, evView2] = makeStaticBundle(SNAP_HASH, viewNode.id, scope, 'RAZOR_RENDER_PROOF');
    const [evPart1, evPart2] = makeStaticBundle(SNAP_HASH, partialNode.id, scope, 'RAZOR_RENDER_PROOF');
    const [evComp1, evComp2] = makeStaticBundle(SNAP_HASH, compNode.id, scope, 'RAZOR_RENDER_PROOF');

    const edgeRenders = makeEdge(SNAP_HASH, actionNode.id, viewNode.id, 'RENDERS', scope, {
      evidence: [evView1.id, evView2.id]
    });
    const edgePartial = makeEdge(SNAP_HASH, viewNode.id, partialNode.id, 'INCLUDES_PARTIAL', scope, {
      evidence: [evPart1.id, evPart2.id]
    });
    const edgeComp = makeEdge(SNAP_HASH, viewNode.id, compNode.id, 'INVOKES_COMPONENT', scope, {
      evidence: [evComp1.id, evComp2.id]
    });

    const graphMissingCompTerminal = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: viewNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: partialNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: compNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evView1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evView2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPart1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPart2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evComp1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evComp2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToAction },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeRenders },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgePartial },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeComp },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: partialNode.id,
        kind: 'PURE_RETURN',
        proofIds: [evPart2.id]
      }
      // compNode has NO terminal!
    ]);

    const closure2 = computeEffectClosure(graphMissingCompTerminal, uiNode.id, PROMOTION_POLICY_V1);
    const res2 = evaluateClaim('INT-VIEW-MISSING-2', uiNode.id, graphMissingCompTerminal, PROMOTION_POLICY_V1);
    assert.equal(closure2.complete, false);
    assert.equal(
      closure2.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.MISSING_TERMINAL),
      true
    );
    assert.equal(res2.trace.chainConfidence, 0.65);
    assert.ok(res2.trace.chainConfidence < 0.9);
    assert.equal(res2.trace.proofStatus, 'INCOMPLETE');
  });

  it('Rendered component with HTTP/Refit cannot end at WEB_ACTION (ACTION) and never reaches >= 0.90 unless downstream effect terminates', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnCompHttp');
    const action1 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Index()#1');
    const viewNode = makeNode(SNAP_HASH, 'Bank.Web', 'VIEW', 'src/Web/Views/Orders/Index.cshtml');
    const compNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'VIEW_COMPONENT',
      'Bank.Web::BalanceWidgetViewComponent',
      DEFAULT_LOC,
      { hasRefitCall: true }
    );
    const refitNode = makeNode(SNAP_HASH, 'Bank.Web', 'REFIT_METHOD', 'Bank.Web::IBalanceApi.GetBalanceAsync()#1');
    const action2 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::BalanceController.GetBalance()#1');

    const [evA1, evA2] = makeStaticBundle(SNAP_HASH, action1.id, scope);
    const [evV1, evV2] = makeStaticBundle(SNAP_HASH, viewNode.id, scope, 'RAZOR_RENDER_PROOF');
    const [evC1, evC2] = makeStaticBundle(SNAP_HASH, compNode.id, scope, 'RAZOR_RENDER_PROOF');
    const [evR1, evR2] = makeStaticBundle(SNAP_HASH, refitNode.id, scope, 'PACKAGE_RECIPE');
    const [evB1, evB2] = makeStaticBundle(SNAP_HASH, action2.id, scope);

    const e1 = makeEdge(SNAP_HASH, uiNode.id, action1.id, 'ROUTE_TO_ACTION', scope, { evidence: [evA1.id, evA2.id] });
    const e2 = makeEdge(SNAP_HASH, action1.id, viewNode.id, 'RENDERS', scope, { evidence: [evV1.id, evV2.id] });
    const e3 = makeEdge(SNAP_HASH, viewNode.id, compNode.id, 'INVOKES_COMPONENT', scope, { evidence: [evC1.id, evC2.id] });
    const e4 = makeEdge(SNAP_HASH, compNode.id, refitNode.id, 'REFIT_DISPATCH', scope, { evidence: [evR1.id, evR2.id] });
    const e5 = makeEdge(SNAP_HASH, refitNode.id, action2.id, 'ROUTE_TO_ACTION', scope, { evidence: [evB1.id, evB2.id] });

    // Stopping at action2 (WEB_ACTION) as PURE_RETURN after a rendered component Refit call -> forbidden!
    const graphStopAtWebAction = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: action1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: viewNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: compNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: refitNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: action2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evA1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evA2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evV1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evV2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evC1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evC2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evR1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evR2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evB1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evB2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e3 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e4 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e5 },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: action2.id,
        kind: 'PURE_RETURN',
        proofIds: [evB2.id]
      }
    ]);

    const closureBad = computeEffectClosure(graphStopAtWebAction, uiNode.id, PROMOTION_POLICY_V1);
    const resBad = evaluateClaim('INT-RENDER-HTTP-STOP-ACTION', uiNode.id, graphStopAtWebAction, PROMOTION_POLICY_V1);
    assert.equal(closureBad.complete, false);
    assert.equal(
      closureBad.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.WEB_ACTION_AFTER_RENDER_HTTP),
      true
    );
    assert.equal(resBad.trace.chainConfidence, 0.65);
    assert.ok(resBad.trace.chainConfidence < 0.9);
    assert.equal(resBad.trace.proofStatus, 'INCOMPLETE');
  });

  it('Publish / MediatR notification multi-handler fan-out without closed-world proof or missing a handler terminal produces UNRESOLVED_EFFECT(PUBLISH_FANOUT) and <= 0.65', () => {
    const scope = { projectId: 'Bank.Web' };
    const scopeData = { projectId: 'Bank.Data', dbContextId: 'Bank.Data::OrdersDbContext' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnPublish');
    const publishNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'METHOD',
      'Bank.Web::MediatR.IPublisher.Publish(OrderCreatedNotification)#1',
      DEFAULT_LOC,
      { isPublish: true, publishFanout: true, expectedHandlers: 2 }
    );
    const handler1 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::AuditNotificationHandler.Handle()#1');
    const handler2 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::EmailNotificationHandler.Handle()#1');
    const table1 = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'TABLE',
      'Bank.Data::dbo.AuditEntries',
      DEFAULT_LOC,
      { schema: 'dbo', table: 'AuditEntries' }
    );

    const [evPub1, evPub2] = makeStaticBundle(SNAP_HASH, publishNode.id, scope);
    const [evH1a, evH1b] = makeStaticBundle(SNAP_HASH, handler1.id, scope);
    const [evH2a, evH2b] = makeStaticBundle(SNAP_HASH, handler2.id, scope);
    const [evT1a, evT1b] = makeStaticBundle(SNAP_HASH, table1.id, scopeData, 'EF_MODEL_EFFECT');

    const edgeUiToPub = makeEdge(SNAP_HASH, uiNode.id, publishNode.id, 'CALLS', scope, {
      evidence: [evPub1.id, evPub2.id]
    });
    const edgePubToH1 = makeEdge(SNAP_HASH, publishNode.id, handler1.id, 'CALLS', scope, {
      evidence: [evH1a.id, evH1b.id]
    });
    const edgePubToH2 = makeEdge(SNAP_HASH, publishNode.id, handler2.id, 'CALLS', scope, {
      evidence: [evH2a.id, evH2b.id]
    });
    const edgeH1ToTable = makeEdge(SNAP_HASH, handler1.id, table1.id, 'MAPS_TABLE', scopeData, {
      evidence: [evT1a.id, evT1b.id]
    });

    // Only 1 handler wired when expectedHandlers=2, and no CLOSED_WORLD proof
    const graphOneHandlerOnly = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: publishNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: handler1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: table1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPub1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPub2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH1b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1b },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToPub },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgePubToH1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeH1ToTable },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: table1.id,
        kind: 'TABLE',
        proofIds: [evT1a.id]
      }
    ]);

    const closure1 = computeEffectClosure(graphOneHandlerOnly, uiNode.id, PROMOTION_POLICY_V1);
    const res1 = evaluateClaim('INT-PUBLISH-1', uiNode.id, graphOneHandlerOnly, PROMOTION_POLICY_V1);
    assert.equal(closure1.complete, false);
    assert.equal(
      closure1.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.PUBLISH_FANOUT),
      true
    );
    assert.equal(res1.trace.chainConfidence, 0.65);
    assert.ok(res1.trace.chainConfidence < 0.9);
    assert.equal(res1.trace.proofStatus, 'INCOMPLETE');

    // Now wire both handlers + CLOSED_WORLD evidence, and give handler2 a verified terminal -> COMPLETE >= 0.90!
    const evClosedWorld = makeEvidence(SNAP_HASH, 'CLOSED_WORLD', publishNode.id, scope, {
      facts: { closedHandlerSet: true, handlerCount: 2 }
    });
    const graphBothHandlersComplete = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: publishNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: handler1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: handler2 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: table1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPub1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPub2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH1b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH2a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH2b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evClosedWorld },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToPub },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgePubToH1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgePubToH2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeH1ToTable },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: table1.id,
        kind: 'TABLE',
        proofIds: [evT1a.id]
      },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: handler2.id,
        kind: 'VERIFIED_EXTERNAL',
        proofIds: [evH2b.id]
      }
    ]);

    const closureComplete = computeEffectClosure(graphBothHandlersComplete, uiNode.id, PROMOTION_POLICY_V1);
    const resComplete = evaluateClaim('INT-PUBLISH-2', uiNode.id, graphBothHandlersComplete, PROMOTION_POLICY_V1);
    assert.equal(closureComplete.complete, true);
    assert.equal(closureComplete.blockers.length, 0);
    assert.equal(resComplete.trace.chainConfidence, 0.94);
    assert.equal(resComplete.trace.proofStatus, 'PROVEN_STATIC');
  });

  it('Conditional branch / multiple HTTP calls require ALL branches; one incomplete branch caps claim at <= 0.65', () => {
    const scope = { projectId: 'Bank.Web' };
    const scopeData = { projectId: 'Bank.Data', dbContextId: 'Bank.Data::OrdersDbContext' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnCond');
    const jsNode = makeNode(SNAP_HASH, 'Bank.Web', 'JS_HANDLER', 'src/Web/Views/Orders/Index.cshtml::onSubmit()');
    const action1 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Primary()#1');
    const action2 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.SecondaryAudit()#1');
    const table1 = makeNode(SNAP_HASH, 'Bank.Data', 'TABLE', 'Bank.Data::dbo.Orders');

    const [evJs1, evJs2] = makeStaticBundle(SNAP_HASH, jsNode.id, scope);
    const [evA1a, evA1b] = makeStaticBundle(SNAP_HASH, action1.id, scope, 'ROUTE_REGISTRATION');
    const [evA2a, evA2b] = makeStaticBundle(SNAP_HASH, action2.id, scope, 'ROUTE_REGISTRATION');
    const [evT1a, evT1b] = makeStaticBundle(SNAP_HASH, table1.id, scopeData, 'EF_MODEL_EFFECT');

    const eBind = makeEdge(SNAP_HASH, uiNode.id, jsNode.id, 'BINDS_HANDLER', scope, { evidence: [evJs1.id, evJs2.id] });
    const eHttp1 = makeEdge(SNAP_HASH, jsNode.id, action1.id, 'HTTP_DISPATCH', scope, { evidence: [evA1a.id, evA1b.id] });
    const eHttp2 = makeEdge(SNAP_HASH, jsNode.id, action2.id, 'HTTP_DISPATCH', scope, { evidence: [evA2a.id, evA2b.id] });
    const eTable1 = makeEdge(SNAP_HASH, action1.id, table1.id, 'MAPS_TABLE', scopeData, { evidence: [evT1a.id, evT1b.id] });

    // Branch 1 terminates at TABLE (dbo.Orders), Branch 2 stops at action2 with no terminal
    const graph = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: jsNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: action1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: action2 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: table1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evJs1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evJs2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evA1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evA1b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evA2a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evA2b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1b },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eBind },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eHttp1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eHttp2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eTable1 },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: table1.id,
        kind: 'TABLE',
        proofIds: [evT1a.id]
      }
    ]);

    const closure = computeEffectClosure(graph, uiNode.id, PROMOTION_POLICY_V1);
    const res = evaluateClaim('INT-COND-HTTP', uiNode.id, graph, PROMOTION_POLICY_V1);
    assert.equal(closure.branches.length, 2);
    assert.equal(closure.complete, false);
    assert.equal(res.trace.chainConfidence, 0.65);
    assert.ok(res.trace.chainConfidence < 0.9);
    assert.equal(res.trace.proofStatus, 'INCOMPLETE');
    assert.equal(res.trace.completeness, 'INCOMPLETE');
  });
});

describe('M3-04 Terminal Validators & Special Rules (RFC §3 & Ek A)', () => {
  it('STORED_PROCEDURE_BOUNDARY: enforces <= 0.92 cap ("SP sınırı") when accepted, and denies completeness on TABLE-requiring branches or SP masquerading as TABLE', () => {
    const scopeWeb = { projectId: 'Bank.Web' };
    const scopeData = { projectId: 'Bank.Data', connectionId: 'Bank.Data::SqlConn' };

    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnSp');
    const actionNode = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.RunSp()#1');
    const spNode = makeNode(SNAP_HASH, 'Bank.Data', 'STORED_PROCEDURE', 'Bank.Data::dbo.usp_ReconcileOrders');

    const [evCore1, evCore2] = makeStaticBundle(SNAP_HASH, actionNode.id, scopeWeb, 'ROSLYN_SYMBOL');
    const [evSp1, evSp2] = makeStaticBundle(SNAP_HASH, spNode.id, scopeData, 'STATIC_SQL_GRAMMAR');

    const edgeCore = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scopeWeb, {
      evidence: [evCore1.id, evCore2.id]
    });
    const edgeSp = makeEdge(SNAP_HASH, actionNode.id, spNode.id, 'CALLS_PROCEDURE', scopeData, {
      evidence: [evSp1.id, evSp2.id]
    });

    const baseFacts = [
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: spNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evCore1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evCore2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSp1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSp2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeCore },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeSp },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: spNode.id,
        kind: 'STORED_PROCEDURE_BOUNDARY',
        proofIds: [evSp1.id]
      }
    ];

    // 1. Standard mode (Ek A Decision 1): STORED_PROCEDURE_BOUNDARY accepted, cap <= 0.92, panelLabel = "SP sınırı"
    const graphSp = GraphAssembler.ingest(baseFacts);
    const closureSp = computeEffectClosure(graphSp, uiNode.id, PROMOTION_POLICY_V1);
    const resSp = evaluateClaim('INT-SP-BOUNDARY', uiNode.id, graphSp, PROMOTION_POLICY_V1);

    assert.equal(closureSp.complete, true);
    assert.equal(closureSp.maxConfidenceCap, 0.92);
    const branchTerm = closureSp.terminalsByBranch.get(closureSp.branches[0].branchId);
    assert.equal(branchTerm.panelLabel, 'SP sınırı');
    assert.equal(branchTerm.verifiesTableEffect, false);
    assert.equal(resSp.trace.dataConfidence, 0.92);
    assert.equal(resSp.trace.chainConfidence, 0.92);
    assert.ok(resSp.trace.chainConfidence <= 0.92);
    assert.equal(resSp.trace.dataApplicable, true);

    // 2. Policy requirePhysicalTable=true -> STORED_PROCEDURE_BOUNDARY alone does NOT give completeness!
    const policyRequireTable = createPromotionPolicy({
      ...PROMOTION_POLICY_V1,
      requirePhysicalTable: true
    });
    const closureTableMode = computeEffectClosure(graphSp, uiNode.id, policyRequireTable);
    const resTableMode = evaluateClaim('INT-SP-TABLE-MODE', uiNode.id, graphSp, policyRequireTable);

    assert.equal(closureTableMode.complete, false);
    assert.equal(
      closureTableMode.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.SP_TABLE_UNVERIFIED),
      true
    );
    assert.equal(resTableMode.trace.chainConfidence, 0.65);
    assert.ok(resTableMode.trace.chainConfidence < 0.9);
    assert.equal(resTableMode.trace.completeness, 'INCOMPLETE');
    assert.equal(resTableMode.trace.proofStatus, 'INCOMPLETE');

    // 3. Branch with REQUIRE_TABLE obligation -> STORED_PROCEDURE_BOUNDARY alone does NOT give completeness!
    const graphBranchRequiresTable = GraphAssembler.ingest([
      ...baseFacts,
      {
        type: 'OBLIGATION',
        snapshotHash: SNAP_HASH,
        subjectId: edgeSp.id,
        code: 'REQUIRE_TABLE',
        scope: scopeData
      }
    ]);
    const closureObl = computeEffectClosure(graphBranchRequiresTable, uiNode.id, PROMOTION_POLICY_V1);
    const resObl = evaluateClaim('INT-SP-OBL-TABLE', uiNode.id, graphBranchRequiresTable, PROMOTION_POLICY_V1);
    assert.equal(closureObl.complete, false);
    assert.equal(resObl.trace.chainConfidence, 0.65);
    assert.equal(resObl.trace.proofStatus, 'INCOMPLETE');

    // 4. SP masquerading as TABLE ("TABLE: sp_name") -> rejected!
    const fakeTableSp = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'TABLE',
      'Bank.Data::TABLE: sp_ReconcileOrders',
      DEFAULT_LOC,
      { table: 'TABLE: sp_ReconcileOrders' }
    );
    const [evFake1, evFake2] = makeStaticBundle(SNAP_HASH, fakeTableSp.id, scopeData, 'STATIC_SQL_GRAMMAR');
    const edgeFake = makeEdge(SNAP_HASH, actionNode.id, fakeTableSp.id, 'EXECUTES_SQL', scopeData, {
      evidence: [evFake1.id, evFake2.id]
    });
    const graphFakeTable = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: fakeTableSp },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evCore1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evCore2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evFake1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evFake2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeCore },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeFake },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: fakeTableSp.id,
        kind: 'TABLE',
        proofIds: [evFake1.id]
      }
    ]);
    const resFake = evaluateClaim('INT-SP-MASQUERADE', uiNode.id, graphFakeTable, PROMOTION_POLICY_V1);
    assert.equal(resFake.trace.chainConfidence, 0.65);
    assert.equal(resFake.trace.completeness, 'INCOMPLETE');
    assert.equal(resFake.trace.proofStatus, 'INCOMPLETE');
  });

  it('VERIFIED_EXTERNAL (Ek A Karar 5): rejects external target whose path overlaps internal repo API prefix or lacks positive proof', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnExt');
    const clientNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'REFIT_METHOD',
      'Bank.Web::IInternalOrdersClient.ApproveAsync(int)#1',
      DEFAULT_LOC,
      { path: '/api/orders/approve' }
    );
    // Internal ROUTE node in the same scanned repository with prefix /api/orders
    const internalRouteNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'ROUTE',
      'POST /api/orders/create -> Bank.Web.Controllers.OrdersController.Create@v1',
      DEFAULT_LOC,
      { template: '/api/orders/create' }
    );

    const [ev1, ev2] = makeStaticBundle(SNAP_HASH, clientNode.id, scope, 'PACKAGE_RECIPE');
    const edge = makeEdge(SNAP_HASH, uiNode.id, clientNode.id, 'REFIT_DISPATCH', scope, {
      evidence: [ev1.id, ev2.id]
    });

    const graphOverlappingInternal = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: clientNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: internalRouteNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edge },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: clientNode.id,
        kind: 'VERIFIED_EXTERNAL',
        proofIds: [ev1.id]
      }
    ]);

    const closureOverlap = computeEffectClosure(graphOverlappingInternal, uiNode.id, PROMOTION_POLICY_V1);
    const resOverlap = evaluateClaim('INT-EXT-OVERLAP', uiNode.id, graphOverlappingInternal, PROMOTION_POLICY_V1);

    assert.equal(closureOverlap.complete, false);
    assert.equal(
      closureOverlap.blockers.some(
        (b) => b.code === CLOSURE_BLOCKER_CODES.INTERNAL_API_PREFIX_COLLISION
      ),
      true
    );
    assert.equal(resOverlap.trace.chainConfidence, 0.65);
    assert.equal(resOverlap.trace.completeness, 'INCOMPLETE');
    assert.equal(resOverlap.trace.proofStatus, 'INCOMPLETE');

    // Genuine external service with non-overlapping path /swift/v2/transfer -> VERIFIED_EXTERNAL passes!
    const genuineExtNode = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'REFIT_METHOD',
      'Bank.Web::ISwiftGateway.TransferAsync()#1',
      DEFAULT_LOC,
      { path: 'https://swift.external.example/swift/v2/transfer' }
    );
    const [evExt1, evExt2] = makeStaticBundle(SNAP_HASH, genuineExtNode.id, scope, 'PACKAGE_RECIPE');
    const edgeExt = makeEdge(SNAP_HASH, uiNode.id, genuineExtNode.id, 'REFIT_DISPATCH', scope, {
      evidence: [evExt1.id, evExt2.id]
    });

    const graphGenuineExt = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: genuineExtNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: internalRouteNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evExt1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evExt2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeExt },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: genuineExtNode.id,
        kind: 'VERIFIED_EXTERNAL',
        proofIds: [evExt1.id]
      }
    ]);

    const resGenuine = evaluateClaim('INT-EXT-GENUINE', uiNode.id, graphGenuineExt, PROMOTION_POLICY_V1);
    assert.equal(resGenuine.trace.chainConfidence, 0.92);
    assert.equal(resGenuine.trace.completeness, 'COMPLETE');
    assert.equal(resGenuine.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(resGenuine.trace.dataApplicable, false);
  });

  it('LOCAL_UI_EFFECT: rejects hidden fetch / XHR / network effects and accepts pure DOM effects', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnModal');
    const domEffectClean = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'LOCAL_EFFECT',
      'Bank.Web::Dom.Modal.Open(#confirmModal)',
      DEFAULT_LOC,
      { effect: 'classList.toggle("open")', networkFree: true }
    );
    const domEffectHiddenFetch = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'LOCAL_EFFECT',
      'Bank.Web::Dom.Modal.OpenWithTrack(#confirmModal)',
      DEFAULT_LOC,
      { effect: 'fetch("/api/telemetry")' }
    );

    const [evClean1, evClean2] = makeStaticBundle(SNAP_HASH, domEffectClean.id, scope, 'EXPLICIT_TERMINAL');
    const [evDirty1, evDirty2] = makeStaticBundle(SNAP_HASH, domEffectHiddenFetch.id, scope, 'EXPLICIT_TERMINAL');

    const edgeClean = makeEdge(SNAP_HASH, uiNode.id, domEffectClean.id, 'HAS_LOCAL_EFFECT', scope, {
      evidence: [evClean1.id, evClean2.id]
    });
    const edgeDirty = makeEdge(SNAP_HASH, uiNode.id, domEffectHiddenFetch.id, 'HAS_LOCAL_EFFECT', scope, {
      evidence: [evDirty1.id, evDirty2.id]
    });

    // 1. Clean LOCAL_UI_EFFECT -> 0.94 PROVEN_STATIC, dataApplicable = false
    const graphClean = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: domEffectClean },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evClean1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evClean2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeClean },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: domEffectClean.id,
        kind: 'LOCAL_UI_EFFECT',
        proofIds: [evClean1.id]
      }
    ]);
    const resClean = evaluateClaim('INT-LOCAL-CLEAN', uiNode.id, graphClean, PROMOTION_POLICY_V1);
    assert.equal(resClean.trace.chainConfidence, 0.94);
    assert.equal(resClean.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(resClean.trace.completeness, 'COMPLETE');
    assert.equal(resClean.trace.dataApplicable, false);

    // 2. Hidden fetch in LOCAL_UI_EFFECT -> rejected, <= 0.65 INCOMPLETE
    const graphDirty = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: domEffectHiddenFetch },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDirty1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDirty2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeDirty },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: domEffectHiddenFetch.id,
        kind: 'LOCAL_UI_EFFECT',
        proofIds: [evDirty1.id]
      }
    ]);
    const closureDirty = computeEffectClosure(graphDirty, uiNode.id, PROMOTION_POLICY_V1);
    const resDirty = evaluateClaim('INT-LOCAL-DIRTY', uiNode.id, graphDirty, PROMOTION_POLICY_V1);
    assert.equal(closureDirty.complete, false);
    assert.equal(
      closureDirty.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.LOCAL_UI_NETWORK_EFFECT),
      true
    );
    assert.equal(resDirty.trace.chainConfidence, 0.65);
    assert.equal(resDirty.trace.proofStatus, 'INCOMPLETE');
    assert.equal(resDirty.trace.completeness, 'INCOMPLETE');
  });

  it('PURE_RETURN (Ek A Karar 6): accepts whitelisted Json/Ok/Content/View + literal/parameter/DTO and rejects non-whitelisted or metadata-only returns', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnPure');

    // 1. Whitelisted Json + DTO -> COMPLETE, PROVEN_STATIC
    const actionWhitelisted = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'ACTION',
      'Bank.Web::OrdersController.Preview(OrderDto)#1',
      DEFAULT_LOC,
      { returnKind: 'Json', payloadKind: 'DTO' }
    );
    const [evW1, evW2] = makeStaticBundle(SNAP_HASH, actionWhitelisted.id, scope);
    const edgeW = makeEdge(SNAP_HASH, uiNode.id, actionWhitelisted.id, 'ROUTE_TO_ACTION', scope, {
      evidence: [evW1.id, evW2.id]
    });
    const graphWhitelisted = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionWhitelisted },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evW1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evW2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeW },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: actionWhitelisted.id,
        kind: 'PURE_RETURN',
        proofIds: [evW1.id]
      }
    ]);
    const resW = evaluateClaim('INT-PURE-OK', uiNode.id, graphWhitelisted, PROMOTION_POLICY_V1);
    assert.equal(resW.trace.chainConfidence, 0.96);
    assert.equal(resW.trace.proofStatus, 'PROVEN_STATIC');
    assert.equal(resW.trace.completeness, 'COMPLETE');
    assert.equal(resW.trace.dataApplicable, false);

    // 2. Non-whitelisted return method (e.g., RedirectToAction or FileStreamResult) -> INCOMPLETE <= 0.65
    const actionNonWhitelisted = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'ACTION',
      'Bank.Web::OrdersController.ExportFile(int)#1',
      DEFAULT_LOC,
      { returnKind: 'FileStreamResult', payloadKind: 'Stream' }
    );
    const [evNW1, evNW2] = makeStaticBundle(SNAP_HASH, actionNonWhitelisted.id, scope);
    const edgeNW = makeEdge(SNAP_HASH, uiNode.id, actionNonWhitelisted.id, 'ROUTE_TO_ACTION', scope, {
      evidence: [evNW1.id, evNW2.id]
    });
    const graphNonWhitelisted = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNonWhitelisted },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evNW1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evNW2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeNW },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: actionNonWhitelisted.id,
        kind: 'PURE_RETURN',
        proofIds: [evNW1.id]
      }
    ]);
    const closureNW = computeEffectClosure(graphNonWhitelisted, uiNode.id, PROMOTION_POLICY_V1);
    const resNW = evaluateClaim('INT-PURE-BAD', uiNode.id, graphNonWhitelisted, PROMOTION_POLICY_V1);
    assert.equal(closureNW.complete, false);
    assert.equal(
      closureNW.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.PURE_RETURN_NOT_WHITELISTED),
      true
    );
    assert.equal(resNW.trace.chainConfidence, 0.65);
    assert.equal(resNW.trace.completeness, 'INCOMPLETE');
    assert.equal(resNW.trace.proofStatus, 'INCOMPLETE');

    // 3. DLL-only / metadata-only (location = null) -> cannot prove PURE_RETURN
    const actionDllOnly = makeNode(
      SNAP_HASH,
      'Bank.Web',
      'METHOD',
      'Bank.ExternalLib::Helper.Compute()#0',
      null,
      { returnKind: 'Ok', payloadKind: 'literal' }
    );
    const [evDll1, evDll2] = makeStaticBundle(SNAP_HASH, actionDllOnly.id, scope);
    const edgeDll = makeEdge(SNAP_HASH, uiNode.id, actionDllOnly.id, 'CALLS', scope, {
      evidence: [evDll1.id, evDll2.id]
    });
    const graphDll = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionDllOnly },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDll1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evDll2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeDll },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: actionDllOnly.id,
        kind: 'PURE_RETURN',
        proofIds: [evDll1.id]
      }
    ]);
    const resDll = evaluateClaim('INT-PURE-DLL', uiNode.id, graphDll, PROMOTION_POLICY_V1);
    assert.equal(resDll.trace.chainConfidence, 0.65);
    assert.equal(resDll.trace.completeness, 'INCOMPLETE');
  });
});

describe('M3-04 Leader Decision (Open Question 2): ANY + EXCLUSIVITY_PROOF & GuardKind Validation', () => {
  it('resolves ANY branch group to chosenEdgeId for all 4 valid guardKinds when backed by static guard dependencies, and treats unproven ANY as ALL', () => {
    assert.equal(EVIDENCE_KINDS.includes('EXCLUSIVITY_PROOF'), true);
    assert.deepEqual(EXCLUSIVITY_GUARD_KINDS, [
      'PARAMETER',
      'LITERAL_SWITCH',
      'FEATURE_FLAG_CONST',
      'ROUTE_DISTINCT'
    ]);

    const scope = { projectId: 'Bank.Web' };
    const scopeData = { projectId: 'Bank.Data', dbContextId: 'Bank.Data::OrdersDbContext' };

    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnAny');
    const actionNode = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.DispatchByType(string)#1');
    const tableChosen = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'TABLE',
      'Bank.Data::dbo.DomesticOrders',
      DEFAULT_LOC,
      { groupId: 'grp-order-type', schema: 'dbo', table: 'DomesticOrders' }
    );
    const unresolvedSibling = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'STORED_PROCEDURE',
      'Bank.Data::dbo.usp_ForeignOrdersUnverified',
      DEFAULT_LOC,
      { groupId: 'grp-order-type' }
    );

    const [evUi1, evUi2] = makeStaticBundle(SNAP_HASH, actionNode.id, scope);
    const [evT1, evT2] = makeStaticBundle(SNAP_HASH, tableChosen.id, scopeData, 'EF_MODEL_EFFECT');
    const [evS1, evS2] = makeStaticBundle(SNAP_HASH, unresolvedSibling.id, scopeData, 'STATIC_SQL_GRAMMAR');

    const edgeUiToAction = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scope, {
      evidence: [evUi1.id, evUi2.id]
    });
    const edgeChosen = makeEdge(SNAP_HASH, actionNode.id, tableChosen.id, 'MAPS_TABLE', scopeData, {
      evidence: [evT1.id, evT2.id]
    });
    const edgeUnverifiedSibling = makeEdge(
      SNAP_HASH,
      actionNode.id,
      unresolvedSibling.id,
      'CALLS_PROCEDURE',
      scopeData,
      { evidence: [evS1.id, evS2.id] }
    );

    const baseFactsWithoutExclusivity = [
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableChosen },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: unresolvedSibling },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evUi1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evUi2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evS1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evS2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUiToAction },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeChosen },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeUnverifiedSibling },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: tableChosen.id,
        kind: 'TABLE',
        proofIds: [evT1.id]
      }
      // Note: unresolvedSibling has NO terminal!
    ];

    // 1. Without EXCLUSIVITY_PROOF: ANY group behaves as ALL -> unverified sibling caps claim at 0.65 INCOMPLETE
    const graphUnprovenAny = GraphAssembler.ingest(baseFactsWithoutExclusivity);
    const closureUnproven = computeEffectClosure(graphUnprovenAny, uiNode.id, PROMOTION_POLICY_V1);
    const resUnproven = evaluateClaim('INT-ANY-UNPROVEN', uiNode.id, graphUnprovenAny, PROMOTION_POLICY_V1);

    assert.equal(closureUnproven.branches.length, 2);
    assert.equal(closureUnproven.complete, false);
    assert.equal(resUnproven.trace.chainConfidence, 0.65);
    assert.equal(resUnproven.trace.proofStatus, 'INCOMPLETE');

    // 2. With valid EXCLUSIVITY_PROOF for each of the 4 guardKinds -> resolves to edgeChosen (0.94 PROVEN_STATIC)
    const guardEv = makeEvidence(SNAP_HASH, 'SOURCE_FLOW', actionNode.id, scope, {
      facts: { switchConstant: 'DOMESTIC' }
    });

    for (const guardKind of EXCLUSIVITY_GUARD_KINDS) {
      const evExclusivity = makeEvidence(SNAP_HASH, 'EXCLUSIVITY_PROOF', actionNode.id, scope, {
        facts: {
          groupId: 'grp-order-type',
          guardKind,
          chosenEdgeId: edgeChosen.id
        },
        dependencies: [guardEv.id],
        reasonCodes: ['STATIC_BRANCH_EXCLUSIVITY']
      });

      const graphProvenAny = GraphAssembler.ingest([
        ...baseFactsWithoutExclusivity,
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: guardEv },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evExclusivity }
      ]);

      const closureProven = computeEffectClosure(graphProvenAny, uiNode.id, PROMOTION_POLICY_V1);
      const resProven = evaluateClaim(
        `INT-ANY-${guardKind}`,
        uiNode.id,
        graphProvenAny,
        PROMOTION_POLICY_V1
      );

      assert.equal(closureProven.branches.length, 1);
      assert.equal(closureProven.complete, true);
      assert.equal(closureProven.chosenEdgeIds.includes(edgeChosen.id), true);
      assert.equal(closureProven.chosenEdgeIds.includes(edgeUnverifiedSibling.id), false);
      assert.equal(resProven.trace.chainConfidence, 0.94);
      assert.equal(resProven.trace.proofStatus, 'PROVEN_STATIC');
      assert.equal(resProven.trace.completeness, 'COMPLETE');
    }

    // 3. EXCLUSIVITY_PROOF backed only by RUNTIME_OBSERVATION dependency -> rejected (behaves as ALL -> 0.65)
    const runtimeGuardEv = makeEvidence(SNAP_HASH, 'RUNTIME_OBSERVATION', actionNode.id, scope);
    const evRuntimeExclusivity = makeEvidence(SNAP_HASH, 'EXCLUSIVITY_PROOF', actionNode.id, scope, {
      facts: {
        groupId: 'grp-order-type',
        guardKind: 'PARAMETER',
        chosenEdgeId: edgeChosen.id
      },
      dependencies: [runtimeGuardEv.id]
    });
    const graphRuntimeAny = GraphAssembler.ingest([
      ...baseFactsWithoutExclusivity,
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: runtimeGuardEv },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRuntimeExclusivity }
    ]);
    const resRuntimeAny = evaluateClaim('INT-ANY-RUNTIME', uiNode.id, graphRuntimeAny, PROMOTION_POLICY_V1);
    assert.equal(resRuntimeAny.trace.chainConfidence, 0.65);
    assert.equal(resRuntimeAny.trace.proofStatus, 'INCOMPLETE');
  });

  it('throws EvidenceGraphError (EVIDENCE_GRAPH_SCHEMA_INVALID) on unknown guardKind or missing EXCLUSIVITY_PROOF facts', () => {
    const scope = { projectId: 'Bank.Web' };
    const node = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Approve(int)#1');
    const dummyEdgeId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    const invalidGuardKinds = ['UNKNOWN_GUARD', 'AI_INFERRED', 'RUNTIME_FLAG', '', null, 123];
    for (const badGuard of invalidGuardKinds) {
      assert.throws(
        () => validateExclusivityGuardKind(badGuard),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );

      assert.throws(
        () =>
          validateEvidence({
            id: dummyEdgeId,
            kind: 'EXCLUSIVITY_PROOF',
            providerId: 'prov.test',
            ruleIds: ['R41'],
            subjectId: node.id,
            location: DEFAULT_LOC,
            snapshotHash: SNAP_HASH,
            scope,
            facts: {
              groupId: 'grp-1',
              guardKind: badGuard,
              chosenEdgeId: dummyEdgeId
            },
            dependencies: [],
            reasonCodes: ['GUARD']
          }),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );
    }

    // Missing groupId or chosenEdgeId on EXCLUSIVITY_PROOF
    assert.throws(
      () =>
        validateEvidence({
          id: dummyEdgeId,
          kind: 'EXCLUSIVITY_PROOF',
          providerId: 'prov.test',
          ruleIds: ['R41'],
          subjectId: node.id,
          location: DEFAULT_LOC,
          snapshotHash: SNAP_HASH,
          scope,
          facts: {
            guardKind: 'PARAMETER',
            chosenEdgeId: dummyEdgeId
          },
          dependencies: [],
          reasonCodes: ['GUARD']
        }),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'evidence.facts.groupId'
    );
  });
});

describe('M3-04 Cycle / SCC Detection & Policy Budget Exceeded', () => {
  it('detects 2-node cycles, 3-node SCCs, and self-loops with BLOCKS_PROOF + UNRESOLVED_EFFECT(CYCLE)', () => {
    const scope = { projectId: 'Bank.Web' };
    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnScc');
    const m1 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::OrderService.Step1()#1');
    const m2 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::OrderService.Step2()#1');
    const m3 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::OrderService.Step3()#1');
    const tableNode = makeNode(SNAP_HASH, 'Bank.Data', 'TABLE', 'Bank.Data::dbo.Orders');

    const [ev1a, ev1b] = makeStaticBundle(SNAP_HASH, m1.id, scope);
    const [ev2a, ev2b] = makeStaticBundle(SNAP_HASH, m2.id, scope);
    const [ev3a, ev3b] = makeStaticBundle(SNAP_HASH, m3.id, scope);
    const [evTa, evTb] = makeStaticBundle(SNAP_HASH, tableNode.id, { projectId: 'Bank.Data' }, 'EF_MODEL_EFFECT');

    const eUiToM1 = makeEdge(SNAP_HASH, uiNode.id, m1.id, 'CALLS', scope, { evidence: [ev1a.id, ev1b.id] });
    const eM1ToM2 = makeEdge(SNAP_HASH, m1.id, m2.id, 'CALLS', scope, { evidence: [ev2a.id, ev2b.id] });
    const eM2ToM3 = makeEdge(SNAP_HASH, m2.id, m3.id, 'CALLS', scope, { evidence: [ev3a.id, ev3b.id] });
    const eM3ToM1 = makeEdge(SNAP_HASH, m3.id, m1.id, 'CALLS', scope, { evidence: [ev1a.id, ev1b.id] });
    const eM3ToTable = makeEdge(
      SNAP_HASH,
      m3.id,
      tableNode.id,
      'MAPS_TABLE',
      { projectId: 'Bank.Data' },
      { evidence: [evTa.id, evTb.id] }
    );

    const graphScc = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: m1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: m2 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: m3 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev3a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev3b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTa },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTb },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eUiToM1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eM1ToM2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eM2ToM3 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eM3ToM1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eM3ToTable },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: tableNode.id,
        kind: 'TABLE',
        proofIds: [evTa.id]
      }
    ]);

    const closure = computeEffectClosure(graphScc, uiNode.id, PROMOTION_POLICY_V1);
    const res = evaluateClaim('INT-SCC-3', uiNode.id, graphScc, PROMOTION_POLICY_V1);

    assert.equal(closure.hasCycle, true);
    assert.equal(closure.complete, false);
    assert.equal(
      closure.blockers.some(
        (b) => b.code === CLOSURE_BLOCKER_CODES.CYCLE && b.kind === 'BLOCKS_PROOF'
      ),
      true
    );
    assert.equal(res.trace.chainConfidence, 0.65);
    assert.equal(res.trace.completeness, 'INCOMPLETE');
    assert.equal(res.trace.proofStatus, 'INCOMPLETE');
  });

  it('marks closure INCOMPLETE without random pruning when policy node or edge budget is exceeded', () => {
    const scope = { projectId: 'Bank.Web' };
    const scopeData = { projectId: 'Bank.Data', dbContextId: 'Bank.Data::OrdersDbContext' };

    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnBudget');
    const n1 = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Step1()#1');
    const n2 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::OrderService.Step2()#1');
    const n3 = makeNode(SNAP_HASH, 'Bank.Web', 'METHOD', 'Bank.Web::OrderRepository.Step3()#1');
    const tableNode = makeNode(SNAP_HASH, 'Bank.Data', 'TABLE', 'Bank.Data::dbo.Orders');

    const [ev1a, ev1b] = makeStaticBundle(SNAP_HASH, n1.id, scope);
    const [ev2a, ev2b] = makeStaticBundle(SNAP_HASH, n2.id, scope);
    const [ev3a, ev3b] = makeStaticBundle(SNAP_HASH, n3.id, scope);
    const [evTa, evTb] = makeStaticBundle(SNAP_HASH, tableNode.id, scopeData, 'EF_MODEL_EFFECT');

    const e1 = makeEdge(SNAP_HASH, uiNode.id, n1.id, 'ROUTE_TO_ACTION', scope, { evidence: [ev1a.id, ev1b.id] });
    const e2 = makeEdge(SNAP_HASH, n1.id, n2.id, 'CALLS', scope, { evidence: [ev2a.id, ev2b.id] });
    const e3 = makeEdge(SNAP_HASH, n2.id, n3.id, 'CALLS', scope, { evidence: [ev3a.id, ev3b.id] });
    const e4 = makeEdge(SNAP_HASH, n3.id, tableNode.id, 'MAPS_TABLE', scopeData, { evidence: [evTa.id, evTb.id] });

    const graph = GraphAssembler.ingest([
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: n1 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: n2 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: n3 },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev3a },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev3b },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTa },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTb },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e1 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e2 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e3 },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: e4 },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: tableNode.id,
        kind: 'TABLE',
        proofIds: [evTa.id]
      }
    ]);

    // Under default budget: complete = true, 0.94 PROVEN_STATIC
    const resDefault = evaluateClaim('INT-BUDGET-OK', uiNode.id, graph, PROMOTION_POLICY_V1);
    assert.equal(resDefault.trace.chainConfidence, 0.94);
    assert.equal(resDefault.trace.proofStatus, 'PROVEN_STATIC');

    // Under tight node budget (maxNodes = 3, graph needs 5): INCOMPLETE, <= 0.65
    const policyTightNodes = createPromotionPolicy({
      ...PROMOTION_POLICY_V1,
      budget: { maxNodes: 3, maxEdges: 100 }
    });
    const closureNodes = computeEffectClosure(graph, uiNode.id, policyTightNodes);
    const resNodes = evaluateClaim('INT-BUDGET-NODES', uiNode.id, graph, policyTightNodes);
    assert.equal(closureNodes.budgetExceeded, true);
    assert.equal(closureNodes.complete, false);
    assert.equal(
      closureNodes.blockers.some((b) => b.code === CLOSURE_BLOCKER_CODES.BUDGET_EXCEEDED),
      true
    );
    assert.equal(resNodes.trace.chainConfidence, 0.65);
    assert.equal(resNodes.trace.completeness, 'INCOMPLETE');
    assert.equal(resNodes.trace.proofStatus, 'INCOMPLETE');

    // Under tight edge budget (maxEdges = 2, graph needs 4): INCOMPLETE, <= 0.65
    const policyTightEdges = createPromotionPolicy({
      ...PROMOTION_POLICY_V1,
      budget: { maxNodes: 100, maxEdges: 2 }
    });
    const closureEdges = computeEffectClosure(graph, uiNode.id, policyTightEdges);
    const resEdges = evaluateClaim('INT-BUDGET-EDGES', uiNode.id, graph, policyTightEdges);
    assert.equal(closureEdges.budgetExceeded, true);
    assert.equal(closureEdges.complete, false);
    assert.equal(resEdges.trace.chainConfidence, 0.65);
    assert.equal(resEdges.trace.completeness, 'INCOMPLETE');
    assert.equal(resEdges.trace.proofStatus, 'INCOMPLETE');
  });
});

describe('M3-04 Completeness Metamorphic Property (>= 500 Seeded Graphs, RFC-001 §6) & Permutation Invariance', () => {
  it('adding a new mandatory render child, Publish subscriber, or SQL effect NEVER keeps a previously complete claim >= 0.90 across 550 seeded graphs', () => {
    const prng = createMulberry32(0x20261025 ^ 0x0404);
    const totalGraphs = 550;

    for (let i = 0; i < totalGraphs; i++) {
      const scopeWeb = { projectId: 'Bank.Web', routeId: `POST /orders/act_${i}` };
      const scopeData = { projectId: 'Bank.Data', dbContextId: `Bank.Data::Ctx_${i % 4}` };

      const uiNode = makeNode(
        SNAP_HASH,
        'Bank.Web',
        'UI_ELEMENT',
        `src/Web/Views/Orders/Index.cshtml#btn_${i}`
      );
      const actionNode = makeNode(
        SNAP_HASH,
        'Bank.Web',
        'ACTION',
        `Bank.Web::OrdersController.Execute_${i}(int)#1`
      );
      const viewNode = makeNode(
        SNAP_HASH,
        'Bank.Web',
        'VIEW',
        `src/Web/Views/Orders/View_${i}.cshtml`
      );
      const publishNode = makeNode(
        SNAP_HASH,
        'Bank.Web',
        'METHOD',
        `Bank.Web::MediatR.IPublisher.Publish_${i}(OrderEvent)#1`,
        DEFAULT_LOC,
        { isPublish: true, publishFanout: true, closedHandlerSet: true }
      );
      const handler1 = makeNode(
        SNAP_HASH,
        'Bank.Web',
        'METHOD',
        `Bank.Web::OrderEventHandler_${i}.Handle()#1`
      );
      const table1 = makeNode(
        SNAP_HASH,
        'Bank.Data',
        'TABLE',
        `Bank.Data::dbo.Orders_${i}`,
        DEFAULT_LOC,
        { schema: 'dbo', table: `Orders_${i}` }
      );

      const [evAct1, evAct2] = makeStaticBundle(SNAP_HASH, actionNode.id, scopeWeb, 'ROUTE_REGISTRATION');
      const [evView1, evView2] = makeStaticBundle(SNAP_HASH, viewNode.id, scopeWeb, 'RAZOR_RENDER_PROOF');
      const [evPub1, evPub2] = makeStaticBundle(SNAP_HASH, publishNode.id, scopeWeb, 'ROSLYN_OPERATION');
      const [evH1a, evH1b] = makeStaticBundle(SNAP_HASH, handler1.id, scopeWeb, 'ROSLYN_SYMBOL');
      const [evT1a, evT1b] = makeStaticBundle(SNAP_HASH, table1.id, scopeData, 'EF_MODEL_EFFECT');

      const eUiToAct = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scopeWeb, {
        evidence: [evAct1.id, evAct2.id]
      });
      const eActToView = makeEdge(SNAP_HASH, actionNode.id, viewNode.id, 'RENDERS', scopeWeb, {
        evidence: [evView1.id, evView2.id]
      });
      const eActToPub = makeEdge(SNAP_HASH, actionNode.id, publishNode.id, 'CALLS', scopeWeb, {
        evidence: [evPub1.id, evPub2.id]
      });
      const ePubToH1 = makeEdge(SNAP_HASH, publishNode.id, handler1.id, 'CALLS', scopeWeb, {
        evidence: [evH1a.id, evH1b.id]
      });
      const eH1ToTable = makeEdge(SNAP_HASH, handler1.id, table1.id, 'MAPS_TABLE', scopeData, {
        evidence: [evT1a.id, evT1b.id]
      });

      const baseFacts = [
        { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
        { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
        { type: 'NODE', snapshotHash: SNAP_HASH, node: viewNode },
        { type: 'NODE', snapshotHash: SNAP_HASH, node: publishNode },
        { type: 'NODE', snapshotHash: SNAP_HASH, node: handler1 },
        { type: 'NODE', snapshotHash: SNAP_HASH, node: table1 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evAct1 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evAct2 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evView1 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evView2 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPub1 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evPub2 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH1a },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evH1b },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1a },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evT1b },
        { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eUiToAct },
        { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eActToView },
        { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eActToPub },
        { type: 'EDGE', snapshotHash: SNAP_HASH, edge: ePubToH1 },
        { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eH1ToTable },
        {
          type: 'TERMINAL',
          snapshotHash: SNAP_HASH,
          nodeId: viewNode.id,
          kind: 'PURE_RETURN',
          proofIds: [evView2.id]
        },
        {
          type: 'TERMINAL',
          snapshotHash: SNAP_HASH,
          nodeId: table1.id,
          kind: 'TABLE',
          proofIds: [evT1a.id]
        }
      ];

      // Baseline must be COMPLETE and PROVEN_STATIC >= 0.90
      const baseGraph = GraphAssembler.ingest(baseFacts);
      const baseRes = PromotionEngine.evaluate(`INT-META-${i}`, uiNode.id, baseGraph, PROMOTION_POLICY_V1);
      assert.equal(baseRes.trace.completeness, 'COMPLETE');
      assert.equal(baseRes.trace.proofStatus, 'PROVEN_STATIC');
      assert.ok(baseRes.trace.chainConfidence >= 0.9);

      // Mutate by adding one of: (0) mandatory render child, (1) Publish subscriber, (2) SQL effect
      const mutationKind = i % 3;
      const mutatedFacts = [...baseFacts];

      if (mutationKind === 0) {
        // New mandatory render child (PARTIAL, LAYOUT, or VIEW_COMPONENT) without verified terminal
        const childKind = pickOne(prng, ['PARTIAL', 'LAYOUT', 'VIEW_COMPONENT']);
        const edgeKind =
          childKind === 'LAYOUT'
            ? 'USES_LAYOUT'
            : childKind === 'PARTIAL'
              ? 'INCLUDES_PARTIAL'
              : 'INVOKES_COMPONENT';
        const renderChild = makeNode(
          SNAP_HASH,
          'Bank.Web',
          childKind,
          `Bank.Web::RenderChild_${i}.${childKind}`
        );
        const [evRc1, evRc2] = makeStaticBundle(SNAP_HASH, renderChild.id, scopeWeb, 'RAZOR_RENDER_PROOF');
        const edgeRenderChild = makeEdge(SNAP_HASH, viewNode.id, renderChild.id, edgeKind, scopeWeb, {
          evidence: [evRc1.id, evRc2.id]
        });
        mutatedFacts.push(
          { type: 'NODE', snapshotHash: SNAP_HASH, node: renderChild },
          { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRc1 },
          { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evRc2 },
          { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeRenderChild }
        );
      } else if (mutationKind === 1) {
        // New mandatory Publish subscriber without terminal
        const subscriber2 = makeNode(
          SNAP_HASH,
          'Bank.Web',
          'METHOD',
          `Bank.Web::SecondSubscriber_${i}.Handle()#1`
        );
        const [evSub1, evSub2] = makeStaticBundle(SNAP_HASH, subscriber2.id, scopeWeb, 'ROSLYN_SYMBOL');
        const edgePubToSub2 = makeEdge(SNAP_HASH, publishNode.id, subscriber2.id, 'CALLS', scopeWeb, {
          evidence: [evSub1.id, evSub2.id]
        });
        mutatedFacts.push(
          { type: 'NODE', snapshotHash: SNAP_HASH, node: subscriber2 },
          { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSub1 },
          { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSub2 },
          { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgePubToSub2 }
        );
      } else {
        // New mandatory SQL / DB effect without verified terminal
        const sqlEffectNode = makeNode(
          SNAP_HASH,
          'Bank.Data',
          pickOne(prng, ['STORED_PROCEDURE', 'TABLE', 'UNRESOLVED_EFFECT']),
          `Bank.Data::dbo.UnresolvedSql_${i}`
        );
        const [evSql1, evSql2] = makeStaticBundle(
          SNAP_HASH,
          sqlEffectNode.id,
          scopeData,
          'STATIC_SQL_GRAMMAR'
        );
        const edgeSql = makeEdge(
          SNAP_HASH,
          actionNode.id,
          sqlEffectNode.id,
          pickOne(prng, ['EXECUTES_SQL', 'CALLS_PROCEDURE', 'QUERIES_DBSET']),
          scopeData,
          { evidence: [evSql1.id, evSql2.id] }
        );
        mutatedFacts.push(
          { type: 'NODE', snapshotHash: SNAP_HASH, node: sqlEffectNode },
          { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSql1 },
          { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSql2 },
          { type: 'EDGE', snapshotHash: SNAP_HASH, edge: edgeSql }
        );
      }

      const mutatedGraph = GraphAssembler.ingest(mutatedFacts);
      const mutatedClosure = computeEffectClosure(mutatedGraph, uiNode.id, PROMOTION_POLICY_V1);
      const mutatedRes = PromotionEngine.evaluate(
        `INT-META-${i}`,
        uiNode.id,
        mutatedGraph,
        PROMOTION_POLICY_V1
      );

      assert.equal(mutatedClosure.complete, false, `Expected incomplete closure at seed ${i}`);
      assert.ok(mutatedClosure.blockers.length >= 1, `Expected blockers at seed ${i}`);
      assert.equal(mutatedRes.trace.completeness, 'INCOMPLETE', `Expected INCOMPLETE at seed ${i}`);
      assert.notEqual(
        mutatedRes.trace.proofStatus,
        'PROVEN_STATIC',
        `Forbidden PROVEN_STATIC at seed ${i}`
      );
      assert.ok(
        mutatedRes.trace.chainConfidence <= 0.65,
        `Expected chainConfidence <= 0.65, got ${mutatedRes.trace.chainConfidence} at seed ${i}`
      );
      assert.equal(mutatedRes.trace.reviewRequired, true);
    }
  });

  it('produces byte-equal computeEffectClosure and evaluateClaim results across 100 seeded fact-order permutations', () => {
    const scopeWeb = { projectId: 'Bank.Web' };
    const scopeData = { projectId: 'Bank.Data', dbContextId: 'Bank.Data::OrdersDbContext' };

    const uiNode = makeNode(SNAP_HASH, 'Bank.Web', 'UI_ELEMENT', 'src/Web/Views/Orders/Index.cshtml#btnPerm');
    const actionNode = makeNode(SNAP_HASH, 'Bank.Web', 'ACTION', 'Bank.Web::OrdersController.Submit(int)#1');
    const viewNode = makeNode(SNAP_HASH, 'Bank.Web', 'VIEW', 'src/Web/Views/Orders/Submit.cshtml');
    const layoutNode = makeNode(SNAP_HASH, 'Bank.Web', 'LAYOUT', 'src/Web/Views/Shared/_Layout.cshtml');
    const tableA = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'TABLE',
      'Bank.Data::dbo.OrdersA',
      DEFAULT_LOC,
      { groupId: 'grp-perm', schema: 'dbo', table: 'OrdersA' }
    );
    const tableB = makeNode(
      SNAP_HASH,
      'Bank.Data',
      'TABLE',
      'Bank.Data::dbo.OrdersB',
      DEFAULT_LOC,
      { groupId: 'grp-perm', schema: 'dbo', table: 'OrdersB' }
    );
    const spNode = makeNode(SNAP_HASH, 'Bank.Data', 'STORED_PROCEDURE', 'Bank.Data::dbo.usp_Audit');

    const [evAct1, evAct2] = makeStaticBundle(SNAP_HASH, actionNode.id, scopeWeb, 'ROUTE_REGISTRATION');
    const [evView1, evView2] = makeStaticBundle(SNAP_HASH, viewNode.id, scopeWeb, 'RAZOR_RENDER_PROOF');
    const [evLay1, evLay2] = makeStaticBundle(SNAP_HASH, layoutNode.id, scopeWeb, 'RAZOR_RENDER_PROOF');
    const [evTa1, evTa2] = makeStaticBundle(SNAP_HASH, tableA.id, scopeData, 'EF_MODEL_EFFECT');
    const [evTb1, evTb2] = makeStaticBundle(SNAP_HASH, tableB.id, scopeData, 'EF_MODEL_EFFECT');
    const [evSp1, evSp2] = makeStaticBundle(SNAP_HASH, spNode.id, scopeData, 'STATIC_SQL_GRAMMAR');

    const eUiToAct = makeEdge(SNAP_HASH, uiNode.id, actionNode.id, 'ROUTE_TO_ACTION', scopeWeb, {
      evidence: [evAct1.id, evAct2.id]
    });
    const eActToView = makeEdge(SNAP_HASH, actionNode.id, viewNode.id, 'RENDERS', scopeWeb, {
      evidence: [evView1.id, evView2.id]
    });
    const eViewToLayout = makeEdge(SNAP_HASH, viewNode.id, layoutNode.id, 'USES_LAYOUT', scopeWeb, {
      evidence: [evLay1.id, evLay2.id]
    });
    const eActToTableA = makeEdge(SNAP_HASH, actionNode.id, tableA.id, 'MAPS_TABLE', scopeData, {
      evidence: [evTa1.id, evTa2.id]
    });
    const eActToTableB = makeEdge(SNAP_HASH, actionNode.id, tableB.id, 'MAPS_TABLE', scopeData, {
      evidence: [evTb1.id, evTb2.id]
    });
    const eActToSp = makeEdge(SNAP_HASH, actionNode.id, spNode.id, 'CALLS_PROCEDURE', scopeData, {
      evidence: [evSp1.id, evSp2.id]
    });

    const guardEv = makeEvidence(SNAP_HASH, 'SOURCE_FLOW', actionNode.id, scopeWeb);
    const exclEv = makeEvidence(SNAP_HASH, 'EXCLUSIVITY_PROOF', actionNode.id, scopeWeb, {
      facts: {
        groupId: 'grp-perm',
        guardKind: 'LITERAL_SWITCH',
        chosenEdgeId: eActToTableA.id
      },
      dependencies: [guardEv.id]
    });

    const facts = [
      { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: viewNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: layoutNode },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableA },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: tableB },
      { type: 'NODE', snapshotHash: SNAP_HASH, node: spNode },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evAct1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evAct2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evView1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evView2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evLay1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evLay2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTa1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTa2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTb1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evTb2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSp1 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: evSp2 },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: guardEv },
      { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: exclEv },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eUiToAct },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eActToView },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eViewToLayout },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eActToTableA },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eActToTableB },
      { type: 'EDGE', snapshotHash: SNAP_HASH, edge: eActToSp },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: layoutNode.id,
        kind: 'PURE_RETURN',
        proofIds: [evLay2.id]
      },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: tableA.id,
        kind: 'TABLE',
        proofIds: [evTa1.id]
      },
      {
        type: 'TERMINAL',
        snapshotHash: SNAP_HASH,
        nodeId: spNode.id,
        kind: 'STORED_PROCEDURE_BOUNDARY',
        proofIds: [evSp1.id]
      }
    ];

    const baselineGraph = GraphAssembler.ingest(facts);
    const baselineClosure = computeEffectClosure(baselineGraph, uiNode.id, PROMOTION_POLICY_V1);
    const baselineClaim = evaluateClaim('INT-PERM', uiNode.id, baselineGraph, PROMOTION_POLICY_V1);
    const baselineClosureJson = canonicalJson(baselineClosure);
    const baselineClaimJson = canonicalJson(baselineClaim);

    assert.equal(baselineClosure.complete, true);
    assert.equal(baselineClaim.trace.chainConfidence, 0.92);
    assert.equal(baselineClaim.trace.proofStatus, 'PROVEN_STATIC');

    const prng = createMulberry32(0x20261025 ^ 0x9999);
    for (let i = 0; i < 100; i++) {
      const shuffled = shuffleWithPrng(facts, prng);
      const g = GraphAssembler.ingest(shuffled);
      const c = computeEffectClosure(g, uiNode.id, PROMOTION_POLICY_V1);
      const cl = evaluateClaim('INT-PERM', uiNode.id, g, PROMOTION_POLICY_V1);
      assert.equal(canonicalJson(c), baselineClosureJson, `Closure mismatch at shuffle ${i}`);
      assert.equal(canonicalJson(cl), baselineClaimJson, `Claim mismatch at shuffle ${i}`);
    }
  });
});
