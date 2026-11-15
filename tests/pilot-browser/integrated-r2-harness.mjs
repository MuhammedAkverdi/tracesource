// Shared harness of the Integrated V12.7 R2 gates (Node/static + real WebView2 product).
// Ground truth comes from the disposable bank's construction (markers, route families, element ids);
// TRACE's own static evidence is only used to check composition consistency, never as oracle.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createIntegratedR2Bank, markerLine, ACTIONS, PRIVATE_VALUES } from './fixtures/integrated-r2-bank.mjs';
import { resolveDotnet } from '../pilot-package/fixtures/hotfix010-aspnet-mvc.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const dotnet = resolveDotnet();
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const offline = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
  DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', NuGetAudit: 'false', TRACE_ANALYSIS_CACHE: 'off' };
export { PRIVATE_VALUES, ACTIONS };

export function digest(directory) {
  const rows = [];
  function visit(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) visit(full);
      else rows.push([relative(directory, full).replaceAll('\\', '/'), sha(readFileSync(full))]);
    }
  }
  visit(directory);
  return sha(JSON.stringify(rows.sort((a, b) => a[0].localeCompare(b[0], 'en'))));
}
export function repoState(fixture) {
  return { digest: digest(fixture.root), head: fixture.git('rev-parse', 'HEAD'), status: fixture.git('status', '--porcelain=v1', '--untracked-files=all'),
    index: sha(readFileSync(join(fixture.root, '.git/index'))) };
}

export function get(port, path, token) {
  return new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: token ? { 'X-Trace-Token': token } : {} }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.setTimeout(5000, () => request.destroy(new Error('FIXTURE_REQUEST_TIMEOUT')));
  });
}
export async function ready(check) {
  for (let i = 0; i < 160; i++) {
    const result = await check().catch(() => null);
    if (result?.status === 200) return result;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('FIXTURE_NOT_READY');
}
export async function end(child) {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise(done => child.once('exit', done));
  child.kill();
  let timer;
  try {
    await Promise.race([ended, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('FIXTURE_CLEANUP_TIMEOUT')), 10000); })]);
  } finally { clearTimeout(timer); }
}

export function newRun(name) {
  const artifactRoot = join(root, 'dist/integrated-r2-acceptance');
  mkdirSync(artifactRoot, { recursive: true });
  return mkdtempSync(join(artifactRoot, name + '-'));
}

// Customer-style repo -> production analysis (LOCAL_WORKTREE_SNAPSHOT). Returns everything the oracles need.
export function prepareBank(run, suffix = '') {
  const fixture = createIntegratedR2Bank(join(run, 'customer' + suffix));
  const before = repoState(fixture);
  const work = join(run, 'workspace' + suffix);
  mkdirSync(work);
  writeFileSync(join(work, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [], repositories: [
    { repoId: 'integrated-bank', role: 'api', root: fixture.root, expectedCommit: fixture.head, languages: ['csharp', 'javascript'] }
  ] }));
  const start = performance.now();
  const analysisOutput = execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', join(work, 'trace-pilot.workspace.json'),
    '--output', join(work, 'pilot-evidence.json')], { encoding: 'utf8', env: offline, windowsHide: true, timeout: 300000, stdio: 'pipe' });
  const analysisMs = performance.now() - start;
  const evidenceBytes = readFileSync(join(work, 'pilot-evidence.json'));
  return { fixture, before, work, analysisMs, analysisOutput, evidenceBytes, evidence: JSON.parse(evidenceBytes) };
}

// ------------------------------------------------------------------ static ground truth
// Route families: hand-written from the fixture, never read back from TRACE output.
export const FAMILY = {
  history: { dir: 'Web', name: 'History', table: 'ledger.AccountTransactions' },
  search: { dir: 'Web', name: 'HistorySearch', table: 'ledger.SearchIndex' },
  balance: { dir: 'Web', name: 'Balance', table: 'ledger.Balances' },
  overview: { dir: 'Web', name: 'Overview', table: 'ledger.Overview' },
  archive: { dir: 'Web', name: 'HistoryArchive', table: 'ledger.AccountTransactionsArchive' },
  legacy: { dir: 'Web/Legacy', name: 'History', table: 'legacy.Transactions' }
};
export const familyFiles = family => ({ controller: `${family.dir}/Controllers/${family.name}Controller.cs`, service: `${family.dir}/Services/${family.name}Service.cs`,
  repository: `${family.dir}/DataAccess/${family.name}Repository.cs`, table: family.table });

export function viewSource(fixture) { return fixture.files['Web/Views/Home/Index.cshtml']; }
export function elementLine(view, id) {
  const lines = view.split('\n');
  const hits = lines.map((text, index) => [text, index + 1]).filter(([text]) => text.includes(`id="${id}"`));
  if (hits.length !== 1) throw new Error('R2_ELEMENT_NOT_UNIQUE ' + id);
  return hits[0][1];
}
export function graphFor(evidence, fixture, id) {
  const line = elementLine(viewSource(fixture), id);
  const graphs = evidence.bridge.interactionGraphs.filter(graph => graph.nodes[1]?.file === 'Web/Views/Home/Index.cshtml' && graph.nodes[1].line === line);
  return graphs;
}
export const tailTypes = graph => graph.nodes.slice(2).map(node => node.type);

// ------------------------------------------------------------------ servers
export function startApp(run, fixture, feed) {
  execFileSync(dotnet, ['publish', fixture.project, '-c', 'Release', '-o', join(run, 'app'),
    `-p:BaseIntermediateOutputPath=${join(run, 'app-obj')}\\`, `-p:BaseOutputPath=${join(run, 'app-bin')}\\`,
    `-p:RestoreSources=${feed}`, '-p:NuGetAudit=false', '-v:q', '-nologo'], { env: offline, windowsHide: true, timeout: 120000, stdio: 'pipe' });
}
export function buildDriver(feed) {
  execFileSync(dotnet, ['build', join(root, 'tests/pilot-browser/integrated-r2-driver/IntegratedR2Driver.csproj'), '-c', 'Release',
    '-p:SelfContained=true', '-p:PublishSingleFile=false', '-p:NuGetAudit=false', `-p:RestoreSources=${feed}`, '-v:q', '-nologo'],
  { env: offline, windowsHide: true, timeout: 180000, stdio: 'pipe' });
}
export function spawnLogged(command, args, options, logPath) {
  const log = createWriteStream(logPath);
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once('exit', () => log.end());
  return child;
}

// ------------------------------------------------------------------ panel parsing
export const NODE_TYPES = new Set(['HTTP', 'CONTRACT', 'CONTROLLER', 'SERVICE', 'CALLABLE', 'REPOSITORY', 'ENTITY', 'TABLE']);
export const panelTypes = entry => entry.panelText.filter(text => NODE_TYPES.has(text));
export const bridgeText = entry => entry.panelText.find(text => text.startsWith('BACKEND_INTERACTION_CONFIRMED |')) ?? null;
export const bridgeConfirmed = entry => bridgeText(entry) !== null;
export function cardState(entry, type) {
  const index = entry.panelText.indexOf(type);
  return index < 0 ? null : entry.panelText[index + 1];
}
export const statusLine = (entry, label) => entry.panelStatus.split('\n').find(line => line.startsWith(label)) ?? null;
export const firstStatus = entry => entry.panelStatus.split('\n')[0];
export const stopReasonOf = entry => {
  const text = entry.panelText.find(item => item.startsWith('TRACE_STOPPED / ')); return text ? text.slice('TRACE_STOPPED / '.length) : null;
};
export const backendRefusal = entry => {
  const text = entry.panelStatus.split('\n')[0]; return text.startsWith('TRACE_STOPPED / ') ? text.slice('TRACE_STOPPED / '.length) : null;
};
export const BACKEND_CARDS = ['BACKEND_INTERACTION', 'A7_BROWSER_VERIFICATION', 'A8_LIVE_SOURCE'];
export const anyBackend = entry => panelTypes(entry).length > 0 || bridgeConfirmed(entry);
