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
  planTargets,
  buildMultiTargetEvidence,
  resolveBuildVariants,
  buildEnterpriseProvenance,
  runEnterprisePilotAcceptance,
  verifyEnterprisePilotAcceptance,
  EnterprisePilotAcceptanceError,
  ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES
} from '../../packages/project-config/src/index.js';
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
  const root = mkdtempSync(join(tmpdir(), 'trace-023a-pilot-'));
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
  const root = mkdtempSync(join(tmpdir(), 'trace-023a-single-'));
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

  let multiTargetEvidence = null;
  if (targetPlan.targets.length > 1) {
    multiTargetEvidence = buildMultiTargetEvidence({
      plan: targetPlan,
      targetResults,
      git: { commitHash: head, isClean: true },
      topologySha256: topology.topologySha256
    });
    write(root, 'deploy/artifacts/multi-target-evidence.json', json(multiTargetEvidence));
  }

  const enterpriseProvenance = buildEnterpriseProvenance({
    topology,
    targetPlan,
    multiTargetEvidence,
    variantPlan,
    targetResults,
    artifactsRoot: artifactsDir,
    git: { commitHash: head, isClean: true }
  });
  write(root, 'deploy/artifacts/enterprise-provenance.json', json(enterpriseProvenance));

  // Dual compatibility root artifacts
  const mavenDir = join(artifactsDir, 'targets/maven-module-org.example-service');
  const frontendDir = join(artifactsDir, 'targets/frontend-package-frontend-app');
  if (existsSync(join(mavenDir, 'java-index.json'))) {
    writeFileSync(join(artifactsDir, 'java-index.json'), readFileSync(join(mavenDir, 'java-index.json')));
  }
  if (existsSync(join(frontendDir, 'manifest.json'))) {
    writeFileSync(join(artifactsDir, 'manifest.json'), readFileSync(join(frontendDir, 'manifest.json')));
  }

  return { artifactsDir, targetResults, multiTargetEvidence, enterpriseProvenance };
}

test('TRACE-023A Enterprise Pilot Acceptance Harness', async t => {
  await t.test('1. valid multi-target repository with build variants resolves cleanly and is ACCEPTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({
      repositoryRoot: root,
      topology,
      targetPlan,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir,
      writeArtifact: true
    });

    assert.equal(acceptance.status, 'ACCEPTED');
    assert.deepEqual(acceptance.reasons, []);
    assert.equal(acceptance.targetCount, 2);
    assert.equal(typeof acceptance.acceptanceSha256, 'string');
    assert.match(acceptance.acceptanceSha256, /^[a-f0-9]{64}$/u);

    // Verify all gates pass
    for (const [gateName, gate] of Object.entries(acceptance.gates)) {
      assert.equal(gate.status, 'PASS', `Gate ${gateName} must be PASS`);
      assert.deepEqual(gate.reasonCodes, [], `Gate ${gateName} must have no reason codes`);
    }

    // Verify written artifact on disk
    const onDiskPath = join(artifactsDir, 'enterprise-pilot-acceptance.json');
    assert.ok(existsSync(onDiskPath));

    const verified = verifyEnterprisePilotAcceptance(acceptance, {
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

  await t.test('2. valid multi-target without build variants (TRACE-021 absent) passes with variantPlanSha256: null', () => {
    const root = createMultiTargetFixture(t, { variants: null });
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'ACCEPTED');
    assert.equal(acceptance.prerequisites.variantPlanSha256, null);
    assert.equal(acceptance.gates.buildVariants.status, 'PASS');

    const verified = verifyEnterprisePilotAcceptance(acceptance, {
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

  await t.test('3. legitimate single-target repository passes with aggregateEvidenceSha256: null', () => {
    const root = createSingleTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root, reactorRoot: join(root, 'backend') });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    assert.equal(targetPlan.targets.length, 1);
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'ACCEPTED');
    assert.equal(acceptance.targetCount, 1);
    assert.equal(acceptance.prerequisites.aggregateEvidenceSha256, null);
    assert.equal(acceptance.gates.multiTargetEvidence.status, 'PASS');

    const verified = verifyEnterprisePilotAcceptance(acceptance, {
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });
    assert.equal(verified, true);
  });

  await t.test('4. determinism: repeated runs produce byte-identical acceptance output and identical acceptanceSha256', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({
      repositoryRoot: root,
      topology,
      targetPlan,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    const acceptance1 = runEnterprisePilotAcceptance({ repositoryRoot: root, artifactsRoot: artifactsDir });
    const acceptance2 = runEnterprisePilotAcceptance({ repositoryRoot: root, artifactsRoot: artifactsDir });

    assert.equal(acceptance1.acceptanceSha256, acceptance2.acceptanceSha256);
    assert.equal(canonicalJson(acceptance1), canonicalJson(acceptance2));
  });

  await t.test('5. gate 1 failure: dirty working tree => REJECTED and gitTrust FAIL', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    // Make repository dirty
    write(root, 'dirty-untracked-file.txt', 'dirty content');

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.gitTrust.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.REPOSITORY_DIRTY));

    assert.throws(() => {
      verifyEnterprisePilotAcceptance(acceptance);
    }, error => error instanceof EnterprisePilotAcceptanceError && error.code === ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.REPOSITORY_DIRTY);
  });

  await t.test('6. gate 1 failure: expectedHead mismatch => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    const mismatchedHead = '0000000000000000000000000000000000000000';
    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir,
      expectedHead: mismatchedHead
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.gitTrust.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.COMMIT_MISMATCH));
  });

  await t.test('7. gate 2 failure: tampered topology => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    // Tamper topology
    const tampered = structuredClone(topology);
    tampered.topologySha256 = sha256('tampered-topology');
    write(root, 'deploy/artifacts/project-topology.json', json(tampered));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.topology.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TOPOLOGY_VERIFICATION_FAILED));
  });

  await t.test('8. gate 3 failure: missing target plan => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    rmSync(join(artifactsDir, 'multi-target-plan.json'));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.targetPlan.status, 'FAIL');
  });

  await t.test('9. gate 4 failure: multi-target repository with omitted multiTargetEvidence => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    // Delete multi-target evidence
    rmSync(join(artifactsDir, 'multi-target-evidence.json'));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.multiTargetEvidence.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.MULTI_TARGET_EVIDENCE_REQUIRED));
  });

  await t.test('10. gate 4 failure: tampered aggregate evidence checksum => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, multiTargetEvidence } = simulateArtifacts(root, topology, targetPlan, null);

    const tampered = structuredClone(multiTargetEvidence);
    tampered.aggregateSha256 = sha256('tampered-aggregate');
    write(root, 'deploy/artifacts/multi-target-evidence.json', json(tampered));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.multiTargetEvidence.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.MULTI_TARGET_EVIDENCE_FAILED));
  });

  await t.test('11. gate 5 failure: tampered build variant configuration => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const variantPlan = resolveBuildVariants({
      repositoryRoot: root,
      topology,
      targetPlan,
      git: { commitHash: topology.git.commitHash, isClean: true }
    });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, variantPlan);

    // Tamper resolved configuration on disk
    write(artifactsDir, 'targets/maven-module-org.example-service/resolved-configuration.json', '{"tampered":true}');

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.buildVariants.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.BUILD_VARIANT_VERIFICATION_FAILED));
  });

  await t.test('12. gate 6 failure: missing enterprise provenance => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    rmSync(join(artifactsDir, 'enterprise-provenance.json'));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.enterpriseProvenance.status, 'FAIL');
  });

  await t.test('13. gate 7 failure: target evidence missing on disk => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    rmSync(join(artifactsDir, 'targets/maven-module-org.example-service/java-index.json'));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.targetArtifacts.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_ARTIFACTS_INCOMPLETE));
  });

  await t.test('14. gate 7 failure: target evidence modified on disk => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    write(artifactsDir, 'targets/maven-module-org.example-service/java-index.json', '{"tampered":true}');

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.targetArtifacts.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_INTEGRITY_MISMATCH));
  });

  await t.test('15. gate 8 failure: tampering / synthetic edge injected => REJECTED', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir, enterpriseProvenance } = simulateArtifacts(root, topology, targetPlan, null);

    const tampered = structuredClone(enterpriseProvenance);
    tampered.edges = [{ from: 'mock', to: 'edge' }];
    write(root, 'deploy/artifacts/enterprise-provenance.json', json(tampered));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'REJECTED');
    assert.equal(acceptance.gates.invariants.status, 'FAIL');
    assert.ok(acceptance.reasons.includes(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TAMPERING_DETECTED));
  });

  await t.test('16. tamper resistance: forged status ACCEPTED with recomputed acceptanceSha256 is STILL rejected by deep verifier', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    // Delete evidence file to cause real failure
    rmSync(join(artifactsDir, 'targets/maven-module-org.example-service/java-index.json'));

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });
    assert.equal(acceptance.status, 'REJECTED');

    // Forger changes status to ACCEPTED and passes all gates, recomputing outer acceptanceSha256
    const forged = structuredClone(acceptance);
    forged.status = 'ACCEPTED';
    forged.reasons = [];
    for (const g of Object.values(forged.gates)) {
      g.status = 'PASS';
      g.reasonCodes = [];
    }
    const { acceptanceSha256: _removed, ...withoutDigest } = forged;
    forged.acceptanceSha256 = sha256(canonicalJson(withoutDigest));

    // Deep disk verifier STILL rejects because real files on disk are invalid
    assert.throws(() => {
      verifyEnterprisePilotAcceptance(forged, {
        repositoryRoot: root,
        artifactsRoot: artifactsDir
      });
    });
  });

  await t.test('17. hash tampering: modifying any field without recomputing acceptanceSha256 => FAIL', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    const acceptance = runEnterprisePilotAcceptance({ repositoryRoot: root, artifactsRoot: artifactsDir });
    assert.equal(acceptance.status, 'ACCEPTED');

    const tampered = structuredClone(acceptance);
    tampered.targetCount = 999;

    assert.throws(() => {
      verifyEnterprisePilotAcceptance(tampered);
    }, error => error instanceof EnterprisePilotAcceptanceError && error.code === ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_HASH_MISMATCH);
  });

  await t.test('18. throwOnReject option throws EnterprisePilotAcceptanceError on failure', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    write(root, 'uncommitted.txt', 'dirty');

    assert.throws(() => {
      runEnterprisePilotAcceptance({
        repositoryRoot: root,
        artifactsRoot: artifactsDir,
        throwOnReject: true
      });
    }, error => error instanceof EnterprisePilotAcceptanceError && error.message.includes('ERR_PILOT_ACCEPTANCE_REPOSITORY_DIRTY'));
  });

  await t.test('19. trace analyze validates enterprise-pilot-acceptance.json fail-closed when present', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir,
      writeArtifact: true
    });

    const head = topology.git.commitHash;
    const buildId = 'a'.repeat(64);
    const javaText = JSON.stringify({ git: { commitHash: head, isClean: true }, records: [] });
    writeFileSync(join(artifactsDir, 'java-index.json'), javaText, 'utf8');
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
    writeFileSync(join(artifactsDir, 'manifest.json'), manifestText, 'utf8');
    const identity = { version: 1, buildId, git: manifest.git, manifestSha256: sha256(manifestText) };
    write(root, 'frontend/dist/index.html', `<script id="__trace-build-identity" type="application/json">${JSON.stringify(identity)}</script>`);

    const config = {
      version: '1.0.0',
      frontend: { root: 'frontend', strategy: 'vite' },
      backend: { root: 'backend', strategy: 'maven' },
      artifacts: { outputDir: artifactsDir },
      git: { commitHash: head, isClean: true }
    };

    // Valid report generation succeeds
    const report = assembleLocalReport(root, config);
    assert.ok(report);

    // Tamper enterprise-pilot-acceptance.json on disk
    write(artifactsDir, 'enterprise-pilot-acceptance.json', '{"status":"ACCEPTED","acceptanceSha256":"invalid"}');

    assert.throws(() => {
      assembleLocalReport(root, config);
    });
  });

  await t.test('20. WRONG CONFIRMED = 0 remains absolute: missing requirements never downgraded or guessed', () => {
    const root = createMultiTargetFixture(t);
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ topology, repositoryRoot: root });
    const { artifactsDir } = simulateArtifacts(root, topology, targetPlan, null);

    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir
    });

    assert.equal(acceptance.status, 'ACCEPTED');
    assert.equal('edges' in acceptance, false);
    assert.equal('edges' in (acceptance.prerequisites), false);
  });
});
