import { posix } from 'node:path';
import { supplementReceiverFlow } from './confidence-receiver-flow.js';
import { scopedUsings } from './confidence-declaration-facts.js';
import { verifyDiActivation, orderedServiceDescriptors, normalizeServiceKey, isLiteralServiceKey } from './confidence-di-activation.js';
import { sourceContextRecipes, sourceRepositoryConstructions, sourceHostProjects, sourceRefitClientContracts, hasOnlyKnownPackages, hasLiteralDiPackage, sourcePackageKnown, sourceEfConfiguration, SOURCE_EF_DI_VERSIONS } from './confidence-di-source-context.js';
import { KNOWN_DI_INFRASTRUCTURE_EXTENSIONS, KNOWN_DI_CLIENT_EXTENSIONS, KNOWN_DI_HTTP_BUILDER_EXTENSIONS, isKnownDiInfrastructureExtension, isKnownDiHttpBuilderExtension } from '../../multi-repo-workspace/src/known-api-model.js';
import { DI_FRAMEWORK_CATALOG, boundedFrameworkArguments, frameworkFamilyMatches } from './confidence-di-framework-catalog.js';
import { DI_PACKAGE_RECIPES, boundedPackageArguments, packageRecipeEffects, packageRecipeKnown } from './confidence-di-package-recipes.js';
import { applySourceMapperRecipes } from './confidence-mapper-recipe.js';
import { createDiCallLookup } from './confidence-di-call-index.js';

// A bounded lexical supplement to the Roslyn catalog. New positive bindings
// additionally require Roslyn's exact framework invocation identity. Anything
// outside the supported grammar invalidates the preceding registration.
export function diTokens(text) {
  const tokens = [];
  const pattern = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|(?:\$*@?|@\$?)"(?:""|\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|@?[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Nd}\p{Pc}\p{Mn}\p{Mc}\p{Cf}]*|=>|::|[^\s]/guy;
  let offset = 0;
  while (offset < text.length) {
    if (/\s/.test(text[offset])) { offset++; continue; }
    pattern.lastIndex = offset;
    const match = pattern.exec(text);
    if (!match) { offset++; continue; }
    if (!match[0].startsWith('//') && !match[0].startsWith('/*')) tokens.push({ value: match[0], start: offset, end: pattern.lastIndex });
    offset = pattern.lastIndex;
  }
  return tokens;
}

function close(tokens, from, left = tokens[from]?.value, right = ({ '(': ')', '<': '>', '[': ']', '{': '}' })[left]) {
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    if (tokens[i].value === left) depth++;
    if (tokens[i].value === right && --depth === 0) return i;
  }
  return -1;
}

function parts(tokens) {
  const result = []; let from = 0, depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (['(', '<', '[', '{'].includes(tokens[i].value)) depth++;
    if ([')', '>', ']', '}'].includes(tokens[i].value)) depth--;
    if (tokens[i].value === ',' && depth === 0) { result.push(tokens.slice(from, i)); from = i + 1; }
  }
  if (from < tokens.length) result.push(tokens.slice(from));
  return result;
}
const identifier = value => typeof value === 'string' && /^@?[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Nd}\p{Pc}\p{Mn}\p{Mc}\p{Cf}]*$/u.test(value)
  ? value.replace(/^@/, '').replace(/\p{Cf}/gu, '') : value;
const spelling = tokens => tokens.map(t => identifier(t.value)).join('');
const instanceExpression = tokens => {
  if (tokens[0]?.value === 'new') return true;
  const from = tokens[0]?.value === 'async' ? 1 : 0;
  if (tokens[from]?.value === 'delegate') return false;
  const arrow = tokens[from]?.value === '(' ? close(tokens, from) + 1 : from + 1;
  return tokens[arrow]?.value !== '=>';
};
// Only a preceding scalar const in the call's exact lexical scope is eligible.
// Do not borrow constants from sibling scopes or infer captured variable values.
function optionConstants(tokens, at) {
  const scope = [], declarations = [];
  for (let i = 0; i < at; i++) {
    if (tokens[i].value === '{') scope.push(i);
    if (tokens[i].value === '}') scope.pop();
    if (tokens[i].value !== 'const' || !/^(?:bool|byte|sbyte|short|ushort|int|uint|long|ulong|float|double|decimal|char|string)$/.test(tokens[i + 1]?.value || '') ||
        !/^[A-Za-z_]\w*$/.test(tokens[i + 2]?.value || '') || tokens[i + 3]?.value !== '=') continue;
    const end = tokens.findIndex((t, k) => k > i + 3 && t.value === ';');
    if (end < 0 || end >= at) continue;
    declarations.push({ name: tokens[i + 2].value, value: spelling(tokens.slice(i + 4, end)), scope: scope.join(':') });
  }
  const visible = declarations.filter(d => d.scope === scope.join(':'));
  return new Map(visible.filter(d => visible.filter(x => x.name === d.name).length === 1).map(d => [d.name, d.value]));
}
const short = name => (name || '').replace(/^global::/, '').split('.').at(-1);
const methods = /^(?:(?:Try)?Add(?:Keyed)?(?:Scoped|Singleton|Transient)|TryAdd\w*|AddHttpClient|AddRefitClient|ConfigureHttpClient|ConfigurePrimaryHttpMessageHandler|AddHttpMessageHandler|SetHandlerLifetime|AddPolicyHandler|Replace|RemoveAll\w*|Decorate|TryDecorate|Add|Insert|Clear|Remove|RemoveAt)$/;
const collectionMutation = /^(?:Add|Insert|Clear|Remove|RemoveAt)$/;

function sourceServiceReceiver(catalog, tokens, file, receiver, at) {
  if (catalog.types.some(t => ['IServiceCollection', 'WebApplication', 'WebApplicationBuilder'].includes(t.name) || t.methods?.some(m => m.name === 'CreateBuilder'))) return false;
  const builder = /^([A-Za-z_]\w*)\.Services$/.exec(receiver)?.[1];
  if (builder) {
    const declarations = tokens.filter((t, i) => t.value === builder && tokens[i + 1]?.value === '=');
    return declarations.length === 1 && new RegExp('(?:^|[;{}])var' + builder + '=WebApplication\\.CreateBuilder\\((?:args)?\\);').test(spelling(tokens.slice(0, at)));
  }
  if (!/^[A-Za-z_]\w*$/.test(receiver)) return false;
  return catalog.types.some(t => t.file === file && t.methods?.some(m => {
    const from = tokens.findIndex(t => t.start === m.column);
    const opening = tokens.findIndex((t, i) => i >= from && ['{', '=>', ';'].includes(t.value));
    if (from < 0 || tokens[opening]?.value !== '{' || !(opening < at && at < close(tokens, opening))) return false;
    return new RegExp('(?:^|[,(])(?:this)?(?:Microsoft\\.Extensions\\.DependencyInjection\\.)?IServiceCollection' + receiver + '(?=[,)])').test(spelling(tokens.slice(from, opening))) &&
      !tokens.slice(opening, at).some((t, i, a) => t.value === receiver && a[i + 1]?.value === '=');
  }));
}

// Identity only, under an explicit source project graph and DI package family.
// The entire body must still pass orderedEnumerableHistories before its
// descriptors or framework scans can reach the calling composition root.
export function bindSourceDiSetups(catalog, sources, semantics) {
  const serviceType = 'Microsoft.Extensions.DependencyInjection.IServiceCollection';
  const projects = [...sources].filter(([f]) => f.endsWith('.csproj'));
  const owner = file => projects.filter(([p]) => file.startsWith(posix.dirname(p) + '/')).sort((a, b) => b[0].length - a[0].length)[0];
  const tokensByFile = new Map([...sources].filter(([f]) => f.endsWith('.cs')).map(([f, s]) => [f, diTokens(s)]));
  if ([...tokensByFile.values()].some(ts => ts.some((t, i) => t.value === 'using' && ts[i + 2]?.value === '='))) return;
  const available = file => {
    const p = owner(file);
    const xml = (p?.[1] || '').replace(/<!--[\s\S]*?-->/g, '');
    const packageNames = [...xml.matchAll(/<PackageReference\b[^>]*>/g)].map(m => /\bInclude\s*=\s*(["'])(.*?)\1/.exec(m[0])?.[2]);
    return p && ['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(semantics.projects.find(x => x.file === p[0])?.status) &&
      !/<Reference\b/.test(xml) && packageNames.every(n => /^[\w.-]+$/.test(n || '')) &&
      hasOnlyKnownPackages(packageNames.map(n => '<PackageReference Include="' + n + '"/>').join('')) &&
      !sources.get(file).includes('#') && !catalog.preprocessorUncertainFiles?.includes(file);
  };
  const reachable = (from, to, seen = new Set()) => {
    if (!from || !to || seen.has(from[0])) return false;
    if (from[0] === to[0]) return true;
    seen.add(from[0]);
    return [...from[1].matchAll(/<ProjectReference\s+[^>]*Include="([^"]+)"/g)].some(m => {
      const path = posix.normalize(posix.join(posix.dirname(from[0]), m[1].replaceAll('\\', '/')));
      return reachable(projects.find(([f]) => f === path), to, seen);
    });
  };
  const methods = catalog.types.flatMap(type => (type.methods || []).map(method => ({ type, method })));
  for (const call of semantics.calls) {
    if (call.status === 'RESOLVED' || call.sourceServiceSetupBound || call.target || call.observedTarget || call.candidateCount || call.activationUncertain || !available(call.file)) continue;
    const text = sources.get(call.file), tokens = tokensByFile.get(call.file);
    const offset = text.split('\n').slice(0, call.line - 1).reduce((n, s) => n + s.length + 1, 0) + call.column;
    const start = tokens.findIndex(t => t.start === offset), end = tokens.findIndex(t => t.end === offset + call.spanLength);
    if (start < 0 || end < 0 || tokens[end - 1]?.value !== '(' || tokens[end]?.value !== ')') continue;
    const nameAt = end - 2;
    if (tokens[nameAt - 1]?.value !== '.' || !sourceServiceReceiver(catalog, tokens, call.file, spelling(tokens.slice(start, nameAt - 1)), nameAt)) continue;
    const name = identifier(tokens[nameAt].value);
    const candidates = methods.filter(({ type, method }) => method.name === name && reachable(owner(call.file), owner(type.file)));
    if (candidates.length !== 1) continue;
    const { type, method } = candidates[0], csproj = owner(type.file)?.[1] || '';
    const declarationTokens = tokensByFile.get(type.file), declarationAt = declarationTokens.findIndex(t => t.start === method.column);
    const headerEnd = declarationTokens.findIndex((t, i) => i >= declarationAt && t.value === '(');
    const typeStart = declarationTokens.findIndex(t => t.start === type.column);
    const typeEnd = declarationTokens.findIndex((t, i) => i >= typeStart && t.value === '{');
    const typeHeader = declarationTokens.slice(typeStart, typeEnd).map(t => t.value);
    const parametersEnd = close(declarationTokens, headerEnd);
    const bodyStart = parametersEnd + 1, bodyEnd = close(declarationTokens, bodyStart);
    const diType = '(?:Microsoft\\.Extensions\\.DependencyInjection\\.)?IServiceCollection';
    const memberRanges = type.methods.map(m => {
      const from = declarationTokens.findIndex(t => t.start === m.column);
      const args = declarationTokens.findIndex((t, i) => i >= from && t.value === '(');
      const body = close(declarationTokens, args) + 1;
      return from >= 0 && declarationTokens[body]?.value === '{' ? [from, close(declarationTokens, body)] : null;
    });
    const classEnd = close(declarationTokens, typeEnd);
    // A lexical fallback admits an exact ordinary extension signature, never
    // ref/async/extern declarations or a wrapper with static initialization.
    if (!new RegExp('^publicstatic' + diType + name + '$').test(spelling(declarationTokens.slice(declarationAt, headerEnd))) ||
        !new RegExp('^this' + diType + method.parameterNames[0] + '$').test(spelling(declarationTokens.slice(headerEnd + 1, parametersEnd))) ||
        !new RegExp('^(?:public|internal)?staticclass' + type.name + '$').test(typeHeader.join('')) ||
        declarationTokens[bodyStart]?.value !== '{' || bodyEnd < 0 || classEnd < 0 ||
        declarationTokens.slice(typeEnd + 1, classEnd).some((_, i) => !memberRanges.some(r => r && r[0] <= typeEnd + 1 + i && typeEnd + 1 + i <= r[1]))) continue;
    const callerScope = scopedUsings(text, offset), namespace = type.namespace || '';
    if (namespace && namespace !== callerScope.namespace && !callerScope.directives.some(d => d.name === namespace && !d.static) ||
        type.kind !== 'ClassDeclaration' || type.typeParameters?.length || !typeHeader.includes('static') ||
        type.qualifiedName !== (namespace ? namespace + '.' : '') + type.name ||
        owner(call.file)[0] !== owner(type.file)[0] && (!declarationTokens.slice(declarationAt, headerEnd).some(t => t.value === 'public') ||
          !typeHeader.includes('public'))) continue;
    if (!method.isStatic || !method.isExtension || method.genericArity || method.parameterCount !== 1 || type.syntaxErrors || type.preprocessorUncertain || !available(type.file) ||
        ![serviceType, 'IServiceCollection'].includes(method.returnType) || ![serviceType, 'IServiceCollection'].includes(method.parameterTypes[0]) ||
        !/\busing\s+Microsoft\.Extensions\.DependencyInjection\s*;/.test(sources.get(type.file)) && method.parameterTypes[0] !== serviceType ||
        !hasLiteralDiPackage(csproj, /^(?:Microsoft\.EntityFrameworkCore|Microsoft\.Extensions\.DependencyInjection|MediatR|AutoMapper|FluentValidation)(?:\.[\w.]+)?$/, /^(?:[6-9]|1[0-5])\.\d+\.\d+$/)) continue;
    call.sourceServiceSetupBound = true;
    call.sourcePackageSetupBound = true;
    call.receiverType = serviceType;
    call.target = { name, file: type.file, column: method.column, extension: true, parameterTypes: [serviceType] };
  }
}
const KNOWN_FACTORY_BCL_TYPES = new Map([
  ['IDbConnection', 'System.Data.IDbConnection'],
  ['System.Data.IDbConnection', 'System.Data.IDbConnection'],
  ['DbConnection', 'System.Data.Common.DbConnection'],
  ['System.Data.Common.DbConnection', 'System.Data.Common.DbConnection'],
  ['SqlConnection', 'Microsoft.Data.SqlClient.SqlConnection'],
  ['Microsoft.Data.SqlClient.SqlConnection', 'Microsoft.Data.SqlClient.SqlConnection'],
  ['System.Data.SqlClient.SqlConnection', 'System.Data.SqlClient.SqlConnection'],
  ['NpgsqlConnection', 'Npgsql.NpgsqlConnection'],
  ['Npgsql.NpgsqlConnection', 'Npgsql.NpgsqlConnection'],
  ['SqliteConnection', 'Microsoft.Data.Sqlite.SqliteConnection'],
  ['Microsoft.Data.Sqlite.SqliteConnection', 'Microsoft.Data.Sqlite.SqliteConnection'],
  ['OdbcConnection', 'System.Data.Odbc.OdbcConnection'],
  ['System.Data.Odbc.OdbcConnection', 'System.Data.Odbc.OdbcConnection'],
  ['OleDbConnection', 'System.Data.OleDb.OleDbConnection'],
  ['System.Data.OleDb.OleDbConnection', 'System.Data.OleDb.OleDbConnection'],
  ['HttpClient', 'System.Net.Http.HttpClient'],
  ['System.Net.Http.HttpClient', 'System.Net.Http.HttpClient'],
  ['HttpClientHandler', 'System.Net.Http.HttpClientHandler'],
  ['System.Net.Http.HttpClientHandler', 'System.Net.Http.HttpClientHandler'],
  ['SocketsHttpHandler', 'System.Net.Http.SocketsHttpHandler'],
  ['System.Net.Http.SocketsHttpHandler', 'System.Net.Http.SocketsHttpHandler'],
  ['HttpMessageHandler', 'System.Net.Http.HttpMessageHandler'],
  ['System.Net.Http.HttpMessageHandler', 'System.Net.Http.HttpMessageHandler'],
  ['IMemoryCache', 'Microsoft.Extensions.Caching.Memory.IMemoryCache'],
  ['Microsoft.Extensions.Caching.Memory.IMemoryCache', 'Microsoft.Extensions.Caching.Memory.IMemoryCache'],
  ['MemoryCache', 'Microsoft.Extensions.Caching.Memory.MemoryCache'],
  ['Microsoft.Extensions.Caching.Memory.MemoryCache', 'Microsoft.Extensions.Caching.Memory.MemoryCache'],
]);
const KNOWN_FACTORY_CONNECTIONS = new Set([
  'Microsoft.Data.SqlClient.SqlConnection', 'System.Data.SqlClient.SqlConnection',
  'Npgsql.NpgsqlConnection', 'Microsoft.Data.Sqlite.SqliteConnection',
  'System.Data.Odbc.OdbcConnection', 'System.Data.OleDb.OleDbConnection'
]);
function isKnownBclFactoryPair(contract, implementation, catalog) {
  if (!contract || !implementation) return false;
  if (catalog.types.some(t => [short(contract), short(implementation)].includes(t.name))) return false;
  if (KNOWN_FACTORY_CONNECTIONS.has(implementation)) {
    return ['System.Data.IDbConnection', 'System.Data.Common.DbConnection', implementation].includes(contract);
  }
  if (implementation === 'System.Net.Http.HttpClient') return contract === 'System.Net.Http.HttpClient';
  if (['System.Net.Http.HttpClientHandler', 'System.Net.Http.SocketsHttpHandler'].includes(implementation)) {
    return ['System.Net.Http.HttpMessageHandler', implementation].includes(contract);
  }
  if (implementation === 'Microsoft.Extensions.Caching.Memory.MemoryCache') {
    return ['Microsoft.Extensions.Caching.Memory.IMemoryCache', implementation].includes(contract);
  }
  return false;
}
function parseFactoryNewArg(rawArg, { providerParam, keyParam, receiverText, file, column, catalog, canonical }) {
  if (!rawArg.length) return { ok: false };
  if (keyParam && keyParam !== '_' && rawArg.some(t => identifier(t.value) === keyParam)) return { ok: false };
  let arg = rawArg;
  if (arg.length > 2 && /^[A-Za-z_]\w*$/.test(identifier(arg[0].value)) && arg[1].value === ':') arg = arg.slice(2);
  if (arg.at(-1)?.value === '!') arg = arg.slice(0, -1);
  let coalesceIdx = -1, depth = 0;
  for (let k = 0; k < arg.length - 1; k++) {
    if (['(', '<', '[', '{'].includes(arg[k].value)) depth++;
    if ([')', '>', ']', '}'].includes(arg[k].value)) depth--;
    if (depth === 0 && arg[k].value === '?' && arg[k + 1]?.value === '?') { coalesceIdx = k; break; }
  }
  if (coalesceIdx >= 0) {
    const right = arg.slice(coalesceIdx + 2);
    if (right.length !== 1 || !/^(?:null|true|false|\d+(?:\.\d+)?[a-zA-Z]*|(?:\$*@?|@\$?)"[\s\S]*"|'[\s\S]*')$/.test(right[0].value) || /^[@$]*\$/.test(right[0].value)) return { ok: false };
    arg = arg.slice(0, coalesceIdx);
    if (arg.at(-1)?.value === '!') arg = arg.slice(0, -1);
  }
  if (!arg.length || arg.some(t => ['?', ':', '{', '}', ';', '=>'].includes(t.value))) return { ok: false };
  const text = spelling(arg);
  if (arg.length === 1 && /^(?:null|true|false|default|\d+(?:\.\d+)?[a-zA-Z]*|(?:\$*@?|@\$?)"[\s\S]*"|'[\s\S]*')$/.test(arg[0].value) && !/^[@$]*\$/.test(arg[0].value)) {
    return { ok: true, deps: [] };
  }
  if (arg.length === 2 && arg[0].value === '-' && /^\d+(?:\.\d+)?[a-zA-Z]*$/.test(arg[1].value)) {
    return { ok: true, deps: [] };
  }
  if (/^default\([\w.:<>?]+\)$/.test(text)) return { ok: true, deps: [] };
  if (/^(?:System\.)?TimeSpan\.From(?:Seconds|Minutes|Hours|Milliseconds|Days|Ticks)\([0-9]+(?:\.[0-9]+)?\)$/.test(text) && !catalog.types.some(t => t.name === 'TimeSpan')) {
    return { ok: true, deps: [] };
  }
  if (providerParam && providerParam !== '_' && identifier(arg[0]?.value) === providerParam &&
      arg[1]?.value === '.' && identifier(arg[2]?.value) === 'GetRequiredService' && arg[3]?.value === '<') {
    const gEnd = close(arg, 3);
    if (gEnd > 4 && spelling(arg.slice(gEnd + 1)) === '()' &&
        !catalog.types.some(t => t.methods?.some(m => m.name === 'GetRequiredService'))) {
      const depRaw = spelling(arg.slice(4, gEnd)).replace(/^global::/, '');
      if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:<[\w.,:<>]+>)?$/.test(depRaw)) {
        return { ok: true, deps: [canonical(depRaw, file, column)] };
      }
    }
    return { ok: false };
  }
  if (providerParam && arg.some(t => identifier(t.value) === providerParam)) {
    const spCfgPrefix = new RegExp('^' + providerParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.GetRequiredService<(?:Microsoft\\.Extensions\\.Configuration\\.)?IConfiguration>\\(\\)');
    if (!spCfgPrefix.test(text)) return { ok: false };
  }
  if (!catalog.types.some(t => ['IConfiguration', 'ConfigurationManager'].includes(t.name) ||
      t.methods?.some(m => ['GetConnectionString', 'GetSection', 'GetRequiredSection', 'GetValue'].includes(m.name)))) {
    const hostMatch = /^([A-Za-z_]\w*)\.Services$/.exec(receiverText || '');
    const hostBuilder = hostMatch ? hostMatch[1] : null;
    const spCfg = providerParam && providerParam !== '_' ? providerParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.GetRequiredService<(?:Microsoft\\.Extensions\\.Configuration\\.)?IConfiguration>\\(\\)' : null;
    const cfgRoots = [
      ...(hostBuilder && hostBuilder !== providerParam ? [hostBuilder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.Configuration'] : []),
      ...(['Configuration', 'configuration', 'config', 'cfg'].filter(n => n !== providerParam)),
      ...(spCfg ? [spCfg] : []),
    ];
    if (cfgRoots.length) {
      const rootPattern = '(?:' + cfgRoots.join('|') + ')';
      const accessPattern = '(?:\\.GetConnectionString\\("(?:\\\\.|[^"\\\\])*"\\)|\\["(?:\\\\.|[^"\\\\])*"\\]|\\.GetValue<(?:string|int|long|bool|double|decimal|System\\.String|System\\.Int32|System\\.Int64|System\\.Boolean)>\\("(?:\\\\.|[^"\\\\])*"\\)|\\.(?:GetSection|GetRequiredSection)\\("(?:\\\\.|[^"\\\\])*"\\)(?:\\["(?:\\\\.|[^"\\\\])*"\\]|\\.Value|\\.GetValue<(?:string|int|long|bool|double|decimal|System\\.String|System\\.Int32|System\\.Int64|System\\.Boolean)>\\("(?:\\\\.|[^"\\\\])*"\\)))';
      if (new RegExp('^' + rootPattern + accessPattern + '$').test(text)) {
        const usesSpCfg = Boolean(spCfg && new RegExp('^' + spCfg).test(text));
        return { ok: true, deps: usesSpCfg ? ['Microsoft.Extensions.Configuration.IConfiguration'] : [] };
      }
    }
  }
  return { ok: false };
}


function literalEfConfiguration(tokens, receiver) {
  return !!sourceEfConfiguration(spelling(tokens), receiver);
}

function literalCorsConfiguration(tokens, catalog) {
  if (catalog.types.some(t => ['CorsOptions', 'CorsPolicyBuilder'].includes(t.name) ||
      t.methods?.some(m => ['AddPolicy', 'WithOrigins', 'AllowAnyHeader', 'AllowAnyMethod'].includes(m.name)))) return false;
  return /^([A-Za-z_]\w*)=>\1\.AddPolicy\("(?:\\.|[^"\\])*",([A-Za-z_]\w*)=>\2\.WithOrigins\("(?:\\.|[^"\\])*"(?:,"(?:\\.|[^"\\])*")*\)(?:\.AllowAny(?:Header|Method)\(\))*\)$/.test(spelling(tokens));
}

// A configuration callback may capture and mutate the service collection.
// Only literal writes to HttpClient properties are effect-bounded here.
function literalHttpConfiguration(tokens, catalog) {
  if (catalog?.types.some(t => ['Uri', 'TimeSpan', 'HttpClient'].includes(t.name))) return false;
  const arrow = tokens.findIndex(t => t.value === '=>');
  if (arrow < 0) return false;
  const parameter = spelling(tokens.slice(0, arrow)).replace(/^\((?:[A-Za-z_]\w*,)?(\w+)\)$/, '$1');
  if (!/^[A-Za-z_]\w*$/.test(parameter)) return false;
  let body = tokens.slice(arrow + 1);
  if (body[0]?.value === '{' && body.at(-1)?.value === '}') body = body.slice(1, -1);
  else body = [...body, { value: ';' }];
  const properties = new Set(['BaseAddress', 'Timeout', 'MaxResponseContentBufferSize', 'DefaultRequestVersion', 'DefaultVersionPolicy']);
  const cfgValuePattern = '(?:[A-Za-z_]\\w*\\.)*(?:Configuration|config|cfg|configuration)(?:\\["(?:\\\\.|[^"\\\\])*"\\]|\\.(?:GetSection|GetRequiredSection)\\("(?:\\\\.|[^"\\\\])*"\\)(?:\\["(?:\\\\.|[^"\\\\])*"\\]|\\.Value|\\.GetValue<string>\\("(?:\\\\.|[^"\\\\])*"\\))|\\.GetValue<string>\\("(?:\\\\.|[^"\\\\])*"\\))!?(?:\\?\\?"(?:\\\\.|[^"\\\\])*")?';
  while (body.length) {
    const end = body.findIndex(t => t.value === ';');
    if (end >= 3 && ['var', 'string', 'const'].includes(body[0]?.value) && new RegExp('^(?:const)?(?:string\\??|var)[A-Za-z_]\\w*=(?:"(?:\\\\.|[^"\\\\])*"|' + cfgValuePattern + '|[A-Za-z_]\\w*\\.GetRequiredService<(?:Microsoft\\.Extensions\\.Configuration\\.)?IConfiguration>\\(\\))$').test(spelling(body.slice(0, end)))) { body = body.slice(end + 1); continue; }
    if (end < 5 || identifier(body[0].value) !== parameter || body[1].value !== '.' ||
        !(properties.has(identifier(body[2].value)) && body[3].value === '=' &&
          new RegExp('^(?:null|true|false|[0-9]+[uUlL]*|"(?:\\\\.|[^"\\\\])*"|new(?:System\\.)?Uri\\((?:"(?:\\\\.|[^"\\\\])*"|[A-Za-z_]\\w*!?|' + cfgValuePattern + ')\\)|(?:System\\.)?TimeSpan\\.From(?:Seconds|Minutes|Hours|Milliseconds|Days|Ticks)\\([0-9]+(?:\\.[0-9]+)?\\))$').test(spelling(body.slice(4, end))) ||
          /^DefaultRequestHeaders\.(?:Add|TryAddWithoutValidation)\("(?:\\.|[^"\\])*","(?:\\.|[^"\\])*"\)$/.test(spelling(body.slice(2, end))))) return false;
    body = body.slice(end + 1);
  }
  return true;
}

// A callback containing only explicit generic mutations has a finite contract
// set. The ordinary registration parser below records those calls as uncertain.
function typedMutationConfiguration(tokens) {
  const text = spelling(tokens);
  return /^[A-Za-z_]\w*=>\{(?:(?:[A-Za-z_]\w*\.)*(?:Services|services)\.(?:(?:Add(?:Scoped|Singleton|Transient)|RemoveAll)<[\w.,:<>]+>\(\)|RemoveAll\(typeof\([\w.:<>]+\)\)|Replace\(ServiceDescriptor\.(?:Scoped|Singleton|Transient)<[\w.,:<>]+>\(\)\));)+\}$/.test(text);
}

export function literalHandlerConfiguration(tokens, catalog) {
  const bclTypes = new Set(['HttpClientHandler', 'SocketsHttpHandler', 'WebProxy', 'CookieContainer', 'NetworkCredential', 'CredentialCache', 'DecompressionMethods', 'ClientCertificateOption', 'X509CertificateCollection', 'X509Certificate2Collection', 'X509Certificate2', 'X509Certificate', 'Uri', 'WebRequest']);
  if (catalog.types.some(t => ['HttpClientHandler', 'SocketsHttpHandler'].includes(t.name) ||
      (bclTypes.has(t.name) && tokens.some(tok => tok.value === t.name)))) return false;
  const str = '"(?:\\\\.|[^"\\\\])*"';
  const credVal = '(?:null|(?:global::)?(?:System\\.Net\\.)?CredentialCache\\.(?:DefaultCredentials|DefaultNetworkCredentials)|new(?:global::)?(?:System\\.Net\\.)?NetworkCredential\\((?:' + str + ',' + str + '(?:,' + str + ')?)?\\))';
  const proxyInitProp = '(?:(?:BypassProxyOnLocal|UseDefaultCredentials)=(?:true|false)|Address=new(?:global::)?(?:System\\.)?Uri\\(' + str + '\\)|Credentials=' + credVal + ')';
  const proxyVal = '(?:null|(?:global::)?(?:System\\.Net\\.)?WebRequest\\.(?:DefaultWebProxy|GetSystemWebProxy\\(\\))|(?:global::)?(?:System\\.Net\\.Http\\.)?HttpClient\\.DefaultProxy|new(?:global::)?(?:System\\.Net\\.)?WebProxy(?:\\((?:' + str + '(?:,(?:true|false|[0-9]+))?|new(?:global::)?(?:System\\.)?Uri\\(' + str + '\\)(?:,(?:true|false))?)?\\))?(?:\\{' + proxyInitProp + '(?:,' + proxyInitProp + ')*,?\\})?)';
  const certItem = 'new(?:global::)?(?:System\\.Security\\.Cryptography\\.X509Certificates\\.)?X509Certificate(?:2)?\\(' + str + '(?:,' + str + ')?\\)';
  const decompItem = '(?:global::)?(?:System\\.Net\\.)?DecompressionMethods\\.(?:GZip|Deflate|Brotli|All|None)';
  const prop = '(?:' +
    '(?:AllowAutoRedirect|UseCookies|UseProxy|CheckCertificateRevocationList|UseDefaultCredentials|PreAuthenticate|EnableMultipleHttp2Connections)=(?:true|false)|' +
    '(?:MaxConnectionsPerServer|MaxAutomaticRedirections|MaxResponseHeadersLength)=(?:[0-9]+|(?:(?:global::)?System\\.)?(?:int|Int32)\\.MaxValue)|' +
    'Proxy=' + proxyVal + '|' +
    '(?:Credentials|DefaultProxyCredentials)=' + credVal + '|' +
    'CookieContainer=new(?:global::)?(?:System\\.Net\\.)?CookieContainer\\((?:[0-9]+(?:,[0-9]+)*)?\\)|' +
    'ClientCertificateOptions=(?:global::)?(?:System\\.Net\\.Http\\.)?ClientCertificateOption\\.(?:Manual|Automatic)|' +
    'ClientCertificates=(?:new(?:global::)?(?:System\\.Security\\.Cryptography\\.X509Certificates\\.)?X509Certificate(?:2)?Collection\\(\\)(?:\\{(?:' + certItem + '(?:,' + certItem + ')*,?)?\\})?|\\{(?:' + certItem + '(?:,' + certItem + ')*,?)?\\})|' +
    'AutomaticDecompression=' + decompItem + '(?:\\|' + decompItem + ')*|' +
    'ServerCertificateCustomValidationCallback=(?:(?:global::)?(?:System\\.Net\\.Http\\.)?HttpClientHandler\\.DangerousAcceptAnyServerCertificateValidator|\\((?:[\\w.]*\\??)?[A-Za-z_]\\w*(?:,(?:[\\w.]*\\??)?[A-Za-z_]\\w*){3}\\)=>true)' +
  ')';
  const initializer = '\\{(?:' + prop + '(?:,' + prop + ')*,?)?\\}';
  return new RegExp('^(?:\\(\\)|[A-Za-z_]\\w*|\\([A-Za-z_]\\w*\\))=>new(?:global::)?(?:System\\.Net\\.Http\\.)?(?:HttpClientHandler|SocketsHttpHandler)(?:\\(\\)(?:' + initializer + ')?|' + initializer + ')$').test(spelling(tokens));
}

function isResolutionOnlyMakeGenericType(file, tokens, idx, catalog, project) {
  const proj = project(file);
  const enclosingTypes = catalog.types.filter(t => t.file === file && t.kind === 'ClassDeclaration').map(type => {
    const from = tokens.findIndex(t => t.start >= type.column);
    const opening = tokens.findIndex((t, k) => k >= from && t.value === '{');
    const ending = opening < 0 ? -1 : close(tokens, opening);
    return { type, from, opening, ending };
  }).filter(e => idx > e.opening && idx < e.ending).sort((a, b) => b.opening - a.opening);
  if (!enclosingTypes.length) return false;
  const { type, from, opening, ending } = enclosingTypes[0];
  if (['Startup', 'Program'].includes(type.name)) return false;
  if (catalog.types.filter(t => project(t.file) === proj && (t.qualifiedName === type.qualifiedName || t.name === type.name)).length !== 1) return false;
  const classHeader = tokens.slice(from, opening).map(t => identifier(t.value));
  if (classHeader.includes('partial') || classHeader.includes('static')) return false;
  const classBody = tokens.slice(opening + 1, ending);
  if (classBody.some(t => ['IServiceCollection', 'ServiceDescriptor', 'Describe', 'Scan'].includes(identifier(t.value)) || methods.test(identifier(t.value)))) return false;
  let foundMethod = null;
  for (let k = opening + 1; k < ending;) {
    let mEnd = k, pDepth = 0;
    while (mEnd < ending) {
      if (['(', '['].includes(tokens[mEnd].value)) pDepth++;
      if ([')', ']'].includes(tokens[mEnd].value) && pDepth > 0) pDepth--;
      if (pDepth === 0 && [';', '{'].includes(tokens[mEnd].value)) break;
      mEnd++;
    }
    if (mEnd >= ending) return false;
    const isBrace = tokens[mEnd].value === '{';
    const mClose = isBrace ? close(tokens, mEnd) : mEnd;
    if (mClose < 0) return false;
    const header = tokens.slice(k, mEnd);
    const headerIds = header.map(t => identifier(t.value));
    const hasParen = header.some(t => t.value === '(');
    if (!hasParen && headerIds.some(id => ['Type', 'Assembly', 'ServiceDescriptor', 'IServiceCollection'].includes(id))) return false;
    if (idx > mEnd && idx < mClose) {
      if (!isBrace || !hasParen) return false;
      foundMethod = { header, bodyStart: mEnd + 1, bodyEnd: mClose };
    }
    k = mClose + 1;
  }
  if (!foundMethod) return false;
  const { header, bodyStart, bodyEnd } = foundMethod;
  const parenOpen = header.findIndex(t => t.value === '(');
  const parenClose = parenOpen < 0 ? -1 : close(header, parenOpen);
  if (parenOpen < 1 || parenClose < 0) return false;
  let nameIdx = parenOpen - 1;
  if (header[nameIdx]?.value === '>') {
    let gDepth = 0;
    while (nameIdx >= 0) {
      if (header[nameIdx].value === '>') gDepth++;
      if (header[nameIdx].value === '<' && --gDepth === 0) { nameIdx--; break; }
      nameIdx--;
    }
  }
  const methodName = identifier(header[nameIdx]?.value);
  if (!methodName || methodName === type.name) return false;
  const beforeMethodName = header.slice(0, Math.max(0, nameIdx)).map(t => identifier(t.value));
  if (beforeMethodName.includes('static') || beforeMethodName.some(id => ['Type', 'Assembly', 'ServiceDescriptor', 'IServiceCollection', 'IServiceProvider', 'object', 'dynamic'].includes(id))) return false;
  const paramIds = header.slice(parenOpen + 1, parenClose).map(t => identifier(t.value));
  if (paramIds.some(id => ['IServiceCollection', 'IServiceProvider', 'WebApplicationBuilder', 'IHostBuilder', 'IHostApplicationBuilder', 'ContainerBuilder'].includes(id))) return false;
  const methodBody = tokens.slice(bodyStart, bodyEnd);
  if (methodBody.some(t => ['IServiceCollection', 'ServiceDescriptor', 'Describe', 'Services', 'services', 'Scan'].includes(identifier(t.value)) || methods.test(identifier(t.value)))) return false;
  let stmtStart = idx;
  while (stmtStart > bodyStart && ![';', '{', '}'].includes(tokens[stmtStart - 1]?.value)) stmtStart--;
  let stmtEnd = idx;
  while (stmtEnd < bodyEnd && tokens[stmtEnd]?.value !== ';') stmtEnd++;
  if (stmtEnd >= bodyEnd) return false;
  const stmtText = spelling(tokens.slice(stmtStart, stmtEnd));
  if (/\.(?:GetService|GetRequiredService)\(typeof\([\w.,<>:]+\)\.MakeGenericType\([^;]+\)\)/.test(stmtText)) return true;
  const assignMatch = /^(?:var|(?:System\.)?Type\??)([A-Za-z_]\w*)=typeof\([\w.,<>:]+\)\.MakeGenericType\(.+\)$/.exec(stmtText);
  if (!assignMatch) return false;
  const localVar = assignMatch[1];
  const restTokens = tokens.slice(stmtEnd + 1, bodyEnd);
  let resolvedCount = 0;
  for (let r = 0; r < restTokens.length; r++) {
    if (identifier(restTokens[r].value) !== localVar) continue;
    const isResolveArg = restTokens[r - 1]?.value === '(' && ['GetService', 'GetRequiredService'].includes(identifier(restTokens[r - 2]?.value)) && restTokens[r + 1]?.value === ')';
    const isReflectRead = restTokens[r + 1]?.value === '.' && ['GetMethod', 'GetProperty', 'Name', 'FullName'].includes(identifier(restTokens[r + 2]?.value));
    if (!isResolveArg && !isReflectRead) return false;
    if (isResolveArg) resolvedCount++;
  }
  return resolvedCount > 0;
}

function hasRegistrationSurfaceReflection(file, tokens, catalog, project) {
  if (tokens.some((t, i) => /^(?:Scan|UseServiceProviderFactory|RegisterAssemblyTypes|RegisterAssembly\w*|Describe|GetTypes|GetExportedTypes|GetDefinedTypes|LoadFrom|LoadFile|LoadFromAssemblyPath)$/.test(identifier(t.value)) && ['(', '<'].includes(tokens[i + 1]?.value)) ||
      tokens.some((t, i) => identifier(t.value) === 'Assembly' && tokens[i + 1]?.value === '.' && /^Load/.test(identifier(tokens[i + 2]?.value)))) return true;
  for (let i = 0; i < tokens.length; i++) {
    if (identifier(tokens[i].value) === 'MakeGenericType' && ['(', '<'].includes(tokens[i + 1]?.value)) {
      if (!isResolutionOnlyMakeGenericType(file, tokens, i, catalog, project)) return true;
    }
  }
  return false;
}

// R22: expand only exact source extensions with a finite, straight-line body.
// A source name alone is insufficient: an unresolved call can hide descriptors.
function orderedEnumerableHistories(catalog, sources, semantics, parsed, operations, project, unknownProjects, hasAliases, frameworkCalls, unverifiedRegistrationRows) {
  if (hasAliases) return [];
  const calls = createDiCallLookup(sources, semantics.calls), offset = calls.offset;
  const binding = (file, start, end) => calls.forFile(file).find(c => offset(c) === start && c.spanLength === end - start);
  const sourceMethods = catalog.types.flatMap(type => (type.methods || []).map(method => ({ type, method })));
  // R52 source configurations may contain an unrelated R39 conditional pair.
  // Bound only a pure framework environment comparison and two ordinary source
  // descriptors. Keep both descriptors uncertain; never choose a branch here.
  function mapperConditional(file, tokens, at, receiver) {
    if (tokens[at]?.value !== 'if' || tokens[at + 1]?.value !== '(' ||
        !catalog.semanticProjects?.some(p => project(p.file) === project(file) && !p.references?.includes('AutoMapper')) ||
        !sourcePackageKnown(catalog, sources, project, file, /^AutoMapper(?:\.Extensions\.Microsoft\.DependencyInjection)?$/, /^12\.\d+\.\d+$/) ||
        !/\.(?:AddSingleton<(?:AutoMapper\.)?IMapper>|AddAutoMapper)\(/.test(spelling(tokens)) ||
        catalog.types.some(t => ['Environment', 'IMapper'].includes(t.name))) return null;
    const conditionEnd = close(tokens, at + 1), condition = tokens.slice(at + 2, conditionEnd);
    if (!/^(?:System\.)?Environment\.GetEnvironmentVariable\("(?:\\.|[^"\\])*"\)=="(?:\\.|[^"\\])*"$/.test(spelling(condition))) return null;
    const call = calls.forFile(file).find(c => offset(c) === condition[0]?.start);
    const selected = call?.target || call?.observedTarget;
    if (!call || call.candidateCount || call.argumentErrors || call.errorCodes?.length || selected?.type !== 'System.Environment' || selected?.file ||
        selected?.name !== 'GetEnvironmentVariable' || !['System.Runtime', 'System.Private.CoreLib'].includes(selected?.assembly)) return null;
    const branch = start => {
      const block = tokens[start]?.value === '{', from = block ? start + 1 : start;
      const semicolon = tokens.findIndex((t, i) => i >= from && t.value === ';');
      if (semicolon < 0 || block && tokens[semicolon + 1]?.value !== '}') return null;
      const expression = spelling(tokens.slice(from, semicolon));
      if (!new RegExp('^' + receiver + '\\.Add(?:Scoped|Transient|Singleton)<[\\w.]+,[\\w.]+>\\(\\)$').test(expression)) return null;
      const operation = operations.find(r => r.file === file && r.column === tokens[from].start &&
        r.spanLength === tokens[semicolon - 1].end - tokens[from].start);
      if (!operation || !operation.uncertain || operation.bindingUnverified || operation.serviceKey != null || operation.factory ||
          !catalog.types.some(t => t.qualifiedName === operation.contract) || !catalog.types.some(t => t.qualifiedName === operation.implementation)) return null;
      return { operation, next: semicolon + (block ? 2 : 1) };
    };
    const first = branch(conditionEnd + 1);
    if (!first || tokens[first.next]?.value !== 'else') return null;
    const second = branch(first.next + 1);
    return second && first.operation.contract === second.operation.contract ? { operations: [first.operation, second.operation], end: second.next - 1 } : null;
  }
  function expand(file, tokens, receiver, root, path = [], frameworkProof = []) {
    const sequence = [];
    for (let i = 0; i < tokens.length; i++) {
      // Extension bodies contain only service calls and a final identity return.
      if (path.length && spelling(tokens.slice(i)) === 'return' + receiver + ';') break;
      if (path.length && tokens[i].value === 'if') {
        const conditional = mapperConditional(file, tokens, i, receiver);
        if (!conditional) return null;
        sequence.push(...conditional.operations.map(operation => ({ ...operation, sourceRegistration: { file, column: operation.column },
          file: root.file, receiver: root.receiver, column: 0, topLevel: true })));
        i = conditional.end;
        continue;
      }
      if (path.length || spelling(tokens.slice(i, i + receiver.split('.').length * 2 - 1)) === receiver) {
        const width = receiver.split('.').length * 2 - 1;
        if (spelling(tokens.slice(i, i + width)) !== receiver || tokens[i + width]?.value !== '.') {
          return null;
        }
        const nameIndex = i + width + 1, name = identifier(tokens[nameIndex]?.value);
        let args = nameIndex + 1;
        if (tokens[args]?.value === '<') args = close(tokens, args) + 1;
        if (tokens[args]?.value !== '(') return null;
        let end = close(tokens, args);
        // Catalog effects are already bounded, including their builder chain.
        // They contribute no application descriptors to the ordered history.
        const framework = [...frameworkCalls, ...unverifiedRegistrationRows].find(c => c.file === file && c.column === tokens[i].start);
        if (framework) {
          if (path.length) frameworkProof.push(framework);
          while (frameworkCalls.some(c => c.file === file && c.parentEnd === tokens[end]?.end)) {
            const child = frameworkCalls.find(c => c.file === file && c.parentEnd === tokens[end]?.end);
            end = tokens.findIndex(t => t.end === child.end);
          }
          if (end < 0 || tokens[end + 1]?.value !== ';') return null;
          i = end + 1;
          continue;
        }
        if (end < 0 || tokens[end + 1]?.value !== ';') return null;
        const operation = operations.find(r => r.file === file && r.column === tokens[i].start && r.spanLength === tokens[end].end - tokens[i].start);
        if (operation) {
          if (!path.length && !operation.topLevel && operation.enclosingScope !== root.scope) return null;
          sequence.push({ ...operation, sourceRegistration: { file, column: operation.column },
            file: root.file, receiver: root.receiver, column: 0, topLevel: true });
        } else {
          const call = binding(file, tokens[i].start, tokens[end].end);
          const matches = sourceMethods.filter(({ type, method }) => type.file === call?.target?.file && method.column === call.target.column);
          if ((call?.status === 'RESOLVED' || call?.sourceServiceSetupBound) && !call.activationUncertain && (path.length || call.activationRoot) && call.target?.extension && matches.length === 1) {
            const { type, method } = matches[0], key = type.file + ':' + method.column;
            if (path.includes(key) || path.length >= 16 || args !== nameIndex + 1 || end !== args + 1 ||
                !method.isStatic || !method.isExtension || method.genericArity || method.parameterCount !== 1 ||
                call.target.parameterTypes?.[0] !== 'Microsoft.Extensions.DependencyInjection.IServiceCollection' ||
                type.syntaxErrors || type.preprocessorUncertain || unknownProjects.has(project(type.file)) ||
                (sources.get(type.file) || '').includes('#')) return null;
            const ownerTokens = parsed.get(type.file) || [];
            const from = ownerTokens.findIndex(t => t.start === method.column);
            const opening = ownerTokens.findIndex((t, k) => k >= from && ['{', '=>', ';'].includes(t.value));
            const ending = opening < 0 ? -1 : close(ownerTokens, opening);
            if (from < 0 || ownerTokens[opening]?.value !== '{' || ending < 0) return null;
            const nested = expand(type.file, ownerTokens.slice(opening + 1, ending), method.parameterNames[0], root, [...path, key], frameworkProof);
            if (!nested) return null;
            sequence.push(...nested);
          } else if (path.length || !KNOWN_DI_INFRASTRUCTURE_EXTENSIONS.includes(name) ||
              sourceMethods.some(({ method }) => method.name === name && method.isExtension)) return null;
        }
        i = end + 1;
      }
    }
    return sequence;
  }
  const roots = operations.filter(r => !r.activationMethod && (r.topLevel || r.enclosingScope)).map(r => ({ ...r, scope: r.enclosingScope || 'topLevel' }));
  // A composition root may delegate every application descriptor to extensions.
  for (const call of semantics.calls || []) {
    if (!call.activationRoot || call.status !== 'RESOLVED' && !call.sourceServiceSetupBound || !call.target?.file || !call.target.extension ||
        call.receiverType !== 'Microsoft.Extensions.DependencyInjection.IServiceCollection') continue;
    const tokens = parsed.get(call.file) || [], start = tokens.findIndex(t => t.start === offset(call));
    const member = tokens.findIndex((t, k) => k > start && identifier(t.value) === call.target.name && tokens[k - 1]?.value === '.');
    const receiver = spelling(tokens.slice(start, member - 1));
    if (start < 0 || member < 0 || !/^(?:[A-Za-z_]\w*\.)*(?:Services|services)$/.test(receiver)) continue;
    let scope = 'topLevel';
    for (const { type, method } of sourceMethods.filter(({ type }) => type.file === call.file)) {
      const from = tokens.findIndex(t => t.start === method.column);
      const opening = tokens.findIndex((t, k) => k >= from && ['{', '=>', ';'].includes(t.value));
      const ending = opening < 0 ? -1 : close(tokens, opening);
      if (opening < start && start < ending && ['Program', 'Startup'].includes(type.name)) scope = String(method.column);
    }
    roots.push({ file: call.file, receiver, scope });
  }
  const histories = [];
  for (const root of roots.filter((r, i) => roots.findIndex(p => p.file === r.file && p.receiver === r.receiver && p.scope === r.scope) === i)) {
    if (unknownProjects.has(project(root.file))) continue;
    let tokens = parsed.get(root.file) || [];
    if (root.scope !== 'topLevel') {
      const from = tokens.findIndex(t => t.start === Number(root.scope));
      const opening = tokens.findIndex((t, k) => k >= from && ['{', '=>', ';'].includes(t.value));
      const ending = opening < 0 ? -1 : close(tokens, opening);
      if (from < 0 || tokens[opening]?.value !== '{' || ending < 0) continue;
      tokens = tokens.slice(opening + 1, ending);
    }
    const frameworkProof = [];
    const history = expand(root.file, tokens, root.receiver, root, [], frameworkProof);
    if (!history) continue;
    for (const framework of frameworkProof) (framework.compositionFiles ||= []).push(root.file);
    for (const descriptor of history) {
      const original = operations.find(r => r.file === descriptor.sourceRegistration.file && r.column === descriptor.sourceRegistration.column);
      if (original) (original.compositionFiles ||= []).push(root.file);
    }
    // Preserve fail-closed handling of competing composition roots/collections.
    const covered = new Set(history.map(r => r.sourceRegistration.file + ':' + r.sourceRegistration.column));
    const contested = new Set(operations.filter(r => !covered.has(r.file + ':' + r.column)).map(r => r.contract));
    histories.push(history.filter(r => !contested.has(r.contract)).map((r, column) => ({ ...r, column })));
  }
  return histories;
}

export function supplementDi(catalog, sources, semantics = {}) {
  const calls = createDiCallLookup(sources, semantics.calls);
  const projects = [...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const projectCache = new Map();
  const project = file => {
    if (!projectCache.has(file)) projectCache.set(file, projects.filter(p => p === '.' || file.startsWith(p + '/')).sort((a, b) => b.length - a.length)[0]);
    return projectCache.get(file);
  };
  // The declaration surface is immutable during this pass. Retain the exact
  // global shadow predicate (including metadata, static and extension methods),
  // without scanning every declaration for every source token.
  const staticMethodNames = new Set(catalog.types.flatMap(t => (t.methods || []).filter(m => m.isExtension || m.isStatic).map(m => m.name)));
  const parsed = new Map([...sources].filter(([file]) => file.endsWith('.cs')).map(([file, text]) => [file, diTokens(text)]));
  const hasAliases = [...parsed.values()].some(tokens => tokens.some((t, i) => t.value === 'using' && tokens[i + 2]?.value === '='));
  const actionAliasesSafe = !hasAliases || catalog.semanticProjects?.length > 0 &&
    catalog.semanticProjects.every(p => p.sourceServiceAliasesSafe === true);
  const actionSourceBindings = new Map();
  for (const p of catalog.semanticProjects || []) for (const b of p.sourceServiceTypeBindings || []) {
    const key = b.file + ':' + b.column;
    actionSourceBindings.set(key, actionSourceBindings.has(key) && actionSourceBindings.get(key) !== b.type ? null : b.type);
  }
  const original = catalog.registrations;
  const importCache = new Map();
  const imports = file => {
    if (importCache.has(file)) return importCache.get(file);
    const tokens = parsed.get(file) || [], names = [];
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].value === '{') depth++;
      if (tokens[i].value === '}') depth--;
      if (depth !== 0 || tokens[i].value !== 'using') continue;
      let end = i + 1;
      while (end < tokens.length && tokens[end].value !== ';') end++;
      const name = spelling(tokens.slice(i + 1, end));
      if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(name)) names.push(name);
    }
    importCache.set(file, names);return names;
  };
  const canonical = (name, file, column = 0) => {
    const open = /^([^<]+)(<,*>)$/.exec(name || '');
    const head = open ? open[1] : name, suffix = open ? open[2] : '';
    const scope = scopedUsings(sources.get(file) || '', column);
    const namespaces = scope.namespace.split('.');
    while (namespaces.length && !head?.includes('.')) {
      const local = catalog.types.filter(t => project(t.file) === project(file) && t.qualifiedName === namespaces.join('.') + '.' + head);
      if (local.length === 1) return local[0].qualifiedName + suffix;
      namespaces.pop();
    }
    const matches = catalog.types.filter(t => t.qualifiedName === head || t.name === head && imports(file).includes(t.qualifiedName.slice(0, -(t.name.length + 1))));
    const local = matches.filter(t => project(t.file) === project(file));
    if (local.length === 1) return local[0].qualifiedName + (open ? suffix : '');
    if (matches.length === 1) return matches[0].qualifiedName + (open ? suffix : '');
    if (!open && head && !head.includes('.') && KNOWN_FACTORY_BCL_TYPES.has(head) && !catalog.types.some(t => t.name === head)) {
      const fileUsings = imports(file);
      if (head === 'SqlConnection') {
        if (fileUsings.includes('System.Data.SqlClient') && !fileUsings.includes('Microsoft.Data.SqlClient')) return 'System.Data.SqlClient.SqlConnection';
        if (fileUsings.includes('Microsoft.Data.SqlClient') && !fileUsings.includes('System.Data.SqlClient')) return 'Microsoft.Data.SqlClient.SqlConnection';
      } else {
        const mapped = KNOWN_FACTORY_BCL_TYPES.get(head);
        const ns = mapped.slice(0, -(head.length + 1));
        if (fileUsings.includes(ns) || ['System', 'System.Net.Http'].includes(ns)) return mapped;
      }
    }
    return head + (open ? suffix : '');
  };
  const operations = [];
  const unknownProjects = new Set();
  const deferredSetups = new Set();
  const unknownContracts = new Set();
  const unresolvedEfContracts = [];
  const clientContracts = [];
  const clientHandlers = [];
  const frameworkCalls = [];
  const unverifiedRegistrationRows = [];
  const boundedCalls = new Set();
  const callKey = c => c && `${c.file}:${c.line}:${c.column}:${c.spanLength}`;
  const bounded = c => { if (c) boundedCalls.add(callKey(c)); };
  for (const call of semantics.calls || []) if (call.sourceServiceSetupBound && call.activationRoot) deferredSetups.add(call.file);
  // Missing package metadata erases target/name even for ordinary framework
  // calls in Main/Startup. Defer these calls until the source grammar has
  // bounded their effects; a method name alone must never bypass this guard.
  const unverifiedServiceCalls = (semantics.calls || []).filter(call => call.activationRoot && !call.framework && !call.target?.file &&
      !isKnownDiInfrastructureExtension(call, { hasEfBinary: catalog.hasEfBinary }) &&
      (call.receiverType === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' ||
       call.observedReceiver?.type === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' ||
       call.target?.parameterTypes?.[0] === 'Microsoft.Extensions.DependencyInjection.IServiceCollection'));
  for (const [file, tokens] of parsed) {
    if (hasRegistrationSurfaceReflection(file, tokens, catalog, project)) unknownProjects.add(project(file));
    if (tokens.some((t, i) => t.value === '\\' && /^[uU][0-9a-fA-F]/.test(tokens[i + 1]?.value || ''))) unknownProjects.add(project(file));
    const projectSource = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === project(file))?.[1] || '';
    const hasServiceCollectionContext = tokens.some(t => ['IServiceCollection', 'CreateBuilder'].includes(identifier(t.value)));
    const frameworkNames = new Set();
    // Resolve source definitions before applying any package-name recipe.
    // A reachable lookalike in a shared project must win as well.
    for (let k = 0; k < tokens.length; k++) {
      const name = identifier(tokens[k].value), recipe = DI_PACKAGE_RECIPES.methods[name] || DI_PACKAGE_RECIPES.builders[name];
      const model = DI_FRAMEWORK_CATALOG[name] || recipe && { package: recipe.assembly, families: recipe.families };
      const sourceShadow = staticMethodNames.has(name);
      if (sourceShadow && recipe?.parents && frameworkCalls.some(c => c.file === file && c.end === tokens[k - 2]?.end &&
          c.recipeVersion === DI_PACKAGE_RECIPES.version && recipe.parents.includes(c.name)))
        unknownProjects.add(project(file));
      if (!model || tokens[k - 1]?.value !== '.' || ['AddHttpClient', 'AddHttpMessageHandler'].includes(name) ||
          sourceShadow) continue;
      let start = k - 2, cursor = k + 1, generic = [];
      while (start >= 2 && tokens[start - 1].value === '.' && /^[\w@]+$/.test(tokens[start - 2].value)) start -= 2;
      const receiver = spelling(tokens.slice(start, k - 1));
      const parent = frameworkCalls.find(c => c.file === file && c.end === tokens[k - 2]?.end);
      if (tokens[cursor]?.value === '<') {
        const ending = close(tokens, cursor);
        if (ending < 0) continue;
        generic = parts(tokens.slice(cursor + 1, ending)).map(spelling); cursor = ending + 1;
      }
      const end = tokens[cursor]?.value === '(' ? close(tokens, cursor) : -1;
      if (end < 0) continue;
      const column = parent ? parent.column : tokens[start].start;
      const binding = calls.forFile(file).find(c => c.file === file && c.line === sources.get(file).slice(0, column).split('\n').length &&
        c.column === column - (sources.get(file).lastIndexOf('\n', column - 1) + 1) && c.spanLength === tokens[end].end - column);
      const direct = sourceServiceReceiver(catalog, tokens, file, receiver, k) ||
        binding?.observedReceiver?.type === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' &&
        binding.observedReceiver.assembly === 'Microsoft.Extensions.DependencyInjection.Abstractions';
      if (!direct && !(parent && (model.parents || recipe?.parents)?.includes(parent.name))) continue;
      const observed = binding?.target || binding?.observedTarget;
      const resolution = recipe && packageRecipeKnown(catalog, sources, project, file, recipe, true);
      const missingPackage = recipe && catalog.semanticProjects && binding?.status !== 'RESOLVED' && !observed?.file &&
        !catalog.semanticProjects.some(p => project(p.file) === project(file) && p.references?.includes(recipe.assembly));
      const packageKnown = !(missingPackage && resolution.present && !resolution.known) && (model.package === 'Microsoft.AspNetCore.App' &&
        /Sdk\s*=\s*["']Microsoft.NET.Sdk.Web["']|<FrameworkReference\s+Include=["']Microsoft.AspNetCore.App["']/.test(projectSource) ||
        sourcePackageKnown(catalog, sources, project, file, model.packages || new RegExp('^' + model.package.replaceAll('.', '\\.') + '(?:\\.[\\w.]+)?$'), /^(?:[6-9]|1[0-5])\.\d+\.\d+$/));
      const parameters = parts(tokens.slice(cursor + 1, end));
      // A missing package target can still have a proven, versioned mutation
      // scope. Never apply this to a resolved package or a source lookalike.
      const missingRecipe = missingPackage && resolution.known &&
        (!recipe.parents || parent?.recipeVersion === DI_PACKAGE_RECIPES.version && recipe.parents.includes(parent.name)) &&
        boundedPackageArguments(name, generic, parameters.map(spelling).map(p => p.replace(/typeof\(([\w.:]+)\)/g,
          (_, type) => `typeof(${canonical(type, file, column)})`)), catalog.types, receiver, optionConstants(tokens, k)) &&
        !(name === 'AddDbContext' && catalog.types.some(t => ['DbContext', 'DbContextOptions', 'DbContextOptionsBuilder'].includes(t.name) ||
          t.methods?.some(m => ['UseInMemoryDatabase', 'UseSqlServer', 'UseSqlite', 'UseNpgsql', 'GetConnectionString'].includes(m.name)))) &&
        !hasAliases && !sources.get(file).includes('#') && !catalog.preprocessorUncertainFiles?.includes(file) &&
        !binding?.candidateCount && !(binding?.errorCodes || []).some(c => !['CS1061', 'CS1929', 'CS0234', 'CS0246', 'CS0103'].includes(c));
      // The finite API-version reader grammar also applies when the official
      // package call binds. Loaded reference packs must not turn a bounded
      // Combine callback or its AddMvc builder into an opaque DI mutation.
      const resolvedVersionRecipe = ['AddApiVersioning', 'AddMvc'].includes(name) && resolution?.known &&
        binding?.status === 'RESOLVED' && !binding.candidateCount && !binding.argumentErrors && !binding.errorCodes?.length &&
        !observed?.file && observed?.assembly === recipe.assembly && observed.extension === true &&
        (name === 'AddApiVersioning' ? observed.parameterTypes?.[0] === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' :
          observed.parameterTypes?.[0] === 'Asp.Versioning.IApiVersioningBuilder') &&
        (!recipe.parents || parent?.recipeVersion === DI_PACKAGE_RECIPES.version && recipe.parents.includes(parent.name)) &&
        boundedPackageArguments(name, generic, parameters.map(spelling), catalog.types, receiver, optionConstants(tokens, k)) &&
        !hasAliases && !sources.get(file).includes('#') && !catalog.preprocessorUncertainFiles?.includes(file);
      if (missingRecipe || resolvedVersionRecipe) {
        const contract = generic.length === 1 ? canonical(generic[0], file, column) : null;
        const effects = packageRecipeEffects(recipe, contract, catalog.types);
        frameworkCalls.push({ file, column, name, package: recipe.assembly, end: tokens[end].end,
          parentEnd: parent?.end, ...effects, scanning: !!recipe.scanning, args: parameters.map(spelling), typeArguments: generic,
          recipeVersion: DI_PACKAGE_RECIPES.version, activationRoot: binding?.activationRoot === true && !binding.activationUncertain });
        if (name === 'AddRefitClient') clientContracts.push({ file, column, spanLength: tokens[end].end - column, contract });
        if (name === 'AddDbContext') unresolvedEfContracts.push({ file, name, contract, column });
        frameworkNames.add(k); bounded(binding);
        continue;
      }
      // EF/Refit retain their established binary and source activation paths
      // whenever the missing-package recipe does not apply.
      if (!DI_FRAMEWORK_CATALOG[name]) continue;
      const argumentsBounded = boundedFrameworkArguments(name, generic, parameters.map(spelling), catalog.types, optionConstants(tokens, k)) ||
        name === 'AddCors' && !generic.length && parameters.length === 1 && literalCorsConfiguration(parameters[0], catalog);
      if (!hasAliases && !sources.get(file).includes('#') && !catalog.preprocessorUncertainFiles?.includes(file) &&
          packageKnown && argumentsBounded && !binding?.candidateCount && !binding?.argumentErrors &&
          !(binding?.errorCodes || []).some(c => !['CS1061', 'CS1929', 'CS0234', 'CS0246'].includes(c)) &&
          (!observed || !observed.file && ((!observed.assembly && binding?.status !== 'RESOLVED') || observed.assembly === model.package ||
            model.package === 'Microsoft.AspNetCore.App' && /^(?:Microsoft\.AspNetCore|Microsoft\.Extensions)\./.test(observed.assembly || '') ||
            observed.assembly?.startsWith(model.package + '.') || name === 'AddApiVersioning' && /^(?:Asp\.Versioning|Microsoft\.AspNetCore\.Mvc\.Versioning)/.test(observed.assembly || '')))) {
        frameworkCalls.push({ file, column, name, package: model.package, end: tokens[end].end, parentEnd: parent?.end, families: model.families, scanning: !!model.scanning,
          args: parameters.map(spelling), typeArguments: generic, activationRoot: binding?.activationRoot === true && !binding.activationUncertain });
        frameworkNames.add(k); bounded(binding);
      } else if (!['AddCors'].includes(name)) {
        // An unsupported callback can capture and mutate the service collection.
        unknownProjects.add(project(file));
      }
    }
    // Missing package symbols do not erase a source IServiceCollection
    // parameter or a stock WebApplication builder. A similarly named member
    // on another receiver must never acquire the catalog's bounded effects.
    let braces = 0;
    for (let i = 0; i < tokens.length; i++) {
      const name = identifier(tokens[i].value);
      if (name === '{') braces++;
      if (name === '}') braces--;
      if (frameworkNames.has(i)) continue;
      if (!methods.test(name)) {
        if (tokens[i - 1]?.value === '.' && ['<', '('].includes(tokens[i + 1]?.value) &&
            !/^(?:CreateScope|CreateAsyncScope|GetService|GetRequiredService|GetServices|GetKeyedService|GetRequiredKeyedService|GetKeyedServices)$/.test(name)) {
          let recvStart = i - 2;
          while (recvStart >= 2 && tokens[recvStart - 1].value === '.' && /^[\w@]+$/.test(tokens[recvStart - 2].value)) recvStart -= 2;
          const recv = spelling(tokens.slice(recvStart, i - 1));
          if (/^(?:[A-Za-z_]\w*\.)*Services$/.test(recv) || (recv === 'services' && hasServiceCollectionContext)) {
            let knownInfra = KNOWN_DI_INFRASTRUCTURE_EXTENSIONS.includes(name) &&
              !catalog.types.some(t => project(t.file) === project(file) && t.methods?.some(m => m.name === name && m.isExtension));
            if (knownInfra) {
              let cursor = i + 1, args = [];
              if (tokens[cursor]?.value === '<') {
                const ending = close(tokens, cursor);
                if (ending < 0) { unknownProjects.add(project(file)); continue; }
                args = parts(tokens.slice(cursor + 1, ending)).map(spelling); cursor = ending + 1;
              }
              const ending = tokens[cursor]?.value === '(' ? close(tokens, cursor) : -1;
              const parameters = ending < 0 ? [] : parts(tokens.slice(cursor + 1, ending));
              const column = tokens[recvStart]?.start;
              const line = sources.get(file).slice(0, column).split('\n').length;
              const call = calls.forFile(file).find(c => c.file === file && c.line === line &&
                c.column === column - (sources.get(file).lastIndexOf('\n', column - 1) + 1) && c.spanLength === tokens[ending]?.end - column);
              const observed = call?.target || call?.observedTarget;
              const exactFramework = (parameters.length === 0 || name === 'AddCors' && parameters.length === 1 && literalCorsConfiguration(parameters[0], catalog)) &&
                observed && !observed.file && !call.candidateCount && !call.errorCodes?.length &&
                isKnownDiInfrastructureExtension({ ...call, target: observed, status: 'RESOLVED' }, { hasEfBinary: catalog.hasEfBinary });
              // R47 proves the selected API, not the effects of its callback.
              // Retain the existing bounded CORS recipe in partial projects even
              // when local binding now reports the outer AddCors as RESOLVED.
              if (name === 'AddCors' && parameters.length > 0 && !exactFramework &&
                  catalog.semanticProjects?.some(p => project(p.file) === project(file) && p.status === 'PACKAGE_REFERENCES_PARTIAL')) knownInfra = false;
              // Package metadata may be present while an unrelated unrestored
              // reference still erases the invocation's verified target. The
              // same bounded EF recipe applies in both metadata states.
              const boundedEf = /^AddDbContext(?:Pool|Factory)?$/.test(name) && args.length === 1 &&
                sourcePackageKnown(catalog, sources, project, file, /^(?:Microsoft\.EntityFrameworkCore(?:\.[\w.]+)?|Npgsql\.EntityFrameworkCore\.PostgreSQL)$/, SOURCE_EF_DI_VERSIONS) &&
                (parameters.length === 0 || parameters.length === 1 &&
                  literalEfConfiguration(parameters[0], recv)) &&
                !catalog.types.some(t => ['IServiceCollection', 'WebApplication', 'WebApplicationBuilder', 'DbContext', 'DbContextOptions', 'IDbContextFactory'].includes(t.name) ||
                  t.methods?.some(m => ['UseInMemoryDatabase', 'UseSqlServer', 'UseSqlite', 'UseNpgsql', 'GetConnectionString', name].includes(m.name))) &&
                (!observed || !observed.file && observed.name === name && observed.assembly === 'Microsoft.EntityFrameworkCore' &&
                  observed.type === 'Microsoft.Extensions.DependencyInjection.EntityFrameworkServiceCollectionExtensions') &&
                !call?.candidateCount && !(call?.errorCodes || []).some(c => c !== 'CS1061');
              // Fully resolved infrastructure keeps its established model.
              // The missing-metadata route requires either an exact observed
              // framework symbol or the bounded EF package/callback recipe.
              if (call?.status !== 'RESOLVED' && (unverifiedServiceCalls.includes(call) || /^AddDbContext/.test(name))) {
                knownInfra = (!hasAliases || boundedEf && actionAliasesSafe) && !sources.get(file).includes('#') &&
                  !catalog.preprocessorUncertainFiles?.includes(file) && !!(exactFramework || boundedEf);
                // Defer context/options uncertainty until the full source
                // recipe has verified the provider and constructor below.
                if (knownInfra && boundedEf) {
                  unresolvedEfContracts.push({ file, name, contract: canonical(args[0], file), column });
                  frameworkCalls.push({ file, name, column, end: tokens[ending].end, families: [], args: [], typeArguments: args });
                }
              }
              if (knownInfra) bounded(call);
            }
            const knownRefit = name === 'AddRefitClient' && /<PackageReference\s+Include="Refit(?:\.HttpClientFactory)?"/.test(projectSource);
            const sourceSetup = original.some(r => r.activationMethod?.file &&
              catalog.types.some(t => t.file === r.activationMethod.file && t.methods?.some(m => m.name === name && m.column === r.activationMethod.column)));
            if (!knownInfra && !knownRefit && !sourceSetup) {
              const sourceCall = calls.forFile(file).find(c => c.file === file && (c.status === 'RESOLVED' || c.sourceServiceSetupBound) && c.target?.file && c.target.extension &&
                c.target.name === name && c.line === sources.get(file).slice(0, tokens[recvStart].start).split('\n').length &&
                c.column === tokens[recvStart].start - (sources.get(file).lastIndexOf('\n', tokens[recvStart].start - 1) + 1));
              // A wrapper with no direct descriptor is known only after its
              // complete body has been expanded below (including nested calls).
              if (sourceCall) deferredSetups.add(file);
              else unknownProjects.add(project(file));
            }
          }
        }
        continue;
      }
      if (tokens[i - 1]?.value !== '.') {
        if (!collectionMutation.test(name) && ['<', '('].includes(tokens[i + 1]?.value)) unknownProjects.add(project(file));
        continue;
      }
      let cursor = i + 1, args = [];
      if (tokens[cursor]?.value === '<') {
        const end = close(tokens, cursor);
        if (end < 0) { unknownProjects.add(project(file)); continue; }
        args = parts(tokens.slice(cursor + 1, end)).map(spelling); cursor = end + 1;
      }
      if (tokens[cursor]?.value !== '(') continue;
      const end = close(tokens, cursor);
      if (end < 0) { unknownProjects.add(project(file)); continue; }
      const parameters = parts(tokens.slice(cursor + 1, end));
      let start = i - 2;
      while (start >= 2 && tokens[start - 1].value === '.' && /^[\w@]+$/.test(tokens[start - 2].value)) start -= 2;
      const column = tokens[start]?.start;
      const old = original.find(r => r.file === file && r.column === column);
      const callOffset = calls.offset;
      const binding = calls.forFile(file).find(c => c.file === file && callOffset(c) === column && c.spanLength === tokens[end].end - column) ||
        (KNOWN_DI_HTTP_BUILDER_EXTENSIONS.includes(name) ? calls.forFile(file).find(c => c.file === file && (c.target?.name || c.observedTarget?.name) === name && callOffset(c) + c.spanLength === tokens[end].end) : null);
      // TryAdd* also names ordinary HTTP header writes. Only Roslyn's exact BCL
      // instance identity excludes these calls from DI; a source lookalike or
      // an unresolved services.TryAdd* invocation still fails closed below.
      if (name === 'TryAddWithoutValidation' && binding?.status === 'RESOLVED' &&
          !binding.candidateCount && !binding.argumentErrors && !binding.errorCodes?.length &&
          !binding.target?.file && !binding.target?.extension && binding.target?.assembly === 'System.Net.Http' &&
          binding.target?.type === 'System.Net.Http.Headers.HttpHeaders' && binding.target?.name === name &&
          binding.observedReceiver?.assembly === 'System.Net.Http' &&
          /^System\.Net\.Http\.Headers\.Http(?:Request|Response|Content)?Headers$/.test(binding.receiverType || '')) continue;
      if (collectionMutation.test(name)) {
        if (binding?.receiverType === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' || /(?:^|\.)(?:Services|services)$/.test(spelling(tokens.slice(start, i - 1)))) unknownProjects.add(project(file));
        continue;
      }
      const observedHttp = name === 'AddHttpClient' && binding?.observedTarget;
      const exactHttp = observedHttp && !observedHttp.file && !binding.candidateCount && !binding.errorCodes?.length &&
        observedHttp.assembly === 'Microsoft.Extensions.Http' &&
        observedHttp.type === 'Microsoft.Extensions.DependencyInjection.HttpClientFactoryServiceCollectionExtensions' &&
        binding.observedReceiver?.type === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' &&
        binding.observedReceiver?.assembly === 'Microsoft.Extensions.DependencyInjection.Abstractions';
      const framework = (binding?.status === 'RESOLVED' && binding.framework &&
        ['Microsoft.Extensions.DependencyInjection.Abstractions', 'Microsoft.Extensions.DependencyInjection', 'Microsoft.Extensions.Http'].includes(binding.target?.assembly) &&
        !hasAliases) || !!exactHttp && !hasAliases;
      if (name === 'AddRefitClient') {
        const shadowed = catalog.types.some(t => project(t.file) === project(file) && t.methods?.some(m => m.name === name));
        const knownRefit = !hasAliases && !shadowed && args.length === 1 && parameters.length === 0 &&
          hasLiteralDiPackage(projectSource, /^Refit\.HttpClientFactory$/, /^[78]\.\d+\.\d+$/) &&
          !sources.get(file).includes('#') && !catalog.preprocessorUncertainFiles?.includes(file) &&
          /(?:^|\.)(?:Services|services)$/.test(spelling(tokens.slice(start, i - 1)));
        if (knownRefit) clientContracts.push({ file, column, spanLength: tokens[end].end - column, contract: canonical(args[KNOWN_DI_CLIENT_EXTENSIONS[name].contractArgument], file) });
        else unknownProjects.add(project(file));
        if (knownRefit) bounded(binding);
        // Do not skip callbacks chained after the registration.
        i = end;
        continue;
      }
      // Non-typed HttpClient setup adds framework services, not an application
      // contract. It must not be mistaken for an opaque registration mutation.
      if (KNOWN_DI_HTTP_BUILDER_EXTENSIONS.includes(name)) {
        // Builder configuration never changes unrelated descriptors. Unknown
        // callback effects remain opaque; captured typed registrations below
        // still invalidate their own contracts.
        const source = sources.get(file), prefix = spelling(tokens.slice(0, i));
        const projectSource = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === project(file))?.[1] || '';
        // Refit's source API recipe is bounded to its declared client contract.
        // No source lookalike, alias or unsupported package version may use it.
        const refitBuilder = ['ConfigureHttpClient', 'ConfigurePrimaryHttpMessageHandler'].includes(name) &&
          /\.AddRefitClient<[\w.:]+>\(\)(?:\.ConfigureHttpClient\([^;]*\)|\.AddHttpMessageHandler<[\w.:]+>\(\)|\.ConfigurePrimaryHttpMessageHandler\([^;]*\))*\.$/.test(prefix) &&
          hasLiteralDiPackage(projectSource, /^Refit\.HttpClientFactory$/, /^[78]\.\d+\.\d+$/) && !hasAliases &&
          !catalog.types.some(t => ['Uri', 'TimeSpan', 'HttpClient', 'HttpClientHandler', 'SocketsHttpHandler'].includes(t.name) || t.methods?.some(m => ['ConfigureHttpClient', 'ConfigurePrimaryHttpMessageHandler', 'AddRefitClient'].includes(m.name))) &&
          !source.includes('#');
        const knownBuilder = !hasAliases && isKnownDiHttpBuilderExtension(binding);
        const literalLifetime = name === 'SetHandlerLifetime' && parameters.length === 1 &&
          /^(?:System\.)?TimeSpan\.From(?:Seconds|Minutes|Hours|Milliseconds|Days|Ticks)\([0-9]+(?:\.[0-9]+)?\)$/.test(spelling(parameters[0])) &&
          !catalog.types.some(t => t.name === 'TimeSpan');
        const genericHandler = name === 'AddHttpMessageHandler' && args.length === 1 && !parameters.length;
        if (genericHandler && rootedHandlerClient()) continue;
        if (knownBuilder && literalLifetime) continue;
        // Only stock, literal Polly policy construction is effect-bounded.
        // A delegate/opaque helper may capture the collection and stays closed.
        const literalPolicy = name === 'AddPolicyHandler' && parameters.length === 1 && !hasAliases &&
          /^(?:(?:Polly\.)?Policy\.NoOpAsync(?:<(?:System\.Net\.Http\.)?HttpResponseMessage>)?\(\)|(?:Polly\.Extensions\.Http\.)?HttpPolicyExtensions\.HandleTransientHttpError\(\)\.RetryAsync\([0-9]+\))$/.test(spelling(parameters[0])) &&
          !catalog.types.some(t => ['Policy', 'HttpPolicyExtensions', 'HttpResponseMessage'].includes(t.name) || t.methods?.some(m => ['AddPolicyHandler', 'NoOpAsync', 'HandleTransientHttpError', 'RetryAsync'].includes(m.name)));
        const rootedClient = [...operations.filter(r => r.registrationKind === 'AddHttpClient' && !r.bindingUnverified && !r.mutationUnverified), ...clientContracts].some(root => {
          if (root.file !== file) return false;
          let next = tokens.findIndex(t => t.end === root.column + root.spanLength) + 1;
          if (!next) return false;
          while (next < i - 1 && tokens[next]?.value === '.' && KNOWN_DI_HTTP_BUILDER_EXTENSIONS.includes(identifier(tokens[next + 1]?.value))) {
            next += 2;
            if (tokens[next]?.value === '<') next = close(tokens, next) + 1;
            if (tokens[next]?.value !== '(') return false;
            next = close(tokens, next) + 1;
            if (!next) return false;
          }
          return next === i - 1 && tokens[next]?.value === '.';
        });
        // A stock generic delegating-handler registration preserves the client
        // contract. Missing Refit metadata must not poison unrelated services.
        function rootedHandlerClient() {
          if (!genericHandler || hasAliases || catalog.types.some(t => t.methods?.some(m => m.name === 'AddHttpMessageHandler'))) return false;
          const root = [...operations.filter(r => r.registrationKind === 'AddHttpClient'), ...clientContracts].find(r =>
            r.file === file && r.column < tokens[i].start && !tokens.some(t => t.start >= r.column + r.spanLength && t.end <= tokens[i].start && t.value === ';'));
          if (!root) return false;
          clientHandlers.push({ file, contract: root.contract, handler: canonical(args[0], file, column) });
          bounded(binding);
          return true;
        }
        const sourcePolicy = rootedClient && !binding?.target && !binding?.observedTarget && hasOnlyKnownPackages(projectSource) &&
          /<PackageReference\s+Include="Microsoft\.Extensions\.Http\.Polly"\s+Version="[789]\.\d+\.\d+"/.test(projectSource) &&
          !source.includes('#') && !catalog.preprocessorUncertainFiles?.includes(file);
        if (literalPolicy && (knownBuilder || sourcePolicy)) continue;
        if (!((framework || knownBuilder || refitBuilder) && parameters.length === 1 && (literalHttpConfiguration(parameters[0], catalog) ||
            name === 'ConfigurePrimaryHttpMessageHandler' && literalHandlerConfiguration(parameters[0], catalog) || typedMutationConfiguration(parameters[0])))) unknownProjects.add(project(file));
        continue;
      }
      if (name === 'AddHttpClient' && args.length && parameters.some(p => p.some(t => t.value === '=>')) &&
          !parameters.filter(p => p.some(t => t.value === '=>')).every(p => literalHttpConfiguration(p, catalog))) unknownProjects.add(project(file));
      if (name === 'AddHttpClient' && !args.length && framework && parameters.some(typedMutationConfiguration)) { bounded(binding); continue; }
      if (name === 'AddHttpClient' && !args.length && framework &&
          (!parameters.length || parameters[0].length === 1 && /^"(?:\\.|[^"\\])*"$/.test(parameters[0][0].value) &&
            (parameters.length === 1 || parameters.length === 2 && literalHttpConfiguration(parameters[1], catalog)))) {
        bounded(binding); i = end;
        continue;
      }
      let contract = old?.contract || args[0], implementation = old?.implementation || args[1] || args[0];
      // The standard inferred connection factory has one descriptor even when
      // its package type is missing. Bound effects only; never infer activation.
      const inferredConnection = name === 'AddSingleton' && !args.length && parameters.length === 1 &&
        /^([A-Za-z_]\w*)=>\{var([A-Za-z_]\w*)=new((?:global::)?[\w.]+)\("(?:\\.|[^"\\])*"\);(?:\2\.Open\(\);)?return\2;\}$/.exec(spelling(parameters[0]));
      if (inferredConnection && !hasAliases && !sources.get(file).includes('#') &&
          !catalog.preprocessorUncertainFiles?.includes(file) &&
          !catalog.types.some(t => t.name === short(inferredConnection[3]) || t.methods?.some(m => m.name === name)) &&
          sourceServiceReceiver(catalog, tokens, file, spelling(tokens.slice(start, i - 1)), i) &&
          binding?.frameworkMissingFactoryScope === true && canonical(inferredConnection[3], file, column) === 'Microsoft.Data.Sqlite.SqliteConnection') {
        contract = 'Microsoft.Data.Sqlite.SqliteConnection';
        operations.push({ ...old, file, column, spanLength: tokens[end].end - column, contract, implementation: contract,
          registrationKind: name, lifetime: 'Singleton', factory: true, bindingUnverified: true, uncertain: true,
          mutationUnverified: true, receiver: spelling(tokens.slice(start, i - 1)), topLevel: braces === 0,
          line: sources.get(file).slice(0, column).split('\n').length });
        unknownContracts.add(project(file) + ':' + contract);
        unverifiedRegistrationRows.push({ file, column, end: tokens[end].end, name, contract, uncertain: true });
        bounded(binding); i = end; continue;
      }
      if (inferredConnection && catalog.semanticProjects?.some(p => project(p.file) === project(file) && p.status === 'PACKAGE_REFERENCES_PARTIAL'))
        (catalog.diFactoryScopeRejections ||= []).push({ file, column,
        contract: canonical(inferredConnection[3], file, column), reason: 'DI_FACTORY_CONTRACT_SCOPE_UNVERIFIED',
        status: binding?.status, frameworkMissingFactoryScope: binding?.frameworkMissingFactoryScope === true });
      const packageSourceSetup = old?.activationMethod && (semantics.calls || []).some(c => c.sourcePackageSetupBound &&
        c.target?.file === old.activationMethod.file && c.target?.column === old.activationMethod.column);
      const sourceDescriptorBound = !!packageSourceSetup && !hasAliases && /^Add(?:Keyed)?(?:Scoped|Singleton|Transient)$/.test(name) &&
        args.length >= 1 && args.length <= 2 && args.every(a => /^(?:global::)?[\w.]+$/.test(a)) && parameters.length === (/Keyed/.test(name) ? 1 : 0) &&
        sourceServiceReceiver(catalog, tokens, file, spelling(tokens.slice(start, i - 1)), i) &&
        !catalog.types.some(t => t.methods?.some(m => m.name === name)) && (() => {
          const match = n => catalog.types.filter(t => project(t.file) === project(file) &&
            t.qualifiedName.replace(/<.*>$/, '') === canonical(n, file, column).replace(/<.*>$/, ''));
          const contracts = match(contract), implementations = match(implementation);
          if (contracts.length !== 1 || implementations.length !== 1 || implementations[0].kind !== 'ClassDeclaration' || implementations[0].isAbstract) return false;
          const implementsContract = (type, seen = new Set()) => {
            if (seen.has(type)) return false;
            if (type === contracts[0]) return true;
            seen.add(type);
            return (type.bases || []).some(b => { const next = match(b); return next.length === 1 && implementsContract(next[0], seen); });
          };
          return implementsContract(implementations[0]);
        })();
      let supported = !!old, factory = false, factoryAlias = null, factoryKnownType = false, factoryDependencies = [], factoryArgCount = 0, factoryFirstArgText = '';
      let factoryContractScoped = false, instanceContractScoped = false;
      let rawKey = name.includes('Keyed') ? old?.serviceKey ?? spelling((/^typeof\(/.test(spelling(parameters[0] || [])) ? parameters[1] : parameters[0]) || []) : null;
      if (['Replace', 'TryAdd', 'TryAddEnumerable'].includes(name)) {
        const descriptor = parameters[0] || [];
        const openParen = descriptor.findIndex(t => t.value === '(');
        const generic = descriptor.findIndex(t => t.value === '<');
        const hasGenericArgs = generic >= 0 && (openParen < 0 || generic < openParen);
        const descriptorTypes = hasGenericArgs ? parts(descriptor.slice(generic + 1, close(descriptor, generic))).map(spelling) : [];
        contract = descriptorTypes[0]; implementation = descriptorTypes[1];
        const typeofArgs = !hasGenericArgs && openParen >= 0 && close(descriptor, openParen) === descriptor.length - 1
          ? parts(descriptor.slice(openParen + 1, -1)).map(spelling) : [];
        if (typeofArgs.length === 2 && typeofArgs.every(a => /^typeof\([\w.:]+(?:<,*>)?\)$/.test(a))) {
          contract = typeofArgs[0].slice(7, -1);
          implementation = typeofArgs[1].slice(7, -1);
        }
        if (/^ServiceDescriptor\.Keyed(?:Scoped|Transient|Singleton)</.test(spelling(descriptor))) {
          const genericEnd = close(descriptor, generic);
          const descriptorArgs = parts(descriptor.slice(genericEnd + 2, -1));
          rawKey = spelling(descriptorArgs[0] || []);
        }
        const descriptorBinding = calls.forFile(file).find(c => c.file === file && c.line === sources.get(file).slice(0, descriptor[0]?.start).split('\n').length &&
          c.column === descriptor[0]?.start - (sources.get(file).lastIndexOf('\n', descriptor[0]?.start - 1) + 1) && c.spanLength === descriptor.at(-1)?.end - descriptor[0]?.start);
        supported = framework && ((descriptorTypes.length === 2 && /^ServiceDescriptor\.(?:Scoped|Transient|Singleton)</.test(spelling(descriptor)) && spelling(descriptor).endsWith('>()')) ||
            (name === 'TryAdd' && typeofArgs.length === 2 && /^ServiceDescriptor\.(?:Scoped|Transient|Singleton)\(typeof\([\w.:]+<,*>\),typeof\([\w.:]+<,*>\)\)$/.test(spelling(descriptor)))) &&
          descriptorBinding?.status === 'RESOLVED' && descriptorBinding.framework &&
          descriptorBinding.target?.type === 'Microsoft.Extensions.DependencyInjection.ServiceDescriptor';
        if (supported && descriptorBinding.serviceTypeArguments?.length === 2) [contract, implementation] = descriptorBinding.serviceTypeArguments;
      } else if (/^RemoveAll/.test(name)) {
        if (!args.length && parameters.length >= 1 && /^typeof\([\w.<>:]+\)$/.test(spelling(parameters[0]))) contract = spelling(parameters[0]).slice(7, -1);
        implementation = null; supported = framework && ((name === 'RemoveAll' && (args.length === 1 && !parameters.length || !args.length && parameters.length === 1 && !!contract)) || (name === 'RemoveAllKeyed' && (args.length === 1 && parameters.length === 1 || !args.length && parameters.length === 2 && !!contract) && rawKey !== null));
        if (supported && binding.serviceTypeArguments?.length === 1) contract = binding.serviceTypeArguments[0];
      }
      else if (/Decorate$/.test(name)) { supported = false; }
      else if (!old || /^(?:Try)?AddSingleton$/.test(name) && args.length <= 1 && parameters.length === 1 &&
          instanceExpression(parameters[0])) {
        const receiverText = spelling(tokens.slice(start, i - 1));
        const sourceDiCall = !hasAliases && !sources.get(file).includes('#') &&
          !catalog.preprocessorUncertainFiles?.includes(file) &&
          (/^(?:[A-Za-z_]\w*\.)*Services$/.test(receiverText) || (receiverText === 'services' && hasServiceCollectionContext)) &&
          !catalog.types.some(t => project(t.file) === project(file) && t.methods?.some(m => m.name === name)) &&
          (!binding || binding.status !== 'RESOLVED') && !binding?.candidateCount;
        const diCallAllowed = framework || sourceDiCall;
        if (/^(?:Try)?AddSingleton$/.test(name) && args.length <= 1 && parameters.length === 1 &&
            instanceExpression(parameters[0])) {
          instanceContractScoped = diCallAllowed || !hasAliases && !sources.get(file).includes('#') &&
            binding?.observedReceiver?.type === 'Microsoft.Extensions.DependencyInjection.IServiceCollection' &&
            binding.observedReceiver.assembly === 'Microsoft.Extensions.DependencyInjection.Abstractions' &&
            !catalog.types.some(t => t.methods?.some(m => m.name === name));
          const value = parameters[0];
          if (value.some(t => ['services', 'Services', 'IServiceCollection', 'ServiceDescriptor'].includes(identifier(t.value)))) unknownProjects.add(project(file));
          const opening = value.findIndex(t => t.value === '(');
          const type = value[0]?.value === 'new' && opening > 1 ? spelling(value.slice(1, opening)) : null;
          if (type && close(value, opening) === value.length - 1) {
            contract = args[0] || type; implementation = type;
            factory = true;
            const ctorArgs = parts(value.slice(opening + 1, -1));
            factoryArgCount = ctorArgs.length;
            const parsedArgs = ctorArgs.map(a => parseFactoryNewArg(a, { providerParam: null, keyParam: null, receiverText, file, column, catalog, canonical }));
            supported = diCallAllowed && parsedArgs.every(a => a.ok && !a.deps.length);
          } else {
            // No application binding is inferred from an opaque instance expression.
            contract = args[0] || contract || binding?.observedServiceTypeArguments?.[0];
            implementation = null;
            supported = false;
          }
        }
        if (!instanceContractScoped) supported = framework && (args.length === 2 && parameters.length === (rawKey === null ? 0 : 1) ||
          args.length === 1 && parameters.length === (rawKey === null ? 0 : 1));
        const lambda = parameters.at(-1) || [];
        const arrow = lambda.findIndex(t => t.value === '=>');
        if (!instanceContractScoped && arrow >= 0 && /^(?:Try)?Add(?:Keyed)?(?:Scoped|Transient|Singleton)$/.test(name) &&
            (args.length === 1 || args.length === 2) && parameters.length === (rawKey === null ? 1 : 2)) {
          factory = true;
          const mutatesCollection = lambda.some((t, idx) => {
            const id = identifier(t.value);
            return ['IServiceCollection', 'ServiceDescriptor', 'Services', 'services'].includes(id) ||
              (methods.test(id) && lambda[idx - 1]?.value === '.' && ['<', '('].includes(lambda[idx + 1]?.value));
          });
          if (mutatesCollection) unknownProjects.add(project(file));
          else if (diCallAllowed) factoryContractScoped = true;
          const paramTokens = lambda.slice(0, arrow);
          let providerParam = null, keyParam = null;
          if (identifier(paramTokens[0]?.value) !== 'async') {
            if (rawKey === null) {
              if (paramTokens.length === 1 && /^[A-Za-z_]\w*$/.test(identifier(paramTokens[0].value))) {
                providerParam = identifier(paramTokens[0].value);
              } else if (paramTokens[0]?.value === '(' && close(paramTokens, 0) === paramTokens.length - 1) {
                const inner = parts(paramTokens.slice(1, -1));
                if (inner.length === 1 && inner[0].length >= 1 && /^[A-Za-z_]\w*$/.test(identifier(inner[0].at(-1).value))) {
                  providerParam = identifier(inner[0].at(-1).value);
                }
              }
            } else if (paramTokens[0]?.value === '(' && close(paramTokens, 0) === paramTokens.length - 1) {
              const inner = parts(paramTokens.slice(1, -1));
              if (inner.length === 2 && inner.every(p => p.length >= 1 && /^[A-Za-z_]\w*$/.test(identifier(p.at(-1).value)))) {
                providerParam = identifier(inner[0].at(-1).value);
                keyParam = identifier(inner[1].at(-1).value);
              }
            }
          }
          let body = lambda.slice(arrow + 1);
          if (body[0]?.value === '{' && body[1]?.value === 'return' && body.at(-2)?.value === ';' && body.at(-1)?.value === '}') {
            const innerBody = body.slice(2, -2);
            if (!innerBody.some(t => [';', '{', '}'].includes(t.value))) body = innerBody;
          }
          const opening = body.findIndex(t => t.value === '(');
          const type = opening > 1 ? spelling(body.slice(1, opening)).replace(/^global::/, '') : '';
          const rawCtorArgs = opening > 1 && close(body, opening) === body.length - 1 ? parts(body.slice(opening + 1, -1)) : null;
          const parsedArgs = rawCtorArgs ? rawCtorArgs.map(a => parseFactoryNewArg(a, { providerParam, keyParam, receiverText, file, column, catalog, canonical })) : null;
          supported = !mutatesCollection && diCallAllowed && Boolean(providerParam) &&
            body[0]?.value === 'new' && opening > 1 && close(body, opening) === body.length - 1 &&
            /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:<[\w.,:<>]+>)?$/.test(type) &&
            (args.length === 1 || canonical(type, file, column) === canonical(args[1], file, column)) &&
            Boolean(parsedArgs) && parsedArgs.every(a => a.ok);
          if (supported) {
            factoryDependencies = parsedArgs.flatMap(a => a.deps);
            factoryArgCount = rawCtorArgs.length;
            factoryFirstArgText = rawCtorArgs[0] ? spelling(rawCtorArgs[0]) : '';
          }
          implementation = type || null;
          // A provider lookup is proof only with the exact framework symbol,
          // the same lambda parameter, and a single unconditional expression.
          if (body[1]?.value === '.' && body[2]?.value === 'GetRequiredService' && body[3]?.value === '<') {
            const genericEnd = close(body, 3);
            const lookup = calls.forFile(file).find(c => c.file === file && c.line === sources.get(file).slice(0, body[0].start).split('\n').length &&
              c.column === body[0].start - (sources.get(file).lastIndexOf('\n', body[0].start - 1) + 1) && c.spanLength === body.at(-1).end - body[0].start);
            const lookupOk = lookup?.status === 'RESOLVED'
              ? (lookup.framework && lookup.target?.assembly === 'Microsoft.Extensions.DependencyInjection.Abstractions')
              : (!lookup || lookup.status !== 'AMBIGUOUS') && !catalog.types.some(t => t.methods?.some(m => m.name === 'GetRequiredService'));
            supported = !mutatesCollection && diCallAllowed && args.length === 1 && Boolean(providerParam) && identifier(body[0].value) === providerParam && genericEnd > 3 &&
              spelling(body.slice(genericEnd + 1)) === '()' && lookupOk;
            factoryAlias = supported ? canonical(spelling(body.slice(4, genericEnd)), file, column) : null;
            implementation = null;
          }
          if (!supported && factoryContractScoped) {
            for (let k = 0; k < lambda.length; k++) {
              if (['GetRequiredService', 'GetService', 'GetKeyedService', 'GetRequiredKeyedService'].includes(identifier(lambda[k].value)) && lambda[k + 1]?.value === '<') {
                const gClose = close(lambda, k + 1);
                if (gClose > k + 1) unknownContracts.add(project(file) + ':' + canonical(spelling(lambda.slice(k + 2, gClose)), file, column));
              }
            }
          }
        }
      }
      if (!contract) {
        if (instanceContractScoped) {
          bounded(binding);
          unverifiedRegistrationRows.push({ file, column, end: tokens[end].end, name, uncertain: true });
        } else unknownProjects.add(project(file));
        continue;
      }
      contract = canonical(contract, file, column); implementation = implementation == null || /^RemoveAll/.test(name) ? null : canonical(implementation, file, column);
      // A keyed TryAdd needs its own descriptor mutation proof; the ordinary
      // Add recipe must not silently authorize it through an existing record.
      if (/^TryAddKeyed/.test(name)) supported = false;
      const dynamicKey = rawKey !== null && (!old || !isLiteralServiceKey(rawKey));
      const key = rawKey === null ? null : dynamicKey ? '__DYNAMIC__:' + rawKey : normalizeServiceKey(rawKey);
      if (dynamicKey) { supported = false; unknownContracts.add(project(file) + ':' + contract); }
      const matchesCatalogType = target => catalog.types.some(t => t.qualifiedName === target || t.qualifiedName === (target || '').replace(/<,*>$/, ''));
      if (factory && supported && !factoryAlias && implementation) {
        if (matchesCatalogType(implementation)) {
          const implTypes = catalog.types.filter(t => (t.qualifiedName === implementation || t.qualifiedName === implementation.replace(/<,*>$/, '')) && t.kind === 'ClassDeclaration' && !t.isAbstract && !t.syntaxErrors);
          if (implTypes.length !== 1) supported = false;
          else if (contract !== implementation) {
            const cNoGeneric = contract.replace(/<.*>$/, '');
            const cShort = short(cNoGeneric);
            const implementsContract = (cur, seen = new Set()) => {
              if (!cur || seen.has(cur)) return false;
              seen.add(cur);
              return (cur.bases || []).some(b => {
                const bClean = b.replace(/^global::/, '').replace(/<.*>$/, '');
                if (bClean === cNoGeneric || bClean === cShort) return true;
                const next = catalog.types.filter(nt => nt.qualifiedName === bClean || nt.name === bClean);
                return next.length === 1 && implementsContract(next[0], seen);
              });
            };
            if (!implementsContract(implTypes[0])) supported = false;
          }
        } else if (isKnownBclFactoryPair(contract, implementation, catalog)) {
          if (KNOWN_FACTORY_CONNECTIONS.has(implementation) && (factoryArgCount > 1 || (factoryArgCount === 1 && /^(?:true|false|-?\d|(?:System\.)?TimeSpan\.)/.test(factoryFirstArgText)))) {
            supported = false;
          } else {
            factoryKnownType = true;
          }
        } else {
          supported = false;
        }
      }
      if (!old && !matchesCatalogType(contract) && !factoryContractScoped && !instanceContractScoped &&
          !(supported && framework && ['Replace', 'RemoveAll', 'RemoveAllKeyed', 'TryAdd', 'TryAddEnumerable'].includes(name))) unknownProjects.add(project(file));
      if (!old && !factoryAlias && !factoryKnownType && implementation && !matchesCatalogType(implementation)) supported = false;
      if ((factoryContractScoped || instanceContractScoped) && !supported) unknownContracts.add(project(file) + ':' + contract);
      const inStartupMainMethod = !old && braces > 0 && binding?.activationRoot === true && !binding?.activationUncertain;
      operations.push({ ...old, file, column, spanLength: tokens[end].end - column,
        line: sources.get(file).slice(0, column).split('\n').length, contract, implementation,
        registrationKind: name, serviceKey: key, factory, factoryAlias, factoryKnownType, factoryDependencies, factoryArgCount,
        lifetime: /(?:Scoped|Singleton|Transient)$/.exec(name)?.[0] ||
          /ServiceDescriptor\.(Scoped|Singleton|Transient)[<(]/.exec(spelling(parameters[0] || []))?.[1],
        receiver: spelling(tokens.slice(start, i - 1)), topLevel: braces === 0 || inStartupMainMethod,
        // Syntax-only catalogs retain their own bounded activation facts.
        // In semantic mode, even an existing descriptor needs activation proof.
        uncertain: !!old?.uncertain || !!binding?.activationUncertain || !old && braces !== 0 && !inStartupMainMethod ||
          (!old?.activationMethod && (binding || catalog.semanticProjects ? binding?.activationRoot !== true : !old && !factoryContractScoped)),
        bindingUnverified: (old && !instanceContractScoped && !sourceDescriptorBound ? old.bindingUnverified : !supported) || !supported,
        mutationUnverified: !supported, semantic: sourceDescriptorBound ? { status: 'UNAVAILABLE', sourceBound: true, contract, implementation } : old?.semantic || (supported ? { status: 'RESOLVED', contract, implementation } : null),
        usings: old?.usings || imports(file) });
      if ((instanceContractScoped || (supported || factoryContractScoped) && !old?.bindingUnverified || dynamicKey && matchesCatalogType(contract) && /^(?:Try)?AddKeyed(?:Scoped|Transient|Singleton)$/.test(name) && (args.length === 1 || args.length === 2) && parameters.length === 1) && !hasAliases) bounded(binding);
      i = end;
    }
  }
  // Preserve source registrations outside the bounded supplement's grammar.
  for (const call of unverifiedServiceCalls) if (!boundedCalls.has(callKey(call))) unknownProjects.add(project(call.file));
  const opaqueCalls = unverifiedServiceCalls.filter(call => !boundedCalls.has(callKey(call)));
  if (opaqueCalls.length && catalog.semanticProjects?.some(p => p.status === 'PACKAGE_REFERENCES_PARTIAL')) catalog.diUnverifiedCalls = opaqueCalls.map(c => ({ file: c.file, line: c.line, column: c.column,
    candidateCount: c.candidateCount, observedTarget: c.observedTarget, observedReceiver: c.observedReceiver, errorCodes: c.errorCodes }));
  for (const registration of original) if (!operations.some(r => r.file === registration.file && r.column === registration.column)) operations.push(registration);
  // Snapshot before singular-service reduction caps cross-method mutations.
  // R22 proves its own call-site order and never authorizes singular dispatch.
  const enumerableHistories = orderedEnumerableHistories(catalog, sources, semantics, parsed, operations, project, unknownProjects, hasAliases, frameworkCalls, unverifiedRegistrationRows);
  catalog.diFrameworkRegistrations = frameworkCalls;
  catalog.diUnverifiedRegistrationRows = unverifiedRegistrationRows;
  for (const operation of operations) if (frameworkCalls.some(c => (project(c.file) === project(operation.file) ||
      c.compositionFiles?.some(f => project(f) === project(operation.file))) &&
      (c.exactFamilies?.includes(operation.contract) || c.families.some(f => frameworkFamilyMatches(operation.contract, f))))) {
    unknownContracts.add(project(operation.file) + ':' + operation.contract);
    operation.mutationUnverified = true;
  }
  for (const file of deferredSetups) if (!enumerableHistories.some(history => history.some(r => r.file === file))) unknownProjects.add(project(file));
  for (const history of enumerableHistories) for (const r of history) if (r.activationMethod) {
    // Projection proves enumerable order only. Do not let the old singular
    // lookup ignore a descriptor contributed by another source setup method.
    for (const operation of operations) if (operation.file === r.file && operation.contract === r.contract && !operation.activationMethod) operation.mutationUnverified = true;
  }
  // Refit proxies and typed clients must never authorize a second registration
  // for the same application contract, including an otherwise valid override.
  for (const operation of operations) if (operation.registrationKind === 'AddHttpClient')
    clientContracts.push({ file: operation.file, contract: operation.contract, operation });
  for (const client of clientContracts) if (clientContracts.filter(c => project(c.file) === project(client.file) && c.contract === client.contract).length > 1 ||
      operations.some(r => r !== client.operation && project(r.file) === project(client.file) && r.contract === client.contract)) {
    unknownContracts.add(project(client.file) + ':' + client.contract);
    for (const r of operations) if (project(r.file) === project(client.file) && r.contract === client.contract) r.mutationUnverified = true;
  }
  const result = [];
  for (const operation of operations) {
    const isUnkeyedRemoveAll = operation.registrationKind === 'RemoveAll' && operation.serviceKey === null;
    const isUnkeyedReplace = operation.registrationKind === 'Replace' && operation.serviceKey === null;
    // Keyed/unkeyed mutation interactions are outside this bounded recipe.
    // Keep every affected descriptor opaque, including later registrations.
    if ((isUnkeyedRemoveAll || isUnkeyedReplace) && result.some(r => project(r.file) === project(operation.file) && r.contract === operation.contract && r.serviceKey !== null)) operation.mutationUnverified = true;
    const opaqueMutation = operation.mutationUnverified && /^(?:Replace|TryAdd|RemoveAll)/.test(operation.registrationKind);
    const sameContract = r => project(r.file) === project(operation.file) && r.contract === operation.contract && (isUnkeyedRemoveAll || (r.registrationKind === 'RemoveAll' && r.serviceKey === null) || opaqueMutation || r.serviceKey === operation.serviceKey);
    const previous = result.filter(sameContract);
    const ordered = previous.every(r => r.file === operation.file && (r.topLevel && operation.topLevel || r.enclosingScope && r.enclosingScope === operation.enclosingScope) && r.receiver === operation.receiver && r.column < operation.column && !r.uncertain && !r.bindingUnverified && !r.mutationUnverified);
    if (previous.length && (!ordered || operation.uncertain || operation.mutationUnverified || operation.bindingUnverified)) {

      for (const r of previous) r.mutationUnverified = true;
      operation.mutationUnverified = true;
    } else if (/^TryAdd/.test(operation.registrationKind) && previous.length &&
      (operation.registrationKind !== 'TryAddEnumerable' || previous.some(r => r.implementation === operation.implementation))) continue;
    else if (previous.length && !/^TryDecorate$/.test(operation.registrationKind)) {
      const removed = operation.registrationKind === 'Replace' ? previous.slice(0, 1) : previous;
      for (const item of removed) result.splice(result.indexOf(item), 1);
      // Replace removes the first descriptor, then appends the replacement.
      // Single-service resolution still selects the last descriptor.
      if (operation.registrationKind === 'Replace') for (const item of previous.slice(1)) result.splice(result.indexOf(item), 1);
      // Ordinary ordered descriptors use the last registration for a single
      // service, including a literal key. Replace retains its confidence cap.
      if (/^Add(?:Keyed)?(?:Scoped|Transient|Singleton)$/.test(operation.registrationKind) && !operation.factory && !operation.factoryAlias && previous.every(r => /^(?:Try)?Add(?:Keyed)?(?:Scoped|Transient|Singleton)$/.test(r.registrationKind) && !r.factory && !r.factoryAlias && !r.replacementSourceOnly)) operation.lastRegistrationWins = true;
      else operation.replacementSourceOnly = true;
    }
    if (operation.mutationUnverified && !operation.implementation && previous.length) operation.implementation = previous.at(-1).implementation;
    result.push(operation);
  }
  // Keep the descriptor history for IEnumerable/mediator diagnostics. Only a
  // single-service lookup may consume the reduced, ordered registration list.
  catalog.registrations = operations;
  catalog.singleServiceRegistrations = result;
  catalog.diUnverifiedProjects = [...unknownProjects];
  for (const registration of result) if (unknownProjects.has(project(registration.file)) || unknownContracts.has(project(registration.file) + ':' + registration.contract)) registration.mutationUnverified = true;
  function resolveAlias(registration, seen = new Set()) {
    if (!registration.factoryAlias) return registration.implementation;
    if (seen.has(registration) || seen.size >= 48) return null;
    const dependencies = result.filter(r => project(r.file) === project(registration.file) && !r.serviceKey && r.contract === registration.factoryAlias);
    if (dependencies.length !== 1 || dependencies[0].bindingUnverified || dependencies[0].uncertain || dependencies[0].mutationUnverified || dependencies[0].replacementSourceOnly) return null;
    return resolveAlias(dependencies[0], new Set([...seen, registration]));
  }
  for (const registration of result) if (registration.factoryAlias) {
    const implementation = resolveAlias(registration);
    if (implementation) registration.implementation = implementation;
    else registration.mutationUnverified = true;
  }

  for (const type of catalog.types) {
    const tokens = parsed.get(type.file) || [];
    const from = tokens.findIndex(t => t.start >= type.column);
    const opening = tokens.findIndex((t, index) => index >= from && t.value === '{');
    const end = opening < 0 ? -1 : close(tokens, opening);
    const body = end < 0 ? [] : tokens.slice(opening + 1, end);
    // Each semantic key is bound to the framework attribute constructor and a
    // literal independently of project-wide reference availability. Missing EF
    // metadata must not change the shape of a different constructor parameter.
    const keyed = (type.semantic ? type.semantic.keyedParameters : type.keyedParameters) || [];
    const keyedSyntax = tokens.slice(from, end).filter(t => /^FromKeyedServices(?:Attribute)?$/.test(identifier(t.value)));
    type.diKeyedParameterIsolationRequired = Boolean(type.semantic && type.semantic.status !== 'RESOLVED' && keyedSyntax.length);
    type.diConstructors = [];
    const constructor = (parameters, isPublic, simple = true) => {
      let defaultsSupported = true;
      const declarations = parts(parameters).map(p => {
        const equal = p.findIndex(t => t.value === '=');
        let declaration = equal < 0 ? p : p.slice(0, equal);
        const rawKey = keyed.find(k => k.column === p[0]?.start)?.key;
        const key = isLiteralServiceKey(rawKey) ? normalizeServiceKey(rawKey) : null;
        const attrClose = declaration[0]?.value === '[' ? close(declaration, 0) : -1;
        const attrTokens = attrClose > 0 ? declaration.slice(1, attrClose) : [];
        const attrParen = attrTokens.findIndex(t => t.value === '(');
        const isKeyedAttr = attrParen > 0 && close(attrTokens, attrParen) === attrTokens.length - 1 &&
          /^(?:global::)?(?:Microsoft\.Extensions\.DependencyInjection\.)?FromKeyedServices(?:Attribute)?$/.test(spelling(attrTokens.slice(0, attrParen))) &&
          declaration[attrClose + 1]?.value !== '[';
        const validKeyed = isKeyedAttr && key !== null && !attrTokens[0]?.value?.startsWith('@') && keyedSyntax.length === keyed.length;
        const keyedUnverified = isKeyedAttr && !validKeyed;
        if (isKeyedAttr) declaration = declaration.slice(attrClose + 1);
        if (equal >= 0) defaultsSupported &&= /^(?:null|true|false|-?\d+(?:\.\d+)?[a-zA-Z]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'|default(?:\([\w.:<>?]+\))?|[\w:]+(?:\.[\w]+)+)$/.test(spelling(p.slice(equal + 1)));
        return { type: spelling(declaration.slice(0, -1)).replace(/\?$/, ''), name: identifier(declaration.at(-1)?.value), optional: equal >= 0, serviceKey: validKeyed ? key : null, keyedUnverified };
      });
      return { public: isPublic, parameters: declarations.map(p => p.type), declarations,
        simple: simple && defaultsSupported && declarations.every(p => !/[\[\]]/.test(p.type)) && !parameters.some(t => ['ref', 'out', 'params', 'this'].includes(t.value)) };
    };
    const header = tokens.slice(from, opening);
    type.genericConstraints = {};
    if (type.typeParameters?.length) {
      for (let i = 0; i < header.length; i++) {
        if (header[i].value !== 'where') continue;
        const param = identifier(header[i + 1]?.value);
        if (!type.typeParameters.includes(param) || header[i + 2]?.value !== ':') { type.genericConstraintSyntaxUnverified = true; continue; }
        let endWhere = i + 3, d = 0;
        while (endWhere < header.length) {
          if (['<', '('].includes(header[endWhere].value)) d++;
          if (['>', ')'].includes(header[endWhere].value)) d--;
          if (d === 0 && header[endWhere].value === 'where') break;
          endWhere++;
        }
        type.genericConstraints[param] = parts(header.slice(i + 3, endWhere)).map(spelling).filter(Boolean);
        i = endWhere - 1;
      }
    }
    const declaration = header.findIndex((t, i) => t.value === 'class' && identifier(header[i + 1]?.value) === type.name);
    if (declaration >= 0 && header[declaration + 2]?.value === '(') {
      const ending = close(header, declaration + 2);
      const parameters = ending < 0 ? [] : header.slice(declaration + 3, ending);
      const primary = constructor(parameters, ending >= 0, ending >= 0);
      type.diConstructors.push(primary);
      type.diPrimaryParameters = primary.declarations;
    }
    let depth = 0;
    for (let i = 0; i < body.length; i++) {
      if (body[i].value === '{') depth++;
      if (body[i].value === '}') depth--;
      if (depth !== 0 || identifier(body[i].value) !== type.name || body[i + 1]?.value !== '(') continue;
      const ending = close(body, i + 1);
      if (ending < 0) continue;
      // A static type initializer is not an instance constructor.
      let start = i - 1;
      while (start >= 0 && ![';', '{', '}'].includes(body[start].value)) start--;
      const modifiers = body.slice(start + 1, i);
      // Inspect the adjacent declaration token: attributes may themselves
      // contain dots, named '=' arguments or object-looking expressions.
      // Such tokens cannot turn a real constructor into an implicit default.
      if (i > 0 && !['public', 'private', 'protected', 'internal', 'static', 'unsafe', 'extern', ']', ';', '}'].includes(body[i - 1].value)) continue;
      if (modifiers.some(t => t.value === 'static')) continue;
      type.diConstructors.push(constructor(body.slice(i + 2, ending), modifiers.some(t => t.value === 'public')));
    }
    const ctorKeyedCount = type.diConstructors.reduce((n, c) => n + c.declarations.filter(d => d.serviceKey || d.keyedUnverified).length, 0);
    type.diActivationUnverified = tokens.slice(from, end).some(t => /^(?:ServiceKey(?:Attribute)?|ActivatorUtilitiesConstructor(?:Attribute)?|GetRequiredKeyedService|GetKeyedService)$/.test(identifier(t.value))) ||
      header.some(t => /^FromKeyedServices(?:Attribute)?$/.test(identifier(t.value))) && type.semantic?.status !== 'RESOLVED' ||
      keyedSyntax.length !== ctorKeyedCount;
  }
  const uncertainOwners = new Set(catalog.types.filter(t => t.diActivationUnverified).map(t => project(t.file) + ':' + t.qualifiedName));
  for (const type of catalog.types) if (uncertainOwners.has(project(type.file) + ':' + type.qualifiedName)) type.diActivationUnverified = true;
  if (!hasAliases && catalog.semanticProjects) {
    for (const r of new Set([...operations, ...result])) {
      if (!r.bindingUnverified || r.uncertain || !/^(?:Try)?Add(?:Scoped|Transient|Singleton)$/.test(r.registrationKind) ||
          !r.semantic?.contract || !r.semantic?.implementation ||
          unknownProjects.has(project(r.file)) ||
          !catalog.semanticProjects.some(p => project(p.file) === project(r.file) && ['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(p.status))) continue;
      const cOpen = /^([\w.]+)<(,*)>$/.exec(r.semantic.contract);
      const iOpen = /^([\w.]+)<(,*)>$/.exec(r.semantic.implementation);
      if (!cOpen || !iOpen || cOpen[2] !== iOpen[2]) continue;
      const cDefs = catalog.types.filter(t => project(t.file) === project(r.file) && t.qualifiedName === cOpen[1] && t.kind === 'InterfaceDeclaration');
      const iDefs = catalog.types.filter(t => project(t.file) === project(r.file) && t.qualifiedName === iOpen[1] && t.kind === 'ClassDeclaration' && !t.isAbstract);
      if (cDefs.length !== 1 || iDefs.length !== 1 || cDefs[0].typeParameters?.length !== 1 || iDefs[0].typeParameters?.length !== 1 || iDefs[0].genericConstraintSyntaxUnverified) continue;
      const cDef = cDefs[0], iDef = iDefs[0], tParam = iDef.typeParameters[0];
      const directBases = (iDef.bases || []).filter(b => {
        const bHead = b.replace(/^global::/, '').replace(/<.*>$/, '');
        return bHead === cDef.qualifiedName || bHead === cDef.name;
      });
      if (directBases.length !== 1 || !new RegExp('<\\s*' + tParam + '\\s*>$').test(directBases[0])) continue;
      const iConstraints = iDef.genericConstraints?.[tParam] || [];
      const cConstraints = cDef.genericConstraints?.[cDef.typeParameters[0]] || [];
      const hasTypeConstraint = iConstraints.some(c => !['class', 'class?', 'notnull', 'new()', 'struct', 'unmanaged', 'default'].includes(c));
      if (!hasTypeConstraint && !cConstraints.length) continue;
      const supportedConstraints = iConstraints.every(raw => {
        const c = raw.replace(/^global::/, '').replace(/\?$/, '');
        if (['class', 'notnull', 'new()'].includes(c)) return true;
        if (['struct', 'unmanaged', 'default'].includes(c)) return false;
        return catalog.types.filter(ct => project(ct.file) === project(iDef.file) && (ct.qualifiedName === c || ct.name === c) && !ct.typeParameters?.length).length === 1;
      });
      if (!supportedConstraints) continue;
      r.contract = r.semantic.contract;
      r.implementation = r.semantic.implementation;
      r.bindingUnverified = false;
      r.mutationUnverified = false;
    }
  }
  const sourceContexts = sourceContextRecipes(catalog, sources, parsed, project, hasAliases, null, frameworkCalls);
  catalog.sourceScopedContexts = sourceContexts.map(r=>({file:r.file,type:r.type.qualifiedName,compositionFiles:r.compositionFiles}));
  const actionSourceContexts = sourceContextRecipes(catalog, sources, parsed, project, !actionAliasesSafe, actionSourceBindings, frameworkCalls);
  const actionUnknownContracts = new Set(unknownContracts);
  catalog.sourceContextDbSetProperties = sourceContexts.flatMap(r => r.dbSetProperties.map(name =>
    ({ file: r.type.file, type: r.type.qualifiedName, name })));
  for (const { file, name, contract, column } of unresolvedEfContracts) {
    if (!(name === 'AddDbContext' && actionSourceContexts.some(r => r.file === file &&
        r.type.qualifiedName === actionSourceBindings.get(file + ':' + column)))) actionUnknownContracts.add(project(file) + ':' + contract);
    if (name === 'AddDbContext' && sourceContexts.some(r => r.file === file && r.type.qualifiedName === contract)) continue;
    const contracts = [contract, `Microsoft.EntityFrameworkCore.DbContextOptions<${contract}>`, 'Microsoft.EntityFrameworkCore.DbContextOptions'];
    if (name === 'AddDbContextFactory') contracts.push(`Microsoft.EntityFrameworkCore.IDbContextFactory<${contract}>`);
    for (const affected of contracts) unknownContracts.add(project(file) + ':' + affected);
  }
  for (const registration of result) if (unknownContracts.has(project(registration.file) + ':' + registration.contract)) registration.mutationUnverified = true;
  const sourceConstructions = sourceRepositoryConstructions(catalog, parsed, project, hasAliases, sourceContexts);
  const sourceHosts = sourceHostProjects(catalog, sources, parsed, project, hasAliases);
  const sourceRefitClients = sourceRefitClientContracts(catalog, sources, parsed, project, hasAliases,
    cb => literalHttpConfiguration(cb, catalog) || typedMutationConfiguration(cb),
    cb => literalHandlerConfiguration(cb, catalog));
  catalog.diHttpClientHandlers = clientHandlers;
  const delegatingHandler = (name, seen = new Set()) => {
    if (seen.has(name)) return false;
    seen.add(name);
    const types = catalog.types.filter(t => t.qualifiedName === name || !name.includes('.') && t.name === name);
    if (types.length !== 1 || types[0].kind !== 'ClassDeclaration' || types[0].isAbstract || types[0].syntaxErrors || types[0].preprocessorUncertain) return false;
    return (types[0].bases || []).some(base => /^(?:System\.Net\.Http\.)?DelegatingHandler$/.test(base) &&
      !catalog.types.some(t => t.name === 'DelegatingHandler') || delegatingHandler(base, new Set(seen)));
  };
  for (const client of clientHandlers) client.typeUnverified = !delegatingHandler(client.handler);
  // Validate source order before activation marks non-constructing RemoveAll
  // operations opaque. Keep the actual descriptor references for activation checks.
  catalog.enumerableServiceRegistrations = [];
  const enumerableOperations = enumerableHistories.flat();
  const enumerableSingles = enumerableHistories.flatMap(history =>
    [...new Set(history.map(r => (normalizeServiceKey(r.serviceKey) ?? '') + '\0' + r.contract))].flatMap(bucket =>
      orderedServiceDescriptors(history.filter(r => (normalizeServiceKey(r.serviceKey) ?? '') + '\0' + r.contract === bucket)).slice(-1)));
  for (const sequence of enumerableHistories) for (const contract of new Set(sequence.map(r => r.contract))) {
    const history = sequence.filter(r => r.contract === contract);
    const first = history[0];
    if (hasAliases || !first || unknownProjects.has(project(first.file)) || unknownContracts.has(project(first.file) + ':' + contract) ||
        history.some((r, i) => r.file !== first.file || !r.topLevel || r.receiver !== first.receiver ||
          r.serviceKey != null || r.uncertain || r.bindingUnverified || r.mutationUnverified || r.factory || r.factoryAlias ||
          !/^(?:(?:Try)?Add(?:Scoped|Singleton|Transient)|RemoveAll|Replace)$/.test(r.registrationKind) ||
          i > 0 && r.column <= history[i - 1].column)) continue;
    catalog.enumerableServiceRegistrations.push({ contract, file: first.file, descriptors: orderedServiceDescriptors(history) });
  }
  // R43: the package-free MapperConfiguration/AddProfile instance recipe is
  // finite. It supplies only IMapper activation, never mapping/call effects.
  if (!hasAliases && !catalog.types.some(t => ['IMapper', 'MapperConfiguration', 'Profile'].includes(t.name) || t.methods?.some(m => ['CreateMapper', 'AddProfile'].includes(m.name)))) {
    for (const r of result) {
      if (r.contract !== 'IMapper' || r.registrationKind !== 'AddSingleton' || !r.usings?.includes('AutoMapper') ||
          !r.compositionFiles?.length || operations.filter(x => project(x.file) === project(r.file) && /(?:^|\.)IMapper$/.test(x.contract)).length !== 1) continue;
      const xml = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === project(r.file))?.[1] || '';
      if (!/<PackageReference\s+Include="AutoMapper"\s+Version="12\.0\.1"\s*\/>/.test(xml)) continue;
      const tokens = parsed.get(r.file) || [];
      if (tokens.some(t => ['if', 'switch', '#'].includes(t.value))) continue;
      const expr = sources.get(r.file).slice(r.column, r.column + r.spanLength).replace(/\s+/g, '');
      const match = /^\w+\.AddSingleton<IMapper>\(newMapperConfiguration\((\w+)=>\1\.AddProfile<([\w.]+)>\(\)\)\.CreateMapper\(\)\)$/.exec(expr);
      if (!match) continue;
      const profiles = catalog.types.filter(t => t.name === match[2] || t.qualifiedName === match[2]);
      if (profiles.length !== 1 || profiles[0].syntaxErrors || profiles[0].preprocessorUncertain || profiles[0].bases.join() !== 'Profile' || !profiles[0].usings.includes('AutoMapper')) continue;
      const p = profiles[0], pt = parsed.get(p.file) || [], start = pt.findIndex(t => t.start >= p.column);
      const opening = pt.findIndex((t, i) => i >= start && t.value === '{'), ending = close(pt, opening);
      const body = pt.slice(opening + 1, ending).map(t => t.value).join('');
      if (!new RegExp('^public' + p.name + '\\(\\)\\{(?:CreateMap<[\\w.]+,[\\w.]+>\\(\\);)+\\}$').test(body)) continue;
      const pairs = [...body.matchAll(/CreateMap<([\w.]+),([\w.]+)>\(\);/g)].map(m => [m[1],m[2]]);
      Object.assign(r, { contract: 'AutoMapper.IMapper', factory: true, factoryKnownType: true, factoryDependencies: [], sourceMapperPairs: pairs, sourceMapperProfile: p.qualifiedName, uncertain: false, bindingUnverified: false, mutationUnverified: false });
    }
  }
  applySourceMapperRecipes({ catalog, sources, semantics, parsed, project, canonical, close, parts, spelling, result, operations, frameworkCalls, unknownProjects, hasAliases });
  verifyDiActivation(catalog, { sources, semantics, project, operations, registrations: result, hasAliases, sourceContexts, sourceConstructions, sourceHosts, sourceRefitClients });
  verifyDiActivation(catalog, { sources, semantics, project, operations: enumerableOperations, registrations: enumerableSingles, hasAliases, sourceContexts, sourceConstructions, sourceHosts, sourceRefitClients, enumerablePass: true });
  catalog.diUnverifiedClientContracts = clientHandlers.filter(c => {
    const registrations = result.filter(r => project(r.file) === project(c.file) && r.contract === c.handler && r.serviceKey == null);
    return c.typeUnverified || registrations.length !== 1 || registrations[0].activationStatus !== 'RESOLVED' || registrations[0].mutationUnverified;
  }).map(c => project(c.file) + ':' + c.contract);
  let actionDescriptors = result;
  if (hasAliases && actionAliasesSafe) {
    // Only R35 may consume alias-aware activation. Require exact framework
    // bindings for every descriptor in the project and replay on private data.
    const exact = r => /^(?:AddScoped|AddTransient|AddSingleton)$/.test(r.registrationKind) &&
      !r.uncertain && !r.factory && !r.factoryAlias && r.serviceKey == null &&
      !r.replacementSourceOnly && (r.semantic?.status === 'RESOLVED' || r.semantic?.sourceBound);
    const eligible = new Set(operations.filter(exact).map(r => project(r.file)));
    for (const r of operations) if (!exact(r)) eligible.delete(project(r.file));
    const copies = new Map(operations.filter(r => eligible.has(project(r.file))).map(r =>
      [r, { ...r, bindingUnverified: false, mutationUnverified: false }]));
    const actionOperations = [...copies.values()];
    actionDescriptors = result.map(r => copies.get(r)).filter(Boolean);
    if (actionDescriptors.length) verifyDiActivation(structuredClone(catalog), {
      sources, semantics, project, operations: actionOperations, registrations: actionDescriptors,
      hasAliases: false, sourceContexts: actionSourceContexts, enumerablePass: true
    });
  }
  // R35 authorizes only action identity. Keep general sourceIdentity, calls,
  // activation and all downstream data proofs unchanged.
  for (const type of catalog.types) for (const method of type.methods || []) {
    const parameters = method.semantic?.sourceActionServiceParameters;
    if (!parameters?.length || !actionAliasesSafe || unknownProjects.has(project(type.file)) ||
        type.syntaxErrors || type.preprocessorUncertain || !method.publicAction ||
        type.methods.filter(m => m.name === method.name).length !== 1) continue;
    const localTypes = catalog.types.filter(t => project(t.file) === project(type.file) && !t.metadataOnly);
    method.sourceActionServicesProven = parameters.every(sourceName => {
      const targets = localTypes.filter(t => t.qualifiedName === sourceName);
      const target = targets.length === 1 ? targets[0] : null;
      if (!target || !['ClassDeclaration', 'InterfaceDeclaration'].includes(target.kind) ||
          target.syntaxErrors || target.preprocessorUncertain) return false;
      const name = target.qualifiedName;
      if (actionUnknownContracts.has(project(type.file) + ':' + name)) return false;
      if (actionSourceContexts.some(r => project(r.file) === project(type.file) && r.type === target)) return true;
      const descriptors = actionDescriptors.filter(r => project(r.file) === project(type.file) && r.contract === name && r.serviceKey == null);
      return descriptors.length === 1 && /^Add(?:Scoped|Transient|Singleton)$/.test(descriptors[0].registrationKind) &&
        !descriptors[0].uncertain && !descriptors[0].bindingUnverified && !descriptors[0].mutationUnverified &&
        descriptors[0].activationStatus === 'RESOLVED';
    });
    if (method.sourceActionServicesProven) {
      const ordinals = method.semantic.sourceActionServiceParameterOrdinals;
      if (ordinals?.length !== parameters.length || ordinals.some(i => !Number.isInteger(i) || i < 0 || i >= method.parameterTypes.length)) {
        method.sourceActionServicesProven = false;
        continue;
      }
      // Bind only the proven source inputs. Downstream EF/receiver rules still
      // decide whether any data link is justified; method semantics stay intact.
      method.parameterTypes = method.parameterTypes.map((name, i) => ordinals.includes(i) ? parameters[ordinals.indexOf(i)] : name);
      const inputs = new Map(ordinals.map((ordinal, i) => [method.parameterNames[ordinal], parameters[i]]));
      for (const access of method.accesses || []) {
        const input = inputs.get(access.receiver);
        if (input && access.semantic?.receiverType === input) access.receiverType = input;
      }
      for (const call of method.calls || []) {
        const input = inputs.get(call.receiver);
        if (input && call.semantic?.observedReceiver?.type === input) call.receiverType = input;
      }
    }
  }
  for (const tokens of parsed.values()) if (tokens.some((t, i) => identifier(t.value) === 'DependencyResolver' &&
      (tokens[i + 1]?.value === '=' || tokens[i + 1]?.value === '.' && identifier(tokens[i + 2]?.value) === 'SetResolver' && tokens[i + 3]?.value === '('))) catalog.customControllerActivation = true;
  for (const type of catalog.types) if (type.bases?.some(b => /(?:^|\.)IControllerActivator$/.test(b))) catalog.customControllerActivation = true;
  supplementReceiverFlow(catalog, parsed, sources);
  return catalog;
}
