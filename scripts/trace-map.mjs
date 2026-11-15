#!/usr/bin/env node
import { existsSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { loadTraceIndex, queryTraceIndex } from '../packages/cli/src/trace-index.js';
import { serveTraceIde } from '../packages/cli/src/trace-ide.js';
import { formatConfMapError, resolveConfMapErrorCode } from '../packages/cli/src/conf-map-messages.js';

const args=process.argv.slice(2);
if(args.includes('--help')) {
  console.log('TRACE statik zincir haritası (çevrimdışı)\ntrace-map discover --repo <kök> --out <cases.json>\ntrace-map run --repo <kök> --out <yeni-boş-klasör>\ntrace-map index query --index <klasör> (--symbol <metin> | --file <yol> --line <n> | --table <ad> [--context <DbContext>])\ntrace-map serve --index <klasör> --repo <kök> [--request-timeout-ms <n>] [--timings true]\nÇıktı kaynak kökünün dışında olmalıdır. Müşteri uygulaması derlenmez/çalıştırılmaz.');
} else {
  const options={};
  try {
    const command=args.shift();
    if(!['discover','run','index','serve'].includes(command))throw new Error('TRACE_MAP_ARGUMENTS_INVALID');
    if(command==='index' && args.shift()!=='query')throw new Error('TRACE_INDEX_ARGUMENTS_INVALID');
    const allowed=command==='serve'?['--index','--repo','--request-timeout-ms','--timings']:command==='index'?['--index','--symbol','--file','--line','--table','--context']:['--repo','--out','--reference-packs'];
    for(let i=0;i<args.length;i+=2){
      if(!allowed.includes(args[i])||!args[i+1]||args[i+1].startsWith('--')||options[args[i].slice(2)])throw new Error('TRACE_MAP_ARGUMENTS_INVALID');
      options[args[i].slice(2)]=args[i+1];
    }
    if(command==='serve') {
      if(!options.index||!options.repo||options['request-timeout-ms']!==undefined&&!/^[1-9]\d*$/.test(options['request-timeout-ms'])||options.timings!==undefined&&!['true','false'].includes(options.timings))throw new Error('TRACE_IDE_PARAMS_INVALID');
      const result=await serveTraceIde({index:options.index,repo:options.repo,requestTimeoutMs:options['request-timeout-ms']===undefined?10000:Number(options['request-timeout-ms']),timings:options.timings==='true'});
      process.exitCode=result.exitCode;
    } else if(command==='index') {
      if(!options.index || options.line!==undefined && !/^[1-9]\d*$/.test(options.line))throw new Error('TRACE_INDEX_ARGUMENTS_INVALID');
      const {index,...query}=options;
      if(query.line!==undefined)query.line=Number(query.line);
      console.log(JSON.stringify(queryTraceIndex(loadTraceIndex(index),query)));
    } else {
    if(!options.repo||!options.out)throw new Error('TRACE_MAP_ARGUMENTS_INVALID');
    const result=command==='run'?runTraceMap(options):discoverTraceMap(options);
    if(command==='run'){
      const outDir=resolve(options.out);
      const reviewCount=result.total-result.highConfidence;
      const elapsedSec=(result.elapsedMs/1000).toFixed(1);
      console.log('Rapor hazir: '+join(outDir,'rapor.html'));
      console.log('Ozet: aday '+result.total+' | >=0.90: '+result.highConfidence+' | incele: '+reviewCount+' | sure: '+elapsedSec+' sn');
    } else {
      console.log(JSON.stringify({total:result.cases.length,warnings:result.warnings.length}));
    }
    }
  }catch(error){
    // Error messages never echo arguments, customer paths or tool exception bodies.
    const codes=new Set(['TRACE_INDEX_ARGUMENTS_INVALID','TRACE_INDEX_INVALID','TRACE_INDEX_INPUT_INVALID','TRACE_INDEX_SOURCE_INVALID','TRACE_MAP_ARGUMENTS_INVALID','TRACE_MAP_OUTPUT_OVERLAP','TRACE_MAP_OUTPUT_ESCAPE','TRACE_MAP_OUTPUT_EXISTS','TRACE_MAP_SOURCE_ESCAPE','TRACE_MAP_SOURCE_INVALID','TRACE_MAP_ENGINE_SHA_INVALID']);
    const ideCode=['TRACE_IDE_PARAMS_INVALID','TRACE_IDE_INTERNAL_ERROR'].includes(error.message);
    const code=ideCode?error.message:codes.has(error.message)?error.message:resolveConfMapErrorCode(error);
    const msg=ideCode?error.message:codes.has(error.message)?error.message:formatConfMapError(error);
    if(options.out && existsSync(join(options.out,'cases.json'))){
      try {
        const repoRoot=options.repo?resolve(options.repo):'';
        const sanitize=s=>repoRoot?String(s||'').split(repoRoot).join('[REPO]'):String(s||'');
        const entry=[`[${new Date().toISOString()}] ${code}`,`Hata: ${msg}`,`Mesaj: ${sanitize(error.message)}`,error.stack?`Stack:\n${sanitize(error.stack)}`:''].filter(Boolean).join('\n')+'\n';
        appendFileSync(join(options.out,'trace-error.log'),entry,'utf8');
      } catch {}
    }
    console.error(msg);process.exitCode=1;
  }
}
