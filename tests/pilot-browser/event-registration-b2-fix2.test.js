import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)),
  '../../pilot/browser/src/TraceBrowser/Trace/event-registry.js'), 'utf8');

function page(instrumented) {
  class Target { addEventListener() {} removeEventListener() {} }
  const context = { EventTarget: Target, document: { readyState: 'loading' }, performance, frames: [] };
  context.top = context;
  context.parent = context;
  context.window = context;
  vm.createContext(context);
  if (instrumented) vm.runInContext(source, context);
  return context;
}

function observe(instrumented, makeCandidate, assignments = ['jQuery']) {
  const context = page(instrumented);
  const effects = [];
  const marker = new Error('APP_GETTER');
  const candidate = makeCandidate(effects, marker);
  context.candidate = candidate;
  let lastResult;
  const outcomes = [];
  for (const name of assignments) {
    const before = effects.length;
    try {
      lastResult = vm.runInContext(`window.${name} = candidate`, context);
      outcomes.push({ success: true, resultIdentity: Object.is(lastResult, candidate) });
    } catch (error) {
      outcomes.push({ success: false, errorName: error.name, errorIdentity: error === marker });
    }
    outcomes.at(-1).effectsAtReturn = effects.length - before;
    outcomes.at(-1).assignedIdentity = Object.is(context[name], candidate);
  }
  const descriptors = Object.fromEntries(['jQuery', '$'].map(name => {
    const descriptor = Object.getOwnPropertyDescriptor(context, name);
    return [name, descriptor ? {
      kind: 'value' in descriptor ? 'data' : 'accessor',
      configurable: descriptor.configurable, enumerable: descriptor.enumerable,
      writable: descriptor.writable,
      valueIdentity: 'value' in descriptor ? Object.is(descriptor.value, candidate) : null
    } : null];
  }));
  return { outcomes, effects, descriptors, candidate, context };
}

function parity(label, makeCandidate, assignments) {
  test(`B2-01 ${label}`, () => {
    const baseline = observe(false, makeCandidate, assignments);
    const trace = observe(true, makeCandidate, assignments);
    assert.deepEqual(trace.outcomes, baseline.outcomes);
    assert.deepEqual(trace.effects, baseline.effects);
    assert.deepEqual(trace.descriptors, baseline.descriptors);
    assert.equal(trace.effects.length, 0, 'TRACE must not inspect the assigned candidate');
    assert.equal(trace.context.__traceEventRegistryV2.summary().eventRegistryCompleteness, 'PARTIAL');
    assert.ok(trace.context.__traceEventRegistryV2.summary().reasons.includes(
      'JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE'));
  });
}

const throwing = (effects, marker) => ({ get event() { effects.push('event'); throw marker; } });
parity('A throwing event getter on jQuery', throwing, ['jQuery']);
parity('A throwing event getter on $', throwing, ['$']);
parity('B counting event getter', effects => ({ get event() { effects.push('event'); return {}; } }), ['$', 'jQuery']);

for (const trap of ['get', 'getOwnPropertyDescriptor', 'ownKeys', 'has', 'getPrototypeOf']) {
  parity(`C-G Proxy ${trap} trap`, effects => new Proxy({}, {
    [trap](target, ...args) { effects.push(trap); return Reflect[trap](target, ...args); }
  }), ['$', 'jQuery', '$']);
}

parity('H mutating getter', effects => {
  const candidate = { mutable: 0 };
  Object.defineProperty(candidate, 'event', { get() { candidate.mutable++; effects.push('mutation'); return {}; } });
  return candidate;
}, ['jQuery', '$']);
parity('I allocating getter', effects => ({ get event() { effects.push('allocation'); return new Array(1_000_000); } }), ['$']);
parity('J fake jQuery-like getter', effects => ({ get event() { effects.push('fake'); return { add() {}, remove() {} }; } }), ['jQuery']);
parity('K primitive number', () => 42, ['jQuery', '$']);
parity('K primitive string', () => 'jquery', ['$', 'jQuery']);
parity('K null', () => null, ['jQuery', '$']);
parity('K undefined', () => undefined, ['$', 'jQuery']);
parity('L frozen object', () => Object.freeze({ event: {} }), ['jQuery', '$']);
parity('L sealed object', () => Object.seal({ event: {} }), ['$', 'jQuery']);
parity('M callable Proxy', effects => new Proxy(function candidate() {}, {
  get(target, key, receiver) { effects.push(`get:${String(key)}`); return Reflect.get(target, key, receiver); },
  getOwnPropertyDescriptor(target, key) { effects.push(`descriptor:${String(key)}`); return Reflect.getOwnPropertyDescriptor(target, key); }
}), ['$', 'jQuery']);

test('B2-01 assignment order, same value, different value and replacement preserve descriptors and identity', () => {
  for (const sequence of [
    ['$', 'jQuery', '$'], ['jQuery', '$', 'jQuery'], ['$', '$', 'jQuery'], ['jQuery', 'jQuery', '$']
  ]) {
    const run = instrumented => {
      const context = page(instrumented);
      const first = Object.freeze({ first: true });
      const second = function second() {};
      context.first = first; context.second = second;
      const order = [];
      for (const [index, name] of sequence.entries()) {
        const value = index === 2 ? 'second' : 'first';
        const result = vm.runInContext(`window.${name} = ${value}`, context);
        order.push({ resultIdentity: Object.is(result, context[value]), assignedIdentity: Object.is(context[name], context[value]) });
      }
      const identity = value => value === first ? 'first' : value === second ? 'second' : 'other';
      const descriptor = name => {
        const value = Object.getOwnPropertyDescriptor(context, name);
        return { configurable: value.configurable, enumerable: value.enumerable,
          writable: value.writable, kind: 'value' in value ? 'data' : 'accessor', identity: identity(value.value) };
      };
      return { order, jquery: identity(context.jQuery), dollar: identity(context.$),
        jqDescriptor: descriptor('jQuery'), dollarDescriptor: descriptor('$') };
    };
    const baseline = run(false); const trace = run(true);
    assert.deepEqual(trace.order, baseline.order);
    assert.equal(trace.jquery, baseline.jquery);
    assert.equal(trace.dollar, baseline.dollar);
    assert.deepEqual(trace.jqDescriptor, baseline.jqDescriptor);
    assert.deepEqual(trace.dollarDescriptor, baseline.dollarDescriptor);
  }
});

test('B2-01 pre-existing read-only and throwing setter semantics survive installation', () => {
  for (const name of ['jQuery', '$']) {
    const run = instrumented => {
      const context = page(false);
      const marker = new Error('ORIGINAL_SETTER');
      Object.defineProperty(context, name, { configurable: true, enumerable: false, set() { throw marker; } });
      if (instrumented) vm.runInContext(source, context);
      context.candidate = {};
      try { vm.runInContext(`window.${name} = candidate`, context); return { success: true }; }
      catch (error) { return { success: false, markerIdentity: error === marker, name: error.name }; }
    };
    assert.deepEqual(run(true), run(false));
    const readOnly = instrumented => {
      const context = page(false);
      const previous = Object.freeze({ previous: true });
      Object.defineProperty(context, name, { value: previous, configurable: false,
        enumerable: false, writable: false });
      if (instrumented) vm.runInContext(source, context);
      context.candidate = {};
      let errorName = null;
      try { vm.runInContext(`'use strict'; window.${name} = candidate`, context); }
      catch (error) { errorName = error.name; }
      const descriptor = Object.getOwnPropertyDescriptor(context, name);
      return { errorName, identity: descriptor.value === previous,
        configurable: descriptor.configurable, enumerable: descriptor.enumerable, writable: descriptor.writable };
    };
    assert.deepEqual(readOnly(true), readOnly(false));
  }
});
