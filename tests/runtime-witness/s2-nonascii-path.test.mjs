import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { compileWithDotnetSdk, locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';

// Actual child tools, UTF-8 input/output, source and executable paths, and the
// compiler path itself are exercised. No customer code or network is used.
const root=mkdtempSync(join(tmpdir(),'trace-path-İşğü-'));
const toolchain=locateDotnetSdk();
const compilerDir=join(dirname(toolchain.newtonsoftJson),'Sdks/Microsoft.NET.Sdk.Razor/source-generators');
const compilerCopy=join(root,'derleyici-İşğü');
cpSync(compilerDir,compilerCopy,{recursive:true});
const sources=join(root,'kaynak-İşğü');mkdirSync(sources);
const programs=['RazorRawGuard','TagHelperCatalog'];
const tools=new Map(programs.map(name=>{
  const source=join(sources,name+'.cs');
  cpSync(resolve('packages/multi-repo-workspace/src',name+'.cs'),source);
  return [name,compileWithDotnetSdk(source,{toolchain,cacheBase:join(root,'araç-İşğü'),temporaryRoot:root}).executable];
}));
const common={referenceDir:toolchain.aspNetCoreReferenceDir,facadeDir:toolchain.facadeDir,
  razorCompiler:join(compilerCopy,'Microsoft.CodeAnalysis.Razor.Compiler.dll'),binaries:[]};
const run=(name,input)=>execFileSync(tools.get(name),[],{input:Buffer.from(JSON.stringify(input),'utf8'),
  encoding:'utf8',windowsHide:true,timeout:120000,stdio:['pipe','pipe','pipe']});
test.after(()=>{assert.equal(dirname(root),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
test('Razor guard keeps Turkish source/compiler/executable paths and literal closure',()=>{
  const file='Views/İşğü.cshtml';
  const result=JSON.parse(run('RazorRawGuard',{...common,assembly:'PathFixture',verify:true,
    sources:[{path:file,text:'<button id="İşğü">Türkçe</button>'}]}));
  assert.equal(result.views.length,1);assert.equal(result.views[0].file,file);
  assert.equal(result.views[0].compiled,true);assert.deepEqual(result.views[0].reasons,[]);
});
test('Tag helper catalog keeps Turkish source path and target without uncertainty',()=>{
  const file='İşğü.cs';
  const result=JSON.parse(run('TagHelperCatalog',{...common,framework:false,sources:[{path:file,assembly:'PathFixture',
    text:'using Microsoft.AspNetCore.Razor.TagHelpers; [HtmlTargetElement("işğü")] public class TurkishTagHelper : TagHelper { }'}]}));
  assert.deepEqual(result.uncertain,[]);assert.equal(result.descriptors.length,1);
  assert.equal(result.descriptors[0].descriptor.file,file);
  assert.ok(JSON.stringify(result.descriptors[0]).includes('işğü'));
});
for(const name of programs)test(name+' rejects malformed UTF-8 with an exact diagnostic',()=>{
  const result=spawnSync(tools.get(name),[],{input:Buffer.from([0x7b,0x22,0xc3,0x28,0x22,0x7d]),windowsHide:true,timeout:120000});
  assert.equal(result.status,2);assert.equal(result.stdout.length,0);
  assert.equal(result.stderr.toString('utf8'),name==='RazorRawGuard'?'RAZOR_INPUT_ENCODING_UNVERIFIED':'TAG_HELPER_INPUT_ENCODING_UNVERIFIED');
});
