// A3 M2: a positive grammar over pinned SOURCE bytes, never over served JS.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { canonicalJson, sha256 } from './canonical.js';
import { resolveLocalSource } from './local-worktree-snapshot.js';
import { buildLiveSourceAuthoritySet } from './live-source-authority.js';
import { fail } from './errors.js';
const profiles = JSON.parse(readFileSync(new URL('./parse-inert-libraries.json', import.meta.url), 'utf8'));
const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

const ts = createRequire(new URL('../../frontend-instrumenter/src/pilot-program.js', import.meta.url))('typescript');
export const PARSE_INERT_SCHEMA = 'trace.pilot.parse-inert-policy/1';
export const PARSE_INERT_PATH = '/__trace/parse-inert-policy';
export const PARSE_INERT_MAX_BYTES = 4 * 1024 * 1024;
const reserved = new Set(['$', 'jQuery', 'document', 'window', 'globalThis', 'self', 'top', 'parent', 'frames',
  'define', 'require', 'module', 'exports', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'setTimeout', 'setInterval', 'queueMicrotask', 'eval', 'Function', 'Object', 'Promise', '__traceEventRegistryV2']);

/** Expressions that do not call user code, perform a lookup, or evaluate a key. */
function value(n) {
  if (!n) return true;
  if (ts.isParenthesizedExpression(n)) return value(n.expression);
  if (ts.isStringLiteral(n) || ts.isNumericLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(n.kind)) return true;
  if (ts.isFunctionExpression(n) || ts.isArrowFunction(n)) return true;
  if (ts.isPrefixUnaryExpression(n)) return [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(n.operator) && ts.isNumericLiteral(n.operand);
  if (ts.isArrayLiteralExpression(n)) return n.elements.every(e => ts.isOmittedExpression(e) || value(e));
  if (ts.isObjectLiteralExpression(n)) return n.properties.every(p => ts.isPropertyAssignment(p) &&
    (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)) && value(p.initializer));
  return false;
}
const member = (n, owner, name) => ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === owner && n.name.text === name;
const callback = n => n && (ts.isFunctionExpression(n) || ts.isArrowFunction(n));

export function classifyParseInertSource(text) {
  // Rendered Razor values cannot be bound to an exact source hash by D-035 yet.
  if (typeof text !== 'string' || text.length > 8 * 1024 * 1024 || text.includes('@')) return null;
  const ast = ts.createSourceFile('source.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (ast.parseDiagnostics.length) return null;
  const names = [], lexical = new Set(), functions = new Set();
  for (const s of ast.statements) if (ts.isFunctionDeclaration(s) && s.name) functions.add(s.name.text);
  const cb = n => callback(n) || (n && ts.isIdentifier(n) && functions.has(n.text));
  let jquery = false;
  for (const s of ast.statements) {
    if (ts.isEmptyStatement(s)) continue;
    if (ts.isFunctionDeclaration(s) && s.name && !reserved.has(s.name.text) && !s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      names.push(s.name.text); continue;
    }
    if (ts.isVariableStatement(s) && !s.modifiers?.length) {
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || reserved.has(d.name.text) || d.type || !value(d.initializer)) return null;
        names.push(d.name.text);
        if (callback(d.initializer)) functions.add(d.name.text);
        if (s.declarationList.flags & ts.NodeFlags.BlockScoped) lexical.add(d.name.text);
      }
      continue;
    }
    if (!ts.isExpressionStatement(s)) return null;
    const e = s.expression;
    if (ts.isStringLiteral(e)) continue; // directives
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(e.left) && lexical.has(e.left.text) && value(e.right)) {
      if (callback(e.right)) functions.add(e.left.text); else functions.delete(e.left.text);
      continue;
    }
    if (!ts.isCallExpression(e) || e.questionDotToken || e.typeArguments?.length) return null;
    if (ts.isIdentifier(e.expression) && ['$', 'jQuery'].includes(e.expression.text) && e.arguments.length === 1 && cb(e.arguments[0])) { jquery = true; continue; }
    if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'ready' &&
        ts.isCallExpression(e.expression.expression) && ts.isIdentifier(e.expression.expression.expression) &&
        e.expression.expression.expression.text === '$' && e.expression.expression.arguments.length === 1 &&
        ts.isIdentifier(e.expression.expression.arguments[0]) && e.expression.expression.arguments[0].text === 'document' &&
        e.arguments.length === 1 && cb(e.arguments[0])) { jquery = true; continue; }
    if (e.arguments.length === 2 && ts.isStringLiteral(e.arguments[0]) && cb(e.arguments[1]) &&
        ((member(e.expression, 'document', 'addEventListener') && e.arguments[0].text === 'DOMContentLoaded') ||
         (member(e.expression, 'window', 'addEventListener') && e.arguments[0].text === 'load'))) continue;
    return null;
  }
  if (new Set(names).size !== names.length) return null;
  return { hash: sha256(text), jquery, names: names.sort() };
}

export function buildParseInertPolicy(manifest, read) {
  const live = buildLiveSourceAuthoritySet(manifest, read);
  if (live.state !== 'READY') return { state: 'UNAVAILABLE', reason: 'M2_SOURCE_AUTHORITY_UNAVAILABLE' };
  const inline = new Map();
  let shadow = false;
  for (const repo of manifest.repositories) for (const file of repo.files) {
    if (!/\.(?:cshtml|html?)$/iu.test(file.relativePath)) continue;
    const bytes = read(repo.repositoryId, file.relativePath);
    if (sha256(bytes) !== file.contentSha256 || bytes.length !== file.size) fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Pinned source changed.');
    if (bytes.length > 8 * 1024 * 1024) continue;
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { continue; }
    // Declarative closed roots are not necessarily visible to the light-DOM
    // observer. Their presence in source closes the whole M2 parse prefix.
    if (/shadowroot/iu.test(text)) shadow = true;
    // Only literal, complete script blocks. A hash admits precisely this source
    // text, regardless of any tokenizer ambiguity in a rejected template.
    for (const m of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/giu)) {
      const source = m[1].replace(/\r\n?/gu, '\n'); // measured HTML input preprocessing
      const result = classifyParseInertSource(source);
      if (result) inline.set(result.hash, result);
    }
  }
  const external = live.set.files.filter(f => f.flags.length === 0 && f.urlPath && profiles.some(p => p.hash === f.liveSha256 && p.hash === f.contentSha256))
    .map(f => ({ path: f.urlPath, hash: f.liveSha256, profile: profiles.find(p => p.hash === f.liveSha256).profile }));
  const policy = { snapshotSha256: manifest.snapshotSha256, shadow, inline: [...inline.values()].sort((a, b) => byText(a.hash, b.hash)),
    external: external.sort((a, b) => byText(a.path, b.path)) };
  const policyJson = canonicalJson(policy);
  if (inline.size > 20000 || external.length > 512 || Buffer.byteLength(policyJson) > PARSE_INERT_MAX_BYTES) return { state: 'UNAVAILABLE', reason: 'M2_POLICY_LIMIT' };
  return { state: 'READY', schemaVersion: PARSE_INERT_SCHEMA, policy, policySha256: sha256(policyJson) };
}

export function buildLocalParseInertPolicy(config, manifest) {
  const roots = new Map(config.repositories.map(r => [r.repoId, r.root]));
  return buildParseInertPolicy(manifest, (repo, file) => {
    if (!roots.has(repo)) fail('PILOT_FORGED_AUTHORITY', 'Repository is not selected.');
    return readFileSync(resolveLocalSource(roots.get(repo), file));
  });
}
