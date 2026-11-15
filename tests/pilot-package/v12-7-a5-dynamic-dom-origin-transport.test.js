// V12.7-A5: the dynamic DOM callsite index travels
//   snapshot sources -> pilot-cli analysis -> pilot evidence (aggregate hash)
//   -> pilot-server whole-index validation against the snapshot authority
//   -> GET /__trace/dynamic-dom-origins with a SHA-256 receipt,
// with the same token and pinned-authority re-proof as the A3/A4 sets. Every
// callsite ID is recomputed from its own record and the snapshot: a changed span,
// break location, operation, file, receiver or support class, a reordered list or a
// supported callsite in a hazardous file rejects the WHOLE index.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import {
  buildDynamicDomOriginServedIndex, dynamicDomOriginsResponse, EMPTY_DYNAMIC_DOM_ORIGIN_INDEX
} from '../../pilot/runtime/pilot-interaction-index.mjs';
import { a5FixtureSources } from '../../pilot/browser/tests/generate-a5-dynamic-dom-origins.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const temporary = mkdtempSync(join(tmpdir(), 'trace-v12-7-a5-transport-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const FILES = new Map(a5FixtureSources());

function fixtureRepository(name, files) {
  const repo = join(temporary, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  for (const [file, bytes] of files) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), bytes); }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  return { repo, git };
}

function analyze(name, files) {
  const fixture = fixtureRepository(name, files);
  const workspace = join(temporary, name + '-workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [],
    repositories: [{ repoId: 'bank-web', role: 'frontend', root: fixture.repo, expectedCommit: fixture.git('rev-parse', 'HEAD'), languages: ['javascript'] }] }));
  execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
    '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
  return { ...fixture, workspace, evidence: JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8')) };
}

const main = analyze('bank-web', FILES);
const dynamicIndex = main.evidence.workspace.dynamicDomOriginIndex;

function startServer(workspace) {
  const token = randomBytes(32).toString('hex');
  const port = 21300 + Math.floor(Math.random() * 700);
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

test('A5 T1: the analysis writes the dynamic DOM callsite index under the aggregate hash', () => {
  assert.equal(dynamicIndex.schemaVersion, 'trace.pilot.dynamic-dom-origin-index/1');
  assert.equal(dynamicIndex.grammarVersion, 'trace.a5.dynamic-dom-grammar/1');
  assert.equal(dynamicIndex.analyzerVersion, 'trace.a5.callsite-analyzer/1');
  assert.equal(dynamicIndex.state, 'COMPLETE');
  const scripts = [...FILES.keys()].filter(file => file.endsWith('.js')).sort();
  assert.deepEqual(dynamicIndex.files.map(item => item.file), scripts, 'every eligible script, and only scripts');
  assert.ok(dynamicIndex.callsites.some(item => item.support === 'SUPPORTED') && dynamicIndex.callsites.some(item => item.support === 'UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER'));
  const { aggregateSha256, ...payload } = main.evidence.workspace;
  assert.match(aggregateSha256, /^[a-f0-9]{64}$/u);
  assert.ok(Object.hasOwn(payload, 'dynamicDomOriginIndex'));
});

test('A5 T2: server status, token, receipt over the exact bytes, byte-exact projection', async () => {
  const server = startServer(main.workspace);
  try {
    assert.equal((await server.ready())?.status, 200);
    const status = JSON.parse(readFileSync(join(main.workspace, 'pilot-server-startup-status.json'), 'utf8'));
    assert.equal(status.dynamicDomOrigins.state, 'READY');
    assert.equal(status.dynamicDomOrigins.callsites, dynamicIndex.callsites.length);
    assert.equal((await server.get('/__trace/dynamic-dom-origins', false)).status, 401, 'no token, no set');
    const response = await server.get('/__trace/dynamic-dom-origins');
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    const rawSet = response.body.slice(response.body.indexOf('"set":') + '"set":'.length, response.body.indexOf(',"setSha256":'));
    assert.equal(sha(rawSet), body.setSha256, 'receipt: hash of the exact bytes served');
    assert.equal(body.setSha256, status.dynamicDomOrigins.setSha256);
    assert.equal(body.set.snapshotSha256, main.evidence.workspace.authority.snapshotSha256);
    assert.equal(response.body, dynamicDomOriginsResponse(buildDynamicDomOriginServedIndex(main.evidence)).body, 'projection is a pure function of the evidence');
    for (const value of ['TR330006100519786457841326', 'CUST-SECRET-9921', 'ACC-100003', '<button', 'C:\\', '/Users/']) assert.ok(!response.body.includes(value), value);
  } finally {
    server.child.kill();
  }
});

test('A5 T3: one forged, respanned, relabelled or reordered record rejects the whole index', () => {
  const clone = () => structuredClone(main.evidence);
  const reject = (name, mutate, reason) => {
    const evidence = clone();
    mutate(evidence.workspace.dynamicDomOriginIndex, evidence.workspace);
    const served = buildDynamicDomOriginServedIndex(evidence);
    assert.deepEqual([served.state, served.reason, served.setJson], ['REJECTED', reason, null], name);
    assert.match(dynamicDomOriginsResponse(served).body, /"state":"REJECTED"/u, name);
  };
  const supported = index => index.callsites.find(item => item.support === 'SUPPORTED' && item.operation === 'CREATE_ELEMENT');
  reject('span moved', item => { supported(item).start = { line: 1, column: 0 }; }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('break location moved', item => { supported(item).breakAt.column += 1; }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('operation relabelled', item => { supported(item).operation = 'CREATE_ELEMENT_NS'; }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('unsupported form promoted to supported', item => {
    const site = item.callsites.find(entry => entry.support === 'UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT');
    site.support = 'SUPPORTED';
  }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('receiver changed', item => { item.callsites.find(entry => entry.receiver !== null).receiver = 'other'; }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('records reordered', item => { item.callsites.reverse(); }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('callsite moved to another file', item => { supported(item).file = 'Web/wwwroot/js/a5-bank.js'; }, 'DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
  reject('library flag removed from a file (would make framework code look like application code)', item => {
    item.files.find(file => file.flags.includes('LIBRARY_FILE')).flags = [];
    const site = item.callsites.find(entry => entry.support === 'UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER');
    site.support = 'SUPPORTED';
  }, 'DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
  reject('served hash forged', item => { item.files[0].servedSha256 = 'x'; }, 'DYNAMIC_DOM_ORIGIN_FILE_MALFORMED');
  reject('unknown file flag', item => { item.files[0].flags = ['TRUSTED']; }, 'DYNAMIC_DOM_ORIGIN_FILE_MALFORMED');
  reject('extra field (page-style path)', item => { item.callsites[0].sourcePath = 'C:\\bank\\app.js'; }, 'DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
  reject('stale snapshot authority', (item, workspace) => {
    workspace.authority.repositories[0].files.find(file => file.relativePath === 'Web/wwwroot/js/a5-dom.js').contentSha256 = sha('changed');
  }, 'DYNAMIC_DOM_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  reject('analyzer limit', item => { item.state = 'LIMIT'; item.reason = 'DYNAMIC_DOM_CALLSITE_LIMIT'; }, 'DYNAMIC_DOM_CALLSITE_LIMIT');
  reject('schema change', item => { item.grammarVersion = 'trace.a5.dynamic-dom-grammar/0'; }, 'DYNAMIC_DOM_ORIGIN_INDEX_MALFORMED');
  const absent = clone();
  delete absent.workspace.dynamicDomOriginIndex;
  assert.equal(buildDynamicDomOriginServedIndex(absent), EMPTY_DYNAMIC_DOM_ORIGIN_INDEX, 'pre-A5 evidence: ABSENT, never an empty READY set');
  assert.match(dynamicDomOriginsResponse(EMPTY_DYNAMIC_DOM_ORIGIN_INDEX).body, /"state":"ABSENT"/u);
});

test('A5 T4: source drift answers 409 and the customer repository is never mutated', async () => {
  const snapshot = () => ({ head: main.git('rev-parse', 'HEAD'), status: main.git('status', '--porcelain=v1', '--untracked-files=all'),
    files: [...FILES.keys()].map(file => sha(readFileSync(join(main.repo, file)))).join(',') });
  const before = snapshot();
  const server = startServer(main.workspace);
  try {
    assert.equal((await server.ready())?.status, 200);
    assert.equal((await server.get('/__trace/dynamic-dom-origins')).status, 200);
    assert.deepEqual(snapshot(), before, 'repository unchanged by analysis and serving');
    const script = join(main.repo, 'Web/wwwroot/js/a5-bank.js');
    const original = readFileSync(script);
    writeFileSync(script, Buffer.concat([original, Buffer.from('// drift\n')]));
    try {
      const drift = await server.get('/__trace/dynamic-dom-origins');
      assert.equal(drift.status, 409);
      assert.equal(JSON.parse(drift.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
    } finally {
      writeFileSync(script, original);
    }
  } finally {
    server.child.kill();
  }
});
