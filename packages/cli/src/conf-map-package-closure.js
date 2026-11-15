// R49k: a closed, versioned compile-dependency inventory, never namespace-based
// package discovery. A recipe does not supply the missing parent's assembly,
// API, provider, activation, or runtime assets. Local nuspecs remain primary.
const same = (id, via) => Object.freeze({id, ...(via ? {via} : {})});
const ef = /^[6-9]\.0\.\d+$/;
const row = (versions, dependencies) => Object.freeze({versions, dependencies:Object.freeze(dependencies)});
export const PACKAGE_CLOSURE_RECIPES = Object.freeze({
  version:'trace-package-closure/1',
  packages:Object.freeze({
    // Microsoft.EntityFrameworkCore.Sqlite's nuspec names Sqlite.Core. Its
    // compile closure names Relational and Microsoft.Data.Sqlite.Core. Record
    // that intermediate explicitly; do not invent a Sqlite provider assembly.
    'microsoft.entityframeworkcore.sqlite':row(ef,[same('Microsoft.EntityFrameworkCore.Relational','Microsoft.EntityFrameworkCore.Sqlite.Core'),same('Microsoft.Data.Sqlite.Core','Microsoft.EntityFrameworkCore.Sqlite.Core')]),
    'microsoft.entityframeworkcore.sqlserver':row(ef,[same('Microsoft.EntityFrameworkCore.Relational')]),
    'microsoft.entityframeworkcore.inmemory':row(ef,[same('Microsoft.EntityFrameworkCore')]),
    'microsoft.entityframeworkcore.relational':row(ef,[same('Microsoft.EntityFrameworkCore')]),
    'microsoft.entityframeworkcore':row(ef,[same('Microsoft.EntityFrameworkCore.Abstractions')]),
    'microsoft.data.sqlite':row(ef,[same('Microsoft.Data.Sqlite.Core')]),
    'fluentvalidation.dependencyinjectionextensions':row(/^11\.\d+\.\d+$/,[same('FluentValidation')]),
    'automapper.extensions.microsoft.dependencyinjection':row(/^12\.0\.[01]$/,[same('AutoMapper')]),
    'refit.httpclientfactory':row(/^[78]\.\d+\.\d+$/,[same('Refit')]),
    'asp.versioning.mvc':row(/^[6-8]\.\d+\.\d+$/,[same('Asp.Versioning.Http')]),
    'asp.versioning.http':row(/^[6-8]\.\d+\.\d+$/,[same('Asp.Versioning.Abstractions')]),
  }),
});
export function knownPackageClosure(id, version) {
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version || '')) return null;
  const recipe=PACKAGE_CLOSURE_RECIPES.packages[id.toLowerCase()];
  if (!recipe || !recipe.versions.test(version)) return null;
  const source=p=>`https://api.nuget.org/v3-flatcontainer/${p.toLowerCase()}/${version}/${p.toLowerCase()}.nuspec`;
  return {version:PACKAGE_CLOSURE_RECIPES.version,source:source(id),dependencies:recipe.dependencies.map(d=>({id:d.id,version,...(d.via?{via:d.via,source:source(d.via)}:{})}))};
}
