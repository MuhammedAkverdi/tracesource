// Explicit fixture action metadata wins over a broad reporting category.
// This selects an arm only; the runtime witness and CDP decide the evidence.
export function nativeNavigationKind(step, category, enabled) {
  if (!enabled) return null;
  if (step.navigationKind !== undefined) {
    if (!['LINK_NAV', 'FORM_NATIVE', 'JS_LOCATION', null].includes(step.navigationKind))
      throw new Error('TWIN_NAVIGATION_KIND_INVALID');
    return step.navigationKind;
  }
  if (/^BT2-03[1-7]$/.test(step.caseId) || step.caseId === 'BT2-039') return 'JS_LOCATION';
  return category === 'navigation' ? 'LINK_NAV'
    : ['form-post', 'enter-submit'].includes(category) ? 'FORM_NATIVE' : null;
}
