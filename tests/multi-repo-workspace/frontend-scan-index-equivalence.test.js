import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCreatedByIdIndex, createdByScriptMatch, legacyCreatedByScript,
  createOnclickUniquenessIndex, onclickElementCount, legacyOnclickElementCount,
  createLineIndex, lineOfOffset, legacyLineOfOffset
} from '../../packages/multi-repo-workspace/src/frontend-scan-index.js';

const rngState = 0x5eed5eed;
let seed = rngState;
const random = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = list => list[Math.floor(random() * list.length)];

const idEqualsScript = (texts, id) => createdByScriptMatch(createCreatedByIdIndex(texts), id) === legacyCreatedByScript(texts, id);

test('createdByScript index equals the frozen per-id regex form on crafted boundaries', () => {
  const contexts = ['id = ', 'xid = ', 'fooid = ', '.id = ', 'setId = ', 'id=', 'id\n=\t', 'ID = ',
    'a.setAttribute(', 'a.setAttribute( ', 'attribute(', 'a.attr(', 'a.attr( ', 'at tr(', 'setId("id"'];
  const delimiters = ['"', "'", '\\"', "\\'"];
  const ids = ['', 'x', 'a b', "a'b", 'a"b', 'a\\b', 'a\\', '\\a', 'ü', '😀', 'x\ny', 'id', '=', ' a ', '"', "'"];
  for (const context of contexts) {
    for (const left of delimiters) {
      for (const right of delimiters) {
        for (const id of ids) {
          const text = `${context}${left}${id}${right};`;
          for (const query of [id, id.slice(1), `${id}x`, `x${id}`, id.slice(0, -1), '', 'x']) {
            assert.ok(idEqualsScript([text], query), JSON.stringify({ text, query }));
          }
        }
      }
    }
  }
});

test('createdByScript index equals the frozen form on overlapping and sandwich shapes', () => {
  const shapes = [
    ['id = ""id = "a"', ['id = "', 'a', '"id = "a', '', 'id = "']],
    ['id = "a\'b"', ['a', "a'b", 'b', "'b"]],
    ['.id = "x"', ['.id = "x', 'x', '.id']],
    ['x.id = "y"', ['y', 'x.id = "y']],
    ['id = \\"z"', ['z', '\\', '\\z', 'z\\']],
    ['id = \\\\"w"', ['w', '\\\\', '\\', '']],
    ['\rid = "cr"', ['cr']],
    ['id\t=\r\n"mix"', ['mix']],
    ['a.setId( "#s" ); a.setAttribute("id", "#s")', ['#s', 'id', 'a']],
    ['attr("id" , "bare")', ['bare', 'id']],
    ['attr( "id" ,  "spacey" )', ['spacey']],
    ['\\.id = "dot"', ['dot', '.id = "dot']],
    ['id = "\\u0041"', ['\\u0041', 'A', 'u0041']]
  ];
  for (const [text, queries] of shapes) {
    for (const query of queries) assert.ok(idEqualsScript([text], query), JSON.stringify({ text, query }));
    for (const query of ['', 'zzz', text]) assert.ok(idEqualsScript([text], query), JSON.stringify({ text, query }));
  }
});

test('createdByScript index equals the frozen form on seeded random texts and ids', () => {
  const alphabet = ['i', 'd', 'I', 'D', '=', ' ', '\n', '\t', '\r', '\\n', '\\', '\\\\', '"', "'", '.', '(', ')', ',', 'a', '_', 'id', 'Id', 'id =',
    'setAttribute(', 'attr(', 'é', '𝟙'];
  for (let round = 0; round < 2500; round++) {
    const text = Array.from({ length: 1 + Math.floor(random() * 40) }, () => pick(alphabet)).join('');
    const texts = random() < 0.25 ? [text, Array.from({ length: 4 }, () => pick(alphabet)).join('')] : [text];
    for (let q = 0; q < 4; q++) {
      const id = Array.from({ length: Math.floor(random() * 5) }, () => pick(alphabet)).join('');
      assert.ok(idEqualsScript(texts, id), JSON.stringify({ texts, id }));
    }
  }
});

const viewOf = elements => ({ parsed: { elements } });
const elementOf = (tagLower, onclickValues) => ({ tagLower, attributes: onclickValues.map(value => ({ name: 'onclick', value })) });

test('onclick uniqueness index equals the frozen whole-view scan', () => {
  const cases = [
    [[], 'button', undefined], [[], 'button', ''],
    [[elementOf('button', [])], 'button', undefined],
    [[elementOf('button', ['go()'])], 'button', 'go()'],
    [[elementOf('button', ['go()']), elementOf('button', ['go()'])], 'button', 'go()'],
    [[elementOf('button', ['go()']), elementOf('a', ['go()'])], 'button', 'go()'],
    [[elementOf('button', ['go()', 'go()'])], 'button', 'go()'],
    [[elementOf('button', ['go()', 'stop()'])], 'button', 'go()'],
    [[elementOf('button', ['go()', 'stop()'])], 'button', 'stop()'],
    [[elementOf('button', [''])], 'button', ''],
    [[elementOf('button', ['go()'])], 'button', undefined],
    [[elementOf('button', [undefined])], 'button', undefined],
    [[elementOf('button', [null])], 'button', null],
    [[elementOf('button', ['undefined']), elementOf('button', [undefined])], 'button', undefined]
  ];
  for (const [elements, tag, value] of cases) {
    const views = new Map([['v', viewOf(elements)], ['w', viewOf([elementOf('span', ['x'])])]]);
    const index = createOnclickUniquenessIndex(views);
    for (const query of [value, undefined, null, '', 'go()', 'other']) {
      assert.equal(onclickElementCount(index, tag, query), legacyOnclickElementCount(views, tag, query),
        JSON.stringify({ elements: elements.length, tag, query }));
    }
    for (const otherTag of ['button', 'a', 'span']) {
      assert.equal(onclickElementCount(index, otherTag, value), legacyOnclickElementCount(views, otherTag, value));
    }
  }
});

test('onclick uniqueness index equals the frozen scan on seeded random views', () => {
  for (let round = 0; round < 400; round++) {
    const views = new Map();
    for (let v = 0; v < 1 + Math.floor(random() * 3); v++) {
      const elements = [];
      for (let e = 0; e < Math.floor(random() * 8); e++) {
        const values = [];
        for (let a = 0; a < Math.floor(random() * 3); a++) values.push(pick(['go()', 'stop()', '', 'x']));
        elements.push(elementOf(pick(['button', 'a', 'span']), values));
      }
      views.set(`v${v}`, viewOf(elements));
    }
    const index = createOnclickUniquenessIndex(views);
    for (const tag of ['button', 'a', 'span', 'div']) {
      for (const value of ['go()', 'stop()', '', 'x', undefined]) {
        assert.equal(onclickElementCount(index, tag, value), legacyOnclickElementCount(views, tag, value),
          JSON.stringify({ tag, value, views: views.size }));
      }
    }
  }
});

test('line index equals the frozen linear recount', () => {
  const texts = ['', '\n', '\n\n\n', 'abc', 'a\nb\nc', '\r\n\r\n', 'x'.repeat(100)];
  for (const text of texts) {
    const index = createLineIndex(text);
    for (let offset = -3; offset <= text.length + 3; offset++) {
      assert.equal(lineOfOffset(index, offset), legacyLineOfOffset(text, offset), JSON.stringify({ text, offset }));
      assert.equal(lineOfOffset(index, offset + 0.5), legacyLineOfOffset(text, offset + 0.5));
    }
  }
  for (let round = 0; round < 300; round++) {
    const text = Array.from({ length: Math.floor(random() * 60) }, () => pick(['a', '\n', '\r', ' '])).join('');
    const index = createLineIndex(text);
    for (let offset = -1; offset <= text.length + 2; offset++) {
      assert.equal(lineOfOffset(index, offset), legacyLineOfOffset(text, offset));
    }
  }
});