import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildProjectTopology,
  discoverProjectTopology,
  verifyProjectTopology,
  PROJECT_TOPOLOGY_ERROR_CODES,
  ProjectTopologyError,
  discoverMavenBuildGraph,
  discoverFrontendWorkspace
} from '../../packages/project-config/src/index.js';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function write(root, relativePath, content) {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

function initializeCleanRepository(root) {
  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'TRACE Test']);
  git(root, ['config', 'user.email', 'trace-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  assert.equal(git(root, ['status', '--porcelain', '--untracked-files=all']), '');
}

function createEnterpriseFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trace-019a-topology-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // trace.config.json
  write(root, 'trace.config.json', JSON.stringify({
    version: '1.0.0',
    frontend: { root: 'frontend', strategy: 'vite' },
    backend: { root: 'backend', strategy: 'maven' },
    artifacts: { outputDir: 'deploy/artifacts' }
  }, null, 2));

  // Backend Maven reactor
  write(root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.enterprise</groupId>
  <artifactId>enterprise-reactor</artifactId>
  <version>1.0.0</version>
  <packaging>pom</packaging>
  <modules>
    <module>api-module</module>
    <module>service-module</module>
  </modules>
</project>`);

  write(root, 'backend/api-module/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.enterprise</groupId>
  <artifactId>api-module</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
</project>`);
  write(root, 'backend/api-module/src/main/java/org/example/enterprise/api/Api.java', 'package org.example.enterprise.api; public class Api {}');

  write(root, 'backend/service-module/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.enterprise</groupId>
  <artifactId>service-module</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
  <dependencies>
    <dependency>
      <groupId>org.example.enterprise</groupId>
      <artifactId>api-module</artifactId>
      <version>1.0.0</version>
    </dependency>
  </dependencies>
</project>`);
  write(root, 'backend/service-module/src/main/java/org/example/enterprise/service/Service.java', 'package org.example.enterprise.service; public class Service {}');

  // Frontend workspace
  write(root, 'frontend/package.json', JSON.stringify({
    name: 'enterprise-frontend',
    version: '1.0.0',
    private: true,
    workspaces: ['packages/*']
  }, null, 2));

  write(root, 'frontend/packages/shared-ui/package.json', JSON.stringify({
    name: '@shared/ui',
    version: '1.2.0',
    main: 'src/index.ts'
  }, null, 2));
  write(root, 'frontend/packages/shared-ui/src/index.ts', 'export const Button = "btn";');

  write(root, 'frontend/packages/features-payments/package.json', JSON.stringify({
    name: '@features/payments',
    version: '1.0.0',
    main: 'src/index.ts',
    dependencies: {
      '@shared/ui': '^1.2.0'
    }
  }, null, 2));
  write(root, 'frontend/packages/features-payments/src/index.ts', 'import { Button } from "@shared/ui";');

  initializeCleanRepository(root);
  return root;
}

test('TRACE-019A Enterprise Project Topology Manifest', async t => {

  await t.test('1. Valid combined frontend + backend enterprise monorepo topology generation', async () => {
    const root = createEnterpriseFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const mavenBuildGraph = discoverMavenBuildGraph({
      repositoryRoot: root,
      reactorRoot: join(root, 'backend')
    });
    const frontendWorkspace = discoverFrontendWorkspace({
      repositoryRoot: root,
      workspaceRoot: join(root, 'frontend')
    });

    const topology = buildProjectTopology({
      repositoryRoot: root,
      buildGraph: mavenBuildGraph,
      frontendWorkspace,
      reactorRoot: 'backend',
      workspaceRoot: 'frontend'
    });

    assert.equal(topology.schemaVersion, '1.0.0');
    assert.equal(topology.strategy, 'enterprise-project-topology');
    assert.equal(topology.git.commitHash, head);
    assert.equal(topology.git.isClean, true);
    assert.equal(topology.sources.buildGraphSha256, mavenBuildGraph.graphSha256);
    assert.equal(topology.sources.workspaceSha256, frontendWorkspace.workspaceSha256);
    assert.ok(topology.topologySha256 && /^[a-f0-9]{64}$/u.test(topology.topologySha256));

    // Check nodes
    const nodeKinds = topology.nodes.map(n => n.kind);
    assert.ok(nodeKinds.includes('repository'));
    assert.ok(nodeKinds.includes('backend_reactor'));
    assert.ok(nodeKinds.includes('maven_module'));
    assert.ok(nodeKinds.includes('frontend_workspace'));
    assert.ok(nodeKinds.includes('frontend_package'));

    const repoNode = topology.nodes.find(n => n.kind === 'repository');
    assert.equal(repoNode.nodeId, 'repo');
    assert.equal(repoNode.relativeRoot, '.');

    const reactorNode = topology.nodes.find(n => n.kind === 'backend_reactor');
    assert.equal(reactorNode.nodeId, 'backend:reactor');
    assert.equal(reactorNode.relativeRoot, 'backend');

    const workspaceNode = topology.nodes.find(n => n.kind === 'frontend_workspace');
    assert.equal(workspaceNode.nodeId, 'frontend:workspace');
    assert.equal(workspaceNode.relativeRoot, 'frontend');

    // Modules
    const moduleNodes = topology.nodes.filter(n => n.kind === 'maven_module');
    assert.equal(moduleNodes.length, 2);
    for (const mod of moduleNodes) {
      assert.ok(mod.nodeId.startsWith('maven-module:'));
      assert.ok(mod.relativeRoot.startsWith('backend/'));
      assert.ok(mod.sourceRoot.startsWith('backend/'));
      assert.ok(mod.coordinates.groupId);
      assert.ok(mod.coordinates.artifactId);
      assert.ok(mod.coordinates.version);
      assert.ok(mod.evidence.pomPath);
      assert.ok(mod.evidence.fileSha256);
    }

    // Packages
    const packageNodes = topology.nodes.filter(n => n.kind === 'frontend_package');
    assert.equal(packageNodes.length, 2);
    for (const pkg of packageNodes) {
      assert.ok(pkg.nodeId.startsWith('frontend-package:'));
      assert.ok(pkg.relativeRoot.startsWith('frontend/'));
      assert.ok(pkg.sourceRoot.startsWith('frontend/'));
      assert.ok(pkg.name);
      assert.ok(pkg.version);
      assert.ok(pkg.evidence.packageJsonPath);
      assert.ok(pkg.evidence.fileSha256);
    }

    // Check edges
    const containsEdges = topology.edges.filter(e => e.type === 'contains');
    assert.ok(containsEdges.some(e => e.fromNodeId === 'repo' && e.toNodeId === 'backend:reactor'));
    assert.ok(containsEdges.some(e => e.fromNodeId === 'repo' && e.toNodeId === 'frontend:workspace'));
    for (const mod of moduleNodes) {
      assert.ok(containsEdges.some(e => e.fromNodeId === 'backend:reactor' && e.toNodeId === mod.nodeId));
    }
    for (const pkg of packageNodes) {
      assert.ok(containsEdges.some(e => e.fromNodeId === 'frontend:workspace' && e.toNodeId === pkg.nodeId));
    }

    const dependsOnEdges = topology.edges.filter(e => e.type === 'depends_on');
    // Backend dependency: service-module -> api-module
    const serviceMod = moduleNodes.find(m => m.coordinates.artifactId === 'service-module');
    const apiMod = moduleNodes.find(m => m.coordinates.artifactId === 'api-module');
    assert.ok(dependsOnEdges.some(e => e.fromNodeId === serviceMod.nodeId && e.toNodeId === apiMod.nodeId));

    // Frontend dependency: @features/payments -> @shared/ui
    const paymentsPkg = packageNodes.find(p => p.name === '@features/payments');
    const uiPkg = packageNodes.find(p => p.name === '@shared/ui');
    assert.ok(dependsOnEdges.some(e => e.fromNodeId === paymentsPkg.nodeId && e.toNodeId === uiPkg.nodeId));

    // Zero cross-stack edges
    for (const edge of topology.edges) {
      const from = topology.nodes.find(n => n.nodeId === edge.fromNodeId);
      const to = topology.nodes.find(n => n.nodeId === edge.toNodeId);
      if (from.kind === 'frontend_package') {
        assert.notEqual(to.kind, 'maven_module');
      }
      if (from.kind === 'maven_module') {
        assert.notEqual(to.kind, 'frontend_package');
      }
    }

    // Verify topology pass
    const verified = verifyProjectTopology(topology, {
      expectedHead: head,
      expectedBuildGraphHash: mavenBuildGraph.graphSha256,
      expectedWorkspaceHash: frontendWorkspace.workspaceSha256
    });
    assert.equal(verified, true);
  });

  await t.test('2. Deterministic repeated generation produces byte-identical manifest and hash', async () => {
    const root = createEnterpriseFixture(t);

    const mavenBuildGraph = discoverMavenBuildGraph({
      repositoryRoot: root,
      reactorRoot: join(root, 'backend')
    });
    const frontendWorkspace = discoverFrontendWorkspace({
      repositoryRoot: root,
      workspaceRoot: join(root, 'frontend')
    });

    const run1 = buildProjectTopology({
      repositoryRoot: root,
      buildGraph: mavenBuildGraph,
      frontendWorkspace,
      reactorRoot: 'backend',
      workspaceRoot: 'frontend'
    });

    const run2 = buildProjectTopology({
      repositoryRoot: root,
      workspaceRoot: 'frontend',
      reactorRoot: 'backend',
      frontendWorkspace,
      buildGraph: mavenBuildGraph
    });

    const run3 = discoverProjectTopology({
      repositoryRoot: root
    });

    assert.equal(run1.topologySha256, run2.topologySha256);
    assert.equal(run1.topologySha256, run3.topologySha256);
    assert.equal(canonicalJson(run1), canonicalJson(run2));
    assert.equal(canonicalJson(run1), canonicalJson(run3));
    assert.equal(JSON.stringify(run1), JSON.stringify(run2));
    assert.equal(JSON.stringify(run1), JSON.stringify(run3));
  });

  await t.test('3. Backend-only repository compatibility', async () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-019a-backend-only-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.backend</groupId>
  <artifactId>backend-reactor</artifactId>
  <version>1.0.0</version>
  <packaging>pom</packaging>
  <modules>
    <module>core</module>
  </modules>
</project>`);
    write(root, 'core/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.backend</groupId>
  <artifactId>core</artifactId>
  <version>1.0.0</version>
</project>`);
    write(root, 'core/src/main/java/Core.java', 'public class Core {}');
    initializeCleanRepository(root);

    const mavenBuildGraph = discoverMavenBuildGraph({
      repositoryRoot: root,
      reactorRoot: root
    });

    const topology = buildProjectTopology({
      repositoryRoot: root,
      buildGraph: mavenBuildGraph
    });

    assert.equal(topology.sources.buildGraphSha256, mavenBuildGraph.graphSha256);
    assert.equal(topology.sources.workspaceSha256, null);
    assert.ok(topology.nodes.some(n => n.kind === 'backend_reactor'));
    assert.ok(topology.nodes.some(n => n.kind === 'maven_module'));
    assert.equal(topology.nodes.some(n => n.kind === 'frontend_workspace'), false);
    assert.equal(verifyProjectTopology(topology), true);
  });

  await t.test('4. Frontend single-project compatibility', async () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-019a-frontend-single-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'single-app',
      version: '1.0.0',
      main: 'src/index.js'
    }, null, 2));
    write(root, 'src/index.js', 'console.log("single");');
    initializeCleanRepository(root);

    const frontendWorkspace = discoverFrontendWorkspace({
      repositoryRoot: root,
      workspaceRoot: root
    });

    const topology = buildProjectTopology({
      repositoryRoot: root,
      frontendWorkspace
    });

    assert.equal(topology.sources.buildGraphSha256, null);
    assert.equal(topology.sources.workspaceSha256, frontendWorkspace.workspaceSha256);
    assert.ok(topology.nodes.some(n => n.kind === 'frontend_workspace'));
    assert.ok(topology.nodes.some(n => n.kind === 'frontend_package'));
    assert.equal(topology.nodes.some(n => n.kind === 'backend_reactor'), false);
    assert.equal(verifyProjectTopology(topology), true);
  });

  await t.test('5. Rejects duplicate topology node identity', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(topology));
    // Duplicate the first node with same nodeId
    tampered.nodes.push(JSON.parse(JSON.stringify(tampered.nodes[0])));
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID
    );

    // Sorted duplicate
    tampered.nodes.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.NODE_DUPLICATE
    );
  });

  await t.test('6. Rejects dangling edge referencing non-existent node', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(topology));
    const badEdge = {
      edgeId: 'topology-edge:' + sha256('dangling'),
      type: 'contains',
      fromNodeId: 'repo',
      toNodeId: 'non-existent-node-id',
      evidence: { source: 'fake' }
    };
    badEdge.edgeId = 'topology-edge:' + sha256(canonicalJson({
      type: badEdge.type,
      fromNodeId: badEdge.fromNodeId,
      toNodeId: badEdge.toNodeId,
      evidence: badEdge.evidence
    }));
    tampered.edges.push(badEdge);
    tampered.edges.sort((a, b) => a.edgeId.localeCompare(b.edgeId));
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DANGLING
    );
  });

  await t.test('7. Rejects duplicate / conflicting edge', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(topology));
    // Push duplicate edge
    tampered.edges.push(JSON.parse(JSON.stringify(tampered.edges[0])));
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && (
        err.code === PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DUPLICATE || err.code === PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID
      )
    );

    // Conflicting edge between same nodes with different evidence
    const baseEdge = tampered.edges[0];
    const conflicting = {
      type: baseEdge.type,
      fromNodeId: baseEdge.fromNodeId,
      toNodeId: baseEdge.toNodeId,
      evidence: { different: 'conflicting-evidence' }
    };
    conflicting.edgeId = 'topology-edge:' + sha256(canonicalJson({
      type: conflicting.type,
      fromNodeId: conflicting.fromNodeId,
      toNodeId: conflicting.toNodeId,
      evidence: conflicting.evidence
    }));

    const tampered2 = JSON.parse(JSON.stringify(topology));
    tampered2.edges.push(conflicting);
    tampered2.edges.sort((a, b) => a.edgeId.localeCompare(b.edgeId));
    tampered2.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered2.schemaVersion,
      strategy: tampered2.strategy,
      git: tampered2.git,
      sources: tampered2.sources,
      nodes: tampered2.nodes,
      edges: tampered2.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered2),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.EDGE_CONFLICT
    );
  });

  await t.test('8. Rejects tampered topology checksum', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(topology));
    tampered.topologySha256 = 'f'.repeat(64);

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.CHECKSUM_MISMATCH
    );
  });

  await t.test('9. Rejects buildGraph checksum mismatch', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    assert.throws(
      () => verifyProjectTopology(topology, { expectedBuildGraphHash: '0'.repeat(64) }),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.BUILD_GRAPH_MISMATCH
    );
  });

  await t.test('10. Rejects workspace checksum mismatch', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    assert.throws(
      () => verifyProjectTopology(topology, { expectedWorkspaceHash: '0'.repeat(64) }),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.WORKSPACE_MISMATCH
    );
  });

  await t.test('11. Rejects commit mismatch and dirty repository', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    assert.throws(
      () => verifyProjectTopology(topology, { expectedHead: '1234567890123456789012345678901234567890' }),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.COMMIT_MISMATCH
    );

    const dirtyTopology = JSON.parse(JSON.stringify(topology));
    dirtyTopology.git.isClean = false;
    dirtyTopology.topologySha256 = sha256(canonicalJson({
      schemaVersion: dirtyTopology.schemaVersion,
      strategy: dirtyTopology.strategy,
      git: dirtyTopology.git,
      sources: dirtyTopology.sources,
      nodes: dirtyTopology.nodes,
      edges: dirtyTopology.edges
    }));

    assert.throws(
      () => verifyProjectTopology(dirtyTopology),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.REPOSITORY_DIRTY
    );
  });

  await t.test('12. Rejects path traversal and escape', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(topology));
    tampered.nodes[0].relativeRoot = '../escaped';
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.NODE_PATH_ESCAPE
    );
  });

  await t.test('13. Rejects machine-specific absolute path', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(topology));
    tampered.nodes[0].relativeRoot = process.platform === 'win32' ? 'C:\\escaped\\path' : '/var/escaped/path';
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN
    );
  });

  await t.test('14. Rejects unsupported cross-stack frontend <-> backend edges', async () => {
    const root = createEnterpriseFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });

    const packageNode = topology.nodes.find(n => n.kind === 'frontend_package');
    const moduleNode = topology.nodes.find(n => n.kind === 'maven_module');

    const crossStackEdge = {
      type: 'depends_on',
      fromNodeId: packageNode.nodeId,
      toNodeId: moduleNode.nodeId,
      evidence: { speculative: 'name_matching' }
    };
    crossStackEdge.edgeId = 'topology-edge:' + sha256(canonicalJson({
      type: crossStackEdge.type,
      fromNodeId: crossStackEdge.fromNodeId,
      toNodeId: crossStackEdge.toNodeId,
      evidence: crossStackEdge.evidence
    }));

    const tampered = JSON.parse(JSON.stringify(topology));
    tampered.edges.push(crossStackEdge);
    tampered.edges.sort((a, b) => a.edgeId.localeCompare(b.edgeId));
    tampered.topologySha256 = sha256(canonicalJson({
      schemaVersion: tampered.schemaVersion,
      strategy: tampered.strategy,
      git: tampered.git,
      sources: tampered.sources,
      nodes: tampered.nodes,
      edges: tampered.edges
    }));

    assert.throws(
      () => verifyProjectTopology(tampered),
      err => err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.UNSUPPORTED_RELATIONSHIP
    );
  });

  await t.test('15. Unicode paths and Turkish characters supported', async () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-019a-türkçe-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'türkçe-monorepo',
      version: '1.0.0',
      private: true,
      workspaces: ['paketler/*']
    }, null, 2));

    write(root, 'paketler/müşteri-özeti/package.json', JSON.stringify({
      name: '@müşteri/özet',
      version: '1.0.0',
      main: 'kaynak/index.ts'
    }, null, 2));
    write(root, 'paketler/müşteri-özeti/kaynak/index.ts', 'export const özet = "tamam";');

    initializeCleanRepository(root);

    const workspace = discoverFrontendWorkspace({
      repositoryRoot: root,
      workspaceRoot: root
    });

    const topology = buildProjectTopology({
      repositoryRoot: root,
      frontendWorkspace: workspace
    });

    const pkgNode = topology.nodes.find(n => n.kind === 'frontend_package');
    assert.equal(pkgNode.name, '@müşteri/özet');
    assert.equal(pkgNode.relativeRoot, 'paketler/müşteri-özeti');
    assert.equal(verifyProjectTopology(topology), true);
  });

  await t.test('16. High-level discoverProjectTopology from config', async () => {
    const root = createEnterpriseFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const topology = discoverProjectTopology({ repositoryRoot: root });

    assert.equal(topology.schemaVersion, '1.0.0');
    assert.equal(topology.strategy, 'enterprise-project-topology');
    assert.equal(topology.git.commitHash, head);
    assert.ok(topology.sources.buildGraphSha256);
    assert.ok(topology.sources.workspaceSha256);
    assert.ok(topology.nodes.length >= 6);
    assert.ok(topology.edges.length >= 6);
    assert.equal(verifyProjectTopology(topology), true);
  });

});
