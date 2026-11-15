import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { buildBackendInteractionIndex, backendInteractionResponse, parseBackendInteractionQuery } from '../../pilot/runtime/backend-interaction-index.mjs';
import { buildInteractionIndex } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { canonicalJson, sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';
import { loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';

const root = resolve(import.meta.dirname, '../..');
const temp = mkdtempSync(join(tmpdir(), 'trace-backend-binding-'));
test.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
const repo = join(temp, 'customer'), workspace = join(temp, 'work');
const path = 'Web/wwwroot/js/history.js';
const source = `// BACKEND_SOURCE_PRIVATE_SENTINEL_123456
document.getElementById('history').addEventListener('click', history);
document.getElementById('other').addEventListener('click', other);
function history() { fetch('/api/history', { method: 'GET' }); }
function other() { fetch('/api/history', { method: 'GET' }); }
`;
mkdirSync(dirname(join(repo, path)), { recursive: true }); mkdirSync(workspace);
writeFileSync(join(repo, path), source);
writeFileSync(join(repo, 'Web/wwwroot/index.html'), `<button id="history">History</button><button id="other">Other</button><script src="/js/history.js"></script>`);
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
git('init', '-q'); git('config', 'core.autocrlf', 'false'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
git('add', '.'); git('commit', '-q', '-m', 'backend binding source fixture');
writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [], repositories: [
  { repoId: 'bank-web', role: 'frontend', root: repo, expectedCommit: git('rev-parse', 'HEAD'), languages: ['javascript'] }
] }));
execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
  '--output', join(workspace, 'pilot-evidence.json')], { windowsHide: true, stdio: 'pipe', timeout: 60000, env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
const evidence = JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8'));
const snapshot = JSON.parse(readFileSync(join(workspace, 'local-worktree-snapshot.json'), 'utf8'));
const config = loadLocalWorkspaceConfig(join(workspace, 'trace-pilot.workspace.json'));
const before = git('status', '--porcelain=v1', '--untracked-files=all');
const index = buildBackendInteractionIndex(evidence, config, snapshot);
const sites = evidence.workspace.networkCausalityIndex.callsites.filter(item => item.support === 'SUPPORTED');
const consumer = evidence.workspace.httpConsumers[0];
const exact = sites.find(site => site.breakAt.line === consumer.sourceAnchor.line && site.breakAt.column === consumer.sourceAnchor.column);
const response = id => JSON.parse(backendInteractionResponse(index, id));

test('backend static retrieval: exact source identity, privacy and same-file same-route callsites remain distinct', () => {
  assert.equal(sites.length, 2);
  assert.equal(response(exact.callsiteId).matchCount, 1);
  assert.equal(response(exact.callsiteId).candidates[0].consumer.evidenceKey, consumer.evidenceKey);
  const other = sites.find(item => item.callsiteId !== exact.callsiteId);
  assert.ok(response(other.callsiteId).candidates.every(item => item.consumer.evidenceKey !== consumer.evidenceKey),
    'a second same-method/route callsite cannot retrieve the original consumer, even if the frozen static analyzer has no tail for it');
  assert.equal(response('f'.repeat(64)).matchCount, 0);
  assert.ok(response(exact.callsiteId).candidates[0].graph.nodes.every(node => !['UI_ELEMENT', 'UI_SOURCE'].includes(node.type)));
  // F-01: the static tail's own outcome travels with it, exactly as the verified graph states it.
  const original = evidence.bridge.interactionGraphs.find(graph => graph.nodes[2].evidenceKey === consumer.evidenceKey);
  const tail = response(exact.callsiteId).candidates[0].graph;
  assert.equal(original.level, 'TRACE_STOPPED');
  assert.equal(original.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
  assert.deepEqual([tail.level, tail.stopReason, tail.nodes.map(node => node.type)], [original.level, original.stopReason, ['HTTP']]);
  assert.ok(!backendInteractionResponse(index, exact.callsiteId).includes('BACKEND_SOURCE_PRIVATE_SENTINEL'));
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), before);
});

test('backend query accepts only one opaque callsite ID, no trace ID or method/path authority', () => {
  assert.equal(parseBackendInteractionQuery('/__trace/backend-interaction?callsiteId=' + exact.callsiteId), exact.callsiteId);
  for (const suffix of ['?traceId=' + exact.callsiteId, '?method=GET&path=/api/history', '?callsiteId=' + exact.callsiteId + '&traceId=' + 'a'.repeat(64),
    '?callsiteId=%61' + 'a'.repeat(63), '?callsiteId=' + exact.callsiteId.toUpperCase()]) assert.equal(parseBackendInteractionQuery('/__trace/backend-interaction' + suffix), null);
});

test('backend graph/source/evidence-key forgery fails despite repaired local outer artifacts', () => {
  const graphIndex = evidence.bridge.interactionGraphs.findIndex(graph => graph.nodes[2].evidenceKey === consumer.evidenceKey);
  for (const mutate of [
    e => { e.bridge.interactionGraphs[graphIndex].nodes[2].sourceAnchor.line++; },
    e => { e.bridge.interactionGraphs[graphIndex].nodes[2].sourceAnchor.column++; },
    e => { e.bridge.interactionGraphs[graphIndex].nodes[2].sourceAnchor.sourceSha256 = '0'.repeat(64); },
    e => { e.workspace.httpConsumers[0].evidenceKey = 'forged'; e.bridge.interactionGraphs[graphIndex].nodes[2].evidenceKey = 'forged'; },
    e => { e.workspace.httpConsumers[0].verificationReceipt.receiptSha256 = '0'.repeat(64); }
  ]) {
    const changed = structuredClone(evidence); mutate(changed);
    assert.throws(() => buildBackendInteractionIndex(changed, config, snapshot), /BACKEND_(?:GRAPH|HTTP)_SOURCE_FORGERY/u);
  }
  const repaired = structuredClone(evidence);
  const changedConsumer = repaired.workspace.httpConsumers[0];
  changedConsumer.evidenceKey = 'forged-repaired-key';
  const { verificationReceipt, verificationState, ...claim } = changedConsumer;
  const payload = { verifier: verificationReceipt.verifier, repoId: changedConsumer.repoId, commitHash: changedConsumer.repoCommit,
    evidenceKey: changedConsumer.evidenceKey, claimSha256: sha256(canonicalJson(claim)) };
  changedConsumer.verificationReceipt = { ...payload, receiptSha256: sha256(canonicalJson(payload)) };
  const changedGraph = repaired.bridge.interactionGraphs[graphIndex];
  changedGraph.nodes[2].evidenceKey = changedConsumer.evidenceKey;
  changedGraph.edges[1].verificationReceipt = structuredClone(changedConsumer.verificationReceipt);
  assert.doesNotThrow(() => buildInteractionIndex(repaired), 'self-consistent repaired static projection passes the existing outer graph checks');
  assert.throws(() => buildBackendInteractionIndex(repaired, config, snapshot), /BACKEND_HTTP_SOURCE_FORGERY/u,
    'the original source consumer is authority even after claim/receipt hashes and graph receipt are repaired');
});

test('backend wrong repository/path/line/column/hash/snapshot cannot match current A6 callsite', () => {
  for (const mutate of [
    c => { c.repoId = 'other-repository'; }, c => { c.sourceAnchor.file = 'Web/wwwroot/js/wrong.js'; },
    c => { c.sourceAnchor.line += 100; }, c => { c.sourceAnchor.column++; }, c => { c.sourceAnchor.sourceSha256 = '0'.repeat(64); }
  ]) {
    const changed = structuredClone(evidence); mutate(changed.workspace.httpConsumers[0]);
    const wrongIndex = buildBackendInteractionIndex(changed, config, snapshot);
    assert.equal(JSON.parse(backendInteractionResponse(wrongIndex, exact.callsiteId)).matchCount, 0);
  }
  const changed = structuredClone(evidence); changed.workspace.authority.snapshotSha256 = '0'.repeat(64);
  assert.throws(() => buildBackendInteractionIndex(changed, config, snapshot), /BACKEND_SNAPSHOT_MISMATCH/u);
});

test('backend competing consumers are ambiguous; identical UI projections are only one static tail', () => {
  const competing = structuredClone(evidence); competing.workspace.httpConsumers.push(structuredClone(consumer));
  assert.equal(JSON.parse(backendInteractionResponse(buildBackendInteractionIndex(competing, config, snapshot), exact.callsiteId)).matchCount, 2);
  const duplicateUi = structuredClone(evidence);
  duplicateUi.bridge.interactionGraphs.push(structuredClone(evidence.bridge.interactionGraphs.find(graph => graph.nodes[2].evidenceKey === consumer.evidenceKey)));
  assert.equal(JSON.parse(backendInteractionResponse(buildBackendInteractionIndex(duplicateUi, config, snapshot), exact.callsiteId)).matchCount, 1);
});

test('backend two real repositories with identical bytes/path/route never borrow the other repository consumer', () => {
  const second = join(temp, 'customer-b'), multi = join(temp, 'multi-work');
  mkdirSync(dirname(join(second, path)), { recursive: true }); mkdirSync(multi);
  writeFileSync(join(second, path), source);
  writeFileSync(join(second, 'Web/wwwroot/index.html'), readFileSync(join(repo, 'Web/wwwroot/index.html')));
  const gitB = (...args) => execFileSync('git', ['-C', second, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
  gitB('init', '-q'); gitB('config', 'core.autocrlf', 'false'); gitB('config', 'user.name', 'TRACE Synthetic'); gitB('config', 'user.email', 'trace@example.invalid');
  gitB('add', '.'); gitB('commit', '-q', '-m', 'identical backend source in repository B');
  const multiPath = join(multi, 'trace-pilot.workspace.json');
  writeFileSync(multiPath, JSON.stringify({ version: 1, contracts: [], repositories: [
    { repoId: 'bank-web', role: 'frontend', root: repo, expectedCommit: git('rev-parse', 'HEAD'), languages: ['javascript'] },
    { repoId: 'bank-web-b', role: 'frontend', root: second, expectedCommit: gitB('rev-parse', 'HEAD'), languages: ['javascript'] }
  ] }));
  execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', multiPath, '--output', join(multi, 'pilot-evidence.json')],
    { windowsHide: true, stdio: 'pipe', timeout: 60000, env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
  const multiEvidence = JSON.parse(readFileSync(join(multi, 'pilot-evidence.json'), 'utf8'));
  const multiSnapshot = JSON.parse(readFileSync(join(multi, 'local-worktree-snapshot.json'), 'utf8'));
  const multiConfig = loadLocalWorkspaceConfig(multiPath);
  const bSite = multiEvidence.workspace.networkCausalityIndex.callsites.find(s => s.repoId === 'bank-web-b' && s.breakAt.line === exact.breakAt.line);
  assert.ok(bSite && bSite.callsiteId !== exact.callsiteId);
  // Leave only A's already-confirmed static graphs. B's current operation must
  // find zero graphs even with exactly the same path/hash/position/method/route.
  multiEvidence.bridge.interactionGraphs = multiEvidence.bridge.interactionGraphs.filter(g => g.nodes[2].repoId === 'bank-web');
  const multiIndex = buildBackendInteractionIndex(multiEvidence, multiConfig, multiSnapshot);
  assert.equal(JSON.parse(backendInteractionResponse(multiIndex, bSite.callsiteId)).matchCount, 0);
  assert.equal(gitB('status', '--porcelain=v1', '--untracked-files=all'), '');
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), before);
});

test('backend transport: authentication, exact query, bounded response and sticky snapshot drift', async () => {
  const port = 28000 + Math.floor(Math.random() * 1000), token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [join(root, 'pilot/runtime/pilot-server.mjs')], { cwd: workspace, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) } });
  const get = (path, auth = true) => new Promise((done, reject) => {
    const request = http.get({ hostname: '127.0.0.1', port, path, headers: auth ? { 'X-Trace-Token': token } : {} }, reply => {
      const chunks = []; reply.on('data', chunk => chunks.push(chunk)); reply.on('end', () => done({ status: reply.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    }); request.on('error', reject); request.setTimeout(5000, () => request.destroy(new Error('TEST_TIMEOUT')));
  });
  try {
    let ready;
    for (let i = 0; i < 100; i++) { ready = await get('/__trace/ready').catch(() => null); if (ready?.status === 200) break; await new Promise(done => setTimeout(done, 100)); }
    assert.equal(ready?.status, 200);
    const url = '/__trace/backend-interaction?callsiteId=' + exact.callsiteId;
    assert.equal((await get(url, false)).status, 401);
    assert.equal((await get('/__trace/backend-interaction?traceId=' + 'a'.repeat(64))).status, 400);
    const result = await get(url); assert.equal(result.status, 200); assert.equal(result.body, backendInteractionResponse(index, exact.callsiteId));
    assert.ok(Buffer.byteLength(result.body) < 1024 * 1024);
    writeFileSync(join(repo, path), source + '// drift\n');
    assert.equal((await get(url)).status, 409);
    writeFileSync(join(repo, path), source);
    assert.equal((await get(url)).status, 409);
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), before);
  } finally { child.kill(); }
});
