import {createHmac} from 'node:crypto';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const grammarSource=readFileSync('pilot/browser/src/TraceBrowser/Trace/nav-causality.js','utf8');
const witnessSource=readFileSync('pilot/browser/src/TraceBrowser/Trace/nav-witness.js','utf8');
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
class FakeNode { getRootNode() { return this; } }
class FakeElement extends FakeNode {
  constructor(tag, attrs = {}) { super(); this._tag = tag; this._attrs = attrs; }
  get localName() { return this._tag; }
  getAttribute(name) { return this._attrs[name] ?? null; }
}
class FakeButton extends FakeElement {
  constructor(form, attrs = {}) { super('button', attrs); this._form = form; }
  get form() { return this._form; }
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

function page({ deferred = false } = {}) {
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
    document, performance: { now: () => 1 }, setTimeout: fn => { fn(); return 0; }, queueMicrotask: fn => deferred ? context._tasks.push(fn) : fn(), URL,
    location: { origin: 'http://localhost:5000', pathname: '/cart/' },
    chrome: { webview: { postMessage: m => { context._messages.push(m); } } }, _messages: [], _tasks: []
  };
  context.top = context; context.window = context; context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(grammarSource, context);
  vm.runInContext(witnessSource.replace('@@TRACE_HOST_CAPABILITY@@', CAP), context);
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


export {page,arm,submitForm,fieldOf,FakeForm,FakeButton,FakeSubmitEvent,ARM_ID,originalPreventDefault};
