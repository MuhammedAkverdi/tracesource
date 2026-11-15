// Native-shaped model only. Browser trust/default activation is checked by the
// permanent WebView2 fixtures; no production source is rewritten by this model.
import { createHmac, randomBytes, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { source, PLACEHOLDER } from './a2-harness.mjs';

export function submitPage({ kind = 'button', type = 'submit', registrySource = source } = {}) {
  const listeners = new WeakMap(), events = new WeakMap(), observers = [], timers = [];
  let context, document, windowTarget;
  class NativeEvent {
    constructor(type, options = {}) { events.set(this, { type, trusted: false, phase: 0, target: null, current: null, path: [], prevented: false, ...options }); }
    get type() { return events.get(this).type; }
    get isTrusted() { return events.get(this).trusted; }
    get target() { return events.get(this).target; }
    get currentTarget() { return events.get(this).current; }
    get eventPhase() { return events.get(this).phase; }
    get defaultPrevented() { return events.get(this).prevented; }
    composedPath() { return events.get(this).path; }
    preventDefault() { events.get(this).prevented = true; }
  }
  class UIEvent extends NativeEvent { get detail() { return events.get(this).detail ?? 1; } }
  class MouseEvent extends UIEvent { get button() { return events.get(this).button ?? 0; } }
  class KeyboardEvent extends UIEvent {
    get key() { return events.get(this).key; }
    get isComposing() { return false; } get repeat() { return false; }
    get ctrlKey() { return false; } get altKey() { return false; } get metaKey() { return false; }
  }
  class SubmitEvent extends NativeEvent { get submitter() { return events.get(this).submitter ?? null; } }
  class Target {
    addEventListener(type, callback, options = false) {
      const capture = options === true || !!options?.capture;
      let list = listeners.get(this); if (!list) listeners.set(this, list = []);
      if (!list.some(x => x.type === type && x.callback === callback && x.capture === capture)) list.push({ type, callback, capture });
    }
    removeEventListener(type, callback, options = false) {
      const capture = options === true || !!options?.capture;
      listeners.set(this, (listeners.get(this) ?? []).filter(x => x.type !== type || x.callback !== callback || x.capture !== capture));
    }
    dispatchEvent(event) { return send(this, event, false); }
  }
  class Node extends Target {
    constructor(tag = '', parent = null) { super(); this.tag = tag; this.parent = parent; this.children = []; if (parent) parent.children.push(this); }
    get nodeType() { return this === document ? 9 : 1; }
    get ownerDocument() { return document; }
    get parentNode() { return this.parent; }
    get firstChild() { return this.children[0] ?? null; }
    get nextSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    get isConnected() { return true; }
    getRootNode() { return document; }
  }
  class Element extends Node {
    get localName() { if (!(this instanceof Element)) throw new TypeError('Element required'); return this.tag; }
    get shadowRoot() { return null; }
    get namespaceURI() { return 'http://www.w3.org/1999/xhtml'; }
    hasAttribute() { return false; }
    attachShadow() { return null; }
  }
  class HTMLElement extends Element {}
  class HTMLFormElement extends HTMLElement {
    constructor(parent) { super('form', parent); }
    reset() {} submit() {}
    requestSubmit(submitter = null) { send(this, new SubmitEvent('submit', { submitter }), true); }
  }
  class HTMLButtonElement extends HTMLElement {
    constructor(parent) { super('button', parent); this.buttonType = 'submit'; this.formOwner = parent; this.off = false; }
    get type() { return this.buttonType; } get form() { return this.formOwner; } get disabled() { return this.off; }
  }
  class HTMLInputElement extends HTMLElement {
    constructor(parent) { super('input', parent); this.inputType = 'text'; this.formOwner = parent; this.off = false; this.val = ''; }
    get type() { return this.inputType; } get form() { return this.formOwner; } get disabled() { return this.off; }
    get value() { return this.val; } set value(v) { this.val = v; }
  }
  class HTMLTextAreaElement extends HTMLElement {
    get value() { return ''; } set value(v) {} get form() { return this.parent; }
  }
  class HTMLSelectElement extends HTMLElement {
    get value() { return ''; } set value(v) {}
    get selectedIndex() { return 0; } set selectedIndex(v) {}
  }
  class HTMLOptionElement extends HTMLElement {
    get selected() { return false; } set selected(v) {}
    get defaultSelected() { return false; } set defaultSelected(v) {}
  }
  class HTMLTemplateElement extends HTMLElement { get content() { return null; } }
  class HTMLCollection {
    constructor(nodes) { this.nodes = nodes; }
    get length() { return this.nodes.length; } item(i) { return this.nodes[i] ?? null; }
  }
  class Document extends Node {
    get domain() { return 'localhost'; } set domain(value) {}
    get readyState() { return 'loading'; } get defaultView() { return context; }
    getElementsByTagName(tag) {
      const nodes = []; const visit = node => { for (const child of node.children) { if (tag === '*' || child.tag === tag) nodes.push(child); visit(child); } }; visit(this);
      return new HTMLCollection(nodes);
    }
  }
  class MutationObserver {
    constructor(callback) { this.records = []; observers.push(this); }
    observe() {} disconnect() {} takeRecords() { return this.records.splice(0); }
  }
  function send(target, event, trusted = true) {
    const state = events.get(event), path = []; let node = target;
    while (node) { path.push(node); node = node.parent; } path.push(windowTarget);
    Object.assign(state, { target, trusted, path });
    const invoke = (current, capture, phase) => {
      state.current = current; state.phase = phase;
      for (const x of [...(listeners.get(current) ?? [])]) if (x.type === event.type && x.capture === capture) x.callback.call(current, event);
    };
    try {
      for (let i = path.length - 1; i >= 0; i--) invoke(path[i], true, i === 0 ? 2 : 1);
      for (let i = 0; i < path.length; i++) invoke(path[i], false, i === 0 ? 2 : 3);
      return !state.prevented;
    } finally { state.phase = 0; state.current = null; state.path = []; }
  }
  document = new Document();
  const form = new HTMLFormElement(document), otherForm = new HTMLFormElement(document);
  const input = new HTMLInputElement(form);
  const button = kind === 'input' ? new HTMLInputElement(form) : new HTMLButtonElement(form);
  if (kind === 'input') button.inputType = type; else button.buttonType = type;
  const second = new HTMLButtonElement(form), foreign = new HTMLButtonElement(otherForm);
  const messages = [], capability = randomBytes(32).toString('hex');
  const mac = message => createHmac('sha256', Buffer.from(capability, 'hex')).update(message).digest('hex');
  context = { EventTarget: Target, Event: NativeEvent, UIEvent, MouseEvent, KeyboardEvent, SubmitEvent, Node, Element, HTMLElement,
    HTMLFormElement, HTMLButtonElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLOptionElement, HTMLTemplateElement,
    Document, HTMLCollection, MutationObserver, document, crypto: webcrypto, performance, frames: [],
    setTimeout: callback => { timers.push(callback); }, open() {},
    chrome: { webview: { postMessage: message => messages.push(message) } } };
  context.top = context; context.window = context; context.parent = context;
  Object.defineProperty(context, 'length', { get: () => 0 });
  Object.defineProperty(context, 'opener', { get: () => null });
  vm.createContext(context); windowTarget = vm.runInContext('globalThis', context);
  vm.runInContext(registrySource.replace(PLACEHOLDER, capability), context);
  const registry = context.__traceEventRegistryV2;
  let current;
  function arm(mode = 'interaction') {
    const armId = 'trace-arm-' + randomBytes(16).toString('hex'), armKey = randomBytes(32).toString('hex');
    registry.executionStage(armId, event => { current.captured = event; }, () => false);
    const ack = registry.executionArm(armId, armKey, mac(`arm|${armId}|${armKey}|1|${mode}`), true, mode, mac(`select-realms|${armId}|${armKey}`));
    current = { armId, armKey, ack, captured: null }; return current;
  }
  const stream = () => messages.filter(x => x.startsWith(`TRACEX1|${current.armId}|${current.armKey}|`)).map(x => x.split('|').slice(6));
  const kindOf = name => stream().filter(x => x[0] === name);
  const snapshot = () => { registry.executionSeal(current.armId, mac('seal|' + current.armId)); return JSON.parse(registry.executionSnapshot(current.armId, mac('snapshot|' + current.armId))); };
  return { context, document, form, otherForm, input, button, second, foreign, arm, registry, stream, kind: kindOf, snapshot,
    get current() { return current; },
    send, click: (node = button, options = {}) => send(node, new MouseEvent('click', options), options.trusted !== false),
    submit: (node = button, owner = form, trusted = true) => send(owner, new SubmitEvent('submit', { submitter: node }), trusted),
    key: key => send(input, new KeyboardEvent('keydown', { key })),
    mutate: () => { for (const observer of observers) observer.records.push({}); },
    endTask: () => { for (const callback of timers.splice(0)) callback(); },
    descendant: () => new Element('span', button) };
}
