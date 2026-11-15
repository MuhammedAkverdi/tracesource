// Indexed equivalents of the frontend evidence scan predicates. Each fast form is
// required to be observationally identical to its frozen legacy form; the legacy
// forms in this file are the equivalence oracles and must not be edited.
const regexEscape = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// ---------------------------------------------------------------- createdByScript
// Legacy: one regex per id scanned over every script text (O(ids x bytes)).
// Match semantics: a fixed context, optional backslash + quote, the id verbatim,
// optional backslash + quote. Hence a match exists iff some context match ends at
// s, the id sits at s verbatim and a closing quote (optionally preceded by one
// backslash) follows. Context match ends are enumerable in one cheap pass, so
// membership is O(contexts x |id|) per query instead of O(regex x bytes).
const CREATED_BRANCHES = Object.freeze([
  { needles: ['id'], deltas: [0], pattern: /\bid\s*=\s*\\?["']/uy },
  { needles: ['id'], deltas: [-1], pattern: /\.id\s*=\s*\\?["']/uy },
  { needles: ['setAttribute('], deltas: [0], pattern: /setAttribute\(\s*["']id["']\s*,\s*\\?["']/uy },
  { needles: ['attr('], deltas: [0], pattern: /\battr\(\s*["']id["']\s*,\s*\\?["']/uy }
]);

function indexOfAll(text, needle) {
  const hits = [];
  let at = text.indexOf(needle);
  while (at >= 0) {
    hits.push(at);
    at = text.indexOf(needle, at + 1);
  }
  return hits;
}

export function createCreatedByIdIndex(scriptTexts) {
  const texts = [...scriptTexts];
  const starts = [];
  for (const text of texts) {
    const ends = [];
    for (const branch of CREATED_BRANCHES) {
      for (let n = 0; n < branch.needles.length; n++) {
        for (const hit of indexOfAll(text, branch.needles[n])) {
          const anchor = hit + branch.deltas[n];
          if (anchor < 0) continue;
          branch.pattern.lastIndex = anchor;
          const match = branch.pattern.exec(text);
          if (match) ends.push(match.index + match[0].length);
        }
      }
    }
    starts.push(ends);
  }
  return { texts, starts };
}

const closingQuote = (text, at) => (text[at] === '"' || text[at] === "'") ||
  (text[at] === '\\' && (text[at + 1] === '"' || text[at + 1] === "'"));

export function createdByScriptMatch(index, id) {
  const length = id.length;
  for (let i = 0; i < index.texts.length; i++) {
    const text = index.texts[i];
    for (const start of index.starts[i]) {
      if (text.startsWith(id, start) && closingQuote(text, start + length)) return true;
    }
  }
  return false;
}

export function legacyCreatedByScript(scriptTexts, id) {
  const quoted = `\\\\?["']${regexEscape(id)}\\\\?["']`;
  const pattern = new RegExp(`(?:\\bid\\s*=\\s*${quoted}|\\.id\\s*=\\s*${quoted}|setAttribute\\(\\s*["']id["']\\s*,\\s*${quoted}|\\battr\\(\\s*["']id["']\\s*,\\s*${quoted})`, 'u');
  return [...scriptTexts].some(text => pattern.test(text));
}

// ------------------------------------------------------------ onclick uniqueness
// Legacy: per inline-candidate scan of every view element (O(candidates x
// elements)). The verdict is only "exactly one element shares this tag and raw
// onclick value", so a per-(tag,value) element counter is identical.
const onclickKey = (tagLower, value) => `${tagLower}\0${value === undefined ? '#undefined' : JSON.stringify(value)}`;

export function createOnclickUniquenessIndex(views) {
  const counts = new Map();
  for (const view of views.values()) {
    for (const element of view.parsed.elements) {
      const seen = new Set();
      for (const attribute of element.attributes) {
        if (attribute.name !== 'onclick') continue;
        const key = onclickKey(element.tagLower, attribute.value);
        if (seen.has(key)) continue;
        seen.add(key);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  return { counts };
}

export function onclickElementCount(index, tagLower, value) {
  return index.counts.get(onclickKey(tagLower, value)) || 0;
}

export function legacyOnclickElementCount(views, tagLower, value) {
  return [...views.values()].flatMap(view => view.parsed.elements)
    .filter(item => item.tagLower === tagLower && item.attributes.some(attribute => attribute.name === 'onclick' && attribute.value === value)).length;
}

// ------------------------------------------------------------------- line offsets
// Legacy: linear recount of newlines from the start of the text per call.
export function createLineIndex(text) {
  const newlines = [];
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) newlines.push(at);
  return { text, newlines };
}

export function lineOfOffset(index, offset) {
  const limit = Math.min(offset, index.text.length);
  let low = 0;
  let high = index.newlines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (index.newlines[middle] < limit) low = middle + 1;
    else high = middle;
  }
  return 1 + low;
}

export function legacyLineOfOffset(text, offset) {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) if (text[index] === '\n') line += 1;
  return line;
}