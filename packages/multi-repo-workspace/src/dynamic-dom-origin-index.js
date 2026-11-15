// V12.7-A5: JavaScript DOM-operation callsites of the analyzed snapshot.
//
// A5 answers, for the runtime node of one armed interaction, which exact
// JavaScript DOM operation produced or established it and which exact analyzed
// source callsite caused that operation. This module is the source half: every
// call of a DOM creation / derivation / insertion API (and every innerHTML
// assignment) in an eligible snapshot script, with its exact span, the V8 break
// location the TRACE Browser instruments, the static operation semantics, and a
// conservative support class. It never evaluates code and never follows data flow.
//
// Callsite authority is not a name or a stack line: the TRACE Browser installs a
// V8 conditional breakpoint at `breakAt` only in a script whose parsed text hashes
// to `servedSha256`, and the document-start closure binds the very next native
// DOM operation to that breakpoint's secret token. That binding is exact only when
// nothing can run between the breakpoint and the native call, so a SUPPORTED
// callsite is restricted to forms whose receiver and arguments are side-effect
// free reads (string/boolean literals, `document`, and identifiers bound in the
// same file outside the global object), in a file where `window`/`top` cannot be
// shadowed (no such binding, no `with`, no direct `eval`).
//
// Grammar (trace.a5.dynamic-dom-grammar/1), SUPPORTED forms only:
//   CREATE_ELEMENT          document.createElement("tag")
//   CREATE_ELEMENT_NS       document.createElementNS("<html|svg|mathml ns>", "tag")
//   CLONE_NODE              x.cloneNode() | x.cloneNode(true|false)
//   TEMPLATE_CLONE          x.content.cloneNode() | x.content.cloneNode(true|false)
//   IMPORT_NODE             document.importNode(x | x.content[, true|false])
//   ADOPT_NODE              document.adoptNode(x)
//   INNER_HTML              x.innerHTML = "literal" | `literal` | y;   (statement)
//   INSERT_ADJACENT_HTML    x.insertAdjacentHTML("<position>", "literal" | y)
//   APPEND_CHILD            p.appendChild(x)
//   APPEND / PREPEND / BEFORE / AFTER / REPLACE_WITH / REPLACE_CHILDREN
//                           p.op(x[, y ...])            (1..8 identifiers)
//   INSERT_BEFORE           p.insertBefore(x, r | null)
//   REPLACE_CHILD           p.replaceChild(x, r)
//   INSERT_ADJACENT_ELEMENT x.insertAdjacentElement("<position>", y)
// Every other form of those operations (dynamic tag names, computed arguments,
// member receivers, optional chains, aliases, library files) is recorded with an
// explicit UNVERIFIED reason so the host can name it; it never confirms.
//
// Privacy: no source text, string value or identifier value leaves this module
// except receiver identifier names (needed by the breakpoint condition), literal
// tag names / namespaces / positions (structure), spans and hashes.
import { createRequire } from 'node:module';
import { createPilotFrontendProgram } from '../../frontend-instrumenter/src/pilot-program.js';
import { canonicalJson, sha256 } from './canonical.js';

const ts = createRequire(new URL('../../frontend-instrumenter/src/pilot-program.js', import.meta.url))('typescript');

export const DYNAMIC_DOM_ORIGIN_INDEX_SCHEMA = 'trace.pilot.dynamic-dom-origin-index/1';
export const DYNAMIC_DOM_GRAMMAR = 'trace.a5.dynamic-dom-grammar/1';
export const DYNAMIC_DOM_ANALYZER = 'trace.a5.callsite-analyzer/1';
const CALLSITE_SCHEMA = 'trace.a5.callsite/1';

export const SUPPORTED = 'SUPPORTED';
export const REASON = Object.freeze({
  SOURCE_ARGUMENT: 'UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT',
  UNSUPPORTED: 'UNVERIFIED_DYNAMIC_DOM_OPERATION_UNSUPPORTED',
  FRAMEWORK: 'UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER',
  AMBIGUOUS: 'UNVERIFIED_DYNAMIC_DOM_AMBIGUOUS'
});

// Condition kind codes shared with the TRACE Browser (DynamicDom.cs) and the closure.
export const OPERATION_CODES = Object.freeze({
  CREATE_ELEMENT: 1, CREATE_ELEMENT_NS: 2, CLONE_NODE: 3, TEMPLATE_CLONE: 4, IMPORT_NODE: 5, ADOPT_NODE: 6, INNER_HTML: 7,
  INSERT_ADJACENT_HTML: 8, APPEND_CHILD: 9, APPEND: 10, PREPEND: 11, BEFORE: 12, AFTER: 13, INSERT_BEFORE: 14, REPLACE_CHILD: 15,
  REPLACE_WITH: 16, REPLACE_CHILDREN: 17, INSERT_ADJACENT_ELEMENT: 18
});
// DOM-producing operations that A5 never confirms; recorded so the host names them.
const UNSUPPORTED_OPERATIONS = Object.freeze({ outerHTML: 'OUTER_HTML', write: 'DOCUMENT_WRITE', writeln: 'DOCUMENT_WRITE',
  createContextualFragment: 'CREATE_CONTEXTUAL_FRAGMENT', parseFromString: 'PARSE_FROM_STRING', setHTMLUnsafe: 'SET_HTML_UNSAFE',
  insertNode: 'RANGE_INSERT_NODE', surroundContents: 'RANGE_SURROUND_CONTENTS', moveBefore: 'MOVE_BEFORE' });
const METHOD_OPERATIONS = Object.freeze({ createElement: 'CREATE_ELEMENT', createElementNS: 'CREATE_ELEMENT_NS', cloneNode: 'CLONE_NODE',
  importNode: 'IMPORT_NODE', adoptNode: 'ADOPT_NODE', insertAdjacentHTML: 'INSERT_ADJACENT_HTML', appendChild: 'APPEND_CHILD', append: 'APPEND',
  prepend: 'PREPEND', before: 'BEFORE', after: 'AFTER', insertBefore: 'INSERT_BEFORE', replaceChild: 'REPLACE_CHILD', replaceWith: 'REPLACE_WITH',
  replaceChildren: 'REPLACE_CHILDREN', insertAdjacentElement: 'INSERT_ADJACENT_ELEMENT' });
const MULTI_NODE = new Set(['APPEND', 'PREPEND', 'BEFORE', 'AFTER', 'REPLACE_WITH', 'REPLACE_CHILDREN']);
const NAMESPACES = Object.freeze({ 'http://www.w3.org/1999/xhtml': 'HTML', 'http://www.w3.org/2000/svg': 'SVG', 'http://www.w3.org/1998/Math/MathML': 'MATHML' });
const HTML_POSITIONS = new Set(['beforebegin', 'afterbegin', 'beforeend', 'afterend']);
const TAG = /^[a-zA-Z][a-zA-Z0-9-]{0,31}$/u;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/u;
// Names the breakpoint condition relies on; a binding of one in the file could shadow it.
const RESERVED_BINDINGS = new Set(['window', 'top', '__traceEventRegistryV2']);
const RESERVED_WORDS = new Set(['arguments', 'eval', 'undefined', 'this', 'super', 'null', 'true', 'false', 'new', 'typeof', 'void', 'delete', 'in',
  'instanceof', 'let', 'yield', 'await', 'async', 'static', 'get', 'set']);
// Third-party / bundled code: an operation seen only inside it is framework rendering.
const LIBRARY_PATH = /(?:^|\/)(?:lib|libs|vendor|vendors|node_modules|bower_components|third[-_]?party)(?:\/|$)|(?:^|\/)jquery[^/]*\.js$|\.min\.js$/iu;
const ELIGIBLE = /\.js$/iu;

export const DYNAMIC_DOM_LIMITS = Object.freeze({ files: 20000, fileBytes: 8 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, callsites: 100000, arguments: 8 });

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// URL path (relative to the site root) of a static wwwroot script, or null. It only
// narrows which served scripts a breakpoint may resolve in; the content hash decides.
const URL_PATH = /^[A-Za-z0-9._~!$&()*+,;=:@%-]+(?:\/[A-Za-z0-9._~!$&()*+,;=:@%-]+)*$/u;
export function wwwrootUrlPath(file) {
  const parts = file.split('/');
  const index = parts.findIndex(part => part.toLowerCase() === 'wwwroot');
  const path = index < 0 || index === parts.length - 1 ? null : parts.slice(index + 1).join('/');
  return path !== null && URL_PATH.test(path) ? path : null;
}

function stripBom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
}

// File-level facts: the text V8 parses (UTF-8 without BOM) and every reason that
// makes the whole file unmodeled for callsite binding.
function fileFacts(file, raw) {
  const flags = [];
  const bytes = stripBom(Buffer.from(raw));
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) flags.push('FILE_NOT_UTF8');
  if (bytes.length > DYNAMIC_DOM_LIMITS.fileBytes) flags.push('FILE_TOO_LARGE');
  // TypeScript and V8 agree on LF and CRLF lines; other terminators are not modeled.
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0x2028 || code === 0x2029 || code === 0x85 || (code === 13 && text.charCodeAt(index + 1) !== 10)) { flags.push('LINE_TERMINATOR_UNMODELED'); break; }
  }
  if (LIBRARY_PATH.test(file)) flags.push('LIBRARY_FILE');
  return { text, servedSha256: sha256(bytes), flags };
}

function declarationNames(name, out) {
  if (!name) return;
  if (ts.isIdentifier(name)) out.push(name.text);
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) for (const element of name.elements) if (!ts.isOmittedExpression(element)) declarationNames(element.name, out);
}

// Scope hazards for the breakpoint condition and for side-effect-free reads.
function scopeFlags(sourceFile) {
  const flags = new Set();
  const visit = node => {
    if (ts.isWithStatement(node)) flags.add('FILE_WITH_STATEMENT');
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') flags.add('FILE_DIRECT_EVAL');
    const names = [];
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) declarationNames(node.name, names);
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name) names.push(node.name.text);
    if (ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node)) if (node.name) names.push(node.name.text);
    if (names.some(name => RESERVED_BINDINGS.has(name))) flags.add('FILE_RESERVED_BINDING');
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (sourceFile.parseDiagnostics?.length) flags.add('FILE_SYNTAX_ERROR');
  return [...flags].sort(byText);
}

function stringLiteral(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

function booleanLiteral(node) {
  if (!node) return null;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

function isTopLevel(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return false;
    if (ts.isSourceFile(current)) return true;
  }
  return true;
}

function enclosingDeclaration(node) {
  let current = node;
  while (current && ts.isBindingElement(current)) current = current.parent.parent;
  return current;
}

export function createDynamicDomAnalysis(sources) {
  const frontend = createPilotFrontendProgram(sources);
  const checker = frontend.checker;
  const snapshotFile = file => frontend.texts.has(file);

  // True when reading this identifier cannot run code: it is bound in the same file,
  // by a declaration that never lives on the global object (block/function scoped,
  // parameter, function or class declaration). A global `var` (or an undeclared
  // global) could be an accessor another script installed.
  const localBinding = (identifier, file) => {
    if (!ts.isIdentifier(identifier) || !IDENTIFIER.test(identifier.text) || RESERVED_WORDS.has(identifier.text)) return false;
    const symbol = checker.getSymbolAtLocation(identifier);
    // In a JS file TypeScript also records expando member assignments (`x.id = ...`)
    // as declarations of `x`; they add members, not bindings, and are ignored here.
    const declarations = (symbol?.declarations || []).filter(item => !(ts.isIdentifier(item) || ts.isPropertyAccessExpression(item) ||
      ts.isElementAccessExpression(item) || ts.isBinaryExpression(item)));
    if (declarations.length === 0) return false;
    return declarations.every(raw => {
      if (raw.getSourceFile().fileName !== file) return false;
      const declaration = enclosingDeclaration(raw);
      if (ts.isParameter(declaration) || ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)) return true;
      if (!ts.isVariableDeclaration(declaration)) return false;
      const list = declaration.parent;
      const blockScoped = ts.isVariableDeclarationList(list) && (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
      if (ts.isCatchClause(list)) return true;
      return blockScoped || !isTopLevel(declaration);
    });
  };
  // The global `document` (Window's [LegacyUnforgeable] accessor), not a local shadow.
  const globalDocument = node => {
    if (!ts.isIdentifier(node) || node.text !== 'document') return false;
    const declarations = checker.getSymbolAtLocation(node)?.declarations || [];
    return declarations.length > 0 && declarations.every(item => !snapshotFile(item.getSourceFile().fileName));
  };
  return { frontend, localBinding, globalDocument };
}

function position(sourceFile, offset) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);
  return { line: line + 1, column: character };
}

// Classification of one call `receiver.method(args)`. Returns { support, detail, receiver, target, form }.
function classifyCall(analysis, file, operation, call, access) {
  const { localBinding, globalDocument } = analysis;
  const args = call.arguments;
  const result = (support, detail, extra = {}) => ({ support, detail, receiver: null, target: null, form: 'CALL', ...extra });
  if (access.questionDotToken || call.questionDotToken) return result(REASON.UNSUPPORTED, 'OPTIONAL_CHAIN');
  if (args.some(item => ts.isSpreadElement(item))) return result(REASON.UNSUPPORTED, 'SPREAD_ARGUMENT');
  const receiver = access.expression;
  const pure = node => localBinding(node, file);
  const documentCall = globalDocument(receiver);
  switch (operation) {
    case 'CREATE_ELEMENT': {
      if (!documentCall) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_GLOBAL_DOCUMENT');
      if (args.length !== 1) return result(REASON.UNSUPPORTED, 'CREATE_ELEMENT_ARITY');
      const tag = stringLiteral(args[0]);
      if (tag === null) return result(REASON.SOURCE_ARGUMENT, 'DYNAMIC_TAG_NAME');
      if (!TAG.test(tag)) return result(REASON.SOURCE_ARGUMENT, 'TAG_NAME_UNMODELED');
      return result(SUPPORTED, null, { form: 'DOCUMENT_CALL', target: { tag: tag.toLowerCase() } });
    }
    case 'CREATE_ELEMENT_NS': {
      if (!documentCall) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_GLOBAL_DOCUMENT');
      if (args.length !== 2) return result(REASON.UNSUPPORTED, 'CREATE_ELEMENT_ARITY');
      const namespace = stringLiteral(args[0]);
      const tag = stringLiteral(args[1]);
      if (namespace === null || tag === null) return result(REASON.SOURCE_ARGUMENT, 'DYNAMIC_TAG_NAME');
      if (!Object.hasOwn(NAMESPACES, namespace) || !TAG.test(tag)) return result(REASON.SOURCE_ARGUMENT, 'TAG_NAME_UNMODELED');
      return result(SUPPORTED, null, { form: 'DOCUMENT_CALL', target: { namespace: NAMESPACES[namespace], tag } });
    }
    case 'CLONE_NODE': {
      if (args.length > 1 || (args.length === 1 && booleanLiteral(args[0]) === null)) return result(REASON.SOURCE_ARGUMENT, 'CLONE_DEPTH_NOT_LITERAL');
      const deep = args.length === 1 && booleanLiteral(args[0]) === true;
      // x.content.cloneNode(...): a template's content, read through the native getter.
      if (ts.isPropertyAccessExpression(receiver) && !receiver.questionDotToken && receiver.name.text === 'content' && pure(receiver.expression)) {
        return result(SUPPORTED, null, { form: 'TEMPLATE_CONTENT_CALL', receiver: receiver.expression.text, target: { deep } });
      }
      if (!pure(receiver)) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_LOCAL_BINDING');
      return result(SUPPORTED, null, { form: 'IDENT_CALL', receiver: receiver.text, target: { deep } });
    }
    case 'IMPORT_NODE': {
      if (!documentCall) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_GLOBAL_DOCUMENT');
      if (args.length < 1 || args.length > 2 || (args.length === 2 && booleanLiteral(args[1]) === null)) return result(REASON.SOURCE_ARGUMENT, 'IMPORT_ARGUMENTS');
      const deep = args.length === 2 && booleanLiteral(args[1]) === true;
      const source = args[0];
      if (ts.isPropertyAccessExpression(source) && !source.questionDotToken && source.name.text === 'content' && pure(source.expression)) {
        return result(SUPPORTED, null, { form: 'DOCUMENT_CALL_TEMPLATE_CONTENT', target: { deep, source: source.expression.text } });
      }
      if (!pure(source)) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      return result(SUPPORTED, null, { form: 'DOCUMENT_CALL', target: { deep, source: source.text } });
    }
    case 'ADOPT_NODE': {
      if (!documentCall) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_GLOBAL_DOCUMENT');
      if (args.length !== 1 || !pure(args[0])) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      return result(SUPPORTED, null, { form: 'DOCUMENT_CALL', target: { source: args[0].text } });
    }
    case 'INSERT_ADJACENT_HTML': {
      if (!pure(receiver)) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_LOCAL_BINDING');
      if (args.length !== 2) return result(REASON.UNSUPPORTED, 'ARITY');
      const where = stringLiteral(args[0]);
      if (where === null || !HTML_POSITIONS.has(where)) return result(REASON.SOURCE_ARGUMENT, 'POSITION_NOT_LITERAL');
      const html = stringLiteral(args[1]) !== null ? 'LITERAL' : pure(args[1]) ? 'IDENTIFIER' : null;
      if (html === null) return result(REASON.SOURCE_ARGUMENT, 'HTML_ARGUMENT_SIDE_EFFECT');
      return result(SUPPORTED, null, { form: 'IDENT_CALL', receiver: receiver.text, target: { position: where, html } });
    }
    case 'INSERT_ADJACENT_ELEMENT': {
      if (!pure(receiver)) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_LOCAL_BINDING');
      if (args.length !== 2) return result(REASON.UNSUPPORTED, 'ARITY');
      const where = stringLiteral(args[0]);
      if (where === null || !HTML_POSITIONS.has(where)) return result(REASON.SOURCE_ARGUMENT, 'POSITION_NOT_LITERAL');
      if (!pure(args[1])) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      return result(SUPPORTED, null, { form: 'IDENT_CALL', receiver: receiver.text, target: { position: where } });
    }
    default: {
      // Insertion / movement operations.
      const receiverName = documentCall ? 'document' : pure(receiver) ? receiver.text : null;
      if (receiverName === null) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_LOCAL_BINDING');
      if (MULTI_NODE.has(operation)) {
        if (args.length < 1 || args.length > DYNAMIC_DOM_LIMITS.arguments) return result(REASON.UNSUPPORTED, 'ARITY');
        if (!args.every(pure)) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      } else if (operation === 'APPEND_CHILD') {
        if (args.length !== 1) return result(REASON.UNSUPPORTED, 'ARITY');
        if (!pure(args[0])) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      } else if (operation === 'INSERT_BEFORE') {
        if (args.length !== 2) return result(REASON.UNSUPPORTED, 'ARITY');
        if (!pure(args[0]) || !(pure(args[1]) || args[1].kind === ts.SyntaxKind.NullKeyword)) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      } else if (operation === 'REPLACE_CHILD') {
        if (args.length !== 2) return result(REASON.UNSUPPORTED, 'ARITY');
        if (!pure(args[0]) || !pure(args[1])) return result(REASON.SOURCE_ARGUMENT, 'ARGUMENT_NOT_LOCAL_BINDING');
      } else {
        return result(REASON.UNSUPPORTED, 'OPERATION_UNMODELED');
      }
      return result(SUPPORTED, null, { form: documentCall ? 'DOCUMENT_CALL' : 'IDENT_CALL', receiver: receiverName === 'document' ? null : receiverName,
        target: { arguments: args.length } });
    }
  }
}

// `x.innerHTML = <literal | identifier>;` as a whole expression statement.
function classifyInnerHtml(analysis, file, assignment) {
  const statement = assignment.parent;
  const target = assignment.left;
  const result = (support, detail, extra = {}) => ({ support, detail, receiver: null, target: null, form: 'ASSIGNMENT', ...extra });
  if (!ts.isExpressionStatement(statement) || statement.expression !== assignment) return result(REASON.UNSUPPORTED, 'ASSIGNMENT_CONTEXT');
  if (target.questionDotToken || !analysis.localBinding(target.expression, file)) return result(REASON.UNSUPPORTED, 'RECEIVER_NOT_LOCAL_BINDING');
  const html = stringLiteral(assignment.right) !== null ? 'LITERAL' : analysis.localBinding(assignment.right, file) ? 'IDENTIFIER' : null;
  if (html === null) return result(REASON.SOURCE_ARGUMENT, 'HTML_ARGUMENT_SIDE_EFFECT');
  return result(SUPPORTED, null, { form: 'STATEMENT', receiver: target.expression.text, target: { html } });
}

function analyzeFile(analysis, repoId, file, facts, snapshotSha256, fileSha256) {
  const sourceFile = analysis.frontend.program.getSourceFile(file);
  const flags = new Set(facts.flags);
  if (!sourceFile) flags.add('FILE_NOT_PARSED');
  else for (const flag of scopeFlags(sourceFile)) flags.add(flag);
  const callsites = [];
  if (!sourceFile || flags.has('FILE_TOO_LARGE')) return { flags: [...flags].sort(byText), callsites };
  // Every operation inside a library is framework rendering; any other file-level
  // hazard makes an otherwise supported callsite unmodeled (never SUPPORTED).
  const library = flags.has('LIBRARY_FILE');
  const hazard = [...flags].sort(byText).find(flag => flag !== 'LIBRARY_FILE') ?? null;
  const add = (operation, node, classified, breakNode) => {
    const [support, detail] = library ? [REASON.FRAMEWORK, 'LIBRARY_FILE']
      : hazard !== null && classified.support === SUPPORTED ? [REASON.UNSUPPORTED, hazard] : [classified.support, classified.detail];
    const start = position(sourceFile, node.getStart(sourceFile));
    const end = position(sourceFile, node.getEnd());
    const breakAt = breakNode ? position(sourceFile, breakNode.getStart(sourceFile)) : null;
    const record = { repoId, file, fileSha256, operation, form: classified.form, support, detail: detail ?? null,
      receiver: support === SUPPORTED ? classified.receiver : null, target: support === SUPPORTED ? classified.target : null, start, end, breakAt,
      conditionKind: breakAt === null ? null : support === SUPPORTED ? OPERATION_CODES[operation] : 0 };
    callsites.push({ callsiteId: sha256(canonicalJson({ schemaVersion: CALLSITE_SCHEMA, analyzerVersion: DYNAMIC_DOM_ANALYZER, snapshotSha256, ...record })), ...record });
  };
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text;
        if (Object.hasOwn(METHOD_OPERATIONS, name)) {
          const operation = name === 'cloneNode' && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === 'content'
            ? 'TEMPLATE_CLONE' : METHOD_OPERATIONS[name];
          // V8's call break location of `a.b(...)` is the property name, after the arguments.
          add(operation, node, classifyCall(analysis, file, METHOD_OPERATIONS[name], node, callee), callee.questionDotToken || node.questionDotToken ? null : callee.name);
        } else if (Object.hasOwn(UNSUPPORTED_OPERATIONS, name) && (!['write', 'writeln'].includes(name) || analysis.globalDocument(callee.expression))) {
          add(UNSUPPORTED_OPERATIONS[name], node, { support: REASON.UNSUPPORTED, detail: 'OPERATION_UNMODELED', form: 'CALL' },
            callee.questionDotToken || node.questionDotToken ? null : callee.name);
        }
      } else if (ts.isElementAccessExpression(callee)) {
        const name = stringLiteral(callee.argumentExpression);
        if (name !== null && (Object.hasOwn(METHOD_OPERATIONS, name) || Object.hasOwn(UNSUPPORTED_OPERATIONS, name))) {
          add(METHOD_OPERATIONS[name] || UNSUPPORTED_OPERATIONS[name], node, { support: REASON.UNSUPPORTED, detail: 'COMPUTED_MEMBER', form: 'CALL' }, null);
        }
      }
    } else if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) &&
        ['innerHTML', 'outerHTML'].includes(node.left.name.text) && ts.isAssignmentOperator(node.operatorToken.kind)) {
      if (node.left.name.text === 'outerHTML') {
        add('OUTER_HTML', node, { support: REASON.UNSUPPORTED, detail: 'OPERATION_UNMODELED', form: 'ASSIGNMENT' },
          ts.isExpressionStatement(node.parent) ? node.parent : null);
      } else if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
        add('INNER_HTML', node, { support: REASON.SOURCE_ARGUMENT, detail: 'COMPOUND_ASSIGNMENT', form: 'ASSIGNMENT' }, null);
      } else {
        const classified = classifyInnerHtml(analysis, file, node);
        // An assignment has no call break location: the statement position precedes the store.
        add('INNER_HTML', node, classified, ts.isExpressionStatement(node.parent) && node.parent.expression === node ? node.parent : null);
      }
    } else if (ts.isPropertyAccessExpression(node) && Object.hasOwn(METHOD_OPERATIONS, node.name.text) &&
        !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'cloneNode')) {
      // A reference that is not called here (alias, bind, call/apply): the native
      // operation it reaches later has no callsite of its own.
      const operation = METHOD_OPERATIONS[node.name.text];
      if (operation === 'CREATE_ELEMENT' || operation === 'CREATE_ELEMENT_NS' || analysis.globalDocument(node.expression)) {
        add(operation, node, { support: REASON.UNSUPPORTED, detail: 'OPERATION_ALIAS', form: 'REFERENCE' }, null);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { flags: [...flags].sort(byText), callsites };
}

/**
 * Builds the dynamic DOM callsite index of one repository from the snapshot bytes.
 * `sources` maps repo-relative paths to bytes (the whole snapshot; only `.js`
 * files are eligible: classic and module scripts served as they are).
 */
export function buildDynamicDomOriginIndex({ repoId, sources, localSnapshot }) {
  const snapshotSha256 = localSnapshot ? localSnapshot.snapshotSha256 : null;
  const eligible = [...sources.keys()].filter(file => ELIGIBLE.test(file)).sort(byText);
  const empty = (state, reason) => ({ schemaVersion: DYNAMIC_DOM_ORIGIN_INDEX_SCHEMA, grammarVersion: DYNAMIC_DOM_GRAMMAR,
    analyzerVersion: DYNAMIC_DOM_ANALYZER, state, reason, files: [], callsites: [] });
  if (eligible.length > DYNAMIC_DOM_LIMITS.files) return empty('LIMIT', 'DYNAMIC_DOM_FILE_LIMIT');
  const totalBytes = eligible.reduce((total, file) => total + sources.get(file).length, 0);
  if (totalBytes > DYNAMIC_DOM_LIMITS.totalBytes) return empty('LIMIT', 'DYNAMIC_DOM_BYTE_LIMIT');
  const facts = new Map(eligible.map(file => [file, fileFacts(file, sources.get(file))]));
  // The TypeScript program sees exactly the text V8 parses (UTF-8, no BOM).
  const parseable = new Map([...facts].filter(([, item]) => !item.flags.includes('FILE_TOO_LARGE')).map(([file, item]) => [file, Buffer.from(item.text, 'utf8')]));
  const analysis = createDynamicDomAnalysis(parseable);
  const files = [];
  const callsites = [];
  for (const file of eligible) {
    const fileSha256 = sha256(sources.get(file));
    const item = facts.get(file);
    const analyzed = analyzeFile(analysis, repoId, file, item, snapshotSha256, fileSha256);
    files.push({ repoId, file, fileSha256, servedSha256: item.servedSha256, urlPath: wwwrootUrlPath(file), flags: analyzed.flags });
    callsites.push(...analyzed.callsites);
    if (callsites.length > DYNAMIC_DOM_LIMITS.callsites) return empty('LIMIT', 'DYNAMIC_DOM_CALLSITE_LIMIT');
  }
  return { schemaVersion: DYNAMIC_DOM_ORIGIN_INDEX_SCHEMA, grammarVersion: DYNAMIC_DOM_GRAMMAR, analyzerVersion: DYNAMIC_DOM_ANALYZER,
    state: 'COMPLETE', reason: null, files, callsites: callsites.sort((a, b) => byText(a.callsiteId, b.callsiteId)) };
}

// One index for the whole workspace. Any repository at a limit makes the whole set a limit.
export function mergeDynamicDomOriginIndexes(indexes) {
  const limited = indexes.find(item => item.state !== 'COMPLETE');
  if (limited) return { ...limited, files: [], callsites: [] };
  return { schemaVersion: DYNAMIC_DOM_ORIGIN_INDEX_SCHEMA, grammarVersion: DYNAMIC_DOM_GRAMMAR, analyzerVersion: DYNAMIC_DOM_ANALYZER,
    state: 'COMPLETE', reason: null,
    files: indexes.flatMap(item => item.files).sort((a, b) => byText(`${a.repoId}\0${a.file}`, `${b.repoId}\0${b.file}`)),
    callsites: indexes.flatMap(item => item.callsites).sort((a, b) => byText(a.callsiteId, b.callsiteId)) };
}
