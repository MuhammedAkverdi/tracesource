import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHybridChainForCandidate,
  buildObserveSummaryCard,
  buildTraceBrowserEvidenceView,
  parseOtelSpans,
  matchingCandidatePool,
  runHybridObserveAnalysis,
  selectorMatchesLive
} from '../packages/cli/src/trace-map/observe-chain.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
process.env.NUGET_PACKAGES = join(REPO_ROOT, '.nuget-cache');

const TRACE = 'aaaa1111aaaa1111aaaa1111aaaa3301';
const BROWSER = 'cccc3333cccc3301';
const TP = `00-${TRACE}-${BROWSER}-01`;
const attr = (key, v) => ({ key, value: typeof v === 'number' ? { intValue: v } : { stringValue: v } });

function spanOf(spanId, parentSpanId, name, kind, t, attributes) {
  const at = n => `17000000001${String(n).padStart(2, '0')}000000`;
  return { traceId: TRACE, spanId, parentSpanId, name, kind, startTimeUnixNano: at(t), endTimeUnixNano: at(t + 4), attributes };
}
const web = (id, parent, method, path, t) => spanOf(id, parent, `${method} ${path}`, 2, t, [attr('http.request.method', method), attr('http.route', path.slice(1)), attr('url.path', path)]);
const db = (id, parent, sql, t) => spanOf(id, parent, 'db', 3, t, [attr('db.system', 'mssql'), attr('db.statement', sql)]);

function otlpText(spans) {
  return JSON.stringify({
    resourceSpans: [{ resource: { attributes: [attr('service.name', 'Demo.Web')] }, scopeSpans: [{ scope: { name: 'x' }, spans }] }]
  }) + '\n';
}
const otlp = spans => parseOtelSpans(otlpText(spans));

// Tek tiklama: GET (erken) + POST (veri yazan) + GET; hepsi ayni traceparent'i tasir
const multiSpans = () => otlp([
  web('b000000000000001', BROWSER, 'GET', '/cart/offcanvas', 5),
  db('d000000000000001', 'b000000000000001', 'SELECT [Id] FROM [Product] WHERE [Id] = @p0', 6),
  web('b000000000000002', BROWSER, 'POST', '/cart/add/9', 10),
  db('d000000000000002', 'b000000000000002', 'INSERT INTO [ShoppingCartItem] ([ProductId]) VALUES (@p0)', 12),
  web('b000000000000003', BROWSER, 'GET', '/cart/summary', 30),
  db('d000000000000003', 'b000000000000003', 'SELECT [Id] FROM [Customer] WHERE [Id] = @p0', 31),
  // yan istek ayni tabloyu OKUR: yazan istek yine yalniz POST olmali
  db('d000000000000004', 'b000000000000003', 'SELECT [Id] FROM [ShoppingCartItem] WHERE [CustomerId] = @p0', 32)
]);

const candidate = { id: 'tm_add', page: '/shop', selector: 'button.add', interaction: 'click', source: { file: 'Views/Shop.cshtml', line: 3 }, flags: [] };
const staticResult = { id: 'tm_add', chainConfidence: 0.5, links: [{ kind: 'UI', file: 'Views/Shop.cshtml', line: 3, confidence: 0.98, reasons: ['SELECTOR_UNIQUE'] }] };
const net = (method, path, extra = {}) => ({ method, url: `http://127.0.0.1:1${path}`, traceparent: TP, requestTimestampUnixNano: 1700000000100000000, ...extra });
const unstamped = (method, path) => ({ method, url: `http://127.0.0.1:1${path}`, requestTimestampUnixNano: 1700000000100000000 });

test('OBS-MULTI-1: tek tiklama -> ayni damgali 3 istek (1 POST + 2 GET) = GOZLENDI, ana=POST (ilk veri degistiren), 2 yan istek, yazilan tablo hangi istekten', () => {
  const hybrid = buildHybridChainForCandidate({
    candidate, staticResult,
    clickEvent: { selector: 'button.add', interaction: 'click', networkCandidates: [net('GET', '/cart/offcanvas'), net('POST', '/cart/add/9'), net('GET', '/cart/summary')] },
    spans: multiSpans()
  });
  assert.equal(hybrid.observedBound, true);
  assert.equal(hybrid.observationStatus, 'OBSERVED_COMPLETE');
  assert.equal(hybrid.requestCount, 3);
  assert.equal(hybrid.mainRequest, 'POST /cart/add/9');
  assert.deepEqual(hybrid.sideRequests.map(s => s.label), ['GET /cart/offcanvas', 'GET /cart/summary']);
  assert.deepEqual(hybrid.sideRequests[0].tables.map(t => t.table), ['Product']);
  assert.deepEqual(hybrid.sideRequests[1].tables.map(t => t.table).sort(), ['Customer', 'ShoppingCartItem']);
  assert.equal(hybrid.links.find(l => l.kind === 'ENDPOINT').method, 'POST');
  const view = buildTraceBrowserEvidenceView(hybrid);
  assert.match(view.summaryCard.headline, /3 istek — ana: POST \/cart\/add\/9/);
  assert.match(view.summaryCard.writtenSummary, /ShoppingCartItem \(INSERT\) \[POST \/cart\/add\/9\]/);
  assert.equal(view.writtenTables.length, 1);
  assert.deepEqual(view.writtenTables[0].fromRequests, ['POST /cart/add/9']);
  assert.equal(view.sideCalls.filter(s => s.sideCallCategory === 'Yan istek').length, 2);
  assert.equal(view.statusLevel, 'GOZLENDI');
});

test('OBS-MULTI-2: hic POST/yazma yoksa ana = baslangic zamanina gore ilk istek', () => {
  const spans = otlp([
    web('b000000000000011', BROWSER, 'GET', '/a', 20),
    web('b000000000000012', BROWSER, 'GET', '/b', 10),
    db('d000000000000011', 'b000000000000012', 'SELECT [Id] FROM [Product]', 11)
  ]);
  const hybrid = buildHybridChainForCandidate({
    candidate, staticResult,
    clickEvent: { selector: 'button.add', interaction: 'click', networkCandidates: [net('GET', '/a'), net('GET', '/b')] },
    spans
  });
  assert.equal(hybrid.observedBound, true);
  assert.equal(hybrid.mainRequest, 'GET /b');
  assert.equal(hybrid.sideRequests.length, 1);
});

test('OBS-MULTI-3 (negatif): iki farkli tiklama cakisiyor -> hala belirsiz; farkli damgali istekler baglanmaz', () => {
  const clicks = [
    { selector: 'button.add', interaction: 'click', hasConcurrentClicks: true, networkCandidates: [net('GET', '/cart/offcanvas'), net('POST', '/cart/add/9')] },
    { selector: 'button.add', interaction: 'click', networkCandidates: [net('GET', '/cart/offcanvas'), net('POST', '/cart/add/9', { traceparent: `00-${TRACE}-dddd4444dddd4401-01` })] }
  ];
  for (const clickEvent of clicks) {
    const hybrid = buildHybridChainForCandidate({ candidate, staticResult, clickEvent, spans: multiSpans() });
    assert.equal(hybrid.observedBound, false);
    assert.equal(hybrid.observationStatus, 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS');
    assert.deepEqual(hybrid.observedTables, []);
    assert.equal(hybrid.observedRequestCount, 2);
  }
});

test('OBS-MULTI-4 (negatif): damgasiz istek tiklamaya baglanmaz; tum istekler damgasizsa belirsiz kalir', () => {
  const allUnstamped = buildHybridChainForCandidate({
    candidate, staticResult,
    clickEvent: { selector: 'button.add', interaction: 'click', networkCandidates: [unstamped('GET', '/cart/offcanvas'), unstamped('POST', '/cart/add/9')] },
    spans: multiSpans()
  });
  assert.equal(allUnstamped.observedBound, false);
  assert.equal(allUnstamped.observationStatus, 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS');

  const mixed = buildHybridChainForCandidate({
    candidate, staticResult,
    clickEvent: { selector: 'button.add', interaction: 'click', networkCandidates: [net('GET', '/cart/offcanvas'), unstamped('POST', '/cart/add/9')] },
    spans: multiSpans()
  });
  assert.equal(mixed.observedBound, true);
  assert.equal(mixed.requestCount, undefined);
  assert.equal(mixed.mainRequest, undefined);
  assert.ok(!mixed.observedTables.includes('ShoppingCartItem'), 'damgasiz POST bu tiklamaya baglanmamali');
});

test('OBS-MULTI-5 (Bulgu C): ana istek secilemeyen durum "gozlenmedi" DEMEZ; "Gozlendi — N istek, ana istek secilemedi (neden)"', () => {
  const hybrid = buildHybridChainForCandidate({
    candidate: { ...candidate, source: null, flags: ['STATIC_UI_UNMATCHED'] }, staticResult: { chainConfidence: 0, links: [] },
    clickEvent: { selector: 'button.add', interaction: 'click', hasConcurrentClicks: true, networkCandidates: [net('GET', '/a'), net('POST', '/b')] },
    spans: multiSpans()
  });
  const card = buildObserveSummaryCard(hybrid);
  assert.match(card.note, /^Gözlendi — 2 istek, ana istek seçilemedi \(.+\)/);
  assert.match(card.note, /kod okumada eşleşen aday yok/);
  assert.doesNotMatch(card.note, /gozlenmedi/);
  assert.doesNotMatch(card.confidenceBadge, /gozlenmedi/);
  assert.match(buildTraceBrowserEvidenceView(hybrid).statusReason, /^Gözlendi — 2 istek, ana istek seçilemedi/);
});

test('OBS-MULTI-6 (Bulgu B): aday siniflari canli siniflarin alt kumesiyse eslesir; fazladan gecici sinif engellemez', () => {
  assert.equal(selectorMatchesLive('button.btn.add', 'button.btn.add.focus-inset'), true);
  assert.equal(selectorMatchesLive('button.btn.add', 'button.add.btn.focus'), true, 'sira onemsiz, alt-kume');
  assert.equal(selectorMatchesLive('button.btn.add', 'button.btn'), false);
  assert.equal(selectorMatchesLive('button.add', 'a.add.x'), false, 'etiket farkli');
  assert.equal(selectorMatchesLive('#save', '#save.hover'), true);
  assert.equal(selectorMatchesLive('#save', '#other.hover'), false);
  assert.equal(selectorMatchesLive('div > button.add', 'div > button.add.x'), false, 'karmasik secici yalniz birebir');
});

function makeRepo(views) {
  const repo = mkdtempSync(join(tmpdir(), 'obs-multi-'));
  mkdirSync(join(repo, 'src/Demo.Web'), { recursive: true });
  writeFileSync(join(repo, 'src/Demo.Web/Demo.Web.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n');
  writeFileSync(join(repo, 'src/Demo.Web/Program.cs'), 'var app = WebApplication.CreateBuilder(args).Build(); app.Run();\n');
  for (const [name, html] of Object.entries(views)) {
    mkdirSync(join(repo, 'src/Demo.Web/Views', name), { recursive: true });
    writeFileSync(join(repo, 'src/Demo.Web/Views', name, 'Index.cshtml'), html);
  }
  return repo;
}

test('OBS-UIMATCH-1: matchingCandidatePool — birebir > en ozgul alt-kume; esit ozgullukte hepsi doner; aday yoksa bos', () => {
  const mk = (id, selector) => ({ id, selector, interaction: 'click' });
  const cases = [mk('g1', 'button.btn.btn-primary'), mk('g2', 'button.btn.btn-primary'), mk('s1', 'button.add.btn.btn-primary'), mk('s2', 'button.add.btn.btn-primary'), mk('x', 'button.other')];
  const ids = sel => matchingCandidatePool(cases, 'click', sel).map(c => c.id);
  assert.deepEqual(ids('button.btn.btn-primary.add.focus-inset'), ['s1', 's2'], 'genel adaylar elenir, esit ozgul ikisi de kalir (belirsiz)');
  assert.deepEqual(ids('button.btn.btn-primary.add'), ['s1', 's2']);
  assert.deepEqual(ids('button.btn.btn-primary'), ['g1', 'g2'], 'birebir esleyen once');
  assert.deepEqual(ids('a.zzz'), []);
  assert.deepEqual(matchingCandidatePool(cases, 'change', 'button.btn.btn-primary'), []);
});

test('OBS-MULTI-7 (Bulgu B, entegrasyon): canli elemanda fazladan sinif -> tek statik aday eslesir; ayni ozgullukte iki alt-kume aday -> belirsiz; birebir eslesen alt-kumeyi yener', () => {
  const spanDir = mkdtempSync(join(tmpdir(), 'obs-multi-sp-'));
  const spansPath = join(spanDir, 'spans.jsonl');
  writeFileSync(spansPath, otlpText([
    web('b000000000000021', BROWSER, 'POST', '/cart/add/9', 10),
    db('d000000000000021', 'b000000000000021', 'INSERT INTO [ShoppingCartItem] ([ProductId]) VALUES (@p0)', 12)
  ]));
  const run = (repo, selector) => {
    const out = mkdtempSync(join(tmpdir(), 'obs-multi-out-'));
    try {
      return runHybridObserveAnalysis({
        repo, out, spansInput: spansPath,
        clicksInput: [{ selector, interaction: 'click', pageUrl: 'http://127.0.0.1:1/x', method: 'POST', url: '/cart/add/9', traceparent: TP }]
      });
    } finally { rmSync(out, { recursive: true, force: true }); }
  };
  const repos = [];
  try {
    const one = makeRepo({ A: '<button class="go">x</button>\n' }); repos.push(one);
    const r1 = run(one, 'button.go.focus-inset');
    assert.equal(r1.observedCount, 1, 'fazladan canli sinif: tek aday eslesir');
    assert.equal(r1.liveCases.length, 0);

    const twin = makeRepo({ A: '<button class="go more">x</button>\n', B: '<button class="go more">y</button>\n' }); repos.push(twin);
    const r2 = run(twin, 'button.go.more.focus-inset');
    assert.equal(r2.observedCount, 0, 'ayni siniflarla iki aday: belirsiz, uydurma yok');
    assert.ok(r2.liveCases[0].flags.includes('STATIC_UI_AMBIGUOUS'));

    const none = makeRepo({ A: '<button class="other">x</button>\n' }); repos.push(none);
    const r0 = run(none, 'button.go.focus-inset');
    assert.equal(r0.observedCount, 0, 'aday yok: baglanmaz');
    assert.ok(r0.liveCases[0].flags.includes('STATIC_UI_UNMATCHED'));
    assert.ok(!r0.liveCases[0].flags.includes('STATIC_UI_AMBIGUOUS'));

    const two = makeRepo({ A: '<button class="go">x</button>\n', B: '<button class="go more">y</button>\n' }); repos.push(two);
    const r3 = run(two, 'button.go.more');
    assert.equal(r3.observedCount, 1, 'birebir eslesen aday alt-kume adayini yener');
    assert.equal(r3.cases.find(c => c.observedBound).selector, 'button.go.more');

    // UIMATCH: genel aday ("go") ozgul adayi ("go more") bogmaz; fazladan gecici sinif olsa da tekil ozgul aday baglanir
    const r4 = run(two, 'button.go.more.focus-inset');
    assert.equal(r4.observedCount, 1, 'en ozgul tekil aday baglanir');
    assert.equal(r4.cases.find(c => c.observedBound).selector, 'button.go.more');
    assert.equal(r4.liveCases.length, 0);
  } finally {
    rmSync(spanDir, { recursive: true, force: true });
    for (const r of repos) rmSync(r, { recursive: true, force: true });
  }
});

test('OBS-UIMATCH-2: etkilesimli yol (buildLiveCase) ayni yardimciyi kullanir; belirsizse "belirsiz: N aday", aday yoksa durust metin, tekil aday statik vakada', () => {
  const repo = makeRepo({ A: '<button class="go more">x</button>\n', B: '<button class="go more">y</button>\n', C: '<button class="solo">z</button>\n' });
  const out = mkdtempSync(join(tmpdir(), 'obs-multi-out-'));
  try {
    const click = selector => ({ seq: 1, selector, interaction: 'click', pageUrl: 'http://127.0.0.1:1/x' });
    const sum = runHybridObserveAnalysis({ repo, out, spansInput: '', clicksInput: [click('button.go.more.focus-inset')] });
    const amb = sum.buildLiveCase(click('button.go.more.focus-inset'), 1);
    assert.ok(amb.flags.includes('STATIC_UI_AMBIGUOUS'));
    assert.equal(amb.staticCandidateCount, 2);
    const ambView = JSON.stringify(buildTraceBrowserEvidenceView(amb, 'x'));
    assert.match(ambView, /belirsiz: 2 aday/);
    const none = sum.buildLiveCase(click('button.zzz.focus-inset'), 2);
    assert.ok(!none.flags.includes('STATIC_UI_AMBIGUOUS'));
    assert.ok(none.flags.includes('STATIC_UI_UNMATCHED'));
    assert.doesNotMatch(JSON.stringify(buildTraceBrowserEvidenceView(none, 'x')), /belirsiz: /);
    const solo = runHybridObserveAnalysis({ repo, out, spansInput: '', clicksInput: [click('button.solo.focus-inset')] });
    assert.equal(solo.liveCases.length, 0, 'tekil aday statik vakaya baglanir');
    assert.ok(solo.cases.some(c => c.selector === 'button.solo' && c.observationStatus !== 'UNCLICKED_STATIC_PRESERVED'));
  } finally {
    rmSync(out, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test('OBS-UIMATCH-3: canli eleman fazla sinif tasiyorsa Arayuz halkasi <=0.88 + UI_LIVE_SELECTOR_SUBSET; birebir ve id eslesmesi aynen', () => {
  const spanDir = mkdtempSync(join(tmpdir(), 'obs-multi-sp-'));
  const spansPath = join(spanDir, 'spans.jsonl');
  writeFileSync(spansPath, otlpText([
    web('b000000000000031', BROWSER, 'POST', '/cart/add/9', 10),
    db('d000000000000031', 'b000000000000031', 'INSERT INTO [ShoppingCartItem] ([ProductId]) VALUES (@p0)', 12)
  ]));
  const repos = [];
  const uiOf = (html, selector) => {
    const repo = makeRepo({ A: html }); repos.push(repo);
    const out = mkdtempSync(join(tmpdir(), 'obs-multi-out-'));
    try {
      const r = runHybridObserveAnalysis({
        repo, out, spansInput: spansPath,
        clicksInput: [{ selector, interaction: 'click', pageUrl: 'http://127.0.0.1:1/x', method: 'POST', url: '/cart/add/9', traceparent: TP }]
      });
      assert.equal(r.observedCount, 1);
      return r.cases.find(c => c.observationStatus !== 'UNCLICKED_STATIC_PRESERVED').links.find(l => l.kind === 'UI');
    } finally { rmSync(out, { recursive: true, force: true }); }
  };
  try {
    const exact = uiOf('<button class="go">x</button>\n', 'button.go');
    assert.equal(exact.confidence, 0.98);
    assert.ok(!exact.reasons.includes('UI_LIVE_SELECTOR_SUBSET'));
    const subset = uiOf('<button class="go">x</button>\n', 'button.go.focus-inset');
    assert.ok(subset.file && subset.confidence <= 0.88, `subset conf ${subset.confidence}`);
    assert.ok(subset.reasons.includes('UI_LIVE_SELECTOR_SUBSET'));
    const byId = uiOf('<button id="buy" class="go">x</button>\n', '#buy.focus-inset');
    assert.equal(byId.confidence, 0.98, 'id eslesmesi: aynen');
    assert.ok(!byId.reasons.includes('UI_LIVE_SELECTOR_SUBSET'));
  } finally {
    rmSync(spanDir, { recursive: true, force: true });
    for (const r of repos) rmSync(r, { recursive: true, force: true });
  }
});
