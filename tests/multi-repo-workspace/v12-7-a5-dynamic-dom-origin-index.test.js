// V12.7-A5: the dynamic DOM callsite index (source half of dynamic DOM provenance).
// Oracle checks of the supported grammar and every named unsupported form, scope
// hazards, served-text facts (BOM, CRLF, line terminators, library files), exact
// spans and V8 break locations, snapshot-bound identities, determinism, privacy, and
// freshness of the browser self-test fixture sets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';
import {
  buildDynamicDomOriginIndex, mergeDynamicDomOriginIndexes, wwwrootUrlPath, OPERATION_CODES, REASON, SUPPORTED
} from '../../packages/multi-repo-workspace/src/dynamic-dom-origin-index.js';
import { a5FixtureBodies, a5FixtureSources } from '../../pilot/browser/tests/generate-a5-dynamic-dom-origins.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', 'pilot', 'browser', 'tests', 'fixtures', 'v127-a5');

function index(files, snapshotSha256 = null) {
  const sources = new Map(Object.entries(files).map(([file, text]) => [file, Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8')]));
  return buildDynamicDomOriginIndex({ repoId: 'bank-web', sources, localSnapshot: snapshotSha256 ? { snapshotSha256 } : null });
}

// The callsites of one line of a one-file index: [operation, support, detail].
function classify(body, prefix = '(function () { const host = document.getElementById("h"); const el = document.createElement("i"); const html = "x"; const tpl = host;\n') {
  const result = index({ 'Web/wwwroot/js/app.js': prefix + body + '\n})();\n' });
  return result.callsites.filter(item => item.start.line === 2).map(item => [item.operation, item.support, item.detail]);
}

// Source slice of a [line 1-based, column 0-based UTF-16] span.
function slice(text, start, end) {
  const lines = text.split(/\r?\n/u);
  const offset = position => lines.slice(0, position.line - 1).reduce((total, line) => total + line.length + (text.includes('\r\n') ? 2 : 1), 0) + position.column;
  return text.slice(offset(start), offset(end));
}

test('A5 I1: supported grammar - every supported form, with its static semantics and condition kind', () => {
  const cases = [
    ['document.createElement("button");', 'CREATE_ELEMENT', { tag: 'button' }, null],
    ['document.createElement(\'SPAN\');', 'CREATE_ELEMENT', { tag: 'span' }, null],
    ['document.createElementNS("http://www.w3.org/2000/svg", "rect");', 'CREATE_ELEMENT_NS', { namespace: 'SVG', tag: 'rect' }, null],
    ['el.cloneNode(true);', 'CLONE_NODE', { deep: true }, 'el'],
    ['el.cloneNode();', 'CLONE_NODE', { deep: false }, 'el'],
    ['tpl.content.cloneNode(true);', 'TEMPLATE_CLONE', { deep: true }, 'tpl'],
    ['document.importNode(tpl.content, true);', 'IMPORT_NODE', { deep: true, source: 'tpl' }, null],
    ['document.importNode(el);', 'IMPORT_NODE', { deep: false, source: 'el' }, null],
    ['document.adoptNode(el);', 'ADOPT_NODE', { source: 'el' }, null],
    ['host.innerHTML = "<b>x</b>";', 'INNER_HTML', { html: 'LITERAL' }, 'host'],
    ['host.innerHTML = html;', 'INNER_HTML', { html: 'IDENTIFIER' }, 'host'],
    ['host.insertAdjacentHTML("beforeend", html);', 'INSERT_ADJACENT_HTML', { position: 'beforeend', html: 'IDENTIFIER' }, 'host'],
    ['host.appendChild(el);', 'APPEND_CHILD', { arguments: 1 }, 'host'],
    ['host.append(el, html);', 'APPEND', { arguments: 2 }, 'host'],
    ['host.prepend(el);', 'PREPEND', { arguments: 1 }, 'host'],
    ['host.before(el);', 'BEFORE', { arguments: 1 }, 'host'],
    ['host.after(el);', 'AFTER', { arguments: 1 }, 'host'],
    ['host.insertBefore(el, null);', 'INSERT_BEFORE', { arguments: 2 }, 'host'],
    ['host.replaceChild(el, tpl);', 'REPLACE_CHILD', { arguments: 2 }, 'host'],
    ['host.replaceWith(el);', 'REPLACE_WITH', { arguments: 1 }, 'host'],
    ['host.replaceChildren(el);', 'REPLACE_CHILDREN', { arguments: 1 }, 'host'],
    ['host.insertAdjacentElement("afterend", el);', 'INSERT_ADJACENT_ELEMENT', { position: 'afterend' }, 'host']
  ];
  for (const [body, operation, target, receiver] of cases) {
    const result = index({ 'Web/wwwroot/js/app.js': '(function () { const host = document.getElementById("h"); const el = document.createElement("i"); const html = "x"; const tpl = host;\n' + body + '\n})();\n' });
    const site = result.callsites.find(item => item.start.line === 2);
    assert.ok(site, body);
    assert.deepEqual([site.operation, site.support, site.detail, site.receiver, site.target, site.conditionKind],
      [operation, SUPPORTED, null, receiver, target, OPERATION_CODES[operation]], body);
    // The break location: the call's property name (after the arguments), or the statement for innerHTML.
    const line = body;
    const expected = operation === 'INNER_HTML' ? 0 : line.indexOf('.' + (operation === 'TEMPLATE_CLONE' ? 'cloneNode' : line.split('.').at(operation === 'TEMPLATE_CLONE' ? 2 : 1).split('(')[0])) + 1;
    assert.deepEqual(site.breakAt, { line: 2, column: expected }, body);
  }
});

test('A5 I2: every other form is named, never supported', () => {
  const U = REASON.UNSUPPORTED;
  const S = REASON.SOURCE_ARGUMENT;
  assert.deepEqual(classify('document.createElement(tag);'), [['CREATE_ELEMENT', S, 'DYNAMIC_TAG_NAME']]);
  assert.deepEqual(classify('document.createElement("not a tag");'), [['CREATE_ELEMENT', S, 'TAG_NAME_UNMODELED']]);
  assert.deepEqual(classify('document.createElement("b", { is: "x-b" });'), [['CREATE_ELEMENT', U, 'CREATE_ELEMENT_ARITY']]);
  assert.deepEqual(classify('doc.createElement("b");', '(function (doc) {\n'), [['CREATE_ELEMENT', U, 'RECEIVER_NOT_GLOBAL_DOCUMENT']]);
  assert.deepEqual(classify('document.createElementNS("urn:x", "b");'), [['CREATE_ELEMENT_NS', S, 'TAG_NAME_UNMODELED']]);
  assert.deepEqual(classify('el.cloneNode(flag);'), [['CLONE_NODE', S, 'CLONE_DEPTH_NOT_LITERAL']]);
  assert.deepEqual(classify('this.el.cloneNode(true);'), [['CLONE_NODE', U, 'RECEIVER_NOT_LOCAL_BINDING']]);
  assert.deepEqual(classify('host.appendChild(document.createElement("b"));'),
    [['APPEND_CHILD', S, 'ARGUMENT_NOT_LOCAL_BINDING'], ['CREATE_ELEMENT', SUPPORTED, null]]);
  assert.deepEqual(classify('host.appendChild(window.el);'), [['APPEND_CHILD', S, 'ARGUMENT_NOT_LOCAL_BINDING']]);
  assert.deepEqual(classify('host?.appendChild(el);'), [['APPEND_CHILD', U, 'OPTIONAL_CHAIN']]);
  assert.deepEqual(classify('host.append(...list);'), [['APPEND', U, 'SPREAD_ARGUMENT']]);
  assert.deepEqual(classify('host["appendChild"](el);'), [['APPEND_CHILD', U, 'COMPUTED_MEMBER']]);
  assert.deepEqual(classify('host.innerHTML = build();'), [['INNER_HTML', S, 'HTML_ARGUMENT_SIDE_EFFECT']]);
  assert.deepEqual(classify('host.innerHTML += html;'), [['INNER_HTML', S, 'COMPOUND_ASSIGNMENT']]);
  assert.deepEqual(classify('x = host.innerHTML = html;'), [['INNER_HTML', U, 'ASSIGNMENT_CONTEXT']]);
  assert.deepEqual(classify('host.insertAdjacentHTML(where, html);'), [['INSERT_ADJACENT_HTML', S, 'POSITION_NOT_LITERAL']]);
  assert.deepEqual(classify('host.outerHTML = html;'), [['OUTER_HTML', U, 'OPERATION_UNMODELED']]);
  assert.deepEqual(classify('document.write(html);'), [['DOCUMENT_WRITE', U, 'OPERATION_UNMODELED']]);
  assert.deepEqual(classify('range.insertNode(el);'), [['RANGE_INSERT_NODE', U, 'OPERATION_UNMODELED']]);
  assert.deepEqual(classify('const ce = document.createElement.bind(document);'), [['CREATE_ELEMENT', U, 'OPERATION_ALIAS']]);
  assert.deepEqual(classify('const fn = document.createElement;'), [['CREATE_ELEMENT', U, 'OPERATION_ALIAS']]);
  // A receiver that is a global `var` could be an accessor another script installed.
  const globalVar = index({ 'Web/wwwroot/js/app.js': 'var host = null;\nfunction f(el) { host.appendChild(el); }\n' });
  assert.deepEqual(globalVar.callsites.map(item => [item.support, item.detail]), [[U, 'RECEIVER_NOT_LOCAL_BINDING']]);
  // A top-level const is a lexical binding, never a global-object accessor (expando members ignored).
  const topConst = index({ 'Web/wwwroot/js/app.js': 'const host = document.body;\nhost.id = "x";\nconst el = document.createElement("i");\nel.id = "y";\nhost.appendChild(el);\n' });
  assert.deepEqual(topConst.callsites.map(item => [item.operation, item.support]).sort(), [['APPEND_CHILD', SUPPORTED], ['CREATE_ELEMENT', SUPPORTED]]);
});

test('A5 I3: file-level hazards make a whole file unmodeled; libraries are framework rendering', () => {
  const body = 'function f() { const el = document.createElement("b"); document.body.appendChild(el); }\n';
  const flagged = (text, file = 'Web/wwwroot/js/app.js') => {
    const result = index({ [file]: text });
    return { flags: result.files[0].flags, support: [...new Set(result.callsites.map(item => item.support + '/' + item.detail))].sort() };
  };
  assert.deepEqual(flagged('with (x) { }\n' + body), { flags: ['FILE_WITH_STATEMENT'], support: [REASON.UNSUPPORTED + '/FILE_WITH_STATEMENT', REASON.UNSUPPORTED + '/RECEIVER_NOT_LOCAL_BINDING'].sort() });
  assert.deepEqual(flagged('eval("1");\n' + body).flags, ['FILE_DIRECT_EVAL']);
  assert.deepEqual(flagged('function g(window) {}\n' + body).flags, ['FILE_RESERVED_BINDING']);
  assert.deepEqual(flagged('function g() { const top = 1; }\n' + body).flags, ['FILE_RESERVED_BINDING']);
  assert.deepEqual(flagged('const s = "a\u2028b";\n' + body).flags, ['LINE_TERMINATOR_UNMODELED']);
  assert.deepEqual(flagged('const s = 1;\r' + body).flags, ['LINE_TERMINATOR_UNMODELED']);
  assert.deepEqual(flagged(body + 'function (\n').flags, ['FILE_SYNTAX_ERROR']);
  assert.deepEqual(flagged(Buffer.concat([Buffer.from(body), Buffer.from([0xff, 0xfe])])).flags.includes('FILE_NOT_UTF8'), true);
  for (const file of ['Web/wwwroot/lib/x/x.js', 'Web/wwwroot/js/jquery-3.7.1.js', 'Web/wwwroot/js/app.min.js', 'Scripts/vendor/a.js']) {
    const result = flagged(body, file);
    assert.deepEqual(result, { flags: ['LIBRARY_FILE'], support: [REASON.FRAMEWORK + '/LIBRARY_FILE'] }, file);
  }
  // A framework callsite with a break location is still registrable (report-only) to name the reason.
  const library = index({ 'Web/wwwroot/lib/q.js': 'function q(c, t) { return c.createElement(t); }\n' });
  assert.deepEqual(library.callsites.map(item => [item.support, item.conditionKind]), [[REASON.FRAMEWORK, 0]]);
});

test('A5 I4: served text - BOM stripped, CRLF lines, exact spans and V8 break locations, URL path', () => {
  const text = '// app\r\nfunction add() {\r\n  const el = document.createElement("button");\r\n  document.body.append(el);\r\n}\r\n';
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  const result = index({ 'Web/wwwroot/js/app.js': bom });
  const file = result.files[0];
  assert.equal(file.fileSha256, sha256(bom), 'file identity: the exact snapshot bytes');
  assert.equal(file.servedSha256, sha256(Buffer.from(text, 'utf8')), 'V8 hashes the script text without the BOM');
  assert.equal(file.urlPath, 'js/app.js');
  const create = result.callsites.find(item => item.operation === 'CREATE_ELEMENT');
  assert.deepEqual([create.start, create.end, create.breakAt], [{ line: 3, column: 13 }, { line: 3, column: 45 }, { line: 3, column: 22 }]);
  assert.equal(slice(text, create.start, create.end), 'document.createElement("button")');
  assert.equal(slice(text, create.breakAt, create.end), 'createElement("button")');
  assert.equal(wwwrootUrlPath('Web/wwwroot/my file.js'), null, 'a path outside the URL grammar only loses URL precision');
  assert.equal(wwwrootUrlPath('Scripts/app.js'), null);
});

test('A5 I5: identities are snapshot-bound and deterministic; merge keeps a limit explicit', () => {
  const files = { 'Web/wwwroot/js/app.js': 'function f(host) { const el = document.createElement("b"); host.appendChild(el); }\n' };
  const a = index(files, sha256('snapshot-a'));
  const b = index(files, sha256('snapshot-a'));
  const c = index(files, sha256('snapshot-b'));
  assert.equal(canonicalJson(a), canonicalJson(b), 'same snapshot, same bytes: identical index');
  assert.notDeepEqual(a.callsites.map(item => item.callsiteId), c.callsites.map(item => item.callsiteId), 'another snapshot: other callsite ids');
  assert.deepEqual(a.callsites.map(item => item.callsiteId), [...a.callsites.map(item => item.callsiteId)].sort());
  const merged = mergeDynamicDomOriginIndexes([a, { ...a, state: 'LIMIT', reason: 'DYNAMIC_DOM_CALLSITE_LIMIT' }]);
  assert.deepEqual([merged.state, merged.reason, merged.callsites.length], ['LIMIT', 'DYNAMIC_DOM_CALLSITE_LIMIT', 0], 'one limited repository limits the whole set');
});

test('A5 I6: privacy - no string value, markup, text or absolute path is indexed', () => {
  const result = index({ 'Web/wwwroot/js/app.js': 'function f(host) {\n  host.innerHTML = "<b data-iban=\\"TR330006100519786457841326\\">CUST-SECRET-9921</b>";\n' +
    '  const token = "Bearer abc.def.ghi"; host.insertAdjacentHTML("beforeend", token);\n}\n' });
  const json = JSON.stringify(result);
  for (const value of ['TR330006100519786457841326', 'CUST-SECRET-9921', 'Bearer', '<b', 'C:\\', '/Users/']) assert.ok(!json.includes(value), value);
});

test('A5 I7: the browser self-test fixture sets are current (production analyzer and projection)', () => {
  const bodies = a5FixtureBodies();
  assert.equal(readFileSync(join(fixtures, 'a5-template-origins.json'), 'utf8').replace(/\r\n?/gu, '\n'), bodies.template + '\n', 'A5_FIXTURE_SET_STALE (template)');
  assert.equal(readFileSync(join(fixtures, 'a5-dynamic-dom-origins.json'), 'utf8').replace(/\r\n?/gu, '\n'), bodies.dynamic + '\n', 'A5_FIXTURE_SET_STALE (dynamic DOM)');
  const sources = a5FixtureSources();
  assert.ok(sources.get('Web/wwwroot/js/a5-crlf.js').includes(Buffer.from('\r\n')), 'the CRLF fixture is analyzed as served');
  assert.deepEqual([...sources.get('Web/wwwroot/js/a5-bom.js').subarray(0, 3)], [0xef, 0xbb, 0xbf], 'the BOM fixture is analyzed as served');
  const set = JSON.parse(bodies.dynamic).set;
  const byFile = new Map(set.files.map((item, position) => [position, item]));
  const supported = set.callsites.filter(item => item[4] === SUPPORTED);
  assert.ok(supported.length > 100 && supported.every(item => byFile.get(item[1])[5].length === 0), 'supported callsites only in clean files');
  const markers = [...sources.get('Web/wwwroot/js/a5-dom.js').toString('utf8').matchAll(/@A5:([a-z0-9-]+)/gu)].map(match => match[1]);
  assert.equal(new Set(markers).size, markers.length, 'every ground-truth marker is unique in its file');
});
