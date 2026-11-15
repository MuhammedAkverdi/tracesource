import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
  planTargets,
  verifyTargetPlan,
  buildMultiTargetEvidence,
  verifyMultiTargetEvidence,
  MultiTargetError,
  MULTI_TARGET_ERROR_CODES
} from '../../packages/project-config/src/index.js';
import { traceGenerate } from '../../packages/cli/src/index.js';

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

function createEnterpriseMultiTargetFixture(t, name = 'trace-020a-multi-') {
  const root = mkdtempSync(join(tmpdir(), name));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // trace.config.json
  write(root, 'trace.config.json', JSON.stringify({
    version: '1.0.0',
    frontend: { root: 'frontend', strategy: 'vite' },
    backend: { root: 'backend', strategy: 'maven' },
    artifacts: { outputDir: 'deploy/artifacts' }
  }, null, 2));

  // Backend Maven reactor with 2 child modules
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
  write(root, 'backend/api-module/src/main/java/org/example/enterprise/api/Api.java', 'package org.example.enterprise.api;\n\npublic class Api {\n  public void executeApi() {}\n}\n');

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
  write(root, 'backend/service-module/src/main/java/org/example/enterprise/service/Service.java', 'package org.example.enterprise.service;\n\npublic class Service {\n  public void processService() {}\n}\n');

  // Frontend workspace with 2 packages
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
  write(root, 'frontend/packages/shared-ui/src/index.ts', 'export const Button = "btn";\nexport function renderButton() { return "<button>OK</button>"; }\n');

  write(root, 'frontend/packages/features-payments/package.json', JSON.stringify({
    name: '@features/payments',
    version: '1.0.0',
    main: 'src/index.ts',
    dependencies: {
      '@shared/ui': '^1.2.0'
    }
  }, null, 2));
  write(root, 'frontend/packages/features-payments/src/index.ts', 'import { Button } from "@shared/ui";\nexport const PaymentForm = "form";\n');

  initializeCleanRepository(root);
  return root;
}

function createSingleTargetFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trace-020a-single-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  write(root, 'trace.config.json', JSON.stringify({
    version: '1.0.0',
    frontend: { root: 'frontend', strategy: 'vite' },
    backend: { root: 'backend', strategy: 'maven' },
    artifacts: { outputDir: 'deploy/artifacts' }
  }, null, 2));

  write(root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.single</groupId>
  <artifactId>single-service</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
</project>`);
  write(root, 'backend/src/main/java/org/example/single/App.java', 'package org.example.single;\n\npublic class App {\n  public void run() {}\n}\n');

  write(root, 'frontend/package.json', JSON.stringify({
    name: 'single-frontend',
    version: '1.0.0'
  }, null, 2));
  write(root, 'frontend/src/index.js', 'export const App = "app";\n');
  write(root, '.gitignore', '.trace/\nnode_modules/\nbuild/\ndeploy/\n**/build/\n**/dist/\ndist/\nfake-bin/\n*.jar\n*.mjs\n');

  initializeCleanRepository(root);
  return root;
}

function simulateTargetEvidence(root, plan, artifactsDir) {
  const targetResults = [];

  for (const target of plan.targets) {
    const targetDir = join(artifactsDir, target.artifactSubdir);
    mkdirSync(targetDir, { recursive: true });

    let evidenceFile;
    let evidenceSha;

    if (target.targetKind === 'frontend_package') {
      evidenceFile = 'manifest.json';
      const manifestContent = JSON.stringify({
        version: 1,
        mappings: [
          {
            traceId: sha256(`${target.relativeRoot}/src/index.ts:1:1:Button`),
            file: `${target.relativeRoot}/src/index.ts`.replace(/\\/g, '/'),
            line: 1,
            column: 1,
            tag: 'Button'
          }
        ],
        edges: []
      }, null, 2) + '\n';
      writeFileSync(join(targetDir, evidenceFile), manifestContent, 'utf8');
      evidenceSha = sha256(manifestContent);

      const targetManifestWithoutDigest = {
        schemaVersion: '1.0.0',
        targetId: target.targetId,
        targetKind: target.targetKind,
        status: 'CONFIRMED',
        git: { commitHash: plan.git.commitHash, isClean: true },
        topologyNodeId: target.topologyNodeId,
        relativeRoot: target.relativeRoot,
        evidenceFile,
        evidenceSha256: evidenceSha,
        mappingCount: 1,
        edgeCount: 0
      };
      const targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
      writeFileSync(
        join(targetDir, 'target-manifest.json'),
        JSON.stringify({ ...targetManifestWithoutDigest, targetSha256 }, null, 2) + '\n',
        'utf8'
      );

      targetResults.push({
        targetId: target.targetId,
        targetKind: target.targetKind,
        status: 'CONFIRMED',
        topologyNodeId: target.topologyNodeId,
        relativeRoot: target.relativeRoot,
        artifactDir: target.artifactSubdir,
        evidenceFile,
        evidenceSha256: evidenceSha,
        targetSha256
      });
    } else if (target.targetKind === 'maven_module') {
      evidenceFile = 'java-index.json';
      const javaIndexContent = JSON.stringify({
        formatVersion: '1.0.0',
        records: [
          {
            moduleId: target.topologyNodeId,
            relativeFile: `${target.relativeRoot}/src/main/java/org/example/enterprise/api/Api.java`.replace(/\\/g, '/'),
            className: 'org.example.enterprise.api.Api',
            methodName: 'executeApi'
          }
        ]
      }, null, 2) + '\n';
      writeFileSync(join(targetDir, evidenceFile), javaIndexContent, 'utf8');
      evidenceSha = sha256(javaIndexContent);

      const targetManifestWithoutDigest = {
        schemaVersion: '1.0.0',
        targetId: target.targetId,
        targetKind: target.targetKind,
        status: 'CONFIRMED',
        git: { commitHash: plan.git.commitHash, isClean: true },
        topologyNodeId: target.topologyNodeId,
        relativeRoot: target.relativeRoot,
        evidenceFile,
        evidenceSha256: evidenceSha,
        recordCount: 1
      };
      const targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
      writeFileSync(
        join(targetDir, 'target-manifest.json'),
        JSON.stringify({ ...targetManifestWithoutDigest, targetSha256 }, null, 2) + '\n',
        'utf8'
      );

      targetResults.push({
        targetId: target.targetId,
        targetKind: target.targetKind,
        status: 'CONFIRMED',
        topologyNodeId: target.topologyNodeId,
        relativeRoot: target.relativeRoot,
        artifactDir: target.artifactSubdir,
        evidenceFile,
        evidenceSha256: evidenceSha,
        targetSha256
      });
    }
  }

  return targetResults;
}

function setupMockToolsForMultiTarget(consumerRoot) {
  const fakeBin = join(consumerRoot, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });

  const fakeToolCjs = join(fakeBin, 'fake-tool.cjs');
  writeFileSync(
    fakeToolCjs,
    `const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const [tool, ...args] = process.argv.slice(2);

function head() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

function manifest(commit = head()) {
  return {
    version: 1,
    git: { commitHash: commit, isClean: true, evidenceLevel: 'CONFIRMED' },
    mappings: [],
    edges: []
  };
}

function javaIndex(commit = head()) {
  return { git: { commitHash: commit, isClean: true }, records: [] };
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

if (tool === 'NPM') {
  const output = join(process.env.TRACE_MANIFEST_DIR, 'manifest.json');
  writeJson(output, JSON.stringify(manifest()));
}

if (tool === 'MVN') {
  process.exit(0);
}

if (tool === 'JAVA') {
  const output = args.find((arg) => arg.endsWith('.json')) || args.at(-2);
  writeJson(output, javaIndex());
}
`,
    'utf8'
  );

  if (process.platform === 'win32') {
    for (const tool of ['npm', 'mvn', 'java']) {
      writeFileSync(
        join(fakeBin, `${tool}.cmd`),
        `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`,
        'utf8'
      );
    }
  } else {
    for (const tool of ['npm', 'mvn', 'java']) {
      const script = join(fakeBin, tool);
      writeFileSync(script, `#!/bin/sh\nexec node "$(dirname "$0")/fake-tool.cjs" ${tool.toUpperCase()} "$@"\n`, 'utf8');
      spawnSync('chmod', ['+x', script]);
    }
  }

  return fakeBin;
}

test('TRACE-020A Multi-Target Evidence Generation Pipeline', async t => {

  await t.test('1. Valid target planning discovers all backend modules and frontend packages deterministically', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });

    assert.equal(plan.schemaVersion, '1.0.0');
    assert.equal(plan.strategy, 'multi-target-plan');
    assert.equal(plan.git.commitHash, head);
    assert.equal(plan.git.isClean, true);
    assert.equal(plan.topologySha256, topology.topologySha256);
    assert.equal(plan.targetCount, 4);

    // Verify canonical sorting and structure of targets
    const targetIds = plan.targets.map(tgt => tgt.targetId);
    assert.deepEqual(targetIds, [
      'target:frontend-package:@features/payments',
      'target:frontend-package:@shared/ui',
      'target:maven-module:org.example.enterprise:api-module',
      'target:maven-module:org.example.enterprise:service-module'
    ]);

    // Check each target metadata
    for (const tgt of plan.targets) {
      assert.ok(tgt.targetId);
      assert.ok(tgt.targetKind);
      assert.ok(tgt.relativeRoot);
      assert.ok(tgt.artifactSubdir);
      assert.ok(tgt.topologyNodeId);
      assert.equal(tgt.artifactSubdir.startsWith('targets/'), true);
      assert.equal(tgt.artifactSubdir.includes('..'), false);
    }

    // Verify target plan passes validation
    assert.ok(plan.targetPlanSha256);
    const verified = verifyTargetPlan(plan, {
      expectedHead: head,
      expectedTopologyHash: topology.topologySha256,
      topology
    });
    assert.equal(verified, true);
  });

  await t.test('2. Multi-target evidence building creates isolated, verifiable aggregate evidence', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });

    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);

    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    assert.equal(aggregate.schemaVersion, '1.0.0');
    assert.equal(aggregate.strategy, 'multi-target-evidence');
    assert.equal(aggregate.git.commitHash, head);
    assert.equal(aggregate.git.isClean, true);
    assert.equal(aggregate.topologySha256, topology.topologySha256);
    assert.equal(aggregate.targetPlanSha256, plan.targetPlanSha256);
    assert.equal(aggregate.targetCount, 4);
    assert.equal(aggregate.targets.length, 4);

    // Save evidence to artifacts dir
    writeFileSync(join(artifactsDir, 'multi-target-evidence.json'), JSON.stringify(aggregate, null, 2), 'utf8');

    // Verify verification succeeds
    const verified = verifyMultiTargetEvidence(aggregate, {
      expectedHead: head,
      expectedTopologyHash: topology.topologySha256,
      expectedPlanHash: plan.targetPlanSha256,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);

    // Verify isolation: check each target directory contains only its own files
    for (const tgt of aggregate.targets) {
      assert.equal(tgt.status, 'CONFIRMED');
      const tgtDir = join(artifactsDir, tgt.artifactDir);
      assert.equal(existsSync(tgtDir), true);

      if (tgt.targetKind === 'frontend_package') {
        const manifestPath = join(tgtDir, 'manifest.json');
        assert.equal(existsSync(manifestPath), true);
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const expectedPrefix = tgt.relativeRoot.replace(/\\/g, '/');
        for (const mapping of manifest.mappings || []) {
          assert.equal(
            mapping.file.startsWith(expectedPrefix),
            true,
            `Mapping file ${mapping.file} does not start with target prefix ${expectedPrefix}`
          );
        }
      } else if (tgt.targetKind === 'maven_module') {
        const javaIndexPath = join(tgtDir, 'java-index.json');
        assert.equal(existsSync(javaIndexPath), true);
        const javaIndex = JSON.parse(readFileSync(javaIndexPath, 'utf8'));
        const expectedPrefix = tgt.relativeRoot.replace(/\\/g, '/');
        for (const record of javaIndex.records || []) {
          assert.equal(
            record.relativeFile.startsWith(expectedPrefix),
            true,
            `Java record ${record.relativeFile} does not start with target prefix ${expectedPrefix}`
          );
          assert.equal(record.moduleId, tgt.topologyNodeId);
        }
      }
    }
  });

  await t.test('3. Determinism: identical repository and topology produce byte-identical plan and evidence', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir1 = mkdtempSync(join(tmpdir(), 'trace-020a-det1-'));
    const artifactsDir2 = mkdtempSync(join(tmpdir(), 'trace-020a-det2-'));
    t.after(() => {
      rmSync(artifactsDir1, { recursive: true, force: true });
      rmSync(artifactsDir2, { recursive: true, force: true });
    });

    const topology1 = discoverProjectTopology({ repositoryRoot: root });
    const plan1 = planTargets({ topology: topology1, repositoryRoot: root });
    const results1 = simulateTargetEvidence(root, plan1, artifactsDir1);
    const aggregate1 = buildMultiTargetEvidence({
      plan: plan1,
      targetResults: results1,
      git: { commitHash: head, isClean: true },
      topologySha256: topology1.topologySha256
    });

    const topology2 = discoverProjectTopology({ repositoryRoot: root });
    const plan2 = planTargets({ topology: topology2, repositoryRoot: root });
    const results2 = simulateTargetEvidence(root, plan2, artifactsDir2);
    const aggregate2 = buildMultiTargetEvidence({
      plan: plan2,
      targetResults: results2,
      git: { commitHash: head, isClean: true },
      topologySha256: topology2.topologySha256
    });

    assert.equal(plan1.targetPlanSha256, plan2.targetPlanSha256);
    assert.equal(aggregate1.aggregateSha256, aggregate2.aggregateSha256);
    assert.equal(canonicalJson(aggregate1), canonicalJson(aggregate2));
  });

  await t.test('4. Single-target repository planning produces targets matching detected components', async () => {
    const root = createSingleTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });

    assert.equal(plan.targetCount, 2); // 1 single Maven module + 1 frontend project
    const verified = verifyTargetPlan(plan, {
      expectedHead: head,
      expectedTopologyHash: topology.topologySha256,
      topology
    });
    assert.equal(verified, true);
  });

  function rehashPlan(p) {
    p.targetCount = p.targets.length;
    const { targetPlanSha256, ...withoutDigest } = p;
    p.targetPlanSha256 = sha256(canonicalJson(withoutDigest));
    return p;
  }

  await t.test('5. Fail-closed: target planning rejects duplicate target IDs', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const validPlan = planTargets({ topology, repositoryRoot: root });

    const duplicatePlan = structuredClone(validPlan);
    duplicatePlan.targets.splice(1, 0, { ...duplicatePlan.targets[0] });
    rehashPlan(duplicatePlan);

    assert.throws(
      () => verifyTargetPlan(duplicatePlan),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID
    );
  });

  await t.test('6. Fail-closed: target planning rejects dangling topology node reference', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const validPlan = planTargets({ topology, repositoryRoot: root });

    const danglingPlan = structuredClone(validPlan);
    danglingPlan.targets[0].topologyNodeId = 'node:does-not-exist';
    rehashPlan(danglingPlan);

    assert.throws(
      () => verifyTargetPlan(danglingPlan, { topology }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TARGET_DANGLING_NODE
    );
  });

  await t.test('7. Fail-closed: target planning rejects unsupported target kind', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const validPlan = planTargets({ topology, repositoryRoot: root });

    const invalidPlan = structuredClone(validPlan);
    invalidPlan.targets[0].targetKind = 'unsupported_strategy';
    rehashPlan(invalidPlan);

    assert.throws(
      () => verifyTargetPlan(invalidPlan),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.UNSUPPORTED_TARGET_KIND
    );
  });

  await t.test('8. Fail-closed: target planning rejects path escape in target directory or artifact directory', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const validPlan = planTargets({ topology, repositoryRoot: root });

    const escapePlan1 = structuredClone(validPlan);
    escapePlan1.targets[0].relativeRoot = '../outside';
    rehashPlan(escapePlan1);
    assert.throws(
      () => verifyTargetPlan(escapePlan1),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE
    );

    const escapePlan2 = structuredClone(validPlan);
    escapePlan2.targets[0].artifactSubdir = 'targets/../../escape';
    rehashPlan(escapePlan2);
    assert.throws(
      () => verifyTargetPlan(escapePlan2),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE
    );
  });

  await t.test('9. Fail-closed: target planning rejects artifact directory collision', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const validPlan = planTargets({ topology, repositoryRoot: root });

    const collisionPlan = structuredClone(validPlan);
    collisionPlan.targets[1].artifactSubdir = collisionPlan.targets[0].artifactSubdir;
    rehashPlan(collisionPlan);

    assert.throws(
      () => verifyTargetPlan(collisionPlan),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TARGET_ARTIFACT_COLLISION
    );
  });

  await t.test('10. Fail-closed: verifyMultiTargetEvidence rejects commit mismatch', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    assert.throws(
      () => verifyMultiTargetEvidence(aggregate, {
        expectedHead: '0000000000000000000000000000000000000000',
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.COMMIT_MISMATCH
    );
  });

  await t.test('11. Fail-closed: verifyMultiTargetEvidence rejects topology hash mismatch', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    assert.throws(
      () => verifyMultiTargetEvidence(aggregate, {
        expectedHead: head,
        expectedTopologyHash: 'badf00d'.repeat(9).slice(0, 64),
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH
    );
  });

  await t.test('12. Fail-closed: verifyMultiTargetEvidence rejects target plan hash mismatch', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    assert.throws(
      () => verifyMultiTargetEvidence(aggregate, {
        expectedHead: head,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: 'deadbeef'.repeat(8),
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH
    );
  });

  await t.test('13. Fail-closed: verifyMultiTargetEvidence rejects dirty repository', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    const dirtyEvidence = structuredClone(aggregate);
    dirtyEvidence.git.isClean = false;

    assert.throws(
      () => verifyMultiTargetEvidence(dirtyEvidence, {
        expectedHead: head,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.REPOSITORY_DIRTY
    );
  });

  await t.test('14. Fail-closed: verifyMultiTargetEvidence rejects tampered target artifact file checksum', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    // Tamper with a target result file on disk
    const target = aggregate.targets[0];
    const targetFile = join(artifactsDir, target.artifactDir, target.evidenceFile);
    writeFileSync(targetFile, '{"tampered": true}\n', 'utf8');

    assert.throws(
      () => verifyMultiTargetEvidence(aggregate, {
        expectedHead: head,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH
    );
  });

  await t.test('15. Fail-closed: verifyMultiTargetEvidence rejects tampered aggregate evidence checksum', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    aggregate.aggregateSha256 = '0000000000000000000000000000000000000000000000000000000000000000';

    assert.throws(
      () => verifyMultiTargetEvidence(aggregate, {
        expectedHead: head,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH
    );
  });

  await t.test('16. Fail-closed: verifyMultiTargetEvidence rejects non-CONFIRMED target status', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    const unconfirmed = structuredClone(aggregate);
    unconfirmed.targets[0].status = 'FAILED';
    const { aggregateSha256, ...fields } = unconfirmed;
    unconfirmed.aggregateSha256 = sha256(canonicalJson(fields));

    assert.throws(
      () => verifyMultiTargetEvidence(unconfirmed, {
        expectedHead: head,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.TARGET_EXECUTION_FAILED
    );
  });

  await t.test('17. Fail-closed: verifyMultiTargetEvidence rejects cross-target evidence ownership mismatch', async () => {
    const root = createEnterpriseMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);

    // Make target 0's evidence file contain a file path outside its directory
    const target0 = targetResults.find(t => t.targetKind === 'frontend_package');
    const targetDir = join(artifactsDir, target0.artifactDir);
    const leakedManifest = JSON.stringify({
      version: 1,
      mappings: [
        {
          traceId: sha256('backend/leaked.java:1:1:Leak'),
          file: 'backend/leaked.java',
          line: 1,
          column: 1,
          tag: 'Leak'
        }
      ],
      edges: []
    }, null, 2) + '\n';
    writeFileSync(join(targetDir, 'manifest.json'), leakedManifest, 'utf8');
    const newEvidenceSha = sha256(leakedManifest);
    target0.evidenceSha256 = newEvidenceSha;

    const targetManifestWithoutDigest = {
      schemaVersion: '1.0.0',
      targetId: target0.targetId,
      targetKind: target0.targetKind,
      status: 'CONFIRMED',
      git: { commitHash: head, isClean: true },
      topologyNodeId: target0.topologyNodeId,
      relativeRoot: target0.relativeRoot,
      evidenceFile: 'manifest.json',
      evidenceSha256: newEvidenceSha,
      mappingCount: 1,
      edgeCount: 0
    };
    target0.targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
    writeFileSync(
      join(targetDir, 'target-manifest.json'),
      JSON.stringify({ ...targetManifestWithoutDigest, targetSha256: target0.targetSha256 }, null, 2) + '\n',
      'utf8'
    );

    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    assert.throws(
      () => verifyMultiTargetEvidence(aggregate, {
        expectedHead: head,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: plan.targetPlanSha256,
        artifactsRoot: artifactsDir
      }),
      (error) => error instanceof MultiTargetError && error.code === MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH
    );
  });

  await t.test('18. Multi-target evidence generation handles Windows Unicode paths deterministically', async () => {
    // Turkish Unicode characters in path: İ, ı, ş, ğ, ç, ö, ü
    const root = createEnterpriseMultiTargetFixture(t, 'trace-020a-hedef-geliştirme-');
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    const topology = discoverProjectTopology({ repositoryRoot: root });
    const plan = planTargets({ topology, repositoryRoot: root });
    const targetResults = simulateTargetEvidence(root, plan, artifactsDir);
    const aggregate = buildMultiTargetEvidence({
      plan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });

    const verified = verifyMultiTargetEvidence(aggregate, {
      expectedHead: head,
      expectedTopologyHash: topology.topologySha256,
      expectedPlanHash: plan.targetPlanSha256,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

  await t.test('19. 1 Maven module + 1 frontend package => real multi-target generation', async () => {
    const root = createSingleTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const fakeBin = setupMockToolsForMultiTarget(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');

    const delimiter = process.platform === 'win32' ? ';' : ':';
    const result = traceGenerate({
      repositoryRoot: root,
      indexerJar: fakeJar,
      env: {
        PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
        TRACE_INDEXER_JAR: fakeJar,
        TRACE_TEST_REPO_ROOT: root
      }
    });

    // 1. Verify multi-target evidence generation was activated
    assert.ok(result.plan, 'Plan must be returned');
    assert.equal(result.plan.targetCount, 2);
    assert.ok(result.multiTargetEvidence, 'multiTargetEvidence must be returned');
    assert.equal(result.multiTargetEvidence.targetCount, 2);

    // 2. Verify emission of the required multi-target artifacts
    const artifactsDir = join(root, 'deploy/artifacts');
    const topologyPath = join(artifactsDir, 'project-topology.json');
    const planPath = join(artifactsDir, 'multi-target-plan.json');
    const evidencePath = join(artifactsDir, 'multi-target-evidence.json');
    const targetsDir = join(artifactsDir, 'targets');

    assert.ok(existsSync(topologyPath), 'project-topology.json must be emitted');
    assert.ok(existsSync(planPath), 'multi-target-plan.json must be emitted');
    assert.ok(existsSync(evidencePath), 'multi-target-evidence.json must be emitted');
    assert.ok(existsSync(targetsDir), 'targets/ directory must be emitted');

    // 3. Verify isolated per-target outputs
    const targetDirs = readdirSync(targetsDir);
    assert.equal(targetDirs.length, 2);
    for (const tgtDir of targetDirs) {
      const fullTgtDir = join(targetsDir, tgtDir);
      assert.ok(existsSync(join(fullTgtDir, 'target-manifest.json')), 'target-manifest.json must exist in target dir');
      const hasEvidence = existsSync(join(fullTgtDir, 'java-index.json')) || existsSync(join(fullTgtDir, 'manifest.json'));
      assert.ok(hasEvidence, 'Per-target evidence must exist in target dir');
    }

    // 4. Verify multi-target evidence integrity on disk
    const diskEvidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
    const verified = verifyMultiTargetEvidence(diskEvidence, {
      expectedHead: head,
      expectedTopologyHash: result.topology.topologySha256,
      expectedPlanHash: result.plan.targetPlanSha256,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

});
