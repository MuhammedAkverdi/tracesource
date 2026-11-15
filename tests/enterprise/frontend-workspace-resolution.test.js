import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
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
  discoverFrontendWorkspace,
  verifyFrontendWorkspace,
  resolveFrontendAlias,
  resolveFrontendImport,
  FRONTEND_WORKSPACE_ERROR_CODES,
  FrontendWorkspaceError
} from '../../packages/project-config/src/index.js';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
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

function initializeCleanRepository(root) {
  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'TRACE Test']);
  git(root, ['config', 'user.email', 'trace-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  assert.equal(git(root, ['status', '--porcelain', '--untracked-files=all']), '');
}

function createPositiveFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trace-018a-workspace-pos-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Root package.json with workspaces
  write(root, 'package.json', JSON.stringify({
    name: 'enterprise-monorepo',
    version: '1.0.0',
    private: true,
    workspaces: [
      'packages/*',
      'apps/web'
    ]
  }, null, 2));

  // Shared UI package
  write(root, 'packages/shared-ui/package.json', JSON.stringify({
    name: '@shared/ui',
    version: '1.2.0',
    main: 'src/index.ts'
  }, null, 2));
  write(root, 'packages/shared-ui/src/index.ts', 'export const Button = "button";\n');
  write(root, 'packages/shared-ui/src/button.ts', 'export const Button = () => null;\n');

  // App Core package
  write(root, 'packages/app-core/package.json', JSON.stringify({
    name: '@app/core',
    version: '2.0.0',
    main: 'src/index.ts'
  }, null, 2));
  write(root, 'packages/app-core/src/index.ts', 'export const coreHelper = () => "core";\n');

  // Features Payments package
  write(root, 'packages/features-payments/package.json', JSON.stringify({
    name: '@features/payments',
    version: '1.0.0',
    main: 'src/index.ts',
    dependencies: {
      '@shared/ui': '^1.2.0',
      '@app/core': '^2.0.0'
    }
  }, null, 2));
  write(root, 'packages/features-payments/src/index.ts', 'export const paymentService = () => "pay";\n');
  write(root, 'packages/features-payments/src/card.ts', 'export const processCard = () => true;\n');

  // Web App
  write(root, 'apps/web/package.json', JSON.stringify({
    name: 'web-app',
    version: '1.0.0',
    dependencies: {
      '@shared/ui': '^1.2.0',
      '@features/payments': '^1.0.0',
      '@app/core': '^2.0.0'
    }
  }, null, 2));
  write(root, 'apps/web/src/index.ts', 'import { Button } from "@shared/ui";\n');

  // Root tsconfig with path aliases
  write(root, 'tsconfig.json', JSON.stringify({
    compilerOptions: {
      baseUrl: '.',
      paths: {
        '@shared/ui': ['packages/shared-ui/src/index.ts'],
        '@shared/ui/*': ['packages/shared-ui/src/*'],
        '@features/payments': ['packages/features-payments/src/index.ts'],
        '@features/payments/*': ['packages/features-payments/src/*'],
        '@app/core': ['packages/app-core/src/index.ts'],
        '@app/core/*': ['packages/app-core/src/*']
      }
    }
  }, null, 2));

  initializeCleanRepository(root);
  return root;
}

test('TRACE-018A Enterprise Frontend Workspace & Alias Resolution', async (t) => {

  await t.test('1. Valid explicit multi-workspace frontend discovery and integrity', () => {
    const root = createPositiveFixture(t);
    const workspace = discoverFrontendWorkspace({ repositoryRoot: root });

    assert.equal(workspace.schemaVersion, '1.0.0');
    assert.equal(workspace.strategy, 'frontend-workspace');
    assert.match(workspace.git.commitHash, /^[a-f0-9]{40}$/);
    assert.equal(workspace.git.isClean, true);
    assert.match(workspace.workspaceSha256, /^[a-f0-9]{64}$/);

    // Packages discovered
    assert.equal(workspace.packages.length, 4);
    const packageNames = workspace.packages.map(p => p.name).sort();
    assert.deepEqual(packageNames, ['@app/core', '@features/payments', '@shared/ui', 'web-app']);

    // Check individual package details
    const sharedUi = workspace.packages.find(p => p.name === '@shared/ui');
    assert.ok(sharedUi);
    assert.equal(sharedUi.relativeRoot, 'packages/shared-ui');
    assert.equal(sharedUi.sourceRoot, 'packages/shared-ui/src');
    assert.equal(sharedUi.main, 'src/index.ts');
    assert.equal(sharedUi.evidence.packageJsonPath, 'packages/shared-ui/package.json');
    assert.match(sharedUi.evidence.fileSha256, /^[a-f0-9]{64}$/);
    assert.match(sharedUi.packageId, /^frontend-package:[a-f0-9]{64}$/);

    // Check dependencies
    assert.ok(workspace.dependencies.length >= 5);
    const paymentsDep = workspace.dependencies.filter(d => d.fromPackageId === workspace.packages.find(p => p.name === '@features/payments').packageId);
    assert.equal(paymentsDep.length, 2);

    // Check aliases
    assert.equal(workspace.aliases.length, 6);
    const aliasUi = workspace.aliases.find(a => a.pattern === '@shared/ui');
    assert.ok(aliasUi);
    assert.deepEqual(aliasUi.targets, ['packages/shared-ui/src/index.ts']);

    // Verify workspace model
    assert.equal(verifyFrontendWorkspace(workspace, { expectedHead: workspace.git.commitHash }), true);
  });

  await t.test('2. Valid explicit alias and import resolution', () => {
    const root = createPositiveFixture(t);
    const workspace = discoverFrontendWorkspace({ repositoryRoot: root });

    // Exact alias resolution
    const exactRes = resolveFrontendAlias({
      workspace,
      aliasSpecifier: '@shared/ui',
      repositoryRoot: root
    });
    assert.ok(exactRes);
    assert.equal(exactRes.status, 'CONFIRMED');
    assert.equal(exactRes.resolutionType, 'ALIAS_EXACT');
    assert.equal(exactRes.targetFile, 'packages/shared-ui/src/index.ts');

    // Wildcard alias resolution
    const wildcardRes = resolveFrontendAlias({
      workspace,
      aliasSpecifier: '@shared/ui/button',
      repositoryRoot: root
    });
    assert.ok(wildcardRes);
    assert.equal(wildcardRes.status, 'CONFIRMED');
    assert.equal(wildcardRes.resolutionType, 'ALIAS_WILDCARD');
    assert.equal(wildcardRes.targetFile, 'packages/shared-ui/src/button.ts');

    // Wildcard payments card resolution
    const paymentsRes = resolveFrontendAlias({
      workspace,
      aliasSpecifier: '@features/payments/card',
      repositoryRoot: root
    });
    assert.ok(paymentsRes);
    assert.equal(paymentsRes.status, 'CONFIRMED');
    assert.equal(paymentsRes.resolutionType, 'ALIAS_WILDCARD');
    assert.equal(paymentsRes.targetFile, 'packages/features-payments/src/card.ts');

    // Import resolution with alias and workspace package
    const importRes = resolveFrontendImport({
      workspace,
      importSpecifier: '@shared/ui',
      fromFile: 'apps/web/src/index.ts',
      repositoryRoot: root
    });
    assert.equal(importRes.status, 'CONFIRMED');
    assert.equal(importRes.targetFile, 'packages/shared-ui/src/index.ts');

    // Relative import resolution
    const relRes = resolveFrontendImport({
      workspace,
      importSpecifier: './button',
      fromFile: 'packages/shared-ui/src/index.ts',
      repositoryRoot: root
    });
    assert.equal(relRes.status, 'CONFIRMED');
    assert.equal(relRes.targetFile, 'packages/shared-ui/src/button.ts');

    // External module resolution
    const extRes = resolveFrontendImport({
      workspace,
      importSpecifier: 'react',
      fromFile: 'apps/web/src/index.ts',
      repositoryRoot: root
    });
    assert.equal(extRes.status, 'UNVERIFIED');
    assert.equal(extRes.stopReason, 'EXTERNAL_MODULE');
  });

  await t.test('3. Deterministic repeated generation produces byte-identical model and sha256', () => {
    const root = createPositiveFixture(t);
    const runs = [];
    for (let i = 0; i < 5; i++) {
      runs.push(discoverFrontendWorkspace({ repositoryRoot: root }));
    }
    const firstCanonical = canonicalJson(runs[0]);
    const firstSha = runs[0].workspaceSha256;
    for (let i = 1; i < runs.length; i++) {
      assert.equal(canonicalJson(runs[i]), firstCanonical);
      assert.equal(runs[i].workspaceSha256, firstSha);
    }
  });

  await t.test('4. Missing workspace path fails closed with ERR_FRONTEND_WORKSPACE_PACKAGE_MISSING', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-missing-path-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'broken-monorepo',
      workspaces: ['packages/missing-lib']
    }, null, 2));

    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MISSING);
      return true;
    });
  });

  await t.test('5. Workspace path escape fails closed with ERR_FRONTEND_WORKSPACE_PATH_ESCAPE', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-path-escape-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'escape-monorepo',
      workspaces: ['../outside-pkg']
    }, null, 2));

    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
      return true;
    });
  });

  await t.test('6. Symlink escape fails closed with ERR_FRONTEND_WORKSPACE_PATH_ESCAPE', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-symlink-'));
    const external = mkdtempSync(join(tmpdir(), 'trace-018a-ext-'));
    t.after(() => {
      rmSync(root, { recursive: true, force: true });
      rmSync(external, { recursive: true, force: true });
    });

    write(external, 'package.json', JSON.stringify({ name: '@escaped/pkg', version: '1.0.0' }));

    write(root, 'package.json', JSON.stringify({
      name: 'symlink-monorepo',
      workspaces: ['packages/*']
    }, null, 2));
    mkdirSync(join(root, 'packages'), { recursive: true });

    let symlinkCreated = false;
    try {
      symlinkSync(external, join(root, 'packages', 'escaped'), 'junction');
      symlinkCreated = true;
    } catch {
      // Junction/symlink might require admin on some Windows environments
    }

    if (symlinkCreated) {
      initializeCleanRepository(root);
      assert.throws(() => {
        discoverFrontendWorkspace({ repositoryRoot: root });
      }, (error) => {
        assert.ok(error instanceof FrontendWorkspaceError);
        assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
        return true;
      });
    }
  });

  await t.test('7. Duplicate package/workspace identity fails closed with ERR_FRONTEND_WORKSPACE_IDENTITY_AMBIGUOUS', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-dup-identity-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'dup-monorepo',
      workspaces: ['packages/*']
    }, null, 2));

    write(root, 'packages/pkg-a/package.json', JSON.stringify({ name: '@shared/duplicate', version: '1.0.0' }));
    write(root, 'packages/pkg-b/package.json', JSON.stringify({ name: '@shared/duplicate', version: '2.0.0' }));

    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_IDENTITY_AMBIGUOUS);
      return true;
    });
  });

  await t.test('8. Missing alias target fails closed with ERR_FRONTEND_ALIAS_TARGET_MISSING', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-missing-alias-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({ name: 'test-app', version: '1.0.0' }));
    write(root, 'tsconfig.json', JSON.stringify({
      compilerOptions: {
        baseUrl: '.',
        paths: {
          '@missing': ['src/does-not-exist.ts']
        }
      }
    }, null, 2));

    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_MISSING);
      return true;
    });
  });

  await t.test('9. Conflicting alias definitions fail closed with ERR_FRONTEND_ALIAS_CONFLICT', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-conflict-alias-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'conflict-app',
      workspaces: ['packages/*']
    }, null, 2));

    write(root, 'packages/pkg-a/package.json', JSON.stringify({ name: 'pkg-a', version: '1.0.0' }));
    write(root, 'packages/pkg-a/src/a.ts', 'export const a = 1;\n');
    write(root, 'packages/pkg-a/tsconfig.json', JSON.stringify({
      compilerOptions: {
        baseUrl: '.',
        paths: {
          '@conflict': ['src/a.ts']
        }
      }
    }, null, 2));

    write(root, 'packages/pkg-b/package.json', JSON.stringify({ name: 'pkg-b', version: '1.0.0' }));
    write(root, 'packages/pkg-b/src/b.ts', 'export const b = 2;\n');
    write(root, 'packages/pkg-b/tsconfig.json', JSON.stringify({
      compilerOptions: {
        baseUrl: '.',
        paths: {
          '@conflict': ['src/b.ts']
        }
      }
    }, null, 2));

    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_CONFLICT);
      return true;
    });
  });

  await t.test('10. Alias target path escape fails closed with ERR_FRONTEND_ALIAS_TARGET_ESCAPE', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-alias-escape-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({ name: 'escape-alias-app', version: '1.0.0' }));
    write(root, 'tsconfig.json', JSON.stringify({
      compilerOptions: {
        baseUrl: '.',
        paths: {
          '@outside': ['../../outside.ts']
        }
      }
    }, null, 2));

    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE);
      return true;
    });
  });

  await t.test('11. Malformed relevant configuration fails closed', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-malformed-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', '{ bad json');
    initializeCleanRepository(root);

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MALFORMED);
      return true;
    });
  });

  await t.test('12. Dirty Git repository fails closed with ERR_FRONTEND_WORKSPACE_REPOSITORY_DIRTY', () => {
    const root = createPositiveFixture(t);
    write(root, 'packages/shared-ui/src/untracked.ts', 'export const dirty = true;\n');

    assert.throws(() => {
      discoverFrontendWorkspace({ repositoryRoot: root });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.REPOSITORY_DIRTY);
      return true;
    });
  });

  await t.test('13. Tampered workspace artifact fails verification with ERR_FRONTEND_WORKSPACE_CHECKSUM_MISMATCH', () => {
    const root = createPositiveFixture(t);
    const workspace = discoverFrontendWorkspace({ repositoryRoot: root });

    const tampered = JSON.parse(JSON.stringify(workspace));
    tampered.packages[0].name = '@tampered/name';

    assert.throws(() => {
      verifyFrontendWorkspace(tampered, { expectedHead: workspace.git.commitHash });
    }, (error) => {
      assert.ok(error instanceof FrontendWorkspaceError);
      assert.equal(error.code, FRONTEND_WORKSPACE_ERROR_CODES.CHECKSUM_MISMATCH);
      return true;
    });
  });

  await t.test('14. Single-project backward compatibility', () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-018a-single-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    write(root, 'package.json', JSON.stringify({
      name: 'single-app',
      version: '1.0.0'
    }, null, 2));
    write(root, 'src/index.ts', 'export const main = 1;\n');

    initializeCleanRepository(root);

    const workspace = discoverFrontendWorkspace({ repositoryRoot: root });
    assert.equal(workspace.packages.length, 1);
    assert.equal(workspace.packages[0].name, 'single-app');
    assert.equal(workspace.packages[0].relativeRoot, '.');
    assert.equal(workspace.packages[0].sourceRoot, 'src');
    assert.equal(verifyFrontendWorkspace(workspace, { expectedHead: workspace.git.commitHash }), true);
  });

  await t.test('15. Ambiguous target during import resolution fails closed as UNVERIFIED', () => {
    const root = createPositiveFixture(t);
    // Create duplicate conflicting files for wildcard resolution
    write(root, 'packages/shared-ui/src/ambig.ts', 'export const ambig = 1;\n');
    write(root, 'packages/shared-ui/src/ambig.tsx', 'export const ambig = 2;\n');
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'add ambiguous files']);

    const workspace = discoverFrontendWorkspace({ repositoryRoot: root });
    const res = resolveFrontendImport({
      workspace,
      importSpecifier: '@shared/ui/ambig',
      fromFile: 'apps/web/src/index.ts',
      repositoryRoot: root
    });

    assert.equal(res.status, 'UNVERIFIED');
    assert.equal(res.stopReason, 'AMBIGUOUS_ALIAS_TARGET');
  });

  await t.test('16. Conflicting alias and workspace targets fail closed with CONFLICTING_ALIAS_WORKSPACE', () => {
    const root = createPositiveFixture(t);
    // Add an alias pointing to a DIFFERENT file than the package main
    write(root, 'packages/shared-ui/src/alt.ts', 'export const alt = 1;\n');
    write(root, 'tsconfig.json', JSON.stringify({
      compilerOptions: {
        baseUrl: '.',
        paths: {
          '@shared/ui': ['packages/shared-ui/src/alt.ts']
        }
      }
    }, null, 2));
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'add conflicting alias']);

    const workspace = discoverFrontendWorkspace({ repositoryRoot: root });
    const res = resolveFrontendImport({
      workspace,
      importSpecifier: '@shared/ui',
      fromFile: 'apps/web/src/index.ts',
      repositoryRoot: root
    });

    assert.equal(res.status, 'UNVERIFIED');
    assert.equal(res.stopReason, 'CONFLICTING_ALIAS_WORKSPACE');
  });
});
