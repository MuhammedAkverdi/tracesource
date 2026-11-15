// V12.7-A2 handler execution (A2 FIX1 authority boundary): Node/V8 unit and
// adversarial regressions of the document-start closure. The host decision is
// tested in the C# offline suite (ExecutionAuthority) and end to end in WebView2.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { hostLinked, page, source } from './a2-harness.mjs';
import { submitPage } from './click-submit-harness.mjs';

test('V12.7 NAV: submit is an explicit trusted root type with click activation proof', () => {
  const p = submitPage();
  p.form.addEventListener('submit', e => e.preventDefault());
  p.arm('submit'); p.click(); p.submit();
  assert.equal(p.kind('BIND')[0][3], 'submit');
  assert.equal(p.kind('SUBMIT').length, 1);
  assert.equal(hostLinked(p).length, 1);
  assert.equal(p.snapshot().state, 'SEALED');
});

test('V12.7 NAV: synthetic submit dispatch closes unbound', () => {
  const p = submitPage();
  p.form.addEventListener('submit', () => {}); p.arm('submit');
  p.form.dispatchEvent(new p.context.SubmitEvent('submit', { submitter: p.button }));
  assert.deepEqual(hostLinked(p), []);
  assert.equal(p.snapshot().state, 'CLOSED_UNBOUND');
});

const registrationCount = p => p.registry.summary().registrationCount;

test('missing DocumentType keeps handler execution available without a G8 source snapshot', () => {
  const p = page();
  assert.equal(typeof p.context.DocumentType, 'undefined');
  let calls = 0;
  p.document.addEventListener('click', () => calls++);
  p.arm(); p.document.dispatchEvent(new Event('click')); p.snapshot();
  assert.equal(calls, 1);
  assert.equal(p.kind('BIND').length, 1);
  assert.equal(hostLinked(p).length, 1);
  assert.equal(p.messages.some(row => row.startsWith('TRACET1|') && row.split('|')[6] === 'G8'), false);
});

test('A2 direct listener execution is linked to its exact A1 registration through the authenticated stream', () => {
  const p = page();
  let calls = 0, self = null;
  p.document.dispatchEvent(new Event('click')); // unarmed: nothing is recorded
  p.arm();
  function handler() { calls++; self = this; }
  p.document.addEventListener('click', handler);
  const registrationId = registrationCount(p);
  p.document.dispatchEvent(new Event('click'));
  const snapshot = p.snapshot();
  assert.equal(calls, 1);
  assert.equal(self, p.document, 'this is the currentTarget');
  assert.ok(p.verifyAck(), 'the acknowledgement carries the capability HMAC');
  assert.deepEqual(p.stream().map(parts => parts[0]), ['SENTINEL', 'ROOT', 'BIND', 'EXEC', 'SEAL']);
  assert.deepEqual(hostLinked(p), [registrationId]);
  assert.equal(snapshot.state, 'SEALED');
  assert.equal(JSON.stringify(snapshot.executions.map(item => [item.registrationId, item.registrationLinkState, item.completion])),
    JSON.stringify([[registrationId, 'LINKED_EXACT', 'RETURNED']]));
  assert.ok(snapshot.reasons.includes('SYNTHETIC_ROOT_EVENT'));
  assert.equal(JSON.stringify(snapshot).includes('CONFIRMED'), false, 'the page-local diagnostic carries no authority string');
  assert.equal(p.registry.snapshot().registrations.length, 1, "TRACE's own listeners are not application registrations");
});

test('A2 unarmed dispatch posts nothing; malformed, unauthenticated and replayed arms are refused', () => {
  const p = page();
  p.document.addEventListener('click', () => {});
  p.document.dispatchEvent(new Event('click'));
  assert.equal(p.messages.length, 0);
  const armId = 'trace-arm-' + '0'.repeat(32), key = 'f'.repeat(64);
  p.registry.executionStage(armId, () => {}, () => false);
  for (const bad of [undefined, '', 'short', 'trace-arm-XYZ', 42]) assert.equal(p.registry.executionArm(bad, key, 'a'.repeat(64), false, 'click'), 'REFUSED|MALFORMED');
  assert.equal(p.registry.executionArm(armId, key, 'a'.repeat(64), false, 'click'), 'REFUSED|AUTH');
  assert.equal(p.registry.executionArm(armId, key, p.mac(`arm|${armId}|${key}|0|account`), false, 'account'), 'REFUSED|MALFORMED', 'unsafe event type');
  assert.equal(p.registry.executionArm(armId, key, p.mac(`arm|${armId}|${key}|1|click`), false, 'click'), 'REFUSED|AUTH', 'trusted flag is authenticated');
  assert.match(p.registry.executionArm(armId, key, p.mac(`arm|${armId}|${key}|0|click`), false, 'click'), /^ACK\|/);
  p.registry.executionStage(armId, () => {}, () => false);
  assert.equal(p.registry.executionArm(armId, key, p.mac(`arm|${armId}|${key}|0|click`), false, 'click'), 'REFUSED|REPLAY');
  assert.equal(typeof p.registry.executionBind, 'undefined');
  assert.equal(typeof p.registry.executionReport, 'undefined');
  const unconfigured = page({ inject: false });
  unconfigured.registry.executionStage(armId, () => {}, () => false);
  assert.equal(unconfigured.registry.executionArm(armId, key, 'a'.repeat(64), false, 'click'), 'REFUSED|AUTHORITY_UNAVAILABLE',
    'without the injected host capability there is no authority at all');
});

test('V12.7 NAV: submit without a trusted precursor remains unbound with trust bypass', () => {
  const p = page();
  p.arm(false, 'submit');
  let calls = 0;
  const handler = () => calls++;
  p.document.addEventListener('submit', handler);
  const registrationId = registrationCount(p);
  assert.deepEqual(p.kind('ROOT'), [], 'no submit root before a submit dispatch');
  const submit = new Event('submit');
  p.document.dispatchEvent(submit);
  assert.equal(calls, 1);
  const snapshot = p.snapshot();
  assert.equal(p.kind('BIND').length, 0);
  assert.deepEqual(hostLinked(p), []);
  assert.equal(snapshot.state, 'CLOSED_UNBOUND');
});

test('A2-B1-06 exact root binding: other event types and untrusted events never root or bind a trusted click arm', () => {
  const p = page();
  p.arm(true);
  p.document.addEventListener('mousedown', () => {});
  p.document.addEventListener('click', () => {});
  for (const type of ['mousedown', 'keydown', 'pointerdown', 'auxclick']) p.document.dispatchEvent(new Event(type));
  p.document.dispatchEvent(new Event('click')); // untrusted
  assert.equal(p.current.captured, null, 'TRACE capture logic never ran');
  assert.deepEqual(p.stream().filter(parts => parts[0] !== 'SENTINEL'), [], 'no ROOT, BIND or EXEC');
  p.seal();
  assert.deepEqual(p.stream().filter(parts => parts[0] !== 'SENTINEL').map(parts => [parts[0], parts[2]]), [['SEAL', 'NOT_BOUND']]);
  const q = page();
  q.arm(false, 'click');
  q.document.dispatchEvent(new Event('mousedown'));
  assert.deepEqual(q.stream(), [], 'a mousedown cannot bind a click arm even without the trust requirement');
});

function parityScenario(context, Target) {
  const log = [];
  const t = new Target(), u = new Target();
  const h = function () { log.push('h:' + (this === t ? 't' : this === u ? 'u' : '?')); };
  t.addEventListener('click', h); t.addEventListener('click', h); t.addEventListener('click', h, false);
  t.addEventListener('click', h, true);
  u.addEventListener('click', h);
  t.dispatchEvent(new Event('click')); u.dispatchEvent(new Event('click'));
  t.removeEventListener('click', h, true); t.dispatchEvent(new Event('click'));
  t.removeEventListener('click', h); t.dispatchEvent(new Event('click'));
  let once = 0; t.addEventListener('once', () => once++, { once: true });
  t.dispatchEvent(new Event('once')); t.dispatchEvent(new Event('once')); log.push('once:' + once);
  const ac = new AbortController(); let signal = 0; t.addEventListener('sig', () => signal++, { signal: ac.signal });
  t.dispatchEvent(new Event('sig')); ac.abort(); t.dispatchEvent(new Event('sig')); log.push('signal:' + signal);
  const obj = { handleEvent() { log.push('obj:' + (this === obj)); } };
  t.addEventListener('obj', obj); t.dispatchEvent(new Event('obj')); t.removeEventListener('obj', obj); t.dispatchEvent(new Event('obj'));
  let reads = 0, traps = 0;
  const options = new Proxy({}, { get(_t, key) { reads++; return key === 'capture' ? true : undefined; },
    getOwnPropertyDescriptor() { traps++; }, ownKeys() { traps++; return []; }, has() { traps++; return false; } });
  const p = () => log.push('proxy');
  t.addEventListener('px', p, options); t.dispatchEvent(new Event('px')); t.removeEventListener('px', p, options); t.dispatchEvent(new Event('px'));
  log.push('proxyReads:' + reads + ':' + traps);
  let greads = 0; const getter = { get capture() { greads++; return false; }, get once() { greads++; return false; } };
  t.addEventListener('gt', p, getter); t.dispatchEvent(new Event('gt')); t.removeEventListener('gt', p, getter); t.dispatchEvent(new Event('gt'));
  log.push('getterReads:' + greads);
  const frozen = Object.freeze({ handleEvent() { log.push('frozen'); } });
  t.addEventListener('fz', frozen, Object.freeze({ capture: false })); t.dispatchEvent(new Event('fz'));
  t.removeEventListener('fz', frozen, Object.seal({ capture: false })); t.dispatchEvent(new Event('fz'));
  log.push('returns:' + t.addEventListener('r', () => 5) + ':' + t.removeEventListener('r', () => 5));
  try { t.addEventListener('bad', 42); log.push('bad:none'); } catch (error) { log.push('bad:' + error.constructor.name); }
  log.push('length:' + t.addEventListener.length + ':' + t.removeEventListener.length);
  return log;
}

test('A2 semantic parity with an uninstrumented Node EventTarget, unarmed and armed', () => {
  const baseline = page({ instrumented: false });
  const expected = parityScenario(baseline.context, baseline.Target);
  const idle = page();
  assert.deepEqual(parityScenario(idle.context, idle.Target), expected);
  const armed = page();
  armed.arm();
  let inside = null;
  armed.document.addEventListener('click', () => { inside = parityScenario(armed.context, armed.Target); });
  armed.document.dispatchEvent(new Event('click'));
  assert.deepEqual(inside, expected, 'identical behavior while the interaction is being recorded');
  assert.ok(armed.kind('DISPATCH').length > 0);
});

test('A2 removal with the original listener removes the wrapper; once and signal allow at most their native executions', () => {
  const p = page();
  p.arm();
  let calls = 0; const handler = () => calls++;
  p.document.addEventListener('click', handler);
  p.document.removeEventListener('click', handler);
  p.document.addEventListener('click', () => calls++, { once: true });
  const onceId = registrationCount(p);
  const abort = new AbortController();
  p.document.addEventListener('click', () => calls++, { signal: abort.signal });
  abort.abort();
  p.document.dispatchEvent(new Event('click'));
  const snapshot = p.snapshot();
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(snapshot.executions.map(item => item.registrationId)), JSON.stringify([onceId]));
  assert.equal(snapshot.executions[0].lifecycleStateAtExecution, 'UNVERIFIED_OPTIONS');
  assert.ok(snapshot.reasons.includes('LIFECYCLE_UNCERTAIN_AT_EXECUTION'));
  assert.equal(p.registry.snapshot().registrations.find(item => item.registrationId === onceId).activeState, 'UNVERIFIED_OPTIONS',
    'observed execution does not promote uncertain lifecycle to ACTIVE');
  p.document.dispatchEvent(new Event('click'));
  assert.equal(calls, 1, 'once and aborted listeners stay removed');
});

test('A2 same handler with two capture registrations on one target is ambiguous, never linked', () => {
  const p = page();
  p.arm();
  const handler = () => {};
  p.document.addEventListener('click', handler, true);
  p.document.addEventListener('click', handler, false);
  p.document.dispatchEvent(new Event('click'));
  const exec = p.kind('EXEC');
  assert.equal(exec.length, 2);
  assert.ok(exec.every(parts => parts[6] === 'REGISTRATION_LINK_AMBIGUOUS' && parts[4] === '0' && parts[7] === '2'));
  assert.deepEqual(hostLinked(p), []);
});

test('A2 registry overflow makes every link UNVERIFIED', () => {
  const p = page();
  const other = new p.Target();
  for (let i = 0; i < 20000; i++) other.addEventListener('x', () => {});
  p.arm();
  p.document.addEventListener('click', () => {});
  p.document.dispatchEvent(new Event('click'));
  const snapshot = p.snapshot();
  assert.equal(snapshot.executions[0].registrationLinkState, 'REGISTRATION_NOT_OBSERVED', 'overflowed registration was not retained');
  assert.deepEqual(hostLinked(p), []);
  assert.ok(snapshot.reasons.includes('REGISTRY_INCOMPLETE'));
});

test('A2 execution buffer, dispatch count and nesting depth are bounded and never silently complete', () => {
  const p = page();
  p.arm();
  for (let i = 0; i < 4100; i++) p.document.addEventListener('click', () => {});
  p.document.dispatchEvent(new Event('click'));
  let snapshot = p.snapshot();
  assert.equal(snapshot.executions.length, 4096);
  assert.equal(p.kind('EXEC').length, 4096);
  assert.deepEqual(p.kind('LIMIT').map(parts => parts[2]), ['EXECUTION_TRACE_LIMIT'], 'the limit is posted once, explicitly');
  assert.ok(snapshot.reasons.includes('EXECUTION_TRACE_LIMIT'));
  const seal = p.kind('SEAL')[0];
  assert.equal(seal[3], '4096');

  const q = page();
  q.arm();
  const chain = new q.Target(); let depth = 0;
  chain.addEventListener('deep', () => { depth++; if (depth < 12) chain.dispatchEvent(new Event('deep')); });
  const fan = new q.Target(); fan.addEventListener('fan', () => {});
  q.document.addEventListener('click', () => {
    chain.dispatchEvent(new Event('deep'));
    for (let i = 0; i < 70; i++) fan.dispatchEvent(new Event('fan'));
  });
  q.document.dispatchEvent(new Event('click'));
  snapshot = q.snapshot();
  assert.equal(depth, 12, 'application recursion unaffected');
  assert.ok(snapshot.dispatches.length <= 64);
  assert.ok(snapshot.dispatches.every(item => item.nestingDepth <= 8));
  assert.ok(snapshot.reasons.includes('EXECUTION_TRACE_LIMIT'));
  for (const dispatch of snapshot.dispatches.filter(item => item.role === 'CHILD')) {
    const parent = snapshot.dispatches.find(item => item.dispatchId === dispatch.parentDispatchId);
    assert.ok(parent && parent.nestingDepth + 1 === dispatch.nestingDepth, 'no flattening of nested dispatches');
  }
  assert.equal(q.kind('DISPATCH').length, snapshot.dispatches.length - 1, 'each recorded child was posted once');
});

test('A2 nested synthetic dispatch is a child with exact parent ids, never the root', () => {
  const p = page();
  p.arm();
  const inner = new p.Target();
  inner.addEventListener('ping', () => {});
  const innerId = registrationCount(p);
  p.document.addEventListener('click', () => { inner.dispatchEvent(new CustomEvent('ping')); });
  p.document.dispatchEvent(new Event('click'));
  const [dispatch] = p.kind('DISPATCH');
  // DISPATCH|tree|dispatch|parentDispatch|parentExecution|depth|type|trusted|pathDepth
  assert.deepEqual(dispatch.slice(2, 8), ['2', '1', '1', '1', 'ping', '0']);
  const exec = p.kind('EXEC');
  assert.equal(exec.find(parts => parts[3] === '2')[4], String(innerId));
  assert.deepEqual(hostLinked(p), [registrationCount(p)], 'only the root execution is a root link');
});

test('A2 async continuations and later re-dispatch are never attached', async () => {
  const p = page();
  p.arm();
  const later = new p.Target();
  later.addEventListener('later', () => {});
  const event = new Event('click');
  p.document.addEventListener('click', () => { queueMicrotask(() => later.dispatchEvent(new Event('later'))); });
  p.document.dispatchEvent(event);
  await Promise.resolve();
  await new Promise(resolveWait => setTimeout(resolveWait, 0));
  assert.equal(p.kind('EXEC').length, 1);
  assert.equal(p.kind('DISPATCH').length, 0);
  assert.equal(p.kind('SEAL').length, 1, 'sealed by the private timer after the dispatch');
  const before = p.messages.length;
  p.document.dispatchEvent(event); // same Event object after the dispatch completed
  assert.equal(p.messages.length, before, 'sealed interaction accepts nothing later');
});

test('A2 keeps B2-01: jQuery/$ values and Error.prepareStackTrace are never touched during armed dispatch', () => {
  const p = page();
  p.arm();
  vm.runInContext(`globalThis.touched = 0;
    Error.prepareStackTrace = () => { touched++; return 'x'; };
    const candidate = new Proxy(function () {}, { get() { touched++; return undefined; }, has() { touched++; return false; },
      getOwnPropertyDescriptor() { touched++; return undefined; }, apply() { touched++; } });
    globalThis.jQuery = candidate; globalThis.$ = candidate;`, p.context);
  p.document.addEventListener('click', function jqueryLike() {});
  p.document.dispatchEvent(new Event('click'));
  p.snapshot();
  assert.equal(p.context.touched, 0);
});

test('A2-B1-08 no TRACE decision reads Error.stack; stack rewriting is never attempted', () => {
  for (const forbidden of ['.stack', 'prepareStackTrace', 'captureStackTrace', 'stackTraceLimit', 'Function.prototype.toString'])
    assert.equal(source.includes(forbidden), false, forbidden);
});

test('A2 late installation disables wrapping so pre-existing listeners keep native deduplication', () => {
  const seen = [];
  class Target {
    addEventListener(type, handler) { seen.push(handler); }
    removeEventListener() {}
  }
  const context = { EventTarget: Target, Event, document: { readyState: 'complete' }, performance, frames: [] };
  context.top = context; context.parent = context; context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  const handler = () => {};
  const before = seen.length;
  new Target().addEventListener('click', handler);
  // The page's own registration reaches the browser unwrapped; TRACE's NAV-JS root guard is the only
  // listener installed by the registry itself (it never wraps or replaces a page listener).
  assert.deepEqual(seen.slice(before), [handler], 'browser receives the original listener');
  assert.deepEqual(seen.slice(0, before).map(f => f.name), before ? ['navJsGuard', 'navJsGuard'].slice(0, before) : [],
    'only the registry-owned NAV-JS guard precedes page listeners');
  assert.ok(context.__traceEventRegistryV2.summary().reasons.includes('EXECUTION_OBSERVER_UNAVAILABLE'));
  const late = page({ readyState: 'complete' });
  assert.match(late.arm().ack, /^ACK\|[0-9a-f]{32}\|0\|Tx/, 'the authenticated acknowledgement tells the host execution is unobservable');
});

test('A2 records and host messages contain structural fields only', () => {
  const p = page();
  p.arm();
  p.document.textContent = 'CUSTOMER_VISIBLE_SECRET';
  p.document.value = 'ACCOUNT_123456789';
  p.document.addEventListener('click', function handlerNamedAliceSmith(event) { event.detailSecret = 'TOKEN_SECRET'; });
  p.document.dispatchEvent(new Event('click'));
  const serialized = JSON.stringify([p.snapshot(), p.messages]);
  for (const secret of ['CUSTOMER_VISIBLE_SECRET', 'ACCOUNT_123456789', 'AliceSmith', 'TOKEN_SECRET', p.capability])
    assert.equal(serialized.includes(secret), false, secret);
  for (const message of p.messages) {
    if (message.startsWith('TRACET6|'))
      assert.match(message, /^TRACET6\|trace-arm-[0-9a-f]{32}\|[0-9a-f]{64}\|[0-9a-f]{32}\|\d+\|\d+\|(BEGIN|OP|END)(\|[A-Za-z0-9-]+)*$/);
    else
      assert.match(message, /^TRACEX1\|trace-arm-[0-9a-f]{32}\|[0-9a-f]{64}\|[0-9a-f]{32}\|\d+\|\d+\|[A-Z]+(\|[A-Za-z0-9_:,-]+)*$/);
    assert.equal(message.split(p.current.armKey).length, 2, 'the arm key appears once, in the header only');
  }
});
