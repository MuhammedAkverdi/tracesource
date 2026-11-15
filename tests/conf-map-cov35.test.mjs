import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const button = '<button type="button" class="btn-risk-degerlendir" data-id="@item.Id" data-tckn="@item.MusteriTckn" data-tutar="@item.TalepTutari">Risk</button>';
const request = "fetch('/Bireysel/Kredi/RiskDegerlendir', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id: id, tckn: tckn, tutar: tutar }) }).then(r => r.json()).then(data => { alert('Done ' + data.basvuruId); });";
function run({ effect = request, binding = 'all', markup = button, extraAction = '', prefix = '', parameters = 'int id,string tckn,decimal tutar' } = {}) {
  const body = `var id=btn.getAttribute('data-id'); var tckn=btn.getAttribute('data-tckn'); var tutar=btn.getAttribute('data-tutar'); ${prefix} ${effect}`;
  const registration = binding === 'all' ? `var buttons=document.querySelectorAll('.btn-risk-degerlendir'); buttons.forEach(function(btn){btn.addEventListener('click', function(){${body}});});`
    : binding === 'single' ? `var btn=document.querySelector('.btn-risk-degerlendir'); btn.addEventListener('click', function(){${body}});`
    : binding === 'jquery' ? `$('.btn-risk-degerlendir').on('click', function(){var btn=this;${body}});`
    : `$(document).on('click', '.btn-risk-degerlendir', function(){var btn=this;${body}});`;
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();builder.Services.AddScoped<IRiskServisi,RiskServisi>();var app=builder.Build();app.MapControllerRoute(name:"areas",pattern:"{area:exists}/{controller}/{action}/{id?}");'],
    ['Web/Controllers/KrediController.cs', `using Microsoft.AspNetCore.Mvc; [Area("Bireysel")] public class KrediController:Controller { private readonly IRiskServisi _riskServisi; public KrediController(IRiskServisi riskServisi){_riskServisi=riskServisi;} [HttpGet] public IActionResult Index()=>View(); [HttpPost] public async Task<IActionResult> RiskDegerlendir(${parameters}){await _riskServisi.HesaplaRiskVeKaydetAsync(id,tckn,tutar);return Ok();} ${extraAction} }`],
    ['Web/RiskServisi.cs', 'public interface IRiskServisi { Task HesaplaRiskVeKaydetAsync(int id,string tckn,decimal tutar); } public class RiskServisi:IRiskServisi { public Task HesaplaRiskVeKaydetAsync(int id,string tckn,decimal tutar)=>Task.CompletedTask; }'],
    ['Web/Areas/Bireysel/Views/Kredi/Index.cshtml', `@foreach (var item in Model) {\n${markup}\n}\n<script src="/lib/jquery.js"></script><script src="/js/kredi.js"></script>`],
    ['Web/wwwroot/lib/jquery.js', ''],
    ['Web/wwwroot/js/kredi.js', `document.addEventListener('DOMContentLoaded', function(){${registration}});`],
  ]);
  return createConfidenceMapper(sources, { semantic: false, efModel: null })({ id: 'cov35', page: '/Bireysel/Kredi/Index', selector: 'button.btn-risk-degerlendir', interaction: 'click' });
}
const link = (r, kind) => r.links.find(l => l.kind === kind);
const closed = r => assert.ok(r.coreConfidence < .9, JSON.stringify(r.links));
for (const binding of ['all', 'jquery', 'delegated']) test('R33 positive uniform loop ' + binding, () => {
  const r = run({ binding });
  for (const kind of ['UI', 'HANDLER', 'ENDPOINT', 'WEB_ACTION', 'SERVICE']) assert.ok(link(r, kind)?.confidence >= .9, kind + ': ' + JSON.stringify(r.links));
  assert.equal(link(r, 'UI').line, 2);
  assert.equal(link(r, 'ENDPOINT').method, 'POST');
  assert.match(link(r, 'WEB_ACTION').symbol, /KrediController\.RiskDegerlendir/);
  assert.ok(!r.links.some(l => l.reasons.includes('CALL_EFFECT_UNRESOLVED')));
});
for (const [name, options] of [
  ['data-dependent destinations', { effect: `if(btn.getAttribute('data-tip')==='a'){${request}}else{fetch('/Bireysel/Kredi/Other',{method:'POST'});}` }],
  ['duplicate template lines', { markup: button + '\n' + button }],
  ['single element lookup', { binding: 'single' }],
  ['unknown URL concatenation', { effect: request.replace("'/Bireysel/Kredi/RiskDegerlendir'", "'/Bireysel/Kredi/'+window.action") }],
  ['unknown method', { effect: request.replace("method: 'POST'", 'method: window.method') }],
  ['wrong form key', { effect: request.replace('id: id', 'basvuru: id') }],
  ['ambiguous POST actions', { extraAction: '[HttpPost] public IActionResult RiskDegerlendir(string other)=>Ok();' }],
  ['conditional fetch', { effect: `if(window.allowed){${request}}` }],
  ['shadowed URLSearchParams', { prefix: 'var URLSearchParams=window.encoder;' }],
  ['method override key', { effect: request.replace('id: id', '_method: id') }],
  ['known variable method', { prefix: "var verb='POST';", effect: request.replace("method: 'POST'", 'method: verb') }],
  ['duplicate form key', { effect: request.replace('id: id', 'id: id, id: id') }],
  ['constructor prototype mutation', { prefix: 'URLSearchParams.prototype.append=window.append;' }],
  ['global constructor prototype mutation', { prefix: 'window.URLSearchParams.prototype.append=window.append;' }],
  ['incompatible encoding', { effect: request.replace('application/x-www-form-urlencoded', 'application/json') }],
  ['body-bound scalar parameter', { parameters: '[FromBody] int id,string tckn,decimal tutar' }],
  ['query-bound scalar parameter', { parameters: '[FromQuery] int id,string tckn,decimal tutar' }],
  ['collection receiver reassigned', { prefix: 'btn=window.other;' }],
  ['collection receiver shadowed', { prefix: 'var btn=window.other;' }],
  ['HTTP in completion callback', { effect: request.replace("alert('Done ' + data.basvuruId);", "fetch('/Bireysel/Kredi/Other',{method:'POST'});") }],
  ['parenthesized wrong form key', { effect: request.replace('body: new URLSearchParams({ id: id, tckn: tckn, tutar: tutar })', 'body: (new URLSearchParams({ basvuru: id, tckn: tckn, tutar: tutar }))') }],
  ['quoted wrong form key', { effect: request.replace('body:', "'body':").replace('id: id', 'basvuru: id') }],
  ['duplicate body options', { effect: request.replace('body:', "body: new URLSearchParams({ id, tckn, tutar }), body:").replace('id: id', 'basvuru: id') }],
  ['text encoding', { effect: request.replace('application/x-www-form-urlencoded', 'text/plain') }],
  ['duplicate content type', { effect: request.replace("'Content-Type': 'application/x-www-form-urlencoded'", "'Content-Type': 'application/x-www-form-urlencoded', 'content-type': 'text/plain'") }],
]) test('R33 negative ' + name, () => closed(run(options)));
test('R33 data branching and single lookup retain low UI confidence', () => {
  for (const options of [{ binding: 'single' }, { effect: `if(btn.getAttribute('data-tip')==='a'){${request}}else{${request}}` }])
    assert.ok(link(run(options), 'UI').confidence < .9);
});
test('R33 wrong form key caps both HTTP and action binding', () => {
  const r = run({ effect: request.replace('id: id', 'basvuru: id') });
  for (const kind of ['ENDPOINT', 'WEB_ACTION']) assert.ok(link(r, kind).confidence < .9);
});
test('R33 HTTP verb distinguishes same-route GET and POST', () => {
  const r = run({ extraAction: '[HttpGet] public IActionResult RiskDegerlendir()=>Ok();' });
  assert.ok(link(r, 'WEB_ACTION').confidence >= .9, JSON.stringify(r.links));
  assert.match(link(r, 'WEB_ACTION').symbol, /int id/);
});
for (const [name, effect] of [
  ['JSON body', request.replace('new URLSearchParams({ id: id, tckn: tckn, tutar: tutar })', 'JSON.stringify({ id: id, tckn: tckn, tutar: tutar })')],
  ['FormData body', "var data=new FormData();data.append('id',id);data.append('tckn',tckn);data.append('tutar',tutar);" + request.replace('new URLSearchParams({ id: id, tckn: tckn, tutar: tutar })', 'data')],
]) test('R33 existing body support: ' + name, () => {
  const r = run({ effect });
  assert.ok(link(r, 'ENDPOINT')?.confidence >= .9, JSON.stringify(r.links));
});
