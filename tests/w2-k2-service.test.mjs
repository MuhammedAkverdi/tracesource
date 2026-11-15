import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildTraceIndex, queryTraceIndex } from '../packages/cli/src/trace-index.js';
import { client, frame, initialize } from './w2-k2-client.mjs';

const errorCode = (response, code) => { assert.equal(response.error?.data.code, code, JSON.stringify(response)); assert.equal(response.error.message, code); };
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'trace-ide-')), repo = join(base, 'repo'), out = join(base, 'index');
  mkdirSync(repo); mkdirSync(out);
  writeFileSync(join(repo, 'Code.cs'), 'class Code {\n void M() {}\n}\n');
  const links = [{kind:'SERVICE',file:'Code.cs',line:2,symbol:'Code.M()',confidence:.92,reasons:[]},
    {kind:'TABLE',file:'Code.cs',line:3,symbol:'Items',context:'Db',confidence:.45,reasons:[]}];
  const index = buildTraceIndex({repo,cases:[{id:'case',links,indexBranches:[[0,1]]}]});
  writeFileSync(join(out,'trace-index.json'),JSON.stringify(index));
  const hook = join(base, 'guard.cjs');
  writeFileSync(hook, `
const fs = require('node:fs');
const deny = category => { process.stderr.write('FORBIDDEN_' + category + '\\n'); process.exit(97); };
const net = require('node:net'), dns = require('node:dns');
net.Socket.prototype.connect = () => deny('NETWORK'); net.Server.prototype.listen = () => deny('NETWORK');
dns.lookup = () => deny('NETWORK'); require('node:dns/promises').lookup = () => deny('NETWORK');
for (const name of ['node:http','node:https']) require(name).request = () => deny('NETWORK');
const open = fs.openSync, openAsync = fs.open, openPromise = fs.promises.open; let sourceReads = 0;
const readOnly = flags => flags === 'r' || flags === fs.constants.O_RDONLY;
fs.openSync = function(path, flags, ...rest) {
 if (!readOnly(flags)) deny('WRITE');
 const text = String(path);
 let delay = text.endsWith('trace-index.json') ? Number(process.env.W2_LOAD_DELAY || 0) : 0;
 if (text.endsWith('Code.cs') && ++sourceReads > 1) delay = Number(process.env.W2_QUERY_DELAY || 0);
 if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,delay);
 return open.call(this,path,flags,...rest);
};
fs.open = function(path,flags,...rest) { if (!readOnly(flags)) deny('WRITE'); return openAsync.call(this,path,flags,...rest); };
fs.promises.open = function(path,flags,...rest) { if (!readOnly(flags)) deny('WRITE'); return openPromise.call(this,path,flags,...rest); };
for (const name of ['writeFileSync','appendFileSync','mkdirSync','rmSync','unlinkSync','renameSync','truncateSync','rmdirSync','symlinkSync','linkSync','chmodSync','utimesSync',
 'writeFile','appendFile','mkdir','rm','unlink','rename','truncate','rmdir','symlink','link','chmod','utimes','createWriteStream']) fs[name] = () => deny('WRITE');
for (const name of ['writeFile','appendFile','mkdir','rm','unlink','rename','truncate','rmdir','symlink','link','chmod','utimes']) fs.promises[name] = () => deny('WRITE');
for (const name of ['write','writeSync','writev','writevSync','ftruncate','ftruncateSync']) fs[name] = () => deny('WRITE');
require('node:module').syncBuiltinESMExports();
`);
  t.after(() => rmSync(base, {recursive:true,force:true}));
  const start = options => {
    const c = client({index:out,repo,hook,...options});
    t.after(async () => { c.kill(); await c.exit; }); return c;
  };
  return {base,repo,out,index,start,hook};
}
async function ready(c) {
  const response = await c.request('initialize', initialize); assert.ok(response.result, JSON.stringify(response)); return response.result;
}

test('real process: protocol identity, exact results, status, restart; no network or writes', async t => {
  const f = fixture(t), before = readFileSync(join(f.out,'trace-index.json'));
  const queries = [['trace/atPosition',{file:'Code.cs',line:2}], ['trace/symbol',{symbol:'Code.M()'}], ['trace/table',{table:'Items',context:'Db'}]];
  for (let restart=0;restart<2;restart++) {
    const c=f.start(), init=await ready(c);
    assert.equal(init.protocolVersion,'trace.ide/1'); assert.match(init.engineSha,/^[a-f0-9]{40}$/);
    assert.equal(init.indexInfo.caseCount,1); assert.equal(init.indexInfo.nodeCount,2);
    assert.equal(init.indexInfo.schema,'trace.index/1'); assert.equal(init.indexInfo.createdAt,f.index.createdAt);
    assert.equal(init.capabilities.requestTimeoutMs,10000);
    for (const [method,query] of queries) assert.deepEqual((await c.request(method,query)).result,queryTraceIndex(f.index,query));
    const status=(await c.request('index/status')).result;
    assert.deepEqual(status.counts,{FRESH:1,INDEX_STALE:0,FILE_MISSING:0}); assert.ok(status.ageMs>=0);
    assert.equal(await c.stop(),0); assert.equal(c.stderr(),'');
    assert.equal(c.messages.some(m=>m.method==='$/progress'),false);
  }
  assert.deepEqual(readFileSync(join(f.out,'trace-index.json')),before);
});
test('legacy index without createdAt remains supported without inventing creation time',async t=>{
  const f=fixture(t);delete f.index.createdAt;writeFileSync(join(f.out,'trace-index.json'),JSON.stringify(f.index));
  const c=f.start(),init=await ready(c);assert.equal(init.indexInfo.createdAt,null);assert.ok(init.indexInfo.artifactModifiedAt);
  assert.deepEqual((await c.request('trace/symbol',{symbol:'Code.M()'})).result,queryTraceIndex(f.index,{symbol:'Code.M()'}));
  assert.equal(await c.stop(),0);
});

for(const version of ['trace.ide/0','trace.ide/2']) test('unsupported version: '+version, async t=>{
  const c=fixture(t).start();errorCode(await c.request('initialize',{...initialize,protocolVersion:version}),'TRACE_IDE_PROTOCOL_UNSUPPORTED');
  await ready(c);assert.equal(await c.stop(),0);
});
for(const file of ['..\\..\\Windows\\win.ini','../../escape.cs','C:\\Windows\\win.ini','C:/other/root/file.cs','\\\\server\\share\\file.cs','//server/share/file.cs']) test('outside repo is rejected: '+file,async t=>{
  const c=fixture(t).start();await ready(c);
  errorCode(await c.request('trace/atPosition',{file,line:1}),'TRACE_IDE_PATH_OUTSIDE_REPO');
  assert.equal(await c.stop(),0);
});
for(const file of ['escape/secret.cs','escape/missing/deep.cs']) test('junction ancestor escape is rejected: '+file,async t=>{
  const f=fixture(t), outside=join(f.base,'outside');mkdirSync(outside);writeFileSync(join(outside,'secret.cs'),'SECRET_SOURCE_SENTINEL');
  symlinkSync(outside,join(f.repo,'escape'),process.platform==='win32'?'junction':'dir');
  const c=f.start();await ready(c);errorCode(await c.request('trace/atPosition',{file,line:1}),'TRACE_IDE_PATH_OUTSIDE_REPO');
  assert.ok(!JSON.stringify(c.messages).includes('SECRET_SOURCE_SENTINEL'));assert.equal(await c.stop(),0);
});
for(const mode of ['modify','delete']) test('didChangeFiles emits change and stale query has no lines: '+mode,async t=>{
  const f=fixture(t),c=f.start();await ready(c);
  if(mode==='modify')writeFileSync(join(f.repo,'Code.cs'),'SOURCE_TEXT_MUST_NOT_LEAK');else unlinkSync(join(f.repo,'Code.cs'));
  c.notify('workspace/didChangeFiles',{files:['Code.cs']});
  const changed=await c.wait(m=>m.method==='index/staleChanged');
  const state=mode==='modify'?'INDEX_STALE':'FILE_MISSING';
  assert.deepEqual(changed.params.changes,[{file:'Code.cs',previous:'FRESH',status:state}]);
  const query={file:'Code.cs',line:2},response=await c.request('trace/atPosition',query);
  assert.deepEqual(response.result,queryTraceIndex(f.index,query));
  assert.ok(response.result.matches.flatMap(m=>m.paths.flatMap(p=>p.links)).every(l=>!('line'in l)&&!('endLine'in l)));
  assert.equal((await c.request('index/status')).result.counts[state],1);
  assert.ok(!JSON.stringify(c.messages).includes('SOURCE_TEXT_MUST_NOT_LEAK'));assert.equal(await c.stop(),0);
});
test('restore and unindexed safe changes; invalid notification never responds',async t=>{
  const f=fixture(t),c=f.start(),source=readFileSync(join(f.repo,'Code.cs'));await ready(c);
  c.notify('workspace/didChangeFiles',{files:['not-indexed.cs']});
  assert.deepEqual((await c.wait(m=>m.method==='index/staleChanged')).params.changes,[]);
  c.notify('workspace/didChangeFiles',{files:['../../escape.cs']});
  assert.equal((await c.request('index/status')).result.counts.FRESH,1);
  writeFileSync(join(f.repo,'Code.cs'),'changed');
  assert.equal((await c.request('trace/symbol',{symbol:'Code.M()'})).result.matches[0].status,'INDEX_STALE');
  writeFileSync(join(f.repo,'Code.cs'),source);
  assert.equal((await c.request('trace/symbol',{symbol:'Code.M()'})).result.matches[0].status,'FRESH');
  assert.equal(c.messages.some(m=>m.id===null),false);assert.equal(await c.stop(),0);
});
for(const timeout of [600,800]) test('timeout while worker is blocked: '+timeout,async t=>{
  const c=fixture(t).start({timeout,env:{W2_QUERY_DELAY:'1500'}});await ready(c);
  errorCode(await c.request('trace/symbol',{symbol:'Code.M()'}),'TRACE_IDE_REQUEST_TIMEOUT');
  assert.equal((await c.request('trace/symbol',{symbol:'not-indexed'})).result.status,'NOT_INDEXED');assert.equal(await c.stop(),0);
});
for(const mode of ['active','queued']) test('LSP cancellation: '+mode,async t=>{
  const c=fixture(t).start({env:{W2_QUERY_DELAY:'400'}});await ready(c);
  const first=c.send('trace/symbol',{symbol:'Code.M()'}),target=mode==='active'?first:c.send('trace/table',{table:'Items'});
  c.notify('$/cancelRequest',{id:target.id});errorCode(await target.response,'TRACE_IDE_REQUEST_CANCELLED');
  if(mode==='queued')assert.ok((await first.response).result);
  c.notify('$/cancelRequest',{id:9999});
  assert.equal((await c.request('index/status')).result.counts.FRESH,1);assert.equal(await c.stop(),0);
  assert.equal(c.messages.filter(m=>m.id===target.id).length,1);
});
for(const count of [33,40]) test('pending queue is bounded at 32: '+count,async t=>{
  const c=fixture(t).start({env:{W2_QUERY_DELAY:'200'},timeout:10000});await ready(c);
  const requests=Array.from({length:count},(_,i)=>({jsonrpc:'2.0',id:100+i,method:'trace/symbol',params:{symbol:'Code.M()'}}));
  c.raw(Buffer.concat(requests.map(frame)));
  const rejected=await c.wait(m=>m.error?.data.code==='TRACE_IDE_QUEUE_FULL');assert.ok(rejected.id>=132);
  c.notify('$/cancelRequest',{id:100});
  const shutdown=c.send('shutdown');assert.equal((await shutdown.response).result,null);
  c.notify('exit');assert.equal(await c.exit,0);
  assert.equal(c.messages.filter(m=>m.error?.data.code==='TRACE_IDE_QUEUE_FULL').length,count-32);
});
for(const extra of [1,65536]) test('oversized body rejected once, following frame accepted: '+extra,async t=>{
  const c=fixture(t).start();await ready(c);
  c.raw(Buffer.concat([frame(Buffer.alloc(1048576+extra,32)),frame({jsonrpc:'2.0',id:900,method:'index/status'})]));
  errorCode(await c.wait(m=>m.id===null),'TRACE_IDE_REQUEST_TOO_LARGE');
  assert.equal((await c.wait(m=>m.id===900)).result.counts.FRESH,1);assert.equal(await c.stop(),0);
});
for(const damaged of [Buffer.from('Bad: header\r\n\r\ngarbage'),Buffer.from('Content-Length: nope\r\n\r\n'),frame(Buffer.from('{broken')),Buffer.from('X'.repeat(9000))]) test('malformed frame recovery: '+damaged.length,async t=>{
  const c=fixture(t).start();await ready(c);
  c.raw(Buffer.concat([damaged,frame({jsonrpc:'2.0',id:901,method:'index/status'})]));
  assert.ok((await c.wait(m=>m.id===null)).error);assert.equal((await c.wait(m=>m.id===901)).result.counts.FRESH,1);
  assert.equal(await c.stop(),0);
});
for(const bytes of [[255],[195,40]])test('invalid UTF-8 rejected without losing next frame: '+bytes,async t=>{
  const c=fixture(t).start();await ready(c);
  c.raw(Buffer.concat([frame(Buffer.from(bytes)),frame({jsonrpc:'2.0',id:902,method:'index/status'})]));
  errorCode(await c.wait(m=>m.id===null),'TRACE_IDE_JSON_INVALID');assert.equal((await c.wait(m=>m.id===902)).result.counts.FRESH,1);
  assert.equal(await c.stop(),0);
});
for(const damaged of [frame(Buffer.from('{')),Buffer.from('Content-Length: x\r\n\r\n')]) test('three consecutive malformed frames close cleanly: '+damaged.length,async t=>{
  const c=fixture(t).start();c.raw(Buffer.concat([damaged,damaged,damaged]));
  assert.equal(await c.exit,1);assert.equal(c.messages.filter(m=>m.error).length,3);assert.equal(c.stderr(),'');
});
test('fragmented UTF-8 frames, string IDs and exact 1 MiB boundary',async t=>{
  const c=fixture(t).start();await ready(c);
  const request={jsonrpc:'2.0',id:'Türkçe',method:'trace/symbol',params:{symbol:'İşlem'}};
  const data=frame(request);for(let at=0;at<data.length;at+=3)c.raw(data.subarray(at,at+3));
  assert.equal((await c.wait(m=>m.id==='Türkçe')).result.status,'NOT_INDEXED');
  const short=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:903,method:'index/status'}));
  c.raw(frame(Buffer.concat([short,Buffer.alloc(1048576-short.length,32)])));
  assert.equal((await c.wait(m=>m.id===903)).result.counts.FRESH,1);assert.equal(await c.stop(),0);
});
test('JSON-RPC validation, duplicate IDs, lifecycle and no unexpected responses',async t=>{
  const c=fixture(t).start({env:{W2_QUERY_DELAY:'200'}});
  errorCode(await c.request('index/status'),'TRACE_IDE_NOT_INITIALIZED');
  await ready(c);errorCode(await c.request('initialize',initialize),'TRACE_IDE_ALREADY_INITIALIZED');
  for(const params of [[],null])errorCode(await c.request('trace/symbol',params),'TRACE_IDE_PARAMS_INVALID');
  for(const params of [{line:0,file:'Code.cs'},{line:-1,file:'Code.cs'}])errorCode(await c.request('trace/atPosition',params),'TRACE_INDEX_ARGUMENTS_INVALID');
  errorCode(await c.request('no/method'),'TRACE_IDE_METHOD_NOT_FOUND');
  const job=c.send('trace/symbol',{symbol:'Code.M()'},700);
  c.raw(frame({jsonrpc:'2.0',id:700,method:'index/status'}));
  await c.wait(m=>m.id===700&&m.error?.data.code==='TRACE_IDE_DUPLICATE_ID');
  assert.ok((await c.wait(m=>m.id===700&&m.result)).result);await job.response;
  c.notify('trace/symbol',{symbol:'Code.M()'});
  assert.equal((await c.request('shutdown')).result,null);
  errorCode(await c.request('index/status'),'TRACE_IDE_SHUTDOWN');c.notify('exit');assert.equal(await c.exit,0);
});
for(const method of ['exit','eof']) test('exit without shutdown is unsuccessful: '+method,async t=>{
  const c=fixture(t).start();await ready(c);if(method==='exit')c.notify('exit');else c.child.stdin.end();assert.equal(await c.exit,1);
});
for(const delay of [1100,1300]) test('progress only for long index loading: '+delay,async t=>{
  const c=fixture(t).start({env:{W2_LOAD_DELAY:String(delay)}});await ready(c);
  assert.deepEqual(c.messages.filter(m=>m.method==='$/progress').map(m=>m.params.value.kind),['begin','end']);assert.equal(await c.stop(),0);
});
for(const mode of ['corrupt','foreign-root'])test('index loading fails closed: '+mode,async t=>{
  const f=fixture(t);
  if(mode==='corrupt')writeFileSync(join(f.out,'trace-index.json'),'{}');else{f.index.repoRoot=f.base;writeFileSync(join(f.out,'trace-index.json'),JSON.stringify(f.index));}
  const c=f.start();errorCode(await c.request('initialize',initialize),mode==='corrupt'?'TRACE_INDEX_INVALID':'TRACE_IDE_REPO_MISMATCH');
  c.notify('exit');assert.equal(await c.exit,1);
});
for(const mode of ['cancel','timeout'])test('initialize can recover after interrupted index load: '+mode,async t=>{
  const c=fixture(t).start({timeout:mode==='timeout'?600:10000,env:{W2_LOAD_DELAY:mode==='timeout'?'1200':'250'}});
  const pending=c.send('initialize',initialize);
  if(mode==='cancel')c.notify('$/cancelRequest',{id:pending.id});
  errorCode(await pending.response,mode==='cancel'?'TRACE_IDE_REQUEST_CANCELLED':'TRACE_IDE_REQUEST_TIMEOUT');
  errorCode(await c.request('index/status'),'TRACE_IDE_NOT_INITIALIZED');
  if(mode==='cancel'){await ready(c);assert.equal(await c.stop(),0);}else{c.notify('exit');assert.equal(await c.exit,1);}
});
for(const value of ['0','nope'])test('invalid timeout CLI rejected: '+value,t=>{
  const f=fixture(t),r=spawnSync(process.execPath,['scripts/trace-map.mjs','serve','--index',f.out,'--repo',f.repo,'--request-timeout-ms',value],{encoding:'utf8',windowsHide:true});
  assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/TRACE_IDE_PARAMS_INVALID/);
});
for(const [category,probe] of [
  ['NETWORK',"require('node:net').Socket.prototype.connect.call({},1)"],
  ['NETWORK',"require('node:net').Server.prototype.listen.call({},1)"],
  ['NETWORK',"require('node:dns').lookup('test.invalid',()=>{})"],
  ['NETWORK',"require('node:http').request('http://test.invalid')"],
  ['NETWORK',"require('node:https').request('https://test.invalid')"],
  ['WRITE',"require('node:fs').writeFileSync('forbidden','x')"],
  ['WRITE',"require('node:fs').openSync('forbidden','w')"]
])test('test guard blocks forbidden call before side effect: '+probe,t=>{
  const f=fixture(t),r=spawnSync(process.execPath,['--require',f.hook,'-e',probe],{encoding:'utf8',windowsHide:true,cwd:f.base});
  assert.equal(r.status,97);assert.equal(r.stdout,'');assert.equal(r.stderr.trim(),'FORBIDDEN_'+category);
});
