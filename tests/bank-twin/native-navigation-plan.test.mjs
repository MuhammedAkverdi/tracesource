import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SEGMENTS } from './twin-segments.mjs';
import { nativeNavigationKind } from './native-navigation-plan.mjs';
import { assertTwinBranch } from './run-twin-score.mjs';

const corpus = JSON.parse(readFileSync(new URL('../bank-twin-v3/corpus.json', import.meta.url)));
const kind = (id, enabled = true) => {
  const step = SEGMENTS.V3.find(s => s.caseId === id);
  return nativeNavigationKind(step, corpus.cases.find(c => c.id === id).category, enabled);
};
test('native POST, submitter and implicit Enter arm submit rather than click', () => {
  for (const id of ['020', '024', '025', '026', '027', '030', '040'])
    assert.equal(kind('BT2-' + id), 'FORM_NATIVE');
});
test('nine historical native anchors retain LINK_NAV; JS navigation gains no form authority', () => {
  for (const id of ['016', '017', '018', '019', '021', '022', '023', '028', '029'])
    assert.equal(kind('BT2-' + id), 'LINK_NAV');
});
test('NAV off overrides metadata; malformed fixture metadata refuses the plan', () => {
  assert.equal(kind('BT2-030', false), null);
  assert.throws(() => nativeNavigationKind({ navigationKind: 'SCRIPT' }, 'navigation', true), /TWIN_NAVIGATION_KIND_INVALID/);
});

test('seven inline K5 fixtures and delegated K7 select JS_LOCATION without granting evidence', () => {
  for (const id of ['031', '032', '033', '034', '035', '036', '037', '039'])
    assert.equal(kind('BT2-' + id), 'JS_LOCATION');
  assert.equal(kind('BT2-039', false), null);
  assert.equal(nativeNavigationKind({ caseId: 'BT2-039', navigationKind: null }, 'navigation', true), null);
  assert.equal(nativeNavigationKind({ caseId: 'BT2-039', navigationKind: 'LINK_NAV' }, 'navigation', true), 'LINK_NAV');
});

test('detached score requires an explicit exact branch contract', () => {
  assertTwinBranch('feat/nav-forms');
  assertTwinBranch('', '');
  assert.throws(() => assertTwinBranch(''), /TWIN_BRANCH_MISMATCH/);
  assert.throws(() => assertTwinBranch('feat/other', ''), /TWIN_BRANCH_MISMATCH/);
  assert.throws(() => assertTwinBranch('', null), /TWIN_BRANCH_MISMATCH/);
});
