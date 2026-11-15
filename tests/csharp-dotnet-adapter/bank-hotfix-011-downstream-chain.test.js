import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createLanguageAdapterRegistry,
  createLanguageAnalysisContext,
  createLanguageVerifierRegistry,
  runLanguageAdapter
} from '../../packages/language-adapter-sdk/src/index.js';
import {
  createCsharpAdapter,
  createCsharpVerifier,
  disposeSharedWorker
} from '../../packages/csharp-dotnet-adapter/src/index.js';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
const contextRoots = [];
import { runOneShot } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { packageClosureForContext } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';

const COMMIT = '1'.repeat(40);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function contextFor(sources) {
  const sourceFiles = Object.keys(sources).filter(file => /\.cs$/iu.test(file)).sort((a, b) => a.localeCompare(b, 'en'));
  const projectFiles = Object.keys(sources).filter(file => /\.csproj$/iu.test(file)).sort((a, b) => a.localeCompare(b, 'en'));
  let root = '.';
  if (projectFiles.length) {
    root = mkdtempSync(join(tmpdir(), 'trace-hotfix011-context-')); contextRoots.push(root);
    for (const [path, content] of Object.entries(sources)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
  }
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { sourceFiles, ...(projectFiles.length ? { projectFiles, repositoryRoot: root } : {}) },
    readSource: async file => Buffer.from(sources[file], 'utf8')
  });
}

function bindEndpoints(candidate, candidates) {
  const byKey = new Map(candidates.map(item => [item.candidateKey, item]));
  return { ...candidate, endpoints: { from: byKey.get(candidate.from), to: byKey.get(candidate.to) } };
}

async function analyzeAndVerify(sources) {
  const context = contextFor(sources);
  const adapter = createCsharpAdapter();
  const verifier = createCsharpVerifier();
  const { candidates } = await adapter.analyze(context);
  const relation = candidates.find(item => item.relationKind === 'calls' &&
    item.endpoints === undefined &&
    candidates.find(node => node.candidateKey === item.from)?.canonicalSymbol ===
      'Bank.Presentation.Controllers.Api.AccountHistoryController.History' &&
    candidates.find(node => node.candidateKey === item.to)?.canonicalSymbol ===
      'Bank.Presentation.Services.AccountHistoryService.Load');
  assert.ok(relation, 'analyzer must emit the exact controller -> service candidate');
  const claim = bindEndpoints(relation, candidates);
  const decision = await verifier.verifyClaim({ claim }, context);
  return { candidates, claim, decision };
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

function callFrom(result, caller) {
  const byKey = new Map(result.candidates.map(item => [item.candidateKey, item]));
  return result.candidates.filter(item => item.relationKind === 'calls' && byKey.get(item.from)?.canonicalSymbol === caller)
    .map(item => ({ relation: item, target: byKey.get(item.to) }));
}

after(() => { disposeSharedWorker(); for (const root of contextRoots) rmSync(root, { recursive: true, force: true }); });

test('HOTFIX-011 INFRA-001: long exact candidate keys remain canonical across analyzer and verifier', async () => {
  const sources = {
    'Presentation/Controllers/Api/AccountHistoryController.cs': `using Microsoft.AspNetCore.Mvc;
using Bank.Presentation.Services;
namespace Bank.Presentation.Controllers.Api;
[ApiController]
[Route("api/accounts/history")]
public class AccountHistoryController : ControllerBase
{
    private readonly AccountHistoryService service = new AccountHistoryService();
    [HttpGet]
    public IActionResult History()
    {
        return Ok(service.Load());
    }
}`,
    'Presentation/Services/AccountHistoryService.cs': `namespace Bank.Presentation.Services;
public class AccountHistoryService
{
    private readonly Bank.Presentation.Data.AccountHistoryRepository repository = new Bank.Presentation.Data.AccountHistoryRepository();
    public object Load()
    {
        return repository.ReadHistory();
    }
}`,
    'Presentation/Data/AccountHistoryRepository.cs': `namespace Bank.Presentation.Data;
public class AccountHistoryRepository
{
    public object ReadHistory() => new Bank.Presentation.Entities.AccountTransaction();
}`,
    'Presentation/Entities/AccountTransaction.cs': `namespace Bank.Presentation.Entities;
public class AccountTransaction { public long Id { get; set; } }
`
  };

  const { candidates, claim, decision } = await analyzeAndVerify(sources);
  assert.equal(claim.endpoints.from.canonicalSymbol, 'Bank.Presentation.Controllers.Api.AccountHistoryController.History');
  assert.equal(claim.endpoints.to.canonicalSymbol, 'Bank.Presentation.Services.AccountHistoryService.Load');
  assert.deepEqual(claim.evidence[0].sourceAnchor,
    { file: 'Presentation/Controllers/Api/AccountHistoryController.cs', line: 12, column: 18,
      sourceSha256: sha256(Buffer.from(sources['Presentation/Controllers/Api/AccountHistoryController.cs'], 'utf8')), commitHash: COMMIT });
  assert.ok(candidates.every(candidate => candidate.candidateKey.length <= 256), 'all candidate keys stay within the SDK bound');
  assert.deepEqual(decision, {
    verified: true,
    evidence: {
      verifier: 'trace.csharp-semantic-verifier',
      relationKind: 'calls',
      established: claim.candidateKey
    }
  });

  const wrapperFiles = [claim.endpoints.from.sourceAnchor.file, claim.endpoints.to.sourceAnchor.file]
    .map(path => ({ path, content: sources[path] }));
  const completeCompilationFiles = Object.entries(sources).map(([path, content]) => ({ path, content }));
  const expected = {
    verified: true,
    evidence: {
      verifier: 'trace.csharp-semantic-verifier',
      relationKind: 'calls',
      established: claim.candidateKey
    }
  };
  assert.deepEqual(runOneShot('verify_relation', { claim, files: wrapperFiles }), expected);
  assert.deepEqual(runOneShot('verify_relation', { claim, files: completeCompilationFiles }), expected);
});

test('HOTFIX-011 unique interface implementation resolves to its exact concrete method', async () => {
  const sources = {
    'App/Chain.cs': `namespace App;
public interface IService { int Run(int value); }
public sealed class Service : IService { public int Run(int value) => value; }
public sealed class Caller
{
    private readonly IService service;
    public Caller(IService service) { this.service = service; }
    public int Execute() => service.Run(1);
}`
  };
  const result = await runVerified(sources);
  const calls = callFrom(result, 'App.Caller.Execute');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target.canonicalSymbol, 'App.Service.Run');
  assert.equal(calls[0].relation.evidence[0].proof, 'AST_INTERFACE_DISPATCH_UNIQUE');
});

test('HOTFIX-011 multiple implementations without registration stay unverified', async () => {
  const sources = {
    'App/Chain.cs': `namespace App;
public interface IService { int Run(); }
public sealed class ServiceA : IService { public int Run() => 1; }
public sealed class ServiceB : IService { public int Run() => 2; }
public sealed class Caller
{
    private readonly IService service;
    public Caller(IService service) { this.service = service; }
    public int Execute() => service.Run();
}`
  };
  const result = await runVerified(sources);
  assert.equal(callFrom(result, 'App.Caller.Execute').length, 0);
  assert.equal(result.analysisMetadata.rejections.length, 1);
  assert.equal(result.analysisMetadata.rejections[0].reasonCode, 'INTERFACE_IMPLEMENTATION_NOT_UNIQUE');
});

test('HOTFIX-011 exact trusted DI registration selects one implementation', async () => {
  const sources = {
    'App/Chain.cs': `using Microsoft.Extensions.DependencyInjection;
namespace App;
public interface IService { int Run(); }
public sealed class ServiceA : IService { public int Run() => 1; }
public sealed class ServiceB : IService { public int Run() => 2; }
public sealed class Caller
{
    private readonly IService service;
    public Caller(IService service) { this.service = service; }
    public int Execute() => service.Run();
}
public static class Composition
{
    public static void Configure(IServiceCollection services) => services.AddScoped<IService, ServiceA>();
}`
  };
  const result = await runVerified(sources);
  const calls = callFrom(result, 'App.Caller.Execute');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target.canonicalSymbol, 'App.ServiceA.Run');
  assert.equal(calls[0].relation.evidence[0].proof, 'AST_INTERFACE_DISPATCH_DI');
});

test('HOTFIX-011 multiple trusted DI registrations stay ambiguous', async () => {
  const sources = {
    'App/Chain.cs': `using Microsoft.Extensions.DependencyInjection;
namespace App;
public interface IService { int Run(); }
public sealed class ServiceA : IService { public int Run() => 1; }
public sealed class ServiceB : IService { public int Run() => 2; }
public sealed class Caller
{
    private readonly IService service;
    public Caller(IService service) { this.service = service; }
    public int Execute() => service.Run();
}
public static class Composition
{
    public static void Configure(IServiceCollection services)
    {
        services.AddScoped<IService, ServiceA>();
        services.AddScoped<IService, ServiceB>();
    }
}`
  };
  const result = await runVerified(sources);
  assert.equal(callFrom(result, 'App.Caller.Execute').length, 0);
  assert.equal(result.analysisMetadata.rejections[0].reasonCode, 'DI_REGISTRATION_AMBIGUOUS');
});

test('HOTFIX-011 ambiguous injected repository stops at the service boundary', async () => {
  const sources = {
    'App/Chain.cs': `namespace App;
public interface IRepository { int Read(); }
public sealed class RepositoryA : IRepository { public int Read() => 1; }
public sealed class RepositoryB : IRepository { public int Read() => 2; }
public sealed class Service
{
    private readonly IRepository repository;
    public Service(IRepository repository) { this.repository = repository; }
    public int Execute() => repository.Read();
}`
  };
  const result = await runVerified(sources);
  assert.equal(callFrom(result, 'App.Service.Execute').length, 0);
  assert.ok(result.analysisMetadata.rejections.some(item => item.reasonCode === 'INTERFACE_IMPLEMENTATION_NOT_UNIQUE'));
});

test('HOTFIX-011 overload, explicit implementation, generic closure and same-name collision remain exact', async () => {
  const sources = {
    'App/Chain.cs': `namespace App;
public sealed class Account {}
public interface IRepository<T> { T Read(string id); T Read(int id); }
public sealed class Repository<T> : IRepository<T>
{
    T IRepository<T>.Read(string id) => default(T);
    public T Read(int id) => default(T);
}
public sealed class Caller
{
    private readonly IRepository<Account> repository;
    public Caller(IRepository<Account> repository) { this.repository = repository; }
    public Account Execute() => repository.Read("exact");
}`,
    'Other/Collision.cs': `namespace Other;
public sealed class Repository<T> { public T Read(string id) => default(T); }
`
  };
  const diagnosticContext = contextFor(sources);
  const diagnosticRaw = await createCsharpAdapter().analyze(diagnosticContext);
  const diagnosticVerifier = createCsharpVerifier();
  const verifiedNodes = new Map();
  for (const candidate of diagnosticRaw.candidates.filter(item => item.candidateType === 'NODE')) {
    const decision = await diagnosticVerifier.verifyClaim({ claim: candidate }, diagnosticContext);
    assert.equal(decision.verified, true, JSON.stringify({ nodeKind: candidate.nodeKind, canonicalSymbol: candidate.canonicalSymbol,
      sourceAnchor: candidate.sourceAnchor }));
    verifiedNodes.set(candidate.candidateKey, candidate);
  }
  for (const candidate of diagnosticRaw.candidates.filter(item => item.candidateType === 'RELATION')) {
    const claim = { ...candidate, endpoints: { from: verifiedNodes.get(candidate.from), to: verifiedNodes.get(candidate.to) } };
    const decision = await diagnosticVerifier.verifyClaim({ claim }, diagnosticContext);
    assert.equal(decision.verified, true, JSON.stringify({ relationKind: candidate.relationKind,
      from: claim.endpoints.from?.canonicalSymbol, to: claim.endpoints.to?.canonicalSymbol,
      sourceAnchor: candidate.evidence[0].sourceAnchor, proof: candidate.evidence[0].proof }));
  }
  const result = await runVerified(sources);
  const calls = callFrom(result, 'App.Caller.Execute');
  assert.equal(calls.length, 1);
  assert.match(calls[0].target.canonicalSymbol, /^App\.Repository<T>\./u);
  assert.equal(calls[0].target.sourceAnchor.line, 6, 'the explicit string overload declaration is selected');
  assert.equal(calls[0].target.sourceAnchor.file, 'App/Chain.cs');
});

test('HOTFIX-011 cross-project DI dispatch requires exact project references', async () => {
  const project = references => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup>${references.map(path =>
    `<ProjectReference Include="${path}" />`).join('')}</ItemGroup></Project>`;
  const sources = {
    'Web/Web.csproj': project(['../App/App.csproj', '../DataAccess/DataAccess.csproj']),
    'App/App.csproj': project(['../Entities/Entities.csproj']),
    'DataAccess/DataAccess.csproj': project(['../App/App.csproj', '../Entities/Entities.csproj']),
    'Entities/Entities.csproj': project([]),
    'App/Services.cs': `namespace Bank.App;
public interface IService { object Execute(); }
public interface IRepository { object Read(); }
public sealed class Service : IService
{
    private readonly IRepository repository;
    public Service(IRepository repository) { this.repository = repository; }
    public object Execute() => repository.Read();
}`,
    'DataAccess/Repository.cs': `namespace Bank.DataAccess;
public sealed class Repository : Bank.App.IRepository
{
    public object Read() => new Bank.Entities.Account();
}`,
    'Entities/Account.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Bank.Entities;
[Table("AccountTransactions", Schema = "ledger")]
public sealed class Account { }
public sealed class ConventionOnlyEntity { }
`,
    'Web/Controller.cs': `using Microsoft.Extensions.DependencyInjection;
namespace Bank.Web;
public sealed class Controller
{
    private readonly Bank.App.IService service;
    public Controller(Bank.App.IService service) { this.service = service; }
    public object Action() => service.Execute();
}
public static class Composition
{
    public static void Configure(IServiceCollection services)
    {
        services.AddScoped<Bank.App.IService, Bank.App.Service>();
        services.AddScoped<Bank.App.IRepository, Bank.DataAccess.Repository>();
    }
}`,
    'Unrelated/Collision.csproj': project([]),
    'Unrelated/Collision.cs': `namespace Unrelated; public sealed class Repository { public object Read() => null; }`
  };
  const rawProjectResult = await createCsharpAdapter().analyze(contextFor(sources));
  assert.doesNotMatch(JSON.stringify(rawProjectResult.metadata), /undefined/u);
  for (const rejection of rawProjectResult.metadata.rejections) {
    assert.ok(Object.values(rejection).every(value => value !== undefined), JSON.stringify(rejection));
  }
  const result = await runVerified(sources);
  const controllerCalls = callFrom(result, 'Bank.Web.Controller.Action');
  assert.equal(controllerCalls.length, 1, JSON.stringify(result.analysisMetadata.rejections.map(r => ({ kind: r.kind, reason: r.reasonCode }))));
  assert.equal(controllerCalls[0].target.canonicalSymbol, 'Bank.App.Service.Execute');
  assert.equal(controllerCalls[0].relation.metadata.projectProof, 'DI_COMPOSITION_PROJECT_REFERENCE');
  const serviceCalls = callFrom(result, 'Bank.App.Service.Execute');
  assert.equal(serviceCalls.length, 1);
  assert.equal(serviceCalls[0].target.canonicalSymbol, 'Bank.DataAccess.Repository.Read');
  assert.equal(serviceCalls[0].relation.metadata.projectProof, 'DI_COMPOSITION_PROJECT_REFERENCE');
  const entity = result.candidates.find(item => item.nodeKind === 'data_entity' && item.canonicalSymbol === 'Bank.Entities.Account');
  const table = result.candidates.find(item => item.nodeKind === 'data_table' && item.canonicalSymbol === 'ledger.AccountTransactions');
  assert.ok(entity);
  assert.ok(table);
  const repositoryCallable = result.candidates.find(item => item.nodeKind === 'callable' && item.canonicalSymbol === 'Bank.DataAccess.Repository.Read');
  const reads = result.candidates.find(item => item.relationKind === 'reads' && item.from === repositoryCallable.candidateKey && item.to === entity.candidateKey);
  const maps = result.candidates.find(item => item.relationKind === 'maps_to' && item.from === entity.candidateKey && item.to === table.candidateKey);
  // V12-PREBANK-001: `new Account()` is object construction, not data access.
  assert.equal(reads, undefined);
  assert.ok(result.analysisMetadata.rejections.some(item => item.kind === 'reads' &&
    item.from === repositoryCallable.candidateKey && item.reasonCode === 'REPOSITORY_ENTITY_UNRESOLVED'));
  assert.equal(maps.evidence[0].proof, 'TRUSTED_TABLE_ATTRIBUTE');
  assert.equal(result.candidates.some(item => item.nodeKind === 'data_entity' && item.canonicalSymbol.endsWith('ConventionOnlyEntity')), false);

  // A8 composition scope: a broken, disconnected project cannot erase this
  // proven DI chain or acquire a claim of its own.
  const unrelatedError = { ...sources, 'Unrelated/Collision.cs': 'public class Broken { MissingType value; }' };
  const isolated = await runVerified(unrelatedError);
  assert.equal(callFrom(isolated, 'Bank.Web.Controller.Action').length, 1);
  assert.equal(callFrom(isolated, 'Bank.App.Service.Execute').length, 1);

  // Two proven composition authorities remain ambiguous. The source-only
  // component must include both, rather than choosing a convenient root.
  const competing = { ...sources,
    'Alternative/Alternative.csproj': project(['../App/App.csproj', '../DataAccess/DataAccess.csproj']),
    'Alternative/Composition.cs': `using Microsoft.Extensions.DependencyInjection;
public static class AlternativeComposition {
  public static void Configure(IServiceCollection services) {
    services.AddScoped<Bank.App.IRepository, Bank.DataAccess.Repository>();
  }
}` };
  const ambiguous = await runVerified(competing);
  assert.equal(callFrom(ambiguous, 'Bank.App.Service.Execute').length, 0);
  assert.ok(ambiguous.analysisMetadata.rejections.some(item => item.reasonCode === 'DI_REGISTRATION_AMBIGUOUS'));
  const oldServiceCall = serviceCalls[0].relation;
  const oldNodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  const competingContext = contextFor(competing);
  const currentClosure = await packageClosureForContext(competingContext);
  disposeSharedWorker();
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: { ...oldServiceCall,
    metadata: { ...oldServiceCall.metadata, packageClosureSha256: currentClosure.sha256 },
    endpoints: { from: oldNodes.get(oldServiceCall.from), to: oldNodes.get(oldServiceCall.to) } }
  }, competingContext)).verified, false, 'fresh verifier rejects current-hash single-composition claim');

  const missingReference = { ...sources, 'Web/Web.csproj': project(['../App/App.csproj']) };
  const rejected = await runVerified(missingReference);
  assert.equal(callFrom(rejected, 'Bank.App.Service.Execute').length, 0);
  assert.ok(rejected.analysisMetadata.rejections.some(item => item.reasonCode === 'CSHARP_SEMANTIC_CLOSURE_UNVERIFIED')); // The actual source reference graph now reports the missing dependency before provenance binding.
});

test('HOTFIX-011 exact static ADO.NET SQL proves only its literal table target', async () => {
  const sources = {
    'DataAccess/Repository.cs': `using System.Data.Common;
namespace Bank.DataAccess;
public sealed class Repository
{
    public object Read(DbCommand command)
    {
        const string sql = "SELECT Id FROM [ledger].[AccountTransactions] WHERE Id = @id";
        command.CommandText = sql;
        return null;
    }
}`
  };
  const result = await runVerified(sources);
  const repository = result.candidates.find(item => item.nodeKind === 'callable' && item.canonicalSymbol === 'Bank.DataAccess.Repository.Read');
  const table = result.candidates.find(item => item.nodeKind === 'data_table' && item.canonicalSymbol === 'ledger.AccountTransactions');
  assert.ok(repository);
  assert.ok(table);
  assert.equal(table.metadata.authority, 'STATIC_SQL');
  const reads = result.candidates.find(item => item.relationKind === 'reads' && item.from === repository.candidateKey && item.to === table.candidateKey);
  assert.equal(reads.evidence[0].proof, 'TRUSTED_ADONET_STATIC_SQL');
});

test('HOTFIX-011 dynamic ADO.NET table expression remains unverified', async () => {
  const sources = {
    'DataAccess/Repository.cs': `using System.Data.Common;
namespace Bank.DataAccess;
public sealed class Repository
{
    public object Read(DbCommand command, string table)
    {
        command.CommandText = "SELECT Id FROM " + table;
        return null;
    }
}`
  };
  const result = await runVerified(sources);
  assert.equal(result.candidates.some(item => item.nodeKind === 'data_table'), false);
  assert.equal(result.candidates.some(item => item.relationKind === 'reads'), false);
  assert.ok(result.analysisMetadata.rejections.some(item => item.reasonCode === 'DYNAMIC_SQL_UNVERIFIED'));
});

test('HOTFIX-011 exact returned source type without mapping stops as unresolved entity', async () => {
  const sources = {
    'DataAccess/Repository.cs': `namespace Bank.DataAccess;
public sealed class UnmappedAccount { }
public sealed class Repository
{
    public UnmappedAccount Read() => new UnmappedAccount();
}`
  };
  const result = await runVerified(sources);
  assert.equal(result.candidates.some(item => item.nodeKind === 'data_entity' || item.nodeKind === 'data_table'), false);
  assert.ok(result.analysisMetadata.rejections.some(item => item.reasonCode === 'REPOSITORY_ENTITY_UNRESOLVED'));
});

test('HOTFIX-011 source-defined EF-shaped types are never treated as framework authority', async () => {
  const sources = {
    'DataAccess/FakeEf.cs': `namespace Microsoft.EntityFrameworkCore { public class DbSet<T> { } public class DbContext { public DbSet<T> Set<T>() => null; } }
namespace Bank.Entities { public sealed class Account { } }
namespace Bank.DataAccess {
public sealed class Context : Microsoft.EntityFrameworkCore.DbContext
{
    public Microsoft.EntityFrameworkCore.DbSet<Bank.Entities.Account> Accounts { get; } = null;
}
public sealed class Repository
{
    private readonly Context context = new Context();
    public object Read() => context.Accounts;
} }`
  };
  const result = await runVerified(sources);
  assert.equal(result.candidates.some(item => item.nodeKind === 'data_entity' || item.nodeKind === 'data_table'), false);
  assert.equal(result.candidates.some(item => item.relationKind === 'reads'), false);
});

const OBJECT_CREATION_SOURCES = {
  'Entities/Account.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Bank.Entities;
[Table("AccountTransactions", Schema = "ledger")]
public sealed class Account { }
`,
  'DataAccess/Repository.cs': `namespace Bank.DataAccess;
public sealed class Repository
{
    public Bank.Entities.Account Read() => new Bank.Entities.Account();
}`
};

test('HOTFIX-011 V12-PREBANK-001: new Entity() object construction is never Repository -> Entity evidence', async () => {
  const result = await runVerified(OBJECT_CREATION_SOURCES);
  const repository = result.candidates.find(item => item.nodeKind === 'callable' && item.canonicalSymbol === 'Bank.DataAccess.Repository.Read');
  assert.ok(repository);
  assert.equal(result.candidates.some(item => item.relationKind === 'reads'), false);
  assert.equal(JSON.stringify(result).includes('AST_OBJECT_CREATION_ENTITY'), false);
  assert.ok(result.analysisMetadata.rejections.some(item => item.kind === 'reads' &&
    item.from === repository.candidateKey && item.reasonCode === 'REPOSITORY_ENTITY_UNRESOLVED'));
});

test('HOTFIX-011 V12-PREBANK-001: verifier rejects a forged object-construction reads claim', async () => {
  const context = contextFor(OBJECT_CREATION_SOURCES);
  const { candidates } = await createCsharpAdapter().analyze(context);
  const repository = candidates.find(item => item.nodeKind === 'callable' && item.canonicalSymbol === 'Bank.DataAccess.Repository.Read');
  const entity = candidates.find(item => item.nodeKind === 'data_entity' && item.canonicalSymbol === 'Bank.Entities.Account');
  const template = candidates.find(item => item.relationKind === 'maps_to' && item.from === entity?.candidateKey);
  assert.ok(repository && entity && template);
  const line = 4;
  const column = OBJECT_CREATION_SOURCES['DataAccess/Repository.cs'].split('\n')[3].indexOf('new ');
  const anchor = { ...repository.sourceAnchor, line, column };
  const candidateKey = `reads:${repository.candidateKey}:${entity.candidateKey}:${line}:${column}`;
  const forged = {
    ...template, candidateKey, relationKind: 'reads', from: repository.candidateKey, to: entity.candidateKey,
    evidence: [{ ...template.evidence[0], sourceAnchor: anchor, proof: 'AST_OBJECT_CREATION_ENTITY' }]
  };
  const decision = await createCsharpVerifier().verifyClaim({ claim: bindEndpoints(forged, candidates) }, context);
  assert.equal(decision.verified, false);
});

test('HOTFIX-011 V12-PREBANK-002: source-defined Set<T>() and ToTable(...) lookalikes are never EF authority', async () => {
  const sources = {
    'DataAccess/FakeEf.cs': `namespace Microsoft.EntityFrameworkCore
{
    public class DbSet<T> { }
    public class DbContext { public DbSet<T> Set<T>() => null; }
    public class ModelBuilder { public Metadata.Builders.EntityTypeBuilder<T> Entity<T>() => null; }
    public static class RelationalEntityTypeBuilderExtensions
    {
        public static Metadata.Builders.EntityTypeBuilder<T> ToTable<T>(this Metadata.Builders.EntityTypeBuilder<T> builder, string name, string schema) => builder;
    }
}
namespace Microsoft.EntityFrameworkCore.Metadata.Builders { public class EntityTypeBuilder<T> { } }
namespace Bank.Entities { public sealed class Account { } }
namespace Bank.DataAccess {
using Microsoft.EntityFrameworkCore;
public sealed class Context : DbContext
{
    public void Configure(ModelBuilder modelBuilder) => modelBuilder.Entity<Bank.Entities.Account>().ToTable("AccountTransactions", "ledger");
}
public sealed class Repository
{
    private readonly Context context = new Context();
    public object Read() => context.Set<Bank.Entities.Account>();
} }`
  };
  const result = await runVerified(sources);
  assert.equal(result.candidates.some(item => item.nodeKind === 'data_entity' || item.nodeKind === 'data_table'), false);
  assert.equal(result.candidates.some(item => item.relationKind === 'reads' || item.relationKind === 'maps_to'), false);
  assert.equal(JSON.stringify(result).includes('TRUSTED_EF_CORE'), false);
});
