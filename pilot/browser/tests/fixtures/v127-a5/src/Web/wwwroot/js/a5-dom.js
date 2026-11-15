// V12.7-A5 fixture: JavaScript DOM operations with author-stated ground truth.
// Every analyzed operation line carries a marker comment `@A5:<case>-<role>`. The
// self-test locates ground truth by searching this text, never through the index.
(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const label = (el, id) => { el.id = id; el.textContent = id; return el; };
  const held = {};
  // Runtime data (like model data): its origin is never claimed by A5.
  const render = count => {
    let out = '';
    for (let i = 0; i < count; i++) out += '<button type="button" id="c13-' + i + '" data-account="ACC-100003">TR000000000000000000000001</button>';
    return out;
  };
  const makeButton = () => document.createElement('button'); // @A5:c43-inner
  const dynamic = tag => document.createElement(tag); // @A5:c43d-dynamic

  const cases = {
    c01() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c01-create
      label(el, 'c01');
      host.appendChild(el); // @A5:c01-insert
    },
    c02() {
      const host = byId('host');
      const tag = ['but', 'ton'].join('');
      const el = document.createElement(tag); // @A5:c02-create
      label(el, 'c02');
      host.appendChild(el); // @A5:c02-insert
    },
    c03() {
      const host = byId('host');
      const el = document.createElementNS('http://www.w3.org/1999/xhtml', 'button'); // @A5:c03-create
      label(el, 'c03');
      host.appendChild(el); // @A5:c03-insert
    },
    c03s() {
      const host = byId('host');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); // @A5:c03s-svg
      svg.setAttribute('width', '60');
      svg.setAttribute('height', '30');
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); // @A5:c03s-rect
      rect.setAttribute('width', '60');
      rect.setAttribute('height', '30');
      rect.id = 'c03s';
      svg.appendChild(rect); // @A5:c03s-rect-insert
      host.appendChild(svg); // @A5:c03s-svg-insert
    },
    c04a() {
      const el = document.createElement('button'); // @A5:c04-create
      label(el, 'c04');
      held.c04 = el;
    },
    c04b() {
      const host = byId('host');
      const el = held.c04;
      host.appendChild(el); // @A5:c04-insert
    },
    c05() {
      const hostB = byId('hostB');
      const p = byId('p05');
      hostB.appendChild(p); // @A5:c05-move
    },
    c06() {
      const p = byId('p06');
      const parent = p.parentNode;
      p.remove();
      parent.appendChild(p); // @A5:c06-reinsert
    },
    c07() {
      const host = byId('host');
      const src = byId('p07');
      const c = src.cloneNode(false); // @A5:c07-clone
      label(c, 'c07');
      host.appendChild(c); // @A5:c07-insert
    },
    c08() {
      const host = byId('host');
      const src = byId('p08');
      const c = src.cloneNode(true); // @A5:c08-clone
      c.id = 'c08';
      const inner = c.firstElementChild;
      inner.id = 'c08b';
      host.appendChild(c); // @A5:c08-insert
    },
    c09() {
      const host = byId('host');
      const src = byId('p09');
      const a = src.cloneNode(true); // @A5:c09-a
      const b = a.cloneNode(true); // @A5:c09-b
      const c = b.cloneNode(true); // @A5:c09-c
      c.id = 'c09';
      host.appendChild(c); // @A5:c09-insert
    },
    c10() {
      const host = byId('host');
      const range = document.createRange();
      range.selectNodeContents(host);
      const frag = range.createContextualFragment('<button type="button">c10src</button>'); // @A5:c10-unknown
      const src = frag.firstChild;
      const c = src.cloneNode(true); // @A5:c10-clone
      c.id = 'c10';
      host.appendChild(c); // @A5:c10-insert
    },
    c11() {
      const box = byId('box');
      box.innerHTML = '<button type="button" id="c11">c11</button>'; // @A5:c11-html
    },
    c12() {
      const box = byId('box');
      box.innerHTML = '<button type="button" id="c12a">A</button><button type="button" id="c12b">B</button><button type="button" id="c12c">C</button>'; // @A5:c12-html
    },
    c13() {
      const box = byId('box');
      const html = render(3);
      box.innerHTML = html; // @A5:c13-html
    },
    c13b() {
      const box = byId('box');
      box.innerHTML = render(1); // @A5:c13b-html
    },
    c14() {
      const box = byId('box14');
      box.innerHTML = '<button type="button" id="c14">same</button>'; // @A5:c14-first
      held.c14first = box.firstChild;
      box.innerHTML = '<button type="button" id="c14">same</button>'; // @A5:c14-second
    },
    c15() {
      const anchor = byId('anchor');
      anchor.insertAdjacentHTML('beforebegin', '<button type="button" id="c15">c15</button>'); // @A5:c15-html
    },
    c16() {
      const anchor = byId('anchor');
      anchor.insertAdjacentHTML('afterbegin', '<button type="button" id="c16">c16</button>'); // @A5:c16-html
    },
    c17() {
      const anchor = byId('anchor');
      anchor.insertAdjacentHTML('beforeend', '<button type="button" id="c17">c17</button>'); // @A5:c17-html
    },
    c18() {
      const anchor = byId('anchor');
      anchor.insertAdjacentHTML('afterend', '<button type="button" id="c18">c18</button>'); // @A5:c18-html
    },
    c19() {
      const anchor = byId('anchor');
      const el = document.createElement('button'); // @A5:c19-create
      label(el, 'c19');
      anchor.insertAdjacentElement('afterend', el); // @A5:c19-insert
    },
    c20() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c20-create
      label(el, 'c20');
      host.append(el); // @A5:c20-insert
    },
    c21() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c21-create
      label(el, 'c21');
      host.prepend(el); // @A5:c21-insert
    },
    c22() {
      const ref = byId('r22');
      const el = document.createElement('button'); // @A5:c22-create
      label(el, 'c22');
      ref.before(el); // @A5:c22-insert
    },
    c23() {
      const ref = byId('r23');
      const el = document.createElement('button'); // @A5:c23-create
      label(el, 'c23');
      ref.after(el); // @A5:c23-insert
    },
    c24() {
      const refs = byId('refs');
      const ref = byId('r24');
      const el = document.createElement('button'); // @A5:c24-create
      label(el, 'c24');
      refs.insertBefore(el, ref); // @A5:c24-insert
    },
    c25() {
      const rc = byId('rc');
      const old = byId('rcold');
      const el = document.createElement('button'); // @A5:c25-create
      label(el, 'c25');
      rc.replaceChild(el, old); // @A5:c25-insert
    },
    c26() {
      const old = byId('rwold');
      const el = document.createElement('button'); // @A5:c26-create
      label(el, 'c26');
      old.replaceWith(el); // @A5:c26-insert
    },
    c27() {
      const rch = byId('rch');
      const el = document.createElement('button'); // @A5:c27-create
      label(el, 'c27');
      rch.replaceChildren(el); // @A5:c27-insert
    },
    c28() {
      const host = byId('host');
      const frag = document.createDocumentFragment();
      const a = document.createElement('button'); // @A5:c28-create-a
      label(a, 'c28a');
      const b = document.createElement('button'); // @A5:c28-create-b
      label(b, 'c28b');
      frag.appendChild(a); // @A5:c28-frag-a
      frag.appendChild(b); // @A5:c28-frag-b
      host.appendChild(frag); // @A5:c28-insert
    },
    c28c() {
      const host = byId('host');
      const frag = document.createDocumentFragment();
      const a = document.createElement('button'); // @A5:c28c-create
      label(a, 'c28c-src');
      frag.appendChild(a); // @A5:c28c-frag
      const copy = frag.cloneNode(true); // @A5:c28c-clone
      const btn = copy.firstChild;
      btn.id = 'c28c';
      host.appendChild(copy); // @A5:c28c-insert
    },
    c29() {
      const host = byId('host');
      const tpl = byId('tpl29');
      const frag = tpl.content.cloneNode(true); // @A5:c29-clone
      const btn = frag.firstElementChild;
      btn.id = 'c29';
      host.appendChild(frag); // @A5:c29-insert
    },
    c30() {
      const host = byId('host');
      const tpl = byId('tpl29');
      const frag = document.importNode(tpl.content, true); // @A5:c30-import
      const btn = frag.firstElementChild;
      btn.id = 'c30';
      host.appendChild(frag); // @A5:c30-insert
    },
    c30b() {
      const host = byId('host');
      const doc2 = new DOMParser().parseFromString('<button type="button">x</button>', 'text/html'); // @A5:c30b-parse
      const src = doc2.body.firstChild;
      const el = document.importNode(src, true); // @A5:c30b-import
      el.id = 'c30b';
      host.appendChild(el); // @A5:c30b-insert
    },
    c30c() {
      const host = byId('host');
      const src = byId('p30');
      const el = document.importNode(src, true); // @A5:c30c-import
      el.id = 'c30c';
      host.appendChild(el); // @A5:c30c-insert
    },
    c31() {
      const host = byId('host');
      const doc2 = document.implementation.createHTMLDocument('x');
      const el = doc2.createElement('button'); // @A5:c31-foreign-create
      label(el, 'c31');
      const adopted = document.adoptNode(el); // @A5:c31-adopt
      host.appendChild(adopted); // @A5:c31-insert
    },
    c32() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c32-create
      label(el, 'c32');
      const doc2 = document.implementation.createHTMLDocument('y');
      doc2.adoptNode(el); // @A5:c32-away
      document.adoptNode(el); // @A5:c32-back
      host.appendChild(el); // @A5:c32-insert
    },
    c33() {
      const host = byId('host');
      for (let i = 0; i < 3; i++) {
        const el = document.createElement('button'); // @A5:c33-create
        label(el, 'c33-' + i);
        host.appendChild(el); // @A5:c33-insert
      }
    },
    c34a() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c34a-create
      el.className = 'twin';
      label(el, 'c34a');
      host.appendChild(el); // @A5:c34a-insert
    },
    c34b() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c34b-create
      el.className = 'twin';
      label(el, 'c34b');
      host.appendChild(el); // @A5:c34b-insert
    },
    c41() {
      const host = byId('host');
      window.jQuery('<button type="button" id="c41">History</button>').appendTo(host);
    },
    c41b() {
      const host = byId('host');
      window.jQuery('<button>').attr('id', 'c41b').text('c41b').appendTo(host);
    },
    c42() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c42-create
      label(el, 'c42');
      window.jQuery(host).append(el);
    },
    c43() {
      const host = byId('host');
      const el = makeButton();
      label(el, 'c43');
      host.appendChild(el); // @A5:c43-insert
    },
    c43b() {
      const host = byId('host');
      const ce = document.createElement.bind(document); // @A5:c43b-alias
      const el = ce('button');
      label(el, 'c43b');
      host.appendChild(el); // @A5:c43b-insert
    },
    c43c() {
      const host = byId('host');
      const fn = document.createElement; // @A5:c43c-alias
      const el = fn.call(document, 'button');
      label(el, 'c43c');
      host.appendChild(el); // @A5:c43c-insert
    },
    c43d() {
      const host = byId('host');
      const el = dynamic('button');
      label(el, 'c43d');
      host.appendChild(el); // @A5:c43d-insert
    },
    c46() {
      const host = byId('host');
      let node = byId('p46');
      for (let i = 0; i < 10; i++) node = node.cloneNode(true); // @A5:c46-clone
      node.id = 'c46';
      host.appendChild(node); // @A5:c46-insert
    },
    c47() {
      const box = byId('box');
      box.innerHTML = '<button type="button" id="c47" data-iban="TR330006100519786457841326">CUST-SECRET-9921</button>'; // @A5:c47-html
    },
    // A known node moved away and back by an API A5 does not wrap: a lineage gap.
    c50() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c50-create
      label(el, 'c50');
      host.appendChild(el); // @A5:c50-insert
      const range = document.createRange();
      range.selectNodeContents(host);
      range.insertNode(el); // @A5:c50-range
    },
    // An ancestor inserted again after the insertion: the node's position is no
    // longer the one that operation established (placement continuity broken).
    c51() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c51-create
      label(el, 'c51');
      host.appendChild(el); // @A5:c51-insert
      const wrap = byId('hostB');
      wrap.appendChild(host); // @A5:c51-ancestor-move
    },
    // Two nodes with the same DOM id from two callsites: identity is never the DOM id.
    c52() {
      const host = byId('host');
      const first = document.createElement('button'); // @A5:c52-first
      first.id = 'dupid';
      first.textContent = 'dupid-1';
      host.appendChild(first); // @A5:c52-first-insert
      const second = document.createElement('button'); // @A5:c52-second
      second.id = 'dupid';
      second.textContent = 'dupid-2';
      host.appendChild(second); // @A5:c52-second-insert
    },
    // A script inserted by an exact appendChild runs INSIDE that operation and moves
    // another known node with an unwrapped API: those records explain nothing.
    c53() {
      const host = byId('host');
      const el = document.createElement('button'); // @A5:c53-create
      label(el, 'c53');
      host.appendChild(el); // @A5:c53-insert
      const script = document.createElement('script'); // @A5:c53-script-create
      script.textContent = 'const r = document.createRange(); r.selectNodeContents(document.getElementById("hostB")); r.insertNode(document.getElementById("c53"));';
      const scripts = byId('hostScript');
      scripts.appendChild(script); // @A5:c53-script-insert
    },
    // A frame created by innerHTML loads inside the operation; its handler inserts an
    // unobserved node into the same container. Membership of that operation is not provable.
    c55() {
      const box = byId('box55');
      box.innerHTML = '<iframe src="about:blank" onload="window.a5.inject()"></iframe><button type="button" id="c55">c55</button>'; // @A5:c55-html
    },
    // Replacing content that holds focus: a blur listener may run inside the operation.
    c56() {
      const box = byId('box56');
      held.inC56 = true;
      box.innerHTML = '<button type="button" id="c56">c56</button>'; // @A5:c56-html
      held.inC56 = false;
    }
  };
  // The c56 blur listener inserts an unobserved node into the same container.
  byId('inp56').addEventListener('blur', () => {
    held.blurDuringC56 = held.inC56 === true;
    const box = byId('box56');
    const range = document.createRange();
    range.selectNodeContents(box);
    range.insertNode(range.createContextualFragment('<button type="button" id="c56x">c56x</button>')); // @A5:c56-inject
  });
  // Page code run by the c55 frame's load handler (inline handler, not an analyzed file).
  const inject = () => {
    const box = byId('box55');
    const range = document.createRange();
    range.selectNodeContents(box);
    const frag = range.createContextualFragment('<button type="button" id="c55x">c55x</button>'); // @A5:c55-inject-parse
    range.insertNode(frag); // @A5:c55-inject-insert
  };
  // Load: one instrumented callsite creating and inserting many nodes, and the same
  // work through an alias (wrapped natively, no breakpoint) for comparison.
  const perf = count => {
    const host = byId('host');
    for (let i = 0; i < count; i++) {
      const el = document.createElement('i'); // @A5:perf-create
      host.appendChild(el); // @A5:perf-insert
    }
  };
  const perfAlias = count => {
    const host = byId('host');
    const ce = document.createElement.bind(document);
    const add = Node.prototype.appendChild;
    for (let i = 0; i < count; i++) add.call(host, ce('i'));
  };
  window.a5 = { run: name => cases[name](), held, perf, perfAlias, inject };
})();
