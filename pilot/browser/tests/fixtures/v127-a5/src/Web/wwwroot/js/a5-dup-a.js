// V12.7-A5 fixture: two analyzed files with identical bytes. Which path the browser
// ran is not knowable from the served text, so no callsite here is exact.
(function () {
  'use strict';
  window.a5dup = function () {
    const host = document.getElementById('host');
    const el = document.createElement('button'); // @A5:dup-create
    el.id = 'dup';
    el.textContent = 'dup';
    host.appendChild(el); // @A5:dup-insert
  };
})();
