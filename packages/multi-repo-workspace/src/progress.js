// BANK HOTFIX 005: coarse, deterministic operator progress. Events carry phase
// names and exact counters only — never file names, source text or evidence.
export function notifyProgress(progress, event) {
  if (typeof progress !== 'function') return;
  try { progress(Object.freeze({ ...event, counters: Object.freeze({ ...(event.counters || {}) }) })); }
  catch { /* progress output never affects analysis */ }
}
