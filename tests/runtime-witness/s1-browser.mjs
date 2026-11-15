// Offline fixture browser driver. Adapted from the spike, with owned-process cleanup.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
const pause = ms => new Promise(r => setTimeout(r, ms));
const hex = n => randomBytes(n).toString('hex');
async function port() {
  const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const n = s.address().port; await new Promise(r => s.close(r)); return n;
}
function launch(command, args, cwd) {
  return spawn(command, args, { cwd, windowsHide: true, stdio: 'ignore' });
}
async function stop(p) {
  if (!p.pid || p.exitCode !== null || p.signalCode !== null) return;
  execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await new Promise(r => p.exitCode !== null || p.signalCode !== null ? r() : p.once('exit', r));
}
class Cdp {
  constructor(ws) {
    this.ws = ws; this.next = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.id) { const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id); clearTimeout(p.timer);
        m.error ? p.reject(new Error('CDP_COMMAND_FAILED')) : p.resolve(m.result); }
      else for (const fn of this.handlers.get(m.method) ?? []) fn(m.params);
    });
  }
  on(name, fn) { this.handlers.set(name, [...(this.handlers.get(name) ?? []), fn]); }
  send(method, params = {}) { return new Promise((resolve, reject) => {
    const id = ++this.next, timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP_TIMEOUT')); }, 20000);
    this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params }));
  }); }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('BROWSER_EVALUATION_FAILED'); return r.result.value;
  }
}
export async function createBrowser(origin, work) {
  const dp = await port();
  const p = launch(process.env.TRACE_RW_CHROME ?? join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-default-apps', '--disable-client-side-phishing-detection',
    '--disable-domain-reliability', '--metrics-recording-only', '--disable-features=OptimizationHints,MediaRouter',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    `--remote-debugging-port=${dp}`, `--user-data-dir=${join(work, 'browser-' + hex(5))}`, 'about:blank'], work);
  try {
  let targets;
  for (let i = 0; i < 100; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${dp}/json/list`)).json(); if (targets.some(t => t.type === 'page')) break; }
    catch { } await pause(100);
  }
  if (!targets) throw new Error('BROWSER_START_FAILED');
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', () => j(new Error('BROWSER_SOCKET_FAILED')), { once: true }); });
  const c = new Cdp(ws); let currentRoot = null, outstanding = 0, load = 0, errors = 0;
  c.on('Page.loadEventFired', () => load++);
  c.on('Page.javascriptDialogOpening', () => { c.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => errors++); });
  c.on('Fetch.requestPaused', e => {
    outstanding++;
    const allowed = e.request.url.startsWith(origin + '/');
    const params = allowed ? { requestId: e.requestId, headers: [
      ...Object.entries(e.request.headers).filter(([k]) => k.toLowerCase() !== 'traceparent').map(([name, value]) => ({ name, value })),
      ...(currentRoot ? [{ name: 'traceparent', value: header(currentRoot) }] : []) ] } : { requestId: e.requestId, errorReason: 'BlockedByClient' };
    c.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', params).catch(() => errors++).finally(() => outstanding--);
  });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  async function settle(previousLoad = null) {
    if (previousLoad !== null) {
      for (let i = 0; i < 150 && load === previousLoad; i++) await pause(50);
      if (load === previousLoad) throw new Error('BROWSER_NAVIGATION_TIMEOUT');
    }
    await pause(130);
    if (outstanding || errors) throw new Error('BROWSER_INTERCEPT_INCOMPLETE');
  }
  async function navigate(path, r) { currentRoot = r; const previous = load; await c.send('Page.navigate', { url: origin + path }); await settle(previous); }
  async function click(selector) {
    const rect = await c.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height};})()`);
    if (!rect || rect.width <= 0 || rect.height <= 0) throw new Error('TARGET_NOT_VISIBLE');
    const mouse = { x: rect.x, y: rect.y, button: 'left', clickCount: 1 };
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse });
  }
  async function key(key, code, virtualKey) {
    const params = { key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey,
      ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) };
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  }
  return { c, click, key, navigate, settle, setRoot: r => currentRoot = r, load: () => load, close: async () => { ws.close(); await stop(p); } };
  } catch { await stop(p); throw Error('BROWSER_START_FAILED'); }
}
