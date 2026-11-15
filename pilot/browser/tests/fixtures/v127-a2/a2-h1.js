// V12.7-A2 H1: B is a sibling of A and cannot run on A's trusted click path.
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => registry.summary().registrationCount;
  const a = document.getElementById('h1-btn');
  const b = document.getElementById('h1-other');
  const mode = new URLSearchParams(location.search).get('mode') || 'microtask';
  const mark = name => { if (mode === 'order') chrome.webview.postMessage('ORDER|' + name); };
  const oracle = window.__a1H1Oracle = {};
  const calls = window.__a1H1Calls = {
    root: 0, rootEntries: 0, post: 0, sameEvent: false, preRedispatchPhase: -1,
    preRedispatchCurrentTargetNull: false, postTrusted: null,
    redispatchAllowed: false, error: null, lateRegistration: 0,
    rootSecond: 0, nestedChild: 0, recursiveError: null, recursiveReturned: false
  };
  let savedRoot = null;
  const redispatch = () => {
    calls.preRedispatchPhase = savedRoot.eventPhase;
    calls.preRedispatchCurrentTargetNull = savedRoot.currentTarget === null;
    try {
      if (mode === 'new-listener') {
        a.addEventListener('click', function lateOnly(event) {
          calls.post++;
          calls.sameEvent = event === savedRoot;
          calls.postTrusted = event.isTrusted;
        });
        calls.lateRegistration = count();
      }
      (mode === 'same-target' || mode === 'new-listener' || mode === 'stop-immediate' ? a : b).dispatchEvent(savedRoot);
      calls.redispatchAllowed = true;
    } catch (error) { calls.error = error.name; }
  };

  // Window capture precedes TRACE's document capture. This timer is queued
  // before TRACE queues its seal, but fires only after native dispatch exits.
  window.addEventListener('click', function earlyCapture(event) {
    if (mode === 'order' && event.isTrusted && event.target === a) mark('APP_CAPTURE');
    if (mode !== 'early-timeout' && mode !== 'same-target' && mode !== 'new-listener' && mode !== 'stop-immediate' &&
        mode !== 'late-microtask' && mode !== 'late-promise' || !event.isTrusted || event.target !== a) return;
    savedRoot = event;
    // late-*: a microtask or Promise job after the native dispatch exited, still
    // before TRACE's seal task.
    if (mode === 'late-microtask') setTimeout(() => queueMicrotask(redispatch), 0);
    else if (mode === 'late-promise') setTimeout(() => Promise.resolve().then(redispatch), 0);
    else setTimeout(redispatch, 0);
  }, true);
  oracle.windowCapture = count();

  if (mode === 'order') document.addEventListener('click', function appCapture(event) {
    if (event.isTrusted && event.target === a) mark('APP_DOCUMENT_CAPTURE');
  }, true);

  a.addEventListener('click', function rootHandler(event) {
    calls.rootEntries++;
    if (!event.isTrusted) return;
    if (mode === 'order') {
      mark('APP_TARGET');
      queueMicrotask(() => mark('APP_MICROTASK'));
    }
    calls.root++;
    savedRoot = event;
    if (mode === 'nested') b.dispatchEvent(new CustomEvent('nestedping'));
    if (mode === 'recursive') {
      // The same Event is still being dispatched: the browser refuses natively.
      try { a.dispatchEvent(event); calls.recursiveReturned = true; } catch (error) { calls.recursiveError = error.name; }
    }
    if (mode === 'stop-immediate') event.stopImmediatePropagation();
    if (mode === 'microtask') queueMicrotask(redispatch);
    else if (mode === 'promise') Promise.resolve().then(redispatch);
    else if (mode === 'channel') {
      const channel = new MessageChannel();
      channel.port1.onmessage = redispatch;
      channel.port2.postMessage(null);
      window.__a1H1Channel = channel;
    } else if (mode === 'timeout') setTimeout(redispatch, 0);
  });
  oracle.root = count();

  if (mode === 'nested' || mode === 'recursive') {
    // A2 resumes under the original trusted dispatch after the nested call.
    a.addEventListener('click', function rootSecond(event) { if (event.isTrusted) calls.rootSecond++; });
    oracle.rootSecond = count();
  }
  if (mode === 'nested') {
    b.addEventListener('nestedping', function nestedChild() { calls.nestedChild++; });
    oracle.nestedChild = count();
  }

  if (mode === 'stop-immediate') {
    a.addEventListener('click', function skippedOriginal(event) {
      calls.post++;
      calls.sameEvent = event === savedRoot;
      calls.postTrusted = event.isTrusted;
    });
    oracle.skipped = count();
  }

  b.addEventListener('click', function postDispatchOnly(event) {
    calls.post++;
    calls.sameEvent = event === savedRoot;
    calls.postTrusted = event.isTrusted;
  });
  oracle.post = count();

  if (mode === 'order') document.addEventListener('click', function appBubble(event) {
    if (event.isTrusted && event.target === a) mark('APP_BUBBLE');
  });
})();
