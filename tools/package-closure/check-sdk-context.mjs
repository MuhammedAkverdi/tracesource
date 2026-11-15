import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join,resolve,posix} from 'node:path';
import {buildPackageClosure,compilationPlan} from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import {compileWithDotnetSdk} from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';

// Diagnostic counterfactual only: reads existing SDK-generated global usings.
// Does not feed them to the production engine, restore, build or change source.
const root=resolve(process.argv[2]),metricsPath=resolve(process.argv[3]),output=resolve(process.argv[4]);
const configuration=process.argv[5]||'Release';
if(!/^[A-Za-z0-9_-]+$/u.test(configuration))throw Error('CONFIGURATION_UNSUPPORTED');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const metrics=JSON.parse(readFileSync(metricsPath));
const paths=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024}).split('\0')
 .filter(p=>/\.(cs|csproj)$/u.test(p)&&!p.split('/').some(part=>['bin','obj'].includes(part))).sort();
const bytes=new Map(paths.map(path=>[path,readFileSync(join(root,path))]));
const sourceSetSha256=hash(JSON.stringify([...bytes].map(([path,data])=>[path,hash(data)])));
if(sourceSetSha256!==metrics.sourceSetSha256)throw Error('SOURCE_SET_CHANGED');
const projects=new Map([...bytes].filter(([p])=>p.endsWith('.csproj')));
const files=Object.freeze([...bytes].filter(([p])=>p.endsWith('.cs')).map(([path,data])=>Object.freeze({path,content:data.toString('utf8')})));
const closure=buildPackageClosure(root,projects);
if(closure.sha256!==metrics.packageClosureSha256)throw Error('CLOSURE_CHANGED');
const {executable,toolchain}=compileWithDotnetSdk(resolve(import.meta.dirname,'PackageOracle.cs'));
const names=new Set();
const framework=[...new Set([toolchain.facadeDir,toolchain.aspNetCoreReferenceDir])].filter(Boolean).flatMap(dir=>readdirSync(dir).filter(f=>f.endsWith('.dll')).sort().filter(f=>{if(names.has(f.toLowerCase()))return false;names.add(f.toLowerCase());return true;}).map(f=>join(dir,f)));
const result={sourceSetSha256,packageClosureSha256:closure.sha256,generatedInputs:[],withoutGlobals:{errors:0,checked:0,wrongConfirmed:0,missingTask:0},withSdkGlobals:{errors:0,checked:0,wrongConfirmed:0,missingTask:0}};
const generated=new Map();
for(const project of closure.plans.filter(p=>p.status==='VERIFIED')){
 const path=posix.join(posix.dirname(project.project),'obj',configuration,project.tfm,project.assemblyName+'.GlobalUsings.g.cs');
 const data=readFileSync(join(root,path));
 generated.set(project.project,{path,content:data.toString('utf8')});result.generatedInputs.push({path,sha256:hash(data)});
}
for(const project of closure.plans.filter(p=>p.status==='VERIFIED')){
 const own=files.find(f=>f.path.startsWith(posix.dirname(project.project)+'/'));
 const plan=compilationPlan(closure,own.path,files),owned=plan.graph.find(p=>p.project===plan.project).files;
 const samples=metrics.samples.filter(sample=>owned.includes(sample.call.file));
 for(const mode of ['withoutGlobals','withSdkGlobals']){
  const extras=mode==='withSdkGlobals'?plan.graph.map(spec=>generated.get(spec.project)):[];
  const graph=plan.graph.map(spec=>mode==='withSdkGlobals'?{...spec,files:[...spec.files,generated.get(spec.project).path]}:spec);
  const response=JSON.parse(execFileSync(executable,[],{input:JSON.stringify({files:[...plan.files,...extras],framework,packages:[],graph:{root:plan.project,projects:graph},samples,diagnosticSummary:owned})+'\n',encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:1024*1024}));
  result[mode].errors+=Object.values(response.diagnostics).reduce((a,b)=>a+b,0);
  result[mode].checked+=response.checked;result[mode].wrongConfirmed+=response.wrongConfirmed;
  result[mode].missingTask+=(response.missingTypeCounts.Task||0)+(response.missingTypeCounts['Task<>']||0);
 }
}
for(const item of result.generatedInputs)if(hash(readFileSync(join(root,item.path)))!==item.sha256)throw Error('GENERATED_INPUT_DRIFT');
if(buildPackageClosure(root,projects).sha256!==closure.sha256||[...bytes].some(([path,data])=>!data.equals(readFileSync(join(root,path)))))throw Error('INPUT_DRIFT');
result.readOnlyInputsUnchanged=true;
writeFileSync(output,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
if(!result.withSdkGlobals.checked||result.withSdkGlobals.wrongConfirmed)process.exitCode=1;
