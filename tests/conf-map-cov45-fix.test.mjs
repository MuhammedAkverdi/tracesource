import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { supplementDi } from '../packages/csharp-dotnet-adapter/src/confidence-di.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { refitPackageRecipe } from '../packages/multi-repo-workspace/src/confidence-refit-recipe.js';
import { packageFreeFixture, input } from './fixtures/conf-map-cov45-fix.mjs';

function withoutPackages(run) {
  const packages = mkdtempSync(join(tmpdir(), 'trace-cov45-empty-packages-'));
  const previous = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = packages;
  try {
    assert.deepEqual(readdirSync(packages), [], 'fixture package cache must be empty');
    const result = run();
    assert.deepEqual(readdirSync(packages), [], 'analysis must not restore packages');
    return result;
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
    rmSync(packages, { recursive: true, force: true });
  }
}
const build = s => withoutPackages(() => {
  const c = buildConfidenceCatalog(s, { semantic: true, binaries: [] });
  for (const p of c.semanticProjects) assert.ok(!p.references.some(n => /^(?:Refit|Asp\.Versioning|AutoMapper|MediatR|FluentValidation|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(n)), 'no package assembly: ' + p.file);
  return c;
});

test('R39d-f empty package cache preserves the three-project DI and Refit chains', () => {
  const s = packageFreeFixture(), c = build(s);
  assert.deepEqual(c.diUnverifiedProjects, []);
  assert.equal(c.singleServiceRegistrations.find(r => r.contract === 'IMapper').implementation, 'Mapper');
  assert.equal(c.singleServiceRegistrations.find(r => r.contract === 'PortalHeaderHandler').activationStatus, 'RESOLVED');
  const r = createConfidenceMapper(s, { semantic: true, efModel: null, metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c })(input('#browse'));
  for (const kind of ['SERVICE', 'REFIT']) assert.ok(r.links.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(r.links));
  const type = c.types.find(t => t.name === 'ProbeController'), method = type.methods.find(m => m.name === 'Read'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, s, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  for (const kind of ['SERVICE', 'REPOSITORY', 'DBSET', 'TABLE']) assert.ok(links.some(l => l.kind === kind && l.confidence >= .90), kind + ': ' + JSON.stringify(links));
});

test('R39d-f actual metadata discovery finds no package binaries in an empty cache', () => withoutPackages(() => {
  const root = mkdtempSync(join(tmpdir(), 'trace-cov45-source-'));
  try {
    const s = packageFreeFixture();
    for (const [file, text] of s) { const path = join(root, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
    const metadata = discoverConfMapMetadata(root, s);
    assert.deepEqual(metadata.semanticBinaries, []);
    assert.deepEqual(metadata.assemblies, []);
    const c = buildConfidenceCatalog(s, { semantic: true, binaries: metadata.semanticBinaries, knownApiBlocked: metadata.knownApiBlocked });
    assert.deepEqual(c.diUnverifiedProjects, []);
    const r = createConfidenceMapper(s, { semantic: true, efModel: null, metadata, catalogBuilder: () => c })(input('#browse'));
    for (const kind of ['SERVICE', 'REFIT']) assert.ok(r.links.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(r.links));
  } finally { rmSync(root, { recursive: true, force: true }); }
}));

test('R39d missing ApiVersioning package leaves the project unknown', () => {
  const s = packageFreeFixture();
  s.set('Api/Api.csproj', s.get('Api/Api.csproj').replace('<PackageReference Include="Asp.Versioning.Mvc" Version="6.4.1"/>', ''));
  assert.ok(build(s).diUnverifiedProjects.includes('Api'));
});

test('R39d a different receiver cannot acquire a framework catalog effect', () => {
  const s = packageFreeFixture();
  s.set('Api/Program.cs', s.get('Api/Program.cs').replace('builder.Services.AddApiVersioning', 'other.AddApiVersioning'));
  s.set('Api/Other.cs', 'public class Other {}');
  assert.ok(!build(s).diFrameworkRegistrations.some(r => r.name === 'AddApiVersioning'));
});

test('R39d a services parameter of another type cannot acquire a catalog effect', () => {
  const s = packageFreeFixture();
  s.set('Core/Other.cs', 'using Microsoft.Extensions.DependencyInjection; public class Other {} public static class Setup { public static void Configure(Other services) { services.AddApiVersioning(); } }');
  s.set('Core/Core.csproj', s.get('Core/Core.csproj').replace('</ItemGroup>', '<PackageReference Include="Asp.Versioning.Mvc" Version="6.4.1"/></ItemGroup>'));
  assert.ok(!build(s).diFrameworkRegistrations.some(r => r.name === 'AddApiVersioning' && r.file === 'Core/Other.cs'));
});

test('R39d source/package catalog bounds effects with unavailable semantic call symbols', () => {
  const s = packageFreeFixture();
  // Deliberately erase invocation symbols as in an unrestored package graph.
  // This verifies the fallback itself independently of installed SDK packs.
  const syntax = buildConfidenceCatalog(s);
  const c = supplementDi(syntax, s, { calls: [], registrations: [] });
  assert.deepEqual(c.diUnverifiedProjects, []);
  for (const name of ['AddApiVersioning', 'AddMediatR', 'AddValidatorsFromAssemblyContaining'])
    assert.ok(c.diFrameworkRegistrations.some(r => r.name === name), name);
  assert.equal(c.singleServiceRegistrations.find(r => r.contract === 'IMapper').implementation, 'Mapper');
});

for (const lifetime of ['AddTransient', 'AddScoped']) test('R39f registered ' + lifetime + ' handler preserves transitive Refit', () => {
  const s = packageFreeFixture();
  s.set('Web/Program.cs', s.get('Web/Program.cs').replace('AddTransient<PortalHeaderHandler>', lifetime + '<PortalHeaderHandler>'));
  const c = build(s);
  assert.deepEqual(c.diUnverifiedClientContracts, []);
  const r = createConfidenceMapper(s, { semantic: true, efModel: null, metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c })(input('#browse'));
  assert.ok(r.links.some(l => l.kind === 'REFIT' && l.confidence >= .92));
});

for (const [name, from, to] of [
  ['unregistered', 'builder.Services.AddTransient<PortalHeaderHandler>();', ''],
  ['unresolvable constructor', 'PortalHeaderHandler : DelegatingHandler {}', 'PortalHeaderHandler : DelegatingHandler { public PortalHeaderHandler(Missing dependency) {} }'],
  ['foreign base', 'PortalHeaderHandler : DelegatingHandler', 'PortalHeaderHandler'],
]) test('R39f transitive Refit fails closed for ' + name + ' handler', () => {
  const s = packageFreeFixture(), file = name === 'unregistered' ? 'Web/Program.cs' : 'Web/Desk.cs';
  s.set(file, s.get(file).replace(from, to));
  const c = build(s);
  const r = createConfidenceMapper(s, { semantic: true, efModel: null, metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c })(input('#browse'));
  assert.ok(r.links.some(l => l.kind === 'REFIT' && l.confidence < .9 && l.reasons.includes('HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED')));
});

for (const [name, mutate] of [
  ['opaque body', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('  return services;', '  Opaque(); return services;'))],
  ['collection mutation', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('  return services;', '  services.Clear(); return services;'))],
  ['conditional caller', s => s.set('Api/Program.cs', s.get('Api/Program.cs').replace('builder.Services.AddXCore();', 'if (args.Length > 0) builder.Services.AddXCore();'))],
  ['missing source reference', s => s.set('Api/Api.csproj', s.get('Api/Api.csproj').replace('<ProjectReference Include="../Core/Core.csproj"/>', ''))],
  ['private source method', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('public static IServiceCollection AddXCore', 'private static IServiceCollection AddXCore'))],
  ['inaccessible source namespace', s => s.set('Core/Registration.cs', 'namespace Hidden { ' + s.get('Core/Registration.cs') + ' }')],
  ['source overload', s => s.set('Core/OtherSetup.cs', 'using Microsoft.Extensions.DependencyInjection; public static class OtherSetup { public static IServiceCollection AddXCore(this IServiceCollection services) { return services; } }')],
  ['non-static source class', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('public static class Registration', 'public class Registration'))],
  ['unknown package with single quotes', s => s.set('Core/Core.csproj', s.get('Core/Core.csproj').replace('</ItemGroup>', "<PackageReference Include='Opaque.Dependency' Version='1.0.0'/></ItemGroup>"))],
  ['ref extension parameter', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('this IServiceCollection services', 'this ref IServiceCollection services'))],
  ['async extension signature', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('public static IServiceCollection AddXCore', 'public static async IServiceCollection AddXCore'))],
  ['static wrapper initialization', s => s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('public static class Registration {', 'public static class Registration { static Registration() { throw new Exception(); }'))],
  ['options mutates services', s => s.set('Api/Program.cs', s.get('Api/Program.cs').replace('o.DefaultApiVersion = new ApiVersion(1, 0);', 'builder.Services.Clear();'))],
]) test('R39d package-free source setup fails closed: ' + name, () => {
  const s = packageFreeFixture(); mutate(s);
  const c = build(s), type = c.types.find(t => t.name === 'ProbeController'), method = type.methods.find(m => m.name === 'Read'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, s, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  assert.ok(!links.some(l => l.kind === 'REPOSITORY' && l.confidence >= .9), JSON.stringify(links));
});

for (const [name, replacement] of [
  ['Asp.Versioning family', ['Api/Api.csproj', 'Asp.Versioning.Mvc', 'Asp.Versioning.Http']],
  ['FluentValidation family', ['Core/Core.csproj', 'FluentValidation.DependencyInjectionExtensions', 'FluentValidation']],
]) test('R39d package-free catalog accepts declared ' + name, () => {
  const s = packageFreeFixture(), [file, from, to] = replacement;
  s.set(file, s.get(file).replace(from, to));
  const c = build(s);
  assert.deepEqual(c.diUnverifiedProjects, []);
});

test('R39d an unreferenced source contract cannot acquire a local DI binding', () => {
  const s = packageFreeFixture(), contract = 'public interface IUnitOfWork { Task<int> SaveAsync(); }';
  s.set('Core/Domain.cs', s.get('Core/Domain.cs').replace(contract, ''));
  s.set('Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>');
  s.set('Other/Contract.cs', contract);
  const c = build(s);
  assert.ok(c.singleServiceRegistrations.find(r => r.contract === 'IUnitOfWork').bindingUnverified);
});

test('R39f preserves the prior direct-package Refit recipe across versions', () => {
  const s = packageFreeFixture();
  s.set('Web/Web.csproj', s.get('Web/Web.csproj').replace('Version="7.0.0"', 'Version="6.3.2"').replace('</ItemGroup>', '<PackageReference Include="Refit" Version="6.3.2"/></ItemGroup>'));
  s.set('Web/Program.cs', s.get('Web/Program.cs').replace('.AddHttpMessageHandler<PortalHeaderHandler>()', ''));
  const c = build(s), type = c.types.find(t => t.name === 'IDeskApi'), method = type.methods.find(m => m.name === 'BrowseAsync');
  assert.ok(refitPackageRecipe({ type, method }, { type: c.types.find(t => t.name === 'DeskGateway') }, s, c));
});
