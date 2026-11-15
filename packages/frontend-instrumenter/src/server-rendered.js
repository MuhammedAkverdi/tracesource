// BANK HOTFIX 010: server-rendered UI source (ASP.NET MVC Razor .cshtml, static HTML).
//
// A deliberately conservative scanner, not a Razor compiler. It reports element
// start tags with their exact source position and attributes, and marks anything it
// cannot read literally as dynamic: any Razor transition (`@`) inside a tag or an
// attribute value, a `@foreach/@for/@while` body (the element may render many
// times), script blocks containing Razor. Dynamic means "no exact binding" - the
// element is dropped with a reason, never guessed. Visible text is never read.
import { createHash } from 'node:crypto';

export const MARKUP_EXTENSIONS = /\.(?:cshtml|html?)$/iu;
const TAG_START = /[A-Za-z]/u;
const TAG_NAME = /^[A-Za-z][A-Za-z0-9:_.-]*/u;
const JS_SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript']);

const sha256 = value => createHash('sha256').update(value).digest('hex');

// Search the original string: Unicode lowercasing can expand U+0130 to two
// UTF-16 units and make every subsequent offset unsuitable for source slicing.
// HTML tag names are ASCII case-insensitive; /i without /u preserves that rule.
export function closingTagOffset(text, tag, start) {
  const closing = new RegExp('</' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  closing.lastIndex = start;
  return closing.exec(text)?.index ?? -1;
}

// Skips a balanced (...) / {...} / [...] region starting at `open`, honouring C#/JS
// string and char literals. Returns the index after the closing bracket, or -1.
function skipBalanced(text, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const stack = [pairs[text[open]]];
  let index = open + 1;
  while (index < text.length && stack.length > 0) {
    const char = text[index];
    if (char === '"' || char === '\'' || char === '`') {
      const quote = char;
      index += 1;
      while (index < text.length && text[index] !== quote) index += text[index] === '\\' ? 2 : 1;
      index += 1;
      continue;
    }
    if (pairs[char]) stack.push(pairs[char]);
    else if (char === stack[stack.length - 1]) stack.pop();
    index += 1;
  }
  return stack.length === 0 ? index : -1;
}

// Razor expression inside a tag: @(...), @{...}, @identifier(.member|(...)|[...])*
function skipRazor(text, at) {
  let index = at + 1;
  if (text[index] === '(' || text[index] === '{') {
    const end = skipBalanced(text, index);
    return end < 0 ? text.length : end;
  }
  while (index < text.length && /[A-Za-z0-9_.]/u.test(text[index])) index += 1;
  while (index < text.length && (text[index] === '(' || text[index] === '[')) {
    const end = skipBalanced(text, index);
    if (end < 0) return text.length;
    index = end;
    while (index < text.length && /[A-Za-z0-9_.]/u.test(text[index])) index += 1;
  }
  return Math.max(index, at + 1);
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

function position(starts, offset) {
  let low = 0; let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle; else high = middle - 1;
  }
  return { line: low + 1, column: offset - starts[low] };
}

// Razor loop bodies (and anything unbalanced after a loop header) render 0..n times.
function loopRegions(text, excluded) {
  const regions = [];
  const header = /(?:@|\b)(?:foreach|for|while)\s*\(/gu;
  for (let match = header.exec(text); match; match = header.exec(text)) {
    if (excluded.some(([start, end]) => match.index >= start && match.index < end)) continue;
    const open = text.indexOf('(', match.index);
    const close = skipBalanced(text, open);
    if (close < 0) { regions.push([match.index, text.length]); break; }
    let brace = close;
    while (brace < text.length && /\s/u.test(text[brace])) brace += 1;
    if (text[brace] === ';' && /^while$/u.test(text.slice(match.index, open).replace(/^@/u, '').trim())) continue;
    if (text[brace] !== '{') { regions.push([match.index, text.length]); continue; }
    const end = skipBalanced(text, brace);
    regions.push([match.index, end < 0 ? text.length : end]);
  }
  return regions;
}

export function parseServerMarkup(text) {
  const starts = lineStarts(text);
  const elements = [];
  const scriptBlocks = [];
  const rawRegions = [];
  let index = 0;
  while (index < text.length) {
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4);
      rawRegions.push([index, end < 0 ? text.length : end + 3]);
      index = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith('@*', index)) {
      const end = text.indexOf('*@', index + 2);
      rawRegions.push([index, end < 0 ? text.length : end + 2]);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    if (text[index] !== '<' || !TAG_START.test(text[index + 1] || '')) { index += 1; continue; }
    const nameMatch = TAG_NAME.exec(text.slice(index + 1, index + 65));
    const tag = nameMatch[0];
    let cursor = index + 1 + tag.length;
    const attributes = [];
    let dynamicTag = false;
    let closed = false;
    let selfClosing = false;
    while (cursor < text.length) {
      const char = text[cursor];
      if (/\s/u.test(char)) { cursor += 1; continue; }
      if (char === '>') { cursor += 1; closed = true; break; }
      if (char === '/' && text[cursor + 1] === '>') { cursor += 2; closed = true; selfClosing = true; break; }
      if (char === '@') { dynamicTag = true; cursor = skipRazor(text, cursor); continue; }
      const nameStart = cursor;
      while (cursor < text.length && !/[\s"'>/=]/u.test(text[cursor])) cursor += 1;
      if (cursor === nameStart) { cursor += 1; dynamicTag = true; continue; }
      const name = text.slice(nameStart, cursor).toLowerCase();
      // V12.7-A4: nameStart/end are the exact source span of the attribute definition.
      const nameEnd = cursor;
      while (cursor < text.length && /\s/u.test(text[cursor])) cursor += 1;
      if (text[cursor] !== '=') { attributes.push({ name, value: '', valueStart: null, quote: null, dynamic: false, nameStart, end: nameEnd }); continue; }
      cursor += 1;
      while (cursor < text.length && /\s/u.test(text[cursor])) cursor += 1;
      const quote = text[cursor] === '"' || text[cursor] === '\'' ? text[cursor] : null;
      const valueStart = quote ? cursor + 1 : cursor;
      let dynamic = false;
      cursor = valueStart;
      while (cursor < text.length && (quote ? text[cursor] !== quote : !/[\s>]/u.test(text[cursor]))) {
        if (text[cursor] === '@') {
          dynamic = true;
          const after = skipRazor(text, cursor);
          cursor = after > cursor ? after : cursor + 1;
          continue;
        }
        cursor += 1;
      }
      const value = text.slice(valueStart, cursor);
      const valueEnd = cursor;
      if (quote) cursor += 1;
      attributes.push({ name, value, valueStart, valueEnd, quote, dynamic, nameStart, end: Math.min(cursor, text.length) });
    }
    const at = position(starts, index);
    // V12.7-A3: tagEnd is the offset just after the start tag (its exact source span end).
    const element = { tag, tagLower: tag.toLowerCase(), offset: index, tagEnd: cursor, line: at.line, column: at.column, attributes,
      dynamicTag: dynamicTag || !closed, inLoop: false, selfClosing };
    elements.push(element);
    if ((element.tagLower === 'script' || element.tagLower === 'style') && closed) {
      const closing = closingTagOffset(text, element.tagLower, cursor);
      const end = closing < 0 ? text.length : closing;
      rawRegions.push([cursor, end]);
      if (element.tagLower === 'script') {
        const src = attributes.find(item => item.name === 'src');
        const type = (attributes.find(item => item.name === 'type')?.value || '').trim().toLowerCase();
        const body = text.slice(cursor, end);
        scriptBlocks.push({ start: cursor, end, src: src ? { value: src.value, dynamic: src.dynamic } : null,
          javascript: JS_SCRIPT_TYPES.has(type), hasRazor: body.includes('@'),
          // The HTML parser normalizes CRLF; the live textContent is compared LF-normalized.
          textSha256: sha256(body.replace(/\r\n?/gu, '\n')), line: position(starts, cursor).line });
      }
      index = end;
      continue;
    }
    index = cursor;
  }
  const loops = loopRegions(text, rawRegions);
  for (const element of elements) element.inLoop = loops.some(([start, end]) => element.offset > start && element.offset < end);
  return { elements, scriptBlocks, loops, rawRegions };
}

// BANK V12.6: HTML void elements never take an end tag.
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

// BANK V12.6: exact source nesting, or null. Every end tag must close the innermost
// open element and nothing may stay open. Razor branches that open a tag twice and
// close it once, implied end tags (<p>, <li>, ...) or any other imbalance make the
// whole file's nesting unknown - never a guessed parent.
export function markupParents(text, parsed) {
  const events = parsed.elements.map((element, index) => ({ offset: element.offset, index, name: null }));
  const inRaw = offset => (parsed.rawRegions || []).some(([start, end]) => offset > start && offset < end);
  const endTag = /<\/([A-Za-z][A-Za-z0-9:_.-]*)\s*>/gu;
  for (let match = endTag.exec(text); match; match = endTag.exec(text)) {
    if (!inRaw(match.index)) events.push({ offset: match.index, index: -1, name: match[1].toLowerCase() });
  }
  events.sort((a, b) => a.offset - b.offset);
  const parents = new Array(parsed.elements.length).fill(null);
  const stack = [];
  for (const event of events) {
    if (event.index >= 0) {
      const element = parsed.elements[event.index];
      parents[event.index] = stack.length > 0 ? stack[stack.length - 1] : null;
      if (!VOID_ELEMENTS.has(element.tagLower) && !element.selfClosing) stack.push(event.index);
      continue;
    }
    if (stack.length === 0 || parsed.elements[stack[stack.length - 1]].tagLower !== event.name) return null;
    stack.pop();
  }
  return stack.length === 0 ? parents : null;
}

export function staticAttribute(element, name) {
  const matches = element.attributes.filter(item => item.name === name);
  if (matches.length !== 1 || matches[0].dynamic || matches[0].valueStart === null) return null;
  return matches[0];
}

// A JavaScript file with exactly the positions of the markup file: every character
// outside Razor-free inline <script> blocks and static onclick attribute values is
// blanked (newlines kept). Line/column in this file are line/column in the view.
export function inlineScriptProjection(text, parsed) {
  const chars = text.split('').map(char => (char === '\n' || char === '\r' ? char : ' '));
  const blocks = [];
  const sites = [];
  for (const block of parsed.scriptBlocks) {
    if (block.src || !block.javascript || block.hasRazor) continue;
    for (let index = block.start; index < block.end; index++) chars[index] = text[index];
    blocks.push(block);
  }
  for (const element of parsed.elements) {
    const onclick = element.attributes.filter(item => item.name === 'onclick');
    if (onclick.length !== 1) continue;
    const attribute = onclick[0];
    // Entities or Razor change what the browser executes; unquoted values are not exact.
    if (attribute.dynamic || !attribute.quote || /[&@]/u.test(attribute.value) || element.dynamicTag) continue;
    for (let index = attribute.valueStart; index < attribute.valueEnd; index++) chars[index] = text[index];
    chars[attribute.valueEnd] = ';';
    sites.push({ element, start: attribute.valueStart, end: attribute.valueEnd + 1 });
  }
  if (blocks.length === 0 && sites.length === 0) return null;
  return { text: chars.join(''), blocks, sites };
}

// Counts only; describes the frontend architecture actually present.
export function markupArchitectureCounts(parsed) {
  const count = predicate => parsed.elements.filter(predicate).length;
  const hasAttribute = (element, pattern) => element.attributes.some(item => pattern.test(item.name));
  return {
    elements: parsed.elements.length,
    elementsWithStaticId: count(element => staticAttribute(element, 'id') !== null),
    elementsWithDynamicAttributes: count(element => element.dynamicTag || element.attributes.some(item => item.dynamic)),
    elementsInRazorLoops: count(element => element.inLoop),
    inlineOnclickAttributes: count(element => element.attributes.some(item => item.name === 'onclick')),
    buttons: count(element => element.tagLower === 'button'),
    anchors: count(element => element.tagLower === 'a'),
    anchorTagHelpers: count(element => element.tagLower === 'a' && hasAttribute(element, /^asp-/u)),
    forms: count(element => element.tagLower === 'form'),
    formTagHelpers: count(element => element.tagLower === 'form' && hasAttribute(element, /^asp-/u)),
    submitInputs: count(element => element.tagLower === 'input' && /^(?:submit|image)$/iu.test(staticAttribute(element, 'type')?.value || '')),
    partialTags: count(element => element.tagLower === 'partial'),
    viewComponentTags: count(element => element.tagLower.startsWith('vc:')),
    scriptReferences: parsed.scriptBlocks.filter(block => block.src).length,
    inlineScriptBlocks: parsed.scriptBlocks.filter(block => !block.src).length,
    inlineScriptBlocksWithRazor: parsed.scriptBlocks.filter(block => !block.src && block.hasRazor).length
  };
}
