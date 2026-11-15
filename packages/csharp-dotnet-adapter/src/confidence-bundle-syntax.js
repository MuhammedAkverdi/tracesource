import {fileURLToPath} from 'node:url';
import {runCachedEngineSync as execFileSync, compileWithDotnetSdk} from './dotnet-sdk-backend.js';
export function buildBundleSyntax(sources) {
  try {
    const tool=compileWithDotnetSdk(fileURLToPath(new URL('./ConfidenceBundleSyntax.cs',import.meta.url)));
    return JSON.parse(execFileSync(tool.executable,[],{input:JSON.stringify({sources:[...sources].filter(([f])=>f.endsWith('.cs')).map(([path,text])=>({path,text}))}),encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:4*1024*1024,stdio:['pipe','pipe','pipe']}));
  } catch (error) { if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error; return {bundles:[]}; }
}
