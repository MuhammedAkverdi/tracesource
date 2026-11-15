import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OBSERVE_H3_ERROR_CODES,
  checkPortAvailable,
  killAllTrackedChildren,
  parseLauncherCliArgs,
  pickCaseForLiveAction,
  runTraceGozlem as runTraceGozlemDefault,
  usageText
} from '../packages/cli/src/trace-map/observe-launcher.js';
import {
  OBSERVE_PRODUCT_ERROR_CODES,
  assertOzetAllowlist,
  classifyProject,
  defaultObserveOutDir,
  diffSnapshots,
  discoverRunnableProjects,
  findPrebuiltOutput,
  resolveProjectInput,
  snapshotTree,
  validateLoopbackUrls
} from '../packages/cli/src/trace-map/observe-product.js';
import { exportSummary } from '../packages/cli/src/trace-map-report.js';
import { observeBankApiArgs, observeBankWebArgs } from './fixtures/observe-demo-fixtures.mjs';
import { PREPARE_COMMAND, withUiInputLock } from './fixtures/test-env.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TRACE_GOZLEM_CMD = join(REPO_ROOT, 'TRACE_GOZLEM.cmd');
const SLASH = String.fromCharCode(92);

// An explicit browser build makes real-input retests reproducible across local build artifacts.
function runTraceGozlem(options) {
  const browserExe = process.env.TRACE_TEST_BROWSER_EXE;
  return runTraceGozlemDefault({ ...options, ...(browserExe ? { browserExe: resolve(browserExe) } : {}) });
}

function tmp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fwd(p) {
  return p.split(SLASH).join('/');
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function writeProject(dir, name, { sdk = 'Microsoft.NET.Sdk.Web', extra = '', outputType = '' } = {}) {
  const pdir = join(dir, 'src', name);
  mkdirSync(pdir, { recursive: true });
  const csproj = join(pdir, `${name}.csproj`);
  writeFileSync(csproj, `<Project Sdk="${sdk}"><PropertyGroup><TargetFramework>net8.0</TargetFramework>${outputType}</PropertyGroup>${extra}</Project>\n`);
  return csproj;
}

function writeSln(dir, name, csprojs) {
  const lines = ['Microsoft Visual Studio Solution File, Format Version 12.00'];
  for (const c of csprojs) {
    const rel = c.slice(dir.length + 1);
    const base = rel.split(SLASH).pop().replace(/\.csproj$/i, '');
    lines.push(`Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "${base}", "${rel}", "{${base.length}${base.length}000000-0000-0000-0000-000000000000}"`, 'EndProject');
  }
  const sln = join(dir, name);
  writeFileSync(sln, lines.join('\r\n') + '\r\n');
  return sln;
}

// ---------------------------------------------------------------------------------------------
// M5: urun kodunda proje sabiti 0
// ---------------------------------------------------------------------------------------------
test('OBS-PROD-1 [M5]: urun kodunda proje sabiti (ObserveBank, PublicApi, eShop, esh-*, tm_*, /Banking, /api/bank, wild-run, sqlite override) 0', () => {
  const productFiles = [
    'packages/cli/src/trace-map/observe-launcher.js',
    'packages/cli/src/trace-map/observe-product.js',
    'packages/cli/src/trace-map/observe-chain.js',
    'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs',
    'pilot/browser/src/TraceBrowser/Modes/ObserveInteractiveMode.cs',
    'pilot/browser/src/TraceBrowser/Ui/EvidenceRenderer.cs',
    'TRACE_GOZLEM.cmd'
  ];
  const banned = [
    /ObserveBank/i, /PublicApi/i, /eShop/i, /\besh-/i, /tm_[0-9a-f]{8}/i, /\/Banking\b/i, /\/api\/bank/i,
    /wild-run/i, /SqlitePath/i, /BankApi:BaseUrl/i, /#btn-(?:balance|transfer|audit|statement)/i, /#form-statement/i,
    /Identity\/Account/i, /CatalogBrands|TransferLedgers|AuditEvents/i
  ];
  const hits = [];
  for (const rel of productFiles) {
    const text = readFileSync(join(REPO_ROOT, rel), 'utf8');
    for (const re of banned) {
      const m = re.exec(text);
      if (m) hits.push(`${rel}: ${re} -> ${m[0]}`);
    }
  }
  assert.deepEqual(hits, [], `Urun kodunda proje sabiti kaldi:\n${hits.join('\n')}`);
});

test('OBS-PROD-2 [H1/M5]: varsayilan mod ETKILESIMLI; betikli tiklama yalniz --clicks ile; varsayilan tiklama listesi YOK; span varsayilan silinir', () => {
  const opts = parseLauncherCliArgs(['--project', 'App.csproj']);
  assert.equal(opts.clicksFile, null);
  assert.deepEqual(opts.clicks, []);
  assert.equal(opts.deleteSpansOnExit, true);
  assert.equal(parseLauncherCliArgs(['--project', 'App.csproj', '--keep-spans']).deleteSpansOnExit, false);
  const help = usageText();
  assert.match(help, /ETKILESIMLI/);
  assert.match(help, /--clicks <dosya\.json>\s+YALNIZ otomasyon\/demo/);
  assert.match(help, /--keep-spans/);
  assert.match(help, /KILAVUZ\.md §8/);
});

// ---------------------------------------------------------------------------------------------
// H2: .sln -> genel kurallarla calistirilabilir proje secimi
// ---------------------------------------------------------------------------------------------
test('OBS-PROD-3 [H2]: .sln icindeki tum projeler okunur; yalniz calistirilabilir web/exe secilir (kutuphane + test elenir); coklu aday -> secim; sifir hedef -> anlasilir hata', async () => {
  const dir = tmp('obs-prod-sln-');
  try {
    const web = writeProject(dir, 'Banka.Web');
    const api = writeProject(dir, 'Banka.Api');
    const lib = writeProject(dir, 'Banka.Core', { sdk: 'Microsoft.NET.Sdk' });
    const tst = writeProject(dir, 'Banka.Tests', { sdk: 'Microsoft.NET.Sdk', extra: '<ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.0.0" /></ItemGroup>', outputType: '<OutputType>Exe</OutputType>' });
    const worker = writeProject(dir, 'Banka.Worker', { sdk: 'Microsoft.NET.Sdk', outputType: '<OutputType>Exe</OutputType>' });
    const sln = writeSln(dir, 'Banka.sln', [web, api, lib, tst, worker]);

    const disc = discoverRunnableProjects(sln);
    assert.equal(disc.all.length, 5);
    assert.deepEqual(disc.projects.map(p => p.name).sort(), ['Banka.Api', 'Banka.Web', 'Banka.Worker']);
    assert.equal(classifyProject(tst).runnable, false);
    assert.equal(classifyProject(lib).runnable, false);

    const many = resolveProjectInput(sln);
    assert.equal(many.ok, false);
    assert.equal(many.code, OBSERVE_PRODUCT_ERROR_CODES.PROJECT_SELECTION_REQUIRED);
    assert.match(many.message, /Banka\.Web/);
    assert.match(many.message, /Banka\.Api/);
    assert.match(many.message, /--project/);

    const picked = resolveProjectInput(sln, { select: ['Banka.Api', 'Banka.Web'] });
    assert.equal(picked.ok, true);
    assert.deepEqual(picked.targets.map(p => p.split(SLASH).pop()).sort(), ['Banka.Api.csproj', 'Banka.Web.csproj']);

    // Klasor girdisi de .sln okur
    assert.equal(resolveProjectInput(dir).code, OBSERVE_PRODUCT_ERROR_CODES.PROJECT_SELECTION_REQUIRED);

    // Tek aday -> otomatik
    const dir2 = tmp('obs-prod-sln1-');
    try {
      const only = writeProject(dir2, 'Musteri.Portal');
      const libOnly = writeProject(dir2, 'Musteri.Data', { sdk: 'Microsoft.NET.Sdk' });
      const sln2 = writeSln(dir2, 'Musteri.sln', [only, libOnly]);
      const auto = resolveProjectInput(sln2);
      assert.equal(auto.ok, true);
      assert.deepEqual(auto.targets, [only]);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }

    // Sifir hedef: runTraceGozlem anlasilir Turkce hata verir (OBSERVE_H3_ARGUMENTS_INVALID degil, net kod)
    const dir3 = tmp('obs-prod-sln0-');
    try {
      const l1 = writeProject(dir3, 'Sadece.Kutuphane', { sdk: 'Microsoft.NET.Sdk' });
      const sln3 = writeSln(dir3, 'Sadece.sln', [l1]);
      const res = await runTraceGozlem({
        packageRoot: REPO_ROOT,
        targets: [{ type: 'project', path: sln3, urls: null, args: [], env: {} }],
        otlpPort: 14901,
        otlpGrpcPort: 14900,
        outDir: join(dir3, 'out'),
        noBrowser: true
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, OBSERVE_PRODUCT_ERROR_CODES.NO_RUNNABLE_PROJECT);
      assert.match(res.message, /çalıştırılabilir/i);
      assert.match(res.message, /Sadece\.Kutuphane/);
      assert.match(res.message, /KILAVUZ\.md §8/);
      assert.equal(existsSync(join(dir3, 'out')), false, 'hata durumunda cikti klasoru olusmamali');
    } finally {
      rmSync(dir3, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// H3: hazir derleme (her TFM) / net hata kodu
// ---------------------------------------------------------------------------------------------
test('OBS-PROD-4 [H3]: hazir bin\\<Config>\\<herhangi TFM> bulunur (net5..net9, Debug dahil); yoksa OBSERVE_BUILD_REQUIRED ve Turkce ne-yapmali', async () => {
  const dir = tmp('obs-prod-h3-');
  try {
    for (const [cfg, tfm] of [['Release', 'net5.0'], ['Release', 'net6.0'], ['Debug', 'net7.0'], ['Release', 'net8.0'], ['Debug', 'net9.0']]) {
      const root = join(dir, `${cfg}-${tfm}`);
      const bin = join(root, 'bin', cfg, tfm);
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'App.dll'), 'MZ');
      writeFileSync(join(bin, 'App.runtimeconfig.json'), JSON.stringify({ runtimeOptions: { tfm, framework: { name: 'Microsoft.AspNetCore.App', version: '5.0.0' } } }));
      const found = findPrebuiltOutput(root, 'App');
      assert.ok(found, `${cfg}/${tfm} bulunamadi`);
      assert.equal(found.config, cfg);
      assert.equal(found.tfm, tfm);
    }
    // Birden cok TFM: en yenisi
    const multi = join(dir, 'multi');
    for (const tfm of ['net6.0', 'net8.0']) {
      mkdirSync(join(multi, 'bin', 'Release', tfm), { recursive: true });
      writeFileSync(join(multi, 'bin', 'Release', tfm, 'App.dll'), 'MZ');
      writeFileSync(join(multi, 'bin', 'Release', tfm, 'App.runtimeconfig.json'), '{}');
    }
    assert.equal(findPrebuiltOutput(multi, 'App').tfm, 'net8.0');

    // Derleme yok -> OBSERVE_BUILD_REQUIRED (UNEXPECTED degil)
    const csproj = writeProject(dir, 'Derlenmemis.Web');
    const snapBefore = snapshotTree(join(dir, 'src'));
    const res = await runTraceGozlem({
      packageRoot: REPO_ROOT,
      targets: [{ type: 'project', path: csproj, urls: 'http://127.0.0.1:15941', args: [], env: {} }],
      otlpPort: 14903,
      otlpGrpcPort: 14902,
      outDir: join(dir, 'out'),
      noBrowser: true
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, OBSERVE_PRODUCT_ERROR_CODES.BUILD_REQUIRED);
    assert.match(res.message, /OBSERVE_BUILD_REQUIRED/);
    assert.doesNotMatch(res.message, /UNEXPECTED/);
    assert.match(res.message, /Visual Studio'da derleyin/);
    assert.match(res.message, /--exe\/--dll/);
    assert.match(res.message, /KILAVUZ\.md §8/);
    assert.ok(diffSnapshots(snapBefore, snapshotTree(join(dir, 'src'))).same, 'hata yolunda da musteri agaci degismemeli');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// M2: --urls yalniz yerel
// ---------------------------------------------------------------------------------------------
test('OBS-PROD-5 [M2]: --urls yalniz 127.0.0.1 / localhost; 0.0.0.0, +, *, dis IP, ana bilgisayar adi, [::] reddedilir', async () => {
  for (const ok of ['http://127.0.0.1:5099', 'http://localhost:5099', 'https://127.0.0.1:5001;http://localhost:5000']) {
    assert.equal(validateLoopbackUrls(ok).ok, true, ok);
  }
  assert.equal(validateLoopbackUrls('http://localhost:5099').urls, 'http://127.0.0.1:5099');
  for (const bad of ['http://0.0.0.0:5099', 'http://+:5099', 'http://*:5099', 'http://10.1.2.3:5099', 'http://banka-sunucu:5099', 'http://[::]:5099', 'http://[::1]:5099', 'http://127.0.0.1.evil.example:5099', 'http://127.0.0.1:5099;http://0.0.0.0:5100', '5099', '']) {
    assert.equal(validateLoopbackUrls(bad).ok, false, `reddedilmeli: ${bad}`);
  }

  const dir = tmp('obs-prod-urls-');
  try {
    const fakeDll = join(dir, 'App.dll');
    writeFileSync(fakeDll, 'MZ');
    writeFileSync(join(dir, 'App.runtimeconfig.json'), '{}');
    for (const bad of ['http://0.0.0.0:5099', 'http://+:5099', 'http://192.168.5.5:5099']) {
      const res = await runTraceGozlem({
        packageRoot: REPO_ROOT,
        targets: [{ type: 'dll', path: fakeDll, urls: bad, args: [], env: {} }],
        otlpPort: 14905,
        otlpGrpcPort: 14904,
        outDir: join(dir, 'out'),
        noBrowser: true
      });
      assert.equal(res.ok, false, bad);
      assert.equal(res.code, OBSERVE_PRODUCT_ERROR_CODES.URLS_NOT_LOOPBACK);
      assert.match(res.message, /OBSERVE_URLS_NOT_LOOPBACK/);
      assert.match(res.message, /127\.0\.0\.1/);
      assert.equal(existsSync(join(dir, 'out')), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// M3: OZET allowlist
// ---------------------------------------------------------------------------------------------
test('OBS-PROD-6 [M3]: OZET yalniz sayac / anahtar=sayi / hex (allowlist); banka tablo adi, SQL, URL, yol, bilinmeyen anahtar reddedilir', () => {
  const sha = 'a'.repeat(40);
  const real = exportSummary({
    total: 12, highConfidence: 7, pageUnknown: 2, elapsedMs: 123, engineSha: sha,
    reasons: ['SELECTOR_UNIQUE', 'PAGE_ROUTE_MATCH', 'API_CALL_BALANCE'], kinds: ['UI', 'TABLE', 'WEB_ACTION'], warnings: ['PAGE_UNKNOWN']
  });
  assert.equal(assertOzetAllowlist(real), true);
  const crlf = String.fromCharCode(13, 10);
  for (const bad of [
    'HALKA_HESAPLAR=3', 'TAVAN_Hesaplar=3', 'UYARI_MUSTERI_TABLOSU=2', 'TABLO=Hesaplar', 'SELECT * FROM Hesaplar',
    'URL=http://banka/api', 'YOL=C:/banka/src/Controllers/HesapController.cs', 'ADAY_SAYISI=3 Hesaplar', 'CONFIRMED=1', 'WRONG_CONFIRMED=1',
    'MOTOR_SHA=xyz', 'SURE_MS=abc', 'Hesaplar'
  ]) {
    assert.throws(() => assertOzetAllowlist(`ADAY_SAYISI=1${crlf}${bad}${crlf}`), /PRIVACY_VIOLATION_OZET/, bad);
  }
  assert.throws(() => assertOzetAllowlist(''), /PRIVACY_VIOLATION_OZET/);
});

test('OBS-PROD-7 [L2]: varsayilan cikti klasoru %LOCALAPPDATA%\\TRACE\\observe (paket klasoru degil)', () => {
  const out = defaultObserveOutDir({ LOCALAPPDATA: 'C:/Users/Ali (is)/AppData/Local' });
  assert.equal(fwd(out), 'C:/Users/Ali (is)/AppData/Local/TRACE/observe');
  assert.doesNotMatch(fwd(defaultObserveOutDir(process.env)), /results\/observe-session/);
});

test('OBS-PROD-8 [L3/L4]: hata mesajlari KILAVUZ.md §8e yonlendirir; Turkce yol kodlamasi bozulmaz', () => {
  const dir = tmp('obs-prod-l4-');
  try {
    const turkish = join(dir, 'ÇalışmaİşğÜ', 'yok.csproj');
    const comspec = process.env.ComSpec || 'C:' + SLASH + 'Windows' + SLASH + 'System32' + SLASH + 'cmd.exe';
    const res = spawnSync(comspec, ['/d', '/s', '/c', TRACE_GOZLEM_CMD, '--project', turkish, '--urls', 'http://127.0.0.1:15961', '--out', join(dir, 'o'), '--otlp-port', '14907', '--otlp-grpc-port', '14906'], {
      cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true, timeout: 120000
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /KILAVUZ\.md §8/);
    assert.doesNotMatch(res.stderr, /docs\/KILAVUZ-GOZLEM/);
    assert.match(res.stderr, /ÇalışmaİşğÜ/, `Turkce yol bozuldu: ${res.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// H4: musteri reposuna SIFIR yazma
// ---------------------------------------------------------------------------------------------
function writeFakeApp(dir) {
  const script = join(dir, 'fake-app.mjs');
  writeFileSync(script, [
    "import http from 'node:http';",
    'const port = Number(process.argv[2]);',
    "http.createServer((q, s) => s.end('ok')).listen(port, '127.0.0.1');"
  ].join('\n') + '\n');
  return script;
}

test('OBS-PROD-9 [H4]: hazir derlemeli musteri agaci calistirma oncesi/sonrasi BIREBIR ayni (dosya sayisi + mtime + icerik); runtimeconfig.json degismez', async () => {
  const dir = tmp('obs-prod-h4-');
  try {
    const customer = join(dir, 'musteri');
    const csproj = writeProject(customer, 'Portal.Web');
    const bin = join(customer, 'src', 'Portal.Web', 'bin', 'Release', 'net6.0');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'Portal.Web.dll'), 'MZ-sahte');
    const rcPath = join(bin, 'Portal.Web.runtimeconfig.json');
    const rcText = JSON.stringify({ runtimeOptions: { tfm: 'net6.0', framework: { name: 'Microsoft.AspNetCore.App', version: '6.0.0' } } }, null, 2) + '\n';
    writeFileSync(rcPath, rcText);

    const before = snapshotTree(customer);
    let thrown = null;
    let res = null;
    try {
      res = await runTraceGozlem({
        packageRoot: REPO_ROOT,
        targets: [{ type: 'project', path: csproj, urls: 'http://127.0.0.1:15951', args: [], env: {} }],
        otlpPort: 14909,
        otlpGrpcPort: 14908,
        outDir: join(dir, 'out'),
        noBrowser: true
      });
    } catch (err) {
      thrown = err; // sahte dll calismaz: surec erken kapanir — onemli olan agacin degismemesi
    }
    assert.ok(thrown || res, 'calisma denendi');
    const after = snapshotTree(customer);
    const diff = diffSnapshots(before, after);
    assert.deepEqual({ added: diff.added, removed: diff.removed, changed: diff.changed }, { added: [], removed: [], changed: [] });
    assert.equal(before.digest, after.digest);
    assert.equal(before.fileCount, after.fileCount);
    assert.equal(readFileSync(rcPath, 'utf8'), rcText, 'runtimeconfig.json degismemeli (rollForward yazimi kaldirildi)');
    assert.doesNotMatch(readFileSync(rcPath, 'utf8'), /rollForward/);
  } finally {
    killAllTrackedChildren();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OBS-PROD-10 [H4/H3]: --build kaynak agacini CIKTI klasorune kopyalayip orada derler; musteri agaci (bin/obj dahil) degismez', { timeout: 600000 }, async () => {
  const dir = tmp('obs-prod-build-');
  try {
    const customer = join(dir, 'musteri');
    cpSync(join(REPO_ROOT, 'tests', 'observe-app'), customer, {
      recursive: true,
      filter: src => !/[\\/](?:bin|obj)(?:[\\/]|$)/.test(src) && !/\.db/.test(src)
    });
    const apiCsproj = join(customer, 'src', 'ObserveBank.Api', 'ObserveBank.Api.csproj');
    const before = snapshotTree(customer);
    const outDir = join(dir, 'out');
    const res = await runTraceGozlem({
      packageRoot: REPO_ROOT,
      targets: [{
        type: 'project', path: apiCsproj, urls: 'http://127.0.0.1:15953',
        args: observeBankApiArgs(fwd(join(outDir, 'bank.db'))), env: {}
      }],
      repo: customer,
      build: true,
      otlpPort: 14911,
      otlpGrpcPort: 14910,
      outDir,
      noBrowser: true
    });
    // Api kendi basina HTTP span uretir; analiz tamamlanir veya NO_SPANS — her iki durumda da agac degismemeli
    assert.ok(res.ok || res.code === OBSERVE_H3_ERROR_CODES.NO_SPANS_RECEIVED, res.message);
    assert.ok(existsSync(join(outDir, 'build', 'ObserveBank.Api', 'bin', 'ObserveBank.Api.dll')), 'derleme ciktisi cikti klasorunde');
    const after = snapshotTree(customer);
    const diff = diffSnapshots(before, after);
    assert.deepEqual({ added: diff.added, removed: diff.removed, changed: diff.changed }, { added: [], removed: [], changed: [] });
    assert.equal(existsSync(join(customer, 'src', 'ObserveBank.Api', 'bin')), false);
    assert.equal(existsSync(join(customer, 'src', 'ObserveBank.Api', 'obj')), false);
  } finally {
    killAllTrackedChildren();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// M4: SIGINT / SIGTERM / tarayici kapanisi -> tum cocuk surecler + alici kapanir
// ---------------------------------------------------------------------------------------------
async function waitFile(path, ms = 30000) {
  for (let i = 0; i < ms / 100; i++) {
    if (existsSync(path)) return true;
    await sleep(100);
  }
  return false;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`OBS-PROD-11 [M4]: ${signal} -> uygulama cocuk sureci + OTLP alicisi kapanir, oturum temiz biter`, { timeout: 120000 }, async () => {
    const dir = tmp('obs-prod-sig-');
    try {
      const script = writeFakeApp(dir);
      const appPort = signal === 'SIGINT' ? 15971 : 15973;
      const otlpPort = signal === 'SIGINT' ? 14913 : 14915;
      const readyFile = join(dir, 'ready.json');
      const run = runTraceGozlem({
        packageRoot: REPO_ROOT,
        targets: [{ type: 'exe', path: process.execPath, serviceName: 'FakeApp', urls: `http://127.0.0.1:${appPort}`, args: [script, String(appPort)], noUrlsArg: true, env: {} }],
        otlpPort,
        otlpGrpcPort: otlpPort - 1,
        outDir: join(dir, 'out'),
        noBrowser: true,
        hold: true,
        readyFile,
        installSignalHandlers: true,
        // Test sureci process.exit(130) ile olmesin diye bastirilir; gercek CLI yolu (onSignalExit YOK) tests/obs-fix1.test.mjs'te alt surecle sinanir
        onSignalExit: () => {}
      });
      assert.ok(await waitFile(readyFile), 'oturum hazir olmadi');
      assert.equal((await checkPortAvailable(appPort)).ok, false, 'uygulama dinlemeli');
      assert.equal((await checkPortAvailable(otlpPort)).ok, false, 'alici dinlemeli');
      process.emit(signal);
      const res = await run;
      assert.equal(res.status, 'STOPPED');
      await sleep(800);
      assert.equal((await checkPortAvailable(appPort)).ok, true, 'uygulama sureci kapanmali');
      assert.equal((await checkPortAvailable(otlpPort)).ok, true, 'OTLP alicisi kapanmali');
      assert.equal(existsSync(join(dir, 'out', 'otel-spans.jsonl')), false, 'span dosyasi varsayilan silinir');
    } finally {
      killAllTrackedChildren();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('OBS-PROD-12 [H1/M4]: etkilesimli dongu — tarayicidaki gercek-tiklama kaydi canli zincire/panele cevrilir, tiklama gecmisi tutulur, tarayici kapaninca her sey kapanir', { timeout: 180000 }, async () => {
  const dir = tmp('obs-prod-live-');
  try {
    const script = writeFakeApp(dir);
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'Views', 'Home'), { recursive: true });
    writeFileSync(join(repo, 'Views', 'Home', 'Index.cshtml'), '<button id="baska-dugme" type="button">x</button>\n');
    const fakeBrowser = join(dir, 'fake-browser.mjs');
    writeFileSync(fakeBrowser, [
      "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      'const live = process.argv[process.argv.length - 1];',
      "writeFileSync(join(live, 'ready'), '1');",
      'let n = 0;',
      'for (const sel of ["#oper-tiklama-1", "#oper-tiklama-2"]) {',
      '  n++;',
      '  const ts = Date.now() * 1000000;',
      "  appendFileSync(join(live, 'clicks.jsonl'), JSON.stringify({ seq: n, pageUrl: 'http://127.0.0.1:1/', selector: sel, interaction: 'click', clickTimestampUnixNano: ts, completedAtUnixNano: ts, networkCandidates: [], note: 'bu tıklama sunucuya istek göndermedi' }) + String.fromCharCode(10));",
      '  for (let i = 0; i < 300; i++) {',
      "    const f = join(live, 'panel-view.json');",
      '    if (existsSync(f)) { try { const v = JSON.parse(readFileSync(f, "utf8")); if (v.currentSeq === n) break; } catch {} }',
      '    await new Promise(r => setTimeout(r, 100));',
      '  }',
      '}',
      'process.exit(0);'
    ].join('\n') + '\n');
    const appPort = 15975;
    const otlpPort = 14917;
    const res = await runTraceGozlem({
      packageRoot: REPO_ROOT,
      targets: [{ type: 'exe', path: process.execPath, serviceName: 'FakeApp', urls: `http://127.0.0.1:${appPort}`, args: [script, String(appPort)], noUrlsArg: true, env: {} }],
      repo,
      otlpPort,
      otlpGrpcPort: otlpPort - 1,
      outDir: join(dir, 'out'),
      browserCommand: { exe: process.execPath, args: [fakeBrowser] }
    });
    // Sahte uygulama OTel'siz: span yok -> NO_SPANS; ama canli dongu paneli iki tiklama icin kurmus olmali
    assert.equal(res.ok, false);
    assert.equal(res.code, OBSERVE_H3_ERROR_CODES.NO_SPANS_RECEIVED);
    const panel = JSON.parse(readFileSync(join(dir, 'out', 'live', 'panel-view.json'), 'utf8'));
    assert.equal(panel.currentSeq, 2);
    assert.equal(panel.clickHistory.length, 2);
    assert.deepEqual(panel.clickHistory.map(h => h.seq), [2, 1], 'en yeni ustte');
    assert.equal(panel.clickHistory[0].isCurrent, true);
    assert.match(panel.metaTag, /#oper-tiklama-2/);
    assert.equal(panel.statusLevel, 'STATIK');
    assert.ok(existsSync(join(dir, 'out', 'hybrid-output', 'click-1', 'TRACE-MAP-OZET.txt')));
    // Tarayici kapandi -> uygulama + alici kapali
    await sleep(500);
    assert.equal((await checkPortAvailable(appPort)).ok, true);
    assert.equal((await checkPortAvailable(otlpPort)).ok, true);
  } finally {
    killAllTrackedChildren();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OBS-PROD-16 [L1]: KALDIR.cmd, LOCALAPPDATA yolunda parantez (ornek "Local (x86)") olsa da bozulmaz ve yalniz TRACE klasorunu siler', () => {
  const dir = tmp('obs-prod-kaldir-');
  try {
    const scriptDir = join(dir, 'paket(x86)');
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(join(scriptDir, 'KALDIR.cmd'), readFileSync(join(REPO_ROOT, 'tools', 'bank-measure', 'KALDIR.cmd')));
    const localAppData = join(dir, 'Local (x86)');
    mkdirSync(join(localAppData, 'TRACE', 'observe'), { recursive: true });
    mkdirSync(join(localAppData, 'Baska'), { recursive: true });
    writeFileSync(join(localAppData, 'TRACE', 'observe', 'x.txt'), 'x');
    writeFileSync(join(localAppData, 'Baska', 'dokunma.txt'), 'x');
    const comspec = process.env.ComSpec || 'C:' + SLASH + 'Windows' + SLASH + 'System32' + SLASH + 'cmd.exe';
    const res = spawnSync(comspec, ['/d', '/s', '/c', '""' + join(scriptDir, 'KALDIR.cmd') + '" --yes"'], {
      windowsVerbatimArguments: true, cwd: scriptDir, env: { ...process.env, LOCALAPPDATA: localAppData }, encoding: 'utf8', windowsHide: true, timeout: 60000
    });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.equal(existsSync(join(localAppData, 'TRACE')), false);
    assert.equal(existsSync(join(localAppData, 'Baska', 'dokunma.txt')), true);
    assert.match(res.stdout, /Silindi/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OBS-PROD-13 [H1]: pickCaseForLiveAction — statik adayla eslesmeyen operator tiklamasi gozlenen zincirle gosterilir (kaynak satiri yok -> incele), eslesen aday korunur', () => {
  const click = { seq: 7, selector: 'button.bilinmeyen', interaction: 'click', pageUrl: 'http://127.0.0.1:1/Hesap', networkCandidates: [], note: 'bu tıklama sunucuya istek göndermedi' };
  const unmatched = pickCaseForLiveAction({ cases: [{ id: 'tm_x', observationStatus: 'UNCLICKED_STATIC_PRESERVED', selector: '#baska' }], buildLiveCase: (c, s) => ({ id: `live_${s}`, selector: c.selector, observedBound: false }) }, [click], 7);
  assert.equal(unmatched.matchedStatic, false);
  assert.equal(unmatched.hybridCase.id, 'live_7');
  const matched = pickCaseForLiveAction({
    cases: [
      { id: 'a', observationStatus: 'UNCLICKED_STATIC_PRESERVED', selector: '#a' },
      { id: 'b', observationStatus: 'OBSERVED_COMPLETE', observedBound: true, staticLinksCount: 2, selector: '#b' },
      { id: 'c', observationStatus: 'OBSERVED_COMPLETE', observedBound: true, staticLinksCount: 5, selector: '#c' }
    ]
  }, [click], 7);
  assert.equal(matched.matchedStatic, true);
  assert.equal(matched.hybridCase.id, 'c');
});

// ---------------------------------------------------------------------------------------------
// H1: GERCEK kullanici girdisi (isletim sistemi fare olayi) ile etkilesimli oturum — canli WebView2
// ---------------------------------------------------------------------------------------------
const BANK_API_DLL = join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'api', 'ObserveBank.Api.dll');
const BANK_WEB_DLL = join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'web', 'ObserveBank.Web.dll');
const BROWSER_READY = [
  ...(process.env.TRACE_TEST_BROWSER_EXE ? [resolve(process.env.TRACE_TEST_BROWSER_EXE)] : []),
  join(REPO_ROOT, '.trace', 'observe-h3', 'bin', 'browser', 'TRACE_BROWSER.exe'),
  join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'browser', 'TRACE_BROWSER.exe')
].some(existsSync);

test('OBS-PROD-14 [H1]: ETKILESIMLI mod — TRACE Browser\'a GERCEK isletim sistemi fare girdisi (SendInput; ExecuteScript degil) ile 4 tiklama; panel her tiklamanin zincirini gosterir, gecmis listesi dolar', {
  timeout: 1000000,
  concurrency: false,
  skip: !(existsSync(BANK_API_DLL) && existsSync(BANK_WEB_DLL) && BROWSER_READY) && `SKIP: hazirlik yok (ObserveBank derlemesi / TRACE Browser), komut: ${PREPARE_COMMAND}`
}, () => withUiInputLock(async () => {
  const outDir = join(REPO_ROOT, '.trace', 'obs-prod', 'e2e-interactive');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const selftest = join(outDir, 'selftest-clicks.json');
  writeFileSync(selftest, JSON.stringify([
    { selector: '#btn-balance' },
    { selector: '#btn-transfer' },
    { selector: '#btn-statement-submit' },
    { selector: '#btn-audit' }
  ], null, 2));
  const screenshot = join(outDir, 'interactive-panel.png');
  const res = await runTraceGozlem({
    packageRoot: REPO_ROOT,
    targets: [
      {
        type: 'dll', path: BANK_API_DLL, serviceName: 'Banka.Api', urls: 'http://127.0.0.1:15981',
        args: observeBankApiArgs(fwd(join(outDir, 'bank.db'))), env: {},
        cwd: join(REPO_ROOT, 'tests', 'observe-app', 'src', 'ObserveBank.Api')
      },
      {
        type: 'dll', path: BANK_WEB_DLL, serviceName: 'Banka.Web', urls: 'http://127.0.0.1:15980',
        args: observeBankWebArgs('http://127.0.0.1:15981'), env: {},
        cwd: join(REPO_ROOT, 'tests', 'observe-app', 'src', 'ObserveBank.Web')
      }
    ],
    startUrl: 'http://127.0.0.1:15980/Banking/Index',
    repo: join(REPO_ROOT, 'tests', 'observe-app'),
    otlpPort: 14919,
    otlpGrpcPort: 14918,
    outDir,
    selftestClicks: selftest,
    screenshotPath: screenshot,
    deleteSpansOnExit: false
  });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.mode, 'interactive');
  assert.equal(res.clickCount, 4, 'dort gercek tiklama algilanmali');
  const panel = JSON.parse(readFileSync(join(outDir, 'live', 'panel-view.json'), 'utf8'));
  assert.equal(panel.currentSeq, 4);
  assert.equal(panel.clickHistory.length, 4);
  assert.equal(panel.statusLevel, 'GOZLENDI');
  assert.ok(panel.writtenTables.some(t => t.table === 'AuditEvents') || panel.cards.some(c => c.type === 'TABLE' && /AuditEvents/.test(c.content)), 'son tiklamanin (audit) tablosu panelde');
  const bySeq = new Map(res.sessionCases.map(c => [c.seq, c]));
  for (const seq of [1, 2, 3, 4]) assert.equal(bySeq.get(seq)?.observedBound, true, `tiklama #${seq} gozlenmeli`);
  const rendered = JSON.parse(readFileSync(join(outDir, 'live', 'rendered.json'), 'utf8'));
  assert.equal(rendered.seq, 4, 'TRACE Browser paneli son tiklamayi cizdi');
  const diagLines = readFileSync(join(outDir, 'live', 'diag.jsonl'), 'utf8').trim().split(String.fromCharCode(10)).map(l => JSON.parse(l));
  const hooksDoneIdx = diagLines.findIndex(d => d.stage === 'hooks_install_done');
  const readyIdx = diagLines.findIndex(d => d.stage === 'ready_written');
  assert.ok(hooksDoneIdx >= 0 && readyIdx > hooksDoneIdx, 'dinleyici enjeksiyonu ready sinyalinden once tamamlanmali');
  assert.equal(diagLines[readyIdx].statusBar, 'Hazır — tıklayabilirsiniz', 'ready sinyalinde durum cubugu Hazir gostermeli');
  const clickLines = readFileSync(join(outDir, 'live', 'clicks.jsonl'), 'utf8').trim().split(String.fromCharCode(10)).map(l => JSON.parse(l));
  assert.ok(clickLines.some(l => l.seq === 3 && l.interaction === 'submit' && l.selector === '#form-statement'), 'form gonderimi ek kayit olarak yakalandi');
  assert.ok(clickLines.filter(l => l.seq === 2).every(l => l.networkCandidates.length === 1 && l.networkCandidates[0].traceparent));
  const t2 = JSON.parse(readFileSync(join(outDir, 'hybrid-output', 'click-2', 'hybrid-zincirler.json'), 'utf8')).cases.find(c => c.observedBound);
  assert.ok(t2.observedTables.includes('Accounts') && t2.observedTables.includes('TransferLedgers'));
  assert.ok(existsSync(screenshot));
  assert.equal(existsSync(join(outDir, 'otel-spans.jsonl')), true, '--keep-spans benzeri: deleteSpansOnExit=false');
  assert.equal((await checkPortAvailable(15980)).ok, true);
  assert.equal((await checkPortAvailable(15981)).ok, true);
}));

test('OBS-SELFTEST-1: self-test tiklamasi — ustte overlay olan eleman TIKLANMAZ (kayit var), gecikmeli yerlesen buton yerlesince dogru tiklanir, ekran goruntusu panel GOZLENDI iken alinir', {
  timeout: 1000000,
  concurrency: false,
  skip: !(existsSync(BANK_API_DLL) && existsSync(BANK_WEB_DLL) && BROWSER_READY) && `SKIP: hazirlik yok (ObserveBank derlemesi / TRACE Browser), komut: ${PREPARE_COMMAND}`
}, () => withUiInputLock(async () => {
  const outDir = join(REPO_ROOT, '.trace', 'obs-selftest', 'e2e-selftest');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const selftest = join(outDir, 'selftest-clicks.json');
  // 1) #btn-transfer ustune kalici overlay; 2) #btn-balance 1.5 sn'de yerine kayar; 3) #btn-audit ilk overlay kalkinca (1 sn) tiklanir
  const overlay = "(() => { const b = document.getElementById('btn-transfer'); b.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = b.getBoundingClientRect(); const o = document.createElement('div'); o.id = 'selftest-overlay'; o.style.cssText = `position:absolute;z-index:99999;background:rgba(0,0,0,.4);left:${r.left + scrollX - 10}px;top:${r.top + scrollY - 10}px;width:${r.width + 20}px;height:${r.height + 20}px`; document.body.appendChild(o); })()";
  const slide = "(() => { const b = document.getElementById('btn-balance'); b.style.position = 'relative'; b.style.top = '260px'; b.style.transition = 'top 1.5s linear'; setTimeout(() => { b.style.top = '0px'; }, 50); })()";
  const lateOverlay = "(() => { const o = document.createElement('div'); o.id = 'selftest-late-overlay'; const b = document.getElementById('btn-audit'); const r = b.getBoundingClientRect(); o.style.cssText = `position:absolute;z-index:99999;background:rgba(0,0,0,.4);left:${r.left + scrollX - 10}px;top:${r.top + scrollY - 10}px;width:${r.width + 20}px;height:${r.height + 20}px`; document.body.appendChild(o); setTimeout(() => o.remove(), 1000); })()";
  writeFileSync(selftest, JSON.stringify([
    { selector: '#btn-transfer', prepareScript: overlay, stableTimeoutMs: 2500 },
    { selector: '#btn-balance', prepareScript: slide },
    { selector: '#btn-audit', prepareScript: lateOverlay }
  ], null, 2));
  const screenshot = join(outDir, 'selftest-panel.png');
  const res = await runTraceGozlem({
    packageRoot: REPO_ROOT,
    targets: [
      {
        type: 'dll', path: BANK_API_DLL, serviceName: 'Banka.Api', urls: 'http://127.0.0.1:15981',
        args: observeBankApiArgs(fwd(join(outDir, 'bank.db'))), env: {},
        cwd: join(REPO_ROOT, 'tests', 'observe-app', 'src', 'ObserveBank.Api')
      },
      {
        type: 'dll', path: BANK_WEB_DLL, serviceName: 'Banka.Web', urls: 'http://127.0.0.1:15980',
        args: observeBankWebArgs('http://127.0.0.1:15981'), env: {},
        cwd: join(REPO_ROOT, 'tests', 'observe-app', 'src', 'ObserveBank.Web')
      }
    ],
    startUrl: 'http://127.0.0.1:15980/Banking/Index',
    repo: join(REPO_ROOT, 'tests', 'observe-app'),
    otlpPort: 14919,
    otlpGrpcPort: 14918,
    outDir,
    selftestClicks: selftest,
    screenshotPath: screenshot,
    deleteSpansOnExit: false
  });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.clickCount, 2, 'overlay altindaki eleman tiklanmamali; yalniz 2 tiklama');
  const log = readFileSync(join(outDir, 'live', 'selftest-log.jsonl'), 'utf8').trim().split(String.fromCharCode(10)).map(l => JSON.parse(l));
  const skipped = log.find(l => l.selector === '#btn-transfer');
  assert.equal(skipped?.action, 'skipped');
  assert.equal(skipped.reason, 'covered');
  assert.equal(skipped.coveredBy, 'div#selftest-overlay');
  assert.ok(log.some(l => l.selector === '#btn-balance' && l.action === 'clicked'));
  assert.ok(log.some(l => l.selector === '#btn-audit' && l.action === 'clicked'), 'gecici overlay kalkinca tiklanir');
  const clickLines = readFileSync(join(outDir, 'live', 'clicks.jsonl'), 'utf8').trim().split(String.fromCharCode(10)).map(l => JSON.parse(l));
  assert.deepEqual(clickLines.filter(l => l.interaction === 'click').map(l => l.selector), ['#btn-balance', '#btn-audit']);
  const shot = log.find(l => l.action === 'screenshot');
  assert.equal(shot.timedOut, false);
  assert.equal(shot.panelStatus, 'GOZLENDI', 'ekran goruntusu son tiklamanin zinciri bitince alindi');
  assert.equal(shot.panelSeq, 2);
  assert.ok(existsSync(screenshot));
}));

test('OBS-PROD-17 [H1]: CausalTrackerScript — mousedown+mouseup sonrasi click olusmazsa uncapturedClick bildirir ve ObserveInteractiveMode "tıklama algılanamadı, tekrar tıklayın" gosterir', async () => {
  const h1Cs = readFileSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs'), 'utf8');
  const interactiveCs = readFileSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/Modes/ObserveInteractiveMode.cs'), 'utf8');
  assert.match(interactiveCs, /tıklama algılanamadı, tekrar tıklayın/);
  assert.match(interactiveCs, /Hazır — tıklayabilirsiniz/);
  const m = /CausalTrackerScript = """\r?\n([\s\S]*?)\r?\n\s*""";/.exec(h1Cs);
  assert.ok(m, 'CausalTrackerScript bulunamadi');
  const listeners = new Map();
  const add = (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); };
  const fire = (type, target, isTrusted = true) => {
    const e = { type, target, isTrusted, button: 0, preventDefault() {}, stopImmediatePropagation() {} };
    for (const fn of [...(listeners.get(type) || [])]) fn(e);
  };
  const posted = [];
  const btn = {
    tagName: 'BUTTON', id: 'btn-balance', type: 'button', form: null,
    getAttribute(n) { return n === 'id' ? 'btn-balance' : null; },
    hasAttribute() { return false; },
    closest() { return this; }
  };
  const win = {
    setTimeout, clearTimeout, setInterval, clearInterval, Headers, URLSearchParams,
    addEventListener: add,
    fetch: async () => ({}),
    chrome: { webview: { addEventListener() {}, postMessage: msg => posted.push(JSON.parse(msg)) } }
  };
  const doc = { addEventListener: add, querySelector: () => btn };
  const sandbox = { window: win, document: doc, location: { href: 'http://127.0.0.1/Banking/Index' }, crypto: globalThis.crypto, Headers, Request, URLSearchParams, setTimeout };
  sandbox.globalThis = sandbox;
  (await import('node:vm')).runInNewContext(m[1], sandbox);

  fire('mousedown', btn, true);
  fire('mouseup', btn, true);
  await sleep(320);
  assert.equal(posted.filter(p => p.kind === 'uncapturedClick').length, 1, 'kayip tiklama uncapturedClick uretmeli');
  assert.equal(posted[0].selector, '#btn-balance');

  posted.length = 0;
  fire('mousedown', btn, true);
  fire('mouseup', btn, true);
  fire('click', btn, true);
  await sleep(320);
  assert.equal(posted.filter(p => p.kind === 'userAction').length, 1);
  assert.equal(posted.filter(p => p.kind === 'uncapturedClick').length, 0);
});
