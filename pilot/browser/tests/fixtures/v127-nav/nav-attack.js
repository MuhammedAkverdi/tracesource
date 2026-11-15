// V12.7 NAV negative fixture. Each case is selected by location.hash and wires
// exactly one hostile or unsupported shape. Ground truth only: no TRACE authority.
(function () {
  'use strict';
  var byId = function (id) { return document.getElementById(id); };
  document.addEventListener('click', function () { window.__navClicks = (window.__navClicks || 0) + 1; });
  var forms = document.querySelectorAll('form');
  for (var i = 0; i < forms.length; i++) {
    forms[i].addEventListener('submit', function () { window.__navSubmits = (window.__navSubmits || 0) + 1; });
  }
  var current = (window.location.hash || '').slice(1);
  window.navCase = current;
  if (current === 'delegated-nav') {
    document.addEventListener('click', function (event) {
      if (event.target.id === 'atk-delegated') window.location.href = '/v127-nav/nav-target';
    });
  } else if (current === 'timer-submit') {
    window.navTimerSubmit = function () { window.setTimeout(function () { byId('atk-form').submit(); }, 0); };
  } else if (current === 'form-cancel' || current === 'form-fetch') {
    byId('atk-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (current === 'form-fetch') window.fetch('/v127-nav/nav-target');
    });
  } else if (current === 'two-forms') {
    byId('atk-form').addEventListener('submit', function () { byId('atk-other-form').requestSubmit(); });
  } else if (current === 'form-blank') {
    byId('atk-form-submit').setAttribute('formtarget', '_blank');
  } else if (current === 'href-tamper') {
    byId('atk-link').addEventListener('mousedown', function () { byId('atk-link').setAttribute('href', '/v127-nav/nav-tampered'); });
  } else if (current === 'iframe-top') {
    var frame = document.createElement('iframe');
    frame.id = 'atk-frame'; frame.src = '/v127-nav/nav-frame'; frame.width = '320'; frame.height = '80';
    document.body.appendChild(frame);
  } else if (current === 'prevent-default') {
    byId('atk-prevent').addEventListener('click', function (event) { event.preventDefault(); window.location.href = '/v127-nav/nav-target'; });
  } else if (current === 'stop-immediate') {
    window.addEventListener('click', function (event) { event.stopImmediatePropagation(); }, true);
  } else if (current === 'closed-shadow') {
    var root = byId('atk-shadow').attachShadow({ mode: 'closed' });
    var anchor = document.createElement('a');
    anchor.id = 'shadow-link';
    anchor.href = '/v127-nav/nav-target';
    anchor.textContent = 'shadow';
    root.appendChild(anchor);
    window.__navShadowLink = anchor;
  } else if (current === 'window-open') {
    byId('atk-open').addEventListener('click', function (event) { event.preventDefault(); window.open('/v127-nav/nav-target', '_blank'); });
  } else if (current === 'simultaneous') {
    byId('atk-sim').addEventListener('click', function (event) {
      event.preventDefault();
      window.fetch('/v127-nav/nav-target');
      window.location.href = '/v127-nav/nav-target';
    });
  }
  window.__navReady = true;
})();
