import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

const root = mkdtempSync(join(tmpdir(), 'trace-cov61-clean-metadata-'));
const packages = process.env.TRACE_COV61_PACKAGE_ROOT || join(process.env.USERPROFILE, '.nuget/packages');
const available = existsSync(join(packages, 'microsoft.entityframeworkcore/9.0.9/lib/net8.0/Microsoft.EntityFrameworkCore.dll'));
test.after(() => rmSync(root, { recursive: true, force: true }));
for (const [name, query, tables] of [
  ['Include', '_db.Records.Include(x => x.Details)', ['Records', 'RecordDetails']],
  ['ThenInclude', '_db.Records.Include(x => x.Details).ThenInclude(d => d.Owner)', ['Records', 'RecordDetails', 'DetailOwners']],
  ['Select navigation', '_db.Records.Select(x => x.Details.Count)', ['Records', 'RecordDetails']],
]) test('COV61 clean EF metadata: ' + name, { skip: !available && 'local EF metadata unavailable; restore prohibited' }, () => {
  const sources = new Map([
    ['Api/Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9"/></ItemGroup></Project>'],
    ['Api/Program.cs', 'using Api; var b = WebApplication.CreateBuilder(args); b.Services.AddControllers(); b.Services.AddDbContext<LedgerDb>(); var app = b.Build(); app.MapControllers(); app.Run();'],
    ['Api/Records.cs', `using Microsoft.EntityFrameworkCore; using Microsoft.AspNetCore.Mvc; namespace Api;
public class Record { public int Id { get; set; } public List<RecordDetail> Details { get; set; } = new(); }
public class RecordDetail { public int Id { get; set; } public DetailOwner Owner { get; set; } }
public class DetailOwner { public int Id { get; set; } }
public class LedgerDb : DbContext {
 public LedgerDb(DbContextOptions<LedgerDb> options) : base(options) {}
 public DbSet<Record> Records { get; set; } public DbSet<RecordDetail> Details { get; set; } public DbSet<DetailOwner> Owners { get; set; }
 protected override void OnModelCreating(ModelBuilder b) { b.Entity<Record>().ToTable("Records", "app"); b.Entity<RecordDetail>().ToTable("RecordDetails", "app"); b.Entity<DetailOwner>().ToTable("DetailOwners", "app"); }
}
[ApiController] [Route("api/records")] public class RecordsController : ControllerBase {
 private readonly LedgerDb _db; public RecordsController(LedgerDb db) { _db = db; }
 [HttpGet] public async Task<object> Read() => await ${query}.ToListAsync();
}`],
  ]);
  const previous = process.env.NUGET_PACKAGES;
  let metadata;
  try { process.env.NUGET_PACKAGES = packages; metadata = discoverConfMapMetadata(root, sources); }
  finally { if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous; }
  assert.ok(metadata.semanticBinaries.some(b => b.file.endsWith('/Microsoft.EntityFrameworkCore.dll')));
  let catalog;
  const map = createConfidenceMapper(sources, { semantic: true, metadata, onCatalog: c => catalog = c });
  assert.equal(catalog.hasEfBinary, true);
  assert.ok(catalog.semanticProjects.every(p => p.errors === 0), JSON.stringify(catalog.semanticProjects.map(p => ({ file: p.file, errors: p.errors }))));
  const result = map({ id: 'clean-' + name, page: '/api/records', selector: 'GET /api/records', interaction: 'http' });
  assert.deepEqual([...new Set(result.links.filter(l => l.kind === 'TABLE' && l.symbol).map(l => l.symbol))].sort(), tables.map(t => 'app.' + t).sort(), JSON.stringify(result.links));
  for (const table of tables) assert.ok(result.links.some(l => l.kind === 'TABLE' && l.symbol === 'app.' + table && l.op === 'READ'));
});
