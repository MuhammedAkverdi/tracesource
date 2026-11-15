// BANK HOTFIX 008: local pilot server startup/readiness at real-bank evidence scale.
// Synthetic repositories and synthetic evidence only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { createLocalWorktreeSnapshot, loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';
import { resolveStartupDeadlineMs, safeLogTail, STARTUP_POLICY, SERVER_STATUS_FILE, SERVER_DIAGNOSTICS_FILE } from '../../pilot/runtime/server-startup.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Final delivery acceptance may target a fresh ZIP extraction (as in pilot-package.test.js).
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const serverScript = join(productRoot, 'pilot/runtime/pilot-server.mjs');
const waiterScript = join(productRoot, 'pilot/runtime/wait-server-ready.mjs');
const productEnv = { ...process.env };
delete productEnv.NODE_TEST_CONTEXT;
delete productEnv.TRACE_PILOT_SERVER_STARTUP_TIMEOUT_MS;
const temporary = mkdtempSync(join(tmpdir(), 'trace-hotfix008-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));

const token = () => randomBytes(32).toString('hex');
function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolvePort(port)); });
  });
}

// Bank-shaped synthetic repository + snapshot + canonical-shaped evidence envelope.
function workspaceFixture(name, { files, evidenceMiB }) {
  const base = join(temporary, name);
  const repo = join(base, 'repo');
  const ws = join(base, 'ws');
  mkdirSync(repo, { recursive: true }); mkdirSync(ws, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  const filler = 'x'.repeat(6000);
  for (let i = 0; i < files; i++) {
    const dir = join(repo, `Project${i % 27}`, `Area${i % 40}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `Synthetic${i}.cs`), `public class Synthetic${i} { /* ${filler} */ public int M() { return ${i}; } }\n`);
  }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  const configPath = join(ws, 'trace-pilot.workspace.json');
  writeFileSync(configPath, JSON.stringify({ version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp'] }], contracts: [] }));
  const manifest = createLocalWorktreeSnapshot(loadLocalWorkspaceConfig(configPath), join(ws, 'local-worktree-snapshot.json'));
  const fd = openSync(join(ws, 'pilot-evidence.json'), 'wx');
  writeSync(fd, `{"bridge":{"bindings":[],"contracts":[],"interactionGraphs":[]},"reason":null,"schemaVersion":"trace.real-bank-pilot/1","state":"READY","workspace":{"authority":{"snapshotSha256":"${manifest.snapshotSha256}"},"children":[{"result":{"ir":{"edges":[],"nodes":[`);
  const target = evidenceMiB * 1048576;
  for (let written = 0, n = 0; written < target;) {
    const chunk = [];
    for (let k = 0; k < 1000; k++, n++) chunk.push(JSON.stringify({ id: `node:synthetic:${n}`, kind: 'callable', name: `Synthetic${n % files}.M${n}`, verificationState: 'CONFIRMED',
      sourceAnchor: { file: `Project${n % 27}/Area${n % 40}/Synthetic${n % files}.cs`, startLine: n % 400, sourceSha256: 'a'.repeat(64), snapshotSha256: manifest.snapshotSha256 } }));
    const text = (n > 1000 ? ',' : '') + chunk.join(',');
    writeSync(fd, text); written += Buffer.byteLength(text);
  }
  writeSync(fd, ']}}}]}}\n');
  closeSync(fd);
  return { repo, ws, git, evidence: join(ws, 'pilot-evidence.json') };
}

function resetRunFiles(ws) {
  for (const name of readdirSync(ws)) if (name.startsWith('pilot-server')) rmSync(join(ws, name), { force: true });
}

// Mirrors Start-TracePilot.ps1 [5.7]: server child with output redirected to the
// TRACE workspace, then the readiness waiter decides READY / SERVER_STARTUP_FAILED.
async function launch({ ws, evidence, port, secret, serverArgs = [], serverCommand, env = {} }) {
  resetRunFiles(ws);
  const out = openSync(join(ws, 'pilot-server.stdout.log'), 'w');
  const err = openSync(join(ws, 'pilot-server.stderr.log'), 'w');
  const child = spawn(process.execPath, serverCommand || [...serverArgs, serverScript], { cwd: ws, windowsHide: true, stdio: ['ignore', out, err],
    env: { ...productEnv, TRACE_PILOT_EVIDENCE_PATH: evidence, TRACE_ACCESS_TOKEN: secret, TRACE_PORT: String(port), ...env } });
  closeSync(out); closeSync(err);
  const childExit = new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
  const started = Date.now();
  const waiter = await new Promise(resolveWaiter => {
    const run = spawn(process.execPath, [waiterScript, '--workspace', ws, '--pid', String(child.pid), '--port', String(port)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...productEnv, TRACE_ACCESS_TOKEN: secret, ...env } });
    let output = '';
    run.stdout.on('data', chunk => { output += chunk; }); run.stderr.on('data', chunk => { output += chunk; });
    run.once('exit', code => resolveWaiter({ code, output }));
  });
  const diagnostics = JSON.parse(readFileSync(join(ws, SERVER_DIAGNOSTICS_FILE), 'utf8'));
  return { child, childExit, waiter, diagnostics, elapsedMs: Date.now() - started,
    async stop() { if (child.exitCode === null && child.signalCode === null) { child.kill(); await childExit; } } };
}

function get(port, secret, path) {
  return new Promise((resolveResponse, reject) => {
    const started = Date.now();
    const request = http.get({ host: '127.0.0.1', port, path, agent: false, headers: { 'X-Trace-Token': secret } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks), ms: Date.now() - started }));
    });
    request.on('error', reject); request.setTimeout(60000, () => request.destroy(new Error('request timeout')));
  });
}

function assertNoSecret(ws, secret) {
  for (const name of readdirSync(ws).filter(item => item.startsWith('pilot-server'))) {
    assert.equal(readFileSync(join(ws, name), 'utf8').includes(secret), false, `${name} never contains the session token`);
  }
}

const small = workspaceFixture('small', { files: 20, evidenceMiB: 1 });

test('HOTFIX008 deadline policy is bounded and derived from measurable startup work', () => {
  const smallMs = resolveStartupDeadlineMs({ evidenceBytes: 1048576, snapshotFiles: 20 }, undefined);
  const bankMs = resolveStartupDeadlineMs({ evidenceBytes: 255 * 1048576, snapshotFiles: 3165 }, undefined);
  assert.equal(smallMs, STARTUP_POLICY.baseMs + 250 + 20 * 25);
  assert.equal(bankMs, 60000 + 255 * 250 + 3165 * 25);
  assert.ok(bankMs > smallMs && bankMs < STARTUP_POLICY.hardCapMs);
  assert.equal(resolveStartupDeadlineMs({ evidenceBytes: 1e12, snapshotFiles: 1e7 }, undefined), STARTUP_POLICY.hardCapMs, 'hard cap');
  assert.equal(resolveStartupDeadlineMs({}, '2500'), 2500, 'bounded override');
  for (const invalid of ['0', '999', '1800001', 'abc', '1.5']) assert.equal(resolveStartupDeadlineMs({}, invalid), STARTUP_POLICY.baseMs, `override ${invalid} ignored`);
});

test('HOTFIX008 small evidence: READY with phase diagnostics; readiness never re-hashes the worktree', async () => {
  const port = await freePort(); const secret = token();
  const run = await launch({ ...small, port, secret });
  try {
    assert.equal(run.waiter.code, 0, run.waiter.output);
    assert.match(run.waiter.output, /TRACE_SERVER_READY/u);
    const d = run.diagnostics;
    assert.equal(d.outcome, 'READY'); assert.equal(d.code, null); assert.equal(d.spawnAttempted, true);
    assert.equal(d.childPid, run.child.pid); assert.equal(d.childAlive, true); assert.equal(d.listenReached, true);
    assert.equal(d.host, '127.0.0.1'); assert.equal(d.port, port); assert.equal(d.readinessTarget, `http://127.0.0.1:${port}/__trace/ready`);
    assert.equal(d.evidenceBytes, statSync(small.evidence).size);
    for (const key of ['evidenceReadMs', 'evidenceParseMs', 'authorityMs', 'listenMs', 'startupElapsedMs']) assert.ok(Number.isInteger(d[key]), key);
    assert.ok(d.readinessProbes.attempted >= 1);
    assert.equal((await get(port, secret, '/__trace/ready')).status, 200);
    assert.equal((await get(port, 'f'.repeat(64), '/__trace/ready')).status, 401);
    // BANK HOTFIX 009: the full evidence is never served; NEXT INTERACTION queries one traceId.
    const query = `/__trace/pilot-interaction?traceId=${'a'.repeat(64)}`;
    const served = await get(port, secret, query);
    assert.equal(served.status, 200);
    assert.equal(JSON.parse(served.body).matchCount, 0);
    assert.ok(served.body.length < 4096, 'bounded interaction slice');
    assert.equal((await get(port, secret, '/__trace/pilot-evidence.json')).status, 404, 'full evidence is not served');
    // Source change after snapshot: readiness stays cheap; evidence is re-proven and stops.
    const file = join(small.repo, 'Project0/Area0/Synthetic0.cs');
    const original = readFileSync(file);
    writeFileSync(file, Buffer.concat([original, Buffer.from('// changed after snapshot\n')]));
    try {
      const stopped = await get(port, secret, query);
      assert.equal(stopped.status, 409);
      assert.deepEqual(JSON.parse(stopped.body), { state: 'TRACE_STOPPED', reason: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
      assert.equal((await get(port, secret, '/__trace/ready')).status, 409, 'known stop is reported by readiness');
    } finally { writeFileSync(file, original); }
    assertNoSecret(small.ws, secret);
  } finally { await run.stop(); }
});

test('HOTFIX008 synthetic ~255 MB bank-scale evidence (3165 files): READY only after evidence/authority initialization', { timeout: 600000 }, async () => {
  const large = workspaceFixture('large', { files: 3165, evidenceMiB: 255 });
  assert.ok(statSync(large.evidence).size >= 255 * 1048576);
  const port = await freePort(); const secret = token();
  resetRunFiles(large.ws);
  // Observe the server directly: no 200 may precede completed initialization.
  const child = spawn(process.execPath, [serverScript], { cwd: large.ws, windowsHide: true, stdio: 'ignore',
    env: { ...productEnv, TRACE_PILOT_EVIDENCE_PATH: large.evidence, TRACE_ACCESS_TOKEN: secret, TRACE_PORT: String(port) } });
  const exit = new Promise(resolveExit => child.once('exit', resolveExit));
  try {
    const started = Date.now();
    let first = null;
    while (!first && Date.now() - started < 120000) {
      const response = await get(port, secret, '/__trace/ready').catch(() => null);
      if (response?.status === 200) {
        const status = JSON.parse(readFileSync(join(large.ws, SERVER_STATUS_FILE), 'utf8'));
        first = { status, atMs: Date.now() - started };
      }
      assert.equal(child.exitCode, null, 'server stays alive');
    }
    assert.ok(first, 'server becomes ready');
    assert.equal(first.status.phase, 'READY'); assert.equal(first.status.ready, true); assert.equal(first.status.listenReached, true);
    for (const key of ['evidenceReadMs', 'evidenceParseMs', 'authorityMs', 'listenMs']) assert.ok(Number.isInteger(first.status.timings[key]), key);
    assert.equal(first.status.evidenceBytes, statSync(large.evidence).size);
    // V7 regression: readiness re-hashed ~3165 files per request (~2.4 s > 1 s probe timeout).
    const probes = [];
    for (let i = 0; i < 5; i++) probes.push((await get(port, secret, '/__trace/ready')).ms);
    assert.ok(Math.max(...probes) < 1000, `readiness latency independent of worktree size: ${probes.join(',')} ms`);
    console.log(`HOTFIX008 LARGE: bytes=${first.status.evidenceBytes} read=${first.status.timings.evidenceReadMs}ms parse=${first.status.timings.evidenceParseMs}ms authority=${first.status.timings.authorityMs}ms listen=${first.status.timings.listenMs}ms ready@${first.atMs}ms probe=${probes.join('/')}ms`);
  } finally { child.kill(); await exit; }
  const run = await launch({ ...large, port, secret });
  try {
    assert.equal(run.waiter.code, 0, run.waiter.output);
    assert.equal(run.diagnostics.outcome, 'READY');
    assert.ok(run.diagnostics.startupDeadlineMs > run.diagnostics.startupElapsedMs);
    // BANK HOTFIX 009: bounded interaction slice instead of the ~255 MB evidence.
    const served = await get(port, secret, `/__trace/pilot-interaction?traceId=${'a'.repeat(64)}`);
    assert.equal(served.status, 200); assert.ok(served.body.length < 4096, `bounded slice (${served.body.length} bytes)`);
    assertNoSecret(large.ws, secret);
  } finally { await run.stop(); rmSync(dirname(large.ws), { recursive: true, force: true, maxRetries: 3 }); }
});

for (const [label, mutate, code] of [
  ['malformed evidence', ws => writeFileSync(join(ws, 'pilot-evidence.json'), '{"workspace":{"authority":'), 'PILOT_EVIDENCE_INVALID'],
  ['evidence without snapshot binding', ws => writeFileSync(join(ws, 'pilot-evidence.json'), '{"workspace":{}}'), 'PILOT_EVIDENCE_INVALID'],
  ['missing evidence', ws => rmSync(join(ws, 'pilot-evidence.json')), 'PILOT_EVIDENCE_MISSING'],
  ['forged snapshot binding', ws => writeFileSync(join(ws, 'pilot-evidence.json'), `{"workspace":{"authority":{"snapshotSha256":"${'0'.repeat(64)}"}}}`), 'PILOT_FORGED_AUTHORITY']
]) {
  test(`HOTFIX008 ${label}: fail closed with exact code, immediately`, async () => {
    const fixture = workspaceFixture(`bad-${code}-${label.length}`, { files: 3, evidenceMiB: 1 });
    mutate(fixture.ws);
    const port = await freePort(); const secret = token();
    const run = await launch({ ...fixture, port, secret });
    assert.equal(run.waiter.code, 1);
    assert.match(run.waiter.output, new RegExp(`TRACE_STOPPED / SERVER_STARTUP_FAILED / ${code}`, 'u'));
    assert.equal(run.diagnostics.code, code); assert.equal(run.diagnostics.listenReached, false);
    assert.equal((await run.childExit).code, 1);
    assert.ok(run.elapsedMs < 30000, `no wait for the deadline (${run.elapsedMs} ms)`);
    assertNoSecret(fixture.ws, secret);
  });
}

test('HOTFIX008 child crash (heap exhaustion while parsing evidence): immediate failure with stderr tail', async () => {
  const fixture = workspaceFixture('crash', { files: 3, evidenceMiB: 150 });
  const port = await freePort(); const secret = token();
  const run = await launch({ ...fixture, port, secret, serverArgs: ['--max-old-space-size=64'] });
  assert.equal(run.waiter.code, 1);
  assert.equal(run.diagnostics.code, 'SERVER_CHILD_EXITED');
  assert.equal(run.diagnostics.childAlive, false); assert.equal(run.diagnostics.listenReached, false);
  assert.equal(run.diagnostics.serverPhase, 'EVIDENCE_PARSE', 'last reported phase pinpoints the crash');
  assert.ok(run.diagnostics.stderrTail.some(line => /heap|memory/iu.test(line)), JSON.stringify(run.diagnostics.stderrTail));
  assert.notEqual((await run.childExit).code, 0);
  assert.ok(run.elapsedMs < 30000);
  assertNoSecret(fixture.ws, secret);
});

test('HOTFIX008 TCP bind failure: exact PILOT_SERVER_BIND_FAILED / EADDRINUSE', async () => {
  const blocker = net.createServer(socket => socket.destroy());
  await new Promise(resolveListen => blocker.listen(0, '127.0.0.1', resolveListen));
  const port = blocker.address().port; const secret = token();
  try {
    const run = await launch({ ...small, port, secret });
    assert.equal(run.waiter.code, 1);
    assert.match(run.waiter.output, /SERVER_STARTUP_FAILED \/ PILOT_SERVER_BIND_FAILED/u);
    assert.equal(run.diagnostics.code, 'PILOT_SERVER_BIND_FAILED');
    assert.equal(run.diagnostics.bindError, 'EADDRINUSE');
    assert.equal(run.diagnostics.listenReached, false);
    assert.equal((await run.childExit).code, 1);
    assertNoSecret(small.ws, secret);
  } finally { await new Promise(resolveClose => blocker.close(resolveClose)); }
});

test('HOTFIX008 hung server: bounded SERVER_READINESS_TIMEOUT, never READY', async () => {
  const port = await freePort(); const secret = token();
  // Stays alive, never initializes, never listens.
  const run = await launch({ ...small, port, secret, serverCommand: ['-e', 'setInterval(() => {}, 1000)'], env: { TRACE_PILOT_SERVER_STARTUP_TIMEOUT_MS: '5000' } });
  try {
    assert.equal(run.waiter.code, 1);
    assert.equal(run.diagnostics.outcome, 'SERVER_STARTUP_FAILED');
    assert.equal(run.diagnostics.code, 'SERVER_READINESS_TIMEOUT');
    assert.equal(run.diagnostics.childAlive, true); assert.equal(run.diagnostics.listenReached, false);
    assert.equal(run.diagnostics.startupDeadlineMs, 5000);
    assert.ok(run.diagnostics.readinessProbes.attempted >= 1);
    assert.ok(run.elapsedMs >= 5000 && run.elapsedMs < 20000, `${run.elapsedMs} ms`);
  } finally { await run.stop(); }
});

// Executes the shipped Start-TracePilot.ps1 [5.7] block itself under Windows PowerShell.
test('HOTFIX008 actual launcher [5.7] block: exact child failure surfaced; valid startup READY and child stopped', { skip: process.platform !== 'win32', timeout: 120000 }, async () => {
  const launcher = readFileSync(join(productRoot, 'pilot/windows/Start-TracePilot.ps1'), 'utf8');
  const start = launcher.indexOf('Write-Host "[5.7]');
  const end = launcher.indexOf('  Write-Host ""\r\n  Write-Host "=====', start) >= 0 ? launcher.indexOf('  Write-Host ""\r\n  Write-Host "=====', start) : launcher.indexOf('  Write-Host ""\n  Write-Host "=====', start);
  assert.ok(start > 0 && end > start, 'launcher [5.7] block located');
  const block = launcher.slice(start, end);
  assert.doesNotMatch(block, /HttpWebRequest|maxAttempts/u, 'fixed 30 x 1 s probe loop removed');
  const runBlock = async (fixture, secret, port) => {
    const script = join(fixture.ws, '..', 'block.ps1');
    const quote = value => `'${value.replace(/'/gu, "''")}'`;
    writeFileSync(script, '﻿' + [
      "$ErrorActionPreference = 'Stop'",
      '$node = Get-Command node',
      `$runtimeServer = ${quote(serverScript)}`, `$waitServerScript = ${quote(waiterScript)}`,
      `$workspaceDir = ${quote(fixture.ws)}`, `$evidencePath = ${quote(fixture.evidence)}`,
      `$token = ${quote(secret)}`, `$targetPort = ${port}`,
      block, "  Write-Host 'BLOCK_READY'", '} finally { Stop-TracePilotServer }'
    ].join('\r\n'), 'utf8');
    return new Promise(resolveRun => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: productEnv });
      let output = ''; child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
      child.once('exit', code => resolveRun({ code, output }));
    });
  };
  const bad = workspaceFixture('launcher-bad', { files: 3, evidenceMiB: 1 });
  writeFileSync(bad.evidence, '{"workspace":');
  let secret = token();
  const failed = await runBlock(bad, secret, await freePort());
  assert.equal(failed.code, 1, failed.output);
  assert.match(failed.output, /TRACE_STOPPED \/ SERVER_STARTUP_FAILED \/ PILOT_EVIDENCE_INVALID/u);
  assert.match(failed.output, /Sunucu beklenmedik sekilde kapandi \(1\)/u);
  assert.match(failed.output, /pilot-server-startup-diagnostics\.json/u);
  assert.equal(failed.output.includes(secret), false, 'launcher output never shows the token');
  assert.equal(JSON.parse(readFileSync(join(bad.ws, SERVER_DIAGNOSTICS_FILE), 'utf8')).code, 'PILOT_EVIDENCE_INVALID');
  assertNoSecret(bad.ws, secret);
  secret = token();
  const port = await freePort();
  const ok = await runBlock(small, secret, port);
  assert.equal(ok.code, 0, ok.output);
  assert.match(ok.output, /TRACE_SERVER_READY/u); assert.match(ok.output, /BLOCK_READY/u);
  assert.equal(ok.output.includes(secret), false);
  await assert.rejects(get(port, secret, '/__trace/ready'), 'launcher stops its server child on exit');
  assertNoSecret(small.ws, secret);
});

test('HOTFIX008 log tails are bounded and never carry the token, hex secrets or absolute paths', () => {
  const secret = token();
  const file = join(temporary, 'tail.log');
  const lines = Array.from({ length: 50 }, (_, i) => `${'y'.repeat(400)} line ${i} at C:\\Users\\someone\\bank\\Controllers\\AccountsController.cs:12 token=${secret} tail`);
  writeFileSync(file, lines.join('\n'));
  const tail = safeLogTail(file, [secret]);
  assert.ok(tail.length <= 16);
  assert.match(tail[0], /line 0 /u, 'head line kept'); assert.match(tail.at(-1), /line 49 /u, 'tail line kept');
  for (const line of tail) {
    assert.ok(line.length <= 200);
    assert.equal(line.includes(secret), false);
    assert.doesNotMatch(line, /C:\\|Users|AccountsController|[a-f0-9]{32}/u);
  }
  assert.deepEqual(safeLogTail(join(temporary, 'missing.log'), [secret]), []);
});
