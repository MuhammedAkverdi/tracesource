import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { writeSources, writeCase } from './conf-map-write-fixtures.mjs';

const checkout = fileURLToPath(new URL('../', import.meta.url));
const base = mkdtempSync(join(tmpdir(), 'trace-write-package-'));
const pkg = join(base, 'package'), repo = join(base, 'repo'), cases = join(base, 'cases.json');
const names = ['memory', 'query', 'unknown', 'switch'];
const worker = `const {pathToFileURL}=await import('node:url');
const {join}=await import('node:path');
const {readFileSync}=await import('node:fs');
const [pkg,repo,cases,out]=process.argv.slice(1);
const {traceConfMap}=await import(pathToFileURL(join(pkg,'packages/cli/src/conf-map.js')));
const summary=traceConfMap({repo,cases,out});
console.log(JSON.stringify({ef:summary.efModel,warnings:summary.sourceWarnings.map(w=>w.code),results:['memory','query','unknown','switch'].map(id=>JSON.parse(readFileSync(join(out,id+'.json'))))}));`;
let sourceSummary, sourceResults;
test.before(() => {
  if (process.platform !== 'win32') return;
  for (const [file, text] of writeSources()) {
    const target = join(repo, file); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, text);
  }
  writeFileSync(cases, JSON.stringify(names.map(writeCase)));
  const sourceOut = join(base, 'source');
  sourceSummary = traceConfMap({ repo, cases, out: sourceOut });
  sourceResults = names.map(id => JSON.parse(readFileSync(join(sourceOut, id + '.json'))));
  // This invokes only the engine's isolated internal compilation and copies
  // installed runtimes. No customer/test application is restored or built.
  execFileSync(process.execPath, ['scripts/package-conf-map.mjs', '--out', pkg], { cwd: checkout, windowsHide: true, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
});
test.after(() => rmSync(base, { recursive: true, force: true }));

function packaged(name) {
  return JSON.parse(execFileSync(join(pkg, 'runtime/node/node.exe'), ['--input-type=module', '-e', worker, pkg, repo, cases, join(base, name)], {
    cwd: base, windowsHide: true, timeout: 120000, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, DOTNET_ROOT: join(pkg, 'runtime/dotnet'), DOTNET_ROOT_X64: join(pkg, 'runtime/dotnet'), DOTNET_MULTILEVEL_LOOKUP: '0', NODE_OPTIONS: '', NODE_PATH: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  }));
}

test('write S1 package: offline EF snapshots and read chains match the source engine', { skip: process.platform !== 'win32' }, () => {
  const result = packaged('positive');
  assert.equal(result.ef.status, 'AVAILABLE');
  assert.equal(result.ef.snapshot.analyzerSha256, sourceSummary.efModel.snapshot.analyzerSha256);
  assert.equal(result.warnings.includes('CONF_MAP_EF_MODEL_UNAVAILABLE'), false);
  assert.deepEqual(result.results, sourceResults);
  for (const row of result.results.filter(r => ['memory', 'query'].includes(r.id))) {
    assert.ok(row.dataConfidence >= .9);
    assert.deepEqual(row.links.filter(l => l.kind === 'TABLE').map(l => [l.symbol, l.op]), [['store.Items', 'READ']]);
    assert.equal(row.links.some(l => l.reasons.includes('EF_METHOD_UNRESOLVED')), false);
  }
  assert.ok(result.results.filter(r => ['unknown', 'switch'].includes(r.id)).every(r => r.dataConfidence < .9));
});

test('package RUN_TRACE_MAP.cmd discovers a small fixture and writes the summary end to end', { skip: process.platform !== 'win32' }, () => {
  const start = performance.now();
  execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', '.\\RUN_TRACE_MAP.cmd', repo], {
    cwd: pkg, windowsHide: true, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe']
  });
  const outputs = readdirSync(join(pkg, 'results'));
  assert.equal(outputs.length, 1);
  const output = join(pkg, 'results', outputs[0]);
  assert.ok(existsSync(join(output, 'TRACE-MAP-OZET.txt')));
  const rows = JSON.parse(readFileSync(join(output, 'zincirler.json'), 'utf8')).cases;
  assert.equal(rows.length, names.length);
  assert.ok(rows.some(row => row.links.some(link => link.kind === 'TABLE')));
  assert.ok(rows.every(row => row.evidenceClass === 'STATIC_ESTIMATE'));
  const engineSummary = JSON.parse(readFileSync(join(output, 'motor/summary.json'), 'utf8'));
  assert.equal(engineSummary.wrongConfirmed ?? 0, 0);
  assert.equal(engineSummary.wrongEvaluation, 'NOT_EVALUATED');
  const manifest = JSON.parse(readFileSync(join(pkg, 'manifest.json'), 'utf8'));
  assert.ok(manifest.importIntegrity.modules > 0);
  assert.ok(manifest.importIntegrity.backendExports.includes('runCachedEngineSync'));
  console.log('PACKAGE_RUN_TRACE_MAP_SMOKE_MS=' + Math.round(performance.now() - start));
});

for (const failure of ['missing', 'corrupt']) test('package tool ' + failure + ' fails closed with ENGINE_CACHE_CORRUPT', { skip: process.platform !== 'win32' }, () => {
  const file = join(pkg, 'runtime/tools/ConfidenceCatalog/ConfidenceCatalog.dll'), original = readFileSync(file);
  try {
    if (failure === 'missing') rmSync(file);
    else writeFileSync(file, 'corrupt');
    assert.throws(() => packaged('tool-' + failure), error => String(error.stderr).includes('ENGINE_CACHE_CORRUPT'));
  } finally { writeFileSync(file, original); }
});

for (const source of ['EfModelAnalyzer.cs', 'EfDllContextAnalyzer.cs']) test('write S1 package negative: missing ' + source + ' fails closed', { skip: process.platform !== 'win32' }, () => {
  const path = join(pkg, 'scripts/conf-efmodel', source), held = path + '.held';
  renameSync(path, held);
  let result;
  try { result = packaged('missing-' + source.replace(/\W/g, '-')); }
  finally { renameSync(held, path); }
  assert.equal(result.ef.status, 'UNAVAILABLE');
  assert.ok(result.warnings.includes('CONF_MAP_EF_MODEL_UNAVAILABLE'));
  assert.ok(result.results.every(r => r.dataConfidence < .9));
  assert.ok(result.results.every(r => r.links.some(l => l.reasons.includes('EF_METHOD_UNRESOLVED'))));
});
