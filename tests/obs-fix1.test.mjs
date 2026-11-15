import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkPortAvailable, killAllTrackedChildren, runTraceGozlem } from '../packages/cli/src/trace-map/observe-launcher.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const LAUNCHER_URL = pathToFileURL(join(REPO_ROOT, 'packages/cli/src/trace-map/observe-launcher.js')).href;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function writeFakeApp(dir) {
  const script = join(dir, 'fake-app.mjs');
  writeFileSync(script, [
    "import http from 'node:http';",
    'const port = Number(process.argv[2]);',
    "http.createServer((q, s) => s.end('ok')).listen(port, '127.0.0.1');"
  ].join('\n') + '\n');
  return script;
}

// ---------------------------------------------------------------------------------------------
// OBS-FIX1 bulgu 1: Ctrl+C / SIGTERM sonrasi ham URL+SQL iceren span dosyalari diskte KALMAZ
// (CLI yolu: onSignalExit verilmez -> process.exit(130) senkron; temizlik ondan ONCE yapilmali)
// ---------------------------------------------------------------------------------------------
async function runCliSession({ keepSpans, appPort, otlpPort, signal }) {
  const dir = mkdtempSync(join(tmpdir(), 'obs-fix1-sig-'));
  const outDir = join(dir, 'out');
  const readyFile = join(outDir, 'runner-ready');
  const runner = join(dir, 'cli-runner.mjs');
  writeFileSync(runner, [
    `import { runTraceGozlem } from ${JSON.stringify(LAUNCHER_URL)};`,
    `process.stdin.on('data', d => { if (d.toString().trim() === 'EMIT') process.emit(${JSON.stringify(signal)}); });`,
    'await runTraceGozlem({',
    `  packageRoot: ${JSON.stringify(REPO_ROOT)},`,
    `  targets: [{ type: 'exe', path: process.execPath, serviceName: 'FakeApp', urls: 'http://127.0.0.1:${appPort}', args: [${JSON.stringify(writeFakeApp(dir))}, '${appPort}'], noUrlsArg: true, env: {} }],`,
    `  otlpPort: ${otlpPort}, otlpGrpcPort: ${otlpPort - 1},`,
    `  outDir: ${JSON.stringify(outDir)}, noBrowser: true, hold: true, readyFile: ${JSON.stringify(readyFile)},`,
    `  deleteSpansOnExit: ${keepSpans ? 'false' : 'true'},`,
    '  installSignalHandlers: true',
    '});'
  ].join('\n') + '\n');
  const proc = spawn(process.execPath, [runner], { stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });
  try {
    for (let i = 0; i < 300 && !existsSync(readyFile); i++) await sleep(100);
    assert.ok(existsSync(readyFile), `oturum hazir olmadi: ${log}`);
    const spans = join(outDir, 'otel-spans.jsonl');
    const clicked = join(outDir, 'otel-clicked-spans.jsonl');
    writeFileSync(spans, '{"attributes":{"url.full":"http://x/?tc=1","db.statement":"SELECT 1"}}\n');
    writeFileSync(clicked, '{"attributes":{"db.statement":"SELECT 2"}}\n');
    const exit = new Promise(res => proc.once('exit', code => res(code)));
    proc.stdin.write('EMIT\n');
    const code = await exit;
    await sleep(600);
    return {
      code,
      spans: existsSync(spans),
      clicked: existsSync(clicked),
      config: existsSync(join(outDir, 'otelcol-h3.yaml')),
      appPortFree: (await checkPortAvailable(appPort)).ok,
      otlpPortFree: (await checkPortAvailable(otlpPort)).ok
    };
  } finally {
    try { proc.kill('SIGKILL'); } catch {}
    killAllTrackedChildren();
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [signal, appPort, otlpPort] of [['SIGINT', 15981, 14931], ['SIGTERM', 15983, 14933]]) {
  test(`OBS-FIX1-1 [bulgu1/d]: ${signal} (CLI yolu, --keep-spans yok) -> cikis 130, span dosyalari SILINIR, cocuk surecler kapanir`, { timeout: 120000 }, async () => {
    const r = await runCliSession({ keepSpans: false, appPort, otlpPort, signal });
    assert.equal(r.code, 130);
    assert.equal(r.spans, false, 'otel-spans.jsonl silinmeli');
    assert.equal(r.clicked, false, 'otel-clicked-spans.jsonl silinmeli');
    assert.equal(r.config, false);
    assert.equal(r.appPortFree, true);
    assert.equal(r.otlpPortFree, true);
  });
}

test('OBS-FIX1-2 [bulgu1/c]: --keep-spans ile SIGINT -> cikis 130, span dosyalari KALIR', { timeout: 120000 }, async () => {
  const r = await runCliSession({ keepSpans: true, appPort: 15985, otlpPort: 14935, signal: 'SIGINT' });
  assert.equal(r.code, 130);
  assert.equal(r.spans, true, '--keep-spans: span dosyasi kalmali');
  assert.equal(r.clicked, true);
  assert.equal(r.appPortFree, true);
  assert.equal(r.otlpPortFree, true);
});

// ---------------------------------------------------------------------------------------------
// OBS-FIX1 bulgu 2: panel her zaman EN BUYUK seq'li tiklamayi gosterir, gecmis seq sirasinda
// ---------------------------------------------------------------------------------------------
async function runOutOfOrderSession(order, appPort, otlpPort) {
  const dir = mkdtempSync(join(tmpdir(), 'obs-fix1-seq-'));
  try {
    const script = writeFakeApp(dir);
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'Views', 'Home'), { recursive: true });
    writeFileSync(join(repo, 'Views', 'Home', 'Index.cshtml'), '<button id="baska-dugme" type="button">x</button>\n');
    const fakeBrowser = join(dir, 'fake-browser.mjs');
    // Tiklama kayitlari TAMAMLANMA sirasiyla yazilir (order dizisi); her biri islenene kadar sonrakini yazmaz
    writeFileSync(fakeBrowser, [
      "import { appendFileSync, existsSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      'const live = process.argv[process.argv.length - 1];',
      "writeFileSync(join(live, 'ready'), '1');",
      `for (const n of ${JSON.stringify(order)}) {`,
      '  const ts = Date.now() * 1000000;',
      "  appendFileSync(join(live, 'clicks.jsonl'), JSON.stringify({ seq: n, pageUrl: 'http://127.0.0.1:1/', selector: '#oper-tiklama-' + n, interaction: 'click', clickTimestampUnixNano: ts, completedAtUnixNano: ts, networkCandidates: [], note: 'bu tıklama sunucuya istek göndermedi' }) + String.fromCharCode(10));",
      '  for (let i = 0; i < 300; i++) {',
      "    if (existsSync(join(live, '..', 'hybrid-output', 'click-' + n, 'TRACE-MAP-OZET.txt'))) break;",
      '    await new Promise(r => setTimeout(r, 100));',
      '  }',
      '  await new Promise(r => setTimeout(r, 500));',
      '}',
      'process.exit(0);'
    ].join('\n') + '\n');
    await runTraceGozlem({
      packageRoot: REPO_ROOT,
      targets: [{ type: 'exe', path: process.execPath, serviceName: 'FakeApp', urls: `http://127.0.0.1:${appPort}`, args: [script, String(appPort)], noUrlsArg: true, env: {} }],
      repo,
      otlpPort,
      otlpGrpcPort: otlpPort - 1,
      outDir: join(dir, 'out'),
      browserCommand: { exe: process.execPath, args: [fakeBrowser] }
    });
    return JSON.parse(readFileSync(join(dir, 'out', 'live', 'panel-view.json'), 'utf8'));
  } finally {
    killAllTrackedChildren();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('OBS-FIX1-3 [bulgu2/a]: yavas tiklama 1 sonradan tamamlanir (kayit 2, sonra 1) -> panel=2, gecmis [2,1]', { timeout: 180000 }, async () => {
  const panel = await runOutOfOrderSession([2, 1], 15987, 14937);
  assert.equal(panel.currentSeq, 2, 'panel en buyuk seq');
  assert.match(panel.metaTag, /#oper-tiklama-2/);
  assert.deepEqual(panel.clickHistory.map(h => h.seq), [2, 1]);
  assert.equal(panel.clickHistory[0].isCurrent, true);
  assert.equal(panel.clickHistory[1].isCurrent, false);
  assert.notEqual(panel.clickHistory[1].status, 'BEKLIYOR', 'eski tiklamanin gecmis satiri tamamlanmis durumda guncellenmeli');
});

test('OBS-FIX1-4 [bulgu2/b]: 3 tiklama ters tamamlanma (3,1,2) -> panel=3, gecmis [3,2,1]', { timeout: 240000 }, async () => {
  const panel = await runOutOfOrderSession([3, 1, 2], 15989, 14939);
  assert.equal(panel.currentSeq, 3);
  assert.match(panel.metaTag, /#oper-tiklama-3/);
  assert.deepEqual(panel.clickHistory.map(h => h.seq), [3, 2, 1]);
  assert.deepEqual(panel.clickHistory.map(h => h.isCurrent), [true, false, false]);
  assert.ok(panel.clickHistory.every(h => h.status !== 'BEKLIYOR'));
});

// ---------------------------------------------------------------------------------------------
// OBS-FIX1 bulgu 3: betikli begin() onay kutusunda el.click() -> tarayicinin urettigi 'change' (isTrusted=true)
// gercek-kullanici yoluna girip betikli eylemin traceparent'ini eziyordu (AJAX istegi damgasiz -> 0 tablo)
// ---------------------------------------------------------------------------------------------
function loadTrackerScript() {
  const cs = readFileSync(join(REPO_ROOT, 'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs'), 'utf8');
  const m = /CausalTrackerScript = """\r?\n([\s\S]*?)\r?\n\s*""";/.exec(cs);
  assert.ok(m, 'CausalTrackerScript bulunamadi');
  return m[1];
}

async function runCheckboxScenario(mode) {
  const listeners = new Map();
  const add = (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); };
  const fire = (type, target, isTrusted) => {
    const e = { type, target, isTrusted, preventDefault() {}, stopImmediatePropagation() {} };
    for (const fn of [...(listeners.get(type) || [])]) fn(e);
  };
  const sent = [];
  const posted = [];
  const cb = {
    tagName: 'INPUT', type: 'checkbox', name: 'SelectCartItem1', value: 'on', form: null, checked: true,
    getAttribute(n) { return n === 'name' ? this.name : n === 'value' ? this.value : n === 'class' ? 'form-check-input' : null; },
    hasAttribute() { return false; },
    closest() { return this; },
    click() { fire('click', this, false); this.checked = !this.checked; fire('change', this, true); }
  };
  const win = {
    setTimeout, clearTimeout, setInterval, clearInterval, Headers, URLSearchParams,
    addEventListener: add,
    fetch: async (url, init) => { sent.push({ url, traceparent: init?.headers?.get('traceparent') ?? null }); return {}; },
    chrome: { webview: { addEventListener() {}, postMessage: m => posted.push(JSON.parse(m)) } }
  };
  const doc = { addEventListener: add, querySelector: () => cb };
  const sandbox = { window: win, document: doc, location: { href: 'http://127.0.0.1/cart' }, crypto: globalThis.crypto, Headers, Request, URLSearchParams, setTimeout };
  sandbox.globalThis = sandbox;
  (await import('node:vm')).runInNewContext(loadTrackerScript(), sandbox);
  // sayfanin kendi 'change' isleyicisi AJAX atar (Smartstore: onay kutusu -> /shoppingcart/updatecartitem)
  add('change', () => { win.fetch('/shoppingcart/updatecartitem', { method: 'POST' }); });
  const tp = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
  if (mode === 'scripted') {
    win.__traceObserve.begin(tp, 'input.select-cart-item-checkbox', 'click');
  } else {
    fire('click', cb, true);
    fire('change', cb, true);
  }
  await sleep(20);
  return { sent, posted, tp };
}

test('OBS-FIX1-5 [bulgu3]: betikli onay kutusu tiklamasinda AJAX istegi begin() traceparent\'ini tasir, gercek-kullanici eylemi acilmaz', async () => {
  const { sent, posted, tp } = await runCheckboxScenario('scripted');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].traceparent, tp);
  assert.equal(posted.length, 0);
});

test('OBS-FIX1-6 [bulgu3/negatif]: gercek kullanici onay kutusu tiklamasi hala userAction olarak kaydedilir', async () => {
  const { posted } = await runCheckboxScenario('real');
  assert.ok(posted.some(p => p.kind === 'userAction' && p.interaction === 'click'));
});
