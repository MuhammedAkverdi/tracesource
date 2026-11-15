import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {compareShadowOutputs} from '../scripts/m3-shadow-compare.mjs';

const repo=fileURLToPath(new URL('..',import.meta.url));
test('M3-13 real CLI: exact base bytes 41/41, DI calibration, closed K7 and UI_JS legacy zero',()=>{
  const root=process.env.TRACE_M313_EVIDENCE_DIR||mkdtempSync(join(tmpdir(),'trace-m313-shadow-'));
  mkdirSync(root,{recursive:true});
  try {
    const loader=join(root,'base-loader.mjs');
    writeFileSync(loader,`import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const repo=${JSON.stringify(repo.replaceAll('\\','/').replace(/\/$/,''))};
export async function load(url,context,next){if(url.startsWith('file:')){const file=fileURLToPath(url).replaceAll('\\\\','/');
if(file.startsWith(repo+'/')){const relative=file.slice(repo.length+1);if(relative.startsWith('packages/'))return {format:'module',shortCircuit:true,source:execFileSync('git',['show','a15fce6d:'+relative],{cwd:repo,encoding:'utf8',windowsHide:true})};}}return next(url,context);}`);
    for(const mode of ['base','candidate','default']) {
      const args=mode==='base'?['--import',`data:text/javascript,import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});`]:[];
      const command=[...args,join(repo,'scripts/conf-map.mjs'),'--twin',join(repo,'tests/bank-twin-v3'),'--out',join(root,mode)];
      if(mode!=='default')command.push('--shadow-out',join(root,mode+'-shadow'));
      writeFileSync(join(root,mode+'-cli.log'),execFileSync(process.execPath,command,{cwd:repo,timeout:900000,windowsHide:true,stdio:'pipe'}));
      writeFileSync(join(root,mode+'-command.json'),JSON.stringify(['node',...command]));
    }
    const files=readdirSync(join(root,'base')).sort();assert.equal(files.length,41);
    for(const mode of ['candidate','default']) {
      assert.deepEqual(readdirSync(join(root,mode)).sort(),files);
      for(const file of files)assert.deepEqual(readFileSync(join(root,'base',file)),readFileSync(join(root,mode,file)),mode+'/'+file);
    }
    const read=mode=>files.filter(f=>f!=='summary.json').map(f=>JSON.parse(readFileSync(join(root,mode+'-shadow',f))));
    const before=read('base'),after=read('candidate');
    for(const d of after) {
      assert.equal(d.safety.gate.passed,true,JSON.stringify(d.safety));
      assert.equal(d.graph.legacyEvidenceCountByFamily.UI_JS,0,d.caseId);
      assert.deepEqual(d.safety.structuralDifferences,[]);assert.deepEqual(d.safety.confidenceIncreases,[]);assert.deepEqual(d.safety.unclassified,[]);
    }
    const count=rows=>({stricterCases:rows.filter(d=>d.safety.classCounts.NATIVE_DI_STRICTER>0).length,
      stricterFields:rows.reduce((n,d)=>n+(d.safety.classCounts.NATIVE_DI_STRICTER||0),0),
      green:rows.filter(d=>!d.graph.reviewRequired&&d.graph.chain>=.90).length});
    const metrics={base:'a15fce6d',defaultByteEqual:41,shadowByteEqual:41,before:count(before),after:count(after),
      k7:compareShadowOutputs({legacy:join(root,'candidate'),shadow:join(root,'candidate-shadow'),json:join(root,'compare.json')}).gate,
      rows:before.filter(d=>d.safety.classCounts.NATIVE_DI_STRICTER).map(d=>({id:d.caseId,
        links:d.safety.changes.filter(c=>c.class==='NATIVE_DI_STRICTER'&&/^links\./.test(c.path)).map(c=>{
          const index=Number(c.path.split('.')[1]),legacy=JSON.parse(readFileSync(join(root,'base',d.caseId+'.json'))).links[index];
          const current=after.find(r=>r.caseId===d.caseId).safety.changes.find(r=>r.path===c.path);
          return {path:c.path,symbol:legacy.symbol,legacy:legacy.confidence,before:c.projected,after:current?.projected??legacy.confidence,codes:c.obligationCodes,
            classification:'TASIMA_EKSIGI',missing:'BankDbContext activation / DbContextOptions dependency read'};
        })}))};
    writeFileSync(join(root,'metrics.json'),JSON.stringify(metrics,null,2)+'\n');
    assert.equal(metrics.before.stricterCases,24);assert.equal(metrics.after.stricterCases,0);
    assert.equal(metrics.k7.passed,true);
  } finally {if(!process.env.TRACE_M313_EVIDENCE_DIR)rmSync(root,{recursive:true,force:true});}
});
