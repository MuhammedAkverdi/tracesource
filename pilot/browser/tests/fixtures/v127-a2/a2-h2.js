// V12.7-A2 H2 fixture: cross-realm channel secret leak and forgery
(() => {
  const result = window.__a2H2Result = {
    channelObserved: false,
    leakedType: null,
    leakedArmKey: false,
    leakedCapability: false,
    forgedAddAttempted: false,
    forgedRemoveAttempted: false,
    forgedWrapAttempted: false,
    forgedAuthorityAchieved: false
  };

  let inspecting = false;
  const inspectEvent = () => {
    if (inspecting) return;
    inspecting = true;
    try {
      const ev = window.event;
      if (ev && typeof ev.type === 'string' && ev.type.indexOf('trace-realm-') === 0) {
        result.channelObserved = true;
        result.leakedType = ev.type;
        // Inspect only the channel payload's own key names. Serializing it
        // traverses page Proxies and recursively re-enters this trap.
        const keys = Reflect.ownKeys(ev.detail || {});
        if (keys.includes('armKey')) result.leakedArmKey = true;
        if (keys.includes('capability') || keys.includes('HostCapability')) result.leakedCapability = true;
      }
    } catch (_) {} finally { inspecting = false; }
  };

  // Set up Proxy target that inspects window.event during getPrototypeOf / get
  const targetProxy = new Proxy(document.getElementById('h2-top-btn'), {
    getPrototypeOf(target) {
      inspectEvent();
      return Object.getPrototypeOf(target);
    }
  });

  window.__a2H2RunAttack = function() {
    const frame = document.getElementById('h2-frame').contentWindow;
    if (!frame) return 'FRAME_NOT_READY';

    // Trigger cross-realm add through frame with Proxies to provoke channel dispatch
    try {
      frame.EventTarget.prototype.addEventListener.call(targetProxy, 'click', function dummyHandler() {}, false);
    } catch (_) {}

    // Check if channel was leaked
    const chType = result.leakedType || 'trace-realm-channel';

    // Attack: Forged channel operations using leaked/guessed channelType
    // 1. Forged record-add
    try {
      const forgedDetail = Object.create(null);
      forgedDetail.op = 'record-add';
      forgedDetail.target = document.getElementById('h2-top-btn');
      forgedDetail.type = 'click';
      forgedDetail.handler = function forgedHandler() {};
      forgedDetail.options = false;
      forgedDetail.owned = false;
      window.dispatchEvent(new CustomEvent(chType, { detail: forgedDetail }));
      result.forgedAddAttempted = true;
    } catch (_) {}

    // 2. Forged record-remove
    try {
      const forgedDetail = Object.create(null);
      forgedDetail.op = 'record-remove';
      forgedDetail.target = document.getElementById('h2-top-btn');
      forgedDetail.type = 'click';
      forgedDetail.handler = function forgedHandler() {};
      forgedDetail.options = false;
      forgedDetail.owned = false;
      window.dispatchEvent(new CustomEvent(chType, { detail: forgedDetail }));
      result.forgedRemoveAttempted = true;
    } catch (_) {}

    // 3. Forged wrap
    try {
      const forgedDetail = Object.create(null);
      forgedDetail.op = 'wrap';
      forgedDetail.target = document.getElementById('h2-top-btn');
      forgedDetail.handler = function forgedHandler() {};
      forgedDetail.owned = false;
      window.dispatchEvent(new CustomEvent(chType, { detail: forgedDetail }));
      result.forgedWrapAttempted = true;
    } catch (_) {}

    // 4. Malformed payload
    try {
      window.dispatchEvent(new CustomEvent(chType, { detail: { evil: true } }));
      window.dispatchEvent(new CustomEvent(chType, { detail: null }));
    } catch (_) {}

    return JSON.stringify(result);
  };
})();
