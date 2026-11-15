import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { enterpriseFixture } from './fixtures/conf-map-cov45-fix2.mjs';
import { boundedFrameworkArguments } from '../packages/csharp-dotnet-adapter/src/confidence-di-framework-catalog.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

function build(s) {
  const packages = mkdtempSync(join(tmpdir(), 'trace-cov45-fix2-packages-'));
  const previous = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = packages;
  try {
    assert.deepEqual(readdirSync(packages), []);
    const c = buildConfidenceCatalog(s, { semantic: true, binaries: [] });
    for (const p of c.semanticProjects) assert.ok(!p.references.some(n => /^(?:Refit|Asp\.Versioning|AutoMapper|MediatR|FluentValidation|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(n)), p.file);
    assert.deepEqual(readdirSync(packages), [], 'analysis must not restore packages');
    return c;
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
    // Delete only the directory returned by mkdtempSync above.
    rmSync(packages, { recursive: true, force: true });
  }
}

test('R39 FIX2 literal enterprise reproduction without package cache', () => {
  const s = enterpriseFixture(), c = build(s);
  assert.deepEqual(c.diUnverifiedProjects, []);
  const mapper = c.singleServiceRegistrations.find(r => r.contract === 'IMapper');
  assert.equal(mapper.implementation, null, 'opaque CreateMapper result must not acquire its receiver type');
  assert.equal(mapper.bindingUnverified, true);
  assert.equal(c.singleServiceRegistrations.find(r => r.contract.endsWith('.KalemGateway')).mutationUnverified, false);
  const r = createConfidenceMapper(s, { semantic: true, efModel: null, metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c })({ id: 'browse', page: '/Desk', selector: '#browse', interaction: 'click' });
  for (const kind of ['SERVICE', 'REFIT']) assert.ok(r.links.some(l => l.kind === kind && l.confidence >= .92), kind + ': ' + JSON.stringify(r.links));
  assert.ok(r.links.some(l => l.kind === 'SERVICE' && l.symbol.includes('KalemGateway.BrowseAsync') && l.confidence >= .92));
  const type = c.types.find(t => t.name === 'KalemlerController'), method = type.methods.find(m => m.name === 'Browse'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, s, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  for (const kind of ['SERVICE', 'REPOSITORY', 'DBSET', 'TABLE']) assert.ok(links.some(l => l.kind === kind && l.confidence >= .90), kind + ': ' + JSON.stringify(links));
});

test('R39 FIX2 literal sources discover zero package binaries in an empty cache', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-cov45-fix2-source-'));
  const packages = mkdtempSync(join(tmpdir(), 'trace-cov45-fix2-metadata-'));
  const previous = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = packages;
  try {
    const sources = enterpriseFixture();
    for (const [file, text] of sources) {
      const target = join(root, file); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, text);
    }
    const metadata = discoverConfMapMetadata(root, sources);
    assert.deepEqual(metadata.semanticBinaries, []);
    assert.deepEqual(metadata.assemblies, []);
    assert.deepEqual(readdirSync(packages), []);
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
    // Both targets are the exact directories returned by mkdtempSync above.
    rmSync(root, { recursive: true, force: true }); rmSync(packages, { recursive: true, force: true });
  }
});

test('R39 FIX2 option grammar bounds values for arbitrary option names', () => {
  for (const value of ['newUrlSegmentApiVersionReader()', 'newApiVersion(1,0)', 'true', '42', '"office"', 'System.StringComparison.Ordinal', 'int.MaxValue', 'newComposite(newApiVersion(1,0),"office")'])
    assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>{o.AnyOption=' + value + ';o.AnotherOption=false;}'], []), true, value);
  for (const value of ['sp.GetRequiredService<X>()', 'services', 'builder.Services', 'builder.Configuration', 'newReader(services)', 'newReader(sp)', 'MakeReader()', '$"{services.Clear()}"', 'o.Other', 'Constants.Getter()', 'newReader(1))', 'newReader((1)', 'newReader(1,,2)'])
    assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>{o.AnyOption=' + value + ';}'], []), false, value);
  assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>o.AnyOption=newReader()'], [{ name: 'Reader', qualifiedName: 'Reader', kind: 'ClassDeclaration' }]), false);
  assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>o.AnyOption=Constants.Value'], [{ name: 'Constants', qualifiedName: 'Constants', kind: 'ClassDeclaration' }]), false);
  assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>o.AnyOption=DefaultValue'], [], new Map([['DefaultValue', '42']])), true);
  assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>o.AnyOption=DefaultValue'], [], new Map([['DefaultValue', 'MakeValue()']])), false);
  assert.equal(boundedFrameworkArguments('AddApiVersioning', [], ['o=>o.AnyOption=DefaultValue'], [], new Map([['DefaultValue', 'DefaultValue']])), false);
});

test('R39 FIX2 a source scalar const is bounded in its own call scope', () => {
  const s = enterpriseFixture();
  s.set('Ornek.Api/Program.cs', s.get('Ornek.Api/Program.cs').replace('var builder =', 'const bool DefaultValue = true;\nvar builder =').replace('o.ApiVersionReader = new UrlSegmentApiVersionReader();', 'o.AnyOption = DefaultValue;'));
  assert.deepEqual(build(s).diUnverifiedProjects, []);
});

test('R39 FIX2 a sibling scope constant cannot authorize an opaque capture', () => {
  const s = enterpriseFixture();
  s.set('Ornek.Api/Program.cs', s.get('Ornek.Api/Program.cs').replace('var builder =', '{ const bool DefaultValue = true; }\nvar builder =').replace('o.ApiVersionReader = new UrlSegmentApiVersionReader();', 'o.AnyOption = DefaultValue;'));
  assert.ok(build(s).diUnverifiedProjects.includes('Ornek.Api'));
});

for (const [provider, pkg] of [['UseSqlite', 'Microsoft.EntityFrameworkCore.Sqlite'], ['UseSqlServer', 'Microsoft.EntityFrameworkCore.SqlServer'], ['UseNpgsql', 'Npgsql.EntityFrameworkCore.PostgreSQL'], ['UseInMemoryDatabase', 'Microsoft.EntityFrameworkCore.InMemory']])
  for (const scan of ['c.RegisterServicesFromAssemblyContaining<BrowseQuery>()', 'c.RegisterServicesFromAssembly(typeof(BrowseQuery).Assembly)'])
    test('R39 FIX2 provider and scan: ' + provider + ' / ' + scan, () => {
      const s = enterpriseFixture();
      s.set('Ornek.Core/Ornek.Core.csproj', s.get('Ornek.Core/Ornek.Core.csproj').replace('Microsoft.EntityFrameworkCore.Sqlite', pkg));
      s.set('Ornek.Core/Registration.cs', s.get('Ornek.Core/Registration.cs').replace('UseSqlite', provider).replace('c.RegisterServicesFromAssemblyContaining<BrowseQuery>()', scan));
      const c = build(s);
      assert.deepEqual(c.diUnverifiedProjects, []);
      assert.equal(c.singleServiceRegistrations.find(r => r.contract === 'Ornek.Core.KalemRepository').activationStatus, 'RESOLVED');
    });

for (const expression of ['new MapperConfiguration(c => c.AddProfile<KalemProfile>()).CreateMapper()', 'BuildMapper()', 'MakeMapper(c => c.AddProfile<KalemProfile>())', 'mapper', '(mapper)'])
  test('R39 FIX2 explicit instance contract stays isolated: ' + expression, () => {
    const s = enterpriseFixture();
    s.set('Ornek.Core/Registration.cs', s.get('Ornek.Core/Registration.cs').replace('new MapperConfiguration(c => c.AddProfile<KalemProfile>()).CreateMapper()', expression));
    const c = build(s);
    assert.deepEqual(c.diUnverifiedProjects, []);
    const registration = c.singleServiceRegistrations.find(r => r.contract === 'IMapper');
    assert.equal(registration.implementation, null);
    assert.equal(registration.mutationUnverified, true);
    assert.equal(c.singleServiceRegistrations.find(r => r.contract === 'Ornek.Core.KalemRepository').activationStatus, 'RESOLVED');
  });

for (const [name, file, from, to] of [
  ['unknown extension', 'Ornek.Api/Program.cs', 'builder.Services.AddControllers();', 'builder.Services.AddFooBar();'],
  ['missing versioning package', 'Ornek.Api/Ornek.Api.csproj', '<PackageReference Include="Asp.Versioning.Mvc" Version="6.4.1" />', ''],
  ['captured collection assignment', 'Ornek.Api/Program.cs', 'new UrlSegmentApiVersionReader()', 'builder.Services'],
  ['captured provider assignment', 'Ornek.Api/Program.cs', 'new UrlSegmentApiVersionReader()', 'sp.GetRequiredService<Reader>()'],
  ['constructor captures collection', 'Ornek.Api/Program.cs', 'new UrlSegmentApiVersionReader()', 'new UrlSegmentApiVersionReader(builder.Services)'],
  ['options execute helper', 'Ornek.Api/Program.cs', 'new UrlSegmentApiVersionReader()', 'MakeReader()'],
  ['options mutate collection', 'Ornek.Api/Program.cs', 'o.ApiVersionReader = new UrlSegmentApiVersionReader();', 'builder.Services.Clear();'],
  ['unknown TryAdd', 'Ornek.Web/Program.cs', 'builder.Services.AddControllersWithViews();', 'builder.Services.TryAddWithoutValidation("X", "Y");'],
  ['Scrutor scan', 'Ornek.Core/Registration.cs', 'services.AddScoped<ProcedureService>();', 'services.Scan(c => c.FromAssemblyOf<ProcedureService>());'],
  ['provider captures collection', 'Ornek.Core/Registration.cs', 'o.UseSqlite("Data Source=:memory:")', 'o.UseSqlite(Mutate(services))'],
]) test('R39 FIX2 enterprise negative: ' + name, () => {
  const s = enterpriseFixture(); assert.ok(s.get(file).includes(from)); s.set(file, s.get(file).replace(from, to));
  const c = build(s);
  assert.ok(c.diUnverifiedProjects.length > 0, name);
});

test('R39 FIX2 a source header lookalike is not the BCL exclusion', () => {
  const s = enterpriseFixture();
  s.set('Ornek.Web/Clients/PortalHeaderHandler.cs', s.get('Ornek.Web/Clients/PortalHeaderHandler.cs').replace('request.Headers.TryAddWithoutValidation', 'new FakeHeaders().TryAddWithoutValidation') + '\nclass FakeHeaders { public bool TryAddWithoutValidation(string name, string value) => true; }');
  assert.ok(build(s).diUnverifiedProjects.includes('Ornek.Web'));
});

for (const [name, extra] of [
  ['ambiguous nested response handlers', 'public class OtherHandler : IRequestHandler<BrowseQuery, List<KalemDto>> { public Task<List<KalemDto>> Handle(BrowseQuery request, CancellationToken ct) => Task.FromResult(new List<KalemDto>()); }'],
  ['different nested response', 'public class OtherQuery : IRequest<List<SaveRequest>> {}'],
]) test('R39 FIX2 mediator response remains exact: ' + name, () => {
  const s = enterpriseFixture();
  s.set('Ornek.Core/Domain.cs', s.get('Ornek.Core/Domain.cs') + '\n' + extra);
  if (name === 'different nested response') s.set('Ornek.Core/Domain.cs', s.get('Ornek.Core/Domain.cs').replace('BrowseQuery : IRequest<List<KalemDto>>', 'BrowseQuery : IRequest<List<SaveRequest>>'));
  const c = build(s), type = c.types.find(t => t.name === 'KalemlerController'), method = type.methods.find(m => m.name === 'Browse'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, s, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  assert.ok(!links.some(l => l.kind === 'SERVICE' && l.confidence >= .90), JSON.stringify(links));
});
