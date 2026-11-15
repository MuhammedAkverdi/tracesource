// V12.7-A5 frame fixture (loaded by the top document and by a same-origin iframe).
// Nodes of another document enter the top document only by import or adoption:
// their history outside it is unobserved, so they never confirm.
(function () {
  'use strict';
  if (window.top !== window) {
    window.a5inner = function () {
      const inner = document.getElementById('inner');
      const el = document.createElement('button'); // @A5:frame-inner-create
      el.textContent = 'inner';
      inner.appendChild(el); // @A5:frame-inner-insert
      return el;
    };
    return;
  }
  const byId = id => document.getElementById(id);
  window.a5frame = {
    importFromFrame() {
      const host = byId('host');
      const frame = byId('frame');
      const src = frame.contentWindow.a5inner();
      const el = document.importNode(src, true); // @A5:frame-import
      el.id = 'frame-import';
      host.appendChild(el); // @A5:frame-import-insert
    },
    adoptFromFrame() {
      const host = byId('host');
      const frame = byId('frame');
      const src = frame.contentWindow.a5inner();
      const el = document.adoptNode(src); // @A5:frame-adopt
      el.id = 'frame-adopt';
      host.appendChild(el); // @A5:frame-adopt-insert
    },
    reloadFrame() {
      const frame = byId('frame');
      frame.contentWindow.location.reload();
    },
    detachedFrame() {
      const host = byId('host');
      const frame = document.createElement('iframe'); // @A5:frame-detached-create
      host.appendChild(frame); // @A5:frame-detached-insert
      const fdoc = frame.contentDocument;
      const el = fdoc.createElement('button'); // @A5:frame-detached-foreign
      el.textContent = 'detached';
      frame.remove();
      const adopted = document.adoptNode(el); // @A5:frame-detached-adopt
      adopted.id = 'frame-detached';
      host.appendChild(adopted); // @A5:frame-detached-adopt-insert
    }
  };
})();
