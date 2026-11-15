import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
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
        frontend: { root: 'projects/client ui', strategy: 'vite' },
        backend: { root: 'projects/server api', strategy: 'maven' },
        artifacts: { outputDir: 'trace outputs/verified artifacts' }
    };
}

function git(repositoryRoot, args) {
    return execFileSync('git', args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
    });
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

function createFixture({ config = alternateConfig(), rawConfig } = {}) {
    const repositoryRoot = mkdtempSync(join(tmpdir(), 'TRACE İ Project-'));

    writeTrackedDirectory(repositoryRoot, 'apps/demo-frontend');
    writeTrackedDirectory(repositoryRoot, 'apps/demo-backend');
    writeTrackedDirectory(repositoryRoot, 'projects/client ui');
    writeTrackedDirectory(repositoryRoot, 'projects/server api/src/main/java');
    mkdirSync(join(repositoryRoot, 'deploy'), { recursive: true });
    writeFileSync(join(repositoryRoot, 'deploy', '.gitignore'), '.env\n');
    writeFileSync(join(repositoryRoot, 'deploy', 'docker-compose.yml'), 'services: {}\n');
    writeFileSync(join(repositoryRoot, 'pom.xml'), '<project/>\n');
    writeFileSync(join(repositoryRoot, 'projects', 'server api', 'pom.xml'), '<project/>\n');
    writeFileSync(join(repositoryRoot, 'README.md'), 'TRACE-009C fixture\n');
    writeFileSync(
        join(repositoryRoot, '.gitignore'),
        [
            'build/',
            'target/',
            'apps/demo-backend/build/',
            'projects/server api/build/',
            'deploy/artifacts/',
            'trace outputs/',
            '**/dist/'
        ].join('\n') + '\n'
    );

    for (const relativePath of [
        'scripts/validate-project-config.mjs',
        'scripts/trace-project-config.ps1',
        'scripts/generate-java-index.ps1',
        'scripts/start-frontend-trace.ps1',
        'scripts/start-backend.ps1',
        'scripts/trace-preflight.ps1',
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
        [
            "const { execFileSync } = require('node:child_process');",
            "const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');",
            "const { join } = require('node:path');",
            "const [tool, ...args] = process.argv.slice(2);",
            "const logDir = process.env.TRACE_FIXTURE_LOG_DIR;",
            "mkdirSync(logDir, { recursive: true });",
            "appendFileSync(join(logDir, 'tools.log'), JSON.stringify({",
            "  tool, cwd: process.cwd(), args,",
            "  javaIndex: process.env.TRACE_JAVA_INDEX_PATH || null,",
            "  artifacts: process.env.TRACE_ARTIFACTS_DIR || null",
            "}) + '\\n', 'utf8');",
            "if (tool === 'MVN') {",
            "  mkdirSync(join(process.env.TRACE_TEST_BACKEND_ROOT, 'build', 'deps'), { recursive: true });",
            "  const indexerTarget = join(process.cwd(), 'services', 'java-indexer', 'target');",
            "  mkdirSync(indexerTarget, { recursive: true });",
            "  writeFileSync(join(indexerTarget, 'java-indexer-1.0.0.jar'), 'fixture', 'utf8');",
            "}",
            "if (tool === 'JAVA') {",
            "  const artifactsDir = process.env.TRACE_TEST_ARTIFACTS_DIR;",
            "  mkdirSync(artifactsDir, { recursive: true });",
            "  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
            "  writeFileSync(join(artifactsDir, 'java-index.json'), JSON.stringify({",
            "    git: { commitHash: head, isClean: true }",
            "  }), 'utf8');",
            "}",
            ''
        ].join('\n')
    );
    for (const tool of ['mvn', 'java', 'npm', 'docker']) {
        writeFileSync(
            join(fakeBin, tool + '.cmd'),
            '@echo off\r\nnode "%~dp0fake-tool.cjs" ' + tool.toUpperCase() + ' %*\r\n'
        );
    }

    git(repositoryRoot, ['init']);
    git(repositoryRoot, ['config', 'user.name', 'TRACE Test']);
    git(repositoryRoot, ['config', 'user.email', 'trace-test@example.invalid']);
    git(repositoryRoot, ['add', '.']);
    git(repositoryRoot, ['commit', '-m', 'Create TRACE-009C fixture']);

    return repositoryRoot;
}

function fixtureEnvironment(repositoryRoot, config = alternateConfig()) {
    return {
        ...process.env,
        PATH: `${join(repositoryRoot, 'fake-bin')}${delimiter}${process.env.PATH}`,
        TRACE_FIXTURE_LOG_DIR: join(repositoryRoot, 'build'),
        TRACE_TEST_BACKEND_ROOT: join(repositoryRoot, config.backend.root),
        TRACE_TEST_ARTIFACTS_DIR: join(repositoryRoot, config.artifacts.outputDir)
    };
}

function runValidator(repositoryRoot, json = false) {
    const args = [join(repositoryRoot, 'scripts', 'validate-project-config.mjs')];
    if (json) args.push('--json');
    return spawnSync(process.execPath, args, { cwd: repositoryRoot, encoding: 'utf8' });
}

function runScript(
    repositoryRoot,
    scriptName,
    config = alternateConfig(),
    { nativeOutputEncoding } = {}
) {
    const scriptPath = join(repositoryRoot, 'scripts', scriptName);
    const env = fixtureEnvironment(repositoryRoot, config);
    let args = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath
    ];

    if (nativeOutputEncoding !== undefined) {
        const command = [
            `[Console]::OutputEncoding = [Text.Encoding]::GetEncoding(${nativeOutputEncoding})`,
            '& $env:TRACE_TEST_SCRIPT',
            'exit $LASTEXITCODE'
        ].join('\n');
        args = [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-EncodedCommand',
            Buffer.from(command, 'utf16le').toString('base64')
        ];
        env.TRACE_TEST_SCRIPT = scriptPath;
    }

    return spawnSync(
        'powershell',
        args,
        {
            cwd: repositoryRoot,
            encoding: 'utf8',
            env
        }
    );
}

function readToolLog(repositoryRoot) {
    const logPath = join(repositoryRoot, 'build', 'tools.log');
    return existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
}

function readToolRecords(repositoryRoot) {
    const log = readToolLog(repositoryRoot).trim();
    return log ? log.split(/\r?\n/u).map((line) => JSON.parse(line)) : [];
}

function removeFixture(repositoryRoot) {
    const expectedPrefix = join(tmpdir(), 'TRACE İ Project-');
    if (repositoryRoot.startsWith(expectedPrefix)) {
        rmSync(repositoryRoot, { recursive: true, force: true });
    }
}

test('TRACE-009C configured path consumption', async (t) => {
    await t.test('current demo-layout config remains valid', (t) => {
        const config = demoConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runValidator(repositoryRoot, true);
        assert.equal(result.status, 0, result.stderr);
        const resolvedConfig = JSON.parse(result.stdout);
        assert.equal(resolvedConfig.frontend.root, join(repositoryRoot, config.frontend.root));
        assert.equal(resolvedConfig.backend.root, join(repositoryRoot, config.backend.root));
        assert.equal(resolvedConfig.artifacts.outputDir, join(repositoryRoot, config.artifacts.outputDir));
        assert.equal(resolvedConfig.git.isClean, true);
    });

    await t.test('different roots with spaces drive Java, frontend, and backend tools', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const forcedNativeEncoding = 857;
        const generation = runScript(
            repositoryRoot,
            'generate-java-index.ps1',
            config,
            { nativeOutputEncoding: forcedNativeEncoding }
        );
        assert.equal(generation.status, 0, `${generation.stdout}\n${generation.stderr}`);

        const artifactsDir = join(repositoryRoot, config.artifacts.outputDir);
        assert.ok(existsSync(join(artifactsDir, 'java-index.json')));
        assert.ok(!existsSync(join(repositoryRoot, 'build', 'java-index.json')));
        assert.ok(!existsSync(join(repositoryRoot, 'deploy', 'artifacts', 'java-index.json')));

        const javaIndexPath = join(artifactsDir, 'java-index.json');
        const javaIndexBytes = readFileSync(javaIndexPath);
        const buildId = 'b'.repeat(64);
        const manifest = {
            version: 1,
            buildId,
            git: { commitHash: git(repositoryRoot, ['rev-parse', 'HEAD']).trim(), isClean: true, evidenceLevel: 'CONFIRMED' },
            mappings: [],
            edges: [],
            provenance: {
                version: 1,
                javaIndexSha256: createHash('sha256').update(javaIndexBytes).digest('hex')
            },
            runtime: {
                version: 1,
                entryHtml: relative(repositoryRoot, join(repositoryRoot, config.frontend.root, 'dist', 'index.html')).replaceAll('\\', '/')
            }
        };
        const manifestText = JSON.stringify(manifest);
        writeFileSync(join(artifactsDir, 'manifest.json'), manifestText);
        const runtimeIdentity = {
            version: 1,
            buildId,
            git: manifest.git,
            manifestSha256: createHash('sha256').update(manifestText, 'utf8').digest('hex')
        };
        const distDir = join(repositoryRoot, config.frontend.root, 'dist');
        mkdirSync(distDir, { recursive: true });
        writeFileSync(
            join(distDir, 'index.html'),
            `<!doctype html><script id="__trace-build-identity" type="application/json">${JSON.stringify(runtimeIdentity)}</script>`
        );

        const tokenPath = join(repositoryRoot, 'build', 'trace-session-token.txt');
        writeFileSync(tokenPath, 'a'.repeat(64));
        const frontend = runScript(
            repositoryRoot,
            'start-frontend-trace.ps1',
            config,
            { nativeOutputEncoding: forcedNativeEncoding }
        );
        assert.equal(frontend.status, 0, `${frontend.stdout}\n${frontend.stderr}`);
        const backend = runScript(
            repositoryRoot,
            'start-backend.ps1',
            config,
            { nativeOutputEncoding: forcedNativeEncoding }
        );
        assert.equal(backend.status, 0, `${backend.stdout}\n${backend.stderr}`);

        const toolRecords = readToolRecords(repositoryRoot);
        const expectedRepositoryRoot = realpathSync.native(repositoryRoot);
        const expectedFrontendRoot = realpathSync.native(join(repositoryRoot, config.frontend.root));
        const expectedBackendRoot = realpathSync.native(join(repositoryRoot, config.backend.root));
        const expectedArtifactsRoot = realpathSync.native(join(repositoryRoot, config.artifacts.outputDir));
        assert.ok(toolRecords.some((record) => (
            record.tool === 'NPM'
            && record.cwd === expectedFrontendRoot
            && record.javaIndex === join(expectedArtifactsRoot, 'java-index.json')
        )), JSON.stringify({ expectedFrontendRoot, expectedArtifactsRoot, toolRecords }, null, 2));
        assert.ok(toolRecords.some((record) => (
            record.tool === 'MVN'
            && record.args.includes(join(expectedBackendRoot, 'pom.xml'))
        )));
        assert.ok(toolRecords.some((record) => (
            record.tool === 'JAVA'
            && record.args.includes(expectedRepositoryRoot)
            && record.args.includes(expectedBackendRoot)
            && record.args.includes(join(expectedArtifactsRoot, 'java-index.json'))
        )));
        const serializedRecords = JSON.stringify(toolRecords);
        assert.ok(!serializedRecords.includes('apps/demo-frontend'));
        assert.ok(!serializedRecords.includes('apps/demo-backend'));
        assert.ok(!serializedRecords.includes('deploy/artifacts'));
    });

    await t.test('preflight reads only configured artifact output', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const head = git(repositoryRoot, ['rev-parse', 'HEAD']).trim();
        const artifactsDir = join(repositoryRoot, config.artifacts.outputDir);
        mkdirSync(artifactsDir, { recursive: true });
        const javaIndexText = JSON.stringify({ git: { commitHash: head, isClean: true }, records: [] });
        const javaIndexSha256 = createHash('sha256').update(javaIndexText, 'utf8').digest('hex');
        const manifestText = JSON.stringify({
            version: 1,
            buildId: 'a'.repeat(64),
            git: { commitHash: head, isClean: true, evidenceLevel: 'CONFIRMED' },
            mappings: [],
            edges: [],
            provenance: { version: 1, javaIndexSha256 }
        });
        writeFileSync(join(artifactsDir, 'manifest.json'), manifestText);
        writeFileSync(join(artifactsDir, 'java-index.json'), javaIndexText);
        writeFileSync(
            join(repositoryRoot, 'deploy', '.env'),
            `TRACE_ACCESS_TOKEN=${'a'.repeat(64)}\nTRACE_ALLOWED_ORIGINS=http://localhost:8080\n`
        );

        const result = runScript(
            repositoryRoot,
            'trace-preflight.ps1',
            config,
            { nativeOutputEncoding: 857 }
        );
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.ok(!existsSync(join(repositoryRoot, 'deploy', 'artifacts')));
        const toolRecords = readToolRecords(repositoryRoot);
        const expectedArtifactsDir = realpathSync.native(artifactsDir);
        assert.ok(toolRecords.some((record) => (
            record.tool === 'DOCKER'
            && record.artifacts === expectedArtifactsDir
        )), JSON.stringify({ expectedArtifactsDir, toolRecords }, null, 2));
        assert.ok(!JSON.stringify(toolRecords).includes('deploy/artifacts'));
    });

    await t.test('stale demo directories are not fallbacks', (t) => {
        const config = alternateConfig();
        config.backend.root = 'projects/missing backend';
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runScript(repositoryRoot, 'generate-java-index.ps1', config);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ERR_CONFIG_PATH_NOT_FOUND/);
        assert.equal(readToolLog(repositoryRoot), '');
    });

    await t.test('missing and malformed configuration fail closed', async (t) => {
        await t.test('missing', (t) => {
            const repositoryRoot = createFixture({ config: null });
            t.after(() => removeFixture(repositoryRoot));
            const result = runScript(repositoryRoot, 'generate-java-index.ps1');
            assert.equal(result.status, 1);
            assert.match(result.stderr, /ERR_CONFIG_MISSING_FILE/);
            assert.equal(readToolLog(repositoryRoot), '');
        });

        await t.test('malformed', (t) => {
            const repositoryRoot = createFixture({ rawConfig: '{"version":' });
            t.after(() => removeFixture(repositoryRoot));
            const result = runScript(repositoryRoot, 'generate-java-index.ps1');
            assert.equal(result.status, 1);
            assert.match(result.stderr, /ERR_CONFIG_INVALID_JSON/);
            assert.equal(readToolLog(repositoryRoot), '');
        });
    });

    await t.test('configured path outside repository fails closed', (t) => {
        const config = alternateConfig();
        config.artifacts.outputDir = '../outside';
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const result = runScript(repositoryRoot, 'generate-java-index.ps1', config);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ERR_CONFIG_PATH_ESCAPE/);
        assert.equal(readToolLog(repositoryRoot), '');
    });

    await t.test('clean and dirty Git semantics remain unchanged', (t) => {
        const config = alternateConfig();
        const repositoryRoot = createFixture({ config });
        t.after(() => removeFixture(repositoryRoot));

        const cleanResult = runValidator(repositoryRoot, true);
        assert.equal(cleanResult.status, 0, cleanResult.stderr);
        assert.equal(JSON.parse(cleanResult.stdout).git.isClean, true);

        writeFileSync(join(repositoryRoot, 'dirty-untracked.txt'), 'dirty\n');
        const dirtyResult = runValidator(repositoryRoot, true);
        assert.equal(dirtyResult.status, 0, dirtyResult.stderr);
        assert.equal(JSON.parse(dirtyResult.stdout).git.isClean, false);

        const generation = runScript(
            repositoryRoot,
            'generate-java-index.ps1',
            config,
            { nativeOutputEncoding: 857 }
        );
        assert.equal(generation.status, 1);
        assert.match(`${generation.stdout}\n${generation.stderr}`, /Repository is dirty/);
        assert.equal(readToolLog(repositoryRoot), '');
    });
});
