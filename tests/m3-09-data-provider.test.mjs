import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { readProcedureBody } from '../packages/multi-repo-workspace/src/confidence-sql.js';
import { real2, input2 } from './fixtures/conf-map-cov49-real.mjs';
import { dataFacts, GraphAssembler, evaluateEdge, hashEvidenceGraph, legacyCaseToFacts,
  nativeDataShadowPolicy, evaluateClaim, toConfMapV1, computeShadowDiff } from '../packages/evidence-graph/index.js';

const sha=s=>createHash('sha256').update(s).digest('hex');
const snapshot=s=>({snapshotHash:sha(JSON.stringify([...s])),sourceFiles:[...s].map(([file,text])=>({file,sha256:sha(text)})),projectIds:['App']});
const csproj='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9"/><PackageReference Include="Dapper" Version="2.1.66"/></ItemGroup></Project>';
function ef({body='return db.Entries.ToList();',other='',context='Database',setup='builder.Services.AddDbContext<Database>();'}={}) {
  return new Map([['App/App.csproj',csproj],['App/Source.cs',`using Microsoft.EntityFrameworkCore; using System.ComponentModel.DataAnnotations.Schema; using Dapper; using System.Data;
namespace Example;
[Table("Entries",Schema="ledger")] public class Entry {public int Id {get;set;}}
public class Database:DbContext {public DbSet<Entry> Entries {get;set;} protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Entries","ledger");}}
public class LedgerRepository {private readonly ${context} db; public LedgerRepository(${context} input){db=input;} public object Read(){${body}}}
${other}`],['App/Program.cs',`using Example; using Microsoft.EntityFrameworkCore; var builder=WebApplication.CreateBuilder(args); ${setup} var app=builder.Build();app.Run();`]]);
}
function sql(body='return conn.QueryAsync<Entry>("SELECT * FROM ledger.Entries");',parameters='') {
  const s=ef();s.set('App/Source.cs',`using Dapper; using System.Data; namespace Example; public class Entry {public int Id {get;set;}}
public class LedgerRepository {private readonly IDbConnection conn; public object Read(${parameters}) {${body}}}`);return s;
}
const link=(kind,file,line,symbol,confidence,reasons,extra={})=>({kind,file,line,symbol,confidence,reasons,...extra});
const missing=(kind,reason)=>({kind,file:null,line:null,symbol:null,confidence:0,reasons:[reason]});
function run(s,{semantic=true,typeName='LedgerRepository',efModel=null}={}) {
  const catalog=buildConfidenceCatalog(s,{semantic}), type=catalog.types.find(t=>t.name===typeName),method=type.methods.find(m=>m.name==='Read');
  const rows=[],links=[];
  createBackendMapper(catalog,s,{link,missing,efModel,onDataAnalysis:r=>rows.push(r)})({type,method,verb:'GET'},links);
  const snap=snapshot(s),facts=dataFacts(snap,rows),graph=GraphAssembler.ingest(facts);
  return {s,rows,links,snap,facts,graph,catalog,type,method};
}
function project(r,change=l=>l,rows=r.rows) {
  const links=r.links.filter(l=>['DBSET','ENTITY_CONFIG','TABLE'].includes(l.kind)).map(l=>change({...l,reasons:[...l.reasons]}));
  assert.ok(links.length);
  links.unshift(link('REPOSITORY',r.type.file,r.method.line,r.type.name+'.'+r.method.signature,.94,['SOURCE_METHOD']));
  const legacy={id:'data',evidenceClass:'STATIC_ESTIMATE',links,coreConfidence:.94,dataConfidence:Math.min(...links.map(l=>l.confidence)),dataApplicable:true,
    chainConfidence:Math.min(...links.map(l=>l.confidence)),reviewRequired:false};
  const facts=legacyCaseToFacts(r.snap,legacy,{nativeData:true,dataAnalysis:rows});
  const graph=GraphAssembler.ingest(facts),policy=nativeDataShadowPolicy(facts,legacy);
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const promotion=evaluateClaim(legacy.id,root,graph,policy),out=toConfMapV1(promotion,graph);
  return {legacy,facts,graph,policy,promotion,out,diff:computeShadowDiff(r.snap,legacy,promotion,out,{graph,policy})};
}
function low(r,code) {
  assert.ok(r.rows.length,'read-only export reached');
  assert.ok(r.facts.some(f=>f.type==='OBLIGATION'&&f.code===code),code);
  const p=project(r);
  assert.ok(p.out.chainConfidence<.90,'HIGH_WRONG=0');
  assert.ok([...p.graph.edges.values()].filter(e=>p.graph.nodes.get(e.to).attributes.nativeData).every(e=>evaluateEdge(e,p.graph,p.policy).confidence<.9));
  return p;
}

test('positive EF: local model facts, context identity, applied mapping, no scores or SQL values',()=>{
  const r=run(ef());assert.ok(r.rows.some(r=>r.efResolved));
  for(const kind of ['EF_CONTEXT','DBSET','ENTITY','ENTITY_CONFIG','TABLE'])assert.ok(r.facts.some(f=>f.type==='NODE'&&f.node.kind===kind),kind);
  assert.ok(r.facts.every(Object.isFrozen));assert.ok(r.rows.every(Object.isFrozen));
  assert.ok(!/"(?:confidence|score|legacyCap)":/.test(JSON.stringify(r.facts)));
  assert.ok(!r.facts.some(f=>f.type==='EVIDENCE'&&f.evidence.kind==='LEGACY_MAPPER'));
  assert.ok(r.facts.some(f=>f.type==='EDGE'&&f.edge.kind==='MAPS_TABLE'));
  const method=[...r.graph.nodes.values()].find(n=>n.kind==='METHOD');
  const native=evaluateClaim('ef-native',method.id,r.graph);
  assert.equal(native.trace.completeness,'COMPLETE');assert.equal(native.trace.chainConfidence,.94);
  const p=project(r);assert.ok(p.out.dataConfidence>=.9,JSON.stringify(p.diff.safety));
  assert.equal(p.diff.graph.legacyEvidenceCountByFamily.DATA,0);
});
test('negative 1: same entity in two schemas never selects a convenient table',()=>{
  const s=ef({context:'DbContext',other:'public class OtherDatabase:DbContext {public DbSet<Entry> Entries {get;set;} protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Entries","other");}}',body:'return db.Set<Entry>().ToList();',setup:'builder.Services.AddDbContext<Database>();builder.Services.AddDbContext<OtherDatabase>();'});
  const r=run(s);
  assert.ok(r.facts.some(f=>f.type==='OBLIGATION'&&f.code==='DATA_CONTEXT_UNRESOLVED'));
  const root=[...r.graph.nodes.values()].find(n=>n.kind==='METHOD');
  assert.ok(evaluateClaim('two-schema',root.id,r.graph).trace.chainConfidence<.9,'HIGH_WRONG=0');
  assert.ok(!r.facts.some(f=>f.type==='TERMINAL'),'no context can be selected without proof');
});
test('negative 2: interpolated and concatenated SQL cannot prove a table',()=>{
  for(const body of ['return conn.QueryAsync<Entry>($"SELECT * FROM {table}");','return conn.QueryAsync<Entry>("SELECT * FROM " + table);'])low(run(sql(body,'string table')),'DATA_DYNAMIC_SQL_UNVERIFIED');
});
test('negative 3: SP without source body has a missing terminal; one-table source body respects .92',()=>{
  const s=sql('return conn.QueryAsync<Entry>("ledger.ReadEntries",commandType:CommandType.StoredProcedure);');
  const absent=run(s);const missing=low(absent,'DATA_SP_BODY_MISSING');
  assert.ok(!missing.facts.some(f=>f.type==='TERMINAL'));
  s.set('App/ReadEntries.sql','CREATE PROCEDURE ledger.ReadEntries AS BEGIN SELECT * FROM ledger.Entries; END');
  const present=run(s),p=project(present);
  assert.equal(present.rows[0].sql[0].body.verified,true);
  assert.equal(readProcedureBody(s,'ledger.readentries','App'),null,'unknown database collation cannot erase identifier case');
  assert.ok(p.out.chainConfidence>=.9 && p.out.chainConfidence<=.92,JSON.stringify({safety:p.diff.safety,edges:[...p.graph.edges.values()].map(e=>[e.kind,evaluateEdge(e,p.graph,p.policy)]),root:p.promotion.rootNodeConfidence}));
  const sp=[...present.graph.nodes.values()].find(n=>n.kind==='STORED_PROCEDURE');assert.ok(sp);
  assert.equal(readProcedureBody(new Map([...s,['App/Duplicate.sql',s.get('App/ReadEntries.sql')]]),'ledger.ReadEntries','App'),null);
  s.set('App/ReadEntries.sql','CREATE PROCEDURE ledger.ReadEntries AS SELECT * FROM ledger.Entries; DELETE FROM ledger.Other;');
  low(run(s),'DATA_SP_BODY_MISSING');
});
test('negative 4: real SaveChanges interceptor remains an additional unresolved effect',()=>{
  const s=real2(),rows=[];const mapper=createConfidenceMapper(s,{semantic:true,efModel:null,metadata:{types:[],assemblies:[],semanticBinaries:[]},onDataAnalysis:r=>rows.push(r)});
  const legacy=mapper(input2),snap=snapshot(s),facts=dataFacts(snap,rows),graph=GraphAssembler.ingest(facts);
  assert.ok(rows.some(r=>r.interceptorReasons.length));
  assert.ok(facts.some(f=>f.type==='NODE'&&f.node.kind==='UNRESOLVED_EFFECT'&&f.node.attributes.effect==='SaveChanges/interceptor'));
  assert.ok(facts.some(f=>f.type==='EDGE'&&f.edge.kind==='MAY_AFFECT'));
  const bridged=legacyCaseToFacts(snap,legacy,{nativeData:true,dataAnalysis:rows}),g=GraphAssembler.ingest(bridged),policy=nativeDataShadowPolicy(bridged,legacy);
  const root=bridged.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const result=evaluateClaim('interceptor',root,g,policy);
  assert.ok(result.trace.chainConfidence<.9,'HIGH_WRONG=0');
  assert.equal(result.closure.complete,false);
  assert.ok(result.trace.requiredEffectIds.some(id=>g.nodes.get(id)?.attributes.effect==='SaveChanges/interceptor'));
  assert.ok([...graph.edges.values()].filter(e=>e.kind==='MAY_AFFECT').every(e=>evaluateEdge(e,graph).confidence<.9));
});
test('negative 5: unresolved Set<T> generic repository never binds T to an arbitrary entity',()=>{
  const s=ef();s.set('App/Source.cs',s.get('App/Source.cs').replace('class LedgerRepository','class LedgerRepository<T> where T:class').replace('db.Entries.ToList()','db.Set<T>().ToList()'));
  const r=run(s);low(r,'DATA_EF_EFFECTS_UNVERIFIED');
});
test('negative 6: missing EF semantics preserves the existing .55/.65 ceilings',()=>{
  const s=ef();s.set('App/App.csproj',csproj.replace(/<PackageReference[^>]+\/>/g,''));const r=run(s,{semantic:false});
  low(r,'DATA_TYPE_SEMANTICS_UNVERIFIED');
  const p=project(r);p.out.links.slice(1).forEach((l,i)=>assert.ok(l.confidence<=r.links.filter(l=>['DBSET','ENTITY_CONFIG','TABLE'].includes(l.kind))[i].confidence));
  const high=project(r,l=>({...l,confidence:.99}));assert.ok(high.out.chainConfidence<.9);
});
test('negative 7: Dapper SQL parameter has no literal grammar witness',()=>low(run(sql('return conn.QueryAsync<Entry>(sql);','string sql')),'DATA_DYNAMIC_SQL_UNVERIFIED'));
test('negative 8: exact context use and one DI registration cannot jump to another context schema',()=>{
  const s=ef({other:'public class OtherDatabase:DbContext {public DbSet<Entry> Entries {get;set;} protected override void OnModelCreating(ModelBuilder b){b.Entity<Entry>().ToTable("Entries","other");}}'});
  s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Database:DbContext {','public class Database:DbContext {public Database(DbContextOptions<Database> options):base(options){}'));
  s.set('App/App.csproj',s.get('App/App.csproj').replace('Microsoft.EntityFrameworkCore.Relational','Microsoft.EntityFrameworkCore.SqlServer'));
  s.set('App/Program.cs',s.get('App/Program.cs').replace('AddDbContext<Database>()','AddDbContext<Database>(o=>o.UseSqlServer(builder.Configuration.GetConnectionString("Test")))'));
  const r=run(s);assert.ok(r.rows.some(r=>r.contexts.some(c=>c.name==='Example.Database'&&c.registered)));
  assert.ok(r.rows.every(r=>r.contexts.every(c=>c.name!=='Example.OtherDatabase')));
  assert.ok(project(r).out.dataConfidence>=.9);
});
test('negative 9: repeated exports, duplicate delivery and row permutations have identical facts and hashes',()=>{
  const r=run(ef()),other=run(sql());const snap=snapshot(new Map([...r.s,...other.s]));
  const a=dataFacts(snap,[...r.rows,...other.rows]),b=dataFacts(snap,[...other.rows,...r.rows,...r.rows]);
  assert.deepEqual(a,b);assert.equal(hashEvidenceGraph(GraphAssembler.ingest(a)),hashEvidenceGraph(GraphAssembler.ingest(b)));
  assert.deepEqual(r.rows,run(ef()).rows);
});
test('migration ceiling cannot create native proof; missing witness and low legacy cap remain low',()=>{
  const r=run(sql()),p=project(r,l=>({...l,confidence:.99}));assert.ok(p.out.chainConfidence<=.92);
  assert.equal(p.diff.gate.accepted,true,JSON.stringify(p.diff.safety));
  assert.ok(p.diff.safety.changes.some(c=>c.class==='POLICY_EDGE_CAP'&&c.edgeKind==='EXECUTES_SQL'&&c.policyCap===.92));
  const weak=r.rows.map(row=>({...row,sql:row.sql.map(s=>({...s,grammarAccepted:false,bindingResolved:false}))}));
  assert.ok(project(r,l=>({...l,confidence:.99}),weak).out.chainConfidence<.9);
  assert.ok(project(r,l=>({...l,confidence:.10})).out.chainConfidence<=.10);
});
test('Dapper and ADO share the bounded grammar, keep read/write operations and redact SQL',()=>{
  const dapper=run(sql());
  assert.equal(dapper.rows[0].sql[0].api,'DAPPER');assert.equal(dapper.rows[0].sql[0].op,'READ');
  assert.equal(project(dapper).out.dataConfidence,.92);
  const s=sql('using var conn=new SqlConnection("");using var cmd=new SqlCommand("DELETE FROM ledger.Entries",conn);return cmd.ExecuteNonQuery();');
  s.set('App/Source.cs','using Microsoft.Data.SqlClient; '+s.get('App/Source.cs'));
  const ado=run(s);assert.equal(ado.rows[0].sql[0].api,'ADO');assert.equal(ado.rows[0].sql[0].op,'DELETE');
  assert.equal(ado.rows[0].sql[0].grammarAccepted,true);
  assert.ok(project(ado).out.dataConfidence<=.92);
  assert.ok(!/SELECT|DELETE FROM/.test(JSON.stringify([...dapper.rows,...ado.rows,...dapper.facts,...ado.facts])));
});
test('read-only callback absent/present/mutation attempts leave legacy output byte identical',()=>{
  for(const s of [ef(),sql()]) {
    const catalog=buildConfidenceCatalog(s,{semantic:true}),type=catalog.types.find(t=>t.name==='LedgerRepository'),method=type.methods.find(m=>m.name==='Read');
    const run=onDataAnalysis=>{const links=[];createBackendMapper(catalog,s,{link,missing,onDataAnalysis})({type,method,verb:'GET'},links);return JSON.stringify(links);};
    const before=run();const after=run(r=>{assert.ok(Object.isFrozen(r));assert.throws(()=>{r.bindings[0].symbol='changed';},TypeError);});
    assert.equal(before,after);assert.equal(before,run(()=>{}));
  }
  const source=real2(),options={semantic:true,efModel:null,metadata:{types:[],assemblies:[],semanticBinaries:[]}};
  const before=createConfidenceMapper(source,options)(input2);
  const rows=[];
  const after=createConfidenceMapper(source,{...options,onDataAnalysis:r=>rows.push(r)})(input2);
  assert.ok(rows.length);assert.equal(JSON.stringify(before),JSON.stringify(after));
});
