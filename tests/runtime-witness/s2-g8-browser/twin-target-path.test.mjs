import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createBrowser} from '../s1-browser.mjs';
import {DocumentObservation} from '../../../pilot/runtime-witness/BrowserParserSpike/DocumentObservation.mjs';
const root=fileURLToPath(new URL('../../bank-twin-v3/',import.meta.url));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function stop(p){if(!p?.pid||p.exitCode!==null||p.signalCode!==null)return;execFileSync('taskkill',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await new Promise(r=>p.exitCode!==null||p.signalCode!==null?r():p.once('exit',r));}
async function ready(url,p){for(let i=0;i<200;i++){if(p.exitCode!==null)throw Error('G8_TWIN_PROCESS_EXIT');try{const r=await fetch(url);await r.arrayBuffer();if(r.status===200)return;}catch{}await pause(100);}throw Error('G8_TWIN_START_TIMEOUT');}
test('real Bank.Web BT2-001 layout, RCL helpers and jQuery preserve target parser path', {timeout:90_000},async t=>{
  if(!process.env.TRACE_G8_DOTNET)throw Error('G8_TWIN_DOTNET_REQUIRED');
  const work=await mkdtemp(join(tmpdir(),'trace-g8-real-twin-'));let api,web,browser,observation;
  try{
    const apiPort=await port(),webPort=await port();
    const start=(name,p)=>spawn(process.env.TRACE_G8_DOTNET,[join(root,`src/${name}/bin/Release/net9.0/${name}.dll`),'--urls',`http://127.0.0.1:${p}`],
      {cwd:join(root,`src/${name}`),env:{...process.env,BankApi__BaseUrl:`http://127.0.0.1:${apiPort}`,ASPNETCORE_ENVIRONMENT:'Development'},windowsHide:true,stdio:'ignore'});
    api=start('Bank.Api',apiPort);await ready(`http://127.0.0.1:${apiPort}/api/accounts`,api);
    web=start('Bank.Web',webPort);const origin=`http://127.0.0.1:${webPort}`;await ready(origin+'/',web);
    browser=await createBrowser(origin,work);observation=new DocumentObservation(browser.c,{targetPath:true});await observation.install();
    const navigate=async()=>{observation.begin();const previous=browser.load();observation.bind(await browser.c.send('Page.navigate',{url:origin+'/'}));await browser.settle(previous);};
    // No response from a second fetch is passed off as the initial native
    // request's managed bytes. Missing emitter/Ticket must keep claims closed.
    const read=async()=>observation.observe('#tab-overview',async()=>({}));
    await navigate();
    await t.test('actual unmodified Razor layout/scripts have the same target path',async()=>{
      assert.equal(await browser.c.evaluate('typeof jQuery === "function" && document.querySelectorAll("script[src]").length >= 2 && document.querySelectorAll("bank-card").length === 0'),true);
      const r=await read();assert.equal(r.snapshotPathEqual,true,r.code);assert.equal(r.snapshotNodeBound,true);
      assert.equal(r.targetTouched,false);assert.equal(r.ancestorTouched,false);assert.equal(r.mutationProfileSupported,true);
      assert.equal(r.observationComplete,true);assert.ok(r.parseTimeScripts>0);
    });
    await t.test('missing same-request managed bytes/emitter cannot issue UI_SOURCE',async()=>{
      const r=await read();assert.equal(r.responseBodyHashEqual,false);assert.equal(r.candidateObserved,false);
      assert.equal(r.offsetCandidateObserved,false);assert.equal(r.confirmedClaims,0);assert.equal(r.productCapability,'DISABLED');
    });
    await t.test('jQuery target attribute restore rejects with an equal DOM path',async()=>{
      await browser.c.evaluate('jQuery("#tab-overview").attr("data-probe","x").removeAttr("data-probe")');
      const r=await read();assert.equal(r.snapshotPathEqual,true);assert.equal(r.targetTouched,true);assert.equal(r.candidateObserved,false);
    });
    await t.test('fresh actual document recovers its independent target path',async()=>{
      await navigate();const r=await read();assert.equal(r.snapshotPathEqual,true);assert.equal(r.targetTouched,false);assert.equal(r.confirmedClaims,0);
    });
    await t.test('actual BT2-001 dispatch seals the clean path before bank-app changes its class',async()=>{
      await observation.armInput('#tab-overview',async()=>({}));
      await browser.click('#tab-overview');const r=await observation.observeInput();
      assert.equal(r.inputDispatchSealed,true);assert.equal(r.snapshotPathEqual,true);
      assert.equal(r.targetTouched,false);assert.equal(r.confirmedClaims,0);
      const live=await read();assert.equal(live.targetTouched,true);
      // Post-handler mutations remain in history, while this exact input keeps
      // its pre-handler facts. Missing Ticket still prevents source admission.
    });
    await t.test('pre-input restored target mutation remains rejected by the dispatch fence',async()=>{
      await navigate();await observation.armInput('#tab-overview',async()=>({}));
      await browser.c.evaluate('jQuery("#tab-overview").attr("data-probe","x").removeAttr("data-probe")');
      await browser.click('#tab-overview');const r=await observation.observeInput();
      assert.equal(r.inputDispatchSealed,true);assert.equal(r.targetTouched,true);
      assert.equal(r.parserAdmission.state,'UNVERIFIED');assert.equal(r.confirmedClaims,0);
    });
  }finally{
    observation?.close();await browser?.close();await stop(web);await stop(api);
    const rel=relative(resolve(tmpdir()),resolve(work));if(!rel||rel.startsWith('..')||isAbsolute(rel))throw Error('G8_TWIN_CLEANUP_SCOPE');await rm(work,{recursive:true,force:true});
  }
});
