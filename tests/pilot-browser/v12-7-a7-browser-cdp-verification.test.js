// V12.7-A7: static authority and privacy guards for the browser-native CDP verifier,
// plus freshness of its fixture set. The decision rules themselves are exercised by
// the host suite (TRACE_A7_TEST_FOCUS) and the real WebView2 suite (TRACE_A7_FOCUS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { a7FixtureSources, a7FixtureText, buildA7NetworkCausalityFixture } from '../../pilot/browser/tests/generate-a7-browser-cdp-verification.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const engine = read('pilot/browser/src/TraceBrowser/Trace/BrowserCdpVerification.cs');
const controller = read('pilot/browser/src/TraceBrowser/Trace/NextInteractionController.cs');
const registry = read('pilot/browser/src/TraceBrowser/Trace/event-registry.js');
const report = read('pilot/browser/src/TraceBrowser/Trace/InteractionReport.cs');

// Only these CDP methods may be called by A7: observation and domain lifecycle.
const allowedMethods = ['Debugger.enable', 'Network.enable', 'Network.disable', 'Runtime.enable', 'Runtime.disable',
  'Runtime.setMaxCallStackSizeToCapture', 'Runtime.getHeapUsage', 'Page.getFrameTree'];

test('A7 calls only observational CDP methods and never mutates or intercepts a request', () => {
  const called = [...engine.matchAll(/CallDevToolsProtocolMethodAsync\("([A-Za-z.]+)"/gu)].map(match => match[1]);
  assert.ok(called.length > 0);
  assert.deepEqual([...new Set(called)].filter(method => !allowedMethods.includes(method)), []);
  for (const forbidden of ['Fetch.', 'setExtraHTTPHeaders', 'setCacheDisabled', 'setBypassServiceWorker', 'setRequestInterception',
    'getResponseBody', 'getRequestPostData', 'setUserAgentOverride', 'emulateNetworkConditions', 'setBlockedURLs', 'setCookie',
    'Runtime.evaluate', 'callFunctionOn', 'addScriptToEvaluateOnNewDocument', 'AddScriptToExecuteOnDocumentCreated', 'ExecuteScript'])
    assert.ok(!engine.includes(forbidden), `A7 engine must not use ${forbidden}`);
  // Post data is never copied into the event and DevTools buffers no bodies.
  assert.match(engine, /\\"maxPostDataSize\\":0/u);
  assert.match(engine, /\\"maxTotalBufferSize\\":0/u);
});

test('A7 browser authority enters only through host CDP receivers', () => {
  const receivers = [...engine.matchAll(/GetDevToolsProtocolEventReceiver\("([A-Za-z.]+)"\)/gu)].map(match => match[1]).sort();
  assert.deepEqual(receivers, ['Debugger.scriptParsed', 'Network.requestWillBeSent']);
  for (const pageChannel of ['WebMessage', 'postMessage', '__traceRuntimeEvidence', 'TRACET6', 'TRACET7', 'console'])
    assert.ok(!engine.includes(pageChannel), `A7 engine must not read ${pageChannel}`);
  // The page-side registry has no A7 channel at all: nothing the page runs can author A7 evidence.
  assert.ok(!/TRACET7|a7Verify|BrowserCdp/u.test(registry));
  // The controller only routes existing A1-A6 prefixes; A7 is fed by the verifier's own receivers.
  assert.ok(!/TRACET7/u.test(controller));
});

test('A7 never stores or exports raw request data', () => {
  assert.ok(!/ParameterObjectAsJson\s*\)\s*;?\s*\/\/?.*log/iu.test(engine));
  assert.ok(!/GetRawText\(\)/u.test(engine), 'no raw CDP JSON may be retained');
  assert.ok(!/Console|Debug\.Write|Trace\.Write|File\.|log\./u.test(engine), 'the engine performs no logging or file output');
  // The event record holds digests and script ids only: no URL/header/body fields.
  const record = engine.match(/internal sealed record BrowserRequestEvent\(([\s\S]*?)\)\s*\{/u)[1];
  for (const field of ['Url', 'Header', 'Body', 'Cookie', 'Referrer', 'Query', 'PostData', 'DocumentUrl'])
    assert.ok(!record.includes(field), `BrowserRequestEvent must not carry ${field}`);
  assert.match(engine, /Digest\("a7r\\0"/u);
  assert.match(engine, /RequestIdentity\(string requestId\) => Digest\("a7q\\0", requestId\)\[\.\.32\]/u);
});

test('A7 keeps A6 causality primary and reports claim scope and the A8 boundary', () => {
  // A7 runs after A6 has decided and only reads its evidence.
  const a6 = controller.indexOf('networkCausality = networkStream.Evaluate(');
  const a7 = controller.indexOf('browserCdp = verifier.Evaluate(browserWindow, networkCausality');
  assert.ok(a6 > 0 && a7 > a6);
  assert.ok(!/networkCausality\s*=\s*[^;]*browserCdp/u.test(controller), 'A7 must not rewrite the A6 result');
  assert.match(engine, /operation\.Status != NetworkStatus\.Confirmed[\s\S]{0,260}BrowserCdpStatus\.A6ClaimRequired/u);
  for (const scope of ['A6_CAUSALITY_NOT_REPLACED', 'WIRE_TRANSFER_NOT_CLAIMED', 'SERVER_RECEIPT_NOT_CLAIMED', 'RESPONSE_NOT_CLAIMED',
    'BROWSER SOURCE AUTHORITY (A7): UNVERIFIED'])
    assert.ok(report.includes(scope), scope);
  assert.match(engine, /SourceAuthority = NetworkStatus\.SourceAuthority/u);
});

test('A7 bounds are explicit and every overflow is fail-closed', () => {
  assert.match(engine, /MaxRequestEvents = 2048/u);
  assert.match(engine, /StackCapture = 64/u);
  assert.match(engine, /MaxScripts = 200000/u);
  assert.match(engine, /window\.Overflow \? BrowserCdpStatus\.Limit/u);
  assert.match(engine, /BROWSER_CDP_SCRIPT_LIMIT/u);
});

test('A7 committed fixture set is current and independent of checkout line endings', () => {
  const committed = read('pilot/browser/tests/fixtures/v127-a7/a7-network-causality.json').replace(/\r\n?/gu, '\n');
  const lf = a7FixtureSources(file => a7FixtureText(file).replace(/\r\n?/gu, '\n'));
  const crlf = a7FixtureSources(file => a7FixtureText(file).replace(/\r\n?/gu, '\n').replace(/\n/gu, '\r\n'));
  assert.equal(buildA7NetworkCausalityFixture(lf), committed, 'A7_FIXTURE_SET_STALE');
  assert.equal(buildA7NetworkCausalityFixture(crlf), committed, 'CRLF materialization changed the analyzed identity');
  const set = JSON.parse(committed).set;
  for (const [path, bytes] of lf) {
    assert.equal(set.files.find(item => item.file === path).servedSha256, sha(bytes));
    assert.ok(!bytes.includes(0x0d), `${path} is served with LF only`);
  }
  // The fixture's ground-truth markers name only SUPPORTED direct-fetch callsites.
  const lines = a7FixtureText('Web/wwwroot/js/a7.js').replace(/\r\n?/gu, '\n').split('\n');
  for (const marker of ['get', 'post', 'pair', 'same', 'shared', 'background', 'other', 'redirect', 'cached', 'sw', 'stop', 'drop', 'created', 'deep', 'privacy']) {
    const line = lines.findIndex(text => text.includes('// @A7:' + marker)) + 1;
    assert.ok(set.callsites.some(site => site.breakAt.line === line && site.support === 'SUPPORTED'), marker);
  }
  for (const marker of ['dynamic', 'method']) {
    const line = lines.findIndex(text => text.includes('// @A7:' + marker)) + 1;
    assert.ok(set.callsites.filter(site => site.breakAt.line === line).every(site => site.support !== 'SUPPORTED'), marker);
  }
});
