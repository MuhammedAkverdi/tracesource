import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put, hash, zip, dlls } from './pkg-a2.mjs';
import { buildPackageClosure } from '../../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../../packages/csharp-dotnet-adapter/src/index.js';
import { locateDotnetSdk } from '../../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { disposeSharedWorker } from '../../../packages/csharp-dotnet-adapter/src/worker.js';

const roots = [], sdk = locateDotnetSdk();
const aliasMode=process.argv.includes('--alias');
const clientModelMode=process.argv.includes('--client-model');
const diagnosticMode=aliasMode||process.argv.includes('--diagnostic')||clientModelMode;
const incrementalMode=process.argv.includes('--incremental');
if(!aliasMode) process.env.TEMP=realpathSync.native(tmpdir());
const run = (cwd, args) => {
  const r = spawnSync('dotnet', args, {cwd, encoding:'utf8', windowsHide:true, timeout:60000, maxBuffer:8*1024*1024,
    env:{...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE:'1'}});
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
  return r.stdout;
};
try {
  const tool = mkdtempSync(join(tmpdir(),'trace-b1-generator-')); roots.push(tool);
  // Build only the synthetic generator using installed local csc; no restore.
  const generatorSource = `using Microsoft.CodeAnalysis; using Microsoft.CodeAnalysis.Text; using System.Text;
[Generator] public class ExtraOverload : ISourceGenerator {
 public void Initialize(GeneratorInitializationContext c) {}
 public void Execute(GeneratorExecutionContext c) {
  c.AddSource("Extra.g.cs", SourceText.From("public partial class Target { public static string Save(int value) => \\"GENERATED\\"; }", Encoding.UTF8));
 }
}`.replaceAll('\\\\"', '\\"');
  const diagnosticSource='using Microsoft.CodeAnalysis; using Microsoft.CodeAnalysis.Diagnostics; using System.Collections.Immutable; [DiagnosticAnalyzer(LanguageNames.CSharp)] public class EmptyAnalyzer : DiagnosticAnalyzer { public override ImmutableArray<DiagnosticDescriptor> SupportedDiagnostics => ImmutableArray<DiagnosticDescriptor>.Empty; public override void Initialize(AnalysisContext c) {} }';
  const incrementalSource=`using Microsoft.CodeAnalysis; [Generator] public class ExtraOverload : IIncrementalGenerator { public void Initialize(IncrementalGeneratorInitializationContext c) { c.RegisterPostInitializationOutput(p => p.AddSource("Extra.g.cs", "public partial class Target { public static string Save(int value) => \\"GENERATED\\"; }")); } }`.replaceAll('\\\\"', '\\"');
  put(tool,'Generator.cs',diagnosticMode?diagnosticSource:incrementalMode?incrementalSource:generatorSource);
  const framework = readdirSync(sdk.facadeDir).filter(f=>f.endsWith('.dll')).map(f=>`-r:${join(sdk.facadeDir,f)}`);
  run(tool,[join(sdk.roslynDir,'csc.dll'),'-noconfig','-nostdlib+','-target:library',`-out:${join(tool,'Generator.dll')}`,...framework,
    `-r:${join(sdk.roslynDir,'Microsoft.CodeAnalysis.dll')}`,`-r:${join(sdk.roslynDir,'Microsoft.CodeAnalysis.CSharp.dll')}`,join(tool,'Generator.cs')]);
  const clientModelGenerator=join(process.env.USERPROFILE,'.nuget/packages/system.clientmodel/1.6.1/analyzers/dotnet/cs/System.ClientModel.SourceGeneration.dll');
  const f=fixture(roots), analyzerAsset='analyzers/dotnet/cs/Generator.dll', generatorBytes=readFileSync(clientModelMode?clientModelGenerator:join(tool,'Generator.dll'));
  if(clientModelMode) assert.equal(hash(generatorBytes),'b450ac6c864e03771b288a1b5f980acd0c615da83368fd27480939ae8994b461');
  const archive=zip([['Trace.Test.nuspec',Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')],
    [f.asset,dlls[0]],['ref/net8.0/VersionedPackage.dll',dlls[1]],['lib/net9.0/VersionedPackage.dll',dlls[1]],[analyzerAsset,generatorBytes]]);
  const sha512=hash(archive,'sha512','base64');
  f.setProject(f.project.replace('</PropertyGroup>','<OutputType>Exe</OutputType></PropertyGroup>'));
  const source='public partial class Target { public static string Save(object value) => "SOURCE"; } public class Caller { public string Run() => Target.Save(1); } public class Program { public static void Main() { System.Console.WriteLine(new Caller().Run()); } }';
  put(f.root,'App.cs',source);
  let seed;
  if (!diagnosticMode) {
    const before=await createCsharpAdapter().analyze(f.context());
    const nodes=new Map(before.candidates.filter(n=>n.candidateType==='NODE').map(n=>[n.candidateKey,n]));
    const call=before.candidates.find(c=>c.relationKind==='calls' && nodes.get(c.to)?.sourceAnchor?.column===source.indexOf('Save(object'));
    assert.ok(call,'source-only baseline must prove Save(object)');
    seed={...call,endpoints:{from:nodes.get(call.from),to:nodes.get(call.to)}};
    assert.equal((await createCsharpVerifier().verifyClaim({claim:seed},f.context())).verified,true);
  }
  put(f.pkg,'trace.test.1.0.0.nupkg',archive); put(f.pkg,'trace.test.1.0.0.nupkg.sha512',sha512);
  put(f.pkg,'.nupkg.metadata',JSON.stringify({version:2,contentHash:sha512})); put(f.pkg,analyzerAsset,generatorBytes);
  f.assets.libraries['Trace.Test/1.0.0'].sha512=sha512; f.assets.libraries['Trace.Test/1.0.0'].files.push(analyzerAsset); f.save();
  const closure=buildPackageClosure(f.root,f.projects), p=closure.plans[0];
  console.log(JSON.stringify({case:'generator-context',status:p.status,reason:p.reason,analyzerCount:p.compilerReferenceIdentity?.analyzers.length,compileFiles:p.compileFiles}));
  const actualItems=JSON.parse(run(f.root,['msbuild',join(f.root,'App.csproj'),'-t:ResolveReferences','-getItem:Analyzer,ReferencePath','-p:NuGetAudit=false']));
  const synthetic=actualItems.Items.Analyzer.filter(i=>basename(i.FullPath)==='Generator.dll');
  console.log(JSON.stringify({case:'generator-items',count:synthetic.length,allPhysicallySame:synthetic.every(i=>realpathSync.native(i.FullPath)===realpathSync.native(join(f.pkg,analyzerAsset))),allLexicallySame:synthetic.every(i=>i.FullPath===join(f.pkg,analyzerAsset))}));
  if(diagnosticMode) assert.equal(p.status,'VERIFIED',p.reason);
  else { assert.equal(p.status,'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason,'REFERENCE_PATH_GENERATION_UNSUPPORTED'); }
  const output=join(tool,'Actual.dll');
  run(tool,[join(sdk.roslynDir,'csc.dll'),'-noconfig','-nostdlib+','-target:exe',`-out:${output}`,
    ...actualItems.Items.ReferencePath.map(r=>`-r:${r.FullPath}`),`-analyzer:${join(f.pkg,analyzerAsset)}`,join(f.root,'App.cs')]);
  put(tool,'Actual.runtimeconfig.json',JSON.stringify({runtimeOptions:{tfm:'net9.0',framework:{name:'Microsoft.NETCore.App',version:'9.0.0'}}}));
  const runtime=run(tool,[output]).trim(); assert.equal(runtime,diagnosticMode?'SOURCE':'GENERATED');
  if(!diagnosticMode) {
    const result=await createCsharpAdapter().analyze(f.context());
    assert.equal(result.candidates.filter(c=>c.relationKind==='calls').length,0);
    const claim={...seed,metadata:{...seed.metadata,packageClosureSha256:closure.sha256}};
    const verified=await createCsharpVerifier().verifyClaim({claim},f.context());
    assert.equal(verified.verified,false);
    console.log(JSON.stringify({case:incrementalMode?'incremental-overload':'generator-overload',actualCscExit:0,actualRuntime:runtime,status:p.status,reason:p.reason,verified:verified.verified,wrongConfirmed:Number(verified.verified)}));
  } else {
  const result=await createCsharpAdapter().analyze(f.context());
  const nodes=new Map(result.candidates.filter(n=>n.candidateType==='NODE').map(n=>[n.candidateKey,n]));
  const call=result.candidates.find(c=>c.relationKind==='calls' && nodes.get(c.to)?.sourceAnchor?.column===source.indexOf('Save(object'));
  assert.ok(call,'expected source Save(object) candidate');
  const claim={...call,endpoints:{from:nodes.get(call.from),to:nodes.get(call.to)}};
  const verified=await createCsharpVerifier().verifyClaim({claim},f.context());
  console.log(JSON.stringify({case:clientModelMode?'client-model-absence-value':aliasMode?'analyzer-alias-value':'analyzer-canonical-value',actualCscExit:0,actualRuntime:runtime,traceTarget:'Save(object)',actualTarget:'Save(object)',sourceTargetColumn:claim.endpoints.to.sourceAnchor.column,verified:verified.verified,wrongConfirmed:0}));
  assert.equal(verified.verified,true);
  }
} finally {
  disposeSharedWorker();
  for(const root of roots){assert.ok(resolve(root).startsWith(resolve(tmpdir())) && /^trace-(?:b1-generator|pkg-a2)-/.test(basename(root)));rmSync(root,{recursive:true,force:true});}
}
