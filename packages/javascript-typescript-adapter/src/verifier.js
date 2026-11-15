import { createHash } from 'node:crypto';
import { JAVASCRIPT_VERIFIER_DESCRIPTOR, TYPESCRIPT_VERIFIER_DESCRIPTOR } from './descriptors.js';
import { loadTypeScript, createExactBindingProgram, resolveDirectIdentifierCallBinding } from './compiler.js';
import { normalizePath, parseSource, getNodeCoordinates, isCallableBoundary, collectWrittenIdentifiers, isLexicallyShadowed } from './ast-utils.js';
import { scanNestImports, matchNestDecorator, extractNestRouteArgument, normalizeRoute, NEST_HTTP_METHODS } from './nestjs.js';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Resolves and normalizes the declared source universe from context.configuration.
 * Returns a Set of normalized canonical paths, or null if no declared file list is configured.
 * Duplicate or un-normalizable paths fail closed (returns empty Set).
 */
function getDeclaredUniverse(context) {
  const declaredFiles = context?.configuration?.sourceFiles || context?.configuration?.files;
  if (!Array.isArray(declaredFiles)) {
    return null;
  }
  const universe = new Set();
  for (const raw of declaredFiles) {
    try {
      const normalized = normalizePath(raw);
      if (universe.has(normalized)) {
        return new Set();
      }
      universe.add(normalized);
    } catch {
      return new Set();
    }
  }
  return universe;
}

/**
 * Checks whether a given file path belongs to the declared universe.
 * If universe is null (no universe declared), returns true.
 * If file is not a string or fails normalization, returns false.
 */
function isFileInUniverse(file, universe) {
  if (universe === null) return true;
  if (typeof file !== 'string') return false;
  try {
    const normalized = normalizePath(file);
    return universe.has(normalized);
  } catch {
    return false;
  }
}

/**
 * Resolve an import module specifier to an exact source file path.
 * Uses context.readSource to probe file existence deterministically.
 * Returns null if the specifier cannot be resolved.
 */
async function resolveImportTarget(containingFile, specifier, context) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const containingDir = containingFile.includes('/')
    ? containingFile.slice(0, containingFile.lastIndexOf('/'))
    : '';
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
    try {
      await context.readSource(candidate);
      return candidate;
    } catch {
      // File does not exist — try next candidate
    }
  }
  return null;
}

/**
 * Build a map of import bindings for a source file.
 * Each entry maps local name -> { targetFile, originalName }.
 * Independently resolves module specifiers to exact target files.
 */
async function buildImportMap(sourceFile, containingFile, ts, context) {
  const imports = new Map();
  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause) {
      if (stmt.importClause.isTypeOnly) continue;
      const spec = stmt.moduleSpecifier.text;
      const targetFile = await resolveImportTarget(containingFile, spec, context);
      if (!targetFile) continue;
      if (stmt.importClause.name) {
        imports.set(stmt.importClause.name.text, { targetFile, originalName: 'default', bindingDeclaration: stmt.importClause });
      }
      if (stmt.importClause.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
        for (const el of stmt.importClause.namedBindings.elements) {
          if (el.isTypeOnly) continue;
          const orig = (el.propertyName || el.name).text;
          const local = el.name.text;
          imports.set(local, { targetFile, originalName: orig, bindingDeclaration: el });
        }
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (decl.name && ts.isIdentifier(decl.name) && decl.initializer && ts.isCallExpression(decl.initializer)) {
          const call = decl.initializer;
          if (ts.isIdentifier(call.expression) && call.expression.text === 'require' &&
              call.arguments.length === 1 && ts.isStringLiteral(call.arguments[0])) {
            const spec = call.arguments[0].text;
            const targetFile = await resolveImportTarget(containingFile, spec, context);
            if (targetFile) {
              imports.set(decl.name.text, { targetFile, originalName: 'default', bindingDeclaration: decl });
            }
          }
        }
      }
    }
  }
  return imports;
}

/**
 * Verify 'contains' by checking exact AST ownership.
 *
 * For module->X: target must be a direct top-level declaration in that SourceFile.
 * For type->callable/member: target must be a direct class member of the exact
 * class identified by 'from' coordinates.
 *
 * Same-file alone is NOT containment proof.
 */
async function verifyContains(claim, context, descriptor, ts) {
  const from = claim.endpoints.from;
  const to = claim.endpoints.to;

  if (!from.sourceAnchor?.file || !to.sourceAnchor?.file) {
    return { verified: false, evidence: null };
  }

  const universe = getDeclaredUniverse(context);
  if (universe !== null) {
    if (!isFileInUniverse(from.sourceAnchor.file, universe) || !isFileInUniverse(to.sourceAnchor.file, universe)) {
      return { verified: false, evidence: null };
    }
  }

  let fromFile, toFile;
  try {
    fromFile = normalizePath(from.sourceAnchor.file);
    toFile = normalizePath(to.sourceAnchor.file);
  } catch {
    return { verified: false, evidence: null };
  }

  let containerBytes;
  try {
    containerBytes = await context.readSource(from.sourceAnchor.file);
  } catch {
    return { verified: false, evidence: null };
  }
  const containerSource = parseSource(fromFile, containerBytes.toString('utf8'), ts);

  if (from.nodeKind === 'module') {
    if (toFile !== fromFile) {
      return { verified: false, evidence: null };
    }
    if (from.sourceAnchor.line !== 1 || from.sourceAnchor.column !== 0) {
      return { verified: false, evidence: null };
    }

    let found = false;
    for (const stmt of containerSource.statements) {
      if (ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
        const coords = getNodeCoordinates(stmt.name || stmt, containerSource);
        if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
          found = true;
          break;
        }
      } else if (ts.isFunctionDeclaration(stmt)) {
        const coords = getNodeCoordinates(stmt.name || stmt, containerSource);
        if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
          found = true;
          break;
        }
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (decl.name && ts.isIdentifier(decl.name)) {
            const coords = getNodeCoordinates(decl.name, containerSource);
            if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
              found = true;
              break;
            }
          }
        }
        if (found) break;
      }

      // For endpoint nodes: NestJS decorator anchors on class methods
      if (ts.isClassDeclaration(stmt)) {
        for (const member of stmt.members) {
          if (ts.isMethodDeclaration(member)) {
            const methodDecs = ts.getDecorators ? ts.getDecorators(member) : member.decorators;
            if (methodDecs) {
              for (const dec of methodDecs) {
                const coords = getNodeCoordinates(dec, containerSource);
                if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
                  found = true;
                  break;
                }
              }
            }
            if (found) break;
          }
        }
      }
      if (found) break;
    }

    if (!found) {
      return { verified: false, evidence: null };
    }
    return {
      verified: true,
      evidence: {
        verifier: descriptor.verifierId,
        relationKind: 'contains',
        established: claim.candidateKey
      }
    };
  }

  if (from.nodeKind === 'type') {
    if (to.sourceAnchor.file !== from.sourceAnchor.file) {
      return { verified: false, evidence: null };
    }

    // Find the exact class at from's coordinates
    let containerClass = null;
    for (const stmt of containerSource.statements) {
      if (ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
        const coords = getNodeCoordinates(stmt.name || stmt, containerSource);
        if (coords.line === from.sourceAnchor.line && coords.column === from.sourceAnchor.column) {
          containerClass = stmt;
          break;
        }
      }
    }

    if (!containerClass) {
      return { verified: false, evidence: null };
    }

    // Verify target is a direct member of this exact class
    let found = false;
    if (containerClass.members) {
      for (const member of containerClass.members) {
        if (ts.isMethodDeclaration(member)) {
          const coords = getNodeCoordinates(member.name || member, containerSource);
          if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
            found = true;
            break;
          }
        } else if (ts.isConstructorDeclaration(member)) {
          const coords = getNodeCoordinates(member, containerSource);
          if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
            found = true;
            break;
          }
        } else if (ts.isPropertyDeclaration(member)) {
          const coords = getNodeCoordinates(member.name || member, containerSource);
          if (coords.line === to.sourceAnchor.line && coords.column === to.sourceAnchor.column) {
            found = true;
            break;
          }
        }
      }
    }

    if (!found) {
      return { verified: false, evidence: null };
    }
    return {
      verified: true,
      evidence: {
        verifier: descriptor.verifierId,
        relationKind: 'contains',
        established: claim.candidateKey
      }
    };
  }

  return { verified: false, evidence: null };
}

/**
 * Verify 'routes_to' by reconstructing the exact NestJS decorator chain.
 *
 * Must prove: the exact endpoint (HTTP method + route from @Controller + @Get/etc)
 * maps to the exact decorated method matching to's coordinates.
 *
 * Same-file alone is NOT route-handler proof.
 */
async function verifyRoutesTo(claim, context, descriptor, ts) {
  const from = claim.endpoints.from;
  const to = claim.endpoints.to;

  if (from.nodeKind !== 'endpoint' || to.nodeKind !== 'callable') {
    return { verified: false, evidence: null };
  }
  if (!from.sourceAnchor?.file || !to.sourceAnchor?.file) {
    return { verified: false, evidence: null };
  }
  if (from.sourceAnchor.file !== to.sourceAnchor.file) {
    return { verified: false, evidence: null };
  }

  let bytes;
  try {
    bytes = await context.readSource(from.sourceAnchor.file);
  } catch {
    return { verified: false, evidence: null };
  }
  const sourceFile = parseSource(from.sourceAnchor.file, bytes.toString('utf8'), ts);

  const nestContext = scanNestImports(sourceFile, ts);
  if (!nestContext.isNestUsed) {
    return { verified: false, evidence: null };
  }

  let found = false;
  for (const stmt of sourceFile.statements) {
    if (!ts.isClassDeclaration(stmt)) continue;

    let controllerPrefix = '';
    let isController = false;
    const classDecs = ts.getDecorators ? ts.getDecorators(stmt) : stmt.decorators;
    if (classDecs) {
      for (const dec of classDecs) {
        const matched = matchNestDecorator(dec, ['Controller'], nestContext, ts);
        if (matched.matched) {
          const res = extractNestRouteArgument(matched.callNode, ts);
          if (res.isStatic) {
            isController = true;
            controllerPrefix = res.path;
          }
        }
      }
    }
    if (!isController) continue;

    for (const member of stmt.members) {
      if (!ts.isMethodDeclaration(member)) continue;

      // Verify this method's coordinates match the target callable
      const methodCoords = getNodeCoordinates(member.name || member, sourceFile);
      if (methodCoords.line !== to.sourceAnchor.line || methodCoords.column !== to.sourceAnchor.column) {
        continue;
      }

      // This is the target method — now check it has the matching HTTP decorator
      const methodDecs = ts.getDecorators ? ts.getDecorators(member) : member.decorators;
      if (!methodDecs) continue;

      for (const dec of methodDecs) {
        const matched = matchNestDecorator(dec, NEST_HTTP_METHODS, nestContext, ts);
        if (!matched.matched) continue;

        const res = extractNestRouteArgument(matched.callNode, ts);
        if (!res.isStatic) continue;

        const httpMethod = matched.canonicalName.toUpperCase();
        const fullRoute = normalizeRoute(controllerPrefix, res.path);

        // Verify: decorator position matches endpoint's source anchor
        const decCoords = getNodeCoordinates(matched.decoratorNode || member, sourceFile);
        if (decCoords.line !== from.sourceAnchor.line || decCoords.column !== from.sourceAnchor.column) {
          continue;
        }

        // All positions confirmed: this endpoint routes to this method
        found = true;
        break;
      }
      if (found) break;
    }
    if (found) break;
  }

  if (!found) {
    return { verified: false, evidence: null };
  }
  return {
    verified: true,
    evidence: {
      verifier: descriptor.verifierId,
      relationKind: 'routes_to',
      established: claim.candidateKey
    }
  };
}

/**
 * Verify 'calls' with exact semantic identity resolution.
 *
 * Three sub-cases:
 * 1. this.field.method() — DI chain: resolve field type through imports
 * 2. identifier() — imported or local function call
 * 3. obj.method() — CommonJS require().method
 *
 * All must verify target's sourceAnchor.file matches the independently
 * resolved target file. Name equality alone is NOT proof.
 */
async function verifyCalls(claim, context, descriptor, ts) {
  const from = claim.endpoints.from;
  const to = claim.endpoints.to;

  if (from.nodeKind !== 'callable' || to.nodeKind !== 'callable') {
    return { verified: false, evidence: null };
  }

  const callerFile = from.sourceAnchor?.file;
  const calleeFile = to.sourceAnchor?.file;
  if (!callerFile || !calleeFile) return { verified: false, evidence: null };

  const universe = getDeclaredUniverse(context);
  if (!universe || !universe.size || !isFileInUniverse(callerFile, universe) || !isFileInUniverse(calleeFile, universe)) {
    return { verified: false, evidence: null };
  }

  let callerBytes, bindingProgram, normCallerFile;
  try {
    normCallerFile = normalizePath(callerFile);
    const rawFiles = context.configuration?.sourceFiles || context.configuration?.files;
    if (!Array.isArray(rawFiles) || !rawFiles.length) return { verified: false, evidence: null };
    const normalizedFiles = [];
    for (const f of rawFiles) {
      normalizedFiles.push(normalizePath(f));
    }
    if (new Set(normalizedFiles).size !== normalizedFiles.length) return { verified: false, evidence: null };
    const bytesByFile = new Map();
    for (let i = 0; i < rawFiles.length; i++) {
      const rawFile = rawFiles[i];
      const normFile = normalizedFiles[i];
      let bytes;
      try {
        bytes = await context.readSource(rawFile);
      } catch (err) {
        if (normFile !== rawFile) {
          bytes = await context.readSource(normFile);
        } else {
          throw err;
        }
      }
      bytesByFile.set(normFile, bytes);
    }
    bindingProgram = createExactBindingProgram(new Map([...bytesByFile].map(([file, bytes]) => [file, bytes.toString('utf8')])), ts);
    // Import/target reads can only see this exact snapshot, never probe ambient files.
    context = { ...context, readSource: async file => {
      if (!isFileInUniverse(file, universe)) {
        throw new Error('Source outside exact universe.');
      }
      const norm = normalizePath(file);
      if (!bytesByFile.has(norm)) throw new Error('Source outside exact universe.');
      return bytesByFile.get(norm);
    } };
    callerBytes = await context.readSource(callerFile);
  } catch {
    return { verified: false, evidence: null };
  }
  const callerSource = bindingProgram.sourceFiles.get(normCallerFile);
  if (!callerSource) return { verified: false, evidence: null };
  const callerSha256 = sha256(callerBytes);
  if (context.git?.isClean !== true || from.sourceAnchor.sourceSha256 !== callerSha256 ||
      from.sourceAnchor.commitHash !== context.git.commitHash) return { verified: false, evidence: null };
  const exactCalls = (claim.evidence || []).filter(e => e.proof === 'EXACT_CALL');
  if (!exactCalls.length || exactCalls.some(e =>
    !e.sourceAnchor?.file || normalizePath(e.sourceAnchor.file) !== normCallerFile ||
    e.sourceAnchor?.sourceSha256 !== callerSha256 ||
    e.sourceAnchor?.commitHash !== context.git.commitHash)) return { verified: false, evidence: null };
  const written = collectWrittenIdentifiers(callerSource, ts);

  // Build import map with exact file resolution
  const fileImports = await buildImportMap(callerSource, normCallerFile, ts, context);

  // Find caller body and class field types
  let callerBody = null;
  let callerClassFieldTypes = new Map();

  for (const stmt of callerSource.statements) {
    if (ts.isClassDeclaration(stmt)) {
      const fieldMap = new Map();
      for (const member of stmt.members) {
        if (ts.isConstructorDeclaration(member)) {
          for (const param of member.parameters) {
            if (param.name && ts.isIdentifier(param.name) && param.type &&
                ts.isTypeReferenceNode(param.type) && ts.isIdentifier(param.type.typeName)) {
              fieldMap.set(param.name.text, param.type.typeName.text);
            }
          }
        } else if (ts.isPropertyDeclaration(member)) {
          if (member.name && ts.isIdentifier(member.name) && member.type &&
              ts.isTypeReferenceNode(member.type) && ts.isIdentifier(member.type.typeName)) {
            fieldMap.set(member.name.text, member.type.typeName.text);
          }
        }
      }
      for (const member of stmt.members) {
        if (ts.isConstructorDeclaration(member)) {
          const coords = getNodeCoordinates(member, callerSource);
          if (coords.line === from.sourceAnchor.line && coords.column === from.sourceAnchor.column) {
            callerBody = member.body;
            callerClassFieldTypes = fieldMap;
            break;
          }
        } else if (ts.isMethodDeclaration(member)) {
          const coords = getNodeCoordinates(member.name || member, callerSource);
          if (coords.line === from.sourceAnchor.line && coords.column === from.sourceAnchor.column) {
            callerBody = member.body;
            callerClassFieldTypes = fieldMap;
            break;
          }
        }
      }
    } else if (ts.isFunctionDeclaration(stmt)) {
      const coords = getNodeCoordinates(stmt.name || stmt, callerSource);
      if (coords.line === from.sourceAnchor.line && coords.column === from.sourceAnchor.column) {
        callerBody = stmt.body;
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (decl.name && ts.isIdentifier(decl.name) && decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          const coords = getNodeCoordinates(decl.name, callerSource);
          if (coords.line === from.sourceAnchor.line && coords.column === from.sourceAnchor.column) {
            callerBody = decl.initializer.body;
          }
        }
      }
    }
    if (callerBody) break;
  }

  if (!callerBody) {
    return { verified: false, evidence: null };
  }

  const targetFile = to.sourceAnchor?.file;
  const targetName = to.name;

  if (!targetFile || !targetName) return { verified: false, evidence: null };
  let normTargetFile;
  try {
    normTargetFile = normalizePath(targetFile);
  } catch {
    return { verified: false, evidence: null };
  }
  // Re-read target source independently, including imported mutable bindings.
  let targetWritten;
  try {
    const bytes = await context.readSource(targetFile);
    if (sha256(bytes) !== to.sourceAnchor.sourceSha256 ||
        to.sourceAnchor.commitHash !== context.git.commitHash) return { verified: false, evidence: null };
    targetWritten = collectWrittenIdentifiers(parseSource(normTargetFile, bytes.toString('utf8'), ts), ts);
  } catch { return { verified: false, evidence: null }; }

  let callFound = false;

  const checkCall = (node) => {
    if (callFound) return;
    if (isCallableBoundary(node, ts)) return;

    if (ts.isCallExpression(node)) {
      const coords = getNodeCoordinates(node, callerSource);
      if (exactCalls.some(e => e.sourceAnchor.line !== coords.line ||
          e.sourceAnchor.column !== coords.column)) {
        ts.forEachChild(node, checkCall);
        return;
      }
      const expr = node.expression;

      // Case 1: this.field.method() — DI / property access chain
      if (ts.isPropertyAccessExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
        const inner = expr.expression;
        if (inner.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(inner.name)) {
          const fieldName = inner.name.text;
          const methodName = expr.name.text;
          const declaredTypeName = callerClassFieldTypes.get(fieldName);

          if (declaredTypeName && methodName === targetName) {
            // Resolve the declared type through imports to exact source file
            const typeImport = fileImports.get(declaredTypeName);
            if (typeImport) {
              // Imported type: target must be in the imported file
              if (normalizePath(typeImport.targetFile) === normTargetFile &&
                  to.canonicalSymbol === typeImport.originalName + '.' + methodName) {
                callFound = true;
                return;
              }
            } else {
              // Local type: target must be in the caller's file
              if (normCallerFile === normTargetFile &&
                  to.canonicalSymbol === declaredTypeName + '.' + methodName) {
                callFound = true;
                return;
              }
            }
          }
        }
      }

      // Case 2: Direct identifier call — imported or local
      if (ts.isIdentifier(expr)) {
        const fnName = expr.text;
        const imp = fileImports.get(fnName);
        if (written.has(fnName) || targetWritten.has(targetName)) return;
        if (isLexicallyShadowed(expr, fnName, ts)) {
          return;
        }

        const mappingMatches = imp
          ? normalizePath(imp.targetFile) === normTargetFile
          : normCallerFile === normTargetFile;
        if (mappingMatches && resolveDirectIdentifierCallBinding(bindingProgram, node, to, imp?.bindingDeclaration, ts)) {
          callFound = true;
          return;
        }
      }

      // Case 3: obj.method() — CommonJS require variable property access
      if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
        const objName = expr.expression.text;
        if (isLexicallyShadowed(expr.expression, objName, ts)) {
          return;
        }
        const methodName = expr.name.text;
        const imp = fileImports.get(objName);
        if (imp && normalizePath(imp.targetFile) === normTargetFile && methodName === targetName) {
          callFound = true;
          return;
        }
      }
    }
    ts.forEachChild(node, checkCall);
  };

  ts.forEachChild(callerBody, checkCall);

  if (callFound) {
    return {
      verified: true,
      evidence: {
        verifier: descriptor.verifierId,
        relationKind: 'calls',
        established: claim.candidateKey
      }
    };
  }
  return { verified: false, evidence: null };
}

export function createVerifierForDescriptor(descriptor) {
  return Object.freeze({
    descriptor,
    async verifyClaim(request, context) {
      const ts = loadTypeScript();
      const claim = request.claim;

      if (claim.languageId !== descriptor.languageId) {
        return { verified: false, evidence: null };
      }

      const universe = getDeclaredUniverse(context);
      if (universe !== null) {
        const checkAnchor = (a) => a && typeof a.file === 'string' && !isFileInUniverse(a.file, universe);
        if (checkAnchor(claim.sourceAnchor)) return { verified: false, evidence: null };
        if (checkAnchor(claim.endpoints?.from?.sourceAnchor)) return { verified: false, evidence: null };
        if (checkAnchor(claim.endpoints?.to?.sourceAnchor)) return { verified: false, evidence: null };
        if (Array.isArray(claim.evidence) && claim.evidence.some(e => checkAnchor(e.sourceAnchor))) {
          return { verified: false, evidence: null };
        }
      }

      if (claim.candidateType === 'NODE') {
        if (!descriptor.nodeKinds.includes(claim.nodeKind)) {
          return { verified: false, evidence: null };
        }
        const anchor = claim.sourceAnchor;
        if (!anchor || !anchor.file || typeof anchor.line !== 'number' || typeof anchor.column !== 'number') {
          return { verified: false, evidence: null };
        }

        let bytes;
        try {
          bytes = await context.readSource(anchor.file);
        } catch {
          return { verified: false, evidence: null };
        }
        if (sha256(bytes) !== anchor.sourceSha256 || context.git?.isClean !== true ||
            anchor.commitHash !== context.git.commitHash) {
          return { verified: false, evidence: null };
        }

        const sourceText = bytes.toString('utf8');
        let normFile;
        try {
          normFile = normalizePath(anchor.file);
        } catch {
          return { verified: false, evidence: null };
        }
        const sourceFile = parseSource(normFile, sourceText, ts);

        if (claim.nodeKind === 'module') {
          if (anchor.line === 1 && anchor.column === 0 && claim.name === anchor.file &&
              claim.canonicalSymbol === anchor.file) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                nodeKind: 'module',
                established: claim.candidateKey
              }
            };
          }
          return { verified: false, evidence: null };
        }

        if (claim.nodeKind === 'type') {
          let found = false;
          for (const stmt of sourceFile.statements) {
            if (ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
              const coords = getNodeCoordinates(stmt.name || stmt, sourceFile);
              if (coords.line === anchor.line && coords.column === anchor.column) {
                const name = stmt.name?.text;
                if (name === claim.name && claim.canonicalSymbol === name) {
                  found = true;
                  break;
                }
              }
            }
          }
          if (found) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                nodeKind: 'type',
                established: claim.candidateKey
              }
            };
          }
          return { verified: false, evidence: null };
        }

        if (claim.nodeKind === 'callable') {
          let found = false;
          for (const stmt of sourceFile.statements) {
            if (ts.isFunctionDeclaration(stmt)) {
              const coords = getNodeCoordinates(stmt.name || stmt, sourceFile);
              if (coords.line === anchor.line && coords.column === anchor.column) {
                if (stmt.name?.text === claim.name && claim.canonicalSymbol === stmt.name?.text) {
                  found = true;
                  break;
                }
              }
            } else if (ts.isClassDeclaration(stmt)) {
              const className = stmt.name?.text;
              for (const member of stmt.members) {
                if (ts.isMethodDeclaration(member)) {
                  const coords = getNodeCoordinates(member.name || member, sourceFile);
                  if (coords.line === anchor.line && coords.column === anchor.column) {
                    const mName = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : null;
                    if (mName === claim.name && claim.canonicalSymbol === className + '.' + mName) {
                      found = true;
                      break;
                    }
                  }
                } else if (ts.isConstructorDeclaration(member)) {
                  const coords = getNodeCoordinates(member, sourceFile);
                  if (coords.line === anchor.line && coords.column === anchor.column) {
                    if (claim.name === 'constructor' && claim.canonicalSymbol === className + '.constructor') {
                      found = true;
                      break;
                    }
                  }
                }
              }
            } else if (ts.isVariableStatement(stmt)) {
              for (const decl of stmt.declarationList.declarations) {
                if (decl.name && ts.isIdentifier(decl.name) && decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
                  const coords = getNodeCoordinates(decl.name, sourceFile);
                  if (coords.line === anchor.line && coords.column === anchor.column) {
                    if (decl.name.text === claim.name && claim.canonicalSymbol === decl.name.text) {
                      found = true;
                      break;
                    }
                  }
                }
              }
            }
            if (found) break;
          }
          if (found) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                nodeKind: 'callable',
                established: claim.candidateKey
              }
            };
          }
          return { verified: false, evidence: null };
        }
        if (claim.nodeKind === 'member') {
          let found = false;
          for (const stmt of sourceFile.statements) {
            if (ts.isClassDeclaration(stmt)) {
              const className = stmt.name?.text;
              for (const member of stmt.members) {
                if (ts.isPropertyDeclaration(member)) {
                  const coords = getNodeCoordinates(member.name || member, sourceFile);
                  if (coords.line === anchor.line && coords.column === anchor.column) {
                    const pName = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : null;
                    if (pName === claim.name && claim.canonicalSymbol === className + '.' + pName) {
                      found = true;
                      break;
                    }
                  }
                }
              }
            }
            if (found) break;
          }
          if (found) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                nodeKind: 'member',
                established: claim.candidateKey
              }
            };
          }
          return { verified: false, evidence: null };
        }

        if (claim.nodeKind === 'endpoint') {
          const nestContext = scanNestImports(sourceFile, ts);
          if (!nestContext.isNestUsed) {
            return { verified: false, evidence: null };
          }

          let found = false;
          for (const stmt of sourceFile.statements) {
            if (ts.isClassDeclaration(stmt)) {
              let controllerPrefix = '';
              let isController = false;
              const classDecs = ts.getDecorators ? ts.getDecorators(stmt) : stmt.decorators;
              if (classDecs) {
                for (const dec of classDecs) {
                  const matched = matchNestDecorator(dec, ['Controller'], nestContext, ts);
                  if (matched.matched) {
                    const res = extractNestRouteArgument(matched.callNode, ts);
                    if (res.isStatic) {
                      isController = true;
                      controllerPrefix = res.path;
                    }
                  }
                }
              }
              if (!isController) continue;

              for (const member of stmt.members) {
                if (ts.isMethodDeclaration(member)) {
                  const methodDecs = ts.getDecorators ? ts.getDecorators(member) : member.decorators;
                  if (methodDecs) {
                    for (const dec of methodDecs) {
                      const matched = matchNestDecorator(dec, NEST_HTTP_METHODS, nestContext, ts);
                      if (matched.matched) {
                        const coords = getNodeCoordinates(matched.decoratorNode || member, sourceFile);
                        if (coords.line === anchor.line && coords.column === anchor.column) {
                          const res = extractNestRouteArgument(matched.callNode, ts);
                          if (res.isStatic) {
                            const expectedMethod = matched.canonicalName.toUpperCase();
                            const expectedRoute = normalizeRoute(controllerPrefix, res.path);
                            if (claim.metadata?.httpMethod === expectedMethod && claim.metadata?.route === expectedRoute) {
                              found = true;
                              break;
                            }
                          }
                        }
                      }
                    }
                  }
                }
                if (found) break;
              }
            }
            if (found) break;
          }
          if (found) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                nodeKind: 'endpoint',
                established: claim.candidateKey
              }
            };
          }
          return { verified: false, evidence: null };
        }

        return { verified: false, evidence: null };
      }

      if (claim.candidateType === 'RELATION') {
        if (!descriptor.relationKinds.includes(claim.relationKind)) {
          return { verified: false, evidence: null };
        }
        const from = claim.endpoints?.from;
        const to = claim.endpoints?.to;
        if (!from || !to) {
          return { verified: false, evidence: null };
        }

        if (claim.relationKind === 'contains') {
          return verifyContains(claim, context, descriptor, ts);
        }

        if (claim.relationKind === 'routes_to') {
          return verifyRoutesTo(claim, context, descriptor, ts);
        }

        if (claim.relationKind === 'calls') {
          return verifyCalls(claim, context, descriptor, ts);
        }

        return { verified: false, evidence: null };
      }

      return { verified: false, evidence: null };
    }
  });
}

export function createJavaScriptVerifier() {
  return createVerifierForDescriptor(JAVASCRIPT_VERIFIER_DESCRIPTOR);
}

export function createTypeScriptVerifier() {
  return createVerifierForDescriptor(TYPESCRIPT_VERIFIER_DESCRIPTOR);
}
