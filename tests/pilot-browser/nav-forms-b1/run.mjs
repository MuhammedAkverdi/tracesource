// Permanent B1 corpus: 59 new + 90 historical host/model controls, 27 native.
// Native is deliberately explicit and must be launched under orchestrator gate-run.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
const root = 'tests/pilot-browser/nav-forms-b1';
const out = process.env.TRACE_NAV_CORPUS_OUT ?? '.trace/nav-forms-a2';
mkdirSync(out + '/history', { recursive: true });
const native = process.argv.includes('--native');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
const clean = !execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8', windowsHide: true }).trim();
const sourceDigests = Object.fromEntries(['NavigationCausality.cs', 'NavigationCdpVerification.cs', 'nav-witness.js', 'nav-causality.js'].map(name =>
  [name, createHash('sha256').update(readFileSync('pilot/browser/src/TraceBrowser/Trace/' + name)).digest('hex')]));
for (const name of Object.keys(process.env))
  if (/^TRACE_.*(?:ASSUM|BYPASS|KEY_OFF|DIAG)/.test(name)) throw new Error('NAV_FORMS_DIAGNOSTIC_ENV_PRESENT');
const runs = [];
function run(name, command, args, rows, count) {
  const p = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 240000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, TRACE_NAV_CORPUS_OUT: out, DOTNET_CLI_TELEMETRY_OPTOUT: '1', NuGetAudit: 'false' } });
  const log = (p.stdout ?? '') + (p.stderr ?? '');
  writeFileSync(`${out}/${name}.log`, log);
  writeFileSync(`${out}/${name}.exit`, `${p.status}\n`);
  const json = log.split(/\r?\n/).filter(s => s.startsWith('{')).map(s => JSON.parse(s));
  const controls = rows ? rows(json) : [];
  const failed = controls.filter(r => r.passed === false || r.ok === false);
  // Metric fixtures intentionally manufacture invalid claims and expect the
  // scorer to report WRONG. Their successful rejection is not a product WRONG.
  const wrong = controls.filter(r => r.wrongModelConfirmed || r.expectedConfirmed === false && r.actualConfirmed === true ||
    (r.passed === false || r.ok === false) && r.wrongConfirmed).length;
  const result = { name, head, clean, exit: p.status, error: p.error?.code ?? null, cases: controls.length,
    passed: controls.length - failed.length, failed: failed.length, wrong, ok: p.status === 0 && !p.error && failed.length === 0 && (!rows || controls.length === count) };
  runs.push(result);
  writeFileSync(`${out}/${native ? 'native' : 'focused'}-results.json`, JSON.stringify({ head, clean, sourceDigests, runs }, null, 2) + '\n');
  console.log(JSON.stringify(result));
  if (!result.ok) process.exit(1);
}
const source = join(process.env.USERPROFILE, '.nuget/packages');
const build = (name, project, output) => run(name, 'dotnet', ['build', project, '-c', 'Release', '--source', source,
  '-p:NuGetAudit=false', '--nologo', '-v', 'quiet', '-o', resolve(output)]);
if (native) {
  run('native-new', 'dotnet', [out + '/bin/Audit.dll'], j => j.at(-1).results, 17);
  run('native-delta', 'dotnet', [out + '/bin/Audit.dll', '--delta-native'], j => j.at(-1).results, 6);
  run('native-history', 'dotnet', [out + '/history/bin/Audit.dll', '--live'], j => j, 10);
} else {
  build('build-new', root + '/Audit.csproj', out + '/bin');
  build('build-history', root + '/history/Audit.csproj', out + '/history/bin');
  run('host-new', 'dotnet', [out + '/bin/Audit.dll', '--host'], j => j.at(-1).rows, 37);
  run('vm-new', 'node', [root + '/vm.mjs'], () => JSON.parse(readFileSync(out + '/vm.json')).rows, 22);
  run('host-history', 'dotnet', [out + '/history/bin/Audit.dll'], j => j.at(-1).results.filter(r => r.ok !== undefined), 22);
  run('host-delta-history', 'dotnet', [out + '/history/bin/Audit.dll', '--delta'], j => j.at(-1).results, 24);
  run('model-history', 'node', [root + '/history/probes.mjs'], () => JSON.parse(readFileSync(out + '/history/probes.json')).results, 15);
  run('model-delta-history', 'node', [root + '/history/delta-node.mjs'], () => JSON.parse(readFileSync(out + '/history/delta-node.json')).results, 29);
}
if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim() !== head)
  throw new Error('NAV_FORMS_PROVENANCE_CHANGED');
