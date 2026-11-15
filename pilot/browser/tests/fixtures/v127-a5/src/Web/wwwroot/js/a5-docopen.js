// V12.7-A5 document-generation fixture: a node created before document.open()
// replaced the document must never confirm in the new generation.
(function () {
  'use strict';
  const held = {};
  window.a5docopen = {
    before() {
      const el = document.createElement('button'); // @A5:gen-old-create
      el.id = 'gen-old';
      el.textContent = 'gen-old';
      held.old = el;
      const host = document.getElementById('host');
      host.appendChild(el); // @A5:gen-old-insert
    },
    reset() {
      document.open();
      document.write('<!doctype html><html><head><title>A5 generation 1</title><style>button{min-width:48px;min-height:22px}</style></head><body><section id="host"></section></body></html>');
      document.close();
    },
    reinsert() {
      const host = document.getElementById('host');
      const el = held.old;
      host.appendChild(el); // @A5:gen-old-reinsert
    },
    fresh() {
      const host = document.getElementById('host');
      const el = document.createElement('button'); // @A5:gen-new-create
      el.id = 'gen-new';
      el.textContent = 'gen-new';
      host.appendChild(el); // @A5:gen-new-insert
    }
  };
})();
