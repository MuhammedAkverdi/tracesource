// V12.7-A3: the template origin index travels
//   snapshot sources -> pilot-cli analysis -> pilot evidence (aggregate hash)
//   -> pilot-server whole-index validation -> GET /__trace/template-origins
// with a SHA-256 receipt, the same token and the same pinned-authority re-proof
// as /__trace/ui-bindings. A malformed or unauthoritative record rejects the
// WHOLE index: dropping a record could make another candidate falsely unique.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { buildTemplateOriginServedIndex, templateOriginsResponse, EMPTY_TEMPLATE_ORIGIN_INDEX } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { a3FixtureSources } from '../../pilot/browser/tests/generate-a3-template-origins.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const temporary = mkdtempSync(join(tmpdir(), 'trace-v12-7-a3-transport-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const FILES = Object.fromEntries([...a3FixtureSources()].map(([file, bytes]) => [file, bytes.toString('utf8')]));

function fixtureRepository(name, files) {
  const repo = join(temporary, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  return { repo, git };
}

function analyze(name, files) {
  const fixture = fixtureRepository(name, files);
  const workspace = join(temporary, name + '-workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [],
    repositories: [{ repoId: 'bank-web', role: 'frontend', root: fixture.repo, expectedCommit: fixture.git('rev-parse', 'HEAD'), languages: ['javascript'] }] }));
  const output = execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
    '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
  return { ...fixture, workspace, output, evidence: JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8')) };
}

const main = analyze('bank-web', FILES);
const index = main.evidence.workspace.templateOriginIndex;

function startServer(workspace) {
  const token = randomBytes(32).toString('hex');
  const port = 19800 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, [join(productRoot, 'pilot/runtime/pilot-server.mjs')], { cwd: workspace, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) } });
  const get = (path, withToken = true) => new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: withToken ? { 'X-Trace-Token': token } : {} }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
  });
  const ready = async () => {
    let answer = null;
    for (let attempt = 0; attempt < 100 && answer?.status !== 200; attempt++) {
      await new Promise(resolveWait => setTimeout(resolveWait, 150));
      answer = await get('/__trace/ready').catch(() => null);
    }
    return answer;
  };
  return { child, get, ready };
}

test('A3 T1: the analysis writes the template origin index into the pilot evidence, bound to the snapshot', () => {
  assert.equal(index.schemaVersion, 'trace.pilot.template-origin-index/1');
  assert.equal(index.emissionModelVersion, 'trace.a3.emission-model/1');
  assert.equal(index.counts.candidates, 91);
  const authority = main.evidence.workspace.authority;
  const files = new Map(authority.repositories[0].files.map(item => [item.relativePath, item.contentSha256]));
  for (const candidate of index.candidates) assert.equal(candidate.sourceSha256, files.get(candidate.file), candidate.file);
  assert.equal(new Set(index.candidates.map(item => item.candidateId)).size, 91);
  // The whole workspace payload (including the index) is covered by the aggregate hash.
  const { aggregateSha256, ...payload } = main.evidence.workspace;
  assert.match(aggregateSha256, /^[a-f0-9]{64}$/u);
  assert.ok(Object.hasOwn(payload, 'templateOriginIndex'));
});

test('A3 T2: server status, token, receipt and byte-exact projection', async () => {
  const server = startServer(main.workspace);
  try {
    assert.equal((await server.ready())?.status, 200);
    const status = JSON.parse(readFileSync(join(main.workspace, 'pilot-server-startup-status.json'), 'utf8')).templateOrigins;
    assert.deepEqual([status.state, status.candidates, status.literal, status.dynamicAttribute, status.transform, status.parserRepair, status.guards],
      ['READY', 91, 80, 4, 0, 7, 0]);
    assert.equal((await server.get('/__trace/template-origins', false)).status, 401, 'no token, no set');
    assert.equal((await server.get('/runtime-witness/a3-capability', false)).status, 401);
    const runtime = await server.get('/runtime-witness/a3-capability');
    assert.equal(runtime.status, 200);
    assert.deepEqual(JSON.parse(runtime.body), {
      schemaVersion: 'trace.a3.runtime-consumer/1', productCapability: 'DISABLED', state: 'UNVERIFIED',
      code: 'UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING', g8: 'UNVERIFIED_RW_S2_BUILD_CLOSURE_MISSING',
      parser: 'UNVERIFIED_RW_S2_DOM_BINDING_MISSING',
      liveSourceAuthority: 'UNVERIFIED_LIVE_SOURCE_SERVER_TEMPLATE_UNSUPPORTED', guardReplacements: 0, confirmedClaims: 0
    });
    const response = await server.get('/__trace/template-origins');
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    const rawSet = response.body.slice(response.body.indexOf('"set":') + '"set":'.length, response.body.indexOf(',"setSha256":'));
    assert.equal(sha(rawSet), body.setSha256, 'receipt: hash of the exact bytes served');
    assert.equal(body.setSha256, status.setSha256, 'served set == indexed set at startup');
    assert.equal(body.set.snapshotSha256, main.evidence.workspace.authority.snapshotSha256);
    assert.equal(response.body, templateOriginsResponse(buildTemplateOriginServedIndex(main.evidence, (repoId,file)=>Buffer.from(FILES[file]))).body, 'projection is a pure function of the evidence');
    for (const value of ['history-action', 'History', 'Hesap', 'C:\\', '/Users/']) assert.ok(!response.body.includes(value), value);
  } finally {
    server.child.kill();
  }
});

test('M2 transport: source policy requires the token and hashes the exact pinned projection', async () => {
  const server = startServer(main.workspace);
  try {
    await server.ready();
    assert.equal((await server.get('/__trace/parse-inert-policy', false)).status, 401);
    const response = await server.get('/__trace/parse-inert-policy');
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.state, 'READY');
    assert.equal(body.policy.snapshotSha256, main.evidence.workspace.authority.snapshotSha256);
    const raw = response.body.slice(response.body.indexOf('"policy":') + '"policy":'.length, response.body.indexOf(',"policySha256":'));
    assert.equal(sha(raw), body.policySha256);
    assert.ok(!response.body.includes('history-action'));
  } finally { server.child.kill(); }
});

test('A3 T3: one forged, stale or unauthoritative record rejects the whole index (never a smaller set)', () => {
  const clone = () => structuredClone(main.evidence);
  const reject = (name, mutate, reason) => {
    const evidence = clone();
    mutate(evidence.workspace.templateOriginIndex, evidence.workspace);
    const served = buildTemplateOriginServedIndex(evidence, (repoId,file)=>Buffer.from(FILES[file]));
    assert.deepEqual([served.state, served.reason, served.setJson], ['REJECTED', reason, null], name);
    assert.match(templateOriginsResponse(served).body, /"state":"REJECTED"/u, name);
  };
  reject('forged source hash', item => { item.candidates[0].sourceSha256 = sha('forged'); }, 'TEMPLATE_ORIGIN_CANDIDATE_MALFORMED');
  reject('file outside the snapshot', item => { item.candidates[0].file = 'Web/Views/Other.cshtml'; }, 'TEMPLATE_ORIGIN_CANDIDATE_MALFORMED');
  reject('literal without exact digest', item => { const c = item.candidates.find(x => x.candidateClass === 'LITERAL' && x.attributes.length); c.attributes[0][1] = null; }, 'TEMPLATE_ORIGIN_CANDIDATE_MALFORMED');
  reject('class/reason mismatch', item => { item.candidates[0].reason = null; item.candidates[0].candidateClass = 'TRANSFORM'; }, 'TEMPLATE_ORIGIN_CANDIDATE_MALFORMED');
  reject('extra field (page-style path)', item => { item.candidates[0].sourcePath = 'C:\\bank\\Detail.cshtml'; }, 'TEMPLATE_ORIGIN_CANDIDATE_MALFORMED');
  reject('duplicate identity', item => { item.candidates[1].candidateId = item.candidates[0].candidateId; }, 'TEMPLATE_ORIGIN_IDENTITY_CONFLICT');
  reject('stale snapshot authority', (item, workspace) => { workspace.authority.repositories[0].files.find(file => file.relativePath === 'Web/Views/Account/Detail.cshtml').contentSha256 = sha('changed'); },
    'TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  reject('emitter outside the snapshot', item => { item.emitters[0].file = 'Web/Views/Missing.cshtml'; }, 'TEMPLATE_ORIGIN_EMITTER_MALFORMED');
  reject('guard with an unknown shape', item => { item.guards.push({ repoId: 'bank-web', file: 'Web/Models/AccountDetailModel.cs', reason: 'x' }); }, 'TEMPLATE_ORIGIN_GUARD_MALFORMED');
  reject('schema change', item => { item.emissionModelVersion = 'trace.a3.emission-model/0'; }, 'TEMPLATE_ORIGIN_INDEX_MALFORMED');
  const absent = clone();
  delete absent.workspace.templateOriginIndex;
  assert.equal(buildTemplateOriginServedIndex(absent), EMPTY_TEMPLATE_ORIGIN_INDEX, 'pre-A3 evidence: ABSENT, never an empty READY set');
  assert.match(templateOriginsResponse(EMPTY_TEMPLATE_ORIGIN_INDEX).body, /"state":"ABSENT"/u);
});

test('A3 T4: source drift answers 409 and the customer repository is never mutated', async () => {
  const before = { head: main.git('rev-parse', 'HEAD'), status: main.git('status', '--porcelain=v1', '--untracked-files=all'),
    files: Object.keys(FILES).map(file => sha(readFileSync(join(main.repo, file)))).join(',') };
  const server = startServer(main.workspace);
  try {
    assert.equal((await server.ready())?.status, 200);
    assert.equal((await server.get('/__trace/template-origins')).status, 200);
    const after = { head: main.git('rev-parse', 'HEAD'), status: main.git('status', '--porcelain=v1', '--untracked-files=all'),
      files: Object.keys(FILES).map(file => sha(readFileSync(join(main.repo, file)))).join(',') };
    assert.deepEqual(after, before, 'repository unchanged by analysis and serving');
    const view = join(main.repo, 'Web/Views/Shared/_Chip.cshtml');
    const original = readFileSync(view);
    writeFileSync(view, '<span class="chip-target" data-changed="1">Chip</span>\n');
    try {
      const m2Drift = await server.get('/__trace/parse-inert-policy');
      assert.equal(m2Drift.status, 409);
      assert.equal(JSON.parse(m2Drift.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
      const drift = await server.get('/__trace/template-origins');
      assert.equal(drift.status, 409);
      assert.equal(JSON.parse(drift.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
    } finally {
      writeFileSync(view, original);
    }
  } finally {
    server.child.kill();
  }
});

test('A3 T5: other view engines in the repository are snapshot authority and guard every binding', () => {
  const legacy = analyze('bank-legacy', { ...FILES, 'Web/Legacy/Account.aspx': '<a class="history-action"><strong>History</strong></a>\n' });
  assert.ok(legacy.evidence.workspace.authority.repositories[0].files.some(item => item.relativePath === 'Web/Legacy/Account.aspx'), '.aspx is in the snapshot');
  assert.deepEqual(legacy.evidence.workspace.templateOriginIndex.guards.map(item => item.reason), ['NON_RAZOR_VIEW_ENGINE_SOURCE']);
  const served = buildTemplateOriginServedIndex(legacy.evidence);
  assert.equal(served.state, 'READY');
  assert.deepEqual(JSON.parse(served.setJson).guards, [['NON_RAZOR_VIEW_ENGINE_SOURCE', 1]]);
});
