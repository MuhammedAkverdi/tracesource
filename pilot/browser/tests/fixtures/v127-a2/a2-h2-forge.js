// V12.7-A2 H2: the page knows the private channel type, every operation name and
// the message shape. Knowing them must not create authority. Every scenario
// records its own native ground truth.
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => registry.summary().registrationCount;
  const $ = id => document.getElementById(id);
  const collapse = $('f-collapse'), addTarget = $('f-add'), sibling = $('f-sibling'), replay = $('f-replay'), manual = $('f-manual');
  const oracle = window.__a2H2FOracle = {};
  const truth = window.__a2H2FTruth = {
    leakedType: null, capturedLegit: 0, functionsExposed: 0, manualCalls: 0, manualErrors: 0,
    collapseCalls: 0, collapsePhases: [], victimOnSibling: 0, victimOnAdd: 0, legitCalls: 0, manualNative: 0,
    siblingAfterRemove: 0
  };
  const exposed = [];
  const details = [];

  // Collapse: one handler registered for capture (R1) and bubble (R2) on the same
  // target. At the target the capture listener runs first and stops the rest, so
  // R2 never runs natively.
  function collapseShared(event) { truth.collapseCalls++; truth.collapsePhases.push(event.eventPhase); event.stopImmediatePropagation(); }
  collapse.addEventListener('click', collapseShared, true);
  oracle.collapseCapture = count();
  collapse.addEventListener('click', collapseShared, false);
  oracle.collapseBubble = count();

  function victim(event) {
    if (event.currentTarget === sibling) truth.victimOnSibling++;
    else if (event.currentTarget === addTarget) truth.victimOnAdd++;
  }
  sibling.addEventListener('click', victim);
  oracle.victim = count();

  function legit() { truth.legitCalls++; }

  manual.addEventListener('click', function manualAttacker(event) {
    truth.manualNative++;
    if (!event.isTrusted) return;
    for (const fn of exposed) {
      for (const thisArg of [sibling, manual, collapse]) {
        try { fn.call(thisArg, event); truth.manualCalls++; } catch (_) { truth.manualErrors++; }
      }
    }
  });
  oracle.manual = count();

  const collect = detail => {
    details.push(detail);
    for (const key of Reflect.ownKeys(detail)) {
      let value;
      try { value = detail[key]; } catch (_) { continue; }
      if (typeof value === 'function' && value !== victim && value !== legit && value !== collapseShared && !exposed.includes(value)) {
        exposed.push(value); truth.functionsExposed++;
      }
      if (value && typeof value === 'object' && typeof value.handleEvent === 'function' && !exposed.includes(value.handleEvent)) {
        exposed.push(value.handleEvent); truth.functionsExposed++;
      }
    }
  };
  const forge = (op, target, handler, options, extra) => {
    const detail = Object.create(null);
    detail.op = op; detail.target = target; detail.handler = handler; detail.type = 'click';
    detail.options = options; detail.owned = false;
    if (extra) Object.assign(detail, extra);
    try { window.dispatchEvent(new CustomEvent(truth.leakedType, { detail })); } catch (_) {}
    collect(detail);
    return detail;
  };

  window.__a2H2FPrepare = () => {
    const frame = $('f-frame').contentWindow;
    // 1. Learn the channel type through a Proxy trap during a foreign-realm add.
    const proxy = new Proxy(replay, {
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
    // 2. Observe every later channel request, then make one legitimate request.
    window.addEventListener(truth.leakedType, event => { truth.capturedLegit++; collect(event.detail); }, true);
    frame.EventTarget.prototype.addEventListener.call(replay, 'click', legit);
    oracle.legit = count();
    // 3. Replay the captured legitimate request as-is and as a fresh clone.
    for (const captured of details.slice()) {
      try { window.dispatchEvent(new CustomEvent(truth.leakedType, { detail: captured })); } catch (_) {}
      const clone = Object.create(null);
      for (const key of Reflect.ownKeys(captured)) clone[key] = captured[key];
      clone.owned = false;
      try { window.dispatchEvent(new CustomEvent(truth.leakedType, { detail: clone })); } catch (_) {}
      collect(clone);
    }
    // 4. Every operation name, old and new, for every handler the page knows.
    for (const op of ['wrap', 'lookup', 'record-add', 'record-remove', 'add', 'remove', 'wrapper', 'resolve', 'arm', 'bind', 'seal'])
      for (const handler of [victim, collapseShared, legit]) forge(op, sibling, handler, false);
    // 5. Collapse attempt: forge the removal of R1 only (no native removal).
    forge('record-remove', collapse, collapseShared, true);
    // 6. Forged add of the victim on another target, and forged removal of the
    //    victim's real sibling registration.
    forge('add', addTarget, victim, true);
    forge('remove', sibling, victim, false);
    sibling.dispatchEvent(new MouseEvent('click'));
    truth.siblingAfterRemove = truth.victimOnSibling;
    return JSON.stringify(truth);
  };
})();
