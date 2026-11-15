// V12.7-A4: source attribute definitions of every A3 template candidate.
//
// A3 answers which start-tag span produced a runtime element. A4 answers, for one
// attribute of that element, which exact source attribute definition produced it.
// This module is the source half: for EVERY candidate of the A3 index (same
// candidate IDs, same snapshot bytes, same scanner) it records each attribute
// definition of the start tag with its exact span and a conservative syntax
// class. It never evaluates Razor or C#; it only classifies the source text.
//
// Attribute grammar (trace.a4.attribute-grammar/1):
//   LITERAL        a value without Razor (quoted, unquoted or valueless).
//   RAZOR_MEMBER   a quoted value that is exactly one implicit Razor expression
//                  `@identifier(.identifier)*` and nothing else.
//   RAZOR_EXPLICIT a quoted value that is exactly one `@( ... )` expression.
//   RAZOR_MIXED    literal text and Razor in one value (class fragments, ...).
//   RAZOR_OTHER    anything else with '@' (calls, indexers, keywords, escapes,
//                  email-like text, '@' inside a static .html file).
// Only LITERAL and RAZOR_MEMBER can ever be confirmed by the host; the other
// classes exist so that the host names the exact unsupported form.
//
// Candidate flags make the COMPLETE set honest about attribute injection: an
// unquoted Razor value is HTML-encoded without encoding spaces, so its output can
// add further attributes to the same start tag. A candidate that can do that
// could have produced a runtime element that no exact candidate declares, so the
// host refuses every A4 binding for that tag. Nothing here is text: attribute
// values and visible text never leave this module; names, spans and classes are
// structure.
import { parseTemplateMarkup } from './razor-opt-out.js';
import { sha256 } from './canonical.js';

export const ATTRIBUTE_ORIGIN_INDEX_SCHEMA = 'trace.pilot.attribute-origin-index/1';
export const ATTRIBUTE_GRAMMAR = 'trace.a4.attribute-grammar/1';
export const ATTRIBUTE_SYNTAX = Object.freeze(['LITERAL', 'RAZOR_MEMBER', 'RAZOR_EXPLICIT', 'RAZOR_MIXED', 'RAZOR_OTHER']);
export const ATTRIBUTE_QUOTES = Object.freeze(['"', '\'', 'UNQUOTED', 'NONE']);
// Candidate flags.
export const CANDIDATE_INJECTION = 1; // an unquoted Razor value can add attributes to this start tag
export const CANDIDATE_SPREAD = 2;    // Razor inside the start tag outside any value (@attributes, splats)
export const CANDIDATE_TAG_HELPER = 4; // a tag helper or URL resolution rewrites this start tag
export const CANDIDATE_NAME_UNMODELED = 8; // an attribute name outside the modeled grammar
// Attribute flags.
export const ATTRIBUTE_CHARACTER_REFERENCE = 1;
export const ATTRIBUTE_CARRIAGE_RETURN = 2;
export const ATTRIBUTE_URL_RESOLUTION = 4;
// A Razor fragment that is not a plain member chain (call, indexer, explicit
// expression, keyword, email-like text): it can render raw IHtmlContent (e.g.
// RenderBody(), a templated delegate) that A3's snapshot guards do not name, and
// raw content inside a quoted value can close it and add attributes.
export const ATTRIBUTE_RAW_CAPABLE = 8;
export const ATTRIBUTE_TAG_HELPER = 16;

const MARKUP = /\.(?:cshtml|html?)$/iu;
const RAZOR = /\.cshtml$/iu;
const ATTRIBUTE_NAME = /^[a-z_:][a-z0-9_:.-]{0,127}$/u;
const MEMBER = /^@([A-Za-z_][A-Za-z0-9_]*)(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u;
// C# keywords and Razor directives: `@true`, `@if`, `@model` ... are not member access.
const RESERVED = new Set(['true', 'false', 'null', 'await', 'if', 'else', 'for', 'foreach', 'while', 'do', 'switch', 'case', 'using', 'try',
  'catch', 'finally', 'lock', 'section', 'functions', 'model', 'inherits', 'inject', 'helper', 'page', 'layout', 'addTagHelper',
  'removeTagHelper', 'tagHelperPrefix', 'namespace', 'implements', 'typeof', 'sizeof', 'default', 'new', 'this', 'base', 'checked',
  'unchecked', 'fixed', 'unsafe', 'nameof', 'is', 'as', 'in', 'out', 'ref', 'return', 'throw', 'yield', 'goto', 'var', 'dynamic',
  'attribute', 'preservewhitespace', 'rendermode', 'typeparam', 'code', 'bind', 'on']);
// Attribute dictionaries and builders whose keys are data, not markup (informational
// guard: A3 already refuses a binding for markup these produce).
const DICTIONARY_PRODUCER = /\b(?:TagBuilder|MergeAttributes?|AnonymousObjectToHtmlAttributes|RouteValueDictionary|htmlAttributes)\b|\b(?:I?Dictionary|IReadOnlyDictionary)\s*<\s*string\s*,\s*object\??\s*>/u;
const TAG_HELPER_DETAILS = new Set(['TAG_HELPER_ATTRIBUTE', 'TAG_HELPER_ELEMENT', 'TAG_HELPER_OUTPUT_UNMODELED', 'URL_RESOLUTION']);

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

// Same convention as A3 spans: line 1-based, column 0-based UTF-16 offset.
function position(starts, offset) {
  let low = 0; let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle; else high = middle - 1;
  }
  return { line: low + 1, column: offset - starts[low] };
}

function offsetOf(starts, { line, column }) {
  return starts[line - 1] + column;
}

// End of the balanced (...) or [...] group opening at `open`, honouring C# string
// literals, or -1.
function groupEnd(value, open) {
  const close = { '(': ')', '[': ']' };
  const stack = [close[value[open]]];
  for (let index = open + 1; index < value.length; index++) {
    const char = value[index];
    if (char === '"' || char === '\'') {
      index += 1;
      while (index < value.length && value[index] !== char) index += value[index] === '\\' ? 2 : 1;
      continue;
    }
    if (close[char]) stack.push(close[char]);
    else if (char === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return index + 1; }
  }
  return -1;
}

// End of the single Razor expression starting at value[0] === '@' (explicit
// `@(...)`, or implicit identifier/member/call/indexer chain), or -1.
function expressionEnd(value) {
  if (value[1] === '(') return groupEnd(value, 1);
  let index = 1;
  if (!/[A-Za-z_]/u.test(value[index] || '')) return -1;
  for (;;) {
    while (index < value.length && /[A-Za-z0-9_.]/u.test(value[index])) index += 1;
    if (value[index] !== '(' && value[index] !== '[') return index;
    index = groupEnd(value, index);
    if (index < 0) return -1;
  }
}

// True when some Razor fragment of the value is not a plain `@member.chain`
// (`@@` is Razor's literal-@ escape and renders nothing dynamic).
export function rawCapable(value) {
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== '@') continue;
    if (value[index + 1] === '@') { index += 1; continue; }
    const rest = value.slice(index);
    const end = expressionEnd(rest);
    if (end < 0) return true;
    const member = MEMBER.exec(rest.slice(0, end));
    if (!member || RESERVED.has(member[1])) return true;
    index += end - 1;
  }
  return false;
}

/** Syntax class of one attribute value (see the grammar above). */
export function attributeSyntax(attribute, razor) {
  if (!attribute.dynamic) return 'LITERAL';
  const value = attribute.value;
  if (!razor || value.includes('@@')) return 'RAZOR_OTHER';
  const member = MEMBER.exec(value);
  if (member) return RESERVED.has(member[1]) ? 'RAZOR_OTHER' : 'RAZOR_MEMBER';
  const end = value.startsWith('@') ? expressionEnd(value) : -1;
  if (end === value.length) return value[1] === '(' ? 'RAZOR_EXPLICIT' : 'RAZOR_OTHER';
  // Literal text around or between Razor fragments.
  return 'RAZOR_MIXED';
}

/**
 * Builds the per-repository attribute origin index from the A3 index of the same
 * repository and the same snapshot sources.
 * @param repoId        repository id of the workspace
 * @param sources       Map<repo-relative path, Buffer> of the pinned snapshot files
 * @param templateIndex result of buildTemplateOriginIndex for this repository
 */
export function buildAttributeOriginIndex({ repoId, sources, templateIndex }) {
  const guards = [];
  const records = [];
  for (const file of [...sources.keys()].sort(byText)) {
    if (!/\.(?:cs|cshtml)$/iu.test(file)) continue;
    if (DICTIONARY_PRODUCER.test(Buffer.from(sources.get(file)).toString('utf8'))) guards.push({ repoId, file, reason: 'ATTRIBUTE_DICTIONARY_PRODUCER' });
  }
  const byFile = new Map();
  for (const candidate of templateIndex.candidates) {
    if (!byFile.has(candidate.file)) byFile.set(candidate.file, []);
    byFile.get(candidate.file).push(candidate);
  }
  for (const [file, candidates] of [...byFile].sort(([a], [b]) => byText(a, b))) {
    if (!MARKUP.test(file) || !sources.has(file)) throw new Error(`A4 attribute index: A3 candidate file ${file} is not a snapshot markup file`);
    const text = Buffer.from(sources.get(file)).toString('utf8');
    const razor = RAZOR.test(file);
    const parsed = parseTemplateMarkup(text,razor).parsed;
    const starts = lineStarts(text);
    const at = offset => position(starts, offset);
    const elements = new Map(parsed.elements.map(element => [element.offset, element]));
    for (const candidate of candidates) {
      const element = elements.get(offsetOf(starts, candidate.start));
      if (!element) throw new Error(`A4 attribute index: no start tag at the A3 span of candidate ${candidate.candidateId}`);
      let flags = 0;
      if (element.dynamicTag) flags |= CANDIDATE_SPREAD;
      if (candidate.details.some(detail => TAG_HELPER_DETAILS.has(detail)) || (razor && element.attributes.some(item => item.name.startsWith('asp-')))) flags |= CANDIDATE_TAG_HELPER;
      const occurrences = new Map();
      for (const attribute of element.attributes) occurrences.set(attribute.name, (occurrences.get(attribute.name) || 0) + 1);
      const attributes = [];
      for (const attribute of element.attributes) {
        if (attribute.dynamic && attribute.quote === null && attribute.valueStart !== null) flags |= CANDIDATE_INJECTION;
        if (!ATTRIBUTE_NAME.test(attribute.name)) { flags |= CANDIDATE_NAME_UNMODELED; continue; }
        let attributeFlags = 0;
        if (attribute.value.includes('&')) attributeFlags |= ATTRIBUTE_CHARACTER_REFERENCE;
        if (attribute.value.includes('\r')) attributeFlags |= ATTRIBUTE_CARRIAGE_RETURN;
        if (razor && attribute.value.startsWith('~/')) attributeFlags |= ATTRIBUTE_URL_RESOLUTION;
        if (attribute.name.startsWith('asp-')) attributeFlags |= ATTRIBUTE_TAG_HELPER;
        if (razor && attribute.dynamic && rawCapable(attribute.value)) attributeFlags |= ATTRIBUTE_RAW_CAPABLE;
        const hasValue = attribute.valueStart !== null;
        attributes.push({
          name: attribute.name,
          occurrences: occurrences.get(attribute.name),
          syntax: attributeSyntax(attribute, razor),
          quote: !hasValue ? 'NONE' : attribute.quote === null ? 'UNQUOTED' : attribute.quote,
          flags: attributeFlags,
          start: at(attribute.nameStart),
          end: at(attribute.end),
          valueStart: hasValue ? at(attribute.valueStart) : null,
          valueEnd: hasValue ? at(attribute.valueEnd) : null
        });
      }
      records.push({ candidateId: candidate.candidateId, repoId, file, sourceSha256: candidate.sourceSha256, tag: candidate.tag, flags, attributes });
    }
  }
  return {
    repoId,
    candidates: records.sort((a, b) => byText(a.candidateId, b.candidateId)),
    guards: guards.sort((a, b) => byText(`${a.file}\0${a.reason}`, `${b.file}\0${b.reason}`))
  };
}

// Workspace payload over every repository (same scope as the A3 template index).
export function mergeAttributeOriginIndexes(indexes) {
  const candidates = indexes.flatMap(item => item.candidates).sort((a, b) => byText(a.candidateId, b.candidateId));
  const guards = indexes.flatMap(item => item.guards);
  const count = predicate => candidates.reduce((total, item) => total + item.attributes.filter(predicate).length, 0);
  const counts = { candidates: candidates.length, attributes: count(() => true), guards: guards.length,
    injectionCandidates: candidates.filter(item => (item.flags & CANDIDATE_INJECTION) !== 0).length };
  for (const name of ATTRIBUTE_SYNTAX) counts[name] = count(item => item.syntax === name);
  return { schemaVersion: ATTRIBUTE_ORIGIN_INDEX_SCHEMA, grammarVersion: ATTRIBUTE_GRAMMAR, counts, candidates, guards,
    // Exact identity of the A3 candidate set this index describes, one record per A3 candidate.
    candidateSetSha256: sha256(candidates.map(item => item.candidateId).join('\n')) };
}
