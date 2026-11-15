import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

export function fixture({ body, extra = '', registration, packages = true, packageCondition = '' } = {}) {
  return new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${packages ? `<PackageReference Include="Dapper" Version="2.1.28" ${packageCondition}/>` : ''}<PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.6"/><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>`],
    ['App/Program.cs', `using Refit; using Microsoft.Extensions.DependencyInjection;
var builder=WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<IKrediSkorlamaApi>();
${registration ?? 'builder.Services.AddScoped<System.Data.IDbConnection>(_ => new Microsoft.Data.SqlClient.SqlConnection(""));'}
builder.Services.AddScoped<IKrediRiskServisi,KrediRiskServisi>();
var app=builder.Build(); app.MapControllers();`],
    ['App/Api.cs', `using Refit; using System.Threading.Tasks;
public class Skor { public int Deger {get;set;} }
public interface IKrediSkorlamaApi {
${'\n'.repeat(5)} [Get("/skor/{tckn}")] Task<Skor> GetSkorAsync(string tckn);
}`],
    ['App/Controller.cs', `using Microsoft.AspNetCore.Mvc; using System.Threading.Tasks;
[Route("risk")] public class RiskController:Controller {
 private readonly IKrediRiskServisi service; public RiskController(IKrediRiskServisi value){service=value;}
 [HttpPost] public Task<int> Save(int id,string tckn)=>service.HesaplaRiskVeKaydetAsync(id,tckn);
}`],
    ['App/KrediRiskServisi.cs', `using Dapper; using System.Data; using System.Threading.Tasks; using Microsoft.Data.SqlClient;
public interface IKrediRiskServisi { Task<int> HesaplaRiskVeKaydetAsync(int id,string tckn); }
public class KrediRiskServisi:IKrediRiskServisi {
 private readonly IKrediSkorlamaApi _skorApi; private readonly IDbConnection _connection;
 public KrediRiskServisi(IKrediSkorlamaApi skorApi,IDbConnection connection){_skorApi=skorApi;_connection=connection;}
${'\n'.repeat(12)} public async Task<int> HesaplaRiskVeKaydetAsync(int id,string tckn) {
${body ?? positiveBody}
 }
 ${extra}
}`],
  ]);
}
export const positiveBody = `
  var skor = await _skorApi.GetSkorAsync(tckn);

  var parameters = new DynamicParameters();
  parameters.Add("@Id", id);
  parameters.Add("@Skor", skor.Deger);
  parameters.Add("@Amount", id);
  parameters.Add("@RiskPuani", dbType: DbType.Int32, direction: ParameterDirection.Output);

  await _connection.ExecuteAsync(
      "sp_KrediRiskHesapla",
      parameters,
      commandType: CommandType.StoredProcedure
  );

  return parameters.Get<int>("@RiskPuani");`;
export const run = options => createConfidenceMapper(fixture(options), { semantic:true, efModel:null })({id:'cov36',page:'/risk',selector:'POST /risk',interaction:'request'});

test('R34 positive: Refit then multiline Dapper SP with local DynamicParameters', () => {
  const result = run();
  const sp = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'sp_KrediRiskHesapla');
  assert.ok(sp?.confidence >= .92, JSON.stringify(result.links));
  assert.equal(sp.line, 29);
  assert.equal(sp.targetKind, 'STORED_PROCEDURE');
  assert.equal(result.links.filter(l => l.kind === 'TABLE').length, 1);
  assert.equal(result.links.find(l => l.kind === 'REFIT')?.line,9);
  assert.equal(result.links.find(l => l.kind === 'EXTERNAL_SERVICE')?.line,20);
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'), JSON.stringify(result.links));
  assert.ok(result.links.find(l => l.kind === 'SERVICE')?.confidence >= .92);
  assert.equal(result.links.find(l => l.kind === 'SERVICE')?.line,18);
  assert.ok(!sp.reasons.includes('HTTP_WRITE_TARGET_UNVERIFIED'));
});

for (const method of ['Execute', 'QueryAsync<int>', 'Query<int>', 'QueryFirstAsync<int>', 'QuerySingle<int>', 'Query', 'QueryAsync', 'QueryFirst', 'QuerySingleAsync']) {
  test('R34 positive: SP overload '+method, () => {
    const result = run({body:positiveBody.replace('ExecuteAsync(', method+'(')});
    assert.equal(result.links.find(l => l.targetKind === 'STORED_PROCEDURE')?.confidence, .92, JSON.stringify(result.links));
  });
}
test('R34 positive: positional commandType and AddDynamicParams', () => {
  const result = run({body:positiveBody.replace('parameters.Add("@Id", id);', 'parameters.AddDynamicParams(new { Id = id });').replace('parameters,\n      commandType: CommandType.StoredProcedure','parameters, null, null, CommandType.StoredProcedure')});
  assert.equal(result.links.find(l => l.targetKind === 'STORED_PROCEDURE')?.confidence, .92, JSON.stringify(result.links));
  assert.equal(result.links.filter(l => l.kind === 'UNRESOLVED').length, 0);
});
const simple = 'await _connection.ExecuteAsync("sp_KrediRiskHesapla", new { Id=id }, commandType:CommandType.StoredProcedure); return 0;';
for (const [name, options] of [
  ['missing commandType', {body:simple.replace(', commandType:CommandType.StoredProcedure','')}],
  ['variable commandType', {body:'var mode=CommandType.StoredProcedure; '+simple.replace('commandType:CommandType.StoredProcedure','commandType:mode')}],
  ['variable SP', {body:'var name="sp_KrediRiskHesapla"; '+simple.replace('"sp_KrediRiskHesapla",','name,')}],
  ['concatenated SP', {body:simple.replace('"sp_KrediRiskHesapla",','"sp_"+"KrediRiskHesapla",')}],
  ['conditional two SPs', {body:'if(id>0){'+simple.replace('return 0;','')+'}else{'+simple.replace('sp_KrediRiskHesapla','sp_Diger').replace('return 0;','')+'}return 0;'}],
  ['unknown local connection config', {body:'var cfg=tckn; using var conn=new SqlConnection(cfg); '+simple.replace('_connection.','conn.')}],
  ['reassigned local connection', {body:'var conn=new SqlConnection(""); conn=new SqlConnection(tckn); '+simple.replace('_connection.','conn.')}],
  ['mutated local connection string', {body:'var conn=new SqlConnection(""); conn.ConnectionString=tckn; '+simple.replace('_connection.','conn.')}],
  ['source ExecuteAsync', {body:'await ExecuteAsync("sp_KrediRiskHesapla", new {Id=id}, commandType:CommandType.StoredProcedure); return 0;',extra:'private Task<int> ExecuteAsync(string sql,object param,CommandType commandType)=>Task.FromResult(0);'}],
  ['missing Dapper package', {packages:false,body:simple}],
  ['conditional Dapper package', {packageCondition:'Condition="false"',body:simple}],
  ['missing connection registration', {registration:'',body:simple}],
  ['unresolved connection factory', {registration:'builder.Services.AddScoped<System.Data.IDbConnection>(sp => sp.GetRequiredService<System.Data.IDbConnection>());',body:simple}],
]) test('R34 fail-closed: '+name, () => {
  const result=run(options);
  assert.ok(!result.links.some(l => l.targetKind === 'STORED_PROCEDURE' && l.confidence >= .9), JSON.stringify(result.links));
  if(name==='conditional two SPs'){
    const procedures=result.links.filter(l=>l.targetKind==='STORED_PROCEDURE');
    assert.ok(procedures.length>0);
    assert.ok(procedures.every(l=>l.reasons.includes('SQL_EXECUTION_PATH_UNVERIFIED')&&!l.reasons.includes('DAPPER_BINDING_UNVERIFIED')));
  }
});
test('R34 fail-closed: source parameter bag Add remains application code', () => {
  const result=run({body:'var parameters=new CustomBag(); parameters.Add("x",id); return 0;',extra:'',});
  assert.ok(result.links.some(l => l.symbol === 'Add' && l.kind === 'UNRESOLVED'), JSON.stringify(result.links));
});
test('R34 parameter bag passed to source helper preserves continuation and SP', () => {
  const result=run({body:'var parameters=new DynamicParameters(); parameters.Add("@Id",id); return await SaveParameters(parameters);',extra:'private async Task<int> SaveParameters(DynamicParameters parameters){ await _connection.ExecuteAsync("sp_Helper",parameters,commandType:CommandType.StoredProcedure); return 0; }'});
  assert.ok(result.links.some(l => l.symbol?.includes('SaveParameters') && ['SERVICE','REPOSITORY'].includes(l.kind)), JSON.stringify(result.links));
  assert.ok(result.links.some(l => l.symbol === 'sp_Helper' && l.targetKind === 'STORED_PROCEDURE'), JSON.stringify(result.links));
  assert.ok(!result.links.some(l => l.symbol === 'Add' && l.kind === 'UNRESOLVED'));
});

test('R34 positive: positional synchronous Query overload', () => {
  const result=run({body:positiveBody.replace('ExecuteAsync(', 'Query<int>(').replace('parameters,\n      commandType: CommandType.StoredProcedure','parameters, null, true, null, CommandType.StoredProcedure')});
  assert.equal(result.links.find(l => l.targetKind === 'STORED_PROCEDURE')?.confidence, .92);
});

test('R34 source extension ExecuteAsync cannot certify a Dapper SP target', () => {
  const sources=fixture({body:simple});
  sources.set('App/CustomSql.cs', 'using System.Data; using System.Threading.Tasks; public static class CustomSql { public static Task<int> ExecuteAsync(this IDbConnection connection,string sql,object param,CommandType commandType) => Task.FromResult(0); }');
  const result=createConfidenceMapper(sources,{semantic:true,efModel:null})({id:'source-extension',page:'/risk',selector:'POST /risk',interaction:'request'});
  assert.ok(!result.links.some(l=>l.targetKind==='STORED_PROCEDURE' && l.confidence>=.9));
  assert.ok(result.chainConfidence<.9,JSON.stringify(result.links));
});

for(const [name,body,extra] of [
  ['source DynamicParameters', 'var parameters=new DynamicParameters(); parameters.Add("x",id); return 0;', 'public class DynamicParameters { public void Add(string name,int value) {} }'],
  ['reassigned bag', 'var parameters=new DynamicParameters(); parameters=new DynamicParameters(); parameters.Add("x",id); return 0;', ''],
  ['invalid Get arity', 'var parameters=new DynamicParameters(); parameters.Get("x"); return 0;', ''],
  ['unknown Add argument', 'var parameters=new DynamicParameters(); parameters.Add("x",unknown:id); return 0;', ''],
]) test('R34 parameter model fails closed: '+name, () => {
  const result=run({body,extra});
  assert.ok(result.links.some(l=>l.kind==='UNRESOLVED' || name==='source DynamicParameters' && l.symbol?.startsWith('DynamicParameters.Add(')), JSON.stringify(result.links));
});

test('R34 positive: named SQL and reordered commandType slots', () => {
  const result=run({body:'await _connection.ExecuteAsync(param:new { Id=id }, commandType:CommandType.StoredProcedure, sql:"sp_Named"); return 0;'});
  assert.equal(result.links.find(l=>l.symbol==='sp_Named')?.confidence,.92,JSON.stringify(result.links));
});

test('R34 ADO multiline procedure literal and local parameter collection', () => {
  const body='using var conn=new SqlConnection(""); using var cmd=new SqlCommand(\n  "sp_Ado", conn); cmd.CommandType=CommandType.StoredProcedure; cmd.Parameters.AddWithValue("@Id",id); return cmd.ExecuteNonQuery();';
  const result=run({body});
  const sp=result.links.find(l=>l.symbol==='sp_Ado');
  assert.equal(sp?.confidence,.92,JSON.stringify(result.links));
  assert.equal(sp.line,20);
  assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'));
});
