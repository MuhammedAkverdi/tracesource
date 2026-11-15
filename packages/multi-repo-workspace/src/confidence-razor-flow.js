// Conservative source dependencies: reassignment never erases model provenance.
// This supplies a confidence ceiling, not proof that a Razor condition is true.
import {balancedEnd} from './confidence-legacy.js';
function codeOnly(text) {
  return text.replace(/@\*[\s\S]*?\*@|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|(?:\$@|@\$|\$|@)?"(?:""|\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    value => /^(?:\$|@\$)/.test(value) ? value : value.replace(/[^\r\n]/g, ' '));
}
export function modelDependencies(text) {
  const code = codeOnly(text), dependencies = [], tainted = new Set(['Model']);
  // Include ordinary declarations, later assignments and transitive property reads.
  for (const m of code.matchAll(/\b([A-Za-z_]\w*)\s*(?:\?\?|[+*\-/&|^])?=(?!=|>)([^;]*);/g)) {
    dependencies.push({ names: [m[1]], expression: m[2] });
    // Chained assignments and deconstruction remain conservative too.
    for (const inner of m[2].matchAll(/\b([A-Za-z_]\w*)\s*=(?!=|>)/g))
      dependencies.push({ names: [inner[1]], expression: m[2] });
  }
  for (const m of code.matchAll(/\bforeach\s*\(\s*(?:var|[\w.<>?\[\],]+)\s+([A-Za-z_]\w*)\s+in\s+([^\r\n{]+)/g))
    dependencies.push({ names: [m[1]], expression: m[2] });
  for (const m of code.matchAll(/(?:\bvar\s*)?\(([^()]+)\)\s*=(?!=|>)([^;]*);/g))
    dependencies.push({ names: [...m[1].matchAll(/\b([A-Za-z_]\w*)\b/g)].map(x => x[1]), expression: m[2] });
  // An unknown callee may replace a ref/out argument even when its original
  // initializer was a scalar. Its initial value cannot prove independence.
  for (const m of code.matchAll(/\b(?:ref|out)\s+(?:var\s+)?([A-Za-z_]\w*)/g))
    dependencies.push({ names: [m[1]], expression: '' });
  // Local function results can carry the same dependency as their body.
  for (const m of code.matchAll(/\b[\w.<>?\[\]]+\s+([A-Za-z_]\w*)\s*\([^()]*\)\s*(?:\{|=>)/g)) {
    const open = m.index + m[0].length - 1;
    const end = code[open] === '{' ? balancedEnd(code, open) : code.indexOf(';', open);
    dependencies.push({ names: [m[1]], expression: code.slice(open, end < 0 ? code.length : end) });
  }
  const depends = expression => [...codeOnly(expression).matchAll(/\b[A-Za-z_]\w*\b/g)].some(m => tainted.has(m[0]));
  let changed;
  do {
    changed = false;
    for (const d of dependencies) if (depends(d.expression)) for (const name of d.names) {
      if (!tainted.has(name)) { tainted.add(name); changed = true; }
    }
  } while (changed);
  // Absence of a known Model edge is not positive proof of independence.
  // Only a closed scalar expression and locals with exclusively proved scalar
  // definitions may lift the unresolved-model ceiling. Calls, member reads,
  // ref/out flow, collection operations and unsupported syntax fail closed.
  const independent = new Set();
  const scalar = expression => {
    const clean = codeOnly(expression).trim();
    if (!clean || /[^\w\s()!<>=&|+*%?/:.\-]/.test(clean) || /\.(?!\d)|\b\w+\s*\(/.test(clean)) return false;
    return [...clean.matchAll(/\b[A-Za-z_]\w*\b/g)].every(m => ['true','false','null','default','is','not','and','or'].includes(m[0]) || independent.has(m[0]));
  };
  const definitions = new Map();
  for (const d of dependencies) for (const name of d.names) {
    if (!definitions.has(name)) definitions.set(name, []);
    definitions.get(name).push(d.expression);
  }
  do {
    changed = false;
    for (const [name, expressions] of definitions) if (!tainted.has(name) && !independent.has(name) && expressions.every(scalar)) {
      independent.add(name); changed = true;
    }
  } while (changed);
  return { dependsOnModel: depends, provenIndependent: scalar };
}
