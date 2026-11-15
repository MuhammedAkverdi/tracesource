// Bounded MS.DI call-site proof. Missing services may use parameter defaults;
// invalid/opaque graphs must never turn into a fallback constructor or default.
// CallSiteFactory.CreateConstructorCallSite/CreateArgumentCallSites and
// DefaultTypedHttpClientFactory (ActivatorUtilities.CreateFactory) are distinct.
import { scopedUsings } from './confidence-declaration-facts.js';
const YES = 'RESOLVED', MISSING = 'MISSING', INVALID = 'INVALID', UNKNOWN = 'UNKNOWN';
const CONDITIONAL = 'SCOPE_VALIDATION_CONDITIONAL';
// Out-of-band, read-only observations of the existing activation traversal.
// Never consulted by the resolver, descriptor replay or legacy scoring.
const activationReads = new WeakMap();
const freezeRead = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freezeRead); Object.freeze(value); }
  return value;
};
export function readDiActivationProof(registration) {
  return activationReads.get(registration) ?? null;
}
const clean = name => (name || '').replace(/^global::/, '').replace(/\?$/, '');
const generic = name => {
  const match = /^([^<]+)<(.*)>$/.exec(name);
  return match ? { head: match[1], argument: match[2] } : { head: name };
};

export function isLiteralServiceKey(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw);
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  return /^(?:@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|0[xX][0-9a-fA-F]+|[0-9]+|'(?:\\.|[^'\\])*')$/.test(s);
}

export function normalizeServiceKey(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isInteger(raw)) return String(raw);
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.startsWith('__DYNAMIC__:')) return s || null;
  if (/^(?:0[xX][0-9a-fA-F]+|[0-9]+)$/.test(s)) return String(Number.parseInt(s, /^0[xX]/.test(s) ? 16 : 10));
  if (/^@"(?:""|[^"])*"$/.test(s)) return JSON.stringify(s.slice(2, -1).replace(/""/g, '"'));
  if (/^"(?:\\.|[^"\\])*"$/.test(s)) {
    try { return JSON.stringify(JSON.parse(s)); } catch { return s; }
  }
  if (/^'(?:\\.|[^'\\])*'$/.test(s)) {
    const body = s.slice(1, -1).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(Number.parseInt(h, 16)));
    return "'" + body + "'";
  }
  return JSON.stringify(s);
}

export function verifyDiActivation(catalog, { sources, semantics, project, operations, registrations, hasAliases, sourceContexts = [], sourceConstructions = new Set(), sourceHosts = new Set(), sourceRefitClients = new Set(), enumerablePass = false }) {
  const limit = 48;
  let observations = null, resolutionFrame = null;
  const observed = (state, kind) => { if (resolutionFrame) resolutionFrame.kind = kind; return state; };
  const namespaceScopes = new Map(), globalNamespaceImports = new Map();
  // Match the existing syntax-only backend identity rule: legacy fixtures may
  // omit registration-file usings, but only one source declaration may match.
  // Semantic catalogs continue to use Roslyn's exact registration identities.
  if (!catalog.semanticProjects) {
    const identity = name => {
      const parsed = generic(clean(name));
      const matches = catalog.types.filter(t => generic(t.qualifiedName).head === parsed.head || t.name === parsed.head);
      if (matches.length !== 1) return name;
      return generic(matches[0].qualifiedName).head + (parsed.argument ? '<' + identity(parsed.argument) + '>' : '');
    };
    for (const r of new Set([...operations, ...registrations])) {
      r.contract = identity(r.contract);
      r.implementation = identity(r.implementation);
    }
  }
  const frameworkNames = new Set([
    'System.IServiceProvider', 'System.Collections.Generic.IEnumerable',
    'Microsoft.Extensions.DependencyInjection.IServiceScopeFactory',
    'Microsoft.Extensions.DependencyInjection.IServiceProviderIsService',
    'Microsoft.Extensions.DependencyInjection.IServiceProviderIsKeyedService',
    'Microsoft.Extensions.Options.IOptions', 'Microsoft.Extensions.Options.IOptionsSnapshot', 'Microsoft.Extensions.Options.IOptionsMonitor',
    'Microsoft.Extensions.Logging.ILogger', 'Microsoft.Extensions.Logging.ILoggerFactory',
    'Microsoft.Extensions.Configuration.IConfiguration',
    'Microsoft.Extensions.Hosting.IHostEnvironment', 'Microsoft.AspNetCore.Hosting.IWebHostEnvironment',
    'System.Net.Http.HttpClient', 'System.Net.Http.IHttpClientFactory', 'System.Net.Http.IHttpMessageHandlerFactory',
    'Microsoft.EntityFrameworkCore.DbContextOptions',
    'AutoMapper.IMapper', 'AutoMapper.IConfigurationProvider',
    'Microsoft.Extensions.Configuration.IConfigurationProvider',
    'System.Data.IDbConnection', 'System.Data.Common.DbConnection',
    'Microsoft.Data.SqlClient.SqlConnection', 'System.Data.SqlClient.SqlConnection',
    'Npgsql.NpgsqlConnection', 'Microsoft.Data.Sqlite.SqliteConnection',
    'System.Data.Odbc.OdbcConnection', 'System.Data.OleDb.OleDbConnection',
    'System.Net.Http.HttpMessageHandler', 'System.Net.Http.HttpClientHandler', 'System.Net.Http.SocketsHttpHandler',
    'Microsoft.Extensions.Caching.Memory.IMemoryCache', 'Microsoft.Extensions.Caching.Memory.MemoryCache',
  ]);
  const projectText = owner => [...sources].find(([file]) => file.endsWith('.csproj') && project(file) === project(owner.file))?.[1] || '';
  function nameOf(raw, owner) {
    const name = clean(raw), { head, argument } = generic(name);
    if (Object.hasOwn(owner.diSubstitutions || {}, name)) return owner.diSubstitutions[name];
    const suffix = argument ? '<' + nameOf(argument, owner) + '>' : '';
    if (argument && (argument.includes(',') || !suffix || suffix.includes('<null>'))) return null;
    const typeHead = type => generic(type?.qualifiedName || '').head;
    const ownerParts = typeHead(owner).split('.').slice(0, -1);
    const local = catalog.types.filter(t => typeHead(t) === head || t.name === head);
    const scopeKey = owner.file + ':' + owner.column;
    if (!namespaceScopes.has(scopeKey)) namespaceScopes.set(scopeKey, Number.isInteger(owner.column) && sources.has(owner.file)
      ? scopedUsings(sources.get(owner.file), owner.column).directives : null);
    const directives = namespaceScopes.get(scopeKey), projectKey = project(owner.file);
    if (!globalNamespaceImports.has(projectKey)) globalNamespaceImports.set(projectKey,
      [...sources].filter(([file]) => file.endsWith('.cs') && project(file) === projectKey)
        .flatMap(([, text]) => scopedUsings(text, text.length).directives.filter(d => d.global && !d.static).map(d => d.name)));
    const globalImports = globalNamespaceImports.get(projectKey);
    for (const ns of ownerParts.map((_, i) => ownerParts.slice(0, i + 1).join('.')).reverse().concat('')) {
      const exact = catalog.types.filter(t => typeHead(t) === (head.includes('.') || !ns ? head : ns + '.' + head));
      if (exact.length) return exact.length === 1 ? typeHead(exact[0]) + suffix : null;
      const imports = directives ? directives.filter(d => !d.static && !d.global && d.namespace === ns).map(d => d.name) : [];
      if (!ns) imports.push(...globalImports, ...(!directives ? owner.usings || [] : []));
      const imported = local.filter(t => imports.includes(typeHead(t).split('.').slice(0, -1).join('.')));
      if (imported.length) return imported.length === 1 ? typeHead(imported[0]) + suffix : null;
    }
    const primitive = { int: 'System.Int32', long: 'System.Int64', short: 'System.Int16', byte: 'System.Byte',
      bool: 'System.Boolean', string: 'System.String', object: 'System.Object', char: 'System.Char',
      double: 'System.Double', float: 'System.Single', decimal: 'System.Decimal' }[head];
    if (primitive) return primitive;
    if (head.includes('.')) return head + suffix;
    const implicit = /<ImplicitUsings>\s*(?:enable|true)\s*<\/ImplicitUsings>/.test(projectText(owner));
    const imports = new Set([...(owner.usings || []), ...(directives ? directives.filter(d => !d.static).map(d => d.name) : []), ...globalImports]);
    if (implicit) for (const ns of ['System', 'System.Collections.Generic', 'System.Net.Http', ...(/Microsoft.NET.Sdk.Web/.test(projectText(owner)) ?
      ['Microsoft.Extensions.Configuration', 'Microsoft.Extensions.DependencyInjection', 'Microsoft.Extensions.Hosting', 'Microsoft.Extensions.Logging'] : [])]) imports.add(ns);
    const framework = [...frameworkNames].filter(n => n.endsWith('.' + head) && imports.has(n.slice(0, -head.length - 1)));
    return framework.length === 1 ? framework[0] + suffix : local.length === 1 && !local[0].qualifiedName.includes('.') ? local[0].qualifiedName + suffix : null;
  }
  const frameworkCalls = (owner, names) => (semantics.calls || []).filter(c => project(c.file) === project(owner.file) &&
    c.activationRoot && c.status === 'RESOLVED' && (c.framework || catalog.hasEfBinary && !c.target?.file && c.target?.assembly === 'Microsoft.EntityFrameworkCore' &&
      c.target?.name === 'AddDbContext' && c.target?.type === 'Microsoft.Extensions.DependencyInjection.EntityFrameworkServiceCollectionExtensions') && names.includes(c.target?.name) &&
    /^(?:Microsoft\.Extensions\.|Microsoft\.AspNetCore\.|Microsoft\.EntityFrameworkCore)/.test(c.target?.type || ''));
  function contexts(owner) {
    const resolved = frameworkCalls(owner, ['AddDbContext']).flatMap(c => {
      const source = sources.get(c.file) || '';
      const offset = source.split('\n').slice(0, c.line - 1).reduce((n, line) => n + line.length + 1, 0) + c.column;
      const match = /\.AddDbContext\s*<\s*([\w.:]+)\s*>/.exec(source.slice(offset, offset + c.spanLength));
      if (!match) return [];
      const localTypes = catalog.types.filter(t => project(t.file) === project(owner.file) && (t.qualifiedName === clean(match[1]) || t.name === match[1]));
      const types = localTypes.length === 1 ? localTypes : catalog.types.filter(t => t.qualifiedName === clean(match[1]) || t.name === match[1]);
      return types.length === 1 ? types : [];
    });
    const sourceScoped = sourceContexts.filter(r => project(r.file) === project(owner.file)).map(r => r.type);
    return [...new Set([...resolved, ...sourceScoped])];
  }
  function provided(name, owner) {
    const { head, argument } = generic(name);
    const host = frameworkCalls(owner, ['CreateBuilder']).some(c => c.target?.type === 'Microsoft.AspNetCore.Builder.WebApplication') || sourceHosts.has(project(owner.file));
    const mvc = frameworkCalls(owner, ['AddControllers', 'AddMvc', 'AddControllersWithViews', 'AddRazorPages']).length > 0;
    const http = frameworkCalls(owner, ['AddHttpClient']).length > 0;
    const logging = host || mvc || http || frameworkCalls(owner, ['AddLogging']).length > 0;
    const options = logging || frameworkCalls(owner, ['AddOptions', 'Configure', 'AddDbContext']).length > 0 || sourceContexts.some(r => project(r.file) === project(owner.file));
    if (['System.IServiceProvider', 'Microsoft.Extensions.DependencyInjection.IServiceScopeFactory',
      'Microsoft.Extensions.DependencyInjection.IServiceProviderIsService', 'Microsoft.Extensions.DependencyInjection.IServiceProviderIsKeyedService'].includes(name)) return true;
    if (['Microsoft.Extensions.Options.IOptions', 'Microsoft.Extensions.Options.IOptionsSnapshot', 'Microsoft.Extensions.Options.IOptionsMonitor'].includes(head) && argument && options) return true;
    if (head === 'Microsoft.Extensions.Logging.ILogger' && argument && logging || name === 'Microsoft.Extensions.Logging.ILoggerFactory' && logging) return true;
    if (host && ['Microsoft.Extensions.Configuration.IConfiguration', 'Microsoft.Extensions.Hosting.IHostEnvironment', 'Microsoft.AspNetCore.Hosting.IWebHostEnvironment'].includes(name)) return true;
    if (http && ['System.Net.Http.HttpClient', 'System.Net.Http.IHttpClientFactory', 'System.Net.Http.IHttpMessageHandlerFactory'].includes(name)) return true;
    if (head === 'Microsoft.EntityFrameworkCore.DbContextOptions') return argument ? contexts(owner).some(t => t.qualifiedName === argument) : contexts(owner).length === 1;
    return false;
  }
  const safe = r => !r.uncertain && !r.bindingUnverified && !r.mutationUnverified;
  const singletonPath = path => path.some(r => /Singleton$/.test(r.registrationKind || '') || r.lifetime === 'Singleton');
  const scopeFailure = owner => {
    const configurations = (semantics.calls || []).filter(c => project(c.file) === project(owner.file) && c.scopeValidation !== null && c.scopeValidation !== undefined);
    return configurations.length === 1 && configurations[0].activationRoot && configurations[0].scopeValidation.length === 1 && configurations[0].scopeValidation[0] === 'TRUE' ? INVALID : CONDITIONAL;
  };
  function descriptors(name, owner) {
    const history = operations.filter(r => project(r.file) === project(owner.file) && !r.serviceKey && r.contract === name);
    return orderedServiceDescriptors(history);
  }
  function resolve(name, owner, path, root = owner, serviceKey = null, input = null) {
    const parent = resolutionFrame;
    const frame = { name, ownerFile: owner.file, ownerLine: owner.line ?? null, ownerType: owner.qualifiedName ?? null,
      rootFile: root.file, rootLine: root.line ?? null, serviceKey: normalizeServiceKey(serviceKey), input, kind: 'DESCRIPTOR', children: [] };
    resolutionFrame = frame;
    try {
      const state = resolveExisting(name, owner, path, root, serviceKey);
      frame.state = state;
      if (parent) parent.children.push(frame); else observations?.push(frame);
      return state;
    } finally { resolutionFrame = parent; }
  }
  function resolveExisting(name, owner, path, root = owner, serviceKey = null) {
    if (!name || hasAliases || path.length >= limit) return UNKNOWN;
    const key = normalizeServiceKey(serviceKey);
    let candidates = registrations.filter(r => project(r.file) === project(root.file) && normalizeServiceKey(r.serviceKey) === key && r.contract === name);
    const requested = generic(name);
    if (!candidates.length && requested.argument) candidates = registrations.filter(r => project(r.file) === project(root.file) && normalizeServiceKey(r.serviceKey) === key &&
      generic(r.contract).head === requested.head && generic(r.contract).argument === '').map(r => ({ ...r, contract: name, implementation: generic(r.implementation).head + '<' + requested.argument + '>' }));
    if (candidates.length) return candidates.length === 1 ? registration(candidates[0], path) : UNKNOWN;
    if (key !== null) return MISSING;
    if (sourceRefitClients.has(project(root.file) + ':' + name) &&
        !operations.some(r => project(r.file) === project(root.file) && r.contract === name && ['RemoveAll', 'Replace'].includes(r.registrationKind))) {
      const handlers = (catalog.diHttpClientHandlers || []).filter(c => project(c.file) === project(root.file) && c.contract === name);
      return observed(handlers.every(c => !c.typeUnverified && resolve(c.handler, c, [...path, c], root) === YES) ? YES : UNKNOWN, 'SOURCE_REFIT');
    }
    if (sourceContexts.some(r => project(r.file) === project(root.file) && r.type.qualifiedName === name)) return observed(singletonPath(path) ? scopeFailure(root) : YES, 'SOURCE_CONTEXT');
    const { head, argument } = generic(name);
    if (head === 'System.Collections.Generic.IEnumerable' && argument) {
      const states = descriptors(argument, root).map(r => registration(r, path));
      return states.includes(INVALID) ? INVALID : states.includes(UNKNOWN) ? UNKNOWN : states.includes(CONDITIONAL) ? CONDITIONAL : YES;
    }
    const context = contexts(root).filter(t => t.qualifiedName === name);
    if (context.length) {
      const state = context.length === 1 ? activation(context[0], path, false, root) : UNKNOWN;
      return observed(state === YES && singletonPath(path) ? scopeFailure(root) : state, 'FRAMEWORK_CONTEXT');
    }
    // Built-in implementations are opaque to the source catalog. An explicit
    // override of one of their internal services invalidates the stock recipe;
    // do not let IOptions<T>/ILogger<T> hide an unactivatable options factory or
    // logger provider. Directly requested source overrides were resolved above.
    const families = head.startsWith('Microsoft.Extensions.Options.') ? ['Microsoft.Extensions.Options.'] :
      head.startsWith('Microsoft.Extensions.Logging.') || head.startsWith('System.Net.Http.') || head.startsWith('Microsoft.EntityFrameworkCore.') ?
        ['Microsoft.Extensions.Options.', 'Microsoft.Extensions.Logging.', 'System.Net.Http.'] : [];
    if (families.length && operations.some(r => project(r.file) === project(root.file) && families.some(prefix => r.contract?.startsWith(prefix)))) return UNKNOWN;
    if (!provided(name, root)) return MISSING;
    return observed(singletonPath(path) && (head === 'Microsoft.Extensions.Options.IOptionsSnapshot' || head === 'Microsoft.EntityFrameworkCore.DbContextOptions') ? scopeFailure(root) : YES, 'FRAMEWORK_PROVIDED');
  }
  function isolatedKeyedParameter(type, p, path = [], root = type) {
    const constructors = type.diConstructors || [];
    const ctor = constructors.length === 1 && constructors[0].public && constructors[0].simple ? constructors[0] : null;
    if (type.diActivationUnverified || !ctor || p.keyedUnverified || !p.serviceKey) return false;
    const name = nameOf(p.type, type), key = normalizeServiceKey(p.serviceKey);
    const history = operations.filter(r => project(r.file) === project(root.file) && r.contract === name && normalizeServiceKey(r.serviceKey) === key);
    return history.length === 1 && resolve(name, type, path, root, key) === YES;
  }
  function isolatedKeyedInputs(type, path = [], root = type) {
    const constructors = type.diConstructors || [];
    const ctor = constructors.length === 1 && constructors[0].public && constructors[0].simple ? constructors[0] : null;
    const keyed = ctor?.declarations.filter(p => p.serviceKey || p.keyedUnverified) || [];
    return !type.diActivationUnverified && keyed.length > 0 && keyed.every(p => isolatedKeyedParameter(type, p, path, root));
  }
  function activation(type, path, client = false, root = type) {
    if (path.length >= limit) return UNKNOWN;
    if (path.includes(type)) return INVALID;
    if (type.kind !== 'ClassDeclaration' || type.isAbstract || type.syntaxErrors || type.preprocessorUncertain || type.diActivationUnverified ||
      catalog.preprocessorUncertainFiles?.includes(type.file) || type.diConstraintUnverified ||
      type.semantic && !type.semantic.constructionSafe && !sourceConstructions.has(type.diDefinition || type) ||
      catalog.types.filter(t => t.qualifiedName === (type.diDefinition || type).qualifiedName).length !== 1) return UNKNOWN;
    const constructors = type.diConstructors.length ? type.diConstructors.filter(c => c.public) : [{ public: true, simple: true, parameters: [], declarations: [] }];
    if (!constructors.length) return INVALID;
    if (constructors.some(c => !c.simple)) return UNKNOWN;
    const next = [...path, type];
    if (type.diKeyedParameterIsolationRequired && !isolatedKeyedInputs(type, next, root)) return UNKNOWN;
    let choices = constructors.map(c => ({ ...c, names: c.parameters.map(p => nameOf(p, type)) }));
    // Typed clients use CreateFactory(TClient, [typeof(HttpClient)]). Unlike
    // normal DI, two constructors accepting that supplied argument are opaque.
    if (client) {
      choices = choices.filter(c => c.names.includes('System.Net.Http.HttpClient'));
      if (choices.length !== 1) return INVALID;
    }
    const eligible = [];
    for (const c of choices.sort((a, b) => b.parameters.length - a.parameters.length)) {
      let supplied = false;
      const states = c.names.map((name, i) => {
        if (client && !supplied && name === 'System.Net.Http.HttpClient') { supplied = true; return YES; }
        if (c.declarations[i]?.keyedUnverified) return UNKNOWN;
        const state = resolve(name, type, next, root, c.declarations[i]?.serviceKey || null,
          { parameterOrdinal: i, constructor: c.parameters.join(',') });
        return state === MISSING && c.declarations[i]?.optional ? YES : state;
      });
      // A registered but invalid graph throws while building call-sites; it
      // cannot be discarded like an absent service, even on a shorter ctor.
      if (states.includes(INVALID)) return INVALID;
      if (states.includes(UNKNOWN)) return UNKNOWN;
      if (states.every(s => s === YES || s === CONDITIONAL)) eligible.push({ ...c, scopeConditional: states.includes(CONDITIONAL) });
    }
    if (!eligible.length) return INVALID;
    const best = eligible[0];
    // CallSiteFactory uses HashSet<Type>.Contains, not a strict superset or
    // parameter-order comparison. Equal sets (including permutations) pass.
    if (!eligible.every(c => c.names.every(n => best.names.includes(n)))) return INVALID;
    return best.scopeConditional ? CONDITIONAL : YES;
  }
  const closedTypes = new Map();
  function targetsFor(name) {
    const exact = catalog.types.filter(t => t.qualifiedName === name);
    if (exact.length) return exact;
    if (closedTypes.has(name)) return closedTypes.get(name);
    const requested = generic(name || '');
    if (requested.argument === undefined || requested.argument.includes(',')) return [];
    const parameter = t => generic(t.qualifiedName).argument || (t.typeParameters?.length === 1 ? t.typeParameters[0] : '');
    const definitions = catalog.types.filter(t => generic(t.qualifiedName).head === requested.head && /^[A-Za-z_]\w*$/.test(parameter(t)));
    const constraintFailed = t => {
      if (!requested.argument) return false;
      const argMatches = catalog.types.filter(a => a.qualifiedName === requested.argument && a.kind === 'ClassDeclaration' && !a.isAbstract && !a.typeParameters?.length);
      if (t.semantic?.genericReferenceParameters?.length > 0 && argMatches.length !== 1) return true;
      const constraints = t.genericConstraints?.[parameter(t)] || [];
      if (!constraints.length) return false;
      if (argMatches.length !== 1) return true;
      const arg = argMatches[0];
      for (const raw of constraints) {
        const c = clean(raw);
        if (c === 'class' || c === 'notnull') continue;
        if (c === 'struct' || c === 'unmanaged' || c === 'default') return true;
        if (c === 'new()') {
          if (arg.diConstructors?.length && !arg.diConstructors.some(ctor => ctor.public && ctor.simple && ctor.parameters.length === 0)) return true;
          continue;
        }
        const cMatches = catalog.types.filter(ct => project(ct.file) === project(t.file) && (ct.qualifiedName === c || ct.name === c) && !ct.typeParameters?.length);
        if (cMatches.length !== 1) return true;
        const targetConstraint = cMatches[0];
        const hasBase = (cur, seen = new Set()) => {
          if (!cur || seen.has(cur)) return false;
          seen.add(cur);
          if (cur === targetConstraint || cur.qualifiedName === targetConstraint.qualifiedName) return true;
          return (cur.bases || []).some(b => {
            const bHead = generic(clean(b)).head;
            const next = catalog.types.filter(nt => project(nt.file) === project(cur.file) && (generic(nt.qualifiedName).head === bHead || nt.name === bHead));
            return next.length === 1 && hasBase(next[0], seen);
          });
        };
        if (!hasBase(arg)) return true;
      }
      return false;
    };
    const closed = definitions.map(t => ({ ...t, qualifiedName: name, diDefinition: t,
      diConstraintUnverified: Boolean(t.genericConstraintSyntaxUnverified) || constraintFailed(t),
      diSubstitutions: requested.argument ? { [parameter(t)]: requested.argument } : {} }));
    closedTypes.set(name, closed);
    return closed;
  }
  function registration(r, path = []) {
    if (!safe(r) || r.replacementSourceOnly || catalog.diUnverifiedProjects.includes(project(r.file))) return UNKNOWN;
    if (path.includes(r)) return INVALID;
    const next = [...path, r];
    const handlers = (catalog.diHttpClientHandlers || []).filter(c => project(c.file) === project(r.file) && c.contract === r.contract);
    if (!handlers.every(c => !c.typeUnverified && resolve(c.handler, c, next, r) === YES)) return UNKNOWN;
    const scopedInSingleton = (/Scoped$/.test(r.registrationKind || '') || r.lifetime === 'Scoped') && singletonPath(path);
    if (r.factoryAlias) {
      const state = resolve(r.factoryAlias, r, next);
      return state === YES && scopedInSingleton ? scopeFailure(r) : state;
    }
    if (r.factory) {
      let depConditional = false;
      for (const rawDep of r.factoryDependencies || []) {
        const depName = nameOf(rawDep, r) || rawDep;
        const depState = resolve(depName, r, next, r, null, { factoryDependency: rawDep });
        if (depState === INVALID || depState === MISSING) return INVALID;
        if (depState === UNKNOWN) return UNKNOWN;
        if (depState === CONDITIONAL) depConditional = true;
      }
      if (r.factoryKnownType) {
        const state = depConditional ? CONDITIONAL : YES;
        return state === YES && scopedInSingleton ? scopeFailure(r) : state;
      }
      const targets = targetsFor(r.implementation);
      if (targets.length !== 1) return UNKNOWN;
      const target = targets[0];
      if (target.kind !== 'ClassDeclaration' || target.isAbstract || target.syntaxErrors || target.preprocessorUncertain ||
          target.diActivationUnverified || catalog.preprocessorUncertainFiles?.includes(target.file) || target.diConstraintUnverified ||
          (target.semantic && !target.semantic.constructionSafe && !sourceConstructions.has(target.diDefinition || target))) return UNKNOWN;
      const ctors = target.diConstructors?.length ? target.diConstructors.filter(c => c.public) : [{ public: true, simple: true, parameters: [], declarations: [] }];
      const argCount = r.factoryArgCount ?? 0;
      if (!ctors.some(c => c.simple && c.declarations.filter(d => !d.optional).length <= argCount && argCount <= c.declarations.length)) return UNKNOWN;
      const state = depConditional ? CONDITIONAL : YES;
      return state === YES && scopedInSingleton ? scopeFailure(r) : state;
    }
    const targets = targetsFor(r.implementation);
    if (targets.length !== 1) return UNKNOWN;
    const state = activation(targets[0], next, r.registrationKind === 'AddHttpClient', r);
    return state === YES && scopedInSingleton ? scopeFailure(r) : state;
  }
  // Compute before applying caps so registration traversal order cannot alter
  // which constructors are eligible. Descriptor history is checked as well.
  const states = new Map([...new Set([...registrations, ...operations])].map(r => {
    observations = [];
    const state = registration(r);
    if (!enumerablePass) activationReads.set(r, freezeRead({ state, resolutions: observations }));
    observations = null;
    return [r, state];
  }));
  for (const [r, state] of states) {
    r.activationStatus = state;
    if (state === CONDITIONAL) r.scopeValidationConditional = true;
    if (state !== YES) r.mutationUnverified = true;
  }
  // R31b: in a project with missing references, isolate an unverified keyed
  // input to its own parameter/contract instead of poisoning the whole owner.
  if (!enumerablePass) {
    for (const type of catalog.types.filter(t => t.diKeyedParameterIsolationRequired)) {
      for (const ctor of type.diConstructors || []) {
        for (const p of ctor.declarations || []) {
          if ((p.serviceKey || p.keyedUnverified) && !isolatedKeyedParameter(type, p, [type], type)) {
            p.keyedIsolationUnverified = true;
          }
        }
      }
    }
  }
  // Primary constructor parameters are captured inputs rather than fields in
  // Roslyn. Publish only exact, semantically resolved contracts for flow proof.
  for (const type of catalog.types) if (type.semantic?.status === 'RESOLVED' && type.diPrimaryParameters) {
    for (const parameter of type.diPrimaryParameters) {
      const name = nameOf(parameter.type, type);
      if (name) (type.fields ||= {})[parameter.name] = name;
    }
  }
}
// Shared ordered descriptor replay for activation and bounded IEnumerable selection.
export function orderedServiceDescriptors(history) {
  let active = [];
  for (const r of history) {
    if (r.registrationKind === 'RemoveAll') active = [];
    else if (/^TryAdd/.test(r.registrationKind) && active.length &&
        (r.registrationKind !== 'TryAddEnumerable' || active.some(p => p.implementation === r.implementation))) continue;
    else {
      if (r.registrationKind === 'Replace') active.shift();
      active.push(r);
    }
  }
  return active;
}
