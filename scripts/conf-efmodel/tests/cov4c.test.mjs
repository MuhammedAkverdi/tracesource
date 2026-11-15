import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEfModel } from '../index.mjs';
import { discoverConfMapMetadata } from '../../../packages/cli/src/conf-map-metadata.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>';
function analyze(config = '', startup = '') {
  const method = (name, query, writes) => `public async Task ${name}(int id) {
    var e = ${query.startsWith('Find(') ? '' : 'await '}_db.Entries.${query};
    if (e == null) return;
    ${writes}
    await _db.SaveChangesAsync();
  }`;
  const sources = new Map([
    ['App/App.csproj', project],
    ['App/Program.cs', `using Microsoft.EntityFrameworkCore; ${startup}`],
    ['App/Source.cs', `using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Table("Entries", Schema = "ledger")]
public class Entry { public int Id { get; set; } public decimal Amount { get; set; } [NotMapped] public string Note { get; set; } }
public class Database : DbContext { public DbSet<Entry> Entries { get; set; } ${config} }
public class Store {
  private readonly Database _db;
  public Store(Database db) { _db = db; }
  ${method('NoteOnly', 'FindAsync(id)', 'e.Note = "x";')}
  ${method('Mixed', 'FindAsync(id)', 'e.Note = "x"; e.Amount = 12;')}
  ${method('Query', 'FirstOrDefaultAsync(x => x.Id == id)', 'e.Amount = 12;')}
  ${method('Explicit', 'AsTracking().FirstOrDefaultAsync(x => x.Id == id)', 'e.Amount = 12;')}
  ${method('FindSync', 'Find(id)', 'e.Amount = 12;')}
  ${method('Detached', 'AsNoTracking().FirstOrDefaultAsync(x => x.Id == id)', 'e.Amount = 12;')}
}`]
  ]);
  const scratch = mkdtempSync(join(tmpdir(), 'trace-cov4c-'));
  try {
    return buildEfModel(sources, { binaries: discoverConfMapMetadata(scratch, sources).semanticBinaries });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

test('cov4c EF binary path: NotMapped and context defaults preserve only proven UPDATE effects', () => {
  for (const [config, startup, noTracking] of [
    ['', '', false],
    ['protected override void OnConfiguring(DbContextOptionsBuilder b) { b.UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking); }', '', true],
    ['public Database() { ChangeTracker.QueryTrackingBehavior = QueryTrackingBehavior.NoTracking; }', '', true],
    ['', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddDbContext<Example.Database>(b => b.UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking));', true]
  ]) {
    const result = analyze(config, startup);
    assert.ok(result.projects.every(p => p.status === 'AVAILABLE' && p.errors === 0), JSON.stringify(result.projects));
    const effects = name => result.methods.find(m => m.type === 'Example.Store' && m.method === name).effects;
    const provenUpdate = name => effects(name).some(e => e.table === 'Entries' && e.schema === 'ledger' && e.op === 'UPDATE' && e.status === 'RESOLVED' && e.confidence >= 0.9);
    assert.equal(effects('NoteOnly').some(e => e.op === 'UPDATE'), false);
    assert.equal(provenUpdate('Mixed'), true);
    assert.equal(provenUpdate('Query'), !noTracking);
    assert.equal(provenUpdate('Explicit'), true);
    assert.equal(provenUpdate('FindSync'), true);
    assert.equal(provenUpdate('Detached'), false);
  }
});
