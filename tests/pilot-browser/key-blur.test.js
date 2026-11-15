import assert from 'node:assert/strict';
import test from 'node:test';
import { page, hostLinked } from './a2-harness.mjs';

// --- Form Submit (Enter -> submit) ---

test('A1 key blur: an interaction arm preserves exact click execution links', () => {
  const p = page();
  p.document.addEventListener('click', () => {});
  p.arm(false, 'interaction');
  p.document.dispatchEvent(new Event('click'));
  assert.ok(p.current.captured);
  assert.equal(p.kind('BIND')[0][3], 'click');
  assert.equal(hostLinked(p).length, 1);
});

for (const mode of ['submit', 'blur', 'change', 'interaction']) {
  test(`A1 key blur: synthetic submit cannot bind ${mode}, even with test-only trust bypass`, () => {
    const p = page();
    p.document.addEventListener('submit', () => {});
    p.arm(false, mode);
    p.document.dispatchEvent(new Event('submit'));
    assert.equal(p.current.captured, null);
    assert.equal(p.kind('BIND').length, 0);
    assert.equal(p.kind('SUBMIT').length, 0);
    assert.deepEqual(hostLinked(p), []);
  });

  test(`A1 key blur: synthetic blur cannot bind ${mode}, even with test-only trust bypass`, () => {
    const p = page();
    p.document.addEventListener('blur', () => {});
    p.arm(false, mode);
    p.document.dispatchEvent(new Event('blur'));
    assert.equal(p.current.captured, null);
    assert.equal(p.kind('BIND').length, 0);
    assert.equal(p.kind('KEY_BLUR').length, 0);
    assert.deepEqual(hostLinked(p), []);
  });
}

test('A1 key blur: synthetic Enter keydown + submit cannot manufacture a trusted submit interaction', () => {
  const p = page();
  p.arm(true, 'submit');
  const enterEvent = new Event('keydown');
  Object.defineProperty(enterEvent, 'key', { value: 'Enter' });
  p.document.dispatchEvent(enterEvent);
  p.document.dispatchEvent(new Event('submit'));
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('SUBMIT').length, 0);
});

test('A1 key blur: synthetic Tab keydown + blur cannot manufacture a trusted blur interaction', () => {
  const p = page();
  p.arm(true, 'blur');
  const tabEvent = new Event('keydown');
  Object.defineProperty(tabEvent, 'key', { value: 'Tab' });
  p.document.dispatchEvent(tabEvent);
  p.document.dispatchEvent(new Event('blur'));
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('KEY_BLUR').length, 0);
});

test('A1 key blur: synthetic keydown + input + change cannot manufacture a trusted change interaction', () => {
  const p = page();
  p.arm(true, 'change');
  p.document.dispatchEvent(new Event('keydown'));
  p.document.dispatchEvent(new Event('input'));
  p.document.dispatchEvent(new Event('change'));
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('KEY_CHANGE').length, 0);
});

// --- Script setter and method tainting ---

test('A1 key blur: programmatic HTMLInputElement value setter taints keyBlur', () => {
  const p = page({
    before: ctx => {
      class HTMLInputElement extends ctx.EventTarget {
        constructor() { super(); this._val = ''; }
        get value() { return this._val; }
        set value(v) { this._val = v; }
      }
      ctx.HTMLInputElement = HTMLInputElement;
    }
  });
  const armed = p.arm(true, 'interaction');
  const input = new p.context.HTMLInputElement();
  input.value = 'tainted';
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted);
});

test('A1 key blur: programmatic value restore [a, b, a] remains sticky tainted', () => {
  const p = page({
    before: ctx => {
      class HTMLInputElement extends ctx.EventTarget {
        constructor() { super(); this._val = 'initial'; }
        get value() { return this._val; }
        set value(v) { this._val = v; }
      }
      ctx.HTMLInputElement = HTMLInputElement;
    }
  });
  const armed = p.arm(true, 'blur');
  const input = new p.context.HTMLInputElement();
  input.value = 'modified';
  input.value = 'initial'; // restored
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted, 'Sticky taint must not be cleared by restoring original value');
});

test('A1 key blur: programmatic HTMLElement focus and blur taint keyBlur', () => {
  const p = page({
    before: ctx => {
      class HTMLElement extends ctx.EventTarget {
        focus() {}
        blur() {}
      }
      ctx.HTMLElement = HTMLElement;
    }
  });
  p.arm(true, 'blur');
  const el = new p.context.HTMLElement();
  el.focus();
  let snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted, 'HTMLElement.focus must taint');

  const p2 = page({
    before: ctx => {
      class HTMLElement extends ctx.EventTarget {
        focus() {}
        blur() {}
      }
      ctx.HTMLElement = HTMLElement;
    }
  });
  p2.arm(true, 'blur');
  const el2 = new p2.context.HTMLElement();
  el2.blur();
  snapshot = p2.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted, 'HTMLElement.blur must taint');
});

test('A1 key blur: programmatic HTMLFormElement submit and requestSubmit taint keyBlur', () => {
  const p = page({
    before: ctx => {
      class HTMLFormElement extends ctx.EventTarget {
        submit() {}
        requestSubmit() {}
      }
      ctx.HTMLFormElement = HTMLFormElement;
    }
  });
  p.arm(true, 'submit');
  const form = new p.context.HTMLFormElement();
  form.requestSubmit();
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted, 'form.requestSubmit must taint');
});

// --- Realm signature verification ---

for (const proof of ['missing', 'forged', 'other-arm', 'valid']) {
  test(`A1 key blur: realm exclusion signature for submit/blur/change (${proof})`, () => {
    const p = page();
    const armed = p.arm(true, 'interaction');
    const realmAuth = proof === 'valid' ? p.mac(`select-realms|${armed.armId}|${armed.armKey}`) :
      proof === 'other-arm' ? p.mac(`select-realms|trace-arm-${'a'.repeat(32)}|${armed.armKey}`) :
      proof === 'forged' ? 'a'.repeat(64) : undefined;
    const nextId = 'trace-arm-' + 'c'.repeat(32);
    p.registry.executionStage(nextId, () => {}, () => false);
    const signed = proof === 'valid' ? p.mac(`select-realms|${nextId}|${armed.armKey}`) : realmAuth;
    const ack = p.registry.executionArm(nextId, armed.armKey,
      p.mac(`arm|${nextId}|${armed.armKey}|1|interaction`), true, 'interaction', signed);
    assert.match(ack, /^ACK\|/);
    const snapshot = JSON.parse(p.registry.executionSnapshot(nextId, p.mac('snapshot|' + nextId)));
    assert.equal(snapshot.keyBlurProof.hostRealmClean, proof === 'valid');
    assert.equal(snapshot.keyBlurProof.tainted, true, 'Node has no native DOM selection/key proof');
  });
}

// --- Content-preserving trusted keyup interactions (NAV / DISMISS) ---

for (const mode of ['interaction', 'keyup']) {
  test(`A1 keyup: synthetic keyup cannot bind ${mode}, even with test-only trust bypass`, () => {
    const p = page();
    p.document.addEventListener('keyup', () => {});
    p.arm(false, mode);
    p.document.dispatchEvent(new Event('keyup'));
    assert.equal(p.current.captured, null);
    assert.equal(p.kind('BIND').length, 0);
    assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
    assert.deepEqual(hostLinked(p), []);
  });
}

test('A1 keyup N01: synthetic keydown + keyup (isTrusted=false) cannot bind interaction or emit KEY_UP_DIRECT', () => {
  const p = page();
  p.arm(true, 'interaction');
  const down = new Event('keydown');
  Object.defineProperty(down, 'key', { value: 'ArrowDown' });
  p.document.dispatchEvent(down);
  const up = new Event('keyup');
  Object.defineProperty(up, 'key', { value: 'ArrowDown' });
  p.document.dispatchEvent(up);
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
  assert.deepEqual(hostLinked(p), []);
});

test('A1 keyup N01: synthetic Escape keydown + keyup (isTrusted=false) cannot bind interaction', () => {
  const p = page();
  p.arm(true, 'interaction');
  const down = new Event('keydown');
  Object.defineProperty(down, 'key', { value: 'Escape' });
  p.document.dispatchEvent(down);
  const up = new Event('keyup');
  Object.defineProperty(up, 'key', { value: 'Escape' });
  p.document.dispatchEvent(up);
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
  assert.deepEqual(hostLinked(p), []);
});

test('A1 keyup N06: repeated keydown (repeat=true) taints with KEY_AUTOREPEAT_AMBIGUOUS', () => {
  const p = page();
  p.arm(false, 'interaction');
  const down = new Event('keydown');
  Object.defineProperty(down, 'key', { value: 'ArrowDown' });
  Object.defineProperty(down, 'repeat', { value: true });
  p.document.dispatchEvent(down);
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
  assert.equal(p.kind('BIND').length, 0);
});

test('A1 keyup N05: composing keyup (isComposing=true) taints with UNSUPPORTED_INPUT_SOURCE', () => {
  const p = page();
  p.arm(false, 'interaction');
  const up = new Event('keyup');
  Object.defineProperty(up, 'key', { value: 'ArrowDown' });
  Object.defineProperty(up, 'isComposing', { value: true });
  p.document.dispatchEvent(up);
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
  assert.equal(p.kind('BIND').length, 0);
});

test('A1 keyup N08: intervening mouse click taints with INTERVENING_USER_ACTION', () => {
  const p = page();
  p.arm(false, 'interaction');
  const down = new Event('keydown');
  Object.defineProperty(down, 'key', { value: 'ArrowDown' });
  p.document.dispatchEvent(down);
  const click = new Event('click');
  p.document.dispatchEvent(click);
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
});

test('A1 keyup: non-nav non-dismiss key (F1) does not open keyNavGesture', () => {
  const p = page();
  p.arm(false, 'interaction');
  const down = new Event('keydown');
  Object.defineProperty(down, 'key', { value: 'F1' });
  p.document.dispatchEvent(down);
  const up = new Event('keyup');
  Object.defineProperty(up, 'key', { value: 'F1' });
  p.document.dispatchEvent(up);
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
});

test('A1 keyup F02: defaultPrevented keydown taints with KEY_DEFAULT_PREVENTED', () => {
  const p = page();
  p.arm(false, 'interaction');
  const down = new Event('keydown');
  Object.defineProperty(down, 'key', { value: 'ArrowDown' });
  Object.defineProperty(down, 'defaultPrevented', { value: true });
  p.document.dispatchEvent(down);
  const snapshot = p.snapshot();
  assert.ok(snapshot.keyBlurProof.tainted);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
});

test('A1 keyup: keyup without preceding keydown cannot qualify or bind', () => {
  const p = page();
  p.arm(false, 'interaction');
  const up = new Event('keyup');
  Object.defineProperty(up, 'key', { value: 'ArrowDown' });
  p.document.dispatchEvent(up);
  assert.equal(p.current.captured, null);
  assert.equal(p.kind('BIND').length, 0);
  assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
});

test('A1 keyup RG-P01..P03: ArrowDown/Escape in submit/blur/change arm does not emit KEY_UP_DIRECT or keyNav OCCURRENCE', () => {
  for (const mode of ['submit', 'blur', 'change']) {
    for (const key of ['ArrowDown', 'Escape']) {
      const p = page();
      p.arm(false, mode);
      const down = new Event('keydown');
      Object.defineProperty(down, 'key', { value: key });
      p.document.dispatchEvent(down);
      const up = new Event('keyup');
      Object.defineProperty(up, 'key', { value: key });
      p.document.dispatchEvent(up);
      assert.equal(p.current.captured, null);
      assert.equal(p.kind('KEY_UP_DIRECT').length, 0);
      assert.equal(p.kind('OCCURRENCE').length, 0);
    }
  }
});



