// Permanent B1 regressions against the current production closure and host/CDP.
// Only synthetic, header-free protocol payloads are persisted in ignored output.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const out = '.trace/nav-js-fix';
mkdirSync(out, { recursive: true });
mkdirSync('.trace/nav-js-fix2', { recursive: true });
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
const source = () => createHash('sha256').update(readFileSync('pilot/browser/src/TraceBrowser/Trace/event-registry.js')).digest('hex');
const before = source(), steps = [];
function run(name, cmd, args) {
  const r = spawnSync(cmd, args, { windowsHide: true, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', NuGetAudit: 'false' } });
  writeFileSync(`${out}/${name}.log`, (r.stdout ?? '') + (r.stderr ?? ''));
  writeFileSync(`${out}/${name}.exit`, String(r.status) + '\n');
  steps.push({ name, exit: r.status });
  if (r.status !== 0 || r.error) throw Error('NAV_JS_REGRESSION_STEP_FAILED:' + name);
}
const root = 'tests/pilot-browser/nav-js-b1/';
for (const name of ['closure', 'select', 'findings', 'primitive-delta']) run(name, process.execPath, [root + name + '.mjs']);
run('realm-delta', process.execPath, [root + 'realm-delta.mjs']);
run('build', 'dotnet', ['build', root + 'Audit.csproj', '-c', 'Release', '--source', join(process.env.USERPROFILE, '.nuget/packages'), '-p:NuGetAudit=false', '--nologo', '-v', 'quiet']);
for (const [name, args] of [['host', []], ['findings-host', ['--findings']], ['delta-host', ['--delta']], ['primitive-host', ['--primitive']]])
  run(name, 'dotnet', [root + 'bin/Release/net9.0-windows/Audit.dll', ...args]);
run('realm-host', 'dotnet', [root + 'bin/Release/net9.0-windows/Audit.dll', '--realm']);
run('forms', process.execPath, [root + 'forms-regression.mjs']);
const receipts = {};
for (const [name, file, expected] of [['closure', 'closure-results', 34], ['select', 'select-results', 18],
  ['findings', 'findings-retest', 19], ['delta', 'host-delta-results', 64], ['host', 'host-results', 67],
  ['primitive', 'primitive-retest', null]]) {
  const result = JSON.parse(readFileSync(`${out}/${file}.json`, 'utf8'));
  if ((expected !== null && result.tests !== expected) || !result.tests || result.passed !== result.tests || result.failed || result.wrongConfirmed || result.entryCounterexamples)
    throw Error('NAV_JS_REGRESSION_RECEIPT_INVALID:' + name);
  receipts[name] = { tests: result.tests, passed: result.passed, failed: result.failed, wrongConfirmed: result.wrongConfirmed ?? null };
}
const forms = JSON.parse(readFileSync(`${out}/forms/receipt.json`, 'utf8'));
const realm = JSON.parse(readFileSync('.trace/nav-js-fix2/realm-retest.json', 'utf8'));
const f04 = realm.rows.filter(r => r.name.startsWith('N B2 realm hidden iframe'));
if (realm.failed || realm.wrongConfirmed || realm.passed !== realm.tests || f04.length !== 15 || f04.some(r => r.actual))
  throw Error('NAV_JS_REGRESSION_F04_INVALID');
const k5 = receipts.host && JSON.parse(readFileSync(`${out}/host-results.json`, 'utf8')).rows.filter(r =>
  ['P select primitive baseline', 'P01 baseline', 'P02 prototype decoration leaves own native descriptors intact'].includes(r.name));
if (k5.length !== 3 || k5.some(r => !r.actual)) throw Error('NAV_JS_REGRESSION_K5_VALUE_LOSS');
if ((forms.k6.withheld ?? forms.k6.verified) !== 6 || forms.delta.tests !== 42 || forms.extra.tests !== 148) throw Error('NAV_JS_REGRESSION_FORMS_VALUE_LOSS');
if (source() !== before || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim() !== head)
  throw Error('NAV_JS_REGRESSION_SOURCE_CHANGED');
const result = { head, sourceSha256: before, steps, receipts, forms, realm: { tests: realm.tests, passed: realm.passed, f04: f04.length, wrongConfirmed: realm.wrongConfirmed }, k5: { baseline: 3, verified: k5.length }, wrongConfirmed: 0, native: 'NOT_RUN', live: 'NOT_RUN' };
// Keep gate runs clean: historical checked-in receipts are immutable snapshots.
writeFileSync('.trace/nav-js-fix2/regression-results.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ head, receipts, realm: result.realm, k5: result.k5, forms: { delta: forms.delta.tests, extra: forms.extra.tests, k6: forms.k6 }, wrongConfirmed: 0 }));
