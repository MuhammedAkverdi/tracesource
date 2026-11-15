import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrace } from '../index.js';

const c1 = '1'.repeat(40);
const c2 = '2'.repeat(40);
const buildId = '3'.repeat(64);
const manifestSha256 = '4'.repeat(64);
const javaIndexSha256 = '5'.repeat(64);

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

test('resolveTrace - INVALID_TRACE_ID', () => {
  const res1 = resolveTrace({ selectedTraceId: null });
  assert.equal(res1.level, 'TRACE_STOPPED');
  assert.equal(res1.stopReason, 'NO_TRACE_ID');

  const res2 = resolveTrace({ selectedTraceId: 'short' });
  assert.equal(res2.stopReason, 'INVALID_TRACE_ID');
});

test('resolveTrace - MISSING_BUILD_IDENTITY', () => {
  const traceId = 'a'.repeat(64);
  const frontendManifest = { git: { commitHash: c1, isClean: true }, mappings: [], edges: [] };
  const backendRuntimeEvidence = { git: { commitHash: c1, isClean: true }, evidence: [] };
  const javaIndex = { git: { commitHash: c1, isClean: true }, records: [] };

  assert.equal(resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence }).stopReason, 'MISSING_BUILD_IDENTITY');
  assert.equal(resolveTrace({ selectedTraceId: traceId, backendRuntimeEvidence, javaIndex }).stopReason, 'MISSING_BUILD_IDENTITY');
  assert.equal(resolveTrace({ selectedTraceId: traceId, frontendManifest, javaIndex }).stopReason, 'MISSING_BUILD_IDENTITY');
});

test('resolveTrace - INVALID_BUILD_IDENTITY', () => {
  const traceId = 'a'.repeat(64);
  const frontendManifest = { git: { commitHash: 'unknown', isClean: true }, mappings: [], edges: [] };
  const backendRuntimeEvidence = { git: { commitHash: 'unknown', isClean: true }, evidence: [] };
  const javaIndex = { git: { commitHash: 'unknown', isClean: true }, records: [] };
  
  assert.equal(resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence, javaIndex }).stopReason, 'INVALID_BUILD_IDENTITY');
});

test('resolveTrace - CROSS_COMMIT_MISMATCH', () => {
  const traceId = 'a'.repeat(64);
  const frontendManifest = { git: { commitHash: c1, isClean: true }, mappings: [], edges: [] };
  const backendRuntimeEvidence = { git: { commitHash: c2, isClean: true }, evidence: [] };
  const javaIndex = { git: { commitHash: c1, isClean: true }, records: [] };
  
  assert.equal(resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence, javaIndex }).stopReason, 'CROSS_COMMIT_MISMATCH');
});

test('resolveTrace - DIRTY_WORKSPACE', () => {
  const traceId = 'a'.repeat(64);
  const frontendManifest = { git: { commitHash: c1, isClean: false }, mappings: [], edges: [] };
  const backendRuntimeEvidence = { git: { commitHash: c1, isClean: true }, evidence: [] };
  const javaIndex = { git: { commitHash: c1, isClean: true }, records: [] };
  
  assert.equal(resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence, javaIndex }).stopReason, 'DIRTY_WORKSPACE');
});

test('resolveTrace - ABSOLUTE_PATH_DETECTED', () => {
  const traceId = 'a'.repeat(64);
  const frontendManifest = { git: { commitHash: c1, isClean: true }, mappings: [{ traceId, file: 'C:\\test.tsx' }] };
  const backendRuntimeEvidence = { git: { commitHash: c1, isClean: true }, evidence: [] };
  const javaIndex = { git: { commitHash: c1, isClean: true }, records: [] };
  const res = resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence, javaIndex, ...provenanceArgs(frontendManifest) });
  assert.equal(res.stopReason, 'ABSOLUTE_PATH_DETECTED');
});

test('resolveTrace - MALFORMED_RUNTIME_EVIDENCE', () => {
  const traceId = 'a'.repeat(64);
  const httpCallsiteId = '0'.repeat(64);
  
  const frontendManifest = {
    git: { commitHash: c1, isClean: true },
    mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'hash' }],
    edges: [
      { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'exp1', name: 'user.username' } },
      { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'exp1' }, to: { id: 'id1' } },
      { type: 'LEXICAL_BINDING', from: { id: 'id1' }, to: { id: 'b1' } },
      { type: 'VARIABLE_TO_CALL', from: { id: 'b1' }, to: { id: 'c1' } },
      { type: 'CALL_TO_DECLARATION', from: { id: 'c1' }, to: { id: 'd1', name: 'useCurrentUser' } },
      { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'd1' }, to: { id: httpCallsiteId } },
      { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: httpCallsiteId }, to: { name: 'GET /api' } }
    ]
  };

  const backendRuntimeEvidence = { git: { commitHash: c1, isClean: true }, evidence: [] };
  const javaIndex = { git: { commitHash: c1, isClean: true }, records: [] };
  const provenance = provenanceArgs(frontendManifest);

  const res1 = resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence, javaIndex, ...provenance, frontendRuntimeEvidence: [{ callSiteId: httpCallsiteId, method: 'BANANA', pathname: '/api' }] });
  assert.equal(res1.stopReason, 'MALFORMED_RUNTIME_EVIDENCE');

  const res2 = resolveTrace({ selectedTraceId: traceId, frontendManifest, backendRuntimeEvidence, javaIndex, ...provenance, frontendRuntimeEvidence: [{ callSiteId: httpCallsiteId, method: 'GET', pathname: 'https://example.com' }] });
  assert.equal(res2.stopReason, 'MALFORMED_RUNTIME_EVIDENCE');
});

test('resolveTrace - Full confirmed chain', () => {
  const traceId = 'a'.repeat(64);
  const expressionId = 'b'.repeat(64);
  const identId = 'c'.repeat(64);
  const bindingId = 'd'.repeat(64);
  const callId = 'e'.repeat(64);
  const declId = 'f'.repeat(64);
  const httpCallsiteId = '0'.repeat(64);
  
  const frontendManifest = {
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

  const frontendRuntimeEvidence = [{ callSiteId: httpCallsiteId, method: 'GET', pathname: '/api' }];
  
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
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2'
      }
    ]
  };

  const res = resolveTrace({
    selectedTraceId: traceId,
    frontendManifest,
    frontendRuntimeEvidence,
    backendRuntimeEvidence,
    javaIndex,
    ...provenanceArgs(frontendManifest)
  });

  assert.equal(res.stopReason, null);
  assert.equal(res.level, 'CONFIRMED');
});

test('resolveTrace - deterministic wrapper and query-handler chain', () => {
  const traceId = 'a'.repeat(64);
  const httpCallsiteId = '0'.repeat(64);
  const frontendManifest = {
    git: { commitHash: c1, isClean: true },
    mappings: [{ traceId, file: 'Customer.tsx', line: 1, column: 1, fileSha256: 'hash' }],
    edges: [
      { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'expression', name: 'customer.name' } },
      { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'expression' }, to: { id: 'identifier' } },
      { type: 'LEXICAL_BINDING', from: { id: 'identifier' }, to: { id: 'binding' } },
      { type: 'VARIABLE_TO_CALL', from: { id: 'binding' }, to: { id: 'call' } },
      { type: 'CALL_TO_DECLARATION', from: { id: 'call' }, to: { id: 'hook', name: 'useCustomer' } },
      { type: 'FUNCTION_CALLS_FUNCTION', from: { id: 'hook' }, to: { id: 'query', type: 'FUNCTION_DECLARATION', name: 'useCustomerQuery' } },
      { type: 'FUNCTION_USES_QUERY_HANDLER', from: { id: 'query' }, to: { id: 'request', type: 'FUNCTION_DECLARATION', name: 'getCustomer' } },
      { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'request' }, to: { id: httpCallsiteId } },
      { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: httpCallsiteId }, to: { name: 'GET /api/customers/42' } }
    ]
  };
  const frontendRuntimeEvidence = [{ callSiteId: httpCallsiteId, method: 'GET', pathname: '/api/customers/42' }];
  const backendRuntimeEvidence = {
    git: { commitHash: c1, isClean: true },
    evidence: [{
      httpMethod: 'GET', pathname: '/api/customers/42', canonicalHandlerIdentity: 'CustomerController#get()',
      correlationId: 'request-1', serviceEvidences: [{ correlationId: 'request-1', canonicalServiceIdentity: 'CustomerService#get()' }]
    }]
  };
  const javaIndex = {
    git: { commitHash: c1, isClean: true },
    records: [
      { canonicalIdentity: 'CustomerController#get()', relativeFile: 'CustomerController.java', line: 1, column: 1, fileSha256: 'h1', callsites: [{ targetCanonicalIdentity: 'CustomerService#get()' }] },
      { canonicalIdentity: 'CustomerService#get()', relativeFile: 'CustomerService.java', line: 1, column: 1, fileSha256: 'h2' }
    ]
  };

  const result = resolveTrace({
    selectedTraceId: traceId, frontendManifest, frontendRuntimeEvidence, backendRuntimeEvidence, javaIndex,
    ...provenanceArgs(frontendManifest)
  });
  assert.equal(result.level, 'CONFIRMED');
  assert.equal(result.stopReason, null);
  assert.equal(result.nodes.filter(node => node.type === 'NETWORK_WRAPPER').length, 2);

  frontendManifest.edges.push({ type: 'FUNCTION_CALLS_FUNCTION', from: { id: 'hook' }, to: { id: 'other', name: 'otherRoute' } });
  const ambiguous = resolveTrace({
    selectedTraceId: traceId, frontendManifest, frontendRuntimeEvidence, backendRuntimeEvidence, javaIndex,
    ...provenanceArgs(frontendManifest)
  });
  assert.equal(ambiguous.level, 'TRACE_STOPPED');
  assert.equal(ambiguous.stopReason, 'AMBIGUOUS_HTTP_CALLSITE');
});
