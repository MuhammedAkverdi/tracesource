import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const input = { id: 'cov20', page: '/Probe', selector: '#go', interaction: 'click' };
const delegate = body => `$(document).on('click','#go',function(){${body}});`;
function run(script, { data = '7', extraScript = '', controller = '', model = 'int', semantic = false } = {}) {
  const sources = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();app.MapControllerRoute(name:"default",pattern:"{controller=Probe}/{action=Index}/{id?}");app.Run();'],
    ['Web/Models/Item.cs', `namespace Web.Models; public class Item { public ${model} Id { get; set; } }`],
    ['Web/Controllers/ProbeController.cs', `using Microsoft.AspNetCore.Mvc;
public class ProbeController:Controller {
 [HttpGet("/Probe")] public IActionResult Index()=>View();
 [HttpGet("/api/items/{id:int}")] public IActionResult Read(int id)=>Ok();
 [HttpDelete("/api/items/{id:int}")] public IActionResult Delete(int id)=>Ok();
 [HttpPost("/api/items")] public IActionResult Create()=>Ok();
 [HttpPut("/api/items/{id:int}")] public IActionResult Update(int id)=>Ok();
 [HttpGet("/items/{id}")] public IActionResult Plain(string id)=>Ok();
 ${controller}
}`],
    ['Web/Views/Probe/Index.cshtml', `@model Web.Models.Item
<button type="button" id="go"${data === null ? '' : ` data-id="${data}"`}>Go</button>
<script src="/lib/jquery.js"></script><script src="/js/app.js"></script>${extraScript ? '<script src="/js/extra.js"></script>' : ''}`],
    ['Web/wwwroot/lib/jquery.js', '/* jquery */'],
    ['Web/wwwroot/js/app.js', script],
    ...(extraScript ? [['Web/wwwroot/js/extra.js', extraScript]] : [])
  ]);
  return createConfidenceMapper(sources, { semantic, efModel: null })(input);
}
function high(result, endpoint) {
  const ep = result.links.find(l => l.kind === 'ENDPOINT');
  assert.equal(ep?.symbol, endpoint);
  assert.ok(ep.confidence >= .9, JSON.stringify(ep));
  assert.ok(result.links.some(l => ['API_ACTION', 'WEB_ACTION'].includes(l.kind) && l.confidence >= .9), JSON.stringify(result));
  assert.ok(result.coreConfidence >= .9, JSON.stringify(result));
}
function closed(result) {
  assert.ok(result.coreConfidence < .9, JSON.stringify(result));
  assert.ok(!result.links.some(l => l.kind === 'ENDPOINT' && l.confidence >= .9), JSON.stringify(result));
}

for (const receiver of ['$', 'jQuery']) {
  for (const verbKey of ['type', 'method']) {
    test(`COV20 positive: ${receiver}.ajax ${verbKey}, data concatenation and confirm`, () => high(run(delegate(
      `var id=$(this).data('id');if(confirm('Continue?')){${receiver}.ajax({url:'/api/items/'+id,${verbKey}:'DELETE'});}`
    )), 'DELETE /api/items/{id:int}'));
    test(`COV20 positive: ${receiver}.ajax two arguments ${verbKey}`, () => high(run(delegate(
      `var id=$(this).data('id');${receiver}.ajax('/api/items/'+id,{${verbKey}:'PUT'});`
    )), 'PUT /api/items/{id:int}'));
  }
  test(`COV20 positive: ${receiver}.ajax default GET`, () => high(run(delegate(
    `${receiver}.ajax({url:'/api/items/7'});`
  )), 'GET /api/items/{id:int}'));
  test(`COV20 positive: ${receiver}.ajax two arguments default GET`, () => high(run(delegate(
    `${receiver}.ajax('/api/items/7',{});`
  )), 'GET /api/items/{id:int}'));
  test(`COV20 positive: ${receiver}.getJSON data and local success`, () => high(run(delegate(
    `${receiver}.getJSON('/api/items/7',{active:true},function(res){console.log(res);});`
  )), 'GET /api/items/{id:int}'));
  test(`COV20 positive: ${receiver}.getJSON template and done`, () => high(run(delegate(
    `var id=$(this).data('id');${receiver}.getJSON(\`/api/items/\${id}\`).done(function(res){console.log(res);});`
  )), 'GET /api/items/{id:int}'));
}
test('COV20 positive: template Razor int data proves constrained route', () => high(run(delegate(
  "var id=$(this).data('id');$.ajax({url:`/api/items/${id}`,type:'DELETE'});"
), { data: '@Model.Id' }), 'DELETE /api/items/{id:int}'));
test('COV20 positive: Razor int data proves unconstrained route', () => high(run(delegate(
  "var id=$(this).data('id');$.ajax({url:'/items/'+id});"
), { data: '@Model.Id' }), 'GET /items/{id}'));
test('COV20 positive: wrapper parameter carries proven data', () => high(run(
  "function remove(id){return $.ajax('/api/items/'+id,{type:'DELETE'});} " + delegate("remove($(this).data('id'));")
), 'DELETE /api/items/{id:int}'));
test('COV20 positive: JSON body, contentType and done preserve POST', () => high(run(delegate(
  "var id=$(this).data('id');$.ajax({url:'/api/items',method:'POST',data:JSON.stringify({id:id}),contentType:'application/json',dataType:'json'}).done(function(res){if(res.ok)alert('Done');});"
)), 'POST /api/items'));
test('COV20 positive: quoted settings and lowercase verb', () => high(run(delegate(
  "$.ajax({'url':'/api/items/7','type':'delete'}).done(function(){});"
)), 'DELETE /api/items/{id:int}'));
test('COV20 positive: two argument GET query data', () => high(run(delegate(
  "$.ajax('/api/items/7',{data:{active:true}});"
)), 'GET /api/items/{id:int}'));
test('COV20 positive: getJSON callback without data', () => high(run(delegate(
  "$.getJSON('/api/items/7',function(res){console.log(res);});"
)), 'GET /api/items/{id:int}'));
test('COV20 positive: getJSON literal query data', () => high(run(delegate(
  "$.getJSON('/api/items/7','active=true');"
)), 'GET /api/items/{id:int}'));
test('COV20 positive: semantic catalog integration', () => high(run(delegate(
  "var id=$(this).data('id');if(!confirm('Continue?'))return;$.ajax('/api/items/'+id,{method:'DELETE'});"
), { semantic: true }), 'DELETE /api/items/{id:int}'));

const negatives = [
  ['conditional URL variable', "var u=flag?'/api/items/7':'/api/items/8';$.ajax({url:u});"],
  ['unknown URL variable', '$.ajax({url:destination});'],
  ['two unknown URL segments', "$.ajax({url:'/api/'+category+'/'+id});"],
  ['missing data attribute', "var id=$(this).data('missing');$.ajax({url:'/api/items/'+id,type:'DELETE'});"],
  ['dynamic type', "$.ajax({url:'/api/items/7',type:verb});"],
  ['literal variable type', "var verb='DELETE';$.ajax({url:'/api/items/7',type:verb});"],
  ['dynamic method', "$.ajax('/api/items/7',{method:verb});"],
  ['spread settings', "$.ajax({url:'/api/items/7',...settings});"],
  ['Object.assign settings', "$.ajax(Object.assign({url:'/api/items/7'},settings));"],
  ['settings variable', "var settings={url:'/api/items/7'};$.ajax(settings);"],
  ['two argument spread', "$.ajax('/api/items/7',{...settings,type:'DELETE'});"],
  ['conditional requests', "if(flag){$.ajax({url:'/api/items/7'});}else{$.ajax({url:'/api/items/8'});}"],
  ['beforeSend URL mutation', "$.ajax({url:'/api/items/7',beforeSend:function(xhr,settings){settings.url='/api/items/8';}});"],
  ['both method and type', "$.ajax({url:'/api/items/7',method:'GET',type:'DELETE'});"],
  ['duplicate url', "$.ajax({url:'/api/items/7',url:'/api/items/8'});"],
  ['computed url property', "$.ajax({['url']:'/api/items/7'});"],
  ['two argument URL conflict', "$.ajax('/api/items/7',{url:'/api/items/8'});"],
  ['JSONP dataType', "$.ajax({url:'/api/items/7',dataType:'jsonp'});"],
  ['getJSON conditional request', "if(flag)$.getJSON('/api/items/7');"],
  ['getJSON unknown URL', '$.getJSON(destination);'],
  ['getJSON JSONP callback', "$.getJSON('/api/items/7?callback=?');"],
  ['getJSON alternate JSONP key', "$.getJSON('/api/items/7?json=?');"],
  ['getJSON double question JSONP', "$.getJSON('/api/items/7?json=??');"],
  ['getJSON JSONP data', "$.getJSON('/api/items/7','callback=?');"],
  ['getJSON query handler', "$.getJSON('/api/items/7',{handler:'Other'});"],
  ['getJSON encoded query handler', "$.getJSON('/api/items/7','%68andler=Other');"],
  ['getJSON unknown query data', "$.getJSON('/api/items/7',queryData);"],
  ['getJSON unresolved query string', "$.getJSON('/api/items/7','active='+queryData);"],
  ['two argument GET query handler', "$.ajax('/api/items/7',{data:{handler:'Other'}});"],
  ['ajax JSONP prefilter', "$.ajax({url:'/api/items/7?json=?',dataType:'json'});"],
  ['done HTTP continuation', "$.ajax('/api/items/7',{}).done(function(){$.ajax('/api/items/8',{});});"],
  ['success navigation continuation', "$.ajax({url:'/api/items/7',success:function(){window.location.href='/Probe/Index';}});"],
  ['success unresolved call', "$.ajax({url:'/api/items/7',success:function(){unresolved();}});"],
  ['success callback shadows data', "var id=$(this).data('id');$.ajax({url:'/api/items/'+id,success:function(id){$.ajax('/api/items/'+id,{});}});"],
  ['jQuery receiver shadowed', "function local($){$.ajax('/api/items/7',{});}local(other);"],
  ['unsupported verb', "$.ajax({url:'/api/items/7',type:'TRACE'});"],
];
for (const [name, body] of negatives) test('COV20 negative: ' + name, () => closed(run(delegate(body))));
for (const transport of ["$.ajax({url:'/api/items/7'})", "$.ajax('/api/items/7',{})", "$.getJSON('/api/items/7')"]) {
  for (const setup of ["$.ajaxSetup({url:'/api/items/8'});", "jQuery.ajaxSetup({type:'DELETE'});", '$.ajaxPrefilter(function(options){options.url="/api/items/8";});']) {
    test(`COV20 negative: global override ${transport} ${setup.split('(')[0]}`, () => closed(run(delegate(transport + ';'), { extraScript: setup })));
  }
}
test('COV20 negative: string Razor property cannot prove int constraint', () => closed(run(delegate(
  "var id=$(this).data('id');$.ajax({url:'/api/items/'+id,type:'DELETE'});"
), { data: '@Model.Id', model: 'string' })));
test('COV20 negative: route collision remains ambiguous', () => closed(run(delegate(
  "$.ajax('/api/items/7',{});"
), { controller: '[HttpGet("/api/items/{code:int}")] public IActionResult Other(int code)=>Ok();' })));

function overrideClosed(body) {
  const result = run(delegate(body));
  closed(result);
  assert.ok(result.links.some(l => l.reasons?.includes('JQUERY_AJAX_OPTIONS_UNVERIFIED')), JSON.stringify(result));
}
for (const key of ['_method', 'X-HTTP-Method-Override', 'X-HTTP-Method', 'X-Method-Override']) {
  for (const val of ["'DELETE'", 'verb']) {
    const field = `'${key}':${val}`;
    for (const [label, body] of [
      ['ajax data', `$.ajax({url:'/api/items',type:'POST',data:{${field}}});`],
      ['ajax headers', `$.ajax('/api/items',{type:'POST',headers:{${field}}});`],
      ['fetch headers', `fetch('/api/items',{method:'POST',headers:{${field}}});`],
      ['post data', `$.post('/api/items',{${field}});`],
    ]) test(`COV20 override: ${label} ${key} ${val}`, () => overrideClosed(body));
  }
}
for (const [label, body] of [
  ['JSON.stringify', "$.ajax({url:'/api/items',type:'POST',data:JSON.stringify({_method:'DELETE'}),contentType:'application/json'});"],
  ['JSON variable', "var data=JSON.stringify({_method:'DELETE'});$.ajax({url:'/api/items',type:'POST',data:data});"],
  ['object variable', "var data={_method:'DELETE'};$.ajax({url:'/api/items',type:'POST',data:data});"],
  ['shorthand data', "var data={_method:'DELETE'};$.ajax({url:'/api/items',type:'POST',data});"],
  ['JSON text', "$.ajax({url:'/api/items',type:'POST',data:'{\"_method\":\"DELETE\"}'});"],
  ['encoded query text', "$.ajax({url:'/api/items',type:'POST',data:'%5fmethod=DELETE'});"],
  ['query variable', "var data='_method=DELETE';$.post('/api/items',data);"],
  ['FormData append', "var data=new FormData();data.append('_method','DELETE');$.ajax({url:'/api/items',type:'POST',data:data,contentType:false});"],
  ['FormData variable key', "var key='_method';var data=new FormData();data.append(key,'DELETE');$.post('/api/items',data);"],
  ['FormData alias', "var data=new FormData();var alias=data;alias.append('_method','DELETE');$.post('/api/items',data);"],
  ['FormData unknown key', "var data=new FormData();data.append(key,'DELETE');$.post('/api/items',data);"],
  ['header variable', "var headers={'X-HTTP-Method-Override':'DELETE'};fetch('/api/items',{method:'POST',headers:headers});"],
  ['quoted headers', "fetch('/api/items',{method:'POST','headers':{'x-http-method-override':'DELETE'}});"],
  ['unknown headers', "$.ajax({url:'/api/items',type:'POST',headers:headers});"],
  ['unknown body', "$.post('/api/items',data);"],
  ['computed body key', "$.post('/api/items',{[key]:'DELETE'});"],
  ['spread body', "$.post('/api/items',{...data});"],
  ['inherited body key', "$.post('/api/items',{__proto__:{_method:'DELETE'}});"],
  ['inherited header key', "$.ajax({url:'/api/items',type:'POST',headers:{__proto__:{'X-HTTP-Method-Override':'DELETE'}}});"],
  ['fetch body', "fetch('/api/items',{method:'POST',body:JSON.stringify({_method:'DELETE'})});"],
  ['post JSON', "$.post('/api/items',JSON.stringify({_method:'DELETE'}));"],
  ['jQuery post', "jQuery.post('/api/items',{'X-HTTP-Method':'DELETE'});"],
]) test('COV20 override: ' + label, () => overrideClosed(body));
for (const key of ['beforeSend', 'xhr', 'converters', 'dataFilter']) {
  test('COV20 override: unsafe option ' + key, () => overrideClosed(
    `$.ajax({url:'/api/items',type:'POST',${key}:function(){}});`
  ));
}
for (const [label, body] of [
  ['object data', "$.ajax({url:'/api/items',type:'POST',data:{id:7}});"],
  ['object variable', "var data={id:7};$.post('/api/items',data);"],
  ['JSON variable', "var data=JSON.stringify({id:7});$.post('/api/items',data);"],
  ['FormData', "var data=new FormData();data.append('id','7');$.post('/api/items',data);"],
  ['query text', "$.post('/api/items','id=7');"],
  ['JSON text', "$.post('/api/items','{\"id\":7}');"],
  ['fetch headers', "fetch('/api/items',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:7})});"],
  ['similar key', "$.post('/api/items',{original_method:'DELETE'});"],
]) test('COV20 override positive: ' + label, () => high(run(delegate(body)), 'POST /api/items'));
