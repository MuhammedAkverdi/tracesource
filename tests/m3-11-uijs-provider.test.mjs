import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { uijsFacts, GraphAssembler, hashEvidenceGraph, evaluateClaim, legacyCaseToFacts, nativeUijsShadowPolicy, createPromotionPolicy } from '../packages/evidence-graph/index.js';
import { fixture, input, run } from './m3-11-fixtures.mjs';

function low(r){assert.ok(r.out.chainConfidence<.9,JSON.stringify(r.out));assert.equal(r.diff.graph.legacyEvidenceCountByFamily.UI_JS,0);
  assert.equal(r.diff.safety.gate.passed,true,JSON.stringify(r.diff.safety));}
test('positive: native selector, delegated handler and HTTP source flow; callback is observational',()=>{
  const s=fixture(undefined,"$(document).on('click','#go',function(){fetch('/pano/detay');});"),r=run(s);
  assert.deepEqual(r.legacy,createConfidenceMapper(s)(input));
  assert.ok(r.uijs.every(Object.isFrozen));assert.ok(r.native.every(Object.isFrozen));
  assert.ok(!/"(?:confidence|score|legacyCap)":/.test(JSON.stringify(r.native)));
  for(const kind of ['BINDS_HANDLER','HTTP_DISPATCH'])assert.ok(r.native.some(f=>f.type==='EDGE'&&f.edge.kind===kind));
  assert.equal(r.diff.graph.legacyEvidenceCountByFamily.UI_JS,0);
  assert.equal(r.diff.safety.gate.passed,true,JSON.stringify(r.diff.safety));
  const endpoint=r.facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkKind==='ENDPOINT').node;
  assert.ok(r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.subjectId===endpoint.id&&f.evidence.providerId==='native.http'&&
    f.evidence.dependencies.some(id=>r.graph.evidence.get(id)?.providerId==='native.uijs')));
  const action=r.facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkKind==='WEB_ACTION').node;
  assert.ok(r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.subjectId===action.id&&f.evidence.providerId==='native.http'&&
    f.evidence.dependencies.some(id=>r.graph.evidence.get(id)?.providerId==='native.uijs')));
});
test('negative 1: selector matches two elements',()=>low(run(fixture('<button id="go"></button><button id="go"></button>'))));
test('negative 2: conditional preventDefault and two requests never collapse to one',()=>{
  const r=run(fixture('<a id="go" href="/pano/detay">Go</a>',"$(document).on('click','#go',function(e){if(window.flag)e.preventDefault();fetch('/pano/detay');fetch('/pano/yenile',{method:'POST'});});"));
  low(r);assert.ok(r.uijs[0].requests.length>=2);assert.ok(r.native.some(f=>f.type==='OBLIGATION'&&f.code==='UIJS_MULTIPLE_REQUESTS'));
});
test('negative 3: concatenated dynamic URL is HTTP_DYNAMIC',()=>{
  const r=run(fixture(undefined,"$('#go').on('click',function(){fetch('/api/' + tur);});"));low(r);
  assert.ok(r.native.some(f=>f.type==='OBLIGATION'&&f.code==='UIJS_HTTP_DYNAMIC'));
});
test('negative 4: programmatic trigger cannot become high',()=>{
  const r=run(fixture(undefined,"$('#go').on('click',function(){$('#go').trigger('click');$('#go').hide();});"));low(r);
});
test('negative 5: empty form action with JS submit override remains uncertain',()=>{
  const r=run(fixture('<form id="go" action="" method="post"></form>',"$('#go').on('submit',function(e){e.preventDefault();fetch('/pano/yenile',{method:'POST'});});"),{...input,interaction:'submit'});
  low(r);assert.ok(r.diff.safety.classCounts.NATIVE_UIJS_STRICTER>0);
  assert.equal(r.diff.safety.classCounts.NATIVE_DI_STRICTER,0,'UI/JS source obligations on HTTP targets are not DI failures');
});
test('negative 6: handler source is not loaded by the page',()=>{
  const s=fixture();s.set('Pano.Web/Views/Pano/Index.cshtml',s.get('Pano.Web/Views/Pano/Index.cshtml').replace('<script src="/js/pano.js"></script>',''));
  const r=run(s);low(r);assert.equal(r.uijs[0].handlers.length,0);
});
test('negative 7: inline and jQuery handlers retain both effects',()=>{
  const r=run(fixture('<button id="go" onclick="fetch(\'/pano/detay\')">Go</button>',"$('#go').on('click',function(){fetch('/pano/yenile',{method:'POST'});});"));
  low(r);assert.equal(r.uijs[0].handlers.length,2);assert.equal(r.uijs[0].requests.length,2);
});
test('negative 8: deterministic facts, row order, ingestion order and source order',()=>{
  const s=fixture(),a=run(s),b=run(new Map([...s].reverse()));
  assert.deepEqual(a.uijs,b.uijs);assert.deepEqual(a.native,b.native);
  assert.deepEqual(uijsFacts(a.snapshot,[...a.uijs,...a.uijs].reverse()),a.native);
  assert.equal(hashEvidenceGraph(GraphAssembler.ingest([...a.facts].reverse())),hashEvidenceGraph(a.graph));
  const reversed=createPromotionPolicy({...a.policy,proofProfiles:Object.fromEntries(Object.entries(a.policy.proofProfiles).reverse())});
  assert.deepEqual(evaluateClaim(input.id,a.promotion.trace.rootNodeId,a.graph,reversed).trace,a.promotion.trace);
});
test('native proof removal cannot fall back to the legacy confidence ceiling',()=>{
  const r=run(fixture('<button id="go" onclick="alert(1)">Go</button>',''));
  const altered=r.facts.filter(f=>!(f.type==='EVIDENCE'&&f.evidence.providerId==='native.uijs'&&f.evidence.kind==='KNOWN_API_MODEL'));
  // Missing dependencies fail closed at graph assembly or promotion.
  assert.throws(()=>GraphAssembler.ingest(altered));
});
test('R51 local-only terminal has no remaining legacy witness and can be native green',()=>{
  const r=run(fixture(undefined,"$('#go').on('click',function(){$('#go').hide();});"));
  assert.equal(r.diff.graph.legacyEvidenceCountByFamily.UI_JS,0);
  assert.ok(r.out.chainConfidence>=.9,JSON.stringify(r.out));assert.equal(r.out.reviewRequired,false);
});
test('UIJS-only migration evaluates the native root; adding render cannot bypass its obligations',()=>{
  const s=fixture(undefined,"$('#go').on('click',function(){$('#go').hide();});");
  const r=run(s,input,{nativeRender:false});
  assert.equal(r.promotion.rootNodeConfidence,.98);
  assert.equal(r.diff.safety.gate.passed,true,JSON.stringify(r.diff.safety));
  const bad=run(fixture('<button id="go"></button><button id="go"></button>'),input,{nativeRender:false});low(bad);
  const facts=legacyCaseToFacts(r.snapshot,r.legacy,{nativeUijs:true,uijsAnalysis:r.uijs,nativeRender:true,
    renderAnalysis:r.render.map(row=>({...row,roots:[]}))});
  const graph=GraphAssembler.ingest(facts),policy=nativeUijsShadowPolicy(facts,r.legacy);
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  assert.ok(evaluateClaim(input.id,root,graph,policy).rootNodeConfidence<=.65);
});
test('existing browser patterns export native facts without changing legacy output',()=>{
  for(const [markup,script,interaction] of [
    ['<a id="go" href="/pano/detay">Go</a>','','click'],
    ['<button id="go" onclick="fetch(\'/pano/detay\')">Go</button>','','click'],
    ['<button id="go" data-url="/pano/detay">Go</button>',"$('#go').on('click',function(){fetch($(this).data('url'));});",'click'],
    ['<button id="go" data-url="/pano/detay">Go</button>',"$('#go').on('click',function(){fetch($(this).attr('data-url'));});",'click'],
    ['<button id="go">Go</button>',"$('#go').on('click',function(){$.ajax({url:'/pano/detay',method:'GET'});});",'click'],
    ['<button id="go">Go</button>',"$('#go').on('click',function(){$.get('/pano/detay');});",'click'],
    ['<button id="go">Go</button>',"$('#go').on('click',function(){$.post('/pano/yenile');});",'click'],
    ['<button id="go">Go</button>',"$('#go').on('click',function(){location.href='/pano/detay';});",'click'],
    ['<form id="go" action="/pano/kaydet" method="post"></form>','','submit'],
    ['<form id="go" asp-action="Kaydet" asp-controller="Pano" method="post"></form>','','submit'],
    ['<button id="go" onclick="fetch(\'@Url.Action("Detay", "Pano")\')">Go</button>','','click'],
    ['<button id="go">Go</button>',"$('#go').on('click',function(){fetch(`/pano/detay`);});",'click']
  ]) {
    const s=fixture(markup,script),i={...input,interaction};
    if(markup.includes('asp-'))s.set('Pano.Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
    const r=run(s,i);
    assert.deepEqual(r.legacy,createConfidenceMapper(s)(i));
    assert.equal(r.diff.safety.gate.passed,true,JSON.stringify(r.diff.safety));
    assert.equal(r.diff.graph.legacyEvidenceCountByFamily.UI_JS,0);
    assert.ok(r.uijs[0].requests.length>0,'resolver found request: '+markup+' '+script);
  }
});
test('unrendered section cannot load a handler, and independent captures do not bleed between cases',()=>{
  const s=fixture();s.set('Pano.Web/Views/Pano/Index.cshtml',s.get('Pano.Web/Views/Pano/Index.cshtml').replace('<script src="/js/pano.js"></script>','@section Scripts { <script src="/js/pano.js"></script> }'));
  low(run(s));
  s.set('Pano.Web/Views/_ViewStart.cshtml','@{ Layout="_Layout"; }');
  s.set('Pano.Web/Views/Shared/_Layout.cshtml','@RenderBody() @RenderSection("Scripts", required: false)');
  const loaded=run(s);
  assert.equal(loaded.uijs[0].handlers.length,1);assert.equal(loaded.uijs[0].requests.length,1);
  assert.equal(loaded.diff.safety.gate.passed,true,JSON.stringify(loaded.diff.safety));
  const rows=[],map=createConfidenceMapper(fixture(),{onUijsAnalysis:r=>rows.push(r)});
  map(input);map({...input,id:'http',selector:'GET /pano/detay',page:'/pano/detay',interaction:'http'});
  assert.equal(rows[1].selected,null);assert.equal(rows[1].handlers.length,0);
});
test('unmodeled legacy click/submit shortcuts and Url.Content stay unresolved instead of gaining native certainty',()=>{
  for(const event of ['click','submit']) {
    const s=fixture(event==='submit'?'<form id="go" action="" method="post"></form>':undefined,
      `$('#go').${event}(function(){fetch('/pano/detay');});`);
    const i={...input,interaction:event},r=run(s,i);low(r);
    assert.equal(r.uijs[0].handlers.length,0);
    assert.deepEqual(r.legacy,createConfidenceMapper(s)(i));
  }
  const s=fixture('<button id="go" onclick="fetch(\'@Url.Content("~/pano/detay")\')">Go</button>','');
  const r=run(s);low(r);assert.equal(r.uijs[0].requests.length,0);
  assert.deepEqual(r.legacy,createConfidenceMapper(s)(input));
});
