// V12.7 NAV positive fixture ground truth. A document click listener and one
// submit listener per form give the A2 trusted root a real, linked execution; the
// listeners never cancel the default action. No test authority is derived here.
(function () {
  'use strict';
  document.addEventListener('click', function () { window.__navClicks = (window.__navClicks || 0) + 1; });
  var forms = document.querySelectorAll('form');
  for (var i = 0; i < forms.length; i++) {
    forms[i].addEventListener('submit', function () { window.__navSubmits = (window.__navSubmits || 0) + 1; });
  }
  window.__navReady = true;
})();
