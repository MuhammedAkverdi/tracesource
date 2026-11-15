import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
const moduleUrl=new URL('./run-twin-score.mjs',import.meta.url).href;
const selected=env=>execFileSync(process.execPath,['--input-type=module','-e',
  `const {dotnet}=await import(${JSON.stringify(moduleUrl)});process.stdout.write(dotnet);`],
  {env,encoding:'utf8',windowsHide:true});
test('bank build, target planning and launch use the explicitly selected local dotnet root',()=>{
 const root=join(process.env.LOCALAPPDATA,'owned-s2-toolchain');
 assert.equal(selected({...process.env,TRACE_DOTNET_ROOT:root}),join(root,'dotnet.exe'));
});
test('normal twin runs preserve the existing toolchain when no explicit root is selected',()=>{
 const env={...process.env};delete env.TRACE_DOTNET_ROOT;
 assert.equal(selected(env),join(process.env.LOCALAPPDATA,'Microsoft/dotnet/dotnet.exe'));
});
