'use strict';
const primary = document.getElementById('primary');
primary.addEventListener('change', function selected() { fetch('/api/selection'); });
window.selectExpected = [window.__traceEventRegistryV2.summary().registrationCount];
document.getElementById('secondary').addEventListener('change', function second() {});
window.selectCount = 0;
window.selectEvents = [];
for (const type of ['keydown', 'pointerdown', 'input', 'change', 'click']) {
  window.addEventListener(type, event => window.selectEvents.push([event.type, event.isTrusted, event.target.id || '-']), true);
  if (type === 'change') window.selectExpected.push(window.__traceEventRegistryV2.summary().registrationCount);
}
primary.addEventListener('change', function counted() { window.selectCount++; });
window.selectExpected.push(window.__traceEventRegistryV2.summary().registrationCount);
