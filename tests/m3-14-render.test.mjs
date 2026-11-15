import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {renderFacts,uijsFacts,GraphAssembler,hashEvidenceGraph,legacyCaseToFacts,nativeUijsShadowPolicy,
  evaluateClaim,toConfMapV1,computeShadowDiff} from '../packages/evidence-graph/index.js';

function run(sources,input) {
  const render=[],uijs=[],http=[];
  const legacy=createConfidenceMapper(sources,{semantic:true,onRenderAnalysis:r=>render.push(r),
    onUijsAnalysis:r=>uijs.push(r),onHttpAnalysis:r=>http.push(r)})(input);
  const sha=s=>createHash('sha256').update(s).digest('hex');
  const sourceFiles=[...sources].map(([file,text])=>({file,sha256:sha(text)})).sort((a,b)=>a.file.localeCompare(b.file));
  const snapshot={snapshotHash:sha(JSON.stringify(sourceFiles)),sourceFiles,projectIds:['App']};
  const facts=legacyCaseToFacts(snapshot,legacy,{nativeRender:true,renderAnalysis:render,nativeUijs:true,uijsAnalysis:uijs,nativeHttp:true,httpAnalysis:http});
  const graph=GraphAssembler.ingest(facts),policy=nativeUijsShadowPolicy(facts,legacy);
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const promotion=evaluateClaim(legacy.id,root,graph,policy),out=toConfMapV1(promotion,graph);
  return {legacy,render,uijs,snapshot,facts,graph,promotion,out,native:uijsFacts(snapshot,uijs),diff:computeShadowDiff(snapshot,legacy,promotion,out,{graph,policy})};
}

const input={id:'render14',page:'/Home/Index',selector:'#go',interaction:'click'};
function source(markup='<button id="go" onclick="alert(1)">Go</button>',action='return View();') {
  return new Map([
    ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();app.Run();'],
    ['App/Controllers/HomeController.cs',`using Microsoft.AspNetCore.Mvc; public class HomeController:Controller {public IActionResult Index()=>View();public IActionResult Show(string name){${action}}}`],
    ['App/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['App/Views/Home/Index.cshtml',markup],['App/Views/Home/Show.cshtml','<span>Show</span>']
  ]);
}
function component(s,name='Quiet',body='') {
  s.set('External/External.csproj','<Project Sdk="Microsoft.NET.Sdk.Razor"><PropertyGroup><TargetFramework>net8.0</TargetFramework><AddRazorSupportForMvc>true</AddRazorSupportForMvc></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App"/></ItemGroup></Project>');
  s.set('App/App.csproj',s.get('App/App.csproj').replace('</Project>','<ItemGroup><ProjectReference Include="../External/External.csproj"/></ItemGroup></Project>'));
  s.set(`External/${name}ViewComponent.cs`,`using Microsoft.AspNetCore.Mvc;public class ${name}ViewComponent:ViewComponent {public IRemote remote;public IViewComponentResult Invoke(){${body}return View();}}`);
  s.set('External/IRemote.cs','using Refit; public interface IRemote {[Get("/api/items")]System.Threading.Tasks.Task<string> Read();}');
  s.set(`External/Views/Shared/Components/${name}/Default.cshtml`,'<span>Component</span>');
}
const low=r=>{assert.ok(r.out.chainConfidence<.90,'HIGH_WRONG=0');assert.equal(r.diff.safety.gate.passed,true,JSON.stringify(r.diff.safety));};
test('source RCL composition selection is exported without changing legacy bytes or emitting scores',()=>{
  const s=source('@await Component.InvokeAsync("Quiet")<button id="go" onclick="alert(1)">Go</button>');component(s);
  const r=run(s,input);assert.deepEqual(r.legacy,createConfidenceMapper(s,{semantic:true})(input));
  const c=r.render[0].compositionComponents[0];assert.ok(c.selectionVerified);assert.ok(c.sourceBound);assert.ok(c.file.startsWith('External/'));
  assert.ok(Object.isFrozen(c));assert.throws(()=>{c.selectionVerified=false;});
  const native=renderFacts(r.snapshot,r.render);assert.ok(!native.some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPONENT_SELECTION_UNVERIFIED'));
  assert.ok(native.some(f=>f.type==='EDGE'&&f.edge.kind==='INVOKES_COMPONENT'&&f.edge.status==='SUPPORTED'));
  assert.ok(!/"(?:confidence|score|legacyCap)":/.test(JSON.stringify(native)));assert.ok(r.out.links[0].confidence>=.90);
  const stripped=r.render.map(row=>({...row,compositionComponents:[]}));
  assert.ok(renderFacts(r.snapshot,stripped).some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPONENT_SELECTION_UNVERIFIED'));
});
test('negative 1: Layout=null never grants a layout button',()=>{
  const s=source('@{Layout=null;}<span>Body</span>');s.set('App/Views/_ViewStart.cshtml','@{Layout="_Layout";}');
  s.set('App/Views/Shared/_Layout.cshtml','@RenderBody()<button id="go" onclick="alert(1)">Go</button>');
  const r=run(s,input);low(r);assert.ok(!renderFacts(r.snapshot,r.render).some(f=>f.type==='EDGE'&&f.edge.kind==='USES_LAYOUT'));
});
test('negative 2: nested partial and Refit retain their unresolved continuation',()=>{
  const s=source('<a id="go" href="/Home/Show">Show</a>');s.set('App/Views/Home/Show.cshtml','<partial name="_A"/>');
  s.set('App/Views/Home/_A.cshtml','@await Html.PartialAsync("_B")');s.set('App/Views/Home/_B.cshtml','@await Component.InvokeAsync("Remote")');component(s,'Remote','remote.Read();');
  const r=run(s,input);low(r);assert.equal(r.promotion.trace.completeness,'INCOMPLETE');
  assert.ok(renderFacts(r.snapshot,r.render).some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED'));
});
test('negative 3: two source components bind only their own invocation and effects',()=>{
  const s=source('@await Component.InvokeAsync("Quiet") @await Component.InvokeAsync("Remote")');
  component(s);component(s,'Remote','remote.Read();');
  s.set('External/Views/Shared/Components/Remote/Default.cshtml','<button id="go" onclick="alert(1)">Go</button>');
  const r=run(s,input);low(r);
  const facts=renderFacts(r.snapshot,r.render),nodes=facts.filter(f=>f.type==='NODE').map(f=>f.node);
  const effect=nodes.find(n=>n.attributes.callName==='Read');assert.ok(effect);
  assert.ok(nodes.find(n=>n.id===effect.attributes.componentId).attributes.symbol.startsWith('RemoteViewComponent.'));
  const invokes=facts.filter(f=>f.type==='EDGE'&&f.edge.kind==='INVOKES_COMPONENT');assert.equal(invokes.length,2);
  assert.ok(!facts.some(f=>f.type==='EDGE'&&f.edge.kind==='MAY_AFFECT'&&nodes.find(n=>n.id===f.edge.from)?.attributes.symbol?.startsWith('QuietViewComponent.')));
});
test('negative 4: a dynamic view name keeps selection blocked',()=>{
  const r=run(source('<a id="go" href="/Home/Show">Show</a>','return View(name);'),input);low(r);
  assert.ok(renderFacts(r.snapshot,r.render).some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_VIEW_NAME_DYNAMIC'));
});
test('negative 5: a component without source cannot acquire a composition proof',()=>{
  const s=source('@await Component.InvokeAsync("CompiledOnly")');
  s.set('App/App.csproj',s.get('App/App.csproj').replace('</Project>','<ItemGroup><Reference Include="CompiledRcl"><HintPath>lib/CompiledRcl.dll</HintPath></Reference></ItemGroup></Project>'));
  s.set('App/Views/Shared/Components/CompiledOnly/Default.cshtml','<button id="go" onclick="alert(1)">Go</button>');
  const r=run(s,input);low(r);assert.equal(r.render[0].compositionComponents.length,0);
  assert.ok(renderFacts(r.snapshot,r.render).some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPONENT_SELECTION_UNVERIFIED'));
});
test('template source uniqueness travels as a resolver fact; deleting it fails closed',()=>{
  const s=source('<a id="go-@Model.Id" href="/Home/Show">Show</a>'),r=run(s,{...input,selector:'#go-1'});
  assert.ok(r.uijs[0].selected.dynamic);assert.ok(r.uijs[0].selected.templateSourceUnique);
  assert.ok(!r.native.some(f=>f.type==='OBLIGATION'&&f.code==='UIJS_SELECTOR_DYNAMIC'));
  const weak=r.uijs.map(row=>({...row,selected:{...row.selected,templateSourceUnique:false}}));
  assert.ok(uijsFacts(r.snapshot,weak).some(f=>f.type==='OBLIGATION'&&f.code==='UIJS_SELECTOR_DYNAMIC'));
});
test('negative 6: a template selector matching two elements remains low',()=>{
  const r=run(source('<a id="go-@Model.Id" href="/Home/Show">A</a><a id="go-@Model.Other" href="/Home/Show">B</a>'),{...input,selector:'#go-1'});
  low(r);assert.equal(r.uijs[0].candidateCount,2);assert.equal(r.uijs[0].selected,null);
  assert.ok(r.native.some(f=>f.type==='OBLIGATION'&&f.code==='UIJS_SELECTOR_UNVERIFIED'));
});
test('negative 7: source, observation, fact and ingestion permutations are deterministic',()=>{
  const s=source('@await Component.InvokeAsync("Quiet")');component(s,'Quiet','remote.Read();');
  s.set('External/Views/Shared/Components/Quiet/Default.cshtml','<button id="go" onclick="alert(1)">Go</button>');
  const a=run(s,input),b=run(new Map([...s].reverse()),input);low(a);low(b);
  assert.deepEqual(a.render,b.render);assert.deepEqual(a.facts,b.facts);
  assert.deepEqual(renderFacts(a.snapshot,[...a.render,...a.render].reverse()),renderFacts(a.snapshot,a.render));
  assert.equal(hashEvidenceGraph(a.graph),hashEvidenceGraph(GraphAssembler.ingest([...b.facts].reverse())));
});
test('two invocations of the same source component keep distinct resolver sites',()=>{
  const s=source('@await Component.InvokeAsync("Quiet") @await Component.InvokeAsync("Quiet")<button id="go" onclick="alert(1)">Go</button>');component(s);
  const r=run(s,input),facts=renderFacts(r.snapshot,r.render);
  assert.equal(r.render[0].compositionComponents.length,2);
  const invokes=facts.filter(f=>f.type==='EDGE'&&f.edge.kind==='INVOKES_COMPONENT');assert.equal(invokes.length,2);
  assert.equal(new Set(invokes.map(f=>f.edge.to)).size,2);
  assert.ok(!facts.some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPONENT_SELECTION_UNVERIFIED'));
});
test('a foreign View call is an effect, not a framework component return',()=>{
  const s=source('@await Component.InvokeAsync("Remote")');
  component(s,'Remote','remote.View();');
  s.set('External/IRemote.cs','public interface IRemote {string View();}');
  s.set('External/Views/Shared/Components/Remote/Default.cshtml','<button id="go" onclick="alert(1)">Go</button>');
  const r=run(s,input);low(r);
  const c=r.render[0].compositionComponents[0];
  assert.ok(c.calls.some(c=>c.name==='View'&&!c.frameworkViewResult));
  assert.ok(renderFacts(r.snapshot,r.render).some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED'));
});
test('resolved source components cannot hide an uncertain layout effect',()=>{
  const s=source();component(s);s.set('App/Views/_ViewStart.cshtml','@{Layout="_Layout";}');
  s.set('App/Views/Shared/_Layout.cshtml','@await Component.InvokeAsync("Quiet") @UnknownEffect() @RenderBody()');
  const r=run(s,input);low(r);assert.ok(r.render[0].compositionUncertain);
  assert.ok(r.render[0].compositionComponents.some(c=>c.selectionVerified));
  assert.ok(renderFacts(r.snapshot,r.render).some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPOSITION_EFFECT_UNVERIFIED'));
});
test('a DLL-referenced source component cannot prove a different rendered template',()=>{
  const s=source('@await Component.InvokeAsync("Quiet")');component(s);
  s.set('App/App.csproj',s.get('App/App.csproj').replace('<ProjectReference Include="../External/External.csproj"/>','<Reference Include="External"><HintPath>lib/External.dll</HintPath></Reference>'));
  s.set('External/QuietViewComponent.cs',s.get('External/QuietViewComponent.cs').replace('return View();','return View("Other");'));
  s.set('External/Views/Shared/Components/Quiet/Default.cshtml','<button id="go" onclick="alert(1)">Wrong template</button>');
  s.set('External/Views/Shared/Components/Quiet/Other.cshtml','<span>Actual template</span>');
  const r=run(s,input);low(r);
});
test('missing composition inspection cannot stand in for an explicit closed read',()=>{
  const s=source('@await Component.InvokeAsync("Quiet")<button id="go" onclick="alert(1)">Go</button>');component(s);
  const r=run(s,input);assert.ok(r.out.chainConfidence>=.90);
  const weak=r.render.map(({compositionUncertain,...row})=>row);
  const facts=legacyCaseToFacts(r.snapshot,r.legacy,{nativeUijs:true,uijsAnalysis:r.uijs,nativeRender:true,renderAnalysis:weak});
  const graph=GraphAssembler.ingest(facts),policy=nativeUijsShadowPolicy(facts,r.legacy);
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const out=toConfMapV1(evaluateClaim(input.id,root,graph,policy),graph);
  assert.ok(out.chainConfidence<.90,'HIGH_WRONG=0');
  assert.ok(facts.some(f=>f.type==='OBLIGATION'&&f.code==='RENDER_COMPOSITION_EFFECT_UNVERIFIED'));
});
test('a delegated action without an inspection read keeps rendered effects unresolved',()=>{
  const s=source('@UnknownEffect()<button id="go" onclick="alert(1)">Go</button>');
  s.set('App/Controllers/HomeController.cs',s.get('App/Controllers/HomeController.cs').replace('Index()=>View();','Index()=>Show(null);'));
  const r=run(s,input);low(r);assert.equal(r.render[0].compositionUncertain,true);
});
