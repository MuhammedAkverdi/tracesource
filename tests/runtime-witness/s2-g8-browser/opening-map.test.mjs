import test from 'node:test';
import assert from 'node:assert/strict';
import {locatedDocument,mapLocatedOpening} from '../../../pilot/runtime-witness/BrowserParserSpike/LocatedParser.mjs';
import {mvcOpeningInput} from '../../../pilot/runtime-witness/BrowserParserSpike/MvcOpeningInput.mjs';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const bytes=Buffer.from('<!doctype html><html><head><script src="/jquery.js"></script></head><body><button id="tab-overview">Genel Bakış</button></body></html>');
const located=()=>locatedDocument(bytes,{targetPath:true});
const owner=(fields={})=>({start:0,length:bytes.length,occurrence:1,page:1,site:1,disposition:'LITERAL',regions:[{start:80,length:60}],...fields});
const path=[1,1,0];
test('MVC parser resource pins the interpreter and every offline vendor input',()=>{
  const m=JSON.parse(readFileSync('pilot/browser/src/TraceBrowser/Trace/MvcParserPackageManifest.json','utf8'));
  const digest=b=>createHash('sha256').update(b).digest('hex');
  assert.equal(digest(readFileSync(process.execPath)),m.node);
  assert.ok(Object.keys(m.files).length>30);
  for(const [file,hash] of Object.entries(m.files))assert.equal(digest(readFileSync(resolve('pilot/runtime-witness/BrowserParserSpike',file))),hash,file);
  assert.notEqual(digest(Buffer.from('foreign parser executable')),m.node);
});

test('MVC parser input reports UTF8 opening and parser identity without emitter claims',()=>{
  const r=mvcOpeningInput(bytes,path);
  assert.equal(bytes.subarray(r.start,r.start+r.length).toString(),'<button id="tab-overview">');
  assert.equal(r.selector,'#tab-overview');assert.match(r.structureHash,/^[a-f0-9]{64}$/);
  assert.equal(r.occurrence,undefined);assert.equal(r.confirmedClaims,undefined);
});
test('MVC target path digest changes on relevant structural edits but not later siblings',()=>{
  const baseline=mvcOpeningInput(bytes,path);
  const later=Buffer.from(bytes.toString().replace('</body>','<div id="later"></div></body>'));
  assert.equal(mvcOpeningInput(later,path).structureHash,baseline.structureHash);
  const changed=Buffer.from(bytes.toString().replace('tab-overview','tab-changed'));
  assert.notEqual(mvcOpeningInput(changed,path).structureHash,baseline.structureHash);
});
test('MVC duplicate parser identity and invalid UTF8 cannot reach typed host mapping',()=>{
  assert.throws(()=>mvcOpeningInput(Buffer.from(bytes.toString().replace('</body>','<button id="tab-overview"></button></body>')),path),/G8_LOCATED_IDENTITY_AMBIGUOUS/);
  assert.throws(()=>mvcOpeningInput(Buffer.from([0xff]),path),/G8_LOCATED_INVALID_UTF8/);
});
test('scripted opening/identity strict UTF8 mapping remains an observation',()=>{
  const r=mapLocatedOpening(located(),path,[owner()],bytes.length);
  assert.equal(bytes.subarray(r.byteRange.start,r.byteRange.start+r.byteRange.length).toString(),'<button id="tab-overview">');
  assert.equal(bytes.subarray(r.identityByteRange.start,r.identityByteRange.start+r.identityByteRange.length).toString(),'id="tab-overview"');
  assert.equal(r.state,'OBSERVED');assert.equal(r.confirmedClaims,0);assert.equal(r.sourcePrecision,'EMITTER_REGION');
});
test('helper opening points at the helper emitter region without claiming exact attribute origin',()=>{
  const r=mapLocatedOpening(located(),path,[owner({disposition:'TRANSFORM'})],bytes.length);
  assert.equal(r.disposition,'TRANSFORM');assert.equal(r.sourcePrecision,'EMITTER_REGION');assert.equal(r.confirmedClaims,0);
});
test('missing emitter and two candidate source regions fail closed',()=>{
  assert.throws(()=>mapLocatedOpening(located(),path,[],bytes.length),/G8_LOCATED_EMITTER_INCOMPLETE/);
  assert.throws(()=>mapLocatedOpening(located(),path,[owner({regions:[{start:80,length:60},{start:150,length:60}]})],bytes.length),/G8_LOCATED_OPENING_AMBIGUOUS/);
});
test('opening split between two actual occurrences is ambiguous',()=>{
  const cut=bytes.indexOf('tab-overview');
  assert.throws(()=>mapLocatedOpening(located(),path,[owner({length:cut}),owner({start:cut,length:bytes.length-cut,occurrence:2})],bytes.length),/G8_LOCATED_OPENING_AMBIGUOUS/);
});
test('legacy script-free mapping profile stays closed',()=>assert.equal(locatedDocument(bytes).profileSupported,false));
test('duplicate identity attribute cannot become a single source identity after parser repair',()=>{
  const duplicate=Buffer.from('<!doctype html><html><head></head><body><button id="first" id="second">x</button></body></html>');
  assert.throws(()=>mapLocatedOpening(locatedDocument(duplicate,{targetPath:true}),path,[owner({length:duplicate.length})],duplicate.length),/G8_LOCATED_OPENING_AMBIGUOUS/);
});
