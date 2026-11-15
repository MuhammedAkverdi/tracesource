import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { knownPackageClosure, PACKAGE_CLOSURE_RECIPES } from '../packages/cli/src/conf-map-package-closure.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { copyPackageInventory, missingParentFixture, missingParentInput } from './fixtures/conf-map-cov57k.mjs';
import { packageFixture, packageInput } from './fixtures/conf-map-cov57.mjs';

const root=mkdtempSync(join(tmpdir(),'trace-cov57k-fixture-')),cache=join(root,'packages');
const inventory=copyPackageInventory(cache);
function metadata(s,options={},dir=cache) {
 const previous=process.env.NUGET_PACKAGES;process.env.NUGET_PACKAGES=dir;
 try{return discoverConfMapMetadata(root,s,options);}finally{if(previous===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=previous;}
}
function run(s,options={},input=missingParentInput,dir=cache) {
 let catalog;const meta=metadata(s,options,dir);
 const result=createConfidenceMapper(s,{semantic:true,metadata:meta,efModel:null,onCatalog:c=>catalog=c})(input);
 return {meta,catalog,result};
}
const shape=r=>r.links.map(({confidence,reasons,...rest})=>rest);
function monotonic(before,after) { assert.deepEqual(shape(after),shape(before));before.links.forEach((l,i)=>assert.ok(after.links[i].confidence>=l.confidence)); }
function evidence(name,data) {if(process.env.TRACE_COV57K_EVIDENCE)writeFileSync(join(process.env.TRACE_COV57K_EVIDENCE,name+'.json'),JSON.stringify(data,null,2));}

test('R49k finite versioned recipes expose only the assigned official compile closure',()=>{
 assert.equal(PACKAGE_CLOSURE_RECIPES.version,'trace-package-closure/1');
 const expected={
  'Microsoft.EntityFrameworkCore.Sqlite':['Microsoft.EntityFrameworkCore.Relational','Microsoft.Data.Sqlite.Core'],
  'Microsoft.EntityFrameworkCore.SqlServer':['Microsoft.EntityFrameworkCore.Relational'],
  'Microsoft.EntityFrameworkCore.InMemory':['Microsoft.EntityFrameworkCore'],
  'Microsoft.EntityFrameworkCore.Relational':['Microsoft.EntityFrameworkCore'],
  'Microsoft.EntityFrameworkCore':['Microsoft.EntityFrameworkCore.Abstractions'],
  'Microsoft.Data.Sqlite':['Microsoft.Data.Sqlite.Core'],
  'FluentValidation.DependencyInjectionExtensions':['FluentValidation'],
  'AutoMapper.Extensions.Microsoft.DependencyInjection':['AutoMapper'],
  'Refit.HttpClientFactory':['Refit'],
  'Asp.Versioning.Mvc':['Asp.Versioning.Http'],
  'Asp.Versioning.Http':['Asp.Versioning.Abstractions'],
 };
 for(const [id,deps]of Object.entries(expected)){
  const version=id.startsWith('Fluent')?'11.11.0':id.startsWith('Auto')?'12.0.1':'8.0.11';
  const r=knownPackageClosure(id,version);assert.deepEqual(r.dependencies.map(d=>d.id),deps);assert.ok(r.dependencies.every(d=>d.version===version));assert.ok(r.source.endsWith('.nuspec'));
 }
 for(const v of ['99.0.0','8.*','[8.0.0,9.0.0)','8.0.0-preview','08.0.1'])assert.equal(knownPackageClosure('Microsoft.EntityFrameworkCore.Sqlite',v),null);
 assert.equal(knownPackageClosure('Vendor.EntityFrameworkCore.Sqlite','8.0.11'),null);
 evidence('inventory',inventory);
});
test('R49k available official nuspecs witness the declared compile dependency edges',()=>{
 for(const [id,version]of [
  ['Microsoft.EntityFrameworkCore','9.0.9'],['Microsoft.EntityFrameworkCore.Relational','9.0.9'],
  ['Microsoft.EntityFrameworkCore.SqlServer','9.0.9'],['Microsoft.EntityFrameworkCore.InMemory','9.0.9'],
  ['FluentValidation.DependencyInjectionExtensions','11.5.1'],['Refit.HttpClientFactory','8.0.0'],
 ]){
  const xml=readFileSync(join(cache,id.toLowerCase(),version,id.toLowerCase()+'.nuspec'),'utf8');
  for(const dep of knownPackageClosure(id,version).dependencies){
   const tags=[...xml.matchAll(/<dependency\b([^>]+)>?/g)].map(m=>m[1]);
   assert.ok(tags.some(t=>t.includes(`id="${dep.id}"`)&&t.includes(`version="${dep.version}"`)),id+' -> '+dep.id);
  }
 }
});
test('R49k exact cached descendants retain the monotonic baseline without a version substitution',()=>{
 const s=new Map([['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="9.0.9"/></ItemGroup></Project>']]);
 const a=metadata(s);assert.ok(a.r49Baseline);assert.ok(a.semanticBinaries.some(b=>b.file.startsWith('NUGET: microsoft.entityframeworkcore/9.0.9/')));
 assert.ok(!a.semanticBinaries.some(b=>b.evidence==='PACKAGE_VERSION_SUBSTITUTED'));
 assert.ok(a.warnings.some(w=>w.code==='PACKAGE_CLOSURE_UNKNOWN'&&w.recipeVersion));
});
for(const tfm of ['net6.0','net7.0','net8.0'])test('R49k real missing-parent inventory resolves Domain symbol contracts: '+tfm,()=>{
 const s=missingParentFixture(tfm),before=run(s,{disableKnownPackageClosure:true}),after=run(s);
 assert.ok(before.catalog.partialRejections.some(r=>r.typeChain?.includes('DbContext')));
 assert.ok(before.catalog.partialRejections.some(r=>r.typeChain?.includes('IMapper')));
 const domain=after.catalog.semanticProjects.find(p=>p.file==='Domain/Domain.csproj');assert.equal(domain.errors,0,JSON.stringify(domain));
 for(const name of ['Repository','UnitOfWork','KayitService','KurumDbContext','TalepDogrulayici','EslemeProfili'])assert.equal(after.catalog.types.find(t=>t.name===name)?.semantic?.status,'RESOLVED',name);
 assert.ok(!after.catalog.partialRejections.some(r=>r.project==='Domain/Domain.csproj'&&r.typeChain));
 assert.ok(after.meta.warnings.some(w=>w.code==='PACKAGE_CLOSURE_UNKNOWN'&&w.reference==='Microsoft.EntityFrameworkCore.Sqlite'&&w.recipeVersion===PACKAGE_CLOSURE_RECIPES.version));
 assert.ok(!after.meta.semanticBinaries.some(b=>/microsoft\.data\.sqlite|asp\.versioning|entityframeworkcore\.sqlite\//i.test(b.file)),'missing parent/provider assemblies stay absent');
 for(const kind of ['SERVICE','REPOSITORY']){
  const l=after.result.links.find(l=>l.kind===kind);assert.ok(l.reasons.includes('ROSLYN_SEMANTIC_MODEL'),JSON.stringify(l));
  assert.ok(!l.reasons.includes('PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR'),JSON.stringify(l));
  assert.ok(l.confidence<=.88,'major cap never raised');
 }
 // UseSqlite and Asp.Versioning remain absent: no provider/activation proof.
 assert.ok(after.result.links.some(l=>l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
 monotonic(before.result,after.result);
 evidence(tfm,{before:before.result,after:after.result,projects:after.catalog.semanticProjects,rejections:after.catalog.partialRejections,warnings:after.meta.warnings});
});
test('R49k real EF major substitution reaches .88 on an independently bounded source path',()=>{
 const s=packageFixture('net6.0','6.0.36'),before=run(s,{disableKnownPackageClosure:true},packageInput),after=run(s,{},packageInput);
 for(const kind of ['SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE']){
  const l=after.result.links.find(l=>l.kind===kind);assert.equal(l?.confidence,.88,JSON.stringify(l));assert.ok(l.reasons.includes('PACKAGE_MAJOR_SUBSTITUTED'));
 }
 monotonic(before.result,after.result);assert.deepEqual(after.result,run(s,{},packageInput).result);
 evidence('bounded-path',{before:before.result,after:after.result});
});
test('R49k negative 10: unknown missing package plus matching namespace cannot select local bytes',()=>{
 const s=new Map([['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Vendor.Mapping.DependencyInjection" Version="12.0.1"/></ItemGroup></Project>'],['App/Source.cs','using AutoMapper; namespace App; public class Consumer { public IMapper Mapper; }']]);
 const a=metadata(s),b=metadata(s,{disableKnownPackageClosure:true});assert.deepEqual(a,b);assert.deepEqual(a.semanticBinaries,[]);assert.ok(a.warnings.some(w=>w.code==='PACKAGE_CLOSURE_UNKNOWN'&&!w.recipeVersion));
});
test('R49k negative 11: known edge with unavailable closure member keeps the prior result',()=>{
 const empty=join(root,'empty');mkdirSync(empty);const s=missingParentFixture();
 const a=run(s,{},missingParentInput,empty),b=run(s,{disableKnownPackageClosure:true},missingParentInput,empty);
 assert.deepEqual(a.meta,b.meta);assert.deepEqual(a.result,b.result);assert.deepEqual(a.meta.semanticBinaries,[]);
});
test('R49k negative 12: source AutoMapper.IMapper shadow blocks inferred AutoMapper bytes',()=>{
 const s=missingParentFixture();s.set('Domain/Shadow.cs','namespace AutoMapper { public interface IMapper {} }');
 const a=run(s);assert.ok(!a.meta.semanticBinaries.some(b=>b.file.startsWith('NUGET: automapper/')));
 assert.ok(a.result.links.filter(l=>['SERVICE','REPOSITORY'].includes(l.kind)).every(l=>l.confidence<.9));
});
