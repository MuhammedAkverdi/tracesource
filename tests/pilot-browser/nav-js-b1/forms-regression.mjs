import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
const out='.trace/nav-js-fix/forms'; mkdirSync(out,{recursive:true});
// Preserve product tests and delivered form receipts. Only output locations and
// source-linked project inventory change in this audit-local harness copy.
let collector=readFileSync('tests/pilot-browser/nav-forms-b2/delta-vm.mjs','utf8').replaceAll('.trace/nav-forms-a3',out);
collector=collector.replace('rows.push({name,expectedConfirmed,messages,error,method:attrs.formmethod?.toUpperCase()??method.toUpperCase(),path:attrs.formaction??path});',
  'rows.push({name,expectedConfirmed:false,expectedReason:expectedConfirmed?"UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED":null,messages,error,method:attrs.formmethod?.toUpperCase()??method.toUpperCase(),path:attrs.formaction??path});')
  .replaceAll('...positive,','...positive,expectedReason:null,')
  .replaceAll('...source,','...source,expectedReason:null,');
writeFileSync(out+'/collector.mjs',collector);
let deltaCs=readFileSync('tests/pilot-browser/nav-forms-b2/Delta.cs','utf8').replaceAll('.trace/nav-forms-a3',out);
deltaCs=deltaCs.replace('var passed=expected==actual&&execution.IsSealed&&(expected?cdp.State=="VERIFIED"&&bound.Facts.All(f=>f.Method==method&&f.Path==path):bound.Facts.All(f=>f.Method is null&&f.Path is null));',
  'var req=item.TryGetProperty("expectedReason",out var er)&&er.GetString()=="UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED";var passed=expected==actual&&execution.IsSealed&&(expected?cdp.State=="VERIFIED"&&bound.Facts.All(f=>f.Method==method&&f.Path==path):bound.Facts.All(f=>f.Method is null&&f.Path is null)&&(!req||(cdp.Reason=="UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED"&&bound.Reason=="UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED")));');
writeFileSync(out+'/Delta.cs',deltaCs);
let project=readFileSync('tests/pilot-browser/nav-forms-b2/Delta.csproj','utf8');
project=project.replace('</Project>','<ItemGroup><Compile Include="../../../pilot/browser/src/TraceBrowser/Trace/NavigationJs.cs" Link="NavigationJs.cs"/><Compile Include="../../../pilot/browser/src/TraceBrowser/Trace/JqueryRuntimeIdentity.cs" Link="JqueryRuntimeIdentity.cs"/></ItemGroup></Project>');
writeFileSync(out+'/Delta.csproj',project);
const steps=[];
function run(name,cmd,args) {
 const r=spawnSync(cmd,args,{windowsHide:true,encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024,
   env:{...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1',NuGetAudit:'false'}});
 writeFileSync(out+'/'+name+'.log',(r.stdout??'')+(r.stderr??'')); writeFileSync(out+'/'+name+'.exit',String(r.status)+'\n');
 steps.push({name,exit:r.status}); if(r.status!==0||r.error)throw Error('AUDIT_FORMS_STEP_FAILED:'+name);
}
run('collector',process.execPath,[out+'/collector.mjs']);
run('build','dotnet',['build',out+'/Delta.csproj','-c','Release','--source',join(process.env.USERPROFILE,'.nuget/packages'),'-p:NuGetAudit=false','--nologo','-v','quiet']);
run('delta','dotnet',[out+'/bin/Release/net9.0-windows/Delta.dll']);
run('extra','dotnet',[out+'/bin/Release/net9.0-windows/Delta.dll','--extra']);
const delta=JSON.parse(readFileSync(out+'/delta-results.json')),extra=JSON.parse(readFileSync(out+'/extra-delta-results.json'));
for(const [r,count] of [[delta,42],[extra,148]])if(r.cases!==count||r.passed!==count||r.failed||r.wrong)throw Error('AUDIT_FORMS_RESULT_INVALID');
const k6=delta.rows.filter(r=>r.name.startsWith('K6 '));
if(k6.length!==6||k6.some(r=>r.actualConfirmed||r.cdp!=='UNVERIFIED'||r.cdpReason!=='UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED'||r.boundReason!=='UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED'))throw Error('AUDIT_FORMS_K6_VALUE_LOSS');
const result={steps,delta:{tests:delta.cases,passed:delta.passed,failed:delta.failed,wrongConfirmed:delta.wrong},
 extra:{tests:extra.cases,passed:extra.passed,failed:extra.failed,wrongConfirmed:extra.wrong},k6:{baseline:6,verified:0,withheld:6,reason:'UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED'},native:'NOT_RUN'};
writeFileSync(out+'/receipt.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
