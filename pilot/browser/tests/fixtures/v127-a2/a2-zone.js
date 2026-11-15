// V12.7-A2 FIX1 zone.js-style framework. location.hash selects the mode:
//   #A  patched EventTarget, zero application click listeners
//   #B  patched EventTarget, one application click listener
//   #C  patched EventTarget, several application tasks on two targets
// Like zone.js, the framework replaces EventTarget.prototype.addEventListener and
// registers ONE shared native dispatcher per (target, type, capture); application
// callbacks become tasks it calls itself. The native dispatcher registration is
// ground truth; which application task ran is not observable by TRACE.
(() => {
  const mode = location.hash.length > 1 ? location.hash.substring(1) : 'A';
  const registry = window.__traceEventRegistryV2;
  const count = () => (registry ? registry.summary().registrationCount : -1);
  const nativeAdd = EventTarget.prototype.addEventListener;
  const nativeRemove = EventTarget.prototype.removeEventListener;
  const tasks = new WeakMap();
  const oracle = window.__a2ZoneOracle = { mode, dispatchers: [], taskCount: 0, dispatcherRuns: 0 };
  const calls = window.__a2ZoneCalls = { app: 0, app2: 0, doc: 0 };
  const globalZoneAwareCallback = function (event) {
    oracle.dispatcherRuns++;
    const byTarget = tasks.get(this);
    const list = byTarget && byTarget[event.type + (event.eventPhase === 1 ? ':c' : ':b')];
    if (!list) return;
    for (const task of list.slice()) (typeof task === 'function' ? task : task.handleEvent).call(this, event);
  };
  EventTarget.prototype.addEventListener = function (type, fn, options) {
    const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
    const target = this || window;
    let byTarget = tasks.get(target);
    if (!byTarget) { byTarget = {}; tasks.set(target, byTarget); }
    const key = type + (capture ? ':c' : ':b');
    if (!byTarget[key]) {
      byTarget[key] = [];
      nativeAdd.call(target, type, globalZoneAwareCallback, capture);
      oracle.dispatchers.push(count());
    }
    if (byTarget[key].indexOf(fn) < 0) { byTarget[key].push(fn); oracle.taskCount++; }
  };
  EventTarget.prototype.removeEventListener = function (type, fn, options) {
    const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
    const byTarget = tasks.get(this || window);
    const list = byTarget && byTarget[type + (capture ? ':c' : ':b')];
    const index = list ? list.indexOf(fn) : -1;
    if (index >= 0) { list.splice(index, 1); oracle.taskCount--; }
    if (list && list.length === 0) { delete byTarget[type + (capture ? ':c' : ':b')]; nativeRemove.call(this || window, type, globalZoneAwareCallback, capture); }
  };

  const button = document.getElementById('zone-btn');
  if (mode === 'B' || mode === 'C') button.addEventListener('click', () => { calls.app++; });
  if (mode === 'C') {
    button.addEventListener('click', () => { calls.app2++; });
    document.addEventListener('click', () => { calls.doc++; });
  }
})();
