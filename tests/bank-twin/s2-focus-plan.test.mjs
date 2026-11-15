import test from 'node:test';
import assert from 'node:assert/strict';
import { getTwinConfig, selectS2FocusPlan, s2MeasurementExit } from './run-twin-score.mjs';
const ids = ['BT2-016','BT2-020','BT2-001'];
test('G8 BT2-001 focus retains its original navigation and excludes every other case', () => {
  const plan = selectS2FocusPlan(getTwinConfig('v3').segments, ['BT2-001']);
  assert.deepEqual(plan.filter(s => /^BT2-/.test(s.caseId ?? '')).map(s => s.caseId), ['BT2-001']);
  assert.deepEqual(plan.filter(s => s.type === 'navigate').map(s => s.path), ['/']);
  assert.throws(() => selectS2FocusPlan(getTwinConfig('v3').segments, ['BT2-002']), /TWIN_FOCUS_INVALID/);
});

test('single async action focus preserves its original navigation and independent click', () => {
  const plan = selectS2FocusPlan(getTwinConfig('v3').segments, ['BT2-016']);
  assert.deepEqual(plan.filter(s => s.type === 'navigate').map(s => s.path), ['/']);
  assert.deepEqual(plan.filter(s => /^BT2-/.test(s.caseId ?? '')).map(s => s.caseId), ['BT2-016']);
  assert.throws(() => selectS2FocusPlan(getTwinConfig('v3').segments, ['BT2-030']), /TWIN_FOCUS_INVALID/);
});
test('six-link focus preserves every original page setup with no extra interaction', () => {
  const selected = ['BT2-016','BT2-017','BT2-018','BT2-019','BT2-021','BT2-022'];
  const plan = selectS2FocusPlan(getTwinConfig('v3').segments, selected);
  assert.deepEqual(plan.filter(s => selected.includes(s.caseId)).map(s => s.caseId), selected);
  assert.equal(plan.filter(s => s.type === 'navigate').length, 6);
  assert.equal(plan.filter(s => /^BT2-/.test(s.caseId ?? '')).length, 6);
  assert.throws(() => selectS2FocusPlan(getTwinConfig('v3').segments, selected.slice(0,5)), /TWIN_FOCUS_INVALID/);
});
test('three-case NAV focus retains original page setup and excludes other corpus interactions', () => {
  const plan = selectS2FocusPlan(getTwinConfig('v3').segments, ids);
  assert.deepEqual(plan.filter(s => ids.includes(s.caseId)).map(s => s.caseId), ['BT2-001','BT2-016','BT2-020']);
  assert.deepEqual(plan.filter(s => s.type === 'navigate').map(s => s.path), ['/','/','/accounts/1/settings']);
  assert.equal(plan.filter(s => /^BT2-/.test(s.caseId ?? '')).length, 3);
  assert.equal(plan.filter(s => s.type === 'idle').length, 3);
});
test('partial measurement or unknown oracle cannot pass the S2 gate', () => {
  const ready = { verdict:'MEASURED', summary:{denominator:3,executed:3,wrongConfirmed:0,wrongConfirmedUnknown:0,intentChecksFailed:0,segmentExitFailures:0} };
  assert.equal(s2MeasurementExit(ready),0);
  for (const delta of [{executed:1},{wrongConfirmedUnknown:2},{intentChecksFailed:1},{segmentExitFailures:1}])
    assert.equal(s2MeasurementExit({...ready,summary:{...ready.summary,...delta}}),3);
  assert.equal(s2MeasurementExit({...ready,verdict:'PARTIAL_MEASUREMENT'}),3);
  assert.equal(s2MeasurementExit({...ready,summary:{...ready.summary,wrongConfirmed:1}}),1);
  assert.equal(s2MeasurementExit(null),3);
});
test('invalid or missing setup cannot fall back to forty cases', () => {
  const steps = getTwinConfig('v3').segments;
  assert.throws(() => selectS2FocusPlan(steps, ['BT2-001','BT2-001','BT2-020']), /TWIN_FOCUS_INVALID/);
  assert.throws(() => selectS2FocusPlan(steps.filter(s => s.type !== 'navigate'), ids), /TWIN_FOCUS_SETUP_MISSING/);
  assert.throws(() => selectS2FocusPlan(steps.filter(s => s.caseId !== 'BT2-020'), ids), /TWIN_FOCUS_MISSING_CASE/);
});
