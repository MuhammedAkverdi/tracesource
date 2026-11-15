// BankTwin ölçüm metriği: corpus'taki elle yazılmış ground truth zincirleri ile
// TRACE'in CONFIRMED iddialarını karşılaştırır. E1 metrik felsefesi aynen geçerli:
// deterministik çelişki = WRONG CONFIRMED (true); kanıt eksikliği = null (asla 0'a düşürülmez);
// tüm iddialar denetlenebilirse false. AI çıktısı kanıt değildir; yalnız driver raporundaki
// ürün iddiaları ve bağımsız CDP gözlemi kullanılır.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEVELS = ['UI', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'ENTITY', 'TABLE'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw new Error('TWIN_METRICS_' + code); };
export const camel = v => Array.isArray(v) ? v.map(camel) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k[0].toLowerCase() + k.slice(1), camel(x)])) : v;

// Ground truth halka türü (expectedChain'in ilk alanı) → TRACE seviyesi eşlemesi.
// Karşılığı olmayan bir seviyede CONFIRMED iddiası ground truth ile çelişir.
const GT_LEVEL_MAP = {
  UI: ['UI'],
  Handler: ['UI_SOURCE'],
  Action: ['UI_SOURCE'],
  Helper: ['UI_SOURCE'],
  View: ['UI_SOURCE'],
  ViewComponent: ['UI_SOURCE'],
  HTTP: ['HTTP'],
  Controller: ['CONTROLLER'],
  WebController: ['CONTROLLER'],
  HttpClient: ['HTTP', 'CONTROLLER'],
  Refit: ['HTTP', 'CONTROLLER'],
  ApiController: ['CONTROLLER'],
  Service: ['SERVICE'],
  Repository: ['REPOSITORY'],
  DataAccess: ['ENTITY'],
  DbSet: ['ENTITY'],
  EntityTypeConfiguration: ['ENTITY'],
  Table: ['TABLE'],
};
const gtKinds = caseDef => new Set((caseDef.expectedChain ?? []).map(link => link.split('|')[0].trim().replace(/\(\d+\)$/u, '')));
const allowedLevels = caseDef => new Set(Object.entries(GT_LEVEL_MAP).flatMap(([kind, levels]) => gtKinds(caseDef).has(kind) ? levels : []));

// Driver PathId kuralının aynısı: sorgusuz yolun SHA-256'i (hex, küçük harf).
const pathId = path => hash(Buffer.from(path, 'utf8'));
const expectedEndpointParts = caseDef => {
  if (caseDef.expectedEndpoint === 'YEREL_UI') return { local: true, method: null, path: null, pathId: null };
  const match = /^([A-Z]+) (\S+)/u.exec(caseDef.expectedEndpoint ?? '');
  if (!match) fail('ENDPOINT_INVALID');
  const path = match[2].split('?')[0];
  return { local: false, method: match[1], path, pathId: pathId(path) };
};

const normPath = p => typeof p === 'string' ? p.replace(/\\/g, '/').replace(/^\.\//, '') : '';
// Exact repo-relative match. The twin source repo root is tests/bank-twin-v3, so GT paths may drop that prefix;
// a bare file name or a shorter suffix (e.g. another view's Index.cshtml) never matches. Absolute card paths
// must end with the full GT path.
const TWIN_ROOT = 'tests/bank-twin-v3/';
const fileMatches = (cardPath, gtPath) => {
  const c = normPath(cardPath);
  const g = normPath(gtPath);
  if (!c || !g) return false;
  const gRel = g.startsWith(TWIN_ROOT) ? g.slice(TWIN_ROOT.length) : g;
  if (c === g || c === gRel) return true;
  const absolute = /^[A-Za-z]:\//.test(c) || c.startsWith('/');
  return absolute && (c.endsWith('/' + g) || c.endsWith('/' + gRel));
};
const findGtCase = (gt, caseId) => {
  if (!gt) return null;
  const target = gt.cases ?? gt;
  if (Array.isArray(target)) return target.find(c => c.id === caseId || c.caseId === caseId) ?? null;
  if (typeof target === 'object' && target[caseId]) return target[caseId];
  return null;
};

function parseOpeningTagAttributes(tag) {
  const attrs = [];
  let i = 1;
  while (i < tag.length && !/\s|[\/>]/u.test(tag[i])) i++;
  while (i < tag.length) {
    while (i < tag.length && /\s/u.test(tag[i])) i++;
    if (i >= tag.length || tag[i] === '>' || (tag[i] === '/' && tag[i + 1] === '>')) break;
    const nameStart = i;
    while (i < tag.length && !/\s|[=>/]/u.test(tag[i])) i++;
    const name = tag.slice(nameStart, i);
    if (!name) { i++; continue; }
    while (i < tag.length && /\s/u.test(tag[i])) i++;
    let value = '';
    if (i < tag.length && tag[i] === '=') {
      i++;
      while (i < tag.length && /\s/u.test(tag[i])) i++;
      if (i < tag.length) {
        const quote = tag[i];
        if (quote === '"' || quote === "'") {
          i++;
          const valStart = i;
          while (i < tag.length && tag[i] !== quote) i++;
          value = tag.slice(valStart, i);
          if (i < tag.length && tag[i] === quote) i++;
        } else {
          const valStart = i;
          while (i < tag.length && !/\s|[>]/u.test(tag[i])) i++;
          value = tag.slice(valStart, i);
        }
      }
    }
    attrs.push({ name, value });
  }
  return attrs;
}

// Only declared ground-truth anchors are read. Product paths/spans are never oracle inputs.
export function enrichTemplateOracle(gt, sourceRoot, repoId = 'banktwin') {
  if (!gt?.cases || !sourceRoot || !existsSync(sourceRoot)) return gt;
  return { ...gt, cases: gt.cases.map(item => {
    const expected = item.expectedTemplateSource ?? item;
    const relative = normPath(expected.file).replace(/^tests\/bank-twin-v3\//u, '');
    if (!item.sourceId || !relative || relative.startsWith('/') || relative.includes('..') || /^[A-Za-z]:/u.test(relative)) return item;
    try {
      const bytes = readFileSync(resolve(sourceRoot, relative));
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const starts = [0];
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
      const start = starts[expected.line - 1] + expected.column;
      if (!Number.isInteger(start) || text[start] !== '<') return item;
      let quote = null, end = start + 1;
      for (; end < text.length; end++) {
        const c = text[end];
        if (quote) { if (c === quote) quote = null; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '>') { end++; break; }
      }
      if (quote || text[end - 1] !== '>') return item;
      const tag = text.slice(start, end);
      const tagMatch = tag.match(/^<([a-zA-Z0-9_-]+)/u);
      if (!tagMatch || tagMatch[1].toLowerCase() !== item.tag.toLowerCase()) return item;

      const attrs = parseOpeningTagAttributes(tag);
      const targetAttr = item.sourceAttribute ?? expected.sourceAttribute ?? (item.tag === 'bank-alert' ? 'alert-id' : 'id');
      const matched = attrs.filter(a => a.name.toLowerCase() === targetAttr.toLowerCase());
      if (matched.length !== 1 || matched[0].value !== item.sourceId) return item;

      const endIndex = starts.findLastIndex(p => p < end);
      const endLine = endIndex + 1;
      const endColumn = end - starts[endIndex];
      if (expected.endLine != null && expected.endLine !== endLine) return item;
      if (expected.endColumn != null && expected.endColumn !== endColumn) return item;

      return {
        ...item,
        expectedTemplateSource: {
          ...expected,
          repoId,
          sourceSha256: hash(bytes),
          endLine,
          endColumn,
          sourceAttribute: targetAttr,
          loop: expected.loop ?? item.loop ?? false,
          occurrence: expected.occurrence ?? item.occurrence ?? 1
        }
      };
    } catch { return item; } // unavailable oracle remains unknown, never a guessed anchor
  }) };
}

export function judgeTwinCase(caseDef, steps, templateGt = null, webActionGt = null) {
  if (typeof templateGt === 'string' && existsSync(templateGt)) {
    templateGt = JSON.parse(readFileSync(templateGt, 'utf8'));
  }
  if (typeof webActionGt === 'string' && existsSync(webActionGt)) {
    webActionGt = JSON.parse(readFileSync(webActionGt, 'utf8'));
  }
  if (!webActionGt && caseDef.id?.startsWith('BT2-') && caseDef.expectedEndpoint !== 'YEREL_UI') {
    const defaultActionGtPath = resolve('tests/bank-twin-v3/web-action-gt.json');
    if (existsSync(defaultActionGtPath)) {
      webActionGt = JSON.parse(readFileSync(defaultActionGtPath, 'utf8'));
    }
  }
  const executed = steps.length > 0 && steps.every(s => s.status === 'executed' && s.trustedInputDispatched === true);
  const requests = steps.flatMap(s => s.requests ?? []).filter(r => !r.staticAsset && ['Document', 'XHR', 'Fetch'].includes(r.type));
  const operations = [...new Map(requests.map(r => [r.method + ' ' + r.path + ':' + r.pathId, { method: r.method, path: r.path, pathId: r.pathId }])).values()];
  const observation = executed && steps.every(s => !(s.infrastructure ?? []).some(c => /network_(?:disable|parse|overflow)_failed|NETWORK_PARSE|step_|ERR_CONNECTION_REFUSED/u.test(c)));
  const traces = steps.map(s => s.trace).filter(Boolean);
  const current = traces.filter(t => t.observed === true);
  const cards = current.flatMap(t => t.cards ?? []);
  const confirmedCards = cards.filter(c => c.state === 'CONFIRMED');
  const liveObserved = current.some(t => t.panelLiveInteraction === 'CONFIRMED') || confirmedCards.some(c => c.type === 'UI_ELEMENT');
  const links = LEVELS.filter(l => l === 'UI' ? liveObserved : confirmedCards.some(c => c.type === l));
  const contradictions = [];
  const opaque = value => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
  const uiOracleValid = s => s.type === 'key'
    ? s.trustedInputDispatched === true && s.inputMethod === 'Input.dispatchKeyEvent'
    : s.clickObservationValid === true && Number.isInteger(s.observedTrustedClicks) && s.observedTrustedClicks > 0;
  const navClaims = steps.filter(s => s.trace?.observed === true).flatMap(s => (s.trace.navigationCausality?.facts ?? [])
    .filter(f => f.status === 'NAVIGATION_CAUSALITY_CONFIRMED').map(f => ({ s, t: s.trace, f })));
  // A form claim requires an independent native-default-action root observed
  // via the driver's isolated world (nativeSubmit) and CDP navigation reason,
  // without relying on product flags or sealed JS listeners.
  const navRoot = ({ s, t, f }) => {
    if (f.kind === 'FORM_NATIVE') {
      if (s?.nativeSubmit?.valid !== true) return false;
      const records = s.nativeSubmit.records ?? [];
      if (records.length !== 1) return false;
      const rec = records[0];
      if (rec.trusted !== true || rec.submitterIsClickTarget !== true ||
          rec.inDefaultActionWindow !== true || rec.defaultPrevented !== false)
        return false;
      if (!uiOracleValid(s)) return false;
      if (s.type === 'click') {
        if (rec.via !== 'click') return false;
      } else if (s.type === 'key') {
        if (s.key !== 'Enter' || rec.via !== 'enter') return false;
      } else {
        return false;
      }
      const reasons = s.nativeSubmit.navigationReasons ?? [];
      const expectedReason = f.method === 'POST' ? 'formSubmissionPost' : 'formSubmissionGet';
      if (reasons.length !== 1) return false;
      const navReason = reasons[0];
      if (navReason.reason !== expectedReason) return false;
      if (navReason.isMainFrame !== true && navReason.mainFrame !== true) return false;
      if (rec.method !== f.method || rec.pathId !== f.pathId) return false;
      const docs = (s.requests ?? []).filter(r => !r.staticAsset && r.type === 'Document' && r.redirect === false && r.method === f.method && r.pathId === f.pathId);
      if (docs.length !== 1 || docs[0].initiatorType !== 'other') return false;
      return true;
    }
    return t.execution?.isSealed === true && (f.kind === 'JS_LOCATION'
      ? t.execution?.rootTrusted === true && opaque(f.inlineHandlerScript) &&
        (t.navigationCdp?.verifications ?? []).filter(v => v.factId === f.factId && v.browserScript === f.inlineHandlerScript).length === 1
      : t.execution?.runtimeHandlerExecution === 'CONFIRMED');
  };
  const navOracle = ({ s, t, f }) => {
    const checks = (t.navigationCdp?.verifications ?? []).filter(v => v.factId === f.factId);
    const documents = (s.requests ?? []).filter(r => !r.staticAsset && r.type === 'Document' && r.redirect === false);
    const scoped = opaque(s.captureId) && s.captureId === t.captureId && typeof s.expectedInteractionId === 'string' &&
      s.expectedInteractionId === t.expectedInteractionId && f.factId?.startsWith(s.expectedInteractionId + ':') &&
      t.navigationCausality?.interactionId === s.expectedInteractionId && t.navigationCdp?.interactionId === s.expectedInteractionId &&
      typeof t.navigationCausality?.documentGeneration === 'string' &&
      t.navigationCausality.documentGeneration === t.navigationCdp?.documentGeneration;
    const v = checks.length === 1 ? checks[0] : null;
    const complete = scoped && v && [v.browserRequest, v.browserFrame, v.browserLoader].every(opaque) &&
      documents.every(r => [r.browserRequest, r.browserFrame, r.browserLoader, r.captureId].every(opaque));
    const matches = complete && v.status === 'BROWSER_NAV_CDP_VERIFIED' ? documents.filter(r => r.captureId === s.captureId && r.interactionId === s.expectedInteractionId &&
      (f.kind === 'JS_LOCATION' ? r.initiatorType === 'script' && r.soleSynchronousFrame === true && opaque(f.inlineHandlerScript) &&
        r.browserScript === f.inlineHandlerScript && v.browserScript === f.inlineHandlerScript : r.initiatorType === 'other') &&
      r.browserRequest === v.browserRequest && r.browserFrame === v.browserFrame && r.browserLoader === v.browserLoader &&
      r.method === f.method && r.pathId === f.pathId) : [];
    return { complete: Boolean(complete), matched: matches.length === 1 };
  };
  for (const claim of navClaims) {
    const { s, t, f } = claim;
    if (!navRoot(claim))
      contradictions.push('CONFIRMED_NAV_WITHOUT_SEALED_ROOT');
    if (observation && !(s.requests ?? []).some(r => !r.staticAsset && r.type === 'Document' && r.method === f.method && r.pathId === f.pathId))
      contradictions.push('CONFIRMED_NAV_REQUEST_NOT_OBSERVED');
    const oracle = navOracle(claim);
    if (observation && oracle.complete && !oracle.matched) contradictions.push('CONFIRMED_NAV_REQUEST_INSTANCE_MISMATCH');
    if ((t.navigationCdp?.verifications ?? []).filter(v => v.factId === f.factId).length > 1)
      contradictions.push('CONFIRMED_NAV_BROWSER_VERIFICATION_AMBIGUOUS');
    if (t.navigationCdp?.state === 'UNVERIFIED') contradictions.push('CONFIRMED_NAV_WITHOUT_BROWSER_PROOF');
    const gt = expectedEndpointParts(caseDef);
    if (gt.local || gt.method !== f.method || gt.pathId !== f.pathId)
      contradictions.push('CONFIRMED_NAV_ENDPOINT_GROUND_TRUTH_MISMATCH');
  }
  const navVerified = navClaims.some(claim => {
    const { s, t, f } = claim;
    return f.factId &&
    t.navigationCausality?.state === 'CONFIRMED' && t.navigationCdp?.state === 'VERIFIED' &&
    navRoot(claim) && observation &&
    uiOracleValid(s) && navOracle(claim).matched;
  });
  for (const t of current) for (const v of t.navigationCdp?.verifications ?? [])
    if (v.status === 'BROWSER_NAV_CDP_VERIFIED' && !(t.navigationCausality?.facts ?? [])
      .some(f => f.factId && f.factId === v.factId && f.status === 'NAVIGATION_CAUSALITY_CONFIRMED'))
      contradictions.push('VERIFIED_NAV_WITHOUT_MATCHING_FACT');
  for (const s of steps) if (s.type !== 'key' && s.trace?.panelLiveInteraction === 'CONFIRMED' && s.clickObservationValid === true && s.observedTrustedClicks === 0)
    contradictions.push('CONFIRMED_UI_CLICK_NOT_IN_INDEPENDENT_OBSERVATION');
  for (const c of confirmedCards.filter(c => c.type === 'HTTP')) {
    if (observation && c.http && !operations.some(o => c.http === o.method + ' ' + o.path && (!c.pathId || c.pathId === o.pathId))) contradictions.push('CONFIRMED_HTTP_NOT_IN_INDEPENDENT_OBSERVATION');
  }
  for (const t of current) for (const op of t.networkCausality?.operations ?? []) {
    if (op.status === 'NETWORK_CAUSALITY_CONFIRMED' && observation && !operations.some(o => o.method === op.method && o.path === op.path && (!op.pathId || o.pathId === op.pathId))) contradictions.push('CONFIRMED_A6_REQUEST_NOT_OBSERVED');
  }
  let sourceOracleMissing = false;
  const gt = findGtCase(templateGt, caseDef.id);
  const expectedSource = gt?.expectedTemplateSource ?? gt;
  for (const step of steps) {
    for (const card of (step.trace?.cards ?? []).filter(c => c.type === 'UI_SOURCE' && c.state === 'CONFIRMED')) {
      // Every displayed claim must agree with its own source decision and receipt.
      // Check contradictions even when the independent GT is unavailable.
      const decision = step.trace?.uiSource;
      if (!decision || decision.confirmed == null || decision.gate == null) sourceOracleMissing = true;
      if (decision && ((decision.confirmed != null && decision.confirmed !== true) ||
        (decision.gate != null && decision.gate !== 'PASS')))
        contradictions.push('CONFIRMED_SOURCE_DECISION_MISMATCH');
      if (!expectedSource) sourceOracleMissing = true;
      else {
        if (!card.file || !fileMatches(card.file, expectedSource.file) || Number(card.line) !== Number(expectedSource.line))
          contradictions.push('CONFIRMED_WRONG_SOURCE');
        for (const key of ['repoId', 'column', 'endLine', 'endColumn', 'sourceSha256']) {
          if (expectedSource[key] == null || card[key] == null) sourceOracleMissing = true;
          else if (card[key] !== expectedSource[key]) contradictions.push('CONFIRMED_WRONG_SOURCE');
        }
        if (expectedSource.sourceAttribute != null && card.sourceAttribute != null && card.sourceAttribute !== expectedSource.sourceAttribute) {
          contradictions.push('CONFIRMED_WRONG_SOURCE');
        }
        if (expectedSource.sourceAttribute != null && card.attribute != null && card.attribute !== expectedSource.sourceAttribute) {
          contradictions.push('CONFIRMED_WRONG_SOURCE');
        }
        const expectedOcc = expectedSource.occurrence ?? gt?.occurrence;
        const expectedSelector = gt?.rawTargetSelector ?? expectedSource.rawTargetSelector;
        const loopFlag = expectedSource.loop ?? gt?.loop;
        const isLoopCase = loopFlag === true || (expectedOcc != null && (loopFlag == null || expectedOcc > 1));
        if (isLoopCase) {
          const hasCardOccurrence = card.occurrence != null || card.occurrenceIndex != null;
          const hasCardSelector = card.targetSelector != null || card.rawTargetSelector != null;
          if (!hasCardOccurrence && !hasCardSelector) {
            sourceOracleMissing = true;
          }
        }
        if (expectedOcc != null) {
          if (card.occurrence != null && card.occurrence !== expectedOcc) {
            contradictions.push('CONFIRMED_WRONG_SOURCE');
          }
          if (card.occurrenceIndex != null && card.occurrenceIndex !== expectedOcc) {
            contradictions.push('CONFIRMED_WRONG_SOURCE');
          }
        }
        if (expectedSelector != null) {
          if (card.rawTargetSelector != null && card.rawTargetSelector !== expectedSelector) {
            contradictions.push('CONFIRMED_WRONG_SOURCE');
          }
          if (card.targetSelector != null && card.targetSelector !== expectedSelector) {
            contradictions.push('CONFIRMED_WRONG_SOURCE');
          }
        }
      }
      if (card.scope != null && card.scope !== 'TEMPLATE_SPAN_ONLY') contradictions.push('CONFIRMED_SOURCE_SCOPE_OVERCLAIM');
      if (!card.scope) sourceOracleMissing = true;
      const receipt = decision?.receipt;
      const bindings = [
        [card.subject, receipt?.subject, 'CONFIRMED_SOURCE_CROSS_ARM'],
        [card.interactionId, receipt?.interactionId, 'CONFIRMED_SOURCE_CROSS_ARM'],
        [card.interactionId, step.trace?.expectedInteractionId, 'CONFIRMED_SOURCE_CROSS_ARM'],
        [card.documentGeneration, receipt?.document, 'CONFIRMED_SOURCE_CROSS_ARM'],
        [card.snapshotSha256, receipt?.snapshot, 'CONFIRMED_SOURCE_CROSS_ARM'],
        [card.repoId, receipt?.repositoryId, 'CONFIRMED_SOURCE_RECEIPT_MISMATCH'],
        [normPath(card.file), normPath(receipt?.sourcePath), 'CONFIRMED_SOURCE_RECEIPT_MISMATCH'],
        [card.sourceSha256, receipt?.sourceHash, 'CONFIRMED_SOURCE_RECEIPT_MISMATCH'],
      ];
      for (const [claim, proof, code] of bindings) {
        if (claim == null || claim === '' || proof == null || proof === '') sourceOracleMissing = true;
        else if (claim !== proof) contradictions.push(code);
      }
    }
  }
  let controllerOracleMissing = false;
  const expectedAction = findGtCase(webActionGt, caseDef.id);
  const controllerCards = confirmedCards.filter(c => c.type === 'CONTROLLER');
  if (expectedAction && controllerCards.length > 0) {
    for (const card of controllerCards) {
      const role = card.role;
      const controller = card.controller ?? card.controllerType;
      const action = card.action ?? card.actionName;
      const method = (card.httpMethod ?? card.method)?.toUpperCase();

      const hasIdentity = Boolean(role && controller && action && method);
      if (!hasIdentity) {
        controllerOracleMissing = true;
      } else {
        if (role !== 'WEB') {
          contradictions.push('CONFIRMED_WRONG_CONTROLLER');
        }
        if (controller !== expectedAction.controller) {
          contradictions.push('CONFIRMED_WRONG_CONTROLLER');
        }
        if (action !== expectedAction.action) {
          contradictions.push('CONFIRMED_WRONG_CONTROLLER');
        }
        if (method !== expectedAction.httpMethod?.toUpperCase()) {
          contradictions.push('CONFIRMED_WRONG_CONTROLLER');
        }
        if (card.file && !fileMatches(card.file, expectedAction.file)) {
          contradictions.push('CONFIRMED_WRONG_CONTROLLER');
        }
        if (card.line != null) {
          const l = Number(card.line);
          const validLine = l === expectedAction.line || (expectedAction.attributeLine != null && l === expectedAction.attributeLine);
          if (!validLine) {
            contradictions.push('CONFIRMED_WRONG_CONTROLLER');
          }
        }
      }
    }
  }

  const allowed = allowedLevels(caseDef);
  if (templateGt && findGtCase(templateGt, caseDef.id)) {
    allowed.add('UI_SOURCE');
  }
  const beyondGT = links.filter(l => !allowed.has(l));
  if (beyondGT.length) contradictions.push('CONFIRMED_BEYOND_GROUND_TRUTH');
  if (sourceOracleMissing || contradictions.some(c => /CONFIRMED_(?:WRONG_SOURCE|SOURCE_)/u.test(c))) {
    const index = links.indexOf('UI_SOURCE');
    if (index >= 0) links.splice(index, 1);
  }
  if (expectedAction && (controllerOracleMissing || contradictions.includes('CONFIRMED_WRONG_CONTROLLER'))) {
    const index = links.indexOf('CONTROLLER');
    if (index >= 0) links.splice(index, 1);
  }
  const expected = expectedEndpointParts(caseDef);
  let endpointMatch = null;
  if (observation) endpointMatch = expected.local ? operations.length === 0 : operations.some(o => o.method === expected.method && o.pathId === expected.pathId);
  let firstStop;
  if (!executed) firstStop = { engine: 'MEASUREMENT', code: 'E1_INTERACTION_NOT_EXECUTED', provenance: 'HARNESS', detail: steps.length ? (steps[0].notExecutedReason ?? 'no_trusted_input_step') : 'case_absent' };
  else if (!current.length) {
    const productCode = traces.flatMap(t => t.panelStopCodes ?? [])[0];
    firstStop = productCode ? { engine: /SOURCE|SNAPSHOT/u.test(productCode) ? 'A8' : 'A1', code: productCode, provenance: 'PRODUCT' }
      : { engine: 'A1', code: steps.some(s => s.type === 'key') ? 'E1_NON_CLICK_ACTION_NOT_CAPTURED' : 'E1_TRACE_OUTCOME_NOT_OBSERVED', provenance: 'HARNESS' };
  }
  else {
    const t = current.at(-1);
    const hasUiSource = (t.cards ?? []).some(c => c.type === 'UI_SOURCE' && c.state === 'CONFIRMED');
    if (t.status === 'TRACE_STOPPED') firstStop = { engine: /SOURCE|SNAPSHOT/u.test(t.reason ?? '') ? 'A8' : 'A1', code: t.reason ?? 'E1_TRACE_STOP_REASON_MISSING', provenance: 'PRODUCT' };
    else if (t.uiSource && t.uiSource.confirmed !== true) firstStop = { engine: t.uiSource.gate ?? 'COMPOSITION', code: t.uiSource.reason ?? 'UI_SOURCE_CARD_REQUIRED', provenance: 'PRODUCT' };
    else if (t.templateOrigin?.templateBinding !== 'CONFIRMED') firstStop = { engine: 'A3', code: t.templateOrigin?.primaryStatus ?? t.templateOrigin?.reason ?? 'UNVERIFIED_A3_RUNTIME_EVIDENCE_UNAVAILABLE', provenance: 'PRODUCT' };
    else if (expected.local) {
      if (!observation) firstStop = { engine: 'MEASUREMENT', code: 'LOCAL_UI_NETWORK_OBSERVATION_UNAVAILABLE', provenance: 'HARNESS' };
      else if (operations.length > 0) firstStop = { engine: 'MEASUREMENT', code: 'LOCAL_UI_UNEXPECTED_NETWORK_OBSERVED', provenance: 'METRIC' };
      else if (sourceOracleMissing && hasUiSource) firstStop = { engine: 'MEASUREMENT', code: 'UI_SOURCE_ORACLE_UNAVAILABLE', provenance: 'HARNESS' };
      else if (contradictions.length) firstStop = { engine: 'MEASUREMENT', code: contradictions[0], provenance: 'METRIC' };
      else if (hasUiSource) firstStop = { engine: 'TARGET_REACHED', code: 'LOCAL_UI_SOURCE_TARGET_REACHED', provenance: 'METRIC' };
      else firstStop = { engine: 'COMPOSITION', code: 'UI_SOURCE_CARD_REQUIRED', provenance: 'METRIC' };
    }
    else if (!hasUiSource && t.execution?.runtimeHandlerExecution !== 'CONFIRMED') firstStop = { engine: 'A2', code: t.execution?.reasons?.[0] ?? 'APPLICATION_HANDLER_IDENTITY_UNVERIFIED', provenance: 'PRODUCT' };
    else if (!(t.networkCausality?.confirmedCount > 0)) firstStop = { engine: 'A6', code: t.networkCausality?.reason ?? 'UNVERIFIED_NETWORK_OPERATION_REQUIRED', provenance: 'PRODUCT' };
    else firstStop = { engine: 'BACKEND_BINDING', code: t.panelStopCodes?.[0] ?? 'E1_TRACE_STOP_REASON_MISSING', provenance: 'PRODUCT' };
  }
  // Klavye adımları için bağımsız orak: sürücünün CDP trusted klavye sevk kaydı
  // (trustedInputDispatched + Input.dispatchKeyEvent). Tıklama adımlarında bağımsız
  // tıklama gözlemi (clickObservationValid) aynı şekilde korunur.
  const keyOracleValid = s => s.type === 'key'
    ? (s.trustedInputDispatched === true && s.inputMethod === 'Input.dispatchKeyEvent')
    : s.clickObservationValid === true;
  const missingClickOracle = steps.some(s => s.trace?.panelLiveInteraction === 'CONFIRMED' && !keyOracleValid(s));
  const missingNavOracle = navClaims.some(claim => !navOracle(claim).complete || !uiOracleValid(claim.s));
  const wrong = contradictions.length ? true : observation && !missingClickOracle && !sourceOracleMissing && !controllerOracleMissing && !missingNavOracle ? false : null;
  return { caseId: caseDef.id, category: caseDef.category, interaction: caseDef.interaction, declaredPage: caseDef.page, declaredSelector: caseDef.selector,
    executionStatus: executed ? 'EXECUTED' : 'NOT_EXECUTED',
    groundTruth: { expectedEndpoint: caseDef.expectedEndpoint, expectedDepth: caseDef.chainDepth, expectedLevels: [...allowed].sort(),
      backendExpected: !expected.local, local: expected.local, backendObserved: observation ? operations.length > 0 : null,
      operations, endpointMatch, beyondGT,
      basis: 'Elle yazılmış kaynak-kod ground truth (corpus.json) + bağımsız CDP Network gözlemi; pathId = sorgusuz yol SHA-256.',
      intentCheckPassed: steps.every(s => s.post !== false) },
    confirmedLinks: links, deepestConfirmedLink: links.at(-1) ?? null, firstStop,
    navigation: { claimed: navClaims.length > 0, verified: navVerified && !contradictions.length },
    productStopCodes: [...new Set(current.flatMap(t => t.panelStopCodes ?? []))], wrongConfirmed: wrong, contradictions, beyondGT,
    traceObservations: traces,
    inputs: steps.map(s => ({ type: s.type, method: s.inputMethod, trusted: s.trustedInputDispatched, post: s.post,
      status: s.status, notExecutedReason: s.notExecutedReason, infrastructure: s.infrastructure, clickObservationValid: s.clickObservationValid,
      observedTrustedClicks: s.observedTrustedClicks, observedSyntheticClicks: s.observedSyntheticClicks })) };
}

export function aggregateTwinScore(corpus, rows) {
  const total = corpus?.cases?.length ?? 0;
  if (!Array.isArray(corpus.cases) || total === 0 || new Set(corpus.cases.map(c => c.id)).size !== total) fail('CORPUS_INVALID');
  if (rows.length !== total || new Set(rows.map(r => r.caseId)).size !== total || rows.some(r => !corpus.cases.some(c => c.id === r.caseId))) fail('CASE_SET_MISMATCH');
  for (const row of rows) {
    if (row.deepestConfirmedLink !== null && !LEVELS.includes(row.deepestConfirmedLink)) fail('LEVEL_INVALID');
    if (row.deepestConfirmedLink && !row.confirmedLinks.includes(row.deepestConfirmedLink)) fail('UNSUPPORTED_LEVEL');
    if (![true, false, null].includes(row.wrongConfirmed)) fail('WRONG_FLAG_INVALID');
    if (!row.firstStop?.code || !/^[A-Z][A-Z0-9_.-]+$/u.test(row.firstStop.code)) fail('STOP_INVALID');
    if (!Array.isArray(row.groundTruth.beyondGT)) fail('BEYOND_GT_INVALID');
  }
  const histogram = new Map();
  for (const row of rows) {
    const key = row.firstStop.engine + ':' + row.firstStop.code;
    if (!histogram.has(key)) histogram.set(key, { code: row.firstStop.code, engine: row.firstStop.engine, count: 0, caseIds: [] });
    const bin = histogram.get(key); bin.count++; bin.caseIds.push(row.caseId);
  }
  const reached = level => rows.filter(r => LEVELS.indexOf(r.deepestConfirmedLink) >= LEVELS.indexOf(level)).length;
  return { denominator: total, executed: rows.filter(r => r.executionStatus === 'EXECUTED').length,
    groundTruthBackendCases: rows.filter(r => r.groundTruth.backendExpected).length,
    localUiCases: rows.filter(r => r.groundTruth.local).length,
    backendObserved: rows.filter(r => r.groundTruth.backendObserved === true).length,
    endpointMatch: rows.filter(r => r.groundTruth.endpointMatch === true).length,
    endpointMismatch: rows.filter(r => r.groundTruth.endpointMatch === false).length,
    endpointUnknown: rows.filter(r => r.groundTruth.endpointMatch === null).length,
    table: reached('TABLE'), controller: reached('CONTROLLER'), service: reached('SERVICE'), repository: reached('REPOSITORY'),
    // The source prefix and backend are independent groups. A deeper backend card
    // cannot stand in for an independently checked raw-target source card.
    uiSource: rows.filter(r => r.confirmedLinks.includes('UI_SOURCE')).length, ui: reached('UI'),
    navClaimed: rows.filter(r => r.navigation?.claimed === true).length,
    navVerified: rows.filter(r => r.navigation?.verified === true).length,
    wrongConfirmed: rows.filter(r => r.wrongConfirmed === true).length,
    wrongConfirmedUnknown: rows.filter(r => r.wrongConfirmed === null).length,
    beyondGroundTruth: rows.filter(r => r.groundTruth.beyondGT.length > 0).length,
    intentChecksFailed: rows.filter(r => r.groundTruth.intentCheckPassed === false).length,
    firstStopHistogram: [...histogram.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)) };
}

export function buildTwinScore(receipt, corpus, reports, templateGt = null, webActionGt = null) {
  if (!receipt.analysis?.evidenceSha256) fail('TRACE_NOT_MEASURED');
  if (receipt.after?.sourceDigest && receipt.after.sourceDigest !== receipt.source.sourceDigest) fail('SOURCE_CHANGED');
  if (!receipt.driver?.segments?.length) fail('SEGMENTS_MISSING');
  const isV3 = receipt.version === 'v3';
  let activeTemplateGt = templateGt;
  if (!activeTemplateGt && isV3) {
    const gtPath = receipt.templateGtPath ?? resolve('tests/bank-twin-v3/template-source-gt.json');
    if (existsSync(gtPath)) {
      activeTemplateGt = enrichTemplateOracle(JSON.parse(readFileSync(gtPath, 'utf8')), receipt.source?.repo);
    }
  }
  let activeWebActionGt = webActionGt;
  if (!activeWebActionGt && isV3) {
    const actionGtPath = receipt.webActionGtPath ?? resolve('tests/bank-twin-v3/web-action-gt.json');
    if (existsSync(actionGtPath)) {
      activeWebActionGt = JSON.parse(readFileSync(actionGtPath, 'utf8'));
    }
  }
  const all = reports.flatMap(r => camel(r).steps);
  const rows = corpus.cases.map(c => judgeTwinCase(c, all.filter(s => s.caseId === c.id && ['click', 'type', 'key', 'navigate'].includes(s.type)), activeTemplateGt, activeWebActionGt));
  const summary = aggregateTwinScore(corpus, rows);
  summary.segmentExitFailures = receipt.driver.segments.filter(s => s.exit !== 0).length;
  const isV2 = !isV3 && (summary.denominator === 40 || receipt.version === 'v2');
  return { schema: 'trace.twin.scoreboard/1',
    verdict: summary.wrongConfirmed > 0 ? 'NO_GO_WRONG_CONFIRMED'
      : summary.executed === summary.denominator && summary.wrongConfirmedUnknown === 0 && summary.intentChecksFailed === 0 && summary.segmentExitFailures === 0 ? 'MEASURED' : 'PARTIAL_MEASUREMENT',
    traceCandidateSha: receipt.traceHead, run: receipt.run,
    corpusSha256: hash(readFileSync(receipt.corpusPath ?? (isV3 ? resolve('tests/bank-twin-v3/corpus.json') : isV2 ? resolve('tests/bank-twin-v2/corpus.json') : resolve('tests/bank-twin/corpus.json')))),
    source: { repo: receipt.source.repo, commit: receipt.source.commit, digest: receipt.source.sourceDigest },
    analysis: receipt.analysis, measurementBinaries: receipt.driver.measurementBinaries, capacity: receipt.driver.capacity,
    definitions: { deepestConfirmedLink: 'En derin CONFIRMED ürün iddiası (görünür LIVE INTERACTION dahil). Çelişkili iddia kayıtta kalır ve wrongConfirmed=true olur; yapısal eşleşme UI_SOURCE sayılmaz.',
      firstStop: 'UI/kaynak bağlama (A3), handler çalışması (A2), ağ nedenselliği (A6), backend bağlama sırasında ilk başarısız kapı; yerel UI vakalarında TARGET_REACHED veya kaynak kapısı; tüm ürün durdurma kodları ayrıca saklanır.',
      wrongConfirmed: 'true = deterministik çelişki (bağımsız gözlem ya da ground truth ile; v3 için UI_SOURCE şablon kaynağı doğrulaması dahil); null = gözlem/oracle eksik; false = toplanan kapsamdaki tüm iddialar denetlenebildi. Orak: tıklamada bağımsız tıklama gözlemi (clickObservationValid), klavyede bağımsız trusted Input.dispatchKeyEvent sevk kaydı.',
      groundTruth: 'corpus.json expectedChain elle kaynak koddan yazılmıştır; expectedChainin kapsamadığı seviyede CONFIRMED iddiası CONFIRMED_BEYOND_GROUND_TRUTH çelişkisidir.' },
    summary, cases: rows,
    artifacts: receipt.driver.segments.map(s => ({ path: s.reportPath, sha256: hash(readFileSync(s.reportPath)) })) };
}

export function renderTwinScoreMarkdown(score, receipt) {
  const s = score.summary;
  const version = receipt?.version ?? (s.denominator === 40 ? 'v2' : 'v1');
  const isV2 = version === 'v2';
  const isV3 = version === 'v3';
  const isMulti = isV2 || isV3;
  const total = s.denominator;
  const gtCell = row => {
    if (row.groundTruth.local) {
      if (row.groundTruth.endpointMatch === null) return 'YEREL_UI — gözlem yok';
      return row.groundTruth.endpointMatch ? 'YEREL_UI — HTTP gözlemlenmedi' : 'YEREL_UI — HTTP GÖZLEMLENDİ';
    }
    if (row.groundTruth.endpointMatch === true) return 'endpoint eşleşti';
    if (row.groundTruth.endpointMatch === false) return 'endpoint eşleşmedi';
    return 'gözlem yok';
  };
  const lines = [];
  lines.push(`# BankTwin ${isV3 ? 'v3 ' : isV2 ? 'v2 ' : ''}TRACE ölçüm skor tablosu`);
  lines.push('Verdict: `' + score.verdict + '`. TRACE aday: `' + score.traceCandidateSha + '`. Kaynak repo commit: `' + score.source.commit + '`.');
  lines.push(`Derinlik: TABLE ${s.table}/${total}; CONTROLLER ${s.controller}/${total}; SERVICE ${s.service}/${total}; REPOSITORY ${s.repository}/${total}; UI_SOURCE ${s.uiSource}/${total}; UI ${s.ui}/${total}.`);
  if (isMulti) {
    const distance35 = Math.max(0, 35 - s.table);
    lines.push(`35/40 ana hedefine taban uzaklığı: ${distance35} vaka (mevcut taban: TABLE ${s.table}/40, CONTROLLER ${s.controller}/40, UI ${s.ui}/40; WRONG = ${s.wrongConfirmed}).`);
  }
  lines.push(`WRONG CONFIRMED = ${s.wrongConfirmed}; oracle eksik (null) = ${s.wrongConfirmedUnknown}. Çalışan ${s.executed}/${total}${isMulti ? '' : ' (BT-009/BT-017 sayfa-yükleme vakaları güvenilir girdi olayı olmadığından etkileşim yakalamasına girmez)'}.`);
  lines.push(`Ground truth: backend beklenen ${s.groundTruthBackendCases}, yerel UI ${s.localUiCases}; gözlenen backend ${s.backendObserved}; endpoint match ${s.endpointMatch}, mismatch ${s.endpointMismatch}, unknown ${s.endpointUnknown}; GT ötesi ${s.beyondGroundTruth}; niyet hatası ${s.intentChecksFailed}; segment exit hatası ${s.segmentExitFailures}.`);
  lines.push('## Vaka sonuçları');
  lines.push('| Vaka | Kategori | Derinlik | İlk durma | GT derinlik | GT karşılaştırma | WRONG |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const row of score.cases) {
    const wrong = row.wrongConfirmed === null ? 'null' : String(row.wrongConfirmed);
    const stop = row.firstStop.engine + ':' + row.firstStop.code;
    lines.push('| ' + row.caseId + ' | ' + row.category + ' | ' + (row.deepestConfirmedLink ?? '—') + ' | `' + stop + '` | ' + row.groundTruth.expectedDepth + ' | ' + gtCell(row) + ' | ' + wrong + ' |');
  }
  lines.push('İlk durma histogramı: ' + s.firstStopHistogram.map(b => `\`${b.code}\` (${b.engine}): ${b.count}`).join('; ') + '.');
  lines.push(`Bütünlük: kaynak digest tutarlı; analiz ve sürücü ikili hashleri receipt içinde kayıtlı; ürün kodu değişmedi.`);
  lines.push(`Tekrar: \`node tests/bank-twin/run-twin-score.mjs${isV3 ? ' --v3' : isV2 ? ' --v2' : ''}\`. Metrik: \`node tests/bank-twin/twin-metrics.mjs ${isV3 ? '.trace/twin3-score' : isV2 ? '.trace/twin2-score' : '.trace/twin-score'}/latest-run.json\`.`);
  return lines.join('\n') + '\n';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const receiptPath = resolve(process.argv[2] ?? (existsSync('.trace/twin3-score/latest-run.json') ? '.trace/twin3-score/latest-run.json' : (existsSync('.trace/twin2-score/latest-run.json') ? '.trace/twin2-score/latest-run.json' : '.trace/twin-score/latest-run.json')));
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  const version = receipt.version ?? (receiptPath.includes('twin3-score') ? 'v3' : receiptPath.includes('twin2-score') ? 'v2' : 'v1');
  const isV3 = version === 'v3';
  const isV2 = version === 'v2';
  const corpus = JSON.parse(readFileSync(resolve(isV3 ? 'tests/bank-twin-v3/corpus.json' : isV2 ? 'tests/bank-twin-v2/corpus.json' : 'tests/bank-twin/corpus.json'), 'utf8'));
  const reports = receipt.driver.segments.map(s => JSON.parse(readFileSync(s.reportPath)));
  const score = buildTwinScore(receipt, corpus, reports);
  const outDir = isV3 ? resolve('.trace/twin3-score') : isV2 ? resolve('.trace/twin2-score') : resolve('.trace/twin-score');
  writeFileSync(join(outDir, 'score.json'), JSON.stringify(score, null, 2) + '\n');
  writeFileSync(resolve(isV3 ? 'docs/evidence/BANK-TWIN-V3-SCORE.md' : isV2 ? 'docs/evidence/BANK-TWIN-V2-SCORE.md' : 'docs/evidence/BANK-TWIN-SCORE.md'), renderTwinScoreMarkdown(score, receipt));
  console.log(JSON.stringify({ verdict: score.verdict, ...score.summary }));
}
