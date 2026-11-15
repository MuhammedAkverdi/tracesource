// BANK V12.6: static interaction locators for server-rendered UI (ASP.NET MVC Razor
// .cshtml, static HTML).
//
// V12.5 on the bank page: runtimeLocators.count = 0. Runtime locators were only ever
// attached to view elements whose click reaches a CONFIRMED JavaScript HTTP call
// (HOTFIX 010). Plain Razor buttons, submit inputs and links - form posts and
// navigation, the ordinary MVC interaction - never produced a locator at all.
//
// This module derives, from the already parsed view source only, one structural
// locator per element TRACE can prove actionable: a native actionable element
// (button, submit/button input, link) or an element with exact static click-binding
// evidence (inline onclick, jQuery direct/delegated by id, DOM listener by id).
// A locator is structure, never text: canonical tag, literal static id / name /
// type, whether a live href must exist, the SHA-256 of a literal onclick value, and
// for elements without id or name a bounded chain of ancestor tags up to the
// nearest ancestor with a literal id. Every non-supported candidate is rejected with
// an exact reason code. A locator is NOT source-chain evidence: matching one proves
// only a structural correspondence between a live element and one analyzed view
// element. Deployed-build authority is a separate fact TRACE does not have here.
import { markupParents, staticAttribute } from '../../frontend-instrumenter/src/server-rendered.js';
import { canonicalJson, sha256 } from './canonical.js';
import { snapshotSourceAnchor } from './local-worktree-snapshot.js';

export const STATIC_LOCATOR_SCHEMA = 'trace.pilot.static-locator/1';
export const STATIC_LOCATOR_SET_SCHEMA = 'trace.pilot.static-locator-set/1';
export const STATIC_LOCATOR_MAX_ANCESTRY = 6;

export const STATIC_LOCATOR_REJECTIONS = Object.freeze([
  'RUNTIME_LOCATOR_ANCESTRY_UNRESOLVED',
  'RUNTIME_LOCATOR_ATTRIBUTE_UNSUPPORTED',
  'RUNTIME_LOCATOR_BINDING_AMBIGUOUS',
  'RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE',
  'RUNTIME_LOCATOR_DYNAMIC_ID_UNSUPPORTED',
  'RUNTIME_LOCATOR_ELEMENT_NOT_ACTIONABLE',
  'RUNTIME_LOCATOR_ID_ALSO_CREATED_BY_SCRIPT',
  'RUNTIME_LOCATOR_NESTED_ACTIONABLE',
  'RUNTIME_LOCATOR_NOT_DISCRIMINATING',
  'RUNTIME_LOCATOR_RENDERED_IN_LOOP',
  'RUNTIME_LOCATOR_SOURCE_AUTHORITY_UNVERIFIED',
  'RUNTIME_LOCATOR_UNSUPPORTED_RAZOR_CONSTRUCT'
]);

export const STATIC_LOCATOR_ACTIONS = Object.freeze(['BUTTON', 'SUBMIT_INPUT', 'BUTTON_INPUT', 'LINK', 'BOUND_ELEMENT']);
export const STATIC_LOCATOR_BINDINGS = Object.freeze(['INLINE_ONCLICK', 'JQUERY_DIRECT', 'JQUERY_DELEGATED', 'DOM_DIRECT']);

const ID = /^[A-Za-z][A-Za-z0-9_:.-]{0,127}$/u;
const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/u;
const TAG = /^[a-z][a-z0-9-]{0,31}$/u;
// Form-field names that describe secrets are never used as a locator, even though
// they are source literals and not customer data.
const SENSITIVE_NAME = /pass|pwd|pin|otp|token|secret|cvv|card|iban|tckn|ssn/iu;
const BUTTON_TYPES = new Set(['submit', 'button', 'reset']);
// Tags that never reach the live DOM (Razor pseudo-elements, tag helpers).
const NON_RENDERED = new Set(['text', 'partial', 'environment', 'cache', 'distributed-cache', 'component', 'section', 'template']);
// ASP.NET MVC anchor tag helper attributes: the rendered <a> carries a generated href.
const ANCHOR_HELPER = /^asp-(?:action|controller|area|page|page-handler|route|route-.+|all-route-data|fragment|host|protocol)$/u;
const BINDING_KIND = new Map([
  ['JQUERY_ON_BY_ID', 'JQUERY_DIRECT'], ['JQUERY_CLICK_BY_ID', 'JQUERY_DIRECT'],
  ['JQUERY_DELEGATED_BY_ID', 'JQUERY_DELEGATED'],
  ['ADD_EVENT_LISTENER_BY_ID', 'DOM_DIRECT'], ['ONCLICK_PROPERTY_BY_ID', 'DOM_DIRECT']
]);

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const hasAttribute = (element, name) => element.attributes.some(item => item.name === name);

// null: attribute absent; { value }: exact literal; { reason }: present but not exact.
function literal(element, name, grammar, dynamicReason) {
  if (!hasAttribute(element, name)) return null;
  const attribute = staticAttribute(element, name);
  if (!attribute) return { reason: dynamicReason };
  if (/[&\s]/u.test(attribute.value) || !grammar.test(attribute.value)) return { reason: 'RUNTIME_LOCATOR_ATTRIBUTE_UNSUPPORTED' };
  return { value: attribute.value };
}

function nativeAction(element) {
  if (element.tagLower === 'button') return 'BUTTON';
  if (element.tagLower === 'a') {
    return hasAttribute(element, 'href') || element.attributes.some(item => ANCHOR_HELPER.test(item.name)) ? 'LINK' : null;
  }
  if (element.tagLower === 'input') {
    const type = staticAttribute(element, 'type')?.value.toLowerCase();
    return type === 'submit' ? 'SUBMIT_INPUT' : type === 'button' ? 'BUTTON_INPUT' : null;
  }
  return null;
}

/**
 * @param views      Map<file, { text, parsed }>
 * @param bindings   { byId: Map<id, [{ kind }]>, uncertainIds: Set<id>, sourceIdCount: id => number,
 *                     createdByScript: id => boolean, inline: Map<siteKey, 'EXACT' | 'UNSUPPORTED'>, siteKey }
 */
export function buildStaticInteractionLocators({ repoId, commitHash, views, sourceFiles, localSnapshot, bindings }) {
  const locators = [];
  const rejected = {};
  const reject = reason => { rejected[reason] = (rejected[reason] || 0) + 1; };
  for (const [file, view] of [...views].sort(([a], [b]) => byText(a, b))) {
    const elements = view.parsed.elements;
    const parents = markupParents(view.text, view.parsed);
    const viewKind = /\.cshtml$/iu.test(file) ? 'RAZOR' : 'HTML';
    for (const [index, element] of elements.entries()) {
      const action = nativeAction(element);
      const idAttribute = literal(element, 'id', ID, 'RUNTIME_LOCATOR_DYNAMIC_ID_UNSUPPORTED');
      const id = idAttribute?.value || null;
      const idBindings = id ? bindings.byId.get(id) || [] : [];
      const hasOnclick = hasAttribute(element, 'onclick');
      const inlineState = hasOnclick ? bindings.inline.get(bindings.siteKey(file, element)) || null : null;
      const ambiguousId = id !== null && bindings.uncertainIds.has(id);
      // Candidates: natively actionable, or carrying any click-binding evidence.
      if (!action && idBindings.length === 0 && !hasOnclick && !ambiguousId) {
        if (element.tagLower === 'a') reject('RUNTIME_LOCATOR_ELEMENT_NOT_ACTIONABLE');
        // An input whose type is not literal may render as a submit button.
        else if (element.tagLower === 'input' && hasAttribute(element, 'type') && !staticAttribute(element, 'type')) reject('RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE');
        continue;
      }
      if (element.dynamicTag) { reject('RUNTIME_LOCATOR_UNSUPPORTED_RAZOR_CONSTRUCT'); continue; }
      if (element.inLoop) { reject('RUNTIME_LOCATOR_RENDERED_IN_LOOP'); continue; }
      if (!TAG.test(element.tagLower) || NON_RENDERED.has(element.tagLower)) { reject('RUNTIME_LOCATOR_UNSUPPORTED_RAZOR_CONSTRUCT'); continue; }
      if (idAttribute?.reason) { reject(idAttribute.reason); continue; }
      const type = literal(element, 'type', /^[A-Za-z]{1,16}$/u, 'RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE');
      if (type?.reason) { reject(type.reason); continue; }
      if (element.tagLower === 'button' && type && !BUTTON_TYPES.has(type.value.toLowerCase())) { reject('RUNTIME_LOCATOR_ATTRIBUTE_UNSUPPORTED'); continue; }
      const name = literal(element, 'name', NAME, 'RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE');
      if (name?.reason) { reject(name.reason); continue; }

      // Click-binding evidence must be exact, or the element is not bound uniquely.
      let binding = null;
      if (hasOnclick) {
        const attribute = staticAttribute(element, 'onclick');
        if (!attribute) { reject('RUNTIME_LOCATOR_DYNAMIC_ATTRIBUTE'); continue; }
        if (inlineState !== 'EXACT') { reject(inlineState === null ? 'RUNTIME_LOCATOR_ATTRIBUTE_UNSUPPORTED' : 'RUNTIME_LOCATOR_BINDING_AMBIGUOUS'); continue; }
        binding = 'INLINE_ONCLICK';
      }
      if (id !== null && (idBindings.length > 0 || ambiguousId)) {
        if (binding || ambiguousId || idBindings.length !== 1 || bindings.sourceIdCount(id) !== 1) { reject('RUNTIME_LOCATOR_BINDING_AMBIGUOUS'); continue; }
        binding = BINDING_KIND.get(idBindings[0].kind) || null;
        if (!binding) { reject('RUNTIME_LOCATOR_BINDING_AMBIGUOUS'); continue; }
      }
      if (id !== null && bindings.createdByScript(id)) { reject('RUNTIME_LOCATOR_ID_ALSO_CREATED_BY_SCRIPT'); continue; }

      // One actionable interpretation only: no actionable source ancestor.
      if (parents) {
        let nested = false;
        for (let parent = parents[index]; parent !== null; parent = parents[parent]) {
          const ancestorId = staticAttribute(elements[parent], 'id')?.value;
          if (nativeAction(elements[parent]) || hasAttribute(elements[parent], 'onclick') ||
              (ancestorId && (bindings.byId.has(ancestorId) || bindings.uncertainIds.has(ancestorId)))) { nested = true; break; }
        }
        if (nested) { reject('RUNTIME_LOCATOR_NESTED_ACTIONABLE'); continue; }
      }

      const attributes = {};
      if (id !== null) attributes.id = id;
      const usableName = name && !SENSITIVE_NAME.test(name.value) ? name.value : null;
      if (usableName) attributes.name = usableName;
      if (type) attributes.type = type.value;
      let onclickSha256 = null;
      if (binding === 'INLINE_ONCLICK') {
        // The HTML parser normalizes CRLF; the live attribute is hashed LF-normalized.
        onclickSha256 = sha256(staticAttribute(element, 'onclick').value.replace(/\r\n?/gu, '\n'));
      }
      let ancestry = null;
      if (id === null && !usableName && onclickSha256 === null) {
        if (!parents) { reject('RUNTIME_LOCATOR_ANCESTRY_UNRESOLVED'); continue; }
        const tags = [];
        let anchor = null;
        let unusable = false;
        for (let parent = parents[index]; parent !== null && tags.length <= STATIC_LOCATOR_MAX_ANCESTRY; parent = parents[parent]) {
          const ancestor = elements[parent];
          if (ancestor.dynamicTag || ancestor.inLoop || !TAG.test(ancestor.tagLower) || NON_RENDERED.has(ancestor.tagLower)) { unusable = true; break; }
          const ancestorId = literal(ancestor, 'id', ID, 'RUNTIME_LOCATOR_DYNAMIC_ID_UNSUPPORTED');
          if (ancestorId?.reason) { unusable = true; break; }
          if (ancestorId) { anchor = { tag: ancestor.tagLower, id: ancestorId.value }; break; }
          tags.push(ancestor.tagLower);
        }
        if (unusable || !anchor || tags.length > STATIC_LOCATOR_MAX_ANCESTRY) { reject('RUNTIME_LOCATOR_NOT_DISCRIMINATING'); continue; }
        ancestry = { anchorId: anchor.id, anchorTag: anchor.tag, tags };
      }

      const sourceSha256 = sha256(sourceFiles.get(file));
      let sourceAnchor = { file, line: element.line, column: element.column, tag: element.tag, sourceSha256, commitHash };
      if (localSnapshot) {
        try { sourceAnchor = snapshotSourceAnchor(localSnapshot, repoId, sourceAnchor); }
        catch { reject('RUNTIME_LOCATOR_SOURCE_AUTHORITY_UNVERIFIED'); continue; }
      }
      const locator = {
        action: action || 'BOUND_ELEMENT',
        ancestry,
        attributes,
        binding,
        href: action === 'LINK',
        onclickSha256,
        tag: element.tagLower
      };
      const locatorId = sha256(canonicalJson({ schemaVersion: STATIC_LOCATOR_SCHEMA, repoId, file, line: element.line, column: element.column,
        tag: element.tagLower, sourceSha256, ...(localSnapshot ? { snapshotSha256: localSnapshot.snapshotSha256 } : {}) }));
      locators.push({ locatorId, repoId, viewKind, mvcTagHelper: element.attributes.some(item => item.name.startsWith('asp-')),
        sourceAnchor, locator });
    }
  }
  locators.sort((a, b) => byText(a.locatorId, b.locatorId));
  return { schemaVersion: STATIC_LOCATOR_SET_SCHEMA, locators, rejected: Object.fromEntries(Object.entries(rejected).sort(([a], [b]) => byText(a, b))) };
}

// Merges per-repository sets (pilot workspace payload).
export function mergeStaticLocatorSets(sets) {
  const locators = sets.flatMap(set => set.locators).sort((a, b) => byText(a.locatorId, b.locatorId));
  const rejected = {};
  for (const set of sets) for (const [reason, count] of Object.entries(set.rejected)) rejected[reason] = (rejected[reason] || 0) + count;
  return { schemaVersion: STATIC_LOCATOR_SET_SCHEMA, locators, rejected: Object.fromEntries(Object.entries(rejected).sort(([a], [b]) => byText(a, b))) };
}
