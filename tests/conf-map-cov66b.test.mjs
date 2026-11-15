import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { minimalActions } from '../packages/multi-repo-workspace/src/confidence-minimal.js';

const handlers = [
  ['RequestDelegate variable', 'RequestDelegate handler = async context => { await context.Response.WriteAsync("ok"); };', 'handler'],
  ['inferred lambda', '', 'async context => { await context.Response.WriteAsync("ok"); }'],
  ['typed lambda', '', 'async (HttpContext context) => { await context.Response.WriteAsync("ok"); }'],
  ['qualified lambda', '', 'async (Microsoft.AspNetCore.Http.HttpContext context) => { await context.Response.WriteAsync("ok"); }'],
  ['aliased lambda', '', 'async (Context context) => { await context.Response.WriteAsync("ok"); }'],
  ['method group', '', 'Handlers.Get'],
];

for (const semantic of [false, true]) for (const [name, declaration, handler] of handlers) {
  test(`R54 excludes HttpContext ${name}, semantic=${semantic}`, () => {
    const sources = new Map([
      ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
      ['Web/Program.cs', `using Microsoft.AspNetCore.Http;
using Context = Microsoft.AspNetCore.Http.HttpContext;
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
${declaration}
app.MapGet("/api/test/{id:int}", ${handler});
app.Run();
public static class Handlers {
  public static async Task Get(HttpContext context) { await context.Response.WriteAsync("ok"); }
}`],
    ]);
    const result = createConfidenceMapper(sources, { semantic })({ id: 'context', page: '/api/test/1', selector: 'GET /api/test/{id}', interaction: 'click' });
    const action = result.links.find(l => l.kind === 'API_ACTION');
    assert.ok(action, JSON.stringify(result.links));
    assert.ok(action.confidence <= .65, JSON.stringify(action));
    assert.ok(!action.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'), JSON.stringify(action));
  });
}

test('R54 unavailable route semantics cannot promote a cached unique handler target', () => {
  const method = { name: 'Get', column: 12, isStatic: true };
  const owner = { file: 'Web/Handlers.cs', qualifiedName: 'Handlers', methods: [method] };
  const registration = { route: '/api/test', groups: [], kind: 'MapGet', methodGroup: true,
    semantic: { status: 'UNAVAILABLE' }, handlerTarget: { file: owner.file, type: owner.qualifiedName, column: method.column } };
  const [action] = minimalActions({ types: [owner], minimalRoutes: [registration] });
  assert.equal(action.minimalMethodGroup, undefined);
  assert.equal(action.fallback, true);
});
