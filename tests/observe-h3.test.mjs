import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OBSERVE_H3_ERROR_CODES,
  buildChildOtelEnv,
  checkPortAvailable,
  formatObserveH3Diagnostic,
  inspectTargetCompatibility,
  resolveObserveTools,
  runTraceGozlem,
  validateLocalOtlpEndpoint,
  validateOtelAutoHome
} from '../packages/cli/src/trace-map/observe-launcher.js';
import {
  OBSERVE_BANK_CLICKS,
  buildEshopClicks,
  eshopEnv,
  observeBankApiArgs,
  observeBankWebArgs,
  writeObserveBankClicks
} from './fixtures/observe-demo-fixtures.mjs';
import { nugetCacheReady, observeBuildReady, skipMessage, withUiInputLock } from './fixtures/test-env.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TRACE_GOZLEM_CMD = join(REPO_ROOT, 'TRACE_GOZLEM.cmd');

function runCmdSync(args, extraEnv = {}) {
  const comspec = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
  return spawnSync(comspec, ['/d', '/s', '/c', TRACE_GOZLEM_CMD, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 240000
  });
}

test('H3-1 (Uctan uca pozitif): TRACE_GOZLEM.cmd --project ile Web + Api ayni anda (kendi service.name ile) baslar ve panelde GOZLENDI zinciri uretir', { skip: !nugetCacheReady() && skipMessage('.nuget-cache yok; --build ag ister') }, () => withUiInputLock(async () => {
  const outDir = join(REPO_ROOT, '.trace', 'observe-h3', 'e2e-project');
  rmSync(outDir, { recursive: true, force: true });
  const screenshotPath = join(outDir, 'observe-h3-panel.png');

  // Proje sabitleri urun kodunda degil fikstürde: betikli tiklama listesi (transfer en sonda) + uygulama argumanlari
  const clicksFile = writeObserveBankClicks(outDir, [
    OBSERVE_BANK_CLICKS[0], OBSERVE_BANK_CLICKS[2], OBSERVE_BANK_CLICKS[3], OBSERVE_BANK_CLICKS[1]
  ]);
  const res = runCmdSync([
    '--project', 'tests/observe-app/src/ObserveBank.Api/ObserveBank.Api.csproj',
    '--urls', 'http://127.0.0.1:15392',
    '--app-args', observeBankApiArgs(join(outDir, 'observe-bank-runtime.db').replaceAll(String.fromCharCode(92), '/')).join(' '),
    '--project', 'tests/observe-app/src/ObserveBank.Web/ObserveBank.Web.csproj',
    '--urls', 'http://127.0.0.1:15391',
    '--app-args', observeBankWebArgs('http://127.0.0.1:15392').join(' '),
    '--build',
    '--repo', 'tests/observe-app',
    '--url', 'http://127.0.0.1:15391/Banking/Index',
    '--clicks', clicksFile,
    '--keep-spans',
    '--otlp-port', '14518',
    '--otlp-grpc-port', '14517',
    '--out', outDir,
    '--screenshot', screenshotPath
  ]);

  assert.equal(res.status, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
  const summary = JSON.parse(res.stdout.trim());
  assert.equal(summary.status, 'PASS');
  assert.equal(summary.panelStatusLevel, 'GOZLENDI');
  assert.deepEqual(summary.serviceNamesConfigured, ['ObserveBank.Api', 'ObserveBank.Web']);
  assert.deepEqual(summary.serviceNamesObserved, ['ObserveBank.Api', 'ObserveBank.Web']);
  assert.ok(summary.spansCount >= 12);
  assert.ok(summary.observedCount >= 4);
  assert.ok(summary.unclickedCount >= 1);
  assert.ok(existsSync(screenshotPath));
  assert.ok(existsSync(summary.spansFile));

  // Panel görünümü "GOZLENDI" halkalarını doğrula
  const panelView = JSON.parse(readFileSync(summary.panelViewPath, 'utf8'));
  assert.equal(panelView.statusLevel, 'GOZLENDI');
  const observedCards = panelView.cards.filter(c => c.kind === 'node' && c.state === 'GOZLENDI');
  assert.ok(observedCards.length >= 5);
  assert.ok(observedCards.some(c => c.type === 'WEB_ACTION' && c.content.includes('BankingController.cs:33')));
  assert.ok(observedCards.some(c => c.type === 'API_ACTION' && c.content.includes('BankApiController.cs:28')));
  assert.ok(observedCards.some(c => c.type === 'TABLE' && c.content.includes('Accounts') && c.content.includes('BankDbContext.cs:46')));
  assert.ok(observedCards.some(c => c.type === 'TABLE' && c.content.includes('TransferLedgers') && c.content.includes('BankDbContext.cs:47')));

  // Tıklanmamış eleman mevcut statik zincirini korur
  const hybridData = JSON.parse(readFileSync(join(summary.analysisOutDir, 'hybrid-zincirler.json'), 'utf8'));
  const staticOnly = hybridData.cases.find(c => c.selector === '#btn-static-only');
  assert.ok(staticOnly);
  assert.equal(staticOnly.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
  assert.equal(staticOnly.chainConfidence, 0.9);

  // Gizlilik: TRACE-MAP-OZET.txt içinde SQL, tablo adı veya URL bulunmaz; WRONG_CONFIRMED=0
  const ozet = readFileSync(join(summary.analysisOutDir, 'TRACE-MAP-OZET.txt'), 'utf8');
  assert.match(ozet, /CONFIRMED=0/);
  assert.doesNotMatch(ozet, /WRONG_CONFIRMED/);
  assert.doesNotMatch(ozet, /\b(?:Accounts|TransferLedgers|AuditEvents|SELECT|INSERT|UPDATE|DELETE)\b|https?:\/\/|\/Banking\/|\/api\/bank/i);

  // Müşteri/örnek uygulama reposu değişmedi (launchSettings/appsettings/kaynak kod tertemiz)
  const gitDiffObserveApp = execFileSync('git', ['status', '--porcelain', 'tests/observe-app'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true
  }).trim();
  assert.equal(gitDiffObserveApp, '');
}));

test('H3-2: Derlenmis <App>.exe, dotnet <App>.dll, --vs (devenv) secenekleri ve --delete-spans gizlilik temizligi calisir', { skip: !observeBuildReady() && skipMessage('.trace/observe-h1/bin ObserveBank derlemesi yok') }, async () => {
  const tools = resolveObserveTools({ packageRoot: REPO_ROOT });
  assert.ok(tools.otelHomeRelative.includes('otel-dotnet-auto-1.17.0/dist'));
  assert.ok(tools.otelcolRelative.includes('otelcol-contrib-0.162.0/dist/otelcol-contrib.exe'));

  // 1. <App>.exe + dotnet <App>.dll + --delete-spans
  const apiExe = join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'api', 'ObserveBank.Api.exe');
  const webDll = join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'web', 'ObserveBank.Web.dll');
  assert.ok(existsSync(apiExe), `Missing ${apiExe}`);
  assert.ok(existsSync(webDll), `Missing ${webDll}`);

  const outDir = mkdtempSync(join(tmpdir(), 'observe-h3-exe-dll-'));
  try {
    const res = await runTraceGozlem({
      targets: [
        {
          type: 'exe', path: apiExe, serviceName: 'ObserveBank.Api', urls: 'http://127.0.0.1:15492',
          args: observeBankApiArgs(join(outDir, 'observe-bank-runtime.db')),
          cwd: join(REPO_ROOT, 'tests', 'observe-app', 'src', 'ObserveBank.Api')
        },
        {
          type: 'dll', path: webDll, serviceName: 'ObserveBank.Web', urls: 'http://127.0.0.1:15491',
          args: observeBankWebArgs('http://127.0.0.1:15492'),
          cwd: join(REPO_ROOT, 'tests', 'observe-app', 'src', 'ObserveBank.Web')
        }
      ],
      repo: join(REPO_ROOT, 'tests', 'observe-app'),
      startUrl: 'http://127.0.0.1:15491/Banking/Index',
      clicks: [{ selector: '#btn-transfer', interaction: 'click' }],
      otlpPort: 14618,
      otlpGrpcPort: 14617,
      outDir,
      deleteSpansOnExit: true
    });

    assert.equal(res.ok, true, res.message);
    assert.equal(res.panelView.statusLevel, 'GOZLENDI');
    assert.deepEqual(res.serviceNamesObserved, ['ObserveBank.Api', 'ObserveBank.Web']);
    assert.equal(res.spansDeleted, true);
    assert.equal(existsSync(join(outDir, 'otel-spans.jsonl')), false);
    assert.equal(existsSync(join(outDir, 'otel-clicked-spans.jsonl')), false);
    assert.equal(existsSync(join( res.analysisOutDir, 'TRACE-MAP-OZET.txt')), true);

    // 2. Visual Studio (--vs) modu: sahte devenv.cmd ile çocuk süreç ortam değişkenlerini doğrula
    const mockDevenvCmd = join(outDir, 'mock-devenv.cmd');
    const mockDevenvOut = join(outDir, 'devenv-env.txt');
    writeFileSync(
      mockDevenvCmd,
      `@echo off\r\necho CORECLR=%CORECLR_ENABLE_PROFILING% COR=%COR_ENABLE_PROFILING% ENDPOINT=%OTEL_EXPORTER_OTLP_ENDPOINT% EXCLUDE=%OTEL_DOTNET_AUTO_EXCLUDE_PROCESSES% > "${mockDevenvOut}"\r\nexit /b 0\r\n`
    );

    const vsRes = runCmdSync([
      '--vs', 'tests/observe-app/ObserveBank.sln',
      '--devenv', mockDevenvCmd,
      '--otlp-port', '14628',
      '--out', join(outDir, 'vs-session')
    ]);
    assert.equal(vsRes.status, 0, vsRes.stderr);
    const vsEnvText = readFileSync(mockDevenvOut, 'utf8');
    assert.match(vsEnvText, /CORECLR=1/);
    assert.match(vsEnvText, /COR=1/);
    assert.match(vsEnvText, /ENDPOINT=http:\/\/127\.0\.0\.1:14628/);
    assert.match(vsEnvText, /EXCLUDE=.*devenv\.exe/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('H3-3 (Negatif): Exporter 127.0.0.1 disindaki tum hostlari (dis IP, domain, 0.0.0.0, localhost) reddeder', () => {
  const forbiddenEndpoints = [
    'http://10.0.0.5:4318',
    'https://otel.corp.example.com:4318',
    'http://192.168.1.100:4318',
    'http://0.0.0.0:4318',
    'http://localhost:4318',
    'http://[::1]:4318'
  ];

  for (const ep of forbiddenEndpoints) {
    const check = validateLocalOtlpEndpoint(ep);
    assert.equal(check.ok, false, `Should reject ${ep}`);
    assert.equal(check.code, OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN);
    assert.match(check.message, /Ne oldu:.*127\.0\.0\.1/i);
    assert.match(check.message, /Ne yapmalı:/i);
  }

  // CLI üzerinden dış host testi
  const cliRes = runCmdSync([
    '--project', 'tests/observe-app/src/ObserveBank.Web/ObserveBank.Web.csproj',
    '--otlp-endpoint', 'http://10.20.30.40:4318'
  ]);
  assert.notEqual(cliRes.status, 0);
  assert.match(cliRes.stderr, /OBSERVE_H3_EXPORTER_HOST_FORBIDDEN/);
  assert.match(cliRes.stderr, /Ne oldu:/);
  assert.match(cliRes.stderr, /Ne yapmalı:/);

  // Ortam değişkeni üzerinden dış host sızması da reddedilir
  const envRes = runCmdSync(
    ['--project', 'tests/observe-app/src/ObserveBank.Web/ObserveBank.Web.csproj'],
    { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://external-collector.example.org:4318' }
  );
  assert.notEqual(envRes.status, 0);
  assert.match(envRes.stderr, /OBSERVE_H3_EXPORTER_HOST_FORBIDDEN/);
});

test('H3-4 (Negatif): OTel ortam degiskenleri ebeveyn surece veya kullanici/sistem ortamina sizmiyor', () => {
  const otelKeys = [
    'CORECLR_ENABLE_PROFILING',
    'CORECLR_PROFILER',
    'CORECLR_PROFILER_PATH_64',
    'CORECLR_PROFILER_PATH_32',
    'COR_ENABLE_PROFILING',
    'COR_PROFILER',
    'DOTNET_STARTUP_HOOKS',
    'ASPNETCORE_HOSTINGSTARTUPASSEMBLIES',
    'OTEL_DOTNET_AUTO_HOME',
    'OTEL_SERVICE_NAME',
    'OTEL_EXPORTER_OTLP_ENDPOINT'
  ];

  const parentEnvBefore = {};
  for (const k of otelKeys) parentEnvBefore[k] = process.env[k];

  const tools = resolveObserveTools({ packageRoot: REPO_ROOT });
  const childEnv = buildChildOtelEnv({
    baseEnv: process.env,
    otelHome: tools.otelHome,
    serviceName: 'TestService',
    otlpHttpEndpoint: 'http://127.0.0.1:14318'
  });

  // Çocuk ortamda değişkenler var, ama process.env değişmedi
  assert.equal(childEnv.CORECLR_ENABLE_PROFILING, '1');
  assert.equal(childEnv.OTEL_SERVICE_NAME, 'TestService');
  for (const k of otelKeys) {
    assert.equal(process.env[k], parentEnvBefore[k], `Parent process.env.${k} was mutated!`);
  }

  // CMD kabuğunda TRACE_GOZLEM.cmd çağrıldıktan sonra ebeveyn CMD oturumuna değişken sızmadığını kanıtla
  const comspec = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
  const cmdCheck = spawnSync(
    comspec,
    [
      '/d', '/s', '/c',
      `call "${TRACE_GOZLEM_CMD}" --help >nul & echo LEAK_CHECK_CORECLR=%CORECLR_ENABLE_PROFILING% LEAK_CHECK_OTEL=%OTEL_DOTNET_AUTO_HOME% LEAK_CHECK_HOOK=%DOTNET_STARTUP_HOOKS%`
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true }
  );
  assert.equal(cmdCheck.status, 0);
  assert.match(cmdCheck.stdout, /LEAK_CHECK_CORECLR=%CORECLR_ENABLE_PROFILING%/);
  assert.match(cmdCheck.stdout, /LEAK_CHECK_OTEL=%OTEL_DOTNET_AUTO_HOME%/);
  assert.match(cmdCheck.stdout, /LEAK_CHECK_HOOK=%DOTNET_STARTUP_HOOKS%/);
});

test('H3-5 (Negatif): Span yok, profiler yuklenemedi, .NET Framework (net4x), port dolu ve x86/x64 uyumsuzlugu Turkce net mesaj uretir', { skip: !observeBuildReady() && skipMessage('.trace/observe-h1/bin ObserveBank derlemesi yok') }, async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'observe-h3-negatives-'));
  try {
    // 1. Span gelmiyor (uygulama OTel'siz başladı -> OBSERVE_H3_NO_SPANS_RECEIVED)
    const noSpanRes = await runTraceGozlem({
      targets: [
        {
          type: 'dll',
          path: join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'api', 'ObserveBank.Api.dll'),
          serviceName: 'ObserveBank.Api',
          urls: 'http://127.0.0.1:15592'
        }
      ],
      otlpPort: 14718,
      otlpGrpcPort: 14717,
      outDir: join(tmpDir, 'no-spans'),
      noBrowser: true,
      plainNoOtel: true,
      singleProject: true
    });
    assert.equal(noSpanRes.ok, false);
    assert.equal(noSpanRes.code, OBSERVE_H3_ERROR_CODES.NO_SPANS_RECEIVED);
    assert.match(noSpanRes.message, /OBSERVE_H3_NO_SPANS_RECEIVED/);
    assert.match(noSpanRes.message, /Ne oldu:.*hic span gelmiyor/i);
    assert.match(noSpanRes.message, /Ne yapmalı:.*TRACE_GOZLEM\.cmd/i);

    // 2. Profiler yüklenemedi (CORECLR -> OBSERVE_H3_PROFILER_LOAD_FAILED)
    const emptyOtelHome = join(tmpDir, 'empty-otel-home');
    mkdirSync(emptyOtelHome, { recursive: true });
    const profRes = validateOtelAutoHome(emptyOtelHome, 'x64');
    assert.equal(profRes.ok, false);
    assert.equal(profRes.code, OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED);
    assert.match(profRes.message, /OBSERVE_H3_PROFILER_LOAD_FAILED/);
    assert.match(profRes.message, /Ne oldu:.*CORECLR profiler yuklenemedi/i);
    assert.match(profRes.message, /Ne yapmalı:/i);

    // 3. .NET Framework (net4x) uygulaması (netfx yolu -> OBSERVE_H3_NETFX_APP)
    const netfxCsproj = join(tmpDir, 'LegacyBankWeb.csproj');
    writeFileSync(
      netfxCsproj,
      '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net472</TargetFramework></PropertyGroup></Project>\n'
    );
    const tools = resolveObserveTools({ packageRoot: REPO_ROOT });
    const netfxRes = inspectTargetCompatibility({
      targetType: 'project',
      targetPath: netfxCsproj,
      otelHome: tools.otelHome,
      hostArch: 'x64'
    });
    assert.equal(netfxRes.ok, false);
    assert.equal(netfxRes.code, OBSERVE_H3_ERROR_CODES.NETFX_APP);
    assert.match(netfxRes.netfxPath, /netfx[\\/]net472/i);
    assert.match(netfxRes.message, /OBSERVE_H3_NETFX_APP/);
    assert.match(netfxRes.message, /Ne oldu:.*\.NET Framework \(net472\)/i);
    assert.match(netfxRes.message, /Ne yapmalı:.*netfx/i);

    // 4. Port dolu (OBSERVE_H3_PORT_IN_USE)
    const dummyServer = net.createServer();
    await new Promise(r => dummyServer.listen(0, '127.0.0.1', r));
    const busyPort = dummyServer.address().port;
    try {
      const portRes = await checkPortAvailable(busyPort, '127.0.0.1', 'ObserveBank.Web');
      assert.equal(portRes.ok, false);
      assert.equal(portRes.code, OBSERVE_H3_ERROR_CODES.PORT_IN_USE);
      assert.match(portRes.message, /OBSERVE_H3_PORT_IN_USE/);
      assert.match(portRes.message, new RegExp(`Ne oldu:.*127\\.0\\.0\\.1:${busyPort} portu dolu`, 'i'));
      assert.match(portRes.message, /Ne yapmalı:/i);
    } finally {
      await new Promise(r => dummyServer.close(r));
    }

    // 5. x86/x64 uyumsuzluğu (OBSERVE_H3_ARCH_MISMATCH)
    const x86Csproj = join(tmpDir, 'X86BankApp.csproj');
    writeFileSync(
      x86Csproj,
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><PlatformTarget>x86</PlatformTarget></PropertyGroup></Project>\n'
    );
    const archRes = inspectTargetCompatibility({
      targetType: 'project',
      targetPath: x86Csproj,
      otelHome: tools.otelHome,
      hostArch: 'x64'
    });
    assert.equal(archRes.ok, false);
    assert.equal(archRes.code, OBSERVE_H3_ERROR_CODES.ARCH_MISMATCH);
    assert.match(archRes.message, /OBSERVE_H3_ARCH_MISMATCH/);
    assert.match(archRes.message, /Ne oldu:.*x86\/x64 mimari uyumsuzluğu/i);
    assert.match(archRes.message, /Ne yapmalı:.*CORECLR_PROFILER_PATH_32/i);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

const ESHOP_RUN_ROOT = 'C:/Users/ALİ/Desktop/banka-worktrees/wild-run/eShopOnWeb';
const ESHOP_STATIC_REPO = 'C:/Users/ALİ/Desktop/banka-worktrees/wild/eShopOnWeb';

test('H3-6 (Uctan uca eShopOnWeb): TRACE_GOZLEM.cmd --project ile eShopOnWeb Web + PublicApi ayni anda calisir, 7/7 etkilesim gozlenir ve int7 statik zinciriyle birlesir', { skip: (!existsSync(ESHOP_RUN_ROOT) && 'eShopOnWeb kaynagi yok') || (!nugetCacheReady() && skipMessage('.nuget-cache yok; --build ag ister')) }, () => withUiInputLock(async () => {
  const outDir = join(REPO_ROOT, '.trace', 'observe-h3', 'e2e-eshop');
  rmSync(outDir, { recursive: true, force: true });
  const screenshotPath = join(outDir, 'observe-h3-eshop-panel.png');

  mkdirSync(outDir, { recursive: true });
  const eshopClicks = join(outDir, 'eshop-clicks.json');
  writeFileSync(eshopClicks, JSON.stringify(buildEshopClicks('http://127.0.0.1:15691'), null, 2));
  const env = eshopEnv({
    catalogDb: join(outDir, 'eshop-catalog-runtime.db').replaceAll(String.fromCharCode(92), '/'),
    identityDb: join(outDir, 'eshop-identity-runtime.db').replaceAll(String.fromCharCode(92), '/'),
    apiUrl: 'http://127.0.0.1:15692',
    webUrl: 'http://127.0.0.1:15691'
  });
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
  const res = runCmdSync([
    '--project', join(ESHOP_RUN_ROOT, 'src/PublicApi/PublicApi.csproj'),
    '--service-name', 'eShopOnWeb.PublicApi',
    '--urls', 'http://127.0.0.1:15692',
    ...envArgs,
    '--project', join(ESHOP_RUN_ROOT, 'src/Web/Web.csproj'),
    '--service-name', 'eShopOnWeb.Web',
    '--urls', 'http://127.0.0.1:15691',
    ...envArgs,
    '--repo', ESHOP_STATIC_REPO,
    '--clicks', eshopClicks,
    '--keep-spans',
    '--otlp-port', '14818',
    '--otlp-grpc-port', '14817',
    '--out', outDir,
    '--screenshot', screenshotPath
  ]);

  assert.equal(res.status, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
  const summary = JSON.parse(res.stdout.trim());
  assert.equal(summary.status, 'PASS');
  assert.equal(summary.panelStatusLevel, 'GOZLENDI');
  assert.deepEqual(summary.serviceNamesConfigured, ['eShopOnWeb.PublicApi', 'eShopOnWeb.Web']);
  assert.deepEqual(summary.serviceNamesObserved, ['eShopOnWeb.PublicApi', 'eShopOnWeb.Web']);
  assert.equal(summary.totalCandidates, 58);
  assert.equal(summary.observedCount, 7);
  assert.equal(summary.unclickedCount, 51);
  assert.ok(existsSync(screenshotPath));
}));
