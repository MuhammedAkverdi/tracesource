// BANK V10 section 11: the portable TRACE Browser and the Chrome DevTools panel
// must agree on identical synthetic evidence slices.
//
// The browser is C# and the panel is JavaScript, so agreement cannot be had by
// sharing a module. It is established instead by a golden file: this test runs the
// REAL panel.js over a set of synthetic slices and requires the committed goldens to
// match it exactly, and then requires the built browser to reproduce those same
// goldens. If panel.js rendering changes and the browser is not updated with it,
// this test fails.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const root = resolve(import.meta.dirname, '..', '..');
const goldenPath = join(root, 'pilot', 'browser', 'tests', 'panel-goldens.json');
const generator = join(root, 'pilot', 'browser', 'tests', 'generate-panel-goldens.mjs');

const browserExe = join(
  root, 'dist', 'browser', 'bin', 'Release', 'net9.0-windows', 'win-x64', 'TRACE_BROWSER.exe');
const publishedExe = join(root, 'dist', 'browser', 'publish', 'TRACE_BROWSER.exe');

test('V10 goldens are exactly what the real DevTools panel renders', async () => {
  const { buildGoldens } = await import(pathToFileURL(generator).href);

  // Normalised through JSON so the comparison is against what a golden FILE can
  // hold: on disk, an absent property and an explicit undefined are the same thing.
  const regenerated = JSON.parse(JSON.stringify({
    schemaVersion: 'trace.browser.panel-goldens/1',
    cases: buildGoldens()
  }));

  assert.ok(existsSync(goldenPath), 'panel-goldens.json must be committed');
  const committed = JSON.parse(readFileSync(goldenPath, 'utf8'));

  assert.equal(committed.schemaVersion, regenerated.schemaVersion);
  assert.deepEqual(
    committed.cases,
    regenerated.cases,
    'Committed goldens drifted from panel.js. Regenerate with generate-panel-goldens.mjs --write and re-check the browser.');
});

test('V10 goldens cover the node types and the fail-closed paths', () => {
  const committed = JSON.parse(readFileSync(goldenPath, 'utf8'));
  const names = committed.cases.map(entry => entry.name);

  for (const required of [
    'graph-exact-match',
    'graph-all-node-types',
    'graph-no-match',
    'graph-ambiguous',
    'binding-exact-match',
    'binding-no-match',
    'binding-ambiguous',
    'bindings-not-an-array',
    'binding-without-contract-throws'
  ]) {
    assert.ok(names.includes(required), `golden case missing: ${required}`);
  }

  // Every rendered case must stop at the unproven edge rather than claim a chain.
  for (const entry of committed.cases) {
    if (!entry.view) continue;
    assert.equal(entry.view.statusLevel, 'TRACE_STOPPED', `${entry.name} must render TRACE_STOPPED`);
    const stop = entry.view.cards.filter(card => card.type === 'TRACE STOPPED');
    assert.equal(stop.length, 1, `${entry.name} must render exactly one stop card`);
    assert.equal(stop[0].state, 'STOPPED', `${entry.name} stop card must never be CONFIRMED`);
  }

  // V12.1: a verified bridge ENTITY/TABLE `name` is visible; a stop before
  // persistence shows no ENTITY/TABLE; an UNVERIFIED TABLE is never CONFIRMED.
  const card = (name, predicate) => committed.cases.find(entry => entry.name === name).view.cards
    .filter(item => item.kind === 'node').filter(predicate);
  assert.deepEqual(card('graph-all-node-types', item => item.type === 'TABLE').map(item => item.content),
    ['transfers', 'dbo.transfers', 'BANKDB.dbo.transfers', 'ledger.AccountTransactions', 'dbo.transfers']);
  assert.deepEqual(card('graph-all-node-types', item => item.type === 'ENTITY').map(item => item.content),
    ['Bank.Entities.Transfer', 'Bank.Entities.AccountTransaction', 'Bank.Entities.Legacy']);
  assert.equal(card('graph-stopped-before-table', item => item.type === 'TABLE' || item.type === 'ENTITY').length, 0);
  assert.deepEqual(card('graph-unverified-table', item => item.type === 'TABLE').map(item => item.state), ['UNVERIFIED']);

  // The widest case must actually exercise every node type V10 section 10 lists.
  const wide = committed.cases.find(entry => entry.name === 'graph-all-node-types');
  const types = new Set(wide.view.cards.filter(card => card.kind === 'node').map(card => card.type));
  for (const type of [
    'UI_ELEMENT', 'UI_SOURCE', 'EXPRESSION', 'HOOK', 'HTTP', 'CONTRACT',
    'CONTROLLER', 'SERVICE', 'CALLABLE', 'REPOSITORY', 'ENTITY', 'TABLE'
  ]) {
    assert.ok(types.has(type), `golden coverage missing node type: ${type}`);
  }
});

test('V10 the built TRACE Browser reproduces the panel goldens', () => {
  const exe = existsSync(publishedExe) ? publishedExe : browserExe;
  if (!existsSync(exe)) {
    assert.fail(
      `TRACE_BROWSER.exe not built. Run: dotnet publish pilot/browser/src/TraceBrowser/TraceBrowser.csproj ` +
      `-c Release -r win-x64 --self-contained true -o dist/browser/publish`);
  }

  // The goldens are handed in explicitly so the test proves the CURRENT panel output
  // is reproduced, not a stale copy embedded at build time.
  const temporary = mkdtempSync(join(os.tmpdir(), 'trace-browser-goldens-'));
  try {
    const handOff = join(temporary, 'panel-goldens.json');
    writeFileSync(handOff, readFileSync(goldenPath));

    // A bounded run: a stale or wrong executable must fail the test, never hang it.
    const output = execFileSync(exe, ['--test-suite', '--golden', handOff], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
      killSignal: 'SIGKILL'
    });

    assert.match(output, /TEST_SUITE_PASS/u, output);
    assert.match(output, /FAILED=0/u, output);
    assert.doesNotMatch(output, /\bFAIL\b\s{2}/u, 'no individual browser check may fail');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
