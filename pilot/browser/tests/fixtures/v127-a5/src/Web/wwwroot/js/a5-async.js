// V12.7-A5 early fixture: an async script (runs whenever it arrives).
(function () {
  'use strict';
  const make = () => {
    const host = document.getElementById('host');
    const el = document.createElement('button'); // @A5:async-create
    el.id = 'early-async';
    el.textContent = 'async';
    host.appendChild(el); // @A5:async-insert
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', make);
  else make();
})();
