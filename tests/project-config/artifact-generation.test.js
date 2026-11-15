import test from 'node:test';
import assert from 'node:assert/strict';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function demoConfig() {
    return {
        version: '1.0.0',
        frontend: { root: 'apps/demo-frontend', strategy: 'vite' },
        backend: { root: 'apps/demo-backend', strategy: 'maven' },
        artifacts: { outputDir: 'deploy/artifacts' }
    };
}

function alternateConfig() {
    return {
        version: '1.0.0',
        frontend: { root: 'projects/Frontend İ UI', strategy: 'vite' },
        backend: { root: 'projects/Backend İ API', strategy: 'maven' },
        artifacts: { outputDir: 'TRACE İ outputs/final artifacts' }
    };
}

function git(repositoryRoot, args) {
    return execFileSync('git', args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
}

function copySourceFile(repositoryRoot, relativePath) {
    const destination = join(repositoryRoot, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(sourceRoot, relativePath), destination);
}

function writeTrackedDirectory(repositoryRoot, relativePath) {
    const directory = join(repositoryRoot, relativePath);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, '.gitkeep'), '');
}

function createFixture({ config = alternateConfig(), rawConfig, staleArtifacts = false, dirty = false } = {}) {
    const repositoryRoot = mkdtempSync(join(tmpdir(), 'TRACE 009D İ Project-'));

    for (const relativePath of [
        'apps/demo-frontend',
        'apps/demo-backend',
        'projects/Frontend İ UI',
        'projects/Backend İ API/src/main/java'
    ]) {
        writeTrackedDirectory(repositoryRoot, relativePath);
    }
    const pom = artifactId => `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example.fixture</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>1.0.0</version>
</project>\n`;
    writeFileSync(join(repositoryRoot, 'pom.xml'), pom('root'));
    writeFileSync(join(repositoryRoot, 'apps', 'demo-backend', 'pom.xml'), pom('demo-backend'));
    writeFileSync(join(repositoryRoot, 'projects', 'Backend İ API', 'pom.xml'), pom('unicode-backend'));
    writeFileSync(join(repositoryRoot, 'README.md'), 'TRACE-009D fixture\n');
    writeFileSync(
        join(repositoryRoot, '.gitignore'),
        [
            'build/',
            'target/',
            'apps/demo-backend/build/',
            'projects/Backend İ API/build/',
            'deploy/artifacts/',
            'TRACE İ outputs/',
            '**/dist/'
        ].join('\n') + '\n'
    );

    for (const relativePath of [
        'scripts/validate-project-config.mjs',
        'scripts/trace-project-config.ps1',
        'scripts/generate-java-index.ps1',
        'scripts/generate-trace-artifacts.ps1',
        'scripts/verify-runtime-provenance.mjs',
        'packages/project-config/package.json',
        'packages/project-config/src/index.js',
        'packages/project-config/src/maven-build-graph.js',
        'packages/project-config/src/frontend-workspace.js',
        'packages/project-config/src/project-topology.js',
        'packages/project-config/src/multi-target.js',
        'packages/project-config/src/build-variants.js',
        'packages/project-config/src/enterprise-provenance.js',
        'packages/project-config/src/enterprise-pilot-acceptance.js',
        'packages/project-config/src/enterprise-pilot-evaluation.js',
        'packages/evidence-model/package.json',
        'packages/evidence-model/src/index.js',
        'packages/evidence-model/src/language-neutral-ir.js',
        'packages/evidence-model/src/provenance.js'
    ]) {
        copySourceFile(repositoryRoot, relativePath);
    }

    if (rawConfig !== undefined) {
        writeFileSync(join(repositoryRoot, 'trace.config.json'), rawConfig);
    } else if (config !== null) {
        writeFileSync(join(repositoryRoot, 'trace.config.json'), JSON.stringify(config, null, 2));
    }

    const fakeBin = join(repositoryRoot, 'fake-bin');
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(
        join(fakeBin, 'fake-tool.cjs'),
        String.raw`const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { appendFileSync, mkdirSync, realpathSync, writeFileSync } = require('node:fs');
const { dirname, join, relative } = require('node:path');
const [tool, ...args] = process.argv.slice(2);
const logPath = process.env.TRACE_FIXTURE_LOG;
mkdirSync(dirname(logPath), { recursive: true });
appendFileSync(logPath, JSON.stringify({
  tool,
  cwd: process.cwd(),
  args,
  manifestDir: process.env.TRACE_MANIFEST_DIR || null,
  artifactsDir: process.env.TRACE_ARTIFACTS_DIR || null,
  javaIndexPath: process.env.TRACE_JAVA_INDEX_PATH || null,
  tokenIsValidShape: /^[0-9a-f]{64}$/.test(process.env.TRACE_ACCESS_TOKEN || '')
}) + '\n', 'utf8');

function head() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}
function manifest(commit = head()) {
  return {
    version: 1,
    buildId: process.env.TRACE_BUILD_ID,
    git: { commitHash: commit, isClean: true, evidenceLevel: 'CONFIRMED' },
    mappings: [],
    edges: [],
    provenance: { version: 1, javaIndexSha256: process.env.TRACE_JAVA_INDEX_SHA256 },
    runtime: {
      version: 1,
      entryHtml: relative(
        realpathSync.native(process.env.TRACE_TEST_REPOSITORY_ROOT),
        join(realpathSync.native(process.cwd()), 'dist', 'index.html')
      )
    }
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
  const mode = process.env.TRACE_TEST_FRONTEND_MODE || 'success';
  if (mode === 'fail') process.exit(31);
  if (mode === 'missing') process.exit(0);
  if (mode === 'malformed') writeJson(output, '{not-json');
  else {
    const value = mode === 'mismatch' ? manifest('0'.repeat(40)) : manifest();
    const manifestText = JSON.stringify(value);
    writeJson(output, manifestText);
    const runtimeIdentity = {
      version: 1,
      buildId: value.buildId,
      git: value.git,
      manifestSha256: createHash('sha256').update(manifestText, 'utf8').digest('hex')
    };
    writeJson(
      join(process.cwd(), 'dist', 'index.html'),
      '<!doctype html><script id="__trace-build-identity" type="application/json">'
        + JSON.stringify(runtimeIdentity)
        + '</script>'
    );
  }
  if (mode === 'head-change') {
    execFileSync('git', ['commit', '--allow-empty', '-m', 'change head during generation'], { stdio: 'ignore' });
  }
  if (mode === 'dirty-change') {
    writeFileSync(join(process.env.TRACE_TEST_REPOSITORY_ROOT, 'during-generation-dirty.txt'), 'dirty\n');
  }
}

if (tool === 'MVN') {
  mkdirSync(join(process.env.TRACE_TEST_BACKEND_ROOT, 'build', 'deps'), { recursive: true });
  const indexerTarget = join(process.cwd(), 'services', 'java-indexer', 'target');
  mkdirSync(indexerTarget, { recursive: true });
  writeFileSync(join(indexerTarget, 'java-indexer-1.0.0.jar'), 'fixture', 'utf8');
  if (process.env.TRACE_TEST_BACKEND_MODE === 'maven-fail') process.exit(41);
}

if (tool === 'JAVA') {
  const output = args.at(-2);
  const mode = process.env.TRACE_TEST_BACKEND_MODE || 'success';
  if (mode === 'fail') process.exit(42);
  if (mode === 'missing') process.exit(0);
  if (mode === 'malformed') writeJson(output, '{not-json');
  else if (mode === 'mismatch') writeJson(output, javaIndex('f'.repeat(40)));
  else writeJson(output, javaIndex());
}
`);
    for (const tool of ['npm', 'mvn', 'java']) {
        writeFileSync(
            join(fakeBin, `${tool}.cmd`),
            `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`
        );
    }

    git(repositoryRoot, ['init']);
    git(repositoryRoot, ['config', 'user.name', 'TRACE Test']);
    git(repositoryRoot, ['config', 'user.email', 'trace-test@example.invalid']);
    git(repositoryRoot, ['add', '.']);
    git(repositoryRoot, ['commit', '-m', 'Create TRACE-009D fixture']);

    if (staleArtifacts && config !== null) {
        const output = join(repositoryRoot, config.artifacts.outputDir);
        mkdirSync(output, { recursive: true });
        writeFileSync(join(output, 'manifest.json'), '{"stale":true}\n');
        writeFileSync(join(output, 'java-index.json'), '{"stale":true}\n');
    }
    if (dirty) {
        writeFileSync(join(repositoryRoot, 'dirty-untracked.txt'), 'dirty\n');
    }

    return repositoryRoot;
}

function runGeneration(repositoryRoot, config = alternateConfig(), modes = {}) {
    return spawnSync(
        'powershell',
        [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(repositoryRoot, 'scripts', 'generate-trace-artifacts.ps1')
        ],
        {
            cwd: repositoryRoot,
            encoding: 'utf8',
            env: {
                ...process.env,
                PATH: `${join(repositoryRoot, 'fake-bin')}${delimiter}${process.env.PATH}`,
                TRACE_FIXTURE_LOG: join(repositoryRoot, 'build', 'tools.log'),
                TRACE_TEST_REPOSITORY_ROOT: repositoryRoot,
                TRACE_TEST_BACKEND_ROOT: join(repositoryRoot, config.backend.root),
                TRACE_TEST_FRONTEND_MODE: modes.frontend || 'success',
                TRACE_TEST_BACKEND_MODE: modes.backend || 'success'
            }
        }
    );
}

function records(repositoryRoot) {
    const path = join(repositoryRoot, 'build', 'tools.log');
    if (!existsSync(path)) return [];
    const text = readFileSync(path, 'utf8').trim();
    return text ? text.split(/\r?\n/u).map((line) => JSON.parse(line)) : [];
}

function artifactPaths(repositoryRoot, config) {
    const output = join(repositoryRoot, config.artifacts.outputDir);
    return {
        output,
        manifest: join(output, 'manifest.json'),
        javaIndex: join(output, 'java-index.json')
    };
}

function assertSuccess(result) {
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

function assertFailure(result) {
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
}

function assertNoFinalPair(repositoryRoot, config) {
    const paths = artifactPaths(repositoryRoot, config);
    assert.equal(existsSync(paths.manifest), false);
    assert.equal(existsSync(paths.javaIndex), false);
}

function removeFixture(repositoryRoot) {
    const expectedPrefix = join(tmpdir(), 'TRACE 009D İ Project-');
    if (repositoryRoot.startsWith(expectedPrefix)) {
        rmSync(repositoryRoot, { recursive: true, force: true });
    }
}

test('TRACE-009D generic artifact generation', async (t) => {
    await t.test('1 current demo configuration generates both artifacts', (t) => {
        const config = demoConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config);
        assertSuccess(result);
        const paths = artifactPaths(repositoryRoot, config);
        assert.ok(existsSync(paths.manifest));
        assert.ok(existsSync(paths.javaIndex));
    });

    await t.test('2 configured frontend root drives the frontend tool cwd', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        assertSuccess(runGeneration(repositoryRoot, config));
        const npm = records(repositoryRoot).find((record) => record.tool === 'NPM');
        assert.equal(npm.cwd, realpathSync.native(join(repositoryRoot, config.frontend.root)));
        assert.deepEqual(npm.args, ['run', 'build']);
    });

    await t.test('3 configured backend root drives Maven and Java arguments', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        assertSuccess(runGeneration(repositoryRoot, config));
        const toolRecords = records(repositoryRoot);
        const backendRoot = realpathSync.native(join(repositoryRoot, config.backend.root));
        assert.ok(toolRecords.some((record) => record.tool === 'MVN' && record.args.includes(join(backendRoot, 'pom.xml'))));
        assert.ok(toolRecords.some((record) => record.tool === 'JAVA' && record.args.includes(backendRoot)));
    });

    await t.test('4 configured artifact output receives the promoted pair', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        assertSuccess(runGeneration(repositoryRoot, config));
        const paths = artifactPaths(repositoryRoot, config);
        assert.ok(existsSync(paths.manifest));
        assert.ok(existsSync(paths.javaIndex));
        assert.equal(existsSync(join(repositoryRoot, 'deploy', 'artifacts', 'manifest.json')), false);
    });

    await t.test('5 configured paths containing spaces are passed as single arguments', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        assertSuccess(runGeneration(repositoryRoot, config));
        const java = records(repositoryRoot).find((record) => record.tool === 'JAVA');
        assert.ok(java.args.includes(realpathSync.native(join(repositoryRoot, config.backend.root))));
        assert.ok(java.args.at(-2).startsWith(realpathSync.native(join(repositoryRoot, config.artifacts.outputDir))));
    });

    await t.test('6 Unicode paths round-trip through PowerShell and native tools', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        assertSuccess(runGeneration(repositoryRoot, config));
        const serialized = JSON.stringify(records(repositoryRoot));
        assert.ok(serialized.includes('İ'));
        assert.ok(!serialized.includes('�'));
        assert.ok(records(repositoryRoot).some((record) => record.args.includes(realpathSync.native(repositoryRoot))));
    });

    await t.test('7 stale demo paths are never fallback locations', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        assertSuccess(runGeneration(repositoryRoot, config));
        const serialized = JSON.stringify(records(repositoryRoot));
        assert.ok(!serialized.includes('apps\\demo-frontend'));
        assert.ok(!serialized.includes('apps\\demo-backend'));
        assert.ok(!serialized.includes('deploy\\artifacts'));
        assert.equal(existsSync(join(repositoryRoot, 'deploy', 'artifacts')), false);
    });

    await t.test('8 missing config fails before build or index tools run', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config: null });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config);
        assertFailure(result);
        assert.match(result.stderr, /ERR_CONFIG_MISSING_FILE/);
        assert.deepEqual(records(repositoryRoot), []);
    });

    await t.test('9 invalid config fails before build or index tools run', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ rawConfig: '{"version":' });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config);
        assertFailure(result);
        assert.match(result.stderr, /ERR_CONFIG_INVALID_JSON/);
        assert.deepEqual(records(repositoryRoot), []);
    });

    await t.test('10 dirty repository refuses CONFIRMED artifact generation', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config, dirty: true, staleArtifacts: true });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config);
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_REPOSITORY_DIRTY/);
        assert.deepEqual(records(repositoryRoot), []);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('11 frontend command failure returns non-zero', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { frontend: 'fail' });
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_FRONTEND_GENERATION/);
        assert.ok(records(repositoryRoot).some((record) => record.tool === 'JAVA'));
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('12 backend command failure returns non-zero before frontend generation', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { backend: 'fail' });
        assertFailure(result);
        assert.equal(records(repositoryRoot).some((record) => record.tool === 'NPM'), false);
        assert.ok(records(repositoryRoot).some((record) => record.tool === 'JAVA'));
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('13 missing manifest after a successful frontend command fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { frontend: 'missing' });
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_MANIFEST_MISSING/);
        assert.ok(records(repositoryRoot).some((record) => record.tool === 'JAVA'));
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('14 missing Java index after a successful Java command fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { backend: 'missing' });
        assertFailure(result);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('15 malformed manifest fails after backend generation without promotion', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { frontend: 'malformed' });
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_MANIFEST_MALFORMED/);
        assert.ok(records(repositoryRoot).some((record) => record.tool === 'JAVA'));
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('16 malformed Java index fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { backend: 'malformed' });
        assertFailure(result);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('17 manifest commit mismatch fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { frontend: 'mismatch' });
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_ARTIFACT_COMMIT_MISMATCH/);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('18 Java index commit mismatch fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { backend: 'mismatch' });
        assertFailure(result);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('19 repository HEAD change during generation fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { frontend: 'head-change' });
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_HEAD_CHANGED/);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('20 repository becoming dirty during generation fails closed', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { frontend: 'dirty-change' });
        assertFailure(result);
        assert.match(result.stderr, /ERR_TRACE_REPOSITORY_DIRTY/);
        assertNoFinalPair(repositoryRoot, config);
    });

    await t.test('21 partial failure invalidates a pre-existing stale pair', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config, staleArtifacts: true });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config, { backend: 'fail' });
        assertFailure(result);
        assertNoFinalPair(repositoryRoot, config);
        assert.equal(readdirSync(artifactPaths(repositoryRoot, config).output).some((name) => name.startsWith('.trace-generation-')), false);
    });

    await t.test('22 successful generation promotes exactly the usable required artifact files', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runGeneration(repositoryRoot, config);
        assertSuccess(result);
        const paths = artifactPaths(repositoryRoot, config);
        const head = git(repositoryRoot, ['rev-parse', 'HEAD']);
        const manifest = JSON.parse(readFileSync(paths.manifest, 'utf8'));
        const javaIndex = JSON.parse(readFileSync(paths.javaIndex, 'utf8'));
        assert.equal(manifest.git.commitHash, head);
        assert.equal(manifest.git.isClean, true);
        assert.equal(manifest.git.evidenceLevel, 'CONFIRMED');
        assert.equal(javaIndex.git.commitHash, head);
        assert.equal(javaIndex.git.isClean, true);
        assert.deepEqual(readdirSync(paths.output).sort(), ['java-index.json', 'manifest.json']);
        const toolRecords = records(repositoryRoot);
        assert.equal(toolRecords.find((record) => record.tool === 'NPM').tokenIsValidShape, true);
        assert.ok(toolRecords.filter((record) => record.tool !== 'NPM').every((record) => !record.tokenIsValidShape));
        assert.ok(!readFileSync(paths.manifest, 'utf8').includes('TRACE_ACCESS_TOKEN'));
        assert.equal(git(repositoryRoot, ['status', '--porcelain']), '');
    });
});
