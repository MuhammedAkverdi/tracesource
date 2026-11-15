import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { createIntegratedBank, PRIVATE_VALUES } from './fixtures/integrated-bank.mjs';
import { resolveDotnet } from '../pilot-package/fixtures/hotfix010-aspnet-mvc.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dotnet = resolveDotnet();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const offline = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
  DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', NuGetAudit: 'false', TRACE_ANALYSIS_CACHE: 'off' };

function digest(directory) {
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

function get(port, path, token) {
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
async function ready(check) {
  for (let i = 0; i < 160; i++) {
    const result = await check().catch(() => null);
    if (result?.status === 200) return result;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('FIXTURE_NOT_READY');
}
async function end(child) {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise(done => child.once('exit', done));
  child.kill();
  let timer;
  try {
    await Promise.race([ended, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('FIXTURE_CLEANUP_TIMEOUT')), 10000); })]);
  } finally { clearTimeout(timer); }
}

test('backend product: exact bank positive, original stolen-ID attack and current-operation adversarial matrix',
  { timeout: 600000 }, async () => {
    assert.equal(process.platform, 'win32', 'real Windows/WebView2 gate is mandatory');
    assert.ok(dotnet, 'installed offline .NET SDK is mandatory');
    const artifactRoot = join(root, 'dist/integrated-acceptance');
    mkdirSync(artifactRoot, { recursive: true });
    const run = mkdtempSync(join(artifactRoot, 'run-'));
    const fixture = createIntegratedBank(join(run, 'customer'), { backendCases: true, staticStops: true });
    const before = { digest: digest(fixture.root), head: fixture.head, status: fixture.git('status', '--porcelain=v1', '--untracked-files=all'),
      index: sha(readFileSync(join(fixture.root, '.git/index'))) };
    const work = join(run, 'workspace');
    const feed = join(run, 'empty-feed');
    mkdirSync(work); mkdirSync(feed);
    writeFileSync(join(work, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [], repositories: [
      { repoId: 'integrated-bank', role: 'api', root: fixture.root, expectedCommit: fixture.head, languages: ['csharp', 'javascript'] }
    ] }));
    const analysisStart = performance.now();
    const analysisOutput = execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', join(work, 'trace-pilot.workspace.json'),
      '--output', join(work, 'pilot-evidence.json')], { encoding: 'utf8', env: offline, windowsHide: true, timeout: 180000, stdio: 'pipe' });
    const analysisMs = performance.now() - analysisStart;
    const evidenceBytes = readFileSync(join(work, 'pilot-evidence.json'));
    const evidence = JSON.parse(evidenceBytes);
    assert.equal(evidence.workspace.authority.authorityKind, 'LOCAL_WORKTREE_SNAPSHOT');
    const graphs = evidence.bridge.interactionGraphs.filter(graph => graph.nodes[2].pathname === '/api/accounts/history' && graph.nodes[1].line === 6);
    assert.equal(graphs.length, 1, 'real analyzer must produce exactly the history graph, without a local-only HTTP graph');
    const graph = graphs[0];
    const graphTypes = graph.nodes.map(node => node.type);
    assert.equal(graph.level, 'TABLE', 'genuine framework static ADO.NET table proof must compose');
    assert.deepEqual(graphTypes, ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'TABLE']);
    assert.ok(graph.nodes.every(node => node.verificationState === 'CONFIRMED'));
    assert.ok(graph.edges.every(edge => edge.verificationState === 'CONFIRMED'));
    assert.equal(graphTypes.includes('CONTRACT'), false);
    assert.equal(graphTypes.includes('ENTITY'), false, 'no guessed Repository -> Entity edge');
    for (const value of PRIVATE_VALUES) assert.ok(!evidenceBytes.includes(Buffer.from(value)), 'normal evidence privacy');
    for (const value of PRIVATE_VALUES) assert.ok(!analysisOutput.includes(value), 'analysis diagnostics privacy');
    console.log('INTEGRATED_ANALYZER graph=' + graphTypes.join('->') + ' level=' + graph.level);
    // F-01: genuine static tails that stop after the bound HTTP consumer.
    const stops = { statementAction: ['/api/accounts/statement', 'HTTP_CONTROLLER_LINK_UNVERIFIED', ['HTTP']],
      limitsAction: ['/api/accounts/limits', 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED', ['HTTP', 'CONTROLLER']],
      auditAction: ['/api/accounts/audit', 'DYNAMIC_SQL_UNVERIFIED', ['HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']] };
    for (const [name, [path, reason, tail]] of Object.entries(stops)) {
      const found = evidence.bridge.interactionGraphs.filter(item => item.nodes[2].pathname === path);
      assert.equal(found.length, 1, name + ' static graph');
      assert.equal(found[0].level, 'TRACE_STOPPED', name);
      assert.equal(found[0].stopReason, reason, name);
      assert.deepEqual(found[0].nodes.slice(2).map(node => node.type), tail, name + ' proven static prefix');
    }

    execFileSync(dotnet, ['publish', fixture.project, '-c', 'Release', '-o', join(run, 'app'),
      `-p:BaseIntermediateOutputPath=${join(run, 'app-obj')}\\`, `-p:BaseOutputPath=${join(run, 'app-bin')}\\`,
      `-p:RestoreSources=${feed}`, '-p:NuGetAudit=false', '-v:q', '-nologo'], { env: offline, windowsHide: true, timeout: 90000, stdio: 'pipe' });
    execFileSync(dotnet, ['build', join(root, 'tests/pilot-browser/integrated-driver/IntegratedDriver.csproj'), '-c', 'Release',
      '-p:SelfContained=true', '-p:PublishSingleFile=false', '-p:NuGetAudit=false', `-p:RestoreSources=${feed}`, '-v:q', '-nologo'],
    { env: offline, windowsHide: true, timeout: 120000, stdio: 'pipe' });
    const appPort = 25000 + Math.floor(Math.random() * 2000);
    const app = spawn(dotnet, [join(run, 'app/Bank.Web.dll'), '--urls', `http://127.0.0.1:${appPort}`],
      { cwd: join(run, 'app'), env: { ...offline, ASPNETCORE_ENVIRONMENT: 'Production' }, windowsHide: true, stdio: 'ignore' });
    const token = randomBytes(32).toString('hex');
    const server = spawn(process.execPath, [join(root, 'pilot/runtime/pilot-server.mjs')], { cwd: work,
      env: { ...offline, TRACE_PILOT_EVIDENCE_PATH: join(work, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: '8082' }, windowsHide: true, stdio: 'ignore' });
    const driverConfig = join(run, 'driver-session.json');
    try {
      await ready(() => get(appPort, '/'));
      const serverReady = await ready(() => get(8082, '/__trace/ready', token));
      assert.equal((await get(8082, '/__trace/ready')).status, 401);
      assert.equal(JSON.parse(serverReady.body).ready, true);
      const slice = await get(8082, '/__trace/pilot-interaction?traceId=' + graph.traceId, token);
      assert.equal(slice.status, 200);
      for (const value of PRIVATE_VALUES) assert.ok(!slice.body.includes(value), 'authenticated interaction response privacy');
      const reportPath = join(run, 'product-observation.json');
      writeFileSync(driverConfig, JSON.stringify({ report: reportPath, traceId: graph.traceId, backendCases: true, staticStops: true, origin: `http://127.0.0.1:${appPort}`, profile: mkdtempSync(join(tmpdir(), 'trace-integrated-')) }));
      const driver = join(root, 'dist/integrated-driver/bin/net9.0-windows/win-x64/IntegratedDriver.exe');
      const driverOutput = execFileSync(driver, [driverConfig], { input: token + '\n', encoding: 'utf8', windowsHide: true, env: offline, timeout: 150000, stdio: 'pipe' });
      const observations = JSON.parse(readFileSync(reportPath, 'utf8'));
      assert.equal(observations.error, undefined, 'driver must finish through actual product surfaces');
      const [positive, forgery] = observations.cases;
      assert.equal(positive.outcome.Execution.IsSynthetic, false);
      assert.equal(positive.historyRequests, 1);
      assert.equal(positive.outcome.TemplateOrigin.Subjects[0].RuntimeTag, 'strong');
      assert.equal(positive.outcome.Execution.RuntimeRegistration, 'CONFIRMED');
      assert.equal(positive.outcome.Execution.RuntimeHandlerExecution, 'CONFIRMED');
      assert.equal(positive.outcome.TemplateOrigin.Subjects[0].Status, 'TEMPLATE_ORIGIN_CONFIRMED');
      assert.equal(positive.outcome.TemplateOrigin.Subjects[1].Status, 'TEMPLATE_ORIGIN_CONFIRMED');
      assert.equal(positive.outcome.NetworkCausality.Operations[0].Status, 'NETWORK_CAUSALITY_CONFIRMED');
      assert.equal(positive.outcome.BrowserCdp.Verifications[0].Status, 'BROWSER_CDP_VERIFIED');
      assert.ok(positive.outcome.LiveSource.Claims.some(claim => claim.Status === 'LIVE_SOURCE_AUTHORITY_VERIFIED'));
      assert.equal(forgery.localChanged, true);
      assert.equal(forgery.historyRequests, 0, 'independent browser receiver sees no history request from localOnly');
      assert.equal(forgery.outcome.NetworkCausality.ConfirmedCount, 0);
      assert.equal(forgery.outcome.BrowserCdp.VerifiedCount, 0);
      const attached = entry => entry.panelText.includes('HTTP');
      const bound = entry => entry.panelText.some(text => text.startsWith('BACKEND_INTERACTION_CONFIRMED |'));
      // Positives are ground truth by construction: P1 and the three static-stop elements.
      const positives = new Set(['P1', ...Object.keys(stops)]);
      const wrong = observations.cases.filter(entry => !positives.has(entry.name)).filter(attached).length;
      const missed = observations.cases.filter(entry => positives.has(entry.name)).filter(entry => !(bound(entry) && attached(entry))).length +
        (positives.size - observations.cases.filter(entry => positives.has(entry.name)).length);
      const after = { digest: digest(fixture.root), head: fixture.git('rev-parse', 'HEAD'), status: fixture.git('status', '--porcelain=v1', '--untracked-files=all'),
        index: sha(readFileSync(join(fixture.root, '.git/index'))) };
      const summary = { schema: 'trace.integrated.acceptance-observation/1', base: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
        evidenceSha256: sha(evidenceBytes), graphTypes, analysisMs, before, after,
        wrongConfirmed: wrong, expectedSupportedMissed: missed, runtime: observations.runtime, cases: observations.cases };
      const summaryBytes = JSON.stringify(summary, null, 2);
      for (const value of [...PRIVATE_VALUES, token]) {
        assert.ok(!summaryBytes.includes(value), 'report privacy');
        assert.ok(!driverOutput.includes(value), 'driver log privacy');
      }
      writeFileSync(join(run, 'acceptance-summary.json'), summaryBytes);
      console.log('BACKEND_BINDING_WRONG_CONFIRMED=' + wrong);
      console.log('BACKEND_BINDING_EXPECTED_MISSED=' + missed);
      console.log('INTEGRATED_ARTIFACT=' + relative(root, join(run, 'acceptance-summary.json')).replaceAll('\\', '/'));
      assert.deepEqual(after, before, 'customer source bytes / HEAD / Git status / index unchanged');
      assert.equal(wrong, 0, 'local-only page forgery must never present the history HTTP/backend/TABLE chain as CONFIRMED');
      assert.equal(missed, 0, 'exact bank current operation must bind');
      assert.ok(forgery.panelStatus.includes('NO_BACKEND_EFFECT_PROVEN'));
      assert.ok(positive.panelStatus.startsWith('UNVERIFIED / UI_SOURCE_AUTHORITY_UNVERIFIED'));
      assert.ok(positive.panelStatus.includes('TEMPLATE BINDING (A3):'));
      const nodeTypes = new Set(['HTTP', 'CONTRACT', 'CONTROLLER', 'SERVICE', 'CALLABLE', 'REPOSITORY', 'ENTITY', 'TABLE']);
      const panelTypes = entry => entry.panelText.filter(text => nodeTypes.has(text));
      assert.deepEqual(panelTypes(positive), ['HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'TABLE'], 'TABLE positive unchanged, no ENTITY');
      assert.ok(!positive.panelText.includes('STATIC BACKEND CHAIN') && !positive.panelStatus.includes('STATIC BACKEND CHAIN'), 'TABLE positive has no stop card or reason');
      const stopCases = Object.fromEntries(observations.cases.map(entry => [entry.name, entry]));
      for (const [name, [, reason, tail]] of Object.entries(stops)) {
        const entry = stopCases[name];
        assert.equal(entry.outcome.Execution.IsSynthetic, false, name);
        assert.equal(entry.outcome.NetworkCausality.ConfirmedCount, 1, name + ' current A6 operation');
        assert.ok(bound(entry), name + ' current bridge stays BACKEND_INTERACTION_CONFIRMED');
        assert.deepEqual(panelTypes(entry), tail, name + ' every proven prefix node visible, none fabricated');
        assert.ok(entry.panelText.includes('STATIC BACKEND CHAIN') && entry.panelText.includes('TRACE_STOPPED / ' + reason), name + ' stop reason in panel');
        assert.ok(entry.panelStatus.startsWith('UNVERIFIED / '), name + ' overall status not laundered');
        assert.ok(entry.panelStatus.includes('BACKEND INTERACTION: CONFIRMED | STATIC BACKEND CHAIN: TRACE_STOPPED / ' + reason), name + ' stop reason in status');
      }
      for (const entry of observations.cases.filter(item => !positives.has(item.name)))
        assert.ok(!entry.panelText.includes('STATIC BACKEND CHAIN') && !entry.panelStatus.includes('STATIC BACKEND CHAIN'), entry.name + ' unbound: no static outcome');
      assert.ok(forgery.panelStatus.includes('NETWORK CAUSALITY (A6): UNVERIFIED'));
      const cases = Object.fromEntries(observations.cases.map(entry => [entry.name, entry]));
      for (const name of ['wrongSource', 'unrelated']) {
        assert.equal(cases[name].outcome.NetworkCausality.ConfirmedCount, 1, name + ' must have real current A6 authority');
        assert.ok(cases[name].panelStatus.includes('NO_BACKEND_EFFECT_PROVEN'));
      }
      const currentSite = cases.wrongSource.outcome.NetworkCausality.Operations[0].CallsiteId;
      const bankSite = positive.outcome.NetworkCausality.Operations[0].CallsiteId;
      assert.notEqual(currentSite, bankSite, 'same method/route in same source file is not identity');
      assert.equal(cases.wrongSource.historyRequests, 1);
      for (const name of ['two', 'repeat']) {
        assert.equal(cases[name].outcome.NetworkCausality.ConfirmedCount, 2);
        assert.ok(cases[name].panelStatus.includes('UNVERIFIED_BACKEND_INTERACTION_AMBIGUOUS'));
      }
      for (const name of ['async', 'dynamicRoute', 'dynamicMethod', 'xhr', 'monkey']) {
        assert.equal(cases[name].outcome.NetworkCausality.ConfirmedCount, 0, name);
        assert.ok(cases[name].panelStatus.includes('NO_BACKEND_EFFECT_PROVEN'));
      }
      for (const entry of observations.cases) assert.equal(entry.outcome.Execution.IsSynthetic, false, entry.name + ' uses a trusted click');
    } finally {
      try { unlinkSync(driverConfig); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await end(server);
      await end(app);
    }
  });
