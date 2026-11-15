import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');

export function generateTraceId(relativeFilePath, line, column, tag) {
  const input = `${relativeFilePath}:${line}:${column}:${tag}`;
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computeFileSha256(absolutePath) {
  const content = readFileSync(absolutePath);
  return createHash('sha256').update(content).digest('hex');
}

export function normalizeRelativePath(absoluteFilePath, projectRoot) {
  return relative(projectRoot, absoluteFilePath).split('\\').join('/');
}

export function isDomElement(tagName) {
  if (!tagName || tagName.length === 0) return false;
  const firstChar = tagName.charCodeAt(0);
  return firstChar >= 97 && firstChar <= 122;
}

function generateEdgeId(type, file, line, column) {
  const input = `${type}:${file}:${line}:${column}`;
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

// BANK HOTFIX 010: `options.pilotUiCoverage` enables the real-bank pilot UI model
// (see pilot-ui-coverage.md in docs). With the option absent the historical
// TRACE-0xx instrumentation below is unchanged, byte for byte.
export function instrumentSource(source, relativeFilePath, typeChecker, sourceFile, projectRoot, program, options = {}) {
  const pilot = options?.pilotUiCoverage === true;
  const mappings = [];
  const edges = [];
  const lines = source.split('\n');
  const resultLines = [...lines];

  // If no typeChecker or sourceFile is provided (like in old tests), we do a basic AST parse without type checking.
  const ast = sourceFile || ts.createSourceFile(relativeFilePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  function getLineCol(node) {
    const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    return { line: pos.line + 1, column: pos.character }; // 1-based line, 0-based col
  }

  function resolveSymbolDeclaration(symbol) {
    if (!symbol) return null;
    if (symbol.flags & ts.SymbolFlags.Alias && typeChecker) {
      symbol = typeChecker.getAliasedSymbol(symbol);
    }
    const declarations = symbol.getDeclarations();
    if (declarations && declarations.length === 1) {
      return declarations[0];
    }
    return null;
  }

  function resolveNodeLocation(node) {
    const sf = node.getSourceFile();
    const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const relPath = normalizeRelativePath(sf.fileName, projectRoot || '');
    return { file: relPath, line: pos.line + 1, column: pos.character };
  }

  const allowedAxiosMethods = new Set(['get', 'post', 'put', 'delete', 'patch', 'options', 'head']);
  const callableDeclarations = [];
  const routeCache = new Map();
  const assignmentCache = new Map();
  const axiosAliasCache = new Map();
  let unsafeAxiosRootCache;

  function canonicalSymbolAt(node) {
    if (!typeChecker || !node) return null;
    let symbol = typeChecker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = typeChecker.getAliasedSymbol(symbol);
    }
    return symbol || null;
  }

  function importBinding(identifier) {
    if (!typeChecker || !ts.isIdentifier(identifier)) return null;
    const symbol = typeChecker.getSymbolAtLocation(identifier);
    for (const symbolDeclaration of symbol?.getDeclarations() || []) {
      const declaration = ts.isIdentifier(symbolDeclaration) ? symbolDeclaration.parent : symbolDeclaration;
      let current = declaration;
      while (current && !ts.isImportDeclaration(current)) current = current.parent;
      if (!current || !ts.isStringLiteral(current.moduleSpecifier)) continue;

      let importedName = null;
      if (ts.isImportSpecifier(declaration)) {
        importedName = (declaration.propertyName || declaration.name).text;
      } else if (ts.isImportClause(declaration) && declaration.name) {
        importedName = 'default';
      } else if (ts.isNamespaceImport(declaration)) {
        importedName = '*';
      }
      if (importedName) return { moduleName: current.moduleSpecifier.text, importedName };
    }
    return null;
  }

  function isAxiosImport(identifier) {
    const binding = importBinding(identifier);
    return binding?.moduleName === 'axios' && (binding.importedName === 'default' || binding.importedName === '*');
  }

  function queryImportKind(identifier) {
    const binding = importBinding(identifier);
    if (!binding || !['@tanstack/react-query', 'react-query'].includes(binding.moduleName)) return null;
    if (binding.importedName === 'useQuery' || binding.importedName === 'useMutation') return binding.importedName;
    return null;
  }

  function propertyName(property) {
    if (!property?.name) return null;
    if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) return property.name.text;
    return null;
  }

  function exactProperty(objectLiteral, name) {
    const matches = objectLiteral.properties.filter(property => propertyName(property) === name);
    return matches.length === 1 && ts.isPropertyAssignment(matches[0]) ? matches[0] : null;
  }

  function staticString(node) {
    return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null;
  }

  function callableBody(declaration) {
    if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) return declaration.body || null;
    if (ts.isVariableDeclaration(declaration)
        && declaration.initializer
        && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))) {
      return declaration.initializer.body;
    }
    // Pilot: `const h = useCallback(fn, deps)` calls exactly fn (React memoizes the
    // same function); only the React export itself qualifies.
    if (pilot && ts.isVariableDeclaration(declaration) && declaration.initializer) {
      const memoized = memoizedCallback(declaration.initializer);
      if (memoized) return memoized.body;
    }
    return null;
  }

  function isReactExport(expression, name) {
    if (ts.isIdentifier(expression)) {
      const binding = importBinding(expression);
      return binding?.moduleName === 'react' && binding.importedName === name;
    }
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && expression.name.text === name) {
      const binding = importBinding(expression.expression);
      return binding?.moduleName === 'react' && (binding.importedName === 'default' || binding.importedName === '*');
    }
    return false;
  }

  function memoizedCallback(initializer) {
    if (!ts.isCallExpression(initializer) || initializer.arguments.length !== 2 || !isReactExport(initializer.expression, 'useCallback')) return null;
    const fn = initializer.arguments[0];
    return ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) ? fn : null;
  }

  function callableType(declaration) {
    if (ts.isVariableDeclaration(declaration)) return 'VARIABLE_DECLARATION';
    if (ts.isMethodDeclaration(declaration)) return 'METHOD_DECLARATION';
    return 'FUNCTION_DECLARATION';
  }

  function callableIdentity(declaration) {
    const location = resolveNodeLocation(declaration);
    const type = callableType(declaration);
    return {
      type,
      id: generateEdgeId(type, location.file, location.line, location.column),
      name: declaration.name ? declaration.name.getText(declaration.getSourceFile()) : 'anonymous',
      location
    };
  }

  function isProjectCallable(declaration) {
    if (!declaration || !callableBody(declaration)) return false;
    if (declaration.getSourceFile().isDeclarationFile) return false;
    const location = resolveNodeLocation(declaration);
    if (location.file === '..' || location.file.startsWith('../') || location.file.includes('/node_modules/')) return false;
    if (ts.isVariableDeclaration(declaration)) {
      return Boolean(declaration.parent.flags & ts.NodeFlags.Const);
    }
    return ts.isFunctionDeclaration(declaration);
  }

  function hasAssignmentTo(symbol) {
    if (!program || !symbol) return true;
    if (assignmentCache.has(symbol)) return assignmentCache.get(symbol);
    let unsafe = false;
    for (const file of program.getSourceFiles()) {
      if (unsafe || file.isDeclarationFile) continue;
      const visitAssignment = node => {
        if (unsafe) return;
        if (ts.isBinaryExpression(node)
            && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
            && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
            && canonicalSymbolAt(node.left) === symbol) {
          unsafe = true;
          return;
        }
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && canonicalSymbolAt(node.operand) === symbol) {
          unsafe = true;
          return;
        }
        ts.forEachChild(node, visitAssignment);
      };
      visitAssignment(file);
    }
    assignmentCache.set(symbol, unsafe);
    return unsafe;
  }

  function resolveCallable(call) {
    const declaration = resolveSymbolDeclaration(typeChecker?.getSymbolAtLocation(call.expression));
    if (!isProjectCallable(declaration)) return null;
    const symbol = canonicalSymbolAt(declaration.name);
    if (!symbol || hasAssignmentTo(symbol)) return null;
    return declaration;
  }

  function isAxiosRootAlias(identifier, visiting = new Set()) {
    if (!program || !ts.isIdentifier(identifier)) return false;
    if (isAxiosImport(identifier)) return true;

    const symbol = canonicalSymbolAt(identifier);
    if (!symbol) return false;
    if (axiosAliasCache.has(symbol)) return axiosAliasCache.get(symbol);
    if (visiting.has(symbol)) return false;

    const declarations = symbol.getDeclarations() || [];
    if (declarations.length !== 1 || !ts.isVariableDeclaration(declarations[0])) {
      axiosAliasCache.set(symbol, false);
      return false;
    }
    const declaration = declarations[0];
    if (!(declaration.parent.flags & ts.NodeFlags.Const)
        || !ts.isIdentifier(declaration.name)
        || !declaration.initializer
        || !ts.isIdentifier(declaration.initializer)
        || hasAssignmentTo(symbol)) {
      axiosAliasCache.set(symbol, false);
      return false;
    }

    const nextVisiting = new Set(visiting);
    nextVisiting.add(symbol);
    const resolved = isAxiosRootAlias(declaration.initializer, nextVisiting);
    axiosAliasCache.set(symbol, resolved);
    return resolved;
  }

  function isSafeAxiosAliasInitializer(identifier) {
    const declaration = identifier.parent;
    return ts.isVariableDeclaration(declaration)
      && declaration.initializer === identifier
      && ts.isIdentifier(declaration.name)
      && isAxiosRootAlias(declaration.name);
  }

  function hasUnsafeAxiosRoot() {
    if (!program) return true;
    if (unsafeAxiosRootCache !== undefined) return unsafeAxiosRootCache;
    let unsafe = false;
    for (const file of program.getSourceFiles()) {
      if (unsafe || file.isDeclarationFile) continue;
      const visitAxios = node => {
        if (unsafe) return;
        if (!ts.isIdentifier(node) || !isAxiosRootAlias(node)) {
          ts.forEachChild(node, visitAxios);
          return;
        }

        if (ts.isImportClause(node.parent) || ts.isNamespaceImport(node.parent) || ts.isImportSpecifier(node.parent)) return;
        if (ts.isVariableDeclaration(node.parent) && node.parent.name === node && isAxiosRootAlias(node)) return;
        if (isSafeAxiosAliasInitializer(node)) return;

        const parent = node.parent;
        if (ts.isCallExpression(parent) && parent.expression === node) return;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (parent.name.text === 'defaults' || parent.name.text === 'interceptors') {
            unsafe = true;
            return;
          }
          if ((allowedAxiosMethods.has(parent.name.text) || parent.name.text === 'create')
              && ts.isCallExpression(parent.parent)
              && parent.parent.expression === parent) return;
        }

        // Any other root/alias use can escape or mutate routing outside the
        // narrow static model, so requests from this Axios root fail closed.
        unsafe = true;
      };
      visitAxios(file);
    }
    unsafeAxiosRootCache = unsafe;
    return unsafe;
  }

  function axiosInstance(identifier) {
    if (!program || !ts.isIdentifier(identifier)) return null;
    const symbol = canonicalSymbolAt(identifier);
    const declarations = symbol?.getDeclarations() || [];
    if (declarations.length !== 1 || !ts.isVariableDeclaration(declarations[0])) return null;
    const declaration = declarations[0];
    if (!(declaration.parent.flags & ts.NodeFlags.Const)) return null;
    const init = declaration.initializer;
    if (!init || !ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression)) return null;
    if (init.expression.name.text !== 'create'
        || !ts.isIdentifier(init.expression.expression)
        || !isAxiosRootAlias(init.expression.expression)
        || hasUnsafeAxiosRoot()) return null;
    if (init.arguments.length !== 1 || !ts.isObjectLiteralExpression(init.arguments[0])) return null;
    const config = init.arguments[0];
    if (config.properties.length !== 1) return null;
    const baseProperty = exactProperty(config, 'baseURL');
    const baseURL = baseProperty ? staticString(baseProperty.initializer) : null;
    if (!baseURL || !baseURL.startsWith('/') || baseURL.startsWith('//') || /[?#]/u.test(baseURL)) return null;

    let unsafe = false;
    for (const file of program.getSourceFiles()) {
      if (unsafe || file.isDeclarationFile) continue;
      const visitUse = node => {
        if (unsafe || !ts.isIdentifier(node) || canonicalSymbolAt(node) !== symbol) {
          if (!unsafe) ts.forEachChild(node, visitUse);
          return;
        }
        if (node === declaration.name || ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent)) return;
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node
            && allowedAxiosMethods.has(parent.name.text)
            && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) return;
        unsafe = true;
      };
      visitUse(file);
    }
    return unsafe ? null : { declaration, baseURL };
  }

  function combineAxiosPath(baseURL, requestPath) {
    if (!requestPath || requestPath.startsWith('//') || /[?#]/u.test(requestPath)) return null;
    if (!baseURL) return requestPath.startsWith('/') ? requestPath : null;
    const left = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL;
    const right = requestPath.startsWith('/') ? requestPath : `/${requestPath}`;
    return `${left}${right}` || '/';
  }

  function analyzeFetch(node) {
    if (!typeChecker) return null;
    if (!ts.isCallExpression(node)) return null;
    const nodeSourceFile = node.getSourceFile();
    const exprText = node.expression.getText(nodeSourceFile);
    if (exprText !== 'fetch' && exprText !== 'window.fetch') return null;

    const sym = typeChecker.getSymbolAtLocation(node.expression);
    if (!sym) return { unsupported: true, reason: 'FETCH_UNRESOLVED' };
    const decls = sym.getDeclarations();
    if (!decls || decls.length === 0) return { unsupported: true, reason: 'FETCH_UNRESOLVED' };

    const isGlobal = decls.some(d => d.getSourceFile().fileName.includes('lib.dom.d.ts'));
    if (!isGlobal) return { unsupported: true, reason: 'FETCH_LOCAL_SHADOWED' }; // Local shadowed fetch

    if (node.arguments.length === 0) return { unsupported: true, reason: 'FETCH_ARGUMENTS_UNSUPPORTED' };
    
    const arg0 = node.arguments[0];
    if (!ts.isStringLiteral(arg0) && !ts.isNoSubstitutionTemplateLiteral(arg0)) return { unsupported: true, reason: 'HTTP_PATH_NOT_STATIC' };
    const path = arg0.text;
    if (!path.startsWith('/')) return { unsupported: true, reason: 'HTTP_PATH_NOT_ROOT_RELATIVE' };

    if (node.arguments.length < 2) return { unsupported: true, reason: 'FETCH_METHOD_NOT_STATIC' }; // Missing options arg
    const arg1 = node.arguments[1];
    if (!ts.isObjectLiteralExpression(arg1)) return { unsupported: true, reason: 'FETCH_METHOD_NOT_STATIC' };
    
    const methodProp = arg1.properties.find(p => p.name && p.name.getText(nodeSourceFile) === 'method');
    if (!methodProp) return { unsupported: true, reason: 'FETCH_METHOD_NOT_STATIC' }; // Missing method prop

    if (!ts.isPropertyAssignment(methodProp) || !ts.isStringLiteral(methodProp.initializer)) {
      return { unsupported: true, reason: 'FETCH_METHOD_NOT_STATIC' };
    }
    const method = methodProp.initializer.text.toUpperCase();

    return { candidate: true, supported: true, method, path, callsiteNode: node, client: 'fetch' };
  }

  function analyzeAxios(node) {
    if (!typeChecker || !ts.isCallExpression(node)) return null;
    let method = null;
    let requestPath = null;
    let baseURL = null;
    let receiver = null;

    if (ts.isIdentifier(node.expression) && isAxiosRootAlias(node.expression)) {
      if (hasUnsafeAxiosRoot()) return { candidate: true, supported: false, reason: 'AXIOS_ROOT_MUTATED_OR_INTERCEPTED' };
      if (node.arguments.length !== 1 || !ts.isObjectLiteralExpression(node.arguments[0])) return { candidate: true, supported: false, reason: 'AXIOS_CONFIG_UNSUPPORTED' };
      const config = node.arguments[0];
      if (config.properties.length !== 2) return { candidate: true, supported: false, reason: 'AXIOS_CONFIG_UNSUPPORTED' };
      const urlProperty = exactProperty(config, 'url');
      const methodProperty = exactProperty(config, 'method');
      requestPath = urlProperty ? staticString(urlProperty.initializer) : null;
      method = methodProperty ? staticString(methodProperty.initializer)?.toLowerCase() : null;
    } else if (ts.isPropertyAccessExpression(node.expression) && allowedAxiosMethods.has(node.expression.name.text)) {
      method = node.expression.name.text;
      const base = node.expression.expression;
      if (ts.isIdentifier(base) && isAxiosRootAlias(base)) {
        if (hasUnsafeAxiosRoot()) return { candidate: true, supported: false, reason: 'AXIOS_ROOT_MUTATED_OR_INTERCEPTED' };
      } else if (ts.isIdentifier(base)) {
        const instance = axiosInstance(base);
        if (!instance) return { candidate: true, supported: false, reason: 'HTTP_CLIENT_INSTANCE_UNPROVEN' };
        baseURL = instance.baseURL;
      } else {
        return { candidate: true, supported: false, reason: 'HTTP_CLIENT_RECEIVER_UNSUPPORTED' };
      }

      const maxArguments = ['post', 'put', 'patch'].includes(method) ? 2 : 1;
      if (node.arguments.length < 1 || node.arguments.length > maxArguments) return { candidate: true, supported: false, reason: 'AXIOS_ARGUMENTS_UNSUPPORTED' };
      requestPath = staticString(node.arguments[0]);
      receiver = base;
    } else {
      return null;
    }

    if (!method || !allowedAxiosMethods.has(method)) return { candidate: true, supported: false, reason: 'AXIOS_METHOD_UNSUPPORTED' };
    const path = combineAxiosPath(baseURL, requestPath);
    if (!path) return { candidate: true, supported: false, reason: 'HTTP_PATH_NOT_STATIC' };
    const start = node.expression.getStart(node.getSourceFile());
    const end = node.expression.getEnd();
    const startLine = node.getSourceFile().getLineAndCharacterOfPosition(start).line;
    const endLine = node.getSourceFile().getLineAndCharacterOfPosition(end).line;
    if (startLine !== endLine) return { candidate: true, supported: false, reason: 'AXIOS_CALLSITE_MULTILINE' };
    return {
      candidate: true,
      supported: true,
      method: method.toUpperCase(),
      path,
      callsiteNode: node,
      client: 'axios',
      receiverText: receiver ? receiver.getText(node.getSourceFile()) : 'null'
    };
  }

  function collectOwnCalls(body) {
    const calls = [];
    const isReactEffectCallback = node => {
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.arguments[0] !== node || !ts.isIdentifier(call.expression)) return false;
      const binding = importBinding(call.expression);
      return binding?.moduleName === 'react'
        && (binding.importedName === 'useEffect' || binding.importedName === 'useLayoutEffect');
    };
    const visitCall = node => {
      if (node !== body
          && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node))
          && !isReactEffectCallback(node)) return;
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, visitCall);
    };
    visitCall(body);
    return calls;
  }

  function queryRoute(call, stack) {
    if (!ts.isIdentifier(call.expression)) return null;
    const kind = queryImportKind(call.expression);
    if (!kind) return null;
    if (call.arguments.length !== 1 || !ts.isObjectLiteralExpression(call.arguments[0])) {
      return { candidate: true, supported: false };
    }
    const handlerName = kind === 'useQuery' ? 'queryFn' : 'mutationFn';
    const handlerProperty = exactProperty(call.arguments[0], handlerName);
    if (!handlerProperty) return { candidate: true, supported: false };
    const handler = handlerProperty.initializer;

    if (ts.isIdentifier(handler)) {
      const target = resolveSymbolDeclaration(typeChecker.getSymbolAtLocation(handler));
      const targetSymbol = canonicalSymbolAt(target?.name);
      if (!isProjectCallable(target) || !targetSymbol || hasAssignmentTo(targetSymbol) || !analyzeCallable(target, stack)?.supported) {
        return { candidate: true, supported: false };
      }
      return { candidate: true, supported: true, kind: 'query-delegate', target, callsiteNode: handler, handlerName };
    }

    if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) {
      return { candidate: true, supported: false };
    }
    const route = analyzeBody(handler.body, stack);
    if (!route?.supported) return { candidate: true, supported: false };
    if (route.kind === 'delegate' || route.kind === 'query-delegate') {
      return {
        candidate: true,
        supported: true,
        kind: 'query-delegate',
        target: route.target,
        callsiteNode: route.callsiteNode,
        handlerName
      };
    }
    if (route.kind === 'direct') {
      return {
        candidate: true,
        supported: true,
        kind: 'query-direct',
        network: route.network,
        handlerNode: handlerProperty,
        handlerName
      };
    }
    return { candidate: true, supported: false };
  }

  // ------------------------------------------------ BANK HOTFIX 010: jQuery / XHR
  // Pilot only. `$`/`jQuery` qualify only as the undeclared page global; any global
  // ajax rewrite hook anywhere in the program (ajaxSetup / ajaxPrefilter /
  // ajaxTransport or an assignment to .ajax/.get/.post/.getJSON, under any alias)
  // can change a request's URL or method, so jQuery ajax then fails closed.
  const JQUERY_AJAX_KEYS = new Set(['url', 'type', 'method', 'data', 'dataType', 'contentType', 'success', 'error', 'complete',
    'cache', 'async', 'headers', 'timeout', 'processData', 'traditional', 'statusCode', 'xhrFields']);
  const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
  let unsafeJqueryAjaxCache;

  function isJqueryRoot(node) {
    return Boolean(typeChecker) && ts.isIdentifier(node) && (node.text === '$' || node.text === 'jQuery') && !typeChecker.getSymbolAtLocation(node);
  }

  function isLibDomGlobal(node, name) {
    if (!typeChecker || !ts.isIdentifier(node) || node.text !== name) return false;
    const declarations = typeChecker.getSymbolAtLocation(node)?.getDeclarations() || [];
    return declarations.length > 0 && declarations.every(item => /lib\.dom\.d\.ts$/u.test(item.getSourceFile().fileName));
  }

  // The jQuery library registers its own built-in hooks on its file-local
  // constructor (`var jQuery = function (selector, context) {...}`); those are the
  // library's documented behaviour, not a program-level rewrite.
  function isLibraryConstructor(receiver) {
    if (!ts.isIdentifier(receiver)) return false;
    const declarations = typeChecker.getSymbolAtLocation(receiver)?.getDeclarations() || [];
    if (declarations.length !== 1 || declarations[0].getSourceFile() !== receiver.getSourceFile()) return false;
    const declaration = declarations[0];
    if (ts.isFunctionDeclaration(declaration)) return true;
    const initializer = ts.isVariableDeclaration(declaration) ? stripParensNode(declaration.initializer) : null;
    return Boolean(initializer) && (ts.isFunctionExpression(initializer) || ts.isArrowFunction(initializer));
  }

  // A settings object passed to a hook callback is safe only if the callback never
  // writes to it, deletes from it, or hands it to anything else.
  function parameterStaysUnwritten(fn, index) {
    const parameter = fn?.parameters?.[index];
    if (!parameter) return true;
    if (!ts.isIdentifier(parameter.name)) return false;
    const symbol = typeChecker.getSymbolAtLocation(parameter.name);
    let safe = true;
    const rooted = node => {
      let current = stripParensNode(node);
      while (current && (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current))) current = stripParensNode(current.expression);
      return current && ts.isIdentifier(current) && typeChecker.getSymbolAtLocation(current) === symbol;
    };
    const check = node => {
      if (!safe) return;
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          !ts.isIdentifier(stripParensNode(node.left)) && rooted(node.left)) { safe = false; return; }
      if ((ts.isDeleteExpression(node) || ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          (ts.isDeleteExpression(node) ? rooted(node.expression) : !ts.isIdentifier(stripParensNode(node.operand)) && rooted(node.operand))) { safe = false; return; }
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && (node.arguments || []).some(argument => ts.isIdentifier(stripParensNode(argument)) && rooted(argument))) { safe = false; return; }
      if (ts.isIdentifier(node) && typeChecker.getSymbolAtLocation(node) === symbol && node !== parameter.name &&
          (ts.isShorthandPropertyAssignment(node.parent) || ts.isSpreadAssignment(node.parent) || ts.isReturnStatement(node.parent) ||
           (ts.isVariableDeclaration(node.parent) && node.parent.initializer === node) || (ts.isBinaryExpression(node.parent) && node.parent.right === node))) { safe = false; return; }
      ts.forEachChild(node, check);
    };
    check(fn.body);
    return safe;
  }

  function hookCallbackSafe(callback, parameterIndexes) {
    const fn = stripParensNode(callback);
    if (!(ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) return false;
    return parameterIndexes.every(index => parameterStaysUnwritten(fn, index));
  }

  function hasUnsafeJqueryAjax() {
    if (unsafeJqueryAjaxCache !== undefined) return unsafeJqueryAjaxCache;
    let unsafe = !program;
    for (const file of program ? program.getSourceFiles() : []) {
      if (unsafe || file.isDeclarationFile) continue;
      const visitHook = node => {
        if (unsafe) return;
        if (ts.isPropertyAccessExpression(node) && ['ajaxSetup', 'ajaxPrefilter', 'ajaxTransport', 'ajaxSettings'].includes(node.name.text) &&
            !isLibraryConstructor(stripParensNode(node.expression))) {
          const call = ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : null;
          const name = node.name.text;
          let safe = false;
          if (call && name === 'ajaxPrefilter') {
            const callback = call.arguments.at(-1);
            safe = call.arguments.length >= 1 && call.arguments.length <= 2 && (call.arguments.length === 1 || staticString(call.arguments[0]) !== null) &&
              hookCallbackSafe(callback, [0, 1]);
          } else if (call && name === 'ajaxSetup' && call.arguments.length === 1 && ts.isObjectLiteralExpression(call.arguments[0])) {
            safe = call.arguments[0].properties.every(property => {
              const key = propertyName(property);
              if (!key || ['url', 'type', 'method'].includes(key) || ts.isSpreadAssignment(property)) return false;
              if (key !== 'beforeSend') return true;
              const value = ts.isPropertyAssignment(property) ? property.initializer : ts.isMethodDeclaration(property) ? property : null;
              return value !== null && (ts.isMethodDeclaration(value) ? parameterStaysUnwritten(value, 1) : hookCallbackSafe(value, [1]));
            });
          }
          if (!safe) { unsafe = true; return; }
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) &&
            ['ajax', 'get', 'post', 'getJSON'].includes(node.left.name.text) && !isLibraryConstructor(stripParensNode(node.left.expression))) { unsafe = true; return; }
        ts.forEachChild(node, visitHook);
      };
      visitHook(file);
    }
    unsafeJqueryAjaxCache = unsafe;
    return unsafe;
  }

  function rootRelativePath(path) {
    return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[?#\\]/u.test(path) ? path : null;
  }

  function analyzeJquery(call) {
    if (!pilot || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !isJqueryRoot(call.expression.expression)) return null;
    const name = call.expression.name.text;
    if (!['ajax', 'get', 'post', 'getJSON'].includes(name)) return null;
    if (hasUnsafeJqueryAjax()) return { candidate: true, supported: false, reason: 'JQUERY_AJAX_GLOBALLY_MODIFIED' };
    let method;
    let requestPath;
    if (name === 'ajax') {
      const config = call.arguments[0];
      if (call.arguments.length !== 1 || !ts.isObjectLiteralExpression(config)) return { candidate: true, supported: false, reason: 'JQUERY_AJAX_CONFIG_UNSUPPORTED' };
      if (config.properties.some(property => !propertyName(property) || !JQUERY_AJAX_KEYS.has(propertyName(property)))) {
        return { candidate: true, supported: false, reason: 'JQUERY_AJAX_CONFIG_UNSUPPORTED' };
      }
      const urlProperty = exactProperty(config, 'url');
      const methodProperties = config.properties.filter(property => ['type', 'method'].includes(propertyName(property)));
      if (!urlProperty || methodProperties.length > 1) return { candidate: true, supported: false, reason: 'JQUERY_AJAX_CONFIG_UNSUPPORTED' };
      requestPath = staticString(urlProperty.initializer);
      if (methodProperties.length === 1) {
        method = ts.isPropertyAssignment(methodProperties[0]) ? staticString(methodProperties[0].initializer)?.toUpperCase() : null;
        if (!method) return { candidate: true, supported: false, reason: 'HTTP_METHOD_NOT_STATIC' };
      } else {
        method = 'GET';
      }
    } else {
      if (call.arguments.length < 1 || call.arguments.length > 4) return { candidate: true, supported: false, reason: 'JQUERY_AJAX_CONFIG_UNSUPPORTED' };
      requestPath = staticString(call.arguments[0]);
      method = name === 'post' ? 'POST' : 'GET';
    }
    if (requestPath === null || requestPath === undefined) return { candidate: true, supported: false, reason: 'HTTP_PATH_NOT_STATIC' };
    const path = rootRelativePath(requestPath);
    if (!path) return { candidate: true, supported: false, reason: 'HTTP_PATH_NOT_ROOT_RELATIVE' };
    if (!HTTP_METHODS.has(method)) return { candidate: true, supported: false, reason: 'HTTP_METHOD_NOT_STATIC' };
    return { candidate: true, supported: true, method, path, callsiteNode: call, client: 'jquery' };
  }

  // `const x = new XMLHttpRequest(); x.open('GET', '/api/...'); x.send();` - one open,
  // static method and root-relative path, receiver never reassigned.
  function analyzeXhr(call) {
    if (!pilot || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'open' ||
        !ts.isIdentifier(call.expression.expression)) return null;
    const receiver = call.expression.expression;
    const symbol = canonicalSymbolAt(receiver);
    const declarations = symbol?.getDeclarations() || [];
    const declaration = declarations.length === 1 && ts.isVariableDeclaration(declarations[0]) ? declarations[0] : null;
    const initializer = declaration?.initializer ? stripParensNode(declaration.initializer) : null;
    if (!initializer || !ts.isNewExpression(initializer) || !isLibDomGlobal(initializer.expression, 'XMLHttpRequest')) return null;
    if (!(declaration.parent.flags & ts.NodeFlags.Const) || hasAssignmentTo(symbol)) return { candidate: true, supported: false, reason: 'XHR_PATTERN_UNSUPPORTED' };
    let opens = 0;
    const scope = declaration.parent.parent.parent;
    const countOpens = node => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'open' &&
          canonicalSymbolAt(node.expression.expression) === symbol) opens += 1;
      ts.forEachChild(node, countOpens);
    };
    countOpens(scope);
    if (opens !== 1 || call.arguments.length < 2 || call.arguments.length > 5) return { candidate: true, supported: false, reason: 'XHR_PATTERN_UNSUPPORTED' };
    const method = staticString(call.arguments[0])?.toUpperCase();
    const requestPath = staticString(call.arguments[1]);
    if (!method || !HTTP_METHODS.has(method)) return { candidate: true, supported: false, reason: 'HTTP_METHOD_NOT_STATIC' };
    if (requestPath === null) return { candidate: true, supported: false, reason: 'HTTP_PATH_NOT_STATIC' };
    const path = rootRelativePath(requestPath);
    if (!path) return { candidate: true, supported: false, reason: 'HTTP_PATH_NOT_ROOT_RELATIVE' };
    return { candidate: true, supported: true, method, path, callsiteNode: call, client: 'xhr' };
  }

  function stripParensNode(node) {
    while (node && ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  }

  function analyzeBody(body, stack) {
    const routes = [];
    let unsupportedNetworkBoundary = false;
    let delegateReason = null;
    for (const call of collectOwnCalls(body)) {
      const fetch = analyzeFetch(call);
      if (fetch) {
        if (fetch.supported === true) routes.push({ supported: true, kind: 'direct', network: fetch });
        else unsupportedNetworkBoundary = true;
        continue;
      }

      const pilotNetwork = pilot ? analyzeJquery(call) || analyzeXhr(call) : null;
      if (pilotNetwork) {
        if (pilotNetwork.supported === true) routes.push({ supported: true, kind: 'direct', network: pilotNetwork });
        else unsupportedNetworkBoundary = true;
        continue;
      }

      const axios = analyzeAxios(call);
      if (axios) {
        if (axios.supported === true) routes.push({ supported: true, kind: 'direct', network: axios });
        else unsupportedNetworkBoundary = true;
        continue;
      }

      const query = queryRoute(call, stack);
      if (query) {
        if (query.supported === true) routes.push(query);
        else unsupportedNetworkBoundary = true;
        continue;
      }

      const target = resolveCallable(call);
      if (!target) continue;
      const targetRoute = analyzeCallable(target, stack);
      if (targetRoute?.supported) {
        routes.push({ supported: true, kind: 'delegate', target, callsiteNode: call });
      } else if (targetRoute?.reason && targetRoute.reason !== 'NO_HTTP_PATH') {
        delegateReason = delegateReason || targetRoute.reason;
      }
    }

    // Reasons are diagnostics only; `supported` is decided exactly as before.
    if (unsupportedNetworkBoundary || routes.length !== 1) {
      return { supported: false, reason: unsupportedNetworkBoundary ? 'HTTP_CLIENT_PATTERN_UNSUPPORTED'
        : routes.length > 1 ? 'MULTIPLE_HTTP_PATHS' : delegateReason || 'NO_HTTP_PATH' };
    }
    return routes[0];
  }

  function analyzeCallable(declaration, parentStack = new Set()) {
    if (routeCache.has(declaration)) return routeCache.get(declaration);
    if (!isProjectCallable(declaration) || parentStack.has(declaration)) return { supported: false, reason: parentStack.has(declaration) ? 'RECURSIVE_CALL_UNSUPPORTED' : 'HANDLER_NOT_PROJECT_CALLABLE' };
    const stack = new Set(parentStack);
    stack.add(declaration);
    const route = analyzeBody(callableBody(declaration), stack);
    routeCache.set(declaration, route);
    return route;
  }

  function processJsxExpression(uiElementNode, exprNode, traceId) {
    const exprLoc = getLineCol(exprNode.expression);
    const exprId = generateEdgeId('JSX_EXPRESSION', relativeFilePath, exprLoc.line, exprLoc.column);
    const exprText = exprNode.expression.getText(ast);

    edges.push({
      type: 'JSX_TO_EXPRESSION',
      from: { type: 'UI_ELEMENT', traceId },
      to: { type: 'JSX_EXPRESSION', id: exprId, name: exprText },
      evidence: { level: 'CONFIRMED', file: relativeFilePath, line: exprLoc.line, column: exprLoc.column }
    });

    // Find the base identifier. E.g. user.username -> user
    let baseIdentifier = null;
    let current = exprNode.expression;
    
    // Safety check for unsupported dynamic constructs like user[propName]
    let isDynamic = false;
    
    while (current) {
      if (ts.isIdentifier(current)) {
        baseIdentifier = current;
        break;
      } else if (ts.isPropertyAccessExpression(current)) {
        current = current.expression;
      } else {
        isDynamic = true;
        break;
      }
    }

    if (isDynamic || !baseIdentifier) {
      // TRACE_STOPPED
      return;
    }

    const identLoc = getLineCol(baseIdentifier);
    const identId = generateEdgeId('IDENTIFIER', relativeFilePath, identLoc.line, identLoc.column);
    const identText = baseIdentifier.getText(ast);

    edges.push({
      type: 'EXPRESSION_TO_IDENTIFIER',
      from: { type: 'JSX_EXPRESSION', id: exprId },
      to: { type: 'IDENTIFIER', id: identId, name: identText },
      evidence: { level: 'CONFIRMED', file: relativeFilePath, line: identLoc.line, column: identLoc.column }
    });

    if (!typeChecker) return; // Cannot resolve further without type checker

    const symbol = typeChecker.getSymbolAtLocation(baseIdentifier);
    const decl = resolveSymbolDeclaration(symbol);
    if (!decl || !ts.isVariableDeclaration(decl)) return;

    const declLoc = resolveNodeLocation(decl);
    const declId = generateEdgeId('VARIABLE_DECLARATION', declLoc.file, declLoc.line, declLoc.column);
    
    edges.push({
      type: 'LEXICAL_BINDING',
      from: { type: 'IDENTIFIER', id: identId },
      to: { type: 'VARIABLE_DECLARATION', id: declId, name: decl.name.getText(decl.getSourceFile()) },
      evidence: { level: 'CONFIRMED', file: declLoc.file, line: declLoc.line, column: declLoc.column }
    });

    const init = decl.initializer;
    if (init && ts.isCallExpression(init)) {
      const callLoc = resolveNodeLocation(init);
      const callId = generateEdgeId('CALL_EXPRESSION', callLoc.file, callLoc.line, callLoc.column);
      
      edges.push({
        type: 'VARIABLE_TO_CALL',
        from: { type: 'VARIABLE_DECLARATION', id: declId },
        to: { type: 'CALL_EXPRESSION', id: callId, name: init.getText(init.getSourceFile()) },
        evidence: { level: 'CONFIRMED', file: callLoc.file, line: callLoc.line, column: callLoc.column }
      });

      const callSymbol = typeChecker.getSymbolAtLocation(init.expression);
      const funcDecl = resolveSymbolDeclaration(callSymbol);
      if (funcDecl && (ts.isFunctionDeclaration(funcDecl) || ts.isVariableDeclaration(funcDecl))) {
        const funcLoc = resolveNodeLocation(funcDecl);
        const funcId = generateEdgeId('FUNCTION_DECLARATION', funcLoc.file, funcLoc.line, funcLoc.column);
        
        edges.push({
          type: 'CALL_TO_DECLARATION',
          from: { type: 'CALL_EXPRESSION', id: callId },
          to: { type: 'FUNCTION_DECLARATION', id: funcId, name: funcDecl.name ? funcDecl.name.getText(funcDecl.getSourceFile()) : 'anonymous' },
          evidence: { level: 'CONFIRMED', file: funcLoc.file, line: funcLoc.line, column: funcLoc.column }
        });
      }
    }
  }

  // To preserve original string instrumentation behavior for tests, we do exactly the same string scanning,
  // but we use AST to find the tags so we can traverse expressions.
  // We'll actually do string scanning to inject, then AST to trace.
  
  // 1. AST Traversal for symbol tracing
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tagName = opening.tagName.getText(ast);
      
      if (isDomElement(tagName)) {
        const loc = getLineCol(opening);
        // The column in our previous regex parser was the '<' character.
        // ts AST getStart() gives the '<' character too!
        const traceId = generateTraceId(relativeFilePath, loc.line, loc.column, tagName);
        
        if (ts.isJsxElement(node)) {
          for (const child of node.children) {
            if (ts.isJsxExpression(child) && child.expression) {
              processJsxExpression(node, child, traceId);
            }
          }
        }
      }
    }
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodDeclaration(node)) && callableBody(node)) {
      callableDeclarations.push(node);
    }
    if (pilot) {
      if (ts.isJsxElement(node)) pilotOpenings.push(node.openingElement);
      else if (ts.isJsxSelfClosingElement(node)) pilotOpenings.push(node);
      else if (ts.isCallExpression(node)) { pilotCountHttpCallsite(node); pilotCalls.push(node); }
      else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) pilotAssignments.push(node);
    }
    ts.forEachChild(node, visit);
  }

  const pilotOpenings = [];
  const pilotCalls = [];
  const pilotAssignments = [];
  const pilotCoverage = {
    jsxNativeDomCandidates: 0, customComponentCandidates: 0, clickHandlersDetected: 0, exactHandlerResolutions: 0,
    httpCallsites: { candidates: 0, supported: 0, unsupported: {} }, dropped: {}, customComponentReasons: {},
    domClickBindings: 0, bindingPatterns: {}
  };
  const bump = (map, code) => { map[code] = (map[code] || 0) + 1; };
  function pilotCountHttpCallsite(call) {
    // jQuery first: the axios rule would otherwise claim `$.get(...)` as an unproven instance.
    const network = analyzeFetch(call) || analyzeJquery(call) || analyzeXhr(call) || analyzeAxios(call);
    if (!network) return;
    pilotCoverage.httpCallsites.candidates += 1;
    if (network.supported === true) pilotCoverage.httpCallsites.supported += 1;
    else bump(pilotCoverage.httpCallsites.unsupported, network.reason || 'HTTP_CLIENT_PATTERN_UNSUPPORTED');
  }

  visit(ast);

  const networkReplacements = [];

  function emitHttpEdges(owner, network) {
    const callLoc = resolveNodeLocation(network.callsiteNode);
    const callInput = `${callLoc.file}:${callLoc.line}:${callLoc.column}:${network.method}:${network.path}`;
    const callId = createHash('sha256').update(callInput, 'utf8').digest('hex');
    const endpointName = `${network.method} ${network.path}`;
    const endpointId = createHash('sha256').update(`ENDPOINT:${endpointName}`, 'utf8').digest('hex');

    edges.push({
      type: 'FUNCTION_CONTAINS_HTTP_CALL',
      from: { type: owner.type, id: owner.id },
      to: { type: 'HTTP_CALLSITE', id: callId, name: `${network.client}("${network.path}")` },
      evidence: { level: 'CONFIRMED', file: callLoc.file, line: callLoc.line, column: callLoc.column }
    });
    edges.push({
      type: 'HTTP_CALL_TARGETS_ENDPOINT',
      from: { type: 'HTTP_CALLSITE', id: callId },
      to: { type: 'HTTP_ENDPOINT', id: endpointId, name: endpointName },
      evidence: { level: 'CONFIRMED', file: callLoc.file, line: callLoc.line, column: callLoc.column }
    });

    if (network.callsiteNode.getSourceFile() !== ast) return;
    const expression = network.callsiteNode.expression;
    networkReplacements.push({
      start: expression.getStart(ast),
      end: expression.getEnd(),
      callId,
      text: expression.getText(ast),
      network
    });
  }

  for (const declaration of callableDeclarations) {
    const isClassMethod = ts.isMethodDeclaration(declaration);
    const route = isClassMethod
      ? analyzeBody(callableBody(declaration), new Set([declaration]))
      : analyzeCallable(declaration);
    if (!route?.supported) continue;
    if (isClassMethod && (route.kind !== 'direct' || route.network.client !== 'fetch')) continue;
    const owner = callableIdentity(declaration);

    if (route.kind === 'direct') {
      emitHttpEdges(owner, route.network);
      continue;
    }

    if (route.kind === 'delegate' || route.kind === 'query-delegate') {
      const target = callableIdentity(route.target);
      const location = resolveNodeLocation(route.callsiteNode);
      edges.push({
        type: route.kind === 'query-delegate' ? 'FUNCTION_USES_QUERY_HANDLER' : 'FUNCTION_CALLS_FUNCTION',
        from: { type: owner.type, id: owner.id },
        to: { type: target.type, id: target.id, name: target.name },
        evidence: {
          level: 'CONFIRMED',
          file: location.file,
          line: location.line,
          column: location.column,
          ...(route.handlerName ? { handler: route.handlerName } : {})
        }
      });
      continue;
    }

    if (route.kind === 'query-direct') {
      const location = resolveNodeLocation(route.handlerNode);
      const handlerId = generateEdgeId('QUERY_HANDLER', location.file, location.line, location.column);
      edges.push({
        type: 'FUNCTION_USES_QUERY_HANDLER',
        from: { type: owner.type, id: owner.id },
        to: { type: 'QUERY_HANDLER', id: handlerId, name: route.handlerName },
        evidence: { level: 'CONFIRMED', file: location.file, line: location.line, column: location.column, handler: route.handlerName }
      });
      emitHttpEdges({ type: 'QUERY_HANDLER', id: handlerId }, route.network);
    }
  }

  if (pilot) return pilotInstrumentation();

  // ---------------------------------------------------------------- BANK HOTFIX 010
  // Real-bank pilot UI model. Every rule below either proves exactly one handler /
  // exactly one rendered DOM target, or drops the element with a reason code. No
  // text, style, order, position, timing or name similarity is ever used.
  function pilotInstrumentation() {
    const roots = [];
    const injections = new Map();
    const EVENT_METHODS = new Set(['preventDefault', 'stopPropagation', 'persist']);
    const drop = code => bump(pilotCoverage.dropped, code);
    const stripParens = node => { while (node && ts.isParenthesizedExpression(node)) node = node.expression; return node; };
    const isFunctionLike = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) || ts.isClassLike(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node);
    const isProjectFile = file => !file.isDeclarationFile && !/(?:^|\/)node_modules\//u.test(file.fileName);
    const attributeName = attribute => (ts.isJsxAttribute(attribute) && ts.isIdentifier(attribute.name) ? attribute.name.text : null);
    const hasAttribute = (opening, names) => opening.attributes.properties.some(attribute => names.includes(attributeName(attribute)));

    function nativeTag(tagName) {
      return ts.isIdentifier(tagName) && isDomElement(tagName.text);
    }

    function componentTag(tagName) {
      return (ts.isIdentifier(tagName) && !isDomElement(tagName.text)) || ts.isPropertyAccessExpression(tagName);
    }

    // Resolves a symbol through import aliases; distinguishes an unresolved import.
    function resolveSymbol(node) {
      const symbol = typeChecker?.getSymbolAtLocation(node);
      if (!symbol) return { reason: 'UNRESOLVED' };
      if (symbol.flags & ts.SymbolFlags.Alias) {
        const aliased = typeChecker.getAliasedSymbol(symbol);
        const declarations = aliased?.getDeclarations() || [];
        if (declarations.length === 0) {
          const importDeclaration = (symbol.getDeclarations() || []).map(item => { let current = item; while (current && !ts.isImportDeclaration(current)) current = current.parent; return current; })[0];
          const specifier = importDeclaration && ts.isStringLiteral(importDeclaration.moduleSpecifier) ? importDeclaration.moduleSpecifier.text : '';
          return { reason: specifier.startsWith('.') || specifier.startsWith('/') ? 'CROSS_FILE_UNRESOLVED' : 'EXTERNAL_MODULE' };
        }
        return { symbol: aliased, declarations };
      }
      return { symbol, declarations: symbol.getDeclarations() || [] };
    }

    // --------------------------------------------------------- component forwarding
    const forwardingCache = new Map();

    function componentFunction(declaration) {
      if (ts.isFunctionDeclaration(declaration) && declaration.body) return { fn: declaration, maxParams: 2 };
      if (!ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const) || !declaration.initializer) return null;
      let initializer = stripParens(declaration.initializer);
      // memo(...) / forwardRef(...) from 'react' render exactly their argument.
      for (let depth = 0; depth < 2 && ts.isCallExpression(initializer); depth++) {
        if (initializer.arguments.length !== 1 || !(isReactExport(initializer.expression, 'forwardRef') || isReactExport(initializer.expression, 'memo'))) return null;
        initializer = stripParens(initializer.arguments[0]);
      }
      return ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer) ? { fn: initializer, maxParams: 2 } : null;
    }

    function proveForwarding(tagName, depth = 0, visiting = new Set()) {
      if (depth > 4) return { proven: false, reason: 'COMPONENT_NESTING_TOO_DEEP' };
      const resolved = resolveSymbol(ts.isPropertyAccessExpression(tagName) ? tagName.name : tagName);
      if (resolved.reason) return { proven: false, reason: resolved.reason === 'EXTERNAL_MODULE' ? 'COMPONENT_LIBRARY_EXTERNAL' : `COMPONENT_${resolved.reason}` };
      if (resolved.declarations.length !== 1) return { proven: false, reason: 'COMPONENT_AMBIGUOUS' };
      const declaration = resolved.declarations[0];
      if (forwardingCache.has(declaration)) return forwardingCache.get(declaration);
      if (visiting.has(declaration)) return { proven: false, reason: 'COMPONENT_CYCLE' };
      const result = proveComponentDeclaration(declaration, depth, new Set([...visiting, declaration]));
      forwardingCache.set(declaration, result);
      return result;
    }

    function proveComponentDeclaration(declaration, depth, visiting) {
      if (!isProjectFile(declaration.getSourceFile())) return { proven: false, reason: 'COMPONENT_LIBRARY_EXTERNAL' };
      const component = componentFunction(declaration);
      if (!component) return { proven: false, reason: 'COMPONENT_NOT_FUNCTION' };
      if (hasAssignmentTo(canonicalSymbolAt(declaration.name))) return { proven: false, reason: 'COMPONENT_REASSIGNED' };
      const { fn } = component;
      if (fn.parameters.length < 1 || fn.parameters.length > component.maxParams) return { proven: false, reason: 'COMPONENT_NOT_FORWARDING' };
      const props = fn.parameters[0];
      if (props.initializer || props.dotDotDotToken) return { proven: false, reason: 'COMPONENT_PROPS_PATTERN_UNSUPPORTED' };
      let forwarded = null;
      if (ts.isIdentifier(props.name)) {
        forwarded = props.name;
      } else if (ts.isObjectBindingPattern(props.name)) {
        const elements = props.name.elements;
        const rest = elements.at(-1);
        if (!rest?.dotDotDotToken || !ts.isIdentifier(rest.name)) return { proven: false, reason: 'COMPONENT_NOT_FORWARDING' };
        for (const element of elements.slice(0, -1)) {
          const key = element.propertyName || element.name;
          if (element.dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteral(key))) return { proven: false, reason: 'COMPONENT_PROPS_PATTERN_UNSUPPORTED' };
          // A destructured click handler or trace id is not forwarded by the rest spread.
          if (['onClick', 'onClickCapture', 'data-trace-id'].includes(key.text)) return { proven: false, reason: 'COMPONENT_NOT_FORWARDING' };
        }
        forwarded = rest.name;
      } else {
        return { proven: false, reason: 'COMPONENT_PROPS_PATTERN_UNSUPPORTED' };
      }
      const forwardedSymbol = typeChecker.getSymbolAtLocation(forwarded);
      if (!forwardedSymbol) return { proven: false, reason: 'COMPONENT_PROPS_PATTERN_UNSUPPORTED' };

      // Render: one unconditional returned JSX tree; const declarations may precede it.
      let rendered = null;
      if (!ts.isBlock(fn.body)) {
        rendered = stripParens(fn.body);
      } else {
        const statements = fn.body.statements;
        const last = statements.at(-1);
        if (!last || !ts.isReturnStatement(last) || !last.expression) return { proven: false, reason: 'COMPONENT_BODY_UNSUPPORTED' };
        for (const statement of statements.slice(0, -1)) {
          if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) return { proven: false, reason: 'COMPONENT_BODY_UNSUPPORTED' };
        }
        let earlyReturn = false;
        const findReturn = node => { if (earlyReturn || isFunctionLike(node)) return; if (ts.isReturnStatement(node)) { earlyReturn = true; return; } ts.forEachChild(node, findReturn); };
        for (const statement of statements.slice(0, -1)) findReturn(statement);
        if (earlyReturn) return { proven: false, reason: 'COMPONENT_RENDER_CONDITIONAL' };
        rendered = stripParens(last.expression);
      }
      if (!(ts.isJsxElement(rendered) || ts.isJsxSelfClosingElement(rendered) || ts.isJsxFragment(rendered))) {
        return { proven: false, reason: ts.isConditionalExpression(rendered) || ts.isBinaryExpression(rendered) ? 'COMPONENT_RENDER_CONDITIONAL' : 'COMPONENT_BODY_UNSUPPORTED' };
      }

      // The forwarded props object is referenced exactly once, as a JSX spread.
      const references = [];
      const findReferences = node => {
        if (ts.isIdentifier(node) && node !== forwarded && node.text === forwarded.text) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
            ? typeChecker.getShorthandAssignmentValueSymbol(node.parent) : typeChecker.getSymbolAtLocation(node);
          if (symbol === forwardedSymbol) references.push(node);
        }
        ts.forEachChild(node, findReferences);
      };
      findReferences(fn.body);
      const spreads = references.filter(node => ts.isJsxSpreadAttribute(node.parent) && node.parent.expression === node);
      // Plain reads such as `props.children` cannot change what the spread forwards;
      // any write, delete, call, escape or read of the click/trace props is refused.
      const inertRead = node => {
        const access = node.parent;
        if (!ts.isPropertyAccessExpression(access) || access.expression !== node) return false;
        if (['onClick', 'onClickCapture'].includes(access.name.text)) return false;
        let outer = access;
        while (ts.isPropertyAccessExpression(outer.parent) && outer.parent.expression === outer) outer = outer.parent;
        const parent = outer.parent;
        if (ts.isCallExpression(parent) && parent.expression === outer) return false;
        if (ts.isBinaryExpression(parent) && parent.left === outer && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return false;
        if (ts.isDeleteExpression(parent) || ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return false;
        return true;
      };
      if (references.some(node => !spreads.includes(node) && !inertRead(node))) return { proven: false, reason: 'COMPONENT_PROPS_USED_ELSEWHERE' };
      if (spreads.length === 0) return { proven: false, reason: 'COMPONENT_NOT_FORWARDING' };
      if (spreads.length > 1) return { proven: false, reason: 'COMPONENT_MULTIPLE_TARGETS' };

      // The target must be on the unconditional JSX path from the returned root.
      const spread = spreads[0].parent;
      const target = spread.parent.parent;
      let unconditional = false;
      const walk = node => {
        if (unconditional) return;
        const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
        if (opening === target) { unconditional = true; return; }
        if (ts.isJsxElement(node) || ts.isJsxFragment(node)) for (const child of node.children) {
          if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child)) walk(child);
        }
      };
      walk(rendered);
      if (!unconditional) return { proven: false, reason: 'COMPONENT_RENDER_CONDITIONAL' };
      const attributes = target.attributes.properties;
      if (attributes.filter(ts.isJsxSpreadAttribute).length !== 1) return { proven: false, reason: 'COMPONENT_MULTIPLE_SPREADS' };
      if (hasAttribute(target, ['onClick', 'onClickCapture', 'data-trace-id'])) return { proven: false, reason: 'COMPONENT_TARGET_OVERRIDES_PROPS' };
      if (target.typeArguments) return { proven: false, reason: 'COMPONENT_BODY_UNSUPPORTED' };
      if (nativeTag(target.tagName)) return { proven: true, depth: depth + 1 };
      if (componentTag(target.tagName)) return proveForwarding(target.tagName, depth + 1, visiting);
      return { proven: false, reason: 'COMPONENT_BODY_UNSUPPORTED' };
    }

    // ------------------------------------------------------------ click handlers
    function argumentsAreInert(call) {
      let inert = true;
      const check = node => {
        if (!inert) return;
        if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) || isFunctionLike(node) ||
            ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isDeleteExpression(node) ||
            (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
            ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator) || ts.isPostfixUnaryExpression(node)) {
          inert = false;
          return;
        }
        ts.forEachChild(node, check);
      };
      for (const argument of call.arguments) check(argument);
      return inert;
    }

    function unwrapCall(expression) {
      let current = stripParens(expression);
      while (current && (ts.isAwaitExpression(current) || ts.isVoidExpression(current))) current = stripParens(current.expression);
      return current && ts.isCallExpression(current) ? current : null;
    }

    // `() => handler(...)`, `async () => await handler(...)`, `e => { e.preventDefault(); handler(); }`
    // or one supported HTTP call. Anything else is not an exact single target.
    function inlineTargetCall(fn) {
      if (fn.parameters.length > 1) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
      const event = fn.parameters[0];
      if (event && (!ts.isIdentifier(event.name) || event.initializer || event.dotDotDotToken)) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
      const eventSymbol = event ? typeChecker.getSymbolAtLocation(event.name) : null;
      const isEventCall = call => eventSymbol && ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression) &&
        typeChecker.getSymbolAtLocation(call.expression.expression) === eventSymbol && EVENT_METHODS.has(call.expression.name.text) && call.arguments.length === 0;
      let nested = false;
      const findNested = node => { if (nested) return; if (isFunctionLike(node)) { nested = true; return; } ts.forEachChild(node, findNested); };
      ts.forEachChild(fn.body, findNested);
      if (isFunctionLike(fn.body) || nested) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
      const expressions = [];
      if (ts.isBlock(fn.body)) {
        for (const statement of fn.body.statements) {
          if (ts.isExpressionStatement(statement)) expressions.push(statement.expression);
          else if (ts.isReturnStatement(statement) && statement.expression) expressions.push(statement.expression);
          else return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
        }
      } else {
        expressions.push(fn.body);
      }
      const calls = [];
      for (const expression of expressions) {
        const call = unwrapCall(expression);
        if (!call) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
        if (!isEventCall(call)) calls.push(call);
      }
      if (calls.length !== 1 || !argumentsAreInert(calls[0])) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
      const callee = stripParens(calls[0].expression);
      if (!(ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee))) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
      return { call: calls[0] };
    }

    function identifierOwner(identifier) {
      const resolved = resolveSymbol(identifier);
      if (resolved.reason === 'CROSS_FILE_UNRESOLVED') return { reason: 'HANDLER_CROSS_FILE_UNRESOLVED' };
      if (resolved.reason === 'EXTERNAL_MODULE') return { reason: 'HANDLER_EXTERNAL' };
      if (resolved.reason) return { reason: 'HANDLER_SYMBOL_UNRESOLVED' };
      if (resolved.declarations.length !== 1) return { reason: 'HANDLER_SYMBOL_AMBIGUOUS' };
      const declaration = resolved.declarations[0];
      // A prop / parameter is supplied by some caller: which one is not proven here.
      if (ts.isParameter(declaration) || ts.isBindingElement(declaration)) return { reason: 'HANDLER_PROP_OR_PARAMETER_UNPROVEN' };
      if (!isProjectFile(declaration.getSourceFile())) return { reason: 'HANDLER_EXTERNAL' };
      if (ts.isVariableDeclaration(declaration) && !(declaration.parent.flags & ts.NodeFlags.Const)) return { reason: 'HANDLER_MUTABLE_BINDING' };
      if (!isProjectCallable(declaration)) return { reason: 'HANDLER_NOT_PROJECT_CALLABLE' };
      if (hasAssignmentTo(canonicalSymbolAt(declaration.name))) return { reason: 'HANDLER_REASSIGNED' };
      if (globalPropertyAssigned(declaration.name.getText(declaration.getSourceFile()))) return { reason: 'HANDLER_REASSIGNED' };
      const route = analyzeCallable(declaration);
      return { ownerId: callableIdentity(declaration).id, route, crossFile: declaration.getSourceFile() !== ast };
    }

    function inlineOwner(fn) {
      const shape = inlineTargetCall(fn);
      if (shape.reason) return shape;
      const location = getLineCol(fn);
      return ownerForTargetCall(shape.call, { type: 'JSX_INLINE_HANDLER', id: generateEdgeId('JSX_INLINE_HANDLER', relativeFilePath, location.line, location.column) });
    }

    // The single call an inline handler makes: a supported HTTP call, or one exact
    // project callable (whose own route is then the handler's route).
    function ownerForTargetCall(call, owner) {
      const network = analyzeFetch(call) || analyzeJquery(call) || analyzeAxios(call);
      if (network) {
        if (network.supported !== true) return { reason: 'HTTP_CLIENT_PATTERN_UNSUPPORTED' };
        emitHttpEdges(owner, network);
        return { ownerId: owner.id, route: { supported: true, kind: 'direct' } };
      }
      if (ts.isIdentifier(call.expression) && queryImportKind(call.expression)) return { reason: 'INLINE_HANDLER_UNSUPPORTED' };
      if (ts.isPropertyAccessExpression(stripParens(call.expression))) return { reason: 'HANDLER_MEMBER_EXPRESSION_UNSUPPORTED' };
      const target = identifierOwner(stripParens(call.expression));
      if (target.reason) return target;
      const declaration = resolveCallable(call);
      if (!declaration) return { reason: 'HANDLER_NOT_PROJECT_CALLABLE' };
      if (target.route?.supported) {
        const targetIdentity = callableIdentity(declaration);
        const callLocation = resolveNodeLocation(call);
        edges.push({
          type: 'FUNCTION_CALLS_FUNCTION',
          from: owner,
          to: { type: targetIdentity.type, id: targetIdentity.id, name: targetIdentity.name },
          evidence: { level: 'CONFIRMED', file: callLocation.file, line: callLocation.line, column: callLocation.column }
        });
      }
      return { ownerId: owner.id, route: target.route, crossFile: target.crossFile };
    }

    function handlerOwner(expression) {
      const handler = stripParens(expression);
      if (ts.isIdentifier(handler)) return identifierOwner(handler);
      if (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) return inlineOwner(handler);
      if (ts.isPropertyAccessExpression(handler) || ts.isElementAccessExpression(handler)) return { reason: 'HANDLER_MEMBER_EXPRESSION_UNSUPPORTED' };
      if (ts.isCallExpression(handler)) return { reason: 'HANDLER_FACTORY_CALL_UNSUPPORTED' };
      if (ts.isConditionalExpression(handler) || ts.isBinaryExpression(handler)) return { reason: 'HANDLER_CONDITIONAL_UNSUPPORTED' };
      return { reason: 'HANDLER_EXPRESSION_UNSUPPORTED' };
    }

    // A classic-script global function can also be replaced as `window.name = ...`.
    let globalAssignments = null;
    function globalPropertyAssigned(name) {
      if (!globalAssignments) {
        globalAssignments = new Set();
        for (const file of program ? program.getSourceFiles() : []) {
          if (file.isDeclarationFile) continue;
          const visitGlobal = node => {
            if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
              const left = stripParens(node.left);
              if (ts.isPropertyAccessExpression(left) && (isLibDomGlobal(left.expression, 'window') || (ts.isIdentifier(left.expression) && ['globalThis', 'self'].includes(left.expression.text)))) {
                globalAssignments.add(left.name.text);
              } else if (ts.isElementAccessExpression(left) && (isLibDomGlobal(left.expression, 'window') || (ts.isIdentifier(left.expression) && left.expression.text === 'globalThis'))) {
                globalAssignments.add('*');
              }
            }
            ts.forEachChild(node, visitGlobal);
          };
          visitGlobal(file);
        }
      }
      return globalAssignments.has(name) || globalAssignments.has('*');
    }

    // ------------------------------------------ server-rendered DOM click bindings
    const ID_SELECTOR = /^#([A-Za-z][A-Za-z0-9_-]{0,127})$/u;
    const CLICK_EVENT = /^click(?:\.[A-Za-z0-9_-]+)*$/u;
    const pattern = code => bump(pilotCoverage.bindingPatterns, code);
    const isJqueryCall = node => ts.isCallExpression(node) && isJqueryRoot(node.expression);

    function constInitializer(identifier) {
      const symbol = canonicalSymbolAt(identifier);
      const declarations = symbol?.getDeclarations() || [];
      if (declarations.length !== 1 || !ts.isVariableDeclaration(declarations[0]) || !(declarations[0].parent.flags & ts.NodeFlags.Const) ||
          !declarations[0].initializer || hasAssignmentTo(symbol)) return null;
      return stripParens(declarations[0].initializer);
    }

    // The one element an expression denotes, by exact id only.
    function elementIdOf(expression, depth = 0) {
      const node = stripParens(expression);
      if (ts.isIdentifier(node) && depth === 0) {
        const initializer = constInitializer(node);
        return initializer ? elementIdOf(initializer, 1) : { reason: 'DOM_TARGET_UNRESOLVED' };
      }
      // `$('#x').off('click').on('click', h)`: off/unbind return the same jQuery set.
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['off', 'unbind'].includes(node.expression.name.text)) {
        const inner = elementIdOf(node.expression.expression, depth);
        return inner.id && !inner.jquery ? { reason: 'DOM_TARGET_UNRESOLVED' } : inner;
      }
      if (!ts.isCallExpression(node) || node.arguments.length !== 1) return { reason: 'DOM_TARGET_UNRESOLVED' };
      const argument = staticString(node.arguments[0]);
      if (isJqueryRoot(node.expression)) {
        const match = argument ? ID_SELECTOR.exec(argument) : null;
        return match ? { id: match[1], jquery: true } : { reason: 'DOM_SELECTOR_NOT_EXACT_ID' };
      }
      if (ts.isPropertyAccessExpression(node.expression) && isLibDomGlobal(node.expression.expression, 'document')) {
        const method = node.expression.name.text;
        if (method === 'getElementById') return argument && /^[A-Za-z][A-Za-z0-9_:.-]{0,127}$/u.test(argument) ? { id: argument } : { reason: 'DOM_SELECTOR_NOT_EXACT_ID' };
        if (method === 'querySelector') { const match = argument ? ID_SELECTOR.exec(argument) : null; return match ? { id: match[1] } : { reason: 'DOM_SELECTOR_NOT_EXACT_ID' }; }
      }
      return { reason: 'DOM_TARGET_UNRESOLVED' };
    }

    function isDocumentReceiver(node) {
      const target = stripParens(node);
      if (!isJqueryCall(target) || target.arguments.length !== 1) return false;
      const argument = stripParens(target.arguments[0]);
      return isLibDomGlobal(argument, 'document') || (ts.isPropertyAccessExpression(argument) && isLibDomGlobal(argument.expression, 'document') && argument.name.text === 'body') ||
        staticString(argument) === 'body';
    }

    // A binding executes exactly when its script runs: a top-level statement, or a
    // direct statement of a DOM-ready callback / IIFE that is itself in boot context.
    function inBootContext(statement, depth = 0) {
      const container = statement.parent;
      if (ts.isSourceFile(container)) return true;
      if (depth > 3 || !ts.isBlock(container)) return false;
      const fn = container.parent;
      if (!(ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) return false;
      const owner = stripParensParent(fn);
      let call = null;
      if (ts.isCallExpression(owner.parent) && owner.parent.expression === owner) call = owner.parent; // IIFE
      else if (ts.isCallExpression(owner.parent) && owner.parent.arguments.includes(owner)) {
        const candidate = owner.parent;
        const callee = stripParens(candidate.expression);
        const ready = (isJqueryRoot(callee) && candidate.arguments.length === 1) ||
          (ts.isPropertyAccessExpression(callee) && callee.name.text === 'ready' && isJqueryCall(stripParens(callee.expression)) && candidate.arguments.length === 1) ||
          (ts.isPropertyAccessExpression(callee) && callee.name.text === 'addEventListener' &&
            (isLibDomGlobal(callee.expression, 'document') || isLibDomGlobal(callee.expression, 'window')) &&
            ['DOMContentLoaded', 'load'].includes(staticString(candidate.arguments[0]) || '') && candidate.arguments[1] === owner);
        if (!ready) return false;
        call = candidate;
      } else if (ts.isBinaryExpression(owner.parent) && owner.parent.right === owner && ts.isPropertyAccessExpression(owner.parent.left) &&
                 isLibDomGlobal(owner.parent.left.expression, 'window') && owner.parent.left.name.text === 'onload') {
        call = owner.parent;
      }
      if (!call || !ts.isExpressionStatement(call.parent)) return false;
      return inBootContext(call.parent, depth + 1);
    }

    function stripParensParent(node) {
      let current = node;
      while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
      return current;
    }

    function bindingOwner(handler, kind) {
      const node = stripParens(handler);
      if (ts.isIdentifier(node)) return identifierOwner(node);
      if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
        // A bound callback: exactly one HTTP route through the existing rules.
        const location = getLineCol(node);
        const owner = { type: 'DOM_BINDING_HANDLER', id: generateEdgeId(`DOM_BINDING_HANDLER:${kind}`, relativeFilePath, location.line, location.column) };
        const route = analyzeBody(node.body, new Set());
        if (route?.supported && route.kind === 'direct') emitHttpEdges(owner, route.network);
        else if (route?.supported && route.kind === 'delegate') {
          const target = callableIdentity(route.target);
          const callLocation = resolveNodeLocation(route.callsiteNode);
          edges.push({ type: 'FUNCTION_CALLS_FUNCTION', from: owner, to: { type: target.type, id: target.id, name: target.name },
            evidence: { level: 'CONFIRMED', file: callLocation.file, line: callLocation.line, column: callLocation.column } });
        } else if (route?.supported) {
          return { reason: 'DOM_HANDLER_ROUTE_UNSUPPORTED' };
        }
        return { ownerId: owner.id, route };
      }
      if (ts.isPropertyAccessExpression(node)) return { reason: 'HANDLER_MEMBER_EXPRESSION_UNSUPPORTED' };
      return { reason: 'HANDLER_EXPRESSION_UNSUPPORTED' };
    }

    const domBindings = [];
    // Ids with a click binding that exists but is not exact: it may also run, so the
    // id can no longer be bound to exactly one handler.
    const uncertainBindingIds = new Set();
    function recordBinding(statementNode, target, handler, kind) {
      pilotCoverage.domClickBindings += 1;
      pattern(kind);
      if (target.reason) { drop(target.reason); return; }
      const statement = statementNode.parent;
      if (!ts.isExpressionStatement(statement) || !inBootContext(statement)) { drop('DOM_BINDING_NOT_IN_BOOT_CONTEXT'); uncertainBindingIds.add(target.id); return; }
      const owner = bindingOwner(handler, kind);
      if (owner.reason) { drop(owner.reason); uncertainBindingIds.add(target.id); return; }
      const location = getLineCol(statementNode);
      domBindings.push({ id: target.id, kind, ownerId: owner.ownerId, line: location.line, column: location.column,
        routeReason: owner.route?.supported ? null : owner.route?.reason || 'NO_HTTP_PATH' });
    }

    for (const call of pilotCalls) {
      if (!ts.isPropertyAccessExpression(call.expression)) continue;
      const method = call.expression.name.text;
      const receiver = call.expression.expression;
      const event = staticString(call.arguments[0] || ts.factory.createIdentifier('x'));
      if (method === 'addEventListener' && call.arguments.length >= 2 && call.arguments.length <= 3 && event === 'click') {
        if (isLibDomGlobal(receiver, 'document') || isLibDomGlobal(receiver, 'window')) { pattern('DOCUMENT_CLICK_LISTENER'); drop('DOM_DELEGATION_UNPROVEN'); continue; }
        recordBinding(call, elementIdOf(receiver), call.arguments[1], 'ADD_EVENT_LISTENER_BY_ID');
      } else if (method === 'on' && event !== null && CLICK_EVENT.test(event) && call.arguments.length === 3 && isDocumentReceiver(receiver)) {
        const selector = staticString(call.arguments[1]);
        const match = selector ? ID_SELECTOR.exec(selector) : null;
        recordBinding(call, match ? { id: match[1] } : { reason: 'DOM_SELECTOR_NOT_EXACT_ID' }, call.arguments[2], 'JQUERY_DELEGATED_BY_ID');
      } else if (method === 'on' && event !== null && CLICK_EVENT.test(event) && call.arguments.length === 2) {
        const target = elementIdOf(receiver);
        recordBinding(call, target.id && !target.jquery ? { reason: 'DOM_TARGET_UNRESOLVED' } : target, call.arguments[1], 'JQUERY_ON_BY_ID');
      } else if (method === 'click' && call.arguments.length === 1) {
        const target = elementIdOf(receiver);
        if (target.reason === 'DOM_TARGET_UNRESOLVED' && !isJqueryCall(stripParens(receiver)) && !ts.isIdentifier(stripParens(receiver))) continue;
        recordBinding(call, target.id && !target.jquery ? { reason: 'DOM_TARGET_UNRESOLVED' } : target, call.arguments[0], 'JQUERY_CLICK_BY_ID');
      } else if (method === 'on' && event !== null && /(?:^|\s)click(?:\.|\s|$)/u.test(event)) {
        pattern('JQUERY_EVENT_LIST'); drop('DOM_EVENT_LIST_UNSUPPORTED');
      }
    }
    for (const assignment of pilotAssignments) {
      if (!ts.isPropertyAccessExpression(assignment.left) || assignment.left.name.text !== 'onclick') continue;
      recordBinding(assignment, elementIdOf(assignment.left.expression), assignment.right, 'ONCLICK_PROPERTY_BY_ID');
    }

    // Inline `onclick="..."` attribute values projected from a view at their exact
    // source offsets (see server-rendered.js).
    const inlineRoots = [];
    for (const site of options.inlineHandlerSites || []) {
      pattern('INLINE_ONCLICK_ATTRIBUTE');
      const statements = ast.statements.filter(statement => statement.getStart(ast) >= site.start && statement.getEnd() <= site.end && !ts.isEmptyStatement(statement));
      const calls = [];
      let shapeOk = statements.length > 0;
      statements.forEach((statement, index) => {
        if (ts.isReturnStatement(statement) && index === statements.length - 1 && statement.expression &&
            [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(statement.expression.kind)) return;
        const call = ts.isExpressionStatement(statement) || ts.isReturnStatement(statement) ? unwrapCall(statement.expression) : null;
        if (!call) { shapeOk = false; return; }
        const callee = stripParens(call.expression);
        // `event.preventDefault()` on the handler's implicit event object.
        if (ts.isPropertyAccessExpression(callee) && isLibDomGlobal(callee.expression, 'event') && EVENT_METHODS.has(callee.name.text)) return;
        calls.push(call);
      });
      if (!shapeOk || calls.length !== 1 || !argumentsAreInert(calls[0]) ||
          !(ts.isIdentifier(stripParens(calls[0].expression)) || ts.isPropertyAccessExpression(stripParens(calls[0].expression)))) {
        drop('INLINE_HANDLER_UNSUPPORTED');
        inlineRoots.push({ key: site.key, reason: 'INLINE_HANDLER_UNSUPPORTED' });
        continue;
      }
      const location = ast.getLineAndCharacterOfPosition(site.start);
      const owner = ownerForTargetCall(calls[0], { type: 'DOM_INLINE_HANDLER', id: generateEdgeId('DOM_INLINE_HANDLER', relativeFilePath, location.line + 1, location.character) });
      if (owner.reason) { drop(owner.reason); inlineRoots.push({ key: site.key, reason: owner.reason }); continue; }
      inlineRoots.push({ key: site.key, ownerId: owner.ownerId, routeReason: owner.route?.supported ? null : owner.route?.reason || 'NO_HTTP_PATH' });
    }

    for (const opening of pilotOpenings) {
      const tagName = opening.tagName;
      const native = nativeTag(tagName);
      const component = !native && componentTag(tagName);
      if (!native && !component) continue;
      const clickAttributes = opening.attributes.properties.filter(attribute => attributeName(attribute) === 'onClick');
      if (native) pilotCoverage.jsxNativeDomCandidates += 1;
      else pilotCoverage.customComponentCandidates += 1;
      if (clickAttributes.length > 0) pilotCoverage.clickHandlersDetected += 1;
      if (hasAttribute(opening, ['data-trace-id'])) { if (clickAttributes.length > 0) drop('EXPLICIT_TRACE_ID_ATTRIBUTE'); continue; }
      if (opening.typeArguments) { if (clickAttributes.length > 0) drop('JSX_TYPE_ARGUMENTS_UNSUPPORTED'); continue; }
      let forwarding = null;
      if (component) {
        forwarding = proveForwarding(tagName);
        if (!forwarding.proven) {
          if (clickAttributes.length > 0) {
            drop('CUSTOM_COMPONENT_UI_BINDING_UNVERIFIED');
            bump(pilotCoverage.customComponentReasons, forwarding.reason);
          }
          continue;
        }
      }
      const location = getLineCol(opening);
      const tag = tagName.getText(ast);
      const traceId = generateTraceId(relativeFilePath, location.line, location.column, tag);
      // Only elements whose rendered DOM node provably carries this id are instrumented.
      injections.set(opening, { traceId, line: location.line, column: location.column, tag, insertAt: tagName.getEnd() });
      if (clickAttributes.length === 0) continue;
      if (clickAttributes.length !== 1) { drop('MULTIPLE_ONCLICK_ATTRIBUTES'); continue; }
      const properties = opening.attributes.properties;
      const clickIndex = properties.indexOf(clickAttributes[0]);
      // A later spread may replace the handler at runtime.
      if (properties.some((attribute, index) => index > clickIndex && ts.isJsxSpreadAttribute(attribute))) { drop('SPREAD_MAY_OVERRIDE_HANDLER'); continue; }
      const initializer = clickAttributes[0].initializer;
      if (!initializer || !ts.isJsxExpression(initializer) || !initializer.expression) { drop('HANDLER_NOT_EXPRESSION'); continue; }
      const owner = handlerOwner(initializer.expression);
      if (owner.reason) { drop(owner.reason); continue; }
      pilotCoverage.exactHandlerResolutions += 1;
      roots.push({
        traceId, line: location.line, column: location.column, tag, ownerId: owner.ownerId,
        handlerKind: ts.isIdentifier(stripParens(initializer.expression)) ? 'IDENTIFIER' : 'INLINE',
        component: component ? { depth: forwarding.depth } : null,
        routeReason: owner.route?.supported ? null : owner.route?.reason || 'NO_HTTP_PATH'
      });
    }

    // Offset-based injection after the tag name; JSX only (never TS generics or comparisons).
    const pilotMappings = [...injections.values()].sort((a, b) => a.line - b.line || a.column - b.column);
    let code = ast.text;
    for (const item of [...pilotMappings].sort((a, b) => b.insertAt - a.insertAt)) {
      code = `${code.slice(0, item.insertAt)} data-trace-id="${item.traceId}"${code.slice(item.insertAt)}`;
    }
    const uniqueEdges = [];
    const edgeKeys = new Set();
    for (const edge of edges) {
      const key = `${edge.type}:${edge.from.id || edge.from.traceId || ''}:${edge.to.id || edge.to.name || ''}`;
      if (!edgeKeys.has(key)) { edgeKeys.add(key); uniqueEdges.push(edge); }
    }
    return {
      code,
      mappings: pilotMappings.map(({ traceId, line, column, tag }) => ({ traceId, line, column, tag })),
      edges: uniqueEdges,
      roots: roots.sort((a, b) => a.line - b.line || a.column - b.column),
      domBindings: domBindings.sort((a, b) => a.line - b.line || a.column - b.column),
      uncertainBindingIds: [...uncertainBindingIds].sort(),
      inlineRoots,
      uiCoverage: pilotCoverage
    };
  }

  networkReplacements.sort((a, b) => b.start - a.start);

  for (const rep of networkReplacements) {
    const pos = ast.getLineAndCharacterOfPosition(rep.start);
    const lineIdx = pos.line;
    const lineStr = lines[lineIdx];
    const replacement = rep.network.client === 'fetch'
      ? `(window.__traceFetch("${rep.callId}", ${rep.text}))`
      : `(window.__traceStaticHttp("${rep.callId}", "${rep.network.method}", "${rep.network.path}", ${rep.text}, ${rep.network.receiverText}))`;
    lines[lineIdx] = lineStr.substring(0, pos.character) + replacement + lineStr.substring(pos.character + rep.text.length);
  }

  // 2. String injection (same as TRACE-001) to not break ANY tests.
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineNum = lineIdx + 1;
    let resultLine = '';
    let i = 0;

    while (i < line.length) {
      if (line[i] === '<') {
        if (i + 1 < line.length && line[i + 1] !== '/' && line[i + 1] !== '>' && line[i + 1] !== '!') {
          let tagStart = i + 1;
          let tagEnd = tagStart;
          while (tagEnd < line.length && /[a-zA-Z0-9_.-]/.test(line[tagEnd])) {
            tagEnd++;
          }
          const tagName = line.substring(tagStart, tagEnd);

          if (isDomElement(tagName)) {
            const column = i;
            const traceId = generateTraceId(relativeFilePath, lineNum, column, tagName);

            const restOfLine = line.substring(tagEnd);
            if (!restOfLine.includes('data-trace-id=') && !line.substring(i).includes('data-trace-id=')) {
              mappings.push({ traceId, line: lineNum, column, tag: tagName });
              const attr = ` data-trace-id="${traceId}"`;
              resultLine += line.substring(i, tagEnd) + attr;
              i = tagEnd;
              continue;
            }
          }
        }
      }
      resultLine += line[i];
      i++;
    }
    resultLines[lineIdx] = resultLine;
  }

  const uniqueEdges = [];
  const edgeKeys = new Set();
  for (const edge of edges) {
    const key = `${edge.type}:${edge.from.id || edge.from.traceId || ""}:${edge.to.id || edge.to.name || ""}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      uniqueEdges.push(edge);
    }
  }

  return {
    code: resultLines.join('\n'),
    mappings,
    edges: uniqueEdges
  };
}

export function detectCollisions(allMappings) {
  const idMap = new Map();
  for (const m of allMappings) {
    const key = m.traceId;
    if (!idMap.has(key)) {
      idMap.set(key, []);
    }
    idMap.get(key).push(m);
  }

  const collisions = [];
  for (const [traceId, entries] of idMap) {
    if (entries.length > 1) {
      collisions.push({ traceId, entries });
    }
  }
  return collisions;
}

