// V12.7-A8: the target of one-byte mismatch and live-edit attempts.
(function () {
  'use strict';
  document.getElementById('local').addEventListener('click', function clickLocal() {
    fetch('/api/edit'); // @A8:edit
  });
})();
