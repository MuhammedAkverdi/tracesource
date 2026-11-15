// Run under gate-run. Uses prepared binaries; never builds the test application.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { snapshotTree, diffSnapshots } from '../packages/cli/src/trace-map/observe-product.js';
import { checkPortAvailable } from '../packages/cli/src/trace-map/observe-launcher.js';
import { withUiInputLock } from './fixtures/test-env.mjs';

const root = resolve('.');
const packageRoot = resolve(process.argv[2] || '.');
const label = packageRoot === root ? 'source' : 'package';
const out = resolve('.trace/trace-cmd', `e2e-${label}-${Date.now()}`);
if (existsSync(out)) throw new Error('Use a fresh e2e output directory.');
mkdirSync(out, { recursive: true });
const customer = join(out, 'Kod ALİ Ş Ğ');
cpSync(join(root, 'tests/observe-app'), customer, { recursive: true, filter: p => !/[\\/](bin|obj)([\\/]|$)/.test(p) });
const apiPort = 15941, webPort = 15940;
for (const [role, port] of [['Api', apiPort], ['Web', webPort]]) {
  const project = join(customer, 'src', `ObserveBank.${role}`);
  cpSync(join(root, '.trace/observe-h1/bin', role.toLowerCase()), join(project, 'bin/Release/net8.0'), { recursive: true });
  mkdirSync(join(project, 'Properties'), { recursive: true });
  writeFileSync(join(project, 'Properties/launchSettings.json'), JSON.stringify({ profiles: { Local: { commandName: 'Project', applicationUrl: `http://127.0.0.1:${port}`, launchUrl: role === 'Web' ? 'Banking/Index' : '' } } }));
  const settings = JSON.parse(readFileSync(join(project, 'appsettings.json')));
  if (role === 'Api') settings.BankDb = { SqlitePath: join(out, 'test.db') };
  else settings.BankApi.BaseUrl = `http://127.0.0.1:${apiPort}`;
  writeFileSync(join(project, 'appsettings.json'), JSON.stringify(settings));
}
const selftest = join(out, 'selftest.json');
writeFileSync(selftest, JSON.stringify([{ selector: '#btn-balance' }]));
const before = snapshotTree(customer);
const local = join(out, 'Local');
const observation = join(out, 'observe');
let stdout = '', stderr = '';
const status = await withUiInputLock(async () => new Promise((done, reject) => {
  const child = spawn(process.env.ComSpec, ['/d', '/s', '/c', `""${join(packageRoot, 'TRACE.cmd')}" "${customer}" --selftest-clicks "${selftest}" --screenshot "${join(out, 'panel.png')}" --out "${observation}""`], {
    windowsVerbatimArguments: true, windowsHide: true, cwd: packageRoot,
    env: { ...process.env, LOCALAPPDATA: local, NoDefaultCurrentDirectoryInExePath: '1' }, stdio: ['pipe', 'pipe', 'pipe']
  });
  child.stdin.end('1,2\n');
  // Keep console transcript local; no server output or raw spans are printed.
  child.stdout.on('data', b => { stdout += b.toString('utf8'); appendFileSync(join(out, 'console.log'), b); });
  child.stderr.on('data', b => { stderr += b.toString('utf8'); appendFileSync(join(out, 'console.log'), b); });
  const timer = setTimeout(() => { child.kill(); reject(new Error('E2E timeout')); }, 900000);
  child.once('error', reject);
  child.once('close', code => { clearTimeout(timer); done(code); });
}));
writeFileSync(join(out, 'console.log'), stdout + stderr);
assert.equal(status, 0, `TRACE.cmd exit=${status}; see ${join(out, 'console.log')}`);
assert.match(stdout, /1\. ObserveBank.Web/);
assert.match(stdout, /2\. ObserveBank.Api/);
assert.match(stdout, /Oturum kapandi/);
const panel = JSON.parse(readFileSync(join(observation, 'live/panel-view.json')));
assert.equal(panel.statusLevel, 'GOZLENDI');
assert.equal(panel.currentSeq, 1);
assert.equal(panel.clickHistory.length, 1);
assert.ok(panel.cards.some(c => c.type === 'TABLE' && /Accounts/.test(c.content)) || panel.readTables?.some(t => t.table === 'Accounts'));
const cases = JSON.parse(readFileSync(join(observation, 'hybrid-output/click-1/hybrid-zincirler.json'))).cases;
assert.ok(cases.some(c => c.observedBound && c.observedTables.includes('Accounts')));
for (const port of [apiPort, webPort, 14318]) assert.equal((await checkPortAvailable(port)).ok, true, `port ${port} must close`);
for (const file of ['otel-spans.jsonl', 'otel-clicked-spans.jsonl']) assert.equal(existsSync(join(observation, file)), false);
const difference = diffSnapshots(before, snapshotTree(customer));
assert.deepEqual({ added: difference.added, removed: difference.removed, changed: difference.changed }, { added: [], removed: [], changed: [] });
console.log(`PASS ${label}: TRACE.cmd -> 1,2 -> SendInput=1 -> GOZLENDI -> Accounts; customer changes=0; children/ports=0; spans=0`);
