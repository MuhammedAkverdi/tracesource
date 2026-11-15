// BANK V12.6: the static structural locator set travels
//   Razor analysis -> pilot evidence -> server index -> /__trace/ui-bindings
// byte-exactly, with a SHA-256 receipt at every stage, and startup diagnostics
// report meaningful counts. Synthetic JavaScript/Razor repository only (no Roslyn).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { buildStaticLocatorIndex, runtimeLocatorStatus, uiBindingsResponse, EMPTY_STATIC_INDEX } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { FILES, INPUT_VALUE, VISIBLE_TEXT } from '../multi-repo-workspace/fixtures/v12-6-razor/fixture.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const temporary = mkdtempSync(join(tmpdir(), 'trace-v12-6-transport-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function fixtureRepository() {
  const repo = join(temporary, 'bank-web');
  mkdirSync(repo, { recursive: true });
  // Read-only inspection must not refresh the index itself (TRACE uses the same setting).
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  for (const [file, text] of Object.entries(FILES)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  return { repo, git };
}

// Byte/index/ref state of the customer repository.
function repositoryState(repo, git) {
  return { head: git('rev-parse', 'HEAD'), refs: git('for-each-ref', '--format=%(refname) %(objectname)'),
    status: git('status', '--porcelain=v1', '--untracked-files=all'), index: sha(readFileSync(join(repo, '.git', 'index'))),
    files: Object.keys(FILES).map(file => sha(readFileSync(join(repo, file)))).join(',') };
}

const fixture = fixtureRepository();
const before = repositoryState(fixture.repo, fixture.git);
const workspace = join(temporary, 'workspace');
mkdirSync(workspace);
writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [],
  repositories: [{ repoId: 'bank', role: 'frontend', root: fixture.repo, expectedCommit: fixture.git('rev-parse', 'HEAD'), languages: ['javascript'] }] }));
const cliOutput = execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
  '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
const evidence = JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8'));
const staticSet = evidence.workspace.staticInteractionLocators;

test('V12.6 5: the analysis stage writes a non-empty static locator set into the pilot evidence', () => {
  assert.match(cliOutput, /STATIC_INTERACTION_LOCATORS: 12 \| reddedilen: 10/u);
  assert.equal(staticSet.schemaVersion, 'trace.pilot.static-locator-set/1');
  assert.equal(staticSet.locators.length, 12);
  assert.equal(Object.values(staticSet.rejected).reduce((a, b) => a + b, 0), 10);
  for (const record of staticSet.locators) {
    assert.equal(record.sourceAnchor.authorityKind, 'LOCAL_WORKTREE_SNAPSHOT');
    assert.equal(record.sourceAnchor.snapshotSha256, evidence.workspace.authority.snapshotSha256);
  }
});

function startServer() {
  const token = randomBytes(32).toString('hex');
  const port = 19100 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, [join(productRoot, 'pilot/runtime/pilot-server.mjs')], { cwd: workspace, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) } });
  const get = path => new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: { 'X-Trace-Token': token } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
  });
  return { child, token, port, get };
}

test('V12.6 7-8: server index, startup diagnostics and /__trace/ui-bindings carry the exact same set', async () => {
  const server = startServer();
  try {
    let ready = null;
    for (let attempt = 0; attempt < 100 && ready?.status !== 200; attempt++) {
      await new Promise(resolveWait => setTimeout(resolveWait, 150));
      ready = await server.get('/__trace/ready').catch(() => null);
    }
    assert.equal(ready?.status, 200);

    // Expected browser-facing set, derived independently from the evidence records.
    const expected = staticSet.locators.map(record => ({ locator: record.locator, locatorId: record.locatorId }));
    const status = JSON.parse(readFileSync(join(workspace, 'pilot-server-startup-status.json'), 'utf8'));
    const locators = status.runtimeLocators;
    assert.equal(locators.count, 12, 'runtimeLocators.count > 0 for the supported fixture');
    assert.equal(locators.rejected, 10, 'runtimeLocators.rejected is the exact analysis rejection total');
    assert.equal(locators.httpProven, 0);
    assert.equal(locators.static.state, 'READY');
    assert.equal(locators.static.razor, 11);
    assert.equal(locators.static.html, 1);
    assert.equal(locators.static.inlineOnclick, 1);
    assert.equal(locators.static.jqueryDirect, 1);
    assert.equal(locators.static.jqueryDelegated, 1);
    assert.equal(locators.static.link, 3);
    assert.equal(locators.static.mvc, 1, 'locator elements carrying asp-* tag helpers (a#historyLink; the <form asp-action> is not a locator)');

    const response = await server.get('/__trace/ui-bindings');
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    // A single arm request transports the exact existing sets. Every subsequent
    // arm still re-proves source/package authority, including after drift.
    const arm = await server.get('/__trace/arm-inputs');
    assert.equal(arm.status, 200);
    const inputs = JSON.parse(arm.body);
    assert.equal(inputs.schemaVersion, 'trace.pilot.arm-inputs/1');
    assert.deepEqual(inputs.bindings, body);
    for (const [field, path] of [['templates','/__trace/template-origins'], ['attributes','/__trace/attribute-origins']]) {
      const legacy = await server.get(path);
      assert.equal(legacy.status, 200);
      assert.deepEqual(inputs[field], JSON.parse(legacy.body));
    }
    const rawArray = response.body.slice(response.body.indexOf('"staticLocators":') + '"staticLocators":'.length, -1);
    assert.equal(sha(rawArray), body.staticLocatorSetSha256, 'receipt: hash of the exact bytes served');
    assert.equal(body.staticLocatorSetSha256, locators.static.setSha256, 'receipt: served set == indexed set at startup');
    assert.deepEqual(body.staticLocators, expected, 'served set == analysis set (browser projection)');
    assert.equal(rawArray, JSON.stringify(expected), 'byte-exact canonical serialization');
    assert.deepEqual(body.bindings, [], 'no HTTP-proven runtime locator was invented');

    // Startup diagnostics (launcher waiter) record counts only.
    const waiter = execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/wait-server-ready.mjs'), '--workspace', workspace,
      '--pid', String(server.child.pid), '--port', String(server.port)], { encoding: 'utf8', windowsHide: true, stdio: 'pipe',
      env: { ...process.env, TRACE_ACCESS_TOKEN: server.token } });
    assert.match(waiter, /runtimeLocators\.count=12 runtimeLocators\.rejected=10/u);
    const diagnostics = readFileSync(join(workspace, 'pilot-server-startup-diagnostics.json'), 'utf8');
    assert.equal(JSON.parse(diagnostics).runtimeLocators.static.setSha256, body.staticLocatorSetSha256);

    // 16: privacy of everything that left the server or was written as diagnostics.
    for (const text of [response.body, diagnostics, waiter, JSON.stringify(status)]) {
      for (const secret of [...VISIBLE_TEXT, INPUT_VALUE, 'Web/Views', '.cshtml', 'loadLimits', fixture.repo, server.token]) {
        assert.equal(text.includes(secret), false, secret);
      }
    }

    // A changed source after the snapshot stops the endpoint; no stale locator set.
    writeFileSync(join(fixture.repo, 'Web/wwwroot/help.html'), `${FILES['Web/wwwroot/help.html']}<!-- drift -->\n`);
    const stopped = await server.get('/__trace/arm-inputs');
    assert.equal(stopped.status, 409);
    assert.equal(JSON.parse(stopped.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
    writeFileSync(join(fixture.repo, 'Web/wwwroot/help.html'), FILES['Web/wwwroot/help.html']);
    assert.equal((await server.get('/__trace/arm-inputs')).status, 409, 'source restoration cannot clear the stop latch');
    assert.equal((await server.get('/__trace/ui-bindings')).status, 409, 'legacy endpoints retain the same stop latch');
  } finally {
    server.child.kill();
  }
});

test('V12.6 17: the customer repository bytes, index and refs are unchanged', () => {
  assert.deepEqual(repositoryState(fixture.repo, fixture.git), before);
});

test('V12.6 server index fails closed on forged, malformed or conflicting records', () => {
  const clone = () => JSON.parse(JSON.stringify(evidence));
  const accepted = buildStaticLocatorIndex(evidence);
  assert.equal(accepted.count, 12);
  assert.equal(accepted.rejected, 10);

  const forged = clone();
  forged.workspace.staticInteractionLocators.locators[0].sourceAnchor.sourceSha256 = sha('forged');
  const forgedIndex = buildStaticLocatorIndex(forged);
  assert.equal(forgedIndex.count, 11);
  assert.equal(forgedIndex.rejectedByReason.RUNTIME_LOCATOR_SOURCE_AUTHORITY_UNVERIFIED, 1);

  const other = clone();
  other.workspace.staticInteractionLocators.locators[1].sourceAnchor.snapshotSha256 = sha('other snapshot');
  assert.equal(buildStaticLocatorIndex(other).rejectedByReason.RUNTIME_LOCATOR_SOURCE_AUTHORITY_UNVERIFIED, 1);

  const text = clone();
  text.workspace.staticInteractionLocators.locators[2].locator.attributes.text = VISIBLE_TEXT[0];
  assert.equal(buildStaticLocatorIndex(text).rejectedByReason.RUNTIME_LOCATOR_MALFORMED, 1);

  const weak = clone();
  const target = weak.workspace.staticInteractionLocators.locators.find(item => item.locator.ancestry === null && item.locator.onclickSha256 === null);
  target.locator.attributes = { type: 'button' };
  assert.equal(buildStaticLocatorIndex(weak).rejectedByReason.RUNTIME_LOCATOR_MALFORMED, 1, 'a non-discriminating locator is never served');

  const conflict = clone();
  const list = conflict.workspace.staticInteractionLocators.locators;
  list.push(JSON.parse(JSON.stringify(list[3])));
  const conflictIndex = buildStaticLocatorIndex(conflict);
  assert.equal(conflictIndex.count, 11);
  assert.equal(conflictIndex.rejectedByReason.RUNTIME_LOCATOR_IDENTITY_CONFLICT, 2);

  const malformed = clone();
  malformed.workspace.staticInteractionLocators.schemaVersion = 'x';
  assert.deepEqual([buildStaticLocatorIndex(malformed).state, buildStaticLocatorIndex(malformed).count], ['REJECTED', 0]);

  const absent = clone();
  delete absent.workspace.staticInteractionLocators;
  assert.equal(buildStaticLocatorIndex(absent), EMPTY_STATIC_INDEX, 'pre-V12.6 evidence: no static set, nothing guessed');
  const { body } = uiBindingsResponse({ bindings: [], rejected: 0 }, evidence.workspace.authority.snapshotSha256);
  assert.deepEqual(JSON.parse(body).staticLocators, []);

  const status = runtimeLocatorStatus({ bindings: ['{}'], rejected: 1 }, accepted);
  assert.deepEqual([status.count, status.rejected, status.httpProven, status.static.count], [13, 11, 1, 12]);
});
