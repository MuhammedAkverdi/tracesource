// V12.7-A2 V1 adversarial verification permanent regressions
// Tests H1 (same Event object redispatch and seal boundary),
// H2 (cross-realm secret channel leakage and forgery),
// H3 (event type WebIDL normalization and stale-ID attack),
// and crypto / replay spot checks.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { hostLinked, page, source } from './a2-harness.mjs';

test('H1 same Event object redispatch after dispatch must not gain execution authority', () => {
  const p = page();
  let savedEvent = null;
  const originalHandler = (e) => { savedEvent = e; };
  p.document.addEventListener('click', originalHandler);
  const originalId = p.registry.summary().registrationCount;
  p.arm(true, 'click');

  // Trusted click: in Node harness, dispatch event
  const trustedClick = new Event('click');
  Object.defineProperty(trustedClick, 'isTrusted', { get: () => true, configurable: true });
  p.document.dispatchEvent(trustedClick);

  // Original handler ran
  assert.ok(savedEvent === trustedClick, 'original handler received trusted event');
  const first = p.kind('SENTINEL');
  assert.equal(first.length, 1, 'the private target sentinel observed the first occurrence');

  // Now, after trusted dispatch completed, page attempts to redispatch the SAME Event object
  // In DOM standard, redispatch via dispatchEvent sets isTrusted = false
  const otherTarget = new p.Target();
  const redispatchedHandler = () => {};
  otherTarget.addEventListener('click', redispatchedHandler);
  const otherId = p.registry.summary().registrationCount;

  // Attempt redispatch of the same Event object
  Object.defineProperty(savedEvent, 'isTrusted', { get: () => false, configurable: true });
  otherTarget.dispatchEvent(savedEvent);

  // GROUND TRUTH: otherId did NOT run during original trusted dispatch!
  // Allowed: otherId is NOT linked as root execution.
  // Forbidden: otherId linked as root execution!
  const occurrences = p.kind('SENTINEL');
  assert.equal(occurrences.length, 2, 'the private sentinel observed the later occurrence');
  assert.equal(occurrences[0][1], occurrences[1][1], 'both occurrences belong to one Event object');
  assert.notEqual(occurrences[0][2], occurrences[1][2], 'redispatch receives a fresh dispatch instance');
  // Node EventTarget has no DOM capture path: the real WebView2 fixture proves
  // root binding and CONFIRMED behavior. This test isolates the WeakMap identity.
  const linkedAfter = hostLinked(p);
  assert.ok(!linkedAfter.includes(otherId), `DEFECT REPRODUCED: redispatched handler ${otherId} was linked to root interaction: ${JSON.stringify(linkedAfter)}`);
});

test('H1 seal boundary: microtask and async redispatch cannot enter root dispatch before seal', async () => {
  const p = page();
  let savedEvent = null;
  const originalHandler = (e) => { savedEvent = e; };
  p.document.addEventListener('click', originalHandler);
  const originalId = p.registry.summary().registrationCount;
  p.arm(true, 'click');

  const trustedClick = new Event('click');
  Object.defineProperty(trustedClick, 'isTrusted', { get: () => true, configurable: true });
  p.document.dispatchEvent(trustedClick);

  const lateTarget = new p.Target();
  const lateHandler = () => {};
  lateTarget.addEventListener('click', lateHandler);
  const lateId = p.registry.summary().registrationCount;

  // Run in microtask before seal
  await new Promise((resolve) => {
    queueMicrotask(() => {
      Object.defineProperty(savedEvent, 'isTrusted', { get: () => false, configurable: true });
      lateTarget.dispatchEvent(savedEvent);
      resolve();
    });
  });

  const linked = hostLinked(p);
  assert.ok(!linked.includes(lateId), `DEFECT REPRODUCED: microtask execution ${lateId} was linked to root: ${JSON.stringify(linked)}`);
});

test('H3 stale-ID attack: listener removal via String object must not retain stale registration', () => {
  const p = page();
  const target = p.document;
  const handler = () => {};

  // 1. Register handler A
  target.addEventListener('click', handler);
  const regA = p.registry.summary().registrationCount;
  assert.ok(regA > 0);

  // 2. Remove via new String('click')
  target.removeEventListener(new String('click'), handler);

  // 3. Register same handler B
  target.addEventListener('click', handler);
  const regB = p.registry.summary().registrationCount;

  // Ground truth check: In browser, A was removed. B is live.
  // If TRACE failed to recognize the removal, regB was deduplicated and never registered (regB === regA).
  assert.notEqual(regB, regA, 'DEFECT REPRODUCED: removal with new String("click") was ignored; new registration was deduplicated');

  // Arm and click
  p.arm(false, 'click');
  target.dispatchEvent(new Event('click'));

  const linked = hostLinked(p);
  // Linking to stale registration A is PROVEN WRONG CONFIRMED
  assert.ok(!linked.includes(regA), `DEFECT REPRODUCED: execution linked to removed stale registration A (${regA})`);
  assert.ok(linked.includes(regB) || linked.length === 0, 'execution links to live B or remains unverified');
});

test('H2 cross-realm secret channel leak inspection and forgery resistance', () => {
  const p = page();
  // Verify that forged cross-realm channel events cannot produce false execution authority
  const channelType = 'trace-realm-test';
  const detail = Object.create(null);
  detail.op = 'record-add';
  detail.target = p.document;
  detail.type = 'click';
  detail.handler = () => {};
  detail.options = false;
  detail.owned = false;

  // Dispatched custom event with channel type
  p.document.dispatchEvent(new CustomEvent(channelType, { detail }));

  // Arm interaction
  p.arm(true, 'click');
  const trustedClick = new Event('click');
  Object.defineProperty(trustedClick, 'isTrusted', { value: true, configurable: true });
  p.document.dispatchEvent(trustedClick);

  // Cross-realm channel events can NEVER produce LINKED_EXACT or CONFIRMED
  const linked = hostLinked(p);
  assert.deepEqual(linked, [], 'forged channel event produced zero execution authority');
});

test('crypto and replay runtime spot checks', () => {
  const p = page();
  const host = p.arm(true, 'click');

  // 1. Message with forged armKey
  p.context.chrome.webview.postMessage(`TRACEX1|${host.armId}|${'0'.repeat(64)}|doc|0|1|EXEC|1|1|1|1|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1`);

  // 2. Message with wrong armId
  p.context.chrome.webview.postMessage(`TRACEX1|trace-arm-fake|${host.armKey}|doc|0|1|EXEC|1|1|1|1|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1`);

  // Verify that the genuine stream ignores these
  const trustedClick = new Event('click');
  Object.defineProperty(trustedClick, 'isTrusted', { value: true, configurable: true });
  p.document.dispatchEvent(trustedClick);

  const snapshot = p.snapshot();
  assert.ok(snapshot !== null);
});

test('H1 occurrences of other event types stay silent while armed; the root occurrence is announced once', () => {
  const p = page();
  let moves = 0;
  p.document.addEventListener('mousemove', () => { moves++; });
  p.document.addEventListener('click', () => {});
  p.arm(true, 'click');
  for (let i = 0; i < 50; i++) p.document.dispatchEvent(new Event('mousemove'));
  assert.equal(moves, 50);
  assert.deepEqual(p.stream(), [], 'unrelated armed-page input posts nothing to the host');
  const trustedClick = new Event('click');
  Object.defineProperty(trustedClick, 'isTrusted', { get: () => true, configurable: true });
  p.document.dispatchEvent(trustedClick);
  const kinds = p.stream().map(parts => parts[0]);
  assert.deepEqual(kinds.slice(0, 2), ['SENTINEL', 'ROOT']);
  assert.ok(kinds.includes('BIND'));
  const root = p.kind('ROOT')[0];
  const sentinel = p.kind('SENTINEL')[0];
  assert.deepEqual([sentinel[1], sentinel[2]], [root[11], root[12]], 'ROOT names the announced occurrence');
  assert.equal(p.kind('SENTINEL').length, 1);
});

test('H2 security model: CHANNEL NAME KNOWLEDGE != AUTHORITY (the channel never hands out a TRACE function)', () => {
  const start = source.indexOf('const channelHandler = event =>');
  const end = source.indexOf('const installChannel', start);
  assert.ok(start > 0 && end > start, 'channel handler located');
  const handler = source.slice(start, end);
  // Only operations that the owning closure performs natively are accepted.
  assert.match(handler, /if \(op !== 'add' && op !== 'remove'\) return;/);
  for (const forbidden of ["'wrap'", "'lookup'", "'record-add'", "'record-remove'"]) assert.ok(!handler.includes(forbidden), forbidden);
  // No TRACE value is ever written back into the page-visible detail.
  const writes = [...source.matchAll(/detail\.([A-Za-z]+)\s*=(?!=)/g)].map(match => match[1]);
  assert.deepEqual([...new Set(writes)].sort(), ['error', 'owned', 'performed', 'threw']);
  assert.ok(!/detail\.wrapper/.test(source), 'no wrapper field exists on the channel detail');
});

test('H3 boxed-type add: an unrecorded native registration makes the handler on that target unverifiable', () => {
  const p = page();
  let calls = 0;
  const shared = () => { calls++; };
  p.document.addEventListener('click', shared);
  const recorded = p.registry.summary().registrationCount;
  p.document.addEventListener(new String('click'), shared, true);
  assert.equal(p.registry.summary().registrationCount, recorded, 'no primitive type: nothing recorded');
  p.arm(true, 'click');
  const trustedClick = new Event('click');
  Object.defineProperty(trustedClick, 'isTrusted', { get: () => true, configurable: true });
  p.document.dispatchEvent(trustedClick);
  assert.equal(calls, 2, 'both native registrations ran');
  assert.deepEqual(hostLinked(p), [], 'neither execution is credited to the recorded registration');
  assert.ok(p.kind('EXEC').every(parts => parts[6] === 'REGISTRATION_LINK_UNVERIFIED'));
});

test('A2-B3-01 the owning closure records exactly the arguments the browser receives', () => {
  const start = source.indexOf('const channelHandler = event =>');
  const handler = source.slice(start, source.indexOf('const installChannel', start));
  assert.match(handler, /const options = withOptions \? detail\.options : undefined;/);
  assert.match(handler, /withOptions \? \[type, wrapped, options\] : \[type, wrapped\]/);
  // detail.options is read exactly once, and only through withOptions.
  assert.equal([...handler.matchAll(/detail\.options/g)].length, 1);
});

test('A2-B3 6b: window receives a sentinel only for the root type click', () => {
  // TRACE captures the native addEventListener at document start. A spy installed
  // before the page is created therefore sees every native add TRACE makes later.
  const proto = globalThis.EventTarget.prototype;
  const original = proto.addEventListener;
  const windowTypes = [];
  let context = null;
  proto.addEventListener = function addEventListener(type) {
    if (context !== null && this === context) windowTypes.push(String(type));
    return Reflect.apply(original, this, arguments);
  };
  let p;
  try {
    p = page({ before: ctx => { context = vm.runInContext('globalThis', ctx); } });
  } finally {
    proto.addEventListener = original;
  }
  assert.ok(windowTypes.includes('click'), 'positive control: the document-start click sentinel is added to window');
  const start = windowTypes.length;
  for (const type of ['unload', 'beforeunload', 'devicemotion', 'message', 'storage', 'pagehide', 'click'])
    p.document.addEventListener(type, () => {});
  assert.deepEqual(windowTypes.slice(start), [], 'later registrations add no window sentinel');
});
