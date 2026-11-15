import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('maintained twin and E1 drivers retain independent form observation and awaited arm preparation', () => {
  const source = readFileSync('tests/external-gate/score-driver/Driver.cs','utf8').replaceAll('\r\n','\n');
  const generated = readFileSync('tests/bank-twin/score-driver/Driver.cs','utf8').replaceAll('\r\n','\n');
  // int35d maintains the Twin driver independently. Byte-preserving preparation
  // is tested in prepare-driver.test.mjs; both observers still need the same
  // native submit capture and terminal preparation before dispatch.
  for (const driver of [source, generated]) {
    assert.ok(driver.includes('window.addEventListener(\'submit\', onSubmitCapture, true)'));
    assert.ok(driver.includes('await PrepareCaptureAsync(step, result);'));
    assert.ok(driver.includes('__e1NativeSubmit'));
  }
});
