// Production closure in a deterministic DOM model. These are structural tests;
// trusted native dispatch and V8 breakpoint delivery remain in the queued gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createHmac, webcrypto } from 'node:crypto';
const source = readFileSync(new URL('../../../pilot/browser/src/TraceBrowser/Trace/event-registry.js', import.meta.url), 'utf8');
const cap = 'c'.repeat(64), armId = 'trace-arm-' + 'a'.repeat(32), key = 'b'.repeat(64);
const mac = text => createHmac('sha256', Buffer.from(cap, 'hex')).update(text).digest('hex');

function fixture() {
  let currentEvent = null, context;
  class E {
    constructor(type, target, trusted = true) { this.t = type; this.node = target; this.trust = trusted; this.current = null; this.phase = 0; }
    get type() { return this.t; } get isTrusted() { return this.trust; }
    get target() { return this.node; } get currentTarget() { return this.current; } get eventPhase() { return this.phase; }
    composedPath() { return [this.node, document, context]; }
  }
  class Target {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, fn, options) { const a = this.listeners.get(type) ?? []; if (!a.some(x => x.fn === fn)) a.push({ fn, capture: options === true || options?.capture === true }); this.listeners.set(type, a); }
    removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(x => x.fn !== fn)); }
    dispatchEvent(event) { event.current = this; event.phase = 2; for (const { fn } of [...(this.listeners.get(event.type) ?? [])]) fn.call(this, event); return true; }
  }
  class Node extends Target { get ownerDocument() { return document; } getRootNode() { return document; } }
  class Element extends Node {
    constructor() { super(); this.attrs = { onclick: "location.href='/target'" }; this.handler = null; }
    get localName() { return 'button'; } get namespaceURI() { return 'http://www.w3.org/1999/xhtml'; }
    getAttribute(name) { return this.attrs[name] ?? null; } hasAttribute(name) { return name in this.attrs; }
  }
  class Html extends Element { get onclick() { return this.handler; } set onclick(value) { this.handler = value; } get onchange() { return null; } set onchange(_) {} }
  class Collection { constructor(nodes) { this.nodes = nodes; } get length() { return this.nodes.length; } item(i) { return this.nodes[i] ?? null; } }
  class Document extends Target { get readyState() { return 'loading'; } getElementsByTagName() { return new Collection([node]); } }
  class Location {}
  const location = new Location();
  Object.defineProperties(location, { href: { get() { return 'http://localhost/fixture'; }, set(_) {}, configurable: false },
    assign: { value() {}, writable: false }, replace: { value() {}, writable: false } });
  const document = new Document(), node = new Html(), messages = [];
  context = { EventTarget: Target, Event: E, Node, Element, HTMLElement: Html, HTMLCollection: Collection, Document,
    document, crypto: webcrypto, queueMicrotask, setTimeout, performance, frames: [], URL,
    chrome: { webview: { postMessage: s => messages.push(s) } } };
  context.top = context; context.parent = context; context.window = context;
  context.listeners = new Map();
  context.addEventListener = Target.prototype.addEventListener;
  context.removeEventListener = Target.prototype.removeEventListener;
  Object.defineProperty(context, 'event', { get: () => currentEvent, configurable: true });
  Object.defineProperty(context, 'location', { get: () => location, set(_) {}, configurable: false });
  vm.createContext(context);
  node.handler = vm.runInContext("(function onclick(event) {\nlocation.href='/target'\n})", context);
  vm.runInContext(source.replaceAll('@@TRACE_HOST_CAPABILITY@@', cap), context);
  const api = context.__traceEventRegistryV2;
  api.executionStage(armId, () => {}, () => false);
  assert.match(api.executionArm(armId, key, mac(`arm|${armId}|${key}|1|click`), true, 'click'), /^ACK/);
  const prepare = () => api.navJsPrepare(armId, mac('navjs-prepare|' + armId));
  const dispatch = (call, trusted = true, reused = null) => {
    const event = reused ?? new E('click', node, trusted); currentEvent = event;
    for (const target of [context, document, node]) {
      event.current = target; event.phase = target === node ? 2 : 1;
      for (const { fn } of [...(target.listeners.get('click') ?? [])]) fn.call(target, event);
    }
    if (call) call();
    currentEvent = null; return event;
  };
  return { api, node, location, context, messages, prepare, dispatch };
}
function entry(p, token, changes = {}) {
  return p.api.navJsEnter(armId, token, changes.auth ?? mac(`navjs-enter|${armId}|${token}|href|/target`),
    'href', '/target', changes.receiver ?? (() => p.location), changes.node ?? (() => p.node), changes.window ?? (() => vm.runInContext('window', p.context)));
}
test('exact inline model: private source/function inventory, authenticated root entry and synchronous seal', () => {
  const p = fixture(); const plans = p.prepare(); assert.equal(plans.length, 1);
  const { token, code } = plans[0]; assert.equal(code, "location.href='/target'");
  assert.equal(p.api.navJsFunction(armId, token, mac(`navjs-function|${armId}|${token}`)), p.node.handler);
  p.dispatch(() => entry(p, token));
  assert.equal(p.messages.filter(s => s.startsWith('TRACENJ1|')).length, 1);
  assert.ok(p.messages.some(s => s.includes('|SEAL|1|SEALED|')));
  const emitted = p.messages.find(s => s.startsWith('TRACENJ1|'));
  assert.ok(!emitted.includes('/target') && !emitted.includes(code));
});
for (const scenario of ['unauthenticated prepare', 'unauthenticated function', 'forged entry', 'wrong token', 'Proxy receiver',
  'other realm receiver', 'wrong node', 'replaced handler', 'changed source', 'own property handler', 'patched handler getter',
  'synthetic click', 'outside dispatch', 'delayed entry', 'second interaction', 'reused Event occurrence', 'shadowed window']) {
  test('inline witness refuses ' + scenario, () => {
    const p = fixture(); const plans = p.prepare(); const token = plans[0].token;
    if (scenario === 'unauthenticated prepare') { assert.equal(p.api.navJsPrepare(armId, '0'.repeat(64)), null); return; }
    if (scenario === 'unauthenticated function') { assert.equal(p.api.navJsFunction(armId, token, '0'.repeat(64)), null); return; }
    const changes = {};
    if (scenario === 'forged entry') changes.auth = '0'.repeat(64);
    if (scenario === 'Proxy receiver') changes.receiver = () => new Proxy(p.location, {});
    if (scenario === 'other realm receiver') changes.receiver = () => ({ href: '/target' });
    if (scenario === 'wrong node') changes.node = () => ({});
    if (scenario === 'shadowed window') changes.window = () => ({ location: p.location });
    if (scenario === 'replaced handler') p.node.handler = () => {};
    if (scenario === 'changed source') p.node.attrs.onclick = "location.href='/other'";
    if (scenario === 'own property handler') Object.defineProperty(p.node, 'onclick', { value: p.node.handler });
    if (scenario === 'patched handler getter') Object.defineProperty(Object.getPrototypeOf(p.node), 'onclick', { get: () => p.node.handler });
    if (scenario === 'outside dispatch') entry(p, token, changes);
    else if (scenario === 'delayed entry') { p.dispatch(); p.api.executionSeal(armId, mac('seal|' + armId)); entry(p, token); }
    else if (scenario === 'second interaction') { p.dispatch(() => entry(p, token)); p.dispatch(); assert.ok(p.messages.some(s => s.endsWith('|2|CANCEL'))); return; }
    else if (scenario === 'reused Event occurrence') { const e = p.dispatch(() => entry(p, token)); p.dispatch(null, true, e); assert.ok(p.messages.some(s => s.endsWith('|2|CANCEL'))); return; }
    else p.dispatch(() => entry(p, scenario === 'wrong token' ? 'f'.repeat(32) : token, changes), scenario !== 'synthetic click');
    assert.equal(p.messages.filter(s => s.startsWith('TRACENJ1|')).length, 0);
  });
}
