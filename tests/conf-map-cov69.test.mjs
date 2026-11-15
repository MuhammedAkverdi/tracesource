import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildReferencePacks } from '../scripts/build-reference-packs.mjs';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { packageFixture, packageInput } from './fixtures/conf-map-cov57.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'trace-cov69-'));
const sourceRoot = join(temp,'source');
mkdirSync(sourceRoot);
after(() => rmSync(temp, { recursive:true, force:true }));
const { packRoot, manifest } = buildReferencePacks({
  src:fileURLToPath(new URL('../../reference-packs-src/', import.meta.url)), out:join(temp,'packs')
});
const toolchain = locateDotnetSdk();
const sets = () => confidenceReferenceSets(toolchain, [], packRoot);
const input = {id:'R56',page:'/api/r56',selector:'GET /api/r56',interaction:'http'};
function fixture(tfm) {
  return new Map([
    ['Web/Web.csproj',`<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework></PropertyGroup></Project>`],
    ['Web/Controller.cs',`using Microsoft.AspNetCore.Mvc;
namespace R56;
[ApiController][Route("api/r56")] public class R56Controller : ControllerBase {
 [HttpGet] public IActionResult Get() => Ok("ok");
}`]
  ]);
}
function subset(name, keep) {
  const root = join(temp,name), packages = manifest.packages.filter(keep);
  mkdirSync(root,{recursive:true});
  for (const p of packages) cpSync(join(packRoot,p.id,p.version),join(root,p.id,p.version),{recursive:true});
  writeFileSync(join(root,'MANIFEST.json'),JSON.stringify({...manifest,packages}));
  return root;
}
function mapped(tfm, referencePacksRoot) {
  const sources = fixture(tfm);
  const metadata = discoverConfMapMetadata(sourceRoot,sources,{referencePacksRoot});
  let catalog;
  const result = createConfidenceMapper(sources,{semantic:true,metadata,onCatalog:c=>{catalog=c;}})(input);
  return {catalog,result,metadata};
}

function zip(entries) {
  const locals = [], central = []; let offset = 0;
  for (const [name, value] of entries) {
    const data = Buffer.from(value), filename = Buffer.from(name);
    const local = Buffer.alloc(30), directory = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4);
    local.writeUInt32LE(data.length,18); local.writeUInt32LE(data.length,22); local.writeUInt16LE(filename.length,26);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20,4); directory.writeUInt16LE(20,6);
    directory.writeUInt32LE(data.length,20); directory.writeUInt32LE(data.length,24); directory.writeUInt16LE(filename.length,28);
    directory.writeUInt32LE(offset,42);
    locals.push(local,filename,data); central.push(directory,filename); offset += local.length+filename.length+data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(directory.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,directory,end]);
}

test('R56: cov63 sanitizer regression excludes generic net5 assets, scripts, build hooks and analyzers', () => {
  const src = join(temp,'sanitizer-src'); mkdirSync(src);
  const dll = readFileSync(join(toolchain.facadeDir,'System.Runtime.dll'));
  writeFileSync(join(src,'r56.sanitize.1.0.0.nupkg'),zip([
    ['r56.sanitize.nuspec','<package><metadata><id>r56.sanitize</id><version>1.0.0</version><license type="expression">MIT</license></metadata></package>'],
    ['LICENSE.txt','MIT'],['lib/net8.0/r56.sanitize.dll',dll],
    ['lib/net461/r56.sanitize.dll',dll],['lib/net5.0/r56.sanitize.dll',dll],['ref/net5.0/r56.sanitize.dll',dll],
    ['tools/install.ps1','Write-Host "never execute"'],['build/r56.sanitize.targets','<Project/>'],
    ['buildTransitive/r56.sanitize.props','<Project/>'],['analyzers/dotnet/cs/analyzer.dll',dll],['content/web.config','<xml/>']
  ]));
  const {manifest:clean} = buildReferencePacks({src,out:join(temp,'sanitizer-out')});
  assert.equal(clean.packageCount,1);
  assert.deepEqual(clean.packages[0].tfms,['net8.0']);
  assert.deepEqual(clean.packages[0].files.map(f=>f.path),[
    'r56.sanitize/1.0.0/LICENSE.txt','r56.sanitize/1.0.0/lib/net8.0/r56.sanitize.dll','r56.sanitize/1.0.0/r56.sanitize.nuspec'
  ]);
});

test('R56: builder preserves real net5/6/7/8 compile contracts and ASP.NET pairs', () => {
  const actual = sets();
  for (const tfm of ['net5.0','net6.0','net7.0','net8.0']) {
    const set = actual.find(r=>r.framework===tfm);
    assert.ok(set,tfm);
    assert.equal(set.source,'TARGET_FRAMEWORK_REFERENCE_PACK');
    assert.ok(set.references.some(p=>p.endsWith('System.Runtime.dll')));
    assert.ok(set.aspNetReferences.some(p=>p.endsWith('Microsoft.AspNetCore.Mvc.Core.dll')));
    assert.ok([...set.references,...set.aspNetReferences].every(p=>p.includes(tfm)));
  }
  assert.deepEqual(sets(),actual);
});

test('R56: installed exact TFM takes priority, even over a higher bundled patch', () => {
  const installed = join(temp,'installed');
  const dir = join(installed,'packs','Microsoft.NETCore.App.Ref','6.0.0','ref','net6.0');
  mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'System.Runtime.dll'),'installed compile contract');
  const aspDir = join(installed,'packs','Microsoft.AspNetCore.App.Ref','6.0.0','ref','net6.0');
  mkdirSync(aspDir,{recursive:true}); writeFileSync(join(aspDir,'Microsoft.AspNetCore.Mvc.Core.dll'),'installed ASP.NET contract');
  const actual = confidenceReferenceSets(toolchain,[installed],packRoot);
  assert.deepEqual(actual.find(r=>r.framework==='net6.0').references,[join(dir,'System.Runtime.dll')]);
  assert.equal(actual.find(r=>r.framework==='net6.0').source,undefined);
  rmSync(aspDir,{recursive:true});
  const supplemented = confidenceReferenceSets(toolchain,[installed],packRoot).find(r=>r.framework==='net6.0');
  assert.deepEqual(supplemented.references,[join(dir,'System.Runtime.dll')]);
  assert.ok(supplemented.aspNetReferences.some(p=>p.includes(packRoot)));
  assert.equal(supplemented.source,'TARGET_FRAMEWORK_REFERENCE_PACK');
});

test('R56: net5/6/7/8 Web projects use exact references with no substitution cap', () => {
  for (const tfm of ['net5.0','net6.0','net7.0','net8.0']) {
    const {catalog,result,metadata} = mapped(tfm,packRoot);
    assert.equal(catalog.semanticProjects[0].status,'AVAILABLE',tfm);
    assert.equal(catalog.semanticProjects[0].errors,0,tfm);
    const installed = confidenceReferenceSets(toolchain).some(r=>r.framework===tfm);
    assert.equal(catalog.semanticProjects[0].referenceSource,installed?undefined:'TARGET_FRAMEWORK_REFERENCE_PACK');
    assert.ok(result.chainConfidence>=.9,tfm);
    assert.ok(result.links.every(l=>!l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED')));
    assert.equal(JSON.stringify(metadata).includes(packRoot),false);
  }
});

test('R56: corrupt or missing MANIFEST keeps substituted provenance without raising baseline confidence', () => {
  const corrupt = subset('corrupt',p=>p.id==='microsoft.netcore.app.ref'&&p.version.startsWith('6.'));
  const dll = join(corrupt,'microsoft.netcore.app.ref','6.0.36','ref','net6.0','System.Runtime.dll');
  writeFileSync(dll,'corrupt');
  assert.deepEqual(confidenceReferenceSets(toolchain,[],corrupt),[]);
  const old = mapped('net6.0',null).result;
  const {catalog,result:next} = mapped('net6.0',corrupt);
  assert.deepEqual(next,old);
  assert.equal(catalog.semanticProjects[0].status,'TARGET_FRAMEWORK_SUBSTITUTED');
  assert.equal(catalog.semanticProjects[0].referenceSource,undefined);
  assert.ok(next.links.some(l=>l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED')));
  assert.ok(next.links.every(l=>!l.reasons.includes('TARGET_FRAMEWORK_REFERENCE_PACK')));
  rmSync(join(corrupt,'MANIFEST.json'));
  assert.deepEqual(confidenceReferenceSets(toolchain,[],corrupt),[]);
  assert.ok(next.chainConfidence<=old.chainConfidence,'invalid packs must not raise fallback baseline confidence');
});

test('R56: net6-only pack cannot satisfy net5 or raise baseline confidence', () => {
  const only6 = subset('only6',p=>p.id==='microsoft.netcore.app.ref'&&p.version.startsWith('6.'));
  const old5 = mapped('net5.0',null).result;
  const {catalog,result:next5} = mapped('net5.0',only6);
  assert.deepEqual(next5,old5);
  assert.equal(catalog.semanticProjects[0].status,'TARGET_FRAMEWORK_SUBSTITUTED');
  assert.equal(catalog.semanticProjects[0].referenceSource,undefined);
  assert.ok(next5.links.some(l=>l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED')));
  assert.ok(next5.links.every(l=>!l.reasons.includes('TARGET_FRAMEWORK_REFERENCE_PACK')));
  assert.ok(next5.chainConfidence<=old5.chainConfidence,'a different TFM must not raise fallback baseline confidence');
});

test('R56: netstandard keeps existing behavior and net9 uses installed references', () => {
  assert.deepEqual(mapped('netstandard2.0',packRoot).result,mapped('netstandard2.0',null).result);
  assert.deepEqual(mapped('net9.0',packRoot).result,mapped('net9.0',null).result);
  assert.equal(mapped('net9.0',packRoot).catalog.semanticProjects[0].referenceSource,undefined);
});

test('R56: conditional package references and multi-target selection stay unchanged for each consumer TFM', () => {
  for (const tfm of ['net6.0','net7.0','net8.0']) {
    const sources = fixture(tfm);
    sources.set('Web/Web.csproj',sources.get('Web/Web.csproj').replace('</Project>','<ItemGroup><ProjectReference Include="../Library/Library.csproj"/></ItemGroup></Project>'));
    sources.set('Library/Library.csproj',`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net6.0;net7.0;net8.0</TargetFrameworks></PropertyGroup>
<ItemGroup Condition="'$(TargetFramework)' == 'net6.0'"><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="6.0.36"/></ItemGroup>
<ItemGroup Condition="'$(TargetFramework)' == 'net7.0'"><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="7.0.20"/></ItemGroup>
<ItemGroup Condition="'$(TargetFramework)' == 'net8.0'"><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="8.0.33"/></ItemGroup></Project>`);
    sources.set('Library/Type.cs','namespace R56; public class Marker { public string Read() => "ok"; }');
    const old = buildConfidenceCatalog(sources,{semantic:true});
    const next = buildConfidenceCatalog(sources,{semantic:true,referencePacksRoot:packRoot});
    assert.deepEqual(next.semanticProjects.map(p=>[p.file,p.targetFramework]),old.semanticProjects.map(p=>[p.file,p.targetFramework]));
    const consumer = next.semanticProjects.find(p=>p.file==='Web/Web.csproj');
    const reference = consumer.projectReferences.find(p=>p.file==='Library/Library.csproj');
    assert.equal(reference.targetFramework,tfm);
    assert.ok(reference.evaluatedXml.includes(`Version="${{'net6.0':'6.0.36','net7.0':'7.0.20','net8.0':'8.0.33'}[tfm]}"`));
    assert.equal(reference.evaluatedXml.includes(`Version="${tfm==='net6.0'?'7.0.20':'6.0.36'}"`),false);
    assert.ok(!JSON.stringify(next.semanticProjects).includes('TARGET_FRAMEWORK_SUBSTITUTED'));
  }
});

test('R56: same-process root changes do not reuse cached bundled contracts', () => {
  assert.equal(mapped('net6.0',packRoot).catalog.semanticProjects[0].status,'AVAILABLE');
  assert.equal(mapped('net6.0',null).catalog.semanticProjects[0].status,'TARGET_FRAMEWORK_SUBSTITUTED');
  assert.equal(mapped('net6.0',packRoot).catalog.semanticProjects[0].status,'AVAILABLE');
});

test('R56: newer package binaries cannot lower old scores or change existing topology', () => {
  const sources = packageFixture('net6.0','8.0.11');
  const options = {referencePacksRoot:packRoot,requireReferencePacksManifest:true};
  const originalMetadata = discoverConfMapMetadata(sourceRoot,sources,options);
  Object.defineProperty(originalMetadata,'targetFrameworkReferencePacksRoot',{value:null});
  if (originalMetadata.r49Baseline) Object.defineProperty(originalMetadata.r49Baseline,'targetFrameworkReferencePacksRoot',{value:null});
  const old = createConfidenceMapper(sources,{semantic:true,metadata:originalMetadata})(packageInput);
  const next = createConfidenceMapper(sources,{semantic:true,metadata:discoverConfMapMetadata(sourceRoot,sources,options)})(packageInput);
  const shape = r => r.links.map(({confidence,reasons,...anchor})=>anchor);
  assert.deepEqual(shape(next),shape(old));
  assert.ok(next.chainConfidence>=old.chainConfidence);
  assert.ok(old.links.every((l,i)=>next.links[i].confidence>=l.confidence));
  assert.ok(next.links.every(l=>!l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED')));
});

test('R56: real CLI summaries expose only source code, deterministic with worker enabled/disabled', () => {
  const root = join(temp,'repo'); mkdirSync(root,{recursive:true});
  for (const [file,text] of fixture('net6.0')) { mkdirSync(join(root,file,'..'),{recursive:true}); writeFileSync(join(root,file),text); }
  const cases = join(temp,'cases.json'); writeFileSync(cases,JSON.stringify([input]));
  const options = {repo:root,cases,referencePacks:packRoot};
  const a = join(temp,'out-a'), b = join(temp,'out-b'), c = join(temp,'out-c');
  const summary = traceConfMap({...options,out:a});
  traceConfMap({...options,out:b});
  assert.deepEqual(summary.sourceWarnings.filter(w=>w.code==='TARGET_FRAMEWORK_REFERENCE_PACK'),[{code:'TARGET_FRAMEWORK_REFERENCE_PACK'}]);
  assert.equal(JSON.stringify(summary).includes(packRoot),false);
  execFileSync(process.execPath,['scripts/conf-map.mjs','--repo',root,'--cases',cases,'--reference-packs',packRoot,'--out',c],{
    cwd:repoRoot,env:{...process.env,TRACE_ENGINE_WORKER:'0'},timeout:900000,stdio:'pipe'
  });
  for (const file of readdirSync(a)) {
    assert.deepEqual(readFileSync(join(a,file)),readFileSync(join(b,file)),file);
    assert.deepEqual(readFileSync(join(a,file)),readFileSync(join(c,file)),file);
  }
});
