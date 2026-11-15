// BANK HOTFIX 010: reuse of an unchanged previous pilot analysis.
// Authority is the LOCAL_WORKTREE_SNAPSHOT (content SHA-256 + Git HEAD/status/index)
// plus configuration and TRACE analysis identity. LastWriteTime is a hint only.
// Synthetic repositories only (JavaScript, so no Roslyn is needed here; the
// ASP.NET end-to-end suite measures the C# phases).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const cli = join(productRoot, 'pilot/runtime/pilot-cli.mjs');
const temporary = mkdtempSync(join(tmpdir(), 'trace-hotfix010-cache-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let counter = 0;

function repository(files) {
  const repo = join(temporary, `repo-${counter++}`);
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  return { repo, git, put: (file, text) => writeFileSync(join(repo, file), text), head: () => git('rev-parse', 'HEAD') };
}

const BASE = {
  'Web/Views/Home/Index.cshtml': '<button id="btnHistory" type="button">h</button>\n',
  'Web/wwwroot/js/account.js': "$(function () { $('#btnHistory').on('click', loadHistory); });\nfunction loadHistory() { $.ajax({ url: '/api/history', type: 'GET' }); }\n",
  'Web/wwwroot/js/other.js': 'function other() { return 1; }\n'
};

function run(fixture, { cache, languages = ['javascript'], role = 'frontend', env = {}, expectedCommit = fixture.head() } = {}) {
  const workspace = join(temporary, `workspace-${counter++}`);
  mkdirSync(workspace);
  const config = { version: 1, repositories: [{ repoId: 'bank', role, root: fixture.repo, expectedCommit, languages }], contracts: [] };
  writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify(config));
  const started = Date.now();
  let output = '';
  let status = 0;
  try {
    output = execFileSync(process.execPath, [cli, '--config', join(workspace, 'trace-pilot.workspace.json'), '--output', join(workspace, 'pilot-evidence.json')],
      { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE_DIR: cache, ...env } });
  } catch (error) { output = `${error.stdout || ''}${error.stderr || ''}`; status = error.status; }
  const evidencePath = join(workspace, 'pilot-evidence.json');
  const diagnosticsPath = join(workspace, 'pilot-analysis-cache-diagnostics.json');
  return { workspace, output, status, elapsedMs: Date.now() - started,
    evidenceSha256: existsSync(evidencePath) ? sha(readFileSync(evidencePath)) : null,
    diagnostics: existsSync(diagnosticsPath) ? JSON.parse(readFileSync(diagnosticsPath, 'utf8')) : null };
}

// A hit lists the skipped phases, but no analysis pass ever runs.
const hit = result => /ANALYSIS_CACHE_HIT/u.test(result.output) && !/\(tur [12]\/2\)/u.test(result.output);
const missReason = result => /ANALYSIS_CACHE_MISS\s+reason: ([A-Z_]+)/u.exec(result.output)?.[1] || null;
const newCache = () => join(temporary, `cache-${counter++}`);

test('HOTFIX010 cache 1-3: first run analyses and stores; identical second run reuses without semantic re-analysis', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  const first = run(fixture, { cache });
  assert.equal(first.status, 0, first.output);
  assert.equal(missReason(first), 'NO_PREVIOUS_ANALYSIS');
  assert.match(first.output, /\[5\.5\] Frontend kanit kesfi/u);
  assert.match(first.output, /ANALYSIS_CACHE_STORED/u);
  const second = run(fixture, { cache });
  assert.equal(second.status, 0, second.output);
  assert.ok(hit(second), second.output);
  for (const phase of ['[5.2]', '[5.3]', '[5.4]', '[5.5]', '[5.6]']) assert.match(second.output, new RegExp(`- \\${phase.slice(0, -1)}\\]`, 'u'), `${phase} listed as skipped`);
  assert.doesNotMatch(second.output, /tur 1\/2/u, 'no analysis pass ran');
  assert.equal(second.evidenceSha256, first.evidenceSha256, 'reused evidence is byte-identical');
  assert.equal(second.diagnostics.cacheHit, true);
  assert.equal(second.diagnostics.metadataIsAuthority, false);
  assert.deepEqual(second.diagnostics.skippedPhases, ['CSHARP_ANALYSIS', 'CSHARP_VERIFICATION', 'CSHARP_HTTP_EVIDENCE', 'FRONTEND_EVIDENCE', 'EVIDENCE_GRAPH']);
  assert.equal(second.diagnostics.previousSnapshotSha256, second.diagnostics.currentSnapshotSha256);
  assert.match(second.output, /FRONTEND TRACE COVERAGE \(onceki analizden\)/u);
});

test('HOTFIX010 cache 4-5: changed bytes miss, even when LastWriteTime and size are restored', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  run(fixture, { cache });
  const file = join(fixture.repo, 'Web/wwwroot/js/other.js');
  const before = statSync(file);
  writeFileSync(file, 'function other() { return 2; }\n'); // same length
  utimesSync(file, before.atime, before.mtime);
  assert.equal(statSync(file).size, before.size);
  assert.equal(Math.floor(statSync(file).mtimeMs / 1000), Math.floor(before.mtimeMs / 1000), 'same LastWriteTime as Windows shows it');
  const result = run(fixture, { cache });
  assert.match(result.output, /Kaynak metadata \(yalniz ipucu\): degismedi/u, 'the hint says unchanged ...');
  assert.equal(missReason(result), 'SOURCE_CHANGED', '... but content authority refuses reuse');
  assert.equal(result.diagnostics.cacheHit, false);
});

test('HOTFIX010 cache 6: LastWriteTime changed but bytes identical still reuses', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  const first = run(fixture, { cache });
  const file = join(fixture.repo, 'Web/wwwroot/js/other.js');
  const later = new Date(Date.now() + 3600 * 1000);
  utimesSync(file, later, later);
  const result = run(fixture, { cache });
  assert.match(result.output, /Kaynak metadata \(yalniz ipucu\): degisti/u);
  assert.ok(hit(result), result.output);
  assert.equal(result.evidenceSha256, first.evidenceSha256);
});

test('HOTFIX010 cache 7-8: dirty tracked change, untracked eligible change and new untracked source all miss', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  run(fixture, { cache });
  fixture.put('Web/wwwroot/js/other.js', 'function other() { return 3; }\n');
  assert.equal(missReason(run(fixture, { cache })), 'SOURCE_CHANGED', 'clean -> dirty tracked');
  assert.ok(hit(run(fixture, { cache })), 'the dirty state itself is reusable');
  fixture.put('Web/wwwroot/js/other.js', 'function other() { return 4; }\n');
  assert.equal(missReason(run(fixture, { cache })), 'SOURCE_CHANGED', 'dirty tracked changed again');
  fixture.put('Web/wwwroot/js/local.js', 'function local() { return 1; }\n');
  assert.equal(missReason(run(fixture, { cache })), 'SOURCE_SET_CHANGED', 'new untracked eligible source');
  fixture.put('Web/wwwroot/js/local.js', 'function local() { return 2; }\n');
  assert.equal(missReason(run(fixture, { cache })), 'SOURCE_CHANGED', 'untracked eligible source changed');
  fixture.git('add', 'Web/wwwroot/js/local.js');
  assert.equal(missReason(run(fixture, { cache })), 'WORKTREE_CHANGED', 'staged without byte change');
});

test('HOTFIX010 cache: HEAD change and configuration change miss with their exact reasons', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  run(fixture, { cache });
  fixture.git('commit', '-q', '--allow-empty', '-m', 'next');
  assert.equal(missReason(run(fixture, { cache })), 'HEAD_CHANGED');
  assert.equal(missReason(run(fixture, { cache, role: 'client' })), 'CONFIG_CHANGED');
  assert.equal(missReason(run(fixture, { cache, role: 'client', languages: ['javascript', 'typescript'] })), 'ANALYZER_VERSION_CHANGED', 'another analyzer set');
});

test('HOTFIX010 cache 9-10: TRACE implementation / analyzer / schema identity changes miss', async () => {
  const { computeAnalysisIdentity } = await import('../../pilot/runtime/analysis-cache.mjs');
  const fixture = repository(BASE);
  const cache = newCache();
  run(fixture, { cache });
  // A copied TRACE runtime with one changed evidence-producing byte is another implementation.
  const copy = join(temporary, `trace-copy-${counter++}`);
  for (const path of ['packages', 'pilot/runtime', 'node_modules']) cpSync(join(productRoot, path), join(copy, path), { recursive: true, dereference: true });
  const target = join(copy, 'packages/frontend-instrumenter/src/server-rendered.js');
  writeFileSync(target, `${readFileSync(target, 'utf8')}\n// changed analyzer\n`);
  const workspace = join(temporary, `workspace-${counter++}`);
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'c.json'), JSON.stringify({ version: 1, repositories: [{ repoId: 'bank', role: 'frontend', root: fixture.repo, expectedCommit: fixture.head(), languages: ['javascript'] }], contracts: [] }));
  const output = execFileSync(process.execPath, [join(copy, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'c.json'), '--output', join(workspace, 'e.json')],
    { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE_DIR: cache } });
  assert.equal(missReason({ output }), 'TRACE_VERSION_CHANGED');
  // Analyzer and schema identity are separate, explicit fields of the key.
  const base = computeAnalysisIdentity({ adapters: [{ descriptor: { adapterId: 'a', adapterVersion: '1' } }] });
  const analyzer = computeAnalysisIdentity({ adapters: [{ descriptor: { adapterId: 'a', adapterVersion: '2' } }] });
  assert.notEqual(base.analysisIdentitySha256, analyzer.analysisIdentitySha256);
  assert.ok(base.identity.schemas.evidence && base.identity.schemas.snapshot && base.identity.cacheSchema);
});

function cacheEntry(cache) {
  const workspaceKey = readdirSync(cache).find(name => /^[a-f0-9]{64}$/u.test(name));
  const entry = readdirSync(join(cache, workspaceKey)).find(name => /^[a-f0-9]{64}$/u.test(name));
  return join(cache, workspaceKey, entry);
}

test('HOTFIX010 cache 11-12: corrupted evidence and tampered manifest are rejected and rebuilt', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  const first = run(fixture, { cache });
  const evidence = join(cacheEntry(cache), 'pilot-evidence.json');
  const bytes = readFileSync(evidence);
  bytes[Math.floor(bytes.length / 2)] ^= 0x01;
  writeFileSync(evidence, bytes);
  const corrupted = run(fixture, { cache });
  assert.equal(missReason(corrupted), 'CACHE_EVIDENCE_CORRUPTED');
  assert.equal(corrupted.evidenceSha256, first.evidenceSha256, 'rebuilt evidence is the correct evidence');
  assert.ok(hit(run(fixture, { cache })), 'the rebuilt entry is reusable');

  const manifestPath = join(cacheEntry(cache), 'cache-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.evidence.sha256 = sha(randomBytes(8));
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const tampered = run(fixture, { cache });
  assert.equal(missReason(tampered), 'CACHE_TAMPERED');
  assert.equal(tampered.evidenceSha256, first.evidenceSha256);

  // A consistently re-hashed manifest pointing at another snapshot is still refused.
  const entry = cacheEntry(cache);
  const forged = JSON.parse(readFileSync(join(entry, 'cache-manifest.json'), 'utf8'));
  const snapshot = JSON.parse(readFileSync(join(entry, 'local-worktree-snapshot.json'), 'utf8'));
  snapshot.repositories[0].files[0].contentSha256 = sha('forged');
  writeFileSync(join(entry, 'local-worktree-snapshot.json'), JSON.stringify(snapshot));
  const forgedRun = run(fixture, { cache });
  assert.equal(missReason(forgedRun), 'CACHE_TAMPERED');
  assert.ok(forged.manifestSha256);
});

test('HOTFIX010 cache 13: source change after reuse is still stopped by the server (409 SOURCE_CHANGED_AFTER_SNAPSHOT)', async () => {
  const fixture = repository(BASE);
  const cache = newCache();
  run(fixture, { cache });
  const reused = run(fixture, { cache });
  assert.ok(hit(reused));
  const token = randomBytes(32).toString('hex');
  const port = 18100 + Math.floor(Math.random() * 800);
  const server = spawn(process.execPath, [join(productRoot, 'pilot/runtime/pilot-server.mjs')], { cwd: reused.workspace, windowsHide: true,
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(reused.workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) }, stdio: 'pipe' });
  const get = path => new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: { 'X-Trace-Token': token } }, response => {
      let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolveResponse({ status: response.statusCode, body }));
    });
    request.on('error', reject);
  });
  try {
    let ready = null;
    for (let attempt = 0; attempt < 100 && ready?.status !== 200; attempt++) {
      await new Promise(resolveWait => setTimeout(resolveWait, 150));
      ready = await get('/__trace/ready').catch(() => null);
    }
    assert.equal(ready?.status, 200);
    const bindings = await get('/__trace/ui-bindings');
    assert.equal(bindings.status, 200);
    const { traceId } = JSON.parse(bindings.body).bindings[0];
    assert.equal((await get(`/__trace/pilot-interaction?traceId=${traceId}`)).status, 200);
    fixture.put('Web/wwwroot/js/account.js', `${BASE['Web/wwwroot/js/account.js']}// drift\n`);
    const stopped = await get(`/__trace/pilot-interaction?traceId=${traceId}`);
    assert.equal(stopped.status, 409);
    assert.equal(JSON.parse(stopped.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
    const locators = await get('/__trace/ui-bindings');
    assert.equal(locators.status, 409, 'no stale locator list after drift');
  } finally {
    server.kill();
  }
});

test('HOTFIX010 cache: stored entries live outside the customer repository and carry no source or names', () => {
  const fixture = repository(BASE);
  const cache = newCache();
  const first = run(fixture, { cache });
  const entry = cacheEntry(cache);
  assert.ok(!entry.startsWith(fixture.repo));
  const manifest = readFileSync(join(entry, 'cache-manifest.json'), 'utf8');
  const diagnostics = JSON.stringify(first.diagnostics);
  for (const text of [manifest, diagnostics]) {
    for (const secret of ['loadHistory', 'btnHistory', '$.ajax', fixture.repo.replace(/\\/gu, '\\\\')]) assert.equal(text.includes(secret), false, secret);
  }
  assert.equal(fixture.git('status', '--porcelain=v1', '--untracked-files=all'), '', 'customer repository untouched');
});
