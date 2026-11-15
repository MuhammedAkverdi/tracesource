import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { diPartialFixture, apiInput } from './fixtures/conf-map-cov56.mjs';
import { diFacts, GraphAssembler, evaluateEdge, evaluateClaim, legacyCaseToFacts, toConfMapV1,
  nativeDiShadowPolicy, assessLegacyShadowSafety, hashEvidenceGraph, validateGraphFact,
  createPromotionPolicy, PROMOTION_POLICY_V1, computeContradictionId } from '../packages/evidence-graph/index.js';

const root = mkdtempSync(join(tmpdir(), 'trace-m3-06-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
function source(registrations = 'builder.Services.AddScoped<IHesapServisi, A>();', extra = '', consumer = 'IHesapServisi') {
  return new Map([
    ['Api/Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Api/Program.cs', `using Api; using Microsoft.Extensions.DependencyInjection; using Microsoft.Extensions.DependencyInjection.Extensions;
var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllers(); ${registrations}
var app = builder.Build(); app.MapControllers();`],
    ['Api/Types.cs', `using Microsoft.AspNetCore.Mvc; using Microsoft.Extensions.DependencyInjection; using System.Collections.Generic;
namespace Api;
public interface IHesapServisi { int Read(); }
public class A : IHesapServisi { public int Read() => 1; }
public class B : IHesapServisi { public int Read() => 2; }
[Route("api/read")] public class ReadController : ControllerBase {
  private readonly ${consumer} _service;
  public ReadController(${consumer} service) { _service = service; }
  [HttpGet] public object Read() => _service;
}
${extra}`]
  ]);
}
function run(sources) {
  let catalog;
  const mapper = createConfidenceMapper(sources, { semantic: true, efModel: null,
    metadata: discoverConfMapMetadata(root, sources), onCatalog: c => catalog = c });
  const snapshot = { snapshotHash: 'a'.repeat(64), sourceFiles: [...sources].map(([file, text]) =>
    ({ file, sha256: createHash('sha256').update(text).digest('hex') })), projectIds: ['Api', 'Web'] };
  const facts = diFacts(snapshot, catalog);
  const graph = GraphAssembler.ingest(facts);
  return { snapshot, catalog, mapper, facts, graph };
}
function resolutions(r, contract = 'IHesapServisi') {
  return [...r.graph.edges.values()].filter(e => e.kind === 'DI_RESOLVES' &&
    r.graph.nodes.get(e.to).attributes.contract?.includes(contract));
}
function low(r, contract = 'IHesapServisi') {
  const edges = resolutions(r, contract).filter(e => e.scope.projectId === 'Api');
  assert.ok(edges.length, 'native resolution exists');
  assert.ok(edges.every(e => evaluateEdge(e, r.graph).confidence < .90), 'HIGH_WRONG=0');
}

test('native DI positive: history, unique activation and consumer resolution; no scores, immutable, deterministic', () => {
  const r = run(source());
  const edges = resolutions(r);
  assert.equal(edges.length, 1);
  assert.equal(evaluateEdge(edges[0], r.graph).confidence, .94);
  assert.equal(evaluateEdge(edges[0], r.graph).proofStatus, 'PROVEN_STATIC');
  assert.ok(r.facts.some(f => f.type === 'NODE' && f.node.kind === 'DI_REGISTRATION'));
  assert.ok(r.facts.some(f => f.type === 'EDGE' && f.edge.kind === 'DI_REGISTERS'));
  assert.ok(r.facts.some(f => f.type === 'EDGE' && f.edge.kind === 'ACTIVATES'));
  assert.ok(!r.facts.some(f => f.type === 'EVIDENCE' && f.evidence.kind === 'LEGACY_MAPPER'));
  r.facts.forEach(f => { validateGraphFact(f); assert.ok(Object.isFrozen(f)); });
  assert.equal(JSON.stringify(r.facts), JSON.stringify(diFacts(r.snapshot, r.catalog)));
  assert.equal(hashEvidenceGraph(r.graph), hashEvidenceGraph(GraphAssembler.ingest([...r.facts].reverse())));
});

test('negative 1: single last-registration wins; IEnumerable preserves multiple receivers', () => {
  const r = run(source('builder.Services.AddScoped<IHesapServisi, A>(); builder.Services.AddScoped<IHesapServisi, B>();', '', 'IEnumerable<IHesapServisi>'));
  assert.equal(r.catalog.singleServiceRegistrations.find(r => r.contract.endsWith('.IHesapServisi')).implementation, 'Api.B');
  low(r);
  assert.ok(r.facts.some(f => f.type === 'OBLIGATION' && f.code === 'DI_ENUMERABLE_MULTIPLE_RECEIVERS'));
});

test('negative 2: dynamic keyed registration cannot satisfy a literal keyed consumer', () => {
  const s = source('builder.Services.AddKeyedScoped<IHesapServisi, A>(System.Environment.GetEnvironmentVariable("key"));');
  s.set('Api/Types.cs', s.get('Api/Types.cs').replace('ReadController(IHesapServisi service)', 'ReadController([FromKeyedServices("x")] IHesapServisi service)'));
  low(run(s));
});

test('negative 3: conditional Replace retains scoped unknown effect', () => {
  const r = run(source('builder.Services.AddScoped<IHesapServisi, A>(); if (args.Length > 0) builder.Services.Replace(ServiceDescriptor.Scoped<IHesapServisi, B>());'));
  low(r);
  assert.ok(r.facts.some(f => f.type === 'OBLIGATION' && f.code === 'DI_MUTATION_UNVERIFIED'));
});

test('negative 4: bounded factory proves only its constructed target; helper stays unknown', () => {
  const s = source('builder.Services.AddScoped<Dep>(); builder.Services.AddScoped<IHesapServisi>(sp => new A(sp.GetRequiredService<Dep>()));', 'public class Dep {}');
  s.set('Api/Types.cs', s.get('Api/Types.cs').replace('public class A : IHesapServisi {', 'public class A : IHesapServisi { public A(Dep dep) {}'));
  const r = run(s);
  const factoryProof = [...r.graph.evidence.values()].filter(e => e.kind === 'ACTIVATION_PROOF' && e.facts.constructor === 'BOUNDED_FACTORY_NEW');
  assert.deepEqual(factoryProof.map(e => e.facts.implementation), ['Api.A']);
  s.set('Api/Program.cs', s.get('Api/Program.cs').replace('sp => new A(sp.GetRequiredService<Dep>())', 'sp => Helpers.Build(sp)'));
  s.set('Api/Types.cs', s.get('Api/Types.cs') + ' public static class Helpers { public static IHesapServisi Build(System.IServiceProvider sp) => new A(new Dep()); }');
  low(run(s));
});

test('negative 5: missing unlisted extension widens to composition root; all source contracts stay low', () => {
  const s = diPartialFixture();
  s.set('Api/Program.cs', s.get('Api/Program.cs').replace('var app =', 'builder.Services.AddKurumModulleri(); var app ='));
  const r = run(s);
  assert.ok(r.catalog.diUnverifiedProjects.includes('Api'));
  low(r); low(r, 'IHesapRepository');
  assert.ok(r.facts.some(f => f.type === 'OBLIGATION' && f.code === 'DI_UNKNOWN_COMPOSITION_EFFECT' && !f.scope.contractId));
});

test('negative 6: R48 AddAutoMapper unknown effect cannot poison unrelated IHesapServisi', () => {
  const s = diPartialFixture();
  s.set('Api/Mapper.cs', 'namespace AutoMapper; public interface IMapper {} public class LocalMapper : IMapper {} public class MapperConsumer { public MapperConsumer(IMapper mapper) {} }');
  s.set('Api/Program.cs', s.get('Api/Program.cs').replace('var app =', 'builder.Services.AddScoped<AutoMapper.IMapper, AutoMapper.LocalMapper>(); var app ='));
  const r = run(s);
  assert.equal(r.catalog.diUnverifiedProjects.length, 0);
  const effects = r.facts.filter(f => f.type === 'OBLIGATION' && f.code === 'DI_PACKAGE_RECIPE_UNKNOWN_EFFECT');
  assert.ok(effects.some(f => r.graph.nodes.get(f.subjectId).attributes.contract === 'AutoMapper.IMapper'));
  assert.ok(resolutions(r).every(e => evaluateEdge(e, r.graph).confidence === .94));
  low(r, 'IMapper');
});

test('negative 7: aggregate legacy activation cannot invent a constructor selection', () => {
  const s = source('builder.Services.AddScoped<Dep>(); builder.Services.AddScoped<IHesapServisi, A>();', 'public class Dep {}');
  s.set('Api/Types.cs', s.get('Api/Types.cs').replace('public class A : IHesapServisi {', 'public class A : IHesapServisi { public A() {} public A(Dep dep) {}'));
  const r = run(s); low(r);
  const reg = r.facts.find(f => f.type === 'NODE' && f.node.kind === 'DI_REGISTRATION' && f.node.attributes.implementation === 'Api.A').node;
  assert.ok(!r.facts.some(f => f.type === 'EVIDENCE' && f.evidence.subjectId === reg.id && f.evidence.kind === 'ACTIVATION_PROOF'));
});

test('negative 8: source-shadowed AddScoped extension never becomes framework evidence', () => {
  const s = source();
  s.set('Api/Shadow.cs', 'using Microsoft.Extensions.DependencyInjection; namespace Api; public static class Shadow { public static IServiceCollection AddScoped<T,U>(this IServiceCollection services) where U:class,T where T:class { return services; } }');
  const r = run(s); low(r);
});

test('negative 9: two independent analyses produce the same fact set and graph hash', () => {
  const a = run(source()), b = run(source());
  assert.deepEqual(a.facts, b.facts);
  assert.equal(hashEvidenceGraph(a.graph), hashEvidenceGraph(b.graph));
});

test('dependency monotonicity: a scoped dependency blocker lowers its owning activation transitively', () => {
  const s = source('builder.Services.AddScoped<Dep>(); builder.Services.AddScoped<IHesapServisi, A>();', 'public class Dep {}');
  s.set('Api/Types.cs', s.get('Api/Types.cs').replace('public class A : IHesapServisi {', 'public class A : IHesapServisi { public A(Dep dep) {}'));
  const r = run(s);
  const owner = [...r.graph.edges.values()].find(e => e.kind === 'ACTIVATES' && r.graph.nodes.get(e.to).attributes.implementation === 'Api.A');
  const dependency = [...r.graph.nodes.values()].find(n => n.kind === 'DI_CONTRACT' && n.attributes.contract === 'Api.Dep');
  assert.equal(evaluateEdge(owner, r.graph).confidence, .94);
  const c = { kind: 'UNKNOWN_EFFECT', scope: { projectId: 'Api', contractId: dependency.id }, witnessIds: [dependency.id],
    location: null, reasonCode: 'DI_TEST_DEPENDENCY_UNKNOWN', impact: 'CAP_065' };
  c.id = computeContradictionId({ snapshotHash: r.snapshot.snapshotHash, ...c });
  const graph = GraphAssembler.ingest([...r.facts, { type: 'CONTRADICTION', snapshotHash: r.snapshot.snapshotHash, contradiction: c }]);
  assert.ok(evaluateEdge(owner, graph).confidence <= .65);
  assert.notEqual(evaluateEdge(owner, graph).proofStatus, 'PROVEN_STATIC');
});

test('bridge: local facts replace DI legacy witnesses, keep source/reason shape and K7, ceiling cannot create proof', () => {
  const r = run(diPartialFixture());
  const legacy = r.mapper(apiInput);
  const facts = legacyCaseToFacts(r.snapshot, legacy, { nativeDi: true, diAnalysis: r.catalog });
  const graph = GraphAssembler.ingest(facts);
  const policy = nativeDiShadowPolicy(facts, legacy);
  const root = facts.find(f => f.type === 'NODE' && f.node.attributes.legacyLinkIndex === 0).node.id;
  const promotion = evaluateClaim(legacy.id, root, graph, policy);
  const projected = toConfMapV1(promotion, graph);
  const safety = assessLegacyShadowSafety(legacy, promotion, projected, graph, policy);
  assert.deepEqual(safety.structuralDifferences, []);
  assert.deepEqual(safety.confidenceIncreases, []);
  assert.deepEqual(safety.unclassified, []);
  assert.equal(safety.gate.passed, true);
  assert.ok(![...graph.evidence.values()].some(e => e.kind === 'LEGACY_MAPPER' && ['SERVICE', 'REPOSITORY'].includes(e.facts.legacyLinkKind)));
  assert.ok([...graph.nodes.values()].some(n => n.attributes.nativeDi));
  const edge = resolutions(r)[0];
  const capped = createPromotionPolicy({ ...PROMOTION_POLICY_V1, subjectCaps: { [edge.to]: .55 } });
  assert.equal(evaluateEdge(edge, r.graph, capped).confidence, .55);
  assert.notEqual(evaluateEdge(edge, r.graph, capped).proofStatus, 'PROVEN_STATIC');
});

test('K7 native stricter classification requires the actual DI subject obligation code', () => {
  const snapshot = { snapshotHash: 'b'.repeat(64), projectIds: ['Api'] };
  const legacy = { id: 'DI-MISSING', evidenceClass: 'STATIC_ESTIMATE', links: [
    { kind: 'UI', file: 'Api/Types.cs', line: 1, symbol: 'probe', confidence: .94, reasons: ['UI_INTERACTION'] },
    { kind: 'SERVICE', file: 'Api/Types.cs', line: 2, symbol: 'Api.A.Read', confidence: .94, reasons: ['LEGACY_SERVICE'] }
  ], coreConfidence: .94, dataConfidence: .65, dataApplicable: true, chainConfidence: .65, reviewRequired: true };
  const facts = legacyCaseToFacts(snapshot, legacy, { nativeDi: true, diAnalysis: {} });
  const graph = GraphAssembler.ingest(facts), policy = nativeDiShadowPolicy(facts, legacy);
  const root = facts.find(f => f.type === 'NODE' && f.node.attributes.legacyLinkIndex === 0).node.id;
  const promotion = evaluateClaim(legacy.id, root, graph, policy);
  const report = assessLegacyShadowSafety(legacy, promotion, toConfMapV1(promotion, graph), graph, policy);
  assert.equal(report.gate.passed, true);
  const change = report.changes.find(c => c.class === 'NATIVE_DI_STRICTER');
  assert.ok(change);
  assert.deepEqual(change.obligationCodes, ['DI_LINK_RESOLUTION_UNVERIFIED']);
});

test('R35: API_ACTION FromServices inputs use native resolution witnesses and all input dependencies', () => {
  const s = source();
  s.set('Api/Types.cs', s.get('Api/Types.cs').replace('[HttpGet] public object Read() => _service;',
    '[HttpGet] public object Read([FromServices] IHesapServisi service) => service.Read();'));
  const r = run(s), legacy = r.mapper(apiInput);
  const actions = r.facts.filter(f => f.type === 'NODE' && f.node.attributes.actionSymbol);
  assert.ok(actions.length);
  const facts = legacyCaseToFacts(r.snapshot, legacy, { nativeDi: true, diAnalysis: r.catalog });
  const action = facts.find(f => f.type === 'NODE' && f.node.attributes.legacyLinkKind === 'API_ACTION').node;
  assert.equal(action.attributes.nativeDi, true);
  assert.ok(!facts.some(f => f.type === 'EVIDENCE' && f.evidence.subjectId === action.id && f.evidence.kind === 'LEGACY_MAPPER'));
  const witnesses = facts.filter(f => f.type === 'EVIDENCE' && f.evidence.subjectId === action.id);
  assert.ok(witnesses.some(f => f.evidence.kind === 'DI_HISTORY'));
  assert.ok(witnesses.some(f => f.evidence.kind === 'ACTIVATION_PROOF'));
  assert.ok(witnesses.every(f => f.evidence.dependencies.length >= 2));
  assert.doesNotThrow(() => GraphAssembler.ingest(facts));
});
