import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { discoverTraceMap, scriptBindings } from '../packages/cli/src/trace-map-discover.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { exportSummary, writeTraceMapReports } from '../packages/cli/src/trace-map-report.js';

const sha='a'.repeat(40), quiet=()=>{};
function fixture() {
  const base=mkdtempSync(join(tmpdir(),'trace-map-test-')),repo=join(base,'repo');mkdirSync(repo);
  const put=(file,text)=>{const path=join(repo,file);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,text);};
  put('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  put('Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();');
  put('Web/Controllers/OrdersController.cs',`using Microsoft.AspNetCore.Mvc;
[Route("orders")]
public class OrdersController:Controller {
 [HttpGet("")] public IActionResult Index(){return View();}
 [HttpPost("save")] public IActionResult Save(){return Ok();}
}`);
  put('Web/Views/Orders/Index.cshtml',`<button id="save" onclick="alert('ok')">Save</button>
<form id="order" asp-action="Save"><input id="submit" type="submit"></form>
<a class="nav" href="/orders">Orders</a><button class="dup"></button><button class="dup"></button>
<div id="bound"></div><span class="change"></span><div data-href="/orders"></div>
<script>document.getElementById('bound').addEventListener('focus',function(){});</script>`);
  put('Web/wwwroot/app.js',`$('#save').on('click',function(){});$(document).on('change','.change',function(){});$('#order').submit(function(){});$('.not-present').click(function(){});`);
  return {base,repo,put};
}
function snapshot(repo) {
  const result=[];
  function walk(dir){for(const e of readdirSync(dir,{withFileTypes:true})){const path=join(dir,e.name);if(e.isDirectory())walk(path);else result.push([path,statSync(path).mtimeMs,createHash('sha256').update(readFileSync(path)).digest('hex')]);}}
  walk(repo);return result;
}
test('discover Razor, forms, inline handlers, jQuery and DOM listeners with attribute URL',()=>{
  const {base,repo}=fixture(),out=join(base,'cases.json'),r=discoverTraceMap({repo,out,progress:quiet});
  assert.equal(r.cases.length,8);
  assert.ok(r.cases.every(c=>c.page==='/orders'));
  for(const [selector,interaction] of [['#save','click'],['#order','submit'],['#submit','click'],['#bound','focus'],['span.change','change']])assert.ok(r.cases.some(c=>c.selector===selector&&c.interaction===interaction));
  assert.ok(!r.cases.some(c=>c.selector.includes('not-present')));
  assert.equal(r.cases.filter(c=>c.selector==='#save'&&c.interaction==='click').length,1);
  assert.ok(r.cases.find(c=>c.selector==='button.dup').flags.includes('SELECTOR_NON_UNIQUE'));
  assert.deepEqual(JSON.parse(readFileSync(out,'utf8')),r);
  assert.deepEqual(discoverTraceMap({repo,progress:quiet}),r);
});
test('Areas, absolute route override, token routes and ambiguous pages stay scoped',()=>{
  const {repo,put}=fixture();
  put('Web/Areas/Ops/Controllers/DeskController.cs',`using Microsoft.AspNetCore.Mvc; [Area("Ops")][Route("[area]/[controller]")] public class DeskController:Controller { [HttpGet("[action]")] public IActionResult Start()=>View(); [HttpGet("~/absolute")] public IActionResult Absolute()=>View("Other"); }`);
  put('Web/Areas/Ops/Views/Desk/Start.cshtml','<button id="area"></button>');
  put('Web/Areas/Ops/Views/Desk/Other.cshtml','<button id="abs"></button>');
  put('Web/Views/Shared/Unknown.cshtml','<button id="unknown"></button>');
  const r=discoverTraceMap({repo,progress:quiet}).cases;
  assert.equal(r.find(c=>c.selector==='#area').page,'/Ops/Desk/Start');
  assert.equal(r.find(c=>c.selector==='#abs').page,'/absolute');
  assert.equal(r.find(c=>c.selector==='#unknown').page,'');
  assert.ok(r.find(c=>c.selector==='#unknown').flags.includes('PAGE_UNKNOWN'));
});
test('conventional routes must be present; HTML BeginForm and missing page are retained',()=>{
  const {repo,put}=fixture();
  put('Web/Program.cs','app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");');
  put('Web/Controllers/LegacyController.cs','public class LegacyController:Controller { public object Index()=>View(); }');
  put('Web/Views/Legacy/Index.cshtml','@using (Html.BeginForm("Send", "Legacy", FormMethod.Post, new { id = "legacy" })) { <input type="submit" id="submitLegacy" /> }');
  const r=discoverTraceMap({repo,progress:quiet}).cases;
  assert.equal(r.find(c=>c.selector==='#legacy').interaction,'submit');
  assert.equal(r.find(c=>c.selector==='#legacy').page,'/Legacy/Index');
  put('Web/Program.cs','');
  assert.equal(discoverTraceMap({repo,progress:quiet}).cases.find(c=>c.selector==='#legacy').page,'');
});
test('script AST ignores commented bindings and handles aliases, namespaces and NodeList callbacks',()=>{
  const r=scriptBindings(`// $('#absent').click(fn)
const item=document.querySelector('#one');item.addEventListener('input',fn);
document.querySelectorAll('.many').forEach(el=>el.addEventListener('change',fn));
$('#two').on('click.ns focus',fn);`);
  assert.deepEqual(r,[{selector:'#one',interaction:'input'},{selector:'.many',interaction:'change'},{selector:'#two',interaction:'click'},{selector:'#two',interaction:'focus'}]);
});
test('nonliteral/commented route attributes never fabricate a page URL',()=>{
  const {repo,put}=fixture();
  put('Web/Controllers/OpaqueController.cs',`[Route("opaque")] public class OpaqueController:Controller {
    [HttpGet(Dynamic)] public object Index()=>View();
    // [HttpGet("fake")]
    [HttpPost("post")] public object Post()=>View();
  }`);
  put('Web/Views/Opaque/Index.cshtml','<button id="opaque"></button>');
  put('Web/Views/Opaque/Post.cshtml','<button id="post"></button>');
  const r=discoverTraceMap({repo,progress:quiet});
  for(const id of ['#opaque','#post'])assert.equal(r.cases.find(c=>c.selector===id).page,'');
});
test('output inside source, source ancestor, existing output and output junction are rejected before writes',()=>{
  const {base,repo}=fixture(),before=snapshot(repo);
  assert.throws(()=>discoverTraceMap({repo,out:join(repo,'new/cases.json'),progress:quiet}),/TRACE_MAP_OUTPUT_OVERLAP/);
  assert.throws(()=>runTraceMap({repo,out:join(repo,'reports'),progress:quiet}),/TRACE_MAP_OUTPUT_OVERLAP/);
  assert.throws(()=>runTraceMap({repo,out:base,progress:quiet}),/TRACE_MAP_OUTPUT_OVERLAP/);
  const out=join(base,'existing.json');writeFileSync(out,'untouched');
  assert.throws(()=>discoverTraceMap({repo,out,progress:quiet}),/TRACE_MAP_OUTPUT_EXISTS/);
  const link=join(base,'alias');symlinkSync(repo,link,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>discoverTraceMap({repo,out:join(link,'cases.json'),progress:quiet}),/TRACE_MAP_OUTPUT_ESCAPE/);
  assert.deepEqual(snapshot(repo),before);assert.equal(readFileSync(out,'utf8'),'untouched');
});
test('summary allowlist blocks paths, source, URLs, names and dynamic reason suffixes',()=>{
  const secret=['C:\\PrivateRepo\\Secret.cs','https://secret.invalid/private','SecretController','SensitiveMethod','token=supersecret'];
  const s=exportSummary({total:5,highConfidence:2,pageUnknown:1,elapsedMs:9,engineSha:sha,
    reasons:[...secret,'API_CALL_SensitiveMethod','PAGE_UNKNOWN','SELECTOR_NON_UNIQUE'],kinds:['UI',...secret],warnings:[...secret,'CONF_MAP_EF_MODEL_UNAVAILABLE']});
  for(const value of secret)assert.ok(!s.includes(value));
  assert.ok(s.includes('TAVAN_API_CALL=1'));assert.ok(!s.includes('WRONG_CONFIRMED'));
  assert.ok(s.trim().split(/\r?\n/).every(line=>/^[A-Z_0-9]+=(?:\d+(?:\.\d+)?|[a-f0-9]{40})$/.test(line)));
  assert.throws(()=>exportSummary({total:'SensitiveMethod',highConfidence:0,pageUnknown:0,elapsedMs:1,engineSha:sha,reasons:[],kinds:[],warnings:[]}),/SUMMARY_INVALID/);
});
test('report escapes markup and unknown/nonunique candidates never enter high confidence',()=>{
  const {base}=fixture(),out=join(base,'reports'),engineDir=join(base,'engine');mkdirSync(engineDir);
  const cases=[{id:'one',page:'/orders',selector:'<img src=x onerror=alert(1)>',interaction:'click',source:{file:'Web/<x>.cshtml',line:1},flags:['SELECTOR_NON_UNIQUE']},{id:'two',page:'',selector:'#two',interaction:'click',source:{file:'Web/u.cshtml',line:1},flags:['PAGE_UNKNOWN']}];
  writeFileSync(join(engineDir,'one.json'),JSON.stringify({chainConfidence:.99,links:[{kind:'UI',file:'Web/<x>.cshtml',line:1,confidence:.99,reasons:['SELECTOR_UNIQUE']}]}));
  const r=writeTraceMapReports({out,discovery:{cases,warnings:[]},summary:null,engineDir,engineSha:sha,elapsedMs:()=>1});
  assert.equal(r.highConfidence,0);assert.equal(r.pageUnknown,1);
  const html=readFileSync(join(out,'rapor.html'),'utf8');
  assert.ok(!html.includes('<img src=x'));assert.ok(html.includes('&lt;img'));assert.ok(html.includes('connect-src \'none\''));
  assert.deepEqual(JSON.parse(readFileSync(join(out,'zincirler.json'),'utf8')).cases.map(c=>c.chainConfidence),[.65,0]);
});
test('full run keeps customer files and mtimes unchanged; empty inventory is supported',()=>{
  const {base,repo,put}=fixture();
  // A local inline effect needs no application build and exercises the real engine.
  put('Web/Views/Orders/Index.cshtml','<button id="go" onclick="alert(\'ok\')">Go</button>');
  const before=snapshot(repo),out=join(base,'run');
  const connect=Socket.prototype.connect,fetch=globalThis.fetch;
  let networkCalls=0,r;
  const denied=()=>{networkCalls++;throw new Error('NETWORK_FORBIDDEN');};
  try {Socket.prototype.connect=denied;globalThis.fetch=denied;r=runTraceMap({repo,out,progress:quiet});}
  finally {Socket.prototype.connect=connect;globalThis.fetch=fetch;}
  assert.equal(networkCalls,0);
  assert.equal(r.total,1);assert.equal(r.wrongConfirmed,0);assert.deepEqual(snapshot(repo),before);
  for(const file of ['rapor.html','zincirler.json','TRACE-MAP-OZET.txt','cases.json'])assert.ok(existsSync(join(out,file)));
  put('Web/Views/Orders/Index.cshtml','<p>No actions</p>');
  assert.equal(runTraceMap({repo,out:join(base,'empty'),progress:quiet}).total,0);
});
test('CLI diagnostics do not expose customer arguments and accepts discover',()=>{
  const {base,repo}=fixture();
  const result=spawnSync(process.execPath,['scripts/trace-map.mjs','run','--repo',repo,'--out',join(repo,'forbidden')],{encoding:'utf8'});
  assert.equal(result.status,1);assert.equal(result.stderr.trim(),'TRACE_MAP_OUTPUT_OVERLAP');assert.ok(!result.stderr.includes(repo));
  const r=execFileSync(process.execPath,['scripts/trace-map.mjs','discover','--repo',repo,'--out',join(base,'cli.json')],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  assert.ok(JSON.parse(r).total>0);
});
test('packager includes offline entrypoints, pinned engine and CRLF launcher',()=>{
  const s=readFileSync('scripts/package-conf-map.mjs','utf8');
  for(const value of ['RUN_TRACE_MAP.cmd','KILAVUZ-TRACE-MAP.md','scripts/trace-map.mjs','engine-version.json','chcp 65001','\\r\\n'])assert.ok(s.includes(value));
});
test('W1-D1: OZET bos taramada WRONG_CONFIRMED satiri icermez, CONFIRMED=0 icerir',()=>{
  const s=exportSummary({total:0,highConfidence:0,pageUnknown:0,elapsedMs:1,engineSha:sha,reasons:[],kinds:[],warnings:[]});
  assert.ok(!s.includes('WRONG_CONFIRMED'));assert.ok(s.split(/\r?\n/).includes('CONFIRMED=0'));
});
test('W1-D1: OZET dolu taramada WRONG_CONFIRMED satiri icermez, CONFIRMED=0 icerir',()=>{
  const s=exportSummary({total:5,highConfidence:2,pageUnknown:1,elapsedMs:9,engineSha:sha,reasons:['PAGE_UNKNOWN'],kinds:['UI','TABLE'],warnings:['PAGE_UNKNOWN']});
  assert.ok(!s.includes('WRONG_CONFIRMED'));assert.ok(s.split(/\r?\n/).includes('CONFIRMED=0'));
});
