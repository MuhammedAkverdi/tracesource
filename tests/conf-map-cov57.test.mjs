import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { localPackageVersions } from '../packages/cli/src/conf-map-package-versions.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { efContract, packageFixture, packageInput } from './fixtures/conf-map-cov57.mjs';

const temp = mkdtempSync(join(tmpdir(),'trace-cov57-fixture-'));
const root = join(temp,'source'); mkdirSync(root);
let efImage, validatorImage;
test.before(() => {
  const tc = locateDotnetSdk();
  const tool = compileWithDotnetSdk(fileURLToPath(new URL('./fixtures/Cov57MetadataCompiler.cs',import.meta.url)));
  const net8 = confidenceReferenceSets(tc).find(r=>r.framework==='net8.0');
  const references = net8 ? [...net8.references,...net8.aspNetReferences] : [tc.facadeDir,tc.aspNetCoreReferenceDir].filter(Boolean).flatMap(d=>readdirSync(d).filter(n=>n.endsWith('.dll')).map(n=>join(d,n)));
  const emit = (name,source) => Buffer.from(execFileSync(tool.executable,[],{input:JSON.stringify({name,source,references}),encoding:'utf8',windowsHide:true,timeout:120000}),'base64');
  efImage = emit('Microsoft.EntityFrameworkCore',efContract);
  validatorImage = emit('FluentValidation','namespace FluentValidation { public abstract class AbstractValidator<T> {} }');
});
function cache(versions=['8.0.12'], { packs=false, missingCore=false }={}) {
  const dir=mkdtempSync(join(temp,packs?'packs-':'cache-'));
  const put=(id,v,image=null,deps='')=>{
    const folder=join(dir,id.toLowerCase(),v); mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,id.toLowerCase()+'.nuspec'),`<package><metadata><id>${id}</id><version>${v}</version><dependencies>${deps}</dependencies></metadata></package>`);
    if(image){mkdirSync(join(folder,'lib','net8.0'),{recursive:true});writeFileSync(join(folder,'lib','net8.0',id+'.dll'),image);}
  };
  for(const v of versions){
    put('Microsoft.EntityFrameworkCore.Sqlite',v,null,`<dependency id="Microsoft.EntityFrameworkCore.Relational" version="${v}"/>`);
    put('Microsoft.EntityFrameworkCore.Relational',v,null,`<dependency id="Microsoft.EntityFrameworkCore" version="${v}"/>`);
    if(!missingCore)put('Microsoft.EntityFrameworkCore',v,efImage);
  }
  put('FluentValidation','11.11.1',validatorImage);
  return dir;
}
function metadata(s,dir,options={}) {
  const previous=process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES=dir;
  try{return discoverConfMapMetadata(root,s,options);}finally{if(previous===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=previous;}
}
function run(s,dir,options={}) {
  const meta=metadata(s,dir,options);let catalog;
  const result=createConfidenceMapper(s,{semantic:true,metadata:meta,onCatalog:c=>catalog=c})(packageInput);
  return {meta,catalog,result};
}
const shape = r => r.links.map(({confidence,reasons,...l})=>l);
function monotonic(old,next){assert.deepEqual(shape(next),shape(old));old.links.forEach((l,i)=>assert.ok(next.links[i].confidence>=l.confidence,JSON.stringify([l,next.links[i]])));}
for(const tfm of ['net6.0','net7.0','net8.0'])test('R49 local same-major closure reaches data chain: '+tfm,()=>{
  const s=packageFixture(tfm),dir=cache();const {meta,result}=run(s,dir);
  assert.ok(meta.warnings.some(w=>w.code==='PACKAGE_VERSION_SUBSTITUTED'&&w.reference==='Microsoft.EntityFrameworkCore.Sqlite'&&w.selected==='8.0.12'));
  for(const kind of ['SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE']){
    const links=result.links.filter(l=>l.kind===kind);assert.ok(links.length,kind+JSON.stringify(result.links));
    assert.ok(links.every(l=>l.confidence>=.90&&l.confidence<=.92&&l.reasons.includes('PACKAGE_VERSION_SUBSTITUTED')),kind+JSON.stringify(links));
  }
  monotonic(run(s,dir,{disablePackageVersionSubstitution:true}).result,result);
});
test('R49 deterministic selection prefers >= within major then <=; nearest major prefers upward ties',()=>{
 const dir=cache(['8.0.9','8.0.13','8.0.12','7.9.0','9.0.1']);
 const versions=v=>localPackageVersions([dir],'Microsoft.EntityFrameworkCore.Sqlite',v,p=>readFileSync(p,'utf8')).map(c=>c.version);
 assert.deepEqual(versions('8.0.11'),['8.0.12','8.0.13','8.0.9','9.0.1','7.9.0']);
 assert.equal(versions('8.0.14')[0],'8.0.13');assert.equal(versions('6.0.0')[0],'7.9.0');
 assert.deepEqual(versions('8.0.11'),versions('8.0.11'));
 const adjacent=cache(['7.0.1','9.0.1']);
 assert.equal(localPackageVersions([adjacent],'Microsoft.EntityFrameworkCore.Sqlite','8.0.11',p=>readFileSync(p,'utf8'))[0].version,'9.0.1');
});
test('R49 unavailable API is local and fail-closed',()=>{
 const dir=cache(),s=packageFixture();s.set('Domain/Data.cs',s.get('Domain/Data.cs').replace('_db.Set<T>().ToListAsync()','_db.Set<T>().MissingApiAsync()'));
 const {result,catalog}=run(s,dir);assert.ok(result.links.some(l=>['REPOSITORY','DBSET','TABLE'].includes(l.kind)&&l.confidence<.90),JSON.stringify(result.links));
 assert.ok(catalog.semanticProjects.some(p=>p.codes.includes('CS1061')));
 const unaffected=catalog.types.find(t=>t.name==='Unrelated').methods.find(m=>m.name==='Read');assert.equal(unaffected.semantic.status,'RESOLVED');
 assert.ok(!catalog.semanticProjects.flatMap(p=>p.packageBindings||[]).some(b=>b.file==='Domain/Data.cs'&&b.line<=unaffected.line&&b.endLine>=unaffected.line));
});
test('R49 absent package and exact package remain byte-identical with selection disabled',()=>{
 for(const versions of [[],['8.0.11']]){
  const dir=cache(versions),s=packageFixture();s.set('Domain/Domain.csproj',s.get('Domain/Domain.csproj').replace('11.11.0','11.11.1'));
  assert.deepEqual(run(s,dir).result,run(s,dir,{disablePackageVersionSubstitution:true}).result);
  assert.deepEqual(metadata(s,dir),metadata(s,dir,{disablePackageVersionSubstitution:true}));
  assert.deepEqual(metadata(s,dir,{referencePacksRoot:root}),metadata(s,dir,{referencePacksRoot:null}));
 }
});
test('R49 source shadow cannot authorize substitution',()=>{
 const s=packageFixture(),dir=cache();s.set('Domain/Shadow.cs','namespace Microsoft.EntityFrameworkCore { public class DbContext {} }');
 const {meta,result}=run(s,dir);assert.ok(!meta.semanticBinaries.some(b=>b.evidence==='PACKAGE_VERSION_SUBSTITUTED'));assert.ok(result.chainConfidence<.9);
});
test('R49 foreign major stays below .90',()=>{
 const {result,meta}=run(packageFixture(),cache(['9.0.1']));
 assert.ok(meta.warnings.some(w=>w.majorSubstituted));
 const links=result.links.filter(l=>['SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE'].includes(l.kind));
 assert.ok(links.length);assert.ok(links.every(l=>l.confidence<=.88),JSON.stringify(links));
 assert.ok(links.some(l=>l.reasons.includes('PACKAGE_MAJOR_SUBSTITUTED')),JSON.stringify(links));
});
test('R49 a source query extension cannot become package API evidence',()=>{
 const s=packageFixture(),dir=cache();
 s.set('Domain/Shadow.cs',`using System.Collections.Generic; using System.Threading.Tasks; namespace Domain;
 public static class Shadow { public static Task<List<T>> ToListAsync<T>(this IEnumerable<T> q) => throw new System.Exception("DO_NOT_EXECUTE"); }`);
 const {result}=run(s,dir);assert.ok(result.dataConfidence<.90,JSON.stringify(result.links));
});
test('R49 per-project selections do not mix and repeated output is identical',()=>{
 const s=packageFixture(),dir=cache(['8.0.12','9.0.2']);
 s.set('Other/Other.csproj',s.get('Domain/Domain.csproj').replace('8.0.11','9.0.1'));
 const meta=metadata(s,dir),selections=meta.warnings.filter(w=>w.reference==='Microsoft.EntityFrameworkCore.Sqlite'&&w.code==='PACKAGE_VERSION_SUBSTITUTED');
 assert.deepEqual(selections.map(w=>[w.file,w.selected]),[['Domain/Domain.csproj','8.0.12'],['Other/Other.csproj','9.0.2']]);
 const core=meta.semanticBinaries.filter(b=>b.file.startsWith('NUGET: microsoft.entityframeworkcore/'));
 assert.deepEqual(core.map(b=>[b.file.split('/')[1],b.projects]),[['8.0.12',['Domain/Domain.csproj']],['9.0.2',['Other/Other.csproj']]]);
 assert.deepEqual(run(s,dir).result,run(s,dir).result);
});
test('R49 optional local packs and partial dependency closure',()=>{
 const empty=cache([]),packs=cache();const s=packageFixture();
 const a=run(s,empty,{referencePacksRoot:packs});assert.ok(a.result.links.some(l=>l.kind==='TABLE'&&l.confidence>=.9));
 const b=run(s,cache(['8.0.12'],{missingCore:true}));assert.ok(b.meta.warnings.some(w=>w.code==='CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE'));
 assert.ok(b.result.chainConfidence<.9);
});

test('R49 baseline retains the old assembly-less metapackage diagnostics',()=>{
 const s=packageFixture(),dir=cache();
 writeFileSync(join(dir,'microsoft.entityframeworkcore.sqlite','8.0.12','.nupkg.metadata'),JSON.stringify({source:'https://api.nuget.org/v3/index.json'}));
 const meta=metadata(s,dir);
 assert.ok(meta.warnings.some(w=>w.code==='PACKAGE_VERSION_SUBSTITUTED'&&w.reference==='Microsoft.EntityFrameworkCore.Sqlite'));
 assert.ok(meta.r49Baseline.semanticBinaries.some(b=>b.file.startsWith('NUGET: microsoft.entityframeworkcore/8.0.12/')));
 assert.ok(!meta.r49Baseline.warnings.some(w=>w.code==='PACKAGE_VERSION_SUBSTITUTED'&&w.reference==='Microsoft.EntityFrameworkCore.Sqlite'));
});
