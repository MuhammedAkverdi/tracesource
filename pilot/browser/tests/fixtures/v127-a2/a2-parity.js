// V12.7-A2 semantic parity battery. The same script runs in an uninstrumented
// WebView2, an instrumented one, and inside an armed interaction; the three logs
// must be byte-identical. Structural facts only; no DOM text or value is logged.
(() => {
  window.__a2Parity = () => {
    const log = [];
    const L = (...parts) => { log.push(parts.map(String).join('|')); };
    const box = document.createElement('div');
    document.body.appendChild(box);
    const make = (tag, parent = box) => { const el = document.createElement(tag); parent.appendChild(el); return el; };

    // P1 order, this, currentTarget, phases, dispatch return value
    {
      const parent = make('div'); const child = make('button', parent);
      parent.addEventListener('click', function (e) { L('P1', 'pcap', this === parent, e.currentTarget === parent, e.eventPhase); }, true);
      child.addEventListener('click', function (e) { L('P1', 'c1', this === child, e.currentTarget === child, e.eventPhase, e.target === child); });
      child.addEventListener('click', function (e) { L('P1', 'c2', e.eventPhase); }, true);
      parent.addEventListener('click', function (e) { L('P1', 'pbub', e.eventPhase); });
      const onWindow = function (e) { if (e.target === child) L('P1', 'wbub', this === window, e.eventPhase); };
      const onDocument = function (e) { if (e.target === child) L('P1', 'dcap', this === document, e.eventPhase); };
      window.addEventListener('click', onWindow);
      document.addEventListener('click', onDocument, true);
      L('P1', 'ret', child.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
      window.removeEventListener('click', onWindow);
      document.removeEventListener('click', onDocument, true);
    }

    // P2 exceptions: identity, reporting location, later listeners still run
    {
      const el = make('button'); const thrown = new Error('A2_PARITY_THROW');
      const onError = e => {
        if (e.error === thrown || e.error === 'A2_PRIMITIVE') {
          L('P2', 'err', e.error === thrown, typeof e.error, e.lineno, e.colno, String(e.filename).endsWith('/v127-a2/a2-parity.js'), e.message);
          e.preventDefault();
        }
      };
      window.addEventListener('error', onError);
      el.addEventListener('click', () => { L('P2', 'before'); throw thrown; });
      el.addEventListener('click', () => { L('P2', 'after'); });
      L('P2', 'ret', el.dispatchEvent(new Event('click')));
      const el2 = make('button');
      el2.addEventListener('click', () => { throw 'A2_PRIMITIVE'; });
      el2.dispatchEvent(new Event('click'));
      window.removeEventListener('error', onError);
    }

    // P3 stopPropagation / stopImmediatePropagation
    {
      const p = make('div'); const c = make('button', p);
      c.addEventListener('click', e => { L('P3', 'c'); e.stopPropagation(); });
      p.addEventListener('click', () => L('P3', 'p-must-not-run'));
      c.dispatchEvent(new Event('click', { bubbles: true }));
      const d = make('button');
      d.addEventListener('click', e => { L('P3', 'i1'); e.stopImmediatePropagation(); });
      d.addEventListener('click', () => L('P3', 'i2-must-not-run'));
      d.dispatchEvent(new Event('click'));
    }

    // P4 preventDefault / passive
    {
      const cb = make('input'); cb.type = 'checkbox';
      cb.addEventListener('click', e => e.preventDefault());
      cb.click(); L('P4', 'prevent', cb.checked);
      const pb = make('input'); pb.type = 'checkbox';
      pb.addEventListener('click', e => { e.preventDefault(); L('P4', 'passiveDP', e.defaultPrevented); }, { passive: true });
      pb.click(); L('P4', 'passive', pb.checked);
      const q = make('span'); const ev = new Event('x', { cancelable: true });
      q.addEventListener('x', e => e.preventDefault());
      L('P4', 'ret', q.dispatchEvent(ev), ev.defaultPrevented);
    }

    // P5 once / AbortSignal / remove with the original listener
    {
      const b = make('button');
      let n = 0; b.addEventListener('click', () => n++, { once: true }); b.click(); b.click(); L('P5', 'once', n);
      const ac = new AbortController(); let m = 0;
      b.addEventListener('click', () => m++, { signal: ac.signal }); b.click(); ac.abort(); b.click(); L('P5', 'signal', m);
      const pre = new AbortController(); pre.abort(); let q = 0;
      b.addEventListener('click', () => q++, { signal: pre.signal }); b.click(); L('P5', 'preAborted', q);
      let r = 0; const rh = () => r++; b.addEventListener('click', rh); b.removeEventListener('click', rh); b.click(); L('P5', 'removed', r);
      let s = 0; const sh = () => s++; b.addEventListener('click', sh, true); b.removeEventListener('click', sh, false); b.click(); L('P5', 'mismatch', s);
      let t = 0; const th = () => t++;
      b.addEventListener('click', th, { once: true }); b.click(); b.addEventListener('click', th, { once: true }); b.click(); b.click(); L('P5', 'onceReadd', t);
    }

    // P6 duplicate registration rules
    {
      const p = make('div'); const c = make('button', p); const o = make('button'); let n = 0;
      const h = function (e) { n++; L('P6', this === p ? 'p' : this === c ? 'c' : 'o', e.eventPhase); };
      c.addEventListener('click', h); c.addEventListener('click', h); c.addEventListener('click', h, false); c.addEventListener('click', h, { capture: false });
      p.addEventListener('click', h, true); p.addEventListener('click', h, false);
      o.addEventListener('click', h);
      c.click(); o.click(); L('P6', 'n', n);
      p.removeEventListener('click', h, true); c.click(); L('P6', 'afterRemoveCapture', n);
    }

    // P7 handleEvent objects
    {
      const b = make('button'); let reads = 0;
      const obj = { get handleEvent() { reads++; return function (e) { L('P7', 'this', this === obj, e.currentTarget === b); }; } };
      b.addEventListener('click', obj); b.click(); b.click(); L('P7', 'reads', reads);
      b.removeEventListener('click', obj);
      const swap = { handleEvent() { L('P7', 'first'); swap.handleEvent = function () { L('P7', 'second', this === swap); }; } };
      b.addEventListener('click', swap); b.click(); b.click(); b.removeEventListener('click', swap);
      const bad = { handleEvent: 42 }; const c = make('button'); let err = null;
      const onErr = e => { err = e; e.preventDefault(); };
      window.addEventListener('error', onErr);
      c.addEventListener('click', bad); c.addEventListener('click', () => L('P7', 'afterBad')); c.click();
      window.removeEventListener('error', onErr);
      L('P7', 'bad', !!err && err.error instanceof TypeError, err && err.message);
      const frozen = Object.freeze({ handleEvent() { L('P7', 'frozen'); } });
      b.addEventListener('click', frozen); b.click(); b.removeEventListener('click', frozen); b.click();
      const fn = function () { L('P7', 'callable', this === d); };
      fn.handleEvent = () => L('P7', 'callable-handleEvent-must-not-run');
      const d = make('button'); d.addEventListener('click', fn); d.click();
    }

    // P8 Proxy / getter / frozen / sealed options and a Proxy listener object
    {
      const b = make('button'); let reads = 0, traps = 0;
      const proxy = new Proxy({}, {
        get(_t, k) { reads++; return k === 'capture' ? true : undefined; },
        has() { traps++; return false; }, getOwnPropertyDescriptor() { traps++; return undefined; },
        ownKeys() { traps++; return []; }, getPrototypeOf() { traps++; return Object.prototype; }
      });
      const h = () => L('P8', 'call');
      b.addEventListener('click', h, proxy); b.click(); b.removeEventListener('click', h, proxy); b.click();
      L('P8', 'proxy', reads, traps);
      let greads = 0;
      const getter = { get capture() { greads++; return false; }, get once() { greads++; return false; }, get passive() { greads++; return false; } };
      b.addEventListener('click', h, getter); b.click(); b.removeEventListener('click', h, getter); b.click(); L('P8', 'getter', greads);
      const frozen = Object.freeze({ capture: true }); const sealed = Object.seal({ capture: false });
      b.addEventListener('click', h, frozen); b.addEventListener('click', h, sealed); b.click();
      L('P8', 'frozen-sealed', Object.isFrozen(frozen), Object.isSealed(sealed));
      b.removeEventListener('click', h, frozen); b.removeEventListener('click', h, sealed); b.click();
      let lget = 0;
      const plist = new Proxy({ handleEvent() { L('P8', 'plist'); } }, { get(t, k, r) { lget++; return Reflect.get(t, k, r); } });
      const c = make('button'); c.addEventListener('click', plist); c.click(); L('P8', 'plistGets', lget);
    }

    // P9 nested synchronous dispatch, programmatic child click, bounded recursion
    {
      const a = make('button'); const inner = make('span'); const child = make('button');
      inner.addEventListener('a2inner', e => L('P9', 'inner', e.isTrusted));
      child.addEventListener('click', e => L('P9', 'child', e.isTrusted));
      a.addEventListener('click', () => { L('P9', 'outer-start'); inner.dispatchEvent(new CustomEvent('a2inner')); child.click(); L('P9', 'outer-end'); });
      a.click();
      let depth = 0; const r = make('button');
      r.addEventListener('a2recurse', () => { depth++; if (depth < 12) r.dispatchEvent(new Event('a2recurse')); });
      r.dispatchEvent(new Event('a2recurse')); L('P9', 'recursion', depth);
    }

    // P10 Error.prepareStackTrace is never invoked by listener dispatch itself
    {
      let calls = 0; const prior = Error.prepareStackTrace;
      Error.prepareStackTrace = () => { calls++; return 'x'; };
      const b = make('button'); b.addEventListener('click', () => L('P10', 'handler')); b.click(); L('P10', 'noStackAccess', calls);
      b.addEventListener('click', () => { void new Error('probe').stack; }); b.click(); L('P10', 'stackAccess', calls);
      Error.prepareStackTrace = prior;
    }

    // P11 B2-01: malicious jQuery/$ values are never inspected
    {
      let getterCalls = 0;
      const candidate = { get event() { getterCalls++; throw new Error('APP'); }, get fn() { getterCalls++; return {}; }, get jquery() { getterCalls++; return 'x'; } };
      const priorJ = window.jQuery, prior$ = window.$;
      window.jQuery = candidate; window.$ = candidate;
      const b = make('button'); b.addEventListener('click', () => L('P11', 'h')); b.click();
      L('P11', 'getter', getterCalls, window.jQuery === candidate && window.$ === candidate);
      window.jQuery = priorJ; window.$ = prior$;
    }

    // P12 open and closed Shadow DOM
    {
      const host = make('div'); const root = host.attachShadow({ mode: 'open' });
      const inner = document.createElement('button'); root.appendChild(inner);
      const seen = [];
      inner.addEventListener('click', e => seen.push('inner:' + e.composedPath().length));
      const f = e => { if (e.composedPath()[0] === inner) seen.push('doc:' + e.composedPath().length + ':' + (e.target === host)); };
      document.addEventListener('click', f); inner.click(); document.removeEventListener('click', f);
      L('P12', 'open', seen.join(','));
      const chost = make('div'); const croot = chost.attachShadow({ mode: 'closed' });
      const cin = document.createElement('button'); croot.appendChild(cin);
      const cseen = [];
      cin.addEventListener('click', e => cseen.push('in:' + e.composedPath().length));
      const g = e => { if (e.target === chost) cseen.push('doc:' + e.composedPath().length); };
      document.addEventListener('click', g); cin.click(); document.removeEventListener('click', g);
      L('P12', 'closed', cseen.join(','));
    }

    // P13 listener list changes during dispatch
    {
      const b = make('button');
      const late = () => L('P13', 'late');
      const second = () => L('P13', 'second-must-not-run');
      b.addEventListener('click', () => { L('P13', 'first'); b.removeEventListener('click', second); b.addEventListener('click', late); });
      b.addEventListener('click', second); b.click(); L('P13', '--'); b.click();
    }

    // P14 return values, invalid listeners, unqualified global registration
    {
      const b = make('button');
      L('P14', b.addEventListener('click', () => 5), b.removeEventListener('click', () => 5));
      let threw = null; try { b.addEventListener('click', 42); } catch (e) { threw = e.constructor.name; }
      L('P14', 'primitive', threw, b.addEventListener('click', null));
      let g = 0; const gh = () => g++;
      addEventListener('a2global', gh); window.dispatchEvent(new Event('a2global'));
      removeEventListener('a2global', gh); window.dispatchEvent(new Event('a2global'));
      L('P14', 'global', g);
    }

    // P15 the same Event object dispatched twice
    {
      const b = make('button'); let n = 0; b.addEventListener('x', () => n++);
      const ev = new Event('x'); b.dispatchEvent(ev); b.dispatchEvent(ev); L('P15', n);
    }

    box.remove();
    return JSON.stringify(log);
  };

  const run = document.getElementById('run-parity');
  if (run) run.addEventListener('click', () => { window.__a2ParityResult = window.__a2Parity(); });
})();
