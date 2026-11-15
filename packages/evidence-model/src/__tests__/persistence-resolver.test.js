import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrace } from '../index.js';

const c1 = '1'.repeat(40);
const buildId = '3'.repeat(64);
const manifestSha256 = '4'.repeat(64);
const javaIndexSha256 = '5'.repeat(64);
const traceId = 'a'.repeat(64);
const expressionId = 'b'.repeat(64);
const identId = 'c'.repeat(64);
const bindingId = 'd'.repeat(64);
const callId = 'e'.repeat(64);
const declId = 'f'.repeat(64);
const httpCallsiteId = '0'.repeat(64);

function provenanceArgs(frontendManifest) {
  Object.assign(frontendManifest, {
    version: 1,
    buildId,
    git: { ...frontendManifest.git, evidenceLevel: 'CONFIRMED' },
    provenance: { version: 1, javaIndexSha256 }
  });
  return {
    frontendRuntimeIdentity: {
      version: 1,
      buildId,
      git: { commitHash: c1, isClean: true, evidenceLevel: 'CONFIRMED' },
      manifestSha256
    },
    artifactIntegrity: { manifestSha256, javaIndexSha256 }
  };
}

function baseFrontendManifest() {
  return {
    git: { commitHash: c1, isClean: true },
    mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'hash' }],
    edges: [
      { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: expressionId, name: 'user.username' } },
      { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: expressionId }, to: { id: identId } },
      { type: 'LEXICAL_BINDING', from: { id: identId }, to: { id: bindingId } },
      { type: 'VARIABLE_TO_CALL', from: { id: bindingId }, to: { id: callId } },
      { type: 'CALL_TO_DECLARATION', from: { id: callId }, to: { id: declId, name: 'useCurrentUser' } },
      { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: declId }, to: { id: httpCallsiteId } },
      { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: httpCallsiteId }, to: { name: 'GET /api' } }
    ]
  };
}

const baseFrontendRuntimeEvidence = [{ callSiteId: httpCallsiteId, method: 'GET', pathname: '/api' }];

test('TRACE-013C: POSITIVE - Service -> Repository -> Entity -> Table CONFIRMED', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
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
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: repoIdentity,
        relativeFile: null,
        line: null,
        column: null,
        fileSha256: null,
        inheritedSynthetic: true,
        inheritedFrom: 'org.springframework.data.repository.CrudRepository',
        entityClass: 'example.UserEntity',
        tableName: 'users',
        tableSchema: 'public',
        tableCatalog: null
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.stopReason, null);
  assert.equal(res.level, 'CONFIRMED');

  const repoNode = res.nodes.find(n => n.type === 'REPOSITORY');
  assert.ok(repoNode, 'REPOSITORY node must exist');
  assert.equal(repoNode.identity, repoIdentity);
  assert.equal(repoNode.file, null);

  const entityNode = res.nodes.find(n => n.type === 'ENTITY');
  assert.ok(entityNode, 'ENTITY node must exist');
  assert.equal(entityNode.className, 'example.UserEntity');

  const tableNode = res.nodes.find(n => n.type === 'TABLE');
  assert.ok(tableNode, 'TABLE node must exist');
  assert.equal(tableNode.tableName, 'users');
  assert.equal(tableNode.schema, 'public');

  assert.ok(res.edges.some(e => e.type === 'SERVICE_CALLS_REPOSITORY' && e.from === 'SERVICE' && e.to === 'REPOSITORY'));
  assert.ok(res.edges.some(e => e.type === 'REPOSITORY_MANAGES_ENTITY' && e.from === 'REPOSITORY' && e.to === 'ENTITY'));
  assert.ok(res.edges.some(e => e.type === 'ENTITY_MAPS_TO_TABLE' && e.from === 'ENTITY' && e.to === 'TABLE'));
  assert.equal(res.nodes.length, 10);
});

test('TRACE-013C: NEGATIVE - no runtime repository evidence fails closed (NO_REPOSITORY_EVIDENCE)', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
    git: { commitHash: c1, isClean: true },
    evidence: [{
      httpMethod: 'GET',
      pathname: '/api',
      canonicalHandlerIdentity: 'Controller#handler()',
      correlationId: 'req-1',
      serviceEvidences: [{ correlationId: 'req-1', canonicalServiceIdentity: 'Service#method()' }],
      repositoryEvidences: []
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: repoIdentity,
        inheritedSynthetic: true,
        entityClass: 'example.UserEntity',
        tableName: 'users'
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'NO_REPOSITORY_EVIDENCE');
  assert.notEqual(res.level, 'CONFIRMED');
  assert.ok(!res.nodes.some(n => n.type === 'REPOSITORY'));
});

test('TRACE-013C: NEGATIVE - ambiguous runtime repository execution fails closed (AMBIGUOUS_REPOSITORY_EXECUTION)', () => {
  const frontendManifest = baseFrontendManifest();
  const repo1 = 'example.UserRepository#findById(java.lang.Long)';
  const repo2 = 'example.UserRepository#save(example.UserEntity)';

  const backendRuntimeEvidence = {
    git: { commitHash: c1, isClean: true },
    evidence: [{
      httpMethod: 'GET',
      pathname: '/api',
      canonicalHandlerIdentity: 'Controller#handler()',
      correlationId: 'req-1',
      serviceEvidences: [{ correlationId: 'req-1', canonicalServiceIdentity: 'Service#method()' }],
      repositoryEvidences: [
        { eventType: 'REPOSITORY_EXECUTION', correlationId: 'req-1', canonicalRepositoryIdentity: repo1, repositoryEvidenceId: 'e1' },
        { eventType: 'REPOSITORY_EXECUTION', correlationId: 'req-1', canonicalRepositoryIdentity: repo2, repositoryEvidenceId: 'e2' }
      ]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repo1 }]
      },
      { className: 'example.UserRepository', canonicalIdentity: repo1, entityClass: 'example.UserEntity', tableName: 'users' },
      { className: 'example.UserRepository', canonicalIdentity: repo2, entityClass: 'example.UserEntity', tableName: 'users' }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'AMBIGUOUS_REPOSITORY_EXECUTION');
  assert.notEqual(res.level, 'CONFIRMED');
});

test('TRACE-013C: NEGATIVE - ambiguous static repository match fails closed (AMBIGUOUS_STATIC_REPOSITORY_MATCH)', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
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
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      },
      { className: 'example.UserRepository', canonicalIdentity: repoIdentity, entityClass: 'example.UserEntity', tableName: 'users' },
      { className: 'example.UserRepository', canonicalIdentity: repoIdentity, entityClass: 'example.UserEntity', tableName: 'users' }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'AMBIGUOUS_STATIC_REPOSITORY_MATCH');
  assert.notEqual(res.level, 'CONFIRMED');
});

test('TRACE-013C: NEGATIVE - unresolved repository entity fails closed (UNRESOLVED_REPOSITORY_ENTITY)', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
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
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: repoIdentity,
        entityClass: null,
        tableName: 'users'
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'UNRESOLVED_REPOSITORY_ENTITY');
  assert.notEqual(res.level, 'CONFIRMED');
  assert.ok(res.nodes.some(n => n.type === 'REPOSITORY'));
  assert.ok(!res.nodes.some(n => n.type === 'ENTITY'));
});

test('TRACE-013C: NEGATIVE - missing explicit @Table fails closed (UNRESOLVED_TABLE_MAPPING)', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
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
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: repoIdentity,
        entityClass: 'example.UserEntity',
        tableName: null
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'UNRESOLVED_TABLE_MAPPING');
  assert.notEqual(res.level, 'CONFIRMED');
  assert.ok(res.nodes.some(n => n.type === 'REPOSITORY'));
  assert.ok(res.nodes.some(n => n.type === 'ENTITY'));
  assert.ok(!res.nodes.some(n => n.type === 'TABLE'));
});

test('TRACE-013C: NEGATIVE - mismatched canonical repository identity fails closed', () => {
  const frontendManifest = baseFrontendManifest();

  const backendRuntimeEvidence = {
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
        canonicalRepositoryIdentity: 'example.UserRepository#findById(java.lang.Long)',
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: 'example.UserRepository#findByEmail(java.lang.String)' }]
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: 'example.UserRepository#findById(java.lang.Long)',
        entityClass: 'example.UserEntity',
        tableName: 'users'
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: 'example.UserRepository#findByEmail(java.lang.String)',
        entityClass: 'example.UserEntity',
        tableName: 'users'
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'NO_STATIC_REPOSITORY_CALLSITE');
  assert.notEqual(res.level, 'CONFIRMED');
});

test('TRACE-013C: NEGATIVE - unsupported persistence pattern fails closed (UNSUPPORTED_PERSISTENCE_PATTERN)', () => {
  const frontendManifest = baseFrontendManifest();

  const backendRuntimeEvidence = {
    git: { commitHash: c1, isClean: true },
    evidence: [{
      httpMethod: 'GET',
      pathname: '/api',
      canonicalHandlerIdentity: 'Controller#handler()',
      correlationId: 'req-1',
      serviceEvidences: [{ correlationId: 'req-1', canonicalServiceIdentity: 'Service#method()' }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: 'org.springframework.jdbc.core.JdbcTemplate#query()' }]
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'UNSUPPORTED_PERSISTENCE_PATTERN');
  assert.notEqual(res.level, 'CONFIRMED');
});

test('TRACE-013C: NEGATIVE - no static repository match fails closed (NO_STATIC_REPOSITORY_MATCH)', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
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
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  // Controller and Service are valid with compatible callsite to repoIdentity,
  // but javaIndex has zero static repository records matching repoIdentity.
  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'NO_STATIC_REPOSITORY_MATCH');
  assert.notEqual(res.level, 'CONFIRMED');
  assert.ok(!res.nodes.some(n => n.type === 'REPOSITORY'));
  assert.ok(!res.nodes.some(n => n.type === 'ENTITY'));
  assert.ok(!res.nodes.some(n => n.type === 'TABLE'));
});

test('TRACE-013C: NEGATIVE - ambiguous entity mapping fails closed (AMBIGUOUS_ENTITY_MAPPING)', () => {
  const frontendManifest = baseFrontendManifest();
  const repoIdentity = 'example.UserRepository#findById(java.lang.Long)';

  const backendRuntimeEvidence = {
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
        repositoryEvidenceId: 'rep-ev-1'
      }]
    }]
  };

  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: 'h1',
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
        callsites: [{ targetCanonicalIdentity: repoIdentity }]
      },
      {
        className: 'example.UserRepository',
        canonicalIdentity: repoIdentity,
        inheritedSynthetic: true,
        entityClass: 'example.UserEntity',
        tableName: 'users',
        ambiguousEntityMapping: true
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence: baseFrontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.level, 'TRACE_STOPPED');
  assert.equal(res.stopReason, 'AMBIGUOUS_ENTITY_MAPPING');
  assert.notEqual(res.level, 'CONFIRMED');
  // Prove repository matching succeeds first, but no table confirmation occurs
  assert.ok(res.nodes.some(n => n.type === 'REPOSITORY'));
  assert.ok(!res.nodes.some(n => n.type === 'TABLE'));
});
