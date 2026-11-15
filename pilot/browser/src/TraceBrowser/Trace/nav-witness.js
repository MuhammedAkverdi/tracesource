// TRACE V12.7 NAV — Yol 3 belge başında kurulan HOST-AUTHENTICATED tanık (dilim 2).
//
// Bu tanık sayfa scriptlerinden ÖNCE çalışır, intrinsics'i yakalar ve yalnız
// host tarafından HMAC ile yetkilendirilmiş tek etkileşim için ham fact toplar.
// Kanal A6 (TRACET6) ile aynı desendir: süreç başına host capability belgeye
// enjekte edilir, arm/seal/disarm çağrıları HMAC taşır, tanık mesajları
// armId|armKey|documentInstance|epoch ile çerçevelenir ve host her fact'i kendi
// kararıyla doğrular. Sayfanın okuyup yazabildiği hiçbir şey kanıt değildir.
//
// Kapsam: top-frame same-origin `<a href>` click ve native `<form>` submit.
// Desteklenmeyenler (fail-closed): _blank/_top/_parent, iframe-origin click,
// closed shadow DOM, download, cross-origin, hash-only, multipart, scripted
// form.submit()/requestSubmit(), synthetic/resubmit, preventDefault sonrası nav.
//
// FACT tel formatı: LINK_NAV 29, FORM_NATIVE 32 alan. Eski 29 alanlı
// native fact kök kanıtı taşımaz ve browser binding'de UNVERIFIED kalır.
//   0 kind 1 trusted 2 prevented 3 witnessComplete 4 shadowClosed 5 topFrame
//   6 ambiguous 7 epochStable 8 hrefPath 9 hrefTampered 10 targetOk 11 download
//   12 crossOrigin 13 hashOnly 14 actionPath 15 method 16 enctypeOk 17 formTargetOk
//   18 formCrossOrigin 19 submitterPresent 20 sameForm 21 disabled 22 formMethod
//   23 formEnctypeOk 24 formActionPath 25 formActionCrossOrigin 26 implicitCount
//   27 submitterName 28 submitterValueDigest
//   29 nativeGesture (click/Enter/-) 30 nativeDefaultAction 31 nativeFormStable
// Uygulanmayan alan '-', boolean 0/1, method GET/POST/-. Ham URL/query/gövde/PII
// bu modüle girmez/saklanmaz; yalnız normalize güvenli yol ve keyed digest taşınır.
(function (root) {
  'use strict';
  if (!root || root.__traceNavWitness) return;
  // Host tarafından injection anında 64 hex ile değiştirilir. Başka değer host
  // otoritesini devre dışı bırakır; tanık diagnostic kurulur ama arm edilemez.
  var HOST_CAPABILITY = '@@TRACE_HOST_CAPABILITY@@';

  // ------------------------------------------------------------- intrinsics
  const apply = Reflect.apply;
  const ownDescriptor = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const deleteProperty = Reflect.deleteProperty;
  const ErrorCtor = root.Error;
  const captureStack = methodOfErrorCapture();
  function methodOfErrorCapture() {
    try { return typeof ErrorCtor === 'function' && typeof ErrorCtor.captureStackTrace === 'function' ? ErrorCtor.captureStackTrace : null; }
    catch (_) { return null; }
  }
  const MapCtor = Map;
  const WeakMapCtor = WeakMap;
  const mapGet = Function.prototype.call.bind(Map.prototype.get);
  const mapSet = Function.prototype.call.bind(Map.prototype.set);
  const mapHas = Function.prototype.call.bind(Map.prototype.has);
  const weakGet = Function.prototype.call.bind(WeakMap.prototype.get);
  const weakSet = Function.prototype.call.bind(WeakMap.prototype.set);
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
  const split = Function.prototype.call.bind(String.prototype.split);
  const join = Function.prototype.call.bind(Array.prototype.join);
  const upper = Function.prototype.call.bind(String.prototype.toUpperCase);
  const lower = Function.prototype.call.bind(String.prototype.toLowerCase);
  const StringCtor = String;
  const floor = Math.floor;
  const finite = Number.isFinite;
  const microtask = typeof root.queueMicrotask === 'function' ? root.queueMicrotask : null;
  const Uint8 = Uint8Array;
  const Uint32 = Uint32Array;
  const methodOf = (holder, name) => { try { const v = holder ? holder[name] : undefined; return typeof v === 'function' ? v : null; } catch (_) { return null; } };
  const getterOf = (holder, name) => { try { const d = holder ? ownDescriptor(holder, name) : undefined; return d && typeof d.get === 'function' ? Function.prototype.call.bind(d.get) : null; } catch (_) { return null; } };

  const EventTargetPrototype = typeof root.EventTarget === 'function' ? root.EventTarget.prototype : null;
  const nativeAdd = methodOf(EventTargetPrototype, 'addEventListener');
  const EventPrototype = typeof root.Event === 'function' ? root.Event.prototype : null;
  const eventTypeOf = getterOf(EventPrototype, 'type');
  // isTrusted is a [LegacyUnforgeable] attribute: an own property of each Event
  // instance, not a prototype accessor. Read the instance descriptor first, then
  // fall back to a prototype accessor (the same rule as the A2 closure).
  const trustedPrototypeGetter = getterOf(EventPrototype, 'isTrusted');
  const eventTrustedOf = event => {
    try {
      const own = ownDescriptor(event, 'isTrusted');
      if (own && typeof own.get === 'function') return apply(own.get, event, []);
      if (own && 'value' in own) return own.value;
      return trustedPrototypeGetter !== null ? trustedPrototypeGetter(event) : null;
    } catch (_) { return null; }
  };
  const eventTargetOf = getterOf(EventPrototype, 'target');
  const eventPreventedOf = getterOf(EventPrototype, 'defaultPrevented');
  const composedPathMethod = methodOf(EventPrototype, 'composedPath');
  const composedPathOf = composedPathMethod ? Function.prototype.call.bind(composedPathMethod) : null;
  const pathPreventDefault = methodOf(EventPrototype, 'preventDefault');
  const AnchorPrototype = typeof root.HTMLAnchorElement === 'function' ? root.HTMLAnchorElement.prototype : null;
  const FormPrototype = typeof root.HTMLFormElement === 'function' ? root.HTMLFormElement.prototype : null;
  const anchorHrefOf = getterOf(AnchorPrototype, 'href');
  const anchorTargetOf = getterOf(AnchorPrototype, 'target');
  const formActionOf = getterOf(FormPrototype, 'action');
  const formMethodOf = getterOf(FormPrototype, 'method');
  const formEnctypeOf = getterOf(FormPrototype, 'enctype');
  const formTargetOf = getterOf(FormPrototype, 'target');
  const formElementsOf = getterOf(FormPrototype, 'elements');
  const CollectionPrototype = typeof root.HTMLCollection === 'function' ? root.HTMLCollection.prototype : null;
  const collectionLengthOf = getterOf(CollectionPrototype, 'length');
  const collectionItemMethod = methodOf(CollectionPrototype, 'item');
  const formSubmit = methodOf(FormPrototype, 'submit');
  const formRequestSubmit = methodOf(FormPrototype, 'requestSubmit');
  const timer = methodOf(root, 'setTimeout');
  const keyboardKeyOf = getterOf(root.KeyboardEvent ? root.KeyboardEvent.prototype : null, 'key');
  const keyboardRepeatOf = getterOf(root.KeyboardEvent ? root.KeyboardEvent.prototype : null, 'repeat');
  const nativeHooks = [];
  const MutationObserverCtor = root.MutationObserver;
  const observerObserve = methodOf(MutationObserverCtor ? MutationObserverCtor.prototype : null, 'observe');
  const observerTake = methodOf(MutationObserverCtor ? MutationObserverCtor.prototype : null, 'takeRecords');
  let formObserver = null;
  let installationSealed = false;
  const SubmitEventCtor = typeof root.SubmitEvent === 'function' ? root.SubmitEvent : null;
  const submitterOf = getterOf(SubmitEventCtor ? SubmitEventCtor.prototype : null, 'submitter');
  const getAttributeMethod = methodOf(typeof root.Element === 'function' ? root.Element.prototype : null, 'getAttribute');
  const getAttributeOf = getAttributeMethod ? Function.prototype.call.bind(getAttributeMethod) : null;
  const rootNodeMethod = methodOf(typeof root.Node === 'function' ? root.Node.prototype : null, 'getRootNode');
  const nodeRootOf = rootNodeMethod ? Function.prototype.call.bind(rootNodeMethod) : null;
  const ShadowRootPrototype = typeof root.ShadowRoot === 'function' ? root.ShadowRoot.prototype : null;
  const shadowModeOf = getterOf(ShadowRootPrototype, 'mode');
  const documentOf = getterOf(root, 'document');
  const webview = (() => { try { return root.chrome && root.chrome.webview ? root.chrome.webview : null; } catch (_) { return null; } })();
  const postRaw = methodOf(webview, 'postMessage');

  const currentDocument = () => { try { return documentOf ? documentOf(root) : root.document; } catch (_) { return null; } };
  const doc = currentDocument();
  if (!doc || !nativeAdd || !EventPrototype) return;
  const installedAtDocumentStart = (() => { try { const state = doc.readyState;
    return typeof state === 'string' ? state === 'loading' : null; } catch (_) { return null; } })();
  const documentInstance = (() => { try { return Math.floor((root.performance ? root.performance.now() : 0) * 1000) + ':' + Math.floor(Math.random() * 1e9).toString(16); } catch (_) { return null; } })();
  var documentEpoch = 0;
  const isTopFrame = () => { try { const top = root.top;
    return top !== null && typeof top === 'object' ? top === root : null; } catch (_) { return null; } };
  const localNameOf = getterOf(typeof root.Element === 'function' ? root.Element.prototype : null, 'localName');
  const navGrammar = root.__traceNavCausality;
  const submitterGetters = {};
  for (const tag of ['button', 'input']) {
    const ctor = tag === 'button' ? root.HTMLButtonElement : root.HTMLInputElement;
    const getters = {};
    for (const field of ['type', 'form', 'disabled', 'formAction', 'formMethod', 'formEnctype', 'formTarget', 'name', 'value'])
      getters[field] = getterOf(typeof ctor === 'function' ? ctor.prototype : null, field);
    submitterGetters[tag] = getters;
  }
  const submitterField = (element, field) => {
    try {
      const tag = localNameOf(element);
      const getter = submitterGetters[tag] && submitterGetters[tag][field];
      return getter ? getter(element) : null;
    } catch (_) { return null; }
  };

  // Independent document-start mutation and gesture witness. No field values or
  // DOM names leave this closure. Any mutation while armed invalidates the root,
  // including a transient action/method change restored before submit.
  const invalidateNative = (reason = 'SCRIPT_OR_MUTATION') => {
    if (!armed || armed.kind !== 'FORM_NATIVE') return;
    armed.nativeTainted = true;
    armed.nativeFailure = reason;
    if (armed.recorded && armed.fields && armed.fields[30] === '1' && !armed.correction) { armed.correction = true; send('CANCEL|FORM_NATIVE'); }
  };
  try {
    if (typeof MutationObserverCtor === 'function' && observerObserve && observerTake) {
      formObserver = new MutationObserverCtor(records => { if (records.length) invalidateNative('MUTATION_CALLBACK'); });
      apply(observerObserve, formObserver, [doc, { subtree: true, childList: true, attributes: true }]);
    }
  } catch (_) { formObserver = null; }
  const nativeStable = () => {
    try {
      if (!installationSealed || !formObserver || !observerTake || !getAttributeOf) { invalidateNative('INSTALLATION'); return false; }
      if (apply(observerTake, formObserver, []).length) invalidateNative('MUTATION');
      for (let i = 0; i < nativeHooks.length; i++) {
        const hook = nativeHooks[i], descriptor = ownDescriptor(hook.holder, hook.name);
        if (!descriptor || descriptor.value !== hook.value) { invalidateNative('HOOK_' + hook.name); return false; }
      }
      return armed !== null && !armed.nativeTainted;
    } catch (_) { invalidateNative('STABLE_ERROR'); return false; }
  };
  const nativeFormIdentity = form => {
    try {
      return form && isForm(form) ? formActionOf(form) + '\0' + formMethodOf(form) + '\0' +
        formEnctypeOf(form) + '\0' + formTargetOf(form) : null;
    } catch (_) { return null; }
  };
  const onNativeGesture = event => {
    if (!armed || armed.kind !== 'FORM_NATIVE' || armed.recorded) return;
    try {
      const type = eventTypeOf(event);
      if (eventTrustedOf(event) !== true || !timer || !nativeStable()) return;
      let target = eventTargetOf(event), form = null, submitter = null, kind = null;
      if (type === 'click') {
        // Enter's implicit click is already covered by its keydown proof.
        if (armed.gesture && armed.gesture.kind === 'Enter') return;
        const path = composedPathOf(event);
        for (let i = 0; i < path.length; i++) {
          const tag = localNameOf(path[i]);
          if (tag === 'button' || tag === 'input') { submitter = path[i]; break; }
        }
        if (!submitter || submitterField(submitter, 'type') !== 'submit' || submitterField(submitter, 'disabled') !== false) return;
        form = submitterField(submitter, 'form'); kind = 'click';
      } else if (type === 'keydown') {
        if (!keyboardKeyOf || !keyboardRepeatOf || keyboardKeyOf(event) !== 'Enter' || keyboardRepeatOf(event) !== false) return;
        if (localNameOf(target) !== 'input') return;
        form = submitterField(target, 'form'); kind = 'Enter';
      } else return;
      if (armed.gesture || !form || !isForm(form)) { invalidateNative(); return; }
      const identity = nativeFormIdentity(form);
      if (identity === null) return;
      const gesture = { kind, event, form, submitter, identity, expired: false };
      armed.gesture = gesture;
      if (kind === 'click') apply(timer, root, [() => { gesture.expired = true; }, 0]);
    } catch (_) { invalidateNative('GESTURE_ERROR'); }
  };
  const nativeRootFields = (event, form, nativeCaller) => {
    const gesture = armed.gesture;
    const stable = nativeStable();
    let defaultAction = false;
    try {
      const submitter = submitterOf(event);
      defaultAction = stable && !armed.scriptSubmit && nativeCaller === false && gesture !== null && !gesture.expired &&
        gesture.form === form && gesture.identity === nativeFormIdentity(form) &&
        eventTrustedOf(gesture.event) === true && eventPreventedOf(gesture.event) === false &&
        (gesture.kind !== 'click' || gesture.submitter === submitter) &&
        (submitter === null || submitterField(submitter, 'form') === form) &&
        (submitter === null || (getAttributeOf(submitter, 'formaction') === null &&
          getAttributeOf(submitter, 'formmethod') === null && getAttributeOf(submitter, 'formenctype') === null &&
          getAttributeOf(submitter, 'formtarget') === null));
    } catch (_) { defaultAction = false; }
    return [gesture ? gesture.kind : '-', flag(defaultAction), flag(stable)];
  };

  // --------------------------------------------------- HMAC-SHA-256 (private)
  const isLowerHex = code => (code >= 48 && code <= 57) || (code >= 97 && code <= 102);
  const hexValue = code => code >= 48 && code <= 57 ? code - 48 : code - 87;
  const isHex = (value, length) => {
    if (typeof value !== 'string' || value.length !== length) return false;
    for (let i = 0; i < length; i++) if (!isLowerHex(charCodeAt(value, i))) return false;
    return true;
  };
  const K256 = new Uint32([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  const sha256 = (data, length) => {
    const total = ((length + 9 + 63) >>> 6) << 6;
    const message = new Uint8(total);
    for (let i = 0; i < length; i++) message[i] = data[i];
    message[length] = 0x80;
    const bits = length * 8;
    message[total - 4] = (bits >>> 24) & 255;
    message[total - 3] = (bits >>> 16) & 255;
    message[total - 2] = (bits >>> 8) & 255;
    message[total - 1] = bits & 255;
    const H = new Uint32(8);
    H[0] = 0x6a09e667; H[1] = 0xbb67ae85; H[2] = 0x3c6ef372; H[3] = 0xa54ff53a;
    H[4] = 0x510e527f; H[5] = 0x9b05688c; H[6] = 0x1f83d9ab; H[7] = 0x5be0cd19;
    const W = new Uint32(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < total; offset += 64) {
      for (let i = 0; i < 16; i++) {
        const at = offset + i * 4;
        W[i] = (message[at] << 24) | (message[at + 1] << 16) | (message[at + 2] << 8) | message[at + 3];
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + W[i]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    const out = new Uint8(32);
    for (let i = 0; i < 8; i++) {
      out[i * 4] = H[i] >>> 24; out[i * 4 + 1] = (H[i] >>> 16) & 255; out[i * 4 + 2] = (H[i] >>> 8) & 255; out[i * 4 + 3] = H[i] & 255;
    }
    return out;
  };
  const HEX = '0123456789abcdef';
  const toHex = (bytes, count) => {
    let out = '';
    for (let i = 0; i < count; i++) out += HEX[bytes[i] >>> 4] + HEX[bytes[i] & 15];
    return out;
  };
  const capabilityKey = (() => {
    if (!isHex(HOST_CAPABILITY, 64)) return null;
    const key = new Uint8(32);
    for (let i = 0; i < 32; i++) key[i] = hexValue(charCodeAt(HOST_CAPABILITY, i * 2)) * 16 + hexValue(charCodeAt(HOST_CAPABILITY, i * 2 + 1));
    return key;
  })();
  const mac = message => {
    if (capabilityKey === null || typeof message !== 'string' || message.length > 1024) return null;
    const length = message.length;
    const inner = new Uint8(64 + length);
    for (let i = 0; i < 64; i++) inner[i] = (i < 32 ? capabilityKey[i] : 0) ^ 0x36;
    for (let i = 0; i < length; i++) {
      const code = charCodeAt(message, i);
      if (code < 32 || code > 126) return null;
      inner[64 + i] = code;
    }
    const innerHash = sha256(inner, 64 + length);
    const outer = new Uint8(96);
    for (let i = 0; i < 64; i++) outer[i] = (i < 32 ? capabilityKey[i] : 0) ^ 0x5c;
    for (let i = 0; i < 32; i++) outer[64 + i] = innerHash[i];
    return toHex(sha256(outer, 96), 32);
  };
  const sameHex = (left, right) => {
    if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
    let difference = 0;
    for (let i = 0; i < left.length; i++) difference |= charCodeAt(left, i) ^ charCodeAt(right, i);
    return difference === 0;
  };
  const authentic = (auth, message) => isHex(auth, 64) && sameHex(mac(message), auth);
  const ARM_PREFIX = 'trace-arm-';
  const isArmId = value => {
    if (typeof value !== 'string' || value.length !== ARM_PREFIX.length + 32) return false;
    for (let i = 0; i < ARM_PREFIX.length; i++) if (charCodeAt(value, i) !== charCodeAt(ARM_PREFIX, i)) return false;
    for (let i = ARM_PREFIX.length; i < value.length; i++) if (!isLowerHex(charCodeAt(value, i))) return false;
    return true;
  };

  // Safe path identical to nav-causality.js SAFE_PATH, checked without RegExp.
  const SAFE_SEG0 = code => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  const isSafePath = value => {
    if (typeof value !== 'string' || value.length < 2 || value.length > 2048 || charCodeAt(value, 0) !== 47) return false;
    const parts = split(value, '/');
    if (parts.length < 2) return false;
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      if (part.length === 0) { if (i !== parts.length - 1) return false; continue; }
      if (part.length > 128) return false;
      if (i === 1 && !SAFE_SEG0(charCodeAt(part, 0))) return false;
      for (let j = 0; j < part.length; j++) {
        const code = charCodeAt(part, j);
        if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) ||
          code === 45 || code === 46 || code === 95 || code === 126) continue;
        return false;
      }
    }
    return true;
  };
  // Button/model-binding name: letters/digits/._-[] only, bounded, no whitespace.
  const isSafeName = value => {
    if (typeof value !== 'string' || value.length < 1 || value.length > 64) return false;
    for (let i = 0; i < value.length; i++) {
      const code = charCodeAt(value, i);
      if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) ||
        code === 46 || code === 95 || code === 45 || code === 91 || code === 93) continue;
      return false;
    }
    return true;
  };

  // click öncesi (pointerdown/mousedown) tutulan href yolu; tahrifi ayırt eder (neg_c).
  let precursorPaths = new WeakMapCtor();
  const usedArmIds = new MapCtor();
  let armed = null;
  var seq = 0;

  const post = text => { if (postRaw) { try { apply(postRaw, webview, [text]); } catch (_) {} } };
  const send = body => {
    seq += 1;
    post('TRACEN2|' + armed.armId + '|' + armed.armKey + '|' + armed.documentId + '|' + armed.epoch + '|' + seq + '|' + body);
  };
  const flag = value => typeof value === 'boolean' ? (value ? '1' : '0') : '-';

  const isAnchor = element => { try { return element !== null && typeof element === 'object' && localNameOf && localNameOf(element) === 'a'; } catch (_) { return false; } };
  const isForm = element => { try { return element !== null && typeof element === 'object' && localNameOf && localNameOf(element) === 'form'; } catch (_) { return false; } };
  const ownLocationOrigin = () => { try { const value = root.location.origin;
    return typeof value === 'string' && value !== '' ? value : null; } catch (_) { return null; } };
  const anchorPath = anchor => {
    if (!anchor) return null;
    try {
      const raw = anchorHrefOf ? anchorHrefOf(anchor) : (getAttributeOf ? getAttributeOf(anchor, 'href') : null);
      if (typeof raw !== 'string') return null;
      const n = navGrammar ? navGrammar.normalizePath(raw) : null;
      return { path: n ? n.path : null, hasHash: n ? n.hasHash : null, origin: n ? n.origin : null };
    } catch (_) { return null; }
  };
  const normalize = raw => {
    if (typeof raw !== 'string') return null;
    try { return navGrammar ? navGrammar.normalizePath(raw) : null; } catch (_) { return null; }
  };
  const shadowClosedFor = event => {
    try {
      const path = composedPathOf ? composedPathOf(event) : null;
      const target = eventTargetOf ? eventTargetOf(event) : null;
      if (!path || path.length === 0) return null;
      if (target === path[0]) return false;
      const inner = path[0];
      const rootNode = nodeRootOf ? nodeRootOf(inner) : null;
      if (rootNode && shadowModeOf && shadowModeOf(rootNode) === 'closed') return true;
      return true;
    } catch (_) { return null; }
  };

  const linkFields = (event, anchor) => {
    const a = anchorPath(anchor);
    const origin = ownLocationOrigin();
    const precursor = anchor ? weakGet(precursorPaths, anchor) : null;
    const tampered = !(precursor === undefined || precursor === null) && precursor !== (a ? a.path : null);
    return {
      hrefPath: a && isSafePath(a.path) ? a.path : '-',
      hrefTampered: flag(tampered),
      targetOk: flag((() => { try { const t = anchorTargetOf ? anchorTargetOf(anchor) : null;
        return typeof t === 'string' ? t === '' || t === '_self' : null; } catch (_) { return null; } })()),
      download: flag((() => { try { const value = getAttributeOf ? getAttributeOf(anchor, 'download') : undefined;
        return value === null ? false : typeof value === 'string' ? true : null; } catch (_) { return null; } })()),
      crossOrigin: flag(a && a.origin && origin ? a.origin !== origin : null),
      hashOnly: flag((() => { try { const path = root.location.pathname;
        return a && typeof a.hasHash === 'boolean' && typeof path === 'string' ? a.hasHash && a.path === path : null;
      } catch (_) { return null; } })())
    };
  };

  const formFields = (event, form) => {
    const origin = ownLocationOrigin();
    const actionRaw = (() => { try { return formActionOf ? formActionOf(form) : null; } catch (_) { return null; } })();
    const nAction = normalize(actionRaw);
    const methodRaw = (() => { try { return formMethodOf ? formMethodOf(form) : null; } catch (_) { return null; } })();
    const enctypeRaw = (() => { try { return formEnctypeOf ? formEnctypeOf(form) : null; } catch (_) { return null; } })();
    const targetRaw = (() => { try { return formTargetOf ? formTargetOf(form) : null; } catch (_) { return null; } })();
    const submitter = (() => { try { return submitterOf ? submitterOf(event) : undefined; } catch (_) { return undefined; } })();
    const submitterPresent = submitter === null ? false : submitter !== undefined && typeof submitter === 'object' ? true : null;
    const submitterForm = submitterPresent === true ? submitterField(submitter, 'form') : null;
    const sameForm = submitterPresent === true && submitterForm !== null && typeof submitterForm === 'object' ? submitterForm === form : null;
    const disabled = submitterPresent === true ? submitterField(submitter, 'disabled') : null;
    const override = (property, attribute) => {
      if (submitterPresent !== true) return null;
      if (!getAttributeOf) return undefined;
      const attr = getAttributeOf(submitter, attribute);
      if (attr === null) return null;
      if (typeof attr !== 'string') return undefined;
      const value = submitterField(submitter, property);
      return typeof value === 'string' ? value : undefined;
    };
    var formAction = override('formAction', 'formaction');
    var formMethod = override('formMethod', 'formmethod');
    var formEnctype = override('formEnctype', 'formenctype');
    var formTarget = override('formTarget', 'formtarget');
    const nFormAction = normalize(formAction);
    const submitterName = submitterPresent === true ? submitterField(submitter, 'name') : null;
    const submitterValue = submitterPresent === true ? submitterField(submitter, 'value') : null;
    const safeMethod = value => {
      if (typeof value !== 'string') return '!';
      const method = value === '' ? null : upper(value);
      return method === 'GET' || method === 'POST' ? method : (method === null ? '-' : '!');
    };
    const formMethodUpper = formMethod === null ? '-' : safeMethod(formMethod);
    const valueDigest = (() => {
      if (submitterPresent !== true) return '-';
      if (typeof submitterValue !== 'string' || submitterValue.length < 1 || submitterValue.length > 64) return '-';
      const d = mac('navsv|' + submitterValue);
      return d === null ? '-' : d;
    })();
    const implicitCount = (() => {
      if (submitterPresent !== false) return '-';
      try {
        if (!formElementsOf || !collectionLengthOf || !collectionItemMethod || !localNameOf) return '-';
        const elements = formElementsOf(form);
        const length = collectionLengthOf(elements);
        if (typeof length !== 'number' || !finite(length) || floor(length) !== length || length < 0 || length > 10000) return '-';
        let count = 0;
        for (let i = 0; i < length; i++) {
          const el = apply(collectionItemMethod, elements, [i]);
          if (el === null || typeof el !== 'object') return '-';
          const tag = localNameOf(el);
          if (tag !== 'button' && tag !== 'input') {
            if (tag === 'select' || tag === 'textarea' || tag === 'fieldset' || tag === 'output' || tag === 'object') continue;
            return '-';
          }
          const type = submitterField(el, 'type');
          if (typeof type !== 'string') return '-';
          const t = lower(type);
          if (t !== 'submit' && t !== 'image') continue;
          const disabled = submitterField(el, 'disabled');
          if (typeof disabled !== 'boolean') return '-';
          if (disabled === false) count++;
        }
        if (collectionLengthOf(elements) !== length) return '-';
        return StringCtor(count);
      } catch (_) { return '-'; }
    })();
    return {
      actionPath: nAction && isSafePath(nAction.path) ? nAction.path : '-',
      method: safeMethod(methodRaw),
      enctypeOk: flag(typeof enctypeRaw === 'string' ? enctypeRaw === '' || enctypeRaw === 'application/x-www-form-urlencoded' : null),
      formTargetOk: flag(typeof (formTarget === null ? targetRaw : formTarget) === 'string' ?
        (formTarget === null ? targetRaw : formTarget) === '' || (formTarget === null ? targetRaw : formTarget) === '_self' : null),
      formCrossOrigin: flag(nAction && origin ? nAction.origin !== origin : null),
      submitterPresent: flag(submitterPresent),
      sameForm: flag(sameForm),
      disabled: flag(disabled),
      formMethod: formMethodUpper,
      formEnctypeOk: flag(formEnctype === undefined ? null : formEnctype === null || formEnctype === '' || formEnctype === 'application/x-www-form-urlencoded'),
      formActionPath: nFormAction && isSafePath(nFormAction.path) ? nFormAction.path : '-',
      formActionCrossOrigin: flag(formAction === null ? false : nFormAction && origin ? nFormAction.origin !== origin : null),
      implicitCount: implicitCount,
      submitterName: isSafeName(submitterName) ? submitterName : '-',
      submitterValueDigest: valueDigest
    };
  };

  const emit = (kind, event, details) => {
    const trusted = eventTrustedOf ? eventTrustedOf(event) : null;
    const prevented = eventPreventedOf ? eventPreventedOf(event) : null;
    const base = {
      trusted: flag(trusted), prevented: flag(prevented), witnessComplete: flag(installedAtDocumentStart),
      shadowClosed: flag(shadowClosedFor(event)), topFrame: flag(isTopFrame()), ambiguous: flag(armed.scriptSubmit === true),
      epochStable: '1'
    };
    const emptyLink = { hrefPath: '-', hrefTampered: '-', targetOk: '-', download: '-', crossOrigin: '-', hashOnly: '-' };
    const emptyForm = { actionPath: '-', method: '-', enctypeOk: '-', formTargetOk: '-', formCrossOrigin: '-', submitterPresent: '-', sameForm: '-', disabled: '-', formMethod: '-', formEnctypeOk: '-', formActionPath: '-', formActionCrossOrigin: '-', implicitCount: '-', submitterName: '-', submitterValueDigest: '-' };
    const link = kind === 'LINK_NAV' ? details : emptyLink;
    const form = kind === 'FORM_NATIVE' ? details : emptyForm;
    const fields = [kind, base.trusted, base.prevented, base.witnessComplete, base.shadowClosed, base.topFrame, base.ambiguous, base.epochStable,
      link.hrefPath, link.hrefTampered, link.targetOk, link.download, link.crossOrigin, link.hashOnly,
      form.actionPath, form.method, form.enctypeOk, form.formTargetOk, form.formCrossOrigin, form.submitterPresent,
      form.sameForm, form.disabled, form.formMethod, form.formEnctypeOk, form.formActionPath, form.formActionCrossOrigin,
      form.implicitCount, form.submitterName, form.submitterValueDigest];
    if (kind === 'FORM_NATIVE') {
      for (let i = 0; i < 3; i++) defineProperty(fields, 29 + i, { value: details.nativeRoot[i], enumerable: true });
    }
    armed.fields = fields; armed.recorded = true;
    send('BEGIN|' + kind + '|1|0');
    send('FACT|' + join(fields, '|'));
    send('END|1');
    // A borrowed native preventDefault / returnValue setter bypasses our hook.
    // Sample the captured native getter again; this correction is advisory until
    // the host binds the provisional FACT to a browser-native committed request.
    // A checkpoint may precede later listeners, so its absence is never proof.
    const armAtCapture = armed;
    if (microtask) apply(microtask, root, [() => {
      if (armed !== armAtCapture || armAtCapture.correction) return;
      try {
        const prevented = eventPreventedOf ? eventPreventedOf(event) : null;
        if (typeof prevented !== 'boolean' || prevented === true || (kind === 'FORM_NATIVE' && fields[30] === '1' && !nativeStable())) {
          if (!armAtCapture.correction) { armAtCapture.correction = true; send('CANCEL|' + kind); }
        }
      } catch (_) { armAtCapture.correction = true; send('CANCEL|' + kind); }
    }]);
  };

  // requestSubmit produces a trusted SubmitEvent even when its native method
  // was borrowed from another realm. Native event delivery has no JavaScript
  // caller below this private listener; synchronous scripted delivery does.
  // Capture only that boolean, never frame names, source text or URLs. V8's
  // formatter/limit are replaced synchronously and their exact descriptors
  // restored, so page formatters cannot manufacture an empty stack.
  const scriptSubmitCaller = () => {
    if (!captureStack) return null;
    let formatter, limit, changedFormatter = false, changedLimit = false;
    try {
      formatter = ownDescriptor(ErrorCtor, 'prepareStackTrace');
      limit = ownDescriptor(ErrorCtor, 'stackTraceLimit');
      defineProperty(ErrorCtor, 'prepareStackTrace', { configurable: true, writable: true,
        value: (_, frames) => frames.length });
      changedFormatter = true;
      defineProperty(ErrorCtor, 'stackTraceLimit', { configurable: true, writable: true, value: 64 });
      changedLimit = true;
      const holder = { __proto__: null };
      apply(captureStack, ErrorCtor, [holder, onCapture]);
      const count = holder.stack;
      return typeof count === 'number' && finite(count) && count >= 0 ? count > 0 : null;
    } catch (_) { return null; }
    finally {
      try {
        if (changedLimit) { if (limit) defineProperty(ErrorCtor, 'stackTraceLimit', limit); else deleteProperty(ErrorCtor, 'stackTraceLimit'); }
        if (changedFormatter) { if (formatter) defineProperty(ErrorCtor, 'prepareStackTrace', formatter); else deleteProperty(ErrorCtor, 'prepareStackTrace'); }
      } catch (_) { if (armed) armed.scriptSubmit = true; }
    }
  };

  const onCapture = event => {
    if (!armed) return;
    onNativeGesture(event);
    let type = null;
    try { type = eventTypeOf ? eventTypeOf(event) : null; } catch (_) { return; }
    if (armed.recorded) {
      // A second submission inside this arm cannot inherit the first form's
      // identity, even if both requests have the same method and route.
      if (armed.kind === 'FORM_NATIVE' && type === 'submit' && !armed.correction) {
        armed.correction = true;
        send('CANCEL|FORM_NATIVE');
      }
      return;
    }
    if (armed.kind === 'LINK_NAV' && type === 'click') {
      const path = composedPathOf ? composedPathOf(event) : null;
      const anchor = path && path.length ? path[0] : null;
      if (!isAnchor(anchor)) return;
      armed.rootEvent = event; armed.prevented = false;
      emit('LINK_NAV', event, linkFields(event, anchor));
    } else if (armed.kind === 'FORM_NATIVE' && type === 'submit') {
      const target = eventTargetOf ? eventTargetOf(event) : null;
      if (!isForm(target)) return;
      // Unknown stack support/integrity is not proof of native default action.
      const caller = scriptSubmitCaller();
      if (caller !== false) armed.scriptSubmit = true;
      armed.rootEvent = event; armed.prevented = false;
      const details = formFields(event, target);
      details.nativeRoot = nativeRootFields(event, target, caller);
      emit('FORM_NATIVE', event, details);
    }
  };

  // preventDefault hook: capture aşamasından sonra iptal edilirse (adv_1/adv_2)
  // navigasyondan ÖNCE senkron bir düzeltme FACT'i yayınlar.
  if (pathPreventDefault) {
    const hookedPreventDefault = function () {
      try {
        if (armed && armed.rootEvent === this && armed.recorded && armed.correction !== true) {
          armed.correction = true;
          send('CANCEL|' + armed.kind);
        }
      } catch (_) {}
      return apply(pathPreventDefault, this, arguments);
    };
    defineProperty(EventPrototype, 'preventDefault', { configurable: true, enumerable: false, writable: true, value: hookedPreventDefault });
  }
  // Scripted submit: neg_a1/neg_a3/neg_a4 ayrımı. DOM submit olayı üretilmez.
  for (const [name, original] of [['submit', formSubmit], ['requestSubmit', formRequestSubmit]]) {
    if (!original || !FormPrototype) continue;
    const hooked = function () {
      try {
        if (armed) {
          armed.scriptSubmit = true;
          if (armed.recorded && !armed.correction) {
            armed.correction = true;
            send('CANCEL|' + armed.kind);
          }
        }
      } catch (_) {}
      return apply(original, this, arguments);
    };
    try {
      defineProperty(FormPrototype, name, { configurable: true, enumerable: false, writable: true, value: hooked });
      nativeHooks[nativeHooks.length] = { holder: FormPrototype, name, value: hooked };
    } catch (_) {}
  }
  // A scripted dispatch or history write cannot share the trusted default root.
  for (const holder of [root.History ? root.History.prototype : null]) {
    for (const name of ['pushState', 'replaceState', 'go', 'back', 'forward']) {
      const original = methodOf(holder, name);
      if (!original) continue;
      const hooked = function () { invalidateNative('SCRIPT_' + name); return apply(original, this, arguments); };
      try { defineProperty(holder, name, { configurable: true, writable: true, value: hooked });
        nativeHooks[nativeHooks.length] = { holder, name, value: hooked }; } catch (_) {}
    }
  }
  const onPointer = event => {
    if (!armed) return;
    try {
      const path = composedPathOf ? composedPathOf(event) : null;
      const anchor = path && path.length ? path[0] : null;
      if (isAnchor(anchor)) {
        if (eventTypeOf(event) === 'pointerdown' || !weakGet(precursorPaths, anchor)) {
          const a = anchorPath(anchor);
          if (a) weakSet(precursorPaths, anchor, a.path);
        }
      }
    } catch (_) {}
  };

  try { apply(nativeAdd, doc, ['pointerdown', onPointer, true]); } catch (_) {}
  try { apply(nativeAdd, doc, ['mousedown', onPointer, true]); } catch (_) {}
  try { apply(nativeAdd, doc, ['click', onCapture, true]); } catch (_) {}
  try { apply(nativeAdd, doc, ['keydown', onNativeGesture, true]); } catch (_) {}
  try { apply(nativeAdd, doc, ['keyup', event => {
    if (armed && armed.gesture && armed.gesture.kind === 'Enter' && eventTrustedOf(event) === true)
      armed.gesture.expired = true;
  }, true]); } catch (_) {}
  try { apply(nativeAdd, doc, ['submit', onCapture, true]); } catch (_) {}

  const api = Object.freeze({
    // The host's single combined document-start script seals the final A2/NAV
    // wrapper layer before any page script can execute. Arm-time page wrappers
    // are never accepted as the installation baseline.
    sealInstallation(auth) {
      if (installationSealed || armed || !authentic(auth, 'nav-install')) return 'REFUSED';
      if (nativeHooks.length !== 7) return 'REFUSED';
      for (let i = 0; i < nativeHooks.length; i++) {
        const hook = nativeHooks[i], descriptor = ownDescriptor(hook.holder, hook.name);
        if (!descriptor || typeof descriptor.value !== 'function') return 'REFUSED';
        hook.value = descriptor.value;
      }
      // A2 has now captured its private native dispatch for authenticated probes
      // and channels. Install the page-facing guard only after that capture, so
      // TRACE's own channels cannot taint an interaction or change registration.
      const original = methodOf(EventTargetPrototype, 'dispatchEvent');
      if (!original) return 'REFUSED';
      const dispatch = function () { invalidateNative('SCRIPT_DISPATCH'); return apply(original, this, arguments); };
      try { defineProperty(EventTargetPrototype, 'dispatchEvent', { configurable: true, writable: true, value: dispatch });
        nativeHooks[nativeHooks.length] = { holder: EventTargetPrototype, name: 'dispatchEvent', value: dispatch }; }
      catch (_) { return 'REFUSED'; }
      installationSealed = true;
      return 'SEALED';
    },
    // Host only: auth = HMAC(capability, "navarm|armId|armKey|kind"). documentId/epoch
    // come from the same A2 arm's authenticated identity, so the witness stream binds
    // to the exact armed document. ACK echoes them: "ACK|document|epoch|flags|<mac>";
    // mac = HMAC(capability, "navack|armId|armKey|document|epoch|kind|flags").
    arm(armId, armKey, kind, auth, documentId, epoch) {
      if (capabilityKey === null) return 'REFUSED|AUTHORITY_UNAVAILABLE';
      if (!isArmId(armId) || !isHex(armKey, 64) || (kind !== 'LINK_NAV' && kind !== 'FORM_NATIVE')) return 'REFUSED|MALFORMED';
      if (!isHex(documentId, 32) || typeof epoch !== 'number' || !finite(epoch) || epoch < 0 || epoch > 1000000000 || floor(epoch) !== epoch)
        return 'REFUSED|MALFORMED';
      if (!authentic(auth, 'navarm|' + armId + '|' + armKey + '|' + kind)) return 'REFUSED|AUTH';
      if (mapHas(usedArmIds, armId)) return 'REFUSED|REPLAY';
      mapSet(usedArmIds, armId, true);
      seq = 0;
      if (formObserver && observerTake) { try { apply(observerTake, formObserver, []); } catch (_) {} }
      armed = { armId: armId, armKey: armKey, kind: kind, documentId: documentId, epoch: epoch, rootEvent: null, prevented: false, scriptSubmit: false, recorded: false, correction: false, fields: null, gesture: null, nativeTainted: false };
      precursorPaths = new WeakMapCtor();
      const flags = (isTopFrame() ? 'T' : 't') + (installedAtDocumentStart ? 'D' : 'd');
      const ackMac = mac('navack|' + armId + '|' + armKey + '|' + documentId + '|' + epoch + '|' + kind + '|' + flags);
      return ackMac === null ? 'REFUSED|AUTHORITY_UNAVAILABLE' : 'ACK|' + documentId + '|' + epoch + '|' + flags + '|' + ackMac;
    },
    // Host only: auth = HMAC(capability, "navdisarm|armId").
    disarm(armId, auth) {
      if (!isArmId(armId) || !authentic(auth, 'navdisarm|' + armId)) return 'REFUSED';
      if (armed !== null && armed.armId === armId) { armed = null; return 'DISARMED'; }
      return 'UNAVAILABLE';
    },
    // Testbed/diagnostic only; never authority.
    snapshot() {
      if (!armed) return null;
      return JSON.stringify({ schemaVersion: 'trace.nav-witness-diagnostic/2', armId: armed.armId, kind: armed.kind,
        recorded: armed.recorded, correction: armed.correction, scriptSubmit: armed.scriptSubmit, fields: armed.fields });
    }
  });
  defineProperty(root, '__traceNavWitness', { configurable: false, value: api });
})(typeof globalThis !== 'undefined' ? globalThis : this);
