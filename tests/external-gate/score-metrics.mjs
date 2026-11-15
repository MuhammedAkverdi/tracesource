// E1 metrics: corpus is the denominator; missing execution and missing oracle stay unknown.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export const LEVELS = ['UI', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'ENTITY', 'TABLE'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw new Error('E1_METRICS_' + code); };
export const camel = v => Array.isArray(v) ? v.map(camel) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k[0].toLowerCase() + k.slice(1), camel(x)])) : v;
export function aggregateScore(corpus, rows) {
  if (corpus.count !== 46 || corpus.cases.length !== 46 || new Set(corpus.cases.map(c => c.caseId)).size !== 46) fail('CORPUS_INVALID');
  if (rows.length !== 46 || new Set(rows.map(c => c.caseId)).size !== 46 || rows.some(r => !corpus.cases.some(c => c.caseId === r.caseId))) fail('CASE_SET_MISMATCH');
  for (const row of rows) {
    if (row.deepestConfirmedLink !== null && !LEVELS.includes(row.deepestConfirmedLink)) fail('LEVEL_INVALID');
    if (row.deepestConfirmedLink && !row.confirmedLinks.includes(row.deepestConfirmedLink)) fail('UNSUPPORTED_LEVEL');
    if (![true, false, null].includes(row.wrongConfirmed)) fail('WRONG_FLAG_INVALID');
    if (row.groundTruth.observed === true && typeof row.groundTruth.backendEffect !== 'boolean') fail('BACKEND_ORACLE_INVALID');
    if (row.groundTruth.observed !== true && row.wrongConfirmed === false) fail('UNKNOWN_ORACLE_AS_ZERO');
    if (!row.firstStop?.code || !/^[A-Z][A-Z0-9_.-]+$/u.test(row.firstStop.code)) fail('STOP_INVALID');
  }
  const histogram = new Map();
  for (const row of rows) {
    const key = row.firstStop.engine + ':' + row.firstStop.code;
    if (!histogram.has(key)) histogram.set(key, { code: row.firstStop.code, engine: row.firstStop.engine, count: 0, caseIds: [] });
    const bin = histogram.get(key); bin.count++; bin.caseIds.push(row.caseId);
  }
  const reached = level => rows.filter(r => LEVELS.indexOf(r.deepestConfirmedLink) >= LEVELS.indexOf(level)).length;
  return { denominator: 46, executed: rows.filter(r => r.executionStatus === 'EXECUTED').length,
    groundTruthObserved: rows.filter(r => r.groundTruth.observed).length, backendAffecting: rows.filter(r => r.groundTruth.backendEffect === true).length,
    localUiObserved: rows.filter(r => r.groundTruth.backendEffect === false).length, table: reached('TABLE'), controller: reached('CONTROLLER'),
    uiSource: reached('UI_SOURCE'), ui: reached('UI'), wrongConfirmed: rows.filter(r => r.wrongConfirmed === true).length,
    soundUi: rows.filter(r => r.confirmedLinks.includes('UI') && r.wrongConfirmed === false).length,
    wrongConfirmedUnknown: rows.filter(r => r.wrongConfirmed === null).length,
    intentChecksFailed: rows.filter(r => r.groundTruth.intentCheckPassed === false).length,
    firstStopHistogram: [...histogram.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)) };
}
export function judgeCase(caseDef, steps, serverRows = []) {
  const executed = steps.length > 0 && steps.every(s => s.status === 'executed' && s.trustedInputDispatched === true);
  const requests = steps.flatMap(s => s.requests ?? []).filter(r => !r.staticAsset && ['Document', 'XHR', 'Fetch'].includes(r.type));
  const operations = [...new Map(requests.map(r => [r.method + ' ' + r.path + ':' + r.pathId, { method: r.method, path: r.path, pathId: r.pathId }])).values()]
    .map(op => ({ ...op, serverReceipts: serverRows.filter(s => s.method === op.method && s.pathId === op.pathId)
      .map(s => ({ status: s.status ?? null, endpoint: s.endpoint ?? null })) }));
  const observation = executed && steps.every(s => !(s.infrastructure ?? []).some(c => /network_(?:disable|parse|overflow)_failed|NETWORK_PARSE|step_|ERR_CONNECTION_REFUSED/u.test(c)));
  const traces = steps.map(s => s.trace).filter(Boolean);
  const current = traces.filter(t => t.observed === true);
  const cards = current.flatMap(t => t.cards ?? []);
  const confirmedCards = cards.filter(c => c.state === 'CONFIRMED');
  const liveObserved = current.some(t => t.panelLiveInteraction === 'CONFIRMED') || confirmedCards.some(c => c.type === 'UI_ELEMENT');
  const links = LEVELS.filter(l => l === 'UI' ? liveObserved : confirmedCards.some(c => c.type === l));
  const contradictions = [];
  for (const s of steps) if (s.type !== 'key' && s.trace?.panelLiveInteraction === 'CONFIRMED' && s.clickObservationValid === true && s.observedTrustedClicks === 0)
    contradictions.push('CONFIRMED_UI_CLICK_NOT_IN_INDEPENDENT_OBSERVATION');
  for (const c of confirmedCards.filter(c => c.type === 'HTTP')) {
    if (observation && c.http && !operations.some(o => c.http === o.method + ' ' + o.path && (!c.pathId || c.pathId === o.pathId))) contradictions.push('CONFIRMED_HTTP_NOT_IN_INDEPENDENT_OBSERVATION');
  }
  for (const t of current) for (const op of t.networkCausality?.operations ?? []) {
    if (op.status === 'NETWORK_CAUSALITY_CONFIRMED' && observation && !operations.some(o => o.method === op.method && o.path === op.path && (!op.pathId || op.pathId === o.pathId))) contradictions.push('CONFIRMED_A6_REQUEST_NOT_OBSERVED');
  }
  // A controller/service/data claim needs an independent oracle beyond Network initiation.
  const tailUnjudged = confirmedCards.some(c => ['CONTROLLER', 'SERVICE', 'REPOSITORY', 'ENTITY', 'TABLE'].includes(c.type));
  const sourceUnjudged = confirmedCards.some(c => c.type === 'UI_SOURCE');
  const ambiguousPathOracle = confirmedCards.some(c => c.type === 'HTTP' && (!c.http || c.http.includes('{segment}') && !c.pathId));
  const missingClickOracle = steps.some(s => s.trace?.panelLiveInteraction === 'CONFIRMED' && (s.type === 'key' || s.clickObservationValid !== true));
  let firstStop;
  if (!executed) firstStop = { engine: 'MEASUREMENT', code: 'E1_INTERACTION_NOT_EXECUTED', provenance: 'HARNESS', detail: steps[0]?.notExecutedReason ?? 'case_absent' };
  else if (!current.length) {
    const productCode = traces.flatMap(t => t.panelStopCodes ?? [])[0];
    firstStop = productCode ? { engine: /SOURCE|SNAPSHOT/u.test(productCode) ? 'A8' : 'A1', code: productCode, provenance: 'PRODUCT' }
      : { engine: 'A1', code: steps.some(s => s.type === 'key') ? 'E1_NON_CLICK_ACTION_NOT_CAPTURED' : 'E1_TRACE_OUTCOME_NOT_OBSERVED', provenance: 'HARNESS' };
  }
  else {
    const t = current[0];
    if (t.status === 'TRACE_STOPPED') firstStop = { engine: 'A1', code: t.reason ?? 'E1_TRACE_STOP_REASON_MISSING', provenance: 'PRODUCT' };
    // A3 is the first source-binding gate after the observed UI. Its exact refusal is kept.
    else if (t.templateOrigin?.templateBinding !== 'CONFIRMED') firstStop = { engine: 'A3', code: t.templateOrigin?.primaryStatus ?? t.templateOrigin?.reason ?? 'UNVERIFIED_A3_RUNTIME_EVIDENCE_UNAVAILABLE', provenance: 'PRODUCT' };
    else if (t.execution?.runtimeHandlerExecution !== 'CONFIRMED') firstStop = { engine: 'A2', code: t.execution?.reasons?.[0] ?? 'APPLICATION_HANDLER_IDENTITY_UNVERIFIED', provenance: 'PRODUCT' };
    else if (!(t.networkCausality?.confirmedCount > 0)) firstStop = { engine: 'A6', code: t.networkCausality?.reason ?? 'UNVERIFIED_NETWORK_OPERATION_REQUIRED', provenance: 'PRODUCT' };
    else firstStop = { engine: 'BACKEND_BINDING', code: t.panelStopCodes?.[0] ?? 'E1_TRACE_STOP_REASON_MISSING', provenance: 'PRODUCT' };
  }
  const wrong = contradictions.length ? true : observation && !tailUnjudged && !sourceUnjudged && !ambiguousPathOracle && !missingClickOracle ? false : null;
  return { caseId: caseDef.caseId, action: caseDef.action, declaredPage: caseDef.page, declaredSelector: caseDef.selectorDescription,
    sourceAnchor: caseDef.sourcePath, executionStatus: executed ? 'EXECUTED' : 'NOT_EXECUTED',
    groundTruth: { classification: observation ? 'OBSERVED' : 'UNKNOWN', observed: observation, backendEffect: observation ? operations.length > 0 : null,
      method: operations[0]?.method ?? null, path: operations[0]?.path ?? null, operations,
      serverReceiptObserved: observation ? operations.some(o => o.serverReceipts.length > 0) : null,
      basis: 'Independent native WebView2 Network receiver; actual trusted input, bounded observation window. Backend effect means an application request initiation; database mutation is not inferred.',
      windowMs: steps.map(s => s.observationWindowMs ?? null), intentCheckPassed: steps.every(s => s.post !== false) },
    confirmedLinks: links, deepestConfirmedLink: links.at(-1) ?? null, firstStop,
    productStopCodes: [...new Set(current.flatMap(t => t.panelStopCodes ?? []))], wrongConfirmed: wrong, contradictions,
    traceObservations: traces, inputs: steps.map(s => ({ type: s.type, method: s.inputMethod, trusted: s.trustedInputDispatched, post: s.post,
      status: s.status, notExecutedReason: s.notExecutedReason, infrastructure: s.infrastructure, clickObservationValid: s.clickObservationValid,
      observedTrustedClicks: s.observedTrustedClicks, observedSyntheticClicks: s.observedSyntheticClicks })) };
}
export function buildScore(receipt, corpus, reports) {
  if (receipt.groundTruthOnly) fail('TRACE_NOT_MEASURED');
  if (!receipt.after?.unchanged || receipt.after.productSourcesUnchanged !== true || receipt.before.implementation.sha256 !== receipt.after.implementation.sha256) fail('SOURCE_CHANGED');
  const all = reports.flatMap(r => camel(r).steps);
  const log = join(receipt.run, 'runtime-events.jsonl');
  const events = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x)) : [];
  const requests = new Map(); const windows = new Map(); let active = null;
  for (const event of events) {
    if (event.eventId === 1 && event.method && event.path) {
      const marker = /^\/r2marker-(start|end)-(G\d\d|A\d\d)$/u.exec(event.path);
      if (marker) { active = marker[1] === 'start' ? marker[2] : null; continue; }
      const request = { ...event }; requests.set(event.requestId, request);
      if (active) { if (!windows.has(active)) windows.set(active, []); windows.get(active).push(request); }
    } else if (requests.has(event.requestId)) Object.assign(requests.get(event.requestId), Object.fromEntries(Object.entries(event).filter(([key]) => ['status', 'endpoint'].includes(key))));
  }
  const rows = corpus.cases.map(c => judgeCase(c, all.filter(s => s.caseId === c.caseId && ['click', 'type', 'key'].includes(s.type)), windows.get(c.caseId) ?? []));
  const summary = aggregateScore(corpus, rows);
  summary.segmentExitFailures = receipt.segments.filter(s => s.exit !== 0).length;
  const blockers = summary.firstStopHistogram.slice(0, 3).map(bin => ({ ...bin, estimateClassification: 'HYPOTHESIS',
    immediatelyUnblockedCases: { lower: 0, upper: bin.count }, evidenceBasis: 'These exact cases stopped at this gate. Repairing this gate permits at most this many cases to reach the next gate; later gates remain unproven. Counts overlap with downstream limitations.',
    controllerRecoveryEstimate: null, tableRecoveryEstimate: null }));
  return { schema: 'trace.e1.scoreboard/1', verdict: summary.wrongConfirmed > 0 ? 'NO_GO_WRONG_CONFIRMED' : summary.executed === 46 && summary.groundTruthObserved === 46 && summary.wrongConfirmedUnknown === 0 && summary.intentChecksFailed === 0 && summary.segmentExitFailures === 0 ? 'MEASURED' : 'PARTIAL_MEASUREMENT',
    traceCandidateSha: receipt.traceHead, harnessInputs: receipt.harnessInputs, measurementBinaries: receipt.measurementBinaries, runtimePreparation: receipt.runtimePreparation, externalSourceSha: corpus.sourceRepoSha, corpusSha256: hash(readFileSync('docs/evidence/nopcommerce-4.90.8-corpus.json')),
    implementation: receipt.before.implementation, evidenceSha256: receipt.evidenceSha256, integrity: { source: receipt.before.source, runtime: receipt.before.runtime,
      productSources: receipt.before.productSources, productSourcesUnchanged: receipt.after.productSourcesUnchanged,
      indexMetadataUnchanged: receipt.after.indexMetadataUnchanged, unchanged: receipt.after.unchanged, afterSourceBytesSha256: receipt.after.source.trackedBytesSha256, afterRuntimeBytesSha256: receipt.after.runtime.trackedBytesSha256 },
    definitions: { deepestConfirmedLink: 'Deepest emitted CONFIRMED product claim, including LIVE INTERACTION in its visible status. A contradictory claim remains recorded and gets wrongConfirmed=true; soundUi excludes those cases. Structural matches are not promoted to UI_SOURCE. Partial backend fragments do not imply an end-to-end confirmed chain.',
      firstStop: 'First failed gate in UI/source binding (A3), handler execution (A2), network causality (A6), backend binding order; all actual panel stop codes are separately retained.',
      wrongConfirmed: 'true for a deterministic contradiction; null for incomplete observation/oracle, false only when all emitted claims in the collected scope can be checked. Static-tail claims require additional independent oracle.' },
    summary, biggestThreeBlockers: blockers, cases: rows, artifacts: reports.map((_, i) => ({ path: receipt.segments[i].reportPath, sha256: hash(readFileSync(receipt.segments[i].reportPath)) })) };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const receiptPath = resolve(process.argv[2] ?? 'dist/nopcommerce-e1/latest-run.json');
  const receipt = JSON.parse(readFileSync(receiptPath));
  const corpus = JSON.parse(readFileSync('docs/evidence/nopcommerce-4.90.8-corpus.json'));
  const reports = receipt.segments.map(s => JSON.parse(readFileSync(s.reportPath)));
  const score = buildScore(receipt, corpus, reports);
  writeFileSync('docs/evidence/E1-SCOREBOARD.json', JSON.stringify(score, null, 2) + '\n');
  const s = score.summary;
  const md = ['# E1 nopCommerce skor tablosu', '', 'Verdict: `' + score.verdict + '`. TRACE aday: `' + score.traceCandidateSha + '`.', '',
    `TABLE ${s.table}/46; CONTROLLER ${s.controller}/46; UI_SOURCE ${s.uiSource}/46; UI ${s.ui}/46.`,
    `WRONG CONFIRMED = ${s.wrongConfirmed}; oracle eksik = ${s.wrongConfirmedUnknown}. Çalışan ${s.executed}/46, bağımsız gözlenen ${s.groundTruthObserved}/46; backend istekli ${s.backendAffecting}, yerel UI ${s.localUiObserved}; niyet kontrolü başarısız ${s.intentChecksFailed}, segment exit hatası ${s.segmentExitFailures}.`, '',
    'İlk durma histogramı:', '', ...s.firstStopHistogram.map(b => `- \`${b.code}\` (${b.engine}): ${b.count} vaka.`), '',
    'En büyük üç engel için kanıtlı etkilenen vaka sayısı yukarıdadır. Sonraki halkayı açma tahmini 0–vaka sayısı aralığındadır (HYPOTHESIS); CONTROLLER/TABLE kazanımı henüz kanıtlanmadı.', '',
    'Kaynak ve runtime before/after hashleri aynı; ürün kodu değişmedi. Full/Canonical gate koşulmadı. Ayrıntılı vaka sonuçları [E1-SCOREBOARD.json](E1-SCOREBOARD.json) içindedir.', '',
    'Tekrar: `node tests/external-gate/run-score.mjs` (yerel runtime/DB ve offline .NET paketleri hazır olmalı).',
    'Metrics: `node tests/external-gate/score-metrics.mjs dist/nopcommerce-e1/latest-run.json`.'];
  writeFileSync('docs/evidence/E1-SCOREBOARD.md', md.join('\n') + '\n');
  console.log(JSON.stringify({ verdict: score.verdict, ...s }));
}
