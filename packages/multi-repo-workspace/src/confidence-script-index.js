import { parseSource } from '../../javascript-typescript-adapter/src/ast-utils.js';

// Private to an immutable mapper input. AST coordinates/parents and traversal
// order are retained; render/receiver/activation guards stay at the call site.
export function createScriptSyntaxLookup(ts) {
  const files = new Map(), registrations = new WeakMap();
  return {
    parse(file, text, instance = '') {
      if (!files.has(file)) files.set(file, new Map());
      const texts = files.get(file);
      if (!texts.has(text)) texts.set(text, new Map());
      const instances = texts.get(text);
      if (!instances.has(instance)) instances.set(instance, parseSource(file, text, ts));
      return instances.get(instance);
    },
    registrations(ast) {
      if (!registrations.has(ast)) {
        const nodes = [];
        function visit(node) {
          if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
              ['on', 'addEventListener'].includes(node.expression.name.text)) nodes.push(node);
          ts.forEachChild(node, visit);
        }
        visit(ast); registrations.set(ast, nodes);
      }
      return registrations.get(ast).slice();
    }
  };
}
