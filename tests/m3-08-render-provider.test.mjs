import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { renderFacts, GraphAssembler, hashEvidenceGraph, legacyCaseToFacts, nativeRenderShadowPolicy,
  evaluateClaim, computeEvidenceId, toConfMapV1 } from '../packages/evidence-graph/index.js';
import { razorPortalFixture } from './fixtures/conf-map-cov55.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
const input={id:'render',page:'/Home/Index',selector:'#go',interaction:'click'};
function fixture(view='<button id="go" onclick="alert(1)">Go</button>',action='return View();',extra='') {
  return new Map([
    ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();app.Run();'],
    ['App/Controllers/HomeController.cs',`using Microsoft.AspNetCore.Mvc;public class HomeController:Controller {public IActionResult Index(){return View();}public IActionResult Show(string name){${action}}}${extra}`],
    ['App/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['App/Views/Home/Index.cshtml',view],
    ['App/Views/Home/Show.cshtml','<button id="show">Show</button>']
  ]);
}
function run(s,interaction=input,callback) {
  const rows=[],map=createConfidenceMapper(s,{onRenderAnalysis:r=>{rows.push(r);callback?.(r);}});
  const legacy=map(interaction),sourceFiles=[...s].map(([file,text])=>({file,sha256:sha(text)}));
  const snapshot={snapshotHash:sha(JSON.stringify(sourceFiles)),sourceFiles,projectIds:['App']};
  const native=renderFacts(snapshot,rows),facts=legacyCaseToFacts(snapshot,legacy,{nativeRender:true,renderAnalysis:rows});
  const graph=GraphAssembler.ingest(facts),policy=nativeRenderShadowPolicy(facts,legacy);
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const promotion=evaluateClaim(legacy.id,root,graph,policy),out=toConfMapV1(promotion,graph);
  return {rows,native,facts,snapshot,legacy,graph,policy,promotion,out};
}
function low(r) {assert.ok(r.rows.length,'resolver callback');assert.ok(r.out.chainConfidence<.9,'HIGH_WRONG=0');}
function component(name,call='') {
  return `using Microsoft.AspNetCore.Mvc;public class ${name}ViewComponent:ViewComponent {public IRemote remote;public IViewComponentResult Invoke(){${call}return View();}}`;
}
function addComponent(s,name,call='') {
  s.set(`App/${name}ViewComponent.cs`,component(name,call));
  s.set('App/IRemote.cs','using Refit;public interface IRemote {[Get("/api/items")] System.Threading.Tasks.Task<string> Read();}');
  s.set(`App/Views/Shared/Components/${name}/Default.cshtml`,`<span id="${name.toLowerCase()}">${name}</span>`);
}

test('positive: native render graph contains actual layout/partial closure and no score fields',()=>{
  const s=fixture('<partial name="_A"/><button id="go" onclick="alert(1)">Go</button>');
  s.set('App/Views/_ViewStart.cshtml','@{ Layout="_Layout"; }');
  s.set('App/Views/Shared/_Layout.cshtml','<html>@RenderBody()</html>');
  s.set('App/Views/Home/_A.cshtml','<span>A</span>');
  const r=run(s);
  for(const kind of ['USES_LAYOUT','INCLUDES_PARTIAL'])assert.ok(r.native.some(f=>f.type==='EDGE'&&f.edge.kind===kind),kind);
  assert.ok(r.native.some(f=>f.type==='EVIDENCE'&&f.evidence.kind==='RAZOR_RENDER_PROOF'));
  assert.ok(!/"(?:confidence|score|legacyCap)":/.test(JSON.stringify(r.native)));
  assert.ok(r.rows.every(Object.isFrozen));assert.ok(r.native.every(Object.isFrozen));
  assert.ok(r.out.links[0].confidence>=.9,JSON.stringify(r.out));
});
test('negative 1: Layout=null excludes layout button from this view',()=>{
  const s=fixture('@{ Layout=null; }<span>Body</span>');
  s.set('App/Views/_ViewStart.cshtml','@{ Layout="_Layout"; }');
  s.set('App/Views/Shared/_Layout.cshtml','@RenderBody()<button id="go">Go</button>');
  const r=run(s);low(r);
  assert.ok(!r.native.some(f=>f.type==='EDGE'&&f.edge.kind==='USES_LAYOUT'));
  assert.ok(!r.rows.flatMap(r=>r.views).some(v=>v.file.endsWith('_Layout.cshtml')));
});
test('negative 2: transitive nested partial component effects cannot end at WEB_ACTION',()=>{
  const s=fixture('<a id="go" href="/Home/Show">Show</a>');
  s.set('App/Views/Home/Show.cshtml','<partial name="_A"/>');
  s.set('App/Views/Home/_A.cshtml','@await Html.PartialAsync("_B")');
  s.set('App/Views/Home/_B.cshtml','@await Component.InvokeAsync("Remote")');
  addComponent(s,'Remote','remote.Read();');
  const r=run(s);low(r);
  assert.ok(r.rows.some(r=>r.mode==='ACTION'&&r.views.some(v=>v.file.endsWith('_B.cshtml'))));
  assert.ok(r.native.filter(f=>f.type==='EDGE'&&f.edge.kind==='INCLUDES_PARTIAL').length>=2);
  assert.ok(r.native.some(f=>f.type==='NODE'&&f.node.kind==='VIEW_COMPONENT'));
  assert.equal(r.promotion.trace.completeness,'INCOMPLETE');
});
test('negative 3: two components retain invocation identity; only Remote has a call',()=>{
  const s=fixture('<a id="go" href="/Home/Show">Show</a>');
  s.set('App/Views/Home/Show.cshtml','@await Component.InvokeAsync("Remote") @await Component.InvokeAsync("Quiet")');
  addComponent(s,'Remote','remote.Read();');addComponent(s,'Quiet');
  const r=run(s);low(r);
  const row=r.rows.find(r=>r.mode==='ACTION');assert.equal(row.components.length,2);
  assert.ok(row.components.find(c=>c.symbol.startsWith('RemoteViewComponent.')).calls.some(c=>c.name==='Read'));
  assert.ok(!row.components.find(c=>c.symbol.startsWith('QuietViewComponent.')).calls.some(c=>c.name==='Read'));
  const targets=r.native.filter(f=>f.type==='EDGE'&&f.edge.kind==='INVOKES_COMPONENT').map(f=>r.native.find(n=>n.type==='NODE'&&n.node.id===f.edge.to).node);
  assert.ok(targets.every(n=>n.kind==='VIEW_COMPONENT'));
  assert.ok(targets.some(n=>n.attributes.symbol?.startsWith('RemoteViewComponent.')));
  assert.ok(targets.some(n=>n.attributes.symbol?.startsWith('QuietViewComponent.')));
  const effect=r.native.find(f=>f.type==='NODE'&&f.node.attributes.callName==='Read').node;
  const owner=r.native.find(f=>f.type==='NODE'&&f.node.id===effect.attributes.componentId).node;
  assert.ok(owner.attributes.symbol.startsWith('RemoteViewComponent.'));
});
test('negative 4: dynamic View(name) leaves candidate selection unresolved',()=>{
  const s=fixture('<a id="go" href="/Home/Show">Show</a>','return View(name);');
  const r=run(s);low(r);
  assert.ok(r.native.some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_VIEW_NAME_DYNAMIC'));
  assert.ok(r.rows.some(r=>r.mode==='ACTION'&&r.roots.length===0));
  assert.ok(r.native.filter(f=>f.type==='NODE'&&f.node.attributes.candidate===true).length>=2);
});
test('negative 5: early return View and unreachable code retain render obligation',()=>{
  const s=fixture('<a id="go" href="/Home/Show">Show</a>','return View(); Missing.Write();');
  const r=run(s);low(r);
  assert.ok(r.rows.some(r=>r.mode==='ACTION'&&r.action.calls.some(c=>c.name==='View')));
  assert.ok(r.native.some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_ACTION_TERMINAL_PROOF_UNAVAILABLE'));
});
test('negative 6: unavailable compiled RCL component is never a terminal proof',()=>{
  const s=fixture('<a id="go" href="/Home/Show">Show</a>');
  s.set('App/Views/Home/Show.cshtml','@await Component.InvokeAsync("CompiledOnly")');
  s.set('App/App.csproj',s.get('App/App.csproj').replace('</Project>','<ItemGroup><Reference Include="CompiledRcl"><HintPath>lib/CompiledRcl.dll</HintPath></Reference></ItemGroup></Project>'));
  const r=run(s);low(r);
  assert.ok(r.rows.some(r=>r.mode==='ACTION'&&r.uncertain));
  assert.ok(!r.native.some(f=>f.type==='TERMINAL'));
});
test('negative 7: area ViewStart hierarchy selects the inner layout without root leakage',()=>{
  const s=fixture();
  s.set('App/Controllers/AreaController.cs','using Microsoft.AspNetCore.Mvc;[Area("X")]public class AreaController:Controller {public IActionResult Index()=>View();}');
  s.set('App/Program.cs',s.get('App/Program.cs').replace('app.MapDefaultControllerRoute();','app.MapControllerRoute("areas","{area:exists}/{controller=Home}/{action=Index}");app.MapDefaultControllerRoute();'));
  s.set('App/_ViewStart.cshtml','@{ Layout="_Outer"; }');
  s.set('App/Views/_ViewStart.cshtml','@{ Layout="_Wrong"; }');
  s.set('App/Areas/X/Views/_ViewStart.cshtml','@{ Layout="_Inner"; }');
  s.set('App/Areas/X/Views/Area/Index.cshtml','<button id="go" onclick="alert(1)">Go</button>');
  s.set('App/Areas/X/Views/Shared/_Inner.cshtml','@RenderBody()');
  s.set('App/Views/Shared/_Wrong.cshtml','@RenderBody()<button id="wrong">Wrong</button>');
  const r=run(s,{...input,page:'/X/Area/Index'});
  assert.ok(r.rows.flatMap(r=>r.layoutEdges).some(e=>e.child.endsWith('/_Inner.cshtml')));
  assert.ok(!r.rows.flatMap(r=>r.layoutEdges).some(e=>e.child.endsWith('/_Wrong.cshtml')));
  low(run(s,{...input,page:'/X/Area/Index',selector:'#wrong'}));
});
test('negative 8: Razor Page form binds OnPostOnay and preserves page scope',()=>{
  const r=run(razorPortalFixture(),{id:'page',page:'/X',selector:'#onay',interaction:'click'});low(r);
  assert.ok(r.legacy.links.some(l=>l.symbol?.includes('OnPostOnay')));
  assert.ok(r.rows.some(r=>r.action?.pageModel&&r.action.symbol.includes('OnPostOnay')));
  assert.ok(r.native.some(f=>f.type==='NODE'&&f.node.attributes.pageModel===true&&f.node.attributes.symbol.includes('OnPostOnay')));
  assert.ok(r.rows.every(r=>r.roots.every(f=>f.includes('/Pages/'))));
});
test('negative 9: repeated resolver output has identical fact set and graph hash',()=>{
  const s=fixture('<a id="go" href="/Home/Show">Show</a>'),a=run(s),b=run(s);
  assert.ok(a.rows.length>=2);
  assert.deepEqual(a.rows,b.rows);assert.deepEqual(a.facts,b.facts);
  assert.equal(hashEvidenceGraph(a.graph),hashEvidenceGraph(b.graph));
  assert.deepEqual(renderFacts(a.snapshot,[...a.rows].reverse()),a.native);
});
test('read-only callback absent/present/mutation attempt preserves complete mapper bytes',()=>{
  const s=fixture('<partial name="_A"/><a id="go" href="/Home/Show">Show</a>');
  s.set('App/Views/Home/_A.cshtml','<span>A</span>');
  s.set('App/Views/_ViewStart.cshtml','@{ Layout="_Layout"; }');
  s.set('App/Views/Shared/_Layout.cshtml','@RenderBody()');
  const base=JSON.stringify(createConfidenceMapper(s)(input));
  const observed=run(s),mutated=run(s,input,row=>{assert.throws(()=>row.roots.push('bad'));assert.throws(()=>{row.views[0].file='bad';});});
  assert.equal(JSON.stringify(observed.legacy),base);assert.equal(JSON.stringify(mutated.legacy),base);
  assert.ok(observed.rows.some(r=>r.mode==='ACTION'&&r.layoutEdges.length>0));
});
test('missing analysis and deliberately weakened native proof cannot inherit legacy confidence',()=>{
  const r=run(fixture());
  const missing=legacyCaseToFacts(r.snapshot,r.legacy,{nativeRender:true,renderAnalysis:[]});
  const graph=GraphAssembler.ingest(missing),policy=nativeRenderShadowPolicy(missing,r.legacy);
  const root=missing.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  assert.ok(evaluateClaim('missing',root,graph,policy).trace.chainConfidence<.9);
  assert.ok(missing.some(f=>f.type==='EVIDENCE'&&f.evidence.kind==='LEGACY_MAPPER'&&f.evidence.subjectId===root),'UI/JS selector family stays legacy');
  const weakSnapshot={...r.snapshot,sourceFiles:[]};
  const weak=legacyCaseToFacts(weakSnapshot,r.legacy,{nativeRender:true,renderAnalysis:r.rows});
  const weakGraph=GraphAssembler.ingest(weak),weakPolicy=nativeRenderShadowPolicy(weak,r.legacy);
  const weakRoot=weak.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  assert.ok(evaluateClaim('weak',weakRoot,weakGraph,weakPolicy).trace.chainConfidence<.9);
  assert.ok(weak.some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_SOURCE_PROVENANCE_MISSING'));
});
test('legacy confidence is only a ceiling: .99 cannot raise native proof; .10 lowers it',()=>{
  const r=run(fixture());
  for(const [cap,expected] of [[.99,.94],[.10,.10]]) {
    const legacy=structuredClone(r.legacy);legacy.links[0].confidence=cap;
    const facts=legacyCaseToFacts(r.snapshot,legacy,{nativeRender:true,renderAnalysis:r.rows});
    const graph=GraphAssembler.ingest(facts),policy=nativeRenderShadowPolicy(facts,legacy);
    const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
    const out=toConfMapV1(evaluateClaim('ceiling',root,graph,policy),graph);
    assert.equal(out.links[0].confidence,expected);
  }
});
test('a strong transport witness cannot bypass a missing render proof at the root',()=>{
  const r=run(fixture());
  const facts=[...legacyCaseToFacts(r.snapshot,r.legacy,{nativeRender:true,renderAnalysis:[]})];
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const template=facts.find(f=>f.type==='EVIDENCE'&&f.evidence.subjectId===root).evidence;
  for(const kind of ['ROSLYN_SYMBOL','SOURCE_TARGET_IDENTITY']) {
    const evidence={...template,kind,providerId:'native.http',modelVersion:'test/1',facts:{sourceBound:true},dependencies:[],reasonCodes:['HTTP_NATIVE_ANALYSIS']};
    evidence.id=computeEvidenceId(evidence);facts.push({type:'EVIDENCE',snapshotHash:r.snapshot.snapshotHash,evidence});
  }
  const graph=GraphAssembler.ingest(facts),policy=nativeRenderShadowPolicy(facts,r.legacy);
  const out=toConfMapV1(evaluateClaim('root-no-bypass',root,graph,policy),graph);
  assert.ok(out.links[0].confidence<=.65);assert.ok(out.chainConfidence<.9);
});
