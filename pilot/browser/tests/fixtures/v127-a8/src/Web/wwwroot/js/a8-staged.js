// V12.7-A8: a staged change; the snapshot holds the working-tree bytes (not the index, not HEAD).
(function () {
  'use strict';
  document.getElementById('staged').addEventListener('click', function clickStaged() {
    fetch('/api/staged'); // @A8:staged
  });
})();
