import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const input = { id: 'cov23', page: '/Probe', selector: '#go', interaction: 'click' };
function run({ script = '', markup = '', href, route = 'track/{key}', model = '' } = {}) {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
    ['Web/Controllers/ProbeController.cs', `using Microsoft.AspNetCore.Mvc; [Route("Probe")] public class ProbeController:Controller { [HttpGet] public object Index()=>View(); [HttpPost("save")] public object Save()=>Ok(); [HttpPost("other")] public object Other()=>Ok(); [HttpGet("${route}")] public object Track(string key)=>Ok(); }`],
    ['Web/Views/Probe/Index.cshtml', `${model ? '@model Web.Row\n' : ''}${href ? `<a id="go" href="${href}">Go</a>` : '<button id="go" type="button">Go</button>'}${markup}<script src="/lib/jquery.js"></script><script src="/js/app.js"></script>`],
    ['Web/wwwroot/lib/jquery.js', ''],
    ['Web/wwwroot/js/app.js', script ? `$(document).on('click','#go',function(){${script}});` : ''],
    ...(model ? [['Web/Row.cs', `namespace Web; public class Row { public ${model} Key {get;set;} }`]] : []),
  ]);
  return createConfidenceMapper(sources, { semantic: false, efModel: null })(input);
}
const link = (result, kind) => result.links.find(l => l.kind === kind);
const closed = result => assert.ok(result.coreConfidence < .9, JSON.stringify(result.links));

for (const expression of ["var x=document.getElementById('form');if(x)x.reset();", "$('#form')[0].reset();"]) {
  test('R19a positive unique form: ' + expression, () => {
    const result = run({ script: expression, markup: '<form id="form"></form>' });
    assert.ok(link(result, 'ACTION').confidence >= .92);
    assert.ok(link(result, 'ACTION').reasons.includes('LOCAL_FORM_RESET'));
    assert.ok(!link(result, 'ACTION').reasons.includes('UNCERTAIN_LAYER_REVIEW_CAP'));
  });
  for (const [name, markup] of [['missing', ''], ['duplicate', '<form id="form"></form><form id="form"></form>'], ['non-form', '<div id="form"></div>']]) {
    test('R19a negative ' + name + ': ' + expression, () => closed(run({ script: expression, markup })));
  }
}
for (const [name, script] of [
  ['variable selector', "var id=window.formId;var x=document.getElementById(id);if(x)x.reset();"],
  ['extra condition', "var x=document.getElementById('form');if(x){if(window.allowed)$.post('/Probe/save');}"],
  ['else request', "var x=document.getElementById('form');if(x)x.reset();else $.post('/Probe/other');"],
]) test('R19a negative ' + name, () => closed(run({ script, markup: '<form id="form"></form>' })));

for (const guard of ['v', 'v !== null', 'v && v.trim()']) {
  test('R19b positive direct prompt guard: ' + guard, () => {
    const result = run({ script: `var v=prompt('Note');if(${guard}){$.post('/Probe/save',{note:v},function(){alert('Done');});}` });
    assert.ok(link(result, 'ACTION').confidence >= .92, JSON.stringify(result.links));
    assert.ok(link(result, 'ENDPOINT').confidence >= .94, JSON.stringify(result.links));
    assert.ok(link(result, 'WEB_ACTION').confidence >= .94);
    assert.ok(!result.links.some(l => l.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL')));
  });
}
for (const [name, script] of [
  ['transformed alias', "var v=prompt('Note');var accepted=Boolean(v);if(accepted)$.post('/Probe/save');"],
  ['different URL by value', "var v=prompt('Note');if(v){var url=v==='a'?'/Probe/save':'/Probe/other';$.post(url);}"],
  ['else request', "var v=prompt('Note');if(v)$.post('/Probe/save');else $.post('/Probe/other');"],
  ['extra guard', "var v=prompt('Note');if(v&&window.allowed)$.post('/Probe/save');"],
  ['nested guard', "var v=prompt('Note');if(v){if(window.allowed)$.post('/Probe/save');}"],
  ['reassigned', "var v=prompt('Note');v=window.note;if(v)$.post('/Probe/save');"],
  ['destructuring reassignment', "var v=prompt('Note');[v]=window.notes;if(v)$.post('/Probe/save');"],
  ['return before request', "var v=prompt('Note');return;if(v)$.post('/Probe/save');"],
  ['shadowed prompt', "var prompt=window.read;var v=prompt('Note');if(v)$.post('/Probe/save');"],
  ['different variable', "var v=prompt('Note');var other=v;if(other)$.post('/Probe/save');"],
  ['dynamic destination', "var v=prompt('Note');if(v)$.post(v);"],
  ['two requests', "var v=prompt('Note');if(v){$.post('/Probe/save');$.post('/Probe/other');}"],
]) test('R19b negative ' + name, () => closed(run({ script })));

for (const expression of ['@Model.Key', '@item.Key']) test('R19c positive whole unconstrained segment ' + expression, () => {
  const result = run({ href: '/Probe/track/' + expression });
  assert.ok(link(result, 'ENDPOINT').confidence >= .94, JSON.stringify(result.links));
  assert.ok(link(result, 'WEB_ACTION').confidence >= .94);
  assert.ok(!result.links.some(l => l.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED')));
});
test('R19c positive int constraint with source int property', () => {
  const result = run({ href: '/Probe/track/@Model.Key', route: 'track/{key:int}', model: 'int' });
  assert.ok(link(result, 'ENDPOINT').confidence >= .94, JSON.stringify(result.links));
});
test('R19c catch-all: yeni R19c kaniti eklenmez, mevcut kanit ve guven korunur', () => {
  const result = run({ href: '/Probe/track/@Model.Key', route: 'track/{*key}' });
  assert.equal(link(result, 'ENDPOINT').confidence, .96);
  assert.equal(link(result, 'WEB_ACTION').confidence, .94);
  // LIDER-HAKEM 2026-10-22: mevcut guven korunur. 9c038baa baslangicinda
  // da ayni etiket vardir; R19c bu catch-all eslesmesine yeni kanit eklemez.
  assert.deepEqual(link(result, 'ENDPOINT').reasons, ['ANCHOR_NAVIGATION', 'RAZOR_ROUTE_TEMPLATE_UNIQUE']);
  assert.deepEqual(link(result, 'WEB_ACTION').reasons, ['ATTRIBUTE_ROUTE_UNIQUE', 'ROSLYN_SYNTAX', 'TYPE_SEMANTICS_UNVERIFIED']);
});
for (const [name, options] of [
  ['two Razor expressions', { href: '/Probe/track/@Model.Key@Model.Key' }],
  ['mixed literal expression', { href: '/Probe/track/prefix-@Model.Key' }],
  ['unknown constrained type', { href: '/Probe/track/@Model.Key', route: 'track/{key:int}' }],
  ['incompatible constrained type', { href: '/Probe/track/@Model.Key', route: 'track/{key:int}', model: 'string' }],
  ['literal prefix mismatch', { href: '/Probe/other/@Model.Key' }],
]) test('R19c negative ' + name, () => closed(run(options)));
