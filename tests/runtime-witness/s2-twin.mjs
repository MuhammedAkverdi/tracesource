import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeWitnessS2Capabilities } from '../../pilot/runtime/runtime-witness-s2-capabilities.mjs';

const kinds = ['UI_SOURCE', 'CONTROLLER_WEB', 'CONTROLLER_API'];
const sourceFields = ['file', 'line', 'column', 'templateScope'];
const methodFields = ['mvid', 'metadataToken'];
const transportFields = ['outgoingInstance', 'sendAttempt', 'hop', 'connectionInstance', 'requestSlot', 'incomingInstance'];
const equal = (a, b, keys) => !!a && !!b && keys.every(k => a[k] !== undefined && a[k] === b[k]);
const ids = Array.from({ length: 40 }, (_, i) => `BT2-${String(i + 1).padStart(3, '0')}`);
const complete = rows => Array.isArray(rows) && rows.length === 40 &&
  new Set(rows.map(r => r?.id)).size === 40 && ids.every(id => rows.some(r => r?.id === id));

// This evaluates a measurement against a SEPARATE native/source/method/transport
// oracle. It does not create claims or confer authority on a JSON report. Synthetic
// sentinels exercise this function; there is currently no actual S2 runtime driver.
export function measureS2Twin({ baseline, candidate, oracles } = {}) {
  if (![baseline, candidate, oracles].every(complete))
    return { state: 'NOT_RUN', exit: 3, code: 'UNVERIFIED_RW_S2_MEASUREMENT_INCOMPLETE',
      baseline: null, counts: null, wrongConfirmed: null, issues: [] };
  const summarize = rows => Object.fromEntries(['UI', ...kinds].map(kind =>
    [kind, rows.filter(r => kind === 'UI' ? r.uiConfirmed === true : r.claims?.[kind]?.state === 'CONFIRMED').length]));
  const before = summarize(baseline), counts = { UI: 0, UI_SOURCE: 0, CONTROLLER_WEB: 0, CONTROLLER_API: 0 };
  const issues = []; let wrongConfirmed = 0, oracleMissing = false;
  const covered = new Set();
  for (const row of candidate) {
    const oracle = oracles.find(o => o.id === row.id);
    if (row.uiConfirmed === true) {
      if (oracle.nativeInput !== true) { wrongConfirmed++; issues.push('WRONG_UI:' + row.id); }
      else counts.UI++;
    }
    for (const kind of kinds) {
      const claim = row.claims?.[kind]; if (claim?.state !== 'CONFIRMED') continue;
      const truth = oracle.claims?.[kind];
      if (!truth || kind === 'CONTROLLER_API' && !oracle.transport) {
        oracleMissing = true; issues.push('MEASUREMENT_ORACLE_MISSING:' + row.id); continue;
      }
      const right = oracle.nativeInput === true && equal(claim.source, truth.source, sourceFields) &&
        (kind === 'UI_SOURCE' || equal(claim.method, truth.method, methodFields)) &&
        (kind !== 'CONTROLLER_API' || equal(claim.transport, oracle.transport, transportFields));
      if (!right) { wrongConfirmed++; issues.push('WRONG_' + kind + ':' + row.id); continue; }
      counts[kind]++; covered.add(row.id);
    }
  }
  for (const kind of Object.keys(counts)) if (counts[kind] < before[kind]) issues.push('VALUE_REGRESSION_' + kind);
  // Counts alone cannot hide a loss in a different case at the same depth.
  for (const old of baseline) {
    const next = candidate.find(row => row.id === old.id);
    if (old.uiConfirmed === true && next.uiConfirmed !== true) issues.push('CASE_VALUE_REGRESSION:' + old.id);
    for (const kind of kinds) if (old.claims?.[kind]?.state === 'CONFIRMED' && next.claims?.[kind]?.state !== 'CONFIRMED')
      issues.push('CASE_VALUE_REGRESSION:' + old.id);
  }
  const state = wrongConfirmed || issues.some(i => i.includes('REGRESSION')) ? 'FAIL' : oracleMissing ? 'NOT_RUN' : 'MEASUREMENT_CONSISTENT';
  return { state, exit: state === 'FAIL' ? 1 : state === 'NOT_RUN' ? 3 : 0,
    scope: 'MEASUREMENT_CHECK_ONLY_NOT_CLAIM_AUTHORITY', baseline: before, counts,
    coveredCases: covered.size, wrongConfirmed: oracleMissing && !wrongConfirmed ? null : wrongConfirmed,
    issues: [...new Set(issues)] };
}

export function unavailableS2TwinMeasurement() {
  return { state: 'NOT_RUN', exit: 3, code: 'UNVERIFIED_RW_S2_RUNTIME_COLLECTORS_UNAVAILABLE',
    baseline: null, counts: null, wrongConfirmed: null, total: 40,
    missingCapabilities: runtimeWitnessS2Capabilities().map(row => row.name) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = unavailableS2TwinMeasurement();
  if (process.argv[2]) {
    const path = resolve(process.argv[2]); mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(result, null, 2) + '\n');
  }
  console.log(JSON.stringify({ state: result.state, exit: result.exit, code: result.code }));
  process.exitCode = result.exit;
}
