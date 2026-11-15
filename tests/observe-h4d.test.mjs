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

test('H4d-1 (Sabit-Yok & Global state.activeTp Yok): observe-chain.js ve ObserveH1Mode.cs icinde state.activeTp ve proje sabiti YOK (grep 0)', () => {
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

test('H4d-2 [K-1 Observer Baglam Tasimaz & Cross-Click]: MutationObserver, ResizeObserver ve IntersectionObserver baglam tasimaz; Click 2 tetiklemesi Click 1 e baglanmaz', async () => {
  const sentRequests = [];
  let moCallback = null;
  let roCallback = null;
  let ioCallback = null;

  class MockMutationObserver {
    constructor(cb) {
      moCallback = cb;
    }
    observe() {}
  }
  class MockResizeObserver {
    constructor(cb) {
      roCallback = cb;
    }
    observe() {}
  }
  class MockIntersectionObserver {
    constructor(cb) {
      ioCallback = cb;
    }
    observe() {}
  }

  const mockWindow = {
    location: { href: 'http://localhost/observers' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-init-observers') {
          return {
            tagName: 'BUTTON',
            click() {
              // Click 1 sirasinda observer'lar kurulur
              new mockWindow.MutationObserver(() => {
                mockWindow.fetch('http://localhost/api/mutation-event', { method: 'POST' });
              }).observe();

              new mockWindow.ResizeObserver(() => {
                mockWindow.fetch('http://localhost/api/resize-event', { method: 'POST' });
              }).observe();

              new mockWindow.IntersectionObserver(() => {
                mockWindow.fetch('http://localhost/api/intersection-event', { method: 'POST' });
              }).observe();
            }
          };
        }
        if (sel === '#btn-trigger-mutation') {
          return {
            tagName: 'BUTTON',
            click() {
              // Click 2 DOM'u degistirir ve observer'lari tetikler
              if (moCallback) moCallback([{ type: 'childList' }]);
              if (roCallback) roCallback([{ contentRect: {} }]);
              if (ioCallback) ioCallback([{ isIntersecting: true }]);
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    IntersectionObserver: MockIntersectionObserver,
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

  // 1. Click 1 observer'lari kurar
  tracker.begin(tpClick1, '#btn-init-observers', 'click');
  await Promise.resolve();

  // 2. Click 2 (100ms sonra) DOM'u mutasyona ugratip observer callback'lerini tetikler
  tracker.begin(tpClick2, '#btn-trigger-mutation', 'click');
  await Promise.resolve();

  // İstekler gonderildi mi?
  assert.equal(sentRequests.length, 3, 'Mutation, Resize ve Intersection istekleri calismis olmali');

  for (const req of sentRequests) {
    // [K-1]: Observer wrapper'lari BAGLAM TASIMAZ!
    assert.equal(req.traceparent, null, `Observer istegi damgasiz (traceparent: null) olmali: ${req.url}`);
    assert.notEqual(req.traceparent, tpClick1, 'Observer istegi ASLA Click 1 traceparent ini tasimamali');
    assert.notEqual(req.traceparent, tpClick2, 'Observer istegi Click 2 traceparent ini dogrudan almamali');
  }

  // Cross-click kontrolu: Click 1 snapshot'inda observer istekleri YOK
  const snap1 = tracker.getSnapshot(tpClick1);
  assert.equal(snap1.causalRequests.length, 0, 'Click 1 snapshot bos kalmali, observer istekleri Click 1 e baglanmamali');

  // Click 1 ve Click 2 birbirine cok yakin (<2000ms eszamanli) oldugu icin belirsizlikten dolayi Click 2'ye de baglanmaz
  const snap2 = tracker.getSnapshot(tpClick2);
  assert.equal(snap2.causalRequests.length, 0, 'Eszamanli iki tiklama oldugu icin damgasiz istek Click 2 ye de baglanmaz');
});

test('H4d-3 [K-2 async/await Tek Aktif Tiklama Zamani Pencerisi]: Tek tiklama sonrasi await ile geciken istek OBSERVED_TIME_WINDOW kanitiyla baglanir', async () => {
  const sentRequests = [];
  const timerCallbacks = [];

  const mockWindow = {
    location: { href: 'http://localhost/checkout' },
    document: {
      querySelector: (sel) => {
        if (sel === '#btn-await-checkout') {
          return {
            tagName: 'BUTTON',
            async click() {
              // Native async/await ile 50ms bekleme: context artik null
              await new Promise((resolve) => {
                timerCallbacks.push(resolve);
              });
              mockWindow.fetch('http://localhost/api/order/complete', { method: 'POST' });
            }
          };
        }
        return null;
      },
      addEventListener: () => {}
    },
    setTimeout: (fn) => {
      timerCallbacks.push(fn);
      return timerCallbacks.length;
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  const tpClick = '00-cccccccccccccccccccccccccccccccc-3333333333333333-01';

  tracker.begin(tpClick, '#btn-await-checkout', 'click');
  await Promise.resolve();

  // Await microtask'i calissin
  for (const cb of timerCallbacks) cb();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].url, 'http://localhost/api/order/complete');
  assert.equal(sentRequests[0].traceparent, null, 'Await sonrasi istek damgasizdir (native await context tasimaz)');

  // Tek aktif tiklama kurali: Snapshot icinde OBSERVED_TIME_WINDOW ile baglanir
  const snap = tracker.getSnapshot(tpClick);
  assert.equal(snap.causalRequests.length, 1, 'Tek aktif tiklama penceresinde damgasiz istek yakalanmali');
  assert.equal(snap.causalRequests[0].url, 'http://localhost/api/order/complete');
  assert.equal(snap.causalRequests[0].traceparent, null);
  assert.equal(snap.causalRequests[0].evidenceType, 'OBSERVED_TIME_WINDOW');
  assert.equal(snap.causalRequests[0].note, 'zaman penceresiyle eşleşti');

  // Hibrit zincir olusturuldugunda HYBRID_TIME_WINDOW ve OBSERVED_TIME_WINDOW olmali
  const clickTimeNs = 1_000_000_000_000n;
  const spans = [
    {
      traceId: '99998888777766665555444433332222',
      spanId: '1234567812345678',
      kind: 'SERVER',
      httpMethod: 'POST',
      urlPath: '/api/order/complete',
      startTimeUnixNano: clickTimeNs + 100_000_000n, // 100ms sonra
      endTimeUnixNano: clickTimeNs + 200_000_000n
    }
  ];

  const candidate = {
    id: 'cand_order',
    selector: '#btn-await-checkout',
    interaction: 'click',
    page: '/checkout'
  };

  const hybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { chainConfidence: 0.9, links: [] },
    clickEvent: {
      selector: '#btn-await-checkout',
      interaction: 'click',
      clickTimestampUnixNano: clickTimeNs,
      networkCandidates: snap.causalRequests
    },
    spans
  });

  assert.equal(hybrid.observedBound, true, 'Tek tiklama zaman penceresi eslesmeli');
  assert.equal(hybrid.evidenceType, 'OBSERVED_TIME_WINDOW');
  assert.equal(hybrid.evidenceClass, 'HYBRID_TIME_WINDOW');
  assert.equal(hybrid.observationStatus, 'OBSERVED_TIME_WINDOW');
  assert.equal(hybrid.observedNote, 'zaman penceresiyle eşleşti');
  assert.equal(hybrid.traceId, '99998888777766665555444433332222');
});

test('H4d-4 [K-2 Iki Hizli Tiklama + await]: Belirsiz eszamanli tiklamalar (OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS) durumunda damgasiz istek baglanmaz', async () => {
  const sentRequests = [];
  const timerCallbacks = [];

  const mockWindow = {
    location: { href: 'http://localhost/buttons' },
    document: {
      querySelector: (sel) => {
        return {
          tagName: 'BUTTON',
          async click() {
            if (sel === '#btn-quick-2') {
              await new Promise(r => timerCallbacks.push(r));
              mockWindow.fetch('http://localhost/api/quick-action', { method: 'POST' });
            }
          }
        };
      },
      addEventListener: () => {}
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  const tpClick1 = '00-11111111111111111111111111111111-1111111111111111-01';
  const tpClick2 = '00-22222222222222222222222222222222-2222222222222222-01';

  // 1. Ilk tiklama (t = 0)
  tracker.begin(tpClick1, '#btn-quick-1', 'click');
  await Promise.resolve();

  // 2. Ikinci tiklama (t = 300ms sonra, <2000ms eszamanli pencere)
  tracker.begin(tpClick2, '#btn-quick-2', 'click');
  await Promise.resolve();

  // Await biter
  for (const cb of timerCallbacks) cb();
  await Promise.resolve();

  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].traceparent, null);

  // K-2 Kurali b: "Eger son 2000 ms icinde 2 veya daha fazla tiklama varsa, damgasiz istek HICBIRINE BAGLANMAZ"
  const snap1 = tracker.getSnapshot(tpClick1);
  const snap2 = tracker.getSnapshot(tpClick2);
  assert.equal(snap1.causalRequests.length, 0, 'Click 1 snapshot icine girmemeli');
  assert.equal(snap2.causalRequests.length, 0, 'Click 2 snapshot icine girmemeli');

  // correlateClickToRootSpan dogrudan cagirildiginda OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS uretir
  const clickTimeNs = 1_000_000_000_000n;
  const unstampedCandidate = {
    url: 'http://localhost/api/quick-action',
    method: 'POST',
    traceparent: null,
    initiatedByClick: true,
    requestTimestampUnixNano: clickTimeNs + 400_000_000n
  };
  const clickEvent2 = {
    selector: '#btn-quick-2',
    clickTimestampUnixNano: clickTimeNs + 300_000_000n,
    hasConcurrentClicks: true,
    networkCandidates: [unstampedCandidate]
  };
  const correlation = correlateClickToRootSpan(clickEvent2, [], { hasConcurrentClicks: true });
  assert.equal(correlation.bound, false, 'Eszamanli tiklamalarda esleme yapilmamali');
  assert.equal(correlation.reason, 'OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS', 'Reason OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS olmali');
  assert.equal(correlation.rootSpan, null);
});

test('H4d-5 [K-2 Periyodik / Arka Plan İstekleri Baglanmaz]: setInterval altindaki veya /poll url eslesmesi olan istekler zaman penceresine girmez', async () => {
  const sentRequests = [];
  let intervalCb = null;

  const mockWindow = {
    location: { href: 'http://localhost/polling' },
    document: {
      querySelector: (sel) => {
        return {
          tagName: 'BUTTON',
          click() {}
        };
      },
      addEventListener: () => {}
    },
    setInterval: (cb) => {
      intervalCb = cb;
      return 123;
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  const tpClick = '00-55555555555555555555555555555555-5555555555555555-01';

  tracker.begin(tpClick, '#btn-start-poll', 'click');
  await Promise.resolve();

  // 1. URL testi: /api/v1/poll adresi tiklamadan hemen sonra atilsa dahi periyodiktir
  mockWindow.fetch('http://localhost/api/v1/poll');
  mockWindow.fetch('http://localhost/heartbeat');
  mockWindow.fetch('http://localhost/signalr/negotiate');

  // 2. setInterval callback'i icinde atilan siradan url
  mockWindow.setInterval(() => {
    mockWindow.fetch('http://localhost/api/sync-data');
  }, 1000);
  if (intervalCb) intervalCb();

  const snap = tracker.getSnapshot(tpClick);
  assert.equal(snap.causalRequests.length, 0, 'Periyodik / arka plan istekleri asla tiklamaya baglanmamali');
});

test('H4d-6 [K-2 Damgali + Damgasiz Ayni Pencere]: Tiklama zaten damgali istek uretiyorsa, ardindan gelen damgasiz istek baglanmaz', async () => {
  const sentRequests = [];
  const timerCallbacks = [];

  const mockWindow = {
    location: { href: 'http://localhost/dual-flow' },
    document: {
      querySelector: (sel) => {
        return {
          tagName: 'BUTTON',
          async click() {
            // 1. Senkron adim: Henuz context aktif, istek damgalanir
            mockWindow.fetch('http://localhost/api/stamped-first', { method: 'POST' });

            // 2. Asenkron adim: Await sonrasi context null
            await new Promise(r => timerCallbacks.push(r));
            mockWindow.fetch('http://localhost/api/unstamped-second', { method: 'POST' });
          }
        };
      },
      addEventListener: () => {}
    },
    fetch(url, init) {
      const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
      sentRequests.push({ url, traceparent: tp });
      return Promise.resolve({ ok: true });
    }
  };

  const tracker = installCausalClickTracker(mockWindow);
  const tpClick = '00-66666666666666666666666666666666-6666666666666666-01';

  tracker.begin(tpClick, '#btn-dual', 'click');
  await Promise.resolve();

  for (const cb of timerCallbacks) cb();
  await Promise.resolve();

  assert.equal(sentRequests.length, 2);
  assert.equal(sentRequests[0].traceparent, tpClick, 'Ilk istek damgali gitmeli');
  assert.equal(sentRequests[1].traceparent, null, 'Ikinci istek damgasiz gitmeli');

  // K-2 Kurali d: "Ayni tiklama penceresinde damgali bir istek YOK: eger tiklama zaten en az bir damgali istek tetiklediyse... damgasiz baglanmaz"
  const snap = tracker.getSnapshot(tpClick);
  assert.equal(snap.causalRequests.length, 1, 'Yalnizca damgali istek baglanmali');
  assert.equal(snap.causalRequests[0].url, 'http://localhost/api/stamped-first');
  assert.equal(snap.causalRequests[0].traceparent, tpClick);
  assert.equal(snap.causalRequests[0].evidenceType, 'OBSERVED');
});

test('H4d-7 [K-2 Pre-Init Observer]: Sayfa acilisinda kurulan observer tek tiklamada OBSERVED_TIME_WINDOW ile baglanir, cift tiklamada baglanmaz', async () => {
  let moCallback = null;

  class MockMutationObserver {
    constructor(cb) {
      moCallback = cb;
    }
    observe() {}
  }

  // Senaryo A: Tek tiklama
  {
    const sentRequests = [];
    const mockWindow = {
      location: { href: 'http://localhost/init-obs' },
      document: {
        querySelector: (sel) => ({
          tagName: 'BUTTON',
          click() {
            // DOM mutasyonunu microtask ile tetikler
            queueMicrotask(() => {
              if (moCallback) moCallback([{ type: 'childList' }]);
            });
          }
        }),
        addEventListener: () => {}
      },
      MutationObserver: MockMutationObserver,
      fetch(url, init) {
        const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
        sentRequests.push({ url, traceparent: tp });
        return Promise.resolve({ ok: true });
      }
    };

    const tracker = installCausalClickTracker(mockWindow);

    // Pre-init observer: sayfa yuklenirken (herhangi bir tiklama yokken) kurulur
    new mockWindow.MutationObserver(() => {
      mockWindow.fetch('http://localhost/api/dom-changed-fetch');
    }).observe();

    const tpClick = '00-77777777777777777777777777777777-7777777777777777-01';
    tracker.begin(tpClick, '#btn-mutate', 'click');
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(sentRequests.length, 1);
    assert.equal(sentRequests[0].traceparent, null, 'Pre-init observer cagrisi damgasizdir');

    const snap = tracker.getSnapshot(tpClick);
    assert.equal(snap.causalRequests.length, 1, 'Tek aktif tiklama penceresinde pre-init observer baglanmali');
    assert.equal(snap.causalRequests[0].url, 'http://localhost/api/dom-changed-fetch');
    assert.equal(snap.causalRequests[0].evidenceType, 'OBSERVED_TIME_WINDOW');
    assert.equal(snap.causalRequests[0].note, 'zaman penceresiyle eşleşti');
  }

  // Senaryo B: Cift tiklama (eszamanli)
  {
    const sentRequests = [];
    const mockWindow = {
      location: { href: 'http://localhost/init-obs-concurrent' },
      document: {
        querySelector: (sel) => ({
          tagName: 'BUTTON',
          click() {
            if (sel === '#btn-mutate-2') {
              queueMicrotask(() => {
                if (moCallback) moCallback([{ type: 'childList' }]);
              });
            }
          }
        }),
        addEventListener: () => {}
      },
      MutationObserver: MockMutationObserver,
      fetch(url, init) {
        const tp = init?.headers?.get ? init.headers.get('traceparent') : init?.headers?.traceparent || null;
        sentRequests.push({ url, traceparent: tp });
        return Promise.resolve({ ok: true });
      }
    };

    const tracker = installCausalClickTracker(mockWindow);

    new mockWindow.MutationObserver(() => {
      mockWindow.fetch('http://localhost/api/dom-changed-concurrent');
    }).observe();

    const tp1 = '00-88888888888888888888888888888888-8888888888888888-01';
    const tp2 = '00-99999999999999999999999999999999-9999999999999999-01';

    tracker.begin(tp1, '#btn-mutate-1', 'click');
    await Promise.resolve();

    tracker.begin(tp2, '#btn-mutate-2', 'click');
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(sentRequests.length, 1);
    assert.equal(sentRequests[0].traceparent, null);

    const snap1 = tracker.getSnapshot(tp1);
    const snap2 = tracker.getSnapshot(tp2);
    assert.equal(snap1.causalRequests.length, 0, 'Cift tiklamada belirsizlik nedeniyle Click 1 e baglanmaz');
    assert.equal(snap2.causalRequests.length, 0, 'Cift tiklamada belirsizlik nedeniyle Click 2 ye baglanmaz');
  }
});

test('H4d-8 [Regresyon - Document Navigasyon / Form Submit Damgali Istek]: Form submit ve link navigasyon istekleri damgali (Traceparent dolu) kaydedilir ve OBSERVED_W3C_TRACEPARENT_BOUND ile eslesir', () => {
  const tpClick = '00-feedfacefeedfacefeedfacefeedface-1234567887654321-01';
  const clickTimeNs = 1_700_000_000_000_000_000n;

  // Gercek browser-network-events.json form submit yapisi (Document initiatorType)
  const documentCandidate = {
    method: 'POST',
    url: 'http://localhost/Basket',
    requestTimestampUnixNano: clickTimeNs + 10_000_000n,
    traceparent: tpClick,
    initiatedByClick: true,
    initiatorType: 'document',
    clickedElement: { name: '', value: '[ ADD TO BASKET ]' },
    formFields: ['[ ADD TO BASKET ]', 'id', 'name', 'price']
  };

  const spans = [
    {
      traceId: 'feedfacefeedfacefeedfacefeedface',
      spanId: '1234567887654321',
      kind: 'SERVER',
      httpMethod: 'POST',
      urlPath: '/Basket',
      startTimeUnixNano: clickTimeNs + 12_000_000n,
      endTimeUnixNano: clickTimeNs + 45_000_000n
    }
  ];

  const clickEvent = {
    id: 'add-to-basket',
    selector: 'input.esh-catalog-button',
    interaction: 'click',
    clickTimestampUnixNano: clickTimeNs,
    method: 'POST',
    url: 'http://localhost/Basket',
    traceparent: tpClick,
    networkCandidates: [documentCandidate]
  };

  const correlation = correlateClickToRootSpan(clickEvent, spans);
  assert.equal(correlation.bound, true, 'Document form submit istegi basariyla baglanmali');
  assert.equal(correlation.reason, 'OBSERVED_W3C_TRACEPARENT_BOUND');
  assert.equal(correlation.evidenceType, 'OBSERVED');
  assert.equal(correlation.rootSpan.spanId, '1234567887654321');
  assert.equal(correlation.requestInfo.traceparent, tpClick);

  const hybrid = buildHybridChainForCandidate({
    candidate: { id: 'cand_doc', selector: 'input.esh-catalog-button', interaction: 'click', source: { file: 'Pages/Shared/_product.cshtml', line: 5 } },
    staticResult: { chainConfidence: 0.9, links: [] },
    clickEvent,
    spans
  });

  assert.equal(hybrid.observedBound, true);
  assert.equal(hybrid.evidenceType, 'OBSERVED');
  assert.equal(hybrid.evidenceClass, 'HYBRID_OBSERVED');
  assert.equal(hybrid.observationStatus, 'OBSERVED_COMPLETE');
});

test('H4d-9 [Regresyon - Statik Varlik Gurultusu Altinda Damgasiz Zaman Penceresi]: Sayfa yuklenirken gelen favicon/css/resim span leri damgasiz tiklamayi eszamanli belirsiz saymaz', () => {
  const clickTimeNs = 1_700_000_000_000_000_000n;

  const unstampedCandidate = {
    method: 'POST',
    url: 'http://localhost/api/comment',
    requestTimestampUnixNano: clickTimeNs + 20_000_000n,
    traceparent: null,
    initiatedByClick: true,
    initiatorType: 'fetch'
  };

  const spans = [
    // Asil API server spani
    {
      traceId: '11112222333344445555666677778888',
      spanId: 'aaaa1111bbbb2222',
      kind: 'SERVER',
      httpMethod: 'POST',
      urlPath: '/api/comment',
      startTimeUnixNano: clickTimeNs + 25_000_000n,
      endTimeUnixNano: clickTimeNs + 50_000_000n
    },
    // Sayfada ayni pencerede yuklenen statik varlik server span leri (gurultu)
    {
      traceId: '99990000111122223333444455556666',
      spanId: 'cccc3333dddd4444',
      kind: 'SERVER',
      httpMethod: 'GET',
      urlPath: '/favicon.ico',
      startTimeUnixNano: clickTimeNs + 30_000_000n,
      endTimeUnixNano: clickTimeNs + 35_000_000n
    },
    {
      traceId: '88880000111122223333444455556666',
      spanId: 'eeee5555ffff6666',
      kind: 'SERVER',
      httpMethod: 'GET',
      urlPath: '/images/banner.png',
      startTimeUnixNano: clickTimeNs + 40_000_000n,
      endTimeUnixNano: clickTimeNs + 48_000_000n
    }
  ];

  const clickEvent = {
    id: 'post-comment',
    selector: '#btn-post-comment',
    interaction: 'click',
    clickTimestampUnixNano: clickTimeNs,
    method: 'POST',
    url: 'http://localhost/api/comment',
    traceparent: null,
    networkCandidates: [unstampedCandidate]
  };

  const correlation = correlateClickToRootSpan(clickEvent, spans);
  assert.equal(correlation.bound, true, 'Statik varliklar arasinda tek asil server spani ile zaman penceresi eslesmeli');
  assert.equal(correlation.reason, 'OBSERVED_TIME_WINDOW');
  assert.equal(correlation.evidenceType, 'OBSERVED_TIME_WINDOW');
  assert.equal(correlation.rootSpan.spanId, 'aaaa1111bbbb2222');
});
