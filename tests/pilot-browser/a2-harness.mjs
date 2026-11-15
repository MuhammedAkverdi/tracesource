// V12.7-A2 FIX1 Node harness: runs the document-start closure in a vm context with
// an injected test capability, plays the host (HMAC arm/seal/snapshot) and
// collects the closure's authenticated message stream. Node's EventTarget has no
// propagation path and resets eventPhase/currentTarget after the first listener,
// so phase and path semantics are proven in the real WebView2 self-test. Here the
// interaction is dispatched on `document`, where TRACE's private capture listener
// lives.
import { createHmac, randomBytes, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)),
  '../../pilot/browser/src/TraceBrowser/Trace/event-registry.js'), 'utf8');
export const PLACEHOLDER = '@@TRACE_HOST_CAPABILITY@@';
const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../pilot/browser/src/TraceBrowser/Trace');
const navGrammar = readFileSync(resolve(traceRoot, 'nav-causality.js'), 'utf8');
const navWitness = readFileSync(resolve(traceRoot, 'nav-witness.js'), 'utf8');

export function page({ instrumented = true, readyState = 'loading', inject = true, before = null, navigation = false } = {}) {
  const capability = randomBytes(32).toString('hex');
  const mac = message => createHmac('sha256', Buffer.from(capability, 'hex')).update(message).digest('hex');
  // Node EventTarget clears eventPhase/composedPath between callbacks, unlike
  // WebView2 DOM dispatch. Expose a stable native-shaped dispatch view so the
  // page-side tests can exercise closure bookkeeping; WebView2 remains the
  // authority for browser propagation and trust semantics.
  const dispatchState = new WeakMap();
  class TestEvent extends Event {
    get type() { return super.type; }
    get isTrusted() { return super.isTrusted; }
    get target() { return dispatchState.get(this)?.target ?? super.target; }
    get currentTarget() { return dispatchState.get(this)?.target ?? super.currentTarget; }
    get eventPhase() { return dispatchState.has(this) ? 2 : super.eventPhase; }
    composedPath() { return dispatchState.get(this)?.path ?? super.composedPath(); }
  }
  class Target extends EventTarget {
    dispatchEvent(event) {
      const prior = dispatchState.get(event);
      dispatchState.set(event, { target: this, path: [this] });
      try { return super.dispatchEvent(event); }
      finally { if (prior === undefined) dispatchState.delete(event); else dispatchState.set(event, prior); }
    }
  }
  const document = new Target();
  document.readyState = readyState;
  const messages = [];
  const bridge = { postMessage: message => { messages.push(message); } };
  const context = { EventTarget: Target, Event: TestEvent, CustomEvent, document, performance, frames: [], crypto: webcrypto, setTimeout,
    queueMicrotask, chrome: { webview: bridge } };
  context.top = context; context.parent = context; context.window = context;
  vm.createContext(context);
  if (before) before(context);
  if (instrumented) {
    const documentStart = navigation ? navGrammar + '\n' + navWitness + '\n' + source : source;
    vm.runInContext(inject ? documentStart.replaceAll(PLACEHOLDER, capability) : documentStart, context);
  }
  const registry = context.__traceEventRegistryV2;
  let current = null;
  const arm = (requireTrusted = false, eventType = 'click') => {
    const armId = 'trace-arm-' + randomBytes(16).toString('hex');
    const armKey = randomBytes(32).toString('hex');
    registry.executionStage(armId, event => { current.captured = event; }, () => false);
    const ack = registry.executionArm(armId, armKey, mac(`arm|${armId}|${armKey}|${requireTrusted ? 1 : 0}|${eventType}`), requireTrusted, eventType);
    current = { armId, armKey, ack, captured: null };
    return current;
  };
  const seal = () => registry.executionSeal(current.armId, mac('seal|' + current.armId));
  const snapshot = () => {
    seal();
    const json = registry.executionSnapshot(current.armId, mac('snapshot|' + current.armId));
    return json === null ? null : JSON.parse(json);
  };
  // Message bodies of the current arm, header verified: [KIND, ...fields].
  const stream = () => messages.filter(text => text.startsWith('TRACEX1|' + current.armId + '|' + current.armKey + '|'))
    .map(text => text.split('|').slice(6));
  const kind = name => stream().filter(parts => parts[0] === name);
  const verifyAck = () => {
    const [head, doc, epoch, flags, ackMac] = current.ack.split('|');
    return head === 'ACK' && ackMac === mac(`ack|${current.armId}|${current.armKey}|${doc}|${epoch}|${flags}`) ? { doc, epoch: Number(epoch), flags } : null;
  };
  return { context, Target, document, registry, messages, mac, capability, arm, seal, snapshot, stream, kind, verifyAck, get current() { return current; } };
}

// Page-side exact root-link candidates. The host additionally validates the
// acknowledgement, sequence, lifecycle, early-sentinel status and seal.
export function hostLinked(p) {
  const bind = p.kind('BIND')[0];
  const root = p.kind('ROOT')[0];
  if (!bind || !root || bind[6] !== root[11] || bind[7] !== root[12] ||
      !p.kind('SENTINEL').some(parts => parts[1] === root[11] && parts[2] === root[12] && parts[3] === root[3])) return [];
  return p.kind('EXEC').filter(parts => parts[1] === bind[1] && parts[3] === '1' && parts[6] === 'LINKED_EXACT' &&
    parts[7] === '1' && parts[10] === '1' && parts[11] === root[11] && parts[12] === root[12])
    .map(parts => Number(parts[4]));
}
