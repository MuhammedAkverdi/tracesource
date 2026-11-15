import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const input = { id: 'cov13', page: '/probe', selector: '#go', interaction: 'click' };
function run(script, markup = '', { before = false, data = true } = {}) {
  const button = `<button type="button" id="go"${data ? ' data-kart-id="7"' : ''}></button>`;
  const scripts = '<script src="/lib/jquery.js"></script><script src="/js/client.js"></script>';
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['App/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
    ['App/ProbeController.cs', 'using Microsoft.AspNetCore.Mvc; [Route("probe")] public class ProbeController:Controller { [HttpGet] public object Index()=>View(); [HttpGet("read/{id:int}")] public object Read(int id)=>Ok(); [HttpGet("read")] public object ReadQuery(int kartId)=>Ok(); [HttpPost("send")] public object Send()=>Ok(); }'],
    ['App/Views/Probe/Index.cshtml', before ? scripts + button + markup : button + markup + scripts],
    ['App/wwwroot/js/client.js', script],
  ]);
  return createConfidenceMapper(sources, { semantic: false, efModel: null })(input);
}
const cached = (body, guard = 'btn', declaration = "var btn=document.getElementById('go');") =>
  `${declaration} if(${guard}){btn.addEventListener('click',function(){${body}});}`;
function high(result, kind) {
  assert.ok(result.links.some(l => l.kind === kind && l.confidence >= .9), JSON.stringify(result));
  assert.ok(result.coreConfidence >= .9, JSON.stringify(result));
}
function closed(result) { assert.ok(result.coreConfidence < .9, JSON.stringify(result)); }

for (const declaration of ['var', 'let', 'const']) for (const guard of ['btn', 'btn !== null']) {
  test(`R11 positive: ${declaration}, ${guard}, literal int route`, () =>
    high(run(cached("fetch('/probe/read/401');", guard, `${declaration} btn=document.getElementById('go');`)), 'ENDPOINT'));
}
test('R11 positive: querySelector and optional listener', () =>
  high(run("const btn=document.querySelector('#go');btn?.addEventListener('click',function(){fetch('/probe/read/401');});"), 'ENDPOINT'));
test('R11 positive: JSON POST after presence guard', () => high(run(cached(
  "fetch('/probe/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kartId:101})});")), 'ENDPOINT'));
test('R11 positive: literal true branch executes the request', () => high(run(cached("if(true)fetch('/probe/read/401');")), 'ENDPOINT'));
test('R11 existing navigation: a bound literal href guard preserves its destination', () =>
  high(run(cached("var href='/probe/read/401';if(href)window.location.href=href;")), 'ENDPOINT'));
for (const effect of ["document.getElementById('txt').value='';", "document.getElementById('txt').textContent='done';", "document.getElementById('txt').classList.add('active');"]) {
  test('R11 positive: local effect ' + effect.split(').')[1].split('=')[0], () => {
    const r = run(cached(effect), '<input id="txt" />');
    high(r, 'ACTION');
    assert.ok(r.links.some(l => l.kind === 'ACTION' && l.reasons.includes('LOCAL_UI_EFFECT')));
    assert.equal(r.links.filter(l => l.kind === 'ENDPOINT').length, 0);
  });
}
for (const method of ['get', 'post']) for (const data of [true, false]) {
  test(`R11 positive: delegated $.${method} with data fallback, attribute ${data}`, () => high(run(
    `$(document).on('click','#go',function(){var id=$(this).data('kart-id')||101;$.${method}('${method === 'get' ? '/probe/read' : '/probe/send'}',{kartId:id});});`, '', { data }), 'ENDPOINT'));
}

const negatives = [
  ['receiver reassigned', cached("fetch('/probe/read/401');") + 'btn=other;'],
  ['compound presence guard', cached("fetch('/probe/read/401');", 'btn && flag')],
  ['compound null guard', cached("fetch('/probe/read/401');", 'btn !== null && flag')],
  ['dynamic DOM ID', cached("fetch('/probe/read/401');", 'btn', 'var btn=document.getElementById(dynamicId);')],
  ['duplicate UI ID', cached("fetch('/probe/read/401');"), '<button id="go"></button>'],
  ['conditional fetch', cached("if(flag)fetch('/probe/read/401');")],
  ['ternary fetch', cached("flag?fetch('/probe/read/401'):null;")],
  ['short circuit fetch', cached("flag&&fetch('/probe/read/401');")],
  ['dynamic URL variable', cached('fetch(destination);')],
  ['declared dynamic URL variable', cached('var destination=externalUrl;fetch(destination);')],
  ['dynamic URL concatenation', cached("fetch('/probe/read/'+dynamicId);")],
  ['receiver parameter', "function register(btn){if(btn)btn.addEventListener('click',function(){fetch('/probe/read/401');});}register(other);"],
  ['undeclared global receiver', "if(btn)btn.addEventListener('click',function(){fetch('/probe/read/401');});"],
  ['uninvoked function', "function register(){" + cached("fetch('/probe/read/401');") + '}'],
  ['negated null check', cached("fetch('/probe/read/401');", 'btn === null')],
  ['else branch', "var btn=document.getElementById('go');if(btn !== null){}else{btn.addEventListener('click',function(){fetch('/probe/read/401');});}"],
  ['conditional initialization', "if(flag){" + cached("fetch('/probe/read/401');") + '}'],
  ['builtin document shadowed', "const document=other;" + cached("fetch('/probe/read/401');")],
  ['compound assignment', cached("fetch('/probe/read/401');") + 'btn||=other;'],
  ['listener property overwritten', cached("fetch('/probe/read/401');") + 'btn.addEventListener=other;'],
  ['optional listener reassigned', "const btn=document.querySelector('#go');btn?.addEventListener('click',function(){fetch('/probe/read/401');});btn=other;"],
  ['conditional jQuery transport', "$(document).on('click','#go',function(){if(flag)$.get('/probe/read',{kartId:101});});"],
];
for (const [name, script, markup] of negatives) test('R11 negative: ' + name, () => closed(run(script, markup)));
test('R11 negative: lookup before element is rendered', () => closed(run(cached("fetch('/probe/read/401');"), '', { before: true })));
test('R11 negative: literal false branch has no HTTP destination', () => {
  const r = run(cached("if(false)fetch('/probe/read/401');"));
  closed(r);
  assert.equal(r.links.filter(l => l.kind === 'ENDPOINT').length, 0);
});
