import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEfModel } from '../scripts/conf-efmodel/index.mjs';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

// Independent fixture: deliberately includes misleading same-type contexts,
// detached rows, flow merges and SaveChanges on the wrong side of a mutation.
const source = `using Microsoft.EntityFrameworkCore;
using System.Linq;
using System.Threading.Tasks;
namespace Tracker;
public class Row { public int Id {get;set;} public int Value {get;set;} }
public class Event { public int Id {get;set;} }
public class Store : DbContext {
 public DbSet<Row> Rows {get;set;} public DbSet<Event> Events {get;set;}
 protected override void OnModelCreating(ModelBuilder b) { b.Entity<Row>().ToTable("Rows", "app"); b.Entity<Event>().ToTable("Events", "app"); }
}
public class Holder { public Store Db=new Store(); }
public class Repository {
 readonly Store db; readonly Store other;
 public Holder Current => new Holder();
 public void Find() { var row=db.Rows.Find(1); if(row==null) return; row.Value=2; db.SaveChanges(); }
 public async Task Async() { var row=await db.Rows.FirstAsync(); row.Value++; await db.SaveChangesAsync(); }
 public void Alias() { var ctx=db; var row=ctx.Rows.Single(); row.Value+=1; ctx.SaveChanges(); }
 public void LocalContext() { using var ctx=new Store(); var row=ctx.Rows.First(); row.Value=1; ctx.SaveChanges(); }
 public void List() { var rows=db.Rows.Where(r=>r.Id>0).ToList(); foreach(var row in rows) row.Value++; db.SaveChanges(); }
 public void Insert() { db.Rows.Add(new Row()); db.SaveChanges(); }
 public void Delete() { db.Rows.Remove(new Row()); db.SaveChanges(); }
 public void Many() { var row=db.Rows.First(); row.Value--; db.Events.Add(new Event()); db.SaveChanges(); }
 public void Detached() { var row=db.Rows.AsNoTracking().First(); row.Value=1; db.SaveChanges(); }
 public void DetachedWithInsert() { var row=db.Rows.AsNoTracking().First(); row.Value=1; db.Events.Add(new Event()); db.SaveChanges(); }
 public void WrongInstance() { var row=db.Rows.First(); row.Value=1; other.SaveChanges(); }
 public void SaveBefore() { var row=db.Rows.First(); db.SaveChanges(); row.Value=1; }
 public void ConditionalSave(bool flag) { var row=db.Rows.First(); row.Value=1; if(flag) db.SaveChanges(); }
 public void Unknown(Row row) { row.Value=1; db.SaveChanges(); }
 public void Replaced(Row input) { var row=db.Rows.First(); row=input; row.Value=1; db.SaveChanges(); }
 public void FlowMerge(Row input, bool flag) { var row=db.Rows.First(); if(flag) row=input; row.Value=1; db.SaveChanges(); }
 public void SaveOnly() { db.SaveChanges(); }
 public void Opaque() { var row=db.Rows.First(); row.Value=1; Helper(db); db.SaveChanges(); }
 void Helper(Store ctx) { ctx.Events.Add(new Event()); }
 public void DistinctSave() { db.Rows.Add(new Row()); other.Events.Add(new Event()); db.SaveChanges(); other.SaveChanges(); }
 public void MissingSave() { db.Rows.Add(new Row()); other.Events.Add(new Event()); db.SaveChanges(); }
 public void ReassignedContext() { var ctx=db; var row=ctx.Rows.First(); row.Value=1; ctx=other; ctx.SaveChanges(); }
 public void TrackerUnknown() { var row=db.Rows.First(); row.Value=1; db.ChangeTracker.Clear(); db.SaveChanges(); }
 public void DetectionDisabled() { var row=db.Rows.First(); row.Value=1; db.ChangeTracker.AutoDetectChangesEnabled=false; db.SaveChanges(); }
 public void EscapeBeforeSave(bool flag) { var row=db.Rows.First(); row.Value=1; if(flag) return; db.SaveChanges(); }
 public void TrackerTransition() { var row=new Row(); db.Rows.Add(row); db.Rows.Remove(row); db.SaveChanges(); }
 public void UnstableOwner() { var row=Current.Db.Rows.First(); row.Value=1; Current.Db.SaveChanges(); }
 public object Filter(bool a, bool b) { var rows=db.Rows.ToList(); var result=rows.AsEnumerable(); if(a) result=result.Where(r=>r.Id>0); if(b) result=result.OrderBy(r=>r.Id); return result.ToList(); }
 public object FilterReplaced(System.Collections.Generic.IEnumerable<Row> input, bool flag) { var rows=db.Rows.AsEnumerable(); if(flag) rows=input; return rows.ToList(); }
}
`;
const sources = text => new Map([
 ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
 ['App/Source.cs', text]
]);
let result;
test.before(() => {
 const root=mkdtempSync(join(tmpdir(),'trace-tracker-'));
 try {
  const binaries=discoverConfMapMetadata(root,sources(source)).semanticBinaries;
  result=buildEfModel(sources(source),{binaries});
  assert.equal(result.projects[0].errors,0);
 } finally { rmSync(root,{recursive:true,force:true}); }
});
const method=name=>result.methods.find(m=>m.type==='Tracker.Repository'&&m.method===name);
for(const name of ['Find','Async','Alias','LocalContext','List','Insert','Delete','Many','DistinctSave']) {
 test('tracker resolves bound local writes and the same instance save: '+name,()=>{
  const m=method(name); assert.equal(m.status,'RESOLVED',JSON.stringify(m.reasons));
  assert.ok(m.effects.every(e=>e.status==='RESOLVED'&&e.confidence>=.9));
  const op = name==='Insert' ? 'INSERT' : name==='Delete' ? 'DELETE' : name==='DistinctSave' ? 'INSERT' : 'UPDATE';
  assert.ok(m.effects.some(e=>e.op===op),name+' must preserve '+op);
  assert.ok(m.reasons.includes('EF_LOCAL_TRACKER_EFFECTS_RESOLVED'));
 });
}
test('all proven tables and operations survive a multi-table write',()=>{
 assert.deepEqual(method('Many').effects.map(e=>[e.table,e.op]).sort(),[['Events','INSERT'],['Rows','READ'],['Rows','UPDATE']]);
});
test('semantic root-preserving conditional filters keep the same table; external replacements do not',()=>{
 assert.equal(method('Filter').status,'RESOLVED');
 assert.deepEqual(method('Filter').effects.map(e=>[e.table,e.op]),[['Rows','READ']]);
 assert.equal(method('FilterReplaced').status,'UNVERIFIED');
 assert.ok(method('FilterReplaced').reasons.includes('EF_LOCAL_FLOW_UNRESOLVED'));
});
for(const name of ['WrongInstance','SaveBefore','ConditionalSave','Unknown','Replaced','FlowMerge','SaveOnly','Opaque','MissingSave','ReassignedContext','TrackerUnknown','DetectionDisabled','EscapeBeforeSave','TrackerTransition','UnstableOwner']) {
 test('tracker uncertainty never promotes a data continuation: '+name,()=>{
  const m=method(name); assert.equal(m.status,'UNVERIFIED');
  assert.ok(m.effects.every(e=>e.confidence<.7));
 });
}
test('AsNoTracking mutations emit no UPDATE, including alongside a separately proven insert',()=>{
 for(const name of ['Detached','DetachedWithInsert']) {
  assert.ok(!method(name).effects.some(e=>e.op==='UPDATE'));
  assert.ok(method(name).reasons.includes('EF_NO_TRACKING_MUTATION_IGNORED'));
 }
 assert.equal(method('Detached').status,'UNVERIFIED');
 assert.equal(method('DetachedWithInsert').status,'RESOLVED');
});
