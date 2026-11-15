import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preflight } from './reconstruct.mjs';

const names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
const tool = name => realpathSync(spawnSync('/usr/bin/which', [name], { encoding: 'utf8' }).stdout.trim());
const tools = Object.fromEntries(names.map(name => [name, tool(name)]));
const tsRoot = realpathSync(process.env.TRACE_B1_TS_ROOT);
const cli = fileURLToPath(new URL('./preflight-cli.mjs', import.meta.url));

for (const missing of names) {
  test(`private PATH missing ${missing} rejects without host fallback`, () => {
    const root = mkdtempSync(join(tmpdir(), `trace-0324-b1-hide-${missing}-`));
    const bin = join(root, 'bin'); mkdirSync(bin);
    for (const name of names.filter(name => name !== missing)) {
      const path = join(bin, name);
      writeFileSync(path, `#!/bin/sh\nexec '${tools[name]}' "$@"\n`);
      chmodSync(path, 0o755);
    }
    const result = spawnSync(tools.node, [cli, tsRoot], { encoding: 'utf8',
      env: { PATH: bin, HOME: root, TMPDIR: root, npm_config_cache: join(root, 'npm-cache'), LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' } });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, new RegExp(`"reason":"RUNTIME_${missing.toUpperCase()}_UNAVAILABLE"`));
  });
}

test('wrong TypeScript version rejects explicitly', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-0324-b1-wrong-ts-'));
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'typescript', version: '5.9.2' }));
  writeFileSync(join(root, 'lib/typescript.js'), 'controlled marker');
  assert.throws(() => preflight({ tools, typescriptRoot: root }), /RUNTIME_TYPESCRIPT_UNAVAILABLE/);
});

test('missing TypeScript root exits with dependency-specific reason (A2-001 remediated)', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-0324-b1-missing-ts-'));
  const result = spawnSync(tools.node, [cli, join(root, 'absent-typescript')], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  // A2-001: Now reports the exact dependency instead of generic PREFLIGHT_REJECTED
  assert.match(result.stderr, /RUNTIME_TYPESCRIPT_UNAVAILABLE/u);
});

test('forged version metadata and arbitrary TypeScript bytes rejected by pinned authority (A2-001 remediated)', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-0324-b1-forged-ts-'));
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'typescript', version: '5.9.3' }));
  writeFileSync(join(root, 'lib/typescript.js'), 'controlled marker; no compiler');
  // A2-001: Pinned cryptographic authority rejects tampered bytes unconditionally
  assert.throws(() => preflight({ tools, typescriptRoot: root }), /RUNTIME_TYPESCRIPT_CONTENT_MISMATCH/);
  const result = spawnSync(tools.node, [cli, root], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RUNTIME_TYPESCRIPT_CONTENT_MISMATCH/u);
});

test('failed preflight removes stale portable acceptance envelope (A2-004 remediated)', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-0324-b1-stale-envelope-'));
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'typescript', version: '5.9.2' }));
  writeFileSync(join(root, 'lib/typescript.js'), 'controlled marker');
  const output = join(root, 'acceptance.json');
  const marker = '{"state":"STALE_CONFIRMED_MARKER"}\n';
  writeFileSync(output, marker);
  const check = fileURLToPath(new URL('./check-real.mjs', import.meta.url));
  const result = spawnSync(tools.node, [check, process.env.TRACE_B1_EXTERNAL_ROOT, root, output], { encoding: 'utf8',
    env: { ...process.env, HOME: root, TMPDIR: root, npm_config_cache: join(root, 'npm-cache') } });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // A2-004: Stale file must be absent — check-real.mjs deletes it at startup
  assert.equal(existsSync(output), false, 'stale envelope must not survive failed run');
});
