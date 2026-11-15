import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put, hash, zip, dlls } from './fixtures/pkg-a2.mjs';
import { assetMask, assetFlags, flattenAssetFlow, COMPILE_ASSET } from '../../packages/csharp-dotnet-adapter/src/nuget-assets.js';
import { compileAssets } from '../../packages/csharp-dotnet-adapter/src/nuget-semantics.js';
import { buildPackageClosure, assertPackageClosureInputs } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
const roots = [], asset = 'ref/net9.0/VersionedPackage.dll', placeholder = 'ref/net9.0/_._';
after(() => { disposeSharedWorker(); for (const root of roots) { assert.ok(resolve(root).startsWith(join(resolve(tmpdir()), 'trace-pkg-a2-'))); rmSync(root, { recursive: true, force: true }); } });
function install(f, id, { dependencies = '', files = [[asset, dlls[0]]], compile = files.map(([path]) => decodeURIComponent(path)), version = '1.0.0' } = {}) {
  const folder = `${id.toLowerCase()}/${version}`, pkg = join(f.root, 'packages', folder);
  const spec = Buffer.from(`<package><metadata><id>${id}</id><version>${version}</version>${dependencies ? `<dependencies>${dependencies}</dependencies>` : ''}</metadata></package>`);
  const archive = zip([[`${id}.nuspec`, spec], ...files]), sha512 = hash(archive, 'sha512', 'base64'), base = `${id.toLowerCase()}.${version}.nupkg`;
  put(pkg, base, archive); put(pkg, base + '.sha512', sha512); put(pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 }));
  for (const [path, bytes] of files) { const decoded = decodeURIComponent(path); if (!decoded.split('/').includes('..') && !decoded.includes('\\')) put(pkg, decoded, bytes); }
  f.assets.libraries[`${id}/${version}`] = { type: 'package', path: folder, sha512 };
  f.assets.targets['net9.0'][`${id}/${version}`] = { type: 'package', compile: Object.fromEntries(compile.map(path => [path, {}])) };
  f.save(); return f.assets.targets['net9.0'][`${id}/${version}`];
}
const closure = f => buildPackageClosure(f.root, f.projects);
const stop = f => assert.ok(closure(f).plans.some(plan => plan.status === 'PACKAGE_CONTEXT_UNVERIFIED'));
function chain(mask = '') {
  const f = fixture(roots);
  const target = install(f, 'Trace.Test', { files: [], dependencies: `<dependency id="Trace.Dep" version="1.0.0" ${mask} />` });
  target.dependencies = { 'Trace.Dep': '1.0.0' }; install(f, 'Trace.Dep'); f.save(); return f;
}
for (const [include, exclude, compile] of [
  [undefined, 'Build,Analyzers', true], [' Compile , runtime ', undefined, true], ['ALL', 'buildtransitive', true],
  ['Compile', 'Compile', false], ['Runtime', undefined, false], [undefined, 'cOmPiLe', false], ['None', undefined, false],
  [undefined, 'ALL', false], ['', '', true]
]) test(`nuspec include=${include} exclude=${exclude} compile=${compile}`, () => {
  assert.equal(!!(assetMask({ include, exclude }).includeFlags & COMPILE_ASSET), compile);
});
for (const [syntax, value] of [['nuspec','Compile;Runtime'], ['nuspec','Compile Runtime'], ['nuspec','Compile,Unknown'],
  ['nuspec','Compile,,Runtime'], ['project','Compile,Runtime'], ['project','compile unknown'], ['project','unknown'], ['project','compile;unknown']])
  test(`NEGATIVE unknown or unsupported separator ${syntax}: ${value}`, () => assert.throws(() => assetFlags(value, syntax)));
for (const mask of ['exclude="Build,Analyzers"', 'include=" cOmPiLe , Runtime "', 'include="all" exclude="BuildTransitive"'])
  test(`verified archive noncompile masks preserve compile closure: ${mask}`, () => { const f = chain(mask); assert.equal(closure(f).plans[0].references.filter(ref => !ref.framework).length, 1); });
for (const mask of ['exclude="Compile"', 'include="Runtime"', 'include="Compile" exclude="Compile"', 'include="None"', 'exclude="ALL"']) {
  test(`NEGATIVE excluded dependency DLL cannot survive: ${mask}`, () => stop(chain(mask)));
  test(`excluded dependency contributes only NuGet placeholder: ${mask}`, () => { const f = chain(mask); f.assets.targets['net9.0']['Trace.Dep/1.0.0'].compile = { [placeholder]: {} }; f.save(); assert.equal(closure(f).plans[0].references.filter(ref => !ref.framework).length, 0); });
}
for (const mask of ['include="Compile,Unknown"', 'exclude="Unknown"', 'include="Compile;Runtime"', 'exclude="Compile Runtime"'])
  test(`NEGATIVE hash-valid archive malformed mask stops: ${mask}`, () => stop(chain(mask)));
for (const [metadata, fields, compile] of [
  ['IncludeAssets=" compile ; runtime "', { include:'Runtime, Compile' }, [asset]],
  ['ExcludeAssets="Build;Analyzers"', { exclude:'Build, Analyzers' }, [asset]],
  ['IncludeAssets="Compile" ExcludeAssets="Compile"', { include:'Compile', exclude:'Compile' }, [placeholder]],
  ['PrivateAssets="all"', { suppressParent:'All' }, [asset]],
  ['PrivateAssets="compile"', { suppressParent:'Compile' }, [asset]]
]) test(`source project masks and assets agree: ${metadata}`, () => {
  const f = fixture(roots); f.setProject(f.project.replace('Version="1.0.0"', `Version="1.0.0" ${metadata}`));
  Object.assign(f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'], fields);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile = Object.fromEntries(compile.map(p => [p, {}])); f.save();
  assert.equal(closure(f).plans[0].references.filter(ref => !ref.framework).length, compile[0] === asset ? 1 : 0);
});
for (const metadata of ['ExcludeAssets="compile"', 'IncludeAssets="runtime"', 'IncludeAssets="compile;unknown"', 'PrivateAssets="unknown"', 'IncludeAssets="compile,runtime"'])
  test(`NEGATIVE source/asset mask disagreement or unknown value: ${metadata}`, () => { const f=fixture(roots); f.setProject(f.project.replace('Version="1.0.0"', `Version="1.0.0" ${metadata}`)); stop(f); });
test('NEGATIVE assets cannot forge include/exclude/private source authority', () => {
  for (const fields of [{include:'Runtime'}, {exclude:'Compile'}, {suppressParent:'All'}]) { const f=fixture(roots); Object.assign(f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'],fields); f.save(); stop(f); }
});
test('NEGATIVE exclusion placeholder must have the exact authoritative group', () => {
  const f=chain('exclude="Compile"'); f.assets.targets['net9.0']['Trace.Dep/1.0.0'].compile={'lib/net8.0/_._':{}}; f.save(); stop(f);
});
test('NEGATIVE compile exclusion cannot silently delete the required placeholder', () => {
  const f=chain('exclude="Compile"'); f.assets.targets['net9.0']['Trace.Dep/1.0.0'].compile={}; f.save(); stop(f);
});
test('transitive AND and diamond OR preserve an independent compile route', () => {
  const f=chain('exclude="Compile"'); f.setProject(f.project.replace('</ItemGroup>','<PackageReference Include="Trace.Other" Version="1.0.0" /></ItemGroup>'));
  f.assets.project.frameworks['net9.0'].dependencies['Trace.Other']={target:'Package',version:'1.0.0'};
  const t=install(f,'Trace.Other',{files:[],dependencies:'<dependency id="Trace.Dep" version="1.0.0" />'}); t.dependencies={'Trace.Dep':'1.0.0'}; f.save();
  assert.equal(closure(f).plans[0].references.filter(ref => !ref.framework).length,1);
  install(f,'Trace.Other',{files:[],dependencies:'<dependency id="Trace.Dep" version="1.0.0" exclude="Compile" />'}).dependencies={'Trace.Dep':'1.0.0'}; f.save(); stop(f);
});
test('direct package override defeats a transitive compile route', () => {
  const f=chain(); f.setProject(f.project.replace('</ItemGroup>','<PackageReference Include="Trace.Dep" Version="1.0.0" ExcludeAssets="compile" /></ItemGroup>'));
  f.assets.project.frameworks['net9.0'].dependencies['Trace.Dep']={target:'Package',version:'1.0.0',exclude:'Compile'}; f.save(); stop(f);
  f.assets.targets['net9.0']['Trace.Dep/1.0.0'].compile={[placeholder]:{}}; f.save(); assert.equal(closure(f).plans[0].references.filter(ref => !ref.framework).length,0);
});
test('NEGATIVE package dependency cycle stops even behind compile masks', () => {
  const f=chain('exclude="Compile"'); install(f,'Trace.Dep',{dependencies:'<dependency id="Trace.Test" version="1.0.0" />'}).dependencies={'Trace.Test':'1.0.0'}; f.save(); stop(f);
});
test('NEGATIVE unreachable forged package cannot enter compilation', () => { const f=fixture(roots); install(f,'Trace.Orphan'); stop(f); });
function projectConsumer(privateValue='compile') {
  const f=fixture(roots), depProject=f.project.replace('Version="1.0.0"','Version="1.0.0" PrivateAssets="'+privateValue+'"');
  put(f.root,'Dep/Dep.csproj',depProject); put(f.root,'Dep/Dep.cs','public class Dep { }'); f.projects.set('Dep/Dep.csproj',Buffer.from(depProject));
  const own=structuredClone(f.assets); own.project.restore.projectPath=join(f.root,'Dep/Dep.csproj'); own.project.frameworks['net9.0'].dependencies['Trace.Test'].suppressParent=privateValue;
  put(f.root,'Dep/obj/project.assets.json',JSON.stringify(own));
  f.setProject(f.project.replace('<PackageReference Include="Trace.Test" Version="1.0.0" />','<ProjectReference Include="Dep/Dep.csproj" />'));
  f.assets.project.frameworks['net9.0'].dependencies={}; f.assets.project.restore.frameworks['net9.0'].projectReferences={[join(f.root,'Dep/Dep.csproj')]:{}};
  f.assets.targets['net9.0']['Dep/1.0.0']={type:'project',framework:'net9.0',dependencies:privateValue==='all'?{}:{'Trace.Test':'1.0.0'}};
  f.assets.libraries['Dep/1.0.0']={type:'project',msbuildProject:'Dep/Dep.csproj'};
  if(privateValue==='all') {delete f.assets.targets['net9.0']['Trace.Test/1.0.0']; delete f.assets.libraries['Trace.Test/1.0.0'];}
  else f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile={[placeholder]:{}};
  f.save(); return f;
}
for (const mask of ['compile','all']) test(`PrivateAssets=${mask} keeps own compile and cuts consumer flow`,()=>{
  const f=projectConsumer(mask), c=closure(f); assert.equal(c.plans.find(p=>p.project==='Dep/Dep.csproj').references.filter(ref => !ref.framework).length,1); assert.equal(c.plans.find(p=>p.project==='App.csproj').references.filter(ref => !ref.framework).length,0);
});
test('NEGATIVE PrivateAssets compile cannot be bypassed by consumer compile assets',()=>{
  const f=projectConsumer(); f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile={[asset]:{}}; f.save(); stop(f);
});
test('NEGATIVE changed child project mask invalidates existing closure authority',()=>{
  const f=projectConsumer(), c=closure(f); put(f.root,'Dep/Dep.csproj',readFileSync(join(f.root,'Dep/Dep.csproj'),'utf8').replace('PrivateAssets="compile"','PrivateAssets="none"')); assert.throws(()=>assertPackageClosureInputs(c)); stop(f);
});
test('PrivateAssets blocks descendants as well as the directly private package',()=>{
  const nodes=new Map([['root',{dependencies:[{id:'project',includeFlags:127,privateFlags:52}]}],['project',{dependencies:[{id:'parent',includeFlags:127,privateFlags:2}]}],['parent',{dependencies:[{id:'leaf',includeFlags:127,privateFlags:0}]}],['leaf',{dependencies:[]}]]);
  const flow=flattenAssetFlow('root',nodes); assert.equal(flow.get('parent')&2,0); assert.equal(flow.get('leaf')&2,0);
});
test('URI-unescaped portable ZIP group cannot outrank compatible modern references',()=>{
  const f=fixture(roots); install(f,'Trace.Test',{files:[[asset,dlls[0]],['ref/portable-net45%2Bwin8/_._',Buffer.alloc(0)]],compile:[asset]}); assert.equal(closure(f).plans[0].references.filter(ref => !ref.framework).length,1);
});
for (const encoded of ['ref/%2E%2E/escape.dll','ref/net9.0%5Cescape.dll','ref/net9.0/%00.dll','ref/%ZZ/Bad.dll']) test(`NEGATIVE URI entry escape/malformed stops: ${encoded}`,()=>{
  const f=fixture(roots); const archive=zip([['Trace.Test.nuspec',Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')],[encoded,dlls[0]],[asset,dlls[0]]]),sha512=hash(archive,'sha512','base64');
  put(f.pkg,'trace.test.1.0.0.nupkg',archive); put(f.pkg,'trace.test.1.0.0.nupkg.sha512',sha512); put(f.pkg,'.nupkg.metadata',JSON.stringify({version:2,contentHash:sha512})); f.assets.libraries['Trace.Test/1.0.0'].sha512=sha512; f.save(); stop(f);
});
test('NEGATIVE conflicting URI-decoded archive aliases stop',()=>{
  const f=fixture(roots); install(f,'Trace.Test',{files:[[asset,dlls[0]],['ref/net9.0/%56ersionedPackage.dll',dlls[1]]],compile:[asset]}); stop(f);
});
test('known incompatible ref-only groups permit compatible lib fallback',()=>{
  const f=fixture(roots), lib='lib/netstandard2.0/VersionedPackage.dll'; install(f,'Trace.Test',{files:[['ref/xamarinios10/_._',Buffer.alloc(0)],[lib,dlls[0]]],compile:[lib]}); assert.equal(closure(f).plans[0].references[0].asset,lib);
});
test('NEGATIVE unknown framework never becomes an empty group or lib fallback',()=>{
  const f=fixture(roots), lib='lib/netstandard2.0/VersionedPackage.dll'; install(f,'Trace.Test',{files:[['ref/unknown99/_._',Buffer.alloc(0)],[lib,dlls[0]]],compile:[lib]}); stop(f);
});
test('NEGATIVE platform-incompatible ref DLL cannot replace compatible lib',()=>{
  const f=fixture(roots), ref='ref/xamarinios10/VersionedPackage.dll',lib='lib/netstandard2.0/VersionedPackage.dll'; install(f,'Trace.Test',{files:[[ref,dlls[1]],[lib,dlls[0]]],compile:[ref]}); stop(f);
});
test('Silverlight portable group is incompatible with modern .NET, never a fallback',()=>{
  const names=['ref/portable-net40+sl4+win8+wp8/Bad.dll','lib/netcoreapp2.0/_._']; assert.deepEqual(compileAssets(new Map(names.map(p=>[p,()=>Buffer.alloc(0)])),'net9.0'),['lib/netcoreapp2.0/_._']);
});
test('NEGATIVE excluded compile cannot authorize analyzer or forged verifier calls',async()=>{
  const f=fixture(roots); const before=await createCsharpAdapter().analyze(f.context()); const relation=before.candidates.find(c=>c.relationKind==='calls'); assert.ok(relation);
  const nodes=new Map(before.candidates.filter(c=>c.candidateType==='NODE').map(c=>[c.candidateKey,c]));
  f.setProject(f.project.replace('Version="1.0.0"','Version="1.0.0" ExcludeAssets="compile"'));
  f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'].exclude='Compile'; f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile={[placeholder]:{}}; f.save();
  const ctx=f.context(), analyzed=await createCsharpAdapter().analyze(ctx); assert.equal(analyzed.candidates.filter(c=>c.relationKind==='calls').length,0);
  const currentClosure=closure(f).sha256;
  const endpoint=id=>{const node=nodes.get(id);return {...node,metadata:{...node.metadata,packageClosureSha256:currentClosure}};};
  const forged={...relation,metadata:{...relation.metadata,packageClosureSha256:currentClosure},endpoints:{from:endpoint(relation.from),to:endpoint(relation.to)}};
  // Repair the current outer closure identity: rejection must still hold for
  // the excluded package's ErrorType/recovery call, independently of staleness.
  const proof=await createCsharpVerifier().verifyClaim({claim:forged},ctx); assert.equal(proof.verified,false);
});
