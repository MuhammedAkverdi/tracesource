import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk, locateDotnetSdk, SDK_BUILD_CODES } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { getEngineExecutablePath } from '../../packages/csharp-dotnet-adapter/src/compiler.js';
import { getPilotEngineExecutablePath } from '../../packages/multi-repo-workspace/pilot-csharp/compiler.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = join(root, 'packages', 'csharp-dotnet-adapter', 'engine', 'TraceCSharpEngine.cs');
const pilotSource = join(root, 'packages', 'multi-repo-workspace', 'pilot-csharp', 'PilotHttpConsumerEngine.cs');
const hash = value => createHash('sha256').update(value).digest('hex');

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'trace sdk fixture with spaces-'));
  const sdkRoot = join(dir, 'dotnet', 'sdk');
  const sdkDir = join(sdkRoot, '10.0.302');
  const roslyn = join(sdkDir, 'arbitrary-layout', 'compiler');
  const pack = join(dir, 'dotnet', 'packs', 'Microsoft.NETCore.App.Ref', '10.0.0', 'ref', 'net10.0');
  mkdirSync(roslyn, { recursive: true });
  mkdirSync(pack, { recursive: true });
  for (const name of ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll']) {
    writeFileSync(join(roslyn, name), name);
  }
  writeFileSync(join(sdkDir, 'Newtonsoft.Json.dll'), 'json');
  const toolchain = locateDotnetSdk({ run: (_command, args) => args[0] === '--list-sdks'
    ? `10.0.302 [${sdkRoot}]\n` : `Microsoft.NETCore.App 10.0.0 [${join(dir, 'dotnet', 'shared', 'Microsoft.NETCore.App')}]\n` });
  return { dir, toolchain };
}

function fakeBuild(calls, sourcePath, bundled = false) {
  return (_command, args, options) => {
    calls.push({ args, cwd: options.cwd, timeout: options.timeout });
    const name = sourcePath.endsWith('PilotHttpConsumerEngine.cs') ? 'PilotHttpConsumerEngine' : 'TraceCSharpEngine';
    const project = readFileSync(join(options.cwd, `${name}.csproj`), 'utf8');
    const copied = readFileSync(join(options.cwd, `${name}.cs`));
    const expected = bundled ? Buffer.concat([readFileSync(sourcePath), readFileSync(join(dirname(sourcePath), 'SdkRegexGeneration.cs'))]) : readFileSync(sourcePath);
    assert.equal(hash(copied), hash(expected), 'exact TRACE engine and authorized helper bytes are compiled');
    assert.match(project, /<Deterministic>true<\/Deterministic>/u);
    assert.match(project, /<DebugType>none<\/DebugType>/u);
    assert.match(project, /Microsoft\.CodeAnalysis\.CSharp/u);
    assert.match(project, /Newtonsoft\.Json/u);
    assert.doesNotMatch(project, /PackageReference/u);
    if (args[0] === 'restore') {
      assert.match(readFileSync(join(options.cwd, 'NuGet.Config'), 'utf8'), /<packageSources><clear\s*\/><\/packageSources>/u);
      assert.equal(options.env.DOTNET_CLI_TELEMETRY_OPTOUT, '1');
      return '';
    }
    assert.deepEqual(args.slice(0, 2), ['build', join(options.cwd, `${name}.csproj`)]);
    assert.ok(args.includes('--no-restore'));
    const output = join(options.cwd, 'bin', 'Release', 'net10.0');
    mkdirSync(output, { recursive: true });
    for (const suffix of [process.platform === 'win32' ? '.exe' : '', '.dll']) {
      writeFileSync(join(output, `${name}${suffix}`), suffix || 'apphost');
    }
    const references = ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll', 'Newtonsoft.Json.dll'];
    for (const file of references) writeFileSync(join(output, file), file);
    writeFileSync(join(output, `${name}.deps.json`), JSON.stringify({ targets: { net10: {
      [name]: { runtime: Object.fromEntries([`${name}.dll`, ...references].map(file => [file, {}])) }
    } } }));
    writeFileSync(join(output, `${name}.runtimeconfig.json`), JSON.stringify({runtimeOptions:{tfm:'net10.0'}}));
    return '';
  };
}

test('SDK discovery distinguishes missing dotnet, missing SDK, and a real SDK layout without csc.exe', () => {
  assert.throws(() => locateDotnetSdk({ run: () => { const error = new Error(); error.code = 'ENOENT'; throw error; } }),
    error => error.code === SDK_BUILD_CODES.DOTNET_NOT_FOUND);
  assert.throws(() => locateDotnetSdk({ run: () => '' }), error => error.code === SDK_BUILD_CODES.SDK_NOT_FOUND);
  const { dir, toolchain } = fixture();
  try {
    assert.equal(toolchain.sdkVersion, '10.0.302');
    assert.equal(toolchain.targetFramework, 'net10.0');
    assert.equal(toolchain.backend, 'DOTNET_SDK');
    assert.equal(toolchain.cscExe, undefined);
    rmSync(toolchain.newtonsoftJson);
    assert.throws(() => locateDotnetSdk({ run: (_command, args) => args[0] === '--list-sdks'
      ? `10.0.302 [${join(dir, 'dotnet', 'sdk')}]\n` :
        `Microsoft.NETCore.App 10.0.0 [${join(dir, 'dotnet', 'shared', 'Microsoft.NETCore.App')}]\n` }),
    error => error.code === SDK_BUILD_CODES.BUILD_UNAVAILABLE);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cache-only verification fails before native restore/build on a cache miss', () => {
  const { dir, toolchain } = fixture();
  const previous = process.env.TRACE_CSHARP_CACHE_ONLY;
  process.env.TRACE_CSHARP_CACHE_ONLY = '1';
  try {
    assert.throws(() => compileWithDotnetSdk(source, { toolchain, cacheBase: join(dir, 'absent cache'), temporaryRoot: dir }),
      error => error.code === SDK_BUILD_CODES.BUILD_UNAVAILABLE);
    assert.equal(existsSync(join(dir, 'absent cache')), false);
  } finally {
    if (previous === undefined) delete process.env.TRACE_CSHARP_CACHE_ONLY;
    else process.env.TRACE_CSHARP_CACHE_ONLY = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('both real TRACE engines use one offline SDK backend; paths with spaces and source isolation', () => {
  const { dir, toolchain } = fixture();
  const repo = join(dir, 'customer repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo], { windowsHide: true });
  writeFileSync(join(repo, 'customer.cs'), 'class Customer {}');
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'TraceTest'], { windowsHide: true });
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'trace@test.local'], { windowsHide: true });
  execFileSync('git', ['-C', repo, 'add', 'customer.cs'], { windowsHide: true });
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'fixture'], { windowsHide: true });
  const before = {
    file: hash(readFileSync(join(repo, 'customer.cs'))),
    head: execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }),
    refs: execFileSync('git', ['-C', repo, 'show-ref', '--head'], { encoding: 'utf8' }),
    index: existsSync(join(repo, '.git', 'index')) ? hash(readFileSync(join(repo, '.git', 'index'))) : null,
    status: execFileSync('git', ['-C', repo, 'status', '--porcelain=v1'], { encoding: 'utf8' })
  };
  const calls = [];
  try {
    for (const [engine, input] of [[getEngineExecutablePath, source], [getPilotEngineExecutablePath, pilotSource]]) {
      const output = engine({ toolchain, run: fakeBuild(calls, input, input === source), cacheBase: join(dir, 'engine cache') });
      assert.ok(existsSync(output));
      assert.ok(output.startsWith(dir));
      assert.ok(!output.startsWith(repo));
    }
    assert.equal(calls.filter(call => call.args[0] === 'restore').length, 2);
    assert.equal(calls.filter(call => call.args[0] === 'build').length, 2);
    assert.equal(hash(readFileSync(join(repo, 'customer.cs'))), before.file);
    assert.equal(execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), before.head);
    assert.equal(execFileSync('git', ['-C', repo, 'show-ref', '--head'], { encoding: 'utf8' }), before.refs);
    assert.equal(existsSync(join(repo, '.git', 'index')) ? hash(readFileSync(join(repo, '.git', 'index'))) : null, before.index);
    assert.equal(execFileSync('git', ['-C', repo, 'status', '--porcelain=v1'], { encoding: 'utf8' }), before.status);
    assert.equal(existsSync(join(repo, 'obj')), false);
    assert.equal(existsSync(join(repo, 'bin')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SDK build failure, timeout, and temp creation failure stop with structural codes only', () => {
  const { dir, toolchain } = fixture();
  try {
    const fail = code => () => { const error = new Error('private host path'); error.code = code; throw error; };
    assert.throws(() => compileWithDotnetSdk(source, { toolchain, run: fail('EFAIL'), cacheBase: join(dir, 'failure') }),
      error => error.code === SDK_BUILD_CODES.BUILD_UNAVAILABLE && !error.message.includes('private'));
    assert.throws(() => compileWithDotnetSdk(source, { toolchain, run: fail('ETIMEDOUT'), cacheBase: join(dir, 'timeout') }),
      error => error.code === SDK_BUILD_CODES.BUILD_TIMEOUT);
    assert.throws(() => compileWithDotnetSdk(source, { toolchain, run: () => assert.fail('temp failure must precede execution'), temporaryRoot: join(dir, 'missing', 'parent') }),
      error => error.code === SDK_BUILD_CODES.TEMP_UNAVAILABLE);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

let realSdk;
try { realSdk = locateDotnetSdk(); } catch {}
test('real SDK integration: compile and run the actual TRACE engine', {
  skip: realSdk ? false : 'NOT_RUN_LOCALLY: no usable .NET SDK'
}, () => {
  const exe = getEngineExecutablePath();
  const output = execFileSync(exe, [], {
    input: '{"id":1,"action":"ping"}\n', encoding: 'utf8', timeout: 15000, windowsHide: true
  });
  assert.match(output, /^READY\r?\n/u);
  assert.match(output, /"pong":true/u);
  assert.ok(existsSync(getPilotEngineExecutablePath()));
});
