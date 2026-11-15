import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { evaluateGenerationEffect, PACKAGE_GENERATION_EVALUATION_FAILED } from '../../packages/csharp-dotnet-adapter/src/package-generation-evaluation.js';
const marker=Buffer.from('<Project><PropertyGroup><SyntheticMarker>true</SyntheticMarker></PropertyGroup></Project>');
const sdk={command:'synthetic-dotnet',sdkVersion:'9.0.318'};
const output=()=>({Properties:Object.fromEntries(['EnableDefaultCompileItems','DefineConstants','LangVersion','RazorLangVersion','UseRazorSourceGenerator'].map(k=>[k,''])),
  Items:Object.fromEntries(['Compile','AdditionalFiles','Analyzer','RazorGenerate','Content'].map(k=>[k,[]]))});
const runWith=(run,onDiagnostic)=>evaluateGenerationEffect(marker,'net9.0',{locateSdk:()=>sdk,run,onDiagnostic});
test('generation evaluation compares both validated SDK results in one isolated probe',()=>{
  const paths=[];const r=runWith((command,args,options)=>{
    assert.equal(command,sdk.command);assert.ok(args.includes('-nodeReuse:false'));assert.ok(args.includes('-maxcpucount:1'));
    assert.equal(options.env.MSBUILDDISABLENODEREUSE,'1');assert.equal(options.timeout,60000);
    assert.ok(!args.some(a=>a.startsWith('-target')||a.startsWith('-restore')));
    paths.push(args[1]);assert.equal(readFileSync(join(dirname(args[1]),'input.props'),'utf8'),marker.toString());return JSON.stringify(output());
  });assert.equal(r.inert,true);assert.equal(r.reason,null);assert.equal(paths.length,2);assert.equal(paths[0],paths[1]);assert.equal(existsSync(dirname(paths[0])),false);
});
for(const stage of ['BASELINE','IMPORTED'])test(`generation ${stage} timeout retries the complete pair exactly once with a fresh directory`,()=>{
  const paths=[],records=[];let calls=0;
  const r=runWith((_,args)=>{paths.push(args[1]);calls++;if(calls===(stage==='BASELINE'?1:2))throw Object.assign(new Error('private-path-value'),{code:'ETIMEDOUT',status:null,signal:'SIGTERM'});return JSON.stringify(output());},record=>records.push(record));
  assert.equal(r.inert,true);assert.equal(calls,stage==='BASELINE'?3:4);assert.notEqual(paths[0],paths.at(-1));assert.ok(paths.every(p=>!existsSync(dirname(p))));
  assert.equal(records.filter(r=>r.failureCode==='TIMEOUT').length,1);assert.ok(!JSON.stringify(records).includes('private-path-value'));
});
test('generation repeated timeout is fail-closed and diagnostics contain only codes and numbers',()=>{
  const records=[];let calls=0;const r=runWith(()=>{calls++;throw Object.assign(new Error('secret-path-value'),{code:'ETIMEDOUT'});},record=>records.push(record));
  assert.deepEqual(r,{inert:false,reason:PACKAGE_GENERATION_EVALUATION_FAILED,failureCode:'TIMEOUT'});assert.equal(calls,2);
  assert.ok(records.every(r=>r.failureCode==='TIMEOUT'&&r.exitCode===null));assert.ok(!JSON.stringify({r,records}).includes('secret-path-value'));
});
test('generation successful Compile effect never retries or reports an infrastructure failure',()=>{
  let calls=0;const r=runWith(()=>{const value=output();if(++calls===2)value.Items.Compile=[{Identity:'Generated.cs'}];return JSON.stringify(value);});
  assert.equal(r.inert,false);assert.equal(r.reason,null);assert.equal(calls,2);
});
test('generation retry that discovers a Compile effect remains vetoed',()=>{
  let calls=0;const r=runWith(()=>{if(++calls===2)throw Object.assign(new Error(),{code:'ETIMEDOUT'});const value=output();if(calls===4)value.Items.Compile=[{Identity:'Generated.cs'}];return JSON.stringify(value);});
  assert.equal(r.inert,false);assert.equal(r.reason,null);assert.equal(calls,4);
});
for(const result of ['{}','malformed',JSON.stringify({...output(),Items:{}})])test(`generation invalid SDK output fails closed without retry: ${result.slice(0,12)}`,()=>{
  let calls=0;const r=runWith(()=>{calls++;return result;});assert.equal(r.inert,false);assert.equal(r.failureCode,'INVALID_OUTPUT');assert.equal(r.reason,PACKAGE_GENERATION_EVALUATION_FAILED);assert.equal(calls,1);
});
test('generation nonzero MSBuild exit is distinct from a generation effect and is not retried',()=>{
  let calls=0;const records=[];const r=runWith(()=>{calls++;throw Object.assign(new Error('sensitive-detail'),{status:1,stderr:'MSB4236 sensitive-detail'});},record=>records.push(record));
  assert.equal(r.failureCode,'PROCESS_FAILED');assert.equal(r.reason,PACKAGE_GENERATION_EVALUATION_FAILED);assert.equal(calls,1);assert.equal(records[0].exitCode,1);assert.ok(!JSON.stringify(records).includes('sensitive-detail'));
});
test('generation missing SDK remains fail-closed without retry',()=>{
  let calls=0;const r=evaluateGenerationEffect(marker,'net9.0',{locateSdk:()=>{calls++;throw new Error('sensitive-detail');}});
  assert.equal(r.failureCode,'SDK_UNAVAILABLE');assert.equal(r.reason,PACKAGE_GENERATION_EVALUATION_FAILED);assert.equal(calls,1);
});
for(const code of ['EBUSY','EAGAIN'])test(`generation ${code} retries only once and cleans both probe directories`,()=>{
  const paths=[];let calls=0;const r=runWith((_,args)=>{paths.push(args[1]);if(++calls===1)throw Object.assign(new Error(),{code});return JSON.stringify(output());});
  assert.equal(r.inert,true);assert.equal(calls,3);assert.notEqual(paths[0],paths[1]);assert.ok(paths.every(p=>!existsSync(dirname(p))));
});
test('generation malformed imported result never retries an already valid baseline',()=>{
  let calls=0;const r=runWith(()=>++calls===1?JSON.stringify(output()):'{}');assert.equal(calls,2);assert.equal(r.inert,false);assert.equal(r.failureCode,'INVALID_OUTPUT');
});
const analyzerItem=stamp=>({Identity:'sdk/Analyzer.dll',ModifiedTime:'2026-01-01 00:00:00.0000000',AccessedTime:stamp});
test('generation ignores only the volatile AccessedTime stamp of identical SDK items',()=>{
  let calls=0;const r=runWith(()=>{const value=output();value.Items.Analyzer=[analyzerItem(`2026-10-08 09:44:51.${++calls}`)];return JSON.stringify(value);});
  assert.equal(r.inert,true);assert.equal(r.reason,null);assert.equal(calls,2);
});
test('generation ModifiedTime and identity differences remain an effect despite AccessedTime normalization',()=>{
  for(const change of [item=>({...item,ModifiedTime:'2026-10-08 00:00:00.0000000'}),item=>({...item,Identity:'sdk/Other.dll'})]){
    let calls=0;const r=runWith(()=>{const value=output();const item=analyzerItem(`t${++calls}`);value.Items.Analyzer=[calls===2?change(item):item];return JSON.stringify(value);});
    assert.equal(r.inert,false);assert.equal(r.reason,null);
  }
});
test('generation property differences are preserved even with empty item sets',()=>{
  let calls=0;const r=runWith(()=>{const value=output();if(++calls===2)value.Properties.DefineConstants='CHANGED';return JSON.stringify(value);});
  assert.equal(r.inert,false);assert.equal(r.reason,null);assert.equal(calls,2);
});
