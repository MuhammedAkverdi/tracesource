import assert from 'node:assert/strict';
import test from 'node:test';
import { hostLinked } from './a2-harness.mjs';
import { submitPage } from './click-submit-harness.mjs';

function fixture(options) {
  const p = submitPage(options);
  p.form.addEventListener('submit', e => e.preventDefault());
  return p;
}
function closed(p) {
  assert.equal(p.kind('SUBMIT').length, 0);
  assert.equal(p.kind('BIND').length, 0);
  assert.deepEqual(hostLinked(p), []);
  assert.equal(p.snapshot().state, 'CLOSED_UNBOUND');
}
for (const mode of ['interaction', 'submit']) {
  for (const options of [{ kind: 'button', type: 'submit' }, { kind: 'input', type: 'submit' }, { kind: 'input', type: 'image' }]) {
    test(`A1 click submit: trusted ${options.kind}[${options.type}] binds ${mode}`, () => {
      const p = fixture(options); p.arm(mode); p.click();
      assert.equal(p.kind('BIND').length, 0, 'submitter click must wait for submit');
      p.submit();
      assert.equal(p.kind('SUBMIT').length, 1);
      assert.equal(p.kind('BIND')[0][3], 'submit');
      assert.equal(hostLinked(p).length, 1);
      assert.equal(p.snapshot().state, 'SEALED');
    });
  }
  test(`A1 click submit: actual second button is accepted in ${mode}`, () => {
    const p = fixture(); p.arm(mode); p.click(p.second); p.submit(p.second);
    assert.equal(p.kind('SUBMIT').length, 1); assert.equal(hostLinked(p).length, 1);
  });
  test(`A1 click submit: Enter proof remains valid in ${mode}`, () => {
    const p = fixture(); p.arm(mode); p.key('Enter'); p.submit();
    assert.equal(p.kind('SUBMIT').length, 1); assert.equal(hostLinked(p).length, 1);
  });
}
test('A1 click submit: child span click resolves its submitter', () => {
  const p = fixture(); p.arm(); p.click(p.descendant()); p.submit();
  assert.equal(p.kind('SUBMIT').length, 1); assert.equal(hostLinked(p).length, 1);
});
test('A1 click submit: form-associated external button works', () => {
  const p = fixture();
  p.form.children.splice(p.form.children.indexOf(p.button), 1);
  p.document.children.push(p.button); p.button.parent = p.document;
  p.arm(); p.click(); p.submit();
  assert.equal(p.kind('SUBMIT').length, 1); assert.equal(hostLinked(p).length, 1);
});
const negatives = {
  'submit() without click': p => p.form.submit(),
  'requestSubmit() without click': p => p.form.requestSubmit(p.button),
  'trusted submit without precursor': p => p.submit(),
  'synthetic submit dispatch': p => p.form.dispatchEvent(new p.context.SubmitEvent('submit', { submitter: p.button })),
  'synthetic click then trusted submit': p => { p.click(p.button, { trusted: false }); p.submit(); },
  'trusted click then synthetic submit': p => { p.click(); p.submit(p.button, p.form, false); },
  'click preventDefault': p => { p.button.addEventListener('click', e => e.preventDefault()); p.click(); p.submit(); },
  'different submitter': p => { p.click(); p.submit(p.second); },
  'null submitter': p => { p.click(); p.submit(null); },
  'other form': p => { p.click(); p.submit(p.foreign, p.otherForm); },
  'DOM change between click and submit': p => { p.click(); p.mutate(); p.submit(); },
  'DOM write and restore': p => { p.click(); p.mutate(); p.mutate(); p.submit(); },
  'changed button type': p => { p.click(); p.button.buttonType = 'button'; p.submit(); },
  'changed form owner': p => { p.click(); p.button.formOwner = p.otherForm; p.submit(); },
  'disabled submitter': p => { p.click(); p.button.off = true; p.submit(); },
  'next task': p => { p.click(); p.endTask(); p.submit(); },
  'keyboard-like detail=0 click': p => { p.click(p.button, { detail: 0 }); p.submit(); },
  'non-primary button': p => { p.click(p.button, { button: 1 }); p.submit(); },
  'script requestSubmit after click': p => { p.click(); p.form.requestSubmit(p.button); },
  'script submit after click': p => { p.click(); p.form.submit(); p.submit(); },
  'click handler submits another form': p => { p.button.addEventListener('click', () => p.otherForm.requestSubmit(p.foreign)); p.click(); p.submit(); },
  'nested submit before click completes': p => { p.button.addEventListener('click', () => p.submit()); p.click(); p.submit(); },
  'double submit in click handler': p => { p.button.addEventListener('click', () => { p.submit(); p.submit(); }); p.click(); p.submit(); },
  'intervening click': p => { p.click(); p.click(p.second); p.submit(); },
  'intervening key': p => { p.click(); p.key('Enter'); p.submit(); },
  'script value write': p => { p.click(); p.input.value = 'fixture'; p.submit(); }
};
for (const mode of ['interaction', 'submit']) for (const [name, run] of Object.entries(negatives)) {
  test(`A1 click submit negative: ${name} (${mode})`, () => { const p = fixture(); p.arm(mode); run(p); closed(p); });
}
test('A1 click submit: completed native activation consumes only one proof and bind', () => {
  const p = fixture(); p.arm(); p.click(); p.submit(); p.submit();
  assert.equal(p.kind('SUBMIT').length, 1); assert.equal(p.kind('BIND').length, 1);
  assert.equal(hostLinked(p).length, 1);
});
test('A1 click submit: ordinary non-submit button preserves trusted click binding', () => {
  const p = fixture({ type: 'button' }); p.button.addEventListener('click', () => {});
  p.arm(); p.click();
  assert.equal(p.kind('BIND')[0][3], 'click'); assert.equal(hostLinked(p).length, 1);
});
test('A1 click submit: document click preserves native Element getter brand checks', () => {
  const p = fixture(); p.document.addEventListener('click', () => {});
  p.arm(); p.click(p.document);
  assert.equal(p.kind('BIND')[0][3], 'click'); assert.equal(hostLinked(p).length, 1);
});
test('A1 click submit: explicit click arm still binds submitter click', () => {
  const p = fixture(); p.button.addEventListener('click', () => {});
  p.arm('click'); p.click();
  assert.equal(p.kind('BIND')[0][3], 'click'); assert.equal(hostLinked(p).length, 1);
  assert.equal(p.kind('SUBMIT').length, 0);
});
