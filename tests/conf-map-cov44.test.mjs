import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { fixture, input } from './fixtures/conf-map-cov44.mjs';

const mapper = sources => createConfidenceMapper(sources, { semantic: true, efModel: null });
const positive = mapper(fixture());
const rings = (r, kind) => r.links.filter(l => l.kind === kind);
const closed = r => assert.ok(r.chainConfidence < .9, JSON.stringify(r.links));
const edit = (s, file, from, to) => s.set(file, s.get(file).replace(from, to));
const program = (s, from, to) => edit(s, 'Web/Program.cs', from, to);
const source = (s, from, to) => edit(s, 'Web/Desk.cs', from, to);
const script = (s, from, to) => edit(s, 'Web/wwwroot/js/desk.js', from, to);

test('R38a concrete self registration proves the gateway declaration independently of missing Refit metadata', () => {
  const r = positive(input('#browse'));
  const gateway = rings(r, 'SERVICE').find(l => l.symbol.startsWith('DeskGateway.'));
  assert.ok(gateway?.confidence >= .92, JSON.stringify(r.links));
  assert.equal(gateway.line, 8);
  assert.ok(gateway.reasons.includes('DI_SOURCE_BINDING_INDEPENDENT'));
  assert.ok(!gateway.reasons.includes('INSTANCE_APPLICABILITY_UNVERIFIED'));
  assert.ok(rings(r, 'REFIT')[0]?.confidence >= .92);
});

test('R38b unique source/package recipe removes the unavailable type ceiling with a delegating handler', () => {
  const refit = rings(positive(input('#direct')), 'REFIT')[0];
  assert.ok(refit?.confidence >= .92);
  assert.ok(refit.reasons.includes('REFIT_PACKAGE_RECIPE'));
  assert.ok(!refit.reasons.includes('TYPE_SEMANTICS_UNVERIFIED'));
});

test('R38c two distinct typed clients sharing configuration retain the unique workspace request path', () => {
  const r = positive(input('#history'));
  const client = rings(r, 'SERVICE').find(l => l.symbol.startsWith('HistoryClient.'));
  assert.ok(client?.confidence >= .92, JSON.stringify(r.links));
  assert.equal(client.line, 13);
  assert.ok(rings(r, 'API_ACTION').some(l => l.file === 'Api/Controllers.cs' && l.confidence >= .92));
  assert.ok(!r.links.some(l => l.reasons.includes('HTTPCLIENT_CONFIGURATION_AMBIGUOUS')));
  assert.equal(rings(r, 'HTTP_CLIENT').length, 0);
});

for (const selector of ['#filter', '#help', '#teminat-expand', '#teminat-reset']) test('R38d local UI terminates at a nonempty ACTION ' + selector, () => {
  const r = positive(input(selector));
  assert.ok(r.chainConfidence >= .9, JSON.stringify(r.links));
  assert.ok(rings(r, 'ACTION').length > 0);
  assert.ok(rings(r, 'ACTION').every(l => l.file && l.symbol && l.confidence >= .9 && l.reasons.includes('LOCAL_UI_EFFECT')));
  assert.ok(!r.links.some(l => ['ENDPOINT', 'WEB_ACTION', 'API_ACTION', 'SERVICE', 'REFIT'].includes(l.kind)));
  if (selector === '#help') assert.equal(rings(r, 'HANDLER')[0].symbol, 'showDeskHelp(...)');
});

for (const registration of ['AddTransient<DeskGateway>()', 'AddSingleton<DeskGateway>()', 'AddScoped<DeskGateway, DeskGateway>()']) test('R38a self registration form ' + registration, () => {
  const s = fixture(); program(s, 'AddScoped<DeskGateway>()', registration);
  const r = mapper(s)(input('#browse'));
  assert.ok(rings(r, 'SERVICE')[0]?.confidence >= .92, JSON.stringify(r.links));
});

const negatives = [
  ['two concrete registrations with different lifetimes', '#browse', s => program(s, 'builder.Services.AddScoped<DeskGateway>();', 'builder.Services.AddScoped<DeskGateway>(); builder.Services.AddTransient<DeskGateway>();')],
  ['two concrete constructors', '#browse', s => source(s, 'public DeskGateway(IDeskApi api)', 'public DeskGateway() {} public DeskGateway(IDeskApi api)')],
  ['unregistered constructor dependency', '#browse', s => source(s, 'DeskGateway(IDeskApi api)', 'DeskGateway(IDeskApi api, MissingDependency missing)')],
  ['concrete field reassigned after injection', '#browse', s => {
    source(s, 'private readonly DeskGateway _gateway', 'private DeskGateway _gateway');
    source(s, '=> Json(await _gateway.BrowseAsync(ct));', '{ _gateway = null; return Json(await _gateway.BrowseAsync(ct)); }');
  }],
  ['duplicate Refit interface in another project', '#direct', s => s.set('Api/Duplicate.cs', 'using Refit; public interface IDeskApi { [Get("/api/v1/Guarantees")] Task<object> BrowseAsync(CancellationToken ct); }')],
  ['nonliteral Refit attribute', '#direct', s => source(s, '[Get("/api/v1/Guarantees")]', '[Get(Paths.Route)]')],
  ['missing Refit registration', '#direct', s => program(s, /builder.Services.AddRefitClient[^;]+;/, '')],
  ['same typed client with conflicting configuration', '#history', s => program(s, 'var app = builder.Build();', 'builder.Services.AddHttpClient<HistoryClient>(c => c.BaseAddress = new Uri("https://other.invalid")); var app = builder.Build();')],
  ['named client with conflicting configuration', '#history', s => {
    program(s, 'var app = builder.Build();', 'builder.Services.AddHttpClient("x", c => c.BaseAddress = new Uri("https://one.invalid")); builder.Services.AddHttpClient("x", c => c.BaseAddress = new Uri("https://two.invalid")); var app = builder.Build();');
    source(s, 'private readonly HttpClient _http;', 'private readonly IHttpClientFactory _factory;');
    source(s, 'HistoryClient(HttpClient http) { _http = http; }', 'HistoryClient(IHttpClientFactory factory) { _factory = factory; }');
    source(s, '=> await _http.GetFromJsonAsync', '=> await _factory.CreateClient("x").GetFromJsonAsync');
  }],
  ['dynamic local target', '#teminat-expand', s => script(s, "$('#desk-counts').prop", "$('#' + id).prop")],
  ['computed literal local target', '#teminat-reset', s => script(s, "$('#desk-query').val", "$('#desk-' + 'query').val")],
  ['duplicate local target', '#teminat-expand', s => edit(s, 'Web/Views/Desk/Index.cshtml', '<div id="desk-counts"></div>', '<div id="desk-counts"></div><div id="desk-counts"></div>')],
  ['conditionally rendered local target', '#teminat-expand', s => edit(s, 'Web/Views/Desk/Index.cshtml', '<div id="desk-counts"></div>', '@if(ViewBag.ShowCounts) { <div id="desk-counts"></div> }')],
  ['two loaded global onclick functions', '#help', s => {
    edit(s, 'Web/Views/Desk/Index.cshtml', '</script><script src="/js/desk.js">', '</script><script src="/js/other.js"></script><script src="/js/desk.js">');
    s.set('Web/wwwroot/js/other.js', 'function showDeskHelp() { document.getElementById("desk-help").close(); }');
  }],
  ['opaque setter callback', '#filter', s => script(s, 'return !value;', 'return opaque(value);')],
  ['configuration mutation', '#history', s => program(s, 'var app = builder.Build();', 'builder.Configuration["DeskApi:BaseUrl"] = "https://other.invalid"; var app = builder.Build();')],
  ['unknown origin and no API route', '#history', s => edit(s, 'Api/Controllers.cs', 'api/v1/VaultOrders/history', 'api/v1/Other/history')],
  ['unknown origin and duplicate API route', '#history', s => s.set('Api/Other.cs', 'using Microsoft.AspNetCore.Mvc; [Route("api/v1/VaultOrders/history")] public class OtherController:ControllerBase { [HttpGet] public object Read()=>null; }')],
];
for (const [name, selector, mutate] of negatives) test('R38 fail-closed: ' + name, () => {
  const s = fixture(); mutate(s); closed(mapper(s)(input(selector)));
});

test('R38 local effect plus ajax continues through HTTP', () => {
  const s = fixture(); script(s, "$('#desk-counts').prop('hidden', false);", "$('#desk-counts').prop('hidden', false); $.get('/desk/direct');");
  const r = mapper(s)(input('#teminat-expand'));
  assert.ok(rings(r, 'ENDPOINT').length > 0, JSON.stringify(r.links));
  assert.ok(rings(r, 'REFIT').length > 0);
});

test('R38b a delegating handler without configuration preserves gateway activation', () => {
  const s = fixture(); program(s, '.ConfigureHttpClient(c => c.BaseAddress = new Uri(builder.Configuration["DeskApi:BaseUrl"] ?? "https://desk-api.invalid"))', '');
  const r = mapper(s)(input('#browse'));
  assert.ok(rings(r, 'SERVICE')[0]?.confidence >= .92, JSON.stringify(r.links));
  assert.ok(rings(r, 'REFIT')[0]?.confidence >= .92);
});

test('R38a a sole private constructor assignment proves a concrete field without readonly', () => {
  const s = fixture(); source(s, 'private readonly DeskGateway _gateway', 'private DeskGateway _gateway');
  const r = mapper(s)(input('#browse'));
  assert.ok(rings(r, 'SERVICE')[0]?.confidence >= .92, JSON.stringify(r.links));
});

test('R38b a different-arity Refit method does not obscure the selected signature', () => {
  const s = fixture(); source(s, 'public interface IDeskApi {', 'public interface IDeskApi { [Get("/api/v1/Other")] Task<List<DeskDto>> BrowseAsync(int id, CancellationToken ct);');
  assert.ok(rings(mapper(s)(input('#direct')), 'REFIT')[0]?.confidence >= .92);
});

test('R38b same-arity Refit overloads stay ambiguous', () => {
  const s = fixture(); source(s, 'public interface IDeskApi {', 'public interface IDeskApi { [Get("/api/v1/Other")] Task<List<DeskDto>> BrowseAsync(int id);');
  closed(mapper(s)(input('#direct')));
});

test('R38d dialog close is a local effect', () => {
  const s = fixture(); script(s, '.showModal()', '.close()');
  assert.ok(mapper(s)(input('#help')).chainConfidence >= .9);
});

for (const effect of [
  "$('#desk-counts').attr('hidden', false)", "$('#desk-counts').text('ready')", "$('#desk-counts').html('ready')",
  "$('#desk-counts').addClass('ready')", "$('#desk-counts').removeClass('ready')", "$('#desk-counts').toggleClass('ready')",
  "$('#desk-counts').show()", "$('#desk-counts').hide()", "$('#desk-counts').toggle()",
  "document.getElementById('desk-counts').hidden = false", "document.getElementById('desk-counts').classList.add('ready')",
]) test('R38d finite local effect: ' + effect, () => {
  const s = fixture(); script(s, "$('#desk-counts').prop('hidden', false)", effect);
  const r = mapper(s)(input('#teminat-expand'));
  assert.ok(r.chainConfidence >= .9, JSON.stringify(r.links));
  assert.equal(rings(r, 'ENDPOINT').length, 0);
});
