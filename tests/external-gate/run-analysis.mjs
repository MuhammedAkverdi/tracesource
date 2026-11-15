import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, createWriteStream } from 'node:fs';
import { resolve } from 'node:path';
import { traceImplementationSha256 } from '../../pilot/runtime/analysis-cache.mjs';
const work=resolve(process.argv[2] ?? 'dist/nopcommerce-e1/analysis-native');
const authority='C:/Users/ALİ/Desktop/trace-external/nopCommerce-4.90.8-source';
mkdirSync(work,{recursive:true});
writeFileSync(work+'/trace-pilot.workspace.json',JSON.stringify({version:1,contracts:[],repositories:[{repoId:'nopcommerce-4908',role:'api',root:authority,expectedCommit:'918444773367deb734b93d3ad80e17325d6c147a',languages:['csharp','javascript']}]}));
const start=performance.now();
const provenance = { traceHead: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',env:{...process.env,GIT_OPTIONAL_LOCKS:'0'},windowsHide:true}).trim(),
 implementation: traceImplementationSha256(), sourceSha: '918444773367deb734b93d3ad80e17325d6c147a' };
writeFileSync(work+'/analysis-provenance.json',JSON.stringify(provenance,null,2)+'\n');
const log = createWriteStream(work+'/analysis.log');
const child = spawn(process.execPath,['pilot/runtime/pilot-cli.mjs','--config',work+'/trace-pilot.workspace.json','--output',work+'/pilot-evidence.json'],{
 windowsHide:true,stdio:['ignore','pipe','pipe'],
 env:{...process.env,TRACE_ANALYSIS_CACHE:'off',DOTNET_CLI_TELEMETRY_OPTOUT:'1',NuGetAudit:'false',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'safe.directory',GIT_CONFIG_VALUE_0:authority}});
child.stdout.on('data',b=>{ log.write(b); process.stdout.write(b); });
child.stderr.on('data',b=>log.write(b));
const timer=setTimeout(()=>child.kill(),6*60*60*1000);
const result=await new Promise((done,reject)=>{ child.once('error',reject); child.once('exit',(exit,signal)=>done({exit,signal})); });
clearTimeout(timer); await new Promise(done=>log.end(done));
const implementationUnchanged = provenance.implementation.sha256 === traceImplementationSha256().sha256;
writeFileSync(work+'/analysis-exit.json',JSON.stringify({...result,implementationUnchanged,elapsedMs:Math.round(performance.now()-start)})+'\n');
console.log(JSON.stringify({...result,elapsedMs:Math.round(performance.now()-start)}));
process.exitCode=result.exit===0 && implementationUnchanged?0:1;
