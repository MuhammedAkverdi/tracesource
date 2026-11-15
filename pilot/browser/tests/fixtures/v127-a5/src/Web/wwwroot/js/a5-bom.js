// V12.7-A5 fixture: served with a UTF-8 byte order mark (hash and column agreement).
(function () {
  'use strict';
  window.a5bom = function () {
    const host = document.getElementById('host');
    const el = document.createElement('button'); // @A5:bom-create
    el.id = 'bom';
    el.textContent = 'bom';
    host.appendChild(el); // @A5:bom-insert
  };
})();
