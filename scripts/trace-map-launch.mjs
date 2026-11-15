#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export function heapMb(value) {
  return /^[1-9][0-9]*$/.test(value || '') && Number.isSafeInteger(Number(value)) && Number(value)<=65536 ? Number(value) : 4096;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  let args=process.argv.slice(2);
  const timed=args[0]==='--timed-run',start=performance.now();
  if(timed)args=['run','--repo',args[1],'--out',args[2]];
  const script=['run','discover'].includes(args[0])?'trace-map.mjs':'conf-map.mjs';
  const env={...process.env,NODE_OPTIONS:'',NODE_PATH:''};
  const child=spawnSync(process.execPath,['--max-old-space-size='+heapMb(env.TRACE_MAP_HEAP_MB),fileURLToPath(new URL(script,import.meta.url)),...args],
    {env,stdio:'inherit',windowsHide:true});
  if(timed)process.stderr.write('Toplam süre: '+((performance.now()-start)/1000).toFixed(1)+' sn\n');
  process.exitCode=child.status??1;
}
