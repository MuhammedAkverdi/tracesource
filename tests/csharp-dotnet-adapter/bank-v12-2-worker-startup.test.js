// BANK V12.2: optional metadata discovery must not be reported as a C# worker that
// failed to become READY (real-bank PILOT_CSHARP_ENGINE_FAILED). The READY timeout
// measures SPAWN -> READY only; every genuine startup failure still fails closed.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { CsharpEngineWorker, discoverEngineMetadata } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { getEngineExecutablePath, locateEfCoreMetadataDir, locateEfCoreRelationalMetadataDir } from '../../packages/csharp-dotnet-adapter/src/compiler.js';
import { CSHARP_ERROR_CODES } from '../../packages/csharp-dotnet-adapter/src/errors.js';
import { verifyCsharpEngineHealth } from '../../pilot/diagnostics/discovery.mjs';

const tempDir = join(os.tmpdir(), `trace-v12-2-worker-${process.pid}-${Date.now()}`);
mkdirSync(tempDir, { recursive: true });
after(() => { try { rmSync(tempDir, { recursive: true, force: true }); } catch {} });

// Synchronous, event-loop-blocking delay: exactly what a large recursive NuGet
// scan does to the worker constructor.
const blockFor = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const noMetadata = { dirs: {}, timingsMs: {}, found: {} };
const slowLocator = ms => () => { blockFor(ms); return noMetadata; };
const script = (name, lines) => { const path = join(tempDir, name); writeFileSync(path, lines.join('\n')); return path; };
const since = start => Number(process.hrtime.bigint() - start) / 1e6;

test('V12.2 slow metadata discovery (20 s) before spawn cannot fail a READY engine with a 15 s startup timeout',
  { timeout: 90000 }, async () => {
    const worker = new CsharpEngineWorker(getEngineExecutablePath(), { startupTimeout: 15000, metadataLocator: slowLocator(20000) });
    try {
      const pong = await worker.ping();
      assert.equal(pong.pong, true);
      const { startup } = worker.getDiagnostics();
      assert.equal(startup.metadataDiscovery, 'FULL');
      assert.ok(startup.metadataTotalMs >= 19000, `discovery really blocked: ${startup.metadataTotalMs}`);
      assert.ok(startup.spawnToReadyMs < 15000, `READY measured from spawn: ${startup.spawnToReadyMs}`);
    } finally {
      worker.dispose();
    }
  });

test('V12.2 child that never emits READY still times out, measured from spawn (slow discovery excluded)', async () => {
  const neverReady = script('never_ready.js', ['setInterval(() => {}, 1000);']);
  const worker = new CsharpEngineWorker(process.execPath, { args: [neverReady], startupTimeout: 1500, metadataLocator: slowLocator(3000) });
  const spawned = process.hrtime.bigint();
  try {
    await assert.rejects(worker.readyPromise, error => {
      assert.equal(error.code, CSHARP_ERROR_CODES.ENGINE_START_FAILED);
      assert.match(error.message, /timed out waiting for READY/u);
      assert.equal(error.diagnostics.startupPhase, 'SPAWN_TO_READY');
      return true;
    });
    const waited = since(spawned);
    assert.ok(waited >= 1000 && waited < 10000, `timeout counted from spawn: ${waited}`);
  } finally {
    worker.dispose();
  }
});

test('V12.2 child crash before READY fails immediately, not after the startup timeout', async () => {
  const worker = new CsharpEngineWorker(process.execPath, { args: ['-e', 'process.exit(42)'], startupTimeout: 15000, metadataLocator: slowLocator(2000) });
  const spawned = process.hrtime.bigint();
  try {
    await assert.rejects(worker.readyPromise, error => {
      assert.equal(error.code, CSHARP_ERROR_CODES.ENGINE_START_FAILED);
      assert.match(error.message, /exited unexpectedly \(code: 42/u);
      return true;
    });
    assert.ok(since(spawned) < 10000, 'crash is reported without waiting for the READY timeout');
  } finally {
    worker.dispose();
  }
});

test('V12.2 corrupt protocol after READY fails closed', async () => {
  const corrupt = script('corrupt_protocol.js', [
    'console.log("READY");',
    'process.stdin.on("data", () => console.log("this is not a protocol line"));'
  ]);
  const worker = new CsharpEngineWorker(process.execPath, { args: [corrupt], startupTimeout: 5000, metadataLocator: slowLocator(0) });
  try {
    await worker.readyPromise;
    await assert.rejects(worker.ping(), error => {
      assert.equal(error.state, 'TRACE_STOPPED');
      return true;
    });
  } finally {
    worker.dispose();
  }
});

test('V12.2 metadata locator failure is an exact infrastructure failure and nothing is spawned', () => {
  assert.throws(() => new CsharpEngineWorker(getEngineExecutablePath(), {
    metadataLocator: () => { throw new Error('C:\\customer\\private\\path unreadable'); }
  }), error => {
    assert.equal(error.code, CSHARP_ERROR_CODES.ENGINE_START_FAILED);
    assert.equal(error.message, 'C# engine metadata discovery failed before engine start');
    assert.equal(error.diagnostics.startupPhase, 'METADATA_DISCOVERY');
    assert.equal(error.diagnostics.childPid, null, 'no engine process was started');
    assert.equal(JSON.stringify(error.diagnostics).includes('customer'), false, 'no locator detail leaks');
    return true;
  });
});

test('V12.2 health ping skips optional metadata discovery and still proves the real engine', async () => {
  const health = await verifyCsharpEngineHealth();
  assert.equal(health.healthy, true, health.error);
  assert.equal(health.diagnostics.startup.metadataDiscovery, 'SKIPPED');
  assert.deepEqual(health.diagnostics.startup.metadataMs, {});
  assert.ok(Number.isInteger(health.timings.engineResolveMs) && Number.isInteger(health.timings.readyAndPingMs));
  assert.ok(Number.isFinite(health.diagnostics.startup.spawnToReadyMs));
  // Privacy: diagnostics carry codes, flags and timings only.
  assert.equal(/[A-Za-z]:\\|\/Users\/|\.nuget/iu.test(JSON.stringify(health.diagnostics.startup)), false);
});

test('V12.2 absent genuine EF Core stays unavailable: nothing is guessed or injected', async () => {
  // A child that answers ping only when no EF metadata directory was handed to it.
  const probe = script('ef_env_probe.js', [
    'const ef = Boolean(process.env.TRACE_EFCORE_METADATA_DIR || process.env.TRACE_EFCORE_RELATIONAL_METADATA_DIR);',
    'console.log("READY");',
    'require("readline").createInterface({ input: process.stdin }).on("line", line => {',
    '  if (line === "exit") process.exit(0);',
    '  const request = JSON.parse(line);',
    '  if (ef) process.exit(7);',
    '  console.log(JSON.stringify({ id: request.id, status: "ok", result: { pong: true } }));',
    '});'
  ]);
  delete process.env.TRACE_EFCORE_METADATA_DIR;
  delete process.env.TRACE_EFCORE_RELATIONAL_METADATA_DIR;
  const absent = { dirs: { aspNetCore: null, dotnet: null, efCore: null, efCoreRelational: null }, timingsMs: {}, found: { efCore: false, efCoreRelational: false } };
  const worker = new CsharpEngineWorker(process.execPath, { args: [probe], startupTimeout: 5000, metadataLocator: () => absent });
  try {
    assert.equal((await worker.ping()).pong, true);
    assert.deepEqual(worker.getDiagnostics().startup.metadataFound, { efCore: false, efCoreRelational: false });
  } finally {
    worker.dispose();
  }
  // The real locator reports exactly what the machine has; it never invents a path.
  const real = discoverEngineMetadata();
  assert.equal(real.found.efCore, locateEfCoreMetadataDir() !== null);
  assert.equal(real.found.efCoreRelational, locateEfCoreRelationalMetadataDir() !== null);
  for (const key of ['aspNetCore', 'dotnet', 'efCore', 'efCoreRelational']) assert.ok(Number.isInteger(real.timingsMs[key]));
});
