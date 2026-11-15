import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  OTLP_RECEIVER_ERROR_CODES,
  decodeExportTraceServiceRequest,
  startOtlpHttpReceiver,
  validateReceiverBindHost
} from '../packages/cli/src/trace-map/otlp-http-receiver.js';
import {
  OBSERVE_H3_ERROR_CODES,
  parseLauncherCliArgs,
  resolveObserveTools,
  runTraceGozlem
} from '../packages/cli/src/trace-map/observe-launcher.js';
import {
  parseOtelSpans,
  runHybridObserveAnalysis
} from '../packages/cli/src/trace-map/observe-chain.js';
import { verifyObserveToolsInput } from '../tools/bank-measure/pack-zip.mjs';
import { observeBuildReady, skipMessage } from './fixtures/test-env.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'otlp');
const WEB_FIXTURE_BIN = join(FIXTURES_DIR, 'dotnet-auto-web-transfer.bin');
const API_FIXTURE_BIN = join(FIXTURES_DIR, 'dotnet-auto-api-transfer.bin');

function serializeSpanForComparison(s) {
  const sortedAttrs = {};
  for (const k of Object.keys(s.attributes || {}).sort()) {
    sortedAttrs[k] = s.attributes[k];
  }
  return {
    traceId: s.traceId,
    spanId: s.spanId,
    parentSpanId: s.parentSpanId,
    name: s.name,
    kind: s.kind,
    serviceName: s.serviceName,
    scopeName: s.scopeName,
    startTimeUnixNano: String(s.startTimeUnixNano),
    endTimeUnixNano: String(s.endTimeUnixNano),
    httpMethod: s.httpMethod,
    httpRoute: s.httpRoute,
    urlFull: s.urlFull,
    urlPath: s.urlPath,
    statusCode: s.statusCode,
    dbSystem: s.dbSystem,
    dbStatement: s.dbStatement,
    dbQueryText: s.dbQueryText,
    dbQuerySummary: s.dbQuerySummary,
    dbOperation: s.dbOperation,
    attributes: sortedAttrs
  };
}

test('PRO-2.1: Gercek .NET OTel Auto-Instrumentation protobuf fiksturleri (tests/fixtures/otlp/*.bin) beklenen JSONL bicimine cozulur ve observe-chain.js degismeden okur', () => {
  assert.equal(existsSync(WEB_FIXTURE_BIN), true, 'Web OTLP protobuf fiksturu var olmali');
  assert.equal(existsSync(API_FIXTURE_BIN), true, 'API OTLP protobuf fiksturu var olmali');

  const webBuf = readFileSync(WEB_FIXTURE_BIN);
  const apiBuf = readFileSync(API_FIXTURE_BIN);

  const webDecoded = decodeExportTraceServiceRequest(webBuf);
  const apiDecoded = decodeExportTraceServiceRequest(apiBuf);

  assert.equal(Array.isArray(webDecoded.resourceSpans), true);
  assert.equal(webDecoded.resourceSpans.length, 1);
  assert.equal(Array.isArray(apiDecoded.resourceSpans), true);
  assert.equal(apiDecoded.resourceSpans.length, 1);

  const webResAttrs = Object.fromEntries(
    webDecoded.resourceSpans[0].resource.attributes.map(a => [a.key, a.value.stringValue ?? a.value.intValue])
  );
  assert.equal(webResAttrs['service.name'], 'ObserveBank.Web');
  assert.equal(webResAttrs['telemetry.distro.name'], 'opentelemetry-dotnet-instrumentation');
  assert.equal(webResAttrs['telemetry.distro.version'], '1.17.0');

  const apiResAttrs = Object.fromEntries(
    apiDecoded.resourceSpans[0].resource.attributes.map(a => [a.key, a.value.stringValue ?? a.value.intValue])
  );
  assert.equal(apiResAttrs['service.name'], 'ObserveBank.Api');
  assert.equal(apiResAttrs['telemetry.distro.name'], 'opentelemetry-dotnet-instrumentation');

  // Feed JSONL lines directly into unmodified parseOtelSpans from observe-chain.js
  const jsonlText = `${JSON.stringify(webDecoded)}\n${JSON.stringify(apiDecoded)}\n`;
  const spans = parseOtelSpans(jsonlText);
  assert.equal(spans.length, 15);

  const webServerSpan = spans.find(s => s.serviceName === 'ObserveBank.Web' && s.kind === 'SERVER');
  assert.ok(webServerSpan, 'ObserveBank.Web SERVER span bulunmali');
  assert.equal(webServerSpan.traceId, '94555519476294b5035fe3a3da1c41b9');
  assert.equal(webServerSpan.spanId, '817d78d4a4a27ca4');
  assert.equal(webServerSpan.parentSpanId, 'f47f5051cdef543c');
  assert.equal(webServerSpan.name, 'POST Banking/Transfer');
  assert.equal(webServerSpan.httpMethod, 'POST');
  assert.equal(webServerSpan.httpRoute, 'Banking/Transfer');
  assert.equal(webServerSpan.urlPath, '/Banking/Transfer');
  assert.equal(webServerSpan.statusCode, 200);
  assert.equal(webServerSpan.startTimeUnixNano > 0n, true);
  assert.equal(webServerSpan.endTimeUnixNano >= webServerSpan.startTimeUnixNano, true);

  const webClientSpan = spans.find(s => s.serviceName === 'ObserveBank.Web' && s.kind === 'CLIENT');
  assert.ok(webClientSpan, 'ObserveBank.Web CLIENT span bulunmali');
  assert.equal(webClientSpan.traceId, webServerSpan.traceId);
  assert.equal(webClientSpan.parentSpanId, webServerSpan.spanId);
  assert.equal(webClientSpan.urlFull, 'http://127.0.0.1:15894/api/bank/transfers');

  const apiServerSpan = spans.find(s => s.serviceName === 'ObserveBank.Api' && s.kind === 'SERVER');
  assert.ok(apiServerSpan, 'ObserveBank.Api SERVER span bulunmali');
  assert.equal(apiServerSpan.traceId, webServerSpan.traceId);
  assert.equal(apiServerSpan.parentSpanId, webClientSpan.spanId);
  assert.equal(apiServerSpan.httpRoute, 'api/bank/transfers');

  const dbInsertSpan = spans.find(s => s.serviceName === 'ObserveBank.Api' && s.name === 'INSERT' && s.dbStatement?.includes('TransferLedgers'));
  assert.ok(dbInsertSpan, 'TransferLedgers INSERT DB span bulunmali');
  assert.equal(dbInsertSpan.traceId, webServerSpan.traceId);
  assert.equal(dbInsertSpan.dbSystem, 'sqlite');
});

test('PRO-2.2: OTLP/HTTP alicisi POST /v1/traces uzerinden application/x-protobuf, gzip sikistirmali protobuf ve application/json kabul eder', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'trace-pro2-gzip-'));
  const spansFile = join(tmpDir, 'otel-spans.jsonl');
  const receiver = await startOtlpHttpReceiver({ host: '127.0.0.1', port: 0, spansFile });
  try {
    const webBuf = readFileSync(WEB_FIXTURE_BIN);
    const apiBuf = readFileSync(API_FIXTURE_BIN);

    // 1. Plain application/x-protobuf
    const res1 = await fetch(receiver.tracesUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-protobuf' },
      body: webBuf
    });
    assert.equal(res1.status, 200);

    // 2. Gzip-compressed application/x-protobuf
    const gzippedApiBuf = gzipSync(apiBuf);
    const res2 = await fetch(receiver.tracesUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-protobuf',
        'Content-Encoding': 'gzip'
      },
      body: gzippedApiBuf
    });
    assert.equal(res2.status, 200);

    // 3. Gzip-compressed application/json
    const jsonPayload = decodeExportTraceServiceRequest(webBuf);
    const res3 = await fetch(receiver.tracesUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip'
      },
      body: gzipSync(Buffer.from(JSON.stringify(jsonPayload), 'utf8'))
    });
    assert.equal(res3.status, 200);

    const stats = receiver.getStats();
    assert.equal(stats.requestsAccepted, 3);
    assert.equal(stats.requestsRejected, 0);
    assert.equal(stats.spansWritten, 17);

    const lines = readFileSync(spansFile, 'utf8').trim().split(/\r?\n/);
    assert.equal(lines.length, 3);
    const parsedSpans = parseOtelSpans(readFileSync(spansFile, 'utf8'));
    assert.equal(parsedSpans.length, 17);
  } finally {
    await receiver.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PRO-2.3 (Negatif): 127.0.0.1 disi bind reddedilir; bozuk/eksik protobuf, bozuk gzip veya hatali JSON govde 400 doner ve alici cokmez', async () => {
  // 1. Non-127.0.0.1 bind rejection
  const forbiddenHosts = ['0.0.0.0', 'localhost', '192.168.1.10', '10.0.0.1', '::1', '[::1]', 'example.com', ''];
  for (const h of forbiddenHosts) {
    const check = validateReceiverBindHost(h);
    assert.equal(check.ok, false, `Host reddedilmeli: "${h}"`);
    assert.equal(check.code, OTLP_RECEIVER_ERROR_CODES.EXPORTER_HOST_FORBIDDEN);
    await assert.rejects(
      () => startOtlpHttpReceiver({ host: h, port: 0 }),
      err => err.code === OTLP_RECEIVER_ERROR_CODES.EXPORTER_HOST_FORBIDDEN
    );
  }

  // 2. Malformed / truncated / empty request bodies -> 400 Bad Request and server stays alive
  const tmpDir = mkdtempSync(join(tmpdir(), 'trace-pro2-neg-'));
  const spansFile = join(tmpDir, 'otel-spans.jsonl');
  const receiver = await startOtlpHttpReceiver({ host: '127.0.0.1', port: 0, spansFile });
  try {
    const validBuf = readFileSync(WEB_FIXTURE_BIN);

    const invalidCases = [
      {
        name: 'empty body',
        headers: { 'Content-Type': 'application/x-protobuf' },
        body: Buffer.alloc(0)
      },
      {
        name: 'truncated half protobuf',
        headers: { 'Content-Type': 'application/x-protobuf' },
        body: validBuf.subarray(0, Math.floor(validBuf.length / 2))
      },
      {
        name: 'truncated last 3 bytes protobuf',
        headers: { 'Content-Type': 'application/x-protobuf' },
        body: validBuf.subarray(0, validBuf.length - 3)
      },
      {
        name: 'corrupt wire type / tag 0',
        headers: { 'Content-Type': 'application/x-protobuf' },
        body: Buffer.from([0x00, 0xff, 0x01, 0x02])
      },
      {
        name: 'varint overflow (>10 continuation bytes)',
        headers: { 'Content-Type': 'application/x-protobuf' },
        body: Buffer.from([0x0a, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])
      },
      {
        name: 'resourceSpans with 0 spans',
        headers: { 'Content-Type': 'application/x-protobuf' },
        body: Buffer.from([0x0a, 0x02, 0x0a, 0x00])
      },
      {
        name: 'corrupt gzip body',
        headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'gzip' },
        body: Buffer.from('not-a-valid-gzip-stream', 'utf8')
      },
      {
        name: 'malformed JSON body',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from('{"resourceSpans": [broken', 'utf8')
      },
      {
        name: 'JSON missing resourceSpans',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from('{"resourceSpans": []}', 'utf8')
      }
    ];

    for (const tc of invalidCases) {
      const res = await fetch(receiver.tracesUrl, {
        method: 'POST',
        headers: tc.headers,
        body: tc.body
      });
      assert.equal(res.status, 400, `${tc.name} 400 donmeli, alinan: ${res.status}`);
    }

    // Wrong path -> 404, wrong method -> 405
    const res404 = await fetch(`${receiver.endpoint}/v1/metrics`, { method: 'POST', body: validBuf });
    assert.equal(res404.status, 404);
    const res405 = await fetch(receiver.tracesUrl, { method: 'GET' });
    assert.equal(res405.status, 405);

    // Server did not crash and still accepts valid protobuf immediately after all errors
    const okRes = await fetch(receiver.tracesUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-protobuf' },
      body: validBuf
    });
    assert.equal(okRes.status, 200);
    assert.equal(receiver.getStats().requestsAccepted, 1);
    assert.equal(parseOtelSpans(readFileSync(spansFile, 'utf8')).length, 2);
  } finally {
    await receiver.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PRO-2.4: Ayni oturum hem yeni Node OTLP alicisindan hem tools-ext/otelcol-contrib alicisindan gecirildiginde JSONL anlamsal olarak birebir esittir', { skip: !observeBuildReady() && skipMessage('.trace/observe-h1/bin ObserveBank derlemesi yok') }, async () => {
  const tools = resolveObserveTools({ packageRoot: REPO_ROOT });
  const cliDefault = parseLauncherCliArgs(['--project', 'App.csproj']);
  assert.equal(cliDefault.collector, 'node', 'observe-launcher varsayilan alicisi node olmali');
  const cliOtelcol = parseLauncherCliArgs(['--project', 'App.csproj', '--collector', 'otelcol']);
  assert.equal(cliOtelcol.collector, 'otelcol');

  // Missing otelcol binary with --collector otelcol is rejected cleanly
  const missingOtelcolRes = await runTraceGozlem({
    targets: [{ type: 'project', path: 'tests/observe-app/src/ObserveBank.Web/ObserveBank.Web.csproj' }],
    collector: 'otelcol',
    otelcolExe: join(REPO_ROOT, 'non-existent-otelcol.exe')
  });
  assert.equal(missingOtelcolRes.ok, false);
  assert.equal(missingOtelcolRes.code, OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID);

  const tmpDir = mkdtempSync(join(tmpdir(), 'trace-pro2-dual-'));
  try {
    const rawDumpDir = join(tmpDir, 'raw-otlp');
    const sessionOutDir = join(tmpDir, 'live-session');

    // Run a real .NET OTel Auto-Instrumentation session on ObserveBank with the default Node receiver and capture raw protobuf payloads
    const liveRes = await runTraceGozlem({
      targets: [
        {
          type: 'dll',
          path: join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'api', 'ObserveBank.Api.dll'),
          serviceName: 'ObserveBank.Api',
          urls: 'http://127.0.0.1:15912',
          args: []
        },
        {
          type: 'dll',
          path: join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'web', 'ObserveBank.Web.dll'),
          serviceName: 'ObserveBank.Web',
          urls: 'http://127.0.0.1:15911',
          args: []
        }
      ],
      repo: join(REPO_ROOT, 'tests', 'observe-app'),
      clicks: [
        { selector: '#btn-balance', interaction: 'click' },
        { selector: '#btn-transfer', interaction: 'click' }
      ],
      startUrl: 'http://127.0.0.1:15911/Banking/Index',
      otlpPort: 14918,
      outDir: sessionOutDir,
      rawDumpDir
    });

    assert.equal(liveRes.ok, true, liveRes.message);
    assert.equal(liveRes.collectorUsed, 'node');

    const capturedBinFiles = readdirSync(rawDumpDir).filter(f => f.endsWith('.bin')).sort();
    assert.ok(capturedBinFiles.length >= 4, `En az 4 OTLP protobuf paketi yakalanmali, yakalanan: ${capturedBinFiles.length}`);

    // Replay the exact same session's raw protobuf batches through both Node receiver and tools-ext/otelcol-contrib
    const nodeReplaySpansFile = join(tmpDir, 'replay-node-spans.jsonl');
    const otelcolReplaySpansFile = join(tmpDir, 'replay-otelcol-spans.jsonl').replace(/\\/g, '/');

    const nodeReceiver = await startOtlpHttpReceiver({
      host: '127.0.0.1',
      port: 0,
      spansFile: nodeReplaySpansFile
    });

    let colProc = null;
    try {
      assert.equal(existsSync(tools.otelcolExe), true, `Gelistirme makinesinde otelcol-contrib bulunmali: ${tools.otelcolExe}`);
      const colConfigPath = join(tmpDir, 'otelcol-replay.yaml');
      writeFileSync(colConfigPath, [
        'receivers:',
        '  otlp:',
        '    protocols:',
        '      http:',
        '        endpoint: 127.0.0.1:14928',
        'exporters:',
        '  file:',
        `    path: ${otelcolReplaySpansFile}`,
        '    flush_interval: 50ms',
        'service:',
        '  telemetry:',
        '    logs:',
        '      level: error',
        '  pipelines:',
        '    traces:',
        '      receivers: [otlp]',
        '      exporters: [file]'
      ].join('\n') + '\n');

      colProc = spawn(tools.otelcolExe, ['--config', colConfigPath], {
        stdio: 'ignore',
        windowsHide: true
      });
      await new Promise(r => setTimeout(r, 700));

      for (const binFile of capturedBinFiles) {
        const payload = readFileSync(join(rawDumpDir, binFile));
        const [rNode, rOtelcol] = await Promise.all([
          fetch(nodeReceiver.tracesUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-protobuf' },
            body: payload
          }),
          fetch('http://127.0.0.1:14928/v1/traces', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-protobuf' },
            body: payload
          })
        ]);
        assert.equal(rNode.status, 200);
        assert.equal(rOtelcol.status, 200);
      }

      await new Promise(r => setTimeout(r, 400));
    } finally {
      await nodeReceiver.close();
      try { colProc?.kill(); } catch {}
    }

    const nodeSpans = parseOtelSpans(readFileSync(nodeReplaySpansFile, 'utf8')).map(serializeSpanForComparison);
    const otelcolSpans = parseOtelSpans(readFileSync(otelcolReplaySpansFile, 'utf8')).map(serializeSpanForComparison);

    assert.equal(nodeSpans.length, otelcolSpans.length, 'Span sayilari birebir esit olmali');
    assert.ok(nodeSpans.length >= 10);
    assert.deepEqual(nodeSpans, otelcolSpans, 'Node alicisi ve otelcol-contrib JSONL ciktisi anlamsal olarak birebir esit olmali');

    // Also verify hybrid analysis outputs on both JSONL files are identical
    const clicksEvents = JSON.parse(readFileSync(join(sessionOutDir, 'browser-network-events.json'), 'utf8'));
    const hybridNode = runHybridObserveAnalysis({
      repo: join(REPO_ROOT, 'tests', 'observe-app'),
      out: join(tmpDir, 'hybrid-node'),
      spansInput: nodeReplaySpansFile,
      clicksInput: clicksEvents
    });
    const hybridOtelcol = runHybridObserveAnalysis({
      repo: join(REPO_ROOT, 'tests', 'observe-app'),
      out: join(tmpDir, 'hybrid-otelcol'),
      spansInput: otelcolReplaySpansFile,
      clicksInput: clicksEvents
    });
    assert.equal(hybridNode.observedCount, hybridOtelcol.observedCount);
    assert.equal(hybridNode.unclickedCount, hybridOtelcol.unclickedCount);
    assert.deepEqual(
      hybridNode.cases.map(c => ({ id: c.id, status: c.observationStatus, tables: c.observedTables, links: c.links })),
      hybridOtelcol.cases.map(c => ({ id: c.id, status: c.observationStatus, tables: c.observedTables, links: c.links }))
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PRO-2.5: pack-zip.mjs artik otelcol-contrib dahil etmez, THIRD-PARTY-NOTICES.txt gunceldir ve paket boyutu <= 450 MB hedefini saglar', () => {
  const observeTools = verifyObserveToolsInput();
  assert.equal(
    observeTools.files.some(f => f.includes('otelcol-contrib')),
    false,
    'verifyObserveToolsInput artik otelcol-contrib icermemeli'
  );
  assert.equal(
    observeTools.files.includes('otel-dotnet-auto-1.17.0/dist/net/OpenTelemetry.AutoInstrumentation.StartupHook.dll'),
    true,
    'verifyObserveToolsInput otel-dotnet-auto icermeli'
  );

  const notices = readFileSync(join(REPO_ROOT, 'tools/bank-measure/THIRD-PARTY-NOTICES.txt'), 'utf8');
  assert.equal(notices.includes('OpenTelemetry .NET Automatic Instrumentation'), true);
  assert.equal(notices.includes('OpenTelemetry Collector Contrib'), false);

  const pkgDir = resolve(REPO_ROOT, '../orchestrator/pro-2-pkg');
  if (existsSync(pkgDir)) {
    assert.equal(existsSync(join(pkgDir, 'tools-ext/otelcol-contrib-0.162.0/dist/otelcol-contrib.exe')), false);
    assert.equal(existsSync(join(pkgDir, 'trace-map/packages/cli/src/trace-map/otlp-http-receiver.js')), true);

    const walk = (dir, base = dir) => {
      const out = [];
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(full, base));
        else if (e.isFile()) out.push(relative(base, full).replace(/\\/g, '/'));
      }
      return out;
    };
    const allFiles = walk(pkgDir);
    const totalBytes = allFiles.reduce((sum, f) => sum + statSync(join(pkgDir, f)).size, 0);
    const totalMb = totalBytes / (1024 * 1024);
    assert.ok(totalMb <= 450, `Paket boyutu <= 450 MB olmali, olculen: ${totalMb.toFixed(2)} MB`);
  }
});
