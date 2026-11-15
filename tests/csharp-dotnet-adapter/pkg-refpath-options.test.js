import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put, hash } from './fixtures/pkg-a2.mjs';
import { compilerOptions, compilerOptionProperties } from '../../packages/csharp-dotnet-adapter/src/compiler-options.js';
import { buildPackageClosure, compilationPlan, assertPackageClosureInputs } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';

process.env.TEMP = realpathSync.native(tmpdir());
const roots = [], sdk = locateDotnetSdk();
const scan = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? scan(join(dir,e.name)) : [join(dir,e.name)]);
after(async () => {
  await disposeSharedWorker();
  for (const root of roots) {
    assert.ok(resolve(root).startsWith(resolve(tmpdir())) && /^trace-pkg-a2-/u.test(root.split(/[\\/]/u).at(-1)));
    rmSync(root, { recursive: true, force: true });
  }
  console.log('PKG_REFPATH_OPTIONS_WRONG_CONFIRMED=0');
});

const parse = { languageVersion: '13.0', preprocessorSymbols: ['TRACE'], codePage: null };
const empty = () => ({ ...Object.fromEntries(compilerOptionProperties.map(name => [name, ''])), NoCompilerStandardLib: 'true' });
for (const name of compilerOptionProperties) test(`missing native compiler property fails closed: ${name}`, () => {
  const values = empty(); delete values[name];
  assert.throws(() => compilerOptions(values, parse, 'library'), /REFERENCE_PATH_COMPILER_OPTIONS_UNSUPPORTED/u);
});
for (const [name,value] of [['Features','strict'], ['CompilerResponseFile','options.rsp'], ['InterceptorsNamespaces','Trace'],
  ['CodeAnalysisRuleSet','Rules.ruleset'], ['CscToolPath','custom'], ['AllowUnsafeBlocks','yes'], ['Nullable','invalid'],
  ['DelaySign','true'], ['PublicSign','true'], ['RunAnalyzers','false'], ['NoCompilerStandardLib','false'],
  ['WarningLevel','-1'], ['PlatformTarget','other']]) test(`unsupported native compiler input fails closed: ${name}`, () => {
  assert.throws(() => compilerOptions({...empty(), [name]:value}, parse, 'library'), /REFERENCE_PATH_COMPILER_OPTIONS_UNSUPPORTED/u);
});

const cases = [
  ['baseline',''],
  ['unsafe','<AllowUnsafeBlocks>true</AllowUnsafeBlocks>'],
  ['checked','<CheckForOverflowUnderflow>true</CheckForOverflowUnderflow>'],
  ['combined','<AllowUnsafeBlocks>true</AllowUnsafeBlocks><CheckForOverflowUnderflow>true</CheckForOverflowUnderflow>'],
  ['unsafe-props',''],
  ['release','<Configuration>Release</Configuration>'],
  ['nullable','<Nullable>enable</Nullable>'],
  ['nullable-warnings','<Nullable>warnings</Nullable>'],
  ['nullable-annotations','<Nullable>annotations</Nullable>'],
  ['deterministic-off','<Deterministic>false</Deterministic>'],
  ['define','<DefineConstants>NATIVE_REGEX</DefineConstants>'],
  ['lang11','<LangVersion>11.0</LangVersion>'],
  ['lang10','<LangVersion>10.0</LangVersion>'],
  ['platform','<PlatformTarget>x64</PlatformTarget>'],
  ['documentation','<GenerateDocumentationFile>true</GenerateDocumentationFile><NoWarn>1591</NoWarn>'],
  ['config',''], ['additional','']
];
for (const [name,properties] of cases) test(`native MSBuild/csc generated UTF-8 bytes equal TRACE and verifier: ${name}`, { timeout: 90000 }, async () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</PropertyGroup>', properties+'</PropertyGroup>').replace('</Project>',
    (name==='additional' ? '<ItemGroup><AdditionalFiles Include="probe.txt" /></ItemGroup>' : '')+'</Project>'));
  const source='public partial class Target { [System.Text.RegularExpressions.GeneratedRegex("[a-z]+")] public static partial System.Text.RegularExpressions.Regex Match(); public static void Save(object value) {} public static void Run() { Save(Match()); } }';
  put(f.root,'App.cs',source);
  if (name==='unsafe-props') put(f.root,'Directory.Build.props','<Project><PropertyGroup><AllowUnsafeBlocks>true</AllowUnsafeBlocks></PropertyGroup></Project>');
  if (name==='config') put(f.root,'.editorconfig','root = true\n[*.cs]\nregexgenerator_enabled = false\nbuild_property.RegexGenerator_Enabled = false\n');
  if (name==='additional') put(f.root,'probe.txt','SYNTHETIC_ONLY');
  const closure = buildPackageClosure(f.root,f.projects), owner = closure.plans[0];
  assert.equal(owner.status,'VERIFIED',owner.reason);
  const receipt=spawnSync('dotnet',['msbuild','App.csproj','-t:ResolveReferences',
    '-getProperty:DefineConstants,LangVersion,AllowUnsafeBlocks,CheckForOverflowUnderflow,Nullable,Optimize,Deterministic,PlatformTarget,WarningLevel,NoWarn,GenerateDocumentationFile',
    '-getItem:ReferencePath,Analyzer,Compile,AdditionalFiles','-p:NuGetAudit=false'],
    {cwd:f.root,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:2*1024*1024});
  assert.equal(receipt.status,0,receipt.stdout+receipt.stderr);
  const native=JSON.parse(receipt.stdout), p=native.Properties;
  assert.deepEqual(native.Items.ReferencePath.map(r=>hash(readFileSync(r.FullPath))).sort(),owner.references.map(r=>r.sha256).sort());
  const generator=native.Items.Analyzer.find(r=>r.FullPath.endsWith('System.Text.RegularExpressions.Generator.dll'));
  assert.equal(hash(readFileSync(generator.FullPath)),owner.sdkRegexGenerator.sha256);
  for (const property of ['AllowUnsafeBlocks','CheckForOverflowUnderflow','Nullable','Optimize','Deterministic','PlatformTarget','WarningLevel','NoWarn','GenerateDocumentationFile'])
    assert.equal(owner.compilerReferenceIdentity.compilerOptions.properties[property],p[property].trim());
  const output=mkdtempSync(join(tmpdir(),'trace-pkg-a2-oracle-')); roots.push(output);
  const generated=join(output,'generated'); mkdirSync(generated,{recursive:true});
  // Independent oracle: derive native switches directly from native MSBuild;
  // never reuse the production options builder or its generated-source bytes.
  const switches=['-langversion:'+p.LangVersion,'-define:'+p.DefineConstants];
  for (const [prop,flag] of [['AllowUnsafeBlocks','unsafe'],['CheckForOverflowUnderflow','checked'],['Optimize','optimize'],['Deterministic','deterministic']])
    switches.push('-'+flag+(p[prop].toLowerCase()==='true'?'+':'-'));
  if (p.Nullable) switches.push('-nullable:'+p.Nullable);
  if (p.PlatformTarget) switches.push('-platform:'+p.PlatformTarget);
  if (p.WarningLevel) switches.push('-warn:'+p.WarningLevel);
  if (p.NoWarn) switches.push('-nowarn:'+p.NoWarn);
  if (p.GenerateDocumentationFile.toLowerCase()==='true') switches.push('-doc:'+join(output,'Actual.xml'));
  if (name==='config') switches.push('-analyzerconfig:'+join(f.root,'.editorconfig'));
  const actual=spawnSync('dotnet',[join(sdk.roslynDir,'csc.dll'),'-noconfig','-nostdlib+','-target:library',
    '-out:'+join(output,'Actual.dll'),'-generatedfilesout:'+generated,'-analyzer:'+generator.FullPath,
    ...switches,...native.Items.ReferencePath.map(r=>'-r:'+r.FullPath),...native.Items.AdditionalFiles.map(r=>'-additionalfile:'+r.FullPath),...native.Items.Compile.map(r=>r.FullPath)],
    {cwd:f.root,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:1024*1024});
  assert.equal(actual.status,0,actual.stdout+actual.stderr);
  const contents=scan(generated).filter(p=>p.endsWith('.cs')).map(p=>readFileSync(p,'utf8').replace(/^\uFEFF/u,''));
  assert.equal(contents.length,1);
  assert.deepEqual(Buffer.from(contents[0],'utf8'),Buffer.from(owner.generatedSources[0].content,'utf8'));
  assert.equal(hash(contents[0]),owner.generatedSources[0].sha256);
  const plan=compilationPlan(closure,'App.cs',[{path:'App.cs',content:source}]);
  assert.deepEqual(plan.graph[0].compilerOptions,owner.compilerReferenceIdentity.compilerOptions);
  const request={files:plan.files,packageClosureSha256:plan.sha256,packageTargetFramework:plan.tfm,
    projectCompilation:{root:plan.project,projects:plan.graph}};
  const substitute=structuredClone(request);
  substitute.projectCompilation.projects[0].generatedSources[0].content=contents[0];
  substitute.projectCompilation.projects[0].generatedSources[0].sha256=hash(contents[0]);
  assert.deepEqual((await getSharedWorker().send('reference_model',substitute)).sourceErrorDiagnostics,{});
  if (name==='unsafe' || name==='checked' || name==='unsafe-props') {
    const unsafe=name!=='checked';
    assert.ok(contents[0].includes(unsafe?'[SkipLocalsInit]':'unchecked'));
    const expected=unsafe?'32b9b350a6ce3cd7b2693c4c04ad641092f3be562ea69f8be79de1555a87c343':'371273b9b05829180f9f2b3759620562048c39180bcdf6fed536b27c692ed07b';
    assert.equal(hash(contents[0]),expected);
    const changed=structuredClone(request), args=changed.projectCompilation.projects[0].compilerOptions.arguments;
    args[args.indexOf(unsafe?'-unsafe+':'-checked+')]=unsafe?'-unsafe-':'-checked-';
    await assert.rejects(getSharedWorker().send('reference_model',changed),{code:'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED'});
    const missing=structuredClone(request); delete missing.projectCompilation.projects[0].compilerOptions;
    await assert.rejects(getSharedWorker().send('reference_model',missing),{code:'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED'});
    const analyzed=await createCsharpAdapter().analyze(f.context());
    const nodes=new Map(analyzed.candidates.filter(n=>n.candidateType==='NODE').map(n=>[n.candidateKey,n]));
    const call=analyzed.candidates.find(c=>c.relationKind==='calls' && nodes.get(c.to)?.sourceAnchor?.column===source.indexOf('Save(object'));
    assert.ok(call); const claim={...call,endpoints:{from:nodes.get(call.from),to:nodes.get(call.to)}};
    assert.equal((await createCsharpVerifier().verifyClaim({claim},f.context())).verified,true);
    if (name==='unsafe-props') put(f.root,'Directory.Build.props','<Project><PropertyGroup><AllowUnsafeBlocks>false</AllowUnsafeBlocks></PropertyGroup></Project>');
    else f.setProject(f.project);
    assert.throws(()=>assertPackageClosureInputs(closure));
    const fresh=buildPackageClosure(f.root,f.projects);
    assert.notEqual(fresh.sha256,closure.sha256);
    assert.equal((await createCsharpVerifier().verifyClaim({claim},f.context())).verified,false);
  }
  console.log(JSON.stringify({case:name,nativeExit:0,traceSha256:owner.generatedSources[0].sha256,cscSha256:hash(contents[0]),actualGeneratedSourceAccepted:true,wrongConfirmed:0}));
});

for (const [name,value] of [['Features','strict'],['CompilerResponseFile','options.rsp'],['InterceptorsNamespaces','Trace']])
  test(`populated unmodelled compiler option stops only affected project: ${name}`, () => {
    const f=fixture(roots);
    put(f.root,'Bad/Bad.csproj',f.project.replace('</PropertyGroup>',`<${name}>${value}</${name}></PropertyGroup>`));
    put(f.root,'Bad/Bad.cs','public partial class Target { [System.Text.RegularExpressions.GeneratedRegex("x")] public static partial System.Text.RegularExpressions.Regex Match(); }');
    const badAssets=structuredClone(f.assets); badAssets.project.restore.projectPath=join(f.root,'Bad/Bad.csproj');
    put(f.root,'Bad/obj/project.assets.json',JSON.stringify(badAssets));
    f.projects.set('Bad/Bad.csproj',readFileSync(join(f.root,'Bad/Bad.csproj')));
    put(f.root,'Good/Good.csproj',f.project); put(f.root,'Good/Good.cs','public class Good {}');
    const assets=structuredClone(f.assets); assets.project.restore.projectPath=join(f.root,'Good/Good.csproj');
    put(f.root,'Good/obj/project.assets.json',JSON.stringify(assets));
    f.projects.set('Good/Good.csproj',readFileSync(join(f.root,'Good/Good.csproj')));
    f.setProject(f.project.replace('</Project>','<ItemGroup><Compile Remove="Good/**;Bad/**" /></ItemGroup></Project>'));
    const closure=buildPackageClosure(f.root,f.projects), bad=closure.plans.find(p=>p.project==='Bad/Bad.csproj');
    assert.equal(bad.status,'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(bad.reason,'REFERENCE_PATH_COMPILER_OPTIONS_UNSUPPORTED');
    assert.equal(closure.plans.find(p=>p.project==='Good/Good.csproj').status,'VERIFIED');
    assert.ok(compilationPlan(closure,'Good/Good.cs',[{path:'Good/Good.cs',content:'public class Good {}'}]));
  });
