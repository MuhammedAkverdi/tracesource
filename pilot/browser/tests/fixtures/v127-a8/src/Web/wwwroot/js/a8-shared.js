// V12.7-A8: byte-identical in repositories bank-web and bank-admin at Web/wwwroot/js/a8-shared.js.
(function () {
  'use strict';
  document.getElementById('shared').addEventListener('click', function clickShared() {
    fetch('/api/shared'); // @A8:shared
  });
})();
