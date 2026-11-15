// BANK HOTFIX 007: whole-repository C# requests get a finite, workload-derived
// timeout instead of the 30 s per-request bound; hung, crashed or corrupt engines
// still fail closed. Synthetic children only, plus one real-engine pipeline check.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CsharpEngineWorker, WORKER_STATES, DEFAULT_REQUEST_TIMEOUT_MS, BULK_REQUEST_ACTIONS, BULK_REQUEST_BASE_MS,
  MAX_BULK_REQUEST_TIMEOUT_MS, resolveActionTimeout, resolveBulkRequestTimeoutMs, disposeSharedWorker,
  getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { CSHARP_ERROR_CODES } from '../../packages/csharp-dotnet-adapter/src/errors.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { createLanguageAdapterRegistry, createLanguageVerifierRegistry } from '../../packages/language-adapter-sdk/src/index.js';
import { PilotCsharpEngineWorker } from '../../packages/multi-repo-workspace/pilot-csharp/worker.js';
import { CHILD_FAILURE_CODES, normalizeChildFailure, createLocalWorktreeSnapshot, analyzeMultiRepoWorkspace,
  disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/src/index.js';

// Policy under test is the built-in one: operator overrides must not leak in.
delete process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS;
delete process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS;

const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix007-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  rmSync(temp, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'WRONG CONFIRMED must remain 0');
});

// Fake engine speaking the READY/JSON-line protocol. The pilot engine has no READY line.
function fakeEngine(name, body, { ready = true } = {}) {
  const file = join(temp, `${name}.cjs`);
  writeFileSync(file, `const rl = require('readline').createInterface({ input: process.stdin });
const reply = (r, result) => console.log(JSON.stringify({ id: r.id, status: 'ok', result }));
const results = { ping: { pong: true }, analyze: { nodes: [], relations: [] }, analyze_pilot_evidence: { evidence: [] } };
${ready ? "console.log('READY');" : ''}
${body}
`);
  return file;
}
const adapterWorker = (script, options = {}) => new CsharpEngineWorker(process.execPath, { args: [script], ...options });
const pilotWorker = (script, options = {}) => new PilotCsharpEngineWorker(process.execPath, { args: [script], ...options });
const both = (name, body, options = {}) => [
  ['adapter', adapterWorker(fakeEngine(`${name}-adapter`, body), options), 'analyze'],
  ['pilot', pilotWorker(fakeEngine(`${name}-pilot`, body, { ready: false }), options), 'analyze_pilot_evidence']
];
const bankLikeFiles = (count, size) => Array.from({ length: count }, (_, i) => ({ path: `Src/F${i}.cs`, content: 'x'.repeat(size) }));

test('Policy: ordinary requests keep 30 s; whole-repo requests get a finite workload-derived bound', () => {
  const base = { requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, bulkRequestTimeoutMs: null };
  for (const action of ['ping', 'verify_node', 'verify_relation']) {
    assert.deepEqual(resolveActionTimeout(action, { files: bankLikeFiles(3000, 10000) }, base), { timeoutMs: 30000, timeoutClass: 'REQUEST' });
  }
  assert.deepEqual([...BULK_REQUEST_ACTIONS], ['analyze', 'analyze_pilot_evidence', 'verify_pilot_evidence', 'load_verification_files']);
  const empty = resolveActionTimeout('analyze', { files: [] }, base);
  assert.deepEqual(empty, { timeoutMs: BULK_REQUEST_BASE_MS, timeoutClass: 'BULK' });
  // Real bank shape: 2910 C# files; V6 analyze needed > 30 s there.
  const bank = resolveActionTimeout('analyze', { files: bankLikeFiles(2910, 10240) }, base).timeoutMs;
  assert.ok(bank > 30000 * 10 && bank <= MAX_BULK_REQUEST_TIMEOUT_MS, `bank bound ${bank}`);
  // Deterministic: same payload, same bound.
  assert.equal(resolveActionTimeout('analyze', { files: bankLikeFiles(2910, 10240) }, base).timeoutMs, bank);
  // Hard ceiling, never unbounded.
  assert.equal(resolveActionTimeout('analyze', { files: bankLikeFiles(50000, 50000) }, base).timeoutMs, MAX_BULK_REQUEST_TIMEOUT_MS);
  assert.equal(MAX_BULK_REQUEST_TIMEOUT_MS, 20 * 60 * 1000);
  // A larger ordinary override is never shortened for bulk, but still capped.
  assert.equal(resolveActionTimeout('analyze', { files: [] }, { requestTimeoutMs: 600000, bulkRequestTimeoutMs: null }).timeoutMs, 600000);
  assert.equal(resolveActionTimeout('analyze', { files: [] }, { requestTimeoutMs: 6 * 3600000, bulkRequestTimeoutMs: null }).timeoutMs, MAX_BULK_REQUEST_TIMEOUT_MS);
  // Explicit bulk bound: finite and validated.
  assert.equal(resolveActionTimeout('verify_pilot_evidence', { files: [] }, { ...base, bulkRequestTimeoutMs: 250 }).timeoutMs, 250);
  for (const bad of [0, -1, 'abc', 1.5, MAX_BULK_REQUEST_TIMEOUT_MS + 1]) assert.equal(resolveBulkRequestTimeoutMs(bad), null);
  process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS = '900000';
  try { assert.equal(resolveBulkRequestTimeoutMs(undefined), 900000); } finally { delete process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS; }
});

test('A. small normal request completes normally under the unchanged 30 s bound', async () => {
  for (const [, w] of both('ok', `rl.on('line', l => { const r = JSON.parse(l); reply(r, results.ping); });`)) {
    try {
      assert.equal(w.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
      assert.equal(w.bulkRequestTimeoutMs, null);
      assert.deepEqual(await w.send('ping'), { pong: true });
    } finally { w.dispose(); }
  }
});

test('A2. same slow child: ordinary request times out, bulk analyze completes (scaled)', async () => {
  const body = `rl.on('line', l => { const r = JSON.parse(l); setTimeout(() => reply(r, results[r.action] || results.ping), 600); });`;
  for (const [name, w, bulk] of both('scaled', body, { requestTimeoutMs: 200 })) {
    try {
      const result = await w.send(bulk, { files: [{ path: 'A.cs', content: 'class A {}' }] });
      assert.ok(Array.isArray(result.nodes || result.evidence), `${name} bulk result`);
    } finally { w.dispose(); }
  }
  for (const [name, w] of both('scaledOrdinary', body, { requestTimeoutMs: 200 })) {
    try {
      const err = await w.send('ping').then(() => null, e => e);
      const cause = normalizeChildFailure(err);
      assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_TIMEOUT, name);
      assert.equal(cause.timeoutMs, 200);
      assert.equal(err.diagnostics.timeoutClass, 'REQUEST');
    } finally { w.dispose(); }
  }
});

test('B. whole-repo analyze legitimately exceeding 30 s completes with default policy (no timeout)', { timeout: 90000 }, async () => {
  const delay = DEFAULT_REQUEST_TIMEOUT_MS + 2500;
  const body = `rl.on('line', l => { const r = JSON.parse(l); setTimeout(() => reply(r, results[r.action]), ${delay}); }); setInterval(() => {}, 1000);`;
  const files = bankLikeFiles(200, 2048);
  const runs = both('slowBulk', body).map(async ([name, w, action]) => {
    try {
      const started = Date.now();
      const result = await w.send(action, { files });
      const elapsed = Date.now() - started;
      assert.ok(elapsed > DEFAULT_REQUEST_TIMEOUT_MS, `${name} ran ${elapsed} ms, beyond the old 30 s bound`);
      assert.ok(Array.isArray(result.nodes || result.evidence), `${name} completed with a protocol-valid result`);
      if (w.state !== undefined) assert.equal(w.state, WORKER_STATES.READY);
    } finally { w.dispose(); }
  });
  await Promise.all(runs);
});

test('C. genuinely hung whole-repo request still times out, fails closed and stops the child', async () => {
  for (const [name, w, action] of both('hang', `rl.on('line', () => {}); setInterval(() => {}, 1000);`, { bulkRequestTimeoutMs: 300, requestTimeoutMs: 300 })) {
    try {
      const exited = new Promise(resolve => w.process.once('exit', (code, signal) => resolve({ code, signal })));
      const started = Date.now();
      const err = await w.send(action, { files: [] }).then(() => null, e => e);
      assert.ok(Date.now() - started >= 290, name);
      assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT);
      const cause = normalizeChildFailure(err);
      assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_TIMEOUT);
      assert.equal(cause.timedOut, true);
      assert.equal(cause.timeoutMs, 300);
      assert.equal(cause.action, action);
      assert.equal(err.diagnostics.timeoutClass, 'BULK');
      await exited;
      await assert.rejects(w.send('ping'), e => e.code !== undefined, `${name} busy engine is not reused`);
    } finally { w.dispose(); }
  }
});

test('D. crash during a whole-repo request fails closed immediately, not after the bulk bound', async () => {
  const body = `rl.on('line', () => { process.stderr.write('fatal: out of memory\\n'); process.exit(3); });`;
  for (const [name, w, action] of both('crash', body)) {
    try {
      const started = Date.now();
      const err = await w.send(action, { files: bankLikeFiles(10, 100) }).then(() => null, e => e);
      assert.ok(Date.now() - started < 10000, `${name} must not wait for the bulk timeout`);
      assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_EXITED_DURING_REQUEST);
      const cause = normalizeChildFailure(err);
      assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_EXITED);
      assert.equal(cause.exitCode, 3);
      assert.equal(cause.timedOut, false);
    } finally { w.dispose(); }
  }
});

test('E. EOF/EPIPE during a whole-repo request normalizes to pipe/exit, never a crash or a long wait', { timeout: 60000 }, async () => {
  const eof = `rl.on('line', () => { process.stdin.destroy(); process.stdout.end(); setTimeout(() => process.exit(0), 50); });`;
  for (const [name, w, action] of both('eof', eof)) {
    try {
      const started = Date.now();
      const err = await w.send(action, { files: [] }).then(() => null, e => e);
      assert.ok(err, `${name} must reject`);
      assert.ok(Date.now() - started < 10000, `${name} must not wait for the bulk timeout`);
      assert.ok([CHILD_FAILURE_CODES.ENGINE_PIPE_CLOSED, CHILD_FAILURE_CODES.ENGINE_EXITED, CHILD_FAILURE_CODES.ENGINE_SIGNALLED]
        .includes(normalizeChildFailure(err).innerCode), `${name}: ${err.code}`);
    } finally { w.dispose(); }
  }
  for (const [name, w, action] of both('dead', `setTimeout(() => process.exit(0), 10);`)) {
    try {
      const proc = w.process;
      if (proc.exitCode === null && proc.signalCode === null) await new Promise(resolve => proc.once('exit', resolve));
      const err = await w.send(action, { files: bankLikeFiles(5, 5000) }).then(() => null, e => e);
      assert.ok(err, `${name}: write to a dead child rejects`);
    } catch (error) {
      // Pilot worker restarts a dead child on send; the restarted fake exits again.
      assert.ok(error.code, `${name}: ${error.message}`);
    } finally { w.dispose(); }
  }
});

test('F. request-id/protocol: wrong or corrupt id during a long bulk request fails closed at once', async () => {
  const wrongId = `rl.on('line', l => { const r = JSON.parse(l); console.log(JSON.stringify({ id: r.id + 7, status: 'ok', result: results[r.action] })); }); setInterval(() => {}, 1000);`;
  const garbage = `rl.on('line', () => { console.log('not json'); }); setInterval(() => {}, 1000);`;
  const badShape = `rl.on('line', l => { const r = JSON.parse(l); reply(r, { nothing: true }); }); setInterval(() => {}, 1000);`;
  for (const [label, body] of [['wrongId', wrongId], ['garbage', garbage], ['badShape', badShape]]) {
    for (const [name, w, action] of both(label, body)) {
      try {
        const started = Date.now();
        const err = await w.send(action, { files: [] }).then(() => null, e => e);
        assert.ok(Date.now() - started < 10000, `${name}/${label} must not wait for the bulk timeout`);
        assert.equal(normalizeChildFailure(err).innerCode, CHILD_FAILURE_CODES.ENGINE_PROTOCOL_CORRUPT, `${name}/${label}`);
        await assert.rejects(w.send(action, { files: [] }), e => e.code === err.code);
      } finally { w.dispose(); }
    }
  }
  // Matching ids across consecutive bulk requests still resolve in order.
  for (const [name, w, action] of both('ids', `rl.on('line', l => { const r = JSON.parse(l); reply(r, results[r.action]); });`)) {
    try {
      for (let i = 0; i < 3; i += 1) assert.ok(await w.send(action, { files: [] }), name);
    } finally { w.dispose(); }
  }
});

test('H. pipeline: hung whole-repo analyze aborts with precise TIMEOUT and emits nothing CONFIRMED', async () => {
  const repo = join(temp, 'bank');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
  writeFileSync(join(repo, 'Svc.cs'), 'public class Svc { public int Run(){ return 1; } }');
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  mkdirSync(join(temp, 'bank-ws'));
  const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp'] }], contracts: [] };
  const snapshot = () => createLocalWorktreeSnapshot(config, join(temp, 'bank-ws', `snapshot-${Date.now()}.json`));
  const registries = () => ({ adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter()]),
    verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]) });

  // Real engine first: the policy change must not alter evidence.
  const healthy = await analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(), ...registries() });
  const child = healthy.children[0];
  assert.ok(child.result.candidates.length > 0, 'real engine still proves candidates');
  const confirmedKeys = new Set(child.result.candidates.map(item => item.candidateKey));
  wrongConfirmed += (child.result.unverifiedCandidates || []).filter(item => confirmedKeys.has(item.candidateKey)).length;

  const hung = adapterWorker(fakeEngine('pipelineHang', `rl.on('line', () => {}); setInterval(() => {}, 1000);`), { bulkRequestTimeoutMs: 300 });
  const shared = getSharedWorker();
  const original = shared.analyze;
  shared.analyze = files => hung.analyze(files);
  try {
    const error = await analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(), ...registries() }).then(() => null, e => e);
    assert.ok(error, 'hung analysis must not produce a result');
    if (!error) wrongConfirmed += 1;
    assert.equal(error.code, CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT);
    assert.equal(normalizeChildFailure(error).timeoutMs, 300);
  } finally { shared.analyze = original; hung.dispose(); }
});
