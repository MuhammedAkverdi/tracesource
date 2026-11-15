// R48: versioned, finite missing-metadata effects. This table proves only a
// mutation scope; it never proves that a package service can be activated.
import { boundedFrameworkArguments, frameworkFamilyMatches } from './confidence-di-framework-catalog.js';
import { sourceEfConfiguration } from './confidence-di-source-context.js';
import { posix } from 'node:path';
import { literalApiVersionReaders } from './confidence-api-version-readers.js';

const row = (packages, versions, signature, families, extra = {}) => Object.freeze({
  packages, versions, signature, families: Object.freeze(families), ...extra,
});
export const DI_PACKAGE_RECIPES = Object.freeze({
  version: 'trace-di-package-recipes/2',
  methods: Object.freeze({
    AddAutoMapper: row(/^AutoMapper\.Extensions\.Microsoft\.DependencyInjection$/, /^(?:[89]|1[0-2])\.\d+\.\d+$/, '(Action<IMapperConfigurationExpression>?, params Type[]|Assembly[])', ['AutoMapper.*'], { scanning: true, assembly: 'AutoMapper.Extensions.Microsoft.DependencyInjection' }),
    AddValidatorsFromAssembly: row(/^FluentValidation\.DependencyInjectionExtensions$/, /^1[12]\.\d+\.\d+$/, '(Assembly)', ['FluentValidation.IValidator<>'], { scanning: true, scanBases: ['FluentValidation.AbstractValidator<>'], assembly: 'FluentValidation.DependencyInjectionExtensions' }),
    AddApiVersioning: row(/^Asp\.Versioning\.Mvc$/, /^[6-8]\.\d+\.\d+$/, '(Action<ApiVersioningOptions>?)', ['Asp.Versioning.*'], { assembly: 'Asp.Versioning.Http' }),
    AddRefitClient: row(/^Refit\.HttpClientFactory$/, /^[78]\.\d+\.\d+$/, '<T>()', ['$contract', '$clientHttp'], { assembly: 'Refit.HttpClientFactory' }),
    AddDbContext: row(/^Microsoft\.EntityFrameworkCore(?:\.(?:Relational|Sqlite|SqlServer|InMemory))?$/, /^[6-9]\.\d+\.\d+$/, '<C>(Action<DbContextOptionsBuilder>?)', ['$contract', '$options', '$untypedOptions'], { assembly: 'Microsoft.EntityFrameworkCore' }),
  }),
  builders: Object.freeze({
    AddMvc: row(/^Asp\.Versioning\.Mvc$/, /^[6-8]\.\d+\.\d+$/, 'IApiVersioningBuilder.AddMvc()', ['Asp.Versioning.*'], { assembly: 'Asp.Versioning.Mvc', parents: ['AddApiVersioning'] }),
  }),
  factoryImportNamespaces: Object.freeze(['Asp.Versioning', 'Microsoft.EntityFrameworkCore', 'Microsoft.Data.Sqlite']),
});

// Resolve a finite source project closure. Literal stable versions are ordered
// numerically; floating/ranged/conditional/conflicting metadata stays closed.
export function packageRecipeKnown(catalog, sources, project, file, recipe, details = false) {
  const versions = []; let valid = true, present = false;
  const attrs = text => Object.fromEntries([...text.matchAll(/(\w+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1], m[3]]));
  const visit = (file, context, inherited, seen = new Set()) => {
    const entry = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === project(file));
    if (!entry || seen.has(entry[0]) || seen.size > 64) { valid = false; return; }
    context ||= catalog.semanticProjects?.find(p => p.file === entry[0]);
    if (catalog.semanticProjects && !['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(context?.status)) { valid = false; return; }
    const xml = (context?.evaluatedXml || entry[1]).replace(/<!--[\s\S]*?-->/g, '');
    if (/\bCondition\s*=|<(?:Import|Choose|Reference)\b/.test(xml)) { valid = false; return; }
    const metadata = (a, body, key) => a[key] ?? new RegExp('<' + key + '>\\s*([^<]*)\\s*</' + key + '>').exec(body || '')?.[1];
    const hidden = (a, body) => /(?:^|[;,\s])(?:all|compile)(?:$|[;,\s])/i.test(metadata(a, body, 'PrivateAssets') || '') ||
      /(?:^|[;,\s])(?:all|compile)(?:$|[;,\s])/i.test(metadata(a, body, 'ExcludeAssets') || '');
    for (const m of xml.matchAll(/<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/g)) {
      const a = attrs(m[1]);
      if (!recipe.packages.test(a.Include || '')) continue;
      present = true;
      if (inherited && hidden(a, m[2])) continue;
      const value = metadata(a, m[2], 'Version');
      if (!/^\d+\.\d+\.\d+$/.test(value || '')) valid = false;
      else versions.push(value);
    }
    for (const m of xml.matchAll(/<ProjectReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ProjectReference>)/g)) {
      const a = attrs(m[1]);
      if (hidden(a, m[2]) || metadata(a, m[2], 'ReferenceOutputAssembly') === 'false') continue;
      if (!a.Include || /\$|\*|;/.test(a.Include)) { valid = false; continue; }
      const path = posix.normalize(posix.join(posix.dirname(entry[0]), a.Include.replaceAll('\\', '/')));
      visit(path, context?.projectReferences?.find(p => p.file === path), true, new Set([...seen, entry[0]]));
    }
  };
  visit(file, null, false);
  versions.sort((a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  const known = valid && versions.length > 0 && recipe.versions.test(versions.at(-1));
  return details ? { known, present, version: versions.at(-1) || null } : known;
}

export function packageRecipeEffects(recipe, contract, types) {
  const exact = { $contract: contract, $options: `Microsoft.EntityFrameworkCore.DbContextOptions<${contract}>`,
    $untypedOptions: 'Microsoft.EntityFrameworkCore.DbContextOptions' };
  // A named Refit HttpClient belongs to T's client recipe, never to every
  // independently registered HttpClient. Its duplicate guard is clientContracts.
  const exactFamilies = recipe.families.filter(f => Object.hasOwn(exact, f)).map(f => exact[f]);
  const families = recipe.families.filter(f => !f.startsWith('$'));
  if (recipe.scanning) {
    const scanFamilies = [...families, ...(recipe.scanBases || [])];
    let advanced = true;
    while (advanced) {
      advanced = false;
      for (const type of types) if (!scanFamilies.includes(type.qualifiedName) && type.bases?.some(b => scanFamilies.some(f => frameworkFamilyMatches(b, f)))) {
        scanFamilies.push(type.qualifiedName); exactFamilies.push(type.qualifiedName); advanced = true;
      }
    }
  }
  return { families, exactFamilies };
}

export function boundedPackageArguments(name, generic, parameters, types, receiver, constants) {
  const type = '(?:global::)?[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*';
  const typeName = new RegExp('^' + type + '$');
  const marker = new RegExp('^typeof\\((' + type + ')\\)(?:\\.Assembly)?$');
  const knownMarker = p => {
    const m = marker.exec(p);
    return !!m && (m[1] === 'Program' || types.filter(t => [t.name, t.qualifiedName].includes(m[1].replace(/^global::/, ''))).length === 1);
  };
  if (name === 'AddRefitClient') return generic.length === 1 && typeName.test(generic[0]) && !parameters.length;
  if (name === 'AddMvc') return !generic.length && !parameters.length;
  if (name === 'AddDbContext') return generic.length === 1 && typeName.test(generic[0]) &&
    (parameters.length === 0 || parameters.length === 1 && (/^\w+=>\{\}$/.test(parameters[0]) || !!sourceEfConfiguration(parameters[0], receiver) || boundedResolvedEfOptions(parameters[0], types)));
  if (name === 'AddAutoMapper') {
    if (generic.length) return false;
    const markers = /^\w+=>\{\}$/.test(parameters[0] || '') ? parameters.slice(1) : parameters;
    return markers.length > 0 && markers.every(knownMarker);
  }
  if (name === 'AddValidatorsFromAssembly') return !generic.length && parameters.length === 1 &&
    parameters[0].endsWith('.Assembly') && knownMarker(parameters[0]);
  if (name === 'AddApiVersioning') {
    if (generic.length || parameters.length > 1) return false;
    if (!parameters.length || /^\w+=>\{\}$/.test(parameters[0])) return true;
    // Only the official value/reader constructors and finite Combine are executable.
    // Other constructors/getters, collection captures and calls stay opaque.
    const queryReaders = parameters.some(p => /QueryStringApiVersionReader|ApiVersionReader\.Combine/.test(p));
    if (types.some(t => ['ApiVersion', 'UrlSegmentApiVersionReader'].includes(t.name) || queryReaders &&
      (['ApiVersionReader', 'QueryStringApiVersionReader'].includes(t.name) || t.methods?.some(m => /^new(?:QueryStringApiVersionReader|UrlSegmentApiVersionReader)$/.test(m.name))))) return false;
    const normalized = parameters.map(p => p.replace(/new(?:(?:global::)?Asp\.Versioning\.)?ApiVersion\(\d+,\d+\)/g, 'true')
      .replace(/\.ApiVersionReader=([^;}]+)/g, (assignment, expression) => literalApiVersionReaders(expression, 0, true) !== null ? '.ApiVersionReader=true' : assignment));
    if (normalized.some(p => /new|\bservices\b|\.Services\b/.test(p))) return false;
    const callback = /^(\w+)=>(?:\{(.*);\}|(.*))$/.exec(normalized[0]);
    if (!callback || !(callback[2] ?? callback[3]).split(';').every(s => {
      const assignment = new RegExp('^' + callback[1] + '\\.\\w+=(.*)$').exec(s);
      return assignment && /^(?:true|false|null|-?\d+(?:\.\d+)?|"(?:\\.|[^"\\])*"|[A-Za-z_]\w*)$/.test(assignment[1]);
    })) return false;
    return boundedFrameworkArguments(name, generic, normalized, types, constants);
  }
  return false;
}

function boundedResolvedEfOptions(parameter, types) {
  const callback = /^\(([A-Za-z_]\w*),([A-Za-z_]\w*)\)=>(.*)$/.exec(parameter);
  if (!callback || callback[1] === callback[2] || types.some(t => t.methods?.some(m => ['GetRequiredService', 'AddInterceptors'].includes(m.name)))) return false;
  const [, services, options, body] = callback;
  const type = '(?:global::)?[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*';
  const resolve = services + '\\.GetRequiredService<' + type + '>\\(\\)';
  const expression = body.replace(/^\{(.*);\}$/, '$1');
  return new RegExp('^' + options + '\\.UseSqlite\\(' + resolve + '\\)(?:\\.AddInterceptors\\(' + resolve + '(?:,' + resolve + ')*\\))?$').test(expression);
}
