// BANK HOTFIX 009: NEXT INTERACTION with real-bank-scale (~255 MB) pilot evidence.
// The full evidence stays on the local server; the extension receives one bounded,
// exact-traceId slice. Equivalence is proven against the verbatim V8 background.js.
// Synthetic repositories and synthetic evidence only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';
import http from 'node:http';
import { createLocalWorktreeSnapshot, loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';
import { buildPilotTraceResult } from '../../apps/devtools-extension/panel.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Final delivery acceptance may target a fresh ZIP extraction (as in the HOTFIX-008 suite).
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const serverScript = join(productRoot, 'pilot/runtime/pilot-server.mjs');
const waiterScript = join(productRoot, 'pilot/runtime/wait-server-ready.mjs');
const indexModule = await import(pathToFileURL(join(productRoot, 'pilot/runtime/pilot-interaction-index.mjs')).href);
const { buildInteractionIndex, interactionResponse, parseInteractionQuery, INTERACTION_LIMITS } = indexModule;
// Delivered extension background (built bundle in a package, source otherwise).
const backgroundPath = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE
  ? join(productRoot, 'pilot/extension/background.js') : join(root, 'apps/devtools-extension/background.js');
const v8BackgroundPath = join(root, 'tests/pilot-package/fixtures/hotfix009-v8-background.reference.js');
const v8PanelPath = join(root, 'tests/pilot-package/fixtures/hotfix009-v8-panel.reference.js');
// SHA-256 of the LF-normalized V8 blobs (git show f133a5c:apps/devtools-extension/{background,panel}.js).
const V8_BACKGROUND_SHA256 = '50eb09afb91abd6c842f6ddcbb313893dfc74c761e07cfff3d84cb5b8011f893';
const V8_PANEL_SHA256 = 'a89dc1b941fa1f451a9cadd37f730da0a4fd3abb821f20f25d6d436d476fefc2';
const lfText = path => readFileSync(path, 'utf8').replace(/\r\n/gu, '\n');
const productEnv = { ...process.env };
delete productEnv.NODE_TEST_CONTEXT;
delete productEnv.TRACE_PILOT_SERVER_STARTUP_TIMEOUT_MS;
const temporary = mkdtempSync(join(tmpdir(), 'trace-hotfix009-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));

const sha = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');
const tid = label => sha(`trace:${label}`);

// ---------------------------------------------------------------- extension harness
const nativeFetch = globalThis.fetch;
let bundledListener = null;
async function loadBackground(path, fetchImplementation) {
  const source = readFileSync(path, 'utf8').replace(/import\.meta\.env/gu, '{}').replace(/import\.meta/gu, '{}');
  if (/^import\{/u.test(source)) {
    // Delivered bundle: an ES module service worker using the chrome/fetch globals.
    if (!bundledListener) {
      globalThis.chrome = { runtime: { id: 'trace-test-extension', onMessage: { addListener(value) { bundledListener = value; } } } };
      await import(pathToFileURL(path).href);
    }
    return message => new Promise((resolveResponse, reject) => {
      globalThis.fetch = fetchImplementation;
      const pending = bundledListener(message, { id: 'trace-test-extension', url: 'chrome-extension://trace-test-extension/panel.html' },
        response => { globalThis.fetch = nativeFetch; resolveResponse(response); });
      if (pending !== true) { globalThis.fetch = nativeFetch; reject(new Error('background listener did not retain response channel')); }
    });
  }
  let listener;
  const chrome = { runtime: { id: 'trace-test-extension', onMessage: { addListener(value) { listener = value; } } } };
  new Function('chrome', 'fetch', 'crypto', 'TextDecoder', 'URL', 'Uint8Array', source)(chrome, fetchImplementation, webcrypto, TextDecoder, URL, Uint8Array);
  return message => new Promise((resolveResponse, reject) => {
    const pending = listener(message, { id: chrome.runtime.id, url: `chrome-extension://${chrome.runtime.id}/panel.html` }, resolveResponse);
    if (pending !== true) reject(new Error('background listener did not retain response channel'));
  });
}

// What the panel shows for a background response (panel.js resolveSelection).
function panelOutcome(response, traceId) {
  if (response?.success) {
    try {
      const result = buildPilotTraceResult(response.pilotEvidence, traceId);
      return result ? { shown: 'TRACE', result } : { shown: 'TRACE_STOPPED', reason: 'MALFORMED_PILOT_EVIDENCE' };
    } catch (error) { return { shown: 'PANEL_EXCEPTION', name: error.constructor.name }; }
  }
  return response?.unavailable ? { shown: 'PILOT_NOT_AVAILABLE' } : { shown: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' };
}

// Real loopback fetch for the background harness: the fixed pilot port is mapped to
// the test server's port; every URL and every received byte is recorded.
function recordingFetch(port) {
  const log = { urls: [], bytes: 0 };
  const fetchImplementation = async (url, options) => {
    log.urls.push(url);
    const target = url.replace('http://127.0.0.1:8082/', `http://127.0.0.1:${port}/`);
    const response = await nativeFetch(target, options);
    const body = Buffer.from(await response.arrayBuffer());
    log.bytes += body.length;
    return new Response(body, { status: response.status, headers: response.headers });
  };
  return { log, fetchImplementation };
}

// ---------------------------------------------------------------- evidence builder
// Bank-shaped pilot evidence bound to a LOCAL_WORKTREE_SNAPSHOT authority, with the
// exact structures V8 background.js cross-checks (consumers, route/call edges, claims).
function makeEvidence(authority, { chains = 2, httpOnly = 1, legacy = false, pad = null } = {}) {
  const repository = authority.repositories[0];
  const file = repository.files[0];
  const anchor = (line = 1) => ({ authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', commitHash: null, snapshotSha256: authority.snapshotSha256,
    file: file.relativePath, sourceSha256: file.contentSha256, gitStatus: file.gitStatus, baselineCommitHash: repository.headCommit,
    headBlobSha: file.headBlobSha, line, column: 0, tag: 'button' });
  const buildIdentity = sha('build');
  const httpConsumers = []; const bindings = []; const interactionGraphs = [];
  const edges = []; const candidates = [];
  for (let i = 0; i < chains + httpOnly; i++) {
    const traceId = tid(i); const evidenceKey = sha(`evidence:${i}`);
    const receipt = { evidenceKey, kind: 'HTTP_CALL', i };
    const consumer = { evidenceKey, repoId: 'bank', languageId: 'typescript', repoCommit: legacy ? 'c'.repeat(40) : null, httpMethod: 'GET', path: `/api/r${i}`,
      verificationState: 'CONFIRMED', verificationReceipt: receipt, sourceAnchor: anchor(i + 1),
      traceElements: [{ traceId, buildIdentity, sourceAnchor: anchor(i + 1) }] };
    httpConsumers.push(consumer);
    const graph = { traceId, buildIdentity, level: 'TRACE_STOPPED', stopReason: 'HTTP_CONTROLLER_LINK_UNVERIFIED',
      nodes: [{ type: 'UI_ELEMENT', traceId, verificationState: 'CONFIRMED' }, { type: 'UI_SOURCE', ...anchor(i + 1), verificationState: 'CONFIRMED' },
        { type: 'HTTP', method: 'GET', pathname: `/api/r${i}`, repoId: 'bank', evidenceKey, verificationState: 'CONFIRMED' }],
      edges: [{ type: 'MAPS_TO', verificationState: 'CONFIRMED' }, { type: 'CALLS', verificationState: 'CONFIRMED', verificationReceipt: receipt }],
      commitLabel: `LOCAL_WORKTREE_SNAPSHOT:${authority.snapshotSha256.slice(0, 12)}` };
    if (i < chains) {
      const endpointId = `endpoint:${i}`; const handlerId = `handler:${i}`; const callee = `callable:${i}`; const candidateKey = `candidate:${i}`;
      const provider = { repoId: 'bank', languageId: 'csharp', repoCommit: legacy ? 'd'.repeat(40) : null, endpointId, handlerId, sourceAnchor: anchor(100 + i) };
      const binding = { bindingId: sha(`binding:${i}`), verificationState: 'CONFIRMED', consumer, provider };
      if (legacy) binding.contract = { contractId: 'contract:bank', operationSignature: `GET /api/r${i}`, contractSha256: sha('contract') };
      else binding.proof = { kind: 'SAME_REPO_VERIFIED_SOURCE_ROUTE', endpointId, handlerId };
      bindings.push(binding);
      const routeReceipt = { route: i }; const claimReceipt = { candidateKey };
      edges.push({ kind: 'routes_to', from: endpointId, to: handlerId, verificationState: 'CONFIRMED', evidence: { verificationReceipt: routeReceipt } });
      edges.push({ kind: 'calls', from: handlerId, to: callee, verificationState: 'CONFIRMED', metadata: { candidateKey } });
      candidates.push({ candidateKey, verificationState: 'CONFIRMED', verificationReceipt: claimReceipt });
      graph.stopReason = 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED';
      graph.nodes.push({ type: 'CONTROLLER', identity: handlerId, name: `Controller${i}.Get`, repoId: 'bank', verificationState: 'CONFIRMED' },
        { type: 'CALLABLE', identity: callee, name: `Service${i}.Load`, repoId: 'bank', verificationState: 'CONFIRMED' });
      graph.edges.push({ type: 'BINDS_SOURCE_ROUTE', verificationState: 'CONFIRMED', verificationReceipt: routeReceipt },
        { type: 'CALLS', verificationState: 'CONFIRMED', verificationReceipt: claimReceipt });
    }
    interactionGraphs.push(graph);
  }
  const bridge = legacy ? { contracts: [{ contractId: 'contract:bank' }], bindings } : { contracts: [], bindings, interactionGraphs };
  return { schemaVersion: 'trace.real-bank-pilot/1', state: 'CONFIRMED', reason: null, bridge,
    workspace: { authority, httpConsumers, children: [{ repoId: 'bank', languageId: 'csharp', result: { ir: { nodes: pad ? ['__PAD_NODES__'] : [], edges: pad ? ['__PAD_EDGES__', ...edges] : edges }, candidates: pad ? ['__PAD_CANDIDATES__', ...candidates] : candidates } }] },
    privacy: { customerDataPersisted: false } };
}

// Streams bank-scale padding (unrelated confirmed IR) into the placeholders, so the
// relocated V8 checks scan realistic edge/candidate arrays before finding a proof.
function writeLargeEvidence(path, evidence, { nodesMiB, edges, candidates }) {
  const text = JSON.stringify(evidence);
  const fd = openSync(path, 'wx');
  const write = value => writeSync(fd, value);
  const [head, rest1] = text.split('"__PAD_NODES__"');
  const [middle, rest2] = rest1.split('"__PAD_EDGES__"');
  const [tail1, tail2] = rest2.split('"__PAD_CANDIDATES__"');
  const stream = (count, make) => { for (let n = 0; n < count;) { const chunk = []; for (let k = 0; k < 2000 && n < count; k++, n++) chunk.push(make(n)); write((n > 2000 ? ',' : '') + chunk.join(',')); } };
  write(head);
  const nodeTarget = nodesMiB * 1048576; let nodeBytes = 0; let n = 0;
  while (nodeBytes < nodeTarget) {
    const chunk = [];
    for (let k = 0; k < 2000; k++, n++) chunk.push(JSON.stringify({ id: `node:synthetic:${n}`, kind: 'callable', name: `Synthetic${n % 3165}.M${n}`, verificationState: 'CONFIRMED',
      sourceAnchor: { file: `Project${n % 27}/Area${n % 40}/Synthetic${n % 3165}.cs`, startLine: n % 400, sourceSha256: 'a'.repeat(64) } }));
    const value = (n > 2000 ? ',' : '') + chunk.join(','); write(value); nodeBytes += Buffer.byteLength(value);
  }
  write(middle);
  stream(edges, k => JSON.stringify({ kind: 'contains', from: `type:${k % 3165}`, to: `node:synthetic:${k}`, verificationState: 'CONFIRMED', evidence: { verificationReceipt: { candidateKey: `pad:${k}` } } }));
  write(',');
  write(tail1.startsWith(',') ? tail1.slice(1) : tail1);
  stream(candidates, k => JSON.stringify({ candidateKey: `pad:${k}`, verificationState: 'CONFIRMED', verificationReceipt: { candidateKey: `pad:${k}`, kind: 'contains' } }));
  write(',');
  write(tail2.startsWith(',') ? tail2.slice(1) : tail2);
  closeSync(fd);
}

// ---------------------------------------------------------------- workspace + server
function workspaceFixture(name, files = 5) {
  const base = join(temporary, name); const repo = join(base, 'repo'); const ws = join(base, 'ws');
  mkdirSync(repo, { recursive: true }); mkdirSync(ws, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  const filler = 'x'.repeat(files > 100 ? 6000 : 10);
  for (let i = 0; i < files; i++) {
    const dir = join(repo, `Project${i % 27}`, `Area${i % 40}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `Synthetic${i}.cs`), `public class Synthetic${i} { /* ${filler} */ public int M() { return ${i}; } }\n`);
  }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  const configPath = join(ws, 'trace-pilot.workspace.json');
  writeFileSync(configPath, JSON.stringify({ version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp'] }], contracts: [] }));
  const authority = JSON.parse(JSON.stringify(createLocalWorktreeSnapshot(loadLocalWorkspaceConfig(configPath), join(ws, 'local-worktree-snapshot.json'))));
  return { base, repo, ws, authority, evidence: join(ws, 'pilot-evidence.json'), firstFile: join(repo, authority.repositories[0].files[0].relativePath) };
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer(); server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolvePort(port)); });
  });
}

function request(port, path, { secret, headers = {}, method = 'GET', body } = {}) {
  return new Promise((resolveResponse, reject) => {
    const started = process.hrtime.bigint();
    const req = http.request({ host: '127.0.0.1', port, path, method, agent: false, headers: { ...(secret ? { 'X-Trace-Token': secret } : {}), ...headers } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks), ms: Number((process.hrtime.bigint() - started) / 1000000n) }));
    });
    req.on('error', reject); req.setTimeout(120000, () => req.destroy(new Error('request timeout')));
    req.end(body);
  });
}

// Mirrors Start-TracePilot.ps1 [5.7]: server child + the readiness waiter.
async function launch(fixture, secret, port) {
  for (const name of readdirSync(fixture.ws)) if (name.startsWith('pilot-server')) rmSync(join(fixture.ws, name), { force: true });
  const out = openSync(join(fixture.ws, 'pilot-server.stdout.log'), 'w'); const err = openSync(join(fixture.ws, 'pilot-server.stderr.log'), 'w');
  const child = spawn(process.execPath, [serverScript], { cwd: fixture.ws, windowsHide: true, stdio: ['ignore', out, err],
    env: { ...productEnv, TRACE_PILOT_EVIDENCE_PATH: fixture.evidence, TRACE_ACCESS_TOKEN: secret, TRACE_PORT: String(port) } });
  closeSync(out); closeSync(err);
  const exit = new Promise(resolveExit => child.once('exit', resolveExit));
  const waiter = await new Promise(resolveWaiter => {
    const run = spawn(process.execPath, [waiterScript, '--workspace', fixture.ws, '--pid', String(child.pid), '--port', String(port)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...productEnv, TRACE_ACCESS_TOKEN: secret } });
    let output = ''; run.stdout.on('data', chunk => { output += chunk; }); run.stderr.on('data', chunk => { output += chunk; });
    run.once('exit', code => resolveWaiter({ code, output }));
  });
  const read = file => { try { return JSON.parse(readFileSync(join(fixture.ws, file), 'utf8')); } catch { return null; } };
  return { child, waiter, diagnostics: read('pilot-server-startup-diagnostics.json'), status: read('pilot-server-startup-status.json'),
    interactions: () => read('pilot-server-interactions.json'),
    async stop() { if (child.exitCode === null && child.signalCode === null) { child.kill(); await exit; } } };
}

function assertPrivacy(ws, secret, traceIds = []) {
  for (const name of readdirSync(ws).filter(item => item.startsWith('pilot-server'))) {
    const text = readFileSync(join(ws, name), 'utf8');
    assert.equal(text.includes(secret), false, `${name} never contains the session token`);
    for (const traceId of traceIds) assert.equal(text.includes(traceId), false, `${name} never contains a traceId`);
    assert.doesNotMatch(text, /Synthetic\d+\.cs|public class|Service\d\.Load|\/api\/r\d/u, `${name} carries no source/evidence contents`);
  }
}

async function nextInteraction(port, secret, traceId) {
  const recorder = recordingFetch(port);
  const send = await loadBackground(backgroundPath, recorder.fetchImplementation);
  const response = await send({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token: secret, traceId });
  return { response, outcome: panelOutcome(response, traceId), log: recorder.log };
}

// ================================================================= provenance pins
test('HOTFIX009 V8 reference is the verbatim V8 extension and the panel matcher is unchanged', () => {
  assert.equal(sha(lfText(v8BackgroundPath)), V8_BACKGROUND_SHA256, 'V8 background.js reference (f133a5c)');
  assert.equal(sha(lfText(v8PanelPath)), V8_PANEL_SHA256, 'V8 panel.js reference (f133a5c)');
  const v8Panel = readFileSync(v8PanelPath, 'utf8').replace(/\r\n/gu, '\n');
  const start = v8Panel.indexOf('export function buildPilotTraceResult');
  const end = v8Panel.indexOf('\nexport function renderGraph');
  assert.ok(start > 0 && end > start);
  assert.equal(`export ${buildPilotTraceResult.toString().replace(/\r\n/gu, '\n')}`, v8Panel.slice(start, end).trimEnd(), 'buildPilotTraceResult identical to V8');
  // The whole-evidence checks moved to the server byte-for-byte.
  const v8Block = readFileSync(v8BackgroundPath, 'utf8').replace(/\r\n/gu, '\n').split('\n').slice(159, 245).join('\n');
  const moduleText = readFileSync(join(productRoot, 'pilot/runtime/pilot-interaction-index.mjs'), 'utf8').replace(/\r\n/gu, '\n');
  assert.ok(moduleText.includes(`const LIMITS = INTERACTION_LIMITS;\n${v8Block}\n}`), 'validatePilotEvidence is the verbatim V8 block');
});

test('HOTFIX009 extension 5 MiB ingestion cap stays meaningful and applies to the interaction response', () => {
  const background = readFileSync(join(root, 'apps/devtools-extension/background.js'), 'utf8');
  assert.match(background, /MAX_BYTES:\s*5\s*\*\s*1024\s*\*\s*1024/u);
  assert.match(background, /pilot-interaction\?traceId=' \+ traceId, LIMITS\.MAX_BYTES\)/u);
  assert.doesNotMatch(background, /pilot-evidence\.json/u, 'extension never requests the full evidence');
  assert.ok(INTERACTION_LIMITS.MAX_RESPONSE_BYTES <= 1024 * 1024, 'server response bound is far below the extension cap');
});

// ================================================================= equivalence (4, 5, 6, 7)
async function compareWithV8(evidence, traceIds) {
  const bytes = Buffer.from(JSON.stringify(evidence), 'utf8');
  const v8Send = await loadBackground(v8BackgroundPath, async () => new Response(bytes));
  const v8Response = await v8Send({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token: 'a'.repeat(64) });
  let index = null;
  try { index = buildInteractionIndex(JSON.parse(bytes)); } catch { index = null; }
  const outcomes = [];
  for (const traceId of traceIds) {
    const expected = panelOutcome(v8Response, traceId);
    const served = index ? interactionResponse(index, traceId, sha(bytes)) : null;
    const tooLarge = served && Buffer.byteLength(served.body) > INTERACTION_LIMITS.MAX_RESPONSE_BYTES;
    const requested = [];
    const v9Send = await loadBackground(backgroundPath, async url => {
      requested.push(url);
      if (!served) return new Response(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' }), { status: 409 });
      if (tooLarge) return new Response(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_INTERACTION_RESPONSE_TOO_LARGE' }), { status: 409 });
      return new Response(served.body);
    });
    const actual = panelOutcome(await v9Send({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token: 'a'.repeat(64), traceId }), traceId);
    assert.deepEqual(requested, [`http://127.0.0.1:8082/__trace/pilot-interaction?traceId=${traceId}`]);
    assert.deepEqual(actual, expected, `V9 panel outcome equals V8 for ${traceId.slice(0, 8)}`);
    outcomes.push(actual);
  }
  return outcomes;
}

test('HOTFIX009 tiny evidence: V9 server slice + extension == V8 full-evidence extension (valid, stopped, unknown)', async () => {
  const fixture = workspaceFixture('equivalence', 3);
  const evidence = makeEvidence(fixture.authority, { chains: 2, httpOnly: 1 });
  const outcomes = await compareWithV8(evidence, [tid(0), tid(1), tid(2), tid('unknown')]);
  assert.deepEqual(outcomes[0].result.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE']);
  assert.equal(outcomes[2].result.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
  assert.equal(outcomes[3].result.level, 'TRACE_STOPPED'); assert.equal(outcomes[3].result.stopReason, 'NO_AUTHENTICATED_TRACE_ID');
  assert.equal(outcomes[3].result.nodes[0].verificationState, 'UNVERIFIED');
});

test('HOTFIX009 ambiguous interaction => TRACE_STOPPED / AMBIGUOUS_PILOT_INTERACTION, same as V8', async () => {
  const fixture = workspaceFixture('ambiguous', 3);
  const evidence = makeEvidence(fixture.authority, { chains: 1, httpOnly: 1 });
  evidence.bridge.interactionGraphs.push(structuredClone(evidence.bridge.interactionGraphs[1]));
  evidence.bridge.interactionGraphs.push(structuredClone(evidence.bridge.interactionGraphs[1]));
  const [valid, ambiguous] = await compareWithV8(evidence, [tid(0), tid(1)]);
  assert.equal(valid.shown, 'TRACE');
  assert.equal(ambiguous.result.level, 'TRACE_STOPPED'); assert.equal(ambiguous.result.stopReason, 'AMBIGUOUS_PILOT_INTERACTION');
  const index = buildInteractionIndex(structuredClone(evidence));
  const served = interactionResponse(index, tid(1), 'f'.repeat(64));
  assert.equal(served.matchCount, 3); assert.equal(served.returned, 2, 'at most two items needed to prove ambiguity');
});

test('HOTFIX009 legacy bindings path (no interactionGraphs): exact, ambiguous and missing equal V8', async () => {
  const fixture = workspaceFixture('legacy', 3);
  const evidence = makeEvidence(fixture.authority, { chains: 2, httpOnly: 0, legacy: true });
  const exact = await compareWithV8(evidence, [tid(0), tid(1), tid('none')]);
  assert.equal(exact[0].result.stopReason, 'DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED');
  assert.equal(exact[2].result.stopReason, 'NO_EXACT_PILOT_INTERACTION_BINDING');
  evidence.bridge.bindings[1].consumer.traceElements.push(structuredClone(evidence.bridge.bindings[0].consumer.traceElements[0]));
  const [ambiguous] = await compareWithV8(evidence, [tid(0)]);
  assert.equal(ambiguous.result.stopReason, 'AMBIGUOUS_PILOT_INTERACTION');
});

test('HOTFIX009 forged / unproven evidence is rejected exactly where V8 rejected it (whole evidence, every traceId)', async () => {
  const fixture = workspaceFixture('forged', 3);
  const base = () => makeEvidence(fixture.authority, { chains: 2, httpOnly: 1 });
  const forgeries = {
    'forged controller identity': e => { e.bridge.interactionGraphs[0].nodes[3].identity = 'handler:forged'; },
    'fabricated contract node': e => { e.bridge.interactionGraphs[2].nodes.push({ type: 'CONTRACT', verificationState: 'CONFIRMED' }); e.bridge.interactionGraphs[2].edges.push({ type: 'BINDS_EXACT_CONTRACT', verificationState: 'CONFIRMED' }); },
    'forged HTTP receipt': e => { e.bridge.interactionGraphs[1].edges[1].verificationReceipt = { forged: true }; },
    'forged route receipt': e => { e.bridge.interactionGraphs[0].edges[2].verificationReceipt = { forged: true }; },
    'forged downstream receipt': e => { e.bridge.interactionGraphs[1].edges[3].verificationReceipt = { forged: true }; },
    'unverified downstream claim': e => { e.workspace.children[0].result.candidates[0].verificationState = 'UNVERIFIED'; },
    'forged snapshot source anchor': e => { e.bridge.bindings[0].provider.sourceAnchor.snapshotSha256 = '0'.repeat(64); },
    'changed source digest in anchor': e => { e.bridge.bindings[1].consumer.sourceAnchor.sourceSha256 = '0'.repeat(64); },
    'unauthenticated graph': e => { e.workspace.httpConsumers[2].verificationState = 'UNVERIFIED'; },
    'unverified graph node': e => { e.bridge.interactionGraphs[2].nodes[2].verificationState = 'UNVERIFIED'; },
    'malformed binding': e => { e.bridge.bindings.push({}); }
  };
  for (const [label, forge] of Object.entries(forgeries)) {
    const evidence = base(); forge(evidence);
    assert.throws(() => buildInteractionIndex(structuredClone(evidence)), undefined, label);
    const outcomes = await compareWithV8(evidence, [tid(0), tid(1), tid(2)]);
    for (const outcome of outcomes) assert.deepEqual(outcome, { shown: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' }, label);
  }
});

test('HOTFIX009 query grammar is exact and bounded', () => {
  const id = tid(0);
  assert.equal(parseInteractionQuery(`/__trace/pilot-interaction?traceId=${id}`), id);
  for (const bad of [`/__trace/pilot-interaction?traceId=${id}&x=1`, `/__trace/pilot-interaction?traceId=${id.toUpperCase()}`,
    `/__trace/pilot-interaction?traceId=${id.slice(1)}`, `/__trace/pilot-interaction?traceid=${id}`, `/__trace/pilot-interaction/?traceId=${id}`,
    `/__trace/pilot-interaction?traceId=${id}%00`, `/__trace/pilot-interaction?traceId=${'x'.repeat(5000)}`, '/__trace/pilot-interaction', null]) {
    assert.equal(parseInteractionQuery(bad), null, String(bad).slice(0, 80));
  }
});

// ================================================================= real server (1, 3, 5-10)
test('HOTFIX009 tiny evidence through the real server: NEXT_INTERACTION_READY, bounded exact slice, stops fail closed', async () => {
  const fixture = workspaceFixture('server-small', 5);
  const evidence = makeEvidence(fixture.authority, { chains: 2, httpOnly: 2 });
  evidence.bridge.interactionGraphs.push(structuredClone(evidence.bridge.interactionGraphs[3]));
  writeFileSync(fixture.evidence, JSON.stringify(evidence));
  const port = await freePort(); const secret = token();
  const run = await launch(fixture, secret, port);
  const traceIds = [tid(0), tid(1), tid(2), tid(3)];
  try {
    assert.equal(run.waiter.code, 0, run.waiter.output);
    assert.match(run.waiter.output, /TRACE_SERVER_READY/u);
    assert.match(run.waiter.output, /NEXT_INTERACTION_READY \(indeks \d+ ms; izlenebilir etkilesim: 4\)/u);
    assert.deepEqual(run.diagnostics.nextInteraction, { state: 'READY', code: null, graphMode: true, indexedItems: 5, indexedTraceIds: 4 });
    assert.ok(Number.isInteger(run.diagnostics.interactionIndexMs));
    // 1 + 3: exact, bounded, only the queried interaction.
    const valid = await nextInteraction(port, secret, tid(0));
    assert.equal(valid.outcome.shown, 'TRACE');
    assert.deepEqual(valid.outcome.result.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE']);
    assert.deepEqual(valid.log.urls, [`http://127.0.0.1:8082/__trace/pilot-interaction?traceId=${tid(0)}`]);
    assert.ok(valid.log.bytes < 16384, `bounded response: ${valid.log.bytes} bytes`);
    const raw = await request(port, `/__trace/pilot-interaction?traceId=${tid(0)}`, { secret });
    for (const other of traceIds.slice(1)) assert.equal(raw.body.toString().includes(other), false, 'no unrelated evidence');
    assert.equal(raw.body.toString().includes('workspace'), false, 'no workspace/authority/IR in the slice');
    assert.equal(JSON.parse(raw.body).evidenceSha256, sha(readFileSync(fixture.evidence)));
    // 5 + 6: ambiguous / missing.
    assert.equal((await nextInteraction(port, secret, tid(3))).outcome.result.stopReason, 'AMBIGUOUS_PILOT_INTERACTION');
    assert.equal((await nextInteraction(port, secret, tid('missing'))).outcome.result.stopReason, 'NO_AUTHENTICATED_TRACE_ID');
    // Full evidence endpoint no longer exists.
    assert.equal((await request(port, '/__trace/pilot-evidence.json', { secret })).status, 404);
    // 9: invalid / wrong / missing / previous-session token.
    const previousSession = token();
    for (const [label, headers] of [['missing', {}], ['wrong', { 'X-Trace-Token': token() }], ['previous session', { 'X-Trace-Token': previousSession }],
      ['malformed', { 'X-Trace-Token': 'not-a-token' }], ['uppercase', { 'X-Trace-Token': secret.toUpperCase() }]]) {
      assert.equal((await request(port, `/__trace/pilot-interaction?traceId=${tid(0)}`, { headers })).status, 401, label);
    }
    // 10: malformed / oversized query and request bodies.
    for (const path of [`/__trace/pilot-interaction?traceId=${tid(0)}&x=1`, '/__trace/pilot-interaction?traceId=zz', `/__trace/pilot-interaction?traceId=${'a'.repeat(4000)}`]) {
      const rejected = await request(port, path, { secret });
      assert.equal(rejected.status, 400, path.slice(0, 60));
      assert.deepEqual(JSON.parse(rejected.body), { state: 'TRACE_STOPPED', reason: 'PILOT_INTERACTION_QUERY_INVALID' });
    }
    assert.equal((await request(port, `/__trace/pilot-interaction?traceId=${tid(0)}`, { secret, headers: { 'content-length': '5' }, body: 'hello' })).status, 400);
    assert.equal((await request(port, `/__trace/pilot-interaction?traceId=${tid(0)}`, { secret, method: 'POST', body: '{}' })).status, 405);
    const huge = await request(port, `/__trace/pilot-interaction?traceId=${'a'.repeat(70000)}`, { secret }).catch(() => ({ status: 'RESET' }));
    assert.ok([400, 414, 431, 'RESET'].includes(huge.status), `oversized URL rejected (${huge.status})`);
    // Diagnostics: counters, codes, sizes, timings only.
    const diagnostics = run.interactions();
    assert.ok(diagnostics.counters.received >= 8 && diagnostics.counters.sliceReturned >= 4 && diagnostics.counters.unauthorized >= 5 && diagnostics.counters.queryValidationFailed >= 4);
    const returned = diagnostics.recent.find(event => event.outcome === 'SLICE_RETURNED');
    assert.equal(returned.queryValidation, 'PASS'); assert.equal(returned.lookup, 'COMPLETED');
    assert.ok(Number.isInteger(returned.matchCount) && Number.isInteger(returned.responseBytes) && Number.isInteger(returned.lookupMs) && Number.isInteger(returned.authorityMs));
    // 8: source changed after snapshot => every later query stops (latched).
    const original = readFileSync(fixture.firstFile);
    writeFileSync(fixture.firstFile, Buffer.concat([original, Buffer.from('// changed after snapshot\n')]));
    try {
      const stopped = await nextInteraction(port, secret, tid(0));
      assert.equal(stopped.response.success, false); assert.equal(stopped.response.error, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
      assert.deepEqual(stopped.outcome, { shown: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' });
    } finally { writeFileSync(fixture.firstFile, original); }
    assert.equal((await request(port, `/__trace/pilot-interaction?traceId=${tid(0)}`, { secret })).status, 409, 'session stays stopped');
    assert.equal((await request(port, '/__trace/ready', { secret })).status, 409, 'readiness reports the known stop');
    assert.equal(run.interactions().recent.at(-1).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
    assertPrivacy(fixture.ws, secret, traceIds);
  } finally { await run.stop(); }
});

test('HOTFIX009 forged authority: evidence rejected at index time, server READY, every query PILOT_EVIDENCE_REJECTED', async () => {
  const fixture = workspaceFixture('server-forged', 3);
  const evidence = makeEvidence(fixture.authority, { chains: 2, httpOnly: 1 });
  evidence.bridge.bindings[0].provider.sourceAnchor.snapshotSha256 = '0'.repeat(64);
  writeFileSync(fixture.evidence, JSON.stringify(evidence));
  const port = await freePort(); const secret = token();
  const run = await launch(fixture, secret, port);
  try {
    assert.equal(run.waiter.code, 0, run.waiter.output);
    assert.match(run.waiter.output, /TRACE_STOPPED \/ NEXT_INTERACTION_UNAVAILABLE \/ PILOT_EVIDENCE_REJECTED \/ MALFORMED_PILOT_BINDING/u);
    assert.deepEqual(run.diagnostics.nextInteraction, { state: 'PILOT_EVIDENCE_REJECTED', code: 'MALFORMED_PILOT_BINDING', graphMode: false, indexedItems: null, indexedTraceIds: null });
    for (const traceId of [tid(0), tid(2), tid('x')]) {
      const result = await nextInteraction(port, secret, traceId);
      assert.equal(result.response.error, 'PILOT_EVIDENCE_REJECTED');
      assert.deepEqual(result.outcome, { shown: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' });
    }
    assert.equal((await request(port, '/__trace/ready', { secret })).status, 200, 'rejection is not an authority stop');
    assertPrivacy(fixture.ws, secret, [tid(0), tid(2)]);
  } finally { await run.stop(); }
});

test('HOTFIX009 oversized interaction response is refused by the server (bounded), never truncated into a trace', async () => {
  const fixture = workspaceFixture('server-oversized', 3);
  const evidence = makeEvidence(fixture.authority, { chains: 1, httpOnly: 0, legacy: true });
  const element = evidence.bridge.bindings[0].consumer.traceElements[0];
  for (let i = 0; i < 6000; i++) evidence.bridge.bindings[0].consumer.traceElements.push({ ...structuredClone(element), traceId: tid(`bulk:${i}`) });
  writeFileSync(fixture.evidence, JSON.stringify(evidence));
  const port = await freePort(); const secret = token();
  const run = await launch(fixture, secret, port);
  try {
    assert.equal(run.waiter.code, 0, run.waiter.output);
    const result = await nextInteraction(port, secret, tid(0));
    assert.equal(result.response.error, 'PILOT_INTERACTION_RESPONSE_TOO_LARGE');
    assert.deepEqual(result.outcome, { shown: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' });
    assert.ok(result.log.bytes < 1024);
    const event = run.interactions().recent.at(-1);
    assert.equal(event.reason, 'PILOT_INTERACTION_RESPONSE_TOO_LARGE'); assert.ok(event.responseBytes > INTERACTION_LIMITS.MAX_RESPONSE_BYTES);
  } finally { await run.stop(); }
});

// ================================================================= bank scale (2, 12)
test('HOTFIX009 synthetic ~260 MB / 3165-file bank evidence: extension never fetches it; bounded NEXT INTERACTION succeeds', { timeout: 900000 }, async () => {
  const fixture = workspaceFixture('large', 3165);
  const evidence = makeEvidence(fixture.authority, { chains: 60, httpOnly: 60, pad: true });
  writeLargeEvidence(fixture.evidence, evidence, { nodesMiB: 215, edges: 200000, candidates: 65559 });
  const evidenceBytes = statSync(fixture.evidence).size;
  assert.ok(evidenceBytes >= 255 * 1048576 && evidenceBytes <= 300 * 1048576, `evidence ${evidenceBytes} bytes`);
  const port = await freePort(); const secret = token();
  const started = Date.now();
  const run = await launch(fixture, secret, port);
  try {
    assert.equal(run.waiter.code, 0, run.waiter.output);
    assert.match(run.waiter.output, /NEXT_INTERACTION_READY/u);
    const status = run.status;
    assert.equal(status.nextInteraction.state, 'READY'); assert.equal(status.nextInteraction.indexedTraceIds, 120);
    const probes = [];
    for (let i = 0; i < 3; i++) probes.push((await request(port, '/__trace/ready', { secret })).ms);
    assert.ok(Math.max(...probes) < 1000, `readiness stays cheap: ${probes}`);
    const latencies = [];
    let valid;
    for (const traceId of [tid(0), tid(59), tid(119)]) {
      const t0 = Date.now(); const result = await nextInteraction(port, secret, traceId); latencies.push(Date.now() - t0);
      assert.equal(result.outcome.shown, 'TRACE', JSON.stringify(result.response).slice(0, 200));
      assert.deepEqual(result.log.urls, [`http://127.0.0.1:8082/__trace/pilot-interaction?traceId=${traceId}`]);
      assert.ok(result.log.bytes < 64 * 1024, `response ${result.log.bytes} bytes`);
      if (traceId === tid(0)) valid = result;
    }
    assert.deepEqual(valid.outcome.result.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE']);
    assert.equal(valid.outcome.result.nodes.every(node => node.verificationState === 'CONFIRMED'), true);
    const stopped = await nextInteraction(port, secret, tid(100));
    assert.equal(stopped.outcome.result.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
    assert.equal((await nextInteraction(port, secret, tid('none'))).outcome.result.stopReason, 'NO_AUTHENTICATED_TRACE_ID');
    // The extension-side V8 path would have refused this artifact outright.
    const v8Send = await loadBackground(v8BackgroundPath, async () => new Response(readFileSync(fixture.evidence), { headers: { 'content-length': String(evidenceBytes) } }));
    assert.equal((await v8Send({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token: secret })).error, 'EVIDENCE_TOO_LARGE', 'V8 blocker reproduced');
    const event = run.interactions().recent.at(-1);
    console.log(`HOTFIX009 LARGE: evidence=${evidenceBytes} bytes files=3165 ready@${Date.now() - started - latencies.reduce((a, b) => a + b, 0)}ms ` +
      `read=${status.timings.evidenceReadMs}ms parse=${status.timings.evidenceParseMs}ms authority=${status.timings.authorityMs}ms index=${status.timings.interactionIndexMs}ms ` +
      `rssAfterIndex=${status.memory.rssMiB}MiB heapAfterIndex=${status.memory.heapUsedMiB}MiB peakRss=${status.memory.peakRssMiB}MiB ` +
      `heapAtLastQuery=${event.heapUsedMiB}MiB nextInteraction=${latencies.join('/')}ms (authority re-proof ${event.authorityMs}ms, lookup ${event.lookupMs}ms) responseBytes=${valid.log.bytes}`);
    assert.ok(Number.isInteger(status.memory.peakRssMiB) && Number.isInteger(event.heapUsedMiB));
    assertPrivacy(fixture.ws, secret, [tid(0), tid(59), tid(119)]);
  } finally { await run.stop(); rmSync(fixture.base, { recursive: true, force: true, maxRetries: 3 }); }
});
