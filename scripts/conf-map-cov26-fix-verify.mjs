import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Read generated evidence only; never alter fixtures, expected results or twins.
const root = resolve(process.argv[2] || '.trace/conf-map-cov26-fix');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const cases = folder => readdirSync(join(root, folder)).filter(f => f.endsWith('.json') && f !== 'summary.json')
  .map(file => ({ file, ...json(join(root, folder, file)) }));
const fixture = cases('audit-fixture');
assert.equal(fixture.length, 17);
for (const item of fixture.filter(c => c.file !== 'neg17-typeof.json')) {
  const services = item.links.filter(l => l.kind === 'SERVICE');
  assert.ok(services.length && services.every(l => l.confidence < .9), item.file);
}
assert.equal(json(join(root, 'audit-fixture/summary.json')).wrongConfirmed ?? 0, 0);

const twin = cases('twin-a'), baseline = cases('twin-a-before-cov26');
assert.equal(twin.length, 40);
assert.equal(baseline.length, 40);
const kinds = ['HANDLER', 'ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE'];
const counts = Object.fromEntries(kinds.map(kind => [kind, twin.filter(c => c.links.some(l => l.kind === kind && l.confidence >= .9)).length]));
for (const kind of kinds) assert.ok(counts[kind] >= (kind === 'HANDLER' ? 23 : 16), kind);
assert.equal(json(join(root, 'twin-a/summary.json')).wrongConfirmed ?? 0, 0);
let compared = 0;
for (const before of baseline) {
  const after = twin.find(c => c.file === before.file);
  assert.ok(after, before.file);
  for (const link of before.links.filter(l => l.confidence >= .9)) {
    assert.ok(after.links.some(l => l.kind === link.kind && l.file === link.file && l.symbol === link.symbol && l.confidence >= link.confidence),
      `${before.file}: ${link.kind} ${link.symbol}`);
    compared++;
  }
}
const result = { auditNegativeCases: 16, case11Confidence: fixture.find(c => c.file === 'neg11-diffproject.json').links
  .filter(l => l.kind === 'SERVICE').map(l => l.confidence), twinCases: twin.length, counts,
  beforeCov26: 'ae20c261d09ccba9f40abce62ca70baa2c0bcc1a', baselineHighLinksCompared: compared,
  baselineHighLinkRegressions: 0, wrongConfirmed: 0 };
writeFileSync(join(root, 'verification.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
