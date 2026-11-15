import { assertNoHostPaths, exactKeys } from '../../packages/cross-language-contracts/src/manifest.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { runPolyglotBetaAnalysis } from '../../packages/polyglot-beta/src/index.js';
import {
  createLanguageAdapterRegistry,
  createLanguageVerifierRegistry,
  createLanguageAnalysisContext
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
  CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION,
  CROSS_LANGUAGE_CONTRACT_ERROR_CODES,
  CrossLanguageContractError,
  normalizeOpenApiPath,
  parseOpenApiContract,
  runCrossLanguageContractAnalysis,
  verifyCrossLanguageContractResult,
  runCrossLanguageContract,
  canonicalJson,
  sha256
} from '../../packages/cross-language-contracts/src/index.js';

const COMMIT = 'c'.repeat(40);

const kotlinHome = process.env.TRACE_KOTLIN_HOME;
const javaHome = process.env.TRACE_KOTLIN_JAVA_HOME;

const kotlinOptions = (kotlinHome?.trim() && javaHome?.trim()) ? { kotlinHome, javaHome } : null;

after(() => {
  disposeSharedWorker();
});

function createMockHarness(sources, contextOverrides = {}) {
  const adapters = [
    createJavaScriptAdapter(),
    createTypeScriptAdapter(),
    createCsharpAdapter()
  ];
  const verifiers = [
    createJavaScriptVerifier(),
    createTypeScriptVerifier(),
    createCsharpVerifier()
  ];

  if (kotlinOptions) {
    adapters.push(createKotlinAdapter(kotlinOptions));
    verifiers.push(createKotlinVerifier(kotlinOptions));
  }

  const adapterRegistry = createLanguageAdapterRegistry(adapters);
  const verifierRegistry = createLanguageVerifierRegistry(verifiers);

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

// C# ASP.NET Core Controller (Provider)
const CS_CONTROLLER_SOURCE = [
  'namespace BankingApp {',
  '    [Microsoft.AspNetCore.Mvc.ApiController]',
  '    [Microsoft.AspNetCore.Mvc.Route("api/v1/customers")]',
  '    public class CustomerController : Microsoft.AspNetCore.Mvc.ControllerBase {',
  '        [Microsoft.AspNetCore.Mvc.HttpGet]',
  '        public string GetCustomers() => "customers";',
  '        [Microsoft.AspNetCore.Mvc.HttpPost]',
  '        public string CreateCustomer() => "created";',
  '    }',
  '}'
].join('\n');

// TypeScript Client (Consumer)
const TS_CLIENT_SOURCE = [
  'export function fetchCustomers() {',
  '  return "fetched";',
  '}',
  'export function clientMain() {',
  '  return fetchCustomers();',
  '}'
].join('\n');

// Valid OpenAPI 3.0 Contract JSON
const OPENAPI_CONTRACT = {
  openapi: '3.0.0',
  info: {
    title: 'Banking Customer API',
    version: '1.0.0'
  },
  paths: {
    '/api/v1/customers': {
      get: {
        operationId: 'getCustomers',
        summary: 'Get all customers'
      },
      post: {
        operationId: 'createCustomer',
        summary: 'Create a customer'
      }
    }
  }
};

const OPENAPI_CONTRACT_JSON = JSON.stringify(OPENAPI_CONTRACT, null, 2);
const OPENAPI_CONTRACT_HASH = sha256(Buffer.from(OPENAPI_CONTRACT_JSON, 'utf8'));

// ============================================================================
// SECTION A: OPENAPI PARSER TESTS
// ============================================================================
test('TRACE-031 Section A: OpenAPI Parser & Normalization', async (t) => {
  await t.test('1. Parses valid OpenAPI 3.0 document with operations and metadata', () => {
    const parsed = parseOpenApiContract(OPENAPI_CONTRACT_JSON);
    assert.equal(parsed.openapiVersion, '3.0.0');
    assert.equal(parsed.title, 'Banking Customer API');
    assert.equal(parsed.contractVersion, '1.0.0');
    assert.equal(parsed.operations.length, 2);
    assert.equal(parsed.operations[0].signature, 'GET /api/v1/customers');
    assert.equal(parsed.operations[0].operationId, 'getCustomers');
    assert.equal(parsed.operations[1].signature, 'POST /api/v1/customers');
    assert.equal(parsed.operations[1].operationId, 'createCustomer');
  });

  await t.test('2. Parses Swagger 2.0 document', () => {
    const swagger = {
      swagger: '2.0',
      info: { title: 'Legacy API', version: '2.0' },
      paths: {
        '/api/v2/items': {
          get: { operationId: 'getItems' }
        }
      }
    };
    const parsed = parseOpenApiContract(JSON.stringify(swagger));
    assert.equal(parsed.openapiVersion, '2.0');
    assert.equal(parsed.operations.length, 1);
    assert.equal(parsed.operations[0].signature, 'GET /api/v2/items');
  });

  await t.test('3. Path normalization strips trailing slash and redundant slashes', () => {
    assert.equal(normalizeOpenApiPath('/api/v1/users/'), '/api/v1/users');
    assert.equal(normalizeOpenApiPath('api/v1/users'), '/api/v1/users');
    assert.equal(normalizeOpenApiPath('//api///v1//users/'), '/api/v1/users');
    assert.equal(normalizeOpenApiPath('/'), '/');
  });

  await t.test('4. Rejects malformed JSON syntax with ERR_CONTRACT_SYNTAX_INVALID', () => {
    assert.throws(
      () => parseOpenApiContract('{ not valid json'),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID
    );
  });

  await t.test('5. Rejects unsupported OpenAPI version with ERR_CONTRACT_VERSION_UNSUPPORTED', () => {
    const invalid = { openapi: '1.0.0', paths: {} };
    assert.throws(
      () => parseOpenApiContract(JSON.stringify(invalid)),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.VERSION_UNSUPPORTED
    );
  });

  await t.test('6. Rejects missing paths object with ERR_CONTRACT_SYNTAX_INVALID', () => {
    const noPaths = { openapi: '3.0.0', info: { title: 'No Paths', version: '1.0' } };
    assert.throws(
      () => parseOpenApiContract(JSON.stringify(noPaths)),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID
    );
  });

  await t.test('7. Rejects duplicate operationId within contract with ERR_CONTRACT_SYNTAX_INVALID', () => {
    const dupOpId = {
      openapi: '3.0.0',
      paths: {
        '/pathA': { get: { operationId: 'sameOp' } },
        '/pathB': { get: { operationId: 'sameOp' } }
      }
    };
    assert.throws(
      () => parseOpenApiContract(JSON.stringify(dupOpId)),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID
    );
  });
});

// ============================================================================
// SECTION B: CROSS-LANGUAGE CONTRACT ANALYSIS & VERIFICATION
// ============================================================================
test('TRACE-031 Section B: Cross-Language / OpenAPI Contract Integration', async (t) => {
  const sources = {
    'contracts/banking-api.json': OPENAPI_CONTRACT_JSON,
    'src/cs/CustomerController.cs': CS_CONTROLLER_SOURCE,
    'src/ts/client.ts': TS_CLIENT_SOURCE
  };

  const targets = [
    {
      languageId: 'csharp',
      adapterId: 'trace.csharp-adapter',
      verifierId: 'trace.csharp-semantic-verifier',
      sourceFiles: ['src/cs/CustomerController.cs']
    },
    {
      languageId: 'typescript',
      adapterId: 'trace.typescript-adapter',
      verifierId: 'trace.typescript-semantic-verifier',
      sourceFiles: ['src/ts/client.ts']
    }
  ];

  const contracts = [
    {
      contractId: 'banking-api',
      contractFile: 'contracts/banking-api.json',
      contractSha256: OPENAPI_CONTRACT_HASH
    }
  ];

  const { adapterRegistry, verifierRegistry, context } = createMockHarness(sources);

  await t.test('1. Successfully executes cross-language contract analysis', async () => {
    const result = await runCrossLanguageContractAnalysis({
      targets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(result.schemaVersion, CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION);
    assert.equal(result.contracts.length, 1);
    assert.equal(result.contracts[0].contractId, 'banking-api');
    assert.equal(result.contracts[0].operationCount, 2);
    assert.ok(result.aggregateSha256);

    // Verify underlying polyglot result exists and has 2 languages
    assert.deepEqual(result.polyglot.participatingLanguages, ['csharp', 'typescript']);
    assert.ok(result.polyglot.childResults.csharp);
    assert.ok(result.polyglot.childResults.typescript);

    // Deep verify the complete result
    const verified = await verifyCrossLanguageContractResult(result, {
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(verified.valid, true);
    assert.equal(verified.contractCount, 1);
  });

  await t.test('2. Two-pass contract harness confirms byte-identity and WRONG CONFIRMED = 0', async () => {
    const contractOutcome = await runCrossLanguageContract({
      targets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(contractOutcome.pass, true);
    assert.equal(contractOutcome.deterministic, true);
    assert.equal(contractOutcome.wrongConfirmed, 0);
    assert.equal(contractOutcome.contractCount, 1);
  });

  await t.test('3. Input order invariance: shuffling targets produces byte-identical aggregateSha256', async () => {
    const shuffledTargets = [...targets].reverse();

    const result1 = await runCrossLanguageContractAnalysis({
      targets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    const result2 = await runCrossLanguageContractAnalysis({
      targets: shuffledTargets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    assert.equal(result1.aggregateSha256, result2.aggregateSha256);
    assert.equal(canonicalJson(result1), canonicalJson(result2));
  });
});

// ============================================================================
// SECTION C: FAIL-CLOSED NEGATIVE TESTS (WRONG CONFIRMED = 0)
// ============================================================================
test('TRACE-031 Section C: Fail-Closed Negative Tests', async (t) => {
  const sources = {
    'contracts/banking-api.json': OPENAPI_CONTRACT_JSON,
    'src/cs/CustomerController.cs': CS_CONTROLLER_SOURCE,
    'src/ts/client.ts': TS_CLIENT_SOURCE
  };

  const targets = [
    {
      languageId: 'csharp',
      adapterId: 'trace.csharp-adapter',
      verifierId: 'trace.csharp-semantic-verifier',
      sourceFiles: ['src/cs/CustomerController.cs']
    },
    {
      languageId: 'typescript',
      adapterId: 'trace.typescript-adapter',
      verifierId: 'trace.typescript-semantic-verifier',
      sourceFiles: ['src/ts/client.ts']
    }
  ];

  const contracts = [
    {
      contractId: 'banking-api',
      contractFile: 'contracts/banking-api.json',
      contractSha256: OPENAPI_CONTRACT_HASH
    }
  ];

  const { adapterRegistry, verifierRegistry, context } = createMockHarness(sources);

  await t.test('1. Missing contract file fails closed with ERR_CONTRACT_FILE_MISSING', async () => {
    const badContracts = [
      {
        contractId: 'missing-api',
        contractFile: 'contracts/does-not-exist.json'
      }
    ];

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts: badContracts,
          adapterRegistry,
          verifierRegistry,
          context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.FILE_MISSING
    );
  });

  await t.test('2. Contract SHA-256 hash mismatch fails closed with ERR_CONTRACT_HASH_MISMATCH', async () => {
    const badContracts = [
      {
        contractId: 'tampered-api',
        contractFile: 'contracts/banking-api.json',
        contractSha256: 'f'.repeat(64)
      }
    ];

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts: badContracts,
          adapterRegistry,
          verifierRegistry,
          context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.HASH_MISMATCH
    );
  });

  await t.test('3. Contract file path traversal fails closed with ERR_CONTRACT_PATH_INVALID', async () => {
    const escapeContracts = [
      {
        contractId: 'escape-api',
        contractFile: '../outside.json'
      }
    ];

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts: escapeContracts,
          adapterRegistry,
          verifierRegistry,
          context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID
    );
  });

  await t.test('4. Absolute path in contract fails closed with ERR_CONTRACT_PATH_INVALID', async () => {
    const absContracts = [
      {
        contractId: 'abs-api',
        contractFile: 'C:/contracts/api.json'
      }
    ];

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts: absContracts,
          adapterRegistry,
          verifierRegistry,
          context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID
    );
  });

  await t.test('5. Duplicate contractId fails closed with ERR_CONTRACT_DUPLICATE_CONTRACT', async () => {
    const dupContracts = [
      { contractId: 'same-id', contractFile: 'contracts/banking-api.json' },
      { contractId: 'same-id', contractFile: 'contracts/banking-api.json' }
    ];

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts: dupContracts,
          adapterRegistry,
          verifierRegistry,
          context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.DUPLICATE_CONTRACT
    );
  });

  await t.test('6. Dirty Git context fails closed with ERR_CONTRACT_GIT_MISMATCH', async () => {
    const dirtyContext = {
      ...context,
      git: { commitHash: COMMIT, isClean: false }
    };

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts,
          adapterRegistry,
          verifierRegistry,
          context: dirtyContext
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.GIT_MISMATCH
    );
  });

  await t.test('7. Secret token inside contract file fails closed with ERR_CONTRACT_SECRET_DETECTED', async () => {
    const leakedContract = {
      openapi: '3.0.0',
      info: { title: 'Secret API', version: '1.0' },
      paths: {},
      security: [{ token: 'ghp_' + 'a'.repeat(36) }]
    };
    const leakedJson = JSON.stringify(leakedContract);
    const leakedSources = {
      ...sources,
      'contracts/leaked.json': leakedJson
    };
    const leakedHarness = createMockHarness(leakedSources);

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts: [{ contractId: 'leaked', contractFile: 'contracts/leaked.json' }],
          adapterRegistry,
          verifierRegistry,
          context: leakedHarness.context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SECRET_DETECTED
    );
  });

  await t.test('8. Outer aggregate tampering fails deep verification with ERR_CONTRACT_CHILD_TAMPERED', async () => {
    const result = await runCrossLanguageContractAnalysis({
      targets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    // Tamper with contract operation count
    const tampered = JSON.parse(JSON.stringify(result));
    tampered.contracts[0].operationCount = 999;
    // Recalculate outer hash to simulate attacker repair
    const { aggregateSha256, ...payload } = tampered;
    tampered.aggregateSha256 = sha256(canonicalJson(payload));

    await assert.rejects(
      () =>
        verifyCrossLanguageContractResult(tampered, {
          adapterRegistry,
          verifierRegistry,
          context
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED
    );
  });
});

// ============================================================================
// SECTION D: AMBIGUITY & CROSS-LANGUAGE BOUNDARY ATTACKS
// ============================================================================
test('TRACE-031 Section D: Ambiguity Rejection & Cross-Language Boundary Attacks', async (t) => {
  // Two distinct controllers in C# across different files that both declare GET /api/v1/customers (Ambiguous Provider)
  const CS_CONTROLLER_A_SOURCE = [
    'namespace BankingApp {',
    '    [Microsoft.AspNetCore.Mvc.ApiController]',
    '    [Microsoft.AspNetCore.Mvc.Route("api/v1/customers")]',
    '    public class CustomerControllerA : Microsoft.AspNetCore.Mvc.ControllerBase {',
    '        [Microsoft.AspNetCore.Mvc.HttpGet]',
    '        public string GetCustomersA() => "customersA";',
    '    }',
    '}'
  ].join('\n');

  const CS_CONTROLLER_B_SOURCE = [
    'namespace BankingApp {',
    '    [Microsoft.AspNetCore.Mvc.ApiController]',
    '    [Microsoft.AspNetCore.Mvc.Route("api/v1/customers")]',
    '    public class CustomerControllerB : Microsoft.AspNetCore.Mvc.ControllerBase {',
    '        [Microsoft.AspNetCore.Mvc.HttpGet]',
    '        public string GetCustomersB() => "customersB";',
    '    }',
    '}'
  ].join('\n');

  // Consumer calling an endpoint that is NOT in the OpenAPI contract
  const CS_UNDECLARED_CONTROLLER = [
    'namespace BankingApp {',
    '    [Microsoft.AspNetCore.Mvc.ApiController]',
    '    [Microsoft.AspNetCore.Mvc.Route("api/v1/internal-secret")]',
    '    public class InternalController : Microsoft.AspNetCore.Mvc.ControllerBase {',
    '        [Microsoft.AspNetCore.Mvc.HttpGet]',
    '        public string Secret() => "secret";',
    '    }',
    '}'
  ].join('\n');

  await t.test('1. Fabricated supplied consumer is rejected before ambiguity stitching', async () => {
    // An ordinary TypeScript callable with no HTTP consumption proof
    const TS_CONSUMER_SOURCE = [
      'export function callCustomerApi() { return "client"; }'
    ].join('\n');

    const sources = {
      'contracts/banking-api.json': OPENAPI_CONTRACT_JSON,
      'src/cs/ControllerA.cs': CS_CONTROLLER_A_SOURCE,
      'src/cs/ControllerB.cs': CS_CONTROLLER_B_SOURCE,
      'src/ts/consumer.ts': TS_CONSUMER_SOURCE
    };

    const targets = [
      {
        languageId: 'csharp',
        adapterId: 'trace.csharp-adapter',
        verifierId: 'trace.csharp-semantic-verifier',
        sourceFiles: ['src/cs/ControllerA.cs', 'src/cs/ControllerB.cs']
      },
      {
        languageId: 'typescript',
        adapterId: 'trace.typescript-adapter',
        verifierId: 'trace.typescript-semantic-verifier',
        sourceFiles: ['src/ts/consumer.ts']
      }
    ];

    const contracts = [
      {
        contractId: 'banking-api',
        contractFile: 'contracts/banking-api.json',
        contractSha256: OPENAPI_CONTRACT_HASH
      }
    ];

    // Establish a valid production envelope before testing fabricated supplied evidence
    const { adapterRegistry, verifierRegistry, context } = createMockHarness(sources);

    // Run polyglot analysis first
    const poly = await runPolyglotBetaAnalysis({
      targets,
      adapterRegistry,
      verifierRegistry,
      context
    });

    // Valid evidence still proves ambiguity without an invented consumer.
    await assert.rejects(() => runCrossLanguageContractAnalysis({
      targets, contracts, adapterRegistry, verifierRegistry, context, polyglotResult: poly
    }), err => err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.AMBIGUOUS_PROVIDER);

    // Add a fabricated consumer endpoint to TS child result
    const mutatedPoly = JSON.parse(JSON.stringify(poly));
    const tsChild = mutatedPoly.childResults.typescript;
    const consumerCandKey = 'endpoint:src/ts/consumer.ts:GET:/api/v1/customers';
    tsChild.candidates.push({
      candidateKey: consumerCandKey,
      candidateType: 'NODE',
      languageId: 'typescript',
      nodeKind: 'endpoint',
      verificationState: 'CONFIRMED',
      verificationReceipt: { verifierId: 'trace.typescript-semantic-verifier' },
      sourceAnchor: { file: 'src/ts/consumer.ts', line: 1, column: 1 },
      metadata: { role: 'consumer', httpMethod: 'GET', route: '/api/v1/customers' }
    });
    tsChild.ir.nodes.push({
      id: consumerCandKey,
      kind: 'endpoint',
      languageId: 'typescript',
      name: 'GET /api/v1/customers',
      canonicalSymbol: 'clientCall',
      verificationState: 'CONFIRMED',
      metadata: { candidateKey: consumerCandKey, role: 'consumer', httpMethod: 'GET', route: '/api/v1/customers' }
    });

    await assert.rejects(
      () =>
        runCrossLanguageContractAnalysis({
          targets,
          contracts,
          adapterRegistry,
          verifierRegistry,
          context,
          polyglotResult: mutatedPoly
        }),
      (err) => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_REJECTED
    );
  });

  await t.test('2. Undeclared endpoint in language does not form confirmed contract edge', async () => {
    const sources = {
      'contracts/banking-api.json': OPENAPI_CONTRACT_JSON,
      'src/cs/InternalController.cs': CS_UNDECLARED_CONTROLLER,
      'src/ts/client.ts': TS_CLIENT_SOURCE
    };

    const targets = [
      {
        languageId: 'csharp',
        adapterId: 'trace.csharp-adapter',
        verifierId: 'trace.csharp-semantic-verifier',
        sourceFiles: ['src/cs/InternalController.cs']
      },
      {
        languageId: 'typescript',
        adapterId: 'trace.typescript-adapter',
        verifierId: 'trace.typescript-semantic-verifier',
        sourceFiles: ['src/ts/client.ts']
      }
    ];

    const contracts = [
      {
        contractId: 'banking-api',
        contractFile: 'contracts/banking-api.json',
        contractSha256: OPENAPI_CONTRACT_HASH
      }
    ];

    const { adapterRegistry, verifierRegistry, context } = createMockHarness(sources);

    const result = await runCrossLanguageContractAnalysis({
      targets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    // Zero contract nodes and zero cross-language edges created because /api/v1/internal-secret is NOT in contract
    assert.equal(result.crossLanguageEvidence.contractNodes.length, 0);
    assert.equal(result.crossLanguageEvidence.crossLanguageEdges.length, 0);
    assert.equal(result.crossLanguageEvidence.bindings.length, 0);
  });

  await t.test('3. Confirmed cross-language call edge created only when contract explicitly proves binding', async () => {
    const sources = {
      'contracts/banking-api.json': OPENAPI_CONTRACT_JSON,
      'src/cs/CustomerController.cs': CS_CONTROLLER_SOURCE,
      'src/ts/client.ts': TS_CLIENT_SOURCE
    };

    const targets = [
      {
        languageId: 'csharp',
        adapterId: 'trace.csharp-adapter',
        verifierId: 'trace.csharp-semantic-verifier',
        sourceFiles: ['src/cs/CustomerController.cs']
      },
      {
        languageId: 'typescript',
        adapterId: 'trace.typescript-adapter',
        verifierId: 'trace.typescript-semantic-verifier',
        sourceFiles: ['src/ts/client.ts']
      }
    ];

    const contracts = [
      {
        contractId: 'banking-api',
        contractFile: 'contracts/banking-api.json',
        contractSha256: OPENAPI_CONTRACT_HASH
      }
    ];

    const { adapterRegistry, verifierRegistry, context } = createConsumerFixtureHarness(sources, true);

    const result = await runCrossLanguageContractAnalysis({
      targets,
      contracts,
      adapterRegistry,
      verifierRegistry,
      context
    });

    // Exactly 1 contract node created for GET /api/v1/customers
    assert.equal(result.crossLanguageEvidence.contractNodes.length, 1);
    const cn = result.crossLanguageEvidence.contractNodes[0];
    assert.equal(cn.name, 'GET /api/v1/customers');
    assert.equal(cn.verificationState, 'CONFIRMED');

    // 3 cross-language edges: implements, calls contract, and direct cross-calls
    assert.equal(result.crossLanguageEvidence.crossLanguageEdges.length, 3);
    const directCrossCall = result.crossLanguageEvidence.crossLanguageEdges.find(
      (e) => e.evidence?.evidenceType === 'openapi_cross_language_call'
    );
    assert.ok(directCrossCall);
    assert.equal(directCrossCall.verificationState, 'CONFIRMED');
    assert.equal(directCrossCall.evidence.consumerLanguage, 'typescript');
    assert.equal(directCrossCall.evidence.providerLanguage, 'csharp');
    assert.equal(directCrossCall.evidence.contractId, 'banking-api');
    assert.equal(directCrossCall.evidence.operationId, 'getCustomers');

    // Verify deep result
    const verified = await verifyCrossLanguageContractResult(result, {
      adapterRegistry,
      verifierRegistry,
      context
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.confirmedBindingCount, 1);
  });
});

// Test-only authorities exercise the existing verified calls-to-endpoint model.
// Production JS/TS has no HTTP consumer support; these fixtures are not coverage evidence.
function createConsumerFixtureHarness(sources, includeCall, consumerRoute = '/api/v1/customers') {
  const baseHarness = createMockHarness(sources);
  const realTsAdapter = createTypeScriptAdapter();
  const realTsVerifier = createTypeScriptVerifier();

  const clientSha = sha256(Buffer.from(TS_CLIENT_SOURCE, 'utf8'));
  const consumerCandKey = 'endpoint:src/ts/client.ts:GET:' + consumerRoute;
  const consumerAnchor = {
    file: 'src/ts/client.ts',
    line: 1,
    column: 1,
    sourceSha256: clientSha,
    commitHash: COMMIT
  };

  const mockTsAdapter = {
    descriptor: realTsAdapter.descriptor,
    async analyze(ctx) {
      const res = await realTsAdapter.analyze(ctx);
      const candidates = [...res.candidates];
      candidates.push({
        candidateKey: consumerCandKey,
        candidateType: 'NODE',
        languageId: 'typescript',
        nodeKind: 'endpoint',
        name: 'GET ' + consumerRoute,
        canonicalSymbol: 'fetchCustomers [GET ' + consumerRoute + ']',
        sourceAnchor: consumerAnchor,
        verificationState: 'CONFIRMED',
        evidence: [
          {
            type: 'SOURCE_FILE_SHA256',
            verificationState: 'CONFIRMED',
            sourceAnchor: consumerAnchor
          }
        ],
        metadata: { role: 'consumer', httpMethod: 'GET', route: consumerRoute }
      });
      if (includeCall) {
        const caller = candidates.find(c => c.nodeKind === 'callable' && c.name === 'fetchCustomers');
        assert.ok(caller);
        candidates.push({
          candidateKey: 'calls:fixture:customer-api', candidateType: 'RELATION',
          languageId: 'typescript', relationKind: 'calls',
          from: caller.candidateKey, to: consumerCandKey,
          verificationState: 'CONFIRMED',
          evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor: consumerAnchor, proof: 'EXACT_HTTP_CALL_FIXTURE' }]
        });
      }
      return { candidates };
    }
  };

  const mockTsVerifier = {
    descriptor: realTsVerifier.descriptor,
    async verifyClaim(request, ctx) {
      if ([consumerCandKey, 'calls:fixture:customer-api'].includes(request.claim?.candidateKey)) {
        return {
          verified: true,
          evidence: {
            verifier: realTsVerifier.descriptor.verifierId,
            nodeKind: 'endpoint',
            established: consumerCandKey
          }
        };
      }
      return realTsVerifier.verifyClaim(request, ctx);
    }
  };

  const adapterRegistry = createLanguageAdapterRegistry([
    createJavaScriptAdapter(),
    mockTsAdapter,
    createCsharpAdapter()
  ]);
  const verifierRegistry = createLanguageVerifierRegistry([
    createJavaScriptVerifier(),
    mockTsVerifier,
    createCsharpVerifier()
  ]);

  const context = baseHarness.context;
  return { adapterRegistry, verifierRegistry, context };
}

function ownerFixture(includeCall) {
  const sources = {
    'contracts/banking-api.json': OPENAPI_CONTRACT_JSON,
    'src/cs/CustomerController.cs': CS_CONTROLLER_SOURCE,
    'src/ts/client.ts': TS_CLIENT_SOURCE
  };
  const harness = includeCall === undefined ? createMockHarness(sources) :
    createConsumerFixtureHarness(sources, includeCall);
  return { ...harness,
    targets: [
      { languageId: 'csharp', adapterId: 'trace.csharp-adapter', verifierId: 'trace.csharp-semantic-verifier', sourceFiles: ['src/cs/CustomerController.cs'] },
      { languageId: 'typescript', adapterId: 'trace.typescript-adapter', verifierId: 'trace.typescript-semantic-verifier', sourceFiles: ['src/ts/client.ts'] }
    ],
    contracts: [{ contractId: 'banking-api', contractFile: 'contracts/banking-api.json', contractSha256: OPENAPI_CONTRACT_HASH }]
  };
}
function repairHash(value, field) {
  const { [field]: ignored, ...payload } = value;
  value[field] = sha256(canonicalJson(payload));
}
function repairPolyglot(poly) {
  for (const target of poly.targets) {
    const child = poly.childResults[target.languageId];
    repairHash(child.ir, 'irSha256');
    repairHash(child, 'resultSha256');
    target.irSha256 = child.ir.irSha256;
    target.resultSha256 = child.resultSha256;
    target.counts = {
      candidateCount: child.candidates.length, confirmedCandidateCount: child.candidates.filter(c => c.verificationState === 'CONFIRMED').length,
      nodeCount: child.ir.nodes.length, confirmedNodeCount: child.ir.nodes.filter(n => n.verificationState === 'CONFIRMED').length,
      edgeCount: child.ir.edges.length, confirmedEdgeCount: child.ir.edges.filter(e => e.verificationState === 'CONFIRMED').length
    };
  }
  repairHash(poly, 'aggregateSha256');
}

test('OWNER-001 supplied Polyglot trust requires actual deep verification', async t => {
  const options = ownerFixture();
  const poly = await runPolyglotBetaAnalysis(options);
  await t.test('valid supplied production envelope accepted', async () => {
    const result = await runCrossLanguageContractAnalysis({ ...options, polyglotResult: poly });
    assert.equal((await verifyCrossLanguageContractResult(result, options)).valid, true);
  });
  await t.test('structurally invalid supplied value rejected', async () => {
    await assert.rejects(() => runCrossLanguageContractAnalysis({ ...options, polyglotResult: false }),
      err => err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_REJECTED);
  });
  for (const surface of ['candidate', 'IR']) {
    for (const repaired of [false, true]) {
      await t.test(surface + ' tamper rejected before stitching; repaired=' + repaired, async () => {
        const changed = structuredClone(poly);
        const child = changed.childResults.typescript;
        if (surface === 'candidate') child.candidates.find(c => c.nodeKind === 'callable').name = 'forgedCustomer';
        else child.ir.nodes.find(n => n.kind === 'callable').name = 'forgedCustomer';
        if (repaired) repairPolyglot(changed);
        await assert.rejects(() => runCrossLanguageContractAnalysis({ ...options, polyglotResult: changed }),
          err => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_REJECTED);
      });
    }
  }
});

test('OWNER-002 confirmed endpoint without consumption proof emits zero edges', async () => {
  const options = ownerFixture(false);
  const poly = await runPolyglotBetaAnalysis(options);
  const child = poly.childResults.typescript;
  const endpoint = child.ir.nodes.find(n => n.kind === 'endpoint');
  assert.ok(endpoint);
  assert.equal(endpoint.verificationState, 'CONFIRMED');
  assert.equal(endpoint.name, 'GET /api/v1/customers');
  assert.equal(child.ir.edges.filter(e => e.from === endpoint.id || e.to === endpoint.id).length, 0);
  const result = await runCrossLanguageContractAnalysis({ ...options, polyglotResult: poly });
  assert.deepEqual(result.crossLanguageEvidence, { contractNodes: [], crossLanguageEdges: [], bindings: [],
    counts: { contractCount: 1, contractNodeCount: 0, crossLanguageEdgeCount: 0, confirmedBindingCount: 0 } });
  assert.equal((await verifyCrossLanguageContractResult(result, options)).valid, true);
});

test('OWNER-003 derived evidence is reconstructed despite attacker-repaired outer hash', async t => {
  const options = ownerFixture(true);
  const valid = await runCrossLanguageContractAnalysis(options);
  assert.equal(valid.crossLanguageEvidence.crossLanguageEdges.length, 3);
  await t.test('untouched nonempty evidence passes', async () => {
    assert.equal((await verifyCrossLanguageContractResult(valid, options)).valid, true);
  });
  const mutations = {
    'modify direct call': e => { e.crossLanguageEdges.find(x => x.evidence.evidenceType === 'openapi_cross_language_call').to = e.contractNodes[0].id; },
    'add direct call': e => { const x = structuredClone(e.crossLanguageEdges.find(x => x.evidence.evidenceType === 'openapi_cross_language_call')); x.id += ':forged'; e.crossLanguageEdges.push(x); },
    'remove direct call': e => { e.crossLanguageEdges = e.crossLanguageEdges.filter(x => x.evidence.evidenceType !== 'openapi_cross_language_call'); },
    'forge binding': e => { e.bindings[0].operationSignature = 'POST /api/v1/customers'; },
    'forge contract node': e => { e.contractNodes[0].sourceAnchor.line = 999; },
    'forge implementation': e => { e.crossLanguageEdges.find(x => x.kind === 'implements').evidence.providerLanguage = 'typescript'; },
    'forge consumption': e => { e.crossLanguageEdges.find(x => x.evidence.evidenceType === 'openapi_contract_consumption').evidence.httpMethod = 'POST'; },
    'forge node metadata': e => { e.contractNodes[0].metadata.operationId = 'forgedOperation'; },
    'forge evidence field': e => { e.crossLanguageEdges[0].evidence.operationId = 'forgedOperation'; },
    'reorder edges': e => { e.crossLanguageEdges.reverse(); },
    'remove all evidence': e => { e.contractNodes = []; e.crossLanguageEdges = []; e.bindings = []; },
    'forge counts': e => { e.counts.contractCount = 99; }
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name + ' rejected with repaired hash/counts', async () => {
      const changed = structuredClone(valid);
      mutate(changed.crossLanguageEvidence);
      const e = changed.crossLanguageEvidence;
      e.counts.contractNodeCount = e.contractNodes.length;
      e.counts.crossLanguageEdgeCount = e.crossLanguageEdges.length;
      e.counts.confirmedBindingCount = e.bindings.length;
      repairHash(changed, 'aggregateSha256');
      await assert.rejects(() => verifyCrossLanguageContractResult(changed, options),
        err => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED);
    });
  }
});


function qaContract(overrides = {}) {
  return { openapi: '3.0.3', paths: { '/qa/items': { get: { operationId: 'getItems' } } }, ...overrides };
}
function qaOptions(rawContract = JSON.stringify(qaContract()), consumerRoute = '/qa/items') {
  const sources = {
    'contracts/banking-api.json': rawContract,
    'src/cs/CustomerController.cs': CS_CONTROLLER_SOURCE.replaceAll('api/v1/customers', 'qa/items'),
    'src/ts/client.ts': TS_CLIENT_SOURCE
  };
  return { ...ownerFixture(), ...createConsumerFixtureHarness(sources, true, consumerRoute),
    contracts: [{ contractId: 'qa-api', contractFile: 'contracts/banking-api.json', contractSha256: sha256(rawContract) }] };
}
const syntaxRejected = err => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID;
const versionRejected = err => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.VERSION_UNSUPPORTED;
const pathRejected = err => err instanceof CrossLanguageContractError && err.code === CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID;

test('B1-001 source endpoint identity is literal, independent of contract syntax normalization', async t => {
  for (const route of ['/qa//items', '/qa/items/', '/qa/items//', 'qa/items']) {
    await t.test('unproven source spelling ' + route + ' produces zero evidence', async () => {
      const options = qaOptions(undefined, route);
      const poly = await runPolyglotBetaAnalysis(options);
      const endpoint = poly.childResults.typescript.ir.nodes.find(n => n.kind === 'endpoint');
      assert.equal(endpoint.name, 'GET ' + route);
      const candidate = poly.childResults.typescript.candidates.find(c => c.candidateKey === endpoint.metadata.candidateKey);
      assert.equal(candidate.metadata.route, route);
      assert.equal(candidate.verificationState, 'CONFIRMED');
      assert.ok(candidate.verificationReceipt);
      assert.equal(endpoint.verificationState, 'CONFIRMED');
      assert.ok(poly.childResults.typescript.ir.edges.some(e => e.kind === 'calls' && e.to === endpoint.id && e.verificationState === 'CONFIRMED'));
      const result = await runCrossLanguageContractAnalysis({ ...options, polyglotResult: poly });
      assert.deepEqual(result.crossLanguageEvidence, { contractNodes: [], crossLanguageEdges: [], bindings: [],
        counts: { contractCount: 1, contractNodeCount: 0, crossLanguageEdgeCount: 0, confirmedBindingCount: 0 } });
      assert.equal((await verifyCrossLanguageContractResult(result, options)).valid, true);
    });
  }
  await t.test('exact literal GET /qa/items retains confirmed binding', async () => {
    const options = qaOptions();
    const result = await runCrossLanguageContractAnalysis(options);
    assert.equal(result.crossLanguageEvidence.crossLanguageEdges.length, 3);
    assert.equal(result.crossLanguageEvidence.bindings.length, 1);
    assert.equal((await verifyCrossLanguageContractResult(result, options)).valid, true);
  });
});

test('B1-002 duplicate-aware JSON respects strings, escapes and nesting', async t => {
  const duplicates = [
    '{"openapi":"3.0.3","paths":{"/qa/items":{"get":{"operationId":"first"},"get":{"operationId":"second"}}}}',
    '{"openapi":"3.0.3","paths":{"/qa/items":{"get":{}},"/qa/items":{"post":{}}}}',
    '{"openapi":"3.0.3","info":{"title":"first","title":"second"},"paths":{"/qa/items":{"get":{}}}}',
    String.raw`{"openapi":"3.0.3","paths":{"/qa/items":{"get":{},"g\u0065t":{}}}}`,
    String.raw`{"openapi":"3.0.3","paths":{"/qa/items":{"get":{}},"\u002fqa/items":{"post":{}}}}`,
    String.raw`{"openapi":"3.0.3","paths":{"/qa/items":{"get":{"parameters":[{"name":"a","na\u006de":"b"}]}}}}`,
    '{"openapi":"3.0.3","paths":{"/qa/items":{"get":{"__proto__":1,"__proto__":2}}}}'
  ];
  for (const [i, raw] of duplicates.entries()) {
    await t.test('duplicate object key case ' + i + ' rejected', () => assert.throws(() => parseOpenApiContract(raw), syntaxRejected));
  }
  await t.test('unique JSON with delimiter-like strings, escaped quotes and nested arrays accepted', () => {
    const doc = qaContract({ info: { title: ' braces { } : comma, quote " slash \\ ', version: '1' },
      'x-fixture': [1, -2.5e2, true, false, null, {}, [], { a: [{ a: 'a', b: '\u0061' }], b: 'b' }] });
    assert.equal(parseOpenApiContract(JSON.stringify(doc)).operations[0].signature, 'GET /qa/items');
  });
  await t.test('escaped distinct keys stay distinct; equal names in separate objects accepted', () => {
    const raw = String.raw`{"openapi":"3.0.3","info":{"a\"b":"{}:","a\\b":"[]:"},"paths":{"/qa/items":{"get":{"operationId":"a"}},"/qa/other":{"get":{"operationId":"b"}}}}`;
    assert.equal(parseOpenApiContract(raw).operations.length, 2);
  });
  for (const [i, raw] of ['{"a":1,}', '{"a":01}', '{"a":truefalse}', '{"a":[1,]}', '{"a":"bad\\q"}', '{"a":"unterminated}', '{"a":1} garbage', '{"a":1 "b":2}', '[}', '{"a":1e}'].entries()) {
    await t.test('malformed grammar case ' + i + ' rejected safely', () => assert.throws(() => parseOpenApiContract(raw), syntaxRejected));
  }
  await t.test('duplicate contract cannot enter producer or independent verifier', async () => {
    const raw = duplicates[0];
    const options = qaOptions(raw);
    await assert.rejects(() => runCrossLanguageContractAnalysis(options), syntaxRejected);
    const validOptions = qaOptions();
    const forged = structuredClone(await runCrossLanguageContractAnalysis(validOptions));
    forged.contracts[0].contractSha256 = sha256(raw);
    repairHash(forged, 'aggregateSha256');
    await assert.rejects(() => verifyCrossLanguageContractResult(forged, options), syntaxRejected);
  });
});

test('B1-003 exactly one full-string supported version authority', async t => {
  for (const version of ['2.0', '3.0.0', '3.0.1', '3.0.2', '3.0.3', '3.1.0']) {
    await t.test('supported version ' + version + ' accepted', () => {
      const doc = qaContract();
      delete doc.openapi;
      doc[version === '2.0' ? 'swagger' : 'openapi'] = version;
      assert.equal(parseOpenApiContract(JSON.stringify(doc)).openapiVersion, version);
    });
    await t.test('suffix on version ' + version + ' rejected', () => {
      const doc = qaContract();
      delete doc.openapi;
      doc[version === '2.0' ? 'swagger' : 'openapi'] = version + '.bad';
      assert.throws(() => parseOpenApiContract(JSON.stringify(doc)), versionRejected);
    });
  }
  for (const [i, declaration] of [{ openapi: '3.0.3', swagger: '2.0' }, { openapi: null, swagger: '2.0' },
      { openapi: '3.0.3', swagger: null }, { openapi: '2.0' }, { swagger: '3.0.3' },
      { openapi: '3.0.3 ' }, { openapi: 3 }, {}, { openapi: '3.1.1' }].entries()) {
    await t.test('invalid/conflicting authority case ' + i + ' rejected', () => {
      const doc = qaContract();
      delete doc.openapi;
      Object.assign(doc, declaration);
      assert.throws(() => parseOpenApiContract(JSON.stringify(doc)), versionRejected);
    });
  }
});

const privacySentinels = ['C:/Users/qa/private', 'Bearer ' + 'Q'.repeat(24), '-----BEGIN ' + 'PRIVATE KEY-----'];
function privacySafeRejection(sentinel) {
  return err => {
    assert.ok(err instanceof CrossLanguageContractError);
    assert.equal(err.message.includes(sentinel), false);
    return true;
  };
}
test('B1-004 schema and validation errors never reflect caller-controlled input', async t => {
  const options = qaOptions();
  const valid = await runCrossLanguageContractAnalysis(options);
  for (const [i, sentinel] of privacySentinels.entries()) {
    await t.test('sentinel ' + i + ' in direct unknown/nested keys and malformed specs stays private', async () => {
      assert.throws(() => exactKeys({ [sentinel]: true }, new Set()), privacySafeRejection(sentinel));
      const spec = { ...options.contracts[0], [sentinel]: true };
      await assert.rejects(() => runCrossLanguageContractAnalysis({ ...options, contracts: [spec] }), privacySafeRejection(sentinel));
      for (const surface of ['contracts', 'crossLanguageEvidence', 'counts', 'git']) {
        const changed = structuredClone(valid);
        const target = surface === 'contracts' ? changed.contracts[0] : surface === 'counts' ? changed.crossLanguageEvidence.counts : changed[surface];
        target[sentinel] = true;
        repairHash(changed, 'aggregateSha256');
        await assert.rejects(() => verifyCrossLanguageContractResult(changed, options), privacySafeRejection(sentinel));
      }
      await assert.rejects(() => runCrossLanguageContractAnalysis({ ...options, contracts: [{ ...options.contracts[0], contractType: sentinel }] }), privacySafeRejection(sentinel));
      await assert.rejects(() => runCrossLanguageContractAnalysis({ ...options, contracts: [{ contractId: sentinel, contractFile: 'contracts/banking-api.json' }, { contractId: sentinel, contractFile: 'contracts/banking-api.json' }] }), privacySafeRejection(sentinel));
      assert.throws(() => parseOpenApiContract('{' + JSON.stringify(sentinel)), privacySafeRejection(sentinel));
      assert.throws(() => parseOpenApiContract({ toString() { throw new Error(sentinel); } }), privacySafeRejection(sentinel));
      assert.throws(() => parseOpenApiContract(JSON.stringify(qaContract({ openapi: sentinel }))), privacySafeRejection(sentinel));
      assert.throws(() => parseOpenApiContract(JSON.stringify({ openapi: '3.0.3', paths: { '/qa/items': { get: { operationId: sentinel } }, '/qa/other': { get: { operationId: sentinel } } } })), privacySafeRejection(sentinel));
    });
  }
});

test('B1-005 file URI filesystem locations are forbidden in values and keys', async t => {
  const uris = ['file:///var/qa/private', 'file:///home/qa/private', 'file:///Users/qa/private', 'file:///C:/qa/private',
    'file://qa-host/share/private', 'FILE://qa-host/share/private', 'file:/var/qa/private', 'file:relative/private',
    'file://localhost/var/qa/private', 'file:////qa-host/share/private'];
  for (const [i, uri] of uris.entries()) {
    await t.test('filesystem URI case ' + i + ' rejected directly and when embedded', () => {
      assert.throws(() => assertNoHostPaths({ metadata: [uri] }), pathRejected);
      assert.throws(() => assertNoHostPaths({ metadata: ['prefix (' + uri + ') suffix'] }), pathRejected);
      assert.throws(() => assertNoHostPaths({ [uri]: true }), pathRejected);
    });
  }
  await t.test('existing host paths remain forbidden; HTTP/HTTPS signatures stay accepted', () => {
    for (const value of [String.raw`C:\Users\qa\private`, 'C:/Users/qa/private', String.raw`D:\qa\private`, 'D:/qa/private', String.raw`\\qa-host\share\private`, '/Users/qa/private', '/home/qa/private']) {
      assert.throws(() => assertNoHostPaths(value), pathRejected);
      assert.throws(() => assertNoHostPaths({ [value]: true }), pathRejected);
    }
    for (const value of ['GET:/qa/items', 'endpoint:src/ts/client.ts:GET:/qa/items', 'https://qa.invalid/qa/items', 'http://qa.invalid/qa/items']) {
      assert.doesNotThrow(() => assertNoHostPaths({ metadata: [value], [value]: true }));
    }
  });
  for (const uri of [uris[0], uris[4]]) {
    await t.test('file URI title rejected by producer and deep verifier', async () => {
      const raw = JSON.stringify(qaContract({ info: { title: uri, version: '1' } }));
      const options = qaOptions(raw);
      await assert.rejects(() => runCrossLanguageContractAnalysis(options), pathRejected);
      const forged = structuredClone(await runCrossLanguageContractAnalysis(qaOptions()));
      forged.contracts[0].contractSha256 = sha256(raw);
      forged.contracts[0].title = uri;
      for (const n of forged.crossLanguageEvidence.contractNodes) n.sourceAnchor.sourceSha256 = sha256(raw);
      for (const edge of forged.crossLanguageEvidence.crossLanguageEdges) edge.evidence.contractSha256 = sha256(raw);
      repairHash(forged, 'aggregateSha256');
      await assert.rejects(() => verifyCrossLanguageContractResult(forged, options), pathRejected);
    });
  }
});

const b2ProtocolValues = [
  'http://qa.invalid/qa/file:read', 'https://qa.invalid/qa/file:read',
  'GET:/qa/file:read', 'GET /qa/file:read',
  'endpoint:src/ts/client.ts:GET:/qa/file:read', '/qa/file:read',
  '/api/file:read', 'prefix/http/path/file:read'
];
function b2ProtocolOptions() {
  const route = '/qa/file:read';
  const raw = JSON.stringify({ openapi: '3.0.3',
    info: { title: b2ProtocolValues[0], version: '1' },
    paths: { [route]: { get: { operationId: 'readFileLabel' } } },
    'x-protocols': Object.fromEntries(b2ProtocolValues.map(value => [value, value])) });
  const sources = {
    'contracts/banking-api.json': raw,
    'src/cs/CustomerController.cs': CS_CONTROLLER_SOURCE.replaceAll('api/v1/customers', 'qa/file:read'),
    'src/ts/client.ts': TS_CLIENT_SOURCE
  };
  return { ...ownerFixture(), ...createConsumerFixtureHarness(sources, true, route),
    contracts: [{ contractId: 'qa-api', contractFile: 'contracts/banking-api.json', contractSha256: sha256(raw) }] };
}
test('B2-001 positive protocol controls preserve file: path content', async t => {
  for (const value of b2ProtocolValues) {
    await t.test('protocol value and key accepted: ' + value, () => {
      const document = { metadata: [value], [value]: value };
      assert.doesNotThrow(() => assertNoHostPaths(document));
      assert.doesNotThrow(() => assertNoHostPaths(JSON.stringify(document)));
    });
  }
  await t.test('OpenAPI file: path parses and produces exact confirmed evidence', async () => {
    const options = b2ProtocolOptions();
    const raw = await options.context.readSource('contracts/banking-api.json');
    assert.equal(parseOpenApiContract(raw).operations[0].signature, 'GET /qa/file:read');
    assert.doesNotThrow(() => assertNoHostPaths(raw.toString('utf8')));
    const result = await runCrossLanguageContractAnalysis(options);
    assert.equal(result.crossLanguageEvidence.contractNodes[0].name, 'GET /qa/file:read');
    assert.equal(result.crossLanguageEvidence.crossLanguageEdges.length, 3);
    assert.equal(result.crossLanguageEvidence.bindings.length, 1);
    assert.doesNotThrow(() => assertNoHostPaths(result));
  });
  await t.test('untouched produced file: path result passes independent deep verifier', async () => {
    const options = b2ProtocolOptions();
    const result = await runCrossLanguageContractAnalysis(options);
    assert.equal((await verifyCrossLanguageContractResult(result, options)).valid, true);
    assert.equal(result.crossLanguageEvidence.crossLanguageEdges.length, 3);
    assert.equal(result.crossLanguageEvidence.bindings.length, 1);
  });
});

test('B2-001 filesystem URI negatives retain token and embedded privacy rejection', async t => {
  const values = [
    'file:///var/qa/private', 'file:///home/qa/private', 'file:///Users/qa/private',
    'file:///C:/qa/private', 'file://qa-host/share/private', 'FILE://qa-host/share/private',
    'file:/var/qa/private', 'file:relative/private', 'file://localhost/var/qa/private',
    'file:////qa-host/share/private', 'prefix (file:///var/private)',
    'value=file://host/share/private', 'next=file:relative/private'
  ];
  for (const [i, value] of values.entries()) {
    await t.test('filesystem URI token case ' + i + ' rejected in values, keys and raw JSON', () => {
      const document = { metadata: [value], [value]: true };
      assert.throws(() => assertNoHostPaths(value), pathRejected);
      assert.throws(() => assertNoHostPaths({ metadata: [value] }), pathRejected);
      assert.throws(() => assertNoHostPaths({ [value]: true }), pathRejected);
      assert.throws(() => assertNoHostPaths(JSON.stringify(document)), pathRejected);
    });
  }
  for (const surface of ['title', 'metadata']) {
    await t.test('real file URI in contract ' + surface + ' rejects in producer and deep verifier', async () => {
      const uri = 'file://qa-host/share/private';
      const raw = JSON.stringify(qaContract(surface === 'title'
        ? { info: { title: uri, version: '1' } }
        : { 'x-metadata': { location: uri, [uri]: true } }));
      const options = qaOptions(raw);
      await assert.rejects(() => runCrossLanguageContractAnalysis(options), pathRejected);
      const forged = structuredClone(await runCrossLanguageContractAnalysis(qaOptions()));
      forged.contracts[0].contractSha256 = sha256(raw);
      if (surface === 'title') {
        forged.contracts[0].title = uri;
        forged.contracts[0].contractVersion = '1';
      }
      for (const node of forged.crossLanguageEvidence.contractNodes) node.sourceAnchor.sourceSha256 = sha256(raw);
      for (const edge of forged.crossLanguageEvidence.crossLanguageEdges) edge.evidence.contractSha256 = sha256(raw);
      repairHash(forged, 'aggregateSha256');
      await assert.rejects(() => verifyCrossLanguageContractResult(forged, options), pathRejected);
    });
  }
});
