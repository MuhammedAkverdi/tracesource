import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo=fileURLToPath(new URL('..',import.meta.url));
test('default CLI twin 40 + summary is byte identical to exact M3-08 base 733017c2',()=>{
  const root=mkdtempSync(join(tmpdir(),'trace-m308-bytes-'));
  try {
    const loader=join(root,'base-loader.mjs');
    writeFileSync(loader,`import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const repo=${JSON.stringify(repo)};
export async function load(url,context,next){
  if(url.startsWith('file:')){
    const file=fileURLToPath(url).replaceAll('\\\\','/');
    const prefix=repo.replaceAll('\\\\','/').replace(/\\/$/,'')+'/';
    if(file.startsWith(prefix)){
      const relative=file.slice(prefix.length);
      if(relative==='packages/cli/src/conf-map.js'||relative==='packages/multi-repo-workspace/src/confidence-map.js'||relative==='packages/multi-repo-workspace/src/confidence-interposition.js'||relative==='packages/multi-repo-workspace/src/confidence-backend.js'||relative==='packages/multi-repo-workspace/src/confidence-sql.js'||relative.startsWith('packages/evidence-graph/')){
        return {format:'module',shortCircuit:true,source:execFileSync('git',['show','733017c2:'+relative],{cwd:repo,encoding:'utf8',windowsHide:true})};
      }
    }
  }
  return next(url,context);
}`);
    const entry=join(repo,'packages/cli/src/conf-map.js');
    const twin=join(repo,'tests/bank-twin-v3');
    for(const name of ['base','candidate']){
      const args=name==='base'?['--import',`data:text/javascript,import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});`]:[];
      execFileSync(process.execPath,[...args,entry,'--twin',twin,'--out',join(root,name)],{cwd:repo,timeout:900000,windowsHide:true,stdio:'pipe'});
    }
    const files=readdirSync(join(root,'base')).filter(f=>f.endsWith('.json')).sort();
    assert.equal(files.length,41);
    assert.deepEqual(readdirSync(join(root,'candidate')).filter(f=>f.endsWith('.json')).sort(),files);
    for(const file of files)assert.deepEqual(readFileSync(join(root,'base',file)),readFileSync(join(root,'candidate',file)),file);
    if(process.env.TRACE_M308_EVIDENCE_DIR) writeFileSync(join(process.env.TRACE_M308_EVIDENCE_DIR,'default-cli-bytes.json'),JSON.stringify({base:'733017c2',cases:40,files:41,equal:41},null,2)+'\n');
  } finally { rmSync(root,{recursive:true,force:true}); }
});
