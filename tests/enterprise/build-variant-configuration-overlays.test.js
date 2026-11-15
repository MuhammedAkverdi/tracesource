import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  discoverProjectTopology,
  loadConfig,
  planTargets,
  resolveBuildVariants,
  verifyBuildVariantPlan,
  BuildVariantError,
  BUILD_VARIANT_ERROR_CODES
} from '../../packages/project-config/src/index.js';
import { traceGenerate } from '../../packages/cli/src/index.js';
import { assembleLocalReport } from '../../packages/cli/src/analyze.js';

const MAVEN_TARGET = 'target:maven-module:org.example:service';
const FRONTEND_TARGET = 'target:frontend-package:frontend-app';

function compare(left, right) { return left < right ? -1 : left > right ? 1 : 0; }
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort(compare).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }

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

function json(value) { return `${JSON.stringify(value, null, 2)}\n`; }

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

function createFixture(t, { variants = defaultVariants(), overlays = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trace-021a-'));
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

function context(root) {
  const topology = discoverProjectTopology({ repositoryRoot: root });
  const targetPlan = planTargets({ topology, repositoryRoot: root });
  return { topology, targetPlan };
}

function resolveFixture(root) {
  const { topology, targetPlan } = context(root);
  const variantPlan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
  return { topology, targetPlan, variantPlan };
}

function narrowPlan(plan, targetId) {
  const target = plan.targets.find(item => item.targetId === targetId);
  assert.ok(target);
  const withoutDigest = { ...structuredClone(plan), targetCount: 1, targets: [structuredClone(target)] };
  delete withoutDigest.targetPlanSha256;
  return { ...withoutDigest, targetPlanSha256: sha256(canonicalJson(withoutDigest)) };
}

function expectCode(fn, code) {
  assert.throws(fn, error => error instanceof BuildVariantError && error.code === code);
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
if (tool === 'JAVA') { const output = args.find(arg => arg.endsWith('.json')) || args.at(-2); write(output, { git: { commitHash: head(), isClean: true }, records: [] }); }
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
    for (const tool of ['npm', 'mvn', 'java']) write(root, `fake-bin/${tool}.cmd`, `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`);
  } else {
    for (const tool of ['npm', 'mvn', 'java']) {
      const path = join(fakeBin, tool);
      write(root, `fake-bin/${tool}`, `#!/bin/sh\nexec node "$(dirname "$0")/fake-tool.cjs" ${tool.toUpperCase()} "$@"\n`);
      spawnSync('chmod', ['+x', path]);
    }
  }
  return fakeBin;
}

test('TRACE-021A deterministic build variants and configuration overlays', async t => {
  await t.test('single verified target resolves one explicit variant', () => {
    const variants = defaultVariants();
    variants.overlays = variants.overlays.filter(item => item.targetId === MAVEN_TARGET);
    variants.variants = variants.variants.filter(item => item.targetId === MAVEN_TARGET);
    variants.selections = variants.selections.filter(item => item.targetId === MAVEN_TARGET);
    const root = createFixture(t, { variants });
    const { topology, targetPlan: fullPlan } = context(root);
    const targetPlan = narrowPlan(fullPlan, MAVEN_TARGET);
    const plan = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    assert.equal(plan.targetCount, 1);
    assert.equal(plan.targets[0].variantId, 'backend-production');
  });

  await t.test('multiple declared variants use only the explicit selection', () => {
    const variants = defaultVariants();
    variants.variants.unshift({ variantId: 'backend-development', targetId: MAVEN_TARGET, kind: 'trace-explicit', name: 'Development', overlays: ['backend-base'] });
    const { variantPlan } = resolveFixture(createFixture(t, { variants }));
    assert.equal(variantPlan.targets.find(item => item.targetId === MAVEN_TARGET).variantId, 'backend-production');
  });

  await t.test('ordered extends overlays merge base first and explicit overlay last', () => {
    const { variantPlan } = resolveFixture(createFixture(t));
    const backend = variantPlan.targets.find(item => item.targetId === MAVEN_TARGET);
    assert.deepEqual(backend.overlayChain.map(item => item.overlayId), ['backend-base', 'backend-prod']);
    assert.deepEqual(backend.effectiveConfiguration.settings, {
      compiler: { release: 21 }, feature: 'production', optimization: true
    });
    assert.deepEqual(backend.effectiveConfiguration.settingSources.find(item => item.path === 'feature'), { path: 'feature', overlayId: 'backend-prod' });
  });

  await t.test('multi-target variants remain isolated and have different effective hashes', () => {
    const { variantPlan } = resolveFixture(createFixture(t));
    assert.equal(variantPlan.targetCount, 2);
    assert.notEqual(variantPlan.targets[0].effectiveConfigurationSha256, variantPlan.targets[1].effectiveConfigurationSha256);
    for (const target of variantPlan.targets) {
      assert.ok(target.overlayChain.every(item => !item.overlayId.startsWith(target.targetId === MAVEN_TARGET ? 'frontend' : 'backend')));
    }
    const changed = resolveFixture(createFixture(t, { overlays: {
      'config/backend-prod.json': json({ version: '1.0.0', settings: { feature: 'production-v2', optimization: true } })
    } })).variantPlan;
    const hashFor = (plan, targetId) => plan.targets.find(item => item.targetId === targetId).effectiveConfigurationSha256;
    assert.notEqual(hashFor(variantPlan, MAVEN_TARGET), hashFor(changed, MAVEN_TARGET));
    assert.equal(hashFor(variantPlan, FRONTEND_TARGET), hashFor(changed, FRONTEND_TARGET));
  });

  await t.test('repeated resolution is byte-identical', () => {
    const root = createFixture(t);
    const { topology, targetPlan } = context(root);
    const first = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    const second = resolveBuildVariants({ repositoryRoot: root, topology, targetPlan });
    assert.equal(JSON.stringify(first), JSON.stringify(second));
    assert.equal(first.variantPlanSha256, second.variantPlanSha256);
  });

  await t.test('Unicode Turkish overlay paths and names are preserved repository-relative', () => {
    const { variantPlan } = resolveFixture(createFixture(t));
    const frontend = variantPlan.targets.find(item => item.targetId === FRONTEND_TARGET);
    assert.equal(frontend.variantName, 'Geliştirme');
    assert.equal(frontend.overlayChain[0].source, 'config/ön-yüz.json');
    assert.ok(!JSON.stringify(frontend).includes('trace-021a-'));
  });

  await t.test('TRACE-020 and MVP configurations without buildVariants stay compatible', () => {
    const root = createFixture(t, { variants: null });
    const { topology, targetPlan } = context(root);
    assert.equal(resolveBuildVariants({ repositoryRoot: root, topology, targetPlan }), null);
  });

  await t.test('secret-like values are omitted while safe structural provenance remains', () => {
    const { variantPlan } = resolveFixture(createFixture(t, { overlays: {
      'config/backend-prod.json': json({ version: '1.0.0', settings: {
        feature: 'production', Authorization: 'Bearer do-not-copy', database: { password: 'do-not-copy-either', pool: 5 }, apiToken: 'hidden'
      } })
    } }));
    const backend = variantPlan.targets.find(item => item.targetId === MAVEN_TARGET);
    const serialized = JSON.stringify(backend);
    assert.ok(!serialized.includes('do-not-copy'));
    assert.equal(backend.effectiveConfiguration.settings.Authorization.protection, 'OMITTED_SENSITIVE_VALUE');
    assert.equal(backend.effectiveConfiguration.settings.database.password.protection, 'OMITTED_SENSITIVE_VALUE');
    assert.ok(backend.effectiveConfiguration.protectedSettings.some(item => item.path === 'apiToken'));
  });

  await t.test('unknown variant fails closed', () => {
    const variants = defaultVariants();
    variants.selections[0].variantId = 'missing';
    const root = createFixture(t, { variants });
    const { topology, targetPlan } = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, topology, targetPlan }), BUILD_VARIANT_ERROR_CODES.VARIANT_UNKNOWN);
  });

  await t.test('ambiguous and missing selections fail closed', () => {
    const ambiguous = defaultVariants();
    ambiguous.selections.push({ ...ambiguous.selections[0] });
    let root = createFixture(t, { variants: ambiguous });
    let ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.SELECTION_AMBIGUOUS);

    const missing = defaultVariants();
    missing.selections = missing.selections.filter(item => item.targetId !== FRONTEND_TARGET);
    root = createFixture(t, { variants: missing });
    ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.SELECTION_MISSING);
  });

  await t.test('duplicate variant and overlay IDs fail closed', () => {
    const duplicateVariant = defaultVariants();
    duplicateVariant.variants.push({ ...duplicateVariant.variants[0] });
    let root = createFixture(t, { variants: duplicateVariant });
    let ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.VARIANT_DUPLICATE_ID);

    const duplicateOverlay = defaultVariants();
    duplicateOverlay.overlays.push({ ...duplicateOverlay.overlays[0] });
    root = createFixture(t, { variants: duplicateOverlay });
    ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.OVERLAY_DUPLICATE_ID);
  });

  await t.test('missing overlay reference and missing overlay file fail closed', () => {
    const missingReference = defaultVariants();
    missingReference.variants[0].overlays = ['does-not-exist'];
    let root = createFixture(t, { variants: missingReference });
    let ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.OVERLAY_MISSING);

    root = createFixture(t, { overlays: { 'config/backend-prod.json': null } });
    ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.SOURCE_MISSING);
  });

  await t.test('cyclic and repeated overlay chains fail closed', () => {
    const cyclic = defaultVariants();
    cyclic.overlays[0].relation = { kind: 'extends', overlayId: 'backend-prod' };
    let root = createFixture(t, { variants: cyclic });
    let ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.OVERLAY_CYCLE);

    const repeated = defaultVariants();
    repeated.variants[0].overlays = ['backend-base', 'backend-prod'];
    root = createFixture(t, { variants: repeated });
    ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.OVERLAY_CONFLICT);
  });

  await t.test('unsupported overlay relations and syntax fail closed', () => {
    const relation = defaultVariants();
    relation.overlays[1].relation.kind = 'includes';
    let root = createFixture(t, { variants: relation });
    let ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.OVERLAY_RELATION_UNSUPPORTED);

    root = createFixture(t, { overlays: { 'config/backend-prod.json': 'version: 1\nsettings:\n  feature: prod\n' } });
    ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.UNSUPPORTED_SYNTAX);
  });

  await t.test('target and cross-target overlay mismatches fail closed', () => {
    const variants = defaultVariants();
    variants.variants[1].overlays = ['backend-base'];
    const root = createFixture(t, { variants });
    const ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH);
  });

  await t.test('machine or environment-dependent selection is rejected', () => {
    const variants = defaultVariants();
    variants.selections[0].fromEnvironment = 'NODE_ENV';
    const root = createFixture(t, { variants });
    const ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.SELECTION_NONDETERMINISTIC);
  });

  await t.test('absolute paths and parent traversal fail closed', () => {
    const absolute = defaultVariants();
    absolute.overlays[0].source = 'C:/machine/config.json';
    let root = createFixture(t, { variants: absolute });
    let ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN);

    const traversal = defaultVariants();
    traversal.overlays[0].source = '../outside.json';
    root = createFixture(t, { variants: traversal });
    ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE);
  });

  await t.test('symlink or junction repository escape fails closed where supported', t2 => {
    const outside = mkdtempSync(join(tmpdir(), 'trace-021a-outside-'));
    t2.after(() => rmSync(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, 'overlay.json'), json({ version: '1.0.0', settings: { mode: 'outside' } }));
    const variants = defaultVariants();
    variants.overlays[0].source = 'config/escape.json';
    const root = createFixture(t, { variants, overlays: { 'config/backend-base.json': null } });
    try {
      symlinkSync(join(outside, 'overlay.json'), join(root, 'config', 'escape.json'), 'file');
    } catch {
      t2.skip('Windows symlink creation is unavailable for the current test token.');
      return;
    }
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'add escape link']);
    const ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE);
  });

  await t.test('dirty repository and exact Git mismatch fail closed', () => {
    const root = createFixture(t);
    const ctx = context(root);
    write(root, 'dirty.txt', 'dirty');
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.REPOSITORY_DIRTY);

    rmSync(join(root, 'dirty.txt'));
    const plan = resolveBuildVariants({ repositoryRoot: root, ...ctx });
    expectCode(() => verifyBuildVariantPlan(plan, { expectedHead: '0'.repeat(40) }), BUILD_VARIANT_ERROR_CODES.COMMIT_MISMATCH);
  });

  await t.test('topology, target-plan, target, and topologyNode bindings fail closed', () => {
    const root = createFixture(t);
    const { topology, targetPlan, variantPlan } = resolveFixture(root);
    expectCode(() => verifyBuildVariantPlan(variantPlan, { expectedTopologyHash: '0'.repeat(64) }), BUILD_VARIANT_ERROR_CODES.TOPOLOGY_MISMATCH);
    expectCode(() => verifyBuildVariantPlan(variantPlan, { expectedTargetPlanHash: '0'.repeat(64) }), BUILD_VARIANT_ERROR_CODES.TARGET_PLAN_MISMATCH);

    const foreign = structuredClone(variantPlan);
    foreign.targets[0].targetId = 'target:maven-module:foreign:foreign';
    foreign.targets.sort((a, b) => compare(a.targetId, b.targetId));
    const noDigest = structuredClone(foreign); delete noDigest.variantPlanSha256;
    foreign.variantPlanSha256 = sha256(canonicalJson(noDigest));
    expectCode(() => verifyBuildVariantPlan(foreign, { targetPlan }), BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH);

    const wrongNode = structuredClone(variantPlan);
    wrongNode.targets[0].topologyNodeId = 'node:foreign';
    const wrongNoDigest = structuredClone(wrongNode); delete wrongNoDigest.variantPlanSha256;
    wrongNode.variantPlanSha256 = sha256(canonicalJson(wrongNoDigest));
    expectCode(() => verifyBuildVariantPlan(wrongNode, { targetPlan }), BUILD_VARIANT_ERROR_CODES.TOPOLOGY_NODE_MISMATCH);
    assert.equal(topology.topologySha256, variantPlan.topologySha256);
  });

  await t.test('effective configuration and overlay source checksum tampering fail closed', () => {
    const root = createFixture(t);
    const { topology, targetPlan, variantPlan } = resolveFixture(root);
    const effectiveTamper = structuredClone(variantPlan);
    effectiveTamper.targets[0].effectiveConfiguration.settings.injected = true;
    expectCode(() => verifyBuildVariantPlan(effectiveTamper), BUILD_VARIANT_ERROR_CODES.EFFECTIVE_CHECKSUM_MISMATCH);

    const sourceTamper = structuredClone(variantPlan);
    sourceTamper.targets[0].overlayChain[0].sourceSha256 = '0'.repeat(64);
    const sourceNoDigest = structuredClone(sourceTamper); delete sourceNoDigest.variantPlanSha256;
    sourceTamper.variantPlanSha256 = sha256(canonicalJson(sourceNoDigest));
    expectCode(() => verifyBuildVariantPlan(sourceTamper, { repositoryRoot: root, topology, targetPlan }), BUILD_VARIANT_ERROR_CODES.SOURCE_CHECKSUM_MISMATCH);
  });

  await t.test('duplicate JSON keys fail closed instead of last-value guessing', () => {
    const root = createFixture(t, { overlays: {
      'config/backend-prod.json': '{"version":"1.0.0","settings":{"mode":"a","mode":"b"}}\n'
    } });
    const ctx = context(root);
    expectCode(() => resolveBuildVariants({ repositoryRoot: root, ...ctx }), BUILD_VARIANT_ERROR_CODES.UNSUPPORTED_SYNTAX);
  });

  await t.test('production multi-target generation emits and verifies isolated variant artifacts', () => {
    const root = createFixture(t);
    const fakeBin = setupMockTools(root);
    const fakeJar = join(root, 'fake-indexer.jar');
    writeFileSync(fakeJar, 'fake jar', 'utf8');
    const delimiter = process.platform === 'win32' ? ';' : ':';
    const result = traceGenerate({
      repositoryRoot: root,
      indexerJar: fakeJar,
      env: { PATH: `${fakeBin}${delimiter}${process.env.PATH}`, TRACE_INDEXER_JAR: fakeJar }
    });
    const artifacts = join(root, 'deploy', 'artifacts');
    assert.ok(result.variantPlan);
    assert.ok(existsSync(join(artifacts, 'build-variants.json')));
    assert.equal(verifyBuildVariantPlan(result.variantPlan, {
      repositoryRoot: root,
      topology: result.topology,
      targetPlan: result.plan,
      expectedHead: result.plan.git.commitHash,
      expectedTopologyHash: result.topology.topologySha256,
      expectedTargetPlanHash: result.plan.targetPlanSha256,
      artifactsRoot: artifacts
    }), true);
    for (const target of result.plan.targets) {
      const resolved = JSON.parse(readFileSync(join(artifacts, target.artifactSubdir, 'resolved-configuration.json'), 'utf8'));
      const evidenceName = target.targetKind === 'maven_module' ? 'java-index.json' : 'manifest.json';
      const evidence = JSON.parse(readFileSync(join(artifacts, target.artifactSubdir, evidenceName), 'utf8'));
      assert.equal(evidence.variant.targetId, target.targetId);
      assert.equal(evidence.variant.effectiveConfigurationSha256, resolved.effectiveConfigurationSha256);
    }

    // Assemble a provenance-valid local report and prove TRACE-021 metadata is
    // validation-only: it adds no application/runtime CONFIRMED edge.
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

    const tampered = structuredClone(result.variantPlan);
    tampered.targets[0].effectiveConfigurationSha256 = '0'.repeat(64);
    writeFileSync(join(artifacts, 'build-variants.json'), json(tampered), 'utf8');
    assert.throws(() => assembleLocalReport(root, loadConfig(root)), error => error.code === 'ERR_TRACE_MANIFEST_INVALID');
  });
});
