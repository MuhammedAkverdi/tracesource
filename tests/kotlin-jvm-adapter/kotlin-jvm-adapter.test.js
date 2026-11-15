import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createLanguageAnalysisContext, createLanguageAdapterRegistry, createLanguageVerifierRegistry,
  runLanguageAdapter, runLanguageAdapterContract, verifyLanguageAdapterResult,
  validateLanguageAdapterDescriptor, validateLanguageVerifierDescriptor } from '../../packages/language-adapter-sdk/src/index.js';
import { createKotlinAdapter, createKotlinVerifier, KOTLIN_ADAPTER_DESCRIPTOR, KOTLIN_VERIFIER_DESCRIPTOR } from '../../packages/kotlin-jvm-adapter/src/index.js';
import { assertion, endpointIdentity } from '../../packages/kotlin-jvm-adapter/src/candidates.js';
import { createCompiler, canonicalJson, sha256 } from '../../packages/kotlin-jvm-adapter/src/compiler.js';

const options = {
  kotlinHome: process.env.TRACE_KOTLIN_HOME,
  javaHome: process.env.TRACE_KOTLIN_JAVA_HOME
};
if (!options.kotlinHome?.trim() || !options.javaHome?.trim()) {
  throw new Error('TRACE-029 prerequisites: set TRACE_KOTLIN_HOME and TRACE_KOTLIN_JAVA_HOME.');
}
const COMMIT = 'c'.repeat(40); // SDK injected-reader fixtures; real clean consumer Git is tested separately.
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function contextFor(sources, config = {}, git = { commitHash: COMMIT, isClean: true }) {
  return createLanguageAnalysisContext({ repositoryRootIdentity: '.', git,
    configuration: { sourceFiles: Object.keys(sources).filter(f => f.endsWith('.kt')), classpath: [], jvmTarget: '21', ...config },
    readSource: async file => { if (!(file in sources)) throw new Error('Missing fixture'); return Buffer.from(sources[file]); } });
}
function harness(context) {
  const registry = createLanguageAdapterRegistry([createKotlinAdapter(options)]);
  const verifierRegistry = createLanguageVerifierRegistry([createKotlinVerifier(options)]);
  return { registry, verifierRegistry, context, adapterId: KOTLIN_ADAPTER_DESCRIPTOR.adapterId, verifierId: KOTLIN_VERIFIER_DESCRIPTOR.verifierId };
}
const callable = (result, name) => result.candidates.filter(c => c.nodeKind === 'callable' && c.name === name);
const nodeNamed = (result, name) => {
  const matches = result.candidates.filter(c => c.candidateType === 'NODE' && c.name === name);
  assert.equal(matches.length, 1, name);
  return matches[0];
};
const parentsOf = (result, node) => result.candidates.filter(c => c.relationKind === 'contains' && c.to === node.candidateKey);
function callTargets(result, callerName) {
  const callers = new Set(callable(result, callerName).map(c => c.candidateKey));
  const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
  return result.candidates.filter(c => c.relationKind === 'calls' && callers.has(c.from)).map(c => nodes.get(c.to));
}

test('TRACE-029 SDK descriptors restrict authority to Kotlin v1', () => {
  assert.equal(validateLanguageAdapterDescriptor(KOTLIN_ADAPTER_DESCRIPTOR).languageId, 'kotlin');
  assert.deepEqual(validateLanguageVerifierDescriptor(KOTLIN_VERIFIER_DESCRIPTOR).relationKinds, ['calls', 'contains']);
  assert.ok(!KOTLIN_ADAPTER_DESCRIPTOR.capabilities.includes('ROUTES'));
});
test('TRACE-029 top-level call resolves a real K2/FIR source symbol', async () => {
  const result = await runLanguageAdapter(harness(contextFor({ 'Main.kt': 'package sample\nfun alpha() = 1\nfun beta() = alpha()\n' })));
  assert.deepEqual(callTargets(result, 'beta').map(c => c.name), ['alpha']);
  assert.ok(result.candidates.every(c => c.verificationReceipt));
});
test('TRACE-029 safe-call compiler selector preserves exact real source anchor', async () => {
  const source = 'class Worker { fun member() = 1 }\nfun caller(w: Worker?) = w?.member()\n';
  const result = await runLanguageAdapter(harness(contextFor({ 'Safe.kt': source })));
  assert.deepEqual(callTargets(result, 'caller').map(c => c.name), ['member']);
  const edge = result.candidates.find(c => c.relationKind === 'calls');
  assert.equal(edge.evidence[0].sourceAnchor.line, 2);
  assert.equal(edge.evidence[0].sourceAnchor.column, source.split('\n')[1].indexOf('w?.member()'));
  const verifier = createKotlinVerifier(options);
  const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
  const claim = { ...assertion(edge), endpoints: { from: endpointIdentity(nodes.get(edge.from)), to: endpointIdentity(nodes.get(edge.to)) } };
  delete claim.verificationReceipt;
  assert.equal((await verifier.verifyClaim({ claim }, contextFor({ 'Safe.kt': source }))).verified, true);
  claim.evidence[0].sourceAnchor.column++;
  assert.equal((await verifier.verifyClaim({ claim }, contextFor({ 'Safe.kt': source }))).verified, false);
});

test('TRACE-029 containment barriers prevent false direct ownership', async t => {
  const source = [
    'fun leaf() = 1',
    'fun outer() {',
    '  val value = object {',
    '    fun hiddenObject(): Int {',
    '      fun childObject() = leaf()',
    '      return childObject()',
    '    }',
    '  }',
    '  val lambda = {',
    '    fun hiddenLambda(): Int {',
    '      fun childLambda() = leaf()',
    '      return childLambda()',
    '    }',
    '    hiddenLambda()',
    '  }',
    '  val anonymous = fun(): Int {',
    '    fun hiddenAnonymous() = leaf()',
    '    return hiddenAnonymous()',
    '  }',
    '}',
    'class Owners {',
    '  val value: Int get() {',
    '    fun hiddenGetter() = leaf()',
    '    return hiddenGetter()',
    '  }',
    '  constructor() {',
    '    fun hiddenConstructor() = leaf()',
    '    hiddenConstructor()',
    '  }',
    '  init {',
    '    fun hiddenInit() = leaf()',
    '    hiddenInit()',
    '  }',
    '}',
    'enum class Entries {',
    '  ENTRY { fun hiddenEntry() = leaf() }',
    '}',
    ''
  ].join('\n');
  const context = contextFor({ 'Barriers.kt': source });
  const result = await runLanguageAdapter(harness(context));
  const detached = ['hiddenObject', 'hiddenLambda', 'hiddenAnonymous', 'hiddenGetter', 'hiddenConstructor', 'hiddenInit', 'hiddenEntry'];
  for (const name of detached) await t.test(`${name} has exact evidence and no invented parent`, () => {
    const node = nodeNamed(result, name);
    assert.ok(node.verificationReceipt);
    assert.equal(node.sourceAnchor.sourceSha256, hash(Buffer.from(source)));
    assert.deepEqual(parentsOf(result, node), [], name);
  });
  await t.test('detached supported functions directly own their supported children', () => {
    for (const [owner, child] of [['hiddenObject', 'childObject'], ['hiddenLambda', 'childLambda']]) {
      assert.deepEqual(parentsOf(result, nodeNamed(result, child)).map(c => c.from), [nodeNamed(result, owner).candidateKey]);
    }
  });
  await t.test('unsupported call owners stay closed; supported detached callers retain exact calls', () => {
    assert.deepEqual(callTargets(result, 'outer'), []);
    for (const name of ['childObject', 'childLambda', 'hiddenAnonymous', 'hiddenGetter', 'hiddenConstructor', 'hiddenInit', 'hiddenEntry']) {
      assert.deepEqual(callTargets(result, name).map(c => c.name), ['leaf']);
    }
    assert.deepEqual(callTargets(result, 'hiddenObject').map(c => c.name), ['childObject']);
    assert.deepEqual(callTargets(result, 'hiddenLambda').map(c => c.name), ['childLambda']);
    assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 9);
  });
  await t.test('verifier rejects fabricated direct containment across each barrier', async () => {
    const verifier = createKotlinVerifier(options);
    for (const name of detached) {
      const node = nodeNamed(result, name);
      const parent = nodeNamed(result, name.startsWith('hiddenG') ? 'value' :
        ['hiddenConstructor', 'hiddenInit'].includes(name) ? 'Owners' : name === 'hiddenEntry' ? 'Entries' : 'outer');
      const rawParent = `${parent.nodeKind}:${parent.sourceAnchor.file}:${parent.metadata.startOffset}:${parent.metadata.endOffset}`;
      const rawNode = `${node.nodeKind}:${node.sourceAnchor.file}:${node.metadata.startOffset}:${node.metadata.endOffset}`;
      const claim = { candidateKey: `kotlin:${hash(`contains:${rawParent}:${rawNode}`)}`,
        candidateType: 'RELATION', languageId: 'kotlin', relationKind: 'contains', from: parent.candidateKey, to: node.candidateKey,
        assertedVerificationState: 'CONFIRMED', metadata: structuredClone(node.metadata),
        evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: structuredClone(node.sourceAnchor), proof: 'K2_FIR_DIRECT_CONTAINMENT' }],
        endpoints: { from: endpointIdentity(parent), to: endpointIdentity(node) } };
      assert.equal((await verifier.verifyClaim({ claim }, context)).verified, false, name);
    }
  });
});

test('TRACE-029 independent CRLF and non-BMP UTF-16 coordinate oracle', async () => {
  const source = 'val marker = "😀"\r\nfun target() = 1\r\nfun caller(): Int { val emoji = "😀"; return target() }\r\n';
  const result = await runLanguageAdapter(harness(contextFor({ 'Coordinates.kt': source })));
  // JavaScript indexes/slices strings in UTF-16 code units. No engine line mapper is used.
  const coordinate = offset => {
    const prefix = source.slice(0, offset);
    return { line: prefix.split('\n').length, column: offset - (prefix.lastIndexOf('\n') + 1) };
  };
  const caller = nodeNamed(result, 'caller');
  const target = nodeNamed(result, 'target');
  const edge = result.candidates.find(c => c.relationKind === 'calls');
  assert.deepEqual(callTargets(result, 'caller').map(c => c.candidateKey), [target.candidateKey]);
  assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 1);
  const module = result.candidates.find(c => c.nodeKind === 'module');
  assert.equal(module.metadata.startOffset, 0); assert.equal(module.metadata.endOffset, source.length);
  assert.equal(module.sourceAnchor.sourceSha256, hash(Buffer.from(source, 'utf8')));
  const expected = [
    [target, source.indexOf('fun target'), source.indexOf('1\r\n') + 1, 'fun target() = 1'],
    [caller, source.indexOf('fun caller'), source.lastIndexOf('}') + 1, 'fun caller(): Int { val emoji = "😀"; return target() }'],
    [edge, source.lastIndexOf('target()'), source.lastIndexOf('target()') + 'target()'.length, 'target()']
  ];
  for (const [node, start, end, text] of expected.slice(0, 2)) {
    const relations = parentsOf(result, node);
    assert.equal(relations.length, 1);
    expected.push([relations[0], start, end, text]);
  }
  assert.equal(coordinate(source.indexOf('fun caller')).column, 0);
  const callLine = source.split('\r\n')[2];
  assert.equal(coordinate(source.lastIndexOf('target()')).column, callLine.indexOf('target()'));
  assert.equal(callLine.indexOf('target()') - [...callLine.slice(0, callLine.indexOf('target()'))].length, 1);
  assert.ok(source.indexOf('fun caller') > [...source.slice(0, source.indexOf('fun caller'))].length);
  for (const [candidate, start, end, text] of expected) {
    const anchor = candidate.sourceAnchor || candidate.evidence[0].sourceAnchor;
    assert.equal(anchor.sourceSha256, hash(Buffer.from(source, 'utf8')));
    assert.equal(anchor.file, 'Coordinates.kt'); assert.equal(anchor.commitHash, COMMIT);
    assert.deepEqual({ line: anchor.line, column: anchor.column }, coordinate(start));
    assert.equal(candidate.metadata.startOffset, start); assert.equal(candidate.metadata.endOffset, end);
    assert.ok(start >= 0 && end >= start && end <= source.length);
    assert.equal(source.slice(candidate.metadata.startOffset, candidate.metadata.endOffset), text);
  }
});

test('TRACE-029 bounded K2 generics dispatch annotations and suspend targets', async t => {
  const source = [
    'package bounded',
    'fun <T> identity(value: T): T = value',
    'fun genericCaller() = identity(1)',
    'interface Contract { fun dispatch(): Int }',
    'open class Base : Contract { override fun dispatch() = 1 }',
    'class Derived : Base() { override fun dispatch() = 2 }',
    'fun interfaceCaller(value: Contract) = value.dispatch()',
    'fun baseCaller(value: Base) = value.dispatch()',
    'fun derivedCaller(value: Derived) = value.dispatch()',
    'object Bridges {',
    '  @JvmStatic fun staticSource() = 3',
    '  @JvmOverloads fun overloadedSource(value: Int = 4) = value',
    '}',
    '@JvmName("renamedJvm") fun namedSource() = 5',
    'fun staticCaller() = Bridges.staticSource()',
    'fun overloadCaller() = Bridges.overloadedSource()',
    'fun namedCaller() = namedSource()',
    'suspend fun suspendedSource() = 6',
    'suspend fun suspendCaller() = suspendedSource()',
    ''
  ].join('\n');
  const result = await runLanguageAdapter(harness(contextFor({ 'Bounded.kt': source })));
  await t.test('generic call resolves exact source declaration', () => {
    assert.deepEqual(callTargets(result, 'genericCaller').map(c => c.candidateKey), [nodeNamed(result, 'identity').candidateKey]);
  });
  await t.test('interface and override dispatch target static source declarations', () => {
    for (const [caller, declaration] of [['interfaceCaller', 'fun dispatch(): Int'], ['baseCaller', 'override fun dispatch() = 1'], ['derivedCaller', 'override fun dispatch() = 2']]) {
      const targets = callTargets(result, caller);
      assert.equal(targets.length, 1); assert.equal(targets[0].metadata.startOffset, source.indexOf(declaration));
    }
  });
  await t.test('JVM annotations produce no wrapper nodes or extra calls', () => {
    for (const [caller, target] of [['staticCaller', 'staticSource'], ['overloadCaller', 'overloadedSource'], ['namedCaller', 'namedSource']]) {
      assert.deepEqual(callTargets(result, caller).map(c => c.candidateKey), [nodeNamed(result, target).candidateKey]);
    }
    assert.equal(result.candidates.filter(c => c.nodeKind === 'callable').length, 16);
  });
  await t.test('suspend call targets source and creates no coroutine wrapper edge', () => {
    assert.deepEqual(callTargets(result, 'suspendCaller').map(c => c.candidateKey), [nodeNamed(result, 'suspendedSource').candidateKey]);
    assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 8);
  });
});

const positiveSources = {
  'src/Örnek Main.kt': [
    'package sample',
    'class Worker {',
    '  val size: Int = 1',
    '  fun member() = 2',
    '  fun same() = 3',
    '  fun own() = same()',
    '  companion object { fun companion() = 4 }',
    '}',
    'object Tools { fun objectCall() = 5 }',
    'fun pick(value: Int) = 6',
    'fun pick(value: String) = 7',
    'fun String.extend() = 8',
    'fun defaults(first: Int = 1, second: Int = 2) = 9',
    'fun same() = 10',
    'fun memberCaller(w: Worker) = w.member()',
    'fun intCaller() = pick(1)',
    'fun stringCaller() = pick("x")',
    'fun topCaller() = same()',
    'fun localCaller(): Int {\n  fun same() = 11\n  return same()\n}',
    'fun objectCaller() = Tools.objectCall()',
    'fun companionCaller() = Worker.companion()',
    'fun extensionCaller() = "x".extend()',
    'fun namedCaller() = defaults(second = 3)',
    'fun defaultCaller() = defaults()',
    'fun safeCaller(w: Worker?) = w?.member()',
    'fun javaCaller() = java.lang.Integer.parseInt("1")',
    'fun lambdaCaller(): () -> Int = { same() }',
    'fun variableShadow(): Int { val same = { 12 }; return same() }',
    'fun repeated(): Int { same(); return same() }',
    ''
  ].join('\n'),
  'other/Other.kt': 'package other\nfun same() = 13\nfun remoteCaller() = same()\n',
  'src/Imports.kt': 'package sample\nimport other.same as otherSame\nfun importCaller() = otherSame()\n'
};
test('TRACE-029 semantic positive matrix and exact provenance', async t => {
  const context = contextFor(positiveSources);
  const h = harness(context);
  const result = await runLanguageAdapter(h);
  const one = name => { const targets = callTargets(result, name); assert.equal(targets.length, 1, name); return targets[0]; };
  await t.test('member function call', () => assert.equal(one('memberCaller').name, 'member'));
  await t.test('overloads use exact declaration offsets', () => {
    const intTarget = one('intCaller'), stringTarget = one('stringCaller');
    assert.notEqual(intTarget.candidateKey, stringTarget.candidateKey);
    assert.equal(intTarget.sourceAnchor.line, 10); assert.equal(stringTarget.sourceAnchor.line, 11);
  });
  await t.test('same-name functions in member/top-level/other package scopes', () => {
    assert.equal(one('own').sourceAnchor.line, 5);
    assert.equal(one('topCaller').sourceAnchor.line, 14);
    assert.equal(one('remoteCaller').sourceAnchor.file, 'other/Other.kt');
    assert.equal(one('importCaller').candidateKey, one('remoteCaller').candidateKey);
  });
  await t.test('local function shadowing targets local declaration', () => {
    assert.equal(one('localCaller').sourceAnchor.line, 20);
    assert.notEqual(one('localCaller').candidateKey, one('topCaller').candidateKey);
  });
  await t.test('object and companion calls', () => {
    assert.equal(one('objectCaller').name, 'objectCall'); assert.equal(one('companionCaller').name, 'companion');
  });
  await t.test('extension function resolution', () => assert.equal(one('extensionCaller').name, 'extend'));
  await t.test('named and default arguments', () => assert.equal(one('namedCaller').candidateKey, one('defaultCaller').candidateKey));
  await t.test('nullable safe call targets compiler-resolved declaration', () => assert.equal(one('safeCaller').candidateKey, one('memberCaller').candidateKey));
  await t.test('Java interop never emits confirmed cross-language calls', () => assert.equal(callTargets(result, 'javaCaller').length, 0));
  await t.test('exact supported-call oracle rejects extra confirmed edges', () => {
    assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 16);
    assert.equal(callTargets(result, 'repeated').length, 2);
  });
  await t.test('lambda and function-value indirection fail closed', () => {
    assert.equal(callTargets(result, 'lambdaCaller').length, 0); assert.equal(callTargets(result, 'variableShadow').length, 0);
  });
  await t.test('all v1 node kinds, direct ownership and source anchors', () => {
    assert.deepEqual([...new Set(result.ir.nodes.map(n => n.kind))].sort(), ['callable', 'member', 'module', 'type']);
    const worker = result.candidates.find(c => c.nodeKind === 'type' && c.name === 'Worker');
    const member = one('memberCaller');
    assert.ok(result.candidates.some(c => c.relationKind === 'contains' && c.from === worker.candidateKey && c.to === member.candidateKey));
    for (const node of result.candidates.filter(c => c.candidateType === 'NODE')) {
      assert.equal(node.sourceAnchor.commitHash, COMMIT);
      assert.equal(node.sourceAnchor.sourceSha256, hash(Buffer.from(positiveSources[node.sourceAnchor.file])));
      assert.ok(node.sourceAnchor.line >= 1); assert.ok(node.sourceAnchor.column >= 0);
      assert.equal(node.verificationReceipt.evidence.compilerIdentity.compilerVersion, '2.4.20');
      assert.equal(node.verificationReceipt.evidence.compilerIdentity.jvmTarget, '21');
    }
    assert.equal(member.sourceAnchor.line, 4); assert.equal(member.sourceAnchor.column, 2);
  });
  await t.test('exact caller/callsite/target adversarial matrix', async () => {
    const verifier = createKotlinVerifier(options);
    const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
    const call = result.candidates.find(c => c.relationKind === 'calls' && c.to === one('intCaller').candidateKey);
    const claim = { ...assertion(call), endpoints: { from: endpointIdentity(nodes.get(call.from)), to: endpointIdentity(nodes.get(call.to)) } };
    // Normalized candidates include SDK receipt/state fields; reconstruct the exact assertion schema.
    delete claim.verificationReceipt;
    const check = async c => (await verifier.verifyClaim({ claim: c }, context)).verified;
    assert.equal(await check(claim), true);
    const mutations = [
      c => { c.endpoints.to = endpointIdentity(one('stringCaller')); c.to = c.endpoints.to.candidateKey; },
      c => { c.evidence[0].sourceAnchor.line++; },
      c => { c.evidence[0].sourceAnchor.column++; },
      c => { c.endpoints.from = endpointIdentity(callable(result, 'topCaller')[0]); c.from = c.endpoints.from.candidateKey; },
      c => { c.metadata.endOffset++; },
      c => { c.metadata.semanticInputSha256 = '0'.repeat(64); },
      c => { c.evidence[0].sourceAnchor.sourceSha256 = '0'.repeat(64); },
      c => { c.relationKind = 'routes_to'; },
      c => { c.evidence[0].proof = 'TEXT_MATCH'; }
    ];
    for (const mutate of mutations) { const forged = structuredClone(claim); mutate(forged); assert.equal(await check(forged), false); }
    const nodeClaim = assertion(nodes.get(call.to)); delete nodeClaim.verificationReceipt;
    assert.equal(await check(nodeClaim), true);
    for (const field of ['name', 'canonicalSymbol', 'candidateKey']) {
      const forged = structuredClone(nodeClaim); forged[field] += '_forged'; assert.equal(await check(forged), false);
    }
    const containment = result.candidates.find(c => c.relationKind === 'contains');
    const containsClaim = { ...assertion(containment), endpoints: { from: endpointIdentity(nodes.get(containment.from)), to: endpointIdentity(nodes.get(containment.to)) } };
    delete containsClaim.verificationReceipt;
    assert.equal(await check(containsClaim), true);
    containsClaim.endpoints.to = endpointIdentity(one('remoteCaller')); containsClaim.to = containsClaim.endpoints.to.candidateKey;
    assert.equal(await check(containsClaim), false);
  });
  await t.test('deep verification and source mutation reject stale evidence', async () => {
    assert.equal((await verifyLanguageAdapterResult(result, h)).valid, true);
    const altered = { ...positiveSources, 'src/Örnek Main.kt': positiveSources['src/Örnek Main.kt'] + '\nfun extra() = 0\n' };
    await assert.rejects(verifyLanguageAdapterResult(result, { ...h, context: contextFor(altered) }));
    const forged = structuredClone(result);
    forged.candidates.find(c => c.relationKind === 'calls').evidence[0].sourceAnchor.column++;
    await assert.rejects(verifyLanguageAdapterResult(forged, h));
  });
  await t.test('deterministic repeatability through SDK contract', async () => {
    const small = harness(contextFor({ 'Main.kt': 'fun alpha() = 1\nfun beta() = alpha()\n' }));
    const contract = await runLanguageAdapterContract(small);
    assert.equal(contract.pass, true); assert.equal(contract.deterministic, true); assert.equal(contract.wrongConfirmed, 0);
    const reversed = harness(contextFor(Object.fromEntries(Object.entries(positiveSources).reverse())));
    assert.equal((await runLanguageAdapter(reversed)).resultSha256, result.resultSha256);
  });
  await t.test('outputs omit compiler diagnostics, absolute host paths and source bodies', () => {
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes(options.kotlinHome)); assert.ok(!serialized.includes(options.javaHome));
    assert.ok(!serialized.includes(positiveSources['src/Örnek Main.kt']));
    assert.ok(result.candidates.every(c => c.languageId === 'kotlin'));
  });
});

test('TRACE-029 invalid semantic/compiler input fails closed', async t => {
  const broken = {
    unresolved: 'fun caller() = missing()\n',
    ambiguous: 'fun same(x: Int) = 1\nfun same(x: Int) = 2\nfun caller() = same(1)\n',
    syntax: 'fun caller( = {\n',
    typing: 'fun caller(): Int = "wrong"\n'
  };
  for (const [name, source] of Object.entries(broken)) await t.test(name, async () => {
    const context = contextFor({ 'Bad.kt': source });
    await assert.rejects(runLanguageAdapter(harness(context)), e => e.code === 'ERR_KOTLIN_SEMANTIC_REJECTED');
    assert.equal((await createKotlinVerifier(options).verifyClaim({ claim: { languageId: 'kotlin', candidateKey: 'fake' } }, context)).verified, false);
  });
});

test('TRACE-029 explicit configuration and classpath integrity matrix', async t => {
  const sources = { 'Main.kt': 'fun alpha() = 1\n' };
  const configs = [
    { classpath: null }, { sourceFiles: [] }, { sourceFiles: ['Main.kt', 'Main.kt'] },
    { sourceFiles: ['Main.kt', 'main.kt'] }, { sourceFiles: ['../Main.kt'] },
    { sourceFiles: ['C:/Main.kt'] }, { jvmTarget: 'invalid' }, { gradleModules: [] },
    { classpath: [{ file: 'dep.jar' }] }, { classpath: [{ file: 'dep.jar', sha256: '0'.repeat(64) }] }
  ];
  for (let i = 0; i < configs.length; i++) await t.test(`invalid configuration ${i + 1}`, async () => {
    await assert.rejects(runLanguageAdapter(harness(contextFor({ ...sources, 'dep.jar': 'not a jar' }, configs[i]))));
  });
  await t.test('dirty Git context is rejected by existing SDK', () => {
    assert.throws(() => contextFor(sources, {}, { commitHash: COMMIT, isClean: false }));
  });
  await t.test('missing classpath file is rejected', async () => {
    await assert.rejects(runLanguageAdapter(harness(contextFor(sources, { classpath: [{ file: 'lib/Missing.jar', sha256: '0'.repeat(64) }] }))));
  });
  await t.test('invalid UTF-8 source is rejected before compiler execution', async () => {
    await assert.rejects(runLanguageAdapter(harness(contextFor({ 'Bad.kt': Buffer.from([0xff, 0xfe, 0x00]) }))));
  });
  await t.test('corrupt and repeated JARs cannot establish compiler evidence', async () => {
    const bytes = Buffer.from('invalid jar');
    const all = { ...sources, 'dep.jar': bytes, 'copy.jar': bytes };
    for (const classpath of [
      [{ file: 'dep.jar', sha256: hash(bytes) }],
      [{ file: 'dep.jar', sha256: hash(bytes) }, { file: 'dep.jar', sha256: hash(bytes) }],
      [{ file: 'dep.jar', sha256: hash(bytes) }, { file: 'copy.jar', sha256: hash(bytes) }]
    ]) await assert.rejects(runLanguageAdapter(harness(contextFor(all, { classpath }))));
  });
  await t.test('missing toolchain is rejected without downloading', async () => {
    await assert.rejects(createKotlinAdapter({ kotlinHome: 'missing', javaHome: 'missing' }).analyze(contextFor(sources)), e => e.code === 'ERR_KOTLIN_TOOLCHAIN_INVALID');
  });
  await t.test('ambient JVM injection flags fail closed without recording values', async () => {
    const previous = process.env.JAVA_TOOL_OPTIONS;
    try {
      process.env.JAVA_TOOL_OPTIONS = '-Dtrace.unbound=true';
      await assert.rejects(createKotlinAdapter(options).analyze(contextFor(sources)), e => e.code === 'ERR_KOTLIN_TOOLCHAIN_INVALID');
    } finally {
      if (previous === undefined) delete process.env.JAVA_TOOL_OPTIONS; else process.env.JAVA_TOOL_OPTIONS = previous;
    }
  });
});

test('TRACE-029 real Java classpath input, ordering and duplicate class rejection', async t => {
  const cache = resolve('node_modules/.cache/trace-kotlin-tests');
  mkdirSync(cache, { recursive: true });
  const stage = mkdtempSync(join(cache, 'classpath-'));
  const javaTool = name => join(options.javaHome, 'bin', process.platform === 'win32' ? `${name}.exe` : name);
  const run = (name, args) => execFileSync(javaTool(name), args, { windowsHide: true, stdio: 'pipe', timeout: 30000 });
  try {
    for (const name of ['JavaInput', 'SecondInput']) {
      const source = join(stage, `${name}.java`);
      writeFileSync(source, `package external; public class ${name} { public static int value() { return 1; } }`);
      const out = join(stage, name); mkdirSync(out);
      run('javac', ['-d', out, source]);
      run('jar', ['--create', '--file', join(stage, `${name}.jar`), '-C', out, '.']);
    }
    // Different JAR content hashes containing the same class must still be rejected.
    writeFileSync(join(stage, 'JavaInput', 'marker.txt'), 'distinct archive content');
    run('jar', ['--create', '--file', join(stage, 'Duplicate.jar'), '-C', join(stage, 'JavaInput'), '.']);
    const sources = {
      'Main.kt': 'fun alpha() = 1\nfun caller() = external.JavaInput.value()\n',
      'lib/JavaInput.jar': readFileSync(join(stage, 'JavaInput.jar')),
      'lib/SecondInput.jar': readFileSync(join(stage, 'SecondInput.jar')),
      'lib/Duplicate.jar': readFileSync(join(stage, 'Duplicate.jar'))
    };
    const entry = file => ({ file, sha256: hash(sources[file]) });
    const cp = [entry('lib/SecondInput.jar'), entry('lib/JavaInput.jar')];
    await t.test('real Java semantic input resolves but emits no Kotlin-to-Java calls', async () => {
      const h = harness(contextFor(sources, { classpath: cp }));
      const result = await runLanguageAdapter(h);
      assert.equal(callTargets(result, 'caller').length, 0);
      assert.ok(callable(result, 'caller').length === 1);
      assert.deepEqual(result.analysisMetadata.compilerIdentity.classpath.slice(1).map(e => e.file), ['lib/JavaInput.jar', 'lib/SecondInput.jar']);
      const reversed = await runLanguageAdapter(harness(contextFor(sources, { classpath: [...cp].reverse() })));
      assert.equal(reversed.resultSha256, result.resultSha256);
      const modified = { ...sources, 'lib/JavaInput.jar': Buffer.from('changed') };
      await assert.rejects(verifyLanguageAdapterResult(result, { ...h, context: contextFor(modified, { classpath: cp }) }));
    });
    await t.test('duplicate class definitions with distinct archive hashes fail closed', async () => {
      assert.notEqual(entry('lib/JavaInput.jar').sha256, entry('lib/Duplicate.jar').sha256);
      await assert.rejects(runLanguageAdapter(harness(contextFor(sources, { classpath: [entry('lib/JavaInput.jar'), entry('lib/Duplicate.jar')] }))), e => e.code === 'ERR_KOTLIN_SEMANTIC_REJECTED');
    });
    await t.test('implicit manifest classpath is rejected', async () => {
      const manifest = join(stage, 'Manifest.txt'); writeFileSync(manifest, 'Manifest-Version: 1.0\nClass-Path: hidden.jar\n\n');
      run('jar', ['--create', '--file', join(stage, 'Implicit.jar'), '--manifest', manifest, '-C', join(stage, 'SecondInput'), '.']);
      const bytes = readFileSync(join(stage, 'Implicit.jar'));
      await assert.rejects(runLanguageAdapter(harness(contextFor({ 'Main.kt': 'fun alpha() = 1\n', 'lib/Implicit.jar': bytes },
        { classpath: [{ file: 'lib/Implicit.jar', sha256: hash(bytes) }] }))), e => e.code === 'ERR_KOTLIN_SEMANTIC_REJECTED');
    });
    await t.test('corrupt unused ZIP entry fails checksum validation', async () => {
      run('jar', ['--create', '--no-compress', '--file', join(stage, 'Stored.jar'), '-C', join(stage, 'JavaInput'), '.']);
      const bytes = readFileSync(join(stage, 'Stored.jar'));
      const offset = bytes.indexOf(Buffer.from('distinct archive content'));
      assert.ok(offset > 0); bytes[offset] ^= 1;
      await assert.rejects(runLanguageAdapter(harness(contextFor({ 'Main.kt': 'fun alpha() = 1\n', 'lib/Corrupt.jar': bytes },
        { classpath: [{ file: 'lib/Corrupt.jar', sha256: hash(bytes) }] }))), e => e.code === 'ERR_KOTLIN_SEMANTIC_REJECTED');
    });
  } finally {
    assert.equal(resolve(stage, '..'), cache); rmSync(stage, { recursive: true, force: true });
  }
});

test('TRACE-029 tampered generated engine is rebuilt from evidence-bound source', async () => {
  const compiler = createCompiler(options);
  const snapshot = await compiler.snapshot(contextFor({ 'Main.kt': 'fun alpha() = 1\n' }));
  const original = compiler.compile(snapshot);
  const buildKey = sha256(canonicalJson({ engine: sha256(snapshot.engineBytes), runtime: snapshot.environment.compilerRuntime, jdk: snapshot.environment.jdk }));
  const path = resolve(`node_modules/.cache/trace-kotlin-engine/${buildKey}.jar`);
  writeFileSync(path, 'tampered generated artifact');
  assert.deepEqual(compiler.compile(snapshot), original);
  assert.ok(readFileSync(path).length > 1000);
});
