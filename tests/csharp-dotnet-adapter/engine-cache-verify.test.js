import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { getEngineExecutablePath } from '../../packages/csharp-dotnet-adapter/src/compiler.js';
import { CsharpEngineWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { getPilotEngineExecutablePath } from '../../packages/multi-repo-workspace/pilot-csharp/compiler.js';
import { PilotCsharpEngineWorker } from '../../packages/multi-repo-workspace/pilot-csharp/worker.js';
import { cacheFixture, fakeCacheBuild, referenceFiles } from './fixtures/sdk-cache-fixture.mjs';
import { compileWithDotnetSdk, runDotnetSdkEngine, runWithEngineCacheRecovery, SDK_BUILD_CODES } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { formatConfMapError } from '../../packages/cli/src/conf-map-messages.js';

function withCache(fn) {
  const f = cacheFixture(), calls = [];
  const options = { toolchain: f.toolchain, run: fakeCacheBuild(calls), cacheBase: join(f.root, 'cache'), temporaryRoot: f.root };
  try { return fn({ ...f, calls, options, compile: extra => compileWithDotnetSdk(f.source, { ...options, ...extra }) }); }
  finally { rmSync(f.root, { recursive: true, force: true }); }
}

for (const file of [...referenceFiles, 'CacheEngine.dll', 'CacheEngine.deps.json', 'CacheEngine.runtimeconfig.json',
  'Transitive.dll', 'tr/CacheEngine.resources.dll', 'engine-cache-manifest.json']) {
  test(`missing ${file} rebuilds completely in isolated cache`, () => withCache(({ compile, calls }) => {
    const first = compile();
    rmSync(join(dirname(first.executable), file));
    const repaired = compile();
    assert.notEqual(first.buildId, repaired.buildId);
    assert.equal(calls.filter(c => c === 'build').length, 2);
    assert.ok(existsSync(join(dirname(repaired.executable), file)));
    assert.equal(compile().buildId, repaired.buildId);
  }));
}
for (const corruption of ['empty', 'same-size']) {
  test(`${corruption} reference file rebuilds, even when the executable exists`, () => withCache(({ compile, calls }) => {
    const first = compile(), file = join(dirname(first.executable), referenceFiles[0]);
    const bytes = readFileSync(file);
    writeFileSync(file, corruption === 'empty' ? '' : Buffer.alloc(bytes.length, 97));
    assert.notEqual(compile().buildId, first.buildId);
    assert.equal(calls.filter(c => c === 'build').length, 2);
  }));
}

test('intact cache hashes all outputs and does not compile again', () => withCache(({ compile, calls }) => {
  const first = compile();
  const manifest = JSON.parse(readFileSync(join(dirname(first.executable), 'engine-cache-manifest.json')));
  assert.equal(Object.keys(manifest.files).length, 9);
  assert.equal(compile({ run: () => assert.fail('warm cache must not build') }).buildId, first.buildId);
  assert.equal(calls.filter(c => c === 'build').length, 1);
}));

test('incomplete rebuilt output never replaces the previous generation', () => withCache(({ compile, options }) => {
  const first = compile(), manifestPath = join(dirname(first.executable), 'engine-cache-manifest.json');
  const manifest = readFileSync(manifestPath);
  assert.throws(() => compile({ invalidBuildId: first.buildId, run: (...args) => {
    options.run(...args);
    if (args[1][0] === 'build') rmSync(join(args[2].cwd, 'bin/Release/net10.0', referenceFiles[0]));
  } }), error => error.code === SDK_BUILD_CODES.CACHE_CORRUPT);
  assert.deepEqual(readFileSync(manifestPath), manifest);
  assert.equal(compile().buildId, first.buildId);
  assert.equal(readdirSync(options.cacheBase).filter(file => !file.endsWith('.locks')).length, 1);
}));

test('bounded lock contention reports structural error without customer data', () => withCache(({ compile, options }) => {
  const first = compile();
  const lockRoot = dirname(first.executable) + '.locks';
  writeFileSync(join(lockRoot, '1.lock'), JSON.stringify({ pid: process.pid }));
  assert.throws(() => compile({ invalidBuildId: first.buildId, lockTimeoutMs: 10 }), error =>
    error.code === 'ENGINE_CACHE_CORRUPT' && error.message === 'ENGINE_CACHE_CORRUPT');
  assert.equal(existsSync(join(lockRoot, '1.lock')), true, 'another owner lock is never removed');
}));

for (const exception of ['FileNotFoundException', 'BadImageFormatException', 'FileLoadException']) {
  test(`${exception} triggers one automatic rebuild and retries the same request`, () => withCache(({ compile, calls }) => {
    const first = compile(); let runs = 0;
    const request = { input: 'request remains in memory' };
    const output = runDotnetSdkEngine(first, [], request, (_exe, _args, options) => {
      assert.equal(options, request);
      if (!runs++) { const error = new Error('private-customer-data'); error.stderr = `System.IO.${exception}: private-customer-data`; throw error; }
      return 'success';
    });
    assert.equal(output, 'success'); assert.equal(runs, 2);
    assert.equal(calls.filter(c => c === 'build').length, 2);
  }));
}

test('second loader failure stops with ENGINE_CACHE_CORRUPT and no raw diagnostics', () => withCache(({ compile, calls }) => {
  let runs = 0;
  assert.throws(() => runDotnetSdkEngine(compile(), [], {}, () => {
    runs++; const error = new Error('private'); error.stderr = 'BadImageFormatException: private'; throw error;
  }), error => error.code === 'ENGINE_CACHE_CORRUPT' && error.message === 'ENGINE_CACHE_CORRUPT' && !error.cause);
  assert.equal(runs, 2); assert.equal(calls.filter(c => c === 'build').length, 2);
  assert.match(formatConfMapError(new Error('ENGINE_CACHE_CORRUPT')), /^ENGINE_CACHE_CORRUPT:/u);
}));

test('ordinary execution failures do not rebuild', () => withCache(({ compile, calls }) => {
  const failure = new Error('analysis failure');
  assert.throws(() => runDotnetSdkEngine(compile(), [], {}, () => { throw failure; }), error => error === failure);
  assert.equal(calls.filter(c => c === 'build').length, 1);
}));

test('spawnSync result loader failure is recovered', () => withCache(({ compile, calls }) => {
  let runs = 0;
  const result = runDotnetSdkEngine(compile(), [], {}, () => ++runs === 1
    ? { status: 1, stderr: 'FileNotFoundException', stdout: '' } : { status: 0, stdout: 'ok' });
  assert.equal(result.stdout, 'ok'); assert.equal(calls.filter(c => c === 'build').length, 2);
}));

for (const state of ['cold', 'corrupt']) test(`concurrent processes repair ${state} cache with only one build`, async () => {
  const f = cacheFixture(), marker = join(f.root, 'builds.txt');
  const options = { toolchain: f.toolchain, cacheBase: join(f.root, 'cache'), temporaryRoot: f.root };
  if (state === 'corrupt') {
    const first = compileWithDotnetSdk(f.source, { ...options, run: fakeCacheBuild() });
    rmSync(join(dirname(first.executable), 'Microsoft.CodeAnalysis.dll'));
  }
  const backend = new URL('../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js', import.meta.url).href;
  const fixture = new URL('./fixtures/sdk-cache-fixture.mjs', import.meta.url).href;
  const script = `import {compileWithDotnetSdk} from ${JSON.stringify(backend)};
    import {fakeCacheBuild} from ${JSON.stringify(fixture)};
    const options = ${JSON.stringify(options)};
    options.run = fakeCacheBuild([], ${JSON.stringify(marker)});
    console.log(compileWithDotnetSdk(${JSON.stringify(f.source)}, options).buildId);`;
  try {
    const run = promisify(execFile);
    const [a,b] = await Promise.all([run(process.execPath, ['--input-type=module', '-e', script]), run(process.execPath, ['--input-type=module', '-e', script])]);
    assert.equal(a.stdout.trim(), b.stdout.trim());
    assert.equal(readFileSync(marker, 'utf8').trim(), 'build');
    assert.equal(readdirSync(options.cacheBase).filter(file => !file.endsWith('.locks')).length, 1);
    const hit = compileWithDotnetSdk(f.source, { ...options, run: () => assert.fail('must reuse concurrent result') });
    assert.equal(hit.buildId, a.stdout.trim());
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('async worker retries once and sanitizes a second loading failure', async () => {
  const f = cacheFixture(), calls = [];
  try {
    const tool = compileWithDotnetSdk(f.source, { toolchain: f.toolchain, run: fakeCacheBuild(calls), cacheBase: join(f.root, 'cache') });
    const worker = { exePath: tool.executable, stderrBuffer: 'BadImageFormatException: private', process: null,
      _start() { this.process = {}; this.stderrBuffer = ''; } };
    let runs = 0;
    const result = await runWithEngineCacheRecovery(worker, async () => {
      if (++runs === 1) throw new Error('engine exited');
      return 'ok';
    });
    assert.equal(result, 'ok'); assert.equal(runs, 2); assert.equal(calls.filter(c => c === 'build').length, 2);
    worker.stderrBuffer = 'FileNotFoundException: private';
    await assert.rejects(runWithEngineCacheRecovery(worker, async () => { throw new Error('private'); }),
      error => error.code === 'ENGINE_CACHE_CORRUPT' && error.message === 'ENGINE_CACHE_CORRUPT');
    assert.equal(calls.filter(c => c === 'build').length, 2);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// Real engine integration uses only per-test roots; customer applications are never built.
test('real SDK loader failure repairs a deleted Roslyn reference and replays input', () => {
  const f = cacheFixture();
  try {
    const source = new URL('../../packages/csharp-dotnet-adapter/src/ConfidenceDataSyntax.cs', import.meta.url);
    const tool = compileWithDotnetSdk(fileURLToPath(source), { cacheBase: join(f.root, 'real-cache'), temporaryRoot: f.root });
    const request = { input: JSON.stringify({ sources: [] }), encoding: 'utf8', windowsHide: true, timeout: 30000 };
    const expected = runDotnetSdkEngine(tool, [], request);
    rmSync(join(dirname(tool.executable), 'Microsoft.CodeAnalysis.dll'));
    const output = runDotnetSdkEngine(tool, [], request);
    assert.deepEqual(JSON.parse(output), JSON.parse(expected));
    const manifest = JSON.parse(readFileSync(join(dirname(tool.executable), 'engine-cache-manifest.json')));
    assert.notEqual(manifest.buildId, tool.buildId);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

for (const missing of ['Newtonsoft.Json.dll', 'executable']) test(`real worker repairs deleted ${missing} and completes ping`, async () => {
  const f = cacheFixture(); let worker;
  try {
    const executable = getEngineExecutablePath({ cacheBase: join(f.root, 'real-cache'), temporaryRoot: f.root });
    const manifestPath = join(dirname(executable), 'engine-cache-manifest.json');
    const first = JSON.parse(readFileSync(manifestPath)).buildId;
    rmSync(missing === 'executable' ? executable : join(dirname(executable), missing));
    worker = new CsharpEngineWorker(executable, { metadataDiscovery: 'none', startupTimeout: 15000 });
    assert.deepEqual(await worker.ping(), { pong: true });
    assert.notEqual(JSON.parse(readFileSync(manifestPath)).buildId, first);
  } finally {
    if (worker?.process && worker.process.exitCode === null) {
      const closed = new Promise(resolve => worker.process.once('close', resolve));
      worker.dispose(); await closed;
    } else worker?.dispose();
    rmSync(f.root, { recursive: true, force: true });
  }
});


test('real pilot worker repairs a deleted Newtonsoft reference and replays analysis', async () => {
  const f = cacheFixture(); let worker;
  try {
    const executable = getPilotEngineExecutablePath({ cacheBase: join(f.root, 'real-cache'), temporaryRoot: f.root });
    const manifestPath = join(dirname(executable), 'engine-cache-manifest.json');
    const first = JSON.parse(readFileSync(manifestPath)).buildId;
    rmSync(join(dirname(executable), 'Newtonsoft.Json.dll'));
    worker = new PilotCsharpEngineWorker(executable);
    const result = await worker.analyzePilotEvidence([]);
    assert.deepEqual(result.evidence, []);
    assert.notEqual(JSON.parse(readFileSync(manifestPath)).buildId, first);
  } finally {
    if (worker?.process && worker.process.exitCode === null) {
      const closed = new Promise(resolve => worker.process.once('close', resolve));
      worker.dispose(); await closed;
    } else worker?.dispose();
    rmSync(f.root, { recursive: true, force: true });
  }
});


test('an abruptly exited installer leaves no reusable partial engine and its lock is bypassed safely', async () => {
  const f = cacheFixture();
  const options = { toolchain: f.toolchain, cacheBase: join(f.root, 'cache'), temporaryRoot: f.root };
  const backend = new URL('../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js', import.meta.url).href;
  const script = `import {compileWithDotnetSdk} from ${JSON.stringify(backend)};
    compileWithDotnetSdk(${JSON.stringify(f.source)}, { ...${JSON.stringify(options)}, run: () => process.exit(23) });`;
  try {
    await assert.rejects(promisify(execFile)(process.execPath, ['--input-type=module', '-e', script]), error => error.code === 23);
    const lockRoot = join(options.cacheBase, readdirSync(options.cacheBase).find(f => f.endsWith('.locks')));
    const firstClaim = readFileSync(join(lockRoot, '0.lock'));
    const result = compileWithDotnetSdk(f.source, { ...options, run: fakeCacheBuild(), lockTimeoutMs: 1000 });
    assert.ok(existsSync(result.executable));
    assert.deepEqual(readFileSync(join(lockRoot, '0.lock')), firstClaim, 'dead owner slot is never mutated');
    assert.equal(existsSync(join(lockRoot, '1.done')), true, 'successor owns and releases a distinct slot');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
