// V12.7-A3: the template origin set embedded in the TRACE Browser self-test is
// exactly what the production analyzer and server projection produce from the
// fixture repository (no hand-edited authority), and the served fixture pages use
// only markup whose origin the fixture ground truth states.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { a3FixtureBody } from '../../pilot/browser/tests/generate-a3-template-origins.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', 'pilot', 'browser', 'tests', 'fixtures', 'v127-a3');

test('A3 fixture: committed template origin set equals a fresh production build', () => {
  const committed = readFileSync(join(fixtures, 'a3-template-origins.json'), 'utf8').replace(/\r\n?/gu, '\n');
  assert.equal(committed, a3FixtureBody() + '\n', 'regenerate with: node pilot/browser/tests/generate-a3-template-origins.mjs');
  const body = JSON.parse(committed);
  assert.equal(body.state, 'READY');
  assert.equal(body.set.candidates.length, 91);
});

test('A3 fixture: served pages carry the privacy sentinels only where the ground truth expects them', () => {
  const detail = readFileSync(join(fixtures, 'a3-detail.html'), 'utf8');
  assert.ok(detail.includes('TR330006100519786457841326'), 'rendered dynamic id sentinel (IBAN-like)');
  assert.ok(detail.includes('CfDJ8-fixture-antiforgery-value'), 'rendered antiforgery sentinel');
  const set = readFileSync(join(fixtures, 'a3-template-origins.json'), 'utf8');
  for (const value of ['TR330006100519786457841326', 'CfDJ8', 'history-action', 'History']) assert.ok(!set.includes(value), value);
});
