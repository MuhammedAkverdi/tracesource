import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfidenceMapper } from '../../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { buildDataSyntax } from '../../packages/csharp-dotnet-adapter/src/confidence-data-syntax.js';
import { buildEfModel } from '../../scripts/conf-efmodel/index.mjs';
import { readMetadataCatalog } from '../../packages/cli/src/conf-map-metadata.js';
import { compileWithDotnetSdk, locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import {
  compileConfidenceWorkerTool,
  getEngineWorkerStats,
  isEngineWorkerEnabled,
  setNextWorkerTestAction,
  setWorkerMaxMemoryBytesForTest,
  shutdownEngineWorkerSync
} from '../../packages/csharp-dotnet-adapter/src/confidence-engine-worker.js';

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));

test('R55 metadata: worker preserves rejected identities and isolates invalid PE, matching one-shot output', () => {
  const toolchain = locateDotnetSdk();
  const tool = compileWithDotnetSdk(join(repoRoot, 'packages/csharp-dotnet-adapter/src/ConfidenceMetadata.cs'), { toolchain });
  const request = { references: [], componentInspection: true, binaries: [
    { file: 'broken.dll', image: Buffer.from('MZ-cut').toString('base64') },
    { file: 'System.Runtime.dll', image: readFileSync(join(toolchain.facadeDir, 'System.Runtime.dll')).toString('base64'),
      expectedName: 'DifferentIdentity', expectedVersions: ['0.0.0.0'] }
  ] };
  const saved = process.env.TRACE_ENGINE_WORKER;
  try {
    process.env.TRACE_ENGINE_WORKER = '0';
    const cold = readMetadataCatalog(tool, request);
    process.env.TRACE_ENGINE_WORKER = '1';
    const before = getEngineWorkerStats();
    const warm = readMetadataCatalog(tool, request);
    const after = getEngineWorkerStats();
    assert.deepEqual(warm, cold);
    assert.deepEqual(warm.rejectedFiles, ['System.Runtime.dll']);
    assert.deepEqual(warm.failedFiles, ['broken.dll']);
    assert.deepEqual(warm.types, []);
    assert.deepEqual(warm.assemblies, []);
    assert.ok(after.workerHits > before.workerHits, 'metadata must use the persistent worker');
    assert.equal(after.fallbacks, before.fallbacks, 'metadata must not silently fall back');
  } finally {
    if (saved === undefined) delete process.env.TRACE_ENGINE_WORKER;
    else process.env.TRACE_ENGINE_WORKER = saved;
  }
});

const fixtureAlpha = () => new Map([
  ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
  ['App/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<App.IAlphaService, App.AlphaService>();
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Alpha}/{action=Index}/{id?}");
app.Run();`],
  ['App/Alpha.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace App;
[Table("AlphaOrders", Schema = "sales")]
public class AlphaEntity { public int Id { get; set; } public string Name { get; set; } }
public class AlphaDb : DbContext { public DbSet<AlphaEntity> Orders { get; set; } }
public interface IAlphaService { object Load(int id); }
public class AlphaService : IAlphaService {
  private readonly AlphaDb _db;
  public AlphaService(AlphaDb db) { _db = db; }
  public object Load(int id) => _db.Orders.Find(id);
}
public class AlphaController : Controller {
  private readonly IAlphaService _svc;
  public AlphaController(IAlphaService svc) { _svc = svc; }
  [HttpPost("/alpha/load")]
  public IActionResult Load(int id) => Ok(_svc.Load(id));
}`],
  ['App/Views/Alpha/Index.cshtml', '<form action="/alpha/load" method="post"><button id="btn-alpha" type="submit">Load</button></form>']
]);

const fixtureBeta = () => new Map([
  ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
  ['Web/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<Web.IBetaService, Web.BetaService>();
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Beta}/{action=Index}/{id?}");
app.Run();`],
  ['Web/Beta.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web;
public interface IBetaService { string Ping(); }
public class BetaService : IBetaService { public string Ping() => "ok"; }
public class BetaController : Controller {
  private readonly IBetaService _beta;
  // Unresolved reference to Alpha's type must never resolve via state leakage from fixtureAlpha
  private readonly App.IAlphaService _leakedAlpha;
  public BetaController(IBetaService beta) { _beta = beta; }
  [HttpPost("/beta/ping")]
  public IActionResult Ping() => Ok(_beta.Ping());
  [HttpPost("/beta/leak")]
  public IActionResult Leak() => Ok(_leakedAlpha.Load(1));
}`],
  ['Web/Views/Beta/Index.cshtml', '<form action="/beta/ping" method="post"><button id="btn-beta" type="submit">Ping</button></form><form action="/beta/leak" method="post"><button id="btn-leak" type="submit">Leak</button></form>']
]);

function evaluateAll(sources, caseInput) {
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const efModel = buildEfModel(sources);
  const dataSyntax = buildDataSyntax(sources);
  const mapper = createConfidenceMapper(sources, {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  });
  const mapped = mapper(caseInput);
  return { catalog, efModel, dataSyntax, mapped };
}

test.before(() => {
  compileConfidenceWorkerTool();
});

test.after(() => {
  setWorkerMaxMemoryBytesForTest(null);
  setNextWorkerTestAction(null);
  shutdownEngineWorkerSync();
});

test('worker default is enabled and TRACE_ENGINE_WORKER=0 disables worker; outputs are byte-identical', () => {
  const saved = process.env.TRACE_ENGINE_WORKER;
  try {
    delete process.env.TRACE_ENGINE_WORKER;
    assert.equal(isEngineWorkerEnabled(), true);

    const alphaInput = { id: 'alpha-1', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' };
    process.env.TRACE_ENGINE_WORKER = '0';
    assert.equal(isEngineWorkerEnabled(), false);
    const coldOut = evaluateAll(fixtureAlpha(), alphaInput);

    process.env.TRACE_ENGINE_WORKER = '1';
    assert.equal(isEngineWorkerEnabled(), true);
    const warmOut = evaluateAll(fixtureAlpha(), alphaInput);

    assert.equal(JSON.stringify(warmOut.catalog), JSON.stringify(coldOut.catalog));
    assert.equal(JSON.stringify(warmOut.efModel), JSON.stringify(coldOut.efModel));
    assert.equal(JSON.stringify(warmOut.dataSyntax), JSON.stringify(coldOut.dataSyntax));
    assert.equal(JSON.stringify(warmOut.mapped), JSON.stringify(coldOut.mapped));
    assert.ok(getEngineWorkerStats().pid > 0);
    assert.ok(getEngineWorkerStats().cachedFiles > 100);
  } finally {
    if (saved === undefined) delete process.env.TRACE_ENGINE_WORKER;
    else process.env.TRACE_ENGINE_WORKER = saved;
  }
});

test('Negatif (1): worker istek ortasinda oldurulur -> eski tek-atim yoluna duser, sonuc byte-ayni, worker yeniden baslar', () => {
  const alphaInput = { id: 'alpha-kill', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' };
  const baseline = createConfidenceMapper(fixtureAlpha(), {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  })(alphaInput);

  const statsBefore = getEngineWorkerStats();
  assert.ok(statsBefore.pid > 0);

  // Trigger mid-request SIGKILL on the next worker request
  setNextWorkerTestAction({ mode: 'kill_mid_request', delayMs: 10, sleepMs: 400 });
  const killedResult = createConfidenceMapper(fixtureAlpha(), {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  })(alphaInput);

  assert.equal(JSON.stringify(killedResult), JSON.stringify(baseline), 'Fallback result must be byte-identical after mid-request kill');
  const statsAfter = getEngineWorkerStats();
  assert.ok(statsAfter.fallbacks > statsBefore.fallbacks, 'Fallback counter must increment on mid-request kill');
  assert.equal(statsAfter.lastFallbackReason, 'WORKER_EXITED_DURING_REQUEST');
  assert.ok(statsAfter.pid > 0 && statsAfter.pid !== statsBefore.pid, 'Worker must restart with a new PID');
});

test('Negatif (2): bozuk JSON cevap -> eski tek-atim yoluna duser, sonuc byte-ayni, worker yeniden baslar', () => {
  const alphaInput = { id: 'alpha-corrupt', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' };
  const baseline = createConfidenceMapper(fixtureAlpha(), {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  })(alphaInput);

  const statsBefore = getEngineWorkerStats();

  // Trigger corrupt JSON line from worker on the next request
  setNextWorkerTestAction({ mode: 'corrupt_json' });
  const corruptResult = createConfidenceMapper(fixtureAlpha(), {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  })(alphaInput);

  assert.equal(JSON.stringify(corruptResult), JSON.stringify(baseline), 'Fallback result must be byte-identical on corrupt JSON');
  const statsAfter = getEngineWorkerStats();
  assert.ok(statsAfter.fallbacks > statsBefore.fallbacks, 'Fallback counter must increment on corrupt JSON');
  assert.equal(statsAfter.lastFallbackReason, 'WORKER_PROTOCOL_CORRUPT');
  assert.ok(statsAfter.pid > 0 && statsAfter.pid !== statsBefore.pid, 'Worker must restart after protocol corruption');
});

test('Negatif (3): iki farkli fixture ardisik -> tip veya durum sizintisi yok', () => {
  const betaInputPing = { id: 'beta-ping', page: '/Beta/Index', selector: '#btn-beta', interaction: 'submit' };
  const betaInputLeak = { id: 'beta-leak', page: '/Beta/Index', selector: '#btn-leak', interaction: 'submit' };

  // Baseline for Beta in one-shot mode without Alpha ever running in that process
  const saved = process.env.TRACE_ENGINE_WORKER;
  let betaColdCatalog, betaColdPing, betaColdLeak;
  try {
    process.env.TRACE_ENGINE_WORKER = '0';
    betaColdCatalog = buildConfidenceCatalog(fixtureBeta(), { semantic: true });
    const coldMapper = createConfidenceMapper(fixtureBeta(), {
      semantic: true,
      metadata: { types: [], assemblies: [], semanticBinaries: [] }
    });
    betaColdPing = coldMapper(betaInputPing);
    betaColdLeak = coldMapper(betaInputLeak);
  } finally {
    if (saved === undefined) delete process.env.TRACE_ENGINE_WORKER;
    else process.env.TRACE_ENGINE_WORKER = saved;
  }

  // Now run Alpha then Beta consecutively on the same warm worker process
  buildConfidenceCatalog(fixtureAlpha(), { semantic: true });
  const pidBefore = getEngineWorkerStats().pid;
  const betaWarmCatalog = buildConfidenceCatalog(fixtureBeta(), { semantic: true });
  const warmMapper = createConfidenceMapper(fixtureBeta(), {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  });
  const betaWarmPing = warmMapper(betaInputPing);
  const betaWarmLeak = warmMapper(betaInputLeak);
  const pidAfter = getEngineWorkerStats().pid;

  assert.equal(pidBefore, pidAfter, 'Both fixtures ran on the exact same worker PID');
  assert.equal(JSON.stringify(betaWarmCatalog), JSON.stringify(betaColdCatalog), 'Beta catalog must be byte-identical after Alpha');
  assert.equal(JSON.stringify(betaWarmPing), JSON.stringify(betaColdPing), 'Beta ping chain must be byte-identical');
  assert.equal(JSON.stringify(betaWarmLeak), JSON.stringify(betaColdLeak), 'Beta leak chain must be byte-identical');

  // Verify Alpha types do not exist in Beta catalog and Beta's reference to App.IAlphaService is unresolved
  assert.equal(betaWarmCatalog.types.some(t => t.name === 'AlphaController' || t.name === 'AlphaService'), false);
  const serviceLink = betaWarmLeak.links.find(l => l.kind === 'SERVICE');
  assert.ok(!serviceLink || serviceLink.confidence < 0.9, 'Unresolved Alpha type in Beta must not resolve');
});

test('Negatif (4): 100 ardisik istek -> bellek siniri ve otomatik yeniden baslatma, tum sonuclar byte-ayni', () => {
  const baseSources = fixtureAlpha();
  const baseline = buildDataSyntax(baseSources);

  // Set memory limit to 1 MiB so worker restarts when memory threshold is exceeded,
  // then raise to normal limit and complete 100 consecutive requests.
  const statsStart = getEngineWorkerStats();
  setWorkerMaxMemoryBytesForTest(1024 * 1024);

  try {
    for (let i = 0; i < 100; i++) {
      if (i === 5) {
        // After proving 5 memory-limit restarts, set to 1.5 GiB for the remaining 95 requests
        setWorkerMaxMemoryBytesForTest(null);
      }
      const mutated = new Map(baseSources);
      mutated.set('App/Alpha.cs', baseSources.get('App/Alpha.cs') + `\n// seq-${i}`);
      const res = buildDataSyntax(mutated);
      assert.equal(JSON.stringify(res), JSON.stringify(baseline), `Request ${i} must be byte-identical`);
    }
  } finally {
    setWorkerMaxMemoryBytesForTest(null);
  }

  const statsEnd = getEngineWorkerStats();
  assert.ok(statsEnd.requests - statsStart.requests >= 100, 'At least 100 requests processed');
  assert.ok(statsEnd.restarts - statsStart.restarts >= 5, 'Memory limit must trigger automatic worker restarts');
  assert.equal(statsEnd.lastRestartReason, 'MEMORY_LIMIT');
  assert.ok(statsEnd.lastMemoryBytes < 1536 * 1024 * 1024, 'Worker memory stays below 1.5 GB');
});

test('Negatif (5): Node sureci cikisinda .NET worker sureci kalmiyor (zombi yok)', () => {
  const script = `
    import { buildConfidenceCatalog } from './packages/csharp-dotnet-adapter/src/confidence-catalog.js';
    import { getEngineWorkerStats } from './packages/csharp-dotnet-adapter/src/confidence-engine-worker.js';
    const s = new Map([
      ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
      ['App/Program.cs', 'public class C { public int X() => 1; }']
    ]);
    buildConfidenceCatalog(s, { semantic: true });
    console.log(JSON.stringify({ pid: getEngineWorkerStats().pid }));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true
  }).trim();
  const { pid } = JSON.parse(out);
  assert.ok(Number.isInteger(pid) && pid > 0, `Expected valid .NET worker PID, got ${pid}`);

  // Wait briefly for OS process table cleanup on Windows, then verify process is dead
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err.code === 'ESRCH') alive = false;
  }
  assert.equal(alive, false, `.NET worker process ${pid} must not remain alive after parent Node process exits`);
});

test('istek basina zaman asimi -> eski tek-atim yoluna duser, sonuc byte-ayni, worker yeniden baslar', () => {
  const baseSources = fixtureAlpha();
  const baseline = buildDataSyntax(baseSources);
  const statsBefore = getEngineWorkerStats();

  // Trigger a request timeout inside worker
  setNextWorkerTestAction({ mode: 'timeout', timeoutMs: 250, sleepMs: 1500 });
  const timedOutResult = buildDataSyntax(baseSources);

  assert.equal(JSON.stringify(timedOutResult), JSON.stringify(baseline), 'Fallback result must be byte-identical after timeout');
  const statsAfter = getEngineWorkerStats();
  assert.ok(statsAfter.fallbacks > statsBefore.fallbacks, 'Fallback counter must increment on timeout');
  assert.equal(statsAfter.lastFallbackReason, 'WORKER_REQUEST_TIMEOUT');
  assert.ok(statsAfter.pid > 0 && statsAfter.pid !== statsBefore.pid, 'Worker must restart with a new PID after timeout');
});

test('package-conf-map.mjs ile paketlenen motor bundled dotnet runtime ile worker kullanir', { skip: process.platform !== 'win32' }, () => {
  const scratch = mkdtempSync(join(tmpdir(), 'trace-worker-pkg-'));
  try {
    const pkgDir = join(scratch, 'pkg');
    const repoDir = join(scratch, 'repo');
    const outDir = join(scratch, 'out');
    const casesPath = join(scratch, 'cases.json');
    for (const [relPath, text] of fixtureAlpha()) {
      const full = join(repoDir, relPath);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text, 'utf8');
    }
    writeFileSync(casesPath, JSON.stringify([{ id: 'pkg-alpha', page: '/Alpha/Index', selector: '#btn-alpha', interaction: 'submit' }]), 'utf8');

    execFileSync(process.execPath, ['scripts/package-conf-map.mjs', '--out', pkgDir], {
      cwd: repoRoot,
      windowsHide: true,
      timeout: 120000,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const probe = `
      import { pathToFileURL } from 'node:url';
      import { join } from 'node:path';
      const [pkg, repo, cases, out] = process.argv.slice(1);
      const { traceConfMap } = await import(pathToFileURL(join(pkg, 'packages/cli/src/conf-map.js')).href);
      const { getEngineWorkerStats } = await import(pathToFileURL(join(pkg, 'packages/csharp-dotnet-adapter/src/confidence-engine-worker.js')).href);
      const summary = traceConfMap({ repo, cases, out });
      console.log(JSON.stringify({ total: summary.total, stats: getEngineWorkerStats() }));
    `;
    const raw = execFileSync(join(pkgDir, 'runtime/node/node.exe'), ['--input-type=module', '-e', probe, pkgDir, repoDir, casesPath, outDir], {
      cwd: scratch,
      windowsHide: true,
      timeout: 120000,
      encoding: 'utf8',
      env: {
        ...process.env,
        DOTNET_ROOT: join(pkgDir, 'runtime/dotnet'),
        DOTNET_ROOT_X64: join(pkgDir, 'runtime/dotnet'),
        DOTNET_MULTILEVEL_LOOKUP: '0',
        NODE_OPTIONS: '',
        NODE_PATH: ''
      }
    }).trim();
    const parsed = JSON.parse(raw);
    assert.equal(parsed.total, 1);
    assert.ok(parsed.stats.workerHits >= 3, `Expected packaged worker hits >= 3, got ${JSON.stringify(parsed.stats)}`);
    assert.equal(parsed.stats.fallbacks, 0, `Expected 0 fallbacks in packaged worker, got ${JSON.stringify(parsed.stats)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});


