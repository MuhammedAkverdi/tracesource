// V12.7-A6. A narrow, snapshot-bound inventory of direct global fetch calls.
// Runtime values are never used to repair an unsupported static route.
import { createRequire } from 'node:module';
import { createPilotFrontendProgram } from '../../frontend-instrumenter/src/pilot-program.js';
import { canonicalJson, sha256 } from './canonical.js';
import { wwwrootUrlPath } from './dynamic-dom-origin-index.js';

const ts = createRequire(new URL('../../frontend-instrumenter/src/pilot-program.js', import.meta.url))('typescript');
export const NETWORK_CAUSALITY_INDEX_SCHEMA = 'trace.pilot.network-causality-index/1';
export const NETWORK_CAUSALITY_ANALYZER = 'trace.a6.fetch-callsite-analyzer/1';
export const NETWORK_CAUSALITY_GRAMMAR = 'trace.a6.direct-fetch-grammar/1';
const SITE_SCHEMA = 'trace.a6.network-callsite/1';
const LIMITS = Object.freeze({ files: 20000, bytes: 256 * 1024 * 1024, fileBytes: 8 * 1024 * 1024, sites: 100000 });
const LIBRARY = /(?:^|\/)(?:lib|libs|vendor|vendors|node_modules|bower_components|third[-_]?party)(?:\/|$)|(?:^|\/)jquery[^/]*\.js$|\.min\.js$/iu;
// Static routes containing customer-shaped numeric segments, a query or a hash
// are excluded even if they are literals. A6 never exports a runtime URL.
const SAFE_PATH = /^\/(?:[A-Za-z][A-Za-z_-]{0,63})(?:\/[A-Za-z][A-Za-z_-]{0,63})*$/u;
const RESERVED_BINDINGS = new Set(['window', 'top', 'globalThis', '__traceEventRegistryV2']);
const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const position = (source, offset) => { const p = source.getLineAndCharacterOfPosition(offset); return { line: p.line + 1, column: p.character }; };
const literal = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

function flagsOf(file, raw, source) {
  const flags = [];
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) flags.push('FILE_NOT_UTF8');
  if (raw.length > LIMITS.fileBytes) flags.push('FILE_TOO_LARGE');
  if (LIBRARY.test(file)) flags.push('LIBRARY_FILE');
  if (!wwwrootUrlPath(file)) flags.push('FILE_URL_UNMODELED');
  if (source?.parseDiagnostics?.length) flags.push('FILE_SYNTAX_ERROR');
  if (/[\u0085\u2028\u2029]|\r(?!\n)/u.test(text)) flags.push('LINE_TERMINATOR_UNMODELED');
  const visit = node => {
    if (ts.isWithStatement(node)) flags.push('FILE_WITH_STATEMENT');
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') flags.push('FILE_DIRECT_EVAL');
    const names = [];
    const binding = name => {
      if (!name) return;
      if (ts.isIdentifier(name)) names.push(name.text);
      else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
        for (const item of name.elements) if (!ts.isOmittedExpression(item)) binding(item.name);
    };
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) binding(node.name);
    if (ts.isImportClause(node) && node.name) binding(node.name);
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isImportEqualsDeclaration(node)) binding(node.name);
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name)
      names.push(node.name.text);
    if (names.some(name => RESERVED_BINDINGS.has(name))) flags.push('FILE_RESERVED_BINDING');
    ts.forEachChild(node, visit);
  };
  if (source) visit(source);
  return [...new Set(flags)].sort(byText);
}

function classify(call, checker) {
  if (!ts.isIdentifier(call.expression) || call.expression.text !== 'fetch') return null;
  if (call.questionDotToken) return { support: 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED', detail: 'FETCH_OPTIONAL_CALL_UNMODELED' };
  const declarations = checker.getSymbolAtLocation(call.expression)?.declarations || [];
  if (!declarations.length || !declarations.every(item => /lib\.dom(?:\.iterable)?\.d\.ts$/iu.test(item.getSourceFile().fileName)))
    return { support: 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED', detail: 'FETCH_SHADOWED_OR_UNRESOLVED' };
  const args = call.arguments;
  const path = args.length ? literal(args[0]) : null;
  if (path === null || !SAFE_PATH.test(path)) return { support: 'UNVERIFIED_NETWORK_ROUTE_DYNAMIC', detail: 'PATH_NOT_SAFE_STATIC_LITERAL' };
  let method = 'GET';
  if (args.length > 2) return { support: 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED', detail: 'FETCH_ARGUMENTS_UNSUPPORTED' };
  if (args.length === 2) {
    const options = args[1];
    if (!ts.isObjectLiteralExpression(options) || options.properties.length !== 1 || !ts.isPropertyAssignment(options.properties[0]) ||
        !ts.isIdentifier(options.properties[0].name) || options.properties[0].name.text !== 'method')
      return { support: 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED', detail: 'FETCH_OPTIONS_UNMODELED' };
    method = literal(options.properties[0].initializer)?.toUpperCase() || '';
    if (method !== 'GET' && method !== 'POST') return { support: 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED', detail: 'FETCH_METHOD_UNMODELED' };
  }
  return { support: 'SUPPORTED', detail: null, method, path };
}

function shadowsGlobalCondition(source) {
  if (!source) return true; // bounded parser skipped a file; global bindings are unknown
  const reserved = name => {
    if (!name) return false;
    if (ts.isIdentifier(name)) return RESERVED_BINDINGS.has(name.text);
    if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
      return name.elements.some(item => !ts.isOmittedExpression(item) && reserved(item.name));
    return false;
  };
  // A library's function-local `window` parameter does not shadow another
  // script. Its own callsites remain refused by flagsOf, while only global
  // declarations invalidate the other scripts in the snapshot.
  return source.statements.some(statement =>
    (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(item => reserved(item.name))) ||
    ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && reserved(statement.name)));
}

export function buildNetworkCausalityIndex({ repoId, sources, localSnapshot }) {
  const empty = (state, reason) => ({ schemaVersion: NETWORK_CAUSALITY_INDEX_SCHEMA, grammarVersion: NETWORK_CAUSALITY_GRAMMAR,
    analyzerVersion: NETWORK_CAUSALITY_ANALYZER, state, reason, files: [], callsites: [] });
  const eligible = [...sources.keys()].filter(file => /\.js$/iu.test(file)).sort(byText);
  if (eligible.length > LIMITS.files) return empty('LIMIT', 'NETWORK_FILE_LIMIT');
  if (eligible.reduce((sum, file) => sum + sources.get(file).length, 0) > LIMITS.bytes) return empty('LIMIT', 'NETWORK_BYTE_LIMIT');
  const texts = new Map(eligible.filter(file => sources.get(file).length <= LIMITS.fileBytes)
    .map(file => [file, sources.get(file)]));
  const frontend = createPilotFrontendProgram(texts);
  // V8 conditions execute in the script's lexical environment. A binding in
  // another classic script can shadow window/top/globalThis there too. Treat
  // the whole snapshot as unmodeled rather than exposing a host token through
  // a page-owned lookalike registry.
  const reservedBindingInSnapshot = eligible.some(file => shadowsGlobalCondition(frontend.program.getSourceFile(file)));
  const files = [], callsites = [];
  for (const file of eligible) {
    const raw = Buffer.from(sources.get(file));
    const source = frontend.program.getSourceFile(file);
    const flags = flagsOf(file, raw, source);
    if (reservedBindingInSnapshot && !flags.includes('FILE_RESERVED_BINDING')) {
      flags.push('FILE_RESERVED_BINDING');
      flags.sort(byText);
    }
    const fileSha256 = sha256(raw);
    files.push({ repoId, file, fileSha256, servedSha256: sha256(raw), urlPath: wwwrootUrlPath(file), flags });
    if (!source) continue;
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'fetch') {
        const classified = classify(node, frontend.checker);
        const support = flags.length === 0 ? classified.support : 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED';
        const detail = flags.length === 0 ? classified.detail : flags[0];
        const record = { repoId, file, fileSha256, api: 'FETCH', support, detail,
          method: support === 'SUPPORTED' ? classified.method : null, path: support === 'SUPPORTED' ? classified.path : null,
          start: position(source, node.getStart(source)), end: position(source, node.getEnd()),
          breakAt: position(source, node.expression.getStart(source)) };
        callsites.push({ callsiteId: sha256(canonicalJson({ schemaVersion: SITE_SCHEMA, analyzerVersion: NETWORK_CAUSALITY_ANALYZER,
          snapshotSha256: localSnapshot?.snapshotSha256 ?? null, ...record })), ...record });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (callsites.length > LIMITS.sites) return empty('LIMIT', 'NETWORK_CALLSITE_LIMIT');
  }
  return { schemaVersion: NETWORK_CAUSALITY_INDEX_SCHEMA, grammarVersion: NETWORK_CAUSALITY_GRAMMAR,
    analyzerVersion: NETWORK_CAUSALITY_ANALYZER, state: 'COMPLETE', reason: null, files,
    callsites: callsites.sort((a, b) => byText(a.callsiteId, b.callsiteId)) };
}

export function mergeNetworkCausalityIndexes(indexes) {
  const limited = indexes.find(item => item.state !== 'COMPLETE');
  if (limited) return { ...limited, files: [], callsites: [] };
  return { schemaVersion: NETWORK_CAUSALITY_INDEX_SCHEMA, grammarVersion: NETWORK_CAUSALITY_GRAMMAR,
    analyzerVersion: NETWORK_CAUSALITY_ANALYZER, state: 'COMPLETE', reason: null,
    files: indexes.flatMap(item => item.files).sort((a, b) => byText(`${a.repoId}\0${a.file}`, `${b.repoId}\0${b.file}`)),
    callsites: indexes.flatMap(item => item.callsites).sort((a, b) => byText(a.callsiteId, b.callsiteId)) };
}
