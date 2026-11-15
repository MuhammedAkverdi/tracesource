import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { repairedSemanticForgery } from '../javascript-typescript-adapter/audit-correction-fixture.js';
import { assertNoHostPaths, assertNoSourceBody, scanForSecrets, canonicalLanguageConfiguration } from '../../packages/polyglot-beta/src/manifest.js';
import {
  createLanguageAdapterRegistry,
  createLanguageVerifierRegistry,
  createLanguageAnalysisContext,
  runLanguageAdapter,
  verifyLanguageAdapterResult
} from '../../packages/language-adapter-sdk/src/index.js';
import {
  createJavaScriptAdapter,
  createJavaScriptVerifier,
  createTypeScriptAdapter,
  createTypeScriptVerifier
} from '../../packages/javascript-typescript-adapter/src/index.js';
import {
  createCsharpAdapter,
  createCsharpVerifier,
  disposeSharedWorker
} from '../../packages/csharp-dotnet-adapter/src/index.js';
import {
  createKotlinAdapter,
  createKotlinVerifier
} from '../../packages/kotlin-jvm-adapter/src/index.js';
import {
  POLYGLOT_BETA_FORMAT_VERSION,
  SUPPORTED_POLYGLOT_LANGUAGES,
  POLYGLOT_BETA_ERROR_CODES,
  PolyglotBetaError,
  runPolyglotBetaAnalysis,
  verifyPolyglotBetaResult,
  runPolyglotBetaContract,
  canonicalJson,
  sha256
} from '../../packages/polyglot-beta/src/index.js';

const COMMIT = 'd'.repeat(40);

const kotlinHome = process.env.TRACE_KOTLIN_HOME;
const javaHome = process.env.TRACE_KOTLIN_JAVA_HOME;

if (!kotlinHome?.trim() || !javaHome?.trim()) {
  throw new Error('TRACE-030 prerequisites: set TRACE_KOTLIN_HOME and TRACE_KOTLIN_JAVA_HOME.');
}

const kotlinOptions = {
  kotlinHome,
  javaHome
};

after(() => {
  disposeSharedWorker();
});

function createMockHarness(sources, contextOverrides = {}) {
  const adapterRegistry = createLanguageAdapterRegistry([
    createJavaScriptAdapter(),
    createTypeScriptAdapter(),
    createCsharpAdapter(),
    createKotlinAdapter(kotlinOptions)
  ]);

  const verifierRegistry = createLanguageVerifierRegistry([
    createJavaScriptVerifier(),
    createTypeScriptVerifier(),
    createCsharpVerifier(),
    createKotlinVerifier(kotlinOptions)
  ]);

  const context = createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: {},
    readSource: async (file) => {
      const content = sources[file];
      if (content === undefined) {
        throw new Error(`File not found in test fixture: ${file}`);
      }
      return typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    },
    ...contextOverrides
  });

  return { adapterRegistry, verifierRegistry, context };
}

// Bounded deterministic sources for the 4 real production languages
const JS_SOURCE = [
  'export function jsCompute() {',
  '  return 42;',
  '}',
  'export function jsCaller() {',
  '  return jsCompute();',
  '}'
].join('\n');

const TS_SOURCE = [
  'export function tsCompute(): number {',
  '  return 84;',
  '}',
  'export function tsCaller(): number {',
  '  return tsCompute();',
  '}'
].join('\n');

const CS_SOURCE = [
  'namespace App {',
  '    public class Worker {',
  '        public int Compute() => 126;',
  '        public int Run() => Compute();',
  '    }',
  '}'
].join('\n');

const KT_SOURCE = [
  'package sample',
  'fun alpha() = 168',
  'fun beta() = alpha()'
].join('\n');

const REAL_FIXTURE_SOURCES = {
  'src/js/math.js': JS_SOURCE,
  'src/ts/greeter.ts': TS_SOURCE,
  'src/cs/Worker.cs': CS_SOURCE,
  'src/kt/Worker.kt': KT_SOURCE
};

const REAL_TARGETS_4_LANG = [
  {
    languageId: 'javascript',
    adapterId: 'trace.javascript-adapter',
    verifierId: 'trace.javascript-semantic-verifier',
    sourceFiles: ['src/js/math.js']
  },
  {
    languageId: 'typescript',
    adapterId: 'trace.typescript-adapter',
    verifierId: 'trace.typescript-semantic-verifier',
    sourceFiles: ['src/ts/greeter.ts']
  },
  {
    languageId: 'csharp',
    adapterId: 'trace.csharp-adapter',
    verifierId: 'trace.csharp-semantic-verifier',
    sourceFiles: ['src/cs/Worker.cs']
  },
  {
    languageId: 'kotlin',
    adapterId: 'trace.kotlin-adapter',
    verifierId: 'trace.kotlin-semantic-verifier',
    sourceFiles: ['src/kt/Worker.kt'],
    configuration: { classpath: [], jvmTarget: '21' }
  }
];

// ============================================================================
// SECTION A: REAL POLYGLOT INTEGRATION FIXTURE (4 REAL LANGUAGES)
// ============================================================================
test('TRACE-030 Section A: Real Polyglot Acceptance Fixture (JS + TS + C# + Kotlin)', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);

  await t.test('1. Runs all 4 real production adapters and independent verifiers together', async () => {
    const result = await runPolyglotBetaAnalysis({
      targets: REAL_TARGETS_4_LANG,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(result.schemaVersion, POLYGLOT_BETA_FORMAT_VERSION);
    assert.deepEqual(result.participatingLanguages, ['csharp', 'javascript', 'kotlin', 'typescript']);
    assert.equal(result.targets.length, 4);
    assert.ok(result.aggregateSha256);

    // Each language child result exists
    for (const lang of ['javascript', 'typescript', 'csharp', 'kotlin']) {
      const child = result.childResults[lang];
      assert.ok(child, `Child result for ${lang} must exist`);
      assert.equal(child.descriptor.languageId, lang);
      assert.ok(child.resultSha256);
      assert.ok(child.ir);

      // Confirm each child has established compiler-backed CONFIRMED callables and calls
      const confirmedCallables = child.candidates.filter(
        (c) => c.nodeKind === 'callable' && c.verificationState === 'CONFIRMED'
      );
      assert.ok(confirmedCallables.length >= 2, `${lang} must have at least 2 CONFIRMED callables`);

      const confirmedCalls = child.candidates.filter(
        (c) => c.relationKind === 'calls' && c.verificationState === 'CONFIRMED'
      );
      assert.ok(confirmedCalls.length >= 1, `${lang} must have at least 1 CONFIRMED call relation`);

      // All confirmed candidates must have valid verification receipts
      for (const candidate of child.candidates.filter((c) => c.verificationState === 'CONFIRMED')) {
        assert.ok(candidate.verificationReceipt, `${lang} confirmed candidate must have receipt`);
        assert.equal(candidate.verificationReceipt.languageId, lang);
      }
    }

    // Zero cross-language relations
    for (const [lang, child] of Object.entries(result.childResults)) {
      const nodeIds = new Set(child.ir.nodes.map((n) => n.id));
      for (const edge of child.ir.edges) {
        assert.ok(nodeIds.has(edge.from), `Edge 'from' must be in ${lang}`);
        assert.ok(nodeIds.has(edge.to), `Edge 'to' must be in ${lang}`);
      }
    }
  });

  await t.test('2. Deep verification accepts valid 4-language result', async () => {
    const result = await runPolyglotBetaAnalysis({
      targets: REAL_TARGETS_4_LANG,
      adapterRegistry,
      verifierRegistry,
      context
    });

    const verifyOut = await verifyPolyglotBetaResult(result, {
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(verifyOut.valid, true);
    assert.equal(verifyOut.aggregateSha256, result.aggregateSha256);
    assert.equal(verifyOut.targetCount, 4);
  });

  await t.test('3. runPolyglotBetaContract confirms two-pass determinism and WRONG CONFIRMED = 0', async () => {
    const contractOut = await runPolyglotBetaContract({
      targets: REAL_TARGETS_4_LANG,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(contractOut.pass, true);
    assert.equal(contractOut.deterministic, true);
    assert.equal(contractOut.wrongConfirmed, 0);
  });
});

// ============================================================================
// SECTION B: DETERMINISM AND INPUT ORDER INVARIANCE
// ============================================================================
test('TRACE-030 Section B: Determinism and Order Invariance', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);

  await t.test('1. Repeated runs produce byte-identical JSON and identical aggregateSha256', async () => {
    const run1 = await runPolyglotBetaAnalysis({
      targets: REAL_TARGETS_4_LANG,
      adapterRegistry,
      verifierRegistry,
      context
    });

    const run2 = await runPolyglotBetaAnalysis({
      targets: REAL_TARGETS_4_LANG,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(run1.aggregateSha256, run2.aggregateSha256);
    assert.equal(canonicalJson(run1), canonicalJson(run2));
  });

  await t.test('2. Shuffled and reversed input target order produces byte-identical output', async () => {
    const forwardTargets = [...REAL_TARGETS_4_LANG];
    const reversedTargets = [...REAL_TARGETS_4_LANG].reverse();
    const shuffledTargets = [
      REAL_TARGETS_4_LANG[3], // kotlin
      REAL_TARGETS_4_LANG[0], // javascript
      REAL_TARGETS_4_LANG[2], // csharp
      REAL_TARGETS_4_LANG[1]  // typescript
    ];

    const resForward = await runPolyglotBetaAnalysis({
      targets: forwardTargets,
      adapterRegistry,
      verifierRegistry,
      context
    });

    const resReversed = await runPolyglotBetaAnalysis({
      targets: reversedTargets,
      adapterRegistry,
      verifierRegistry,
      context
    });

    const resShuffled = await runPolyglotBetaAnalysis({
      targets: shuffledTargets,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(resForward.aggregateSha256, resReversed.aggregateSha256);
    assert.equal(resForward.aggregateSha256, resShuffled.aggregateSha256);
    assert.equal(canonicalJson(resForward), canonicalJson(resReversed));
    assert.equal(canonicalJson(resForward), canonicalJson(resShuffled));
  });
});

// ============================================================================
// SECTION C: AUTHORITY AND REGISTRY BINDING
// ============================================================================
test('TRACE-030 Section C: Authority and Registry Binding', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);

  await t.test('1. Unknown adapter ID is rejected fail-closed', async () => {
    const invalidTargets = [
      {
        languageId: 'javascript',
        adapterId: 'trace.unknown-adapter',
        verifierId: 'trace.javascript-semantic-verifier',
        sourceFiles: ['src/js/math.js']
      },
      REAL_TARGETS_4_LANG[1]
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: invalidTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH ||
          err.code === POLYGLOT_BETA_ERROR_CODES.UNKNOWN_ADAPTER
        );
        return true;
      }
    );
  });

  await t.test('2. Unknown verifier ID is rejected fail-closed', async () => {
    const invalidTargets = [
      REAL_TARGETS_4_LANG[0],
      {
        languageId: 'typescript',
        adapterId: 'trace.typescript-adapter',
        verifierId: 'trace.fake-verifier',
        sourceFiles: ['src/ts/greeter.ts']
      }
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: invalidTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH ||
          err.code === POLYGLOT_BETA_ERROR_CODES.UNKNOWN_VERIFIER
        );
        return true;
      }
    );
  });

  await t.test('3. Adapter and verifier language mismatch is rejected fail-closed', async () => {
    const invalidTargets = [
      {
        languageId: 'javascript',
        adapterId: 'trace.typescript-adapter',
        verifierId: 'trace.javascript-semantic-verifier',
        sourceFiles: ['src/js/math.js']
      },
      REAL_TARGETS_4_LANG[1]
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: invalidTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH);
        return true;
      }
    );
  });

  await t.test('4. Child failure (e.g. missing source) fails whole polyglot run fail-closed', async () => {
    const missingSources = {
      ...REAL_FIXTURE_SOURCES
    };
    delete missingSources['src/js/math.js'];
    const { adapterRegistry: ar, verifierRegistry: vr, context: ctx } = createMockHarness(missingSources);

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
          adapterRegistry: ar,
          verifierRegistry: vr,
          context: ctx
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_FAILURE ||
          err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED
        );
        return true;
      }
    );
  });
});

// ============================================================================
// SECTION D: PROVENANCE AND INTEGRITY
// ============================================================================
test('TRACE-030 Section D: Provenance and Integrity', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);

  await t.test('1. Dirty Git repository is rejected fail-closed', async () => {
    const dirtyContext = {
      repositoryRootIdentity: '.',
      git: { commitHash: COMMIT, isClean: false },
      readSource: async (file) => Buffer.from(REAL_FIXTURE_SOURCES[file] || '')
    };

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
          adapterRegistry,
          verifierRegistry,
          context: dirtyContext
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH);
        return true;
      }
    );
  });

  await t.test('2. Verification against different Git commit is rejected fail-closed', async () => {
    const result = await runPolyglotBetaAnalysis({
      targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
      adapterRegistry,
      verifierRegistry,
      context
    });

    const differentGitContext = createLanguageAnalysisContext({
      repositoryRootIdentity: '.',
      git: { commitHash: 'e'.repeat(40), isClean: true },
      readSource: async (file) => Buffer.from(REAL_FIXTURE_SOURCES[file] || '')
    });

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(result, {
          adapterRegistry,
          verifierRegistry,
          context: differentGitContext
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH);
        return true;
      }
    );
  });

  await t.test('3. Verification against different repository root is rejected fail-closed', async () => {
    const result = await runPolyglotBetaAnalysis({
      targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
      adapterRegistry,
      verifierRegistry,
      context
    });

    const differentRootContext = createLanguageAnalysisContext({
      repositoryRootIdentity: 'subfolder',
      git: { commitHash: COMMIT, isClean: true },
      readSource: async (file) => Buffer.from(REAL_FIXTURE_SOURCES[file] || '')
    });

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(result, {
          adapterRegistry,
          verifierRegistry,
          context: differentRootContext
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.REPOSITORY_MISMATCH);
        return true;
      }
    );
  });

  await t.test('4. Source content mutation after analysis fails deep verification', async () => {
    const result = await runPolyglotBetaAnalysis({
      targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
      adapterRegistry,
      verifierRegistry,
      context
    });

    // Mutate source reader content
    const mutatedContext = createLanguageAnalysisContext({
      repositoryRootIdentity: '.',
      git: { commitHash: COMMIT, isClean: true },
      readSource: async (file) => {
        if (file === 'src/js/math.js') {
          return Buffer.from('export function jsCompute() { return 999; }');
        }
        return Buffer.from(REAL_FIXTURE_SOURCES[file] || '');
      }
    });

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(result, {
          adapterRegistry,
          verifierRegistry,
          context: mutatedContext
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED);
        return true;
      }
    );
  });
});

// ============================================================================
// SECTION E: OWNERSHIP AND BOUNDARY ISOLATION
// ============================================================================
test('TRACE-030 Section E: Ownership and Boundary Isolation', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);

  await t.test('1. Fewer than 2 languages is rejected fail-closed', async () => {
    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: [REAL_TARGETS_4_LANG[0]],
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.LANGUAGE_COUNT);
        return true;
      }
    );
  });

  await t.test('2. Duplicate language target is rejected fail-closed', async () => {
    const dupTargets = [
      REAL_TARGETS_4_LANG[0],
      {
        languageId: 'javascript',
        adapterId: 'trace.javascript-adapter',
        verifierId: 'trace.javascript-semantic-verifier',
        sourceFiles: ['src/js/other.js']
      }
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: dupTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.DUPLICATE_LANGUAGE);
        return true;
      }
    );
  });

  await t.test('3. Unsupported language is rejected fail-closed', async () => {
    const unsupported = [
      REAL_TARGETS_4_LANG[0],
      {
        languageId: 'python',
        adapterId: 'trace.python-adapter',
        verifierId: 'trace.python-verifier',
        sourceFiles: ['main.py']
      }
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: unsupported,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.UNSUPPORTED_LANGUAGE);
        return true;
      }
    );
  });

  await t.test('4. Overlapping source file across targets is rejected fail-closed', async () => {
    const overlapTargets = [
      {
        languageId: 'javascript',
        adapterId: 'trace.javascript-adapter',
        verifierId: 'trace.javascript-semantic-verifier',
        sourceFiles: ['shared/common.js']
      },
      {
        languageId: 'typescript',
        adapterId: 'trace.typescript-adapter',
        verifierId: 'trace.typescript-semantic-verifier',
        sourceFiles: ['shared/common.js'] // overlapped!
      }
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: overlapTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.SOURCE_OVERLAP ||
          err.code === POLYGLOT_BETA_ERROR_CODES.SOURCE_OWNERSHIP
        );
        return true;
      }
    );
  });

  await t.test('5. Invalid file extension ownership is rejected fail-closed', async () => {
    const wrongExtTargets = [
      REAL_TARGETS_4_LANG[0],
      {
        languageId: 'csharp',
        adapterId: 'trace.csharp-adapter',
        verifierId: 'trace.csharp-semantic-verifier',
        sourceFiles: ['src/cs/Worker.kt'] // .kt belongs to Kotlin, not C#!
      }
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: wrongExtTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.SOURCE_OWNERSHIP);
        return true;
      }
    );
  });
});

// ============================================================================
// SECTION F: AGGREGATE TAMPERING
// ============================================================================
test('TRACE-030 Section F: Aggregate Tampering', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);
  const validResult = await runPolyglotBetaAnalysis({
    targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
    adapterRegistry,
    verifierRegistry,
    context
  });

  await t.test('1. Tampered aggregate SHA-256 is rejected', async () => {
    const tampered = {
      ...validResult,
      aggregateSha256: 'f'.repeat(64)
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(tampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.HASH_MISMATCH);
        return true;
      }
    );
  });

  await t.test('2. Tampered child result SHA-256 is rejected', async () => {
    const tamperedChild = {
      ...validResult.childResults.javascript,
      resultSha256: '0'.repeat(64)
    };
    const tamperedChildResults = {
      ...validResult.childResults,
      javascript: tamperedChild
    };
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, childResults: tamperedChildResults };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED);
        return true;
      }
    );
  });

  await t.test('3. Removed child result is rejected', async () => {
    const tamperedChildResults = {
      javascript: validResult.childResults.javascript
      // typescript removed!
    };
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, childResults: tamperedChildResults };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.MISSING_CHILD);
        return true;
      }
    );
  });

  await t.test('4. Injected extra child result is rejected', async () => {
    const tamperedChildResults = {
      ...validResult.childResults,
      kotlin: validResult.childResults.javascript // fake extra child
    };
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, childResults: tamperedChildResults };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.EXTRA_CHILD);
        return true;
      }
    );
  });

  await t.test('5. Deep verifier catches child candidate tamper after outer hash recalculation', async () => {
    // Modify one candidate in child result
    const child = JSON.parse(JSON.stringify(validResult.childResults.javascript));
    child.candidates[0].name = 'forgedName';
    const tamperedChildResults = {
      ...validResult.childResults,
      javascript: child
    };
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, childResults: tamperedChildResults };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED ||
          err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED
        );
        return true;
      }
    );
  });

  await t.test('6. Tampered adapterVersion in target summary with repaired aggregateSha256 is rejected fail-closed', async () => {
    const tamperedTargets = JSON.parse(JSON.stringify(validResult.targets));
    tamperedTargets[0].adapterVersion = '9.9.9';
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, targets: tamperedTargets };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED);
        return true;
      }
    );
  });

  await t.test('7. Tampered verifierVersion in target summary with repaired aggregateSha256 is rejected fail-closed', async () => {
    const tamperedTargets = JSON.parse(JSON.stringify(validResult.targets));
    tamperedTargets[0].verifierVersion = '9.9.9';
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, targets: tamperedTargets };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED);
        return true;
      }
    );
  });

  await t.test('8. Non-canonical/reordered target sourceFiles with repaired aggregateSha256 is rejected fail-closed', async () => {
    const twoFileSources = {
      ...REAL_FIXTURE_SOURCES,
      'src/js/extra.js': 'export function jsExtra() { return 100; }'
    };
    const { adapterRegistry: ar, verifierRegistry: vr, context: ctx } = createMockHarness(twoFileSources);
    const multiFileResult = await runPolyglotBetaAnalysis({
      targets: [
        {
          languageId: 'javascript',
          adapterId: 'trace.javascript-adapter',
          verifierId: 'trace.javascript-semantic-verifier',
          sourceFiles: ['src/js/math.js', 'src/js/extra.js']
        },
        REAL_TARGETS_4_LANG[1]
      ],
      adapterRegistry: ar,
      verifierRegistry: vr,
      context: ctx
    });

    const tamperedTargets = JSON.parse(JSON.stringify(multiFileResult.targets));
    // Reverse sourceFiles to violate canonical alphabetical sort
    tamperedTargets[0].sourceFiles.reverse();
    const { aggregateSha256, ...rest } = multiFileResult;
    const payload = { ...rest, targets: tamperedTargets };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry: ar,
          verifierRegistry: vr,
          context: ctx
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.INVALID);
        return true;
      }
    );
  });

  await t.test('9. Injected source configuration with repaired aggregateSha256 is rejected at configuration boundary', async () => {
    const tamperedTargets = JSON.parse(JSON.stringify(validResult.targets));
    tamperedTargets[0].configuration = {
      injectedSource: JS_SOURCE
    };
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, targets: tamperedTargets };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.INVALID);
        return true;
      }
    );
  });

  await t.test('10. Embedded absolute host paths with repaired aggregateSha256 are rejected fail-closed', async () => {
    const hostPathSamples = [
      'debug=C:\\Users\\someone\\repo',
      'path is C:\\Program Files\\tool',
      'prefix /Users/alice/project',
      'prefix /home/alice/project',
      '\\\\server\\share\\secret'
    ];

    for (const sample of hostPathSamples) {
      const tamperedTargets = JSON.parse(JSON.stringify(validResult.targets));
      tamperedTargets[0].configuration = { debugInfo: sample };
      const { aggregateSha256, ...rest } = validResult;
      const payload = { ...rest, targets: tamperedTargets };
      const repairedTampered = {
        ...payload,
        aggregateSha256: sha256(canonicalJson(payload))
      };

      await assert.rejects(
        async () => {
          await verifyPolyglotBetaResult(repairedTampered, {
            adapterRegistry,
            verifierRegistry,
            context
          });
        },
        (err) => {
          assert.ok(err instanceof PolyglotBetaError, `Expected PolyglotBetaError for '${sample}'`);
          assert.equal(
            err.code,
            POLYGLOT_BETA_ERROR_CODES.PATH_INVALID,
            `Expected PATH_INVALID for '${sample}', got '${err.code}'`
          );
          return true;
        }
      );
    }
  });

  await t.test('11. Unexpected field in result.git with repaired aggregateSha256 is rejected fail-closed', async () => {
    const tamperedGit = {
      ...validResult.git,
      forgedField: 'anything'
    };
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, git: tamperedGit };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.INVALID ||
          err.code === POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH
        );
        return true;
      }
    );
  });

  await t.test('12. Non-canonical empty configuration {} with repaired aggregateSha256 is rejected fail-closed', async () => {
    const tamperedTargets = JSON.parse(JSON.stringify(validResult.targets));
    assert.equal(tamperedTargets[0].configuration, null);
    tamperedTargets[0].configuration = {};
    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, targets: tamperedTargets };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.INVALID);
        return true;
      }
    );
  });
});

// ============================================================================
// SECTION G: CROSS-LANGUAGE RELATION SAFETY
// ============================================================================
test('TRACE-030 Section G: Cross-Language Relation Safety', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);
  const validResult = await runPolyglotBetaAnalysis({
    targets: [REAL_TARGETS_4_LANG[0], REAL_TARGETS_4_LANG[1]],
    adapterRegistry,
    verifierRegistry,
    context
  });

  await t.test('1. Injecting a cross-language relation into child IR fails closed', async () => {
    const jsChild = JSON.parse(JSON.stringify(validResult.childResults.javascript));
    const tsNode = validResult.childResults.typescript.ir.nodes[0];

    // Inject cross-language edge in JS IR pointing to TS node
    jsChild.ir.edges.push({
      id: 'cross-edge-1',
      kind: 'calls',
      from: jsChild.ir.nodes[0].id,
      to: tsNode.id,
      verificationState: 'CONFIRMED'
    });

    const tamperedChildResults = {
      ...validResult.childResults,
      javascript: jsChild
    };

    const { aggregateSha256, ...rest } = validResult;
    const payload = { ...rest, childResults: tamperedChildResults };
    const repairedTampered = {
      ...payload,
      aggregateSha256: sha256(canonicalJson(payload))
    };

    await assert.rejects(
      async () => {
        await verifyPolyglotBetaResult(repairedTampered, {
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.ok(
          err.code === POLYGLOT_BETA_ERROR_CODES.CROSS_LANGUAGE_EDGE ||
          err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED ||
          err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED
        );
        return true;
      }
    );
  });
});

// ============================================================================
// SECTION H: PRIVACY AND LEAK PREVENTION
// ============================================================================
test('TRACE-030 Section H: Privacy and Leak Prevention', async (t) => {
  const { adapterRegistry, verifierRegistry, context } = createMockHarness(REAL_FIXTURE_SOURCES);

  await t.test('1. Aggregate output contains no source body, toolchain path, username or secret', async () => {
    const result = await runPolyglotBetaAnalysis({
      targets: REAL_TARGETS_4_LANG,
      adapterRegistry,
      verifierRegistry,
      context
    });

    const serialized = canonicalJson(result);

    // No source statement bodies
    assert.ok(!serialized.includes('return 42;'), 'Source body leaked');
    assert.ok(!serialized.includes('return 84;'), 'Source body leaked');
    assert.ok(!serialized.includes('Compute() => 126;'), 'Source body leaked');
    assert.ok(!serialized.includes('alpha() = 168'), 'Source body leaked');

    // No absolute drive or machine path
    assert.ok(!/C:\\Users/iu.test(serialized), 'Absolute user path leaked');
    assert.ok(!/C:\\Program Files/iu.test(serialized), 'Program files path leaked');

    // No sensitive token words
    assert.ok(!/bearer\s+/iu.test(serialized), 'Bearer token leaked');
    assert.ok(!/BEGIN.*PRIVATE KEY/iu.test(serialized), 'Private key leaked');
  });

  await t.test('2. Secret tokens in target configuration fail closed', async () => {
    const sensitiveTargets = [
      {
        languageId: 'javascript',
        adapterId: 'trace.javascript-adapter',
        verifierId: 'trace.javascript-semantic-verifier',
        sourceFiles: ['src/js/math.js'],
        configuration: {
          apiKey: 'secret-token-value-12345'
        }
      },
      REAL_TARGETS_4_LANG[1]
    ];

    await assert.rejects(
      async () => {
        await runPolyglotBetaAnalysis({
          targets: sensitiveTargets,
          adapterRegistry,
          verifierRegistry,
          context
        });
      },
      (err) => {
        assert.ok(err instanceof PolyglotBetaError);
        assert.equal(err.code, POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED);
        return true;
      }
    );
  });
});

function repairAggregate(result) {
  const { aggregateSha256, ...payload } = structuredClone(result);
  return { ...payload, aggregateSha256: sha256(canonicalJson(payload)) };
}
function replaceChild(result, language, child) {
  const changed = structuredClone(result);
  changed.childResults[language] = child;
  const target = changed.targets.find(t => t.languageId === language);
  target.resultSha256 = child.resultSha256;
  target.irSha256 = child.ir.irSha256;
  target.counts = {
    candidateCount: child.candidates.length,
    confirmedCandidateCount: child.candidates.filter(c => c.verificationState === 'CONFIRMED').length,
    nodeCount: child.ir.nodes.length,
    confirmedNodeCount: child.ir.nodes.filter(n => n.verificationState === 'CONFIRMED').length,
    edgeCount: child.ir.edges.length,
    confirmedEdgeCount: child.ir.edges.filter(e => e.verificationState === 'CONFIRMED').length
  };
  return repairAggregate(changed);
}

test('TRACE-030 v5 authority: exact 1.0.5 four-language aggregate rejects repaired previous authorities', async t => {
  const harness = createMockHarness(REAL_FIXTURE_SOURCES);
  const valid = await runPolyglotBetaAnalysis({ ...harness, targets: REAL_TARGETS_4_LANG });
  await t.test('valid four-language aggregate binds JS/TS 1.0.5', async () => {
    assert.equal((await verifyPolyglotBetaResult(valid, harness)).valid, true);
    for (const language of ['javascript', 'typescript']) {
      assert.equal(valid.childResults[language].descriptor.adapterVersion, '1.0.5');
      assert.equal(valid.childResults[language].verifier.verifierVersion, '1.0.5');
      const summary = valid.targets.find(target => target.languageId === language);
      assert.equal(summary.adapterVersion, '1.0.5');
      assert.equal(summary.verifierVersion, '1.0.5');
    }
  });
  for (const language of ['javascript', 'typescript']) {
    for (const authority of ['adapter', 'verifier']) {
      for (const oldVersion of ['1.0.4', '1.0.3', '1.0.2', '1.0.1', '1.0.0']) {
        await t.test(`${language} repaired ${authority} ${oldVersion} authority rejects`, async () => {
          const changed = structuredClone(valid);
          const child = changed.childResults[language];
          const key = `${authority}Version`;
          const summary = changed.targets.find(target => target.languageId === language);
          summary[key] = oldVersion;
          (authority === 'adapter' ? child.descriptor : child.verifier)[key] = oldVersion;
          const { resultSha256, ...payload } = child;
          child.resultSha256 = sha256(canonicalJson(payload));
          const repaired = replaceChild(changed, language, child);
          const { aggregateSha256, ...aggregatePayload } = repaired;
          assert.equal(aggregateSha256, sha256(canonicalJson(aggregatePayload)));
          assert.equal(child.resultSha256, sha256(canonicalJson(payload)));
          const childContext = createLanguageAnalysisContext({
            repositoryRootIdentity: '.', git: harness.context.git,
            configuration: { sourceFiles: summary.sourceFiles }, readSource: harness.context.readSource
          });
          await assert.rejects(verifyLanguageAdapterResult(child, {
            registry: harness.adapterRegistry, verifierRegistry: harness.verifierRegistry, context: childContext
          }), error => error.code === (authority === 'adapter' ? 'ERR_ADAPTER_INVALID' : 'ERR_ADAPTER_VERIFIER_MISMATCH'));
          await assert.rejects(verifyPolyglotBetaResult(repaired, harness),
            error => error instanceof PolyglotBetaError && error.code === POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED);
        });
      }
    }
  }
});

test('TRACE-030 audit correction: exact child source universe and repaired semantic attacks', async t => {
  const sources = { 'a.js': JS_SOURCE, 'b.js': 'export function other() { return 7; }', 'a.ts': TS_SOURCE };
  const harness = createMockHarness(sources);
  const targets = [
    { ...REAL_TARGETS_4_LANG[0], sourceFiles: ['a.js'] },
    { ...REAL_TARGETS_4_LANG[1], sourceFiles: ['a.ts'] }
  ];
  const valid = await runPolyglotBetaAnalysis({ ...harness, targets });
  const childContext = files => createLanguageAnalysisContext({
    repositoryRootIdentity: '.', git: harness.context.git,
    configuration: { sourceFiles: files }, readSource: harness.context.readSource
  });
  await t.test('valid exact JS/TS child and modules deep verify', async () => {
    assert.equal((await verifyPolyglotBetaResult(valid, harness)).valid, true);
    for (const language of ['javascript', 'typescript']) {
      assert.equal(valid.childResults[language].descriptor.adapterVersion, '1.0.5');
      assert.equal(valid.childResults[language].verifier.verifierVersion, '1.0.5');
    }
  });
  for (const [name, files] of [
    ['foreign genuine child from readable other source', ['b.js']],
    ['extra genuine child candidates from wider source universe', ['a.js', 'b.js']]
  ]) {
    await t.test(name, async () => {
      const child = await runLanguageAdapter({ registry: harness.adapterRegistry,
        adapterId: 'trace.javascript-adapter', verifierRegistry: harness.verifierRegistry,
        verifierId: 'trace.javascript-semantic-verifier', context: childContext(files) });
      await assert.rejects(verifyPolyglotBetaResult(replaceChild(valid, 'javascript', child), harness),
        err => err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED);
    });
  }
  await t.test('target summary drops source while genuine evidence remains', async () => {
    const multi = await runPolyglotBetaAnalysis({ ...harness,
      targets: [{ ...targets[0], sourceFiles: ['a.js', 'b.js'] }, targets[1]] });
    const changed = structuredClone(multi);
    changed.targets[0].sourceFiles = ['a.js'];
    await assert.rejects(verifyPolyglotBetaResult(repairAggregate(changed), harness),
      err => err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED);
    // Inverse: valid narrow candidate set supplied to wider summary also rejects.
    await assert.rejects(verifyPolyglotBetaResult(replaceChild(multi, 'javascript', valid.childResults.javascript), harness),
      err => err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED);
  });
  for (const language of ['javascript', 'typescript']) {
    for (const kind of ['callsite', 'module']) {
      await t.test(`${language} repaired ${kind} child/IR/aggregate attack`, async () => {
        const adapter = harness.adapterRegistry.get(`trace.${language}-adapter`);
        const verifier = harness.verifierRegistry.get(`trace.${language}-semantic-verifier`);
        const files = language === 'javascript' ? ['a.js'] : ['a.ts'];
        const forged = await repairedSemanticForgery(adapter, verifier, childContext(files), kind);
        await assert.rejects(verifyPolyglotBetaResult(replaceChild(valid, language, forged), harness),
          err => err.code === POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED);
      });
    }
  }
});

test('TRACE-030 audit correction: configuration contract and error redaction', async t => {
  const harness = createMockHarness({ 'a.js': JS_SOURCE, 'a.ts': TS_SOURCE });
  const targets = [{ ...REAL_TARGETS_4_LANG[0], sourceFiles: ['a.js'] },
    { ...REAL_TARGETS_4_LANG[1], sourceFiles: ['a.ts'] }];
  const valid = await runPolyglotBetaAnalysis({ ...harness, targets });
  for (const configuration of [{ strict: true }, { note: 'private-note-sentinel' },
    { sourceFiles: ['a.js'] }, { files: ['a.js'] }, { token: 'synthetic-config-sentinel' }]) {
    await t.test(`reject configuration key ${Object.keys(configuration)[0]} in input and repaired output`, async () => {
      await assert.rejects(runPolyglotBetaAnalysis({ ...harness,
        targets: [{ ...targets[0], configuration }, targets[1]] }));
      const changed = structuredClone(valid);
      changed.targets[0].configuration = configuration;
      await assert.rejects(verifyPolyglotBetaResult(repairAggregate(changed), harness));
    });
  }
  await t.test('Kotlin keeps exact existing semantic inputs and classpath contract', () => {
    assert.deepEqual(canonicalLanguageConfiguration('kotlin', { classpath: [], jvmTarget: '21' }),
      { classpath: [], jvmTarget: '21' });
    assert.deepEqual(canonicalLanguageConfiguration('kotlin', {
      classpath: [{ file: 'lib/dependency.jar', sha256: 'a'.repeat(64) }], jvmTarget: '17'
    }).classpath, [{ file: 'lib/dependency.jar', sha256: 'a'.repeat(64) }]);
    for (const key of ['sourceFiles', 'files', 'note', 'strict', 'extra']) {
      assert.throws(() => canonicalLanguageConfiguration('kotlin', { classpath: [], jvmTarget: '21', [key]: true }));
    }
    assert.throws(() => canonicalLanguageConfiguration('kotlin', {
      classpath: [{ file: 'lib/dependency.jar', sha256: 'a'.repeat(64), note: 'unsupported' }], jvmTarget: '21'
    }));
    assert.throws(() => canonicalLanguageConfiguration('kotlin', { classpath: [], jvmTarget: '99' }));
    for (const file of ['lib\\dependency.jar', '../dependency.jar', 'lib/con.jar']) {
      assert.throws(() => canonicalLanguageConfiguration('kotlin', {
        classpath: [{ file, sha256: 'a'.repeat(64) }], jvmTarget: '21'
      }));
    }
    for (const lang of ['javascript', 'typescript', 'csharp', 'kotlin']) {
      assert.equal(canonicalLanguageConfiguration(lang, {}), null);
      assert.equal(canonicalLanguageConfiguration(lang, null), null);
    }
    assert.throws(() => canonicalLanguageConfiguration('typescript', { strict: true }));
    assert.throws(() => canonicalLanguageConfiguration('csharp', { note: 'unsupported' }));
  });
  for (const field of ['languageId', 'adapterId', 'verifierId']) {
    await t.test(`invalid ${field} does not reflect secret sentinel`, async () => {
      const sentinel = 'synthetic-private-sentinel-DO-NOT-REFLECT';
      const check = error => { assert.ok(!error.message.includes(sentinel)); return true; };
      await assert.rejects(runPolyglotBetaAnalysis({ ...harness,
        targets: [{ ...targets[0], [field]: sentinel }, targets[1]] }), check);
      const changed = structuredClone(valid);
      changed.targets[0][field] = sentinel;
      if (field === 'languageId') changed.participatingLanguages[0] = sentinel;
      await assert.rejects(verifyPolyglotBetaResult(repairAggregate(changed), harness), check);
    });
  }
  await t.test('source path, authority version and contract key failures are also redacted', async () => {
    const sentinel = 'synthetic-private-sentinel-DO-NOT-REFLECT';
    const check = error => { assert.ok(!error.message.includes(sentinel)); return true; };
    await assert.rejects(runPolyglotBetaAnalysis({ ...harness,
      targets: [{ ...targets[0], sourceFiles: [sentinel + '.invalid'] }, targets[1]] }), check);
    await assert.rejects(runPolyglotBetaAnalysis({ ...harness,
      targets: [{ ...targets[0], [sentinel]: true }, targets[1]] }), check);
    const unreadable = structuredClone(valid);
    unreadable.targets[0].sourceFiles = [sentinel + '.js'];
    await assert.rejects(verifyPolyglotBetaResult(repairAggregate(unreadable), harness), check);
    for (const field of ['adapterVersion', 'verifierVersion', 'sourceFiles']) {
      const changed = structuredClone(valid);
      changed.targets[0][field] = field === 'sourceFiles' ? [sentinel + '.invalid'] : sentinel;
      await assert.rejects(verifyPolyglotBetaResult(repairAggregate(changed), harness), check);
    }
  });
});

test('TRACE-030 audit correction: contiguous source windows and standard token shape', async t => {
  await t.test('source fragments reject at 64 characters with CRLF/LF normalization and surrounding output', () => {
    const source = 'export function sourceWindow() {\n' + '  return exactSourceValue + otherSourceValue;\n'.repeat(6) + '}';
    const fragment = source.slice(15, 95);
    for (const [output, input] of [[fragment, source], [fragment.replaceAll('\n', '\r\n'), source],
      [fragment, source.replaceAll('\n', '\r\n')]]) {
      assert.throws(() => assertNoSourceBody({ note: 'prefix ' + output + ' suffix' }, [Buffer.from(input)]),
        error => error.code === POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED && !error.message.includes(fragment));
    }
    assert.throws(() => assertNoSourceBody({ note: source.slice(0, 64) }, [source]));
    assert.doesNotThrow(() => assertNoSourceBody({ note: source.slice(0, 63) }, [source]));
    assert.doesNotThrow(() => assertNoSourceBody({ note: 'ordinary symbol metadata' }, [source]));
    assert.throws(() => assertNoSourceBody({ note: 'prefix ' + source + ' suffix' }, [source]));
    assert.throws(() => assertNoSourceBody({ [source.slice(0, 64)]: 'ordinary value' }, [source]));
  });
  await t.test('synthetic GitHub token value rejects without reflection; Bearer/private-key checks retained', () => {
    const token = 'ghp_' + 'A'.repeat(36);
    for (const value of [token, 'prefix ' + token + ' suffix', 'Bearer ' + 'B'.repeat(20),
      '-----BEGIN PRIVATE KEY-----']) {
      assert.throws(() => scanForSecrets({ note: value }),
        error => error.code === POLYGLOT_BETA_ERROR_CODES.SECRET_DETECTED && !error.message.includes(value));
    }
    assert.doesNotThrow(() => scanForSecrets({ note: 'ordinary metadata' }));
    assert.throws(() => scanForSecrets({ [token]: 'ordinary metadata' }));
  });
});


test('OWNER-004 HTTP signatures preserve host-path privacy boundary', async t => {
  const allowed = [
    'GET:/api/v1/customers',
    'endpoint:src/ts/client.ts:GET:/api/v1/customers',
    'POST:/api/v1/customers',
    'https://example.invalid/api/v1/customers',
    'http://example.invalid/api/v1/customers',
    'GET /api/v1/customers'
  ];
  for (const value of allowed) {
    await t.test('accept protocol value ' + value, () => {
      assert.doesNotThrow(() => assertNoHostPaths({ metadata: [value] }));
      assert.doesNotThrow(() => assertNoHostPaths({ [value]: true }));
    });
  }
  const forbidden = [
    String.raw`C:\Users\owner\workspace`, 'C:/Users/owner/workspace',
    String.raw`D:\workspace\source`, 'D:/workspace/source', 'Z:/',
    String.raw`\\server\share\workspace`,
    '/Users/owner/workspace', '/home/owner/workspace',
    'file:///C:/workspace/source', 'file:///home/owner/source'
  ];
  for (const [i, value] of forbidden.entries()) {
    await t.test('reject host path case ' + i + ' in values and keys', () => {
      const rejected = err => err instanceof PolyglotBetaError && err.code === POLYGLOT_BETA_ERROR_CODES.PATH_INVALID;
      assert.throws(() => assertNoHostPaths({ metadata: [value] }), rejected);
      assert.throws(() => assertNoHostPaths({ metadata: ['prefix (' + value + ') suffix'] }), rejected);
      assert.throws(() => assertNoHostPaths({ [value]: true }), rejected);
    });
  }
});
