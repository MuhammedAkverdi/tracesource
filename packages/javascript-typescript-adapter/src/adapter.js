import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { JAVASCRIPT_ADAPTER_DESCRIPTOR, TYPESCRIPT_ADAPTER_DESCRIPTOR } from './descriptors.js';
import { loadTypeScript, createExactBindingProgram, resolveDirectIdentifierCallBinding } from './compiler.js';
import { normalizePath, getNodeCoordinates, resolveRelativeSpecifier, sanitizeCandidateKey, isCallableBoundary, collectWrittenIdentifiers, isLexicallyShadowed } from './ast-utils.js';
import { scanNestImports, matchNestDecorator, extractNestRouteArgument, normalizeRoute, NEST_HTTP_METHODS } from './nestjs.js';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.git', '.trace', '.trace-autopilot', '.tmp', 'test-results']);

function discoverFilesOnDisk(dir, extensions, rootDir = dir) {
  const results = [];
  try {
    const entries = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en'));
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry)) continue;
      const fullPath = join(dir, entry);
      const st = statSync(fullPath);
      if (st.isDirectory()) {
        results.push(...discoverFilesOnDisk(fullPath, extensions, rootDir));
      } else if (st.isFile()) {
        const lower = entry.toLowerCase();
        if (extensions.some((ext) => lower.endsWith(ext))) {
          const rel = normalizePath(fullPath.slice(rootDir.length + (rootDir.endsWith('/') || rootDir.endsWith('\\') ? 0 : 1)));
          results.push(rel);
        }
      }
    }
  } catch {}
  return results;
}

export function createAdapterForDescriptor(descriptor) {
  return Object.freeze({
    descriptor,
    async analyze(context) {
      const ts = loadTypeScript();
      const extensions = descriptor.sourceExtensions;
      let sourceFiles = [];

      if (context.configuration?.sourceFiles || context.configuration?.files) {
        const configFiles = context.configuration.sourceFiles || context.configuration.files;
        for (const f of configFiles) {
          const norm = normalizePath(f);
          const lower = norm.toLowerCase();
          if (extensions.some((ext) => lower.endsWith(ext))) {
            sourceFiles.push(norm);
          }
        }
      } else {
        const root = context.repositoryRootIdentity === '.' ? process.cwd() : context.repositoryRootIdentity;
        sourceFiles = discoverFilesOnDisk(root, extensions);
      }

      sourceFiles = [...new Set(sourceFiles)].sort((a, b) => a.localeCompare(b, 'en'));
      const knownFilesSet = new Set(sourceFiles);
      const commitHash = context.git.commitHash;

      const nodes = [];
      const relations = [];
      const fileAstMap = new Map();
      const classInfoMap = new Map();
      const callableNodesMap = new Map();

      const sourceBytes = new Map();
      for (const file of sourceFiles) sourceBytes.set(file, await context.readSource(file));
      const bindingProgram = createExactBindingProgram(new Map([...sourceBytes].map(([file, bytes]) => [file, bytes.toString('utf8')])), ts);
      for (const file of sourceFiles) {
        const bytes = sourceBytes.get(file);
        const sourceSha256 = sha256(bytes);
        const sourceFile = bindingProgram.sourceFiles.get(file);
        const nestContext = scanNestImports(sourceFile, ts);
        fileAstMap.set(file, { sourceFile, sourceSha256, nestContext, written: collectWrittenIdentifiers(sourceFile, ts) });

        const moduleKey = sanitizeCandidateKey('module:' + file);
        const moduleAnchor = { file, line: 1, column: 0, sourceSha256, commitHash };
        nodes.push({
          candidateKey: moduleKey,
          candidateType: 'NODE',
          languageId: descriptor.languageId,
          nodeKind: 'module',
          name: file,
          canonicalSymbol: file,
          sourceAnchor: moduleAnchor,
          verificationState: 'CONFIRMED',
          evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: moduleAnchor }]
        });
        for (const statement of sourceFile.statements) {
          if (ts.isClassDeclaration(statement)) {
            const className = statement.name?.text || 'AnonymousClass';
            const classCoords = getNodeCoordinates(statement.name || statement, sourceFile);
            const classAnchor = { file, line: classCoords.line, column: classCoords.column, sourceSha256, commitHash };
            const classKey = sanitizeCandidateKey('type:' + file + ':' + className);

            nodes.push({
              candidateKey: classKey,
              candidateType: 'NODE',
              languageId: descriptor.languageId,
              nodeKind: 'type',
              name: className,
              canonicalSymbol: className,
              sourceAnchor: classAnchor,
              verificationState: 'CONFIRMED',
              evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: classAnchor }]
            });

            relations.push({
              candidateKey: sanitizeCandidateKey('contains:' + moduleKey + ':' + classKey),
              candidateType: 'RELATION',
              languageId: descriptor.languageId,
              relationKind: 'contains',
              from: moduleKey,
              to: classKey,
              verificationState: 'CONFIRMED',
              evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: classAnchor, proof: 'AST_CONTAINS' }]
            });

            let isNestController = false;
            let controllerPrefix = '';
            const classDecorators = ts.getDecorators ? ts.getDecorators(statement) : statement.decorators;
            if (classDecorators && nestContext.isNestUsed) {
              for (const dec of classDecorators) {
                const matched = matchNestDecorator(dec, ['Controller'], nestContext, ts);
                if (matched.matched) {
                  const prefixRes = extractNestRouteArgument(matched.callNode, ts);
                  if (prefixRes.isStatic) {
                    isNestController = true;
                    controllerPrefix = prefixRes.path;
                  }
                }
              }
            }

            const fieldTypes = new Map();
            const classMethods = new Set();
            classInfoMap.set(className, { className, file, classKey, fieldTypes, methods: classMethods });
            classInfoMap.set(file + '#' + className, { className, file, classKey, fieldTypes, methods: classMethods });

            for (const member of statement.members) {
              if (ts.isConstructorDeclaration(member)) {
                const constrCoords = getNodeCoordinates(member, sourceFile);
                const constrAnchor = { file, line: constrCoords.line, column: constrCoords.column, sourceSha256, commitHash };
                const constrKey = sanitizeCandidateKey('callable:' + file + ':' + className + '.constructor');

                const constrNode = {
                  candidateKey: constrKey,
                  candidateType: 'NODE',
                  languageId: descriptor.languageId,
                  nodeKind: 'callable',
                  name: 'constructor',
                  canonicalSymbol: className + '.constructor',
                  sourceAnchor: constrAnchor,
                  verificationState: 'CONFIRMED',
                  evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: constrAnchor }]
                };
                nodes.push(constrNode);
                callableNodesMap.set(constrKey, constrNode);

                relations.push({
                  candidateKey: sanitizeCandidateKey('contains:' + classKey + ':' + constrKey),
                  candidateType: 'RELATION',
                  languageId: descriptor.languageId,
                  relationKind: 'contains',
                  from: classKey,
                  to: constrKey,
                  verificationState: 'CONFIRMED',
                  evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: constrAnchor, proof: 'AST_CONTAINS' }]
                });

                for (const param of member.parameters) {
                  const paramName = param.name && ts.isIdentifier(param.name) ? param.name.text : null;
                  let typeName = null;
                  if (param.type && ts.isTypeReferenceNode(param.type) && ts.isIdentifier(param.type.typeName)) {
                    typeName = param.type.typeName.text;
                  }
                  if (paramName && typeName) {
                    fieldTypes.set(paramName, typeName);
                  }
                }
              } else if (ts.isPropertyDeclaration(member)) {
                const propName = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : null;
                if (propName) {
                  const propCoords = getNodeCoordinates(member.name || member, sourceFile);
                  const propAnchor = { file, line: propCoords.line, column: propCoords.column, sourceSha256, commitHash };
                  const propKey = sanitizeCandidateKey('member:' + file + ':' + className + '.' + propName);

                  nodes.push({
                    candidateKey: propKey,
                    candidateType: 'NODE',
                    languageId: descriptor.languageId,
                    nodeKind: 'member',
                    name: propName,
                    canonicalSymbol: className + '.' + propName,
                    sourceAnchor: propAnchor,
                    verificationState: 'CONFIRMED',
                    evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: propAnchor }]
                  });

                  relations.push({
                    candidateKey: sanitizeCandidateKey('contains:' + classKey + ':' + propKey),
                    candidateType: 'RELATION',
                    languageId: descriptor.languageId,
                    relationKind: 'contains',
                    from: classKey,
                    to: propKey,
                    verificationState: 'CONFIRMED',
                    evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: propAnchor, proof: 'AST_CONTAINS' }]
                  });

                  if (member.type && ts.isTypeReferenceNode(member.type) && ts.isIdentifier(member.type.typeName)) {
                    fieldTypes.set(propName, member.type.typeName.text);
                  }
                }
              }
              else if (ts.isMethodDeclaration(member)) {
                const methodName = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : null;
                if (methodName) {
                  classMethods.add(methodName);
                  const methodCoords = getNodeCoordinates(member.name || member, sourceFile);
                  const methodAnchor = { file, line: methodCoords.line, column: methodCoords.column, sourceSha256, commitHash };
                  const methodKey = sanitizeCandidateKey('callable:' + file + ':' + className + '.' + methodName);

                  const methodNode = {
                    candidateKey: methodKey,
                    candidateType: 'NODE',
                    languageId: descriptor.languageId,
                    nodeKind: 'callable',
                    name: methodName,
                    canonicalSymbol: className + '.' + methodName,
                    sourceAnchor: methodAnchor,
                    verificationState: 'CONFIRMED',
                    evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: methodAnchor }]
                  };
                  nodes.push(methodNode);
                  callableNodesMap.set(methodKey, methodNode);

                  relations.push({
                    candidateKey: sanitizeCandidateKey('contains:' + classKey + ':' + methodKey),
                    candidateType: 'RELATION',
                    languageId: descriptor.languageId,
                    relationKind: 'contains',
                    from: classKey,
                    to: methodKey,
                    verificationState: 'CONFIRMED',
                    evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: methodAnchor, proof: 'AST_CONTAINS' }]
                  });

                  if (isNestController) {
                    const methodDecorators = ts.getDecorators ? ts.getDecorators(member) : member.decorators;
                    if (methodDecorators) {
                      for (const dec of methodDecorators) {
                        const matched = matchNestDecorator(dec, NEST_HTTP_METHODS, nestContext, ts);
                        if (matched.matched) {
                          const routeArgRes = extractNestRouteArgument(matched.callNode, ts);
                          if (routeArgRes.isStatic) {
                            const httpMethod = matched.canonicalName.toUpperCase();
                            const fullRoute = normalizeRoute(controllerPrefix, routeArgRes.path);
                            const decCoords = getNodeCoordinates(matched.decoratorNode || member, sourceFile);
                            const decAnchor = { file, line: decCoords.line, column: decCoords.column, sourceSha256, commitHash };
                            const endpointKey = sanitizeCandidateKey('endpoint:' + file + ':' + httpMethod + ':' + fullRoute);

                            nodes.push({
                              candidateKey: endpointKey,
                              candidateType: 'NODE',
                              languageId: descriptor.languageId,
                              nodeKind: 'endpoint',
                              name: httpMethod + ' ' + fullRoute,
                              canonicalSymbol: className + '.' + methodName + ' [' + httpMethod + ' ' + fullRoute + ']',
                              sourceAnchor: decAnchor,
                              verificationState: 'CONFIRMED',
                              evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: decAnchor }],
                              metadata: { httpMethod, route: fullRoute, controllerClass: className, handlerMethod: methodName }
                            });

                            relations.push({
                              candidateKey: sanitizeCandidateKey('routes_to:' + endpointKey + ':' + methodKey),
                              candidateType: 'RELATION',
                              languageId: descriptor.languageId,
                              relationKind: 'routes_to',
                              from: endpointKey,
                              to: methodKey,
                              verificationState: 'CONFIRMED',
                              evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: decAnchor, proof: 'NESTJS_ROUTE_MAPPING' }],
                              metadata: { httpMethod, route: fullRoute }
                            });

                            relations.push({
                              candidateKey: sanitizeCandidateKey('contains:' + moduleKey + ':' + endpointKey),
                              candidateType: 'RELATION',
                              languageId: descriptor.languageId,
                              relationKind: 'contains',
                              from: moduleKey,
                              to: endpointKey,
                              verificationState: 'CONFIRMED',
                              evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: decAnchor, proof: 'AST_CONTAINS' }]
                            });
                          }
                        }
                      }
                    }
                  }

                }
              }
            }
          } else if (ts.isFunctionDeclaration(statement) && statement.name) {
            const funcName = statement.name.text;
            const funcCoords = getNodeCoordinates(statement.name, sourceFile);
            const funcAnchor = { file, line: funcCoords.line, column: funcCoords.column, sourceSha256, commitHash };
            const funcKey = sanitizeCandidateKey('callable:' + file + ':' + funcName);

            const funcNode = {
              candidateKey: funcKey,
              candidateType: 'NODE',
              languageId: descriptor.languageId,
              nodeKind: 'callable',
              name: funcName,
              canonicalSymbol: funcName,
              sourceAnchor: funcAnchor,
              verificationState: 'CONFIRMED',
              evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: funcAnchor }]
            };
            nodes.push(funcNode);
            callableNodesMap.set(funcKey, funcNode);

            relations.push({
              candidateKey: sanitizeCandidateKey('contains:' + moduleKey + ':' + funcKey),
              candidateType: 'RELATION',
              languageId: descriptor.languageId,
              relationKind: 'contains',
              from: moduleKey,
              to: funcKey,
              verificationState: 'CONFIRMED',
              evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: funcAnchor, proof: 'AST_CONTAINS' }]
            });
          } else if (ts.isVariableStatement(statement)) {
            for (const decl of statement.declarationList.declarations) {
              if (decl.name && ts.isIdentifier(decl.name) && decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
                const varName = decl.name.text;
                const varCoords = getNodeCoordinates(decl.name, sourceFile);
                const varAnchor = { file, line: varCoords.line, column: varCoords.column, sourceSha256, commitHash };
                const varKey = sanitizeCandidateKey('callable:' + file + ':' + varName);

                const varNode = {
                  candidateKey: varKey,
                  candidateType: 'NODE',
                  languageId: descriptor.languageId,
                  nodeKind: 'callable',
                  name: varName,
                  canonicalSymbol: varName,
                  sourceAnchor: varAnchor,
                  verificationState: 'CONFIRMED',
                  evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: varAnchor }]
                };
                nodes.push(varNode);
                callableNodesMap.set(varKey, varNode);

                relations.push({
                  candidateKey: sanitizeCandidateKey('contains:' + moduleKey + ':' + varKey),
                  candidateType: 'RELATION',
                  languageId: descriptor.languageId,
                  relationKind: 'contains',
                  from: moduleKey,
                  to: varKey,
                  verificationState: 'CONFIRMED',
                  evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: varAnchor, proof: 'AST_CONTAINS' }]
                });
              }
            }
          }
        }
      }
      for (const file of sourceFiles) {
        const { sourceFile, sourceSha256 } = fileAstMap.get(file);
        const fileImports = new Map();
        for (const statement of sourceFile.statements) {
          if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
            const spec = statement.moduleSpecifier.text;
            const resolvedTargetFile = resolveRelativeSpecifier(file, spec, knownFilesSet);
            if (resolvedTargetFile && statement.importClause) {
              const clause = statement.importClause;
              if (clause.isTypeOnly) continue;
              if (clause.name) {
                fileImports.set(clause.name.text, { targetFile: resolvedTargetFile, originalName: 'default', bindingDeclaration: clause });
              }
              if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
                for (const el of clause.namedBindings.elements) {
                  if (el.isTypeOnly) continue;
                  const orig = (el.propertyName || el.name).text;
                  const local = el.name.text;
                  fileImports.set(local, { targetFile: resolvedTargetFile, originalName: orig, bindingDeclaration: el });
                }
              }
            }
          } else if (ts.isVariableStatement(statement)) {
            for (const decl of statement.declarationList.declarations) {
              if (decl.name && ts.isIdentifier(decl.name) && decl.initializer && ts.isCallExpression(decl.initializer)) {
                const call = decl.initializer;
                if (ts.isIdentifier(call.expression) && call.expression.text === 'require' && call.arguments.length === 1 && ts.isStringLiteral(call.arguments[0])) {
                  const spec = call.arguments[0].text;
                  const resolvedTargetFile = resolveRelativeSpecifier(file, spec, knownFilesSet);
                  if (resolvedTargetFile) {
                    fileImports.set(decl.name.text, { targetFile: resolvedTargetFile, originalName: 'default', bindingDeclaration: decl });
                  }
                }
              }
            }
          }
        }

        const resolveImportedExport = (imp) => {
          const targetSource = bindingProgram.sourceFiles.get(imp.targetFile);
          if (!targetSource) return null;
          const targetModSym = bindingProgram.checker.getSymbolAtLocation(targetSource);
          if (!targetModSym) return null;
          const exports = bindingProgram.checker.getExportsOfModule(targetModSym);
          const exp = exports.find(e => e.name === imp.originalName);
          if (!exp) return null;
          let sym = exp;
          if (exp.flags & ts.SymbolFlags.Alias) {
            sym = bindingProgram.checker.getAliasedSymbol(exp);
          }
          if (!sym || !sym.declarations || sym.declarations.length !== 1) return null;
          const targetDecl = sym.declarations[0];
          if (!targetDecl?.name || !ts.isIdentifier(targetDecl.name)) return null;
          const resolvedName = targetDecl.name.text;
          const targetCallable = callableNodesMap.get(sanitizeCandidateKey('callable:' + imp.targetFile + ':' + resolvedName));
          if (!targetCallable) return null;
          return { targetCallable, resolvedName, targetDeclaration: targetDecl };
        };

        for (const statement of sourceFile.statements) {
          if (ts.isClassDeclaration(statement)) {
            const className = statement.name?.text || 'AnonymousClass';
            const classInfo = classInfoMap.get(file + '#' + className) || classInfoMap.get(className);
            const fieldTypes = classInfo?.fieldTypes || new Map();

            for (const member of statement.members) {
              if (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)) {
                const callerMethodName = ts.isConstructorDeclaration(member) ? 'constructor' : member.name?.text;
                if (!callerMethodName) continue;
                const callerKey = sanitizeCandidateKey('callable:' + file + ':' + className + '.' + callerMethodName);

                const checkCallExpressions = (node) => {
                  if (isCallableBoundary(node, ts)) return;
                  if (ts.isCallExpression(node)) {
                    const callExpr = node.expression;
                    const callCoords = getNodeCoordinates(node, sourceFile);
                    const callAnchor = { file, line: callCoords.line, column: callCoords.column, sourceSha256, commitHash };

                    if (ts.isPropertyAccessExpression(callExpr) && ts.isPropertyAccessExpression(callExpr.expression)) {
                      const inner = callExpr.expression;
                      if (inner.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(inner.name)) {
                        const fieldName = inner.name.text;
                        const targetMethodName = callExpr.name.text;
                        const targetTypeName = fieldTypes.get(fieldName);
                        if (targetTypeName) {
                          let targetInfo = null;
                          const imp = fileImports.get(targetTypeName);
                          if (imp) {
                            targetInfo = classInfoMap.get(imp.targetFile + '#' + imp.originalName);
                          }
                          if (!targetInfo) {
                            targetInfo = classInfoMap.get(file + '#' + targetTypeName) || classInfoMap.get(targetTypeName);
                          }
                          if (targetInfo && targetInfo.methods.has(targetMethodName)) {
                            const calleeKey = sanitizeCandidateKey('callable:' + targetInfo.file + ':' + targetInfo.className + '.' + targetMethodName);
                            if (callableNodesMap.has(calleeKey)) {
                              relations.push({
                                candidateKey: sanitizeCandidateKey('calls:' + callerKey + ':' + calleeKey),
                                candidateType: 'RELATION',
                                languageId: descriptor.languageId,
                                relationKind: 'calls',
                                from: callerKey,
                                to: calleeKey,
                                verificationState: 'CONFIRMED',
                                evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: callAnchor, proof: 'EXACT_CALL' }]
                              });
                            }
                          }
                        }
                      }
                    }

                    if (ts.isIdentifier(callExpr) && !isLexicallyShadowed(callExpr, callExpr.text, ts)) {
                      const calleeName = callExpr.text;
                      if (fileAstMap.get(file).written.has(calleeName)) return;
                      const localKey = sanitizeCandidateKey('callable:' + file + ':' + calleeName);
                      if (callableNodesMap.has(localKey) && resolveDirectIdentifierCallBinding(bindingProgram, node, callableNodesMap.get(localKey), null, ts)) {
                        relations.push({
                          candidateKey: sanitizeCandidateKey('calls:' + callerKey + ':' + localKey),
                          candidateType: 'RELATION',
                          languageId: descriptor.languageId,
                          relationKind: 'calls',
                          from: callerKey,
                          to: localKey,
                          verificationState: 'CONFIRMED',
                          evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: callAnchor, proof: 'EXACT_CALL' }]
                        });
                      } else {
                        const imp = fileImports.get(calleeName);
                        if (imp) {
                          const resolved = resolveImportedExport(imp);
                          if (resolved) {
                            if (fileAstMap.get(imp.targetFile)?.written.has(resolved.resolvedName)) return;
                            if (resolveDirectIdentifierCallBinding(bindingProgram, node, resolved.targetCallable, imp.bindingDeclaration, ts)) {
                              const importedKey = resolved.targetCallable.candidateKey;
                              relations.push({
                                candidateKey: sanitizeCandidateKey('calls:' + callerKey + ':' + importedKey),
                                candidateType: 'RELATION',
                                languageId: descriptor.languageId,
                                relationKind: 'calls',
                                from: callerKey,
                                to: importedKey,
                                verificationState: 'CONFIRMED',
                                evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: callAnchor, proof: 'EXACT_CALL' }]
                              });
                            }
                          }
                        }
                      }
                    }
                  }
                  ts.forEachChild(node, checkCallExpressions);
                };

                if (member.body) {
                  ts.forEachChild(member.body, checkCallExpressions);
                }
              }
            }
          } else if ((ts.isFunctionDeclaration(statement) && statement.name) || ts.isVariableStatement(statement)) {
            // Reuse the exact direct-call checks for already indexed top-level
            // FunctionExpressions. Nested callable boundaries remain barriers.
            const callers = ts.isFunctionDeclaration(statement)
              ? [{ name: statement.name.text, body: statement.body }]
              : statement.declarationList.declarations.filter(decl =>
                ts.isIdentifier(decl.name) && decl.initializer && ts.isFunctionExpression(decl.initializer))
                .map(decl => ({ name: decl.name.text, body: decl.initializer.body }));
            for (const caller of callers) {
              const callerKey = sanitizeCandidateKey('callable:' + file + ':' + caller.name);
              const checkCallExpressions = (node) => {
                if (isCallableBoundary(node, ts)) return;
                if (ts.isCallExpression(node)) {
                  const callExpr = node.expression;
                  const callCoords = getNodeCoordinates(node, sourceFile);
                  const callAnchor = { file, line: callCoords.line, column: callCoords.column, sourceSha256, commitHash };

                  if (ts.isIdentifier(callExpr) && !isLexicallyShadowed(callExpr, callExpr.text, ts)) {
                    const calleeName = callExpr.text;
                    if (fileAstMap.get(file).written.has(calleeName)) return;
                    const localKey = sanitizeCandidateKey('callable:' + file + ':' + calleeName);
                    if (callableNodesMap.has(localKey) && resolveDirectIdentifierCallBinding(bindingProgram, node, callableNodesMap.get(localKey), null, ts)) {
                      relations.push({
                        candidateKey: sanitizeCandidateKey('calls:' + callerKey + ':' + localKey),
                        candidateType: 'RELATION',
                        languageId: descriptor.languageId,
                        relationKind: 'calls',
                        from: callerKey,
                        to: localKey,
                        verificationState: 'CONFIRMED',
                        evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: callAnchor, proof: 'EXACT_CALL' }]
                      });
                    } else {
                      const imp = fileImports.get(calleeName);
                      if (imp) {
                        const resolved = resolveImportedExport(imp);
                        if (resolved) {
                          if (fileAstMap.get(imp.targetFile)?.written.has(resolved.resolvedName)) return;
                          if (resolveDirectIdentifierCallBinding(bindingProgram, node, resolved.targetCallable, imp.bindingDeclaration, ts)) {
                            const importedKey = resolved.targetCallable.candidateKey;
                            relations.push({
                              candidateKey: sanitizeCandidateKey('calls:' + callerKey + ':' + importedKey),
                              candidateType: 'RELATION',
                              languageId: descriptor.languageId,
                              relationKind: 'calls',
                              from: callerKey,
                              to: importedKey,
                              verificationState: 'CONFIRMED',
                              evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: callAnchor, proof: 'EXACT_CALL' }]
                            });
                          }
                        }
                      }
                    }
                  }
                }

                ts.forEachChild(node, checkCallExpressions);
              };
              if (caller.body) {
                ts.forEachChild(caller.body, checkCallExpressions);
              }
            }
          }
        }
      }

      const seenKeys = new Set();
      const candidates = [];
      for (const item of [...nodes, ...relations]) {
        if (!seenKeys.has(item.candidateKey)) {
          seenKeys.add(item.candidateKey);
          candidates.push(item);
        }
      }
      candidates.sort((a, b) => a.candidateKey.localeCompare(b, 'en'));

      return {
        candidates,
        metadata: {
          analyzedFiles: sourceFiles,
          totalNodes: nodes.length,
          totalRelations: relations.length
        }
      };
    }
  });
}

export function createJavaScriptAdapter() {
  return createAdapterForDescriptor(JAVASCRIPT_ADAPTER_DESCRIPTOR);
}

export function createTypeScriptAdapter() {
  return createAdapterForDescriptor(TYPESCRIPT_ADAPTER_DESCRIPTOR);
}
