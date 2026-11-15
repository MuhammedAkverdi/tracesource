// V12.7-A5 fixture: a U+2028 line separator inside a string literal. TypeScript and
// V8 line numbering of such a file is not modeled, so no callsite here is supported.
(function () {
  'use strict';
  const separator = 'a b';
  window.a5ls = function () {
    const host = document.getElementById('host');
    const el = document.createElement('button'); // @A5:ls-create
    el.id = 'ls';
    el.textContent = 'ls' + separator.length;
    host.appendChild(el); // @A5:ls-insert
  };
})();
