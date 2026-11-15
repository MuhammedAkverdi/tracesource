import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  discoverMavenBuildGraph,
  verifyMavenBuildGraph,
  MAVEN_GRAPH_ERROR_CODES,
  MavenBuildGraphError
} from '../../packages/project-config/src/index.js';

const MODULES = Object.freeze([
  { name: 'api-module', java: 'org/example/enterprise/api/EnterpriseApi.java' },
  { name: 'service-module', java: 'org/example/enterprise/service/EnterpriseService.java' },
  { name: 'persistence-module', java: 'org/example/enterprise/persistence/EnterpriseRepository.java' }
]);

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

function rootPom(moduleEntries) {
  return `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.enterprise</groupId>
  <artifactId>enterprise-reactor</artifactId>
  <version>1.0.0</version>
  <packaging>pom</packaging>
  <modules>
${moduleEntries.map(entry => `    <module>${entry}</module>`).join('\n')}
  </modules>
</project>
`;
}

function childPom(artifactId, dependencyArtifactId = null) {
  const dependency = dependencyArtifactId ? `
  <dependencies>
    <dependency>
      <groupId>org.example.enterprise</groupId>
      <artifactId>${dependencyArtifactId}</artifactId>
      <version>1.0.0</version>
    </dependency>
  </dependencies>` : '';
  return `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.enterprise</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>${dependency}
</project>
`;
}

function createPositiveFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trace-017a-maven-positive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'pom.xml', rootPom(MODULES.map(module => module.name)));
  write(root, 'api-module/pom.xml', childPom('api-module'));
  write(root, 'service-module/pom.xml', childPom('service-module', 'api-module'));
  write(root, 'persistence-module/pom.xml', childPom('persistence-module', 'service-module'));
  write(root, 'api-module/src/main/java/org/example/enterprise/api/EnterpriseApi.java',
    'package org.example.enterprise.api; public interface EnterpriseApi { String name(); }\n');
  write(root, 'service-module/src/main/java/org/example/enterprise/service/EnterpriseService.java',
    'package org.example.enterprise.service; public final class EnterpriseService { public String serve() { return "ok"; } }\n');
  write(root, 'persistence-module/src/main/java/org/example/enterprise/persistence/EnterpriseRepository.java',
    'package org.example.enterprise.persistence; public interface EnterpriseRepository { String load(); }\n');
  initializeCleanRepository(root);
  return root;
}

function createRootOnlyFixture(t, name, pom, extra = () => {}) {
  const root = mkdtempSync(join(tmpdir(), `trace-017a-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'pom.xml', pom);
  extra(root);
  initializeCleanRepository(root);
  return root;
}

function moduleId(coordinates, modulePath, sourceRoot) {
  return `maven-module:${sha256(canonicalJson({ coordinates, modulePath, sourceRoot }))}`;
}

function edgeId(fromModuleId, toModuleId, pomPath) {
  return `maven-dependency:${sha256(canonicalJson({ fromModuleId, pomPath, toModuleId }))}`;
}

function expectedModule(root, name) {
  const coordinates = { groupId: 'org.example.enterprise', artifactId: name, version: '1.0.0' };
  const sourceRoot = `${name}/src/main/java`;
  const pomPath = `${name}/pom.xml`;
  const pom = readFileSync(join(root, pomPath), 'utf8');
  return {
    coordinates,
    modulePath: name,
    sourceRoot,
    moduleId: moduleId(coordinates, name, sourceRoot),
    evidence: {
      pomPath,
      line: 4,
      column: 3,
      fileSha256: sha256(pom)
    }
  };
}

function assertGraphHash(graph) {
  const { graphSha256, ...body } = graph;
  assert.equal(graphSha256, sha256(canonicalJson(body)));
}

test('TRACE-017A deterministic Maven multi-module build graph', async t => {
  await t.test('discovers exact modules, internal edges, evidence, and source ownership', () => {
    const firstRoot = createPositiveFixture(t);
    const secondRoot = createPositiveFixture(t);
    const first = discoverMavenBuildGraph({ repositoryRoot: firstRoot, reactorRoot: '.' });
    const repeat = discoverMavenBuildGraph({ repositoryRoot: firstRoot, reactorRoot: '.' });
    const second = discoverMavenBuildGraph({ repositoryRoot: secondRoot, reactorRoot: '.' });

    assert.deepEqual(first, repeat, 'same clean repository must produce byte-stable graph data');
    assertGraphHash(first);
    assertGraphHash(second);
    assert.equal(verifyMavenBuildGraph(first, { expectedHead: first.git.commitHash }), true);

    const expectedModules = MODULES.map(module => expectedModule(firstRoot, module.name))
      .sort((left, right) => left.moduleId.localeCompare(right.moduleId));
    assert.deepEqual(first.modules, expectedModules);
    assert.deepEqual(first.modules.map(module => module.moduleId), [...first.modules.map(module => module.moduleId)].sort());

    const byName = Object.fromEntries(first.modules.map(module => [module.coordinates.artifactId, module]));
    const expectedDependencies = [
      {
        fromModuleId: byName['service-module'].moduleId,
        toModuleId: byName['api-module'].moduleId,
        pomPath: 'service-module/pom.xml'
      },
      {
        fromModuleId: byName['persistence-module'].moduleId,
        toModuleId: byName['service-module'].moduleId,
        pomPath: 'persistence-module/pom.xml'
      }
    ].map(item => {
      const pom = readFileSync(join(firstRoot, item.pomPath), 'utf8');
      return {
        fromModuleId: item.fromModuleId,
        toModuleId: item.toModuleId,
        evidence: { pomPath: item.pomPath, line: 8, column: 5, fileSha256: sha256(pom) },
        edgeId: edgeId(item.fromModuleId, item.toModuleId, item.pomPath)
      };
    }).sort((left, right) => left.edgeId.localeCompare(right.edgeId));
    assert.deepEqual(first.dependencies, expectedDependencies);
    assert.deepEqual(first.dependencies.map(edge => edge.edgeId), [...first.dependencies.map(edge => edge.edgeId)].sort());

    for (const fixtureModule of MODULES) {
      const source = `${fixtureModule.name}/src/main/java/${fixtureModule.java}`;
      const owners = first.modules.filter(module => source === module.sourceRoot || source.startsWith(`${module.sourceRoot}/`));
      assert.equal(owners.length, 1, `${source} must belong to exactly one verified module`);
      assert.equal(owners[0].coordinates.artifactId, fixtureModule.name);
    }

    const stableProjection = graph => ({
      modules: graph.modules,
      dependencies: graph.dependencies
    });
    assert.deepEqual(stableProjection(first), stableProjection(second),
      'module and edge identity must not depend on temporary absolute paths');
  });

  await t.test('fails closed when a declared reactor module is missing', () => {
    const root = createRootOnlyFixture(t, 'missing-module', rootPom(['missing-module']));
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: root, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.MODULE_MISSING
    );
  });

  await t.test('rejects lexical module path escape', () => {
    const root = createRootOnlyFixture(t, 'lexical-escape', rootPom(['../outside-module']));
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: root, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE
    );
  });

  await t.test('rejects a symlink or junction module escape when supported locally', t => {
    const outside = mkdtempSync(join(tmpdir(), 'trace-017a-outside-module-'));
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    write(outside, 'pom.xml', childPom('outside-module'));
    const root = mkdtempSync(join(tmpdir(), 'trace-017a-symlink-escape-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    write(root, 'pom.xml', rootPom(['linked-module']));
    write(root, '.gitignore', 'linked-module\n');
    try {
      symlinkSync(outside, join(root, 'linked-module'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      t.skip(`local symlink/junction creation unavailable: ${error.code || error.message}`);
      return;
    }
    initializeCleanRepository(root);
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: root, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE
    );
  });

  await t.test('rejects malformed child POM and duplicate module identity', () => {
    const malformed = createRootOnlyFixture(t, 'malformed', rootPom(['broken-module']), root => {
      write(root, 'broken-module/pom.xml', '<project><artifactId>broken-module</project>');
    });
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: malformed, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED
    );

    const duplicate = createRootOnlyFixture(t, 'duplicate-coordinate', rootPom(['first', 'second']), root => {
      write(root, 'first/pom.xml', childPom('same-module'));
      write(root, 'second/pom.xml', childPom('same-module'));
    });
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: duplicate, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.MODULE_IDENTITY_AMBIGUOUS
    );
  });

  await t.test('rejects ambiguous or unresolved internal dependency targets', () => {
    const ambiguous = createRootOnlyFixture(t, 'ambiguous-dependency', rootPom(['api-v1', 'api-v2', 'consumer']), root => {
      write(root, 'api-v1/pom.xml', childPom('shared-api'));
      write(root, 'api-v2/pom.xml', childPom('shared-api').replace('<version>1.0.0</version>', '<version>2.0.0</version>'));
      write(root, 'consumer/pom.xml', childPom('consumer', 'shared-api'));
    });
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: ambiguous, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.DEPENDENCY_TARGET_AMBIGUOUS
    );

    const unresolved = createRootOnlyFixture(t, 'unresolved-dependency', rootPom(['api', 'consumer']), root => {
      write(root, 'api/pom.xml', childPom('shared-api').replace('<version>1.0.0</version>', '<version>2.0.0</version>'));
      write(root, 'consumer/pom.xml', childPom('consumer', 'shared-api'));
    });
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: unresolved, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.DEPENDENCY_TARGET_UNRESOLVED
    );
  });

  await t.test('rejects dirty Git provenance', () => {
    const root = createPositiveFixture(t);
    write(root, 'untracked.txt', 'dirty\n');
    assert.throws(
      () => discoverMavenBuildGraph({ repositoryRoot: root, reactorRoot: '.' }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.REPOSITORY_DIRTY
    );
    assert.equal(existsSync(join(root, 'deploy', 'artifacts', 'java-index.json')), false);
  });

  await t.test('rejects graph checksum and provenance tampering', () => {
    const root = createPositiveFixture(t);
    const graph = discoverMavenBuildGraph({ repositoryRoot: root, reactorRoot: '.' });
    const checksumTampered = structuredClone(graph);
    checksumTampered.graphSha256 = '0'.repeat(64);
    assert.throws(
      () => verifyMavenBuildGraph(checksumTampered, { expectedHead: graph.git.commitHash }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.CHECKSUM_MISMATCH
    );
    const provenanceTampered = structuredClone(graph);
    provenanceTampered.git.commitHash = '0'.repeat(40);
    assert.throws(
      () => verifyMavenBuildGraph(provenanceTampered, { expectedHead: graph.git.commitHash }),
      error => error instanceof MavenBuildGraphError && error.code === MAVEN_GRAPH_ERROR_CODES.GRAPH_INVALID
    );
  });
});
