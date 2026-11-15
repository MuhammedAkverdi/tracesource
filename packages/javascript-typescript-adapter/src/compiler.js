import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { JS_TS_ERROR_CODES, JsTsAdapterError } from './errors.js';
import { parseSource, getNodeCoordinates } from './ast-utils.js';

let cachedTs = null;

// All source bytes must have been snapshotted by the caller. No system host,
// default library, ambient types, module discovery or filesystem fallback.
export function createExactBindingProgram(sourceTexts, ts = loadTypeScript()) {
  sourceTexts = new Map(sourceTexts);
  const sourceFiles = new Map([...sourceTexts].map(([file, text]) =>
    [file, parseSource(file, text, ts)]));
  const host = {
    getSourceFile: file => sourceFiles.get(file),
    getDefaultLibFileName: () => '', writeFile: () => {},
    getCurrentDirectory: () => '', getDirectories: () => [],
    fileExists: file => sourceFiles.has(file), readFile: file => sourceTexts.get(file),
    getCanonicalFileName: file => file, useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n'
  };
  const program = ts.createProgram([...sourceFiles.keys()].sort(), {
    allowJs: true, noLib: true, noResolve: true, types: [],
    target: ts.ScriptTarget.Latest, jsx: ts.JsxEmit.Preserve
  }, host);
  const checker = program.getTypeChecker();
  return { program, checker, sourceFiles };
}

// Coordinates locate the claimed declaration; compiler symbol/declaration
// identity (never spelling or lexical helper approval) proves the exact call.
export function resolveDirectIdentifierCallBinding(bindingProgram, call, target, importBinding, ts = loadTypeScript()) {
  const { program, checker, sourceFiles } = bindingProgram;
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return false;
  const callerSource = call.getSourceFile();
  if (program.getSourceFile(callerSource.fileName) !== callerSource || callerSource.parseDiagnostics.length) return false;
  const targetSource = sourceFiles.get(target.sourceAnchor?.file);
  if (!targetSource || targetSource.parseDiagnostics.length) return false;
  const declarations = [];
  for (const statement of targetSource.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) declarations.push(statement);
    if (ts.isVariableStatement(statement)) declarations.push(...statement.declarationList.declarations.filter(d =>
      ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))));
  }
  const matches = declarations.filter(d => {
    const coords = getNodeCoordinates(d.name, targetSource);
    return d.name.text === target.name && target.canonicalSymbol === target.name &&
      coords.line === target.sourceAnchor.line && coords.column === target.sourceAnchor.column;
  });
  if (matches.length !== 1) return false;
  const targetDeclaration = matches[0];
  const bindingDeclaration = importBinding || targetDeclaration;
  if (importBinding) {
    if (importBinding.getSourceFile() !== callerSource) return false;
    if (ts.isImportSpecifier(importBinding)) {
      if (!importBinding.name) return false;
    } else if (ts.isImportClause(importBinding)) {
      if (!importBinding.name) return false;
    } else {
      return false;
    }
    const requestedName = ts.isImportSpecifier(importBinding)
      ? (importBinding.propertyName || importBinding.name).text
      : 'default';
    const targetModuleSymbol = checker.getSymbolAtLocation(targetSource);
    if (!targetModuleSymbol) return false;
    const exports = checker.getExportsOfModule(targetModuleSymbol);
    const exportSymbol = exports.find(e => e.name === requestedName);
    if (!exportSymbol) return false;
    let resolvedExportSymbol = exportSymbol;
    if (exportSymbol.flags & ts.SymbolFlags.Alias) {
      resolvedExportSymbol = checker.getAliasedSymbol(exportSymbol);
    }
    if (!resolvedExportSymbol || !resolvedExportSymbol.declarations || resolvedExportSymbol.declarations.length !== 1) return false;
    if (resolvedExportSymbol.declarations[0] !== targetDeclaration) return false;
  } else if (targetSource !== callerSource) return false;
  const symbol = checker.getSymbolAtLocation(call.expression);
  const expected = checker.getSymbolAtLocation(bindingDeclaration.name);
  if (!symbol || symbol !== expected || symbol.declarations?.length !== 1 || symbol.declarations[0] !== bindingDeclaration) return false;
  // Also reject merged/duplicate target declarations, including JS globals.
  const targetSymbol = checker.getSymbolAtLocation(targetDeclaration.name);
  return targetSymbol?.declarations?.length === 1 && targetSymbol.declarations[0] === targetDeclaration;
}

export function loadTypeScript() {
  if (cachedTs) return cachedTs;
  try {
    const req = createRequire(import.meta.url);
    cachedTs = req('typescript');
    return cachedTs;
  } catch {}

  const candidates = [
    resolve(process.cwd(), 'packages/frontend-instrumenter/package.json'),
    resolve(process.cwd(), 'apps/demo-frontend/package.json')
  ];

  for (const cand of candidates) {
    if (existsSync(cand)) {
      try {
        const req = createRequire(cand);
        cachedTs = req('typescript');
        return cachedTs;
      } catch {}
    }
  }

  throw new JsTsAdapterError(
    JS_TS_ERROR_CODES.CONFIG_UNSUPPORTED,
    'TypeScript compiler API not found in workspace environment.'
  );
}
