// V12.7-A8: served with CRLF line endings; the snapshot holds the same CRLF bytes.
(function () {
  'use strict';
  document.getElementById('crlf').addEventListener('click', function clickCrlf() {
    fetch('/api/crlf'); // @A8:crlf
  });
})();
