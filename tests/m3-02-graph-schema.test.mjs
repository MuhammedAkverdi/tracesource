import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';

import {
  COMPLETIONS,
  CONTRADICTION_IMPACTS,
  CONTRADICTION_KINDS,
  EDGE_KINDS,
  EDGE_STATUSES,
  EVIDENCE_GRAPH_ENUMS,
  EVIDENCE_GRAPH_ERROR_CODES,
  EVIDENCE_KINDS,
  EvidenceGraphError,
  GRAPH_FACT_TYPES,
  GraphAssembler,
  NODE_KINDS,
  PROOF_STATUSES,
  TERMINAL_KINDS,
  canonicalJson,
  computeContradictionId,
  computeEdgeId,
  computeEvidenceId,
  computeNodeId,
  computeSnapshotHash,
  hashEvidenceGraph,
  normalizeRepoRelativePosixPath,
  serializeEvidenceGraph,
  validateAnalysisSnapshot,
  validateCanonicalIdentity,
  validateCompletion,
  validateContradiction,
  validateEdge,
  validateEdgeKind,
  validateEdgeStatus,
  validateEvidence,
  validateEvidenceKind,
  validateGraphFact,
  validateInteraction,
  validateNode,
  validateNodeKind,
  validateProofStatus,
  validateRepoRelativePosixPath,
  validateScope,
  validateSourceLocation,
  validateTerminalKind,
  validateTraceClaim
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

function shuffleWithPrng(items, rand) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

const FILE_SHA_A = '1111111111111111111111111111111111111111111111111111111111111111';
const FILE_SHA_B = '2222222222222222222222222222222222222222222222222222222222222222';
const FILE_SHA_C = '3333333333333333333333333333333333333333333333333333333333333333';

function createSampleFixture() {
  const snapHash = computeSnapshotHash({
    repoRoot: '/virtual/bank-repo',
    files: new Map([
      ['src/Web/Views/Orders/Index.cshtml', { sha256: FILE_SHA_A, bytes: 512 }],
      ['src/Web/Controllers/OrdersController.cs', { sha256: FILE_SHA_B, bytes: 1024 }],
      ['src/Data/OrdersDbContext.cs', { sha256: FILE_SHA_C, bytes: 2048 }]
    ]),
    projectIds: ['Bank.Data', 'Bank.Web'],
    catalogVersion: 'm3-v1'
  });

  const locView = {
    file: 'src/Web/Views/Orders/Index.cshtml',
    line: 14,
    column: 5,
    utf16Start: 220,
    utf16Length: 42,
    sourceSha256: FILE_SHA_A
  };

  const locController = {
    file: 'src/Web/Controllers/OrdersController.cs',
    line: 28,
    column: 9,
    utf16Start: 640,
    utf16Length: 88,
    sourceSha256: FILE_SHA_B
  };

  const locDb = {
    file: 'src/Data/OrdersDbContext.cs',
    line: 45,
    column: 12,
    sourceSha256: FILE_SHA_C
  };

  const uiNode = {
    id: computeNodeId({
      snapshotHash: snapHash,
      projectId: 'Bank.Web',
      kind: 'UI_ELEMENT',
      canonicalIdentity: 'src/Web/Views/Orders/Index.cshtml#btnApproveOrder',
      location: locView
    }),
    kind: 'UI_ELEMENT',
    projectId: 'Bank.Web',
    canonicalIdentity: 'src/Web/Views/Orders/Index.cshtml#btnApproveOrder',
    location: locView,
    attributes: { tag: 'button', selector: '#btnApproveOrder' }
  };

  const routeNode = {
    id: computeNodeId({
      snapshotHash: snapHash,
      projectId: 'Bank.Web',
      kind: 'ROUTE',
      canonicalIdentity: 'POST /Orders/Approve -> Bank.Web.Controllers.OrdersController.Approve@v1',
      location: locController
    }),
    kind: 'ROUTE',
    projectId: 'Bank.Web',
    canonicalIdentity: 'POST /Orders/Approve -> Bank.Web.Controllers.OrdersController.Approve@v1',
    location: locController,
    attributes: { verb: 'POST', template: '/Orders/Approve' }
  };

  const actionNode = {
    id: computeNodeId({
      snapshotHash: snapHash,
      projectId: 'Bank.Web',
      kind: 'ACTION',
      canonicalIdentity: 'Bank.Web::Bank.Web.Controllers.OrdersController.Approve(int)#1',
      location: locController
    }),
    kind: 'ACTION',
    projectId: 'Bank.Web',
    canonicalIdentity: 'Bank.Web::Bank.Web.Controllers.OrdersController.Approve(int)#1',
    location: locController,
    attributes: { async: true, arity: 1 }
  };

  const tableNode = {
    id: computeNodeId({
      snapshotHash: snapHash,
      projectId: 'Bank.Data',
      kind: 'TABLE',
      canonicalIdentity: 'Bank.Data::dbo.Orders',
      location: locDb
    }),
    kind: 'TABLE',
    projectId: 'Bank.Data',
    canonicalIdentity: 'Bank.Data::dbo.Orders',
    location: locDb,
    attributes: { schema: 'dbo', table: 'Orders' }
  };

  const scopeWeb = {
    projectId: 'Bank.Web',
    requestVerb: 'POST',
    routeId: routeNode.id,
    methodId: actionNode.id
  };

  const scopeData = {
    projectId: 'Bank.Data',
    dbContextId: 'Bank.Data::Bank.Data.OrdersDbContext',
    operationId: 'SaveChangesAsync'
  };

  const evRoute = {
    id: computeEvidenceId({
      snapshotHash: snapHash,
      kind: 'ROUTE_REGISTRATION',
      providerId: 'provider.route',
      ruleIds: ['R6', 'R29a'],
      subjectId: routeNode.id,
      location: locController,
      scope: scopeWeb,
      facts: { exactVerb: true, routeOrder: 1 },
      dependencies: [],
      modelVersion: '1.0.0',
      reasonCodes: ['CONVENTIONAL_ROUTE_UNIQUE']
    }),
    kind: 'ROUTE_REGISTRATION',
    providerId: 'provider.route',
    ruleIds: ['R29a', 'R6'],
    subjectId: routeNode.id,
    location: locController,
    snapshotHash: snapHash,
    scope: scopeWeb,
    facts: { routeOrder: 1, exactVerb: true },
    dependencies: [],
    modelVersion: '1.0.0',
    reasonCodes: ['CONVENTIONAL_ROUTE_UNIQUE']
  };

  const evEf = {
    id: computeEvidenceId({
      snapshotHash: snapHash,
      kind: 'EF_MODEL_EFFECT',
      providerId: 'provider.ef',
      ruleIds: ['R20', 'R36'],
      subjectId: tableNode.id,
      location: locDb,
      scope: scopeData,
      facts: { schema: 'dbo', table: 'Orders', mapped: true },
      dependencies: [evRoute.id],
      reasonCodes: ['KNOWN_API_MODEL', 'STATIC_DATA_PATH_RESOLVED']
    }),
    kind: 'EF_MODEL_EFFECT',
    providerId: 'provider.ef',
    ruleIds: ['R36', 'R20'],
    subjectId: tableNode.id,
    location: locDb,
    snapshotHash: snapHash,
    scope: scopeData,
    facts: { table: 'Orders', schema: 'dbo', mapped: true },
    dependencies: [evRoute.id],
    reasonCodes: ['STATIC_DATA_PATH_RESOLVED', 'KNOWN_API_MODEL']
  };

  const contradictionRecord = {
    id: computeContradictionId({
      snapshotHash: snapHash,
      kind: 'UNCOVERED_BRANCH',
      scope: scopeWeb,
      witnessIds: [actionNode.id, routeNode.id],
      location: locController,
      reasonCode: 'VIEW_RENDER_CONTINUATION_UNVERIFIED',
      impact: 'CAP_065'
    }),
    kind: 'UNCOVERED_BRANCH',
    scope: scopeWeb,
    witnessIds: [routeNode.id, actionNode.id],
    location: locController,
    reasonCode: 'VIEW_RENDER_CONTINUATION_UNVERIFIED',
    impact: 'CAP_065'
  };

  const edgeUiToRoute = {
    id: computeEdgeId({
      snapshotHash: snapHash,
      from: uiNode.id,
      to: routeNode.id,
      kind: 'HTTP_DISPATCH',
      location: locView,
      scope: scopeWeb,
      status: 'SUPPORTED',
      evidence: [evRoute.id],
      contradictions: [],
      obligations: [],
      reasonCodes: ['NATIVE_FORM_SUBMIT']
    }),
    from: uiNode.id,
    to: routeNode.id,
    kind: 'HTTP_DISPATCH',
    location: locView,
    evidence: [evRoute.id],
    contradictions: [],
    status: 'SUPPORTED',
    scope: scopeWeb,
    obligations: [],
    reasonCodes: ['NATIVE_FORM_SUBMIT']
  };

  const edgeRouteToAction = {
    id: computeEdgeId({
      snapshotHash: snapHash,
      from: routeNode.id,
      to: actionNode.id,
      kind: 'ROUTE_TO_ACTION',
      location: locController,
      scope: scopeWeb,
      status: 'SUPPORTED',
      evidence: [evRoute.id],
      contradictions: [contradictionRecord.id],
      obligations: ['VERIFY_ACTION_FILTER'],
      reasonCodes: ['CONVENTIONAL_ROUTE_UNIQUE']
    }),
    from: routeNode.id,
    to: actionNode.id,
    kind: 'ROUTE_TO_ACTION',
    location: locController,
    evidence: [evRoute.id],
    contradictions: [contradictionRecord.id],
    status: 'SUPPORTED',
    scope: scopeWeb,
    obligations: ['VERIFY_ACTION_FILTER'],
    reasonCodes: ['CONVENTIONAL_ROUTE_UNIQUE']
  };

  const edgeActionToTable = {
    id: computeEdgeId({
      snapshotHash: snapHash,
      from: actionNode.id,
      to: tableNode.id,
      kind: 'MAPS_TABLE',
      location: locDb,
      scope: scopeData,
      status: 'SUPPORTED',
      evidence: [evEf.id],
      contradictions: [],
      obligations: [],
      reasonCodes: ['STATIC_DATA_PATH_RESOLVED']
    }),
    from: actionNode.id,
    to: tableNode.id,
    kind: 'MAPS_TABLE',
    location: locDb,
    evidence: [evEf.id],
    contradictions: [],
    status: 'SUPPORTED',
    scope: scopeData,
    obligations: [],
    reasonCodes: ['STATIC_DATA_PATH_RESOLVED']
  };

  const facts = [
    { type: 'NODE', snapshotHash: snapHash, node: uiNode },
    { type: 'NODE', snapshotHash: snapHash, node: routeNode },
    { type: 'NODE', snapshotHash: snapHash, node: actionNode },
    { type: 'NODE', snapshotHash: snapHash, node: tableNode },
    // Duplicate identical node fact in multiset to verify idempotent deduplication across shuffles
    { type: 'NODE', snapshotHash: snapHash, node: { ...uiNode, attributes: { selector: '#btnApproveOrder', tag: 'button' } } },
    { type: 'EVIDENCE', snapshotHash: snapHash, evidence: evRoute },
    { type: 'EVIDENCE', snapshotHash: snapHash, evidence: evEf },
    { type: 'CONTRADICTION', snapshotHash: snapHash, contradiction: contradictionRecord },
    { type: 'EDGE', snapshotHash: snapHash, edge: edgeUiToRoute },
    { type: 'EDGE', snapshotHash: snapHash, edge: edgeRouteToAction },
    { type: 'EDGE', snapshotHash: snapHash, edge: edgeActionToTable },
    {
      type: 'OBLIGATION',
      snapshotHash: snapHash,
      subjectId: actionNode.id,
      code: 'VERIFY_RENDER_CLOSURE',
      scope: scopeWeb
    },
    {
      type: 'OBLIGATION',
      snapshotHash: snapHash,
      subjectId: actionNode.id,
      code: 'VERIFY_DI_SCOPE',
      scope: scopeWeb
    },
    {
      type: 'TERMINAL',
      snapshotHash: snapHash,
      nodeId: tableNode.id,
      kind: 'TABLE',
      proofIds: [evEf.id]
    }
  ];

  return {
    snapHash,
    locView,
    locController,
    locDb,
    uiNode,
    routeNode,
    actionNode,
    tableNode,
    scopeWeb,
    scopeData,
    evRoute,
    evEf,
    contradictionRecord,
    edgeUiToRoute,
    edgeRouteToAction,
    edgeActionToTable,
    facts
  };
}

describe('M3-02 EvidenceGraph: 100 Seeded Shuffle Permutation Invariance', () => {
  it('produces byte-equal canonical graph serialization and identical Map key order across 100 seeded shuffles', () => {
    const { facts } = createSampleFixture();
    const baselineGraph = GraphAssembler.ingest(facts);
    const baselineJson = serializeEvidenceGraph(baselineGraph);
    const baselineHash = hashEvidenceGraph(baselineGraph);
    const baselineNodeKeys = Array.from(baselineGraph.nodes.keys());
    const baselineEdgeKeys = Array.from(baselineGraph.edges.keys());
    const baselineEvidenceKeys = Array.from(baselineGraph.evidence.keys());
    const baselineObligations = baselineGraph.obligations.get(baselineNodeKeys[0]) ?? [];

    assert.equal(baselineGraph.nodes.size, 4);
    assert.equal(baselineGraph.edges.size, 3);
    assert.equal(baselineGraph.evidence.size, 2);
    assert.equal(baselineGraph.contradictions.size, 1);
    assert.equal(baselineGraph.obligations.size, 1);
    assert.equal(baselineGraph.obligationScopes.size, 2);
    assert.equal(baselineGraph.terminals.size, 1);
    assert.ok( Array.isArray(baselineObligations) );

    const prng = createMulberry32(0x20261025);
    for (let run = 0; run < 100; run++) {
      const shuffled = shuffleWithPrng(facts, prng);
      const graph = GraphAssembler.ingest(shuffled);
      const serialized = serializeEvidenceGraph(graph);
      const digest = hashEvidenceGraph(graph);

      assert.equal(serialized, baselineJson, `Mismatch at shuffle iteration ${run}`);
      assert.equal(digest, baselineHash, `Hash mismatch at shuffle iteration ${run}`);
      assert.deepEqual(Array.from(graph.nodes.keys()), baselineNodeKeys);
      assert.deepEqual(Array.from(graph.edges.keys()), baselineEdgeKeys);
      assert.deepEqual(Array.from(graph.evidence.keys()), baselineEvidenceKeys);
    }
  });
});

describe('M3-02 EvidenceGraph: Identity, Short Symbol Rejection & Path Negatives', () => {
  it('computes identical IDs for identical inputs and changes ID when any single identity field changes', () => {
    const baseSnapshotInput = {
      repoRoot: '/virtual/bank-repo',
      files: [
        { file: 'src/B.cs', sha256: FILE_SHA_B, bytes: 200 },
        { file: 'src/A.cs', sha256: FILE_SHA_A, bytes: 100 }
      ],
      projectIds: ['ProjB', 'ProjA'],
      catalogVersion: 'v1'
    };
    const reorderedSnapshotInput = {
      repoRoot: '/virtual/bank-repo',
      files: new Map([
        ['src/A.cs', { sha256: FILE_SHA_A, bytes: 100 }],
        ['src/B.cs', { sha256: FILE_SHA_B, bytes: 200 }]
      ]),
      projectIds: ['ProjA', 'ProjB'],
      catalogVersion: 'v1'
    };

    const snap1 = computeSnapshotHash(baseSnapshotInput);
    const snap2 = computeSnapshotHash(reorderedSnapshotInput);
    assert.equal(snap1, snap2);

    assert.notEqual(
      snap1,
      computeSnapshotHash({ ...baseSnapshotInput, repoRoot: '/virtual/other-repo' })
    );
    assert.notEqual(
      snap1,
      computeSnapshotHash({
        ...baseSnapshotInput,
        files: [
          { file: 'src/B.cs', sha256: FILE_SHA_C, bytes: 200 },
          { file: 'src/A.cs', sha256: FILE_SHA_A, bytes: 100 }
        ]
      })
    );
    assert.notEqual(
      snap1,
      computeSnapshotHash({ ...baseSnapshotInput, projectIds: ['ProjA', 'ProjC'] })
    );
    assert.notEqual(
      snap1,
      computeSnapshotHash({ ...baseSnapshotInput, catalogVersion: 'v2' })
    );

    const baseLocation = {
      file: 'src/Controllers/OrdersController.cs',
      line: 10,
      column: 4,
      utf16Start: 120,
      utf16Length: 30,
      sourceSha256: FILE_SHA_A
    };
    const baseNodeInput = {
      snapshotHash: snap1,
      projectId: 'ProjA',
      kind: 'METHOD',
      canonicalIdentity: 'ProjA::Bank.Controllers.OrdersController.Save(OrderDto)#1',
      location: baseLocation
    };

    const nId1 = computeNodeId(baseNodeInput);
    const nId2 = computeNodeId({ ...baseNodeInput, location: { ...baseLocation } });
    assert.equal(nId1, nId2);

    assert.notEqual(nId1, computeNodeId({ ...baseNodeInput, snapshotHash: FILE_SHA_C }));
    assert.notEqual(nId1, computeNodeId({ ...baseNodeInput, projectId: 'ProjB' }));
    assert.notEqual(nId1, computeNodeId({ ...baseNodeInput, kind: 'ACTION' }));
    assert.notEqual(
      nId1,
      computeNodeId({
        ...baseNodeInput,
        canonicalIdentity: 'ProjA::Bank.Controllers.OrdersController.Save(OrderDto,bool)#2'
      })
    );
    assert.notEqual(
      nId1,
      computeNodeId({ ...baseNodeInput, location: { ...baseLocation, line: 11 } })
    );
    assert.notEqual(
      nId1,
      computeNodeId({ ...baseNodeInput, location: { ...baseLocation, column: 5 } })
    );
    assert.notEqual(
      nId1,
      computeNodeId({ ...baseNodeInput, location: { ...baseLocation, file: 'src/Controllers/Other.cs' } })
    );
    assert.notEqual(nId1, computeNodeId({ ...baseNodeInput, location: null }));

    const baseEdgeInput = {
      snapshotHash: snap1,
      from: FILE_SHA_A,
      to: FILE_SHA_B,
      kind: 'CALLS',
      location: baseLocation,
      scope: { projectId: 'ProjA' },
      status: 'SUPPORTED'
    };
    const eId1 = computeEdgeId(baseEdgeInput);
    assert.equal(eId1, computeEdgeId({ ...baseEdgeInput }));
    assert.notEqual(eId1, computeEdgeId({ ...baseEdgeInput, to: FILE_SHA_C }));
    assert.notEqual(eId1, computeEdgeId({ ...baseEdgeInput, kind: 'DI_RESOLVES' }));
    assert.notEqual(eId1, computeEdgeId({ ...baseEdgeInput, scope: { projectId: 'ProjB' } }));

    const baseEvInput = {
      snapshotHash: snap1,
      kind: 'ROSLYN_SYMBOL',
      providerId: 'prov.roslyn',
      ruleIds: ['R1'],
      subjectId: nId1,
      location: baseLocation,
      scope: { projectId: 'ProjA' },
      facts: { exact: true },
      dependencies: [],
      reasonCodes: ['ROSLYN_SEMANTIC_MODEL']
    };
    const evId1 = computeEvidenceId(baseEvInput);
    assert.equal(evId1, computeEvidenceId({ ...baseEvInput }));
    assert.notEqual(evId1, computeEvidenceId({ ...baseEvInput, kind: 'SYNTAX_UNIQUE' }));
    assert.notEqual(evId1, computeEvidenceId({ ...baseEvInput, facts: { exact: false } }));

    const baseContradictionInput = {
      snapshotHash: snap1,
      kind: 'HARD_CONFLICT',
      scope: { projectId: 'ProjA' },
      witnessIds: [nId1],
      location: baseLocation,
      reasonCode: 'SOURCE_DLL_CONFLICT',
      impact: 'VETO'
    };
    const cId1 = computeContradictionId(baseContradictionInput);
    assert.equal(cId1, computeContradictionId({ ...baseContradictionInput }));
    assert.notEqual(cId1, computeContradictionId({ ...baseContradictionInput, impact: 'CAP_065' }));
  });

  it('rejects empty or short bare symbol names as canonicalIdentity', () => {
    const invalidIdentities = [
      '',
      '   ',
      'Save',
      'OrdersController',
      'GetCustomerAsync',
      'Save()',
      'Save(int, string)',
      'Repository<Order>',
      'Repository<Order>()',
      '.Save',
      'OrdersController.',
      '::Save',
      'OrdersController::',
      '/Orders',
      'Orders/'
    ];

    for (const badIdentity of invalidIdentities) {
      assert.throws(
        () => validateCanonicalIdentity(badIdentity, 'METHOD'),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `Expected "${badIdentity}" to be rejected as canonicalIdentity`
      );
      assert.throws(
        () =>
          computeNodeId({
            snapshotHash: FILE_SHA_A,
            projectId: 'ProjA',
            kind: 'METHOD',
            canonicalIdentity: badIdentity,
            location: null
          }),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );
    }
  });

  it('rejects invalid paths (absolute, "..", ".", "\\", empty) and preserves path casing', () => {
    const invalidPaths = [
      '',
      '   ',
      ' src/Program.cs',
      'src/Program.cs ',
      '/src/Program.cs',
      '//server/share/Program.cs',
      'C:/src/Program.cs',
      'c:\\src\\Program.cs',
      'file:///src/Program.cs',
      '../src/Program.cs',
      'src/../Program.cs',
      'src/..',
      './src/Program.cs',
      'src/./Program.cs',
      'src\\Program.cs',
      'src\\Controllers\\OrdersController.cs',
      'src//Program.cs',
      'src/Program.cs/'
    ];

    for (const badPath of invalidPaths) {
      assert.throws(
        () => validateRepoRelativePosixPath(badPath, 'location.file'),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
          err.fieldPath === 'location.file',
        `Expected path "${badPath}" to be rejected`
      );
    }

    const mixedCasePath = 'Src/Areas/Admin/Views/Shared/_Layout.CSHTML';
    assert.equal(normalizeRepoRelativePosixPath(mixedCasePath), mixedCasePath);
  });
});

describe('M3-02 EvidenceGraph: Closed Schema Validators & Provider Score Prohibition', () => {
  it('freezes all enum lists in a single canonical source', () => {
    const enumLists = [
      NODE_KINDS,
      EDGE_KINDS,
      EDGE_STATUSES,
      PROOF_STATUSES,
      COMPLETIONS,
      EVIDENCE_KINDS,
      TERMINAL_KINDS,
      CONTRADICTION_KINDS,
      CONTRADICTION_IMPACTS,
      GRAPH_FACT_TYPES,
      EVIDENCE_GRAPH_ENUMS
    ];
    for (const list of enumLists) {
      assert.equal(Object.isFrozen(list), true);
    }
  });

  it('validates each RFC §1.1 / §4.1 type with positive, unknown-field, and unknown-enum negatives', () => {
    const fixture = createSampleFixture();

    // 1. Enum validators: NodeKind, EdgeKind, EdgeStatus, ProofStatus, Completion, EvidenceKind, TerminalKind
    for (const val of NODE_KINDS) assert.equal(validateNodeKind(val), val);
    for (const val of EDGE_KINDS) assert.equal(validateEdgeKind(val), val);
    for (const val of EDGE_STATUSES) assert.equal(validateEdgeStatus(val), val);
    for (const val of PROOF_STATUSES) assert.equal(validateProofStatus(val), val);
    for (const val of COMPLETIONS) assert.equal(validateCompletion(val), val);
    for (const val of EVIDENCE_KINDS) assert.equal(validateEvidenceKind(val), val);
    for (const val of TERMINAL_KINDS) assert.equal(validateTerminalKind(val), val);

    const enumNegatives = [
      [() => validateNodeKind('UNKNOWN_NODE_KIND', 'node.kind'), 'node.kind'],
      [() => validateEdgeKind('UNKNOWN_EDGE_KIND', 'edge.kind'), 'edge.kind'],
      [() => validateEdgeStatus('PROVEN_STATIC', 'edge.status'), 'edge.status'],
      [() => validateProofStatus('CONFIRMED_BY_AI', 'claim.proofStatus'), 'claim.proofStatus'],
      [() => validateCompletion('PARTIAL', 'claim.completeness'), 'claim.completeness'],
      [() => validateEvidenceKind('LLM_GUESS', 'evidence.kind'), 'evidence.kind'],
      [() => validateTerminalKind('UNVERIFIED_DB', 'terminal.kind'), 'terminal.kind']
    ];
    for (const [fn, expectedPath] of enumNegatives) {
      assert.throws(
        fn,
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
          err.fieldPath === expectedPath
      );
    }

    // 2. SourceLocation
    assert.equal(validateSourceLocation(fixture.locView), fixture.locView);
    assert.throws(
      () => validateSourceLocation({ ...fixture.locView, extraField: 1 }, 'loc'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'loc.extraField'
    );

    // 3. Node
    assert.equal(validateNode(fixture.actionNode), fixture.actionNode);
    assert.throws(
      () => validateNode({ ...fixture.actionNode, unknownProp: true }, 'node'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'node.unknownProp'
    );
    assert.throws(
      () => validateNode({ ...fixture.actionNode, kind: 'BOGUS_KIND' }, 'node'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'node.kind'
    );

    // 4. Scope
    assert.equal(validateScope(fixture.scopeWeb), fixture.scopeWeb);
    assert.throws(
      () => validateScope({ ...fixture.scopeWeb, bogusScopeKey: 'x' }, 'scope'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'scope.bogusScopeKey'
    );

    // 5. Evidence
    assert.equal(validateEvidence(fixture.evRoute), fixture.evRoute);
    assert.throws(
      () => validateEvidence({ ...fixture.evRoute, unknownEvField: 'x' }, 'evidence'),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'evidence.unknownEvField'
    );
    assert.throws(
      () => validateEvidence({ ...fixture.evRoute, kind: 'BOGUS_EVIDENCE' }, 'evidence'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'evidence.kind'
    );

    // 6. Contradiction
    assert.equal(validateContradiction(fixture.contradictionRecord), fixture.contradictionRecord);
    assert.throws(
      () => validateContradiction({ ...fixture.contradictionRecord, extra: 1 }, 'contradiction'),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'contradiction.extra'
    );
    assert.throws(
      () => validateContradiction({ ...fixture.contradictionRecord, kind: 'BOGUS_CONFLICT' }, 'contradiction'),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'contradiction.kind'
    );
    assert.throws(
      () => validateContradiction({ ...fixture.contradictionRecord, impact: 'CAP_099' }, 'contradiction'),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'contradiction.impact'
    );

    // 7. Edge (including ID reference enforcement for evidence & contradictions)
    assert.equal(validateEdge(fixture.edgeRouteToAction), fixture.edgeRouteToAction);
    assert.throws(
      () => validateEdge({ ...fixture.edgeRouteToAction, extraEdgeProp: 1 }, 'edge'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'edge.extraEdgeProp'
    );
    assert.throws(
      () => validateEdge({ ...fixture.edgeRouteToAction, kind: 'BOGUS_EDGE' }, 'edge'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'edge.kind'
    );
    assert.throws(
      () => validateEdge({ ...fixture.edgeRouteToAction, status: 'BOGUS_STATUS' }, 'edge'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'edge.status'
    );
    assert.throws(
      () => validateEdge({ ...fixture.edgeRouteToAction, evidence: [fixture.evRoute] }, 'edge'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'edge.evidence[0]'
    );
    assert.throws(
      () =>
        validateEdge(
          { ...fixture.edgeRouteToAction, contradictions: [fixture.contradictionRecord] },
          'edge'
        ),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'edge.contradictions[0]'
    );

    // 8. TraceClaim
    const validClaim = {
      interactionId: 'INT-001',
      rootNodeId: fixture.uiNode.id,
      requiredEffectIds: [fixture.tableNode.id],
      chosenEdgeIds: [fixture.edgeUiToRoute.id, fixture.edgeRouteToAction.id, fixture.edgeActionToTable.id],
      terminalIds: [fixture.tableNode.id],
      proofStatus: 'PROVEN_STATIC',
      completeness: 'COMPLETE',
      coreConfidence: 0.94,
      dataConfidence: 0.92,
      dataApplicable: true,
      chainConfidence: 0.92,
      reviewRequired: false
    };
    assert.equal(validateTraceClaim(validClaim), validClaim);
    assert.throws(
      () => validateTraceClaim({ ...validClaim, extraClaimProp: 1 }, 'claim'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'claim.extraClaimProp'
    );
    assert.throws(
      () => validateTraceClaim({ ...validClaim, proofStatus: 'BOGUS_PROOF' }, 'claim'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'claim.proofStatus'
    );
    assert.throws(
      () => validateTraceClaim({ ...validClaim, completeness: 'BOGUS_COMPLETION' }, 'claim'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'claim.completeness'
    );

    // 9. GraphFact (all 6 variants + unknown field + unknown enum + missing snapshotHash K1)
    for (const fact of fixture.facts) {
      assert.equal(validateGraphFact(fact), fact);
    }
    assert.throws(
      () =>
        validateGraphFact(
          {
            type: 'NODE',
            snapshotHash: fixture.snapHash,
            node: fixture.uiNode,
            unknownFactField: 123
          },
          'fact'
        ),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'fact.unknownFactField'
    );
    assert.throws(
      () =>
        validateGraphFact(
          { type: 'BOGUS_FACT', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          'fact'
        ),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'fact.type'
    );
    for (const factWithoutSnap of [
      { type: 'NODE', node: fixture.uiNode },
      { type: 'EDGE', edge: fixture.edgeUiToRoute },
      { type: 'EVIDENCE', evidence: fixture.evRoute },
      { type: 'CONTRADICTION', contradiction: fixture.contradictionRecord },
      {
        type: 'OBLIGATION',
        subjectId: fixture.actionNode.id,
        code: 'VERIFY_RENDER_CLOSURE',
        scope: fixture.scopeWeb
      },
      {
        type: 'TERMINAL',
        nodeId: fixture.tableNode.id,
        kind: 'TABLE',
        proofIds: [fixture.evEf.id]
      }
    ]) {
      assert.throws(
        () => validateGraphFact(factWithoutSnap, 'fact'),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
          err.fieldPath === 'fact.snapshotHash'
      );
    }

    // 10. Interaction & AnalysisSnapshot
    const validInteraction = {
      id: 'INT-001',
      page: 'src/Web/Views/Orders/Index.cshtml',
      selector: '#btnApproveOrder',
      interaction: 'click'
    };
    assert.equal(validateInteraction(validInteraction), validInteraction);
    assert.throws(
      () => validateInteraction({ ...validInteraction, extra: true }, 'interaction'),
      (err) =>
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
        err.fieldPath === 'interaction.extra'
    );

    const validSnapshot = {
      snapshotHash: fixture.snapHash,
      repoRoot: '/virtual/bank-repo',
      files: new Map([['src/Web/Views/Orders/Index.cshtml', { sha256: FILE_SHA_A, bytes: 512 }]]),
      projectIds: ['Bank.Web'],
      catalogVersion: 'm3-v1'
    };
    assert.equal(validateAnalysisSnapshot(validSnapshot), validSnapshot);
    assert.throws(
      () => validateAnalysisSnapshot({ ...validSnapshot, extra: true }, 'snapshot'),
      (err) => err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID && err.fieldPath === 'snapshot.extra'
    );
  });

  it('rejects score, confidence, priority, and PROVEN_STATIC anywhere in provider GraphFacts', () => {
    const fixture = createSampleFixture();
    const forbiddenCases = [
      [{ type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode, confidence: 0.94 }, 'fact.confidence'],
      [{ type: 'EDGE', snapshotHash: fixture.snapHash, edge: fixture.edgeUiToRoute, score: 0.92 }, 'fact.score'],
      [{ type: 'EVIDENCE', snapshotHash: fixture.snapHash, evidence: fixture.evRoute, priority: 10 }, 'fact.priority'],
      [{ type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode, proofStatus: 'PROVEN_STATIC' }, 'fact.proofStatus'],
      [
        {
          type: 'NODE',
          snapshotHash: fixture.snapHash,
          node: { ...fixture.uiNode, attributes: { confidence: 0.95 } }
        },
        'fact.node.attributes.confidence'
      ],
      [
        {
          type: 'NODE',
          snapshotHash: fixture.snapHash,
          node: { ...fixture.uiNode, attributes: { score: 0.95 } }
        },
        'fact.node.attributes.score'
      ],
      [
        {
          type: 'NODE',
          snapshotHash: fixture.snapHash,
          node: { ...fixture.uiNode, attributes: { priority: 1 } }
        },
        'fact.node.attributes.priority'
      ],
      [
        {
          type: 'NODE',
          snapshotHash: fixture.snapHash,
          node: { ...fixture.uiNode, attributes: { status: 'PROVEN_STATIC' } }
        },
        'fact.node.attributes.status'
      ],
      [
        {
          type: 'EVIDENCE',
          snapshotHash: fixture.snapHash,
          evidence: { ...fixture.evRoute, facts: { confidence: 0.96 } }
        },
        'fact.evidence.facts.confidence'
      ],
      [
        {
          type: 'EVIDENCE',
          snapshotHash: fixture.snapHash,
          evidence: { ...fixture.evRoute, facts: { score: 0.96 } }
        },
        'fact.evidence.facts.score'
      ],
      [
        {
          type: 'EVIDENCE',
          snapshotHash: fixture.snapHash,
          evidence: { ...fixture.evRoute, facts: { verdict: 'PROVEN_STATIC' } }
        },
        'fact.evidence.facts.verdict'
      ],
      [
        {
          type: 'EDGE',
          snapshotHash: fixture.snapHash,
          edge: { ...fixture.edgeUiToRoute, reasonCodes: ['PROVEN_STATIC'] }
        },
        'fact.edge.reasonCodes[0]'
      ]
    ];

    for (const [badFact, expectedPath] of forbiddenCases) {
      assert.throws(
        () => validateGraphFact(badFact, 'fact'),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID &&
          err.fieldPath === expectedPath,
        `Expected ${expectedPath} to be rejected`
      );
      assert.throws(
        () => GraphAssembler.ingest([badFact]),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );
    }
  });
});

describe('M3-02 EvidenceGraph: GraphAssembler Deduplication, ID_CONFLICT, Dangling Refs & Snapshot Mismatch', () => {
  it('merges duplicate identical facts idempotently and freezes ReadonlyMaps', () => {
    const { facts } = createSampleFixture();
    const duplicatedFacts = [...facts, ...facts];
    const graph = GraphAssembler.ingest(duplicatedFacts);

    assert.equal(graph.nodes.size, 4);
    assert.equal(graph.edges.size, 3);
    assert.equal(graph.evidence.size, 2);
    assert.equal(graph.contradictions.size, 1);
    assert.equal(graph.obligations.size, 1);
    assert.equal(graph.obligationScopes.size, 2);
    assert.equal(graph.terminals.size, 1);

    assert.throws(() => graph.nodes.set('x', {}), TypeError);
    assert.throws(() => graph.edges.delete('x'), TypeError);
    assert.throws(() => graph.evidence.clear(), TypeError);
    assert.throws(() => graph.obligationScopes.set('x', {}), TypeError);
  });

  it('fails closed with EVIDENCE_GRAPH_ID_CONFLICT when two facts share an ID but differ in content', () => {
    const fixture = createSampleFixture();

    // Node ID conflict
    const conflictingNode = {
      ...fixture.uiNode,
      attributes: { tag: 'a', selector: '#differentSelector' }
    };
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          { type: 'NODE', snapshotHash: fixture.snapHash, node: conflictingNode }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT
    );

    // Edge ID conflict
    const conflictingEdge = {
      ...fixture.edgeUiToRoute,
      status: 'AMBIGUOUS'
    };
    assert.throws(
      () =>
        GraphAssembler.ingest([
          ...fixture.facts,
          { type: 'EDGE', snapshotHash: fixture.snapHash, edge: conflictingEdge }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT
    );

    // Evidence ID conflict
    const conflictingEv = {
      ...fixture.evRoute,
      facts: { exactVerb: false, routeOrder: 99 }
    };
    assert.throws(
      () =>
        GraphAssembler.ingest([
          ...fixture.facts,
          { type: 'EVIDENCE', snapshotHash: fixture.snapHash, evidence: conflictingEv }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT
    );

    // Contradiction ID conflict
    const conflictingContradiction = {
      ...fixture.contradictionRecord,
      impact: 'VETO'
    };
    assert.throws(
      () =>
        GraphAssembler.ingest([
          ...fixture.facts,
          {
            type: 'CONTRADICTION',
            snapshotHash: fixture.snapHash,
            contradiction: conflictingContradiction
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT
    );

    // Terminal ID conflict (same nodeId, different TerminalKind)
    assert.throws(
      () =>
        GraphAssembler.ingest([
          ...fixture.facts,
          {
            type: 'TERMINAL',
            snapshotHash: fixture.snapHash,
            nodeId: fixture.tableNode.id,
            kind: 'STORED_PROCEDURE_BOUNDARY',
            proofIds: [fixture.evEf.id]
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT
    );
  });

  it('fails closed when edge.from/to, evidence.subjectId, contradiction.witnessIds, or terminal.nodeId reference an unknown node', () => {
    const fixture = createSampleFixture();
    const unknownId = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';

    // Unknown edge.from
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.routeNode },
          {
            type: 'EDGE',
            snapshotHash: fixture.snapHash,
            edge: { ...fixture.edgeUiToRoute, from: unknownId, evidence: [] }
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE
    );

    // Unknown edge.to
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          {
            type: 'EDGE',
            snapshotHash: fixture.snapHash,
            edge: { ...fixture.edgeUiToRoute, to: unknownId, evidence: [] }
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE
    );

    // Unknown evidence.subjectId
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          {
            type: 'EVIDENCE',
            snapshotHash: fixture.snapHash,
            evidence: { ...fixture.evRoute, subjectId: unknownId }
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE
    );

    // Unknown contradiction.witnessIds
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          {
            type: 'CONTRADICTION',
            snapshotHash: fixture.snapHash,
            contradiction: { ...fixture.contradictionRecord, witnessIds: [unknownId] }
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE
    );

    // Unknown terminal.nodeId
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          {
            type: 'TERMINAL',
            snapshotHash: fixture.snapHash,
            nodeId: unknownId,
            kind: 'TABLE',
            proofIds: []
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE
    );

    // Unknown edge.evidence reference
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.routeNode },
          {
            type: 'EDGE',
            snapshotHash: fixture.snapHash,
            edge: { ...fixture.edgeUiToRoute, evidence: [unknownId] }
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.DANGLING_REFERENCE
    );
  });

  it('fails closed on snapshotHash mismatch across facts or assembler options', () => {
    const fixture = createSampleFixture();
    const otherSnap = '9999999999999999999999999999999999999999999999999999999999999999';

    // Mismatched evidence.snapshotHash
    assert.throws(
      () =>
        GraphAssembler.ingest([
          ...fixture.facts,
          {
            type: 'EVIDENCE',
            snapshotHash: otherSnap,
            evidence: {
              ...fixture.evRoute,
              id: '8888888888888888888888888888888888888888888888888888888888888888',
              snapshotHash: otherSnap
            }
          }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SNAPSHOT_MISMATCH
    );

    // Mismatched fact.snapshotHash
    assert.throws(
      () =>
        GraphAssembler.ingest([
          { type: 'NODE', snapshotHash: fixture.snapHash, node: fixture.uiNode },
          { type: 'NODE', snapshotHash: otherSnap, node: fixture.routeNode }
        ]),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SNAPSHOT_MISMATCH
    );

    // Mismatched options.snapshotHash
    assert.throws(
      () => GraphAssembler.ingest(fixture.facts, { snapshotHash: otherSnap }),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.SNAPSHOT_MISMATCH
    );
  });
});

describe('M3-02 EvidenceGraph: Canonical JSON & Cross-Process Determinism', () => {
  it('sorts object keys deterministically and rejects NaN, Infinity, undefined, Date, and circular references', () => {
    assert.equal(
      canonicalJson({ z: 1, a: [true, false, null, -0], m: { b: 'two', a: 'one' } }),
      '{"a":[true,false,null,0],"m":{"a":"one","b":"two"},"z":1}'
    );

    for (const badVal of [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      { a: undefined },
      [1, undefined],
      { d: new Date(0) },
      () => {}
    ]) {
      assert.throws(
        () => canonicalJson(badVal),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID
      );
    }

    const circular = { a: 1 };
    circular.self = circular;
    assert.throws(
      () => canonicalJson(circular),
      (err) =>
        err instanceof EvidenceGraphError &&
        err.code === EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID
    );
  });

  it('produces identical output hash across two independent Node.js subprocesses with different locales/timezones and no generatedAt', () => {
    const inlineScript = `
      import {
        GraphAssembler,
        computeNodeId,
        computeEdgeId,
        computeEvidenceId,
        computeSnapshotHash,
        hashEvidenceGraph,
        serializeEvidenceGraph
      } from './packages/evidence-graph/index.js';

      const snap = computeSnapshotHash({
        repoRoot: '/virtual/bank',
        files: {
          'src/B.cs': { sha256: '${FILE_SHA_B}', bytes: 20 },
          'src/A.cs': { sha256: '${FILE_SHA_A}', bytes: 10 }
        },
        projectIds: ['P2', 'P1'],
        catalogVersion: '1.0'
      });
      const n1 = {
        id: computeNodeId({
          snapshotHash: snap,
          projectId: 'P1',
          kind: 'UI_ELEMENT',
          canonicalIdentity: 'src/A.cs#btn1',
          location: null
        }),
        kind: 'UI_ELEMENT',
        projectId: 'P1',
        canonicalIdentity: 'src/A.cs#btn1',
        location: null,
        attributes: { b: 2, a: 1 }
      };
      const n2 = {
        id: computeNodeId({
          snapshotHash: snap,
          projectId: 'P2',
          kind: 'LOCAL_EFFECT',
          canonicalIdentity: 'P2::Dom.Effect.Alert()',
          location: null
        }),
        kind: 'LOCAL_EFFECT',
        projectId: 'P2',
        canonicalIdentity: 'P2::Dom.Effect.Alert()',
        location: null,
        attributes: { effect: 'alert' }
      };
      const ev = {
        id: computeEvidenceId({
          snapshotHash: snap,
          kind: 'EXPLICIT_TERMINAL',
          providerId: 'prov.ui',
          ruleIds: ['R4'],
          subjectId: n2.id,
          location: null,
          scope: { projectId: 'P2' },
          facts: { local: true },
          dependencies: [],
          reasonCodes: ['LOCAL_UI_EFFECT']
        }),
        kind: 'EXPLICIT_TERMINAL',
        providerId: 'prov.ui',
        ruleIds: ['R4'],
        subjectId: n2.id,
        location: null,
        snapshotHash: snap,
        scope: { projectId: 'P2' },
        facts: { local: true },
        dependencies: [],
        reasonCodes: ['LOCAL_UI_EFFECT']
      };
      const edge = {
        id: computeEdgeId({
          snapshotHash: snap,
          from: n1.id,
          to: n2.id,
          kind: 'HAS_LOCAL_EFFECT',
          location: null,
          scope: { projectId: 'P1' },
          status: 'SUPPORTED',
          evidence: [ev.id],
          contradictions: [],
          obligations: [],
          reasonCodes: ['LOCAL_UI_EFFECT']
        }),
        from: n1.id,
        to: n2.id,
        kind: 'HAS_LOCAL_EFFECT',
        location: null,
        evidence: [ev.id],
        contradictions: [],
        status: 'SUPPORTED',
        scope: { projectId: 'P1' },
        obligations: [],
        reasonCodes: ['LOCAL_UI_EFFECT']
      };
      const graph = GraphAssembler.ingest([
        { type: 'NODE', snapshotHash: snap, node: n2 },
        { type: 'NODE', snapshotHash: snap, node: n1 },
        { type: 'EVIDENCE', snapshotHash: snap, evidence: ev },
        { type: 'EDGE', snapshotHash: snap, edge },
        { type: 'TERMINAL', snapshotHash: snap, nodeId: n2.id, kind: 'LOCAL_UI_EFFECT', proofIds: [ev.id] }
      ]);
      const json = serializeEvidenceGraph(graph);
      const hash = hashEvidenceGraph(graph);
      process.stdout.write(JSON.stringify({ hash, json }));
    `;

    const cwd = new URL('..', import.meta.url);
    const out1 = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', inlineScript], {
        cwd,
        env: { ...process.env, TZ: 'UTC', LANG: 'C', LC_ALL: 'C' },
        encoding: 'utf8'
      })
    );
    const out2 = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', inlineScript], {
        cwd,
        env: { ...process.env, TZ: 'Asia/Tokyo', LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8' },
        encoding: 'utf8'
      })
    );

    assert.equal(out1.hash, out2.hash);
    assert.equal(out1.json, out2.json);
    assert.equal(out1.json.includes('generatedAt'), false);
  });
});
