import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { httpFacts, GraphAssembler, evaluateEdge, hashEvidenceGraph, validateGraphFact,
  legacyCaseToFacts, nativeHttpShadowPolicy, evaluateClaim, toConfMapV1, computeShadowDiff } from '../packages/evidence-graph/index.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>';
const metadataRoot=mkdtempSync(join(tmpdir(),'trace-m307-metadata-'));
test.after(()=>rmSync(metadataRoot,{recursive:true,force:true}));
function source({methods='[HttpGet] public object Read()=>1;',setup='',clients='',script="fetch('/api/items');",apiSetup='',route='api/items',apiAttributes='',cors=false}={}) {
  return new Map([
    ['Web/Web.csproj',project],['Api/Api.csproj',project],
    ['Web/Program.cs',`using Refit; var builder=WebApplication.CreateBuilder(args); builder.WebHost.UseUrls("http://localhost:5100"); builder.Services.AddControllersWithViews(); ${setup} var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/Program.cs',`var builder=WebApplication.CreateBuilder(args); builder.WebHost.UseUrls("http://localhost:5200"); builder.Services.AddControllers(); ${cors?'builder.Services.AddCors(o=>o.AddDefaultPolicy(p=>p.WithOrigins("http://localhost:5100").AllowAnyMethod().AllowAnyHeader()));':''} ${apiSetup} var app=builder.Build(); ${cors?'app.UseCors();':''} app.MapControllers(); app.Run();`],
    ['Web/Types.cs',`using Microsoft.AspNetCore.Mvc; using Refit; using System.Net.Http; using System.Threading; using System.Threading.Tasks;
[Route("home")] public class HomeController:Controller { [HttpGet] public IActionResult Index()=>View(); }
${clients}`],
    ['Web/Views/Home/Index.cshtml',`<button id="go" onclick="${script.replaceAll('"','&quot;')}">Go</button>`],
    ['Api/Types.cs',`using Microsoft.AspNetCore.Mvc; using Asp.Versioning; ${apiAttributes} [ApiController] [Route("${route}")] public class ItemsController:ControllerBase { ${methods} }`]
  ]);
}
const click={id:'test',page:'/home',selector:'#go',interaction:'click'};
function run(sources,input=click,semantic=false) {
  const rows=[];let catalog;
  const mapper=createConfidenceMapper(sources,{semantic,metadata:semantic?discoverConfMapMetadata(metadataRoot,sources):undefined,efModel:null,onCatalog:c=>catalog=c,onHttpAnalysis:r=>rows.push(r)});
  const legacy=mapper(input);
  const snapshot={snapshotHash:'a'.repeat(64),sourceFiles:[...sources].map(([file,text])=>({file,sha256:createHash('sha256').update(text).digest('hex')})),projectIds:['Web','Api']};
  const facts=httpFacts(snapshot,rows), graph=GraphAssembler.ingest(facts);
  return {sources,snapshot,rows,facts,graph,legacy,catalog};
}
function transportEdges(r,family) {
  const ids=new Set([...r.graph.nodes.values()].filter(n=>n.kind==='HTTP_REQUEST'&&(!family||n.attributes.family===family)).map(n=>n.id));
  return [...r.graph.edges.values()].filter(e=>ids.has(e.from));
}
function low(r,code,family) {
  const edges=transportEdges(r,family);assert.ok(edges.length,'native transport edges exist');
  assert.ok(edges.every(e=>evaluateEdge(e,r.graph).confidence<.90),'HIGH_WRONG=0');
  assert.ok(r.facts.some(f=>f.type==='OBLIGATION'&&f.code===code),code);
}
test('HTTP positive: source registration + flow, native nodes, immutable facts, no provider scores',()=>{
  const r=run(source({script:"fetch('http://localhost:5200/api/items');",cors:true}));
  assert.ok(r.rows.length);assert.ok(r.rows.every(Object.isFrozen));
  assert.ok(transportEdges(r).some(e=>evaluateEdge(e,r.graph).confidence===.96));
  for(const f of r.facts){validateGraphFact(f);assert.ok(Object.isFrozen(f));}
  assert.ok(!r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.kind==='LEGACY_MAPPER'));
  assert.ok(!/"(?:confidence|score|legacyCap)":/.test(JSON.stringify(r.facts)));
  for(const kind of ['HTTP_REQUEST','ROUTE','ACTION']) assert.ok(r.facts.some(f=>f.type==='NODE'&&f.node.kind===kind));
});
test('negative 1: same verb/path on two actions remains ambiguous',()=>{
  const r=run(source({methods:'[HttpGet] public object Read()=>1; [HttpGet] public object Other()=>2;',script:"fetch('http://localhost:5200/api/items');"}));
  low(r,'HTTP_ROUTE_AMBIGUOUS');
});
test('negative 2: literal precedence wins over {id}; unverified order cannot prove uniqueness',()=>{
  const r=run(source({methods:'[HttpGet("{id}")] public object Read(string id)=>id; [HttpGet("ozet")] public object Summary()=>1;',script:"fetch('http://localhost:5200/api/items/ozet');",cors:true}));
  assert.equal(r.rows[0].selected.length,1);assert.match(r.rows[0].selected[0].symbol,/Summary/);
  assert.ok(transportEdges(r).some(e=>evaluateEdge(e,r.graph).confidence>=.90));
  const row={...r.rows[0],selected:r.rows[0].selected.map(a=>({...a,orderUnverified:true}))};
  const facts=httpFacts(r.snapshot,[row]),graph=GraphAssembler.ingest(facts);
  assert.ok([...graph.edges.values()].every(e=>evaluateEdge(e,graph).confidence<.90));
});
function refit({origin='http://localhost:5200',handler='',method='[Get("/api/items")] Task<object> Read();',extraSetup='',extra=''}={}) {
  return source({setup:`builder.Services.AddRefitClient<IRemote>().ConfigureHttpClient(c=>c.BaseAddress=new System.Uri("${origin}"))${handler}; ${extraSetup}`,
    clients:`public interface IRemote { ${method} } [Route("probe")] public class ProbeController:ControllerBase { private readonly IRemote api; public ProbeController(IRemote value){api=value;} [HttpGet("run")] public Task<object> Run()=>api.Read(); } ${extra}`});
}
const entry={id:'entry',page:'/probe/run',selector:'GET /probe/run',interaction:'request'};
test('negative 3: Refit configured origin mismatch never proves workspace dispatch',()=>{
  const r=run(refit({origin:'https://outside.invalid'}),entry);
  assert.ok(r.rows.some(r=>r.family==='REFIT'));low(r,'HTTP_ORIGIN_MISMATCH','REFIT');
  assert.ok(r.facts.some(f=>f.type==='NODE'&&f.node.kind==='EXTERNAL_SERVICE'));
  const refitEdges=[...r.graph.edges.values()].filter(e=>e.kind==='REFIT_DISPATCH');
  assert.ok(refitEdges.length);assert.ok(refitEdges.every(e=>evaluateEdge(e,r.graph).confidence<.9));
});
test('negative 4: URI rewriting handler blocks all calls of its builder and leaves another client intact',()=>{
  const s=refit({handler:'.AddHttpMessageHandler<Rewrite>()',extraSetup:'builder.Services.AddTransient<Rewrite>(); builder.Services.AddRefitClient<IOther>().ConfigureHttpClient(c=>c.BaseAddress=new System.Uri("http://localhost:5200"));',
    extra:`public class Rewrite:DelegatingHandler { protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token){request.RequestUri=new System.Uri("https://outside.invalid");return base.SendAsync(request,token);} }
public interface IOther { [Get("/api/items")] Task<object> Read(); }
[Route("other")] public class OtherController:ControllerBase { private readonly IOther api; public OtherController(IOther value){api=value;} [HttpGet] public Task<object> Run()=>api.Read(); }`});
  s.set('Web/Types.cs',s.get('Web/Types.cs').replace('public interface IRemote { [Get("/api/items")] Task<object> Read(); }',
    'public interface IRemote { [Get("/api/items")] Task<object> Read(); [Get("/api/items")] Task<object> Again(); }')
    .replace('public Task<object> Run()=>api.Read();','public async Task<object> Run(){await api.Read();return await api.Again();}'));
  const r=run(s,entry);low(r,'HTTP_HANDLER_UNKNOWN_EFFECT','REFIT');
  assert.equal(r.rows.filter(r=>r.family==='REFIT').length,2);
  assert.ok(r.rows.some(r=>r.family==='REFIT'&&r.handlerChain.some(h=>h.types.some(t=>t?.endsWith('Rewrite')))));
  const other=run(s,{id:'other',page:'/other',selector:'GET /other',interaction:'request'});
  assert.ok(other.rows.some(r=>r.family==='REFIT'));
  assert.ok(!other.facts.some(f=>f.type==='OBLIGATION'&&f.code==='HTTP_HANDLER_UNKNOWN_EFFECT'));
  assert.ok(transportEdges(other,'REFIT').some(e=>evaluateEdge(e,other.graph).confidence>=.9));
});
test('HttpClient source wrapper exports the existing destination; transportCaps remain mandatory DI inputs',()=>{
  const sources=source({setup:'builder.Services.AddHttpClient<IHistory,History>(c=>c.BaseAddress=new System.Uri("http://localhost:5200"));',
    clients:`public interface IHistory { Task<string> Read(); }
public class History:IHistory { private readonly HttpClient client; public History(HttpClient value){client=value;} public Task<string> Read()=>client.GetStringAsync("/api/items"); }
[Route("probe")] public class ProbeController:ControllerBase { private readonly IHistory api; public ProbeController(IHistory value){api=value;} [HttpGet("run")] public Task<string> Run()=>api.Read(); }`});
  for(const file of ['Web/Web.csproj','Api/Api.csproj'])sources.set(file,sources.get(file).replace(/<PackageReference[^>]+\/>/g,''));
  const r=run(sources,entry,true);
  const row=r.rows.find(r=>r.family==='HTTP_CLIENT');assert.ok(row);
  assert.equal(row.request.origin,'http://localhost:5200');
  assert.equal(row.request.sourceBaseAddress,true);
  assert.ok(transportEdges(r,'HTTP_CLIENT').some(e=>evaluateEdge(e,r.graph).confidence>=.90));
  const facts=legacyCaseToFacts(r.snapshot,r.legacy,{nativeDi:true,diAnalysis:r.catalog,nativeHttp:true,httpAnalysis:r.rows});
  const graph=GraphAssembler.ingest(facts);
  assert.ok([...graph.nodes.values()].some(n=>n.attributes.legacyLinkKind==='SERVICE'&&n.attributes.nativeDi&&n.attributes.nativeHttp));
  for (const missing of [[],r.rows.map(row=>row.family==='HTTP_CLIENT'?{...row,handlerReasons:['HTTP_MESSAGE_HANDLER_URI_REWRITE']}:row)]) {
  const blockedFacts=legacyCaseToFacts(r.snapshot,r.legacy,{nativeDi:true,diAnalysis:r.catalog,nativeHttp:true,httpAnalysis:missing});
  const blocked=GraphAssembler.ingest(blockedFacts);
  const serviceEdges=[...blocked.edges.values()].filter(e=>blocked.nodes.get(e.to).attributes.legacyLinkKind==='SERVICE');
  assert.ok(serviceEdges.length);assert.ok(serviceEdges.every(e=>evaluateEdge(e,blocked).confidence<.90));
  }
});
test('negative 5: browser cross origin without CORS cannot produce a green transport proof',()=>{
  low(run(source({script:"fetch('http://localhost:5200/api/items');"})),'HTTP_CORS_UNVERIFIED','BROWSER');
});
test('negative 6: unwanted URL version has no selected action',()=>{
  const r=run(source({route:'api/v{version:apiVersion}/items',apiAttributes:'[ApiVersion("1.0")]',script:"fetch('http://localhost:5200/api/v2/items');"}));
  low(r,'HTTP_ROUTE_ZERO_CANDIDATES');assert.equal(r.rows[0].selected.length,0);
});
test('negative 7: int route with string expression cannot prove constraints',()=>{
  const r=run(source({methods:'[HttpGet("{id:int}")] public object Read(int id)=>id;',script:"fetch('http://localhost:5200/api/items/'+document.getElementById('go').value);"}));
  low(r,'HTTP_ROUTE_CONSTRAINT_UNVERIFIED');
});
test('negative 8: dynamic path concatenation stays incomplete',()=>{
  const r=run(source({script:"fetch('/api/'+document.getElementById('go').value);"}));
  low(r,'HTTP_DYNAMIC_PATH_UNVERIFIED');
});
test('negative 9: native facts and graph hashes are deterministic across input permutations',()=>{
  const r=run(refit(),entry);
  assert.equal(r.rows.find(row=>row.family==='REFIT').request.sourceBaseAddress,true);
  assert.ok(r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.kind==='SOURCE_FLOW'&&f.evidence.facts.literalBaseAddress===true));
  assert.equal(JSON.stringify(r.facts),JSON.stringify(httpFacts(r.snapshot,[...r.rows].reverse())));
  assert.equal(hashEvidenceGraph(r.graph),hashEvidenceGraph(GraphAssembler.ingest([...r.facts].reverse())));
  assert.deepEqual(run(refit(),entry).facts,r.facts);
});
test('bridge: HTTP legacy count zero, missing analysis fails closed, DI inputs remain mandatory',()=>{
  const r=run(refit(),entry);
  for(const rows of [r.rows,[]]) {
    const facts=legacyCaseToFacts(r.snapshot,r.legacy,{nativeDi:true,diAnalysis:r.catalog,nativeHttp:true,httpAnalysis:rows});
    const graph=GraphAssembler.ingest(facts),policy=nativeHttpShadowPolicy(facts,r.legacy);
    const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
    const promotion=evaluateClaim(r.legacy.id,root,graph,policy),projected=toConfMapV1(promotion,graph);
    const diff=computeShadowDiff(r.snapshot,r.legacy,promotion,projected,{graph,policy});
    assert.equal(diff.graph.legacyEvidenceCountByFamily.ROUTE_TRANSPORT,0);
    assert.equal(diff.graph.legacyEvidenceCountByFamily.DI,0);
    assert.deepEqual(diff.safety.structuralDifferences,[]);assert.deepEqual(diff.safety.confidenceIncreases,[]);
    assert.deepEqual(diff.safety.unclassified,[]);
    if(!rows.length) assert.ok(projected.chainConfidence<.9);
  }
});
