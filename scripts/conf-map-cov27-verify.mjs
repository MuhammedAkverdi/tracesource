import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync, readFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCov27, summarizeCov27 } from '../tests/helpers/conf-map-cov27-fixture.mjs';

if (process.argv.includes('--evidence')) {
  const readText = path => {
    const bytes = readFileSync(path);
    return bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
  };
  const json = path => JSON.parse(readText(path));
  const baseline = json('.trace/cov27/baseline.json'), final = json('.trace/cov27/final.json');
  const comparisons = final.map(row => {
    const before = baseline.find(r => r.name === row.name);
    for (const link of before.links) {
      const after = row.links.find(l => l.kind === link.kind && l.symbol === link.symbol);
      assert.ok(after && after.confidence >= link.confidence, row.name + ': confidence regression');
    }
    return { name: row.name, before: before.links.find(l => l.kind === 'REPOSITORY')?.confidence,
      after: row.links.find(l => l.kind === 'REPOSITORY')?.confidence,
      receiverBefore: before.receiver, receiverAfter: row.receiver };
  });
  for (const name of ['base', 'closed', 'noConstraint']) assert.equal(comparisons.find(r => r.name === name).after, .92);
  const summary = json('.trace/cov27/twin-A-final/summary.json');
  const kinds = ['HANDLER', 'ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE'];
  const counts = Object.fromEntries(kinds.map(k => [k, 0]));
  for (const item of summary.cases) {
    const result = json('.trace/cov27/twin-A-final/' + item.file);
    for (const kind of kinds) if (result.links.some(l => l.kind === kind && l.confidence >= .9)) counts[kind]++;
  }
  for (const kind of kinds) assert.equal(counts[kind], kind === 'HANDLER' ? 23 : 16, kind);
  assert.equal(summary.wrongConfirmed ?? 0, 0);
  const logs = {};
  for (const name of ['focused', 'regression', 'traps-generic', 'traps-di']) {
    const log = readText(`.trace/cov27/${name}${name.startsWith('traps') ? '-final' : ''}.log`);
    logs[name] = log.split(/\r?\n/).filter(line => /^(?:# (?:tests|pass|fail|cancelled|skipped|todo)|TRAPS )/.test(line));
    assert.ok(logs[name].length, name + ': missing gate summary');
    assert.ok(!/^not ok /m.test(log) && !/^# fail [1-9]/m.test(log), name + ': failed gate');
    if (name.startsWith('traps')) {
      const gate = log.match(/^TRAPS (\d+)\/(\d+) PASS, HIGH_WRONG (\d+)/m);
      assert.ok(gate, name + ': missing trap summary');
      assert.equal(gate[1], gate[2], name + ': failed trap');
      assert.equal(gate[3], '0', name + ': HIGH_WRONG');
    }
  }
  const sourceSha256 = Object.fromEntries([
    'packages/csharp-dotnet-adapter/src/confidence-di.js',
    'packages/csharp-dotnet-adapter/src/confidence-di-activation.js',
    'tests/conf-map-cov27.test.mjs', 'tests/helpers/conf-map-cov27-fixture.mjs',
  ].map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]));
  const evidence = { baseSha: 'ae20c261d09ccba9f40abce62ca70baa2c0bcc1a', sourceSha256, comparisons,
    gates: logs, twinA: { total: summary.total, counts, wrongConfirmed: summary.wrongConfirmed },
    confidenceDecreases: 0, wrongConfirmed: 0, status: 'IMPLEMENTED_PENDING_INDEPENDENT_AUDIT_AND_OWNER' };
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync('docs/evidence/conf-map-cov27-verification.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ comparisons: comparisons.length, counts, confidenceDecreases: 0, wrongConfirmed: 0 }));
  process.exit(0);
}

const label = process.argv.includes('--baseline') ? 'baseline' : 'final';
// Load the two original production modules through a temporary catalog entry.
// All names are exclusive and removed individually; working files stay intact.
let baselineBuilder;
const temporary = [];
if (label === 'baseline') {
  const dir = 'packages/csharp-dotnet-adapter/src/';
  const prefix = `.cov27-baseline-${process.pid}-`;
  const write = (name, content) => {
    const path = dir + prefix + name;
    writeFileSync(path, content, { flag: 'wx' }); temporary.push(path);
    return './' + prefix + name;
  };
  const original = name => execFileSync('git', ['show', `ae20c261d09ccba9f40abce62ca70baa2c0bcc1a:${dir}${name}`], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  try {
    const activation = write('confidence-di-activation.js', original('confidence-di-activation.js'));
    const di = write('confidence-di.js', original('confidence-di.js').replace("'./confidence-di-activation.js'", JSON.stringify(activation)));
    const entry = write('confidence-catalog.js', original('confidence-catalog.js').replace("'./confidence-di.js'", JSON.stringify(di)));
    baselineBuilder = (await import(pathToFileURL(resolve(dir, entry)).href)).buildConfidenceCatalog;
  } catch (error) {
    for (const path of temporary) unlinkSync(path);
    throw error;
  }
}
const rows = [];
try {
for (const [name, options] of Object.entries({
  base: {}, noKey: { keyed: false }, closed: { open: false }, noConstraint: { constraint: false },
  noEf: { ef: false }, noPackages: { packages: false }, noPackagesNoKey: { packages: false, keyed: false },
})) {
  const row = { name, ...summarizeCov27(runCov27(options, baselineBuilder)) };
  rows.push(row);
  const repository = row.links.find(l => l.kind === 'REPOSITORY');
  console.log(JSON.stringify({ name, simple: row.constructorSimple, semantic: row.semantic,
    activation: row.activationUnverified, receiver: row.receiver, repository }));
}
mkdirSync('.trace/cov27', { recursive: true });
writeFileSync(`.trace/cov27/${label}.json`, JSON.stringify(rows, null, 2) + '\n');
} finally {
  for (const path of temporary) unlinkSync(path);
}
