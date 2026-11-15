import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { webcrypto } from 'node:crypto';

const script = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)),
  '../../pilot/browser/src/TraceBrowser/Trace/event-registry.js'), 'utf8');

function page(readyState = 'loading') {
  class Target {
    constructor(category = 1) { this.nodeType = category; this.listeners = new Map(); }
    addEventListener(type, handler) {
      const list = this.listeners.get(type) || [];
      if (!list.includes(handler)) list.push(handler);
      this.listeners.set(type, list);
    }
    removeEventListener(type, handler) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item !== handler));
    }
  }
  const document = new Target(9);
  document.readyState = readyState;
  const context = { EventTarget: Target, Element: Target, document, performance, frames: [], crypto: webcrypto, TextEncoder };
  context.top = context;
  context.parent = context;
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context, { filename: 'trace-event-registry.js' });
  return { context, Target, document, snapshot: () => context.__traceEventRegistryV2.snapshot() };
}

function jquery(context) {
  const elements = new Map();
  function jq(element) {
    const selection = Object.create(jq.fn);
    selection.target = typeof element === 'string' ? elements.get(element) : element;
    return selection;
  }
  jq.fn = {
    on(types, selector, handler) {
      if (typeof selector === 'function') { handler = selector; selector = undefined; }
      jq.event.add(this.target, types, handler, undefined, selector);
      return this;
    },
    one(types, selector, handler) { return this.on(types, selector, handler); },
    click(handler) { return this.on('click', handler); },
    off(types) { jq.event.remove(this.target, types); return this; }
  };
  jq.event = {
    add(element, types) { element.addEventListener(types.split('.')[0], () => {}); },
    remove(element, types) { element.removeEventListener(types?.split('.')[0] || 'click', () => {}); }
  };
  jq.register = (selector, element) => elements.set(selector, element);
  context.jQuery = jq; context.$ = jq;
  return jq;
}

test('A1 native direct registration has session identities and no guessed source metadata before a click', () => {
  const p = page();
  p.context.button = new p.Target();
  vm.runInContext('function handler() {} button.addEventListener("click", handler, {capture:true, passive:true});\n//# sourceURL=https://fixture.local/app.js', p.context);
  const [record] = p.snapshot().registrations;
  assert.equal(record.eventType, 'click');
  assert.equal(record.mechanism, 'NATIVE_ADD_EVENT_LISTENER');
  assert.equal(record.bindingKind, 'DIRECT');
  assert.equal(record.targetCategory, 'ELEMENT');
  assert.equal(record.capture, null);
  assert.equal(record.passive, null);
  assert.equal(record.activeState, 'UNVERIFIED_OPTIONS');
  assert.equal(record.staticCorrelationState, 'SOURCE_AUTHORITY_UNVERIFIED');
  assert.ok(record.handlerRuntimeId > 0 && record.targetRuntimeId > 0);
  assert.equal(record.sourceLine, null);
  assert.equal(record.sourceColumn, null);
  assert.equal(record.sourceUrlHash, null);
  assert.ok(p.snapshot().reasons.includes('SOURCE_LOCATION_UNAVAILABLE'));
  assert.equal(JSON.stringify(p.snapshot()).includes('https://fixture.local'), false);
});

test('FIX2 nested strong jQuery binding is a named gap without a click', () => {
  const p = page();
  // Markup shape: <a class="history-action"><strong>History</strong></a>.
  const $ = jquery(p.context);
  $(p.document).on('click', '.history-action', function historyHandler() {});
  const [record] = p.snapshot().registrations;
  assert.equal(record.mechanism, 'NATIVE_ADD_EVENT_LISTENER');
  assert.equal(record.delegatedSelector, null);
  assert.equal(record.delegateRootRuntimeId, null);
  assert.equal(record.targetCategory, 'DOCUMENT');
  assert.ok(record.handlerRuntimeId > 0);
  assert.equal(p.document.listeners.get('click').length, 1);
  assert.equal(p.snapshot().registrations.length, 1, 'native dispatcher call is observed without jQuery authority');
  assert.ok(p.snapshot().reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
  assert.equal(p.snapshot().eventRegistryCompleteness, 'PARTIAL');
});

test('FIX2 jQuery direct, delegated, one, shorthand and namespace lose jQuery-specific coverage', () => {
  const p = page(); const $ = jquery(p.context);
  const element = new p.Target(); const container = new p.Target();
  $.register('.x', element); $.register('#container', container);
  $('.x').on('click', function direct() {});
  $('#container').on('click.trace', '.x', function bounded() {});
  $('.x').one('change', function once() {});
  $('.x').click(function shorthand() {});
  const records = p.snapshot().registrations;
  assert.equal(records.every(item => item.mechanism === 'NATIVE_ADD_EVENT_LISTENER'), true);
  assert.equal(records.every(item => item.delegatedSelector === null && item.namespace === null), true);
  assert.equal(records[2].once, false, 'jQuery .one lifecycle cannot be inferred from native dispatch');
  assert.equal(records[3].eventType, 'click');
  assert.ok(p.snapshot().reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
});

test('FIX2 native jQuery dispatch registrations remain separate without application handler identity', () => {
  const p = page(); const $ = jquery(p.context);
  const rootA = new p.Target(); const rootB = new p.Target(); const handler = () => {};
  $(rootA).on('click', '.x', handler);
  $(rootA).on('click', '.x', () => {});
  $(rootB).on('click', '.x', handler);
  const records = p.snapshot().registrations;
  assert.equal(records.length, 3);
  assert.deepEqual(Array.from(records, item => item.registrationSequence), [1, 2, 3]);
  assert.notEqual(records[0].handlerRuntimeId, records[2].handlerRuntimeId,
    'mock jQuery passes separate native dispatchers; no application handler identity is claimed');
  assert.notEqual(records[0].targetRuntimeId, records[2].targetRuntimeId);
  assert.notEqual(records[0].handlerRuntimeId, records[1].handlerRuntimeId);
  assert.equal(records.every(item => item.sourceAuthority === 'UNVERIFIED'), true);
});

test('FIX2 delegated selector cannot be observed before a dynamic element exists', () => {
  const p = page(); const $ = jquery(p.context);
  $(p.document).on('click', '.later', () => {});
  assert.equal(p.snapshot().registrations[0].delegatedSelector, null);
  assert.ok(p.snapshot().reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
});

test('FIX2 native removal is exact while jQuery-specific removal stays unverified', () => {
  const p = page(); const target = new p.Target(); const handler = () => {};
  target.addEventListener('click', handler);
  target.removeEventListener('click', handler);
  assert.equal(p.snapshot().registrations[0].activeState, 'INACTIVE');
  const $ = jquery(p.context);
  $(target).on('change', handler);
  $(target).off('change');
  assert.equal(p.snapshot().registrations[1].mechanism, 'NATIVE_ADD_EVENT_LISTENER');
  assert.equal(p.snapshot().registrations[1].delegatedSelector, null);
});

test('A1 observer does not invoke customer getters twice and treats AbortSignal lifecycle as uncertain', () => {
  const p = page(); const target = new p.Target();
  let nodeReads = 0, optionReads = 0, handlerReads = 0;
  Object.defineProperty(target, 'nodeType', { get() { nodeReads++; return 1; } });
  const handler = { get handleEvent() { handlerReads++; return () => {}; } };
  const options = { get capture() { optionReads++; return true; } };
  target.addEventListener('click', handler, options);
  assert.equal(nodeReads, 0);
  assert.equal(optionReads, 0);
  assert.equal(handlerReads, 0);
  assert.equal(p.snapshot().registrations[0].activeState, 'UNVERIFIED_OPTIONS');
  p.context.targetForSignal = target;
  vm.runInContext("targetForSignal.addEventListener('change', () => {}, { signal: {} })", p.context);
  assert.equal(p.snapshot().registrations[1].activeState, 'UNVERIFIED_OPTIONS');
});

test('A1 late install, property handlers and unknown paths cannot be COMPLETE', () => {
  const p = page('complete');
  p.document.onclick = () => {};
  const snapshot = p.snapshot();
  assert.equal(snapshot.registrations.length, 0);
  assert.equal(snapshot.eventRegistryCompleteness, 'PARTIAL');
  assert.ok(snapshot.reasons.includes('INSTALLATION_TIMING_UNVERIFIED'));
  assert.ok(snapshot.reasons.includes('PROPERTY_HANDLER_UNOBSERVED'));
  assert.ok(snapshot.reasons.includes('UNKNOWN_REGISTRATION_PATHS'));
  assert.ok(snapshot.reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
});

test('A1 missing native hook is UNVERIFIED, and jQuery hook is untouched', () => {
  const context = { document: { readyState: 'loading' }, performance, frames: [], crypto: webcrypto, TextEncoder };
  context.top = context; context.parent = context; context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);
  assert.equal(context.__traceEventRegistryV2.snapshot().eventRegistryCompleteness, 'UNVERIFIED');
  assert.ok(context.__traceEventRegistryV2.snapshot().reasons.includes('NATIVE_HOOK_INSTALL_FAILED'));

  const p = page(); const $ = jquery(p.context);
  const originalAdd = $.event.add;
  $.event.add = function() {}; // Unsupported application replacement after instrumentation.
  $(p.document).on('click', '.x', () => {});
  assert.equal(p.snapshot().registrations.length, 0);
  assert.notEqual($.event.add, originalAdd);
  assert.ok(p.snapshot().reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
  assert.notEqual(p.snapshot().eventRegistryCompleteness, 'COMPLETE');
});

test('FIX2 selector content is not inspected and malformed native event remains a gap', () => {
  const p = page(); const $ = jquery(p.context);
  $(p.document).on('click', '[value="sensitive"]', () => {});
  $(p.document).on('click', '.bad?', () => {});
  p.document.addEventListener('', () => {});
  assert.equal(p.snapshot().registrations.length, 2);
  assert.equal(p.snapshot().registrations.every(item => item.delegatedSelector === null), true);
  assert.ok(p.snapshot().reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
  assert.ok(p.snapshot().reasons.includes('NATIVE_REGISTRATION_UNSUPPORTED'));
});

test('A1 registry and host-facing structure never contain customer values', () => {
  const p = page(); const target = new p.Target();
  target.textContent = 'CUSTOMER_VISIBLE_SECRET'; target.value = 'CUSTOMER_ACCOUNT_SECRET';
  p.document.cookie = 'AUTH_COOKIE_SECRET';
  target.addEventListener('click', () => {});
  jquery(p.context)(p.document).on('click', '.account-123456789', () => {});
  jquery(p.context)(p.document).on('click', '#AliceSmith', () => {});
  const serialized = JSON.stringify(p.snapshot());
  for (const secret of ['CUSTOMER_VISIBLE_SECRET', 'CUSTOMER_ACCOUNT_SECRET', 'AUTH_COOKIE_SECRET', '123456789', '#AliceSmith'])
    assert.equal(serialized.includes(secret), false);
  assert.ok(p.snapshot().reasons.includes('JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
  assert.equal(JSON.stringify(p.context.__traceEventRegistryV2.summary()).includes('#AliceSmith'), false);
});

test('A1 registry overflow is explicit, bounded, and never COMPLETE', () => {
  const p = page(); const target = new p.Target();
  for (let i = 0; i < 20001; i++) target.addEventListener('click', () => {});
  const snapshot = p.snapshot();
  assert.equal(snapshot.registrations.length, 20000);
  assert.equal(snapshot.eventRegistryCompleteness, 'PARTIAL');
  assert.ok(snapshot.reasons.includes('REGISTRY_OVERFLOW'));
});

test('A1 benchmark reports bounded registration counts without dropping evidence', () => {
  const start = performance.now(); const p = page();
  const installMs = performance.now() - start;
  const target = new p.Target(); const beforeBytes = process.memoryUsage().heapUsed;
  class BareTarget {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, handler) {
      const list = this.listeners.get(type) || [];
      if (!list.includes(handler)) list.push(handler);
      this.listeners.set(type, list);
    }
  }
  const bare = new BareTarget();
  const baselineStart = performance.now();
  for (let i = 0; i < 1000; i++) bare.addEventListener('click', () => {});
  const baselineMs = performance.now() - baselineStart;
  p.context.benchTarget = target;
  const times = [];
  let prior = 0;
  for (const count of [1000, 10000, 20000, 20001]) {
    const start = performance.now();
    vm.runInContext(`for(let i=${prior};i<${count};i++) benchTarget.addEventListener("click", () => {});`, p.context);
    times.push((performance.now() - start).toFixed(2));
    prior = count;
  }
  const growthBytes = process.memoryUsage().heapUsed - beforeBytes;
  const snapshot = p.snapshot();
  assert.equal(snapshot.registrations.length, 20000);
  assert.ok(snapshot.reasons.includes('REGISTRY_OVERFLOW'));
  console.log(`A1_PERF install_ms=${installMs.toFixed(2)} intervals_ms=${times.join(',')} baseline_first_1000_ms=${baselineMs.toFixed(2)} heap_delta_bytes=${growthBytes} retained=${snapshot.registrations.length} overflow=${snapshot.reasons.includes('REGISTRY_OVERFLOW')}`);
});
