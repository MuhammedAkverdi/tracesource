import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { buildNetworkCausalityServedIndex, networkCausalityResponse } from '../../pilot/runtime/pilot-interaction-index.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const temporary = mkdtempSync(join(tmpdir(), 'trace-v12-7-a6-transport-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = readFileSync(join(root, 'pilot/browser/tests/fixtures/v127-a6/src/Web/wwwroot/js/a6.js'));
const file = 'Web/wwwroot/js/a6.js';
const repo = join(temporary, 'repo');
mkdirSync(join(repo, 'Web/wwwroot/js'), { recursive: true });
writeFileSync(join(repo, file), source);
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true,
  stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
git('config', 'core.autocrlf', 'false'); git('add', '.'); git('commit', '-q', '-m', 'synthetic');
const workspace = join(temporary, 'workspace');
mkdirSync(workspace);
writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [],
  repositories: [{ repoId: 'bank-web', role: 'frontend', root: repo, expectedCommit: git('rev-parse', 'HEAD'), languages: ['javascript'] }] }));
execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
  '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe',
  env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
const evidence = JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8'));

function startServer() {
  const token = randomBytes(32).toString('hex');
  const port = 22400 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, [join(root, 'pilot/runtime/pilot-server.mjs')], { cwd: workspace, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) } });
  const get = (path, withToken = true) => new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: withToken ? { 'X-Trace-Token': token } : {} }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
  });
  const ready = async () => {
    for (let i = 0; i < 100; i++) {
      await new Promise(resolveWait => setTimeout(resolveWait, 150));
      const answer = await get('/__trace/ready').catch(() => null);
      if (answer?.status === 200) return answer;
    }
    return null;
  };
  return { child, get, ready };
}

test('A6 transport: snapshot analysis writes a deterministic network index in the aggregate', () => {
  const index = evidence.workspace.networkCausalityIndex;
  assert.equal(index.schemaVersion, 'trace.pilot.network-causality-index/1');
  assert.equal(index.state, 'COMPLETE');
  assert.equal(index.files.length, 1);
  assert.ok(index.callsites.some(item => item.support === 'SUPPORTED'));
  assert.equal(evidence.workspace.authority.repositories[0].files.find(item => item.relativePath === file).contentSha256, sha(source));
  assert.match(evidence.workspace.aggregateSha256, /^[a-f0-9]{64}$/u);
});

test('A6 transport: token, whole-set receipt and source drift fail closed', async () => {
  const before = { head: git('rev-parse', 'HEAD'), status: git('status', '--porcelain=v1', '--untracked-files=all'), sha: sha(readFileSync(join(repo, file))) };
  const server = startServer();
  try {
    assert.equal((await server.ready())?.status, 200);
    assert.equal((await server.get('/__trace/network-causality', false)).status, 401);
    const response = await server.get('/__trace/network-causality');
    assert.equal(response.status, 200, response.body);
    const body = JSON.parse(response.body);
    const rawSet = response.body.slice(response.body.indexOf('"set":') + '"set":'.length, response.body.indexOf(',"setSha256":'));
    assert.equal(sha(rawSet), body.setSha256);
    assert.equal(body.set.snapshotSha256, evidence.workspace.authority.snapshotSha256);
    assert.equal(response.body, networkCausalityResponse(buildNetworkCausalityServedIndex(evidence)).body);
    assert.ok(!response.body.includes('ACC-PRIVATE-123456'));
    assert.deepEqual({ head: git('rev-parse', 'HEAD'), status: git('status', '--porcelain=v1', '--untracked-files=all'), sha: sha(readFileSync(join(repo, file))) }, before);
    writeFileSync(join(repo, file), Buffer.concat([source, Buffer.from('\n// drift')]));
    const drift = await server.get('/__trace/network-causality');
    assert.equal(drift.status, 409);
    assert.equal(JSON.parse(drift.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
  } finally { server.child.kill(); }
});
