// Developer-only offline generation from the installed reference pack.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { sha256 } from '../packages/multi-repo-workspace/src/canonical.js';
const source = fileURLToPath(new URL('../packages/multi-repo-workspace/src/TagHelperCatalog.cs', import.meta.url));
const output = fileURLToPath(new URL('../packages/multi-repo-workspace/src/aspnetcore-taghelpers-net9.json', import.meta.url));
const toolchain = locateDotnetSdk();
const compiled = compileWithDotnetSdk(source, { toolchain });
const result = JSON.parse(execFileSync(compiled.executable, [], { windowsHide:true, encoding:'utf8', timeout:120000,
  input:JSON.stringify({ sources:[], framework:true, referenceDir:toolchain.aspNetCoreReferenceDir, facadeDir:toolchain.facadeDir }), maxBuffer:4*1024*1024 }));
const body = JSON.stringify({ schemaVersion:'trace.a3.tag-helper-reference-profile/1', profile:{ targetFramework:toolchain.targetFramework,
  referencePackVersion:toolchain.aspNetCoreReferencePackVersion, assemblies:['Microsoft.AspNetCore.Mvc.TagHelpers.dll','Microsoft.AspNetCore.Razor.dll']
    .map(file => ({file,sha256:sha256(readFileSync(join(toolchain.aspNetCoreReferenceDir,file)))})) }, ...result },null,2)+'\n';
if (process.argv.includes('--check')) {
  if (readFileSync(output,'utf8').replace(/\r\n?/gu,'\n') !== body) throw new Error('TAG_HELPER_REFERENCE_PROFILE_STALE');
  console.log('TAG_HELPER_REFERENCE_PROFILE_CURRENT');
} else { writeFileSync(output,body); console.log('TAG_HELPER_REFERENCE_PROFILE_WRITTEN '+sha256(body)); }
