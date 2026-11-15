// TRACE V12.7-A1. Runs at WebView2 document creation, before page scripts.
// Runtime observations are never source or handler-execution authority.
(() => {
  'use strict';
  const root = globalThis;
  if (root.__traceEventRegistryV2) return;
  try {
    if (root.top !== root && root.top.location.origin !== root.location.origin) return;
  } catch (_) { return; } // Cross-origin frames retain the browser security boundary.
  const limits = Object.freeze({ registrations: 20000, selector: 256, frames: 32 });
  const records = [];
  const reasons = new Set(['PROPERTY_HANDLER_UNOBSERVED', 'UNKNOWN_REGISTRATION_PATHS',
    'JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE',
    'SOURCE_LOCATION_UNAVAILABLE']);
  const objectIds = new WeakMap();
  const nativeKeys = new WeakMap();
  const unknownNativeKeys = new WeakMap();
  let nextObject = 0;
  let sequence = 0;
  let installAt = 0;
  let supported = true;
  const installedAtDocumentStart = root.document?.readyState === 'loading';

  const mark = reason => { reasons.add(reason); };
  const identity = value => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return null;
    let id = objectIds.get(value);
    if (!id) { id = ++nextObject; objectIds.set(value, id); }
    return id;
  };
  const ElementType = root.Element;
  const category = target => target === root ? 'WINDOW' : target === root.document ? 'DOCUMENT' :
    ElementType && target instanceof ElementType ? 'ELEMENT' : 'OTHER_EVENT_TARGET';
  const sensitive = /(?:\d|password|token|secret|account|card|iban|auth|session)/i;
  const safeEvent = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9:_-]{0,63}$/.test(value) &&
    !sensitive.test(value) ? value : null;
  const add = fields => {
    if (records.length >= limits.registrations) { mark('REGISTRY_OVERFLOW'); return null; }
    const record = {
      registrationId: ++sequence, registrationSequence: sequence,
      staticCorrelationState: 'SOURCE_AUTHORITY_UNVERIFIED', sourceAuthority: 'UNVERIFIED',
      activeState: fields.once ? 'UNVERIFIED_ONCE_LIFECYCLE' : 'ACTIVE',
      ...fields, sourceLine: null, sourceColumn: null,
      sourceUrlHash: null
    };
    records.push(record);
    return record;
  };
  const flags = options => {
    if (typeof options === 'boolean') return { capture: options, passive: false, once: false, signal: false };
    if (options == null) return { capture: false, passive: false, once: false, signal: false };
    // Any object can be a Proxy or can change after the native call. Inspecting
    // it here would repeat application getters/traps and could invent authority.
    mark('OPTIONS_FLAGS_UNVERIFIED');
    return { capture: null, passive: null, once: null, signal: null };
  };

  try {
    const proto = root.EventTarget && root.EventTarget.prototype;
    if (!proto || typeof proto.addEventListener !== 'function' || typeof proto.removeEventListener !== 'function') throw Error('missing EventTarget');
    const originalAdd = proto.addEventListener;
    const originalRemove = proto.removeEventListener;
    const getKeys = target => { let keys = nativeKeys.get(target); if (!keys) { keys = new Map(); nativeKeys.set(target, keys); } return keys; };
    const getUnknownKeys = target => { let keys = unknownNativeKeys.get(target); if (!keys) { keys = new Set(); unknownNativeKeys.set(target, keys); } return keys; };
    proto.addEventListener = function(type, handler, options) {
      const result = Reflect.apply(originalAdd, this, arguments);
      try {
      const eventType = safeEvent(type);
      if (!eventType || (typeof handler !== 'function' && (handler === null || typeof handler !== 'object'))) {
        mark('NATIVE_REGISTRATION_UNSUPPORTED'); return result;
      }
      const parsed = flags(options);
      const listenerKey = eventType + ':' + identity(handler);
      const key = listenerKey + ':' + parsed.capture;
      const keys = getKeys(this);
      const old = parsed.capture === null ? null : keys.get(key);
      if (old && old.activeState === 'ACTIVE') {
        if (old.once) { old.activeState = 'UNVERIFIED_ONCE_LIFECYCLE'; mark('NATIVE_ONCE_READD_UNVERIFIED'); }
        if (old.signal) { old.activeState = 'UNVERIFIED_SIGNAL_LIFECYCLE'; mark('NATIVE_SIGNAL_READD_UNVERIFIED'); }
        return result; // Browser deduplicates an active listener.
      }
      const uncertainDuplicate = parsed.capture !== null &&
        (unknownNativeKeys.get(this)?.has(listenerKey) || (old && old.activeState !== 'INACTIVE'));
      const record = add({ eventType, mechanism: 'NATIVE_ADD_EVENT_LISTENER', bindingKind: 'DIRECT',
        targetCategory: category(this), targetRuntimeId: identity(this), handlerRuntimeId: identity(handler),
        capture: parsed.capture, passive: parsed.passive, once: parsed.once, signal: parsed.signal,
        delegatedSelector: null,
        delegateRootRuntimeId: null, namespace: null,
        ...(parsed.capture === null ? { activeState: 'UNVERIFIED_OPTIONS' } :
          uncertainDuplicate ? { activeState: 'UNVERIFIED_DUPLICATE_LIFECYCLE' } : {}) });
      if (record && parsed.capture === null) getUnknownKeys(this).add(listenerKey);
      if (record && parsed.capture !== null) keys.set(key, record);
      } catch (_) { mark('NATIVE_OBSERVER_ERROR'); }
      return result;
    };
    proto.removeEventListener = function(type, handler, options) {
      const result = Reflect.apply(originalRemove, this, arguments);
      try {
      const eventType = safeEvent(type);
      if (eventType && handler && (typeof handler === 'object' || typeof handler === 'function')) {
        const parsed = flags(options);
        const keys = nativeKeys.get(this);
        if (parsed.capture === null) {
          const handlerId = identity(handler);
          for (const record of keys?.values() || [])
            if (record.eventType === eventType && record.handlerRuntimeId === handlerId && record.activeState === 'ACTIVE')
              record.activeState = 'UNVERIFIED_REMOVAL';
        } else {
          const key = eventType + ':' + identity(handler) + ':' + parsed.capture;
          const record = keys?.get(key);
          if (record) record.activeState = 'INACTIVE';
        }
      }
      } catch (_) { mark('NATIVE_REMOVAL_OBSERVER_ERROR'); }
      return result;
    };
  } catch (_) { supported = false; mark('NATIVE_HOOK_INSTALL_FAILED'); }

  // A global assignment supplies an arbitrary value. Even reflection on that
  // value can run Proxy traps, so do not intercept either jQuery global or
  // inspect its value. Native EventTarget calls remain observable; jQuery
  // selectors, namespaces and per-handler registrations remain unverified.

  // Property handlers and inline attributes are deliberately not patched: Chromium
  // exposes no single safe registration hook for all event-handler IDL properties.
  installAt = root.performance?.now?.() ?? 0;
  const frameId = () => {
    try {
      let current = root;
      const path = [];
      while (current !== current.top) {
        if (path.length >= limits.frames) return 'FRAME_LIMIT';
        const parent = current.parent;
        if (parent.location.origin !== current.location.origin) return 'CROSS_ORIGIN_FRAME_UNSUPPORTED';
        let index = -1;
        const siblings = parent.frames.length;
        for (let i = 0; i < Math.min(siblings, limits.frames); i++)
          if (parent.frames[i] === current) { index = i; break; }
        if (index < 0) return siblings > limits.frames ? 'FRAME_LIMIT' : 'FRAME_UNVERIFIED';
        path.unshift(index);
        current = parent;
      }
      return path.length ? 'top/' + path.join('/') : 'top';
    } catch (_) { return 'CROSS_ORIGIN_FRAME_UNSUPPORTED'; }
  };
  Object.defineProperty(root, '__traceEventRegistryV2', {
    configurable: false, value: Object.freeze({
      summary() {
        if (!installedAtDocumentStart) mark('INSTALLATION_TIMING_UNVERIFIED');
        const currentReasons = new Set(reasons);
        const currentFrameId = frameId();
        if (currentFrameId.endsWith('UNVERIFIED') || currentFrameId === 'CROSS_ORIGIN_FRAME_UNSUPPORTED' || currentFrameId === 'FRAME_LIMIT')
          currentReasons.add(currentFrameId);
        return { schemaVersion: 'trace.event-registration/1',
          eventRegistryCompleteness: !supported ? 'UNVERIFIED' : 'PARTIAL',
          reasons: [...currentReasons].sort(), limits, installationTimeMs: installAt,
          registrationCount: records.length, frameId: currentFrameId };
      },
      snapshot() {
        const summary = this.summary();
        return {
          ...summary,
          registrations: records.map(record => ({ ...record, frameId: summary.frameId }))
        };
      }
    })
  });
})();
