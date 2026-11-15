import test from 'node:test';
import assert from 'node:assert';
import { writeFileSync, mkdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import os from 'node:os';
import crypto from 'node:crypto';
import { validateConfig, loadConfig, ERROR_CODES, ConfigError } from '../index.js';

let testRepoRoot;

function setupRepo() {
    const id = crypto.randomBytes(8).toString('hex');
    testRepoRoot = join(os.tmpdir(), `trace-test-repo-${id}`);

    if (existsSync(testRepoRoot)) rmSync(testRepoRoot, { recursive: true, force: true });
    mkdirSync(testRepoRoot, { recursive: true });

    execSync('git init', { cwd: testRepoRoot, stdio: 'ignore' });
    execSync('git config user.name "Test User"', { cwd: testRepoRoot, stdio: 'ignore' });
    execSync('git config user.email "test@example.com"', { cwd: testRepoRoot, stdio: 'ignore' });

    mkdirSync(join(testRepoRoot, 'apps/demo-frontend'), { recursive: true });
    mkdirSync(join(testRepoRoot, 'apps/demo-backend'), { recursive: true });

    writeFileSync(join(testRepoRoot, 'README.md'), 'Test repo');
    execSync('git add README.md', { cwd: testRepoRoot, stdio: 'ignore' });
    execSync('git commit -m "Initial commit"', { cwd: testRepoRoot, stdio: 'ignore' });
}

function cleanupRepo() {
    if (testRepoRoot && existsSync(testRepoRoot)) {
        rmSync(testRepoRoot, { recursive: true, force: true });
    }
}

function writeConfig(obj) {
    writeFileSync(join(testRepoRoot, 'trace.config.json'), JSON.stringify(obj, null, 2));
}

test('Config Validator', async (t) => {
    t.beforeEach(setupRepo);
    t.afterEach(cleanupRepo);

    await t.test('1. Valid configuration and clean Git state', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        writeConfig(config);

        execSync('git add trace.config.json', { cwd: testRepoRoot, stdio: 'ignore' });
        execSync('git commit -m "Add config"', { cwd: testRepoRoot, stdio: 'ignore' });

        const result = loadConfig(testRepoRoot);
        assert.strictEqual(result.version, "1.0.0");
        assert.strictEqual(result.git.isClean, true);
        assert.ok(result.git.commitHash.match(/^[0-9a-f]{40}$/));
    });

    await t.test('2. Missing required field', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.MISSING_FIELD;
        });
    });

    await t.test('3. Invalid field type', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: 123, strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.INVALID_TYPE;
        });
    });

    await t.test('4. Nonexistent configured path', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/nonexistent-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.PATH_NOT_FOUND;
        });
    });

    await t.test('5. Lexical path escape attempt', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "../deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.PATH_ESCAPE;
        });
    });

    await t.test('6. Symlink path escape attempt', () => {
        const externalDir = join(os.tmpdir(), `trace-escape-${crypto.randomBytes(4).toString('hex')}`);
        mkdirSync(externalDir, { recursive: true });
        const symlinkPath = join(testRepoRoot, 'apps/symlink-frontend');

        try {
            // Using 'junction' for windows compatibility where possible, but works as symlink on nix
            symlinkSync(externalDir, symlinkPath, 'junction');
            const config = {
                version: "1.0.0",
                frontend: { root: "apps/symlink-frontend", strategy: "vite" },
                backend: { root: "apps/demo-backend", strategy: "maven" },
                artifacts: { outputDir: "deploy/artifacts" }
            };
            assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
                return err instanceof ConfigError && err.code === ERROR_CODES.PATH_ESCAPE;
            });
        } finally {
            if (existsSync(externalDir)) rmSync(externalDir, { recursive: true, force: true });
        }
    });

    await t.test('7. Unsupported schema version', () => {
        const config = {
            version: "2.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNSUPPORTED_VERSION;
        });
    });

    await t.test('8. Unsupported frontend strategy', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "webpack" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNSUPPORTED_STRATEGY;
        });
    });

    await t.test('9. Unsupported backend strategy', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "gradle" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNSUPPORTED_STRATEGY;
        });
    });

    await t.test('10. Unknown root field', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" },
            extra: "something"
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNKNOWN_FIELD;
        });
    });

    await t.test('11. Unknown frontend field', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite", extra: "x" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNKNOWN_FIELD;
        });
    });

    await t.test('12. Unknown backend field', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven", extra: "x" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNKNOWN_FIELD;
        });
    });

    await t.test('13. Unknown artifacts field', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts", extra: "x" }
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.UNKNOWN_FIELD;
        });
    });

    await t.test('14. Dirty Git state is never reported clean', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };
        writeConfig(config);

        const result = loadConfig(testRepoRoot);
        assert.strictEqual(result.git.isClean, false, "Repo should be dirty");
    });

    await t.test('15. Invalid/non-Git repository identity', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" }
        };

        // Remove .git directory to simulate non-git repo
        rmSync(join(testRepoRoot, '.git'), { recursive: true, force: true });
        writeConfig(config);

        assert.throws(() => loadConfig(testRepoRoot), (err) => {
            return err instanceof ConfigError && err.code === ERROR_CODES.GIT_UNAVAILABLE;
        });
    });

    await t.test('16. Strict schema rejects secret/credential fields', () => {
        const config = {
            version: "1.0.0",
            frontend: { root: "apps/demo-frontend", strategy: "vite" },
            backend: { root: "apps/demo-backend", strategy: "maven" },
            artifacts: { outputDir: "deploy/artifacts" },
            accessToken: "secret-value"
        };
        assert.throws(() => validateConfig(testRepoRoot, config), (err) => {
            // Because we removed broad checking and rely on strict keys, it fails with UNKNOWN_FIELD
            return err instanceof ConfigError && err.code === ERROR_CODES.UNKNOWN_FIELD;
        });
    });
});
