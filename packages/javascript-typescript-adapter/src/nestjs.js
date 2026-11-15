export const NEST_HTTP_METHODS = Object.freeze(['Get', 'Post', 'Put', 'Patch', 'Delete', 'Options', 'Head']);

export function scanNestImports(sourceFile, ts) {
  const decorators = new Map();
  let namespace = null;
  let isNestUsed = false;

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== '@nestjs/common') continue;
    isNestUsed = true;
    const clause = statement.importClause;
    if (!clause || !clause.namedBindings) continue;

    if (ts.isNamespaceImport(clause.namedBindings)) {
      namespace = clause.namedBindings.name.text;
    } else if (ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        const canonicalName = (element.propertyName || element.name).text;
        const localName = element.name.text;
        decorators.set(localName, canonicalName);
      }
    }
  }

  return Object.freeze({ isNestUsed, decorators, namespace });
}

export function matchNestDecorator(decoratorNode, expectedCanonicalNames, nestContext, ts) {
  if (!nestContext || !nestContext.isNestUsed) return { matched: false };
  const expr = decoratorNode.expression;

  if (ts.isCallExpression(expr)) {
    const callTarget = expr.expression;
    if (ts.isIdentifier(callTarget)) {
      const canonical = nestContext.decorators.get(callTarget.text);
      if (canonical && expectedCanonicalNames.includes(canonical)) {
        return { matched: true, canonicalName: canonical, callNode: expr, decoratorNode };
      }
    } else if (ts.isPropertyAccessExpression(callTarget)) {
      if (nestContext.namespace && ts.isIdentifier(callTarget.expression) && callTarget.expression.text === nestContext.namespace) {
        const propName = callTarget.name.text;
        if (expectedCanonicalNames.includes(propName)) {
          return { matched: true, canonicalName: propName, callNode: expr, decoratorNode };
        }
      }
    }
  } else if (ts.isIdentifier(expr)) {
    const canonical = nestContext.decorators.get(expr.text);
    if (canonical && expectedCanonicalNames.includes(canonical)) {
      return { matched: true, canonicalName: canonical, callNode: null, decoratorNode };
    }
  } else if (ts.isPropertyAccessExpression(expr)) {
    if (nestContext.namespace && ts.isIdentifier(expr.expression) && expr.expression.text === nestContext.namespace) {
      const propName = expr.name.text;
      if (expectedCanonicalNames.includes(propName)) {
        return { matched: true, canonicalName: propName, callNode: null, decoratorNode };
      }
    }
  }

  return { matched: false };
}

export function extractNestRouteArgument(callNode, ts) {
  if (!callNode || callNode.arguments.length === 0) {
    return { isStatic: true, path: '' };
  }
  const arg = callNode.arguments[0];
  if (ts.isStringLiteral(arg) || (ts.isNoSubstitutionTemplateLiteral && ts.isNoSubstitutionTemplateLiteral(arg))) {
    return { isStatic: true, path: arg.text };
  }
  if (ts.isObjectLiteralExpression(arg)) {
    for (const prop of arg.properties) {
      if (ts.isPropertyAssignment(prop) && prop.name) {
        const propName = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
        if (propName === 'path') {
          if (ts.isStringLiteral(prop.initializer) || (ts.isNoSubstitutionTemplateLiteral && ts.isNoSubstitutionTemplateLiteral(prop.initializer))) {
            return { isStatic: true, path: prop.initializer.text };
          }
          return { isStatic: false, path: null, reason: 'DYNAMIC_OBJECT_PATH' };
        }
      }
    }
  }
  return { isStatic: false, path: null, reason: 'DYNAMIC_EXPRESSION' };
}

export function normalizeRoute(prefix = '', methodPath = '') {
  const p = (prefix || '').trim().replace(/^\/+|\/+$/gu, '');
  const m = (methodPath || '').trim().replace(/^\/+|\/+$/gu, '');
  if (!p && !m) return '/';
  if (!p) return '/' + m;
  if (!m) return '/' + p;
  return '/' + p + '/' + m;
}
