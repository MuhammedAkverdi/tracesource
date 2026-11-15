import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { enterpriseFixture } from './fixtures/conf-map-cov45-fix2.mjs';

// R37 URL-version matching and R39's real three-project, package-free setup
// must work in the same trace, including R42's scoped negative evidence.
function fixture() {
  const sources = new Map([...enterpriseFixture()].map(([file, text]) => [
    file.replaceAll('Ornek.Core', 'Ornek.Domain').replaceAll('Kalemler', 'VaultOrders'),
    text.replaceAll('Ornek.Core', 'Ornek.Domain').replaceAll('Kalemler', 'VaultOrders')
  ]));
  edit(sources, 'Ornek.Api/VaultOrdersController.cs', 'using MediatR;', 'using MediatR; using Asp.Versioning;');
  edit(sources, 'Ornek.Api/VaultOrdersController.cs', '[Route("api/v1/VaultOrders")]', '[ApiController] [ApiVersion("1.0")] [Route("api/v{version:apiVersion}/[controller]")]');
  edit(sources, 'Ornek.Api/VaultOrdersController.cs', '[HttpGet]', '[HttpPost]');
  edit(sources, 'Ornek.Web/Clients/KalemGateway.cs', '[Get("/api/v1/VaultOrders")]', '[Post("/api/v1/VaultOrders")]');
  return sources;
}
function edit(sources, file, from, to) {
  assert.ok(sources.get(file)?.includes(from), 'fixture mutation: ' + from);
  sources.set(file, sources.get(file).replace(from, to));
}
function run(sources) {
  const packages = mkdtempSync(join(tmpdir(), 'trace-int6-empty-packages-'));
  const previous = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = packages;
  try {
    assert.deepEqual(readdirSync(packages), []);
    const catalog = buildConfidenceCatalog(sources, { semantic: true, binaries: [] });
    for (const project of catalog.semanticProjects) {
      assert.ok(!project.references.some(name => /^(?:Refit|Asp\.Versioning|AutoMapper|MediatR|FluentValidation|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(name)), project.file);
    }
    const result = createConfidenceMapper(sources, {
      semantic: true, efModel: null,
      metadata: { types: [], assemblies: [], semanticBinaries: [] },
      catalogBuilder: () => catalog
    })({ id: 'int6', page: '/Desk', selector: '#browse', interaction: 'click' });
    assert.deepEqual(readdirSync(packages), [], 'analysis must not restore packages');
    return { result, catalog };
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
    // This is exactly the synthetic directory returned by mkdtempSync above.
    rmSync(packages, { recursive: true, force: true });
  }
}
function full({ result, catalog }) {
  assert.deepEqual(catalog.diUnverifiedProjects, []);
  let previous = -1;
  for (const kind of ['WEB_ACTION', 'SERVICE', 'REFIT', 'API_ACTION', 'REPOSITORY', 'DBSET', 'TABLE']) {
    const at = result.links.findIndex((link, index) => index > previous && link.kind === kind && link.confidence >= .92);
    assert.ok(at > previous, kind + ': ' + JSON.stringify(result.links));
    previous = at;
  }
  assert.ok(result.links.some(link => link.kind === 'API_ACTION' && link.file === 'Ornek.Api/VaultOrdersController.cs' && link.symbol.includes('VaultOrdersController.Browse(')));
  assert.ok(!result.links.some(link => link.kind === 'EXTERNAL_SERVICE'), JSON.stringify(result.links));
  assert.ok(result.chainConfidence >= .90, JSON.stringify(result.links));
}

test('int6 R37 + R39: net8 Web/Api/Domain, Asp.Versioning 6.4.1 and transitive Refit 7.0.0 continue to the table without packages', () => full(run(fixture())));

test('int6 version mismatch cannot acquire a high-confidence API action', () => {
  const sources = fixture();
  edit(sources, 'Ornek.Web/Clients/KalemGateway.cs', '/api/v1/VaultOrders', '/api/v3/VaultOrders');
  const { result } = run(sources);
  assert.ok(!result.links.some(link => link.kind === 'API_ACTION' && link.confidence >= .90), JSON.stringify(result.links));
  assert.ok(result.links.some(link => link.kind === 'EXTERNAL_SERVICE' && link.reasons.includes('API_ROUTE_ZERO_CANDIDATES')));
});

test('int6 duplicate versioned controllers stay ambiguous', () => {
  const sources = fixture();
  sources.set('Ornek.Api/Duplicate.cs', sources.get('Ornek.Api/VaultOrdersController.cs').replace('namespace Ornek.Api;', 'namespace Ornek.Api.Other;'));
  const { result } = run(sources);
  assert.ok(!result.links.some(link => link.kind === 'API_ACTION' && link.confidence >= .90), JSON.stringify(result.links));
});

test('int6 source version attribute shadow cannot certify an API action', () => {
  const sources = fixture();
  sources.set('Ornek.Api/Shadow.cs', 'namespace Ornek.Api; public class ApiVersionAttribute:System.Attribute { public ApiVersionAttribute(string version) {} }');
  const { result } = run(sources);
  assert.ok(!result.links.some(link => link.kind === 'API_ACTION' && link.confidence >= .90), JSON.stringify(result.links));
});

test('int6 R42 URI rewriting caps the otherwise proven versioned Refit trace', () => {
  const sources = fixture();
  edit(sources, 'Ornek.Web/Clients/PortalHeaderHandler.cs', 'request.Headers.TryAddWithoutValidation("X-Ch", "office");', 'request.RequestUri = new Uri("https://other.invalid/legacy");');
  const { result } = run(sources);
  for (const kind of ['REFIT', 'API_ACTION', 'REPOSITORY', 'TABLE']) {
    const links = result.links.filter(link => link.kind === kind && link.symbol);
    assert.ok(links.length > 0, kind + ': ' + JSON.stringify(result.links));
    assert.ok(links.every(link => link.confidence <= .65 && link.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST')), JSON.stringify(links));
  }
  assert.ok(result.chainConfidence <= .65);
});

test('int6 unknown registration retains the R39 project guard', () => {
  const sources = fixture();
  edit(sources, 'Ornek.Web/Program.cs', 'builder.Services.AddControllersWithViews();', 'builder.Services.AddControllersWithViews(); builder.Services.AddUnknownBankServices();');
  const { result, catalog } = run(sources);
  assert.ok(catalog.diUnverifiedProjects.includes('Ornek.Web'));
  assert.ok(result.chainConfidence < .90, JSON.stringify(result.links));
});
