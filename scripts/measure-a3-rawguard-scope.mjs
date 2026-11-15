// Read-only measurement; persists only counts, hashes, reason codes and relative paths.
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {discoverLocalFiles} from '../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import {buildTemplateOriginIndex} from '../packages/multi-repo-workspace/src/template-origin-index.js';
import {buildTagHelperScope} from '../packages/multi-repo-workspace/src/tag-helper-scope.js';
import {buildRazorRawScope} from '../packages/multi-repo-workspace/src/razor-raw-scope.js';
import {canonicalJson,sha256} from '../packages/multi-repo-workspace/src/canonical.js';
import {traceImplementationSha256} from '../pilot/runtime/analysis-cache.mjs';
const [root,diagnosisPath,output]=process.argv.slice(2);
if(!root||!diagnosisPath||!output) throw new Error('USAGE_MEASURE_A3_RAWGUARD_REPO_DIAGNOSIS_OUTPUT');
const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true});
const before=git(['status','--porcelain=v1','-z']);
const sourceCommit=git(['rev-parse','HEAD']).trim();
const files=discoverLocalFiles(root);
const sources=new Map(files.map(file=>[file,readFileSync(join(root,file))]));
const fingerprint=map=>sha256(canonicalJson([...map].map(([file,bytes])=>[file,sha256(bytes)])));
const sourceFingerprint=fingerprint(sources);
const tag=buildTagHelperScope(sources);
const scope=buildRazorRawScope(sources,tag);
const index=buildTemplateOriginIndex({repoId:'nopcommerce',sources,localSnapshot:null});
const eligible=c=>c.candidateClass==='LITERAL'&&index.guards.length===0&&!index.emitters.some(e=>e.tags.includes('*')||e.tags.includes(c.tag));
const diagnosis=readFileSync(resolve(diagnosisPath),'utf8');
const cases=[];
for(const line of diagnosis.split('\n')) {
 const match=/^\| (G\d{2}|A\d{2}) \| ([A-Z_]+) \|.*\| ((?:Views|Areas|wwwroot)\/[^|:]+):(\d+)(?:-(\d+))? \|/u.exec(line);
 if(!match) continue;
 const [,id,firstStop,source,start,end]=match;
 const file='src/Presentation/Nop.Web/'+source.trim();
 const candidates=index.candidates.filter(c=>c.file===file&&c.start.line>=Number(start)&&c.start.line<=Number(end??start));
 const raw=scope.views.get(file);
 cases.push({id,firstStop,file,startLine:Number(start),endLine:Number(end??start),candidates:candidates.length,
  literal:candidates.filter(c=>c.candidateClass==='LITERAL').length,rawDocumentVeto:!raw||raw.reasons.size>0,
  rawReasons:raw?[...raw.reasons]:['RAZOR_VIEW_NOT_AVAILABLE'],matchingEligible:candidates.filter(eligible).length});
}
if(cases.length!==46||new Set(cases.map(c=>c.id)).size!==46) throw new Error('E1_DIAGNOSIS_CASE_SET_INCOMPLETE');
const after=git(['status','--porcelain=v1','-z']);
const recheck=new Map(discoverLocalFiles(root).map(file=>[file,readFileSync(join(root,file))]));
if(before!==after||sourceCommit!==git(['rev-parse','HEAD']).trim()||sourceFingerprint!==fingerprint(recheck)) throw new Error('READ_ONLY_SOURCE_DRIFT');
const documents=[...scope.views.values()].filter(r=>!/(?:^|\/)_View(?:Imports|Start)\.cshtml$/u.test(r.file));
const reasons=[...new Set(documents.flatMap(r=>[...r.reasons]))].sort();
const baselineGlobalRawVeto=tag.rawFiles.size>0;
const result={schemaVersion:'trace.a3raw.measurement/1',analyzerCommit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim(),
 implementation:traceImplementationSha256(),sourceCommit,sourceFiles:sources.size,sourceFingerprint,sourceUnchanged:true,diagnosisSha256:sha256(diagnosis),
 razorViews:scope.views.size,documentCandidates:documents.length,compiledDocumentCandidates:documents.filter(r=>r.compiled).length,
 baselineGlobalRawVeto,rawSafeDocuments:documents.filter(r=>r.reasons.size===0).length,
 rescuedRawDocuments:baselineGlobalRawVeto?documents.filter(r=>r.reasons.size===0).length:0,
 reasonHistogram:Object.fromEntries(reasons.map(reason=>[reason,documents.filter(r=>r.reasons.has(reason)).length])),
 guards:Object.fromEntries([...new Set(index.guards.map(g=>g.reason))].sort().map(reason=>[reason,index.guards.filter(g=>g.reason===reason).length])),
 matchingEligible:index.candidates.filter(eligible).length,eligibleE1Cases:cases.filter(c=>c.matchingEligible>0).map(c=>c.id),cases};
writeFileSync(resolve(output),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({sourceCommit,sourceUnchanged:true,razorViews:result.razorViews,documentCandidates:result.documentCandidates,
 rescuedRawDocuments:result.rescuedRawDocuments,matchingEligible:result.matchingEligible,eligibleE1Cases:result.eligibleE1Cases,reasonHistogram:result.reasonHistogram}));
