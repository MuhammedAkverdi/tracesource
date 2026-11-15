// V12.7-A2 H3 fixture: event type WebIDL normalization and stale-ID attack
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => (registry ? registry.summary().registrationCount : -1);
  const oracle = window.__a2H3Oracle = {
    regA: -1,
    regB: -1,
    normTestResults: {}
  };
  const calls = window.__a2H3Calls = { stale: 0 };

  const staleBtn = document.getElementById('h3-stale-btn');
  const normBtn = document.getElementById('h3-norm-btn');

  // Stale-ID attack setup (Section 7):
  // 1. Register handler A
  const staleHandler = function staleHandlerTarget() { calls.stale++; };
  staleBtn.addEventListener('click', staleHandler);
  oracle.regA = count();

  // 2. Remove handler A via conversion object (new String('click'))
  staleBtn.removeEventListener(new String('click'), staleHandler);
  oracle.afterRemoveCount = count();
  // Direct browser oracle: after native removal, dispatch must invoke no callback.
  staleBtn.dispatchEvent(new Event('click'));
  oracle.afterRemoveCalls = calls.stale;

  // 3. Register same handler B
  staleBtn.addEventListener('click', staleHandler);
  oracle.regB = count();

  // Boxed-type add: the browser converts new String('click') to 'click', so this
  // capture listener really runs, but no primitive type was available to record
  // it. The same handler's recorded bubble registration never runs, because the
  // capture pass at the target stops immediate propagation first.
  const boxedBtn = document.getElementById('h3-boxed-btn');
  calls.boxed = 0;
  const boxedHandler = function boxedShared(event) { calls.boxed++; event.stopImmediatePropagation(); };
  boxedBtn.addEventListener('click', boxedHandler);
  oracle.boxedRecorded = count();
  boxedBtn.addEventListener(new String('click'), boxedHandler, true);
  oracle.boxedAfter = count();

  // App-visible browser behavior only. The focused host test runs this exact
  // matrix once before TRACE injection and once after document-start injection.
  window.__a2H3RunMatrix = function() {
    const result = {};
    const run = (name, addType, removeType, readd = false) => {
      const target = new EventTarget();
      const conversions = [];
      let calls = 0;
      const handler = () => { calls++; };
      const typeFor = (value, label) => typeof value === 'function' ? value(conversions, label) : value;
      let error = null;
      let returned = null;
      try {
        target.addEventListener(typeFor(addType, 'add'), handler);
        try { returned = String(target.removeEventListener(typeFor(removeType, 'remove'), handler)); }
        catch (e) { error = e.name + ':' + e.message; }
        if (readd) target.addEventListener('click', handler);
        target.dispatchEvent(new Event('click'));
      } catch (e) { error = e.name + ':' + e.message; }
      result[name] = { calls, conversions, error, returned };
    };
    const boxed = () => new String('click');
    run('A_primitive', 'click', 'click');
    run('B_remove_boxed', 'click', boxed);
    run('C_add_boxed', boxed, 'click');
    run('D_both_boxed', boxed, boxed);
    run('E_toString', 'click', log => ({ toString() { log.push('toString'); return 'click'; } }));
    run('F_toPrimitive', 'click', log => ({ [Symbol.toPrimitive](hint) { log.push('toPrimitive:' + hint); return 'click'; } }));
    run('G_proxy', 'click', log => new Proxy({ toString() { log.push('call:toString'); return 'click'; } }, {
      get(target, property, receiver) { log.push('get:' + String(property)); return Reflect.get(target, property, receiver); }
    }));
    run('H_throwing', 'click', log => ({ toString() { log.push('throw'); throw new Error('INTENTIONAL_THROW'); } }));
    run('I_readd', 'click', boxed, true);

    let sameCaptureCalls = 0;
    const captureTarget = document.createElement('button');
    const sameCaptureHandler = () => { sameCaptureCalls++; };
    captureTarget.addEventListener('click', sameCaptureHandler, true);
    captureTarget.addEventListener('click', sameCaptureHandler, false);
    captureTarget.removeEventListener(boxed(), sameCaptureHandler, false);
    captureTarget.dispatchEvent(new Event('click'));
    result.J_capture = { calls: sameCaptureCalls };

    let firstCalls = 0, secondCalls = 0;
    const first = new EventTarget(), second = new EventTarget();
    const shared = event => { if (event.currentTarget === first) firstCalls++; else secondCalls++; };
    first.addEventListener('click', shared);
    second.addEventListener('click', shared);
    first.removeEventListener(boxed(), shared);
    first.dispatchEvent(new Event('click'));
    second.dispatchEvent(new Event('click'));
    result.K_target = { firstCalls, secondCalls };
    oracle.normTestResults = result;
    return result;
  };
})();
