import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEfModel } from '../index.mjs';
import { discoverConfMapMetadata } from '../../../packages/cli/src/conf-map-metadata.js';

const project = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>';
const source = readFileSync(new URL('./fixture.cs', import.meta.url), 'utf8');
const sources = new Map([['App/App.csproj', project], ['App/Source.cs', source]]);
const scratch = mkdtempSync(join(tmpdir(), 'trace-efmodel-test-'));
let binaries;
try { binaries = discoverConfMapMetadata(scratch, sources).semanticBinaries; }
finally { rmSync(scratch, { recursive: true, force: true }); }
const run = (text = source, proj = project) => buildEfModel(new Map([['App/App.csproj', proj], ['App/Source.cs', text]]), { binaries });
const result = run();
const method = name => result.methods.find(m => m.type === 'Fixture.Repository' && m.method === name);
const mapping = entity => result.mappings.filter(m => m.context === 'Fixture.BankContext' && m.entity === 'Fixture.' + entity);
const triples = name => method(name).effects.filter(e => !e.reasons.includes('EF_RELATED_TABLE_CANDIDATE')).map(e => [e.schema, e.table, e.op]).sort();

test('real EF metadata binds the fixture without restore or executing customer code', () => {
  assert.equal(result.projects[0].status, 'AVAILABLE'); assert.equal(result.projects[0].errors, 0);
  assert.equal(result.execution, 'STATIC_OFFLINE'); assert.equal(result.version, 'trace-efmodel/1');
  assert.equal(result.contexts.find(c => c.name === 'Fixture.BankContext').baseTypes[0], 'Fixture.BaseDbContext');
});
test('applied configuration overrides attributes; unused configurations never override tables', () => {
  assert.equal(mapping('Account').length, 1);
  assert.equal(mapping('Account')[0].table, 'Accounts'); assert.equal(mapping('Account')[0].schema, 'bank');
  assert.equal(mapping('Account')[0].status, 'RESOLVED');
  assert.ok(!result.mappings.some(m => m.table === 'WRONG_TABLE'));
});
test('inherited DbSet, base model schema, named arguments and default conventions are retained', () => {
  assert.equal(mapping('AuditRow')[0].table, 'AuditLog'); assert.equal(mapping('AuditRow')[0].schema, 'bank');
  assert.equal(mapping('Entry')[0].schema, 'ledger'); assert.equal(mapping('Entry')[0].table, 'Entries');
  assert.equal(mapping('Plain')[0].table, 'PlainRows'); assert.equal(mapping('Plain')[0].schema, 'bank');
});
test('TPH root and TPT base/derived candidates are explicit and conservative', () => {
  assert.equal(mapping('Person')[0].table, 'Parties'); assert.equal(mapping('Person')[0].strategy, 'TPH');
  assert.deepEqual(mapping('Cat').map(m => m.table).sort(), ['Animals', 'Cats']);
  assert.ok(mapping('Cat').every(m => m.status === 'UNVERIFIED'));
});
test('owned navigation tables retain owner and cannot be promoted to confirmed', () => {
  assert.equal(mapping('Address')[0].table, 'Addresses');
  assert.equal(mapping('Address')[0].owner, 'Fixture.Account');
  assert.equal(mapping('Address')[0].status, 'UNVERIFIED');
  for (const [name, op] of [['Read','READ'],['Insert','INSERT'],['Update','UPDATE'],['Delete','DELETE']]) {
    assert.ok(method(name).effects.some(e => e.table === 'Addresses' && e.op === op && e.status === 'UNVERIFIED'), name);
  }
});
test('DbSet query, local aliases, generic Set and deferred return identify reads', () => {
  for (const name of ['Read', 'Alias', 'Set', 'Deferred']) assert.deepEqual(triples(name), [['bank', 'Accounts', 'READ']], name);
});
test('Add/Update/Remove and context Add identify write intent without spurious reads', () => {
  for (const [name, op] of [['Insert','INSERT'],['Update','UPDATE'],['Delete','DELETE'],['ContextInsert','INSERT']]) {
    assert.deepEqual(triples(name), [['bank','Accounts',op]], name); assert.equal(method(name).saveChanges, true);
  }
});
test('tracked assignments produce an unverified UPDATE candidate; SaveChanges alone invents no table', () => {
  assert.deepEqual(triples('Mutate'), [['bank','Accounts','READ'],['bank','Accounts','UPDATE']]);
  assert.equal(method('Mutate').effects.find(e => e.op === 'UPDATE').status, 'UNVERIFIED');
  assert.deepEqual(method('SaveOnly').effects, []); assert.equal(method('SaveOnly').status, 'UNVERIFIED');
});
test('multi-table effects retain independently resolved tables while owned ambiguity keeps the method unverified', () => {
  assert.deepEqual(triples('Multi'), [['bank','Accounts','INSERT'],['ledger','Entries','DELETE']]);
  assert.deepEqual(triples('Join'), [['bank','Accounts','READ'],['ledger','Entries','READ']]);
  for (const name of ['Multi','Join']) {
    assert.equal(method(name).status,'UNVERIFIED');
    assert.ok(method(name).effects.filter(e => e.table === 'Addresses').every(e => e.status === 'UNVERIFIED' && e.confidence < .7));
    assert.ok(method(name).effects.some(e => e.table === 'Addresses'));
    assert.ok(method(name).effects.some(e => e.table === 'Entries' && e.status === 'RESOLVED' && e.confidence >= .9));
  }
});
test('raw SQL produces table candidates only and preserves operations across statements', () => {
  assert.ok(method('Raw').effects.some(e => e.table === 'Entries' && e.schema === 'ledger' && e.op === 'READ'));
  for (const [table, op] of [['Accounts','UPDATE'],['Entries','DELETE'],['AuditLog','INSERT'],['Accounts','READ']]) {
    assert.ok(method('RawWrite').effects.some(e => e.table === table && e.op === op), table + op);
  }
  assert.ok(method('RawWrite').effects.every(e => e.status === 'UNVERIFIED'));
  assert.ok(method('Dynamic').reasons.includes('EF_SQL_DYNAMIC_UNRESOLVED'));
  assert.ok(method('UnsupportedSql').reasons.includes('EF_SQL_UNSUPPORTED'));
});
test('output contains neither source literals, SQL bodies, absolute paths nor CONFIRMED', () => {
  const json = JSON.stringify(result);
  for (const forbidden of ['PRIVATE_VALUE','PRIVATE_SQL_VALUE','PRIVATE_PROC','SELECT *','CONFIRMED',scratch]) assert.equal(json.includes(forbidden), false, forbidden);
  assert.equal(method('NonEf'), undefined);
});
test('model conflicts, conditional mappings and unknown constants fail closed', () => {
  const variants = [
    ['model.Entity<Entry>().ToTable("Conflict", "other");','EF_MAPPING_CONFLICT'],
    ['if (System.DateTime.UtcNow.Ticks > 0) model.Entity<Entry>().ToTable("Entries", "ledger");','EF_CONDITIONAL_MODEL'],
    ['model.Entity<Entry>().ToTable(System.Environment.GetEnvironmentVariable("PRIVATE_ENV"));','EF_TABLE_NAME_UNRESOLVED']
  ];
  for (const [extra, reason] of variants) {
    const r = run(source.replace('model.Entity<Party>().UseTph', extra + '\nmodel.Entity<Party>().UseTph'));
    const maps = r.mappings.filter(m => m.context === 'Fixture.BankContext' && m.entity === 'Fixture.Entry');
    assert.ok(maps.some(m => m.reasons.includes(reason)), reason); assert.ok(maps.every(m => m.status === 'UNVERIFIED'), reason);
  }
});
test('compile errors, unsupported project evaluation and missing references never produce resolved effects', () => {
  for (const [text, proj, refs] of [
    [source + '\nclass Broken { MissingType field; }',project,binaries],
    [source,project.replace('<TargetFramework>', '<TargetFramework Condition="true">'),binaries],
    [source,project,[]]
  ]) {
    const r = buildEfModel(new Map([['App/App.csproj',proj],['App/Source.cs',text]]),{ binaries:refs });
    assert.ok(r.mappings.every(m => m.status !== 'RESOLVED'));
    assert.ok(r.methods.every(m => m.status !== 'RESOLVED'));
  }
});
test('determinism: source Map iteration order does not select a model', () => {
  assert.deepEqual(buildEfModel(new Map([...sources].reverse()),{binaries}), result);
});
test('invalid inputs and assembly execution requests are rejected', () => {
  for (const input of [null,{},new Map([['../escape.cs','']])]) assert.throws(() => buildEfModel(input), /EF_MODEL_INPUT_INVALID/);
  assert.throws(() => buildEfModel(sources,{assemblyPath:'customer.dll'}), /EF_MODEL_EXECUTION_DISABLED/);
});
test('attribute-only models and Set<T> without a DbSet property remain discoverable', () => {
  const text = source.replace('model.ApplyConfiguration(new AccountConfig());','').replace('public DbSet<Account> Accounts => Set<Account>();','');
  // Remove other uses of the removed property while retaining generic Set.
  const r = run(text.replaceAll('db.Accounts', 'db.Set<Account>()'));
  assert.equal(r.projects[0].errors, 0);
  const m = r.mappings.find(m => m.context === 'Fixture.BankContext' && m.entity === 'Fixture.Account');
  assert.equal(m.table, 'OldAccounts'); assert.equal(m.schema, 'legacy');
  assert.ok(r.methods.find(m => m.method === 'Set').effects.some(e => e.table === 'OldAccounts'));
});
test('conditional configuration, ignored entities, opaque helpers and naming plugins downgrade the model', () => {
  const variants = [
    source.replace('model.ApplyConfiguration(new AccountConfig());','if (System.DateTime.UtcNow.Ticks > 0) model.ApplyConfiguration(new AccountConfig());'),
    source.replace('model.Entity<Party>().UseTph','model.Ignore<Entry>(); model.Entity<Party>().UseTph'),
    source.replace('model.Entity<Party>().UseTph','Opaque(model); model.Entity<Party>().UseTph').replace('public DbSet<Account> Accounts', 'private static void Opaque(ModelBuilder m) { } public DbSet<Account> Accounts'),
    source + '\npublic static class Naming { public static void UseSnakeCaseNamingConvention(this BankContext db) {} public static void Apply(BankContext db) { db.UseSnakeCaseNamingConvention(); } }'
  ];
  for (const text of variants) {
    const r = run(text); assert.equal(r.projects[0].errors, 0);
    assert.ok(r.mappings.filter(m => m.context === 'Fixture.BankContext').every(m => m.status === 'UNVERIFIED'));
  }
  const named = run(variants[3]);
  assert.ok(named.mappings.some(m => m.table === 'plain_rows' && m.reasons.includes('EF_NAMING_CONVENTION_CANDIDATE')));
});
test('custom HasTable wrappers produce unverified candidates', () => {
  const text = source.replace('model.Entity<Entry>().ToTable(schema: "ledger", name: "Entries");', 'model.Entity<Entry>().HasTable("WrappedEntries", "ledger");') + '\npublic static class CustomMapping { public static void HasTable<T>(this EntityTypeBuilder<T> b, string name, string schema) where T : class {} }';
  const r = run(text); assert.equal(r.projects[0].errors, 0);
  const m = r.mappings.find(m => m.context === 'Fixture.BankContext' && m.entity === 'Fixture.Entry');
  assert.equal(m.table, 'WrappedEntries'); assert.equal(m.status, 'UNVERIFIED'); assert.ok(m.reasons.includes('EF_CUSTOM_HAS_TABLE_UNEVALUATED'));
});
test('cross-project DbContext ancestry and namespace aliases use the shared semantic resolver', () => {
  const app = project.replace('</ItemGroup>','<ProjectReference Include="../Base/Base.csproj" /></ItemGroup>');
  const src = new Map([
    ['Base/Base.csproj',project],['Base/Source.cs','using Microsoft.EntityFrameworkCore; namespace Shared; public abstract class BaseContext : DbContext {}'],
    ['App/App.csproj',app],['App/Source.cs',`using Microsoft.EntityFrameworkCore; using Alias = Shared.BaseContext; namespace App; public class Row { public int Id {get;set;} } public class Context : Alias { public DbSet<Row> Rows {get;set;} protected override void OnModelCreating(ModelBuilder b) { b.Entity<Row>().ToTable("CrossProject", "bank"); } } public class Repo { Context db; public object Read() => db.Rows.ToList(); }`]
  ]);
  const refs = binaries.map(b => ({...b,projects:['App/App.csproj','Base/Base.csproj']}));
  const r = buildEfModel(src,{binaries:refs}); assert.ok(r.projects.every(p => p.errors === 0));
  assert.equal(r.mappings.find(m => m.context === 'App.Context').table, 'CrossProject');
  assert.equal(r.methods.find(m => m.type === 'App.Repo').effects[0].table, 'CrossProject');
});
test('generic Set deferred roots, navigation reads and polymorphic TPT queries retain related tables', () => {
  const text = source.replace('public string Status {get;set;}', 'public string Status {get;set;} public System.Collections.Generic.List<Entry> Children {get;set;}').replace('public int NonEf()', `public object RootSet() => db.Set<Plain>();
    public object Navigation() => db.Accounts.Include(a => a.Children).ToList();
    public object AnimalsRead() => db.Animals.ToList();
    public int NonEf()`);
  const r = run(text); assert.equal(r.projects[0].errors, 0);
  assert.ok(r.methods.find(m => m.method === 'RootSet').effects.some(e => e.table === 'PlainRows' && e.op === 'READ'));
  assert.ok(r.methods.find(m => m.method === 'Navigation').effects.some(e => e.table === 'Entries' && e.op === 'READ' && e.status === 'UNVERIFIED'));
  const animals = r.methods.find(m => m.method === 'AnimalsRead');
  assert.ok(animals.effects.some(e => e.table === 'Animals')); assert.ok(animals.effects.some(e => e.table === 'Cats'));
  assert.ok(animals.effects.every(e => e.status === 'UNVERIFIED'));
});
test('SQL update/delete aliases identify physical table candidates without leaking SQL', () => {
  const r = run(source.replace('public int NonEf()', `public int AliasUpdate() => db.Database.ExecuteSqlRaw("UPDATE a SET Status='PRIVATE_ALIAS' FROM bank.Accounts AS a WHERE a.Id=1");
    public int AliasDelete() => db.Database.ExecuteSqlRaw("DELETE a FROM bank.Accounts a WHERE a.Id=1");
    public int StaticSql() => RelationalDatabaseFacadeExtensions.ExecuteSqlRaw(db.Database, "DELETE FROM bank.AuditLog");
    public int NonEf()`));
  assert.equal(r.projects[0].errors, 0);
  for (const [name,table,op] of [['AliasUpdate','Accounts','UPDATE'],['AliasDelete','Accounts','DELETE'],['StaticSql','AuditLog','DELETE']]) {
    assert.ok(r.methods.find(m => m.method === name).effects.some(e => e.table === table && e.schema === 'bank' && e.op === op && e.status === 'UNVERIFIED'), name);
  }
  assert.equal(JSON.stringify(r).includes('PRIVATE_ALIAS'),false);
});
test('ambiguous base context receivers stay low even when tables have identical names', () => {
  const text = `using Microsoft.EntityFrameworkCore; namespace Fixture;
    public class Row { public int Id {get;set;} }
    public abstract class Base : DbContext { public DbSet<Row> Rows {get;set;} }
    public class A : Base {} public class B : Base {}
    public class Repo { Base db; public object Read() => db.Rows.ToList(); }`;
  const r = run(text); assert.equal(r.projects[0].errors,0);
  const effects = r.methods.find(m => m.type === 'Fixture.Repo').effects;
  assert.equal(effects.length,2); assert.ok(effects.every(e => e.status === 'UNVERIFIED' && e.reasons.includes('EF_CONTEXT_AMBIGUOUS')));
});
test('DbSet with no proven context has an explicit unresolved reason', () => {
  const text = source + '\npublic class Detached { DbSet<Plain> rows; public object Read() => rows.ToList(); }';
  const r = run(text); assert.equal(r.projects[0].errors,0);
  const m = r.methods.find(m => m.type === 'Fixture.Detached');
  assert.equal(m.status,'UNVERIFIED'); assert.deepEqual(m.effects,[]); assert.ok(m.reasons.includes('EF_DBSET_CONTEXT_UNRESOLVED'));
});
test('TFM-independent snapshot hashes bind outputs to source bytes and binary metadata', () => {
  assert.match(result.snapshot.sourcesSha256,/^[a-f0-9]{64}$/); assert.match(result.snapshot.binariesSha256,/^[a-f0-9]{64}$/);
  assert.notEqual(run(source+'\n// changed snapshot').snapshot.sourcesSha256,result.snapshot.sourcesSha256);
});
test('reflection-based configuration discovery retains candidates and never promotes a filter result', () => {
  const text = source.replace('model.ApplyConfiguration(new AccountConfig());', 'model.ApplyConfigurationsFromAssembly(typeof(BankContext).Assembly, t => t.Name.Contains("AccountConfig"));');
  const r = run(text); assert.equal(r.projects[0].errors,0);
  const maps = r.mappings.filter(m => m.context === 'Fixture.BankContext' && m.entity === 'Fixture.Account');
  assert.ok(maps.some(m => m.table === 'Accounts')); assert.ok(maps.some(m => m.table === 'WRONG_TABLE'));
  assert.ok(maps.every(m => m.status === 'UNVERIFIED' && m.reasons.includes('EF_CONFIGURATION_DISCOVERY_UNEVALUATED')));
});
test('customer module initializers and model constructors are never executed', () => {
  const dir = mkdtempSync(join(tmpdir(),'trace-efmodel-noexec-')); const marker = join(dir,'executed');
  try {
    const literal = JSON.stringify(marker);
    const r = run(source + `\npublic static class SideEffect { [System.Runtime.CompilerServices.ModuleInitializer] public static void Init() => System.IO.File.WriteAllText(${literal},"PRIVATE_CONTENT"); }`);
    assert.equal(r.projects[0].errors,0); assert.equal(existsSync(marker),false); assert.equal(JSON.stringify(r).includes(marker),false);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('tracker-only access and uninvoked deferred bodies cannot claim a database read', () => {
  const r = run(source.replace('public int NonEf()', `public void AttachOnly(Account a) => db.Accounts.Attach(a);
    public object LocalOnly() => db.Accounts.Local;
    public object DeferredLambda() { System.Func<object> f = () => db.Accounts.ToList(); return f; }
    public void Increment() { var a = db.Accounts.Find(1); a.Id++; db.SaveChanges(); }
    public int NonEf()`));
  assert.equal(r.projects[0].errors,0);
  for (const name of ['AttachOnly','LocalOnly','DeferredLambda']) {
    const m = r.methods.find(m => m.method === name); assert.equal(m.status,'UNVERIFIED'); assert.deepEqual(m.effects,[],name);
  }
  const increment = r.methods.find(m => m.method === 'Increment');
  assert.ok(increment.effects.some(e => e.table === 'Accounts' && e.op === 'UPDATE' && e.status === 'UNVERIFIED'));
});
