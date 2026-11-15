import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeWitnessBrowserLaunches } from '../../../pilot/runtime/runtime-witness-browser-launch.mjs';
const session = '11111111-1111-1111-1111-111111111111';
const event = { sessionId: session, processInstanceId: '22222222-2222-2222-2222-222222222222', role: 'WEB',
  pid: 12, startTimeUtcTicks: '638954000000000000', entryMvid: '33333333-3333-3333-3333-333333333333', browserBootstrap: true };
const create = () => new RuntimeWitnessBrowserLaunches(session, { receiverPid: 10 }, { s2Hash: 'a'.repeat(64), bootstrapMvid: event.entryMvid });
test('launch selector exists only after authenticated registration and closes on STOP/EOF', () => {
  const ledger = create(); assert.equal(ledger.read(), null); assert.equal(ledger.register(event), true);
  assert.equal(ledger.read().pid, 12); assert.equal(ledger.read().process, event.processInstanceId);
  assert.equal(Object.hasOwn(ledger.read(), 'confirmedClaims'), false);
  ledger.stop(event.processInstanceId); assert.equal(ledger.read(), null);
  ledger.close(); assert.equal(ledger.register(event), false); assert.equal(ledger.read(), null);
});
test('foreign, duplicate, PID alias and malformed registrations permanently close selectors', () => {
  for (const change of [{ sessionId: 'foreign' }, { pid: 0 }, { startTimeUtcTicks: '1' }, { entryMvid: 'bad' }]) {
    const ledger = create(); assert.equal(ledger.register({ ...event, ...change }), false); assert.equal(ledger.read(), null);
  }
  for (const change of [{}, { processInstanceId: '44444444-4444-4444-4444-444444444444' }]) {
    const ledger = create(); ledger.register(event); assert.equal(ledger.register({ ...event, ...change }), false);
    assert.equal(ledger.read(), null);
  }
});
test('multiple WEB epochs and S1 without S2 never select a product launch', () => {
  const ledger = create(); ledger.register(event);
  ledger.register({ ...event, pid: 13, processInstanceId: '44444444-4444-4444-4444-444444444444' });
  assert.equal(ledger.read(), null);
  const s1 = new RuntimeWitnessBrowserLaunches(session, {}, null); s1.register(event); assert.equal(s1.read(), null);
});
test('a hook-mapped process without the pinned actual bootstrap cannot obtain a product selector', () => {
  for (const change of [{ browserBootstrap: false }, { entryMvid: '44444444-4444-4444-4444-444444444444' }]) {
    const ledger = create(); assert.equal(ledger.register({ ...event, ...change }), true); assert.equal(ledger.read(), null);
  }
});
