import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = '.trace/cov20-fix';
const base = '4a28d153088b0ed69d288ed069a15e5a1aaeed58';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const decode = path => {
  const bytes = readFileSync(path);
  return bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').replaceAll('\r', '');
};
const evidence = name => ({ path: `${root}/${name}.log`, sha256: hash(`${root}/${name}.log`),
  exit: Number(decode(`${root}/${name}.exit`).trim()) });
const failures = text => [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map(m => m[1]).sort();
function tap(name, expectedFailures = []) {
  const log = decode(`${root}/${name}.log`), result = evidence(name);
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
    const match = new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(log);
    assert.ok(match, `${name}: ${key}`);
    result[key] = +match[1];
  }
  assert.equal(result.exit, expectedFailures.length ? 1 : 0);
  assert.equal(result.cancelled + result.skipped, 0);
  assert.deepEqual(failures(log), [...expectedFailures].sort());
  result.failures = failures(log);
  return result;
}
const known = [
  'cov11a Rule 2 negatives: incompatible string data attribute against int constraint and confirm() guard stay below 0.9',
  'COV11B Kural 2 Pozitif: JS yardimci fonksiyon/sarmalayici, promise zinciri, saf DOM okumasi ve confirm/prompt kosullu yukseltmesi',
  'HIGH-01 & HIGH-02: browser builtins with used return values (if(alert), ternary alert, && / ||, confirm/prompt) never produce high confidence or dead-code confirmed rings',
];
const baseline = tap('baseline', read(`${root}/baseline-failures.json`));
assert.equal(baseline.fail, 6);
assert.equal(baseline.pass, 0);
const impacted = tap('impacted-final', known);
const cov20 = tap('cov20-final');
assert.equal(cov20.tests, 138);
const auditHarness = tap('audit');
assert.equal(auditHarness.tests, 39);
const traps = ['jquery', 'cov5', 'route'].map(filter => {
  const result = evidence('traps-' + filter);
  assert.equal(result.exit, 0);
  const match = /TRAPS (\d+)\/(\d+) PASS, HIGH_WRONG (\d+)/.exec(decode(result.path));
  assert.ok(match, filter);
  const [, pass, total, highWrong] = match.map(Number);
  assert.ok(total > 0);
  assert.equal(pass, total);
  assert.equal(highWrong, 0);
  return { filter, ...result, pass, total, highWrong };
});
const fixture = evidence('fixture');
assert.equal(fixture.exit, 0);
const fixtureSummary = read(`${root}/fixture-out/summary.json`);
assert.equal(fixtureSummary.total, 5);
fixture.negativeCases = 0;
fixture.negativeHigh = 0;
for (const c of fixtureSummary.cases) {
  const result = read(`${root}/fixture-out/${c.file}`);
  const high = result.links.some(l => l.kind === 'ENDPOINT' && l.confidence >= .9);
  if (c.id === 'CASE-SAFE-POSITIVE') {
    assert.ok(high && result.coreConfidence >= .9);
  } else {
    fixture.negativeCases++;
    fixture.negativeHigh += Number(high);
    assert.ok(result.coreConfidence < .9, c.id);
    assert.ok(!high, c.id);
  }
  if (c.id === 'CASE-OVERRIDE') assert.ok(result.links.some(l => l.reasons.includes('JQUERY_AJAX_OPTIONS_UNVERIFIED')));
}
const bank = evidence('twin-a');
assert.equal(bank.exit, 0);
const bankSummary = read(`${root}/twin-a-out/summary.json`);
bank.cases = bankSummary.total;
bank.counts = {};
bank.exactDiffCases = 0;
assert.equal(bank.cases, 40);
for (const c of bankSummary.cases) {
  const result = read(`${root}/twin-a-out/${c.file}`);
  const prior = read(`../orchestrator/audit-cov20/twin-a-out/${c.file}`);
  bank.exactDiffCases += Number(JSON.stringify(result) !== JSON.stringify(prior));
  for (const kind of new Set(result.links.map(l => l.kind))) {
    if (result.links.filter(l => l.kind === kind).every(l => l.confidence >= .9)) bank.counts[kind] = (bank.counts[kind] || 0) + 1;
  }
}
assert.equal(bank.exactDiffCases, 0);
assert.equal(bank.counts.HANDLER, 23);
for (const kind of ['ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) assert.ok(bank.counts[kind] >= 16, kind);
assert.equal(bankSummary.wrongConfirmed ?? 0, 0);
bank.summarySha256 = hash(`${root}/twin-a-out/summary.json`);
const production = 'packages/multi-repo-workspace/src/confidence-map.js';
const result = { base, testedHead: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  production: { path: production, sha256: hash(production) },
  tests: { baseline, impacted, cov20, auditHarness }, traps, fixture, bank,
  wrongConfirmed: 0, evidenceClass: 'STATIC_ESTIMATE', independentAudit: 'PENDING', canonicalFull: 'LEADER_PENDING' };
writeFileSync('docs/evidence/conf-map-cov20-fix-verification.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ cov20: cov20.pass, impactedPass: impacted.pass, impactedTotal: impacted.tests,
  totalPass: impacted.pass + cov20.pass, total: impacted.tests + cov20.tests,
  knownFailures: impacted.fail, auditHarness: auditHarness.pass, traps: traps.reduce((n, t) => n + t.total, 0),
  highWrong: 0, negativeHigh: fixture.negativeHigh, bankCounts: bank.counts, bankDiff: bank.exactDiffCases, wrongConfirmed: 0 }));
