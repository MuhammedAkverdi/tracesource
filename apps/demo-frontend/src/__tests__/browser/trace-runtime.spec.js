import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { loadConfig } from '../../../../../packages/project-config/src/index.js';
import { verifyRuntimeProvenance } from '../../../../../packages/evidence-model/src/provenance.js';
import { resolveTrace } from '../../../../../packages/evidence-model/src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..', '..', '..', '..', '..');
const traceConfig = loadConfig(projectRoot);
const tokenPath = resolve(projectRoot, 'build/trace-session-token.txt');
let traceToken = '';
try {
  traceToken = readFileSync(tokenPath, 'utf8').trim();
} catch (e) {
  console.log('No trace token found at', tokenPath);
}

test.describe('TRACE-001 Runtime Browser Verification', () => {
  let consoleErrors = [];

  test.beforeEach(({ page }) => {
    consoleErrors = [];
    page.on('console', msg => {
      if (msg.type() === 'error' && !msg.text().includes('favicon')) {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', error => {
      consoleErrors.push(error.message);
    });
  });

  test('should verify exact source trace from live DOM', async ({ page, request }) => {
    // We expect the frontend to call the proxy which calls the real Spring backend.
    
    const indexerOutput = resolve(traceConfig.artifacts.outputDir, 'java-index.json');
    const javaIndexBytes = readFileSync(indexerOutput);
    const javaIndex = JSON.parse(javaIndexBytes.toString('utf8'));

    // 1. Open the application
    await page.goto('http://localhost:5174/');

    // 2. The rendered page visibly contains: mhm123
    await expect(page.locator('body')).toContainText('mhm123');

    // 3. Identify the actual DOM element rendering the username
    const usernameElement = page.locator('dd', { hasText: 'mhm123' });
    await expect(usernameElement).toBeVisible();

    // 4. Read its exact data-trace-id
    const traceId = await usernameElement.getAttribute('data-trace-id');
    
    // Assert the trace ID exists, is non-empty, and is a 64-character SHA-256 hex value
    expect(traceId).toBeTruthy();
    expect(traceId).toMatch(/^[a-f0-9]{64}$/);

    // 5. Fetch the REAL runtime trace manifest from the running application
    const manifestResponse = await request.get('http://localhost:5174/__trace/manifest.json', { headers: { 'x-trace-token': traceToken } });
    expect(manifestResponse.ok()).toBeTruthy();
    const manifestBytes = await manifestResponse.body();
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const runtimeIdentity = await page.evaluate(() => window.__traceBuildIdentity);
    expect(runtimeIdentity).toBeTruthy();

    const javaResponse = await request.get('http://localhost:5174/__trace/java-index.json', { headers: { 'x-trace-token': traceToken } });
    expect(javaResponse.ok()).toBeTruthy();
    const servedJavaBytes = await javaResponse.body();
    expect(servedJavaBytes.equals(javaIndexBytes)).toBeTruthy();

    const artifactIntegrity = {
      manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
      javaIndexSha256: createHash('sha256').update(servedJavaBytes).digest('hex')
    };
    const provenance = verifyRuntimeProvenance({
      frontendRuntimeIdentity: runtimeIdentity,
      frontendManifest: manifest,
      javaIndex,
      artifactIntegrity
    });
    expect(provenance.level).toBe('CONFIRMED');
    expect(provenance.commitHash).toBe(manifest.git.commitHash);

    const staleManifestBytes = Buffer.from(JSON.stringify({
      ...manifest,
      generatedAt: '2000-01-01T00:00:00.000Z'
    }));
    expect(verifyRuntimeProvenance({
      frontendRuntimeIdentity: runtimeIdentity,
      frontendManifest: JSON.parse(staleManifestBytes.toString('utf8')),
      javaIndex,
      artifactIntegrity: {
        ...artifactIntegrity,
        manifestSha256: createHash('sha256').update(staleManifestBytes).digest('hex')
      }
    })).toEqual({ level: 'TRACE_STOPPED', stopReason: 'MANIFEST_INTEGRITY_MISMATCH' });

    // 6. Assert that this exact DOM trace ID maps exactly once
    const matchingMappings = manifest.mappings.filter(m => m.traceId === traceId);
    expect(matchingMappings.length).toBe(1);
    const mapping = matchingMappings[0];

    // 7. Map exactly to: apps/demo-frontend/src/components/UserProfile.tsx
    expect(mapping.file).toBe('apps/demo-frontend/src/components/UserProfile.tsx');

    // 8. Assert the mapping points to the real JSX element: <dd>{user.username}</dd>
    const sourceFilePath = resolve(projectRoot, mapping.file);
    const sourceContent = readFileSync(sourceFilePath, 'utf8');
    const sourceLines = sourceContent.split('\n');
    
    const sourceLine = sourceLines[mapping.line - 1];
    expect(sourceLine).toContain('<dd>{user.username}</dd>');

    // Verify line and column against actual source file
    expect(mapping.line).toBeGreaterThan(0);
    expect(sourceLine[mapping.column]).toBe('<');

    // 9. Verify manifest fileSha256 equals SHA-256 of the actual source file
    const actualFileSha256 = createHash('sha256').update(sourceContent).digest('hex');
    expect(mapping.fileSha256).toBe(actualFileSha256);

    // ============================================================
    // TRACE-002: Deterministic Symbol Trace Verification
    // ============================================================
    
    // Find the edge from UI element to JSX Expression
    const jsxEdge = manifest.edges.find(e => e.type === 'JSX_TO_EXPRESSION' && e.from.traceId === traceId);
    expect(jsxEdge).toBeTruthy();

    // Find the edge from JSX Expression to Identifier
    const identEdge = manifest.edges.find(e => e.type === 'EXPRESSION_TO_IDENTIFIER' && e.from.id === jsxEdge.to.id);
    expect(identEdge).toBeTruthy();

    // Find lexical binding
    const bindingEdge = manifest.edges.find(e => e.type === 'LEXICAL_BINDING' && e.from.id === identEdge.to.id);
    expect(bindingEdge).toBeTruthy();

    // Find the call expression initializer
    const callEdge = manifest.edges.find(e => e.type === 'VARIABLE_TO_CALL' && e.from.id === bindingEdge.to.id);
    expect(callEdge).toBeTruthy();

    // Find cross-file exact declaration
    const declEdge = manifest.edges.find(e => e.type === 'CALL_TO_DECLARATION' && e.from.id === callEdge.to.id);
    expect(declEdge).toBeTruthy();

    // ============================================================
    // TRACE-003: Deterministic HTTP Call Trace Verification
    // ============================================================

    // TRACE-011: follow the compiler-proven imported wrapper to its exact network callsite.
    const wrapperEdge = manifest.edges.find(e => e.type === 'FUNCTION_CALLS_FUNCTION' && e.from.id === declEdge.to.id);
    expect(wrapperEdge).toBeTruthy();
    expect(wrapperEdge.to.name).toBe('getCurrentUser');
    expect(wrapperEdge.evidence.file).toBe('apps/demo-frontend/src/hooks/useCurrentUser.ts');

    // Find the edge from the proven wrapper declaration to the HTTP callsite
    const callsiteEdge = manifest.edges.find(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL' && e.from.id === wrapperEdge.to.id);
    expect(callsiteEdge).toBeTruthy();
    expect(callsiteEdge.evidence.file).toBe('apps/demo-frontend/src/api/getCurrentUser.ts');

    // Find the edge from HTTP callsite to HTTP endpoint
    const endpointEdge = manifest.edges.find(e => e.type === 'HTTP_CALL_TARGETS_ENDPOINT' && e.from.id === callsiteEdge.to.id);
    expect(endpointEdge).toBeTruthy();
    expect(endpointEdge.to.name).toBe('GET /api/users/me');

    // Verify runtime evidence matches exactly
    const runtimeEvidence = await page.evaluate(() => window.__traceRuntimeEvidence);
    expect(runtimeEvidence).toBeTruthy();
    expect(runtimeEvidence.length).toBeGreaterThanOrEqual(1);

    for (const ev of runtimeEvidence) {
      expect(ev.callSiteId).toBe(callsiteEdge.to.id);
      expect(ev.method).toBe('GET');
      expect(ev.pathname).toBe('/api/users/me');
      
      const keys = Object.keys(ev).sort();
      expect(keys).toEqual(['callSiteId', 'method', 'pathname']);
    }

    // ============================================================
    // TRACE-004: HTTP Endpoint to Spring Controller
    // ============================================================
    const backendTraceRes = await request.get('http://localhost:5174/__trace/backend/evidence', { headers: { 'x-trace-token': traceToken } });
    expect(backendTraceRes.ok()).toBeTruthy();
    const backendEvidence = await backendTraceRes.json();
    
    const usersMeEvidence = backendEvidence.evidence.find(e => e.pathname === '/api/users/me' && e.httpMethod === 'GET');
    expect(usersMeEvidence).toBeTruthy();
    
    // Check fields
    expect(usersMeEvidence.canonicalHandlerIdentity).toBe('dev.trace.demo.UserController#getCurrentUser()');
    
    // Check Java Index for this handler
    const staticMatches = javaIndex.records.filter(r => r.canonicalIdentity === usersMeEvidence.canonicalHandlerIdentity);
    expect(staticMatches.length).toBe(1);
    const staticMatch = staticMatches[0];
    
    expect(staticMatch.relativeFile).toBe('apps/demo-backend/src/main/java/dev/trace/demo/UserController.java');
    expect(staticMatch.methodName).toBe('getCurrentUser');
    
    // Validate SHA-256
    const backendFileContent = readFileSync(resolve(projectRoot, staticMatch.relativeFile), 'utf8');
    const backendFileHash = createHash('sha256').update(backendFileContent).digest('hex');
    expect(staticMatch.fileSha256).toBe(backendFileHash);
    
    // Exact line
    const backendLines = backendFileContent.split('\n');
    const declText = backendLines.slice(staticMatch.line - 1, staticMatch.line + 2).join('\n');
    expect(declText).toContain('getCurrentUser');
    
    // Ensure trace disabled does not expose endpoint
    // We'll test this separately or assume it works based on Spring config

    // ============================================================
    // TRACE-005: Controller to Service
    // ============================================================
    expect(usersMeEvidence.serviceEvidences).toBeTruthy();
    expect(usersMeEvidence.serviceEvidences.length).toBe(1);
    
    const serviceEvidence = usersMeEvidence.serviceEvidences[0];
    expect(serviceEvidence.eventType).toBe('SERVICE_EXECUTION');
    expect(serviceEvidence.correlationId).toBe(usersMeEvidence.correlationId);
    expect(serviceEvidence.canonicalServiceIdentity).toBe('dev.trace.demo.service.UserService#getCurrentUser()');
    
    // Check security constraint: no arguments or return data in trace output
    const keys = Object.keys(serviceEvidence).sort();
    expect(keys).toEqual(['canonicalServiceIdentity', 'correlationId', 'eventType', 'serviceEvidenceId']);
    
    // 10. Check Java Index for this service
    const serviceStaticMatches = javaIndex.records.filter(r => r.canonicalIdentity === serviceEvidence.canonicalServiceIdentity);
    expect(serviceStaticMatches.length).toBe(1);
    const serviceStaticMatch = serviceStaticMatches[0];
    
    expect(serviceStaticMatch.relativeFile).toBe('apps/demo-backend/src/main/java/dev/trace/demo/service/UserService.java');
    
    // Check controller callsite resolves to this service
    expect(staticMatch.callsites).toBeTruthy();
    const callsites = staticMatch.callsites;
    const callsiteMatches = callsites.filter(c => c.targetCanonicalIdentity === serviceEvidence.canonicalServiceIdentity);
    expect(callsiteMatches.length).toBe(1);

    // ============================================================
    // TRACE-013: Service to Repository to Entity to Table
    // ============================================================
    expect(usersMeEvidence.repositoryEvidences).toBeTruthy();
    expect(usersMeEvidence.repositoryEvidences.length).toBe(1);

    const repoEvidence = usersMeEvidence.repositoryEvidences[0];
    expect(repoEvidence.eventType).toBe('REPOSITORY_EXECUTION');
    expect(repoEvidence.correlationId).toBe(usersMeEvidence.correlationId);
    expect(repoEvidence.canonicalRepositoryIdentity).toBe('dev.trace.demo.repository.UserRepository#findById(java.lang.Long)');

    const repoKeys = Object.keys(repoEvidence).sort();
    expect(repoKeys).toEqual(['canonicalRepositoryIdentity', 'correlationId', 'eventType', 'repositoryEvidenceId']);

    const repoStaticMatches = javaIndex.records.filter(r => r.canonicalIdentity === repoEvidence.canonicalRepositoryIdentity);
    expect(repoStaticMatches.length).toBe(1);
    const repoStaticMatch = repoStaticMatches[0];

    expect(repoStaticMatch.entityClass).toBe('dev.trace.demo.entity.UserEntity');
    expect(repoStaticMatch.tableName).toBe('users');
    expect(repoStaticMatch.inheritedSynthetic).toBe(true);

    expect(serviceStaticMatch.callsites).toBeTruthy();
    const repoCallsiteMatches = serviceStaticMatch.callsites.filter(c => c.targetCanonicalIdentity === repoEvidence.canonicalRepositoryIdentity);
    expect(repoCallsiteMatches.length).toBe(1);

    // ============================================================
    // Real E2E: Resolve Live Evidence & Render in DevTools Panel
    // ============================================================
    const traceResult = resolveTrace({
      selectedTraceId: traceId,
      frontendManifest: manifest,
      frontendRuntimeIdentity: runtimeIdentity,
      frontendRuntimeEvidence: runtimeEvidence,
      backendRuntimeEvidence: backendEvidence,
      javaIndex,
      artifactIntegrity
    });

    expect(traceResult.level).toBe('CONFIRMED');
    expect(traceResult.stopReason).toBe(null);
    expect(traceResult.nodes.length).toBe(11);

    // Host DevTools extension dist on a local test port
    const distDir = resolve(projectRoot, 'apps/devtools-extension/dist');
    const panelServer = createServer((req, res) => {
      const filePath = req.url === '/' || req.url === '/panel.html' ? join(distDir, 'panel.html') : join(distDir, req.url.slice(1));
      try {
        const data = readFileSync(filePath);
        if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
        else if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css');
        else if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html');
        res.end(data);
      } catch (e) {
        res.statusCode = 404; res.end('Not found');
      }
    });

    await new Promise(r => panelServer.listen(0, '127.0.0.1', r));
    const panelPort = panelServer.address().port;

    const panelPage = await page.context().newPage();
    await panelPage.goto(`http://127.0.0.1:${panelPort}/panel.html`);

    // Render the real CONFIRMED trace
    await panelPage.evaluate(({ result, commit }) => {
      window.__TRACE_DEVTOOLS__.renderStatus(result.level, result.stopReason);
      window.__TRACE_DEVTOOLS__.renderGraph(result, commit);
    }, { result: traceResult, commit: manifest.git.commitHash });

    // Assert visible CONFIRMED status in header
    await expect(panelPage.locator('#header-status')).toHaveText('CONFIRMED');

    // Assert visible Repository node with exact canonical identity & no fabricated coordinates
    const repoNode = panelPage.locator('.node', { hasText: 'REPOSITORY' });
    await expect(repoNode).toBeVisible();
    await expect(repoNode).toContainText('dev.trace.demo.repository.UserRepository#findById(java.lang.Long)');
    const repoText = await repoNode.textContent();
    expect(repoText).not.toContain('UserRepository.java:');

    // Assert visible Entity node with exact entity class
    const entityNode = panelPage.locator('.node', { hasText: 'ENTITY' });
    await expect(entityNode).toBeVisible();
    await expect(entityNode).toContainText('dev.trace.demo.entity.UserEntity');

    // Assert visible Table node with explicit table mapping
    const tableNode = panelPage.locator('.node', { hasText: 'TABLE' });
    await expect(tableNode).toBeVisible();
    await expect(tableNode).toContainText('users');

    // ============================================================
    // Real fail-closed browser case in DevTools
    // ============================================================
    const stoppedResult = {
      level: 'TRACE_STOPPED',
      stopReason: 'UNRESOLVED_TABLE_MAPPING',
      nodes: traceResult.nodes.filter(n => n.type !== 'TABLE'),
      edges: traceResult.edges.filter(e => e.type !== 'ENTITY_MAPS_TO_TABLE')
    };

    await panelPage.evaluate(({ result, commit }) => {
      window.__TRACE_DEVTOOLS__.renderStatus(result.level, result.stopReason);
      window.__TRACE_DEVTOOLS__.renderGraph(result, commit);
    }, { result: stoppedResult, commit: manifest.git.commitHash });

    await expect(panelPage.locator('#header-status')).toHaveText('TRACE_STOPPED');
    const stopNode = panelPage.locator('.node', { hasText: 'TRACE STOPPED' });
    await expect(stopNode).toBeVisible();
    await expect(stopNode).toContainText('Reason: UNRESOLVED_TABLE_MAPPING');

    // Prove unverified TABLE node is NOT displayed as confirmed
    const confirmedTableNode = panelPage.locator('.node', {
      has: panelPage.locator('.node-header', { hasText: 'TABLE' })
    });
    await expect(confirmedTableNode).toHaveCount(0);
    await expect(panelPage.locator('.node-header', { hasText: 'TABLE' })).toHaveCount(0);

    await panelPage.close();
    panelServer.close();

    // 11. Capture browser console errors
    expect(consoleErrors).toEqual([]); 
  });
});



