import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  LANGUAGE_ADAPTER_CAPABILITIES,
  LANGUAGE_ADAPTER_ERROR_CODES,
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

const COMMIT = 'a'.repeat(40);
const SOURCE = Buffer.from([
  'TRACE_TEST_ONLY_V1',
  'NODE|caller|callable|AccountService.caller|2|1',
  'NODE|callee|callable|AccountService.callee|3|1',
  'RELATION|rel-calls|calls|caller|callee|4|1',
  ''
].join('\n'), 'utf8');
const SOURCE_SHA = createHash('sha256').update(SOURCE).digest('hex');
const FILE = 'src/Türkçe klasör/Account Service.ts';

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort((a, b) => a.localeCompare(b, 'en')).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function hashEnvelope(result) {
  const { resultSha256, ...payload } = result;
  return { ...payload, resultSha256: createHash('sha256').update(canonicalJson(payload)).digest('hex') };
}

function descriptor(languageId = 'typescript', overrides = {}) {
  return {
    sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
    adapterId: `fixture.${languageId}`,
    adapterVersion: '1.2.3',
    languageId,
    capabilities: ['CALLABLES', 'CALL_RELATIONS'],
    sourceExtensions: ['.ts'],
    contractMetadata: { parser: 'fixture-exact' },
    ...overrides
  };
}

function anchor(overrides = {}) {
  return { file: FILE, line: 2, column: 1, sourceSha256: SOURCE_SHA, commitHash: COMMIT, ...overrides };
}

function node(candidateKey, verificationState = 'CONFIRMED', overrides = {}) {
  const sourceAnchor = anchor({ line: candidateKey === 'callee' ? 3 : 2 });
  return {
    candidateKey,
    candidateType: 'NODE',
    languageId: 'typescript',
    nodeKind: 'callable',
    name: candidateKey,
    canonicalSymbol: `AccountService.${candidateKey}`,
    sourceAnchor,
    verificationState,
    evidence: verificationState === 'CONFIRMED'
      ? [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor }]
      : [],
    ...overrides
  };
}

function relation(overrides = {}) {
  return {
    candidateKey: 'rel-calls',
    candidateType: 'RELATION',
    languageId: 'typescript',
    relationKind: 'calls',
    from: 'caller',
    to: 'callee',
    verificationState: 'CONFIRMED',
    evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: anchor({ line: 4 }), proof: 'FIXTURE_EXACT_CALL' }],
    ...overrides
  };
}

function adapter(analyze = async () => ({ candidates: [node('caller'), node('callee'), relation()], metadata: { mode: 'fixture' } }), descriptorOverrides = {}) {
  return { descriptor: descriptor('typescript', descriptorOverrides), analyze };
}

function context(overrides = {}) {
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { parserMode: 'exact' },
    readSource: async (file) => {
      if (file !== FILE) throw new Error('fixture source not found');
      return SOURCE;
    },
    ...overrides
  });
}

function verifierDescriptor(overrides = {}) {
  return {
    sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
    verifierId: 'fixture.semantic-authority',
    verifierVersion: '1.0.0',
    languageId: 'typescript',
    capabilities: ['CALLABLES', 'CALL_RELATIONS'],
    nodeKinds: ['callable'],
    relationKinds: ['calls'],
    contractMetadata: { fixtureFormat: 'TRACE_TEST_ONLY_V1' },
    ...overrides
  };
}

function semanticVerifier(verifyClaim = async (request, ctx) => {
  const claim = request.claim;
  const lines = (await ctx.readSource(FILE)).toString('utf8').split('\n');
  const nodeRecord = claim.candidateType === 'NODE'
    ? `NODE|${claim.candidateKey}|${claim.nodeKind}|${claim.canonicalSymbol}|${claim.sourceAnchor?.line}|${claim.sourceAnchor?.column}`
    : null;
  const exactNode = claim.candidateType === 'NODE'
    && ['caller', 'callee'].includes(claim.candidateKey)
    && claim.nodeKind === 'callable'
    && claim.name === claim.candidateKey
    && claim.canonicalSymbol === `AccountService.${claim.candidateKey}`
    && canonicalJson(claim.sourceAnchor) === canonicalJson(anchor({ line: claim.candidateKey === 'callee' ? 3 : 2 }))
    && lines[claim.sourceAnchor.line - 1] === nodeRecord;
  const relationAnchor = claim.evidence?.[0]?.sourceAnchor;
  const relationRecord = `RELATION|${claim.candidateKey}|${claim.relationKind}|${claim.from}|${claim.to}|${relationAnchor?.line}|${relationAnchor?.column}`;
  const exactRelation = claim.candidateType === 'RELATION'
    && claim.candidateKey === 'rel-calls'
    && claim.relationKind === 'calls'
    && claim.from === 'caller'
    && claim.to === 'callee'
    && claim.endpoints?.from?.canonicalSymbol === 'AccountService.caller'
    && claim.endpoints?.to?.canonicalSymbol === 'AccountService.callee'
    && canonicalJson(relationAnchor) === canonicalJson(anchor({ line: 4 }))
    && lines[relationAnchor.line - 1] === relationRecord;
  return {
    verified: exactNode || exactRelation,
    evidence: { fixtureFormat: 'TRACE_TEST_ONLY_V1', establishedClaim: claim.candidateKey }
  };
}, descriptorOverrides = {}) {
  return { descriptor: verifierDescriptor(descriptorOverrides), verifyClaim };
}

function semanticAuthority(verifier = semanticVerifier()) {
  return {
    verifierRegistry: createLanguageVerifierRegistry([verifier]),
    verifierId: verifier.descriptor.verifierId
  };
}

function assertCode(code) {
  return (error) => error instanceof LanguageAdapterError && error.code === code;
}

test('TRACE-026A public version and capability contract is stable', () => {
  assert.equal(LANGUAGE_ADAPTER_SDK_FORMAT_VERSION, '1.0.0');
  assert.deepEqual(LANGUAGE_ADAPTER_CAPABILITIES, [
    'SOURCE_UNITS', 'SYMBOLS', 'TYPES', 'CALLABLES', 'CALL_RELATIONS', 'ROUTES', 'DATA_ACCESS', 'RUNTIME_CORRELATION'
  ]);
});

test('valid descriptor is normalized deterministically', () => {
  const value = validateLanguageAdapterDescriptor(descriptor('typescript', { capabilities: ['CALL_RELATIONS', 'CALLABLES'] }));
  assert.deepEqual(value.capabilities, ['CALL_RELATIONS', 'CALLABLES']);
  assert.ok(Object.isFrozen(value));
});

for (const languageId of ['java', 'javascript', 'typescript', 'csharp', 'kotlin', 'egl']) {
  test(`future language '${languageId}' is structurally accepted without a production adapter`, () => {
    assert.equal(validateLanguageAdapterDescriptor(descriptor(languageId)).languageId, languageId);
  });
}

test('registry rejects duplicate adapter IDs and sorts deterministically', () => {
  const a = adapter(async () => ({ candidates: [] }), { adapterId: 'z.adapter' });
  const b = adapter(async () => ({ candidates: [] }), { adapterId: 'a.adapter' });
  const registry = createLanguageAdapterRegistry([a, b]);
  assert.deepEqual(registry.list().map((item) => item.adapterId), ['a.adapter', 'z.adapter']);
  assert.throws(() => registry.register(a), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.DUPLICATE));
});

test('registry uses exact selection and rejects ambiguous language selection', () => {
  const registry = createLanguageAdapterRegistry([
    adapter(async () => ({ candidates: [] }), { adapterId: 'one.typescript' }),
    adapter(async () => ({ candidates: [] }), { adapterId: 'two.typescript' })
  ]);
  assert.throws(() => registry.findByLanguage('typescript'), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.AMBIGUOUS));
  assert.equal(registry.get('missing'), null);
});

test('verifier descriptors and registry are strict, separate and deterministic', () => {
  const normalized = validateLanguageVerifierDescriptor(verifierDescriptor({ capabilities: ['CALL_RELATIONS', 'CALLABLES'] }));
  assert.deepEqual(normalized.capabilities, ['CALL_RELATIONS', 'CALLABLES']);
  const a = semanticVerifier(undefined, { verifierId: 'z.verifier' });
  const b = semanticVerifier(undefined, { verifierId: 'a.verifier' });
  const registry = createLanguageVerifierRegistry([a, b]);
  assert.deepEqual(registry.list().map((item) => item.verifierId), ['a.verifier', 'z.verifier']);
  assert.throws(() => registry.register(a), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_DUPLICATE));
  assert.throws(() => registry.findByLanguage('typescript'), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.AMBIGUOUS));
  assert.throws(() => validateLanguageVerifierDescriptor({ ...verifierDescriptor(), trusted: true }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.INVALID));
  assert.throws(() => validateLanguageVerifierDescriptor({ ...verifierDescriptor(), sdkFormatVersion: '2.0.0' }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERSION_UNSUPPORTED));
  assert.throws(() => validateLanguageVerifierDescriptor({ ...verifierDescriptor(), verifierVersion: 'latest' }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.INVALID));
});

test('adapter-requested CONFIRMED fails closed when no independent verifier is selected', async () => {
  const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [node('caller')] }))]);
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REQUIRED)
  );
});

test('harmless source cannot confirm fabricated nodes or relation despite correct hashes and proof-shaped labels', async () => {
  const harmless = Buffer.from('export const harmless = 1;\n');
  const harmlessSha = createHash('sha256').update(harmless).digest('hex');
  const harmlessAnchor = { file: 'src/harmless.ts', line: 1, column: 1, sourceSha256: harmlessSha, commitHash: COMMIT };
  const ghostNode = (candidateKey, canonicalSymbol) => ({
    candidateKey,
    candidateType: 'NODE',
    languageId: 'typescript',
    nodeKind: 'callable',
    name: canonicalSymbol.split('.').pop(),
    canonicalSymbol,
    sourceAnchor: harmlessAnchor,
    verificationState: 'CONFIRMED',
    evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: harmlessAnchor }]
  });
  const malicious = adapter(async () => ({ candidates: [
    ghostNode('ghost-a', 'GhostService.fakeA'),
    ghostNode('ghost-b', 'GhostService.fakeB'),
    {
      candidateKey: 'ghost-edge', candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls',
      from: 'ghost-a', to: 'ghost-b', verificationState: 'CONFIRMED',
      evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: harmlessAnchor, proof: 'EXACT_RELATION' }]
    }
  ] }));
  const registry = createLanguageAdapterRegistry([malicious]);
  const rejectingVerifier = semanticVerifier(async () => ({ verified: false, evidence: { reason: 'CLAIM_NOT_ESTABLISHED' } }));
  const authority = semanticAuthority(rejectingVerifier);
  const harmlessContext = createLanguageAnalysisContext({
    repositoryRootIdentity: '.', git: { commitHash: COMMIT, isClean: true }, configuration: {},
    readSource: async (file) => {
      if (file !== harmlessAnchor.file) throw new Error('fixture source not found');
      return harmless;
    }
  });
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: harmlessContext, ...authority }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED)
  );
  await assert.rejects(
    runLanguageAdapterContract({ registry, adapterId: 'fixture.typescript', context: harmlessContext, ...authority }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED)
  );
});

test('analyze/verify/normalize lifecycle produces locked TRACE-025 IR deterministically', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const authority = semanticAuthority();
  const first = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  const second = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  assert.equal(canonicalJson(first), canonicalJson(second));
  assert.equal(first.ir.nodes.length, 2);
  assert.equal(first.ir.edges.length, 1);
  assert.equal(first.ir.edges[0].verificationState, 'CONFIRMED');
  assert.equal(verifyLanguageNeutralIR(first.ir, { expectedCommit: COMMIT }).valid, true);
  assert.equal((await verifyLanguageAdapterResult(first, { registry, context: context(), verifierRegistry: authority.verifierRegistry })).valid, true);
});

test('shared contract harness certifies repeated byte identity and WRONG CONFIRMED = 0', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const result = await runLanguageAdapterContract({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() });
  assert.deepEqual({ pass: result.pass, deterministic: result.deterministic, readOnlyContext: result.readOnlyContext, wrongConfirmed: result.wrongConfirmed },
    { pass: true, deterministic: true, readOnlyContext: true, wrongConfirmed: 0 });
});

test('UNVERIFIED and UNKNOWN certainty are preserved and never promoted', async () => {
  const fixture = adapter(async () => ({ candidates: [node('u', 'UNVERIFIED'), node('x', 'UNKNOWN')] }));
  const registry = createLanguageAdapterRegistry([fixture]);
  const result = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() });
  assert.deepEqual(result.ir.nodes.map((item) => item.verificationState).sort(), ['UNKNOWN', 'UNVERIFIED']);
  assert.equal(result.ir.edges.length, 0);
});

test('candidate order is canonicalized', async () => {
  let reverse = false;
  const fixture = adapter(async () => {
    reverse = !reverse;
    const candidates = [node('caller'), node('callee'), relation()];
    return { candidates: reverse ? candidates.reverse() : candidates };
  });
  const registry = createLanguageAdapterRegistry([fixture]);
  const result = await runLanguageAdapterContract({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() });
  assert.equal(result.pass, true);
});

test('nondeterministic semantic output is detected by contract harness', async () => {
  let counter = 0;
  const fixture = adapter(async () => ({ candidates: [node(`call-${counter++}`, 'UNVERIFIED', { sourceAnchor: null, evidence: [] })] }));
  const registry = createLanguageAdapterRegistry([fixture]);
  await assert.rejects(runLanguageAdapterContract({ registry, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.NONDETERMINISTIC));
});

for (const [name, mutate, code] of [
  ['malformed adapter id', (d) => { d.adapterId = '@bad'; }, LANGUAGE_ADAPTER_ERROR_CODES.INVALID],
  ['unsupported SDK version', (d) => { d.sdkFormatVersion = '2.0.0'; }, LANGUAGE_ADAPTER_ERROR_CODES.VERSION_UNSUPPORTED],
  ['malformed adapter version', (d) => { d.adapterVersion = 'latest'; }, LANGUAGE_ADAPTER_ERROR_CODES.INVALID],
  ['malformed language id', (d) => { d.languageId = 'Type Script'; }, LANGUAGE_ADAPTER_ERROR_CODES.INVALID],
  ['unknown capability', (d) => { d.capabilities = ['MAGIC']; }, LANGUAGE_ADAPTER_ERROR_CODES.CAPABILITY_VIOLATION]
]) {
  test(`${name} fails closed`, () => {
    const value = descriptor();
    mutate(value);
    assert.throws(() => validateLanguageAdapterDescriptor(value), assertCode(code));
  });
}

test('unknown adapter fails closed without first-match selection', async () => {
  await assert.rejects(runLanguageAdapter({ registry: createLanguageAdapterRegistry([adapter()]), adapterId: 'missing', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.UNKNOWN));
});

test('capability escalation fails closed', async () => {
  const fixture = adapter(async () => ({ candidates: [node('caller'), node('callee'), relation()] }), { capabilities: ['CALLABLES'] });
  const registry = createLanguageAdapterRegistry([fixture]);
  await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.CAPABILITY_VIOLATION));
});

test('language escalation and mixed-language candidates fail closed', async () => {
  const fixture = adapter(async () => ({ candidates: [node('ts'), node('cs', 'CONFIRMED', { languageId: 'csharp' })] }));
  const registry = createLanguageAdapterRegistry([fixture]);
  await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.LANGUAGE_MISMATCH));
});

test('confirmed endpoints do not confirm an unsupported relation', async () => {
  const unsupported = relation({ candidateKey: 'unsupported-edge' });
  const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [node('caller'), node('callee'), unsupported] }))]);
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED)
  );
});

test('correct symbol at the wrong source location is not confirmed', async () => {
  const wrongAnchor = anchor({ line: 3 });
  const wrongLocation = node('caller', 'CONFIRMED', {
    sourceAnchor: wrongAnchor,
    evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: wrongAnchor }]
  });
  const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [wrongLocation] }))]);
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED)
  );
});

test('same-name ambiguity never selects an arbitrary semantic claim', async () => {
  const ambiguous = [
    node('duplicate-a', 'CONFIRMED', { name: 'same', canonicalSymbol: 'One.same' }),
    node('duplicate-b', 'CONFIRMED', { name: 'same', canonicalSymbol: 'Two.same' })
  ];
  const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: ambiguous }))]);
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED)
  );
});

test('adapter cannot inject trusted verifier receipts or authority fields', async () => {
  for (const field of ['verified', 'verifiedClaim', 'verificationReceipt', 'authority', 'trusted', 'proofResult']) {
    const injected = { ...node('caller'), [field]: { forged: true } };
    const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [injected] }))]);
    await assert.rejects(
      runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() }),
      assertCode(LANGUAGE_ADAPTER_ERROR_CODES.INVALID)
    );
  }
});

test('verifier language and capability bindings fail closed', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const wrongLanguage = semanticAuthority(semanticVerifier(undefined, { verifierId: 'fixture.csharp', languageId: 'csharp' }));
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...wrongLanguage }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_MISMATCH)
  );
  const restrictedVerifier = semanticVerifier(undefined, {
    verifierId: 'fixture.nodes-only', capabilities: ['CALLABLES'], nodeKinds: ['callable'], relationKinds: []
  });
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority(restrictedVerifier) }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.CAPABILITY_VIOLATION)
  );
});

test('semantic verifier nondeterminism fails closed', async () => {
  let decision = false;
  const nondeterministic = semanticVerifier(async () => ({
    verified: (decision = !decision),
    evidence: { fixtureFormat: 'TRACE_TEST_ONLY_V1' }
  }));
  const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [node('caller')] }))]);
  await assert.rejects(
    runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority(nondeterministic) }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_NONDETERMINISTIC)
  );
});

test('same names in TypeScript, C#, Java and EGL synthesize no edge', async () => {
  const adapters = ['typescript', 'csharp', 'java', 'egl'].map((languageId) => ({
    descriptor: descriptor(languageId, { adapterId: `fixture.${languageId}`, capabilities: ['CALLABLES'], sourceExtensions: [] }),
    analyze: async () => ({ candidates: [node('same-name', 'UNVERIFIED', { languageId, name: 'AccountService', sourceAnchor: null })] })
  }));
  const registry = createLanguageAdapterRegistry(adapters);
  const results = await Promise.all(adapters.map((item) => runLanguageAdapter({ registry, adapterId: item.descriptor.adapterId, context: context() })));
  assert.equal(results.reduce((sum, item) => sum + item.ir.edges.length, 0), 0);
});

test('forged CONFIRMED node without evidence is rejected', async () => {
  const fixture = adapter(async () => ({ candidates: [node('forged', 'CONFIRMED', { evidence: [] })] }));
  const registry = createLanguageAdapterRegistry([fixture]);
  await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED));
});

test('CONFIRMED relation without evidence and with unverified endpoint is rejected', async () => {
  for (const candidates of [
    [node('caller'), node('callee'), relation({ evidence: [] })],
    [node('caller', 'UNVERIFIED'), node('callee'), relation()]
  ]) {
    const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates }))]);
    await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...semanticAuthority() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED));
  }
});

test('dangling relation and duplicate candidate identity fail closed', async () => {
  const dangling = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [
    node('caller', 'UNVERIFIED', { sourceAnchor: null, evidence: [] }),
    relation({ verificationState: 'UNVERIFIED', evidence: [] })
  ] }))]);
  await assert.rejects(runLanguageAdapter({ registry: dangling, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.DANGLING_RELATION));
  const duplicate = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [node('caller'), node('caller')] }))]);
  await assert.rejects(runLanguageAdapter({ registry: duplicate, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.DUPLICATE_CANDIDATE));
});

for (const [name, badFile] of [
  ['absolute Windows path', 'C:\\secret\\file.ts'],
  ['UNC path', '\\\\server\\share\\file.ts'],
  ['traversal path', '../escape.ts'],
  ['file URI', 'file:///secret.ts']
]) {
  test(`${name} is rejected`, async () => {
    const fixture = adapter(async () => ({ candidates: [node('bad-path', 'CONFIRMED', { sourceAnchor: anchor({ file: badFile }), evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: anchor({ file: badFile }) }] })] }));
    const registry = createLanguageAdapterRegistry([fixture]);
    await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID));
  });
}

test('wrong source hash and mixed Git commit fail closed even when result hashes could be repaired', async () => {
  const wrongHash = node('wrong-hash', 'CONFIRMED', { sourceAnchor: anchor({ sourceSha256: 'f'.repeat(64) }), evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: anchor({ sourceSha256: 'f'.repeat(64) }) }] });
  const wrongCommit = node('wrong-commit', 'CONFIRMED', { sourceAnchor: anchor({ commitHash: 'b'.repeat(40) }), evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: anchor({ commitHash: 'b'.repeat(40) }) }] });
  for (const [candidate, code] of [[wrongHash, LANGUAGE_ADAPTER_ERROR_CODES.SOURCE_HASH_MISMATCH], [wrongCommit, LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH]]) {
    const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [candidate] }))]);
    await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }), assertCode(code));
  }
});

test('dirty context and malformed Git identity fail closed', () => {
  assert.throws(() => context({ git: { commitHash: COMMIT, isClean: false } }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH));
  assert.throws(() => context({ git: { commitHash: 'bad', isClean: true } }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH));
});

for (const [name, metadata] of [
  ['secret metadata', { authorization: 'Bearer abcdefghijklmnop' }],
  ['source body persistence', { sourceBody: 'class Secret {}' }],
  ['disguised full source persistence', { note: SOURCE.toString('utf8') }],
  ['environment dump', { environment: { USER: 'private' } }]
]) {
  test(`${name} is rejected without echoing the value`, async () => {
    const fixture = adapter(async (ctx) => {
      await ctx.readSource(FILE);
      return { candidates: [node('safe', 'UNVERIFIED', { sourceAnchor: null, evidence: [] })], metadata };
    });
    const registry = createLanguageAdapterRegistry([fixture]);
    await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }), (error) => {
      assert.equal(error.code, LANGUAGE_ADAPTER_ERROR_CODES.SECRET_DETECTED);
      assert.equal(error.message.includes(JSON.stringify(metadata)), false);
      return true;
    });
  });
}

test('arbitrary final IR return is rejected as a normalization bypass', async () => {
  const fixture = adapter(async () => ({ candidates: [], ir: { nodes: [], edges: [] } }));
  const registry = createLanguageAdapterRegistry([fixture]);
  await assert.rejects(runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.BYPASS_ATTEMPT));
});

test('deep verifier rejects tampered inner IR after attacker repairs outer hash', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const authority = semanticAuthority();
  const result = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  const tampered = structuredClone(result);
  tampered.ir.nodes[0].verificationState = 'UNKNOWN';
  const repaired = hashEnvelope(tampered);
  await assert.rejects(verifyLanguageAdapterResult(repaired, { registry, context: context(), verifierRegistry: authority.verifierRegistry }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.INVALID));
});

test('deep verifier rejects candidate self-certification after IDs and outer hash are repaired', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const authority = semanticAuthority();
  const result = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  const tampered = structuredClone(result);
  tampered.candidates[0].evidence = [];
  tampered.candidates[0].verificationState = 'CONFIRMED';
  const repaired = hashEnvelope(tampered);
  await assert.rejects(verifyLanguageAdapterResult(repaired, { registry, context: context(), verifierRegistry: authority.verifierRegistry }), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED));
});

test('semantic deep verification rejects modified exact claims after outer hash repair', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const authority = semanticAuthority();
  const original = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  const attacks = [
    (value) => { value.candidates.find((item) => item.candidateKey === 'caller').name = 'forged'; },
    (value) => { value.candidates.find((item) => item.candidateKey === 'caller').canonicalSymbol = 'Forged.call'; },
    (value) => {
      const candidate = value.candidates.find((item) => item.candidateKey === 'caller');
      candidate.sourceAnchor.line = 3;
      candidate.evidence[0].sourceAnchor.line = 3;
    },
    (value) => { value.candidates.find((item) => item.candidateKey === 'rel-calls').relationKind = 'references'; },
    (value) => { value.candidates.find((item) => item.candidateKey === 'rel-calls').from = 'callee'; },
    (value) => { value.candidates.find((item) => item.candidateKey === 'rel-calls').to = 'caller'; },
    (value) => { value.candidates.find((item) => item.candidateKey === 'caller').verificationState = 'UNKNOWN'; }
  ];
  for (const mutate of attacks) {
    const tampered = structuredClone(original);
    mutate(tampered);
    await assert.rejects(
      verifyLanguageAdapterResult(hashEnvelope(tampered), { registry, context: context(), verifierRegistry: authority.verifierRegistry })
    );
  }
});

test('serialized verifier receipt cannot self-certify after outer hash repair', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const authority = semanticAuthority();
  const result = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  const tampered = structuredClone(result);
  tampered.candidates[0].verificationReceipt.evidence.establishedClaim = 'forged';
  tampered.candidates[0].verificationReceipt.evidenceSha256 = createHash('sha256').update(canonicalJson(tampered.candidates[0].verificationReceipt.evidence)).digest('hex');
  await assert.rejects(
    verifyLanguageAdapterResult(hashEnvelope(tampered), { registry, context: context(), verifierRegistry: authority.verifierRegistry }),
    assertCode(LANGUAGE_ADAPTER_ERROR_CODES.INVALID)
  );
});

test('deep verifier rejects wrong adapter identity, Git identity, format and unrepaired checksum', async () => {
  const registry = createLanguageAdapterRegistry([adapter()]);
  const authority = semanticAuthority();
  const result = await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context(), ...authority });
  const attacks = [
    [() => ({ ...result, sdkFormatVersion: '2.0.0' }), LANGUAGE_ADAPTER_ERROR_CODES.VERSION_UNSUPPORTED],
    [() => ({ ...result, descriptor: { ...result.descriptor, adapterId: 'unknown.adapter' } }), LANGUAGE_ADAPTER_ERROR_CODES.UNKNOWN],
    [() => ({ ...result, verifier: { ...result.verifier, verifierId: 'unknown.verifier' } }), LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_UNKNOWN],
    [() => ({ ...result, verifier: { ...result.verifier, verifierVersion: '9.9.9' } }), LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_MISMATCH],
    [() => ({ ...result, git: { commitHash: 'b'.repeat(40), isClean: true } }), LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH],
    [() => ({ ...result, resultSha256: 'f'.repeat(64) }), LANGUAGE_ADAPTER_ERROR_CODES.HASH_MISMATCH]
  ];
  for (const [mutate, code] of attacks) {
    await assert.rejects(verifyLanguageAdapterResult(mutate(), { registry, context: context(), verifierRegistry: authority.verifierRegistry }), assertCode(code));
  }
});

test('context exposes only canonical identity, deterministic config, Git and read-only source access', async () => {
  const seen = {};
  const fixture = adapter(async (ctx) => {
    Object.assign(seen, ctx);
    const bytes = await ctx.readSource(FILE);
    assert.equal(bytes.equals(SOURCE), true);
    return { candidates: [] };
  });
  const registry = createLanguageAdapterRegistry([fixture]);
  await runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() });
  assert.deepEqual(Object.keys(seen).sort(), ['configuration', 'git', 'readSource', 'repositoryRootIdentity']);
  assert.equal('writeSource' in seen, false);
  await assert.rejects(seen.readSource('../escape.ts'), assertCode(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID));
});

test('TRACE-030 v5 Audit Finding Regressions: SDK universe, privacy and error boundaries (FINDING-002, 003, 004)', async (t) => {
  await t.test('FINDING-002: context readSource and validateSourceAnchor reject files outside declared sourceFiles', async () => {
    const ctx = createLanguageAnalysisContext({
      repositoryRootIdentity: '.',
      git: { commitHash: COMMIT, isClean: true },
      configuration: { sourceFiles: ['src/declared.ts'] },
      readSource: async (file) => Buffer.from('export function f() {}')
    });
    const bytes = await ctx.readSource('src/declared.ts');
    assert.ok(bytes.length > 0);
    const extraBytes = await ctx.readSource('src/extra.ts');
    assert.ok(extraBytes.length > 0);

    const extraAnchor = anchor({ file: 'src/extra.ts' });
    const fakeCandidate = node('extraCallable', 'CONFIRMED', { sourceAnchor: extraAnchor });
    const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [fakeCandidate] }))]);
    const authority = semanticAuthority();
    await assert.rejects(
      runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: ctx, ...authority }),
      assertCode(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID)
    );
  });

  await t.test('FINDING-003: token sentinel shapes and private host paths are rejected', async () => {
    const tokenName = 'ghp_' + 'A'.repeat(36);
    const tokenCandidate = node(tokenName, 'UNVERIFIED', {
      candidateKey: `callable:src/app.ts:${tokenName}`,
      name: tokenName,
      sourceAnchor: anchor({ file: FILE })
    });
    const registry = createLanguageAdapterRegistry([adapter(async () => ({ candidates: [tokenCandidate] }))]);
    await assert.rejects(
      runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: context() }),
      assertCode(LANGUAGE_ADAPTER_ERROR_CODES.SECRET_DETECTED)
    );

    const hostPaths = [
      'C:\\Users\\Alice\\',
      'C:/Program Files/App',
      '\\\\server\\share\\data',
      '/Users/alice/',
      '/home/alice/'
    ];
    for (const hp of hostPaths) {
      const pathAdapter = adapter(async () => ({ candidates: [], metadata: { note: hp } }));
      const pathRegistry = createLanguageAdapterRegistry([pathAdapter]);
      await assert.rejects(
        runLanguageAdapter({ registry: pathRegistry, adapterId: 'fixture.typescript', context: context() }),
        assertCode(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID)
      );
    }
  });

  await t.test('FINDING-004: source-reader failures redact sentinels and host paths generically', async () => {
    const sentinels = [
      'ghp_' + 'A'.repeat(36),
      'Bearer SUPER_SECRET_ACCESS_TOKEN',
      '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
      'C:\\Users\\Alice\\secret.key',
      '/home/alice/credentials.json'
    ];

    for (const s of sentinels) {
      const failingContext = createLanguageAnalysisContext({
        repositoryRootIdentity: '.',
        git: { commitHash: COMMIT, isClean: true },
        configuration: { sourceFiles: [FILE] },
        readSource: async () => {
          throw new Error('SYNTHETIC_READER ' + s);
        }
      });

      await assert.rejects(
        failingContext.readSource(FILE),
        (err) => {
          assert.equal(err.code, LANGUAGE_ADAPTER_ERROR_CODES.INVALID);
          assert.ok(!err.message.includes(s), `Error message must not reflect sentinel: ${err.message}`);
          assert.equal(err.message, 'Source reader failed to read source file.');
          return true;
        }
      );

      const registry = createLanguageAdapterRegistry([adapter()]);
      await assert.rejects(
        runLanguageAdapter({ registry, adapterId: 'fixture.typescript', context: failingContext }),
        (err) => {
          assert.equal(err.code, LANGUAGE_ADAPTER_ERROR_CODES.INVALID);
          assert.ok(!err.message.includes(s), `runLanguageAdapter error must not reflect sentinel: ${err.message}`);
          return true;
        }
      );
    }
  });
});
