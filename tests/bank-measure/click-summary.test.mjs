import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CLICK_KEYS, validateClickCounts, clickSummaryText, createClickSummary, handleClickSummary } from '../../pilot/runtime/trace-click-summary.mjs';
import { assertTraceMapTextPrivate, verifyTraceMapInput } from '../../tools/bank-measure/pack-zip.mjs';
import { countsOnlySummary } from '../../pilot/runtime/trace-map-source.mjs';
const codes = new Set(['SCRIPT_MARKUP_CONDITIONAL','TAG_HELPER_OUTPUT_MAY_REWRITE']);
const event = () => ({...Object.fromEntries(CLICK_KEYS.map(k=>[k,0])),TIKLAMA_SAYISI:1,ARAMA_INDEX_ESLESMESI:1,INCELE:1,HALKA_SERVICE_GE_090:2,TAVAN_SCRIPT_MARKUP_CONDITIONAL:1});
const root = mkdtempSync(join(tmpdir(),'trace-click-test-'));
test.after(()=>rmSync(root,{recursive:true,force:true}));
test('click summary accumulates numeric counts, public top twenty and unified MOTOR_SHA',()=>{
  const file=join(root,'results/TRACE-TIKLAMA-OZET.txt'),sha='a376a463488b547867b6cf388dd79bc945ce42c2';
  const record=createClickSummary({file,codes,engineSha:sha}); record(event()); record(event());
  const text=readFileSync(file,'utf8'); assert.equal(countsOnlySummary(text),text);
  assert.match(text,/TIKLAMA_SAYISI=2\n/); assert.match(text,/HALKA_SERVICE_GE_090=4\n/); assert.match(text,/TAVAN_SCRIPT_MARKUP_CONDITIONAL=2\n/);
  assert(text.trim().split('\n').every(row=>/^(?:[A-Z][A-Za-z0-9_]*=\d+|MOTOR_SHA=[a-f0-9]{40})$/u.test(row)));
  assert.match(text, new RegExp(`^MOTOR_SHA=${sha}$`, 'mu'));
  const manyCodes=new Set(Array.from({length:25},(_,i)=>'CODE_'+i));
  const totals={...event(),...Object.fromEntries([...manyCodes].map((k,i)=>['TAVAN_'+k,i]))}; delete totals.TAVAN_SCRIPT_MARKUP_CONDITIONAL;
  assert.equal(clickSummaryText(totals,manyCodes,sha).split('\n').filter(r=>r.startsWith('TAVAN_')).length,20);
});
test('path, selector, arbitrary code and malformed numeric canaries fail closed without modifying summary',()=>{
  const file=join(root,'negative.txt'),record=createClickSummary({file,codes,engineSha:'a'.repeat(40)}); record(event()); const before=readFileSync(file,'utf8');
  for(const bad of [{...event(),REPO:'C:/CANARY/private'},{...event(),SELECTOR:'#CANARY'},{...event(),TAVAN_CANARY:1},{...event(),TIKLAMA_SAYISI:2},{...event(),HALKA_SERVICE_GE_090:-1},{...event(),INCELE:NaN},{...event(),ARAMA_TEK_VAKA:1}]) {
    assert.throws(()=>record(bad),/TRACE_CLICK_SUMMARY_INVALID/); assert.equal(readFileSync(file,'utf8'),before);
  }
  for(const canary of ['REPO=C:/CANARY/private','SELECTOR=#CANARY']) assert.throws(()=>countsOnlySummary(before+canary+'\n'),/TRACE_MAP_SUMMARY_INVALID/);
  assert.throws(()=>validateClickCounts([],codes),/INVALID/);
});
test('composition resolution and >=0.90 chains export numeric counters with binary validation',()=>{
  const key='OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION';
  const value={...event(),INCELE:0,ZINCIR_GE_090:1,[key]:1};
  const file=join(root,'composition.txt'),record=createClickSummary({file,codes,engineSha:'a'.repeat(40)});
  record(value); record(value);
  const text=readFileSync(file,'utf8');assert.equal(countsOnlySummary(text),text);
  assert.match(text,/OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION=2\n/);assert.match(text,/ZINCIR_GE_090=2\n/);
  assert.throws(()=>record({...value,[key]:2}),/TRACE_CLICK_SUMMARY_INVALID/);
});
test('authenticated loopback summary endpoint rejects text and unauthorized writes',async()=>{
  let writes=0;const server=createServer(async(req,res)=>{await handleClickSummary(req,res,{token:'test',record:value=>{validateClickCounts(value,codes);writes++;}});});
  server.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+server.address().port+'/trace-map/click-summary';
  try {
    const send=(body,token='test')=>fetch(url,{method:'POST',headers:{'x-trace-token':token},body:JSON.stringify(body)});
    assert.equal((await send(event(),'bad')).status,401);assert.equal((await send({...event(),SELECTOR:'#CANARY'})).status,400);
    assert.equal((await send(event())).status,204);assert.equal(writes,1);
  }finally{server.closeAllConnections();await new Promise(ok=>server.close(ok));}
});

test('observed form submission counter is numeric, binary per click and present in empty summary',()=>{
  const key='OBSERVED_FORM_SUBMIT_RESOLVES_OWNER',file=join(root,'form-owner.txt');
  const record=createClickSummary({file,codes,engineSha:'a'.repeat(40)});
  assert.match(readFileSync(file,'utf8'),/OBSERVED_FORM_SUBMIT_RESOLVES_OWNER=0\n/);
  record({...event(),[key]:1});record({...event(),[key]:1});
  assert.match(readFileSync(file,'utf8'),/OBSERVED_FORM_SUBMIT_RESOLVES_OWNER=2\n/);
  assert.equal(countsOnlySummary(readFileSync(file,'utf8')),readFileSync(file,'utf8'));
  assert.throws(()=>record({...event(),[key]:2}),/TRACE_CLICK_SUMMARY_INVALID/);
});
test('trace-map text privacy gate rejects developer path variants and username',()=>{
  for(const value of ['C:/Users/CANARY/private','C:\\Users\\CANARY\\private','C:\\\\Users\\\\CANARY\\\\private','built by SECRET_USER'])
    for(const ext of ['md','txt','json','cmd']) assert.throws(()=>assertTraceMapTextPrivate('file.'+ext,Buffer.from(value),'SECRET_USER'),/TRACE_MAP_PACKAGE_LOCAL_PATH/);
  assert.throws(()=>assertTraceMapTextPrivate('file.txt',Buffer.from('\ufeffC:\\Users\\CANARY','utf16le'),'SECRET_USER'),/LOCAL_PATH/);
  assertTraceMapTextPrivate('file.txt',Buffer.from('Use offline runtime'),'SECRET_USER');
});
test('verified manifest with local developer path stops trace-map packaging',()=>{
  const dir=join(root,'engine');mkdirSync(dir);
  const files=['trace-map.cmd','scripts/trace-map.mjs','scripts/conf-map.mjs','runtime/node/node.exe','conf-map-schema.md'].map(file=>{
    const bytes=Buffer.from(file.endsWith('.md')?'C:/Users/CANARY/private':'synthetic');mkdirSync(join(dir,file,'..'),{recursive:true});writeFileSync(join(dir,file),bytes);
    return{file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  });
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({schemaVersion:'trace.conf-map-package/1',engineCommit:'a'.repeat(40),files}));
  assert.throws(()=>verifyTraceMapInput(dir),/TRACE_MAP_PACKAGE_LOCAL_PATH/);
});
