import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { enterpriseLegacyFixture } from './fixtures/conf-map-cov45-fix3.mjs';

function run(s) {
  const packages = mkdtempSync(join(tmpdir(), 'trace-cov45-fix3-packages-'));
  const previous = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = packages;
  try {
    assert.deepEqual(readdirSync(packages), []);
    const c = buildConfidenceCatalog(s, { semantic: true, binaries: [] });
    for (const p of c.semanticProjects) assert.ok(!p.references.some(n => /^(?:Refit|Asp\.Versioning|AutoMapper|MediatR|FluentValidation|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(n)), p.file);
    const map = createConfidenceMapper(s, { semantic: true, efModel: null,
      metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c });
    const results = Object.fromEntries(['browse', 'history', 'detail'].map(id => [id,
      map({ id, page: '/Desk', selector: '#' + id, interaction: 'click' })]));
    assert.deepEqual(readdirSync(packages), [], 'analysis must not restore packages');
    return { c, results };
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
    // Only the exact directory returned by mkdtempSync above is removed.
    rmSync(packages, { recursive: true, force: true });
  }
}

function highEnterprise(s, t) {
  const { c, results } = run(s);
  t.diagnostic(JSON.stringify({ diUnverifiedProjects: c.diUnverifiedProjects,
    links: Object.fromEntries(Object.entries(results).map(([id, r]) => [id,
      r.links.filter(l => ['SERVICE', 'REFIT', 'API_ACTION'].includes(l.kind)).map(({ kind, symbol, confidence }) => ({ kind, symbol, confidence }))])) }));
  assert.deepEqual(c.diUnverifiedProjects, []);
  assert.ok(c.semanticProjects.every(p => ['AVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(p.status)));
  assert.equal(c.singleServiceRegistrations.find(r => r.contract === 'Ornek.Core.KalemRepository').activationStatus, 'RESOLVED');
  assert.ok(results.browse.links.some(l => l.kind === 'SERVICE' && l.symbol.includes('KalemGateway.BrowseAsync') && l.confidence >= .92));
  assert.ok(results.browse.links.some(l => l.kind === 'REFIT' && l.confidence >= .92));
  for (const [id, name] of [['history', 'HistoryClient'], ['detail', 'DetailClient']]) {
    const r = results[id];
    assert.ok(r.links.some(l => l.kind === 'SERVICE' && l.symbol.includes(name + '.ReadAsync') && l.confidence >= .92), JSON.stringify(r.links));
    assert.ok(r.links.some(l => l.kind === 'API_ACTION' && l.file === 'Ornek.Api/ClientController.cs' && l.confidence >= .92), JSON.stringify(r.links));
    assert.ok(!r.links.some(l => l.reasons.includes('HTTPCLIENT_CONFIGURATION_AMBIGUOUS')));
  }
}

for (const major of [7, 6, 8]) test(`R39 FIX3 net${major}.0 literal enterprise without package cache`, t => {
  highEnterprise(enterpriseLegacyFixture(major), t);
});

test('R39 FIX3 missing modern pack also preserves an exact assembly source reference', t => {
  const s = enterpriseLegacyFixture(7), file = 'Ornek.Web/Ornek.Web.csproj';
  s.set(file, s.get(file).replace('<ProjectReference Include="../Ornek.Core/Ornek.Core.csproj" />', '<Reference Include="Ornek.Core" />'));
  highEnterprise(s, t);
});

for (const major of [7, 6]) {
  for (const [name, from, to] of [
    ['unsupported provider version', `Version="${major}.0.0"`, 'Version="99.0.0"'],
    ['captured collection', 'o.UseSqlite("Data Source=:memory:")', 'o.UseSqlite(Mutate(services))'],
  ]) test(`R39 FIX3 net${major} remains closed: ${name}`, () => {
    const s = enterpriseLegacyFixture(major);
    const file = name === 'captured collection' ? 'Ornek.Core/Registration.cs' : 'Ornek.Core/Ornek.Core.csproj';
    assert.ok(s.get(file).includes(from)); s.set(file, s.get(file).replace(from, to));
    const { c } = run(s);
    assert.ok(c.diUnverifiedProjects.includes('Ornek.Core'));
    assert.notEqual(c.singleServiceRegistrations.find(r => r.contract === 'Ornek.Core.KalemRepository').activationStatus, 'RESOLVED');
  });

  for (const missing of [false, true]) test(`R39 FIX3 net${major} remains closed: ${missing ? 'missing' : 'conditional'} dependency project`, () => {
    const s = enterpriseLegacyFixture(major), file = 'Ornek.Core/Ornek.Core.csproj';
    if (missing) s.delete(file);
    else s.set(file, s.get(file).replace('<TargetFramework>', '<TargetFramework Condition="true">'));
    const { c, results } = run(s);
    assert.equal(c.semanticProjects.find(p => p.file === 'Ornek.Web/Ornek.Web.csproj').status, 'PROJECT_REFERENCE_UNAVAILABLE');
    assert.ok(!results.browse.links.some(l => l.kind === 'SERVICE' && l.confidence >= .9));
  });

  for (const duplicate of [false, true]) test(`R39 FIX3 net${major} remains closed: ${duplicate ? 'same typed client registered twice' : 'configuration mutation'}`, () => {
    const s = enterpriseLegacyFixture(major), file = 'Ornek.Web/Program.cs';
    const extra = duplicate
      ? 'builder.Services.AddHttpClient<HistoryClient>(c => c.BaseAddress = new Uri("https://other.invalid"));'
      : 'builder.Configuration["KalemApi:BaseUrl"] = "https://other.invalid";';
    s.set(file, s.get(file).replace('var app =', extra + '\nvar app ='));
    const { results } = run(s), r = results.history;
    assert.ok(!r.links.some(l => l.kind === 'API_ACTION' && l.confidence >= .9), JSON.stringify(r.links));
    // Source collection marks the client uncertain before the destination's
    // configuration-file guard runs, for either mutation or duplicate setup.
    assert.ok(r.links.some(l => l.kind === 'API_ACTION' && l.confidence === 0 && l.reasons.includes('HTTPCLIENT_BASEADDRESS_AMBIGUOUS')), JSON.stringify(r.links));
    assert.ok(r.links.some(l => l.kind === 'SERVICE' && l.symbol.includes('HistoryClient.ReadAsync') && l.confidence <= .65), JSON.stringify(r.links));
  });
}
