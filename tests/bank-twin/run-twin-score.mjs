// BankTwin (sentetik banka ikizi) TRACE ölçüm koşucusu — TEST ALTYAPISI, ürün kodu değil.
// E1 koşucusunun analiz → driver → tarayıcı segmenti → metrik akışını yeniden kullanır;
// nopCommerce'e özgü parçaları (DB container, private.json) KULLANMAZ.
// Müşteri kaynağına yazmaz; çalışma kopyası dışarıdadır.
// v1 (20 vaka) ve v2 (40 vaka) ölçümlerini parametrik olarak destekler.
import { launchBankApp } from '../../pilot/runtime/runtime-witness-launch.mjs';
import { buildBankBootstrapInputs, prepareBankBootstrap, admissionObservation } from './s2-application-bootstrap.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { traceImplementationSha256 } from '../../pilot/runtime/analysis-cache.mjs';
import { SEGMENTS } from './twin-segments.mjs';
import { nativeNavigationKind } from './native-navigation-plan.mjs';
import { buildTwinScore, renderTwinScoreMarkdown } from './twin-metrics.mjs';

export const root = process.cwd();
export const outputDir = resolve('.trace/twin-score');
export const twinRepo = 'C:/Users/ALİ/Desktop/trace-external/bank-twin-repo';
export const origin = 'http://127.0.0.1:5199';
export const dotnet = process.env.TRACE_DOTNET_ROOT
  ? join(process.env.TRACE_DOTNET_ROOT, 'dotnet.exe')
  : join(process.env.LOCALAPPDATA, 'Microsoft/dotnet/dotnet.exe');
export const offline = { ...process.env, GIT_OPTIONAL_LOCKS: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', NuGetAudit: 'false', TRACE_ANALYSIS_CACHE: 'off' };
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd: root, windowsHide: true }).trim();
export const command = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, env: offline, windowsHide: true, encoding: 'utf8', timeout: 20 * 60 * 1000, maxBuffer: 64 * 1024 * 1024, ...opts });
export const corpusPath = resolve('tests/bank-twin/corpus.json');
export const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));

export function s2MeasurementExit(result) {
  const s = result?.summary;
  if (s?.wrongConfirmed > 0) return 1;
  return result?.verdict === 'MEASURED' && s?.denominator > 0 && s.executed === s.denominator &&
    s.wrongConfirmed === 0 && s.wrongConfirmedUnknown === 0 && s.intentChecksFailed === 0 && s.segmentExitFailures === 0 ? 0 : 3;
}

export function selectS2FocusPlan(steps, selected) {
  const allowed = [['BT2-001'], ['BT2-016'], ['BT2-016','BT2-020','BT2-001'], ['BT2-016','BT2-017','BT2-018','BT2-019','BT2-021','BT2-022']];
  if (!allowed.some(ids => selected.length === ids.length && new Set(selected).size === ids.length && ids.every(id => selected.includes(id)))) throw Error('TWIN_FOCUS_INVALID');
  const plan = [];
  for (let index = 0; index < steps.length; index++) {
    if (!selected.includes(steps[index].caseId)) continue;
    let start = index - 1;
    while (start >= 0 && steps[start].type !== 'navigate') start--;
    if (start < 0) throw Error('TWIN_FOCUS_SETUP_MISSING');
    const block = steps.slice(start, index + 1);
    if (block.slice(0, -1).some(s => /^BT2-[0-9]{3}$/.test(s.caseId ?? ''))) throw Error('TWIN_FOCUS_DEPENDENT_CASE');
    plan.push(...block);
  }
  if (plan.filter(s => selected.includes(s.caseId)).length !== selected.length) throw Error('TWIN_FOCUS_MISSING_CASE');
  return plan;
}

export function getTwinConfig(versionOrV2 = 'v1') {
  let version = typeof versionOrV2 === 'boolean' ? (versionOrV2 ? 'v2' : 'v1') : versionOrV2;
  const isV3 = version === 'v3';
  const isV2 = version === 'v2';
  const isMultiProcess = isV2 || isV3;
  return {
    isV2,
    isV3,
    isMultiProcess,
    version,
    outputDir: resolve(isV3 ? '.trace/twin3-score' : isV2 ? '.trace/twin2-score' : '.trace/twin-score'),
    twinRepo: isV3 ? 'C:/Users/ALİ/Desktop/trace-external/bank-twin-v3-repo'
            : isV2 ? 'C:/Users/ALİ/Desktop/trace-external/bank-twin-v2-repo'
            : 'C:/Users/ALİ/Desktop/trace-external/bank-twin-repo',
    origin: 'http://127.0.0.1:5199',
    apiOrigin: isMultiProcess ? 'http://127.0.0.1:5188' : null,
    corpusPath: resolve(isV3 ? 'tests/bank-twin-v3/corpus.json' : isV2 ? 'tests/bank-twin-v2/corpus.json' : 'tests/bank-twin/corpus.json'),
    docPath: isV3 ? 'docs/evidence/BANK-TWIN-V3-SCORE.md' : isV2 ? 'docs/evidence/BANK-TWIN-V2-SCORE.md' : 'docs/evidence/BANK-TWIN-SCORE.md',
    repoId: 'banktwin',
    segments: isV3 ? (SEGMENTS.V3 ?? SEGMENTS.V2) : isV2 ? SEGMENTS.V2 : SEGMENTS.A,
  };
}

// Adım 1: Sentetik banka ikizi kaynağı → dışarıda ayrı git repo (bin/obj/log hariç, deterministik commit).
// Dönüş: { repo, commit, sourceDigest, reused } — analiz expectedCommit'i buradan gelir.
const sourceRoot = () => resolve('tests/bank-twin/app');

export function sourceManifest(cfg = { version: 'v1' }) {
  if (cfg.version === 'v1' || (!cfg.isV2 && !cfg.isV3)) {
    const base = sourceRoot();
    const files = [];
    const walk = dir => {
      for (const name of readdirSync(dir).sort()) {
        if (name === 'bin' || name === 'obj' || name === '.git') continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else files.push({ path: relative(base, path).replaceAll('\\', '/'), sha256: sha(readFileSync(path)) });
      }
    };
    walk(base);
    return { fileCount: files.length, digest: sha(Buffer.from(files.map(f => f.path + '\0' + f.sha256).join('\n'))), files };
  }

  const base = resolve(cfg.version === 'v3' ? 'tests/bank-twin-v3' : 'tests/bank-twin-v2');
  const files = [];
  if (cfg.version === 'v3') {
    const coreDll = join(base, 'lib/Bank.Core.dll');
    if (existsSync(coreDll)) files.push({ path: 'lib/Bank.Core.dll', sha256: sha(readFileSync(coreDll)) });
  }
  const uikitDll = join(base, 'lib/Bank.UiKit.dll');
  if (existsSync(uikitDll)) {
    files.push({ path: 'lib/Bank.UiKit.dll', sha256: sha(readFileSync(uikitDll)) });
  }
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === 'bin' || name === 'obj' || name === '.git' || name === 'log' || name.endsWith('.log')) continue;
      const p = join(dir, name);
      const rel = (prefix ? prefix + '/' : '') + name;
      if (statSync(p).isDirectory()) walk(p, rel);
      else files.push({ path: rel.replaceAll('\\', '/'), sha256: sha(readFileSync(p)) });
    }
  };
  walk(join(base, 'src/Bank.Api'), 'src/Bank.Api');
  walk(join(base, 'src/Bank.Web'), 'src/Bank.Web');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { fileCount: files.length, digest: sha(Buffer.from(files.map(f => f.path + '\0' + f.sha256).join('\n'))), files };
}

export async function copyRepo(run, cfg = getTwinConfig('v1')) {
  mkdirSync(run, { recursive: true });
  const manifest = sourceManifest(cfg);
  writeFileSync(join(run, 'source-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const markerBody = JSON.stringify({ owner: 'tests/bank-twin/run-twin-score.mjs', version: cfg.version, digest: manifest.digest });
  const marker = join(cfg.twinRepo, cfg.version === 'v3' ? '.trace-twin3-score-repo' : cfg.version === 'v2' ? '.trace-twin2-score-repo' : '.trace-twin-score-repo');
  const gitOpts = { cwd: cfg.twinRepo, env: { ...offline, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: cfg.twinRepo }, windowsHide: true, encoding: 'utf8' };
  if (existsSync(cfg.twinRepo)) {
    if (!existsSync(marker)) throw new Error('TWIN_TARGET_DIR_NOT_OWNED');
    if (readFileSync(marker, 'utf8') === markerBody) {
      const status = execFileSync('git', ['status', '--porcelain'], gitOpts);
      const commit = execFileSync('git', ['rev-parse', 'HEAD'], gitOpts).trim();
      if (status === '' && commit) return { repo: cfg.twinRepo, commit, sourceDigest: manifest.digest, reused: true };
    }
    rmSync(cfg.twinRepo, { recursive: true, force: true });
  }
  mkdirSync(cfg.twinRepo, { recursive: true });
  if (cfg.version === 'v1' || (!cfg.isV2 && !cfg.isV3)) {
    cpSync(sourceRoot(), cfg.twinRepo, { recursive: true, filter: src => !src.split(/[\\/]/).some(part => part === 'bin' || part === 'obj' || part === '.git') });
  } else {
    const srcBase = resolve(cfg.version === 'v3' ? 'tests/bank-twin-v3' : 'tests/bank-twin-v2');
    mkdirSync(join(cfg.twinRepo, 'lib'), { recursive: true });
    if (cfg.version === 'v3') {
      cpSync(join(srcBase, 'lib/Bank.Core.dll'), join(cfg.twinRepo, 'lib/Bank.Core.dll'));
    }
    cpSync(join(srcBase, 'lib/Bank.UiKit.dll'), join(cfg.twinRepo, 'lib/Bank.UiKit.dll'));
    cpSync(join(srcBase, 'src/Bank.Api'), join(cfg.twinRepo, 'src/Bank.Api'), {
      recursive: true,
      filter: src => !src.split(/[\\/]/).some(part => part === 'bin' || part === 'obj' || part === '.git' || part === 'log' || part.endsWith('.log'))
    });
    cpSync(join(srcBase, 'src/Bank.Web'), join(cfg.twinRepo, 'src/Bank.Web'), {
      recursive: true,
      filter: src => !src.split(/[\\/]/).some(part => part === 'bin' || part === 'obj' || part === '.git' || part === 'log' || part.endsWith('.log'))
    });
  }
  writeFileSync(marker, markerBody);
  execFileSync('git', ['init', '-b', 'main'], gitOpts);
  execFileSync('git', ['config', 'core.autocrlf', 'false'], gitOpts);
  execFileSync('git', ['add', '-A'], gitOpts);
  const commitEnv = { ...gitOpts.env, GIT_AUTHOR_NAME: 'trace-twin-score', GIT_AUTHOR_EMAIL: 'twin-score@trace.invalid', GIT_COMMITTER_NAME: 'trace-twin-score', GIT_COMMITTER_EMAIL: 'twin-score@trace.invalid', GIT_AUTHOR_DATE: '2026-01-01T00:00:00+00:00', GIT_COMMITTER_DATE: '2026-01-01T00:00:00+00:00' };
  execFileSync('git', ['commit', '-m', `bank-twin-${cfg.version} source snapshot (deterministic)`], { ...gitOpts, env: commitEnv });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], gitOpts).trim();
  return { repo: cfg.twinRepo, commit, sourceDigest: manifest.digest, reused: false };
}

// Adım 2: çalışma kopyasını offline build et (yalnız yerel NuGet önbelleği).
const copySources = target => cpSync(sourceRoot(), target, { recursive: true, filter: src => !src.split(/[\\/]/).some(part => part === 'bin' || part === 'obj' || part === '.git') });
export async function build(run, cfg = getTwinConfig('v1')) {
  const runtime = join(run, 'runtime');
  rmSync(runtime, { recursive: true, force: true });
  mkdirSync(runtime, { recursive: true });
  let log = '';
  if (cfg.version === 'v1' || (!cfg.isV2 && !cfg.isV3)) {
    copySources(runtime);
    try {
      log = command(dotnet, ['build', join(runtime, 'BankTwin.csproj'), '-c', 'Release', '-p:NuGetAudit=false',
        '-p:RestoreSources=' + join(process.env.USERPROFILE, '.nuget/packages'), '-v:q', '-nologo']);
    } catch (error) {
      try { writeFileSync(join(run, 'build.log'), String(error.stdout ?? '') + String(error.message)); } catch {}
      throw new Error('TWIN_BUILD_FAILED');
    }
    writeFileSync(join(run, 'build.log'), log);
    const appDll = join(runtime, 'bin/Release/net9.0/BankTwin.dll');
    if (!existsSync(appDll)) throw new Error('TWIN_BUILD_OUTPUT_MISSING');
    return { runtime: runtime.replaceAll('\\', '/'), appDll: appDll.replaceAll('\\', '/'), appDllSha256: sha(readFileSync(appDll)) };
  } else {
    cpSync(cfg.twinRepo, runtime, { recursive: true, filter: src => !src.split(/[\\/]/).some(part => part === '.git') });
    try {
      const restoreSource = '-p:RestoreSources=' + join(process.env.USERPROFILE, '.nuget/packages');
      const apiLog = command(dotnet, ['build', join(runtime, 'src/Bank.Api/Bank.Api.csproj'), '-c', 'Release', '-p:NuGetAudit=false', restoreSource, '-v:q', '-nologo']);
      const webLog = cfg.s2Package
        ? buildBankBootstrapInputs({ run, dotnet, command, restoreSource: join(process.env.USERPROFILE, '.nuget/packages') })
        : command(dotnet, ['build', join(runtime, 'src/Bank.Web/Bank.Web.csproj'), '-c', 'Release', '-p:NuGetAudit=false', restoreSource, '-v:q', '-nologo']);
      log = apiLog + '\n' + webLog;
    } catch (error) {
      try { writeFileSync(join(run, 'build.log'), String(error.stdout ?? '') + String(error.message)); } catch {}
      throw new Error('TWIN_BUILD_FAILED');
    }
    writeFileSync(join(run, 'build.log'), log);
    const apiDll = join(runtime, 'src/Bank.Api/bin/Release/net9.0/Bank.Api.dll');
    const webDll = join(runtime, 'src/Bank.Web/bin/Release/net9.0/Bank.Web.dll');
    if (!existsSync(apiDll) || !existsSync(webDll)) throw new Error('TWIN_BUILD_OUTPUT_MISSING');
    return {
      runtime: runtime.replaceAll('\\', '/'),
      apiDll: apiDll.replaceAll('\\', '/'),
      apiDllSha256: sha(readFileSync(apiDll)),
      webDll: webDll.replaceAll('\\', '/'),
      webDllSha256: sha(readFileSync(webDll))
    };
  }
}

// Adım 3: sunucuları ARKA PLANDA başlat, hazır olana kadar poll et. İş bitince stop() kapatır.
export async function ready(url, timeoutMs = 180000, child = null, headers = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error('TWIN_LOCAL_SERVICE_EXITED');
    try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(3000) }); if (r.status === 200) return; } catch {}
    await new Promise(done => setTimeout(done, 250));
  }
  throw new Error('TWIN_LOCAL_SERVICE_NOT_READY');
}

export async function assertLocalPortAvailable(origin) {
  const url = new URL(origin);
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:' || !url.port)
    throw new Error('TWIN_LOCAL_SERVICE_ORIGIN_INVALID');
  await new Promise((done, reject) => {
    const probe = createServer();
    probe.once('error', error => reject(new Error(error.code === 'EADDRINUSE'
      ? 'TWIN_LOCAL_SERVICE_PORT_BUSY' : 'TWIN_LOCAL_SERVICE_PORT_CHECK_FAILED')));
    probe.listen(Number(url.port), url.hostname, () => probe.close(error => error
      ? reject(new Error('TWIN_LOCAL_SERVICE_PORT_CHECK_FAILED')) : done()));
  });
}

export async function startApp(run, cfg = getTwinConfig('v1')) {
  // A ready response from another measurement is not this run's readiness.
  for (const origin of [cfg.origin, cfg.apiOrigin].filter(Boolean)) await assertLocalPortAvailable(origin);
  const runtime = join(run, 'runtime');
  if (!cfg.isMultiProcess) {
    const appDll = join(runtime, 'bin/Release/net9.0/BankTwin.dll');
    if (!existsSync(appDll)) throw new Error('TWIN_BUILD_OUTPUT_MISSING');
    const log = createWriteStream(join(run, 'app.log'));
    const child = spawn(dotnet, [appDll, '--urls', cfg.origin], { cwd: runtime, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: offline });
    child.stdout.on('data', b => log.write(b));
    child.stderr.on('data', b => log.write(b));
    try { await ready(cfg.origin + '/', 180000, child); }
    catch (error) { await stopTree(child.pid); await new Promise(done => log.end(done)); throw error; }
    return { child, runtime: runtime.replaceAll('\\', '/'), log };
  } else {
    const apiDll = join(runtime, 'src/Bank.Api/bin/Release/net9.0/Bank.Api.dll');
    const webDll = join(runtime, 'src/Bank.Web/bin/Release/net9.0/Bank.Web.dll');
    if (!existsSync(apiDll) || !existsSync(webDll)) throw new Error('TWIN_BUILD_OUTPUT_MISSING');

    const apiLog = createWriteStream(join(run, 'api.log'));
    const apiChild = spawn(dotnet, [apiDll, '--urls', cfg.apiOrigin], { cwd: join(runtime, 'src/Bank.Api'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: offline });
    apiChild.stdout.on('data', b => apiLog.write(b));
    apiChild.stderr.on('data', b => apiLog.write(b));

    const webLog = createWriteStream(join(run, 'web.log'));
    const webChild = cfg.s2Package ? null : spawn(dotnet, [webDll, '--urls', cfg.origin], { cwd: join(runtime, 'src/Bank.Web'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: offline });
    webChild?.stdout.on('data', b => webLog.write(b));
    webChild?.stderr.on('data', b => webLog.write(b));

    try {
      await ready(cfg.apiOrigin + '/api/accounts', 180000, apiChild);
      if (webChild) await ready(cfg.origin + '/', 180000, webChild);
    } catch (error) {
      await stopTree(apiChild.pid);
      await stopTree(webChild?.pid);
      await new Promise(done => apiLog.end(done));
      await new Promise(done => webLog.end(done));
      throw error;
    }
    return {
      runtime: runtime.replaceAll('\\', '/'),
      api: { child: apiChild, log: apiLog },
      web: { child: webChild, log: webLog }
    };
  }
}

// Adım 4: TRACE analizini banka ikizi kaynağında çalıştır (E1 run-analysis yolu).
export async function analyze(run, source, cfg = getTwinConfig(false)) {
  const work = join(run, 'analysis');
  mkdirSync(work, { recursive: true });
  const config = join(work, 'trace-pilot.workspace.json');
  writeFileSync(config, JSON.stringify({ version: 1, contracts: [], repositories: [{ repoId: cfg.repoId, role: 'api', root: cfg.twinRepo, expectedCommit: source.commit, languages: ['csharp', 'javascript'] }] }));
  const start = performance.now();
  const provenance = { traceHead: git('rev-parse', 'HEAD'), implementation: traceImplementationSha256(), sourceSha: source.commit, sourceDigest: source.sourceDigest };
  writeFileSync(join(work, 'analysis-provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
  const log = createWriteStream(join(work, 'analysis.log'));
  const child = spawn(process.execPath, ['pilot/runtime/pilot-cli.mjs', '--config', config, '--output', join(work, 'pilot-evidence.json')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...offline, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: cfg.twinRepo, TRACE_ANALYSIS_CACHE: 'off' }
  });
  child.stdout.on('data', b => { log.write(b); process.stdout.write(b); });
  child.stderr.on('data', b => log.write(b));
  const timer = setTimeout(() => child.kill(), 60 * 60 * 1000);
  const result = await new Promise((done, reject) => { child.once('error', reject); child.once('exit', (exit, signal) => done({ exit, signal })); });
  clearTimeout(timer);
  await new Promise(done => log.end(done));
  const implementationUnchanged = provenance.implementation.sha256 === traceImplementationSha256().sha256;
  const elapsedMs = Math.round(performance.now() - start);
  writeFileSync(join(work, 'analysis-exit.json'), JSON.stringify({ ...result, implementationUnchanged, elapsedMs }) + '\n');
  const evidence = join(work, 'pilot-evidence.json');
  if (result.exit !== 0 || !implementationUnchanged || !existsSync(evidence)) throw new Error('TWIN_ANALYSIS_FAILED');
  return { dir: work.replaceAll('\\', '/'), exit: result.exit, elapsedMs, evidenceSha256: sha(readFileSync(evidence)) };
}

// Adım 5: tarayıcı segmenti — vakaları corpus seçicileriyle tıklat (pilot-server + driver).
export async function waitForCapacity(timeoutMs = 45 * 60 * 1000) {
  const ps = script => { try { return execFileSync('powershell', ['-NoProfile', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 30000 }).trim(); } catch { return ''; } };
  const freeMiB = () => Number(ps('[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1KB)')) || 0;
  const busyTraceRuns = () => Number(ps(`$t = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*trace-e1-score-*' -or $_.CommandLine -like '*trace-twin-score-*' }); $d = @(Get-Process -Name E1ScoreDriver,TwinScoreDriver,TRACE_BROWSER -ErrorAction SilentlyContinue).Count; Write-Output (@($t).Count + $d)`)) || 0;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const free = freeMiB(), busy = busyTraceRuns();
    if (free >= 3072 && busy === 0) return { freeMiB: free, waitedMs: timeoutMs - (deadline - Date.now()) };
    if (Date.now() > deadline) throw new Error('TWIN_CAPACITY_TIMEOUT');
    console.log('TWIN_WAIT freeMiB=' + free + ' busyTraceRuns=' + busy);
    await new Promise(done => setTimeout(done, 20000));
  }
}

export async function driver(run, cfg = getTwinConfig('v1')) {
  command(process.execPath, ['tests/bank-twin/prepare-driver.mjs']);
  let buildLog = '';
  try {
    buildLog = command(dotnet, ['build', 'tests/bank-twin/score-driver/TwinScoreDriver.csproj', '-c', 'Release', '-p:NuGetAudit=false',
      '-p:RestoreSources=' + join(process.env.USERPROFILE, '.nuget/packages'), '-v:q', '-nologo']);
  } catch (error) {
    try { writeFileSync(join(run, 'driver-build.log'), String(error.stdout ?? '') + String(error.message)); } catch {}
    throw new Error('TWIN_DRIVER_BUILD_FAILED');
  }
  writeFileSync(join(run, 'driver-build.log'), buildLog);
  const binDir = resolve('.trace/twin-score/score-driver/bin/net9.0-windows/win-x64');
  const driverExe = join(binDir, 'TwinScoreDriver.exe');
  if (!existsSync(driverExe)) throw new Error('TWIN_DRIVER_BUILD_OUTPUT_MISSING');
  const measurementBinaries = ['TwinScoreDriver.exe', 'TwinScoreDriver.dll', 'TRACE_BROWSER.dll'].map(name =>
    ({ path: join('.trace/twin-score/score-driver/bin/net9.0-windows/win-x64', name).replaceAll('\\', '/'), sha256: sha(readFileSync(join(binDir, name))) }));
  const capacity = await waitForCapacity();
  const token = randomBytes(32).toString('hex');
  const evidence = join(run, 'analysis', 'pilot-evidence.json');
  if (!existsSync(evidence)) throw new Error('TWIN_ANALYSIS_EVIDENCE_MISSING');
  const s2Environment = {};
  let applicationBootstrap = null;
  if (cfg.s2Package) {
    const pkg = mkdtempSync(join(run, 's2-package-'));
    cpSync(cfg.s2Package, pkg, { recursive: true });
    applicationBootstrap = prepareBankBootstrap({ pkg, run, dotnet, command,
      profile: JSON.parse(readFileSync(join(pkg, 's2-launch.json'), 'utf8')) });
    const profile = applicationBootstrap.profile;
    const profilePath = join(pkg, 's2-launch.json'); writeFileSync(profilePath, JSON.stringify(profile));
    s2Environment.TRACE_RW_MANIFEST = join(pkg, 'integrity.json');
    s2Environment.TRACE_RW_PACKAGE_PIN = sha(readFileSync(s2Environment.TRACE_RW_MANIFEST));
    s2Environment.TRACE_RW_S2_LAUNCH_PROFILE = profilePath;
    s2Environment.TRACE_RW_S2_LAUNCH_PIN = sha(readFileSync(profilePath));
    s2Environment.TRACE_RW_LOCATOR = join(run, 's2-locator.json');
    // Capture, Receiver and its owned application must use the same host.
    // Receiver selects its own executable for the application; PATH or an
    // inherited broker override must not silently select another runtime root.
    s2Environment.TRACE_RW_DOTNET_EXE = dotnet;
  }
  const server = spawn(process.execPath, [resolve('pilot/runtime/pilot-server.mjs')], {
    cwd: join(run, 'analysis'), windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...offline, TRACE_PILOT_EVIDENCE_PATH: evidence, TRACE_ACCESS_TOKEN: token, TRACE_PORT: '8082', ...s2Environment } });
  try {
    await ready('http://127.0.0.1:8082/__trace/ready', 600000, server, { 'X-Trace-Token': token });
    let receiverLaunch = null;
    if (cfg.s2Package) {
      receiverLaunch = launchBankApp(['--role', 'WEB', '--', dotnet,
        ...applicationBootstrap.args.slice(1), '--admission-observation', applicationBootstrap.observation, '--',
        '--contentRoot', join(run, 'runtime/src/Bank.Web'), '--urls', cfg.origin],
        { locatorPath: s2Environment.TRACE_RW_LOCATOR, packagePin: s2Environment.TRACE_RW_PACKAGE_PIN });
      if (receiverLaunch.exit !== 0) throw Error(receiverLaunch.code);
      let launchSelector = null;
      let observation = null;
      const admissionDeadline = Date.now() + 180000;
      while (Date.now() < admissionDeadline) {
        const response = await fetch('http://127.0.0.1:8082/runtime-witness/browser-launch', { headers: { 'X-Trace-Token': token } });
        const current = (await response.json()).launch;
        if (current) launchSelector = current;
        if (existsSync(applicationBootstrap.observation)) {
          observation = admissionObservation(JSON.parse(readFileSync(applicationBootstrap.observation, 'utf8')),
            applicationBootstrap.profile.browserBootstrap.mvid); break;
        }
        await new Promise(done => setTimeout(done, 50));
      }
      const launchReport = { sourceCommit: git('rev-parse', 'HEAD'), code: receiverLaunch.code,
        packageSha256: s2Environment.TRACE_RW_PACKAGE_PIN, profileSha256: s2Environment.TRACE_RW_S2_LAUNCH_PIN,
        ownedReceiverTree: true, browserBootstrap: launchSelector?.browserBootstrap === true,
        bootstrapMvidMatched: launchSelector?.entryMvid === applicationBootstrap.profile.browserBootstrap.mvid,
        authenticatedWebRegister: !!launchSelector, applicationSourceAdmission: observation?.state ?? 'UNVERIFIED',
        applicationSourceAdmissionCode: observation?.code ?? 'TWIN_S2_APPLICATION_ADMISSION_RECEIPT_MISSING',
        applicationObservationAuthority: 'NONE' };
      writeFileSync(join(run, 's2-web-launch.json'), JSON.stringify(launchReport));
      if (!observation) throw Error('TWIN_S2_APPLICATION_ADMISSION_RECEIPT_MISSING');
      if (observation.state !== 'OBSERVED') throw Error(observation.code);
      if (!launchReport.browserBootstrap || !launchReport.bootstrapMvidMatched) throw Error('TWIN_S2_BROWSER_BOOTSTRAP_NOT_REGISTERED');
      await ready(cfg.origin + '/', 180000);
      const counts = await (await fetch('http://127.0.0.1:8082/runtime-witness/counts', { headers: { 'X-Trace-Token': token } })).json();
      if (counts.stopped !== 0 || !existsSync(s2Environment.TRACE_RW_LOCATOR)) throw Error('TWIN_S2_WEB_NOT_CONNECTED');
      const locator = JSON.parse(readFileSync(s2Environment.TRACE_RW_LOCATOR, 'utf8'));
      const registered = JSON.parse(readFileSync(join(run, 'status-web.json'), 'utf8'));
      if (registered.status !== 'CONNECTED' || registered.role !== 'WEB' || registered.receiverPid !== locator.receiverPid)
        throw Error('TWIN_S2_WEB_REGISTER_MISSING');
      // Observation only: the Receiver uses the DLL directory as cwd. Keep the
      // fixture's content root equal to the raw WEB launch, and record metadata
      // proving that its own app handlers are served. No response body persists.
      const asset = await fetch(cfg.origin + '/js/bank-app.js');
      const assetHash = sha(Buffer.from(await asset.arrayBuffer()));
      receiverLaunch.assets = { appScriptStatus: asset.status,
        appScriptMatchesSource: assetHash === sha(readFileSync(join(run, 'runtime/src/Bank.Web/wwwroot/js/bank-app.js'))) };
      writeFileSync(join(run, 's2-web-launch.json'), JSON.stringify({ ...launchReport, counts }));
    }
    const profile = mkdtempSync(join(tmpdir(), 'trace-twin-score-'));
    const planName = cfg.segmentName ?? (cfg.isV3 ? 'segment-V3' : cfg.isV2 ? 'segment-V2' : 'segment-A');
    const planPath = join(run, `${planName}.plan.json`), reportPath = join(run, `${planName}.report.json`);
    const definitions = JSON.parse(readFileSync(cfg.corpusPath, 'utf8')).cases;
    const navigationMode = cfg.isV3 && process.env.TRACE_TWIN_NAV === '1';
    const steps = cfg.segments.map(step => {
      const category = definitions.find(c => c.id === step.caseId)?.category;
      const navigationKind = nativeNavigationKind(step, category, navigationMode);
      return { ...step, navigationKind };
    });
    writeFileSync(planPath, JSON.stringify({ useTrace: true, origin: cfg.origin + '/', userDataFolder: profile, reportPath, defaultSettleMs: 1500, defaultTimeoutMs: 30000, steps }));
    console.log(`TWIN SEGMENT ${cfg.version.toUpperCase()}`);
    const child = spawn(driverExe, [planPath], { env: offline, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end(token + '\n');
    let log = '';
    child.stdout.on('data', b => { const s = b.toString(); log += s; process.stdout.write(s); });
    child.stderr.on('data', () => {});
    const exit = await new Promise((res, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('TWIN_DRIVER_TIMEOUT')); }, 60 * 60 * 1000);
      child.once('error', reject);
      child.once('exit', code => { clearTimeout(timer); res(code); });
    });
    writeFileSync(join(run, `${planName}.log`), log);
    // Exit 1 = the driver recorded infrastructure_error steps (or a startup failure) in its own report.
    // Keep that report: twin-metrics counts those cases as not executed and segmentExitFailures > 0
    // forces PARTIAL_MEASUREMENT, so one step timeout no longer discards the other 39 cases.
    if (exit !== 0 && exit !== 1) throw new Error('TWIN_DRIVER_EXIT_' + exit);
    if (!existsSync(reportPath)) throw new Error(exit === 0 ? 'TWIN_DRIVER_REPORT_MISSING' : 'TWIN_DRIVER_EXIT_' + exit);
    if (exit !== 0) console.log('TWIN_DRIVER_EXIT_1_PARTIAL infrastructure_error steps recorded; score will be PARTIAL_MEASUREMENT');
    return { capacity, measurementBinaries, receiverLaunch, focusCases: cfg.focusCases ?? null, segments: [{ segment: cfg.version.toUpperCase(), exit, reportPath: reportPath.replaceAll('\\', '/') }] };
  } finally { await stopTree(server.pid); }
}

// Adım 6: metrik — vaka başına derinlik, ilk durma kodu, ground truth karşılaştırma, WRONG CONFIRMED.
export function score(receipt, cfg = getTwinConfig('v1')) {
  const reports = receipt.driver.segments.map(s => JSON.parse(readFileSync(s.reportPath)));
  const fullCorpus = JSON.parse(readFileSync(cfg.corpusPath, 'utf8'));
  const corpus = cfg.focusCases ? { ...fullCorpus, cases: fullCorpus.cases.filter(c => cfg.focusCases.includes(c.id)) } : fullCorpus;
  const result = buildTwinScore(receipt, corpus, reports);
  writeFileSync(join(cfg.outputDir, 'score.json'), JSON.stringify(result, null, 2) + '\n');
  writeFileSync(resolve(cfg.docPath), renderTwinScoreMarkdown(result, receipt));
  console.log('TWIN SCORE ' + JSON.stringify({ verdict: result.verdict, ...result.summary }));
  return { verdict: result.verdict, summary: result.summary, scorePath: join(cfg.outputDir, 'score.json').replaceAll('\\', '/'), docPath: cfg.docPath };
}

// Adım 7: kalıntı bırakmadan kapat (pilot-server, uygulamalar, BankTwin/Bank.Web/Bank.Api süreçleri dahil).
export async function stopTree(pid) {
  if (!pid) return;
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 30000 }); } catch {}
}

export async function stop(handles = {}, options = {}) {
  const result = { killedBankTwinLeftovers: 0 };
  for (const child of [handles.server, handles.app?.child, handles.api?.child, handles.web?.child]) if (child) await stopTree(child.pid);
  if (handles.app) await new Promise(done => handles.app.log?.end(done));
  if (handles.api) await new Promise(done => handles.api.log?.end(done));
  if (handles.web) await new Promise(done => handles.web.log?.end(done));
  // Only PID trees started by this run belong to it. A name match does not
  // authorize terminating another worker's synthetic application.
  return result;
}

export function assertTwinBranch(branch, expectedBranch) {
  const allowed = ['feat/twin-score', 'feat/twin2-score', 'feat/bank-twin-v3', 'feat/pkg-reference-closure', 'feat/nav-causality', 'feat/nav-forms'];
  if (expectedBranch !== undefined
    ? typeof expectedBranch !== 'string' || branch !== expectedBranch
    : !allowed.includes(branch)) throw new Error('TWIN_BRANCH_MISMATCH');
}

export async function main(options = {}) {
  const branch = git('branch', '--show-current');
  assertTwinBranch(branch, options.expectedBranch);
  const isV3 = options.isV3 ?? (process.argv.includes('--v3') || process.argv.includes('v3') || (branch === 'feat/bank-twin-v3' && !process.argv.includes('--v1') && !process.argv.includes('--v2')));
  const isV2 = !isV3 && (options.isV2 ?? (process.argv.includes('--v2') || process.argv.includes('v2') || (branch === 'feat/twin2-score' && !process.argv.includes('--v1') && !process.argv.includes('v1'))));
  const version = isV3 ? 'v3' : isV2 ? 'v2' : 'v1';
  const cfg = getTwinConfig(version);
  if (options.outputDir) {
    const output = resolve(options.outputDir), traceRoot = resolve('.trace');
    const rel = relative(traceRoot, output);
    if (!rel || rel.startsWith('..') || /^[A-Za-z]:/.test(rel)) throw new Error('TWIN_OUTPUT_OUTSIDE_TRACE');
    cfg.outputDir = output;
    cfg.docPath = join(output, 'score.md');
  }
  if (process.env.TRACE_TWIN_FOCUS) {
    const selected = process.env.TRACE_TWIN_FOCUS.split(',');
    cfg.segments = selectS2FocusPlan(cfg.segments, selected);
    cfg.focusCases = selected;
  }
  if (process.env.TRACE_TWIN_S2_PACKAGE) cfg.s2Package = resolve(process.env.TRACE_TWIN_S2_PACKAGE);
  mkdirSync(cfg.outputDir, { recursive: true });
  const run = mkdtempSync(join(cfg.outputDir, 'score-')).replaceAll('\\', '/');
  // A5 owns a unique synthetic source clone, never another worktree's shared clone.
  if (cfg.isMultiProcess || branch === 'feat/pkg-reference-closure') cfg.twinRepo = join(run, 'source').replaceAll('\\', '/');
  console.log(`TWIN RUN [${cfg.version}] ${run}`);
  const receipt = {
    schema: 'trace.twin.score.run/1',
    version: cfg.version,
    traceHead: git('rev-parse', 'HEAD'),
    run,
    startedAt: new Date().toISOString(),
    corpusPath: cfg.corpusPath
  };
  receipt.navigationMode = cfg.isV3 && process.env.TRACE_TWIN_NAV === '1';
  const handles = {};
  try {
    receipt.source = await copyRepo(run, cfg);
    receipt.build = await build(run, cfg);
    if (cfg.isMultiProcess || branch === 'feat/pkg-reference-closure') {
      for (const project of ['src/Bank.Api/Bank.Api.csproj', 'src/Bank.Web/Bank.Web.csproj']) command(dotnet,
        ['restore', join(cfg.twinRepo, project), '-p:NuGetAudit=false', '--source', join(process.env.USERPROFILE, '.nuget/packages'), '--ignore-failed-sources', '-v:q']);
      receipt.analysisRestore = { offline: true, projects: 2, internetMB: 0, sourceCloneOwned: true };
    }
    const appResult = await startApp(run, cfg);
    if (cfg.isMultiProcess) {
      handles.api = appResult.api;
      handles.web = appResult.web;
    } else {
      handles.app = appResult;
    }
    receipt.analysis = await analyze(run, receipt.source, cfg);
    receipt.driver = await driver(run, cfg);
    receipt.after = { sourceDigest: sourceManifest(cfg).digest, finishedAt: new Date().toISOString() };
    receipt.score = score(receipt, cfg);
  } finally {
    const cleanup = await stop(handles, { ownedProcessesOnly: options.ownedProcessesOnly });
    if (cleanup.killedBankTwinLeftovers > 0) console.log('TWIN_CLEANUP killed ' + cleanup.killedBankTwinLeftovers + ' leftover BankTwin process(es)');
    receipt.cleanup = cleanup;
  }
  // Imported callers (including twin-detached) need the same durable receipt.
  writeFileSync(join(receipt.run, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  writeFileSync(join(cfg.outputDir, 'latest-run.json'), JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(receipt => {
    const isV3 = receipt.version === 'v3';
    const isV2 = receipt.version === 'v2';
    const outDir = resolve(isV3 ? '.trace/twin3-score' : isV2 ? '.trace/twin2-score' : '.trace/twin-score');
    console.log('TWIN RUN_SAVED ' + receipt.run);
  },
    error => { console.error('TWIN_FAILED ' + error.message); process.exitCode = 1; });
}
