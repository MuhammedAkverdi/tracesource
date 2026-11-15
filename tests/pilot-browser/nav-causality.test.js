// V12.7 NAV (Yol 3) — dilim 2: form submit ve `<a href>` navigasyon karar grameri
// ile HOST-AUTHENTICATED belge başında kurulan tanığın fact toplama davranışı.
//
// Gramer saf ve tablo tabanlıdır. Tanık vm içinde sahte bir DOM ile koşturulur;
// gerçek tarayıcı default-action semantiğinin kanıtı NAV-CDP-PROBE deney 1+2'dedir
// ve canlı eşleşme host A7-NAV + WebView2 self-test'tedir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { page as a2Page, hostLinked } from './a2-harness.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const grammarPath = resolve(here, '../../pilot/browser/src/TraceBrowser/Trace/nav-causality.js');
const grammar = require(grammarPath);
const grammarSource = readFileSync(grammarPath, 'utf8');
const witnessSource = readFileSync(resolve(here, '../../pilot/browser/src/TraceBrowser/Trace/nav-witness.js'), 'utf8');
const S = grammar.STATUS;

// --------------------------------------------------------------- gramer: pozitif
const linkFacts = over => ({
  kind: 'LINK_NAV', isTopFrame: true, isTrusted: true, defaultPrevented: false,
  witnessComplete: true, shadowClosed: false, epochStable: true, streamGap: false, ambiguous: false,
  link: { hrefPath: '/logout', hrefSecure: true, hrefTampered: false, target: null, download: false, crossOrigin: false, hashOnly: false, ...over }
});
const formFacts = over => ({
  kind: 'FORM_NATIVE', isTopFrame: true, isTrusted: true, defaultPrevented: false,
  witnessComplete: true, shadowClosed: false, epochStable: true, streamGap: false, ambiguous: false,
  form: { actionPath: '/login', actionSecure: true, method: 'POST', enctype: 'application/x-www-form-urlencoded', target: null, crossOrigin: false, submitter: null, implicitSubmitControlCount: 1, ...over }
});
const submitter = over => ({ sameForm: true, disabled: false, formMethod: null, formEnctype: null, formTarget: null, formAction: null, formActionCrossOrigin: false, ...over });

const positives = [
  ['link GET', linkFacts({}), S.CONFIRMED, 'GET', '/logout'],
  ['form GET', formFacts({ actionPath: '/search', method: 'GET' }), S.CONFIRMED, 'GET', '/search'],
  ['form POST', formFacts({ actionPath: '/login', method: 'POST' }), S.CONFIRMED, 'POST', '/login'],
  ['form method yok = GET', formFacts({ actionPath: '/search', method: null }), S.CONFIRMED, 'GET', '/search'],
  ['form submitter POST', formFacts({ actionPath: '/cart', method: 'POST', submitter: submitter({}), implicitSubmitControlCount: 2 }), S.CONFIRMED, 'POST', '/cart'],
  ['formaction override', formFacts({ actionPath: '/cart', method: 'POST', submitter: submitter({ formAction: 'http://localhost/x/override', formActionPath: '/override', formActionSecure: true }) }), S.CONFIRMED, 'POST', '/override'],
  ['formmethod override', formFacts({ actionPath: '/cart', method: 'GET', submitter: submitter({ formMethod: 'POST' }) }), S.CONFIRMED, 'POST', '/cart'],
  ['Enter-implicit tek kontrol', formFacts({ actionPath: '/search', method: 'GET', submitter: null, implicitSubmitControlCount: 1 }), S.CONFIRMED, 'GET', '/search'],
  ['trailing slash', linkFacts({ hrefPath: '/logout/' }), S.CONFIRMED, 'GET', '/logout/']
];

// --------------------------------------------------------------- gramer: negatif
const negatives = [
  ['witness discontinuity', linkFacts({}), S.WITNESS, { witnessComplete: false }],
  ['closed shadow', linkFacts({}), S.SHADOW, { shadowClosed: true }],
  ['stream gap', linkFacts({}), S.GAP, { streamGap: true }],
  ['ambiguous', formFacts({}), S.AMBIGUOUS, { ambiguous: true }],
  ['iframe/child frame', linkFacts({}), S.FRAME, { isTopFrame: false }],
  ['synthetic isTrusted=false', linkFacts({}), S.TRUST, { isTrusted: false }],
  ['epoch değişimi', linkFacts({}), S.EPOCH, { epochStable: false }],
  ['preventDefault', linkFacts({}), S.CANCELLED, { defaultPrevented: true }],
  ['link target=_blank', linkFacts({ target: '_blank' }), S.TARGET, {}],
  ['link target=_top', linkFacts({ target: '_top' }), S.TARGET, {}],
  ['download', linkFacts({ download: true }), S.DOWNLOAD, {}],
  ['cross-origin', linkFacts({ crossOrigin: true }), S.CROSS_ORIGIN, {}],
  ['hash-only', linkFacts({ hashOnly: true }), S.HASH_ONLY, {}],
  ['href tamper (neg_c)', linkFacts({ hrefTampered: true }), S.TAMPER, {}],
  ['unsafe href yolu', linkFacts({ hrefPath: null, hrefSecure: false }), S.ROUTE, {}],
  ['form multipart', formFacts({ enctype: 'multipart/form-data' }), S.ENCTYPE, {}],
  ['form method unsupported', formFacts({ method: 'PUT' }), S.METHOD, {}],
  ['form target=_blank', formFacts({ target: '_blank' }), S.TARGET, {}],
  ['submitter farklı form', formFacts({ submitter: submitter({ sameForm: false }) }), S.SUBMITTER, {}],
  ['submitter disabled', formFacts({ submitter: submitter({ disabled: true }) }), S.SUBMITTER, {}],
  ['implicit iki kontrol belirsiz', formFacts({ submitter: null, implicitSubmitControlCount: 2 }), S.IMPLICIT, {}],
  ['formaction cross-origin', formFacts({ submitter: submitter({ formAction: 'http://evil/x', formActionPath: '/x', formActionSecure: false, formActionCrossOrigin: true }) }), S.CROSS_ORIGIN, {}],
  ['bilinmeyen kind', linkFacts({}), S.MALFORMED, { kind: 'SETLOCATION' }]
];

test('NAV grameri pozitifleri birebir CONFIRMED eder', () => {
  for (const [name, facts, status, method, path] of positives) {
    const d = grammar.decide(facts);
    assert.equal(d.status, status, name);
    assert.equal(d.method, method, name);
    assert.equal(d.path, path, name);
  }
});

test('NAV grameri her negatif/wrong saldırısında fail-closed olur', () => {
  for (const [name, base, status, over] of negatives) {
    const facts = { ...base, ...over };
    const d = grammar.decide(facts);
    assert.equal(d.status, status, name);
    assert.equal(d.method, null, name);
    assert.equal(d.path, null, name);
  }
});

test('decide hiçbir zaman CONFIRMED dışında method/path döndürmez', () => {
  const all = [...positives.map(p => p[1]), ...negatives.map(n => ({ ...n[1], ...n[3] }))];
  for (const facts of all) {
    const d = grammar.decide(facts);
    if (d.status !== S.CONFIRMED) { assert.equal(d.method, null); assert.equal(d.path, null); }
    else assert.ok(typeof d.path === 'string' && d.path.startsWith('/'));
  }
});

test('normalizePath yalnız güvenli same-origin yolu üretir ve query/hash gizler', () => {
  const n = grammar.normalizePath('http://localhost:5000/cart/?x=1#top');
  assert.equal(n.path, '/cart/');
  assert.equal(n.hasQuery, true);
  assert.equal(n.hasHash, true);
  assert.equal(grammar.normalizePath('javascript:alert(1)'), null);
  assert.equal(grammar.normalizePath('http://localhost//x'), null);
  assert.equal(grammar.normalizePath('http://localhost/a%20b'), null);
  assert.equal(grammar.normalizePath('/relative'), null);
  assert.equal(grammar.normalizePath(''), null);
  assert.equal(grammar.decide(null).status, S.MALFORMED);
  assert.equal(grammar.decide({ kind: 'NOPE' }).status, S.MALFORMED);
});

// ------------------------------------------------------------------- tanık (vm)
const CAP = 'a1'.repeat(32);
const ARM_KEY = 'b2'.repeat(32);
const DOC = 'c3'.repeat(16);
const ARM_ID = 'trace-arm-' + 'd4'.repeat(16);
const hmac = message => createHmac('sha256', Buffer.from(CAP, 'hex')).update(message, 'ascii').digest('hex');

class FakeEvent {
  constructor(type, opts = {}) {
    this._type = type; this._trusted = opts.trusted !== false;
    this._target = opts.target || null; this._path = opts.path || (opts.target ? [opts.target] : []);
    this._prevented = false;
  }
  get type() { return this._type; }
  get isTrusted() { return this._trusted; }
  get target() { return this._target; }
  get defaultPrevented() { return this._prevented; }
  get returnValue() { return !this._prevented; }
  set returnValue(value) { if (value === false) this._prevented = true; }
  composedPath() { return this._path; }
  preventDefault() { this._prevented = true; }
}
const originalPreventDefault = FakeEvent.prototype.preventDefault;
class FakeTarget {
  addEventListener(type, fn) { (this._l || (this._l = {}))[type] = fn; }
  removeEventListener() {}
  dispatchEvent(event) {
    const fn = this._l && this._l[event.type];
    if (fn) fn.call(this, event);
    return true;
  }
  getRootNode() { return this; }
}
const nativeModelDispatch = FakeTarget.prototype.dispatchEvent;
class FakeNode { getRootNode() { return this; } }
class FakeElement extends FakeNode {
  constructor(tag, attrs = {}) { super(); this._tag = tag; this._attrs = attrs; }
  get localName() { return this._tag; }
  getAttribute(name) { return this._attrs[name] ?? null; }
}
class FakeButton extends FakeElement {
  constructor(form, attrs = {}) { super('button', attrs); this._form = form; }
  get form() { return this._form; }
  get type() { return this._attrs.type ?? 'submit'; }
  get disabled() { return this._attrs.disabled === true; }
  get formAction() { return new URL(this._attrs.formaction ?? '', 'http://localhost:5000/current').href; }
  get formMethod() { return this._attrs.formmethod ?? ''; }
  get formEnctype() { return this._attrs.formenctype ?? ''; }
  get formTarget() { return this._attrs.formtarget ?? ''; }
  get name() { return this._attrs.name ?? ''; }
  get value() { return this._attrs.value ?? ''; }
}
class FakeAnchor extends FakeElement {
  constructor(href, opts = {}) { super('a', opts.download === undefined ? {} : { download: opts.download }); this._href = href; this._target = opts.target || ''; }
  get href() { return this._href; }
  get target() { return this._target; }
}
// Native accessor model: a collection brands its entries as input controls while
// preserving every raw type/disabled counterexample (including undefined/throw).
class FakeInput extends FakeElement {
  constructor(fields) { super('input'); this._controlFields = fields; }
  get type() { if (!(this instanceof FakeInput)) throw new TypeError('brand'); return this._controlFields.type; }
  get form() { return this._controlFields.form ?? null; }
  get disabled() { if (!(this instanceof FakeInput)) throw new TypeError('brand'); return this._controlFields.disabled; }
}
class FakeCollection {
  constructor(rows) { this._rows = rows; }
  get length() { if (!(this instanceof FakeCollection)) throw new TypeError('brand'); return this._rows.length; }
  item(index) { if (!(this instanceof FakeCollection)) throw new TypeError('brand'); const row = this._rows[index];
    return row instanceof FakeElement || row === null || typeof row !== 'object' ? row : new FakeInput(row); }
  push(row) { return this._rows.push(row); }
}
class FakeForm extends FakeElement {
  constructor(action, opts = {}) {
    super('form'); this._action = action; this._method = opts.method || 'get';
    this._enctype = opts.enctype || 'application/x-www-form-urlencoded'; this._target = opts.target || '';
    this.elements = opts.elements || [];
  }
  get action() { return this._action; }
  get elements() { return new FakeCollection(this._elements); }
  set elements(rows) { this._elements = rows; }
  get method() { return this._method; }
  get enctype() { return this._enctype; }
  get target() { return this._target; }
  submit() {} requestSubmit() {}
}
class FakeSubmitEvent extends FakeEvent { constructor(opts) { super('submit', opts); this._submitter = opts.submitter || null; } get submitter() { return this._submitter; } }

function page({ deferred = false, nativeProof = false, seal = true } = {}) {
  const document = new FakeTarget();
  document.readyState = 'loading';
  // Model native stack cardinality explicitly. Real V8/default-action evidence
  // is tested by the independent WebView2 fixture, never by this fake DOM.
  function StackError() {}
  StackError.stackTraceLimit = 10;
  StackError.captureStackTrace = holder => Object.defineProperty(holder, 'stack', {
    get: () => StackError.prepareStackTrace(null, new Array(context._scriptFrames || 0))
  });
  const context = {
    Error: StackError,
    EventTarget: FakeTarget, Event: FakeEvent, HTMLAnchorElement: FakeAnchor, HTMLFormElement: FakeForm, HTMLButtonElement: FakeButton, HTMLInputElement: FakeInput, HTMLCollection: FakeCollection,
    SubmitEvent: FakeSubmitEvent, Element: FakeElement, Node: FakeNode, ShadowRoot: class {},
    document, performance: { now: () => 1 }, setTimeout: fn => { if (nativeProof) context._timers.push(fn); else fn(); return 0; }, queueMicrotask: fn => deferred || nativeProof ? context._tasks.push(fn) : fn(), URL,
    location: { origin: 'http://localhost:5000', pathname: '/cart/' },
    chrome: { webview: { postMessage: m => { context._messages.push(m); } } }, _messages: [], _tasks: [], _timers: [], _mutations: []
  };
  if (nativeProof) context.MutationObserver = class {
    constructor(callback) { this.callback = callback; }
    observe() {}
    takeRecords() { return context._mutations.splice(0); }
  };
  context.History = class { pushState() {} replaceState() {} go() {} back() {} forward() {} };
  context.KeyboardEvent = class extends FakeEvent { get key() { return 'Enter'; } get repeat() { return false; } };
  context.top = context; context.window = context; context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(grammarSource, context);
  vm.runInContext(witnessSource.replace('@@TRACE_HOST_CAPABILITY@@', CAP), context);
  if (nativeProof && seal) assert.equal(context.__traceNavWitness.sealInstallation(hmac('nav-install')), 'SEALED');
  return context;
}
const fieldOf = (ctx, index) => {
  const message = ctx._messages.find(m => m.includes('|FACT|'));
  if (!message) return null;
  return message.split('|')[7 + index];
};
const arm = (ctx, id, kind, over = {}) => {
  const auth = over.auth !== undefined ? over.auth : hmac(`navarm|${id}|${ARM_KEY}|${kind}`);
  return ctx.__traceNavWitness.arm(id, ARM_KEY, kind, auth, over.document || DOC, over.epoch !== undefined ? over.epoch : 0);
};
const clickAnchor = (ctx, anchor, opts = {}) => {
  ctx.document.dispatchEvent(new FakeEvent('pointerdown', { target: anchor }));
  const click = new FakeEvent('click', { target: anchor, path: [anchor], trusted: opts.trusted });
  if (opts.preventDefault) click.preventDefault();
  ctx.document.dispatchEvent(click);
};
const submitForm = (ctx, form, event) => ctx.document.dispatchEvent(event || new FakeSubmitEvent({ target: form, path: [form] }));

// These inspect witness bytes only. Trusted browser behavior is proved by the
// separate WebView2 fixture, never by this deterministic DOM model.
for (const attack of ['baseline', 'mutation', 'transient-method', 'formaction', 'formmethod', 'expired-task',
  'script-caller', 'synthetic-click', 'different-submitter', 'requestSubmit', 'dispatchEvent', 'hook-tamper']) {
  test('native root witness: ' + attack, () => {
    const ctx = page({ nativeProof: true });
    arm(ctx, ARM_ID, 'FORM_NATIVE');
    const form = new ctx.HTMLFormElement('http://localhost:5000/target', { method: 'post' });
    const button = new ctx.HTMLButtonElement(form);
    if (attack === 'synthetic-click') ctx.document.dispatchEvent(new FakeEvent('click', { target: button, trusted: false }));
    else nativeModelDispatch.call(ctx.document, new FakeEvent('click', { target: button, path: [button] }));
    if (attack === 'mutation') ctx._mutations.push({ type: 'attributes' });
    if (attack === 'transient-method') { form._method = 'get'; form._method = 'post'; ctx._mutations.push({ type: 'attributes' }); }
    if (attack === 'formaction') button._attrs.formaction = '/target';
    if (attack === 'formmethod') button._attrs.formmethod = 'post';
    if (attack === 'expired-task') for (const timer of ctx._timers) timer();
    if (attack === 'script-caller') ctx._scriptFrames = 1;
    if (attack === 'requestSubmit') form.requestSubmit();
    if (attack === 'dispatchEvent') ctx.document.dispatchEvent(new FakeEvent('custom', { target: button }));
    if (attack === 'hook-tamper') Object.defineProperty(ctx.HTMLFormElement.prototype, 'submit', { configurable: true, writable: true, value() {} });
    const submitter = attack === 'different-submitter' ? new ctx.HTMLButtonElement(form) : button;
    nativeModelDispatch.call(ctx.document, new FakeSubmitEvent({ target: form, submitter }));
    const fields = [fieldOf(ctx, 29), fieldOf(ctx, 30), fieldOf(ctx, 31)];
    if (attack === 'baseline') assert.deepEqual(fields, ['click', '1', '1']);
    else assert.equal(fields[1], '0');
  });
}

test('native root installation seal requires authentication and refuses replay', () => {
  const ctx = page();
  assert.equal(ctx.__traceNavWitness.sealInstallation('0'.repeat(64)), 'REFUSED');
  assert.equal(ctx.__traceNavWitness.sealInstallation(hmac('nav-install')), 'SEALED');
  assert.equal(ctx.__traceNavWitness.sealInstallation(hmac('nav-install')), 'REFUSED');
});

for (const terminal of [false, true]) test('native root Enter window expires at trusted keyup=' + terminal, () => {
  const ctx = page({ nativeProof: true }); arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/target', { method: 'post' });
  const input = new ctx.HTMLInputElement({ type: 'text', form });
  const button = new ctx.HTMLButtonElement(form);
  nativeModelDispatch.call(ctx.document, new ctx.KeyboardEvent('keydown', { target: input }));
  if (terminal) nativeModelDispatch.call(ctx.document, new ctx.KeyboardEvent('keyup', { target: input }));
  nativeModelDispatch.call(ctx.document, new FakeSubmitEvent({ target: form, submitter: button }));
  assert.equal(fieldOf(ctx, 29), 'Enter');
  assert.equal(fieldOf(ctx, 30), terminal ? '0' : '1');
});

test('native root cannot use an unsealed hook installation', () => {
  const ctx = page({ nativeProof: true, seal: false }); arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/target');
  const button = new ctx.HTMLButtonElement(form);
  nativeModelDispatch.call(ctx.document, new FakeEvent('click', { target: button, path: [button] }));
  nativeModelDispatch.call(ctx.document, new FakeSubmitEvent({ target: form, submitter: button }));
  assert.equal(fieldOf(ctx, 30), '0');
});

// FACT alan sırası: 0 kind 1 trusted 2 prevented 3 witnessComplete 4 shadowClosed
// 5 topFrame 6 ambiguous 7 epochStable 8 hrefPath 9 hrefTampered 10 targetOk 11 download
// 12 crossOrigin 13 hashOnly 14 actionPath ... 27 submitterName 28 submitterValueDigest.

test('tanık: borrowed scripted submit caller realm farkından bağımsız reddedilir', () => {
  for (const count of [0, 1, 64]) {
    const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
    ctx._scriptFrames = count;
    const form = new FakeForm('http://localhost:5000/target');
    submitForm(ctx, form, new FakeSubmitEvent({ target: form, submitter: new FakeButton(form) }));
    assert.equal(fieldOf(ctx, 6), count > 0 ? '1' : '0');
    assert.equal(Object.hasOwn(ctx.Error, 'prepareStackTrace'), false);
    assert.equal(ctx.Error.stackTraceLimit, 10);
  }
});

test('tanık: page stack formatter çalışmaz; kilitli formatter fail-closed', () => {
  for (const locked of [false, true]) {
    const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
    let called = 0;
    const formatter = () => { called++; return 0; };
    Object.defineProperty(ctx.Error, 'prepareStackTrace', { configurable: !locked, value: formatter });
    ctx._scriptFrames = 1;
    const form = new FakeForm('http://localhost:5000/target');
    submitForm(ctx, form, new FakeSubmitEvent({ target: form, submitter: new FakeButton(form) }));
    assert.equal(fieldOf(ctx, 6), '1');
    assert.equal(called, 0);
    assert.equal(ctx.Error.prepareStackTrace, formatter);
    assert.equal(ctx.Error.stackTraceLimit, 10);
  }
});

test('tanık: uygulanabilir native getter yokluğu false kanıtına dönüşmez', () => {
  for (const [prototype, property, field] of [[FakeSubmitEvent.prototype, 'submitter', 19],
    [FakeEvent.prototype, 'defaultPrevented', 2], [FakeButton.prototype, 'disabled', 21]]) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
    try {
      delete prototype[property];
      const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
      const form = new FakeForm('http://localhost:5000/target');
      submitForm(ctx, form, new FakeSubmitEvent({ target: form, submitter: new FakeButton(form) }));
      assert.equal(fieldOf(ctx, field), '-', property);
    } finally { Object.defineProperty(prototype, property, descriptor); }
  }
});

test('tanık: HMAC arm ve ACK; trusted link click FACT üretir', () => {
  const ctx = page();
  const ack = arm(ctx, ARM_ID, 'LINK_NAV');
  assert.ok(ack.startsWith('ACK|' + DOC + '|0|'));
  assert.equal(ack.split('|')[4], hmac(`navack|${ARM_ID}|${ARM_KEY}|${DOC}|0|LINK_NAV|` + ack.split('|')[3]));
  const anchor = new ctx.HTMLAnchorElement('http://localhost:5000/logout');
  clickAnchor(ctx, anchor);
  assert.equal(fieldOf(ctx, 0), 'LINK_NAV');
  assert.equal(fieldOf(ctx, 1), '1');
  assert.equal(fieldOf(ctx, 2), '0');
  assert.equal(fieldOf(ctx, 5), '1');
  assert.equal(fieldOf(ctx, 8), '/logout');
  assert.equal(fieldOf(ctx, 9), '0');
  assert.equal(ctx._messages.filter(m => m.includes('|FACT|')).length, 1);
});

test('tanık: yanlış HMAC ve replay reddedilir', () => {
  const ctx = page();
  assert.equal(arm(ctx, ARM_ID, 'LINK_NAV', { auth: 'f'.repeat(64) }), 'REFUSED|AUTH');
  assert.ok(arm(ctx, ARM_ID, 'LINK_NAV').startsWith('ACK|'));
  assert.equal(arm(ctx, ARM_ID, 'LINK_NAV'), 'REFUSED|REPLAY');
});

test('tanık: pointerdown ile click arası href tahrifi (neg_c) işaretlenir', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'LINK_NAV');
  const anchor = new ctx.HTMLAnchorElement('http://localhost:5000/declared');
  ctx.document.dispatchEvent(new FakeEvent('pointerdown', { target: anchor }));
  anchor._href = 'http://localhost:5000/tampered';
  ctx.document.dispatchEvent(new FakeEvent('mousedown', { target: anchor }));
  ctx.document.dispatchEvent(new FakeEvent('click', { target: anchor, path: [anchor] }));
  assert.equal(fieldOf(ctx, 9), '1');
  assert.equal(fieldOf(ctx, 8), '/tampered');
});

test('tanık: fresh pointerdown replaces stale precursor while an empty download attribute blocks navigation', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'LINK_NAV');
  const anchor = new ctx.HTMLAnchorElement('http://localhost:5000/old', { download: '' });
  ctx.document.dispatchEvent(new FakeEvent('pointerdown', { target: anchor }));
  anchor._href = 'http://localhost:5000/new';
  clickAnchor(ctx, anchor);
  assert.equal(fieldOf(ctx, 9), '0');
  assert.equal(fieldOf(ctx, 11), '1');
});

test('tanık: preventDefault (neg_d) senkron CANCEL düzeltmesi yayınlar', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'LINK_NAV');
  const anchor = new ctx.HTMLAnchorElement('http://localhost:5000/logout');
  const click = new FakeEvent('click', { target: anchor, path: [anchor] });
  ctx.document.dispatchEvent(new FakeEvent('pointerdown', { target: anchor }));
  ctx.document.dispatchEvent(click);
  assert.equal(fieldOf(ctx, 2), '0');
  // Capture'dan sonra (dispatch sırasında/sonrasında) bir listener iptal ederse hook senkron düzeltir.
  click.preventDefault();
  assert.ok(ctx._messages.some(m => m.split('|')[6] === 'CANCEL'));
});

for (const [name, cancel] of [
  ['borrowed native preventDefault', event => originalPreventDefault.call(event)],
  ['legacy returnValue=false', event => { event.returnValue = false; }]
]) test('F01 tanık: native getter observes ' + name + ' without the local hook', () => {
  const ctx = page({ deferred: true }); arm(ctx, ARM_ID, 'LINK_NAV');
  const anchor = new FakeAnchor('http://localhost:5000/target');
  const event = new FakeEvent('click', { target: anchor, path: [anchor] });
  ctx.document.dispatchEvent(event);
  cancel(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(ctx._messages.some(m => m.includes('|CANCEL|')), false);
  ctx._tasks.splice(0).forEach(fn => fn());
  assert.equal(ctx._messages.filter(m => m.includes('|CANCEL|')).length, 1);
});

test('F01/F06 stale checkpoint cannot cancel the next arm; each arm has sequence 1..3', () => {
  const ctx = page({ deferred: true });
  const anchor = new FakeAnchor('http://localhost:5000/target');
  for (const [index, id] of [ARM_ID, 'trace-arm-' + 'e5'.repeat(16), 'trace-arm-' + 'e6'.repeat(16)].entries()) {
    arm(ctx, id, 'LINK_NAV');
    const event = new FakeEvent('click', { target: anchor, path: [anchor] });
    ctx.document.dispatchEvent(event);
    if (index === 0) originalPreventDefault.call(event);
    assert.deepEqual(ctx._messages.filter(m => m.includes('|' + id + '|')).map(m => Number(m.split('|')[5])), [1, 2, 3]);
  }
  ctx._tasks.splice(0).forEach(fn => fn());
  assert.equal(ctx._messages.some(m => m.includes('|CANCEL|')), false);
});

test('F04 page join/split/toUpperCase cannot forge authenticated fields', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'LINK_NAV');
  vm.runInContext(`Array.prototype.join=()=>'/forged';String.prototype.split=()=>['','forged'];String.prototype.toUpperCase=()=> 'POST';`, ctx);
  clickAnchor(ctx, new FakeAnchor('http://localhost:5000/target'));
  assert.equal(fieldOf(ctx, 8), '/target');
  assert.equal(ctx._messages.filter(m => m.includes('|FACT|')).length, 1);
});

test('F04 captured URL getters ignore later prototype and RegExp tampering', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'LINK_NAV');
  const saved = Object.getOwnPropertyDescriptor(URL.prototype, 'pathname');
  try {
    Object.defineProperty(URL.prototype, 'pathname', { configurable: true, get: () => '/forged' });
    vm.runInContext(`RegExp.prototype.test=()=>true;`, ctx);
    clickAnchor(ctx, new FakeAnchor('http://localhost:5000/target'));
    assert.equal(fieldOf(ctx, 8), '/target');
  } finally { Object.defineProperty(URL.prototype, 'pathname', saved); }
});

test('tanık: synthetic (isTrusted=false) TRUST fact işaretler', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'LINK_NAV');
  const anchor = new ctx.HTMLAnchorElement('http://localhost:5000/logout');
  clickAnchor(ctx, anchor, { trusted: false });
  assert.equal(fieldOf(ctx, 1), '0');
});

test('tanık: native form submit POST submitter adı ve güvenli yolu taşır', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/login', { method: 'post' });
  const button = new ctx.HTMLButtonElement(form, { name: 'LoginButton', value: 'SignIn' });
  submitForm(ctx, form, new ctx.SubmitEvent({ target: form, path: [form], submitter: button }));
  assert.equal(fieldOf(ctx, 0), 'FORM_NATIVE');
  assert.equal(fieldOf(ctx, 14), '/login');
  assert.equal(fieldOf(ctx, 15), 'POST');
  assert.equal(fieldOf(ctx, 19), '1');
  assert.equal(fieldOf(ctx, 27), 'LoginButton');
  assert.equal(fieldOf(ctx, 28), hmac('navsv|SignIn'));
});

test('tanık: absent formaction uses form action; present relative override uses native resolved getter', () => {
  for (const [attrs, action] of [[{}, '-'], [{ formaction: '/override', formmethod: 'post' }, '/override']]) {
    const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
    const form = new ctx.HTMLFormElement('http://localhost:5000/login', { method: 'post' });
    const button = new ctx.HTMLButtonElement(form, attrs);
    Object.defineProperty(button, 'formAction', { value: 'http://localhost:5000/forged' });
    Object.defineProperty(button, 'value', { value: 'SECRET_FORGED' });
    submitForm(ctx, form, new ctx.SubmitEvent({ target: form, path: [form], submitter: button }));
    assert.equal(fieldOf(ctx, 24), action);
    assert.equal(ctx._messages.some(m => m.includes('SECRET_FORGED') || m.includes('/forged')), false);
  }
});
test('tanık: page replacement of global grammar and URL cannot change captured route', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'LINK_NAV');
  ctx.__traceNavCausality = { normalizePath: () => ({ path: '/forged', origin: 'http://localhost:5000' }) };
  ctx.URL = class { constructor() { this.pathname = '/forged'; } };
  clickAnchor(ctx, new ctx.HTMLAnchorElement('http://localhost:5000/logout'));
  assert.equal(fieldOf(ctx, 8), '/logout');
});

test('tanık: scripted form.submit (neg_a1/a3) DOM submit olayı üretmez', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/login', { method: 'post' });
  ctx.document.dispatchEvent(new FakeEvent('click', { target: form, path: [form] }));
  assert.equal(ctx._messages.some(m => m.includes('|FACT|')), false);
});

test('tanık: Enter-implicit tek submit kontrolü implicitCount=1', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/search', { method: 'get', elements: [{ type: 'text' }, { type: 'submit', disabled: false }] });
  submitForm(ctx, form, new ctx.SubmitEvent({ target: form, path: [form], submitter: null }));
  assert.equal(fieldOf(ctx, 19), '0');
  assert.equal(fieldOf(ctx, 26), '1');
  assert.equal(fieldOf(ctx, 15), 'GET');
});

test('tanık: closed shadow retargeting shadowClosed=1 (adv_4)', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'LINK_NAV');
  const host = new FakeElement('div');
  const inner = new FakeAnchor('http://localhost:5000/secret');
  inner.getRootNode = () => ({ mode: 'closed' });
  ctx.document.dispatchEvent(new FakeEvent('click', { target: host, path: [inner] }));
  assert.equal(fieldOf(ctx, 4), '1');
});

test('tanık: cross-origin link crossOrigin=1 olur', () => {
  const ctx = page();
  arm(ctx, ARM_ID, 'LINK_NAV');
  const anchor = new ctx.HTMLAnchorElement('http://evil.example/x');
  clickAnchor(ctx, anchor);
  assert.equal(fieldOf(ctx, 12), '1');
});

function navigationA2Page() {
  return a2Page({ navigation: true, before: context => {
    context.URL = URL;
    context.location = { origin: 'http://localhost:5000', pathname: '/cart/' };
  } });
}

test('native form: formtarget override _blank refuses the default document target', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/search');
  const button = new ctx.HTMLButtonElement(form, { formtarget: '_blank' });
  submitForm(ctx, form, new ctx.SubmitEvent({ target: form, path: [form], submitter: button }));
  assert.equal(fieldOf(ctx, 17), '0');
});

test('NAV uygulanabilir boolean kanıtı absent/null ise method/path yayımlamaz', () => {
  for (const base of [linkFacts({}), formFacts({})]) {
    for (const key of ['witnessComplete', 'shadowClosed', 'streamGap', 'ambiguous', 'isTopFrame', 'isTrusted', 'epochStable', 'defaultPrevented']) {
      for (const absent of [undefined, null]) {
        const facts = { ...base, [key]: absent };
        const result = grammar.decide(facts);
        assert.notEqual(result.status, S.CONFIRMED, key);
        assert.equal(result.method, null, key);
        assert.equal(result.path, null, key);
      }
    }
  }
  for (const key of ['sameForm', 'disabled']) {
    for (const absent of [undefined, null])
      assert.notEqual(grammar.decide(formFacts({ submitter: submitter({ [key]: absent }) })).status, S.CONFIRMED, key);
  }
  for (const absent of [undefined, null])
    assert.notEqual(grammar.decide(formFacts({ crossOrigin: absent })).status, S.CONFIRMED);
});

test('NAV tüm uygulanabilir boolean alanları yalnız gerçek ilkel kabul eder', () => {
  const invalid = [undefined, null, {}, [], new Boolean(false), new Proxy({}, {}), 'false', 0,
    vm.runInNewContext('new Boolean(false)'), () => false, Symbol('fixture'), 0n];
  const global = ['witnessComplete', 'shadowClosed', 'streamGap', 'ambiguous', 'isTopFrame', 'isTrusted', 'epochStable', 'defaultPrevented'];
  const scenarios = [
    ...global.map(key => [linkFacts({}), facts => facts, key]),
    ...global.map(key => [formFacts({}), facts => facts, key]),
    ...['hrefSecure', 'hrefTampered', 'download', 'crossOrigin', 'hashOnly'].map(key => [linkFacts({}), facts => facts.link, key]),
    ...['actionSecure', 'crossOrigin'].map(key => [formFacts({}), facts => facts.form, key]),
    ...['sameForm', 'disabled', 'formActionCrossOrigin', 'formActionSecure'].map(key => [formFacts({ submitter: submitter({
      formAction: '/override', formActionPath: '/override', formActionSecure: true }) }), facts => facts.form.submitter, key])
  ];
  for (const [base, target, key] of scenarios) {
    const valid = target(base)[key];
    for (const value of invalid) {
      target(base)[key] = value;
      const decision = grammar.decide(base);
      assert.notEqual(decision.status, S.CONFIRMED, key);
      assert.equal(decision.method, null, key); assert.equal(decision.path, null, key);
    }
    target(base)[key] = valid;
    assert.equal(grammar.decide(base).status, S.CONFIRMED, key);
  }
});

test('NAV eksik opsiyonel alan ile kanıtlı attribute yokluğu ayrıdır', () => {
  for (const [base, target, key] of [
    [linkFacts({}), facts => facts.link, 'target'],
    ...['target', 'method', 'enctype', 'submitter'].map(key => [formFacts({}), facts => facts.form, key]),
    ...['formTarget', 'formMethod', 'formEnctype', 'formAction', 'formActionCrossOrigin'].map(key =>
      [formFacts({ submitter: submitter({}) }), facts => facts.form.submitter, key])
  ]) {
    delete target(base)[key];
    const decision = grammar.decide(base);
    assert.notEqual(decision.status, S.CONFIRMED, key);
    assert.equal(decision.method, null, key); assert.equal(decision.path, null, key);
  }
});

test('native form: two forms in one arm invalidate the first fact', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
  const a = new ctx.HTMLFormElement('http://localhost:5000/search');
  const b = new ctx.HTMLFormElement('http://localhost:5000/search');
  submitForm(ctx, a); submitForm(ctx, b);
  assert.equal(ctx._messages.filter(m => m.includes('|FACT|')).length, 1);
  assert.equal(ctx._messages.filter(m => m.includes('|CANCEL|FORM_NATIVE')).length, 1);
});

test('native form: scripted submission after trusted capture cannot inherit its fact', () => {
  const ctx = page(); arm(ctx, ARM_ID, 'FORM_NATIVE');
  const form = new ctx.HTMLFormElement('http://localhost:5000/search');
  submitForm(ctx, form); form.submit();
  assert.equal(ctx._messages.filter(m => m.includes('|CANCEL|FORM_NATIVE')).length, 1);
});

test('NAV kurulumu A2 envanterine özel dinleyici eklemez; boş etkileşim handler kanıtı kazanmaz', () => {
  const p = navigationA2Page();
  assert.ok(p.context.__traceNavWitness);
  assert.equal(p.registry.summary().registrationCount, 0);
  p.arm();
  p.document.dispatchEvent(new Event('click'));
  p.seal();
  assert.deepEqual(hostLinked(p), []);
  assert.equal(p.kind('EXEC').length, 0);
});

for (const count of [1, 10, 100, 1000]) {
  test(`NAV + A2: ${count} uygulama dinleyicisi her arm'da yalnız kendi kayıtlarına bağlanır`, () => {
    const p = navigationA2Page();
    let calls = 0;
    for (let i = 0; i < count; i++) p.document.addEventListener('click', () => { calls++; });
    assert.equal(p.registry.summary().registrationCount, count);
    const expected = Array.from({ length: count }, (_, i) => i + 1);
    for (let arm = 0; arm < 3; arm++) {
      p.arm();
      p.document.dispatchEvent(new Event('click'));
      p.seal();
      assert.deepEqual(hostLinked(p), expected);
      assert.equal(p.kind('EXEC').length, count);
      assert.equal(p.kind('BIND').length, 1);
      p.registry.executionDisarm(p.current.armId, p.mac('disarm|' + p.current.armId));
    }
    assert.equal(calls, count * 3);
  });
}

test('NAV + A2: daha sonra timer ile dispatch edilen kardeş root otoritesine katılmaz', async () => {
  const p = navigationA2Page();
  const sibling = new p.Target();
  let siblingCalls = 0;
  p.document.addEventListener('click', () => {});
  sibling.addEventListener('click', () => { siblingCalls++; });
  p.arm();
  p.document.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(() => { sibling.dispatchEvent(new Event('click')); resolve(); }, 0));
  p.seal();
  assert.equal(siblingCalls, 1);
  assert.deepEqual(hostLinked(p), [1]);
  assert.equal(p.kind('BIND').length, 1);
  assert.equal(p.kind('ROOT').length, 1);
});
