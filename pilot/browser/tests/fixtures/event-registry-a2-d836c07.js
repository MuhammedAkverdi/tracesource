// TRACE V12.7-A1/A2. Runs at WebView2 document creation, before page scripts.
// A1 inventories native registrations. A2 observes which registered native
// listener the browser actually invoked for one armed interaction. Neither is
// source, jQuery-callback or application-handler authority.
(() => {
  'use strict';
  const root = globalThis;
  if (root.__traceEventRegistryV2) return;
  try {
    if (root.top !== root && root.top.location.origin !== root.location.origin) return;
  } catch (_) { return; } // Cross-origin frames retain the browser security boundary.
  const limits = Object.freeze({ registrations: 20000, selector: 256, frames: 32 });
  const executionLimits = Object.freeze({ executions: 4096, dispatches: 64, nestingDepth: 8, pathDepth: 64 });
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

  // A2 intrinsics are captured before any page script can replace them. The
  // execution path never calls Reflect, WeakMap, Map, Array, RegExp, Event or
  // timer functions that a page installs later.
  const apply = Reflect.apply;
  const ownDescriptor = Object.getOwnPropertyDescriptor;
  const WeakMapCtor = WeakMap;
  const weakGet = WeakMap.prototype.get;
  const weakSet = WeakMap.prototype.set;
  const weakSetHas = WeakSet.prototype.has;
  const weakSetAdd = WeakSet.prototype.add;
  const mapGet = Map.prototype.get;
  const mapForEach = Map.prototype.forEach;
  const arrayPush = Array.prototype.push;
  const arraySort = Array.prototype.sort;
  const isArray = Array.isArray;
  const objectKeys = Object.keys;
  const regexTest = RegExp.prototype.test;
  const timer = typeof root.setTimeout === 'function' ? root.setTimeout : null;
  const accessor = (proto, name) => {
    const descriptor = proto ? ownDescriptor(proto, name) : undefined;
    return descriptor && typeof descriptor.get === 'function' ? descriptor.get : null;
  };
  const eventApi = (() => {
    try {
      const proto = root.Event && root.Event.prototype;
      const api = { type: accessor(proto, 'type'), phase: accessor(proto, 'eventPhase'), target: accessor(proto, 'target'),
        currentTarget: accessor(proto, 'currentTarget'), composedPath: proto && proto.composedPath,
        trusted: accessor(proto, 'isTrusted'), nodeType: accessor(root.Node && root.Node.prototype, 'nodeType'),
        localName: accessor(root.Element && root.Element.prototype, 'localName') };
      return api.type && api.phase && api.target && api.currentTarget && typeof api.composedPath === 'function' ? api : null;
    } catch (_) { return null; }
  })();
  // Wrapping is disabled after a late install: listeners registered before the
  // hook would then not deduplicate against TRACE wrappers.
  const executionSupported = eventApi !== null && installedAtDocumentStart;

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
  const eventPattern = /^[A-Za-z][A-Za-z0-9:_-]{0,63}$/;
  const safeEvent = value => typeof value === 'string' && eventPattern.test(value) &&
    !sensitive.test(value) ? value : null;
  const add = fields => {
    if (records.length >= limits.registrations) { mark('REGISTRY_OVERFLOW'); registryIncomplete = true; return null; }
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

  // ------------------------------------------------------------------ A2 state
  // target -> Map(eventType -> Map(handlerRuntimeId -> A1 records)). Only
  // registrations A1 retained can be linked to an execution.
  const linkIndex = new WeakMap();
  const internalListeners = new WeakSet();
  const wrappers = new WeakMap();
  let registryIncomplete = false;
  let interaction = null;
  let interactionSequence = 0;
  let observing = false;
  let observerError = false;
  let executionDepth = 0;
  const executionStack = [];
  const limitSink = { completion: null };
  const PHASES = ['NONE', 'CAPTURING', 'AT_TARGET', 'BUBBLING'];
  const tokenPattern = /^[A-Za-z0-9-]{16,80}$/;
  const tagPattern = /^[a-z][a-z0-9-]{0,31}$/;

  const refreshObserving = () => {
    observing = interaction !== null && (interaction.phase === 'ARMED' || interaction.phase === 'BOUND');
  };
  const idOf = value => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return null;
    let id = apply(weakGet, objectIds, [value]);
    if (id === undefined) { id = ++nextObject; apply(weakSet, objectIds, [value, id]); }
    return id;
  };
  const push = (list, value) => { apply(arrayPush, list, [value]); };
  const treeReason = (tree, reason) => { tree.reasons[reason] = true; };
  const safeType = value => typeof value === 'string' && apply(regexTest, eventPattern, [value]) &&
    !apply(regexTest, sensitive, [value]) ? value : null;
  const trustedOf = event => {
    try {
      const own = ownDescriptor(event, 'isTrusted');
      const getter = own && typeof own.get === 'function' ? own.get : eventApi.trusted;
      return getter ? apply(getter, event, []) === true : null;
    } catch (_) { return null; }
  };
  const kindOf = node => {
    if (node === root) return 'WINDOW';
    try {
      const type = eventApi.nodeType ? apply(eventApi.nodeType, node, []) : 0;
      return type === 1 ? 'ELEMENT' : type === 9 ? 'DOCUMENT' : type === 11 ? 'DOCUMENT_FRAGMENT' : 'OTHER_EVENT_TARGET';
    } catch (_) { return 'OTHER_EVENT_TARGET'; }
  };
  const tagOf = node => {
    try {
      const name = eventApi.localName ? apply(eventApi.localName, node, []) : null;
      return typeof name === 'string' && apply(regexTest, tagPattern, [name]) ? name : null;
    } catch (_) { return null; }
  };

  // One dispatch of one Event object. The composed path is read with the native
  // getter at first observation; closed shadow content stays invisible.
  const newDispatch = (tree, event, parentFrame) => {
    const trusted = trustedOf(event);
    const dispatch = {
      dispatchId: tree.dispatches.length + 1, role: parentFrame ? 'CHILD' : 'ROOT',
      parentDispatchId: parentFrame ? parentFrame.dispatch.dispatchId : null,
      parentExecutionId: parentFrame ? parentFrame.record.executionId : null,
      nestingDepth: parentFrame ? parentFrame.dispatch.nestingDepth + 1 : 0,
      eventType: safeType(apply(eventApi.type, event, [])), isTrusted: trusted, synthetic: trusted !== true,
      rawTargetRuntimeId: null, rawTargetTag: null, rawTargetKind: null, eventTargetRuntimeId: null,
      eventPathRuntimeIds: [], eventPathKinds: [], eventPathTags: [], pathDepth: 0, pathTruncated: false,
      pathObservedAtPhase: PHASES[apply(eventApi.phase, event, [])] || 'NONE', tree, limited: false
    };
    try {
      const path = apply(eventApi.composedPath, event, []);
      const length = path.length;
      const visible = length < executionLimits.pathDepth ? length : executionLimits.pathDepth;
      for (let i = 0; i < visible; i++) {
        push(dispatch.eventPathRuntimeIds, idOf(path[i]));
        const kind = kindOf(path[i]);
        push(dispatch.eventPathKinds, kind);
        push(dispatch.eventPathTags, kind === 'ELEMENT' ? tagOf(path[i]) : null);
      }
      dispatch.pathDepth = length;
      if (length > executionLimits.pathDepth) { dispatch.pathTruncated = true; treeReason(tree, 'EVENT_PATH_LIMIT'); }
      if (length > 0) {
        dispatch.rawTargetRuntimeId = idOf(path[0]);
        dispatch.rawTargetKind = kindOf(path[0]);
        dispatch.rawTargetTag = dispatch.rawTargetKind === 'ELEMENT' ? tagOf(path[0]) : null;
      }
      dispatch.eventTargetRuntimeId = idOf(apply(eventApi.target, event, []));
      if (dispatch.role === 'ROOT') {
        let relevant = 0;
        for (let i = 0; i < visible; i++) {
          const byType = apply(weakGet, linkIndex, [path[i]]);
          const byHandler = byType === undefined ? undefined : apply(mapGet, byType, [apply(eventApi.type, event, [])]);
          if (byHandler !== undefined) apply(mapForEach, byHandler, [list => {
            for (let j = 0; j < list.length; j++) if (list[j].activeState === 'ACTIVE') relevant++;
          }]);
        }
        tree.relevantActiveRegistrations = relevant;
      }
    } catch (_) { treeReason(tree, 'EVENT_PATH_UNVERIFIED'); }
    push(tree.dispatches, dispatch);
    apply(weakSet, tree.dispatchByEvent, [event, dispatch]);
    return dispatch;
  };
  const newTree = (current, event) => {
    const tree = { interactionId: current.interactionId, rootEvent: event, root: null, dispatches: [], executions: [],
      dispatchByEvent: new WeakMapCtor(), reasons: { __proto__: null }, sealed: false, relevantActiveRegistrations: 0 };
    tree.root = newDispatch(tree, event, null);
    return tree;
  };
  const limitedDispatch = (tree, event) => {
    const dispatch = { limited: true, tree };
    apply(weakSet, tree.dispatchByEvent, [event, dispatch]);
    return dispatch;
  };
  const qualifies = (current, event) => apply(eventApi.type, event, []) === current.eventType &&
    (!current.requireTrusted || trustedOf(event) === true);

  // Exact link only when A1 retained exactly one non-removed registration of
  // this handler on this currentTarget for this type and phase.
  const linkOf = (handler, event, target) => {
    const handlerId = apply(weakGet, objectIds, [handler]);
    const byType = handlerId === undefined ? undefined : apply(weakGet, linkIndex, [target]);
    const byHandler = byType === undefined ? undefined : apply(mapGet, byType, [apply(eventApi.type, event, [])]);
    const list = byHandler === undefined ? undefined : apply(mapGet, byHandler, [handlerId]);
    const phase = apply(eventApi.phase, event, []);
    let found = null, count = 0;
    for (let i = 0; list !== undefined && i < list.length; i++) {
      const record = list[i];
      if (record.activeState === 'INACTIVE') continue;
      if ((record.capture === true && phase === 3) || (record.capture === false && phase === 1)) continue;
      found = record; count++;
    }
    if (count === 0) return { state: 'REGISTRATION_NOT_OBSERVED', record: null };
    if (count > 1) return { state: 'REGISTRATION_LINK_AMBIGUOUS', record: null };
    if (registryIncomplete) return { state: 'REGISTRATION_LINK_UNVERIFIED', record: null };
    return { state: 'LINKED_EXACT', record: found };
  };

  const pushFrame = (frame) => {
    executionStack[executionDepth] = frame;
    executionDepth++;
    return frame;
  };
  const limitedFrame = (tree, dispatch) => pushFrame({ depth: executionDepth, record: limitSink, tree, dispatch, limited: true });

  // Returns null when this invocation is not part of the armed interaction.
  // The browser calls a function listener with this === event.currentTarget.
  const enter = (handler, event, callTarget) => {
    const current = interaction;
    let dispatch = null;
    if (current !== null && current.phase === 'BOUND' && current.tree.rootEvent === event) {
      dispatch = current.tree.root;
    } else if (executionDepth > 0) {
      const parent = executionStack[executionDepth - 1];
      if (parent.limited || current === null || parent.tree !== current.tree || parent.tree.sealed)
        return limitedFrame(parent.tree, parent.dispatch);
      dispatch = apply(weakGet, parent.tree.dispatchByEvent, [event]);
      if (dispatch === undefined) {
        const tree = parent.tree;
        if (parent.dispatch.nestingDepth + 1 > executionLimits.nestingDepth || tree.dispatches.length >= executionLimits.dispatches) {
          treeReason(tree, 'EXECUTION_TRACE_LIMIT');
          dispatch = limitedDispatch(tree, event);
        } else {
          dispatch = newDispatch(tree, event, parent);
        }
      }
    } else if (current !== null && current.phase === 'ARMED') {
      if (current.tree !== null && current.tree.rootEvent === event) dispatch = current.tree.root;
      else if (qualifies(current, event)) { current.tree = newTree(current, event); dispatch = current.tree.root; }
    }
    if (dispatch === null) return null;
    const tree = dispatch.tree;
    if (dispatch.limited) return limitedFrame(tree, dispatch);
    if (tree.executions.length >= executionLimits.executions) {
      treeReason(tree, 'EXECUTION_TRACE_LIMIT');
      return limitedFrame(tree, dispatch);
    }
    const target = callTarget !== undefined ? callTarget : apply(eventApi.currentTarget, event, []);
    const link = linkOf(handler, event, target);
    const targetId = idOf(target);
    let inPath = false;
    for (let i = 0; i < dispatch.eventPathRuntimeIds.length; i++) if (dispatch.eventPathRuntimeIds[i] === targetId) { inPath = true; break; }
    const record = {
      executionId: tree.executions.length + 1, interactionId: tree.interactionId, dispatchId: dispatch.dispatchId,
      executionSequence: tree.executions.length + 1,
      registrationId: link.record ? link.record.registrationId : null,
      handlerRuntimeId: idOf(handler),
      eventType: link.record ? link.record.eventType : dispatch.eventType,
      phase: PHASES[apply(eventApi.phase, event, [])] || 'NONE',
      currentTargetRuntimeId: targetId, currentTargetInVisiblePath: inPath,
      registrationLinkState: link.state,
      lifecycleStateAtExecution: link.record ? link.record.activeState : null,
      runtimeExecutionState: link.state === 'LINKED_EXACT' ? 'CONFIRMED' : 'UNVERIFIED',
      executionOccurrence: 'OBSERVED', completion: 'IN_PROGRESS'
    };
    push(tree.executions, record);
    return pushFrame({ depth: executionDepth, record, tree, dispatch, limited: false });
  };

  // Semantic-preserving wrappers. One wrapper per original listener keeps the
  // browser's (type, callback, capture) deduplication identical. Exceptions
  // propagate unchanged: there is no catch around application code.
  const functionWrapper = handler => function (event) {
    let frame = null;
    if (observing || executionDepth > 0) { try { frame = enter(handler, event, this === undefined ? root : this); } catch (_) { frame = null; observerError = true; } }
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
    get handleEvent() {
      const method = handler.handleEvent;
      if (typeof method !== 'function') return method;
      return function (event) {
        let frame = null;
        if (observing || executionDepth > 0) { try { frame = enter(handler, event, undefined); } catch (_) { frame = null; observerError = true; } }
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
    let wrapped = apply(weakGet, wrappers, [handler]);
    if (wrapped === undefined) {
      wrapped = typeof handler === 'function' ? functionWrapper(handler) : objectWrapper(handler);
      apply(weakSet, wrappers, [handler, wrapped]);
    }
    return wrapped;
  };
  const isListenerObject = handler => handler !== null && (typeof handler === 'function' || typeof handler === 'object');
  // Extra arguments beyond options are ignored by the browser binding.
  const withListener = (args, listener) => args.length >= 3 ? [args[0], listener, args[2]] : [args[0], listener];

  try {
    const proto = root.EventTarget && root.EventTarget.prototype;
    if (!proto || typeof proto.addEventListener !== 'function' || typeof proto.removeEventListener !== 'function') throw Error('missing EventTarget');
    const originalAdd = proto.addEventListener;
    const originalRemove = proto.removeEventListener;
    const getKeys = target => { let keys = nativeKeys.get(target); if (!keys) { keys = new Map(); nativeKeys.set(target, keys); } return keys; };
    const getUnknownKeys = target => { let keys = unknownNativeKeys.get(target); if (!keys) { keys = new Set(); unknownNativeKeys.set(target, keys); } return keys; };
    const indexRecord = (target, record) => {
      let byType = linkIndex.get(target);
      if (!byType) { byType = new Map(); linkIndex.set(target, byType); }
      let byHandler = byType.get(record.eventType);
      if (!byHandler) { byHandler = new Map(); byType.set(record.eventType, byHandler); }
      const list = byHandler.get(record.handlerRuntimeId);
      if (list) list.push(record); else byHandler.set(record.handlerRuntimeId, [record]);
    };
    // An unqualified global addEventListener(...) call has an undefined this;
    // the WebIDL binding then uses this realm's global object.
    const targetOf = value => value === undefined || value === null ? root : value;
    proto.addEventListener = function(type, handler, options) {
      const listenerObject = isListenerObject(handler);
      const internal = listenerObject && apply(weakSetHas, internalListeners, [handler]);
      const result = apply(originalAdd, this, listenerObject && !internal && executionSupported ? withListener(arguments, wrapperFor(handler)) : arguments);
      if (internal) return result;
      try {
      const eventType = safeEvent(type);
      if (!eventType || !listenerObject) {
        mark('NATIVE_REGISTRATION_UNSUPPORTED'); return result;
      }
      const target = targetOf(this);
      const parsed = flags(options);
      const listenerKey = eventType + ':' + identity(handler);
      const key = listenerKey + ':' + parsed.capture;
      const keys = getKeys(target);
      const old = parsed.capture === null ? null : keys.get(key);
      if (old && old.activeState === 'ACTIVE') {
        if (old.once) { old.activeState = 'UNVERIFIED_ONCE_LIFECYCLE'; mark('NATIVE_ONCE_READD_UNVERIFIED'); }
        if (old.signal) { old.activeState = 'UNVERIFIED_SIGNAL_LIFECYCLE'; mark('NATIVE_SIGNAL_READD_UNVERIFIED'); }
        return result; // Browser deduplicates an active listener.
      }
      const uncertainDuplicate = parsed.capture !== null &&
        (unknownNativeKeys.get(target)?.has(listenerKey) || (old && old.activeState !== 'INACTIVE'));
      const record = add({ eventType, mechanism: 'NATIVE_ADD_EVENT_LISTENER', bindingKind: 'DIRECT',
        targetCategory: category(target), targetRuntimeId: identity(target), handlerRuntimeId: identity(handler),
        capture: parsed.capture, passive: parsed.passive, once: parsed.once, signal: parsed.signal,
        delegatedSelector: null,
        delegateRootRuntimeId: null, namespace: null,
        ...(parsed.capture === null ? { activeState: 'UNVERIFIED_OPTIONS' } :
          uncertainDuplicate ? { activeState: 'UNVERIFIED_DUPLICATE_LIFECYCLE' } : {}) });
      if (record && parsed.capture === null) getUnknownKeys(target).add(listenerKey);
      if (record && parsed.capture !== null) keys.set(key, record);
      if (record) indexRecord(target, record);
      } catch (_) { mark('NATIVE_OBSERVER_ERROR'); registryIncomplete = true; }
      return result;
    };
    proto.removeEventListener = function(type, handler, options) {
      const listenerObject = isListenerObject(handler);
      const internal = listenerObject && apply(weakSetHas, internalListeners, [handler]);
      // Application code removes with its ORIGINAL listener; the browser holds
      // TRACE's wrapper for that listener.
      const wrapped = listenerObject && !internal ? apply(weakGet, wrappers, [handler]) : undefined;
      const result = apply(originalRemove, this, wrapped !== undefined ? withListener(arguments, wrapped) : arguments);
      if (internal) return result;
      try {
      const eventType = safeEvent(type);
      if (eventType && handler && (typeof handler === 'object' || typeof handler === 'function')) {
        const parsed = flags(options);
        const keys = nativeKeys.get(targetOf(this));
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

  // ------------------------------------------------------- A2 interaction API
  // The host supplies a fresh token per arm. Executions are attached only to
  // the exact Event object bound by the NEXT INTERACTION listener, or to child
  // dispatches that started synchronously inside one of its observed handlers.
  const seal = current => {
    if (current.tree !== null) current.tree.sealed = true;
    current.phase = current.phase === 'BOUND' ? 'SEALED' : 'CLOSED_UNBOUND';
    refreshObserving();
  };
  const matching = token => typeof token === 'string' && apply(regexTest, tokenPattern, [token]) &&
    interaction !== null && interaction.token === token ? interaction : null;
  // Report-time code also avoids page-replaceable iterators and array methods.
  const executionReasons = current => {
    const out = { __proto__: null };
    const baseline = ['PROPERTY_HANDLER_EXECUTION_UNOBSERVED', 'JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE',
      'APPLICATION_HANDLER_IDENTITY_UNVERIFIED', 'ASYNC_CONTINUATION_NOT_ATTRIBUTED', 'SOURCE_AUTHORITY_UNVERIFIED'];
    for (let i = 0; i < baseline.length; i++) out[baseline[i]] = true;
    const tree = current.tree;
    const own = objectKeys(tree.reasons);
    for (let i = 0; i < own.length; i++) out[own[i]] = true;
    if (tree.root.isTrusted !== true) out.SYNTHETIC_ROOT_EVENT = true;
    if (current.nestedRoot) out.ROOT_EVENT_NESTED_DISPATCH = true;
    if (registryIncomplete) out.REGISTRY_INCOMPLETE = true;
    if (observerError) out.EXECUTION_OBSERVER_ERROR = true;
    if (!installedAtDocumentStart) out.INSTALLATION_TIMING_UNVERIFIED = true;
    try { if (root.frames.length > 0) out.FRAME_EXECUTIONS_NOT_CORRELATED = true; } catch (_) { out.FRAME_EXECUTIONS_NOT_CORRELATED = true; }
    for (let i = 0; i < tree.executions.length; i++) {
      const record = tree.executions[i];
      if (record.registrationLinkState !== 'LINKED_EXACT') out[record.registrationLinkState] = true;
      if (record.lifecycleStateAtExecution !== null && record.lifecycleStateAtExecution !== 'ACTIVE') out.LIFECYCLE_UNCERTAIN_AT_EXECUTION = true;
      if (!record.currentTargetInVisiblePath) out.CURRENT_TARGET_OUTSIDE_VISIBLE_PATH = true;
    }
    const frame = frameId();
    if (frame !== 'top' && frame.slice(0, 4) !== 'top/') out[frame] = true;
    return out;
  };
  const summarize = current => {
    const tree = current.tree;
    const counts = { executions: tree.executions.length, rootExecutions: 0, linkedRootExecutions: 0, ambiguousExecutions: 0,
      unobservedRegistrationExecutions: 0, threwExecutions: 0, childDispatches: 0, syntheticChildDispatches: 0,
      maxNestingDepth: 0, pathDepth: tree.root.pathDepth, relevantActiveRegistrations: tree.relevantActiveRegistrations };
    for (let i = 0; i < tree.executions.length; i++) {
      const record = tree.executions[i];
      if (record.dispatchId === tree.root.dispatchId) {
        counts.rootExecutions++;
        if (record.registrationLinkState === 'LINKED_EXACT') counts.linkedRootExecutions++;
      }
      if (record.registrationLinkState === 'REGISTRATION_LINK_AMBIGUOUS') counts.ambiguousExecutions++;
      if (record.registrationLinkState === 'REGISTRATION_NOT_OBSERVED') counts.unobservedRegistrationExecutions++;
      if (record.completion === 'THREW') counts.threwExecutions++;
    }
    for (let i = 0; i < tree.dispatches.length; i++) {
      const dispatch = tree.dispatches[i];
      if (dispatch.role === 'CHILD') { counts.childDispatches++; if (dispatch.synthetic) counts.syntheticChildDispatches++; }
      if (dispatch.nestingDepth > counts.maxNestingDepth) counts.maxNestingDepth = dispatch.nestingDepth;
    }
    const reasonSet = executionReasons(current);
    if (counts.rootExecutions === 0) reasonSet.NO_OBSERVED_ROOT_EXECUTION = true;
    const reasonList = objectKeys(reasonSet);
    apply(arraySort, reasonList, []);
    return {
      schemaVersion: 'trace.handler-execution/1', state: 'SEALED', frameId: frameId(),
      executionCompleteness: 'PARTIAL', rootTrusted: tree.root.isTrusted, rootEventType: tree.root.eventType,
      rawInteraction: 'CONFIRMED',
      runtimeRegistration: counts.linkedRootExecutions > 0 || counts.relevantActiveRegistrations > 0 ? 'CONFIRMED' : 'UNVERIFIED',
      runtimeHandlerExecution: counts.linkedRootExecutions > 0 ? 'CONFIRMED' : 'UNVERIFIED',
      jqueryDispatch: 'UNVERIFIED', applicationHandler: 'UNVERIFIED', sourceAuthority: 'UNVERIFIED',
      counts, limits: executionLimits, reasons: reasonList
    };
  };
  const copyDispatch = dispatch => ({
    dispatchId: dispatch.dispatchId, role: dispatch.role, parentDispatchId: dispatch.parentDispatchId,
    parentExecutionId: dispatch.parentExecutionId, nestingDepth: dispatch.nestingDepth, eventType: dispatch.eventType,
    isTrusted: dispatch.isTrusted, synthetic: dispatch.synthetic, rawTargetRuntimeId: dispatch.rawTargetRuntimeId,
    rawTargetTag: dispatch.rawTargetTag, rawTargetKind: dispatch.rawTargetKind, eventTargetRuntimeId: dispatch.eventTargetRuntimeId,
    eventPathRuntimeIds: [...dispatch.eventPathRuntimeIds], eventPathKinds: [...dispatch.eventPathKinds], eventPathTags: [...dispatch.eventPathTags],
    pathDepth: dispatch.pathDepth, pathTruncated: dispatch.pathTruncated, pathObservedAtPhase: dispatch.pathObservedAtPhase
  });

  Object.defineProperty(root, '__traceEventRegistryV2', {
    configurable: false, value: Object.freeze({
      summary() {
        if (!installedAtDocumentStart) mark('INSTALLATION_TIMING_UNVERIFIED');
        const currentReasons = new Set(reasons);
        const currentFrameId = frameId();
        if (currentFrameId.endsWith('UNVERIFIED') || currentFrameId === 'CROSS_ORIGIN_FRAME_UNSUPPORTED' || currentFrameId === 'FRAME_LIMIT')
          currentReasons.add(currentFrameId);
        if (!executionSupported) currentReasons.add('EXECUTION_OBSERVER_UNAVAILABLE');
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
      },
      // Arms one interaction in this frame. TRACE's own listeners are passed so
      // they are neither recorded as registrations nor wrapped.
      executionArm(token, requireTrusted, eventType, internal) {
        if (!supported || !executionSupported || typeof token !== 'string' || !apply(regexTest, tokenPattern, [token]) ||
            typeof requireTrusted !== 'boolean' || safeType(eventType) === null) return false;
        if (isArray(internal)) for (let i = 0; i < internal.length && i < 4; i++)
          if (isListenerObject(internal[i])) apply(weakSetAdd, internalListeners, [internal[i]]);
        interaction = { token, requireTrusted, eventType, interactionId: ++interactionSequence, phase: 'ARMED',
          tree: null, nestedRoot: false };
        refreshObserving();
        return true;
      },
      // Called synchronously by the NEXT INTERACTION listener with the Event it
      // captured. Only an Event currently in dispatch can be bound.
      executionBind(token, event) {
        const current = matching(token);
        if (current === null || current.phase !== 'ARMED') return false;
        let phase;
        try { phase = apply(eventApi.phase, event, []); } catch (_) { return false; }
        if (phase === 0 || (current.requireTrusted && trustedOf(event) !== true)) return false;
        if (current.tree === null || current.tree.rootEvent !== event) {
          current.nestedRoot = executionDepth > 0;
          current.tree = newTree(current, event);
        }
        current.phase = 'BOUND';
        refreshObserving();
        // Any later task runs after this synchronous dispatch completed; no
        // wall-clock window is used to attach executions.
        if (timer !== null) try { apply(timer, root, [() => { if (interaction === current && current.phase === 'BOUND') seal(current); }, 0]); } catch (_) {}
        return true;
      },
      executionDisarm(token) {
        const current = matching(token);
        if (current === null) return false;
        interaction = null;
        refreshObserving();
        return true;
      },
      // Host-facing aggregate: states, bounded counts and reason codes only.
      executionReport(token) {
        const current = matching(token);
        if (current === null) return { schemaVersion: 'trace.handler-execution/1', state: 'UNAVAILABLE' };
        if (current.phase === 'ARMED' || current.phase === 'CLOSED_UNBOUND' || current.tree === null) {
          if (current.phase === 'ARMED') seal(current);
          return { schemaVersion: 'trace.handler-execution/1', state: 'NOT_BOUND' };
        }
        if (current.phase === 'BOUND') seal(current);
        return summarize(current);
      },
      // Page-local testbed view of the same sealed interaction; opaque ids only.
      executionSnapshot(token) {
        const summary = this.executionReport(token);
        const current = matching(token);
        if (summary.state !== 'SEALED' || current === null) return summary;
        return { ...summary, dispatches: current.tree.dispatches.filter(dispatch => !dispatch.limited).map(copyDispatch),
          executions: current.tree.executions.map(record => ({ ...record, frameId: summary.frameId })) };
      }
    })
  });
})();
