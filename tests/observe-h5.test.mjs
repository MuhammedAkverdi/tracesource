import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHybridChainForCandidate,
  buildObserveSummaryCard,
  buildTraceBrowserEvidenceView,
  classifyCaseTables,
  classifyChainLinks,
  classifySqlOperation,
  computeSessionCommonReads,
  explainReasonCodeTr,
  exportObservedChainToFiles,
  formatObservedChainExportJson,
  formatObservedChainMarkdown,
  formatObservedChainPlainText,
  getLinkLabelTr,
  getSourceLabelTr,
  groupSessionCommonReads,
  renderObserveReportHtml,
  runHybridObserveAnalysis
} from '../packages/cli/src/trace-map/observe-chain.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
process.env.NUGET_PACKAGES = join(REPO_ROOT, '.nuget-cache');

test('H5-1 (SQL ve Tablo Siniflama): INSERT, UPDATE, DELETE, MERGE, SELECT, SP ve belirsiz SQL/tablo fail-closed siniflanir', () => {
  // 1. INSERT -> WRITE
  const ins = classifySqlOperation('INSERT INTO "ShoppingCartItem" ("ProductId", "Quantity") VALUES (@p0, @p1);');
  assert.equal(ins.kind, 'INSERT');
  assert.equal(ins.category, 'WRITE');
  assert.equal(ins.isWrite, true);
  assert.equal(ins.isRead, false);
  assert.equal(ins.isAmbiguous, false);
  assert.deepEqual(ins.tables, ['ShoppingCartItem']);

  // 2. UPDATE -> WRITE
  const upd = classifySqlOperation('UPDATE "Product" SET "Sku" = @p0 WHERE "Id" = @p1;');
  assert.equal(upd.kind, 'UPDATE');
  assert.equal(upd.category, 'WRITE');
  assert.equal(upd.isWrite, true);
  assert.equal(upd.isRead, false);
  assert.equal(upd.isAmbiguous, false);
  assert.deepEqual(upd.tables, ['Product']);

  // 3. DELETE -> WRITE
  const del = classifySqlOperation('DELETE FROM "BasketItems" WHERE "Id" = @p0;');
  assert.equal(del.kind, 'DELETE');
  assert.equal(del.category, 'WRITE');
  assert.equal(del.isWrite, true);
  assert.equal(del.isRead, false);
  assert.deepEqual(del.tables, ['BasketItems']);

  // 4. MERGE -> WRITE
  const mrg = classifySqlOperation('MERGE INTO "Accounts" AS t USING "StagingAccounts" AS s ON t.Id = s.Id WHEN MATCHED THEN UPDATE SET Balance = s.Balance;');
  assert.equal(mrg.kind, 'MERGE');
  assert.equal(mrg.category, 'WRITE');
  assert.equal(mrg.isWrite, true);
  assert.equal(mrg.isAmbiguous, false);
  assert.ok(mrg.tables.includes('Accounts'));

  // 5. SELECT -> READ
  const sel = classifySqlOperation('SELECT "c"."Id", "c"."Name" FROM "Catalog" AS "c" WHERE "c"."Id" = @p0');
  assert.equal(sel.kind, 'SELECT');
  assert.equal(sel.category, 'READ');
  assert.equal(sel.isWrite, false);
  assert.equal(sel.isRead, true);
  assert.equal(sel.isAmbiguous, false);
  assert.deepEqual(sel.tables, ['Catalog']);

  // 6. SP (Sakli Yordam) -> WRITE / SP
  const sp = classifySqlOperation('EXEC dbo.sp_ApproveLoan @LoanId = 42');
  assert.equal(sp.kind, 'SP');
  assert.equal(sp.category, 'WRITE');
  assert.equal(sp.isWrite, true);
  assert.equal(sp.isStoredProcedure, true);
  assert.equal(sp.procedureName, 'sp_ApproveLoan');
  assert.equal(sp.label, 'SP');

  // 7. Belirsiz (dinamik SQL, degisken tablo, bozuk SQL, bos SQL) -> islem turu belirsiz, yazma SAYILMAZ, ustte uyari
  for (const badSql of [
    '',
    '   ',
    'SELECT * FROM @DynamicTableVar',
    "EXEC sp_executesql N'UPDATE Accounts SET Balance = 0'",
    'SELECT * FROM "UnclosedQuote',
    'SELECT 1'
  ]) {
    const amb = classifySqlOperation(badSql);
    assert.equal(amb.category, 'AMBIGUOUS', `Belirsiz olmali: ${badSql}`);
    assert.equal(amb.isAmbiguous, true);
    assert.equal(amb.isWrite, false, `Belirsiz SQL asla yazma sayilmamali: ${badSql}`);
    assert.equal(amb.isRead, false);
    assert.equal(amb.label, 'işlem türü belirsiz');
    assert.ok(amb.warning && amb.warning.includes('UYARI'), 'Ustte uyari metni uretilmeli');
  }

  // 8. Vaka uzerinde tablo siniflama: INSERT/UPDATE/DELETE/MERGE/SP/SELECT ve belirsiz birlikte
  const mixedCase = {
    id: 'tm_mixed',
    selector: '#btn-save',
    interaction: 'click',
    observedBound: true,
    observationStatus: 'OBSERVED_WITH_AMBIGUOUS_SQL',
    links: [
      { kind: 'TABLE', table: 'Orders', file: 'Data/OrderContext.cs', line: 12, operations: ['INSERT'], evidenceType: 'OBSERVED' },
      { kind: 'TABLE', table: 'Inventory', file: 'Data/OrderContext.cs', line: 18, operations: ['SELECT', 'UPDATE'], evidenceType: 'OBSERVED' },
      { kind: 'TABLE', table: 'TempCart', file: 'Data/OrderContext.cs', line: 24, operations: ['DELETE'], evidenceType: 'OBSERVED' },
      { kind: 'TABLE', table: 'LedgerArchive', file: 'Data/OrderContext.cs', line: 30, operations: ['MERGE'], evidenceType: 'OBSERVED' },
      { kind: 'TABLE', table: 'sp_SyncBalances', file: 'Data/OrderContext.cs', line: 35, operations: ['SP'], evidenceType: 'OBSERVED' },
      { kind: 'TABLE', table: 'Products', file: 'Data/OrderContext.cs', line: 40, operations: ['SELECT'], evidenceType: 'OBSERVED' },
      { kind: 'TABLE', table: null, status: 'TABLE_AMBIGUOUS', file: null, line: null, operations: [], evidenceType: 'OBSERVED', reasons: ['OBSERVED_SQL_TABLE_UNRESOLVED'] }
    ]
  };

  const summary = classifyCaseTables(mixedCase);
  assert.equal(summary.writtenTables.length, 5);
  assert.deepEqual(
    summary.writtenTables.map(t => `${t.table}:${t.operationLabel}`),
    ['Orders:INSERT', 'Inventory:UPDATE', 'TempCart:DELETE', 'LedgerArchive:MERGE', 'sp_SyncBalances:SP']
  );
  // Inventory hem SELECT hem UPDATE icerdigi icin allOperationsLabel icinde bilgi silinmez
  assert.equal(summary.writtenTables[1].allOperationsLabel, 'SELECT, UPDATE');
  assert.equal(summary.readTables.length, 1);
  assert.equal(summary.readTables[0].table, 'Products');
  assert.equal(summary.ambiguousTables.length, 1);
  assert.equal(summary.ambiguousTables[0].operationLabel, 'işlem türü belirsiz');
  assert.equal(summary.ambiguousTables[0].isWrite, false);
  assert.equal(summary.hasAmbiguousWarning, true);
  assert.match(summary.warningMessage, /[İi]şlem türü belirsiz/);
});

test('H5-2 (Ortak Okuma Gruplama ve Ust Ozet Karti): Oturumdaki tum tiklamalarda tekrarlanan okumalar sabit olmadan "Ortak okumalar" altinda gruplanir', () => {
  // 3 tiklamali bir oturum kurgulayalim; TenantLocale, TenantCurrency, SecurityAcl ve AppConfig 3 tiklamada da SELECT edilsin.
  // 3. tiklamada AppConfig uzerinde UPDATE de yapilsin -> 3. tiklamada AppConfig YAZILANLAR'a cikmali!
  const sessionCases = [
    {
      id: 'click_add_item',
      selector: 'button.add-item',
      interaction: 'click',
      observedBound: true,
      observationStatus: 'OBSERVED_COMPLETE',
      observedTables: ['TenantLocale', 'TenantCurrency', 'SecurityAcl', 'AppConfig', 'CatalogProduct', 'CartLineItem'],
      links: [
        { kind: 'UI', selector: 'button.add-item', interaction: 'click', file: 'Views/Cart/Buttons.cshtml', line: 25, evidenceType: 'STATIC', confidence: 0.98 },
        { kind: 'ENDPOINT', role: 'HTTP', method: 'POST', url: '/cart/add/9', file: 'Views/Cart/Buttons.cshtml', line: 25, evidenceType: 'OBSERVED', spanId: 'aa11' },
        { kind: 'WEB_ACTION', symbol: 'CartController.AddItem', httpMethod: 'POST', httpRoute: 'cart/add/{id}', file: 'Controllers/CartController.cs', line: 428, evidenceType: 'OBSERVED', spanId: 'bb22' },
        { kind: 'SERVICE', symbol: 'CartService.AddAsync', file: 'Services/CartService.cs', line: 101, evidenceType: 'STATIC', confidence: 0.94 },
        { kind: 'TABLE', table: 'TenantLocale', file: 'Data/AppDb.cs', line: 10, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'TenantCurrency', file: 'Data/AppDb.cs', line: 11, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'SecurityAcl', file: 'Data/AppDb.cs', line: 12, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'AppConfig', file: 'Data/AppDb.cs', line: 13, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'CatalogProduct', file: 'Data/AppDb.cs', line: 20, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'CartLineItem', file: 'Data/AppDb.cs', line: 25, operations: ['SELECT', 'INSERT'], evidenceType: 'OBSERVED' }
      ]
    },
    {
      id: 'click_filter',
      selector: '#btn-filter',
      interaction: 'click',
      observedBound: true,
      observationStatus: 'OBSERVED_COMPLETE',
      observedTables: ['TenantLocale', 'TenantCurrency', 'SecurityAcl', 'AppConfig', 'CatalogProduct', 'Category'],
      links: [
        { kind: 'UI', selector: '#btn-filter', interaction: 'click', file: 'Views/Search/Index.cshtml', line: 12, evidenceType: 'STATIC', confidence: 0.98 },
        { kind: 'ENDPOINT', role: 'HTTP', method: 'GET', url: '/catalog/filter', file: 'Views/Search/Index.cshtml', line: 12, evidenceType: 'OBSERVED' },
        { kind: 'WEB_ACTION', symbol: 'SearchController.Filter', httpMethod: 'GET', httpRoute: 'catalog/filter', file: 'Controllers/SearchController.cs', line: 50, evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'TenantLocale', file: 'Data/AppDb.cs', line: 10, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'TenantCurrency', file: 'Data/AppDb.cs', line: 11, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'SecurityAcl', file: 'Data/AppDb.cs', line: 12, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'AppConfig', file: 'Data/AppDb.cs', line: 13, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'CatalogProduct', file: 'Data/AppDb.cs', line: 20, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'Category', file: 'Data/AppDb.cs', line: 22, operations: ['SELECT'], evidenceType: 'OBSERVED' }
      ]
    },
    {
      id: 'click_save_config',
      selector: '#btn-save-config',
      interaction: 'click',
      observedBound: true,
      observationStatus: 'OBSERVED_COMPLETE',
      observedTables: ['TenantLocale', 'TenantCurrency', 'SecurityAcl', 'AppConfig'],
      links: [
        { kind: 'UI', selector: '#btn-save-config', interaction: 'click', file: 'Views/Config/Edit.cshtml', line: 9, evidenceType: 'STATIC', confidence: 0.98 },
        { kind: 'ENDPOINT', role: 'HTTP', method: 'POST', url: '/admin/config/save', file: 'Views/Config/Edit.cshtml', line: 9, evidenceType: 'OBSERVED' },
        { kind: 'WEB_ACTION', symbol: 'ConfigController.Save', httpMethod: 'POST', httpRoute: 'admin/config/save', file: 'Controllers/ConfigController.cs', line: 33, evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'TenantLocale', file: 'Data/AppDb.cs', line: 10, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'TenantCurrency', file: 'Data/AppDb.cs', line: 11, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'SecurityAcl', file: 'Data/AppDb.cs', line: 12, operations: ['SELECT'], evidenceType: 'OBSERVED' },
        { kind: 'TABLE', table: 'AppConfig', file: 'Data/AppDb.cs', line: 13, operations: ['SELECT', 'UPDATE'], evidenceType: 'OBSERVED' }
      ]
    }
  ];

  const common = computeSessionCommonReads(sessionCases);
  assert.deepEqual(common, ['TenantLocale', 'TenantCurrency', 'SecurityAcl', 'AppConfig']);

  const grouped = groupSessionCommonReads(sessionCases);
  const addSummary = grouped.byCaseId.get('click_add_item');
  assert.equal(addSummary.writtenTables.length, 1);
  assert.equal(addSummary.writtenTables[0].table, 'CartLineItem');
  assert.equal(addSummary.writtenTables[0].operationLabel, 'INSERT');
  assert.equal(addSummary.readTables.length, 5);
  assert.deepEqual(addSummary.specificReadTables.map(t => t.table), ['CatalogProduct']);
  assert.deepEqual(addSummary.commonReadTables.map(t => t.table), ['TenantLocale', 'TenantCurrency', 'SecurityAcl', 'AppConfig']);

  // Ust ozet karti kontrolu (GOREV 1)
  const card1 = buildObserveSummaryCard(sessionCases[0], addSummary);
  assert.equal(
    card1.headline,
    'Bu tıklama: POST /cart/add/9 → CartController.AddItem | YAZILAN tablolar: CartLineItem (INSERT) | OKUNAN: 5 tablo'
  );
  assert.equal(card1.note, 'bu çalıştırmada gözlendi');

  // 3. tiklamada AppConfig yazildigi icin YAZILANLAR'da yer almali, ortak okumalarda gizlenmemeli (fail-closed)
  const saveSummary = grouped.byCaseId.get('click_save_config');
  assert.deepEqual(saveSummary.writtenTables.map(t => `${t.table} (${t.operationLabel})`), ['AppConfig (UPDATE)']);
  assert.deepEqual(saveSummary.commonReadTables.map(t => t.table), ['TenantLocale', 'TenantCurrency', 'SecurityAcl']);
});

test('H5-3 (Zincir Ana Yol vs Yan Cagrilar, Turkce Etiketler ve Teknik Ayrinti): Ana yol kisa tutulur, yan cagrilar ve span id katlanabilir bolume ayrilir', () => {
  const hybridCase = {
    id: 'tm_admin_edit',
    selector: 'button.entity-commit-trigger',
    interaction: 'click',
    observedBound: true,
    observationStatus: 'OBSERVED_COMPLETE',
    traceId: 'c51be640f6d92627279a10db65c8829f',
    observedTables: ['Product', 'ActivityLog', 'Language'],
    links: [
      { kind: 'UI', selector: 'button.entity-commit-trigger', interaction: 'click', file: 'Areas/Admin/Views/Product/Edit.cshtml', line: 31, evidenceType: 'STATIC', confidence: 0.98, reasons: ['SELECTOR_UNIQUE'] },
      { kind: 'ENDPOINT', role: 'HTTP', method: 'POST', url: '/admin/product/edit/1', file: 'Areas/Admin/Views/Product/Edit.cshtml', line: 31, evidenceType: 'OBSERVED', spanId: '4703e3fd7e0be0c3', reasons: ['OBSERVED_HTTP_REQUEST'] },
      { kind: 'WEB_ACTION', symbol: 'ProductController.Edit', httpMethod: 'POST', httpRoute: 'admin/product/edit/{id}', file: 'Areas/Admin/Controllers/ProductController.cs', line: 297, evidenceType: 'OBSERVED', spanId: '70c7e1779530c8c6', reasons: ['OBSERVED_WEB_SERVER_SPAN'] },
      { kind: 'SERVICE', symbol: 'ProductTagService.UpdateProductTagsAsync', file: 'Catalog/Products/Services/ProductTagService.cs', line: 38, evidenceType: 'STATIC', confidence: 0.94, reasons: ['STATIC_WEB_SERVICE_MERGED'] },
      { kind: 'SERVICE', symbol: 'AuditLogger.LogActivity', file: 'Platform/Logging/Services/AuditLogger.cs', line: 56, evidenceType: 'STATIC', confidence: 0.94, reasons: ['STATIC_WEB_SERVICE_MERGED'] },
      { kind: 'SERVICE', symbol: 'MemoryCacheManager.RemoveByPattern', file: 'Platform/Caching/MemoryCacheManager.cs', line: 88, evidenceType: 'STATIC', confidence: 0.94, reasons: ['STATIC_WEB_SERVICE_MERGED'] },
      { kind: 'SERVICE', symbol: 'ActionAuditFilter.OnActionExecutionAsync', file: 'Web/Filters/ActionAuditFilter.cs', line: 35, evidenceType: 'STATIC', confidence: 0.94, reasons: ['STATIC_WEB_SERVICE_MERGED'] },
      { kind: 'REPOSITORY', symbol: 'EfRepository.UpdateAsync', file: 'Infrastructure/Data/EfRepository.cs', line: 8, evidenceType: 'STATIC', confidence: 0.94, reasons: ['STATIC_REPOSITORY_MERGED'] },
      { kind: 'TABLE', table: 'Product', file: 'Catalog/Products/Domain/Product.cs', line: 24, operations: ['SELECT', 'UPDATE'], evidenceType: 'OBSERVED', spanId: '6a309aa6d3b5bbd5', reasons: ['OBSERVED_DB_SPAN'] },
      { kind: 'TABLE', table: 'ActivityLog', file: 'Platform/Logging/Domain/ActivityLog.cs', line: 11, operations: ['INSERT'], evidenceType: 'OBSERVED', spanId: '15799355b066fe8a', reasons: ['OBSERVED_DB_SPAN'] },
      { kind: 'TABLE', table: 'Language', file: 'Platform/Localization/Domain/Language.cs', line: 11, operations: ['SELECT'], evidenceType: 'OBSERVED', spanId: '9850ffbaca125e0b', reasons: ['OBSERVED_DB_SPAN'] }
    ]
  };

  // Turkce halka etiketleri kontrolu
  assert.equal(getLinkLabelTr('UI'), 'Arayüz');
  assert.equal(getLinkLabelTr('ENDPOINT'), 'HTTP isteği');
  assert.equal(getLinkLabelTr('WEB_ACTION'), 'Web aksiyonu');
  assert.equal(getLinkLabelTr('API_ACTION'), 'API');
  assert.equal(getLinkLabelTr('SERVICE'), 'Servis');
  assert.equal(getLinkLabelTr('REPOSITORY'), 'Depo');
  assert.equal(getLinkLabelTr('TABLE'), 'Tablo');

  // Kaynak etiketleri kontrolu
  assert.equal(getSourceLabelTr({ evidenceType: 'OBSERVED', kind: 'WEB_ACTION' }), 'Gozlendi');
  assert.equal(getSourceLabelTr({ evidenceType: 'STATIC', confidence: 0.94 }), 'Kod okuma (güven 0.94)');

  const view = buildTraceBrowserEvidenceView(hybridCase, '16c3f7ec');
  assert.ok(view.summaryCard);
  assert.equal(
    view.summaryCard.headline,
    'Bu tıklama: POST /admin/product/edit/1 → ProductController.Edit | YAZILAN tablolar: Product (UPDATE), ActivityLog (INSERT) | OKUNAN: 1 tablo'
  );

  // Ana zincirde yalniz ana yol var, log/cache/filter yan cagrilarda
  assert.deepEqual(
    view.mainChain.map(s => s.labelTr),
    ['Arayüz', 'HTTP isteği', 'Web aksiyonu', 'Servis', 'Depo', 'Tablo']
  );
  assert.equal(view.sideCalls.length, 3);
  assert.deepEqual(view.sideCalls.map(s => s.sideCallCategory), ['Log', 'Cache', 'Filter']);

  // Ana zincir basliklarinda span id veya OBSERVED_COMPLETE yer almaz; teknik ayrinti altinda korunur
  for (const step of view.mainChain) {
    assert.doesNotMatch(step.title, /span:|OBSERVED_COMPLETE|STATIC_WEB_SERVICE_MERGED/);
  }
  assert.ok(view.technicalDetails.some(td => td.includes('OBSERVED_COMPLETE')));
  assert.ok(view.technicalDetails.some(td => td.includes('span:4703e3fd7e0be0c3')));
  assert.ok(view.technicalDetails.some(td => td.includes('span:6a309aa6d3b5bbd5')));
});

test('H5-4 (Statik Zincir Duzeni): Gozlenmemis statik zincirde >=0.90 yesil guven rozeti, <0.90 "Incele" sari rozeti ve Turkce neden kodu aciklamalari uretilir', () => {
  const highStaticCase = {
    id: 'tm_static_high',
    page: '/wizard/create',
    selector: '#confirm',
    interaction: 'click',
    source: { file: 'Web/Views/Wizard/Create.cshtml', line: 12 },
    flags: [],
    observedBound: false,
    observationStatus: 'UNCLICKED_STATIC_PRESERVED',
    evidenceClass: 'STATIC_ESTIMATE',
    chainConfidence: 0.94,
    links: [
      { kind: 'UI', file: 'Web/Views/Wizard/Create.cshtml', line: 12, confidence: 0.98, evidenceType: 'STATIC', reasons: ['SELECTOR_UNIQUE', 'PAGE_ROUTE_MATCH'] },
      { kind: 'ENDPOINT', method: 'POST', url: '/wizard/save', file: 'Web/Views/Wizard/Create.cshtml', line: 10, confidence: 0.96, evidenceType: 'STATIC', reasons: ['LITERAL_ROUTE', 'NATIVE_FORM_SUBMIT'] },
      { kind: 'WEB_ACTION', symbol: 'WizardController.Save', httpMethod: 'POST', httpRoute: 'wizard/save', file: 'Web/Controllers/WizardController.cs', line: 18, confidence: 0.94, evidenceType: 'STATIC', reasons: ['ATTRIBUTE_ROUTE_UNIQUE'] }
    ]
  };

  const lowStaticCase = {
    id: 'tm_static_low',
    page: '',
    selector: 'button.dup',
    interaction: 'click',
    source: { file: 'Web/Views/Shared/_Item.cshtml', line: 5 },
    flags: ['PAGE_UNKNOWN', 'SELECTOR_NON_UNIQUE'],
    observedBound: false,
    observationStatus: 'UNCLICKED_STATIC_PRESERVED',
    evidenceClass: 'STATIC_ESTIMATE',
    chainConfidence: 0.45,
    links: [
      { kind: 'UI', file: 'Web/Views/Shared/_Item.cshtml', line: 5, confidence: 0.45, evidenceType: 'STATIC', reasons: ['SELECTOR_NON_UNIQUE', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'] }
    ]
  };

  const viewHigh = buildTraceBrowserEvidenceView(highStaticCase, '16c3f7ec');
  assert.equal(viewHigh.summaryCard.isObserved, false);
  assert.equal(viewHigh.summaryCard.reviewRequired, false);
  assert.match(viewHigh.summaryCard.confidenceBadge, /0\.94/);

  const viewLow = buildTraceBrowserEvidenceView(lowStaticCase, '16c3f7ec');
  assert.equal(viewLow.summaryCard.isObserved, false);
  assert.equal(viewLow.summaryCard.reviewRequired, true);
  assert.match(viewLow.summaryCard.confidenceBadge, /İncele/);
  assert.ok(viewLow.mainChain[0].reasonTooltips.some(t => t.includes('SELECTOR_NON_UNIQUE') && t.includes('birden fazla elemanla')));
  assert.ok(viewLow.mainChain[0].reasonTooltips.some(t => t.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE') && t.includes('semantik')));

  const html = renderObserveReportHtml({
    cases: [highStaticCase, lowStaticCase],
    engineSha: 'a'.repeat(40),
    elapsedMs: 12
  });
  assert.match(html, /badge-high/);
  assert.match(html, /badge-review/);
  assert.match(html, /İncele|Incele/);
  assert.match(html, /Sayfa rotası statik olarak çözülemedi/);
});

test('H5-5 (Kopyala, Disa Aktar ve TRACE-MAP-OZET Gizliligi): Duz metin, JSON, Markdown disari aktarim ve OZET gizliligi dogrulanir', () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'observe-h5-test-'));
  try {
    const batch = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'ObserveBank.Web' } }] },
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
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'ObserveBank.Api' } }] },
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
                    { key: 'db.statement', value: { stringValue: 'UPDATE "Accounts" SET "Balance" = 999999 WHERE "Id" = 101;' } }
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
                    { key: 'db.statement', value: { stringValue: 'INSERT INTO "TransferLedgers" ("FromAccountId", "ToAccountId", "Amount") VALUES (101, 102, 500);' } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    };

    const res = runHybridObserveAnalysis({
      repo: join(REPO_ROOT, 'tests/observe-app'),
      out: tmpOut,
      spansInput: JSON.stringify(batch) + '\n',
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

    assert.ok(existsSync(res.reportHtmlPath), 'rapor.html olusturulmali');
    const html = readFileSync(res.reportHtmlPath, 'utf8');
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /Bu tıklama: POST \/Banking\/Transfer/);
    assert.match(html, /YAZILAN tablolar: Accounts \(UPDATE\), TransferLedgers \(INSERT\)/);
    assert.match(html, /Kopyala \(Düz Metin\)/);
    assert.match(html, /Dışa Aktar \(JSON\)/);
    assert.match(html, /Dışa Aktar \(Markdown\)/);

    const transferCase = res.cases.find(c => c.selector === '#btn-transfer');
    const exportDir = join(tmpOut, 'exports');
    const exported = exportObservedChainToFiles(transferCase, exportDir);
    assert.ok(existsSync(exported.txtPath));
    assert.ok(existsSync(exported.jsonPath));
    assert.ok(existsSync(exported.mdPath));

    assert.match(exported.plainText, /YAZILAN TABLOLAR \(2\)/);
    assert.match(exported.plainText, /Accounts \[UPDATE\]/);
    assert.match(exported.plainText, /TransferLedgers \[INSERT\]/);
    assert.doesNotMatch(exported.plainText, /999999/, 'SQL icindeki hassas parametre/tutar sızmamalı');

    const exportedJsonObj = JSON.parse(exported.jsonText);
    assert.equal(exportedJsonObj.schemaVersion, 'trace.observe.export/1');
    assert.equal(exportedJsonObj.tables.written.length, 2);
    assert.doesNotMatch(exported.jsonText, /999999/);

    assert.match(exported.markdownText, /# TRACE Gözlem ve Zincir Raporu/);
    assert.match(exported.markdownText, /\*\*Accounts\*\*/);
    assert.doesNotMatch(exported.markdownText, /999999/);

    // Gizlilik: TRACE-MAP-OZET.txt icinde tablo adi veya SQL komutu kesinlikle bulunmaz
    const ozet = readFileSync(join(tmpOut, 'TRACE-MAP-OZET.txt'), 'utf8');
    assert.match(ozet, /ADAY_SAYISI=6/);
    assert.match(ozet, /CONFIRMED=0/);
    assert.doesNotMatch(ozet, /WRONG_CONFIRMED/);
    assert.doesNotMatch(ozet, /\b(?:Accounts|TransferLedgers|AuditEvents|SELECT|INSERT|UPDATE|DELETE|MERGE)\b/i);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});
