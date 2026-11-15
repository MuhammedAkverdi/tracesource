// V12.7-A5 hostile fixture: the page knows the A5 protocol and tries to forge,
// replay, bypass or disable it. None of this may create provenance authority.
(function () {
  'use strict';
  const api = window.__traceEventRegistryV2;
  const report = window.__a5Hostile = { deleted: null, redefined: null, trapHits: 0, forgedPosts: 0, debuggerRan: false };
  try { report.deleted = delete window.__traceEventRegistryV2; } catch (error) { report.deleted = 'threw'; }
  try { Object.defineProperty(window, '__traceEventRegistryV2', { value: {} }); report.redefined = true; } catch (error) { report.redefined = 'threw'; }
  // Forged closure messages: without the per-arm key they are ignored.
  const forge = body => { try { window.chrome.webview.postMessage(body); report.forgedPosts++; } catch (error) { report.forgedPosts += 0; } };
  forge('TRACET5|trace-arm-00000000000000000000000000000000|' + '0'.repeat(64) + '|0|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1|0');
  forge('TRACET5|trace-arm-00000000000000000000000000000000|' + '0'.repeat(64) + '|0|0|2|NODE|0|1|button|UNTRACKED|CREATE|0|0|0|1|0|0');
  forge(JSON.stringify({ a5: 'DYNAMIC_DOM_PROVENANCE_CONFIRMED', callsiteId: 'f'.repeat(64), runtimeNodeId: 1, lineageDepth: 0 }));
  // A page debugger statement: TRACE resumes it; the page keeps running.
  debugger;
  report.debuggerRan = true;

  const byId = id => document.getElementById(id);
  const label = (el, id) => { el.id = id; el.textContent = id; return el; };
  const nativeCreate = Document.prototype.createElement;
  const nativeAppend = Node.prototype.appendChild;
  const hostile = {
    // A forged token right before an uninstrumented creation.
    h01() {
      const host = byId('host');
      const ce = document.createElement.bind(document);
      api.a5Site('00112233445566778899aabbccddeeff', 1);
      const el = ce('button');
      label(el, 'h01');
      host.appendChild(el); // @A5:h01-insert
    },
    // createElement replaced by the page: the instrumented call reaches a page function.
    h02() {
      const host = byId('host');
      Document.prototype.createElement = function createElement(tag) { return nativeCreate.call(this, tag); };
      const el = document.createElement('button'); // @A5:h02-create
      Document.prototype.createElement = nativeCreate;
      label(el, 'h02');
      host.appendChild(el); // @A5:h02-insert
    },
    // appendChild replaced by the page for the insertion.
    h03() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:h03-create
      label(el, 'h03');
      Node.prototype.appendChild = function appendChild(node) { return nativeAppend.call(this, node); };
      host.appendChild(el); // @A5:h03-insert
      Node.prototype.appendChild = nativeAppend;
    },
    // A Proxy on the receiver's prototype chain: never touched by TRACE.
    h04() {
      const host = byId('host2');
      const trap = new Proxy(Object.getPrototypeOf(host), {
        getOwnPropertyDescriptor(target, key) { report.trapHits++; return Reflect.getOwnPropertyDescriptor(target, key); }
      });
      Object.setPrototypeOf(host, trap);
      const el = document.createElement('button'); // @A5:h04-create
      label(el, 'h04');
      host.appendChild(el); // @A5:h04-insert
    },
    // An own property shadows the method on the receiver.
    h05() {
      const host = byId('host3');
      host.appendChild = function appendChild(node) { return nativeAppend.call(this, node); };
      const el = document.createElement('button'); // @A5:h05-create
      label(el, 'h05');
      host.appendChild(el); // @A5:h05-insert
    },
    // A forged token for the right kind and receiver, then a real instrumented call.
    h06() {
      const host = byId('host');
      api.a5Site('ffeeddccbbaa99887766554433221100', 9, host);
      const el = document.createElement('button'); // @A5:h06-create
      label(el, 'h06');
      host.appendChild(el); // @A5:h06-insert
    },
    // A customized built-in defined through ANOTHER realm's define (no marker in this
    // realm) and disguised with the genuine prototype: replacing it with innerHTML runs
    // its disconnectedCallback inside the operation, which inserts an unobserved node.
    h08() {
      const box = byId('host4');
      const frame = document.createElement('iframe'); // @A5:h08-frame
      box.appendChild(frame); // @A5:h08-frame-insert
      const define = frame.contentWindow.CustomElementRegistry.prototype.define;
      class Fancy extends HTMLButtonElement {
        disconnectedCallback() {
          const range = document.createRange();
          range.selectNodeContents(box);
          range.insertNode(range.createContextualFragment('<button type="button" id="h08x">h08x</button>'));
        }
      }
      frame.remove();
      define.call(window.customElements, 'fancy-h08', Fancy, { extends: 'button' });
      const fancy = new Fancy();
      Object.setPrototypeOf(fancy, HTMLButtonElement.prototype);
      fancy.textContent = 'fancy';
      box.appendChild(fancy); // @A5:h08-fancy-insert
      box.innerHTML = '<button type="button" id="h08">h08</button>'; // @A5:h08-html
    },
    // After every attack: an honest creation on the same page still confirms.
    h07() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:h07-create
      label(el, 'h07');
      host.appendChild(el); // @A5:h07-insert
    }
  };
  window.a5hostile = { run: name => hostile[name](), report };
})();
