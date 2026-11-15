// V12.7-A5 early fixture: a deferred script (runs after parsing, before DOMContentLoaded).
(function () {
  'use strict';
  const host = document.getElementById('host');
  const el = document.createElement('button'); // @A5:defer-create
  el.id = 'early-defer';
  el.textContent = 'defer';
  host.appendChild(el); // @A5:defer-insert
})();
