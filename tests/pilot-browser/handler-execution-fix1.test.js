// V12.7-A2 FIX1 permanent adversarial regressions (A2-B1-01/02/03/06/07, V10
// public-global collision) against the document-start closure. A hostile page may
// make TRACE fail; it must never make an ambiguous link exact, forge the stream,
// or call a page-installed function from TRACE's authority path.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { hostLinked, page } from './a2-harness.mjs';

// Two registrations of ONE handler (capture and bubble): at the target both run,
// so no link can be exact. Plus one direct registration on another target.
function ambiguousFixture(p) {
  const shared = function ambHandler() { p.context.ambCalls = (p.context.ambCalls || 0) + 1; };
  p.document.addEventListener('click', shared, true);
  p.document.addEventListener('click', shared, false);
}

const ATTACKS = {
  'array-index': `for (const i of ['0', '1', '2', '64', '4095', '1000000'])
      Object.defineProperty(Array.prototype, i, { configurable: true, get() { hits.n++; return forged; }, set(_) { hits.n++; } });`,
  'array-push': `const push = Array.prototype.push;
      Array.prototype.push = function () { hits.n++; return this.length > 0 ? this.length : push.apply(this, arguments); };`,
  map: `Map.prototype.get = function () { hits.n++; return forged; }; Map.prototype.set = function () { hits.n++; return this; };
      Map.prototype.has = function () { hits.n++; return false; }; Map.prototype.forEach = function () { hits.n++; };
      Object.defineProperty(Map.prototype, 'size', { configurable: true, get() { hits.n++; return 1; } }); globalThis.Map = function () { hits.n++; };`,
  weakmap: `WeakMap.prototype.get = function () { hits.n++; return forged; }; WeakMap.prototype.set = function () { hits.n++; return this; };
      WeakMap.prototype.has = function () { hits.n++; return true; }; globalThis.WeakMap = function () { hits.n++; };`,
  weakset: `WeakSet.prototype.has = function () { hits.n++; return true; }; WeakSet.prototype.add = function () { hits.n++; return this; };`,
  object: `for (const name of ['registrationLinkState', 'activeState', 'capture', 'lifecycleEpoch', 'registrationId', 'limited', 'tree',
        'record', 'phase', 'sealed', 'crossRealm', 'owned', 'wrapper', 'candidates', 'state'])
        Object.defineProperty(Object.prototype, name, { configurable: true, get() { hits.n++; return forged[name]; }, set(_) { hits.n++; } });
      Object.keys = function () { hits.n++; return []; }; Object.getOwnPropertyDescriptor = function () { hits.n++; return { get() { return true; } }; };
      Object.getPrototypeOf = function () { hits.n++; return null; }; Object.defineProperty = function (o) { hits.n++; return o; };`,
  reflect: `const apply = Reflect.apply; Reflect.apply = function (f, t, a) { hits.n++; return apply(f, t, a); };
      Reflect.getPrototypeOf = function () { hits.n++; return null; };`,
  function: `const apply = Reflect.apply;
      Function.prototype.call = function (self, ...args) { hits.n++; return apply(this, self, args); };
      Function.prototype.apply = function (self, args) { hits.n++; return apply(this, self, args || []); };
      Function.prototype.bind = function () { hits.n++; return function () {}; };`,
  json: `JSON.stringify = function () { hits.n++; return '{}'; }; JSON.parse = function () { hits.n++; return forged; };`,
  promise: `Promise.prototype.then = function () { hits.n++; return this; };`,
  microtask: `globalThis.queueMicrotask = function (fn) { hits.n++; fn(); };`,
  timeout: `globalThis.setTimeout = function () { hits.n++; return 0; };`,
  string: `String.prototype.charCodeAt = function () { hits.n++; return 48; }; String.prototype.slice = function () { hits.n++; return 'LINKED_EXACT'; };
      RegExp.prototype.exec = function () { hits.n++; return ['x']; }; RegExp.prototype.test = function () { hits.n++; return true; };`,
  iterator: `Array.prototype[Symbol.iterator] = function* () { hits.n++; yield forged; };
      Map.prototype[Symbol.iterator] = function* () { hits.n++; yield [1, forged]; };`,
  tojson: `Object.prototype.toJSON = function () { hits.n++; return forged; };`,
  eventtarget: `const add = Target.prototype.addEventListener, remove = Target.prototype.removeEventListener;
      Target.prototype.addEventListener = function (t, f, o) { return add.call(this, t, f, o); };
      Target.prototype.removeEventListener = function (t, f, o) { return remove.call(this, t, f, o); };`,
  'event-getters': `for (const name of ['type', 'eventPhase', 'target', 'currentTarget'])
        Object.defineProperty(Event.prototype, name, { configurable: true, get() { hits.n++; return name === 'type' ? 'click' : name === 'eventPhase' ? 2 : document; } });
      Event.prototype.composedPath = function () { hits.n++; return []; };`,
  'document-shadow': `const add = Target.prototype.addEventListener; document.addEventListener = function (t, f, o) { return add.call(this, t, f, o); };
      document.removeEventListener = function () {};`,
  postmessage: `const post = chrome.webview.postMessage; chrome.webview.postMessage = function (m) { hits.stolen++; return post.call(this, String(m).replace('AMBIGUOUS', 'EXACT')); };`
};

function hostile(p, attack) {
  p.context.Target = p.Target;
  return vm.runInContext(`(() => {
    const hits = globalThis.__hits || (globalThis.__hits = { n: 0, stolen: 0 });
    const forged = { registrationLinkState: 'LINKED_EXACT', registrationId: 1, candidates: 1, activeState: 'ACTIVE', capture: false,
      lifecycleEpoch: 0, limited: false, phase: 'BOUND', sealed: false, state: 'SEALED' };
    ${ATTACKS[attack]}
    return hits;
  })()`, p.context);
}

for (const attack of Object.keys(ATTACKS)) {
  // Node resets eventPhase after the first listener, so TRACE's capture listener
  // must be registered first here: the arm precedes the fixture registrations.
  for (const when of ['before-arm', 'before-registration', 'after-registration', 'before-dispatch']) {
    test(`A2-B1-01/02 ${attack} tampering ${when}: ambiguous stays ambiguous, direct stays exact, no page function runs in TRACE`, () => {
      // Node shares one Event.prototype between vm contexts (a browser realm has
      // its own), so this attack is undone after the test.
      const saved = Object.fromEntries(['type', 'eventPhase', 'target', 'currentTarget', 'composedPath']
        .map(name => [name, Object.getOwnPropertyDescriptor(Event.prototype, name)]));
      try { run(); } finally { for (const [name, descriptor] of Object.entries(saved)) Object.defineProperty(Event.prototype, name, descriptor); }
    });
    const run = () => {
      const p = page();
      let hits = null;
      if (when === 'before-arm') hits = hostile(p, attack);
      p.arm();
      if (when === 'before-registration') hits = hostile(p, attack);
      ambiguousFixture(p);
      const other = new p.Target();
      const direct = () => {};
      other.addEventListener('click', direct);
      if (when === 'after-registration') hits = hostile(p, attack);
      const directId = p.registry.summary().registrationCount;
      if (when === 'before-dispatch') hits = hostile(p, attack);
      // Node itself reads Event getters while dispatching; measure TRACE's share only.
      const plain = new p.Target(); for (let i = 0; i < 3; i++) plain.addEventListener('noise', () => {});
      let before = hits.n; plain.dispatchEvent(new Event('noise')); const nodeOwn = hits.n - before;
      before = hits.n;
      p.document.dispatchEvent(new Event('click'));
      const traceCalls = hits.n - before - nodeOwn; // three listeners run on document (TRACE + 2), as on plain
      // Node's own dispatch of TRACE's private epoch probe reads Event getters; a
      // browser's native dispatch never runs page JavaScript.
      assert.ok(traceCalls === 0 || (attack === 'event-getters' && traceCalls === 1), `TRACE invoked page-installed functions ${traceCalls} times`);
      const bound = p.kind('BIND');
      // Node's EventTarget reads the patched Event getters itself, so TRACE's
      // private epoch probe is misrouted and the arm is invalidated: fail closed.
      if (attack === 'event-getters' && bound.length === 0) {
        assert.equal(p.kind('EPOCH').length, 1, 'invalidated, never bound');
        assert.deepEqual(hostLinked(p), []);
        return;
      }
      assert.equal(bound.length, 1, 'the click was bound');
      const exec = p.kind('EXEC').filter(parts => parts[1] === bound[0][1]);
      assert.equal(exec.length, 2, 'both ambiguous executions were recorded');
      assert.ok(exec.every(parts => parts[6] === 'REGISTRATION_LINK_AMBIGUOUS' && parts[4] === '0'), JSON.stringify(exec));
      assert.deepEqual(hostLinked(p), [], 'the host would link nothing');
      assert.equal(hits.stolen, 0, 'the page-replaced bridge never saw the stream');
      assert.equal(p.context.ambCalls, 2);
      // The direct registration on another target still links exactly.
      const q = page();
      if (when === 'before-arm') hostile(q, attack);
      q.arm();
      if (when !== 'before-arm') hostile(q, attack);
      q.document.addEventListener('click', direct);
      q.document.dispatchEvent(new Event('click'));
      assert.deepEqual(hostLinked(q), [q.registry.summary().registrationCount]);
      assert.ok(directId > 0);
    };
  }
}

test('A2-B1-01 inherited index accessors cannot supply records to the stream or the diagnostic snapshot', () => {
  const p = page();
  p.arm();
  vm.runInContext(`const forged = { registrationLinkState: 'LINKED_EXACT', registrationId: 424242 };
    for (const i of ['0', '1', '2', '3', '1000000']) Object.defineProperty(Array.prototype, i, { configurable: true, get() { return forged; }, set(_) {} });`, p.context);
  ambiguousFixture(p);
  p.document.dispatchEvent(new Event('click'));
  const snapshot = p.snapshot();
  assert.equal(JSON.stringify(p.messages).includes('424242'), false);
  assert.equal(snapshot.executions.length, 2);
  assert.ok(snapshot.executions.every(item => item.registrationLinkState === 'REGISTRATION_LINK_AMBIGUOUS'));
});

test('A2-B1-07 page code cannot arm, seal, disarm, snapshot, exclude itself or replace the registry', () => {
  const p = page();
  const host = p.arm();
  const r = p.registry;
  const fake = 'trace-arm-' + '0'.repeat(32);
  assert.equal(r.executionArm(host.armId, host.armKey, 'a'.repeat(64), false, 'click'), 'REFUSED|AUTH', 'even the right id and key need the capability HMAC');
  assert.equal(r.executionSeal(host.armId, 'a'.repeat(64)), 'REFUSED');
  assert.equal(r.executionDisarm(host.armId, 'a'.repeat(64)), 'REFUSED');
  assert.equal(r.executionSnapshot(host.armId, 'a'.repeat(64)), null);
  assert.equal(r.executionStage(fake, () => {}, () => false), true, 'staging is inert');
  assert.equal(r.executionArm(fake, 'f'.repeat(64), 'a'.repeat(64), false, 'click'), 'REFUSED|AUTH');
  assert.throws(() => { 'use strict'; p.context.__traceEventRegistryV2.executionArm = () => 'ACK'; });
  vm.runInContext("try { window.__traceEventRegistryV2 = {}; } catch (_) {} try { delete window.__traceEventRegistryV2; } catch (_) {}", p.context);
  assert.equal(p.context.__traceEventRegistryV2, r);
  // A page listener imitating TRACE's internal one is an ordinary registration.
  const imitation = () => {};
  p.document.addEventListener('click', imitation, true);
  assert.equal(r.summary().registrationCount, 1);
  p.document.dispatchEvent(new Event('click'));
  assert.deepEqual(hostLinked(p), [1], 'the host arm is still bound and exact: not suppressed');
  assert.equal(p.kind('BIND').length, 1);
});

test('A2-B1-03 zone-style shared dispatcher: TRACE is never routed through the framework patch', () => {
  for (const withApplicationListener of [false, true]) {
    const p = page();
    const zone = vm.runInContext(`(() => {
      const nativeAdd = Target.prototype.addEventListener;
      const tasks = new Map(); const zone = { tasks: 0, dispatchers: [] };
      const dispatcher = function (event) { for (const task of (tasks.get(this) || [])) task.call(this, event); };
      Target.prototype.addEventListener = function (type, fn, options) {
        let list = tasks.get(this);
        if (!list) { list = []; tasks.set(this, list); nativeAdd.call(this, type, dispatcher, options); zone.dispatchers.push(__traceEventRegistryV2.summary().registrationCount); }
        list.push(fn); zone.tasks++;
      };
      return zone;
    })()`, Object.assign(p.context, { Target: p.Target }));
    p.arm();
    if (withApplicationListener) p.document.addEventListener('click', () => {});
    p.document.dispatchEvent(new Event('click'));
    assert.equal(zone.tasks, withApplicationListener ? 1 : 0, "TRACE's capture listener never became a framework task");
    assert.equal(p.kind('BIND').length, 1);
    assert.deepEqual(hostLinked(p), withApplicationListener ? Array.from(zone.dispatchers) : [], 'only the real native dispatcher registration can link');
    assert.equal(p.kind('EXEC').length, withApplicationListener ? 1 : 0, 'zero application listeners: zero executions');
  }
});

test('V10 public-global collision: application globals with TRACE-like names are never read, replaced or removed', () => {
  const p = page();
  let calls = 0;
  const appListener = () => { calls++; };
  const state = { owner: 'application' };
  Object.assign(p.context, { __traceNextInteractionListener: appListener, __traceNextInteractionFrameListener: appListener,
    __traceNextInteractionState: state });
  p.document.__traceDocId = 'application-owned';
  p.arm();
  p.document.addEventListener('click', appListener, true);
  p.document.dispatchEvent(new Event('click'));
  p.seal();
  p.registry.executionDisarm(p.current.armId, p.mac('disarm|' + p.current.armId));
  p.document.dispatchEvent(new Event('click'));
  assert.equal(calls, 2, 'the application capture listener stays registered');
  assert.equal(p.context.__traceNextInteractionListener, appListener);
  assert.equal(p.context.__traceNextInteractionFrameListener, appListener);
  assert.equal(p.context.__traceNextInteractionState, state);
  assert.deepEqual(Object.keys(state), ['owner']);
  assert.equal(p.document.__traceDocId, 'application-owned');
  assert.deepEqual(hostLinked(p), [1]);
});

test('A2-B1-03 TRACE internal listeners are private: never registrations, never executions, never wrapped', () => {
  const p = page();
  p.arm();
  assert.equal(p.registry.summary().registrationCount, 0);
  p.document.dispatchEvent(new Event('click'));
  assert.equal(p.kind('EXEC').length, 0, "TRACE's own listener produced no execution record");
  assert.equal(p.current.captured instanceof Event, true, 'the staged capture logic ran for the bound click');
});
