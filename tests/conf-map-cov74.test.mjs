import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveConfMapErrorCode, formatConfMapError, confMapMessages } from '../packages/cli/src/conf-map-messages.js';
import { resolveConfidenceTimeoutMs, resolveConfidenceMaxBuffer } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';

test('cov74: resolveConfMapErrorCode classifies timeout and memory limits into clean Turkish messages', () => {
  const timeoutErr1 = new Error('spawnSync ETIMEDOUT');
  timeoutErr1.code = 'ETIMEDOUT';
  assert.equal(resolveConfMapErrorCode(timeoutErr1), 'CONF_MAP_TIMEOUT');
  assert.ok(formatConfMapError(timeoutErr1).includes('TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS'));

  const timeoutErr2 = new Error('ESOCKETTIMEDOUT');
  timeoutErr2.code = 'ESOCKETTIMEDOUT';
  assert.equal(resolveConfMapErrorCode(timeoutErr2), 'CONF_MAP_TIMEOUT');

  const timeoutErr3 = new Error('CONF_MAP_TIMEOUT');
  assert.equal(resolveConfMapErrorCode(timeoutErr3), 'CONF_MAP_TIMEOUT');

  const memErr1 = new Error('Worker terminated due to memory');
  memErr1.code = 'ERR_WORKER_OUT_OF_MEMORY';
  assert.equal(resolveConfMapErrorCode(memErr1), 'CONF_MAP_MEMORY_LIMIT');
  assert.ok(formatConfMapError(memErr1).includes('TRACE_ENGINE_WORKER_MAX_MEMORY_MB'));

  const memErr2 = new Error('JavaScript heap out of memory');
  assert.equal(resolveConfMapErrorCode(memErr2), 'CONF_MAP_MEMORY_LIMIT');

  const genericErr = new Error('Some random unexpected error');
  assert.equal(resolveConfMapErrorCode(genericErr), 'CONF_MAP_FAILED');
  assert.equal(formatConfMapError(genericErr), 'CONF_MAP_FAILED: ' + confMapMessages.CONF_MAP_FAILED);
});

test('cov74: resolveConfidenceTimeoutMs and resolveConfidenceMaxBuffer scale with workload and respect env', () => {
  const prevEnv = process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS;
  try {
    delete process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS;
    const smallTimeout = resolveConfidenceTimeoutMs(50);
    const largeTimeout = resolveConfidenceTimeoutMs(3500);
    assert.ok(smallTimeout >= 300000, 'small workload has at least 300s baseline timeout');
    assert.ok(largeTimeout >= 900000, '3500 files gets scaled timeout for large repos');
    assert.ok(largeTimeout > smallTimeout, 'scales monotonically with file count');

    process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS = '600000';
    assert.equal(resolveConfidenceTimeoutMs(3500), 600000, 'env override takes precedence');

    const smallBuffer = resolveConfidenceMaxBuffer(10);
    const largeBuffer = resolveConfidenceMaxBuffer(4000);
    assert.ok(largeBuffer >= 128 * 1024 * 1024, 'large repo gets expanded maxBuffer');
    assert.ok(largeBuffer > smallBuffer);
  } finally {
    if (prevEnv !== undefined) process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS = prevEnv;
    else delete process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS;
  }
});

test('cov74: partial analysis isolates broken project, continues other projects, caps links <= 0.65 fail-closed', () => {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', `using Microsoft.AspNetCore.Builder;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.MapControllers();`],
    ['Web/Controllers/CleanController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("clean")]
public class CleanController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
}`],
    ['Web/Views/Clean/Index.cshtml', '<a id="cleanLink" href="/clean">Clean</a>'],
    ['Broken/Broken.csproj', '<Project Sdk="Microsoft.NET.Sdk"><BrokenXml'],
    ['Broken/Controllers/BrokenController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Broken;
[Route("broken")]
public class BrokenController : Controller {
    [HttpGet("")] public IActionResult Index() => View();
}`],
    ['Broken/Views/Broken/Index.cshtml', '<a id="brokenLink" href="/broken">Broken</a>'],
    ['Broken/BadSyntax.cs', `namespace Broken;
class BadSyntax {
    public void Incomplete(
`]
  ]);

  let catalogReceived = null;
  const metadata = { warnings: [], semanticBinaries: [] };
  const mapper = createConfidenceMapper(sources, {
    semantic: true,
    metadata,
    onCatalog: c => { catalogReceived = c; }
  });

  assert.ok(catalogReceived, 'catalog received despite broken project');
  const brokenProject = (catalogReceived.semanticProjects || []).find(p => p.file?.includes('Broken'));
  assert.ok(brokenProject, 'broken project tracked in semanticProjects');
  assert.ok(brokenProject.status === 'PROJECT_UNAVAILABLE' || brokenProject.status === 'UNAVAILABLE' || brokenProject.errors < 0, 'broken project marked incomplete/unavailable');

  // Verify that clean project interactions still work
  const resultClean1 = mapper({ id: 'clean-1', page: '/clean', selector: '#cleanLink', interaction: 'click' });
  assert.ok(resultClean1, 'clean interaction mapped successfully');
  assert.ok(resultClean1.links.length > 0, 'has links');

  // Verify determinism: identical input produces identical result
  const resultClean2 = mapper({ id: 'clean-1', page: '/clean', selector: '#cleanLink', interaction: 'click' });
  assert.deepEqual(resultClean1, resultClean2, 'deterministic output for identical input');

  // Verify links in broken project are capped <= 0.65 with reason CONF_MAP_SEMANTIC_MODEL_INCOMPLETE
  const resultBroken = mapper({ id: 'broken-1', page: '/broken', selector: '#brokenLink', interaction: 'click' });
  assert.ok(resultBroken, 'broken project interaction mapped without throwing');
  const brokenLinks = resultBroken.links.filter(l => l.file?.startsWith('Broken/'));
  assert.ok(brokenLinks.length > 0, 'broken links exist');
  for (const bl of brokenLinks) {
    assert.ok(bl.confidence <= 0.65, `link confidence ${bl.confidence} must be <= 0.65`);
    assert.ok(bl.reasons.includes('CONF_MAP_SEMANTIC_MODEL_INCOMPLETE'), 'must include CONF_MAP_SEMANTIC_MODEL_INCOMPLETE');
  }
  assert.equal(resultBroken.reviewRequired, true, 'reviewRequired must be true for incomplete project links');
});

test('cov74: trace-error.log is written to output dir on failure, sanitizing repository paths', () => {
  const tempBase = mkdtempSync(join(tmpdir(), 'cov74-err-test-'));
  const repo = join(tempBase, 'repo');
  const out = join(tempBase, 'out');
  mkdirSync(repo);
  mkdirSync(join(repo, 'Web', 'Controllers'), { recursive: true });
  mkdirSync(join(repo, 'Web', 'Views', 'Home'), { recursive: true });
  writeFileSync(join(repo, 'Web', 'Web.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(join(repo, 'Web', 'Program.cs'), 'var builder = WebApplication.CreateBuilder(args);');
  writeFileSync(join(repo, 'Web', 'Controllers', 'HomeController.cs'), 'using Microsoft.AspNetCore.Mvc;\n[Route("home")]\npublic class HomeController : Controller { [HttpGet("")] public IActionResult Index() => View(); }');
  writeFileSync(join(repo, 'Web', 'Views', 'Home', 'Index.cshtml'), '<button id="btn" onclick="alert(1)">Click</button>');

  // Deliberately pass a failing engine to runTraceMap
  const failingEngine = () => {
    const err = new Error(`Csharp engine crash at ${repo}/Web/Controllers/Failed.cs with ETIMEDOUT`);
    err.code = 'ETIMEDOUT';
    throw err;
  };

  assert.throws(() => {
    runTraceMap({
      repo,
      out,
      engine: failingEngine,
      progress: () => {}
    });
  }, (err) => {
    return err.code === 'ETIMEDOUT';
  });

  const logFile = join(out, 'trace-error.log');
  assert.ok(existsSync(logFile), 'trace-error.log exists in output dir');
  const logContent = readFileSync(logFile, 'utf8');
  assert.ok(logContent.includes('CONF_MAP_TIMEOUT'), 'classified error code in log');
  assert.ok(!logContent.includes(repo), 'customer repo path is sanitized from log');
  assert.ok(logContent.includes('[REPO]'), 'sanitized [REPO] placeholder present in log');
});
