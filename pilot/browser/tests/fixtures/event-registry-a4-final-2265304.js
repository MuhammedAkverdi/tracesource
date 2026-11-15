// TRACE V12.7-A1/A2 (A2 FIX1). Runs at WebView2 document creation, before any
// page script. A1 inventories native registrations. A2 observes which registered
// native listener the browser actually invoked for one host-armed interaction.
// A3 proves which elements the HTML parser inserted before any page script and
// reports the bound node's structure for the host's template-origin decision.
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
  // Window gets a sentinel only for the root type. A window listener for other
  // types can change browser behavior (unload blocks the back/forward cache,
  // devicemotion starts sensors). Other types use per-target sentinels, and
  // their dispatches are never root authority. Another arm type fails closed.
  const WINDOW_SENTINEL_TYPE = 'click';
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
    if (current.phase === 'BOUND' || type === current.eventType) emitOccurrence(current, occurrence);
  };
  // One shared listener: the browser deduplicates it per (target, type, capture),
  // so re-adding after a document reset never creates a second observer.
  const occurrenceSentinel = event => { try { observeOccurrence(event, eventCurrentTargetOf(event)); } catch (_) { observerFailed(); } };
  const ensureDispatchSentinel = type => {
    if (!executionSupported || type !== WINDOW_SENTINEL_TYPE || mapHas(dispatchSentinels, type)) return;
    let early = false;
    try { apply(nativeAdd, root, [type, occurrenceSentinel, SENTINEL_OPTIONS]); early = installedAtDocumentStart; } catch (_) {}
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
  const qualifies = (current, event) => eventTypeOf(event) === current.eventType &&
    (!current.requireTrusted || trustedOf(event) === true);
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
    ensureTargetSentinel(currentDocument(), 'click');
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
    ensureTargetSentinel(currentDocument(), 'click');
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
  // HTML parser of this document before any page script could have run.
  //
  // It is created here, before parsing and before any page script, and observes
  // the whole document. Every page script needs a vector the parser must first
  // insert (a script element, an inline event handler, a javascript: URL, a
  // nested browsing context, contenteditable or a declarative shadow root). Records
  // are delivered in mutation order, so every element inserted before the first
  // vector record was inserted by the parser. At the first vector the observer is
  // disconnected, so no page MutationObserver or microtask ever runs with it.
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
    applet: true, portal: true, fencedframe: true, set: true, animate: true, animatemotion: true, animatetransform: true });
  const a3Nodes = new WeakMapCtor();
  let a3State = 'UNAVAILABLE';
  let a3Reason = 'A3_OBSERVER_NOT_STARTED';
  let a3Observer = null;
  let a3Tracked = 0;
  let a3Chars = 0;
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
    let vector = A3_VECTOR_TAGS[lower] === true;
    const map = attributesOf(element);
    const count = namedLengthOf(map);
    let attrs = count + ':';
    for (let i = 0; i < count; i++) {
      const attr = apply(namedItemMethod, map, [i]);
      const name = attrNameOf(attr);
      const value = attrValueOf(attr);
      attrs += name.length + ':' + name + value.length + ':' + value;
      if (!vector && (startsWithLower(name, 'on') || startsWithLower(name, 'contenteditable') ||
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
    weakSet(a3Nodes, element, { __proto__: null, parent, inserts: 1, removed: false, attrs: inspected.attrs, mutated: false, late: false });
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
    const total = records.length;
    for (let r = 0; r < total; r++) {
      const record = records[r];
      const type = recordTypeOf(record);
      const running = a3State === 'RUNNING';
      if (type === 'attributes') {
        const tracked = weakGet(a3Nodes, recordTargetOf(record));
        if (tracked !== undefined) tracked.mutated = true;
        if (running) a3Stop('ENDED', 'A3_ATTRIBUTE_MUTATION_DURING_PARSE');
        continue;
      }
      if (type !== 'childList') continue;
      const removed = recordRemovedOf(record);
      const removedCount = nodeListLengthOf(removed);
      for (let i = 0; i < removedCount; i++) {
        const tracked = weakGet(a3Nodes, a3Item(removed, i));
        if (tracked === undefined) continue;
        if (a3State === 'RUNNING') tracked.removed = true; else tracked.late = true;
      }
      const added = recordAddedOf(record);
      const addedCount = nodeListLengthOf(added);
      const target = recordTargetOf(record);
      for (let i = 0; i < addedCount; i++) {
        const node = a3Item(added, i);
        if (nodeTypeOf(node) !== 1) continue;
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
    if (a3State !== 'RUNNING') a4Start();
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
      apply(observeMethod, a3Observer, [currentDocument(), { __proto__: null, childList: true, subtree: true, attributes: true }]);
      a3State = 'RUNNING';
      a3Reason = '-';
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
    const subject = { __proto__: null, tag, html, inDocument, tracked: tracked !== undefined,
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
  const a3Capture = (current, event) => {
    const facts = { __proto__: null, state: a3State, reason: a3Reason, epoch: documentEpoch, error: false, count: 0, subjects: new MapCtor() };
    current.a3 = facts;
    try {
      const path = composedPathOf(event);
      let node = null;
      for (let i = 0; i < path.length; i++) { if (!hiddenFromDocument(path[i])) { node = path[i]; break; } }
      const doc = currentDocument();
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
    let total = 0;
    for (let level = 0; level < facts.count; level++) {
      const s = mapGet(facts.subjects, level);
      send('NODE|' + level + '|' + (s.tag === null ? '-' : s.tag) + '|' + flag(s.html) + '|' + flag(s.inDocument) + '|' + flag(s.tracked) + '|' +
        flag(s.parserRepair) + '|' + flag(s.moved) + '|' + flag(s.changed) + '|' + flag(s.limit) + '|' + s.count + '|' + s.runtimeId);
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
  // TRACE's NEXT INTERACTION listeners are installed here with the native
  // EventTarget method captured at document start. They never pass through a page
  // or framework patch, are never recorded and are never wrapped; they are known
  // only by private closure identity.
  const removeInternal = current => {
    if (!current.listening) return;
    current.listening = false;
    try { apply(nativeRemove, current.captureTarget, [current.eventType, current.onCapture, true]); } catch (_) {}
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
    if (type !== current.eventType || currentTarget !== current.captureTarget || (phase !== 1 && phase !== 2)) return;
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
      if (tree.root.dispatchInstanceId === 0 || mapGet(dispatchSentinels, current.eventType) !== true ||
          targetSentinelFailed || sentinelOrderUnverified)
        treeReason(current, tree, 'UNVERIFIED_EARLY_SENTINEL');
      current.phase = 'BOUND';
      refreshObserving();
      emit(current, 'BIND|' + tree.treeId + '|' + tree.root.dispatchId + '|' + current.eventType + '|' + trustedCode(trusted) + '|' + phase + '|' + tree.root.eventIdentityId + '|' + tree.root.dispatchInstanceId, false);
      // V12.7-A3: the bound node's structure, before any application listener of this click.
      a3Capture(current, event);
      // V12.7-A4: attribute lineage of the same subjects at the same instant.
      a4Capture(current, event);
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

  const api = {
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
    executionArm(armId, armKey, auth, requireTrusted, eventType) {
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
        sealPosted: false, listening: false, capture: staged.capture, frame: staged.frame, onCapture: null, onBlur: null,
        captureTarget: currentDocument() };
      staged = null;
      current.onCapture = function (event) { captureInternal(current, event); };
      current.onBlur = function (event) { blurInternal(current, event); };
      // Document capture, as the V10 listener always was; window blur reveals a
      // click that moved focus into a frame.
      try { apply(nativeAdd, current.captureTarget, [eventType, current.onCapture, true]); current.listening = true; }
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
      refreshObserving();
      return 'DISARMED';
    },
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
