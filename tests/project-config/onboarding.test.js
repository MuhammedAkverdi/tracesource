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
    symlinkSync,
    writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixtureParent = join(sourceRoot, 'build', 'trace-009e-fixtures');
const outsideParent = join(sourceRoot, 'build', 'trace-009e-outside');

function explicitConfig() {
    return {
        version: '1.0.0',
        frontend: { root: 'projects/Frontend İ UI', strategy: 'vite' },
        backend: { root: 'projects/Backend İ API', strategy: 'maven' },
        artifacts: { outputDir: 'TRACE İ outputs/verified artifacts' }
    };
}

function demoConfig() {
    return {
        version: '1.0.0',
        frontend: { root: 'apps/demo-frontend', strategy: 'vite' },
        backend: { root: 'apps/demo-backend', strategy: 'maven' },
        artifacts: { outputDir: 'deploy/artifacts' }
    };
}

function initArguments(config = explicitConfig()) {
    return [
        '--frontend-root', config.frontend.root,
        '--frontend-strategy', config.frontend.strategy,
        '--backend-root', config.backend.root,
        '--backend-strategy', config.backend.strategy,
        '--artifacts-output-dir', config.artifacts.outputDir
    ];
}

function withoutOption(argumentsList, option) {
    const index = argumentsList.indexOf(option);
    return [...argumentsList.slice(0, index), ...argumentsList.slice(index + 2)];
}

function withValue(argumentsList, option, value) {
    const result = [...argumentsList];
    result[result.indexOf(option) + 1] = value;
    return result;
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

function installFakeGenerationTools(repositoryRoot) {
    for (const relativePath of [
        'scripts/trace-project-config.ps1',
        'scripts/generate-java-index.ps1',
        'scripts/generate-trace-artifacts.ps1',
        'scripts/verify-runtime-provenance.mjs',
        'packages/evidence-model/package.json',
        'packages/evidence-model/src/index.js',
        'packages/evidence-model/src/language-neutral-ir.js',
        'packages/evidence-model/src/provenance.js'
    ]) {
        copySourceFile(repositoryRoot, relativePath);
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
const logPath = process.env.TRACE_INIT_TOOL_LOG;
mkdirSync(dirname(logPath), { recursive: true });
appendFileSync(logPath, JSON.stringify({
  tool,
  cwd: process.cwd(),
  args,
  manifestDir: process.env.TRACE_MANIFEST_DIR || null
}) + '\n', 'utf8');
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (tool === 'NPM') {
  mkdirSync(process.env.TRACE_MANIFEST_DIR, { recursive: true });
  const manifest = {
    version: 1,
    buildId: process.env.TRACE_BUILD_ID,
    git: { commitHash: head(), isClean: true, evidenceLevel: 'CONFIRMED' },
    mappings: [],
    edges: [],
    provenance: { version: 1, javaIndexSha256: process.env.TRACE_JAVA_INDEX_SHA256 },
    runtime: {
      version: 1,
      entryHtml: relative(
        realpathSync.native(process.env.TRACE_INIT_REPOSITORY_ROOT),
        join(realpathSync.native(process.cwd()), 'dist', 'index.html')
      )
    }
  };
  const manifestText = JSON.stringify(manifest);
  writeFileSync(join(process.env.TRACE_MANIFEST_DIR, 'manifest.json'), manifestText, 'utf8');
  const runtimeIdentity = {
    version: 1,
    buildId: manifest.buildId,
    git: manifest.git,
    manifestSha256: createHash('sha256').update(manifestText, 'utf8').digest('hex')
  };
  mkdirSync(join(process.cwd(), 'dist'), { recursive: true });
  writeFileSync(
    join(process.cwd(), 'dist', 'index.html'),
    '<!doctype html><script id="__trace-build-identity" type="application/json">'
      + JSON.stringify(runtimeIdentity)
      + '</script>',
    'utf8'
  );
}
if (tool === 'MVN') {
  mkdirSync(join(process.env.TRACE_INIT_BACKEND_ROOT, 'build', 'deps'), { recursive: true });
  const indexerTarget = join(process.cwd(), 'services', 'java-indexer', 'target');
  mkdirSync(indexerTarget, { recursive: true });
  writeFileSync(join(indexerTarget, 'java-indexer-1.0.0.jar'), 'fixture', 'utf8');
}
if (tool === 'JAVA') {
  const output = args.at(-2);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify({
    git: { commitHash: head(), isClean: true },
    records: []
  }), 'utf8');
}
`);
    for (const tool of ['npm', 'mvn', 'java']) {
        writeFileSync(
            join(fakeBin, `${tool}.cmd`),
            `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`
        );
    }
}

function createFixture({ existingConfig, generationTools = false, hook } = {}) {
    mkdirSync(fixtureParent, { recursive: true });
    const repositoryRoot = mkdtempSync(join(fixtureParent, 'TRACE 009E İ Project-'));

    for (const relativePath of [
        'apps/demo-frontend',
        'apps/demo-backend',
        'projects/Frontend İ UI',
        'projects/Backend İ API/src/main/java'
    ]) {
        writeTrackedDirectory(repositoryRoot, relativePath);
    }
    writeFileSync(join(repositoryRoot, 'apps', 'demo-frontend', 'package.json'), '{"scripts":{"build":"vite build"}}\n');
    writeFileSync(join(repositoryRoot, 'apps', 'demo-backend', 'pom.xml'), '<project/>\n');
    writeFileSync(join(repositoryRoot, 'projects', 'Frontend İ UI', 'package.json'), '{"scripts":{"build":"vite build"}}\n');
    writeFileSync(join(repositoryRoot, 'projects', 'Backend İ API', 'pom.xml'), '<project/>\n');
    writeFileSync(join(repositoryRoot, 'pom.xml'), '<project/>\n');
    writeFileSync(join(repositoryRoot, 'README.md'), 'TRACE-009E onboarding fixture\n');
    writeFileSync(
        join(repositoryRoot, '.gitignore'),
        [
            'build/',
            'target/',
            'projects/Backend İ API/build/',
            'TRACE İ outputs/',
            'deploy/artifacts/',
            '**/dist/'
        ].join('\n') + '\n'
    );

    for (const relativePath of [
        'scripts/trace-init.mjs',
        'scripts/validate-project-config.mjs',
        'packages/project-config/package.json',
        'packages/project-config/src/index.js',
        'packages/project-config/src/maven-build-graph.js',
        'packages/project-config/src/frontend-workspace.js',
        'packages/project-config/src/project-topology.js',
        'packages/project-config/src/multi-target.js',
        'packages/project-config/src/build-variants.js',
        'packages/project-config/src/enterprise-provenance.js',
        'packages/project-config/src/enterprise-pilot-acceptance.js',
        'packages/project-config/src/enterprise-pilot-evaluation.js'
    ]) {
        copySourceFile(repositoryRoot, relativePath);
    }
    if (generationTools) installFakeGenerationTools(repositoryRoot);
    if (hook) writeFileSync(join(repositoryRoot, 'init-hook.cjs'), hook);
    if (existingConfig) {
        writeFileSync(
            join(repositoryRoot, 'trace.config.json'),
            `${JSON.stringify(existingConfig, null, 2)}\n`
        );
    }

    git(repositoryRoot, ['init']);
    git(repositoryRoot, ['config', 'user.name', 'TRACE Test']);
    git(repositoryRoot, ['config', 'user.email', 'trace-test@example.invalid']);
    git(repositoryRoot, ['add', '.']);
    git(repositoryRoot, ['commit', '-m', 'Create TRACE-009E fixture']);
    return repositoryRoot;
}

function runInit(repositoryRoot, args = initArguments(), environment = {}) {
    return spawnSync(
        process.execPath,
        [join(repositoryRoot, 'scripts', 'trace-init.mjs'), ...args],
        {
            cwd: repositoryRoot,
            encoding: 'utf8',
            env: { ...process.env, ...environment }
        }
    );
}

function runValidator(repositoryRoot) {
    return spawnSync(
        process.execPath,
        [join(repositoryRoot, 'scripts', 'validate-project-config.mjs'), '--json'],
        { cwd: repositoryRoot, encoding: 'utf8' }
    );
}

function runGeneration(repositoryRoot, config = explicitConfig()) {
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
                TRACE_INIT_TOOL_LOG: join(repositoryRoot, 'build', 'tools.log'),
                TRACE_INIT_BACKEND_ROOT: join(repositoryRoot, config.backend.root),
                TRACE_INIT_REPOSITORY_ROOT: repositoryRoot
            }
        }
    );
}

function readGeneratedConfig(repositoryRoot) {
    return JSON.parse(readFileSync(join(repositoryRoot, 'trace.config.json'), 'utf8'));
}

function readToolRecords(repositoryRoot) {
    const path = join(repositoryRoot, 'build', 'tools.log');
    if (!existsSync(path)) return [];
    const text = readFileSync(path, 'utf8').trim();
    return text ? text.split(/\r?\n/u).map((line) => JSON.parse(line)) : [];
}

function assertSuccess(result) {
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /\[OK\] TRACE project configuration created and validated\./);
}

function assertFailure(result, code) {
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), `[${code}] TRACE project initialization failed.`);
}

function assertNoConfigOrTemporaryFile(repositoryRoot) {
    assert.equal(existsSync(join(repositoryRoot, 'trace.config.json')), false);
    assert.equal(
        readdirSync(repositoryRoot).some((name) => name.startsWith('.trace.config.')),
        false
    );
}

function removeFixture(repositoryRoot) {
    const expectedPrefix = join(fixtureParent, 'TRACE 009E İ Project-');
    if (repositoryRoot.startsWith(expectedPrefix)) {
        rmSync(repositoryRoot, { recursive: true, force: true });
    }
}

test('TRACE-009E explicit project onboarding', async (t) => {
    await t.test('1 explicit valid inputs create canonical trace.config.json', (t) => {
        const repositoryRoot = createFixture({ generationTools: true });
        t.after(() => removeFixture(repositoryRoot));
        const result = runInit(repositoryRoot);
        assertSuccess(result);
        assert.deepEqual(readGeneratedConfig(repositoryRoot), explicitConfig());
        assert.deepEqual(readToolRecords(repositoryRoot), []);
    });

    await t.test('2 generated config contains only exact allowed fields', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        const config = readGeneratedConfig(repositoryRoot);
        assert.deepEqual(Object.keys(config), ['version', 'frontend', 'backend', 'artifacts']);
        assert.deepEqual(Object.keys(config.frontend), ['root', 'strategy']);
        assert.deepEqual(Object.keys(config.backend), ['root', 'strategy']);
        assert.deepEqual(Object.keys(config.artifacts), ['outputDir']);
    });

    await t.test('3 frontend root is exactly the supplied relative path', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        assert.equal(readGeneratedConfig(repositoryRoot).frontend.root, 'projects/Frontend İ UI');
    });

    await t.test('4 backend root is exactly the supplied relative path', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        assert.equal(readGeneratedConfig(repositoryRoot).backend.root, 'projects/Backend İ API');
    });

    await t.test('5 artifact output is exactly the supplied relative path', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        assert.equal(readGeneratedConfig(repositoryRoot).artifacts.outputDir, 'TRACE İ outputs/verified artifacts');
    });

    await t.test('6 explicit vite strategy is accepted', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        assert.equal(readGeneratedConfig(repositoryRoot).frontend.strategy, 'vite');
    });

    await t.test('7 explicit maven strategy is accepted', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        assert.equal(readGeneratedConfig(repositoryRoot).backend.strategy, 'maven');
    });

    for (const [number, label, option] of [
        [8, 'frontend root', '--frontend-root'],
        [9, 'backend root', '--backend-root'],
        [10, 'artifact output', '--artifacts-output-dir'],
        [11, 'frontend strategy', '--frontend-strategy'],
        [12, 'backend strategy', '--backend-strategy']
    ]) {
        await t.test(`${number} missing ${label} fails closed`, (t) => {
            const repositoryRoot = createFixture();
            t.after(() => removeFixture(repositoryRoot));
            assertFailure(runInit(repositoryRoot, withoutOption(initArguments(), option)), 'ERR_INIT_USAGE');
            assertNoConfigOrTemporaryFile(repositoryRoot);
        });
    }

    await t.test('13 unsupported frontend strategy fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const args = withValue(initArguments(), '--frontend-strategy', 'webpack');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_UNSUPPORTED_STRATEGY');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('14 unsupported backend strategy fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const args = withValue(initArguments(), '--backend-strategy', 'gradle');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_UNSUPPORTED_STRATEGY');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('15 absolute frontend path fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const absolute = join(repositoryRoot, explicitConfig().frontend.root);
        const args = withValue(initArguments(), '--frontend-root', absolute);
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_ESCAPE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('16 absolute backend path fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const absolute = join(repositoryRoot, explicitConfig().backend.root);
        const args = withValue(initArguments(), '--backend-root', absolute);
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_ESCAPE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('17 absolute artifact path fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const absolute = join(repositoryRoot, explicitConfig().artifacts.outputDir);
        const args = withValue(initArguments(), '--artifacts-output-dir', absolute);
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_ESCAPE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('18 lexical path escape fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const args = withValue(initArguments(), '--artifacts-output-dir', '../outside');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_ESCAPE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('19 junction escape fails canonically', (t) => {
        const repositoryRoot = createFixture();
        mkdirSync(outsideParent, { recursive: true });
        const outsideRoot = mkdtempSync(join(outsideParent, 'TRACE 009E Outside-'));
        t.after(() => {
            removeFixture(repositoryRoot);
            rmSync(outsideRoot, { recursive: true, force: true });
        });
        const link = join(repositoryRoot, 'projects', 'escaped frontend');
        symlinkSync(outsideRoot, link, 'junction');
        const args = withValue(initArguments(), '--frontend-root', 'projects/escaped frontend');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_ESCAPE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('20 nonexistent frontend root fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const args = withValue(initArguments(), '--frontend-root', 'projects/missing frontend');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_NOT_FOUND');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('21 nonexistent backend root fails canonically', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const args = withValue(initArguments(), '--backend-root', 'projects/missing backend');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_PATH_NOT_FOUND');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('22 existing trace.config.json is not overwritten', (t) => {
        const repositoryRoot = createFixture({ existingConfig: demoConfig() });
        t.after(() => removeFixture(repositoryRoot));
        const path = join(repositoryRoot, 'trace.config.json');
        const before = readFileSync(path, 'utf8');
        assertFailure(runInit(repositoryRoot), 'ERR_INIT_CONFIG_EXISTS');
        assert.equal(readFileSync(path, 'utf8'), before);
    });

    await t.test('23 invalid invocation leaves no partial config or temporary file', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        const args = withValue(initArguments(), '--frontend-strategy', 'unknown');
        assertFailure(runInit(repositoryRoot, args), 'ERR_CONFIG_UNSUPPORTED_STRATEGY');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('24 canonical loadConfig runs after atomic publication', (t) => {
        const hook = String.raw`const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { join } = require('node:path');
const original = fs.linkSync;
fs.linkSync = function (...args) {
  original(...args);
  fs.renameSync(join(process.cwd(), 'projects', 'Frontend İ UI'), join(process.cwd(), 'projects', 'frontend moved'));
};
syncBuiltinESMExports();
`;
        const repositoryRoot = createFixture({ hook });
        t.after(() => removeFixture(repositoryRoot));
        const result = runInit(repositoryRoot, initArguments(), { NODE_OPTIONS: '--require=./init-hook.cjs' });
        assertFailure(result, 'ERR_CONFIG_PATH_NOT_FOUND');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('25 Unicode path containing İ succeeds exactly', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        assert.ok(JSON.stringify(readGeneratedConfig(repositoryRoot)).includes('İ'));
    });

    await t.test('26 space-containing relative roots succeed exactly', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        const config = readGeneratedConfig(repositoryRoot);
        assert.ok(config.frontend.root.includes(' '));
        assert.ok(config.backend.root.includes(' '));
    });

    await t.test('27 different supplied roots never fall back to demo paths', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        const serialized = readFileSync(join(repositoryRoot, 'trace.config.json'), 'utf8');
        assert.ok(!serialized.includes('apps/demo-frontend'));
        assert.ok(!serialized.includes('apps/demo-backend'));
        assert.ok(!serialized.includes('deploy/artifacts'));
    });

    await t.test('28 obvious demo files are not autodetected when flags are omitted', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assert.ok(existsSync(join(repositoryRoot, 'apps', 'demo-frontend', 'package.json')));
        assert.ok(existsSync(join(repositoryRoot, 'apps', 'demo-backend', 'pom.xml')));
        assertFailure(runInit(repositoryRoot, []), 'ERR_INIT_USAGE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });

    await t.test('29 newly-created config has expected dirty Git semantics', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        const validation = runValidator(repositoryRoot);
        assert.equal(validation.status, 0, validation.stderr);
        assert.equal(JSON.parse(validation.stdout).git.isClean, false);
        assert.match(git(repositoryRoot, ['status', '--porcelain']), /trace\.config\.json/);
    });

    await t.test('30 committed config restores exact clean Git identity', (t) => {
        const repositoryRoot = createFixture();
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot));
        git(repositoryRoot, ['add', 'trace.config.json']);
        git(repositoryRoot, ['commit', '-m', 'Add explicit TRACE configuration']);
        const validation = runValidator(repositoryRoot);
        assert.equal(validation.status, 0, validation.stderr);
        const canonical = JSON.parse(validation.stdout);
        assert.equal(canonical.git.isClean, true);
        assert.equal(canonical.git.commitHash, git(repositoryRoot, ['rev-parse', 'HEAD']));
    });

    await t.test('31 init config drives a separate explicit 009D generation', (t) => {
        const config = explicitConfig();
        const repositoryRoot = createFixture({ generationTools: true });
        t.after(() => removeFixture(repositoryRoot));
        assertSuccess(runInit(repositoryRoot, initArguments(config)));
        assert.deepEqual(readToolRecords(repositoryRoot), []);
        git(repositoryRoot, ['add', 'trace.config.json']);
        git(repositoryRoot, ['commit', '-m', 'Add explicit TRACE configuration']);

        const generation = runGeneration(repositoryRoot, config);
        assert.equal(generation.status, 0, `${generation.stdout}\n${generation.stderr}`);
        const output = join(repositoryRoot, config.artifacts.outputDir);
        assert.ok(existsSync(join(output, 'manifest.json')));
        assert.ok(existsSync(join(output, 'java-index.json')));
        const records = readToolRecords(repositoryRoot);
        assert.equal(
            records.find((record) => record.tool === 'NPM').cwd,
            realpathSync.native(join(repositoryRoot, config.frontend.root))
        );
        assert.ok(records.some((record) => (
            record.tool === 'JAVA'
            && record.args.includes(realpathSync.native(join(repositoryRoot, config.backend.root)))
        )));
        const serialized = JSON.stringify(records);
        assert.ok(!serialized.includes('apps/demo-frontend'));
        assert.ok(!serialized.includes('apps/demo-backend'));
        assert.ok(!serialized.includes('deploy/artifacts'));
    });

    await t.test('32 atomic publication failure cleans temporary output', (t) => {
        const hook = String.raw`const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
fs.linkSync = function () {
  const error = new Error('simulated atomic publication failure');
  error.code = 'EIO';
  throw error;
};
syncBuiltinESMExports();
`;
        const repositoryRoot = createFixture({ hook });
        t.after(() => removeFixture(repositoryRoot));
        const result = runInit(repositoryRoot, initArguments(), { NODE_OPTIONS: '--require=./init-hook.cjs' });
        assertFailure(result, 'ERR_INIT_WRITE');
        assertNoConfigOrTemporaryFile(repositoryRoot);
    });
});
