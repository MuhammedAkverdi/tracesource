import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createBrowser } from '../s1-browser.mjs';
import { DocumentObservation } from '../../../pilot/runtime-witness/BrowserParserSpike/DocumentObservation.mjs';

test('scripted target path is observed without granting source authority', {timeout:90_000}, async t => {
  const work=await mkdtemp(join(tmpdir(),'trace-g8-target-path-'));
  const doc=Buffer.from('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/style.css"></head><body>'+
    '<main><i id="before">before</i><button id="target">Genel Bakış</button><section id="later">later</section></main>'+
    '<script src="/app.js"></script><script src="/missing.js"></script></body></html>');
  let mode='clean';
  const server=createServer((req,res)=>{
    if(req.url==='/app.js') {res.setHeader('Content-Type','text/javascript');res.end(mode==='early-target'?
      'const e=document.getElementById("target");e.setAttribute("data-probe","x");e.removeAttribute("data-probe");':
      'document.getElementById("later").setAttribute("data-ready","yes");');}
    else if(req.url==='/style.css') {res.setHeader('Content-Type','text/css');res.end('button { display: block }');}
    else if(req.url.startsWith('/?mode=')||req.url==='/') {mode=req.url.includes('early-target')?'early-target':'clean';res.setHeader('Content-Type','text/html; charset=utf-8');res.end(doc);}
    else {res.statusCode=404;res.end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  let browser,observation;
  try {
    const origin=`http://127.0.0.1:${server.address().port}`;
    browser=await createBrowser(origin,work);
    observation=new DocumentObservation(browser.c,{targetPath:true});await observation.install();
    const navigate=async(mode='clean')=>{observation.begin();const prior=browser.load();observation.bind(await browser.c.send('Page.navigate',{url:origin+'/?mode='+mode}));await browser.settle(prior);};
    const read=async(equal=true)=>{
      const r=await observation.observe('#target',async()=>({ownedBytes:equal?Buffer.from(doc):Buffer.from('different')}));
      assert.equal(r.confirmedClaims,0);assert.equal(r.productCapability,'DISABLED');assert.equal(r.candidateObserved,false);
      return r;
    };
    await navigate();
    await t.test('external scripts and later sibling mutations preserve the exact target path',async()=>{
      const r=await read();assert.equal(r.parserAdmission.state,'OBSERVED',r.code);
      assert.equal(r.documentEqual,false);assert.equal(r.snapshotPathEqual,true);
      assert.ok(r.parseTimeScripts>0);assert.equal(r.targetTouched,false);
      assert.equal(r.mutationCoverage,'TARGET_PATH_DOCUMENT_START_OBSERVER');
    });
    for(const [name,expression] of [
      ['target attribute restore','const e=document.getElementById("target");e.setAttribute("data-x","1");e.removeAttribute("data-x");'],
      ['ancestor attribute restore','const e=document.querySelector("main");e.setAttribute("data-x","1");e.removeAttribute("data-x");'],
      ['earlier sibling attribute restore','const e=document.getElementById("before");e.setAttribute("data-x","1");e.removeAttribute("data-x");'],
      ['earlier sibling insertion restore','const e=document.createElement("b");document.querySelector("main").insertBefore(e,document.getElementById("target"));e.remove();'],
      ['equal innerHTML replacement','const e=document.getElementById("target");e.innerHTML=e.innerHTML;']
    ]) await t.test(name+' rejects despite restored path equality',async()=>{
      await navigate();await browser.c.evaluate('(()=>{'+expression+'})()');
      const r=await read();assert.equal(r.snapshotPathEqual,true);assert.equal(r.targetTouched,true);
      assert.equal(r.parserAdmission.state,'UNVERIFIED');
    });
    await t.test('later sibling insertion/removal leaves the target path unchanged',async()=>{
      await navigate();await browser.c.evaluate('(()=>{const e=document.createElement("b");document.querySelector("main").append(e);e.remove();})()');
      const r=await read();assert.equal(r.targetTouched,false);assert.equal(r.parserAdmission.state,'OBSERVED',r.code);
    });
    await t.test('parser-time script target attribute restore retains a permanent target history',async()=>{
      await navigate('early-target');const r=await read();assert.equal(r.snapshotPathEqual,true);assert.equal(r.targetTouched,true);
      assert.equal(r.parserAdmission.state,'UNVERIFIED');
    });
    await t.test('byte mismatch rejects with an otherwise clean path',async()=>{
      await navigate();const r=await read(false);assert.equal(r.responseBodyHashEqual,false);assert.equal(r.parserAdmission.state,'UNVERIFIED');
    });
    await t.test('trusted dispatch preserves its path after the handler changes the target',async()=>{
      await navigate();await observation.armInput('#target',async()=>({ownedBytes:Buffer.from(doc)}));
      await browser.c.evaluate('document.getElementById("target").addEventListener("click",()=>document.getElementById("target").setAttribute("data-handler","changed"))');
      await browser.click('#target');const r=await observation.observeInput();
      assert.equal(r.inputDispatchSealed,true);assert.equal(r.targetTouched,false);
      assert.equal(r.snapshotPathEqual,true);assert.equal(r.parserAdmission.state,'OBSERVED');
      assert.equal(r.confirmedClaims,0);assert.equal((await read()).targetTouched,true);
    });
    await t.test('script-dispatched click cannot seal the input fence',async()=>{
      await navigate();await observation.armInput('#target',async()=>({ownedBytes:Buffer.from(doc)}));
      await browser.c.evaluate('document.getElementById("target").click()');
      const r=await observation.observeInput();assert.equal(r.inputDispatchSealed,false);
      assert.equal(r.parserAdmission.state,'UNVERIFIED');assert.equal(r.confirmedClaims,0);
    });
    await t.test('pre-dispatch restored ancestor mutation is retained at input',async()=>{
      await navigate();await observation.armInput('#target',async()=>({ownedBytes:Buffer.from(doc)}));
      await browser.c.evaluate('document.querySelector("main").setAttribute("data-x","1");document.querySelector("main").removeAttribute("data-x")');
      await browser.click('#target');const r=await observation.observeInput();
      assert.equal(r.inputDispatchSealed,true);assert.equal(r.ancestorTouched,true);
      assert.equal(r.parserAdmission.state,'UNVERIFIED');assert.equal(r.confirmedClaims,0);
    });
  } finally {
    observation?.close();await browser?.close();await new Promise(r=>server.close(r));
    const rel=relative(resolve(tmpdir()),resolve(work));if(!rel||rel.startsWith('..')||isAbsolute(rel))throw Error('G8_TARGET_CLEANUP_SCOPE');
    await rm(work,{recursive:true,force:true});doc.fill(0);
  }
});
