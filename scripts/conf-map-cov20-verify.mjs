import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const root = '.trace/cov20';
const base = 'c40a665ca96e02471bc836a3ca1a5637d97bf69a';
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const decode = path => {
  const bytes = readFileSync(path);
  return bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').replaceAll('\r', '');
};
const failures = text => [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map(m => m[1]);
if (process.argv.includes('--baseline')) {
  const dir = 'packages/multi-repo-workspace/src/';
  const module = dir + '.confidence-map-cov20-baseline.js';
  const names = ['cov11a', 'cov11b', 'cov5', 'cov20'];
  const files = names.map(name => `tests/.conf-map-${name}-cov20-baseline.test.mjs`);
  assert.ok(![module, ...files].some(existsSync));
  try {
    writeFileSync(module, execFileSync('git', ['show', `${base}:${dir}confidence-map.js`], { encoding: 'utf8' }));
    for (const [index, name] of names.entries()) {
      writeFileSync(files[index], readFileSync(`tests/conf-map-${name}.test.mjs`, 'utf8')
        .replace('/confidence-map.js', '/.confidence-map-cov20-baseline.js'));
    }
    const pattern = 'cov11a Rule 2 negatives|COV11B Kural 2 Pozitif|HIGH-01 & HIGH-02|COV20 positive:.*(two arguments default GET|getJSON data and local success)';
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=' + pattern, ...files], { encoding: 'utf8' });
    writeFileSync(`${root}/baseline.log`, (result.stdout || '') + (result.stderr || ''));
    writeFileSync(`${root}/baseline.exit`, String(result.status));
    assert.equal(result.status, 1);
    const failed = failures(result.stdout);
    assert.equal(failed.length, 7);
    assert.equal(failed.filter(n => n.startsWith('COV20')).length, 4);
    writeFileSync(`${root}/baseline-failures.json`, JSON.stringify(failed, null, 2) + '\n');
    console.log(JSON.stringify({ base, baselineFailures: 3, missingCoverage: 4, exit: result.status }));
  } finally {
    for (const path of [module, ...files]) if (existsSync(path)) unlinkSync(path);
  }
  process.exit(0);
}
const exit = (name, expected = 0) => {
  const value = Number(decode(`${root}/${name}.exit`).trim());
  assert.equal(value, expected, name + ' exit');
  return value;
};
const logInfo = name => ({ path: `${root}/${name}.log`, sha256: hash(`${root}/${name}.log`) });
const text = decode(`${root}/focused-final.log`);
const tests = { ...logInfo('focused-final'), exit: exit('focused-final', 1) };
for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
  const match = new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(text);
  assert.ok(match, 'Missing TAP summary: ' + key);
  tests[key] = +match[1];
}
assert.equal(tests.cancelled + tests.skipped, 0);
const baselineFailures = read(`${root}/baseline-failures.json`).filter(n => !n.startsWith('COV20'));
assert.deepEqual(failures(text).sort(), baselineFailures.sort());
assert.equal(tests.fail, 3);
tests.newFailures = 0;
tests.cov20Pass = [...text.matchAll(/^ok \d+ - COV20 /gm)].length;
tests.cov20Negatives = [...text.matchAll(/^ok \d+ - COV20 negative:/gm)].length;
assert.equal(tests.cov20Negatives, 47);
assert.equal(tests.cov20Pass, 72);
tests.baseline = { ...logInfo('baseline'), exit: exit('baseline', 1), failures: baselineFailures };
const traps = ['jquery', 'cov5', 'route'].map(filter => {
  const log = decode(`${root}/traps-${filter}.log`);
  const match = /TRAPS (\d+)\/(\d+) PASS, HIGH_WRONG (\d+)/.exec(log);
  assert.ok(match, 'Missing trap summary: ' + filter);
  const result = { filter, ...logInfo('traps-' + filter), exit: exit('traps-' + filter), pass: +match[1], total: +match[2], highWrong: +match[3] };
  assert.ok(result.total > 0);
  assert.equal(result.pass, result.total);
  assert.equal(result.highWrong, 0);
  return result;
});
function compare(name) {
  const before = `${root}/${name}-before`, after = `${root}/${name}-final-v2`;
  exit(name + '-before'); exit(name + '-final');
  const a = read(`${before}/summary.json`), b = read(`${after}/summary.json`);
  assert.equal(a.total, b.total);
  const result = { cases: a.total, exactDiffCases: 0, confidenceDowngrades: 0, beforeCounts: {}, afterCounts: {}, wrongConfirmed: b.wrongConfirmed,
    beforeSummarySha256: hash(`${before}/summary.json`), afterSummarySha256: hash(`${after}/summary.json`) };
  for (const c of a.cases) {
    const next = b.cases.find(other => other.id === c.id);
    assert.ok(next, 'Missing case');
    const prior = read(`${before}/${c.file}`), final = read(`${after}/${next.file}`);
    if (JSON.stringify(prior) !== JSON.stringify(final)) result.exactDiffCases++;
    const key = l => [l.kind, l.file, l.line, l.symbol].join('|');
    for (const link of prior.links) if (!final.links.some(l => key(l) === key(link) && l.confidence >= link.confidence)) result.confidenceDowngrades++;
    for (const [data, counts] of [[prior, result.beforeCounts], [final, result.afterCounts]]) {
      for (const kind of new Set(data.links.map(l => l.kind))) {
        if (data.links.filter(l => l.kind === kind).every(l => l.confidence >= .9)) counts[kind] = (counts[kind] || 0) + 1;
      }
    }
  }
  assert.equal(result.confidenceDowngrades, 0, name + ' downgrade');
  assert.equal(result.wrongConfirmed ?? 0, 0);
  return result;
}
const main = compare('main'), bank = compare('bank');
assert.equal(main.exactDiffCases, 0);
assert.ok(bank.afterCounts.HANDLER >= 23);
for (const kind of ['ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) assert.ok(bank.afterCounts[kind] >= 16, kind);
const production = 'packages/multi-repo-workspace/src/confidence-map.js';
const result = { base, tests, traps, main, bank, production: { path: production, sha256: hash(production) },
  evidenceClass: 'STATIC_ESTIMATE', independentAudit: 'PENDING', canonicalFull: 'LEADER_PENDING' };
writeFileSync('docs/evidence/conf-map-cov20-verification.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ pass: tests.pass, total: tests.tests, cov20: tests.cov20Pass, cov20Negatives: tests.cov20Negatives,
  baselineFailures: tests.fail, newFailures: 0, traps: traps.reduce((n, t) => n + t.total, 0), highWrong: 0,
  mainDiff: main.exactDiffCases, bankDiff: bank.exactDiffCases, downgrades: 0, bankCounts: bank.afterCounts, wrongConfirmed: 0 }));
