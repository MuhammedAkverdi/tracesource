import test from 'node:test';
import assert from 'node:assert/strict';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tokenLikeSecret = 'do-not-print-this-value';

function validConfig() {
    return {
        version: '1.0.0',
        frontend: { root: 'apps/demo-frontend', strategy: 'vite' },
        backend: { root: 'apps/demo-backend', strategy: 'maven' },
        artifacts: { outputDir: 'deploy/artifacts' }
    };
}

function writeCopiedFile(repositoryRoot, relativePath) {
    const destination = join(repositoryRoot, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(sourceRoot, relativePath), destination);
}

function git(repositoryRoot, args) {
    return execFileSync('git', args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
    });
}

function createRepository({ config = validConfig(), rawConfig, initializeGit = true, fakeTools = false } = {}) {
    const repositoryRoot = mkdtempSync(join(tmpdir(), 'TRACE İ Integration-'));

    mkdirSync(join(repositoryRoot, 'apps', 'demo-frontend'), { recursive: true });
    mkdirSync(join(repositoryRoot, 'apps', 'demo-backend'), { recursive: true });
    writeFileSync(join(repositoryRoot, 'apps', 'demo-frontend', '.gitkeep'), '');
    writeFileSync(join(repositoryRoot, 'apps', 'demo-backend', '.gitkeep'), '');
    writeFileSync(join(repositoryRoot, 'README.md'), 'TRACE integration fixture\n');
    writeFileSync(
        join(repositoryRoot, '.gitignore'),
        'build/\ntarget/\napps/demo-backend/build/\ndeploy/artifacts/\n'
    );

    writeCopiedFile(repositoryRoot, 'scripts/validate-project-config.mjs');
    writeCopiedFile(repositoryRoot, 'scripts/trace-project-config.ps1');
    writeCopiedFile(repositoryRoot, 'scripts/generate-java-index.ps1');
    writeCopiedFile(repositoryRoot, 'packages/project-config/package.json');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/index.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/maven-build-graph.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/frontend-workspace.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/project-topology.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/multi-target.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/build-variants.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/enterprise-provenance.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/enterprise-pilot-acceptance.js');
    writeCopiedFile(repositoryRoot, 'packages/project-config/src/enterprise-pilot-evaluation.js');

    if (rawConfig !== undefined) {
        writeFileSync(join(repositoryRoot, 'trace.config.json'), rawConfig);
    } else if (config !== null) {
        writeFileSync(join(repositoryRoot, 'trace.config.json'), JSON.stringify(config, null, 2));
    }

    if (fakeTools) {
        const fakeBin = join(repositoryRoot, 'fake-bin');
        mkdirSync(fakeBin, { recursive: true });
        writeFileSync(
            join(fakeBin, 'mvn.cmd'),
            [
                '@echo off',
                'if not exist "%CD%\\build" mkdir "%CD%\\build"',
                'if not exist "%CD%\\apps\\demo-backend\\build\\deps" mkdir "%CD%\\apps\\demo-backend\\build\\deps"',
                'if not exist "%CD%\\services\\java-indexer\\target" mkdir "%CD%\\services\\java-indexer\\target"',
                '> "%CD%\\services\\java-indexer\\target\\java-indexer-1.0.0.jar" echo fixture',
                '> "%CD%\\build\\mvn-invoked.txt" echo invoked',
                'exit /b 0',
                ''
            ].join('\r\n')
        );
        writeFileSync(
            join(fakeBin, 'java.cmd'),
            [
                '@echo off',
                'for /f %%H in (\'git rev-parse HEAD\') do set "TRACE_HEAD=%%H"',
                'if not exist "%CD%\\deploy\\artifacts" mkdir "%CD%\\deploy\\artifacts"',
                '> "%CD%\\deploy\\artifacts\\java-index.json" echo {"git":{"commitHash":"%TRACE_HEAD%","isClean":true}}',
                'exit /b 0',
                ''
            ].join('\r\n')
        );
    }

    if (initializeGit) {
        git(repositoryRoot, ['init']);
        git(repositoryRoot, ['config', 'user.name', 'TRACE Test']);
        git(repositoryRoot, ['config', 'user.email', 'trace-test@example.invalid']);
        git(repositoryRoot, ['add', '.']);
        git(repositoryRoot, ['commit', '-m', 'Create integration fixture']);
    }

    return repositoryRoot;
}

function runValidator(repositoryRoot) {
    return spawnSync(process.execPath, [join(repositoryRoot, 'scripts', 'validate-project-config.mjs')], {
        cwd: repositoryRoot,
        encoding: 'utf8'
    });
}

function assertConfigFailure(result, expectedCode) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(
        result.stderr.trim(),
        `[${expectedCode}] TRACE project configuration invalid.`
    );
    assert.ok(!result.stderr.includes(tokenLikeSecret));
}

function runJavaIndexPipeline(repositoryRoot) {
    const command = [
        '[Console]::OutputEncoding = [Text.Encoding]::GetEncoding(857)',
        '& $env:TRACE_TEST_SCRIPT',
        'exit $LASTEXITCODE'
    ].join('\n');
    return spawnSync(
        'powershell',
        [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-EncodedCommand',
            Buffer.from(command, 'utf16le').toString('base64')
        ],
        {
            cwd: repositoryRoot,
            encoding: 'utf8',
            env: {
                ...process.env,
                PATH: `${join(repositoryRoot, 'fake-bin')}${delimiter}${process.env.PATH}`,
                TRACE_TEST_SCRIPT: join(repositoryRoot, 'scripts', 'generate-java-index.ps1')
            }
        }
    );
}

function removeFixture(repositoryRoot) {
    const expectedPrefix = join(tmpdir(), 'TRACE İ Integration-');
    if (repositoryRoot.startsWith(expectedPrefix)) {
        rmSync(repositoryRoot, { recursive: true, force: true });
    }
}

test('TRACE project configuration integration gate', async (t) => {
    await t.test('valid root configuration allows validation', (t) => {
        const repositoryRoot = createRepository();
        t.after(() => removeFixture(repositoryRoot));

        const result = runValidator(repositoryRoot);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stderr, '');
        assert.match(result.stdout, /TRACE project configuration valid/);
    });

    await t.test('missing configuration fails closed', (t) => {
        const repositoryRoot = createRepository({ config: null });
        t.after(() => removeFixture(repositoryRoot));
        assertConfigFailure(runValidator(repositoryRoot), 'ERR_CONFIG_MISSING_FILE');
    });

    await t.test('malformed configuration fails closed', (t) => {
        const repositoryRoot = createRepository({ rawConfig: '{"version":' });
        t.after(() => removeFixture(repositoryRoot));
        assertConfigFailure(runValidator(repositoryRoot), 'ERR_CONFIG_INVALID_JSON');
    });

    await t.test('unsupported strategy fails closed', (t) => {
        const config = validConfig();
        config.frontend.strategy = tokenLikeSecret;
        const repositoryRoot = createRepository({ config });
        t.after(() => removeFixture(repositoryRoot));
        assertConfigFailure(runValidator(repositoryRoot), 'ERR_CONFIG_UNSUPPORTED_STRATEGY');
    });

    await t.test('unknown field fails closed without exposing its value', (t) => {
        const config = { ...validConfig(), accessToken: tokenLikeSecret };
        const repositoryRoot = createRepository({ config });
        t.after(() => removeFixture(repositoryRoot));
        assertConfigFailure(runValidator(repositoryRoot), 'ERR_CONFIG_UNKNOWN_FIELD');
    });

    await t.test('path escape fails closed', (t) => {
        const config = validConfig();
        config.artifacts.outputDir = '../outside';
        const repositoryRoot = createRepository({ config });
        t.after(() => removeFixture(repositoryRoot));
        assertConfigFailure(runValidator(repositoryRoot), 'ERR_CONFIG_PATH_ESCAPE');
    });

    await t.test('non-Git repository identity fails closed', (t) => {
        const repositoryRoot = createRepository({ initializeGit: false });
        t.after(() => removeFixture(repositoryRoot));
        assertConfigFailure(runValidator(repositoryRoot), 'ERR_CONFIG_GIT_UNAVAILABLE');
    });

    await t.test('stable ConfigError code is deterministic across runs', (t) => {
        const config = validConfig();
        config.backend.strategy = tokenLikeSecret;
        const repositoryRoot = createRepository({ config });
        t.after(() => removeFixture(repositoryRoot));

        const first = runValidator(repositoryRoot);
        const second = runValidator(repositoryRoot);
        assertConfigFailure(first, 'ERR_CONFIG_UNSUPPORTED_STRATEGY');
        assert.equal(second.stderr, first.stderr);
        assert.equal(second.status, first.status);
    });

    await t.test('supported pipeline entrypoint stops before tools on invalid config', (t) => {
        const config = validConfig();
        config.backend.strategy = 'gradle';
        const repositoryRoot = createRepository({ config, fakeTools: true });
        t.after(() => removeFixture(repositoryRoot));

        const result = runJavaIndexPipeline(repositoryRoot);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ERR_CONFIG_UNSUPPORTED_STRATEGY/);
        assert.ok(!existsSync(join(repositoryRoot, 'build', 'mvn-invoked.txt')));
    });

    await t.test('valid config allows supported pipeline entrypoint to continue', (t) => {
        const repositoryRoot = createRepository({ fakeTools: true });
        t.after(() => removeFixture(repositoryRoot));

        const result = runJavaIndexPipeline(repositoryRoot);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /Java index generated successfully/);
        const javaIndexPath = join(repositoryRoot, 'deploy', 'artifacts', 'java-index.json');
        assert.ok(existsSync(javaIndexPath));
        const javaIndex = JSON.parse(readFileSync(javaIndexPath, 'utf8'));
        assert.equal(javaIndex.git.commitHash, git(repositoryRoot, ['rev-parse', 'HEAD']).trim());
        assert.equal(javaIndex.git.isClean, true);
    });
});
