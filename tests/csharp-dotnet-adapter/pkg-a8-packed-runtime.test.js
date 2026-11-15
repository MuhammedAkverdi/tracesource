import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const repo = fileURLToPath(new URL('../..', import.meta.url));
test('PKG-B3-F02: offline npm unpack imports entrypoint with complete runtime dependency closure', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-pkg-a8-npm-'));
  try {
    const env = { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' };
    const manifests = new Map();
    for (const name of ['csharp-dotnet-adapter', 'language-adapter-sdk']) {
      const source = join(repo, 'packages', name), target = join(root, 'packages', name);
      mkdirSync(target, { recursive: true });
      const npmCli = process.platform === 'win32' ? execFileSync('where.exe', ['npm.cmd'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/u)
        .map(path => join(dirname(path), 'node_modules/npm/bin/npm-cli.js')).find(existsSync) : null;
      const command = npmCli ? process.execPath : 'npm';
      const args = [...(npmCli ? [npmCli] : []), 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', root];
      const manifest = JSON.parse(execFileSync(command, args, { cwd: source, env, encoding: 'utf8', windowsHide: true, timeout: 60000 }))[0];
      manifests.set(name, manifest);
      execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xzf', manifest.filename, '-C', `packages/${name}`, '--strip-components=1'], { cwd: root, windowsHide: true, timeout: 30000 });
    }
    mkdirSync(join(root, 'node_modules'));
    symlinkSync(join(repo, 'packages/evidence-model'), join(root, 'node_modules/evidence-model'), process.platform === 'win32' ? 'junction' : 'dir');
    const adapter = join(root, 'packages/csharp-dotnet-adapter');
    const included = manifests.get('csharp-dotnet-adapter').files.map(file => file.path);
    for (const required of ['src/source-decoding.js', 'src/compile-membership.js', 'engine/TraceCSharpEngine.cs']) assert.ok(included.includes(required), required);
    // Follow every literal relative import/export/dynamic import in the actual
    // unpacked runtime files, rather than mirroring package.json's allow-list.
    const scan = directory => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) scan(path);
        else if (entry.name.endsWith('.js')) {
          const source = readFileSync(path, 'utf8');
          for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/gu)) {
            if (match[1].startsWith('.')) assert.ok(existsSync(resolve(dirname(path), match[1])), `${entry.name}: ${match[1]}`);
          }
        }
      }
    };
    scan(join(adapter, 'src'));
    const probe = join(root, 'import.mjs');
    writeFileSync(probe, `const api = await import(${JSON.stringify(pathToFileURL(join(adapter, 'src/index.js')).href)}); if (typeof api.createCsharpAdapter !== 'function' || typeof api.createCsharpVerifier !== 'function') process.exit(2);`);
    const result = spawnSync(process.execPath, [probe], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    // A separate process prevents module caching from hiding the original defect.
    rmSync(join(adapter, 'src/source-decoding.js'));
    const missing = spawnSync(process.execPath, [probe], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.notEqual(missing.status, 0); assert.match(missing.stderr, /ERR_MODULE_NOT_FOUND/u);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
