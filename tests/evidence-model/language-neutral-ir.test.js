import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  LANGUAGE_NEUTRAL_IR_ERROR_CODES,
  LANGUAGE_NEUTRAL_IR_FORMAT_VERSION,
  LANGUAGE_NEUTRAL_IR_LANGUAGES,
  LANGUAGE_NEUTRAL_IR_NODE_KINDS,
  LANGUAGE_NEUTRAL_IR_RELATION_KINDS,
  LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES,
  LanguageNeutralIRError,
  bridgeFrontendManifestToIR,
  bridgeJavaIndexToIR,
  bridgeTraceEvidenceToIR,
  buildLanguageNeutralIR,
  createCanonicalEdgeId,
  createCanonicalNodeId,
  findEdges,
  findNodes,
  tracePathInIR,
  verifyLanguageNeutralIR
} from '../../packages/evidence-model/src/index.js';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const SHA_A = '1'.repeat(64);
const SHA_B = '2'.repeat(64);
const SHA_C = '3'.repeat(64);

function assertNoCrossBoundaryEdges(ir) {
  const nodes = new Map(ir.nodes.map(n => [n.id, n]));
  const forbidden = ir.edges.filter(e => nodes.get(e.from).languageId !== nodes.get(e.to).languageId);
  const wrongConfirmedEdges = forbidden.filter(e => e.verificationState === 'CONFIRMED').length;
  assert.equal(wrongConfirmedEdges, 0, 'WRONG CONFIRMED = 0');
  assert.deepEqual(forbidden, [], 'Missing authoritative mapping means no cross-boundary edge of any certainty');
}

function adversarialBridgeInput(endpoint, methods, endpointCount = 1) {
  const git = { commitHash: COMMIT_A, isClean: true };
  return {
    git,
    javaIndex: {
      git,
      records: methods.map((symbol, i) => ({
        className: symbol.split('#')[0],
        methodName: symbol.split('#')[1].replace('()', ''),
        canonicalIdentity: symbol,
        relativeFile: `backend/module${i}/Controller.java`,
        line: 10, column: 1, fileSha256: SHA_B, methodId: `method-${i}`
      }))
    },
    frontendManifest: {
      git,
      mappings: [{ traceId: 'a'.repeat(64), file: 'frontend/Account.tsx', line: 1, column: 1, fileSha256: SHA_A }],
      edges: Array.from({ length: endpointCount }, (_, i) => [
        { type: 'JSX_TO_EXPRESSION', from: { traceId: 'a'.repeat(64) }, to: { id: `expr-${i}` } },
        { type: 'CALL_TO_DECLARATION', from: { id: `expr-${i}` }, to: { id: `call-${i}` } },
        { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: `call-${i}` }, to: { name: endpoint } }
      ]).flat()
    }
  };
}

for (const [attack, endpoint, methods, count = 1] of [
  ['ACCOUNT ATTACK', 'GET /api/account', ['AccountController#deleteAllAccounts()']],
  ['LOG ATTACK', 'POST /api/log', ['LogController#exportLogArchive()']],
  ['CONVINCING-NAME ATTACK', 'GET /api/account', ['AccountController#getAccount()']],
  ['DUPLICATE-NAME ATTACK', 'GET /api/account', ['one.AccountController#getAccount()', 'two.AccountController#getAccount()']],
  ['ENDPOINT-AMBIGUITY ATTACK', 'GET /api/account', ['one.AccountController#getAccount()', 'two.AccountController#deleteAllAccounts()'], 2]
]) {
  test(`TRACE-025 correction: ${attack} creates no cross-boundary relationship`, () => {
    const input = adversarialBridgeInput(endpoint, methods, count);
    const ir = bridgeTraceEvidenceToIR(input);
    assert.equal(verifyLanguageNeutralIR(ir).valid, true);
    assert.ok(ir.nodes.some(n => n.kind === 'endpoint' && n.name === endpoint));
    for (const method of methods) {
      assert.ok(ir.nodes.some(n => n.languageId === 'java' && n.canonicalSymbol === method));
    }
    assert.equal(ir.edges.filter(e => e.evidence.relation === 'http_call_targets_endpoint').length, count);
    assertNoCrossBoundaryEdges(ir);
    for (const method of methods) {
      const from = ir.nodes.find(n => n.kind === 'endpoint');
      const to = ir.nodes.find(n => n.canonicalSymbol === method);
      assert.equal(tracePathInIR(ir, from.id, to.id).reason, 'NO_PATH');
    }
    const reversed = structuredClone(input);
    reversed.javaIndex.records.reverse();
    assert.deepEqual(bridgeTraceEvidenceToIR(reversed), ir, 'Record order cannot select an arbitrary target');
  });
}

test('TRACE-025 correction: certainty is preserved and matching future languages invent no edges', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const nodes = [
    ['typescript', 'AccountService.getAccount', 'CONFIRMED'],
    ['csharp', 'AccountService.GetAccount', 'CONFIRMED'],
    ['egl', 'AccountService', 'UNKNOWN'],
    ['kotlin', 'AccountService.getAccount', 'UNVERIFIED']
  ].map(([languageId, name, verificationState]) => ({
    kind: 'callable', languageId, name, canonicalSymbol: name, verificationState,
    sourceAnchor: { file: `src/AccountService.${languageId}`, line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A }
  }));
  const ir = buildLanguageNeutralIR({ git, nodes });
  assert.equal(verifyLanguageNeutralIR(ir).valid, true);
  assert.deepEqual(ir.edges, []);
  for (const node of nodes) {
    assert.equal(ir.nodes.find(n => n.languageId === node.languageId).verificationState, node.verificationState);
  }
  const [from, to] = ir.nodes;
  for (const verificationState of ['UNVERIFIED', 'UNKNOWN', 'TRACE_STOPPED']) {
    const withEdge = buildLanguageNeutralIR({ git, nodes, edges: [{
      kind: 'references', from: from.id, to: to.id, verificationState
    }] });
    assert.equal(verifyLanguageNeutralIR(withEdge).valid, true);
    assert.equal(withEdge.edges[0].verificationState, verificationState);
    assert.equal(withEdge.edges.filter(e => e.verificationState === 'CONFIRMED').length, 0);
  }
});

test('TRACE-025: Canonical Constants and Error Codes exist and are frozen', () => {
  assert.equal(LANGUAGE_NEUTRAL_IR_FORMAT_VERSION, '1.0.0');
  assert.ok(Object.isFrozen(LANGUAGE_NEUTRAL_IR_NODE_KINDS));
  assert.ok(Object.isFrozen(LANGUAGE_NEUTRAL_IR_RELATION_KINDS));
  assert.ok(Object.isFrozen(LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES));
  assert.ok(Object.isFrozen(LANGUAGE_NEUTRAL_IR_LANGUAGES));
  assert.ok(Object.isFrozen(LANGUAGE_NEUTRAL_IR_ERROR_CODES));

  assert.ok(LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes('type'));
  assert.ok(LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes('callable'));
  assert.ok(LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes('data_access'));
  assert.ok(LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes('ui_element'));

  assert.ok(LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes('calls'));
  assert.ok(LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes('declares'));
  assert.ok(LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes('routes_to'));
  assert.ok(LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes('maps_to'));

  assert.ok(LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes('CONFIRMED'));
  assert.ok(LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes('UNVERIFIED'));
  assert.ok(LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes('TRACE_STOPPED'));
});

test('TRACE-025: Deterministic Canonical ID Generation', () => {
  const id1 = createCanonicalNodeId({
    kind: 'callable',
    languageId: 'java',
    file: 'src/main/App.java',
    canonicalSymbol: 'com.example.App#main()',
    line: 10,
    column: 5
  });

  const id2 = createCanonicalNodeId({
    kind: 'callable',
    languageId: 'java',
    file: 'src/main/App.java',
    canonicalSymbol: 'com.example.App#main()',
    line: 10,
    column: 5
  });

  assert.equal(id1, id2);
  assert.match(id1, /^ir:node:callable:java:[a-f0-9]{64}$/u);

  // Different symbol yields different ID
  const id3 = createCanonicalNodeId({
    kind: 'callable',
    languageId: 'java',
    file: 'src/main/App.java',
    canonicalSymbol: 'com.example.App#other()',
    line: 10,
    column: 5
  });
  assert.notEqual(id1, id3);

  // Edge ID generation
  const edgeId1 = createCanonicalEdgeId({
    kind: 'calls',
    from: id1,
    to: id3,
    evidenceHash: SHA_A
  });
  const edgeId2 = createCanonicalEdgeId({
    kind: 'calls',
    from: id1,
    to: id3,
    evidenceHash: SHA_A
  });
  assert.equal(edgeId1, edgeId2);
  assert.match(edgeId1, /^ir:edge:calls:ir:node:.*:ir:node:.*:[a-f0-9]{64}$/u);
});

test('TRACE-025: Build and Verify minimal valid IR manifest', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const node = {
    kind: 'callable',
    languageId: 'typescript',
    name: 'handleTransfer',
    canonicalSymbol: 'src/transfer.ts#handleTransfer',
    sourceAnchor: {
      file: 'src/transfer.ts',
      line: 25,
      column: 1,
      commitHash: COMMIT_A,
      sourceSha256: SHA_A
    },
    verificationState: 'CONFIRMED',
    metadata: { framework: 'express' }
  };

  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [node],
    edges: []
  });

  assert.equal(ir.formatVersion, '1.0.0');
  assert.equal(ir.git.commitHash, COMMIT_A);
  assert.equal(ir.nodes.length, 1);
  assert.equal(ir.edges.length, 0);
  assert.match(ir.irSha256, /^[a-f0-9]{64}$/u);

  const verification = verifyLanguageNeutralIR(ir, { expectedCommit: COMMIT_A });
  assert.equal(verification.valid, true);
  assert.equal(verification.nodeCount, 1);
  assert.equal(verification.edgeCount, 0);
  assert.equal(verification.verificationSummary.confirmedNodes, 1);
});

test('TRACE-025: Shuffled node & edge inputs produce byte-identical manifest and checksum', () => {
  const git = { commitHash: COMMIT_A, isClean: true };

  const nodeA = {
    kind: 'type',
    languageId: 'java',
    name: 'TransferController',
    canonicalSymbol: 'com.bank.TransferController',
    sourceAnchor: { file: 'src/TransferController.java', line: 12, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const nodeB = {
    kind: 'callable',
    languageId: 'java',
    name: 'executeTransfer',
    canonicalSymbol: 'com.bank.TransferController#executeTransfer()',
    sourceAnchor: { file: 'src/TransferController.java', line: 30, column: 5, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const nodeC = {
    kind: 'callable',
    languageId: 'java',
    name: 'doTransfer',
    canonicalSymbol: 'com.bank.TransferService#doTransfer()',
    sourceAnchor: { file: 'src/TransferService.java', line: 50, column: 5, commitHash: COMMIT_A, sourceSha256: SHA_B },
    verificationState: 'CONFIRMED'
  };

  const idA = createCanonicalNodeId({ kind: nodeA.kind, languageId: nodeA.languageId, file: nodeA.sourceAnchor.file, canonicalSymbol: nodeA.canonicalSymbol, name: nodeA.name, line: nodeA.sourceAnchor.line, column: nodeA.sourceAnchor.column });
  const idB = createCanonicalNodeId({ kind: nodeB.kind, languageId: nodeB.languageId, file: nodeB.sourceAnchor.file, canonicalSymbol: nodeB.canonicalSymbol, name: nodeB.name, line: nodeB.sourceAnchor.line, column: nodeB.sourceAnchor.column });
  const idC = createCanonicalNodeId({ kind: nodeC.kind, languageId: nodeC.languageId, file: nodeC.sourceAnchor.file, canonicalSymbol: nodeC.canonicalSymbol, name: nodeC.name, line: nodeC.sourceAnchor.line, column: nodeC.sourceAnchor.column });

  const edge1 = {
    kind: 'declares',
    from: idA,
    to: idB,
    verificationState: 'CONFIRMED',
    evidence: { reason: 'member_declaration' }
  };
  const edge2 = {
    kind: 'calls',
    from: idB,
    to: idC,
    verificationState: 'CONFIRMED',
    evidence: { callsiteId: 'cs-1' }
  };

  // Order 1
  const ir1 = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [nodeA, nodeB, nodeC],
    edges: [edge1, edge2]
  });

  // Order 2 (shuffled)
  const ir2 = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [nodeC, nodeA, nodeB],
    edges: [edge2, edge1]
  });

  assert.equal(ir1.irSha256, ir2.irSha256);
  assert.equal(JSON.stringify(ir1), JSON.stringify(ir2));
});

test('TRACE-025: Turkish and Unicode paths and symbols handled deterministically', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const turkishNode = {
    kind: 'callable',
    languageId: 'typescript',
    name: 'bakiyeSorgula',
    canonicalSymbol: 'müşteri_paneli.ts#bakiyeSorgula',
    sourceAnchor: {
      file: 'öğeler/müşteri_paneli.ts',
      line: 42,
      column: 10,
      commitHash: COMMIT_A,
      sourceSha256: SHA_A
    },
    verificationState: 'CONFIRMED',
    metadata: { açıklama: 'Müşterinin güncel hesap bakiyesini sorgular.' }
  };

  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [turkishNode],
    edges: []
  });

  const verified = verifyLanguageNeutralIR(ir);
  assert.equal(verified.valid, true);
  assert.equal(ir.nodes[0].name, 'bakiyeSorgula');
  assert.equal(ir.nodes[0].sourceAnchor.file, 'öğeler/müşteri_paneli.ts');
});

test('TRACE-025: Deep Tamper Resistance - inner node mutation with recalculated irSha256 is REJECTED', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const node = {
    kind: 'callable',
    languageId: 'java',
    name: 'safeMethod',
    canonicalSymbol: 'com.bank.Safe#safeMethod()',
    sourceAnchor: { file: 'src/Safe.java', line: 10, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };

  const ir = buildLanguageNeutralIR({ repositoryRoot: '.', git, nodes: [node], edges: [] });
  assert.equal(verifyLanguageNeutralIR(ir).valid, true);

  // Attacker tampers with the name inside the node but keeps the node.id, and recalculates the outer irSha256
  const tamperedManifest = JSON.parse(JSON.stringify(ir));
  tamperedManifest.nodes[0].name = 'maliciousMethod';

  // Recalculate outer sha256 to simulate self-certification attack
  const { irSha256: _, ...payload } = tamperedManifest;
  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  tamperedManifest.irSha256 = createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');

  // Must fail closed with TAMPERED error code!
  assert.throws(() => {
    verifyLanguageNeutralIR(tamperedManifest);
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.TAMPERED);
    return true;
  });
});

test('TRACE-025: Outer Checksum Mismatch is REJECTED', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const ir = buildLanguageNeutralIR({ repositoryRoot: '.', git, nodes: [], edges: [] });
  ir.irSha256 = 'f'.repeat(64);

  assert.throws(() => {
    verifyLanguageNeutralIR(ir);
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.HASH_MISMATCH);
    return true;
  });
});

test('TRACE-025: Dangling edge references fail closed with ERR_IR_DANGLING_EDGE', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const node = {
    kind: 'callable',
    languageId: 'java',
    name: 'entry',
    canonicalSymbol: 'com.bank.App#entry()',
    sourceAnchor: { file: 'src/App.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const nodeId = createCanonicalNodeId({
    kind: node.kind,
    languageId: node.languageId,
    file: node.sourceAnchor.file,
    canonicalSymbol: node.canonicalSymbol,
    name: node.name,
    line: node.sourceAnchor.line,
    column: node.sourceAnchor.column
  });

  const fakeTargetId = 'ir:node:callable:java:' + '0'.repeat(64);
  const danglingEdge = {
    kind: 'calls',
    from: nodeId,
    to: fakeTargetId,
    verificationState: 'CONFIRMED',
    evidence: { reason: 'test' }
  };

  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [node],
      edges: [danglingEdge]
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.DANGLING_EDGE);
    return true;
  });
});

test('TRACE-025: Duplicate node and edge IDs fail closed', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const node = {
    kind: 'callable',
    languageId: 'java',
    name: 'test',
    canonicalSymbol: 'Test#test',
    sourceAnchor: { file: 'Test.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };

  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [node, { ...node }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.DUPLICATE_NODE);
    return true;
  });
});

test('TRACE-025: Path Traversal and Absolute Paths fail closed', () => {
  const git = { commitHash: COMMIT_A, isClean: true };

  // Traversal
  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'callable',
        languageId: 'java',
        name: 'test',
        canonicalSymbol: 'Test#test',
        sourceAnchor: { file: '../secret/Escape.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
        verificationState: 'CONFIRMED'
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.PATH_ESCAPE);
    return true;
  });

  // Windows absolute path
  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'callable',
        languageId: 'java',
        name: 'test',
        canonicalSymbol: 'Test#test',
        sourceAnchor: { file: 'C:\\Windows\\System32\\test.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
        verificationState: 'CONFIRMED'
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.PATH_ESCAPE);
    return true;
  });
});

test('TRACE-025: Unconfirmed evidence missing fails closed on CONFIRMED nodes and edges', () => {
  const git = { commitHash: COMMIT_A, isClean: true };

  // Node marked CONFIRMED without sourceAnchor
  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'callable',
        languageId: 'java',
        name: 'noSource',
        canonicalSymbol: 'NoSource#call',
        sourceAnchor: null,
        verificationState: 'CONFIRMED'
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.UNCONFIRMED_EVIDENCE_MISSING);
    return true;
  });

  // Node marked CONFIRMED with missing sourceSha256
  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'callable',
        languageId: 'java',
        name: 'partialSource',
        canonicalSymbol: 'PartialSource#call',
        sourceAnchor: { file: 'App.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: null },
        verificationState: 'CONFIRMED'
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.UNCONFIRMED_EVIDENCE_MISSING);
    return true;
  });
});

test('TRACE-025: Secrets and Credentials fail closed with ERR_IR_SECRET_DETECTED', () => {
  const git = { commitHash: COMMIT_A, isClean: true };

  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'callable',
        languageId: 'java',
        name: 'login',
        canonicalSymbol: 'Auth#login',
        sourceAnchor: { file: 'Auth.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
        verificationState: 'CONFIRMED',
        metadata: {
          apiKey: 'AIzaSySecretApiKey123456789'
        }
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.SECRET_DETECTED);
    return true;
  });
});

test('TRACE-025: Java Index Bridge translates controllers, services, repositories, entities, and tables', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const javaIndex = {
    git,
    records: [
      {
        className: 'com.bank.controller.AccountController',
        methodName: 'getAccount',
        canonicalIdentity: 'com.bank.controller.AccountController#getAccount(java.lang.Long)',
        relativeFile: 'apps/backend/src/main/java/com/bank/controller/AccountController.java',
        line: 20,
        column: 5,
        fileSha256: SHA_A,
        methodId: 'm-1',
        callsites: [
          {
            targetCanonicalIdentity: 'com.bank.service.AccountService#findById(java.lang.Long)',
            line: 25,
            column: 9,
            callsiteId: 'cs-101'
          }
        ]
      },
      {
        className: 'com.bank.service.AccountService',
        methodName: 'findById',
        canonicalIdentity: 'com.bank.service.AccountService#findById(java.lang.Long)',
        relativeFile: 'apps/backend/src/main/java/com/bank/service/AccountService.java',
        line: 40,
        column: 5,
        fileSha256: SHA_B,
        methodId: 'm-2',
        callsites: [
          {
            targetCanonicalIdentity: 'com.bank.repository.AccountRepository#findById(java.lang.Long)',
            line: 45,
            column: 9,
            callsiteId: 'cs-102'
          }
        ]
      },
      {
        className: 'com.bank.repository.AccountRepository',
        canonicalIdentity: 'com.bank.repository.AccountRepository#findById(java.lang.Long)',
        relativeFile: 'apps/backend/src/main/java/com/bank/repository/AccountRepository.java',
        line: 15,
        column: 5,
        fileSha256: SHA_C,
        inheritedSynthetic: false,
        entityClass: 'com.bank.entity.AccountEntity',
        entityFile: 'apps/backend/src/main/java/com/bank/entity/AccountEntity.java',
        entityLine: 10,
        entityColumn: 1,
        entityFileSha256: SHA_A,
        tableName: 'accounts',
        tableSchema: 'core'
      }
    ]
  };

  const bridged = bridgeJavaIndexToIR({ javaIndex, git });
  assert.ok(bridged.nodes.length >= 6);
  assert.ok(bridged.edges.length >= 5);

  // Kinds check
  const kinds = new Set(bridged.nodes.map(n => n.kind));
  assert.ok(kinds.has('type'));
  assert.ok(kinds.has('callable'));
  assert.ok(kinds.has('data_access'));
  assert.ok(kinds.has('data_entity'));
  assert.ok(kinds.has('data_table'));

  // Edge check
  const edgeKinds = new Set(bridged.edges.map(e => e.kind));
  assert.ok(edgeKinds.has('declares'));
  assert.ok(edgeKinds.has('calls'));
  assert.ok(edgeKinds.has('maps_to'));

  // Build complete IR and verify
  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: bridged.nodes,
    edges: bridged.edges
  });

  const verified = verifyLanguageNeutralIR(ir);
  assert.equal(verified.valid, true);
  assert.ok(verified.verificationSummary.confirmedNodes > 0);
  assert.ok(verified.verificationSummary.confirmedEdges > 0);
});

test('TRACE-025: Frontend Manifest Bridge translates UI mappings and HTTP endpoints', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const traceId = 'a1b2c3d4'.repeat(8);
  const exprId = 'e1e2e3e4'.repeat(8);
  const hookId = 'h1h2h3h4'.repeat(8);

  const frontendManifest = {
    git,
    mappings: [
      {
        traceId,
        file: 'src/components/AccountButton.tsx',
        line: 18,
        column: 7,
        fileSha256: SHA_A
      }
    ],
    edges: [
      {
        type: 'JSX_TO_EXPRESSION',
        from: { traceId },
        to: { id: exprId, name: 'account.balance' }
      },
      {
        type: 'CALL_TO_DECLARATION',
        from: { id: exprId },
        to: { id: hookId, name: 'useAccount' }
      },
      {
        type: 'HTTP_CALL_TARGETS_ENDPOINT',
        from: { id: hookId },
        to: { name: 'GET /api/account' }
      }
    ]
  };

  const bridged = bridgeFrontendManifestToIR({ frontendManifest, git });
  assert.ok(bridged.nodes.some(n => n.kind === 'ui_element'));
  assert.ok(bridged.nodes.some(n => n.kind === 'endpoint'));

  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: bridged.nodes,
    edges: bridged.edges
  });

  const verified = verifyLanguageNeutralIR(ir);
  assert.equal(verified.valid, true);
  assert.ok(verified.verificationSummary.confirmedNodes >= 1);
});

test('TRACE-025: Unified Bridge preserves frontend and Java evidence in one disconnected artifact', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const traceId = 't1t2t3t4'.repeat(8);
  const exprId = 'e1e2e3e4'.repeat(8);
  const hookId = 'h1h2h3h4'.repeat(8);

  const frontendManifest = {
    git,
    mappings: [
      {
        traceId,
        file: 'apps/frontend/src/AccountView.tsx',
        line: 12,
        column: 3,
        fileSha256: SHA_A
      }
    ],
    edges: [
      {
        type: 'JSX_TO_EXPRESSION',
        from: { traceId },
        to: { id: exprId, name: 'data' }
      },
      {
        type: 'CALL_TO_DECLARATION',
        from: { id: exprId },
        to: { id: hookId, name: 'getAccountData' }
      },
      {
        type: 'HTTP_CALL_TARGETS_ENDPOINT',
        from: { id: hookId },
        to: { name: 'GET /api/account' }
      }
    ]
  };

  const javaIndex = {
    git,
    records: [
      {
        className: 'com.bank.AccountController',
        methodName: 'getAccount',
        canonicalIdentity: 'com.bank.AccountController#getAccount()',
        relativeFile: 'apps/backend/src/AccountController.java',
        line: 15,
        column: 5,
        fileSha256: SHA_B,
        methodId: 'mid-1',
        callsites: [
          {
            targetCanonicalIdentity: 'com.bank.AccountRepository#findById()',
            line: 20,
            column: 9,
            callsiteId: 'cs-1'
          }
        ]
      },
      {
        className: 'com.bank.AccountRepository',
        canonicalIdentity: 'com.bank.AccountRepository#findById()',
        relativeFile: 'apps/backend/src/AccountRepository.java',
        line: 10,
        column: 5,
        fileSha256: SHA_C,
        entityClass: 'com.bank.AccountEntity',
        entityFile: 'apps/backend/src/AccountEntity.java',
        entityLine: 5,
        entityColumn: 1,
        entityFileSha256: SHA_A,
        tableName: 'accounts'
      }
    ]
  };

  const irManifest = bridgeTraceEvidenceToIR({
    javaIndex,
    frontendManifest,
    git
  });

  const verified = verifyLanguageNeutralIR(irManifest);
  assert.equal(verified.valid, true);

  const frontendIR = bridgeFrontendManifestToIR({ frontendManifest, git });
  const javaIR = bridgeJavaIndexToIR({ javaIndex, git });
  const expected = buildLanguageNeutralIR({
    git,
    nodes: [...frontendIR.nodes, ...javaIR.nodes],
    edges: [...frontendIR.edges, ...javaIR.edges],
    evidence: { hasJavaIndex: true, hasFrontendManifest: true, hasTopology: false }
  });
  assert.deepEqual(irManifest, expected);
  assertNoCrossBoundaryEdges(irManifest);
  assert.ok(irManifest.edges.some(e => e.evidence.relation === 'http_call_targets_endpoint'));
  assert.ok(irManifest.edges.some(e => e.evidence.relation === 'entity_maps_to_table'));
  const uiNode = findNodes(irManifest, n => n.kind === 'ui_element')[0];
  const endpoint = findNodes(irManifest, n => n.kind === 'endpoint')[0];
  const controller = findNodes(irManifest, n => n.canonicalSymbol === 'com.bank.AccountController#getAccount()')[0];
  const tableNode = findNodes(irManifest, n => n.kind === 'data_table')[0];
  assert.equal(tracePathInIR(irManifest, uiNode.id, endpoint.id).found, true);
  assert.equal(tracePathInIR(irManifest, controller.id, tableNode.id).found, true);
  assert.equal(tracePathInIR(irManifest, uiNode.id, tableNode.id).reason, 'NO_PATH');
});

test('TRACE-025: Cross-commit mismatch between frontend and backend evidence is REJECTED', () => {
  const frontendManifest = {
    git: { commitHash: COMMIT_A, isClean: true },
    mappings: [],
    edges: []
  };
  const javaIndex = {
    git: { commitHash: COMMIT_B, isClean: true },
    records: []
  };

  assert.throws(() => {
    bridgeTraceEvidenceToIR({ javaIndex, frontendManifest });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID);
    return true;
  });
});

test('TRACE-025: Graph query helpers findNodes and findEdges filter correctly', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [
      {
        kind: 'type',
        languageId: 'csharp',
        name: 'InvoiceController',
        canonicalSymbol: 'Bank.Api.InvoiceController',
        sourceAnchor: { file: 'InvoiceController.cs', line: 10, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
        verificationState: 'CONFIRMED'
      },
      {
        kind: 'callable',
        languageId: 'kotlin',
        name: 'computeTax',
        canonicalSymbol: 'TaxCalculator#computeTax',
        sourceAnchor: { file: 'TaxCalculator.kt', line: 20, column: 5, commitHash: COMMIT_A, sourceSha256: SHA_B },
        verificationState: 'CONFIRMED'
      }
    ],
    edges: []
  });

  const csharpNodes = findNodes(ir, n => n.languageId === 'csharp');
  assert.equal(csharpNodes.length, 1);
  assert.equal(csharpNodes[0].name, 'InvoiceController');

  const kotlinNodes = findNodes(ir, n => n.languageId === 'kotlin');
  assert.equal(kotlinNodes.length, 1);
  assert.equal(kotlinNodes[0].name, 'computeTax');

  const emptyEdges = findEdges(ir, () => true);
  assert.equal(emptyEdges.length, 0);
});

test('TRACE-025: Multi-language representation supports C#, Kotlin, TypeScript, and EGL', () => {
  const git = { commitHash: COMMIT_A, isClean: true };

  const csharpClass = {
    kind: 'type',
    languageId: 'csharp',
    name: 'PaymentService',
    canonicalSymbol: 'Bank.Services.PaymentService',
    sourceAnchor: { file: 'Services/PaymentService.cs', line: 15, column: 5, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const csharpMethod = {
    kind: 'callable',
    languageId: 'csharp',
    name: 'ProcessPayment',
    canonicalSymbol: 'Bank.Services.PaymentService#ProcessPayment()',
    sourceAnchor: { file: 'Services/PaymentService.cs', line: 30, column: 9, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };

  const kotlinObject = {
    kind: 'type',
    languageId: 'kotlin',
    name: 'NotificationGateway',
    canonicalSymbol: 'com.bank.notify.NotificationGateway',
    sourceAnchor: { file: 'notify/NotificationGateway.kt', line: 8, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_B },
    verificationState: 'CONFIRMED'
  };

  const eglProgram = {
    kind: 'module',
    languageId: 'egl',
    name: 'TXNLOG01',
    canonicalSymbol: 'PROGRAM:TXNLOG01',
    sourceAnchor: { file: 'legacy/programs/TXNLOG01.egl', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_C },
    verificationState: 'CONFIRMED'
  };

  const idClass = createCanonicalNodeId({ kind: csharpClass.kind, languageId: csharpClass.languageId, file: csharpClass.sourceAnchor.file, name: csharpClass.name, canonicalSymbol: csharpClass.canonicalSymbol, line: csharpClass.sourceAnchor.line, column: csharpClass.sourceAnchor.column });
  const idMethod = createCanonicalNodeId({ kind: csharpMethod.kind, languageId: csharpMethod.languageId, file: csharpMethod.sourceAnchor.file, name: csharpMethod.name, canonicalSymbol: csharpMethod.canonicalSymbol, line: csharpMethod.sourceAnchor.line, column: csharpMethod.sourceAnchor.column });
  const idKotlin = createCanonicalNodeId({ kind: kotlinObject.kind, languageId: kotlinObject.languageId, file: kotlinObject.sourceAnchor.file, name: kotlinObject.name, canonicalSymbol: kotlinObject.canonicalSymbol, line: kotlinObject.sourceAnchor.line, column: kotlinObject.sourceAnchor.column });
  const idEgl = createCanonicalNodeId({ kind: eglProgram.kind, languageId: eglProgram.languageId, file: eglProgram.sourceAnchor.file, name: eglProgram.name, canonicalSymbol: eglProgram.canonicalSymbol, line: eglProgram.sourceAnchor.line, column: eglProgram.sourceAnchor.column });

  const declaresEdge = {
    kind: 'declares',
    from: idClass,
    to: idMethod,
    verificationState: 'CONFIRMED',
    evidence: { reason: 'member_declaration' }
  };
  const callsEdge = {
    kind: 'calls',
    from: idMethod,
    to: idKotlin,
    verificationState: 'CONFIRMED',
    evidence: { callsiteId: 'cs-csharp-kotlin' }
  };
  const referencesEdge = {
    kind: 'references',
    from: idKotlin,
    to: idEgl,
    verificationState: 'CONFIRMED',
    evidence: { mainframeInterface: 'TXNLOG01' }
  };

  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [csharpClass, csharpMethod, kotlinObject, eglProgram],
    edges: [declaresEdge, callsEdge, referencesEdge]
  });

  const verified = verifyLanguageNeutralIR(ir);
  assert.equal(verified.valid, true);
  assert.equal(verified.nodeCount, 4);
  assert.equal(verified.edgeCount, 3);
  assert.deepEqual(verified.languages, ['csharp', 'egl', 'kotlin']);

  const path = tracePathInIR(ir, idClass, idEgl);
  assert.equal(path.found, true);
  assert.equal(path.nodes.length, 4);
  assert.equal(path.edges.length, 3);
});

test('TRACE-025: Deep Tamper Resistance - inner edge mutation with recalculated irSha256 is REJECTED', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const nodeA = {
    kind: 'callable',
    languageId: 'java',
    name: 'caller',
    canonicalSymbol: 'Caller#call',
    sourceAnchor: { file: 'Caller.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const nodeB = {
    kind: 'callable',
    languageId: 'java',
    name: 'callee',
    canonicalSymbol: 'Callee#call',
    sourceAnchor: { file: 'Callee.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_B },
    verificationState: 'CONFIRMED'
  };
  const nodeC = {
    kind: 'callable',
    languageId: 'java',
    name: 'other',
    canonicalSymbol: 'Other#call',
    sourceAnchor: { file: 'Other.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_C },
    verificationState: 'CONFIRMED'
  };

  const idA = createCanonicalNodeId({ kind: nodeA.kind, languageId: nodeA.languageId, file: nodeA.sourceAnchor.file, name: nodeA.name, canonicalSymbol: nodeA.canonicalSymbol, line: nodeA.sourceAnchor.line, column: nodeA.sourceAnchor.column });
  const idB = createCanonicalNodeId({ kind: nodeB.kind, languageId: nodeB.languageId, file: nodeB.sourceAnchor.file, name: nodeB.name, canonicalSymbol: nodeB.canonicalSymbol, line: nodeB.sourceAnchor.line, column: nodeB.sourceAnchor.column });
  const idC = createCanonicalNodeId({ kind: nodeC.kind, languageId: nodeC.languageId, file: nodeC.sourceAnchor.file, name: nodeC.name, canonicalSymbol: nodeC.canonicalSymbol, line: nodeC.sourceAnchor.line, column: nodeC.sourceAnchor.column });

  const edge = {
    kind: 'calls',
    from: idA,
    to: idB,
    verificationState: 'CONFIRMED',
    evidence: { callsiteId: 'cs-valid' }
  };

  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [nodeA, nodeB, nodeC],
    edges: [edge]
  });
  assert.equal(verifyLanguageNeutralIR(ir).valid, true);

  // Tamper: change edge 'to' from idB to idC, while keeping edge.id, and recomputing irSha256
  const tampered = JSON.parse(JSON.stringify(ir));
  tampered.edges[0].to = idC;

  const { irSha256: _, ...payload } = tampered;
  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  tampered.irSha256 = createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');

  assert.throws(() => {
    verifyLanguageNeutralIR(tampered);
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.TAMPERED);
    return true;
  });
});

test('TRACE-025: Unsorted nodes or edges in manifest are REJECTED', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const nodeA = {
    kind: 'callable',
    languageId: 'java',
    name: 'alpha',
    canonicalSymbol: 'Alpha#call',
    sourceAnchor: { file: 'Alpha.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const nodeB = {
    kind: 'callable',
    languageId: 'java',
    name: 'beta',
    canonicalSymbol: 'Beta#call',
    sourceAnchor: { file: 'Beta.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_B },
    verificationState: 'CONFIRMED'
  };

  const ir = buildLanguageNeutralIR({ repositoryRoot: '.', git, nodes: [nodeA, nodeB], edges: [] });
  assert.equal(ir.nodes.length, 2);

  // Swap nodes to violate ascending order
  const unsorted = JSON.parse(JSON.stringify(ir));
  unsorted.nodes = [ir.nodes[1], ir.nodes[0]];

  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  const { irSha256: _, ...payload } = unsorted;
  unsorted.irSha256 = createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');

  assert.throws(() => {
    verifyLanguageNeutralIR(unsorted);
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID);
    return true;
  });
});

test('TRACE-025: Malformed schema and language identifiers fail closed', () => {
  const git = { commitHash: COMMIT_A, isClean: true };

  // Invalid languageId format (uppercase not allowed in canonical languageId)
  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'type',
        languageId: 'JAVA_INVALID',
        name: 'App',
        canonicalSymbol: 'App',
        sourceAnchor: { file: 'App.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
        verificationState: 'CONFIRMED'
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.LANGUAGE_INVALID);
    return true;
  });

  // Invalid node kind
  assert.throws(() => {
    buildLanguageNeutralIR({
      repositoryRoot: '.',
      git,
      nodes: [{
        kind: 'invalid_kind_name',
        languageId: 'java',
        name: 'App',
        canonicalSymbol: 'App',
        sourceAnchor: { file: 'App.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
        verificationState: 'CONFIRMED'
      }],
      edges: []
    });
  }, (err) => {
    assert.ok(err instanceof LanguageNeutralIRError);
    assert.equal(err.code, LANGUAGE_NEUTRAL_IR_ERROR_CODES.KIND_INVALID);
    return true;
  });
});

test('TRACE-025: Redacted secret sentinel is permitted without error', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [{
      kind: 'type',
      languageId: 'java',
      name: 'AuthService',
      canonicalSymbol: 'AuthService',
      sourceAnchor: { file: 'AuthService.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
      verificationState: 'CONFIRMED',
      metadata: {
        password: 'OMITTED_SENSITIVE_VALUE',
        apiKey: { protection: 'OMITTED_SENSITIVE_VALUE' }
      }
    }],
    edges: []
  });

  const verified = verifyLanguageNeutralIR(ir);
  assert.equal(verified.valid, true);
});

test('TRACE-025: tracePathInIR handles disconnected nodes and directionality', () => {
  const git = { commitHash: COMMIT_A, isClean: true };
  const nodeA = {
    kind: 'callable',
    languageId: 'java',
    name: 'source',
    canonicalSymbol: 'Source#call',
    sourceAnchor: { file: 'Source.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_A },
    verificationState: 'CONFIRMED'
  };
  const nodeB = {
    kind: 'callable',
    languageId: 'java',
    name: 'target',
    canonicalSymbol: 'Target#call',
    sourceAnchor: { file: 'Target.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_B },
    verificationState: 'CONFIRMED'
  };
  const nodeIsolated = {
    kind: 'callable',
    languageId: 'java',
    name: 'isolated',
    canonicalSymbol: 'Isolated#call',
    sourceAnchor: { file: 'Isolated.java', line: 1, column: 1, commitHash: COMMIT_A, sourceSha256: SHA_C },
    verificationState: 'CONFIRMED'
  };

  const idA = createCanonicalNodeId({ kind: nodeA.kind, languageId: nodeA.languageId, file: nodeA.sourceAnchor.file, name: nodeA.name, canonicalSymbol: nodeA.canonicalSymbol, line: nodeA.sourceAnchor.line, column: nodeA.sourceAnchor.column });
  const idB = createCanonicalNodeId({ kind: nodeB.kind, languageId: nodeB.languageId, file: nodeB.sourceAnchor.file, name: nodeB.name, canonicalSymbol: nodeB.canonicalSymbol, line: nodeB.sourceAnchor.line, column: nodeB.sourceAnchor.column });
  const idIso = createCanonicalNodeId({ kind: nodeIsolated.kind, languageId: nodeIsolated.languageId, file: nodeIsolated.sourceAnchor.file, name: nodeIsolated.name, canonicalSymbol: nodeIsolated.canonicalSymbol, line: nodeIsolated.sourceAnchor.line, column: nodeIsolated.sourceAnchor.column });

  const ir = buildLanguageNeutralIR({
    repositoryRoot: '.',
    git,
    nodes: [nodeA, nodeB, nodeIsolated],
    edges: [{
      kind: 'calls',
      from: idA,
      to: idB,
      verificationState: 'CONFIRMED',
      evidence: { callsiteId: 'cs-ab' }
    }]
  });

  // Disconnected path returns NO_PATH
  const disc = tracePathInIR(ir, idA, idIso);
  assert.equal(disc.found, false);
  assert.equal(disc.reason, 'NO_PATH');

  // Forward path from A to B
  const fwd = tracePathInIR(ir, idA, idB, { direction: 'forward' });
  assert.equal(fwd.found, true);
  assert.equal(fwd.nodes.length, 2);

  // Backward query from B to A with direction: 'forward' cannot reach A
  const fwdFail = tracePathInIR(ir, idB, idA, { direction: 'forward' });
  assert.equal(fwdFail.found, false);

  // Backward query from B to A with direction: 'backward' succeeds
  const bwd = tracePathInIR(ir, idB, idA, { direction: 'backward' });
  assert.equal(bwd.found, true);
  assert.equal(bwd.nodes.length, 2);

  // Both directions query succeeds in either direction
  const both = tracePathInIR(ir, idB, idA, { direction: 'both' });
  assert.equal(both.found, true);

  // Same node query
  const same = tracePathInIR(ir, idA, idA);
  assert.equal(same.found, true);
  assert.equal(same.nodes.length, 1);
});
