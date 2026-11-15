// V12.7-A2 fixture. Every registration records the A1 registrationId it created
// (the registry count right after the call) as the test oracle. Handlers record
// call counts only; no DOM text or value is read.
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => (registry ? registry.summary().registrationCount : -1);
  const oracle = window.__a2Oracle = {};
  const calls = window.__a2Calls = {};
  const hit = name => { calls[name] = (calls[name] || 0) + 1; };
  const $ = id => document.getElementById(id);
  const on = (name, target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    oracle[name] = count();
  };

  on('direct', $('direct'), 'click', function directHandler() { hit('direct'); });
  on('anchor', $('nested-anchor'), 'click', function anchorHandler() { hit('anchor'); });

  oracle.multi = [];
  for (const name of ['m1', 'm2', 'm3']) {
    $('multi').addEventListener('click', () => hit(name));
    oracle.multi.push(count());
  }

  const dupHandler = () => hit('dup');
  on('dup', $('dup'), 'click', dupHandler);
  on('dup2', $('dup'), 'click', dupHandler); // browser-deduplicated: no new registration
  const shared = function sharedHandler() { hit('shared'); };
  on('dupCapture', $('dup-parent'), 'click', shared, true);
  on('dupBubble', $('dup-parent'), 'click', shared, false);
  on('dupOther', $('dup-other'), 'click', shared);
  const removedCapture = () => hit('rmcap');
  on('rmcapCapture', $('rmcap-parent'), 'click', removedCapture, true);
  on('rmcapBubble', $('rmcap-parent'), 'click', removedCapture, false);
  $('rmcap-parent').removeEventListener('click', removedCapture, true);

  on('phaseCapture', $('phase-parent'), 'click', () => hit('phaseCapture'), true);
  on('phaseBubble', $('phase-parent'), 'click', () => hit('phaseBubble'), false);

  on('stopChild', $('stop-child'), 'click', event => { hit('stopChild'); event.stopPropagation(); });
  on('stopParent', $('stop-parent'), 'click', () => hit('stopParent'));
  on('stopImm1', $('stopimm'), 'click', event => { hit('stopImm1'); event.stopImmediatePropagation(); });
  on('stopImm2', $('stopimm'), 'click', () => hit('stopImm2'));

  on('prevent', $('prevent'), 'click', event => { hit('prevent'); event.preventDefault(); });
  on('passive', $('passive'), 'click', event => { hit('passive'); event.preventDefault(); }, { passive: true });
  on('once', $('once'), 'click', () => hit('once'), { once: true });
  const abort = new AbortController();
  on('signal', $('signal'), 'click', () => hit('signal'), { signal: abort.signal });
  abort.abort();
  const removed = () => hit('removed');
  on('removed', $('removed'), 'click', removed);
  $('removed').removeEventListener('click', removed);

  const listenerObject = { handleEvent(event) { hit('handleEvent'); window.__a2HandleEventThis = this === listenerObject && event.currentTarget === $('handle-event'); } };
  on('handleEvent', $('handle-event'), 'click', listenerObject);

  window.__a2Thrown = new Error('A2_FIXTURE_THROW');
  on('thrower', $('thrower'), 'click', () => { hit('thrower'); throw window.__a2Thrown; });
  on('afterThrow', $('thrower'), 'click', () => hit('afterThrow'));
  window.addEventListener('error', event => {
    if (event.error === window.__a2Thrown) { window.__a2ErrorSame = true; event.preventDefault(); }
  });

  on('inner', $('inner-target'), 'innerping', () => hit('inner'));
  on('nestedOuter', $('nested-dispatch'), 'click', () => { hit('nestedOuter'); $('inner-target').dispatchEvent(new CustomEvent('innerping')); });
  on('childTarget', $('child-target'), 'click', () => hit('childTarget'));
  on('childOuter', $('child-click'), 'click', () => { hit('childOuter'); $('child-target').click(); });

  const open = $('shadow-host').attachShadow({ mode: 'open' });
  const shadowButton = document.createElement('button');
  shadowButton.id = 'shadow-btn';
  shadowButton.type = 'button';
  open.appendChild(shadowButton);
  on('shadow', shadowButton, 'click', () => hit('shadow'));
  const closed = $('closed-host').attachShadow({ mode: 'closed' });
  const closedButton = document.createElement('button');
  closedButton.type = 'button';
  closed.appendChild(closedButton);
  on('closed', closedButton, 'click', () => hit('closed'));
  window.__a2ClosedButton = closedButton; // test-only handle; the page keeps encapsulation

  // A2 FIX1: a child dispatch that starts inside a closed shadow tree.
  const closed2 = $('closed-host-2').attachShadow({ mode: 'closed' });
  const closedButton2 = document.createElement('button');
  closedButton2.type = 'button';
  const closedInner = document.createElement('span');
  closed2.appendChild(closedButton2);
  closed2.appendChild(closedInner);
  on('closedInner', closedInner, 'closedping', () => hit('closedInner'));
  on('closedOuter', closedButton2, 'click', () => { hit('closedOuter'); closedInner.dispatchEvent(new CustomEvent('closedping')); });
  window.__a2ClosedButton2 = closedButton2;

  // A2 FIX1: three levels of synchronous nested dispatch under one root.
  on('nestRoot', $('nest-root'), 'click', () => { hit('nestRoot'); $('nest-a').dispatchEvent(new CustomEvent('nestone')); });
  on('nestA', $('nest-a'), 'nestone', () => { hit('nestA'); $('nest-b').dispatchEvent(new CustomEvent('nesttwo')); });
  on('nestB', $('nest-b'), 'nesttwo', () => { hit('nestB'); $('nest-c').dispatchEvent(new CustomEvent('nestthree')); });
  on('nestC', $('nest-c'), 'nestthree', () => hit('nestC'));
})();
