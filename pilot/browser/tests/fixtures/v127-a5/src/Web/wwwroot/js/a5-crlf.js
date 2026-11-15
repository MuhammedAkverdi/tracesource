// V12.7-A5 fixture: served with CRLF line endings (line/column agreement).
(function () {
  'use strict';
  window.a5crlf = function () {
    const host = document.getElementById('host');
    const el = document.createElement('button'); // @A5:crlf-create
    el.id = 'crlf';
    el.textContent = 'crlf';
    host.appendChild(el); // @A5:crlf-insert
  };
})();
