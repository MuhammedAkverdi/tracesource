import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { resolveTrace } from '../../../../../packages/evidence-model/src/index.js';

test.describe('TRACE DevTools Extension', () => {
  test('Manifest and extension structure loads', () => {
    const extensionPath = resolve(process.cwd(), '..', 'devtools-extension', 'dist');
    expect(existsSync(extensionPath)).toBeTruthy();
    
    const manifestPath = resolve(extensionPath, 'manifest.json');
    expect(existsSync(manifestPath)).toBeTruthy();
    
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.devtools_page).toBe('devtools.html');
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.host_permissions).toContain('http://localhost/*');
    
    // Check if background worker script exists
    expect(existsSync(resolve(extensionPath, manifest.background.service_worker))).toBeTruthy();
    
    // Check if devtools page exists
    expect(existsSync(resolve(extensionPath, manifest.devtools_page))).toBeTruthy();
  });

  test('Evidence model resolver integration', () => {
    const traceId = 'a'.repeat(64);
    const buildId = 'b'.repeat(64);
    const manifestSha256 = 'c'.repeat(64);
    const javaIndexSha256 = 'd'.repeat(64);
    const frontendManifest = {
      version: 1,
      buildId,
      git: { commitHash: '0'.repeat(40), isClean: true, evidenceLevel: 'CONFIRMED' },
      provenance: { version: 1, javaIndexSha256 },
      mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'hash' }],
      edges: [
        { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'exp1', name: 'user.username' } },
        { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'exp1' }, to: { id: 'id1' } },
        { type: 'LEXICAL_BINDING', from: { id: 'id1' }, to: { id: 'b1' } },
        { type: 'VARIABLE_TO_CALL', from: { id: 'b1' }, to: { id: 'c1' } },
        { type: 'CALL_TO_DECLARATION', from: { id: 'c1' }, to: { id: 'd1', name: 'hook' } },
        { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'd1' }, to: { id: '0'.repeat(64) } },
        { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: '0'.repeat(64) }, to: { name: 'GET /api' } }
      ]
    };
    const frontendRuntimeEvidence = [{ callSiteId: '0'.repeat(64), method: 'GET', pathname: '/api' }];
    const backendRuntimeEvidence = { git: { commitHash: '0'.repeat(40), isClean: true }, evidence: [{
      httpMethod: 'GET',
      pathname: '/api',
      canonicalHandlerIdentity: 'Controller#handler()',
      correlationId: 'req-1',
      serviceEvidences: [{ correlationId: 'req-1', canonicalServiceIdentity: 'Service#method()' }]
    }] };
    const javaIndex = { git: { commitHash: '0'.repeat(40), isClean: true }, records: [
      {
        canonicalIdentity: 'Controller#handler()',
        relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: '0'.repeat(64),
        callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
      },
      {
        canonicalIdentity: 'Service#method()',
        relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2'
      }
    ]
  };

    const result = resolveTrace({
      selectedTraceId: traceId,
      frontendManifest,
      frontendRuntimeIdentity: {
        version: 1,
        buildId,
        git: frontendManifest.git,
        manifestSha256
      },
      frontendRuntimeEvidence,
      backendRuntimeEvidence,
      javaIndex,
      artifactIntegrity: { manifestSha256, javaIndexSha256 }
    });

    expect(result.stopReason).toBe(null); expect(result.level).toBe('CONFIRMED');
    expect(result.nodes.length).toBe(7);
  });

  test('Evidence model resolver integration - full persistence chain CONFIRMED', () => {
    const traceId = 'a'.repeat(64);
    const buildId = 'b'.repeat(64);
    const manifestSha256 = 'c'.repeat(64);
    const javaIndexSha256 = 'd'.repeat(64);
    const repoIdentity = 'dev.trace.demo.repository.UserRepository#findById(java.lang.Long)';

    const frontendManifest = {
      version: 1,
      buildId,
      git: { commitHash: '0'.repeat(40), isClean: true, evidenceLevel: 'CONFIRMED' },
      provenance: { version: 1, javaIndexSha256 },
      mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'hash' }],
      edges: [
        { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'exp1', name: 'user.username' } },
        { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'exp1' }, to: { id: 'id1' } },
        { type: 'LEXICAL_BINDING', from: { id: 'id1' }, to: { id: 'b1' } },
        { type: 'VARIABLE_TO_CALL', from: { id: 'b1' }, to: { id: 'c1' } },
        { type: 'CALL_TO_DECLARATION', from: { id: 'c1' }, to: { id: 'd1', name: 'hook' } },
        { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'd1' }, to: { id: '0'.repeat(64) } },
        { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: '0'.repeat(64) }, to: { name: 'GET /api' } }
      ]
    };
    const frontendRuntimeEvidence = [{ callSiteId: '0'.repeat(64), method: 'GET', pathname: '/api' }];
    const backendRuntimeEvidence = {
      git: { commitHash: '0'.repeat(40), isClean: true },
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
      git: { commitHash: '0'.repeat(40), isClean: true },
      records: [
        {
          canonicalIdentity: 'Controller#handler()',
          relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: '0'.repeat(64),
          callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
        },
        {
          canonicalIdentity: 'Service#method()',
          relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
          callsites: [{ targetCanonicalIdentity: repoIdentity }]
        },
        {
          className: 'dev.trace.demo.repository.UserRepository',
          canonicalIdentity: repoIdentity,
          inheritedSynthetic: true,
          inheritedFrom: 'org.springframework.data.repository.CrudRepository',
          entityClass: 'dev.trace.demo.entity.UserEntity',
          tableName: 'users',
          tableSchema: 'public'
        }
      ]
    };

    const result = resolveTrace({
      selectedTraceId: traceId,
      frontendManifest,
      frontendRuntimeIdentity: {
        version: 1,
        buildId,
        git: frontendManifest.git,
        manifestSha256
      },
      frontendRuntimeEvidence,
      backendRuntimeEvidence,
      javaIndex,
      artifactIntegrity: { manifestSha256, javaIndexSha256 }
    });

    expect(result.stopReason).toBe(null);
    expect(result.level).toBe('CONFIRMED');
    expect(result.nodes.length).toBe(10);

    const repoNode = result.nodes.find(n => n.type === 'REPOSITORY');
    expect(repoNode).toBeTruthy();
    expect(repoNode.identity).toBe(repoIdentity);
    expect(repoNode.file).toBe(null);

    const entityNode = result.nodes.find(n => n.type === 'ENTITY');
    expect(entityNode).toBeTruthy();
    expect(entityNode.className).toBe('dev.trace.demo.entity.UserEntity');

    const tableNode = result.nodes.find(n => n.type === 'TABLE');
    expect(tableNode).toBeTruthy();
    expect(tableNode.tableName).toBe('users');
    expect(tableNode.schema).toBe('public');
  });

  test('Evidence model resolver integration - stopped before persistence (NO_REPOSITORY_EVIDENCE)', () => {
    const traceId = 'a'.repeat(64);
    const buildId = 'b'.repeat(64);
    const manifestSha256 = 'c'.repeat(64);
    const javaIndexSha256 = 'd'.repeat(64);
    const repoIdentity = 'dev.trace.demo.repository.UserRepository#findById(java.lang.Long)';

    const frontendManifest = {
      version: 1,
      buildId,
      git: { commitHash: '0'.repeat(40), isClean: true, evidenceLevel: 'CONFIRMED' },
      provenance: { version: 1, javaIndexSha256 },
      mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'hash' }],
      edges: [
        { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'exp1', name: 'user.username' } },
        { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'exp1' }, to: { id: 'id1' } },
        { type: 'LEXICAL_BINDING', from: { id: 'id1' }, to: { id: 'b1' } },
        { type: 'VARIABLE_TO_CALL', from: { id: 'b1' }, to: { id: 'c1' } },
        { type: 'CALL_TO_DECLARATION', from: { id: 'c1' }, to: { id: 'd1', name: 'hook' } },
        { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'd1' }, to: { id: '0'.repeat(64) } },
        { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: '0'.repeat(64) }, to: { name: 'GET /api' } }
      ]
    };
    const frontendRuntimeEvidence = [{ callSiteId: '0'.repeat(64), method: 'GET', pathname: '/api' }];
    const backendRuntimeEvidence = {
      git: { commitHash: '0'.repeat(40), isClean: true },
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
      git: { commitHash: '0'.repeat(40), isClean: true },
      records: [
        {
          canonicalIdentity: 'Controller#handler()',
          relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: '0'.repeat(64),
          callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
        },
        {
          canonicalIdentity: 'Service#method()',
          relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
          callsites: [{ targetCanonicalIdentity: repoIdentity }]
        },
        {
          className: 'dev.trace.demo.repository.UserRepository',
          canonicalIdentity: repoIdentity,
          inheritedSynthetic: true,
          entityClass: 'dev.trace.demo.entity.UserEntity',
          tableName: 'users'
        }
      ]
    };

    const result = resolveTrace({
      selectedTraceId: traceId,
      frontendManifest,
      frontendRuntimeIdentity: {
        version: 1,
        buildId,
        git: frontendManifest.git,
        manifestSha256
      },
      frontendRuntimeEvidence,
      backendRuntimeEvidence,
      javaIndex,
      artifactIntegrity: { manifestSha256, javaIndexSha256 }
    });

    expect(result.level).toBe('TRACE_STOPPED');
    expect(result.stopReason).toBe('NO_REPOSITORY_EVIDENCE');
    expect(result.nodes.some(n => n.type === 'REPOSITORY')).toBeFalsy();
    expect(result.nodes.some(n => n.type === 'TABLE')).toBeFalsy();
  });

  test('Evidence model resolver integration - stopped before table (UNRESOLVED_TABLE_MAPPING)', () => {
    const traceId = 'a'.repeat(64);
    const buildId = 'b'.repeat(64);
    const manifestSha256 = 'c'.repeat(64);
    const javaIndexSha256 = 'd'.repeat(64);
    const repoIdentity = 'dev.trace.demo.repository.UserRepository#findById(java.lang.Long)';

    const frontendManifest = {
      version: 1,
      buildId,
      git: { commitHash: '0'.repeat(40), isClean: true, evidenceLevel: 'CONFIRMED' },
      provenance: { version: 1, javaIndexSha256 },
      mappings: [{ traceId, file: 'test.tsx', line: 1, column: 1, fileSha256: 'hash' }],
      edges: [
        { type: 'JSX_TO_EXPRESSION', from: { traceId }, to: { id: 'exp1', name: 'user.username' } },
        { type: 'EXPRESSION_TO_IDENTIFIER', from: { id: 'exp1' }, to: { id: 'id1' } },
        { type: 'LEXICAL_BINDING', from: { id: 'id1' }, to: { id: 'b1' } },
        { type: 'VARIABLE_TO_CALL', from: { id: 'b1' }, to: { id: 'c1' } },
        { type: 'CALL_TO_DECLARATION', from: { id: 'c1' }, to: { id: 'd1', name: 'hook' } },
        { type: 'FUNCTION_CONTAINS_HTTP_CALL', from: { id: 'd1' }, to: { id: '0'.repeat(64) } },
        { type: 'HTTP_CALL_TARGETS_ENDPOINT', from: { id: '0'.repeat(64) }, to: { name: 'GET /api' } }
      ]
    };
    const frontendRuntimeEvidence = [{ callSiteId: '0'.repeat(64), method: 'GET', pathname: '/api' }];
    const backendRuntimeEvidence = {
      git: { commitHash: '0'.repeat(40), isClean: true },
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
      git: { commitHash: '0'.repeat(40), isClean: true },
      records: [
        {
          canonicalIdentity: 'Controller#handler()',
          relativeFile: 'Controller.java', line: 1, column: 1, fileSha256: '0'.repeat(64),
          callsites: [{ targetCanonicalIdentity: 'Service#method()' }]
        },
        {
          canonicalIdentity: 'Service#method()',
          relativeFile: 'Service.java', line: 1, column: 1, fileSha256: 'h2',
          callsites: [{ targetCanonicalIdentity: repoIdentity }]
        },
        {
          className: 'dev.trace.demo.repository.UserRepository',
          canonicalIdentity: repoIdentity,
          inheritedSynthetic: true,
          entityClass: 'dev.trace.demo.entity.UserEntity',
          tableName: null // Missing explicit table mapping
        }
      ]
    };

    const result = resolveTrace({
      selectedTraceId: traceId,
      frontendManifest,
      frontendRuntimeIdentity: {
        version: 1,
        buildId,
        git: frontendManifest.git,
        manifestSha256
      },
      frontendRuntimeEvidence,
      backendRuntimeEvidence,
      javaIndex,
      artifactIntegrity: { manifestSha256, javaIndexSha256 }
    });

    expect(result.level).toBe('TRACE_STOPPED');
    expect(result.stopReason).toBe('UNRESOLVED_TABLE_MAPPING');
    expect(result.nodes.some(n => n.type === 'REPOSITORY')).toBeTruthy();
    expect(result.nodes.some(n => n.type === 'ENTITY')).toBeTruthy();
    expect(result.nodes.some(n => n.type === 'TABLE')).toBeFalsy();
  });
});
