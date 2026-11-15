// V12.7-A8: static authority, lifecycle and privacy guards for the live source authority
// engine, plus freshness of its fixture sets. The decision rules are exercised by the
// host suite (TRACE_A8_TEST_FOCUS) and the real WebView2 suite (TRACE_A8_FOCUS); the
// served-source set by the multi-repo-workspace and pilot-package A8 tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { A8_OUTPUTS, a8FixtureBodies, a8FixtureSources, a8FixtureText } from '../../pilot/browser/tests/generate-a8-live-source-authority.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const engine = read('pilot/browser/src/TraceBrowser/Trace/LiveSourceAuthority.cs');
const controller = read('pilot/browser/src/TraceBrowser/Trace/NextInteractionController.cs');
const report = read('pilot/browser/src/TraceBrowser/Trace/InteractionReport.cs');
const registry = read('pilot/browser/src/TraceBrowser/Trace/event-registry.js');
const server = read('pilot/runtime/pilot-server.mjs');
const builder = read('packages/multi-repo-workspace/src/live-source-authority.js');

test('A8 calls only read-only CDP methods and never interferes with the Debugger domain', () => {
  const called = [...engine.matchAll(/CallDevToolsProtocolMethodAsync\("([A-Za-z.]+)"/gu)].map(match => match[1]);
  assert.deepEqual([...new Set(called)].sort(), ['Debugger.enable', 'Debugger.getScriptSource', 'Page.getFrameTree']);
  for (const forbidden of ['Debugger.disable', 'setBreakpoint', 'removeBreakpoint', 'setScriptSource', 'Debugger.pause', 'Debugger.resume', 'setPauseOnExceptions',
    '"Runtime.', '"Network.', '"Fetch.', '"Page.enable', '"DOM.', 'ExecuteScript', 'AddScriptToExecuteOnDocumentCreated', 'callFunctionOn',
    'CallDevToolsProtocolMethodForSession'])
    assert.ok(!engine.includes(forbidden), `A8 engine must not use ${forbidden}`);
});

test('A8 live authority enters only through the host scriptParsed receiver and host reads', () => {
  const receivers = [...engine.matchAll(/GetDevToolsProtocolEventReceiver\("([A-Za-z.]+)"\)/gu)].map(match => match[1]);
  assert.deepEqual(receivers, ['Debugger.scriptParsed']);
  for (const pageChannel of ['WebMessage', 'postMessage', '__traceRuntimeEvidence', 'TRACET', 'console', 'dataset'])
    assert.ok(!engine.includes(pageChannel), `A8 engine must not read ${pageChannel}`);
  // The page-side registry has no A8 channel: nothing the page runs can author A8 evidence.
  assert.ok(!/TRACET8|a8Site|LiveSource/u.test(registry));
  assert.ok(!/TRACET8/u.test(controller));
});

test('A8 never stores, logs or exports source text, URLs or raw script ids', () => {
  assert.ok(!/Console|Debug\.Write|Trace\.Write|File\.|log\./u.test(engine), 'no logging or file output');
  assert.ok(!/GetRawText\(\)/u.test(engine.slice(engine.indexOf('class LiveSourceVerifier'))), 'no raw CDP JSON retained by the verifier');
  // scriptSource is touched only by the hashing reader, into pooled buffers that are cleared.
  assert.equal([...engine.matchAll(/scriptSource/gu)].length, 2);
  assert.match(engine, /ArrayPool<byte>\.Shared\.Return\(json, clearArray: true\)/u);
  assert.match(engine, /ArrayPool<byte>\.Shared\.Return\(value, clearArray: true\)/u);
  const script = engine.match(/internal sealed class LiveScript\s*\{([\s\S]*?)\n\}/u)[1];
  for (const field of ['Url', 'Source', 'Text', 'Path ', 'Query']) assert.ok(!script.includes(' ' + field), `LiveScript must not carry ${field}`);
  const claim = engine.match(/internal sealed record LiveSourceClaim\(([\s\S]*?)\);/u)[1];
  const evidence = engine.match(/internal sealed record LiveSourceAuthorityEvidence\(([\s\S]*?)\)\s*\{/u)[1];
  for (const field of ['Url', 'Source ', 'Text', 'ScriptId', 'Query']) {
    assert.ok(!claim.includes(field), `LiveSourceClaim must not carry ${field}`);
    assert.ok(!evidence.includes(field), `LiveSourceAuthorityEvidence must not carry ${field}`);
  }
  assert.match(engine, /ScriptIdentity\(LiveGeneration generation, string scriptId\) =>\s*Digest\("a8s\\0"/u);
});

test('A8 is evaluated after A5/A6/A7 and never rewrites a predecessor result', () => {
  const a7 = controller.indexOf('browserCdp = verifier.Evaluate(browserWindow, networkCausality');
  const a8 = controller.indexOf('liveSource = await live.EvaluateAsync(liveWindow, authority.ArmId, networkCausality');
  assert.ok(a7 > 0 && a8 > a7);
  for (const predecessor of ['networkCausality', 'browserCdp', 'dynamicDom', 'execution', 'templateOrigin', 'dynamicAttribute'])
    assert.ok(!new RegExp(`\\b${predecessor}\\s*=\\s*[^;=]*liveSource`, 'u').test(controller), `A8 must not rewrite ${predecessor}`);
  assert.ok(!/Status\s*=\s*NetworkStatus\.Confirmed|DynamicDomStatus\.Confirmed\s*;/u.test(engine), 'A8 never produces a predecessor status');
  // An A8 failure is isolated: it becomes a fail-closed A8 result and never withholds Completed.
  const block = controller.slice(controller.indexOf('if (LiveSource is { } live)'), controller.indexOf('Completed?.Invoke(outcome with'));
  assert.match(block, /try\s*\{[\s\S]*EvaluateAsync[\s\S]*\}\s*catch \(Exception error\) when \([\s\S]*?\)\s*\{\s*liveSource = LiveSourceAuthorityEvidence\.Unavailable\(LiveSourceStatus\.Unavailable\);/u);
  for (const row of ['NETWORK SOURCE AUTHORITY (A6): UNVERIFIED / " + NetworkStatus.SourceAuthority', 'BROWSER SOURCE AUTHORITY (A7): UNVERIFIED',
    'LIVE SOURCE AUTHORITY (A8): ', 'DEPLOYMENT_PIPELINE_NOT_CLAIMED', 'SOURCE_MAP_NOT_AUTHORITY', 'PREDECESSOR_STATUS_NOT_CHANGED',
    'TEMPLATE LIVE SOURCE AUTHORITY (A8): UNVERIFIED', 'LISTENER LIVE SOURCE AUTHORITY (A8): UNVERIFIED'])
    assert.ok(report.includes(row), row);
});

test('A8 bounds are explicit and every overflow is fail-closed', () => {
  assert.match(engine, /MaxScriptsPerDocument = 20000/u);
  assert.match(engine, /MaxScripts = 200000/u);
  assert.match(engine, /MaxReadsPerInteraction = 64/u);
  assert.match(engine, /MaxSourceBytes = 8 \* 1024 \* 1024/u);
  assert.match(engine, /MaxClaims = 4096/u);
  assert.match(engine, /generation\.Overflow = true/u);
  assert.match(engine, /LIVE_SOURCE_SCRIPT_LIMIT/u);
  assert.match(builder, /files: 20000, fileBytes: 8 \* 1024 \* 1024, setBytes: 16 \* 1024 \* 1024/u);
});

test('A8 server set comes from the pinned manifest and is served only after re-proving it', () => {
  assert.match(server, /liveSource = buildLocalLiveSourceAuthority\(config, snapshot\)/u);
  const endpoint = server.slice(server.indexOf('if (request.url === LIVE_SOURCE_AUTHORITY_PATH)'));
  assert.ok(endpoint.indexOf('assertLocalWorktreeSnapshot(config, snapshot)') >= 0 &&
    endpoint.indexOf('assertLocalWorktreeSnapshot(config, snapshot)') < endpoint.indexOf('liveSourceAuthorityResponse(liveSource)'));
  assert.ok(!/networkCausalityIndex|dynamicDomOriginIndex|workspace\.authority/u.test(builder), 'no projection is an input of the authority set');
  assert.ok(!/replace\(\/\\r/u.test(builder), 'no line-ending normalization of customer bytes');
});

test('A8 committed fixture sets are current and independent of checkout line endings', () => {
  const committed = Object.fromEntries(Object.entries(A8_OUTPUTS).map(([key, file]) =>
    [key, read('pilot/browser/tests/fixtures/v127-a8/' + file).replace(/\r\n?/gu, '\n').trimEnd()]));
  const crlf = a8FixtureSources((directory, file) => a8FixtureText(directory, file).replace(/\r\n?/gu, '\n').replace(/\n/gu, '\r\n'));
  for (const bodies of [a8FixtureBodies(), a8FixtureBodies(crlf)])
    for (const key of Object.keys(A8_OUTPUTS)) assert.equal(bodies[key], committed[key], `A8_FIXTURE_SET_STALE ${key}`);
  const live = JSON.parse(committed.live).set;
  const sources = a8FixtureSources();
  for (const record of live.files) assert.equal(record.contentSha256, sha(sources.get(record.repoId).get(record.file)), record.file);
  // Ground-truth markers name only SUPPORTED A6 callsites (the claims the WebView2 suite clicks).
  const a6 = JSON.parse(committed.network).set;
  const lines = file => a8FixtureText('src', file).replace(/\r\n?/gu, '\n').split('\n');
  for (const [file, marker] of [['Web/wwwroot/js/a8-bank.js', 'get'], ['Web/wwwroot/js/a8-bank.js', 'post'], ['Web/wwwroot/js/a8-crlf.js', 'crlf'],
    ['Web/wwwroot/js/a8-staged.js', 'staged'], ['Web/wwwroot/js/a8-untracked.js', 'untracked']]) {
    const line = lines(file).findIndex(text => text.includes('// @A8:' + marker)) + 1;
    assert.ok(a6.callsites.some(site => site.file === file && site.breakAt.line === line && site.support === 'SUPPORTED'), marker);
  }
  const a5 = JSON.parse(committed.dynamic).set;
  const bankIndex = a5.files.findIndex(item => item[1] === 'Web/wwwroot/js/a8-bank.js');
  assert.deepEqual(a5.callsites.filter(item => item[1] === bankIndex && item[4] === 'SUPPORTED').map(item => item[2]).sort(), ['APPEND_CHILD', 'CREATE_ELEMENT']);
});
