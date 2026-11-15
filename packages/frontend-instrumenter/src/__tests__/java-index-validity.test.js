import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function runGenerator(projectRoot, stdio = 'inherit') {
    return spawnSync(
        'powershell',
        ['-ExecutionPolicy', 'Bypass', '-File', resolve(projectRoot, 'scripts/generate-java-index.ps1')],
        { cwd: projectRoot, stdio }
    );
}

test('Java Indexer outputs valid JSON from an isolated clean checkout', () => {
    const sourceRoot = resolve(__dirname, '../../../../');
    const fixtureBase = join(sourceRoot, 'build', 'test-fixtures');
    mkdirSync(fixtureBase, { recursive: true });
    const projectRoot = mkdtempSync(join(fixtureBase, 'jiv-'));

    try {
        const fixturePaths = [
            '.gitignore',
            'pom.xml',
            'trace.config.json',
            'scripts/generate-java-index.ps1',
            'scripts/trace-project-config.ps1',
            'scripts/validate-project-config.mjs',
            'packages/project-config',
            'services/java-indexer',
            'services/spring-runtime',
            'apps/demo-backend'
        ];
        const trackedFiles = execFileSync('git', ['ls-files', '-z', '--', ...fixturePaths], {
            cwd: sourceRoot,
            encoding: 'utf8'
        }).split('\0').filter(Boolean);
        for (const relativePath of trackedFiles) {
            const destination = join(projectRoot, relativePath);
            mkdirSync(dirname(destination), { recursive: true });
            copyFileSync(join(sourceRoot, relativePath), destination);
        }
        for (const relativePath of ['apps/demo-frontend/.gitkeep', 'deploy/artifacts/.gitkeep']) {
            const path = join(projectRoot, relativePath);
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, '', 'utf8');
        }

        execFileSync('git', ['init', '--quiet'], { cwd: projectRoot });
        execFileSync('git', ['config', 'user.email', 'trace-test@example.invalid'], { cwd: projectRoot });
        execFileSync('git', ['config', 'user.name', 'TRACE Test'], { cwd: projectRoot });
        execFileSync('git', ['add', '.'], { cwd: projectRoot });
        execFileSync('git', ['commit', '--quiet', '-m', 'fixture'], { cwd: projectRoot });

        const dirtyMarker = join(projectRoot, 'java-index-validity-dirty-marker.txt');
        writeFileSync(dirtyMarker, 'negative fixture\n', 'utf8');
        const dirtyResult = runGenerator(projectRoot, 'pipe');
        assert.notEqual(dirtyResult.status, 0, 'dirty checkout must not generate CONFIRMED Java evidence');
        rmSync(dirtyMarker);

        assert.equal(
            execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }),
            '',
            'fixture must be clean before positive generation'
        );

        const result = runGenerator(projectRoot);
        assert.equal(result.status, 0, `Java index generation failed with status ${result.status}`);

        const traceConfig = JSON.parse(readFileSync(join(projectRoot, 'trace.config.json'), 'utf8'));
        const outPath = resolve(projectRoot, traceConfig.artifacts.outputDir, 'java-index.json');
        const content = readFileSync(outPath, 'utf8');
        assert.doesNotThrow(() => JSON.parse(content), 'Output must be valid JSON');
    } finally {
        rmSync(projectRoot, { recursive: true, force: true });
    }
});
