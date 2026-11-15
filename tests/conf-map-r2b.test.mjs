import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const sql = 'using(var conn=new SqlConnection("")){using(var cmd=new SqlCommand("SELECT * FROM Entries",conn)){return cmd.ExecuteScalar();}}';
function run({name='EntryService',contract=name,bases='',extra='',ef=false}={}) {
 const sources=new Map([
  ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
  ['App/Source.cs',`using Microsoft.AspNetCore.Mvc; using System.Data.SqlClient; using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Route("entries")] public class EntryController:Controller {private readonly ${contract} store;public EntryController(${contract} value){store=value;}
[HttpGet("")] public object Index()=>View();[HttpGet("read")] public object Read()=>store.Read();}
public class ${name}${bases} {${ef?'private readonly Database db;public '+name+'(Database value){db=value;}':''}public object Read(){${ef?'return db.Entries.Find(1);':sql}}}
[Table("Entries")] public class Entry {public int Id {get;set;}}
public class Database:DbContext {public DbSet<Entry> Entries {get;set;}}
${extra}`],
  ['App/Program.cs',`using Example;using Microsoft.Extensions.DependencyInjection;var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();builder.Services.AddScoped<Database>();builder.Services.AddScoped<${contract}${contract===name?'':','+name}>();var app=builder.Build();app.MapControllers();app.Run();`],
  ['App/Views/Entry/Index.cshtml','<a id="go" href="/entries/read">Read</a>']
 ]);
 return createConfidenceMapper(sources,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:[]}})({id:'r2b',page:'/entries',selector:'#go',interaction:'click'});
}
function role(r,name,kind,{ef=false}={}) {
 const methodLinks=r.links.filter(l=>l.symbol?.includes(name+'.Read'));
 assert.ok(methodLinks.length>0);
 assert.deepEqual([...new Set(methodLinks.map(l=>l.kind))],[kind]);
 assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='Entries'));
 if(ef)assert.ok(r.links.some(l=>l.kind==='DBSET'));
}
for(const name of ['EntryService','EntryServices','EntryServis','EntryServisi','EntryServisleri','entrysErViCe','entrysErViSlErI']) {
 for(const ef of [false,true])test('R2b explicit service role keeps '+name+' '+(ef?'EF':'SQL'),()=>role(run({name,ef}),name,'SERVICE',{ef}));
}
for(const ef of [false,true])test('R2b roleless implementation of IService keeps SERVICE '+(ef?'EF':'SQL'),()=>{
 const name='EntryGateway';
 role(run({name,contract:'IEntryService',bases:':IEntryService',extra:'public interface IEntryService {object Read();}',ef}),name,'SERVICE',{ef});
});
test('R2b inherited service interface keeps SERVICE',()=>{
 role(run({name:'EntryGateway',bases:':BaseLogic',extra:'public interface IEntryService {}public class BaseLogic:IEntryService {}'}),'EntryGateway','SERVICE');
});
test('R2b derived interface retains service contract role',()=>{
 role(run({name:'EntryGateway',contract:'IDataPort',bases:':IDataPort',extra:'public interface IEntryService {object Read();}public interface IDataPort:IEntryService {}'}),'EntryGateway','SERVICE');
});
test('R2b generic qualified service interface keeps SERVICE',()=>{
 role(run({name:'EntryGateway',contract:'Example.IEntryService<Entry>',bases:':Example.IEntryService<Entry>',extra:'public interface IEntryService<T> {object Read();}'}),'EntryGateway','SERVICE');
});
for(const name of ['EntryRepository','EntryDal','EntryStore','EntryDao','EntryGateway','EntryProvider','Entries'])test('R2b other data class still upgrades '+name,()=>role(run({name}),name,'REPOSITORY'));
test('R2b Deposu with DbContext still upgrades',()=>role(run({name:'EntryDeposu',ef:true}),'EntryDeposu','REPOSITORY',{ef:true}));
test('R2b historical repository interface wins over service name',()=>{
 role(run({name:'EntryService',contract:'IEntryRepository',bases:':IEntryRepository',extra:'public interface IEntryRepository {object Read();}'}),'EntryService','REPOSITORY');
});
test('R2b historical repository class wins over service interface',()=>{
 role(run({name:'EntryRepository',contract:'IEntryService',bases:':IEntryService',extra:'public interface IEntryService {object Read();}'}),'EntryRepository','REPOSITORY');
});
