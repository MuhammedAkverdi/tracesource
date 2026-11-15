import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../scripts/verify-package-imports.mjs', import.meta.url));
function check(files) {
  const root = mkdtempSync(join(tmpdir(), 'trace-import-gate-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = join(root, name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text);
    }
    return spawnSync(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', checker, '--root', root],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('package gate links aliases, defaults, stars, namespace reexports, cycles and builtins without evaluation', () => {
  const result = check({
    'main.mjs': `import value, {renamed, space, cycle} from './barrel.js'; import {readFileSync as read} from 'node:fs'; throw Error('MUST_NOT_EVALUATE');`,
    'barrel.js': `export {default, value as renamed} from './leaf.js'; export * as space from './leaf.js'; export * from './cycle.mjs';`,
    'leaf.js': `export default 1; export const value = 2;`,
    'cycle.mjs': `import './barrel.js'; export const cycle = true;`
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).modules, 4);
});

for (const [name, files] of Object.entries({
  named: { 'a.js': `import {missing as alias} from './b.mjs';`, 'b.mjs': 'export const other = 1;' },
  default: { 'a.js': `import missing from './b.mjs';`, 'b.mjs': 'export const other = 1;' },
  reexport: { 'a.js': `export {missing as alias} from './b.mjs';`, 'b.mjs': 'export const other = 1;' },
  builtin: { 'a.js': `import {missing} from 'node:fs';` },
  target: { 'a.js': `import './missing.js';` },
  syntax: { 'a.js': 'export const = ;' },
  unreachable: { 'entry.js': 'export const ok = 1;', 'unused.js': `import {missing} from './entry.js';` },
  ambiguous: { 'a.js': `import {value} from './b.js';`, 'b.js': `export * from './c.js'; export * from './d.js';`, 'c.js': 'export const value=1;', 'd.js': 'export const value=2;' },
  contract: { 'packages/csharp-dotnet-adapter/src/dotnet-sdk-source.js': 'export const future=1;',
    'packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js': 'export const old=1;' }
})) test('package gate rejects ' + name + ' integrity failure', () => {
  const result = check(files);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'CONF_MAP_PACKAGE_IMPORT_INVALID');
});
