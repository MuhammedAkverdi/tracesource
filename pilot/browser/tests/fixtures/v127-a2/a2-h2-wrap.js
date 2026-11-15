// V12.7-A2 H2 closeout: can a page that learned the private cross-realm channel
// type turn that knowledge into execution authority? The victim listener is
// registered only on a sibling that is never on the clicked path, so its native
// listener cannot run. The page records its own ground truth.
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => registry.summary().registrationCount;
  const target = document.getElementById('h2w-target');
  const sibling = document.getElementById('h2w-sibling');
  const oracle = window.__a2H2WOracle = { victim: 0, attacker: 0 };
  const truth = window.__a2H2WTruth = {
    leakedType: null, wrapperObtained: false, wrapperOp: null, wrapperCalled: false, wrapperError: null,
    attackerNative: 0, victimNative: 0, victimCalls: 0
  };
  let wrapper = null;

  function victim(event) {
    truth.victimCalls++;
    if (event && event.currentTarget === sibling) truth.victimNative++;
  }
  sibling.addEventListener('click', victim);
  oracle.victim = count();

  target.addEventListener('click', function attacker(event) {
    truth.attackerNative++;
    if (!event.isTrusted || wrapper === null) return;
    // Invoke TRACE's own wrapper for the victim during the trusted root dispatch.
    try { wrapper.call(sibling, event); truth.wrapperCalled = true; } catch (error) { truth.wrapperError = error.name; }
  });
  oracle.attacker = count();

  window.__a2H2WPrepare = () => {
    const frame = document.getElementById('h2w-frame').contentWindow;
    // 1. Learn the channel type: a foreign-realm add makes the owning TRACE
    //    closure inspect this Proxy while its channel event is window.event.
    const proxy = new Proxy(target, {
      getPrototypeOf(inner) {
        try {
          const ev = window.event;
          if (ev && typeof ev.type === 'string' && ev.type.indexOf('trace-realm-') === 0) truth.leakedType = ev.type;
        } catch (_) {}
        return Reflect.getPrototypeOf(inner);
      }
    });
    try { frame.EventTarget.prototype.addEventListener.call(proxy, 'click', function probe() {}, false); } catch (_) {}
    if (truth.leakedType === null) return JSON.stringify(truth);
    // 2. Forge channel requests that return TRACE's wrapper for the victim.
    for (const op of ['wrap', 'lookup']) {
      const detail = Object.create(null);
      detail.op = op; detail.target = target; detail.handler = victim; detail.type = 'click';
      detail.options = false; detail.owned = false;
      try { window.dispatchEvent(new CustomEvent(truth.leakedType, { detail })); } catch (_) {}
      if (typeof detail.wrapper === 'function') { wrapper = detail.wrapper; truth.wrapperObtained = true; truth.wrapperOp = op; break; }
    }
    return JSON.stringify(truth);
  };
})();
