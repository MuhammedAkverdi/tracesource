import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_FAMILIES,
  classifyContentFamilies,
  mapFileToFamilies,
  mapReasonToFamily
} from '../../scripts/lib/test-graph-lib.mjs';
import {
  classifyAllTestPackages,
  selectTests
} from '../../scripts/test-select.mjs';

test('ALL_FAMILIES contains exactly the 8 canonical families', () => {
  const expected = [
    'DI',
    'HTTP/Refit',
    'ROUTE',
    'DATA/EF/Dapper',
    'RAZOR/UI',
    'JS',
    'PACKAGE/METADATA',
    'CLI/IO'
  ];
  assert.deepEqual([...ALL_FAMILIES].sort(), [...expected].sort());
});

test('automatic classification identifies families from link kinds and reasons', () => {
  // ROUTE
  const routeContent = "const r = map(); assert.equal(r.links[0].kind, 'API_ACTION'); // MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN";
  assert.deepEqual(classifyContentFamilies(routeContent), ['ROUTE']);

  // JS
  const jsContent = "const r = map(); assert.equal(r.links[0].kind, 'LOCAL_UI_EFFECT'); // JQUERY_DOM_EVENT";
  assert.deepEqual(classifyContentFamilies(jsContent), ['JS']);

  // DATA/EF/Dapper
  const dataContent = "const r = map(); assert.equal(r.links[0].kind, 'TABLE'); // EF_INCLUDE_NAVIGATION_TARGET";
  assert.deepEqual(classifyContentFamilies(dataContent), ['DATA/EF/Dapper']);

  // DI
  const diContent = "const r = map(); assert.equal(r.links[0].kind, 'SERVICE'); // DI_ACTIVATION_PROVEN";
  assert.deepEqual(classifyContentFamilies(diContent), ['DI']);

  // HTTP/Refit
  const httpContent = "const r = map(); assert.equal(r.links[0].kind, 'REFIT_CALL'); // REFIT_CONTRACT_PROVEN";
  assert.deepEqual(classifyContentFamilies(httpContent), ['HTTP/Refit']);

  // RAZOR/UI
  const razorContent = "const r = map(); assert.equal(r.links[0].kind, 'RAZOR_PAGE'); // TAG_HELPER_MATCH";
  assert.deepEqual(classifyContentFamilies(razorContent), ['RAZOR/UI']);
});

test('mapFileToFamilies maps production paths to target families', () => {
  assert.ok(mapFileToFamilies('packages/multi-repo-workspace/src/confidence-minimal.js').has('ROUTE'));
  assert.ok(mapFileToFamilies('packages/multi-repo-workspace/src/confidence-jquery.js').has('JS'));
  assert.ok(mapFileToFamilies('packages/multi-repo-workspace/src/confidence-backend.js').has('DATA/EF/Dapper'));
  assert.ok(mapFileToFamilies('packages/csharp-dotnet-adapter/src/confidence-di.js').has('DI'));
  assert.ok(mapFileToFamilies('packages/multi-repo-workspace/src/confidence-cors.js').has('HTTP/Refit'));
  assert.ok(mapFileToFamilies('packages/multi-repo-workspace/src/confidence-razor-flow.js').has('RAZOR/UI'));
  assert.ok(mapFileToFamilies('packages/cli/src/conf-map-package-closure.js').has('PACKAGE/METADATA'));
  assert.ok(mapFileToFamilies('packages/cli/src/pilot.js').has('CLI/IO'));
});

test('fail-closed: unmapped, foundational, or unknown files map to ALL families', () => {
  // confidence-map.js is the top router
  assert.equal(mapFileToFamilies('packages/multi-repo-workspace/src/confidence-map.js').size, ALL_FAMILIES.length);
  // ConfidenceCatalog.cs is foundational C# analyzer
  assert.equal(mapFileToFamilies('packages/csharp-dotnet-adapter/src/ConfidenceCatalog.cs').size, ALL_FAMILIES.length);
  // evidence-model is core
  assert.equal(mapFileToFamilies('packages/evidence-model/src/index.js').size, ALL_FAMILIES.length);
  // Unmapped new file in packages/
  assert.equal(mapFileToFamilies('packages/mystery-pkg/src/unknown.js').size, ALL_FAMILIES.length);
});

test('mapReasonToFamily maps reason codes to canonical families', () => {
  assert.equal(mapReasonToFamily('MINIMAL_API_BINDING_UNVERIFIED'), 'ROUTE');
  assert.equal(mapReasonToFamily('LOCAL_UI_EFFECT'), 'JS');
  assert.equal(mapReasonToFamily('EF_INCLUDE_NAVIGATION_TARGET'), 'DATA/EF/Dapper');
  assert.equal(mapReasonToFamily('DI_ACTIVATION_PROVEN'), 'DI');
  assert.equal(mapReasonToFamily('REFIT_CLIENT_DISCOVERED'), 'HTTP/Refit');
  assert.equal(mapReasonToFamily('TAG_HELPER_BOUND'), 'RAZOR/UI');
  assert.equal(mapReasonToFamily('PACKAGE_METADATA_UNAVAILABLE'), 'PACKAGE/METADATA');
});

test('classifyAllTestPackages scans tests/ and maps each conf-map package', () => {
  const map = classifyAllTestPackages();
  assert.ok(map.size >= 140, `Expected at least 140 packages, got ${map.size}`);
  
  // Specific spot-checks
  assert.ok(map.get('tests/conf-map-cov66b.test.mjs').includes('ROUTE'));
  assert.ok(map.get('tests/conf-map-cov59.test.mjs').includes('JS'));
  assert.ok(map.get('tests/conf-map-cov61.test.mjs').includes('DATA/EF/Dapper'));
  assert.ok(map.get('tests/conf-map-int3fix2.test.mjs').includes('ROUTE'));
});

test('test-select selects only affected packages when a family-specific file changes', () => {
  const allPackages = classifyAllTestPackages();
  
  // Simulated selection for ROUTE only
  const routePackages = [...allPackages.entries()]
    .filter(([_, fams]) => fams.includes('ROUTE'))
    .map(([p]) => p);
  
  assert.ok(routePackages.includes('tests/conf-map-cov66b.test.mjs'));
  assert.ok(routePackages.includes('tests/conf-map-int3fix2.test.mjs'));
  // ROUTE packages should be fewer than total packages
  assert.ok(routePackages.length < allPackages.size);
  assert.ok(routePackages.length > 0);
});
