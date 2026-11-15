import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createConfidenceMapper, routeMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { queryVersionPolicy } from '../packages/multi-repo-workspace/src/confidence-api-query.js';
import { literalApiVersionReaders } from '../packages/csharp-dotnet-adapter/src/confidence-api-version-readers.js';
import { boundedPackageArguments } from '../packages/csharp-dotnet-adapter/src/confidence-di-package-recipes.js';
import { combinedReader, queryVersionFixture, edit, duplicateController } from './fixtures/conf-map-cov58.mjs';

const root = mkdtempSync(join(tmpdir(), 'trace-cov58-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const previousPackages = process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore or package stubs');
  if (previousPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previousPackages;
  rmSync(root, { recursive:true, force:true });
});
const input = selector => ({ id:'cov58', page:'/probe', selector:'#'+selector, interaction:'click' });
const map = s => createConfidenceMapper(s, {semantic:true, efModel:null});
const run = (s, selector='refit') => map(s)(input(selector));
const api = r => r.links.filter(l => l.kind === 'API_ACTION');
function high(r, symbol = 'HesaplarController.Ozet') {
  const links = api(r);
  assert.equal(links.length, 1, JSON.stringify(links));
  assert.ok(links[0].symbol?.startsWith(symbol) && links[0].confidence >= .92, JSON.stringify(r.links));
}
function low(r, reason) {
  assert.ok(api(r).every(l => l.confidence < .90), 'HIGH_WRONG=0: '+JSON.stringify(r.links));
  assert.ok(r.chainConfidence < .90, JSON.stringify(r));
  if (reason) assert.ok(r.links.some(l => l.reasons.includes(reason)), JSON.stringify(r.links));
}
for (const tfm of ['net6.0','net7.0','net8.0']) for (const reader of [combinedReader, '']) {
  test(`R50 query version selects the query controller, not the URL-segment controller: ${tfm} ${reader ? 'combined' : 'default'}`, () => {
    const r = run(queryVersionFixture(tfm, reader)); high(r);
    for (const kind of ['SERVICE','REPOSITORY','TABLE']) assert.ok(r.links.some(l => l.kind === kind && l.confidence > 0), JSON.stringify(r.links));
  });
}
test('R50 shared query selection handles HttpClient and browser entry paths', () => {
  const mapper = map(queryVersionFixture());
  for (const selector of ['http','browser']) high(mapper(input(selector)));
});
test('R50 literal custom query name, case insensitive path and action token', () => {
  const s = queryVersionFixture('net8.0', 'o.ApiVersionReader = new QueryStringApiVersionReader("v");');
  edit(s, 'Web/Source.cs', '/api/Hesaplar/ozet?api-version=2.0', '/API/HESAPLAR/OZET?v=2');
  edit(s, 'Api/Controllers.cs', '[HttpGet("ozet")]', '[HttpGet("[action]")]');
  high(run(s));
});
test('R50 MapToApiVersion narrows declared controller versions', () => {
  const s = queryVersionFixture();
  edit(s, 'Api/Controllers.cs', '[Route("api/[controller]")]', '[ApiVersion("1.0")] [Route("api/[controller]")]');
  edit(s, 'Api/Controllers.cs', '[HttpGet("ozet")] public object Ozet()=>store', '[MapToApiVersion("2.0")] [HttpGet("ozet")] public object Ozet()=>store');
  high(run(s));
  edit(s, 'Web/Source.cs', 'api-version=2.0', 'api-version=1.0'); low(run(s), 'API_ROUTE_ZERO_CANDIDATES');
});
for (const [name, mutate, reason] of [
  ['same route and version', s => duplicateController(s), 'API_ROUTE_AMBIGUOUS'],
  ['undeclared query version', s => edit(s,'Web/Source.cs','api-version=2.0','api-version=3.0'), 'API_IN_WORKSPACE_ROUTE_UNRESOLVED'],
  ['custom IApiVersionReader', s => { s.set('Api/Reader.cs','using Asp.Versioning; public class CustomReader:IApiVersionReader { public IReadOnlyList<string> Read(Microsoft.AspNetCore.Http.HttpRequest request)=>new[]{"2.0"}; public void AddParameters(IApiVersionParameterDescriptionContext context){} }'); edit(s,'Api/Program.cs',combinedReader,'o.ApiVersionReader = new CustomReader();'); }, 'API_ROUTE_ZERO_CANDIDATES'],
  ['neutral and versioned duplicate', s => duplicateController(s,'neutral'), 'API_ROUTE_AMBIGUOUS'],
  ['custom query name does not consume api-version', s => { duplicateController(s,'neutral'); edit(s,'Api/Program.cs',combinedReader,'o.ApiVersionReader = new QueryStringApiVersionReader("v");'); }, 'API_ROUTE_AMBIGUOUS'],
  ['different path', s => edit(s,'Web/Source.cs','Hesaplar/ozet?','Hesaplar/ozet2?'), 'API_ROUTE_ZERO_CANDIDATES'],
  ['nonliteral reader configuration', s => edit(s,'Api/Program.cs',combinedReader,'o.ApiVersionReader = new QueryStringApiVersionReader(readerName);'), 'API_ROUTE_ZERO_CANDIDATES'],
  ['reader helper mutation', s => edit(s,'Api/Program.cs',combinedReader,'ConfigureReader(o);'), 'API_ROUTE_ZERO_CANDIDATES'],
  ['conflicting repeated query values', s => edit(s,'Web/Source.cs','api-version=2.0','api-version=2.0&api-version=1.0'), 'API_ROUTE_ZERO_CANDIDATES'],
  ['source reader shadow', s => s.set('Api/Shadow.cs','public class QueryStringApiVersionReader { public QueryStringApiVersionReader(){} }'), 'API_ROUTE_ZERO_CANDIDATES'],
  ['missing registration', s => edit(s,'Api/Program.cs','builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1,0); o.AssumeDefaultVersionWhenUnspecified = true; '+combinedReader+' }).AddMvc();',''), 'API_ROUTE_ZERO_CANDIDATES'],
  ['unsupported versioning package', s => edit(s,'Api/Api.csproj','Asp.Versioning.Mvc" Version="8.1.0','Asp.Versioning.Mvc" Version="99.0.0'), 'PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR'],
  ['Refit string parameter does not prove int constraint', s => { edit(s,'Web/Source.cs','Hesaplar/ozet?','Hesaplar/ozet/{id}?'); edit(s,'Web/Source.cs','Task<List<OzetDto>> Ozet();','Task<List<OzetDto>> Ozet(string id);'); edit(s,'Web/Source.cs','await api.Ozet();','await api.Ozet("abc");'); edit(s,'Api/Controllers.cs','[HttpGet("ozet")] public object Ozet()=>store','[HttpGet("ozet/{id:int}")] public object Ozet(int id)=>store'); }, 'API_ROUTE_ZERO_CANDIDATES'],
  ['URL segment still requires an actual version segment', s => edit(s,'Api/Controllers.cs','api/[controller]','api/v{version:apiVersion}/[controller]'), 'API_ROUTE_ZERO_CANDIDATES']
]) test('R50 fail closed: '+name, () => { const s=queryVersionFixture(); mutate(s); low(run(s),reason); });

test('R50 reader configuration is scoped to the target API project', () => {
  const s=queryVersionFixture();
  s.set('Other/Other.csproj',s.get('Api/Api.csproj'));
  s.set('Other/Program.cs','builder.Services.AddApiVersioning(o=>{o.ApiVersionReader=new CustomReader();});');
  s.set('Other/Reader.cs','public class CustomReader:IApiVersionReader {}');
  high(run(s));
});
test('R50 literal reader policy refuses conditional and later options mutation', () => {
  for (const mutation of [
    s=>edit(s,'Api/Program.cs','builder.Services.AddApiVersioning','if (enabled) builder.Services.AddApiVersioning'),
    s=>edit(s,'Api/Program.cs','var app=builder.Build();','builder.Services.Configure<ApiVersioningOptions>(o=>{o.ApiVersionReader=reader;}); var app=builder.Build();'),
    s=>edit(s,'Api/Program.cs',combinedReader,combinedReader+' o.ApiVersionReader = reader;')
  ]) {const s=queryVersionFixture();mutation(s);assert.equal(queryVersionPolicy(s,'Api'),null);}
});
test('R50 only literal official reader expressions receive bounded DI effects', () => {
  const expression='ApiVersionReader.Combine(new QueryStringApiVersionReader("v"), new UrlSegmentApiVersionReader())';
  assert.deepEqual(literalApiVersionReaders(expression),['v']);
  assert.equal(boundedPackageArguments('AddApiVersioning',[],['o=>{o.ApiVersionReader='+expression.replace(/\s+/g,'')+';}'],[]),true);
  for(const invalid of ['newQueryStringApiVersionReader()', 'ReaderFactory()', 'new QueryStringApiVersionReader(name)', 'ApiVersionReader.Combine(new QueryStringApiVersionReader(),new CustomReader())']) assert.equal(literalApiVersionReaders(invalid),null,invalid);
  assert.equal(boundedPackageArguments('AddApiVersioning',[],['o=>{o.ApiVersionReader=newCustomReader();}'],[]),false);
  assert.equal(boundedPackageArguments('AddApiVersioning',[],['o=>{o.ApiVersionReader=newQueryStringApiVersionReader();}'],[{name:'QueryStringApiVersionReader',methods:[]}]),false);
});
test('R50 an unrelated query-reader type cannot change an existing default/URL reader recipe', () => {
  const types=[{name:'QueryStringApiVersionReader',methods:[]},{name:'ApiVersionReader',methods:[]}];
  for(const callback of ['o=>{o.DefaultApiVersion=newApiVersion(1,0);}', 'o=>{o.ApiVersionReader=newUrlSegmentApiVersionReader();}']) assert.equal(boundedPackageArguments('AddApiVersioning',[],[callback],types),true);
});

test('R50 built-in route constraints accept valid literals and reject invalid/custom values', () => {
  for (const [constraint, valid, invalid] of [
    ['int','7','2147483648'], ['long','2147483648','9223372036854775808'],
    ['guid','12345678-1234-1234-1234-123456789abc','abc'], ['bool','TRUE','1'], ['alpha','Abc','a1'],
    ['minlength(2)','abc','a'], ['maxlength(3)','abc','abcd'], ['length(2)','ab','abc'],
    ['length(2,4)','abc','a'], ['min(2)','3','1'], ['max(4)','3','5'], ['range(2,4)','3','5'],
    ['int:min(2):max(4)','3','5']
  ]) {
    assert.equal(routeMatches(`/api/{id:${constraint}}`,`/api/${valid}`),true,constraint);
    assert.equal(routeMatches(`/api/{id:${constraint}}`,`/api/${invalid}`),false,constraint);
  }
  for(const constraint of ['custom','regex(abc)','minlength(1,2)','range(2)','length(4,2)','minlength(2147483648)']) assert.equal(routeMatches(`/api/{id:${constraint}}`,'/api/abc'),false,constraint);
  for(const [constraint,value] of [['min(1)','1.5'],['min(-9223372036854775809)','7'],['min(1)','9223372036854775808']]) assert.equal(routeMatches(`/api/{id:${constraint}}`,'/api/'+value),false,constraint);
});
test('R50 minimal API browser literals verify built-in constraints; custom constraints stay closed', () => {
  for(const [constraint,value,expected] of [['int','7',true],['bool','true',true],['int:min(2):max(4)','3',true],['int','abc',false],['custom','7',false]]) {
    const s=queryVersionFixture();
    edit(s,'Web/Program.cs','app.MapControllers();',`app.MapGet("/api/v2/hesaplar/{id:${constraint}}", (string id)=>Results.Ok(id)); app.MapControllers();`);
    edit(s,'Web/Views/Probe/Index.cshtml','/api/Hesaplar/ozet?api-version=2.0',`/api/v2/hesaplar/${value}`);
    if (constraint === 'custom') s.set('Web/Constraint.cs','using Microsoft.AspNetCore.Routing; public class CustomConstraint:IRouteConstraint { public bool Match(Microsoft.AspNetCore.Http.HttpContext c, IRouter r, string k, RouteValueDictionary v, RouteDirection d)=>false; }');
    if (expected) {
      const r=run(s,'browser'); high(r,'MapGet');
      assert.ok(!r.links.some(l=>l.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED')),JSON.stringify(r.links));
    } else low(run(s,'browser'));
  }
});
test('R50 minimal API HttpClient literals verify integer and boolean constraints', () => {
  for(const [constraint,value] of [['int','7'],['bool','true']]) {
    const s=queryVersionFixture();
    edit(s,'Api/Program.cs','app.MapControllers();',`app.MapGet("/api/v2/hesaplar/{id:${constraint}}", (string id)=>Results.Ok(id)); app.MapControllers();`);
    edit(s,'Web/Source.cs','/api/Hesaplar/ozet?api-version=2.0',`/api/v2/hesaplar/${value}`);
    high(run(s,'http'),'MapGet');
  }
});
test('R50 source ConstraintMap override cannot inherit built-in proof', () => {
  const s=queryVersionFixture();
  edit(s,'Web/Program.cs','app.MapControllers();','app.MapGet("/api/items/{id:int}",(int id)=>Results.Ok(id)); app.MapControllers();');
  edit(s,'Web/Views/Probe/Index.cshtml','/api/Hesaplar/ozet?api-version=2.0','/api/items/7');
  s.set('Web/Constraint.cs','using Microsoft.AspNetCore.Routing; public class CustomConstraint:IRouteConstraint { public bool Match(Microsoft.AspNetCore.Http.HttpContext c, IRouter r, string k, RouteValueDictionary v, RouteDirection d)=>false; } public static class ConfigureRoutes { public static void Apply(RouteOptions options){options.ConstraintMap["int"]=typeof(CustomConstraint);} }');
  low(run(s,'browser'));
});
