// Exact-candidate offline measurement. Compiler diagnostics are measured even
// when the separate production semantic barrier rejects graph relationships.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as api from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { traceImplementationSha256 } from '../../pilot/runtime/analysis-cache.mjs';
const root=resolve(process.argv[2]),source=resolve(process.argv[3]),output=resolve(process.argv[4]);
process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS ||= '300000';
const git=(args,cwd=process.cwd())=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024}).trim();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
if(git(['status','--porcelain=v1']))throw Error('CLEAN_CANDIDATE_REQUIRED');
for(const customer of [root,source]){const rel=relative(customer,output);if(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith(`..${sep}`))throw Error('OUTPUT_IN_CUSTOMER_REPO');}
const paths=git(['ls-files','-z'],root).split('\0').filter(p=>/\.(?:cs|csproj)$/iu.test(p)&&!p.split('/').some(part=>['obj','bin'].includes(part))).sort();
const bytes=new Map(paths.map(p=>[p,readFileSync(join(root,p))]));
for(const [p,data]of bytes)if(!data.equals(readFileSync(join(source,p))))throw Error('SOURCE_COPY_MISMATCH');
const sourceSetSha256=hash(JSON.stringify([...bytes].map(([p,data])=>[p,hash(data)])));
const projects=new Map([...bytes].filter(([p])=>p.endsWith('.csproj')));
const files=Object.freeze([...bytes].filter(([p])=>p.endsWith('.cs')).map(([path,data])=>Object.freeze({path,content:data.toString('utf8')})));
const inputs=new Map([...bytes].map(([p,data])=>[p,hash(data)]));
for(const p of git(['ls-files','-z'],root).split('\0').filter(p=>/\.(?:props|targets)$/iu.test(p)||p==='global.json'))inputs.set(p,hash(readFileSync(join(root,p))));
for(const p of projects.keys()){const asset=join(dirname(p),'obj/project.assets.json');if(existsSync(join(root,asset)))inputs.set(asset,hash(readFileSync(join(root,asset))));}
const a2Path=resolve('.trace/pkg-a2-nopcommerce-final.json'),historicalPath=resolve('.trace/usings-nopcommerce-final.json');
const a2=JSON.parse(readFileSync(a2Path)),historical=JSON.parse(readFileSync(historicalPath));
if(a2.sourceSetSha256!==sourceSetSha256||historical.sourceSetSha256!==sourceSetSha256)throw Error('COMPARISON_SOURCE_UNIVERSE_MISMATCH');
const receipt={schemaVersion:'trace.csharp.pkg-a3-nopcommerce/1',candidate:git(['rev-parse','HEAD']),cleanTree:true,implementation:traceImplementationSha256(),
  sourceSetSha256,sourceCopiesEqual:true,sourceFiles:files.length,projects:projects.size,
  beforeA2:{...a2.after,receiptSha256:hash(readFileSync(a2Path))},historicalBeforeA2:{...historical.after,receiptSha256:hash(readFileSync(historicalPath)),kind:'HISTORICAL_SAME_SOURCE_UNIVERSE'},
  after:{state:'UNKNOWN',semanticErrors:null,invocationCount:null,unresolvedInvocationCount:null,confirmedRelations:null,wrongConfirmed:null},internetMB:0,customerWrites:0,build:0,restore:0};
const save=()=>writeFileSync(output,JSON.stringify(receipt,null,2));save();
receipt.memoryChecks=[];
async function memory(step){
  while(true){const freeKB=Number(execFileSync('powershell',['-NoProfile','-NonInteractive','-Command','(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory'],{windowsHide:true,encoding:'utf8'}).trim());
    if(freeKB>=3*1024*1024){receipt.memoryChecks.push({step,freeKB});return;}
    console.log('WAIT_MEMORY_BELOW_3_GIB');await new Promise(done=>setTimeout(done,15000));}
}
const context=()=>({repositoryRootIdentity:root,git:{commitHash:git(['rev-parse','HEAD'],root),isClean:false},configuration:{sourceFiles:files.map(f=>f.path),projectFiles:[...projects.keys()]},readSource:async p=>Buffer.from(bytes.get(p))});
const payload=plan=>plan?{packageReferences:plan.references.map(({path,sha256})=>({path,sha256})),packageClosureSha256:plan.sha256,packageTargetFramework:plan.tfm,
  projectCompilation:{root:plan.project,projects:plan.graph.map(p=>({...p,references:p.references.map(({path,sha256})=>({path,sha256}))}))}}:{};
const totals=models=>({semanticErrors:models.reduce((n,m)=>n+Object.values(m.sourceErrorDiagnostics).reduce((a,b)=>a+b,0),0),
  invocationCount:models.reduce((n,m)=>n+m.invocationCount,0),unresolvedInvocationCount:models.reduce((n,m)=>n+m.unresolvedInvocationCount,0),
  diagnostics:models.reduce((counts,m)=>{for(const [id,n]of Object.entries(m.sourceErrorDiagnostics))counts[id]=(counts[id]||0)+n;return counts;},{})});
try{
  const closure=api.buildPackageClosure(root,projects),groups=new Map();
  receipt.globalUsingsSha256=closure.globalUsings.sha256;receipt.restoredProjects=closure.plans.filter(p=>p.status==='VERIFIED').length;
  receipt.unrestoredProjects=closure.plans.filter(p=>p.status!=='VERIFIED').length;
  for(const file of files){const plan=api.compilationPlan(closure,file.path,files),id=plan?.project||'LEGACY';if(!groups.has(id))groups.set(id,{plan,owned:[]});groups.get(id).owned.push(file.path);}
  receipt.after={...receipt.after,state:'COMPILER_CONTEXT_ESTABLISHED',packageClosureSha256:closure.sha256};save();
  const models=[],projectModels=[];
  for(const [project,{plan,owned}]of groups){await memory('model:'+project);const model=await getSharedWorker().send('reference_model',{files:plan?.files||files,ownedFiles:owned,...payload(plan)});models.push(model);projectModels.push({project,sourceFiles:owned.length,...totals([model])});api.disposeSharedWorker();console.log(`MODEL_DONE ${models.length}/${groups.size}`);}
  receipt.after={...receipt.after,...totals(models),projectModels};save();
  await memory('production-analysis-and-verification');
  const ctx=context(),analyzed=await api.createCsharpAdapter().analyze(ctx),verifier=api.createCsharpVerifier();
  const nodes=new Map(analyzed.candidates.filter(c=>c.candidateType==='NODE').map(c=>[c.candidateKey,c]));
  const relations=analyzed.candidates.filter(c=>c.candidateType==='RELATION'),confirmed=[];let rejected=0;
  console.log(`ANALYZER_RELATIONS ${relations.length}`);
  for(const [index,relation]of relations.entries()){
    const claim={...relation,endpoints:{from:nodes.get(relation.from),to:nodes.get(relation.to)}};
    const proof=await verifier.verifyClaim({claim},ctx);if(proof.verified)confirmed.push(claim);else rejected++;
    if(index%2000===1999){console.log(`VERIFIED ${index+1}/${relations.length}`);Object.assign(receipt.after,{verificationProcessed:index+1,confirmedRelations:confirmed.length,verifierRejected:rejected});save();}
  }
  const relationKinds={};for(const relation of relations)relationKinds[relation.relationKind]=(relationKinds[relation.relationKind]||0)+1;
  Object.assign(receipt.after,{state:'MEASURED',relationCandidates:relations.length,relationKinds,verificationProcessed:relations.length,confirmedRelations:confirmed.length,verifierRejected:rejected,analyzerRejections:analyzed.metadata.rejections.length});
  receipt.confirmedDeltaFromA2=confirmed.length-a2.after.confirmedRelations;receipt.confirmedDeltaFromHistorical=confirmed.length-historical.after.confirmedRelations;
  const calls=confirmed.filter(c=>c.relationKind==='calls'&&c.evidence[0].proof==='AST_CALL');
  receipt.samples=calls.sort((a,b)=>a.candidateKey<b.candidateKey?-1:a.candidateKey>b.candidateKey?1:0).slice(0,50)
    .map(claim=>({from:claim.endpoints.from.sourceAnchor,to:claim.endpoints.to.sourceAnchor,call:claim.evidence[0].sourceAnchor,
      closure:api.compilationPlan(closure,claim.evidence[0].sourceAnchor.file,files)?.sha256||null}));
  receipt.astCallSamplePolicy={available:calls.length,selected:receipt.samples.length,scope:calls.length<50?'ALL_AVAILABLE_CONFIRMED_AST_CALLS':'FIRST_50_SORTED_CONFIRMED_AST_CALLS'};
  if(receipt.samples.length<1)throw Error('NO_CONFIRMED_ORACLE_SAMPLE');
  if(api.buildPackageClosure(root,projects).sha256!==closure.sha256)throw Error('CLOSURE_DRIFT');
  for(const [p,sha]of inputs)if(hash(readFileSync(join(root,p)))!==sha)throw Error('RUNTIME_INPUT_DRIFT');
  for(const [p,data]of bytes)if(!data.equals(readFileSync(join(source,p))))throw Error('SOURCE_INPUT_DRIFT');
  if(git(['status','--porcelain=v1'])||git(['rev-parse','HEAD'])!==receipt.candidate)throw Error('CANDIDATE_DRIFT');
  receipt.readOnlyInputsUnchanged=true;receipt.measurementExit=0;receipt.inputCount=inputs.size;receipt.inputSetSha256=hash(JSON.stringify([...inputs].sort(([a],[b])=>a<b?-1:a>b?1:0)));save();
  console.log(JSON.stringify({after:receipt.after,confirmedDeltaFromA2:receipt.confirmedDeltaFromA2,confirmedDeltaFromHistorical:receipt.confirmedDeltaFromHistorical,samples:receipt.samples.length}));
}finally{api.disposeSharedWorker();}
