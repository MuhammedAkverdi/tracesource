import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  discoverProjectTopology,
  loadConfig,
  planTargets,
  buildMultiTargetEvidence,
  resolveBuildVariants,
  buildEnterpriseProvenance,
  verifyEnterpriseProvenance,
  EnterpriseProvenanceError,
  ENTERPRISE_PROVENANCE_ERROR_CODES
} from '../../packages/project-config/src/index.js';
import { traceGenerate } from '../../packages/cli/src/index.js';
import { assembleLocalReport } from '../../packages/cli/src/analyze.js';

const MAVEN_TARGET = 'target:maven-module:org.example:service';
const FRONTEND_TARGET = 'target:frontend-package:frontend-app';

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort(compare).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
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

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function defaultVariants() {
  return {
    version: '1.0.0',
    overlays: [
      { overlayId: 'backend-base', targetId: MAVEN_TARGET, source: 'config/backend-base.json' },
      { overlayId: 'backend-prod', targetId: MAVEN_TARGET, source: 'config/backend-prod.json', relation: { kind: 'extends', overlayId: 'backend-base' } },
      { overlayId: 'frontend-dev', targetId: FRONTEND_TARGET, source: 'config/ön-yüz.json' }
    ],
    variants: [
      { variantId: 'backend-production', targetId: MAVEN_TARGET, kind: 'trace-explicit', name: 'Production', overlays: ['backend-prod'] },
      { variantId: 'frontend-development', targetId: FRONTEND_TARGET, kind: 'trace-explicit', name: 'Geliştirme', overlays: ['frontend-dev'] }
    ],
    selections: [
      { targetId: MAVEN_TARGET, variantId: 'backend-production' },
      { targetId: FRONTEND_TARGET, variantId: 'frontend-development' }
    ]
  };
}

function createMultiTargetFixture(t, { variants = defaultVariants(), overlays = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trace-022a-provenance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = {
    version: '1.0.0',
    frontend: { root: 'frontend', strategy: 'vite' },
    backend: { root: 'backend', strategy: 'maven' },
    artifacts: { outputDir: 'deploy/artifacts' },
    ...(variants === null ? {} : { buildVariants: variants })
  };
  write(root, 'trace.config.json', json(config));

  write(root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>service</artifactId>
  <version>1.0.0</version><packaging>jar</packaging>
</project>\n`);
  write(root, 'backend/src/main/java/org/example/App.java', 'package org.example; public class App { public void run() {} }\n');

  write(root, 'frontend/package.json', json({ name: 'frontend-app', version: '1.0.0' }));
  write(root, 'frontend/src/index.js', 'export const App = "app";\n');
  write(root, '.gitignore', '.trace/\ndeploy/\nbuild/\ndist/\nfake-bin/\n*.jar\n');

  const defaults = {
    'config/backend-base.json': json({ version: '1.0.0', settings: { compiler: { release: 21 }, feature: 'base' } }),
    'config/backend-prod.json': json({ version: '1.0.0', settings: { feature: 'production', optimization: true } }),
    'config/ön-yüz.json': json({ version: '1.0.0', settings: { mode: 'development', locale: 'tr-TR' } })
  };
  for (const [path, content] of Object.entries({ ...defaults, ...overlays })) {
    if (content !== null) write(root, path, content);
  }

  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'TRACE Test']);
  git(root, ['config', 'user.email', 'trace-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  return root;
}

function createSingleTargetFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trace-022a-single-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = {
    version: '1.0.0',
    backend: { root: 'backend', strategy: 'maven' },
    artifacts: { outputDir: 'deploy/artifacts' }
  };
  write(root, 'trace.config.json', json(config));
  write(root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>single-service</artifactId>
  <version>1.0.0</version><packaging>jar</packaging>
</project>\n`);
  write(root, 'backend/src/main/java/org/example/App.java', 'package org.example; public class App { public void run() {} }\n');
  write(root, '.gitignore', '.trace/\ndeploy/\nbuild/\ndist/\nfake-bin/\n*.jar\n');

  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'TRACE Test']);
  git(root, ['config', 'user.email', 'trace-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  return root;
}

function simulateArtifacts(root, topology, targetPlan, variantPlan) {
  const artifactsDir = join(root, 'deploy/artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  const head = topology.git.commitHash;

  write(root, 'deploy/artifacts/project-topology.json', json(topology));
  write(root, 'deploy/artifacts/multi-target-plan.json', json(targetPlan));
  if (variantPlan) {
    write(root, 'deploy/artifacts/build-variants.json', json(variantPlan));
  }

  const targetResults = [];
  const variantMap = new Map((variantPlan?.targets || []).map(t => [t.targetId, t]));

  for (const target of targetPlan.targets) {
    const targetDir = join(artifactsDir, target.artifactSubdir);
    mkdirSync(targetDir, { recursive: true });
    const resolvedVariant = variantMap.get(target.targetId) || null;

    let resolvedConfigurationSha256 = null;
    if (resolvedVariant) {
      const cfgBytes = json(resolvedVariant);
      writeFileSync(join(targetDir, 'resolved-configuration.json'), cfgBytes, 'utf8');
      resolvedConfigurationSha256 = sha256(cfgBytes);
    }

    let evidenceFile;
    let evidenceSha256;

    if (target.targetKind === 'maven_module') {
      evidenceFile = 'java-index.json';
      const javaIndex = {
        formatVersion: '1.0.0',
        targetId: target.targetId,
        git: { commitHash: head, isClean: true },
        records: [
          {
            moduleId: target.topologyNodeId,
            relativeFile: `${target.relativeRoot}/src/main/java/org/example/App.java`.replace(/\\/g, '/'),
            className: 'org.example.App',
            methodName: 'run',
            sourceHash: sha256('test')
          }
        ],
        ...(resolvedVariant ? {
          variant: {
            targetId: resolvedVariant.targetId,
            topologyNodeId: resolvedVariant.topologyNodeId,
            variantId: resolvedVariant.variantId,
            variantKind: resolvedVariant.variantKind,
            variantName: resolvedVariant.variantName,
            effectiveConfigurationSha256: resolvedVariant.effectiveConfigurationSha256
          }
        } : {})
      };
      const javaBytes = json(javaIndex);
      writeFileSync(join(targetDir, evidenceFile), javaBytes, 'utf8');
      evidenceSha256 = sha256(javaBytes);
    } else {
      evidenceFile = 'manifest.json';
      const manifest = {
        version: 1,
        git: { commitHash: head, isClean: true, evidenceLevel: 'CONFIRMED' },
        mappings: [],
        edges: [],
        ...(resolvedVariant ? {
          variant: {
            targetId: resolvedVariant.targetId,
            topologyNodeId: resolvedVariant.topologyNodeId,
            variantId: resolvedVariant.variantId,
            variantKind: resolvedVariant.variantKind,
            variantName: resolvedVariant.variantName,
            effectiveConfigurationSha256: resolvedVariant.effectiveConfigurationSha256
          }
        } : {})
      };
      const manifestBytes = json(manifest);
      writeFileSync(join(targetDir, evidenceFile), manifestBytes, 'utf8');
      evidenceSha256 = sha256(manifestBytes);
    }

    const targetManifestWithoutDigest = {
      schemaVersion: '1.0.0',
      targetId: target.targetId,
      targetKind: target.targetKind,
      status: 'CONFIRMED',
      git: { commitHash: head, isClean: true },
      topologyNodeId: target.topologyNodeId,
      relativeRoot: target.relativeRoot,
      ...(resolvedVariant ? {
        variant: {
          targetId: resolvedVariant.targetId,
          topologyNodeId: resolvedVariant.topologyNodeId,
          variantId: resolvedVariant.variantId,
          variantKind: resolvedVariant.variantKind,
          variantName: resolvedVariant.variantName,
          effectiveConfigurationSha256: resolvedVariant.effectiveConfigurationSha256
        },
        configurationFile: 'resolved-configuration.json',
        configurationSha256: resolvedConfigurationSha256
      } : {}),
      evidenceFile,
      evidenceSha256,
      recordCount: 1
    };
    const targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
    const targetManifest = { ...targetManifestWithoutDigest, targetSha256 };
    writeFileSync(join(targetDir, 'target-manifest.json'), json(targetManifest), 'utf8');

    targetResults.push({
      targetId: target.targetId,
      targetKind: target.targetKind,
      status: 'CONFIRMED',
      topologyNodeId: target.topologyNodeId,
      relativeRoot: target.relativeRoot,
      ...(resolvedVariant ? {
        variantId: resolvedVariant.variantId,
        effectiveConfigurationSha256: resolvedVariant.effectiveConfigurationSha256,
        configurationFile: 'resolved-configuration.json',
        configurationSha256: resolvedConfigurationSha256
      } : {}),
      artifactDir: target.artifactSubdir,
      evidenceFile,
      evidenceSha256,
      targetSha256
    });
  }

  const multiTargetEvidence = buildMultiTargetEvidence({
    plan: targetPlan,
    targetResults,
    git: { commitHash: head, isClean: true },
    topologySha256: topology.topologySha256
  });
  write(root, 'deploy/artifacts/multi-target-evidence.json', json(multiTargetEvidence));

  // Dual compatibility root artifacts
  const mavenDir = join(artifactsDir, 'targets/maven-module-org.example-service');
  const frontendDir = join(artifactsDir, 'targets/frontend-package-frontend-app');
  if (existsSync(join(mavenDir, 'java-index.json'))) {
    writeFileSync(join(artifactsDir, 'java-index.json'), readFileSync(join(mavenDir, 'java-index.json')));
  }
  if (existsSync(join(frontendDir, 'manifest.json'))) {
    writeFileSync(join(artifactsDir, 'manifest.json'), readFileSync(join(frontendDir, 'manifest.json')));
  }

  return { artifactsDir, targetResults, multiTargetEvidence };
}

function setupMockTools(root) {
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  write(root, 'fake-bin/fake-tool.cjs', `const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const [tool, ...args] = process.argv.slice(2);
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const write = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value), 'utf8'); };
if (tool === 'MVN') process.exit(0);
if (tool === 'JAVA') {
  const output = args.find(arg => arg.endsWith('.json')) || args.at(-2);
  const modArgIdx = args.indexOf('--module');
  const moduleId = modArgIdx !== -1 ? args[modArgIdx + 1] : 'org.example:service';
  write(output, { git: { commitHash: head(), isClean: true }, records: [{ moduleId, relativeFile: 'backend/src/main/java/org/example/App.java' }] });
}
if (tool === 'NPM') {
  const resolved = process.env.TRACE_BUILD_VARIANT_PATH ? JSON.parse(readFileSync(process.env.TRACE_BUILD_VARIANT_PATH, 'utf8')) : null;
  const fields = ['targetId','topologyNodeId','variantId','variantKind','variantName','effectiveConfigurationSha256'];
  write(join(process.env.TRACE_MANIFEST_DIR, 'manifest.json'), {
    version: 1, git: { commitHash: head(), isClean: true, evidenceLevel: 'CONFIRMED' }, mappings: [], edges: [],
    ...(resolved ? { variant: Object.fromEntries(fields.map(field => [field, resolved[field]])) } : {})
  });
}
`);
  if (process.platform === 'win32') {
    for (const tool of ['npm', 'mvn', 'java']) {
      write(root, `fake-bin/${tool}.cmd`, `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`);
    }
  } else {
    for (const tool of ['npm', 'mvn', 'java']) {
      const path = join(fakeBin, tool);
      write(root, `fake-bin/${tool}`, `#!/bin/sh\nexec node "$(dirname "$0")/fake-tool.cjs" ${tool.toUpperCase()} "$@"\n`);
      spawnSync('chmod', ['+x', path]);
    }
  }
  return fakeBin;
}

test('TRACE-022A Enterprise Multi-Target Provenance Manifest', async t => {
  await t.test('builds valid provenance manifest and deep-verifies with artifacts on disk', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const provenance = buildEnterpriseProvenance({
      repositoryRoot: root,
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    assert.equal(provenance.schemaVersion, '1.0.0');
    assert.equal(provenance.strategy, 'enterprise-multi-target-provenance');
    assert.equal(provenance.git.commitHash, topology.git.commitHash);
    assert.equal(provenance.git.isClean, true);
    assert.equal(provenance.topologySha256, topology.topologySha256);
    assert.equal(provenance.targetPlanSha256, targetPlan.targetPlanSha256);
    assert.equal(provenance.aggregateEvidenceSha256, multiTargetEvidence.aggregateSha256);
    assert.equal(provenance.variantPlanSha256, variantPlan.variantPlanSha256);
    assert.equal(provenance.targetCount, 2);
    assert.equal(provenance.targets.length, 2);
    assert.ok(/^[a-f0-9]{64}$/u.test(provenance.provenanceSha256));

    // Per-target check
    for (const target of provenance.targets) {
      assert.ok(target.targetId);
      assert.ok(target.targetSha256);
      assert.ok(target.evidenceSha256);
      assert.ok(target.targetManifestSha256);
      assert.ok(target.variant);
      assert.ok(target.configurationSha256);
    }

    // Verify
    verifyEnterpriseProvenance(provenance, {
      repositoryRoot: root,
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      artifactsRoot: artifactsDir,
      expectedHead: topology.git.commitHash
    });
  });

  await t.test('backward compatibility: TRACE-021-absent multi-target succeeds with variantPlanSha256: null', t => {
    const root = createMultiTargetFixture(t, { variants: null });
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      repositoryRoot: root,
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan: null,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    assert.equal(provenance.variantPlanSha256, null);
    for (const target of provenance.targets) {
      assert.equal(target.variant, undefined);
      assert.equal(target.configurationSha256, undefined);
    }

    verifyEnterpriseProvenance(provenance, {
      repositoryRoot: root,
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan: null,
      artifactsRoot: artifactsDir
    });
  });

  await t.test('deterministic canonical serialization: repeated builds produce byte-identical manifest', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const run1 = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const run2 = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    assert.equal(canonicalJson(run1), canonicalJson(run2));
    assert.equal(run1.provenanceSha256, run2.provenanceSha256);
  });

  await t.test('order invariance: reordered input targetResults produces identical manifest and hash', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const runOriginal = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const reversedResults = [...targetResults].reverse();
    const runReversed = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults: reversedResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    assert.equal(runOriginal.provenanceSha256, runReversed.provenanceSha256);
    assert.equal(canonicalJson(runOriginal), canonicalJson(runReversed));
  });

  await t.test('supports Turkish and Unicode characters in variant names and overlay sources', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const frontendProvenance = provenance.targets.find(t => t.targetId === FRONTEND_TARGET);
    assert.equal(frontendProvenance.variant.variantName, 'Geliştirme');
  });

  // NEGATIVE & ADVERSARIAL CASES
  await t.test('rejects incomplete target set (missing target)', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Remove a target from manifest
    const tampered = structuredClone(provenance);
    tampered.targets.pop();
    tampered.targetCount = tampered.targets.length;
    tampered.provenanceSha256 = sha256(canonicalJson(tampered));

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_SET_INCOMPLETE);
  });

  await t.test('rejects extra target not present in target plan', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets.push({
      targetId: 'target:rogue:extra',
      targetKind: 'frontend_package',
      topologyNodeId: 'rogue',
      relativeRoot: 'extra',
      artifactDir: 'targets/extra',
      evidenceFile: 'manifest.json',
      evidenceSha256: sha256('rogue'),
      targetSha256: sha256('rogue-tm')
    });
    tampered.targetCount = tampered.targets.length;
    tampered.provenanceSha256 = sha256(canonicalJson(tampered));

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_MEMBERSHIP_MISMATCH);
  });

  await t.test('rejects duplicate target ID in targets array', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets.splice(1, 0, structuredClone(tampered.targets[0]));
    tampered.targetCount = tampered.targets.length;

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_DUPLICATE_ID);
  });

  await t.test('rejects mismatched topologyNodeId', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets[0].topologyNodeId = 'org.example:wrong-node';

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_NODE_MISMATCH);
  });

  await t.test('rejects mismatched target root', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets[0].relativeRoot = 'backend/wrong';

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_ROOT_MISMATCH);
  });

  await t.test('rejects mismatched target kind', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets[0].targetKind = tampered.targets[0].targetKind === 'frontend_package' ? 'maven_module' : 'frontend_package';

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_KIND_MISMATCH);
  });

  await t.test('rejects topology hash mismatch', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.topologySha256 = sha256('tampered-topology');

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { expectedTopologyHash: topology.topologySha256 });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH);
  });

  await t.test('rejects target plan hash mismatch', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targetPlanSha256 = sha256('tampered-plan');

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { expectedTargetPlanHash: targetPlan.targetPlanSha256 });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH);
  });

  await t.test('rejects aggregate evidence hash mismatch', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = sha256('tampered-aggregate');

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { multiTargetEvidence });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('rejects build variant hash mismatch', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.variantPlanSha256 = sha256('tampered-variant');

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { variantPlan });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.BUILD_VARIANTS_MISMATCH);
  });

  await t.test('rejects cross-target variant injection', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Swap variant bindings between target 0 and target 1
    const tampered = structuredClone(provenance);
    const tempVariant = tampered.targets[0].variant;
    tampered.targets[0].variant = tampered.targets[1].variant;
    tampered.targets[1].variant = tempVariant;

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { variantPlan });
    }, error => error instanceof EnterpriseProvenanceError && (
      error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.CROSS_TARGET_INJECTION ||
      error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.CONFIGURATION_CHECKSUM_MISMATCH
    ));
  });

  await t.test('deep verification detects modified evidence file on disk', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Modify evidence file on disk
    const target = targetPlan.targets[0];
    const evidenceFile = target.targetKind === 'maven_module' ? 'java-index.json' : 'manifest.json';
    const targetDir = join(artifactsDir, target.artifactSubdir);
    writeFileSync(join(targetDir, evidenceFile), '{"tampered": true}\n', 'utf8');

    assert.throws(() => {
      verifyEnterpriseProvenance(provenance, { artifactsRoot: artifactsDir });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH);
  });

  await t.test('deep verification detects modified target-manifest.json on disk', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Modify target-manifest.json on disk
    const targetDir = join(artifactsDir, targetPlan.targets[0].artifactSubdir);
    writeFileSync(join(targetDir, 'target-manifest.json'), '{"tampered": true}\n', 'utf8');

    assert.throws(() => {
      verifyEnterpriseProvenance(provenance, { artifactsRoot: artifactsDir });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_MANIFEST_CHECKSUM_MISMATCH);
  });

  await t.test('deep verification detects modified resolved-configuration.json on disk', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      variantPlan,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Modify resolved-configuration.json on disk
    const targetDir = join(artifactsDir, targetPlan.targets[0].artifactSubdir);
    writeFileSync(join(targetDir, 'resolved-configuration.json'), '{"tampered": true}\n', 'utf8');

    assert.throws(() => {
      verifyEnterpriseProvenance(provenance, { artifactsRoot: artifactsDir });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.CONFIGURATION_CHECKSUM_MISMATCH);
  });

  await t.test('deep verification fails even if outer provenanceSha256 is recomputed after inner artifact tampering', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Tamper evidence file on disk
    const target = targetPlan.targets[0];
    const evidenceFile = target.targetKind === 'maven_module' ? 'java-index.json' : 'manifest.json';
    const targetDir = join(artifactsDir, target.artifactSubdir);
    writeFileSync(join(targetDir, evidenceFile), '{"tampered": true}\n', 'utf8');

    // Recompute outer provenanceSha256 for the original provenance manifest
    const tamperedProvenance = structuredClone(provenance);
    const withoutDigest = { ...tamperedProvenance };
    delete withoutDigest.provenanceSha256;
    tamperedProvenance.provenanceSha256 = sha256(canonicalJson(withoutDigest));

    // Outer digest is valid! But deep verification reading from disk MUST STILL FAIL!
    assert.throws(() => {
      verifyEnterpriseProvenance(tamperedProvenance, { artifactsRoot: artifactsDir });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH);
  });

  await t.test('rejects Git commit mismatch', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.git.commitHash = '0123456789abcdef0123456789abcdef01234567';

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { expectedHead: topology.git.commitHash });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH);
  });

  await t.test('rejects dirty repository when building provenance', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    // Make repository dirty
    writeFileSync(join(root, 'dirty.txt'), 'dirty', 'utf8');

    assert.throws(() => {
      buildEnterpriseProvenance({
        repositoryRoot: root,
        topology,
        targetPlan,
        multiTargetEvidence,
        targetResults,
        artifactsRoot: artifactsDir
      });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.REPOSITORY_DIRTY);
  });

  await t.test('rejects path escape (traversal attempt) in artifactDir or evidenceFile', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets[0].artifactDir = '../escape';

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered);
    }, error => error instanceof EnterpriseProvenanceError && (
      error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.PATH_ESCAPE ||
      error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN
    ));
  });

  await t.test('rejects absolute path in artifactDir', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.targets[0].artifactDir = 'C:\\forbidden\\absolute';

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered);
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN);
  });

  await t.test('rejects tampered outer provenanceSha256 digest', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.provenanceSha256 = sha256('tampered-provenance');

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered);
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH);
  });

  await t.test('rejects invalid schema version or strategy', () => {
    assert.throws(() => {
      verifyEnterpriseProvenance({ schemaVersion: '2.0.0', strategy: 'enterprise-multi-target-provenance' });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID);

    assert.throws(() => {
      verifyEnterpriseProvenance({ schemaVersion: '1.0.0', strategy: 'unknown-strategy' });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID);
  });

  await t.test('full traceGenerate multi-target integration produces and validates enterprise-provenance.json', () => {
    const root = createMultiTargetFixture(t);
    const fakeBin = setupMockTools(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');

    const delimiter = process.platform === 'win32' ? ';' : ':';
    const result = traceGenerate({
      repositoryRoot: root,
      indexerJar: fakeJar,
      env: { PATH: `${fakeBin}${delimiter}${process.env.PATH}`, TRACE_INDEXER_JAR: fakeJar }
    });

    assert.ok(result.enterpriseProvenance, 'enterpriseProvenance must be returned by traceGenerate');
    const artifacts = join(root, 'deploy/artifacts');
    const provPath = join(artifacts, 'enterprise-provenance.json');
    assert.ok(existsSync(provPath), 'enterprise-provenance.json must exist in artifacts');

    const loaded = JSON.parse(readFileSync(provPath, 'utf8'));
    assert.equal(loaded.schemaVersion, '1.0.0');
    assert.equal(loaded.strategy, 'enterprise-multi-target-provenance');
    assert.equal(loaded.targetCount, 2);

    // Verify analyze succeeds and verifies enterprise-provenance.json fail closed
    const head = result.plan.git.commitHash;
    const buildId = 'a'.repeat(64);
    const javaText = JSON.stringify({ git: { commitHash: head, isClean: true }, records: [] });
    writeFileSync(join(artifacts, 'java-index.json'), javaText, 'utf8');
    const manifest = {
      version: 1,
      buildId,
      git: { commitHash: head, isClean: true, evidenceLevel: 'CONFIRMED' },
      provenance: { version: 1, javaIndexSha256: sha256(javaText) },
      runtime: { version: 1, entryHtml: 'frontend/dist/index.html' },
      mappings: [],
      edges: []
    };
    const manifestText = JSON.stringify(manifest);
    writeFileSync(join(artifacts, 'manifest.json'), manifestText, 'utf8');
    const identity = { version: 1, buildId, git: manifest.git, manifestSha256: sha256(manifestText) };
    write(root, 'frontend/dist/index.html', `<script id="__trace-build-identity" type="application/json">${JSON.stringify(identity)}</script>`);
    const report = assembleLocalReport(root, loadConfig(root));
    assert.equal(report.counts.CONFIRMED, 0);
  });

  await t.test('core principle: WRONG CONFIRMED = 0, no synthetic edges forged', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    // Provenance manifest binds enterprise structural artifacts, it does NOT forge application trace edges
    assert.equal(provenance.strategy, 'enterprise-multi-target-provenance');
    assert.equal('edges' in provenance, false);
  });

  await t.test('1. multi-target targetPlan (>1) + buildEnterpriseProvenance without multiTargetEvidence => FAIL', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    assert.ok(targetPlan.targets.length > 1, 'targetPlan must contain > 1 targets');
    const { artifactsDir, targetResults } = simulateArtifacts(root, topology, targetPlan, null);

    assert.throws(() => {
      buildEnterpriseProvenance({
        topology,
        targetPlan,
        // multiTargetEvidence omitted
        targetResults,
        artifactsRoot: artifactsDir,
        git: { commitHash: topology.git.commitHash, isClean: true }
      });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('2. manifest targetCount > 1 + aggregateEvidenceSha256 null => FAIL', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = null;

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered);
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('3. expectedAggregateHash supplied + aggregateEvidenceSha256 null => FAIL', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = null;

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { expectedAggregateHash: multiTargetEvidence.aggregateSha256 });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('4. multiTargetEvidence supplied + aggregateEvidenceSha256 null => FAIL', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = null;

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { multiTargetEvidence });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('5. valid multi-target provenance with correct aggregate hash => PASS', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    assert.equal(typeof provenance.aggregateEvidenceSha256, 'string');
    assert.equal(provenance.aggregateEvidenceSha256, multiTargetEvidence.aggregateSha256);

    const verified = verifyEnterpriseProvenance(provenance, {
      expectedHead: topology.git.commitHash,
      expectedTopologyHash: topology.topologySha256,
      expectedTargetPlanHash: targetPlan.targetPlanSha256,
      expectedAggregateHash: multiTargetEvidence.aggregateSha256,
      topology,
      targetPlan,
      multiTargetEvidence,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

  await t.test('6. aggregate hash mismatch => FAIL', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = sha256('tampered-aggregate-evidence');

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { expectedAggregateHash: multiTargetEvidence.aggregateSha256 });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { multiTargetEvidence });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('7. tamper manifest to null aggregate, recompute provenanceSha256, verifier STILL rejects', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = null;
    const { provenanceSha256: _removed, ...withoutDigest } = tampered;
    tampered.provenanceSha256 = sha256(canonicalJson(withoutDigest));

    // Verifier STILL rejects even when outer hash is mathematically recomputed
    assert.throws(() => {
      verifyEnterpriseProvenance(tampered, { targetPlan, topology });
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);

    assert.throws(() => {
      verifyEnterpriseProvenance(tampered);
    }, error => error instanceof EnterpriseProvenanceError && error.code === ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH);
  });

  await t.test('8. legitimate single-target backward-compatible case without aggregate evidence remains PASS where existing semantics explicitly permit it', t => {
    const root = createSingleTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root, reactorRoot: join(root, 'backend') });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    assert.equal(targetPlan.targets.length, 1, 'targetPlan must have exactly 1 target for single-target fixture');
    const head = topology.git.commitHash;

    const artifactsDir = join(root, 'deploy/artifacts');
    mkdirSync(artifactsDir, { recursive: true });
    write(root, 'deploy/artifacts/project-topology.json', json(topology));
    write(root, 'deploy/artifacts/multi-target-plan.json', json(targetPlan));

    const singleTarget = targetPlan.targets[0];
    const targetDir = join(artifactsDir, singleTarget.artifactSubdir);
    mkdirSync(targetDir, { recursive: true });

    const javaIndex = {
      formatVersion: '1.0.0',
      targetId: singleTarget.targetId,
      git: { commitHash: head, isClean: true },
      records: [
        {
          moduleId: singleTarget.topologyNodeId,
          relativeFile: `${singleTarget.relativeRoot}/src/main/java/org/example/App.java`.replace(/\\/g, '/'),
          className: 'org.example.App',
          methodName: 'run',
          sourceHash: sha256('test')
        }
      ]
    };
    const javaBytes = json(javaIndex);
    writeFileSync(join(targetDir, 'java-index.json'), javaBytes, 'utf8');
    const evidenceSha256 = sha256(javaBytes);

    const targetManifestWithoutDigest = {
      schemaVersion: '1.0.0',
      targetId: singleTarget.targetId,
      targetKind: singleTarget.targetKind,
      status: 'CONFIRMED',
      git: { commitHash: head, isClean: true },
      topologyNodeId: singleTarget.topologyNodeId,
      relativeRoot: singleTarget.relativeRoot,
      evidenceFile: 'java-index.json',
      evidenceSha256,
      recordCount: 1
    };
    const targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
    const targetManifest = { ...targetManifestWithoutDigest, targetSha256 };
    writeFileSync(join(targetDir, 'target-manifest.json'), json(targetManifest), 'utf8');

    const targetResults = [{
      targetId: singleTarget.targetId,
      targetKind: singleTarget.targetKind,
      status: 'CONFIRMED',
      topologyNodeId: singleTarget.topologyNodeId,
      relativeRoot: singleTarget.relativeRoot,
      artifactDir: singleTarget.artifactSubdir,
      evidenceFile: 'java-index.json',
      evidenceSha256,
      targetSha256
    }];

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      // multiTargetEvidence omitted for single-target
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: head, isClean: true }
    });

    assert.equal(provenance.targetCount, 1);
    assert.equal(provenance.aggregateEvidenceSha256, null);

    const verified = verifyEnterpriseProvenance(provenance, {
      expectedHead: head,
      expectedTopologyHash: topology.topologySha256,
      expectedTargetPlanHash: targetPlan.targetPlanSha256,
      topology,
      targetPlan,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

  await t.test('9. WRONG CONFIRMED = 0 remains true (missing or corrupted aggregate evidence never confirmed)', t => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, targetResults, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const provenance = buildEnterpriseProvenance({
      topology,
      targetPlan,
      multiTargetEvidence,
      targetResults,
      artifactsRoot: artifactsDir,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });

    assert.equal('edges' in provenance, false);

    const tampered = structuredClone(provenance);
    tampered.aggregateEvidenceSha256 = null;
    let confirmedSuccess = false;
    try {
      confirmedSuccess = verifyEnterpriseProvenance(tampered);
    } catch {
      confirmedSuccess = false;
    }
    assert.equal(confirmedSuccess, false, 'Tampered provenance must never pass verification or produce confirmed status');
  });
});
