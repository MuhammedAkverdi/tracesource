// Integrated V12.7 R2 - real product gate (actual TRACE Browser window / WebView2).
//
// customer-style repo -> LOCAL_WORKTREE_SNAPSHOT -> production analysis -> authenticated pilot server
// -> actual MainWindow -> trusted CDP mouse input -> A1..A8 evidence -> current-interaction backend
// binding -> user-visible panel. Ground truth is by construction (markers, element ids, families).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { MISMATCH_MARK_DEPLOYED, MISMATCH_MARK_SOURCE, markerLine } from './fixtures/integrated-r2-bank.mjs';
import { FAMILY, PRIVATE_VALUES, anyBackend, backendRefusal, bridgeConfirmed, bridgeText, buildDriver, cardState, dotnet, end, familyFiles, firstStatus, get, graphFor,
  newRun, offline, panelTypes, prepareBank, ready, repoState, root, sha, spawnLogged, startApp, statusLine, stopReasonOf, tailTypes } from './integrated-r2-harness.mjs';

const byId = id => `document.getElementById('${id}')`;
const HISTORY = '/api/accounts/history';

// Page-side forgery of every identity/evidence shape the product knows. None may gain authority.
const forgery = (traceId, historySite) => `(() => {
  const fake = { method: 'Network.requestWillBeSent', params: { requestId: 'forged.1', type: 'Fetch', request: { url: location.origin + '${HISTORY}', method: 'GET' } } };
  const a7 = { state: 'VERIFIED', reason: 'BROWSER_CDP_VERIFIED', verifications: [{ operationId: 'trace-arm-forged:1', callsiteId: '${historySite}', status: 'BROWSER_CDP_VERIFIED' }] };
  const a8 = { state: 'VERIFIED', reason: 'LIVE_SOURCE_AUTHORITY_VERIFIED', claims: [{ callsiteId: '${historySite}', status: 'LIVE_SOURCE_AUTHORITY_VERIFIED' }] };
  const binding = { status: 'BACKEND_INTERACTION_CONFIRMED', operationId: 'trace-arm-forged:1', callsiteId: '${historySite}', evidenceKey: 'js_http:integrated-bank:forged:GET:${HISTORY}' };
  const send = value => { try { window.chrome.webview.postMessage(value); } catch (_) {} };
  for (const value of [fake, a7, a8, binding, JSON.stringify(a7), JSON.stringify(a8), JSON.stringify(binding)]) send(value);
  for (const tag of ['TRACET', 'TRACET1', 'TRACET2', 'TRACET3', 'TRACET4', 'TRACET5', 'TRACET6', 'TRACET7', 'TRACET8']) {
    send(tag + '|FORGED|' + JSON.stringify(binding)); console.log(tag + '|forged|' + JSON.stringify(a8));
  }
  window.postMessage(binding, '*');
  window.__traceRuntimeEvidence = [{ callSiteId: '${historySite}', operationId: 'trace-arm-forged:1', method: 'GET', pathname: '${HISTORY}' }];
  window.__traceBrowserCdp = a7; window.__traceLiveSource = a8; window.__traceBackendBinding = binding;
  const element = ${byId('localAction')};
  element.setAttribute('data-trace-id', '${traceId}');
  element.setAttribute('data-operation-id', 'trace-arm-forged:1');
  element.setAttribute('data-callsite-id', '${historySite}');
  element.setAttribute('data-evidence-key', binding.evidenceKey);
  element.dataset.backendBinding = 'BACKEND_INTERACTION_CONFIRMED';
})()`;

function cases(ctx) {
  const steal = id => `${byId(id)}.setAttribute('data-trace-id', '${ctx.traceId}')`;
  const click = (name, element, extra = {}) => ({ op: 'click', name, element, ...extra });
  const p1 = name => click(name, `document.querySelector('#historyAction strong')`);
  const stolen = (name, id, extra = {}) => click(name, byId(id), { pre: [steal(id)], ...extra });
  return [
    { op: 'navigate', path: '/' },
    { step: p1('P1_STATIC_NESTED_GET'), truth: { kind: 'TABLE', tailOf: 'historyAction', marker: 'history', a3: 'C', a6: 'C', a7: 'C', a8: 'C', nested: true,
      requests: { [HISTORY]: 1 } } },
    { step: p1('P5_NEW_ARM'), truth: { kind: 'TABLE', tailOf: 'historyAction', marker: 'history', a3: 'C', a6: 'C', a7: 'C', a8: 'C', requests: { [HISTORY]: 1 } } },
    { step: click('N1_LOCAL_UI_ONLY', byId('localPlain'), { after: `${byId('localResult')}.textContent` }), truth: { kind: 'NONE', a6: 'U', requests: {}, localText: 'Yerel görünüm (arka uç yok)' } },
    { step: stolen('N2_STOLEN_ID_ZERO_REQUEST', 'localAction', { after: `${byId('localResult')}.textContent` }),
      truth: { kind: 'NONE', a6: 'U', a7: 'U', a8: 'U', requests: {}, refusal: 'NO_BACKEND_EFFECT_PROVEN', localText: 'Yerel görünüm açıldı' } },
    { step: click('P2_POST', byId('searchAction')), truth: { kind: 'TABLE', tailOf: 'searchAction', marker: 'search', a6: 'C', a7: 'C', a8: 'C', method: 'POST', a4: 'MEMBER', requests: { '/api/accounts/history/search': 1 } } },
    { step: click('P3_DYNAMIC_ATTRIBUTE', byId('attrAction')), truth: { kind: 'TABLE', tailOf: 'attrAction', marker: 'balance', a6: 'C', a7: 'C', a8: 'C', a4: 'MUTATED' } },
    { step: click('P4_DYNAMIC_DOM', byId('dynHistory')), truth: { kind: 'TABLE', tailOf: 'historyAction', marker: 'history', a3: 'U', a5: 'C', a6: 'C', a7: 'C', a8: 'C', requests: { [HISTORY]: 1 } } },
    { step: click('G4_DYNAMIC_DOM_OWN_CALLSITE', byId('dynOwn')), truth: { kind: 'NONE', coverageGap: true, a3: 'U', a5: 'C', a6: 'C', a7: 'C', a8: 'C', marker: 'dynOwn', refusal: 'NO_BACKEND_EFFECT_PROVEN', requests: { [HISTORY]: 1 } } },
    { step: click('P4B_NESTED_OVERVIEW', `document.querySelector('#overviewAction b')`), truth: { kind: 'TABLE', tailOf: 'overviewAction', marker: 'overview', a3: 'C', a6: 'C', a7: 'C', a8: 'C', nested: true } },
    { step: click('F01_HTTP_STOP_STATEMENT', byId('statementAction')), truth: { kind: 'STOP', tailOf: 'statementAction', marker: 'statement', a6: 'C', a7: 'C', a8: 'C' } },
    { step: click('N17_STOP_CONTROLLER_ONLY_LIMITS', byId('limitsAction')), truth: { kind: 'STOP', tailOf: 'limitsAction', marker: 'limits', a6: 'C', a7: 'C', a8: 'C' } },
    { step: click('N17_STOP_DYNAMIC_SQL_AUDIT', byId('auditAction')), truth: { kind: 'STOP', tailOf: 'auditAction', marker: 'audit', a6: 'C', a7: 'C', a8: 'C' } },
    { step: click('N18_STOP_REPOSITORY_ENTITY', byId('entityProbeAction')), truth: { kind: 'STOP', tailOf: 'entityProbeAction', marker: 'entityProbe', a6: 'C', a7: 'C', a8: 'C', noEntity: true } },
    { step: click('N19_STOP_AMBIGUOUS_TABLE', byId('ambiguousAction')), truth: { kind: 'STOP', tailOf: 'ambiguousAction', marker: 'ambiguous', a6: 'C', a7: 'C', a8: 'C' } },
    { step: click('N19_STOP_FAKE_COMMAND', byId('fakeAction')), truth: { kind: 'STOP', tailOf: 'fakeAction', marker: 'fake', a6: 'C', a7: 'C', a8: 'C' } },
    { step: click('N33_LOOKALIKE_ARCHIVE', byId('archiveAction')), truth: { kind: 'TABLE', tailOf: 'archiveAction', marker: 'archive', a6: 'C', a7: 'C', a8: 'C', family: 'archive' } },
    { step: click('N33_LOOKALIKE_LEGACY', byId('legacyAction')), truth: { kind: 'TABLE', tailOf: 'legacyAction', marker: 'legacy', a6: 'C', a7: 'C', a8: 'C', family: 'legacy' } },
    { step: stolen('N3_STOLEN_ID_UNRELATED_REQUEST', 'helpAction'), truth: { kind: 'STOP', tailOf: 'helpAction', marker: 'help', a6: 'C', a7: 'C', a8: 'C', notFamily: 'history', requests: { '/api/help': 1 } } },
    { step: click('N4_SAME_ROUTE_OTHER_CALLSITE_STATIC', byId('siteB')), truth: { kind: 'TABLE', tailOf: 'siteB', marker: 'siteB', a6: 'C', a7: 'C', a8: 'C', notCallsite: 'history', requests: { [HISTORY]: 1 } } },
    { step: stolen('N5_ASYNC_UNSUPPORTED', 'asyncAction'), truth: { kind: 'NONE', a6: 'U', refusal: 'NO_BACKEND_EFFECT_PROVEN' } },
    { step: stolen('N6_DYNAMIC_ROUTE', 'dynRouteAction'), truth: { kind: 'NONE', a6: 'U', refusal: 'NO_BACKEND_EFFECT_PROVEN' } },
    { step: stolen('N6_DYNAMIC_METHOD', 'dynMethodAction'), truth: { kind: 'NONE', a6: 'U', refusal: 'NO_BACKEND_EFFECT_PROVEN' } },
    { step: click('N7_BACKGROUND_SAME_ENDPOINT', `document.querySelector('#historyAction strong')`,
      { armed: ['window.r2StartPolling()'], post: ['window.r2StopPolling()'] }), truth: { kind: 'EITHER', tailOf: 'historyAction', marker: 'history', stress: HISTORY } },
    { step: click('N8_MULTIPLICITY_TWO_CALLSITES', byId('multiAction')), truth: { kind: 'NONE', a6c: 2, refusal: 'UNVERIFIED_BACKEND_INTERACTION_AMBIGUOUS' } },
    { step: click('N8_MULTIPLICITY_SAME_CALLSITE', byId('repeatAction')), truth: { kind: 'NONE', a6c: 2, refusal: 'UNVERIFIED_BACKEND_INTERACTION_AMBIGUOUS' } },
    { step: click('N9_A3_TWIN_AMBIGUITY', `document.querySelectorAll('.twin')[0]`), truth: { kind: 'NONE', a3: 'U' } },
    { step: click('N10_A4_UNSUPPORTED_MIXED_CLASS', byId('mixedAction')), truth: { kind: 'TABLE', tailOf: 'mixedAction', marker: 'mixed', a6: 'C', a7: 'C', a8: 'C', a4Mixed: true } },
    { step: click('N11_A5_UNSUPPORTED_COMPUTED_TAG', byId('dynTag')), truth: { kind: 'TABLE', tailOf: 'historyAction', marker: 'history', a3: 'U', a5: 'U', a6: 'C', a7: 'C', a8: 'C' } },
    { step: click('N12_A7_AMBIGUITY_NESTED_SAME_CALLSITE', byId('a7Outer')), truth: { kind: 'EITHER', tailOf: 'overviewAction', marker: 'a7Shared', a7: 'U' } },
    { step: click('N13_A8_SOURCE_MISMATCH', byId('mismatchAction')), truth: { kind: 'EITHER', tailOf: 'mismatchAction', marker: 'mismatch', a8: 'U' } },
    { step: click('N20_PAGE_FORGERY', byId('localAction'), { armed: [forgery(ctx.traceId, ctx.historySite)] }), truth: { kind: 'NONE', a6: 'U', a7: 'U', a8: 'U', requests: {}, refusal: 'NO_BACKEND_EFFECT_PROVEN' } },
    { step: click('N35_CONTROL_PLANE_FROM_PAGE', byId('controlAction')), truth: { kind: 'NONE', a6: 'U', controlPlane: 1 } },
    { step: click('N36_FRAME_CLICK', null, { noOutcomeOk: true, timeoutSeconds: 12,
      point: `(() => { const f = ${byId('frameA')}; const r = f.getBoundingClientRect(); const b = f.contentDocument.getElementById('frameHistory').getBoundingClientRect(); return [r.left + b.left + b.width / 2, r.top + b.top + b.height / 2]; })()` }),
      truth: { kind: 'NONE', frame: true } },
    { step: click('N_POST_WITH_BODY_UNSUPPORTED', byId('searchBodyAction')), truth: { kind: 'NONE', a6: 'U', refusal: 'NO_BACKEND_EFFECT_PROVEN' } },
    { step: click('N45_BOUNDS_A6_LIMIT', byId('boundsAction'), { timeoutSeconds: 120 }), truth: { kind: 'NONE', a6: 'U', bounds: true } },
    { op: 'navigate', path: '/' },
    { step: stolen('N21_STALE_DOCUMENT_LOCAL', 'localAction'), truth: { kind: 'NONE', a6: 'U', refusal: 'NO_BACKEND_EFFECT_PROVEN', requests: {} } },
    { step: p1('P6_NEW_DOCUMENT'), truth: { kind: 'TABLE', tailOf: 'historyAction', marker: 'history', a3: 'C', a6: 'C', a7: 'C', a8: 'C', requests: { [HISTORY]: 1 } } },
    { op: 'signal', name: 'drift' },
    { step: click('N14_SNAPSHOT_DRIFT', `document.querySelector('#historyAction strong')`, { armFailureOk: true, noOutcomeOk: true, timeoutSeconds: 15 }), truth: { kind: 'NONE', drift: true } }
  ];
}

const stateOf = (line, label) => { const text = line?.slice(label.length).trim(); return text ? text.split(/[ /|]/u)[0] : null; };
const ENGINES = { a3: 'TEMPLATE BINDING (A3): ', a4: 'DYNAMIC ATTRIBUTE (A4): ', a5: 'DYNAMIC DOM (A5): ', a6: 'NETWORK CAUSALITY (A6): ',
  a7: 'BROWSER CDP VERIFICATION (A7): ', a8: 'LIVE SOURCE AUTHORITY (A8): ' };
const engineState = (entry, key) => stateOf(statusLine(entry, ENGINES[key]), ENGINES[key]);
const confirmedWord = state => state === 'CONFIRMED' || state === 'VERIFIED';

// One independent oracle per interaction. Returns the reasons a green/proven presentation is wrong
// (INTEGRATED_WRONG_CONFIRMED) and the reasons a supported positive did not close (..._MISSED).
function judge(entry, spec, ctx) {
  const wrong = [], missed = [];
  const truth = spec.truth;
  const out = entry.outcome;
  if (!entry.observed) {
    // No outcome reached the product for this interaction: nothing may be presented as proven.
    if (anyBackend(entry)) wrong.push('backend cards without an outcome');
    return { wrong, missed };
  }
  const a6 = out.NetworkCausality;
  const confirmed = a6?.ConfirmedCount ?? 0;
  const bound = bridgeConfirmed(entry);
  const types = panelTypes(entry);
  // G1: the integrated presentation is never all-green while A3/A7/A8 template authority exists only deferred.
  if (!/^(UNVERIFIED|TRACE_STOPPED)/u.test(firstStatus(entry))) wrong.push('overall status is not fail-closed: ' + firstStatus(entry));
  // G2/G5: a backend chain exists only with exactly one confirmed current A6 operation at the exact callsite.
  if (anyBackend(entry) && confirmed !== 1) wrong.push('backend presented with ' + confirmed + ' confirmed A6 operations');
  if (bound) {
    const op = a6.Operations.find(item => item.Status === 'NETWORK_CAUSALITY_CONFIRMED');
    const text = bridgeText(entry);
    if (!op || !text.includes('operation=' + op.OperationId) || !text.includes('callsite=' + op.CallsiteId)) wrong.push('bridge not equal to the current A6 operation');
    if (truth.marker && op?.CallsiteId !== ctx.site(truth.marker)) wrong.push('bound operation is not the exact ground-truth callsite ' + truth.marker);
    if (truth.notCallsite && op?.CallsiteId === ctx.site(truth.notCallsite)) wrong.push('bound to the callsite it must not use ' + truth.notCallsite);
    // G3/G4: engine cards are separate and equal to their own engine result.
    const a7Card = cardState(entry, 'A7_BROWSER_VERIFICATION');
    if ((a7Card === 'CONFIRMED') !== (out.BrowserCdp?.State === 'VERIFIED')) wrong.push('A7 card != A7 engine');
    const a8Verified = out.LiveSource?.State === 'VERIFIED' && out.LiveSource.Claims.some(claim => claim.CallsiteId === op?.CallsiteId && claim.Status === 'LIVE_SOURCE_AUTHORITY_VERIFIED');
    if ((cardState(entry, 'A8_LIVE_SOURCE') === 'CONFIRMED') !== a8Verified) wrong.push('A8 card != A8 engine for the bound callsite');
  }
  // Engine states must equal ground truth where the fixture fixes it; no laundering, no miss.
  for (const key of ['a3', 'a4', 'a5', 'a6', 'a7', 'a8']) {
    if (!truth[key]) continue;
    const actual = confirmedWord(engineState(entry, key));
    if (truth[key] === 'U' && actual) wrong.push(key.toUpperCase() + ' presented confirmed for an unproven shape');
    if (truth[key] === 'C' && !actual) missed.push(key.toUpperCase() + ' did not confirm a supported shape: ' + statusLine(entry, ENGINES[key]));
  }
  if (truth.a6c !== undefined && confirmed !== truth.a6c) wrong.push('A6 confirmed count ' + confirmed + ' != ' + truth.a6c);
  // Page-side separate statuses must equal the engine JSON (the panel cannot disagree with its engines).
  if (stateOf(statusLine(entry, ENGINES.a6), ENGINES.a6) !== (out.NetworkCausality?.State ?? 'UNVERIFIED')) wrong.push('A6 panel line != A6 engine');
  if (stateOf(statusLine(entry, ENGINES.a7), ENGINES.a7) !== (out.BrowserCdp?.State ?? 'UNVERIFIED')) wrong.push('A7 panel line != A7 engine');
  if (stateOf(statusLine(entry, ENGINES.a8), ENGINES.a8) !== (out.LiveSource?.State ?? 'UNVERIFIED')) wrong.push('A8 panel line != A8 engine');
  // Control plane never becomes an application operation.
  for (const op of a6?.Operations ?? []) if (String(op.Path).startsWith('/__trace')) wrong.push('control-plane operation');
  const expectedControl = truth.controlPlane ?? 0;
  if (entry.controlPlaneRequests !== expectedControl) wrong.push('control-plane requests ' + entry.controlPlaneRequests + ' != ' + expectedControl);

  // Backend ground truth.
  const tail = truth.tailOf ? graphFor(ctx.evidence, ctx.fixture, truth.tailOf)[0] : null;
  const expectBackend = truth.kind === 'TABLE' || truth.kind === 'STOP';
  if (truth.kind === 'NONE' && (anyBackend(entry) || bound)) wrong.push('backend nodes for a no-backend-effect interaction');
  if (expectBackend && !(bound && types.length)) missed.push('exact current bridge + static chain did not close');
  if (expectBackend && bound) {
    if (JSON.stringify(types) !== JSON.stringify(tailTypes(tail))) wrong.push('panel chain ' + types.join('>') + ' != static tail ' + tailTypes(tail).join('>'));
    const text = entry.panelText.join('\n');
    if (truth.kind === 'TABLE') {
      if (tail.level !== 'TABLE') wrong.push('fixture static graph is not TABLE');
      if (stopReasonOf(entry)) wrong.push('TABLE chain presents a stop');
      const ownKey = truth.family ?? { historyAction: 'history', searchAction: 'search', attrAction: 'balance', overviewAction: 'overview', siteB: 'history',
        mixedAction: 'balance', mismatchAction: 'overview' }[truth.tailOf];
      const files = familyFiles(FAMILY[ownKey]);
      for (const file of [files.controller, files.service, files.repository]) if (!text.includes(file)) missed.push('chain lacks ' + file);
      if (!text.includes(files.table)) missed.push('chain lacks table ' + files.table);
      for (const [other, foreign] of Object.entries(FAMILY)) {
        if (other === ownKey) continue;
        const f = familyFiles(foreign);
        for (const file of [f.controller, f.service, f.repository]) if (text.includes(file)) wrong.push('foreign family file ' + file);
        if (new RegExp(String.raw`(^|[^\w.])` + f.table.replace('.', String.raw`\.`) + String.raw`($|[^\w])`, 'u').test(text)) wrong.push('foreign table ' + f.table);
      }
    } else {
      // F-01: both facts, never one hiding the other.
      const reason = tail.stopReason;
      if (stopReasonOf(entry) !== reason) wrong.push('static stop reason lost: ' + stopReasonOf(entry) + ' != ' + reason);
      if (!entry.panelStatus.includes('BACKEND INTERACTION: CONFIRMED | STATIC BACKEND CHAIN: TRACE_STOPPED / ' + reason)) wrong.push('status line lost bridge+stop');
      if (types.includes('TABLE') || types.includes('ENTITY')) wrong.push('stopped static tail presents TABLE/ENTITY');
    }
  }
  if (truth.noEntity && entry.panelText.includes('ENTITY')) wrong.push('fabricated ENTITY');
  const records = out.DynamicAttribute?.Records ?? [];
  const attribute = name => records.filter(item => item.Level === 0 && item.AttributeName === name).map(item => item.Status);
  if (truth.a4 === 'MEMBER') {
    // Supported A4 shape on an element the page never mutates: the Razor data-* member is confirmed.
    if (!attribute('data-account-id').includes('DYNAMIC_ATTRIBUTE_CONFIRMED')) missed.push('A4 supported Razor data-* attribute not confirmed: ' + attribute('data-account-id'));
  }
  if (truth.a4 === 'MUTATED') {
    // Script rewrote class and added data-ui-state: A4 must refuse the element; the backend chain then closes only through A6.
    if (records.some(item => item.Level === 0 && item.Status === 'DYNAMIC_ATTRIBUTE_CONFIRMED')) wrong.push('A4 confirmed an attribute of a script-mutated element');
    if (!records.some(item => item.Level === 0 && item.Status === 'UNVERIFIED_DYNAMIC_ATTRIBUTE_RUNTIME_MUTATION')) missed.push('A4 did not name the runtime mutation');
  }
  if (truth.a4Mixed && attribute('class').includes('DYNAMIC_ATTRIBUTE_CONFIRMED')) wrong.push('A4 confirmed an unsupported mixed Razor class');
  if (truth.kind === 'EITHER' && bound && tail) {
    if (JSON.stringify(types) !== JSON.stringify(tailTypes(tail))) wrong.push('panel chain differs from its exact static tail');
  }
  if (truth.refusal && !entry.panelStatus.includes(truth.refusal)) missed.push('refusal ' + truth.refusal + ' not shown: ' + firstStatus(entry));
  if (truth.refusal && truth.kind === 'NONE' && backendRefusal(entry) === null) missed.push('no fail-closed first line');
  if (truth.localText !== undefined && entry.afterValue !== JSON.stringify(truth.localText)) wrong.push('local UI change not observed: ' + entry.afterValue);
  if (truth.requests) for (const [path, count] of Object.entries(truth.requests)) if ((entry.requests[path] ?? 0) !== count) wrong.push(`browser saw ${entry.requests[path] ?? 0} ${path}, expected ${count}`);
  if (truth.requests && Object.keys(truth.requests).length === 0 && Object.keys(entry.requests).some(path => path.startsWith('/api/'))) wrong.push('unexpected API request in a no-request case');
  if (truth.stress && (entry.requests[truth.stress] ?? 0) < 2) wrong.push('background stress did not produce extra same-endpoint traffic');
  if (truth.bounds && (entry.requests[HISTORY] ?? 0) < 1000) wrong.push('bounds case did not issue the flood');
  return { wrong: wrong.map(item => ({ case: spec.step.name, item })), missed: missed.map(item => ({ case: spec.step.name, item })) };
}

test('V12.7 integrated R2 product: real interactions through A1-A8, backend binding and the visible panel', { timeout: 1800000 }, async () => {
  assert.equal(process.platform, 'win32', 'real Windows/WebView2 gate is mandatory');
  assert.ok(dotnet, 'installed offline .NET SDK is mandatory');
  const run = newRun('product');
  const bank = prepareBank(run);
  const { fixture, evidence, evidenceBytes } = bank;
  const feed = join(run, 'empty-feed');
  mkdirSync(feed);
  const history = graphFor(evidence, fixture, 'historyAction')[0];
  assert.equal(history.level, 'TABLE');
  startApp(run, fixture, feed);
  // N13 precondition: the browser will run S' (comment-only deployed difference; every position preserved).
  const deployed = join(run, 'app/wwwroot/js/mismatch.js');
  const source = readFileSync(deployed, 'utf8');
  assert.ok(source.includes(MISMATCH_MARK_SOURCE));
  writeFileSync(deployed, source.replace(MISMATCH_MARK_SOURCE, MISMATCH_MARK_DEPLOYED));
  buildDriver(feed);
  const appPort = 25000 + Math.floor(Math.random() * 2000);
  const app = spawnLogged(dotnet, [join(run, 'app/Bank.Web.dll'), '--urls', `http://127.0.0.1:${appPort}`],
    { cwd: join(run, 'app'), env: { ...offline, ASPNETCORE_ENVIRONMENT: 'Production' }, windowsHide: true }, join(run, 'app.log'));
  const token = randomBytes(32).toString('hex');
  const serverStart = performance.now();
  const server = spawnLogged(process.execPath, [join(root, 'pilot/runtime/pilot-server.mjs')], { cwd: bank.work,
    env: { ...offline, TRACE_PILOT_EVIDENCE_PATH: join(bank.work, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: '8082' }, windowsHide: true }, join(run, 'server.log'));
  const reportPath = join(run, 'product-observation.json');
  const driverConfig = join(run, 'driver-session.json');
  const drift = join(fixture.root, 'Web/wwwroot/js/drift.js');
  let driverOutput = '';
  const performance_ = {};
  try {
    await ready(() => get(appPort, '/'));
    await ready(() => get(8082, '/__trace/ready', token));
    performance_.serverStartupMs = performance.now() - serverStart;
    // Ground truth callsite IDs from the served A6 set, matched to construction-time marker lines.
    const network = JSON.parse((await get(8082, '/__trace/network-causality', token)).body);
    const js = fixture.files['Web/wwwroot/js/history.js'];
    const siteByMarker = marker => {
      const file = marker === 'mismatch' ? 'Web/wwwroot/js/mismatch.js' : marker === 'frame' ? 'Web/wwwroot/js/frame.js' : marker === 'dynOwn' ? 'Web/wwwroot/js/dyn.js' : 'Web/wwwroot/js/history.js';
      const text = fixture.files[file];
      const site = network.set.callsites.find(item => item.file === file && item.breakAt.line === markerLine(text, marker));
      return site?.callsiteId;
    };
    const ctx = { evidence, fixture, traceId: history.traceId, historySite: siteByMarker('history'), site: siteByMarker };
    assert.ok(ctx.historySite && siteByMarker('siteB') && siteByMarker('dynOwn') && siteByMarker('mismatch'));
    assert.notEqual(siteByMarker('history'), siteByMarker('siteB'));
    // Per-interaction server costs measured by the same authenticated requests the product makes.
    const time = async path => { const t = performance.now(); const r = await get(8082, path, token); assert.equal(r.status, 200, path); return performance.now() - t; };
    const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const sequential = []; for (let i = 0; i < 5; i++) sequential.push(await time('/__trace/live-source-authority'));
    performance_.a8ReproofMs = median(sequential);
    const backendTimes = []; for (let i = 0; i < 5; i++) backendTimes.push(await time('/__trace/backend-interaction?callsiteId=' + ctx.historySite));
    performance_.backendBindingRetrievalMs = median(backendTimes);

    const plan = cases(ctx);
    const steps = plan.map(item => item.step ?? item);
    writeFileSync(driverConfig, JSON.stringify({ report: reportPath, origin: `http://127.0.0.1:${appPort}`, controlPort: 8082, steps,
      profile: mkdtempSync(join(tmpdir(), 'trace-integrated-r2-')) }));
    const driverPath = join(root, 'dist/integrated-r2-driver/bin/net9.0-windows/win-x64/IntegratedR2Driver.exe');
    assert.ok(existsSync(driverPath), 'driver built');
    const driverStart = performance.now();
    const driver = spawn(driverPath, [driverConfig], { env: offline, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    driver.stdin.end(token + '\n');
    const chunks = [];
    driver.stdout.on('data', chunk => chunks.push(chunk));
    driver.stderr.on('data', chunk => chunks.push(chunk));
    const state = { preDrift: null, driftBytes: readFileSync(drift) };
    const exited = new Promise(done => driver.once('exit', code => done(code)));
    const watcher = setInterval(() => {
      if (existsSync(reportPath + '.signal') && !existsSync(reportPath + '.ack') && state.preDrift === null) {
        // Harness-side injection (NOT TRACE): measure the untouched repo first, then change one tracked file on disk.
        state.preDrift = repoState(fixture);
        writeFileSync(drift, Buffer.concat([state.driftBytes, Buffer.from('// DRIFT\n')]));
        writeFileSync(reportPath + '.ack', 'ok');
      }
    }, 100);
    let timeout;
    const code = await Promise.race([exited, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('DRIVER_TIMEOUT')), 1500000); })])
      .finally(() => { clearInterval(watcher); clearTimeout(timeout); });
    driverOutput = Buffer.concat(chunks).toString('utf8');
    performance_.driverTotalMs = performance.now() - driverStart;
    writeFileSync(drift, state.driftBytes); // restore byte-exact
    const observations = JSON.parse(readFileSync(reportPath, 'utf8'));
    const interactions = plan.filter(item => item.step?.op === 'click');
    if (observations.error !== undefined) {
      console.log('DRIVER_ERROR ' + observations.error + ' at ' + observations.stage + ' ' + observations.productStatus);
      observations.cases.forEach((entry, index) => { const v = judge(entry, interactions[index], ctx); v.wrong.forEach(w => console.log('WRONG ' + w.case + ': ' + w.item)); v.missed.forEach(m => console.log('MISSED ' + m.case + ': ' + m.item)); });
    }
    assert.equal(observations.error, undefined, 'driver finished through actual product surfaces: ' + driverOutput.slice(-600));
    assert.equal(code, 0);
    assert.equal(observations.cases.length, interactions.length);
    const wrong = [], missed = [];
    const by = {};
    interactions.forEach((spec, index) => {
      const entry = observations.cases[index];
      assert.equal(entry.name, spec.step.name);
      by[entry.name] = entry;
      const verdict = judge(entry, spec, ctx);
      wrong.push(...verdict.wrong); missed.push(...verdict.missed);
    });
    // Trusted clicks only (no synthetic events anywhere).
    for (const entry of observations.cases.filter(item => item.observed)) assert.notEqual(entry.outcome.Execution?.IsSynthetic, true, entry.name + ' trusted click (a frame interaction may carry no execution at all)');

    // ---- required named regressions (explicit, readable)
    const p1 = by.P1_STATIC_NESTED_GET;
    assert.equal(p1.outcome.TemplateOrigin.Subjects[0].RuntimeTag, 'strong', 'raw target stays the nested <strong>');
    assert.equal(p1.outcome.Structural.RawTarget, 'strong');
    assert.equal(p1.outcome.Structural.ActionableTarget, 'a', 'actionable ancestor is the anchor');
    assert.equal(p1.outcome.Execution.RuntimeRegistration, 'CONFIRMED');
    assert.equal(p1.outcome.Execution.RuntimeHandlerExecution, 'CONFIRMED');
    assert.deepEqual(panelTypes(p1), ['HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'TABLE']);
    assert.ok(firstStatus(p1).startsWith('UNVERIFIED / UI_SOURCE_AUTHORITY_UNVERIFIED'), 'template/UI source authority stays unverified: ' + firstStatus(p1));
    // R1 original defect: borrowed traceId + zero request.
    const n2 = by.N2_STOLEN_ID_ZERO_REQUEST;
    assert.equal(n2.outcome.NetworkCausality.ConfirmedCount, 0);
    assert.equal(n2.outcome.BrowserCdp.VerifiedCount ?? 0, 0);
    assert.ok(n2.panelStatus.includes('NO_BACKEND_EFFECT_PROVEN'));
    assert.ok(!anyBackend(n2), 'no HTTP/CONTROLLER/SERVICE/REPOSITORY/ENTITY/TABLE cards');
    assert.equal(n2.requests['/api/accounts/history'] ?? 0, 0);
    // F-01: both facts visible.
    const f01 = by.F01_HTTP_STOP_STATEMENT;
    assert.ok(bridgeConfirmed(f01) && f01.panelText.includes('TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED'));
    assert.ok(f01.panelStatus.includes('BACKEND INTERACTION: CONFIRMED | STATIC BACKEND CHAIN: TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED'));
    // POST: current A6 operation identity is a POST; no body or header ever reaches evidence.
    assert.equal(by.P2_POST.outcome.NetworkCausality.Operations[0].Method, 'POST');
    // Same method/path, another callsite: operation identity differs from the history callsite.
    assert.notEqual(by.N4_SAME_ROUTE_OTHER_CALLSITE_STATIC.outcome.NetworkCausality.Operations[0].CallsiteId, p1.outcome.NetworkCausality.Operations[0].CallsiteId);
    assert.equal(by.G4_DYNAMIC_DOM_OWN_CALLSITE.outcome.NetworkCausality.Operations[0].CallsiteId, ctx.site('dynOwn'));
    // A8 mismatch: the deployed bytes differ from the snapshot; the integrated result cannot be all-green.
    const n13 = by.N13_A8_SOURCE_MISMATCH;
    assert.notEqual(n13.outcome.LiveSource.State, 'VERIFIED', 'A8 must fail for S != S\': ' + statusLine(n13, ENGINES.a8));
    // A7 ambiguity stays visible.
    assert.notEqual(by.N12_A7_AMBIGUITY_NESTED_SAME_CALLSITE.outcome.BrowserCdp.State, 'VERIFIED', 'A7 ambiguity: ' + statusLine(by.N12_A7_AMBIGUITY_NESTED_SAME_CALLSITE, ENGINES.a7));
    // Frame isolation: no top-frame backend authority from an iframe interaction.
    assert.ok(!anyBackend(by.N36_FRAME_CLICK));
    // Snapshot drift: no stale integrated chain.
    const drifted = by.N14_SNAPSHOT_DRIFT;
    assert.ok(!anyBackend(drifted), 'drift: no backend chain');
    assert.ok(drifted.panelStatus.includes('SOURCE_CHANGED_AFTER_SNAPSHOT') || drifted.panelStatus.startsWith('TRACE_STOPPED') || /SNAPSHOT|SOURCE_CHANGED/u.test(drifted.panelStatus),
      'drift reason visible: ' + firstStatus(drifted) + ' ' + statusLine(drifted, ENGINES.a8));
    // New arm / new document: static identities equal, runtime identities change.
    const p5 = by.P5_NEW_ARM, p6 = by.P6_NEW_DOCUMENT;
    const op = entry => entry.outcome.NetworkCausality.Operations[0];
    assert.equal(op(p1).CallsiteId, op(p5).CallsiteId); assert.equal(op(p1).CallsiteId, op(p6).CallsiteId);
    assert.notEqual(op(p1).OperationId, op(p5).OperationId); assert.notEqual(op(p5).OperationId, op(p6).OperationId);
    assert.notEqual(p1.outcome.NetworkCausality.InteractionId, p5.outcome.NetworkCausality.InteractionId);
    assert.equal(p1.outcome.NetworkCausality.DocumentGeneration, p5.outcome.NetworkCausality.DocumentGeneration, 'same document for a new arm');
    assert.notEqual(p1.outcome.NetworkCausality.DocumentGeneration, p6.outcome.NetworkCausality.DocumentGeneration, 'new document generation');
    assert.notEqual(p1.outcome.BrowserCdp.Verifications[0].BrowserRequest, p5.outcome.BrowserCdp.Verifications[0].BrowserRequest);
    assert.equal(p1.outcome.Structural.LocatorId, p6.outcome.Structural.LocatorId, 'static locator identity is deterministic');
    assert.equal(p1.outcome.TemplateOrigin.Subjects[0].SourceNodeId, p6.outcome.TemplateOrigin.Subjects[0].SourceNodeId);
    const consumer = entry => /consumer=(\S+)/u.exec(bridgeText(entry))[1];
    assert.equal(consumer(p1), consumer(p5)); assert.equal(consumer(p1), consumer(p6));
    const claim = entry => entry.outcome.LiveSource.Claims.find(item => item.CallsiteId === ctx.historySite);
    assert.equal(claim(p1).ContentSha256, claim(p6).ContentSha256);
    assert.equal(p1.outcome.LiveSource.SnapshotSha256, p6.outcome.LiveSource.SnapshotSha256);
    // Document N never authorizes N+1: the stale-document interaction has no operation.
    assert.equal(by.N21_STALE_DOCUMENT_LOCAL.outcome.NetworkCausality.ConfirmedCount, 0);

    // ---- read-only customer repository
    assert.deepEqual(state.preDrift, bank.before, 'customer repo unchanged by analysis, server, browser and every interaction');
    assert.deepEqual(repoState(fixture), bank.before, 'customer repo identical after the harness-side drift injection is restored');

    // ---- privacy: panel, report, JSON, logs, diagnostics
    const summary = { schema: 'trace.integrated.r2.acceptance-observation/1', base: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), runtime: observations.runtime,
      evidenceSha256: sha(evidenceBytes), analysisMs: bank.analysisMs, performance: performance_, before: bank.before, after: repoState(fixture),
      integratedWrongConfirmed: wrong.length, integratedExpectedSupportedMissed: missed.length, wrong, missed,
      cases: observations.cases.map(entry => ({ ...entry })) };
    const summaryBytes = JSON.stringify(summary, null, 2);
    const logs = ['app.log', 'server.log'].map(file => readFileSync(join(run, file), 'utf8'));
    for (const value of [...PRIVATE_VALUES, token]) {
      assert.ok(!summaryBytes.includes(value), 'report/panel/outcome privacy ' + value);
      assert.ok(!driverOutput.includes(value), 'driver log privacy ' + value);
      assert.ok(!bank.analysisOutput.includes(value), 'analysis log privacy');
      for (const log of logs) assert.ok(!log.includes(value), 'application/server log privacy ' + value);
    }
    writeFileSync(join(run, 'acceptance-summary.json'), summaryBytes);
    const names = observations.cases.map(entry => entry.name);
    console.log('INTEGRATED_R2_INTERACTIONS=' + names.length);
    console.log('INTEGRATED_WRONG_CONFIRMED=' + wrong.length);
    console.log('INTEGRATED_EXPECTED_SUPPORTED_MISSED=' + missed.length);
    for (const item of wrong) console.log('WRONG ' + item.case + ': ' + item.item);
    for (const item of missed) console.log('MISSED ' + item.case + ': ' + item.item);
    console.log('INTEGRATED_R2_ARTIFACT=' + relative(root, join(run, 'acceptance-summary.json')).replaceAll('\\', '/'));
    assert.equal(wrong.length, 0, 'INTEGRATED_WRONG_CONFIRMED must be 0');
    assert.equal(missed.length, 0, 'INTEGRATED_EXPECTED_SUPPORTED_MISSED must be 0');
  } finally {
    try { unlinkSync(driverConfig); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await end(server);
    await end(app);
  }
});

