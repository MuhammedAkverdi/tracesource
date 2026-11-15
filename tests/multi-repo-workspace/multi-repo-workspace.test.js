import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createLanguageAdapterRegistry,
  createLanguageVerifierRegistry
} from '../../packages/language-adapter-sdk/src/index.js';
import {
  createJavaScriptAdapter,
  createTypeScriptAdapter,
  createJavaScriptVerifier,
  createTypeScriptVerifier
} from '../../packages/javascript-typescript-adapter/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/pilot-csharp/worker.js';
import {
  PILOT_ERROR_CODES,
  analyzeDotnetPilotEvidence,
  analyzeMultiRepoWorkspace,
  assertRepositoryUnchanged,
  assertAllRepositoriesUnchanged,
  canonicalJson,
  canonicalPhysicalKey,
  preflightWorkspace,
  proveRepositoryAuthority,
  runCrossRepoOpenApiBridge,
  runMultiRepoWorkspaceContract,
  sha256,
  validateWorkspaceConfig,
  validateRepositoriesNoOverlap,
  verifyCompletePilotEnvelope,
  verifyMultiRepoWorkspaceResult
} from '../../packages/multi-repo-workspace/src/index.js';
import { buildPilotTraceResult } from '../../apps/devtools-extension/panel.js';
import { runFullDiscovery, generateWorkspaceConfigFromDiscovery } from '../../pilot/diagnostics/discovery.mjs';
import { evaluateCompatibility } from '../../pilot/diagnostics/compatibility.mjs';

const temporaryRoot = mkdtempSync(join(tmpdir(), 'trace-pilot-multirepo-'));

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
}

function repository(name, files) {
  const root = join(temporaryRoot, name);
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'trace-pilot@example.invalid');
  git(root, 'config', 'user.name', 'TRACE Pilot Test');
  for (const [file, content] of Object.entries(files)) {
    const target = join(root, ...file.split('/'));
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', `create ${name}`);
  return { root, head: git(root, 'rev-parse', 'HEAD') };
}

const front = repository('front', {
  'src/client.tsx': `export function AccountsButton(){
  const loadAccounts = () => fetch('/api/accounts', { method: 'GET' });
  return <button onClick={loadAccounts}>Load</button>;
}\n`,
  'src/shared.cs': 'public class FrontMarker {}\n'
});
const api = repository('api', {
  'Controllers/AccountsController.cs': `using Microsoft.AspNetCore.Mvc;
[ApiController]
[Route("api/accounts")]
public class AccountsController : ControllerBase {
  [HttpGet]
  public object GetAccounts() { return new object(); }
}
`,
  'Entities/Account.cs': `using System.ComponentModel.DataAnnotations.Schema;
[Table("BankAccounts")]
public class Account { public long Id { get; set; } }
`,
  'openapi.json': JSON.stringify({
    openapi: '3.0.0', info: { title: 'Bank API', version: '1' }, paths: {
      '/api/accounts': { get: { operationId: 'getAccounts' }, post: { operationId: 'createAccount' } },
      '/api/wrong': { get: { operationId: 'wrongRoute' } }
    }
  })
});
const data = repository('data', {
  'src/shared.cs': 'public class DataMarker {}\n'
});
const ambiguousFront = repository('front-ambiguous', {
  'src/client.ts': `export function first(){ return fetch('/api/accounts', { method: 'GET' }); }
export function second(){ return fetch('/api/accounts', { method: 'GET' }); }
`
});
const ambiguousApi = repository('api-ambiguous', {
  'Controllers/FirstController.cs': `using Microsoft.AspNetCore.Mvc; [ApiController] [Route("api/accounts")] public class FirstController:ControllerBase { [HttpGet] public object Get(){return new object();} }`,
  'Controllers/SecondController.cs': `using Microsoft.AspNetCore.Mvc; [ApiController] [Route("api/accounts")] public class SecondController:ControllerBase { [HttpGet] public object Get(){return new object();} }`,
  'openapi.json': JSON.stringify({ openapi: '3.0.0', info: { title: 'Ambiguous', version: '1' }, paths: { '/api/accounts': { get: {} } } })
});

const adapterRegistry = createLanguageAdapterRegistry([
  createJavaScriptAdapter(), createTypeScriptAdapter(), createCsharpAdapter()
]);
const verifierRegistry = createLanguageVerifierRegistry([
  createJavaScriptVerifier(), createTypeScriptVerifier(), createCsharpVerifier()
]);

const baseConfig = {
  version: 1,
  repositories: [
    { repoId: 'front', role: 'frontend', root: front.root, expectedCommit: front.head, languages: ['typescript', 'csharp'] },
    { repoId: 'api', role: 'api', root: api.root, expectedCommit: api.head, languages: ['csharp'] }
  ],
  contracts: [{ contractId: 'bank-api', repoId: 'api', file: 'openapi.json' }]
};

let workspace;
let bridge;

test('PILOT-PREP-001 multi-repository authority and bridge', async t => {
  workspace = await runMultiRepoWorkspaceContract({ config: baseConfig, adapterRegistry, verifierRegistry });
  bridge = await runCrossRepoOpenApiBridge({ workspaceResult: workspace, config: baseConfig, adapterRegistry, verifierRegistry });

  await t.test('A. two independent Git repositories retain different commits', () => {
    assert.equal(workspace.authority.repositories.length, 2);
    assert.notEqual(front.root, api.root);
    assert.notEqual(front.head, api.head);
  });

  await t.test('B. frontend repository and .NET API repository are independently analyzed', () => {
    assert.ok(workspace.children.some(child => child.repoId === 'front' && child.languageId === 'typescript'));
    assert.ok(workspace.children.some(child => child.repoId === 'api' && child.languageId === 'csharp'));
  });

  await t.test('C. three repositories produce three independent authorities', async () => {
    const config = { ...baseConfig, repositories: [...baseConfig.repositories,
      { repoId: 'data', role: 'data', root: data.root, expectedCommit: data.head, languages: ['csharp'] }] };
    const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
    assert.deepEqual(result.authority.repositories.map(item => item.repoId), ['api', 'data', 'front']);
  });

  await t.test('D. one dirty repository among clean repositories fails closed', () => {
    const dirty = join(front.root, 'dirty.tmp');
    writeFileSync(dirty, 'dirty', 'utf8');
    assert.throws(() => preflightWorkspace(baseConfig), error => error.code === 'PILOT_REPOSITORY_DIRTY');
    rmSync(dirty);
  });

  await t.test('E. repository HEAD drift fails closed', () => {
    const before = proveRepositoryAuthority({ root: data.root, expectedCommit: data.head });
    writeFileSync(join(data.root, 'drift.cs'), 'public class Drift {}\n', 'utf8');
    git(data.root, 'add', 'drift.cs');
    git(data.root, 'commit', '-q', '-m', 'drift');
    assert.throws(() => assertRepositoryUnchanged({ root: data.root, expectedCommit: data.head }, before),
      error => ['PILOT_HEAD_MISMATCH', 'PILOT_HEAD_DRIFT'].includes(error.code));
  });

  await t.test('F. identical source paths in different repositories do not collide', () => {
    const frontChild = workspace.children.find(child => child.repoId === 'front' && child.languageId === 'csharp');
    assert.ok(frontChild.result.candidates.some(candidate => candidate.sourceAnchor?.file === 'src/shared.cs'));
    assert.ok(data.root.endsWith('data'));
  });

  await t.test('G. portable evidence contains no absolute host path', () => {
    const serialized = canonicalJson(workspace);
    assert.equal(serialized.includes(front.root), false);
    assert.equal(serialized.includes(api.root), false);
    assert.doesNotMatch(serialized, /trace-pilot-multirepo/iu);
  });

  await t.test('H. exact HTTP consumer -> OpenAPI -> provider binding is confirmed', () => {
    const apiChild = workspace.children.find(child => child.repoId === 'api');
    assert.equal(bridge.bindings.length, 1, JSON.stringify({ consumers: workspace.httpConsumers, gaps: bridge.gaps,
      endpoints: apiChild.result.ir.nodes.filter(node => node.kind === 'endpoint'),
      routes: apiChild.result.ir.edges.filter(edge => edge.kind === 'routes_to') }));
    assert.equal(bridge.bindings[0].contract.operationSignature, 'GET /api/accounts');
    assert.equal(bridge.bindings[0].consumer.repoId, 'front');
    assert.equal(bridge.bindings[0].provider.repoId, 'api');
    assert.equal(bridge.bindings[0].consumer.traceElements.length, 1);
    assert.match(bridge.bindings[0].consumer.traceElements[0].traceId, /^[a-f0-9]{64}$/u);
    assert.deepEqual(bridge.interactionGraphs[0].nodes.slice(0, 5).map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTRACT', 'CONTROLLER']);
  });

  await t.test('I/J. wrong method and wrong route remain explicit gaps', () => {
    assert.ok(bridge.gaps.some(gap => gap.operationSignature === 'POST /api/accounts'));
    assert.ok(bridge.gaps.some(gap => gap.operationSignature === 'GET /api/wrong'));
  });

  await t.test('K. ambiguous providers fail closed', async () => {
    const config = { version: 1, repositories: [baseConfig.repositories[0],
      { repoId: 'amb-api', role: 'api', root: ambiguousApi.root, expectedCommit: ambiguousApi.head, languages: ['csharp'] }],
      contracts: [{ contractId: 'amb-api', repoId: 'amb-api', file: 'openapi.json' }] };
    const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
    await assert.rejects(() => runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_AMBIGUOUS_PROVIDER');
  });

  await t.test('L. ambiguous consumers fail closed', async () => {
    const config = { version: 1, repositories: [
      { repoId: 'amb-front', role: 'frontend', root: ambiguousFront.root, expectedCommit: ambiguousFront.head, languages: ['typescript'] },
      baseConfig.repositories[1]], contracts: baseConfig.contracts };
    const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
    await assert.rejects(() => runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_AMBIGUOUS_CONSUMER');
  });

  await t.test('L2. duplicate exact operations across contracts fail closed', async () => {
    const config = { ...baseConfig, contracts: [
      ...baseConfig.contracts,
      { contractId: 'bank-api-second', repoId: 'api', file: 'openapi.json' }
    ] };
    const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
    await assert.rejects(() => runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_AMBIGUOUS_CONTRACT');
  });

  await t.test('M. forged child adapter result is rejected', async () => {
    const forged = structuredClone(workspace);
    forged.children[0].irSha256 = '0'.repeat(64);
    await assert.rejects(() => verifyMultiRepoWorkspaceResult(forged, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');
  });

  await t.test('N. forged repository identity is rejected', async () => {
    const forged = structuredClone(workspace);
    forged.authority.repositories[0].commitHash = '0'.repeat(40);
    await assert.rejects(() => verifyMultiRepoWorkspaceResult(forged, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');
  });

  await t.test('O. C# HttpClient literal endpoint is independently confirmed', async () => {
    const source = `using System.Net.Http; using System.Threading.Tasks; public class Client { readonly HttpClient h; public Client(HttpClient value){h=value;} public Task<HttpResponseMessage> Run(){return h.GetAsync("/api/accounts");}}`;
    const result = await analyzeDotnetPilotEvidence({ repoId: 'client', commitHash: '1'.repeat(40), sourceFiles: new Map([['Client.cs', Buffer.from(source)]]) });
    assert.equal(result.evidence.filter(item => item.kind === 'HTTP_CONSUMER').length, 1);
  });

  await t.test('P. dynamic C# HttpClient URI produces no confirmed consumer', async () => {
    const source = `using System.Net.Http; using System.Threading.Tasks; public class Client { readonly HttpClient h; public Client(HttpClient value){h=value;} public Task<HttpResponseMessage> Run(string path){return h.GetAsync(path);}}`;
    const result = await analyzeDotnetPilotEvidence({ repoId: 'client', commitHash: '1'.repeat(40), sourceFiles: new Map([['Client.cs', Buffer.from(source)]]) });
    assert.equal(result.evidence.filter(item => item.kind === 'HTTP_CONSUMER').length, 0);
  });

  await t.test('Q. genuine explicit [Table] mapping is confirmed', () => {
    assert.ok(workspace.persistenceMappings.some(item => item.entityIdentity === 'Account' && item.tableName === 'BankAccounts'));
  });

  await t.test('R. source-defined lookalike and dynamic table mapping are not confirmed', async () => {
    const source = `namespace System.ComponentModel.DataAnnotations.Schema { public class TableAttribute:System.Attribute { public TableAttribute(string value){} } } [System.ComponentModel.DataAnnotations.Schema.Table("Fake")] public class FakeEntity {}`;
    const result = await analyzeDotnetPilotEvidence({ repoId: 'data', commitHash: '1'.repeat(40), sourceFiles: new Map([['Fake.cs', Buffer.from(source)]]) });
    assert.equal(result.evidence.filter(item => item.kind === 'EFCORE_TABLE_MAPPING').length, 0);
  });

  await t.test('S. SQL credentials and connection strings are never persisted', async () => {
    const source = `public class Settings { public void Run(){ var connection = "Server=bank;Database=prod;Password=do-not-persist"; } }`;
    const result = await analyzeDotnetPilotEvidence({ repoId: 'data', commitHash: '1'.repeat(40), sourceFiles: new Map([['Settings.cs', Buffer.from(source)]]) });
    assert.doesNotMatch(JSON.stringify(result), /do-not-persist|Server=bank|Database=prod/iu);
  });

  await t.test('W. repeated portable evidence is byte-identical', async () => {
    const repeated = await analyzeMultiRepoWorkspace({ config: baseConfig, adapterRegistry, verifierRegistry });
    assert.equal(canonicalJson(repeated), canonicalJson(workspace));
  });

  await t.test('X. WRONG CONFIRMED remains zero via independent verification', () => {
    const invalidConfirmed = bridge.bindings.filter(b => b.verificationState === 'CONFIRMED' && (!b.consumer || !b.provider || !b.contract));
    assert.equal(invalidConfirmed.length, 0);
  });

  await t.test('Y1. duplicate repository physical roots fail closed', () => {
    assert.throws(() => {
      validateRepositoriesNoOverlap([
        { repoId: 'repoA', root: front.root, expectedCommit: front.head },
        { repoId: 'repoB', root: front.root, expectedCommit: front.head }
      ]);
    }, error => error.code === PILOT_ERROR_CODES.DUPLICATE_REPOSITORY_ROOT);
  });

  await t.test('Y2. Windows case alias repository roots fail closed', () => {
    if (process.platform === 'win32') {
      const aliasRoot = front.root.toUpperCase();
      assert.throws(() => {
        validateRepositoriesNoOverlap([
          { repoId: 'repoA', root: front.root, expectedCommit: front.head },
          { repoId: 'repoB', root: aliasRoot, expectedCommit: front.head }
        ]);
      }, error => error.code === PILOT_ERROR_CODES.DUPLICATE_REPOSITORY_ROOT);
    }
  });

  await t.test('Y3. nested repositories fail closed', () => {
    const parentAuth = proveRepositoryAuthority(baseConfig.repositories[0]);
    const childAuth = {
      physicalKey: join(parentAuth.physicalKey, 'sub-repo').toLowerCase(),
      canonicalGitDirKey: join(parentAuth.physicalKey, 'sub-repo', '.git').toLowerCase()
    };
    assert.throws(() => validateRepositoriesNoOverlap(new Map([['parent', parentAuth], ['child', childAuth]])),
      error => error.code === PILOT_ERROR_CODES.NESTED_REPOSITORY);
  });

  await t.test('Y4. multi-phase barrier catches drift across repos', () => {
    const beforeMap = new Map([
      ['front', proveRepositoryAuthority(baseConfig.repositories[0])],
      ['api', proveRepositoryAuthority(baseConfig.repositories[1])]
    ]);
    assert.doesNotThrow(() => assertAllRepositoriesUnchanged(baseConfig.repositories, beforeMap));

    const driftedBeforeMap = new Map(beforeMap);
    driftedBeforeMap.set('front', { ...beforeMap.get('front'), commitHash: '0'.repeat(40) });
    assert.throws(() => assertAllRepositoriesUnchanged(baseConfig.repositories, driftedBeforeMap),
      error => ['PILOT_HEAD_MISMATCH', 'PILOT_HEAD_DRIFT'].includes(error.code));
  });

  await t.test('Y5. C# HttpClient with unproven relative URI yields UNPROVEN service authority and stops at gap', async () => {
    const source = `using System.Net.Http; using System.Threading.Tasks;
public class UnprovenClient {
  readonly HttpClient h;
  public UnprovenClient(HttpClient client) { h = client; }
  public Task<HttpResponseMessage> Call() { return h.GetAsync("/api/accounts"); }
}`;
    const result = await analyzeDotnetPilotEvidence({
      repoId: 'unproven',
      commitHash: '2'.repeat(40),
      sourceFiles: new Map([['UnprovenClient.cs', Buffer.from(source)]])
    });
    const consumers = result.evidence.filter(item => item.kind === 'HTTP_CONSUMER');
    assert.equal(consumers.length, 1);
    assert.equal(consumers[0].serviceAuthority, 'UNPROVEN');
    assert.equal(consumers[0].baseAddress, null);
  });

  await t.test('Y6. C# HttpClient with proven BaseAddress yields PROVEN service authority', async () => {
    const source = `using System; using System.Net.Http; using System.Threading.Tasks;
public class ProvenClient {
  readonly HttpClient h;
  public ProvenClient() {
    h = new HttpClient();
    h.BaseAddress = new Uri("http://api.internal:5000");
  }
  public Task<HttpResponseMessage> Call() { return h.GetAsync("/api/accounts"); }
}`;
    const result = await analyzeDotnetPilotEvidence({
      repoId: 'proven',
      commitHash: '3'.repeat(40),
      sourceFiles: new Map([['ProvenClient.cs', Buffer.from(source)]])
    });
    const consumers = result.evidence.filter(item => item.kind === 'HTTP_CONSUMER');
    assert.equal(consumers.length, 1);
    assert.equal(consumers[0].serviceAuthority, 'PROVEN');
    assert.equal(consumers[0].baseAddress, 'http://api.internal:5000');
  });

  await t.test('Y7. C# method overload produces distinct canonical identity including parameter types', async () => {
    const source = `using System.Net.Http; using System.Threading.Tasks;
public class OverloadClient {
  readonly HttpClient h;
  public OverloadClient(HttpClient client) { h = client; }
  public Task<HttpResponseMessage> Call(int id) { return h.GetAsync("/api/accounts"); }
  public Task<HttpResponseMessage> Call(string name) { return h.GetAsync("/api/accounts"); }
}`;
    const result = await analyzeDotnetPilotEvidence({
      repoId: 'overload',
      commitHash: '4'.repeat(40),
      sourceFiles: new Map([['OverloadClient.cs', Buffer.from(source)]])
    });
    const consumers = result.evidence.filter(item => item.kind === 'HTTP_CONSUMER');
    assert.equal(consumers.length, 2);
    const identities = consumers.map(e => e.callableIdentity);
    assert.ok(identities.some(id => id.includes('Call(int)') || id.includes('Call(System.Int32)')));
    assert.ok(identities.some(id => id.includes('Call(string)') || id.includes('Call(System.String)')));
    assert.notEqual(identities[0], identities[1]);
  });

  await t.test('Y8. complete pilot envelope positive verification and tamper detection', async () => {
    const genuineEnvelope = {
      schemaVersion: 'trace.real-bank-pilot/1',
      workspace,
      bridge
    };

    // Positive Control 1: genuine untampered complete pilot envelope passes verification
    const verified = await verifyCompletePilotEnvelope(genuineEnvelope,
      { config: baseConfig, adapterRegistry, verifierRegistry });
    assert.equal(verified, true, 'Genuine complete envelope must verify successfully');
    assert.equal(genuineEnvelope.bridge.state, 'CONFIRMED');
    assert.equal(genuineEnvelope.bridge.bindings.length, 1);
    assert.equal(genuineEnvelope.bridge.edges.length, 3);
    assert.equal(genuineEnvelope.bridge.bindings[0].verificationState, 'CONFIRMED');
    for (const edge of genuineEnvelope.bridge.edges) {
      assert.equal(edge.verificationState, 'CONFIRMED');
    }

    // Negative Controls:
    // 1. Missing/invalid envelope object
    await assert.rejects(() => verifyCompletePilotEnvelope({ schemaVersion: 'trace.real-bank-pilot/1' },
      { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');

    // 2. Tampered bridge bindings
    await assert.rejects(() => verifyCompletePilotEnvelope({
      ...genuineEnvelope,
      bridge: { ...bridge, bindings: [] }
    }, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');

    // 3. Tampered bridge edges
    await assert.rejects(() => verifyCompletePilotEnvelope({
      ...genuineEnvelope,
      bridge: { ...bridge, edges: [] }
    }, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');

    // 4. Tampered workspace aggregateSha256
    await assert.rejects(() => verifyCompletePilotEnvelope({
      ...genuineEnvelope,
      workspace: { ...workspace, aggregateSha256: '0'.repeat(64) }
    }, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');

    // 5. Tampered workspace payload with recomputed outer aggregate
    const tamperedWs = { ...workspace, httpConsumers: [] };
    const { aggregateSha256: _old, ...rawTamperedWs } = tamperedWs;
    tamperedWs.aggregateSha256 = sha256(canonicalJson(rawTamperedWs));
    await assert.rejects(() => verifyCompletePilotEnvelope({
      ...genuineEnvelope,
      workspace: tamperedWs
    }, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');

    // 6. Invented consumer in workspace with repaired aggregate hash
    const fakeConsumer = {
      evidenceKey: 'http_consumer:src/client.tsx:999:0:fake():GET:NO_BASE:/api/accounts',
      kind: 'HTTP_CONSUMER',
      httpMethod: 'GET',
      path: '/api/accounts',
      baseAddress: null,
      serviceAuthority: 'PROVEN',
      client: 'System.Net.Http.HttpClient',
      callableIdentity: 'fake()',
      sourceAnchor: { file: 'src/client.tsx', line: 1, column: 0, sourceSha256: '0'.repeat(64), commitHash: '0'.repeat(40) },
      callableAnchor: { file: 'src/client.tsx', line: 1, column: 0, sourceSha256: '0'.repeat(64), commitHash: '0'.repeat(40) },
      repoId: 'front',
      repoCommit: '0'.repeat(40),
      verificationState: 'CONFIRMED',
      verificationReceipt: {
        verifier: { verifierId: 'trace.pilot.csharp-http-consumer-verifier', verifierVersion: '0.1.0-pilot', engine: 'roslyn-compiler-api' },
        repoId: 'front',
        commitHash: '0'.repeat(40),
        evidenceKey: 'http_consumer:src/client.tsx:999:0:fake():GET:NO_BASE:/api/accounts',
        claimSha256: '0'.repeat(64),
        verifierEvidence: { verifier: 'trace.pilot.csharp-http-consumer-verifier', established: 'test', kind: 'HTTP_CONSUMER' },
        receiptSha256: '0'.repeat(64)
      }
    };
    const injectedWs = { ...workspace, httpConsumers: [...workspace.httpConsumers, fakeConsumer] };
    const { aggregateSha256: _oldInjected, ...rawInjectedWs } = injectedWs;
    injectedWs.aggregateSha256 = sha256(canonicalJson(rawInjectedWs));
    await assert.rejects(() => verifyCompletePilotEnvelope({
      ...genuineEnvelope,
      workspace: injectedWs
    }, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');

    // 7. Invented provider / binding in bridge
    const fakeBinding = {
      bindingId: '0'.repeat(64),
      verificationState: 'CONFIRMED',
      contract: bridge.bindings[0].contract,
      consumer: bridge.bindings[0].consumer,
      provider: { ...bridge.bindings[0].provider, repoId: 'fake-repo' }
    };
    await assert.rejects(() => verifyCompletePilotEnvelope({
      ...genuineEnvelope,
      bridge: { ...bridge, bindings: [...bridge.bindings, fakeBinding] }
    }, { config: baseConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');
  });

  await t.test('Y8b. genuine pilot C# consumer envelope positive verification and receipt tamper', async () => {
    const csharpClientRepo = repository('csharp-pilot-client', {
      'Client.cs': `using System; using System.Net.Http; using System.Threading.Tasks;
public class BankClient {
  readonly HttpClient h = new HttpClient();
  public BankClient() {
    h.BaseAddress = new Uri("http://api.internal:5000");
  }
  public Task<HttpResponseMessage> Call() { return h.GetAsync("/api/accounts"); }
}
`
    });
    const csharpApiRepo = repository('csharp-pilot-api', {
      'Controllers/AccountsController.cs': `using Microsoft.AspNetCore.Mvc;
[ApiController] [Route("api/accounts")]
public class AccountsController : ControllerBase {
  [HttpGet] public object Get() => new object();
}`,
      'openapi.json': JSON.stringify({
        openapi: '3.0.0', info: { title: 'Bank API', version: '1' },
        servers: [{ url: 'http://api.internal:5000' }],
        paths: { '/api/accounts': { get: { operationId: 'getAccounts' } } }
      })
    });

    const csharpConfig = {
      version: 1,
      repositories: [
        { repoId: 'cs-client', role: 'client', root: csharpClientRepo.root, expectedCommit: csharpClientRepo.head, languages: ['csharp'] },
        { repoId: 'cs-api', role: 'api', root: csharpApiRepo.root, expectedCommit: csharpApiRepo.head, languages: ['csharp'] }
      ],
      contracts: [{ contractId: 'cs-api-contract', repoId: 'cs-api', file: 'openapi.json' }]
    };

    const csWorkspace = await runMultiRepoWorkspaceContract({ config: csharpConfig, adapterRegistry, verifierRegistry });
    const csBridge = await runCrossRepoOpenApiBridge({ workspaceResult: csWorkspace, config: csharpConfig, adapterRegistry, verifierRegistry });
    const csEnvelope = {
      schemaVersion: 'trace.real-bank-pilot/1',
      workspace: csWorkspace,
      bridge: csBridge
    };

    // Positive control: C# HttpClient -> OpenAPI -> C# Provider complete envelope verifies PASS
    const csVerified = await verifyCompletePilotEnvelope(csEnvelope, { config: csharpConfig, adapterRegistry, verifierRegistry });
    assert.equal(csVerified, true, 'Genuine C# pilot envelope must verify successfully');
    assert.equal(csBridge.bindings.length, 1);
    assert.equal(csBridge.bindings[0].consumer.repoId, 'cs-client');
    assert.equal(csBridge.bindings[0].provider.repoId, 'cs-api');

    // Negative control: forged C# consumer receipt in envelope fails closed
    const forgedCsEnvelope = structuredClone(csEnvelope);
    const forgedReceipt = {
      ...forgedCsEnvelope.workspace.httpConsumers[0].verificationReceipt,
      verifier: { verifierId: 'trace.pilot.csharp-http-consumer-verifier', verifierVersion: '0.9.9-fake', engine: 'fake' }
    };
    forgedCsEnvelope.workspace.httpConsumers[0].verificationReceipt = forgedReceipt;
    const { aggregateSha256: _oldCs, ...rawForgedWs } = forgedCsEnvelope.workspace;
    forgedCsEnvelope.workspace.aggregateSha256 = sha256(canonicalJson(rawForgedWs));

    await assert.rejects(() => verifyCompletePilotEnvelope(forgedCsEnvelope, { config: csharpConfig, adapterRegistry, verifierRegistry }),
      error => error.code === 'PILOT_FORGED_AUTHORITY');
  });

  await t.test('Y9. linked worktree sharing same underlying repository fails closed before analysis', () => {
    // Create a fresh repo (R) and a linked worktree (W) from it — real Git, no mocking
    const wtBase = mkdtempSync(join(tmpdir(), 'trace-pilot-worktree-test-'));
    const mainRepo = join(wtBase, 'main-repo');
    const linkedWorktree = join(wtBase, 'linked-wt');
    try {
      mkdirSync(mainRepo, { recursive: true });
      execFileSync('git', ['-C', mainRepo, 'init', '-q'], { encoding: 'utf8', windowsHide: true });
      execFileSync('git', ['-C', mainRepo, 'config', 'user.email', 'trace-pilot@example.invalid'], { encoding: 'utf8', windowsHide: true });
      execFileSync('git', ['-C', mainRepo, 'config', 'user.name', 'TRACE Pilot Test'], { encoding: 'utf8', windowsHide: true });
      writeFileSync(join(mainRepo, 'index.js'), 'export const x = 1;\n', 'utf8');
      execFileSync('git', ['-C', mainRepo, 'add', '.'], { encoding: 'utf8', windowsHide: true });
      execFileSync('git', ['-C', mainRepo, 'commit', '-q', '-m', 'init'], { encoding: 'utf8', windowsHide: true });
      const mainHead = execFileSync('git', ['-C', mainRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();

      // Create linked worktree on a new branch
      execFileSync('git', ['-C', mainRepo, 'worktree', 'add', '-q', '-b', 'wt-branch', linkedWorktree], { encoding: 'utf8', windowsHide: true });
      const wtHead = execFileSync('git', ['-C', linkedWorktree, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();

      // R (main worktree) and W (linked worktree) share the same underlying repo.
      // Registering them under different repoIds must be rejected BEFORE any analysis.
      assert.throws(() => {
        validateRepositoriesNoOverlap([
          { repoId: 'frontend', root: mainRepo, expectedCommit: mainHead },
          { repoId: 'api', root: linkedWorktree, expectedCommit: wtHead }
        ]);
      }, error => error.code === PILOT_ERROR_CODES.DUPLICATE_GIT_COMMON_DIR,
        'Expected PILOT_DUPLICATE_GIT_COMMON_DIR for main+linked worktree pair');

      // Two genuinely independent repositories must still succeed
      assert.doesNotThrow(() => {
        validateRepositoriesNoOverlap([
          { repoId: 'front-ok', root: front.root, expectedCommit: front.head },
          { repoId: 'api-ok', root: api.root, expectedCommit: api.head }
        ]);
      }, 'Two independent repositories must not be rejected');
    } finally {
      rmSync(wtBase, { recursive: true, force: true });
    }
  });

  await t.test('Y10. certified C# adapter package semantic authority and core contracts remain preserved', () => {
    const frozenBase = '74497304e74734bdf8bb8497e458fe0edb4a5f16';
    const repoRoot = resolve(import.meta.dirname, '..', '..');

    // Verify semantic authority and descriptor files match frozen blob SHA
    const files = [
      'packages/csharp-dotnet-adapter/src/adapter.js',
      'packages/csharp-dotnet-adapter/src/verifier.js',
      'packages/csharp-dotnet-adapter/src/descriptors.js',
      'packages/csharp-dotnet-adapter/package.json'
    ];
    // BANK HOTFIX 011 (owner-authorized certified deltas): downstream dispatch,
    // project provenance, data-access proof, and the long-key identity fix are
    // intentional semantic changes. BANK V12.3 (evidence-neutral performance delta):
    // verifier.js loads the whole-compilation file set once per analysis context.
    // BANK HOTFIX 015 (owner-authorized containment): adapter.js transports only
    // the HTTP method of an unresolved endpoint, retaining it as a competitor.
    // Offline package-closure A1 (OWNER brief-pkg-closure.md): adapter/verifier
    // independently bind the project package graph; package.json ships the shared
    // closure module. These exact candidate blobs await independent B review.
    // SDK globals A1 (OWNER brief-sdk-usings.md): generated bytes/pinned SDK
    // rules enter the same independent project graph; B review is still pending.
    // Package A2 (OWNER brief-pkg-a2.md): compiler-error graphs stop semantic
    // confirmation independently; package.json ships the new authority modules.
    // These implementation blobs await B2 and do not imply certification.
    // Package A3 (OWNER brief-pkg-a3.md): package.json ships the local NuGet
    // asset-flow module; independent audit remains pending.
    // Package A4 (OWNER brief-pkg-a4-c.md): every claim binds verified globals
    // and the exact active parse context. These blobs await independent B retest.
    // A5 (OWNER brief-pkg-a5.md): project scoped context and freshness; B3 remains pending.
    // A8 (brief-pkg-a8-fix2.md): exact Compile membership, isolated source-only
    // DI composition and shipped decoding modules are authorized candidate
    // deltas. These exact blobs await independent B review, not certification.
    // Every other certified package file remains frozen.
    const authorizedDeltas = {
      'packages/csharp-dotnet-adapter/src/adapter.js': { base: '180d75b95dd2c85d1c27a6e6032e6ece1da7ada8', current: 'a6ab8738cecd7b8fdb08a782cea2b2b0156927bc' },
      'packages/csharp-dotnet-adapter/src/verifier.js': { base: '84c453504433a2d109951211c7b95dd2d18cbd16', current: 'a0c9c87a816a8c6dbc965fbd5aef6393c5294a51' },
      'packages/csharp-dotnet-adapter/src/descriptors.js': { base: '02a0e41dfb704b47bc21ba4fc21033da4c4335be', current: '5b1a4493648ffdd4593224becfa20c97139fbc6d' },
      'packages/csharp-dotnet-adapter/package.json': { base: '98bc1dd9a726c7db0519afb6b0a11fd7c0dcd55d', current: '3c327d5ed6ec11b9dbb01c3dd0d3a6200a3bdd1c' }
    };
    for (const f of files) {
      const diskBlob = execFileSync('git', ['-C', repoRoot, 'hash-object', f], { encoding: 'utf8', windowsHide: true }).trim();
      const baseBlob = execFileSync('git', ['-C', repoRoot, 'rev-parse', `${frozenBase}:${f}`], { encoding: 'utf8', windowsHide: true }).trim();
      if (authorizedDeltas[f]) {
        assert.equal(baseBlob, authorizedDeltas[f].base, `${f} frozen baseline identity`);
        assert.equal(diskBlob, authorizedDeltas[f].current, `${f} must match the exact authorized semantic blob`);
      } else {
        assert.equal(diskBlob, baseBlob, `${f} blob must match frozen baseline`);
      }
    }
  });
});

  test('HOTFIX002: one mixed repo without OpenAPI binds verified route and downstream calls', async () => {
    const single = repository('single-bank', {
      'package.json': JSON.stringify({ dependencies: { react: '^18.0.0' } }),
      'src/client.tsx': readFileSync(join(front.root, 'src/client.tsx'), 'utf8'),
      'Bank.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      'Controllers/AccountsController.cs': `using Microsoft.AspNetCore.Mvc;
[ApiController] [Route("api/accounts")]
public class AccountsController : ControllerBase {
  readonly AccountsService service = new AccountsService();
  [HttpGet] public object GetAccounts() { return service.Load(); }
}
public class AccountsService {
  readonly AccountsRepository repository = new AccountsRepository();
  public object Load() { return repository.Read(); }
}
public class AccountsRepository { public object Read() { return new Account(); } }`,
      'Entities/Account.cs': 'using System.ComponentModel.DataAnnotations.Schema; [Table("BankAccounts")] public class Account { public long Id { get; set; } }'
    });
    const discovery = runFullDiscovery([single.root, join(single.root, '.')]);
    const config = generateWorkspaceConfigFromDiscovery(discovery);
    assert.equal(config.repositories.length, 1, 'canonical duplicate input becomes one authority');
    assert.equal(validateWorkspaceConfig(config).repositories.length, 1);
    assert.equal(validateWorkspaceConfig(baseConfig).repositories.length, 2);
    assert.throws(() => validateWorkspaceConfig({ version: 1, repositories: [], contracts: [] }), error => error.code === 'PILOT_INVALID_CONFIG');
    const compatibility = evaluateCompatibility(discovery, { browserAvailable: true, dotnetAvailable: true, sdkAvailable: true, csharpBuildAvailable: true });
    assert.equal(compatibility.status, 'PILOT_READY');
    const result = await runMultiRepoWorkspaceContract({ config, adapterRegistry, verifierRegistry });
    const limitedBridge = await runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry });
    assert.equal(result.authority.repositories.length, 1);
    assert.ok(result.children.some(child => child.languageId === 'typescript'));
    assert.ok(result.children.some(child => child.languageId === 'csharp'));
    assert.ok(result.httpConsumers.some(consumer => consumer.verificationState === 'CONFIRMED' && consumer.traceElements?.length));
    assert.equal(limitedBridge.state, 'CONFIRMED');
    assert.equal(limitedBridge.reason, null);
    assert.deepEqual(limitedBridge.contracts, []);
    assert.equal(limitedBridge.bindings.length, 1);
    assert.equal(limitedBridge.bindings[0].proof.kind, 'SAME_REPO_VERIFIED_SOURCE_ROUTE');
    assert.equal(limitedBridge.bindings[0].contract, undefined);
    const envelope = { schemaVersion: 'trace.real-bank-pilot/1', workspace: result, bridge: limitedBridge };
    assert.equal(await verifyCompletePilotEnvelope(envelope, { config, adapterRegistry, verifierRegistry }), true);
    const traceId = result.httpConsumers.find(consumer => consumer.traceElements?.length).traceElements[0].traceId;
    const interaction = buildPilotTraceResult(envelope, traceId);
    // V12-PREBANK-001: `return new Account();` is object construction, not data access.
    assert.equal(interaction.level, 'TRACE_STOPPED');
    assert.equal(interaction.stopReason, 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED');
    assert.deepEqual(interaction.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
    assert.match(interaction.nodes[4].name, /AccountsService\.Load/u);
    assert.match(interaction.nodes[5].name, /AccountsRepository\.Read/u);
    assert.equal(interaction.nodes.some(node => ['CONTRACT', 'ENTITY', 'TABLE'].includes(node.type)), false, 'unlinked table mapping is not attached');
    assert.ok(result.persistenceMappings.some(mapping => mapping.entityIdentity === 'Account' && mapping.tableName === 'BankAccounts'));
    const unknown = buildPilotTraceResult(envelope, 'f'.repeat(64));
    assert.equal(unknown.stopReason, 'NO_AUTHENTICATED_TRACE_ID');
    assert.equal(unknown.nodes.filter(node => node.verificationState === 'CONFIRMED').length, 0);
    assert.equal(interaction.edges.filter(edge => edge.type === 'CALLS' && !edge.verificationReceipt).length, 0, 'no confirmed call lacks verifier receipt');
    const forged = structuredClone(envelope);
    forged.bridge.edges.push({ type: 'ROUTES_TO', verificationState: 'CONFIRMED' });
    await assert.rejects(() => verifyCompletePilotEnvelope(forged, { config, adapterRegistry, verifierRegistry }), error => error.code === 'PILOT_FORGED_AUTHORITY');
    assert.equal(git(single.root, 'status', '--porcelain'), '', 'selected repo remains unchanged');
  });

  test('HOTFIX002: no OpenAPI and no same-repo source proof stops at verified HTTP', async () => {
    const config = { ...baseConfig, contracts: [] };
    const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
    const direct = await runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry });
    assert.deepEqual(direct.bindings, [], 'cross-service identity cannot be guessed from routes');
    const graph = buildPilotTraceResult({ workspace: result, bridge: direct }, result.httpConsumers.find(item => item.traceElements?.length).traceElements[0].traceId);
    assert.equal(graph.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
    assert.deepEqual(graph.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP']);
    assert.deepEqual(graph.edges.map(edge => edge.type), ['MAPS_TO', 'CALLS']);
    assert.equal(graph.nodes.some(node => ['CONTRACT', 'CONTROLLER'].includes(node.type)), false);
  });

  test('HOTFIX002: literal route template matches uniquely; method mismatch and overlaps never guess', async () => {
    for (const [name, method, routes, expected] of [
      ['template', 'GET', '[HttpGet("{id}")]', true],
      ['wrong-method', 'POST', '[HttpGet("{id}")]', false],
      ['ambiguous', 'GET', '[HttpGet("{id}")] [HttpGet("123")]', false],
      ['constrained', 'GET', '[HttpGet("{id:int}")]', false]
    ]) {
      const mono = repository(`route-${name}`, {
        'src/App.tsx': `export function AccountsButton(){
  const load = () => fetch('/api/accounts/123', { method: '${method}' });
  return <button onClick={load}>Load</button>;
}\n`,
        'Controller.cs': `using Microsoft.AspNetCore.Mvc; [ApiController] [Route("api/accounts")] public class C : ControllerBase { ${routes} public object Get(){return new object();} }`
      });
      const config = { version: 1, repositories: [{ repoId: 'mono', role: 'frontend', root: mono.root, expectedCommit: mono.head, languages: ['typescript', 'csharp'] }], contracts: [] };
      const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
      const direct = await runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry });
      assert.equal(direct.bindings.length, expected ? 1 : 0, name);
      assert.equal(direct.interactionGraphs.some(graph => graph.nodes.some(node => node.type === 'CONTRACT')), false);
      assert.equal(direct.interactionGraphs[0].nodes.some(node => node.type === 'CONTROLLER'), expected, name);
      if (!expected) assert.equal(direct.interactionGraphs[0].stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
    }
  });

test('HOTFIX002: OpenAPI in a single mixed repo preserves proven CONTRACT graph', async () => {
  const mono = repository('mono-with-contract', {
    'src/App.tsx': readFileSync(join(front.root, 'src/client.tsx'), 'utf8'),
    'Controller.cs': readFileSync(join(api.root, 'Controllers/AccountsController.cs'), 'utf8'),
    'openapi.json': readFileSync(join(api.root, 'openapi.json'), 'utf8')
  });
  const config = { version: 1, repositories: [{ repoId: 'mono', role: 'frontend', root: mono.root, expectedCommit: mono.head, languages: ['typescript', 'csharp'] }], contracts: [{ contractId: 'local', repoId: 'mono', file: 'openapi.json' }] };
  const result = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry });
  const normal = await runCrossRepoOpenApiBridge({ workspaceResult: result, config, adapterRegistry, verifierRegistry });
  assert.equal(normal.bindings.length, 1);
  assert.deepEqual(normal.interactionGraphs[0].nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTRACT', 'CONTROLLER']);
  assert.equal(normal.interactionGraphs[0].nodes[3].verificationState, 'CONFIRMED');
});

test.after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  rmSync(temporaryRoot, { recursive: true, force: true });
});
