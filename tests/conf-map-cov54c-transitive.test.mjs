import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transitivePartialFixture } from './fixtures/conf-map-cov54c.mjs';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

const root = mkdtempSync(join(tmpdir(), 'trace-cov54c-transitive-tests-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const savedPackages = process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore or emitted package metadata');
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = savedPackages;
  rmSync(root, { recursive: true, force: true });
});
const ui = i => ({ id: 'R47c-transitive-ui-' + i, page: '/search' + i, selector: '#read', interaction: 'click' });
const api = i => ({ id: 'R47c-transitive-api-' + i, page: '/api/read' + i, selector: 'GET /api/read' + i, interaction: 'http' });
function single(options) {
  return new Map([...transitivePartialFixture(options)].filter(([f]) => f.startsWith('App0/') || f.startsWith('app1-police/') || f.startsWith('app2-ledger/Contracts0/')));
}
function run(s) {
  let catalog; const options = { semantic: true, efModel: null, metadata: discoverConfMapMetadata(root, s), onCatalog: c => catalog = c };
  const map = createConfidenceMapper(s, options);
  return { map, catalog, baseline: () => createConfidenceMapper(s, { ...options, onCatalog: undefined, _r47Baseline: true }) };
}
function low(result, kind = 'WEB_ACTION') {
  const links = result.links.filter(l => l.kind === kind); assert.ok(links.length, JSON.stringify(result.links));
  assert.ok(links.every(l => l.confidence < .90), JSON.stringify(links));
  assert.equal(links.filter(l => l.confidence >= .90).length, 0, 'HIGH_WRONG=0');
}
function monotonic(before, after) {
  const shape = ({ confidence, reasons, ...rest }) => rest;
  assert.deepEqual(after.links.map(shape), before.links.map(shape)); assert.equal(after.endpoint, before.endpoint);
  for (let i = 0; i < before.links.length; i++) {
    assert.ok(after.links[i].confidence >= before.links[i].confidence);
    if (before.links[i].confidence >= .92) assert.deepEqual(after.links[i], before.links[i]);
  }
}
for (const depth of [2, 3]) test(`R47c transitive depth ${depth} supplies cross-app source bases across net6/net7/net8`, () => {
  const { map, catalog, baseline } = run(transitivePartialFixture({ depth })); const old = baseline();
  assert.ok(catalog.semanticProjects.every(p => p.status === 'PACKAGE_REFERENCES_PARTIAL'));
  for (let i = 0; i < 3; i++) for (const [input, kinds, app] of [[ui(i), ['UI', 'WEB_ACTION'], 'Web'], [api(i), ['API_ACTION'], 'Api']]) {
    const result = map(input); monotonic(old(input), result);
    for (const kind of kinds) assert.ok(result.links.some(l => l.kind === kind && l.confidence === .92 && l.reasons.includes('PACKAGE_REFERENCES_PARTIAL')), JSON.stringify(result.links));
    assert.ok(catalog.semanticProjects.find(p => p.file === `App${i}/${app}/${app}.csproj`).references.includes('Kurum.Framework'));
  }
});
test('R47c transitive private assets retain the direct consumer but hide the base from its parent', () => {
  const { map, catalog } = run(single({ privateAssets: 'all' })); low(map(ui(0))); low(map(api(0)), 'API_ACTION');
  assert.ok(catalog.semanticProjects.find(p => p.file === 'App0/X.Domain/X.Domain.csproj').references.includes('Kurum.Framework'));
  assert.ok(!catalog.semanticProjects.find(p => p.file === 'App0/Web/Web.csproj').references.includes('Kurum.Framework'));
});
test('R47c transitive PrivateAssets child metadata also hides the referenced base', () => {
  const s = single(); const f = 'App0/X.Domain/X.Domain.csproj';
  s.set(f, s.get(f).replace(' /></ItemGroup>', '><PrivateAssets>all</PrivateAssets></ProjectReference></ItemGroup>'));
  low(run(s).map(ui(0)));
});
for (const disableAt of ['consumer', 'domain']) test(`R47c transitive DisableTransitiveProjectReferences at ${disableAt} keeps the base unresolved`, () => {
  const { map } = run(single({ depth: 3, disableAt })); low(map(ui(0))); low(map(api(0)), 'API_ACTION');
});
test('R47c transitive duplicate fully qualified bases from distinct projects remain ambiguous', () => {
  const s = single(); s.set('app3-other/Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><AssemblyName>OtherBase</AssemblyName></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>');
  s.set('app3-other/Other/Base.cs', 'namespace Kurum.Framework; public abstract class KurumController : Microsoft.AspNetCore.Mvc.Controller { } public abstract class KurumApiController : Microsoft.AspNetCore.Mvc.ControllerBase { }');
  const f = 'App0/X.Domain/X.Domain.csproj'; s.set(f, s.get(f).replace('</ItemGroup>', '<ProjectReference Include="../../app3-other/Other/Other.csproj" /></ItemGroup>'));
  const { map, catalog } = run(s); low(map(ui(0))); low(map(api(0)), 'API_ACTION');
  assert.ok(catalog.semanticProjects.find(p => p.file === 'App0/Web/Web.csproj').codes.some(c => ['CS0433', 'CS0104'].includes(c)));
});
test('R47c transitive missing source project remains fail closed', () => {
  const s = single(); s.delete('app1-police/Kurum.Framework/Kurum.Framework.csproj'); const { map } = run(s); low(map(ui(0))); low(map(api(0)), 'API_ACTION');
});
test('R47c transitive project cycle remains fail closed', () => {
  const s = single(); const f = 'app1-police/Kurum.Framework/Kurum.Framework.csproj';
  s.set(f, s.get(f).replace('</ItemGroup>', '<ProjectReference Include="../../App0/X.Domain/X.Domain.csproj" /></ItemGroup>'));
  const { map } = run(s); low(map(ui(0))); low(map(api(0)), 'API_ACTION');
});
test('R47c transitive diamond includes each source compilation once', () => {
  const s = single(); s.set('App0/Other.Domain/Other.Domain.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net6.0</TargetFramework><AssemblyName>OtherDomain</AssemblyName></PropertyGroup><ItemGroup><ProjectReference Include="../../app1-police/Kurum.Framework/Kurum.Framework.csproj" /></ItemGroup></Project>');
  const f = 'App0/Web/Web.csproj'; s.set(f, s.get(f).replace('</ItemGroup>', '<ProjectReference Include="../Other.Domain/Other.Domain.csproj" /></ItemGroup>'));
  const { map, catalog } = run(s); assert.ok(map(ui(0)).links.some(l => l.kind === 'WEB_ACTION' && l.confidence === .92));
  assert.equal(catalog.semanticProjects.find(p => p.file === f).references.filter(n => n === 'Kurum.Framework').length, 1);
});
test('R47c transitive unknown opt-out metadata cannot prove a public closure', () => {
  for (const metadata of ['<DisableTransitiveProjectReferences>$(UnknownFlag)</DisableTransitiveProjectReferences>', '<DisableTransitiveProjectReferences>not-a-boolean</DisableTransitiveProjectReferences>']) {
    const s = single(), f = 'App0/X.Domain/X.Domain.csproj'; s.set(f, s.get(f).replace('</PropertyGroup>', metadata + '</PropertyGroup>'));
    low(run(s).map(ui(0)));
  }
});
test('R47c transitive unknown PrivateAssets metadata cannot hide possible candidates', () => {
  low(run(single({ privateAssets: '$(UnknownAssets)' })).map(ui(0)));
});
test('R47c transitive distinct source projects with the same assembly identity stay low', () => {
  const s = single(); s.set('app3-other/Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><AssemblyName>Kurum.Framework</AssemblyName></PropertyGroup></Project>');
  s.set('app3-other/Other/Base.cs', 'namespace Kurum.Framework; public abstract class KurumController { }');
  const f = 'App0/X.Domain/X.Domain.csproj'; s.set(f, s.get(f).replace('</ItemGroup>', '<ProjectReference Include="../../app3-other/Other/Other.csproj" /></ItemGroup>'));
  low(run(s).map(ui(0)));
});
