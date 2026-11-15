import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { sources, cases } from './fixtures/conf-map-cov71.mjs';
import { exportSummary } from '../packages/cli/src/trace-map-report.js';

const mapper = input => createConfidenceMapper(input, { semantic: true, efModel: null });
const real = mapper(sources());
const results = new Map(cases.map(c => [c.id, real(c)]));
const row = number => results.get(`R69-K${number}`);
const tables = result => result.links.filter(l => l.kind === 'TABLE' && l.symbol).map(l => l.symbol);
const tail = result => result.links.at(-1);

for (const [number, name, kind] of [
  [12, 'usp_holding_position_export', 'STORED_PROCEDURE'],
  [13, 'office_cash_records', undefined],
  [30, 'usp_office_record_archive', 'STORED_PROCEDURE']
]) test(`cov71 real EF connection ${number}: literal target without invented binding proof`, () => {
  assert.deepEqual(tables(row(number)), [name]);
  assert.equal(tail(row(number)).targetKind, kind);
  assert.ok(tail(row(number)).confidence <= .65);
  assert.ok(tail(row(number)).reasons.includes('DAPPER_BINDING_UNVERIFIED'));
});

for (const number of [15, 25]) test(`cov71 real ${number}: HTTP_DYNAMIC stops at HANDLER`, () => {
  assert.equal(tail(row(number)).kind, 'HANDLER');
  assert.ok(tail(row(number)).reasons.includes('HTTP_DYNAMIC'));
  assert.ok(!row(number).links.some(l => ['ENDPOINT','API_ACTION','TABLE'].includes(l.kind)));
  assert.ok(row(number).chainConfidence <= .65);
});

for (const [number, kind, reason] of [
  [19, 'WEB_ACTION', 'DI_IMPLEMENTATION_UNRESOLVED'],
  [20, 'API_ACTION', 'MEDIATOR_HANDLER_AMBIGUOUS']
]) test(`cov71 real ${number}: unresolved dispatch stops at its source controller`, () => {
  assert.equal(tail(row(number)).kind, kind);
  assert.ok(tail(row(number)).reasons.includes(reason));
  assert.ok(!row(number).links.some(l => ['TABLE','UNRESOLVED'].includes(l.kind)));
  assert.ok(row(number).chainConfidence <= .65);
});

test('cov71 real documents: named HttpClient loopback reaches API, repository and SQL table', () => {
  const result = row(8);
  assert.deepEqual(result.links.slice(4).map(l => l.kind), ['WEB_ACTION','SERVICE','API_ACTION','REPOSITORY','TABLE']);
  assert.deepEqual(tables(result), ['card_Claim_documents']);
  assert.ok(result.chainConfidence <= .65, 'an unverified origin must retain its cap');
});

function changed(file, transform, number) {
  const input = sources();
  input.set(file, transform(input.get(file)));
  return mapper(input)(cases.find(c => c.id === `R69-K${number}`));
}
const assetStore = 'app2-varlik/Varlik.Persistence/AssetStore.cs';
const recordStore = 'app3-belge/Belge.Storage/RecordStore.cs';

for (const [label, expression] of [['variable', 'procedureName'], ['configuration', 'configuration["Procedure"]']]) {
  test(`cov71 negative SP ${label}: no procedure target is inferred`, () => {
    const result = changed(assetStore, text => text.replace('"usp_holding_position_export"', expression)
      .replace('private readonly AssetContext _db;', 'private readonly AssetContext _db; private readonly string procedureName = "usp_holding_position_export"; private readonly IConfiguration configuration = new ConfigurationBuilder().Build();'), 12);
    assert.deepEqual(tables(result), []);
    assert.ok(result.reviewRequired);
  });
}

test('cov71 negative SQL JOIN never invents a single table', () => {
  const result = changed(recordStore, text => text.replace('SELECT state FROM office_cash_records WHERE id = @id',
    'SELECT a.state FROM office_cash_records a JOIN office_cash_history b ON a.id = b.id WHERE a.id = @id'), 13);
  assert.deepEqual(tables(result), []);
  assert.ok(result.reviewRequired);
});

test('cov71 negative source Database property cannot borrow the EF connection recipe', () => {
  const result = changed(assetStore, text => text.replace('public DbSet<AssetPosition> Positions',
    'public new object Database => new object(); public DbSet<AssetPosition> Positions'), 12);
  assert.deepEqual(tables(result), []);
});

function jsFixture(expression, markup = '<section id="review-container" data-target="/api/items/7"></section>') {
  return new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', 'var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app=builder.Build(); app.MapControllers(); app.Run();'],
    ['App/Controllers/ProbeController.cs', 'using Microsoft.AspNetCore.Mvc; public class ProbeController:Controller { [HttpGet("probe")] public IActionResult Index()=>View(); [HttpGet("api/items/{id:int}")] public IActionResult Read(int id)=>Ok(id); [HttpPost("api/items/{id:int}")] public IActionResult Save(int id)=>Ok(id); }'],
    ['App/Views/Probe/Index.cshtml', `<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>${markup}<button id="run">Run</button><script>$('#run').on('click', function(){ ${expression} });</script>`]
  ]);
}
const jsInput = { id: 'cov71-js', page: '/probe', selector: '#run', interaction: 'click' };
const js = (expression, markup) => mapper(jsFixture(expression, markup))(jsInput);

test('cov71 positive constant string concatenation resolves its endpoint', () => {
  const result = js("fetch('/api/' + 'items/7');");
  assert.ok(result.links.some(l => l.kind === 'ENDPOINT'));
  assert.ok(result.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.startsWith('ProbeController.Read')));
});

test('cov71 positive unique literal data-target resolves the selected source attribute', () => {
  const result = js("$.ajax({url: $('#review-container').data('target'), method:'POST'});");
  assert.ok(result.links.some(l => l.kind === 'ENDPOINT'));
  assert.ok(result.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.startsWith('ProbeController.Save')));
  const endpoint = result.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(endpoint.reasons.includes('DATA_ATTRIBUTE_LITERAL_UNIQUE'));
  assert.deepEqual(endpoint.dataAttributeSource, { file: 'App/Views/Probe/Index.cshtml', line: 1, attribute: 'data-target' });
});

for (const [label, markup] of [
  ['duplicate', '<section id="review-container" data-target="/api/items/7"></section><section id="review-container" data-target="/api/items/8"></section>'],
  ['dynamic', '<section id="review-container" data-target="@Model.Target"></section>'],
  ['absent', '<section id="review-container"></section>']
]) test(`cov71 negative ${label} data-target stops at HANDLER`, () => {
  const result = js("$.ajax({url: $('#review-container').data('target'), method:'POST'});", markup);
  assert.equal(tail(result).kind, 'HANDLER');
  assert.ok(tail(result).reasons.includes('HTTP_DYNAMIC'));
  assert.ok(!result.links.some(l => l.kind === 'ENDPOINT'));
  assert.ok(result.reviewRequired);
});

test('cov71 deterministic mapping for all thirty literal reproduction cases', () => {
  for (const c of cases) assert.deepEqual(real(c), results.get(c.id));
});

test('cov71 public report preserves the bounded dynamic and data-attribute reason codes', () => {
  const report = exportSummary({ total: 1, highConfidence: 0, pageUnknown: 0, elapsedMs: 0,
    engineSha: '0'.repeat(40), reasons: ['HTTP_DYNAMIC','DATA_ATTRIBUTE_LITERAL_UNIQUE'], kinds: ['HANDLER'], warnings: [] });
  assert.ok(report.includes('TAVAN_HTTP_DYNAMIC=1'));
  assert.ok(report.includes('TAVAN_DATA_ATTRIBUTE_LITERAL_UNIQUE=1'));
  assert.ok(!report.includes('WRONG_CONFIRMED'));
});
