// V12.7-A5 limit fixture: more wrapped operations than A5 retains. Once the
// operation bound is reached every later origin is an evidence limit, sticky.
(function () {
  'use strict';
  window.a5limit = {
    flood(count) {
      const ce = document.createElement.bind(document);
      for (let i = 0; i < count; i++) ce('i');
    },
    after() {
      const host = document.getElementById('host');
      const el = document.createElement('button'); // @A5:limit-create
      el.id = 'limit';
      el.textContent = 'limit';
      host.appendChild(el); // @A5:limit-insert
    }
  };
})();
