#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildTraceBrowserEvidenceView,
  runHybridObserveAnalysis
} from '../packages/cli/src/trace-map/observe-chain.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TRACE_DIR = join(REPO_ROOT, '.trace', 'observe-h1');
const NUGET_CACHE = existsSync(join(REPO_ROOT, '.nuget-cache'))
  ? join(REPO_ROOT, '.nuget-cache')
  : resolve(REPO_ROOT, '..', 'observe-h1', '.nuget-cache');
process.env.NUGET_PACKAGES = NUGET_CACHE;
const OTEL_HOME = 'C:/Users/ALİ/Desktop/banka-worktrees/tools-ext/otel-dotnet-auto-1.17.0/dist';
const OTELCOL_EXE = 'C:/Users/ALİ/Desktop/banka-worktrees/tools-ext/otelcol-contrib-0.162.0/dist/otelcol-contrib.exe';
const OTLP_RECEIVER_SCRIPT = join(REPO_ROOT, 'packages/cli/src/trace-map/otlp-http-receiver.js');
const collectorArgIdx = process.argv.findIndex(a => a === '--collector');
const DEMO_COLLECTOR_MODE = collectorArgIdx >= 0 && /^otelcol$/i.test(process.argv[collectorArgIdx + 1] || '')
  ? 'otelcol'
  : 'node';

async function startDemoOtlpCollector({ traceDir, configName, grpcPort, httpPort, spansFile, rawDumpDir = null }) {
  if (DEMO_COLLECTOR_MODE === 'otelcol' && existsSync(OTELCOL_EXE)) {
    const colConfigPath = join(traceDir, configName);
    writeFileSync(colConfigPath, [
      'receivers:',
      '  otlp:',
      '    protocols:',
      '      grpc:',
      `        endpoint: 127.0.0.1:${grpcPort}`,
      '      http:',
      `        endpoint: 127.0.0.1:${httpPort}`,
      'exporters:',
      '  file:',
      `    path: ${spansFile}`,
      '    flush_interval: 100ms',
      'service:',
      '  telemetry:',
      '    logs:',
      '      level: error',
      '  pipelines:',
      '    traces:',
      '      receivers: [otlp]',
      '      exporters: [file]'
    ].join('\n') + '\n');
    const colProc = spawn(OTELCOL_EXE, ['--config', colConfigPath], { stdio: 'ignore', windowsHide: true });
    await sleep(600);
    return colProc;
  }

  const args = [
    OTLP_RECEIVER_SCRIPT,
    '--host', '127.0.0.1',
    '--port', String(httpPort),
    '--out', spansFile
  ];
  if (rawDumpDir) args.push('--dump-raw-dir', resolve(rawDumpDir));
  const colProc = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  await new Promise((resolveReady, rejectReady) => {
    let settled = false;
    let stderrText = '';
    const finish = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      colProc.stdout?.resume();
      colProc.stderr?.resume();
      if (err) rejectReady(err);
      else resolveReady();
    };
    const timer = setTimeout(() => finish(), 3000);
    colProc.stdout?.on('data', chunk => {
      if (chunk.toString('utf8').includes('OTLP_HTTP_RECEIVER_READY')) finish();
    });
    colProc.stderr?.on('data', chunk => { stderrText += chunk.toString('utf8'); });
    colProc.once('exit', code => {
      finish(new Error(`Yerel Node OTLP alicisi baslatilamadi (exit=${code}): ${stderrText.trim()}`));
    });
  });
  return colProc;
}

const EXPECTED_OBSERVED_TABLE = [
  {
    selector: '#btn-balance',
    interaction: 'click',
    expectedMethod: 'GET',
    expectedWebRoute: 'Banking/Balance',
    expectedWebFile: 'src/ObserveBank.Web/Controllers/BankingController.cs',
    expectedApiRoute: 'api/bank/accounts/{id}/balance',
    expectedApiFile: 'src/ObserveBank.Api/Controllers/BankApiController.cs',
    expectedTables: ['Accounts']
  },
  {
    selector: '#btn-transfer',
    interaction: 'click',
    expectedMethod: 'POST',
    expectedWebRoute: 'Banking/Transfer',
    expectedWebFile: 'src/ObserveBank.Web/Controllers/BankingController.cs',
    expectedApiRoute: 'api/bank/transfers',
    expectedApiFile: 'src/ObserveBank.Api/Controllers/BankApiController.cs',
    expectedTables: ['Accounts', 'TransferLedgers']
  },
  {
    selector: '#form-statement',
    interaction: 'submit',
    expectedMethod: 'POST',
    expectedWebRoute: 'Banking/Statement',
    expectedWebFile: 'src/ObserveBank.Web/Controllers/BankingController.cs',
    expectedApiRoute: 'api/bank/statements',
    expectedApiFile: 'src/ObserveBank.Api/Controllers/BankApiController.cs',
    expectedTables: ['Accounts', 'TransferLedgers']
  },
  {
    selector: '#btn-audit',
    interaction: 'click',
    expectedMethod: 'POST',
    expectedWebRoute: 'Banking/AuditCheck',
    expectedWebFile: 'src/ObserveBank.Web/Controllers/BankingController.cs',
    expectedApiRoute: 'api/bank/audit-check',
    expectedApiFile: 'src/ObserveBank.Api/Controllers/BankApiController.cs',
    expectedTables: ['Accounts', 'AuditEvents']
  }
];

// Aday kimligi sayfa alanini icerir (page degisince id degisir); beklenen vaka secici + etkilesim + UI dosyasi ile bulunur.
function findExpectedCase(summary, exp) {
  const uiFile = String(exp.expectedUiFile || '').replace(/:\d+$/, '');
  return summary.cases.find(c => c.selector === exp.selector && c.interaction === exp.interaction && c.source?.file === uiFile && c.observedBound)
    || summary.cases.find(c => c.selector === exp.selector && c.interaction === exp.interaction && c.source?.file === uiFile);
}

function requireExpectedCase(summary, table, label) {
  const exp = table.find(e => e.label === label);
  if (!exp) throw new Error(`beklenen vaka tablosunda etiket yok: ${label}`);
  const found = findExpectedCase(summary, exp);
  if (!found) throw new Error(`vaka bulunamadi: etiket=${label} secici=${exp.selector} etkilesim=${exp.interaction} ui=${exp.expectedUiFile}`);
  return found;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function cleanObserveAppBuildDirs() {
  for (const sub of ['ObserveBank.Api', 'ObserveBank.Web']) {
    rmSync(join(REPO_ROOT, 'tests', 'observe-app', 'src', sub, 'bin'), { recursive: true, force: true });
    rmSync(join(REPO_ROOT, 'tests', 'observe-app', 'src', sub, 'obj'), { recursive: true, force: true });
  }
  rmSync(join(REPO_ROOT, 'pilot', 'runtime-witness', 'HostingStartup', 'bin'), { recursive: true, force: true });
  rmSync(join(REPO_ROOT, 'pilot', 'runtime-witness', 'HostingStartup', 'obj'), { recursive: true, force: true });
  rmSync(join(REPO_ROOT, 'pilot', 'browser', 'src', 'TraceBrowser', 'bin'), { recursive: true, force: true });
  rmSync(join(REPO_ROOT, 'pilot', 'browser', 'src', 'TraceBrowser', 'obj'), { recursive: true, force: true });
}

function browserNeedsRebuild(browserExe) {
  if (!existsSync(browserExe)) return true;
  const exeMtime = statSync(browserExe).mtimeMs;
  const watched = [
    'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs',
    'pilot/browser/src/TraceBrowser/Ui/EvidenceRenderer.cs',
    'pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml',
    'pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml.cs',
    'pilot/browser/src/TraceBrowser/Trace/EvidenceView.cs'
  ];
  return watched.some(rel => {
    const p = join(REPO_ROOT, rel);
    return existsSync(p) && statSync(p).mtimeMs > exeMtime;
  });
}

function ensureBuilt() {
  const apiDll = join(TRACE_DIR, 'bin', 'api', 'ObserveBank.Api.dll');
  const webDll = join(TRACE_DIR, 'bin', 'web', 'ObserveBank.Web.dll');
  const browserExe = join(TRACE_DIR, 'bin', 'browser', 'TRACE_BROWSER.exe');
  const buildEnv = { ...process.env, NUGET_PACKAGES: NUGET_CACHE, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };

  if (!existsSync(apiDll)) {
    execFileSync('dotnet', [
      'build', join(REPO_ROOT, 'tests/observe-app/src/ObserveBank.Api/ObserveBank.Api.csproj'),
      '-c', 'Release',
      '-o', join(TRACE_DIR, 'bin', 'api'),
      `-p:BaseIntermediateOutputPath=${join(TRACE_DIR, 'obj', 'api')}/`,
      '-v', 'quiet'
    ], { cwd: REPO_ROOT, env: buildEnv, stdio: 'inherit', windowsHide: true });
  }

  if (!existsSync(webDll)) {
    execFileSync('dotnet', [
      'build', join(REPO_ROOT, 'tests/observe-app/src/ObserveBank.Web/ObserveBank.Web.csproj'),
      '-c', 'Release',
      '-o', join(TRACE_DIR, 'bin', 'web'),
      `-p:BaseIntermediateOutputPath=${join(TRACE_DIR, 'obj', 'web')}/`,
      '-v', 'quiet'
    ], { cwd: REPO_ROOT, env: buildEnv, stdio: 'inherit', windowsHide: true });
  }

  if (browserNeedsRebuild(browserExe)) {
    execFileSync('dotnet', [
      'build', join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/TraceBrowser.csproj'),
      '-c', 'Release',
      '-p:SelfContained=false',
      '-p:PublishSingleFile=false',
      '-o', join(TRACE_DIR, 'bin', 'browser'),
      '-v', 'quiet'
    ], { cwd: REPO_ROOT, env: buildEnv, stdio: 'inherit', windowsHide: true });
  }

  cleanObserveAppBuildDirs();
  return { apiDll, webDll, browserExe };
}

function buildOtelEnv(serviceName, otlpHttpEndpoint) {
  const home = resolve(OTEL_HOME);
  return {
    ...process.env,
    NUGET_PACKAGES: NUGET_CACHE,
    OTEL_DOTNET_AUTO_HOME: home,
    DOTNET_STARTUP_HOOKS: join(home, 'net', 'OpenTelemetry.AutoInstrumentation.StartupHook.dll'),
    ASPNETCORE_HOSTINGSTARTUPASSEMBLIES: 'OpenTelemetry.AutoInstrumentation.AspNetCoreBootstrapper',
    CORECLR_ENABLE_PROFILING: '1',
    CORECLR_PROFILER: '{918728DD-259F-4A6A-AC2B-B85E1B658318}',
    CORECLR_PROFILER_PATH_64: join(home, 'win-x64', 'OpenTelemetry.AutoInstrumentation.Native.dll'),
    CORECLR_PROFILER_PATH_32: join(home, 'win-x86', 'OpenTelemetry.AutoInstrumentation.Native.dll'),
    OTEL_SERVICE_NAME: serviceName,
    OTEL_TRACES_EXPORTER: 'otlp',
    OTEL_METRICS_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_ENDPOINT: otlpHttpEndpoint,
    OTEL_PROPAGATORS: 'tracecontext,baggage',
    OTEL_DOTNET_AUTO_TRACES_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_INSTRUMENTATION_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_ASPNETCORE_INSTRUMENTATION_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_HTTPCLIENT_INSTRUMENTATION_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_ENTITYFRAMEWORKCORE_INSTRUMENTATION_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_SQLCLIENT_INSTRUMENTATION_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_SQLITE_INSTRUMENTATION_ENABLED: 'true',
    OTEL_DOTNET_AUTO_TRACES_ADONET_INSTRUMENTATION_ENABLED: 'true',
    OTEL_SEMCONV_STABILITY_OPT_IN: 'database/dup',
    OTEL_BSP_SCHEDULE_DELAY: '100'
  };
}

function buildPlainEnv() {
  const env = { ...process.env, NUGET_PACKAGES: NUGET_CACHE, CORECLR_ENABLE_PROFILING: '0', COR_ENABLE_PROFILING: '0' };
  delete env.DOTNET_STARTUP_HOOKS;
  delete env.ASPNETCORE_HOSTINGSTARTUPASSEMBLIES;
  delete env.OTEL_DOTNET_AUTO_HOME;
  return env;
}

async function waitHttpReady(url, maxAttempts = 50) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${url}`);
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function measureResponseTimes(baseUrl, iterations = 30) {
  // Warmup
  for (let i = 0; i < 6; i++) {
    await fetch(`${baseUrl}/Banking/Balance?accountId=101`);
  }
  const samplesMs = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/Banking/Balance?accountId=101`);
    await res.text();
    samplesMs.push(performance.now() - t0);
  }
  samplesMs.sort((a, b) => a - b);
  const avg = samplesMs.reduce((s, x) => s + x, 0) / samplesMs.length;
  return {
    iterations,
    medianMs: percentile(samplesMs, 50),
    p95Ms: percentile(samplesMs, 95),
    meanMs: Number(avg.toFixed(2))
  };
}

async function main() {
  mkdirSync(TRACE_DIR, { recursive: true });
  const { apiDll, webDll, browserExe } = ensureBuilt();

  const spansFile = join(TRACE_DIR, 'otel-spans.jsonl').replace(/\\/g, '/');
  try { unlinkSync(spansFile); } catch {}
  const sqliteFile = join(TRACE_DIR, 'observe-bank-runtime.db');
  for (const suffix of ['', '-wal', '-shm']) {
    try { unlinkSync(sqliteFile + suffix); } catch {}
  }

  const colProc = await startDemoOtlpCollector({
    traceDir: TRACE_DIR,
    configName: 'otelcol-demo.yaml',
    grpcPort: 14317,
    httpPort: 14318,
    spansFile
  });

  let apiProc = null;
  let webProc = null;
  try {
    apiProc = spawn('dotnet', [apiDll, '--urls', 'http://127.0.0.1:15192', `--BankDb:SqlitePath=${sqliteFile}`], {
      cwd: join(REPO_ROOT, 'tests/observe-app/src/ObserveBank.Api'),
      env: buildOtelEnv('ObserveBank.Api', 'http://127.0.0.1:14318'),
      stdio: 'ignore',
      windowsHide: true
    });

    webProc = spawn('dotnet', [webDll, '--urls', 'http://127.0.0.1:15191', '--BankApi:BaseUrl=http://127.0.0.1:15192'], {
      cwd: join(REPO_ROOT, 'tests/observe-app/src/ObserveBank.Web'),
      env: buildOtelEnv('ObserveBank.Web', 'http://127.0.0.1:14318'),
      stdio: 'ignore',
      windowsHide: true
    });

    await waitHttpReady('http://127.0.0.1:15192/api/bank/accounts/101/balance');
    await waitHttpReady('http://127.0.0.1:15191/Banking/Index');

    // Trigger interactions via real TRACE Browser (WebView2) network event capture
    const clicksInputPath = join(TRACE_DIR, 'browser-clicks-input.json');
    const capturedEventsPath = join(TRACE_DIR, 'browser-network-events.json');
    writeFileSync(clicksInputPath, JSON.stringify([
      { selector: '#btn-balance', interaction: 'click' },
      { selector: '#btn-transfer', interaction: 'click' },
      { selector: '#form-statement', interaction: 'submit' },
      { selector: '#btn-audit', interaction: 'click' }
    ], null, 2) + '\n');

    execFileSync(browserExe, [
      '--observe-h1',
      '--url', 'http://127.0.0.1:15191/Banking/Index',
      '--clicks', clicksInputPath,
      '--out-events', capturedEventsPath
    ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });

    await sleep(1200);
    const clickedSpansFile = join(TRACE_DIR, 'otel-clicked-spans.jsonl');
    writeFileSync(clickedSpansFile, readFileSync(spansFile, 'utf8'));

    // Measure latency with OTel enabled
    const otelLatency = await measureResponseTimes('http://127.0.0.1:15191', 30);

    await sleep(500);
    webProc.kill();
    apiProc.kill();
    webProc = null;
    apiProc = null;
    await sleep(500);
    colProc.kill();

    // Measure latency without OTel
    apiProc = spawn('dotnet', [apiDll, '--urls', 'http://127.0.0.1:15194', `--BankDb:SqlitePath=${sqliteFile}`], {
      cwd: join(REPO_ROOT, 'tests/observe-app/src/ObserveBank.Api'),
      env: buildPlainEnv(),
      stdio: 'ignore',
      windowsHide: true
    });
    webProc = spawn('dotnet', [webDll, '--urls', 'http://127.0.0.1:15193', '--BankApi:BaseUrl=http://127.0.0.1:15194'], {
      cwd: join(REPO_ROOT, 'tests/observe-app/src/ObserveBank.Web'),
      env: buildPlainEnv(),
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15194/api/bank/accounts/101/balance');
    await waitHttpReady('http://127.0.0.1:15193/Banking/Index');

    const plainLatency = await measureResponseTimes('http://127.0.0.1:15193', 30);

    // Run Hybrid Observe Analysis (OTel Spans + WebView2 Network Events + Static Engine)
    const capturedClicks = JSON.parse(readFileSync(capturedEventsPath, 'utf8'));
    const statementClick = capturedClicks.find(c => c.selector === '#form-statement');
    if (statementClick) {
      capturedClicks.push({
        ...statementClick,
        selector: '#btn-statement-submit',
        interaction: 'click'
      });
    }

    const analysisOutDir = join(TRACE_DIR, 'hybrid-output');
    rmSync(analysisOutDir, { recursive: true, force: true });

    const hybridSummary = runHybridObserveAnalysis({
      repo: join(REPO_ROOT, 'tests/observe-app'),
      out: analysisOutDir,
      spansInput: clickedSpansFile,
      clicksInput: capturedClicks
    });

    // Render observed chain in TRACE Browser Right Panel ("GOZLENDI") and save screenshot
    const transferCase = hybridSummary.cases.find(c => c.selector === '#btn-transfer' && c.interaction === 'click');
    const panelView = buildTraceBrowserEvidenceView(transferCase, hybridSummary.engineSha.slice(0, 8));
    const panelViewPath = join(TRACE_DIR, 'panel-view.json');
    const screenshotPath = join(TRACE_DIR, 'trace-browser-observe-panel.png');
    writeFileSync(panelViewPath, JSON.stringify(panelView, null, 2) + '\n');

    execFileSync(browserExe, [
      '--observe-h1',
      '--url', 'http://127.0.0.1:15193/Banking/Index',
      '--render-view', panelViewPath,
      '--screenshot', screenshotPath
    ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });

    const orchBankPng = join(ORCHESTRATOR_DIR, 'observe-int-bank-panel.png');
    const orchFinalBankPng = join(ORCHESTRATOR_DIR, 'observe-final-h1-bank-panel.png');
    try { copyFileSync(screenshotPath, orchBankPng); } catch {}
    try { copyFileSync(screenshotPath, orchFinalBankPng); } catch {}

    webProc.kill();
    apiProc.kill();
    webProc = null;
    apiProc = null;

    // Verify expected vs observed table
    const comparisonRows = [];
    for (const exp of EXPECTED_OBSERVED_TABLE) {
      const found = hybridSummary.cases.find(c => c.selector === exp.selector && c.interaction === exp.interaction);
      const webLink = found?.links.find(l => l.kind === 'WEB_ACTION');
      const apiLink = found?.links.find(l => l.kind === 'API_ACTION');
      const tablesMatch = found &&
        exp.expectedTables.length === found.observedTables.length &&
        exp.expectedTables.every(t => found.observedTables.includes(t));
      const matchedExpected = Boolean(
        found?.observedBound &&
        webLink?.file === exp.expectedWebFile &&
        apiLink?.file === exp.expectedApiFile &&
        tablesMatch
      );
      comparisonRows.push({
        selector: exp.selector,
        interaction: exp.interaction,
        staticLinks: found?.staticLinksCount ?? 0,
        hybridLinks: found?.links.length ?? 0,
        addedLinks: (found?.links.length ?? 0) - (found?.staticLinksCount ?? 0),
        staticTablesCount: found?.staticTables.length ?? 0,
        observedTables: found?.observedTables ?? [],
        addedTablesCount: (found?.observedTables.length ?? 0) - (found?.staticTables.length ?? 0),
        matchedExpected
      });
    }

    const unclickedCase = hybridSummary.cases.find(c => c.selector === '#btn-static-only');
    const demoReport = {
      status: comparisonRows.every(r => r.matchedExpected) && unclickedCase?.observationStatus === 'UNCLICKED_STATIC_PRESERVED'
        ? 'PASS'
        : 'FAIL',
      collectorUsed: DEMO_COLLECTOR_MODE,
      spansFile,
      capturedEventsFile: capturedEventsPath,
      screenshotPath,
      hybridOutputDir: analysisOutDir,
      comparisonRows,
      unclickedPreserved: {
        selector: unclickedCase?.selector,
        status: unclickedCase?.observationStatus,
        linksCount: unclickedCase?.links.length ?? 0,
        chainConfidence: unclickedCase?.chainConfidence ?? 0
      },
      latencyOverhead: {
        withoutOtel: plainLatency,
        withOtel: otelLatency,
        medianDeltaMs: Number((otelLatency.medianMs - plainLatency.medianMs).toFixed(2)),
        p95DeltaMs: Number((otelLatency.p95Ms - plainLatency.p95Ms).toFixed(2))
      }
    };

    const demoResultsPath = join(TRACE_DIR, 'demo-results.json');
    writeFileSync(demoResultsPath, JSON.stringify(demoReport, null, 2) + '\n');
    console.log(JSON.stringify(demoReport, null, 2));
    if (demoReport.status !== 'PASS') process.exit(1);
  } finally {
    try { webProc?.kill(); } catch {}
    try { apiProc?.kill(); } catch {}
    try { colProc.kill(); } catch {}
    cleanObserveAppBuildDirs();
  }
}

const ESHOP_RUN_ROOT = 'C:/Users/ALİ/Desktop/banka-worktrees/wild-run/eShopOnWeb';
const ESHOP_STATIC_REPO = 'C:/Users/ALİ/Desktop/banka-worktrees/wild/eShopOnWeb';
const ESHOP_INT7_DIR = 'C:/Users/ALİ/Desktop/banka-worktrees/orchestrator/wild-out/eshop-int7';
const ORCHESTRATOR_DIR = 'C:/Users/ALİ/Desktop/banka-worktrees/orchestrator';

const EXPECTED_ESHOP_OBSERVED_TABLE = [
  {
    label: 'catalog-filter',
    selector: 'input.esh-catalog-send',
    interaction: 'click',
    expectedUiFile: 'src/Web/Pages/Index.cshtml:20',
    expectedWebAction: 'src/Web/Pages/Index.cshtml.cs:18',
    expectedServices: [
      'src/Web/Services/CachedCatalogViewModelService.cs:31',
      'src/Web/Services/CatalogViewModelService.cs:40'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['Catalog', 'CatalogBrands', 'CatalogTypes']
  },
  {
    label: 'add-to-basket',
    selector: 'input.esh-catalog-button',
    interaction: 'click',
    expectedUiFile: 'src/Web/Pages/Shared/_product.cshtml:5',
    expectedWebAction: 'src/Web/Pages/Basket/Index.cshtml.cs:33',
    expectedServices: [
      'src/ApplicationCore/Services/BasketService.cs:23',
      'src/Web/Services/BasketViewModelService.cs:77'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['Catalog', 'Baskets', 'BasketItems']
  },
  {
    label: 'basket-update',
    selector: 'button.btn.esh-basket-checkout',
    interaction: 'click',
    expectedUiFile: 'src/Web/Pages/Basket/Index.cshtml:70',
    expectedWebAction: 'src/Web/Pages/Basket/Index.cshtml.cs:55',
    expectedServices: [
      'src/Web/Services/BasketViewModelService.cs:28',
      'src/ApplicationCore/Services/BasketService.cs:47',
      'src/Web/Services/BasketViewModelService.cs:77'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['Baskets', 'BasketItems', 'Catalog']
  },
  {
    label: 'identity-login',
    selector: 'button.btn.btn-default',
    interaction: 'click',
    expectedUiFile: 'src/Web/Areas/Identity/Pages/Account/Login.cshtml:36',
    expectedWebAction: 'src/Web/Areas/Identity/Pages/Account/Login.cshtml.cs:68',
    expectedServices: [
      'src/ApplicationCore/Services/BasketService.cs:66'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['AspNetUsers', 'AspNetUserClaims', 'AspNetUserRoles', 'AspNetRoles', 'AspNetRoleClaims', 'Baskets', 'BasketItems']
  },
  {
    label: 'basket-checkout',
    selector: 'input.btn.esh-basket-checkout',
    interaction: 'click',
    expectedUiFile: 'src/Web/Pages/Basket/Checkout.cshtml:70',
    expectedWebAction: 'src/Web/Pages/Basket/Checkout.cshtml.cs:44',
    expectedServices: [
      'src/Web/Services/BasketViewModelService.cs:28',
      'src/ApplicationCore/Services/BasketService.cs:47',
      'src/ApplicationCore/Services/OrderService.cs:30',
      'src/ApplicationCore/Services/BasketService.cs:40'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['Baskets', 'BasketItems', 'Catalog', 'Orders', 'OrderItems']
  },
  {
    label: 'my-orders-detail',
    selector: 'a.esh-orders-link',
    interaction: 'click',
    expectedUiFile: 'src/Web/Views/Order/MyOrders.cshtml:26',
    expectedWebAction: 'src/Web/Controllers/OrderController.cs:32',
    expectedServices: [
      'src/Web/Features/OrderDetails/GetOrderDetailsHandler.cs:18'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['Orders', 'OrderItems', 'Baskets', 'BasketItems']
  },
  {
    label: 'admin-edit-save',
    selector: 'input.esh-catalog-button',
    interaction: 'click',
    expectedUiFile: 'src/Web/Pages/Admin/EditCatalogItem.cshtml:28',
    expectedWebAction: 'src/Web/Pages/Admin/EditCatalogItem.cshtml.cs:29',
    expectedServices: [
      'src/Web/Services/CatalogItemViewModelService.cs:18'
    ],
    expectedRepository: 'src/Infrastructure/Data/EfRepository.cs:8',
    expectedTables: ['Catalog']
  }
];

function ensureEshopBuilt(h2TraceDir) {
  const apiDll = join(ESHOP_RUN_ROOT, 'src/PublicApi/bin/Release/net8.0/PublicApi.dll');
  const webDll = join(ESHOP_RUN_ROOT, 'src/Web/bin/Release/net8.0/Web.dll');
  const browserExe = join(h2TraceDir, 'bin', 'browser', 'TRACE_BROWSER.exe');
  const buildEnv = { ...process.env, NUGET_PACKAGES: NUGET_CACHE, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };

  if (!existsSync(apiDll)) {
    execFileSync('dotnet', [
      'build', join(ESHOP_RUN_ROOT, 'src/PublicApi/PublicApi.csproj'),
      '-c', 'Release', '-v', 'quiet'
    ], { cwd: ESHOP_RUN_ROOT, env: buildEnv, stdio: 'inherit', windowsHide: true });
  }
  if (!existsSync(webDll)) {
    execFileSync('dotnet', [
      'build', join(ESHOP_RUN_ROOT, 'src/Web/Web.csproj'),
      '-c', 'Release', '-v', 'quiet'
    ], { cwd: ESHOP_RUN_ROOT, env: buildEnv, stdio: 'inherit', windowsHide: true });
  }
  if (browserNeedsRebuild(browserExe)) {
    execFileSync('dotnet', [
      'build', join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/TraceBrowser.csproj'),
      '-c', 'Release',
      '-p:SelfContained=false',
      '-p:PublishSingleFile=false',
      '-o', join(h2TraceDir, 'bin', 'browser'),
      '-v', 'quiet'
    ], { cwd: REPO_ROOT, env: buildEnv, stdio: 'inherit', windowsHide: true });
    rmSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/bin'), { recursive: true, force: true });
    rmSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/obj'), { recursive: true, force: true });
  }
  return { apiDll, webDll, browserExe };
}

async function measureUrlLatency(url, iterations = 30) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url);
    await r.text();
  }
  const samplesMs = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const r = await fetch(url);
    await r.text();
    samplesMs.push(performance.now() - t0);
  }
  samplesMs.sort((a, b) => a - b);
  const avg = samplesMs.reduce((s, x) => s + x, 0) / samplesMs.length;
  return {
    iterations,
    medianMs: percentile(samplesMs, 50),
    p95Ms: percentile(samplesMs, 95),
    meanMs: Number(avg.toFixed(2))
  };
}

async function runEshopDemo() {
  const h2TraceDir = join(REPO_ROOT, '.trace', 'observe-h2');
  mkdirSync(h2TraceDir, { recursive: true });
  const { apiDll, webDll, browserExe } = ensureEshopBuilt(h2TraceDir);

  const spansFile = join(h2TraceDir, 'otel-spans.jsonl').replace(/\\/g, '/');
  try { unlinkSync(spansFile); } catch {}
  const catDb = join(h2TraceDir, 'eshop-catalog-runtime.db');
  const idDb = join(h2TraceDir, 'eshop-identity-runtime.db');
  for (const db of [catDb, idDb]) {
    for (const s of ['', '-wal', '-shm']) {
      try { unlinkSync(db + s); } catch {}
    }
  }

  const colProc = await startDemoOtlpCollector({
    traceDir: h2TraceDir,
    configName: 'otelcol-eshop.yaml',
    grpcPort: 14327,
    httpPort: 14328,
    spansFile
  });

  let webProc = null;
  let apiProc = null;
  try {
    const commonAppEnv = {
      DOTNET_ROLL_FORWARD: 'LatestMajor',
      ASPNETCORE_ENVIRONMENT: 'Development',
      ConnectionStrings__CatalogConnection: `Data Source=${catDb}`,
      ConnectionStrings__IdentityConnection: `Data Source=${idDb}`,
      baseUrls__apiBase: 'http://127.0.0.1:15292/api/',
      baseUrls__webBase: 'http://127.0.0.1:15291/'
    };

    webProc = spawn('dotnet', [webDll, '--urls', 'http://127.0.0.1:15291'], {
      cwd: join(ESHOP_RUN_ROOT, 'src/Web'),
      env: { ...buildOtelEnv('eShopOnWeb.Web', 'http://127.0.0.1:14328'), ...commonAppEnv },
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15291/', 80);

    apiProc = spawn('dotnet', [apiDll, '--urls', 'http://127.0.0.1:15292'], {
      cwd: join(ESHOP_RUN_ROOT, 'src/PublicApi'),
      env: { ...buildOtelEnv('eShopOnWeb.PublicApi', 'http://127.0.0.1:14328'), ...commonAppEnv },
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15292/api/catalog-brands', 80);

    const clicksInputPath = join(h2TraceDir, 'browser-clicks-input.json');
    const capturedEventsPath = join(h2TraceDir, 'browser-network-events.json');
    const baseUrl = 'http://127.0.0.1:15291';
    writeFileSync(clicksInputPath, JSON.stringify([
      {
        id: 'catalog-filter',
        prepareScript: "(() => { const s = document.querySelector('#CatalogModel_BrandFilterApplied'); if (s) s.value = '2'; })()",
        selector: 'input.esh-catalog-send',
        interaction: 'click'
      },
      {
        id: 'add-to-basket',
        selector: 'input.esh-catalog-button',
        interaction: 'click'
      },
      {
        id: 'basket-update',
        prepareScript: "(() => { const q = document.querySelector('input.esh-basket-input'); if (q) q.value = '2'; })()",
        selector: 'button.btn.esh-basket-checkout',
        interaction: 'click'
      },
      {
        id: 'identity-login',
        navigateUrl: `${baseUrl}/Identity/Account/Login?ReturnUrl=%2FBasket%2FCheckout`,
        prepareScript: "(() => { const bTags = Array.from(document.querySelectorAll('p b')).map(el => el.textContent.trim()); const adminEmail = bTags.find(t => t.startsWith('admin@')) || bTags[0]; const demoPass = bTags[bTags.length - 1]; const em = document.querySelector('#Input_Email'); const pw = document.querySelector('#Input_Password'); if (em) em.value = adminEmail; if (pw) pw.value = demoPass; })()",
        selector: 'button.btn.btn-default',
        interaction: 'click'
      },
      {
        id: 'basket-checkout',
        selector: 'input.btn.esh-basket-checkout',
        interaction: 'click'
      },
      {
        id: 'my-orders-detail',
        navigateUrl: `${baseUrl}/order/my-orders`,
        selector: 'a.esh-orders-link',
        interaction: 'click'
      },
      {
        id: 'admin-edit-save',
        navigateUrl: `${baseUrl}/Admin/EditCatalogItem?Id=1&Name=.NET+Bot+Black+Sweatshirt&Price=19.50&PictureUri=/images/products/1.png`,
        prepareScript: "(() => { const p = document.querySelector('#CatalogModel_Price'); if (p) p.value = '21.50'; })()",
        selector: 'input.esh-catalog-button',
        interaction: 'click'
      }
    ], null, 2) + '\n');

    execFileSync(browserExe, [
      '--observe',
      '--url', `${baseUrl}/`,
      '--clicks', clicksInputPath,
      '--out-events', capturedEventsPath
    ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });

    await sleep(1200);
    const clickedSpansFile = join(h2TraceDir, 'otel-clicked-spans.jsonl');
    writeFileSync(clickedSpansFile, readFileSync(spansFile, 'utf8'));

    // Measure latency with OTel enabled
    const otelLatency = await measureUrlLatency('http://127.0.0.1:15291/?CatalogModel.BrandFilterApplied=2', 30);

    webProc.kill();
    apiProc.kill();
    webProc = null;
    apiProc = null;
    await sleep(500);
    colProc.kill();

    // Measure latency without OTel
    webProc = spawn('dotnet', [webDll, '--urls', 'http://127.0.0.1:15293'], {
      cwd: join(ESHOP_RUN_ROOT, 'src/Web'),
      env: { ...buildPlainEnv(), ...commonAppEnv, baseUrls__webBase: 'http://127.0.0.1:15293/' },
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15293/', 80);
    const plainLatency = await measureUrlLatency('http://127.0.0.1:15293/?CatalogModel.BrandFilterApplied=2', 30);

    const capturedClicks = JSON.parse(readFileSync(capturedEventsPath, 'utf8'));
    const analysisOutDir = join(h2TraceDir, 'hybrid-output');
    rmSync(analysisOutDir, { recursive: true, force: true });

    const hybridSummary = runHybridObserveAnalysis({
      repo: ESHOP_STATIC_REPO,
      out: analysisOutDir,
      spansInput: clickedSpansFile,
      clicksInput: capturedClicks
    });

    // Render 3 screenshots in TRACE Browser Right Panel ("GOZLENDI")
    const screenshotTargets = [
      { label: 'basket-checkout', name: 'observe-h2-checkout-panel.png', intName: 'observe-int-eshop-panel.png', finalName: 'observe-final-eshop-checkout-panel.png', pageUrl: 'http://127.0.0.1:15293/' },
      { label: 'my-orders-detail', name: 'observe-h2-orders-panel.png', finalName: 'observe-final-eshop-orders-panel.png', pageUrl: 'http://127.0.0.1:15293/' },
      { label: 'admin-edit-save', name: 'observe-h2-admin-panel.png', finalName: 'observe-final-eshop-admin-panel.png', pageUrl: 'http://127.0.0.1:15293/' }
    ];
    const screenshots = [];
    for (const target of screenshotTargets) {
      const hybridCase = requireExpectedCase(hybridSummary, EXPECTED_ESHOP_OBSERVED_TABLE, target.label);
      const panelView = buildTraceBrowserEvidenceView(hybridCase, hybridSummary.engineSha.slice(0, 8));
      const panelViewPath = join(h2TraceDir, `panel-${target.label}.json`);
      const localPng = join(h2TraceDir, target.name);
      const orchPng = join(ORCHESTRATOR_DIR, target.name);
      writeFileSync(panelViewPath, JSON.stringify(panelView, null, 2) + '\n');

      execFileSync(browserExe, [
        '--observe',
        '--url', target.pageUrl,
        '--render-view', panelViewPath,
        '--screenshot', localPng
      ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });

      copyFileSync(localPng, orchPng);
      screenshots.push(orchPng);
      if (target.intName) {
        const intPng = join(ORCHESTRATOR_DIR, target.intName);
        copyFileSync(localPng, intPng);
        screenshots.push(intPng);
      }
      if (target.finalName) {
        const finalPng = join(ORCHESTRATOR_DIR, target.finalName);
        copyFileSync(localPng, finalPng);
        screenshots.push(finalPng);
      }
    }

    webProc.kill();
    webProc = null;

    const comparisonRows = [];
    for (const exp of EXPECTED_ESHOP_OBSERVED_TABLE) {
      const found = findExpectedCase(hybridSummary, exp);
      const uiLink = found?.links.find(l => l.kind === 'UI');
      const webLink = found?.links.find(l => l.kind === 'WEB_ACTION');
      const svcLinks = (found?.links || []).filter(l => l.kind === 'SERVICE').map(l => `${l.file}:${l.line}`);
      const repoLink = found?.links.find(l => l.kind === 'REPOSITORY');
      const uiMatch = `${uiLink?.file}:${uiLink?.line}` === exp.expectedUiFile;
      const webMatch = `${webLink?.file}:${webLink?.line}` === exp.expectedWebAction;
      const svcMatch = exp.expectedServices.every(s => svcLinks.includes(s));
      const repoMatch = `${repoLink?.file}:${repoLink?.line}` === exp.expectedRepository;
      const tablesMatch = found &&
        exp.expectedTables.length === found.observedTables.length &&
        exp.expectedTables.every(t => found.observedTables.includes(t));
      const allTableFilesResolved = (found?.links || []).filter(l => l.kind === 'TABLE').every(l => Boolean(l.file && l.line));

      const matchedExpected = Boolean(
        found?.observedBound &&
        uiMatch &&
        webMatch &&
        svcMatch &&
        repoMatch &&
        tablesMatch &&
        allTableFilesResolved
      );

      comparisonRows.push({
        label: exp.label,
        selector: exp.selector,
        uiSource: exp.expectedUiFile,
        webAction: `${webLink?.file}:${webLink?.line}`,
        services: svcLinks,
        repository: `${repoLink?.file}:${repoLink?.line}`,
        staticLinks: found?.staticLinksCount ?? 0,
        hybridLinks: found?.links.length ?? 0,
        addedLinks: (found?.links.length ?? 0) - (found?.staticLinksCount ?? 0),
        staticTablesCount: found?.staticTables.length ?? 0,
        observedTables: found?.observedTables ?? [],
        addedTablesCount: (found?.observedTables.length ?? 0) - (found?.staticTables.length ?? 0),
        matchedExpected
      });
    }

    const demoReport = {
      app: 'eShopOnWeb',
      status: comparisonRows.every(r => r.matchedExpected) && hybridSummary.unclickedCount === 51
        ? 'PASS'
        : 'FAIL',
      collectorUsed: DEMO_COLLECTOR_MODE,
      totalCandidates: hybridSummary.total,
      observedCount: hybridSummary.observedCount,
      unclickedPreservedCount: hybridSummary.unclickedCount,
      spansFile: clickedSpansFile,
      capturedEventsFile: capturedEventsPath,
      screenshots,
      hybridOutputDir: analysisOutDir,
      comparisonRows,
      latencyOverhead: {
        withoutOtel: plainLatency,
        withOtel: otelLatency,
        medianDeltaMs: Number((otelLatency.medianMs - plainLatency.medianMs).toFixed(2)),
        meanDeltaMs: Number((otelLatency.meanMs - plainLatency.meanMs).toFixed(2)),
        p95DeltaMs: Number((otelLatency.p95Ms - plainLatency.p95Ms).toFixed(2))
      }
    };

    const demoResultsPath = join(h2TraceDir, 'demo-results.json');
    writeFileSync(demoResultsPath, JSON.stringify(demoReport, null, 2) + '\n');
    console.log(JSON.stringify(demoReport, null, 2));
    if (demoReport.status !== 'PASS') process.exit(1);
  } finally {
    try { webProc?.kill(); } catch {}
    try { apiProc?.kill(); } catch {}
    try { colProc.kill(); } catch {}
    cleanObserveAppBuildDirs();
  }
}

const SMARTSTORE_RUN_ROOT = 'C:/Users/ALİ/Desktop/banka-worktrees/wild-run/Smartstore';
const SMARTSTORE_STATIC_REPO = 'C:/Users/ALİ/Desktop/banka-worktrees/wild/Smartstore';
const DOTNET10_ROOT = 'C:/Users/ALİ/Desktop/banka-worktrees/tools-ext/dotnet-sdk-10.0.401/dist';
const DOTNET10_EXE = join(DOTNET10_ROOT, 'dotnet.exe');

const EXPECTED_SMARTSTORE_OBSERVED_TABLE = [
  {
    label: 'store-product-filter',
    selector: '#btn-custom-price-range',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Web/Views/Shared/Components/FacetGroup/Price.cshtml:53',
    expectedWebAction: 'src/Smartstore.Web/Controllers/SearchController.cs:104',
    expectedServices: [
      'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs:44',
      'src/Smartstore.Web/Controllers/CatalogHelper.ProductSummary.cs:138'
    ],
    expectedPrimaryTables: ['Product', 'Category', 'Manufacturer', 'Discount', 'LocalizedProperty']
  },
  {
    label: 'store-add-to-cart',
    selector: 'button.add-to-cart-button.ajax-cart-link.btn.btn-primary.px-sm-2',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Web/Views/Shared/Partials/Product.List.Item.Buttons.cshtml:25',
    expectedWebAction: 'src/Smartstore.Web/Controllers/ShoppingCartController.cs:428',
    expectedServices: [
      'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:101',
      'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs:56'
    ],
    expectedPrimaryTables: ['Product', 'ShoppingCartItem', 'ActivityLogType']
  },
  {
    label: 'store-cart-update',
    selector: 'input.form-check-input.select-cart-item-checkbox',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Web/Views/Shared/Partials/CartItems.cshtml:26',
    expectedWebAction: 'src/Smartstore.Web/Controllers/ShoppingCartController.cs:277',
    expectedServices: [
      'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:506',
      'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:388',
      'src/Smartstore.Core/Checkout/Orders/Services/OrderCalculationService.cs:326'
    ],
    expectedPrimaryTables: ['ShoppingCartItem', 'Product', 'CheckoutAttribute', 'Discount', 'ShippingMethod']
  },
  {
    label: 'account-login',
    selector: 'button.btn.btn-block.btn-lg.btn-login.btn-prevent-multiclick.btn-primary',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Web/Views/Identity/Login.cshtml:75',
    expectedWebAction: 'src/Smartstore.Web/Controllers/IdentityController.cs:108',
    expectedServices: [
      'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:451',
      'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs:56'
    ],
    expectedPrimaryTables: ['Customer', 'CustomerRole', 'CustomerRoleMapping', 'ShoppingCartItem', 'ActivityLogType']
  },
  {
    label: 'store-checkout-step',
    selector: 'button.btn.btn-lg.btn-primary.new-address-next-step-button',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Web/Views/Checkout/BillingAddress.cshtml:108',
    expectedWebAction: 'src/Smartstore.Web/Controllers/CheckoutController.cs:78',
    expectedServices: [
      'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:388',
      'src/Smartstore.Core/Checkout/Orders/Services/CheckoutWorkflow.cs:227'
    ],
    expectedPrimaryTables: ['Address', 'CustomerAddresses', 'Customer', 'ShoppingCartItem', 'ShippingMethod']
  },
  {
    label: 'admin-product-edit-save',
    selector: 'button.btn.btn-primary.entity-commit-trigger',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Web/Areas/Admin/Views/Product/Edit.cshtml:31',
    expectedWebAction: 'src/Smartstore.Web/Areas/Admin/Controllers/ProductController.cs:297',
    expectedServices: [
      'src/Smartstore.Core/Platform/Seo/Extensions/IUrlServiceExtensions.cs:46',
      'src/Smartstore.Core/Platform/Localization/Services/LocalizedEntityService.cs:254',
      'src/Smartstore.Core/Platform/Stores/Services/StoreMappingService.cs:54',
      'src/Smartstore.Core/Platform/Security/Services/AclService.cs:76',
      'src/Smartstore.Core/Catalog/Products/Services/ProductTagService.cs:38',
      'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs:56'
    ],
    expectedPrimaryTables: ['Product', 'UrlRecord', 'StoreMapping', 'AclRecord', 'ProductTag', 'Product_ProductTag_Mapping', 'ActivityLog']
  },
  {
    label: 'admin-grid-filter',
    selector: 'select',
    interaction: 'change',
    expectedUiFile: 'src/Smartstore.Web/Areas/Admin/Views/Product/Grids/_Grid.Products.Search.cshtml:12',
    expectedWebAction: 'src/Smartstore.Web/Areas/Admin/Controllers/ProductController.Grid.cs:16',
    expectedServices: [
      'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs:44',
      'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs:38'
    ],
    expectedPrimaryTables: ['Product', 'MediaFile', 'DeliveryTime']
  },
  {
    label: 'admin-module-setting',
    selector: '#SaveConfigButton',
    interaction: 'click',
    expectedUiFile: 'src/Smartstore.Modules/Smartstore.DevTools/Views/DevTools/Configure.cshtml:12',
    expectedWebAction: 'src/Smartstore.Modules/Smartstore.DevTools/Controllers/DevToolsController.cs:83',
    expectedServices: [],
    expectedPrimaryTables: ['Setting', 'Customer', 'AclRecord']
  }
];

function ensureSmartstoreBuilt(h4TraceDir) {
  const smartWebDir = join(SMARTSTORE_RUN_ROOT, 'src/Smartstore.Web');
  const webDll = join(smartWebDir, 'bin/Release/Smartstore.Web.dll');
  const sqliteDll = join(smartWebDir, 'bin/Release/Smartstore.Data.Sqlite.dll');
  const devToolsDll = join(smartWebDir, 'Modules/Smartstore.DevTools/Smartstore.DevTools.dll');
  const browserExe = join(h4TraceDir, 'bin', 'browser', 'TRACE_BROWSER.exe');

  const net10BuildEnv = {
    ...process.env,
    DOTNET_ROOT: resolve(DOTNET10_ROOT),
    PATH: `${resolve(DOTNET10_ROOT)};${process.env.PATH || ''}`,
    DOTNET_ROLL_FORWARD: 'LatestMajor',
    NUGET_PACKAGES: NUGET_CACHE,
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1'
  };

  if (!existsSync(webDll) || !existsSync(sqliteDll) || !existsSync(devToolsDll)) {
    const projectsToBuild = [
      'src/Smartstore.Data/Smartstore.Data.Sqlite/Smartstore.Data.Sqlite.csproj',
      'src/Smartstore.Modules/Smartstore.Tax/Smartstore.Tax.csproj',
      'src/Smartstore.Modules/Smartstore.Shipping/Smartstore.Shipping.csproj',
      'src/Smartstore.Modules/Smartstore.OfflinePayment/Smartstore.OfflinePayment.csproj',
      'src/Smartstore.Modules/Smartstore.DevTools/Smartstore.DevTools.csproj',
      'src/Smartstore.Web/Smartstore.Web.csproj'
    ];
    for (const proj of projectsToBuild) {
      execFileSync(DOTNET10_EXE, ['build', join(SMARTSTORE_RUN_ROOT, proj), '-c', 'Release', '-v', 'quiet'], {
        cwd: SMARTSTORE_RUN_ROOT,
        env: net10BuildEnv,
        stdio: 'inherit',
        windowsHide: true
      });
    }
  }

  if (browserNeedsRebuild(browserExe)) {
    const hostBuildEnv = { ...process.env, NUGET_PACKAGES: NUGET_CACHE, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
    execFileSync('dotnet', [
      'build', join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/TraceBrowser.csproj'),
      '-c', 'Release',
      '-p:SelfContained=false',
      '-p:PublishSingleFile=false',
      '-o', join(h4TraceDir, 'bin', 'browser'),
      '-v', 'quiet'
    ], { cwd: REPO_ROOT, env: hostBuildEnv, stdio: 'inherit', windowsHide: true });
    rmSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/bin'), { recursive: true, force: true });
    rmSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/obj'), { recursive: true, force: true });
    cleanObserveAppBuildDirs();
  }

  return { smartWebDir, webDll, browserExe };
}

async function ensureSmartstoreSeeded(h4TraceDir, smartWebDir, webDll, creds, appEnv) {
  const seedSnapshotDir = join(h4TraceDir, 'seed-tenant-default');
  const tenantDefaultDir = join(smartWebDir, 'App_Data/Tenants/Default');
  if (existsSync(join(seedSnapshotDir, 'Settings.txt')) && existsSync(join(seedSnapshotDir, 'smartstore.db'))) {
    rmSync(tenantDefaultDir, { recursive: true, force: true });
    cpSync(seedSnapshotDir, tenantDefaultDir, { recursive: true });
    return;
  }

  rmSync(tenantDefaultDir, { recursive: true, force: true });
  const installProc = spawn(DOTNET10_EXE, [webDll, '--urls', 'http://127.0.0.1:15490'], {
    cwd: smartWebDir,
    env: appEnv,
    stdio: 'ignore',
    windowsHide: true
  });
  try {
    await waitHttpReady('http://127.0.0.1:15490/install', 100);
    const form = new URLSearchParams({
      AdminEmail: creds.email,
      AdminPassword: creds.password,
      ConfirmPassword: creds.password,
      DataProvider: 'sqlite',
      UseRawConnectionString: 'false',
      DbName: 'smartstore',
      PrimaryLanguage: 'en-US',
      MediaStorage: 'fs',
      CreateDatabase: 'true',
      InstallSampleData: 'true'
    });
    const installRes = await fetch('http://127.0.0.1:15490/install/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body: form.toString()
    });
    const installJson = await installRes.json();
    if (!installJson.Success) {
      throw new Error('Smartstore installation failed: ' + JSON.stringify(installJson.Errors));
    }
    await fetch('http://127.0.0.1:15490/install/finalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'restart=false'
    });
  } finally {
    try { installProc.kill(); } catch {}
  }
  await sleep(1000);
  rmSync(seedSnapshotDir, { recursive: true, force: true });
  cpSync(tenantDefaultDir, seedSnapshotDir, { recursive: true });
}

async function runSmartstoreDemo() {
  const h4TraceDir = join(REPO_ROOT, '.trace', 'observe-h4');
  mkdirSync(h4TraceDir, { recursive: true });

  const credsPath = join(h4TraceDir, 'local-demo-admin.json');
  if (!existsSync(credsPath)) {
    const suffix = randomBytes(4).toString('hex');
    writeFileSync(credsPath, JSON.stringify({
      email: `local-${suffix}@smartstore.test`,
      password: `LocalTest!${randomBytes(6).toString('hex')}`
    }, null, 2) + '\n');
  }
  const creds = JSON.parse(readFileSync(credsPath, 'utf8'));

  const { smartWebDir, webDll, browserExe } = ensureSmartstoreBuilt(h4TraceDir);

  const commonAppEnv = {
    DOTNET_ROOT: resolve(DOTNET10_ROOT),
    PATH: `${resolve(DOTNET10_ROOT)};${process.env.PATH || ''}`,
    DOTNET_ROLL_FORWARD: 'LatestMajor',
    NUGET_PACKAGES: NUGET_CACHE,
    ASPNETCORE_ENVIRONMENT: 'Production',
    Smartstore__UseDbCache: 'false',
    Smartstore__TaskSchedulerPollInterval: '60'
  };

  await ensureSmartstoreSeeded(h4TraceDir, smartWebDir, webDll, creds, { ...buildPlainEnv(), ...commonAppEnv });

  const spansFile = join(h4TraceDir, 'otel-spans.jsonl').replace(/\\/g, '/');
  try { unlinkSync(spansFile); } catch {}

  const colProc = await startDemoOtlpCollector({
    traceDir: h4TraceDir,
    configName: 'otelcol-smartstore.yaml',
    grpcPort: 14347,
    httpPort: 14348,
    spansFile
  });

  let webProc = null;
  try {
    webProc = spawn(DOTNET10_EXE, [webDll, '--urls', 'http://127.0.0.1:15491'], {
      cwd: smartWebDir,
      env: { ...buildOtelEnv('Smartstore.Web', 'http://127.0.0.1:14348'), ...commonAppEnv },
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15491/', 120);

    const clicksInputPath = join(h4TraceDir, 'browser-clicks-input.json');
    const capturedEventsPath = join(h4TraceDir, 'browser-network-events.json');
    const baseUrl = 'http://127.0.0.1:15491';

    writeFileSync(clicksInputPath, JSON.stringify([
      {
        id: 'store-product-filter',
        navigateUrl: `${baseUrl}/search?q=olive`,
        prepareScript: "(() => { const to = document.querySelector('#price-range-to'); if (to) to.value = '500'; })()",
        selector: '#btn-custom-price-range',
        interaction: 'click'
      },
      {
        id: 'store-add-to-cart',
        selector: 'button.add-to-cart-button.ajax-cart-link.btn.btn-primary.px-sm-2',
        interaction: 'click'
      },
      {
        id: 'store-cart-update',
        navigateUrl: `${baseUrl}/cart`,
        prepareScript: "(() => { const cb = document.querySelector('input.form-check-input.select-cart-item-checkbox'); if (cb) cb.checked = false; })()",
        selector: 'input.form-check-input.select-cart-item-checkbox',
        interaction: 'click'
      },
      {
        id: 'account-login',
        navigateUrl: `${baseUrl}/login`,
        prepareScript: `(() => { const u = document.querySelector('#UsernameOrEmail, #Email, #Username'); const p = document.querySelector('#Password'); if (u) u.value = ${JSON.stringify(creds.email)}; if (p) p.value = ${JSON.stringify(creds.password)}; })()`,
        selector: 'button.btn.btn-block.btn-lg.btn-login.btn-prevent-multiclick.btn-primary',
        interaction: 'click'
      },
      {
        id: 'store-checkout-step',
        navigateUrl: `${baseUrl}/checkout/billingaddress`,
        prepareScript: `(() => {
          const setVal = (sel, v) => { const el = document.querySelector(sel); if (el) el.value = v; };
          setVal('#NewAddress_FirstName', 'Ada');
          setVal('#NewAddress_LastName', 'Lovelace');
          setVal('#NewAddress_Address1', '123 Analytical Way');
          setVal('#NewAddress_City', 'Berlin');
          setVal('#NewAddress_ZipPostalCode', '10115');
          setVal('#NewAddress_Email', ${JSON.stringify(creds.email)});
          setVal('#NewAddress_PhoneNumber', '030123456');
          const c = document.querySelector('#NewAddress_CountryId');
          if (c && c.options.length > 1) c.selectedIndex = 1;
        })()`,
        selector: 'button.btn.btn-lg.btn-primary.new-address-next-step-button',
        interaction: 'click'
      },
      {
        id: 'admin-product-edit-save',
        navigateUrl: `${baseUrl}/admin/product/edit/1`,
        prepareScript: `(() => {
          const form = document.querySelector('#product-form');
          if (form && !form.querySelector('input[name="__RequestVerificationToken"]')) {
            const tok = document.querySelector('input[name="__RequestVerificationToken"]');
            if (tok) {
              const h = document.createElement('input');
              h.type = 'hidden';
              h.name = '__RequestVerificationToken';
              h.value = tok.value;
              form.appendChild(h);
            }
          }
          const sku = document.querySelector('#Sku');
          if (sku) sku.value = 'SM-PRO-001';
        })()`,
        selector: 'button.btn.btn-primary.entity-commit-trigger',
        interaction: 'click'
      },
      {
        id: 'admin-grid-filter',
        navigateUrl: `${baseUrl}/admin/product/list`,
        prepareScript: "(() => { const s = document.querySelector('#SearchProductTypeId'); if (s) s.value = '5'; })()",
        selector: 'select',
        interaction: 'change'
      },
      {
        id: 'admin-module-setting',
        navigateUrl: `${baseUrl}/admin/devtools/configure`,
        selector: '#SaveConfigButton',
        interaction: 'click'
      }
    ], null, 2) + '\n');

    execFileSync(browserExe, [
      '--observe',
      '--url', `${baseUrl}/`,
      '--clicks', clicksInputPath,
      '--out-events', capturedEventsPath
    ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });

    await sleep(1500);
    const clickedSpansFile = join(h4TraceDir, 'otel-clicked-spans.jsonl');
    writeFileSync(clickedSpansFile, readFileSync(spansFile, 'utf8'));

    const otelLatency = await measureUrlLatency('http://127.0.0.1:15491/search?q=olive', 30);

    webProc.kill();
    webProc = null;
    await sleep(600);
    colProc.kill();

    webProc = spawn(DOTNET10_EXE, [webDll, '--urls', 'http://127.0.0.1:15493'], {
      cwd: smartWebDir,
      env: { ...buildPlainEnv(), ...commonAppEnv },
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15493/', 120);
    const plainLatency = await measureUrlLatency('http://127.0.0.1:15493/search?q=olive', 30);

    const capturedClicks = JSON.parse(readFileSync(capturedEventsPath, 'utf8'));
    const analysisOutDir = join(h4TraceDir, 'hybrid-output');
    rmSync(analysisOutDir, { recursive: true, force: true });

    const hybridSummary = runHybridObserveAnalysis({
      repo: SMARTSTORE_STATIC_REPO,
      out: analysisOutDir,
      spansInput: clickedSpansFile,
      clicksInput: capturedClicks
    });

    const screenshotTargets = [
      { label: 'store-add-to-cart', name: 'observe-h4-add-to-cart-panel.png', finalName: 'observe-final-smartstore-add-to-cart-panel.png', pageUrl: 'http://127.0.0.1:15493/search?q=olive' },
      { label: 'store-checkout-step', name: 'observe-h4-checkout-panel.png', finalName: 'observe-final-smartstore-checkout-panel.png', pageUrl: 'http://127.0.0.1:15493/' },
      { label: 'admin-grid-filter', name: 'observe-h4-admin-grid-panel.png', finalName: 'observe-final-smartstore-admin-grid-panel.png', pageUrl: 'http://127.0.0.1:15493/' },
      { label: 'admin-module-setting', name: 'observe-h4-module-setting-panel.png', finalName: 'observe-final-smartstore-module-setting-panel.png', pageUrl: 'http://127.0.0.1:15493/' }
    ];
    const screenshots = [];
    for (const target of screenshotTargets) {
      const hybridCase = requireExpectedCase(hybridSummary, EXPECTED_SMARTSTORE_OBSERVED_TABLE, target.label);
      const panelView = buildTraceBrowserEvidenceView(hybridCase, hybridSummary.engineSha.slice(0, 8));
      const panelViewPath = join(h4TraceDir, `panel-${target.label}.json`);
      const localPng = join(h4TraceDir, target.name);
      const orchPng = join(ORCHESTRATOR_DIR, target.name);
      writeFileSync(panelViewPath, JSON.stringify(panelView, null, 2) + '\n');

      execFileSync(browserExe, [
        '--observe',
        '--url', target.pageUrl,
        '--render-view', panelViewPath,
        '--screenshot', localPng
      ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });

      copyFileSync(localPng, orchPng);
      screenshots.push(orchPng);
      if (target.finalName) {
        const finalPng = join(ORCHESTRATOR_DIR, target.finalName);
        copyFileSync(localPng, finalPng);
        screenshots.push(finalPng);
      }
    }

    webProc.kill();
    webProc = null;

    const comparisonRows = [];
    for (const exp of EXPECTED_SMARTSTORE_OBSERVED_TABLE) {
      const found = findExpectedCase(hybridSummary, exp);
      const uiLink = found?.links.find(l => l.kind === 'UI');
      const webLink = found?.links.find(l => l.kind === 'WEB_ACTION');
      const svcLinks = (found?.links || []).filter(l => l.kind === 'SERVICE').map(l => `${l.file}:${l.line}`);
      const tableLinks = (found?.links || []).filter(l => l.kind === 'TABLE');
      const uiMatch = `${uiLink?.file}:${uiLink?.line}` === exp.expectedUiFile;
      const webMatch = `${webLink?.file}:${webLink?.line}` === exp.expectedWebAction;
      const svcMatch = exp.expectedServices.every(s => svcLinks.includes(s));
      const tablesMatch = Boolean(
        found &&
        exp.expectedPrimaryTables.every(t => found.observedTables.includes(t))
      );
      const allTableFilesResolved = tableLinks.length > 0 && tableLinks.every(l => Boolean(l.file && l.line));

      const matchedExpected = Boolean(
        found?.observedBound &&
        found?.observationStatus === 'OBSERVED_COMPLETE' &&
        uiMatch &&
        webMatch &&
        svcMatch &&
        tablesMatch &&
        allTableFilesResolved
      );

      comparisonRows.push({
        label: exp.label,
        selector: exp.selector,
        interaction: exp.interaction,
        staticStatus: hybridSummary.staticStatus,
        uiSource: `${uiLink?.file}:${uiLink?.line}`,
        webAction: `${webLink?.file}:${webLink?.line}`,
        services: svcLinks,
        staticLinks: found?.staticLinksCount ?? 0,
        hybridLinks: found?.links.length ?? 0,
        addedLinks: (found?.links.length ?? 0) - (found?.staticLinksCount ?? 0),
        staticTablesCount: found?.staticTables.length ?? 0,
        observedTablesCount: found?.observedTables.length ?? 0,
        observedTables: found?.observedTables ?? [],
        addedTablesCount: (found?.observedTables.length ?? 0) - (found?.staticTables.length ?? 0),
        matchedExpected
      });
    }

    const demoReport = {
      app: 'Smartstore',
      status: comparisonRows.every(r => r.matchedExpected) && hybridSummary.observedCount === 8 && hybridSummary.unclickedCount === 3061
        ? 'PASS'
        : 'FAIL',
      collectorUsed: DEMO_COLLECTOR_MODE,
      staticEngineStatus: hybridSummary.staticStatus,
      totalCandidates: hybridSummary.total,
      observedCount: hybridSummary.observedCount,
      unclickedPreservedCount: hybridSummary.unclickedCount,
      spansFile: clickedSpansFile,
      capturedEventsFile: capturedEventsPath,
      screenshots,
      hybridOutputDir: analysisOutDir,
      comparisonRows,
      latencyOverhead: {
        withoutOtel: plainLatency,
        withOtel: otelLatency,
        medianDeltaMs: Number((otelLatency.medianMs - plainLatency.medianMs).toFixed(2)),
        meanDeltaMs: Number((otelLatency.meanMs - plainLatency.meanMs).toFixed(2)),
        p95DeltaMs: Number((otelLatency.p95Ms - plainLatency.p95Ms).toFixed(2))
      }
    };

    const demoResultsPath = join(h4TraceDir, 'demo-results.json');
    writeFileSync(demoResultsPath, JSON.stringify(demoReport, null, 2) + '\n');
    console.log(JSON.stringify(demoReport, null, 2));
    if (demoReport.status !== 'PASS') process.exit(1);
  } finally {
    try { webProc?.kill(); } catch {}
    try { colProc.kill(); } catch {}
    cleanObserveAppBuildDirs();
  }
}

async function runH5ScreenshotsDemo() {
  const h5TraceDir = join(REPO_ROOT, '.trace', 'observe-h5b');
  mkdirSync(h5TraceDir, { recursive: true });
  const browserExe = join(h5TraceDir, 'bin', 'browser', 'TRACE_BROWSER.exe');
  if (browserNeedsRebuild(browserExe)) {
    const hostBuildEnv = { ...process.env, NUGET_PACKAGES: NUGET_CACHE, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
    execFileSync('dotnet', [
      'build', join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/TraceBrowser.csproj'),
      '-c', 'Release',
      '-p:SelfContained=false',
      '-p:PublishSingleFile=false',
      '-o', join(h5TraceDir, 'bin', 'browser'),
      '-v', 'quiet'
    ], { cwd: REPO_ROOT, env: hostBuildEnv, stdio: 'inherit', windowsHide: true });
    rmSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/bin'), { recursive: true, force: true });
    rmSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/obj'), { recursive: true, force: true });
    cleanObserveAppBuildDirs();
  }

  const h4SpansPath = [
    join(REPO_ROOT, '.trace', 'observe-h4', 'otel-clicked-spans.jsonl'),
    'C:/Users/ALİ/Desktop/banka-worktrees/observe-h4b/.trace/observe-h4/otel-clicked-spans.jsonl'
  ].find(p => existsSync(p));
  const h4ClicksPath = [
    join(REPO_ROOT, '.trace', 'observe-h4', 'browser-network-events.json'),
    'C:/Users/ALİ/Desktop/banka-worktrees/observe-h4b/.trace/observe-h4/browser-network-events.json'
  ].find(p => existsSync(p));
  const h2SpansPath = [
    join(REPO_ROOT, '.trace', 'observe-h2', 'otel-clicked-spans.jsonl'),
    'C:/Users/ALİ/Desktop/banka-worktrees/observe-h4b/.trace/observe-h2/otel-clicked-spans.jsonl'
  ].find(p => existsSync(p));
  const h2ClicksPath = [
    join(REPO_ROOT, '.trace', 'observe-h2', 'browser-network-events.json'),
    'C:/Users/ALİ/Desktop/banka-worktrees/observe-h4b/.trace/observe-h2/browser-network-events.json'
  ].find(p => existsSync(p));

  const smartOutDir = join(h5TraceDir, 'smartstore-hybrid');
  rmSync(smartOutDir, { recursive: true, force: true });
  const smartSummary = runHybridObserveAnalysis({
    repo: SMARTSTORE_STATIC_REPO,
    out: smartOutDir,
    spansInput: h4SpansPath,
    clicksInput: JSON.parse(readFileSync(h4ClicksPath, 'utf8'))
  });

  const eshopOutDir = join(h5TraceDir, 'eshop-hybrid');
  rmSync(eshopOutDir, { recursive: true, force: true });
  const eshopSummary = runHybridObserveAnalysis({
    repo: ESHOP_STATIC_REPO,
    out: eshopOutDir,
    spansInput: h2SpansPath,
    clicksInput: JSON.parse(readFileSync(h2ClicksPath, 'utf8')),
    staticBaselineDir: ESHOP_INT7_DIR
  });

  const smartSha = smartSummary.engineSha.slice(0, 8);
  const eshopSha = eshopSummary.engineSha.slice(0, 8);

  const toBeforeView = (afterView) => ({
    metaTag: afterView.metaTag,
    metaId: afterView.metaId,
    metaCommit: afterView.metaCommit,
    statusLevel: afterView.statusLevel,
    statusReason: afterView.statusReason,
    cards: afterView.cards
  });

  const smartWebDir = join(SMARTSTORE_RUN_ROOT, 'src/Smartstore.Web');
  const smartWebDll = join(smartWebDir, 'bin/Release/Smartstore.Web.dll');
  const eshopWebDll = join(ESHOP_RUN_ROOT, 'src/Web/bin/Release/net8.0/Web.dll');
  const catDb = join(h5TraceDir, 'eshop-catalog-runtime.db');
  const idDb = join(h5TraceDir, 'eshop-identity-runtime.db');

  const generatedScreenshots = [];
  let smartProc = null;
  let eshopProc = null;

  try {
    const smartEnv = {
      ...buildPlainEnv(),
      DOTNET_ROOT: resolve(DOTNET10_ROOT),
      PATH: `${resolve(DOTNET10_ROOT)};${process.env.PATH || ''}`,
      DOTNET_ROLL_FORWARD: 'LatestMajor',
      NUGET_PACKAGES: NUGET_CACHE,
      ASPNETCORE_ENVIRONMENT: 'Production',
      Smartstore__UseDbCache: 'false',
      Smartstore__TaskSchedulerPollInterval: '60'
    };
    smartProc = spawn(DOTNET10_EXE, [smartWebDll, '--urls', 'http://127.0.0.1:15493'], {
      cwd: smartWebDir,
      env: smartEnv,
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15493/', 120);

    const smartTargets = [
      {
        label: 'store-add-to-cart',
        pageUrl: 'http://127.0.0.1:15493/search?q=olive',
        beforeName: 'observe-h5b-add-to-cart-before.png',
        afterName: 'observe-h5b-add-to-cart-after.png'
      },
      {
        label: 'admin-product-edit-save',
        pageUrl: 'http://127.0.0.1:15493/search?q=olive',
        beforeName: 'observe-h5b-admin-product-save-before.png',
        afterName: 'observe-h5b-admin-product-save-after.png'
      }
    ];

    for (const target of smartTargets) {
      const hybridCase = requireExpectedCase(smartSummary, EXPECTED_SMARTSTORE_OBSERVED_TABLE, target.label);
      const afterView = buildTraceBrowserEvidenceView(hybridCase, smartSha, {
        commonReadTables: smartSummary.commonReadTables
      });
      const beforeView = toBeforeView(afterView);

      const beforeViewPath = join(h5TraceDir, `panel-before-${target.label}.json`);
      const afterViewPath = join(h5TraceDir, `panel-after-${target.label}.json`);
      writeFileSync(beforeViewPath, JSON.stringify(beforeView, null, 2) + '\n');
      writeFileSync(afterViewPath, JSON.stringify(afterView, null, 2) + '\n');

      for (const [viewPath, fileName] of [[beforeViewPath, target.beforeName], [afterViewPath, target.afterName]]) {
        const localPng = join(h5TraceDir, fileName);
        const orchPng = join(ORCHESTRATOR_DIR, fileName);
        const finalPng = join(ORCHESTRATOR_DIR, fileName.replace(/^observe-h5b-/, 'observe-final-h5-'));
        execFileSync(browserExe, [
          '--observe',
          '--url', target.pageUrl,
          '--render-view', viewPath,
          '--screenshot', localPng
        ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });
        copyFileSync(localPng, orchPng);
        copyFileSync(localPng, finalPng);
        generatedScreenshots.push(orchPng);
      }
    }

    smartProc.kill();
    smartProc = null;

    eshopProc = spawn('dotnet', [eshopWebDll, '--urls', 'http://127.0.0.1:15293'], {
      cwd: join(ESHOP_RUN_ROOT, 'src/Web'),
      env: {
        ...buildPlainEnv(),
        DOTNET_ROLL_FORWARD: 'LatestMajor',
        ASPNETCORE_ENVIRONMENT: 'Development',
        ConnectionStrings__CatalogConnection: `Data Source=${catDb}`,
        ConnectionStrings__IdentityConnection: `Data Source=${idDb}`,
        baseUrls__webBase: 'http://127.0.0.1:15293/'
      },
      stdio: 'ignore',
      windowsHide: true
    });
    await waitHttpReady('http://127.0.0.1:15293/', 80);

    const eshopCheckoutCase = requireExpectedCase(eshopSummary, EXPECTED_ESHOP_OBSERVED_TABLE, 'basket-checkout');
    const eshopAfterView = buildTraceBrowserEvidenceView(eshopCheckoutCase, eshopSha, {
      commonReadTables: eshopSummary.commonReadTables
    });
    const eshopBeforeView = toBeforeView(eshopAfterView);
    const eshopBeforePath = join(h5TraceDir, 'panel-before-eshop-checkout.json');
    const eshopAfterPath = join(h5TraceDir, 'panel-after-eshop-checkout.json');
    writeFileSync(eshopBeforePath, JSON.stringify(eshopBeforeView, null, 2) + '\n');
    writeFileSync(eshopAfterPath, JSON.stringify(eshopAfterView, null, 2) + '\n');

    for (const [viewPath, fileName] of [
      [eshopBeforePath, 'observe-h5b-eshop-checkout-before.png'],
      [eshopAfterPath, 'observe-h5b-eshop-checkout-after.png']
    ]) {
      const localPng = join(h5TraceDir, fileName);
      const orchPng = join(ORCHESTRATOR_DIR, fileName);
      const finalPng = join(ORCHESTRATOR_DIR, fileName.replace(/^observe-h5b-/, 'observe-final-h5-'));
      execFileSync(browserExe, [
        '--observe',
        '--url', 'http://127.0.0.1:15293/',
        '--render-view', viewPath,
        '--screenshot', localPng
      ], { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true });
      copyFileSync(localPng, orchPng);
      copyFileSync(localPng, finalPng);
      generatedScreenshots.push(orchPng);
    }

    eshopProc.kill();
    eshopProc = null;

    const result = {
      status: generatedScreenshots.length === 6 ? 'PASS' : 'FAIL',
      smartstoreCommonReads: smartSummary.commonReadTables,
      smartstoreReportHtml: smartSummary.reportHtmlPath,
      eshopReportHtml: eshopSummary.reportHtmlPath,
      screenshots: generatedScreenshots
    };
    writeFileSync(join(h5TraceDir, 'h5-screenshots-summary.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify(result, null, 2));
  } finally {
    try { smartProc?.kill(); } catch {}
    try { eshopProc?.kill(); } catch {}
    cleanObserveAppBuildDirs();
  }
}

const appArgIdx = process.argv.findIndex(a => a === '--app');
const appTarget = appArgIdx >= 0 ? (process.argv[appArgIdx + 1] || '') : '';
async function prepareOnly() {
  mkdirSync(TRACE_DIR, { recursive: true });
  const built = ensureBuilt();
  console.log(JSON.stringify(built));
}

const entryFn = process.argv.includes('--prepare-only')
  ? prepareOnly
  : /^h5/i.test(appTarget)
  ? runH5ScreenshotsDemo
  : /^smartstore/i.test(appTarget)
    ? runSmartstoreDemo
    : /^eshop/i.test(appTarget)
      ? runEshopDemo
      : main;

entryFn().catch(err => {
  console.error('[OBSERVE-DEMO] ERROR:', err);
  cleanObserveAppBuildDirs();
  process.exit(1);
});
