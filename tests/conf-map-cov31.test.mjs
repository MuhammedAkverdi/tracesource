import test from 'node:test';
import assert from 'node:assert/strict';
import {parseServerMarkup,markupParents,closingTagOffset} from '../packages/frontend-instrumenter/src/server-rendered.js';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {decodeSource} from '../packages/csharp-dotnet-adapter/src/source-decoding.js';
import {razorCodeTokens} from '../packages/multi-repo-workspace/src/confidence-razor-bindings.js';
import {unconditionalMarkup} from '../packages/multi-repo-workspace/src/confidence-render-order.js';
import {razorMarkupUnreachable} from '../packages/multi-repo-workspace/src/confidence-razor-conditions.js';

const unicode='ı İ ş Ş ğ Ğ ü Ü ö Ö ç Ç 😀 €';
const ascii=unicode.replace(/[^\x00-\x7f]/g,'x'); // Preserve UTF-16 length, including both emoji units.
const view='Web/Views/Dock/Detail.cshtml',layout='Web/Views/Shared/_Layout.cshtml';
const form='<form id="form-dock-refresh" asp-controller="Dock" asp-action="Refresh" asp-route-id="@Model.Id" method="post"><button type="submit">Refresh</button></form>';
const button='<button id="btn-dock-delete" class="dock-delete" type="button" data-dock-id="@Model.Id">Delete</button>';
const section=`@section Scripts {
 <script>
 $(document).on('click', '#btn-dock-delete', function () {
   var selectedId = $(this).data('dock-id') || 101;
   $.ajax({ url: '@Url.Action("Delete", "Dock")', type: 'POST', data: { dockId: selectedId } });
 });
 </script>
}`;
function fixture(kind,text,{bom=false,eol='\n',partial=false,id=false,cssClass=false,literal=false,negative=false}={}) {
 const target=id?'btn-kaydı-sil':cssClass?'kaydı-sil':'btn-dock-delete';
 let markup=kind==='form'?form:button+section;
 if(id)markup=markup.replaceAll('btn-dock-delete',target);
 if(cssClass)markup=markup.replace('class="dock-delete"',`class="${target}"`).replace("'#btn-dock-delete'",`'.${target}'`);
 if(literal)markup=markup.replace('var selectedId',`var label = '${text}';\n   var selectedId`);
 const s=new Map([
  ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
  ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapDefaultControllerRoute();'],
  ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
  ['Web/Models/DockModel.cs','public class DockModel { public int Id { get; set; } }'],
  ['Web/Controllers/DockController.cs','using Microsoft.AspNetCore.Mvc;public class DockController:Controller{[HttpGet]public IActionResult Detail()=>View();[HttpPost]public IActionResult Refresh(int id)=>Ok();[HttpPost]public IActionResult Delete(int dockId)=>Ok();}'],
  [view,`@model DockModel\n@{Layout="_Layout";}\n<p>${text}</p>\n`+(partial?'@await Html.PartialAsync("_Note")\n':'')+markup],
  [layout,`<p>${text}</p>\n<style>/* ${text} */</style>\n@RenderBody()\n<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>\n`+(negative?'':'@await RenderSectionAsync("Scripts", required: false)')]
 ]);
 if(partial)s.set('Web/Views/Dock/_Note.cshtml',`<p>${text}</p><style>/* ${text} */</style>`);
 // Exercise the same byte decoder as the CLI, with a real UTF-8 BOM when requested.
 for(const [file,value] of s)if(file.endsWith('.cshtml'))s.set(file,decodeSource(Buffer.from((bom?'\ufeff':'')+value.replace(/\n/g,eol),'utf8'),file,null));
 const selector=kind==='form'?'form#form-dock-refresh button[type=submit]':(cssClass?'.':'#')+target;
 return {sources:s,selector};
}
function run(f) {return createConfidenceMapper(f.sources,{semantic:true})({id:'synthetic',page:'/Dock/Detail',selector:f.selector,interaction:'click'});}
function signature(r) {
 return {core:r.coreConfidence,chain:r.chainConfidence,warnings:r.warnings,
  links:r.links.map(({kind,confidence,file,line,symbol,method,route,reasons})=>({kind,confidence,file,line,symbol,method,route,reasons}))};
}
function high(r,kind) {
 assert.ok(r.coreConfidence>=.9&&r.chainConfidence>=.9,JSON.stringify(r));
 for(const k of ['UI',kind==='form'?'FORM':'HANDLER','ENDPOINT','WEB_ACTION'])assert.ok(r.links.some(l=>l.kind===k&&l.confidence>=.9&&Number.isInteger(l.line)&&l.line>0),k);
 assert.match(r.links.find(l=>l.kind==='WEB_ACTION').symbol,new RegExp('DockController\\.'+(kind==='form'?'Refresh':'Delete')+'\\('));
}

test('COV31 offsets: raw closing tags keep original UTF-16 positions and parent relationships',()=>{
 for(const prefix of [ascii,unicode])for(const eol of ['\n','\r\n'])for(const bom of ['', '\ufeff']){
  const body=`const label = '${prefix}';${eol}`;
  const text=`${bom}<p>${prefix}</p>${eol}<ScRiPt>${body}</sCrIpT><style>${prefix}</STYLE><form><button></button></form>`;
  const p=parseServerMarkup(text),block=p.scriptBlocks[0];
  assert.equal(block.start,text.indexOf(body));
  assert.equal(block.end,text.indexOf('</sCrIpT>'));
  assert.equal(text.slice(block.start,block.end),body);
  assert.equal(block.line,2);
  assert.deepEqual(p.elements.map(e=>text.slice(e.offset,e.tagEnd)),['<p>','<ScRiPt>','<style>','<form>','<button>']);
  assert.deepEqual(markupParents(text,p),[null,null,null,null,3]);
 }
});

test('COV31 offsets: Razor lexer and environment boundaries use the same original text',()=>{
 for(const prefix of [ascii,unicode]){
  const text=`<p>${prefix}</p>@{<SCRIPT>const label='${prefix}';</SCRIPT> var after = 1;}`;
  assert.ok(razorCodeTokens(text).some(t=>t.value==='after'&&t.start===text.indexOf('after')));
  const raw=`<p>${prefix}</p><environment><span>inside</span></environment><script>ok();</script>`;
  const parsed=parseServerMarkup(raw),view={text:raw,parsed,elements:parsed.elements};
  assert.equal(unconditionalMarkup(view,raw.indexOf('inside')),false);
  assert.equal(unconditionalMarkup(view,raw.indexOf('<script>')),true);
  const stopped=`@{<p>${prefix}</p>return;}<button id="after"></button>`;
  const parsedStop=parseServerMarkup(stopped);
  assert.equal(razorMarkupUnreachable({text:stopped,parsed:parsedStop,elements:parsedStop.elements},stopped.indexOf('<button')),true);
 }
 assert.equal(closingTagOffset('İ</vXc></V.C>','v.c',0),7);
 assert.equal(closingTagOffset('İ<script>','script',0),-1);
});

for(const kind of ['form','section'])for(const bom of [false,true])for(const eol of ['\n','\r\n'])
 test(`COV31 ${kind}: Turkish/emoji/euro before UI and scripts; BOM=${bom}, EOL=${JSON.stringify(eol)}`,()=>{
  const opts={bom,eol,partial:true};
  const expected=run(fixture(kind,ascii,opts)),actual=run(fixture(kind,unicode,opts));
  high(expected,kind);high(actual,kind);assert.deepEqual(signature(actual),signature(expected));
 });

for(const variant of ['id','cssClass','literal'])test('COV31 section: Unicode '+variant+' equals ASCII source lines and confidence',()=>{
 const opts={[variant]:true};
 const u=fixture('section',unicode,opts),a=fixture('section',ascii,opts);
 if(variant!=='literal'){
  for(const [f,t] of a.sources)a.sources.set(f,t.replaceAll('kaydı','kaydi'));
  a.selector=a.selector.replace('kaydı','kaydi');
 }
 const expected=run(a),actual=run(u);high(expected,'section');high(actual,'section');
 const normalized=signature(actual);
 for(const link of normalized.links)if(link.symbol)link.symbol=link.symbol.replaceAll('kaydı','kaydi');
 assert.deepEqual(normalized,signature(expected));
});

for(const variant of ['duplicate id','duplicate class','malformed selector'])test('COV31 fail-closed: Unicode '+variant,()=>{
 const f=fixture('section',unicode,variant==='duplicate class'?{cssClass:true}:{id:true});
 if(variant==='malformed selector')f.selector+='[';
 if(variant==='duplicate id')f.sources.set(view,f.sources.get(view).replace('@section', '<button id="btn-kaydı-sil" type="button"></button>@section'));
 if(variant==='duplicate class')f.sources.set(view,f.sources.get(view).replace('@section', '<button class="kaydı-sil" type="button"></button>@section'));
 const r=run(f);assert.ok(r.coreConfidence<.9);assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9));
});

for(const kind of ['form','section'])test('COV31 fail-closed: Unicode preserves missing evidence: '+kind,()=>{
 const a=fixture(kind,ascii,{negative:true}),u=fixture(kind,unicode,{negative:true});
 if(kind==='form')for(const f of [a,u])f.sources.delete('Web/Views/_ViewImports.cshtml');
 const expected=run(a),actual=run(u);
 assert.ok(actual.coreConfidence<.9);assert.ok(!actual.links.some(l=>l.kind==='WEB_ACTION'&&l.confidence>=.9));
 assert.deepEqual(signature(actual),signature(expected));
});
