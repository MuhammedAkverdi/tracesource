import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = join(root, 'pilot', 'browser', 'src', 'TraceBrowser', 'Trace', 'event-registry.js');
const verifier = join(root, 'pilot', 'runtime', 'verify-integrity.mjs');
const digest = value => createHash('sha256').update(value).digest('hex');
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) :
  Array.isArray(value) ? `[${value.map(canonical).join(',')}]` :
    `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;

test('A1 browser resource is load-bearing in the existing component integrity verifier without a bank ZIP', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'trace-a1-integrity-'));
  try {
    const browser = join(temporary, 'pilot', 'browser');
    mkdirSync(browser, { recursive: true });
    const copied = join(browser, 'event-registry.js');
    copyFileSync(script, copied);
    const component = { path: 'pilot/browser', sha256: digest(canonical([
      { file: 'pilot/browser/event-registry.js', sha256: digest(readFileSync(copied)) }
    ])) };
    writeFileSync(join(temporary, 'VERSION.json'), `${canonical({ components: [component] })}\n`);
    const check = () => spawnSync(process.execPath, [verifier, temporary], { encoding: 'utf8', windowsHide: true });
    const clean = check();
    assert.equal(clean.status, 0, clean.stderr);
    appendFileSync(copied, '\n// tamper\n');
    const tampered = check();
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /PACKAGE_INTEGRITY_COMPROMISED/);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
