// Windows: gate-run -> node tests/fixtures/observe-native-latency.mjs [browser.exe] [fresh-out-dir].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTraceGozlem, resolveObserveTools } from '../../packages/cli/src/trace-map/observe-launcher.js';
import { observeBankApiArgs, observeBankWebArgs } from './observe-demo-fixtures.mjs';
import { withUiInputLock } from './test-env.mjs';
const root=fileURLToPath(new URL('../..',import.meta.url));
const out=resolve(process.argv[3] || join(root,`.trace/observe-native-latency-${Date.now()}`));
assert.equal(existsSync(out),false,'fresh native output required');mkdirSync(out,{recursive:true});
const browser=resolve(process.argv[2] || resolveObserveTools({ packageRoot:root }).browserExe);
const ps=resolve(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
let sessionBorn;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function native(args) {
 return new Promise((done,reject)=>{
  const child=spawn(ps,['-NoProfile','-MTA','-File',fileURLToPath(new URL('./observe-native-mouse.ps1',import.meta.url)),'-ImagePath',browser,'-NotBeforeUnixMs',String(sessionBorn),...args],{stdio:['ignore','pipe','pipe'],windowsHide:true});
  let log='';child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
  const timer=setTimeout(()=>{child.kill();reject(new Error('Native input timeout'));},90000);
  child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);appendFileSync(join(out,'native-input.log'),log);code===0?done():reject(new Error('Native input failed; see native-input.log'));});
 });
}
await withUiInputLock(async()=>{
 sessionBorn=Date.now();
 const session=runTraceGozlem({packageRoot:root,repo:join(root,'tests/observe-app'),
 targets:[
 {type:'dll',path:join(root,'.trace/observe-h1/bin/api/ObserveBank.Api.dll'),serviceName:'Banka.Api',urls:'http://127.0.0.1:15981',args:observeBankApiArgs(join(out,'bank.db').replaceAll('\\','/')),env:{},cwd:join(root,'tests/observe-app/src/ObserveBank.Api')},
 {type:'dll',path:join(root,'.trace/observe-h1/bin/web/ObserveBank.Web.dll'),serviceName:'Banka.Web',urls:'http://127.0.0.1:15980',args:observeBankWebArgs('http://127.0.0.1:15981'),env:{},cwd:join(root,'tests/observe-app/src/ObserveBank.Web')}
 ],startUrl:'http://127.0.0.1:15980/Banking/Index',otlpPort:14919,otlpGrpcPort:14918,outDir:out,
 browserCommand:{exe:browser,args:['--observe','--interactive','--url','http://127.0.0.1:15980/Banking/Index','--live-dir']},deleteSpansOnExit:true});
 session.catch(()=>{});
 let res;
 const renderedTimes=new Map();
 try {
  for(const [i,[prefix,selector]] of [['Bakiye','#btn-balance'],['Havale','#btn-transfer'],['Hesap','#btn-statement-submit'],['Uyum','#btn-audit']].entries()) {
   await native(['-NamePrefix',prefix,...(i===0?['-Initial']:[])]);
   const started=Date.now(),seq=i+1;
   let panel;
   while(Date.now()-started<10000) {
    try { panel=JSON.parse(readFileSync(join(out,'live/panel-view.json'),'utf8')); } catch {}
    if(panel?.currentSeq===seq&&panel.statusLevel!=='BEKLIYOR')break;
    await wait(100);
   }
   assert.equal(panel?.currentSeq,seq,`native action ${seq} not displayed`);
   assert.equal(panel.statusLevel,'GOZLENDI');
   let rendered;
   while(Date.now()-started<10000) {
    try { rendered=JSON.parse(readFileSync(join(out,'live/rendered.json'),'utf8')); } catch {}
    if(rendered?.seq===seq&&rendered.status==='GOZLENDI')break;
    await wait(100);
   }
   assert.equal(rendered?.seq,seq,`native panel ${seq} not rendered`);
   assert.equal(rendered.status,'GOZLENDI',`native panel ${seq} not observed`);
   renderedTimes.set(seq,statSync(join(out,'live/rendered.json')).mtimeMs);
   const enrichmentStarted=Date.now();
   let enriched=false;
   while(Date.now()-enrichmentStarted<120000) {
    const timing=readFileSync(join(out,'live/timing.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
    enriched=timing.some(e=>e.seq===seq&&e.stage==='enriched_panel_written');
    if(enriched)break;
    assert.ok(!timing.some(e=>e.seq===seq&&e.stage==='enrichment_failed'),`native enrichment failed ${seq}`);
    await wait(100);
   }
   assert.ok(enriched,`native enrichment not written ${seq}`);
   const records=readFileSync(join(out,'live/clicks.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
   assert.ok(records.some(r=>r.seq===seq&&r.selector===selector),`native target mismatch ${seq}`);
  }
 } finally {
  await native(['-Close']);res=await session;
 }
 assert.equal(res.ok,true,res.message);assert.equal(res.clickCount,4);assert.equal(res.observedCount,4);assert.equal(res.spansDeleted,true);
 const events=readFileSync(join(out,'live/timing.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
 const metrics=[1,2,3,4].map(seq=>{
  const t=Object.fromEntries(events.filter(e=>e.seq===seq).map(e=>[e.stage,e.atMs]));
  const row={seq,firstMs:t.observed_panel_written-t.click,afterRequestsMs:t.observed_panel_written-t.requests_completed,enrichedMs:t.enriched_panel_written-t.click,renderedMs:Math.round(renderedTimes.get(seq)-t.click)};
  assert.ok(Number.isFinite(row.firstMs)&&row.firstMs>=0&&row.firstMs<=10000);
  assert.ok(row.renderedMs>=0&&row.renderedMs<=10000);
  assert.ok(Number.isFinite(row.enrichedMs)&&row.enrichedMs>=row.firstMs);
  assert.ok(row.afterRequestsMs>=0&&row.afterRequestsMs<=5000);
  return row;
 });
 const result={observed:4,prepareCount:events.filter(e=>e.stage==='static_prepare_started').length,metrics};
 assert.equal(result.prepareCount,1);writeFileSync(join(out,'metrics.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
});
