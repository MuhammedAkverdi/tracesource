import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  computeConfMapSourceFingerprint,
  createConfMapSession,
  parseConfMapCliArgs,
  serveConfMap,
  traceConfMap
} from '../packages/cli/src/conf-map.js';
import {
  compileConfidenceWorkerTool,
  getEngineWorkerStats,
  setNextWorkerTestAction,
  shutdownEngineWorkerSync
} from '../packages/csharp-dotnet-adapter/src/confidence-engine-worker.js';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const confMapScript = join(repoRoot, 'scripts/conf-map.mjs');
const twinSourceRoot = join(repoRoot, 'tests/bank-twin-v3');

function writeFixtureFiles(dir, filesMap) {
  for (const [relPath, content] of filesMap) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

function createSampleRepoFiles(tableName = 'AlphaOrders', schemaName = 'sales') {
  return new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
    ['App/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<App.AlphaDb>();
builder.Services.AddScoped<App.IAlphaService, App.AlphaService>();
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Alpha}/{action=Index}/{id?}");
app.Run();`],
    ['App/Alpha.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace App;
[Table("${tableName}", Schema = "${schemaName}")]
public class AlphaEntity { public int Id { get; set; } public string Name { get; set; } }
public class AlphaDb : DbContext { public DbSet<AlphaEntity> Orders { get; set; } }
public interface IAlphaService { object Load(int id); }
public class AlphaService : IAlphaService {
  private readonly AlphaDb _db;
  public AlphaService(AlphaDb db) { _db = db; }
  public object Load(int id) => _db.Orders.Find(id);
}
public class AlphaController : Controller {
  private readonly IAlphaService _svc;
  public AlphaController(IAlphaService svc) { _svc = svc; }
  public IActionResult Index() => View();
  [HttpPost("/alpha/load")]
  public IActionResult Load(int id) => Ok(_svc.Load(id));
  [HttpPost("/alpha/ping")]
  public IActionResult Ping() => Ok("pong");
}`],
    ['App/Views/Alpha/Index.cshtml', '<form action="/alpha/load" method="post"><button id="btn-alpha" type="submit">Load</button></form>\n<form action="/alpha/ping" method="post"><button id="btn-ping" type="submit">Ping</button></form>']
  ]);
}

function snapshotTreeState(dir) {
  const entries = [];
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      const rel = relative(dir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        const st = statSync(full);
        const sha = createHash('sha256').update(readFileSync(full)).digest('hex');
        entries.push(`${rel}|${st.size}|${Math.trunc(st.mtimeMs)}|${sha}`);
      }
    }
  }
  visit(dir);
  return entries.join('\n');
}

function startServeSubprocess(args, envOverrides = {}) {
  const proc = spawn(process.execPath, [confMapScript, '--serve', ...args], {
    cwd: repoRoot,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...envOverrides }
  });

  let stdoutBuffer = '';
  let stderrBuffer = '';
  const lineQueue = [];
  const lineWaiters = [];

  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');

  proc.stdout.on('data', chunk => {
    stdoutBuffer += chunk;
    let idx;
    while ((idx = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, idx);
      stdoutBuffer = stdoutBuffer.slice(idx + 1);
      if (lineWaiters.length > 0) {
        const waiter = lineWaiters.shift();
        waiter.resolve(line);
      } else {
        lineQueue.push(line);
      }
    }
  });

  proc.stderr.on('data', chunk => {
    stderrBuffer += chunk;
  });

  proc.on('exit', () => {
    while (lineWaiters.length > 0) {
      const waiter = lineWaiters.shift();
      waiter.reject(new Error(`Serve process exited early. stderr=${stderrBuffer}`));
    }
  });

  function nextLine(timeoutMs = 60000) {
    if (lineQueue.length > 0) {
      return Promise.resolve(lineQueue.shift());
    }
    return new Promise((resolveLine, rejectLine) => {
      const timer = setTimeout(() => {
        const idx = lineWaiters.findIndex(w => w.resolve === resolveLine);
        if (idx !== -1) lineWaiters.splice(idx, 1);
        rejectLine(new Error(`Timed out waiting for NDJSON line after ${timeoutMs}ms`));
      }, timeoutMs);
      lineWaiters.push({
        resolve: val => {
          clearTimeout(timer);
          resolveLine(val);
        },
        reject: err => {
          clearTimeout(timer);
          rejectLine(err);
        }
      });
    });
  }

  async function requestRaw(rawLine, timeoutMs = 60000) {
    proc.stdin.write(rawLine.endsWith('\n') ? rawLine : rawLine + '\n', 'utf8');
    return await nextLine(timeoutMs);
  }

  async function closeStdinAndWait(timeoutMs = 15000) {
    if (!proc.stdin.destroyed) {
      proc.stdin.end();
    }
    if (proc.exitCode !== null) return proc.exitCode;
    return await new Promise((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        rejectExit(new Error('Serve process did not exit after stdin closed'));
      }, timeoutMs);
      proc.once('exit', code => {
        clearTimeout(timer);
        resolveExit(code);
      });
    });
  }

  return {
    proc,
    nextLine,
    requestRaw,
    closeStdinAndWait,
    getStderr: () => stderrBuffer
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true;
  }
}

function getChildWorkerPids(parentPid) {
  if (process.platform !== 'win32') return [];
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${Number(parentPid)} AND Name LIKE 'ConfidenceEngineWorker%'" | Select-Object -ExpandProperty ProcessId`
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (!out) return [];
    return out.split(/\r?\n/).map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

test.before(() => {
  compileConfidenceWorkerTool();
});

test.after(() => {
  setNextWorkerTestAction(null);
  shutdownEngineWorkerSync();
});

test('CLI arguman dogrulamasi: --serve gecerli/gecersiz bayraklar', () => {
  assert.deepEqual(parseConfMapCliArgs(['--serve', '--repo', 'my-repo']), { serve: true, repo: 'my-repo' });
  assert.deepEqual(parseConfMapCliArgs(['--serve', '--repo', 'my-repo', '--reference-packs', 'packs']), {
    serve: true,
    repo: 'my-repo',
    'reference-packs': 'packs'
  });
  assert.throws(() => parseConfMapCliArgs(['--serve', '--serve', '--repo', 'my-repo']), /CONF_MAP_ARGUMENTS_INVALID/);

  const missingRepo = spawnSync(process.execPath, [confMapScript, '--serve'], { encoding: 'utf8', windowsHide: true });
  assert.equal(missingRepo.status, 1);
  assert.match(missingRepo.stderr, /^CONF_MAP_ARGUMENTS_REQUIRED:/);
  assert.equal(missingRepo.stdout, '');

  const conflictOut = spawnSync(process.execPath, [confMapScript, '--serve', '--repo', twinSourceRoot, '--out', 'some-out'], { encoding: 'utf8', windowsHide: true });
  assert.equal(conflictOut.status, 1);
  assert.match(conflictOut.stderr, /^CONF_MAP_ARGUMENTS_INVALID:/);
  assert.equal(conflictOut.stdout, '');

  const missingPath = spawnSync(process.execPath, [confMapScript, '--serve', '--repo', join(tmpdir(), 'non-existent-repo-999999')], { encoding: 'utf8', windowsHide: true });
  assert.equal(missingPath.status, 1);
  assert.match(missingPath.stderr, /^CONF_MAP_PATH_NOT_FOUND:/);
  assert.equal(missingPath.stdout, '');
});

test('Negatif (1) & (6): ayni vaka iki kez byte-ayni doner; kaynak dosya degisince onbellek gecersiz kilinir ve yeniden taranir', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'trace-serve-neg1-6-'));
  try {
    const repoDir = join(scratch, 'repo');
    writeFixtureFiles(repoDir, createSampleRepoFiles('AlphaOrders', 'sales'));
    const caseInput = { id: 'case-alpha', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' };

    // Baseline via --cases
    const casesFile = join(scratch, 'cases.json');
    const outDir1 = join(scratch, 'out-1');
    writeFileSync(casesFile, JSON.stringify([caseInput]), 'utf8');
    traceConfMap({ repo: repoDir, cases: casesFile, out: outDir1 });
    const expectedBytes1 = readFileSync(join(outDir1, 'case-alpha.json'), 'utf8');

    const session = createConfMapSession({ repo: repoDir });
    try {
      const reqLine = JSON.stringify(caseInput);
      const res1 = session.evaluateLine(reqLine);
      assert.equal(res1.ok, true);
      const lineBytes1 = JSON.stringify(res1.response) + '\n';
      assert.equal(JSON.stringify(res1.response, null, 2) + '\n', expectedBytes1, '--serve output must be byte-identical to --cases');
      assert.equal(session.getStats().scans, 1);
      assert.equal(session.getStats().cacheHits, 0);

      // Negatif (6): Same case a second time -> exact same bytes and cache hit
      const res2 = session.evaluateLine(reqLine);
      assert.equal(res2.ok, true);
      const lineBytes2 = JSON.stringify(res2.response) + '\n';
      assert.equal(Buffer.compare(Buffer.from(lineBytes1, 'utf8'), Buffer.from(lineBytes2, 'utf8')), 0, 'Same case twice must produce identical bytes');
      assert.equal(session.getStats().scans, 1, 'Second request without source change must not rescan');
      assert.equal(session.getStats().cacheHits, 1, 'Second request must hit session cache');

      // Negatif (1): Modify source file between requests (even with same character length)
      writeFixtureFiles(repoDir, createSampleRepoFiles('BetaArchive', 'audit'));
      const outDir2 = join(scratch, 'out-2');
      traceConfMap({ repo: repoDir, cases: casesFile, out: outDir2 });
      const expectedBytesAfterEdit = readFileSync(join(outDir2, 'case-alpha.json'), 'utf8');
      assert.notEqual(expectedBytesAfterEdit, expectedBytes1, 'Modified source must change expected table output');

      const res3 = session.evaluateLine(reqLine);
      assert.equal(res3.ok, true);
      assert.equal(session.getStats().scans, 2, 'Source change must invalidate cache and trigger rescan');
      assert.equal(JSON.stringify(res3.response, null, 2) + '\n', expectedBytesAfterEdit, 'Rescanned output must match new source --cases byte-for-byte');
      assert.equal(res3.response.links.some(l => l.kind === 'TABLE' && l.symbol === 'audit.BetaArchive'), true);
      assert.equal(res3.response.links.some(l => l.kind === 'TABLE' && l.symbol === 'sales.AlphaOrders'), false, 'Stale table must never be returned');

      // Touching mtime only also invalidates fingerprint
      const alphaPath = join(repoDir, 'App/Alpha.cs');
      const futureTime = new Date(Date.now() + 10000);
      utimesSync(alphaPath, futureTime, futureTime);
      const res4 = session.evaluateLine(reqLine);
      assert.equal(res4.ok, true);
      assert.equal(session.getStats().scans, 3, 'mtime change must invalidate fingerprint and rescan');
    } finally {
      session.close();
    }

    // Verify --reference-packs option works in session mode and matches --cases
    const refPacksDir = join(repoRoot, 'packages/csharp-dotnet-adapter/reference-packs');
    if (existsSync(refPacksDir)) {
      const outDirPacks = join(scratch, 'out-packs');
      traceConfMap({ repo: repoDir, cases: casesFile, out: outDirPacks, referencePacks: refPacksDir });
      const expectedPacksBytes = readFileSync(join(outDirPacks, 'case-alpha.json'), 'utf8');
      const packsSession = createConfMapSession({ repo: repoDir, referencePacks: refPacksDir });
      try {
        const resPacks = packsSession.evaluateLine(JSON.stringify(caseInput));
        assert.equal(resPacks.ok, true);
        assert.equal(JSON.stringify(resPacks.response, null, 2) + '\n', expectedPacksBytes);
      } finally {
        packsSession.close();
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('Negatif (2) & (3) & Gizlilik: bozuk JSON, gecersiz vaka ve cok buyuk istek reddedilir, gizli yol sizmaz, oturum yasamaya devam eder', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'trace-serve-neg2-3-'));
  try {
    const repoDir = join(scratch, 'secret-customer-repo-name');
    writeFixtureFiles(repoDir, createSampleRepoFiles('AlphaOrders', 'sales'));
    const repoSnapshotBefore = snapshotTreeState(repoDir);

    const input = new PassThrough();
    const output = new PassThrough();
    const outputLines = [];
    let outBuf = '';
    output.setEncoding('utf8');
    output.on('data', chunk => {
      outBuf += chunk;
      let idx;
      while ((idx = outBuf.indexOf('\n')) !== -1) {
        outputLines.push(outBuf.slice(0, idx));
        outBuf = outBuf.slice(idx + 1);
      }
    });

    const servePromise = serveConfMap({
      repo: repoDir,
      input,
      output,
      maxRequestBytes: 1024
    });

    // 1. Corrupt JSON request
    input.write('{bozuk_json_istek\n');
    // 2. Invalid schema (missing selector/page)
    input.write(JSON.stringify({ id: 'bad-case', page: 'no-leading-slash', selector: '', interaction: 'click' }) + '\n');
    // 3. Invalid ID (path traversal / reserved name)
    input.write(JSON.stringify({ id: '../escape', page: '/alpha', selector: '#btn-alpha', interaction: 'submit' }) + '\n');
    // 4. Oversized request in a single chunk (> 1024 bytes)
    input.write(JSON.stringify({ id: 'oversize-1', page: '/alpha', selector: '#' + 'x'.repeat(2000), interaction: 'submit' }) + '\n');
    // 5. Oversized request split across multiple chunks without newline until the end
    input.write('{"id":"oversize-2","page":"/alpha","selector":"#');
    input.write('y'.repeat(900));
    input.write('z'.repeat(900));
    input.write('","interaction":"submit"}\n');
    // 6. Valid request after all errors -> session must still be alive and accurate!
    const validCase = { id: 'valid-after-errors', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' };
    input.write(JSON.stringify(validCase) + '\n');
    input.end();

    const stats = await servePromise;
    assert.equal(outputLines.length, 6, 'Every request line (5 errors + 1 valid) must receive exactly 1 NDJSON response line');

    const err1 = JSON.parse(outputLines[0]);
    assert.equal(err1.ok, false);
    assert.equal(err1.error, 'CONF_MAP_INPUT_INVALID');

    const err2 = JSON.parse(outputLines[1]);
    assert.equal(err2.ok, false);
    assert.equal(err2.error, 'CONF_MAP_INPUT_INVALID');

    const err3 = JSON.parse(outputLines[2]);
    assert.equal(err3.ok, false);
    assert.equal(err3.error, 'CONF_MAP_ID_INVALID');

    const err4 = JSON.parse(outputLines[3]);
    assert.equal(err4.ok, false);
    assert.equal(err4.error, 'CONF_MAP_INPUT_INVALID');

    const err5 = JSON.parse(outputLines[4]);
    assert.equal(err5.ok, false);
    assert.equal(err5.error, 'CONF_MAP_INPUT_INVALID');

    // Privacy check: none of the output lines may leak customer repo directory path
    for (const raw of outputLines) {
      assert.equal(raw.includes('secret-customer-repo-name'), false, 'Customer repo path must never leak to stdout');
      assert.equal(raw.includes( scratch), false, 'Temp path must never leak to stdout');
    }

    // 6th response must be the valid case result
    const validRes = JSON.parse(outputLines[5]);
    assert.equal(validRes.id, 'valid-after-errors');
    assert.equal(validRes.evidenceClass, 'STATIC_ESTIMATE');
    assert.ok(validRes.chainConfidence >= 0.9, `Expected high confidence chain, got ${validRes.chainConfidence}`);
    assert.equal(stats.maxConcurrentRequests, 1);

    // Customer repo must not have been written to
    assert.equal(snapshotTreeState(repoDir), repoSnapshotBefore, 'Customer repo must remain strictly read-only');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('Eszamanli 1 istek (kuyruk), istek basina zaman asimi ve bellek siniri -> yeniden baslat', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'trace-serve-limits-'));
  try {
    const repoDir = join(scratch, 'repo');
    writeFixtureFiles(repoDir, createSampleRepoFiles('AlphaOrders', 'sales'));

    let simulatedMemoryBytes = 100 * 1024 * 1024;
    const session = createConfMapSession({
      repo: repoDir,
      requestTimeoutMs: 60000,
      maxMemoryBytes: 500 * 1024 * 1024,
      memoryUsageFn: () => simulatedMemoryBytes
    });

    try {
      // 1. Burst of 6 concurrent requests on the queue -> maxConcurrentRequests must be 1, FIFO order preserved
      const burstPromises = Array.from({ length: 6 }, (_, i) =>
        session.enqueueLine(JSON.stringify({
          id: `q-${i}`,
          page: '/Alpha/Index',
          selector: i % 2 === 0 ? '#btn-alpha' : '#btn-ping',
          interaction: 'submit'
        }))
      );
      const burstResults = await Promise.all(burstPromises);
      for (let i = 0; i < 6; i++) {
        assert.equal(burstResults[i].ok, true);
        assert.equal(burstResults[i].response.id, `q-${i}`);
        assert.ok(burstResults[i].response.chainConfidence >= 0.9);
      }
      assert.equal(session.getStats().maxConcurrentRequests, 1, 'Queue must enforce concurrency = 1');
      assert.equal(session.getStats().scans, 1);
      assert.equal(session.getStats().cacheHits, 5);

      // 2. Per-request timeout -> session resets and restarts, returns CONF_MAP_FAILED, next request recovers
      session.requestTimeoutMs = 50;
      session.setNextTestDelayMs(150);
      const timedOut = await session.enqueueLine(JSON.stringify({
        id: 'timeout-case',
        page: '/Alpha/Index',
        selector: '#btn-alpha',
        interaction: 'submit'
      }));
      assert.equal(timedOut.ok, false);
      assert.equal(timedOut.response.error, 'CONF_MAP_FAILED');
      assert.equal(session.getStats().timeouts, 1);
      assert.equal(session.getStats().lastRestartReason, 'REQUEST_TIMEOUT');

      // Next request with normal timeout succeeds and rescans
      session.requestTimeoutMs = 60000;
      const recovered = await session.enqueueLine(JSON.stringify({
        id: 'recovered-after-timeout',
        page: '/Alpha/Index',
        selector: '#btn-alpha',
        interaction: 'submit'
      }));
      assert.equal(recovered.ok, true);
      assert.equal(recovered.response.id, 'recovered-after-timeout');
      assert.ok(recovered.response.chainConfidence >= 0.9);
      assert.equal(session.getStats().scans, 2);

      // 3. Memory limit exceeded -> current request succeeds, session + worker restart with MEMORY_LIMIT
      const restartsBeforeMem = session.getStats().restarts;
      simulatedMemoryBytes = 600 * 1024 * 1024; // Exceeds 500 MiB limit
      const memRes1 = await session.enqueueLine(JSON.stringify({
        id: 'mem-limit-1',
        page: '/Alpha/Index',
        selector: '#btn-alpha',
        interaction: 'submit'
      }));
      assert.equal(memRes1.ok, true);
      assert.ok(memRes1.response.chainConfidence >= 0.9);
      assert.ok(session.getStats().restarts > restartsBeforeMem);
      assert.equal(session.getStats().lastRestartReason, 'MEMORY_LIMIT');

      simulatedMemoryBytes = 100 * 1024 * 1024;
      const memRes2 = await session.enqueueLine(JSON.stringify({
        id: 'mem-limit-2',
        page: '/Alpha/Index',
        selector: '#btn-alpha',
        interaction: 'submit'
      }));
      assert.equal(memRes2.ok, true);
      assert.ok(memRes2.response.chainConfidence >= 0.9);
      assert.equal(session.getStats().scans, 3, 'After memory-limit restart, next request rebuilds cache cleanly');
    } finally {
      session.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('Negatif (4) & (5): worker oldurulunce istek yine dogru sonuc doner; stdin kapaninca surec ve worker kalmaz (zombi yok)', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'trace-serve-neg4-5-'));
  try {
    const repoDir = join(scratch, 'repo');
    writeFixtureFiles(repoDir, createSampleRepoFiles('AlphaOrders', 'sales'));
    const caseAlpha = { id: 'c-alpha', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' };
    const casePing = { id: 'c-ping', page: '/Alpha/Index', selector: '#btn-ping', interaction: 'submit' };

    // Part A: Mid-request worker kill via setNextWorkerTestAction in session
    const session = createConfMapSession({ repo: repoDir });
    let baselineAlpha;
    try {
      const first = session.evaluateLine(JSON.stringify(caseAlpha));
      assert.equal(first.ok, true);
      baselineAlpha = first.response;
      const pidBefore = getEngineWorkerStats().pid;
      assert.ok(pidBefore > 0);

      // Force a source change + mid-request worker kill simultaneously
      writeFixtureFiles(repoDir, createSampleRepoFiles('AlphaOrders', 'sales'));
      const alphaPath = join(repoDir, 'App/Alpha.cs');
      const future = new Date(Date.now() + 5000);
      utimesSync(alphaPath, future, future);
      setNextWorkerTestAction({ mode: 'kill_mid_request', delayMs: 10, sleepMs: 400 });

      const afterKill = session.evaluateLine(JSON.stringify(caseAlpha));
      assert.equal(afterKill.ok, true);
      assert.deepEqual(afterKill.response, baselineAlpha, 'Result must remain identical even when worker dies mid-request');
      const pidAfter = getEngineWorkerStats().pid;
      assert.ok(pidAfter > 0 && pidAfter !== pidBefore, 'Worker must restart with a new PID');
    } finally {
      session.close();
    }

    // Part B: Subprocess --serve test for Negatif (4) (killing .NET worker OS process) & Negatif (5) (stdin close -> no zombie)
    const server = startServeSubprocess(['--repo', repoDir]);
    const serveNodePid = server.proc.pid;
    assert.ok(serveNodePid > 0);
    let workerPidsBefore = [];
    let workerPidsActive = [];
    try {
      const line1 = await server.requestRaw(JSON.stringify(caseAlpha));
      const parsed1 = JSON.parse(line1);
      assert.deepEqual(parsed1, baselineAlpha);

      workerPidsBefore = getChildWorkerPids(serveNodePid);
      if (process.platform === 'win32') {
        assert.ok(workerPidsBefore.length >= 1, `Expected at least 1 child ConfidenceEngineWorker process under ${serveNodePid}`);
        for (const wPid of workerPidsBefore) {
          try { process.kill(wPid, 'SIGKILL'); } catch {}
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
      }

      // First send a request without modifying source files after worker was killed
      const lineCachedAfterKill = await server.requestRaw(JSON.stringify(caseAlpha));
      assert.deepEqual(JSON.parse(lineCachedAfterKill), baselineAlpha);

      // Modify source timestamp so the next request must invoke C# analysis after worker was killed
      const alphaPath = join(repoDir, 'App/Alpha.cs');
      const future2 = new Date(Date.now() + 20000);
      utimesSync(alphaPath, future2, future2);

      const line2 = await server.requestRaw(JSON.stringify(casePing));
      const parsed2 = JSON.parse(line2);
      assert.equal(parsed2.id, 'c-ping');
      assert.ok(parsed2.chainConfidence >= 0.9, `Request after worker kill must still return high-confidence accurate result, got ${parsed2.chainConfidence}`);

      const line3 = await server.requestRaw(JSON.stringify(caseAlpha));
      assert.deepEqual(JSON.parse(line3), baselineAlpha);

      workerPidsActive = getChildWorkerPids(serveNodePid);
    } finally {
      const exitCode = await server.closeStdinAndWait();
      assert.equal(exitCode, 0, 'Serve process must exit cleanly with code 0 when stdin closes');
    }

    // Wait briefly for OS process table cleanup on Windows
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);

    assert.equal(isPidAlive(serveNodePid), false, `Serve Node process ${serveNodePid} must not remain alive after stdin closes`);
    for (const wPid of [...workerPidsBefore, ...workerPidsActive]) {
      assert.equal(isPidAlive(wPid), false, `.NET worker process ${wPid} must not remain alive after stdin closes`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('OLCUM: bank-twin-v3 kopyasinda 20 farkli tek vaka: --cases ile byte-ayni ve sonraki istekler p95 < 3 s', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'trace-serve-twin-bench-'));
  try {
    const twinCopy = join(scratch, 'bank-twin-v3-copy');
    cpSync(twinSourceRoot, twinCopy, { recursive: true });
    const corpus = JSON.parse(readFileSync(join(twinCopy, 'corpus.json'), 'utf8'));
    const selected20 = corpus.cases.slice(0, 20).map(({ id, page, selector, interaction }) => ({
      id,
      page,
      selector,
      interaction
    }));
    assert.equal(selected20.length, 20);

    // 1. Baseline: run --cases on the copy to get expected per-case JSON files
    const casesPath = join(scratch, 'cases-20.json');
    const baselineOut = join(scratch, 'baseline-out');
    writeFileSync(casesPath, JSON.stringify(selected20), 'utf8');
    traceConfMap({ repo: twinCopy, cases: casesPath, out: baselineOut });

    //Also verify a single-case --cases CLI run matches baselineOut byte-for-byte
    const singleCasePath = join(scratch, 'case-single.json');
    const singleCaseOut = join(scratch, 'single-out');
    writeFileSync(singleCasePath, JSON.stringify([selected20[0]]), 'utf8');
    traceConfMap({ repo: twinCopy, cases: singleCasePath, out: singleCaseOut });
    assert.equal(
      readFileSync(join(singleCaseOut, `${selected20[0].id}.json`), 'utf8'),
      readFileSync(join(baselineOut, `${selected20[0].id}.json`), 'utf8')
    );

    const copySnapshotBeforeServe = snapshotTreeState(twinCopy);

    // 2. Run 20 distinct single-case requests sequentially over `node scripts/conf-map.mjs --serve --repo <twinCopy>`
    const server = startServeSubprocess(['--repo', twinCopy]);
    const durationsMs = [];
    const responsesById = new Map();

    for (const c of selected20) {
      const t0 = performance.now();
      const rawLine = await server.requestRaw(JSON.stringify(c));
      const elapsed = performance.now() - t0;
      durationsMs.push({ id: c.id, ms: elapsed });
      responsesById.set(c.id, { rawLine, parsed: JSON.parse(rawLine) });
    }

    // Also test Negatif (6) on twin copy: re-requesting the first case returns the exact same bytes
    const repeatRawLine = await server.requestRaw(JSON.stringify(selected20[0]));
    assert.equal(
      Buffer.compare(Buffer.from(repeatRawLine, 'utf8'), Buffer.from(responsesById.get(selected20[0].id).rawLine, 'utf8')),
      0,
      'Repeating a case on bank-twin-v3 copy must return the exact same bytes'
    );

    const exitCode = await server.closeStdinAndWait();
    assert.equal(exitCode, 0);
    assert.equal( server.getStderr(), '', 'Serve mode must not emit stderr noise on valid requests');

    // 3. Verify byte-identical content against --cases for all 20 cases
    for (const c of selected20) {
      const expectedFileBytes = readFileSync(join(baselineOut, `${c.id}.json`), 'utf8');
      const { parsed } = responsesById.get(c.id);
      const formattedServeBytes = JSON.stringify(parsed, null, 2) + '\n';
      assert.equal(formattedServeBytes, expectedFileBytes, `Case ${c.id} must be byte-identical to --cases output`);
    }

    // 4. Verify customer repo copy was not written to
    assert.equal(snapshotTreeState(twinCopy), copySnapshotBeforeServe, 'bank-twin-v3 copy must remain completely unmodified');

    // 5. Compute and verify latency metrics (subsequent 19 requests p95 < 3000 ms)
    const firstMs = durationsMs[0].ms;
    const subsequentMs = durationsMs.slice(1).map(d => d.ms);
    const sortedSubsequent = [...subsequentMs].sort((a, b) => a - b);
    const meanSubsequentMs = subsequentMs.reduce((s, v) => s + v, 0) / subsequentMs.length;
    const p95Idx = Math.min(sortedSubsequent.length - 1, Math.ceil(sortedSubsequent.length * 0.95) - 1);
    const p95SubsequentMs = sortedSubsequent[p95Idx];
    const maxSubsequentMs = sortedSubsequent[sortedSubsequent.length - 1];

    console.log(JSON.stringify({
      benchmark: 'bank-twin-v3-20-cases-serve',
      firstRequestMs: Math.round(firstMs * 100) / 100,
      subsequentCount: subsequentMs.length,
      subsequentMeanMs: Math.round(meanSubsequentMs * 100) / 100,
      subsequentP95Ms: Math.round(p95SubsequentMs * 100) / 100,
      subsequentMaxMs: Math.round(maxSubsequentMs * 100) / 100
    }));

    assert.ok(p95SubsequentMs < 3000, `Expected subsequent requests p95 < 3000 ms, got ${p95SubsequentMs.toFixed(2)} ms`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
