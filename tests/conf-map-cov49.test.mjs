import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import publicCodes from '../packages/cli/src/trace-map-public-codes.js';
import { real4, real2, real6, input4, input2, input6 } from './fixtures/conf-map-cov49-real.mjs';

const emptyPackages = mkdtempSync(join(tmpdir(),'trace-cov49-no-packages-'));
const savedPackages = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = emptyPackages;
test.after(() => { if (savedPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES=savedPackages; rmSync(emptyPackages,{recursive:true,force:true}); });
const metadata = {types:[],assemblies:[],semanticBinaries:[]};
// Measured from the exact pre-change mapper/backend, with these same sources
// and an empty package cache; unrelated pre-existing caps are retained.
const baseline = JSON.parse(readFileSync(new URL('./fixtures/conf-map-cov49-positive-baseline.json',import.meta.url),'utf8')).cases;
const run = (s,input) => createConfidenceMapper(s,{semantic:true,metadata})(input);
const edit = (s,file,from,to) => { assert.ok(s.get(file)?.includes(from),'mutation: '+from); s.set(file,s.get(file).replace(from,to)); return s; };
const noReason = (r,reason) => assert.ok(!r.links.some(l=>l.reasons.includes(reason)),JSON.stringify(r.links));
const capped = (r,kinds,reason) => {
  for (const kind of kinds) {
    const rings = r.links.filter(l=>l.kind===kind&&l.symbol);
    assert.ok(rings.length,kind+' ring missing: '+JSON.stringify(r.links));
    assert.ok(rings.every(l=>l.confidence<=.65&&l.reasons.includes(reason)),JSON.stringify(rings));
  }
};
const confidence = r => r.links.map(l=>[l.kind,l.file,l.symbol,l.confidence]);
const handlerFile = 'Web/Services/AccountApi.cs';
const rewrite = 'req.RequestUri = new Uri(req.RequestUri!, "/api/legacy/accounts/close");';
const header = 'req.Headers.Add("X-Trace", "local");';

test('R42 reasons remain visible in the public report',()=>{
  for (const reason of ['HTTP_MESSAGE_HANDLER_REWRITES_REQUEST','HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED','EF_INTERCEPTOR_EFFECT_UNVERIFIED','ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE']) assert.ok(publicCodes.has(reason),reason);
});

test('R42a disclosed ext-04: rewriting handler caps REFIT/API_ACTION with explicit reason, without package cache',()=>{
  capped(run(real4(),input4),['REFIT','API_ACTION'],'HTTP_MESSAGE_HANDLER_REWRITES_REQUEST');
});
test('R42a header-only positive sister preserves every ring confidence',()=>{
  const safe=edit(real4(),handlerFile,rewrite,header);
  const b=run(safe,input4);
  assert.ok(b.links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.9));
  assert.deepEqual(confidence(b),baseline.ext_04); noReason(b,'HTTP_MESSAGE_HANDLER_REWRITES_REQUEST');
});
for (const [name,registration,body] of [
  ['factory','.AddHttpMessageHandler(sp => new LegacyRouteHandler())',rewrite],
  ['primary','.ConfigurePrimaryHttpMessageHandler(() => new LegacyRouteHandler())',rewrite],
  ['method','.AddHttpMessageHandler<LegacyRouteHandler>()','req.Method = HttpMethod.Get;'],
  ['conditional URI','.AddHttpMessageHandler<LegacyRouteHandler>()','if (req.Headers.Contains("X-Legacy")) '+rewrite],
  ['conditional cached response','.AddHttpMessageHandler<LegacyRouteHandler>()','if (req.Headers.Contains("X-Cache")) return cachedResponse;'],
  ['short circuit','.AddHttpMessageHandler<LegacyRouteHandler>()','return Task.FromResult(new HttpResponseMessage());']
]) test('R42a '+name+' cannot certify declared destination',()=>{
  const s=real4(); edit(s,'Web/Program.cs','.AddHttpMessageHandler<LegacyRouteHandler>()',registration);
  edit(s,handlerFile,rewrite,body);
  if (name==='short circuit') edit(s,handlerFile,'return base.SendAsync(req, ct);','');
  capped(run(s,input4),['REFIT','API_ACTION'],'HTTP_MESSAGE_HANDLER_REWRITES_REQUEST');
});
test('R42a unavailable registered handler stays explicitly unverified',()=>{
  const s=real4(); s.set(handlerFile,s.get(handlerFile).split('public class LegacyRouteHandler')[0]);
  capped(run(s,input4),['REFIT','API_ACTION'],'HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED');
});
test('R42a unregistered rewriting handler does not affect the client',()=>{
  const a=real4();edit(a,'Web/Program.cs','.AddHttpMessageHandler<LegacyRouteHandler>()','');
  const b=new Map(a);edit(b,handlerFile,rewrite,header);
  assert.deepEqual(confidence(run(a,input4)),confidence(run(b,input4)));
});
test('R42a typed HttpClient wrapper and API target retain the handler cap after backend upgrades',()=>{
  const s=real4();
  edit(s,'Web/Program.cs','AddRefitClient<IAccountApi>()','AddHttpClient<IAccountApi,AccountApi>()');
  edit(s,handlerFile,'public interface IAccountApi { [Post("/api/v2/accounts/close")] Task CloseAsync([Body] int id); }',
    `public interface IAccountApi { Task CloseAsync(int id); }
public class AccountApi(HttpClient client) : IAccountApi { public async Task CloseAsync(int id) { await client.PostAsJsonAsync("/api/v2/accounts/close",id); } }`);
  const r=run(s,input4);
  const wrappers=r.links.filter(l=>l.kind==='SERVICE'&&l.symbol?.startsWith('AccountApi.'));
  assert.ok(wrappers.length,JSON.stringify(r.links));
  assert.ok(wrappers.every(l=>l.confidence<=.65&&l.reasons.includes('HTTP_MESSAGE_HANDLER_REWRITES_REQUEST')),JSON.stringify(wrappers));
  capped(r,['API_ACTION'],'HTTP_MESSAGE_HANDLER_REWRITES_REQUEST');
});
test('R42a another registered client does not contaminate the represented Refit client',()=>{
  const s=real4();
  edit(s,'Web/Program.cs','.AddHttpMessageHandler<LegacyRouteHandler>()','');
  edit(s,'Web/Program.cs','builder.Services.AddScoped<AccountService>();','builder.Services.AddRefitClient<IOtherApi>().AddHttpMessageHandler<LegacyRouteHandler>(); builder.Services.AddScoped<AccountService>();');
  s.set('Web/Other.cs','using Refit; namespace Web.Services; public interface IOtherApi { [Get("/other")] Task Read(); }');
  noReason(run(s,input4),'HTTP_MESSAGE_HANDLER_REWRITES_REQUEST');
});

const interceptorFile='Web/Data/MakerCheckerInterceptor.cs';
const auditOnly=`using Microsoft.EntityFrameworkCore.Diagnostics; namespace Web.Data;
public class MakerCheckerInterceptor : SaveChangesInterceptor {
 public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result) {
  foreach (var entry in eventData.Context.ChangeTracker.Entries<CreditLimit>()) entry.Entity.CreatedAt = DateTime.UtcNow;
  return result;
 }
}`;
test('R42b disclosed ext-02: data rings carry interceptor reason even if already uncertain',()=>{
  capped(run(real2(),input2),['DBSET','TABLE'],'EF_INTERCEPTOR_EFFECT_UNVERIFIED');
});
test('R42b CreatedAt-only positive sister preserves every ring confidence',()=>{
  const safe=real2();safe.set(interceptorFile,auditOnly);
  const clean=new Map(safe); edit(clean,'Web/Program.cs','.AddInterceptors(new MakerCheckerInterceptor())','');
  const a=run(clean,input2),b=run(safe,input2);
  assert.deepEqual(confidence(b),confidence(a)); assert.deepEqual(confidence(b),baseline.ext_02); noReason(b,'EF_INTERCEPTOR_EFFECT_UNVERIFIED');
});
test('R42b unavailable interceptor fails closed',()=>{
  const s=real2();s.delete(interceptorFile);
  capped(run(s,input2),['DBSET','TABLE'],'EF_INTERCEPTOR_EFFECT_UNVERIFIED');
});
test('R42b OnConfiguring registration is bound to the affected context',()=>{
  const s=real2(); edit(s,'Web/Program.cs','.AddInterceptors(new MakerCheckerInterceptor())','');
  edit(s,'Web/Data/BankDbContext.cs','public DbSet<CreditLimit>', 'protected override void OnConfiguring(DbContextOptionsBuilder options) { options.AddInterceptors(new MakerCheckerInterceptor()); } public DbSet<CreditLimit>');
  capped(run(s,input2),['DBSET','TABLE'],'EF_INTERCEPTOR_EFFECT_UNVERIFIED');
});
for (const [name,body] of [
  ['state only','foreach(var e in eventData.Context.ChangeTracker.Entries<CreditLimit>()) e.State = EntityState.Unchanged;'],
  ['additional entity only','eventData.Context.Set<PendingApproval>().Add(new PendingApproval());']
]) test('R42b '+name+' is a non-audit effect',()=>{
  const s=real2();s.set(interceptorFile,`using Microsoft.EntityFrameworkCore; using Microsoft.EntityFrameworkCore.Diagnostics; namespace Web.Data;
public class MakerCheckerInterceptor : SaveChangesInterceptor { public override int SavedChanges(SaveChangesCompletedEventData eventData, int result) { ${body} return result; } }`);
  capped(run(s,input2),['DBSET','TABLE'],'EF_INTERCEPTOR_EFFECT_UNVERIFIED');
});
test('R42b interceptor registered on another DbContext leaves this data path unchanged',()=>{
  const s=real2();edit(s,'Web/Program.cs','.AddInterceptors(new MakerCheckerInterceptor())','');
  edit(s,'Web/Program.cs','builder.Services.AddScoped<CreditService>();','builder.Services.AddDbContext<OtherDb>(o => o.AddInterceptors(new MakerCheckerInterceptor())); builder.Services.AddScoped<CreditService>();');
  s.set('Web/Data/OtherDb.cs','using Microsoft.EntityFrameworkCore; namespace Web.Data; public class OtherDb : DbContext {}');
  noReason(run(s,input2),'EF_INTERCEPTOR_EFFECT_UNVERIFIED');
});

const filterFile='Web/Services/FreezeWindowFilter.cs';
const resultAssignment='context.Result = new StatusCodeResult(423);';
const filterReason='ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE';
test('R42c disclosed ext-06: applied action filter has explicit reason',()=>{
  const r=run(real6(),input6);
  const actions=r.links.filter(l=>['WEB_ACTION','API_ACTION'].includes(l.kind)&&l.symbol?.includes('.Approve('));
  assert.ok(actions.length,JSON.stringify(r.links));
  assert.ok(actions.every(l=>l.confidence<=.65&&l.reasons.includes(filterReason)),JSON.stringify(actions));
});
test('R42c log-only positive sister preserves every ring confidence',()=>{
  const safe=real6(); edit(safe,filterFile,'public Task OnActionExecutionAsync','public async Task OnActionExecutionAsync');
  edit(safe,filterFile,resultAssignment,'Console.WriteLine("Action");'); edit(safe,filterFile,'return Task.CompletedTask;','await next();');
  const clean=new Map(safe);
  for (const f of [...clean.keys()].filter(f=>f.endsWith('Controller.cs'))) edit(clean,f,'[ServiceFilter(typeof(FreezeWindowFilter))]','');
  const a=run(clean,input6),b=run(safe,input6);
  assert.deepEqual(confidence(b),confidence(a));assert.deepEqual(confidence(b),baseline.ext_06);noReason(b,filterReason);
});
for (const [name,attribute] of [['TypeFilter','[TypeFilter(typeof(FreezeWindowFilter))]'],['attribute','[FreezeWindow]'],['controller','']]) test('R42c '+name+' application cannot certify execution',()=>{
  const s=real6(); const file='Web/Areas/Retail/Controllers/TransferController.cs';
  edit(s,file,'[ServiceFilter(typeof(FreezeWindowFilter))]',attribute);
  if(name==='attribute') edit(s,filterFile,'class FreezeWindowFilter : IAsyncActionFilter','class FreezeWindowAttribute : ActionFilterAttribute');
  if(name==='controller') edit(s,file,'[Area("Retail")]','[Area("Retail")] [ServiceFilter(typeof(FreezeWindowFilter))]');
  const r=run(s,input6);assert.ok(r.links.some(l=>['WEB_ACTION','API_ACTION'].includes(l.kind)&&l.reasons.includes(filterReason)),JSON.stringify(r.links));
});
test('R42c global conditional Result assignment is scoped to its MVC host',()=>{
  const s=real6();for(const f of [...s.keys()].filter(f=>f.endsWith('Controller.cs'))) edit(s,f,'[ServiceFilter(typeof(FreezeWindowFilter))]','');
  edit(s,'Web/Program.cs','AddControllersWithViews()','AddControllersWithViews(options => options.Filters.Add<FreezeWindowFilter>())');
  edit(s,filterFile,resultAssignment,'if (DateTime.UtcNow.Hour < 9) '+resultAssignment);
  const r=run(s,input6);assert.ok(r.links.some(l=>['WEB_ACTION','API_ACTION'].includes(l.kind)&&l.reasons.includes(filterReason)),JSON.stringify(r.links));
});
test('R42c an unapplied short-circuit filter cannot cap an action',()=>{
  const s=real6();for(const f of [...s.keys()].filter(f=>f.endsWith('Controller.cs'))) edit(s,f,'[ServiceFilter(typeof(FreezeWindowFilter))]','');
  noReason(run(s,input6),filterReason);
});
