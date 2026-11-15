import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const entryOperations = ['js-control', 'href-setter', 'window-location-setter', 'assign', 'replace'];
export const positiveCases = ['literal-href', 'literal-assign', 'literal-replace', 'select-inline'];
export const negativeCases = ['delayed-timeout', 'delayed-promise', 'second-interaction', 'window-open',
  'iframe-location', 'history-pushstate', 'history-replacestate', 'location-reload', 'hash-change', 'same-url',
  'beforeunload-cancel', 'proxy-location', 'other-realm-setter', 'eval-call', 'function-call',
  'synthetic-select', 'synthetic-click'];

// Measurement completeness is separate from authority feasibility. This never
// authorizes a navigation, even when a native breakpoint actually fires.
export function evaluateProbe(result) {
  if (!result || result.failures !== 0 || !Array.isArray(result.results)) throw Error('NAV_JS_PROBE_FAILED');
  const required = [...entryOperations, ...positiveCases, ...negativeCases];
  if (result.results.length !== required.length) throw Error('NAV_JS_PROBE_INCOMPLETE');
  const rows = new Map();
  for (const row of result.results) {
    if (!row || !required.includes(row.operation) || rows.has(row.operation) ||
        typeof row.registered !== 'boolean' || !Number.isSafeInteger(row.hits) || row.hits < 0 || row.hits > 64)
      throw Error('NAV_JS_PROBE_MALFORMED');
    rows.set(row.operation, row);
    const keys = entryOperations.includes(row.operation)
      ? ['operation', 'function', 'registered', 'refusal', 'hits', 'pauses']
      : ['operation', 'layer', 'expectedSupported', 'registered', 'hits', 'trusted', 'order'];
    if (Object.keys(row).some(k => !keys.includes(k))) throw Error('NAV_JS_PROBE_FIELD_NOT_ALLOWED');
    if (entryOperations.includes(row.operation) && (typeof row.function !== 'boolean' ||
        !Number.isSafeInteger(row.pauses) || row.pauses !== 0 ||
        row.refusal != null && row.refusal !== 'NATIVE_FUNCTION_BREAKPOINT_REFUSED'))
      throw Error('NAV_JS_PROBE_ENTRY_MALFORMED');
  }
  const control = rows.get('js-control');
  if (control.function !== true || !control.registered || control.hits !== 1 || control.pauses !== 0)
    throw Error('NAV_JS_PROBE_CONTROL_FAILED');
  for (const name of [...positiveCases, ...negativeCases]) {
    const row = rows.get(name);
    if (row.layer !== 'NATIVE_FEASIBILITY_OBSERVED' || row.expectedSupported !== positiveCases.includes(name) ||
        ![true, false, null].includes(row.trusted) || !Array.isArray(row.order) || row.order.length > 256 ||
        !row.order.every(s => typeof s === 'string' && /^(?:SETTER_BREAKPOINT|TRUSTED_ROOT|SYNTHETIC_ROOT|CDP_REASON_(?:scriptInitiated|reload|anchorClick|OTHER)|CDP_DOCUMENT_(?:script|other|unknown)_STACK_\d{1,3})$/.test(s)))
      throw Error('NAV_JS_PROBE_MATRIX_MALFORMED');
  }
  const observedRoots = positiveCases.every(name => rows.get(name).trusted === true);
  const syntheticRoots = ['synthetic-select', 'synthetic-click'].every(name => rows.get(name).trusted === false);
  if (!observedRoots || !syntheticRoots) throw Error('NAV_JS_PROBE_ROOT_CONTROL_FAILED');
  const entryObserved = entryOperations.slice(1).every(name => rows.get(name).registered && rows.get(name).hits === 1);
  const positiveEntryObserved = positiveCases.every(name => rows.get(name).registered && rows.get(name).hits === 1);
  return { measurement: 'COMPLETE', cases: required.length, negativeFixtures: negativeCases.length,
    nativeEntryWitness: entryObserved && positiveEntryObserved ? 'OBSERVED_NOT_AUTHORITY' : 'NOT_ESTABLISHED',
    navImplementation: 'PENDING', liveWrongConfirmed: 'NOT_RUN', results: result.results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw Error('NAV_JS_PROBE_PATH_REQUIRED');
  const lines = readFileSync(input, 'utf8').split(/\r?\n/).filter(s => s.startsWith('{'));
  if (lines.length !== 1) throw Error('NAV_JS_PROBE_RECEIPT_AMBIGUOUS');
  const report = evaluateProbe(JSON.parse(lines[0]));
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, results: undefined }));
}
