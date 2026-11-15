import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('driver preparation preserves independent native-form observer and Twin preparation', () => {
  const path = 'tests/bank-twin/score-driver/Driver.cs';
  const before = readFileSync(path);
  execFileSync(process.execPath, ['tests/bank-twin/prepare-driver.mjs'], { windowsHide: true });
  assert.deepEqual(readFileSync(path), before);
  const text = before.toString('utf8');
  for (const anchor of ['__e1NativeSubmit', 'NativeSubmitObservation', 'TracePreparationTiming.ArmAsync'])
    assert.ok(text.includes(anchor), anchor);
});

test('missing native observer refuses preparation without replacing driver bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-twin-preparation-negative-'));
  const dir = join(root, 'tests/bank-twin/score-driver');
  mkdirSync(dir, { recursive: true });
  const source = 'private static bool IsCase(string? id) => Regex.IsMatch(id, @"^(BT|BT2)-[0-9]{3}$");';
  const file = join(dir, 'Driver.cs');
  writeFileSync(file, source);
  assert.throws(() => execFileSync(process.execPath, [resolve('tests/bank-twin/prepare-driver.mjs')],
    { cwd: root, windowsHide: true, stdio: 'pipe' }), e => e.status === 1 && e.stderr.toString().includes('TWIN_DRIVER_SOURCE_ANCHOR_MISSING'));
  assert.equal(readFileSync(file, 'utf8'), source);
});
