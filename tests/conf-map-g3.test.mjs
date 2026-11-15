import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input = { id: 'synthetic', page: '/harbor', selector: '#go', interaction: 'click' };
function fixture(view, script = '') {
  return new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Portal/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
    ['Portal/HarborController.cs', 'using Microsoft.AspNetCore.Mvc;namespace Coastal;[Route("harbor")] public class HarborController:Controller {[HttpGet] public object Index()=>View();[HttpPost("send")] public object Send()=>Ok();[HttpGet("result")] public object Result()=>Ok();}'],
    ['Portal/Views/Harbor/Index.cshtml', view + '<script src="/lib/jquery.js"></script><script src="/js/client.js"></script>'],
    ['Portal/wwwroot/js/client.js', script]
  ]);
}
function map(sources, args = input, semantic = false) {
  return createConfidenceMapper(sources, { semantic, efModel: null })(args);
}
const high = result => assert.ok(result.coreConfidence >= .9, JSON.stringify(result));
const low = result => assert.ok(result.coreConfidence < .9, JSON.stringify(result));

test('event target guard preserves literal navigation and rejects unbound or reassigned targets', () => {
  const script = "$(document).on('click','#go',function(event){if($(event.target).closest('a,button').length)return;window.location.href=$(this).data('href');});";
  const view = '<div id="go" data-href="/harbor/result"></div>';
  high(map(fixture(view, script)));
  high(map(fixture(view, script.replace('event.target', 'event.currentTarget'))));
  low(map(fixture(view, script.replace('event.target', 'unknown.target'))));
  low(map(fixture(view, script.replace('if($', 'event=unknown;if($'))));
  low(map(fixture(view, script.replace('if($', 'const event=unknown;if($'))));
});

test('form reset requires one source form and never treats opaque or absent nodes as local', () => {
  const script = "document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',function(){const form=document.getElementById('filters');if(form)form.reset();});});";
  const view = '<button type="button" id="go"></button><form id="filters"></form>';
  high(map(fixture(view, script)));
  for (const markup of [view.replace('<form id="filters"></form>', ''), view.replace('form', 'div').replace('/form', '/div'), view + '<form id="filters"></form>']) low(map(fixture(markup, script)));
  low(map(fixture(view.replace('</form>', '<input name="reset" /></form>'), script)));
  low(map(fixture(view, script.replace("document.getElementById('filters')", 'unknownForm'))));
  low(map(fixture(view, script.replace('if(form)', 'form=unknownForm;if(form)'))));
});

test('form reset checks rendered partials for native method shadowing and duplicate form IDs', () => {
  const sources = fixture('<button type="button" id="go"></button><form id="filters"></form><partial name="_Controls" />',
    "document.getElementById('go').addEventListener('click',function(){document.getElementById('filters').reset();});");
  sources.set('Portal/Views/Shared/_Controls.cshtml', '<input form="filters" name="query" />');
  high(map(sources));
  sources.set('Portal/Views/Shared/_Controls.cshtml', '<input form="filters" name="reset" />');
  low(map(sources));
  sources.set('Portal/Views/Shared/_Controls.cshtml', '<form id="filters"></form>');
  low(map(sources));
});

test('HTTP effects retain the request action while unresolved local effects still lower confidence', () => {
  const view = '<button type="button" id="go"></button><span id="status"></span>';
  const script = "document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',async function(){const payload={quantity:7};await fetch('/harbor/send',{method:'POST',body:JSON.stringify(payload)});document.getElementById('status').textContent='done';});});";
  const result = map(fixture(view, script));
  high(result);
  assert.deepEqual(result.links.filter(l => l.kind === 'ACTION').map(l => l.reasons[0]), ['HTTP_CALL_EXPRESSION']);
  low(map(fixture(view, script.replace("document.getElementById('status').textContent='done'", 'unknown()'))));
});

test('unresolved page scope cannot promote isolated handler or endpoint links', () => {
  const sources = fixture('<button type="button" id="go"></button>', "document.addEventListener('DOMContentLoaded',function(){document.getElementById('go').addEventListener('click',async function(){await fetch('/harbor/send',{method:'POST'});});});");
  high(map(sources));
  const result = map(sources, { ...input, page: '/unmapped' });
  low(result);
  assert.ok(result.links.every(l => l.confidence < .9));
});

test('fetch resolves a same-project API but directory proximity cannot prove a sibling destination', () => {
  const sources = new Map([...fixture('<button type="button" id="go" onclick="fetch(\'/api/send\',{method:\'POST\'})"></button>')].map(([file, text]) => ['Pair/' + file, text]));
  const controller = 'using Microsoft.AspNetCore.Mvc;namespace Coastal;[Route("api")] public class RemoteController:Controller {[HttpPost("send")] public object Send()=>Ok();}';
  sources.set('Pair/Portal/RemoteController.cs', controller);
  high(map(sources));
  sources.delete('Pair/Portal/RemoteController.cs');
  sources.set('Pair/Api/Api.csproj', project);
  sources.set('Pair/Api/RemoteController.cs', controller);
  const result = map(sources);
  low(result);
  assert.ok(result.links.some(l => l.reasons.includes('ROUTE_UNRESOLVED')));
});

test('Razor Pages registration binds locally despite unrelated missing types, never unavailable framework', () => {
  const sources = fixture('<button id="go" type="button"></button>');
  sources.set('Portal/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddRazorPages();var app=builder.Build();app.MapRazorPages();');
  sources.set('Portal/Unrelated.cs', 'public class Unrelated { public MissingDependency Value {get;set;} }');
  const registration = s => buildConfidenceCatalog(s, { semantic: true }).conventionalRoutes.find(r => r.kind === 'MapRazorPages');
  assert.equal(registration(sources).semantic.status, 'RESOLVED');
  sources.set('Portal/Portal.csproj', project.replace('net9.0', 'net99.0'));
  assert.notEqual(registration(sources).semantic.status, 'RESOLVED');
  sources.set('Portal/Portal.csproj', project);
  sources.set('Portal/Program.cs', sources.get('Portal/Program.cs') + 'public class WebApplication {}');
  assert.notEqual(registration(sources).semantic.status, 'RESOLVED');
});

test('Minimal API typed lambda preserves body continuation without replacing a Results-only handler', () => {
  const sources = fixture('<button id="go" type="button" onclick="fetch(\'/remote/send\',{method:\'POST\'})"></button>');
  const registration = 'app.MapPost("/remote/send",(Coastal.SignalService service)=>service.Send());';
  sources.set('Portal/SignalService.cs', 'namespace Coastal;public class SignalService {public object Send()=>new object();}');
  sources.set('Portal/Program.cs', sources.get('Portal/Program.cs') + registration);
  const result = map(sources, input, true);
  assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.symbol.includes('SignalService.Send')));
  assert.ok(result.links.some(l => l.reasons.includes('MINIMAL_API_LAMBDA_SOURCE')));
  low(result);
  sources.set('Portal/Program.cs', sources.get('Portal/Program.cs').replace(registration, 'app.MapPost("/remote/send",()=>Results.Ok());'));
  const stopped = map(sources, input, true);
  high(stopped);
  assert.ok(stopped.links.some(l => l.reasons.includes('MINIMAL_HANDLER_CONTINUATION_UNRESOLVED')));
  assert.ok(!stopped.links.some(l => l.kind === 'SERVICE'));
});

test('Minimal API continuation cannot borrow a different route or certify duplicate registrations', () => {
  const sources = fixture('<button id="go" type="button" onclick="fetch(\'/remote/send\',{method:\'POST\'})"></button>');
  sources.set('Portal/SignalService.cs', 'namespace Coastal;public class SignalService {public object Send()=>new object();}');
  const program = sources.get('Portal/Program.cs');
  const serviceRoute = 'app.MapPost("/remote/other",(Coastal.SignalService service)=>service.Send());';
  const selectedRoute = 'app.MapPost("/remote/send",()=>Results.Ok());';
  sources.set('Portal/Program.cs', program + serviceRoute + selectedRoute);
  const result = map(sources, input, true);
  high(result);
  assert.ok(!result.links.some(l => l.kind === 'SERVICE'));
  sources.set('Portal/Program.cs', program + serviceRoute.replace('/remote/other', '/remote/send') + selectedRoute);
  const duplicate = map(sources, input, true);
  low(duplicate);
  assert.ok(duplicate.links.some(l => l.reasons.includes('ROUTE_AMBIGUOUS')));
});
