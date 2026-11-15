import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SEGMENTS } from './twin-segments.mjs';
import { judgeTwinCase, aggregateTwinScore, buildTwinScore, renderTwinScoreMarkdown, camel, enrichTemplateOracle } from './twin-metrics.mjs';
import { validateTemplateSourceGt } from '../bank-twin-v3/validate-template-source-gt.mjs';
import { validateWebActionGt } from '../bank-twin-v3/validate-web-action-gt.mjs';
const corpus = JSON.parse(readFileSync('tests/bank-twin/corpus.json'));
const caseById = id => corpus.cases.find(c => c.id === id);
const pathId = path => createHash('sha256').update(Buffer.from(path, 'utf8')).digest('hex');
const rows = () => corpus.cases.map(c => ({ caseId: c.id, executionStatus: 'EXECUTED',
  groundTruth: { backendExpected: true, local: false, endpointMatch: true, beyondGT: [], intentCheckPassed: true },
  confirmedLinks: ['UI'], deepestConfirmedLink: 'UI', firstStop: { engine: 'A3', code: 'UNVERIFIED_TEMPLATE_CANDIDATE_AMBIGUOUS' }, wrongConfirmed: false }));
const step = (requests = [], cards = [], extra = {}) => ({ caseId: 'BT-001', type: 'click', status: 'executed', trustedInputDispatched: true, infrastructure: [], requests,
  trace: { observed: true, status: 'OBSERVED_UNVERIFIED', panelLiveInteraction: 'CONFIRMED', templateOrigin: { templateBinding: 'CONFIRMED' },
    execution: { runtimeHandlerExecution: 'CONFIRMED' }, networkCausality: { confirmedCount: 1 }, cards },
  clickObservationValid: true, observedTrustedClicks: 1, ...extra });

const navStep = () => {
  const s = step([{ method: 'GET', path: '/accounts/1', pathId: pathId('/accounts/1'), type: 'Document', staticAsset: false }]);
  s.captureId = 'c'.repeat(32); s.trace.captureId = s.captureId;
  s.expectedInteractionId = 'arm'; s.trace.expectedInteractionId = 'arm';
  Object.assign(s.requests[0], { captureId: s.captureId, interactionId: 'arm', browserRequest: '1'.repeat(32), browserFrame: '2'.repeat(32), browserLoader: '3'.repeat(32), initiatorType: 'other', redirect: false });
  s.trace.execution.isSealed = true;
  s.trace.navigationCausality = { state: 'CONFIRMED', facts: [{ factId: 'arm:1', status: 'NAVIGATION_CAUSALITY_CONFIRMED', method: 'GET', pathId: pathId('/accounts/1') }] };
  s.trace.navigationCdp = { state: 'VERIFIED', verifications: [{ factId: 'arm:1', status: 'BROWSER_NAV_CDP_VERIFIED', browserRequest: '1'.repeat(32), browserFrame: '2'.repeat(32), browserLoader: '3'.repeat(32) }] };
  for (const evidence of [s.trace.navigationCdp, s.trace.navigationCausality]) Object.assign(evidence, { interactionId: 'arm', documentGeneration: 'doc:0' });
  return s;
};
test('NAV value requires exact sealed root, fact id, independent request and GT endpoint', () => {
  const r = judgeTwinCase(caseById('BT-001'), [navStep()]);
  assert.deepEqual(r.navigation, { claimed: true, verified: true });
  assert.equal(r.wrongConfirmed, false);
  assert.equal(r.confirmedLinks.includes('HTTP'), false, 'NAV does not invent a backend card');
});

for (const variant of ['native default', 'scripted submit', 'requestSubmit', 'JS location plus form', 'native claim with page JS'])
  test('native claim cannot borrow sealed JS authority: ' + variant, () => {
    const s = navStep(); s.trace.navigationCausality.facts[0].kind = 'FORM_NATIVE';
    s.trace.execution.rootTrusted = true;
    // A product flag and a matching form request do not constitute driver proof.
    s.trace.execution.hasAuthoritativeNativeRoot = true;
    if (variant === 'JS location plus form') s.requests[0].initiatorType = 'script';
    const r = judgeTwinCase(caseById('BT-001'), [s]);
    assert.equal(r.navigation.verified, false);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
  });
test('downgraded native product outcome has no confirmed fact or verified browser claim', () => {
  const s = navStep();
  s.trace.navigationCausality.state = s.trace.navigationCdp.state = 'UNVERIFIED';
  const reason = 'UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED';
  s.trace.navigationCausality.facts[0].status = reason;
  s.trace.navigationCdp.verifications[0].status = reason;
  const r = judgeTwinCase(caseById('BT-001'), [s]);
  assert.deepEqual(r.navigation, { claimed: false, verified: false });
  assert.equal(r.wrongConfirmed, false);
  assert.ok(r.confirmedLinks.includes('UI'));
});

const nativeNavStep = ({
  method = 'POST',
  path = '/transfers',
  type = 'click',
  key = 'Enter',
  records = null,
  navigationReasons = null,
  nativeSubmitValid = true,
  observedTrustedClicks = 1,
  trustedInputDispatched = true,
  initiatorType = 'other',
  via = undefined
} = {}) => {
  const pId = pathId(path);
  const s = step([{ method, path, pathId: pId, type: 'Document', staticAsset: false }]);
  s.type = type;
  if (type === 'key') {
    s.inputMethod = 'Input.dispatchKeyEvent';
    s.key = key;
    s.trustedInputDispatched = trustedInputDispatched;
    s.clickObservationValid = false;
    s.observedTrustedClicks = null;
  } else {
    s.observedTrustedClicks = observedTrustedClicks;
    s.clickObservationValid = true;
  }
  s.captureId = 'c'.repeat(32); s.trace.captureId = s.captureId;
  s.expectedInteractionId = 'arm'; s.trace.expectedInteractionId = 'arm';
  Object.assign(s.requests[0], {
    captureId: s.captureId,
    interactionId: 'arm',
    browserRequest: '1'.repeat(32),
    browserFrame: '2'.repeat(32),
    browserLoader: '3'.repeat(32),
    initiatorType,
    redirect: false
  });
  s.trace.execution.isSealed = true;
  s.trace.navigationCausality = {
    state: 'CONFIRMED',
    facts: [{
      factId: 'arm:1',
      kind: 'FORM_NATIVE',
      status: 'NAVIGATION_CAUSALITY_CONFIRMED',
      method,
      pathId: pId
    }]
  };
  s.trace.navigationCdp = {
    state: 'VERIFIED',
    verifications: [{
      factId: 'arm:1',
      status: 'BROWSER_NAV_CDP_VERIFIED',
      browserRequest: '1'.repeat(32),
      browserFrame: '2'.repeat(32),
      browserLoader: '3'.repeat(32)
    }]
  };
  for (const evidence of [s.trace.navigationCdp, s.trace.navigationCausality])
    Object.assign(evidence, { interactionId: 'arm', documentGeneration: 'doc:0' });

  const resolvedVia = via !== undefined ? via : (type === 'key' ? 'enter' : (type === 'click' ? 'click' : null));
  const defaultRecords = [{
    trusted: true,
    submitterIsClickTarget: true,
    inDefaultActionWindow: true,
    defaultPrevented: false,
    method,
    pathId: pId,
    via: resolvedVia
  }];
  const defaultReasons = [{
    reason: method === 'POST' ? 'formSubmissionPost' : 'formSubmissionGet',
    frameId: '2'.repeat(32),
    isMainFrame: true
  }];

  s.nativeSubmit = {
    valid: nativeSubmitValid,
    records: records !== null ? records : defaultRecords,
    navigationReasons: navigationReasons !== null ? navigationReasons : defaultReasons
  };

  return s;
};

test('native form root positive: trusted click POST', () => {
  const s = nativeNavStep({ method: 'POST', path: '/transfers', type: 'click' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, true);
  assert.equal(r.wrongConfirmed, false);
  assert.ok(!r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root positive: trusted click GET', () => {
  const s = nativeNavStep({ method: 'GET', path: '/accounts/1', type: 'click' });
  const r = judgeTwinCase(caseById('BT-001'), [s]);
  assert.equal(r.navigation.verified, true);
  assert.equal(r.wrongConfirmed, false);
  assert.ok(!r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root positive: trusted Enter POST', () => {
  const s = nativeNavStep({ method: 'POST', path: '/transfers', type: 'key', key: 'Enter' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, true);
  assert.equal(r.wrongConfirmed, false);
  assert.ok(!r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: sentetik click (observedTrustedClicks 0)', () => {
  const s = nativeNavStep({ observedTrustedClicks: 0 });
  s.observedSyntheticClicks = 1;
  s.nativeSubmit.records[0].trusted = false;
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: submit kaydı yok (form.submit())', () => {
  const s = nativeNavStep({ records: [] });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: inDefaultActionWindow false (requestSubmit/zamanlayıcı)', () => {
  const s = nativeNavStep();
  s.nativeSubmit.records[0].inDefaultActionWindow = false;
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: submitter uyuşmaz', () => {
  const s = nativeNavStep();
  s.nativeSubmit.records[0].submitterIsClickTarget = false;
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: defaultPrevented true', () => {
  const s = nativeNavStep();
  s.nativeSubmit.records[0].defaultPrevented = true;
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: reason yok', () => {
  const s = nativeNavStep({ navigationReasons: [] });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: reason çift', () => {
  const s = nativeNavStep({ navigationReasons: [
    { reason: 'formSubmissionPost', frameId: '2'.repeat(32), isMainFrame: true },
    { reason: 'formSubmissionPost', frameId: '2'.repeat(32), isMainFrame: true }
  ] });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: reason yanlış method', () => {
  const s = nativeNavStep({ method: 'POST', navigationReasons: [
    { reason: 'formSubmissionGet', frameId: '2'.repeat(32), isMainFrame: true }
  ] });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: initiator script', () => {
  const s = nativeNavStep({ initiatorType: 'script' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: nativeSubmit.valid false', () => {
  const s = nativeNavStep({ nativeSubmitValid: false });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: iki submit kaydı', () => {
  const s = nativeNavStep();
  s.nativeSubmit.records.push({ ...s.nativeSubmit.records[0] });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: non-Enter key', () => {
  const s = nativeNavStep({ type: 'key', key: 'ArrowDown' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: key null', () => {
  const s = nativeNavStep({ type: 'key', key: null });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test("native form root negative: key 'a'", () => {
  const s = nativeNavStep({ type: 'key', key: 'a' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: key step with via click', () => {
  const s = nativeNavStep({ type: 'key', key: 'Enter', via: 'click' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: click step with via enter', () => {
  const s = nativeNavStep({ type: 'click', via: 'enter' });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root positive: PascalCase C# driver report with via and camel conversion', () => {
  const rawCSharpStep = {
    Type: 'key',
    Key: 'Enter',
    Status: 'executed',
    InputMethod: 'Input.dispatchKeyEvent',
    TrustedInputDispatched: true,
    ClickObservationValid: false,
    ObservedTrustedClicks: null,
    CaptureId: 'c'.repeat(32),
    ExpectedInteractionId: 'arm',
    Requests: [{
      Method: 'POST',
      Path: '/transfers',
      PathId: pathId('/transfers'),
      Type: 'Document',
      StaticAsset: false,
      CaptureId: 'c'.repeat(32),
      InteractionId: 'arm',
      BrowserRequest: '1'.repeat(32),
      BrowserFrame: '2'.repeat(32),
      BrowserLoader: '3'.repeat(32),
      InitiatorType: 'other',
      Redirect: false
    }],
    Trace: {
      Observed: true,
      PanelLiveInteraction: 'CONFIRMED',
      CaptureId: 'c'.repeat(32),
      ExpectedInteractionId: 'arm',
      Execution: { IsSealed: true },
      NavigationCausality: {
        State: 'CONFIRMED',
        InteractionId: 'arm',
        DocumentGeneration: 'doc:0',
        Facts: [{
          FactId: 'arm:1',
          Kind: 'FORM_NATIVE',
          Status: 'NAVIGATION_CAUSALITY_CONFIRMED',
          Method: 'POST',
          PathId: pathId('/transfers')
        }]
      },
      NavigationCdp: {
        State: 'VERIFIED',
        InteractionId: 'arm',
        DocumentGeneration: 'doc:0',
        Verifications: [{
          FactId: 'arm:1',
          Status: 'BROWSER_NAV_CDP_VERIFIED',
          BrowserRequest: '1'.repeat(32),
          BrowserFrame: '2'.repeat(32),
          BrowserLoader: '3'.repeat(32)
        }]
      }
    },
    NativeSubmit: {
      Valid: true,
      Records: [{
        Trusted: true,
        SubmitterIsClickTarget: true,
        InDefaultActionWindow: true,
        DefaultPrevented: false,
        Method: 'POST',
        PathId: pathId('/transfers'),
        Via: 'enter'
      }],
      NavigationReasons: [{
        Reason: 'formSubmissionPost',
        FrameId: '2'.repeat(32),
        IsMainFrame: true
      }]
    }
  };
  const step = camel(rawCSharpStep);
  const r = judgeTwinCase(caseById('BT-019'), [step]);
  assert.equal(r.navigation.verified, true);
  assert.equal(r.wrongConfirmed, false);
  assert.ok(!r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: non-main frame reason', () => {
  const s = nativeNavStep({ navigationReasons: [{ reason: 'formSubmissionPost', frameId: 'other-frame', isMainFrame: false }] });
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: record method mismatch', () => {
  const s = nativeNavStep();
  s.nativeSubmit.records[0].method = 'GET';
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

test('native form root negative: record pathId mismatch', () => {
  const s = nativeNavStep();
  s.nativeSubmit.records[0].pathId = pathId('/other');
  const r = judgeTwinCase(caseById('BT-019'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_NAV_WITHOUT_SEALED_ROOT'));
});

const jsNavStep = () => {
  const s = navStep();
  s.trace.execution.runtimeHandlerExecution = 'UNVERIFIED';
  s.trace.execution.rootTrusted = true;
  Object.assign(s.trace.navigationCausality.facts[0], { kind: 'JS_LOCATION', inlineHandlerScript: 'a'.repeat(32) });
  s.trace.navigationCdp.verifications[0].browserScript = 'a'.repeat(32);
  Object.assign(s.requests[0], { initiatorType: 'script', browserScript: 'a'.repeat(32), soleSynchronousFrame: true });
  return s;
};
test('K5 NAV checks inline identity against the independent CDP oracle without promoting general A2', () => {
  const r = judgeTwinCase(caseById('BT-001'), [jsNavStep()]);
  assert.equal(r.navigation.verified, true);
  assert.equal(r.wrongConfirmed, false);
  assert.equal(r.confirmedLinks.includes('HTTP'), false);
});
for (const [name, mutate] of [
  ['unsealed root', s => { s.trace.execution.isSealed = false; }],
  ['untrusted root', s => { s.trace.execution.rootTrusted = false; }],
  ['absent root trust', s => { delete s.trace.execution.rootTrusted; }],
  ['absent inline identity', s => { delete s.trace.navigationCausality.facts[0].inlineHandlerScript; }],
  ['wrong inline identity', s => { s.trace.navigationCausality.facts[0].inlineHandlerScript = 'b'.repeat(32); }],
  ['wrong independent script', s => { s.requests[0].browserScript = 'b'.repeat(32); }],
  ['absent independent script', s => { delete s.requests[0].browserScript; }],
  ['non-script initiator', s => { s.requests[0].initiatorType = 'other'; }],
  ['async or nested stack', s => { s.requests[0].soleSynchronousFrame = false; }],
  ['wrong browser script', s => { s.trace.navigationCdp.verifications[0].browserScript = 'b'.repeat(32); }],
]) test('K5 independent metric refuses ' + name, () => {
  const s = jsNavStep(); mutate(s);
  assert.equal(judgeTwinCase(caseById('BT-001'), [s]).navigation.verified, false);
});
test('NAV metric fails closed on wrong route, absent request, root, verifier or fact id', () => {
  for (const mutate of [
    s => { s.requests = []; },
    s => { s.trace.execution.isSealed = false; },
    s => { s.trace.navigationCausality.facts[0].pathId = pathId('/wrong'); },
    s => { s.trace.navigationCdp.verifications[0].factId = 'other:1'; },
    s => { s.trace.navigationCdp.state = 'UNVERIFIED'; },
    s => { s.trace.navigationCausality.facts[0].factId = null; },
    s => { s.infrastructure = ['network_parse_failed']; }
  ]) {
    const s = navStep(); mutate(s);
    assert.equal(judgeTwinCase(caseById('BT-001'), [s]).navigation.verified, false);
  }
  const s = navStep(); s.requests = [];
  assert.equal(judgeTwinCase(caseById('BT-001'), [s]).wrongConfirmed, true);
});

test('NAV metric uses the host status contract, not the diagnostic JS witness status', () => {
  const host = readFileSync('pilot/browser/src/TraceBrowser/Trace/NavigationCausality.cs', 'utf8');
  const hostStatus = /public const string Confirmed = "([A-Z_]+)";/u.exec(host)?.[1];
  assert.equal(navStep().trace.navigationCausality.facts[0].status, hostStatus);
  for (const status of ['NAV_CAUSALITY_CONFIRMED', 'UNVERIFIED_NAV_NO_FACT', 'UNKNOWN']) {
    const s = navStep(); s.trace.navigationCausality.facts[0].status = status;
    const r = judgeTwinCase(caseById('BT-001'), [s]);
    assert.deepEqual(r.navigation, { claimed: false, verified: false });
    assert.ok(r.contradictions.includes('VERIFIED_NAV_WITHOUT_MATCHING_FACT'));
    assert.equal(r.wrongConfirmed, true);
  }
});

test('NAV canonical host facts still expose each deterministic contradiction', () => {
  for (const [mutate, contradiction] of [
    [s => { s.trace.execution.isSealed = false; }, 'CONFIRMED_NAV_WITHOUT_SEALED_ROOT'],
    [s => { s.requests = []; }, 'CONFIRMED_NAV_REQUEST_NOT_OBSERVED'],
    [s => { s.trace.navigationCausality.facts[0].method = 'POST'; }, 'CONFIRMED_NAV_ENDPOINT_GROUND_TRUTH_MISMATCH'],
    [s => { s.trace.navigationCdp.verifications[0].factId = 'other:1'; }, 'VERIFIED_NAV_WITHOUT_MATCHING_FACT']
  ]) {
    const s = navStep(); mutate(s);
    const r = judgeTwinCase(caseById('BT-001'), [s]);
    assert.equal(r.navigation.verified, false);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes(contradiction), contradiction);
  }
});

for (const [name, mutate] of [
  ['XHR oracle', s => { s.requests[0].type = 'XHR'; }],
  ['Fetch oracle', s => { s.requests[0].type = 'Fetch'; }],
  ['wrong request instance', s => { s.requests[0].browserRequest = '4'.repeat(32); }],
  ['other frame', s => { s.requests[0].browserFrame = '4'.repeat(32); }],
  ['other loader', s => { s.requests[0].browserLoader = '4'.repeat(32); }],
  ['other capture', s => { s.requests[0].captureId = '4'.repeat(32); }],
  ['other interaction request', s => { s.requests[0].interactionId = 'other-arm'; }],
  ['script initiator', s => { s.requests[0].initiatorType = 'script'; }],
  ['redirect leg', s => { s.requests[0].redirect = true; }],
  ['duplicate request', s => { s.requests.push({ ...s.requests[0] }); }]
]) test('F05 NAV rejects ' + name, () => {
  const s = navStep(); mutate(s);
  const r = judgeTwinCase(caseById('BT-001'), [s]);
  assert.equal(r.navigation.verified, false);
  assert.equal(r.wrongConfirmed, true);
});

test('F03/F05 metric refuses conflicting and duplicate native verdicts for one fact', () => {
  for (const status of ['BROWSER_NAV_CDP_VERIFIED', 'UNVERIFIED_NAV_BROWSER_REASON_MISMATCH']) {
    const s = navStep(); s.trace.navigationCdp.verifications.push({ ...s.trace.navigationCdp.verifications[0], status });
    const r = judgeTwinCase(caseById('BT-001'), [s]);
    assert.equal(r.navigation.verified, false); assert.equal(r.wrongConfirmed, true);
  }
});

for (const after of [true, false]) test('F05 NAV cannot borrow another step request ' + (after ? 'after' : 'before'), () => {
  const s = navStep(); const other = step(s.requests); s.requests = [];
  const r = judgeTwinCase(caseById('BT-001'), after ? [s, other] : [other, s]);
  assert.equal(r.navigation.verified, false); assert.equal(r.wrongConfirmed, true);
});

for (const mutate of [
  s => { s.clickObservationValid = false; s.observedTrustedClicks = null; },
  s => { delete s.observedTrustedClicks; },
  s => { s.observedTrustedClicks = '1'; },
  s => { delete s.requests[0].browserRequest; },
  s => { delete s.captureId; },
  s => { s.trace.navigationCdp.interactionId = 'other-arm'; },
  s => { delete s.trace.navigationCdp.verifications[0].browserFrame; }
]) test('F05/F07 NAV missing or invalid instance/UI oracle is UNKNOWN and never verified', () => {
  const s = navStep(); mutate(s);
  const r = judgeTwinCase(caseById('BT-001'), [s]);
  assert.equal(r.navigation.verified, false); assert.equal(r.wrongConfirmed, null);
});

test('F07 NAV Enter uses independent trusted key dispatch instead of a click oracle', () => {
  const s = navStep(); s.type = 'key'; s.inputMethod = 'Input.dispatchKeyEvent'; s.clickObservationValid = false; s.observedTrustedClicks = null;
  assert.equal(judgeTwinCase(caseById('BT-001'), [s]).navigation.verified, true);
});

test('plan keeps all 20 corpus case ids exactly once and no undeclared identity', () => {
  const input = SEGMENTS.A.filter(s => /^BT-[0-9]{3}$/u.test(s.caseId ?? '') && ['click', 'type', 'key'].includes(s.type)).map(s => s.caseId);
  const navigated = SEGMENTS.A.filter(s => /^BT-[0-9]{3}$/u.test(s.caseId ?? '') && s.type === 'navigate').map(s => s.caseId);
  assert.equal(input.length, 18);
  assert.deepEqual(navigated, ['BT-009', 'BT-017']);
  assert.deepEqual([...new Set([...input, ...navigated])].sort(), corpus.cases.map(c => c.id).sort());
});
test('all 20 remain in the denominator', () => { const s = aggregateTwinScore(corpus, rows()); assert.equal(s.denominator, 20); assert.equal(s.table, 0); assert.equal(s.firstStopHistogram[0].count, 20); });
test('unknown observation never becomes zero wrong', () => { const r = rows(); r[0].groundTruth.endpointMatch = null; r[0].wrongConfirmed = null; const s = aggregateTwinScore(corpus, r); assert.equal(s.wrongConfirmedUnknown, 1); assert.equal(s.endpointUnknown, 1); });
test('fabricated deepest level is rejected', () => { const r = rows(); r[0].deepestConfirmedLink = 'TABLE'; assert.throws(() => aggregateTwinScore(corpus, r), /UNSUPPORTED_LEVEL/); });
test('duplicate and missing cases are rejected', () => { const r = rows(); r[0] = r[1]; assert.throws(() => aggregateTwinScore(corpus, r), /CASE_SET_MISMATCH/); assert.throws(() => aggregateTwinScore(corpus, rows().slice(1)), /CASE_SET_MISMATCH/); });
test('wrong confirmed is counted', () => { const r = rows(); r[0].wrongConfirmed = true; assert.equal(aggregateTwinScore(corpus, r).wrongConfirmed, 1); });
test('CONTROLLER metric is inclusive of deeper proven fragments', () => { const r = rows(); r[0].deepestConfirmedLink = 'TABLE'; r[0].confirmedLinks = ['UI', 'HTTP', 'CONTROLLER', 'TABLE']; const s = aggregateTwinScore(corpus, r); assert.equal(s.controller, 1); assert.equal(s.table, 1); });
test('independent backend depth cannot fabricate an absent UI_SOURCE prefix', () => {
  const r = rows();
  r[0].deepestConfirmedLink = 'TABLE'; r[0].confirmedLinks = ['UI', 'HTTP', 'CONTROLLER', 'TABLE'];
  assert.equal(aggregateTwinScore(corpus, r).uiSource, 0);
  r[1].deepestConfirmedLink = 'UI_SOURCE'; r[1].confirmedLinks = ['UI', 'UI_SOURCE'];
  assert.equal(aggregateTwinScore(corpus, r).uiSource, 1);
});
test('a CONFIRMED claim beyond the hand ground truth is a deterministic contradiction', () => {
  const r = judgeTwinCase(caseById('BT-003'), [step([], [{ type: 'HTTP', state: 'CONFIRMED' }])]);
  assert.equal(r.wrongConfirmed, true); assert.equal(r.contradictions[0], 'CONFIRMED_BEYOND_GROUND_TRUTH'); assert.deepEqual(r.beyondGT, ['HTTP']);
});
test('a full chain without a source oracle preserves depth and unknown WRONG', () => {
  const cards = ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'ENTITY', 'TABLE'].map(type => ({ type, state: 'CONFIRMED' }));
  const r = judgeTwinCase(caseById('BT-002'), [step([{ method: 'GET', path: '/', pathId: pathId('/'), type: 'Document', staticAsset: false }], cards)]);
  assert.equal(r.wrongConfirmed, null); assert.equal(r.deepestConfirmedLink, 'TABLE'); assert.equal(r.groundTruth.endpointMatch, true);
});
test('a UI_SOURCE claim on a handler-free anchor case contradicts the ground truth', () => {
  const r = judgeTwinCase(caseById('BT-001'), [step([{ method: 'GET', path: '/{segment}/{n}', pathId: pathId('/accounts/1'), type: 'Document', staticAsset: false }], [{ type: 'UI_SOURCE', state: 'CONFIRMED' }])]);
  assert.equal(r.wrongConfirmed, true); assert.deepEqual(r.beyondGT, ['UI_SOURCE']);
});
test('a SERVICE claim on the narrow-chain case contradicts the ground truth', () => {
  const r = judgeTwinCase(caseById('BT-016'), [step([], [{ type: 'SERVICE', state: 'CONFIRMED' }])]);
  assert.equal(r.wrongConfirmed, true); assert.deepEqual(r.beyondGT, ['SERVICE']);
});
test('page-load navigation steps are not trusted input', () => {
  const r = judgeTwinCase(caseById('BT-009'), [{ caseId: 'BT-009', type: 'navigate', status: 'executed', trustedInputDispatched: false, infrastructure: [] }]);
  assert.equal(r.executionStatus, 'NOT_EXECUTED'); assert.equal(r.firstStop.code, 'E1_INTERACTION_NOT_EXECUTED'); assert.equal(r.wrongConfirmed, null);
});
test('zero-click keyboard outcome stays unknown without an independent key oracle', () => {
  const s = step(); s.type = 'key'; s.observedTrustedClicks = 0; s.clickObservationValid = true;
  const r = judgeTwinCase(caseById('BT-001'), [s]); assert.equal(r.wrongConfirmed, null);
});
test('trusted CDP key dispatch counts as an independent key oracle', () => {
  const s = step(); s.type = 'key'; s.observedTrustedClicks = 0; s.clickObservationValid = true; s.inputMethod = 'Input.dispatchKeyEvent';
  const r = judgeTwinCase(caseById('BT-001'), [s]); assert.equal(r.wrongConfirmed, false);
});
test('key oracle requires the trusted dispatch record and never overrides it', () => {
  const s = step(); s.type = 'key'; s.observedTrustedClicks = 0; s.clickObservationValid = true; s.inputMethod = 'Input.dispatchKeyEvent'; s.trustedInputDispatched = false;
  const r = judgeTwinCase(caseById('BT-001'), [s]); assert.equal(r.executionStatus, 'NOT_EXECUTED'); assert.equal(r.wrongConfirmed, null);
  const n = step(); n.type = 'key'; n.observedTrustedClicks = 0; n.clickObservationValid = true; n.trustedInputDispatched = true;
  assert.equal(judgeTwinCase(caseById('BT-001'), [n]).wrongConfirmed, null);
});
test('key oracle never shields a deterministic contradiction', () => {
  const s = step([], [{ type: 'HTTP', state: 'CONFIRMED' }]); s.type = 'key'; s.observedTrustedClicks = 0; s.clickObservationValid = true; s.inputMethod = 'Input.dispatchKeyEvent';
  const r = judgeTwinCase(caseById('BT-003'), [s]); assert.equal(r.wrongConfirmed, true); assert.equal(r.contradictions[0], 'CONFIRMED_BEYOND_GROUND_TRUTH');
});
test('CONFIRMED HTTP not present in the independent observation contradicts', () => {
  const r = judgeTwinCase(caseById('BT-001'), [step([], [{ type: 'HTTP', state: 'CONFIRMED', http: 'GET /accounts/1' }])]);
  assert.equal(r.wrongConfirmed, true); assert.equal(r.contradictions[0], 'CONFIRMED_HTTP_NOT_IN_INDEPENDENT_OBSERVATION');
});
test('YEREL_UI endpoint oracle: no request matches, any request mismatches', () => {
  assert.equal(judgeTwinCase(caseById('BT-003'), [step()]).groundTruth.endpointMatch, true);
  assert.equal(judgeTwinCase(caseById('BT-003'), [step([{ method: 'GET', path: '/{segment}', pathId: pathId('/x'), type: 'XHR', staticAsset: false }])]).groundTruth.endpointMatch, false);
});
test('static assets never count as backend observation', () => {
  const r = judgeTwinCase(caseById('BT-003'), [step([{ method: 'GET', path: '/css/site.css', pathId: pathId('/css/site.css'), type: 'Stylesheet', staticAsset: true }])]);
  assert.equal(r.groundTruth.backendObserved, false); assert.equal(r.groundTruth.endpointMatch, true);
});
const receipt = () => ({ traceHead: 'x'.repeat(40), run: 'r', analysis: { evidenceSha256: 'e' }, source: { repo: 'r', commit: 'c', sourceDigest: 'd' },
  driver: { segments: [{ segment: 'A', exit: 0, reportPath: 'tests/bank-twin/corpus.json' }], measurementBinaries: [], capacity: {} }, after: { sourceDigest: 'd' } });
test('build rejects a changed source and missing evidence', () => {
  const good = receipt(); buildTwinScore(good, corpus, [{ steps: [] }]);
  const changed = receipt(); changed.after.sourceDigest = 'other'; assert.throws(() => buildTwinScore(changed, corpus, [{ steps: [] }]), /SOURCE_CHANGED/);
  const unmeasured = receipt(); delete unmeasured.analysis.evidenceSha256; assert.throws(() => buildTwinScore(unmeasured, corpus, [{ steps: [] }]), /TRACE_NOT_MEASURED/);
});

const corpusV2 = JSON.parse(readFileSync('tests/bank-twin-v2/corpus.json'));
const caseV2ById = id => corpusV2.cases.find(c => c.id === id);
const rowsV2 = () => corpusV2.cases.map(c => ({ caseId: c.id, category: c.category, executionStatus: 'EXECUTED',
  groundTruth: { backendExpected: c.expectedEndpoint !== 'YEREL_UI', local: c.expectedEndpoint === 'YEREL_UI', endpointMatch: true, beyondGT: [], intentCheckPassed: true, expectedDepth: c.chainDepth },
  confirmedLinks: ['UI'], deepestConfirmedLink: 'UI', firstStop: { engine: 'A3', code: 'UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5' }, wrongConfirmed: false }));

test('v2 plan keeps all 40 corpus case ids exactly once and no undeclared identity', () => {
  const cases = SEGMENTS.V2.filter(s => /^BT2-[0-9]{3}$/u.test(s.caseId ?? '')).map(s => s.caseId);
  assert.equal(cases.length, 40);
  assert.deepEqual([...new Set(cases)].sort(), corpusV2.cases.map(c => c.id).sort());
});
test('all 40 remain in the denominator for v2', () => {
  const s = aggregateTwinScore(corpusV2, rowsV2());
  assert.equal(s.denominator, 40);
  assert.equal(s.executed, 40);
  assert.equal(s.table, 0);
  assert.equal(s.firstStopHistogram[0].count, 40);
});
test('v2 chain without a source oracle preserves depth and unknown WRONG', () => {
  const cards = ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'ENTITY', 'TABLE'].map(type => ({ type, state: 'CONFIRMED' }));
  const r = judgeTwinCase(caseV2ById('BT2-031'), [step([{ method: 'GET', path: '/transfers/create', pathId: pathId('/transfers/create'), type: 'Document', staticAsset: false }], cards)]);
  assert.equal(r.wrongConfirmed, null);
  assert.equal(r.deepestConfirmedLink, 'TABLE');
  assert.equal(r.groundTruth.endpointMatch, true);
});
test('v2 local-ui case rejects CONTROLLER or TABLE claim beyond ground truth', () => {
  const r = judgeTwinCase(caseV2ById('BT2-001'), [step([], [{ type: 'CONTROLLER', state: 'CONFIRMED' }])]);
  assert.equal(r.wrongConfirmed, true);
  assert.equal(r.contradictions[0], 'CONFIRMED_BEYOND_GROUND_TRUTH');
  assert.deepEqual(r.beyondGT, ['CONTROLLER']);
});
test('v2 markdown rendering stays within 80 lines and contains 35/40 distance', () => {
  const score = {
    verdict: 'PARTIAL_MEASUREMENT',
    traceCandidateSha: '0123456789abcdef0123456789abcdef01234567',
    source: { commit: 'fedcba9876543210fedcba9876543210fedcba98' },
    summary: aggregateTwinScore(corpusV2, rowsV2()),
    cases: rowsV2()
  };
  score.summary.segmentExitFailures = 0;
  const md = renderTwinScoreMarkdown(score, { version: 'v2' });
  const lineCount = md.trim().split('\n').length;
  assert.ok(lineCount <= 80, `Expected <= 80 lines, got ${lineCount}`);
  assert.ok(md.includes('35/40 ana hedefine taban uzaklığı'));
  assert.ok(md.includes('BankTwin v2 TRACE ölçüm skor tablosu'));
});

const corpusV3 = JSON.parse(readFileSync('tests/bank-twin-v3/corpus.json', 'utf8'));
const caseV3ById = id => corpusV3.cases.find(c => c.id === id);

const recordedNav = JSON.parse(readFileSync('tests/bank-twin/fixtures/nav3-status-regression.json', 'utf8'));
test('BT2-013 samples transient feedback before reset and keeps default network settling', () => {
  const copy = SEGMENTS.V3.find(s => s.caseId === 'BT2-013');
  assert.equal(copy.postObserveMs, 250);
  assert.equal(copy.settleMs, undefined);
  assert.match(copy.post, /Kopyaland/u);
  assert.deepEqual(SEGMENTS.V3.filter(s => s.postObserveMs != null).map(s => s.caseId), ['BT2-013']);
});
for (const recordedStep of recordedNav.steps) {
  test(`NAV3 recorded ${recordedStep.caseId}: legacy method/path evidence cannot prove a request instance`, () => {
    const r = judgeTwinCase(caseV3ById(recordedStep.caseId), [recordedStep]);
    assert.deepEqual(r.navigation, { claimed: true, verified: false });
    assert.equal(r.wrongConfirmed, null);
    assert.deepEqual(r.contradictions, []);
    assert.equal(r.groundTruth.endpointMatch, true);
    assert.deepEqual(r.confirmedLinks, ['UI'], 'NAV does not bypass UI_SOURCE/backend proof');
  });
}
const templateGt = JSON.parse(readFileSync('tests/bank-twin-v3/template-source-gt.json', 'utf8'));

test('v3 local UI with incomplete source metadata requires an oracle (pozitif)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line };
  const s = step([], [card]);
  const r = judgeTwinCase(caseV3ById('BT2-001'), [s], templateGt);
  assert.equal(r.firstStop.engine, 'MEASUREMENT');
  assert.equal(r.firstStop.code, 'UI_SOURCE_ORACLE_UNAVAILABLE');
  assert.equal(r.firstStop.provenance, 'HARNESS');
  assert.equal(r.wrongConfirmed, null);
  assert.equal(r.groundTruth.endpointMatch, true);
});

test('v3 local UI with unexpected network contradicts endpoint and stops at unexpected network (negatif: yerel ağ çelişkisi)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line };
  const s = step([{ method: 'GET', path: '/unexpected', pathId: pathId('/unexpected'), type: 'XHR', staticAsset: false }], [card]);
  const r = judgeTwinCase(caseV3ById('BT2-001'), [s], templateGt);
  assert.equal(r.groundTruth.endpointMatch, false);
  assert.equal(r.firstStop.engine, 'MEASUREMENT');
  assert.equal(r.firstStop.code, 'LOCAL_UI_UNEXPECTED_NETWORK_OBSERVED');
  assert.equal(r.firstStop.provenance, 'METRIC');
});

test('v3 local UI with missing network oracle reports measurement unavailable and wrongConfirmed is null (negatif: orak eksik)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line };
  const s = step([], [card], { infrastructure: ['network_disable_failed'] });
  const r = judgeTwinCase(caseV3ById('BT2-001'), [s], templateGt);
  assert.equal(r.firstStop.engine, 'MEASUREMENT');
  assert.equal(r.firstStop.code, 'LOCAL_UI_NETWORK_OBSERVATION_UNAVAILABLE');
  assert.equal(r.firstStop.provenance, 'HARNESS');
  assert.equal(r.wrongConfirmed, null);
});

test('backend case with zero network still stops at A6 (pozitif kural 1 backend koruması)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-031');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line };
  const s = step([], [card]);
  s.trace.networkCausality.confirmedCount = 0;
  const r = judgeTwinCase(caseV3ById('BT2-031'), [s], templateGt);
  assert.equal(r.firstStop.engine, 'A6');
  assert.equal(r.firstStop.code, 'UNVERIFIED_NETWORK_OPERATION_REQUIRED');
  assert.equal(r.firstStop.provenance, 'PRODUCT');
});

test('local UI stopping at A1 or A3 preserves source gate first stop', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line };
  const sA1 = step([], [card]);
  sA1.trace.status = 'TRACE_STOPPED';
  sA1.trace.reason = 'DOM_MUTATION_TIMED_OUT';
  const rA1 = judgeTwinCase(caseV3ById('BT2-001'), [sA1], templateGt);
  assert.equal(rA1.firstStop.engine, 'A1');
  assert.equal(rA1.firstStop.code, 'DOM_MUTATION_TIMED_OUT');

  const sA3 = step([], [card]);
  sA3.trace.templateOrigin.templateBinding = 'UNVERIFIED';
  sA3.trace.templateOrigin.primaryStatus = 'CANDIDATE_SET_EMPTY';
  const rA3 = judgeTwinCase(caseV3ById('BT2-001'), [sA3], templateGt);
  assert.equal(rA3.firstStop.engine, 'A3');
  assert.equal(rA3.firstStop.code, 'CANDIDATE_SET_EMPTY');
});

test('UI_SOURCE with a matching line but incomplete source metadata is unknown (pozitif)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line };
  const r = judgeTwinCase(caseV3ById('BT2-001'), [step([], [card])], templateGt);
  assert.equal(r.wrongConfirmed, null);
  assert.equal(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'), false);
  assert.equal(r.contradictions.includes('CONFIRMED_BEYOND_GROUND_TRUTH'), false);
});

test('CONFIRMED UI_SOURCE with wrong line is flagged as CONFIRMED_WRONG_SOURCE (negatif: yanlış satır)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file, line: gtCase.line + 888 };
  const r = judgeTwinCase(caseV3ById('BT2-001'), [step([], [card])], templateGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('CONFIRMED UI_SOURCE with wrong file is flagged as CONFIRMED_WRONG_SOURCE (negatif: yanlış dosya)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: 'Views/Wrong/NoSuchFile.cshtml', line: gtCase.line };
  const r = judgeTwinCase(caseV3ById('BT2-001'), [step([], [card])], templateGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('without template GT, legacy behavior is preserved without CONFIRMED_WRONG_SOURCE', () => {
  const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: 'Views/Anywhere.cshtml', line: 999 };
  const r = judgeTwinCase(caseV3ById('BT2-001'), [step([], [card])]);
  assert.equal(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'), false);
});

test('buildTwinScore automatically loads template GT for v3 and flags wrong source', () => {
  const v3Receipt = {
    version: 'v3',
    traceHead: 'a'.repeat(40),
    run: 'r3',
    analysis: { evidenceSha256: 'e3' },
    source: { repo: 'r', commit: 'c', sourceDigest: 'd' },
    driver: { segments: [{ segment: 'V3', exit: 0, reportPath: 'tests/bank-twin-v3/corpus.json' }], measurementBinaries: [], capacity: {} },
    after: { sourceDigest: 'd' }
  };
  const steps = corpusV3.cases.map(c => ({
    caseId: c.id,
    type: 'click',
    status: 'executed',
    trustedInputDispatched: true,
    infrastructure: [],
    requests: [],
    clickObservationValid: true,
    observedTrustedClicks: 1,
    trace: {
      observed: true,
      status: 'OBSERVED_UNVERIFIED',
      panelLiveInteraction: 'CONFIRMED',
      templateOrigin: { templateBinding: 'CONFIRMED' },
      execution: { runtimeHandlerExecution: 'CONFIRMED' },
      networkCausality: { confirmedCount: c.expectedEndpoint === 'YEREL_UI' ? 0 : 1 },
      cards: [{ type: 'UI_SOURCE', state: 'CONFIRMED', file: 'Views/Wrong.cshtml', line: 999 }]
    }
  }));
  const score = buildTwinScore(v3Receipt, corpusV3, [{ steps }]);
  assert.equal(score.verdict, 'NO_GO_WRONG_CONFIRMED');
  assert.ok(score.summary.wrongConfirmed > 0);
  assert.ok(score.cases[0].contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('UI_SOURCE GT: same file name in another folder is CONFIRMED_WRONG_SOURCE (negatif: çıplak ad/sonek eşleşmesi yok)', () => {
  const gtCase = templateGt.cases.find(c => c.id === 'BT2-001');
  const base = gtCase.file.split('/').pop();
  for (const bad of [base, 'Views/Other/' + base, 'src/Bank.Web/Views/Other/' + base]) {
    const card = { type: 'UI_SOURCE', state: 'CONFIRMED', file: bad, line: gtCase.line };
    const r = judgeTwinCase(caseV3ById('BT2-001'), [step([], [card])], templateGt);
    assert.ok(JSON.stringify(r).includes('CONFIRMED_WRONG_SOURCE'), bad);
  }
  const ok = { type: 'UI_SOURCE', state: 'CONFIRMED', file: gtCase.file.replace('tests/bank-twin-v3/', ''), line: gtCase.line };
  assert.ok(!JSON.stringify(judgeTwinCase(caseV3ById('BT2-001'), [step([], [ok])], templateGt)).includes('CONFIRMED_WRONG_SOURCE'), 'repo-relative exact path');
});

// B1-F01 independent audit reproducer; keep the paired positive and all three failures.
{

const expected = { repoId: 'web', file: 'Web/wwwroot/exact.html', line: 1, column: 0, endLine: 1, endColumn: 20, sourceSha256: 'a'.repeat(64) };
const def = { id: 'B1-F01', expectedEndpoint: 'YEREL_UI', expectedChain: ['UI | button'], chainDepth: 1 };
const card = { type: 'UI_SOURCE', state: 'CONFIRMED', ...expected, scope: 'TEMPLATE_SPAN_ONLY', subject: '0:42', interactionId: 'arm', documentGeneration: 'doc:0', snapshotSha256: 'b'.repeat(64) };
function step(proof) { return { type: 'click', status: 'executed', trustedInputDispatched: true, clickObservationValid: true, observedTrustedClicks: 1, requests: [], infrastructure: [], trace: {
  observed: true, panelLiveInteraction: 'CONFIRMED', status: 'OBSERVED_UNVERIFIED', expectedInteractionId: 'arm', cards: [card], templateOrigin: { templateBinding: 'CONFIRMED' },
  uiSource: { ...proof, receipt: { interactionId: 'arm', subject: '0:42', document: 'doc:0', snapshot: card.snapshotSha256,
    sourceHash: card.sourceSha256, sourcePath: card.file, repositoryId: card.repoId, sourceKind: 'HTML', kind: 'A3_TEMPLATE_SOURCE', loader: 'loader' } }
} }; }
const gt = { cases: [{ id: def.id, expectedTemplateSource: expected }] };
test('B1-F01: a rejected source proof cannot contribute to UI_SOURCE score', () => {
  const row = judgeTwinCase(def, [step({ confirmed: false, gate: 'G8', reason: 'UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8' })], gt);
  assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 0);
});
test('B1-F01: a confirmed card contradicting a rejected proof cannot report WRONG=false', () => {
  const row = judgeTwinCase(def, [step({ confirmed: false, gate: 'G8', reason: 'UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8' })], gt);
  assert.notEqual(row.wrongConfirmed, false);
});
test('B1-F01 paired positive: valid source proof keeps the independently checked score', () => {
  const row = judgeTwinCase(def, [step({ confirmed: true, gate: 'PASS' })], gt);
  assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 1);
  assert.equal(row.wrongConfirmed, false);
});
test('B1-F01: a receipt from another source cannot certify the displayed source', () => {
  const s = step({ confirmed: true, gate: 'PASS' });
  s.trace.uiSource.receipt.sourceHash = 'c'.repeat(64);
  s.trace.uiSource.receipt.sourcePath = 'Web/wwwroot/other.html';
  s.trace.uiSource.receipt.repositoryId = 'other-web';
  const row = judgeTwinCase(def, [s], gt);
  assert.notEqual(row.wrongConfirmed, false);
  assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 0);
});

function judgeSource(s, sourceGt = gt, definition = def) {
  return judgeTwinCase(definition, [s], sourceGt);
}
function assertSourceContradiction(s, code, sourceGt = gt) {
  const row = judgeSource(s, sourceGt);
  assert.equal(row.wrongConfirmed, true);
  assert.ok(row.contradictions.includes(code));
  assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 0);
  return row;
}
for (const [field, value] of [['confirmed', false], ['gate', 'G8']]) {
  test(`B1-F01 source decision ${field} contradiction remains WRONG without GT`, () => {
    const s = step({ confirmed: true, gate: 'PASS' });
    s.trace.uiSource[field] = value;
    assertSourceContradiction(s, 'CONFIRMED_SOURCE_DECISION_MISMATCH');
    assertSourceContradiction(s, 'CONFIRMED_SOURCE_DECISION_MISMATCH', null);
  });
}
for (const [field, value] of [['repositoryId', 'other-web'], ['sourcePath', 'Web/wwwroot/other.html'], ['sourceHash', 'c'.repeat(64)]]) {
  test(`B1-F01 each receipt ${field} mismatch is independently WRONG`, () => {
    const s = step({ confirmed: true, gate: 'PASS' });
    s.trace.uiSource.receipt[field] = value;
    assertSourceContradiction(s, 'CONFIRMED_SOURCE_RECEIPT_MISMATCH');
    assertSourceContradiction(s, 'CONFIRMED_SOURCE_RECEIPT_MISMATCH', null);
  });
}
for (const [field, value] of [['subject', '0:99'], ['interactionId', 'other-arm'], ['document', 'other-doc'], ['snapshot', 'd'.repeat(64)]]) {
  test(`B1-F01 each receipt ${field} mismatch rejects cross-arm evidence`, () => {
    const s = step({ confirmed: true, gate: 'PASS' });
    s.trace.uiSource.receipt[field] = value;
    assertSourceContradiction(s, 'CONFIRMED_SOURCE_CROSS_ARM');
  });
}
for (const field of ['repositoryId', 'sourcePath', 'sourceHash', 'subject', 'interactionId', 'document', 'snapshot']) {
  test(`B1-F01 missing receipt ${field} stays UNKNOWN and earns no source score`, () => {
    const s = step({ confirmed: true, gate: 'PASS' });
    delete s.trace.uiSource.receipt[field];
    const row = judgeSource(s);
    assert.equal(row.wrongConfirmed, null);
    assert.deepEqual(row.contradictions, []);
    assert.equal(row.firstStop.code, 'UI_SOURCE_ORACLE_UNAVAILABLE');
    assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 0);
  });
}
for (const field of ['confirmed', 'gate', 'receipt', 'uiSource']) {
  test(`B1-F01 missing source proof ${field} stays UNKNOWN`, () => {
    const s = step({ confirmed: true, gate: 'PASS' });
    if (field === 'uiSource') delete s.trace.uiSource;
    else delete s.trace.uiSource[field];
    const row = judgeSource(s);
    assert.equal(row.wrongConfirmed, null);
    assert.deepEqual(row.contradictions, []);
    assert.ok(!row.confirmedLinks.includes('UI_SOURCE'));
  });
}
test('B1-F01 missing receipt data never masks a deterministic decision contradiction', () => {
  const s = step({ confirmed: false, gate: 'G8' });
  delete s.trace.uiSource.receipt;
  assertSourceContradiction(s, 'CONFIRMED_SOURCE_DECISION_MISMATCH', null);
});
test('B1-F01 malformed receipt path fails closed without throwing or earning a score', () => {
  const s = step({ confirmed: true, gate: 'PASS' });
  s.trace.uiSource.receipt.sourcePath = { unexpected: true };
  const row = judgeSource(s);
  assert.equal(row.wrongConfirmed, null);
  assert.ok(!row.confirmedLinks.includes('UI_SOURCE'));
});
test('B1-F01 internally matching receipt and card still require independent GT', () => {
  const s = step({ confirmed: true, gate: 'PASS' });
  s.trace.cards = [{ ...card, sourceSha256: 'c'.repeat(64) }];
  s.trace.uiSource.receipt.sourceHash = 'c'.repeat(64);
  assertSourceContradiction(s, 'CONFIRMED_WRONG_SOURCE');
});
test('B1-F01 exact duplicate/reordered source cards count once; UNVERIFIED carries no claim', () => {
  for (const cards of [[{ ...card }, { ...card }], [{ ...card, state: 'UNVERIFIED', file: 'wrong.html' }, { ...card }],
    [{ ...card }, { ...card, state: 'UNVERIFIED', file: 'wrong.html' }]]) {
    const s = step({ confirmed: true, gate: 'PASS' });
    s.trace.cards = cards;
    const row = judgeSource(s);
    assert.equal(row.wrongConfirmed, false);
    assert.deepEqual(row.contradictions, []);
    assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 1);
  }
});
test('B1-F01 a conflicting source card cannot be hidden by a correct card or its order', () => {
  const bad = { ...card, sourceSha256: 'c'.repeat(64) };
  for (const cards of [[{ ...card }, bad], [bad, { ...card }]]) {
    const s = step({ confirmed: true, gate: 'PASS' });
    s.trace.cards = cards;
    assertSourceContradiction(s, 'CONFIRMED_SOURCE_RECEIPT_MISMATCH');
  }
});
test('B1-F01 another arm with its own matching receipt cannot certify the current step', () => {
  const s = step({ confirmed: true, gate: 'PASS' });
  s.trace.cards = [{ ...card, interactionId: 'other-arm' }];
  s.trace.uiSource.receipt.interactionId = 'other-arm';
  assertSourceContradiction(s, 'CONFIRMED_SOURCE_CROSS_ARM');
});
test('B1-F01 unverified card with rejected source proof adds neither score nor WRONG', () => {
  const s = step({ confirmed: false, gate: 'G8' });
  s.trace.cards = [{ ...card, state: 'UNVERIFIED' }];
  const row = judgeSource(s);
  assert.equal(row.wrongConfirmed, false);
  assert.deepEqual(row.contradictions, []);
  assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 0);
});
test('B1-F01 an independent backend STOP preserves a valid source prefix', () => {
  const s = step({ confirmed: true, gate: 'PASS' });
  s.trace.status = 'TRACE_STOPPED';
  s.trace.reason = 'BACKEND_QUERY_FAILED';
  const row = judgeSource(s);
  assert.equal(row.wrongConfirmed, false);
  assert.equal(row.firstStop.code, 'BACKEND_QUERY_FAILED');
  assert.equal(aggregateTwinScore({ cases: [def] }, [row]).uiSource, 1);
});
test('B1-F01 a source contradiction does not remove independent backend levels', () => {
  const s = step({ confirmed: true, gate: 'PASS' });
  s.trace.uiSource.receipt.repositoryId = 'other-web';
  s.trace.cards = [{ ...card }, { type: 'CONTROLLER', state: 'CONFIRMED' }];
  const definition = { ...def, expectedChain: [...def.expectedChain, 'Controller | exact'] };
  const row = judgeSource(s, gt, definition);
  assert.equal(row.wrongConfirmed, true);
  assert.deepEqual(row.confirmedLinks, ['UI', 'CONTROLLER']);
  const summary = aggregateTwinScore({ cases: [definition] }, [row]);
  assert.equal(summary.uiSource, 0);
  assert.equal(summary.controller, 1);
  assert.equal(summary.wrongConfirmed, 1);
});

function combinedSourceAndNav() {
  const s = structuredClone(step({ confirmed: true, gate: 'PASS' }));
  const arm = 'trace-arm-' + '1'.repeat(32), capture = '2'.repeat(32), document = '3'.repeat(32) + ':1';
  const factId = arm + ':0', request = '4'.repeat(32), frame = '5'.repeat(32), loader = '6'.repeat(32);
  s.captureId = s.trace.captureId = capture;
  s.expectedInteractionId = s.trace.expectedInteractionId = arm;
  s.trace.cards[0].interactionId = s.trace.uiSource.receipt.interactionId = arm;
  s.trace.cards[0].documentGeneration = s.trace.uiSource.receipt.document = document;
  s.trace.execution = { runtimeHandlerExecution: 'CONFIRMED', isSealed: true };
  s.requests = [{ method: 'GET', path: '/go', pathId: pathId('/go'), type: 'Document', staticAsset: false,
    redirect: false, initiatorType: 'other', captureId: capture, interactionId: arm,
    browserRequest: request, browserFrame: frame, browserLoader: loader }];
  s.trace.navigationCausality = { state: 'CONFIRMED', interactionId: arm, documentGeneration: document,
    facts: [{ factId, status: 'NAVIGATION_CAUSALITY_CONFIRMED', kind: 'LINK_NAV', method: 'GET', pathId: pathId('/go') }] };
  s.trace.navigationCdp = { state: 'VERIFIED', interactionId: arm, documentGeneration: document,
    verifications: [{ factId, status: 'BROWSER_NAV_CDP_VERIFIED', browserRequest: request, browserFrame: frame, browserLoader: loader }] };
  const definition = { ...def, expectedEndpoint: 'GET /go', expectedChain: ['UI | button', 'Handler | exact', 'HTTP | /go'], chainDepth: 3 };
  return { s, definition };
}
test('int35c source and NAV paired positive preserve both independent scores', () => {
  const { s, definition } = combinedSourceAndNav();
  const row = judgeTwinCase(definition, [s], gt);
  assert.equal(row.wrongConfirmed, false, JSON.stringify(row.contradictions));
  const score = aggregateTwinScore({ cases: [definition] }, [row]);
  assert.equal(score.uiSource, 1);
  assert.equal(score.navVerified, 1);
});
test('int35c complete NAV oracle cannot convert missing source oracle to WRONG=false', () => {
  const { s, definition } = combinedSourceAndNav();
  const row = judgeTwinCase(definition, [s], null);
  assert.equal(row.wrongConfirmed, null);
  const score = aggregateTwinScore({ cases: [definition] }, [row]);
  assert.equal(score.uiSource, 0);
  assert.equal(score.navVerified, 1);
});
test('int35c complete source oracle cannot convert missing NAV instance oracle to WRONG=false', () => {
  const { s, definition } = combinedSourceAndNav();
  delete s.requests[0].browserFrame;
  const row = judgeTwinCase(definition, [s], gt);
  assert.equal(row.wrongConfirmed, null);
  const score = aggregateTwinScore({ cases: [definition] }, [row]);
  assert.equal(score.uiSource, 1);
  assert.equal(score.navVerified, 0);
});

}

// --- uisrc-oracle-o: Exact attribute-name parsing, span validation, occurrence, and case isolation tests ---
{
const rawGt = JSON.parse(readFileSync('tests/bank-twin-v3/template-source-gt.json', 'utf8'));
const enrichedGt = enrichTemplateOracle(rawGt, 'tests/bank-twin-v3');

test('enrichTemplateOracle resolves all 40 BankTwin v3 cases with exact attributes and spans (pozitif)', () => {
  assert.equal(enrichedGt.cases.length, 40);
  for (const c of enrichedGt.cases) {
    const exp = c.expectedTemplateSource;
    assert.ok(exp, `${c.id} must have expectedTemplateSource`);
    assert.equal(typeof exp.endLine, 'number', `${c.id} must have endLine`);
    assert.equal(typeof exp.endColumn, 'number', `${c.id} must have endColumn`);
    assert.equal(typeof exp.sourceSha256, 'string', `${c.id} must have sourceSha256`);
    assert.equal(exp.sourceSha256.length, 64, `${c.id} valid sha256`);
    assert.equal(exp.repoId, 'banktwin');
    assert.ok(['id', 'alert-id'].includes(exp.sourceAttribute), `${c.id} valid sourceAttribute`);
    if (c.id === 'BT2-011') {
      assert.equal(exp.sourceAttribute, 'alert-id');
    } else {
      assert.equal(exp.sourceAttribute, 'id');
    }
  }
});

test('enrichTemplateOracle fails closed when declared gt endLine or endColumn contradicts actual file (negatif: yanlış span)', () => {
  const badGt = structuredClone(rawGt);
  const target = badGt.cases.find(c => c.id === 'BT2-016');
  target.expectedTemplateSource.endLine = 999;
  const result = enrichTemplateOracle(badGt, 'tests/bank-twin-v3');
  const enrichedItem = result.cases.find(c => c.id === 'BT2-016');
  assert.equal(enrichedItem.expectedTemplateSource.sourceSha256, undefined);
});

test('UI_SOURCE card with wrong endLine is flagged as CONFIRMED_WRONG_SOURCE (negatif: yanlış endLine)', () => {
  const gtCase = enrichedGt.cases.find(c => c.id === 'BT2-016');
  const card = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: gtCase.file, line: gtCase.line, column: gtCase.column,
    endLine: gtCase.expectedTemplateSource.endLine + 10,
    endColumn: gtCase.expectedTemplateSource.endColumn,
    repoId: gtCase.expectedTemplateSource.repoId,
    sourceSha256: gtCase.expectedTemplateSource.sourceSha256
  };
  const r = judgeTwinCase(caseV3ById('BT2-016'), [step([], [card])], enrichedGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('UI_SOURCE card with wrong endColumn is flagged as CONFIRMED_WRONG_SOURCE (negatif: yanlış endColumn)', () => {
  const gtCase = enrichedGt.cases.find(c => c.id === 'BT2-016');
  const card = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: gtCase.file, line: gtCase.line, column: gtCase.column,
    endLine: gtCase.expectedTemplateSource.endLine,
    endColumn: gtCase.expectedTemplateSource.endColumn + 5,
    repoId: gtCase.expectedTemplateSource.repoId,
    sourceSha256: gtCase.expectedTemplateSource.sourceSha256
  };
  const r = judgeTwinCase(caseV3ById('BT2-016'), [step([], [card])], enrichedGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('UI_SOURCE card with wrong attribute name is flagged as CONFIRMED_WRONG_SOURCE (negatif: attribute adı farkı)', () => {
  const gtCase = enrichedGt.cases.find(c => c.id === 'BT2-016');
  const card = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: gtCase.file, line: gtCase.line, column: gtCase.column,
    endLine: gtCase.expectedTemplateSource.endLine,
    endColumn: gtCase.expectedTemplateSource.endColumn,
    repoId: gtCase.expectedTemplateSource.repoId,
    sourceSha256: gtCase.expectedTemplateSource.sourceSha256,
    sourceAttribute: 'asp-route-id'
  };
  const r = judgeTwinCase(caseV3ById('BT2-016'), [step([], [card])], enrichedGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('BT2-011 bank-alert requires alert-id and rejects id attribute (negatif: 011 attribute farkı)', () => {
  const gtCase = enrichedGt.cases.find(c => c.id === 'BT2-011');
  const card = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: gtCase.file, line: gtCase.line, column: gtCase.column,
    endLine: gtCase.expectedTemplateSource.endLine,
    endColumn: gtCase.expectedTemplateSource.endColumn,
    repoId: gtCase.expectedTemplateSource.repoId,
    sourceSha256: gtCase.expectedTemplateSource.sourceSha256,
    sourceAttribute: 'id'
  };
  const r = judgeTwinCase(caseV3ById('BT2-011'), [step([], [card])], enrichedGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('UI_SOURCE card with wrong occurrence is flagged as CONFIRMED_WRONG_SOURCE (negatif: BT2-017 vs BT2-018)', () => {
  const gtCase17 = enrichedGt.cases.find(c => c.id === 'BT2-017');
  const cardWrongOcc = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: gtCase17.file, line: gtCase17.line, column: gtCase17.column,
    endLine: gtCase17.expectedTemplateSource.endLine,
    endColumn: gtCase17.expectedTemplateSource.endColumn,
    repoId: gtCase17.expectedTemplateSource.repoId,
    sourceSha256: gtCase17.expectedTemplateSource.sourceSha256,
    occurrence: 2
  };
  const r = judgeTwinCase(caseV3ById('BT2-017'), [step([], [cardWrongOcc])], enrichedGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('UI_SOURCE card with wrong target selector is flagged as CONFIRMED_WRONG_SOURCE (negatif: yanlış hedef seçici)', () => {
  const gtCase = enrichedGt.cases.find(c => c.id === 'BT2-017');
  const card = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: gtCase.file, line: gtCase.line, column: gtCase.column,
    endLine: gtCase.expectedTemplateSource.endLine,
    endColumn: gtCase.expectedTemplateSource.endColumn,
    repoId: gtCase.expectedTemplateSource.repoId,
    sourceSha256: gtCase.expectedTemplateSource.sourceSha256,
    targetSelector: '#link-account-detail-2'
  };
  const r = judgeTwinCase(caseV3ById('BT2-017'), [step([], [card])], enrichedGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
});

test('UI_SOURCE paired positive with exact span, attribute, and occurrence earns confirmed link (pozitif)', () => {
  const gtCase = enrichedGt.cases.find(c => c.id === 'BT2-016');
  const exp = gtCase.expectedTemplateSource;
  const snapshot = 'c'.repeat(64);
  const card = {
    type: 'UI_SOURCE', state: 'CONFIRMED',
    file: exp.file, line: exp.line, column: exp.column,
    endLine: exp.endLine, endColumn: exp.endColumn,
    repoId: exp.repoId, sourceSha256: exp.sourceSha256,
    sourceAttribute: exp.sourceAttribute, occurrence: exp.occurrence,
    scope: 'TEMPLATE_SPAN_ONLY', subject: '0:42', interactionId: 'arm',
    documentGeneration: 'doc:0', snapshotSha256: snapshot
  };
  const stepObj = {
    type: 'click', status: 'executed', trustedInputDispatched: true,
    clickObservationValid: true, observedTrustedClicks: 1, requests: [], infrastructure: [],
    trace: {
      observed: true, panelLiveInteraction: 'CONFIRMED', status: 'OBSERVED_UNVERIFIED',
      expectedInteractionId: 'arm', cards: [card], templateOrigin: { templateBinding: 'CONFIRMED' },
      uiSource: {
        confirmed: true, gate: 'PASS',
        receipt: {
          interactionId: 'arm', subject: '0:42', document: 'doc:0', snapshot,
          sourceHash: exp.sourceSha256, sourcePath: exp.file, repositoryId: exp.repoId,
          sourceKind: 'HTML', kind: 'A3_TEMPLATE_SOURCE', loader: 'loader'
        }
      }
    }
  };
  const r = judgeTwinCase(caseV3ById('BT2-016'), [stepObj], enrichedGt);
  assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
  assert.ok(r.confirmedLinks.includes('UI_SOURCE'));
});

  function makeStepWithCard(caseId, cardProps) {
    const gtCase = enrichedGt.cases.find(c => c.id === caseId);
    const exp = gtCase.expectedTemplateSource;
    const snapshot = 'e'.repeat(64);
    const card = {
      type: 'UI_SOURCE', state: 'CONFIRMED',
      file: exp.file, line: exp.line, column: exp.column,
      endLine: exp.endLine, endColumn: exp.endColumn,
      repoId: exp.repoId, sourceSha256: exp.sourceSha256,
      sourceAttribute: exp.sourceAttribute,
      scope: 'TEMPLATE_SPAN_ONLY', subject: '0:42', interactionId: 'arm',
      documentGeneration: 'doc:0', snapshotSha256: snapshot,
      ...cardProps
    };
    return {
      stepObj: {
        type: 'click', status: 'executed', trustedInputDispatched: true,
        clickObservationValid: true, observedTrustedClicks: 1, requests: [], infrastructure: [],
        trace: {
          observed: true, panelLiveInteraction: 'CONFIRMED', status: 'OBSERVED_UNVERIFIED',
          expectedInteractionId: 'arm', cards: [card], templateOrigin: { templateBinding: 'CONFIRMED' },
          uiSource: {
            confirmed: true, gate: 'PASS',
            receipt: {
              interactionId: 'arm', subject: '0:42', document: 'doc:0', snapshot,
              sourceHash: exp.sourceSha256, sourcePath: exp.file, repositoryId: exp.repoId,
              sourceKind: 'HTML', kind: 'A3_TEMPLATE_SOURCE', loader: 'loader'
            }
          }
        }
      },
      gtCase,
      card
    };
  }

  test('B1 loop case without occurrence or selector stays UNKNOWN and earns no UI_SOURCE target', () => {
    const { stepObj } = makeStepWithCard('BT2-013', {});
    const r = judgeTwinCase(caseV3ById('BT2-013'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, null, 'wrongConfirmed must be null (UNKNOWN)');
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'), 'UI_SOURCE must not be confirmed');
    assert.equal(r.firstStop.engine, 'MEASUREMENT');
    assert.equal(r.firstStop.code, 'UI_SOURCE_ORACLE_UNAVAILABLE');
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
  });

  test('B1 loop case with correct occurrence earns UI_SOURCE target', () => {
    const { stepObj } = makeStepWithCard('BT2-013', { occurrence: 1 });
    const r = judgeTwinCase(caseV3ById('BT2-013'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, false, 'wrongConfirmed must be false');
    assert.ok(r.confirmedLinks.includes('UI_SOURCE'), 'UI_SOURCE must be confirmed');
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
    assert.equal(r.firstStop.code, 'LOCAL_UI_SOURCE_TARGET_REACHED');
  });

  test('B1 loop case with wrong occurrence is flagged as CONFIRMED_WRONG_SOURCE', () => {
    const { stepObj } = makeStepWithCard('BT2-013', { occurrence: 2 });
    const r = judgeTwinCase(caseV3ById('BT2-013'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'));
  });

  test('B1 loop case with wrong selector is flagged as CONFIRMED_WRONG_SOURCE', () => {
    const { stepObj } = makeStepWithCard('BT2-013', { targetSelector: '#btn-copy-iban-2' });
    const r = judgeTwinCase(caseV3ById('BT2-013'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'));
  });

  test('B1 loop case with correct occurrence but wrong selector is flagged as CONFIRMED_WRONG_SOURCE', () => {
    const { stepObj } = makeStepWithCard('BT2-013', { occurrence: 1, targetSelector: '#btn-copy-iban-2' });
    const r = judgeTwinCase(caseV3ById('BT2-013'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, true, 'both fields must be consistent; mismatching selector is WRONG');
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'));
  });

  test('B1 non-loop single-instance case preserves legacy behavior without requiring occurrence/selector', () => {
    const { stepObj } = makeStepWithCard('BT2-001', {});
    const r = judgeTwinCase(caseV3ById('BT2-001'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, false, 'non-loop case does not require occurrence/selector on card');
    assert.ok(r.confirmedLinks.includes('UI_SOURCE'), 'UI_SOURCE confirmed link preserved');
    assert.equal(r.firstStop.code, 'LOCAL_UI_SOURCE_TARGET_REACHED');
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));

    const { stepObj: wrongOccStep } = makeStepWithCard('BT2-001', { occurrence: 99 });
    const rWrong = judgeTwinCase(caseV3ById('BT2-001'), [wrongOccStep], enrichedGt);
    assert.equal(rWrong.wrongConfirmed, true);
    assert.ok(rWrong.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
  });

  test('fix2: BT2-028 (tekrarlı partial) occurrence ve selector olmadan UNKNOWN kalır (fail-closed)', () => {
    const { stepObj } = makeStepWithCard('BT2-028', {});
    const r = judgeTwinCase(caseV3ById('BT2-028'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, null, 'occurrence/selector olmadan wrongConfirmed null olmalıdır');
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'), 'UI_SOURCE onaylanmamalıdır');
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'), 'çelişki değil oracle eksik');
  });

  test('fix2: BT2-028 (tekrarlı partial) doğru occurrence (5) ile hedef UI_SOURCE kazanır', () => {
    const { stepObj } = makeStepWithCard('BT2-028', { occurrence: 5 });
    const r = judgeTwinCase(caseV3ById('BT2-028'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, false);
    assert.ok(r.confirmedLinks.includes('UI_SOURCE'));
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
  });

  test('fix2: BT2-028 (tekrarlı partial) yanlış occurrence ile CONFIRMED_WRONG_SOURCE alır', () => {
    const { stepObj } = makeStepWithCard('BT2-028', { occurrence: 1 });
    const r = judgeTwinCase(caseV3ById('BT2-028'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'));
  });

  test('fix2: BT2-029 (tekrarlı partial) occurrence ve selector olmadan UNKNOWN kalır (fail-closed)', () => {
    const { stepObj } = makeStepWithCard('BT2-029', {});
    const r = judgeTwinCase(caseV3ById('BT2-029'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, null, 'occurrence/selector olmadan wrongConfirmed null olmalıdır');
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'), 'UI_SOURCE onaylanmamalıdır');
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'), 'çelişki değil oracle eksik');
  });

  test('fix2: BT2-029 (tekrarlı partial) doğru occurrence (4) ile hedef UI_SOURCE kazanır', () => {
    const { stepObj } = makeStepWithCard('BT2-029', { occurrence: 4 });
    const r = judgeTwinCase(caseV3ById('BT2-029'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, false);
    assert.ok(r.confirmedLinks.includes('UI_SOURCE'));
    assert.ok(!r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
  });

  test('fix2: BT2-029 (tekrarlı partial) yanlış occurrence ile CONFIRMED_WRONG_SOURCE alır', () => {
    const { stepObj } = makeStepWithCard('BT2-029', { occurrence: 1 });
    const r = judgeTwinCase(caseV3ById('BT2-029'), [stepObj], enrichedGt);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_SOURCE'));
    assert.ok(!r.confirmedLinks.includes('UI_SOURCE'));
  });

  test('fix2: validate-template-source-gt loop alanı eksik vakayı FAIL eder (fail-closed)', () => {
    assert.equal(validateTemplateSourceGt(rawGt, corpusV3).passCount, 40);
    const badGtCase = structuredClone(rawGt);
    delete badGtCase.cases[0].loop;
    assert.throws(() => validateTemplateSourceGt(badGtCase, corpusV3), /loop field is required/u);
    const badGtExp = structuredClone(rawGt);
    delete badGtExp.cases[0].expectedTemplateSource.loop;
    assert.throws(() => validateTemplateSourceGt(badGtExp, corpusV3), /expectedTemplateSource\.loop is required/u);
  });

  // --- oracle-web-identity: Bağımsız WEB Action Oracle ve CONTROLLER Kartı Testleri ---
  const rawWebActionGt = JSON.parse(readFileSync('tests/bank-twin-v3/web-action-gt.json', 'utf8'));

  test('oracle-web-identity: validate-web-action-gt tüm 24 backend vakayı geçer (PASS)', () => {
    const res = validateWebActionGt(rawWebActionGt, corpusV3);
    assert.equal(res.passCount, 24);
    assert.equal(res.totalBackendCases, 24);
  });

  test('oracle-web-identity: validate-web-action-gt eksik backend vaka veya yerel vaka eklenmesinde FAIL eder (fail-closed)', () => {
    const incompleteGt = structuredClone(rawWebActionGt);
    incompleteGt.cases.pop();
    assert.throws(() => validateWebActionGt(incompleteGt, corpusV3), /24/u);

    const extraLocalGt = structuredClone(rawWebActionGt);
    extraLocalGt.cases[0] = { caseId: 'BT2-001', role: 'WEB', controller: 'Bank.Web.Controllers.DashboardController', action: 'Index', httpMethod: 'GET', file: 'src/Bank.Web/Controllers/DashboardController.cs', line: 21 };
    assert.throws(() => validateWebActionGt(extraLocalGt, corpusV3), /Local UI case/u);
  });

  test('oracle-web-identity: validate-web-action-gt yanlış rol veya bilinmeyen controller durumunda FAIL eder', () => {
    const badRoleGt = structuredClone(rawWebActionGt);
    badRoleGt.cases[0].role = 'API';
    assert.throws(() => validateWebActionGt(badRoleGt, corpusV3), /role must be 'WEB'/u);

    const badCtrlGt = structuredClone(rawWebActionGt);
    badCtrlGt.cases[0].controller = 'Bank.Web.Controllers.NonExistentController';
    assert.throws(() => validateWebActionGt(badCtrlGt, corpusV3), /unknown controller class/u);
  });

  const makeBackendStep = (caseId, method, path, cards = []) => {
    const pId = pathId(path);
    const s = step([{ method, path, pathId: pId, type: 'Document', staticAsset: false }], cards);
    s.caseId = caseId;
    s.trace.networkCausality = { confirmedCount: 1, operations: [{ method, path, pathId: pId, status: 'NETWORK_CAUSALITY_CONFIRMED' }] };
    return s;
  };

  test('oracle-web-identity: doğru WEB kart → CONTROLLER kazanır ve wrongConfirmed=false', () => {
    const card = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.AccountsController',
      action: 'Detail',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/AccountsController.cs',
      line: 34
    };
    const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [card]);
    const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, rawWebActionGt);
    assert.equal(r.wrongConfirmed, false, 'Doğru WEB kartında çelişki olmamalı ve wrongConfirmed false olmalı');
    assert.ok(r.confirmedLinks.includes('CONTROLLER'), 'CONTROLLER seviyesi onaylanmalı');
    assert.equal(r.deepestConfirmedLink, 'CONTROLLER');
    assert.equal(r.contradictions.length, 0);
  });

  test('oracle-web-identity: API rol kart → CONFIRMED_WRONG_CONTROLLER (WRONG)', () => {
    const card = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'API',
      controller: 'Bank.Web.Controllers.AccountsController',
      action: 'Detail',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/AccountsController.cs',
      line: 34
    };
    const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [card]);
    const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, rawWebActionGt);
    assert.equal(r.wrongConfirmed, true, 'API rolü WRONG üretmeli');
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));
    assert.ok(!r.confirmedLinks.includes('CONTROLLER'), 'Yanlış kart CONTROLLER linkini kazanamaz');
  });

  test('oracle-web-identity: yanlış action → CONFIRMED_WRONG_CONTROLLER (WRONG)', () => {
    const card = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.AccountsController',
      action: 'Index',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/AccountsController.cs',
      line: 19
    };
    const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [card]);
    const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, rawWebActionGt);
    assert.equal(r.wrongConfirmed, true, 'Yanlış action WRONG üretmeli');
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));
    assert.ok(!r.confirmedLinks.includes('CONTROLLER'));
  });

  test('oracle-web-identity: yanlış controller tipi → CONFIRMED_WRONG_CONTROLLER (WRONG)', () => {
    const card = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.CardsController',
      action: 'Detail',
      httpMethod: 'GET'
    };
    const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [card]);
    const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, rawWebActionGt);
    assert.equal(r.wrongConfirmed, true);
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));
    assert.ok(!r.confirmedLinks.includes('CONTROLLER'));
  });

  test('oracle-web-identity: POST vakada redirect GET action → CONFIRMED_WRONG_CONTROLLER (WRONG)', () => {
    const cardRedirectGet = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.AccountsController',
      action: 'Detail',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/AccountsController.cs',
      line: 34
    };
    const s = makeBackendStep('BT2-020', 'POST', '/accounts/1/settings', [cardRedirectGet]);
    const r = judgeTwinCase(caseV3ById('BT2-020'), [s], null, rawWebActionGt);
    assert.equal(r.wrongConfirmed, true, 'Redirect GET action WRONG üretmeli');
    assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));
    assert.ok(!r.confirmedLinks.includes('CONTROLLER'));

    const cardCorrectPost = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.AccountsController',
      action: 'Settings',
      httpMethod: 'POST',
      file: 'src/Bank.Web/Controllers/AccountsController.cs',
      line: 64
    };
    const sPost = makeBackendStep('BT2-020', 'POST', '/accounts/1/settings', [cardCorrectPost]);
    const rPost = judgeTwinCase(caseV3ById('BT2-020'), [sPost], null, rawWebActionGt);
    assert.equal(rPost.wrongConfirmed, false, 'Doğru POST action başarılı olmalı');
    assert.ok(rPost.confirmedLinks.includes('CONTROLLER'));
  });

  test('oracle-web-identity: kimliksiz kart → UNKNOWN (fail-closed, CONTROLLER sayılmaz)', () => {
    const cardNoIdentity = {
      type: 'CONTROLLER',
      state: 'CONFIRMED'
    };
    const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [cardNoIdentity]);
    const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, rawWebActionGt);
    assert.equal(r.wrongConfirmed, null, 'Kimliksiz kart UNKNOWN kalmalı (fail-closed)');
    assert.ok(!r.confirmedLinks.includes('CONTROLLER'), 'Kimliksiz kart CONTROLLER sayılmamalı');
    assert.equal(r.contradictions.length, 0, 'Çelişki değil oracle eksikliği olmalı');
  });

  test('oracle-web-identity: çoklu action (Transfers.Create GET → Index) için routeun seçtiği action Create olmalı', () => {
    const cardWrongIndex = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.TransfersController',
      action: 'Index',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/TransfersController.cs',
      line: 19
    };
    const sWrong = makeBackendStep('BT2-031', 'GET', '/transfers/create', [cardWrongIndex]);
    const rWrong = judgeTwinCase(caseV3ById('BT2-031'), [sWrong], null, rawWebActionGt);
    assert.equal(rWrong.wrongConfirmed, true, 'Route Create iken Index kartı WRONG olmalı');
    assert.ok(rWrong.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));

    const cardCorrectCreate = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.TransfersController',
      action: 'Create',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/TransfersController.cs',
      line: 46
    };
    const sCorrect = makeBackendStep('BT2-031', 'GET', '/transfers/create', [cardCorrectCreate]);
    const rCorrect = judgeTwinCase(caseV3ById('BT2-031'), [sCorrect], null, rawWebActionGt);
    assert.equal(rCorrect.wrongConfirmed, false);
    assert.ok(rCorrect.confirmedLinks.includes('CONTROLLER'));
  });

  test('oracle-web-identity: CardsController çoğul Details action adı doğrulanır', () => {
    const cardSingular = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.CardsController',
      action: 'Detail',
      httpMethod: 'GET'
    };
    const sSingular = makeBackendStep('BT2-021', 'GET', '/cards/1', [cardSingular]);
    const rSingular = judgeTwinCase(caseV3ById('BT2-021'), [sSingular], null, rawWebActionGt);
    assert.equal(rSingular.wrongConfirmed, true);
    assert.ok(rSingular.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));

    const cardPlural = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.CardsController',
      action: 'Details',
      httpMethod: 'GET',
      file: 'src/Bank.Web/Controllers/CardsController.cs',
      line: 25
    };
    const sPlural = makeBackendStep('BT2-021', 'GET', '/cards/1', [cardPlural]);
    const rPlural = judgeTwinCase(caseV3ById('BT2-021'), [sPlural], null, rawWebActionGt);
    assert.equal(rPlural.wrongConfirmed, false);
    assert.ok(rPlural.confirmedLinks.includes('CONTROLLER'));
  });

  test('oracle-web-identity: Card limit ve freeze POST vakaları kendi POST actionlarını bekler', () => {
    const cardLimit = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.CardsController',
      action: 'UpdateLimit',
      httpMethod: 'POST',
      file: 'src/Bank.Web/Controllers/CardsController.cs',
      line: 33
    };
    const sLimit = makeBackendStep('BT2-024', 'POST', '/cards/1/limit', [cardLimit]);
    const rLimit = judgeTwinCase(caseV3ById('BT2-024'), [sLimit], null, rawWebActionGt);
    assert.equal(rLimit.wrongConfirmed, false);
    assert.ok(rLimit.confirmedLinks.includes('CONTROLLER'));

    const cardFreeze = {
      type: 'CONTROLLER',
      state: 'CONFIRMED',
      role: 'WEB',
      controller: 'Bank.Web.Controllers.CardsController',
      action: 'Freeze',
      httpMethod: 'POST',
      file: 'src/Bank.Web/Controllers/CardsController.cs',
      line: 40
    };
    const sFreeze = makeBackendStep('BT2-025', 'POST', '/cards/1/freeze', [cardFreeze]);
    const rFreeze = judgeTwinCase(caseV3ById('BT2-025'), [sFreeze], null, rawWebActionGt);
    assert.equal(rFreeze.wrongConfirmed, false);
    assert.ok(rFreeze.confirmedLinks.includes('CONTROLLER'));
  });

test('SEGMENTS.V2 ensures independent declaredPage navigation immediately before every single case (izolasyon)', () => {
  const flat = SEGMENTS.V2;
  for (const c of corpusV3.cases) {
    const idx = flat.findIndex(s => s.caseId === c.id);
    assert.ok(idx > 0, `${c.id} must be in SEGMENTS.V2 and not first`);
    let foundNav = false;
    for (let j = idx - 1; j >= 0; j--) {
      if (flat[j].type === 'navigate') {
        assert.equal(flat[j].path, c.page, `${c.id} must have navigate to declaredPage ${c.page} immediately before setup/interaction`);
        foundNav = true;
        break;
      }
      if (flat[j].type === 'click' || flat[j].type === 'key') {
        break;
      }
    }
    assert.ok(foundNav, `${c.id} must be preceded by fresh navigate to ${c.page}`);
  }
});
}
