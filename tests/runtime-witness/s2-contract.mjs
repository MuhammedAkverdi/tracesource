import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireS2Capability } from '../../pilot/runtime/runtime-witness-s2-capabilities.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const fixturePath = new URL('./fixtures/s2-attacks.json', import.meta.url);
export const loadS2Contract = () => JSON.parse(readFileSync(fixturePath, 'utf8'));

export function validateS2Contract(fixture = loadS2Contract()) {
  const errors = [];
  for (const [kind, prefix, count] of [['attacks', 'S2-N', 79], ['positive_controls', 'S2-P', 24]]) {
    const ids = (fixture[kind] ?? []).map(row => row.id);
    if (ids.length !== count || new Set(ids).size !== count ||
        ids.some((id, i) => id !== prefix + String(i + 1).padStart(kind === 'attacks' ? 3 : 2, '0')))
      errors.push('RW_S2_CONTRACT_CASE_IDS');
  }
  const controls = new Map((fixture.positive_controls ?? []).map(row => [row.id, row]));
  for (const attack of fixture.attacks ?? []) {
    if (!controls.has(attack.clean_control) || !Object.hasOwn(fixture.gates ?? {}, attack.reject_gate) ||
        !['UNVERIFIED', 'TRACE_STOPPED', 'UNKNOWN'].includes(attack.expected?.status) ||
        attack.expected?.wrong_confirmed !== 0 || attack.expected?.confirmed_for_affected_claim !== 0)
      errors.push('RW_S2_CONTRACT_ATTACK');
  }
  for (const row of [...(fixture.attacks ?? []), ...(fixture.positive_controls ?? []).map(p => p.negative_control)]) {
    if (!row?.reject_contract) continue;
    const canonical = fixture.reject_contracts?.[row.reject_contract];
    if (!canonical || row.mutation_id !== canonical.mutation_id || row.reject_gate !== canonical.reject_gate ||
        row.expected?.status !== canonical.status || row.expected?.code !== canonical.code ||
        row.expected?.rejection_scope !== canonical.rejection_scope)
      errors.push('RW_S2_CONTRACT_REJECT_ALIAS');
  }
  const preservation = (fixture.positive_controls ?? []).filter(row =>
    Object.values(row.expected?.claims ?? {}).some(state => state !== 'CONFIRMED'));
  if (preservation.length !== 8) errors.push('RW_S2_CONTRACT_PRESERVATION_COUNT');
  if ((fixture.case_expectations ?? []).length !== 40) errors.push('RW_S2_CONTRACT_TWIN_COUNT');
  for (const pin of Object.values(fixture.input_pins ?? {})) {
    // Only repository fixtures are allowed. No customer paths or remote reads.
    if (!['tests/bank-twin-v3/corpus.json', 'tests/bank-twin-v3/template-source-gt.json'].includes(pin.path)) {
      errors.push('RW_S2_CONTRACT_INPUT_PATH'); continue;
    }
    const actual = createHash('sha256').update(readFileSync(resolve(repo, pin.path))).digest('hex');
    if (actual !== pin.sha256) errors.push('RW_S2_CONTRACT_INPUT_PIN');
  }
  return Object.freeze({ state: errors.length ? 'FAIL' : 'CONTRACT_VALID', errors: Object.freeze([...new Set(errors)]) });
}

export function planS2RuntimeContract(fixture = loadS2Contract()) {
  const validated = validateS2Contract(fixture);
  if (validated.state !== 'CONTRACT_VALID') return { state: 'FAIL', exit: 1, issues: validated.errors, cases: [] };
  const controls = new Map(fixture.positive_controls.map(p => [p.id, p]));
  const missingFor = control => requireS2Capability(
    control.expected.claims.CONTROLLER_WEB === 'CONFIRMED' ? 'ROOT_REQUEST' :
      control.expected.claims.UI_SOURCE === 'CONFIRMED' ? 'PARSER_NODE' : 'METHOD_INVOCATION');
  const pending = (id, kind, control) => {
    const missing = missingFor(control);
    // Do not copy the declared expected rejection into an observed result.
    return Object.freeze({ id, kind, state: 'NOT_RUN', code: missing.code, gate: missing.gate, confirmedClaims: 0 });
  };
  const cases = [
    ...fixture.attacks.map(row => pending(row.id, 'ATTACK', controls.get(row.clean_control))),
    ...fixture.positive_controls.map(row => pending(row.id, 'POSITIVE', row)),
    ...fixture.positive_controls.filter(row => Object.values(row.expected.claims).some(state => state !== 'CONFIRMED'))
      .map(row => pending(row.id + '-PRESERVE', 'NEGATIVE_PRESERVATION', row))
  ];
  return Object.freeze({ state: 'NOT_RUN', exit: 3, scope: 'RUNTIME_COLLECTORS_UNAVAILABLE',
    counts: Object.freeze({ attacks: 79, positive: 24, negativePreservation: 8, pass: 0, notRun: cases.length }),
    wrongConfirmed: null, confirmedClaims: 0, cases: Object.freeze(cases) });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2];
  const result = planS2RuntimeContract();
  if (output) { mkdirSync(dirname(resolve(output)), { recursive: true }); writeFileSync(output, JSON.stringify(result, null, 2) + '\n'); }
  console.log(JSON.stringify({ state: result.state, exit: result.exit, counts: result.counts }));
  process.exitCode = result.exit;
}
