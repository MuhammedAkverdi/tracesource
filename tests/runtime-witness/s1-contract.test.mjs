import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { RuntimeWitnessSession, handshakeTranscript, verifyWitnessPackage, verifyWitnessRuntime,
  verifyWitnessLaunch, verifyWitnessChannel } from '../../pilot/runtime/runtime-witness-session.mjs';
import { RuntimeWitnessIndex, parseWitnessEvent } from '../../pilot/runtime/runtime-witness-index.mjs';
import { composeRuntimeWitness, composeBackgroundWitness, assertObservedOnly, exportRuntimeWitnessCounts } from '../../packages/evidence-model/src/runtime-witness.js';
import { launchBankApp } from '../../pilot/runtime/runtime-witness-launch.mjs';

// Executable policy attacks, not a claim that CLR/VS/real-bank runtime attacks ran.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/s1-attacks.json', import.meta.url)));
const webId = '11111111-1111-1111-1111-111111111111', apiId = '22222222-2222-2222-2222-222222222222';
const mvid = '33333333-3333-3333-3333-333333333333', sessionId = '44444444-4444-4444-4444-444444444444';
const traceId = 'a'.repeat(32), rootSpan = '1'.repeat(16), outSpan = '2'.repeat(16), apiSpan = '3'.repeat(16);
const token = 0x06000001, ticks = '639000000000000000';
function graph() {
  return {
    web: { processInstanceId: webId, role: 'WEB', traceId, spanId: rootSpan, parentSpanId: '0'.repeat(16),
      requestId: 1, started: true, stopped: true, actionStarted: true, actionStopped: true,
      startedAt: 1, stoppedAt: 10, actionStartedAt: 2, actionStoppedAt: 9, actionMvid: mvid, actionToken: token },
    outgoing: { processInstanceId: webId, role: 'WEB', traceId, spanId: outSpan, parentSpanId: rootSpan,
      requestId: 1, started: true, stopped: true, actionStarted: true, actionStopped: true,
      ownerSpanId: rootSpan, startedAt: 3, stoppedAt: 8, refitMvid: mvid, refitToken: token },
    api: { processInstanceId: apiId, role: 'API', traceId, spanId: apiSpan, parentSpanId: outSpan,
      requestId: 1, started: true, stopped: true, actionStarted: true, actionStopped: true,
      startedAt: 4, stoppedAt: 7, actionStartedAt: 5, actionStoppedAt: 6, actionMvid: mvid, actionToken: token }
  };
}
function registry() { return { sessionId, processes: new Set([webId, apiId]), metadata: new Set([`${mvid}:${token}`]), routes: new Set([token]) }; }
function event(overrides = {}) { return { protocol: 1, sessionId, processInstanceId: webId, sequence: 1, kind: 'REQUEST',
  requestId: 1, phase: 'START', traceId, spanId: rootSpan, parentSpanId: '0'.repeat(16), ...overrides }; }
const raw = value => JSON.stringify(value);
function runtime() { return { hookTfm: 'net5.0', clr: 9, host: 'FRAMEWORK_DEPENDENT', hotReload: 'CLOSED',
  runtimeCompilation: 'CLOSED', listener: 'SUPPORTED', refit: 'SUPPORTED', realRuntimeTested: true }; }
function channel() { return { kind: 'WINDOWS_NAMED_PIPE', remote: false, operatorOnly: true, serverVerified: true, bridgeVerified: true }; }
function launch() { return { existingHooksVerified: true, readonly: true, mode: 'DLL' }; }
function pkg() {
  const hookBytes = Buffer.from('SYNTHETIC_OFFLINE_PACKAGE');
  const hash = createHash('sha256').update(hookBytes).digest('hex');
  return { hookBytes, hookSha256: hash, loadedSha256: hash, packageDigest: 'offline-pin', offlinePin: 'offline-pin',
    loadedMvid: mvid, hookMvid: mvid, loadedVerified: true, aclVerified: true };
}
function auth() {
  const s = new RuntimeWitnessSession();
  const p = { role: 'WEB', pid: 100, startTimeUtcTicks: ticks, entryMvid: mvid, ancestryVerified: true };
  const registered = s.register(p); const id = registered.processInstanceId;
  const h = { protocol: 1, sessionId: s.sessionId, processInstanceId: id, role: p.role, pid: p.pid,
    startTimeUtcTicks: ticks, entryMvid: mvid, hookMvid: mvid, hookSha256: 'c'.repeat(64),
    capabilities: 'MVC_HTTP_W3C', challenge: s.challenge(id), scope: 'WITNESS' };
  const sign = () => createHmac('sha256', Buffer.from(s.childEnvironment().TRACE_RW_TOKEN, 'hex')).update(handshakeTranscript(h)).digest('hex');
  const os = { ...p, alive: true };
  return { s, h, os, sign, clean: () => { const a = auth(); const result = a.s.authenticate(a.h, a.os, a.sign()); a.s.close(); return result; } };
}
function idx() { const i = new RuntimeWitnessIndex(registry()); i.register(webId, 'WEB'); i.register(apiId, 'API'); return i; }
const attacks = new Map();
function add(numbers, body, clean) { for (const n of numbers) attacks.set(`S1-A${String(n).padStart(3, '0')}`, { body, clean }); }
add([1], () => verifyWitnessPackage({ ...pkg(), hookBytes: Buffer.from('MUTATED') }), () => verifyWitnessPackage(pkg()));
add([2], () => verifyWitnessPackage({ ...pkg(), packageDigest: 'changed', hookSha256: pkg().hookSha256 }), () => verifyWitnessPackage(pkg()));
add([3], () => verifyWitnessPackage({ ...pkg(), loadedMvid: apiId }), () => verifyWitnessPackage(pkg()));
add([4], () => verifyWitnessPackage({ ...pkg(), loadedVerified: false }), () => verifyWitnessPackage(pkg()));
add([5,6,7,8,9,10,11,12,13,14,15,16], n => {
  const a = auth(); let proof = a.sign();
  switch (n) {
    case 5: proof = 'f'.repeat(64); break;
    case 6: a.h.scope = 'BROWSER'; break;
    case 7: a.h.sessionId = sessionId; break;
    case 8: assert.equal(a.s.authenticate(a.h, a.os, proof).state, 'OBSERVED'); break;
    case 9: a.h.challenge = 'd'.repeat(64); break;
    case 10: a.s.close(); break;
    case 11: a.os.pid = 101; break;
    case 12: a.os.startTimeUtcTicks = '639000000000000001'; break;
    case 13: a.os.alive = false; break;
    case 14: a.h.entryMvid = apiId; proof = a.sign(); break;
    case 15: a.h.role = 'API'; proof = a.sign(); break;
    case 16: a.os.ancestryVerified = false; break;
  }
  const result = a.s.authenticate(a.h, a.os, proof); a.s.close(); return result;
}, () => { const a = auth(); return a.clean(); });
add([17], () => { const s = new RuntimeWitnessSession(); const p = { role: 'WEB', pid: 100, startTimeUtcTicks: ticks, ancestryVerified: true, entryMvid: mvid };
  s.register(p); const result = s.register({ ...p, pid: 101 }); s.close(); return result; }, () => { const a = auth(); return a.clean(); });
add([18,19,20,21,22,23], n => {
  const c = channel();
  if (n === 18) c.kind = 'FILE'; if (n === 19) c.remote = true; if (n === 20) c.operatorOnly = false;
  if (n === 21) c.serverVerified = false; if (n === 22) c.kind = 'HTTP'; if (n === 23) c.bridgeVerified = false;
  return verifyWitnessChannel(c);
}, () => verifyWitnessChannel(channel()));
add([24,60,61,62], n => assertObservedOnly(n === 60 ? { level: 'CONFIRMED', confirmedClaims: 1 }
  : n === 62 ? { inputVerified: false } : { uiRoot: 'forged-ui-root' }), () => assertObservedOnly({}));
add([25,26,27,28,29,30,31,32,33,64], n => {
  const g = graph();
  if (n === 25) g.outgoing.ownerSpanId = '9'.repeat(16);
  if (n === 26) g.web.rootAmbiguous = true;
  if (n === 27) g.api.parentSpanId = rootSpan;
  if (n === 28) g.outgoing.background = true;
  if (n === 29) g.outgoing.redirect = true;
  if (n === 30) g.api.traceId = 'b'.repeat(32);
  if (n === 31) g.outgoing.traceId = '';
  if (n === 32) g.siblings = [{ traceId, spanId: outSpan }];
  if (n === 33) g.api.stopped = false;
  if (n === 64) g.request = { requestId: 2 };
  return composeRuntimeWitness(g);
}, () => composeRuntimeWitness(graph()));
add([34,35,36,37,38], n => {
  const i = idx();
  if (n === 34) return i.ingest(webId, raw(event({ sequence: 2 })));
  if (n === 35) return i.ingest(webId, raw(event()), { collectorError: true });
  if (n === 37) return i.ingest(webId, raw(event()), { elapsedMs: 101 });
  if (n === 38) return i.ingest(webId, raw(event()), { connected: false });
  for (let s = 1; s <= 256; s++) assert.equal(i.ingest(webId, raw(event({ sequence: s, requestId: s }))).state, 'OBSERVED');
  return i.ingest(webId, raw(event({ sequence: 257, requestId: 257 })));
}, () => idx().ingest(webId, raw(event())));
add([39,40,41,42,43,44,45,46,47,48,49,50], n => {
  let e = event(), value;
  if (n === 39) e.extra = 'CANARY'.repeat(800);
  if (n === 40) e.extra = { a: { b: { c: { d: true } } } };
  if (n === 41) e.url = 'SYNTHETIC_URL_CANARY';
  if (n === 42) e.header = 'SYNTHETIC_TOKEN_CANARY';
  if (n === 43) e.body = 'SYNTHETIC_BODY_CANARY';
  if (n === 44) e.sql = 'SYNTHETIC_DB_CANARY';
  if (n === 45) e.exception = 'SYNTHETIC_EXCEPTION_CANARY';
  if (n === 46) value = '{';
  if (n === 47) value = raw(e).replace('"protocol":1', '"protocol":1,"protocol":1');
  if (n === 48) e.requestId = null;
  if (n === 49) e.protocol = 2;
  if (n === 50) e.processInstanceId = mvid;
  return parseWitnessEvent(value ?? raw(e), registry());
}, () => parseWitnessEvent(raw(event()), registry()));
add([51,52,53,54,55,56], n => {
  const r = runtime();
  if (n === 51) r.hotReload = 'OPEN'; if (n === 52) r.runtimeCompilation = 'OPEN'; if (n === 53) r.listener = 'UNKNOWN';
  if (n === 54) r.hookTfm = 'net9.0'; if (n === 55) r.realRuntimeTested = false; if (n === 56) r.host = 'AOT';
  return verifyWitnessRuntime(r);
}, () => verifyWitnessRuntime(runtime()));
add([57,58,59], n => {
  const l = launch();
  if (n === 57) l.existingHooksVerified = false; if (n === 58) { l.mode = 'VS'; l.envInherited = false; }
  if (n === 59) l.build = true;
  return verifyWitnessLaunch(l);
}, () => verifyWitnessLaunch(launch()));
add([63], () => exportRuntimeWitnessCounts({ observed: 1, unverified: 0, stopped: 0, rejected: 0, confirmedClaims: 0,
  traceId: 'SYNTHETIC_ID_CANARY' }), () => exportRuntimeWitnessCounts({ observed: 1, unverified: 0, stopped: 0, rejected: 0, confirmedClaims: 0 }));

test('64 fixture attacks execute production policy mutations with clean controls (unit boundary)', async t => {
  assert.equal(fixture.attacks.length, 64); assert.equal(attacks.size, 64);
  for (const spec of fixture.attacks) await t.test(`${spec.id} ${spec.reject_gate}`, () => {
    const attack = attacks.get(spec.id); assert.ok(attack);
    const n = Number(spec.id.slice(-3)), actual = attack.body(n);
    assert.equal(actual.code, spec.expected.code); assert.equal(actual.gate, spec.reject_gate);
    assert.equal(actual.state, spec.expected.status); assert.equal(actual.confirmedClaims, 0);
    const clean = attack.clean(); assert.equal(clean.state ?? 'OBSERVED', 'OBSERVED'); assert.equal(clean.confirmedClaims, 0);
    assert.ok(!JSON.stringify(actual).includes('CANARY'));
    assert.equal(composeRuntimeWitness(graph()).state, 'OBSERVED');
  });
});
test('12 fixture positives are registered; external runtime controls cannot be represented as unit PASS', async t => {
  assert.equal(fixture.positive_controls.length, 12);
  for (const p of fixture.positive_controls) {
    const n = Number(p.id.slice(-2));
    if (n <= 5 || n >= 11) {
      await t.test(p.id, { skip: 'NOT_RUN: real CLR/read-only/broken-sink/twin gates are in s1-runtime-matrix.ps1/s1-twin.mjs' }, () => {});
      continue;
    }
    await t.test(`${p.id} policy positive`, () => {
      const g = graph();
      if (n === 6) {
        const second = graph(); second.web.requestId = second.outgoing.requestId = 2;
        assert.equal(composeRuntimeWitness(g).state, 'OBSERVED'); assert.equal(composeRuntimeWitness(second).state, 'OBSERVED');
      }
      if (n === 7) {
        const retry = graph(); retry.outgoing.spanId = retry.api.parentSpanId = '7'.repeat(16);
        assert.equal(composeRuntimeWitness(retry).state, 'OBSERVED');
      }
      if (n === 8) { g.outgoing.background = true; const result = composeBackgroundWitness(g); assert.equal(result.state, 'OBSERVED'); assert.equal(result.uiRoot, null); }
      if (n === 9) { g.outgoing.redirect = true; g.outgoing.separateAttempt = true; }
      if (n === 10) {
        const second = graph(); second.web.spanId = second.outgoing.ownerSpanId = second.outgoing.parentSpanId = '8'.repeat(16);
        second.outgoing.spanId = second.api.parentSpanId = '9'.repeat(16); second.api.spanId = 'a'.repeat(16);
        assert.equal(composeRuntimeWitness(second).state, 'OBSERVED');
      }
      if (n !== 8) { const result = composeRuntimeWitness(g); assert.equal(result.state, 'OBSERVED'); assert.equal(result.confirmedClaims, 0); assert.equal(result.uiRoot, null); }
    });
  }
});
test('duplicate escaped keys, overflow, missing required keys and unknown fields fail closed', () => {
  assert.equal(parseWitnessEvent(raw(event()).replace('"protocol":1', '"protocol":1,"pro\\u0074ocol":1'), registry()).code, 'TRACE_STOPPED_RW_S1_DUPLICATE_KEY');
  for (const changes of [{ sequence: 1e30 }, { phase: null }, { traceId: '0'.repeat(32) }, { kind: '__proto__' }])
    assert.notEqual(parseWitnessEvent(raw(event(changes)), registry()).state, 'OBSERVED');
  const missing = event(); delete missing.requestId; assert.notEqual(parseWitnessEvent(raw(missing), registry()).state, 'OBSERVED');
});
test('sink failure stops only affected process epoch', () => {
  const i = idx(); i.ingest(webId, raw(event()), { connected: false });
  assert.equal(i.ingest(apiId, raw(event({ processInstanceId: apiId }))).state, 'OBSERVED');
  assert.equal(i.ingest(webId, raw(event())).state, 'TRACE_STOPPED');
});
test('plain HttpClient remains observed with method binding unverified', () => {
  const g = graph(); delete g.outgoing.refitMvid; delete g.outgoing.refitToken;
  assert.equal(composeRuntimeWitness(g).methodBinding, 'UNVERIFIED');
  assert.equal(parseWitnessEvent(raw(event({ kind: 'HTTP_OUT', outgoingId: 1, verb: 'GET' })), registry()).state, 'OBSERVED');
});
test('launcher rejects build, restore, attach and arbitrary executable without executing', () => {
  let executions = 0; const run = () => { executions++; };
  for (const command of ['dotnet run', 'devenv', 'cmd', 'powershell', 'dotnet']) {
    const result = launchBankApp(['--role', 'WEB', '--', command, command === 'dotnet' ? 'run' : 'C:\\example\\app.dll'], { run });
    assert.equal(result.exit, 1);
  } assert.equal(executions, 0);
});

test('raw collector composes distinct same-trace roots and refuses a reused request ID', () => {
  const i = idx(), sequence = new Map([[webId, 0], [apiId, 0]]);
  const push = (id, value) => {
    const next = sequence.get(id) + 1; sequence.set(id, next);
    const result = i.ingest(id, raw(event({ ...value, processInstanceId: id, sequence: next })));
    assert.equal(result.state, 'OBSERVED');
    assert.ok(i.drain(id).every(r => r.state === 'OBSERVED'));
  };
  for (const n of [1, 2]) {
    const w = String(n + 3).repeat(16), o = String(n + 5).repeat(16), a = String(n + 7).repeat(16);
    const root = { requestId: n, spanId: w, parentSpanId: String(n).repeat(16) };
    const peer = { requestId: n, spanId: a, parentSpanId: o };
    const action = { kind: 'ACTION', actionMvid: mvid, actionToken: token, routeId: token, verb: 'GET' };
    push(webId, root); push(webId, { ...root, ...action });
    const outgoing = { requestId: n, spanId: o, parentSpanId: w, kind: 'HTTP_OUT', outgoingId: n, verb: 'GET', refitMvid: mvid, refitToken: token };
    push(webId, outgoing); push(apiId, peer); push(apiId, { ...peer, ...action });
    push(apiId, { ...peer, ...action, phase: 'STOP' }); push(apiId, { ...peer, phase: 'STOP' });
    push(webId, { ...outgoing, phase: 'STOP' }); push(webId, { ...root, ...action, phase: 'STOP' });
    push(webId, { ...root, phase: 'STOP' });
  }
  assert.equal(i.observations().filter(r => r.state === 'OBSERVED').length, 2);
  assert.equal(i.counts().confirmedClaims, 0);
  const result = i.ingest(webId, raw(event({ sequence: sequence.get(webId) + 1, requestId: 1 })));
  assert.equal(result.state, 'OBSERVED');
  assert.equal(i.drain(webId)[0].code, 'TRACE_STOPPED_RW_S1_SEQUENCE');
  assert.equal(i.counts().stopped, 1);
});
