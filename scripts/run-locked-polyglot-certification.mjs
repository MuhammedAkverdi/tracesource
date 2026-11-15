// Historical TRACE-032 certificates bind published component bytes to an immutable
// Git authority. Pilot hotfixes must not be falsely certified as that old release.
// Run the unchanged certification corpus in an owned installation of those bytes;
// current pilot/C# behavior remains covered by its own canonical manifest steps.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCKED_STACK_BASE } from '../packages/polyglot-v1-certification/src/manifest.js';
import { verifyInstalledStack } from '../packages/polyglot-v1-certification/src/repository.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const testFile = 'tests/polyglot-v1-certification/polyglot-v1-certification.test.js';
assert.deepEqual(process.argv.slice(2), [testFile], 'Only the registered historical certification corpus may execute.');
const cache = join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const installation = mkdtempSync(join(cache, 'trace-032-locked-'));
const git = (args, cwd = root) => execFileSync('git', ['--no-replace-objects', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

try {
  try {
    verifyInstalledStack();
    console.log('TRACE-032 live authority: exact locked installation.');
  } catch (error) {
    assert.equal(error.code, 'ERR_CERTIFICATION_AUTHORITY', 'Unexpected authority failure cannot be masked.');
    console.log('TRACE-032 live authority: changed component bytes REJECTED (fail-closed).');
  }
  const archive = join(installation, 'locked.tmp');
  git(['-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', archive, LOCKED_STACK_BASE, '--', 'packages']);
  execFileSync('tar', ['-xf', archive, '-C', installation], { windowsHide: true, stdio: 'pipe' });
  rmSync(archive);
  cpSync(join(root, 'packages/polyglot-v1-certification'), join(installation, 'packages/polyglot-v1-certification'), { recursive: true });
  mkdirSync(join(installation, dirname(testFile)), { recursive: true });
  cpSync(join(root, testFile), join(installation, testFile));
  assert.deepEqual(readFileSync(join(installation, testFile)), readFileSync(join(root, testFile)), 'Historical tests stay byte-identical.');
  git(['init', '-q'], installation);
  git(['config', 'core.autocrlf', 'false'], installation);
  // Read-only object borrowing; no fetch, remote, push or original-ref mutation.
  writeFileSync(join(installation, '.git/objects/info/alternates'), git(['rev-parse', '--path-format=absolute', '--git-path', 'objects']).replaceAll('\\', '/') + '\n');
  writeFileSync(join(installation, '.git/info/exclude'), 'node_modules/\n');
  git(['add', '.'], installation);
  git(['-c', 'user.name=TRACE synthetic installation', '-c', 'user.email=trace@example.invalid', 'commit', '-qm', 'Synthetic installation of locked certification authority'], installation);
  mkdirSync(join(installation, 'node_modules'));
  symlinkSync(join(installation, 'packages/evidence-model'), join(installation, 'node_modules/evidence-model'), process.platform === 'win32' ? 'junction' : 'dir');
  symlinkSync(realpathSync(join(root, 'node_modules/typescript')), join(installation, 'node_modules/typescript'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(git(['status', '--porcelain=v1', '--untracked-files=all'], installation), '', 'Synthetic installation must start clean.');
  console.log(`TRACE-032 historical authority: ${LOCKED_STACK_BASE}; unchanged corpus; local/offline installation.`);
  const result = spawnSync(process.execPath, ['--test', testFile], { cwd: installation, env: { ...process.env, NODE_PATH: '' }, windowsHide: true, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status === null ? 1 : result.status;
} finally {
  const resolved = resolve(installation);
  assert.ok(resolved.startsWith(resolve(cache) + sep) && resolved !== resolve(root), 'Cleanup only the owned synthetic installation.');
  rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
}
