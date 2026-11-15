import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const SDK_BUILD_CODES = Object.freeze({
  DOTNET_NOT_FOUND: 'PILOT_DOTNET_NOT_FOUND',
  SDK_NOT_FOUND: 'PILOT_DOTNET_SDK_NOT_FOUND',
  BUILD_UNAVAILABLE: 'PILOT_CSHARP_BUILD_UNAVAILABLE',
  BUILD_TIMEOUT: 'PILOT_CSHARP_BUILD_TIMEOUT',
  TEMP_UNAVAILABLE: 'PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE',
  CACHE_CORRUPT: 'ENGINE_CACHE_CORRUPT'
});

export class DotnetSdkBuildError extends Error {
  constructor(code) {
    super(code);
    this.name = 'DotnetSdkBuildError';
    this.code = code;
  }
}

const nativeRun = (command, args, options) => execFileSync(command, args, {
  ...options, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024
});
const sha256 = value => createHash('sha256').update(value).digest('hex');
const xml = value => String(value).replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

function filesNamed(root, name, limit = 64) {
  const found = [];
  const pending = [root];
  while (pending.length && found.length < limit) {
    const current = pending.pop();
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && entry.name === name) found.push(path);
    }
  }
  return found.sort((a, b) => a.length - b.length || a.localeCompare(b, 'en'));
}

function sdkVersionCompare(a, b) {
  const av = a.version.split(/[.-]/u).map(Number);
  const bv = b.version.split(/[.-]/u).map(Number);
  for (let i = 0; i < 3; i++) if ((av[i] || 0) !== (bv[i] || 0)) return (bv[i] || 0) - (av[i] || 0);
  return a.version.localeCompare(b.version, 'en');
}

// SemVer 2.0 precedence: numeric MAJOR.MINOR.PATCH, a release outranks its
// prereleases, prerelease identifiers compare numerically when numeric and
// ordinally otherwise. Anything else is not a pack version.
export function parsePackVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u.exec(String(value));
  return match ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [] } : null;
}

export function comparePackVersions(left, right) {
  const a = parsePackVersion(left);
  const b = parsePackVersion(right);
  for (const key of ['major', 'minor', 'patch']) if (a[key] !== b[key]) return a[key] - b[key];
  if (!a.prerelease.length || !b.prerelease.length) return b.prerelease.length - a.prerelease.length;
  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i++) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    const xNumeric = /^\d+$/u.test(x);
    const yNumeric = /^\d+$/u.test(y);
    if (xNumeric && yNumeric && Number(x) !== Number(y)) return Number(x) - Number(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    if (!xNumeric && x !== y) return x < y ? -1 : 1;
  }
  return a.prerelease.length - b.prerelease.length;
}

function packVersions(packRoot) {
  try {
    return readdirSync(packRoot, { withFileTypes: true })
      .filter(item => item.isDirectory() && parsePackVersion(item.name)).map(item => item.name);
  } catch { return []; }
}

// BANK HOTFIX-012: the ASP.NET Core compile-time universe must match the selected
// .NET reference pack. Only Microsoft.AspNetCore.App.Ref under the same dotnet root
// with the same MAJOR.MINOR and the same ref/<tfm> folder is eligible. The exact
// .NET reference pack version wins; otherwise the semantically highest eligible
// version. Shared-runtime (implementation) assemblies are never eligible.
// A caller may supply a manifest-verified bundled pack directory explicitly;
// the host/toolchain discovery path continues to use installed packs only.
export function selectAspNetCoreReferencePack(dotnetRoot, netCorePackVersion, targetFramework, packRoot = join(dotnetRoot, 'packs', 'Microsoft.AspNetCore.App.Ref')) {
  const netCore = parsePackVersion(netCorePackVersion);
  if (!netCore) return null;
  const eligible = packVersions(packRoot).filter(version => {
    const parsed = parsePackVersion(version);
    return parsed.major === netCore.major && parsed.minor === netCore.minor &&
      existsSync(join(packRoot, version, 'ref', targetFramework, 'Microsoft.AspNetCore.Mvc.Core.dll'));
  }).sort((a, b) => comparePackVersions(b, a));
  if (!eligible.length) return null;
  const version = eligible.includes(netCorePackVersion) ? netCorePackVersion : eligible[0];
  return { version, dir: join(packRoot, version, 'ref', targetFramework) };
}

let cachedDefaultToolchain = null;

// The SDK location comes from dotnet itself. No Visual Studio or fixed csc path is authoritative.
export function locateDotnetSdk(options = {}) {
  const isDefault = !options.run && !options.command;
  const envKey = `${process.env.DOTNET_ROOT || ''}:${process.env.DOTNET_ROOT_X64 || ''}:${process.env.PATH || ''}`;
  if (isDefault && cachedDefaultToolchain?.envKey === envKey) {
    const tc = cachedDefaultToolchain.toolchain;
    if (existsSync(tc.codeAnalysis) && existsSync(tc.codeAnalysisCsharp) && existsSync(tc.newtonsoftJson) && existsSync(tc.facadeDir)) {
      return tc;
    }
  }
  const run = options.run || nativeRun;
  const command = options.command || 'dotnet';
  const base = { cwd: tmpdir(), timeout: 10000, env: {
    ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1'
  } };
  let listing;
  try { listing = String(run(command, ['--list-sdks'], base)); }
  catch (error) {
    throw new DotnetSdkBuildError(error.code === 'ENOENT' ? SDK_BUILD_CODES.DOTNET_NOT_FOUND : SDK_BUILD_CODES.SDK_NOT_FOUND);
  }
  const sdks = [...listing.matchAll(/^\s*(\d+\.\d+\.\d+(?:-[\w.]+)?)\s+\[([^\]\r\n]+)\]\s*$/gmu)]
    .map(match => ({ version: match[1], root: match[2] })).sort(sdkVersionCompare);
  if (!sdks.length) throw new DotnetSdkBuildError(SDK_BUILD_CODES.SDK_NOT_FOUND);

  let runtimes;
  try { runtimes = String(run(command, ['--list-runtimes'], base)); }
  catch { throw new DotnetSdkBuildError(SDK_BUILD_CODES.SDK_NOT_FOUND); }
  const runtimeMajors = new Set([...runtimes.matchAll(/^Microsoft\.NETCore\.App\s+(\d+)\.\d+\.\d+\s+\[[^\]\r\n]+\]/gmu)]
    .map(match => Number(match[1])));

  let foundCompatiblePack = false;
  for (const sdk of sdks) {
    const sdkDir = join(sdk.root, sdk.version);
    const dotnetRoot = dirname(sdk.root);
    const packRoot = join(dotnetRoot, 'packs', 'Microsoft.NETCore.App.Ref');
    // Pack versions are ordered semantically, never by filesystem enumeration.
    const candidates = packVersions(packRoot).map(version => ({ version, major: parsePackVersion(version).major }))
      .filter(pack => pack.major >= 8 && pack.major <= Number(sdk.version.split('.')[0]) && runtimeMajors.has(pack.major) &&
        existsSync(join(packRoot, pack.version, 'ref', `net${pack.major}.0`)))
      .sort((a, b) => b.major - a.major || comparePackVersions(b.version, a.version));
    if (!candidates.length) continue;
    foundCompatiblePack = true;
    const roslyn = filesNamed(sdkDir, 'Microsoft.CodeAnalysis.CSharp.dll')
      .map(path => dirname(path)).find(path => existsSync(join(path, 'Microsoft.CodeAnalysis.dll')));
    const json = filesNamed(sdkDir, 'Newtonsoft.Json.dll')[0];
    if (!roslyn || !json) continue;
    const targetFramework = `net${candidates[0].major}.0`;
    const aspNetCore = selectAspNetCoreReferencePack(dotnetRoot, candidates[0].version, targetFramework);
    const resolvedToolchain = {
      command, sdkVersion: sdk.version, targetFramework,
      referencePackVersion: candidates[0].version,
      aspNetCoreReferencePackVersion: aspNetCore ? aspNetCore.version : null,
      aspNetCoreReferenceDir: aspNetCore ? aspNetCore.dir : null,
      roslynDir: roslyn,
      facadeDir: join(packRoot, candidates[0].version, 'ref', targetFramework),
      codeAnalysis: join(roslyn, 'Microsoft.CodeAnalysis.dll'),
      codeAnalysisCsharp: join(roslyn, 'Microsoft.CodeAnalysis.CSharp.dll'),
      newtonsoftJson: json, backend: 'DOTNET_SDK'
    };
    if (isDefault) cachedDefaultToolchain = { envKey, toolchain: resolvedToolchain };
    return resolvedToolchain;
  }
  throw new DotnetSdkBuildError(foundCompatiblePack ? SDK_BUILD_CODES.BUILD_UNAVAILABLE : SDK_BUILD_CODES.SDK_NOT_FOUND);
}

function projectText(assemblyName, toolchain) {
  return `<Project Sdk="Microsoft.NET.Sdk">\n` +
    `  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>${xml(toolchain.targetFramework)}</TargetFramework>` +
    `<AssemblyName>${xml(assemblyName)}</AssemblyName><EnableDefaultCompileItems>false</EnableDefaultCompileItems>` +
    `<Nullable>disable</Nullable><Deterministic>true</Deterministic><ContinuousIntegrationBuild>true</ContinuousIntegrationBuild>` +
    `<DebugType>none</DebugType><DebugSymbols>false</DebugSymbols><UseAppHost>true</UseAppHost>` +
    `<GenerateAssemblyInfo>false</GenerateAssemblyInfo><NuGetAudit>false</NuGetAudit></PropertyGroup>\n` +
    `  <ItemGroup><Compile Include="${xml(assemblyName)}.cs" />\n` +
    `    <Reference Include="Microsoft.CodeAnalysis"><HintPath>${xml(toolchain.codeAnalysis)}</HintPath><Private>true</Private></Reference>\n` +
    `    <Reference Include="Microsoft.CodeAnalysis.CSharp"><HintPath>${xml(toolchain.codeAnalysisCsharp)}</HintPath><Private>true</Private></Reference>\n` +
    `    <Reference Include="Newtonsoft.Json"><HintPath>${xml(toolchain.newtonsoftJson)}</HintPath><Private>true</Private></Reference>\n` +
    `  </ItemGroup>\n</Project>\n`;
}

const manifestName = 'engine-cache-manifest.json';
const engines = new Map();
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const cacheError = () => new DotnetSdkBuildError(SDK_BUILD_CODES.CACHE_CORRUPT);
const safeAsset = value => typeof value === 'string' && value.length > 0 &&
  !value.includes('\\') && !value.includes(':') && !value.startsWith('/') &&
  value.split('/').every(part => part && part !== '.' && part !== '..');

function inventory(root, prefix = '') {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = prefix + entry.name;
    if (entry.isDirectory()) return inventory(join(root, entry.name), path + '/');
    if (!entry.isFile() || !safeAsset(path)) throw cacheError();
    return path === manifestName ? [] : [path];
  }).sort();
}

function requiredAssets(root, name, exeName) {
  const required = [exeName, `${name}.dll`, `${name}.deps.json`, `${name}.runtimeconfig.json`,
    'Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll', 'Newtonsoft.Json.dll'];
  const deps = JSON.parse(readFileSync(join(root, `${name}.deps.json`), 'utf8'));
  const config = JSON.parse(readFileSync(join(root, `${name}.runtimeconfig.json`), 'utf8'));
  if (!deps.targets || !Object.keys(deps.targets).length || !config.runtimeOptions?.tfm) throw cacheError();
  for (const target of Object.values(deps.targets)) for (const library of Object.values(target)) {
    for (const kind of ['runtime', 'native', 'resources', 'runtimeTargets']) {
      for (const asset of Object.keys(library[kind] || {})) {
        if (!safeAsset(asset)) throw cacheError();
        required.push(asset);
      }
    }
  }
  return [...new Set(required)];
}

function complete(root, name, exeName, digest) {
  try {
    const manifest = JSON.parse(readFileSync(join(root, manifestName), 'utf8'));
    if (manifest.version !== 1 || manifest.digest !== digest || typeof manifest.buildId !== 'string') return null;
    const files = inventory(root);
    if (JSON.stringify(files) !== JSON.stringify(Object.keys(manifest.files).sort())) return null;
    if (requiredAssets(root, name, exeName).some(file => !files.includes(file))) return null;
    for (const file of files) {
      const path = join(root, file), recorded = manifest.files[file], stat = lstatSync(path);
      if (!stat.isFile() || stat.size <= 0 || stat.size !== recorded.size ||
          sha256(readFileSync(path)) !== recorded.sha256) return null;
    }
    return manifest;
  } catch { return null; }
}

function invalidRegisteredCache(executable) {
  const saved = engines.get(resolve(executable));
  return saved && !complete(dirname(executable), saved.name, basename(executable), saved.digest);
}

export function isEngineLoadFailure(error) {
  return ['ENOENT', 'ENOEXEC', 'ELIBBAD'].includes(error?.code) ||
    /(?:FileNotFoundException|FileLoadException|BadImageFormatException|Could not load file or assembly|Error loading shared library|Failed to load.*(?:dll|hostpolicy|hostfxr)|assembly specified in the application dependencies manifest.*was not found)/isu
      .test(String(error?.stderr || '') + String(error?.message || ''));
}

// All synchronous SDK engine consumers share exactly one bounded repair attempt.
// Raw loader diagnostics stay in memory; the terminal error contains only a code.
export function runDotnetSdkEngine(tool, args = [], options = {}, execute = execFileSync) {
  let current = tool;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = execute(current.executable, args, options);
      if (result && typeof result === 'object' && 'status' in result && result.status !== 0 &&
          isEngineLoadFailure(result.error || result)) throw result.error || result;
      return result;
    } catch (error) {
      if (!isEngineLoadFailure(error) && !invalidRegisteredCache(current.executable)) throw error;
      if (attempt) throw cacheError();
      try { current = repairDotnetSdkEngine(current.executable); }
      catch { throw cacheError(); }
    }
  }
}

export function repairDotnetSdkEngine(executable) {
  const saved = engines.get(resolve(executable));
  if (!saved) throw cacheError();
  return compileWithDotnetSdk(saved.sourcePath, { ...saved.options, invalidBuildId: saved.buildId });
}

export function runCachedEngineSync(executable, args, options) {
  return runDotnetSdkEngine({ executable }, args, options);
}

export async function runWithEngineCacheRecovery(worker, operation) {
  if (worker._cacheTerminalError) throw worker._cacheTerminalError;
  if (worker._cacheRepairPromise) await worker._cacheRepairPromise;
  const failedProcess = worker.process;
  try { return await operation(); }
  catch (error) {
    // Wait for stderr to drain before classifying a process/transport failure.
    if (failedProcess && failedProcess.exitCode !== null && failedProcess.stderr &&
        !failedProcess.stderr.readableEnded && !failedProcess.stderr.destroyed) {
      await new Promise(resolve => failedProcess.once('close', resolve));
    }
    const failure = { code: worker.spawnError?.code || error.cause?.code || error.code,
      message: error.message, stderr: worker.stderrBuffer };
    if ((!isEngineLoadFailure(failure) && !invalidRegisteredCache(worker.exePath)) || worker.isDisposed) throw error;
    if (worker._cacheRepairAttempted && worker.process === failedProcess) {
      worker._cacheTerminalError = cacheError();
      throw worker._cacheTerminalError;
    }
    if (!worker._cacheRepairPromise && worker.process === failedProcess) {
      worker._cacheRepairAttempted = true;
      worker._cacheRepairPromise = Promise.resolve().then(async () => {
        if (failedProcess && failedProcess.exitCode === null && !failedProcess.killed) {
          await new Promise(resolve => { failedProcess.once('close', resolve); failedProcess.kill(); });
        }
        try {
          worker.exePath = repairDotnetSdkEngine(worker.exePath).executable;
          worker._start();
        } catch {
          worker._cacheTerminalError = cacheError();
          throw worker._cacheTerminalError;
        }
      });
    }
    try { await worker._cacheRepairPromise; }
    finally { worker._cacheRepairPromise = null; }
    return runWithEngineCacheRecovery(worker, operation);
  }
}

// Claims form an append-only sequence. A dead owner's slot is never deleted or
// reused, so two stale-lock observers cannot accidentally remove a new lock.
// Hard-linking a fully written claim publishes the owner record atomically.
function acquireCacheLock(root, timeoutMs) {
  mkdirSync(root, { recursive: true });
  const claim = join(root, `${process.pid}-${randomUUID()}.claim`);
  const deadline = Date.now() + timeoutMs;
  writeFileSync(claim, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
  try {
    let slot = 0;
    while (true) {
      const path = join(root, `${slot}.lock`), done = join(root, `${slot}.done`);
      if (existsSync(done)) { slot++; continue; }
      let owner;
      try { owner = JSON.parse(readFileSync(path, 'utf8')); }
      catch (error) {
        if (error.code !== 'ENOENT') throw cacheError();
        try {
          linkSync(claim, path);
          return () => {
            try { writeFileSync(done, '', { flag: 'wx' }); }
            catch { throw cacheError(); }
          };
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          continue;
        }
      }
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw cacheError();
      let alive = true;
      try { process.kill(owner.pid, 0); }
      catch (error) { if (error.code === 'ESRCH') alive = false; else if (error.code !== 'EPERM') throw cacheError(); }
      if (!alive) { slot++; continue; }
      if (Date.now() >= deadline) throw cacheError();
      pause(25);
    }
  } finally { try { rmSync(claim, { force: true }); } catch {} }
}

const toolchainDigestCache = new Map();
function getToolchainDigestBytes(toolchain) {
  const key = `${toolchain.sdkVersion}|${toolchain.targetFramework}|${toolchain.referencePackVersion}|${toolchain.codeAnalysis}|${toolchain.codeAnalysisCsharp}|${toolchain.newtonsoftJson}`;
  try {
    const s1 = lstatSync(toolchain.codeAnalysis);
    const s2 = lstatSync(toolchain.codeAnalysisCsharp);
    const s3 = lstatSync(toolchain.newtonsoftJson);
    const stamp = `${s1.size}:${s1.mtimeMs}|${s2.size}:${s2.mtimeMs}|${s3.size}:${s3.mtimeMs}`;
    const hit = toolchainDigestCache.get(key);
    if (hit && hit.stamp === stamp) return hit.bytes;
    const bytes = Buffer.concat([
      Buffer.from(toolchain.sdkVersion + toolchain.targetFramework + toolchain.referencePackVersion),
      readFileSync(toolchain.codeAnalysis), readFileSync(toolchain.codeAnalysisCsharp), readFileSync(toolchain.newtonsoftJson)
    ]);
    toolchainDigestCache.set(key, { stamp, bytes });
    return bytes;
  } catch {
    return Buffer.concat([
      Buffer.from(toolchain.sdkVersion + toolchain.targetFramework + toolchain.referencePackVersion),
      readFileSync(toolchain.codeAnalysis), readFileSync(toolchain.codeAnalysisCsharp), readFileSync(toolchain.newtonsoftJson)
    ]);
  }
}

export function compileWithDotnetSdk(sourcePath, options = {}) {
  const run = options.run || nativeRun;
  const toolchain = options.toolchain || locateDotnetSdk({ run, command: options.command });
  const name = options.assemblyName || basename(sourcePath, '.cs');
  const additionalSources = options.additionalSources || [];
  if (!/^[A-Za-z][A-Za-z0-9]*$/u.test(name) || !existsSync(sourcePath)) {
    throw new DotnetSdkBuildError(SDK_BUILD_CODES.BUILD_UNAVAILABLE);
  }
  const sourceBytes = Buffer.concat([readFileSync(sourcePath), ...additionalSources.map(path => readFileSync(path))]);
  const digest = sha256(Buffer.concat([
    sourceBytes, getToolchainDigestBytes(toolchain)
  ])).slice(0, 20);
  const cacheBase = resolve(options.cacheBase || process.env.TRACE_CSHARP_CACHE_BASE || join(tmpdir(), 'trace-csharp-sdk-engines'));
  const destination = join(cacheBase, `${name}-${digest}`);
  const exeName = `${name}${process.platform === 'win32' ? '.exe' : ''}`;
  const executable = join(destination, exeName);
  const result = manifest => {
    engines.set(resolve(executable), { sourcePath, name, digest,
      options: { ...options, toolchain, cacheBase }, buildId: manifest.buildId });
    return { executable, toolchain, cacheDigest: digest, buildId: manifest.buildId };
  };
  const reusable = manifest => manifest && manifest.buildId !== options.invalidBuildId;
  let manifest = complete(destination, name, exeName, digest);
  if (reusable(manifest)) return result(manifest);
  if (process.env.TRACE_CSHARP_CACHE_ONLY === '1' && !options.run) {
    throw new DotnetSdkBuildError(SDK_BUILD_CODES.BUILD_UNAVAILABLE);
  }

  let scratch, pending, retired, lock;
  const lockRoot = destination + '.locks';
  try {
    mkdirSync(cacheBase, { recursive: true });
    lock = acquireCacheLock(lockRoot, options.lockTimeoutMs ?? 300000);
    // Recheck after locking: another process may have repaired this generation.
    manifest = complete(destination, name, exeName, digest);
    if (reusable(manifest)) {
      lock();
      lock = undefined;
      return result(manifest);
    }
    scratch = mkdtempSync(join(options.temporaryRoot || tmpdir(), 'trace-csharp-build-'));
    writeFileSync(join(scratch, `${name}.cs`), sourceBytes);
    writeFileSync(join(scratch, `${name}.csproj`), projectText(name, toolchain));
    writeFileSync(join(scratch, 'global.json'), `${JSON.stringify({ sdk: { version: toolchain.sdkVersion, rollForward: 'disable' } })}\n`);
    writeFileSync(join(scratch, 'NuGet.Config'), '<configuration><packageSources><clear /></packageSources></configuration>\n');
  } catch (error) {
    if (lock) lock();
    if (scratch) try { rmSync(scratch, { recursive: true, force: true }); } catch {}
    if (error instanceof DotnetSdkBuildError) throw error;
    throw new DotnetSdkBuildError(SDK_BUILD_CODES.TEMP_UNAVAILABLE);
  }

  try {
    const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
      DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1', DOTNET_NOLOGO: '1', NUGET_PACKAGES: join(scratch, 'packages') };
    const common = { cwd: scratch, env, timeout: options.timeoutMs || 120000 };
    run(toolchain.command, ['restore', join(scratch, `${name}.csproj`), '--configfile', join(scratch, 'NuGet.Config'), '--nologo', '--verbosity', 'quiet'], common);
    run(toolchain.command, ['build', join(scratch, `${name}.csproj`), '--configuration', 'Release', '--no-restore', '--nologo', '--verbosity', 'quiet'], common);
    pending = mkdtempSync(join(cacheBase, `${name}-${digest}-pending-`));
    cpSync(join(scratch, 'bin', 'Release', toolchain.targetFramework), pending, { recursive: true });
    const files = inventory(pending), records = {};
    if (requiredAssets(pending, name, exeName).some(file => !files.includes(file))) throw cacheError();
    for (const file of files) {
      const bytes = readFileSync(join(pending, file));
      if (!bytes.length) throw cacheError();
      records[file] = { size: bytes.length, sha256: sha256(bytes) };
    }
    writeFileSync(join(pending, manifestName), JSON.stringify({ version: 1, digest, buildId: randomUUID(), files: records }));
    manifest = complete(pending, name, exeName, digest);
    if (!manifest) throw cacheError();
    if (existsSync(destination)) {
      retired = destination + '-retired-' + randomUUID();
      renameSync(destination, retired);
    }
    try { renameSync(pending, destination); }
    catch (error) {
      if (retired) { renameSync(retired, destination); retired = undefined; }
      throw error;
    }
    return result(manifest);
  } catch (error) {
    if (error instanceof DotnetSdkBuildError) throw error;
    throw new DotnetSdkBuildError(error.code === 'ETIMEDOUT' || error.killed || error.signal
      ? SDK_BUILD_CODES.BUILD_TIMEOUT : SDK_BUILD_CODES.BUILD_UNAVAILABLE);
  } finally {
    for (const path of [scratch, pending, retired]) if (path) try { rmSync(path, { recursive: true, force: true }); } catch {}
    lock();
  }
}
