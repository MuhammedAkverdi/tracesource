import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { inspectViewLocations } from '../packages/multi-repo-workspace/src/confidence-view-locations.js';

const expander = expression => `class Expand : IViewLocationExpander { public IEnumerable<string> ExpandViewLocations(ViewLocationExpanderContext context, IEnumerable<string> viewLocations) { return ${expression}; } }`;
function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(),'cov77-')), sources = new Map();
  const put = (file,text) => {mkdirSync(dirname(join(repo,file)),{recursive:true});writeFileSync(join(repo,file),text);sources.set(file,text);};
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  put('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>');
  put('Web/Program.cs','app.MapDefaultControllerRoute();');
  put('Web/DeskController.cs','public class DeskController : Controller { public object Start()=>View(); }');
  put('Web/Views/Desk/Start.cshtml','<button id="go" onclick="alert(1)">Go</button>');
  const discover = () => discoverTraceMap({repo});
  const candidate = () => discover().cases.find(c=>c.source.file==='Web/Views/Desk/Start.cshtml');
  return {repo,sources,put,discover,candidate};
}

for (const expression of ['viewLocations.Concat(new[] { "/Extra/{1}/{0}.cshtml" })','new[] { "/Extra/{1}/{0}.cshtml" }.Concat(viewLocations)','viewLocations']) {
  test('cov77 K1 additive expander without shadow: '+expression,t=>{
    const f=fixture(t);f.put('Web/Expand.cs',expander(expression));
    const c=f.candidate();assert.equal(c.page,'/Desk/Start');assert.ok(c.flags.includes('VIEW_LOCATION_CUSTOMIZED'));
    assert.deepEqual(f.discover(),f.discover());
  });
}
test('cov77 K1 confidence cap is independently derived from sources',t=>{
  const f=fixture(t);
  f.put('Web/DeskController.cs','[Route("desk")] public class DeskController:Controller { [HttpGet("start")] public object Start()=>View(); }');
  f.put('Web/Expand.cs',expander('viewLocations.Concat(new[] { "/Extra/{1}/{0}.cshtml" })'));
  const c=f.candidate(), r=createConfidenceMapper(f.sources)(c);
  const ui=r.links.find(l=>l.kind==='UI');assert.ok(ui);assert.ok(ui.confidence<=.88);assert.ok(ui.reasons.includes('VIEW_LOCATION_CUSTOMIZED'));
  f.sources.delete('Web/Expand.cs');
  const baseline=createConfidenceMapper(f.sources)(c).links.find(l=>l.kind==='UI');
  assert.ok(!baseline.reasons.includes('VIEW_LOCATION_CUSTOMIZED'));
});
for(const config of [
  'o.ViewLocationFormats.Clear();o.ViewLocationFormats.Add("/Custom/{1}/{0}.cshtml");',
  'o.AreaViewLocationFormats.Clear();o.AreaViewLocationFormats.Add("/Custom/{2}/{1}/{0}.cshtml");',
  'o.ViewLocationFormats.Insert(0,"/Custom/{1}/{0}.cshtml");',
  'o.ViewLocationFormats = new List<string> { "/Custom/{1}/{0}.cshtml" };',
  'o.ViewLocationFormats.Remove("/Views/{1}/{0}.cshtml");',
  'o.AreaViewLocationFormats.RemoveAt(0);',
  expander('new[] { "/Custom/{1}/{0}.cshtml" }'),
  expander('viewLocations.Where(x=>false)'),
  expander('viewLocations.Concat(new[] { "/Extra/{1}/{0}.cshtml" }).Where(x=>false)'),
]) test('cov77 K1 fail closed destructive configuration: '+config,t=>{
  const f=fixture(t);f.put('Web/Expand.cs',config);
  const c=f.candidate();assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_VIEW_LOCATION_UNVERIFIED'));
});
for(const [config,shadow] of [
  [expander('new[] { "/Themes/Blue/{1}/{0}.cshtml" }.Concat(viewLocations)'), 'Web/Themes/Blue/Desk/Start.cshtml'],
  [expander('new[] { "/Themes/Shared/{0}.cshtml" }.Concat(viewLocations)'), 'Web/Themes/Shared/Start.cshtml'],
  [expander('new[] { $"/Themes/{context.Values["theme"]}/{{1}}/{{0}}.cshtml" }.Concat(viewLocations)'), 'Web/Themes/Red/Desk/Start.cshtml'],
  [expander('locations.Union(viewLocations)'), 'Web/Modules/Desk/Start.cshtml'],
  [expander('viewLocations'), 'Library/Views/Desk/Start.cshtml'],
]) test('cov77 K1 shadow/RCL remains unknown: '+shadow,t=>{
  const f=fixture(t);f.put('Web/Expand.cs',config);f.put(shadow,'<button id="other"></button>');
  f.put('Library/Library.csproj','<Project/>');assert.equal(f.candidate().page,'');
});
test('cov77 K1 statically resolved extra path permits unrelated same-name view',t=>{
  const f=fixture(t);f.put('Web/Expand.cs',expander('new[] { "/Extra/{1}/{0}.cshtml" }.Concat(viewLocations)'));
  f.put('Web/Unrelated/Desk/Start.cshtml','<button id="other"></button>');assert.equal(f.candidate().page,'/Desk/Start');
});
test('cov77 K1 dynamic but preserving input without a second file is bounded',t=>{
  const f=fixture(t);f.put('Web/Expand.cs',expander('locations.Union(viewLocations)'));
  assert.equal(f.candidate().page,'/Desk/Start');assert.ok(f.candidate().flags.includes('VIEW_LOCATION_CUSTOMIZED'));
});
test('cov77 K1 variable additions use dynamic collision fallback',t=>{
  const f=fixture(t);f.put('Web/Expand.cs',expander('viewLocations.Concat(templates)'));
  f.put('Web/Theme/Desk/Start.cshtml','<button id="other"></button>');assert.equal(f.candidate().page,'');
});
test('cov77 K1 no expander keeps ordinary discovery unchanged',t=>{
  const f=fixture(t);const before=f.discover();f.put('Web/Comment.cs','// IViewLocationExpander\nvar name="ViewLocationFormats.Clear()";');
  assert.deepEqual(f.discover().cases,before.cases);
});

const shadowRiskCases = [
  ['clear', 'o.ViewLocationFormats.Clear();o.ViewLocationFormats.Add("/Custom/{1}/{0}.cshtml");'],
  ['area clear', 'o.AreaViewLocationFormats.Clear();'],
  ['assignment', 'o.ViewLocationFormats = new List<string> { "/Custom/{1}/{0}.cshtml" };'],
  ['remove', 'o.ViewLocationFormats.Remove("/Views/{1}/{0}.cshtml");'],
  ['remove at', 'o.AreaViewLocationFormats.RemoveAt(0);'],
  ['insert first', 'o.ViewLocationFormats.Insert(0,"/Custom/{1}/{0}.cshtml");'],
  ['static theme shadow', expander('new[] { "/Themes/Blue/{1}/{0}.cshtml" }.Concat(viewLocations)'), 'Web/Themes/Blue/Desk/Start.cshtml'],
  ['static shared shadow', expander('new[] { "/Themes/Shared/{0}.cshtml" }.Concat(viewLocations)'), 'Web/Themes/Shared/Start.cshtml'],
  ['dynamic theme shadow', expander('locations.Union(viewLocations)'), 'Web/Themes/Red/Desk/Start.cshtml'],
  ['dynamic module shadow', expander('viewLocations.Concat(templates)'), 'Web/Modules/Desk/Start.cshtml'],
  ['RCL override', expander('viewLocations'), 'Library/Views/Desk/Start.cshtml'],
  ['sequence replacement', expander('new[] { "/Custom/{1}/{0}.cshtml" }')],
];
for (const [name,config,shadow] of shadowRiskCases) for (const withSource of [false,true]) {
  test(`cov77 calibration supplied page shadow risk: ${name}, source=${withSource}`,t=>{
    const f=fixture(t);
    f.put('Web/DeskController.cs','[Route("desk")] public class DeskController:Controller { [HttpGet("start")] public object Start()=>View(); }');
    f.put('Web/Expand.cs',config);
    if (shadow) f.put(shadow,'<button id="other"></button>');
    if (shadow?.startsWith('Library/')) f.put('Library/Library.csproj','<Project Sdk="Microsoft.NET.Sdk.Razor"/>');
    const c=f.candidate();assert.equal(c.page,'','discovery rejects the same view');
    const input={id:'supplied-page',page:'/desk/start',selector:'#go',interaction:'click',...(withSource?{source:c.source}:{})};
    const mapper=createConfidenceMapper(f.sources), result=mapper(input), ui=result.links.find(l=>l.kind==='UI');
    assert.ok(ui);assert.ok(ui.confidence<=.45,`UI confidence ${ui.confidence}`);
    assert.ok(ui.reasons.includes('VIEW_LOCATION_SHADOW_POSSIBLE'),JSON.stringify(ui.reasons));
    assert.ok(!ui.reasons.includes('VIEW_LOCATION_CUSTOMIZED'));
    assert.deepEqual(mapper(input),result,'repeatable evidence');
  });
}
for (const expression of ['viewLocations','viewLocations.Concat(new[] { "/Extra/{1}/{0}.cshtml" })','locations.Union(viewLocations)']) {
  test('cov77 calibration additive unshadowed confidence stays unchanged: '+expression,t=>{
    const f=fixture(t);
    f.put('Web/DeskController.cs','[Route("desk")] public class DeskController:Controller { [HttpGet("start")] public object Start()=>View(); }');
    const input={id:'supplied-page',page:'/desk/start',selector:'#go',interaction:'click'};
    const baseline=createConfidenceMapper(f.sources)(input);
    f.put('Web/Expand.cs',expander(expression));
    const c=f.candidate();assert.equal(c.page,'/desk/start');
    const result=createConfidenceMapper(f.sources)(input), ui=result.links.find(l=>l.kind==='UI');
    assert.equal(ui.confidence,.65);assert.ok(ui.reasons.includes('VIEW_LOCATION_CUSTOMIZED'));
    assert.ok(!ui.reasons.includes('VIEW_LOCATION_SHADOW_POSSIBLE'));
    f.sources.delete('Web/Expand.cs');
    assert.deepEqual(createConfidenceMapper(f.sources)(input),baseline,'no-expander output is byte-identical');
  });
}

function area(f, value='Ops', folder=value, attributes='') {
  f.put('Web/Program.cs','app.MapControllerRoute("area","{area:exists}/{controller=Home}/{action=Index}/{id?}");');
  f.put('Web/DeskController.cs',`namespace App; [Area("${value}")] public class DeskController:Controller { ${attributes} public object Start()=>View(); }`);
  const file=`Web/Areas/${folder}/Views/Desk/Start.cshtml`;f.put(file,'<button id="area"></button>');
  return ()=>f.discover().cases.find(c=>c.source.file===file);
}
test('cov77 K2 single Area conventional uses attribute identity',t=>{
  const f=fixture(t), candidate=area(f);assert.equal(candidate().page,'/Ops/Desk/Start');
});
test('cov77 K2 Area inherited from a qualified base across references',t=>{
  const f=fixture(t), candidate=area(f);
  f.put('Web/Web.csproj','<Project><ProjectReference Include="../Common/Common.csproj"/></Project>');f.put('Common/Common.csproj','<Project/>');
  f.put('Common/Base.cs','namespace Common; [Area("Ops")] public class BaseController:Controller {}');
  f.put('Web/DeskController.cs','namespace App; public class DeskController:Common.BaseController { public object Start()=>View(); }');
  assert.equal(candidate().page,'/Ops/Desk/Start');
});
test('cov77 K2 same controller/action in two areas has separate identities',t=>{
  const f=fixture(t), ops=area(f);
  f.put('Web/Other.cs','namespace Other; [Area("Audit")] public class DeskController:Controller { public object Start()=>View(); }');
  f.put('Web/Areas/Audit/Views/Desk/Start.cshtml','<button id="audit"></button>');
  assert.equal(ops().page,'/Ops/Desk/Start');assert.equal(f.discover().cases.find(c=>c.selector==='#audit').page,'/Audit/Desk/Start');
});
test('cov77 K2 Area differing from folder never inherits folder URL',t=>{
  const f=fixture(t), wrong=area(f,'Ops','Admin');assert.equal(wrong().page,'');
  f.put('Web/Areas/Ops/Views/Desk/Start.cshtml','<button id="correct"></button>');
  assert.equal(f.discover().cases.find(c=>c.selector==='#correct').page,'/Ops/Desk/Start');
});
for(const attr of ['[HttpGet("x")]','[Route("x")]']) test('cov77 K2 attribute action excludes conventional URL: '+attr,t=>{
  const f=fixture(t), candidate=area(f,'Ops','Ops',attr);assert.equal(candidate().page,'/x');
});
test('cov77 K2 custom area template is honored',t=>{
  const f=fixture(t), candidate=area(f);
  f.put('Web/Program.cs','app.MapAreaControllerRoute("ops","Ops","yonetim/{controller}/{action}");');
  assert.equal(candidate().page,'/yonetim/Desk/Start');
  f.put('Web/Program.cs','app.MapAreaControllerRoute("ops","Other","yonetim/{controller}/{action}");');assert.equal(candidate().page,'');
});
test('cov77 K2 ambiguous inherited Area does not merge same-named base classes',t=>{
  const f=fixture(t), candidate=area(f);
  f.put('Web/DeskController.cs','namespace App; public class DeskController:BaseController { public object Start()=>View(); }');
  f.put('Web/Bases.cs','namespace One { [Area("Ops")] class BaseController:Controller {} } namespace Two { [Area("Audit")] class BaseController:Controller {} }');
  assert.equal(candidate().page,'');
});
test('cov77 K2 inherited attribute route cannot become a conventional Area URL',t=>{
  const f=fixture(t), candidate=area(f);
  f.put('Web/DeskController.cs','namespace App; public class DeskController:BaseController { public object Start()=>View(); }');
  f.put('Web/Base.cs','namespace App; [Area("Ops")] [Route("special")] class BaseController:Controller {}');assert.equal(candidate().page,'');
});
test('cov77 K3 literal extension routes cross ProjectReference closure',t=>{
  const f=fixture(t);
  f.put('Web/Web.csproj','<Project><ProjectReference Include="../Common/Common.csproj"/></Project>');f.put('Common/Common.csproj','<Project/>');
  f.put('Web/Program.cs','app.MapControllers();');
  f.put('Common/Routes.cs','app.MapLocalizedControllerRoute("desk","desk",new {controller="Desk",action="Start"});');
  assert.equal(f.candidate().page,'/desk');
});
test('cov77 K3 host route also reaches referenced controller project',t=>{
  const f=fixture(t);f.put('Host/Host.csproj','<Project><ProjectReference Include="../Web/Web.csproj"/></Project>');
  f.put('Web/Program.cs','app.MapControllers();');f.put('Host/Routes.cs','app.MapControllerRoute("desk","host",new {controller="Desk",action="Start"});');
  assert.equal(f.candidate().page,'/host');
});
test('cov77 K1 host view-location mutations also gate a referenced controller project',t=>{
  const f=fixture(t);f.put('Host/Host.csproj','<Project><ProjectReference Include="../Web/Web.csproj"/></Project>');
  f.put('Host/Expand.cs','o.ViewLocationFormats.Clear();');assert.equal(f.candidate().page,'');
});
test('cov77 K3 two literal patterns remain PAGE_AMBIGUOUS',t=>{
  const f=fixture(t);f.put('Web/Program.cs','app.MapLocalizedControllerRoute("one","one",new {controller="Desk",action="Start"});app.MapLocalizedControllerRoute("two","two",new {controller="Desk",action="Start"});');
  const c=f.candidate();assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_AMBIGUOUS'));
});
for(const call of ['app.MapLocalizedControllerRoute("x",pattern,new {controller="Desk",action="Start"});','app.MapLocalizedControllerRoute("x","fixed",defaults);','app.MapLocalizedControllerRoute("x","fixed",new {controller="Desk",action=action});']) test('cov77 K3 opaque extension arguments do not bind a page: '+call,t=>{
  const f=fixture(t);f.put('Web/Program.cs',call);assert.equal(f.candidate().page,'');
});
test('cov77 K3 dynamic interpolation in an extension cannot suppress a known literal route',t=>{
  const f=fixture(t);f.put('Web/Program.cs','app.MapDefaultControllerRoute();app.MapLocalizedControllerRoute("x",$"{lang}/desk",new {controller="Desk",action="Start"});');
  assert.equal(f.candidate().page,'/Desk/Start');
});
test('cov77 K1 analyzer recognizes foreach preservation and rejects lost originals',()=>{
  const body='class E:IViewLocationExpander { public IEnumerable<string> ExpandViewLocations(ViewLocationExpanderContext context,IEnumerable<string> viewLocations) { foreach(var v in viewLocations) { if(context.IsMainPage) { yield return v.Replace("{0}","Partial/{0}"); } yield return v; } } }';
  assert.equal(inspectViewLocations(body).blocked,false);
  assert.equal(inspectViewLocations(body.replace('yield return v;','yield break;')).blocked,true);
});

for(const [label,body] of [
  ['alias Clear','var alias=(ICollection<string>)viewLocations; alias.Clear(); return viewLocations;'],
  ['ref replacement','Replace(ref viewLocations); return viewLocations; void Replace(ref IEnumerable<string> value) { value=Array.Empty<string>(); }'],
  ['conditional replacement','return context.IsMainPage ? new[] { "/Other/{1}/{0}.cshtml" } : new[] { "/Extra/{1}/{0}.cshtml" }.Concat(viewLocations);'],
  ['custom comparer','return viewLocations.Union(new[] { "/Extra/{1}/{0}.cshtml" }, comparer);'],
  ['ref replacement in receiver','return Rewriter.Replace(ref viewLocations).Concat(viewLocations);'],
]) test('cov77 K1 rejects opaque mutation through '+label,t=>{
  const f=fixture(t);f.put('Web/Expand.cs',`class E:IViewLocationExpander { public IEnumerable<string> ExpandViewLocations(ViewLocationExpanderContext context,IEnumerable<string> viewLocations) { ${body} } }`);
  const c=f.candidate();assert.equal(c.page,'');assert.ok(c.flags.includes('PAGE_VIEW_LOCATION_UNVERIFIED'));
});
test('cov77 K1 expression-bodied additive expander keeps the original sequence',t=>{
  const f=fixture(t);f.put('Web/Expand.cs','class E:IViewLocationExpander { public IEnumerable<string> ExpandViewLocations(ViewLocationExpanderContext context,IEnumerable<string> viewLocations) => viewLocations.Concat(new[] { "/Extra/{1}/{0}.cshtml" }); }');
  assert.equal(f.candidate().page,'/Desk/Start');
});
