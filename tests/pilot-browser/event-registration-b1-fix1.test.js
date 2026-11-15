import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { performance } from 'node:perf_hooks';

const script = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)),
  '../../pilot/browser/src/TraceBrowser/Trace/event-registry.js'), 'utf8');

function realPage() {
  // Inheriting the native methods keeps browser-like EventTarget semantics while
  // confining TRACE's prototype patch to this fixture class.
  class Target extends EventTarget {}
  const document = new Target();
  document.readyState = 'loading';
  const context = { EventTarget: Target, document, performance, frames: [] };
  context.top = context;
  context.parent = context;
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);
  return { context, Target, snapshot: () => context.__traceEventRegistryV2.snapshot() };
}

test('B1-01 real EventTarget Proxy removal preserves browser behavior and no ACTIVE authority', () => {
  const p = realPage();
  const target = new p.Target();
  let calls = 0;
  const listener = () => { calls++; };
  let captureReads = 0, observerTraps = 0;
  const options = new Proxy({}, {
    get(_target, key) {
      if (key === 'capture') return ++captureReads <= 2;
      return undefined;
    },
    getOwnPropertyDescriptor() { observerTraps++; return undefined; },
    getPrototypeOf() { observerTraps++; return Object.prototype; }
  });
  target.addEventListener('click', listener, options);
  target.dispatchEvent(new Event('click'));
  assert.equal(calls, 1);
  target.removeEventListener('click', listener, options);
  target.dispatchEvent(new Event('click'));
  assert.equal(calls, 1, 'native listener was removed');
  assert.equal(captureReads, 2, 'only native add/remove read capture');
  assert.equal(observerTraps, 0, 'TRACE did not inspect Proxy descriptors or prototype');
  assert.equal(options.capture, false, 'a later read would disagree with native removal');
  assert.equal(p.snapshot().registrations[0].activeState, 'UNVERIFIED_OPTIONS');
  assert.notEqual(p.snapshot().eventRegistryCompleteness, 'COMPLETE');
});

test('B1-01 boolean captures, mismatched removal and duplicate semantics use native EventTarget', () => {
  const p = realPage();
  const target = new p.Target();
  let calls = 0;
  const listener = () => { calls++; };
  target.addEventListener('click', listener, true);
  target.addEventListener('click', listener, true);
  assert.equal(p.snapshot().registrations.length, 1, 'duplicate same-capture listener is one browser registration');
  target.removeEventListener('click', listener, false);
  target.dispatchEvent(new Event('click'));
  assert.equal(calls, 1);
  assert.equal(p.snapshot().registrations[0].activeState, 'UNVERIFIED_DUPLICATE_LIFECYCLE',
    'the second native add cannot prove the first registration still exists');
  target.addEventListener('click', listener, false);
  assert.equal(p.snapshot().registrations.length, 2, 'different capture is a separate registration');
  target.removeEventListener('click', listener, true);
  assert.equal(p.snapshot().registrations[0].activeState, 'INACTIVE');
  assert.equal(p.snapshot().registrations[1].activeState, 'ACTIVE');
  target.removeEventListener('click', listener, false);
  assert.equal(p.snapshot().registrations[1].activeState, 'INACTIVE');
});

test('B1-01 plain immutable and mutable object options stay uncertain without extra reads', () => {
  const p = realPage();
  const target = new p.Target();
  const listener = () => {};
  const immutable = Object.freeze({ capture: true });
  target.addEventListener('click', listener, immutable);
  target.addEventListener('click', listener, immutable);
  assert.equal(p.snapshot().registrations.length, 2);
  assert.equal(p.snapshot().registrations.every(r => r.activeState !== 'ACTIVE'), true);
  target.removeEventListener('click', listener, immutable);
  const mutable = { capture: false };
  target.addEventListener('change', listener, mutable);
  mutable.capture = true;
  target.removeEventListener('change', listener, mutable); // mismatched browser capture
  assert.equal(p.snapshot().registrations[2].activeState, 'UNVERIFIED_OPTIONS');
  target.removeEventListener('change', listener, false);
  const prior = p.snapshot().registrations.length;
  target.addEventListener('change', listener, false);
  assert.equal(p.snapshot().registrations.length, prior + 1);
  assert.equal(p.snapshot().registrations.at(-1).activeState, 'UNVERIFIED_DUPLICATE_LIFECYCLE');
});

test('B1-01 object removal downgrades only matching known listeners', () => {
  const p = realPage();
  const target = new p.Target();
  const a = () => {}, b = () => {};
  target.addEventListener('click', a, true);
  target.addEventListener('click', b, false);
  target.removeEventListener('click', a, { capture: true });
  const records = p.snapshot().registrations;
  assert.equal(records[0].activeState, 'UNVERIFIED_REMOVAL');
  assert.equal(records[1].activeState, 'ACTIVE');
});

test('B1-01 handleEvent listener and once/AbortSignal remain fail closed', () => {
  const p = realPage();
  const target = new p.Target();
  let calls = 0;
  const listener = { handleEvent() { calls++; } };
  target.addEventListener('click', listener, false);
  target.dispatchEvent(new Event('click'));
  assert.equal(calls, 1);
  target.removeEventListener('click', listener, false);
  assert.equal(p.snapshot().registrations[0].activeState, 'INACTIVE');
  const controller = new AbortController();
  let onceCalls = 0, abortCalls = 0;
  target.addEventListener('once', () => { onceCalls++; }, { once: true });
  target.addEventListener('abortable', () => { abortCalls++; }, { signal: controller.signal });
  target.dispatchEvent(new Event('once'));
  target.dispatchEvent(new Event('once'));
  controller.abort();
  target.dispatchEvent(new Event('abortable'));
  assert.equal(onceCalls, 1);
  assert.equal(abortCalls, 0);
  const records = p.snapshot().registrations;
  assert.equal(records[1].activeState, 'UNVERIFIED_OPTIONS');
  assert.equal(records[2].activeState, 'UNVERIFIED_OPTIONS');
});

test('B1-02 custom Error.prepareStackTrace and huge stack are never invoked', () => {
  const p = realPage();
  vm.runInContext(`globalThis.stackCalls = 0;
    Error.prepareStackTrace = () => { stackCalls++; return 'x'.repeat(8 * 1024 * 1024); };`, p.context);
  const target = new p.Target();
  target.addEventListener('click', () => {});
  assert.equal(p.context.stackCalls, 0);
  const [record] = p.snapshot().registrations;
  assert.equal(record.sourceLine, null);
  assert.equal(record.sourceColumn, null);
  assert.equal(record.sourceUrlHash, null);
  assert.equal(record.sourceAuthority, 'UNVERIFIED');
  assert.equal(record.staticCorrelationState, 'SOURCE_AUTHORITY_UNVERIFIED');
  assert.ok(p.snapshot().reasons.includes('SOURCE_LOCATION_UNAVAILABLE'));
});

function framePage(siblingCount, index) {
  class Target extends EventTarget {}
  const context = { EventTarget: Target, document: { readyState: 'loading' },
    performance, location: { origin: 'https://fixture.local' } };
  const parent = { location: { origin: 'https://fixture.local' } };
  parent.top = parent;
  parent.parent = parent;
  let inspected = 0;
  vm.createContext(context);
  const child = vm.runInContext('globalThis', context);
  parent.frames = new Proxy({ length: siblingCount }, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) { inspected++; return Number(key) === index ? child : {}; }
      return target[key];
    }
  });
  context.top = parent;
  context.parent = parent;
  context.frames = [];
  context.window = context;
  vm.runInContext(script, context);
  return { snapshot: () => context.__traceEventRegistryV2.snapshot(), inspected: () => inspected };
}

test('B1-03 one, exactly limit, limit+1 and large sibling scans stay within 32', () => {
  for (const [count, index, expected] of [
    [1, 0, 'top/0'], [32, 31, 'top/31'], [33, 32, 'FRAME_LIMIT'], [1000000, 999999, 'FRAME_LIMIT']
  ]) {
    const p = framePage(count, index);
    const snapshot = p.snapshot();
    assert.equal(snapshot.frameId, expected);
    assert.ok(p.inspected() <= 32, `scanned ${p.inspected()} of ${count} siblings`);
    assert.notEqual(snapshot.eventRegistryCompleteness, 'COMPLETE');
    if (expected === 'FRAME_LIMIT') assert.ok(snapshot.reasons.includes('FRAME_LIMIT'));
  }
});
