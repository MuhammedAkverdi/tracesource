import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync, readdirSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {discoverConfMapMetadata} from '../packages/cli/src/conf-map-metadata.js';
import {readDiActivationProof} from '../packages/csharp-dotnet-adapter/src/confidence-di-activation.js';
import {diFacts, GraphAssembler, evaluateEdge, legacyCaseToFacts, hashEvidenceGraph} from '../packages/evidence-graph/index.js';
import {diPartialFixture} from './fixtures/conf-map-cov56.mjs';

const root=mkdtempSync(join(tmpdir(),'trace-m313-'));
after(()=>rmSync(root,{recursive:true,force:true}));
function source(registration='builder.Services.AddScoped<IWork, A>();', extra='', parameter='IWork') {
  return new Map([
    ['Api/Api.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Api/Program.cs',`using Api; using Microsoft.Extensions.DependencyInjection; using Microsoft.Extensions.DependencyInjection.Extensions;
var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers(); ${registration}
var app=builder.Build(); app.MapControllers();`],
    ['Api/Types.cs',`using Microsoft.AspNetCore.Mvc; using Microsoft.Extensions.DependencyInjection; namespace Api;
public interface IWork { int Read(); } public class A:IWork {public int Read()=>1;} public class B:IWork {public int Read()=>2;}
[Route("api/read")] public class ReadController:ControllerBase { public ReadController(${parameter} work){} [HttpGet] public int Read()=>1; }
${extra}`]
  ]);
}
function run(sources, metadataRoot=root) {
  let catalog;
  createConfidenceMapper(sources,{semantic:true,efModel:null,metadata:discoverConfMapMetadata(metadataRoot,sources),onCatalog:c=>catalog=c});
  const snapshot={snapshotHash:'d'.repeat(64),sourceFiles:[...sources].map(([file,text])=>({file,sha256:createHash('sha256').update(text).digest('hex')}))};
  const facts=diFacts(snapshot,catalog),graph=GraphAssembler.ingest(facts);
  return {sources,catalog,snapshot,facts,graph};
}
function resolutions(r,contract='IWork') {
  return [...r.graph.edges.values()].filter(e=>e.kind==='DI_RESOLVES'&&r.graph.nodes.get(e.to).attributes.contract?.includes(contract));
}
function low(r,contract='IWork') {
  const edges=resolutions(r,contract);assert.ok(edges.length);
  for(const e of edges)assert.ok(evaluateEdge(e,r.graph).confidence<.90,'HIGH_WRONG=0');
}
function contextSource() {
  const s=diPartialFixture();
  s.set('Api/ReadController.cs',s.get('Api/ReadController.cs').replace('public class HesapRepository : IHesapRepository {',
    'public class HesapRepository : IHesapRepository { public HesapRepository(KurumDb db) {}'));
  return s;
}
test('context activation read closes repository dependency; aggregate RESOLVED alone cannot prove it',()=>{
  const r=run(contextSource());
  const reg=r.catalog.singleServiceRegistrations.find(r=>r.implementation==='Api.HesapRepository');
  const read=readDiActivationProof(reg);
  assert.equal(read.state,'RESOLVED');assert.ok(Object.isFrozen(read.resolutions));
  assert.equal(read.resolutions[0].name,'Api.KurumDb');
  assert.ok(['SOURCE_CONTEXT','FRAMEWORK_CONTEXT'].includes(read.resolutions[0].kind));
  const edge=resolutions(r,'IHesapRepository').find(e=>e.scope.projectId==='Api');
  assert.equal(evaluateEdge(edge,r.graph).confidence,.94);
  assert.ok(r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.facts.resolutionKind));
  const clone=structuredClone(r.catalog);
  const graph=GraphAssembler.ingest(diFacts(r.snapshot,clone));
  const downgraded=[...graph.edges.values()].find(e=>e.kind==='DI_RESOLVES'&&graph.nodes.get(e.to).attributes.contract==='Api.IHesapRepository');
  assert.ok(evaluateEdge(downgraded,graph).confidence<.90);
});
test('framework logger/options observations carry canonical names and no provider scores',()=>{
  const s=source();s.set('Api/Types.cs',s.get('Api/Types.cs').replace('public class A:IWork {','public class A:IWork {public A(Microsoft.Extensions.Logging.ILogger<A> logger, Microsoft.Extensions.Options.IOptions<A> options){}'));
  const r=run(s);assert.equal(evaluateEdge(resolutions(r)[0],r.graph).confidence,.94);
  assert.ok(r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.facts.contract==='Microsoft.Extensions.Logging.ILogger<Api.A>'));
  assert.ok(!r.facts.some(f=>f.type==='EVIDENCE'&&('confidence' in f.evidence.facts||'score' in f.evidence.facts)));
});
test('bounded factory projects its visited context dependency and keeps it mandatory',()=>{
  const s=contextSource();
  s.set('Api/Program.cs',s.get('Api/Program.cs').replace('builder.Services.AddScoped<IHesapRepository, HesapRepository>();',
    'builder.Services.AddScoped<IHesapRepository>(sp => new HesapRepository(sp.GetRequiredService<KurumDb>()));'));
  const r=run(s),edge=resolutions(r,'IHesapRepository').find(e=>e.scope.projectId==='Api');
  assert.equal(evaluateEdge(edge,r.graph).confidence,.94);
  const recipe=r.facts.find(f=>f.type==='EVIDENCE'&&f.evidence.kind==='ACTIVATION_PROOF'&&f.evidence.facts.resolutionKind);
  assert.ok(recipe);
  assert.throws(()=>{
    const weaker=GraphAssembler.ingest(r.facts.filter(f=>f!==recipe));
    evaluateEdge(edge,weaker);
  }, /EVIDENCE_GRAPH_DANGLING_REFERENCE/, 'missing recipe dependency fails closed');
});
test('source Refit activation is projected only for its registered consumer',()=>{
  const s=diPartialFixture();
  s.set('Web/Program.cs','using Refit;\n'+s.get('Web/Program.cs'));
  s.set('Web/ReadController.cs',s.get('Web/ReadController.cs').replace('public class HesapServisi : IHesapServisi {',
    'public class HesapServisi : IHesapServisi { public HesapServisi(IPoliceApi api) {}'));
  s.set('Api/ReadController.cs',s.get('Api/ReadController.cs').replace('public HesapServisi(IHesapRepository repo)',
    'public HesapServisi(IHesapRepository repo, Web.IPoliceApi api)'));
  const r=run(s),edge=resolutions(r,'IHesapServisi').find(e=>e.scope.projectId==='Web');
  assert.equal(evaluateEdge(edge,r.graph).confidence,.94);
  assert.ok(r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.facts.resolutionKind==='SOURCE_REFIT'));
  const api=resolutions(r,'IPoliceApi').filter(e=>e.scope.projectId==='Api');assert.equal(api.length,1);
  assert.ok(evaluateEdge(api[0],r.graph).confidence<.90,'a recipe from another composition root is not proof');
});
test('context recipe retains repeated dependency occurrences without graph identity collisions',()=>{
  const twin=fileURLToPath(new URL('./bank-twin-v3',import.meta.url)),s=new Map();
  function walk(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){
    const full=join(dir,entry.name);if(entry.isDirectory())walk(full);
    else if(/\.(?:cs|csproj|props|targets|config)$/.test(entry.name))s.set(relative(twin,full).replaceAll('\\','/'),readFileSync(full,'utf8'));
  }}
  walk(join(twin,'src'));walk(join(twin,'src-external'));
  const file='src/Bank.Api/Data/BankDbContext.cs';
  s.set(file,s.get(file).replace('BankDbContext(DbContextOptions<BankDbContext> options)',
    'BankDbContext(DbContextOptions<BankDbContext> options, Microsoft.Extensions.Logging.ILogger<BankDbContext> first, Microsoft.Extensions.Logging.ILogger<BankDbContext> second)'));
  const r=run(s,twin),edge=resolutions(r,'IAccountRepository')[0];
  assert.ok(edge);assert.equal(evaluateEdge(edge,r.graph).confidence,.94);
});
test('negative: environment-dependent two registrations stay ambiguous',()=>{
  low(run(source('if(System.Environment.GetEnvironmentVariable("MODE")=="a") builder.Services.AddScoped<IWork,A>(); else builder.Services.AddScoped<IWork,B>();')));
});
test('negative: conditional Replace changes the application receiver',()=>{
  low(run(source('builder.Services.AddScoped<IWork,A>(); if(args.Length>0) builder.Services.Replace(ServiceDescriptor.Scoped<IWork,B>());')));
});
test('negative: RemoveAll removes the receiver',()=>{
  low(run(source('builder.Services.AddScoped<IWork,A>(); builder.Services.RemoveAll<IWork>();')));
});
test('negative: Decorate has an unknown composition effect',()=>{
  low(run(source('builder.Services.AddScoped<IWork,A>(); builder.Services.Decorate<IWork,B>();')));
});
test('negative: ineffective TryAdd cannot prove the ignored implementation',()=>{
  const r=run(source('builder.Services.AddScoped<IWork,A>(); builder.Services.TryAddScoped<IWork,B>();'));
  assert.equal(r.catalog.singleServiceRegistrations.find(r=>r.contract==='Api.IWork').implementation,'Api.A');
  const legacy={id:'ignored',links:[{kind:'UI',file:'Api/Types.cs',line:1,symbol:'input',confidence:.94,reasons:[]},
    {kind:'SERVICE',file:'Api/Types.cs',line:2,symbol:'B.Read()',confidence:.94,reasons:[]}],coreConfidence:.94,chainConfidence:.94,dataApplicable:false,dataConfidence:.94,reviewRequired:false};
  const facts=legacyCaseToFacts(r.snapshot,legacy,{nativeDi:true,diAnalysis:r.catalog}),graph=GraphAssembler.ingest(facts);
  const ignored=[...graph.edges.values()].find(e=>graph.nodes.get(e.to).attributes.symbol==='B.Read()');
  assert.ok(ignored);assert.ok(evaluateEdge(ignored,graph).confidence<.90,'HIGH_WRONG=0');
});
test('negative: factory lambda chooses different implementations',()=>{
  low(run(source('builder.Services.AddScoped<IWork>(sp=>System.Environment.GetEnvironmentVariable("MODE")=="a" ? new A() : new B());')));
});
test('negative: literal keyed consumer cannot use the other key',()=>{
  low(run(source('builder.Services.AddKeyedScoped<IWork,A>("right");','','[FromKeyedServices("wrong")] IWork')));
});
test('negative: closed generic override wins over open generic and is not activatable',()=>{
  const s=source('builder.Services.AddScoped(typeof(IRepo<>),typeof(Repo<>)); builder.Services.AddScoped<IRepo<Item>,Special>(); builder.Services.AddScoped<IWork,A>();',
    'public class Item{} public interface IRepo<T>{} public class Repo<T>:IRepo<T>{} public interface IMissing{} public class Special:IRepo<Item>{public Special(IMissing missing){}}');
  s.set('Api/Types.cs',s.get('Api/Types.cs').replace('public class A:IWork {','public class A:IWork {public A(IRepo<Item> repo){}'));
  const r=run(s);low(r);
  assert.ok(r.catalog.singleServiceRegistrations.some(r=>r.contract==='Api.IRepo<Api.Item>'&&r.implementation==='Api.Special'));
});
test('negative: framework options override with missing dependency invalidates stock recipe',()=>{
  const s=source('builder.Services.AddScoped<Microsoft.Extensions.Options.IOptions<A>,BadOptions>(); builder.Services.AddScoped<IWork,A>();',
    'public interface IMissing{} public class BadOptions:Microsoft.Extensions.Options.IOptions<A>{public BadOptions(IMissing missing){} public A Value=>new A(null);}');
  s.set('Api/Types.cs',s.get('Api/Types.cs').replace('public class A:IWork {','public class A:IWork {public A(Microsoft.Extensions.Options.IOptions<A> options){}'));
  low(run(s));
});
test('determinism: independent analysis, immutable observations, same facts and graph hash',()=>{
  const a=run(contextSource()),b=run(contextSource());
  assert.deepEqual(a.facts,b.facts);assert.equal(hashEvidenceGraph(a.graph),hashEvidenceGraph(b.graph));
  assert.equal(readDiActivationProof({activationStatus:'RESOLVED'}),null);
});
