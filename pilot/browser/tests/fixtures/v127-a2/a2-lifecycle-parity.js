// V12.7-A2 FIX1 parity battery for the new hooks: document.open/write/close and
// cross-realm EventTarget calls. The same script runs in an uninstrumented and an
// instrumented WebView2; the logs must be byte-identical.
(() => {
  window.__a2RealmReady = false;
  let loaded = 0;
  for (const frame of document.querySelectorAll('iframe')) frame.addEventListener('load', () => { if (++loaded === 2) window.__a2RealmReady = true; });

  window.__a2Realm = () => {
    const log = [];
    const L = (...parts) => { log.push(parts.map(String).join('|')); };
    const A = window.frames[0], B = window.frames[1];
    const tB = B.document.getElementById('t');
    const tTop = document.getElementById('top-t');
    const addA = A.EventTarget.prototype.addEventListener, remA = A.EventTarget.prototype.removeEventListener;
    const addB = B.EventTarget.prototype.addEventListener, remB = B.EventTarget.prototype.removeEventListener;
    const addT = EventTarget.prototype.addEventListener, remT = EventTarget.prototype.removeEventListener;
    const fire = target => target.dispatchEvent(new Event('x'));
    let n = 0;
    const h = () => { n++; };
    // R1 add through frame A on a frame B target; remove through A, B and top.
    for (const [name, remove] of [['A', remA], ['B', remB], ['top', remT]]) {
      n = 0; addA.call(tB, 'x', h); fire(tB); remove.call(tB, 'x', h); fire(tB); L('R1', name, n);
    }
    // R2 the same listener through two realms is one browser registration.
    n = 0; addA.call(tB, 'x', h); addB.call(tB, 'x', h); fire(tB); L('R2', 'dup', n);
    remB.call(tB, 'x', h); fire(tB); L('R2', 'afterRemove', n);
    // R3 own-realm add, cross-realm remove.
    for (const [name, remove] of [['A', remA], ['top', remT]]) { n = 0; addB.call(tB, 'x', h); remove.call(tB, 'x', h); fire(tB); L('R3', name, n); }
    // R4 capture flags and object options across realms.
    n = 0; addA.call(tB, 'x', h, true); addB.call(tB, 'x', h, { capture: true }); fire(tB); L('R4', 'captureDup', n);
    remT.call(tB, 'x', h, true); fire(tB); L('R4', 'captureRemoved', n);
    n = 0; addB.call(tB, 'x', h, { capture: false }); remA.call(tB, 'x', h, { capture: false }); fire(tB); L('R4', 'objectRemove', n);
    // R5 handleEvent objects.
    let m = 0; const object = { handleEvent() { m++; } };
    addA.call(tB, 'x', object); addB.call(tB, 'x', object); fire(tB); remA.call(tB, 'x', object); fire(tB); L('R5', m);
    // R6 once through another realm.
    n = 0; addA.call(tB, 'x', h, { once: true }); fire(tB); fire(tB); L('R6', n);
    // R7 a top target through a frame realm, then the top realm.
    n = 0; addA.call(tTop, 'x', h); addT.call(tTop, 'x', h); fire(tTop); remB.call(tTop, 'x', h); fire(tTop); L('R7', n);
    // R8 a frame window target.
    n = 0; addA.call(B, 'x', h); addB.call(B, 'x', h); B.dispatchEvent(new Event('x')); remA.call(B, 'x', h); B.dispatchEvent(new Event('x')); L('R8', n);
    // R9 a non-node target created in a frame realm.
    n = 0; const target = new B.EventTarget(); addA.call(target, 'x', h); addB.call(target, 'x', h); fire(target);
    remT.call(target, 'x', h); fire(target); L('R9', n);
    // R10 a node of frame B adopted into the top document.
    n = 0; const moved = B.document.createElement('span'); document.body.appendChild(moved);
    addB.call(moved, 'x', h); addT.call(moved, 'x', h); fire(moved); remA.call(moved, 'x', h); fire(moved); L('R10', n);
    moved.remove();
    // R11 ordinary same-realm calls are untouched.
    n = 0; tTop.addEventListener('x', h); tTop.addEventListener('x', h); fire(tTop); tTop.removeEventListener('x', h); fire(tTop); L('R11', n);
    return JSON.stringify(log);
  };

  // document.open/write/close: listeners of the document tree and window are
  // erased, detached nodes keep theirs; return values and exceptions unchanged.
  window.__a2DocLifecycle = () => {
    const log = [];
    const L = (...parts) => { log.push(parts.map(String).join('|')); };
    let n = 0;
    const h = () => { n++; };
    document.addEventListener('x', h);
    window.addEventListener('x', h);
    const detached = document.createElement('div');
    detached.addEventListener('x', h);
    const opened = document.open();
    L('D1', opened === document, typeof document.open, document.open.length, document.write.length, document.writeln.length);
    L('D2', document.write('<!doctype html><body><p id="p">x</p></body>'), document.writeln(''));
    document.close();
    document.dispatchEvent(new Event('x')); window.dispatchEvent(new Event('x')); detached.dispatchEvent(new Event('x'));
    L('D3', n);
    document.addEventListener('x', h); document.dispatchEvent(new Event('x')); L('D4', n);
    let threw = null;
    try { Document.prototype.open.call({}); } catch (error) { threw = error.constructor.name; }
    L('D5', threw);
    let writeThrew = null;
    try { Document.prototype.write.call(null, 'x'); } catch (error) { writeThrew = error.constructor.name; }
    L('D6', writeThrew);
    return JSON.stringify(log);
  };
})();
