import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHybridChainForCandidate,
  buildStaticRouteAndEfIndex,
  buildTraceBrowserEvidenceView,
  correlateClickToRootSpan,
  parseOtelSpans,
  parseSqlTables,
  parseTraceparent,
  runHybridObserveAnalysis
} from '../packages/cli/src/trace-map/observe-chain.js';
import { nugetCacheReady, purgeObserveAppStaticCache, skipMessage } from './fixtures/test-env.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
process.env.NUGET_PACKAGES = join(REPO_ROOT, '.nuget-cache');

function makeOtlpJsonlFixture() {
  const batch = {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'ObserveBank.Web' } }]
        },
        scopeSpans: [
          {
            scope: { name: 'Microsoft.AspNetCore' },
            spans: [
              {
                traceId: 'aaaa1111aaaa1111aaaa1111aaaa1101',
                spanId: 'bbbb2222bbbb2201',
                parentSpanId: 'cccc3333cccc3301',
                name: 'POST Banking/Transfer',
                kind: 2,
                startTimeUnixNano: '1700000000100000000',
                endTimeUnixNano: '1700000000150000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'Banking/Transfer' } },
                  { key: 'url.path', value: { stringValue: '/Banking/Transfer' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              }
            ]
          },
          {
            scope: { name: 'System.Net.Http' },
            spans: [
              {
                traceId: 'aaaa1111aaaa1111aaaa1111aaaa1101',
                spanId: 'dddd4444dddd4401',
                parentSpanId: 'bbbb2222bbbb2201',
                name: 'POST',
                kind: 3,
                startTimeUnixNano: '1700000000110000000',
                endTimeUnixNano: '1700000000145000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'url.full', value: { stringValue: 'http://127.0.0.1:5192/api/bank/transfers' } }
                ]
              }
            ]
          }
        ]
      },
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'ObserveBank.Api' } }]
        },
        scopeSpans: [
          {
            scope: { name: 'Microsoft.AspNetCore' },
            spans: [
              {
                traceId: 'aaaa1111aaaa1111aaaa1111aaaa1101',
                spanId: 'eeee5555eeee5501',
                parentSpanId: 'dddd4444dddd4401',
                name: 'POST api/bank/transfers',
                kind: 2,
                startTimeUnixNano: '1700000000115000000',
                endTimeUnixNano: '1700000000140000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'api/bank/transfers' } },
                  { key: 'url.path', value: { stringValue: '/api/bank/transfers' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              }
            ]
          },
          {
            scope: { name: 'OpenTelemetry.Instrumentation.EntityFrameworkCore' },
            spans: [
              {
                traceId: 'aaaa1111aaaa1111aaaa1111aaaa1101',
                spanId: 'ffff6666ffff6601',
                parentSpanId: 'eeee5555eeee5501',
                name: 'UPDATE',
                kind: 3,
                startTimeUnixNano: '1700000000120000000',
                endTimeUnixNano: '1700000000125000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'UPDATE "Accounts" SET "Balance" = @p0 WHERE "Id" = @p1;' } }
                ]
              },
              {
                traceId: 'aaaa1111aaaa1111aaaa1111aaaa1101',
                spanId: 'ffff6666ffff6602',
                parentSpanId: 'eeee5555eeee5501',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1700000000126000000',
                endTimeUnixNano: '1700000000130000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "TransferLedgers" ("FromAccountId", "ToAccountId", "Amount") VALUES (@p0, @p1, @p2);' } }
                ]
              }
            ]
          }
        ]
      }
    ]
  };
  return JSON.stringify(batch) + '\n';
}

function makeMockStaticIndex() {
  const catalog = {
    types: [
      {
        name: 'BankingController',
        file: 'src/ObserveBank.Web/Controllers/BankingController.cs',
        line: 8,
        attributes: [],
        methods: [
          {
            name: 'Transfer',
            line: 33,
            attributes: [{ name: 'HttpPost', value: '/Banking/Transfer' }],
            calls: []
          }
        ]
      },
      {
        name: 'BankApiController',
        file: 'src/ObserveBank.Api/Controllers/BankApiController.cs',
        line: 9,
        attributes: [{ name: 'ApiController', value: null }, { name: 'Route', value: 'api/bank' }],
        methods: [
          {
            name: 'CreateTransfer',
            line: 28,
            attributes: [{ name: 'HttpPost', value: 'transfers' }],
            calls: [{ name: 'ExecuteTransferAsync', line: 30, receiverType: 'IBankLedgerService' }]
          }
        ]
      },
      {
        name: 'BankLedgerService',
        qualifiedName: 'ObserveBank.Api.Services.BankLedgerService',
        bases: ['IBankLedgerService'],
        file: 'src/ObserveBank.Api/Services/BankLedgerService.cs',
        line: 14,
        attributes: [],
        methods: [
          {
            name: 'ExecuteTransferAsync',
            line: 46,
            attributes: [],
            calls: []
          }
        ]
      }
    ]
  };
  const efModel = {
    mappings: [
      {
        status: 'RESOLVED',
        table: 'Accounts',
        entity: 'ObserveBank.Api.Data.AccountEntity',
        context: 'ObserveBank.Api.Data.BankDbContext',
        confidence: 0.95,
        reasons: ['EF_FLUENT_TABLE'],
        evidence: [{ file: 'src/ObserveBank.Api/Data/BankDbContext.cs', line: 46 }]
      },
      {
        status: 'RESOLVED',
        table: 'TransferLedgers',
        entity: 'ObserveBank.Api.Data.TransferLedgerEntity',
        context: 'ObserveBank.Api.Data.BankDbContext',
        confidence: 0.95,
        reasons: ['EF_FLUENT_TABLE'],
        evidence: [{ file: 'src/ObserveBank.Api/Data/BankDbContext.cs', line: 47 }]
      }
    ]
  };
  return buildStaticRouteAndEfIndex({ catalog, efModel, sources: new Map() });
}

test('H1-1: OTLP span JSONL fiksturunden uctan uca gozlenen + statik hibrit zincir uretilir', () => {
  const spans = parseOtelSpans(makeOtlpJsonlFixture());
  assert.equal(spans.length, 5);

  const candidate = {
    id: 'tm_transfer',
    page: '/Banking/Index',
    selector: '#btn-transfer',
    interaction: 'click',
    source: { file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 17 },
    flags: []
  };

  const staticResult = {
    id: 'tm_transfer',
    chainConfidence: 0,
    links: [
      { kind: 'UI', file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 17, confidence: 0.98, reasons: ['SELECTOR_UNIQUE'] },
      { kind: 'HANDLER', file: 'src/ObserveBank.Web/wwwroot/js/observe-bank.js', line: 6, confidence: 0.96, reasons: ['JQUERY_SELECTOR_BINDING'] },
      { kind: 'ENDPOINT', file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 17, confidence: 0.96, reasons: ['LITERAL_ROUTE'] },
      { kind: 'WEB_ACTION', file: 'src/ObserveBank.Web/Controllers/BankingController.cs', line: 33, confidence: 0.94, reasons: ['ATTRIBUTE_ROUTE_UNIQUE'] },
      { kind: 'SERVICE', file: 'src/ObserveBank.Web/Services/BankGatewayClient.cs', line: 38, confidence: 0.65, reasons: ['HTTPCLIENT_DESTINATION_UNRESOLVED'] },
      { kind: 'API_ACTION', file: null, line: null, confidence: 0, reasons: ['HTTPCLIENT_DESTINATION_UNRESOLVED'] }
    ]
  };

  const clickEvent = {
    selector: '#btn-transfer',
    interaction: 'click',
    clickTimestampUnixNano: '1700000000095000000',
    method: 'POST',
    url: 'http://127.0.0.1:5191/Banking/Transfer',
    traceparent: '00-aaaa1111aaaa1111aaaa1111aaaa1101-cccc3333cccc3301-01'
  };

  const hybrid = buildHybridChainForCandidate({
    candidate,
    staticResult,
    clickEvent,
    spans,
    staticIndex: makeMockStaticIndex()
  });

  assert.equal(hybrid.observedBound, true);
  assert.equal(hybrid.observationStatus, 'OBSERVED_COMPLETE');
  assert.equal(hybrid.observedScope, 'SINGLE_RUN_OBSERVED');
  assert.equal(hybrid.observedNote, 'bu çalıştırmada gözlendi');
  assert.deepEqual(hybrid.observedTables, ['Accounts', 'TransferLedgers']);

  const uiLink = hybrid.links.find(l => l.kind === 'UI');
  assert.equal(uiLink.evidenceType, 'STATIC');
  assert.equal(uiLink.confidence, 0.98);

  const webLink = hybrid.links.find(l => l.kind === 'WEB_ACTION');
  assert.equal(webLink.evidenceType, 'OBSERVED');
  assert.equal(webLink.spanId, 'bbbb2222bbbb2201');
  assert.equal(webLink.file, 'src/ObserveBank.Web/Controllers/BankingController.cs');
  assert.equal(webLink.line, 33);

  const hcLink = hybrid.links.find(l => l.kind === 'HTTP_CLIENT');
  assert.equal(hcLink.evidenceType, 'OBSERVED');
  assert.equal(hcLink.spanId, 'dddd4444dddd4401');

  const apiLink = hybrid.links.find(l => l.kind === 'API_ACTION');
  assert.equal(apiLink.evidenceType, 'OBSERVED');
  assert.equal(apiLink.spanId, 'eeee5555eeee5501');
  assert.equal(apiLink.file, 'src/ObserveBank.Api/Controllers/BankApiController.cs');
  assert.equal(apiLink.line, 28);

  const tableLinks = hybrid.links.filter(l => l.kind === 'TABLE');
  assert.equal(tableLinks.length, 2);
  assert.equal(tableLinks[0].table, 'Accounts');
  assert.equal(tableLinks[0].file, 'src/ObserveBank.Api/Data/BankDbContext.cs');
  assert.equal(tableLinks[0].line, 46);
  assert.equal(tableLinks[0].evidenceType, 'OBSERVED');
  assert.equal(tableLinks[0].observedNote, 'bu çalıştırmada gözlendi');

  assert.equal(tableLinks[1].table, 'TransferLedgers');
  assert.equal(tableLinks[1].file, 'src/ObserveBank.Api/Data/BankDbContext.cs');
  assert.equal(tableLinks[1].line, 47);

  // Panel görünümü "GOZLENDI" etiketiyle dosya:satır + tablo üretir
  const view = buildTraceBrowserEvidenceView(hybrid, '16e7a7a5');
  assert.equal(view.statusLevel, 'GOZLENDI');
  const observedCards = view.cards.filter(c => c.kind === 'node' && c.state === 'GOZLENDI');
  assert.ok(observedCards.length >= 5);
  assert.ok(observedCards.some(c => c.type === 'API_ACTION' && c.content.includes('BankApiController.cs:28')));
  assert.ok(observedCards.some(c => c.type === 'TABLE' && c.content.includes('Accounts') && c.content.includes('BankDbContext.cs:46')));
  assert.ok(observedCards.some(c => c.type === 'TABLE' && c.content.includes('TransferLedgers') && c.content.includes('BankDbContext.cs:47')));
});

test('H1-2 (Negatif): Iki es zamanli istek oldugunda tiklama baglanmaz (fail-closed, uydurma YOK)', () => {
  const spans = parseOtelSpans(makeOtlpJsonlFixture());
  const candidate = {
    id: 'tm_transfer',
    page: '/Banking/Index',
    selector: '#btn-transfer',
    interaction: 'click',
    source: { file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 17 },
    flags: []
  };
  const staticResult = {
    id: 'tm_transfer',
    chainConfidence: 0.45,
    links: [
      { kind: 'UI', file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 17, confidence: 0.98, reasons: ['SELECTOR_UNIQUE'] },
      { kind: 'WEB_ACTION', file: 'src/ObserveBank.Web/Controllers/BankingController.cs', line: 33, confidence: 0.45, reasons: ['ATTRIBUTE_ROUTE_UNIQUE'] }
    ]
  };

  // Vaka A: Tarayıcıda aynı tıklama penceresinde iki eş zamanlı HTTP isteği
  const clickWithTwoBrowserRequests = {
    selector: '#btn-transfer',
    interaction: 'click',
    clickTimestampUnixNano: '1700000000095000000',
    networkCandidates: [
      { method: 'POST', url: 'http://127.0.0.1:5191/Banking/Transfer', requestTimestampUnixNano: 1700000000100000000 },
      { method: 'GET', url: 'http://127.0.0.1:5191/Banking/Balance?accountId=101', requestTimestampUnixNano: 1700000000102000000 }
    ]
  };

  const resA = buildHybridChainForCandidate({
    candidate,
    staticResult,
    clickEvent: clickWithTwoBrowserRequests,
    spans
  });
  assert.equal(resA.observedBound, false);
  assert.equal(resA.observationStatus, 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS');
  assert.deepEqual(resA.observedTables, []);
  assert.ok(resA.links.every(l => l.evidenceType === 'STATIC'));

  // Vaka B: Sunucu tarafında aynı zaman penceresinde iki eş zamanlı Web SERVER span'ı (traceparent olmadan)
  const concurrentSpans = [
    ...spans,
    {
      traceId: '99991111999911119999111199991102',
      spanId: 'bbbb2222bbbb2299',
      parentSpanId: null,
      name: 'POST Banking/Transfer',
      kind: 'SERVER',
      serviceName: 'ObserveBank.Web',
      startTimeUnixNano: '1700000000105000000',
      endTimeUnixNano: '1700000000145000000',
      httpMethod: 'POST',
      httpRoute: 'Banking/Transfer',
      urlPath: '/Banking/Transfer'
    }
  ];
  // Remove parentSpanId from first server span to simulate two root server spans without traceparent
  concurrentSpans[0] = { ...concurrentSpans[0], parentSpanId: null };

  const clickWithoutTraceparent = {
    selector: '#btn-transfer',
    interaction: 'click',
    clickTimestampUnixNano: '1700000000095000000',
    method: 'POST',
    url: 'http://127.0.0.1:5191/Banking/Transfer'
  };

  const resB = buildHybridChainForCandidate({
    candidate,
    staticResult,
    clickEvent: clickWithoutTraceparent,
    spans: concurrentSpans
  });
  assert.equal(resB.observedBound, false);
  assert.equal(resB.observationStatus, 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS');
  assert.deepEqual(resB.observedTables, []);
});

test('H1-3 (Negatif): Ayristirilamayan SQL oldugunda TABLE belirsiz (fail-closed) kalir, tablo uydurulmaz', () => {
  assert.equal(parseSqlTables('').status, 'UNRESOLVED');
  assert.equal(parseSqlTables('EXEC sp_ExecuteTransfer @from=101, @to=102').status, 'UNRESOLVED');
  assert.equal(parseSqlTables('SELECT 1').status, 'UNRESOLVED');
  assert.equal(parseSqlTables('SELECT * FROM "Accounts').status, 'UNRESOLVED');
  assert.equal(parseSqlTables('SELECT * FROM @DynamicTableVar').status, 'UNRESOLVED');

  // Çoklu tablo (JOIN) ayrıştırma doğrulaması: birden çok tablo = hepsi
  const multi = parseSqlTables('SELECT a."Id", t."Amount" FROM "Accounts" AS a INNER JOIN "TransferLedgers" AS t ON a."Id" = t."FromAccountId"');
  assert.equal(multi.status, 'RESOLVED');
  assert.deepEqual(multi.tables, ['Accounts', 'TransferLedgers']);

  // Zincir içinde ayrıştırılamayan SQL span'ı olduğunda TABLE belirsiz (table: null, confidence: 0)
  const spans = parseOtelSpans(makeOtlpJsonlFixture());
  const badSqlSpans = spans.map(s =>
    s.spanId === 'ffff6666ffff6601'
      ? { ...s, dbStatement: 'EXEC sp_CustomOpaqueTransfer @p0', dbQueryText: 'EXEC sp_CustomOpaqueTransfer @p0' }
      : s
  ).filter(s => s.spanId !== 'ffff6666ffff6602');

  const candidate = {
    id: 'tm_transfer',
    page: '/Banking/Index',
    selector: '#btn-transfer',
    interaction: 'click',
    source: { file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 17 },
    flags: []
  };

  const hybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { id: 'tm_transfer', chainConfidence: 0, links: [] },
    clickEvent: {
      selector: '#btn-transfer',
      interaction: 'click',
      method: 'POST',
      url: '/Banking/Transfer',
      traceparent: '00-aaaa1111aaaa1111aaaa1111aaaa1101-cccc3333cccc3301-01'
    },
    spans: badSqlSpans,
    staticIndex: makeMockStaticIndex()
  });

  assert.equal(hybrid.observationStatus, 'OBSERVED_WITH_AMBIGUOUS_SQL');
  assert.equal(hybrid.chainConfidence, 0);
  assert.deepEqual(hybrid.observedTables, []);
  const tableLink = hybrid.links.find(l => l.kind === 'TABLE');
  assert.ok(tableLink);
  assert.equal(tableLink.table, null);
  assert.equal(tableLink.status, 'TABLE_AMBIGUOUS');
  assert.equal(tableLink.confidence, 0);
  assert.ok(tableLink.reasons.includes('OBSERVED_SQL_TABLE_UNRESOLVED'));
});

test('H1-4 (Negatif): Span yok veya eslesmeyen istek oldugunda tiklama baglanmaz; tiklanmamis eleman mevcut statik zinciri korur', () => {
  const candidate = {
    id: 'tm_static',
    page: '/Banking/Index',
    selector: '#btn-static-only',
    interaction: 'click',
    source: { file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 42 },
    flags: []
  };
  const staticResult = {
    id: 'tm_static',
    chainConfidence: 0.9,
    links: [
      { kind: 'UI', file: 'src/ObserveBank.Web/Views/Banking/Index.cshtml', line: 42, confidence: 0.98, reasons: ['SELECTOR_UNIQUE'] },
      { kind: 'TABLE', file: 'src/ObserveBank.Api/Data/BankDbContext.cs', line: 46, confidence: 0.9, reasons: ['EF_FLUENT_TABLE'] }
    ]
  };

  // 1. Span yok
  const noSpanResult = buildHybridChainForCandidate({
    candidate,
    staticResult,
    clickEvent: {
      selector: '#btn-static-only',
      interaction: 'click',
      method: 'GET',
      url: '/Banking/StaticReport',
      traceparent: '00-dddd1111dddd1111dddd1111dddd1101-eeee2222eeee2201-01'
    },
    spans: []
  });
  assert.equal(noSpanResult.observedBound, false);
  assert.equal(noSpanResult.observationStatus, 'OBSERVED_SPAN_MISSING');
  assert.deepEqual(noSpanResult.observedTables, []);

  // 2. Tıklanmamış eleman (clickEvent = null) -> mevcut statik zincir aynen korunur
  const unclickedResult = buildHybridChainForCandidate({
    candidate,
    staticResult,
    clickEvent: null,
    spans: parseOtelSpans(makeOtlpJsonlFixture())
  });
  assert.equal(unclickedResult.observedBound, false);
  assert.equal(unclickedResult.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
  assert.equal(unclickedResult.chainConfidence, 0.9);
  assert.equal(unclickedResult.links.length, 2);
  assert.ok(unclickedResult.links.every(l => l.evidenceType === 'STATIC'));
});

test('H1-5: Ornek uygulama (tests/observe-app) uzerinde hibrit analiz ve TRACE-MAP-OZET gizlilik kontrolu', { skip: !nugetCacheReady() && skipMessage('.nuget-cache yok; Roslyn anlamsal baglama olmadan 0.65 != 0.9') }, () => {
  // Eski statik onbellek eksik anlamsal baglamayi maskeler; temiz hesaplanir.
  purgeObserveAppStaticCache();
  const tmpOut = mkdtempSync(join(tmpdir(), 'observe-h1-test-'));
  try {
    const res = runHybridObserveAnalysis({
      repo: join(REPO_ROOT, 'tests/observe-app'),
      out: tmpOut,
      spansInput: makeOtlpJsonlFixture(),
      clicksInput: [
        {
          selector: '#btn-transfer',
          interaction: 'click',
          method: 'POST',
          url: '/Banking/Transfer',
          traceparent: '00-aaaa1111aaaa1111aaaa1111aaaa1101-cccc3333cccc3301-01'
        }
      ]
    });

    assert.equal(res.total, 6);
    assert.equal(res.observedCount, 1);
    assert.equal(res.unclickedCount, 5);

    const transfer = res.cases.find(c => c.selector === '#btn-transfer');
    assert.equal(transfer.observedBound, true);
    assert.deepEqual(transfer.observedTables, ['Accounts', 'TransferLedgers']);

    const staticOnly = res.cases.find(c => c.selector === '#btn-static-only');
    assert.equal(staticOnly.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
    assert.equal(staticOnly.chainConfidence, 0.9);

    // Gizlilik: TRACE-MAP-OZET.txt içinde SQL metni veya tablo adı YAZILMAZ
    const ozet = readFileSync(join(tmpOut, 'TRACE-MAP-OZET.txt'), 'utf8');
    assert.match(ozet, /ADAY_SAYISI=6/);
    assert.match(ozet, /CONFIRMED=0/);
    assert.doesNotMatch(ozet, /WRONG_CONFIRMED/);
    assert.doesNotMatch(ozet, /Accounts|TransferLedgers|AuditEvents|SELECT|INSERT|UPDATE/i);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});
