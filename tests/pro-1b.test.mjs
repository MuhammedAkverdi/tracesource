import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  copyFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { MEASURE_TOOL_META } from '../tools/bank-measure/measure.mjs';
import { REQUIRED_FILES } from '../tools/bank-measure/pack-zip.mjs';
import { confMapMessages } from '../packages/cli/src/conf-map-messages.js';
import { evaluateCompatibility } from '../pilot/diagnostics/compatibility.mjs';
import { countsOnlySummary } from '../pilot/runtime/trace-map-source.mjs';
import { clickSummaryText } from '../pilot/runtime/trace-click-summary.mjs';
import { exportSummary } from '../packages/cli/src/trace-map-report.js';
import { PREPARE_COMMAND, resolveTestPackage, skipMessage } from './fixtures/test-env.mjs';

const repoRoot = resolve('.');
// Paket: TRACE_TEST_PKG_DIR ya da `node scripts/test-prepare.mjs` ile kurulan .trace/test-pkg.
// Baska worktree'lerin bayat ../orchestrator/*-pkg dizinlerine DUSMEZ; HEAD ile eslesmeyen paket FAIL.
const pkg = resolveTestPackage();
const pkgDir = pkg.dir;
const pkgMissingSkip = pkg.state === 'MISSING' && skipMessage(pkg.reason);

// true: paket kullanilabilir. MISSING: sessiz gecis yerine acik SKIP satiri. STALE: FAIL.
function usePackage(t) {
  if (pkg.state === 'STALE') assert.fail(`Bayat paket (${pkgDir}): ${pkg.reason}. Yeniden kur: ${PREPARE_COMMAND}`);
  if (pkg.state === 'MISSING') {
    t.diagnostic(pkgMissingSkip);
    return false;
  }
  return true;
}
const FORBIDDEN_INTERNAL_NOTES = /\bDEVAM\s*\d+\b|\bR4[79]\b|gate-run|bank-twin|\bsprint\b|test-only/iu;

function walkFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, base));
    else if (entry.isFile()) out.push(relative(base, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

test('PRO-1b.1: tek musteri kilavuzu KILAVUZ.md, 10 satirlik README-FIRST.txt ve paketteki tum .md/.txt dosyalarinda ic not (DEVAM N, R47/R49, gate-run, bank-twin, sprint, test-only) 0', (t) => {
  const kilavuz = readFileSync(join(repoRoot, 'tools/bank-measure/KILAVUZ.md'), 'utf8');
  for (const heading of [
    '## 1. Ne Yapar?',
    '## 2. Sistem Gereksinimleri',
    '## 3. Kullanım — TRACE.cmd dosyasına çift tıklayın',
    '## 4. Sonuçları Okuma',
    '## 5. Gizlilik ve Dışarı Dönüş',
    '## 6. Sorun Giderme ve Hata Kodları Tablosu',
    '## 7. Kaldırma ve Temizlik',
    '## 8. Gözlem Modu'
  ]) {
    assert.ok(kilavuz.includes(heading), `KILAVUZ.md icinde baslik eksik: ${heading}`);
  }
  assert.ok(kilavuz.includes('Gozlem modu'), 'KILAVUZ.md icinde Gozlem modu gecmeli');
  const primaryUsage = kilavuz.split('## 3. ')[1].split('## 4. ')[0];
  assert.doesNotMatch(primaryUsage, /RUN_TRACE_MAP|START_TRACE_PILOT|START_TRACE_BROWSER|TRACE_GOZLEM/);

  const readmeFirst = readFileSync(join(repoRoot, 'tools/bank-measure/README-FIRST.txt'), 'utf8')
    .trim()
    .split(/\r?\n/u);
  assert.equal(readmeFirst.length, 10, `README-FIRST.txt tam 10 satir olmali, bulunan: ${readmeFirst.length}`);
  assert.ok(readmeFirst.some(l => l.includes('KILAVUZ.md')), 'README-FIRST.txt KILAVUZ.md dosyasina yonlendirmeli');

  // Check all confMapMessages have 0 R47/R49 internal codes
  for (const [code, msg] of Object.entries(confMapMessages)) {
    assert.doesNotMatch(msg, FORBIDDEN_INTERNAL_NOTES, `confMapMessages[${code}] ic not iceriyor: ${msg}`);
  }

  // Check all .md/.txt files in tools/bank-measure
  for (const f of readdirSync(join(repoRoot, 'tools/bank-measure'))) {
    if (!/\.(?:md|txt)$/iu.test(f)) continue;
    const content = readFileSync(join(repoRoot, 'tools/bank-measure', f), 'utf8');
    assert.doesNotMatch(content, FORBIDDEN_INTERNAL_NOTES, `tools/bank-measure/${f} ic not iceriyor`);
  }

  // If package directory exists, verify every .md and .txt file inside it has 0 internal notes and no duplicate user guides
  if (usePackage(t)) {
    const pkgFiles = walkFiles(pkgDir);
    for (const removedDoc of [
      'trace-map/README.md',
      'trace-map/KILAVUZ-TRACE-MAP.md',
      'trace-map/conf-map-schema.md',
      'packages/cross-language-contracts/README.md',
      'packages/csharp-dotnet-adapter/README.md',
      'packages/javascript-typescript-adapter/README.md',
      'packages/language-adapter-sdk/README.md',
      'packages/multi-repo-workspace/README.md'
    ]) {
      assert.equal(pkgFiles.includes(removedDoc), false, `Mukerrer/ic kilavuz pakette bulunmamali: ${removedDoc}`);
    }
    const textFiles = pkgFiles.filter(f => /\.(?:md|txt)$/iu.test(f));
    assert.ok(textFiles.length >= 6, 'Pakette en az 6 temel .md/.txt dosyasi olmali');
    for (const rel of textFiles) {
      const text = readFileSync(join(pkgDir, rel), 'utf8');
      assert.doesNotMatch(text, FORBIDDEN_INTERNAL_NOTES, `Paket dosyasi ${rel} icinde yasakli ic not bulundu`);
    }
  }
});

test('PRO-1b.2: eski/hatali komutlar duzeltildi (--launch-profile yok, emekli Chrome eklentisi yok, Chrome/Edge zorunlulugu yok, RUN.cmd gomulu node kullanir)', () => {
  const kilavuz = readFileSync(join(repoRoot, 'tools/bank-measure/KILAVUZ.md'), 'utf8');
  assert.equal(kilavuz.includes('--launch-profile'), false, 'KILAVUZ.md reddedilen --launch-profile bayragini icermemeli');
  assert.ok(kilavuz.includes('--role WEB --project'), 'KILAVUZ.md gercek S1 argumanlarini gostermeli');

  const pilotPs1 = readFileSync(join(repoRoot, 'pilot/windows/Start-TracePilot.ps1'), 'utf8');
  assert.equal(pilotPs1.includes('chrome://extensions'), false, 'Start-TracePilot.ps1 emekli Chrome eklentisi adimini icermemeli');
  assert.equal(pilotPs1.includes('Paketlenmemis oge yukle'), false, 'Start-TracePilot.ps1 Load unpacked adimini icermemeli');
  assert.equal(pilotPs1.includes('TRACE NEXT INTERACTION'), false, 'Start-TracePilot.ps1 NEXT INTERACTION adimini icermemeli');
  assert.ok(pilotPs1.includes('START_TRACE_BROWSER.cmd'), 'Start-TracePilot.ps1 START_TRACE_BROWSER.cmd akisina yonlendirmeli');

  // compatibility.mjs does not block when Chrome/Edge is absent on the machine
  const compat = evaluateCompatibility({
    machine: {
      git: { available: true },
      node: { available: true },
      dotnet: { available: true },
      csharpToolchain: { available: true },
      browser: { available: false, executables: [] }
    },
    repositories: [{
      path: 'C:\\repo',
      clean: true,
      head: 'a'.repeat(40),
      frontend: { language: 'javascript', framework: 'UNKNOWN', confidence: 'UNKNOWN' },
      backend: { isDotnet: true, targetFramework: 'net8.0', hasHttpClient: true, persistence: { kind: 'EF_CORE' } },
      openApiContracts: []
    }],
    gitErrors: []
  }, { csharpEngineHealthy: true });
  assert.equal(compat.status, 'PILOT_READY');
  assert.equal(compat.reasons.includes('PILOT_BROWSER_NOT_FOUND'), false);
  assert.equal(compat.checks.browserIntegration, true);

  // RUN.cmd uses bundled node.exe when present even if PATH has no system node
  if (process.platform === 'win32') {
    const tmp = mkdtempSync(join(tmpdir(), 'trace-pro1b-runcmd-'));
    try {
      const pkg = join(tmp, 'pkg');
      const repo = join(tmp, 'repo');
      mkdirSync(join(pkg, 'trace-map', 'runtime', 'node'), { recursive: true });
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, 'App.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
      for (const f of ['RUN.cmd', 'preflight.mjs', 'measure.mjs', 'jquery-catalog.json', 'version.json']) {
        copyFileSync(join(repoRoot, 'tools/bank-measure', f), join(pkg, f));
      }
      copyFileSync(process.execPath, join(pkg, 'trace-map', 'runtime', 'node', 'node.exe'));

      const noNodePath = (process.env.PATH || process.env.Path || '')
        .split(';')
        .filter(p => !/nodejs/iu.test(p))
        .join(';');
      const run = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', join(pkg, 'RUN.cmd'), repo], {
        cwd: tmp,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, PATH: noNodePath, Path: noNodePath }
      });
      assert.equal(run.status, 0, `RUN.cmd gomulu node ile calismali: ${run.stdout}\n${run.stderr}`);
      assert.ok(existsSync(join(tmp, 'measurement.json')));
      assert.ok(existsSync(join(tmp, 'OWNER-OZET.txt')));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('PRO-1b.3: tek surum kaynagi (1.8.0), TRACE_BROWSER.exe AssemblyInfo ve tek MOTOR_SHA bicimi', (t) => {
  const versionMeta = JSON.parse(readFileSync(join(repoRoot, 'tools/bank-measure/version.json'), 'utf8'));
  assert.equal(versionMeta.version, '1.8.0');
  assert.equal(versionMeta.company, 'TRACE');
  assert.equal(versionMeta.product, 'TRACE');
  assert.equal(MEASURE_TOOL_META.version, versionMeta.version);

  const sha = 'ae41644fb63ef3d495f67a46b95e8698efdb60c9';
  const scanOzet = countsOnlySummary(exportSummary({
    total: 5,
    highConfidence: 2,
    pageUnknown: 1,
    elapsedMs: 100,
    engineSha: sha,
    reasons: [],
    kinds: ['UI'],
    warnings: []
  }));
  const clickOzet = clickSummaryText(
    { TIKLAMA_SAYISI: 1, ARAMA_INDEX_ESLESMESI: 1, INCELE: 0, ZINCIR_GE_090: 1 },
    new Set(),
    sha
  );
  assert.match(scanOzet, new RegExp(`^MOTOR_SHA=${sha}$`, 'mu'));
  assert.match(clickOzet, new RegExp(`^MOTOR_SHA=${sha}$`, 'mu'));
  assert.doesNotMatch(clickOzet, /MOTOR_SHA_[1-5]=/u);

  if (usePackage(t)) {
    const pkgVersion = JSON.parse(readFileSync(join(pkgDir, 'VERSION.json'), 'utf8'));
    assert.equal(pkgVersion.pilotVersion, versionMeta.version);
    assert.equal(pkgVersion.version, versionMeta.version);
    assert.equal(pkgVersion.company, 'TRACE');
    assert.equal(pkgVersion.product, 'TRACE');

    const browserExe = join(pkgDir, 'pilot/browser/TRACE_BROWSER.exe');
    if (process.platform === 'win32' && existsSync(browserExe)) {
      const ps = spawnSync('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$v = (Get-Item -LiteralPath '${browserExe.replace(/'/g, "''")}').VersionInfo; [pscustomobject]@{ CompanyName = $v.CompanyName; ProductName = $v.ProductName; ProductVersion = $v.ProductVersion; LegalCopyright = $v.LegalCopyright } | ConvertTo-Json -Compress`
      ], { encoding: 'utf8', windowsHide: true });
      assert.equal(ps.status, 0, ps.stderr);
      const info = JSON.parse(ps.stdout.trim());
      assert.equal(info.CompanyName, 'TRACE');
      assert.equal(info.ProductName, 'TRACE');
      assert.equal(info.ProductVersion, versionMeta.version);
      assert.ok(info.LegalCopyright && info.LegalCopyright.includes('TRACE'));
    }
  }
});

test('PRO-1b.4: kurumsal dosyalar (LICENSE.txt, THIRD-PARTY-NOTICES.txt, CHANGELOG.md, DOGRULUK-VE-SINIRLAR.md, KALDIR.cmd) ve KALDIR.cmd davranisi', () => {
  for (const req of ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'CHANGELOG.md', 'DOGRULUK-VE-SINIRLAR.md', 'KALDIR.cmd']) {
    assert.ok(REQUIRED_FILES.includes(req), `${req} REQUIRED_FILES icinde olmali`);
    assert.ok(existsSync(join(repoRoot, 'tools/bank-measure', req)), `${req} tools/bank-measure icinde olmali`);
  }

  const license = readFileSync(join(repoRoot, 'tools/bank-measure/LICENSE.txt'), 'utf8');
  assert.match(license, /Tüm hakları saklıdır\s*—\s*değerlendirme lisansı/iu);

  const notices = readFileSync(join(repoRoot, 'tools/bank-measure/THIRD-PARTY-NOTICES.txt'), 'utf8');
  for (const comp of ['Node.js', 'Microsoft .NET', 'Roslyn', 'WebView2', 'TypeScript', 'Newtonsoft.Json', 'EntityFrameworkCore', 'Refit', 'OpenTelemetry .NET Automatic Instrumentation', 'Apache-2.0']) {
    assert.ok(notices.includes(comp), `THIRD-PARTY-NOTICES.txt icinde ${comp} eksik`);
  }
  assert.equal(notices.includes('OpenTelemetry Collector Contrib'), false, 'THIRD-PARTY-NOTICES.txt icinde paket disi otelcol-contrib olmamali');

  const changelog = readFileSync(join(repoRoot, 'tools/bank-measure/CHANGELOG.md'), 'utf8');
  for (const item of ['1.8.0', '1.7.0', 'cov70..75', 'M3-15', 'PRO-0']) {
    assert.ok(changelog.includes(item), `CHANGELOG.md icinde ${item} eksik`);
  }

  const dogruluk = readFileSync(join(repoRoot, 'tools/bank-measure/DOGRULUK-VE-SINIRLAR.md'), 'utf8');
  for (const item of ['WRONG CONFIRMED = 0', 'eShopOnWeb', 'nopCommerce', 'Smartstore', '40 / 40', '102 / 102', '188 / 188', 'garanti']) {
    assert.ok(dogruluk.includes(item), `DOGRULUK-VE-SINIRLAR.md icinde ${item} eksik`);
  }

  if (process.platform === 'win32') {
    const tmp = mkdtempSync(join(tmpdir(), 'trace-pro1b-kaldir-'));
    try {
      const fakePkg = join(tmp, 'pkg');
      const fakeLocalAppData = join(tmp, 'localappdata');
      const fakeCustomerRepo = join(tmp, 'customer-repo');
      mkdirSync(join(fakePkg, 'results'), { recursive: true });
      mkdirSync(join(fakePkg, 'logs'), { recursive: true });
      mkdirSync(join(fakeLocalAppData, 'TRACE', 'trace-map', 'scan-1'), { recursive: true });
      mkdirSync(fakeCustomerRepo, { recursive: true });

      copyFileSync(join(repoRoot, 'tools/bank-measure/KALDIR.cmd'), join(fakePkg, 'KALDIR.cmd'));
      writeFileSync(join(fakePkg, 'results', 'TRACE-TIKLAMA-OZET.txt'), 'TIKLAMA_SAYISI=1\n');
      writeFileSync(join(fakePkg, 'logs', 'pilot.log'), 'log\n');
      writeFileSync(join(fakePkg, 'measurement.json'), '{}\n');
      writeFileSync(join(fakePkg, 'OWNER-OZET.txt'), 'ozet\n');
      writeFileSync(join(fakeLocalAppData, 'TRACE', 'trace-map', 'scan-1', 'rapor.html'), '<html></html>');
      writeFileSync(join(fakeCustomerRepo, 'Program.cs'), 'class Program {}');

      // 1. Cancelled confirmation does NOT delete anything
      const cancelRun = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', join(fakePkg, 'KALDIR.cmd')], {
        cwd: fakePkg,
        input: 'HAYIR\r\n',
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, LOCALAPPDATA: fakeLocalAppData }
      });
      assert.equal(cancelRun.status, 1);
      assert.equal(existsSync(join(fakeLocalAppData, 'TRACE')), true);
      assert.equal(existsSync(join(fakePkg, 'results')), true);

      // 2. Confirmed cleanup deletes LOCALAPPDATA\TRACE and package outputs, leaves customer repo untouched
      const okRun = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', join(fakePkg, 'KALDIR.cmd')], {
        cwd: fakePkg,
        input: 'EVET\r\n',
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, LOCALAPPDATA: fakeLocalAppData }
      });
      assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);
      assert.equal(existsSync(join(fakeLocalAppData, 'TRACE')), false, '%LOCALAPPDATA%\\TRACE silinmeli');
      assert.equal(existsSync(join(fakePkg, 'results')), false, 'results/ silinmeli');
      assert.equal(existsSync(join(fakePkg, 'logs')), false, 'logs/ silinmeli');
      assert.equal(existsSync(join(fakePkg, 'measurement.json')), false, 'measurement.json silinmeli');
      assert.equal(existsSync(join(fakePkg, 'OWNER-OZET.txt')), false, 'OWNER-OZET.txt silinmeli');
      assert.equal(readFileSync(join(fakeCustomerRepo, 'Program.cs'), 'utf8'), 'class Program {}', 'Musteri reposuna dokunulmamali');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('PRO-1b.5: boyut optimizasyonu (<= 400 MB, ortak Roslyn DLL dizini, yalniz en/tr dil klasorleri, cift kopya yok)', { skip: pkgMissingSkip }, () => {
  assert.notEqual(pkg.state, 'STALE', `Bayat paket (${pkgDir}): ${pkg.reason}. Yeniden kur: ${PREPARE_COMMAND}`);
  const sharedDir = join(pkgDir, 'trace-map/runtime/tools/shared');
  assert.equal(existsSync(sharedDir), true, 'trace-map/runtime/tools/shared var olmali');
  for (const dll of ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll', 'Newtonsoft.Json.dll']) {
    assert.equal(existsSync(join(sharedDir, dll)), true, `Ortak DLL eksik: ${dll}`);
  }

  // Only en/tr satellite folders allowed in sharedDir
  const sharedEntries = readdirSync(sharedDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
  for (const dirName of sharedEntries) {
    assert.ok(['en', 'tr'].includes(dirName), `Gereksiz yabanci dil klasoru kalmamali: ${dirName}`);
  }

  // Individual tool folders must not duplicate Microsoft.CodeAnalysis.dll or satellite folders
  const toolsRoot = join(pkgDir, 'trace-map/runtime/tools');
  for (const entry of readdirSync(toolsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'shared') continue;
    const toolDir = join(toolsRoot, entry.name);
    assert.equal(existsSync(join(toolDir, 'Microsoft.CodeAnalysis.dll')), false, `${entry.name} icinde mukerrer Roslyn DLL olmamali`);
    const subDirs = readdirSync(toolDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
    assert.deepEqual(subDirs, [], `${entry.name} icinde dil alt klasoru olmamali`);
  }

  // No duplicate trace-map/node_modules
  assert.equal(existsSync(join(pkgDir, 'trace-map/node_modules')), false, 'trace-map/node_modules cift kopyasi olmamali');

  // Core size (excluding optional tools-ext/ OTel runtime binaries) <= 400 MB
  const allFiles = walkFiles(pkgDir);
  let coreBytes = 0;
  let observeBytes = 0;
  for (const f of allFiles) {
    const sz = statSync(join(pkgDir, f)).size;
    if (f.startsWith('tools-ext/')) observeBytes += sz;
    else coreBytes += sz;
  }
  const coreMb = coreBytes / (1024 * 1024);
  const totalMb = (coreBytes + observeBytes) / (1024 * 1024);
  assert.ok(coreMb <= 400, `Temel paket boyutu <= 400 MB olmali, olculen: ${coreMb.toFixed(2)} MB`);
  assert.ok(totalMb <= 450, `Toplam paket boyutu <= 450 MB olmali, olculen: ${totalMb.toFixed(2)} MB`);
  if (observeBytes > 0) {
    assert.equal(existsSync(join(pkgDir, 'TRACE_GOZLEM.cmd')), true, 'Pakette TRACE_GOZLEM.cmd olmali');
    assert.equal(existsSync(join(pkgDir, 'tools-ext/otel-dotnet-auto-1.17.0/dist/net/OpenTelemetry.AutoInstrumentation.StartupHook.dll')), true);
    assert.equal(existsSync(join(pkgDir, 'tools-ext/otelcol-contrib-0.162.0/dist/otelcol-contrib.exe')), false, 'otelcol-contrib.exe artik pakette olmamali');
  }
});
