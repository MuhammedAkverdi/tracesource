import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { repairedSemanticForgery } from './audit-correction-fixture.js';
import { loadTypeScript, createExactBindingProgram, resolveDirectIdentifierCallBinding } from '../../packages/javascript-typescript-adapter/src/compiler.js';
import {
  LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  LanguageAdapterError,
  createLanguageAdapterRegistry,
  createLanguageAnalysisContext,
  createLanguageVerifierRegistry,
  runLanguageAdapter,
  runLanguageAdapterContract,
  validateLanguageAdapterDescriptor,
  validateLanguageVerifierDescriptor,
  verifyLanguageAdapterResult
} from '../../packages/language-adapter-sdk/src/index.js';
import { verifyLanguageNeutralIR } from '../../packages/evidence-model/src/index.js';
import {
  JAVASCRIPT_ADAPTER_DESCRIPTOR,
  JAVASCRIPT_VERIFIER_DESCRIPTOR,
  TYPESCRIPT_ADAPTER_DESCRIPTOR,
  TYPESCRIPT_VERIFIER_DESCRIPTOR,
  createJavaScriptAdapter,
  createJavaScriptVerifier,
  createTypeScriptAdapter,
  createTypeScriptVerifier,
  JS_TS_ERROR_CODES
} from '../../packages/javascript-typescript-adapter/src/index.js';
import { normalizePath } from '../../packages/javascript-typescript-adapter/src/ast-utils.js';
import { JsTsAdapterError } from '../../packages/javascript-typescript-adapter/src/errors.js';

const COMMIT = 'b'.repeat(40);

// Independent claim coordinates and compiler oracle. Test serializer is used
// only to construct a forged SDK envelope; deep verification uses production.
async function checkCompilerBinding(language, declaration, imported, confirmed, callName = 'targetFunc') {
  const ts = loadTypeScript(), ext = language === 'javascript' ? 'js' : 'ts';
  const file = `caller.${ext}`, dep = `dep.${ext}`;
  const depSource = 'export function targetFunc() { return 89; }';
  const source = (imported ? `import { targetFunc${callName === 'alias' ? ' as alias' : ''} } from "./${dep}";\n` : depSource + '\n') + declaration;
  const sources = imported ? { [file]: source, [dep]: depSource } : { [file]: source };
  const context = createContext(sources);
  const oracle = createExactBindingProgram(new Map(Object.entries(sources)), ts);
  const ast = oracle.sourceFiles.get(file), targetAst = oracle.sourceFiles.get(imported ? dep : file);
  let caller;
  const calls = [];
  const visit = node => {
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.text === 'caller') caller = node.name;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === callName) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(caller); assert.ok(calls.length); assert.equal(ast.parseDiagnostics.length, 0);
  const anchor = (node, tree) => { const p = tree.getLineAndCharacterOfPosition(node.getStart(tree));
    return { file: tree.fileName, line: p.line + 1, column: p.character, sourceSha256: sha256(sources[tree.fileName]), commitHash: COMMIT }; };
  const from = { candidateKey: `callable:${file}:caller`, nodeKind: 'callable', name: 'caller', canonicalSymbol: 'caller', sourceAnchor: anchor(caller, ast) };
  const targetDeclaration = targetAst.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'targetFunc');
  const to = { candidateKey: `callable:${targetAst.fileName}:targetFunc`, nodeKind: 'callable', name: 'targetFunc', canonicalSymbol: 'targetFunc', sourceAnchor: anchor(targetDeclaration.name, targetAst) };
  const importDeclaration = imported ? ast.statements[0].importClause.namedBindings.elements[0] : null;
  const expectedDeclaration = importDeclaration || targetDeclaration;
  const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
  const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
  const raw = await adapter.analyze(context);
  assert.equal(raw.candidates.filter(c => c.relationKind === 'calls' && c.from === from.candidateKey && c.to === to.candidateKey).length, confirmed ? 1 : 0);
  for (const [i, call] of calls.entries()) {
    const symbol = oracle.checker.getSymbolAtLocation(call.expression);
    assert.ok(symbol?.declarations?.length, 'Actual compiler binding must exist, not just fail to resolve.');
    assert.equal(symbol.declarations.includes(expectedDeclaration), confirmed, 'Binder must establish the actual lexical declaration.');
    assert.equal(resolveDirectIdentifierCallBinding(oracle, call, to, importDeclaration, ts), confirmed);
    const relation = { candidateKey: `audit:compiler:${i}`, candidateType: 'RELATION', languageId: language, relationKind: 'calls',
      from: from.candidateKey, to: to.candidateKey, verificationState: 'CONFIRMED',
      evidence: [{ type: 'EXACT_RELATION', proof: 'EXACT_CALL', verificationState: 'CONFIRMED', sourceAnchor: anchor(call, ast) }] };
    const claim = { ...relation, endpoints: { from, to } };
    assert.equal((await verifier.verifyClaim({ claim }, context)).verified, confirmed);
    if (confirmed) {
      const shifted = structuredClone(claim);
      shifted.evidence[0].sourceAnchor.column++;
      assert.equal((await verifier.verifyClaim({ claim: shifted }, context)).verified, false, 'Cannot substitute another same-name callsite.');
    }
    const serializer = { descriptor: verifier.descriptor, verifyClaim: async (request, ctx) => request.claim.candidateKey === relation.candidateKey
      ? { verified: true, evidence: { verifier: verifier.descriptor.verifierId, relationKind: 'calls', established: relation.candidateKey } }
      : verifier.verifyClaim(request, ctx) };
    const forged = await runLanguageAdapter({ registry: createLanguageAdapterRegistry([{ descriptor: adapter.descriptor,
      analyze: async () => ({ ...raw, candidates: [...raw.candidates.filter(c => c.relationKind !== 'calls'), relation] }) }]),
      verifierRegistry: createLanguageVerifierRegistry([serializer]), adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId, context });
    const options = { registry: createLanguageAdapterRegistry([adapter]), verifierRegistry: createLanguageVerifierRegistry([verifier]), context };
    if (confirmed) assert.equal((await verifyLanguageAdapterResult(forged, options)).valid, true);
    else await assert.rejects(verifyLanguageAdapterResult(forged, options), e => e.code === 'ERR_ADAPTER_VERIFIER_REJECTED');
  }
}

for (const language of ['javascript', 'typescript']) {
  test(`TRACE-030B v4 compiler-binding matrix: ${language}`, async t => {
    const cases = [
      ['object parameter', 'function caller({targetFunc}) { return targetFunc(); }'],
      ['array parameter', 'function caller([targetFunc]) { return targetFunc(); }'],
      ['local destructuring', 'function caller(value) { const {targetFunc} = value; return targetFunc(); }'],
      ['catch destructuring', 'function caller() { try {} catch ({targetFunc}) { return targetFunc(); } }'],
      ['ordinary parameter', 'function caller(targetFunc) { return targetFunc(); }'],
      ['ordinary local', 'function caller() { const targetFunc = () => 17; return targetFunc(); }'],
      ['local function', 'function caller() { function targetFunc() {} return targetFunc(); }'],
      ['local class', 'function caller() { class targetFunc {} return targetFunc(); }'],
      ['function scoped var', 'function caller() { { var targetFunc = () => 17; } return targetFunc(); }'],
      ['for-of', 'function caller(value) { for (const targetFunc of value) { targetFunc(); } }'],
      ['for-in', 'function caller(value) { for (const targetFunc in value) { targetFunc(); } }'],
      ['self-name', 'const caller = function targetFunc() { return targetFunc(); };'],
      ['async self-name', 'const caller = async function targetFunc() { return targetFunc(); };'],
      ['generator self-name', 'const caller = function* targetFunc() { return targetFunc(); };'],
      ['async generator self-name', 'const caller = async function* targetFunc() { return targetFunc(); };'],
      ['switch const', 'const caller = function callerImpl(mode) { switch(mode) { case 1: const targetFunc = () => 17; return targetFunc(); default: return 0; } };'],
      ['switch let', 'function caller(mode) { switch(mode) { case 1: let targetFunc = () => 17; return targetFunc(); } }'],
      ['switch different case', 'function caller(mode) { switch(mode) { case 0: return targetFunc(); case 1: const targetFunc = () => 17; return targetFunc(); } }'],
      ['switch default', 'function caller(mode) { switch(mode) { case 0: return targetFunc(); default: const targetFunc = () => 17; return targetFunc(); } }'],
      ['nested switch', 'function caller(mode) { switch(mode) { case 0: switch(mode) { case 1: return targetFunc(); default: const targetFunc = () => 17; return targetFunc(); } } }'],
      ['import switch shadow', 'function caller(mode) { switch(mode) { case 0: const targetFunc = () => 17; return targetFunc(); } }'],
      ['import destructuring shadow', 'function caller(value) { const [targetFunc] = value; return targetFunc(); }']
    ];
    for (const [name, declaration] of cases) for (const imported of [false, true]) {
      await t.test(`${name} ${imported ? 'import' : 'global'} forged claim rejects`, () => checkCompilerBinding(language, declaration, imported, false));
    }
    for (const [name, declaration, imported, callName] of [
      ['same-file', 'function caller() { return targetFunc(); }', false],
      ['import', 'function caller() { return targetFunc(); }', true],
      ['alias', 'function caller() { return alias(); }', true, 'alias'],
      ['propertyName', 'function caller(obj) { const {targetFunc: alias} = obj; return targetFunc(); }', true],
      ['sibling block', 'function caller() { { const targetFunc = () => 17; } return targetFunc(); }', true],
      ['anonymous', 'const caller = function() { return targetFunc(); };', true],
      ['different self-name', 'const caller = function other() { return targetFunc(); };', true],
      ['switch no shadow', 'function caller(mode) { switch(mode) { case 0: return targetFunc(); } }', true],
      ['distinct exact callsites', 'function caller() { targetFunc();\nreturn targetFunc(); }', true]
    ]) await t.test(`${name} positive`, () => checkCompilerBinding(language, declaration, imported, true, callName));
  });
}

for (const language of ['javascript', 'typescript']) {
  test(`TRACE-030B v4 exact offline universe: ${language}`, async t => {
    const ts = loadTypeScript(), ext = language === 'javascript' ? 'js' : 'ts';
    const file = `caller.${ext}`, dep = `dep.${ext}`;
    const source = `import { targetFunc } from "./${dep}"; function caller() { return targetFunc(); }`;
    const origin = 'export function targetFunc() { return 89; }';
    const texts = new Map([[file, source], [dep, origin]]);
    const compiler = createExactBindingProgram(texts, ts);
    const ast = compiler.sourceFiles.get(file), depAst = compiler.sourceFiles.get(dep);
    const declaration = ast.statements[1], call = declaration.body.statements[0].expression;
    const anchor = (name, tree, text) => { const p = tree.getLineAndCharacterOfPosition(name.getStart(tree));
      return { file: tree.fileName, line: p.line + 1, column: p.character, sourceSha256: sha256(text), commitHash: COMMIT }; };
    const from = { nodeKind: 'callable', name: 'caller', canonicalSymbol: 'caller', sourceAnchor: anchor(declaration.name, ast, source) };
    const to = { nodeKind: 'callable', name: 'targetFunc', canonicalSymbol: 'targetFunc', sourceAnchor: anchor(depAst.statements[0].name, depAst, origin) };
    const claim = { candidateKey: 'audit:universe', candidateType: 'RELATION', languageId: language, relationKind: 'calls', endpoints: { from, to },
      evidence: [{ proof: 'EXACT_CALL', sourceAnchor: anchor(call, ast, source) }] };
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
    await t.test('preloaded source snapshot excludes libraries and later additions', () => {
      texts.set(`ambient.${ext}`, 'function targetFunc() {}');
      assert.deepEqual(compiler.program.getSourceFiles().map(f => f.fileName).sort(), [file, dep].sort());
      assert.equal(compiler.program.getSourceFile(`ambient.${ext}`), undefined);
    });
    for (const configuration of [{ sourceFiles: [file] }, {}, { sourceFiles: [file, file, dep] }]) {
      await t.test('incomplete/missing/duplicate universe fails closed ' + JSON.stringify(configuration), async () => {
        const reads = [];
        const context = createContext({ [file]: source, [dep]: origin }, { configuration,
          readSource: async path => { reads.push(path); if (path === file) return Buffer.from(source); if (path === dep) return Buffer.from(origin); throw Error('Unexpected ambient read.'); } });
        assert.equal((await verifier.verifyClaim({ claim }, context)).verified, false);
        assert.ok(reads.every(path => configuration.sourceFiles?.includes(path)), 'Never call reader outside declared universe.');
      });
    }
    await t.test('node from independent parse cannot substitute exact Program node', () => {
      const foreign = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      assert.equal(resolveDirectIdentifierCallBinding(compiler, foreign.statements[1].body.statements[0].expression, to, ast.statements[0].importClause.namedBindings.elements[0], ts), false);
    });
    for (const [name, invalid] of [
      ['absent symbol', 'function caller() { return missing(); }'],
      ['merged declarations', 'function targetFunc() {} function targetFunc() {} function caller() { return targetFunc(); }'],
      ['syntax error', 'function targetFunc() {} function caller() { return targetFunc(); } @']
    ]) await t.test(name + ' cannot prove target identity', () => {
      const program = createExactBindingProgram(new Map([[file, invalid]]), ts), tree = program.sourceFiles.get(file);
      const target = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'targetFunc');
      const caller = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'caller');
      const localTo = { name: 'targetFunc', canonicalSymbol: 'targetFunc', sourceAnchor: target ? anchor(target.name, tree, invalid) : { file, line: 1, column: 0 } };
      assert.equal(resolveDirectIdentifierCallBinding(program, caller.body.statements[0].expression, localTo, null, ts), false);
    });
  });
}

// Independent endpoint/callsite construction: no adapter-produced relation or
// receipt is used to supply the claim to the real semantic verifier.
async function probeExpressionCall(language, declaration, callerName = 'caller') {
  const extension = language === 'javascript' ? 'js' : 'ts';
  const file = `caller.${extension}`;
  const dep = `dep.${extension}`;
  const source = `import { targetFunc } from "./${dep}";\n${declaration}`;
  const depSource = 'export function targetFunc() {\nreturn 1;\n}\n';
  const context = createContext({ [file]: source, [dep]: depSource });
  const ts = loadTypeScript();
  const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true,
    extension === 'js' ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const ast = parse(file, source);
  const depAst = parse(dep, depSource);
  assert.equal(ast.parseDiagnostics.length, 0, 'Sibling syntax must be supported by the local parser.');
  let callerNode, callNode;
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === callerName) callerNode = node.name;
    if (ts.isFunctionDeclaration(node) && node.name?.text === callerName) callerNode = node.name;
    if (callerName === 'C.method' && ts.isMethodDeclaration(node) && node.name.getText(ast) === 'method') callerNode = node.name;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'targetFunc') {
      assert.equal(callNode, undefined, 'Fixture must contain exactly one target call.');
      callNode = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(callerNode);
  assert.ok(callNode);
  const anchor = (node, tree, text) => {
    const pos = tree.getLineAndCharacterOfPosition(node.getStart(tree));
    return { file: tree.fileName, line: pos.line + 1, column: pos.character,
      sourceSha256: sha256(text), commitHash: COMMIT };
  };
  const from = { candidateKey: `callable:${file}:${callerName}`, nodeKind: 'callable',
    name: callerName === 'C.method' ? 'method' : callerName, canonicalSymbol: callerName,
    sourceAnchor: anchor(callerNode, ast, source) };
  const to = { candidateKey: `callable:${dep}:targetFunc`, nodeKind: 'callable',
    name: 'targetFunc', canonicalSymbol: 'targetFunc',
    sourceAnchor: anchor(depAst.statements[0].name, depAst, depSource) };
  const claim = { candidateKey: 'audit:expression:self:call', candidateType: 'RELATION', languageId: language,
    relationKind: 'calls', endpoints: { from, to },
    evidence: [{ type: 'EXACT_RELATION', proof: 'EXACT_CALL', verificationState: 'CONFIRMED',
      sourceAnchor: anchor(callNode, ast, source) }] };
  const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
  const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
  const registry = createLanguageAdapterRegistry([adapter]);
  const verifierRegistry = createLanguageVerifierRegistry([verifier]);
  const raw = await adapter.analyze(context);
  const result = await runLanguageAdapter({ registry, verifierRegistry, context,
    adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId });
  const decision = await verifier.verifyClaim({ claim }, context);
  const isRelation = c => c.relationKind === 'calls' && c.from === from.candidateKey && c.to === to.candidateKey;
  await verifyLanguageAdapterResult(result, { registry, verifierRegistry, context });
  return { rawCalls: raw.candidates.filter(isRelation).length,
    confirmedCalls: result.candidates.filter(c => isRelation(c) && c.verificationState === 'CONFIRMED').length,
    verified: decision.verified };
}

for (const language of ['javascript', 'typescript']) {
  test(`TRACE-030B v3 self-binding: ${language}`, async t => {
    for (const [name, declaration, callerName, confirmed] of [
      ['named normal FunctionExpression', 'export const caller = function targetFunc() {\nreturn targetFunc();\n};', 'caller', false],
      ['named async FunctionExpression', 'export const caller = async function targetFunc() { return targetFunc(); };', 'caller', false],
      ['named generator FunctionExpression', 'export const caller = function* targetFunc() { return targetFunc(); };', 'caller', false],
      ['named async generator FunctionExpression', 'export const caller = async function* targetFunc() { return targetFunc(); };', 'caller', false],
      ['named ClassExpression method self-binding', 'const C = class targetFunc { method() { return targetFunc(); } };', 'C.method', false],
      ['named ClassExpression nested caller ownership', 'export function caller() { const C = class targetFunc { method() { return targetFunc(); } }; }', 'caller', false],
      ['anonymous positive', 'export const caller = function () { return targetFunc(); };', 'caller', true],
      ['different self-name positive', 'export const caller = function otherName() { return targetFunc(); };', 'caller', true],
      ['localName does not leak outside', 'const caller = function localName() {}; function outer() { return targetFunc(); }', 'outer', true],
      ['same self-name does not leak outside', 'const caller = function targetFunc() {}; function outer() { return targetFunc(); }', 'outer', true]
    ]) {
      await t.test(name, async sub => {
        const observed = await probeExpressionCall(language, declaration, callerName);
        sub.diagnostic(JSON.stringify(observed));
        // Direct verifier assertion is mandatory even when extraction omitted it.
        assert.equal(observed.verified, confirmed, 'Real verifier must resolve the exact lexical binding.');
        assert.equal(observed.rawCalls, confirmed ? 1 : 0, 'Raw adapter must resolve the exact lexical binding.');
        assert.equal(observed.confirmedCalls, confirmed ? 1 : 0, 'Production SDK result must resolve the exact lexical binding.');
      });
    }
  });
}

// Exactly eight TRACE-030B v2 wrong global-call facts (four per language).
for (const language of ['javascript', 'typescript']) {
  for (const [id, outer] of [
    ['A', 'function outer({ target }) { return target(); }'],
    ['B', 'function outer([target]) { return target(); }'],
    ['C', 'function outer(input) { const { target } = input; return target(); }'],
    ['D', 'function outer() { try { throw { target() { return 2; } }; } catch ({ target }) { return target(); } }']
  ]) {
    test(`TRACE-030B v2 fact ${id}: ${language} destructuring must not confirm global target`, async t => {
      const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
      const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
      const file = 'binding.' + (language === 'javascript' ? 'js' : 'ts');
      const context = createContext({ [file]: 'function target() { return 89; }\n' + outer });
      const registry = createLanguageAdapterRegistry([adapter]);
      const verifierRegistry = createLanguageVerifierRegistry([verifier]);
      const result = await runLanguageAdapter({ registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId });
      const wrong = result.candidates.filter(c => c.relationKind === 'calls' &&
        c.from === `callable:${file}:outer` && c.to === `callable:${file}:target` &&
        c.verificationState === 'CONFIRMED');
      t.diagnostic(`WRONG CONFIRMED = ${wrong.length}`);
      assert.equal(wrong.length, 0, 'Destructuring binding incorrectly confirmed global target.');
      await verifyLanguageAdapterResult(result, { registry, verifierRegistry, context });
      await assertBindingCall(language, 'function target() { return 89; }\n' + outer, false);
    });
  }
}

// Exercise extraction AND a supplied exact claim against the independently
// parsing production verifier. Omission alone cannot pass the verifier check.
async function assertBindingCall(language, source, confirmed, callerName = 'outer', imported = false) {
  const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
  const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
  const extension = language === 'javascript' ? 'js' : 'ts';
  const file = 'binding.' + extension;
  const origin = 'origin.' + extension;
  const context = createContext(imported
    ? { [origin]: 'export function target() { return 89; }', [file]: `import { target } from "./${origin}";\n${source}` }
    : { [file]: source });
  const raw = await adapter.analyze(context);
  const caller = raw.candidates.find(c => c.nodeKind === 'callable' && c.canonicalSymbol === callerName);
  const callee = raw.candidates.find(c => c.nodeKind === 'callable' && c.name === 'target');
  assert.ok(caller);
  assert.ok(callee);
  const calls = raw.candidates.filter(c => c.relationKind === 'calls' &&
    c.from === caller.candidateKey && c.to === callee.candidateKey);
  assert.equal(calls.length, confirmed ? 1 : 0, 'Raw adapter lexical scope disagrees.');
  const bytes = await context.readSource(file);
  const ts = loadTypeScript();
  const ast = ts.createSourceFile(file, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
  let position;
  const find = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'target') {
      position = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    }
    ts.forEachChild(node, find);
  };
  find(ast);
  assert.ok(position);
  const assertion = {
    candidateKey: 'audit:binding:call', candidateType: 'RELATION', languageId: language,
    relationKind: 'calls', endpoints: { from: caller, to: callee },
    evidence: [{ type: 'EXACT_RELATION', proof: 'EXACT_CALL', verificationState: 'CONFIRMED',
      sourceAnchor: { file, line: position.line + 1, column: position.character,
        sourceSha256: sha256(bytes), commitHash: COMMIT } }]
  };
  assert.equal((await verifier.verifyClaim({ claim: assertion }, context)).verified, confirmed,
    'Independent verifier lexical scope disagrees.');
  const registry = createLanguageAdapterRegistry([adapter]);
  const verifierRegistry = createLanguageVerifierRegistry([verifier]);
  const result = await runLanguageAdapter({ registry, verifierRegistry, context,
    adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId });
  const acceptedCalls = result.candidates.filter(c => c.relationKind === 'calls' &&
    c.from === caller.candidateKey && c.to === callee.candidateKey && c.verificationState === 'CONFIRMED');
  assert.equal(acceptedCalls.length, confirmed ? 1 : 0);
  await verifyLanguageAdapterResult(result, { registry, verifierRegistry, context });
}

for (const language of ['javascript', 'typescript']) {
  for (const [name, body, confirmed] of [
    ['nested object', 'const { x: { target } } = value; return target();', false],
    ['nested array', 'const [[target]] = value; return target();', false],
    ['object rest', 'const { ...target } = value; return target();', false],
    ['array rest and hole', 'const [, ...target] = value; return target();', false],
    ['renamed binding', 'const { source: target } = value; return target();', false],
    ['for-of binding', 'for (const { target } of value) { target(); }', false],
    ['for-in binding', 'for (const [target] in value) { target(); }', false],
    ['ordinary parameter', 'return target();', false],
    ['ordinary variable', 'const target = value; return target();', false],
    ['local function', 'function target() {} return target();', false],
    ['local class', 'class target {} return target();', false],
    ['ordinary catch', 'try {} catch (target) { target(); }', false],
    ['property name is not binding', 'const { target: alias } = value; return target();', true],
    ['sibling block is not scope', '{ const { target } = value; } return target();', true],
    ['sibling var is function scoped', '{ var { target } = value; } return target();', false],
    ['normal global call', 'return target();', true]
  ]) {
    test(`TRACE-030B v2 sibling: ${language} ${name}`, async () => {
      await assertBindingCall(language, `function target() { return 89; }\nfunction outer(${name === 'ordinary parameter' ? 'target' : 'value'}) { ${body} }`, confirmed);
    });
  }
  for (const [name, declaration, caller] of [
    ['method parameter', 'class Owner { outer({ target }) { return target(); } }', 'Owner.outer'],
    ['constructor parameter', 'class Owner { constructor([target]) { target(); } }', 'Owner.constructor']
  ]) {
    test(`TRACE-030B v2 sibling: ${language} ${name}`, async () => {
      await assertBindingCall(language, 'function target() { return 89; }\n' + declaration, false, caller);
    });
  }
  test(`TRACE-030B v2 sibling: ${language} imported target binding and alias control`, async () => {
    await assertBindingCall(language, 'function outer({ target }) { return target(); }', false, 'outer', true);
    await assertBindingCall(language, 'function outer(value) { const { target: alias } = value; return target(); }', true, 'outer', true);
  });
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function createContext(sources, overrides = {}) {
  const fileKeys = Object.keys(sources).sort((a, b) => a.localeCompare(b, 'en'));
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { sourceFiles: fileKeys },
    readSource: async (file) => {
      const b = sources[file];
      if (!b) throw new Error('File not found in test context: ' + file);
      return typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b);
    },
    ...overrides
  });
}

test('TRACE-027 Descriptors and Registries Contract', async (t) => {
  await t.test('Package authority is exactly 1.0.5', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../packages/javascript-typescript-adapter/package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.version, '1.0.5');
  });
  await t.test('1. JavaScript adapter and verifier descriptors conform to SDK specification', () => {
    const ad = validateLanguageAdapterDescriptor(JAVASCRIPT_ADAPTER_DESCRIPTOR);
    assert.equal(ad.adapterId, 'trace.javascript-adapter');
    assert.equal(ad.languageId, 'javascript');
    assert.equal(ad.adapterVersion, '1.0.5');
    assert.equal(ad.sdkFormatVersion, LANGUAGE_ADAPTER_SDK_FORMAT_VERSION);
    assert.deepEqual(ad.sourceExtensions, ['.js', '.jsx']);
    const vd = validateLanguageVerifierDescriptor(JAVASCRIPT_VERIFIER_DESCRIPTOR);
    assert.equal(vd.verifierId, 'trace.javascript-semantic-verifier');
    assert.equal(vd.languageId, 'javascript');
    assert.equal(vd.verifierVersion, '1.0.5');
    assert.ok(vd.nodeKinds.includes('callable'));
    assert.ok(vd.relationKinds.includes('calls'));
  });

  await t.test('2. TypeScript adapter and verifier descriptors conform to SDK specification', () => {
    const ad = validateLanguageAdapterDescriptor(TYPESCRIPT_ADAPTER_DESCRIPTOR);
    assert.equal(ad.adapterId, 'trace.typescript-adapter');
    assert.equal(ad.languageId, 'typescript');
    assert.equal(ad.adapterVersion, '1.0.5');
    assert.equal(ad.sdkFormatVersion, LANGUAGE_ADAPTER_SDK_FORMAT_VERSION);
    assert.deepEqual(ad.sourceExtensions, ['.ts', '.tsx']);
    const vd = validateLanguageVerifierDescriptor(TYPESCRIPT_VERIFIER_DESCRIPTOR);
    assert.equal(vd.verifierId, 'trace.typescript-semantic-verifier');
    assert.equal(vd.languageId, 'typescript');
    assert.equal(vd.verifierVersion, '1.0.5');
    assert.ok(vd.nodeKinds.includes('endpoint'));
    assert.ok(vd.relationKinds.includes('routes_to'));
  });

  await t.test('3. Registries can register both adapters and verifiers with single-language authority', () => {
    const adapterReg = createLanguageAdapterRegistry([createJavaScriptAdapter(), createTypeScriptAdapter()]);
    const verifierReg = createLanguageVerifierRegistry([createJavaScriptVerifier(), createTypeScriptVerifier()]);
    assert.equal(adapterReg.list().length, 2);
    assert.equal(verifierReg.list().length, 2);
    assert.equal(adapterReg.findByLanguage('javascript').descriptor.adapterId, 'trace.javascript-adapter');
    assert.equal(adapterReg.findByLanguage('typescript').descriptor.adapterId, 'trace.typescript-adapter');
    assert.equal(verifierReg.findByLanguage('javascript').descriptor.verifierId, 'trace.javascript-semantic-verifier');
    assert.equal(verifierReg.findByLanguage('typescript').descriptor.verifierId, 'trace.typescript-semantic-verifier');
  });
});

test('TRACE-027 JavaScript Language Integration', async (t) => {
  const mathJs = [
    'export function add(a, b) {',
    '  return a + b;',
    '}',
    'export function multiply(a, b) {',
    '  return a * b;',
    '}'
  ].join('\n');

  const appJs = [
    'import { add } from "./math.js";',
    '',
    'export function compute(x, y) {',
    '  return add(x, y);',
    '}',
    'export function localHelper(val) {',
    '  return compute(val, 1);',
    '}'
  ].join('\n');

  const sources = {
    'src/math.js': mathJs,
    'src/app.js': appJs
  };

  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createJavaScriptAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createJavaScriptVerifier()]);

  await t.test('1. JavaScript adapter and verifier establish functions and call relations', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.javascript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });

    assert.ok(result.candidates.length >= 6);
    const confirmed = result.candidates.filter(c => c.verificationState === 'CONFIRMED');
    assert.equal(confirmed.length, result.candidates.length);

    const callRel = result.candidates.find(c => c.candidateKey.includes('compute') && c.candidateKey.includes('add') && c.candidateType === 'RELATION');
    assert.ok(callRel, 'Should have calls relation from compute to add');
    assert.equal(callRel.relationKind, 'calls');
    assert.ok(callRel.verificationReceipt, 'Must have verification receipt');

    const localRel = result.candidates.find(c => c.candidateKey.includes('localHelper') && c.candidateKey.includes('compute') && c.candidateType === 'RELATION');
    assert.ok(localRel, 'Should have calls relation from localHelper to compute');
    assert.equal(localRel.relationKind, 'calls');
  });

  await t.test('2. Deep result verification succeeds for JavaScript result', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.javascript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });

    const verified = await verifyLanguageAdapterResult(result, {
      registry: adapterReg,
      context,
      verifierRegistry: verifierReg
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.candidateCount, result.candidates.length);
  });

  await t.test('3. Contract harness passes with WRONG CONFIRMED = 0', async () => {
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.javascript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.deterministic, true);
    assert.equal(contract.wrongConfirmed, 0);
  });

  await t.test('4. Static CommonJS require resolves cleanly', async () => {
    const cjsSource = {
      'src/service.js': 'function serve() { return 42; }\nmodule.exports = { serve };',
      'src/consumer.js': 'const svc = require("./service.js");\nfunction handle() { return svc(); }'
    };
    const cjsCtx = createContext(cjsSource);
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.javascript-adapter',
      context: cjsCtx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });
    assert.ok(result.candidates.some(c => c.candidateKey === 'callable:src/service.js:serve'));
  });
});

test('TRACE-027 TypeScript Language Integration', async (t) => {
  const serviceTs = [
    'export class AccountService {',
    '  getAccount(id: string): string {',
    '    return id;',
    '  }',
    '}'
  ].join('\n');

  const controllerTs = [
    'import { Controller, Get } from "@nestjs/common";',
    'import { AccountService } from "./service";',
    '',
    '@Controller("accounts")',
    'export class AccountController {',
    '  constructor(private readonly service: AccountService) {}',
    '',
    '  @Get(":id")',
    '  getAccount(id: string): string {',
    '    return this.service.getAccount(id);',
    '  }',
    '}'
  ].join('\n');

  const sources = {
    'src/service.ts': serviceTs,
    'src/controller.ts': controllerTs
  };

  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createTypeScriptVerifier()]);

  await t.test('1. TypeScript adapter extracts classes, methods, and cross-file calls', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });

    assert.ok(result.candidates.some(c => c.candidateKey === 'type:src/service.ts:AccountService'));
    assert.ok(result.candidates.some(c => c.candidateKey === 'type:src/controller.ts:AccountController'));
    assert.ok(result.candidates.some(c => c.candidateKey === 'callable:src/service.ts:AccountService.getAccount'));
    assert.ok(result.candidates.some(c => c.candidateKey === 'callable:src/controller.ts:AccountController.getAccount'));

    const callRel = result.candidates.find(c => c.relationKind === 'calls');
    assert.ok(callRel, 'Must establish calls relation');
    assert.equal(callRel.from, 'callable:src/controller.ts:AccountController.getAccount');
    assert.equal(callRel.to, 'callable:src/service.ts:AccountService.getAccount');
    assert.ok(callRel.verificationReceipt, 'Calls relation must have verifier receipt');
  });

  await t.test('2. TypeScript contract harness passes with byte-identical determinism and WRONG CONFIRMED = 0', async () => {
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.deterministic, true);
    assert.equal(contract.wrongConfirmed, 0);
  });

  await t.test('3. Language-Neutral IR produced conforms to TRACE-025 verification', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    verifyLanguageNeutralIR(result.ir, { expectedCommit: COMMIT, requireClean: true });
    assert.ok(result.ir.irSha256);
  });
});

test('TRACE-027 NestJS Controller Architecture & 3-Tier Chain', async (t) => {
  const repoTs = [
    'export class AccountRepository {',
    '  findById(id: string): object {',
    '    return { id, status: "ACTIVE" };',
    '  }',
    '}'
  ].join('\n');

  const serviceTs = [
    'import { AccountRepository } from "./account.repository";',
    'export class AccountService {',
    '  constructor(private readonly repo: AccountRepository) {}',
    '  getAccount(id: string): object {',
    '    return this.repo.findById(id);',
    '  }',
    '}'
  ].join('\n');

  const controllerTs = [
    'import { Controller, Get, Post } from "@nestjs/common";',
    'import { AccountService } from "./account.service";',
    '',
    '@Controller("accounts")',
    'export class AccountController {',
    '  constructor(private readonly service: AccountService) {}',
    '',
    '  @Get(":id")',
    '  getAccount(id: string): object {',
    '    return this.service.getAccount(id);',
    '  }',
    '',
    '  @Post("create")',
    '  createAccount(): object {',
    '    return { created: true };',
    '  }',
    '}'
  ].join('\n');

  const sources = {
    'src/account.repository.ts': repoTs,
    'src/account.service.ts': serviceTs,
    'src/account.controller.ts': controllerTs
  };

  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createTypeScriptVerifier()]);

  await t.test('1. Provenance from @nestjs/common establishes endpoints and routes_to relations', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });

    const getEndpoint = result.candidates.find(c => c.candidateKey === 'endpoint:src/account.controller.ts:GET:/accounts/:id');
    assert.ok(getEndpoint, 'GET /accounts/:id endpoint must exist');
    assert.equal(getEndpoint.nodeKind, 'endpoint');
    assert.equal(getEndpoint.metadata.httpMethod, 'GET');
    assert.equal(getEndpoint.metadata.route, '/accounts/:id');
    assert.ok(getEndpoint.verificationReceipt, 'Endpoint must have verification receipt');

    const postEndpoint = result.candidates.find(c => c.candidateKey === 'endpoint:src/account.controller.ts:POST:/accounts/create');
    assert.ok(postEndpoint, 'POST /accounts/create endpoint must exist');
    assert.equal(postEndpoint.nodeKind, 'endpoint');

    const routesTo = result.candidates.find(c => c.relationKind === 'routes_to' && c.from === getEndpoint.candidateKey);
    assert.ok(routesTo, 'routes_to relation must link endpoint to handler method');
    assert.equal(routesTo.to, 'callable:src/account.controller.ts:AccountController.getAccount');
  });

  await t.test('2. 3-tier Controller -> Service -> Repository call chain is fully verified', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });

    const c2s = result.candidates.find(c =>
      c.relationKind === 'calls' &&
      c.from === 'callable:src/account.controller.ts:AccountController.getAccount' &&
      c.to === 'callable:src/account.service.ts:AccountService.getAccount'
    );
    assert.ok(c2s, 'Controller -> Service call relation must be confirmed');
    assert.ok(c2s.verificationReceipt);

    const s2r = result.candidates.find(c =>
      c.relationKind === 'calls' &&
      c.from === 'callable:src/account.service.ts:AccountService.getAccount' &&
      c.to === 'callable:src/account.repository.ts:AccountRepository.findById'
    );
    assert.ok(s2r, 'Service -> Repository call relation must be confirmed');
    assert.ok(s2r.verificationReceipt);
  });

  await t.test('3. Full 3-tier contract harness passes with zero wrong confirmed', async () => {
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.wrongConfirmed, 0);
  });
});

test('TRACE-027 TSX and JSX Structural Support', async (t) => {
  const tsxSource = [
    'export function UserCard(props: { name: string }) {',
    '  return <div>{props.name}</div>;',
    '}'
  ].join('\n');

  const jsxSource = [
    'export function ActionButton(props) {',
    '  return <button>{props.title}</button>;',
    '}'
  ].join('\n');

  const tsAdapterReg = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
  const tsVerifierReg = createLanguageVerifierRegistry([createTypeScriptVerifier()]);
  const jsAdapterReg = createLanguageAdapterRegistry([createJavaScriptAdapter()]);
  const jsVerifierReg = createLanguageVerifierRegistry([createJavaScriptVerifier()]);

  await t.test('1. TSX file parses and establishes callable component node', async () => {
    const ctx = createContext({ 'src/UserCard.tsx': tsxSource });
    const result = await runLanguageAdapter({
      registry: tsAdapterReg,
      adapterId: 'trace.typescript-adapter',
      context: ctx,
      verifierRegistry: tsVerifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    assert.ok(result.candidates.some(c => c.candidateKey === 'callable:src/UserCard.tsx:UserCard'));
  });

  await t.test('2. JSX file parses and establishes callable component node', async () => {
    const ctx = createContext({ 'src/ActionButton.jsx': jsxSource });
    const result = await runLanguageAdapter({
      registry: jsAdapterReg,
      adapterId: 'trace.javascript-adapter',
      context: ctx,
      verifierRegistry: jsVerifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });
    assert.ok(result.candidates.some(c => c.candidateKey === 'callable:src/ActionButton.jsx:ActionButton'));
  });
});

test('TRACE-027 Unicode Paths, Spaces, and Disambiguation', async (t) => {
  const turkishSource = [
    'export class HesapYoneticisi {',
    '  bakiyeOgren(hesapNo: string): number {',
    '    return 1000;',
    '  }',
    '}'
  ].join('\n');

  const callerSource = [
    'import { HesapYoneticisi } from "./Hesap Yoneticisi";',
    'export class IslemServisi {',
    '  constructor(private readonly yonetici: HesapYoneticisi) {}',
    '  calistir(): number {',
    '    return this.yonetici.bakiyeOgren("123");',
    '  }',
    '}'
  ].join('\n');

  const sources = {
    'src/Türkçe klasör/Hesap Yoneticisi.ts': turkishSource,
    'src/Türkçe klasör/Islem Servisi.ts': callerSource
  };

  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createTypeScriptVerifier()]);

  await t.test('1. Supports Turkish characters and spaces in file paths', async () => {
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.wrongConfirmed, 0);
  });

  await t.test('2. Disambiguates same-name methods in different classes', async () => {
    const multiClassSource = {
      'src/services.ts': [
        'export class ServiceA {',
        '  execute(): string { return "A"; }',
        '}',
        'export class ServiceB {',
        '  execute(): string { return "B"; }',
        '}',
        'export class Orchestrator {',
        '  constructor(private readonly a: ServiceA, private readonly b: ServiceB) {}',
        '  runA(): string { return this.a.execute(); }',
        '  runB(): string { return this.b.execute(); }',
        '}'
      ].join('\n')
    };
    const ctx = createContext(multiClassSource);
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });

    const callA = result.candidates.find(c =>
      c.relationKind === 'calls' &&
      c.from === 'callable:src/services.ts:Orchestrator.runA'
    );
    assert.ok(callA);
    assert.equal(callA.to, 'callable:src/services.ts:ServiceA.execute');

    const callB = result.candidates.find(c =>
      c.relationKind === 'calls' &&
      c.from === 'callable:src/services.ts:Orchestrator.runB'
    );
    assert.ok(callB);
    assert.equal(callB.to, 'callable:src/services.ts:ServiceB.execute');
  });

  await t.test('3. Shuffled file order produces byte-identical output', async () => {
    const ctxA = createContext(sources);
    const ctxB = createContext(sources);
    const resA = await runLanguageAdapter({ registry: adapterReg, adapterId: 'trace.typescript-adapter', context: ctxA, verifierRegistry: verifierReg, verifierId: 'trace.typescript-semantic-verifier' });
    const resB = await runLanguageAdapter({ registry: adapterReg, adapterId: 'trace.typescript-adapter', context: ctxB, verifierRegistry: verifierReg, verifierId: 'trace.typescript-semantic-verifier' });
    assert.equal(resA.resultSha256, resB.resultSha256);
  });
});

test('TRACE-027 Negative Software Correctness Tests (WRONG CONFIRMED = 0)', async (t) => {
  const adapterReg = createLanguageAdapterRegistry([createJavaScriptAdapter(), createTypeScriptAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createJavaScriptVerifier(), createTypeScriptVerifier()]);
  let unsupportedSemanticConfirmedCount = 0;

  await t.test('1. Harmless source: Nonexistent symbol with valid file SHA is rejected by verifier', async () => {
    const harmlessSource = 'export const harmless = 1;\n';
    const ctx = createContext({ 'src/harmless.ts': harmlessSource });
    const tsVerifier = verifierReg.get('trace.typescript-semantic-verifier');

    const fakeClaim = {
      candidateKey: 'callable:src/harmless.ts:nonexistentFunction',
      candidateType: 'NODE',
      languageId: 'typescript',
      nodeKind: 'callable',
      name: 'nonexistentFunction',
      canonicalSymbol: 'nonexistentFunction',
      sourceAnchor: {
        file: 'src/harmless.ts',
        line: 1,
        column: 0,
        sourceSha256: sha256(Buffer.from(harmlessSource, 'utf8')),
        commitHash: COMMIT
      }
    };

    const decision = await tsVerifier.verifyClaim({ claim: fakeClaim }, ctx);
    assert.equal(decision.verified, false);
    assert.equal(decision.evidence, null);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('2. Wrong source coordinates are rejected by verifier', async () => {
    const source = 'export class MyClass {\n  action() {}\n}\n';
    const ctx = createContext({ 'src/code.ts': source });
    const tsVerifier = verifierReg.get('trace.typescript-semantic-verifier');

    const wrongCoordClaim = {
      candidateKey: 'callable:src/code.ts:MyClass.action',
      candidateType: 'NODE',
      languageId: 'typescript',
      nodeKind: 'callable',
      name: 'action',
      canonicalSymbol: 'MyClass.action',
      sourceAnchor: {
        file: 'src/code.ts',
        line: 99,
        column: 99,
        sourceSha256: sha256(Buffer.from(source, 'utf8')),
        commitHash: COMMIT
      }
    };

    const decision = await tsVerifier.verifyClaim({ claim: wrongCoordClaim }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('3. Nonexistent call relation is rejected by verifier', async () => {
    const source = [
      'export class Svc {',
      '  caller() {}',
      '  callee() {}',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/svc.ts': source });
    const tsVerifier = verifierReg.get('trace.typescript-semantic-verifier');

    const fakeCallClaim = {
      candidateKey: 'calls:callable:src/svc.ts:Svc.caller:callable:src/svc.ts:Svc.callee',
      candidateType: 'RELATION',
      languageId: 'typescript',
      relationKind: 'calls',
      from: 'callable:src/svc.ts:Svc.caller',
      to: 'callable:src/svc.ts:Svc.callee',
      endpoints: {
        from: {
          candidateKey: 'callable:src/svc.ts:Svc.caller',
          nodeKind: 'callable',
          name: 'caller',
          canonicalSymbol: 'Svc.caller',
          sourceAnchor: { file: 'src/svc.ts', line: 2, column: 2, sourceSha256: sha256(Buffer.from(source, 'utf8')), commitHash: COMMIT }
        },
        to: {
          candidateKey: 'callable:src/svc.ts:Svc.callee',
          nodeKind: 'callable',
          name: 'callee',
          canonicalSymbol: 'Svc.callee',
          sourceAnchor: { file: 'src/svc.ts', line: 3, column: 2, sourceSha256: sha256(Buffer.from(source, 'utf8')), commitHash: COMMIT }
        }
      }
    };

    const decision = await tsVerifier.verifyClaim({ claim: fakeCallClaim }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('4. Local fake decorator not imported from @nestjs/common is rejected', async () => {
    const fakeDecSource = [
      'function Controller(prefix: string) { return (t: any) => {}; }',
      'function Get(path: string) { return (t: any, k: any) => {}; }',
      '',
      '@Controller("fake")',
      'export class FakeController {',
      '  @Get("data")',
      '  getData() {}',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/fake.controller.ts': fakeDecSource });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });

    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    assert.equal(endpoints.length, 0, 'No endpoint may be created from fake decorator');
  });

  await t.test('5. Dynamic NestJS route fails closed and does not produce CONFIRMED endpoint', async () => {
    const dynamicRouteSource = [
      'import { Controller, Get } from "@nestjs/common";',
      'const dyn = getDynamicPath();',
      '@Controller("test")',
      'export class DynamicController {',
      '  @Get(dyn)',
      '  getDynamic() {}',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/dyn.controller.ts': dynamicRouteSource });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.typescript-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    assert.equal(endpoints.length, 0, 'Dynamic route must fail closed');
  });

  await t.test('6. Dynamic JavaScript call fails closed and does not produce confirmed call edge', async () => {
    const dynamicCallSource = [
      'export function dynamicCaller(target, method) {',
      '  target[method]();',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/dynCall.js': dynamicCallSource });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.javascript-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });
    const calls = result.candidates.filter(c => c.relationKind === 'calls');
    assert.equal(calls.length, 0, 'Dynamic call must not produce CONFIRMED calls edge');
  });

  await t.test('7. Verifier language mismatch fails closed', async () => {
    const tsCtx = createContext({ 'src/a.ts': 'export function a() {}' });
    await assert.rejects(async () => {
      await runLanguageAdapter({
        registry: adapterReg,
        adapterId: 'trace.typescript-adapter',
        context: tsCtx,
        verifierRegistry: verifierReg,
        verifierId: 'trace.javascript-semantic-verifier'
      });
    }, (err) => {
      assert.equal(err.code, 'ERR_ADAPTER_VERIFIER_MISMATCH');
      return true;
    });
  });

  await t.test('8. Result semantic modification with repaired hash fails deep verification', async () => {
    const src = 'export function validFn() {}\n';
    const ctx = createContext({ 'src/valid.js': src });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.javascript-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.javascript-semantic-verifier'
    });

    const tamperedCandidates = result.candidates.map(c => {
      if (c.candidateKey.includes('validFn')) {
        return { ...c, name: 'tamperedFn', canonicalSymbol: 'tamperedFn' };
      }
      return c;
    });
    const tamperedPayload = { ...result, candidates: tamperedCandidates };
    const hashPayload = { ...tamperedPayload };
    delete hashPayload.resultSha256;
    const newHash = sha256(JSON.stringify(hashPayload));
    const tamperedResult = { ...tamperedPayload, resultSha256: newHash };

    await assert.rejects(async () => {
      await verifyLanguageAdapterResult(tamperedResult, {
        registry: adapterReg,
        context: ctx,
        verifierRegistry: verifierReg
      });
    });
  });

  await t.test('9. Verified unsupportedSemanticConfirmedCount remains strictly 0', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0, 'WRONG CONFIRMED must strictly be 0');
  });
});

// ============================================================
// TRACE-027A CORRECTION — NEGATIVE REGRESSION MATRIX
// ============================================================
test('TRACE-027A Correction: Negative Regression Matrix (unsupportedSemanticConfirmedCount = 0)', async (t) => {
  const tsAdapterReg = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
  const tsVerifierReg = createLanguageVerifierRegistry([createTypeScriptVerifier()]);
  const jsAdapterReg = createLanguageAdapterRegistry([createJavaScriptAdapter()]);
  const jsVerifierReg = createLanguageVerifierRegistry([createJavaScriptVerifier()]);
  let unsupportedSemanticConfirmedCount = 0;

  // --- A. Wrong imported function target file ---
  await t.test('A. Wrong imported function target file is rejected', async () => {
    const aTs = 'export function execute() { return "A"; }\n';
    const bTs = 'export function execute() { return "B"; }\n';
    const callerTs = [
      'import { execute } from "./a";',
      'export function run() {',
      '  execute();',
      '}'
    ].join('\n');

    const sources = { 'src/a.ts': aTs, 'src/b.ts': bTs, 'src/caller.ts': callerTs };
    const ctx = createContext(sources);
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const result = await runLanguageAdapter({
      registry: tsAdapterReg,
      adapterId: 'trace.typescript-adapter',
      context: ctx,
      verifierRegistry: tsVerifierReg,
      verifierId: 'trace.typescript-semantic-verifier'
    });
    const correctCall = result.candidates.find(c =>
      c.relationKind === 'calls' && c.from === 'callable:src/caller.ts:run' && c.to === 'callable:src/a.ts:execute'
    );
    assert.ok(correctCall, 'Correct imported call to a.ts:execute must be confirmed');

    const wrongClaim = {
      candidateKey: 'calls:callable:src/caller.ts:run:callable:src/b.ts:execute',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/caller.ts:run', nodeKind: 'callable', name: 'run', canonicalSymbol: 'run',
          sourceAnchor: { file: 'src/caller.ts', line: 2, column: 16, sourceSha256: sha256(Buffer.from(callerTs, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/b.ts:execute', nodeKind: 'callable', name: 'execute', canonicalSymbol: 'execute',
          sourceAnchor: { file: 'src/b.ts', line: 1, column: 16, sourceSha256: sha256(Buffer.from(bTs, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongClaim }, ctx);
    assert.equal(decision.verified, false, 'Wrong imported target file must be rejected');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- B. Wrong imported alias target file ---
  await t.test('B. Wrong imported alias target file is rejected', async () => {
    const aTs = 'export function execute() { return "A"; }\n';
    const bTs = 'export function execute() { return "B"; }\n';
    const callerTs = [
      'import { execute as runTarget } from "./a";',
      'export function caller() {',
      '  runTarget();',
      '}'
    ].join('\n');

    const sources = { 'src/a.ts': aTs, 'src/b.ts': bTs, 'src/caller.ts': callerTs };
    const ctx = createContext(sources);
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier'
    });
    const correctCall = result.candidates.find(c => c.relationKind === 'calls' && c.to === 'callable:src/a.ts:execute');
    assert.ok(correctCall, 'Alias import must resolve to a.ts:execute');

    const wrongClaim = {
      candidateKey: 'calls:callable:src/caller.ts:caller:callable:src/b.ts:execute',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/caller.ts:caller', nodeKind: 'callable', name: 'caller', canonicalSymbol: 'caller',
          sourceAnchor: { file: 'src/caller.ts', line: 2, column: 16, sourceSha256: sha256(Buffer.from(callerTs, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/b.ts:execute', nodeKind: 'callable', name: 'execute', canonicalSymbol: 'execute',
          sourceAnchor: { file: 'src/b.ts', line: 1, column: 16, sourceSha256: sha256(Buffer.from(bTs, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongClaim }, ctx);
    assert.equal(decision.verified, false, 'Wrong alias target file must be rejected');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- C. Alpha CONTAINS Beta.method ---
  await t.test('C. Alpha CONTAINS Beta.betaMethod is rejected', async () => {
    const source = [
      'export class Alpha {',
      '  alphaMethod() {}',
      '}',
      'export class Beta {',
      '  betaMethod() {}',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/classes.ts': source });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');
    const srcSha = sha256(Buffer.from(source, 'utf8'));

    const wrongContains = {
      candidateKey: 'contains:type:src/classes.ts:Alpha:callable:src/classes.ts:Beta.betaMethod',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'contains',
      endpoints: {
        from: { candidateKey: 'type:src/classes.ts:Alpha', nodeKind: 'type', name: 'Alpha', canonicalSymbol: 'Alpha',
          sourceAnchor: { file: 'src/classes.ts', line: 1, column: 13, sourceSha256: srcSha, commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/classes.ts:Beta.betaMethod', nodeKind: 'callable', name: 'betaMethod', canonicalSymbol: 'Beta.betaMethod',
          sourceAnchor: { file: 'src/classes.ts', line: 5, column: 2, sourceSha256: srcSha, commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongContains }, ctx);
    assert.equal(decision.verified, false, 'Alpha must NOT contain Beta.betaMethod');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- D. Beta CONTAINS Alpha.method ---
  await t.test('D. Beta CONTAINS Alpha.alphaMethod is rejected', async () => {
    const source = [
      'export class Alpha {',
      '  alphaMethod() {}',
      '}',
      'export class Beta {',
      '  betaMethod() {}',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/classes.ts': source });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');
    const srcSha = sha256(Buffer.from(source, 'utf8'));

    const wrongContains = {
      candidateKey: 'contains:type:src/classes.ts:Beta:callable:src/classes.ts:Alpha.alphaMethod',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'contains',
      endpoints: {
        from: { candidateKey: 'type:src/classes.ts:Beta', nodeKind: 'type', name: 'Beta', canonicalSymbol: 'Beta',
          sourceAnchor: { file: 'src/classes.ts', line: 4, column: 13, sourceSha256: srcSha, commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/classes.ts:Alpha.alphaMethod', nodeKind: 'callable', name: 'alphaMethod', canonicalSymbol: 'Alpha.alphaMethod',
          sourceAnchor: { file: 'src/classes.ts', line: 2, column: 2, sourceSha256: srcSha, commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongContains }, ctx);
    assert.equal(decision.verified, false, 'Beta must NOT contain Alpha.alphaMethod');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- E. Wrong NestJS routes_to handler ---
  await t.test('E. Wrong NestJS routes_to handler is rejected', async () => {
    const controllerTs = [
      'import { Controller, Get, Post } from "@nestjs/common";',
      '', '@Controller("accounts")', 'export class AccountController {',
      '  @Get(":id")', '  getAccount() {}', '',
      '  @Post("create")', '  createAccount() {}', '}'
    ].join('\n');
    const ctx = createContext({ 'src/ctrl.ts': controllerTs });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');
    const srcSha = sha256(Buffer.from(controllerTs, 'utf8'));

    const wrongRoutesTo = {
      candidateKey: 'routes_to:endpoint:src/ctrl.ts:GET:/accounts/:id:callable:src/ctrl.ts:AccountController.createAccount',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'routes_to',
      endpoints: {
        from: { candidateKey: 'endpoint:src/ctrl.ts:GET:/accounts/:id', nodeKind: 'endpoint',
          name: 'GET /accounts/:id', canonicalSymbol: 'AccountController.getAccount [GET /accounts/:id]',
          sourceAnchor: { file: 'src/ctrl.ts', line: 5, column: 2, sourceSha256: srcSha, commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/ctrl.ts:AccountController.createAccount', nodeKind: 'callable',
          name: 'createAccount', canonicalSymbol: 'AccountController.createAccount',
          sourceAnchor: { file: 'src/ctrl.ts', line: 9, column: 2, sourceSha256: srcSha, commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongRoutesTo }, ctx);
    assert.equal(decision.verified, false, 'GET /accounts/:id must NOT route to createAccount');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- F. Reversed NestJS routes_to handler ---
  await t.test('F. Reversed NestJS routes_to handler is rejected', async () => {
    const controllerTs = [
      'import { Controller, Get, Post } from "@nestjs/common";',
      '', '@Controller("accounts")', 'export class AccountController {',
      '  @Get(":id")', '  getAccount() {}', '',
      '  @Post("create")', '  createAccount() {}', '}'
    ].join('\n');
    const ctx = createContext({ 'src/ctrl.ts': controllerTs });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');
    const srcSha = sha256(Buffer.from(controllerTs, 'utf8'));

    const reversedRoutesTo = {
      candidateKey: 'routes_to:endpoint:src/ctrl.ts:POST:/accounts/create:callable:src/ctrl.ts:AccountController.getAccount',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'routes_to',
      endpoints: {
        from: { candidateKey: 'endpoint:src/ctrl.ts:POST:/accounts/create', nodeKind: 'endpoint',
          name: 'POST /accounts/create', canonicalSymbol: 'AccountController.createAccount [POST /accounts/create]',
          sourceAnchor: { file: 'src/ctrl.ts', line: 8, column: 2, sourceSha256: srcSha, commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/ctrl.ts:AccountController.getAccount', nodeKind: 'callable',
          name: 'getAccount', canonicalSymbol: 'AccountController.getAccount',
          sourceAnchor: { file: 'src/ctrl.ts', line: 6, column: 2, sourceSha256: srcSha, commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: reversedRoutesTo }, ctx);
    assert.equal(decision.verified, false, 'POST /accounts/create must NOT route to getAccount');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- G. Same-name Service wrong file ---
  await t.test('G. Same-name Service wrong file is rejected (DI exact identity)', async () => {
    const svcA = ['export class AccountService {', '  getAccount() { return "A"; }', '}'].join('\n');
    const svcB = ['export class AccountService {', '  getAccount() { return "B"; }', '}'].join('\n');
    const ctrl = [
      'import { AccountService } from "./service-a";',
      'export class Ctrl {',
      '  constructor(private readonly svc: AccountService) {}',
      '  action() { return this.svc.getAccount(); }',
      '}'
    ].join('\n');
    const sources = { 'src/service-a.ts': svcA, 'src/service-b.ts': svcB, 'src/ctrl.ts': ctrl };
    const ctx = createContext(sources);
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier'
    });
    const correctCall = result.candidates.find(c => c.relationKind === 'calls' && c.to === 'callable:src/service-a.ts:AccountService.getAccount');
    assert.ok(correctCall, 'DI call must resolve to service-a.ts');

    const wrongDI = {
      candidateKey: 'calls:callable:src/ctrl.ts:Ctrl.action:callable:src/service-b.ts:AccountService.getAccount',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/ctrl.ts:Ctrl.action', nodeKind: 'callable', name: 'action', canonicalSymbol: 'Ctrl.action',
          sourceAnchor: { file: 'src/ctrl.ts', line: 4, column: 2, sourceSha256: sha256(Buffer.from(ctrl, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/service-b.ts:AccountService.getAccount', nodeKind: 'callable', name: 'getAccount', canonicalSymbol: 'AccountService.getAccount',
          sourceAnchor: { file: 'src/service-b.ts', line: 2, column: 2, sourceSha256: sha256(Buffer.from(svcB, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongDI }, ctx);
    assert.equal(decision.verified, false, 'DI must NOT resolve to service-b.ts');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- H. Same-name Repository wrong file ---
  await t.test('H. Same-name Repository wrong file is rejected', async () => {
    const repoA = ['export class Repo {', '  find() { return "A"; }', '}'].join('\n');
    const repoB = ['export class Repo {', '  find() { return "B"; }', '}'].join('\n');
    const svc = [
      'import { Repo } from "./repo-a";',
      'export class Svc {',
      '  constructor(private readonly r: Repo) {}',
      '  get() { return this.r.find(); }',
      '}'
    ].join('\n');
    const sources = { 'src/repo-a.ts': repoA, 'src/repo-b.ts': repoB, 'src/svc.ts': svc };
    const ctx = createContext(sources);
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const wrongRepo = {
      candidateKey: 'calls:callable:src/svc.ts:Svc.get:callable:src/repo-b.ts:Repo.find',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/svc.ts:Svc.get', nodeKind: 'callable', name: 'get', canonicalSymbol: 'Svc.get',
          sourceAnchor: { file: 'src/svc.ts', line: 4, column: 2, sourceSha256: sha256(Buffer.from(svc, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/repo-b.ts:Repo.find', nodeKind: 'callable', name: 'find', canonicalSymbol: 'Repo.find',
          sourceAnchor: { file: 'src/repo-b.ts', line: 2, column: 2, sourceSha256: sha256(Buffer.from(repoB, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongRepo }, ctx);
    assert.equal(decision.verified, false, 'Must NOT resolve to repo-b.ts');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- I. Local function shadowing ---
  await t.test('I. Local function shadowing rejects false outer->top-level call', async () => {
    const source = [
      'export function execute() { return "top"; }',
      '', 'export function outer() {',
      '  function execute() { return "nested"; }',
      '  execute();', '}'
    ].join('\n');
    const ctx = createContext({ 'src/shadow.ts': source });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');
    const srcSha = sha256(Buffer.from(source, 'utf8'));

    const wrongShadow = {
      candidateKey: 'calls:callable:src/shadow.ts:outer:callable:src/shadow.ts:execute',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/shadow.ts:outer', nodeKind: 'callable', name: 'outer', canonicalSymbol: 'outer',
          sourceAnchor: { file: 'src/shadow.ts', line: 3, column: 16, sourceSha256: srcSha, commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/shadow.ts:execute', nodeKind: 'callable', name: 'execute', canonicalSymbol: 'execute',
          sourceAnchor: { file: 'src/shadow.ts', line: 1, column: 16, sourceSha256: srcSha, commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongShadow }, ctx);
    // Verifier must NOT confirm: the call in outer() binds to nested execute, not top-level
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- J. JavaScript ESM same-name wrong target ---
  await t.test('J. JavaScript ESM same-name wrong target is rejected', async () => {
    const aJs = 'export function proc() { return "A"; }\n';
    const bJs = 'export function proc() { return "B"; }\n';
    const callerJs = ['import { proc } from "./a.js";', 'export function run() { proc(); }'].join('\n');
    const sources = { 'src/a.js': aJs, 'src/b.js': bJs, 'src/caller.js': callerJs };
    const ctx = createContext(sources);
    const jsVerifier = jsVerifierReg.get('trace.javascript-semantic-verifier');

    const result = await runLanguageAdapter({
      registry: jsAdapterReg, adapterId: 'trace.javascript-adapter', context: ctx,
      verifierRegistry: jsVerifierReg, verifierId: 'trace.javascript-semantic-verifier'
    });
    assert.ok(result.candidates.find(c => c.relationKind === 'calls' && c.to === 'callable:src/a.js:proc'), 'JS ESM must resolve to a.js');

    const wrongClaim = {
      candidateKey: 'calls:callable:src/caller.js:run:callable:src/b.js:proc',
      candidateType: 'RELATION', languageId: 'javascript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/caller.js:run', nodeKind: 'callable', name: 'run', canonicalSymbol: 'run',
          sourceAnchor: { file: 'src/caller.js', line: 2, column: 16, sourceSha256: sha256(Buffer.from(callerJs, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/b.js:proc', nodeKind: 'callable', name: 'proc', canonicalSymbol: 'proc',
          sourceAnchor: { file: 'src/b.js', line: 1, column: 16, sourceSha256: sha256(Buffer.from(bJs, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await jsVerifier.verifyClaim({ claim: wrongClaim }, ctx);
    assert.equal(decision.verified, false, 'JS ESM must NOT resolve to b.js');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- K. Static CommonJS same-name wrong target ---
  await t.test('K. Static CommonJS same-name wrong target is rejected', async () => {
    const aJs = 'function exec() { return "A"; }\nmodule.exports = { exec };\n';
    const bJs = 'function exec() { return "B"; }\nmodule.exports = { exec };\n';
    const callerJs = 'const a = require("./a.js");\nfunction run() { a.exec(); }\n';
    const sources = { 'src/a.js': aJs, 'src/b.js': bJs, 'src/caller.js': callerJs };
    const ctx = createContext(sources);
    const jsVerifier = jsVerifierReg.get('trace.javascript-semantic-verifier');

    const wrongCjs = {
      candidateKey: 'calls:callable:src/caller.js:run:callable:src/b.js:exec',
      candidateType: 'RELATION', languageId: 'javascript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/caller.js:run', nodeKind: 'callable', name: 'run', canonicalSymbol: 'run',
          sourceAnchor: { file: 'src/caller.js', line: 2, column: 9, sourceSha256: sha256(Buffer.from(callerJs, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/b.js:exec', nodeKind: 'callable', name: 'exec', canonicalSymbol: 'exec',
          sourceAnchor: { file: 'src/b.js', line: 1, column: 9, sourceSha256: sha256(Buffer.from(bJs, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await jsVerifier.verifyClaim({ claim: wrongCjs }, ctx);
    assert.equal(decision.verified, false, 'CJS must NOT resolve to b.js');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- L. Nonexistent symbol with real source SHA ---
  await t.test('L. Nonexistent symbol with real source SHA is rejected', async () => {
    const source = 'export function realFn() {}\n';
    const ctx = createContext({ 'src/real.ts': source });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const fakeClaim = {
      candidateKey: 'callable:src/real.ts:ghostFn',
      candidateType: 'NODE',
      languageId: 'typescript',
      nodeKind: 'callable',
      name: 'ghostFn',
      canonicalSymbol: 'ghostFn',
      sourceAnchor: {
        file: 'src/real.ts', line: 1, column: 16,
        sourceSha256: sha256(Buffer.from(source, 'utf8')), commitHash: COMMIT
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: fakeClaim }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- M. Nonexistent call between real callables ---
  await t.test('M. Nonexistent call between real callables is rejected', async () => {
    const source = 'export function fnA() {}\nexport function fnB() {}\n';
    const ctx = createContext({ 'src/fns.ts': source });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');
    const srcSha = sha256(Buffer.from(source, 'utf8'));

    const fakeCallClaim = {
      candidateKey: 'calls:callable:src/fns.ts:fnA:callable:src/fns.ts:fnB',
      candidateType: 'RELATION',
      languageId: 'typescript',
      relationKind: 'calls',
      endpoints: {
        from: {
          candidateKey: 'callable:src/fns.ts:fnA',
          nodeKind: 'callable', name: 'fnA', canonicalSymbol: 'fnA',
          sourceAnchor: { file: 'src/fns.ts', line: 1, column: 16, sourceSha256: srcSha, commitHash: COMMIT }
        },
        to: {
          candidateKey: 'callable:src/fns.ts:fnB',
          nodeKind: 'callable', name: 'fnB', canonicalSymbol: 'fnB',
          sourceAnchor: { file: 'src/fns.ts', line: 2, column: 16, sourceSha256: srcSha, commitHash: COMMIT }
        }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: fakeCallClaim }, ctx);
    assert.equal(decision.verified, false, 'Nonexistent call must be rejected');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- N. Wrong source coordinates ---
  await t.test('N. Wrong source coordinates are rejected', async () => {
    const source = 'export function target() {}\n';
    const ctx = createContext({ 'src/target.ts': source });
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const wrongCoord = {
      candidateKey: 'callable:src/target.ts:target',
      candidateType: 'NODE',
      languageId: 'typescript',
      nodeKind: 'callable',
      name: 'target',
      canonicalSymbol: 'target',
      sourceAnchor: {
        file: 'src/target.ts', line: 50, column: 50,
        sourceSha256: sha256(Buffer.from(source, 'utf8')), commitHash: COMMIT
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: wrongCoord }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- O. Dynamic route ---
  await t.test('O. Dynamic NestJS route produces no endpoint', async () => {
    const src = ['import { Controller, Get } from "@nestjs/common";', 'const d = f();',
      '@Controller("t")', 'export class D { @Get(d) h() {} }'].join('\n');
    const ctx = createContext({ 'src/d.ts': src });
    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier' });
    assert.equal(result.candidates.filter(c => c.nodeKind === 'endpoint').length, 0);
  });

  // --- P. Dynamic require ---
  await t.test('P. Dynamic require produces no call', async () => {
    const src = 'export function loader(n) { const m = require(n); m.run(); }\n';
    const ctx = createContext({ 'src/dr.js': src });
    const result = await runLanguageAdapter({
      registry: jsAdapterReg, adapterId: 'trace.javascript-adapter', context: ctx,
      verifierRegistry: jsVerifierReg, verifierId: 'trace.javascript-semantic-verifier' });
    assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 0);
  });

  // --- Q. Adapter assertion changed to unsupported target ---
  await t.test('Q. Fabricated adapter assertion is rejected by verifier', async () => {
    const aTs = 'export function real() {}\n';
    const bTs = 'export function fake() {}\n';
    const callerTs = 'import { real } from "./a";\nexport function caller() { real(); }\n';
    const sources = { 'src/a.ts': aTs, 'src/b.ts': bTs, 'src/caller.ts': callerTs };
    const ctx = createContext(sources);
    const tsVerifier = tsVerifierReg.get('trace.typescript-semantic-verifier');

    const fabricated = {
      candidateKey: 'calls:callable:src/caller.ts:caller:callable:src/b.ts:fake',
      candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      endpoints: {
        from: { candidateKey: 'callable:src/caller.ts:caller', nodeKind: 'callable', name: 'caller', canonicalSymbol: 'caller',
          sourceAnchor: { file: 'src/caller.ts', line: 2, column: 16, sourceSha256: sha256(Buffer.from(callerTs, 'utf8')), commitHash: COMMIT } },
        to: { candidateKey: 'callable:src/b.ts:fake', nodeKind: 'callable', name: 'fake', canonicalSymbol: 'fake',
          sourceAnchor: { file: 'src/b.ts', line: 1, column: 16, sourceSha256: sha256(Buffer.from(bTs, 'utf8')), commitHash: COMMIT } }
      }
    };
    const decision = await tsVerifier.verifyClaim({ claim: fabricated }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  // --- R. Repaired-hash semantic result tamper ---
  await t.test('R. Repaired-hash result tamper fails deep verification', async () => {
    const aTs = 'export function orig() {}\n';
    const bTs = 'export function tamp() {}\n';
    const callerTs = 'import { orig } from "./a";\nexport function caller() { orig(); }\n';
    const sources = { 'src/a.ts': aTs, 'src/b.ts': bTs, 'src/caller.ts': callerTs };
    const ctx = createContext(sources);

    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier'
    });

    const tampered = result.candidates.map(c => {
      if (c.relationKind === 'calls' && c.to === 'callable:src/a.ts:orig') return { ...c, to: 'callable:src/b.ts:tamp' };
      return c;
    });
    const tp = { ...result, candidates: tampered };
    const hp = { ...tp }; delete hp.resultSha256;
    const tamperedResult = { ...tp, resultSha256: sha256(JSON.stringify(hp)) };

    await assert.rejects(async () => {
      await verifyLanguageAdapterResult(tamperedResult, {
        registry: tsAdapterReg, context: ctx, verifierRegistry: tsVerifierReg });
    });
  });

  // --- Final invariant ---
  await t.test('INVARIANT: unsupportedSemanticConfirmedCount = 0', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0, 'WRONG CONFIRMED must strictly be 0');
  });
});

// ============================================================
// TRACE-027A CORRECTION — POSITIVE REGRESSION MATRIX
// ============================================================
test('TRACE-027A Correction: Positive Regression Matrix', async (t) => {
  const tsAdapterReg = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
  const tsVerifierReg = createLanguageVerifierRegistry([createTypeScriptVerifier()]);
  const jsAdapterReg = createLanguageAdapterRegistry([createJavaScriptAdapter()]);
  const jsVerifierReg = createLanguageVerifierRegistry([createJavaScriptVerifier()]);

  await t.test('Import alias resolves correctly to original export', async () => {
    const modTs = 'export function execute() { return 42; }\n';
    const callerTs = 'import { execute as runIt } from "./mod";\nexport function caller() { runIt(); }\n';
    const sources = { 'src/mod.ts': modTs, 'src/caller.ts': callerTs };
    const ctx = createContext(sources);
    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier'
    });
    const call = result.candidates.find(c => c.relationKind === 'calls' && c.to === 'callable:src/mod.ts:execute');
    assert.ok(call, 'Import alias must resolve correctly');
    assert.ok(call.verificationReceipt);
  });

  await t.test('JavaScript ESM exact imported call with disambiguation', async () => {
    const aJs = 'export function helper() { return 1; }\n';
    const bJs = 'export function helper() { return 2; }\n';
    const callerJs = 'import { helper } from "./a.js";\nexport function main() { helper(); }\n';
    const sources = { 'src/a.js': aJs, 'src/b.js': bJs, 'src/caller.js': callerJs };
    const ctx = createContext(sources);
    const result = await runLanguageAdapter({
      registry: jsAdapterReg, adapterId: 'trace.javascript-adapter', context: ctx,
      verifierRegistry: jsVerifierReg, verifierId: 'trace.javascript-semantic-verifier'
    });
    const call = result.candidates.find(c => c.relationKind === 'calls' && c.to === 'callable:src/a.js:helper');
    assert.ok(call, 'JS ESM must resolve to a.js:helper');
    assert.ok(call.verificationReceipt);
    assert.equal(result.candidates.find(c => c.relationKind === 'calls' && c.to === 'callable:src/b.js:helper'), undefined);
  });

  await t.test('Determinism: same-name classes produce identical hashes', async () => {
    const aTs = 'export class Svc { run() {} }\n';
    const bTs = 'export class Svc { run() {} }\n';
    const cTs = [
      'import { Svc } from "./a";', 'export class C {',
      '  constructor(private readonly s: Svc) {}',
      '  exec() { return this.s.run(); }', '}'
    ].join('\n');
    const sources = { 'src/a.ts': aTs, 'src/b.ts': bTs, 'src/c.ts': cTs };
    const ctxA = createContext(sources);
    const ctxB = createContext(sources);
    const rA = await runLanguageAdapter({ registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctxA, verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier' });
    const rB = await runLanguageAdapter({ registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctxB, verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier' });
    assert.equal(rA.resultSha256, rB.resultSha256, 'Must be byte-identical');
    const call = rA.candidates.find(c => c.relationKind === 'calls' && c.from === 'callable:src/c.ts:C.exec');
    assert.ok(call);
    assert.equal(call.to, 'callable:src/a.ts:Svc.run', 'DI must resolve to imported a.ts');
  });

  await t.test('NestJS correct routes_to with exact identity', async () => {
    const ctrl = [
      'import { Controller, Get, Post } from "@nestjs/common";', '',
      '@Controller("items")', 'export class ItemCtrl {',
      '  @Get(":id")', '  getItem() {}', '',
      '  @Post()', '  createItem() {}', '}'
    ].join('\n');
    const ctx = createContext({ 'src/item.ts': ctrl });
    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier'
    });
    const getRoute = result.candidates.find(c => c.relationKind === 'routes_to' && c.from.includes('GET'));
    assert.ok(getRoute);
    assert.equal(getRoute.to, 'callable:src/item.ts:ItemCtrl.getItem');
    assert.ok(getRoute.verificationReceipt);
    const postRoute = result.candidates.find(c => c.relationKind === 'routes_to' && c.from.includes('POST'));
    assert.ok(postRoute);
    assert.equal(postRoute.to, 'callable:src/item.ts:ItemCtrl.createItem');
    assert.ok(postRoute.verificationReceipt);
  });

  await t.test('Exact contains: Alpha->alphaMethod, Beta->betaMethod only', async () => {
    const source = ['export class Alpha {', '  alphaMethod() {}', '}',
      'export class Beta {', '  betaMethod() {}', '}'].join('\n');
    const ctx = createContext({ 'src/classes.ts': source });
    const result = await runLanguageAdapter({
      registry: tsAdapterReg, adapterId: 'trace.typescript-adapter', context: ctx,
      verifierRegistry: tsVerifierReg, verifierId: 'trace.typescript-semantic-verifier'
    });
    assert.ok(result.candidates.find(c => c.relationKind === 'contains' && c.from === 'type:src/classes.ts:Alpha' && c.to === 'callable:src/classes.ts:Alpha.alphaMethod'));
    assert.ok(result.candidates.find(c => c.relationKind === 'contains' && c.from === 'type:src/classes.ts:Beta' && c.to === 'callable:src/classes.ts:Beta.betaMethod'));
    assert.equal(result.candidates.find(c => c.relationKind === 'contains' &&
      ((c.from.includes('Alpha') && c.to.includes('Beta')) || (c.from.includes('Beta') && c.to.includes('Alpha')))), undefined, 'No cross-containment');
  });
});

// TRACE-030B nine observed WRONG CONFIRMED facts, kept as correction regressions.
for (const [id, language, source] of [
  ['A', 'javascript', 'function target() {} function outer() { function neverInvoked() { target(); } }'],
  ['B', 'typescript', 'function target() {} function outer() { function neverInvoked() { target(); } }'],
  ['C', 'javascript', 'function target() {} function outer() { const neverInvoked = () => target(); }'],
  ['D', 'typescript', 'function target() {} function outer() { const neverInvoked = () => target(); }'],
  ['E', 'javascript', 'function original() { return 1; } function replacement() { return 2; } original = replacement; function caller() { return original(); }']
]) {
  test(`TRACE-030B fact ${id}: ${language} unsupported call must not be CONFIRMED`, async () => {
    const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
    const context = createContext({ ['audit.' + (language === 'javascript' ? 'js' : 'ts')]: source });
    const registry = createLanguageAdapterRegistry([adapter]);
    const verifierRegistry = createLanguageVerifierRegistry([verifier]);
    const result = await runLanguageAdapter({ registry, adapterId: adapter.descriptor.adapterId,
      verifierRegistry, verifierId: verifier.descriptor.verifierId, context });
    const wrong = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
    assert.equal(wrong.length, 0, 'Unsupported semantic call was CONFIRMED.');
    await verifyLanguageAdapterResult(result, { registry, verifierRegistry, context });
  });
}
for (const [id, language, kind] of [
  ['F', 'javascript', 'callsite'], ['G', 'typescript', 'callsite'],
  ['H', 'javascript', 'module'], ['I', 'typescript', 'module']
]) {
  test(`TRACE-030B fact ${id}: ${language} repaired ${kind} forgery must fail semantic deep verification`, async () => {
    const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
    const context = createContext({ ['audit.' + (language === 'javascript' ? 'js' : 'ts')]:
      'function target() { return 1; } function caller() { return target(); }' });
    const registry = createLanguageAdapterRegistry([adapter]);
    const verifierRegistry = createLanguageVerifierRegistry([verifier]);
    const genuine = await runLanguageAdapter({ registry, adapterId: adapter.descriptor.adapterId,
      verifierRegistry, verifierId: verifier.descriptor.verifierId, context });
    assert.equal((await verifyLanguageAdapterResult(genuine, { registry, verifierRegistry, context })).valid, true);
    const forged = await repairedSemanticForgery(adapter, verifier, context, kind);
    // Outer result and inner IR are validly serialized; only semantic truth can reject.
    const { resultSha256, ...payload } = forged;
    const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value)
      : Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
      : `{${Object.keys(value).sort((a,b) => a.localeCompare(b, 'en')).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    assert.equal(sha256(canonical(payload)), resultSha256);
    assert.equal(verifyLanguageNeutralIR(forged.ir, { expectedCommit: COMMIT, requireClean: true }).valid, true);
    await assert.rejects(verifyLanguageAdapterResult(forged, { registry, verifierRegistry, context }),
      error => error.code === 'ERR_ADAPTER_VERIFIER_REJECTED');
  });
}

for (const language of ['javascript', 'typescript']) {
  test(`TRACE-030 correction independent ${language} callable ownership and writes`, async t => {
    const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();
    const registry = createLanguageAdapterRegistry([adapter]);
    const verifierRegistry = createLanguageVerifierRegistry([verifier]);
    for (const [name, body] of [
      ['nested declaration', 'function neverInvoked() { target(); }'],
      ['nested expression', 'const neverInvoked = function () { target(); };'],
      ['nested lambda', 'const neverInvoked = () => target();'],
      ['nested method', 'const object = { method() { target(); } };'],
      ['nested constructor', 'class NeverInvoked { constructor() { target(); } }'],
      ['nested getter', 'const object = { get value() { return target(); } };'],
      ['nested class initializer', 'class NeverInvoked { value = target(); }']
    ]) {
      await t.test(name, async () => {
        const file = 'boundary.' + (language === 'javascript' ? 'js' : 'ts');
        const source = `function target() { return 1; } function outer() { ${body} }`;
        const context = createContext({ [file]: source });
        const raw = await adapter.analyze(context);
        assert.equal(raw.candidates.filter(c => c.relationKind === 'calls').length, 0);
        const caller = raw.candidates.find(c => c.nodeKind === 'callable' && c.name === 'outer');
        const callee = raw.candidates.find(c => c.nodeKind === 'callable' && c.name === 'target');
        const ts = loadTypeScript();
        const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
        let position;
        const find = node => {
          if (ts.isCallExpression(node) && node.expression.getText(ast) === 'target') {
            position = ast.getLineAndCharacterOfPosition(node.getStart(ast));
          }
          ts.forEachChild(node, find);
        };
        find(ast);
        assert.ok(position);
        const assertion = {
          candidateKey: 'audit:unsupported:call', candidateType: 'RELATION', languageId: language,
          relationKind: 'calls', from: caller.candidateKey, to: callee.candidateKey,
          verificationState: 'CONFIRMED', evidence: [{ type: 'EXACT_RELATION', proof: 'EXACT_CALL',
            verificationState: 'CONFIRMED', sourceAnchor: { file, line: position.line + 1,
              column: position.character, sourceSha256: sha256(source), commitHash: COMMIT } }]
        };
        const serializer = { descriptor: verifier.descriptor, async verifyClaim(request, ctx) {
          return request.claim.candidateKey === assertion.candidateKey
            ? { verified: true, evidence: { verifier: verifier.descriptor.verifierId,
              relationKind: 'calls', established: assertion.candidateKey } }
            : verifier.verifyClaim(request, ctx);
        } };
        const forged = await runLanguageAdapter({
          registry: createLanguageAdapterRegistry([{ descriptor: adapter.descriptor,
            analyze: async () => ({ ...raw, candidates: [...raw.candidates, assertion] }) }]),
          adapterId: adapter.descriptor.adapterId, context,
          verifierRegistry: createLanguageVerifierRegistry([serializer]), verifierId: verifier.descriptor.verifierId
        });
        await assert.rejects(verifyLanguageAdapterResult(forged, { registry, verifierRegistry, context }),
          error => error.code === 'ERR_ADAPTER_VERIFIER_REJECTED');
      });
    }
    for (const write of ['original = replacement;', 'original += replacement;',
      '[original] = [replacement];', '({ original } = { original: replacement });',
      'for (original of [replacement]) {}', 'for (var original of [replacement]) {}',
      'for (original in {}) {}', 'original++;', 'original--;']) {
      await t.test('write syntax ' + write.split(' ')[0], async () => {
        const source = `function original() { return 1; } function replacement() { return 2; } ${write} function caller() { return original(); }`;
        const file = 'write.' + (language === 'javascript' ? 'js' : 'ts');
        const context = createContext({ ['write.' + (language === 'javascript' ? 'js' : 'ts')]:
          source });
        const result = await runLanguageAdapter({ registry, verifierRegistry, context,
          adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId });
        assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 0);
        await verifyLanguageAdapterResult(result, { registry, verifierRegistry, context });
        const caller = result.candidates.find(c => c.nodeKind === 'callable' && c.name === 'caller');
        const callee = result.candidates.find(c => c.nodeKind === 'callable' && c.name === 'original');
        const decision = await verifier.verifyClaim({ claim: {
          candidateKey: 'audit:reassigned:call', candidateType: 'RELATION', languageId: language,
          relationKind: 'calls', endpoints: { from: caller, to: callee },
          evidence: [{ proof: 'EXACT_CALL', sourceAnchor: { file, line: 1,
            column: source.lastIndexOf('original()'), sourceSha256: sha256(source), commitHash: COMMIT } }]
        } }, context);
        assert.equal(decision.verified, false);
      });
    }
    await t.test('imported reassigned callable fails closed while immutable call stays proven', async () => {
      for (const reassigned of [false, true]) {
        const origin = 'origin.' + (language === 'javascript' ? 'js' : 'ts');
        const context = createContext({
          [origin]: `export function original() { return 1; } function replacement() { return 2; } ${reassigned ? 'original = replacement;' : ''}`,
          ['caller.' + (language === 'javascript' ? 'js' : 'ts')]: `import { original } from "./${origin}"; function caller() { return original(); }`
        });
        const result = await runLanguageAdapter({ registry, verifierRegistry, context,
          adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId });
        assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, reassigned ? 0 : 1);
      }
    });
  });
}

test('TRACE-030 v5 Audit Finding Regressions (FINDING-001, FINDING-002, FINDING-004)', async (t) => {
  const registry = createLanguageAdapterRegistry([createJavaScriptAdapter(), createTypeScriptAdapter()]);
  const verifierRegistry = createLanguageVerifierRegistry([createJavaScriptVerifier(), createTypeScriptVerifier()]);

  for (const language of ['javascript', 'typescript']) {
    const ext = language === 'javascript' ? 'js' : 'ts';
    const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();

    await t.test(`${language} FINDING-001: unexported function import fails closed across adapter and verifier`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function unexportedFunc() { return 42; }\n',
        [callerFile]: `import { unexportedFunc } from './${depFile}';\nexport function caller() { return unexportedFunc(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0, 'Unexported function call must not be extracted as CONFIRMED call');

      // Direct verifier verifyClaim with forged claim must also reject
      const caller = result.candidates.find(c => c.nodeKind === 'callable' && c.name === 'caller');
      const forgedTo = {
        candidateKey: `callable:${depFile}:unexportedFunc`,
        candidateType: 'NODE',
        languageId: language,
        nodeKind: 'callable',
        name: 'unexportedFunc',
        canonicalSymbol: 'unexportedFunc',
        sourceAnchor: { file: depFile, line: 1, column: 9, sourceSha256: sha256(sources[depFile]), commitHash: COMMIT }
      };
      const forgedCallClaim = {
        candidateKey: `calls:${caller.candidateKey}:${forgedTo.candidateKey}`,
        candidateType: 'RELATION',
        languageId: language,
        relationKind: 'calls',
        from: caller.candidateKey,
        to: forgedTo.candidateKey,
        endpoints: { from: caller, to: forgedTo },
        verificationState: 'CONFIRMED',
        evidence: [{
          type: 'EXACT_RELATION',
          verificationState: 'CONFIRMED',
          proof: 'EXACT_CALL',
          sourceAnchor: { file: callerFile, line: 2, column: 34, sourceSha256: sha256(sources[callerFile]), commitHash: COMMIT }
        }]
      };
      const decision = await verifier.verifyClaim({ claim: forgedCallClaim }, context);
      assert.equal(decision.verified, false, 'Direct verifier must reject unexported call');
    });

    await t.test(`${language} FINDING-001: export alias mismatch fails closed`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function localFunc() { return 42; }\nexport { localFunc as otherExport };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0, 'Mismatched export name must not be extracted');
    });

    await t.test(`${language} FINDING-001 positive control: valid named export and export alias are CONFIRMED`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'export function directExport() { return 1; }\nfunction aliasedLocal() { return 2; }\nexport { aliasedLocal as aliasedExport };\n',
        [callerFile]: `import { directExport, aliasedExport } from './${depFile}';\nexport function caller() { return directExport() + aliasedExport(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 2, 'Both valid named export and aliased export must be CONFIRMED');
    });

    await t.test(`${language} FINDING-002: direct verifier rejects out-of-universe claims`, async () => {
      const callerFile = `caller.${ext}`;
      const depFile = `dep.${ext}`;
      const extraFile = `extra.${ext}`;
      const sources = {
        [callerFile]: 'export function caller() { return 1; }\n',
        [depFile]: 'export function depFunc() { return 2; }\n',
        [extraFile]: 'export function extraFunc() { return 3; }\n'
      };
      const context = createLanguageAnalysisContext({
        repositoryRootIdentity: '.',
        git: { commitHash: COMMIT, isClean: true },
        configuration: { sourceFiles: [callerFile, depFile] },
        readSource: async (f) => Buffer.from(sources[f] || '')
      });

      const moduleClaim = {
        candidateKey: `module:${extraFile}`,
        candidateType: 'NODE',
        languageId: language,
        nodeKind: 'module',
        name: extraFile,
        canonicalSymbol: extraFile,
        sourceAnchor: { file: extraFile, line: 1, column: 0, sourceSha256: sha256(sources[extraFile]), commitHash: COMMIT }
      };
      const modDecision = await verifier.verifyClaim({ claim: moduleClaim }, context);
      assert.equal(modDecision.verified, false, 'Direct verifier must reject module claim outside declared universe');

      const callableClaim = {
        candidateKey: `callable:${extraFile}:extraFunc`,
        candidateType: 'NODE',
        languageId: language,
        nodeKind: 'callable',
        name: 'extraFunc',
        canonicalSymbol: 'extraFunc',
        sourceAnchor: { file: extraFile, line: 1, column: 16, sourceSha256: sha256(sources[extraFile]), commitHash: COMMIT }
      };
      const callDecision = await verifier.verifyClaim({ claim: callableClaim }, context);
      assert.equal(callDecision.verified, false, 'Direct verifier must reject callable claim outside declared universe');

      const containsClaim = {
        candidateKey: `contains:module:${extraFile}:callable:${extraFile}:extraFunc`,
        candidateType: 'RELATION',
        languageId: language,
        relationKind: 'contains',
        endpoints: { from: moduleClaim, to: callableClaim },
        sourceAnchor: moduleClaim.sourceAnchor
      };
      const containsDecision = await verifier.verifyClaim({ claim: containsClaim }, context);
      assert.equal(containsDecision.verified, false, 'Direct verifier must reject contains claim outside declared universe');
    });
  }

  await t.test('FINDING-004: normalizePath and JsTsAdapterError do not reflect secrets or host paths', () => {
    const sentinels = [
      'ghp_' + 'A'.repeat(36),
      'Bearer SUPER_SECRET_TOKEN_VALUE',
      '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
      'C:\\Users\\Alice\\secret\\key.pem',
      '/home/alice/.ssh/id_rsa'
    ];

    for (const s of sentinels) {
      assert.throws(() => normalizePath(`C:/Users/${s}/app.js`), (err) => {
        assert.ok(!err.message.includes(s), `Error message must not reflect sentinel: ${err.message}`);
        assert.equal(err.code, 'ERR_JS_TS_CONFIG_UNSUPPORTED');
        return true;
      });

      assert.throws(() => normalizePath(`../${s}/app.js`), (err) => {
        assert.ok(!err.message.includes(s), `Error message must not reflect sentinel: ${err.message}`);
        assert.equal(err.code, 'ERR_JS_TS_CONFIG_UNSUPPORTED');
        return true;
      });

      const err = new JsTsAdapterError('ERR_JS_TS_PARSE_FAILED', `Failed parsing ${s}`);
      assert.ok(!err.message.includes(s), `JsTsAdapterError must sanitize message: ${err.message}`);
      assert.equal(err.message, 'Operation rejected due to invalid or sensitive content.');
    }
  });
});

test('TRACE-030 v5 Owner Review Findings (OWNER-FINDING-001, OWNER-FINDING-002)', async (t) => {
  const registry = createLanguageAdapterRegistry([createJavaScriptAdapter(), createTypeScriptAdapter()]);
  const verifierRegistry = createLanguageVerifierRegistry([createJavaScriptVerifier(), createTypeScriptVerifier()]);

  for (const language of ['javascript', 'typescript']) {
    const ext = language === 'javascript' ? 'js' : 'ts';
    const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();

    // ==========================================
    // OWNER-FINDING-001: SOURCE-UNIVERSE PATH NORMALIZATION
    // ==========================================
    await t.test(`${language} OWNER-FINDING-001: Windows-style backslashes in sourceFiles successfully confirms direct call`, async () => {
      const depFile = `src/dep.${ext}`;
      const callerFile = `src/caller.${ext}`;
      const sources = {
        [depFile]: 'export function targetFunc() { return 42; }\n',
        [callerFile]: `import { targetFunc } from './dep.${ext}';\nexport function caller() { return targetFunc(); }\n`
      };
      // Provide Windows backslashes in context.configuration.sourceFiles
      const winDepFile = `src\\dep.${ext}`;
      const winCallerFile = `src\\caller.${ext}`;
      const context = createLanguageAnalysisContext({
        repositoryRootIdentity: '.',
        git: { commitHash: COMMIT, isClean: true },
        configuration: { sourceFiles: [winCallerFile, winDepFile] },
        readSource: async (f) => {
          const norm = f.replace(/\\/g, '/');
          if (sources[norm]) return Buffer.from(sources[norm]);
          throw new Error('File not found: ' + f);
        }
      });

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1, 'Direct imported call must be CONFIRMED despite Windows backslashes in sourceFiles');
      assert.equal(calls[0].from, `callable:${callerFile}:caller`);
      assert.equal(calls[0].to, `callable:${depFile}:targetFunc`);
    });

    // ==========================================
    // OWNER-FINDING-002: EXPORT-ALIAS RESOLUTION + MUTATION IDENTITY
    // Positive Regressions:
    // ==========================================
    await t.test(`${language} OWNER-FINDING-002 positive: direct named export`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'export function targetFunc() { return 100; }\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].to, `callable:${depFile}:targetFunc`);
    });

    await t.test(`${language} OWNER-FINDING-002 positive: export { localFunc as targetFunc }`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function localFunc() { return 200; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].to, `callable:${depFile}:localFunc`);
    });

    await t.test(`${language} OWNER-FINDING-002 positive: alias collision with unexported local targetFunc`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function targetFunc() { return "unexported"; }\nfunction localFunc() { return "exported"; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1, 'Must extract call to exported localFunc, not the unexported targetFunc');
      assert.equal(calls[0].to, `callable:${depFile}:localFunc`);
    });

    await t.test(`${language} OWNER-FINDING-002 positive: imported alias spelling`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function localFunc() { return 300; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc as clientAlias } from './${depFile}';\nexport function caller() { return clientAlias(); }\n`
      };
      const context = createContext(sources);
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].to, `callable:${depFile}:localFunc`);
    });

    // ==========================================
    // OWNER-FINDING-002: EXPORT-ALIAS RESOLUTION + MUTATION IDENTITY
    // Negative Regressions:
    // ==========================================
    await t.test(`${language} OWNER-FINDING-002 negative: unexported declaration`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function secretFunc() { return 999; }\n',
        [callerFile]: `import { secretFunc } from './${depFile}';\nexport function caller() { return secretFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 0, 'Raw adapter must emit 0 call relations for unexported declaration');

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0);
    });

    await t.test(`${language} OWNER-FINDING-002 negative: wrong export alias`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function localFunc() { return 1; }\nexport { localFunc as someOtherName };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 0, 'Raw adapter must emit 0 call relations for wrong export alias');

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0);
    });

    await t.test(`${language} OWNER-FINDING-002 negative: default/named mismatch`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'export default function defaultFunc() { return 1; }\n',
        [callerFile]: `import { defaultFunc } from './${depFile}';\nexport function caller() { return defaultFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 0, 'Raw adapter must emit 0 call relations for default/named mismatch');

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0);
    });

    await t.test(`${language} OWNER-FINDING-002 negative: export-alias target reassigned/written`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'let localFunc = function() { return 1; };\nexport { localFunc as targetFunc };\nlocalFunc = function() { return 2; };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 0, 'Raw adapter must emit 0 call relations when aliased export target is reassigned');

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0, 'No call relations must be confirmed when target was reassigned');
    });
  }
});

test('TRACE-030 v5 Owner Review Findings (OWNER-FINDING-003)', async (t) => {
  const registry = createLanguageAdapterRegistry([createJavaScriptAdapter(), createTypeScriptAdapter()]);
  const verifierRegistry = createLanguageVerifierRegistry([createJavaScriptVerifier(), createTypeScriptVerifier()]);

  for (const language of ['javascript', 'typescript']) {
    const ext = language === 'javascript' ? 'js' : 'ts';
    const adapter = language === 'javascript' ? createJavaScriptAdapter() : createTypeScriptAdapter();
    const verifier = language === 'javascript' ? createJavaScriptVerifier() : createTypeScriptVerifier();

    // ==========================================
    // OWNER-FINDING-003: EXPORT ALIAS — UNRELATED EXPORT-SPELLING WRITE FALSE REJECTION
    // ==========================================

    await t.test(`${language} OWNER-FINDING-003 POSITIVE 1: unrelated local targetFunc write does not invalidate localFunc call`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'let targetFunc = 0;\ntargetFunc = 1;\nfunction localFunc() { return 42; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);

      // Assert raw adapter emits exact expected call relation
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 1, 'Raw adapter must emit call relation to localFunc');
      assert.equal(rawCalls[0].from, `callable:${callerFile}:caller`);
      assert.equal(rawCalls[0].to, `callable:${depFile}:localFunc`);

      // Assert runLanguageAdapter completes and CONFIRMS exact caller -> localFunc
      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].from, `callable:${callerFile}:caller`);
      assert.equal(calls[0].to, `callable:${depFile}:localFunc`);
    });

    await t.test(`${language} OWNER-FINDING-003 POSITIVE 2: existing collision positive remains CONFIRMED`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function targetFunc() { return 0; }\nfunction localFunc() { return 42; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 1);
      assert.equal(rawCalls[0].to, `callable:${depFile}:localFunc`);

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].to, `callable:${depFile}:localFunc`);
    });

    await t.test(`${language} OWNER-FINDING-003 POSITIVE 3: unrelated local targetFunc multiple writes, localFunc immutable -> CONFIRMED`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'let targetFunc = 0;\ntargetFunc = 1;\ntargetFunc = 2;\ntargetFunc += 3;\nfunction localFunc() { return 42; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 1);
      assert.equal(rawCalls[0].to, `callable:${depFile}:localFunc`);

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].to, `callable:${depFile}:localFunc`);
    });

    await t.test(`${language} OWNER-FINDING-003 NEGATIVE 1: real resolved target localFunc mutated -> rejected`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'let localFunc = () => 1;\nexport { localFunc as targetFunc };\nlocalFunc = () => 2;\n',
        [callerFile]: `import { targetFunc } from './${depFile}';\nexport function caller() { return targetFunc(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 0, 'Raw adapter must emit zero CONFIRMED calls when target localFunc was mutated');

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0);
    });

    await t.test(`${language} OWNER-FINDING-003 NEGATIVE 2: caller-side clientAlias mutated -> rejected`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      const sources = {
        [depFile]: 'function localFunc() { return 42; }\nexport { localFunc as targetFunc };\n',
        [callerFile]: `import { targetFunc as clientAlias } from './${depFile}';\nclientAlias = () => 99;\nexport function caller() { return clientAlias(); }\n`
      };
      const context = createContext(sources);
      const rawAnalysis = await adapter.analyze(context);
      const rawCalls = rawAnalysis.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(rawCalls.length, 0, 'Raw adapter must emit zero calls when caller clientAlias is mutated');

      const result = await runLanguageAdapter({
        registry, verifierRegistry, context,
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      const calls = result.candidates.filter(c => c.relationKind === 'calls');
      assert.equal(calls.length, 0);
    });

    await t.test(`${language} OWNER-FINDING-003 NEGATIVE 3: wrong/unexported/default mismatch cases remain rejected`, async () => {
      const depFile = `dep.${ext}`;
      const callerFile = `caller.${ext}`;
      // unexported
      const sourcesUnexp = {
        [depFile]: 'function secret() { return 1; }\n',
        [callerFile]: `import { secret } from './${depFile}';\nexport function caller() { return secret(); }\n`
      };
      const res1 = await runLanguageAdapter({
        registry, verifierRegistry, context: createContext(sourcesUnexp),
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      assert.equal(res1.candidates.filter(c => c.relationKind === 'calls').length, 0);

      // default/named mismatch
      const sourcesMismatch = {
        [depFile]: 'export default function def() { return 1; }\n',
        [callerFile]: `import { def } from './${depFile}';\nexport function caller() { return def(); }\n`
      };
      const res2 = await runLanguageAdapter({
        registry, verifierRegistry, context: createContext(sourcesMismatch),
        adapterId: adapter.descriptor.adapterId, verifierId: verifier.descriptor.verifierId
      });
      assert.equal(res2.candidates.filter(c => c.relationKind === 'calls').length, 0);
    });
  }
});
