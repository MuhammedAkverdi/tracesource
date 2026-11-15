import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {queryVersionPolicy} from '../packages/multi-repo-workspace/src/confidence-api-query.js';
import {enterpriseQueryFixture,enterpriseReader} from './fixtures/conf-map-cov58-enterprise.mjs';
import {edit} from './fixtures/conf-map-cov58.mjs';

const root=mkdtempSync(join(tmpdir(),'trace-cov58-enterprise-')),packages=join(root,'packages');mkdirSync(packages);
const previous=process.env.NUGET_PACKAGES;process.env.NUGET_PACKAGES=packages;
test.after(()=>{assert.deepEqual(readdirSync(packages),[],'no restore or package stubs');if(previous===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=previous;rmSync(root,{recursive:true,force:true});});
const entry=selector=>({id:selector,page:'/probe',selector:'#'+selector,interaction:'click'});
const api=r=>r.links.filter(l=>l.kind==='API_ACTION');
function high(r,method){const links=api(r);assert.equal(links.length,1,JSON.stringify(r.links));assert.equal(links[0].file,'Api/HesaplarController.cs');assert.ok(links[0].symbol.startsWith('HesaplarController.'+method+'('),JSON.stringify(links));assert.ok(links[0].confidence>=.90,JSON.stringify(links));assert.ok(!r.links.some(l=>l.symbol?.includes('HesapAramaController')||l.reasons.includes('API_ROUTE_AMBIGUOUS')),JSON.stringify(r.links));}
function low(r){assert.ok(api(r).every(l=>l.confidence<.90),'HIGH_WRONG=0: '+JSON.stringify(r.links));assert.ok(r.chainConfidence<.90,JSON.stringify(r));}
function mapper(s){return createConfidenceMapper(s,{semantic:true,efModel:null});}
function fourPaths(s){const map=mapper(s);for(const [selector,method] of [['ozet','Ozet'],['dondur','Dondur'],['http','Ozet'],['detay','Detay']])high(map(entry(selector)),method);}

test('R50 enterprise exact leader shape: inherited ApiController, net7 missing 7.1.0, expression lambda, two controllers in one file',()=>{
 const s=enterpriseQueryFixture();let catalog;
 const map=createConfidenceMapper(s,{semantic:true,efModel:null,onCatalog:c=>catalog=c});
 assert.deepEqual(queryVersionPolicy(s,'Api',catalog.types),{names:['api-version']});
 assert.equal(catalog.semanticProjects.find(p=>p.file==='Api/Api.csproj').status,'PACKAGE_REFERENCES_PARTIAL');
 assert.ok(catalog.types.some(t=>t.name==='KurumApiController'&&t.isAbstract&&t.attributes.some(a=>a.name==='ApiController')));
 for(const [selector,method] of [['ozet','Ozet'],['dondur','Dondur'],['http','Ozet'],['detay','Detay']]){
  const r=map(entry(selector));high(r,method);
  assert.ok(r.links.some(l=>l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED')),JSON.stringify(r.links));
  for(const kind of ['SERVICE','REPOSITORY'])assert.ok(r.links.some(l=>l.kind===kind&&l.confidence>0),JSON.stringify(r.links));
 }
});
test('R50 enterprise block-lambda control keeps identical endpoint identities',()=>{
 const s=enterpriseQueryFixture();edit(s,'Api/Program.cs','o => o.ApiVersionReader = '+enterpriseReader,'o => { o.ApiVersionReader = '+enterpriseReader+'; }');fourPaths(s);
});
for(const [name,mutate] of [
 ['package 8',s=>edit(s,'Api/Api.csproj','Version="7.1.0"','Version="8.1.0"')],
 ['TFM 8',s=>edit(s,'Api/Api.csproj','net7.0','net8.0')]
])test('R50 enterprise expression reader is independent of '+name,()=>{const s=enterpriseQueryFixture();mutate(s);fourPaths(s);});

for(const [name,mutate] of [
 ['unknown reader variable',s=>edit(s,'Api/Program.cs',enterpriseReader,'reader')],
 ['custom reader',s=>{edit(s,'Api/Program.cs',enterpriseReader,'new CustomReader()');s.set('Api/CustomReader.cs','using Asp.Versioning; namespace Kurum.Api; public class CustomReader:IApiVersionReader {}');}],
 ['conditional reader',s=>edit(s,'Api/Program.cs',enterpriseReader,'enabled ? '+enterpriseReader+' : new CustomReader()')],
 ['chained assignment',s=>edit(s,'Api/Program.cs',enterpriseReader,'other.ApiVersionReader = '+enterpriseReader)],
 ['URL reader does not consume query',s=>edit(s,'Api/Program.cs',enterpriseReader,'new UrlSegmentApiVersionReader()')],
 ['custom name does not consume api-version',s=>edit(s,'Api/Program.cs','new QueryStringApiVersionReader("api-version")','new QueryStringApiVersionReader("v")')],
 ['undeclared version',s=>edit(s,'Portal/Clients.cs','api-version=2.0','api-version=3.0')],
 ['different path',s=>edit(s,'Portal/Clients.cs','Hesaplar/ozet?','Hesaplar/ozet2?')],
 ['duplicate route and version',s=>s.set('Api/Duplicate.cs',s.get('Api/HesaplarController.cs').replace('namespace Kurum.Api;','using Kurum.Api; namespace Kurum.Api.Other;'))],
 ['neutral collision',s=>s.set('Api/Neutral.cs','using Asp.Versioning; using Microsoft.AspNetCore.Mvc; namespace Kurum.Api; [ApiController] [ApiVersionNeutral] [Route("api/hesaplar")] public sealed class NeutralController:ControllerBase { [HttpGet("ozet")] public object Ozet()=>new {ok=true}; }')]
])test('R50 enterprise fail closed: '+name,()=>{const s=enterpriseQueryFixture();mutate(s);low(mapper(s)(entry('ozet')));});

test('R50 enterprise query removal does not allow a Refit string to prove int',()=>{
 const s=enterpriseQueryFixture();edit(s,'Portal/Clients.cs','Task<int> Dondur(int id)','Task<int> Dondur(string id)');edit(s,'Portal/ProbeController.cs','_api.Dondur(7)','_api.Dondur("abc")');
 const map=mapper(s);high(map(entry('ozet')),'Ozet');low(map(entry('dondur')));
});
test('R50 expression reader rejects extra statements and helpers without running application code',()=>{
 for(const body of ['o.ApiVersionReader = '+enterpriseReader+'; Mutate(o);','ConfigureReader(o)','o.ApiVersionReader = GetReader()']){
  const s=enterpriseQueryFixture();edit(s,'Api/Program.cs','o => o.ApiVersionReader = '+enterpriseReader,'o => '+body);
  assert.equal(queryVersionPolicy(s,'Api'),null,body);
 }
});
