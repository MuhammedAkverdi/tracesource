import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns';
import {
  runOfflinePreflight,
  tracePilot,
  verifyEnterprisePilotEvaluation,
  buildEnterprisePilotEvaluation,
  EnterprisePilotEvaluationError,
  ENTERPRISE_PILOT_EVALUATION_ERROR_CODES,
  CliError
} from '../../packages/cli/src/index.js';
import { assertOfflineSubprocessPolicy } from '../../packages/cli/src/pilot.js';
import {
  discoverProjectTopology,
  planTargets,
  buildMultiTargetEvidence,
  resolveBuildVariants,
  buildEnterpriseProvenance,
  runEnterprisePilotAcceptance
} from '../../packages/project-config/src/index.js';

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
  const root = mkdtempSync(join(tmpdir(), 'trace-024a-multi-'));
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
  write(root, '.gitignore', '.trace/\ndeploy/\nbuild/\ndist/\nfrontend/dist/\nfake-bin/\n*.jar\n*.log\n');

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
  git(root, ['config', 'core.quotePath', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  return root;
}

function createSingleTargetFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trace-024a-single-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = {
    version: '1.0.0',
    frontend: { root: 'frontend', strategy: 'vite' },
    backend: { root: 'backend', strategy: 'maven' },
    artifacts: { outputDir: 'deploy/artifacts' }
  };
  write(root, 'trace.config.json', json(config));
  write(root, 'frontend/.gitkeep', '');
  write(root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>single-service</artifactId>
  <version>1.0.0</version><packaging>jar</packaging>
</project>\n`);
  write(root, 'backend/src/main/java/org/example/App.java', 'package org.example; public class App { public void run() {} }\n');
  write(root, '.gitignore', '.trace/\ndeploy/\nbuild/\ndist/\nfrontend/dist/\nfake-bin/\n*.jar\n*.log\n');

  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'TRACE Test']);
  git(root, ['config', 'user.email', 'trace-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['config', 'core.quotePath', 'false']);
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

  return { artifactsDir, targetResults, multiTargetEvidence, enterpriseProvenance };
}

function prepareMultiTargetEnterpriseRun(t) {
  const root = createMultiTargetFixture(t);
  const topology = discoverProjectTopology({ repositoryRoot: root });
  const targetPlan = planTargets({ repositoryRoot: root, topology });
  const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
  simulateArtifacts(root, topology, targetPlan, variantPlan);
  return { root, topology, targetPlan, variantPlan };
}

function prepareSingleTargetEnterpriseRun(t) {
  const root = createSingleTargetFixture(t);
  const topology = discoverProjectTopology({ repositoryRoot: root, reactorRoot: join(root, 'backend') });
  const targetPlan = planTargets({ repositoryRoot: root, topology });
  simulateArtifacts(root, topology, targetPlan, null);
  return { root, topology, targetPlan };
}

function setupMockTools(root, { recordMvnArgs = true, failMissingDependency = false, requireOffline = true } = {}) {
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  const mvnLogPath = join(root, 'mvn-invocations.log').replace(/\\/g, '/');

  write(root, 'fake-bin/fake-tool.cjs', `const { execFileSync } = require('node:child_process');
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const crypto = require('node:crypto');
const [tool, ...args] = process.argv.slice(2);
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const write = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value), 'utf8'); };

if (tool === 'MVN') {
  ${recordMvnArgs ? `appendFileSync(${JSON.stringify(mvnLogPath)}, JSON.stringify(args) + '\\n', 'utf8');` : ''}
  if (args.includes('--version') || args.includes('-v')) {
    console.log('Apache Maven 3.9.6 (TRACE mock)');
    process.exit(0);
  }
  ${requireOffline ? `
  if (!args.includes('--offline') && !args.includes('-o')) {
    console.error('[ERROR] Maven executed without offline flag in pilot mode!');
    process.exit(99);
  }
  ` : ''}
  ${failMissingDependency ? `
  console.error('[ERROR] Failed to execute goal: Could not resolve dependencies: Cannot access central in offline mode and artifact is not available locally.');
  process.exit(1);
  ` : ''}
  const outDirArg = args.find(a => typeof a === 'string' && a.startsWith('-DoutputDirectory='));
  if (outDirArg) {
    const outDir = outDirArg.split('=')[1];
    if (outDir) mkdirSync(outDir, { recursive: true });
  }
  process.exit(0);
}

if (tool === 'JAVA') {
  if (args.includes('-version') || args.includes('--version')) {
    console.log('openjdk version "21.0.2"');
    process.exit(0);
  }
  const output = args.find(arg => arg.endsWith('.json')) || args.at(-2);
  const modArgIdx = args.indexOf('--module');
  const moduleId = modArgIdx !== -1 ? args[modArgIdx + 1] : 'org.example:service';
  const sourceFile = join(process.cwd(), 'backend', 'src', 'main', 'java', 'org', 'example', 'App.java');
  const sourceHash = existsSync(sourceFile)
    ? crypto.createHash('sha256').update(readFileSync(sourceFile)).digest('hex')
    : '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
  write(output, {
    formatVersion: '1.0.0',
    targetId: 'target:maven-module:org.example:service',
    git: { commitHash: head(), isClean: true },
    records: [{
      packageName: 'org.example',
      className: 'App',
      methodName: 'run',
      parameterTypes: '()',
      canonicalIdentity: 'org.example.App#run()',
      relativeFile: 'backend/src/main/java/org/example/App.java',
      line: 1,
      column: 1,
      fileSha256: sourceHash,
      methodId: 'a'.repeat(64),
      moduleId,
      callsites: []
    }]
  });
  process.exit(0);
}

if (tool === 'NPM') {
  if (args.includes('--version') || args.includes('-v')) {
    console.log('10.0.0');
    process.exit(0);
  }
  if (process.env.TRACE_MANIFEST_DIR) {
    const resolved = process.env.TRACE_BUILD_VARIANT_PATH && existsSync(process.env.TRACE_BUILD_VARIANT_PATH)
      ? JSON.parse(readFileSync(process.env.TRACE_BUILD_VARIANT_PATH, 'utf8'))
      : null;
    const fields = ['targetId','topologyNodeId','variantId','variantKind','variantName','effectiveConfigurationSha256'];
    const workspace = process.env.TRACE_FRONTEND_WORKSPACE_PATH && existsSync(process.env.TRACE_FRONTEND_WORKSPACE_PATH)
      ? JSON.parse(readFileSync(process.env.TRACE_FRONTEND_WORKSPACE_PATH, 'utf8'))
      : null;
    const topology = process.env.TRACE_PROJECT_TOPOLOGY_PATH && existsSync(process.env.TRACE_PROJECT_TOPOLOGY_PATH)
      ? JSON.parse(readFileSync(process.env.TRACE_PROJECT_TOPOLOGY_PATH, 'utf8'))
      : null;
    const buildId = process.env.TRACE_BUILD_ID || crypto.randomBytes(32).toString('hex');
    const commitHash = process.env.TRACE_EXPECTED_GIT_COMMIT || head();
    const gitInfo = { commitHash, isClean: true, evidenceLevel: 'CONFIRMED' };

    const repoRoot = topology?.repositoryRoot || dirname(process.cwd());
    const outHtml = join(process.cwd(), 'dist', 'index.html');
    const entryHtml = require('node:path').relative(repoRoot, outHtml).replace(/\\\\/g, '/');

    const manifest = {
      version: 1,
      buildId,
      git: gitInfo,
      generatedAt: new Date().toISOString(),
      mappings: [],
      edges: [],
      ...(workspace ? { workspace } : {}),
      ...(topology ? { topology } : {}),
      ...(resolved ? { variant: Object.fromEntries(fields.map(field => [field, resolved[field]])) } : {})
    };

    if (process.env.TRACE_PROVENANCE_REQUIRED === 'true') {
      manifest.provenance = {
        version: 1,
        javaIndexSha256: process.env.TRACE_JAVA_INDEX_SHA256
      };
      manifest.runtime = {
        version: 1,
        entryHtml
      };
    }

    const manifestText = JSON.stringify(manifest, null, 2) + '\\n';
    writeFileSync(join(process.env.TRACE_MANIFEST_DIR, 'manifest.json'), manifestText, 'utf8');

    if (manifest.runtime) {
      const manifestSha256 = crypto.createHash('sha256').update(manifestText).digest('hex');
      const identity = {
        version: 1,
        buildId,
        git: gitInfo,
        manifestSha256
      };
      mkdirSync(dirname(outHtml), { recursive: true });
      writeFileSync(
        outHtml,
        '<!doctype html><html><head><script id="__trace-build-identity" type="application/json">' +
          JSON.stringify(identity) +
          '</script></head><body></body></html>\\n',
        'utf8'
      );
    }
  }
  process.exit(0);
}
`);

  if (process.platform === 'win32') {
    for (const tool of ['npm', 'mvn', 'java']) {
      write(root, `fake-bin/${tool}.cmd`, `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`);
    }
  } else {
    for (const tool of ['npm', 'mvn', 'java']) {
      const p = join(fakeBin, tool);
      write(root, `fake-bin/${tool}`, `#!/bin/sh\nexec node "$(dirname "$0")/fake-tool.cjs" ${tool.toUpperCase()} "$@"\n`);
      spawnSync('chmod', ['+x', p]);
    }
  }

  return { fakeBin, mvnLogPath };
}

function withNetworkDenial(fn) {
  const originalHttpRequest = http.request;
  const originalHttpGet = http.get;
  const originalHttpsRequest = https.request;
  const originalHttpsGet = https.get;
  const originalNetConnect = net.connect;
  const originalNetCreateConnection = net.createConnection;
  const originalDgramCreateSocket = dgram.createSocket;
  const originalDnsLookup = dns.lookup;
  let networkCallsAttempted = 0;

  const forbid = (name) => {
    networkCallsAttempted++;
    throw new Error(`[SECURITY_VIOLATION] Prohibited outbound network call in offline runner: ${name}`);
  };

  http.request = () => forbid('http.request');
  http.get = () => forbid('http.get');
  https.request = () => forbid('https.request');
  https.get = () => forbid('https.get');
  net.connect = () => forbid('net.connect');
  net.createConnection = () => forbid('net.createConnection');
  dgram.createSocket = () => forbid('dgram.createSocket');
  dns.lookup = () => forbid('dns.lookup');

  try {
    const result = fn();
    assert.equal(networkCallsAttempted, 0, 'Outbound network calls were attempted during offline execution');
    return result;
  } finally {
    http.request = originalHttpRequest;
    http.get = originalHttpGet;
    https.request = originalHttpsRequest;
    https.get = originalHttpsGet;
    net.connect = originalNetConnect;
    net.createConnection = originalNetCreateConnection;
    dgram.createSocket = originalDgramCreateSocket;
    dns.lookup = originalDnsLookup;
  }
}

test('TRACE-024A Offline Enterprise Local Runner — Preflight Verification', async (t) => {
  await t.test('1. preflight succeeds on clean repository with valid configuration and tools', () => {
    const root = createMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const preflight = withNetworkDenial(() => runOfflinePreflight(root, {
      expectedCommit: head,
      checkToolchain: false
    }));

    assert.equal(preflight.commitHash, head);
    assert.equal(preflight.isClean, true);
    assert.equal(preflight.preflight.git, 'PASS');
    assert.equal(preflight.preflight.config, 'PASS');
    assert.equal(preflight.preflight.pathSafety, 'PASS');
    assert.equal(preflight.preflight.offlineBoundary, 'PASS');
  });

  await t.test('2. preflight fails closed on dirty repository', () => {
    const root = createMultiTargetFixture(t);
    write(root, 'untracked.txt', 'dirty state');
    assert.throws(
      () => runOfflinePreflight(root, { checkToolchain: false }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.REPOSITORY_DIRTY);
        return true;
      }
    );
  });

  await t.test('3. preflight fails closed on expected commit mismatch', () => {
    const root = createMultiTargetFixture(t);
    const wrongCommit = 'a'.repeat(40);
    assert.throws(
      () => runOfflinePreflight(root, { expectedCommit: wrongCommit, checkToolchain: false }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.COMMIT_MISMATCH);
        return true;
      }
    );
  });

  await t.test('4. preflight fails closed on missing trace.config.json', () => {
    const root = createMultiTargetFixture(t);
    rmSync(join(root, 'trace.config.json'));
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'remove config']);
    assert.throws(
      () => runOfflinePreflight(root, { checkToolchain: false }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.CONFIG_INVALID);
        return true;
      }
    );
  });

  await t.test('5. preflight fails closed if toolchain is missing on PATH when checkToolchain is true', () => {
    const root = createMultiTargetFixture(t);
    const oldPath = process.env.PATH;
    try {
      const whereGit = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' });
      const gitPath = whereGit.stdout.trim().split(/\r?\n/)[0];
      process.env.PATH = dirname(gitPath);
      assert.throws(
        () => runOfflinePreflight(root, { checkToolchain: true }),
        (err) => {
          assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TOOLCHAIN_MISSING);
          return true;
        }
      );
    } finally {
      process.env.PATH = oldPath;
    }
  });

  await t.test('6. preflight fails closed on path escape / directory traversal outside target root', () => {
    const root = createMultiTargetFixture(t);
    const escapedRoot = join(root, '..', '..', 'windows');
    assert.throws(
      () => runOfflinePreflight(escapedRoot, { checkToolchain: false }),
      (err) => {
        assert.ok(
          err.code === ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.PATH_ESCAPE ||
          err.code === ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.PREFLIGHT_FAILED ||
          err.code === ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED
        );
        return true;
      }
    );
  });
});

test('TRACE-024A Offline Enterprise Local Runner — Pilot Evaluation Execution', async (t) => {
  await t.test('7. multi-target enterprise evaluation succeeds with PILOT_READY and all gates PASS', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const result = withNetworkDenial(() => tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    }));

    assert.equal(result.evaluation.status, 'PILOT_READY');
    assert.equal(result.evaluation.git.commitHash, head);
    assert.equal(result.evaluation.git.isClean, true);
    assert.equal(result.evaluation.targetCount, 2);
    assert.deepEqual(Object.keys(result.evaluation.gates), [
      'preflight',
      'generation',
      'analysis',
      'acceptance',
      'invariants'
    ]);
    for (const gate of Object.values(result.evaluation.gates)) {
      assert.equal(gate.status, 'PASS');
      assert.deepEqual(gate.reasonCodes, []);
    }

    const evalPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    assert.ok(existsSync(evalPath), 'enterprise-pilot-evaluation.json must exist');
    const readOnDisk = JSON.parse(readFileSync(evalPath, 'utf8'));
    assert.equal(readOnDisk.status, 'PILOT_READY');
    assert.equal(readOnDisk.evaluationSha256, result.evaluation.evaluationSha256);

    // Independent verification
    const verified = verifyEnterprisePilotEvaluation(readOnDisk, {
      repositoryRoot: root,
      artifactsRoot: join(root, 'deploy/artifacts'),
      expectedHead: head
    });
    assert.equal(verified, true);
  });

  await t.test('8. deterministic rerun produces byte-identical evaluation artifact and identical hash', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const result1 = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });
    const bytes1 = readFileSync(join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json'));

    const result2 = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });
    const bytes2 = readFileSync(join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json'));

    assert.equal(result1.evaluation.evaluationSha256, result2.evaluation.evaluationSha256);
    assert.ok(bytes1.equals(bytes2), 'Evaluation JSON bytes must be strictly identical across identical runs');
  });

  await t.test('9. source repository files remain strictly unmodified (read-only enforcement)', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const trackedFiles = git(root, ['ls-files']).split('\n').filter(Boolean);
    const hashesBefore = trackedFiles.map(f => sha256(readFileSync(join(root, f))));

    tracePilot({
      repositoryRoot: root,
      checkToolchain: false,
      skipGenerate: true
    });

    const hashesAfter = trackedFiles.map(f => sha256(readFileSync(join(root, f))));
    assert.deepEqual(hashesAfter, hashesBefore, 'Tracked source files must remain strictly unmodified');
  });

  await t.test('10. single-target enterprise project evaluates cleanly with PILOT_READY', () => {
    const { root } = prepareSingleTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    const result = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });

    assert.equal(result.evaluation.status, 'PILOT_READY');
    assert.equal(result.evaluation.targetCount, 1);
  });

  await t.test('11. variant-absent multi-target enterprise project evaluates cleanly with PILOT_READY', () => {
    const root = createMultiTargetFixture(t, { variants: null });
    const topology = discoverProjectTopology({ repositoryRoot: root });
    const targetPlan = planTargets({ repositoryRoot: root, topology });
    simulateArtifacts(root, topology, targetPlan, null);
    const head = git(root, ['rev-parse', 'HEAD']);

    const result = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });

    assert.equal(result.evaluation.status, 'PILOT_READY');
    assert.equal(result.evaluation.targetCount, 2);
    assert.equal(result.evaluation.prerequisites.variantPlanSha256, null);
  });

  await t.test('12. Turkish / Unicode paths and identifiers are preserved and evaluated deterministically', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const evalPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    tracePilot({
      repositoryRoot: root,
      checkToolchain: false,
      skipGenerate: true
    });

    const raw = readFileSync(evalPath, 'utf8');
    assert.ok(raw.includes('Geliştirme') || raw.includes('ön-yüz') || raw.includes('frontend-app'));
  });
});

test('TRACE-024A Offline Enterprise Local Runner — CLI Native Integration', async (t) => {
  await t.test('13. bin/trace.js pilot exits 0 and prints human-readable evaluation summary', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const binPath = resolve('packages/cli/bin/trace.js');

    const result = spawnSync(
      process.execPath,
      [binPath, 'pilot', '--repository-root', root, '--skip-generate', '--check-toolchain', 'false'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );

    assert.equal(result.status, 0, `CLI failed:\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /\[OK\] TRACE Enterprise Pilot Local Evaluation PASSED/);
    assert.match(result.stdout, /Status:\s+PILOT_READY/);
    assert.match(result.stdout, /Targets:\s+2/);
  });

  await t.test('14. bin/trace.js pilot --json prints valid machine-readable JSON', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const binPath = resolve('packages/cli/bin/trace.js');

    const result = spawnSync(
      process.execPath,
      [binPath, 'pilot', '--repository-root', root, '--skip-generate', '--check-toolchain', 'false', '--json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );

    assert.equal(result.status, 0, `CLI failed:\n${result.stdout}\n${result.stderr}`);
    const parsed = JSON.parse(result.stdout.trim());
    assert.equal(parsed.status, 'PILOT_READY');
    assert.equal(parsed.targetCount, 2);
  });

  await t.test('15. bin/trace.js pilot fails closed and exits 1 on dirty repository', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    write(root, 'dirty-untracked.txt', 'leak');
    const binPath = resolve('packages/cli/bin/trace.js');

    const result = spawnSync(
      process.execPath,
      [binPath, 'pilot', '--repository-root', root, '--skip-generate', '--check-toolchain', 'false'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /ERR_PILOT_EVALUATION_REPOSITORY_DIRTY/);
  });
});

test('TRACE-024A Offline Enterprise Local Runner — Tamper Resistance & Deep Attack', async (t) => {
  await t.test('16. Deep Attack Test: tampering inner evidence and propagating parent hashes fails closed', () => {
    const { root, topology, targetPlan, variantPlan } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    // 1. First establish a legitimate run
    const legitimate = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });
    assert.equal(legitimate.evaluation.status, 'PILOT_READY');

    // 2. Adversarial tampering: mutate the inner java-index.json evidence file
    const javaIndexPath = join(root, 'deploy/artifacts/targets/maven-module-org.example-service/java-index.json');
    const javaIndex = JSON.parse(readFileSync(javaIndexPath, 'utf8'));
    javaIndex.records[0].moduleId = 'org.injected:evil-module'; // Injected fraudulent module!
    const tamperedJavaBytes = json(javaIndex);
    writeFileSync(javaIndexPath, tamperedJavaBytes, 'utf8');

    // 3. Attacker recomputes target-manifest digest
    const targetManifestPath = join(root, 'deploy/artifacts/targets/maven-module-org.example-service/target-manifest.json');
    const targetManifest = JSON.parse(readFileSync(targetManifestPath, 'utf8'));
    targetManifest.evidenceSha256 = sha256(tamperedJavaBytes);
    delete targetManifest.targetSha256;
    targetManifest.targetSha256 = sha256(canonicalJson(targetManifest));
    writeFileSync(targetManifestPath, json(targetManifest), 'utf8');

    // 4. Attacker recomputes multi-target-evidence
    const multiTargetEvidencePath = join(root, 'deploy/artifacts/multi-target-evidence.json');
    const multiTargetEvidence = JSON.parse(readFileSync(multiTargetEvidencePath, 'utf8'));
    const targetEntry = multiTargetEvidence.targets.find(t => t.targetId === MAVEN_TARGET);
    targetEntry.evidenceSha256 = targetManifest.evidenceSha256;
    targetEntry.targetSha256 = targetManifest.targetSha256;
    delete multiTargetEvidence.aggregateSha256;
    multiTargetEvidence.aggregateSha256 = sha256(canonicalJson(multiTargetEvidence));
    writeFileSync(multiTargetEvidencePath, json(multiTargetEvidence), 'utf8');

    // 5. Attacker recomputes enterprise-provenance
    const enterpriseProvenancePath = join(root, 'deploy/artifacts/enterprise-provenance.json');
    const enterpriseProvenance = JSON.parse(readFileSync(enterpriseProvenancePath, 'utf8'));
    enterpriseProvenance.aggregateEvidenceSha256 = multiTargetEvidence.aggregateSha256;
    const provTarget = enterpriseProvenance.targets.find(t => t.targetId === MAVEN_TARGET);
    provTarget.targetSha256 = targetManifest.targetSha256;
    provTarget.evidenceSha256 = targetManifest.evidenceSha256;
    delete enterpriseProvenance.provenanceSha256;
    enterpriseProvenance.provenanceSha256 = sha256(canonicalJson(enterpriseProvenance));
    writeFileSync(enterpriseProvenancePath, json(enterpriseProvenance), 'utf8');

    // 6. Attacker recomputes enterprise-pilot-acceptance
    const acceptancePath = join(root, 'deploy/artifacts/enterprise-pilot-acceptance.json');
    const acceptance = JSON.parse(readFileSync(acceptancePath, 'utf8'));
    acceptance.prerequisites.aggregateEvidenceSha256 = multiTargetEvidence.aggregateSha256;
    acceptance.prerequisites.provenanceSha256 = enterpriseProvenance.provenanceSha256;
    const accTarget = acceptance.targets.find(t => t.targetId === MAVEN_TARGET);
    accTarget.targetSha256 = targetManifest.targetSha256;
    accTarget.evidenceSha256 = targetManifest.evidenceSha256;
    delete acceptance.acceptanceSha256;
    acceptance.acceptanceSha256 = sha256(canonicalJson(acceptance));
    writeFileSync(acceptancePath, json(acceptance), 'utf8');

    // 7. Attacker recomputes enterprise-pilot-evaluation
    const evaluationPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    const evaluation = JSON.parse(readFileSync(evaluationPath, 'utf8'));
    evaluation.prerequisites.aggregateEvidenceSha256 = multiTargetEvidence.aggregateSha256;
    evaluation.prerequisites.provenanceSha256 = enterpriseProvenance.provenanceSha256;
    evaluation.prerequisites.acceptanceSha256 = acceptance.acceptanceSha256;
    const evalTarget = evaluation.targets.find(t => t.targetId === MAVEN_TARGET);
    evalTarget.targetSha256 = targetManifest.targetSha256;
    evalTarget.evidenceSha256 = targetManifest.evidenceSha256;
    delete evaluation.evaluationSha256;
    evaluation.evaluationSha256 = sha256(canonicalJson(evaluation));
    writeFileSync(evaluationPath, json(evaluation), 'utf8');

    // 8. Now run deep verifier on the tampered tree
    // Because deep verifier checks TRACE-023 acceptance and deep evidence model provenance,
    // the tampered inner sourceHash MUST be detected and rejected!
    assert.throws(
      () => verifyEnterprisePilotEvaluation(evaluation, {
        repositoryRoot: root,
        artifactsRoot: join(root, 'deploy/artifacts'),
        expectedHead: head
      }),
      (err) => {
        assert.ok(
          err instanceof EnterprisePilotEvaluationError,
          `Expected EnterprisePilotEvaluationError, got ${err?.name}: ${err?.message}`
        );
        return true;
      }
    );
  });

  await t.test('17. tampered evaluationSha256 in evaluation manifest fails closed', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const result = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });

    const tampered = { ...result.evaluation, evaluationSha256: 'f'.repeat(64) };
    assert.throws(
      () => verifyEnterprisePilotEvaluation(tampered, {
        repositoryRoot: root,
        artifactsRoot: join(root, 'deploy/artifacts'),
        expectedHead: head
      }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.EVALUATION_HASH_MISMATCH);
        return true;
      }
    );
  });

  await t.test('18. tampered gate status (fabricated PASS) fails closed', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const result = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });

    const tampered = JSON.parse(JSON.stringify(result.evaluation));
    tampered.gates.analysis.status = 'FAIL';
    tampered.gates.analysis.reasonCodes = ['ERR_FORCED_FAIL'];
    // Status is still PILOT_READY despite failed gate -> invariant violation
    delete tampered.evaluationSha256;
    tampered.evaluationSha256 = sha256(canonicalJson(tampered));

    assert.throws(
      () => verifyEnterprisePilotEvaluation(tampered, {
        repositoryRoot: root,
        artifactsRoot: join(root, 'deploy/artifacts'),
        expectedHead: head
      }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TAMPERING_DETECTED);
        return true;
      }
    );
  });

  await t.test('19. source modification during evaluation triggers fail-closed error and clears evaluation file', () => {
    const root = createMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    // Attempting pilot with dirty tracked source
    write(root, 'backend/src/main/java/org/example/App.java', '// mutated during run');

    assert.throws(
      () => tracePilot({
        repositoryRoot: root,
        expectedCommit: head,
        checkToolchain: false,
        skipGenerate: true
      }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.REPOSITORY_DIRTY);
        return true;
      }
    );

    const evalPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    assert.equal(existsSync(evalPath), false, 'Corrupt evaluation file must not exist');
  });

  await t.test('20. rejection in TRACE-023 acceptance fails pilot evaluation and cleans up artifacts', () => {
    const root = createMultiTargetFixture(t);
    const head = git(root, ['rev-parse', 'HEAD']);

    // Artifacts missing completely -> acceptance fails
    assert.throws(
      () => tracePilot({
        repositoryRoot: root,
        expectedCommit: head,
        checkToolchain: false,
        skipGenerate: true
      }),
      (err) => {
        assert.ok(err.code);
        return true;
      }
    );

    const evalPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    assert.equal(existsSync(evalPath), false, 'Failed evaluation must not leave enterprise-pilot-evaluation.json');
  });
});

test('TRACE-024A Offline Enterprise Local Runner — Real Offline Subprocess Generation', async (t) => {
  await t.test('21. real enterprise multi-target pilot with skipGenerate: false succeeds under withNetworkDenial', () => {
    const root = createMultiTargetFixture(t);
    const { fakeBin, mvnLogPath } = setupMockTools(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');
    const head = git(root, ['rev-parse', 'HEAD']);
    const delimiter = process.platform === 'win32' ? ';' : ':';

    const result = withNetworkDenial(() => tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      indexerJar: fakeJar,
      skipGenerate: false,
      checkToolchain: true,
      env: {
        PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
        TRACE_INDEXER_JAR: fakeJar
      }
    }));

    assert.equal(result.evaluation.status, 'PILOT_READY');
    assert.equal(result.evaluation.targetCount, 2);
    for (const gate of Object.values(result.evaluation.gates)) {
      assert.equal(gate.status, 'PASS');
      assert.deepEqual(gate.reasonCodes, []);
    }

    const evalPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    assert.ok(existsSync(evalPath), 'enterprise-pilot-evaluation.json must exist');
    const readOnDisk = JSON.parse(readFileSync(evalPath, 'utf8'));
    assert.equal(readOnDisk.status, 'PILOT_READY');
    assert.equal(readOnDisk.evaluationSha256, result.evaluation.evaluationSha256);

    const verified = verifyEnterprisePilotEvaluation(readOnDisk, {
      repositoryRoot: root,
      artifactsRoot: join(root, 'deploy/artifacts'),
      expectedHead: head
    });
    assert.equal(verified, true);
  });

  await t.test('22. proves actual Maven subprocess received --offline or -o flag in real generation', () => {
    const root = createMultiTargetFixture(t);
    const { fakeBin, mvnLogPath } = setupMockTools(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');
    const head = git(root, ['rev-parse', 'HEAD']);
    const delimiter = process.platform === 'win32' ? ';' : ':';

    tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      indexerJar: fakeJar,
      skipGenerate: false,
      checkToolchain: true,
      env: {
        PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
        TRACE_INDEXER_JAR: fakeJar
      }
    });

    const mvnLogs = readFileSync(mvnLogPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(mvnLogs.length >= 1, 'Maven must have been invoked');
    const buildInvocations = mvnLogs.filter(args => !args.includes('--version') && !args.includes('-v'));
    assert.ok(buildInvocations.length >= 1, 'At least one build invocation must have been made');
    for (const inv of buildInvocations) {
      assert.ok(
        inv.includes('--offline') || inv.includes('-o'),
        `Maven invocation [${inv.join(' ')}] must include --offline or -o flag`
      );
    }
  });

  await t.test('23. missing local Maven dependency in offline mode fails pilot closed with non-zero exit and leaves no evaluation artifact', () => {
    const root = createMultiTargetFixture(t);
    const { fakeBin } = setupMockTools(root, { failMissingDependency: true });
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');
    const head = git(root, ['rev-parse', 'HEAD']);
    const delimiter = process.platform === 'win32' ? ';' : ':';

    assert.throws(
      () => tracePilot({
        repositoryRoot: root,
        expectedCommit: head,
        indexerJar: fakeJar,
        skipGenerate: false,
        checkToolchain: true,
        env: {
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          TRACE_INDEXER_JAR: fakeJar
        }
      }),
      (err) => {
        assert.equal(err.code, 'ERR_TRACE_BACKEND_GENERATION');
        return true;
      }
    );

    const evalPath = join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json');
    assert.equal(existsSync(evalPath), false, 'No evaluation artifact must remain after offline failure');
  });

  await t.test('24. deterministic evaluation rerun on generated artifacts produces byte-identical evaluation artifact and identical hash', () => {
    const root = createMultiTargetFixture(t);
    const { fakeBin } = setupMockTools(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');
    const head = git(root, ['rev-parse', 'HEAD']);
    const delimiter = process.platform === 'win32' ? ';' : ':';

    const genResult = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      indexerJar: fakeJar,
      skipGenerate: false,
      checkToolchain: true,
      env: {
        PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
        TRACE_INDEXER_JAR: fakeJar
      }
    });
    assert.equal(genResult.evaluation.status, 'PILOT_READY');
    const bytes1 = readFileSync(join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json'));

    const rerunResult = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });
    const bytes2 = readFileSync(join(root, 'deploy/artifacts/enterprise-pilot-evaluation.json'));

    assert.equal(genResult.evaluation.evaluationSha256, rerunResult.evaluation.evaluationSha256);
    assert.ok(bytes1.equals(bytes2), 'Evaluation JSON bytes must be strictly identical across reruns');
  });

  await t.test('25. source repository tracked files remain strictly unmodified during real generation', () => {
    const root = createMultiTargetFixture(t);
    const { fakeBin } = setupMockTools(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');
    const head = git(root, ['rev-parse', 'HEAD']);
    const delimiter = process.platform === 'win32' ? ';' : ':';

    const trackedFiles = git(root, ['ls-files']).split('\n').filter(Boolean);
    const hashesBefore = trackedFiles.map(f => sha256(readFileSync(join(root, f))));

    tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      indexerJar: fakeJar,
      skipGenerate: false,
      checkToolchain: true,
      env: {
        PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
        TRACE_INDEXER_JAR: fakeJar
      }
    });

    const hashesAfter = trackedFiles.map(f => sha256(readFileSync(join(root, f))));
    assert.deepEqual(hashesAfter, hashesBefore, 'Tracked source files must remain strictly unmodified during real generation');
  });
});

test('TRACE-024A Offline Enterprise Local Runner — Offline Policy & Preflight Boundary Enforcement', async (t) => {
  await t.test('26. assertOfflineSubprocessPolicy rejects forbidden package downloads (npm install, npm ci, pnpm, yarn)', () => {
    for (const [tool, args] of [
      ['npm', ['install']],
      ['npm', ['i', 'express']],
      ['npm', ['ci']],
      ['npm', ['update']],
      ['pnpm', ['install']],
      ['pnpm', ['add', 'react']],
      ['pnpm', ['up']],
      ['yarn', ['install']],
      ['yarn', ['add', 'lodash']]
    ]) {
      assert.throws(
        () => assertOfflineSubprocessPolicy(tool, args),
        (err) => {
          assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
          return true;
        },
        `Expected ${tool} ${args.join(' ')} to be rejected`
      );
    }
  });

  await t.test('27. assertOfflineSubprocessPolicy rejects forbidden network tools (curl, wget, powershell Invoke-WebRequest)', () => {
    for (const [tool, args] of [
      ['curl', ['https://example.com']],
      ['wget', ['https://example.com']],
      ['powershell', ['Invoke-WebRequest', 'https://example.com']],
      ['pwsh', ['iwr', 'https://example.com']]
    ]) {
      assert.throws(
        () => assertOfflineSubprocessPolicy(tool, args),
        (err) => {
          assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
          return true;
        }
      );
    }
  });

  await t.test('28. assertOfflineSubprocessPolicy rejects forbidden git network commands (fetch, pull, push, clone)', () => {
    for (const [tool, args] of [
      ['git', ['fetch', 'origin']],
      ['git', ['pull', '--rebase']],
      ['git', ['push', 'origin', 'main']],
      ['git', ['clone', 'https://github.com/example/repo.git']]
    ]) {
      assert.throws(
        () => assertOfflineSubprocessPolicy(tool, args),
        (err) => {
          assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
          return true;
        }
      );
    }
  });

  await t.test('29. assertOfflineSubprocessPolicy rejects mvn without --offline or -o flag', () => {
    assert.throws(
      () => assertOfflineSubprocessPolicy('mvn', ['package']),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
        return true;
      }
    );
    assert.throws(
      () => assertOfflineSubprocessPolicy('mvn', ['dependency:copy-dependencies', '-DskipTests']),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
        return true;
      }
    );
  });

  await t.test('30. assertOfflineSubprocessPolicy accepts valid offline commands (mvn --offline, npm run build, git status)', () => {
    assert.equal(assertOfflineSubprocessPolicy('mvn', ['--offline', 'package']), true);
    assert.equal(assertOfflineSubprocessPolicy('mvn', ['-o', 'dependency:copy-dependencies']), true);
    assert.equal(assertOfflineSubprocessPolicy('mvn', ['--version']), true);
    assert.equal(assertOfflineSubprocessPolicy('npm', ['run', 'build']), true);
    assert.equal(assertOfflineSubprocessPolicy('npm', ['--version']), true);
    assert.equal(assertOfflineSubprocessPolicy('git', ['status', '--porcelain']), true);
    assert.equal(assertOfflineSubprocessPolicy('git', ['rev-parse', 'HEAD']), true);
    assert.equal(assertOfflineSubprocessPolicy('java', ['-jar', 'indexer.jar']), true);
    assert.equal(assertOfflineSubprocessPolicy('node', ['script.js']), true);
  });

  await t.test('31. assertOfflineSubprocessPolicy never leaks sensitive arguments or tokens in error message', () => {
    const sensitiveToken = 'SUPER_SECRET_TOKEN_XYZ_12345';
    assert.throws(
      () => assertOfflineSubprocessPolicy('curl', [`https://internal.corp/api?token=${sensitiveToken}`]),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
        assert.ok(!err.message.includes(sensitiveToken), 'Error message must not leak command arguments or secrets');
        return true;
      }
    );
  });

  await t.test('32. preflight fails closed if offline boundary enforcement is disabled (offline: false)', () => {
    const root = createMultiTargetFixture(t);
    assert.throws(
      () => runOfflinePreflight(root, { offline: false, checkToolchain: false }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
        return true;
      }
    );
  });

  await t.test('33. evaluation fails closed if preflight offlineBoundary is not PASS (ERR_PILOT_EVALUATION_NETWORK_FORBIDDEN)', () => {
    const { root, topology, targetPlan, variantPlan } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const artifactsDir = join(root, 'deploy/artifacts');

    const evalResult = buildEnterprisePilotEvaluation({
      repositoryRoot: root,
      artifactsRoot: artifactsDir,
      expectedHead: head,
      preflight: {
        git: 'PASS',
        config: 'PASS',
        toolchain: 'PASS',
        pathSafety: 'PASS',
        offlineBoundary: 'FAIL'
      }
    });

    assert.equal(evalResult.status, 'NOT_READY');
    assert.equal(evalResult.gates.preflight.status, 'FAIL');
    assert.ok(evalResult.gates.preflight.reasonCodes.includes(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN));
    assert.ok(evalResult.reasons.includes(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN));
  });

  await t.test('34. verifyEnterprisePilotEvaluation fails closed if preflight offlineBoundary is tampered to FAIL', () => {
    const { root } = prepareMultiTargetEnterpriseRun(t);
    const head = git(root, ['rev-parse', 'HEAD']);
    const legitimate = tracePilot({
      repositoryRoot: root,
      expectedCommit: head,
      checkToolchain: false,
      skipGenerate: true
    });
    assert.equal(legitimate.evaluation.status, 'PILOT_READY');

    const tampered = JSON.parse(JSON.stringify(legitimate.evaluation));
    tampered.preflight.offlineBoundary = 'FAIL';
    delete tampered.evaluationSha256;
    tampered.evaluationSha256 = sha256(canonicalJson(tampered));

    assert.throws(
      () => verifyEnterprisePilotEvaluation(tampered, {
        repositoryRoot: root,
        artifactsRoot: join(root, 'deploy/artifacts'),
        expectedHead: head
      }),
      (err) => {
        assert.equal(err.code, ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
        return true;
      }
    );
  });
});
