import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { mapperFixture, historyInput } from './fixtures/conf-map-cov61.mjs';

const root = mkdtempSync(join(tmpdir(), 'trace-cov61-navigation-'));
const packageRoot = process.env.TRACE_COV61_PACKAGE_ROOT || join(process.env.USERPROFILE, '.nuget/packages');
const efBinary = join(packageRoot, 'microsoft.entityframeworkcore/9.0.9/lib/net8.0/Microsoft.EntityFrameworkCore.dll');
const noMetadata = { types: [], assemblies: [], semanticBinaries: [] };
test.after(() => rmSync(root, { recursive: true, force: true }));

function fixture(query, full = false) {
  const s = mapperFixture();
  s.set('Api/Application.cs', s.get('Api/Application.cs')
    .replace('public class Record { public int Id { get; set; } public string Status { get; set; } = ""; }',
      'public class Record { public int Id { get; set; } public string Status { get; set; } = ""; public List<RecordDetail> Details { get; set; } = new(); }\n' +
      'public class RecordDetail { public int Id { get; set; } public int RecordId { get; set; } public string Info { get; set; } = ""; public DetailOwner Owner { get; set; } = null!; }\n' +
      'public class DetailOwner { public int Id { get; set; } }')
    .replace('await _db.Records.Where(x => x.Status == "Closed").OrderBy(x => x.Id).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);', query)
    .replace('Task<List<RecordDto>> History', query.includes('ProjectTo<RecordDto>') ? 'Task<List<RecordDto>> History' : 'Task<object> History'));
  s.set('Api/LedgerDb.cs', `using Microsoft.EntityFrameworkCore; namespace Api;
public class LedgerDb : DbContext {
 public LedgerDb(DbContextOptions<LedgerDb> options) : base(options) {}
 public DbSet<Record> Records { get; set; } = null!;
 public DbSet<RecordDetail> Details { get; set; } = null!;
 public DbSet<DetailOwner> Owners { get; set; } = null!;
 protected override void OnModelCreating(ModelBuilder b) {
  b.Entity<Record>().ToTable("Records"); b.Entity<RecordDetail>().ToTable("RecordDetails"); b.Entity<DetailOwner>().ToTable("DetailOwners");
 }
}`);
  if (full) {
    s.set('Api/Api.csproj', s.get('Api/Api.csproj').replace('net6.0', 'net9.0')
      .replace('Microsoft.EntityFrameworkCore.Sqlite" Version="6.0.0', 'Microsoft.EntityFrameworkCore.Relational" Version="9.0.9'));
    s.set('Api/Program.cs', s.get('Api/Program.cs').replace('o => o.UseSqlite("Data Source=:memory:")', ''));
  }
  return s;
}
function run(s, full) {
  let metadata = noMetadata, catalog;
  if (full) {
    const previous = process.env.NUGET_PACKAGES;
    try { process.env.NUGET_PACKAGES = packageRoot; metadata = discoverConfMapMetadata(root, s); }
    finally { if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous; }
    assert.ok(metadata.semanticBinaries.some(b => b.file.endsWith('/Microsoft.EntityFrameworkCore.dll')), 'real cached EF metadata must be loaded');
  }
  const map = createConfidenceMapper(s, { semantic: true, metadata, efModel: full ? undefined : null, onCatalog: c => catalog = c });
  if (full) assert.equal(catalog.hasEfBinary, true, 'exercise the metadata path');
  return map(historyInput);
}
const tables = r => [...new Set(r.links.filter(l => l.kind === 'TABLE' && l.symbol).map(l => l.symbol))].sort();
function reads(r, expected) {
  assert.deepEqual(tables(r), [...expected].sort(), JSON.stringify(r.links));
  for (const table of expected.filter(t => t !== 'Records'))
    assert.ok(r.links.some(l => l.kind === 'TABLE' && l.symbol === table && l.op === 'READ' && l.reasons.includes('EF_NAVIGATION_READ')));
}
function low(r) {
  assert.ok(r.chainConfidence < .9, JSON.stringify(r.links));
  assert.ok(r.links.some(l => l.reasons.includes('EF_INCLUDE_TARGET_UNVERIFIED')));
  assert.ok(r.links.filter(l => ['DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind)).every(l => l.confidence < .9));
}
for (const full of [false, true]) {
  const options = { skip: full && !existsSync(efBinary) ? 'real local EF 9.0.9 metadata unavailable; restore prohibited' : false };
  const suffix = full ? 'metadata present' : 'metadata absent';
  test('COV61 audit Neg 9 permanent: Include + ProjectTo, ' + suffix, options, () => {
    reads(run(fixture('await _db.Records.Include(x => x.Details).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);', full), full), ['Records', 'RecordDetails']);
  });
  test('COV61 plain Include reads both tables, ' + suffix, options, () => {
    reads(run(fixture('await _db.Records.Include(x => x.Details).ToListAsync(ct);', full), full), ['Records', 'RecordDetails']);
  });
  test('COV61 ThenInclude preserves each navigation table, ' + suffix, options, () => {
    reads(run(fixture('await _db.Records.Include(x => x.Details).ThenInclude(d => d.Owner).ToListAsync(ct);', full), full), ['Records', 'RecordDetails', 'DetailOwners']);
  });
  test('COV61 string Include fails closed, ' + suffix, options, () => {
    low(run(fixture('await _db.Records.Include("Details").ToListAsync(ct);', full), full));
  });
  test('COV61 Select navigation Count records the extra read, ' + suffix, options, () => {
    reads(run(fixture('await _db.Records.Select(x => x.Details.Count).ToListAsync(ct);', full), full), ['Records', 'RecordDetails']);
  });
  test('COV61 ProjectTo without navigation preserves its output, ' + suffix, options, () => {
    const query = 'await _db.Records.Where(x => x.Status == "Closed").OrderBy(x => x.Id).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);';
    const original = fixture(query, full), a = run(original, full), b = run(original, full);
    reads(a, ['Records']); assert.deepEqual(a, b, 'deterministic output');
    assert.ok(!a.links.some(l => l.reasons.includes('EF_INCLUDE_TARGET_UNVERIFIED') || l.reasons.includes('EF_NAVIGATION_READ')));
    if (!full) assert.ok(a.chainConfidence >= .9, JSON.stringify(a.links));
  });
  test('COV61 missing collection target fails closed, ' + suffix, options, () => {
    const s = fixture('await _db.Records.Include(x => x.Details).ToListAsync(ct);', full);
    s.set('Api/Application.cs', s.get('Api/Application.cs').replace('List<RecordDetail> Details', 'UnknownCollection<RecordDetail> Details'));
    low(run(s, full));
  });
  test('COV61 parenthesized selector keeps navigation reads, ' + suffix, options, () => {
    reads(run(fixture('await _db.Records.Select((x) => x.Details.Count).ToListAsync(ct);', full), full), ['Records', 'RecordDetails']);
  });
  test('COV61 nested navigation call cannot hide a further read, ' + suffix, options, () => {
    low(run(fixture('await _db.Records.Select(x => x.Details.First().Owner).ToListAsync(ct);', full), full));
  });
  test('COV61 a source Count getter is not a collection Count, ' + suffix, options, () => {
    const s = fixture('await _db.Records.Select(x => x.Owner.Count).ToListAsync(ct);', full);
    s.set('Api/Application.cs', s.get('Api/Application.cs')
      .replace('public class Record {', 'public class Record { public DetailOwner Owner { get; set; } = null!;')
      .replace('public class DetailOwner {', 'public class DetailOwner { public int Count { get { Console.WriteLine("synthetic"); return 1; } }'));
    low(run(s, full));
  });
  test('COV61 ProjectTo convention navigation records the related table, ' + suffix, options, () => {
    const s = fixture('await _db.Records.Where(x => x.Id > 0).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);', full);
    s.set('Api/Application.cs', s.get('Api/Application.cs').replace('public class RecordDto {', 'public class RecordDto { public List<RecordDetail> Details { get; set; } = new();'));
    reads(run(s, full), ['Records', 'RecordDetails']);
  });
  test('COV61 nested ProjectTo DTO mappings close all table reads, ' + suffix, options, () => {
    const s = fixture('await _db.Records.Where(x => x.Id > 0).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);', full);
    s.set('Api/Application.cs', s.get('Api/Application.cs')
      .replace('CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>(); CreateMap<RecordDetail, DetailDto>(); CreateMap<DetailOwner, OwnerDto>();')
      .replace('public class RecordDto {', 'public class RecordDto { public List<DetailDto> Details { get; set; } = new();') +
      '\npublic class DetailDto { public int Id { get; set; } public OwnerDto Owner { get; set; } = null!; }\npublic class OwnerDto { public int Id { get; set; } }');
    reads(run(s, full), ['Records', 'RecordDetails', 'DetailOwners']);
  });
  test('COV61 unmodeled flattened ProjectTo member fails closed, ' + suffix, options, () => {
    const s = fixture('await _db.Records.Where(x => x.Id > 0).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);', full);
    s.set('Api/Application.cs', s.get('Api/Application.cs').replace('public class RecordDto {', 'public class RecordDto { public int DetailsCount { get; set; }'));
    low(run(s, full));
  });
}
