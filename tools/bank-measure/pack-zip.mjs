#!/usr/bin/env node
/**
 * TRACE — Banka Ölçüm Paketi Üreticisi (pack-zip)
 *
 * USB için dist klasörü ve ZIP arşivi üretir.
 * Yalnızca gerekli dosyaları (allow-list) ve MANIFEST.json dosyasını içerir.
 * Testler ve fikstürler HARİÇTİR.
 * İnternet gerektirmez; Windows yerleşik tar.exe veya PowerShell Compress-Archive kullanır.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';
import { tmpdir, userInfo } from 'node:os';
import { execFileSync } from 'node:child_process';
import { buildSbom, SBOM_FILENAME } from './sbom.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Git's GNU tar.exe can precede Windows bsdtar on PATH and cannot read/write ZIP.
const nativeTar = process.platform === 'win32' && process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar.exe';

export const REQUIRED_FILES = Object.freeze([
  'CHANGELOG.md',
  'DOGRULUK-VE-SINIRLAR.md',
  'KALDIR.cmd',
  'KILAVUZ.md',
  'LICENSE.txt',
  'RUN.cmd',
  'RUN_TRACE_MAP.cmd',
  'START_BANK_APP_WITH_TRACE.cmd',
  'Start-BankAppWithTrace.ps1',
  'THIRD-PARTY-NOTICES.txt',
  'TRACE.cmd',
  'TRACE_GOZLEM.cmd',
  'jquery-catalog.json',
  'measure.mjs',
  'preflight.mjs'
]);

export const MANIFEST_FILENAME = 'MANIFEST.json';

export const WITNESS_FILES = Object.freeze([
  'integrity.json',
  'Hook/TraceRuntimeWitnessHook.dll',
  'Receiver/TraceRuntimeWitnessReceiver.dll',
  'Receiver/TraceRuntimeWitnessReceiver.deps.json',
  'Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json'
]);
export const PACKAGE_ALLOW_LIST = Object.freeze([
  ...REQUIRED_FILES, MANIFEST_FILENAME, SBOM_FILENAME,
  ...WITNESS_FILES.map(f => `runtime-witness/${f}`),
  'runtime-witness/runtime-matrix.json'
]);

export const PILOT_ALLOWED_ROOT_FILES = Object.freeze([
  'START_TRACE_PILOT.cmd',
  'START_TRACE_BROWSER.cmd',
  'README-FIRST.txt',
  'VERSION.json'
]);

export const PILOT_ALLOWED_PREFIXES = Object.freeze([
  'pilot/',
  'packages/',
  'node_modules/'
]);

/**
 * Roslyn Dinamik Derleme Motoru Kaynak Dosya Istisnasi (B1-04):
 * Asagidaki 7 .cs dosyasi, Node.js calisma zamaninda yerel Roslyn / .NET SDK ile dinamik olarak derlenen
 * fonksiyonel motor bilesenleridir (statik/olu kaynak kod veya test fiksturu degildir).
 * Allow-list kapsaminda acikca izin verilen C# motor kaynak dosyalari:
 * 1. packages/csharp-dotnet-adapter/engine/TraceCSharpEngine.cs
 * 2. packages/csharp-dotnet-adapter/engine/AnalyzerMetadata.cs
 * 3. packages/csharp-dotnet-adapter/engine/SdkRegexGeneration.cs
 * 4. packages/csharp-dotnet-adapter/src/PackageGeneratorCatalog.cs
 * 5. packages/multi-repo-workspace/pilot-csharp/PilotHttpConsumerEngine.cs
 * 6. packages/multi-repo-workspace/src/RazorRawGuard.cs
 * 7. packages/multi-repo-workspace/src/TagHelperCatalog.cs
 */
export const PILOT_DYNAMIC_ROSLYN_CS_FILES = Object.freeze([
  'packages/csharp-dotnet-adapter/engine/TraceCSharpEngine.cs',
  'packages/csharp-dotnet-adapter/engine/AnalyzerMetadata.cs',
  'packages/csharp-dotnet-adapter/engine/SdkRegexGeneration.cs',
  'packages/csharp-dotnet-adapter/src/PackageGeneratorCatalog.cs',
  'packages/multi-repo-workspace/pilot-csharp/PilotHttpConsumerEngine.cs',
  'packages/multi-repo-workspace/src/RazorRawGuard.cs',
  'packages/multi-repo-workspace/src/TagHelperCatalog.cs'
]);

const packageStop = () => { throw new Error('TRACE_STOPPED_RW_S1_PACKAGE_PIN'); };
const matrixStop = () => { throw new Error('TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE'); };
const sizeStop = () => { throw new Error('TRACE_STOPPED_PACKAGE_SIZE_LIMIT'); };
const shaPattern = /^[a-f0-9]{64}$/u;

export function ensurePilotPackage(pilotDir) {
  if (pilotDir) {
    const targetDir = path.resolve(pilotDir);
    if (!fs.existsSync(targetDir)) {
      throw new Error(
        `Hata: Pilot paketi bulunamadi: "${targetDir}".\n` +
        `Taze klon veya worktree ortaminda pilot paketini uretmek icin su komutu calistirin:\n` +
        `  node scripts/build-real-bank-pilot.mjs\n` +
        `veya hazir bir paket varsa '--pilot-package <klasor>' parametresiyle yolunu belirtin.`
      );
    }
    return targetDir;
  }
  const repoRoot = path.resolve(__dirname, '../..');
  const targetDir = path.join(repoRoot, 'dist/pilot/TRACE-REAL-BANK-PILOT');
  const headCommit = getSourceCommit(repoRoot);
  let expectedVersion = '2.0.0-dev';
  try {
    expectedVersion = JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8')).version || '2.0.0-dev';
  } catch {}
  let upToDate = false;
  if (fs.existsSync(path.join(targetDir, 'VERSION.json'))) {
    try {
      const version = JSON.parse(fs.readFileSync(path.join(targetDir, 'VERSION.json'), 'utf8'));
      upToDate = version.traceSourceCommit === headCommit &&
        version.pilotVersion === expectedVersion &&
        !fs.existsSync(path.join(targetDir, 'packages/cross-language-contracts/README.md')) &&
        !fs.existsSync(path.join(targetDir, 'node_modules/typescript/lib/_tsc.js')) &&
        fs.existsSync(path.join(targetDir, 'pilot/browser/TRACE_BROWSER.exe'));
    } catch { upToDate = false; }
  }
  if (!upToDate) {
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts/build-real-bank-pilot.mjs')], {
      cwd: repoRoot,
      windowsHide: true,
      stdio: 'pipe'
    });
  }
  return targetDir;
}

export function ensureTraceMapPackage(traceMapDir) {
  if (traceMapDir) return path.resolve(traceMapDir);
  const repoRoot = path.resolve(__dirname, '../..');
  const targetDir = path.join(repoRoot, 'dist/trace-map');
  const headCommit = getSourceCommit(repoRoot);
  const refPacksSrc = [
    path.join(repoRoot, 'reference-packs-src'),
    path.resolve(repoRoot, '../reference-packs-src')
  ].find(p => fs.existsSync(p));
  let upToDate = false;
  if (fs.existsSync(path.join(targetDir, 'manifest.json'))) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf8'));
      const refOk = !refPacksSrc || fs.existsSync(path.join(targetDir, 'reference-packs/MANIFEST.json'));
      upToDate = manifest.engineCommit === headCommit &&
        manifest.sharedParent === true &&
        fs.existsSync(path.join(targetDir, 'runtime/tools/shared/engine-cache-manifest.json')) &&
        fs.existsSync(path.join(targetDir, 'packages/cli/src/trace-map/observe-launcher.js')) &&
        fs.existsSync(path.join(targetDir, 'packages/cli/src/trace-map/otlp-http-receiver.js')) &&
        !fs.existsSync(path.join(targetDir, 'README.md')) &&
        refOk;
    } catch { upToDate = false; }
  }
  if (!upToDate) {
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    const buildArgs = [path.join(repoRoot, 'scripts/package-conf-map.mjs'), '--out', targetDir, '--shared-parent'];
    if (refPacksSrc) buildArgs.push('--reference-packs-src', refPacksSrc);
    execFileSync(process.execPath, buildArgs, {
      cwd: repoRoot,
      windowsHide: true,
      stdio: 'pipe',
      timeout: 300000
    });
  }
  return targetDir;
}

export function assertTraceMapTextPrivate(file, bytes, username = userInfo().username) {
  if (!/\.(?:md|txt|json|cmd)$/iu.test(file)) return;
  const text = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8');
  const normalized = text.replace(/\\+/gu,'/').normalize('NFC').toLocaleLowerCase('en-US');
  const name = username.normalize('NFC').toLocaleLowerCase('en-US');
  if (/[a-z]:\/users\//u.test(normalized) || name && normalized.includes(name))
    throw new Error('TRACE_MAP_PACKAGE_LOCAL_PATH');
}

export function verifyTraceMapInput(directory) {
  const root = path.resolve(directory);
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('TRACE_MAP_PACKAGE_INVALID');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assertTraceMapTextPrivate('manifest.json',fs.readFileSync(path.join(root,'manifest.json')));
  if (manifest.schemaVersion !== 'trace.conf-map-package/1' || !/^[a-f0-9]{40}$/u.test(manifest.engineCommit || '') || !Array.isArray(manifest.files)) throw new Error('TRACE_MAP_PACKAGE_INVALID');
  const files = ['manifest.json'], hashes = {};
  let bytes = 0;
  for (const item of manifest.files) {
    if (typeof item.file !== 'string' || /[\x00-\x1f]/u.test(item.file) || item.file.includes('..') || item.file.includes('\\') || path.isAbsolute(item.file) || item.file.includes(':') || !shaPattern.test(item.sha256) || files.includes(item.file)) throw new Error('TRACE_MAP_PACKAGE_INVALID');
    let current = root;
    for (const segment of item.file.split('/')) {
      current = path.join(current, segment);
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('TRACE_MAP_PACKAGE_INVALID');
    }
    if (!fs.statSync(current).isFile() || fs.statSync(current).size !== item.bytes || computeFileSha256(current) !== item.sha256) throw new Error('TRACE_MAP_PACKAGE_INVALID');
    assertTraceMapTextPrivate(item.file,fs.readFileSync(current));
    files.push(item.file); hashes[item.file] = item.sha256; bytes += item.bytes;
  }
  for (const required of ['trace-map.cmd','scripts/trace-map.mjs','scripts/conf-map.mjs','runtime/node/node.exe']) if (!files.includes(required)) throw new Error('TRACE_MAP_PACKAGE_INVALID');
  hashes['manifest.json'] = computeFileSha256(path.join(root, 'manifest.json'));
  return { root, files, hashes, bytes, engineCommit: manifest.engineCommit };
}

export function verifyObserveToolsInput(toolsExtDir) {
  const repoRoot = path.resolve(__dirname, '../..');
  const candidateRoot = toolsExtDir
    ? path.resolve(toolsExtDir)
    : [path.join(repoRoot, 'tools-ext'), path.resolve(repoRoot, '../tools-ext')].find(p => fs.existsSync(p));
  if (!candidateRoot || !fs.existsSync(candidateRoot)) {
    throw new Error('TRACE_OBSERVE_TOOLS_NOT_FOUND');
  }
  if (fs.lstatSync(candidateRoot).isSymbolicLink()) throw new Error('TRACE_OBSERVE_TOOLS_INVALID');
  const subroots = [
    'otel-dotnet-auto-1.17.0/dist'
  ];
  const required = [
    'otel-dotnet-auto-1.17.0/dist/LICENSE',
    'otel-dotnet-auto-1.17.0/dist/VERSION',
    'otel-dotnet-auto-1.17.0/dist/net/OpenTelemetry.AutoInstrumentation.StartupHook.dll',
    'otel-dotnet-auto-1.17.0/dist/win-x64/OpenTelemetry.AutoInstrumentation.Native.dll',
    'otel-dotnet-auto-1.17.0/dist/win-x86/OpenTelemetry.AutoInstrumentation.Native.dll'
  ];
  const files = [];
  const hashes = {};
  let bytes = 0;
  function walkSub(dir, relPrefix) {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = `${relPrefix}/${name}`;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error('TRACE_OBSERVE_TOOLS_INVALID');
      if (stat.isDirectory()) {
        walkSub(full, rel);
      } else if (stat.isFile()) {
        const content = fs.readFileSync(full);
        assertTraceMapTextPrivate(rel, content);
        const sha = crypto.createHash('sha256').update(content).digest('hex');
        files.push(rel);
        hashes[rel] = sha;
        bytes += stat.size;
      } else {
        throw new Error('TRACE_OBSERVE_TOOLS_INVALID');
      }
    }
  }
  for (const sub of subroots) {
    const subFull = path.join(candidateRoot, sub);
    if (!fs.existsSync(subFull) || fs.lstatSync(subFull).isSymbolicLink()) {
      throw new Error('TRACE_OBSERVE_TOOLS_INVALID');
    }
    walkSub(subFull, sub);
  }
  for (const req of required) {
    if (!files.includes(req)) throw new Error('TRACE_OBSERVE_TOOLS_INVALID');
  }
  return { root: candidateRoot, files: files.sort(), hashes, bytes };
}

export function verifyAndCollectPilotFiles(pilotDir) {
  if (!pilotDir || !fs.existsSync(pilotDir)) {
    packageStop();
  }
  const resolved = path.resolve(pilotDir);
  if (fs.lstatSync(resolved).isSymbolicLink()) packageStop();

  const runtimeLogs = path.join(resolved, 'logs');
  if (fs.existsSync(runtimeLogs)) {
    try {
      fs.rmSync(runtimeLogs, { recursive: true, force: true });
    } catch { /* ignore */ }
  }

  const versionPath = path.join(resolved, 'VERSION.json');
  if (!fs.existsSync(versionPath)) packageStop();
  let version;
  try {
    version = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  } catch { packageStop(); }
  if (!version || !version.pilotVersion || !shaPattern.test(version.packageContentSha256 ?? '')) {
    packageStop();
  }

  const required = [
    'START_TRACE_PILOT.cmd',
    'START_TRACE_BROWSER.cmd',
    'README-FIRST.txt',
    'VERSION.json',
    'pilot/browser/TRACE_BROWSER.exe',
    'pilot/runtime/pilot-cli.mjs',
    'pilot/windows/Start-TracePilot.ps1',
    'packages/multi-repo-workspace/src/index.js',
    'node_modules/typescript/lib/typescript.js'
  ];
  for (const req of required) {
    const full = path.join(resolved, req);
    if (!fs.existsSync(full)) {
      throw new Error(`Pilot gerekli dosya bulunamadi: ${req}`);
    }
  }

  const files = [];
  function scan(current, rel = '') {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name);
      const relative = rel ? `${rel}/${name}` : name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) packageStop();
      if (stat.isDirectory()) {
        if (!PILOT_ALLOWED_PREFIXES.some(p => p.startsWith(`${relative}/`) || `${relative}/`.startsWith(p))) {
          throw new Error(`Allow-list disi pilot klasoru: ${relative}`);
        }
        if (/(?:^|\/)(?:tests?|__tests__|fixtures?|demo-apps?|test-results|\.git)(?:\/|$)/iu.test(relative)) {
          throw new Error(`Pilot yasakli klasor tespit edildi: ${relative}`);
        }
        if (relative === 'pilot/extension/src' || relative.startsWith('pilot/extension/src/')) {
          throw new Error(`Pilot kaynak klasoru tespit edildi: ${relative}`);
        }
        scan(full, relative);
      } else if (stat.isFile()) {
        if (!PILOT_ALLOWED_ROOT_FILES.includes(relative) &&
            !PILOT_ALLOWED_PREFIXES.some(p => relative.startsWith(p))) {
          throw new Error(`Allow-list disi pilot dosyasi: ${relative}`);
        }
        if (/(?:^|\/)(?:tests?|__tests__|fixtures?|demo-apps?|test-results|\.git)(?:\/|$)/iu.test(relative) && !relative.endsWith('.gitkeep')) {
          throw new Error(`Pilot yasakli dosya tespit edildi: ${relative}`);
        }
        if (relative.endsWith('.cs') && !PILOT_DYNAMIC_ROSLYN_CS_FILES.includes(relative)) {
          throw new Error(`Allow-list disi C# kaynak dosyasi: ${relative}`);
        }
        files.push(relative);
      } else {
        packageStop();
      }
    }
  }
  scan(resolved);
  return { pilotDir: resolved, files: files.sort(), version };
}

function regularFile(root, filename) {
  let current = path.resolve(root);
  for (const part of filename.split('/')) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) packageStop();
  }
  if (!fs.statSync(current).isFile()) packageStop();
  return current;
}

// Copy a measured package; never publish, rebuild or reuse a matrix for different bytes.
export function verifyWitnessInput({ witnessDir, witnessPin, runtimeMatrix, witnessSourceCommit }) {
  try {
    if (!witnessDir || !shaPattern.test(witnessPin ?? '')) packageStop();
    if (fs.lstatSync(witnessDir).isSymbolicLink()) packageStop();
    const manifestPath = regularFile(witnessDir, 'integrity.json');
    if (computeFileSha256(manifestPath) !== witnessPin) packageStop();
    const integrity = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (integrity.protocol !== 1 || integrity.hookTfm !== 'net5.0' ||
        !Array.isArray(integrity.runtimeAcceptance) ||
        Object.keys(integrity).sort().join(',') !== 'hook,hookTfm,protocol,receiver,runtimeAcceptance') packageStop();
    for (const [component, filename] of [['hook', WITNESS_FILES[1]], ['receiver', WITNESS_FILES[2]]]) {
      const entry = integrity[component];
      if (!entry || entry.file !== filename || !shaPattern.test(entry.sha256) ||
          !/^[a-f0-9-]{36}$/u.test(entry.mvid) ||
          Object.keys(entry).sort().join(',') !== 'file,mvid,sha256' ||
          computeFileSha256(regularFile(witnessDir, filename)) !== entry.sha256) packageStop();
    }
    for (const filename of WITNESS_FILES) regularFile(witnessDir, filename);
    let matrixBytes = Buffer.from('[]\n');
    if (integrity.runtimeAcceptance.length > 0) {
      try {
        if (!runtimeMatrix || !/^[a-f0-9]{40}$/u.test(witnessSourceCommit ?? '')) matrixStop();
        matrixBytes = fs.readFileSync(runtimeMatrix);
        const rows = JSON.parse(matrixBytes);
        if (!Array.isArray(rows) || rows.length !== 5 ||
            [...integrity.runtimeAcceptance].sort().join(',') !== '5,6,7,8,9' ||
            !integrity.runtimeAcceptance.every(Number.isInteger)) matrixStop();
        const clrs = [];
        for (const row of rows) {
          if (!Number.isInteger(row.clr) || row.clr < 5 || row.clr > 9 ||
              row.control !== `S1-P0${row.clr - 4}` || row.sourceCommit !== witnessSourceCommit ||
              row.state !== 'PASS' || row.code !== 'RW_S1_REAL_RUNTIME_SMOKE' || row.exit !== 0 ||
              row.hookSha256 !== integrity.hook.sha256 || row.receiverSha256 !== integrity.receiver.sha256) matrixStop();
          clrs.push(row.clr);
        }
        if (clrs.sort().join(',') !== '5,6,7,8,9') matrixStop();
      } catch { matrixStop(); }
    } else if (runtimeMatrix || witnessSourceCommit) {
      // Pending packages do not acquire acceptance from an unrelated smoke/matrix.
      matrixStop();
    }
    return { integrity, matrixBytes, pin: witnessPin, sourceCommit: witnessSourceCommit ?? null };
  } catch (error) {
    if (error.message === 'TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE') throw error;
    packageStop();
  }
}

function packageFiles(root, prefix = '', allowedList = PACKAGE_ALLOW_LIST) {
  const files = [];
  for (const name of fs.readdirSync(path.join(root, prefix))) {
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = fs.lstatSync(path.join(root, relative));
    if (stat.isSymbolicLink()) packageStop();
    if (stat.isDirectory()) {
      if (!allowedList.some(f => f.startsWith(`${relative}/`))) packageStop();
      files.push(...packageFiles(root, relative, allowedList));
    } else if (stat.isFile()) files.push(relative);
    else packageStop();
  }
  return files.sort();
}

export function computeFileSha256(filePath) {
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function getSourceCommit(repoDir = __dirname) {
  if (/^[a-f0-9]{40}$/iu.test(process.env.GIT_COMMIT ?? '')) {
    return process.env.GIT_COMMIT.trim();
  }
  try {
    const stdout = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return stdout.trim();
  } catch {
    return 'UNKNOWN';
  }
}

export function buildManifest(filesMap, commitSha) {
  const sortedFiles = {};
  const entries = [];
  for (const filename of Object.keys(filesMap).sort()) {
    sortedFiles[filename] = filesMap[filename];
    entries.push({
      file: filename,
      sha256: filesMap[filename]
    });
  }

  return {
    source_commit: commitSha || 'UNKNOWN',
    created_at: new Date().toISOString(),
    files: sortedFiles,
    entries
  };
}

export function createZipArchive(sourceDir, zipPath, fileList = PACKAGE_ALLOW_LIST) {
  if (fileList.some(f => /[\r\n\x00]/u.test(f))) throw new Error('BANK_TRACE_ZIP_FILES_INVALID');
  const listDir = fs.mkdtempSync(path.join(tmpdir(), 'trace-zip-list-'));
  const listPath = path.join(listDir, 'files.txt');
  fs.writeFileSync(listPath, fileList.join('\n') + '\n', 'utf8');
  try {
  const targetZipDir = path.dirname(path.resolve(zipPath));
  if (!fs.existsSync(targetZipDir)) {
    fs.mkdirSync(targetZipDir, { recursive: true });
  }
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  // 1. Windows native tar.exe dene (Windows 10+ / Server 2019+)
  try {
    execFileSync(nativeTar, ['-a', '-cf', path.resolve(zipPath), '-C', path.resolve(sourceDir), '-T', listPath], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return path.resolve(zipPath);
  } catch (tarErr) {
    // 2. PowerShell Compress-Archive yedegi
    try {
      const escapedDir = path.resolve(sourceDir).replace(/'/g, "''");
      const escapedZip = path.resolve(zipPath).replace(/'/g, "''");
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
      const escapedList = listPath.replace(/'/g, "''");
      const psCommand = `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
        `$z=[System.IO.Compression.ZipFile]::Open('${escapedZip}', 'Create'); try { ` +
        `foreach($n in (Get-Content -LiteralPath '${escapedList}' -Encoding UTF8)) { [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, ` +
        `(Join-Path '${escapedDir}' $n), $n, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null } } finally { $z.Dispose() }`;
      execFileSync('powershell.exe', ['-NoProfile', '-Command', psCommand], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      return path.resolve(zipPath);
    } catch (psErr) {
      throw new Error('BANK_TRACE_ZIP_FAILED');
    }
  }
  } finally { fs.unlinkSync(listPath); fs.rmdirSync(listDir); }
}

export function listZipEntries(zipPath) {
  const resolved = path.resolve(zipPath);
  if (!fs.existsSync(resolved)) {
    throw new Error('BANK_TRACE_ZIP_NOT_FOUND');
  }
  try {
    const stdout = execFileSync(nativeTar, ['-tf', resolved], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return stdout
      .split(/\r?\n/)
      .map(s => s.trim().replace(/^\.\//, ''))
      .filter(Boolean)
      .sort();
  } catch {
    const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::OpenRead('${resolved.replace(/'/g, "''")}').Entries.FullName`;
    const stdout = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return stdout
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
      .sort();
  }
}

export function pack(options = {}) {
  const sourceDir = options.sourceDir ? path.resolve(options.sourceDir) : __dirname;
  const explicitWitness = Boolean(options.witnessDir || process.env.TRACE_BANK_WITNESS_PACKAGE);
  const defaultCertifiedWitness = path.resolve(__dirname, '../../pilot/runtime-witness/certified');
  const useCertifiedWitness = !explicitWitness && fs.existsSync(path.join(defaultCertifiedWitness, 'integrity.json'));
  const witnessDir = explicitWitness
    ? path.resolve(options.witnessDir || process.env.TRACE_BANK_WITNESS_PACKAGE)
    : useCertifiedWitness
      ? defaultCertifiedWitness
      : path.resolve(path.join(__dirname, '../../pilot/runtime-witness/dist'));
  const witness = verifyWitnessInput({
    witnessDir,
    witnessPin: options.witnessPin || process.env.TRACE_RW_PACKAGE_PIN ||
      (useCertifiedWitness ? computeFileSha256(path.join(defaultCertifiedWitness, 'integrity.json')) : undefined),
    runtimeMatrix: options.runtimeMatrix || process.env.TRACE_BANK_RUNTIME_MATRIX ||
      (useCertifiedWitness && fs.existsSync(path.join(defaultCertifiedWitness, 'runtime-matrix.json'))
        ? path.join(defaultCertifiedWitness, 'runtime-matrix.json') : undefined),
    witnessSourceCommit: options.witnessSourceCommit || process.env.TRACE_BANK_WITNESS_SOURCE_COMMIT ||
      (useCertifiedWitness ? '5e613c2bb39fb06d48e706b174b6f1ac83f0db97' : undefined)
  });

  const includePilot = options.includePilot !== undefined
    ? Boolean(options.includePilot)
    : Boolean(options.pilotDir);

  let pilot = null;
  if (includePilot) {
    const candidatePilotDir = ensurePilotPackage(options.pilotDir);
    pilot = verifyAndCollectPilotFiles(candidatePilotDir);
  }
  const effectiveTraceMapDir = options.traceMapDir
    ? options.traceMapDir
    : (options.includeTraceMap ? ensureTraceMapPackage(null) : null);
  const traceMap = effectiveTraceMapDir ? verifyTraceMapInput(effectiveTraceMapDir) : null;
  if (traceMap && !includePilot) throw new Error('TRACE_MAP_PILOT_REQUIRED');
  const includeObserveTools = options.includeObserveTools !== undefined
    ? Boolean(options.includeObserveTools)
    : Boolean(traceMap);
  const observeTools = includeObserveTools ? verifyObserveToolsInput(options.toolsExtDir) : null;
  const currentAllowList = Object.freeze([
    ...PACKAGE_ALLOW_LIST,
    ...(pilot?.files || []),
    ...(traceMap ? traceMap.files.map(f => 'trace-map/' + f) : []),
    ...(observeTools ? observeTools.files.map(f => 'tools-ext/' + f) : [])
  ].sort());

  // 1. Gerekli dosyalarin varligini denetle
  for (const filename of REQUIRED_FILES) {
    const fullPath = path.join(sourceDir, filename);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Gerekli dosya bulunamadi: ${filename}`);
    }
  }

  // 2. Hedef klasor ve zip yolunu belirle
  let distDir;
  let zipPath;

  if (options.outDir) {
    distDir = path.resolve(options.outDir);
    zipPath = options.zipPath !== undefined
      ? (options.zipPath ? path.resolve(options.zipPath) : null)
      : (options.noZip ? null : path.join(path.dirname(distDir), `${path.basename(distDir)}.zip`));
  } else {
    const distRoot = options.distDir ? path.resolve(options.distDir) : path.join(sourceDir, 'dist');
    distDir = path.join(distRoot, 'bank-measure');
    zipPath = options.noZip
      ? null
      : (options.zipPath ? path.resolve(options.zipPath) : path.join(distRoot, 'bank-measure.zip'));
  }

  // Refuse source/destination overlap before any deletion or copy.
  const overlaps = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
  if (distDir.toLowerCase() === sourceDir.toLowerCase() || sourceDir.toLowerCase().startsWith(distDir.toLowerCase() + path.sep) ||
      overlaps(distDir.toLowerCase(), witnessDir.toLowerCase())) packageStop();
  if (includePilot && overlaps(distDir.toLowerCase(), pilot.pilotDir.toLowerCase())) packageStop();
  if (traceMap && (overlaps(distDir.toLowerCase(), traceMap.root.toLowerCase()) || zipPath && overlaps(path.resolve(zipPath).toLowerCase(), traceMap.root.toLowerCase()))) packageStop();
  if (zipPath && (path.resolve(zipPath).toLowerCase().startsWith(witnessDir.toLowerCase() + path.sep) ||
      path.resolve(zipPath).toLowerCase().startsWith(sourceDir.toLowerCase() + path.sep) &&
        !path.resolve(zipPath).toLowerCase().startsWith(path.join(sourceDir, 'dist').toLowerCase() + path.sep) ||
      path.resolve(zipPath).toLowerCase().startsWith(distDir.toLowerCase() + path.sep))) packageStop();
  if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir, { recursive: true });
  } else {
    if (fs.lstatSync(distDir).isSymbolicLink()) packageStop();
    // Preserve unrelated operator files; do not recursively erase an arbitrary output directory.
    for (const item of packageFiles(distDir, '', currentAllowList)) if (!currentAllowList.includes(item)) packageStop();
  }

  // 3. Dosyalari kopyala ve hash'lerini hesapla
  const fileHashes = {};
  for (const filename of REQUIRED_FILES) {
    const src = path.join(sourceDir, filename);
    const dest = path.join(distDir, filename);
    fs.copyFileSync(src, dest);
    fileHashes[filename] = computeFileSha256(dest);
  }
  for (const filename of WITNESS_FILES) {
    const dest = path.join(distDir, 'runtime-witness', filename);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(regularFile(witnessDir, filename), dest);
    fileHashes[`runtime-witness/${filename}`] = computeFileSha256(dest);
  }
  const matrixName = 'runtime-witness/runtime-matrix.json';
  fs.writeFileSync(path.join(distDir, matrixName), witness.matrixBytes);
  fileHashes[matrixName] = computeFileSha256(path.join(distDir, matrixName));
  // Revalidate destination bytes; source changes during copy cannot produce a valid package.
  verifyWitnessInput({ witnessDir: path.join(distDir, 'runtime-witness'), witnessPin: witness.pin,
    runtimeMatrix: witness.integrity.runtimeAcceptance.length ? path.join(distDir, matrixName) : undefined,
    witnessSourceCommit: witness.sourceCommit || undefined });

  if (includePilot) {
    for (const filename of pilot.files) {
      const src = path.join(pilot.pilotDir, filename);
      const dest = path.join(distDir, filename);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      fileHashes[filename] = computeFileSha256(dest);
    }
  }

  if (traceMap) {
    for (const filename of traceMap.files) {
      const dest = path.join(distDir, 'trace-map', filename);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(traceMap.root, filename), dest);
      const hash = computeFileSha256(dest);
      if (hash !== traceMap.hashes[filename]) throw new Error('TRACE_MAP_PACKAGE_CHANGED');
      fileHashes['trace-map/' + filename] = hash;
    }
  }

  if (observeTools) {
    for (const filename of observeTools.files) {
      const dest = path.join(distDir, 'tools-ext', filename);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(observeTools.root, filename), dest);
      const hash = computeFileSha256(dest);
      if (hash !== observeTools.hashes[filename]) throw new Error('TRACE_OBSERVE_TOOLS_CHANGED');
      fileHashes['tools-ext/' + filename] = hash;
    }
  }

  // 4. SBOM.cdx.json (CycloneDX 1.5) ve MANIFEST.json olustur ve kaydet
  const commitSha = options.sourceCommit || getSourceCommit(sourceDir);
  const productVersion = JSON.parse(fs.readFileSync(path.join(sourceDir, 'version.json'), 'utf8')).version;
  const sbomPath = path.join(distDir, SBOM_FILENAME);
  fs.writeFileSync(sbomPath, JSON.stringify(buildSbom({ distDir, fileHashes, productVersion, sourceCommit: commitSha, createdAt: new Date().toISOString() }), null, 2) + String.fromCharCode(10), 'utf8');
  fileHashes[SBOM_FILENAME] = computeFileSha256(sbomPath);
  const manifest = buildManifest(fileHashes, commitSha);
  if (traceMap) manifest.traceMapPackage = { engineCommit: traceMap.engineCommit, fileCount: traceMap.files.length, manifestSha256: traceMap.hashes['manifest.json'] };
  if (observeTools) {
    manifest.observeToolsPackage = {
      otelDotnetAutoVersion: '1.17.0',
      otlpReceiver: 'trace-node-otlp-http',
      fileCount: observeTools.files.length,
      totalBytes: observeTools.bytes
    };
  }
  manifest.witnessPackage = { integritySha256: witness.pin,
    hookSha256: witness.integrity.hook.sha256, receiverSha256: witness.integrity.receiver.sha256,
    runtimeAcceptance: [...witness.integrity.runtimeAcceptance],
    matrixSourceCommit: witness.sourceCommit,
    matrixSha256: fileHashes[matrixName],
    capability: witness.integrity.runtimeAcceptance.length ? 'RW_S1_RUNTIME_CAPABILITY_PASS' : 'RW_S1_RUNTIME_ACCEPTANCE_PENDING' };
  if (includePilot) {
    manifest.pilotPackage = {
      version: pilot.version.pilotVersion || '2.0.0-dev',
      packageContentSha256: pilot.version.packageContentSha256,
      fileCount: pilot.files.length
    };
  }
  const manifestPath = path.join(distDir, MANIFEST_FILENAME);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 5. Klasor icerigi allow-list denetimi (fazla dosya yok, fail-closed)
  const actualFiles = packageFiles(distDir, '', currentAllowList);
  for (const f of actualFiles) {
    if (!currentAllowList.includes(f)) {
      throw new Error(`Allow-list disi dosya tespit edildi: ${f}`);
    }
  }
  if (actualFiles.length !== currentAllowList.length) {
    throw new Error(`Paket dosya sayisi uyusmuyor: beklenen ${currentAllowList.length}, gerceklesen ${actualFiles.length}`);
  }

  // Boyut denetimi (fail-closed)
  let totalBytes = 0;
  for (const f of actualFiles) {
    totalBytes += fs.statSync(path.join(distDir, f)).size;
  }
  if (includePilot) {
    if (totalBytes < 50 * 1024 * 1024 || totalBytes > 350 * 1024 * 1024 + (traceMap?.bytes || 0) + (observeTools?.bytes || 0)) {
      sizeStop();
    }
  } else {
    if (totalBytes > 10 * 1024 * 1024) {
      sizeStop();
    }
  }

  // 6. ZIP olustur (istenmisse)
  if (!options.noZip && zipPath) {
    createZipArchive(distDir, zipPath, currentAllowList);
    const zipSize = fs.statSync(zipPath).size;
    if (includePilot) {
      if (zipSize < 20 * 1024 * 1024 || zipSize > 150 * 1024 * 1024 + (traceMap?.bytes || 0) + (observeTools?.bytes || 0)) {
        sizeStop();
      }
    } else {
      if (zipSize > 5 * 1024 * 1024) {
        sizeStop();
      }
    }
    const zipEntries = listZipEntries(zipPath);
    for (const entry of zipEntries) {
      if (!currentAllowList.includes(entry)) {
        throw new Error(`ZIP icinde allow-list disi dosya tespit edildi: ${entry}`);
      }
    }
    if (zipEntries.length !== currentAllowList.length) {
      throw new Error(`ZIP dosya sayisi uyusmuyor: beklenen ${currentAllowList.length}, gerceklesen ${zipEntries.length}`);
    }
  }

  return {
    ok: true,
    distDir,
    zipPath: (!options.noZip && zipPath) ? zipPath : null,
    manifestPath,
    source_commit: commitSha,
    manifest,
    files: currentAllowList
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isDirectExecution()) {
  const args = process.argv.slice(2);
  let outDir = null;
  let zipPath = null;
  let noZip = false;
  let includePilot = true;
  let noTraceMap = false;
  let pilotDir = null;
  let traceMapDir = null;
  const witnessOptions = {};

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out' || a === '--dist') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { process.stderr.write('Gecersiz parametre.\n'); process.exit(2); }
      outDir = args[++i];
    } else if (a === '--zip') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { process.stderr.write('Gecersiz parametre.\n'); process.exit(2); }
      zipPath = args[++i];
    } else if (a === '--trace-map-dir') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { process.stderr.write('Gecersiz parametre.\n'); process.exit(2); }
      traceMapDir = args[++i];
    } else if (a === '--no-trace-map') {
      noTraceMap = true;
    } else if (a === '--no-zip') {
      noZip = true;
    } else if (a === '--no-pilot') {
      includePilot = false;
    } else if (a === '--pilot-package' || a === '--pilot-dir') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { process.stderr.write('Gecersiz parametre.\n'); process.exit(2); }
      pilotDir = args[++i];
      includePilot = true;
    } else if (['--witness-package', '--witness-pin', '--runtime-matrix', '--witness-source-commit'].includes(a)) {
      const key = { '--witness-package': 'witnessDir', '--witness-pin': 'witnessPin',
        '--runtime-matrix': 'runtimeMatrix', '--witness-source-commit': 'witnessSourceCommit' }[a];
      if (!args[i + 1] || args[i + 1].startsWith('--')) { process.stderr.write('Gecersiz parametre.\n'); process.exit(2); }
      witnessOptions[key] = args[++i];
    } else if (a === '--help' || a === '-h') {
      process.stdout.write('Kullanim: node pack-zip.mjs [--witness-package <paket> --witness-pin <SHA256>] [--runtime-matrix <json> --witness-source-commit <SHA>] [--pilot-package <klasor>] [--trace-map-dir <hazir-motor-paketi>] [--no-trace-map] [--no-pilot] [--out <klasor>] [--zip <arsiv.zip>] [--no-zip]\n');
      process.exit(0);
    } else if (!a.startsWith('--') && !outDir) {
      outDir = a;
    } else {
      process.stderr.write('Gecersiz parametre.\n');
      process.exit(2);
    }
  }

  const includeTraceMap = includePilot && !noTraceMap && (Boolean(traceMapDir) || !witnessOptions.witnessDir);

  try {
    const result = pack({ outDir, zipPath, noZip, includePilot, includeTraceMap, pilotDir, traceMapDir, ...witnessOptions });
    process.stdout.write('Banka olcum paketi basariyla olusturuldu.\n');
    process.stdout.write(`Kaynak commit: ${result.source_commit}\n`);
    process.stdout.write(`${result.manifest.witnessPackage.capability}\n`);
    if (result.manifest.pilotPackage) {
      process.stdout.write(`Pilot paketi: ${result.manifest.pilotPackage.version} (${result.manifest.pilotPackage.fileCount} dosya)\n`);
    }
    if (result.manifest.traceMapPackage) {
      process.stdout.write(`Trace-map paketi: ${result.manifest.traceMapPackage.engineCommit} (${result.manifest.traceMapPackage.fileCount} dosya)\n`);
    }
    process.stdout.write(`Paketlenen dosyalar (${result.files.length}/${result.files.length}):\n`);
    for (const f of result.files) {
      const sha = result.manifest.files[f] || '(manifest)';
      process.stdout.write(`  - ${f} (${sha.slice(0, 12)}...)\n`);
    }
    process.exit(0);
  } catch (err) {
    if (err.message && err.message.startsWith('Hata: Pilot paketi bulunamadi')) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    const safeCode = /^(?:TRACE_STOPPED_RW_S1_(?:PACKAGE_PIN|MATRIX_PROVENANCE)|BANK_TRACE_ZIP_(?:FAILED|NOT_FOUND)|TRACE_STOPPED_PACKAGE_SIZE_LIMIT)$/u.test(err.message)
      ? err.message : 'BANK_TRACE_PACK_FAILED';
    process.stderr.write(`Paketleme hatasi: ${safeCode}\n`);
    process.exit(1);
  }
}
