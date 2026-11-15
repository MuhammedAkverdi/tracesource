import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { compareShadowOutputs } from '../scripts/m3-shadow-compare.mjs';
import {
  CLOSURE_BLOCKER_CODES,
  GraphAssembler,
  PromotionEngine,
  computeEffectClosure,
  computeShadowDiff,
  dataFacts,
  evaluateClaim,
  evaluateEdge,
  hashEvidenceGraph,
  httpFacts,
  legacyCaseToFacts,
  nativeUijsShadowPolicy,
  toConfMapV1
} from '../packages/evidence-graph/index.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONF_MAP_CLI = join(REPO_ROOT, 'scripts/conf-map.mjs');
const TWIN_ROOT = join(REPO_ROOT, 'tests/bank-twin-v3');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const webCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><PackageReference Include="Refit" Version="8.0.0"/><PackageReference Include="Refit.HttpClientFactory" Version="8.0.0"/></ItemGroup>
</Project>`;

const apiCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
</Project>`;

function buildRefitWorkspace({
  webProgramSetup = `builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(client => {
    var baseUrl = builder.Configuration["BankApi:BaseUrl"] ?? "http://127.0.0.1:5188";
    client.BaseAddress = new System.Uri(baseUrl);
  });`,
  webAppsettings = JSON.stringify({ BankApi: { BaseUrl: 'http://127.0.0.1:5188' } }),
  webEnvAppsettings = null,
  refitRoute = '/api/accounts/{id}',
  includeApiController = true,
  includeRepository = false,
  repoFields = '',
  repoBody = 'return await Task.FromResult<object?>(id);',
  extraApiSetup = '',
  extraApiCode = ''
} = {}) {
  const files = new Map([
    ['Bank.Web/Bank.Web.csproj', webCsproj],
    [
      'Bank.Web/Program.cs',
      `using Bank.Web.Services; using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${webProgramSetup}
var app = builder.Build();
app.UseStaticFiles();
app.UseRouting();
app.MapControllers();
app.Run();`
    ],
    ['Bank.Web/appsettings.json', webAppsettings],
    ['Bank.Web/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    [
      'Bank.Web/Views/Accounts/Index.cshtml',
      `<button id="btn-load" type="button" onclick="fetch('/accounts/detail/1')">Load</button>`
    ],
    [
      'Bank.Web/Services/IBankApi.cs',
      `using System.Threading.Tasks; using Refit;
namespace Bank.Web.Services;
public interface IBankApi {
  [Get("${refitRoute}")]
  Task<object> GetAccountByIdAsync(int id);
}`
    ],
    [
      'Bank.Web/Controllers/AccountsController.cs',
      `using System.Threading.Tasks; using Bank.Web.Services; using Microsoft.AspNetCore.Mvc;
namespace Bank.Web.Controllers;
[Route("accounts")]
public class AccountsController : Controller {
  private readonly IBankApi _api;
  public AccountsController(IBankApi api) { _api = api; }
  [HttpGet("")]
  public IActionResult Index() => View();
  [HttpGet("detail/{id:int}")]
  public async Task<IActionResult> Detail(int id) {
    var data = await _api.GetAccountByIdAsync(id);
    return Ok(data);
  }
}`
    ],
    ['Bank.Api/Bank.Api.csproj', apiCsproj],
    [
      'Bank.Api/Program.cs',
      `using Bank.Api.Services;${includeRepository ? ' using Bank.Api.Repositories;' : ''}
var builder = WebApplication.CreateBuilder(args);
${extraApiSetup}
${includeRepository ? 'builder.Services.AddScoped<IAccountRepository, AccountRepository>();' : ''}
builder.Services.AddScoped<IAccountService, AccountService>();
builder.Services.AddControllers();
var app = builder.Build();
app.UseRouting();
app.MapControllers();
app.Run();`
    ],
    [
      'Bank.Api/Services/AccountService.cs',
      includeRepository
        ? `using System.Threading.Tasks; using Bank.Api.Repositories;
namespace Bank.Api.Services;
public interface IAccountService { Task<object?> GetAccountByIdAsync(int id); }
public class AccountService : IAccountService {
  private readonly IAccountRepository _repo;
  public AccountService(IAccountRepository repo) { _repo = repo; }
  public Task<object?> GetAccountByIdAsync(int id) => _repo.GetByIdAsync(id);
}`
        : `using System.Threading.Tasks;
namespace Bank.Api.Services;
public interface IAccountService { Task<object?> GetAccountByIdAsync(int id); }
public class AccountService : IAccountService {
  public Task<object?> GetAccountByIdAsync(int id) => Task.FromResult<object?>(id);
}`
    ]
  ]);
  if (includeRepository) {
    files.set(
      'Bank.Api/Repositories/AccountRepository.cs',
      `using System.Data; using System.Linq; using System.Threading.Tasks;
namespace Bank.Api.Repositories;
public interface IAccountRepository { Task<object?> GetByIdAsync(int id); }
public class AccountRepository : IAccountRepository {
  ${repoFields}
  public async Task<object?> GetByIdAsync(int id) {
    ${repoBody}
  }
}
${extraApiCode}`
    );
  }

  if (webEnvAppsettings !== null) {
    files.set('Bank.Web/appsettings.Production.json', webEnvAppsettings);
  }
  if (includeApiController) {
    files.set(
      'Bank.Api/Controllers/AccountsApiController.cs',
      `using System.Threading.Tasks; using Bank.Api.Services; using Microsoft.AspNetCore.Mvc;
namespace Bank.Api.Controllers;
[ApiController]
[Route("api/accounts")]
public class AccountsApiController : ControllerBase {
  private readonly IAccountService _service;
  public AccountsApiController(IAccountService service) { _service = service; }
  [HttpGet("{id:int}")]
  public async Task<IActionResult> GetById(int id) {
    var item = await _service.GetAccountByIdAsync(id);
    return Ok(item);
  }
}`
    );
  }
  return files;
}

function runShadowEvaluation(
  sources,
  interaction = { id: 'M312-CASE', page: '/accounts', selector: '#btn-load', interaction: 'click' }
) {
  let diAnalysis;
  const httpAnalysis = [];
  const dataAnalysis = [];
  const renderAnalysis = [];
  const uijsAnalysis = [];
  const metadata = { types: [], assemblies: [], semanticBinaries: [], warnings: [] };
  const mapper = createConfidenceMapper(sources, {
    semantic: true,
    efModel: null,
    metadata,
    onCatalog: (c) => {
      diAnalysis = c;
    },
    onUijsAnalysis: (r) => uijsAnalysis.push(r),
    onRenderAnalysis: (r) => renderAnalysis.push(r),
    onHttpAnalysis: (r) => httpAnalysis.push(r),
    onDataAnalysis: (r) => dataAnalysis.push(r)
  });
  const legacy = mapper(interaction);
  const sourceFiles = [...sources.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, text]) => ({
      file,
      sha256: sha256(text)
    }));
  const snapshot = {
    snapshotHash: sha256(JSON.stringify(sourceFiles)),
    sourceFiles,
    projectIds: ['Bank.Web', 'Bank.Api']
  };
  const facts = legacyCaseToFacts(snapshot, legacy, {
    nativeDi: true,
    diAnalysis,
    nativeHttp: true,
    httpAnalysis,
    nativeData: true,
    dataAnalysis,
    nativeRender: true,
    renderAnalysis,
    nativeUijs: true,
    uijsAnalysis
  });
  const policy = nativeUijsShadowPolicy(facts, legacy);
  const graph = GraphAssembler.ingest(facts, { snapshotHash: snapshot.snapshotHash });
  const rootNodeId = facts.find(
    (f) => f.type === 'NODE' && f.node.attributes?.legacyLinkIndex === 0
  ).node.id;
  const promotion = PromotionEngine.evaluate(interaction.id, rootNodeId, graph, policy);
  const projected = toConfMapV1(promotion, graph);
  const diff = computeShadowDiff(snapshot, legacy, promotion, projected, { graph, policy });
  return {
    snapshot,
    legacy,
    facts,
    graph,
    policy,
    promotion,
    projected,
    diff,
    diAnalysis,
    httpAnalysis,
    dataAnalysis,
    renderAnalysis,
    uijsAnalysis
  };
}

test('M3-12 Positive: config-backed Refit BaseAddress + default-schema EF TABLE closes terminal and reaches native green (>=0.90, reviewRequired=false)', () => {
  const sources = buildRefitWorkspace();
  const res = runShadowEvaluation(sources);

  const refitRow = res.httpAnalysis.find((r) => r.family === 'REFIT');
  assert.ok(refitRow, 'REFIT analysis row exported');
  assert.equal(refitRow.request.origin, 'http://127.0.0.1:5188');
  assert.equal(refitRow.request.sourceBaseAddress, true);
  assert.equal(refitRow.request.typedRegistrationUncertain, false);
  assert.deepEqual(
    refitRow.origins.map((o) => o.status),
    ['MATCH']
  );

  assert.equal(
    res.facts.some((f) => f.type === 'OBLIGATION' && f.code === 'HTTP_ORIGIN_UNVERIFIED'),
    false,
    'Must not emit HTTP_ORIGIN_UNVERIFIED when Refit config BaseAddress and workspace route are unique'
  );
  assert.equal(
    res.promotion.closure.complete,
    true,
    JSON.stringify({ links: res.legacy.links, blockers: res.promotion.closure.blockers })
  );
  assert.equal(res.promotion.trace.completeness, 'COMPLETE');
  assert.equal(res.promotion.trace.proofStatus, 'PROVEN_STATIC');
  assert.equal(res.promotion.trace.reviewRequired, false);
  assert.ok(res.promotion.trace.chainConfidence >= 0.9, `Expected >= 0.90, got ${res.promotion.trace.chainConfidence}`);
  assert.equal(res.diff.safety.classCounts.CLOSURE_TERMINAL_UNPROVEN, 0);
  assert.equal(res.diff.safety.classCounts.NATIVE_HTTP_STRICTER, 0);
  assert.equal(res.diff.safety.gate.passed, true);
  assert.equal(res.diff.gate.highWrong, 0);

  // Default-schema EF TABLE terminal (1-arg ToTable("Accounts") with schema: null) also closes cleanly to native green
  const defaultSchemaDataRow = {
    projectId: 'Bank.Api',
    file: 'Bank.Api/Repositories/AccountRepository.cs',
    line: 6,
    symbol: 'AccountRepository.GetByIdAsync(int id)',
    methodId: 'Bank.Api.Repositories.AccountRepository::GetByIdAsync(int id)',
    semanticResolved: true,
    efResolved: true,
    efMethod: {
      status: 'RESOLVED',
      reasons: [],
      effects: [
        {
          project: 'Bank.Api/Bank.Api.csproj',
          context: 'Bank.Api.Data.BankDbContext',
          entity: 'Bank.Api.Data.Account',
          table: 'Accounts',
          schema: null,
          op: 'READ',
          status: 'RESOLVED',
          reasons: ['EF_FLUENT_TABLE'],
          evidence: [{ file: 'Bank.Api/Repositories/AccountRepository.cs', line: 6 }]
        }
      ]
    },
    modeled: null,
    contexts: [
      {
        name: 'Bank.Api.Data.BankDbContext',
        file: 'Bank.Api/Repositories/AccountRepository.cs',
        line: 6,
        entity: 'Bank.Api.Data.Account',
        property: 'Accounts',
        setCall: false,
        viaSet: false,
        accessLine: 6,
        semanticResolved: true,
        registered: true
      }
    ],
    mappings: [
      {
        project: 'Bank.Api/Bank.Api.csproj',
        context: 'Bank.Api.Data.BankDbContext',
        entity: 'Bank.Api.Data.Account',
        table: 'Accounts',
        schema: null,
        op: null,
        status: 'RESOLVED',
        reasons: ['EF_FLUENT_TABLE'],
        evidence: [{ file: 'Bank.Api/Repositories/AccountRepository.cs', line: 6 }]
      }
    ],
    bindings: [
      {
        kind: 'TABLE',
        file: 'Bank.Api/Repositories/AccountRepository.cs',
        line: 6,
        symbol: 'Accounts',
        op: 'READ',
        targetKind: null,
        reasons: ['EF_MODEL_CRUD_EFFECT', 'EF_FLUENT_TABLE', 'EF_STATIC_DATA_PATH_RESOLVED']
      }
    ],
    reasons: ['EF_MODEL_CRUD_EFFECT', 'EF_FLUENT_TABLE', 'EF_STATIC_DATA_PATH_RESOLVED'],
    interceptorReasons: [],
    calls: [],
    sql: []
  };
  const snapWithRepo = {
    ...res.snapshot,
    sourceFiles: [
      ...res.snapshot.sourceFiles,
      { file: 'Bank.Api/Repositories/AccountRepository.cs', sha256: 'a'.repeat(64) }
    ]
  };
  const df = dataFacts(snapWithRepo, [defaultSchemaDataRow]);
  const dg = GraphAssembler.ingest(df);
  const dataMethodNode = [...dg.nodes.values()].find((n) => n.kind === 'METHOD');
  const dataEval = evaluateClaim('default-schema-table', dataMethodNode.id, dg);
  assert.equal(dataEval.trace.completeness, 'COMPLETE');
  assert.equal(dataEval.trace.proofStatus, 'PROVEN_STATIC');
  assert.equal(dataEval.trace.reviewRequired, false);
  assert.equal(dataEval.trace.chainConfidence, 0.94);
});

test('M3-12 Negative 1: Refit BaseAddress from config with two different environment values stays origin-ambiguous (<0.90, HIGH_WRONG=0)', () => {
  const sources = buildRefitWorkspace({
    webAppsettings: JSON.stringify({ BankApi: { BaseUrl: 'http://127.0.0.1:5188' } }),
    webEnvAppsettings: JSON.stringify({ BankApi: { BaseUrl: 'https://prod-api.bank.local' } })
  });
  const res = runShadowEvaluation(sources);

  const refitRow = res.httpAnalysis.find((r) => r.family === 'REFIT');
  assert.ok(refitRow, 'REFIT analysis row exported');
  assert.equal(refitRow.request.origin, null, 'Conflicting environment config must not resolve a single origin');
  assert.equal(refitRow.request.sourceBaseAddress, false);
  assert.ok(
    res.facts.some((f) => f.type === 'OBLIGATION' && f.code === 'HTTP_ORIGIN_UNVERIFIED'),
    'Must emit HTTP_ORIGIN_UNVERIFIED on conflicting environment BaseAddress'
  );
  assert.ok(res.projected.chainConfidence < 0.9, `Expected < 0.90, got ${res.projected.chainConfidence}`);
  assert.equal(res.projected.reviewRequired, true);
  assert.equal(res.diff.gate.highWrong, 0);
  assert.equal(res.diff.safety.gate.passed, true);
});

test('M3-12 Negative 2: same Refit interface registered twice in HttpClient/DI fails closed (<0.90, HIGH_WRONG=0)', () => {
  for (const duplicateSetup of [
    `builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("http://127.0.0.1:5188"));
     builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("http://127.0.0.1:5188"));`,
    `builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("http://127.0.0.1:5188"));
     builder.Services.AddHttpClient<IBankApi>(c => c.BaseAddress = new System.Uri("http://127.0.0.1:5188"));`
  ]) {
    const sources = buildRefitWorkspace({ webProgramSetup: duplicateSetup });
    const res = runShadowEvaluation(sources);

    const refitRow = res.httpAnalysis.find((r) => r.family === 'REFIT');
    assert.ok(refitRow, 'REFIT analysis row exported');
    assert.equal(refitRow.request.typedRegistrationUncertain, true);
    assert.equal(refitRow.request.origin, null);
    assert.ok(
      res.facts.some((f) => f.type === 'OBLIGATION' && f.code === 'HTTP_CLIENT_REGISTRATION_UNVERIFIED'),
      'Must emit HTTP_CLIENT_REGISTRATION_UNVERIFIED'
    );
    assert.ok(
      res.facts.some((f) => f.type === 'OBLIGATION' && f.code === 'HTTP_ORIGIN_UNVERIFIED'),
      'Must emit HTTP_ORIGIN_UNVERIFIED'
    );
    assert.ok(res.projected.chainConfidence < 0.9, `Expected < 0.90, got ${res.projected.chainConfidence}`);
    assert.equal(res.projected.reviewRequired, true);
    assert.equal(res.diff.gate.highWrong, 0);
    assert.equal(res.diff.safety.gate.passed, true);
  }
});

test('M3-12 Negative 3: repository writing to two tables where one is dynamic SQL does not complete terminal (<0.90, INCOMPLETE, HIGH_WRONG=0)', () => {
  const sources = buildRefitWorkspace({
    includeRepository: true,
    repoFields: 'private readonly IDbConnection _conn; public AccountRepository(IDbConnection conn) { _conn = conn; }',
    repoBody: `await _conn.ExecuteAsync("INSERT INTO dbo.Accounts (Name) VALUES ('A')");
      var dynamicTable = "Archive_" + id;
      await _conn.ExecuteAsync($"UPDATE {dynamicTable} SET Name = 'B' WHERE Id = {id}");
      return null;`
  });
  sources.set(
    'Bank.Api/Bank.Api.csproj',
    `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><PackageReference Include="Dapper" Version="2.1.66"/></ItemGroup>
</Project>`
  );
  sources.set(
    'Bank.Api/Repositories/AccountRepository.cs',
    'using Dapper;\n' + sources.get('Bank.Api/Repositories/AccountRepository.cs')
  );
  const res = runShadowEvaluation(sources);

  assert.ok(
    res.facts.some((f) => f.type === 'OBLIGATION' && f.code === 'DATA_DYNAMIC_SQL_UNVERIFIED'),
    'Must emit DATA_DYNAMIC_SQL_UNVERIFIED'
  );
  const nativeDataGraph = GraphAssembler.ingest(dataFacts(res.snapshot, res.dataAnalysis));
  const dataMethod = [...nativeDataGraph.nodes.values()].find(
    (n) => n.kind === 'METHOD' && n.attributes.methodId?.includes('AccountRepository::GetByIdAsync')
  );
  assert.ok(dataMethod, 'Repository method node exists in native data graph');
  const dataClosure = computeEffectClosure(nativeDataGraph, dataMethod.id);
  assert.equal(dataClosure.complete, false, 'Native data closure must be incomplete when one SQL write is dynamic');
  const dataClaim = evaluateClaim('repo-two-tables-dyn', dataMethod.id, nativeDataGraph);
  assert.ok(dataClaim.trace.chainConfidence < 0.9);
  assert.equal(dataClaim.trace.completeness, 'INCOMPLETE');

  assert.equal(res.promotion.closure.complete, false, 'Full chain closure must be incomplete');
  assert.equal(res.promotion.trace.completeness, 'INCOMPLETE');
  assert.ok(res.projected.chainConfidence < 0.9, `Expected < 0.90, got ${res.projected.chainConfidence}`);
  assert.equal(res.projected.reviewRequired, true);
  assert.equal(res.diff.gate.highWrong, 0);
  assert.equal(res.diff.safety.gate.passed, true);
});

test('M3-12 Negative 4: service calling external HTTP (no repo) classifies terminal as EXTERNAL, never invents TABLE, and stays <0.90 (HIGH_WRONG=0)', () => {
  // 4a. Genuine external service (no matching controller in workspace, no repository/DB)
  const extSources = buildRefitWorkspace({
    webProgramSetup: `builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("https://swift.external.example"));`,
    refitRoute: '/swift/v2/transfers/{id}',
    includeApiController: false
  });
  extSources.delete('Bank.Api/Bank.Api.csproj');
  extSources.delete('Bank.Api/Program.cs');
  extSources.delete('Bank.Api/Data/BankDbContext.cs');
  extSources.delete('Bank.Api/Repositories/AccountRepository.cs');
  extSources.delete('Bank.Api/Services/AccountService.cs');

  const resExt = runShadowEvaluation(extSources);
  assert.equal(
    [...resExt.graph.nodes.values()].some((n) => n.kind === 'TABLE'),
    false,
    'Must NEVER invent a TABLE node when service goes to external HTTP without a repository'
  );
  assert.equal(
    [...resExt.graph.terminals.values()].includes('TABLE'),
    false,
    'Must NEVER emit a TABLE terminal for external HTTP'
  );
  assert.equal(
    [...resExt.graph.terminals.values()].includes('VERIFIED_EXTERNAL'),
    true,
    'Terminal must be classified as VERIFIED_EXTERNAL'
  );
  const extBranches = resExt.promotion.closure.branches;
  assert.equal(extBranches.length, 1);
  assert.equal(extBranches[0].terminalKind, 'VERIFIED_EXTERNAL');
  assert.equal(extBranches[0].terminalVerified, true);
  assert.equal(
    resExt.promotion.closure.terminalsByBranch.get(extBranches[0].branchId).dataApplicable,
    false
  );
  assert.equal(resExt.legacy.dataApplicable, false);
  assert.ok(resExt.projected.chainConfidence < 0.9, `Expected < 0.90, got ${resExt.projected.chainConfidence}`);
  assert.equal(resExt.projected.reviewRequired, true);
  assert.equal(resExt.diff.gate.highWrong, 0);
  assert.equal(resExt.diff.safety.gate.passed, true);

  // 4b. Unresolved workspace API prefix masquerading as external HTTP fails terminal closure (INTERNAL_API_PREFIX_COLLISION)
  const collidingSources = buildRefitWorkspace({
    webProgramSetup: `builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(c => c.BaseAddress = new System.Uri("http://127.0.0.1:5188"));`,
    refitRoute: '/api/accounts/missing-endpoint/{id}',
    includeApiController: true
  });
  const resCollision = runShadowEvaluation(collidingSources);
  assert.equal(
    [...resCollision.graph.nodes.values()].some((n) => n.kind === 'TABLE'),
    false,
    'Must NEVER invent a TABLE node on unresolved API route'
  );
  assert.equal(resCollision.promotion.closure.complete, false);
  assert.equal(resCollision.promotion.trace.completeness, 'INCOMPLETE');
  assert.ok(resCollision.projected.chainConfidence < 0.9);
  assert.equal(resCollision.diff.gate.highWrong, 0);
});

test('M3-12 Negative 5: determinism across source order, analysis row permutations and fact ingestion order', () => {
  const sources = buildRefitWorkspace();
  const r1 = runShadowEvaluation(sources);
  const r2 = runShadowEvaluation(new Map([...sources.entries()].reverse()));

  assert.deepEqual(r1.httpAnalysis, r2.httpAnalysis);
  assert.deepEqual(r1.dataAnalysis, r2.dataAnalysis);
  assert.deepEqual(r1.facts, r2.facts);
  assert.equal(hashEvidenceGraph(r1.graph), hashEvidenceGraph(r2.graph));
  assert.deepEqual(r1.promotion.trace, r2.promotion.trace);
  assert.deepEqual(r1.diff, r2.diff);

  const reversedHttpFacts = httpFacts(r1.snapshot, [...r1.httpAnalysis, ...r1.httpAnalysis].reverse());
  assert.deepEqual(reversedHttpFacts, httpFacts(r1.snapshot, r1.httpAnalysis));

  const reversedDataFacts = dataFacts(r1.snapshot, [...r1.dataAnalysis, ...r1.dataAnalysis].reverse());
  assert.deepEqual(reversedDataFacts, dataFacts(r1.snapshot, r1.dataAnalysis));

  const permutedGraph = GraphAssembler.ingest([...r1.facts].reverse(), {
    snapshotHash: r1.snapshot.snapshotHash
  });
  assert.equal(hashEvidenceGraph(permutedGraph), hashEvidenceGraph(r1.graph));
});

test('M3-12 Twin Gate: default CLI 41/41 byte-identical to 6bbfc862; CLOSURE_TERMINAL_UNPROVEN 40->0 and HTTP_ORIGIN_UNVERIFIED 24->0', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-m312-twin-gate-'));
  try {
    const loader = join(root, 'base-6bbfc862-loader.mjs');
    const repoNorm = REPO_ROOT.replaceAll('\\', '/').replace(/\/$/, '');
    writeFileSync(
      loader,
      `import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const repo = ${JSON.stringify(repoNorm)};
export async function load(url, context, next) {
  if (url.startsWith('file:')) {
    const file = fileURLToPath(url).replaceAll('\\\\', '/');
    if (file.startsWith(repo + '/')) {
      const rel = file.slice(repo.length + 1);
      if (rel.startsWith('packages/')) {
        return {
          format: 'module',
          shortCircuit: true,
          source: execFileSync('git', ['show', '6bbfc862:' + rel], { cwd: repo, encoding: 'utf8', windowsHide: true })
        };
      }
    }
  }
  return next(url, context);
}`
    );

    const baseOut = join(root, 'base-out');
    const baseShadow = join(root, 'base-shadow');
    const candDefaultOut = join(root, 'cand-default-out');
    const candOut = join(root, 'cand-out');
    const candShadow = join(root, 'cand-shadow');

    execFileSync(
      process.execPath,
      [
        '--import',
        `data:text/javascript,import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});`,
        CONF_MAP_CLI,
        '--twin',
        TWIN_ROOT,
        '--out',
        baseOut,
        '--shadow-out',
        baseShadow
      ],
      { cwd: REPO_ROOT, timeout: 900000, windowsHide: true, stdio: 'pipe' }
    );

    execFileSync(process.execPath, [CONF_MAP_CLI, '--twin', TWIN_ROOT, '--out', candDefaultOut], {
      cwd: REPO_ROOT,
      timeout: 900000,
      windowsHide: true,
      stdio: 'pipe'
    });

    execFileSync(
      process.execPath,
      [CONF_MAP_CLI, '--twin', TWIN_ROOT, '--out', candOut, '--shadow-out', candShadow],
      { cwd: REPO_ROOT, timeout: 900000, windowsHide: true, stdio: 'pipe' }
    );

    const files = readdirSync(baseOut).filter((f) => f.endsWith('.json')).sort();
    assert.equal(files.length, 41);
    for (const file of files) {
      assert.deepEqual(
        readFileSync(join(candDefaultOut, file)),
        readFileSync(join(baseOut, file)),
        `${file}: default CLI output must be byte-identical to 6bbfc862`
      );
      assert.deepEqual(
        readFileSync(join(candOut, file)),
        readFileSync(join(baseOut, file)),
        `${file}: --out with --shadow-out must be byte-identical to 6bbfc862`
      );
    }

    const baseCompare = compareShadowOutputs({
      legacy: baseOut,
      shadow: baseShadow,
      json: join(root, 'base-compare.json')
    });
    const candCompare = compareShadowOutputs({
      legacy: candOut,
      shadow: candShadow,
      json: join(root, 'cand-compare.json')
    });

    const baseSummary = JSON.parse(readFileSync(join(baseShadow, 'summary.json'), 'utf8'));
    const candSummary = JSON.parse(readFileSync(join(candShadow, 'summary.json'), 'utf8'));

    assert.equal(baseSummary.safety.classCounts.CLOSURE_TERMINAL_UNPROVEN, 104);
    assert.equal(baseSummary.safety.classCaseCounts.CLOSURE_TERMINAL_UNPROVEN, 40);
    assert.equal(baseSummary.safety.classCounts.NATIVE_HTTP_STRICTER, 62);
    assert.equal(baseSummary.safety.classCaseCounts.NATIVE_HTTP_STRICTER, 24);
    assert.equal(baseCompare.caseReasonCodeCounts.HTTP_ORIGIN_UNVERIFIED, 24);

    assert.equal(candSummary.safety.classCounts.CLOSURE_TERMINAL_UNPROVEN, 0);
    assert.equal(candSummary.safety.classCaseCounts.CLOSURE_TERMINAL_UNPROVEN, 0);
    assert.equal(candSummary.safety.classCounts.NATIVE_HTTP_STRICTER, 0);
    assert.equal(candSummary.safety.classCaseCounts.NATIVE_HTTP_STRICTER, 0);
    assert.equal(candCompare.caseReasonCodeCounts.HTTP_ORIGIN_UNVERIFIED ?? 0, 0);
    assert.equal(
      candSummary.completenessCounts.COMPLETE + candSummary.completenessCounts.INCOMPLETE,
      40
    );
    assert.deepEqual(candSummary.legacyEvidenceCountByFamily, {
      DI: 0,
      ROUTE_TRANSPORT: 0,
      RAZOR: 0,
      DATA: 0,
      UI_JS: 0,
      OTHER: 0
    });
    assert.equal(candSummary.safety.structuralDifferences, 0);
    assert.equal(candSummary.safety.confidenceIncreases, 0);
    assert.equal(candSummary.safety.unclassified, 0);
    assert.equal(candSummary.safety.authorityMismatches, 0);
    assert.equal(candSummary.safety.gate.passed, true);
    assert.equal(candCompare.gate.passed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
