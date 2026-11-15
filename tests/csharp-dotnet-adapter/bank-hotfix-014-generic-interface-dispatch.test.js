// BANK HOTFIX-014: the first real external gate (nopCommerce 4.90.8) stopped the whole
// C# analysis with ERR_CSHARP_PARSE_FAILED <- InvalidOperationException. Roslyn's
// FindImplementationForInterfaceMember re-constructs a call-site-constructed generic
// interface method (Find<string> of Find<T>) and throws. Containment only: such a
// dispatch is rejected per call site as INTERFACE_GENERIC_METHOD_DISPATCH_UNSUPPORTED
// in both Analyze and verify_relation, analysis continues, and no generic method
// dispatch is ever CONFIRMED (no ConstructedFrom normalization). Synthetic sources only.
// Every engine request in this file runs the reference full-scan dispatch oracle.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  createLanguageAdapterRegistry,
  createLanguageAnalysisContext,
  createLanguageVerifierRegistry,
  runLanguageAdapter
} from '../../packages/language-adapter-sdk/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker, getLastEnginePerformance, getSharedWorker, runOneShot } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { verificationFileSetSha256 } from '../../packages/csharp-dotnet-adapter/src/verifier.js';
import { createLocalWorktreeSnapshot, runMultiRepoWorkspaceContract, runCrossRepoOpenApiBridge,
  disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/src/index.js';

process.env.TRACE_CSHARP_DISPATCH_INDEX_SELFCHECK = '1';

const UNSUPPORTED = 'INTERFACE_GENERIC_METHOD_DISPATCH_UNSUPPORTED';
// Distinctive type-argument name: it must never appear in any rejection diagnostic.
const MARKER = 'TraceTypeArgumentMarker';
const COMMIT = '1'.repeat(40);
const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix014-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  rmSync(temp, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'HOTFIX_014_WRONG_CONFIRMED must remain 0');
});

function contextFor(sources) {
  const sourceFiles = Object.keys(sources).filter(file => /\.cs$/iu.test(file)).sort((a, b) => a.localeCompare(b, 'en'));
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { sourceFiles },
    readSource: async file => Buffer.from(sources[file], 'utf8')
  });
}

async function runVerified(sources) {
  const adapter = createCsharpAdapter();
  return runLanguageAdapter({
    registry: createLanguageAdapterRegistry([adapter]),
    adapterId: adapter.descriptor.adapterId,
    context: contextFor(sources),
    verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]),
    verifierId: 'trace.csharp-semantic-verifier'
  });
}

const filesOf = sources => Object.entries(sources).map(([path, content]) => ({ path, content }));
const symbolOf = (candidates, key) => candidates.find(item => item.candidateKey === key)?.canonicalSymbol;

function callsFrom(result, caller) {
  return result.candidates.filter(item => item.relationKind === 'calls' && symbolOf(result.candidates, item.from) === caller)
    .map(item => ({ relation: item, target: symbolOf(result.candidates, item.to) }));
}

function unsupportedRejections(result) {
  return result.analysisMetadata.rejections.filter(item => item.reasonCode === UNSUPPORTED);
}

// No generic method dispatch may become CONFIRMED: any call to a generic method of
// an implementing type, or any relation claiming interface-dispatch proof to one, is wrong.
function countWrong(result, genericImplementations) {
  for (const relation of result.candidates.filter(item => item.relationKind === 'calls')) {
    if (genericImplementations.includes(symbolOf(result.candidates, relation.to))) wrongConfirmed += 1;
  }
}

function assertPrivateRejection(rejection, sources) {
  assert.deepEqual(Object.keys(rejection).sort(), ['candidateType', 'from', 'kind', 'reasonCode', 'rejectionKey', 'sourceAnchor']);
  assert.deepEqual(Object.keys(rejection.sourceAnchor).sort(), ['column', 'commitHash', 'file', 'line', 'sourceSha256']);
  assert.equal(rejection.candidateType, 'RELATION');
  assert.equal(rejection.kind, 'calls');
  const serialized = JSON.stringify(rejection);
  assert.equal(serialized.includes(MARKER), false, 'no type argument in the diagnostic');
  assert.equal(serialized.includes('<'), false, 'no generic signature text in the diagnostic');
  for (const content of Object.values(sources)) {
    for (const line of content.split('\n').map(item => item.trim()).filter(item => item.length > 24)) {
      assert.equal(serialized.includes(line), false, 'no source text in the diagnostic');
    }
  }
}

// A forged calls claim for the rejected site, pointing at the real implementation.
function forgedClaim(result, rejection, targetSymbol, proof = 'AST_INTERFACE_DISPATCH_UNIQUE') {
  const from = result.candidates.find(item => item.candidateKey === rejection.from);
  const to = result.candidates.find(item => item.nodeKind === 'callable' && item.canonicalSymbol === targetSymbol);
  assert.ok(from && to, `claim endpoints exist for ${targetSymbol}`);
  const { line, column } = rejection.sourceAnchor;
  const sourceAnchor = { ...rejection.sourceAnchor };
  return {
    candidateKey: `calls:${from.candidateKey}:${to.candidateKey}:${line}:${column}`,
    candidateType: 'RELATION', languageId: 'csharp', relationKind: 'calls', from: from.candidateKey, to: to.candidateKey,
    verificationState: 'CONFIRMED',
    evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor, proof }],
    metadata: { dispatchInterfaceFile: rejection.sourceAnchor.file, dispatchAuthorityFile: null },
    endpoints: { from, to }
  };
}

// verify_relation through all three engine routes must give the analyzer's exact reason.
async function assertVerifyRejects(sources, claim) {
  const files = filesOf(sources);
  assert.deepEqual(runOneShot('verify_relation', { claim, files }), { verified: false, evidence: null, reasonCode: UNSUPPORTED });
  assert.deepEqual(await getSharedWorker().verifyRelationWithFileSet(claim, { files, sha256: verificationFileSetSha256(files) }),
    { verified: false, evidence: null, reasonCode: UNSUPPORTED });
  const decision = await createCsharpVerifier().verifyClaim({ claim }, contextFor(sources));
  assert.equal(decision.verified, false);
  if (decision.verified) wrongConfirmed += 1;
}

const callerOf = (iface, call) => `public sealed class Caller
{
    private readonly ${iface} dependency;
    public Caller(${iface} dependency) { this.dependency = dependency; }
    public object Run() { ${call}; return null; }
}`;

test('HOTFIX-014 exact diagnosed reproducer Find<T>(bool): request completes, one per-site rejection, no CONFIRMED', async () => {
  const sources = {
    'App/Repro.cs': `interface IFinder
{
    int Find<T>(bool flag);
}

class Finder : IFinder
{
    public int Find<T>(bool flag) => 1;
}

class Caller
{
    readonly IFinder _finder;

    Caller(IFinder finder)
    {
        _finder = finder;
    }

    void Run()
    {
        _finder.Find<string>(true);
    }
}`
  };
  // Raw engine request: completes instead of InvalidOperationException / ERR_CSHARP_PARSE_FAILED.
  const raw = runOneShot('analyze', { files: filesOf(sources) });
  assert.deepEqual(raw.rejections.map(item => [item.relationKind, item.reasonCode, item.sourceAnchor.line, item.sourceAnchor.column]),
    [['calls', UNSUPPORTED, 22, 8]]);
  assert.equal(raw.relations.some(item => item.relationKind === 'calls'), false);

  const result = await runVerified(sources);
  countWrong(result, ['Finder.Find']);
  assert.equal(callsFrom(result, 'Caller.Run').length, 0);
  assert.equal(unsupportedRejections(result).length, 1);
  assert.equal(result.analysisMetadata.rejections.length, 1);
  assertPrivateRejection(unsupportedRejections(result)[0], sources);
  assert.ok(getLastEnginePerformance('analyze').phases.INTERFACE_DISPATCH_RESOLUTION.count >= 1);
  await assertVerifyRejects(sources, forgedClaim(result, unsupportedRejections(result)[0], 'Finder.Find'));
});

test('HOTFIX-014 nopCommerce-shaped M<T>(bool flag = true) with constraint fails closed per site', async () => {
  const sources = {
    'Services/EntityService.cs': `using System.Threading.Tasks;
namespace Shop.Services;
public abstract class BaseEntity { }
public sealed class ${MARKER} : BaseEntity { }
public interface IEntityService
{
    Task<int> CountAsync<TEntity>(bool includeDeleted = true) where TEntity : BaseEntity;
}
public sealed class EntityService : IEntityService
{
    public Task<int> CountAsync<TEntity>(bool includeDeleted = true) where TEntity : BaseEntity => Task.FromResult(0);
}
${callerOf('IEntityService', `dependency.CountAsync<${MARKER}>()`)}`
  };
  const result = await runVerified(sources);
  countWrong(result, ['Shop.Services.EntityService.CountAsync']);
  assert.equal(callsFrom(result, 'Shop.Services.Caller.Run').length, 0);
  assert.equal(unsupportedRejections(result).length, 1);
  assertPrivateRejection(unsupportedRejections(result)[0], sources);
  await assertVerifyRejects(sources, forgedClaim(result, unsupportedRejections(result)[0], 'Shop.Services.EntityService.CountAsync'));
});

test('HOTFIX-014 Get<T>(T value): previously silent DI_REGISTRATION_NOT_FOUND is now the same unsupported reason', async () => {
  for (const call of [`dependency.Get<${MARKER}>(null)`, 'dependency.Get(5)']) {
    const sources = {
      'App/Store.cs': `namespace App;
public sealed class ${MARKER} { }
public interface IStore { T Get<T>(T value); }
public sealed class Store : IStore { public T Get<T>(T value) => value; }
${callerOf('IStore', call)}`
    };
    const result = await runVerified(sources);
    countWrong(result, ['App.Store.Get']);
    assert.equal(callsFrom(result, 'App.Caller.Run').length, 0);
    assert.deepEqual(result.analysisMetadata.rejections.map(item => item.reasonCode), [UNSUPPORTED], call);
    assertPrivateRejection(result.analysisMetadata.rejections[0], sources);
    await assertVerifyRejects(sources, forgedClaim(result, result.analysisMetadata.rejections[0], 'App.Store.Get'));
  }
});

test('HOTFIX-014 closed generic interface IRepo<Account>.M<T>() with generic and closed implementations fails closed', async () => {
  const shapes = {
    // Generic Repo<TEntity> reaches the closed-generic ImplementationFor branch.
    genericRepository: `public sealed class Repo<TEntity> : IRepo<TEntity> { public int Count<TFilter>(bool flag) => 0; public TResult Map<TResult>() => default(TResult); }`,
    closedRepository: `public sealed class AccountRepo : IRepo<Account> { public int Count<TFilter>(bool flag) => 0; public TResult Map<TResult>() => default(TResult); }`
  };
  for (const [name, implementation] of Object.entries(shapes)) {
    const sources = {
      'App/Repo.cs': `namespace App;
public sealed class Account { }
public sealed class ${MARKER} { }
public interface IRepo<TEntity> { int Count<TFilter>(bool flag); TResult Map<TResult>(); }
${implementation}
public sealed class Caller
{
    private readonly IRepo<Account> repository;
    public Caller(IRepo<Account> repository) { this.repository = repository; }
    public int Run() => repository.Count<${MARKER}>(true);
    public object Project() => repository.Map<${MARKER}>();
}`
    };
    const target = name === 'genericRepository' ? 'App.Repo<TEntity>' : 'App.AccountRepo';
    const result = await runVerified(sources);
    countWrong(result, [`${target}.Count`, `${target}.Map`]);
    assert.equal(callsFrom(result, 'App.Caller.Run').length, 0, name);
    assert.equal(callsFrom(result, 'App.Caller.Project').length, 0, name);
    assert.equal(unsupportedRejections(result).length, 2, name);
    assert.equal(result.analysisMetadata.rejections.length, 2, name);
    for (const rejection of unsupportedRejections(result)) assertPrivateRejection(rejection, sources);
    const countSite = unsupportedRejections(result).find(item => symbolOf(result.candidates, item.from) === 'App.Caller.Run');
    await assertVerifyRejects(sources, forgedClaim(result, countSite, `${target}.Count`));
  }
});

test('HOTFIX-014 explicit generic interface implementation fails closed (base frozen engine confirmed it)', async () => {
  const sources = {
    'App/Finder.cs': `namespace App;
public sealed class ${MARKER} { }
public interface IFinder { int Find<T>(bool flag); }
public sealed class Finder : IFinder { int IFinder.Find<T>(bool flag) => 1; }
${callerOf('IFinder', `dependency.Find<${MARKER}>(true)`)}`
  };
  const result = await runVerified(sources);
  const explicitTarget = result.candidates.find(item => item.nodeKind === 'callable' && /^App\.Finder\..*Find$/u.test(item.canonicalSymbol));
  assert.ok(explicitTarget, 'the explicit implementation itself is still a verified callable node');
  countWrong(result, [explicitTarget.canonicalSymbol]);
  assert.equal(callsFrom(result, 'App.Caller.Run').length, 0);
  assert.deepEqual(result.analysisMetadata.rejections.map(item => item.reasonCode), [UNSUPPORTED]);
  // The pre-HOTFIX-014 analyzer's exact claim (AST_INTERFACE_DISPATCH_UNIQUE) is now rejected by the verifier.
  await assertVerifyRejects(sources, forgedClaim(result, result.analysisMetadata.rejections[0], explicitTarget.canonicalSymbol));
});

test('HOTFIX-014 DI-registered generic method and caller type parameters never reach DI proof', async () => {
  const sources = {
    'App/Finder.cs': `using Microsoft.Extensions.DependencyInjection;
namespace App;
public sealed class ${MARKER} { }
public interface IFinder { int Find<T>(bool flag); }
public sealed class FinderA : IFinder { public int Find<T>(bool flag) => 1; }
public sealed class FinderB : IFinder { public int Find<T>(bool flag) => 2; }
public sealed class Caller
{
    private readonly IFinder finder;
    public Caller(IFinder finder) { this.finder = finder; }
    public int Run() => finder.Find<${MARKER}>(true);
    public int Pass<U>() => finder.Find<U>(false);
}
public static class Composition { public static void Configure(IServiceCollection services) => services.AddScoped<IFinder, FinderA>(); }`
  };
  const result = await runVerified(sources);
  countWrong(result, ['App.FinderA.Find', 'App.FinderB.Find']);
  assert.equal(callsFrom(result, 'App.Caller.Run').length, 0);
  assert.equal(callsFrom(result, 'App.Caller.Pass').length, 0);
  assert.equal(unsupportedRejections(result).length, 2);
  assert.equal(JSON.stringify(result).includes('AST_INTERFACE_DISPATCH_DI'), false);
  const runSite = unsupportedRejections(result).find(item => symbolOf(result.candidates, item.from) === 'App.Caller.Run');
  const claim = forgedClaim(result, runSite, 'App.FinderA.Find', 'AST_INTERFACE_DISPATCH_DI');
  claim.metadata.dispatchAuthorityFile = 'App/Finder.cs';
  await assertVerifyRejects(sources, claim);
});

test('HOTFIX-014 mixed batch: one unsupported generic site never aborts the supported relations', async () => {
  const sources = {
    'App/Service.cs': `namespace App;
public interface IService { int Run(int value); }
public sealed class Service : IService { public int Run(int value) => Helper.Twice(value); }
public static class Helper { public static int Twice(int value) => value * 2; }`,
    'App/Finder.cs': `namespace App;
public sealed class ${MARKER} { }
public interface IFinder { int Find<T>(bool flag); }
public sealed class Finder : IFinder { public int Find<T>(bool flag) => 1; }`,
    'App/Caller.cs': `namespace App;
public sealed class Caller
{
    private readonly IService service;
    private readonly IFinder finder;
    public Caller(IService service, IFinder finder) { this.service = service; this.finder = finder; }
    public int Execute() => service.Run(1);
    public int Lookup() => finder.Find<${MARKER}>(true);
    public int Local() => Helper.Twice(3);
}`
  };
  const result = await runVerified(sources);
  countWrong(result, ['App.Finder.Find']);
  const execute = callsFrom(result, 'App.Caller.Execute');
  assert.deepEqual(execute.map(item => [item.target, item.relation.evidence[0].proof]), [['App.Service.Run', 'AST_INTERFACE_DISPATCH_UNIQUE']]);
  assert.deepEqual(callsFrom(result, 'App.Caller.Local').map(item => [item.target, item.relation.evidence[0].proof]), [['App.Helper.Twice', 'AST_CALL']]);
  assert.deepEqual(callsFrom(result, 'App.Service.Run').map(item => item.target), ['App.Helper.Twice']);
  assert.equal(callsFrom(result, 'App.Caller.Lookup').length, 0);
  assert.deepEqual(result.analysisMetadata.rejections.map(item => item.reasonCode), [UNSUPPORTED]);
  assert.equal(symbolOf(result.candidates, result.analysisMetadata.rejections[0].from), 'App.Caller.Lookup');
  assertPrivateRejection(result.analysisMetadata.rejections[0], sources);
  // The supported dispatch still verifies through the same shared boundary.
  const files = filesOf(sources);
  const claim = { ...execute[0].relation, endpoints: {
    from: result.candidates.find(item => item.candidateKey === execute[0].relation.from),
    to: result.candidates.find(item => item.candidateKey === execute[0].relation.to) } };
  assert.equal(runOneShot('verify_relation', { claim, files }).verified, true);
  await assertVerifyRejects(sources, forgedClaim(result, result.analysisMetadata.rejections[0], 'App.Finder.Find'));
});

test('HOTFIX-014 non-generic controls: unique, DI, ambiguous, DI-ambiguous, missing and closed-generic stay exactly as before', async () => {
  const head = 'using Microsoft.Extensions.DependencyInjection;\nnamespace App;\n';
  const two = 'public interface IService { int Run(); }\npublic sealed class ServiceA : IService { public int Run() => 1; }\npublic sealed class ServiceB : IService { public int Run() => 2; }\n';
  const register = body => `public static class Composition { public static void Configure(IServiceCollection services) { ${body} } }`;
  const cases = [
    ['unique', head + 'public interface IService { int Run(); }\npublic sealed class Service : IService { public int Run() => 1; }\n' + callerOf('IService', 'dependency.Run()'),
      [['App.Service.Run', 'AST_INTERFACE_DISPATCH_UNIQUE']], []],
    ['di', head + two + callerOf('IService', 'dependency.Run()') + register('services.AddScoped<IService, ServiceA>();'),
      [['App.ServiceA.Run', 'AST_INTERFACE_DISPATCH_DI']], []],
    ['ambiguous', head + two + callerOf('IService', 'dependency.Run()'), [], ['INTERFACE_IMPLEMENTATION_NOT_UNIQUE']],
    ['diAmbiguous', head + two + callerOf('IService', 'dependency.Run()') + register('services.AddScoped<IService, ServiceA>(); services.AddScoped<IService, ServiceB>();'),
      [], ['DI_REGISTRATION_AMBIGUOUS']],
    ['missing', head + 'public interface IService { int Run(); }\n' + callerOf('IService', 'dependency.Run()'), [], ['DI_REGISTRATION_NOT_FOUND']],
    ['closedGenericInterfaceNonGenericMethod', head + 'public sealed class Account { }\npublic interface IRepo<TEntity> { TEntity Read(int id); }\n' +
      'public sealed class Repo<TEntity> : IRepo<TEntity> { public TEntity Read(int id) => default(TEntity); }\n' + callerOf('IRepo<Account>', 'dependency.Read(1)'),
      [['App.Repo<TEntity>.Read', 'AST_INTERFACE_DISPATCH_UNIQUE']], []],
    ['genericClassMethodNotInterface', head + 'public static class Util { public static T Id<T>(T value) => value; }\n' + callerOf('object', 'Util.Id<string>("x")'),
      [['App.Util.Id', 'AST_CALL']], []]
  ];
  for (const [name, content, expectedCalls, expectedReasons] of cases) {
    const result = await runVerified({ 'App/Chain.cs': content });
    assert.deepEqual(callsFrom(result, 'App.Caller.Run').map(item => [item.target, item.relation.evidence[0].proof]), expectedCalls, name);
    assert.deepEqual(result.analysisMetadata.rejections.map(item => item.reasonCode), expectedReasons, name);
  }
});

test('HOTFIX-014 generic method definition (ConstructedFrom == itself) is not classified as call-site constructed', async () => {
  // Inside a default interface method, Find<T>(...) with Find's own T binds to the
  // generic method definition itself. It keeps the frozen pre-HOTFIX-014 decision.
  const sources = {
    'App/Finder.cs': `namespace App;
public interface IFinder { int Find<T>(bool flag) => flag ? Find<T>(false) : 0; }
public sealed class Finder : IFinder { public int Find<T>(bool flag) => 1; }`
  };
  const result = await runVerified(sources);
  assert.equal(unsupportedRejections(result).length, 0);
  assert.deepEqual(result.analysisMetadata.rejections, []);
  assert.deepEqual(callsFrom(result, 'App.IFinder.Find').map(item => [item.target, item.relation.evidence[0].proof]),
    [['App.Finder.Find', 'AST_INTERFACE_DISPATCH_UNIQUE']]);
});

function makeRepo(name, files) {
  const repo = join(temp, name);
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  const workspace = join(temp, `${name}-ws`);
  mkdirSync(workspace);
  const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(),
    languages: ['csharp', 'typescript', 'javascript'] }], contracts: [] };
  return { git, config, snapshot: () => createLocalWorktreeSnapshot(config, join(workspace, 'snapshot.json')) };
}

test('HOTFIX-014 pilot transport: reason counted privately, downstream stops compactly, sibling chain continues', async () => {
  const { git, config, snapshot } = makeRepo('pilot', {
    '.gitignore': 'bin/\nobj/\nnode_modules/\n',
    'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    'Api/Controllers/AccountsController.cs': 'using Microsoft.AspNetCore.Mvc; [Route("api/accounts")] public class AccountsController : ControllerBase { readonly AccountService service = new AccountService(new AccountRepository()); [HttpGet] public object Get(){ return service.Load(); } }',
    'Api/Services/AccountService.cs': 'public interface IAccountRepository { object Read(); } public class AccountRepository : IAccountRepository { public object Read(){ return 1; } } public class AccountService { readonly IAccountRepository repository; public AccountService(IAccountRepository repository){ this.repository = repository; } public object Load(){ return repository.Read(); } }',
    'Api/Controllers/OrdersController.cs': 'using Microsoft.AspNetCore.Mvc; [Route("api/orders")] public class OrdersController : ControllerBase { readonly OrderService service = new OrderService(new OrderFinder()); [HttpGet] public object Get(){ return service.Place(); } }',
    'Api/Services/OrderService.cs': `public sealed class ${MARKER} { } public interface IOrderFinder { int Find<T>(bool flag); } public class OrderFinder : IOrderFinder { public int Find<T>(bool flag){ return 1; } } public class OrderService { readonly IOrderFinder finder; public OrderService(IOrderFinder finder){ this.finder = finder; } public object Place(){ return finder.Find<${MARKER}>(true); } }`,
    'web/src/Accounts.jsx': 'export function Accounts(){\n const load = () => fetch("/api/accounts", {method: "GET"});\n return <button onClick={load}>Accounts</button>;\n}',
    'web/src/Orders.jsx': 'export function Orders(){\n const load = () => fetch("/api/orders", {method: "GET"});\n return <button onClick={load}>Orders</button>;\n}'
  });
  const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all');
  const input = { config, localSnapshot: snapshot(),
    adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter()]),
    verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]) };
  const workspace = await runMultiRepoWorkspaceContract(input);
  const child = workspace.children.find(item => item.languageId === 'csharp').result;
  assert.equal(child.analysisMetadata.rejectionsByReason[UNSUPPORTED], 1);
  const record = child.unverifiedCandidates.find(item => item.reasonCode === UNSUPPORTED);
  assert.deepEqual(Object.keys(record).sort(), ['candidateKey', 'candidateType', 'from', 'kind', 'reasonCode', 'verificationState']);
  assert.equal(record.verificationState, 'UNVERIFIED');
  assert.equal(JSON.stringify(child.unverifiedCandidates).includes(MARKER), false);
  assert.equal(child.ir.edges.some(edge => edge.kind === 'calls' && /OrderFinder/u.test(edge.to)), false);
  if (child.ir.edges.some(edge => edge.kind === 'calls' && /OrderFinder/u.test(edge.to))) wrongConfirmed += 1;

  const bridge = await runCrossRepoOpenApiBridge({ ...input, workspaceResult: workspace });
  const graphFor = path => bridge.interactionGraphs.find(item => item.nodes[2].pathname === path);
  const orders = graphFor('/api/orders');
  assert.equal(orders.level, 'TRACE_STOPPED');
  assert.equal(orders.stopReason, 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED', 'compact public stop, not the internal reason');
  assert.deepEqual(orders.nodes.map(item => item.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE']);
  assert.equal(orders.nodes[4].name, 'OrderService.Place', 'stops exactly at the node whose outgoing call is unsupported');
  assert.equal(JSON.stringify(orders).includes('OrderFinder'), false, 'never skips over the unsupported edge');
  assert.equal(JSON.stringify(bridge).includes(UNSUPPORTED), false, 'internal reason stays in child diagnostics');
  assert.equal(JSON.stringify(bridge).includes(MARKER), false);

  const accounts = graphFor('/api/accounts');
  assert.deepEqual(accounts.nodes.map(item => item.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
  assert.deepEqual(accounts.nodes.slice(4).map(item => item.name), ['AccountService.Load', 'AccountRepository.Read']);
  assert.ok(accounts.edges.every(edge => edge.verificationState === 'CONFIRMED'));
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore, 'customer repository read-only');
});
