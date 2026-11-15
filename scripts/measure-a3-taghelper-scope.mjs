// Read-only external repository measurement. Outputs counts/reason codes/paths,
// never source text, attribute values, bodies, credentials or absolute repo paths.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverLocalFiles } from '../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { buildTemplateOriginIndex } from '../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTagHelperScope } from '../packages/multi-repo-workspace/src/tag-helper-scope.js';
import { sha256, canonicalJson } from '../packages/multi-repo-workspace/src/canonical.js';
const [root,output]=process.argv.slice(2);
if (!root || !output) throw new Error('usage: node scripts/measure-a3-taghelper-scope.mjs <read-only-repo> <counts-output>');
const before=execFileSync('git',['-C',root,'status','--porcelain=v1','-z'],{encoding:'utf8',windowsHide:true});
const head=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();
const sources=new Map(discoverLocalFiles(root).map(file=>[file,readFileSync(join(root,file))]));
const fingerprint=sha256(canonicalJson([...sources].map(([file,bytes])=>[file,sha256(bytes)])));
let baselineSource=execFileSync('git',['show','412036a:packages/multi-repo-workspace/src/template-origin-index.js'],{encoding:'utf8',windowsHide:true});
for (const [name,path] of [['../../frontend-instrumenter/src/server-rendered.js','packages/frontend-instrumenter/src/server-rendered.js'],['./canonical.js','packages/multi-repo-workspace/src/canonical.js']])
  baselineSource=baselineSource.replace(`'${name}'`,JSON.stringify(pathToFileURL(resolve(path)).href));
const baselineModule=await import('data:text/javascript;base64,'+Buffer.from(baselineSource).toString('base64'));
const input={repoId:'nopcommerce',sources,localSnapshot:null};
const baseline=baselineModule.buildTemplateOriginIndex(input);
const current=buildTemplateOriginIndex(input);
const scope=buildTagHelperScope(sources);
const eligible=(index,c)=>c.candidateClass==='LITERAL' && index.guards.length===0 && !index.emitters.some(e=>e.tags.includes('*') || e.tags.includes(c.tag));
const baselineById=new Map(baseline.candidates.map(c=>[c.candidateId,c]));
const rescued=current.candidates.filter(c=>eligible(current,c) && !eligible(baseline,baselineById.get(c.candidateId) ?? c));
const summary=index=>({views:index.templateFiles.filter(f=>f.templateKind==='RAZOR').length,candidates:index.candidates.length,
  classes:Object.fromEntries(['LITERAL','DYNAMIC_ATTRIBUTE','TRANSFORM','PARSER_REPAIR'].map(name=>[name,index.candidates.filter(c=>c.candidateClass===name).length])),
  guards:Object.fromEntries([...new Set(index.guards.map(g=>g.reason))].map(reason=>[reason,index.guards.filter(g=>g.reason===reason).length])),
  opaqueEmitters:index.emitters.filter(e=>e.tags.includes('*')).length,matchingEligible:index.candidates.filter(c=>eligible(index,c)).length});
const diagnosis=readFileSync(resolve('docs/evidence/E1-BLOCKER-DIAGNOSIS.md'),'utf8');
const cases=[];
for (const line of diagnosis.split('\n')) {
  const match=/^\| (G\d{2}|A\d{2}) \| ([A-Z_]+) \|.*\| ((?:Views|Areas|wwwroot)\/[^|:]+):(\d+)(?:-(\d+))? \|/u.exec(line);
  if (!match) continue;
  const [,id,status,source,start,end]=match;
  const file='src/Presentation/Nop.Web/'+source.trim();
  const candidates=current.candidates.filter(c=>c.file===file && c.start.line>=Number(start) && c.start.line<=Number(end??start));
  const eligibleCount=candidates.filter(c=>eligible(current,c)).length;
  cases.push({id,firstStop:status,source:file,startLine:Number(start),endLine:Number(end??start),candidates:candidates.length,
    literal:candidates.filter(c=>c.candidateClass==='LITERAL').length,matchingEligible:eligibleCount,
    newlyEligible:candidates.filter(c=>eligible(current,c) && !eligible(baseline,baselineById.get(c.candidateId)??c)).length});
}
const after=execFileSync('git',['-C',root,'status','--porcelain=v1','-z'],{encoding:'utf8',windowsHide:true});
const recheck=sha256(canonicalJson([...sources].map(([file])=>[file,sha256(readFileSync(join(root,file)))])));
if (before!==after || fingerprint!==recheck) throw new Error('READ_ONLY_SOURCE_DRIFT');
const result={schemaVersion:'trace.a3th.measurement/1',baselineCommit:'412036a',sourceCommit:head,sourceFiles:sources.size,sourceFingerprint:fingerprint,
  sourceUnchanged:true,frameworkProfile:scope.profile,baseline:summary(baseline),current:summary(current),
  rescuedElements:rescued.length,rescuedViews:new Set(rescued.map(c=>c.file)).size,
  customAssemblyClosure:Object.fromEntries([...scope.assemblies].filter(([name])=>name!=='Microsoft.AspNetCore.Mvc.TagHelpers').map(([name,a])=>[name,{unknown:a.unknown,descriptors:a.descriptors.length,uncertainDescriptors:a.descriptors.filter(d=>d.unknown).length}])),
  diagnosisCases:cases.length,casesWithNewlyEligible:cases.filter(c=>c.newlyEligible>0).length,cases};
writeFileSync(resolve(output),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({sourceCommit:head,sourceFiles:sources.size,sourceUnchanged:true,baseline:result.baseline,current:result.current,
  rescuedElements:result.rescuedElements,rescuedViews:result.rescuedViews,diagnosisCases:cases.length,casesWithNewlyEligible:result.casesWithNewlyEligible}));
