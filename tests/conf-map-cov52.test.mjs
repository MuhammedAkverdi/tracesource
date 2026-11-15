import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { real4, input4 } from './fixtures/conf-map-cov49-real.mjs';

const emptyPackages = mkdtempSync(join(tmpdir(), 'trace-cov52-no-packages-'));
const savedPackages = process.env.NUGET_PACKAGES;
const savedEngineCache = process.env.TRACE_CSHARP_CACHE_BASE;
const ownedEngineCache = savedEngineCache ? null : mkdtempSync(join(tmpdir(), 'trace-cov52-engines-'));
process.env.NUGET_PACKAGES = emptyPackages;
if (ownedEngineCache) process.env.TRACE_CSHARP_CACHE_BASE = ownedEngineCache;
test.after(() => {
  assert.deepEqual(readdirSync(emptyPackages), [], 'analysis must not restore packages');
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES;
  else process.env.NUGET_PACKAGES = savedPackages;
  if (savedEngineCache === undefined) delete process.env.TRACE_CSHARP_CACHE_BASE;
  rmSync(emptyPackages, { recursive: true, force: true });
  if (ownedEngineCache) rmSync(ownedEngineCache, { recursive: true, force: true });
});

const fixtureRoot = fileURLToPath(new URL('./fixtures/conf-map-cov50/', import.meta.url));
const replicaSubeRoot = 'C:/Users/ALİ/Desktop/banka-worktrees/replicas/r50/sube';
const replicaSubeCases = 'C:/Users/ALİ/Desktop/banka-worktrees/replicas/r50/sube-cases.json';
const metadata = { types: [], assemblies: [], semanticBinaries: [] };

function loadTree(root) {
  const result = new Map();
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else result.set(full.slice(root.length + 1).replaceAll('\\', '/'), readFileSync(full, 'utf8'));
    }
  }
  walk(root);
  return result;
}

function loadSubeSources() {
  return loadTree(existsSync(replicaSubeRoot) ? replicaSubeRoot : join(fixtureRoot, 'sube'));
}

function loadSubeCases() {
  const path = existsSync(replicaSubeCases) ? replicaSubeCases : join(fixtureRoot, 'sube-cases.json');
  return JSON.parse(readFileSync(path, 'utf8')).cases;
}

function buildPackageFreeMapper(sources) {
  let catalog;
  const map = createConfidenceMapper(sources, {
    semantic: true,
    metadata,
    onCatalog: c => { catalog = c; }
  });
  assert.ok(
    catalog.semanticProjects.every(p => !p.references.some(r =>
      /^(?:MediatR|AutoMapper|Refit|Asp\.Versioning|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(r))),
    'package metadata must be absent'
  );
  return map;
}

function edit(s, file, from, to) {
  assert.ok(s.get(file)?.includes(from), 'mutation target missing: ' + from);
  s.set(file, s.get(file).replace(from, to));
  return s;
}

test('R45 R50-S22 exact replica: UnitOfWork.SaveAsync is REPOSITORY, no SERVICE ring after TABLE, chain confidence >= 0.90 without package cache', () => {
  const sources = loadSubeSources();
  const cases = loadSubeCases();
  const mapper = buildPackageFreeMapper(sources);
  const s22 = cases.find(c => c.id === 'R50-S22');
  assert.ok(s22, 'R50-S22 case must exist');

  const result = mapper(s22);
  assert.ok(result.chainConfidence >= 0.90, JSON.stringify(result.links));
  assert.ok(result.links.every(l => l.confidence >= 0.90), JSON.stringify(result.links));

  const handlerIdx = result.links.findIndex(l => l.kind === 'SERVICE' && /CreateCommandHandler\.Handle/.test(l.symbol || ''));
  const addRepoIdx = result.links.findIndex(l => l.kind === 'REPOSITORY' && /Repository<.*KumbaraOrder>\.AddAsync/.test(l.symbol || ''));
  const dbsetIdx = result.links.findIndex(l => l.kind === 'DBSET' && /GiseDbContext\.Records/.test(l.symbol || ''));
  const configIdx = result.links.findIndex(l => l.kind === 'ENTITY_CONFIG' && /RecordConfiguration\.Configure/.test(l.symbol || ''));
  const tableIdx = result.links.findIndex(l => l.kind === 'TABLE' && l.symbol === 'KumbaraEmirleri');
  const uowIdx = result.links.findIndex(l => /UnitOfWork\.SaveAsync/.test(l.symbol || ''));

  assert.ok(handlerIdx >= 0, 'CreateCommandHandler.Handle SERVICE ring missing: ' + JSON.stringify(result.links));
  assert.ok(addRepoIdx > handlerIdx, 'Repository.AddAsync must follow handler: ' + JSON.stringify(result.links));
  assert.ok(dbsetIdx > addRepoIdx, 'DBSET must follow Repository.AddAsync: ' + JSON.stringify(result.links));
  assert.ok(configIdx > dbsetIdx, 'ENTITY_CONFIG must follow DBSET: ' + JSON.stringify(result.links));
  assert.ok(tableIdx > configIdx, 'TABLE must follow ENTITY_CONFIG: ' + JSON.stringify(result.links));
  assert.ok(uowIdx > tableIdx, 'UnitOfWork.SaveAsync branch must follow AddAsync branch in call order: ' + JSON.stringify(result.links));

  const uowLink = result.links[uowIdx];
  assert.equal(uowLink.kind, 'REPOSITORY', JSON.stringify(uowLink));
  assert.equal(uowLink.file, 'Sube.Domain/Repository.cs');
  assert.equal(uowLink.line, 26);
  assert.ok(uowLink.confidence >= 0.90, JSON.stringify(uowLink));

  const linksAfterTable = result.links.slice(tableIdx + 1);
  assert.ok(!linksAfterTable.some(l => l.kind === 'SERVICE'), 'No SERVICE ring allowed after TABLE: ' + JSON.stringify(linksAfterTable));
});

test('R45 Store and Persistence classes with DbContext field/ctor parameter using Set<T>() or DbSet member classify as REPOSITORY', () => {
  const s = loadSubeSources();
  edit(s, 'Sube.Domain/Repository.cs', 'public interface IUnitOfWork', 'public interface IKumbaraPersistence');
  edit(s, 'Sube.Domain/Repository.cs', 'public class UnitOfWork : IUnitOfWork', 'public class KumbaraPersistence : IKumbaraPersistence');
  edit(s, 'Sube.Domain/Repository.cs', 'public UnitOfWork(GiseDbContext db)', 'public KumbaraPersistence(GiseDbContext db)');
  edit(s, 'Sube.Domain/Repository.cs', 'public class GiseRepository', 'public class GiseStore');
  edit(s, 'Sube.Domain/Repository.cs', 'public GiseRepository(GiseDbContext db)', 'public GiseStore(GiseDbContext db)');
  edit(s, 'Sube.Domain/Application.cs', 'private readonly GiseRepository _repo;', 'private readonly GiseStore _repo;');
  edit(s, 'Sube.Domain/Application.cs', 'public BrowseQueryHandler(GiseRepository repo', 'public BrowseQueryHandler(GiseStore repo');
  edit(s, 'Sube.Domain/Application.cs', 'private readonly IUnitOfWork _uow;', 'private readonly IKumbaraPersistence _uow;');
  edit(s, 'Sube.Domain/Application.cs', 'IUnitOfWork uow', 'IKumbaraPersistence uow');
  edit(s, 'Sube.Domain/Application.cs', 'private readonly GiseRepository _repo;\n    private readonly GiseDbContext _db;', 'private readonly GiseStore _repo;\n    private readonly GiseDbContext _db;');
  edit(s, 'Sube.Domain/Application.cs', 'public GiseService(GiseRepository repo', 'public GiseService(GiseStore repo');
  edit(s, 'Sube.Domain/Registration.cs', 'services.AddScoped<IUnitOfWork, UnitOfWork>();', 'services.AddScoped<IKumbaraPersistence, KumbaraPersistence>();');
  edit(s, 'Sube.Domain/Registration.cs', 'services.AddScoped<GiseRepository>();', 'services.AddScoped<GiseStore>();');

  const mapper = buildPackageFreeMapper(s);
  const cases = loadSubeCases();

  const createRes = mapper(cases.find(c => c.id === 'R50-S22'));
  assert.ok(createRes.chainConfidence >= 0.90, JSON.stringify(createRes.links));
  const persistenceLink = createRes.links.find(l => /KumbaraPersistence\.SaveAsync/.test(l.symbol || ''));
  assert.ok(persistenceLink, JSON.stringify(createRes.links));
  assert.equal(persistenceLink.kind, 'REPOSITORY');
  assert.ok(persistenceLink.confidence >= 0.90);

  const listRes = mapper(cases.find(c => c.id === 'R50-S10'));
  assert.ok(listRes.chainConfidence >= 0.90, JSON.stringify(listRes.links));
  const storeLink = listRes.links.find(l => /GiseStore\.ListAsync/.test(l.symbol || ''));
  assert.ok(storeLink, JSON.stringify(listRes.links));
  assert.equal(storeLink.kind, 'REPOSITORY');
  assert.ok(storeLink.confidence >= 0.90);
});

test('R45 arbitrary non-Service class name holding DbContext and calling SaveChanges/Set<T>/DbSet classifies as REPOSITORY', () => {
  const s = loadSubeSources();
  edit(s, 'Sube.Domain/Repository.cs', 'public class UnitOfWork : IUnitOfWork', 'public class GiseFlushAdapter : IUnitOfWork');
  edit(s, 'Sube.Domain/Repository.cs', 'public UnitOfWork(GiseDbContext db)', 'public GiseFlushAdapter(GiseDbContext db)');
  edit(s, 'Sube.Domain/Registration.cs', 'services.AddScoped<IUnitOfWork, UnitOfWork>();', 'services.AddScoped<IUnitOfWork, GiseFlushAdapter>();');

  const mapper = buildPackageFreeMapper(s);
  const cases = loadSubeCases();
  const createRes = mapper(cases.find(c => c.id === 'R50-S22'));
  assert.ok(createRes.chainConfidence >= 0.90, JSON.stringify(createRes.links));
  const flushLink = createRes.links.find(l => /GiseFlushAdapter\.SaveAsync/.test(l.symbol || ''));
  assert.ok(flushLink, JSON.stringify(createRes.links));
  assert.equal(flushLink.kind, 'REPOSITORY');
  assert.ok(flushLink.confidence >= 0.90);
  const tableIdx = createRes.links.findIndex(l => l.kind === 'TABLE');
  assert.ok(!createRes.links.slice(tableIdx + 1).some(l => l.kind === 'SERVICE'));
});

test('R45 negative: AuditService.LogAsync without DbContext access remains SERVICE', () => {
  const s = loadSubeSources();
  edit(
    s,
    'Sube.Domain/Application.cs',
    'public class GiseService\n{',
    `public class AuditService
{
    public Task LogAsync(int id, CancellationToken ct) => Task.CompletedTask;
}
public class GiseService
{
    private readonly AuditService _audit;`
  );
  edit(
    s,
    'Sube.Domain/Application.cs',
    'public GiseService(GiseRepository repo, GiseDbContext db, IMapper mapper) { _repo = repo; _db = db; _mapper = mapper; }',
    'public GiseService(GiseRepository repo, GiseDbContext db, IMapper mapper, AuditService audit) { _repo = repo; _db = db; _mapper = mapper; _audit = audit; }'
  );
  edit(
    s,
    'Sube.Domain/Application.cs',
    'await _repo.ChangeAsync(id, status, ct);',
    'await _audit.LogAsync(id, ct);\n        await _repo.ChangeAsync(id, status, ct);'
  );
  edit(
    s,
    'Sube.Domain/Registration.cs',
    'services.AddScoped<GiseService>();',
    'services.AddScoped<AuditService>();\n        services.AddScoped<GiseService>();'
  );

  const mapper = buildPackageFreeMapper(s);
  const cases = loadSubeCases();
  const releaseRes = mapper(cases.find(c => c.id === 'R50-S23'));
  const auditLink = releaseRes.links.find(l => /AuditService\.LogAsync/.test(l.symbol || ''));
  assert.ok(auditLink, 'AuditService.LogAsync link must be present: ' + JSON.stringify(releaseRes.links));
  assert.equal(auditLink.kind, 'SERVICE', JSON.stringify(auditLink));
  assert.ok(!releaseRes.links.some(l => l.kind === 'REPOSITORY' && /AuditService/.test(l.symbol || '')), JSON.stringify(releaseRes.links));
});

test('R45 direct persistence overrides a Service suffix without reducing confidence', () => {
  const s = loadSubeSources();
  edit(s, 'Sube.Domain/Repository.cs', 'public class UnitOfWork : IUnitOfWork', 'public class FlushService : IUnitOfWork');
  edit(s, 'Sube.Domain/Repository.cs', 'public UnitOfWork(GiseDbContext db)', 'public FlushService(GiseDbContext db)');
  edit(s, 'Sube.Domain/Registration.cs', 'services.AddScoped<IUnitOfWork, UnitOfWork>();', 'services.AddScoped<IUnitOfWork, FlushService>();');
  const result = buildPackageFreeMapper(s)(loadSubeCases().find(c => c.id === 'R50-S22'));
  const flush = result.links.find(l => /FlushService\.SaveAsync/.test(l.symbol || ''));
  assert.ok(flush, JSON.stringify(result.links));
  assert.equal(flush.kind, 'REPOSITORY');
  assert.ok(result.chainConfidence >= .90, JSON.stringify(result.links));
});

test('R45 arbitrary DbSet reader role requires a certified data path', () => {
  const s = new Map([...loadSubeSources()].map(([file, text]) => [file, text.replaceAll('GiseRepository', 'GiseReader')]));
  const result = buildPackageFreeMapper(s)(loadSubeCases().find(c => c.id === 'R50-S10'));
  const reader = result.links.find(l => /GiseReader\.ListAsync/.test(l.symbol || ''));
  assert.ok(reader, JSON.stringify(result.links));
  assert.equal(reader.kind, 'REPOSITORY');
  assert.ok(reader.confidence >= .90, JSON.stringify(reader));
  assert.ok(result.chainConfidence >= .90, JSON.stringify(result.links));
});

test('R45 a held DbContext and persistence in another method do not prove the invoked method role', () => {
  const s = loadSubeSources();
  edit(s, 'Sube.Domain/Repository.cs', 'return await _db.SaveChangesAsync(ct);', 'return await Task.FromResult(0);');
  edit(s, 'Sube.Domain/Repository.cs', 'public async Task<int> SaveAsync(CancellationToken ct)', 'public Task<int> PersistAsync(CancellationToken ct) => _db.SaveChangesAsync(ct);\n    public async Task<int> SaveAsync(CancellationToken ct)');
  const result = buildPackageFreeMapper(s)(loadSubeCases().find(c => c.id === 'R50-S22'));
  const save = result.links.find(l => /UnitOfWork\.SaveAsync/.test(l.symbol || ''));
  assert.ok(save, JSON.stringify(result.links));
  assert.equal(save.kind, 'SERVICE');
  assert.ok(result.chainConfidence < .90, 'missing commit must stop the full chain');
});

test('R42a parentheseless object initializer on ConfigurePrimaryHttpMessageHandler (TLS/proxy/cookie only) preserves handler-less REFIT and API_ACTION confidence', () => {
  const withoutHandler = real4();
  edit(withoutHandler, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', '');
  const baselineRes = buildPackageFreeMapper(withoutHandler)(input4);
  const baselineRefit = baselineRes.links.find(l => l.kind === 'REFIT');
  const baselineApi = baselineRes.links.find(l => l.kind === 'API_ACTION');
  assert.ok(baselineRefit && baselineRefit.confidence >= 0.90, JSON.stringify(baselineRes.links));
  assert.ok(baselineApi && baselineApi.confidence >= 0.90, JSON.stringify(baselineRes.links));

  for (const [label, handlerConfig] of [
    [
      'HttpClientHandler with ServerCertificateCustomValidationCallback and UseProxy',
      '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator, UseProxy = false })'
    ],
    [
      'System.Net.Http.HttpClientHandler with UseCookies and UseProxy',
      '.ConfigurePrimaryHttpMessageHandler(_ => new System.Net.Http.HttpClientHandler { UseCookies = false, UseProxy = false })'
    ],
    [
      'SocketsHttpHandler with UseProxy and UseCookies',
      '.ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { UseProxy = false, UseCookies = false })'
    ],
    [
      'TLS callback lambda with trailing comma',
      '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { ServerCertificateCustomValidationCallback = (message, cert, chain, errors) => true, UseProxy = false, })'
    ]
  ]) {
    const s = real4();
    edit(s, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', handlerConfig);
    const res = buildPackageFreeMapper(s)(input4);
    const refit = res.links.find(l => l.kind === 'REFIT');
    const api = res.links.find(l => l.kind === 'API_ACTION');
    assert.ok(refit, label + ' REFIT missing');
    assert.ok(api, label + ' API_ACTION missing');
    assert.equal(refit.confidence, baselineRefit.confidence, label + ' REFIT confidence mismatch');
    assert.equal(api.confidence, baselineApi.confidence, label + ' API_ACTION confidence mismatch');
    assert.deepEqual(
      res.links.map(l => [l.kind, l.file, l.symbol, l.confidence]),
      baselineRes.links.map(l => [l.kind, l.file, l.symbol, l.confidence]),
      label
    );
    assert.ok(!res.links.some(l => l.reasons.includes('HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED')), label);
    assert.ok(!res.links.some(l => l.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST')), label);
  }
});

test('R42a stock handler construction inside an opaque callback remains unverified', () => {
  const s = real4();
  edit(s, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', '.ConfigurePrimaryHttpMessageHandler(() => PickHandler(new HttpClientHandler { UseProxy = false }))');
  const result = buildPackageFreeMapper(s)(input4);
  for (const kind of ['REFIT', 'API_ACTION']) {
    const links = result.links.filter(l => l.kind === kind);
    assert.ok(links.length, kind + ' missing');
    assert.ok(links.every(l => l.confidence <= .65 && l.reasons.includes('HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED')), JSON.stringify(links));
  }
});

test('R42a negative: ConfigurePrimaryHttpMessageHandler with RewritingHandler (assigning RequestUri in SendAsync) stays capped at 0.65', () => {
  for (const [label, registration] of [
    ['new RewritingHandler()', '.ConfigurePrimaryHttpMessageHandler(() => new RewritingHandler())'],
    ['new RewritingHandler { ... }', '.ConfigurePrimaryHttpMessageHandler(() => new RewritingHandler { Tag = "v1" })']
  ]) {
    const s = real4();
    edit(s, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', registration);
    edit(
      s,
      'Web/Services/AccountApi.cs',
      'public class LegacyRouteHandler : DelegatingHandler {',
      'public class RewritingHandler : DelegatingHandler {\n    public string Tag { get; set; } = "";'
    );
    const res = buildPackageFreeMapper(s)(input4);
    const refit = res.links.find(l => l.kind === 'REFIT');
    const api = res.links.find(l => l.kind === 'API_ACTION');
    assert.ok(refit, label + ' REFIT missing');
    assert.ok(api, label + ' API_ACTION missing');
    assert.equal(refit.confidence, 0.65, label + ' REFIT must be capped at 0.65');
    assert.equal(api.confidence, 0.65, label + ' API_ACTION must be capped at 0.65');
    assert.ok(refit.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST'), label);
    assert.ok(api.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST'), label);
  }
});

test('R45c positive & negative: service with validation and separate repository delegation remains SERVICE (no consecutive REPOSITORY -> REPOSITORY), while pure UoW remains REPOSITORY', () => {
  const s = loadSubeSources();
  edit(
    s,
    'Sube.Domain/Application.cs',
    'public class GiseService\n{',
    `public class HesapServisi
{
    private readonly GiseRepository _repo;
    private readonly GiseDbContext _db;
    public HesapServisi(GiseRepository repo, GiseDbContext db) { _repo = repo; _db = db; }
    public async Task ChangeAsync(int id, string status, CancellationToken ct)
    {
        if (id <= 0) throw new System.ArgumentException("Id must be positive");
        await _repo.ChangeAsync(id, status, ct);
        await _db.SaveChangesAsync(ct);
    }
}
public class GiseService
{`
  );
  edit(s, 'Sube.Api/Controllers/GiseController.cs', 'private readonly GiseService _service;', 'private readonly HesapServisi _service;');
  edit(
    s,
    'Sube.Api/Controllers/GiseController.cs',
    'public KumbaraEmirleriController(IMediator mediator, GiseService service) { _mediator = mediator; _service = service; }',
    'public KumbaraEmirleriController(IMediator mediator, HesapServisi service) { _mediator = mediator; _service = service; }'
  );
  edit(
    s,
    'Sube.Domain/Registration.cs',
    'services.AddScoped<GiseService>();',
    'services.AddScoped<HesapServisi>();\n        services.AddScoped<GiseService>();'
  );

  const mapper = buildPackageFreeMapper(s);
  const cases = loadSubeCases();

  // Negative: HesapServisi.ChangeAsync has validation + delegates to GiseRepository + calls SaveChangesAsync -> must remain SERVICE
  const s23 = mapper(cases.find(c => c.id === 'R50-S23'));
  const hesapLink = s23.links.find(l => /HesapServisi\.ChangeAsync/.test(l.symbol || ''));
  const repoLink = s23.links.find(l => /GiseRepository\.ChangeAsync/.test(l.symbol || ''));
  assert.ok(hesapLink, 'HesapServisi link missing: ' + JSON.stringify(s23.links));
  assert.ok(repoLink, 'GiseRepository link missing: ' + JSON.stringify(s23.links));
  assert.equal(hesapLink.kind, 'SERVICE', 'HesapServisi must remain SERVICE');
  assert.equal(repoLink.kind, 'REPOSITORY', 'GiseRepository must be REPOSITORY');
  for (let i = 0; i < s23.links.length - 1; i++) {
    assert.ok(!(s23.links[i].kind === 'REPOSITORY' && s23.links[i + 1].kind === 'REPOSITORY'),
      'Consecutive REPOSITORY -> REPOSITORY rings are forbidden: ' + JSON.stringify(s23.links));
  }

  // Positive: pure UnitOfWork.SaveAsync on R50-S22 still classifies as REPOSITORY with >= 0.90
  const s22 = mapper(cases.find(c => c.id === 'R50-S22'));
  assert.ok(s22.chainConfidence >= 0.90, JSON.stringify(s22.links));
  const uowLink = s22.links.find(l => /UnitOfWork\.SaveAsync/.test(l.symbol || ''));
  assert.ok(uowLink, JSON.stringify(s22.links));
  assert.equal(uowLink.kind, 'REPOSITORY');
  assert.ok(uowLink.confidence >= 0.90);

  // Negative: UnitOfWork.SaveAsync with validation branching (if/throw) remains SERVICE and fails closed (< 0.90)
  const sBranch = loadSubeSources();
  edit(
    sBranch,
    'Sube.Domain/Repository.cs',
    'return await _db.SaveChangesAsync(ct);',
    'if (ct.IsCancellationRequested) throw new System.OperationCanceledException(); return await _db.SaveChangesAsync(ct);'
  );
  const branchRes = buildPackageFreeMapper(sBranch)(cases.find(c => c.id === 'R50-S22'));
  const branchUow = branchRes.links.find(l => /UnitOfWork\.SaveAsync/.test(l.symbol || ''));
  assert.ok(branchUow, JSON.stringify(branchRes.links));
  assert.equal(branchUow.kind, 'SERVICE');
  assert.ok(branchRes.chainConfidence < 0.90, 'Branching UnitOfWork.SaveAsync must fail closed < 0.90');
});

test('R42a positive & negative: custom primary handler overriding SendAsync without rewrite regex is still capped at 0.65', () => {
  // Positive: stock HttpClientHandler initializer preserves >= 0.90
  const pos = real4();
  edit(
    pos,
    'Web/Program.cs',
    '.AddHttpMessageHandler<LegacyRouteHandler>()',
    '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })'
  );
  const posRes = buildPackageFreeMapper(pos)(input4);
  assert.ok(posRes.links.find(l => l.kind === 'REFIT')?.confidence >= 0.90);
  assert.ok(posRes.links.find(l => l.kind === 'API_ACTION')?.confidence >= 0.90);

  // Negative: non-stock KurumHandler overriding SendAsync (even forwarding to base.SendAsync) is capped at 0.65
  const neg = real4();
  edit(
    neg,
    'Web/Program.cs',
    '.AddHttpMessageHandler<LegacyRouteHandler>()',
    '.ConfigurePrimaryHttpMessageHandler(() => new KurumHandler())'
  );
  edit(
    neg,
    'Web/Services/AccountApi.cs',
    'public class LegacyRouteHandler : DelegatingHandler {\n    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct) {\n        req.RequestUri = new Uri(req.RequestUri!, "/api/legacy/accounts/close");\n        return base.SendAsync(req, ct);\n    }\n}',
    'public class KurumHandler : DelegatingHandler {\n    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct) => base.SendAsync(req, ct);\n}'
  );
  const negRes = buildPackageFreeMapper(neg)(input4);
  const refit = negRes.links.find(l => l.kind === 'REFIT');
  const api = negRes.links.find(l => l.kind === 'API_ACTION');
  assert.ok(refit && refit.confidence === 0.65, JSON.stringify(refit));
  assert.ok(api && api.confidence === 0.65, JSON.stringify(api));
  assert.ok(refit.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST'), JSON.stringify(refit));
  assert.ok(api.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST'), JSON.stringify(api));
  assert.ok(negRes.chainConfidence <= 0.65);
});

test('R42a positive & negative: literal Proxy = new WebProxy(...) and stock transport properties preserve confidence, while non-literal/rewriting configs cap at 0.65', () => {
  const withoutHandler = real4();
  edit(withoutHandler, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', '');
  const baselineRes = buildPackageFreeMapper(withoutHandler)(input4);
  const baselineRefit = baselineRes.links.find(l => l.kind === 'REFIT');
  const baselineApi = baselineRes.links.find(l => l.kind === 'API_ACTION');

  for (const [label, handlerConfig] of [
    [
      'Proxy = new WebProxy("http://proxy:8080")',
      '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { UseProxy = true, Proxy = new System.Net.WebProxy("http://proxy:8080") })'
    ],
    [
      'Credentials, CookieContainer, AllowAutoRedirect, MaxConnectionsPerServer, AutomaticDecompression',
      '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false, MaxConnectionsPerServer = 20, AutomaticDecompression = System.Net.DecompressionMethods.GZip | System.Net.DecompressionMethods.Deflate, CookieContainer = new System.Net.CookieContainer(), Credentials = new System.Net.NetworkCredential("u", "p") })'
    ],
    [
      'ClientCertificates and ServerCertificateCustomValidationCallback',
      '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { ClientCertificateOptions = ClientCertificateOption.Manual, ClientCertificates = { new System.Security.Cryptography.X509Certificates.X509Certificate2("cert.pfx") }, ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator })'
    ]
  ]) {
    const s = real4();
    edit(s, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', handlerConfig);
    const res = buildPackageFreeMapper(s)(input4);
    const refit = res.links.find(l => l.kind === 'REFIT');
    const api = res.links.find(l => l.kind === 'API_ACTION');
    assert.equal(refit?.confidence, baselineRefit.confidence, label + ' REFIT');
    assert.equal(api?.confidence, baselineApi.confidence, label + ' API_ACTION');
  }

  for (const [label, badConfig] of [
    [
      'block-body lambda returning handler',
      '.ConfigurePrimaryHttpMessageHandler(sp => { var h = new HttpClientHandler(); return h; })'
    ],
    [
      'non-literal proxy helper call',
      '.ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { Proxy = GetProxy() })'
    ]
  ]) {
    const s = real4();
    edit(s, 'Web/Program.cs', '.AddHttpMessageHandler<LegacyRouteHandler>()', badConfig);
    const res = buildPackageFreeMapper(s)(input4);
    const refit = res.links.find(l => l.kind === 'REFIT');
    const api = res.links.find(l => l.kind === 'API_ACTION');
    assert.ok(refit && refit.confidence <= 0.65, label + ' REFIT must be <= 0.65');
    assert.ok(api && api.confidence <= 0.65, label + ' API_ACTION must be <= 0.65');
    assert.ok(refit.reasons.includes('HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED'), label);
  }
});
