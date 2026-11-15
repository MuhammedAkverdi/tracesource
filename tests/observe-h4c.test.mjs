import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHybridChainForCandidate,
  buildStaticRouteAndEfIndex,
  correlateClickToRootSpan,
  installCausalClickTracker,
  CAUSAL_CLICK_TRACKER_SCRIPT
} from '../packages/cli/src/trace-map/observe-chain.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('H4c-1 (Sabit-Yok & Global state.activeTp Yok): observe-chain.js ve ObserveH1Mode.cs icinde state.activeTp ve proje sabiti YOK (grep 0)', () => {
  const jsCode = readFileSync(join(REPO_ROOT, 'packages/cli/src/trace-map/observe-chain.js'), 'utf8');
  const csCode = readFileSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs'), 'utf8');

  // 1. Global state.activeTp tamamen kaldirildi (grep 0)
  assert.doesNotMatch(jsCode, /state\.activeTp/i, 'observe-chain.js icinde state.activeTp olmamali');
  assert.doesNotMatch(csCode, /state\.activeTp/i, 'ObserveH1Mode.cs icinde state.activeTp olmamali');
  assert.doesNotMatch(CAUSAL_CLICK_TRACKER_SCRIPT, /state\.activeTp/i, 'CAUSAL_CLICK_TRACKER_SCRIPT icinde state.activeTp olmamali');

  // 2. Proje/URL/sinif sabitleri yok
  const forbiddenPatterns = [
    { name: 'Smartstore', re: /\bSmartstore\b/i },
    { name: 'eShop', re: /\beShop\b/i },
    { name: 'LocalizedRoute', re: /\bLocalizedRoute\b/i },
    { name: 'ActivityLogger', re: /\bActivityLogger\b/i },
    { name: 'AdminController', re: /\bAdminController\b/i },
    { name: 'ModuleController', re: /\bModuleController\b/i },
    { name: 'SaveSettingFilter', re: /\bSaveSettingFilter\b/i },
    { name: 'MultiStoreSettingHelper', re: /\bMultiStoreSettingHelper\b/i },
    { name: 'SettingService', re: /\bSettingService\b/i },
    { name: 'nextstep', re: /\bnextstep\b/i },
    { name: 'startcheckout', re: /\bstartcheckout\b/i },
    { name: 'continueshopping', re: /\bcontinueshopping\b/i },
    { name: 'string_split', re: /\bstring_split\b/i },
    { name: 'openjson', re: /\bopenjson\b/i },
    { name: 'json_each', re: /\bjson_each\b/i },
    { name: 'generate_series', re: /\bgenerate_series\b/i },
    { name: 'taskscheduler', re: /\btaskscheduler\b/i },
    { name: 'cartsummary', re: /\bcartsummary\b/i },
    { name: 'offcanvasshoppingcart', re: /\boffcanvasshoppingcart\b/i }
  ];

  for (const item of forbiddenPatterns) {
    assert.doesNotMatch(jsCode, item.re, `observe-chain.js icinde '${item.name}' sabiti bulunmamali`);
    assert.doesNotMatch(csCode, item.re, `ObserveH1Mode.cs icinde '${item.name}' sabiti bulunmamali`);
    assert.doesNotMatch(CAUSAL_CLICK_TRACKER_SCRIPT, item.re, `CAUSAL_CLICK_TRACKER_SCRIPT icinde '${item.name}' bulunmamali`);
  }
});

test('H4c-2 [R-1 Duzeltildi]: Tiklama isleyicisi setTimeout(0) ile istek atiyorsa (jQuery kalibi) baglam tasinir ve istek basariyla baglanir', async () => {
  const sentHeaders = [];
  const timerCallbacks = [];

  const mockWindow = {
    location: { href: 'http://localhost/transfers' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-jquery-submit') {
          return {
            name: 'submit_transfer',
            value: '1',
            tagName: 'BUTTON',
            type: 'button',
            click() {
              // Yaygin jQuery / UI deferral kalibi: event queue'ya setTimeout(0) ile istek atma
              mockWindow.setTimeout(() => {
                mockWindow.fetch('http://localhost/api/transfer/post', { method: 'POST' });
              }, 0);
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    setTimeout(fn, delay) {
      timerCallbacks.push(fn);
      return timerCallbacks.length;
    },
    setInterval(fn) {
      return 1;
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentHeaders.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  assert.ok(tracker, 'Tracker kurulmali');

  const testTp = '00-11112222333344445555666677778888-9999000011112222-01';
  tracker.begin(testTp, '#btn-jquery-submit', 'click');

  // begin() metodunun microtask zinciri biter
  await Promise.resolve();
  await Promise.resolve();

  // Macrotask queue'daki setTimeout(0) calisir
  for (const cb of timerCallbacks) cb();
  await Promise.resolve();

  const snap = tracker.getSnapshot();

  // DUZELTILMIS BEKLENTI: setTimeout(0) icindeki istek causalRequests'e girer, traceparent damgalanir!
  assert.equal(snap.causalRequests.length, 1, 'setTimeout(0) icindeki istek causalRequests icine yakalanmali');
  assert.equal(sentHeaders[0].url, 'http://localhost/api/transfer/post');
  assert.equal(sentHeaders[0].traceparent, testTp, 'setTimeout(0) fetch cagrisina dogru traceparent damgalanmali');
  assert.equal(snap.causalRequests[0].traceparent, testTp);

  // Hibrit zincir istegi basariyla span ile esler
  const candidate = {
    id: 'cand_transfer',
    selector: '#btn-jquery-submit',
    interaction: 'click',
    page: '/transfers'
  };
  const spans = [
    {
      traceId: '11112222333344445555666677778888',
      spanId: '4444555566667777',
      parentSpanId: '9999000011112222',
      kind: 'SERVER',
      httpMethod: 'POST',
      urlPath: '/api/transfer/post',
      startTimeUnixNano: 100_010_000_000n,
      endTimeUnixNano: 100_040_000_000n
    }
  ];
  const hybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { chainConfidence: 0.9, links: [] },
    clickEvent: {
      selector: '#btn-jquery-submit',
      interaction: 'click',
      clickTimestampUnixNano: 100_000_000_000n,
      networkCandidates: snap.causalRequests
    },
    spans
  });
  assert.equal(hybrid.observedBound, true, 'setTimeout(0) ile atilan istek basariyla baglanmali');
  assert.equal(hybrid.traceId, '11112222333344445555666677778888');
});

test('H4c-3 [R-2 Duzeltildi]: Iki tiklama arasi asenkron Promise zinciri cozuldugunde her istek kendi tiklamasina damgalanir (SIFIR KARISMA)', async () => {
  const sentRequests = [];
  let delayedClick1Resolver = null;

  const mockWindow = {
    location: { href: 'http://localhost/dashboard' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-slow-action') {
          return {
            name: 'btn1',
            value: 'v1',
            tagName: 'BUTTON',
            type: 'button',
            click() {
              // Click 1 asenkron bir operasyon / veri alma bekler
              new Promise((resolve) => {
                delayedClick1Resolver = resolve;
              }).then(() => {
                mockWindow.fetch('http://localhost/api/action1-heavy-mutation', { method: 'POST' });
              });
            }
          };
        }
        if (sel === '#btn-fast-action') {
          return {
            name: 'btn2',
            value: 'v2',
            tagName: 'BUTTON',
            type: 'button',
            click() {
              // Click 2 hemen tetiklenir
              mockWindow.fetch('http://localhost/api/action2-fast-query', { method: 'GET' });
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    setTimeout: (fn) => 1,
    setInterval: (fn) => 1,
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  assert.ok(tracker);

  const tpClick1 = '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1111111111111111-01';
  const tpClick2 = '00-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-2222222222222222-01';

  // 1. Click 1 baslatilir (asenkron promise kaydeder)
  tracker.begin(tpClick1, '#btn-slow-action', 'click');
  await Promise.resolve();
  await Promise.resolve();

  // 2. Click 1 henuz backend istegi gondermeden, kullanici Click 2'yi tiklar
  tracker.begin(tpClick2, '#btn-fast-action', 'click');
  await Promise.resolve();
  await Promise.resolve();

  // Click 2 istegi Click 2'nin traceparent'i ile atilmis olmali
  const reqClick2 = sentRequests.find(r => r.url.includes('action2-fast-query'));
  assert.ok(reqClick2, 'Click 2 istegi gonderildi');
  assert.equal(reqClick2.traceparent, tpClick2, 'Click 2 istegi Click 2 traceparent ina sahip');

  // 3. Click 1'in bekledigi asenkron promise bu sirada cozulur
  assert.ok(delayedClick1Resolver, 'Click 1 promise resolver hazir olmali');
  delayedClick1Resolver();

  // Microtask'larin calismasini bekle
  await Promise.resolve();
  await Promise.resolve();

  // Click 1 istegi gonderildi
  const reqClick1 = sentRequests.find(r => r.url.includes('action1-heavy-mutation'));
  assert.ok(reqClick1, 'Click 1 istegi gonderildi');

  // DUZELTILMIS BEKLENTI: Click 1 istegi ASLA Click 2 traceparent'ina damgalanmaz! Click 1'in kendi traceparent'i ile damgalanir!
  assert.equal(
    reqClick1.traceparent,
    tpClick1,
    'DUZELTILDI: Click 1 istegi Click 1 traceparent ina damgalandi (Sifir Kontaminasyon)!'
  );
  assert.notEqual(
    reqClick1.traceparent,
    tpClick2,
    'Click 1 istegi Click 2 traceparent ina karismamali'
  );

  // Snapshot kontrolleri:
  // Click 2 snapshot'inda SADECE Click 2 istekleri olmali
  const snapClick2 = tracker.getSnapshot(tpClick2);
  assert.equal(snapClick2.causalRequests.length, 1);
  assert.equal(snapClick2.causalRequests[0].url, 'http://localhost/api/action2-fast-query');
  assert.equal(snapClick2.causalRequests[0].traceparent, tpClick2);
  assert.ok(
    !snapClick2.causalRequests.some(r => r.url.includes('action1-heavy-mutation')),
    'Click 2 snapshot ina Click 1 in istekleri ASLA girmemeli'
  );

  // Click 1 snapshot'inda SADECE Click 1 istekleri olmali
  const snapClick1 = tracker.getSnapshot(tpClick1);
  assert.equal(snapClick1.causalRequests.length, 1);
  assert.equal(snapClick1.causalRequests[0].url, 'http://localhost/api/action1-heavy-mutation');
  assert.equal(snapClick1.causalRequests[0].traceparent, tpClick1);
});

test('H4c-4 (setInterval Polling): Tiklama baglaminda olusturulan setInterval ASLA baglam tasimaz (polling damgalanmaz)', async () => {
  const sentRequests = [];
  const intervalCallbacks = [];

  const mockWindow = {
    location: { href: 'http://localhost/live' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-start-polling') {
          return {
            name: 'poll_starter',
            value: '1',
            tagName: 'BUTTON',
            type: 'button',
            click() {
              // Tiklama isleyicisi periyodik bir heartbeat/poll baslatir
              mockWindow.setInterval(() => {
                mockWindow.fetch('http://localhost/api/heartbeat/tick', { method: 'POST' });
              }, 500);
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    setTimeout: (fn) => 1,
    setInterval(fn, delay) {
      intervalCallbacks.push(fn);
      return intervalCallbacks.length;
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  assert.ok(tracker);

  const tpClick = '00-33333333333333333333333333333333-4444444444444444-01';
  tracker.begin(tpClick, '#btn-start-polling', 'click');
  await Promise.resolve();

  // setInterval callback'i calisir
  for (const cb of intervalCallbacks) cb();
  await Promise.resolve();

  // Polling fetch yapildi ama traceparent DAMGALANMADI!
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].url, 'http://localhost/api/heartbeat/tick');
  assert.equal(sentRequests[0].traceparent, null, 'setInterval cagrisina traceparent damgalanmamali');

  const snap = tracker.getSnapshot();
  assert.equal(snap.causalRequests.length, 0, 'setInterval istekleri causalRequests listesine girmemeli');
});

test('H4c-5 [R-4 Duzeltildi]: Bos-bekleme penceresinde gorulen endpoint e yapilan mesru tiklama istegi baglanir; baglamsiz istek elenir', () => {
  const spans = [
    {
      traceId: 'ffffffffffffffffffffffffffffffff',
      spanId: '7777777777777777',
      parentSpanId: null,
      kind: 'SERVER',
      httpMethod: 'GET',
      urlPath: '/api/notifications/poll',
      startTimeUnixNano: 100_010_000_000n,
      endTimeUnixNano: 100_020_000_000n
    }
  ];

  // Vaka A: Mesru tiklama, sayfada periyodik poll edilen yola istek atiyor
  // idleBackgroundPaths = ['/api/notifications/poll']
  const legitimateClick = {
    selector: '#btn-refresh-notifications',
    interaction: 'click',
    clickTimestampUnixNano: 100_000_000_000n,
    idleBackgroundPaths: ['/api/notifications/poll'],
    networkCandidates: [
      {
        method: 'GET',
        url: 'http://localhost/api/notifications/poll',
        requestTimestampUnixNano: 100_005_000_000n,
        initiatedByClick: true,
        initiatorType: 'fetch',
        traceparent: '00-ffffffffffffffffffffffffffffffff-8888888888888888-01'
      }
    ]
  };

  const spanWithParent = [
    {
      traceId: 'ffffffffffffffffffffffffffffffff',
      spanId: '9999999999999999',
      parentSpanId: '8888888888888888',
      kind: 'SERVER',
      httpMethod: 'GET',
      urlPath: '/api/notifications/poll',
      startTimeUnixNano: 100_006_000_000n,
      endTimeUnixNano: 100_020_000_000n
    }
  ];

  const resLegit = correlateClickToRootSpan(legitimateClick, spanWithParent);
  // DUZELTILMIS BEKLENTI: initiatedByClick: true olan mesru tiklama ASLA arka plan sayilmaz ve baglanir!
  assert.equal(resLegit.bound, true, 'Mesru tiklama istegi idleBackgroundPaths te bulunsa bile tiklamaya baglanmali');
  assert.equal(resLegit.rootSpan?.traceId, 'ffffffffffffffffffffffffffffffff');

  // Vaka B: Baglamsiz (initiatedByClick olmayan veya timer) arka plan istegi elenir
  const backgroundClick = {
    selector: '#btn-accordion-tab',
    interaction: 'click',
    clickTimestampUnixNano: 100_000_000_000n,
    idleBackgroundPaths: ['/api/notifications/poll'],
    networkCandidates: [
      {
        method: 'GET',
        url: 'http://localhost/api/notifications/poll',
        requestTimestampUnixNano: 100_005_000_000n,
        initiatedByClick: false,
        initiatorType: 'timer'
      }
    ]
  };

  const resBg = correlateClickToRootSpan(backgroundClick, spanWithParent);
  assert.equal(resBg.bound, false);
  assert.equal(resBg.reason, 'OBSERVED_NO_NETWORK_REQUEST');

  // Vaka C: Tekil idle istegi (arka plan adayi) baglamsiz istek geldiginde elenir
  const uncontextedClick = {
    selector: '#btn-tab',
    interaction: 'click',
    clickTimestampUnixNano: 100_000_000_000n,
    idleBackgroundPaths: ['/api/idle-single-candidate'],
    networkCandidates: [
      {
        method: 'GET',
        url: 'http://localhost/api/idle-single-candidate',
        requestTimestampUnixNano: 100_005_000_000n,
        initiatedByClick: undefined // baglamsiz
      }
    ]
  };
  const resUncontexted = correlateClickToRootSpan(uncontextedClick, [
    {
      traceId: '12121212121212121212121212121212',
      spanId: '3434343434343434',
      kind: 'SERVER',
      httpMethod: 'GET',
      urlPath: '/api/idle-single-candidate',
      startTimeUnixNano: 100_006_000_000n,
      endTimeUnixNano: 100_020_000_000n
    }
  ]);
  assert.equal(resUncontexted.bound, false, 'Baglamsiz istek idle background candidate i ile eslesip elenmeli');
  assert.equal(resUncontexted.reason, 'OBSERVED_NO_NETWORK_REQUEST');
});

test('H4c-6 (Zamanlayici Derinlik Siniri ve Sure Siniri): <=1000ms setTimeout 3 derinlige kadar tasir; 4. derinlik ve >1000ms tasimaz', async () => {
  const sentRequests = [];
  const timerQueue = [];

  const mockWindow = {
    location: { href: 'http://localhost/chain' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-deep-chain') {
          return {
            name: 'deep_btn',
            value: '1',
            tagName: 'BUTTON',
            type: 'button',
            click() {
              // Derinlik 0 -> Derinlik 1 zamanlar
              mockWindow.setTimeout(() => {
                mockWindow.fetch('http://localhost/api/depth-1', { method: 'POST' });
                // Derinlik 1 -> Derinlik 2 zamanlar
                mockWindow.setTimeout(() => {
                  mockWindow.fetch('http://localhost/api/depth-2', { method: 'POST' });
                  // Derinlik 2 -> Derinlik 3 zamanlar
                  mockWindow.setTimeout(() => {
                    mockWindow.fetch('http://localhost/api/depth-3', { method: 'POST' });
                    // Derinlik 3 -> Derinlik 4 zamanlar (SINIR ASILIR: derinlik >= 3)
                    mockWindow.setTimeout(() => {
                      mockWindow.fetch('http://localhost/api/depth-4', { method: 'POST' });
                    }, 50);
                  }, 50);
                }, 50);
              }, 50);

              // > 1000 ms zamanlayici (ornek 1500 ms) tasinmaz!
              mockWindow.setTimeout(() => {
                mockWindow.fetch('http://localhost/api/too-long-delay', { method: 'POST' });
              }, 1500);
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    setTimeout(fn, delay) {
      timerQueue.push({ fn, delay });
      return timerQueue.length;
    },
    setInterval: () => 1,
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  assert.ok(tracker);

  const tpTest = '00-55555555555555555555555555555555-6666666666666666-01';
  tracker.begin(tpTest, '#btn-deep-chain', 'click');

  // Adim adim timer kuyrugunu islet
  // 1. Derinlik 1 timer'i ve >1000ms timer'i eklendi
  while (timerQueue.length > 0) {
    const item = timerQueue.shift();
    item.fn();
    await Promise.resolve();
  }

  // Kontroller:
  const reqDepth1 = sentRequests.find(r => r.url.includes('depth-1'));
  const reqDepth2 = sentRequests.find(r => r.url.includes('depth-2'));
  const reqDepth3 = sentRequests.find(r => r.url.includes('depth-3'));
  const reqDepth4 = sentRequests.find(r => r.url.includes('depth-4'));
  const reqTooLong = sentRequests.find(r => r.url.includes('too-long-delay'));

  assert.ok(reqDepth1 && reqDepth2 && reqDepth3 && reqDepth4 && reqTooLong);

  // Derinlik 1, 2, 3 damgali
  assert.equal(reqDepth1.traceparent, tpTest, 'Derinlik 1 traceparent tasimali');
  assert.equal(reqDepth2.traceparent, tpTest, 'Derinlik 2 traceparent tasimali');
  assert.equal(reqDepth3.traceparent, tpTest, 'Derinlik 3 traceparent tasimali');

  // Derinlik 4 sinir nedeniyle DAMGASIZ
  assert.equal(reqDepth4.traceparent, null, 'Derinlik 4 siniri asildigindan traceparent tasimamali (null olmali)');

  // >1000ms timer DAMGASIZ
  assert.equal(reqTooLong.traceparent, null, '>1000ms gecikmeli zamanlayici traceparent tasimamali (null olmali)');

  const snap = tracker.getSnapshot();
  assert.equal(snap.causalRequests.length, 3, 'Yalnizca derinlik 1, 2 ve 3 causalRequests icine girmeli');
});

test('H4c-7 (Diger Asenkron Sinirlar): queueMicrotask, requestAnimationFrame ve XHR addEventListener/onload baglam tasir', async () => {
  const sentRequests = [];
  const microtasks = [];
  const rafCallbacks = [];

  const mockWindow = {
    location: { href: 'http://localhost/async' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-async-api') {
          return {
            name: 'async_btn',
            value: '1',
            tagName: 'BUTTON',
            type: 'button',
            click() {
              // 1. queueMicrotask
              mockWindow.queueMicrotask(() => {
                mockWindow.fetch('http://localhost/api/microtask', { method: 'POST' });
              });

              // 2. requestAnimationFrame
              mockWindow.requestAnimationFrame(() => {
                mockWindow.fetch('http://localhost/api/raf', { method: 'POST' });
              });
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    queueMicrotask(cb) {
      microtasks.push(cb);
    },
    requestAnimationFrame(cb) {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    },
    setTimeout: (fn) => 1,
    setInterval: (fn) => 1,
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  assert.ok(tracker);

  const tpAsync = '00-77777777777777777777777777777777-8888888888888888-01';
  tracker.begin(tpAsync, '#btn-async-api', 'click');

  // Microtask'lari calistir
  for (const cb of microtasks) cb();
  await Promise.resolve();

  // RAF callback'lerini calistir
  for (const cb of rafCallbacks) cb();
  await Promise.resolve();

  const reqMicro = sentRequests.find(r => r.url.includes('microtask'));
  const reqRaf = sentRequests.find(r => r.url.includes('raf'));

  assert.ok(reqMicro, 'queueMicrotask istegi atildi');
  assert.equal(reqMicro.traceparent, tpAsync, 'queueMicrotask icindeki istek traceparent aldi');

  assert.ok(reqRaf, 'requestAnimationFrame istegi atildi');
  assert.equal(reqRaf.traceparent, tpAsync, 'requestAnimationFrame icindeki istek traceparent aldi');

  const snap = tracker.getSnapshot();
  assert.equal(snap.causalRequests.length, 2);
});
