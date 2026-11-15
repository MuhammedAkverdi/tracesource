import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = '.trace/cov18';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
// Reproduce the unrelated pre-existing assertion with BOTH original modules.
// Keep baseline imports beside their dependencies; never overwrite a repo file.
if (process.argv.includes('--baseline-cov11b')) {
  const dir = 'packages/multi-repo-workspace/src/';
  const files = [dir + 'confidence-map-cov18-baseline.js', dir + 'confidence-jquery-cov18-baseline.js', 'tests/.cov18-cov11b-baseline.test.mjs'];
  assert.ok(!files.some(existsSync), 'Baseline scratch file already exists');
  try {
    const source = path => execFileSync('git', ['show', 'c0db3214049d082c6d601abd1c189a84607cd1f5:' + path], { encoding: 'utf8' });
    writeFileSync(files[0], source(dir + 'confidence-map.js').replace("'./confidence-jquery.js'", "'./confidence-jquery-cov18-baseline.js'"));
    writeFileSync(files[1], source(dir + 'confidence-jquery.js'));
    writeFileSync(files[2], source('tests/conf-map-cov11b.test.mjs').replace('/confidence-map.js', '/confidence-map-cov18-baseline.js'));
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=COV11B Kural 2 Pozitif', files[2]], { encoding: 'utf8' });
    writeFileSync(`${root}/cov11b-baseline.log`, (result.stdout || '') + (result.stderr || ''));
    writeFileSync(`${root}/cov11b-baseline.exit`, String(result.status));
    assert.equal(result.status, 1);
    console.log(JSON.stringify({ baselineExit: result.status }));
  } finally {
    for (const path of files) if (existsSync(path)) unlinkSync(path);
  }
  process.exit(0);
}
function log(name) {
  const path = `${root}/${name}.log`, bytes = readFileSync(path);
  return { path, sha256: hash(path), text: bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').replaceAll('\r', '') };
}
function expectedExit(name, expected = 0) {
  const bytes = readFileSync(`${root}/${name}.exit`);
  const exit = Number(bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').trim());
  assert.equal(exit, expected, name + ' exit');
  return exit;
}
const testLog = log('focused-final');
const tests = { path: testLog.path, sha256: testLog.sha256, exit: expectedExit('focused-final', 1) };
for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
  const match = new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(testLog.text);
  assert.ok(match, 'Incomplete test log');
  tests[key] = Number(match[1]);
}
assert.equal(tests.cancelled + tests.skipped, 0);
assert.equal(tests.fail, 1);
assert.equal(tests.pass + tests.fail, tests.tests);
assert.ok(tests.tests >= 200);
const baseline = log('cov11b-baseline');
const failures = text => [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map(m => m[1]);
const existingFailure = 'COV11B Kural 2 Pozitif: JS yardimci fonksiyon/sarmalayici, promise zinciri, saf DOM okumasi ve confirm/prompt kosullu yukseltmesi';
assert.deepEqual(failures(baseline.text), [existingFailure]);
assert.deepEqual(failures(testLog.text), [existingFailure]);
for (const entry of [baseline, testLog]) assert.ok(entry.text.includes('0.45 !== 0.65'));
tests.baselineFailure = { name: existingFailure, error: '0.45 !== 0.65', path: baseline.path, sha256: baseline.sha256, exit: expectedExit('cov11b-baseline', 1) };
tests.newFailures = 0;
tests.r16Pass = [...testLog.text.matchAll(/^ok \d+ - R16 /gm)].length;
assert.equal(tests.r16Pass, 54);
tests.gate = 'PASS_WITH_EXISTING_BASELINE_FAILURE';
const traps = ['jquery'].map(filter => {
  const entry = log('traps-' + filter);
  const match = /TRAPS (\d+)\/(\d+) PASS, HIGH_WRONG (\d+)/.exec(entry.text);
  assert.ok(match, 'Incomplete trap log');
  const result = { path: entry.path, sha256: entry.sha256, pass: +match[1], total: +match[2], highWrong: +match[3], exit: expectedExit('traps-' + filter) };
  assert.ok(result.total > 0);
  assert.equal(result.pass, result.total);
  assert.equal(result.highWrong, 0);
  return result;
});
function compare(name) {
  const before = `${root}/${name}-before`, after = `${root}/${name}-final-r16`;
  const a = read(`${before}/summary.json`), b = read(`${after}/summary.json`);
  expectedExit(name + '-before');
  expectedExit(name + '-final-r16');
  const result = { cases: a.total, exactDiffCases: 0, confidenceDowngrades: 0, beforeCounts: {}, afterCounts: {},
    beforeSummarySha256: hash(`${before}/summary.json`), afterSummarySha256: hash(`${after}/summary.json`), wrongConfirmed: b.wrongConfirmed };
  assert.equal(a.total, b.total);
  for (const c of a.cases) {
    const next = b.cases.find(other => other.id === c.id);
    assert.ok(next, 'Missing case');
    const prior = read(`${before}/${c.file}`), final = read(`${after}/${next.file}`);
    if (JSON.stringify(prior) !== JSON.stringify(final)) result.exactDiffCases++;
    const key = l => [l.kind, l.file, l.line, l.symbol].join('|');
    for (const link of prior.links) {
      if (!final.links.some(l => key(l) === key(link) && l.confidence >= link.confidence)) result.confidenceDowngrades++;
    }
    for (const [data, counts] of [[prior, result.beforeCounts], [final, result.afterCounts]]) {
      for (const kind of new Set(data.links.map(l => l.kind))) {
        if (data.links.filter(l => l.kind === kind).every(l => l.confidence >= .9)) counts[kind] = (counts[kind] || 0) + 1;
      }
    }
  }
  assert.equal(result.confidenceDowngrades, 0, name + ' confidence downgrade');
  assert.equal(result.wrongConfirmed ?? 0, 0);
  return result;
}
const main = compare('main'), bank = compare('bank');
assert.equal(main.exactDiffCases, 0, 'Normal twin changed');
assert.ok(bank.afterCounts.HANDLER >= 23);
for (const kind of ['ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
  assert.ok(bank.afterCounts[kind] >= 16, 'Bank ring reduced: ' + kind);
}
const production = Object.fromEntries(['confidence-map.js', 'confidence-jquery.js', 'confidence-known-libraries.js']
  .map(file => [file, hash('packages/multi-repo-workspace/src/' + file)]));
writeFileSync('docs/evidence/conf-map-cov18-verification.json', JSON.stringify({
  base: 'c0db3214049d082c6d601abd1c189a84607cd1f5', tests, traps, main, bank, production,
  evidenceClass: 'STATIC_ESTIMATE', independentAudit: 'PENDING', canonicalFull: 'LEADER_PENDING',
}, null, 2) + '\n');
console.log(JSON.stringify({ tests: tests.pass, total: tests.tests, newFailures: tests.newFailures, baselineFailures: tests.fail, r16Pass: tests.r16Pass, traps: traps.reduce((n, t) => n + t.total, 0),
  highWrong: 0, mainDiff: main.exactDiffCases, bankDiff: bank.exactDiffCases,
  downgrades: 0, bankCounts: bank.afterCounts, wrongConfirmed: (main.wrongConfirmed ?? 0) + (bank.wrongConfirmed ?? 0) }));
