import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const input = {id:'banksim', page:'/dock', selector:'#go', interaction:'click'};
function fixture(markup) {
  return new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("result")]public object Result()=>Ok();[HttpPost("save")]public object Save()=>Ok();}'],
    ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, External.Ui'],
    ['Web/Views/Dock/Index.cshtml',markup],
    ['Web/wwwroot/lib/jquery.js','']
  ]);
}
function helper(properties = [], tag = '*') {
  return {file:'lib/External.Ui.dll', name:'OpaqueTagHelper', qualifiedName:'External.OpaqueTagHelper', assembly:'External.Ui',
    metadataOnly:true, isTagHelper:true, attributes:[{name:'HtmlTargetElement',value:tag}],
    properties, methods:[], fields:{}, mappings:[], fragments:[], bases:[], usings:[], syntaxErrors:0};
}
function map(sources, types = [helper()]) {
  return createConfidenceMapper(sources,{semantic:true,metadata:{types,assemblies:[],semanticBinaries:[]}})(input);
}
function continued(result, cap = .65) {
  assert.ok(result.links.find(l=>l.kind==='UI').confidence < .9);
  const actions = result.links.filter(l=>l.kind==='ACTION');
  assert.ok(actions.length);
  assert.ok(actions.every(l=>l.confidence<=cap && l.reasons.includes('TAG_HELPER_OUTPUT_MAY_REWRITE')),JSON.stringify(actions));
  for (const kind of ['ENDPOINT','WEB_ACTION']) assert.ok(result.links.some(l=>l.kind===kind && l.confidence>=.9),JSON.stringify(result.links));
  assert.ok(result.chainConfidence<=cap);
}

for (const [name,markup] of [
  ['literal href','<a id="go" href="/dock/result">Go</a>'],
  ['asp anchor','<a id="go" asp-controller="Dock" asp-action="Result">Go</a>'],
  ['literal form','<form action="/dock/save" method="post"><button id="go">Go</button></form>'],
  ['asp form','<form asp-controller="Dock" asp-action="Save" method="post"><button id="go">Go</button></form>'],
  ['asp submitter','<form method="post"><button id="go" asp-controller="Dock" asp-action="Save">Go</button></form>'],
  ['onclick','<button id="go" type="button" onclick="fetch(\'/dock/result\')">Go</button>'],
  ['data attribute','<button id="go" type="button" data-href="/dock/result" onclick="location.href=this.dataset.href">Go</button>'],
  ['jQuery binding','<button id="go" type="button">Go</button><script src="/lib/jquery.js"></script><script>$("#go").on("click",function(){fetch("/dock/result");});</script>']
]) test('DLL body unavailable continues source action with capped confidence: '+name,()=>continued(map(fixture(markup))));

for (const [name,markup,property] of [
  ['asp-action','<a id="go" asp-controller="Dock" asp-action="Result">Go</a>',{name:'Destination',attributes:[{name:'HtmlAttributeName',value:'asp-action'}]}],
  ['href','<a id="go" href="/dock/result">Go</a>',{name:'Href',attributes:[]}],
  ['data dictionary','<button id="go" type="button" data-href="/dock/result" onclick="location.href=this.dataset.href">Go</button>',{name:'Data',attributes:[{name:'HtmlAttributeName',named:{DictionaryAttributePrefix:'data-'}}]}],
  ['form owner','<form asp-controller="Dock" asp-action="Save" method="post"><button id="go">Go</button></form>',{name:'Action',attributes:[{name:'HtmlAttributeName',value:'asp-action'}]}]
]) test('DLL metadata binding zeros the affected ACTION: '+name,()=>{
  const result=map(fixture(markup),[helper([property])]);continued(result,0);
  assert.ok(result.links.filter(l=>l.kind==='ACTION').every(l=>l.reasons.includes('TAG_HELPER_ACTION_ATTRIBUTE_BOUND')));
});

test('inherited DLL property bindings also zero ACTION',()=>{
  const child=helper();child.bases=['External.BaseHelper'];
  const parent={...helper([{name:'Href',attributes:[]}]),name:'BaseHelper',qualifiedName:'External.BaseHelper',isTagHelper:false,attributes:[]};
  continued(map(fixture('<a id="go" href="/dock/result">Go</a>'),[child,parent]),0);
});

test('non-bound or unrelated DLL properties do not zero ACTION',()=>{
  for(const property of [{name:'Href',attributes:[{name:'HtmlAttributeNotBound'}]},{name:'Color',attributes:[]}]) {
    const result=map(fixture('<a id="go" href="/dock/result">Go</a>'),[helper([property])]);continued(result);
    assert.equal(result.links.find(l=>l.kind==='ACTION').confidence,.65);
  }
});

test('unmatched DLL metadata does not zero literal source ACTION',()=>{
  const result=map(fixture('<a id="go" href="/dock/result">Go</a>'),[helper([{name:'Href'}],'aside')]);
  assert.equal(result.links.find(l=>l.kind==='ACTION').confidence,.65);
  assert.ok(result.links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));
  assert.ok(!result.links.some(l=>l.reasons.includes('TAG_HELPER_ACTION_ATTRIBUTE_BOUND')));
});

test('DLL continuation cannot enable an unimported or removed built-in route helper',()=>{
  for(const directive of ['@addTagHelper *, External.Ui','@addTagHelper *, External.Ui\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@removeTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers']) {
    const sources=fixture('<a id="go" asp-controller="Dock" asp-action="Result">Go</a>');
    sources.set('Web/Views/_ViewImports.cshtml',directive);
    const result=map(sources);
    assert.ok(!result.links.some(l=>l.kind==='ENDPOINT'&&l.confidence>=.9));
  }
});

test('source-known helpers keep the normal high-confidence chain',()=>{
  const sources=fixture('<a id="go" asp-controller="Dock" asp-action="Result">Go</a>');
  sources.set('Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  const result=map(sources,[]);assert.ok(result.coreConfidence>=.9);
  assert.ok(!result.links.some(l=>l.reasons.includes('TAG_HELPER_OUTPUT_MAY_REWRITE')));
});
