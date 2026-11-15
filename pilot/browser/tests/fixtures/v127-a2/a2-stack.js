// V12.7-A2 FIX1 INSTRUMENTATION_STACK_BOUNDARY. Common stack-sensitive patterns
// inside listeners must behave identically with and without TRACE. The raw
// frame count is reported separately: TRACE's wrapper adds one frame, and no
// TRACE decision ever reads Error.stack.
(() => {
  window.__a2Stack = () => {
    const log = [];
    const L = (...parts) => { log.push(parts.map(String).join('|')); };
    const make = () => { const el = document.createElement('button'); document.body.appendChild(el); return el; };
    let frames = -1, limitedFrames = -1;
    const b = make();
    b.addEventListener('click', function namedHandlerOne() {
      try { throw new TypeError('A2_STACK'); } catch (error) {
        const lines = error.stack.split('\n');
        L('S1', error.name, error.message, error instanceof TypeError, lines[0], lines[1].includes('namedHandlerOne'), error.stack.includes('namedHandlerOne'));
        frames = lines.length;
      }
      const holder = {};
      Error.captureStackTrace(holder);
      L('S2', typeof holder.stack, holder.stack.split('\n')[1].includes('namedHandlerOne'));
      function inner() { return new Error('x').stack.split('\n')[1].includes('inner'); }
      L('S3', inner());
    });
    b.click();

    const onError = event => {
      if (event.error && event.error.message === 'A2_UNCAUGHT') {
        L('S4', event.message, event.lineno, event.colno, event.error instanceof RangeError, String(event.filename).endsWith('/v127-a2/a2-stack.js'));
        event.preventDefault();
      }
    };
    window.addEventListener('error', onError);
    const c = make();
    c.addEventListener('click', function namedThrower() { throw new RangeError('A2_UNCAUGHT'); });
    c.click();
    window.removeEventListener('error', onError);

    const prior = Error.stackTraceLimit;
    Error.stackTraceLimit = 1;
    const d = make();
    d.addEventListener('click', function limited() {
      const stack = new Error('y').stack;
      limitedFrames = stack.split('\n').length;
      L('S5', limitedFrames, stack.includes('limited'));
    });
    d.click();
    Error.stackTraceLimit = prior;

    let depth = 0;
    const recurse = () => { depth++; if (depth < 5000) recurse(); };
    const e = make();
    e.addEventListener('click', () => { depth = 0; recurse(); L('S6', depth); });
    e.click();

    const f = make();
    f.addEventListener('click', { handleEvent: function namedObjectHandler() { L('S7', new Error('z').stack.split('\n')[1].includes('namedObjectHandler')); } });
    f.click();
    for (const el of [b, c, d, e, f]) el.remove();
    return JSON.stringify({ parity: log, frames });
  };
})();
