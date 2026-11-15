// V12.7-A8: byte-identical to Admin/wwwroot/js/a8-twin.js; both answer /js/a8-twin.js.
(function () {
  'use strict';
  document.getElementById('twin').addEventListener('click', function clickTwin() {
    fetch('/api/twin'); // @A8:twin
  });
})();
