import test from 'node:test';
import assert from 'node:assert/strict';
import { formatNodeContent, renderStatus } from '../../panel.js';
import { resolveTrace } from '../../../../packages/evidence-model/src/index.js';

test('DevTools: formatNodeContent renders CONFIRMED persistence nodes correctly', () => {
  // Inherited synthetic repository method: no fabricated source coordinates
  const syntheticRepo = {
    type: 'REPOSITORY',
    identity: 'dev.trace.demo.repository.UserRepository#findById(java.lang.Long)',
    file: null,
    line: null,
    column: null,
    fileSha256: null
  };
  const syntheticContent = formatNodeContent(syntheticRepo);
  assert.equal(syntheticContent, 'dev.trace.demo.repository.UserRepository#findById(java.lang.Long)');
  assert.ok(!syntheticContent.includes(':'), 'Inherited synthetic repository method must not have fabricated coordinates');

  // Custom repository method: declaration coordinates preserved
  const customRepo = {
    type: 'REPOSITORY',
    identity: 'dev.trace.demo.repository.UserRepository#findByUsername(java.lang.String)',
    file: 'dev/trace/demo/repository/UserRepository.java',
    line: 12,
    column: 5,
    fileSha256: 'h1'
  };
  const customContent = formatNodeContent(customRepo);
  assert.equal(customContent, 'dev/trace/demo/repository/UserRepository.java:12:5\ndev.trace.demo.repository.UserRepository#findByUsername(java.lang.String)');

  // Entity node: exact indexed entity class identity
  const entityNode = {
    type: 'ENTITY',
    className: 'dev.trace.demo.entity.UserEntity'
  };
  assert.equal(formatNodeContent(entityNode), 'dev.trace.demo.entity.UserEntity');

  // Table node: explicit table name
  const tableNode = {
    type: 'TABLE',
    tableName: 'users',
    schema: null,
    catalog: null
  };
  assert.equal(formatNodeContent(tableNode), 'users');

  // Table node with schema
  const tableWithSchema = {
    type: 'TABLE',
    tableName: 'users',
    schema: 'public',
    catalog: null
  };
  assert.equal(formatNodeContent(tableWithSchema), 'public.users');

  // Table node with catalog and schema
  const tableWithCatalog = {
    type: 'TABLE',
    tableName: 'users',
    schema: 'public',
    catalog: 'trace_db'
  };
  assert.equal(formatNodeContent(tableWithCatalog), 'trace_db.public.users');

  // Null/empty node handling
  assert.equal(formatNodeContent(null), '');
  assert.equal(formatNodeContent({}), '');
});

test('DevTools: real resolver execution proves canonical fail-closed stopped states prevent downstream nodes', () => {
  const c1 = '0'.repeat(40);
  const traceId = 'a'.repeat(64);
  const buildId = 'b'.repeat(64);
  const manifestSha256 = 'c'.repeat(64);
  const javaIndexSha256 = 'd'.repeat(64);
  const httpCallsiteId = 'e'.repeat(64);
  const repoIdentity = 'dev.trace.demo.repository.UserRepository#findById(java.lang.Long)';

  const baseManifest = () => ({
    version: 1,
    buildId,
    git: { commitHash: c1, isClean: true, evidenceLevel: 'CONFIRMED' },
    provenance: { version: 1, javaIndexSha256 },
    mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'h' }],
    edges: [
      { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'exp1', name: 'user.username' } },
      { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'exp1' }, to: { id: 'id1' } },
      { type: 'LEXICAL_BINDING', from: { id: 'id1' }, to: { id: 'b1' } },
      { type: 'VARIABLE_TO_CALL', from: { id: 'b1' }, to: { id: 'c1' } },
      { type: 'CALL_TO_DECLARATION', from: { id: 'c1' }, to: { id: 'd1', name: 'hook' } },
      { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'd1' }, to: { id: httpCallsiteId } },
      { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: httpCallsiteId }, to: { name: 'GET /api' } }
    ]
  });

  const frontendRuntimeIdentity = {
    version: 1,
    buildId,
    git: { commitHash: c1, isClean: true, evidenceLevel: 'CONFIRMED' },
    manifestSha256
  };
  const frontendRuntimeEvidence = [{ callSiteId: httpCallsiteId, method: 'GET', pathname: '/api' }];
  const artifactIntegrity = { manifestSha256, javaIndexSha256 };

  // Case 1: NO_REPOSITORY_EVIDENCE
  const resultNoRepo = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest: baseManifest(),
    frontendRuntimeIdentity,
    frontendRuntimeEvidence,
    backendRuntimeEvidence: {
      git: { commitHash: c1, isClean: true },
      evidence: [{
        httpMethod: 'GET',
        pathname: '/api',
        canonicalHandlerIdentity: 'Controller#handler()',
        correlationId: 'req-1',
        serviceEvidences: [{ correlationId: 'req-1', canonicalServiceIdentity: 'Service#method()' }],
        repositoryEvidences: []
      }]
    },
    javaIndex: {
      git: { commitHash: c1, isClean: true },
      records: [
        {
          canonicalIdentity: 'Controller#handler()',
          relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h',
          callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
        },
        {
          canonicalIdentity: 'Service#method()',
          relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h',
          callsites: [{ targetCanonicalIdentity: repoIdentity }]
        }
      ]
    },
    artifactIntegrity
  });
  assert.equal(resultNoRepo.level, 'TRACE_STOPPED');
  assert.equal(resultNoRepo.stopReason, 'NO_REPOSITORY_EVIDENCE');
  assert.ok(!resultNoRepo.nodes.some(n => n.type === 'REPOSITORY'));
  assert.ok(!resultNoRepo.nodes.some(n => n.type === 'ENTITY'));
  assert.ok(!resultNoRepo.nodes.some(n => n.type === 'TABLE'));

  // Case 2: UNRESOLVED_TABLE_MAPPING
  const resultUnresolvedTable = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest: baseManifest(),
    frontendRuntimeIdentity,
    frontendRuntimeEvidence,
    backendRuntimeEvidence: {
      git: { commitHash: c1, isClean: true },
      evidence: [{
        httpMethod: 'GET',
        pathname: '/api',
        canonicalHandlerIdentity: 'Controller#handler()',
        correlationId: 'req-1',
        serviceEvidences: [{ correlationId: 'req-1', canonicalServiceIdentity: 'Service#method()' }],
        repositoryEvidences: [{
          eventType: 'REPOSITORY_EXECUTION',
          correlationId: 'req-1',
          canonicalRepositoryIdentity: repoIdentity,
          repositoryEvidenceId: 'r1'
        }]
      }]
    },
    javaIndex: {
      git: { commitHash: c1, isClean: true },
      records: [
        {
          canonicalIdentity: 'Controller#handler()',
          relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h',
          callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
        },
        {
          canonicalIdentity: 'Service#method()',
          relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h',
          callsites: [{ targetCanonicalIdentity: repoIdentity }]
        },
        {
          canonicalIdentity: repoIdentity,
          className: 'dev.trace.demo.repository.UserRepository',
          inheritedSynthetic: true,
          entityClass: 'dev.trace.demo.entity.UserEntity',
          tableName: null
        }
      ]
    },
    artifactIntegrity
  });
  assert.equal(resultUnresolvedTable.level, 'TRACE_STOPPED');
  assert.equal(resultUnresolvedTable.stopReason, 'UNRESOLVED_TABLE_MAPPING');
  assert.ok(resultUnresolvedTable.nodes.some(n => n.type === 'REPOSITORY'));
  assert.ok(resultUnresolvedTable.nodes.some(n => n.type === 'ENTITY'));
  assert.ok(!resultUnresolvedTable.nodes.some(n => n.type === 'TABLE'), 'Stopped trace must NEVER contain TABLE node');

  // Verify formatNodeContent on all nodes in stopped traces produces no fabricated coordinates
  for (const node of resultUnresolvedTable.nodes) {
    const formatted = formatNodeContent(node);
    assert.ok(formatted.length > 0);
    if (node.type === 'REPOSITORY' && !node.file) {
      assert.ok(!formatted.includes(':'));
    }
  }
});
test('V12.1: verified pilot bridge ENTITY/TABLE nodes render their canonical name', () => {
  // Exact shape emitted by contract-bridge.js for a verified ENTITY/TABLE node.
  const anchor = { file: 'Entities/AccountTransaction.cs', line: 3, column: 1 };
  assert.equal(formatNodeContent({ type: 'ENTITY', ...anchor, identity: 'pilot:bank:csharp:x', name: 'Bank.Entities.AccountTransaction',
    repoId: 'bank', verificationState: 'CONFIRMED' }), 'Bank.Entities.AccountTransaction');
  assert.equal(formatNodeContent({ type: 'TABLE', ...anchor, identity: 'pilot:bank:csharp:y', name: 'ledger.AccountTransactions',
    repoId: 'bank', verificationState: 'CONFIRMED' }), 'ledger.AccountTransactions');
  // Explicit table/class fields keep precedence; schema/catalog still qualify tableName.
  assert.equal(formatNodeContent({ type: 'TABLE', tableName: 'users', schema: 'public', name: 'other' }), 'public.users');
  assert.equal(formatNodeContent({ type: 'ENTITY', className: 'A.B', name: 'other' }), 'A.B');
  // Presentation never supplies a label the evidence did not carry.
  assert.equal(formatNodeContent({ type: 'TABLE' }), undefined);
  assert.equal(formatNodeContent({ type: 'ENTITY' }), undefined);
});
