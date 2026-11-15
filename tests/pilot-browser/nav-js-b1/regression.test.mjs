import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
test('NAV-JS B1/B2: sticky realm witnesses, host/CDP delta64 and forms190 preserve K5/K6', { timeout: 180000 }, () => {
  const result = spawnSync(process.execPath, ['tests/pilot-browser/nav-js-b1/run.mjs'],
    { windowsHide: true, encoding: 'utf8', timeout: 170000, maxBuffer: 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
