import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareShadowOutputs } from '../scripts/m3-shadow-compare.mjs';
import { buildCov59Sources } from './fixtures/conf-map-cov59.mjs';

const repo=fileURLToPath(new URL('..',import.meta.url));
test('real CLI twin + fixture: UI_JS=0, closed K7, default bytes; non-DI families stable, DI calibration bounded',()=>{
  const root=process.env.TRACE_M311_EVIDENCE_DIR || mkdtempSync(join(tmpdir(),'trace-m311-shadow-'));
  mkdirSync(root,{recursive:true});
  try {
    const loader=join(root,'m311-base-loader.mjs');
    writeFileSync(loader,`import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const repo=${JSON.stringify(repo.replaceAll('\\','/').replace(/\/$/,''))};
export async function load(url,context,next){if(url.startsWith('file:')){const file=fileURLToPath(url).replaceAll('\\\\','/');
if(file.startsWith(repo+'/')){const relative=file.slice(repo.length+1);if(relative==='packages/cli/src/conf-map.js')return {format:'module',shortCircuit:true,source:execFileSync('git',['show','2ca7fdb6:'+relative],{cwd:repo,encoding:'utf8',windowsHide:true})};}}return next(url,context);}`);
    const fixture=join(root,'fixture');mkdirSync(join(fixture,'cases'),{recursive:true});
    const sources=buildCov59Sources({extraMarkup:`
      <button id="neg-duplicate" type="button">A</button><button id="neg-duplicate" type="button">B</button>
      <a id="neg-conditional" href="/pano/detay">Conditional</a>
      <button id="neg-dynamic" type="button">Dynamic</button><button id="neg-trigger" type="button">Trigger</button>
      <form id="neg-form" action="" method="post"></form>
      <button id="neg-unloaded" type="button" onclick="unloaded()">Unloaded</button>
      <button id="neg-multi" type="button" onclick="fetch('/pano/detay')">Multi</button>`,extraScript:`
      $(document).on('click','#neg-conditional',function(e){if(window.flag)e.preventDefault();fetch('/pano/detay');fetch('/pano/yenile',{method:'POST'});});
      $('#neg-dynamic').on('click',function(){fetch('/api/' + tur);});
      $('#neg-trigger').on('click',function(){$('#neg-trigger').trigger('click');$('#neg-trigger').hide();});
      $('#neg-form').on('submit',function(e){e.preventDefault();fetch('/pano/yenile',{method:'POST'});});
      $('#neg-multi').on('click',function(){fetch('/pano/yenile',{method:'POST'});});`});
    sources.set('Pano.Web/wwwroot/js/unloaded.js',"function unloaded(){fetch('/pano/detay');}");
    for(const [file,text] of sources){const dest=join(fixture,'src',file);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,text);}
    const selectors=['yardim-ac','yogunluk','detay-git','kaydet-btn','yenile-btn'];
    for(const [i,selector] of selectors.entries())writeFileSync(join(fixture,'cases',`UIJS-${i}.json`),JSON.stringify({id:`UIJS-${i}`,page:'/pano/liste',selector:'#'+selector,interaction:'click'}));
    for(const selector of ['neg-duplicate','neg-conditional','neg-dynamic','neg-trigger','neg-form','neg-unloaded','neg-multi'])
      writeFileSync(join(fixture,'cases',`UIJS-${selector}.json`),JSON.stringify({id:`UIJS-${selector}`,page:'/pano/liste',selector:'#'+selector,
        interaction:selector==='neg-form'?'submit':'click'}));
    writeFileSync(join(fixture,'corpus.json'),JSON.stringify(readdirSync(join(fixture,'cases')).sort().map(file=>
      JSON.parse(readFileSync(join(fixture,'cases',file),'utf8')))));
    const metrics={};
    for(const [name,twin] of [['twin',join(repo,'tests/bank-twin-v3')],['fixture',fixture]]) {
      const legacy=join(root,name+'-legacy'),shadow=join(root,name+'-shadow'),base=join(root,name+'-base'),baseShadow=join(root,name+'-base-shadow');
      const baselineLog=execFileSync(process.execPath,['--import',`data:text/javascript,import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});`,
        join(repo,'scripts/conf-map.mjs'),'--twin',twin,'--out',base,'--shadow-out',baseShadow],{cwd:repo,timeout:900000,windowsHide:true,stdio:'pipe'});
      writeFileSync(join(root,name+'-base-cli.log'),baselineLog);
      const cliLog=execFileSync(process.execPath,[join(repo,'scripts/conf-map.mjs'),'--twin',twin,'--out',legacy,'--shadow-out',shadow],
        {cwd:repo,timeout:900000,windowsHide:true,stdio:'pipe'});
      writeFileSync(join(root,name+'-cli.log'),cliLog);
      const files=readdirSync(base).filter(f=>f.endsWith('.json')).sort();
      for(const file of files)assert.deepEqual(readFileSync(join(base,file)),readFileSync(join(legacy,file)),name+'/'+file);
      const before=JSON.parse(readFileSync(join(baseShadow,'summary.json'))),after=JSON.parse(readFileSync(join(shadow,'summary.json')));
      const diffs=readdirSync(shadow).filter(f=>f.endsWith('.json')&&f!=='summary.json').map(f=>JSON.parse(readFileSync(join(shadow,f))));
      const previous=readdirSync(baseShadow).filter(f=>f.endsWith('.json')&&f!=='summary.json').map(f=>JSON.parse(readFileSync(join(baseShadow,f))));
      for(const d of diffs){assert.equal(d.graph.legacyEvidenceCountByFamily.UI_JS,0,d.caseId);assert.equal(d.safety.gate.passed,true,JSON.stringify(d.safety));
        if(d.caseId.startsWith('UIJS-neg-'))assert.ok(d.graph.chain<.9,d.caseId);}
      const cmp=compareShadowOutputs({legacy,shadow,json:join(root,name+'-compare.json')});
      assert.equal(cmp.gate.passed,true,JSON.stringify(cmp.gate));
      const familyChanges=[],diCalibrations=[];
      for(const d of diffs){const old=previous.find(p=>p.caseId===d.caseId);
        for(const f of ['DI','ROUTE_TRANSPORT','RAZOR','DATA'])assert.equal(d.graph.legacyEvidenceCountByFamily[f],old.graph.legacyEvidenceCountByFamily[f]);
        // Deliberately ambiguous UI fixtures must propagate their new source
        // obligation into dependent HTTP target proofs. Stable family scores
        // are compared on the twin and the existing positive fixtures.
        if(d.caseId.startsWith('UIJS-neg-'))continue;
        const oldChanges=new Map(old.safety.changes.map(c=>[c.path,c.projected]));
        const newChanges=new Map(d.safety.changes.map(c=>[c.path,c.projected]));
        const file=JSON.parse(readFileSync(join(legacy,d.caseId+'.json')));
        for(const [index,link] of file.links.entries()) {
          const path=`links.${index}.confidence`;
          // M3-13 completes existing native DI proofs and M3-15 separates side-branch
          // render effects per K12. Their authorized increase must be monotone against
          // native base and capped by legacy; the other families retain equality below.
          if(['SERVICE','REPOSITORY','TAG_HELPER','VIEW_COMPONENT','WEB_ACTION'].includes(link.kind)) {
            const previous=oldChanges.get(path)??link.confidence,current=newChanges.get(path)??link.confidence;
            assert.ok(current>=previous,`${d.caseId}/${path}: calibration regression`);
            assert.ok(current<=link.confidence,`${d.caseId}/${path}: legacy ceiling`);
            if(['SERVICE','REPOSITORY'].includes(link.kind)&&current!==previous)diCalibrations.push({caseId:d.caseId,path,previous,current});
            continue;
          }
          if(!['UI','HANDLER','FORM','ACTION','ENDPOINT'].includes(link.kind)&&
            (oldChanges.get(path)??link.confidence)!==(newChanges.get(path)??link.confidence))familyChanges.push({caseId:d.caseId,path});
        }
      }
      assert.deepEqual(familyChanges,[]);
      if(name==='twin')assert.equal(diCalibrations.length,62,'M3-13 transports all 62 DI link proofs');
      metrics[name]={cases:diffs.length,defaultByteEqual:files.length,before:before.legacyEvidenceCountByFamily,
        after:after.legacyEvidenceCountByFamily,k7:after.safety??null,
        k4Before:previous.filter(d=>d.safety.classCounts.K4_LEGACY_REVIEW>0).length,
        k4After:diffs.filter(d=>d.safety.classCounts.K4_LEGACY_REVIEW>0).length,
        greenBefore:previous.filter(d=>!d.graph.reviewRequired&&d.graph.chain>=.9).length,
        greenAfter:diffs.filter(d=>!d.graph.reviewRequired&&d.graph.chain>=.9).length,
        stricter:diffs.filter(d=>d.safety.classCounts.NATIVE_UIJS_STRICTER>0).map(d=>({id:d.caseId,codes:[...new Set(d.safety.changes.filter(c=>c.class==='NATIVE_UIJS_STRICTER').flatMap(c=>c.obligationCodes||[]))]})),familyChanges,diCalibrations};
    }
    writeFileSync(join(root,'matrix-metrics.json'),JSON.stringify(metrics,null,2)+'\n');
  } finally {if(!process.env.TRACE_M311_EVIDENCE_DIR)rmSync(root,{recursive:true,force:true});}
});
