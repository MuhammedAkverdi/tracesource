// BANK HOTFIX 010: end to end on the architecture seen in the real bank
// (ASP.NET Core MVC: Presentation project, Controllers, Views, ViewComponents,
// wwwroot JavaScript with jQuery). Real Roslyn analysis, real pilot server, and the
// real ASP.NET app running from the fixture without writing into it.
// The Windows-mouse click through TRACE_BROWSER.exe is
// tests/pilot-browser/hotfix010-real-click.ps1 (GUI, run with a desktop session).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createAspNetMvcBankFixture, resolveDotnet } from './fixtures/hotfix010-aspnet-mvc.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const dotnet = resolveDotnet();
const temporary = mkdtempSync(join(tmpdir(), 'trace-hotfix010-aspnet-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 5 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Every file below the repository with its size and hash: a write anywhere shows.
function treeDigest(directory) {
  const entries = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else entries.push(`${relative(directory, full)}:${statSync(full).size}:${sha(readFileSync(full))}`);
    }
  };
  visit(directory);
  return sha(entries.sort().join('\n'));
}

function analyse(repo, head, cache) {
  const workspace = mkdtempSync(join(temporary, 'workspace-'));
  const configPath = join(workspace, 'trace-pilot.workspace.json');
  execFileSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(configPath)}, JSON.stringify({ version: 1, repositories: [{ repoId: 'bank', role: 'api', root: ${JSON.stringify(repo)}, expectedCommit: ${JSON.stringify(head)}, languages: ['csharp', 'javascript'] }], contracts: [] }))`]);
  const started = Date.now();
  const output = execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', configPath, '--output', join(workspace, 'pilot-evidence.json')],
    { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE_DIR: cache } });
  return { workspace, output, elapsedMs: Date.now() - started, evidence: readFileSync(join(workspace, 'pilot-evidence.json')) };
}

function get(port, path, headers = {}) {
  return new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.setTimeout(10000, () => request.destroy(new Error('timeout')));
  });
}

async function waitFor(check, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await check().catch(() => null);
    if (value) return value;
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  return null;
}

test('HOTFIX010 ASP.NET MVC E2E: Razor view -> exact JS binding -> HTTP -> CONTROLLER, cache reuse, live app serves the snapshot bytes', { skip: !dotnet || process.platform !== 'win32', timeout: 900000 }, async () => {
  const fixture = createAspNetMvcBankFixture(join(temporary, 'bank'));
  const before = treeDigest(fixture.root);
  const cache = join(temporary, 'cache');

  // ---- first run: full analysis
  const first = analyse(fixture.root, fixture.head, cache);
  assert.match(first.output, /ANALYSIS_CACHE_MISS\s+reason: NO_PREVIOUS_ANALYSIS/u);
  assert.match(first.output, /FRONTEND_ARCHITECTURE: ASP\.NET_MVC_RAZOR \+ STATIC_JS \+ JQUERY/u);
  assert.match(first.output, /TRACEABLE_INTERACTIONS: 3/u);
  assert.match(first.output, /Baglama kalibi dagilimi: ADD_EVENT_LISTENER_BY_ID=1, INLINE_ONCLICK_ATTRIBUTE=1, JQUERY_ON_BY_ID=1/u);
  assert.doesNotMatch(first.output, /TRACE_FRONTEND_TOOLCHAIN_UNSUPPORTED/u);
  const envelope = JSON.parse(first.evidence.toString('utf8'));
  const graphs = envelope.bridge.interactionGraphs;
  assert.equal(graphs.length, 3);
  for (const graph of graphs) {
    assert.deepEqual(graph.nodes.slice(0, 4).map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER']);
    assert.ok(graph.nodes.every(node => node.verificationState === 'CONFIRMED'), 'every shown node is CONFIRMED');
    assert.equal(graph.nodes[1].file, 'Presentation/Views/Home/Index.cshtml');
  }
  const byPath = path => graphs.find(graph => graph.nodes[2].pathname === path);
  assert.equal(byPath('/api/accounts/history').nodes[3].name, 'History');
  assert.equal(byPath('/api/accounts/statement').nodes[3].name, 'Statement');
  assert.equal(byPath('/api/accounts/limits').nodes[3].name, 'Limits');
  // V12-PREBANK-001: the V11 fixture repository only constructs its entity; that is
  // not data access, so the chain stops fail-closed and never displays ENTITY/TABLE.
  assert.deepEqual(byPath('/api/accounts/history').nodes.map(node => node.type),
    ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
  assert.equal(byPath('/api/accounts/history').level, 'TRACE_STOPPED');
  assert.equal(byPath('/api/accounts/history').stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
  for (const path of ['/api/accounts/statement', '/api/accounts/limits']) {
    assert.equal(byPath(path).level, 'TRACE_STOPPED', 'unsupported downstream evidence remains an exact stop');
  }
  console.log(`HOTFIX011 V11-fixture chain: ${byPath('/api/accounts/history').nodes.map(node => node.type).join(' -> ')}`);

  // ---- second run: identical source, cache reuse
  const second = analyse(fixture.root, fixture.head, cache);
  assert.match(second.output, /ANALYSIS_CACHE_HIT/u);
  assert.doesNotMatch(second.output, /\(tur [12]\/2\)/u);
  assert.equal(sha(second.evidence), sha(first.evidence), 'evidence SHA unchanged');
  console.log(`HOTFIX010 E2E timing: first analysis ${first.elapsedMs} ms, cached run ${second.elapsedMs} ms, evidence ${sha(first.evidence).slice(0, 16)}`);

  // ---- local TRACE server: exact slices + runtime locators
  const token = randomBytes(32).toString('hex');
  const tracePort = 18900 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, [join(productRoot, 'pilot/runtime/pilot-server.mjs')], { cwd: second.workspace, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(second.workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(tracePort) } });
  let app = null;
  try {
    const auth = { 'X-Trace-Token': token };
    assert.ok(await waitFor(async () => (await get(tracePort, '/__trace/ready', auth)).status === 200), 'server READY');
    const locators = JSON.parse((await get(tracePort, '/__trace/ui-bindings', auth)).body.toString('utf8'));
    assert.equal(locators.bindings.length, 3);
    assert.equal((await get(tracePort, '/__trace/ui-bindings')).status, 401, 'token required');
    for (const binding of locators.bindings) {
      const slice = JSON.parse((await get(tracePort, `/__trace/pilot-interaction?traceId=${binding.traceId}`, auth)).body.toString('utf8'));
      assert.equal(slice.matchCount, 1);
    }

    // ---- the real ASP.NET app, built and run entirely outside the repository
    const build = join(temporary, 'app-build');
    mkdirSync(join(build, 'empty-feed'), { recursive: true });
    try {
      execFileSync(dotnet, ['publish', fixture.project, '-c', 'Release', '-o', join(build, 'out'), `-p:BaseIntermediateOutputPath=${join(build, 'obj')}\\`,
        `-p:BaseOutputPath=${join(build, 'bin')}\\`, `-p:RestoreSources=${join(build, 'empty-feed')}`, '-v', 'q', '-nologo'],
      { env: fixture.env, windowsHide: true, stdio: 'pipe' });
    } catch (err) {
      const stdout = err.stdout ? err.stdout.toString('utf8') : '';
      const stderr = err.stderr ? err.stderr.toString('utf8') : '';
      throw new Error(`dotnet publish failed (status ${err.status}):\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`, { cause: err });
    }
    const appPort = 18990 + Math.floor(Math.random() * 9);
    app = spawn(dotnet, [join(build, 'out', 'Bank.Presentation.dll'), '--urls', `http://127.0.0.1:${appPort}`],
      { cwd: join(build, 'out'), env: { ...fixture.env, ASPNETCORE_ENVIRONMENT: 'Production' }, windowsHide: true, stdio: 'pipe' });
    const page = await waitFor(async () => { const response = await get(appPort, '/'); return response.status === 200 ? response.body.toString('utf8') : null; });
    assert.ok(page, 'ASP.NET app answers');
    assert.match(page, /id="btnHistory" type="button"/u, 'server-rendered element carries the source attributes');
    assert.match(page, /onclick="loadLimits\(\)"/u);
    for (const binding of locators.bindings) {
      for (const script of binding.locator.scripts) {
        if (script.kind === 'SCRIPT') {
          const src = new RegExp(`src="(/${script.path.replace(/\./gu, '\\.')}[^"]*)"`, 'u').exec(page);
          assert.ok(src, `page references ${script.path}`);
          // As a browser asks for it: the decoded body must be the snapshot bytes.
          const served = await get(appPort, src[1], { 'accept-encoding': 'gzip, deflate, br' });
          const encoding = served.headers?.['content-encoding'];
          const body = encoding === 'gzip' ? gunzipSync(served.body) : encoding === 'br' ? brotliDecompressSync(served.body) : served.body;
          assert.equal(sha(body), script.sha256, 'live asset bytes == snapshot bytes');
        } else {
          const inline = [...page.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(match => sha(match[1].replace(/\r\n?/gu, '\n')));
          assert.ok(inline.includes(script.sha256), 'live inline script text == view block');
        }
      }
    }
  } finally {
    server.kill();
    if (app) app.kill();
  }
  assert.equal(treeDigest(fixture.root), before, 'customer repository byte-for-byte unchanged (no build output, no TRACE file)');
});
