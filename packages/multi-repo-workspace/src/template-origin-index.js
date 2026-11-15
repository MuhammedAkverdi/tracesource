// V12.7-A3: template origin index of the analyzed snapshot.
//
// A3 asks which source template span produced one runtime UI node. The runtime
// side proves the node was created by the HTML parser from the served document
// (TRACE's document-start observer). This module supplies the other half: the
// complete, conservative set of snapshot constructs that could have put an
// element with a given tag and exact attribute set into a served Razor/HTML page.
//
// Emission model (trace.a3.emission-model/1), deliberately not a Razor compiler:
//   LITERAL            a start tag whose tag and every attribute are literal; the
//                      parser creates exactly that element (candidate for binding).
//   IDENTITY_TRANSFORM pinned Anchor/Form effects preserve source identity; the
//                      generated href/action value remains unverified.
//   DYNAMIC_ATTRIBUTE  a start tag with Razor in an attribute value; its value is
//                      unknown and the attribute may be dropped at render (A4).
//   TRANSFORM          markup a tag helper or URL resolution may rewrite; any
//                      attribute set is possible.
//   PARSER_REPAIR      markup the HTML parser may repeat or rename (clone of an
//                      unsafely closed formatting element, <image>, entities A3 v1
//                      does not decode, non-ASCII attribute names).
//   emitters           Razor/HTML constructs whose output is markup A3 cannot see
//                      (Html.Raw, HTML helpers, view components, unresolved
//                      partials, dynamic tag names); each lists the tags it may emit.
//   guards             snapshot facts that make the model incomplete for every tag
//                      (C# raw-markup producers, custom tag helpers, non-Razor view
//                      engines, comment forms the scanner does not model).
// Nothing here is text: visible text is never read. Attribute values are stored
// only as SHA-256 digests; names, tags, repo-relative paths and spans are structure.
// Absence of a construct from this index is what makes a binding unique, so every
// uncertainty adds a candidate instead of removing one.
import { canonicalJson, sha256 } from './canonical.js';
import { buildTagHelperScope, possibleTagHelpers } from './tag-helper-scope.js';
import { buildRazorRawScope } from './razor-raw-scope.js';
import { parseTemplateMarkup } from './razor-opt-out.js';

export const TEMPLATE_ORIGIN_INDEX_SCHEMA = 'trace.pilot.template-origin-index/1';
export const TEMPLATE_EMISSION_MODEL = 'trace.a3.emission-model/1';
export const TEMPLATE_CANDIDATE_SCHEMA = 'trace.a3.template-candidate/1';
export const TEMPLATE_CANDIDATE_CLASSES = Object.freeze(['LITERAL', 'IDENTITY_TRANSFORM', 'DYNAMIC_ATTRIBUTE', 'TRANSFORM', 'PARSER_REPAIR']);
// Same identity formula as V12.6 static-interaction-locators.js (cross-reference only).
const STATIC_LOCATOR_SCHEMA = 'trace.pilot.static-locator/1';

const MARKUP = /\.(?:cshtml|html?)$/iu;
const RAZOR = /\.cshtml$/iu;
// Other view engines render markup A3 v1 does not scan.
const NON_RAZOR_MARKUP = /\.(?:aspx|ascx|master|vbhtml|razor)$/iu;
const TAG = /^[a-z][a-z0-9-]{0,31}$/u;
const ATTRIBUTE_NAME = /^[a-z_:][a-z0-9_:.-]{0,127}$/u;
const FORMATTING = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);
// Descendants that never close or reopen an ancestor in the HTML tree builder.
const PHRASING_SAFE = new Set(['abbr', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'img', 'kbd', 'mark', 'q',
  's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// Tag helper wrappers render only their content (ASP.NET Core, when tag helpers are active).
const TAG_HELPER_WRAPPERS = new Set(['environment', 'cache', 'distributed-cache']);
const ANY = '*';
// HTML helpers whose output tags are fixed; composition helpers render another
// analyzed template; everything else (Raw, Display/Editor templates, child
// actions, unknown helpers) may emit any markup.
const HELPER_TAGS = new Map(Object.entries({
  ActionLink: ['a'], RouteLink: ['a'], BeginForm: ['form', 'input'], BeginRouteForm: ['form', 'input'], EndForm: ['input'],
  AntiForgeryToken: ['input'], TextBox: ['input'], TextBoxFor: ['input'], Password: ['input'], PasswordFor: ['input'],
  Hidden: ['input'], HiddenFor: ['input'], CheckBox: ['input'], CheckBoxFor: ['input'], RadioButton: ['input'], RadioButtonFor: ['input'],
  TextArea: ['textarea'], TextAreaFor: ['textarea'], DropDownList: ['select', 'option', 'optgroup'], DropDownListFor: ['select', 'option', 'optgroup'],
  ListBox: ['select', 'option', 'optgroup'], ListBoxFor: ['select', 'option', 'optgroup'], Label: ['label'], LabelFor: ['label'], LabelForModel: ['label'],
  ValidationMessage: ['span'], ValidationMessageFor: ['span'], ValidationSummary: ['div', 'ul', 'li', 'span'],
  DisplayName: [], DisplayNameFor: [], DisplayNameForModel: [], DisplayText: [], DisplayTextFor: [], Value: [], ValueFor: [], ValueForModel: [],
  Id: [], IdFor: [], IdForModel: [], Name: [], NameFor: [], NameForModel: [], Encode: [], AttributeEncode: [], FormatValue: [],
  GenerateIdFromName: [], EnableClientValidation: [], EnableUnobtrusiveJavaScript: []
}));
const COMPOSITION_HELPERS = new Set(['Partial', 'PartialAsync', 'RenderPartial', 'RenderPartialAsync']);
// Raw Razor expressions can close their context and emit arbitrary markup.
const RAZOR_RAW_TYPE = /\b(?:HtmlString|MvcHtmlString|IHtmlContent|IHtmlString|HtmlContentBuilder|TagBuilder|HtmlFormattableString|IHtmlLocalizer|IViewLocalizer|HtmlLocalizer|ViewLocalizer|LocalizedHtmlString)\b/gu;
// The page's own writer emits markup verbatim (WriteLiteral("<a ...>") is never a scanned element).
const RAZOR_WRITER = /\b(?:WriteLiteral|WriteAttribute|WriteAttributeValue|BeginWriteAttribute|EndWriteAttribute|WriteAsync|Write|WriteTo)\s*\(/gu;
const RAZOR_UI_PACKAGE = /Include\s*=\s*"(?:Microsoft\.AspNetCore\.Identity\.UI|Microsoft\.AspNetCore\.Components[^"]*)"/iu;
const BUILT_IN_TAG_HELPERS = 'Microsoft.AspNetCore.Mvc.TagHelpers';
// Route attributes of the anchor, form and form-action tag helpers (they only add href/action/formaction).
const ROUTE_HELPER_ATTRIBUTE = /^asp-(?:action|controller|area|page|page-handler|route|route-.+|all-route-data|fragment|host|protocol)$/u;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

// Same convention as V12.6 source anchors: line 1-based, column 0-based UTF-16 offset.
function position(starts, offset) {
  let low = 0; let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle; else high = middle - 1;
  }
  return { line: low + 1, column: offset - starts[low] };
}

// Attribute value exactly as the HTML tokenizer stores it, or null when A3 v1
// does not model the transformation. CR/CRLF become LF (input preprocessing).
// Only these character references are decoded; any other '&' followed by an
// alphanumeric or '#' is left to PARSER_REPAIR instead of being guessed.
function tokenizerValue(raw) {
  const value = raw.replace(/\r\n?/gu, '\n');
  if (value.includes('\0')) return null;
  if (!value.includes('&')) return value;
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
  let out = '';
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== '&') { out += value[index]; continue; }
    const rest = value.slice(index + 1, index + 12);
    const name = /^([a-z]{2,4});/u.exec(rest);
    const decimal = /^#([0-9]{1,7});/u.exec(rest);
    const hex = /^#[xX]([0-9a-fA-F]{1,6});/u.exec(rest);
    let code = null;
    if (name && Object.hasOwn(named, name[1])) { out += named[name[1]]; index += name[0].length; continue; }
    if (decimal) code = Number.parseInt(decimal[1], 10);
    else if (hex) code = Number.parseInt(hex[1], 16);
    else if (/^[A-Za-z0-9#]/u.test(rest)) return null;
    else { out += '&'; continue; }
    // The tokenizer replaces these code points; A3 v1 does not model the table.
    if (code === 0 || (code >= 0x80 && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return null;
    out += String.fromCodePoint(code);
    index += (decimal || hex)[0].length;
  }
  return out;
}

// HOTFIX-013: one start tag exactly as the HTML tokenizer reads it (tag open to the
// emitted token), or null at end of input. The scanner separates on JavaScript
// whitespace; the tokenizer only on TAB, LF, FF, CR (as LF) and SPACE, lowercases
// ASCII only and never gives '@' a meaning. Names and raw values are compared with
// the scanner's view of the same tag; any difference means the scanner's
// candidate is not the element the browser builds.
const HTML_WHITESPACE = new Set(['\t', '\n', '\f', '\r', ' ']);
const asciiLower = value => value.replace(/[A-Z]/gu, char => char.toLowerCase());
// `char(i)` is the served character at source offset i (undefined past the end).
function tokenizeStartTag(char, offset) {
  let index = offset + 1;
  const at = () => char(index);
  const stops = value => value === undefined || HTML_WHITESPACE.has(value) || value === '/' || value === '>';
  const take = (start, end) => { let out = ''; for (let i = start; i < end; i++) out += char(i); return out; };
  let tag = '';
  while (!stops(at())) tag += char(index++);
  const attributes = [];
  for (;;) {
    while (HTML_WHITESPACE.has(at())) index += 1;
    const next = at();
    if (next === undefined) return null;
    if (next === '>') return { tag: asciiLower(tag), attributes, end: index + 1 };
    if (next === '/') {
      index += 1;
      if (at() === '>') return { tag: asciiLower(tag), attributes, end: index + 1 };
      continue; // reconsumed in the before-attribute-name state
    }
    let name = char(index++); // a leading '=' belongs to the name
    while (!stops(at()) && at() !== '=') name += char(index++);
    while (HTML_WHITESPACE.has(at())) index += 1;
    if (at() !== '=') { attributes.push([asciiLower(name), null]); continue; }
    index += 1;
    while (HTML_WHITESPACE.has(at())) index += 1;
    const quote = at() === '"' || at() === '\'' ? at() : null;
    const start = quote ? index + 1 : index;
    index = start;
    while (at() !== undefined && (quote ? at() !== quote : !HTML_WHITESPACE.has(at()) && at() !== '>')) index += 1;
    if (at() === undefined) return null;
    attributes.push([asciiLower(name), take(start, index)]);
    if (quote) index += 1;
  }
}

// null when the tokenizer agrees with the scanner about this start tag, else
// { extent } (true when the tag also ends elsewhere, so the following markup is
// not what the scanner saw). Razor attribute values are masked: Razor encodes
// quotes, '<' and '>' in them, so they stay inside their own value. A tag with
// Razor outside attribute values is left to the TRANSFORM class.
function tokenizerDivergence(text, element, razor) {
  const masks = razor ? element.attributes.filter(item => item.dynamic).map(item => [item.valueStart, item.valueEnd]) : [];
  const char = index => (masks.some(([start, end]) => index >= start && index < end) ? 'x' : text[index]);
  if (razor) for (let index = element.offset; index < element.tagEnd; index++) if (char(index) === '@') return null;
  const token = tokenizeStartTag(char, element.offset);
  if (!token) return { extent: false }; // the browser emits no element for it
  if (token.end !== element.tagEnd) return { extent: true };
  const value = attribute => {
    if (attribute.valueStart === null) return null;
    let out = '';
    for (let index = attribute.valueStart; index < attribute.valueEnd; index++) out += char(index);
    return out;
  };
  const same = token.tag === element.tagLower && token.attributes.length === element.attributes.length &&
    token.attributes.every(([name, tokenValue], index) => name === element.attributes[index].name && tokenValue === value(element.attributes[index]));
  return same ? null : { extent: false };
}

// Exact source nesting with end tags, or null. HTML semantics: '/>' closes only
// void elements and elements inside svg/math; anything else keeps the element
// open, so the scanner's balanced view would be wrong and the file is inexact.
function exactNesting(text, parsed) {
  const events = parsed.elements.map((element, index) => ({ offset: element.offset, index, name: null, end: element.tagEnd }));
  const inRaw = offset => parsed.rawRegions.some(([start, end]) => offset > start && offset < end);
  const endTag = /<\/([A-Za-z][A-Za-z0-9:_.-]*)\s*>/gu;
  for (let match = endTag.exec(text); match; match = endTag.exec(text)) {
    if (!inRaw(match.index)) events.push({ offset: match.index, index: -1, name: match[1].toLowerCase(), end: match.index + match[0].length });
  }
  events.sort((a, b) => a.offset - b.offset);
  const parents = new Array(parsed.elements.length).fill(null);
  const ends = new Array(parsed.elements.length).fill(null);
  const stack = [];
  for (const event of events) {
    if (event.index >= 0) {
      const element = parsed.elements[event.index];
      parents[event.index] = stack.length > 0 ? stack[stack.length - 1] : null;
      const foreign = stack.some(index => ['svg', 'math'].includes(parsed.elements[index].tagLower));
      if (VOID.has(element.tagLower)) continue;
      if (element.selfClosing) { if (foreign || ['svg', 'math'].includes(element.tagLower)) continue; return null; }
      stack.push(event.index);
      continue;
    }
    if (stack.length === 0 || parsed.elements[stack[stack.length - 1]].tagLower !== event.name) return null;
    ends[stack.pop()] = { start: event.offset, end: event.end };
  }
  return stack.length === 0 ? { parents, ends } : null;
}

function regions(text, pattern) {
  const list = [];
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) list.push([match.index, match.index + match[0].length]);
  return list;
}

// Razor comments are removed at compile time; nothing inside them renders.
function razorComments(parsed, text) {
  return parsed.rawRegions.filter(([start]) => text.startsWith('@*', start));
}

function inside(list, offset) {
  return list.some(([start, end]) => offset >= start && offset < end);
}

function viewName(value) {
  const clean = value.replace(/\\/gu, '/').split('/').pop().replace(/\.cshtml$/iu, '');
  return clean.toLowerCase();
}

/**
 * Builds the per-repository template origin index.
 * @param repoId       repository id of the workspace
 * @param sources      Map<repo-relative path, Buffer> of the pinned snapshot files
 * @param localSnapshot snapshot manifest (authority); null only in unit tests
 * @param staticLocatorIds Set of V12.6 locatorIds produced for this repository
 */
export function buildTemplateOriginIndex({ repoId, sources, localSnapshot, staticLocatorIds = new Set() }) {
  const files = [...sources.keys()].sort(byText);
  const snapshotSha256 = localSnapshot ? localSnapshot.snapshotSha256 : null;
  const guards = [];
  const emitters = [];
  const candidates = [];
  const templateFiles = [];
  const guard = (reason, file) => guards.push({ repoId, file, reason });

  const views = files.filter(file => MARKUP.test(file));
  const razorViews = views.filter(file => RAZOR.test(file));
  const viewNames = new Set(razorViews.map(viewName));
  const texts = new Map(views.map(file => [file, Buffer.from(sources.get(file)).toString('utf8')]));

  const packageAuthority = localSnapshot?.repositories.find(r => r.repositoryId === repoId)?.packageTagHelperAuthority ?? null;
  if (packageAuthority && packageAuthority.closureSha256 !== localSnapshot.repositories.find(r => r.repositoryId === repoId).packageClosureSha256)
    throw new Error('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  const tagHelperScope = buildTagHelperScope(sources, packageAuthority);
  // Unresolved assemblies remain snapshot-wide. Known source helpers are
  // classified at their invocation, including a separate opaque output emitter.
  let tagHelpersActive = false;
  for (const file of razorViews) {
    const scope = tagHelperScope.forView(file);
    if (scope.descriptors.length || scope.unknown) tagHelpersActive = true;
    if (scope.generationEvaluationFailed) guard('PACKAGE_GENERATION_EVALUATION_FAILED', file);
    else if (scope.unknown) guard('CUSTOM_TAG_HELPER_ASSEMBLY', file);
  }
  for (const file of files) {
    if (NON_RAZOR_MARKUP.test(file)) guard('NON_RAZOR_VIEW_ENGINE_SOURCE', file);
    else if (/\.csproj$/iu.test(file) && RAZOR_UI_PACKAGE.test(Buffer.from(sources.get(file)).toString('utf8'))) guard('PRECOMPILED_RAZOR_UI_PACKAGE', file);
  }

  const rawScope = buildRazorRawScope(sources, tagHelperScope);
  // No Razor entry point exists to establish reachability for another view engine.
  if (!razorViews.length) for (const file of tagHelperScope.rawFiles) guard('CSHARP_RAW_MARKUP_PRODUCER', file);

  for (const file of views) {
    const text = texts.get(file);
    const razor = RAZOR.test(file);
    
    if (razor && rawScope.views.get(file).reasons.size) {
      // Data-produced markup can forge any element, regardless of TagBuilder's
      // constructor tag or the literal candidate's tag. Never narrow this to a tag.
      emitters.push({ repoId, file, line: 1, column: 0, tags: [ANY], reason: 'UNVERIFIED_TEMPLATE_TRANSFORM', detail: 'CSHARP_RAW_MARKUP_PRODUCER' });
    }
    const scope = razor ? tagHelperScope.forView(file) : { descriptors:[], unknown:false, prefix:'' };
    const normalized = parseTemplateMarkup(text,razor);
    const { text:parseText, parsed, offsets:optOutOffsets } = normalized;
    const starts = lineStarts(text);
    const nesting = exactNesting(parseText, parsed);
    const sourceSha256 = sha256(sources.get(file));
    const templateKind = razor ? 'RAZOR' : 'HTML';
    templateFiles.push({ repoId, file, templateKind, sourceSha256, nestingExact: nesting !== null });
    const at = offset => position(starts, offset);
    const emit = (offset, tags, reason, detail) => emitters.push({ repoId, file, ...at(offset), tags: [...new Set(tags)].sort(byText), reason, detail });
    const comments = razorComments(parsed, text);

    // HTML comment forms the scanner does not terminate like the tokenizer.
    for (const [start, end] of parsed.rawRegions) {
      if (!text.startsWith('<!--', start)) continue;
      const body = text.slice(start, end);
      if (body.startsWith('<!-->') || body.startsWith('<!--->') || body.includes('--!>')) emit(start, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'HTML_COMMENT_TERMINATION_UNMODELED');
    }
    // HOTFIX-013: '@*' is text in static HTML, but the scanner skips it as a Razor
    // comment; elements the browser builds inside it are missing from the index.
    if (!razor) {
      for (const [start] of parsed.rawRegions) if (text.startsWith('@*', start)) emit(start, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'RAZOR_COMMENT_SYNTAX_IN_HTML');
    }
    // Start tags the scanner does not see as elements: '<@expr', '<tag@expr' and
    // the Razor tag-helper opt-out '<!tag' (rendered as '<tag').
    for (const [start] of regions(text, /<@|<[A-Za-z][A-Za-z0-9:_.-]*@/gu)) {
      if (!inside(comments, start) && !inside(parsed.rawRegions, start)) emit(start, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'RAZOR_DYNAMIC_TAG_NAME');
    }
    if (razor && optOutOffsets.size && !nesting) for (const offset of optOutOffsets)
      emit(offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OPT_OUT_UNMODELED');
    if (razor) for (const match of text.matchAll(/<!(?!doctype\b|--)/giu)) {
      if (!optOutOffsets.has(match.index) && !inside(normalized.rawRegions,match.index))
        emit(match.index, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OPT_OUT_UNMODELED');
    }

    if (razor) {
      // Helper calls anywhere in the view (markup expressions and code blocks).
      for (const match of text.matchAll(/\b(Html|Ajax|Scripts|Styles|Component|Json)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^<>()]*>)?\s*\(/gu)) {
        if (inside(comments, match.index)) continue;
        const [, owner, method] = match;
        if (owner === 'Html' && COMPOSITION_HELPERS.has(method)) {
          const argument = /^\s*"([^"@{}]+)"\s*[,)]/u.exec(text.slice(match.index + match[0].length));
          if (!argument || !viewNames.has(viewName(argument[1]))) emit(match.index, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'UNRESOLVED_PARTIAL');
          continue;
        }
        if (owner === 'Html' && HELPER_TAGS.has(method)) {
          const tags = HELPER_TAGS.get(method);
          if (tags.length > 0) emit(match.index, tags, 'UNVERIFIED_TEMPLATE_TRANSFORM', 'HTML_HELPER_OUTPUT');
          continue;
        }
        if (owner === 'Scripts' && method === 'Render') { emit(match.index, ['script'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'BUNDLE_OUTPUT'); continue; }
        if (owner === 'Styles' && method === 'Render') { emit(match.index, ['link'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'BUNDLE_OUTPUT'); continue; }
        if (owner === 'Ajax' && method === 'ActionLink') { emit(match.index, ['a'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'HTML_HELPER_OUTPUT'); continue; }
        if (owner === 'Ajax' && method === 'BeginForm') { emit(match.index, ['form', 'input'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'HTML_HELPER_OUTPUT'); continue; }
        emit(match.index, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', owner === 'Html' && method === 'Raw' ? 'RAZOR_RAW_OUTPUT' : 'OPAQUE_HELPER_OUTPUT');
      }
      for (const match of text.matchAll(RAZOR_RAW_TYPE)) {
        if (!inside(comments, match.index)) emit(match.index, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'RAZOR_RAW_CONTENT_TYPE');
      }
      for (const match of text.matchAll(RAZOR_WRITER)) {
        if (!inside(comments, match.index)) emit(match.index, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'RAZOR_WRITER_OUTPUT');
      }
      for (const match of text.matchAll(/@(?:await\s+)?RenderPage(?:Async)?\s*\(/gu)) {
        if (!inside(comments, match.index)) emit(match.index, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'UNRESOLVED_PARTIAL');
      }
    }

    // Formatting elements the parser can clone: not closed by their own end tag
    // inside a phrasing-only, Razor-free subtree of an exactly nested file.
    const cloneSafe = index => {
      if (!nesting || !nesting.ends[index]) return false;
      const element = parsed.elements[index];
      const { start: close } = nesting.ends[index];
      const body = text.slice(element.tagEnd, close);
      if (body.includes('@') || /<![A-Za-z]/u.test(body)) return false;
      for (let other = index + 1; other < parsed.elements.length && parsed.elements[other].offset < close; other++) {
        const child = parsed.elements[other];
        if (child.dynamicTag || !PHRASING_SAFE.has(child.tagLower) || child.attributes.some(item => item.dynamic)) return false;
      }
      return true;
    };

    for (const [index, element] of parsed.elements.entries()) {
      let tag = element.tagLower;
      const parentTag = nesting?.parents[index] == null ? null : parsed.elements[nesting.parents[index]].tagLower;
      const targets = razor ? possibleTagHelpers(scope, element, parentTag, nesting !== null && !parentTag?.includes(':')) : [];
      const customTarget = targets.some(d => !d.builtin);
      const activeBuiltin = name => targets.some(d => d.builtin && d.type === `${BUILT_IN_TAG_HELPERS}.${name}`);
      if (customTarget) emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'CUSTOM_TAG_HELPER_OUTPUT');
      if (razor && scope.prefix && element.tagLower.startsWith(scope.prefix.toLowerCase()) && targets.length) {
        // Prefix removal is a server transform; arbitrary helper renaming/output
        // must not silently lose a candidate because ':' is outside A3 tag grammar.
        emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_PREFIX_OUTPUT');
        continue;
      }
      if (tag === 'text') continue; // Razor pseudo-element: renders its content only.
      if (razor && tag.startsWith('vc:')) { emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'VIEW_COMPONENT_OUTPUT'); continue; }
      if (razor && targets.length) {
        if (TAG_HELPER_WRAPPERS.has(tag) && targets.some(d => d.builtin)) { emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_WRAPPER_OUTPUT'); continue; }
        if (tag === 'partial' && activeBuiltin('PartialTagHelper')) {
          const name = element.attributes.find(item => item.name === 'name');
          if (!name || name.dynamic || !viewNames.has(viewName(name.value))) emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'UNRESOLVED_PARTIAL');
          continue;
        }
        if (activeBuiltin('ComponentTagHelper') || activeBuiltin('PersistComponentStateTagHelper')) { emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'VIEW_COMPONENT_OUTPUT'); continue; }
      }
      const renamed = tag === 'image';
      if (renamed) tag = 'img';
      if (!TAG.test(tag)) continue; // A runtime element with this name is never evaluated by A3.

      const details = new Set();
      let candidateClass = 'LITERAL';
      const attributes = [];
      const seen = new Set();
      // Built-in ASP.NET Core tag helpers with a fixed attribute effect keep exact
      // literal attributes and add a named attribute of unknown value; any other
      // tag helper may produce any attribute set (openAttributes).
      const helpers = targets.length > 0;
      const aspNames = helpers ? element.attributes.map(item => item.name).filter(name => name.startsWith('asp-')) : [];
      const routeOnly = aspNames.every(name => ROUTE_HELPER_ATTRIBUTE.test(name));
      let helperMode = null;
      if (!customTarget && activeBuiltin('AnchorTagHelper') && aspNames.length > 0 && routeOnly && targets.every(d => d.type.endsWith('.AnchorTagHelper'))) helperMode = 'ANCHOR';
      else if (!customTarget && activeBuiltin('FormTagHelper') && aspNames.every(name => ROUTE_HELPER_ATTRIBUTE.test(name) || name === 'asp-antiforgery') && targets.every(d => /\.(?:FormTagHelper|RenderAtEndOfFormTagHelper)$/u.test(d.type))) helperMode = 'FORM';
      else if (!customTarget && activeBuiltin('FormActionTagHelper') && aspNames.length > 0 && routeOnly) helperMode = 'FORM_ACTION';
      else if (!customTarget && activeBuiltin('ImageTagHelper') && aspNames.length === 1 && aspNames[0] === 'asp-append-version') helperMode = 'IMAGE_VERSION';
      else if (!customTarget && activeBuiltin('OptionTagHelper') && aspNames.length === 0) helperMode = 'OPTION';
      else if (helpers) helperMode = 'OPEN';
      if (customTarget) details.add('CUSTOM_TAG_HELPER_TARGET');
      const replaced = { ANCHOR: 'href', FORM_ACTION: 'formaction', IMAGE_VERSION: 'src' }[helperMode] || null;
      for (const attribute of element.attributes) {
        const name = attribute.name;
        if (seen.has(name)) continue; // The tokenizer keeps the first of duplicate names.
        seen.add(name);
        if (helperMode !== null && name.startsWith('asp-')) { details.add('TAG_HELPER_ATTRIBUTE'); continue; } // bound, never rendered
        if (!ATTRIBUTE_NAME.test(name)) { details.add('ATTRIBUTE_NAME_UNMODELED'); attributes.push([name, null, 1]); continue; }
        if (name === replaced) continue;
        if (attribute.dynamic) { details.add('RAZOR_ATTRIBUTE_VALUE'); attributes.push([name, null, 0]); continue; }
        const value = attribute.valueStart === null ? '' : tokenizerValue(attribute.value);
        if (value === null) { details.add('CHARACTER_REFERENCE_UNMODELED'); attributes.push([name, null, 1]); continue; }
        if (razor && value.startsWith('~/')) { details.add('URL_RESOLUTION'); attributes.push([name, null, 1]); continue; }
        attributes.push([name, sha256(`a\0${name}\0${value}`), 1]);
      }
      // HOTFIX-013 (A3-F1): an unquoted Razor value ends at the first space of its
      // RENDERED text (HtmlEncoder keeps spaces and '='), so it can add attributes,
      // or, when empty, take the next attribute as its value. Every attribute set is
      // possible; the element must never make a literal twin look unique.
      if (razor && element.attributes.some(item => item.dynamic && item.quote === null && !(helperMode !== null && item.name.startsWith('asp-')))) {
        details.add('UNQUOTED_RAZOR_ATTRIBUTE_VALUE');
      }
      // HOTFIX-013: the browser's tokenizer reads this start tag differently.
      const divergence = tokenizerDivergence(parseText, element, razor);
      if (divergence) details.add('START_TAG_TOKENIZATION_UNMODELED');
      if (divergence?.extent) emit(element.offset, [ANY], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'START_TAG_EXTENT_UNMODELED');
      if (replaced !== null) attributes.push([replaced, null, 1]);
      if (helperMode === 'FORM') { details.add('TAG_HELPER_ELEMENT'); if (!seen.has('action')) attributes.push(['action', null, 0]); }
      if (helperMode === 'OPTION') { details.add('TAG_HELPER_ELEMENT'); if (!seen.has('selected')) attributes.push(['selected', null, 0]); }
      if (helperMode === 'OPEN') details.add('TAG_HELPER_OUTPUT_UNMODELED');
      // The pinned Anchor/Form profile proves element identity only. Generated
      // href/action values remain null digests; A4/HTTP cannot inherit value proof.
      // This closed identity profile admits literal source attributes only and
      // exactly the generated href/action slot checked by the transport/host.
      // A Razor source attribute must not become a DYNAMIC_ATTRIBUTE candidate:
      // its rendered names differ from A4's source definitions (asp-* vs href).
      // An explicit form action is also outside the admitted unknown-action profile.
      const dynamicBindings=element.attributes.filter(a=>a.dynamic && a.name.startsWith('asp-'));
      const literalId=element.attributes.some(a=>a.name==='id' && !a.dynamic && a.value && tokenizerValue(a.value)!==null);
      const dynamicRouteIdentity=!dynamicBindings.length || helperMode==='ANCHOR' && literalId &&
        dynamicBindings.every(a=>a.quote!==null && /^asp-route-[A-Za-z0-9_-]+$/u.test(a.name));
      const identityHelper = (helperMode === 'ANCHOR' || (helperMode === 'FORM' && !seen.has('action'))) &&
        scope.defaultActivation && dynamicRouteIdentity && !details.has('RAZOR_ATTRIBUTE_VALUE');
      if (identityHelper) details.add('TAG_HELPER_IDENTITY_PRESERVED');
      const transform = details.has('URL_RESOLUTION') || (!identityHelper && (details.has('TAG_HELPER_ATTRIBUTE') || details.has('TAG_HELPER_ELEMENT'))) || helperMode === 'OPEN';
      const reread = details.has('UNQUOTED_RAZOR_ATTRIBUTE_VALUE') || details.has('START_TAG_TOKENIZATION_UNMODELED');
      const repair = renamed || reread || details.has('ATTRIBUTE_NAME_UNMODELED') || details.has('CHARACTER_REFERENCE_UNMODELED') ||
        (FORMATTING.has(tag) && !cloneSafe(index));
      if (renamed) details.add('IMAGE_START_TAG_RENAMED');
      if (FORMATTING.has(tag) && !cloneSafe(index)) details.add('FORMATTING_CLONE_POSSIBLE');
      if (element.dynamicTag) details.add('RAZOR_IN_START_TAG');
      if (transform || element.dynamicTag) candidateClass = 'TRANSFORM';
      else if (repair) candidateClass = 'PARSER_REPAIR';
      else if (details.has('RAZOR_ATTRIBUTE_VALUE')) candidateClass = 'DYNAMIC_ATTRIBUTE';
      else if (identityHelper && attributes.some(([,hash])=>hash===null)) candidateClass = 'IDENTITY_TRANSFORM';
      // Tag helpers may also emit further elements (antiforgery input, options, fallbacks).
      if (razor && helpers) {
        const has = name => element.attributes.some(item => item.name === name);
        const anyHelper = element.attributes.some(item => item.name.startsWith('asp-'));
        if (activeBuiltin('FormTagHelper')) emit(element.offset, ['input'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OUTPUT');
        if (tag === 'select' && anyHelper) emit(element.offset, ['option', 'optgroup'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OUTPUT');
        if (has('asp-validation-summary')) emit(element.offset, ['ul', 'li'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OUTPUT');
        if (tag === 'input' && has('asp-for')) emit(element.offset, ['input'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OUTPUT');
        if ((tag === 'script' || tag === 'link') && anyHelper) emit(element.offset, ['script', 'link', 'meta'], 'UNVERIFIED_TEMPLATE_TRANSFORM', 'TAG_HELPER_OUTPUT');
      }

      const start = at(element.offset);
      const end = at(element.tagEnd);
      const close = nesting?.ends[index];
      const staticLocatorId = sha256(canonicalJson({ schemaVersion: STATIC_LOCATOR_SCHEMA, repoId, file, line: element.line, column: element.column,
        tag: element.tagLower, sourceSha256, ...(snapshotSha256 ? { snapshotSha256 } : {}) }));
      const reason = candidateClass === 'LITERAL' || candidateClass === 'IDENTITY_TRANSFORM' ? null
        : candidateClass === 'DYNAMIC_ATTRIBUTE' ? 'UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4'
          : candidateClass === 'TRANSFORM' ? 'UNVERIFIED_TEMPLATE_TRANSFORM' : 'UNVERIFIED_PARSER_REPAIR';
      candidates.push({
        candidateId: sha256(canonicalJson({ schemaVersion: TEMPLATE_CANDIDATE_SCHEMA, repoId, file, offset: element.offset, sourceSha256,
          ...(snapshotSha256 ? { snapshotSha256 } : {}) })),
        repoId, file, templateKind, sourceSha256, tag, candidateClass, reason, details: [...details].sort(byText),
        start, end, elementEnd: close ? at(close.end) : null,
        // [name, SHA-256 of the exact tokenizer value or null, required at runtime (1) or droppable (0)]
        attributes: attributes.sort((a, b) => byText(a[0], b[0])),
        // A dynamic start tag, an unmodeled tag helper, a name the scanner may have
        // split differently from the tokenizer, an unquoted Razor value or a start tag
        // the tokenizer reads differently (HOTFIX-013) can produce any attribute set.
        openAttributes: element.dynamicTag || helperMode === 'OPEN' || details.has('ATTRIBUTE_NAME_UNMODELED') || reread,
        inLoop: element.inLoop,
        staticLocatorId: staticLocatorIds.has(staticLocatorId) ? staticLocatorId : null
      });
    }
  }
  const byKey = (a, b) => byText(`${a.repoId}\0${a.file}\0${String(a.line).padStart(9, '0')}\0${String(a.column).padStart(9, '0')}\0${a.detail}`,
    `${b.repoId}\0${b.file}\0${String(b.line).padStart(9, '0')}\0${String(b.column).padStart(9, '0')}\0${b.detail}`);
  return {
    repoId,
    templateFiles: templateFiles.sort((a, b) => byText(a.file, b.file)),
    candidates: candidates.sort((a, b) => byText(a.candidateId, b.candidateId)),
    emitters: emitters.sort(byKey),
    guards: guards.sort((a, b) => byText(`${a.file}\0${a.reason}`, `${b.file}\0${b.reason}`)),
    tagHelpersActive
  };
}

// Workspace payload: one index over every repository (a template of any analyzed
// repository is a candidate for any served page; over-approximation only adds
// candidates).
export function mergeTemplateOriginIndexes(indexes) {
  const candidates = indexes.flatMap(item => item.candidates).sort((a, b) => byText(a.candidateId, b.candidateId));
  const emitters = indexes.flatMap(item => item.emitters);
  const guards = indexes.flatMap(item => item.guards);
  const templateFiles = indexes.flatMap(item => item.templateFiles);
  const counts = { templateFiles: templateFiles.length, candidates: candidates.length, emitters: emitters.length, guards: guards.length };
  for (const name of TEMPLATE_CANDIDATE_CLASSES) counts[name] = candidates.filter(item => item.candidateClass === name).length;
  return { schemaVersion: TEMPLATE_ORIGIN_INDEX_SCHEMA, emissionModelVersion: TEMPLATE_EMISSION_MODEL,
    tagHelpersActive: indexes.some(item => item.tagHelpersActive), counts,
    templateFiles, candidates, emitters, guards };
}
