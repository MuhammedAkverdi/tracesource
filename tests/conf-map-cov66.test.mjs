import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { minimalGroupFixture, minimalGroupInputs, edit } from './fixtures/conf-map-cov66.mjs';

const run = s => { const mapper=createConfidenceMapper(s,{semantic:true,efModel:null}); return minimalGroupInputs.map(mapper); };
const api = r => r.links.filter(l=>l.kind==='API_ACTION');
function high(results) {
  for (const [i,r] of results.entries()) {
    const expected=[
      {route:'/api/v1/raporlar/{id:int}',method:'GET'},
      {route:'/api/v1/raporlar/{id:int}/yeniden-ac',method:'POST'},
      {route:'/api/v1/raporlar/{id:int}/uzlastir',method:'PUT'}
    ][i];
    assert.equal(api(r).length,1,JSON.stringify(r.links));
    assert.ok(api(r)[0].confidence>=.90,JSON.stringify(r.links));
    assert.ok(api(r)[0].symbol.startsWith('RaporUclari.'+['RaporOku','RaporYenidenAc','RaporUzlastir'][i]),JSON.stringify(r.links));
    assert.equal(api(r)[0].route,expected.route,JSON.stringify(r.links));
    assert.equal(api(r)[0].method,expected.method,JSON.stringify(r.links));
    assert.ok(!r.links.some(l=>l.reasons.includes('ROUTE_CONSTRAINT_UNVERIFIED')),JSON.stringify(r.links));
  }
}
function low(results) { for(const r of results) assert.ok(api(r).every(l=>l.confidence<.90),'HIGH_WRONG=0: '+JSON.stringify(r.links)); }
test('R54 exact Razor Pages + extension + group + method-group + int literal',()=>high(run(minimalGroupFixture())));
for (const [name,mutate] of [
  ['conditional extension',s=>edit(s,'Web/Program.cs','app.MapRaporGrubu();','if (app.Environment.IsDevelopment()) app.MapRaporGrubu();')],
  ['uninvoked extension',s=>edit(s,'Web/Program.cs','app.MapRaporGrubu();','')],
  ['loop activation',s=>edit(s,'Web/Program.cs','app.MapRaporGrubu();','foreach(var item in args) app.MapRaporGrubu();')],
  ['duplicate extension invocation',s=>edit(s,'Web/Program.cs','app.MapRaporGrubu();','app.MapRaporGrubu(); app.MapRaporGrubu();')],
  ['duplicate wrapper invocation',s=>{edit(s,'Web/Program.cs','app.MapRaporGrubu();','app.MapWrapper(); app.MapWrapper();');edit(s,'Web/RaporUclari.cs','    public static void MapRaporGrubu','    public static void MapWrapper(this WebApplication app) { app.MapRaporGrubu(); }\n    public static void MapRaporGrubu');}],
  ['conditional registrations in active extension',s=>edit(s,'Web/RaporUclari.cs','        app.Map', '        if (app.Services != null) app.Map')],
  ['early conditional return in extension',s=>edit(s,'Web/RaporUclari.cs','        app.MapGroup(', '        if (app.Environment.IsDevelopment()) return; app.MapGroup(')],
  ['duplicate routes',s=>edit(s,'Web/RaporUclari.cs','app.MapGroup(', 'app.MapPost("/api/v1/raporlar/{id:int}/yeniden-ac", RaporYenidenAc); app.MapPut("/api/v1/raporlar/{id:int}/uzlastir", RaporUzlastir); app.MapGet("/api/v1/raporlar/{id:int}", RaporOku); app.MapGroup(')],
  ['dynamic fetch',s=>edit(s,'Web/wwwroot/js/raporlar.js',"/89", "/' + id + '")],
]) test('R54 fail closed: '+name,()=>{const s=minimalGroupFixture();mutate(s);low(run(s));});
test('R54 built-in int constraint has no match for a non-integer fetch literal',()=>{
  const s=minimalGroupFixture();edit(s,'Web/wwwroot/js/raporlar.js','/89','/abc');
  const result=run(s)[0];
  assert.ok(api(result).every(l=>l.confidence<.90),JSON.stringify(result.links));
  assert.ok(api(result).some(l=>l.reasons.includes('ROUTE_UNRESOLVED')),JSON.stringify(result.links));
  assert.ok(result.links.filter(l=>l.kind==='ENDPOINT').every(l=>!l.route||l.route==='/{unresolved}'),JSON.stringify(result.links));
});
test('R54 overloaded method-group remains ambiguous',()=>{
  const s=minimalGroupFixture(); edit(s,'Web/RaporUclari.cs','public static async Task<IResult> RaporOku(', 'public static IResult RaporOku(string id) => Results.Ok(id); public static async Task<IResult> RaporOku(');
  low(run(s).slice(0,1));
});
test('R54 nested MapGroup and single-assignment group local',()=>{
  const s=minimalGroupFixture(); edit(s,'Web/RaporUclari.cs','app.MapGroup("/api/v1/raporlar").MapGet(', 'var group = app.MapGroup("/api").MapGroup("/v1"); var reports = group.MapGroup("/raporlar"); reports.MapGet(');high(run(s));
});
test('R54 reassigned group local cannot prove a registration',()=>{
  const s=minimalGroupFixture();edit(s,'Web/RaporUclari.cs','app.MapGroup("/api/v1/raporlar").MapGet(', 'var group = app.MapGroup("/api/v1/raporlar"); group = app.MapGroup("/elsewhere"); group.MapGet(');low(run(s).slice(0,1));
});
test('R54 handler in another static class has exact source identity',()=>{
  const s=minimalGroupFixture();edit(s,'Web/RaporUclari.cs','", RaporOku)', '", Okuma.RaporOku)');
  edit(s,'Web/RaporUclari.cs','    public static async Task<IResult> RaporOku(int id, RaporService service) => Results.Ok(await service.Oku(id));','');
  s.set('Web/Okuma.cs','using Rapor.Depo; namespace Rapor.Merkez; public static class Okuma { public static async Task<IResult> RaporOku(int id, RaporService service) => Results.Ok(await service.Oku(id)); }');
  const r=run(s)[0];assert.ok(api(r)[0]?.confidence>=.90,JSON.stringify(r.links));assert.ok(api(r)[0].symbol.startsWith('Okuma.RaporOku('));assert.equal(api(r)[0].file,'Web/Okuma.cs');
});
test('R54 IEndpointRouteBuilder extension parameter',()=>{const s=minimalGroupFixture();edit(s,'Web/RaporUclari.cs','this WebApplication app','this Microsoft.AspNetCore.Routing.IEndpointRouteBuilder app');high(run(s));});
test('R54 a uniquely invoked wrapper preserves the extension activation path',()=>{
  const s=minimalGroupFixture();edit(s,'Web/Program.cs','app.MapRaporGrubu();','app.MapWrapper();');
  edit(s,'Web/RaporUclari.cs','    public static void MapRaporGrubu','    public static void MapWrapper(this WebApplication app) { app.MapRaporGrubu(); }\n    public static void MapRaporGrubu');high(run(s));
});
test('R54 deterministic result for identical source',()=>{const s=minimalGroupFixture();assert.deepEqual(run(s),run(s));});
