import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {compareShadowOutputs} from '../scripts/m3-shadow-compare.mjs';

const repo=fileURLToPath(new URL('..',import.meta.url));
test('M3-14 real CLI: default 41/41 bytes, native calibration, K7, DI and UI_JS gates',()=>{
  const root=process.env.TRACE_M314_EVIDENCE_DIR||mkdtempSync(join(tmpdir(),'trace-m314-shadow-'));
  mkdirSync(root,{recursive:true});
  try {
    const loader=join(root,'base-loader.mjs');
    writeFileSync(loader,`import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const repo=${JSON.stringify(repo.replaceAll('\\','/').replace(/\/$/,''))};
export async function load(url,context,next){if(url.startsWith('file:')){const file=fileURLToPath(url).replaceAll('\\\\','/');
if(file.startsWith(repo+'/')){const relative=file.slice(repo.length+1);if(relative.startsWith('packages/'))return {format:'module',shortCircuit:true,source:execFileSync('git',['show','f670a5f4:'+relative],{cwd:repo,encoding:'utf8',windowsHide:true})};}}return next(url,context);}`);
    for(const mode of ['base','candidate','default']) {
      const args=mode==='base'?['--import',`data:text/javascript,import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});`]:[];
      const command=[...args,join(repo,'scripts/conf-map.mjs'),'--twin',join(repo,'tests/bank-twin-v3'),'--out',join(root,mode)];
      if(mode!=='default')command.push('--shadow-out',join(root,mode+'-shadow'));
      writeFileSync(join(root,mode+'-command.json'),JSON.stringify(['node',...command]));
      writeFileSync(join(root,mode+'-cli.log'),execFileSync(process.execPath,command,{cwd:repo,timeout:900000,windowsHide:true,stdio:'pipe'}));
    }
    const files=readdirSync(join(root,'base')).sort();assert.equal(files.length,41);
    for(const mode of ['candidate','default']) {
      assert.deepEqual(readdirSync(join(root,mode)).sort(),files);
      for(const file of files)assert.deepEqual(readFileSync(join(root,'base',file)),readFileSync(join(root,mode,file)),mode+'/'+file);
    }
    const read=mode=>files.filter(f=>f!=='summary.json').map(f=>JSON.parse(readFileSync(join(root,mode+'-shadow',f))));
    const before=read('base'),after=read('candidate');
    const count=rows=>({classes:Object.fromEntries(Object.keys(rows[0].safety.classCounts).map(k=>[k,{
      fields:rows.reduce((n,d)=>n+(d.safety.classCounts[k]||0),0),cases:rows.filter(d=>d.safety.classCounts[k]>0).length}])),
      componentSelectionFields:rows.reduce((n,d)=>n+d.safety.changes.filter(c=>
        c.obligationCodes?.includes('RENDER_COMPONENT_SELECTION_UNVERIFIED')).length,0),
      green:rows.filter(d=>!d.graph.reviewRequired&&d.graph.chain>=.90).length});
    const metrics={base:'f670a5f4',defaultByteEqual:41,shadowByteEqual:41,before:count(before),after:count(after),
      k7:compareShadowOutputs({legacy:join(root,'candidate'),shadow:join(root,'candidate-shadow'),json:join(root,'compare.json')}).gate,
      rows:after.map(d=>({id:d.caseId,reviewRequired:d.graph.reviewRequired,chain:d.graph.chain,
        classes:d.safety.classCounts,changes:d.safety.changes.filter(c=>['NATIVE_RENDER_STRICTER','NATIVE_UIJS_STRICTER'].includes(c.class))}))};
    writeFileSync(join(root,'metrics.json'),JSON.stringify(metrics,null,2)+'\n');
    for(const d of after) {
      assert.equal(d.safety.gate.passed,true,JSON.stringify(d.safety));assert.equal(d.graph.legacyEvidenceCountByFamily.UI_JS,0,d.caseId);
      assert.deepEqual(d.safety.structuralDifferences,[]);assert.deepEqual(d.safety.confidenceIncreases,[]);assert.deepEqual(d.safety.unclassified,[]);
      assert.equal(d.safety.classCounts.NATIVE_DI_STRICTER,0,d.caseId);
    }
    // Removing the UIJS veto may expose render obligations on the same path;
    // class counts are measured, while the transported source selection is asserted.
    assert.ok(metrics.before.componentSelectionFields>0);assert.equal(metrics.after.componentSelectionFields,0);
    assert.equal(metrics.after.classes.NATIVE_UIJS_STRICTER.cases,0);
    assert.equal(metrics.before.classes.NATIVE_RENDER_STRICTER.cases,29);assert.equal(metrics.before.classes.NATIVE_UIJS_STRICTER.cases,12);
    assert.equal(metrics.k7.passed,true);
  } finally {if(!process.env.TRACE_M314_EVIDENCE_DIR)rmSync(root,{recursive:true,force:true});}
});
