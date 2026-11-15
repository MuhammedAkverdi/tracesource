import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mixedPartialFixture } from './fixtures/conf-map-cov54c.mjs';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { PARTIAL_IMPORT_INVENTORY } from '../packages/csharp-dotnet-adapter/src/confidence-import-inventory.js';

const root = mkdtempSync(join(tmpdir(), 'trace-cov54c-tests-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const savedPackages = process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore or manufactured package assembly');
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = savedPackages;
  rmSync(root, { recursive: true, force: true });
});
const ui = i => ({ id: 'R47c-ui-' + i, page: '/search' + i, selector: '#read', interaction: 'click' });
const api = i => ({ id: 'R47c-api-' + i, page: '/api/read' + i, selector: 'GET /api/read' + i, interaction: 'http' });
const single = () => new Map([...mixedPartialFixture()].filter(([f]) => f.startsWith('App0/') || f.startsWith('Kurum.Framework/')));
function edit(s, file, from, to) { assert.ok(s.get(file)?.includes(from)); s.set(file, s.get(file).replace(from, to)); }
function run(s) {
  let catalog;
  const options = { semantic: true, efModel: null, metadata: discoverConfMapMetadata(root, s), onCatalog: c => catalog = c };
  const map = createConfidenceMapper(s, options);
  return { map, catalog, baseline: () => createConfidenceMapper(s, { ...options, onCatalog: undefined, _r47Baseline: true }) };
}
function low(result, kind = 'WEB_ACTION', code) {
  const links = result.links.filter(l => l.kind === kind); assert.ok(links.length, JSON.stringify(result.links));
  assert.ok(links.every(l => l.confidence < .90), JSON.stringify(links));
  assert.equal(links.filter(l => l.confidence >= .90).length, 0, 'HIGH_WRONG=0');
  if (code) assert.ok(links.some(l => l.reasons.includes(code)), JSON.stringify(links));
}
function monotonic(before, after) {
  const shape = ({ confidence, reasons, ...rest }) => rest;
  assert.deepEqual(after.links.map(shape), before.links.map(shape)); assert.equal(after.endpoint, before.endpoint);
  for (let i = 0; i < before.links.length; i++) {
    assert.ok(after.links[i].confidence >= before.links[i].confidence);
    if (before.links[i].confidence >= .92) assert.deepEqual(after.links[i], before.links[i]);
  }
}
test('R47c mixed-file partial non-Web framework supplies source bases across net6/net7/net8', () => {
  const { map, catalog, baseline } = run(mixedPartialFixture()); const old = baseline();
  assert.equal(catalog.semanticProjects.length, 7);
  assert.ok(catalog.semanticProjects.every(p => p.status === 'PACKAGE_REFERENCES_PARTIAL' && p.errors > 0));
  const shared = catalog.semanticProjects.find(p => p.file === 'Kurum.Framework/Kurum.Framework.csproj');
  assert.ok(shared.references.includes('Microsoft.AspNetCore.Mvc.Core'));
  for (const name of ['KurumController', 'KurumApiController']) {
    const type = catalog.types.find(t => t.name === name); assert.equal(type.semantic.status, 'RESOLVED');
    assert.ok(type.semantic.bases.every(Boolean));
  }
  for (let i = 0; i < 3; i++) for (const [input, kinds] of [[ui(i), ['UI', 'WEB_ACTION']], [api(i), ['API_ACTION']]]) {
    const result = map(input); monotonic(old(input), result);
    for (const kind of kinds) assert.ok(result.links.some(l => l.kind === kind && l.confidence === .92), JSON.stringify(result.links));
  }
  assert.ok(catalog.partialRejections.some(r => r.file.endsWith('KurumTemelleri.cs') && r.line === 9 && r.reason === 'PACKAGE_PARTIAL_REJECTED_BASE_TYPE_ERROR'));
});
test('R47c registered noncolliding EF imports on consumer headers permit only monotonic upgrades', () => {
  const s = mixedPartialFixture();
  for (const [file, text] of s) if (file.endsWith('Controller.cs')) s.set(file, 'using Microsoft.EntityFrameworkCore;\nusing Microsoft.EntityFrameworkCore.Diagnostics;\n' + text);
  const { map, baseline } = run(s); const old = baseline();
  for (let i = 0; i < 3; i++) for (const [input, kinds] of [[ui(i), ['UI', 'WEB_ACTION']], [api(i), ['API_ACTION']]]) {
    const result = map(input); monotonic(old(input), result);
    for (const kind of kinds) assert.ok(result.links.some(l => l.kind === kind && l.confidence === .92 && l.reasons.includes('PACKAGE_REFERENCES_PARTIAL')), JSON.stringify(result.links));
  }
});
test('R47c source base whose own parent is missing remains BASE_TYPE_ERROR', () => {
  const s = single(); edit(s, 'Kurum.Framework/KurumTemelleri.cs', 'KurumController : Controller', 'KurumController : MissingPackageController');
  const { map } = run(s); low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_BASE_TYPE_ERROR'); low(map(ui(0)), 'UI');
});
test('R47c ambiguous same-named ProjectReference bases stay low', () => {
  const s = single(); s.set('Kurum.Framework/Other.cs', 'namespace Other; public abstract class KurumController : Microsoft.AspNetCore.Mvc.Controller { }');
  s.set('App0/Web/SearchController.cs', 'using Other;\n' + s.get('App0/Web/SearchController.cs'));
  const { map } = run(s); low(map(ui(0))); low(map(ui(0)), 'UI');
});
test('R47c unknown missing namespace cannot be assumed disjoint from Controller', () => {
  const s = single(); s.set('App0/Web/SearchController.cs', 'using Missing.Vendor;\n' + s.get('App0/Web/SearchController.cs'));
  const { map } = run(s); low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED');
});
test('R47c unknown import on a referenced base header also rejects the consumer', () => {
  const s = single(); s.set('Kurum.Framework/KurumTemelleri.cs', 'using Missing.Vendor;\n' + s.get('Kurum.Framework/KurumTemelleri.cs'));
  const { map } = run(s); low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED');
});
test('R47c registered EF type name colliding with a bound source parameter stays low', () => {
  const s = single(); const f = 'App0/Web/SearchController.cs';
  edit(s, f, 'IActionResult Read()', 'IActionResult Read(DbContext value)');
  s.set(f, 'using Microsoft.EntityFrameworkCore;\n' + s.get(f) + '\npublic class DbContext { }');
  const { map } = run(s); low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED');
});
test('R47c registered EF extension name cannot certify a same-named source call', () => {
  const s = single(); const f = 'App0/Web/SearchController.cs';
  s.set(f, 'using Microsoft.EntityFrameworkCore;\n' + s.get(f).replaceAll('_service.Read()', '_service.ToListAsync()').replace('int Read()', 'int ToListAsync()'));
  const { map, catalog } = run(s); low(map(ui(0)), 'SERVICE');
  assert.ok(catalog.partialRejections.some(r => r.nodeKind === 'InvocationExpression' && r.reason === 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED'));
});
test('R47c malformed reference project never supplies a source base compilation', () => {
  const s = single(); s.set('Kurum.Framework/Kurum.Framework.csproj', '<Project>');
  const { map, catalog } = run(s); low(map(ui(0)));
  assert.equal(catalog.semanticProjects.find(p => p.file === 'Kurum.Framework/Kurum.Framework.csproj').status, 'PROJECT_UNAVAILABLE');
});
test('R47c unknown global imports and unresolved aliases/static imports stay closed', () => {
  for (const directive of ['global using Missing.Vendor;', 'using EF = Microsoft.EntityFrameworkCore;', 'using static Microsoft.EntityFrameworkCore.DbContext;']) {
    const s = single(); s.set('App0/Web/Imports.cs', directive);
    if (!directive.startsWith('global')) s.set('App0/Web/SearchController.cs', directive + '\n' + s.get('App0/Web/SearchController.cs'));
    const { map } = run(s); low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED');
  }
});
test('R47c import inventory is versioned, exact, and limited to existing EF/Refit recipes', () => {
  assert.equal(PARTIAL_IMPORT_INVENTORY.version, 'trace-known-api/1');
  assert.deepEqual(Object.keys(PARTIAL_IMPORT_INVENTORY.namespaces), ['Microsoft.EntityFrameworkCore', 'Microsoft.EntityFrameworkCore.Diagnostics', 'Refit']);
  assert.ok(PARTIAL_IMPORT_INVENTORY.namespaces['Microsoft.EntityFrameworkCore'].includes('DbContext'));
  assert.ok(PARTIAL_IMPORT_INVENTORY.namespaces['Microsoft.EntityFrameworkCore'].includes('ToListAsync'));
  assert.ok(PARTIAL_IMPORT_INVENTORY.namespaces.Refit.includes('GetAttribute'));
});
test('R47c Refit inventory permits disjoint headers but rejects source attribute name collisions', () => {
  const s = single(), f = 'App0/Web/SearchController.cs';
  s.set(f, 'using Refit;\n' + s.get(f));
  assert.ok(run(s).map(ui(0)).links.some(l => l.kind === 'WEB_ACTION' && l.confidence === .92));
  edit(s, f, '[HttpGet("read")]', '[Get] [HttpGet("read")]');
  s.set(f, s.get(f) + '\npublic class GetAttribute : System.Attribute { }');
  low(run(s).map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED');
});
test('R47c namespace prefixes do not authorize unregistered EF subnamespaces', () => {
  const s = single(), f = 'App0/Web/SearchController.cs';
  s.set(f, 'using Microsoft.EntityFrameworkCore.Unregistered;\n' + s.get(f));
  low(run(s).map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED');
});
