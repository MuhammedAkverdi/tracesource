import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLiveUnmatchedCase, parseOtelSpans, prepareHybridObserveAnalysis, runHybridObserveAnalysis } from '../packages/cli/src/trace-map/observe-chain.js';
import { createObserveAnalysisSession } from '../packages/cli/src/trace-map/observe-analysis-session.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'obs-latency-'));
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'Views', 'Home'), { recursive: true });
  const source = join(repo, 'Views', 'Home', 'Index.cshtml');
  writeFileSync(source, '<button id="go" type="button">go</button>');
  return { dir, repo, source };
}

test('OBS-LATENCY-1: prepared session and ordinary path write byte-identical hybrid output for repeated clicks', () => {
  const { dir, repo } = fixture();
  try {
    const events = [];
    const preparedStatic = prepareHybridObserveAnalysis({ repo, out: join(dir, 'prepare'), onTiming: stage => events.push(stage) });
    const traceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const parentSpanId = 'bbbbbbbbbbbbbbbb';
    const spanId = 'cccccccccccccccc';
    const spans = parseOtelSpans([
      { traceId, spanId, parentSpanId, kind: 'SERVER', serviceName: 'Fixture.Web', httpMethod: 'POST', urlPath: '/Home/Go', httpRoute: 'Home/Go' },
      { traceId, spanId: 'dddddddddddddddd', parentSpanId: spanId, kind: 'CLIENT', dbSystem: 'sqlite', dbStatement: 'UPDATE "FixtureRows" SET "Value" = @p0' }
    ]);
    for (const selector of ['#go', '#not-discovered']) {
      const click = { selector, interaction: 'click', method: 'POST', url: '/Home/Go', traceparent: `00-${traceId}-${parentSpanId}-01` };
      const observed = buildLiveUnmatchedCase({ clickEvent: click, seq: 1, spans });
      assert.equal(observed.observedBound, true);
      assert.deepEqual(observed.observedTables, ['FixtureRows']);
      const input = { repo, spansInput: spans, clicksInput: [click] };
      const ordinary = runHybridObserveAnalysis({ ...input, out: join(dir, 'ordinary') });
      const prepared = runHybridObserveAnalysis({ ...input, out: join(dir, 'prepared'), preparedStatic });
      assert.deepEqual(prepared.cases, ordinary.cases);
      assert.deepEqual(prepared.liveCases, ordinary.liveCases);
      assert.deepEqual(readFileSync(join(dir, 'ordinary', 'hybrid-zincirler.json')), readFileSync(join(dir, 'prepared', 'hybrid-zincirler.json')));
      assert.doesNotMatch(prepared.ozetText, /WRONG_CONFIRMED/);
    }
    assert.equal(events.filter(e => e === 'static_prepare_started').length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('OBS-LATENCY-2: changed bytes with preserved size/mtime and new sources reject stale static context', () => {
  const { dir, repo, source } = fixture();
  try {
    const preparedStatic = prepareHybridObserveAnalysis({ repo, out: join(dir, 'prepare') });
    const before = statSync(source);
    const original = readFileSync(source, 'utf8');
    const run = () => runHybridObserveAnalysis({ repo, out: join(dir, 'out'), preparedStatic });
    writeFileSync(source, original.replace('>go<', '>no<'));
    utimesSync(source, before.atime, before.mtime);
    assert.throws(run, /OBSERVE_STATIC_SOURCE_CHANGED/);
    writeFileSync(source, original);
    const added = join(repo, 'Views', 'Home', 'Added.cshtml');
    writeFileSync(added, '<button id="new">new</button>');
    assert.throws(run, /OBSERVE_STATIC_SOURCE_CHANGED/);
    rmSync(added);
    assert.doesNotThrow(run);
    assert.throws(() => runHybridObserveAnalysis({ repo: dir, out: join(dir, 'other'), preparedStatic }), /OBSERVE_STATIC_CONTEXT_MISMATCH/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('OBS-LATENCY-3: worker prepares once, keeps event loop responsive and drains multiple click analyses', async () => {
  const { dir, repo, source } = fixture();
  const timings = [];
  const session = createObserveAnalysisSession({ repo, out: join(dir, 'prepare'), onTiming: event => timings.push(event) });
  let heartbeats = 0;
  const timer = setInterval(() => heartbeats++, 5);
  try {
    for (const seq of [1, 2]) {
      const summary = await session.analyze({ seq, out: join(dir, `click-${seq}`), records: [{ selector: '#go', interaction: 'click', networkCandidates: [] }], spans: [] });
      assert.ok(summary.cases.length > 0);
      assert.equal(summary.buildLiveCase().observedBound, false);
    }
    assert.ok(heartbeats > 0, 'static preparation must not block the UI thread');
    assert.equal(timings.filter(e => e.stage === 'static_prepare_started').length, 1);
    assert.equal(timings.filter(e => e.stage === 'hybrid_finished').length, 2);
    assert.ok(timings.every(e => Object.keys(e).every(k => ['stage', 'seq', 'atMs'].includes(k))));
    writeFileSync(source, '<button id="changed">changed</button>');
    await assert.rejects(session.analyze({ seq: 3, out: join(dir, 'click-3'), records: [{ selector: '#go' }], spans: [] }), /OBSERVE_STATIC_SOURCE_CHANGED/);
  } finally {
    clearInterval(timer);
    await session.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test('OBS-LATENCY-4: transient Windows span read contention retries; eight persistent failures reject', async () => {
  const { readObserveSpansWithRetry } = await import('../packages/cli/src/trace-map/observe-launcher.js');
  let attempts = 0;
  const busy = Object.assign(new Error('fixture span read busy'), { code: 'EBUSY' });
  const spans = await readObserveSpansWithRetry('fixture', () => {
    if (++attempts < 3) throw busy;
    return '';
  });
  assert.deepEqual(spans, []);
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(readObserveSpansWithRetry('fixture', () => { attempts++; throw busy; }), error => error === busy);
  assert.equal(attempts, 8);
});


test('OBS-LATENCY-5: locked panel rename retries atomically; persistent lock preserves old panel and rejects', async () => {
  const { writeObservePanelAtomic } = await import('../packages/cli/src/trace-map/observe-launcher.js');
  const dir = mkdtempSync(join(tmpdir(), 'obs-panel-lock-'));
  const panel = join(dir, 'panel.json');
  const before = JSON.stringify({currentSeq:1,statusLevel:'GOZLENDI'});
  const after = JSON.stringify({currentSeq:2,statusLevel:'GOZLENDI'});
  const locked = Object.assign(new Error('fixture panel locked'), {code:'EPERM'});
  try {
    writeFileSync(panel, before);
    let attempts = 0;
    writeObservePanelAtomic(panel, after, {pause:() => {}, rename:(from,to) => {
      assert.equal(readFileSync(panel,'utf8'),before, 'readers retain the complete previous document');
      if (++attempts < 3) throw locked;
      renameSync(from,to);
    }});
    assert.equal(attempts,3);
    assert.equal(readFileSync(panel,'utf8'),after);
    attempts = 0;
    assert.throws(() => writeObservePanelAtomic(panel,before,{pause:() => {},rename:() => {attempts++; throw locked;}}),error => error === locked);
    assert.equal(attempts,8);
    assert.equal(readFileSync(panel,'utf8'),after);
    assert.deepEqual(readdirSync(dir),['panel.json']);
    attempts = 0;
    const diskFailure=Object.assign(new Error('fixture disk failure'),{code:'EIO'});
    assert.throws(() => writeObservePanelAtomic(panel,before,{rename:() => {attempts++; throw diskFailure;}}),error => error === diskFailure);
    assert.equal(attempts,1);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
