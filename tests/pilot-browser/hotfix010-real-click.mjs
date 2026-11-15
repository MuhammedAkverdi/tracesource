// BANK HOTFIX 011: real-click acceptance on a running ASP.NET Core MVC app.
// node tests/pilot-browser/hotfix010-real-click.mjs --browser <TRACE_BROWSER.exe> [--package <extracted pilot root>]
// Needs an interactive Windows desktop, WebView2 and the .NET SDK (fixture only).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { createHotfix011AspNetMvcBankFixture, resolveDotnet } from '../pilot-package/fixtures/hotfix010-aspnet-mvc.mjs';

const argument = name => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : null; };
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = argument('--package') || repoRoot;
const browser = argument('--browser');
if (!browser) { console.error('--browser <TRACE_BROWSER.exe> is required'); process.exit(2); }
const dotnet = resolveDotnet();
const temporary = mkdtempSync(join(tmpdir(), 'trace-hotfix011-click-'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const children = [];

function treeDigest(directory) {
  const entries = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full); else entries.push(`${relative(directory, full)}:${statSync(full).size}:${sha(readFileSync(full))}`);
    }
  };
  visit(directory);
  return sha(entries.sort().join('\n'));
}

const get = (port, path, headers = {}) => new Promise((resolveResponse, reject) => {
  const request = http.get({ host: '127.0.0.1', port, path, headers }, response => {
    const chunks = []; response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks) }));
  });
  request.on('error', reject);
  request.setTimeout(10000, () => request.destroy(new Error('timeout')));
});
async function waitFor(check, attempts = 240) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await check().catch(() => false)) return true;
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  return false;
}

try {
  const fixture = createHotfix011AspNetMvcBankFixture(join(temporary, 'bank'));
  const before = treeDigest(fixture.root);
  const workspace = join(temporary, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1,
    repositories: [{ repoId: 'bank', role: 'api', root: fixture.root, expectedCommit: fixture.head, languages: ['csharp', 'javascript'] }], contracts: [] }));
  const analysis = execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
    '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE_DIR: join(temporary, 'cache') } });
  const traceable = /TRACEABLE_INTERACTIONS: (\d+)/u.exec(analysis)?.[1];

  const token = randomBytes(32).toString('hex');
  writeFileSync(join(workspace, 'session-token.txt'), token);
  const server = spawn(process.execPath, [join(productRoot, 'pilot/runtime/pilot-server.mjs')], { cwd: workspace, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: '8082' } });
  children.push(server);
  assert.ok(await waitFor(async () => (await get(8082, '/__trace/ready', { 'X-Trace-Token': token })).status === 200), 'TRACE server READY on 8082');

  const build = join(temporary, 'app-build');
  mkdirSync(join(build, 'empty-feed'), { recursive: true });
  execFileSync(dotnet, ['publish', fixture.project, '-c', 'Release', '-o', join(build, 'out'), `-p:BaseIntermediateOutputPath=${join(build, 'obj')}\\`,
    `-p:BaseOutputPath=${join(build, 'bin')}\\`, `-p:RestoreSources=${join(build, 'empty-feed')}`, '-v', 'q', '-nologo'], { env: fixture.env, windowsHide: true, stdio: 'pipe' });
  const appPort = 5087;
  const app = spawn(dotnet, [join(build, 'out', 'Bank.Presentation.dll'), '--urls', `http://127.0.0.1:${appPort}`],
    { cwd: join(build, 'out'), env: { ...fixture.env, ASPNETCORE_ENVIRONMENT: 'Production' }, windowsHide: true, stdio: 'ignore' });
  children.push(app);
  assert.ok(await waitFor(async () => (await get(appPort, '/')).status === 200), 'ASP.NET app answers');

  const output = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repoRoot, 'tests/pilot-browser/hotfix010-real-click.ps1'),
    '-Browser', browser, '-Url', `http://127.0.0.1:${appPort}/`, '-TokenFile', join(workspace, 'session-token.txt')], { encoding: 'utf8', stdio: 'pipe', timeout: 600000 });
  const cases = {};
  let current = null;
  for (const line of output.split(/\r?\n/u)) {
    const match = /^(SERVER|CASE|STATUS|META|PANEL)=(.*)$/u.exec(line);
    if (!match) continue;
    if (match[1] === 'CASE') cases[current = match[2]] = {};
    else if (match[1] === 'SERVER') cases.server = match[2];
    else cases[current][match[1].toLowerCase()] = match[2];
  }
  if (process.env.TRACE_CLICK_DEBUG) console.log(JSON.stringify(cases, null, 1));
  assert.equal(cases.server, 'READY');
  for (const [name, path, method, controller] of [['HISTORY', '/api/accounts/history', 'GET', 'History'], ['STATEMENT', '/api/accounts/statement', 'GET', 'Statement'],
    ['LIMITS_INLINE_ONCLICK', '/api/accounts/limits', 'GET', 'Limits']]) {
    const result = cases[name];
    assert.ok(result, `${name} ran`);
    for (const expected of ['UI_ELEMENT', 'UI_SOURCE', 'Presentation/Views/Home/Index.cshtml', 'HTTP', `${method} ${path}`, 'CONTROLLER', controller]) {
      assert.ok(result.panel.includes(expected), `${name}: panel shows ${expected}\n${result.panel}`);
    }
    if (name === 'HISTORY') {
      // V12-PREBANK-001: the fixture repository only constructs its entity, which is
      // not data access. The exact DI chain reaches the repository and stops there.
      for (const expected of ['CALLABLE', 'Bank.App.AccountService.Load', 'Bank.DataAccess.AccountRepository.ReadHistory']) {
        assert.ok(result.panel.includes(expected), `${name}: panel shows ${expected}\n${result.panel}`);
      }
      // Card types are exact `| TYPE |` tokens; the stop reason itself contains "ENTITY".
      for (const forbidden of ['| ENTITY |', '| TABLE |', 'ledger.AccountTransactions', 'AccountTransaction |']) {
        assert.equal(result.panel.includes(forbidden), false, `${name}: panel never shows ${forbidden}\n${result.panel}`);
      }
      assert.match(result.status, /^TRACE_STOPPED \/ REPOSITORY_ENTITY_UNRESOLVED/u, `${name}: exact fail-closed stop`);
    } else {
      assert.match(result.status, /^TRACE_STOPPED/u, `${name}: exact stop at unsupported downstream boundary`);
    }
  }
  assert.match(cases.UNBOUND.status, /^UNVERIFIED \/ NO_TRACE_ID\s+LIVE INTERACTION: CONFIRMED \(tiklama yakalandi\)/u);
  const everything = JSON.stringify(cases);
  for (const secret of [token, 'Islem Gecmisini Goster', 'Baglantisiz']) assert.equal(everything.includes(secret), false, `no ${secret.slice(0, 8)} in browser output`);
  assert.equal(treeDigest(fixture.root), before, 'customer repository byte-for-byte unchanged');
  console.log(`HOTFIX011_REAL_CLICK_PASS traceable=${traceable}`);
  for (const [name, result] of Object.entries(cases)) if (name !== 'server') console.log(`${name}: ${result.status}\n  ${result.panel}`);
} finally {
  for (const child of children) try { child.kill(); } catch { /* already gone */ }
  await new Promise(resolveWait => setTimeout(resolveWait, 1500));
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
}
