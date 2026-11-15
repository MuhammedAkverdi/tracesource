import assert from 'node:assert/strict';
import test from 'node:test';
import { page, hostLinked } from './a2-harness.mjs';

test('A1 select: an interaction arm preserves exact click execution links', () => {
  const p = page();
  p.document.addEventListener('click', () => {});
  p.arm(false, 'interaction');
  p.document.dispatchEvent(new Event('click'));
  assert.ok(p.current.captured);
  assert.equal(p.kind('BIND')[0][3], 'click');
  assert.equal(hostLinked(p).length, 1);
});
for (const mode of ['click', 'change', 'interaction']) {
  test(`A1 select: synthetic change cannot bind ${mode}, even with the test-only trust bypass`, () => {
    const p = page();
    p.document.addEventListener('change', () => {});
    p.arm(false, mode);
    p.document.dispatchEvent(new Event('change'));
    assert.equal(p.current.captured, null);
    assert.equal(p.kind('BIND').length, 0);
    assert.equal(p.kind('SELECT').length, 0);
    assert.deepEqual(hostLinked(p), []);
  });
}
test('A1 select: synthetic precursor, input, change and click cannot manufacture a trusted interaction', () => {
  const p = page();
  p.arm(true, 'interaction');
  for (const type of ['pointerdown', 'keydown', 'input', 'change', 'click']) p.document.dispatchEvent(new Event(type));
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('SELECT').length, 0);
});

for (const proof of ['missing', 'forged', 'other-arm', 'valid']) {
  test(`A1 select: native realm exclusion requires a host signature (${proof})`, () => {
    const p = page();
    const armed = p.arm(true, 'interaction');
    const realmAuth = proof === 'valid' ? p.mac(`select-realms|${armed.armId}|${armed.armKey}`) :
      proof === 'other-arm' ? p.mac(`select-realms|trace-arm-${'a'.repeat(32)}|${armed.armKey}`) :
      proof === 'forged' ? 'a'.repeat(64) : undefined;
    const nextId = 'trace-arm-' + 'b'.repeat(32);
    p.registry.executionStage(nextId, () => {}, () => false);
    const signed = proof === 'valid' ? p.mac(`select-realms|${nextId}|${armed.armKey}`) : realmAuth;
    const ack = p.registry.executionArm(nextId, armed.armKey,
      p.mac(`arm|${nextId}|${armed.armKey}|1|interaction`), true, 'interaction', signed);
    assert.match(ack, /^ACK\|/);
    const snapshot = JSON.parse(p.registry.executionSnapshot(nextId, p.mac('snapshot|' + nextId)));
    assert.equal(snapshot.selectProof.hostRealmClean, proof === 'valid');
    assert.equal(snapshot.selectProof.tainted, true, 'Node has no native DOM selection proof');
  });
}
