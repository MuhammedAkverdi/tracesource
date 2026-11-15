// TRACE V12.7-A1/A2 (A2 FIX1). Runs at WebView2 document creation, before any
// page script. A1 inventories native registrations. A2 observes which registered
// native listener the browser actually invoked for one host-armed interaction.
// A3 proves which elements the HTML parser inserted before an unsafe page script,
// including the M2 source-grammar and exact-byte library prefix, and
// reports the bound node's structure for the host's template-origin decision.
// A5 records which wrapped DOM operation created, cloned, parsed or placed a node
// and binds it to a callsite token only the host's V8 breakpoint can supply.
// None of them is source, jQuery-callback or application-handler authority.
//
// Authority boundary (A2 FIX1): nothing the page can read or write is
// authoritative. Authority state lives only inside this closure. It is built from
// intrinsics captured here before page code runs, and it leaves the closure only
// as bounded structural messages to the WebView2 host, through a postMessage
// function captured here. Host control calls (arm, seal, disarm, snapshot) must
// carry an HMAC over the per-process host capability injected below; the page
// never sees that capability. The page-visible API is diagnostic only. The host
// decides every execution fact itself (ExecutionAuthority.cs).
(() => {
  'use strict';
  const root = globalThis;
  if (root.__traceEventRegistryV2) return;
  try {
    if (root.top !== root && root.top.location.origin !== root.location.origin) return;
  } catch (_) { return; } // Cross-origin frames retain the browser security boundary.
  // Replaced by the host with 64 hex characters at injection time. Any other
  // value leaves host authority unavailable; A1 inventory still works.
  const HOST_CAPABILITY = '@@TRACE_HOST_CAPABILITY@@';

  // ------------------------------------------------------------- intrinsics
  // Captured before any page script. Code that runs after page scripts calls only
  // these, reads own properties of objects created here, and keeps state in Maps,
  // typed arrays or null-prototype objects. No inherited accessor, iterator,
  // setter or replaced method of the page can observe or alter that state.
  const FunctionPrototype = Function.prototype;
  const uncurry = FunctionPrototype.bind.bind(FunctionPrototype.call);
  const apply = Reflect.apply;
  const getPrototypeOf = Object.getPrototypeOf;
  const ownDescriptor = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const objectKeys = Object.keys;
  const freeze = Object.freeze;
  const MapCtor = Map;
  const WeakMapCtor = WeakMap;
  const WeakSetCtor = WeakSet;
  const mapGet = uncurry(Map.prototype.get);
  const mapSet = uncurry(Map.prototype.set);
  const mapHas = uncurry(Map.prototype.has);
  const mapDelete = uncurry(Map.prototype.delete);
  const mapClear = uncurry(Map.prototype.clear);
  const mapForEach = uncurry(Map.prototype.forEach);
  const mapSize = uncurry(ownDescriptor(Map.prototype, 'size').get);
  const weakGet = uncurry(WeakMap.prototype.get);
  const weakSet = uncurry(WeakMap.prototype.set);
  const weakSetHas = uncurry(WeakSet.prototype.has);
  const weakSetAdd = uncurry(WeakSet.prototype.add);
  const charCodeAt = uncurry(String.prototype.charCodeAt);
  const arraySort = uncurry(Array.prototype.sort);
  const jsonStringify = JSON.stringify;
  const jsonParse = JSON.parse;
  const numberIsFinite = Number.isFinite;
  const numberIsInteger = Number.isInteger;
  const arrayIsArray = Array.isArray;
  const boundedCount = (value, min, max) => typeof value === 'number' && numberIsFinite(value) &&
    numberIsInteger(value) && value >= min && value <= max;
  const Uint8 = Uint8Array;
  const Uint32 = Uint32Array;

  const getterOf = (holder, name) => {
    try {
      const descriptor = holder ? ownDescriptor(holder, name) : undefined;
      return descriptor && typeof descriptor.get === 'function' ? uncurry(descriptor.get) : null;
    } catch (_) { return null; }
  };
  const methodOf = (holder, name) => {
    try {
      const value = holder ? holder[name] : undefined;
      return typeof value === 'function' ? value : null;
    } catch (_) { return null; }
  };
  const EventCtor = typeof root.Event === 'function' ? root.Event : null;
  const EventPrototype = EventCtor ? EventCtor.prototype : null;
  const eventTypeOf = getterOf(EventPrototype, 'type');
  const eventPhaseOf = getterOf(EventPrototype, 'eventPhase');
  const eventTargetOf = getterOf(EventPrototype, 'target');
  const eventCurrentTargetOf = getterOf(EventPrototype, 'currentTarget');
  const defaultPreventedOf = getterOf(EventPrototype, 'defaultPrevented');
  const composedPathMethod = methodOf(EventPrototype, 'composedPath');
  const composedPathOf = composedPathMethod ? uncurry(composedPathMethod) : null;
  const trustedPrototypeGetter = getterOf(EventPrototype, 'isTrusted');
  const NodePrototype = typeof root.Node === 'function' ? root.Node.prototype : null;
  const nodeTypeOf = getterOf(NodePrototype, 'nodeType');
  const ownerDocumentOf = getterOf(NodePrototype, 'ownerDocument');
  const rootNodeMethod = methodOf(NodePrototype, 'getRootNode');
  const rootNodeOf = rootNodeMethod ? uncurry(rootNodeMethod) : null;
  const localNameOf = getterOf(typeof root.Element === 'function' ? root.Element.prototype : null, 'localName');
  const ShadowRootPrototype = typeof root.ShadowRoot === 'function' ? root.ShadowRoot.prototype : null;
  const shadowModeOf = getterOf(ShadowRootPrototype, 'mode');
  const shadowHostOf = getterOf(ShadowRootPrototype, 'host');
  const DocumentPrototype = typeof root.Document === 'function' ? root.Document.prototype : null;
  const defaultViewOf = getterOf(DocumentPrototype, 'defaultView');
  const ElementType = typeof root.Element === 'function' ? root.Element : null;
  const CustomEventCtor = typeof root.CustomEvent === 'function' ? root.CustomEvent : null;
  const customDetailOf = getterOf(CustomEventCtor ? CustomEventCtor.prototype : null, 'detail');
  const topOf = getterOf(root, 'top');
  const windowOf = getterOf(root, 'window');
  const documentOf = getterOf(root, 'document');
  const frameCountOf = getterOf(root, 'length');
  const timer = typeof root.setTimeout === 'function' ? root.setTimeout : null;
  const cryptoObject = (() => { try { return root.crypto; } catch (_) { return undefined; } })();
  const randomMethod = methodOf(cryptoObject, 'getRandomValues');
  const fillRandom = randomMethod ? uncurry(randomMethod) : null;
  const webview = (() => { try { return root.chrome && root.chrome.webview ? root.chrome.webview : null; } catch (_) { return null; } })();
  const postMethod = methodOf(webview, 'postMessage');
  const postRaw = postMethod ? uncurry(postMethod) : null;
  const EventTargetPrototype = typeof root.EventTarget === 'function' ? root.EventTarget.prototype : null;
  const nativeAdd = methodOf(EventTargetPrototype, 'addEventListener');
  const nativeRemove = methodOf(EventTargetPrototype, 'removeEventListener');
  const nativeDispatchMethod = methodOf(EventTargetPrototype, 'dispatchEvent');
  const nativeDispatch = nativeDispatchMethod ? uncurry(nativeDispatchMethod) : null;
  const nativeFetch = methodOf(root, 'fetch');
  const initialDocument = root.document;
  const installedAtDocumentStart = (() => { try { return initialDocument && initialDocument.readyState === 'loading'; } catch (_) { return false; } })();
  const installAt = (() => { try { return root.performance && typeof root.performance.now === 'function' ? root.performance.now() : 0; } catch (_) { return 0; } })();
  // V12.7-A3 intrinsics: parser-origin observation and structural reads.
  const MutationObserverCtor = typeof root.MutationObserver === 'function' ? root.MutationObserver : null;
  const MutationObserverPrototype = MutationObserverCtor ? MutationObserverCtor.prototype : null;
  const observeMethod = methodOf(MutationObserverPrototype, 'observe');
  const disconnectMethod = methodOf(MutationObserverPrototype, 'disconnect');
  const takeRecordsMethod = methodOf(MutationObserverPrototype, 'takeRecords');
  const MutationRecordPrototype = typeof root.MutationRecord === 'function' ? root.MutationRecord.prototype : null;
  const recordTypeOf = getterOf(MutationRecordPrototype, 'type');
  const recordTargetOf = getterOf(MutationRecordPrototype, 'target');
  const recordAddedOf = getterOf(MutationRecordPrototype, 'addedNodes');
  const recordRemovedOf = getterOf(MutationRecordPrototype, 'removedNodes');
  const NodeListPrototype = typeof root.NodeList === 'function' ? root.NodeList.prototype : null;
  const nodeListLengthOf = getterOf(NodeListPrototype, 'length');
  const nodeListItemMethod = methodOf(NodeListPrototype, 'item');
  const parentNodeOf = getterOf(NodePrototype, 'parentNode');
  const isConnectedOf = getterOf(NodePrototype, 'isConnected');
  const ElementPrototype = ElementType ? ElementType.prototype : null;
  const namespaceOf = getterOf(ElementPrototype, 'namespaceURI');
  const attributesOf = getterOf(ElementPrototype, 'attributes');
  const firstElementChildOf = getterOf(ElementPrototype, 'firstElementChild');
  const nextElementSiblingOf = getterOf(ElementPrototype, 'nextElementSibling');
  const documentElementOf = getterOf(DocumentPrototype, 'documentElement');
  const contentTypeOf = getterOf(DocumentPrototype, 'contentType');
  const NamedNodeMapPrototype = typeof root.NamedNodeMap === 'function' ? root.NamedNodeMap.prototype : null;
  const namedLengthOf = getterOf(NamedNodeMapPrototype, 'length');
  const namedItemMethod = methodOf(NamedNodeMapPrototype, 'item');
  const AttrPrototype = typeof root.Attr === 'function' ? root.Attr.prototype : null;
  const attrNameOf = getterOf(AttrPrototype, 'name');
  const attrValueOf = getterOf(AttrPrototype, 'value');
  const openerOf = getterOf(root, 'opener');
  const fromCharCode = String.fromCharCode;
  const windowNameOf = getterOf(root, 'name');
  const readyStateOf = getterOf(DocumentPrototype, 'readyState');
  const documentUrlOf = getterOf(DocumentPrototype, 'URL');
  const textContentOf = getterOf(NodePrototype, 'textContent');
  const scriptSrcOf = getterOf(typeof root.HTMLScriptElement === 'function' ? root.HTMLScriptElement.prototype : null, 'src');
  const URLCtor = root.URL;
  const urlOriginOf = getterOf(URLCtor ? URLCtor.prototype : null, 'origin');
  const urlPathOf = getterOf(URLCtor ? URLCtor.prototype : null, 'pathname');

  const currentDocument = () => {
    if (documentOf === null) return initialDocument;
    try { return documentOf(root); } catch (_) { return null; }
  };
  const isTopFrame = () => {
    try { return topOf !== null ? topOf(root) === root : root.top === root; } catch (_) { return false; }
  };

  // ------------------------------------------------------ string validation
  // No regular expressions: RegExp.prototype.test/exec consult page-replaceable
  // properties. Character codes are read with the captured charCodeAt.
  const isLetter = code => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  const isDigit = code => code >= 48 && code <= 57;
  const isLowerHex = code => isDigit(code) || (code >= 97 && code <= 102);
  const SENSITIVE = freeze(['password', 'token', 'secret', 'account', 'card', 'iban', 'auth', 'session']);
  const containsLower = (value, word) => {
    const last = value.length - word.length;
    for (let i = 0; i <= last; i++) {
      let j = 0;
      for (; j < word.length; j++) {
        let code = charCodeAt(value, i + j);
        if (code >= 65 && code <= 90) code += 32;
        if (code !== charCodeAt(word, j)) break;
      }
      if (j === word.length) return true;
    }
    return false;
  };
  // Same grammar as A1: ^[A-Za-z][A-Za-z0-9:_-]{0,63}$, no digit or sensitive word.
  const safeType = value => {
    if (typeof value !== 'string' || value.length < 1 || value.length > 64 || !isLetter(charCodeAt(value, 0))) return null;
    for (let i = 1; i < value.length; i++) {
      const code = charCodeAt(value, i);
      if (isDigit(code)) return null;
      if (!(isLetter(code) || code === 58 || code === 95 || code === 45)) return null;
    }
    for (let i = 0; i < SENSITIVE.length; i++) if (containsLower(value, SENSITIVE[i])) return null;
    return value;
  };
  const safeTag = value => {
    if (typeof value !== 'string' || value.length < 1 || value.length > 32) return null;
    const first = charCodeAt(value, 0);
    if (first < 97 || first > 122) return null;
    for (let i = 1; i < value.length; i++) {
      const code = charCodeAt(value, i);
      if (!((code >= 97 && code <= 122) || isDigit(code) || code === 45)) return null;
    }
    return value;
  };
  const isHex = (value, length) => {
    if (typeof value !== 'string' || value.length !== length) return false;
    for (let i = 0; i < length; i++) if (!isLowerHex(charCodeAt(value, i))) return false;
    return true;
  };
  const ARM_PREFIX = 'trace-arm-';
  const isArmId = value => {
    if (typeof value !== 'string' || value.length !== ARM_PREFIX.length + 32) return false;
    for (let i = 0; i < ARM_PREFIX.length; i++) if (charCodeAt(value, i) !== charCodeAt(ARM_PREFIX, i)) return false;
    for (let i = ARM_PREFIX.length; i < value.length; i++) if (!isLowerHex(charCodeAt(value, i))) return false;
    return true;
  };

  // --------------------------------------------------- HMAC-SHA-256 (private)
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
  const hexValue = code => isDigit(code) ? code - 48 : code >= 97 && code <= 102 ? code - 87 : -1;
  const capabilityKey = (() => {
    if (!isHex(HOST_CAPABILITY, 64)) return null;
    const key = new Uint8(32);
    for (let i = 0; i < 32; i++) key[i] = hexValue(charCodeAt(HOST_CAPABILITY, i * 2)) * 16 + hexValue(charCodeAt(HOST_CAPABILITY, i * 2 + 1));
    return key;
  })();
  // HMAC-SHA-256 over printable ASCII with the host capability. Never exposed.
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
  const randomHex = count => {
    if (fillRandom === null) return null;
    const bytes = new Uint8(count);
    try { fillRandom(cryptoObject, bytes); } catch (_) { return null; }
    return toHex(bytes, count);
  };
  const prefix = (value, count) => {
    let out = '';
    for (let i = 0; i < count && i < value.length; i++) out += value[i];
    return out;
  };
  const documentInstance = randomHex(16);
  const probeType = (() => { const value = randomHex(12); return value === null ? null : 'trace-probe-' + value; })();
  // Shared by every genuine TRACE closure of this host session, unknown to pages.
  const channelType = (() => { const value = mac('trace-realm-channel'); return value === null ? null : 'trace-realm-' + prefix(value, 24); })();

  // --------------------------------------------------------------- A1 state
  const limits = freeze({ registrations: 20000, selector: 256, frames: 32 });
  const executionLimits = freeze({ executions: 4096, dispatches: 64, nestingDepth: 8, pathDepth: 64 });
  const MESSAGE_LIMIT = 20000;
  const reasons = { __proto__: null, PROPERTY_HANDLER_UNOBSERVED: true, UNKNOWN_REGISTRATION_PATHS: true,
    JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE: true, SOURCE_LOCATION_UNAVAILABLE: true };
  const mark = reason => { reasons[reason] = true; };
  // registrationId -> A1 record. A record is created with every field it ever
  // has, and code reads and writes only those own fields, so nothing inherited
  // from Object.prototype is ever consulted.
  const registrations = new MapCtor();
  const objectIds = new WeakMapCtor();
  // target -> Map(eventType + ':' + handlerRuntimeId -> bucket). A bucket is the
  // fixed-shape { first, rest }; rest is a Map(index -> record) for a further
  // registration of the same listener (another capture or options object).
  // No array: an inherited index accessor can never supply or swallow an entry.
  const targets = new WeakMapCtor();
  const wrappers = new WeakMapCtor();
  const ownPrototypes = new WeakSetCtor();
  let nextObject = 0;
  let registrationTotal = 0;
  let registryIncomplete = false;
  let documentEpoch = 0;
  let supported = true;

  // Wrapping is disabled after a late install: listeners registered before the
  // hook would then not deduplicate against TRACE wrappers.
  const eventApiReady = eventTypeOf !== null && eventPhaseOf !== null && eventTargetOf !== null &&
    eventCurrentTargetOf !== null && composedPathOf !== null;
  const executionSupported = eventApiReady && installedAtDocumentStart;
  const channelAvailable = postRaw !== null;

  const idOf = value => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return null;
    let id = weakGet(objectIds, value);
    if (id === undefined) { id = ++nextObject; weakSet(objectIds, value, id); }
    return id;
  };
  const isObjectLike = value => value !== null && (typeof value === 'object' || typeof value === 'function');
  const kindOf = node => {
    if (node === root) return 'WINDOW';
    if (nodeTypeOf === null) return 'OTHER_EVENT_TARGET';
    let type = 0;
    try { type = nodeTypeOf(node); } catch (_) { return 'OTHER_EVENT_TARGET'; }
    return type === 1 ? 'ELEMENT' : type === 9 ? 'DOCUMENT' : type === 11 ? 'DOCUMENT_FRAGMENT' : 'OTHER_EVENT_TARGET';
  };
  const category = target => {
    if (target === root) return 'WINDOW';
    if (target === currentDocument()) return 'DOCUMENT';
    if (nodeTypeOf !== null) return kindOf(target) === 'ELEMENT' ? 'ELEMENT' : 'OTHER_EVENT_TARGET';
    try { return ElementType !== null && target instanceof ElementType ? 'ELEMENT' : 'OTHER_EVENT_TARGET'; } catch (_) { return 'OTHER_EVENT_TARGET'; }
  };
  const tagOf = node => {
    if (localNameOf === null) return null;
    try { return safeTag(localNameOf(node)); } catch (_) { return null; }
  };
  // A node inside a closed shadow tree is invisible to ordinary document code.
  const hiddenFromDocument = node => {
    if (node === root || rootNodeOf === null || shadowModeOf === null) return false;
    let current = node;
    for (let depth = 0; depth < 32; depth++) {
      let top;
      try { top = rootNodeOf(current); } catch (_) { return false; }
      if (kindOf(top) !== 'DOCUMENT_FRAGMENT') return false;
      let mode;
      try { mode = shadowModeOf(top); } catch (_) { return false; }
      if (mode === 'closed') return true;
      try { current = shadowHostOf(top); } catch (_) { return true; }
    }
    return true;
  };
  const flags = options => {
    if (typeof options === 'boolean') return { __proto__: null, capture: options, passive: false, once: false, signal: false };
    if (options === null || options === undefined) return { __proto__: null, capture: false, passive: false, once: false, signal: false };
    // Any object can be a Proxy or can change after the native call. Inspecting
    // it here would repeat application getters/traps and could invent authority.
    mark('OPTIONS_FLAGS_UNVERIFIED');
    return { __proto__: null, capture: null, passive: null, once: null, signal: null };
  };
  // Is this target's EventTarget chain the one this closure hooked?
  const isOwnTarget = target => {
    if (target === root) return true;
    let proto;
    try { proto = getPrototypeOf(target); } catch (_) { return false; }
    const first = proto;
    for (let depth = 0; proto !== null && depth < 32; depth++) {
      if (weakSetHas(ownPrototypes, proto)) {
        if (first !== null && depth > 0) weakSetAdd(ownPrototypes, first);
        return true;
      }
      try { proto = getPrototypeOf(proto); } catch (_) { return false; }
    }
    return false;
  };

  const bucketOf = (target, type, handlerId) => {
    const byKey = weakGet(targets, target);
    return byKey === undefined || typeof type !== 'string' ? undefined : mapGet(byKey, type + ':' + handlerId);
  };
  const bucketSize = bucket => bucket === undefined ? 0 : bucket.rest === null ? 1 : 1 + mapSize(bucket.rest);
  const bucketAt = (bucket, index) => index === 0 ? bucket.first : mapGet(bucket.rest, index - 1);
  const bucketAdd = (target, record) => {
    let byKey = weakGet(targets, target);
    if (byKey === undefined) { byKey = new MapCtor(); weakSet(targets, target, byKey); }
    const key = record.eventType + ':' + record.handlerRuntimeId;
    const bucket = mapGet(byKey, key);
    if (bucket === undefined) { mapSet(byKey, key, { first: record, rest: null }); return; }
    if (bucket.rest === null) bucket.rest = new MapCtor();
    mapSet(bucket.rest, mapSize(bucket.rest), record);
  };
  // target -> Map(handlerRuntimeId -> true): the browser registered this handler
  // on this target under a type TRACE could not read without a second WebIDL
  // conversion (boxed String, toString object). Such a listener may run for any
  // recorded type, so no execution of that handler there can be exact.
  const opaqueTypes = new WeakMapCtor();
  let opaqueTotal = 0;
  const recordAdd = (target, type, handler, options, crossRealm) => {
    if (typeof type !== 'string' && isObjectLike(handler)) {
      mark('NATIVE_REGISTRATION_UNSUPPORTED');
      let byHandler = weakGet(opaqueTypes, target);
      if (byHandler === undefined) {
        if (opaqueTotal >= limits.registrations) { mark('REGISTRY_OVERFLOW'); registryIncomplete = true; return; }
        byHandler = new MapCtor();
        weakSet(opaqueTypes, target, byHandler);
      }
      if (!mapHas(byHandler, idOf(handler))) {
        if (opaqueTotal >= limits.registrations) { mark('REGISTRY_OVERFLOW'); registryIncomplete = true; return; }
        opaqueTotal++;
        mapSet(byHandler, idOf(handler), true);
      }
      return;
    }
    const eventType = safeType(type);
    if (eventType === null || !isObjectLike(handler)) { mark('NATIVE_REGISTRATION_UNSUPPORTED'); return; }
    const parsed = flags(options);
    const handlerId = idOf(handler);
    const bucket = bucketOf(target, eventType, handlerId);
    const size = bucketSize(bucket);
    // The latest registration with this exact capture, and whether one with
    // unknown (object-options) capture exists.
    let old;
    let unknownCapture = false;
    for (let i = 0; i < size; i++) {
      const record = bucketAt(bucket, i);
      if (record.capture === null) unknownCapture = true;
      else if (parsed.capture !== null && record.capture === parsed.capture) old = record;
    }
    if (old !== undefined && old.activeState === 'ACTIVE') {
      if (old.once) { old.activeState = 'UNVERIFIED_ONCE_LIFECYCLE'; mark('NATIVE_ONCE_READD_UNVERIFIED'); }
      if (old.signal) { old.activeState = 'UNVERIFIED_SIGNAL_LIFECYCLE'; mark('NATIVE_SIGNAL_READD_UNVERIFIED'); }
      if (!old.once && !old.signal) { old.activeState = 'UNVERIFIED_DUPLICATE_LIFECYCLE'; mark('NATIVE_DUPLICATE_LIFECYCLE_UNVERIFIED'); }
      // The native call has already occurred. It may have deduplicated, or a
      // hidden document reset may have erased the old listener and created a
      // new one. Either way, the old registration id is no longer exact proof.
      return;
    }
    const uncertainDuplicate = parsed.capture !== null && (unknownCapture || (old !== undefined && old.activeState !== 'INACTIVE'));
    if (registrationTotal >= limits.registrations) { mark('REGISTRY_OVERFLOW'); registryIncomplete = true; return; }
    registrationTotal++;
    const record = {
      registrationId: registrationTotal, registrationSequence: registrationTotal,
      staticCorrelationState: 'SOURCE_AUTHORITY_UNVERIFIED', sourceAuthority: 'UNVERIFIED',
      activeState: crossRealm ? 'UNVERIFIED_CROSS_REALM' : parsed.capture === null ? 'UNVERIFIED_OPTIONS' :
        uncertainDuplicate ? 'UNVERIFIED_DUPLICATE_LIFECYCLE' : 'ACTIVE',
      eventType, mechanism: 'NATIVE_ADD_EVENT_LISTENER', bindingKind: 'DIRECT',
      targetCategory: category(target), targetRuntimeId: idOf(target), handlerRuntimeId: handlerId,
      capture: parsed.capture, passive: parsed.passive, once: parsed.once, signal: parsed.signal,
      delegatedSelector: null, delegateRootRuntimeId: null, namespace: null,
      lifecycleEpoch: documentEpoch, crossRealm: crossRealm === true,
      sourceLine: null, sourceColumn: null, sourceUrlHash: null
    };
    mapSet(registrations, registrationTotal, record);
    if (crossRealm) mark('CROSS_REALM_EVENTTARGET_UNVERIFIED');
    bucketAdd(target, record);
  };
  const recordRemove = (target, type, handler, options) => {
    if (!isObjectLike(handler)) return;
    // WebIDL converts non-string event types inside the native call. Reading the
    // converted value here would invoke application conversion a second time.
    // The browser may have removed any type for this target and handler, so none
    // of those retained records can remain exact authority.
    if (typeof type !== 'string') {
      const byKey = weakGet(targets, target);
      if (byKey !== undefined) {
        const handlerId = idOf(handler);
        mapForEach(byKey, bucket => {
          const size = bucketSize(bucket);
          for (let i = 0; i < size; i++) {
            const record = bucketAt(bucket, i);
            if (record.handlerRuntimeId === handlerId && record.activeState !== 'INACTIVE')
              record.activeState = 'UNVERIFIED_REMOVAL';
          }
        });
      }
      return;
    }
    const eventType = safeType(type);
    if (eventType === null) return;
    const parsed = flags(options);
    const bucket = bucketOf(target, eventType, idOf(handler));
    const size = bucketSize(bucket);
    if (parsed.capture === null) {
      for (let i = 0; i < size; i++) {
        const record = bucketAt(bucket, i);
        if (record.capture !== null && record.activeState === 'ACTIVE') record.activeState = 'UNVERIFIED_REMOVAL';
      }
      return;
    }
    let latest;
    for (let i = 0; i < size; i++) { const record = bucketAt(bucket, i); if (record.capture === parsed.capture) latest = record; }
    if (latest !== undefined) latest.activeState = 'INACTIVE';
  };

  // ---------------------------------------------------------------- A2 state
  const phaseName = phase => phase === 1 ? 'CAPTURING' : phase === 2 ? 'AT_TARGET' : phase === 3 ? 'BUBBLING' : 'NONE';
  const executionStack = new MapCtor();
  const limitSink = { __proto__: null, completion: null };
  const recentInteractions = new MapCtor();
  const usedArmIds = new MapCtor();
  let usedArmCount = 0;
  let interaction = null;
  let interactionSequence = 0;
  let observing = false;
  let observerError = false;
  let executionDepth = 0;
  let staged = null;
  // An Event object can be dispatched more than once; each native dispatch is a
  // separate occurrence. One private capture listener (the sentinel) is added
  // with the native method: on window for the root type, click, at document
  // start, and on each target before the application's first registration of a
  // type there. A click whose composed path reaches window always starts at the
  // window sentinel, so that callback opens the occurrence. Other sentinels
  // continue it. Otherwise a new top node or a non-descending capture position
  // opens a new one. Each arm owns its WeakMaps, so Event objects remain collectible.
  const dispatchSentinels = new MapCtor();
  let targetSentinels = new WeakMapCtor();
  // Window gets sentinels only for click/change. A window listener for other
  // types can change browser behavior (unload blocks the back/forward cache,
  // devicemotion starts sensors). V12.7 NAV: submit is a supported trusted root
  // type; its sentinel is installed on the document instead of window, which is
  // still first in capture order for a form submit and changes no page behavior.
  // Other types use per-target sentinels, and their dispatches are never root authority.
  const rootType = (current, type) => type === current.eventType ||
    (current.eventType === 'interaction' && (type === 'click' || type === 'change' || type === 'submit' || type === 'blur' || type === 'keyup'));
  const MAX_TARGET_SENTINELS = 20000;
  const MAX_OCCURRENCES = 1000000;
  // passive: the sentinel never cancels, so it must not make scrolling wait.
  const SENTINEL_OPTIONS = freeze({ __proto__: null, capture: true, passive: true });
  let targetSentinelCount = 0;
  let targetSentinelFailed = false;
  let sentinelOrderUnverified = false;
  // > 0 while a native document.open/write/writeln of this document runs: page
  // code (scripts, custom-element reactions) can register inside it (A2-B3-04).
  let documentResetDepth = 0;
  // Structural only: event identity, occurrence and type. Emitted when the
  // occurrence is allocated for the armed type or while bound, otherwise when a
  // dispatch record first names it, so idle input on an armed page stays silent.
  const emitOccurrence = (current, occurrence) => {
    if (occurrence.emitted || current.phase === 'SEALED') return;
    occurrence.emitted = true;
    emit(current, 'SENTINEL|' + occurrence.eventId + '|' + occurrence.instanceId + '|' + (safeType(occurrence.type) || '-'), false);
  };
  const observeOccurrence = (event, target) => {
    const current = interaction;
    if (current === null || (current.phase !== 'ARMED' && current.phase !== 'BOUND' && current.phase !== 'SEALED')) return;
    if (current.phase === 'SEALED' && (current.tree === null || current.tree.rootEvent !== event)) return;
    const path = composedPathOf(event);
    const length = path.length;
    let pathIndex = -1;
    for (let i = 0; i < length; i++) if (path[i] === target) { pathIndex = i; break; }
    if (pathIndex < 0) { current.occurrenceOverflow = true; return; }
    // The last node of the composed path is the same from every listener's view.
    const top = path[length - 1];
    const type = eventTypeOf(event);
    const trusted = trustedOf(event);
    const previous = weakGet(current.occurrences, event);
    if (previous !== undefined && target !== root && previous.top === top && previous.type === type && previous.trusted === trusted &&
        ((top === root && mapHas(dispatchSentinels, type)) || previous.pathIndex > pathIndex)) {
      previous.pathIndex = pathIndex;
      return;
    }
    if (current.occurrenceCount >= MAX_OCCURRENCES) {
      current.occurrenceOverflow = true;
      if (current.tree !== null) current.tree.reasons.DISPATCH_OCCURRENCE_LIMIT = true;
      return;
    }
    let eventId = weakGet(current.eventIds, event);
    if (eventId === undefined) {
      if (current.eventCount >= MAX_OCCURRENCES) { current.occurrenceOverflow = true; return; }
      eventId = ++current.eventCount;
      weakSet(current.eventIds, event, eventId);
    }
    const occurrence = { __proto__: null, eventId, instanceId: ++current.occurrenceCount, pathIndex, top, type, trusted, emitted: false };
    weakSet(current.occurrences, event, occurrence);
    if (current.phase === 'BOUND' || rootType(current, type)) emitOccurrence(current, occurrence);
  };
  // One shared listener: the browser deduplicates it per (target, type, capture),
  // so re-adding after a document reset never creates a second observer.
  const occurrenceSentinel = event => { try { observeOccurrence(event, eventCurrentTargetOf(event)); } catch (_) { observerFailed(); } };
  const ensureDispatchSentinel = type => {
    if (!executionSupported || (type !== 'click' && type !== 'change' && type !== 'submit' && type !== 'blur' && type !== 'keyup') || mapHas(dispatchSentinels, type)) return;
    // click/change are observed on window (composed-path root). submit is observed
    // on the document: the document capture listener still precedes any form
    // listener, and no window listener for a form submit is installed.
    const sentinelTarget = type === 'submit' ? currentDocument() : root;
    if (sentinelTarget === null) return;
    let early = false;
    try { apply(nativeAdd, sentinelTarget, [type, occurrenceSentinel, SENTINEL_OPTIONS]); early = installedAtDocumentStart; } catch (_) {}
    mapSet(dispatchSentinels, type, early);
  };
  // True when the target has a sentinel for this type (or needs none).
  const ensureTargetSentinel = (target, type) => {
    if (!executionSupported || safeType(type) === null || target === root) return true;
    let byType = weakGet(targetSentinels, target);
    if (byType !== undefined && mapHas(byType, type)) return true;
    if (targetSentinelCount >= MAX_TARGET_SENTINELS) return false;
    try { apply(nativeAdd, target, [type, occurrenceSentinel, SENTINEL_OPTIONS]); } catch (_) { return false; }
    if (byType === undefined) { byType = new MapCtor(); weakSet(targetSentinels, target, byType); }
    mapSet(byType, type, true);
    targetSentinelCount++;
    return true;
  };

  const refreshObserving = () => {
    observing = interaction !== null && (interaction.phase === 'ARMED' || interaction.phase === 'BOUND');
  };
  const trustedOf = event => {
    try {
      const own = ownDescriptor(event, 'isTrusted');
      if (own && typeof own.get === 'function') return apply(own.get, event, []) === true;
      return trustedPrototypeGetter !== null ? trustedPrototypeGetter(event) === true : null;
    } catch (_) { return null; }
  };
  const trustedCode = trusted => trusted === true ? '1' : trusted === false ? '0' : '-';
  const post = text => { try { postRaw(webview, text); } catch (_) {} };
  // Structural messages to the host. The header carries the per-arm key that only
  // this closure and the host know; the host re-derives every fact from them.
  const emit = (current, body, final) => {
    if (!channelAvailable || current.armKey === null) return;
    // A window listener runs before the document BIND stability check. Keep its
    // tentative key tree private until BIND; tainted candidates publish no ROOT.
    if (!final && current.phase === 'ARMED' && current.keyPendingMessages !== null) {
      if (current.keyBlurTainted) return;
      if (current.keyPendingMessages.length + current.messageCount >= MESSAGE_LIMIT) { current.messageOverflow = true; return; }
      defineProperty(current.keyPendingMessages, current.keyPendingMessages.length, { value: body });
      return;
    }
    if (!final && current.messageCount >= MESSAGE_LIMIT) { current.messageOverflow = true; return; }
    current.messageCount++;
    post('TRACEX1|' + current.armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch + '|' +
      current.messageCount + '|' + body);
  };
  const treeReason = (current, tree, reason) => {
    if (tree.reasons[reason] === true) return;
    tree.reasons[reason] = true;
    if (reason === 'EXECUTION_TRACE_LIMIT' || reason === 'EVENT_PATH_LIMIT') emit(current, 'LIMIT|' + tree.treeId + '|' + reason, false);
  };

  // One dispatch of one Event object. The composed path is read with the native
  // method at first observation, then reduced to what ordinary document code can
  // see: nodes inside closed shadow trees are dropped.
  const newDispatch = (current, tree, event, parentFrame) => {
    const trusted = trustedOf(event);
    const occurrence = weakGet(current.occurrences, event);
    if (occurrence !== undefined) emitOccurrence(current, occurrence);
    const dispatch = {
      __proto__: null,
      dispatchId: tree.dispatchCount + 1,
      eventIdentityId: occurrence === undefined ? 0 : occurrence.eventId,
      dispatchInstanceId: occurrence === undefined ? 0 : occurrence.instanceId,
      role: parentFrame ? 'CHILD' : 'ROOT',
      parentDispatchId: parentFrame ? parentFrame.dispatch.dispatchId : null,
      parentExecutionId: parentFrame ? parentFrame.record.executionId : null,
      nestingDepth: parentFrame ? parentFrame.dispatch.nestingDepth + 1 : 0,
      eventType: safeType(eventTypeOf(event)), isTrusted: trusted, synthetic: trusted !== true,
      rawTargetRuntimeId: null, rawTargetTag: null, rawTargetKind: null, eventTargetRuntimeId: null,
      pathIds: new MapCtor(), pathKinds: new MapCtor(), pathTags: new MapCtor(), pathVisible: 0,
      pathDepth: 0, pathTruncated: false, pathObservedAtPhase: phaseName(eventPhaseOf(event)), tree, limited: false
    };
    try {
      const path = composedPathOf(event);
      const length = path.length;
      let seen = 0;
      for (let i = 0; i < length; i++) {
        const node = path[i];
        if (hiddenFromDocument(node)) continue;
        seen++;
        if (dispatch.pathVisible >= executionLimits.pathDepth) { dispatch.pathTruncated = true; continue; }
        const kind = kindOf(node);
        mapSet(dispatch.pathIds, dispatch.pathVisible, idOf(node));
        mapSet(dispatch.pathKinds, dispatch.pathVisible, kind);
        mapSet(dispatch.pathTags, dispatch.pathVisible, kind === 'ELEMENT' ? tagOf(node) : null);
        dispatch.pathVisible++;
      }
      dispatch.pathDepth = seen;
      if (dispatch.pathVisible > 0) {
        dispatch.rawTargetRuntimeId = mapGet(dispatch.pathIds, 0);
        dispatch.rawTargetKind = mapGet(dispatch.pathKinds, 0);
        dispatch.rawTargetTag = mapGet(dispatch.pathTags, 0);
      }
      const target = eventTargetOf(event);
      dispatch.eventTargetRuntimeId = hiddenFromDocument(target) ? dispatch.rawTargetRuntimeId : idOf(target);
      if (dispatch.role === 'ROOT') {
        const type = eventTypeOf(event);
        let relevant = 0;
        for (let i = 0; i < length; i++) {
          const byKey = weakGet(targets, path[i]);
          if (byKey !== undefined) mapForEach(byKey, bucket => {
            const size = bucketSize(bucket);
            for (let k = 0; k < size; k++) {
              const record = bucketAt(bucket, k);
              if (record.eventType === type && record.activeState === 'ACTIVE' && record.lifecycleEpoch === documentEpoch) relevant++;
            }
          });
        }
        tree.relevantActiveRegistrations = relevant;
      }
    } catch (_) { tree.reasons.EVENT_PATH_UNVERIFIED = true; }
    tree.dispatchCount++;
    mapSet(tree.dispatches, dispatch.dispatchId, dispatch);
    weakSet(tree.dispatchByEvent, event, dispatch);
    if (dispatch.pathTruncated) treeReason(current, tree, 'EVENT_PATH_LIMIT');
    // No occurrence: the sentinel did not observe this dispatch first. A child
    // stays a separate, never-linked dispatch; a root cannot be authoritative.
    if (dispatch.dispatchInstanceId === 0 && dispatch.role === 'ROOT') treeReason(current, tree, 'UNVERIFIED_EARLY_SENTINEL');
    if (dispatch.role === 'ROOT') {
      emit(current, 'ROOT|' + tree.treeId + '|' + dispatch.dispatchId + '|' + (dispatch.eventType === null ? '-' : dispatch.eventType) + '|' +
        trustedCode(trusted) + '|' + (tree.nested ? '1' : '0') + '|' + dispatch.pathDepth + '|' + (dispatch.pathTruncated ? '1' : '0') + '|' +
        (dispatch.rawTargetKind === null ? '-' : dispatch.rawTargetKind) + '|' + (dispatch.rawTargetTag === null ? '-' : dispatch.rawTargetTag) + '|' +
        tree.relevantActiveRegistrations + '|' + dispatch.eventIdentityId + '|' + dispatch.dispatchInstanceId, false);
    } else {
      emit(current, 'DISPATCH|' + tree.treeId + '|' + dispatch.dispatchId + '|' + dispatch.parentDispatchId + '|' + dispatch.parentExecutionId + '|' +
        dispatch.nestingDepth + '|' + (dispatch.eventType === null ? '-' : dispatch.eventType) + '|' + trustedCode(trusted) + '|' + dispatch.pathDepth + '|' + dispatch.eventIdentityId + '|' + dispatch.dispatchInstanceId, false);
    }
    return dispatch;
  };
  const newTree = (current, event, nested) => {
    if (current.phase === 'ARMED' && (eventTypeOf(event) === 'submit' || eventTypeOf(event) === 'blur' ||
        eventTypeOf(event) === 'keyup' || (eventTypeOf(event) === 'change' && keyTarget(event) !== null))) current.keyPendingMessages = [];
    current.treeCount++;
    const tree = { __proto__: null, treeId: current.treeCount, interactionId: current.interactionId, rootEvent: event, root: null,
      dispatches: new MapCtor(), dispatchCount: 0, executions: new MapCtor(), executionCount: 0,
      dispatchByEvent: new WeakMapCtor(), reasons: { __proto__: null }, sealed: false, nested, relevantActiveRegistrations: 0 };
    tree.root = newDispatch(current, tree, event, null);
    return tree;
  };
  const limitedDispatch = (tree, event) => {
    const dispatch = { __proto__: null, limited: true, tree };
    weakSet(tree.dispatchByEvent, event, dispatch);
    return dispatch;
  };
  const qualifies = (current, event) => {
    const type = eventTypeOf(event);
    if (!rootType(current, type) || (current.requireTrusted && trustedOf(event) !== true)) return false;
    if (type === 'change') return selectEligible(current, event) || keyChangeEligible(current, event);
    if (type === 'submit') return submitEligible(current, event);
    if (type === 'blur') return blurEligible(current, event);
    if (type === 'keyup') return keyUpEligible(current, event);
    if (type === 'click') {
      if (current.clickSubmitGesture !== null || (rootType(current, 'submit') &&
          a1buttonTypeOf !== null && a1inputTypeOf !== null && clickedSubmitter(event) !== null)) return false;
      if (current.keySuppressClick && a1clickDetailOf !== null && a1clickDetailOf(event) === 0) return false;
      if (current.keySubmitGesture !== null || current.keyBlurGesture !== null ||
          (current.keyChangeGesture !== null && current.keyChangeGesture.input !== null) ||
          current.keyNavGesture !== null) return false;
    }
    return !selectTarget(event);
  };
  const rootPathCompatible = (dispatch, event) => {
    try {
      const path = composedPathOf(event);
      let visible = 0;
      for (let i = 0; i < path.length; i++) {
        if (hiddenFromDocument(path[i])) continue;
        if (visible < dispatch.pathVisible && mapGet(dispatch.pathIds, visible) !== idOf(path[i])) return false;
        visible++;
      }
      return visible === dispatch.pathDepth;
    } catch (_) { return false; }
  };

  // Exact link only when A1 retained exactly one non-removed registration of this
  // handler on this currentTarget, for this type and phase, in this document epoch.
  const linkOf = (handler, type, phase, target) => {
    const handlerId = weakGet(objectIds, handler);
    const bucket = handlerId === undefined ? undefined : bucketOf(target, type, handlerId);
    const size = bucketSize(bucket);
    let found = null, count = 0;
    for (let i = 0; i < size; i++) {
      const record = bucketAt(bucket, i);
      if (record.activeState === 'INACTIVE') continue;
      if ((record.capture === true && phase === 3) || (record.capture === false && phase === 1)) continue;
      found = record; count++;
    }
    const link = { __proto__: null, state: 'REGISTRATION_NOT_OBSERVED', record: null, candidates: count };
    const opaque = weakGet(opaqueTypes, target);
    if (opaque !== undefined && handlerId !== undefined && mapHas(opaque, handlerId)) { link.state = 'REGISTRATION_LINK_UNVERIFIED'; return link; }
    if (count === 0) return link;
    if (count > 1) { link.state = 'REGISTRATION_LINK_AMBIGUOUS'; return link; }
    if (found.lifecycleEpoch !== documentEpoch || found.activeState === 'UNVERIFIED_DOCUMENT_RESET') { link.state = 'REGISTRATION_EPOCH_STALE'; return link; }
    if (found.crossRealm || registryIncomplete || (found.activeState !== 'ACTIVE' && found.activeState !== 'UNVERIFIED_OPTIONS')) {
      link.state = 'REGISTRATION_LINK_UNVERIFIED'; return link;
    }
    link.state = 'LINKED_EXACT';
    link.record = found;
    return link;
  };

  const pushFrame = frame => {
    mapSet(executionStack, executionDepth, frame);
    executionDepth++;
    return frame;
  };
  const limitedFrame = (tree, dispatch, event) => pushFrame({ __proto__: null, depth: executionDepth, record: limitSink, tree, dispatch, event, limited: true });

  // Returns null when this invocation is not part of the armed interaction.
  // The browser calls a function listener with this === event.currentTarget.
  const enter = (handler, event, callTarget) => {
    const current = interaction;
    // Defense in depth: the browser invokes a listener with this === currentTarget
    // and never while another listener of the same Event is still running. Any
    // other call is code invoking a wrapper, never execution evidence.
    const actualTarget = eventCurrentTargetOf(event);
    if ((callTarget !== undefined && callTarget !== actualTarget) ||
        (executionDepth > 0 && mapGet(executionStack, executionDepth - 1).event === event)) {
      if (current !== null && (current.phase === 'ARMED' || current.phase === 'BOUND')) current.invocationUnverified = true;
      return null;
    }
    let dispatch = null;
    const occurrence = current === null ? null : weakGet(current.occurrences, event);
    const instanceId = occurrence === undefined || occurrence === null ? 0 : occurrence.instanceId;
    if (current !== null && current.phase === 'BOUND' && current.tree.rootEvent === event &&
        instanceId !== 0 && instanceId === current.tree.root.dispatchInstanceId) {
      // Defense in depth: the root occurrence keeps its trust, type and path.
      const rootDispatch = current.tree.root;
      if (trustedOf(event) !== rootDispatch.isTrusted || safeType(eventTypeOf(event)) !== rootDispatch.eventType ||
          !rootPathCompatible(rootDispatch, event)) {
        treeReason(current, current.tree, 'UNVERIFIED_DISPATCH_PATH');
        return null;
      }
      dispatch = current.tree.root;
    } else if (current !== null && current.phase === 'BOUND' && current.tree.rootEvent === event) {
      // A later dispatch of the same Event is never the bound root. It may be
      // represented separately, but cannot add an execution to root authority.
      return null;
    } else if (executionDepth > 0) {
      const parent = mapGet(executionStack, executionDepth - 1);
      if (parent.limited || current === null || parent.tree !== current.tree || parent.tree.sealed)
        return limitedFrame(parent.tree, parent.dispatch, event);
      dispatch = weakGet(parent.tree.dispatchByEvent, event);
      if (dispatch === undefined || (!dispatch.limited && dispatch.dispatchInstanceId !== instanceId)) {
        const tree = parent.tree;
        if (parent.dispatch.nestingDepth + 1 > executionLimits.nestingDepth || tree.dispatchCount >= executionLimits.dispatches) {
          treeReason(current, tree, 'EXECUTION_TRACE_LIMIT');
          dispatch = limitedDispatch(tree, event);
        } else {
          dispatch = newDispatch(current, tree, event, parent);
        }
      }
    } else if (current !== null && current.phase === 'ARMED') {
      if (current.tree !== null && current.tree.rootEvent === event &&
          instanceId !== 0 && instanceId === current.tree.root.dispatchInstanceId &&
          rootPathCompatible(current.tree.root, event)) dispatch = current.tree.root;
      else if (qualifies(current, event)) { current.tree = newTree(current, event, false); dispatch = current.tree.root; }
    }
    if (dispatch === null) return null;
    const tree = dispatch.tree;
    if (dispatch.limited) return limitedFrame(tree, dispatch, event);
    if (tree.executionCount >= executionLimits.executions) {
      treeReason(current, tree, 'EXECUTION_TRACE_LIMIT');
      return limitedFrame(tree, dispatch, event);
    }
    const target = actualTarget;
    const phase = eventPhaseOf(event);
    const link = linkOf(handler, eventTypeOf(event), phase, target);
    const targetId = idOf(target);
    let inPath = false;
    for (let i = 0; i < dispatch.pathVisible; i++) if (mapGet(dispatch.pathIds, i) === targetId) { inPath = true; break; }
    tree.executionCount++;
    const record = {
      __proto__: null,
      executionId: tree.executionCount, interactionId: tree.interactionId, dispatchId: dispatch.dispatchId,
      eventIdentityId: occurrence === undefined || occurrence === null ? 0 : occurrence.eventId,
      dispatchInstanceId: instanceId,
      executionSequence: tree.executionCount,
      registrationId: link.record !== null ? link.record.registrationId : null,
      registrationEpoch: link.record !== null ? link.record.lifecycleEpoch : null,
      handlerRuntimeId: idOf(handler),
      eventType: link.record !== null ? link.record.eventType : dispatch.eventType,
      phase: phaseName(phase), currentTargetRuntimeId: targetId, currentTargetInVisiblePath: inPath,
      registrationLinkState: link.state, linkCandidates: link.candidates,
      lifecycleStateAtExecution: link.record !== null ? link.record.activeState : null,
      executionOccurrence: 'OBSERVED', completion: 'IN_PROGRESS'
    };
    mapSet(tree.executions, record.executionId, record);
    emit(current, 'EXEC|' + tree.treeId + '|' + record.executionId + '|' + record.dispatchId + '|' +
      (record.registrationId === null ? 0 : record.registrationId) + '|' + (record.registrationEpoch === null ? -1 : record.registrationEpoch) + '|' +
      record.registrationLinkState + '|' + record.linkCandidates + '|' + record.phase + '|' +
      (record.lifecycleStateAtExecution === null ? '-' : record.lifecycleStateAtExecution) + '|' + (inPath ? '1' : '0') + '|' + record.eventIdentityId + '|' + instanceId, false);
    return pushFrame({ __proto__: null, depth: executionDepth, record, tree, dispatch, event, limited: false });
  };
  const observerFailed = () => {
    observerError = true;
    if (interaction !== null && interaction.tree !== null) interaction.tree.reasons.EXECUTION_OBSERVER_ERROR = true;
  };

  // Semantic-preserving wrappers. One wrapper per original listener keeps the
  // browser's (type, callback, capture) deduplication identical. Exceptions
  // propagate unchanged: there is no catch around application code.
  const functionWrapper = handler => function (event) {
    a3BeforeCallback();
    let frame = null;
    if (observing || executionDepth > 0) { try { frame = enter(handler, event, this === undefined ? root : this); } catch (_) { frame = null; observerFailed(); } }
    if (frame === null) return apply(handler, this, arguments);
    let returned = false;
    try {
      const value = apply(handler, this, arguments);
      returned = true;
      return value;
    } finally {
      executionDepth = frame.depth;
      frame.record.completion = returned ? 'RETURNED' : 'THREW';
    }
  };
  // A callback-interface listener stays an object: the browser performs the
  // single Get of handleEvent (through this getter) and reports a non-callable
  // value itself, with its own TypeError.
  const objectWrapper = handler => ({
    __proto__: null,
    get handleEvent() {
      a3BeforeCallback();
      const method = handler.handleEvent;
      if (typeof method !== 'function') return method;
      return function (event) {
        let frame = null;
        if (observing || executionDepth > 0) { try { frame = enter(handler, event, undefined); } catch (_) { frame = null; observerFailed(); } }
        if (frame === null) return apply(method, handler, arguments);
        let returned = false;
        try {
          const value = apply(method, handler, arguments);
          returned = true;
          return value;
        } finally {
          executionDepth = frame.depth;
          frame.record.completion = returned ? 'RETURNED' : 'THREW';
        }
      };
    }
  });
  const wrapperFor = handler => {
    let wrapped = weakGet(wrappers, handler);
    if (wrapped === undefined) {
      wrapped = typeof handler === 'function' ? functionWrapper(handler) : objectWrapper(handler);
      weakSet(wrappers, handler, wrapped);
    }
    return wrapped;
  };
  // Extra arguments beyond options are ignored by the browser binding.
  const withListener = (args, listener) => args.length >= 3 ? [args[0], listener, args[2]] : [args[0], listener];

  // --------------------------------------------------- document lifecycle epoch
  // document.open() (explicit, or implicit through document.write) erases every
  // listener of the document, its tree and its window. A private sentinel
  // listener on the document reveals that: when it no longer fires, the epoch
  // advances and no earlier registration can be exact any more.
  let sentinelDocument = null;
  let sentinelSeen = false;
  const sentinel = () => { sentinelSeen = true; };
  const probeReady = probeType !== null && EventCtor !== null && nativeDispatch !== null && nativeAdd !== null;
  const installSentinel = () => {
    sentinelDocument = null;
    if (!probeReady) return;
    const doc = currentDocument();
    try { apply(nativeAdd, doc, [probeType, sentinel, false]); sentinelDocument = doc; } catch (_) {}
  };
  // False also when the sentinel could not be installed: then no epoch can be
  // verified, and the host acknowledgement says so ('e').
  const documentIntact = () => {
    if (!probeReady) return true;
    const doc = currentDocument();
    if (doc === null || doc !== sentinelDocument) return false;
    sentinelSeen = false;
    try { nativeDispatch(doc, new EventCtor(probeType)); } catch (_) { return false; }
    return sentinelSeen;
  };
  let channelListening = false;
  // The channel is page-visible: a page can learn its type and forge any request.
  // Knowing it grants nothing. The only requests are 'add' and 'remove', and the
  // owning closure performs that browser operation itself, with its private
  // wrapper, then records it as UNVERIFIED_CROSS_REALM. The wrapper never leaves
  // this closure, and no request can change a record without the matching native
  // operation. A forged request therefore does what the page could already do
  // with an ordinary addEventListener/removeEventListener call, with less
  // authority. The detail only carries back whether it was performed and the
  // browser's own exception.
  const channelHandler = event => {
    let detail;
    try { detail = customDetailOf(event); } catch (_) { return; }
    try {
      if (!isObjectLike(detail) || getPrototypeOf(detail) !== null || detail.owned !== false) return;
      const target = detail.target;
      if (!isOwnTarget(target)) return;
      const op = detail.op;
      if (op !== 'add' && op !== 'remove') return;
      // Each field is read once. The record is derived from exactly the arguments
      // the browser receives: without withOptions no options reach the browser,
      // so none may reach the record (A2-B3-01).
      const handler = detail.handler, type = detail.type, withOptions = detail.withOptions === true;
      const options = withOptions ? detail.options : undefined;
      detail.owned = true;
      if (!executionSupported || !isObjectLike(handler)) return;
      const wrapped = op === 'add' ? wrapperFor(handler) : weakGet(wrappers, handler);
      if (wrapped === undefined) return;
      // The owner's sentinels for this type and target precede the listener.
      if (op === 'add') { ensureDispatchSentinel(type); ensureTargetSentinel(target, type); }
      detail.performed = true;
      try { apply(op === 'add' ? nativeAdd : nativeRemove, target, withOptions ? [type, wrapped, options] : [type, wrapped]); }
      catch (error) { detail.threw = true; detail.error = error; return; }
      mark('CROSS_REALM_EVENTTARGET_UNVERIFIED');
      if (op === 'add') recordAdd(target, type, handler, options, true);
      else recordRemove(target, type, handler, options);
    } catch (_) { mark('CROSS_REALM_OBSERVER_ERROR'); registryIncomplete = true; }
  };
  const installChannel = () => {
    channelListening = false;
    if (channelType === null || CustomEventCtor === null || customDetailOf === null || nativeAdd === null) return;
    try { apply(nativeAdd, root, [channelType, channelHandler, false]); channelListening = true; } catch (_) {}
  };
  const invalidate = current => {
    removeInternal(current);
    current.phase = 'INVALIDATED';
    refreshObserving();
    emit(current, 'EPOCH|' + documentEpoch, true);
  };
  const resetEpoch = (provenEarly = false) => {
    documentEpoch++;
    mapForEach(registrations, record => { if (record.activeState !== 'INACTIVE') record.activeState = 'UNVERIFIED_DOCUMENT_RESET'; });
    mark('DOCUMENT_RESET_OBSERVED');
    // document.open erased the window and tree listeners. Re-adding the shared
    // sentinel is a native no-op wherever it survived.
    mapClear(dispatchSentinels);
    targetSentinels = new WeakMapCtor();
    targetSentinelCount = 0;
    targetSentinelFailed = false;
    // A later reset cannot repair an earlier unobserved listener that may
    // still precede our sentinel in this document generation.
    sentinelOrderUnverified = sentinelOrderUnverified || !provenEarly;
    ensureDispatchSentinel('click');
    ensureDispatchSentinel('change');
    ensureDispatchSentinel('submit');
    ensureDispatchSentinel('blur');
    ensureDispatchSentinel('keyup');
    ensureTargetSentinel(currentDocument(), 'click');
    ensureTargetSentinel(currentDocument(), 'submit');
    ensureTargetSentinel(currentDocument(), 'blur');
    ensureTargetSentinel(currentDocument(), 'keyup');
    installSentinel();
    installChannel();
    const current = interaction;
    if (current !== null && (current.phase === 'ARMED' || current.phase === 'BOUND')) invalidate(current);
  };
  const settleDocument = () => { try { if (!documentIntact()) resetEpoch(true); } catch (_) { registryIncomplete = true; } };

  // -------------------------------------------------- cross-realm EventTarget
  // A listener added through one realm's EventTarget.prototype to a target of
  // another same-origin realm must use the SAME callback object as the target
  // realm's own calls, or browser deduplication and removal would change. The
  // owning TRACE closure is asked through a private event type that only TRACE
  // closures of this host session know. Without an owner, the browser operation
  // runs with the original listener, unwrapped, and the registration is
  // CROSS_REALM_EVENTTARGET_UNVERIFIED.
  const candidateWindows = target => {
    const list = new MapCtor();
    const add = win => { if (isObjectLike(win) && win !== root && !mapHas(list, win) && mapSize(list) < 34) mapSet(list, win, true); };
    try { if (windowOf !== null) add(windowOf(target)); } catch (_) {}
    try { if (defaultViewOf !== null) add(defaultViewOf(target)); } catch (_) {}
    try { if (ownerDocumentOf !== null && defaultViewOf !== null) { const doc = ownerDocumentOf(target); if (doc !== null) add(defaultViewOf(doc)); } } catch (_) {}
    try {
      const queue = new MapCtor();
      let head = 0, tail = 0;
      mapSet(queue, tail++, topOf !== null ? topOf(root) : root.top);
      while (head < tail && tail <= limits.frames) {
        const win = mapGet(queue, head++);
        add(win);
        const count = frameCountOf !== null ? frameCountOf(win) : 0;
        for (let i = 0; i < count && tail <= limits.frames; i++) mapSet(queue, tail++, win[i]);
      }
    } catch (_) {}
    return list;
  };
  // Asks the owning closure to perform the browser operation. The detail holds
  // only the caller's own arguments and the outcome, never a TRACE function.
  const askOwner = (target, op, handler, type, options, withOptions) => {
    const detail = { __proto__: null, op, target, handler, type, options, withOptions, owned: false, performed: false, threw: false, error: undefined };
    mapForEach(candidateWindows(target), (_, candidate) => {
      if (detail.owned) return;
      try { nativeDispatch(candidate, new CustomEventCtor(channelType, { __proto__: null, detail })); } catch (_) {}
    });
    return detail.owned ? detail : null;
  };
  const crossRealm = (isAdd, thisArg, target, args, type, handler, options) => {
    let owner = null;
    if (channelListening && isObjectLike(handler)) {
      try { owner = askOwner(target, isAdd ? 'add' : 'remove', handler, type, options, args.length > 2); } catch (_) { owner = null; }
    }
    if (owner !== null && owner.performed) {
      // The owner converted the arguments once, in its native call; its exception
      // is the browser's and propagates unchanged.
      if (owner.threw) throw owner.error;
      // A registration made while no owner answered used the original listener.
      // Only primitive arguments here, so the browser converts nothing observable.
      if (!isAdd && !isObjectLike(options) && typeof type === 'string') apply(nativeRemove, thisArg, args);
      mark('CROSS_REALM_EVENTTARGET_UNVERIFIED');
      return undefined;
    }
    const result = apply(isAdd ? nativeAdd : nativeRemove, thisArg, args);
    try {
      if (isAdd) recordAdd(target, type, handler, options, true);
      else recordRemove(target, type, handler, options);
      mark('CROSS_REALM_EVENTTARGET_UNVERIFIED');
    } catch (_) { mark('NATIVE_OBSERVER_ERROR'); registryIncomplete = true; }
    return result;
  };

  // ------------------------------------------------------------------- hooks
  try {
    if (EventTargetPrototype === null || nativeAdd === null || nativeRemove === null) throw Error('missing EventTarget');
    weakSetAdd(ownPrototypes, EventTargetPrototype);
    // An unqualified global addEventListener(...) call has an undefined this; the
    // WebIDL binding then uses this realm's global object.
    const hookAdd = function addEventListener(type, handler) {
      const target = this === undefined || this === null ? root : this;
      const options = arguments.length > 2 ? arguments[2] : undefined;
      if (documentResetDepth > 0 && !documentIntact()) resetEpoch(true);
      // Native installation precedes the application's first registration for
      // this primitive type. No WebIDL conversion or application getter is read.
      ensureDispatchSentinel(type);
      if (!isOwnTarget(target)) return crossRealm(true, this, target, arguments, type, handler, options);
      const observed = ensureTargetSentinel(target, type);
      const result = apply(nativeAdd, this, isObjectLike(handler) && executionSupported ? withListener(arguments, wrapperFor(handler)) : arguments);
      // The browser accepted a listener that no sentinel precedes on this target.
      if (!observed) targetSentinelFailed = true;
      try { recordAdd(target, type, handler, options, false); } catch (_) { mark('NATIVE_OBSERVER_ERROR'); registryIncomplete = true; }
      return result;
    };
    const hookRemove = function removeEventListener(type, handler) {
      const target = this === undefined || this === null ? root : this;
      const options = arguments.length > 2 ? arguments[2] : undefined;
      if (!isOwnTarget(target)) return crossRealm(false, this, target, arguments, type, handler, options);
      // Application code removes with its ORIGINAL listener; the browser holds
      // TRACE's wrapper for that listener.
      const wrapped = isObjectLike(handler) ? weakGet(wrappers, handler) : undefined;
      let result;
      if (wrapped === undefined) result = apply(nativeRemove, this, arguments);
      else {
        result = apply(nativeRemove, this, withListener(arguments, wrapped));
        // An unowned cross-realm add used the original listener. A second native
        // remove is a no-op otherwise, and without an options object it cannot be
        // observed by application getters.
        if (!isObjectLike(options) && typeof type === 'string') apply(nativeRemove, this, arguments);
      }
      try { recordRemove(target, type, handler, options); } catch (_) { mark('NATIVE_REMOVAL_OBSERVER_ERROR'); }
      return result;
    };
    defineProperty(hookAdd, 'length', { value: nativeAdd.length, configurable: true });
    defineProperty(hookRemove, 'length', { value: nativeRemove.length, configurable: true });
    EventTargetPrototype.addEventListener = hookAdd;
    EventTargetPrototype.removeEventListener = hookRemove;
  } catch (_) { supported = false; mark('NATIVE_HOOK_INSTALL_FAILED'); }

  if (supported) {
    // click is already an explicitly supported trusted root type. Installing at
    // document start also covers boxed WebIDL registrations and property handlers.
    ensureDispatchSentinel('click');
    ensureDispatchSentinel('change');
    ensureDispatchSentinel('submit');
    ensureDispatchSentinel('blur');
    ensureDispatchSentinel('keyup');
    ensureTargetSentinel(currentDocument(), 'click');
    ensureTargetSentinel(currentDocument(), 'submit');
    ensureTargetSentinel(currentDocument(), 'blur');
    ensureTargetSentinel(currentDocument(), 'keyup');
    installSentinel();
    installChannel();
    // Explicit document.open and document.write/writeln (implicit open) settle the
    // epoch right after the browser operation returns. Semantics are unchanged:
    // same arguments, this, return value and exceptions.
    const hookDocument = name => {
      const original = methodOf(DocumentPrototype, name);
      const descriptor = original === null ? undefined : ownDescriptor(DocumentPrototype, name);
      if (original === null || descriptor === undefined || !('value' in descriptor)) return;
      const hook = { [name]: function () {
        const own = this === currentDocument();
        if (own) {
          // A foreign realm may already have erased the document probe. Detect
          // that before our own write/open is mistaken for a clean boundary:
          // application listeners could have registered in between.
          try { if (!documentIntact()) resetEpoch(false); }
          catch (_) { registryIncomplete = true; sentinelOrderUnverified = true; }
          documentResetDepth++;
        }
        let result;
        try { result = apply(original, this, arguments); }
        finally { if (own) documentResetDepth--; }
        if (this === currentDocument()) settleDocument();
        return result;
      } }[name];
      defineProperty(hook, 'length', { value: original.length, configurable: true });
      defineProperty(DocumentPrototype, name, { value: hook, writable: descriptor.writable,
        enumerable: descriptor.enumerable, configurable: descriptor.configurable });
    };
    try { hookDocument('open'); hookDocument('write'); hookDocument('writeln'); } catch (_) { mark('DOCUMENT_LIFECYCLE_HOOK_FAILED'); }
  }

  // -------------------------------------------------- V12.7-A3 parser origin
  // A3 asks which source template span produced the clicked node. A matching
  // template is not enough: page script can create an identical element. This
  // observer proves the narrower fact A3 can prove: the node was inserted by the
  // HTML parser of this document before any unproven page script could have run.
  // M2 continues only under a source-AST hash policy; external profile facts are
  // provisional until the host reads and verifies the current V8 text via A8.
  //
  // It is created here, before parsing and before any page script, and observes
  // the whole document. Every page script needs a vector the parser must first
  // insert (a script element, an inline event handler, a javascript: URL, a
  // nested browsing context, contenteditable or a declarative shadow root). Records
  // are delivered in mutation order, so every element inserted before the first
  // unsafe vector record was inserted by the parser. At the first vector the observer is
  // disconnected. M2 ready callbacks and deferred scripts are fenced at the
  // native parser-complete/event boundary before application callbacks execute.
  // Afterwards a click-time node is proven only if it is one of those nodes, still
  // under the parent the parser gave it, with the attributes the parser gave it.
  // No attribute value or text leaves the closure: only tags, booleans, counts and
  // HMACs keyed with the per-arm key.
  const A3_MAX_TRACKED = 200000;
  const A3_MAX_ATTRIBUTE_CHARS = 16777216;
  const A3_MAX_SUBJECTS = 9;
  const A3_MAX_ATTRIBUTES = 64;
  const A3_MAX_VALUE = 65536;
  const A3_MAX_CHAIN = 64;
  const A3_VECTOR_TAGS = freeze({ __proto__: null, script: true, iframe: true, frame: true, frameset: true, object: true, embed: true,
    applet: true, portal: true, fencedframe: true, selectedcontent: true, set: true, animate: true, animatemotion: true, animatetransform: true });
  const a3Nodes = new WeakMapCtor();
  let a3State = 'UNAVAILABLE';
  let a3Reason = 'A3_OBSERVER_NOT_STARTED';
  let a3Observer = null;
  let a3Tracked = 0;
  let a3Chars = 0;
  let a3M2Policy = null;
  let a3M2Snapshot = null;
  let a3M2Extended = false;
  let a3M2Invalid = false;
  let a3M2Jquery = false;
  let a3M2Transient = false;
  const a3M2Libraries = new MapCtor();
  const a3M2Inline = new MapCtor();
  const a3M2External = new MapCtor();
  const a3M2Scripts = new WeakSetCtor();
  const a3M2InlineNodes = new WeakMapCtor();
  let a3M2Batch = 0;
  const a3M2EventTypes = new MapCtor();
  const A3_INTERACTION_HANDLERS = freeze({ __proto__: null,
    onclick: true, ondblclick: true, onchange: true, oninput: true, onsubmit: true, onreset: true,
    onkeydown: true, onkeyup: true, onkeypress: true, onmousedown: true, onmouseup: true, onmousemove: true,
    onmouseover: true, onmouseout: true, onmouseenter: true, onmouseleave: true, onmousewheel: true,
    onpointerdown: true, onpointerup: true, onpointermove: true, onpointerover: true, onpointerout: true,
    onpointerenter: true, onpointerleave: true, onpointercancel: true, ongotpointercapture: true, onlostpointercapture: true,
    ontouchstart: true, ontouchmove: true, ontouchend: true, ontouchcancel: true, onwheel: true, oncontextmenu: true,
    oncopy: true, oncut: true, onpaste: true, ondrag: true, ondragstart: true, ondragend: true,
    ondragenter: true, ondragleave: true, ondragover: true, ondrop: true });
  const a3Lower = value => {
    let out = '';
    for (let i = 0; i < value.length; i++) out += fromCharCode(lowerAscii(charCodeAt(value, i)));
    return out;
  };
  const a3Attribute = (element, name) => {
    const map = attributesOf(element);
    for (let i = 0; i < namedLengthOf(map); i++) {
      const attr = apply(namedItemMethod, map, [i]);
      if (attrNameOf(attr) === name) return attrValueOf(attr);
    }
    return null;
  };
  // No AST of live text. The only admitted inline text is an exact hash of a
  // SOURCE-AST policy injected by the authenticated host before parsing.
  const a3M2Script = element => {
    if (namespaceOf(element) !== 'http://www.w3.org/1999/xhtml') return false;
    if (weakSetHas(a3M2Scripts, element)) return true;
    const type = a3Lower(a3Attribute(element, 'type') || '');
    if (type === 'application/json' || type === 'text/template' || type === 'text/x-jsrender' || type === 'application/ld+json') {
      weakSetAdd(a3M2Scripts, element); return true;
    }
    const src = a3Attribute(element, 'src');
    const async = a3Attribute(element, 'async') !== null;
    // async classic AND async module can execute before EOF. Inline classic
    // defer has no effect. Only parser-inserted external defer/non-async module.
    if (!async && (type === 'module' || (src !== null && a3Attribute(element, 'defer') !== null))) {
      weakSetAdd(a3M2Scripts, element); return true;
    }
    if (type !== '' && type !== 'text/javascript' && type !== 'application/javascript') return false;
    if (async || a3M2Policy === null || textContentOf === null) return false;
    if (src !== null) {
      if ('define' in root || 'require' in root || 'module' in root || 'exports' in root) return false;
      if (scriptSrcOf === null || documentUrlOf === null || urlOriginOf === null || urlPathOf === null) return false;
      const url = new URLCtor(scriptSrcOf(element));
      if (urlOriginOf(url) !== urlOriginOf(new URLCtor(documentUrlOf(currentDocument())))) return false;
      const path = urlPathOf(url);
      const entry = mapGet(a3M2External, path);
      if (entry === undefined || mapSize(a3M2Libraries) >= 512) return false;
      if (entry.profile === 'JQUERY_371_TRANSIENT') {
        if (a3M2Jquery) return false;
        a3M2Jquery = true;
        a3M2Transient = true;
      }
      mapSet(a3M2Libraries, a3Digest(path), entry.hash);
    } else {
      const text = textContentOf(element);
      if (typeof text !== 'string' || text.length > 8 * 1024 * 1024) return false;
      const entry = mapGet(a3M2Inline, a3Digest(text));
      if (entry === undefined) return false;
      if (entry.jquery) {
        const dollar = ownDescriptor(root, '$'), jquery = ownDescriptor(root, 'jQuery');
        if (!a3M2Jquery || !dollar || !jquery || typeof dollar.value !== 'function' || dollar.value !== jquery.value) return false;
      }
      // A declaration must not initialize a pre-existing global accessor/name.
      for (let i = 0; i < entry.names.length; i++) if (entry.names[i] in root) return false;
      weakSet(a3M2InlineNodes, element, { __proto__: null, batch: a3M2Batch, textInsert: false });
    }
    a3M2Extended = true;
    weakSetAdd(a3M2Scripts, element);
    return true;
  };
  const a3Item = (list, index) => apply(nodeListItemMethod, list, [index]);
  const lowerAscii = code => (code >= 65 && code <= 90 ? code + 32 : code);
  // Length-prefixed, so a changed attribute can never serialize like the original.
  const a3Attributes = element => {
    const map = attributesOf(element);
    const count = namedLengthOf(map);
    let out = count + ':';
    for (let i = 0; i < count; i++) {
      const attr = apply(namedItemMethod, map, [i]);
      const name = attrNameOf(attr);
      const value = attrValueOf(attr);
      out += name.length + ':' + name + value.length + ':' + value;
    }
    return out;
  };
  const startsWithLower = (value, word) => {
    if (value.length < word.length) return false;
    for (let i = 0; i < word.length; i++) if (lowerAscii(charCodeAt(value, i)) !== charCodeAt(word, i)) return false;
    return true;
  };
  // A javascript: URL after the URL parser strips tab/newline and C0/space edges.
  const hasScriptUrl = value => {
    let text = '';
    for (let i = 0; i < value.length; i++) {
      const code = charCodeAt(value, i);
      if (code === 9 || code === 10 || code === 13) continue;
      text += value[i];
    }
    const word = 'javascript:';
    for (let i = 0; i + word.length <= text.length; i++) {
      let j = 0;
      for (; j < word.length; j++) if (lowerAscii(charCodeAt(text, i + j)) !== charCodeAt(word, j)) break;
      if (j === word.length) return true;
    }
    return false;
  };
  // One pass over the attributes: the parse-time snapshot and whether the element
  // is a script vector (tag, inline handler, javascript: URL, contenteditable,
  // declarative shadow root).
  const a3Inspect = element => {
    const local = localNameOf(element);
    let lower = '';
    for (let i = 0; i < local.length; i++) lower += fromCharCode(lowerAscii(charCodeAt(local, i)));
    let vector = A3_VECTOR_TAGS[lower] === true && (lower !== 'script' || !a3M2Script(element));
    const map = attributesOf(element);
    const count = namedLengthOf(map);
    let attrs = count + ':';
    for (let i = 0; i < count; i++) {
      const attr = apply(namedItemMethod, map, [i]);
      const name = attrNameOf(attr);
      const value = attrValueOf(attr);
      attrs += name.length + ':' + name + value.length + ':' + value;
      if (A3_INTERACTION_HANDLERS[name] === true) {
        let type = '';
        for (let j = 2; j < name.length; j++) type += name[j];
        mapSet(a3M2EventTypes, type, true);
      }
      if (!vector && ((startsWithLower(name, 'on') && A3_INTERACTION_HANDLERS[name] !== true) || startsWithLower(name, 'contenteditable') ||
          (lower === 'template' && startsWithLower(name, 'shadowroot')) || hasScriptUrl(value))) vector = true;
    }
    return { __proto__: null, attrs, vector };
  };
  // Returns the vector flag, or null when the tracking bound is reached.
  const a3Track = (element, parent) => {
    if (a3Tracked >= A3_MAX_TRACKED || a3Chars >= A3_MAX_ATTRIBUTE_CHARS) return null;
    const inspected = a3Inspect(element);
    a3Tracked++;
    a3Chars += inspected.attrs.length;
    weakSet(a3Nodes, element, { __proto__: null, parent, inserts: 1, removed: false, attrs: inspected.attrs, mutated: false, late: false, m2: a3M2Extended });
    return inspected.vector;
  };  const a3Stop = (state, reason) => {
    if (a3State !== 'RUNNING') return;
    a3State = state;
    a3Reason = reason;
    try { apply(disconnectMethod, a3Observer, []); } catch (_) {}
  };
  // During the prefix: parser insertions (a parser move shows as a second insert).
  // After the first vector in the same delivery: only mark what script may have done.
  const a3Process = records => {
    a3M2Batch++;
    const total = records.length;
    const transient = new WeakSetCtor();
    // Only the exact, subsequently host-verified jQuery profile permits a
    // root fieldset/div that is added AND removed in this same delivery. These
    // nodes and their descendants can never become parser/source candidates.
    if (a3M2Transient) for (let r = 0; r < total; r++) {
      const record = records[r];
      if (recordTypeOf(record) !== 'childList' || recordTargetOf(record) !== documentElementOf(currentDocument())) continue;
      const added = recordAddedOf(record);
      for (let i = 0; i < nodeListLengthOf(added); i++) {
        const node = a3Item(added, i);
        if (nodeTypeOf(node) !== 1 || isConnectedOf(node) || (localNameOf(node) !== 'fieldset' && localNameOf(node) !== 'div')) continue;
        for (let j = r + 1; j < total; j++) {
          const later = records[j];
          if (recordTypeOf(later) !== 'childList' || recordTargetOf(later) !== recordTargetOf(record)) continue;
          const removed = recordRemovedOf(later);
          for (let k = 0; k < nodeListLengthOf(removed); k++) if (a3Item(removed, k) === node) weakSetAdd(transient, node);
        }
      }
    }
    const temporary = node => {
      for (let i = 0; node !== null && i < A3_MAX_CHAIN; i++, node = parentNodeOf(node)) if (weakSetHas(transient, node)) return true;
      return false;
    };
    for (let r = 0; r < total; r++) {
      const record = records[r];
      if (temporary(recordTargetOf(record))) continue;
      const type = recordTypeOf(record);
      const running = a3State === 'RUNNING';
      if (type === 'attributes') {
        const tracked = weakGet(a3Nodes, recordTargetOf(record));
        if (tracked !== undefined) tracked.mutated = true;
        if (running) { if (a3M2Extended) a3M2Invalid = true; a3Stop('ENDED', 'A3_ATTRIBUTE_MUTATION_DURING_PARSE'); }
        continue;
      }
      if (type === 'characterData' && running && a3M2Extended) {
        a3M2Invalid = true; a3Stop('ENDED', 'A3_UNEXPLAINED_MUTATION'); continue;
      }
      if (type !== 'childList') continue;
      const inline = weakGet(a3M2InlineNodes, recordTargetOf(record));
      if (inline !== undefined && running) {
        // A split network chunk must not turn an admitted inert prefix into a
        // longer active script. Only its original text insertion is explainable,
        // in the same delivery in which the full hash was inspected.
        if (inline.batch !== a3M2Batch || inline.textInsert || nodeListLengthOf(recordRemovedOf(record)) !== 0) {
          a3M2Invalid = true; a3Stop('ENDED', 'A3_INLINE_SOURCE_CHANGED');
        }
        inline.textInsert = true;
      }
      const removed = recordRemovedOf(record);
      const removedCount = nodeListLengthOf(removed);
      for (let i = 0; i < removedCount; i++) {
        const removedNode = a3Item(removed, i);
        if (temporary(removedNode)) continue;
        if (a3State === 'RUNNING' && a3M2Extended) { a3M2Invalid = true; a3Stop('ENDED', 'A3_UNEXPLAINED_MUTATION'); }
        const tracked = weakGet(a3Nodes, removedNode);
        if (tracked === undefined) continue;
        if (a3State === 'RUNNING') tracked.removed = true; else tracked.late = true;
      }
      const added = recordAddedOf(record);
      const addedCount = nodeListLengthOf(added);
      const target = recordTargetOf(record);
      for (let i = 0; i < addedCount; i++) {
        const node = a3Item(added, i);
        if (temporary(node)) continue;
        if (nodeTypeOf(node) !== 1) continue;
        if (a3State === 'RUNNING' && a3M2Transient && target === documentElementOf(currentDocument()) &&
            (localNameOf(node) === 'fieldset' || localNameOf(node) === 'div')) {
          // An interrupted support test has no same-delivery removal witness;
          // its script-created node must never enter the parser/source ledger.
          a3M2Invalid = true; a3Stop('ENDED', 'A3_JQUERY_TRANSIENT_UNPROVEN'); continue;
        }
        const tracked = weakGet(a3Nodes, node);
        if (a3State !== 'RUNNING') { if (tracked !== undefined) tracked.late = true; continue; }
        let vector;
        if (tracked !== undefined) { tracked.inserts++; tracked.parent = target; vector = a3Inspect(node).vector; }
        else if ((vector = a3Track(node, target)) === null) { a3Stop('OVERFLOW', 'A3_TRACKING_LIMIT'); continue; }
        if (vector) a3Stop('ENDED', 'A3_SCRIPT_VECTOR');
      }
    }
  };
  const a3Callback = records => {
    try {
      a3Process(records);
      if (a3State !== 'RUNNING' && a3Observer !== null) {
        // Anything queued after the vector is still marked, never tracked.
        try { a3Process(apply(takeRecordsMethod, a3Observer, [])); } catch (_) {}
      }
    } catch (_) {
      a3Stop('ENDED', 'A3_OBSERVER_ERROR');
    }
    // V12.7-A4: attribute lineage continues exactly where the parse prefix ends.
    if (a3State !== 'RUNNING') { a4Start(); a5Start(); }
  };
  // A1's existing listener wrapper fences ANY application event callback before
  // it runs, including a callback-interface getter. It is a stop signal, never
  // positive mutation authority; source-AST and byte profiles remain required.
  const a3BeforeCallback = () => {
    if (a3State !== 'RUNNING' || !a3M2Extended) return;
    try { a3Process(apply(takeRecordsMethod, a3Observer, [])); }
    catch (_) { a3M2Invalid = true; }
    a3Stop('ENDED', 'A3_CALLBACK_DURING_PARSE');
    a4Start(); a5Start();
  };

  // ------------------------------------------------ V12.7-A4 attribute lineage
  // A3 proves a node was inserted by the parser and, at click time, carries the
  // attribute set the parser gave it. That is not attribute provenance: page code
  // can write an attribute and later restore it (a -> b -> a), or write the same
  // value again. A4 therefore keeps a TRACE-owned observer running from the moment
  // A3's parse-prefix observer ends (its first script vector, before that script
  // runs) until the page is gone. It is created here with captured intrinsics and
  // is unreachable from page code, which can neither disconnect it nor take its
  // records. It retains no attribute value: per A3-tracked element only the NAMES
  // of attributes that were ever written (bounded), and the set of A3-tracked
  // elements that were ever removed or inserted again. Every flag is sticky;
  // overflow is sticky and global, so a write can never disappear into
  // "never written".
  const A4_MAX_NAMES = 64;
  const A4_MAX_NODES = A3_MAX_TRACKED;
  const A4_MAX_CHAIN = 4096;
  const attributeNameOf = getterOf(MutationRecordPrototype, 'attributeName');
  const inputValueOf = getterOf(typeof root.HTMLInputElement === 'function' ? root.HTMLInputElement.prototype : null, 'value');
  const inputCheckedOf = getterOf(typeof root.HTMLInputElement === 'function' ? root.HTMLInputElement.prototype : null, 'checked');
  const optionSelectedOf = getterOf(typeof root.HTMLOptionElement === 'function' ? root.HTMLOptionElement.prototype : null, 'selected');
  const a4Writes = new WeakMapCtor();
  const a4Moved = new WeakSetCtor();
  let a4State = 'NOT_STARTED';
  let a4Reason = '-';
  let a4Observer = null;
  let a4Nodes = 0;
  const a4Fail = (state, reason) => { if (a4State === 'RUNNING' || a4State === 'NOT_STARTED') { a4State = state; a4Reason = reason; } };
  // A parser-inserted element removed or inserted again after the prefix: while
  // detached its attribute writes are not observable, so its lineage is lost.
  const a4MarkMoved = list => {
    const count = nodeListLengthOf(list);
    for (let i = 0; i < count; i++) {
      const node = a3Item(list, i);
      if (weakGet(a3Nodes, node) !== undefined) weakSetAdd(a4Moved, node);
    }
  };
  const a4Process = records => {
    const total = records.length;
    for (let r = 0; r < total; r++) {
      const record = records[r];
      const type = recordTypeOf(record);
      if (type === 'attributes') {
        const target = recordTargetOf(record);
        if (weakGet(a3Nodes, target) === undefined) continue;
        const name = attributeNameOf(record);
        let entry = weakGet(a4Writes, target);
        if (entry === undefined) {
          if (a4Nodes >= A4_MAX_NODES) { a4Fail('OVERFLOW', 'A4_WRITE_TRACKING_LIMIT'); continue; }
          entry = { __proto__: null, names: new MapCtor(), overflow: false };
          weakSet(a4Writes, target, entry);
          a4Nodes++;
        }
        if (entry.overflow) continue;
        if (typeof name !== 'string' || name.length > 256 || (!mapHas(entry.names, name) && mapSize(entry.names) >= A4_MAX_NAMES)) entry.overflow = true;
        else mapSet(entry.names, name, true);
        continue;
      }
      if (type !== 'childList') continue;
      a4MarkMoved(recordRemovedOf(record));
      a4MarkMoved(recordAddedOf(record));
    }
  };
  const a4Callback = records => {
    try { a4Process(records); } catch (_) { a4Fail('ERROR', 'A4_OBSERVER_ERROR'); }
  };
  const a4Start = () => {
    if (a4State !== 'NOT_STARTED') return;
    if (attributeNameOf === null || a3Observer === null) { a4State = 'UNAVAILABLE'; a4Reason = 'A4_INTRINSICS_UNAVAILABLE'; return; }
    try {
      a4Observer = new MutationObserverCtor(a4Callback);
      apply(observeMethod, a4Observer, [currentDocument(), { __proto__: null, childList: true, subtree: true, attributes: true }]);
      a4State = 'RUNNING';
    } catch (_) {
      a4State = 'UNAVAILABLE';
      a4Reason = 'A4_OBSERVER_ERROR';
    }
  };
  // Browser-created nodes that exist before this closure ran (no page script yet).
  // 'OVERFLOW', 'VECTOR' (an existing element could already run script) or 'OK'.
  const a3TrackExisting = () => {
    const doc = currentDocument();
    const top = documentElementOf(doc);
    if (top === null) return 'OK';
    let vector = false;
    let node = top;
    let parent = doc;
    const parents = new MapCtor();
    let depth = 0;
    while (node !== null) {
      const tracked = a3Track(node, parent);
      if (tracked === null) return 'OVERFLOW';
      if (tracked) vector = true;
      const child = firstElementChildOf(node);
      if (child !== null) { mapSet(parents, depth++, parent); parent = node; node = child; continue; }
      let next = nextElementSiblingOf(node);
      while (next === null && depth > 0) { node = parent; parent = mapGet(parents, --depth); next = nextElementSiblingOf(node); }
      node = next;
    }
    return vector ? 'VECTOR' : 'OK';
  };
  (() => {
    try {
      if (MutationObserverCtor === null || observeMethod === null || disconnectMethod === null || takeRecordsMethod === null ||
          recordTypeOf === null || recordTargetOf === null || recordAddedOf === null || recordRemovedOf === null || nodeListLengthOf === null ||
          nodeListItemMethod === null || parentNodeOf === null || isConnectedOf === null || namespaceOf === null || attributesOf === null ||
          firstElementChildOf === null || nextElementSiblingOf === null || documentElementOf === null || namedLengthOf === null ||
          namedItemMethod === null || attrNameOf === null || attrValueOf === null || localNameOf === null || nodeTypeOf === null) {
        a3Reason = 'A3_INTRINSICS_UNAVAILABLE'; return;
      }
      if (!installedAtDocumentStart) { a3Reason = 'A3_INSTALLED_AFTER_PARSE_START'; return; }
      if (!isTopFrame()) { a3Reason = 'A3_FRAME_DOCUMENT_UNSUPPORTED'; return; }
      // The HTML tokenizer's attribute values only; an XML parse normalizes them differently.
      if (contentTypeOf === null || contentTypeOf(currentDocument()) !== 'text/html') { a3Reason = 'A3_NON_HTML_DOCUMENT'; return; }
      // Another same-origin window could script this document during parsing.
      if (openerOf === null || openerOf(root) !== null) { a3Reason = 'A3_OPENER_PRESENT'; return; }
      if (windowNameOf === null || windowNameOf(root) !== '') { a3Reason = 'A3_WINDOW_NAME_PRESENT'; return; }
      a3Observer = new MutationObserverCtor(a3Callback);
      const existing = a3TrackExisting();
      if (existing === 'OVERFLOW') { a3Reason = 'A3_TRACKING_LIMIT'; a3State = 'OVERFLOW'; a4Start(); return; }
      if (existing === 'VECTOR') { a3Reason = 'A3_SCRIPT_VECTOR'; a3State = 'ENDED'; a4Start(); return; }
      apply(observeMethod, a3Observer, [currentDocument(), { __proto__: null, childList: true, subtree: true, attributes: true, characterData: true }]);
      a3State = 'RUNNING';
      a3Reason = '-';
      // Stop BEFORE a user/event callback or any deferred/module script runs.
      // Hover/pointer handlers may fire on layout, so names alone are not proof.
      const finish = reason => {
        if (a3State !== 'RUNNING') return;
        a3Process(apply(takeRecordsMethod, a3Observer, []));
        a3Stop('ENDED', reason);
        a4Start(); a5Start();
      };
      apply(nativeAdd, currentDocument(), ['readystatechange', () => {
        if (readyStateOf === null || readyStateOf(currentDocument()) !== 'loading') finish('A3_PARSE_COMPLETE');
      }, true]);
      apply(nativeAdd, currentDocument(), ['DOMContentLoaded', () => finish('A3_PARSE_COMPLETE'), true]);
      apply(nativeAdd, root, ['load', event => { if (eventTargetOf(event) === root || eventTargetOf(event) === currentDocument()) finish('A3_PARSE_COMPLETE'); }, true]);
      const handlers = objectKeys(A3_INTERACTION_HANDLERS);
      for (let i = 0; i < handlers.length; i++) {
        let type = '';
        for (let j = 2; j < handlers[i].length; j++) type += handlers[i][j];
        apply(nativeAdd, root, [type, () => {
          if (a3M2Extended || mapHas(a3M2EventTypes, type)) finish('A3_EVENT_DURING_PARSE');
        }, true]);
      }
    } catch (_) {
      a3State = 'UNAVAILABLE';
      a3Reason = 'A3_OBSERVER_ERROR';
    }
  })();

  // Structural facts of the bound root event's raw target (A2's runtime node, the
  // first node of the visible composed path) and its element ancestors. Read once,
  // synchronously at BIND, with the intrinsics above. Values stay in this closure.
  const a3Subject = (node, doc) => {
    const tag = safeTag(localNameOf(node));
    const html = namespaceOf(node) === 'http://www.w3.org/1999/xhtml';
    const inDocument = isConnectedOf(node) === true && ownerDocumentOf(node) === doc && (rootNodeOf === null || rootNodeOf(node) === doc);
    const tracked = weakGet(a3Nodes, node);
    const subject = { __proto__: null, tag, html, inDocument, tracked: tracked !== undefined && !(tracked.m2 && a3M2Invalid), m2: tracked !== undefined && tracked.m2,
      parserRepair: tracked !== undefined && (tracked.inserts !== 1 || tracked.removed),
      moved: tracked !== undefined && (tracked.late || parentNodeOf(node) !== tracked.parent),
      changed: false, limit: false, count: 0, names: new MapCtor(), values: new MapCtor(), runtimeId: idOf(node) };
    const map = attributesOf(node);
    const count = namedLengthOf(map);
    if (count > A3_MAX_ATTRIBUTES) { subject.limit = true; return subject; }
    for (let i = 0; i < count; i++) {
      const attr = apply(namedItemMethod, map, [i]);
      const name = attrNameOf(attr);
      const value = attrValueOf(attr);
      if (name.length > 256 || value.length > A3_MAX_VALUE) { subject.limit = true; return subject; }
      mapSet(subject.names, i, name);
      mapSet(subject.values, i, value);
    }
    subject.count = count;
    if (tracked !== undefined) subject.changed = tracked.mutated || a3Attributes(node) !== tracked.attrs;
    return subject;
  };
  // G8 uses the SAME A3 raw node at BIND. Values remain in this closure;
  // only a path and its structural digest enter the authenticated stream.
  const g8First = getterOf(NodePrototype, 'firstChild');
  const g8Next = getterOf(NodePrototype, 'nextSibling');
  const g8Name = getterOf(NodePrototype, 'nodeName');
  const g8Value = getterOf(NodePrototype, 'nodeValue');
  const g8Previous = getterOf(MutationRecordPrototype, 'previousSibling');
  const g8DocumentTypePrototype = typeof root.DocumentType === 'function' ? root.DocumentType.prototype : null;
  const g8Public = getterOf(g8DocumentTypePrototype, 'publicId');
  const g8System = getterOf(g8DocumentTypePrototype, 'systemId');
  const g8Edits = new MapCtor();
  let g8Count = 0, g8Invalid = g8Public === null || g8System === null, g8Observer = null;
  const g8Consume = records => {
    try {
      for (let i = 0; i < records.length; i++) {
        const r = records[i], type = recordTypeOf(r);
        if (type === 'childList' && readyStateOf(currentDocument()) === 'loading' && nodeListLengthOf(recordRemovedOf(r)) === 0) continue;
        if (++g8Count > 8192) { g8Invalid = true; return; }
        mapSet(g8Edits, g8Count, r);
      }
    } catch (_) { g8Invalid = true; }
  };
  try {
    g8Observer = new MutationObserverCtor(g8Consume);
    apply(observeMethod, g8Observer, [currentDocument(), { __proto__: null, childList: true, subtree: true, attributes: true, characterData: true }]);
  } catch (_) { g8Invalid = true; }
  const g8Capture = target => {
    if (g8Observer === null) return null;
    g8Consume(apply(takeRecordsMethod, g8Observer, []));
    if (g8Invalid || readyStateOf(currentDocument()) === 'loading') return null;
    let budget = 0;
    const critical = new MapCtor(), branches = new MapCtor();
    const shape = n => {
      if (++budget > 8192) throw Error('G8_TREE_LIMIT');
      mapSet(critical, n, true);
      const type = nodeTypeOf(n), attrs = [], children = [];
      if (type === 1) {
        if (namespaceOf(n) !== 'http://www.w3.org/1999/xhtml' || localNameOf(n) === 'template') throw Error('G8_TREE_PROFILE');
        const a = attributesOf(n);
        for (let i = 0; i < namedLengthOf(a); i++) { const v = apply(namedItemMethod, a, [i]); attrs[attrs.length] = [attrNameOf(v), attrValueOf(v)]; }
        arraySort(attrs, (a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
      }
      for (let c = g8First(n); c !== null; c = g8Next(c)) children[children.length] = shape(c);
      const row = [type,g8Name(n),g8Value(n) || '',attrs,children,null];
      if (type === 10) { row[6] = g8Public(n); row[7] = g8System(n); }
      return row;
    };
    const path = [], prefix = [];
    let n = target;
    const targetShape = shape(target);
    for (let p = parentNodeOf(n); p !== null; n = p, p = parentNodeOf(n)) {
      mapSet(critical, p, true); mapSet(branches, p, n);
      const prior = []; let index = 0;
      for (let s = g8First(p); s !== n; s = g8Next(s)) { if (s === null) throw Error('G8_PATH'); prior[prior.length] = shape(s); index++; }
      const attrs = [];
      if (nodeTypeOf(p) === 1) { const a = attributesOf(p); for (let i = 0; i < namedLengthOf(a); i++) { const v = apply(namedItemMethod,a,[i]); attrs[attrs.length]=[attrNameOf(v),attrValueOf(v)]; } arraySort(attrs,(a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0); }
      path[path.length] = index;
      prefix[prefix.length] = [nodeTypeOf(p),g8Name(p),g8Value(p)||'',attrs,null,null,null,prior];
    }
    if (n !== currentDocument()) return null;
    let touched = false;
    mapForEach(g8Edits, r => {
      const t = recordTargetOf(r);
      if (!mapHas(critical,t)) return;
      if (recordTypeOf(r) !== 'childList' || !mapHas(branches,t)) { touched = true; return; }
      const branch = mapGet(branches,t), previous = g8Previous(r);
      let later = false;
      for (let s = branch; s !== null; s = g8Next(s)) if (s === previous) later = true;
      const removed = recordRemovedOf(r), added = recordAddedOf(r);
      for(let i=0;i<nodeListLengthOf(removed);i++) if(mapHas(critical,a3Item(removed,i))) touched=true;
      for(let i=0;i<nodeListLengthOf(added);i++) if(mapHas(critical,a3Item(added,i))) touched=true;
      if (!later) touched = true;
    });
    // Reverse without consulting page-replaceable Array methods.
    const indices = [], ancestors = [];
    for(let i=path.length-1;i>=0;i--) { indices[indices.length]=path[i]; ancestors[ancestors.length]=prefix[i]; }
    return { __proto__: null, path:indices, hash:a3Digest(jsonStringify([ancestors,targetShape])), touched };
  };
  const a3Capture = (current, event) => {
    const facts = { __proto__: null, state: a3State, reason: a3Reason, epoch: documentEpoch, error: false, count: 0, subjects: new MapCtor() };
    current.a3 = facts;
    try {
      const path = composedPathOf(event);
      let node = null;
      for (let i = 0; i < path.length; i++) { if (!hiddenFromDocument(path[i])) { node = path[i]; break; } }
      const doc = currentDocument();
      try { facts.g8 = nodeTypeOf(node) === 1 ? g8Capture(node) : null; } catch (_) { facts.g8 = null; }
      for (let level = 0; node !== null && node !== undefined && level < A3_MAX_SUBJECTS; level++) {
        if (nodeTypeOf(node) !== 1) break;
        const subject = a3Subject(node, doc);
        mapSet(facts.subjects, level, subject);
        facts.count++;
        node = parentNodeOf(node);
      }
    } catch (_) { facts.error = true; }
  };
  const a3Utf8 = text => {
    const bytes = new Uint8(text.length * 3 + 1);
    let n = 0;
    for (let i = 0; i < text.length; i++) {
      let code = charCodeAt(text, i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        const next = charCodeAt(text, i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00); i++; }
      }
      if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
      if (code < 0x80) bytes[n++] = code;
      else if (code < 0x800) { bytes[n++] = 0xc0 | (code >> 6); bytes[n++] = 0x80 | (code & 63); }
      else if (code < 0x10000) { bytes[n++] = 0xe0 | (code >> 12); bytes[n++] = 0x80 | ((code >> 6) & 63); bytes[n++] = 0x80 | (code & 63); }
      else { bytes[n++] = 0xf0 | (code >> 18); bytes[n++] = 0x80 | ((code >> 12) & 63); bytes[n++] = 0x80 | ((code >> 6) & 63); bytes[n++] = 0x80 | (code & 63); }
    }
    return { bytes, length: n };
  };
  const a3Digest = text => { const encoded = a3Utf8(text); return toHex(sha256(encoded.bytes, encoded.length), 32); };
  // HMAC-SHA-256 keyed with the per-arm key: the host recomputes it over the
  // server's source digests; the plain digest of a live value never leaves.
  const a3Mac = (key, message) => {
    const inner = new Uint8(64 + message.length);
    for (let i = 0; i < 64; i++) inner[i] = (i < 32 ? key[i] : 0) ^ 0x36;
    for (let i = 0; i < message.length; i++) inner[64 + i] = charCodeAt(message, i);
    const innerHash = sha256(inner, 64 + message.length);
    const outer = new Uint8(96);
    for (let i = 0; i < 64; i++) outer[i] = (i < 32 ? key[i] : 0) ^ 0x5c;
    for (let i = 0; i < 32; i++) outer[64 + i] = innerHash[i];
    return toHex(sha256(outer, 96), 32);
  };
  const flag = value => (value ? '1' : '0');
  // Its own stream (TRACET1): the A2 stream grammar is unchanged. Same header:
  // arm id, per-arm key, document instance, epoch, gap-free sequence.
  // Nothing is posted when the observer never started (no parser-origin evidence
  // exists); the host then keeps every A3 fact UNVERIFIED.
  const a3Emit = current => {
    const facts = current.a3;
    if (facts === undefined || facts === null || current.tree === null || !channelAvailable || facts.state === 'UNAVAILABLE') return;
    const key = new Uint8(32);
    for (let i = 0; i < 32; i++) key[i] = hexValue(charCodeAt(current.armKey, i * 2)) * 16 + hexValue(charCodeAt(current.armKey, i * 2 + 1));
    let sequence = 0;
    const send = body => { sequence++; post('TRACET1|' + current.armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch + '|' + sequence + '|' + body); };
    const rootDispatch = current.tree.root;
    send('BEGIN|' + current.tree.treeId + '|' + rootDispatch.eventIdentityId + '|' + rootDispatch.dispatchInstanceId + '|' + facts.state + '|' +
      facts.reason + '|' + facts.epoch + '|' + flag(facts.error) + '|' + facts.count);
    if (a3M2Extended) {
      send('M2|' + a3M2Snapshot + '|' + mapSize(a3M2Libraries));
      let index = 0;
      mapForEach(a3M2Libraries, (hash, path) => send('LIB|' + index++ + '|' + path + '|' + hash));
    }
    let total = 0;
    if (facts.g8 && facts.count > 0) {
      const g = facts.g8;
      let path = ''; for (let i=0;i<g.path.length;i++) path += (i ? ',' : '') + g.path[i];
      send('G8|' + mapGet(facts.subjects,0).runtimeId + '|' + path + '|' + g.hash + '|' + flag(g.touched));
    }
    for (let level = 0; level < facts.count; level++) {
      const s = mapGet(facts.subjects, level);
      send('NODE|' + level + '|' + (s.tag === null ? '-' : s.tag) + '|' + flag(s.html) + '|' + flag(s.inDocument) + '|' + flag(s.tracked) + '|' +
        flag(s.parserRepair) + '|' + flag(s.moved) + '|' + flag(s.changed) + '|' + flag(s.limit) + '|' + s.count + '|' + s.runtimeId + '|' + flag(s.m2));
      for (let i = 0; i < s.count; i++) {
        const name = mapGet(s.names, i);
        send('ATTR|' + level + '|' + i + '|' + a3Mac(key, a3Digest('n\u0000' + name)) + '|' + a3Mac(key, a3Digest('a\u0000' + name + '\u0000' + mapGet(s.values, i))));
        total++;
      }
    }
    send('END|' + facts.count + '|' + total);
    current.a3 = null;
  };

  // V12.7-A4 facts of the same subjects, read synchronously at BIND right after A3's.
  // Per attribute of the live NamedNodeMap (same order as A3's ATTR): whether a
  // reflected DOM property has diverged from it. Per subject: every attribute name
  // ever written after the parse prefix, and whether the element or any ancestor
  // up to the document is not an untouched parser node (lineage).
  const a4Divergent = (node, tag, name, value) => {
    if (tag === 'input' && name === 'value') return inputValueOf === null || inputValueOf(node) !== value;
    if (tag === 'input' && name === 'checked') return inputCheckedOf === null || inputCheckedOf(node) !== true;
    if (tag === 'option' && name === 'selected') return optionSelectedOf === null || optionSelectedOf(node) !== true;
    return false;
  };
  const a4Lineage = (node, doc) => {
    let current = node;
    for (let depth = 0; current !== doc; depth++) {
      if (current === null) return 'DETACHED';
      if (depth >= A4_MAX_CHAIN) return 'LIMIT';
      const tracked = weakGet(a3Nodes, current);
      if (tracked === undefined) return 'UNTRACKED';
      if (weakSetHas(a4Moved, current) || tracked.late || tracked.removed || tracked.inserts !== 1 || parentNodeOf(current) !== tracked.parent) return 'MOVED';
      current = parentNodeOf(current);
    }
    return 'OK';
  };
  const a4Subject = (node, doc) => {
    const tag = safeTag(localNameOf(node));
    const entry = weakGet(a4Writes, node);
    const subject = { __proto__: null, runtimeId: idOf(node), lineage: a4Lineage(node, doc), overflow: entry !== undefined && entry.overflow,
      limit: false, count: 0, names: new MapCtor(), divergent: new MapCtor(), written: new MapCtor(), writtenCount: 0 };
    if (entry !== undefined) mapForEach(entry.names, (_, name) => { mapSet(subject.written, subject.writtenCount++, name); });
    const map = attributesOf(node);
    const count = namedLengthOf(map);
    if (count > A3_MAX_ATTRIBUTES) { subject.limit = true; return subject; }
    for (let i = 0; i < count; i++) {
      const attr = apply(namedItemMethod, map, [i]);
      const name = attrNameOf(attr);
      const value = attrValueOf(attr);
      if (name.length > 256 || value.length > A3_MAX_VALUE) { subject.limit = true; return subject; }
      mapSet(subject.names, i, name);
      mapSet(subject.divergent, i, a4Divergent(node, tag, name, value));
    }
    subject.count = count;
    return subject;
  };
  const a4Capture = (current, event) => {
    const facts = { __proto__: null, state: 'NOT_STARTED', reason: '-', epoch: documentEpoch, error: false, count: 0, subjects: new MapCtor() };
    current.a4 = facts;
    try {
      // Deliver what is already queued: an earlier listener of this very dispatch
      // may have written an attribute. The A3 prefix observer, while it still runs,
      // is flushed through its own callback (it may end and start A4 here).
      if (a3State === 'RUNNING' && a3Observer !== null) a3Callback(apply(takeRecordsMethod, a3Observer, []));
      if (a4State === 'RUNNING' && a4Observer !== null) a4Callback(apply(takeRecordsMethod, a4Observer, []));
      // PREFIX: the A3 observer still runs, so no page script has run and it holds the lineage itself.
      facts.state = a4State === 'NOT_STARTED' ? (a3State === 'RUNNING' ? 'PREFIX' : 'UNAVAILABLE') : a4State;
      facts.reason = a4Reason;
      const path = composedPathOf(event);
      let node = null;
      for (let i = 0; i < path.length; i++) { if (!hiddenFromDocument(path[i])) { node = path[i]; break; } }
      const doc = currentDocument();
      for (let level = 0; node !== null && node !== undefined && level < A3_MAX_SUBJECTS; level++) {
        if (nodeTypeOf(node) !== 1) break;
        mapSet(facts.subjects, level, a4Subject(node, doc));
        facts.count++;
        node = parentNodeOf(node);
      }
    } catch (_) { facts.error = true; }
  };
  // Its own stream (TRACET4); the A2 and A3 grammars are unchanged. Same header.
  // Only names (as HMACs), booleans, counts and structural node ids leave.
  const a4Emit = (current, a3Posted) => {
    const facts = current.a4;
    if (facts === undefined || facts === null || current.tree === null || !channelAvailable || !a3Posted) return;
    const key = new Uint8(32);
    for (let i = 0; i < 32; i++) key[i] = hexValue(charCodeAt(current.armKey, i * 2)) * 16 + hexValue(charCodeAt(current.armKey, i * 2 + 1));
    let sequence = 0;
    const send = body => { sequence++; post('TRACET4|' + current.armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch + '|' + sequence + '|' + body); };
    const nameMac = name => a3Mac(key, a3Digest('n\u0000' + name));
    const rootDispatch = current.tree.root;
    send('BEGIN|' + current.tree.treeId + '|' + rootDispatch.eventIdentityId + '|' + rootDispatch.dispatchInstanceId + '|' + facts.state + '|' +
      facts.reason + '|' + facts.epoch + '|' + flag(facts.error) + '|' + facts.count);
    let attributes = 0;
    let writes = 0;
    for (let level = 0; level < facts.count; level++) {
      const s = mapGet(facts.subjects, level);
      const written = s.writtenCount > A4_MAX_NAMES ? A4_MAX_NAMES : s.writtenCount;
      send('NODE|' + level + '|' + s.runtimeId + '|' + s.lineage + '|' + flag(s.overflow) + '|' + flag(s.limit) + '|' + s.count + '|' + written);
      for (let i = 0; i < s.count; i++) {
        send('ATTR|' + level + '|' + i + '|' + nameMac(mapGet(s.names, i)) + '|' + flag(mapGet(s.divergent, i)));
        attributes++;
      }
      for (let i = 0; i < written; i++) {
        send('WRITE|' + level + '|' + i + '|' + nameMac(mapGet(s.written, i)));
        writes++;
      }
    }
    send('END|' + facts.count + '|' + attributes + '|' + writes);
    current.a4 = null;
  };

  // --------------------------------------------- V12.7-A5 dynamic DOM provenance
  // A5 asks which exact JavaScript DOM operation produced or established a runtime
  // node, and which analyzed source callsite caused it. Nothing here guesses:
  //   - The native creation/derivation/insertion operations are wrapped here, with
  //     the intrinsics captured above, before any page script. Each call becomes one
  //     operation instance with its own sequence number, and the exact nodes it
  //     returned, cloned, parsed or inserted are keyed by object identity.
  //   - A TRACE-owned MutationObserver runs from the end of the parse prefix. Its
  //     queue is flushed synchronously before and after every wrapped operation, so
  //     every childList record is attributed to exactly the operation that caused it,
  //     or is "unexplained" (an unwrapped API, another realm, the parser). An
  //     unexplained record touching a known node is a sticky lineage gap.
  //   - Source callsite authority comes only from the TRACE Browser: a V8
  //     conditional breakpoint at an analyzed callsite calls a5Site(token, kind,
  //     receiver) immediately before the native call. The closure binds the NEXT
  //     wrapped operation to that token only if the kind matches, the receiver is a
  //     genuine platform object and the method it will call resolves (without
  //     running page code) to this closure's own wrapper. The token is a secret the
  //     page never sees; it leaves the closure only as an HMAC under the arm key.
  // No text, markup, attribute value or source string is read into A5 state.
  const A5_MAX_NODES = 200000;
  const A5_MAX_OPS = 100000;
  const A5_MAX_MEMBERS = 10000;
  const A5_MAX_LINEAGE = 32;
  const A5_MAX_HOPS = 8;
  const A5_MAX_CHAIN = 4096;
  const A5_MAX_WALK = 10000;
  // Operation kinds (shared with the analyzer and the host).
  const K = freeze({ CREATE_ELEMENT: 1, CREATE_ELEMENT_NS: 2, CLONE_NODE: 3, TEMPLATE_CLONE: 4, IMPORT_NODE: 5, ADOPT_NODE: 6, INNER_HTML: 7,
    INSERT_ADJACENT_HTML: 8, APPEND_CHILD: 9, APPEND: 10, PREPEND: 11, BEFORE: 12, AFTER: 13, INSERT_BEFORE: 14, REPLACE_CHILD: 15,
    REPLACE_WITH: 16, REPLACE_CHILDREN: 17, INSERT_ADJACENT_ELEMENT: 18,
    // Removal only: explains its mutation records; never an origin, placement or binding.
    REMOVE_CHILD: 19, REMOVE: 20, DEFINE: 21 });
  // Roles of a node's origin.
  const R = freeze({ NONE: 'NONE', CREATE: 'CREATE', CLONE_ROOT: 'CLONE_ROOT', CLONE_MEMBER: 'CLONE_MEMBER', HTML_MEMBER: 'HTML_MEMBER',
    IMPORT_ROOT: 'IMPORT_ROOT', IMPORT_MEMBER: 'IMPORT_MEMBER' });
  const getOwnNames = Object.getOwnPropertyNames;
  const firstChildOf = getterOf(NodePrototype, 'firstChild');
  const lastChildOf = getterOf(NodePrototype, 'lastChild');
  const nextSiblingOf = getterOf(NodePrototype, 'nextSibling');
  const previousSiblingOf = getterOf(NodePrototype, 'previousSibling');
  const hasAttributeMethod = methodOf(ElementPrototype, 'hasAttribute');
  const FragmentPrototype = typeof root.DocumentFragment === 'function' ? root.DocumentFragment.prototype : null;
  const CharacterDataPrototype = typeof root.CharacterData === 'function' ? root.CharacterData.prototype : null;
  const TemplatePrototype = typeof root.HTMLTemplateElement === 'function' ? root.HTMLTemplateElement.prototype : null;
  const templateContentOf = getterOf(TemplatePrototype, 'content');
  const activeElementOf = getterOf(DocumentPrototype, 'activeElement');
  const templateContentGetter = (() => { try { const d = ownDescriptor(TemplatePrototype, 'content'); return d && typeof d.get === 'function' ? d.get : null; } catch (_) { return null; } })();
  const innerHtmlDescriptor = (() => { try { return ownDescriptor(ElementPrototype, 'innerHTML'); } catch (_) { return undefined; } })();
  const a5Nodes = new WeakMapCtor();
  const a5LastAdd = new WeakMapCtor();
  const a5HookKinds = new WeakMapCtor();
  const a5Prototypes = new WeakSetCtor();
  const a5Stack = new MapCtor();
  let a5Supported = false;
  let a5Reason = 'A5_NOT_INSTALLED';
  let a5State = 'NOT_STARTED';
  let a5Observer = null;
  let a5Depth = 0;
  let a5Clock = 0;
  let a5OpCount = 0;
  let a5NodeCount = 0;
  let a5OpsOverflow = false;
  let a5NodesOverflow = false;
  let a5CrossOverflow = false;
  let a5Error = false;
  let a5Pending = null;
  // This document's template contents owner document, learned from a template of it.
  let a5InertDocument = null;
  // Sticky: a customized built-in was defined; any element may run reactions.
  let a5CustomBuiltIns = false;

  const a5Fail = reason => { a5Error = true; if (a5Reason === '-') a5Reason = reason; };
  const a5Record = (node, create) => {
    let record = weakGet(a5Nodes, node);
    if (record !== undefined || !create) return record;
    if (a5NodeCount >= A5_MAX_NODES) { a5NodesOverflow = true; return undefined; }
    a5NodeCount++;
    record = { __proto__: null, origin: null, role: R.NONE, source: null, placement: null, placementParent: null, placementRole: null,
      gap: false, cross: false, lineage: 0, lineageOverflow: false, custom: false };
    weakSet(a5Nodes, node, record);
    return record;
  };
  const a5Lineage = record => { if (record.lineage >= A5_MAX_LINEAGE) record.lineageOverflow = true; else record.lineage++; };
  // Unexplained (op === null) or explained childList records, in delivery order.
  const a5Process = (records, op) => {
    const total = records.length;
    for (let r = 0; r < total; r++) {
      const record = records[r];
      if (recordTypeOf(record) !== 'childList') continue;
      a5Clock++;
      const added = recordAddedOf(record);
      const addedCount = nodeListLengthOf(added);
      for (let i = 0; i < addedCount; i++) {
        const node = a3Item(added, i);
        weakSet(a5LastAdd, node, { __proto__: null, seq: a5Clock, op });
        if (op === null) {
          const known = a5Record(node, false) !== undefined || weakGet(a3Nodes, node) !== undefined;
          if (known) { const entry = a5Record(node, true); if (entry !== undefined) entry.gap = true; }
        }
      }
      if (op !== null) continue;
      const removed = recordRemovedOf(record);
      const removedCount = nodeListLengthOf(removed);
      for (let i = 0; i < removedCount; i++) {
        const node = a3Item(removed, i);
        const known = a5Record(node, false) !== undefined || weakGet(a3Nodes, node) !== undefined;
        if (known) { const entry = a5Record(node, true); if (entry !== undefined) entry.gap = true; }
      }
    }
  };
  const a5Flush = op => {
    if (a5State !== 'RUNNING' || a5Observer === null) return;
    a5Process(apply(takeRecordsMethod, a5Observer, []), op);
  };
  const a5Callback = records => { try { a5Process(records, null); } catch (_) { a5Fail('A5_OBSERVER_ERROR'); } };
  const a5Start = () => {
    if (a5State !== 'NOT_STARTED' || !a5Supported) return;
    try {
      a5Observer = new MutationObserverCtor(a5Callback);
      apply(observeMethod, a5Observer, [currentDocument(), { __proto__: null, childList: true, subtree: true }]);
      a5State = 'RUNNING';
    } catch (_) { a5State = 'UNAVAILABLE'; a5Reason = 'A5_OBSERVER_ERROR'; }
  };
  // The property `name` of `holder`, found without running page code: the holder
  // itself is a brand-checked platform object and every object above it on the
  // prototype chain must be a genuine interface prototype captured at document start
  // (a Proxy placed on the chain is never touched).
  const a5Resolve = (holder, name) => {
    let current = holder;
    for (let depth = 0; depth < 32 && current !== null; depth++) {
      if (depth > 0 && !weakSetHas(a5Prototypes, current)) return undefined;
      const descriptor = ownDescriptor(current, name);
      if (descriptor !== undefined) return descriptor;
      current = getPrototypeOf(current);
    }
    return undefined;
  };
  const isNode = value => { try { nodeTypeOf(value); return true; } catch (_) { return false; } };
  const A5_METHOD_OF_KIND = freeze({ __proto__: null, 1: 'createElement', 2: 'createElementNS', 3: 'cloneNode', 4: 'cloneNode', 5: 'importNode', 6: 'adoptNode',
    8: 'insertAdjacentHTML', 9: 'appendChild', 10: 'append', 11: 'prepend', 12: 'before', 13: 'after', 14: 'insertBefore', 15: 'replaceChild',
    16: 'replaceWith', 17: 'replaceChildren', 18: 'insertAdjacentElement' });
  const A5_DOCUMENT_KINDS = freeze({ __proto__: null, 1: true, 2: true, 5: true, 6: true });
  // Called only from TRACE's breakpoint conditions (page code may call it too, but
  // cannot know a token the host will accept). Always returns false: never pause.
  const a5Site = (token, kind, receiver) => {
    a5Pending = null;
    try {
      if (!a5Supported || !isHex(token, 32) || typeof kind !== 'number') return false;
      if (kind === 0) { a5Pending = { __proto__: null, token, kind: 0, self: null, template: null }; return false; }
      const doc = currentDocument();
      let self;
      let template = null;
      if (kind === K.TEMPLATE_CLONE || ((kind === K.IMPORT_NODE) && receiver !== undefined && receiver !== doc)) {
        // x.content.cloneNode(...) / document.importNode(x.content, ...): the content
        // fragment of a genuine template, read through the captured native getter.
        // Only a template of this document: its content lives in this document's own
        // (inert) template contents owner document, never in another document.
        if (templateContentOf === null || !isNode(receiver) || localNameOf(receiver) !== 'template' ||
            namespaceOf(receiver) !== 'http://www.w3.org/1999/xhtml' || ownerDocumentOf(receiver) !== doc) return false;
        const content = a5Resolve(receiver, 'content');
        if (content === undefined || templateContentGetter === null || content.get !== templateContentGetter) return false;
        template = receiver;
        const fragment = templateContentOf(receiver);
        a5InertDocument = ownerDocumentOf(fragment);
        self = kind === K.TEMPLATE_CLONE ? fragment : doc;
      } else if (A5_DOCUMENT_KINDS[kind] === true) self = doc;
      else { if (!isNode(receiver)) return false; self = receiver; }
      if (kind === K.INNER_HTML) {
        const found = a5Resolve(self, 'innerHTML');
        if (found === undefined || typeof found.set !== 'function' || weakGet(a5HookKinds, found.set) !== K.INNER_HTML) return false;
      } else {
        const name = A5_METHOD_OF_KIND[kind];
        if (name === undefined) return false;
        const found = a5Resolve(self, name);
        const expected = kind === K.TEMPLATE_CLONE ? K.CLONE_NODE : kind;
        if (found === undefined || !('value' in found) || weakGet(a5HookKinds, found.value) !== expected) return false;
      }
      a5Pending = { __proto__: null, token, kind, self, template };
    } catch (_) { a5Pending = null; }
    return false;
  };
  // One wrapped operation instance. Page code can run INSIDE a native DOM operation
  // (a script element executing on insertion, a frame loading or unloading, a focus
  // listener, a custom element reaction, an argument's toString). Its mutations would
  // land in the operation's record window. Two independent guards make that visible:
  //   - risk: the operation touches something that can run page code (checked before
  //     and after the call), or runs another wrapped operation (nesting);
  //   - window consistency: every record of the window must be one the native
  //     operation itself can produce (declared targets, added and removed nodes, and a
  //     single insertion record for dynamic HTML). Any other record proves page code.
  // A risky operation's records stay unexplained and nothing it created or placed can
  // be confirmed.
  const a5Begin = (kind, self) => {
    const pending = a5Pending;
    a5Pending = null;
    if (a5OpCount >= A5_MAX_OPS) { a5OpsOverflow = true; return null; }
    a5OpCount++;
    // Records queued before this operation: unexplained, or made by page code running
    // inside the enclosing operation (which therefore proves nothing).
    const outer = a5Depth > 0 ? mapGet(a5Stack, a5Depth - 1) : null;
    a5Flush(null);
    if (outer !== null) { outer.nested = true; outer.risky = true; }
    const op = { __proto__: null, seq: a5OpCount, kind, bind: 'UNBOUND', token: null, epoch: documentEpoch, clockStart: ++a5Clock, clockEnd: 0,
      nested: false, overflow: false, risky: false, foreign: false, observed: a5State === 'RUNNING', template: null };
    if (pending !== null) {
      if (pending.kind === 0) { op.bind = 'REPORT'; op.token = pending.token; }
      else if ((pending.kind === kind || (pending.kind === K.TEMPLATE_CLONE && kind === K.CLONE_NODE)) && pending.self === self) {
        op.bind = 'BOUND'; op.token = pending.token; op.template = pending.template;
        if (pending.kind === K.TEMPLATE_CLONE) op.kind = K.TEMPLATE_CLONE;
      } else op.bind = 'MISMATCH';
    }
    mapSet(a5Stack, a5Depth, op);
    a5Depth++;
    return op;
  };
  const a5Pop = () => { a5Depth--; mapDelete(a5Stack, a5Depth); };
  // The records a native operation may produce. targets: parents it may change;
  // adds / removes: nodes it may insert / remove (null: none); text: string
  // arguments may add fresh Text nodes; single: dynamic HTML inserts its whole
  // result in exactly one record, on this target.
  const a5Expect = () => ({ __proto__: null, targets: new MapCtor(), adds: null, removes: null, text: false, single: null });
  const a5Allow = (map, node) => { if (node !== null && node !== undefined) mapSet(map, node, true); };
  const a5Consistent = (records, expect) => {
    let singles = 0;
    for (let r = 0; r < records.length; r++) {
      const record = records[r];
      if (recordTypeOf(record) !== 'childList') continue;
      const target = recordTargetOf(record);
      if (!mapHas(expect.targets, target)) return false;
      const added = recordAddedOf(record);
      const addedCount = nodeListLengthOf(added);
      for (let i = 0; i < addedCount; i++) {
        const node = a3Item(added, i);
        if (expect.adds !== null && mapHas(expect.adds, node)) continue;
        if (expect.text && nodeTypeOf(node) === 3 && weakGet(a5Nodes, node) === undefined) continue;
        return false;
      }
      if (addedCount > 0 && expect.single !== null) { if (target !== expect.single) return false; singles++; }
      const removed = recordRemovedOf(record);
      const removedCount = nodeListLengthOf(removed);
      for (let i = 0; i < removedCount; i++) if (expect.removes === null || !mapHas(expect.removes, a3Item(removed, i))) return false;
    }
    return expect.single === null || singles <= 1;
  };
  // After the effects are recorded: the operation's own records only if they are
  // exactly what the operation can produce and no page code may have run.
  const a5Settle = (op, expect) => {
    if (a5State === 'RUNNING' && a5Observer !== null) {
      const records = apply(takeRecordsMethod, a5Observer, []);
      if (expect === null || !a5Consistent(records, expect)) op.risky = true;
      a5Process(records, op.risky || op.nested ? null : op);
    }
    op.clockEnd = ++a5Clock;
  };
  // A node an operation created: its origin never changes afterwards.
  const a5Origin = (node, op, role, source) => {
    const record = a5Record(node, true);
    if (record === undefined) { op.overflow = true; return; }
    if (record.origin !== null || record.role !== R.NONE) { op.risky = true; record.gap = true; return; }
    record.origin = op; record.role = role; record.source = source;
    a5Lineage(record);
  };
  // Every node of the subtree below `top` (inclusive when `self`), bounded.
  const a5Walk = (top, self, visit) => {
    let count = 0;
    let node = self ? top : firstChildOf(top);
    if (node === null) return true;
    const stop = top;
    for (;;) {
      if (++count > A5_MAX_WALK) return false;
      visit(node);
      const child = firstChildOf(node);
      if (child !== null) { node = child; continue; }
      while (node !== stop && nextSiblingOf(node) === null) { node = parentNodeOf(node); if (node === null) return true; }
      if (node === stop) return true;
      node = nextSiblingOf(node);
    }
  };
  // A node whose insertion, removal, cloning or adoption can run page code: a custom
  // element (reactions; also any element whose prototype is not a genuine interface
  // prototype of this realm), a customized built-in, a script (runs on insertion) or
  // a nested browsing context / plugin (loads and unloads synchronously).
  const a5Risky = node => {
    if (nodeTypeOf(node) !== 1) return false;
    if (a5CustomBuiltIns) return true;
    const local = localNameOf(node);
    for (let i = 0; i < local.length; i++) if (charCodeAt(local, i) === 45) return true;
    if (A3_VECTOR_TAGS[local] === true) return true;
    if (!weakSetHas(a5Prototypes, getPrototypeOf(node))) return true;
    const record = weakGet(a5Nodes, node);
    if (record !== undefined && record.custom) return true;
    try { return hasAttributeMethod !== null && apply(hasAttributeMethod, node, ['is']) === true; } catch (_) { return true; }
  };
  // Removing or moving the subtree that holds focus dispatches focus events inside the operation.
  const a5HoldsFocus = node => {
    if (activeElementOf === null) return true;
    let current = activeElementOf(currentDocument());
    for (let depth = 0; current !== null && current !== undefined && depth < A5_MAX_CHAIN; depth++) {
      if (current === node) return true;
      current = parentNodeOf(current);
    }
    return false;
  };
  const a5RiskySubtree = node => {
    if (a5HoldsFocus(node)) return true;
    let risky = false;
    if (!a5Walk(node, true, item => { if (!risky && a5Risky(item)) risky = true; })) return true;
    return risky;
  };
  // Converting this value to a string (or reading it as options) cannot run page code.
  const a5Plain = value => value === null || (typeof value !== 'object' && typeof value !== 'function');
  const a5Members = (op, top, self, role, source) => {
    let members = 0;
    const complete = a5Walk(top, self, node => {
      if (members >= A5_MAX_MEMBERS) { op.overflow = true; return; }
      if (weakGet(a5Nodes, node) !== undefined) { op.risky = true; return; }
      members++;
      if (a5Risky(node)) op.risky = true;
      a5Origin(node, op, role, source);
      const record = weakGet(a5Nodes, node);
      if (record !== undefined && node !== top) { record.placement = op; record.placementParent = parentNodeOf(node); record.placementRole = 'CREATED_IN_PLACE'; }
    });
    if (!complete) op.overflow = true;
  };
  // A node leaving the document it belonged to: its history continues elsewhere.
  const a5Cross = node => {
    if (!a5Walk(node, true, item => { const record = a5Record(item, true); if (record !== undefined) record.cross = true; })) a5CrossOverflow = true;
  };
  // Nodes an insertion operation will place, read before the call (a fragment gives
  // up its children to the target), whether any of them can run page code, and the
  // records the insertion itself may produce.
  const a5Inserted = (op, values, from, expect) => {
    const list = new MapCtor();
    for (let i = from; i < values.length; i++) {
      const value = values[i];
      if (a5Plain(value)) { if (typeof value === 'string') expect.text = true; continue; }
      if (!isNode(value)) { op.risky = true; continue; }
      if (nodeTypeOf(value) === 11) {
        for (let child = firstChildOf(value); child !== null; child = nextSiblingOf(child)) {
          if (mapSize(list) >= A5_MAX_MEMBERS) { op.overflow = true; break; }
          mapSet(list, mapSize(list), { __proto__: null, node: child, parent: parentNodeOf(child), owner: ownerDocumentOf(child) });
        }
      } else mapSet(list, mapSize(list), { __proto__: null, node: value, parent: parentNodeOf(value), owner: ownerDocumentOf(value) });
    }
    if (expect.adds === null) expect.adds = new MapCtor();
    if (expect.removes === null) expect.removes = new MapCtor();
    mapForEach(list, item => {
      if (a5RiskySubtree(item.node)) op.risky = true;
      a5Allow(expect.adds, item.node);
      a5Allow(expect.removes, item.node);
      a5Allow(expect.targets, item.parent);
    });
    return list;
  };
  // Where the native semantics put the inserted nodes: an insertion whose nodes are
  // anywhere else afterwards was changed by page code and establishes nothing.
  const a5Placed = (op, at, doc) => {
    if (at.expected === null) return;
    mapForEach(at.list, item => {
      const node = item.node;
      const record = a5Record(node, true);
      if (record === undefined) { op.overflow = true; return; }
      if (parentNodeOf(node) !== at.expected) op.risky = true;
      // A template clone's nodes arrive from this document's own template contents
      // document (same realm, created by a bound operation); any other owner is foreign.
      if ((item.owner !== doc && (a5InertDocument === null || item.owner !== a5InertDocument)) || ownerDocumentOf(node) !== doc) a5Cross(node);
      record.placement = op;
      record.placementParent = parentNodeOf(node);
      record.placementRole = item.parent === null ? 'INSERTED' : 'MOVED';
      a5Lineage(record);
    });
  };
  const a5Hook = (holder, name, kind, run) => {
    if (holder === null) return false;
    const descriptor = ownDescriptor(holder, name);
    if (descriptor === undefined || !('value' in descriptor) || typeof descriptor.value !== 'function') return false;
    const original = descriptor.value;
    // A method definition: like the native method, not a constructor.
    const hook = { [name]() {
      let op = null;
      let before = null;
      const expect = a5Expect();
      try { op = a5Begin(kind, this); } catch (_) { a5Fail('A5_HOOK_ERROR'); }
      // An invalid receiver or argument makes only this operation unprovable.
      if (op !== null) { try { before = run.before(op, this, arguments, expect); } catch (_) { op.risky = true; before = null; } }
      let result;
      try { result = apply(original, this, arguments); }
      catch (error) {
        if (op !== null) { try { a5Pop(); op.risky = true; a5Settle(op, null); } catch (_) { a5Fail('A5_HOOK_ERROR'); } }
        throw error;
      }
      if (op !== null) {
        try { a5Pop(); } catch (_) { a5Fail('A5_HOOK_ERROR'); }
        try { run.after(op, this, arguments, result, before, expect); } catch (_) { op.risky = true; }
        try { a5Settle(op, expect); } catch (_) { a5Fail('A5_HOOK_ERROR'); }
      }
      return result;
    } }[name];
    defineProperty(hook, 'length', { value: original.length, configurable: true });
    weakSet(a5HookKinds, hook, kind);
    defineProperty(holder, name, { value: hook, writable: descriptor.writable, enumerable: descriptor.enumerable, configurable: descriptor.configurable });
    return true;
  };
  const nothing = () => null;
  const a5AllPlain = (op, values, from) => { for (let i = from; i < values.length; i++) if (!a5Plain(values[i])) op.risky = true; return null; };
  // Creation: a detached new node; the operation itself changes no connected tree.
  const created = freeze({ __proto__: null,
    before: (op, self, args) => a5AllPlain(op, args, 0),
    after: (op, self, args, result) => {
      if (!isNode(result) || nodeTypeOf(result) !== 1) return;
      a5Origin(result, op, R.CREATE, null);
      // `is` options: a customized built-in the element never shows as an attribute.
      if (op.risky) { const record = weakGet(a5Nodes, result); if (record !== undefined) record.custom = true; }
    } });
  const cloning = freeze({ __proto__: null, before: nothing,
    after: (op, self, args, result) => {
      if (!isNode(result)) return;
      const source = op.template !== null ? op.template : self;
      a5Origin(result, op, R.CLONE_ROOT, source);
      if (a5Risky(result)) op.risky = true;
      if (args.length > 0 && args[0] === true) a5Members(op, result, false, R.CLONE_MEMBER, source);
    } });
  const importing = freeze({ __proto__: null, before: (op, self, args) => a5AllPlain(op, args, 1),
    after: (op, self, args, result) => {
      if (!isNode(result) || args.length < 1) return;
      const source = op.template !== null && args[0] === templateContentOf(op.template) ? op.template : args[0];
      if (source === args[0] && isNode(source) && ownerDocumentOf(source) !== currentDocument()) op.foreign = true;
      a5Origin(result, op, R.IMPORT_ROOT, source);
      if (a5Risky(result)) op.risky = true;
      if (args.length > 1 && args[1] === true) a5Members(op, result, false, R.IMPORT_MEMBER, source);
    } });
  // adoptNode moves the same node between documents; clone/import never do. It may
  // remove the node from its parent.
  const adopting = freeze({ __proto__: null,
    before: (op, self, args, expect) => {
      if (args.length < 1 || !isNode(args[0])) return null;
      if (a5RiskySubtree(args[0])) op.risky = true;
      a5Allow(expect.targets, parentNodeOf(args[0]));
      expect.removes = new MapCtor();
      a5Allow(expect.removes, args[0]);
      return ownerDocumentOf(args[0]);
    },
    after: (op, self, args, result, owner) => { if (owner !== null && owner !== self) a5Cross(args[0]); } });
  // Removal only explains its records.
  const removing = which => freeze({ __proto__: null,
    before: (op, self, args, expect) => {
      const node = which === 'SELF' ? self : args[0];
      if (a5Plain(node) || !isNode(node)) { op.risky = true; return null; }
      if (a5RiskySubtree(node)) op.risky = true;
      a5Allow(expect.targets, parentNodeOf(node));
      expect.removes = new MapCtor();
      a5Allow(expect.removes, node);
      return null;
    },
    after: () => {} });
  // Insertion. `expect`: where the inserted nodes must be afterwards (the receiver, or
  // the receiver's parent for sibling insertion); `removes`: which existing nodes the
  // operation also removes (their removal can run page code too).
  const inserting = (from, count, expectAt, removes) => freeze({ __proto__: null,
    before: (op, self, args, expect) => {
      const values = count === null ? args : [args[from]];
      const list = a5Inserted(op, values, count === null ? from : 0, expect);
      for (let i = 0; i < from; i++) if (!a5Plain(args[i])) op.risky = true;
      let expected = self;
      if (expectAt === 'PARENT' || (expectAt === 'ADJACENT' && (args[0] === 'beforebegin' || args[0] === 'afterend'))) expected = parentNodeOf(self);
      else if (expectAt === 'ADJACENT' && args[0] !== 'afterbegin' && args[0] !== 'beforeend') op.risky = true;
      a5Allow(expect.targets, expected);
      const removed = node => { if (!a5Plain(node) && isNode(node)) { if (a5RiskySubtree(node)) op.risky = true; a5Allow(expect.removes, node); } };
      if (removes === 'SELF') removed(self);
      if (removes === 'SECOND' && args.length > 1) removed(args[1]);
      if (removes === 'CHILDREN') for (let child = firstChildOf(self); child !== null; child = nextSiblingOf(child)) removed(child);
      return { __proto__: null, list, expected };
    },
    after: (op, self, args, result, at) => { if (at !== null) a5Placed(op, at, currentDocument()); } });
  // insertAdjacentHTML: the new top-level nodes lie between the recorded neighbours,
  // all inserted by one record.
  const adjacentHtml = freeze({ __proto__: null,
    before: (op, self, args) => {
      a5AllPlain(op, args, 0);
      const where = typeof args[0] === 'string' ? args[0] : null;
      const parent = parentNodeOf(self);
      return { __proto__: null, where, parent, prev: previousSiblingOf(self), next: nextSiblingOf(self), first: firstChildOf(self), last: lastChildOf(self) };
    },
    after: (op, self, args, result, at, expect) => {
      if (at === null) return;
      let start = null;
      let end = null;
      let target = self;
      if (at.where === 'beforebegin') { start = at.prev !== null ? nextSiblingOf(at.prev) : at.parent !== null ? firstChildOf(at.parent) : null; end = self; target = at.parent; }
      else if (at.where === 'afterbegin') { start = firstChildOf(self); end = at.first; }
      else if (at.where === 'beforeend') { start = at.last !== null ? nextSiblingOf(at.last) : firstChildOf(self); end = null; }
      else if (at.where === 'afterend') { start = nextSiblingOf(self); end = at.next; target = at.parent; }
      else { op.risky = true; return; }
      a5Allow(expect.targets, target);
      expect.single = target;
      expect.adds = new MapCtor();
      for (let node = start, count = 0; node !== null && node !== end; node = nextSiblingOf(node)) {
        if (++count > A5_MAX_MEMBERS) { op.overflow = true; break; }
        a5Allow(expect.adds, node);
        a5Members(op, node, true, R.HTML_MEMBER, null);
        const record = weakGet(a5Nodes, node);
        if (record !== undefined && record.origin === op) { record.placement = op; record.placementParent = parentNodeOf(node); record.placementRole = 'CREATED_IN_PLACE'; }
      }
    } });
  // Customized built-in definitions: their elements carry no marker afterwards.
  const defining = freeze({ __proto__: null,
    before: (op, self, args) => { if (args.length > 2 && !a5Plain(args[2])) a5CustomBuiltIns = true; op.risky = true; return null; },
    after: () => {} });
  const installA5 = () => {
    if (!installedAtDocumentStart) { a5Reason = 'A5_INSTALLED_AFTER_PARSE_START'; return; }
    if (!isTopFrame()) { a5Reason = 'A5_FRAME_DOCUMENT_UNSUPPORTED'; return; }
    if (MutationObserverCtor === null || takeRecordsMethod === null || firstChildOf === null || lastChildOf === null || nextSiblingOf === null ||
        previousSiblingOf === null || parentNodeOf === null || ownerDocumentOf === null || nodeTypeOf === null || localNameOf === null ||
        innerHtmlDescriptor === undefined || typeof innerHtmlDescriptor.set !== 'function' || DocumentPrototype === null || ElementPrototype === null) {
      a5Reason = 'A5_INTRINSICS_UNAVAILABLE'; return;
    }
    // Genuine interface prototypes of this realm, before any page script.
    const names = getOwnNames(root);
    for (let i = 0; i < names.length; i++) {
      const code = charCodeAt(names[i], 0);
      if (code < 65 || code > 90) continue;
      try {
        const descriptor = ownDescriptor(root, names[i]);
        if (descriptor !== undefined && 'value' in descriptor && typeof descriptor.value === 'function') {
          const prototype = ownDescriptor(descriptor.value, 'prototype');
          if (prototype !== undefined && isObjectLike(prototype.value)) weakSetAdd(a5Prototypes, prototype.value);
        }
      } catch (_) {}
    }
    weakSetAdd(a5Prototypes, getPrototypeOf(FunctionPrototype));
    const registry = typeof root.CustomElementRegistry === 'function' ? root.CustomElementRegistry.prototype : null;
    let ok = a5Hook(DocumentPrototype, 'createElement', K.CREATE_ELEMENT, created) &&
      a5Hook(DocumentPrototype, 'createElementNS', K.CREATE_ELEMENT_NS, created) &&
      a5Hook(NodePrototype, 'cloneNode', K.CLONE_NODE, cloning) &&
      a5Hook(DocumentPrototype, 'importNode', K.IMPORT_NODE, importing) &&
      a5Hook(DocumentPrototype, 'adoptNode', K.ADOPT_NODE, adopting) &&
      a5Hook(ElementPrototype, 'insertAdjacentHTML', K.INSERT_ADJACENT_HTML, adjacentHtml) &&
      a5Hook(NodePrototype, 'appendChild', K.APPEND_CHILD, inserting(0, 1, 'SELF', null)) &&
      a5Hook(NodePrototype, 'insertBefore', K.INSERT_BEFORE, inserting(0, 1, 'SELF', null)) &&
      a5Hook(NodePrototype, 'replaceChild', K.REPLACE_CHILD, inserting(0, 1, 'SELF', 'SECOND')) &&
      a5Hook(ElementPrototype, 'insertAdjacentElement', K.INSERT_ADJACENT_ELEMENT, inserting(1, 1, 'ADJACENT', null)) &&
      a5Hook(NodePrototype, 'removeChild', K.REMOVE_CHILD, removing('FIRST')) &&
      (registry === null || a5Hook(registry, 'define', K.DEFINE, defining));
    const parents = [ElementPrototype, DocumentPrototype, FragmentPrototype];
    for (let i = 0; i < parents.length; i++) {
      ok = ok && a5Hook(parents[i], 'append', K.APPEND, inserting(0, null, 'SELF', null)) && a5Hook(parents[i], 'prepend', K.PREPEND, inserting(0, null, 'SELF', null)) &&
        a5Hook(parents[i], 'replaceChildren', K.REPLACE_CHILDREN, inserting(0, null, 'SELF', 'CHILDREN'));
    }
    const children = [ElementPrototype, CharacterDataPrototype];
    for (let i = 0; i < children.length; i++) {
      ok = ok && a5Hook(children[i], 'before', K.BEFORE, inserting(0, null, 'PARENT', null)) && a5Hook(children[i], 'after', K.AFTER, inserting(0, null, 'PARENT', null)) &&
        a5Hook(children[i], 'replaceWith', K.REPLACE_WITH, inserting(0, null, 'PARENT', 'SELF')) && a5Hook(children[i], 'remove', K.REMOVE, removing('SELF'));
    }
    // innerHTML: the element's whole new content is the operation's result, inserted by
    // one record; its old content is removed (which can run page code, e.g. a frame
    // unloading or a focused control blurring).
    const nativeSet = innerHtmlDescriptor.set;
    const setter = { set innerHTML(value) {
      let op = null;
      const expect = a5Expect();
      try { op = a5Begin(K.INNER_HTML, this); } catch (_) { a5Fail('A5_HOOK_ERROR'); }
      if (op !== null) {
        try {
          if (!a5Plain(value)) op.risky = true;
          a5Allow(expect.targets, this);
          expect.removes = new MapCtor();
          for (let child = firstChildOf(this); child !== null; child = nextSiblingOf(child)) {
            a5Allow(expect.removes, child);
            if (a5RiskySubtree(child)) op.risky = true;
          }
          expect.single = this;
          expect.adds = new MapCtor();
        } catch (_) { op.risky = true; }
      }
      try { apply(nativeSet, this, [value]); }
      catch (error) {
        if (op !== null) { try { a5Pop(); op.risky = true; a5Settle(op, null); } catch (_) { a5Fail('A5_HOOK_ERROR'); } }
        throw error;
      }
      if (op !== null) {
        try { a5Pop(); } catch (_) { a5Fail('A5_HOOK_ERROR'); }
        try {
          // A template's markup goes to its content, not its children.
          if (localNameOf(this) !== 'template') {
            for (let node = firstChildOf(this), count = 0; node !== null; node = nextSiblingOf(node)) {
              if (++count > A5_MAX_MEMBERS) { op.overflow = true; break; }
              a5Allow(expect.adds, node);
              a5Members(op, node, true, R.HTML_MEMBER, null);
              const record = weakGet(a5Nodes, node);
              if (record !== undefined && record.origin === op) { record.placement = op; record.placementParent = this; record.placementRole = 'CREATED_IN_PLACE'; }
            }
          }
        } catch (_) { op.risky = true; }
        try { a5Settle(op, expect); } catch (_) { a5Fail('A5_HOOK_ERROR'); }
      }
    } };
    const hookSetter = ownDescriptor(setter, 'innerHTML').set;
    weakSet(a5HookKinds, hookSetter, K.INNER_HTML);
    ok = ok && innerHtmlDescriptor.configurable === true;
    if (!ok) { a5Reason = 'A5_HOOK_INSTALL_INCOMPLETE'; return; }
    defineProperty(ElementPrototype, 'innerHTML', { get: innerHtmlDescriptor.get, set: hookSetter, enumerable: innerHtmlDescriptor.enumerable,
      configurable: innerHtmlDescriptor.configurable });
    a5Supported = true;
    a5Reason = '-';
  };
  try { installA5(); } catch (_) { a5Supported = false; a5Reason = 'A5_HOOK_INSTALL_FAILED'; }
  // The prefix observer never ran: no parser prefix to wait for.
  if (a3State !== 'RUNNING') a5Start();

  // Facts of the bound subjects, read synchronously at BIND right after A4's.
  const a5ParserState = node => {
    const tracked = weakGet(a3Nodes, node);
    if (tracked === undefined) return 'UNTRACKED';
    if (tracked.inserts !== 1 || tracked.removed) return 'PARSER_REPAIR';
    if (tracked.late || parentNodeOf(node) !== tracked.parent || weakSetHas(a4Moved, node)) return 'PARSER_MOVED';
    const record = weakGet(a5Nodes, node);
    return record !== undefined && (record.placement !== null || record.gap) ? 'PARSER_MOVED' : 'PARSER';
  };
  const a5OpFacts = op => op === null ? null : { __proto__: null, kind: op.kind, seq: op.seq, bind: op.bind, token: op.token, epoch: op.epoch,
    nested: op.nested, overflow: op.overflow, risky: op.risky, foreign: op.foreign, observed: op.observed };
  // Continuity of the node's current parent since its placement operation P: the
  // unit of nodes P placed must have been connected by P itself (observed in P's own
  // window), and no inclusive ancestor may have been inserted again after P began.
  const a5Continuity = (node, record, doc) => {
    const placement = record.placement;
    if (!placement.observed) return 'UNOBSERVED';
    let current = node;
    let top = null;
    for (let depth = 0; depth < A5_MAX_CHAIN; depth++) {
      const entry = weakGet(a5Nodes, current);
      if (entry === undefined || entry.placement !== placement) break;
      if (parentNodeOf(current) !== entry.placementParent) return 'MOVED_AFTER';
      const last = weakGet(a5LastAdd, current);
      if (last !== undefined && last.op !== placement) return 'MOVED_AFTER';
      if (last !== undefined) { top = current; break; }
      current = parentNodeOf(current);
      if (current === null) return 'DETACHED';
    }
    if (top === null) return 'PLACED_DETACHED';
    current = parentNodeOf(top);
    for (let depth = 0; current !== doc; depth++) {
      if (current === null) return 'DETACHED';
      if (depth >= A5_MAX_CHAIN) return 'LIMIT';
      const last = weakGet(a5LastAdd, current);
      if (last !== undefined && last.seq > placement.clockStart) return 'ANCESTOR_MOVED_AFTER';
      current = parentNodeOf(current);
    }
    return 'OK';
  };
  const a5CrossChain = (node, doc) => {
    for (let current = node, depth = 0; current !== null && current !== doc && depth < A5_MAX_CHAIN; current = parentNodeOf(current), depth++) {
      const record = weakGet(a5Nodes, current);
      if (record !== undefined && record.cross) return true;
    }
    return false;
  };
  const a5Hop = node => {
    const record = weakGet(a5Nodes, node);
    return { __proto__: null, runtimeId: idOf(node), parser: a5ParserState(node), role: record === undefined ? R.NONE : record.role,
      op: record === undefined ? null : a5OpFacts(record.origin), hasSource: record !== undefined && record.source !== null,
      gap: record !== undefined && record.gap, cross: record !== undefined && record.cross };
  };
  const a5Subject = (node, doc) => {
    const record = weakGet(a5Nodes, node);
    const subject = { __proto__: null, runtimeId: idOf(node), tag: safeTag(localNameOf(node)), parser: a5ParserState(node),
      role: record === undefined ? R.NONE : record.role, gap: record !== undefined && record.gap, cross: a5CrossChain(node, doc),
      lineageOverflow: record !== undefined && record.lineageOverflow, hops: new MapCtor(), hopCount: 0, hopLimit: false,
      placement: null, placementRole: null, parentMatch: false, continuity: '-' };
    mapSet(subject.hops, 0, a5Hop(node));
    subject.hopCount = 1;
    let source = record === undefined ? null : record.source;
    const seen = new MapCtor();
    mapSet(seen, node, true);
    while (source !== null) {
      if (subject.hopCount > A5_MAX_HOPS || mapHas(seen, source)) { subject.hopLimit = true; break; }
      mapSet(seen, source, true);
      mapSet(subject.hops, subject.hopCount++, a5Hop(source));
      const entry = weakGet(a5Nodes, source);
      source = entry === undefined ? null : entry.source;
    }
    if (record !== undefined && record.placement !== null) {
      subject.placement = a5OpFacts(record.placement);
      subject.placementRole = record.placementRole;
      subject.parentMatch = parentNodeOf(node) === record.placementParent;
      subject.continuity = a5Continuity(node, record, doc);
    }
    return subject;
  };
  const a5Capture = (current, event) => {
    const facts = { __proto__: null, state: 'UNAVAILABLE', reason: a5Reason, epoch: documentEpoch, error: false, count: 0, subjects: new MapCtor(),
      overflow: false };
    current.a5 = facts;
    try {
      if (a5Depth !== 0) { facts.error = true; return; }
      // Everything queued since the last wrapped operation is unexplained.
      if (a5State === 'RUNNING') a5Flush(null);
      facts.state = !a5Supported ? 'UNAVAILABLE' : a5Error ? 'ERROR' : a5State === 'NOT_STARTED' ? (a3State === 'RUNNING' ? 'PREFIX' : 'UNAVAILABLE') : a5State;
      facts.reason = a5Reason;
      facts.overflow = a5OpsOverflow || a5NodesOverflow || a5CrossOverflow;
      const path = composedPathOf(event);
      let node = null;
      for (let i = 0; i < path.length; i++) { if (!hiddenFromDocument(path[i])) { node = path[i]; break; } }
      const doc = currentDocument();
      for (let level = 0; node !== null && node !== undefined && level < A3_MAX_SUBJECTS; level++) {
        if (nodeTypeOf(node) !== 1) break;
        mapSet(facts.subjects, level, a5Subject(node, doc));
        facts.count++;
        node = parentNodeOf(node);
      }
    } catch (_) { facts.error = true; }
  };
  // Its own stream (TRACET5); the A2, A3 and A4 grammars are unchanged. Same header.
  // Codes, counts, structural node ids, tags and token HMACs under the arm key only.
  // Like A3, nothing is posted when A5 observation never existed in this document;
  // the host then keeps every A5 fact UNVERIFIED.
  const a5Emit = current => {
    const facts = current.a5;
    if (facts === undefined || facts === null || current.tree === null || !channelAvailable || facts.state === 'UNAVAILABLE') { current.a5 = null; return; }
    const key = new Uint8(32);
    for (let i = 0; i < 32; i++) key[i] = hexValue(charCodeAt(current.armKey, i * 2)) * 16 + hexValue(charCodeAt(current.armKey, i * 2 + 1));
    let sequence = 0;
    const send = body => { sequence++; post('TRACET5|' + current.armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch + '|' + sequence + '|' + body); };
    const tokenMac = token => token === null ? '-' : a3Mac(key, a3Digest('a5t\u0000' + token));
    const op = facts2 => facts2 === null ? '-|0|-|-|0|0|0|0|0|0' :
      facts2.kind + '|' + facts2.seq + '|' + facts2.bind + '|' + tokenMac(facts2.token) + '|' + facts2.epoch + '|' + flag(facts2.nested) + '|' +
      flag(facts2.overflow) + '|' + flag(facts2.risky) + '|' + flag(facts2.foreign) + '|' + flag(facts2.observed);
    const rootDispatch = current.tree.root;
    send('BEGIN|' + current.tree.treeId + '|' + rootDispatch.eventIdentityId + '|' + rootDispatch.dispatchInstanceId + '|' + facts.state + '|' +
      facts.reason + '|' + facts.epoch + '|' + flag(facts.error) + '|' + facts.count + '|' + flag(facts.overflow));
    let hops = 0;
    let places = 0;
    for (let level = 0; level < facts.count; level++) {
      const s = mapGet(facts.subjects, level);
      send('NODE|' + level + '|' + s.runtimeId + '|' + (s.tag === null ? '-' : s.tag) + '|' + s.parser + '|' + s.role + '|' + flag(s.gap) + '|' +
        flag(s.cross) + '|' + flag(s.lineageOverflow) + '|' + s.hopCount + '|' + flag(s.hopLimit) + '|' + flag(s.placement !== null));
      for (let i = 0; i < s.hopCount; i++) {
        const hop = mapGet(s.hops, i);
        send('HOP|' + level + '|' + i + '|' + hop.runtimeId + '|' + hop.parser + '|' + hop.role + '|' + flag(hop.hasSource) + '|' + flag(hop.gap) + '|' +
          flag(hop.cross) + '|' + op(hop.op));
        hops++;
      }
      if (s.placement !== null) {
        send('PLACE|' + level + '|' + s.placementRole + '|' + flag(s.parentMatch) + '|' + s.continuity + '|' + op(s.placement));
        places++;
      }
    }
    send('END|' + facts.count + '|' + hops + '|' + places);
    current.a5 = null;
  };

  // ---------------------------------------------------- A6 synchronous fetch
  // The static callsite token is installed by a host-owned V8 condition. The
  // wrapper records only a native fetch invocation inside the exact A2 listener
  // stack. No request URL, options, body, headers or response enters A6 state.
  // Timer/Promise continuations execute after this stack and inherit nothing.
  const A6_MAX_OPERATIONS = 1000;
  let a6Pending = null;
  let a6WrappedFetch = null;
  // `read` is the condition's `()=>fetch`, resolved in the callsite's own scope:
  // a global lexical `let fetch` from any script shadows window.fetch there. It
  // is called only after window.fetch is proven a data property, so reading it
  // runs no page getter.
  const a6Site = (token, read) => {
    a6Pending = null;
    try {
      if (!isHex(token, 32) || a6WrappedFetch === null || typeof read !== 'function') return false;
      const descriptor = ownDescriptor(root, 'fetch');
      if (descriptor === undefined || !('value' in descriptor) || descriptor.value !== a6WrappedFetch) return false;
      if (read() !== a6WrappedFetch) return false;
      const current = interaction;
      if (current === null || current.phase !== 'BOUND' || current.tree === null || current.tree.sealed || executionDepth === 0) return false;
      const frame = mapGet(executionStack, executionDepth - 1);
      if (frame === undefined || frame.limited || frame.tree !== current.tree ||
          frame.dispatch.dispatchId !== current.tree.root.dispatchId || frame.record.registrationLinkState !== 'LINKED_EXACT') return false;
      a6Pending = { __proto__: null, token, armId: current.armId, execution: frame.record.executionId, epoch: documentEpoch };
    } catch (_) {}
    return false;
  };
  const a6Route = args => {
    if (args.length < 1 || args.length > 2 || typeof args[0] !== 'string' || args[0].length > 1024) return null;
    let method = 'GET';
    if (args.length === 2) {
      const options = args[1];
      if (options === null || typeof options !== 'object') return null;
      const descriptor = ownDescriptor(options, 'method');
      if (descriptor === undefined || !('value' in descriptor) || typeof descriptor.value !== 'string') return null;
      method = descriptor.value;
      if (method !== 'GET' && method !== 'POST') return null;
      if (objectKeys(options).length !== 1) return null;
    }
    return a3Digest('a6r\u0000' + method + '\u0000' + args[0]);
  };
  if (nativeFetch !== null && installedAtDocumentStart && channelAvailable) {
    try {
      a6WrappedFetch = function () {
        const pending = a6Pending;
        a6Pending = null;
        const current = interaction;
        let op = null;
        if (current !== null && current.phase === 'BOUND' && current.tree !== null && !current.tree.sealed &&
            current.epoch === documentEpoch && executionDepth > 0) {
          const frame = mapGet(executionStack, executionDepth - 1);
          if (frame !== undefined && !frame.limited && frame.tree === current.tree &&
              frame.dispatch.dispatchId === current.tree.root.dispatchId && frame.record.registrationLinkState === 'LINKED_EXACT') {
            if (current.a6Count >= A6_MAX_OPERATIONS) current.a6Overflow = true;
            else {
              const route = a6Route(arguments);
              op = { __proto__: null, sequence: current.a6Count + 1, tree: current.tree.treeId,
                execution: frame.record.executionId, eventIdentity: current.tree.root.eventIdentityId,
                instance: current.tree.root.dispatchInstanceId, epoch: documentEpoch,
                token: pending !== null && pending.armId === current.armId && pending.execution === frame.record.executionId &&
                  pending.epoch === documentEpoch ? pending.token : null, route, started: false };
              mapSet(current.a6, current.a6Count++, op);
            }
          }
        }
        // The captured native function is invoked once, with the original this
        // and arguments. A synchronous throw is not a started request.
        const result = apply(nativeFetch, this, arguments);
        if (op !== null) op.started = true;
        return result;
      };
      defineProperty(root, 'fetch', { configurable: true, enumerable: true, writable: true, value: a6WrappedFetch });
    } catch (_) { a6WrappedFetch = null; }
  }
  const a6Emit = current => {
    if (current.tree === null || !channelAvailable) return;
    const key = new Uint8(32);
    for (let i = 0; i < 32; i++) key[i] = hexValue(charCodeAt(current.armKey, i * 2)) * 16 + hexValue(charCodeAt(current.armKey, i * 2 + 1));
    let sequence = 0;
    const send = body => { sequence++; post('TRACET6|' + current.armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch + '|' + sequence + '|' + body); };
    const macOf = (prefix, digest) => digest === null ? '-' : a3Mac(key, a3Digest(prefix + digest));
    const rootDispatch = current.tree.root;
    send('BEGIN|' + current.tree.treeId + '|' + rootDispatch.eventIdentityId + '|' + rootDispatch.dispatchInstanceId + '|' + current.a6Count + '|' + flag(current.a6Overflow));
    for (let i = 0; i < current.a6Count; i++) {
      const op = mapGet(current.a6, i);
      send('OP|' + op.sequence + '|' + op.tree + '|' + op.execution + '|' + op.eventIdentity + '|' + op.instance + '|' + op.epoch + '|' +
        macOf('a6t\u0000', op.token) + '|' + macOf('a6r\u0000', op.route) + '|' + flag(op.started));
    }
    send('END|' + current.a6Count);
    current.a6 = null;
  };

  // A global assignment supplies an arbitrary value. Even reflection on that value
  // can run Proxy traps, so do not intercept either jQuery global or inspect its
  // value. Native EventTarget calls remain observable; jQuery selectors,
  // namespaces and per-handler registrations remain unverified.

  // Property handlers and inline attributes are deliberately not patched: Chromium
  // exposes no single safe registration hook for all event-handler IDL properties.
  const frameId = () => {
    try {
      let current = root;
      let path = '';
      let depth = 0;
      while (current !== current.top) {
        if (depth >= limits.frames) return 'FRAME_LIMIT';
        const parent = current.parent;
        if (parent.location.origin !== current.location.origin) return 'CROSS_ORIGIN_FRAME_UNSUPPORTED';
        let index = -1;
        const siblings = parent.frames.length;
        const scan = siblings < limits.frames ? siblings : limits.frames;
        for (let i = 0; i < scan; i++) if (parent.frames[i] === current) { index = i; break; }
        if (index < 0) return siblings > limits.frames ? 'FRAME_LIMIT' : 'FRAME_UNVERIFIED';
        path = '/' + index + path;
        depth++;
        current = parent;
      }
      return depth > 0 ? 'top' + path : 'top';
    } catch (_) { return 'CROSS_ORIGIN_FRAME_UNSUPPORTED'; }
  };

  // ---------------------------------------------------- A2 interaction control
  // A1 select: values never leave this closure. Browser default selection must
  // follow one trusted, same-document precursor and a trusted input occurrence.
  // Any script write or DOM mutation during the arm is a conservative stop.
  // Frames are outside this v1 proof surface: even a removed frame can expose a
  // pristine native setter. Remember their presence from document creation.
  const a1selSelectPrototype = typeof root.HTMLSelectElement === 'function' ? root.HTMLSelectElement.prototype : null;
  const a1selOptionPrototype = typeof root.HTMLOptionElement === 'function' ? root.HTMLOptionElement.prototype : null;
  const a1inputPrototype = typeof root.HTMLInputElement === 'function' ? root.HTMLInputElement.prototype : null;
  const a1textareaPrototype = typeof root.HTMLTextAreaElement === 'function' ? root.HTMLTextAreaElement.prototype : null;
  const a1formPrototype = typeof root.HTMLFormElement === 'function' ? root.HTMLFormElement.prototype : null;
  const a1submitEventPrototype = typeof root.SubmitEvent === 'function' ? root.SubmitEvent.prototype : null;
  const a1htmlElementPrototype = typeof root.HTMLElement === 'function' ? root.HTMLElement.prototype : null;
  const a1selSelectIndexOf = getterOf(a1selSelectPrototype, 'selectedIndex');
  const a1selSelectOptionsOf = getterOf(a1selSelectPrototype, 'options');
  const a1selOptionSelectedOf = getterOf(a1selOptionPrototype, 'selected');
  const a1buttonPrototype = typeof root.HTMLButtonElement === 'function' ? root.HTMLButtonElement.prototype : null;
  const a1buttonFormOf = getterOf(a1buttonPrototype, 'form');
  const a1buttonTypeOf = getterOf(a1buttonPrototype, 'type');
  const a1buttonDisabledOf = getterOf(a1buttonPrototype, 'disabled');
  const a1inputValueOf = getterOf(a1inputPrototype, 'value');
  const a1textareaValueOf = getterOf(a1textareaPrototype, 'value');
  const a1inputTypeOf = getterOf(a1inputPrototype, 'type');
  const a1inputFormOf = getterOf(a1inputPrototype, 'form');
  const a1inputDisabledOf = getterOf(a1inputPrototype, 'disabled');
  const a1textareaFormOf = getterOf(a1textareaPrototype, 'form');
  const a1submitterOf = getterOf(a1submitEventPrototype, 'submitter');
  const a1selCollectionLengthOf = getterOf(typeof root.HTMLCollection === 'function' ? root.HTMLCollection.prototype : null, 'length');
  const a1selCollectionItem = methodOf(typeof root.HTMLCollection === 'function' ? root.HTMLCollection.prototype : null, 'item');
  const a1selDocumentTags = methodOf(DocumentPrototype, 'getElementsByTagName');
  const a1selShadowOf = getterOf(ElementPrototype, 'shadowRoot');
  const a1selHasAttribute = methodOf(ElementPrototype, 'hasAttribute');
  const a1selKeyOf = getterOf(typeof root.KeyboardEvent === 'function' ? root.KeyboardEvent.prototype : null, 'key');
  const a1keyboardPrototype = typeof root.KeyboardEvent === 'function' ? root.KeyboardEvent.prototype : null;
  const a1keyComposingOf = getterOf(a1keyboardPrototype, 'isComposing');
  const a1keyRepeatOf = getterOf(a1keyboardPrototype, 'repeat');
  const a1keyCtrlOf = getterOf(a1keyboardPrototype, 'ctrlKey');
  const a1keyAltOf = getterOf(a1keyboardPrototype, 'altKey');
  const a1keyMetaOf = getterOf(a1keyboardPrototype, 'metaKey');
  const keyNavClass = key => {
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowRight' ||
        key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown') return 'NAV';
    if (key === 'Escape') return 'DISMISS';
    return null;
  };
  const a1inputEventPrototype = typeof root.InputEvent === 'function' ? root.InputEvent.prototype : null;
  const a1inputEventTypeOf = getterOf(a1inputEventPrototype, 'inputType');
  const a1inputComposingOf = getterOf(a1inputEventPrototype, 'isComposing');
  const a1inputDataOf = getterOf(a1inputEventPrototype, 'data');
  const a1clickDetailOf = getterOf(typeof root.UIEvent === 'function' ? root.UIEvent.prototype : null, 'detail');
  const a1selButtonOf = getterOf(typeof root.MouseEvent === 'function' ? root.MouseEvent.prototype : null, 'button');
  const selectHooks = [];
  const selectShadows = new WeakMapCtor();
  const selectObserveOptions = freeze({ __proto__: null, subtree: true, childList: true, attributes: true, characterData: true });
  let selectObserver = null, selectReady = false, selectRealmGap = !isTopFrame();
  const selectTarget = event => {
    try {
      const target = eventTargetOf(event);
      if (target === null || localNameOf === null) return null;
      if (selectNodeType(target) !== 1) return null;
      const targetTag = localNameOf(target);
      if (typeof targetTag !== 'string') throw 0;
      let select = target;
      if (targetTag === 'option' && (eventTypeOf(event) === 'click' || eventTypeOf(event) === 'pointerdown')) {
        const path = composedPathOf(event);
        if (!arrayIsArray(path) || !boundedCount(path.length, 1, 64)) return null;
        for (let i = 0; i < path.length && i < 64; i++) {
          if (path[i] === currentDocument()) break;
          if (selectNodeType(path[i]) !== 1) continue;
          const tag = localNameOf(path[i]);
          if (typeof tag !== 'string') throw 0;
          if (tag === 'select') { select = path[i]; break; }
        }
      }
      return localNameOf(select) === 'select' && ownerDocumentOf(select) === currentDocument() &&
        rootNodeOf(select) === currentDocument() ? select : null;
    } catch (_) { otherSelectRealm(); return null; }
  };
  const selection = target => {
    if (a1selSelectIndexOf === null || a1selSelectOptionsOf === null || a1selOptionSelectedOf === null || a1selCollectionLengthOf === null || a1selCollectionItem === null) return null;
    try {
      const options = a1selSelectOptionsOf(target), length = a1selCollectionLengthOf(options);
      if (!boundedCount(length, 1, 2048)) return null;
      const index = a1selSelectIndexOf(target);
      if (!boundedCount(index, -1, length - 1)) return null;
      const nodes = [], selected = [];
      let firstSelected = -1;
      for (let i = 0; i < length; i++) {
        const option = apply(a1selCollectionItem, options, [i]);
        if (option === null || option === undefined) return null;
        const active = a1selOptionSelectedOf(option);
        if (typeof active !== 'boolean') return null;
        if (active && firstSelected === -1) firstSelected = i;
        defineProperty(nodes, i, { value: option });
        defineProperty(selected, i, { value: active });
      }
      if (index !== firstSelected || a1selSelectIndexOf(target) !== index || a1selCollectionLengthOf(options) !== length) return null;
      return { __proto__: null, index, nodes, selected, length };
    } catch (_) { return null; }
  };
  const sameSelection = (a, b) => {
    if (a === null || b === null || a.length !== b.length || a.index !== b.index) return false;
    for (let i = 0; i < a.length; i++) if (a.nodes[i] !== b.nodes[i] || a.selected[i] !== b.selected[i]) return false;
    return true;
  };
  const inputVal = el => {
    try {
      if (el === null || localNameOf === null) return null;
      const tag = localNameOf(el);
      if (tag === 'input' && a1inputValueOf !== null) return a1inputValueOf(el);
      if (tag === 'textarea' && a1textareaValueOf !== null) return a1textareaValueOf(el);
      return null;
    } catch (_) { return null; }
  };
  const formOf = el => {
    try {
      if (el === null || localNameOf === null) return null;
      const tag = localNameOf(el);
      if (tag === 'form') return el;
      if (tag === 'input' && a1inputFormOf !== null) {
        const form = a1inputFormOf(el);
        if (form !== null) return form;
      }
      if (tag === 'textarea' && a1textareaFormOf !== null) {
        const form = a1textareaFormOf(el);
        if (form !== null) return form;
      }
      if (tag === 'button' && a1buttonFormOf !== null) {
        const form = a1buttonFormOf(el);
        if (form !== null) return form;
      }
      let cur = el;
      for (let i = 0; cur && i < 32; i++, cur = parentNodeOf(cur)) {
        if (nodeTypeOf(cur) === 1 && localNameOf(cur) === 'form') return cur;
      }
      return null;
    } catch (_) { return null; }
  };
  const keyTarget = event => {
    try {
      const target = eventTargetOf(event);
      if (target === null || localNameOf === null) return null;
      const tag = localNameOf(target);
      if ((tag === 'input' || tag === 'textarea') && ownerDocumentOf(target) === currentDocument() &&
          rootNodeOf(target) === currentDocument()) {
        if (tag === 'input' && a1inputTypeOf !== null && a1inputTypeOf(target) === 'hidden') return null;
        return target;
      }
      return null;
    } catch (_) { return null; }
  };
  const submitTarget = event => {
    try {
      const target = eventTargetOf(event);
      if (target === null || localNameOf === null) return null;
      return localNameOf(target) === 'form' && ownerDocumentOf(target) === currentDocument() &&
        rootNodeOf(target) === currentDocument() ? target : null;
    } catch (_) { return null; }
  };
  const taintKeyBlur = (reason = 'taintKeyBlur') => {
    const current = interaction;
    if (current !== null && current.phase === 'ARMED') {
      current.keyBlurTainted = true;
      if (!current.keyBlurTaintReason) current.keyBlurTaintReason = reason;
    }
  };
  const taintSelect = () => {
    const current = interaction;
    if (current !== null && current.phase === 'ARMED') current.selectTainted = true;
  };
  const taintAll = (reason = 'taintAll') => { taintSelect(); taintKeyBlur(reason); };
  const otherSelectRealm = (reason = 'otherSelectRealm') => { selectRealmGap = true; taintSelect(); taintKeyBlur(reason); };
  const selectNodeType = node => {
    // Native Node constants are the integers 1..12 (including legacy constants).
    // Do not coerce a getter result or treat an unknown category as non-element.
    if (node === null || typeof node !== 'object') throw 0;
    const type = nodeTypeOf(node);
    if (!boundedCount(type, 1, 12)) throw 0;
    return type;
  };
  // Native-only traversal, including open and privately retained closed roots.
  // This is a capability exclusion proof, not an attempt to wrap foreign setters:
  // once another DOM realm could exist, its setters may outlive its frame/window.
  // Workers have no DOM prototypes; any writes made by their main-world message
  // handlers still pass through this world's guarded selection setters.
  const scanSelectRealms = start => {
    try {
      const queue = new MapCtor(), seen = new WeakSetCtor();
      let head = 0, tail = 1;
      selectNodeType(start);
      mapSet(queue, 0, start);
      while (head < tail && !selectRealmGap) {
        if (tail > 8192) { otherSelectRealm(); return; }
        const node = mapGet(queue, head++);
        const type = selectNodeType(node);
        if (weakSetHas(seen, node)) { otherSelectRealm(); return; }
        weakSetAdd(seen, node);
        if (type === 1) {
          const tag = localNameOf(node);
          if (typeof tag !== 'string') { otherSelectRealm(); return; }
          if (tag === 'iframe' || tag === 'frame' || tag === 'object' || tag === 'embed' || tag === 'portal' || tag === 'fencedframe') {
            otherSelectRealm(); return;
          }
          // A declarative closed root cannot be recovered with shadowRoot. Its
          // parser template therefore excludes select proof even before a frame
          // appears. Unsafe HTML APIs are guarded separately for consumed templates.
          if (tag === 'template') {
            const declarative = apply(a1selHasAttribute, node, ['shadowrootmode']);
            if (typeof declarative !== 'boolean' || declarative) { otherSelectRealm(); return; }
            const content = templateContentOf(node);
            if (selectNodeType(content) !== 11) { otherSelectRealm(); return; }
            mapSet(queue, tail++, content);
          }
          const retained = weakGet(selectShadows, node);
          const shadow = retained === undefined ? a1selShadowOf(node) : retained;
          if (shadow !== null) {
            if (selectNodeType(shadow) !== 11) { otherSelectRealm(); return; }
            apply(observeMethod, selectObserver, [shadow, selectObserveOptions]);
            mapSet(queue, tail++, shadow);
          }
        }
        for (let child = firstChildOf(node); child !== null; child = nextSiblingOf(child)) {
          if (tail >= 8192) { otherSelectRealm(); return; }
          selectNodeType(child);
          mapSet(queue, tail++, child);
        }
      }
    } catch (_) { otherSelectRealm(); }
  };
  const selectMutations = records => {
    try {
      if (!arrayIsArray(records) || !boundedCount(records.length, 0, 8192)) { otherSelectRealm(); return; }
      if (records.length > 0) taintAll('DOM_MUTATION');
      for (let i = 0; i < records.length && !selectRealmGap; i++) {
        const added = recordAddedOf(records[i]), removed = recordRemovedOf(records[i]);
        for (let kind = 0; kind < 2; kind++) {
          const nodes = kind === 0 ? added : removed;
          const count = nodes === null || nodes === undefined ? null : nodeListLengthOf(nodes);
          if (!boundedCount(count, 0, 8192)) { otherSelectRealm(); return; }
          for (let j = 0; j < count; j++) {
            try { scanSelectRealms(apply(nodeListItemMethod, nodes, [j])); }
            catch (_) { otherSelectRealm(); }
          }
          if (nodeListLengthOf(nodes) !== count) { otherSelectRealm(); return; }
        }
      }
    } catch (_) { otherSelectRealm(); }
  };
  const flushSelect = () => {
    if (!selectReady || selectObserver === null) return false;
    try {
      selectMutations(apply(takeRecordsMethod, selectObserver, []));
      if (frameCountOf(root) !== 0 || openerOf(root) !== null) otherSelectRealm();
      scanSelectRealms(currentDocument());
      for (let i = 0; i < selectHooks.length; i++) {
        const hook = selectHooks[i], descriptor = ownDescriptor(hook.holder, hook.name);
        if (!descriptor || descriptor.set !== hook.setter || descriptor.get !== hook.getter || descriptor.value !== hook.value) return false;
      }
      return !selectRealmGap;
    } catch (_) { otherSelectRealm(); return false; }
  };
  const selectBaseline = current => {
    current.selectBaselines = new WeakMapCtor();
    current.selectTainted = false;
    if (!current.selectHostRealmClean || !flushSelect() || a1selDocumentTags === null) { current.selectTainted = true; return; }
    try {
      const targets = apply(a1selDocumentTags, current.captureTarget, ['select']), length = a1selCollectionLengthOf(targets);
      if (!boundedCount(length, 0, 2048)) { current.selectTainted = true; return; }
      for (let i = 0; i < length; i++) {
        const target = apply(a1selCollectionItem, targets, [i]);
        weakSet(current.selectBaselines, target, selection(target));
      }
      if (a1selCollectionLengthOf(targets) !== length) current.selectTainted = true;
    } catch (_) { current.selectTainted = true; }
  };
  const selectEligible = (current, event) => {
    const gesture = current.selectGesture;
    if (current.selectChange !== event || trustedOf(event) !== true || !flushSelect() || current.selectTainted || executionDepth !== 0) return false;
    // Recheck at ROOT/BIND, after the window sentinel and any intervening page
    // listener. The earlier SELECT occurrence alone is not a stability witness.
    if (gesture === null || gesture.target !== selectTarget(event) || !sameSelection(gesture.inputState, selection(gesture.target))) {
      taintSelect(); return false;
    }
    return true;
  };
  const selectObserve = (event, bubble) => {
    const current = interaction;
    if (current === null || current.phase !== 'ARMED' || !rootType(current, 'change')) return;
    if (!flushSelect() || current.selectTainted || trustedOf(event) !== true) return;
    const type = eventTypeOf(event), target = selectTarget(event);
    if (type === 'keydown' || type === 'pointerdown') {
      if (target === null) { if (current.selectGesture !== null) current.selectTainted = true; return; }
      const baseline = weakGet(current.selectBaselines, target);
      if (baseline === undefined || !sameSelection(baseline, selection(target))) { current.selectTainted = true; return; }
      if (bubble) {
        if (current.selectGesture !== null && current.selectGesture.event === event) current.selectGesture.ready = true;
        return;
      }
      if (type === 'keydown') {
        const key = a1selKeyOf === null ? null : a1selKeyOf(event);
        if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter' && key !== ' ' && key !== 'Home' && key !== 'End') return;
      } else if (a1selButtonOf === null || a1selButtonOf(event) !== 0) return;
      if (current.selectGesture !== null && current.selectGesture.target !== target) { current.selectTainted = true; return; }
      observeOccurrence(event, root);
      const occurrence = weakGet(current.occurrences, event);
      emitOccurrence(current, occurrence);
      current.selectGesture = { __proto__: null, event, target, baseline, occurrence, type, ready: false, input: null, inputState: null };
    } else if (type === 'input') {
      const gesture = current.selectGesture;
      if (gesture === null || !gesture.ready || gesture.target !== target || gesture.input !== null) { current.selectTainted = true; return; }
      const state = selection(target);
      if (state === null || sameSelection(gesture.baseline, state)) { current.selectTainted = true; return; }
      observeOccurrence(event, root);
      gesture.input = weakGet(current.occurrences, event);
      emitOccurrence(current, gesture.input);
      gesture.inputState = state;
    } else if (type === 'change') {
      const gesture = current.selectGesture;
      if (gesture === null || !gesture.ready || gesture.target !== target || gesture.input === null ||
          !sameSelection(gesture.inputState, selection(target)) || executionDepth !== 0) { current.selectTainted = true; return; }
      const occurrence = weakGet(current.occurrences, event);
      if (occurrence === undefined) { current.selectTainted = true; return; }
      current.selectChange = event;
      emit(current, 'SELECT|' + gesture.occurrence.eventId + '|' + gesture.occurrence.instanceId + '|' + gesture.type + '|' +
        gesture.input.eventId + '|' + gesture.input.instanceId + '|' + occurrence.eventId + '|' + occurrence.instanceId + '|1', false);
    } else if (type === 'click' && current.selectGesture !== null && target !== current.selectGesture.target) current.selectTainted = true;
  };
  // Internal arm snapshots contain values; only bounded codes leave the closure.
  const submitterState = form => {
    if (a1selDocumentTags === null || a1buttonTypeOf === null || a1inputTypeOf === null) return null;
    const nodes = apply(a1selDocumentTags, currentDocument(), ['*']);
    const length = a1selCollectionLengthOf(nodes);
    if (length > 8192) return null;
    for (let i = 0; i < length; i++) {
      const node = apply(a1selCollectionItem, nodes, [i]), tag = localNameOf(node);
      if (tag !== 'button' && tag !== 'input') continue;
      const type = tag === 'button' ? a1buttonTypeOf(node) : a1inputTypeOf(node);
      if ((type === 'submit' || (tag === 'input' && type === 'image')) && formOf(node) === form)
        return { __proto__: null, node, type, form,
          disabled: tag === 'button' ? a1buttonDisabledOf(node) : a1inputDisabledOf(node) };
    }
    return { __proto__: null, node: null, type: null, form, disabled: false };
  };
  const sameSubmitter = (a, b) => a !== null && b !== null && a.node === b.node &&
    a.type === b.type && a.form === b.form && a.disabled === b.disabled;
  // Read the actual clicked submitter, rather than Enter's first default button.
  const clickSubmitterState = node => {
    const tag = localNameOf(node);
    if (tag !== 'button' && tag !== 'input') return null;
    const type = tag === 'button' ? a1buttonTypeOf(node) : a1inputTypeOf(node);
    if (type !== 'submit' && !(tag === 'input' && type === 'image')) return null;
    const form = tag === 'button' ? a1buttonFormOf(node) : a1inputFormOf(node);
    if (form === null || ownerDocumentOf(node) !== currentDocument() ||
        rootNodeOf(node) !== currentDocument() || ownerDocumentOf(form) !== currentDocument() ||
        rootNodeOf(form) !== currentDocument()) return null;
    return { __proto__: null, node, type, form,
      disabled: tag === 'button' ? a1buttonDisabledOf(node) : a1inputDisabledOf(node) };
  };
  const clickedSubmitter = event => {
    const path = composedPathOf(event);
    for (let i = 0; i < path.length; i++) {
      if (path[i] === currentDocument() || path[i] === root) return null;
      if (nodeTypeOf(path[i]) !== 1) continue;
      const tag = localNameOf(path[i]);
      if (tag === 'button' || tag === 'input') return clickSubmitterState(path[i]);
    }
    return null;
  };
  const keyBlurBaseline = current => {
    current.keyBaselines = new WeakMapCtor();
    current.keyFormBaselines = new WeakMapCtor();
    current.keyBlurTainted = false;
    if (!current.selectHostRealmClean || !flushSelect() || a1selDocumentTags === null) { current.keyBlurTainted = true; return; }
    try {
      for (const tag of ['input', 'textarea', 'form']) {
        const targets = apply(a1selDocumentTags, current.captureTarget, [tag]);
        const length = a1selCollectionLengthOf(targets);
        if (length > 2048) { current.keyBlurTainted = true; return; }
        for (let i = 0; i < length; i++) {
          const el = apply(a1selCollectionItem, targets, [i]);
          if (tag === 'form') weakSet(current.keyFormBaselines, el, submitterState(el));
          else weakSet(current.keyBaselines, el, inputVal(el));
        }
      }
    } catch (_) { current.keyBlurTainted = true; }
  };
  const keyBaselineMatches = (current, target) => {
    const baseline = target === null ? undefined : weakGet(current.keyBaselines, target);
    return baseline !== undefined && baseline !== null && baseline === inputVal(target);
  };
  const keyDefaultReady = gesture => gesture !== null && gesture.ready &&
    defaultPreventedOf !== null && !defaultPreventedOf(gesture.event) &&
    (gesture.terminalBefore === undefined || !defaultPreventedOf(gesture.terminalBefore));
  const keySubmitMatches = (current, gesture, event) => {
    if (!keyDefaultReady(gesture) || gesture.form !== submitTarget(event) ||
        !keyBaselineMatches(current, gesture.target) || a1submitterOf === null) return false;
    const state = submitterState(gesture.form);
    return sameSubmitter(weakGet(current.keyFormBaselines, gesture.form), state) &&
      sameSubmitter(gesture.submitter, state) && !state.disabled && a1submitterOf(event) === state.node;
  };
  const clickSubmitMatches = (current, gesture, event) => {
    if (!keyDefaultReady(gesture) || gesture.expired || gesture.form !== submitTarget(event) ||
        a1submitterOf === null || a1submitterOf(event) !== gesture.submitter.node) return false;
    const state = clickSubmitterState(gesture.submitter.node);
    return sameSubmitter(gesture.submitter, state) && !state.disabled;
  };
  const submitMatches = (current, event) => current.clickSubmitGesture !== null ?
    clickSubmitMatches(current, current.clickSubmitGesture, event) :
    keySubmitMatches(current, current.keySubmitGesture, event);
  const submitEligible = (current, event) => {
    if (current.submitEvent !== event || trustedOf(event) !== true || !flushSelect() ||
        current.keyBlurTainted || executionDepth !== 0) return false;
    if (!submitMatches(current, event)) { taintKeyBlur('SUBMITTER_OR_GESTURE_CHANGED'); return false; }
    return true;
  };
  const blurEligible = (current, event) => {
    const gesture = current.keyBlurGesture;
    if (current.blurEvent !== event || trustedOf(event) !== true || !flushSelect() || current.keyBlurTainted || executionDepth !== 0) return false;
    if (!keyDefaultReady(gesture) || gesture.target !== eventTargetOf(event) ||
        !keyBaselineMatches(current, gesture.target)) { taintKeyBlur('BLUR_GESTURE_CHANGED'); return false; }
    return true;
  };
  const keyChangeMatches = (current, event) => {
    const gesture = current.keyChangeGesture, commit = current.keyCommitGesture;
    return gesture !== null && keyDefaultReady(gesture) && keyDefaultReady(commit) &&
      gesture.target === keyTarget(event) && commit.target === gesture.target &&
      gesture.input !== null && keyBaselineMatches(current, gesture.target) &&
      inputVal(gesture.target) === gesture.inputVal;
  };
  const keyChangeEligible = (current, event) => {
    if (current.keyChangeEvent !== event || trustedOf(event) !== true || !flushSelect() || current.keyBlurTainted || executionDepth !== 0) return false;
    if (!keyChangeMatches(current, event)) { taintKeyBlur('CHANGE_GESTURE_CHANGED'); return false; }
    return true;
  };
  // Explicit keyup arms support typed-key listeners (BT2-006). The interaction
  // arm still waits for change/blur/submit, preserving its existing contract.
  const keyUpMatches = (current, event) => {
    const change = current.keyChangeGesture;
    if (change !== null) {
      return keyDefaultReady(change) && change.input !== null && change.target === keyTarget(event) &&
        a1selKeyOf(event) === change.key && keyBaselineMatches(current, change.target) &&
        defaultPreventedOf !== null && !defaultPreventedOf(event);
    }
    const nav = current.keyNavGesture;
    if (nav !== null) {
      return keyDefaultReady(nav) && !nav.writeOpen && nav.target === keyTarget(event) &&
        a1selKeyOf(event) === nav.key && keyNavClass(nav.key) === nav.keyClass &&
        keyBaselineMatches(current, nav.target) &&
        defaultPreventedOf !== null && !defaultPreventedOf(event);
    }
    return false;
  };
  const keyUpEligible = (current, event) => current.keyUpEvent === event && trustedOf(event) === true &&
    flushSelect() && !current.keyBlurTainted && executionDepth === 0 && keyUpMatches(current, event);
  const keyInputMatches = (gesture, event) => {
    if (!keyDefaultReady(gesture) || !gesture.writeOpen || gesture.target !== keyTarget(event) ||
        a1inputEventTypeOf === null || a1inputComposingOf === null || a1inputDataOf === null ||
        a1inputComposingOf(event)) return false;
    const type = a1inputEventTypeOf(event), data = a1inputDataOf(event);
    return gesture.key === 'Backspace' ? type === 'deleteContentBackward' && data === null :
      gesture.key === 'Delete' ? type === 'deleteContentForward' && data === null :
      type === 'insertText' && data === gesture.key;
  };
  const keyBlurObserve = (event, bubble) => {
    const current = interaction;
    if (current === null || current.phase !== 'ARMED') return;
    if (!rootType(current, 'submit') && !rootType(current, 'blur') && !rootType(current, 'change') && !rootType(current, 'keyup')) return;
    const type = eventTypeOf(event);
    // Synthetic paste/composition cannot open a supported native input path.
    if (type === 'paste' || type === 'cut' || type === 'drop' ||
        type === 'compositionstart' || type === 'compositionupdate' || type === 'compositionend') {
      taintKeyBlur('UNSUPPORTED_INPUT_SOURCE'); return;
    }
    if (trustedOf(event) !== true) return;
    // Suppress keyboard implicit clicks even when the key proof is tainted.
    // A failed submit arm must not fall back to a different interaction root.
    if (type === 'keydown' && !bubble) current.keySuppressClick = a1selKeyOf !== null && a1selKeyOf(event) === 'Enter';
    if (type === 'keyup') current.keySuppressClick = false;
    if (!flushSelect() || current.keyBlurTainted) return;
    if (type === 'pointerdown' || type === 'mousedown' || type === 'click') {
      // Enter's native implicit activation has no preceding pointerdown and detail=0.
      const gesture = current.keySubmitGesture;
      if (type === 'click' && keyDefaultReady(gesture) && a1clickDetailOf !== null &&
          a1clickDetailOf(event) === 0 && eventTargetOf(event) === gesture.submitter.node &&
          sameSubmitter(gesture.submitter, submitterState(gesture.form))) return;
      if (current.keySubmitGesture !== null || current.keyBlurGesture !== null || current.keyChangeGesture !== null || current.keyNavGesture !== null)
        taintKeyBlur('INTERVENING_USER_ACTION');
      if (current.keyBlurTainted) return;
      if (type !== 'click') {
        if (current.clickSubmitGesture !== null) taintKeyBlur('INTERVENING_USER_ACTION');
        return;
      }
      if (bubble) {
        const click = current.clickSubmitGesture;
        if (click !== null && click.event === event) {
          if (defaultPreventedOf === null || defaultPreventedOf(event)) { taintKeyBlur('CLICK_DEFAULT_PREVENTED'); return; }
          click.ready = true;
        }
        return;
      }
      if (!rootType(current, 'submit')) return;
      if (current.clickSubmitGesture !== null) { taintKeyBlur('SUBMIT_GESTURE_REPLAY'); return; }
      if (a1clickDetailOf === null || a1clickDetailOf(event) <= 0 || a1selButtonOf === null ||
          a1selButtonOf(event) !== 0 || executionDepth !== 0 || timer === null) return;
      const submitter = clickedSubmitter(event);
      if (submitter === null || submitter.disabled) return;
      // The document-start click sentinel has already allocated this occurrence.
      const occurrence = weakGet(current.occurrences, event);
      if (occurrence === undefined || occurrence.trusted !== true) { taintKeyBlur('OCCURRENCE_MISSING'); return; }
      emitOccurrence(current, occurrence);
      const click = { __proto__: null, event, form: submitter.form, submitter, occurrence, ready: false, expired: false };
      current.clickSubmitGesture = click;
      apply(timer, root, [() => { click.expired = true; }, 0]);
      return;
    }
    if (current.clickSubmitGesture !== null && (type === 'keydown' || type === 'keyup' || type === 'input' || type === 'beforeinput')) {
      taintKeyBlur('INTERVENING_USER_ACTION'); return;
    }
    if (type === 'keyup') {
      if (rootType(current, 'keyup')) {
        if (a1keyComposingOf !== null && a1keyComposingOf(event)) { taintKeyBlur('UNSUPPORTED_INPUT_SOURCE'); return; }
        if (current.keyNavGesture !== null) {
          const gesture = current.keyNavGesture;
          if (keyTarget(event) !== gesture.target) { taintKeyBlur('TARGET_MISMATCH'); return; }
          if (!keyUpMatches(current, event) || executionDepth !== 0) { taintKeyBlur('KEYUP_PROOF_MISSING'); return; }
          observeOccurrence(event, root);
          const occurrence = weakGet(current.occurrences, event);
          if (occurrence === undefined) { taintKeyBlur('OCCURRENCE_MISSING'); return; }
          current.keyUpEvent = event;
          emit(current, 'KEY_UP_DIRECT|' + gesture.occurrence.eventId + '|' + gesture.occurrence.instanceId + '|' +
            gesture.keyClass + '|' + occurrence.eventId + '|' + occurrence.instanceId + '|1', false);
        } else if (current.eventType === 'keyup' && current.keyChangeGesture !== null) {
          if (!keyUpMatches(current, event) || executionDepth !== 0) { taintKeyBlur('KEYUP_INPUT_PROOF_MISSING'); return; }
          const gesture = current.keyChangeGesture;
          observeOccurrence(event, root);
          const occurrence = weakGet(current.occurrences, event);
          if (occurrence === undefined) { taintKeyBlur('OCCURRENCE_MISSING'); return; }
          current.keyUpEvent = event;
          emit(current, 'KEY_UP|' + gesture.occurrence.eventId + '|' + gesture.occurrence.instanceId + '|keydown|' +
            gesture.input.eventId + '|' + gesture.input.instanceId + '|' + occurrence.eventId + '|' + occurrence.instanceId + '|1', false);
        }
      }
      current.keySubmitGesture = null; current.keyBlurGesture = null; current.keyCommitGesture = null;
      if (current.keyNavGesture !== null) current.keyNavGesture.writeOpen = false;
      if (current.keyChangeGesture !== null) current.keyChangeGesture.writeOpen = false;
      return;
    }
    if (type === 'keydown') {
      if (bubble) {
        if (defaultPreventedOf === null || defaultPreventedOf(event)) { taintKeyBlur('KEY_DEFAULT_PREVENTED'); return; }
        for (const gesture of [current.keySubmitGesture, current.keyBlurGesture, current.keyChangeGesture, current.keyCommitGesture, current.keyNavGesture])
          if (gesture !== null && gesture.event === event) gesture.ready = true;
        return;
      }
      const key = a1selKeyOf === null ? null : a1selKeyOf(event), target = keyTarget(event);
      if (rootType(current, 'keyup') && current.keyNavGesture !== null && current.keyUpEvent === null) { taintKeyBlur('INTERVENING_USER_ACTION'); return; }
      current.keySubmitGesture = null; current.keyBlurGesture = null; current.keyCommitGesture = null; current.keyNavGesture = null;
      if (a1keyRepeatOf !== null && a1keyRepeatOf(event)) { taintKeyBlur('KEY_AUTOREPEAT_AMBIGUOUS'); return; }
      if (a1keyComposingOf === null || a1keyComposingOf(event) || a1keyCtrlOf === null ||
          a1keyCtrlOf(event) || a1keyAltOf(event) || a1keyMetaOf(event)) { taintKeyBlur('UNSUPPORTED_KEY_SOURCE'); return; }
      if (!keyBaselineMatches(current, target)) { if (target !== null) taintKeyBlur('ARM_BASELINE_CHANGED'); return; }
      if (key === 'Enter' || key === 'Tab') {
        observeOccurrence(event, root);
        const occurrence = weakGet(current.occurrences, event);
        emitOccurrence(current, occurrence);
        current.keyCommitGesture = { __proto__: null, event, target, occurrence, ready: false };
        if (key === 'Enter' && localNameOf(target) === 'input') {
          const form = formOf(target), snapshot = form === null ? null : submitterState(form);
          if (snapshot !== null && sameSubmitter(weakGet(current.keyFormBaselines, form), snapshot))
            current.keySubmitGesture = { __proto__: null, event, target, form, submitter: snapshot, occurrence, ready: false };
          else if (form !== null) taintKeyBlur('ARM_SUBMITTER_CHANGED');
        }
        if (key === 'Tab' && (current.keyChangeGesture === null || current.keyChangeGesture.input === null))
          current.keyBlurGesture = { __proto__: null, event, target, occurrence, ready: false };
        if (current.keyChangeGesture !== null) current.keyChangeGesture.writeOpen = false;
        return;
      }
      // Only a text-producing key or a supported deletion can authorize input.
      if (key === null || (key.length !== 1 && key !== 'Backspace' && key !== 'Delete')) {
        const keyClass = keyNavClass(key);
        if (rootType(current, 'keyup') && keyClass !== null && target !== null) {
          observeOccurrence(event, root);
          const occurrence = weakGet(current.occurrences, event);
          emitOccurrence(current, occurrence);
          current.keyNavGesture = { __proto__: null, event, target, key, keyClass, occurrence, ready: false, writeOpen: false };
        }
        if (current.keyChangeGesture !== null) current.keyChangeGesture.writeOpen = false;
        return;
      }
      observeOccurrence(event, root);
      const occurrence = weakGet(current.occurrences, event);
      emitOccurrence(current, occurrence);
      current.keyChangeGesture = { __proto__: null, event, target, key, occurrence, type: 'keydown',
        ready: false, writeOpen: true, before: null, beforeReady: false, input: null, inputVal: null };
    } else if (type === 'beforeinput') {
      if (keyTarget(event) === null) return;
      const commit = current.keyCommitGesture;
      if (keyDefaultReady(commit) && commit.target === keyTarget(event) &&
          a1selKeyOf(commit.event) === 'Enter' && a1inputEventTypeOf !== null &&
          a1inputEventTypeOf(event) === 'insertLineBreak' && localNameOf(commit.target) === 'input' &&
          a1inputComposingOf !== null && !a1inputComposingOf(event)) {
        commit.terminalBefore = event;
        if (current.keySubmitGesture !== null) current.keySubmitGesture.terminalBefore = event;
        return;
      }
      const gesture = current.keyChangeGesture;
      if (!keyInputMatches(gesture, event) || executionDepth !== 0 ||
          defaultPreventedOf === null || defaultPreventedOf(event)) { taintKeyBlur('INPUT_SOURCE_MISMATCH'); return; }
      if (bubble) {
        if (gesture.before !== event) { taintKeyBlur('BEFOREINPUT_MISSING'); return; }
        gesture.beforeReady = true;
      } else {
        if (gesture.before !== null || !keyBaselineMatches(current, gesture.target)) { taintKeyBlur('BEFOREINPUT_REPLAY'); return; }
        gesture.before = event;
      }
    } else if (type === 'input') {
      if (keyTarget(event) === null) return;
      const gesture = current.keyChangeGesture;
      if (!keyInputMatches(gesture, event) || executionDepth !== 0 || gesture.before === null ||
          !gesture.beforeReady || defaultPreventedOf(gesture.before)) { taintKeyBlur('INPUT_SOURCE_MISMATCH'); return; }
      const state = inputVal(gesture.target);
      if (state === null || state === weakGet(current.keyBaselines, gesture.target)) { taintKeyBlur('INPUT_VALUE_UNMODIFIED'); return; }
      observeOccurrence(event, root);
      gesture.input = weakGet(current.occurrences, event);
      emitOccurrence(current, gesture.input);
      gesture.inputVal = state;
      gesture.writeOpen = false;
      weakSet(current.keyBaselines, gesture.target, state);
    } else if (type === 'submit') {
      const gesture = current.clickSubmitGesture || current.keySubmitGesture;
      if (current.submitEvent !== null || !submitMatches(current, event) || executionDepth !== 0) { taintKeyBlur('SUBMITTER_OR_GESTURE_CHANGED'); return; }
      observeOccurrence(event, root);
      const occurrence = weakGet(current.occurrences, event);
      if (occurrence === undefined) { taintKeyBlur('OCCURRENCE_MISSING'); return; }
      current.submitEvent = event;
      emit(current, 'SUBMIT|' + gesture.occurrence.eventId + '|' + gesture.occurrence.instanceId + '|' +
        occurrence.eventId + '|' + occurrence.instanceId + '|1', false);
    } else if (type === 'blur') {
      const gesture = current.keyBlurGesture;
      if (gesture === null) return;
      if (!keyDefaultReady(gesture) || gesture.target !== keyTarget(event) ||
          !keyBaselineMatches(current, gesture.target) || executionDepth !== 0) { taintKeyBlur('BLUR_GESTURE_CHANGED'); return; }
      observeOccurrence(event, root);
      const occurrence = weakGet(current.occurrences, event);
      if (occurrence === undefined) { taintKeyBlur('OCCURRENCE_MISSING'); return; }
      current.blurEvent = event;
      emit(current, 'KEY_BLUR|' + gesture.occurrence.eventId + '|' + gesture.occurrence.instanceId + '|' +
        occurrence.eventId + '|' + occurrence.instanceId + '|1', false);
    } else if (type === 'change' && keyTarget(event) !== null) {
      const gesture = current.keyChangeGesture;
      if (!keyChangeMatches(current, event) || executionDepth !== 0) { taintKeyBlur('CHANGE_GESTURE_CHANGED'); return; }
      observeOccurrence(event, root);
      const occurrence = weakGet(current.occurrences, event);
      if (occurrence === undefined) { taintKeyBlur('OCCURRENCE_MISSING'); return; }
      current.keyChangeEvent = event;
      emit(current, 'KEY_CHANGE|' + gesture.occurrence.eventId + '|' + gesture.occurrence.instanceId + '|' + gesture.type + '|' +
        gesture.input.eventId + '|' + gesture.input.instanceId + '|' + occurrence.eventId + '|' + occurrence.instanceId + '|1', false);
    }
  };
  try {
    const wrapSelectionSetter = (holder, name, invalidate = taintSelect, required = true) => {
      const descriptor = holder === null ? null : ownDescriptor(holder, name);
      if (!descriptor && !required) return;
      if (!descriptor || typeof descriptor.set !== 'function' || !descriptor.configurable) throw 0;
      const original = descriptor.set;
      const setter = function (value) { invalidate(); return apply(original, this, [value]); };
      defineProperty(setter, 'length', { value: original.length, configurable: true });
      defineProperty(holder, name, { ...descriptor, set: setter });
      defineProperty(selectHooks, selectHooks.length, { value: { __proto__: null, holder, name, setter, getter: descriptor.get } });
    };
    wrapSelectionSetter(a1selSelectPrototype, 'value');
    wrapSelectionSetter(a1selSelectPrototype, 'selectedIndex');
    wrapSelectionSetter(a1selOptionPrototype, 'selected');
    wrapSelectionSetter(a1selOptionPrototype, 'defaultSelected');
    wrapSelectionSetter(a1inputPrototype, 'value', taintAll, false);
    wrapSelectionSetter(a1textareaPrototype, 'value', taintAll, false);
    wrapSelectionSetter(a1inputPrototype, 'defaultValue', taintAll, false);
    wrapSelectionSetter(a1textareaPrototype, 'defaultValue', taintAll, false);
    const formPrototype = typeof root.HTMLFormElement === 'function' ? root.HTMLFormElement.prototype : null;
    const resetDescriptor = formPrototype === null ? null : ownDescriptor(formPrototype, 'reset');
    if (!resetDescriptor || typeof resetDescriptor.value !== 'function') throw 0;
    const nativeReset = resetDescriptor.value;
    const reset = function () { taintAll('FORM_RESET'); return apply(nativeReset, this, arguments); };
    defineProperty(reset, 'length', { value: nativeReset.length, configurable: true });
    defineProperty(formPrototype, 'reset', { ...resetDescriptor, value: reset });
    defineProperty(selectHooks, selectHooks.length, { value: { __proto__: null, holder: formPrototype, name: 'reset', value: reset } });
    if (MutationObserverCtor === null || observeMethod === null || takeRecordsMethod === null) throw 0;
    selectObserver = new MutationObserverCtor(selectMutations);
    if (nodeTypeOf === null || localNameOf === null || firstChildOf === null || nextSiblingOf === null || templateContentOf === null || a1selShadowOf === null ||
        a1selHasAttribute === null || frameCountOf === null || openerOf === null || !installedAtDocumentStart) throw 0;
    const hookMethod = (holder, name, invoke, required = true) => {
      const descriptor = holder === null ? null : ownDescriptor(holder, name);
      if (!descriptor && !required) return;
      if (!descriptor || typeof descriptor.value !== 'function' || !descriptor.configurable) throw 0;
      const original = descriptor.value;
      const wrapped = function () { return invoke(original, this, arguments); };
      defineProperty(wrapped, 'length', { value: original.length, configurable: true });
      defineProperty(holder, name, { ...descriptor, value: wrapped });
      defineProperty(selectHooks, selectHooks.length, { value: { __proto__: null, holder, name, value: wrapped } });
    };
    hookMethod(a1htmlElementPrototype, 'focus', (original, target, args) => { taintKeyBlur(); return apply(original, target, args); }, false);
    hookMethod(a1htmlElementPrototype, 'blur', (original, target, args) => { taintKeyBlur(); return apply(original, target, args); }, false);
    hookMethod(a1formPrototype, 'submit', (original, target, args) => { taintKeyBlur(); return apply(original, target, args); }, false);
    hookMethod(a1formPrototype, 'requestSubmit', (original, target, args) => { taintKeyBlur(); return apply(original, target, args); }, false);
    for (const holder of [a1inputPrototype, a1textareaPrototype])
      hookMethod(holder, 'setRangeText', (original, target, args) => { taintAll('SCRIPT_VALUE_WRITE'); return apply(original, target, args); }, false);
    hookMethod(DocumentPrototype, 'execCommand', (original, target, args) => { taintAll('SCRIPT_EDIT_COMMAND'); return apply(original, target, args); }, false);
    hookMethod(ElementPrototype, 'attachShadow', (original, target, args) => {
      taintSelect();
      const shadow = apply(original, target, args);
      try {
        weakSet(selectShadows, target, shadow);
        apply(observeMethod, selectObserver, [shadow, selectObserveOptions]);
        scanSelectRealms(shadow);
      } catch (_) { otherSelectRealm(); }
      return shadow;
    });
    const excludeRealm = (original, target, args) => { otherSelectRealm(); return apply(original, target, args); };
    hookMethod(root, 'open', excludeRealm);
    hookMethod(ElementPrototype, 'attachInternals', excludeRealm, false);
    // These APIs may create closed declarative roots without attachShadow or a
    // recoverable template mutation. Their use makes complete tree proof absent.
    for (const holder of [ElementPrototype, ShadowRootPrototype, root.Document])
      for (const name of ['setHTMLUnsafe', 'setHTML', 'parseHTMLUnsafe', 'parseHTML']) hookMethod(holder, name, excludeRealm, false);
    for (const type of [root.HTMLIFrameElement, root.HTMLFrameElement, root.HTMLObjectElement]) {
      if (typeof type !== 'function') continue;
      for (const name of ['contentWindow', 'contentDocument']) {
        const holder = type.prototype, descriptor = ownDescriptor(holder, name);
        if (!descriptor) continue;
        if (typeof descriptor.get !== 'function' || !descriptor.configurable) throw 0;
        const original = descriptor.get;
        const getter = function () { otherSelectRealm(); return apply(original, this, []); };
        defineProperty(holder, name, { ...descriptor, get: getter });
        defineProperty(selectHooks, selectHooks.length, { value: { __proto__: null, holder, name, getter, setter: descriptor.set } });
      }
    }
    wrapSelectionSetter(DocumentPrototype, 'domain', otherSelectRealm);
    apply(observeMethod, selectObserver, [currentDocument(), selectObserveOptions]);
    if (frameCountOf(root) !== 0 || openerOf(root) !== null) otherSelectRealm();
    scanSelectRealms(currentDocument());
    for (const type of ['keydown', 'keyup', 'pointerdown', 'mousedown', 'input', 'beforeinput', 'change', 'click', 'submit', 'blur', 'paste', 'cut', 'drop', 'compositionstart', 'compositionupdate', 'compositionend'])
      apply(nativeAdd, root, [type, event => {
        try { selectObserve(event, false); } catch (_) { taintSelect(); }
        try { keyBlurObserve(event, false); } catch (_) { taintKeyBlur(); }
      }, SENTINEL_OPTIONS]);
    for (const type of ['keydown', 'pointerdown', 'beforeinput', 'click'])
      apply(nativeAdd, root, [type, event => {
        try { selectObserve(event, true); } catch (_) { taintSelect(); }
        try { keyBlurObserve(event, true); } catch (_) { taintKeyBlur(); }
      }, false]);
    selectReady = true;
  } catch (_) { selectReady = false; }

  // TRACE's NEXT INTERACTION listeners are installed here with the native
  // EventTarget method captured at document start. They never pass through a page
  // or framework patch, are never recorded and are never wrapped; they are known
  // only by private closure identity.
  const removeInternal = current => {
    if (!current.listening) return;
    current.listening = false;
    try { apply(nativeRemove, current.captureTarget, [current.eventType, current.onCapture, true]); } catch (_) {}
    if (current.eventType === 'interaction') {
      try { apply(nativeRemove, current.captureTarget, ['click', current.onCapture, true]); } catch (_) {}
      try { apply(nativeRemove, current.captureTarget, ['change', current.onCapture, true]); } catch (_) {}
      try { apply(nativeRemove, current.captureTarget, ['submit', current.onCapture, true]); } catch (_) {}
      try { apply(nativeRemove, current.captureTarget, ['blur', current.onCapture, true]); } catch (_) {}
      try { apply(nativeRemove, current.captureTarget, ['keyup', current.onCapture, true]); } catch (_) {}
    }
    try { apply(nativeRemove, root, ['blur', current.onBlur, true]); } catch (_) {}
  };
  const scheduleSeal = current => {
    if (timer === null) return;
    // Any later task runs after this synchronous dispatch completed; no
    // wall-clock window is used to attach executions.
    try { apply(timer, root, [() => { if (current.phase === 'BOUND') seal(current); }, 0]); } catch (_) {}
  };
  const captureInternal = (current, event) => {
    if (interaction !== current || current.phase !== 'ARMED') return;
    let type, phase, currentTarget;
    try { type = eventTypeOf(event); phase = eventPhaseOf(event); currentTarget = eventCurrentTargetOf(event); } catch (_) { return; }
    // Exact root binding: the armed type only, at this document, before the
    // target phase ends. The listener is registered for that type only, so a
    // mousedown, keydown or other event cannot reach here.
    if (!rootType(current, type) || currentTarget !== current.captureTarget || (phase !== 1 && phase !== 2) || !qualifies(current, event)) return;
    const trusted = trustedOf(event);
    if (current.requireTrusted && trusted !== true) return;
    removeInternal(current);
    // A reset document invalidates the arm (EPOCH message); the capture below
    // still runs, and the host keeps every execution fact UNVERIFIED.
    if (!documentIntact()) resetEpoch();
    if (current.phase !== 'ARMED') {
      // Invalidated.
    } else if (executionSupported) {
      let tree = current.tree;
      const occurrence = weakGet(current.occurrences, event);
      // A tree opened by an earlier dispatch of this same Event is not this root.
      if (tree === null || tree.rootEvent !== event || occurrence === undefined || tree.root.dispatchInstanceId !== occurrence.instanceId) {
        tree = newTree(current, event, executionDepth > 0);
        current.tree = tree;
      }
      if (tree.root.dispatchInstanceId === 0 || mapGet(dispatchSentinels, type) !== true ||
          targetSentinelFailed || sentinelOrderUnverified)
        treeReason(current, tree, 'UNVERIFIED_EARLY_SENTINEL');
      current.phase = 'BOUND';
      refreshObserving();
      const pending = current.keyPendingMessages;
      current.keyPendingMessages = null;
      if (pending !== null) for (let i = 0; i < pending.length; i++) emit(current, pending[i], false);
      emit(current, 'BIND|' + tree.treeId + '|' + tree.root.dispatchId + '|' + type + '|' + trustedCode(trusted) + '|' + phase + '|' + tree.root.eventIdentityId + '|' + tree.root.dispatchInstanceId, false);
      // V12.7-A3: the bound node's structure, before any application listener of this click.
      a3Capture(current, event);
      // V12.7-A4: attribute lineage of the same subjects at the same instant.
      a4Capture(current, event);
      // V12.7-A5: dynamic DOM lineage of the same subjects at the same instant.
      a5Capture(current, event);
      scheduleSeal(current);
    } else {
      current.phase = 'CLOSED_UNBOUND';
      refreshObserving();
    }
    const capture = current.capture;
    current.capture = null;
    current.frame = null;
    // TRACE's own capture logic. Its failures are TRACE's, never reported to
    // the page's error handlers.
    try { apply(capture, undefined, [event]); } catch (_) {}
  };
  const blurInternal = (current, event) => {
    if (interaction !== current || current.phase !== 'ARMED' || current.frame === null) return;
    let rejected = false;
    try { rejected = apply(current.frame, undefined, [event]) === true; } catch (_) {}
    if (!rejected) return;
    removeInternal(current);
    current.phase = 'CLOSED_UNBOUND';
    refreshObserving();
  };
  const reasonList = current => {
    const out = { __proto__: null };
    const baseline = ['PROPERTY_HANDLER_EXECUTION_UNOBSERVED', 'JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE',
      'APPLICATION_HANDLER_IDENTITY_UNVERIFIED', 'ASYNC_CONTINUATION_NOT_ATTRIBUTED', 'SOURCE_AUTHORITY_UNVERIFIED'];
    for (let i = 0; i < baseline.length; i++) out[baseline[i]] = true;
    const tree = current.tree;
    if (tree !== null) {
      const own = objectKeys(tree.reasons);
      for (let i = 0; i < own.length; i++) out[own[i]] = true;
      if (tree.root.isTrusted !== true) out.SYNTHETIC_ROOT_EVENT = true;
      if (tree.nested) out.ROOT_EVENT_NESTED_DISPATCH = true;
      let rootSeen = false;
      mapForEach(tree.executions, record => {
        if (record.dispatchId === tree.root.dispatchId) rootSeen = true;
        if (record.registrationLinkState !== 'LINKED_EXACT') out[record.registrationLinkState] = true;
        if (record.lifecycleStateAtExecution !== null && record.lifecycleStateAtExecution !== 'ACTIVE') out.LIFECYCLE_UNCERTAIN_AT_EXECUTION = true;
        if (!record.currentTargetInVisiblePath) out.CURRENT_TARGET_OUTSIDE_VISIBLE_PATH = true;
      });
      if (!rootSeen) out.NO_OBSERVED_ROOT_EXECUTION = true;
    }
    if (registryIncomplete) out.REGISTRY_INCOMPLETE = true;
    if (observerError) out.EXECUTION_OBSERVER_ERROR = true;
    if (current.messageOverflow) out.EXECUTION_MESSAGE_LIMIT = true;
    if (current.occurrenceOverflow) out.DISPATCH_OCCURRENCE_LIMIT = true;
    if (current.invocationUnverified) out.UNVERIFIED_LISTENER_INVOCATION = true;
    if (!installedAtDocumentStart) out.INSTALLATION_TIMING_UNVERIFIED = true;
    if (reasons.CROSS_REALM_EVENTTARGET_UNVERIFIED === true) out.CROSS_REALM_EVENTTARGET_UNVERIFIED = true;
    if (reasons.DOCUMENT_RESET_OBSERVED === true) out.DOCUMENT_RESET_OBSERVED = true;
    try { if (frameCountOf !== null && frameCountOf(root) > 0) out.FRAME_EXECUTIONS_NOT_CORRELATED = true; } catch (_) { out.FRAME_EXECUTIONS_NOT_CORRELATED = true; }
    const list = objectKeys(out);
    arraySort(list);
    return list;
  };
  const joinCodes = list => {
    let out = '';
    for (let i = 0; i < list.length; i++) out += (i > 0 ? ',' : '') + list[i];
    return out === '' ? '-' : out;
  };
  const countsOf = current => {
    const tree = current.tree;
    const counts = { __proto__: null, executions: 0, dispatches: 0, rootExecutions: 0, threwExecutions: 0, maxNestingDepth: 0 };
    if (tree === null) return counts;
    counts.executions = tree.executionCount;
    counts.dispatches = tree.dispatchCount;
    mapForEach(tree.executions, record => {
      if (record.dispatchId === tree.root.dispatchId) counts.rootExecutions++;
      if (record.completion === 'THREW') counts.threwExecutions++;
    });
    mapForEach(tree.dispatches, dispatch => { if (dispatch.nestingDepth > counts.maxNestingDepth) counts.maxNestingDepth = dispatch.nestingDepth; });
    return counts;
  };
  const seal = current => {
    if (current.sealPosted) return;
    // Another realm's Document.prototype.open/write can reset this document
    // without passing this closure's hooks. A reset while bound erased the
    // registrations the executions were linked to: invalidate (EPOCH message),
    // never seal (A2-B3-02).
    if (current.phase === 'BOUND') {
      try {
        if (!documentIntact()) { resetEpoch(); if (current.phase === 'BOUND') invalidate(current); }
      } catch (_) { registryIncomplete = true; }
    }
    if (current.phase === 'BOUND' && current.tree !== null) { current.tree.sealed = true; current.phase = 'SEALED'; }
    else if (current.phase === 'ARMED') current.phase = 'CLOSED_UNBOUND';
    removeInternal(current);
    refreshObserving();
    if (current.phase === 'INVALIDATED') return;
    current.sealPosted = true;
    const counts = countsOf(current);
    const bound = current.phase === 'SEALED';
    // V12.7-A3 stream first: the host evaluates it when the A2 SEAL arrives.
    if (bound) {
      // A4 posts only when A3 posted: it describes the same subjects.
      const a3Posted = current.a3 !== undefined && current.a3 !== null && current.a3.state !== 'UNAVAILABLE' && current.tree !== null && channelAvailable;
      try { a3Emit(current); } catch (_) { current.a3 = null; }
      try { a4Emit(current, a3Posted); } catch (_) { current.a4 = null; }
      // V12.7-A5 stream after A4's, also before SEAL.
      try { a5Emit(current); } catch (_) { current.a5 = null; }
      try { a6Emit(current); } catch (_) { current.a6Overflow = true; }
    }
    emit(current, 'SEAL|' + (bound ? current.tree.treeId : 0) + '|' + (bound ? 'SEALED' : 'NOT_BOUND') + '|' +
      (bound ? counts.executions : 0) + '|' + (bound ? counts.dispatches : 0) + '|' + (bound ? counts.rootExecutions : 0) + '|' +
      (bound ? counts.threwExecutions : 0) + '|' + (bound ? counts.maxNestingDepth : 0) + '|' + registrationTotal + '|' +
      joinCodes(reasonList(current)), true);
  };
  const remember = current => {
    mapSet(recentInteractions, current.armId, current);
    if (mapSize(recentInteractions) > 4) {
      let oldest = null;
      mapForEach(recentInteractions, (_, key) => { if (oldest === null) oldest = key; });
      mapDelete(recentInteractions, oldest);
    }
  };

  // ------------------------------------------------- page-visible diagnostics
  const append = (list, value) => { defineProperty(list, list.length, { value, writable: true, enumerable: true, configurable: true }); };
  const summary = () => {
    if (!installedAtDocumentStart) mark('INSTALLATION_TIMING_UNVERIFIED');
    const current = { __proto__: null };
    const own = objectKeys(reasons);
    for (let i = 0; i < own.length; i++) current[own[i]] = true;
    const currentFrameId = frameId();
    if (currentFrameId === 'FRAME_UNVERIFIED' || currentFrameId === 'CROSS_ORIGIN_FRAME_UNSUPPORTED' || currentFrameId === 'FRAME_LIMIT')
      current[currentFrameId] = true;
    if (!executionSupported) current.EXECUTION_OBSERVER_UNAVAILABLE = true;
    const list = objectKeys(current);
    arraySort(list);
    return { schemaVersion: 'trace.event-registration/1',
      eventRegistryCompleteness: !supported ? 'UNVERIFIED' : 'PARTIAL',
      reasons: list, limits, installationTimeMs: installAt,
      registrationCount: registrationTotal, documentEpoch, frameId: currentFrameId };
  };
  const snapshotExecutions = current => {
    const tree = current.tree;
    const out = {
      schemaVersion: 'trace.handler-execution-diagnostic/2', state: current.phase, frameId: frameId(),
      executionCompleteness: 'PARTIAL', documentEpoch,
      rootTrusted: tree === null ? null : tree.root.isTrusted, rootEventType: tree === null ? null : tree.root.eventType,
      selectProof: { supported: selectReady, realmGap: selectRealmGap, hostRealmClean: current.selectHostRealmClean, tainted: current.selectTainted,
        precursor: current.selectGesture === null ? null : current.selectGesture.type,
        ready: current.selectGesture !== null && current.selectGesture.ready,
        inputSeen: current.selectGesture !== null && current.selectGesture.input !== null },
      keyBlurProof: { supported: selectReady, realmGap: selectRealmGap, hostRealmClean: current.selectHostRealmClean,
        tainted: current.keyBlurTainted, taintReason: current.keyBlurTaintReason || null,
        submitPrecursor: current.clickSubmitGesture !== null ? 'click' : current.keySubmitGesture === null ? null : 'Enter',
        submitReady: current.clickSubmitGesture !== null ? current.clickSubmitGesture.ready && !current.clickSubmitGesture.expired :
          current.keySubmitGesture !== null && current.keySubmitGesture.ready,
        blurPrecursor: current.keyBlurGesture === null ? null : 'Tab',
        blurReady: current.keyBlurGesture !== null && current.keyBlurGesture.ready,
        changePrecursor: current.keyChangeGesture === null ? null : current.keyChangeGesture.type,
        changeReady: current.keyChangeGesture !== null && current.keyChangeGesture.ready,
        inputSeen: current.keyChangeGesture !== null && current.keyChangeGesture.input !== null },
      counts: { ...countsOf(current) }, occurrenceCount: current.occurrenceCount,
      rootEventLatestInstance: tree === null ? null : (weakGet(current.occurrences, tree.rootEvent) || {}).instanceId || null,
      limits: executionLimits, reasons: reasonList(current),
      dispatches: [], executions: []
    };
    if (tree === null) return out;
    mapForEach(tree.dispatches, dispatch => {
      const ids = [], kinds = [], tags = [];
      for (let i = 0; i < dispatch.pathVisible; i++) {
        append(ids, mapGet(dispatch.pathIds, i)); append(kinds, mapGet(dispatch.pathKinds, i)); append(tags, mapGet(dispatch.pathTags, i));
      }
      append(out.dispatches, {
        dispatchId: dispatch.dispatchId, eventIdentityId: dispatch.eventIdentityId,
        dispatchInstanceId: dispatch.dispatchInstanceId, role: dispatch.role, parentDispatchId: dispatch.parentDispatchId,
        parentExecutionId: dispatch.parentExecutionId, nestingDepth: dispatch.nestingDepth, eventType: dispatch.eventType,
        isTrusted: dispatch.isTrusted, synthetic: dispatch.synthetic, rawTargetRuntimeId: dispatch.rawTargetRuntimeId,
        rawTargetTag: dispatch.rawTargetTag, rawTargetKind: dispatch.rawTargetKind, eventTargetRuntimeId: dispatch.eventTargetRuntimeId,
        eventPathRuntimeIds: ids, eventPathKinds: kinds, eventPathTags: tags,
        pathDepth: dispatch.pathDepth, pathTruncated: dispatch.pathTruncated, pathObservedAtPhase: dispatch.pathObservedAtPhase });
    });
    mapForEach(tree.executions, record => { append(out.executions, { ...record, frameId: out.frameId }); });
    return out;
  };

  // K5: exact single-statement INLINE handler identity, never a Location patch.
  // Only a host V8 function-entry condition can carry an enter authenticator.
  // The original handler is left intact and the browser invokes it normally.
  const navJsString = uncurry(FunctionPrototype.toString);
  const navJsHtml = typeof root.HTMLElement === 'function' ? root.HTMLElement.prototype : null;
  const navJsHandlers = { __proto__: null,
    click: navJsHtml ? ownDescriptor(navJsHtml, 'onclick') : null,
    change: navJsHtml ? ownDescriptor(navJsHtml, 'onchange') : null };
  const navJsLocation = (() => { try { return root.location; } catch (_) { return null; } })();
  const navJsLocationPrototype = navJsLocation ? getPrototypeOf(navJsLocation) : null;
  const navJsWindowLocation = ownDescriptor(root, 'location');
  const navJsEvent = ownDescriptor(root, 'event');
  const navJsValue = a1selSelectPrototype ? ownDescriptor(a1selSelectPrototype, 'value') : null;
  const navJsDescriptors = { __proto__: null };
  if (navJsLocation) for (const name of ['href', 'assign', 'replace']) navJsDescriptors[name] = ownDescriptor(navJsLocation, name);
  const navJsPlans = new MapCtor();
  let navJsActive = null;
  const navJsAttr = methodOf(ElementPrototype, 'getAttribute');
  const navJsDescriptorSame = (a, b) => !!a && !!b && a.get === b.get && a.set === b.set && a.value === b.value &&
    a.writable === b.writable && a.configurable === b.configurable && a.enumerable === b.enumerable;
  const navJsIntact = () => {
    if (!navJsLocation || !navJsLocationPrototype || !navJsWindowLocation || typeof navJsWindowLocation.get !== 'function' ||
        !navJsDescriptorSame(navJsWindowLocation, ownDescriptor(root, 'location')) ||
        apply(navJsWindowLocation.get, root, []) !== navJsLocation || getPrototypeOf(navJsLocation) !== navJsLocationPrototype) return false;
    for (const name of ['href', 'assign', 'replace'])
      if (!navJsDescriptorSame(navJsDescriptors[name], ownDescriptor(navJsLocation, name))) return false;
    return typeof navJsDescriptors.href?.set === 'function' && typeof navJsDescriptors.assign?.value === 'function' &&
      typeof navJsDescriptors.replace?.value === 'function';
  };
  const navJsPrepare = (armId, auth) => {
    if (!isArmId(armId) || !authentic(auth, 'navjs-prepare|' + armId)) return null;
    const current = mapGet(recentInteractions, armId);
    if (!current || current.phase !== 'ARMED' || !installedAtDocumentStart || !isTopFrame() || !navJsIntact() ||
        !navJsAttr || !a1selDocumentTags || !a1selCollectionLengthOf || !a1selCollectionItem) return null;
    mapClear(navJsPlans);
    navJsActive = null;
    const out = [];
    const pending = new MapCtor();
    try {
      const nodes = apply(a1selDocumentTags, currentDocument(), ['*']);
      const count = a1selCollectionLengthOf(nodes);
      if (!boundedCount(count, 0, 20000)) return null;
      for (let i = 0; i < count; i++) {
        const node = apply(a1selCollectionItem, nodes, [i]);
        if (node === null || node === undefined) return null;
        for (const type of ['click', 'change']) {
          const descriptor = navJsHandlers[type];
          if (!descriptor || typeof descriptor.get !== 'function') continue;
          const handler = apply(descriptor.get, node, []);
          const code = apply(navJsAttr, node, ['on' + type]);
          if (typeof code !== 'string' || code.length > 2048 || typeof handler !== 'function' || out.length >= 512) continue;
          if (navJsString(handler) !== 'function on' + type + '(event) {\n' + code + '\n}') continue;
          const token = randomHex(16);
          if (token === null) return null;
          mapSet(pending, token, { __proto__: null, armId, node, handler, code, type, descriptor });
          append(out, { __proto__: null, token, code, type });
        }
      }
      if (a1selCollectionLengthOf(nodes) !== count) return null;
      mapForEach(pending, (plan, token) => mapSet(navJsPlans, token, plan));
      navJsActive = current;
      return out;
    } catch (_) { mapClear(navJsPlans); return null; }
  };
  const navJsFunction = (armId, token, auth) => {
    if (!isArmId(armId) || !isHex(token, 32) || !authentic(auth, 'navjs-function|' + armId + '|' + token)) return null;
    const plan = mapGet(navJsPlans, token);
    return plan && plan.armId === armId ? plan.handler : null;
  };
  const navJsEnter = (armId, token, auth, operation, path, readReceiver, readThis, readWindow) => {
    try {
      if (!isArmId(armId) || !isHex(token, 32) || typeof operation !== 'string' || typeof path !== 'string' ||
          !authentic(auth, 'navjs-enter|' + armId + '|' + token + '|' + operation + '|' + path)) return false;
      const plan = mapGet(navJsPlans, token), current = mapGet(recentInteractions, armId);
      if (!plan || plan.armId !== armId || !current || interaction !== current || current.phase !== 'BOUND' ||
          !current.tree || current.tree.sealed || current.epoch !== documentEpoch || executionDepth !== 0 ||
          !isTopFrame() || !navJsIntact() || typeof readReceiver !== 'function' || typeof readThis !== 'function' || typeof readWindow !== 'function' ||
          readReceiver() !== navJsLocation || readThis() !== plan.node || readWindow() !== root) return false;
      const event = current.tree.rootEvent;
      if (!navJsEvent || typeof navJsEvent.get !== 'function' || !navJsDescriptorSame(navJsEvent, ownDescriptor(root, 'event')) ||
          apply(navJsEvent.get, root, []) !== event || trustedOf(event) !== true || eventTypeOf(event) !== plan.type ||
          eventTargetOf(event) !== plan.node || eventCurrentTargetOf(event) !== plan.node ||
          !navJsDescriptorSame(plan.descriptor, ownDescriptor(navJsHtml, 'on' + plan.type)) ||
          ownDescriptor(plan.node, 'on' + plan.type) !== undefined ||
          apply(plan.descriptor.get, plan.node, []) !== plan.handler || apply(navJsAttr, plan.node, ['on' + plan.type]) !== plan.code ||
          navJsString(plan.handler) !== 'function on' + plan.type + '(event) {\n' + plan.code + '\n}') return false;
      if (plan.type === 'change') {
        if (!current.selectChange || current.selectChange !== event || !flushSelect() || current.selectTainted || !navJsValue ||
            !navJsDescriptorSame(navJsValue, ownDescriptor(a1selSelectPrototype, 'value'))) return false;
        let holder = plan.node, found = false;
        for (let i = 0; i < 32 && holder; i++, holder = getPrototypeOf(holder)) {
          const valueDescriptor = ownDescriptor(holder, 'value');
          if (valueDescriptor) { found = holder === a1selSelectPrototype && navJsDescriptorSame(valueDescriptor, navJsValue); break; }
        }
        if (!found || typeof navJsValue.get !== 'function' || typeof apply(navJsValue.get, plan.node, []) !== 'string' ||
            !flushSelect() || current.selectTainted ||
            !sameSelection(current.selectGesture.inputState, selection(plan.node))) return false;
      }
      // Dispatched nested/manual calls are independently refused by the browser
      // initiator stack. No additional JS statement exists after this entry.
      // Seal before the navigation can destroy this document; no gap bypass.
      seal(current);
      if (current.phase !== 'SEALED') return false;
      const r = current.tree.root;
      post('TRACENJ1|' + armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch +
        '|1|ENTRY|' + token + '|' + current.tree.treeId + '|' + r.eventIdentityId + '|' + r.dispatchInstanceId + '|' + plan.type + '|1');
    } catch (_) { return false; }
    return false;
  };
  // Delegated navigation: a host-pinned real callback entry and a second V8
  // breakpoint at the assignment. Entry alone never proves the guarded branch.
  const navJqPlans = new MapCtor(), navJqTainted = new WeakMapCtor();
  let navJqObserver = null, navJqFailed = false;
  const navJqProcess = records => {
    if (!records || !boundedCount(records.length, 0, 20000)) { navJqFailed = true; return; }
    for (let i = 0; i < records.length; i++) if (recordTypeOf(records[i]) === 'attributes')
      weakSet(navJqTainted, recordTargetOf(records[i]), true);
  };
  try {
    if (!MutationObserverCtor || !observeMethod || !takeRecordsMethod || !recordTypeOf || !recordTargetOf) throw 0;
    navJqObserver = new MutationObserverCtor(navJqProcess);
    apply(observeMethod, navJqObserver, [currentDocument(), { __proto__: null, subtree: true, attributes: true, attributeFilter: ['data-href'] }]);
  } catch (_) { navJqFailed = true; }
  const navJqData = (object, name) => {
    const d = ownDescriptor(object, name);
    return d && !d.get && !d.set ? d.value : undefined;
  };
  const navJqFunctions = () => {
    const jq = navJqData(root, 'jQuery');
    if (typeof jq !== 'function' || navJqData(root, '$') !== jq) return null;
    const fn = navJqData(jq, 'fn');
    if (!fn || navJqData(navJqData(fn, 'init'), 'prototype') !== fn) return null;
    const events = navJqData(jq, 'event');
    if (!events) return null;
    return { __proto__: null, jquery: jq, init: navJqData(fn, 'init'), data: navJqData(fn, 'data'),
      closest: navJqData(fn, 'closest'), _data: navJqData(jq, '_data'), on: navJqData(fn, 'on'),
      add: navJqData(events, 'add'), dispatch: navJqData(events, 'dispatch') };
  };
  const navJqMatches = methodOf(ElementPrototype, 'matches');
  const navJqEligible = (functions, node) => {
    const events = apply(functions._data, functions.jquery, [currentDocument(), 'events']);
    const clicks = events && navJqData(events, 'click');
    if (!clicks || !boundedCount(clicks.length, 0, 512)) return null;
    const out = [];
    for (let i = 0; i < clicks.length; i++) {
      const item = navJqData(clicks, '' + i), selector = item && navJqData(item, 'selector');
      if (typeof selector !== 'string' || selector.length > 256) return null;
      // Unsupported selectors fail closed for this node rather than execute Sizzle.
      if (apply(navJqMatches, node, [selector])) append(out, item);
    }
    return out;
  };
  const navJqPrepare = (armId, auth) => {
    if (!isArmId(armId) || !authentic(auth, 'navjq-prepare|' + armId)) return null;
    const current = mapGet(recentInteractions, armId);
    if (!current || current.phase !== 'ARMED' || !installedAtDocumentStart || !navJsIntact() || !navJqMatches || navJqFailed) return null;
    try {
      navJqProcess(apply(takeRecordsMethod, navJqObserver, []));
      const functions = navJqFunctions();
      if (!functions || typeof functions._data !== 'function') return null;
      const nodes = apply(a1selDocumentTags, currentDocument(), ['*']), count = a1selCollectionLengthOf(nodes), out = [];
      if (!boundedCount(count, 0, 20000)) return null;
      mapClear(navJqPlans);
      for (let i = 0; i < count; i++) {
        const node = apply(a1selCollectionItem, nodes, [i]), path = apply(navJsAttr, node, ['data-href']);
        if (typeof path !== 'string' || path.length > 256 || weakGet(navJqTainted, node)) continue;
        const handlers = navJqEligible(functions, node);
        if (!handlers || handlers.length !== 1) continue;
        const handler = navJqData(handlers[0], 'handler'), selector = navJqData(handlers[0], 'selector');
        if (typeof handler !== 'function' || !/^\.[A-Za-z][A-Za-z0-9_-]*$/.test(selector)) continue;
        const code = navJsString(handler), token = randomHex(16);
        if (!token || code.length > 2048 || out.length >= 512) return null;
        const handle = apply(functions._data, functions.jquery, [currentDocument(), 'handle']);
        mapSet(navJqPlans, token, { __proto__: null, armId, node, path, handler, selector, code, functions, handle, entered: null });
        append(out, { __proto__: null, token, code, path, node: '' + idOf(node) });
      }
      return out;
    } catch (_) { return null; }
  };
  const navJqFunction = (armId, token, role, auth) => {
    if (!authentic(auth, 'navjq-function|' + armId + '|' + token + '|' + role)) return null;
    const plan = mapGet(navJqPlans, token);
    return plan && plan.armId === armId ? role === 'handler' ? plan.handler : plan.functions[role] : null;
  };
  const navJqCheck = (plan, readThis, readEvent) => {
    const current = mapGet(recentInteractions, plan.armId);
    if (!current || interaction !== current || current.phase !== 'BOUND' || !current.tree || current.tree.sealed ||
        current.epoch !== documentEpoch || executionDepth !== 1 || !navJsIntact() || navJqFailed || !isTopFrame() ||
        typeof readThis !== 'function' || typeof readEvent !== 'function' || readThis() !== plan.node) return null;
    navJqProcess(apply(takeRecordsMethod, navJqObserver, []));
    if (navJqFailed || weakGet(navJqTainted, plan.node) || apply(navJsAttr, plan.node, ['data-href']) !== plan.path) return null;
    const subject = a3Subject(plan.node, currentDocument());
    if (!subject.tracked || !subject.inDocument || subject.parserRepair || subject.moved || subject.changed || subject.limit) return null;
    const functions = navJqFunctions();
    if (!functions) return null;
    for (const role of ['jquery', 'init', 'data', 'closest', '_data', 'on', 'add', 'dispatch']) if (functions[role] !== plan.functions[role]) return null;
    const handlers = navJqEligible(functions, plan.node);
    if (!handlers || handlers.length !== 1 || navJqData(handlers[0], 'handler') !== plan.handler ||
        navJqData(handlers[0], 'selector') !== plan.selector || navJsString(plan.handler) !== plan.code ||
        apply(functions._data, functions.jquery, [currentDocument(), 'handle']) !== plan.handle) return null;
    const event = readEvent(), original = event && navJqData(event, 'originalEvent'), frame = mapGet(executionStack, 0);
    if (original !== current.tree.rootEvent || trustedOf(original) !== true || eventTypeOf(original) !== 'click' ||
        navJqData(event, 'currentTarget') !== plan.node || navJqData(event, 'delegateTarget') !== currentDocument() ||
        !frame || frame.tree !== current.tree || frame.dispatch !== current.tree.root || frame.record.handlerRuntimeId !== idOf(plan.handle) ||
        frame.record.registrationLinkState !== 'LINKED_EXACT' || eventCurrentTargetOf(original) !== currentDocument()) return null;
    let target = eventTargetOf(original), found = false;
    for (let i = 0; i < 64 && target; i++, target = parentNodeOf(target)) if (target === plan.node) { found = true; break; }
    return found ? current : null;
  };
  const navJqWitness = (armId, token, auth, stage, readThis, readEvent, readHref, readWindow) => {
    if (!authentic(auth, 'navjq-' + stage + '|' + armId + '|' + token)) return false;
    try {
      const plan = mapGet(navJqPlans, token);
      if (!plan || plan.armId !== armId) return false;
      const current = navJqCheck(plan, readThis, readEvent);
      if (!current) return false;
      if (stage === 'entry') { if (plan.entered !== null) return false; plan.entered = current.tree; return false; }
      if (stage !== 'assign' || plan.entered !== current.tree || typeof readHref !== 'function' || readHref() !== plan.path ||
          typeof readWindow !== 'function' || readWindow() !== root) return false;
      seal(current);
      if (current.phase !== 'SEALED') return false;
      const r = current.tree.root;
      post('TRACENJ1|' + armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch +
        '|1|ENTRY|' + token + '|' + current.tree.treeId + '|' + r.eventIdentityId + '|' + r.dispatchInstanceId + '|click|1');
    } catch (_) { return false; }
    return false;
  };
  const navJsGuard = () => {
    const current = navJsActive;
    // This root capture listener already ran before the inline entry/seal.
    // Any later capture is another occurrence, including a reused Event object.
    if (!current || !current.tree || current.phase !== 'SEALED') return;
    post('TRACENJ1|' + current.armId + '|' + current.armKey + '|' + documentInstance + '|' + current.epoch + '|2|CANCEL');
    navJsActive = null;
  };
  try { apply(nativeAdd, root, ['click', navJsGuard, true]); apply(nativeAdd, root, ['change', navJsGuard, true]); } catch (_) {}

  const api = {
    navJsPrepare(armId, auth) { return navJsPrepare(armId, auth); },
    navJqPrepare(armId, auth) { return navJqPrepare(armId, auth); },
    navJqFunction(armId, token, role, auth) { return navJqFunction(armId, token, role, auth); },
    navJqWitness(armId, token, auth, stage, readThis, readEvent, readHref, readWindow) { return navJqWitness(armId, token, auth, stage, readThis, readEvent, readHref, readWindow); },
    navJsFunction(armId, token, auth) { return navJsFunction(armId, token, auth); },
    navJsEnter(armId, token, auth, operation, path, readReceiver, readThis, readWindow) { return navJsEnter(armId, token, auth, operation, path, readReceiver, readThis, readWindow); },
    executionM2(policyJson, hash, auth) {
      if (a3M2Policy !== null || a3State !== 'RUNNING' || !installedAtDocumentStart || a3Tracked > 3 ||
          typeof policyJson !== 'string' || policyJson.length > 4194304 || !isHex(hash, 64) ||
          !authentic(auth, 'm2|' + hash) || a3Digest(policyJson) !== hash) return false;
      const policy = jsonParse(policyJson);
      if (!isHex(policy.snapshotSha256, 64) || policy.inline.length > 20000 || policy.external.length > 512) return false;
      a3M2Policy = policy;
      a3M2Snapshot = policy.snapshotSha256;
      if (policy.shadow === true) { a3Stop('ENDED', 'A3_SHADOW_ROOT_UNPROVEN'); a4Start(); a5Start(); return true; }
      for (let i = 0; i < policy.inline.length; i++) mapSet(a3M2Inline, policy.inline[i].hash, policy.inline[i]);
      for (let i = 0; i < policy.external.length; i++) mapSet(a3M2External, '/' + policy.external[i].path, policy.external[i]);
      return true;
    },
    summary,
    snapshot() {
      const current = summary();
      const list = [];
      mapForEach(registrations, record => { append(list, { ...record, frameId: current.frameId }); });
      return { ...current, registrations: list };
    },
    // Called by TRACE's NEXT INTERACTION script: parks its capture and frame
    // listeners for the arm with this id. Staging grants nothing; only an
    // authenticated arm installs them.
    executionStage(armId, capture, frame) {
      if (!isArmId(armId) || typeof capture !== 'function' || typeof frame !== 'function') return false;
      staged = { __proto__: null, armId, capture, frame };
      return true;
    },
    // Host only: auth = HMAC(capability, "arm|armId|armKey|trusted|eventType").
    // Returns an acknowledgement the host verifies with its own HMAC.
    executionArm(armId, armKey, auth, requireTrusted, eventType, selectRealmAuth) {
      if (capabilityKey === null || documentInstance === null) return 'REFUSED|AUTHORITY_UNAVAILABLE';
      if (!isArmId(armId) || !isHex(armKey, 64) || typeof requireTrusted !== 'boolean' || safeType(eventType) === null) return 'REFUSED|MALFORMED';
      if (!authentic(auth, 'arm|' + armId + '|' + armKey + '|' + (requireTrusted ? '1' : '0') + '|' + eventType)) return 'REFUSED|AUTH';
      if (mapHas(usedArmIds, armId)) return 'REFUSED|REPLAY';
      if (!supported || !eventApiReady || nativeAdd === null) return 'REFUSED|EVENT_API_UNAVAILABLE';
      if (staged === null || staged.armId !== armId) return 'REFUSED|NOT_STAGED';
      mapSet(usedArmIds, armId, ++usedArmCount);
      if (!documentIntact()) resetEpoch();
      const previous = interaction;
      if (previous !== null) { removeInternal(previous); if (previous.phase === 'ARMED' || previous.phase === 'BOUND') previous.phase = 'REPLACED'; }
      const current = { __proto__: null, armId, armKey, requireTrusted, eventType, epoch: documentEpoch,
        interactionId: ++interactionSequence, phase: 'ARMED', tree: null, treeCount: 0, messageCount: 0, messageOverflow: false,
        occurrences: new WeakMapCtor(), eventIds: new WeakMapCtor(), eventCount: 0, occurrenceCount: 0, occurrenceOverflow: false,
        invocationUnverified: false,
        a6: new MapCtor(), a6Count: 0, a6Overflow: false,
        sealPosted: false, listening: false, capture: staged.capture, frame: staged.frame, onCapture: null, onBlur: null,
        captureTarget: currentDocument(), selectGesture: null, selectChange: null,
        selectHostRealmClean: typeof selectRealmAuth === 'string' && authentic(selectRealmAuth, 'select-realms|' + armId + '|' + armKey),
        keySubmitGesture: null, clickSubmitGesture: null, submitEvent: null,
        keyBlurGesture: null, blurEvent: null,
        keyChangeGesture: null, keyChangeEvent: null, keyCommitGesture: null, keyUpEvent: null,
        keyNavGesture: null,
        keyBlurTainted: false, keySuppressClick: false, keyPendingMessages: null };
      selectBaseline(current);
      keyBlurBaseline(current);
      staged = null;
      current.onCapture = function (event) { captureInternal(current, event); };
      current.onBlur = function (event) { blurInternal(current, event); };
      // Document capture, as the V10 listener always was; window blur reveals a
      // click that moved focus into a frame.
      try {
        if (eventType === 'interaction') {
          apply(nativeAdd, current.captureTarget, ['click', current.onCapture, true]);
          apply(nativeAdd, current.captureTarget, ['change', current.onCapture, true]);
          apply(nativeAdd, current.captureTarget, ['submit', current.onCapture, true]);
          apply(nativeAdd, current.captureTarget, ['blur', current.onCapture, true]);
          apply(nativeAdd, current.captureTarget, ['keyup', current.onCapture, true]);
        } else apply(nativeAdd, current.captureTarget, [eventType, current.onCapture, true]);
        current.listening = true;
      }
      catch (_) { return 'REFUSED|LISTENER'; }
      try { apply(nativeAdd, root, ['blur', current.onBlur, true]); } catch (_) {}
      interaction = current;
      remember(current);
      refreshObserving();
      const flagText = (isTopFrame() ? 'T' : 't') + (executionSupported ? 'X' : 'x') + (channelAvailable ? 'C' : 'c') +
        (probeReady && sentinelDocument !== null ? 'E' : 'e');
      const ackMac = mac('ack|' + armId + '|' + armKey + '|' + documentInstance + '|' + documentEpoch + '|' + flagText);
      return ackMac === null ? 'REFUSED|AUTHORITY_UNAVAILABLE' : 'ACK|' + documentInstance + '|' + documentEpoch + '|' + flagText + '|' + ackMac;
    },
    // Host only. Seals after the dispatch completed and posts the SEAL message.
    executionSeal(armId, auth) {
      if (!isArmId(armId) || !authentic(auth, 'seal|' + armId)) return 'REFUSED';
      const current = mapGet(recentInteractions, armId);
      if (current === undefined) return 'UNAVAILABLE';
      seal(current);
      return current.phase;
    },
    // Host only. Removes TRACE's listeners for this arm.
    executionDisarm(armId, auth) {
      if (!isArmId(armId) || !authentic(auth, 'disarm|' + armId)) return 'REFUSED';
      if (staged !== null && staged.armId === armId) staged = null;
      const current = mapGet(recentInteractions, armId);
      if (current === undefined) return 'UNAVAILABLE';
      removeInternal(current);
      if (current.phase === 'ARMED' || current.phase === 'BOUND') current.phase = 'DISARMED';
      if (interaction === current) interaction = null;
      if (navJsActive === current) navJsActive = null;
      refreshObserving();
      return 'DISARMED';
    },
    // V12.7-A5: called only by TRACE's V8 breakpoint conditions, immediately before
    // an analyzed DOM operation. Grants nothing without a token the host issued.
    a5Site(token, kind, receiver) { return a5Site(token, kind, receiver); },
    // A6: the host's V8 condition binds only the next native fetch invocation.
    a6Site(token, read) { return a6Site(token, read); },
    // Host testbed only: a JSON diagnostic of one interaction with opaque ids and
    // visible structural tags. It is never authority.
    executionSnapshot(armId, auth) {
      if (!isArmId(armId) || !authentic(auth, 'snapshot|' + armId)) return null;
      const current = mapGet(recentInteractions, armId);
      return current === undefined ? null : jsonStringify(snapshotExecutions(current));
    }
  };
  defineProperty(root, '__traceEventRegistryV2', { configurable: false, value: freeze(api) });
})();
