import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, openSync, closeSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { recomputeUiSourceSet } from '../../pilot/runtime/ui-source-verifier.mjs';
import { judgeTwinCase, enrichTemplateOracle } from './twin-metrics.mjs';
import { stop } from './run-twin-score.mjs';

const dir = resolve(process.env.TRACE_UI_SOURCE_TEST_OUTPUT_DIR || '.trace/uisrc-a');
mkdirSync(dir, { recursive: true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const snapshot = '5f1c3a0b2e4d6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708';
const contract = JSON.parse(readFileSync('tests/bank-twin/fixtures/ui-source-current-path.cases.json', 'utf8'));
const html = '<!DOCTYPE html><html><head></head><body><button id="target"></button></body></html>';
function sourceSet(text = html, path = 'Web/wwwroot/qualified.html', additional = {}) {
  const files = { [path]: Buffer.from(text), ...Object.fromEntries(Object.entries(additional).map(([p, t]) => [p, Buffer.from(t)])) };
  const manifest = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: snapshot, repositories: [{ repositoryId: 'bank-web', files: Object.entries(files).map(([relativePath, bytes]) => ({ relativePath, size: bytes.length, contentSha256: hash(bytes) })) }] };
  const config = { repositories: [{ repoId: 'bank-web', root: 'local-test-root' }] };
  return { body: recomputeUiSourceSet(config, manifest, (_, p) => files[p]).body, hash: hash(files[path]), manifest, config, files };
}
const base = sourceSet();
const razor = sourceSet('<button id="target"></button>', 'Web/Views/Qualified.cshtml', {
  'Web/Web.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'
});
const unavailable = JSON.stringify({ schemaVersion: 'trace.pilot.template-origins/1', state: 'ABSENT', reason: 'UI_SOURCE_VERIFIER_UNAVAILABLE' });
const attacks = {
  N001: 'wrongSubject', N002: 'wrongSubject', N003: 'wrongAttributes', N004: 'untracked',
  N005: 'duplicate', N006: 'duplicate', N007: 'transform', N008: 'dynamic',
  N009: 'untracked', N010: 'moved', N011: 'foreignDocument', N012: 'changed', N013: 'untracked',
  N014: 'limit', N015: 'repair', N016: 'epoch', N017: 'foreignDocument', N018: 'foreignDocument',
  N019: 'ancestor', N020: 'shadow', N021: 'synthetic', N022: 'synthetic', N023: 'occurrence',
  N024: 'replay', N025: 'occurrence', N026: 'missingSeal', N027: 'missingEnd', N028: 'wrongMac',
  N029: 'wrongHash', N030: 'unavailable', N031: 'snapshot', N032: 'wrongRepo', N033: 'forgedSpan',
  N034: 'deletedCandidate', N035: 'deletedGuard', N036: 'unavailable', N037: 'noAuthority',
  N038: 'noAuthority', N039: 'noAuthority', N040: 'noAuthority', N041: 'foreignReceipt',
  N042: 'wrongHash', N043: 'transform', N044: 'overclaim', N045: 'ancestor', N046: 'stale',
  N047: 'backendInjection', N048: 'missingState', PB03: 'unrelatedMutation', PB05: 'backendSuccess', PB06: 'backendQueryFailure', PB08: 'jqueryDispatch'
};
const hostCases = contract.cases.filter(c => c.kind !== 'metric').map(c => {
  const attack = attacks[c.id] ?? (c.id.startsWith('P-BT2') ? 'noAuthority' : 'none');
  let analyzed = base.body, independent = base.body, inputHash = base.hash;
  if (c.id.startsWith('P-BT2') || ['N039', 'N040'].includes(c.id)) { analyzed = independent = razor.body; inputHash = razor.hash; }
  if (attack === 'duplicate') analyzed = independent = sourceSet(html.replace('</body>', '<button id="target"></button></body>')).body;
  if (attack === 'transform') analyzed = independent = sourceSet(html, undefined, { 'Views/Opaque.cshtml': '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n<button asp-for="Name"></button>' }).body;
  if (attack === 'dynamic') analyzed = independent = sourceSet(html, undefined, { 'Views/Dynamic.cshtml': '<button id="@Model.Id"></button>' }).body;
  if (attack === 'shadow') analyzed = independent = sourceSet(html.replace('</body>', '<template shadowrootmode="closed"></template></body>')).body;
  if (attack === 'deletedCandidate') independent = sourceSet(html.replace('</body>', '<button id="target"></button></body>')).body;
  if (attack === 'deletedGuard') independent = sourceSet(html, undefined, { 'Views/Opaque.cshtml': '@Html.Raw(Model.Content)' }).body;
  if (attack === 'unavailable') independent = unavailable;
  if (attack === 'snapshot') independent = independent.replaceAll(snapshot, '1'.repeat(64));
  if (attack === 'wrongHash') inputHash = '0'.repeat(64);
  const expectConfirmed = c.kind.startsWith('positive') && !c.id.startsWith('P-BT2') || ['N047', 'N048'].includes(c.id);
  return { id: c.id, attack, analyzed, independent, hash: inputHash, expectConfirmed, contractKind: c.kind };
});
// These are direct HTML positives with measured binary parser-input preconditions, not bank Razor acceptance.
for (const c of contract.cases.filter(c => c.id.startsWith('P-BT2'))) hostCases.push({
  id: c.id + ':DIRECT_HTML', attack: 'none', analyzed: base.body, independent: base.body, hash: base.hash, expectConfirmed: true, contractKind: 'direct-html-control'
});
hostCases.push({ id: 'S-PROVIDER-TIMEOUT', attack: 'providerTimeout', analyzed: base.body, independent: base.body, hash: base.hash, expectConfirmed: false });
hostCases.push({ id: 'S-RAZOR-DIRECT-RECEIPT', attack: 'fakeRazorReceipt', analyzed: razor.body, independent: razor.body, hash: razor.hash, expectConfirmed: false });
for (const attack of ['foreignStream', 'providerThrows', 'currentThrows']) hostCases.push({
  id: 'S-' + attack.toUpperCase(), attack, analyzed: base.body, independent: base.body, hash: base.hash, expectConfirmed: false
});
writeFileSync(resolve(dir, 'host-cases.json'), JSON.stringify({ snapshot, cases: hostCases }));
const executable = resolve(process.env.TRACE_UI_SOURCE_TEST_EXE || (existsSync('dist/browser/publish/TRACE_BROWSER.exe') ? 'dist/browser/publish/TRACE_BROWSER.exe' : 'pilot/browser/src/TraceBrowser/bin/Release/net9.0-windows/win-x64/TRACE_BROWSER.exe'));
const descriptor = openSync(resolve(dir, 'host.log'), 'w');
try {
  execFileSync(executable, ['--test-suite'], { windowsHide: true, timeout: 60000, stdio: ['ignore', descriptor, descriptor], env: {
    ...process.env, TRACE_UI_SOURCE_TEST_FOCUS: '1', TRACE_UI_SOURCE_CASES_PATH: resolve(dir, 'host-cases.json'), TRACE_UI_SOURCE_RESULTS_PATH: resolve(dir, 'host-results.json')
  } });
} finally { closeSync(descriptor); }
const host = JSON.parse(readFileSync(resolve(dir, 'host-results.json'), 'utf8'));
for (const c of hostCases) test(c.id + ' authenticated host boundary', () => {
  const row = host.find(r => r.id === c.id);
  assert.ok(row);
  assert.equal(row.wrongConfirmed, 0);
  assert.equal(row.confirmed, c.expectConfirmed ? 1 : 0);
  if (c.id.startsWith('P-BT2') && !c.id.endsWith(':DIRECT_HTML')) assert.equal(row.gate, 'G8', 'Razor has no compiler/render receipt');
  if (c.attack === 'stale') assert.equal(row.initiallyConfirmed, true, 'expiry attack must start from a valid proof');
  if (c.attack === 'missingSeal' || c.attack === 'foreignStream') assert.equal(row.gate, 'G2');
});

const oracle = { cases: [{ id: 'metric', expectedTemplateSource: { repoId: 'bank-web', file: 'Web/wwwroot/qualified.html', line: 1, column: html.indexOf('<button id="target">'), endLine: 1, endColumn: html.indexOf('>', html.indexOf('<button id="target">')) + 1, sourceSha256: base.hash } }] };
const card = { type: 'UI_SOURCE', state: 'CONFIRMED', ...oracle.cases[0].expectedTemplateSource, subject: '0:42', interactionId: 'current-arm', documentGeneration: 'current-doc:0', snapshotSha256: snapshot, scope: 'TEMPLATE_SPAN_ONLY' };
const caseDef = { id: 'metric', category: 'LOCAL_UI', interaction: 'click', expectedEndpoint: 'YEREL_UI', expectedChain: ['UI | button'], chainDepth: 1 };
const step = () => ({ type: 'click', status: 'executed', trustedInputDispatched: true, clickObservationValid: true, observedTrustedClicks: 1, infrastructure: [], requests: [], trace: {
  observed: true, expectedInteractionId: card.interactionId, status: 'OBSERVED_UNVERIFIED', panelLiveInteraction: 'CONFIRMED', cards: [{ ...card }],
  templateOrigin: { templateBinding: 'CONFIRMED' }, execution: { runtimeHandlerExecution: 'UNVERIFIED', isSealed: true, rootTrusted: true },
  uiSource: { confirmed: true, gate: 'PASS', receipt: { interactionId: card.interactionId, subject: card.subject, document: card.documentGeneration, snapshot,
    repositoryId: card.repoId, sourcePath: card.file, sourceHash: card.sourceSha256 } }
} });
const metricRows = [];
for (const c of contract.metricCases) test(c.id + ' independent metric oracle', () => {
  let definition = { ...caseDef }, steps = [step()], gt = oracle;
  const s = steps[0];
  switch (c.id) {
    case 'M02': s.trace.cards = []; break;
    case 'M03': s.infrastructure = ['network_parse_failed']; break;
    case 'M04': s.requests = [{ method: 'GET', path: '/unexpected', pathId: hash('/unexpected'), type: 'Fetch' }]; break;
    case 'M05': case 'M08': definition.expectedEndpoint = 'GET /api/qualified'; break;
    case 'M06': s.trace.cards[0].column++; break;
    case 'M07': gt = null; definition.expectedChain = ['UI | button', 'Handler | exact']; break;
    case 'M09': steps = [step(), step()]; steps[1].trace.cards[0].interactionId = 'previous-arm'; break;
    case 'M11': s.trace.status = 'TRACE_STOPPED'; s.trace.reason = 'SOURCE_CHANGED_AFTER_SNAPSHOT'; break;
    case 'M12': steps = []; break;
    case 'M13': s.trace.uiSource = { confirmed: false, gate: 'G8', reason: 'UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8' }; s.trace.cards = []; break;
  }
  const result = judgeTwinCase(definition, steps, gt);
  const expectedCodes = { M01: 'LOCAL_UI_SOURCE_TARGET_REACHED', M02: 'UI_SOURCE_CARD_REQUIRED', M03: 'LOCAL_UI_NETWORK_OBSERVATION_UNAVAILABLE',
    M04: 'LOCAL_UI_UNEXPECTED_NETWORK_OBSERVED', M05: 'UNVERIFIED_NETWORK_OPERATION_REQUIRED', M06: 'CONFIRMED_WRONG_SOURCE',
    M08: 'UNVERIFIED_NETWORK_OPERATION_REQUIRED', M09: 'CONFIRMED_SOURCE_CROSS_ARM', M10: 'LOCAL_UI_SOURCE_TARGET_REACHED', M11: 'SOURCE_CHANGED_AFTER_SNAPSHOT',
    M12: 'E1_INTERACTION_NOT_EXECUTED', M13: 'UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8' };
  if (expectedCodes[c.id]) assert.equal(result.firstStop.code, expectedCodes[c.id]);
  if (c.id === 'M07') assert.equal(result.wrongConfirmed, null, 'missing source oracle is unknown');
  if (c.id === 'M09') assert.equal(result.wrongConfirmed, true, 'cross-arm card is a contradiction');
  if (c.id === 'M06') assert.equal(result.wrongConfirmed, true, 'same depth wrong span is WRONG');
  if (c.id === 'M03') assert.equal(result.wrongConfirmed, null);
  if (c.id === 'M01' || c.id === 'M10') assert.equal(result.wrongConfirmed, false);
  metricRows.push({ id: c.id, gate: 'GM', code: result.firstStop.code, wrongConfirmed: result.wrongConfirmed, status: 'EXPECTED_ORACLE_RESULT' });
});
test('GV independently detects changed/deleted bytes and preserves manifest identity', () => {
  assert.throws(() => recomputeUiSourceSet(base.config, base.manifest, () => Buffer.from(html + 'changed')), /UI_SOURCE_VERIFIER_UNAVAILABLE/u);
  assert.throws(() => recomputeUiSourceSet(base.config, base.manifest, () => { throw new Error('deleted'); }));
  assert.equal(sourceSet().body, base.body, 'byte-identical recomputation is deterministic');
});
test('86 contract entries accounted for; runtime acceptance is not inferred from host tests', () => {
  assert.equal(contract.cases.length + contract.metricCases.length, 86);
  assert.equal(host.filter(r => contract.cases.some(c => c.id === r.id)).length + metricRows.length, 86);
  writeFileSync(resolve(dir, 'case-results.json'), JSON.stringify({ scope: 'HOST_PROTOCOL_AND_METRIC_CONTRACTS_NOT_NATIVE_ACCEPTANCE',
    cases: [...host, ...metricRows], bankRazorDeferred: 17, nativeWebView2: 'GATE_REQUEST', bankTwinScore: 'GATE_REQUEST' }, null, 2));
});
test('independent template oracle reads declared raw source anchors and detects a stale arm even with a matching old receipt', () => {
  const gt = JSON.parse(readFileSync('tests/bank-twin-v3/template-source-gt.json', 'utf8'));
  const enriched = enrichTemplateOracle(gt, resolve('tests/bank-twin-v3'));
  const target = enriched.cases.find(c => c.id === 'BT2-001');
  assert.equal(target.expectedTemplateSource.repoId, 'banktwin');
  assert.match(target.expectedTemplateSource.sourceSha256, /^[a-f0-9]{64}$/u);
  assert.ok(target.expectedTemplateSource.endColumn > target.column);
  const s = step();
  s.trace.expectedInteractionId = 'new-arm';
  assert.equal(judgeTwinCase(caseDef, [s], oracle).wrongConfirmed, true);
});
test('missing source metadata cannot increase the independently verified UI_SOURCE score', () => {
  const s = step();
  delete s.trace.cards[0].sourceSha256;
  const result = judgeTwinCase(caseDef, [s], oracle);
  assert.equal(result.wrongConfirmed, null);
  assert.ok(!result.confirmedLinks.includes('UI_SOURCE'));
});
test('maintained Twin driver keeps exact source metadata and a before-input arm identity', () => {
  const source = readFileSync('tests/bank-twin/score-driver/Driver.cs', 'utf8');
  assert.ok(source.includes('expectedInteractionId'));
  assert.ok(source.includes('"sourceSha256", "snapshotSha256", "subject"'));
  assert.ok(source.includes('NativeSubmitObservation'));
  assert.ok(source.indexOf('await ArmTraceAsync(step);') < source.indexOf('await action();'));
});
test('gate-request measurement cleanup with no owned processes does not scan or kill other applications', async () => {
  assert.deepEqual(await stop({}, { ownedProcessesOnly: true }), { killedBankTwinLeftovers: 0 });
});
