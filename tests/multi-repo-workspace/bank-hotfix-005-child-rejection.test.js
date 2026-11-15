// BANK HOTFIX 005: precise PILOT_CHILD_REJECTED inner causes, bounded timeouts,
// progress/heartbeat, and no EPIPE/EOF regression. Synthetic children only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { CsharpEngineWorker, WORKER_STATES, DEFAULT_REQUEST_TIMEOUT_MS, resolveRequestTimeoutMs, disposeSharedWorker,
  getSharedWorker, getWorkerFailureSequence, getWorkerFailureSince } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { CSHARP_ERROR_CODES } from '../../packages/csharp-dotnet-adapter/src/errors.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { createLanguageAdapterRegistry, createLanguageVerifierRegistry } from '../../packages/language-adapter-sdk/src/index.js';
import { PilotCsharpEngineWorker } from '../../packages/multi-repo-workspace/pilot-csharp/worker.js';
import { CHILD_FAILURE_CODES, normalizeChildFailure, sanitizeDiagnosticText, PilotWorkspaceError, createLocalWorktreeSnapshot,
  analyzeMultiRepoWorkspace, disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/src/index.js';
import { createPilotProgressReporter, describeFailure, formatElapsed, resolveHeartbeatMs } from '../../pilot/runtime/progress-reporter.mjs';

const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix005-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  rmSync(temp, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'WRONG CONFIRMED must remain 0');
});

// A fake engine child: speaks the READY/JSON-line protocol and behaves per mode.
function fakeEngine(name, body) {
  const file = join(temp, `${name}.cjs`);
  writeFileSync(file, `const rl = require('readline').createInterface({ input: process.stdin });\n${body}\n`);
  return file;
}
const worker = (script, options = {}) => new CsharpEngineWorker(process.execPath, { args: [script], ...options });

test('A. child completes normally => PASS', async () => {
  const w = worker(fakeEngine('ok', `console.log('READY'); rl.on('line', l => { const r = JSON.parse(l); console.log(JSON.stringify({ id: r.id, status: 'ok', result: { pong: true } })); });`));
  try {
    assert.deepEqual(await w.ping(), { pong: true });
    assert.equal(w.state, WORKER_STATES.READY);
    assert.equal(w.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  } finally { w.dispose(); }
});

test('B. child exits code 1 with structured reason => exact normalized reason', async () => {
  const w = worker(fakeEngine('exit1', `console.log('READY'); rl.on('line', () => { process.stderr.write('fatal: engine aborted\\n'); process.exit(1); });`));
  try {
    const err = await w.send('analyze', { files: [] }).then(() => null, e => e);
    assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_EXITED_DURING_REQUEST);
    const cause = normalizeChildFailure(err);
    assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_EXITED);
    assert.equal(cause.exitCode, 1);
    assert.equal(cause.signal, null);
    assert.equal(cause.timedOut, false);
  } finally { w.dispose(); }
});

test('B2. engine error response carries its id => immediate structured rejection, not a timeout', async () => {
  const w = worker(fakeEngine('engineError', `console.log('READY'); rl.on('line', l => { const r = JSON.parse(l); console.log(JSON.stringify({ id: r.id, status: 'error', error: 'InvalidCastException: bad claim' })); });`),
    { requestTimeoutMs: 5000 });
  try {
    const started = Date.now();
    const err = await w.send('verify_node', { claim: null, files: [] }).then(() => null, e => e);
    assert.ok(Date.now() - started < 2000, 'must not wait for the request timeout');
    const cause = normalizeChildFailure(err);
    assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_FAILED);
    assert.equal(cause.action, 'verify_node');
    assert.equal(cause.timedOut, false);
  } finally { w.dispose(); }
});

test('HOTFIX006 corrupt protocol is infrastructure failure in both C# workers', async t => {
  const responses = {
    'missing proof': `JSON.stringify({ id: r.id, status: 'ok' })`,
    'nonboolean verdict': `JSON.stringify({ id: r.id, status: 'ok', result: { verified: 'false', evidence: null } })`,
    'positive without evidence': `JSON.stringify({ id: r.id, status: 'ok', result: { verified: true, evidence: null } })`,
    'empty positive evidence': `JSON.stringify({ id: r.id, status: 'ok', result: { verified: true, evidence: {} } })`,
    'wrong positive proof identity': `JSON.stringify({ id: r.id, status: 'ok', result: { verified: true, evidence: { verifier: 'trace.csharp-semantic-verifier', relationKind: 'contains', established: 'unrelated' } } })`,
    'negative without explicit evidence': `JSON.stringify({ id: r.id, status: 'ok', result: { verified: false } })`,
    'wrong request id': `JSON.stringify({ id: r.id + 1, status: 'ok', result: { verified: false, evidence: null } })`,
    'unknown status': `JSON.stringify({ id: r.id, status: 'unknown', result: { verified: false, evidence: null } })`,
    'broken JSON': `'source-sentinel invalid JSON'`
  };
  for (const [name, response] of Object.entries(responses)) await t.test(name, async () => {
    for (const pilot of [false, true]) {
      const script = fakeEngine(`corrupt-${pilot}-${name.replaceAll(' ', '-')}`, `${pilot ? '' : "console.log('READY');"} rl.on('line', l => { const r = JSON.parse(l); console.log(${response}); });`);
      const w = pilot ? new PilotCsharpEngineWorker(process.execPath, { args: [script], requestTimeoutMs: 5000 })
        : worker(script, { requestTimeoutMs: 5000 });
      try {
        const started = Date.now();
        const error = await w.send(pilot ? 'verify_pilot_evidence' : 'verify_relation', { claim: {}, files: [] }).then(() => null, e => e);
        assert.equal(error?.code, 'ERR_CSHARP_ENGINE_PROTOCOL_CORRUPT');
        assert.equal(normalizeChildFailure(error).innerCode, CHILD_FAILURE_CODES.ENGINE_PROTOCOL_CORRUPT);
        assert.ok(Date.now() - started < 3000, 'corruption does not wait for request timeout');
        assert.doesNotMatch(error.message, /source-sentinel/u, 'protocol data never appears in diagnostics');
      } finally { w.dispose(); }
    }
  });
});

test('HOTFIX006 duplicate response after completed request cannot be recovered as normal proof', async () => {
  for (const pilot of [false, true]) {
    const script = fakeEngine(`duplicate-${pilot}`, `${pilot ? '' : "console.log('READY');"} rl.on('line', line => {
      const r = JSON.parse(line); const response = JSON.stringify({id: r.id, status: 'ok', result: {verified: false, evidence: null}});
      process.stdout.write(response + '\\n' + response + '\\n');
    });`);
    const w = pilot ? new PilotCsharpEngineWorker(process.execPath, { args: [script] }) : worker(script);
    try {
      const mark = getWorkerFailureSequence();
      await w.send(pilot ? 'verify_pilot_evidence' : 'verify_relation', { claim: {}, files: [] });
      await assert.rejects(() => w.send(pilot ? 'verify_pilot_evidence' : 'verify_relation', { claim: {}, files: [] }),
        error => error.code === 'ERR_CSHARP_ENGINE_PROTOCOL_CORRUPT');
      if (!pilot) assert.equal(normalizeChildFailure(getWorkerFailureSince(mark)).innerCode, CHILD_FAILURE_CODES.ENGINE_PROTOCOL_CORRUPT);
    } finally { w.dispose(); }
  }
});

test('C. child writes safe stderr then exits => sanitized summary retained, no paths or file names', async () => {
  const w = worker(fakeEngine('stderr', `console.log('READY'); rl.on('line', () => { process.stderr.write('Load failed for C:\\\\Bank\\\\Core\\\\Secret.cs and Controllers/AccountsController.cs: OutOfMemory\\n'); setTimeout(() => process.exit(3), 20); });`));
  try {
    const err = await w.send('analyze', { files: [] }).then(() => null, e => e);
    const cause = normalizeChildFailure(err);
    assert.equal(cause.exitCode, 3);
    assert.match(cause.stderrTail, /OutOfMemory/u);
    assert.doesNotMatch(cause.stderrTail, /Secret|AccountsController|Bank|\.cs\b/u);
  } finally { w.dispose(); }
  assert.equal(sanitizeDiagnosticText('x '.repeat(400)).length <= 200, true);
  assert.equal(sanitizeDiagnosticText('see \\\\server\\share\\a.cs and src/app/main.ts'), 'see [PATH] and [PATH]');
});

test('D. child exceeds configured timeout => exact TIMEOUT result, child stopped, bounded', async () => {
  const w = worker(fakeEngine('hang', `console.log('READY'); rl.on('line', () => {}); setInterval(() => {}, 1000);`), { requestTimeoutMs: 150, bulkRequestTimeoutMs: 150 });
  try {
    await w.readyPromise;
    const exited = new Promise(resolve => w.process.once('exit', (code, signal) => resolve({ code, signal })));
    const started = Date.now();
    const err = await w.analyze([]).then(() => null, e => e);
    assert.ok(Date.now() - started >= 140);
    assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT);
    const cause = normalizeChildFailure(err);
    assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_TIMEOUT);
    assert.equal(cause.timedOut, true);
    assert.equal(cause.timeoutMs, 150);
    assert.equal(cause.action, 'analyze');
    await exited; // the busy child is terminated rather than left running
    assert.notEqual(w.state, WORKER_STATES.READY);
    await assert.rejects(w.ping(), e => e.code !== undefined);
  } finally { w.dispose(); }
  // Timeout bounds stay finite and default to the historical 30 s.
  assert.equal(resolveRequestTimeoutMs(undefined), 30000);
  assert.equal(resolveRequestTimeoutMs('0'), 30000);
  assert.equal(resolveRequestTimeoutMs('abc'), 30000);
  assert.equal(resolveRequestTimeoutMs(24 * 60 * 60 * 1000), 30000);
  assert.equal(resolveRequestTimeoutMs(900000), 900000);
});

test('D2. HTTP-consumer pilot worker timeout is precise too', async () => {
  const script = fakeEngine('pilotHang', `rl.on('line', () => {}); setInterval(() => {}, 1000);`);
  const w = new PilotCsharpEngineWorker(process.execPath, { args: [script], requestTimeoutMs: 120, bulkRequestTimeoutMs: 120 });
  try {
    const err = await w.analyzePilotEvidence([]).then(() => null, e => e);
    const cause = normalizeChildFailure(err);
    assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_TIMEOUT);
    assert.equal(cause.action, 'analyze_pilot_evidence');
  } finally { w.dispose(); }
});

test('E. child killed by signal => exact signal result', async () => {
  const w = worker(fakeEngine('signal', `console.log('READY'); rl.on('line', () => {}); setInterval(() => {}, 1000);`));
  try {
    await w.readyPromise;
    const pending = w.analyze([]).then(() => null, e => e);
    setTimeout(() => w.process.kill('SIGTERM'), 50);
    const err = await pending;
    const cause = normalizeChildFailure(err);
    assert.equal(cause.signal, 'SIGTERM');
    assert.equal(cause.innerCode, CHILD_FAILURE_CODES.ENGINE_SIGNALLED);
  } finally { w.dispose(); }
});

test('F. unknown failure => PILOT_CHILD_REJECTED fallback', () => {
  assert.equal(normalizeChildFailure(new Error('mystery')).innerCode, 'PILOT_CHILD_REJECTED');
  assert.equal(normalizeChildFailure(undefined).innerCode, 'PILOT_CHILD_REJECTED');
  const bare = describeFailure(new PilotWorkspaceError('PILOT_CHILD_REJECTED', 'x'));
  assert.equal(bare.outerCode, 'PILOT_CHILD_REJECTED');
  assert.equal(bare.innerCode, 'PILOT_CHILD_REJECTED');
  const generic = describeFailure(new Error('boom'));
  assert.equal(generic.innerCode, 'PILOT_EXECUTION_FAILED');
  const direct = describeFailure(Object.assign(new Error('t'), { code: CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT, diagnostics: { timedOut: true, timeoutMs: 5 } }));
  assert.equal(direct.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_TIMEOUT);
});

test('G. no EPIPE regression: writes to a dead child reject, never crash', async () => {
  const w = worker(fakeEngine('dies', `console.log('READY'); setTimeout(() => process.exit(0), 10);`));
  try {
    await w.readyPromise;
    await new Promise(resolve => setTimeout(resolve, 150));
    const err = await w.analyze([{ path: 'a.cs', content: 'x'.repeat(1 << 16) }]).then(() => null, e => e);
    assert.ok(err && /^ERR_CSHARP_ENGINE_/u.test(err.code));
    assert.notEqual(normalizeChildFailure(err).innerCode, 'PILOT_CHILD_REJECTED');
  } finally { w.dispose(); }
});

test('H. no EOF regression: closed child stdin normalizes to a pipe/exit cause', async () => {
  const w = worker(fakeEngine('eof', `console.log('READY'); process.stdin.destroy(); setTimeout(() => process.exit(0), 200);`));
  try {
    await w.readyPromise;
    const results = await Promise.all([1, 2, 3].map(() => w.analyze([{ path: 'a.cs', content: 'y'.repeat(1 << 18) }]).then(() => null, e => e)));
    for (const err of results) {
      assert.ok(err, 'request must reject');
      assert.ok([CHILD_FAILURE_CODES.ENGINE_PIPE_CLOSED, CHILD_FAILURE_CODES.ENGINE_EXITED, CHILD_FAILURE_CODES.ENGINE_SIGNALLED]
        .includes(normalizeChildFailure(err).innerCode) || normalizeChildFailure(err).workerCode === CSHARP_ERROR_CODES.ENGINE_EXITED_BEFORE_REQUEST);
    }
  } finally { w.dispose(); }
});

test('Failure side channel reports only failures after the mark', async () => {
  const mark = getWorkerFailureSequence();
  assert.equal(getWorkerFailureSince(mark), null);
  const w = worker(fakeEngine('sideChannel', `console.log('READY'); rl.on('line', l => { const r = JSON.parse(l); console.log(JSON.stringify({ id: r.id, status: 'error', error: 'x' })); });`));
  try {
    await w.ping().catch(() => {});
    assert.equal(getWorkerFailureSince(mark)?.code, CSHARP_ERROR_CODES.PARSE_FAILED);
    assert.equal(getWorkerFailureSince(getWorkerFailureSequence()), null);
  } finally { w.dispose(); }
});

test('Progress reporter: phases, exact counters, heartbeat with elapsed time, no file names', () => {
  let clock = 0;
  let tick = null;
  const out = [];
  const err = [];
  const reporter = createPilotProgressReporter({ write: l => out.push(l), writeError: l => err.push(l), now: () => clock,
    heartbeatMs: 30000, setIntervalFn: fn => { tick = fn; return { unref() {} }; }, clearIntervalFn: () => { tick = null; } });
  reporter.start();
  reporter.onEvent({ type: 'phase', phase: 'SNAPSHOT' });
  reporter.onEvent({ type: 'phase', phase: 'CSHARP_VERIFICATION', pass: 1, passes: 2, counters: { verifiedClaims: 0, totalClaims: 5678 } });
  clock = 510000;
  reporter.onEvent({ type: 'counter', phase: 'CSHARP_VERIFICATION', pass: 1, passes: 2, counters: { verifiedClaims: 1234, totalClaims: 5678 } });
  tick();
  assert.deepEqual(out, [
    '[5.1] Yerel snapshot yuklendi',
    '[5.3] C# semantik dogrulama (tur 1/2) - dogrulanan 0/5678',
    '      [5.3] C# semantik dogrulama (tur 1/2) devam ediyor... Gecen sure: 08:30 (dogrulanan 1234/5678)'
  ]);
  const failure = reporter.reportFailure(new PilotWorkspaceError('PILOT_CHILD_REJECTED', 'Independent Roslyn proof failed closed.',
    { innerCode: CHILD_FAILURE_CODES.VERIFICATION_REJECTED, phase: 'CSHARP_VERIFICATION', candidateType: 'NODE', kind: 'endpoint', verifiedClaims: 1234, totalClaims: 5678 }));
  reporter.stop();
  assert.equal(failure.innerCode, CHILD_FAILURE_CODES.VERIFICATION_REJECTED);
  assert.deepEqual(err.slice(0, 4), ['TRACE_STOPPED / PILOT_CHILD_REJECTED', 'NEDEN: CSHARP_SEMANTIC_VERIFICATION_REJECTED',
    'ASAMA: [5.3] C# semantik dogrulama (tur 1/2)', 'ADAY TURU: NODE endpoint (dogrulanan 1234/5678)']);
  assert.equal(tick, null);
  assert.deepEqual(reporter.timings().map(t => [t.phase, t.pass]), [['SNAPSHOT', null], ['CSHARP_VERIFICATION', 1]]);
  assert.equal(formatElapsed(3723000), '1:02:03');
  assert.equal(resolveHeartbeatMs(undefined), 30000);
  assert.equal(resolveHeartbeatMs('5'), 30000);
});

test('I. cross-file controller ancestry: rejected endpoint is UNVERIFIED (candidate-level, HOTFIX 006), WRONG CONFIRMED = 0', async () => {
  const repo = join(temp, 'crossfile');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  const put = (file, text) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
  put('Controllers/BaseApiController.cs', 'using Microsoft.AspNetCore.Mvc; public abstract class BaseApiController : ControllerBase { }');
  put('Controllers/Accounts.cs', 'using Microsoft.AspNetCore.Mvc; [Route("api/accounts")] public class AccountsController : BaseApiController { [HttpGet] public object Get(){ return new object(); } }');
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  const workspace = join(temp, 'crossfile-ws'); mkdirSync(workspace);
  const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp'] }], contracts: [] };
  const localSnapshot = createLocalWorktreeSnapshot(config, join(workspace, 'snapshot.json'));
  const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all');
  // BANK HOTFIX 006: an ordinary unproven candidate is candidate-level UNVERIFIED;
  // the index completes and the endpoint is never CONFIRMED.
  const result = await analyzeMultiRepoWorkspace({ config, localSnapshot,
    adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter()]),
    verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]) });
  wrongConfirmed += result.children.flatMap(child => child.result.ir.nodes).filter(node => node.kind === 'endpoint').length;
  const unverified = result.children[0].result.unverifiedCandidates;
  const endpoint = unverified.find(item => item.candidateType === 'NODE' && item.kind === 'endpoint');
  assert.equal(endpoint.reasonCode, CHILD_FAILURE_CODES.VERIFICATION_REJECTED);
  assert.deepEqual(endpoint.endpointSignature, { httpMethod: 'GET', route: '/api/accounts' });
  assert.equal(unverified.find(item => item.kind === 'routes_to').reasonCode, CHILD_FAILURE_CODES.RELATION_ENDPOINT_UNVERIFIED);
  assert.equal(result.children[0].result.coverage.unverified, 2);
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore, 'customer repository untouched');
});

test('I2. transport failure during verification is propagated precisely and never confirmed', async () => {
  const repo = join(temp, 'transport');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
  writeFileSync(join(repo, 'Service.cs'), 'public class Service { public int Load(){ return 1; } }');
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  const workspace = join(temp, 'transport-ws'); mkdirSync(workspace);
  const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp'] }], contracts: [] };
  const localSnapshot = createLocalWorktreeSnapshot(config, join(workspace, 'snapshot.json'));
  const real = createCsharpVerifier();
  // A verifier whose engine request fails in transport: it must fail closed exactly like the real one.
  const failing = { descriptor: real.descriptor, async verifyClaim() {
    await getSharedWorker().send('verify_node', { claim: null, files: [] }).catch(() => {});
    return { verified: false, evidence: null };
  } };
  let result = null;
  const err = await analyzeMultiRepoWorkspace({ config, localSnapshot,
    adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter()]),
    verifierRegistry: createLanguageVerifierRegistry([failing]) }).then(r => { result = r; return null; }, e => e);
  if (result) wrongConfirmed += 1;
  assert.equal(err?.code, 'PILOT_CHILD_REJECTED');
  assert.equal(err.details.innerCode, CHILD_FAILURE_CODES.ENGINE_REQUEST_FAILED);
  assert.equal(err.details.child.action, 'verify_node');
});
