// Frozen pre-optimization copy of javascript-http-evidence.js (perfidx equivalence
// oracle for tests and benchmarks only; never wired into production). AnalyzeOnce
// scan predicates here are the legacy linear forms.
import { createPilotFrontendProgram, instrumentPilotFile } from '../../frontend-instrumenter/src/pilot-program.js';
import {
  MARKUP_EXTENSIONS, inlineScriptProjection, markupArchitectureCounts, parseServerMarkup, staticAttribute
} from '../../frontend-instrumenter/src/server-rendered.js';
import { canonicalJson, deepFreeze, scanPortableEvidence, sha256 } from './canonical.js';
import { PILOT_ERROR_CODES, fail } from './errors.js';
import { snapshotSourceAnchor } from './local-worktree-snapshot.js';
import { buildStaticInteractionLocators } from './static-interaction-locators.js';

// BANK HOTFIX 010: 1.1.0 = pilot UI model. JSX: exact handler ownership, inline /
// async wrappers, useCallback, cross-file handlers, proven custom-component
// forwarding. Server-rendered UI (Razor / static HTML + wwwroot JavaScript): a view
// element bound by an exact-id click binding or its own inline onclick, jQuery ajax
// and XMLHttpRequest. Whole-program reachability. 1.0.0 attached prop/parameter
// handlers to the enclosing component's own HTTP calls, which the click never makes.
const VERIFIER = Object.freeze({
  verifierId: 'trace.frontend-instrumenter-network-verifier',
  verifierVersion: '1.1.0',
  engine: 'typescript-compiler-api'
});

export const RUNTIME_LOCATOR_SCHEMA = 'trace.pilot.runtime-locator/1';
const REACHABLE_EDGE_TYPES = new Set(['FUNCTION_CALLS_FUNCTION', 'FUNCTION_USES_QUERY_HANDLER']);
const OWNER_EDGE_TYPES = new Set(['FUNCTION_CALLS_FUNCTION', 'FUNCTION_USES_QUERY_HANDLER', 'FUNCTION_CONTAINS_HTTP_CALL']);
const SCRIPT_EXTENSIONS = /\.(?:js|jsx|ts|tsx)$/iu;
const VIRTUAL_SUFFIX = '.trace-inline.js';
// Source-authored attributes the live element must carry verbatim (never text).
const LOCATOR_ATTRIBUTES = ['id', 'type', 'name', 'onclick'];

const byText = (a, b) => a.localeCompare(b, 'en');
const regexEscape = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// URL path (relative to the site root, no leading slash) of a static wwwroot script.
function wwwrootPath(file) {
  if (!/\.js$/iu.test(file)) return null;
  const parts = file.split('/');
  const index = parts.findIndex(part => part.toLowerCase() === 'wwwroot');
  return index < 0 || index === parts.length - 1 ? null : parts.slice(index + 1).join('/');
}

function lineOfOffset(text, offset) {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) if (text[index] === '\n') line += 1;
  return line;
}

function emptyCoverage() {
  return { jsxNativeDomCandidates: 0, customComponentCandidates: 0, clickHandlersDetected: 0, exactHandlerResolutions: 0,
    handlerHttpProven: 0, traceElementsProduced: 0, httpCallsites: { candidates: 0, supported: 0, unsupported: {} },
    dropped: {}, customComponentReasons: {}, domClickBindings: 0, bindingPatterns: {}, serverRenderedCandidates: 0,
    architecture: { razorViews: 0, staticHtml: 0, javascriptFiles: 0, typescriptFiles: 0, jsxFiles: 0, wwwrootScripts: 0, jqueryUsage: false, markup: {} } };
}

function mergeCounts(target, source) {
  for (const [key, value] of Object.entries(source || {})) target[key] = (target[key] || 0) + value;
}

function analyzeOnce({ repoId, commitHash, sourceFiles, localSnapshot }) {
  const coverage = emptyCoverage();
  const drop = (code, count = 1) => { coverage.dropped[code] = (coverage.dropped[code] || 0) + count; };
  const scripts = new Map();
  const views = new Map();
  for (const file of [...sourceFiles.keys()].sort(byText)) {
    if (MARKUP_EXTENSIONS.test(file)) {
      const text = Buffer.from(sourceFiles.get(file)).toString('utf8');
      views.set(file, { text, parsed: parseServerMarkup(text) });
    } else if (SCRIPT_EXTENSIONS.test(file)) {
      scripts.set(file, sourceFiles.get(file));
    }
  }

  // Inline <script> blocks / onclick values join the program at their view offsets.
  const programFiles = new Map(scripts);
  const virtualFiles = new Map();
  for (const [file, view] of views) {
    const projection = inlineScriptProjection(view.text, view.parsed);
    if (!projection) continue;
    const name = `${file}${VIRTUAL_SUFFIX}`;
    programFiles.set(name, Buffer.from(projection.text, 'utf8'));
    virtualFiles.set(name, { file, view, projection });
  }
  const siteKey = (file, element) => `${file}\0${element.offset}`;
  const frontend = createPilotFrontendProgram(programFiles);
  const results = new Map();
  for (const file of [...frontend.texts.keys()].sort(byText)) {
    const virtual = virtualFiles.get(file);
    const options = virtual ? { inlineHandlerSites: virtual.projection.sites.map(site => ({ key: siteKey(virtual.file, site.element), start: site.start, end: site.end })) } : {};
    const result = instrumentPilotFile(frontend, file, options);
    if (result) results.set(file, result);
  }
  const realFile = file => virtualFiles.get(file)?.file || file;

  const adjacency = new Map();
  const ownerEdges = new Map();
  for (const result of results.values()) {
    for (const edge of result.edges) {
      if (edge.evidence?.level !== 'CONFIRMED' || !edge.from?.id || !edge.to?.id) continue;
      if (OWNER_EDGE_TYPES.has(edge.type)) {
        const list = ownerEdges.get(edge.from.id) || [];
        list.push(edge);
        ownerEdges.set(edge.from.id, list);
      }
      if (!REACHABLE_EDGE_TYPES.has(edge.type)) continue;
      const targets = adjacency.get(edge.from.id) || [];
      if (!targets.includes(edge.to.id)) targets.push(edge.to.id);
      adjacency.set(edge.from.id, targets);
    }
  }
  const reachableFrom = ownerId => {
    const reachable = new Set([ownerId]);
    const queue = [ownerId];
    while (queue.length > 0) {
      for (const target of adjacency.get(queue.shift()) || []) {
        if (reachable.has(target)) continue;
        reachable.add(target);
        queue.push(target);
      }
    }
    return reachable;
  };

  // ------------------------------------------------------------------ JSX roots
  const roots = [];
  for (const [file, result] of results) {
    if (virtualFiles.has(file)) continue;
    const emittedTraceIds = new Set(result.mappings.map(mapping => mapping.traceId));
    for (const root of result.roots) {
      // Only an element the build instrumentation actually marks can be clicked.
      if (emittedTraceIds.has(root.traceId)) roots.push({ ...root, file, locator: null });
    }
  }

  // --------------------------------------------------- server-rendered view roots
  const idIndex = new Map();
  const onclickIds = new Set();
  for (const [file, view] of views) {
    for (const element of view.parsed.elements) {
      const id = staticAttribute(element, 'id');
      if (id) idIndex.set(id.value, [...(idIndex.get(id.value) || []), { file, element }]);
      if (id && element.attributes.some(item => item.name === 'onclick')) onclickIds.add(id.value);
    }
  }
  const scriptTexts = [...scripts.values()].map(bytes => Buffer.from(bytes).toString('utf8'))
    .concat([...virtualFiles.values()].map(item => item.projection.text));
  const createdByScript = id => {
    const quoted = `\\\\?["']${regexEscape(id)}\\\\?["']`;
    const pattern = new RegExp(`(?:\\bid\\s*=\\s*${quoted}|\\.id\\s*=\\s*${quoted}|setAttribute\\(\\s*["']id["']\\s*,\\s*${quoted}|\\battr\\(\\s*["']id["']\\s*,\\s*${quoted})`, 'u');
    return scriptTexts.some(text => pattern.test(text));
  };
  const elementReason = element => (element.inLoop ? 'ELEMENT_RENDERED_IN_LOOP' : element.dynamicTag ? 'ELEMENT_ATTRIBUTES_DYNAMIC' : null);
  const locatorOf = (kind, element) => {
    const attributes = {};
    for (const name of LOCATOR_ATTRIBUTES) {
      const attribute = staticAttribute(element, name);
      if (attribute && !/&/u.test(attribute.value)) attributes[name] = attribute.value;
    }
    return { schemaVersion: RUNTIME_LOCATOR_SCHEMA, kind, tag: element.tagLower,
      ...(kind === 'ELEMENT_ID' ? { id: attributes.id } : {}), attributes };
  };

  const bindingsById = new Map();
  const uncertainIds = new Set();
  for (const [file, result] of results) {
    for (const binding of result.domBindings || []) bindingsById.set(binding.id, [...(bindingsById.get(binding.id) || []), { ...binding, file }]);
    for (const id of result.uncertainBindingIds || []) uncertainIds.add(id);
  }
  for (const id of [...bindingsById.keys()].sort(byText)) {
    const bindings = bindingsById.get(id);
    const elements = idIndex.get(id) || [];
    coverage.serverRenderedCandidates += 1;
    let reason = bindings.length > 1 || uncertainIds.has(id) ? 'MULTIPLE_CLICK_BINDINGS' : elements.length === 0 ? 'BINDING_ELEMENT_NOT_IN_SOURCE'
      : elements.length > 1 ? 'ELEMENT_ID_NOT_UNIQUE_IN_SOURCE' : null;
    if (!reason) reason = elementReason(elements[0].element) || (onclickIds.has(id) ? 'MULTIPLE_CLICK_BINDINGS' : null) ||
      (createdByScript(id) ? 'ELEMENT_ID_ALSO_CREATED_BY_SCRIPT' : null);
    if (reason) { drop(reason); continue; }
    const { file, element } = elements[0];
    coverage.exactHandlerResolutions += 1;
    roots.push({ traceId: sha256(`${file}:${element.line}:${element.column}:${element.tag}`), line: element.line, column: element.column,
      tag: element.tag, file, ownerId: bindings[0].ownerId, routeReason: bindings[0].routeReason,
      binding: { file: bindings[0].file, line: bindings[0].line }, locator: locatorOf('ELEMENT_ID', element) });
  }
  for (const [name, virtual] of virtualFiles) {
    const inlineRoots = new Map((results.get(name)?.inlineRoots || []).map(item => [item.key, item]));
    for (const site of virtual.projection.sites) {
      const inline = inlineRoots.get(siteKey(virtual.file, site.element));
      coverage.serverRenderedCandidates += 1;
      if (!inline || inline.reason) continue;
      const element = site.element;
      const id = staticAttribute(element, 'id')?.value;
      let reason = elementReason(element);
      let kind = 'ELEMENT_ID';
      if (!reason && id) {
        reason = (idIndex.get(id) || []).length !== 1 ? 'ELEMENT_ID_NOT_UNIQUE_IN_SOURCE' : bindingsById.has(id) || uncertainIds.has(id) ? 'MULTIPLE_CLICK_BINDINGS'
          : createdByScript(id) ? 'ELEMENT_ID_ALSO_CREATED_BY_SCRIPT' : null;
      } else if (!reason) {
        // No id: the exact tag + onclick attribute value must be unique across all views.
        kind = 'ONCLICK_ATTRIBUTE';
        const value = staticAttribute(element, 'onclick')?.value;
        const same = [...views.values()].flatMap(view => view.parsed.elements)
          .filter(item => item.tagLower === element.tagLower && item.attributes.some(attribute => attribute.name === 'onclick' && attribute.value === value));
        if (same.length !== 1) reason = 'ONCLICK_ELEMENT_NOT_UNIQUE_IN_SOURCE';
      }
      if (reason) { drop(reason); continue; }
      coverage.exactHandlerResolutions += 1;
      roots.push({ traceId: sha256(`${virtual.file}:${element.line}:${element.column}:${element.tag}`), line: element.line, column: element.column,
        tag: element.tag, file: virtual.file, ownerId: inline.ownerId, routeReason: inline.routeReason,
        binding: null, locator: locatorOf(kind, element) });
    }
  }

  // BANK V12.6: structural locators for every provably actionable view element,
  // independent of whether its click reaches a proven HTTP call. Same parsed views,
  // same exact click-binding facts as above; never part of the HTTP evidence.
  const inlineState = new Map();
  for (const [name, virtual] of virtualFiles) {
    const inlineRoots = new Map((results.get(name)?.inlineRoots || []).map(item => [item.key, item]));
    for (const site of virtual.projection.sites) {
      const inline = inlineRoots.get(siteKey(virtual.file, site.element));
      inlineState.set(siteKey(virtual.file, site.element), inline && !inline.reason ? 'EXACT' : 'UNSUPPORTED');
    }
  }
  const staticLocators = buildStaticInteractionLocators({ repoId, commitHash, views, sourceFiles, localSnapshot,
    bindings: { byId: bindingsById, uncertainIds, sourceIdCount: id => (idIndex.get(id) || []).length, createdByScript,
      inline: inlineState, siteKey } });
  coverage.staticLocators = { produced: staticLocators.locators.length, rejected: { ...staticLocators.rejected } };

  // Scripts the live page must be running, byte-for-byte, for a server-rendered root:
  // every file whose code is on the path from the binding to the HTTP call.
  function scriptRequirements(root) {
    const locations = root.binding ? [root.binding] : [];
    for (const ownerId of root.reachable) for (const edge of ownerEdges.get(ownerId) || []) locations.push({ file: edge.evidence.file, line: edge.evidence.line });
    const requirements = new Map();
    for (const location of locations) {
      const virtual = virtualFiles.get(location.file);
      if (virtual) {
        const block = virtual.projection.blocks.find(item => location.line >= lineOfOffset(virtual.view.text, item.start) && location.line <= lineOfOffset(virtual.view.text, item.end));
        // Inside the element's own onclick attribute: proven by the attribute itself.
        if (block) requirements.set(`INLINE:${block.textSha256}`, { kind: 'INLINE_SCRIPT', sha256: block.textSha256 });
        continue;
      }
      const path = wwwrootPath(location.file);
      if (!path) return { reason: 'SCRIPT_NOT_SERVED_FROM_WWWROOT' };
      requirements.set(`SCRIPT:${path}`, { kind: 'SCRIPT', path, sha256: sha256(sourceFiles.get(location.file)) });
    }
    return { scripts: [...requirements.keys()].sort(byText).map(key => requirements.get(key)) };
  }

  // -------------------------------------------------------- elements per owner
  const byOwner = new Map();
  for (const root of roots) {
    root.reachable = reachableFrom(root.ownerId);
    const sourceSha256 = sha256(sourceFiles.get(root.file));
    let sourceAnchor = { file: root.file, line: root.line, column: root.column, tag: root.tag, sourceSha256, commitHash };
    if (localSnapshot) sourceAnchor = snapshotSourceAnchor(localSnapshot, repoId, sourceAnchor);
    const buildIdentity = sha256(canonicalJson({
      repoId, commitHash, file: root.file, sourceSha256, line: root.line, column: root.column, tag: root.tag, traceId: root.traceId,
      ...(localSnapshot ? { snapshotSha256: localSnapshot.snapshotSha256 } : {})
    }));
    root.element = { traceId: root.traceId, repoId, commitHash, buildIdentity, sourceAnchor };
  }

  const evidence = [];
  const httpOwners = new Set();
  const claimsByOwner = new Map();
  for (const [file, result] of results) {
    const contains = new Map(result.edges
      .filter(edge => edge.type === 'FUNCTION_CONTAINS_HTTP_CALL' && edge.evidence?.level === 'CONFIRMED')
      .map(edge => [edge.to?.id, edge]));
    for (const target of result.edges.filter(edge => edge.type === 'HTTP_CALL_TARGETS_ENDPOINT' && edge.evidence?.level === 'CONFIRMED')) {
      const owner = contains.get(target.from?.id);
      const match = /^([A-Z]+) (\/\S*)$/u.exec(target.to?.name || '');
      if (!owner || !match || target.evidence.file !== file) continue;
      // BANK HOTFIX 006: a method/path/identity containing U+FFFD came from bytes that
      // are not valid UTF-8; the decoded text is not provably the source, so no claim.
      if (/�/u.test(`${match[0]} ${owner.from?.id || ''} ${target.from?.id || ''}`)) continue;
      httpOwners.add(owner.from?.id);
      claimsByOwner.set(owner.from?.id, [...(claimsByOwner.get(owner.from?.id) || []), { file, target, owner, match }]);
    }
  }
  // Server-rendered roots additionally need a provable live-script requirement set.
  for (const root of roots) {
    root.reachesHttp = [...root.reachable].some(id => httpOwners.has(id));
    if (!root.reachesHttp || !root.locator) continue;
    const requirements = scriptRequirements(root);
    if (requirements.reason) { root.dropReason = requirements.reason; continue; }
    root.element = { ...root.element, runtimeLocator: { ...root.locator, scripts: requirements.scripts } };
  }
  for (const root of roots) {
    if (!root.reachesHttp || root.dropReason) continue;
    for (const ownerId of root.reachable) byOwner.set(ownerId, [...(byOwner.get(ownerId) || []), root.element]);
  }
  for (const elements of byOwner.values()) elements.sort((a, b) => a.traceId.localeCompare(b.traceId, 'en'));

  for (const [file, result] of results) {
    for (const { target, owner, match } of [...claimsByOwner.values()].flat().filter(item => item.file === file)) {
      const sourceFile = realFile(file);
      const sourceSha256 = sha256(sourceFiles.get(sourceFile));
      const evidenceKey = `js_http:${repoId}:${target.from.id}:${match[1]}:${match[2]}`;
      const claim = {
        evidenceKey,
        kind: 'HTTP_CONSUMER',
        repoId,
        repoCommit: commitHash,
        languageId: /\.jsx?$/iu.test(file) ? 'javascript' : 'typescript',
        httpMethod: match[1],
        path: match[2],
        client: 'trace.frontend-instrumenter',
        callableIdentity: owner.from?.id,
        traceElements: byOwner.get(owner.from?.id) || [],
        sourceAnchor: {
          file: sourceFile,
          line: target.evidence.line,
          column: target.evidence.column,
          sourceSha256,
          commitHash
        }
      };
      const receiptPayload = {
        verifier: VERIFIER,
        repoId,
        commitHash,
        evidenceKey,
        claimSha256: sha256(canonicalJson(claim))
      };
      if (localSnapshot) {
        claim.sourceAnchor = snapshotSourceAnchor(localSnapshot, repoId, claim.sourceAnchor);
        receiptPayload.claimSha256 = sha256(canonicalJson(claim));
      }
      evidence.push({
        ...claim,
        verificationState: 'CONFIRMED',
        verificationReceipt: {
          ...receiptPayload,
          receiptSha256: sha256(canonicalJson(receiptPayload))
        }
      });
    }
    void result;
  }
  evidence.sort((a, b) => a.evidenceKey.localeCompare(b.evidenceKey, 'en'));

  // Name-free coverage: counts and reason codes only.
  for (const result of results.values()) {
    const item = result.uiCoverage;
    for (const key of ['jsxNativeDomCandidates', 'customComponentCandidates', 'clickHandlersDetected', 'exactHandlerResolutions', 'domClickBindings']) coverage[key] += item[key];
    coverage.httpCallsites.candidates += item.httpCallsites.candidates;
    coverage.httpCallsites.supported += item.httpCallsites.supported;
    mergeCounts(coverage.httpCallsites.unsupported, item.httpCallsites.unsupported);
    mergeCounts(coverage.dropped, item.dropped);
    mergeCounts(coverage.customComponentReasons, item.customComponentReasons);
    mergeCounts(coverage.bindingPatterns, item.bindingPatterns);
  }
  const attached = new Set();
  for (const root of roots) {
    if (root.reachesHttp && !root.dropReason) { coverage.handlerHttpProven += 1; attached.add(root.traceId); }
    else drop(root.dropReason || root.routeReason || 'NO_HTTP_PATH');
  }
  coverage.traceElementsProduced = attached.size;
  const architecture = coverage.architecture;
  architecture.razorViews = [...views.keys()].filter(file => /\.cshtml$/iu.test(file)).length;
  architecture.staticHtml = views.size - architecture.razorViews;
  architecture.javascriptFiles = [...scripts.keys()].filter(file => /\.jsx?$/iu.test(file)).length;
  architecture.typescriptFiles = scripts.size - architecture.javascriptFiles;
  architecture.jsxFiles = [...scripts.keys()].filter(file => /\.(?:jsx|tsx)$/iu.test(file)).length;
  architecture.wwwrootScripts = [...scripts.keys()].filter(file => wwwrootPath(file) !== null).length;
  architecture.jqueryUsage = scriptTexts.some(text => /(?:^|[^\w$.])(?:\$|jQuery)\s*\(/mu.test(text));
  for (const view of views.values()) mergeCounts(architecture.markup, markupArchitectureCounts(view.parsed));
  return { evidence, coverage, staticLocators };
}

export function analyzeJavaScriptHttpEvidence(input) {
  const first = analyzeOnce(input);
  const second = analyzeOnce(input);
  if (canonicalJson(first) !== canonicalJson(second)) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Frontend network evidence is not deterministic.');
  }
  scanPortableEvidence(first.evidence);
  scanPortableEvidence(first.staticLocators);
  return deepFreeze({
    verifier: VERIFIER,
    evidence: first.evidence,
    evidenceSha256: sha256(canonicalJson(first.evidence)),
    // BANK V12.6: structural view locators; not HTTP evidence and not in its hash.
    staticLocators: first.staticLocators,
    // Diagnostics only; never part of the evidence or its hash.
    coverage: first.coverage
  });
}

export function verifyJavaScriptHttpEvidence(result, input) {
  const rebuilt = analyzeJavaScriptHttpEvidence(input);
  if (canonicalJson(rebuilt) !== canonicalJson(result)) {
    fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Frontend HTTP evidence reconstruction mismatch.');
  }
  return true;
}

export function verifyTraceIdProvenance({ traceId, buildIdentity, traceElements, repoId, commitHash }) {
  if (!traceId || typeof traceId !== 'string' || !/^[a-f0-9]{64}$/u.test(traceId)) {
    fail(PILOT_ERROR_CODES.NO_AUTHENTICATED_TRACE_ID, 'TRACE_STOPPED: NO_AUTHENTICATED_TRACE_ID - Invalid or missing traceId.');
  }
  if (!Array.isArray(traceElements) || traceElements.length === 0) {
    fail(PILOT_ERROR_CODES.NO_AUTHENTICATED_TRACE_ID, 'TRACE_STOPPED: NO_AUTHENTICATED_TRACE_ID - Real pilot requires build-time TRACE instrumentation (PILOT DISCOVERY REQUIREMENT).');
  }
  const matches = traceElements.filter(el => el.traceId === traceId);
  if (matches.length === 0) {
    fail(PILOT_ERROR_CODES.NO_AUTHENTICATED_TRACE_ID, 'TRACE_STOPPED: NO_AUTHENTICATED_TRACE_ID - Trace ID not found in build instrumentation manifest (PILOT DISCOVERY REQUIREMENT).');
  }
  if (matches.length > 1) {
    fail(PILOT_ERROR_CODES.NO_AUTHENTICATED_TRACE_ID, 'TRACE_STOPPED: NO_AUTHENTICATED_TRACE_ID - Duplicate trace ID detected across elements.');
  }
  const match = matches[0];
  if (match.repoId !== repoId || match.commitHash !== commitHash) {
    fail(PILOT_ERROR_CODES.NO_AUTHENTICATED_TRACE_ID, 'TRACE_STOPPED: NO_AUTHENTICATED_TRACE_ID - Trace ID belongs to different repo or commit.');
  }
  if (buildIdentity && match.buildIdentity !== buildIdentity) {
    fail(PILOT_ERROR_CODES.NO_AUTHENTICATED_TRACE_ID, 'TRACE_STOPPED: NO_AUTHENTICATED_TRACE_ID - Trace ID from different build.');
  }
  return match;
}
