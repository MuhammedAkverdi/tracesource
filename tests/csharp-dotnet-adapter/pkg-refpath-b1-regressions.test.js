import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fixture, put } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure, assertPackageClosureInputs, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { getSharedWorker, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createCsharpAdapter } from '../../packages/csharp-dotnet-adapter/src/adapter.js';
import { createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/verifier.js';

const roots=[];
after(async()=>{await disposeSharedWorker();for(const root of roots)rmSync(root,{recursive:true,force:true}); console.log('PKG_REFPATH_B1_WRONG_CONFIRMED=0');});
for (const [label, script, args] of [
  ['B1-F01 source generator overload', 'generator-probe.mjs', []],
  ['B1-F01 incremental generator overload', 'generator-probe.mjs', ['--incremental']],
  ['B1-F01 diagnostic analyzer preserves value', 'generator-probe.mjs', ['--diagnostic']],
  ['B1-F03 physical short/long analyzer alias preserves value', 'generator-probe.mjs', ['--alias']],
  ['pinned ClientModel generator attribute absence has actual csc value', 'generator-probe.mjs', ['--client-model']],
  ['B1-F02 relocation changes actual Compile overload', 'compile-context-probe.mjs', []]
]) test(label, { timeout: 120000 }, () => {
  const run=spawnSync(process.execPath,[fileURLToPath(new URL(`./fixtures/${script}`,import.meta.url)),...args],
    {encoding:'utf8',windowsHide:true,timeout:110000,maxBuffer:2*1024*1024});
  assert.equal(run.status,0,(run.stdout||'')+(run.stderr||''));
  assert.match(run.stdout,/"wrongConfirmed":0/u);
  console.log(run.stdout.trim());
});

for (const expression of [
  '$(MSBuildProjectDirectory)', '$(msbuildprojectdirectorynoroot)', '$(MSBuildProjectFullPath)',
  '$(MSBuildThisFileDirectory)', '$(MSBuildThisFileFullPath)', '$(ProjectDir)', '$(ProjectPath)',
  '%(FullPath)', '%(Compile.FullPath)', '%(RootDir)', '%(Directory)', '%(DefiningProjectFullPath)',
  '%(Compile.Identity)', '%(Identity)', '%(ModifiedTime)',
  '%24%28MSBuildProjectDirectory%29', '$(SolutionDir)'
]) test(`relocation-dependent Compile Condition stops: ${expression}`,()=>{
  const f=fixture(roots);
  f.setProject(f.project.replace('</Project>',`<ItemGroup><Compile Remove="App.cs" Condition="'${expression}' == 'never'" /></ItemGroup></Project>`));
  const p=buildPackageClosure(f.root,f.projects).plans[0];
  assert.equal(p.status,'PACKAGE_CONTEXT_UNVERIFIED');
  assert.equal(p.reason,'REFERENCE_PATH_RELOCATION_UNPROVEN');
  assert.deepEqual(p.references,[]);
});

for (const attribute of [
  '[System.Text.RegularExpressions.GeneratedRegex("x")] public static partial System.Text.RegularExpressions.Regex Match();',
  '[Alias("x")] public static partial System.Text.RegularExpressions.Regex Match();',
  '#if NET9_0\n[System.Text.RegularExpressions.GeneratedRegex("x")] public static partial System.Text.RegularExpressions.Regex Match();\n#endif'
]) test(`pinned SDK Regex executes or conservatively stops ambiguous aliases: ${attribute.slice(0,30)}`,()=>{
  const f=fixture(roots);
  put(f.root,'App.cs',`public partial class Generated {\n${attribute}\n}`);
  put(f.root,'Aliases.cs','global using Alias = System.Text.RegularExpressions.GeneratedRegexAttribute;');
  const p=buildPackageClosure(f.root,f.projects).plans[0];
  if (attribute.startsWith('[Alias')) {
    assert.equal(p.status,'PACKAGE_CONTEXT_UNVERIFIED');
    assert.equal(p.reason,'REFERENCE_PATH_GENERATION_UNSUPPORTED');
    return;
  }
  assert.equal(p.status,'VERIFIED',p.reason);
  assert.equal(p.generatedSources.length,1);
  assert.equal(p.generatedSources[0].authority,'SDK_REGEX_GENERATOR_DRIVER');
});

test('SDK no-trigger witness remains VERIFIED and source changes invalidate it',()=>{
  const f=fixture(roots), first=buildPackageClosure(f.root,f.projects);
  assert.equal(first.plans[0].status,'VERIFIED');
  assert.equal(first.plans[0].compilerReferenceIdentity.analyzerAuthority,'PE_METADATA_GENERATOR_ABSENCE');
  put(f.root,'App.cs','public partial class Generated { [System.Text.RegularExpressions.GeneratedRegex("x")] public static partial System.Text.RegularExpressions.Regex Match(); }');
  assert.throws(()=>assertPackageClosureInputs(first));
  const next=buildPackageClosure(f.root,f.projects);
  assert.equal(next.plans[0].status,'VERIFIED',next.plans[0].reason);
  assert.equal(next.plans[0].generatedSources.length,1);
});

test('relocated Exists over a literal project suffix has an inventory equivalence witness',()=>{
  const f=fixture(roots);
  put(f.root,'Extra.cs','public class Extra {}');
  f.setProject(f.project.replace('</Project>', '<ItemGroup><Compile Remove="Extra.cs" Condition="Exists(\'$(MSBuildProjectDirectory)/App.cs\')" /></ItemGroup></Project>'));
  const p=buildPackageClosure(f.root,f.projects).plans[0];
  assert.equal(p.status,'VERIFIED',p.reason);
  assert.deepEqual(p.compileFiles,['App.cs']);
});

test('Exists text assigned to a property is not an evaluated relocation witness',()=>{
  const f=fixture(roots);
  f.setProject(f.project.replace('</Project>', '<PropertyGroup><PathText>Exists(\'$(MSBuildProjectDirectory)/App.cs\')</PathText></PropertyGroup></Project>'));
  assert.equal(buildPackageClosure(f.root,f.projects).plans[0].reason,'REFERENCE_PATH_RELOCATION_UNPROVEN');
});

test('pinned ClientModel absence contract rejects active attributes and different bytes',async()=>{
  const {inertKnownGenerators}=await import('../../packages/csharp-dotnet-adapter/src/analyzer-metadata.js');
  const types=['System.ClientModel.SourceGeneration.ModelReaderWriterContextGenerator'];
  const hash='b450ac6c864e03771b288a1b5f980acd0c615da83368fd27480939ae8994b461';
  assert.equal(inertKnownGenerators(types,[],hash),true);
  assert.equal(inertKnownGenerators(types,['ModelReaderWriterBuildableAttribute'],hash),false);
  assert.equal(inertKnownGenerators(types,[], '0'.repeat(64)),false);
  assert.equal(inertKnownGenerators(['Unknown.SourceGenerator'],[],hash),false);
});

test('a relocation-dependent project does not taint an unrelated proved project',()=>{
  const f=fixture(roots);
  f.setProject(f.project.replace('</Project>','<ItemGroup><Compile Remove="Good/**" /><Compile Remove="App.cs" Condition="\'$(ProjectDir)\' == \'never\'" /></ItemGroup></Project>'));
  const path='Good/Good.csproj';
  put(f.root,path,f.project);
  const assets=structuredClone(f.assets);
  assets.project.restore.projectPath=join(f.root,path);
  put(f.root,'Good/obj/project.assets.json',JSON.stringify(assets));
  put(f.root,'Good/Good.cs','public class Good {}');
  f.projects.set(path,readFileSync(join(f.root,path)));
  const closure=buildPackageClosure(f.root,f.projects);
  assert.equal(closure.plans.find(p=>p.project==='App.csproj').reason,'REFERENCE_PATH_RELOCATION_UNPROVEN');
  assert.equal(closure.plans.find(p=>p.project===path).status,'VERIFIED');
});

for (const value of ['$(Registry:HKEY_LOCAL_MACHINE\\SOFTWARE\\Trace@Value)', '$( registry:HKEY_CURRENT_USER\\Trace )', '%24%28Registry:HKEY_LOCAL_MACHINE\\Trace%29'])
test(`host registry expression stops: ${value}`,()=>{
  const f=fixture(roots);
  f.setProject(f.project.replace('</PropertyGroup>',`<HostValue>${value}</HostValue></PropertyGroup>`));
  const p=buildPackageClosure(f.root,f.projects).plans[0];
  assert.equal(p.status,'PACKAGE_CONTEXT_UNVERIFIED');
  assert.equal(p.reason,'REFERENCE_PATH_BUILD_UNSUPPORTED');
});

for (const placement of ['PropertyGroup','ItemGroup','Compile']) test(`absolute outside Exists stops in ${placement}`,()=>{
  const f=fixture(roots), outside=join(f.root,'..','trace-host-state.txt').replaceAll('\\','/');
  const condition=`Exists('${outside}')`;
  const fragment=placement==='PropertyGroup'?`<PropertyGroup Condition="${condition}"><Marker>true</Marker></PropertyGroup>`:
    placement==='ItemGroup'?`<ItemGroup Condition="${condition}"><Compile Remove="App.cs" /></ItemGroup>`:
    `<ItemGroup><Compile Remove="App.cs" Condition="${condition}" /></ItemGroup>`;
  f.setProject(f.project.replace('</Project>',fragment+'</Project>'));
  assert.equal(buildPackageClosure(f.root,f.projects).plans[0].reason,'REFERENCE_PATH_RELOCATION_UNPROVEN');
});

test('literal repository-relative Exists retains Compile value',()=>{
  const f=fixture(roots); put(f.root,'Extra.cs','public class Extra {}');
  f.setProject(f.project.replace('</Project>',`<ItemGroup><Compile Remove="Extra.cs" Condition="Exists('App.cs')" /></ItemGroup></Project>`));
  const p=buildPackageClosure(f.root,f.projects).plans[0];
  assert.equal(p.status,'VERIFIED',p.reason); assert.deepEqual(p.compileFiles,['App.cs']);
});

test('SDK generated source is reproduced and forged overload bytes/hash cannot bind',async()=>{
  const f=fixture(roots);
  const source='public partial class Target { [System.Text.RegularExpressions.GeneratedRegex("x")] public static partial System.Text.RegularExpressions.Regex Match(); public static void Save(object x) {} public static void Run() { Save(Match()); } }';
  put(f.root,'App.cs',source);
  const c=buildPackageClosure(f.root,f.projects), p=c.plans[0];
  assert.equal(p.status,'VERIFIED',p.reason); assert.equal(p.generatedSources.length,1);
  const plan=compilationPlan(c,'App.cs',[{path:'App.cs',content:source}]);
  const request={files:plan.files,packageClosureSha256:plan.sha256,packageTargetFramework:plan.tfm,
    projectCompilation:{root:plan.project,projects:plan.graph}};
  const model=await getSharedWorker().send('reference_model',request);
  assert.deepEqual(model.sourceErrorDiagnostics,{});
  const analyzed=await createCsharpAdapter().analyze(f.context());
  const nodes=new Map(analyzed.candidates.filter(item=>item.candidateType==='NODE').map(item=>[item.candidateKey,item]));
  const call=analyzed.candidates.find(item=>item.relationKind==='calls' && nodes.get(item.to)?.sourceAnchor?.column===source.indexOf('Save(object'));
  assert.ok(call);
  const claim={...call,endpoints:{from:nodes.get(call.from),to:nodes.get(call.to)}};
  assert.equal((await createCsharpVerifier().verifyClaim({claim},f.context())).verified,true);
  const forged=structuredClone(request), file=forged.projectCompilation.projects[0].generatedSources[0];
  file.content+='\npublic partial class Target { public static void Save(System.Text.RegularExpressions.Regex x) {} }';
  const {createHash}=await import('node:crypto');
  file.sha256=createHash('sha256').update(file.content).digest('hex');
  await assert.rejects(getSharedWorker().send('reference_model',forged),{code:'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED'});
  const missing=structuredClone(request); missing.projectCompilation.projects[0].generatedSources=[];
  await assert.rejects(getSharedWorker().send('reference_model',missing),{code:'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED'});
  const different=structuredClone(request); different.projectCompilation.projects[0].sdkRegexGenerator.sha256='0'.repeat(64);
  await assert.rejects(getSharedWorker().send('reference_model',different));
  put(f.root,'App.cs',source.replace('GeneratedRegex("x")','GeneratedRegex("[")'));
  assert.throws(()=>assertPackageClosureInputs(c));
  assert.equal(buildPackageClosure(f.root,f.projects).plans[0].reason,'REFERENCE_PATH_GENERATION_UNSUPPORTED');
  assert.equal((await createCsharpVerifier().verifyClaim({claim},f.context())).verified,false);
});

test('active unsupported SDK generator stops without pretending Regex proves it',()=>{
  const f=fixture(roots);
  put(f.root,'App.cs','[System.Text.Json.Serialization.JsonSerializable(typeof(object))] public partial class Context : System.Text.Json.Serialization.JsonSerializerContext {}');
  assert.equal(buildPackageClosure(f.root,f.projects).plans[0].reason,'REFERENCE_PATH_GENERATION_UNSUPPORTED');
});
