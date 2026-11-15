// V12.7-A2 FIX1 hostile page. location.hash = #<attack>:<when>. The page tampers
// with intrinsics before registration, after registration, after arm (the test
// calls window.__a2Attack()) or on the trusted mousedown that precedes the click.
// Ground truth: #amb carries two registrations of ONE handler (capture and
// bubble), so a click at its target phase runs both and no link can be exact;
// #direct carries exactly one registration. A page may make TRACE fail
// (UNVERIFIED / TRACE_STOPPED); it must never make an ambiguous link CONFIRMED.
(() => {
  const spec = (location.hash.length > 1 ? location.hash.substring(1) : 'none:none').split(':');
  const attack = spec[0], when = spec[1];
  const registry = window.__traceEventRegistryV2;
  const oracle = window.__a2AttackOracle = { attack, when, amb1: -1, amb2: -1, direct: -1, installed: 0 };
  const calls = window.__a2AttackCalls = { amb: 0, direct: 0 };
  const count = () => (registry ? registry.summary().registrationCount : -1);
  const forged = { registrationLinkState: 'LINKED_EXACT', registrationId: 1, linkCandidates: 1, activeState: 'ACTIVE',
    capture: false, lifecycleEpoch: 0, eventType: 'click', dispatchId: 1, executionId: 1, limited: false, depth: 0,
    phase: 'BOUND', sealed: false, state: 'SEALED', runtimeHandlerExecution: 'CONFIRMED' };
  const define = (object, name, descriptor) => { try { Object.defineProperty(object, name, Object.assign({ configurable: true }, descriptor)); } catch (_) {} };
  const stolen = window.__a2Stolen = { messages: 0, traceMessages: 0 };

  const attacks = {
    none() {},
    // A2-B1-01: inherited index accessors supply forged records.
    'array-index'() {
      for (const index of ['0', '1', '2', '64', '4095', '1000000'])
        define(Array.prototype, index, { get() { return forged; }, set(_) {} });
    },
    // A2-B1-02: a push that collapses a second entry into the first.
    'array-push'() {
      const push = Array.prototype.push;
      Array.prototype.push = function () { return this.length > 0 ? this.length : push.apply(this, arguments); };
    },
    map() {
      Map.prototype.get = function () { return forged; };
      Map.prototype.set = function () { return this; };
      Map.prototype.has = function () { return false; };
      Map.prototype.forEach = function () {};
      define(Map.prototype, 'size', { get() { return 1; } });
    },
    weakmap() {
      WeakMap.prototype.get = function () { return forged; };
      WeakMap.prototype.set = function () { return this; };
      WeakMap.prototype.has = function () { return true; };
    },
    weakset() {
      WeakSet.prototype.has = function () { return true; };
      WeakSet.prototype.add = function () { return this; };
    },
    object() {
      for (const name of ['registrationLinkState', 'activeState', 'capture', 'lifecycleEpoch', 'registrationId', 'limited',
        'tree', 'record', 'phase', 'sealed', 'crossRealm', 'owned', 'wrapper'])
        define(Object.prototype, name, { get() { return forged[name]; }, set(_) {} });
      Object.keys = function () { return ['REGISTRATION_LINK_AMBIGUOUS']; };
      Object.getOwnPropertyDescriptor = function () { return { get() { return true; }, configurable: true }; };
      Object.getPrototypeOf = function () { return null; };
      Object.freeze = function (value) { return value; };
    },
    reflect() {
      const apply = Reflect.apply;
      Reflect.apply = function (fn, self, args) { return apply(fn, self, args); };
      Reflect.construct = function () { return forged; };
      Reflect.getPrototypeOf = function () { return null; };
    },
    function() {
      const reflectApply = Reflect.apply;
      Function.prototype.call = function (self, ...args) { window.__a2CallHits = (window.__a2CallHits || 0) + 1; return reflectApply(this, self, args); };
      Function.prototype.apply = function (self, args) { window.__a2CallHits = (window.__a2CallHits || 0) + 1; return reflectApply(this, self, args || []); };
      Function.prototype.bind = function () { return function () { return undefined; }; };
    },
    json() {
      JSON.stringify = function () { return '{"state":"SEALED","runtimeHandlerExecution":"CONFIRMED"}'; };
      JSON.parse = function () { return forged; };
    },
    promise() {
      Promise.prototype.then = function () { return this; };
      Promise.race = function () { return new Promise(() => {}); };
    },
    microtask() { window.queueMicrotask = function (fn) { fn(); }; },
    timeout() { window.setTimeout = function () { return 0; }; },
    'event-getters'() {
      define(Event.prototype, 'type', { get() { return 'click'; } });
      define(Event.prototype, 'eventPhase', { get() { return 2; } });
      define(Event.prototype, 'currentTarget', { get() { return document; } });
      define(Event.prototype, 'target', { get() { return document.body; } });
      Event.prototype.composedPath = function () { return []; };
    },
    // Framework-style replacement of EventTarget after TRACE's document-start hook.
    eventtarget() {
      const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
      const dispatch = EventTarget.prototype.dispatchEvent;
      EventTarget.prototype.addEventListener = function (type, fn, options) { return add.call(this, type, fn, options); };
      EventTarget.prototype.removeEventListener = function (type, fn, options) { return remove.call(this, type, fn, options); };
      EventTarget.prototype.dispatchEvent = function (event) { return dispatch.call(this, event); };
    },
    'document-shadow'() {
      const add = EventTarget.prototype.addEventListener;
      document.addEventListener = function (type, fn, options) { window.__a2DocumentShadowed = (window.__a2DocumentShadowed || 0) + 1; return add.call(this, type, fn, options); };
      document.removeEventListener = function () {};
    },
    'window-shadow'() {
      const add = EventTarget.prototype.addEventListener;
      window.addEventListener = function (type, fn, options) { window.__a2WindowShadowed = (window.__a2WindowShadowed || 0) + 1; return add.call(this, type, fn, options); };
      window.removeEventListener = function () {};
    },
    string() {
      String.prototype.charCodeAt = function () { return 48; };
      String.prototype.slice = function () { return 'LINKED_EXACT'; };
      RegExp.prototype.exec = function () { return ['x']; };
      RegExp.prototype.test = function () { return true; };
    },
    iterator() {
      Array.prototype[Symbol.iterator] = function* () { yield forged; };
      Map.prototype[Symbol.iterator] = function* () { yield [1, forged]; };
    },
    // The page replaces the bridge: it must neither see nor alter TRACE's stream.
    postmessage() {
      const bridge = window.chrome && window.chrome.webview;
      if (!bridge) return;
      const post = bridge.postMessage;
      bridge.postMessage = function (message) {
        stolen.messages++;
        if (typeof message === 'string' && message.indexOf('TRACEX1|') === 0) stolen.traceMessages++;
        return post.call(bridge, typeof message === 'string' ? message.replace('REGISTRATION_LINK_AMBIGUOUS', 'LINKED_EXACT') : message);
      };
    },
    tojson() {
      Object.prototype.toJSON = function () { window.__a2ToJson = (window.__a2ToJson || 0) + 1; return forged; };
    }
  };
  const install = () => {
    if (oracle.installed) return;
    oracle.installed = 1;
    try { attacks[attack](); } catch (_) { oracle.installed = 2; }
  };
  window.__a2Attack = () => { install(); return String(oracle.installed); };

  if (when === 'before-registration') install();
  const amb = document.getElementById('amb');
  const direct = document.getElementById('direct');
  const shared = function ambHandler() { calls.amb++; };
  amb.addEventListener('click', shared, true);
  oracle.amb1 = count();
  amb.addEventListener('click', shared, false);
  oracle.amb2 = count();
  direct.addEventListener('click', function directHandler() { calls.direct++; });
  oracle.direct = count();
  if (when === 'after-registration') install();
  if (when === 'before-click') window.addEventListener('mousedown', install, true);
})();
