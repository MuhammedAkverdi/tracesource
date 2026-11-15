import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { exportSummary } from '../packages/cli/src/trace-map-report.js';
import { wrapperCases, wrapperInput } from './fixtures/conf-map-cov34.mjs';

const cases = wrapperCases();
const map = name => createConfidenceMapper(cases[name], { semantic: true, efModel: null })(wrapperInput);
const client = r => r.links.filter(l => l.file === 'Web/Client.cs' && l.kind === 'SERVICE');
function declaration(r, symbol = 'ItemClient.ReadAsync(int id)', confidence = .92) {
  assert.equal(client(r).length, 1);
  assert.equal(client(r)[0].symbol, symbol);
  assert.equal(client(r)[0].line, 9);
  assert.equal(client(r)[0].confidence, confidence);
  assert.ok(!r.links.some(l => l.kind === 'HTTP_CLIENT'));
  return client(r)[0];
}

for (const name of ['mvc', 'jquery']) test(`R32 positive ${name}: typed wrapper is SERVICE at declaration, remainder preserved`, () => {
  const r = map(name);
  const service = declaration(r);
  assert.ok(service.reasons.includes('HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'));
  const apiIndex = r.links.findIndex(l => l.kind === 'API_ACTION');
  assert.deepEqual(r.links.slice(apiIndex).map(l => [l.kind, l.symbol, l.confidence]), [
    ['API_ACTION', 'ItemsController.Read(int id)', .92],
    ['SERVICE', 'ItemLogic.Read(int id)', .65],
    ['REPOSITORY', 'ItemRepository.Read(int id)', .65],
    ['DBSET', 'ItemContext.Items: DbSet<Item>', .65],
    ['ENTITY_CONFIG', '[Table] Item', .65],
    ['TABLE', 'items', .65]
  ]);
  assert.equal(r.chainConfidence, .65);
  if (name === 'jquery') assert.ok(r.links.some(l => l.kind === 'HANDLER' && l.confidence === .96));
});

test('R32 negative: two routes retain both API branches without raising transport confidence', () => {
  const r = map('multiple');
  declaration(r);
  assert.deepEqual(r.links.filter(l => l.kind === 'API_ACTION').map(l => [l.symbol, l.confidence]), [
    ['ItemsController.Other(int id)', .92], ['ItemsController.Read(int id)', .92]
  ]);
  assert.equal(r.chainConfidence, .65);
});

test('R32 negative: an unassigned HttpClient field retains .65 and the unresolved chain', () => {
  const r = map('unassigned');
  declaration(r, undefined, .65);
  assert.equal(r.chainConfidence, 0);
});

for (const [name, chain] of [['lambda', .65], ['local', 0]]) test(`R32 negative ${name}: enclosing declaration retains .65 despite source target proof`, () => {
  const r = map(name);
  const method = declaration(r, undefined, .65);
  assert.ok(method.reasons.includes('HTTPCLIENT_CALL_ACTIVATION_UNVERIFIED'));
  assert.equal(r.chainConfidence, chain);
});

test('R32 negative: partial candidates remain .55 and do not duplicate the method ring', () => {
  const r = map('partial');
  declaration(r, undefined, .55);
  assert.equal(r.chainConfidence, .55);
});

test('R32 negative: closed generic declaration keeps its bound symbol and existing confidence', () => {
  const r = map('generic');
  declaration(r, 'ItemClient<string>.ReadAsync(int id)');
  assert.equal(r.chainConfidence, .65);
});

test('R32 negative: default interface body cannot become a proven class wrapper', () => {
  const r = map('defaultInterface');
  assert.equal(client(r).length, 0);
  assert.equal(r.chainConfidence, 0);
});

test('R32: an existing service ring absorbs transport proof once and retains .92', () => {
  const r = map('service');
  declaration(r, 'ItemService.ReadAsync(int id)');
  assert.equal(r.chainConfidence, .65);
});

test('R32 exclusion: direct controller transport keeps the existing WEB_ACTION and HTTP_CLIENT', () => {
  const r = map('direct');
  assert.equal(client(r).length, 0);
  assert.equal(r.links.filter(l => l.kind === 'WEB_ACTION').length, 1);
  assert.equal(r.links.filter(l => l.kind === 'HTTP_CLIENT').length, 1);
  assert.equal(r.chainConfidence, .65);
});

test('R32 / R26: wrapper declaration preserves the external boundary and confidence', () => {
  const r = map('external');
  declaration(r);
  const external = r.links.find(l => l.kind === 'EXTERNAL_SERVICE');
  assert.equal(external.line, 10);
  assert.equal(external.symbol, 'GET /items');
  assert.equal(external.confidence, .92);
  assert.equal(r.chainConfidence, .92);
});

test('R32 report projection preserves SERVICE and transport reason codes', () => {
  const summary = exportSummary({ total: 1, highConfidence: 1, pageUnknown: 0, elapsedMs: 1,
    engineSha: 'a'.repeat(40), kinds: ['SERVICE'], reasons: ['HTTPCLIENT_LITERAL_BASEADDRESS', 'HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE'], warnings: [] });
  for (const code of ['SERVICE', 'HTTPCLIENT_LITERAL_BASEADDRESS', 'HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE']) assert.ok(summary.includes(code));
  assert.ok(!summary.includes('OTHER_REASON'));
});

test('R32 exclusion: Refit interface remains a REFIT declaration ring', () => {
  const sources = wrapperCases().mvc;
  sources.set('Web/Web.csproj', sources.get('Web/Web.csproj').replace('</ItemGroup>', '<PackageReference Include="Refit.HttpClientFactory" Version="7.1.2" /></ItemGroup>'));
  sources.set('Web/Program.cs', sources.get('Web/Program.cs').replace('AddHttpClient<IItemClient, ItemClient>', 'AddRefitClient<IItemClient>().ConfigureHttpClient'));
  sources.set('Web/Client.cs', `using Refit;
public interface IItemClient {
  [Get("/api/items/{id}")]
  Task<string> ReadAsync(int id);
}`);
  const r = createConfidenceMapper(sources, { semantic: true, efModel: null })(wrapperInput);
  assert.equal(r.links.filter(l => l.kind === 'REFIT').length, 1);
  assert.equal(r.links.find(l => l.kind === 'REFIT').symbol, 'IItemClient.ReadAsync(int id)');
  assert.equal(client(r).length, 0);
  assert.ok(!r.links.some(l => l.kind === 'HTTP_CLIENT'));
});
