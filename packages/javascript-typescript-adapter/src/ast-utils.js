import { createHash } from 'node:crypto';
import { JS_TS_ERROR_CODES, JsTsAdapterError } from './errors.js';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sanitizeCandidateKey(rawKey) {
  if (typeof rawKey !== 'string') return '';
  let sanitized = rawKey.replace(/[^a-zA-Z0-9._:/#-]/gu, (c) => '_' + c.codePointAt(0).toString(16) + '_');
  if (!/^[a-zA-Z0-9]/u.test(sanitized)) {
    sanitized = 'k_' + sanitized;
  }
  if (sanitized.length > 256) {
    const hash = sha256(sanitized).slice(0, 32);
    sanitized = sanitized.slice(0, 220) + ':' + hash;
  }
  return sanitized;
}

export function normalizePath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new JsTsAdapterError(JS_TS_ERROR_CODES.FILE_NOT_FOUND, 'Invalid file path.');
  }
  let normalized = filePath.replace(/\\+/gu, '/');
  if (normalized.startsWith('./')) normalized = normalized.slice(2);
  if (/^[a-z]:\//iu.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//')) {
    throw new JsTsAdapterError(JS_TS_ERROR_CODES.CONFIG_UNSUPPORTED, 'Absolute and UNC paths forbidden.');
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '.')) {
    throw new JsTsAdapterError(JS_TS_ERROR_CODES.CONFIG_UNSUPPORTED, 'Path traversal forbidden.');
  }
  return normalized;
}

export function getScriptKind(filePath, ts) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.ts')) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

export function parseSource(filePath, sourceText, ts) {
  const kind = getScriptKind(filePath, ts);
  return ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, kind);
}

export function getNodeCoordinates(node, sourceFile) {
  const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: pos.line + 1, column: pos.character };
}

// Syntax boundaries only; adapter and verifier independently parse their sources.
export function isCallableBoundary(node, ts) {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) || ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) || ts.isClassDeclaration(node) ||
    ts.isClassExpression(node);
}

// TypeScript BindingName syntax: propertyName selects a property; only name
// declares a binding. Rest elements use name; array holes declare nothing.
export function bindingNameDeclaresIdentifier(bindingName, identifier, ts) {
  if (!bindingName) return false;
  if (ts.isIdentifier(bindingName)) return bindingName.text === identifier;
  if (ts.isObjectBindingPattern(bindingName) || ts.isArrayBindingPattern(bindingName)) {
    return bindingName.elements.some(element => ts.isBindingElement(element) &&
      bindingNameDeclaresIdentifier(element.name, identifier, ts));
  }
  return false;
}

// Shared lexical syntax, used against separately parsed adapter/verifier ASTs.
// No control-flow inference: a declaration in an enclosing scope shadows even
// before its initializer. Sibling block bindings are not enclosing bindings.
export function isLexicallyShadowed(expr, identifier, ts) {
  let curr = expr.parent;
  while (curr && !ts.isSourceFile(curr)) {
    // A named function expression binds its own name only within that
    // expression's lexical scope; it cannot resolve to an outer import.
    if (ts.isFunctionExpression(curr) && curr.name && ts.isIdentifier(curr.name) &&
        curr.name.text === identifier) return true;
    if (ts.isBlock(curr)) {
      for (const stmt of curr.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === identifier) return true;
        if (ts.isClassDeclaration(stmt) && stmt.name?.text === identifier) return true;
        if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(decl =>
          bindingNameDeclaresIdentifier(decl.name, identifier, ts))) return true;
      }
    }
    if (ts.isFunctionLike(curr)) {
      if (curr.parameters?.some(param =>
        bindingNameDeclaresIdentifier(param.name, identifier, ts))) return true;
      // var declarations belong to the function even inside a sibling block.
      // Skip nested callable/class boundaries; this is scope syntax, not flow.
      const declaresVar = node => {
        if (isCallableBoundary(node, ts)) return false;
        if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped) &&
            node.declarations.some(decl =>
              bindingNameDeclaresIdentifier(decl.name, identifier, ts))) return true;
        return !!ts.forEachChild(node, declaresVar);
      };
      if (curr.body && declaresVar(curr.body)) return true;
    }
    if (ts.isCatchClause(curr) &&
        bindingNameDeclaresIdentifier(curr.variableDeclaration?.name, identifier, ts)) return true;
    if ((ts.isForInStatement(curr) || ts.isForOfStatement(curr) || ts.isForStatement(curr)) &&
        curr.initializer && ts.isVariableDeclarationList(curr.initializer) &&
        curr.initializer.declarations.some(decl =>
          bindingNameDeclaresIdentifier(decl.name, identifier, ts))) return true;
    curr = curr.parent;
  }
  return false;
}

// Deliberately conservative: any write with this spelling invalidates exact
// local binding proof, even if a narrower scope could explain it. No data-flow.
export function collectWrittenIdentifiers(sourceFile, ts) {
  const written = new Set();
  const record = node => {
    if (ts.isIdentifier(node)) written.add(node.text);
    ts.forEachChild(node, record);
  };
  const visit = node => {
    if (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) record(node.left);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) record(node.operand);
    if (ts.isForInStatement(node) || ts.isForOfStatement(node)) record(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return written;
}

export function isStaticString(node, ts) {
  if (!node) return false;
  if (ts.isStringLiteral(node)) return true;
  if (ts.isNoSubstitutionTemplateLiteral && ts.isNoSubstitutionTemplateLiteral(node)) return true;
  return false;
}

export function getStaticStringValue(node, ts) {
  if (!node) return null;
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isNoSubstitutionTemplateLiteral && ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

export function resolveRelativeSpecifier(containingFile, specifier, knownFilesSet) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const containingDir = containingFile.includes('/') ? containingFile.slice(0, containingFile.lastIndexOf('/')) : '';
  const combined = containingDir ? containingDir + '/' + specifier : specifier;
  const parts = [];
  for (const part of combined.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const base = parts.join('/');
  const candidates = [
    base,
    base + '.ts',
    base + '.tsx',
    base + '.js',
    base + '.jsx',
    base + '/index.ts',
    base + '/index.tsx',
    base + '/index.js',
    base + '/index.jsx'
  ];
  for (const candidate of candidates) {
    if (knownFilesSet.has(candidate)) return candidate;
  }
  return null;
}
