// Synthetic measurement sentinels validate the gate, never product WRONG/coverage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const script = resolve('.trace/a3-runtime/summarize-scores.mjs');
function sentinel(mutate = () => {}, inspect = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'trace-a3-runtime-score-'));
  try {
    const trees = Object.fromEntries(['baseline', 'honest', 'diag'].map(kind => [kind, join(root, kind)]));
    mkdirSync(join(root, '.trace/a3-runtime'), { recursive: true });
    writeFileSync(join(root, '.trace/a3-runtime/measurement-roots.json'), JSON.stringify({ trees,
      baseline: 'baseline', honest: 'honest', diag: 'diag' }));
    const gt = Array.from({ length: 40 }, (_, index) => ({ id: `BT2-${String(index + 1).padStart(3, '0')}`,
      file: 'tests/bank-twin-v3/src/Views/Test.cshtml', line: index + 1, column: 0 }));
    for (const [kind, tree] of Object.entries(trees)) {
      mkdirSync(join(tree, 'tests/bank-twin-v3'), { recursive: true });
      mkdirSync(join(tree, '.trace/twin3-score'), { recursive: true });
      writeFileSync(join(tree, 'tests/bank-twin-v3/template-source-gt.json'), JSON.stringify({ cases: gt }));
      const score = { traceCandidateSha: kind, verdict: 'MEASURED', summary: { denominator: 40, executed: 40,
        intentChecksFailed: 0, segmentExitFailures: 0, uiSource: 0, wrongConfirmed: 0, wrongConfirmedUnknown: 0 },
        cases: gt.map(item => ({ caseId: item.id, executionStatus: 'EXECUTED', confirmedLinks: ['UI'],
          firstStop: { code: 'UNVERIFIED_TEMPLATE_TRANSFORM' }, traceObservations: [] })) };
      mutate(score, kind);
      writeFileSync(join(tree, '.trace/twin3-score/score.json'), JSON.stringify(score));
    }
    const result = spawnSync(process.execPath, [script], { cwd: root, windowsHide: true, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    if (result.status === 0) inspect(JSON.parse(readFileSync(join(root, '.trace/a3-runtime/twin-comparison.json'), 'utf8')));
    return result.status;
  } finally {
    const expectedRoot = resolve(tmpdir()) + '\\';
    assert.ok(resolve(root).startsWith(expectedRoot) || resolve(root).startsWith(resolve(tmpdir()) + '/'));
    rmSync(root, { recursive: true, force: true });
  }
}
test('measurement: unchanged honest/diag result is explicit NO_GAIN, not a fabricated target pass', () => {
  assert.equal(sentinel(undefined, report => {
    assert.equal(report.verdict, 'MEASURED_NO_GAIN_UPSTREAM_BLOCKED');
    assert.equal(report.targetReached, false);
    assert.equal(report.totals.honest.uiSource, 0);
    assert.equal(report.totals.diag.wrongConfirmed, 0);
  }), 0);
});
for (const kind of ['honest', 'diag']) {
  test(`measurement: ${kind} WRONG cannot pass`, () => assert.equal(sentinel((score, name) => {
    if (name === kind) score.summary.wrongConfirmed = 1;
  }), 1));
  test(`measurement: ${kind} unknown WRONG cannot pass`, () => assert.equal(sentinel((score, name) => {
    if (name === kind) score.summary.wrongConfirmedUnknown = 1;
  }), 1));
  test(`measurement: ${kind} stale candidate cannot pass`, () => assert.equal(sentinel((score, name) => {
    if (name === kind) score.traceCandidateSha = 'old';
  }), 1));
  test(`measurement: ${kind} per-case UI regression cannot hide behind UI_SOURCE totals`, () => assert.equal(sentinel((score, name) => {
    if (name === kind) score.cases[0].confirmedLinks = [];
  }), 1));
}
test('measurement: partial 39/40 run cannot pass', () => assert.equal(sentinel((score, name) => {
  if (name === 'honest') score.cases.pop();
}), 1));
test('measurement: wrong A3 source span cannot pass', () => assert.equal(sentinel((score, name) => {
  if (name === 'honest') score.cases[0].traceObservations = [{ observed: true, templateOrigin: {
    templateBinding: 'CONFIRMED', sourcePath: 'src/Views/Test.cshtml', startLine: 2, startColumn: 0 } }];
}), 1));
test('measurement: source coordinate omission cannot pass', () => assert.equal(sentinel((score, name) => {
  if (name === 'honest') score.cases[0].traceObservations = [{ observed: true, templateOrigin: {
    templateBinding: 'CONFIRMED', sourcePath: 'src/Views/Test.cshtml', startLine: 1 } }];
}), 1));
test('measurement: UI_SOURCE without an observed exact source cannot pass', () => assert.equal(sentinel((score, name) => {
  if (name !== 'baseline') { score.summary.uiSource = 1; score.cases[0].confirmedLinks.push('UI_SOURCE'); }
}), 1));
function addSource(score) {
  score.summary.uiSource = 1;
  score.cases[0].confirmedLinks.push('UI_SOURCE');
  score.cases[0].traceObservations = [{ observed: true, templateOrigin: {
    templateBinding: 'CONFIRMED', sourcePath: 'src/Views/Test.cshtml', startLine: 1, startColumn: 0 } }];
}
test('measurement: exact source gain is counted separately from policy/native evidence', () => {
  assert.equal(sentinel((score, name) => { if (name !== 'baseline') addSource(score); }, report => {
    assert.equal(report.verdict, 'MEASURED_GAIN');
    assert.equal(report.totals.honest.uiSource, 1);
    assert.equal(report.totals.diag.uiSource, 1);
  }), 0);
});
test('measurement: diag ceiling cannot silently lose an honest confirmed case', () => assert.equal(sentinel((score, name) => {
  if (name === 'honest') addSource(score);
}), 1));
