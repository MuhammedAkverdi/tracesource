import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHybridChainForCandidate,
  buildStaticRouteAndEfIndex,
  buildTraceBrowserEvidenceView,
  correlateClickToRootSpan,
  extractSourceCatalogFromCSharpFiles,
  installCausalClickTracker,
  parseSqlTables
} from '../packages/cli/src/trace-map/observe-chain.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('H4b-1 (Sabit-Yok): observe-chain.js ve ObserveH1Mode.cs icinde proje/rota/URL/sinif adi sabiti bulunmaz (grep 0)', () => {
  const jsCode = readFileSync(join(REPO_ROOT, 'packages/cli/src/trace-map/observe-chain.js'), 'utf8');
  const csCode = readFileSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs'), 'utf8');

  const forbiddenJsPatterns = [
    { name: 'Smartstore', re: /Smartstore/i },
    { name: 'eShop', re: /eShop/i },
    { name: '/search shortcut', re: /['"]\/search['"]/i },
    { name: '/cart shortcut', re: /['"]\/cart['"]/i },
    { name: '/login shortcut', re: /['"]\/login['"]/i },
    { name: 'LocalizedRoute', re: /LocalizedRoute/i },
    { name: 'ActivityLogger', re: /ActivityLogger/i },
    { name: 'AdminController', re: /AdminController/i },
    { name: 'ModuleController', re: /ModuleController/i },
    { name: 'SaveSetting', re: /SaveSetting/i },
    { name: 'MultiStoreSettingHelper', re: /MultiStoreSettingHelper/i },
    { name: 'SettingService', re: /SettingService/i },
    { name: 'nextstep', re: /nextstep/i },
    { name: 'startcheckout', re: /startcheckout/i },
    { name: 'continueshopping', re: /continueshopping/i },
    { name: 'json_each', re: /json_each/i },
    { name: 'openjson', re: /openjson/i },
    { name: 'string_split', re: /string_split/i },
    { name: 'generate_series', re: /generate_series/i }
  ];

  for (const item of forbiddenJsPatterns) {
    assert.doesNotMatch(jsCode, item.re, `observe-chain.js icinde '${item.name}' sabiti bulunmamali`);
  }

  const forbiddenCsPatterns = [
    { name: '/taskscheduler/', re: /taskscheduler/i },
    { name: 'cartsummary', re: /cartsummary/i },
    { name: 'offcanvasshoppingcart', re: /offcanvasshoppingcart/i },
    { name: 'Smartstore', re: /Smartstore/i },
    { name: 'eShop', re: /eShop/i }
  ];

  for (const item of forbiddenCsPatterns) {
    assert.doesNotMatch(csCode, item.re, `ObserveH1Mode.cs icinde '${item.name}' sabiti bulunmamali`);
  }
});

test('H4b-2 (Genel Semantik): RouteAttribute turevi ozel attribute, kalitsal [Area], 2-katmanli C# property cagrisi ve kaynaksiz gozlem notu genel calisir', () => {
  const sources = new Map([
    [
      'src/Framework/CustomRouteAttribute.cs',
      `namespace Bank.Routing;\npublic sealed class PortalRouteAttribute : RouteAttribute\n{\n  public PortalRouteAttribute(string template) : base(template) {}\n}`
    ],
    [
      'src/Framework/BackOfficeBaseController.cs',
      `namespace Bank.Web;\n[Area("BackOffice")]\npublic abstract class BackOfficeBaseController : Controller\n{\n  public IOperationContext Context { get; set; } = default!;\n}`
    ],
    [
      'src/Framework/IOperationContext.cs',
      `namespace Bank.Web;\npublic interface IOperationContext\n{\n  IAuditTrailWriter AuditTrail { get; }\n}\npublic interface IAuditTrailWriter\n{\n  void RecordAction(string code);\n}`
    ],
    [
      'src/Services/AuditTrailWriter.cs',
      `namespace Bank.Services;\npublic class AuditTrailWriter : IAuditTrailWriter\n{\n  public void RecordAction(string code) {}\n}`
    ],
    [
      'src/Controllers/TreasuryController.cs',
      `namespace Bank.Web.Controllers;\npublic class TreasuryController : BackOfficeBaseController\n{\n  [HttpPost]\n  [PortalRoute("/treasury/approve")]\n  public IActionResult Approve()\n  {\n    Context.AuditTrail.RecordAction("APPROVE");\n    return Ok();\n  }\n}`
    ]
  ]);

  const catalog = extractSourceCatalogFromCSharpFiles(sources);
  const index = buildStaticRouteAndEfIndex({ catalog, efModel: null, sources });

  const matched = index.matchControllerRoute('POST', '/treasury/approve');
  assert.ok(matched, 'PortalRouteAttribute : RouteAttribute uzerinden rota genel cozulmeli');
  assert.equal(matched.file, 'src/Controllers/TreasuryController.cs');
  assert.equal(matched.areaName, 'BackOffice');
  assert.equal(matched.serviceTargets.length, 1);
  assert.equal(matched.serviceTargets[0].file, 'src/Services/AuditTrailWriter.cs');

  // Kaynak satiri bulunamayan gozlenen tablo icin "gözlendi, kaynak satırı bulunamadı" notu uretilir
  const hybrid = buildHybridChainForCandidate({
    candidate: {
      id: 'cand_unmapped_table',
      page: '/treasury',
      selector: '#btn-approve',
      interaction: 'click',
      source: { file: 'Views/Treasury/Index.cshtml', line: 12 }
    },
    staticResult: { chainConfidence: 0, links: [] },
    clickEvent: {
      selector: '#btn-approve',
      interaction: 'click',
      method: 'POST',
      url: 'http://localhost/treasury/approve',
      traceparent: '00-11111111111111111111111111111111-2222222222222222-01'
    },
    spans: [
      {
        traceId: '11111111111111111111111111111111',
        spanId: '3333333333333333',
        parentSpanId: '2222222222222222',
        kind: 'SERVER',
        httpMethod: 'POST',
        urlPath: '/treasury/approve',
        startTimeUnixNano: 100_010_000_000n,
        endTimeUnixNano: 100_050_000_000n
      },
      {
        traceId: '11111111111111111111111111111111',
        spanId: '4444444444444444',
        parentSpanId: '3333333333333333',
        kind: 'CLIENT',
        dbSystem: 'sqlite',
        dbStatement: 'INSERT INTO UnmappedRuntimeLedger (Code) VALUES (@p0)',
        startTimeUnixNano: 100_020_000_000n,
        endTimeUnixNano: 100_030_000_000n
      }
    ],
    staticIndex: index
  });

  const tableLink = hybrid.links.find(l => l.kind === 'TABLE');
  assert.equal(tableLink.table, 'UnmappedRuntimeLedger');
  assert.equal(tableLink.file, null);
  assert.equal(tableLink.observedNote, 'gözlendi, kaynak satırı bulunamadı');
  const view = buildTraceBrowserEvidenceView(hybrid, 'h4b');
  const tableCard = view.cards.find(c => c.type === 'TABLE');
  assert.match(tableCard.content, /gözlendi, kaynak satırı bulunamadı/);
});

test('H4b-3 (FormValueRequired / ActionMethodSelector): Ayni URL iki aksiyonda tiklanan buton/form alanina gore genel esler; eslesme yoksa belirsiz (null) doner', () => {
  const catalog = {
    types: [
      {
        name: 'CheckoutController',
        qualifiedName: 'Bank.Controllers.CheckoutController',
        file: 'Controllers/CheckoutController.cs',
        line: 10,
        bases: ['Controller'],
        attributes: [{ name: 'Route', value: 'checkout' }],
        methods: [
          {
            name: 'SubmitPrimaryAction',
            line: 25,
            attributes: [
              { name: 'HttpPost', value: 'billing' },
              { name: 'FormValueRequired', value: 'btn-confirm-order' }
            ]
          },
          {
            name: 'SubmitSecondaryAction',
            line: 60,
            attributes: [
              { name: 'HttpPost', value: 'billing' },
              { name: 'FormValueRequired', value: 'btn-save-draft' }
            ]
          }
        ]
      }
    ]
  };

  const index = buildStaticRouteAndEfIndex({ catalog, efModel: null });

  // 1. Form verisi / tiklanan buton bilgisi yoksa -> belirsiz (baglama YOK)
  const noFormMatch = index.matchControllerRoute('POST', '/checkout/billing');
  assert.equal(noFormMatch, null, 'Form alani olmadan iki FormValueRequired adayindan hicbiri secilmemeli');

  // 2. Ikinci buton tiklandiginda -> ikinci aksiyon secilir
  const draftMatch = index.matchControllerRoute('POST', '/checkout/billing', {
    clickedElement: { name: 'btn-save-draft', value: '1' }
  });
  assert.equal(draftMatch?.actionName, 'SubmitSecondaryAction');
  assert.equal(draftMatch?.line, 60);

  // 3. Birinci buton formFields ile gonderildiginde -> birinci aksiyon secilir
  const confirmMatch = index.matchControllerRoute('POST', '/checkout/billing', {
    formFields: ['btn-confirm-order']
  });
  assert.equal(confirmMatch?.actionName, 'SubmitPrimaryAction');
  assert.equal(confirmMatch?.line, 25);

  // 4. Eslesmeyen baska bir alan gonderildiginde -> belirsiz (null)
  const unknownMatch = index.matchControllerRoute('POST', '/checkout/billing', {
    clickedElement: { name: 'btn-unrelated', value: '1' }
  });
  assert.equal(unknownMatch, null);

  // 5. Her iki alan ayni anda gonderildiginde -> iki aday eslesir -> belirsiz (null)
  const bothMatch = index.matchControllerRoute('POST', '/checkout/billing', {
    formFields: ['btn-confirm-order', 'btn-save-draft']
  });
  assert.equal(bothMatch, null);
});

test('H4b-4 (Nedensel Tiklama / Arka Plan Istegi): Zamanlayici/polling/arka plan istekleri tiklamaya baglanmaz; ag cagrisi yapmayan tiklama "bu tıklama sunucuya istek göndermedi" doner', async () => {
  // 1. Enjekte edilen tarayici sarmalayicisi: senkron + microtask zincirini damgalar, setTimeout/setInterval zamanlayicisini damgalamaz
  const sentFetchHeaders = [];
  const timerCallbacks = [];
  const mockElements = {
    '#btn-ui-toggle': {
      name: '',
      value: '',
      tagName: 'BUTTON',
      type: 'button',
      click() {
        // Pure UI toggle: no network call made here
      }
    },
    '#btn-causal-fetch': {
      name: 'submit-action',
      value: 'execute',
      tagName: 'BUTTON',
      type: 'button',
      click() {
        Promise.resolve().then(() => {
          mockWindow.fetch('http://localhost/api/transfer', { method: 'POST', body: 'submit-action=execute&amount=100' });
        });
      }
    }
  };

  const mockWindow = {
    location: { href: 'http://localhost/account' },
    document: {
      querySelector: (sel) => mockElements[sel] || null,
      addEventListener: () => {}
    },
    setTimeout(fn) {
      timerCallbacks.push(fn);
      return timerCallbacks.length;
    },
    setInterval(fn) {
      timerCallbacks.push(fn);
      return timerCallbacks.length;
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentFetchHeaders.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  assert.ok(tracker, 'Causal click tracker kurulmali');

  // Arka plan zamanlayicisi kaydi
  mockWindow.setInterval(() => {
    mockWindow.fetch('http://localhost/api/heartbeat', { method: 'POST' });
  }, 1000);

  // Vaka A: Ag cagrisi yapmayan UI toggle tiklamasi sirasinda arka plan zamanlayicisi calisir
  const toggleTp = '00-99999999999999999999999999999999-8888888888888888-01';
  tracker.begin(toggleTp, '#btn-ui-toggle', 'click');
  // Zamanlayici tetiklenir
  for (const cb of timerCallbacks) cb();
  await Promise.resolve();
  await Promise.resolve();

  const snapToggle = tracker.getSnapshot();
  assert.equal(snapToggle.causalRequests.length, 0, 'Arka plan zamanlayicisi causalRequests icine girmemeli');
  assert.equal(sentFetchHeaders[0].url, 'http://localhost/api/heartbeat');
  assert.equal(sentFetchHeaders[0].traceparent, null, 'Arka plan zamanlayicisina traceparent damgalanmamali');

  // Vaka B: Tiklama olayinin baslattigi microtask/promise zincirindeki fetch damgalanir
  const causalTp = '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01';
  tracker.begin(causalTp, '#btn-causal-fetch', 'click');
  await Promise.resolve();
  await Promise.resolve();

  const snapCausal = tracker.getSnapshot();
  assert.equal(snapCausal.causalRequests.length, 1, 'Microtask zincirindeki fetch yakalanmali');
  assert.equal(snapCausal.causalRequests[0].traceparent, causalTp);
  assert.equal(snapCausal.clickedElement?.name, 'submit-action');
  assert.ok(snapCausal.formFields.includes('submit-action'));

  // 2. Hibrit zincirde ag cagrisi yapmayan tiklama + arka plan/periyodik istek reddi
  const candidate = {
    id: 'cand_tab_toggle',
    selector: '#btn-accordion-toggle',
    interaction: 'click',
    page: '/account',
    source: { file: 'Views/Account/Index.cshtml', line: 10 }
  };
  const spans = [
    {
      traceId: '99999999999999999999999999999999',
      spanId: '8888888888888888',
      parentSpanId: null,
      kind: 'SERVER',
      httpMethod: 'POST',
      urlPath: '/api/heartbeat',
      startTimeUnixNano: 100_010_000_000n,
      endTimeUnixNano: 100_040_000_000n
    },
    {
      traceId: '99999999999999999999999999999999',
      spanId: '7777777777777777',
      parentSpanId: '8888888888888888',
      kind: 'CLIENT',
      dbSystem: 'sqlite',
      dbStatement: 'UPDATE SystemHeartbeats SET LastSeen = 1',
      startTimeUnixNano: 100_015_000_000n,
      endTimeUnixNano: 100_025_000_000n
    }
  ];

  // (i) Arka plan zamanlayici istegi (initiatedByClick: false veya initiatorType: 'timer') -> baglanmaz
  const timerHybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { chainConfidence: 0.9, links: [] },
    clickEvent: {
      selector: '#btn-accordion-toggle',
      interaction: 'click',
      clickTimestampUnixNano: 100_000_000_000n,
      networkCandidates: [
        {
          method: 'POST',
          url: 'http://localhost/api/heartbeat',
          requestTimestampUnixNano: 100_010_000_000n,
          traceparent: toggleTp,
          initiatedByClick: false,
          initiatorType: 'timer'
        }
      ]
    },
    spans
  });
  assert.equal(timerHybrid.observedBound, false);
  assert.equal(timerHybrid.observationStatus, 'OBSERVED_NO_NETWORK_REQUEST');
  assert.equal(timerHybrid.observedNote, 'bu tıklama sunucuya istek göndermedi');
  assert.deepEqual(timerHybrid.observedTables, []);

  // (ii) Tiklamadan once bos bekleme penceresinde gorulen periyodik istek (idleBackgroundPaths) -> otomatik arka plan sayilir ve baglanmaz
  const idlePeriodicHybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { chainConfidence: 0.9, links: [] },
    clickEvent: {
      selector: '#btn-accordion-toggle',
      interaction: 'click',
      clickTimestampUnixNano: 100_000_000_000n,
      idleBackgroundPaths: ['/api/heartbeat'],
      networkCandidates: [
        {
          method: 'POST',
          url: 'http://localhost/api/heartbeat',
          requestTimestampUnixNano: 100_010_000_000n,
          traceparent: toggleTp
        }
      ]
    },
    spans
  });
  // (iii) Denetci Q2-2 vakasi: parentSpanId: null olan sunucu span'i (tarayici traceparent'ina bagli olmayan arka plan istegi) UI toggle'a baglanmaz
  const unparentedBgHybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { chainConfidence: 0.9, links: [] },
    clickEvent: {
      selector: '#btn-accordion-toggle',
      interaction: 'click',
      clickTimestampUnixNano: 100_000_000_000n,
      traceparent: toggleTp,
      networkCandidates: [
        {
          method: 'POST',
          url: 'http://localhost/api/heartbeat',
          requestTimestampUnixNano: 100_010_000_000n,
          traceparent: toggleTp
        }
      ]
    },
    spans
  });
  assert.equal(unparentedBgHybrid.observedBound, false, 'Parent span baglantisi olmayan arka plan istegi UI toggle a baglanmamali');
  assert.deepEqual(unparentedBgHybrid.observedTables, []);
});

test('H4b-5 (SQL CTE ve TVF): Sutun listeli CTE, ozyinelemeli CTE ve FROM ad( tablo-fonksiyonlari tablo sayilmaz', () => {
  // 1. Sutun listeli CTE: WITH x (a, b) AS (...)
  const cteWithCols = parseSqlTables('WITH my_cte (col1, col2) AS (SELECT Id, Name FROM RealTable) SELECT * FROM my_cte');
  assert.equal(cteWithCols.status, 'RESOLVED');
  assert.deepEqual(cteWithCols.tables, ['RealTable']);
  assert.ok(!cteWithCols.tables.includes('my_cte'), 'my_cte tablo olarak uydurulmamali');

  // 2. Ozyinelemeli (RECURSIVE) sutun listeli CTE + coklu CTE
  const recursiveCte = parseSqlTables(
    'WITH RECURSIVE org_tree (id, parent_id, lvl) AS (SELECT id, parent_id, 0 FROM Departments WHERE parent_id IS NULL UNION ALL SELECT d.id, d.parent_id, t.lvl + 1 FROM Departments d INNER JOIN org_tree t ON d.parent_id = t.id), summary_cte (dept_id) AS (SELECT id FROM org_tree) SELECT s.dept_id, e.FullName FROM summary_cte s JOIN Employees e ON s.dept_id = e.DepartmentId'
  );
  assert.equal(recursiveCte.status, 'RESOLVED');
  assert.deepEqual(recursiveCte.tables, ['Departments', 'Employees']);
  assert.ok(!recursiveCte.tables.includes('org_tree'));
  assert.ok(!recursiveCte.tables.includes('summary_cte'));

  // 3. FROM ad( bicimindeki her tablo-fonksiyonu (string_split, generate_series, json_each, openjson, kullanici TVF)
  const splitRes = parseSqlTables("SELECT * FROM RealTable WHERE Id IN (SELECT value FROM string_split(@ids, ','))");
  assert.equal(splitRes.status, 'RESOLVED');
  assert.deepEqual(splitRes.tables, ['RealTable']);
  assert.ok(!splitRes.tables.includes('string_split'));

  const seriesRes = parseSqlTables('SELECT r.Id FROM RealTable r INNER JOIN generate_series(1, 10) g ON r.Id = g.value');
  assert.equal(seriesRes.status, 'RESOLVED');
  assert.deepEqual(seriesRes.tables, ['RealTable']);
  assert.ok(!seriesRes.tables.includes('generate_series'));

  const jsonRes = parseSqlTables('SELECT * FROM RealTable WHERE Id IN (SELECT value FROM json_each(@ids))');
  assert.equal(jsonRes.status, 'RESOLVED');
  assert.deepEqual(jsonRes.tables, ['RealTable']);
  assert.ok(!jsonRes.tables.includes('json_each'));

  const openJsonRes = parseSqlTables('SELECT * FROM RealTable CROSS JOIN openjson(@payload)');
  assert.equal(openJsonRes.status, 'RESOLVED');
  assert.deepEqual(openJsonRes.tables, ['RealTable']);
  assert.ok(!openJsonRes.tables.includes('openjson'));

  const userTvfWithReal = parseSqlTables('SELECT a.Id FROM Accounts a JOIN dbo.ufn_CalculateLimits(@userId) f ON a.Id = f.AccountId');
  assert.equal(userTvfWithReal.status, 'RESOLVED');
  assert.deepEqual(userTvfWithReal.tables, ['Accounts']);
  assert.ok(!userTvfWithReal.tables.includes('ufn_CalculateLimits'));

  // 4. Yalnizca TVF iceren sorgu gercek tablo bilinemeyeceginden belirsiz (UNRESOLVED / OBSERVED_SQL_TABLE_AMBIGUOUS) doner
  const onlyTvf = parseSqlTables('SELECT * FROM dbo.ufn_GetDynamicBalances(@customerId)');
  assert.equal(onlyTvf.status, 'UNRESOLVED');
  assert.equal(onlyTvf.reason, 'OBSERVED_SQL_TABLE_AMBIGUOUS');
  assert.deepEqual(onlyTvf.tables, []);
});
