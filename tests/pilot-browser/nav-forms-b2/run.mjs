import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const out = '.trace/nav-forms-a3';
mkdirSync(out, { recursive: true });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const head = git('rev-parse', 'HEAD'), clean = git('status', '--porcelain') === '';
const sources = ['nav-witness.js', 'nav-causality.js', 'NavigationCausality.cs', 'NavigationCdpVerification.cs'];
const digests = () => Object.fromEntries(sources.map(name => [name, createHash('sha256')
  .update(readFileSync('pilot/browser/src/TraceBrowser/Trace/' + name)).digest('hex')]));
const sourceDigests = digests();
const steps = [];
for (const name of Object.keys(process.env))
  if (/^TRACE_.*(?:ASSUM|BYPASS|KEY_OFF|DIAG)/.test(name)) throw new Error('NAV_FORMS_DIAGNOSTIC_ENV_PRESENT');
function run(name, command, args, env = {}) {
  const p = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 240000,
    maxBuffer: 16 * 1024 * 1024, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', NuGetAudit: 'false', ...env } });
  writeFileSync(`${out}/${name}.log`, (p.stdout ?? '') + (p.stderr ?? ''));
  writeFileSync(`${out}/${name}.exit`, `${p.status}\n`);
  steps.push({ name, exit: p.status, error: p.error?.code ?? null });
  if (p.status !== 0 || p.error) throw new Error('NAV_FORMS_STEP_FAILED:' + name);
}
let error = null, b1, delta, extra, k6;
try {
  run('b1', 'node', ['tests/pilot-browser/nav-forms-b1/run.mjs'], { TRACE_NAV_CORPUS_OUT: out + '/b1' });
  b1 = JSON.parse(readFileSync(out + '/b1/focused-results.json'));
  if (!b1.runs.every(r => r.ok && r.exit === 0 && r.failed === 0 && r.wrong === 0) ||
    b1.runs.reduce((sum, r) => sum + r.cases, 0) !== 149) throw new Error('NAV_FORMS_B1_COUNT_OR_WRONG');
  run('delta-vm', 'node', ['tests/pilot-browser/nav-forms-b2/delta-vm.mjs']);
  run('delta-build', 'dotnet', ['build', 'tests/pilot-browser/nav-forms-b2/Delta.csproj', '-c', 'Release',
    '--source', join(process.env.USERPROFILE, '.nuget/packages'), '-p:NuGetAudit=false', '--nologo', '-v', 'quiet', '-o', resolve(out + '/bin')]);
  run('delta-host', 'dotnet', [out + '/bin/Delta.dll']);
  run('extra-host', 'dotnet', [out + '/bin/Delta.dll', '--extra']);
  delta = JSON.parse(readFileSync(out + '/delta-results.json'));
  extra = JSON.parse(readFileSync(out + '/extra-delta-results.json'));
  for (const [result, count] of [[delta, 42], [extra, 148]])
    if (result.cases !== count || result.passed !== count || result.failed !== 0 || result.wrong !== 0 ||
      result.rows.length !== count || !result.rows.every(r => r.passed && r.sealedRoot && r.expectedConfirmed === r.actualConfirmed))
      throw new Error('NAV_FORMS_CORPUS_COUNT_OR_WRONG');
  const k6rows = delta.rows.filter(r => r.name.startsWith('K6 '));
  k6 = { cases: k6rows.length, verified: k6rows.filter(r => r.cdp === 'VERIFIED' && r.actualConfirmed && r.passed).length };
  if (k6.cases !== 6 || k6.verified !== 6) throw new Error('NAV_FORMS_K6_VALUE_LOSS');
  if (git('rev-parse', 'HEAD') !== head || (git('status', '--porcelain') === '') !== clean ||
    JSON.stringify(sourceDigests) !== JSON.stringify(digests())) throw new Error('NAV_FORMS_PROVENANCE_CHANGED');
} catch (e) { error = e.message; }
const receipt = { head, clean, sourceDigests, steps, b1: b1?.runs, delta: delta && { cases: delta.cases, passed: delta.passed, failed: delta.failed, wrong: delta.wrong },
  extra: extra && { cases: extra.cases, passed: extra.passed, failed: extra.failed, wrong: extra.wrong }, k6, error,
  verdict: error === null ? 'PASS' : 'FAIL', native: 'NOT_RUN' };
writeFileSync(out + '/focused-results.json', JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({ head, clean, verdict: receipt.verdict, b1: b1?.runs.reduce((sum, r) => sum + r.cases, 0),
  delta: receipt.delta, extra: receipt.extra, k6, error }));
process.exitCode = error === null ? 0 : 1;
