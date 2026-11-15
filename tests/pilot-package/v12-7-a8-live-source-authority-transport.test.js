// V12.7-A8: the authenticated pilot server serves the served-source set built from the
// pinned LOCAL_WORKTREE_SNAPSHOT manifest (never from the evidence projections), re-proves
// that manifest on every request, and stays stopped after source drift or deletion.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';
import { buildLocalLiveSourceAuthority, liveSourceAuthorityResponse } from '../../packages/multi-repo-workspace/src/live-source-authority.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const temporary = mkdtempSync(join(tmpdir(), 'trace-v12-7-a8-transport-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const SENTINEL = 'TRACE_SOURCE_PRIVATE_SENTINEL_123456';
const lf = path => Buffer.from(readFileSync(join(root, path), 'utf8').replace(/\r\n?/gu, '\n'), 'utf8');
const bankSource = lf('pilot/browser/tests/fixtures/v127-a8/src/Web/wwwroot/js/a8-bank.js');
const headSource = Buffer.from(bankSource.toString('utf8').replace('İşlem Geçmişini Göster', 'Islem Gecmisini Goster'), 'utf8');
const repo = join(temporary, 'repo');
const file = 'Web/wwwroot/js/a8-bank.js';
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true,
  stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
const put = (path, bytes) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), bytes); };
put(file, headSource);
put('Web/wwwroot/js/a8-staged.js', lf('pilot/browser/tests/fixtures/v127-a8/src/Web/wwwroot/js/a8-staged.js'));
git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
git('config', 'core.autocrlf', 'false'); git('add', '.'); git('commit', '-q', '-m', 'synthetic');
// Dirty working tree: modified (S1), staged and untracked sources are the authority.
put(file, bankSource);
put('Web/wwwroot/js/a8-staged.js', Buffer.concat([lf('pilot/browser/tests/fixtures/v127-a8/src/Web/wwwroot/js/a8-staged.js'), Buffer.from('// staged\n')]));
git('add', 'Web/wwwroot/js/a8-staged.js');
put('Web/wwwroot/js/a8-untracked.js', lf('pilot/browser/tests/fixtures/v127-a8/src/Web/wwwroot/js/a8-untracked.js'));
const workspace = join(temporary, 'workspace');
mkdirSync(workspace);
writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [],
  repositories: [{ repoId: 'bank-web', role: 'frontend', root: repo, expectedCommit: git('rev-parse', 'HEAD'), languages: ['javascript'] }] }));
execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
  '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe',
  env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
const evidence = JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8'));
const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all');

function startServer(directory = workspace) {
  const token = randomBytes(32).toString('hex');
  const port = 23100 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, [join(root, 'pilot/runtime/pilot-server.mjs')], { cwd: directory, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(directory, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) } });
  let exited = false;
  child.on('exit', () => { exited = true; });
  const get = (path, withToken = true) => new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: withToken ? { 'X-Trace-Token': token } : {} }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
  });
  const ready = async () => {
    for (let i = 0; i < 100 && !exited; i++) {
      await new Promise(resolveWait => setTimeout(resolveWait, 150));
      const answer = await get('/__trace/ready').catch(() => null);
      if (answer?.status === 200) return answer;
    }
    return null;
  };
  return { child, get, ready, exited: () => exited };
}
const expectedBody = () => liveSourceAuthorityResponse(buildLocalLiveSourceAuthority(loadLocalWorkspaceConfig(join(workspace, 'trace-pilot.workspace.json')),
  JSON.parse(readFileSync(join(workspace, 'local-worktree-snapshot.json'), 'utf8')))).body;

test('A8 transport: token, whole-set receipt, pinned snapshot, working-tree statuses, no source text', async () => {
  const server = startServer();
  try {
    assert.equal((await server.ready())?.status, 200);
    assert.equal((await server.get('/__trace/live-source-authority', false)).status, 401);
    const response = await server.get('/__trace/live-source-authority');
    assert.equal(response.status, 200, response.body);
    assert.equal(response.body, expectedBody(), 'the served set is exactly the manifest-derived build');
    const body = JSON.parse(response.body);
    const rawSet = response.body.slice(response.body.indexOf('"set":') + 6, response.body.indexOf(',"setSha256":'));
    assert.equal(sha(rawSet), body.setSha256);
    assert.equal(body.set.snapshotSha256, evidence.workspace.authority.snapshotSha256);
    const record = path => body.set.files.find(item => item.file === path);
    assert.deepEqual([record(file).gitStatus, record(file).contentSha256, record(file).liveSha256], ['TRACKED_MODIFIED', sha(bankSource), sha(bankSource)]);
    assert.notEqual(record(file).contentSha256, sha(headSource), 'modified bytes are never attributed to HEAD');
    assert.equal(record('Web/wwwroot/js/a8-staged.js').gitStatus, 'TRACKED_STAGED');
    assert.equal(record('Web/wwwroot/js/a8-untracked.js').gitStatus, 'UNTRACKED');
    for (const secret of [SENTINEL, 'a8-apikey-FAKE-0123456789abcdef', 'core-banking.internal.example', 'TR330006100519786457841326', 'İşlem', repo])
      assert.ok(!response.body.includes(secret), `served set must not carry ${secret}`);
    const status = JSON.parse(readFileSync(join(workspace, 'pilot-server-startup-status.json'), 'utf8'));
    assert.equal(JSON.stringify(status).includes('liveSourceAuthority'), true, 'startup status reports the A8 set (counts only)');
  } finally { server.child.kill(); }
});

test('A8 transport: a forged evidence projection cannot change the served-source set', async () => {
  const copy = join(temporary, 'forged-projection');
  cpSync(workspace, copy, { recursive: true });
  const forged = JSON.parse(readFileSync(join(copy, 'pilot-evidence.json'), 'utf8'));
  const fake = sha(Buffer.from("forged S'"));
  for (const item of forged.workspace.authority.repositories[0].files) if (item.relativePath === file) item.contentSha256 = fake;
  for (const item of forged.workspace.networkCausalityIndex.files) if (item.file === file) { item.fileSha256 = fake; item.servedSha256 = fake; }
  writeFileSync(join(copy, 'pilot-evidence.json'), JSON.stringify(forged));
  const server = startServer(copy);
  try {
    assert.equal((await server.ready())?.status, 200);
    const response = await server.get('/__trace/live-source-authority');
    assert.equal(response.status, 200, response.body);
    assert.equal(response.body, expectedBody(), 'projection edits never reach the authority root');
    assert.ok(!response.body.includes(fake));
  } finally { server.child.kill(); }
});

test('A8 transport: a forged snapshot manifest never serves', async () => {
  const copy = join(temporary, 'forged-manifest');
  cpSync(workspace, copy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(copy, 'local-worktree-snapshot.json'), 'utf8'));
  manifest.repositories[0].files.find(item => item.relativePath === file).contentSha256 = sha(headSource);
  writeFileSync(join(copy, 'local-worktree-snapshot.json'), JSON.stringify(manifest));
  const server = startServer(copy);
  try {
    assert.equal(await server.ready(), null, 'the server never becomes ready on a forged manifest');
  } finally { server.child.kill(); }
});

test('A8 transport: source drift and deletion stop the session for good; restore does not revive it', async () => {
  const path = join(repo, file);
  let server = startServer();
  try {
    assert.equal((await server.ready())?.status, 200);
    assert.equal((await server.get('/__trace/live-source-authority')).status, 200);
    writeFileSync(path, Buffer.concat([bankSource, Buffer.from('// drift\n')]));
    const drift = await server.get('/__trace/live-source-authority');
    assert.deepEqual([drift.status, JSON.parse(drift.body).reason], [409, 'SOURCE_CHANGED_AFTER_SNAPSHOT']);
    writeFileSync(path, bankSource);
    const restored = await server.get('/__trace/live-source-authority');
    assert.deepEqual([restored.status, JSON.parse(restored.body).reason], [409, 'SOURCE_CHANGED_AFTER_SNAPSHOT'], 'sticky stop (existing contract)');
    assert.equal((await server.get('/__trace/ui-bindings')).status, 409);
  } finally { server.child.kill(); }
  server = startServer();
  try {
    assert.equal((await server.ready())?.status, 200, 'a new session over restored, snapshot-equal bytes is valid again');
    unlinkSync(path);
    const deleted = await server.get('/__trace/live-source-authority');
    assert.deepEqual([deleted.status, JSON.parse(deleted.body).reason], [409, 'SOURCE_MISSING_AFTER_SNAPSHOT']);
    writeFileSync(path, bankSource);
    assert.equal((await server.get('/__trace/live-source-authority')).status, 409);
  } finally { server.child.kill(); }
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore, 'the customer repository is unchanged');
});
