import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const root = '.trace/cov13';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function log(name) {
  const path = `${root}/${name}.log`, bytes = readFileSync(path);
  return { path, sha256: hash(path), text: bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').replaceAll('\r', '') };
}
const testLog = log('focused-final'), trapLog = log('traps-jquery-final');
const tests = { path: testLog.path, sha256: testLog.sha256 };
for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
  const match = new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(testLog.text);
  assert.ok(match, 'Incomplete test log');
  tests[key] = Number(match[1]);
}
assert.equal(tests.fail + tests.cancelled + tests.skipped, 0);
assert.ok(tests.tests >= 41);
assert.equal(tests.pass, tests.tests);
tests.exitCode = Number(readFileSync(`${root}/focused-final.exit`, 'utf8').trim());
assert.equal(tests.exitCode, 0);
const trap = /TRAPS (\d+)\/(\d+) PASS, HIGH_WRONG (\d+)/.exec(trapLog.text);
assert.ok(trap, 'Incomplete trap log');
const traps = { path: trapLog.path, sha256: trapLog.sha256, pass: Number(trap[1]), total: Number(trap[2]), highWrong: Number(trap[3]) };
assert.ok(traps.total > 0);
assert.equal(traps.pass, traps.total);
assert.equal(traps.highWrong, 0);
function compare(name) {
  const before = `${root}/${name}-before`, after = `${root}/${name}-final`;
  const a = read(`${before}/summary.json`), b = read(`${after}/summary.json`);
  const result = { cases: a.total, exactDiffCases: 0, confidenceDowngrades: 0, beforeCounts: {}, afterCounts: {},
    beforeSummarySha256: hash(`${before}/summary.json`), afterSummarySha256: hash(`${after}/summary.json`),
    wrongConfirmed: b.wrongConfirmed };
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
const result = { base: '8547c542da3a0629199d17cdf09fb670a46e2717', tests, traps, main, bank,
  productionSha256: hash('packages/multi-repo-workspace/src/confidence-map.js'),
  evidenceClass: 'STATIC_ESTIMATE', independentAudit: 'PENDING' };
writeFileSync('docs/evidence/conf-map-cov13-verification.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ mainDiff: main.exactDiffCases, bankDiff: bank.exactDiffCases,
  downgrades: main.confidenceDowngrades + bank.confidenceDowngrades,
  bankCounts: bank.afterCounts, wrongConfirmed: (main.wrongConfirmed ?? 0) + (bank.wrongConfirmed ?? 0) }));
