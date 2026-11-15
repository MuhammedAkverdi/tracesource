import test from 'node:test';
import assert from 'node:assert/strict';
import { bankS2TargetPlan } from './s2-target-plan.mjs';
const app = '11111111-1111-1111-1111-111111111111';
const clr = '22222222-2222-2222-2222-222222222222';
const target = (mvid, row) => ({ mvid, token: 0x06000000 + row });
const recipe = count => ({ mvid: app, methods: Array.from({ length: count }, (_, i) =>
  ({ type: 'Bank.Web.Controllers.AccountsController', name: 'Action' + i, metadataToken: target(app, i + 1).token,
    moveNextToken: target(app, i + 101).token })),
  runtime: { builder: target(clr, 1), dispatchers: [target(clr, 2), target(clr, 3)], completion: target(clr, 4) } });
const profile = { protocol: 1, targets: [target(clr, 99)], async: { stale: true }, browserBootstrap: { stale: true } };

test('all actions and compiler bodies survive a Bank-sized plan above 32 slots', () => {
  const input = recipe(20), result = bankS2TargetPlan(profile, input);
  assert.equal(result.targets.length, 45);
  assert.equal(result.async.kickoffs.length, 20);
  for (const [i, m] of input.methods.entries()) {
    assert.deepEqual(result.targets[result.async.kickoffs[i] - 1], target(app, m.metadataToken & 0xffffff));
    assert.ok(result.targets.some(t => t.mvid === app && t.token === m.moveNextToken));
  }
  assert.deepEqual(result.targets[result.async.builder - 1], input.runtime.builder);
  assert.deepEqual(result.async.dispatchers.map(i => result.targets[i - 1]), input.runtime.dispatchers);
  assert.deepEqual(result.targets[result.async.completion - 1], input.runtime.completion);
  assert.equal(result.browserBootstrap, undefined);
  assert.deepEqual(profile.async, { stale: true });
});
test('64 slots admitted; slot65 and ambiguous identities refused', () => {
  const input = recipe(29);
  input.methods.push({ type: 'Bank.Web.Controllers.AccountsController', name: 'Other', metadataToken: target(app, 90).token });
  assert.equal(bankS2TargetPlan(profile, input).targets.length, 64);
  input.methods.push({ type: 'Bank.Web.Controllers.AccountsController', name: 'Second', metadataToken: target(app, 91).token });
  assert.throws(() => bankS2TargetPlan(profile, input), /TWIN_S2_TARGET_CAPACITY/);
  for (const mutate of [r => { r.methods[1].metadataToken = r.methods[0].metadataToken; },
    r => { r.methods[0].moveNextToken = r.methods[0].metadataToken; },
    r => { r.runtime.dispatchers[1] = r.runtime.dispatchers[0]; },
    r => { r.methods[0].metadataToken = 0x02000001; }, r => { r.mvid = 'invalid'; }]) {
    const r = recipe(2); mutate(r);
    assert.throws(() => bankS2TargetPlan(profile, r), /TWIN_S2_TARGET_IDENTITY/);
  }
});
test('application Main and its compiler body stay outside the controller plan', () => {
  const input = recipe(1); input.methods[0].moveNextToken=null;
  input.methods.push({type:'Program',name:'<Main>$',metadataToken:target(app,90).token,moveNextToken:target(app,91).token});
  const result = bankS2TargetPlan(profile, input);
  assert.equal(result.async, undefined); assert.equal(result.targets.length, 2);
  assert.ok(!result.targets.some(t=>[target(app,90).token,target(app,91).token].includes(t.token)));
  input.methods.shift();
  assert.throws(() => bankS2TargetPlan(profile, input), /TWIN_S2_TARGET_METHODS/);
  input.methods = [];
  assert.throws(() => bankS2TargetPlan(profile, input), /TWIN_S2_TARGET_METHODS/);
});
