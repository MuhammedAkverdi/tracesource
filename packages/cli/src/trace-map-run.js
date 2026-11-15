import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { sourceRoot, externalOutput } from './trace-map-paths.js';
import { discoverTraceMap } from './trace-map-discover.js';
import { traceConfMap } from './conf-map.js';
import { createTraceMapReports } from './trace-map-report.js';
import { buildTraceIndex } from './trace-index.js';
import { requiredBoundedText } from './trace-map-io.js';
import { resolveConfMapErrorCode, formatConfMapError } from './conf-map-messages.js';

// Console sink: a TTY updates one line in place; redirected output gets a line per stage change plus
// at most one counter line per 5% progress or 10 s. Programmatic `progress` callbacks stay unthrottled.
const PROGRESS_COUNTER_LINE = /^(.*) \| aday (\d+)\/(\d+) \| geçen [\d.]+ sn$/u;
const progressSink = { stage: null, inline: false, bucket: -1, at: 0 };
const progressBucket = match => (Number(match[3]) > 0 ? Math.floor(Number(match[2]) * 20 / Number(match[3])) : 0);
const defaultProgress = code => {
  const out = process.stdout, tty = Boolean(out.isTTY), match = PROGRESS_COUNTER_LINE.exec(code);
  const stage = match ? match[1].replace(/: dosya \d+$/u, '') : null;
  const now = Date.now();
  if (match && stage === progressSink.stage) {
    if (tty) {
      progressSink.inline = true;
      out.write('\r' + code + '\x1b[K');
      return;
    }
    const bucket = progressBucket(match);
    if (bucket === progressSink.bucket && now - progressSink.at < 10000) return;
    progressSink.bucket = bucket;
  } else progressSink.bucket = match ? progressBucket(match) : -1;
  progressSink.stage = stage;
  progressSink.at = now;
  out.write((tty ? (progressSink.inline ? '\n' : '\r\x1b[K') : '') + code + '\n');
  progressSink.inline = false;
};
const heartbeatWorkerScript = `
  const { workerData } = require('node:worker_threads');
  const fs = require('node:fs');
  const { sab, heartbeatMs, writeStdout, startOrigin, tty } = workerData;
  const i32 = new Int32Array(sab, 0, 16);
  Atomics.store(i32, 1, 1);
  Atomics.notify(i32, 1);
  while (Atomics.load(i32, 0) === 0) {
    const seq = Atomics.load(i32, 6);
    const res = Atomics.wait(i32, 6, seq, heartbeatMs);
    if (Atomics.load(i32, 0) !== 0) break;
    if (res === 'timed-out' && Atomics.load(i32, 6) === seq) {
      const stageLen = Atomics.load(i32, 4);
      if (stageLen > 0) {
        const stage = Buffer.from(sab, 64, stageLen).toString('utf8');
        const curI = Atomics.load(i32, 2);
        const curN = Atomics.load(i32, 3);
        const elapsed = (((performance.timeOrigin + performance.now()) - startOrigin) / 1000).toFixed(1);
        let line;
        if (curN <= 0) {
          const filesCount = Atomics.load(i32, 7);
          line = 'Keşif (çalışıyor) | dosya ' + filesCount + ' | geçen ' + elapsed + ' sn';
        } else {
          line = stage + ' (çalışıyor) | aday ' + curI + '/' + curN + ' | geçen ' + elapsed + ' sn';
        }
        if (writeStdout) {
          fs.writeSync(1, tty ? '\\r' + line + '\\x1b[K' : line + '\\n');
        } else {
          const encoded = Buffer.from(line + '\\n', 'utf8');
          const used = Atomics.load(i32, 5);
          if (320 + used + encoded.length <= sab.byteLength) {
            encoded.copy(Buffer.from(sab), 320 + used);
            Atomics.store(i32, 5, used + encoded.length);
          }
        }
      }
    }
  }
`;

export function engineCommit() {
  const root=fileURLToPath(new URL('../../../',import.meta.url));
  try {
    const sha=JSON.parse(requiredBoundedText(join(root,'engine-version.json'))).commit;
    if(/^[a-f0-9]{40}$/.test(sha))return sha;
  } catch { /* Developer checkout uses its own git HEAD, never customer git. */ }
  return execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
}
export function runTraceMap({repo,out,referencePacks,'reference-packs':referencePacksCli,progress=defaultProgress,heartbeatMs,discover=discoverTraceMap,engine=traceConfMap}) {
  const start=performance.now(),root=sourceRoot(repo),output=externalOutput(root,out,true),engineSha=engineCommit();
  const packsRoot=referencePacks!==undefined?referencePacks:referencePacksCli;
  const effectiveHeartbeatMs=Number.isFinite(heartbeatMs)&&heartbeatMs>0
    ? Math.floor(heartbeatMs)
    : (Number(process.env.TRACE_MAP_HEARTBEAT_MS)>0?Math.floor(Number(process.env.TRACE_MAP_HEARTBEAT_MS)):10000);
  const isNoopProgress=progress!==defaultProgress&&heartbeatMs===undefined&&!process.env.TRACE_MAP_HEARTBEAT_MS&&
    progress.toString().replace(/\s+/g,'')==='()=>{}';
  let sab=null,i32=null,hbWorker=null,writer=null;
  if(!isNoopProgress){
    sab=new SharedArrayBuffer(16384);
    i32=new Int32Array(sab,0,16);
    hbWorker=new Worker(heartbeatWorkerScript,{
      eval:true,
      workerData:{sab,heartbeatMs:effectiveHeartbeatMs,writeStdout:progress===defaultProgress,tty:Boolean(process.stdout.isTTY),startOrigin:performance.timeOrigin+start}
    });
    hbWorker.unref();
    Atomics.wait(i32,1,0,2000);
  }
  const flushHeartbeats=()=>{
    if(!i32||progress===defaultProgress)return;
    const used=Atomics.exchange(i32,5,0);
    if(used>0){
      const text=Buffer.from(sab,320,used).toString('utf8');
      for(const line of text.split('\n'))if(line)progress(line);
    }
  };
  const emit=(stage,i=0,n=0)=>{
    if(i32){
      const stageBytes=Buffer.from(stage,'utf8').subarray(0,240);
      stageBytes.copy(Buffer.from(sab),64);
      Atomics.store(i32,2,i);
      Atomics.store(i32,3,n);
      Atomics.store(i32,4,stageBytes.length);
      Atomics.add(i32,6,1);
      Atomics.notify(i32,6);
    }
    flushHeartbeats();
    progress(stage+' | aday '+i+'/'+n+' | geçen '+((performance.now()-start)/1000).toFixed(1)+' sn');
  };
  try {
    emit('Keşif',0,0);
    const discovery=discover({repo:root,onFile:n=>{if(i32)Atomics.store(i32,7,n);},progress:code=>{
      if(code.startsWith('TRACE_MAP_DISCOVER_FILES')){
        const n=Number(code.split(' ').at(-1))||0;
        if(i32)Atomics.store(i32,7,n);
        emit('Keşif: dosya '+n,0,0);
      }
      else emit('Keşif tamamlandı',0,Number(code.split(' ').at(-1))||0);
    }});
    mkdirSync(output,{recursive:true});
    writeFileSync(join(output,'cases.json'),JSON.stringify(discovery,null,2)+'\n',{flag:'wx'});
    const total=discovery.cases.length;
    const known=discovery.cases;
    const engineDir=join(output,'motor');
    writer=createTraceMapReports({out:output,discovery,engineSha,elapsedMs:()=>performance.now()-start});
    const pending=new Map();
    const indexCases=[];
    let sourceHashes=null;
    let next=0,summary=null;
    const drain=()=>{
      while(next<discovery.cases.length){
        const candidate=discovery.cases[next];
        if(!pending.has(candidate.id))break;
        const raw=pending.get(candidate.id);
        indexCases.push(raw);
        writer.append(candidate,raw);pending.delete(candidate.id);next++;
      }
    };
    drain();
    if(known.length){
      const input=join(output,'engine-cases.json');
      writeFileSync(input,JSON.stringify(known.map(({id,page,selector,interaction,source})=>({id,page,selector,interaction,...(!page?{source}:{})})))+'\n',{flag:'wx'});
      emit('Motor',next,total);
      summary=engine({repo:root,cases:input,out:engineDir,captureIndex:true,onIndexSnapshot:rows=>{sourceHashes=rows;},...(packsRoot!==undefined?{referencePacks:packsRoot}:{}),progress:(stage,i=0)=>emit(stage,i,total),
        onResult:result=>{pending.set(result.id,result);drain();}});
    }
    emit('Rapor',total,total);
    const result=writer.finish(summary);
    const index=buildTraceIndex({repo:root,cases:indexCases,sourceHashes});
    writeFileSync(join(output,'trace-index.json'),JSON.stringify(index)+'\n',{flag:'wx'});
    return result;
  } catch (error) {
    try {
      const code = resolveConfMapErrorCode(error);
      const msg = formatConfMapError(error);
      const sanitize = s => root ? String(s || '').split(root).join('[REPO]') : String(s || '');
      const entry = [
        `[${new Date().toISOString()}] ${code}`,
        `Hata: ${msg}`,
        `Mesaj: ${sanitize(error.message)}`,
        error.stack ? `Stack:\n${sanitize(error.stack)}` : ''
      ].filter(Boolean).join('\n') + '\n';
      writeFileSync(join(output, 'trace-error.log'), entry, { flag: 'a', encoding: 'utf8' });
    } catch {}
    throw error;
  } finally {
    if(i32){
      Atomics.store(i32,0,1);
      Atomics.add(i32,6,1);
      Atomics.notify(i32,6);
      flushHeartbeats();
    }
    if(writer)writer.close();
  }
}
