// Evaluates only the caller's bounded, validated no-task grammar in an isolated
// SDK probe. No restore, build target, customer task or source generator runs.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { locateDotnetSdk } from './dotnet-sdk-backend.js';

export const PACKAGE_GENERATION_EVALUATION_FAILED = 'PACKAGE_GENERATION_EVALUATION_FAILED';
const items = ['Compile','AdditionalFiles','Analyzer','RazorGenerate','Content'];
const properties = ['EnableDefaultCompileItems','DefineConstants','LangVersion','RazorLangVersion','UseRazorSourceGenerator'];
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
function parseOutput(output) {
  let value;
  try { value = JSON.parse(output); } catch { throw Object.assign(new Error('INVALID_OUTPUT'), { code:'INVALID_OUTPUT' }); }
  if (!exactKeys(value,['Items','Properties']) || !exactKeys(value.Items,items) || !exactKeys(value.Properties,properties) ||
      properties.some(key => typeof value.Properties[key] !== 'string') || items.some(key => !Array.isArray(value.Items[key]) ||
      value.Items[key].some(item => !item || typeof item !== 'object' || Array.isArray(item) || typeof item.Identity !== 'string' ||
        Object.values(item).some(field => typeof field !== 'string')))) throw Object.assign(new Error('INVALID_OUTPUT'), { code:'INVALID_OUTPUT' });
  return value;
}
// MSBuild well-known item metadata AccessedTime is the file's last-access stamp; the probes themselves
// read SDK analyzer DLLs, so it drifts between the baseline and imported runs without any evaluated effect.
// Only that stamp is dropped; every other field (including ModifiedTime/CreatedTime) still has to match.
const comparable = value => ({ ...value, Items: Object.fromEntries(Object.entries(value.Items).map(([key, list]) =>
  [key, list.map(({ AccessedTime, ...rest }) => rest)])) });
const failureCode = (error, stage) => error.code === 'ETIMEDOUT' ? 'TIMEOUT' : error.code === 'INVALID_OUTPUT' ? 'INVALID_OUTPUT' :
  stage === 'SDK_DISCOVERY' ? 'SDK_UNAVAILABLE' : ['EBUSY','EAGAIN'].includes(error.code) ? 'PROCESS_BUSY' :
  stage === 'BASELINE' || stage === 'IMPORTED' ? 'PROCESS_FAILED' : 'IO_FAILED';

export function evaluateGenerationEffect(bytes, tfm, { locateSdk = locateDotnetSdk, run = execFileSync, onDiagnostic = () => {} } = {}) {
  if (!/^net\d+\.\d+$/u.test(tfm)) return { inert:false, reason:PACKAGE_GENERATION_EVALUATION_FAILED, failureCode:'INVALID_INPUT' };
  for (let attempt=1;attempt<=2;attempt++) {
    let scratch, stage='SDK_DISCOVERY';
    try {
      const sdk=locateSdk();stage='IO';scratch=mkdtempSync(join(tmpdir(),'trace-package-eval-'));
      const start=`<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><EnableDefaultItems>false</EnableDefaultItems><NuGetAudit>false</NuGetAudit></PropertyGroup>`;
      writeFileSync(join(scratch,'global.json'),JSON.stringify({sdk:{version:sdk.sdkVersion,rollForward:'disable'}}));
      writeFileSync(join(scratch,'NuGet.Config'),'<configuration><packageSources><clear /></packageSources></configuration>');
      writeFileSync(join(scratch,'input.props'),bytes);
      const probe = imported => {
        stage='IO';const project=join(scratch,'Probe.csproj');
        writeFileSync(project,start+(imported?'<Import Project="input.props" />':'')+'</Project>');
        stage=imported?'IMPORTED':'BASELINE';const started=Date.now();
        try {
          const value=parseOutput(run(sdk.command,['msbuild',project,'-nologo','-nodeReuse:false','-maxcpucount:1',
            `-getItem:${items.join(',')}`,`-getProperty:${properties.join(',')}`],
          {windowsHide:true,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe'],cwd:scratch,
            env:{...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_SKIP_FIRST_TIME_EXPERIENCE:'1',DOTNET_NOLOGO:'1',
              DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE:'1',MSBUILDDISABLENODEREUSE:'1'}}));
          onDiagnostic({stage,attempt,exitCode:0,elapsedMs:Date.now()-started,failureCode:null});return value;
        } catch (error) {
          onDiagnostic({stage,attempt,exitCode:Number.isInteger(error.status)?error.status:null,elapsedMs:Date.now()-started,
            failureCode:failureCode(error,stage)});throw error;
        }
      };
      const baseline=probe(false), actual=probe(true);
      return {inert:JSON.stringify(comparable(baseline))===JSON.stringify(comparable(actual)),reason:null,failureCode:null};
    } catch (error) {
      const code=failureCode(error,stage);
      if (stage==='SDK_DISCOVERY'||stage==='IO') onDiagnostic({stage,attempt,exitCode:null,elapsedMs:0,failureCode:code});
      // Retry only an infrastructure timeout/busy spawn, never a successful
      // effect difference, malformed output, missing SDK or MSBuild exit error.
      if (attempt===1 && ['TIMEOUT','PROCESS_BUSY'].includes(code)) continue;
      return {inert:false,reason:PACKAGE_GENERATION_EVALUATION_FAILED,failureCode:code};
    } finally {
      if (scratch) try { rmSync(scratch,{recursive:true,force:true,maxRetries:3}); } catch {}
    }
  }
}
