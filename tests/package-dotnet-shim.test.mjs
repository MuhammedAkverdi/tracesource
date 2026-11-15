import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as source from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';

test('offline shim preserves all exports and execution options; missing/corrupt tools fail without repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-package-shim-'));
  try {
    const backend = join(root, 'packages/csharp-dotnet-adapter/src'); mkdirSync(backend, { recursive: true });
    const tools = join(root, 'runtime/tools/TestEngine'); mkdirSync(tools, { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    copyFileSync(fileURLToPath(new URL('../scripts/package-dotnet-sdk-backend.js', import.meta.url)), join(backend, 'dotnet-sdk-backend.js'));
    copyFileSync(fileURLToPath(new URL('../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js', import.meta.url)), join(backend, 'dotnet-sdk-source.js'));
    writeFileSync(join(root, 'runtime/toolchain.json'), JSON.stringify({ tools: ['TestEngine'], toolchain: { targetFramework: 'net9.0' } }));
    const executable = join(tools, 'TestEngine.exe'); copyFileSync(process.execPath, executable);
    const files = {};
    for (const file of ['TestEngine.exe', 'TestEngine.dll', 'TestEngine.deps.json', 'TestEngine.runtimeconfig.json']) {
      if (!file.endsWith('.exe')) writeFileSync(join(tools, file), 'fixture');
      const bytes = readFileSync(join(tools, file));
      files[file] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    writeFileSync(join(tools, 'engine-cache-manifest.json'), JSON.stringify({ version: 1, files }));
    const shim = await import(pathToFileURL(join(backend, 'dotnet-sdk-backend.js')));
    assert.deepEqual(Object.keys(shim).sort(), Object.keys(source).sort());
    assert.equal(shim.compileWithDotnetSdk('TestEngine.cs').executable, executable);
    assert.equal(shim.compileWithDotnetSdk('Other.cs', { assemblyName: 'TestEngine' }).executable, executable);
    assert.equal(shim.runCachedEngineSync(executable, ['-e', 'process.stdout.write(process.env.SHIM_INPUT)'],
      { encoding: 'utf8', env: { ...process.env, SHIM_INPUT: 'ok' }, windowsHide: true }), 'ok');
    let calls = 0;
    const args = ['arg'], options = { input: 'value' };
    const execute = (exe, argv, opts) => { calls++; assert.equal(exe, executable); assert.equal(argv, args); assert.equal(opts, options); return { status: 0, stdout: 'ok' }; };
    assert.equal(shim.runDotnetSdkEngine({ executable }, args, options, execute).stdout, 'ok');
    assert.equal(calls, 1);
    const corrupt = error => error.code === 'ENGINE_CACHE_CORRUPT' && error.message === 'ENGINE_CACHE_CORRUPT';
    assert.throws(() => shim.repairDotnetSdkEngine(executable), corrupt);
    assert.throws(() => shim.compileWithDotnetSdk('Unknown.cs'), /CONF_MAP_PACKAGE_TOOL_UNKNOWN/);
    const applicationError = new Error('application failure');
    assert.throws(() => shim.runDotnetSdkEngine({ executable }, [], {}, () => { throw applicationError; }), error => error === applicationError);
    assert.throws(() => shim.runDotnetSdkEngine({ executable }, [], {}, () => ({ status: 1, error: { code: 'ENOENT' } })), corrupt);
    assert.throws(() => shim.runDotnetSdkEngine({ executable }, [], {}, () => { throw Object.assign(new Error(), { code: 'ENOEXEC' }); }), corrupt);
    assert.equal(await shim.runWithEngineCacheRecovery({ exePath: executable }, async () => 'ok'), 'ok');
    await assert.rejects(shim.runWithEngineCacheRecovery({ exePath: executable, stderrBuffer: 'BadImageFormatException' }, async () => { throw Error('load'); }), corrupt);
    await assert.rejects(shim.runWithEngineCacheRecovery({ exePath: executable }, async () => { throw applicationError; }), error => error === applicationError);
    writeFileSync(join(tools, 'TestEngine.dll'), 'corrupt');
    assert.throws(() => shim.compileWithDotnetSdk('TestEngine.cs'), corrupt);
    assert.throws(() => shim.runCachedEngineSync(executable, []), corrupt);
    rmSync(executable);
    assert.throws(() => shim.runCachedEngineSync(executable, []), corrupt);
    await assert.rejects(shim.runWithEngineCacheRecovery({ exePath: executable }, async () => assert.fail('must not execute')), corrupt);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
