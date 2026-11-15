// Unmodified extracted ZIP: START_TRACE_PILOT -> automatic scan -> real ready endpoint.
// A tiny committed JS repository avoids building a bank host or changing customer code.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { sourceFingerprint } from '../../pilot/runtime/trace-map-source.mjs';

const pkg=resolve(process.argv[2]), output=resolve(process.argv[3]);
mkdirSync(output,{recursive:true});
const base=mkdtempSync(join(tmpdir(),'trace-launcher-e2e-')), repo=join(base,'repo'), local=join(base,'local');
mkdirSync(repo);
writeFileSync(join(repo,'package.json'),JSON.stringify({name:'trace-local-fixture',private:true,type:'module'}));
writeFileSync(join(repo,'index.html'),'<button id="save">Save</button><script src="app.js"></script>');
writeFileSync(join(repo,'app.js'),"document.getElementById('save').addEventListener('click',()=>{ document.title='saved'; });");
const git=(...a)=>execFileSync('git',['-C',repo,...a],{encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
git('init','-q'); git('add','.'); git('-c','user.name=TRACE Synthetic','-c','user.email=trace@example.invalid','commit','-q','-m','local fixture');
const before=sourceFingerprint(repo);
const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');
const port=socket.address().port;await new Promise(ok=>socket.close(ok));
const env={...process.env,LOCALAPPDATA:local,NODE_OPTIONS:'',NODE_PATH:''};delete env.TRACE_MAP_CURRENT;
const child=spawn(process.env.ComSpec||'cmd.exe',['/d','/s','/c','""'+join(pkg,'START_TRACE_PILOT.cmd')+'" -NonInteractive -RepoPaths "'+repo+'" -Port '+port+'"'],{windowsVerbatimArguments:true,windowsHide:true,env,stdio:['ignore','pipe','pipe']});
let consoleText='';child.stdout.on('data',c=>{consoleText+=c.toString('utf8');});child.stderr.on('data',c=>{consoleText+=c.toString('utf8');});
try {
  let ready=false;
  for(let i=0;i<900;i++) {
    if(child.exitCode!==null) break;
    try {
      const work=join(local,'TRACE/pilot');
      const sessions=readdirSync(work).sort();
      const token=readFileSync(join(work,sessions.at(-1),'session-token.txt'),'utf8').trim();
      ready=(await fetch('http://127.0.0.1:'+port+'/__trace/ready',{headers:{'x-trace-token':token},signal:AbortSignal.timeout(1000)})).status===200;
    } catch { /* Wait for session and authenticated readiness. */ }
    if(ready && consoleText.includes('TRACE PILOT HAZIR')) break;
    await new Promise(ok=>setTimeout(ok,200));
  }
  assert(ready && consoleText.includes('TRACE PILOT HAZIR'),'PACKAGED_PILOT_NOT_READY');
  assert(consoleText.includes('Repo taraniyor'),'PACKAGED_SCAN_NOT_STARTED');
  assert(consoleText.includes('TRACE_MAP_READY'),'PACKAGED_SCAN_NOT_READY');
  assert(!consoleText.includes('Zincir haritasi hazir degil'),'PACKAGED_SCAN_WARNING');
  const pointer=JSON.parse(readFileSync(join(local,'TRACE/trace-map/current.json'),'utf8'));
  assert.equal(pointer.sourceHash,before); assert.equal(sourceFingerprint(repo),before); assert.equal(git('status','--porcelain'),'');
  const result={verdict:'PASS',automaticScan:'PASS',nonInteractive:'PASS',authenticatedReady:'PASS',sourceReadOnly:'PASS',wrongConfirmed:0};
  writeFileSync(join(output,'result.json'),JSON.stringify(result,null,2)+'\n'); console.log(JSON.stringify(result));
} finally {
  if(child.exitCode===null) {try{execFileSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});}catch{child.kill();}}
  writeFileSync(join(output,'launcher.log'),consoleText.replace(/^.*Erisim anahtari:.*$/gmu,'[REDACTED]'));
}
