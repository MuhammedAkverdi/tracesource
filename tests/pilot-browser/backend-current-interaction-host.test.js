import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

test('backend current-interaction host authority matrix: exact source, multiplicity and status isolation', () => {
  const root = resolve(import.meta.dirname, '../..');
  const executable = resolve(process.env.TRACE_UI_SOURCE_TEST_EXE || resolve(root, 'dist/browser/publish/TRACE_BROWSER.exe'));
  assert.ok(existsSync(executable), 'publish current browser to dist/browser/publish first');
  const output = execFileSync(executable, ['--test-suite'], { encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, TRACE_BACKEND_BINDING_TEST_FOCUS: '1' } });
  assert.match(output, /FAILED=0/u);
  assert.match(output, /BACKEND_BINDING_WRONG_CONFIRMED=0/u);
  assert.match(output, /BACKEND_BINDING_EXPECTED_MISSED=0/u);
});
