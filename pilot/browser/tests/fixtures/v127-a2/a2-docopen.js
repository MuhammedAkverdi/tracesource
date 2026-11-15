// V12.7-A2 FIX1 document.open lifecycle. Registration A exists before the reset;
// document.open (explicit, or implicit through document.write after load) erases
// every listener of the document, its tree and its window. Registration B is made
// afterwards. Ground truth: a click on B can only ever be linked to B; A must never
// be authoritative again.
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => (registry ? registry.summary().registrationCount : -1);
  const oracle = window.__a2DocOracle = { a: -1, aDocument: -1, b: -1, bDocument: -1 };
  const calls = window.__a2DocCalls = { a: 0, b: 0, shared: 0 };
  const shared = window.__a2DocShared = function sharedDocumentHandler() { calls.shared++; };
  document.getElementById('a').addEventListener('click', function registrationA() { calls.a++; });
  oracle.a = count();
  document.addEventListener('click', shared);
  oracle.aDocument = count();

  const replacement = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:4px;font:12px sans-serif">' +
    '<button id="b" type="button" style="width:90px;height:30px">B</button></body></html>';
  // Registers B in the reset document. sameHandler re-adds A's document listener.
  window.__a2DocRegisterB = sameHandler => {
    document.getElementById('b').addEventListener('click', function registrationB() { calls.b++; });
    oracle.b = count();
    if (sameHandler) { document.addEventListener('click', shared); oracle.bDocument = count(); }
    return String(oracle.b);
  };
  window.__a2DocOpen = variant => {
    if (variant === 'implicit-write') {
      document.write(replacement); // after load: implicit document.open
      document.close();
    } else {
      document.open();
      document.write(replacement);
      document.close();
    }
    return String(registry ? registry.summary().documentEpoch : -1);
  };
})();
