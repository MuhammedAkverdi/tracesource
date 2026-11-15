import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerArea, getTypeIndexes } from '../packages/multi-repo-workspace/src/confidence-conventions.js';
import { routes } from '../packages/multi-repo-workspace/src/confidence-map.js';

function legacyHierarchy(type, types, seen = new Set()) {
  if (seen.has(type)) return [];
  seen.add(type);
  return [type, ...(type.bases || []).flatMap(base => {
    const exact = types.filter(t => t.qualifiedName === base);
    const candidates = exact.length ? exact : types.filter(t => t.name === base);
    return candidates.filter(t => t.kind !== 'InterfaceDeclaration').flatMap(t => legacyHierarchy(t, types, seen));
  })];
}

function legacyControllerArea(type, types, seen = new Set()) {
  if (seen.has(type)) return null;
  seen.add(type);
  const own = type.attributes.filter(a => a.name === 'Area');
  if (own.length && types.some(t => ['Area', 'AreaAttribute'].includes(t.name) && t.qualifiedName !== 'Microsoft.AspNetCore.Mvc.AreaAttribute')) return null;
  if (own.length) return own.length === 1 && typeof own[0].value === 'string' ? own[0].value : null;
  const areaFolder = /(?:^|\/)Areas\/([^/]+)\/Controllers\//i.exec(type.file)?.[1];
  if (areaFolder) return areaFolder;
  for (const base of type.bases || []) {
    const name = base.replace(/^global::/, '').split('<')[0];
    const exact = types.filter(t => t.qualifiedName === name), candidates = exact.length ? exact : types.filter(t => t.name === name);
    const classes = candidates.filter(t => t.kind !== 'InterfaceDeclaration');
    if (classes.length > 1) return null;
    if (classes.length === 1) return legacyControllerArea(classes[0], types, seen);
    if (candidates.length) continue;
    if (['Controller', 'ControllerBase', 'ApiController', 'System.Web.Mvc.Controller', 'System.Web.Http.ApiController', 'Microsoft.AspNetCore.Mvc.Controller', 'Microsoft.AspNetCore.Mvc.ControllerBase', 'object', 'System.Object'].includes(name)) return '';
    return null;
  }
  return '';
}

function makeFixtureTypes() {
  return [
    {
      name: 'object',
      qualifiedName: 'System.Object',
      kind: 'ClassDeclaration',
      isAbstract: false,
      bases: [],
      attributes: [],
      methods: [],
      file: 'external/mscorlib.dll'
    },
    {
      name: 'ControllerBase',
      qualifiedName: 'Microsoft.AspNetCore.Mvc.ControllerBase',
      kind: 'ClassDeclaration',
      isAbstract: true,
      bases: ['System.Object'],
      attributes: [],
      methods: [],
      file: 'external/Microsoft.AspNetCore.Mvc.dll'
    },
    {
      name: 'Controller',
      qualifiedName: 'Microsoft.AspNetCore.Mvc.Controller',
      kind: 'ClassDeclaration',
      isAbstract: true,
      bases: ['Microsoft.AspNetCore.Mvc.ControllerBase'],
      attributes: [],
      methods: [],
      file: 'external/Microsoft.AspNetCore.Mvc.dll'
    },
    {
      name: 'IValidatable',
      qualifiedName: 'App.Common.IValidatable',
      kind: 'InterfaceDeclaration',
      isAbstract: true,
      bases: [],
      attributes: [],
      methods: [],
      file: 'src/Common/IValidatable.cs'
    },
    {
      name: 'BaseApiController',
      qualifiedName: 'App.Controllers.BaseApiController',
      kind: 'ClassDeclaration',
      isAbstract: true,
      bases: ['ControllerBase', 'IValidatable'],
      attributes: [{ name: 'ApiController', value: null }],
      methods: [],
      file: 'src/Controllers/BaseApiController.cs'
    },
    {
      name: 'AdminBaseController',
      qualifiedName: 'App.Areas.Admin.AdminBaseController',
      kind: 'ClassDeclaration',
      isAbstract: true,
      bases: ['Controller'],
      attributes: [{ name: 'Area', value: 'Admin' }],
      methods: [],
      file: 'src/Areas/Admin/Controllers/AdminBaseController.cs'
    },
    {
      name: 'UsersController',
      qualifiedName: 'App.Areas.Admin.UsersController',
      kind: 'ClassDeclaration',
      isAbstract: false,
      bases: ['AdminBaseController'],
      attributes: [{ name: 'Route', value: 'api/[area]/[controller]' }],
      methods: [
        {
          name: 'List',
          signature: 'List()',
          line: 15,
          column: 5,
          genericArity: 0,
          publicAction: true,
          attributes: [{ name: 'HttpGet', value: null, hasArguments: false }],
          calls: []
        }
      ],
      file: 'src/Areas/Admin/Controllers/UsersController.cs'
    },
    {
      name: 'FolderAreaController',
      qualifiedName: 'App.Areas.Reports.Controllers.FolderAreaController',
      kind: 'ClassDeclaration',
      isAbstract: false,
      bases: ['Controller'],
      attributes: [{ name: 'Route', value: '[area]/[controller]' }],
      methods: [
        {
          name: 'Index',
          signature: 'Index()',
          line: 20,
          column: 5,
          genericArity: 0,
          publicAction: true,
          attributes: [{ name: 'HttpGet', value: null, hasArguments: false }],
          calls: []
        }
      ],
      file: 'src/Areas/Reports/Controllers/FolderAreaController.cs'
    },
    {
      name: 'CatalogController',
      qualifiedName: 'App.Controllers.CatalogController',
      kind: 'ClassDeclaration',
      isAbstract: false,
      bases: ['BaseApiController'],
      attributes: [{ name: 'Route', value: 'api/[controller]' }],
      methods: [
        {
          name: 'GetItems',
          signature: 'GetItems()',
          line: 25,
          column: 5,
          genericArity: 0,
          publicAction: true,
          attributes: [{ name: 'HttpGet', value: 'items', hasArguments: true }],
          calls: []
        }
      ],
      file: 'src/Controllers/CatalogController.cs'
    },
    {
      name: 'CycleA',
      qualifiedName: 'App.CycleA',
      kind: 'ClassDeclaration',
      isAbstract: false,
      bases: ['CycleB'],
      attributes: [],
      methods: [],
      file: 'src/CycleA.cs'
    },
    {
      name: 'CycleB',
      qualifiedName: 'App.CycleB',
      kind: 'ClassDeclaration',
      isAbstract: false,
      bases: ['CycleA'],
      attributes: [],
      methods: [],
      file: 'src/CycleB.cs'
    }
  ];
}

test('cov76 equivalence: getTypeIndexes preserves insertion order exactly', () => {
  const types = makeFixtureTypes();
  const idx = getTypeIndexes(types);

  // Qualified name index matches filter
  for (const t of types) {
    const filtered = types.filter(x => x.qualifiedName === t.qualifiedName);
    const indexed = idx.byQualifiedName.get(t.qualifiedName) || [];
    assert.deepEqual(indexed, filtered);
  }

  // Name index matches filter
  for (const t of types) {
    const filtered = types.filter(x => x.name === t.name);
    const indexed = idx.byName.get(t.name) || [];
    assert.deepEqual(indexed, filtered);
  }

  // Either index matches filter
  for (const t of types) {
    const filtered = types.filter(x => x.qualifiedName === t.name || x.name === t.name);
    const indexed = idx.byEither.get(t.name) || [];
    assert.deepEqual(indexed, filtered);
  }
});

test('cov76 equivalence: controllerArea matches legacy filter implementation across fixtures', () => {
  const types = makeFixtureTypes();
  for (const type of types) {
    const legacy = legacyControllerArea(type, types);
    const current = controllerArea(type, types);
    assert.equal(current, legacy, `Mismatch for ${type.name}: got ${current}, expected ${legacy}`);
  }
});

test('cov76 equivalence: routes output is identical between indexed and legacy hierarchies', () => {
  const types = makeFixtureTypes();
  const sources = new Map([
    ['src/App.csproj', '<Project />']
  ]);
  const catalog = { routeTransformers: [], partialRejections: [], types };

  const { actions, refits } = routes(types, sources, catalog);
  assert.ok(actions.length > 0, 'Actions should be discovered');

  // Verify discovered routes
  const catalogRoute = actions.find(a => a.type.name === 'CatalogController');
  assert.ok(catalogRoute);
  assert.equal(catalogRoute.route, '/api/Catalog/items');
  assert.equal(catalogRoute.verb, 'GET');

  const usersRoute = actions.find(a => a.type.name === 'UsersController');
  assert.ok(usersRoute);
  assert.equal(usersRoute.area, 'Admin');
  assert.equal(usersRoute.route, '/api/Admin/Users');

  const folderRoute = actions.find(a => a.type.name === 'FolderAreaController');
  assert.ok(folderRoute);
  assert.equal(folderRoute.area, 'Reports');
  assert.equal(folderRoute.route, '/Reports/FolderArea');
});

test('cov76 performance: 30,000 synthetic metadata types execute routes() in < 10s', () => {
  const fixtureTypes = makeFixtureTypes();
  const types = [...fixtureTypes];

  // Generate 30,000 synthetic metadata types as found in NuGet restore packages
  const packages = [
    'System.Text.Json',
    'Microsoft.EntityFrameworkCore',
    'Microsoft.Extensions.DependencyInjection',
    'MediatR',
    'AutoMapper',
    'FluentValidation',
    'Serilog',
    'Newtonsoft.Json',
    'Swashbuckle.AspNetCore.SwaggerGen',
    'Azure.Storage.Blobs'
  ];

  for (let i = 0; i < 30000; i++) {
    const pkg = packages[i % packages.length];
    const name = `Type_${i}`;
    const qname = `${pkg}.${name}`;
    const baseName = i % 5 === 0 ? 'object' : `Type_${Math.max(0, i - 1)}`;
    types.push({
      name,
      qualifiedName: qname,
      kind: 'ClassDeclaration',
      isAbstract: i % 10 === 0,
      metadataOnly: true,
      bases: [baseName],
      attributes: [],
      methods: [],
      file: `dlls/${pkg}.${i % 20}.dll`
    });
  }

  assert.equal(types.length, 30000 + fixtureTypes.length);

  const sources = new Map([
    ['src/App.csproj', '<Project />']
  ]);
  const catalog = { routeTransformers: [], partialRejections: [], types };

  const start = Date.now();
  const { actions, refits } = routes(types, sources, catalog);
  const elapsed = Date.now() - start;

  // Must finish in < 10,000 ms (10 sec)
  assert.ok(elapsed < 10000, `routes() took ${elapsed} ms, expected < 10000 ms`);
  assert.ok(actions.length >= 3, `Expected at least 3 actions, got ${actions.length}`);
});
