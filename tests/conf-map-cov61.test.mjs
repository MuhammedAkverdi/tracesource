import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { mapperFixture, extensionMapperFixture, enterpriseMapperFixture, detailInput, historyInput } from './fixtures/conf-map-cov61.mjs';

const packages = mkdtempSync(join(tmpdir(), 'trace-cov61-packages-'));
const previous = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore, package shim or package write');
  if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous;
  rmSync(packages, { recursive: true, force: true });
});
const metadata = { types: [], assemblies: [], semanticBinaries: [] };
function run(s) {
  let catalog;
  const map = createConfidenceMapper(s, { semantic: true, efModel: null, metadata, onCatalog: c => catalog = c });
  return { catalog, map, detail: map(detailInput), history: map(historyInput) };
}
function edit(s, file, from, to) { assert.ok(s.get(file).includes(from), from); s.set(file, s.get(file).replace(from, to)); }
const application = (s, from, to) => edit(s, 'Api/Application.cs', from, to);
const registration = (s, from, to) => edit(s, 'Api/Program.cs', from, to);
function full(r) {
  assert.ok(r.chainConfidence >= .9, JSON.stringify(r.links));
  for (const kind of ['SERVICE', 'DBSET', 'ENTITY_CONFIG', 'TABLE'])
    assert.ok(r.links.some(l => l.kind === kind && l.confidence >= .9), kind + JSON.stringify(r.links));
  assert.ok(!r.links.some(l => l.kind === 'UNRESOLVED' || !l.symbol || l.confidence < .9), JSON.stringify(r.links));
  assert.equal(r.links.filter(l => /Map|ProjectTo/.test(l.symbol)).length, 0, 'no fabricated effect node');
}
for (const mode of ['instance', 'scan']) for (const tfm of ['net6.0', 'net7.0', 'net8.0'])
  test(`R52 ${mode} ${tfm}: nullable Map return and ProjectTo keep the proven TABLE terminal`, () => {
    const { detail, history, catalog, map } = run(mapperFixture({ registration: mode, tfm }));
    full(detail); full(history);
    assert.ok(detail.links.some(l => l.kind === 'REPOSITORY' && l.confidence >= .9));
    assert.ok(catalog.singleServiceRegistrations.some(r => r.sourceMapperR52 && r.activationStatus === 'RESOLVED'));
    const conditional = map({ id: 'R52-R39', page: '/api/review', selector: 'GET /api/review', interaction: 'http' });
    assert.ok(conditional.chainConfidence < .9, 'R39 conditional contract remains capped');
    assert.ok(conditional.links.some(l => l.reasons.some(r => /DI_MULTIPLE|DI_REGISTRATION/.test(r))));
  });

for (const [name, mutate] of [
  ['AfterMap', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().AfterMap((s,d) => Console.WriteLine("synthetic"));')],
  ['method in MapFrom', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().ForMember(d => d.Id, o => o.MapFrom(s => Calculate(s)));')],
  ['ConvertUsing', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().ConvertUsing<CustomConverter>();')],
  ['BeforeMap', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().BeforeMap((s,d) => Console.WriteLine("synthetic"));')],
  ['ConstructUsing', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().ConstructUsing(s => new RecordDto());')],
  ['IncludeAllDerived', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().IncludeAllDerived();')],
  ['resolver MapFrom', s => application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>().ForMember(d => d.Id, o => o.MapFrom<CustomResolver>());')],
  ['variable AddProfile', s => registration(s, 'c.AddProfile<RecordProfile>()', 'c.AddProfile(profile)')],
  ['two IMapper registrations', s => registration(s, 'if (builder.Environment', 'builder.Services.AddSingleton<IMapper>(new MapperConfiguration(c => c.AddProfile<RecordProfile>()).CreateMapper());\nif (builder.Environment')],
  ['source IMapper shadow', s => s.set('Api/Shadow.cs', 'namespace AutoMapper; public interface IMapper { T Map<T>(object x); }')],
  ['conditional mapper registration', s => registration(s, 'builder.Services.AddSingleton<IMapper>', 'if (builder.Environment.IsDevelopment()) builder.Services.AddSingleton<IMapper>')],
  ['unsafe second literal profile', s => { registration(s, 'c => c.AddProfile<RecordProfile>()', 'c => { c.AddProfile<RecordProfile>(); c.AddProfile<OtherProfile>(); }'); s.set('Api/Other.cs', 'using AutoMapper; namespace Api; public class OtherProfile : Profile { public OtherProfile() { CreateMap<Record,RecordDto>().AfterMap((s,d) => Console.WriteLine("synthetic")); } }'); }],
  ['DTO custom getter', s => application(s, 'public class RecordDto { public int Id { get; set; }', 'public class RecordDto { public int Id { get => Calculate(); set {} }')],
]) test('R52 fail closed: ' + name, () => {
  const s = mapperFixture(); mutate(s); const r = run(s);
  assert.ok(r.detail.chainConfidence < .9, JSON.stringify(r.detail.links));
  assert.ok(r.history.chainConfidence < .9, JSON.stringify(r.history.links));
  assert.ok(!r.catalog.singleServiceRegistrations.some(r => r.sourceMapperR52), 'no R52 witness, HIGH_WRONG=0');
});
test('R52 missing mapping pair cannot certify a Map or ProjectTo call', () => {
  const s = mapperFixture(); application(s, 'CreateMap<Record, RecordDto>();', '');
  const r = run(s); assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});

for (const chain of ['.ReverseMap()', '.ForMember(d => d.Id, o => o.MapFrom(s => s.Id))', '.ForMember(d => d.Id, o => o.MapFrom(s => 7))', '.ForMember(d => d.Status, o => o.Ignore())'])
  test('R52 allowed profile chain: ' + chain, () => {
    const s = mapperFixture(); application(s, 'CreateMap<Record, RecordDto>();', 'CreateMap<Record, RecordDto>()' + chain + ';');
    const r = run(s); full(r.detail); full(r.history);
  });
test('R52 literal multiple AddProfile calls validate every profile', () => {
  const s = mapperFixture(); registration(s, 'c => c.AddProfile<RecordProfile>()', 'c => { c.AddProfile<RecordProfile>(); c.AddProfile<OtherProfile>(); }');
  s.set('Api/Other.cs', 'using AutoMapper; namespace Api; public class OtherProfile : Profile { public OtherProfile() { CreateMap<RecordDto,Record>().ReverseMap(); } }');
  const r = run(s); full(r.detail); full(r.history);
});
test('R52 Map<TSource,TDestination>(source)', () => {
  const s = mapperFixture(); application(s, '_mapper.Map<RecordDto>(record)', '_mapper.Map<Record, RecordDto>(record)'); full(run(s).detail);
});
test('R52 Map(source,destination)', () => {
  const s = mapperFixture(); application(s, 'return record == null ? null : _mapper.Map<RecordDto>(record);', 'var dto = new RecordDto(); return record == null ? null : _mapper.Map(record, dto);'); full(run(s).detail);
});
test('R52 scan includes unsafe profiles that are not the marker', () => {
  const s = mapperFixture({ registration: 'scan' });
  s.set('Api/Other.cs', 'using AutoMapper; namespace Api; public class OtherProfile : Profile { public OtherProfile() { CreateMap<Record,RecordDto>().AfterMap((s,d) => Console.WriteLine("synthetic")); } }');
  const r = run(s); assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});
test('R52 scanned partial profile cannot hide effects in another declaration', () => {
  const s = mapperFixture({ registration: 'scan' });
  application(s, 'public class RecordProfile : Profile', 'public partial class RecordProfile : Profile');
  s.set('Api/OtherPart.cs', 'namespace Api; public partial class RecordProfile { static RecordProfile() { UnknownEffect(); } }');
  const r = run(s);
  assert.ok(!r.catalog.singleServiceRegistrations.some(r => r.sourceMapperR52));
  assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});
test('R52 partial consumer needs a complete type/field-flow proof', () => {
  const s = mapperFixture(); application(s, 'public class RecordService', 'public partial class RecordService');
  const r = run(s); assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});
for (const [name, change] of [
  ['interface getters', s => application(s, 'public class Record { public int Id { get; set; } public string Status { get; set; } = ""; }', 'public interface Record { int Id { get; set; } string Status { get; set; } }')],
  ['abstract data', s => application(s, 'public class Record {', 'public abstract class Record {')],
  ['virtual accessor', s => application(s, 'public class Record { public int Id', 'public class Record { public virtual int Id')],
  ['extern accessor', s => application(s, 'public class Record { public int Id', 'public class Record { public extern int Id')],
  ['primary class constructor', s => application(s, 'public class Record {', 'public class Record(int unused) {')],
  ['unsafe primary record member', s => { application(s, 'public class Record { public int Id { get; set; } public string Status { get; set; } = ""; }', 'public record Record(int Id, string Status, CustomValue Value);'); s.set('Api/Custom.cs', 'namespace Api; public class CustomValue { public override string ToString() => UnknownEffect(); }'); }],
]) test('R52 complete data declaration required: ' + name, () => {
  const s = mapperFixture(); change(s); const r = run(s);
  assert.ok(!r.catalog.singleServiceRegistrations.some(r => r.sourceMapperR52));
  assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});
test('R52 safe positional record DTO validates every primary member', () => {
  const s = mapperFixture(); application(s, 'public class RecordDto { public int Id { get; set; } public string Status { get; set; } = ""; }', 'public record RecordDto(int Id, string Status);');
  const r = run(s); full(r.detail); full(r.history);
});
test('R52 assembly marker uses the R48 scan scope', () => {
  const s = mapperFixture({ registration: 'scan' }); registration(s, 'typeof(RecordProfile)', 'typeof(RecordProfile).Assembly');
  const r = run(s); full(r.detail); full(r.history);
});
test('R52 R48 scan works with only the DI package reference', () => {
  const s = mapperFixture({ registration: 'scan' });
  edit(s, 'Api/Api.csproj', '<PackageReference Include="AutoMapper" Version="12.0.1"/>', '');
  const r = run(s); full(r.detail); full(r.history);
});
test('R52 application extension registration and unrelated R39 conditional binding', () => {
  const r = run(extensionMapperFixture()); full(r.detail); full(r.history);
  const conditional = r.map({ id: 'R52-extension-R39', page: '/api/review', selector: 'GET /api/review', interaction: 'http' });
  assert.ok(conditional.chainConfidence < .9);
});
test('R52 enterprise Api -> Domain, version reader builder and exact missing package versions', () => {
  const r = run(enterpriseMapperFixture());
  for (const input of [detailInput, historyInput]) full(r.map({ ...input, page: input.page.replace('/api/', '/api/v1/').replace('{id:int}', '7'), selector: input.selector.replace('/api/', '/api/v{version:apiVersion}/') }));
  assert.ok(r.map({ id: 'R52-enterprise-R39', page: '/api/review', selector: 'GET /api/review', interaction: 'http' }).chainConfidence < .9);
});
for (const [name, change] of [
  ['opaque conditional guard', s => edit(s, 'Api/Registration.cs', 'Environment.GetEnvironmentVariable("SYNTHETIC_MODE")', 'ReadUnknownMode()')],
  ['extra conditional descriptor', s => edit(s, 'Api/Registration.cs', 'services.AddScoped<IReview, ReviewA>();', '{ services.AddScoped<IReview, ReviewA>(); services.AddScoped<RecordService>(); }')],
  ['source Environment shadow', s => s.set('Api/Shadow.cs', 'public static class Environment { public static string GetEnvironmentVariable(string name) => "deferred"; }')],
]) test('R52 extension conditional fail closed: ' + name, () => {
  const s = extensionMapperFixture(); change(s); const r = run(s);
  assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});
test('R52 custom member type cannot hide a conversion/getter effect', () => {
  const s = mapperFixture(); application(s, 'public class Record { public int Id { get; set; }', 'public class Record { public CustomValue Value { get; set; } public int Id { get; set; }');
  s.set('Api/Custom.cs', 'namespace Api; public class CustomValue { public override string ToString() => UnknownSink(); }');
  const r = run(s); assert.ok(!r.catalog.singleServiceRegistrations.some(r => r.sourceMapperR52));
});
for (const [name, member, extra] of [
  ['Guid', 'Guid Value', 'public class Guid { public override string ToString() => UnknownEffect(); }'],
  ['List', 'List<Child> Children', 'public class Child { public int Id { get; set; } } public class List<T> { public object GetEnumerator() => UnknownEffect(); }'],
]) test('R52 framework data type source shadow: ' + name, () => {
  const s = mapperFixture(); application(s, 'public class Record {', 'public class Record { public ' + member + ' { get; set; }');
  s.set('Api/Shadow.cs', 'namespace Api; ' + extra);
  const r = run(s); assert.ok(!r.catalog.singleServiceRegistrations.some(r => r.sourceMapperR52));
  assert.ok(r.detail.chainConfidence < .9); assert.ok(r.history.chainConfidence < .9);
});
test('R52 MSBuild Using Alias cannot replace a framework member type', () => {
  const s = mapperFixture(); application(s, 'public class Record {', 'public class Record { public Guid Value { get; set; }');
  edit(s, 'Api/Api.csproj', '<ItemGroup>', '<ItemGroup><Using Include="Api.CustomValue" Alias="Guid"/>');
  s.set('Api/Shadow.cs', 'namespace Api; public class CustomValue { public override string ToString() => UnknownEffect(); }');
  assert.ok(!run(s).catalog.singleServiceRegistrations.some(r => r.sourceMapperR52));
});
for (const [name, member, extra] of [
  ['Guid', 'Guid Token', ''],
  ['List', 'List<Child> Children', 'public class Child { public int Id { get; set; } }'],
]) test('R52 stock framework member identity stays eligible: ' + name, () => {
  const s = mapperFixture(); application(s, 'public class Record {', 'public class Record { public ' + member + ' { get; set; }');
  if (extra) s.set('Api/Child.cs', 'namespace Api; ' + extra);
  assert.ok(run(s).catalog.singleServiceRegistrations.some(r => r.sourceMapperR52));
});
for (const receiver of ['_db.Records.ToList()', '_db.Records.Select(x => x.Id)'])
  test('R52 ProjectTo requires the original IQueryable entity shape: ' + receiver, () => {
    const s = mapperFixture(); application(s, '_db.Records.Where(x => x.Status == "Closed").OrderBy(x => x.Id)', receiver);
    assert.ok(run(s).history.chainConfidence < .9);
  });
test('R52 ProjectTo rejects a replaced configuration field', () => {
  const s = mapperFixture(); application(s, '=> await _db.Records.Where', '{ _mapper = Other(); return await _db.Records.Where');
  application(s, '.ToListAsync(ct);', '.ToListAsync(ct); }');
  assert.ok(run(s).history.chainConfidence < .9);
});
test('R52 determinism: input insertion order and repeated evaluation', () => {
  const s = mapperFixture(), a = run(s), b = run(new Map([...s].reverse()));
  assert.deepEqual(a.detail, b.detail); assert.deepEqual(a.history, b.history);
  assert.deepEqual(a.detail, a.map(detailInput)); assert.deepEqual(a.history, a.map(historyInput));
});
test('R52 nested mapping cannot hide the audit service effect', () => {
  const s = mapperFixture();
  registration(s, 'builder.Services.AddScoped<RecordService>();', 'builder.Services.AddScoped<RecordService>(); builder.Services.AddScoped<AuditService>();');
  application(s, 'private readonly RecordRepository _repo;', 'private readonly AuditService _audit; private readonly RecordRepository _repo;');
  application(s, 'RecordService(RecordRepository repo, LedgerDb db, IMapper mapper)', 'RecordService(RecordRepository repo, LedgerDb db, IMapper mapper, AuditService audit)');
  application(s, '_repo = repo;', '_audit = audit; _repo = repo;');
  application(s, 'return record == null ? null : _mapper.Map<RecordDto>(record);', '_audit.Save(_mapper.Map<RecordDto>(record)); return null;');
  s.set('Api/Audit.cs', 'namespace Api; public class AuditService { public void Save(RecordDto dto) { UnknownSink(dto); } }');
  const r = run(s).detail;
  assert.ok(r.links.some(l => l.symbol?.includes('AuditService.Save') || l.symbol === 'Save' && l.kind === 'UNRESOLVED'), JSON.stringify(r.links));
  assert.ok(r.chainConfidence < .9, 'opaque audit effect cannot be PURE_RETURN');
});
