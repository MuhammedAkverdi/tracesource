// V12.7-A8: an eligible untracked source file; it has no HEAD blob.
(function () {
  'use strict';
  document.getElementById('untracked').addEventListener('click', function clickUntracked() {
    fetch('/api/untracked'); // @A8:untracked
  });
})();
