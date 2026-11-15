// V12.7-A2 synthetic WebView2 performance probes. Synthetic numbers are not bank
// performance. Timings use performance.now(), which Chromium coarsens.
(() => {
  const keep = [];
  window.__a2PerfRegister = n => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const elements = [], handlers = [];
    for (let i = 0; i < n; i++) {
      const el = document.createElement('span');
      host.appendChild(el);
      elements.push(el);
      handlers.push(function () {});
    }
    const start = performance.now();
    for (let i = 0; i < n; i++) elements[i].addEventListener('click', handlers[i]);
    const ms = performance.now() - start;
    keep.push(elements, handlers);
    return ms;
  };

  // k listeners on one button; mean per-click latency over reps. With arms, the
  // registry is armed and bound for every click, as NEXT INTERACTION would:
  //  - original A2 (d836c07): page-callable executionArm/executionBind with a token;
  //  - A2 FIX1: host-authenticated arms supplied by the test host (armId, key,
  //    authenticators), staged and armed per click, then sealed. Linking is then
  //    decided by the host from the authenticated messages, not here.
  window.__a2PerfDispatch = (k, reps, arms) => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    let calls = 0;
    for (let i = 0; i < k; i++) button.addEventListener('click', function () { calls++; });
    const registry = window.__traceEventRegistryV2;
    const original = !!arms && typeof registry.executionBind === 'function';
    let total = 0, linked = -1;
    const acks = [];
    for (let r = 0; r < reps; r++) {
      let binder = null;
      if (arms && original) {
        const token = 'trace-exec-perf-selftest-000' + k;
        binder = event => { registry.executionBind(token, event); };
        registry.executionArm(token, false, 'click', [binder]);
        document.addEventListener('click', binder, true);
      } else if (arms) {
        const arm = arms[r];
        registry.executionStage(arm.armId, () => {}, () => false);
        acks.push(registry.executionArm(arm.armId, arm.armKey, arm.armAuth, false, 'click'));
      }
      const start = performance.now();
      button.click();
      total += performance.now() - start;
      if (arms && original) {
        document.removeEventListener('click', binder, true);
        const report = registry.executionReport('trace-exec-perf-selftest-000' + k);
        linked = report.counts ? report.counts.linkedRootExecutions : -1;
      } else if (arms) {
        registry.executionSeal(arms[r].armId, arms[r].sealAuth);
      }
    }
    button.remove();
    return JSON.stringify({ meanMs: total / reps, calls, linked, acks });
  };

  // Page-side cost of posting n structural messages of EXEC size to the host.
  window.__a2PerfPost = n => {
    const bridge = window.chrome && window.chrome.webview;
    if (!bridge) return -1;
    const message = 'TRACEX1|perf-probe|' + 'f'.repeat(64) + '|' + '0'.repeat(32) + '|0|1|EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1';
    const start = performance.now();
    for (let i = 0; i < n; i++) bridge.postMessage(message);
    return (performance.now() - start) / n;
  };
})();
