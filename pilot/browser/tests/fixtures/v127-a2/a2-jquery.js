// V12.7-A2 real jQuery 3.7.1 bank shape. The oracle records which A1 native
// registrations jQuery's .on() created; it is fixture ground truth, not runtime
// authority. The application callbacks count calls only.
(() => {
  const registry = window.__traceEventRegistryV2;
  const count = () => (registry ? registry.summary().registrationCount : -1);
  const oracle = window.__a2JqOracle = {};
  window.__a2JqApp = 0;
  window.__a2JqDirectApp = 0;
  const before = count();
  $(document).on('click', '.history-action', function appHandler() { window.__a2JqApp++; });
  oracle.delegated = count();
  oracle.delegatedNew = oracle.delegated - before;
  $('#jq-direct').on('click', function directApp() { window.__a2JqDirectApp++; });
  oracle.direct = count();
  oracle.directNew = oracle.direct - oracle.delegated;
})();
