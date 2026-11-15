import { posix } from 'node:path';

// Resolve only literal, fully present source project references. An absent or
// conditional edge never supplies a package identity to a consuming project.
export function sourcePackageKnown(catalog, sources, project, file, family, versions, seen = new Set(), context = null) {
  const entry = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === project(file));
  if (!entry || seen.has(entry[0])) return false;
  const semantic = context || catalog.semanticProjects?.find(p => p.file === entry[0]);
  const xml = (semantic?.evaluatedXml || entry[1]).replace(/<!--[\s\S]*?-->/g, '');
  if (/\bCondition\s*=|<(?:Import|Choose|Reference)\b/.test(xml) || catalog.semanticProjects && !['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(semantic?.status)) return false;
  const publicXml = xml.replace(/<PackageReference\b[^>]*\bPrivateAssets\s*=\s*["']all["'][\s\S]*?(?:\/>|<\/PackageReference>)/gi, '');
  if (hasLiteralDiPackage(publicXml, family, versions)) return true;
  const next = new Set([...seen, entry[0]]);
  return [...xml.matchAll(/<ProjectReference\s+Include="([^"]+)"\s*\/>/g)].some(m => {
    const path = posix.normalize(posix.join(posix.dirname(entry[0]), m[1].replaceAll('\\', '/')));
    const dependency = semantic?.projectReferences?.find(p => p.file === path);
    return sources.has(path) && sourcePackageKnown(catalog, sources, project, path, family, versions, next, dependency);
  });
}

// Bounded EF 6-9 source recipes supply scoped context/options activation when
// package metadata is absent. Provider setup must be literal and unconditional.
export const SOURCE_EF_DI_VERSIONS = /^[6-9]\.\d+\.\d+$/;
const KNOWN_SOURCE_PACKAGES = [
  'Microsoft.EntityFrameworkCore', 'Dapper', 'Refit', 'Microsoft.Data.SqlClient', 'System.Data.SqlClient',
  'Npgsql', 'MediatR', 'FluentValidation', 'AutoMapper', 'Asp.Versioning', 'Serilog', 'Newtonsoft.Json', 'Polly',
  'StackExchange.Redis', 'Swashbuckle.AspNetCore', 'Microsoft.AspNetCore', 'Microsoft.Extensions'
];
export function hasOnlyKnownPackages(csproj) {
  const refs = [...csproj.matchAll(/<PackageReference\s+Include="([^"]+)"/g)].map(m => m[1].trim());
  return refs.every(p => p.length > 0 && KNOWN_SOURCE_PACKAGES.some(k => p.toLowerCase() === k.toLowerCase() || p.toLowerCase().startsWith(k.toLowerCase() + '.')));
}

export function hasLiteralDiPackage(csproj, family, versions) {
  const text = csproj.replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  let found = false;
  for (const [, closing, name, attributes, selfClosing] of text.matchAll(/<(\/?)([\w:.-]+)\b([^<>]*?)(\/?)>/g)) {
    if (closing) { if (stack.pop()?.name !== name) return false; continue; }
    const values = Object.fromEntries([...attributes.matchAll(/(\w+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1], m[3]]));
    const conditional = Object.hasOwn(values, 'Condition') || stack.some(t => t.conditional);
    if (name === 'PackageReference' && !conditional && family.test(values.Include || '') && versions.test(values.Version || '')) found = true;
    if (!selfClosing) stack.push({ name, conditional });
  }
  return stack.length === 0 && found;
}

// Only a provider call with a literal string or the same host's configuration
// lookup has a bounded effect. Never accept a captured services callback.
export function sourceEfConfiguration(text, receiver) {
  // Preserve the single-call block form; arbitrary callback statements are
  // still rejected by the exact provider expressions below.
  text = text.replace(/^([A-Za-z_]\w*)=>\{(.*);\}$/, '$1=>$2');
  const literal = /^([A-Za-z_]\w*)=>\1\.Use(InMemoryDatabase|SqlServer|Sqlite|Npgsql)\("(?:\\.|[^"\\])*"\)$/.exec(text);
  if (literal) return literal[2];
  const configured = /^([A-Za-z_]\w*)=>\1\.Use(InMemoryDatabase|SqlServer|Sqlite|Npgsql)\(([A-Za-z_]\w*)\.Configuration(?:\.GetConnectionString\("(?:\\.|[^"\\])*"\)|\["(?:\\.|[^"\\])*"\])\)$/.exec(text);
  return configured && configured[1] !== configured[3] && receiver === configured[3] + '.Services' ? configured[2] : null;
}

export function sourceHostProjects(catalog, sources, parsed, project, hasAliases) {
  const hosts = new Set();
  if (hasAliases || catalog.types.some(t =>
    ['WebApplication', 'IConfiguration', 'ILogger', 'ILoggerFactory', 'IOptions', 'IOptionsSnapshot', 'IOptionsMonitor', 'IHostEnvironment', 'IWebHostEnvironment'].includes(t.name) ||
    t.methods?.some(m => m.name === 'CreateBuilder'))) return hosts;
  for (const [file, tokens] of parsed) {
    const proj = project(file);
    const csproj = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === proj)?.[1] || '';
    if (!/Sdk="Microsoft\.NET\.Sdk\.Web"/.test(csproj) || !hasOnlyKnownPackages(csproj) ||
        sources.get(file).includes('#') || catalog.preprocessorUncertainFiles?.includes(file)) continue;
    const semProj = (catalog.semanticProjects || []).find(p => project(p.file) === proj);
    if (semProj && !['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(semProj.status)) continue;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].value === '{') depth++;
      if (tokens[i].value === '}') depth--;
      if (depth === 0 && ['var', 'WebApplicationBuilder'].includes(tokens[i].value) &&
          /^(?:var|WebApplicationBuilder)\w+=WebApplication\.CreateBuilder\((?:args)?\);/.test(tokens.slice(i, i + 10).map(t => t.value).join(''))) {
        hosts.add(proj);
        break;
      }
    }
  }
  return hosts;
}

export function sourceRefitClientContracts(catalog, sources, parsed, project, hasAliases, isValidConfig, isValidPrimaryHandler) {
  const contracts = new Set();
  if (hasAliases || catalog.types.some(t =>
    ['Uri', 'TimeSpan', 'HttpClient', 'WebApplication'].includes(t.name) ||
    t.methods?.some(m => ['AddRefitClient', 'ConfigureHttpClient', 'CreateBuilder'].includes(m.name)))) return contracts;
  const entries = [];
  for (const [file, tokens] of parsed) {
    const proj = project(file);
    const csproj = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === proj)?.[1] || '';
    if (!/<PackageReference\s+Include="Refit\.HttpClientFactory"\s+Version="[78]\.\d+\.\d+"/.test(csproj) ||
        !hasOnlyKnownPackages(csproj) || sources.get(file).includes('#') || catalog.preprocessorUncertainFiles?.includes(file)) continue;
    const text = tokens.map(t => t.value).join('');
    const builder = /var(\w+)=WebApplication\.CreateBuilder\((?:args)?\);/.exec(text)?.[1];
    if (!builder || !text.includes('usingRefit;') ||
        tokens.filter((t, i) => t.value === builder && tokens[i + 1]?.value === '=').length !== 1) continue;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].value === '{') depth++;
      if (tokens[i].value === '}') depth--;
      if (depth || tokens[i].value !== builder || ![';', undefined].includes(tokens[i - 1]?.value)) continue;
      const head = tokens.slice(i, i + 20).map(t => t.value).join('');
      const match = new RegExp('^' + builder + '\\.Services\\.AddRefitClient<([\\w.:]+)>\\(\\)').exec(head);
      if (!match) continue;
      const registrationEnd = tokens.findIndex((t, k) => k >= i && t.value === ')');
      let chainEnd = registrationEnd, chainValid = true;
      while (tokens[chainEnd + 1]?.value === '.' && ['ConfigureHttpClient', 'ConfigurePrimaryHttpMessageHandler', 'AddHttpMessageHandler'].includes(tokens[chainEnd + 2]?.value)) {
        const mName = tokens[chainEnd + 2].value;
        if (mName === 'AddHttpMessageHandler') {
          if (catalog.types.some(t => t.methods?.some(m => m.name === 'AddHttpMessageHandler')) || tokens[chainEnd + 3]?.value !== '<') { chainValid = false; break; }
          const gClose = tokens.findIndex((t, k) => k > chainEnd + 3 && t.value === '>');
          if (gClose < 0 || !/^[\w.:]+$/.test(tokens.slice(chainEnd + 4, gClose).map(t => t.value).join('')) ||
              tokens[gClose + 1]?.value !== '(' || tokens[gClose + 2]?.value !== ')') { chainValid = false; break; }
          chainEnd = gClose + 2;
          continue;
        }
        const configIdx = chainEnd + 2;
        if (tokens[configIdx + 1]?.value !== '(') { chainValid = false; break; }
        let pDepth = 0, closeIdx = -1;
        for (let k = configIdx + 1; k < tokens.length; k++) {
          if (tokens[k].value === '(') pDepth++;
          if (tokens[k].value === ')' && --pDepth === 0) { closeIdx = k; break; }
        }
        if (closeIdx < 0) { chainValid = false; break; }
        const callbackTokens = tokens.slice(configIdx + 2, closeIdx);
        if (mName === 'ConfigureHttpClient' && isValidConfig && !isValidConfig(callbackTokens)) { chainValid = false; break; }
        if (mName === 'ConfigurePrimaryHttpMessageHandler' && (!isValidPrimaryHandler || !isValidPrimaryHandler(callbackTokens) ||
            catalog.types.some(t => t.methods?.some(m => m.name === 'ConfigurePrimaryHttpMessageHandler')))) { chainValid = false; break; }
        chainEnd = closeIdx;
      }
      if (!chainValid || tokens[chainEnd + 1]?.value !== ';') continue;
      const targets = catalog.types.filter(t => project(t.file) === proj && t.kind === 'InterfaceDeclaration' &&
        (t.qualifiedName === match[1] || t.name === match[1]));
      if (targets.length !== 1) continue;
      entries.push({ proj, file, contract: targets[0].qualifiedName });
    }
  }
  for (const e of entries) {
    // Another client's conditional/unsupported setup cannot invalidate this
    // contract. Count every occurrence of this contract, including conditional
    // calls excluded from entries, so duplicate proxy registration fails closed.
    let totalRefitCalls = 0;
    for (const [file, tk] of parsed) if (project(file) === e.proj) {
      for (let i = 0; i < tk.length; i++) if (tk[i].value === 'AddRefitClient' && tk[i + 1]?.value === '<') {
        const end = tk.findIndex((v, k) => k > i + 1 && v.value === '>');
        const name = tk.slice(i + 2, end).map(v => v.value).join('').replace(/^global::/, '');
        if (name === e.contract || name === e.contract.split('.').at(-1)) totalRefitCalls++;
      }
    }
    if (totalRefitCalls === 1 && entries.filter(o => o.proj === e.proj && o.contract === e.contract).length === 1) {
      contracts.add(e.proj + ':' + e.contract);
    }
  }
  return contracts;
}

export function sourceContextRecipes(catalog, sources, parsed, project, hasAliases, sourceBindings = null, sourceSetups = []) {
  if (hasAliases || catalog.types.some(t =>
    ['DbContext', 'DbContextOptions', 'DbSet', 'WebApplication'].includes(t.name) || t.methods?.some(m => ['AddDbContext', 'UseSqlServer', 'CreateBuilder', 'GetConnectionString'].includes(m.name)))) return [];
  const result = [];
  const visibleProjects = file => {
    const visible = new Set([project(file)]);
    const visit = context => {
      for (const reference of context?.projectReferences || []) {
        if (!['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(reference.status) || !reference.evaluatedXml || visible.has(project(reference.file))) continue;
        visible.add(project(reference.file)); visit(reference);
      }
    };
    const context = catalog.semanticProjects?.find(p => project(p.file) === project(file));
    if (['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(context?.status)) visit(context);
    return visible;
  };
  const stockHierarchy = (type, seen = new Set(), requireModel = false, visible = visibleProjects(type.file)) => {
    if (seen.has(type) || !type.sourceContextConstruction || type.syntaxErrors || type.preprocessorUncertain ||
        sources.get(type.file)?.includes('#') || !type.usings?.includes('Microsoft.EntityFrameworkCore')) return false;
    const options=type.diConstructors?.[0]?.parameters?.[0]?.replace(/^global::/, '');
    const optionType=/^(?:Microsoft\.EntityFrameworkCore\.)?DbContextOptions<(.+)>$/.exec(options || '');
    if (optionType ? ![type.name,type.qualifiedName].includes(optionType[1]) : !type.isAbstract || !['DbContextOptions','Microsoft.EntityFrameworkCore.DbContextOptions'].includes(options)) return false;
    const base = type.bases?.[0]?.replace(/^global::/, '');
    const modeled=type.methods?.some(m=>m.name==='OnModelCreating');
    if (['DbContext', 'Microsoft.EntityFrameworkCore.DbContext'].includes(base)) return !requireModel || modeled;
    const parents = catalog.types.filter(t => t.kind === 'ClassDeclaration' && visible.has(project(t.file)) &&
      (t.qualifiedName === base || !base?.includes('.') && t.name === base &&
        (t.qualifiedName.slice(0, -t.name.length) === type.qualifiedName.slice(0, -type.name.length) || type.usings?.includes(t.qualifiedName.slice(0, -t.name.length - 1)))));
    return parents.length === 1 && stockHierarchy(parents[0], new Set([...seen, type]), requireModel && !modeled, visible);
  };
  for (const [file, tokens] of parsed) {
    // An EF reference does not prove that Program.cs invocations were bound:
    // an unrestored provider/client can still erase their semantic targets.
    // Keep the source recipe available with verified EF metadata, but retain
    // the block for rejected/cache-only metadata with no loaded core reference.
    if (catalog.hasEfBinary && !(catalog.semanticProjects || []).some(p =>
      project(p.file) === project(file) && p.references?.includes('Microsoft.EntityFrameworkCore'))) continue;
    const csproj = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === project(file))?.[1] || '';
    if (!sourcePackageKnown(catalog, sources, project, file, /^(?:Microsoft\.EntityFrameworkCore\.(?:SqlServer|Sqlite|InMemory)|Npgsql\.EntityFrameworkCore\.PostgreSQL)$/, SOURCE_EF_DI_VERSIONS) ||
        sources.get(file).includes('#') || catalog.preprocessorUncertainFiles?.includes(file)) continue;
    const text = tokens.map(t => t.value).join('');
    const sharedSetups = sourceSetups.filter(c => c.file === file && c.name === 'AddDbContext' && c.compositionFiles?.length);
    const hostBuilder = /var(\w+)=WebApplication\.CreateBuilder\(args\);/.exec(text)?.[1];
    const builder = hostBuilder || (sharedSetups.length ? 'services' : null);
    if (!builder || !text.includes('usingMicrosoft.EntityFrameworkCore;') ||
        hostBuilder && tokens.filter((t, i) => t.value === builder && tokens[i + 1]?.value === '=').length !== 1) continue;
    // Limit registration to unconditional top-level statements. Braces in
    // earlier declarations/branches cannot turn a nested recipe into a root.
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].value === '{') depth++;
      if (tokens[i].value === '}') depth--;
      const setup = sharedSetups.find(c => c.column === tokens[i].start);
      if (!setup && depth || tokens[i].value !== builder || !setup && ![';', undefined].includes(tokens[i - 1]?.value)) continue;
      const tail = tokens.slice(i).map(t => t.value).join('');
      const recipe = new RegExp('^' + builder + (setup ? '' : '\\.Services') + '\\.AddDbContext<((?:global::)?[\\w.]+)>\\(').exec(tail);
      if (!recipe) continue;
      const opening = tokens.findIndex((t, index) => index >= i && t.value === '(');
      let nesting = 1, ending = opening + 1;
      for (; ending < tokens.length && nesting; ending++) {
        if (tokens[ending].value === '(') nesting++;
        if (tokens[ending].value === ')') nesting--;
      }
      if (nesting || tokens[ending]?.value !== ';') continue;
      const configuration = tokens.slice(opening + 1, ending - 1).map(t => t.value).join('');
      const method = sourceEfConfiguration(configuration, setup ? builder : builder + '.Services');
      if (!method) continue;
      const provider = method === 'InMemoryDatabase' ? 'InMemory' : method;
      const providerPackage = provider === 'Npgsql' ? /^Npgsql\.EntityFrameworkCore\.PostgreSQL$/ : new RegExp('^Microsoft\\.EntityFrameworkCore\\.' + provider + '$');
      if (!sourcePackageKnown(catalog, sources, project, file, providerPackage, SOURCE_EF_DI_VERSIONS) ||
          catalog.types.some(t => t.methods?.some(m => m.name === 'Use' + method))) continue;
      const boundName = sourceBindings?.get(file + ':' + tokens[i].start);
      const matches = t => sourceBindings ? t.qualifiedName === boundName : t.qualifiedName === recipe[1] || t.name === recipe[1];
      const localTargets = catalog.types.filter(t => project(t.file) === project(file) && matches(t));
      const targets = sourceBindings ? localTargets : localTargets.length === 1 ? localTargets : catalog.types.filter(matches);
      if (targets.length !== 1) continue;
      const type = targets[0], contextSource = sources.get(type.file) || '';
      const contextTokens = parsed.get(type.file) || [], body = contextTokens.map(t => t.value).join('');
      // Loaded EF metadata qualifies the stock base name even when the
      // provider call is unbound; the same constructor/body checks still apply.
      if (type.kind !== 'ClassDeclaration' || type.isAbstract || type.syntaxErrors || type.preprocessorUncertain || contextSource.includes('#') ||
          !type.usings?.includes('Microsoft.EntityFrameworkCore') || type.bases?.length !== 1 ||
          !['DbContext', 'Microsoft.EntityFrameworkCore.DbContext'].includes(type.bases[0]) && !stockHierarchy(type,new Set(),true)) continue;
      const constructor = new RegExp('public' + type.name + '\\(DbContextOptions<' + type.name + '>(\\w+)\\):base\\(\\1\\)\\{\\}');
      if ((!constructor.test(body) && !stockHierarchy(type,new Set(),true)) || type.diConstructors.length !== 1 || !type.diConstructors[0].simple ||
          /(?:\bclass|\bstruct|\binterface)\s+(?:DbContext|DbContextOptions)\b/.test(contextSource)) continue;
      // Newly supplied recipes must not certify custom instance/static
      // initialization or options services that replace the stock recipe.
      const strict = Boolean(setup) || catalog.hasEfBinary || provider !== 'SqlServer' || configuration.includes('.Configuration');
      const dbSetProperties = strict ? stockHierarchy(type) ? type.properties.filter(p => /^(?:Microsoft\.EntityFrameworkCore\.)?DbSet</.test(p.type)).map(p => p.name) : simpleInMemoryContext(type, contextTokens) : [];
      if (strict && (!dbSetProperties || type.diActivationUnverified ||
          catalog.registrations.some(r => project(r.file) === project(file) && /(?:^|\.)DbContextOptions(?:<|$)/.test(r.contract)))) continue;
      result.push({ type, file, provider, strict, dbSetProperties, compositionFiles: setup?.compositionFiles || [], evidence: 'EF_SOURCE_CONTEXT_RECIPE_6_9' });
    }
  }
  // An unsupported second registration of the context can change its recipe
  // or lifetime. No source fallback is allowed for such a composition root.
  return result.filter(r => [...parsed].filter(([f]) => project(f) === project(r.file)).reduce((n, [, tokens]) =>
    n + tokens.filter(t => r.strict ? /^Add(?:Pooled)?DbContext(?:Pool|Factory)?$/.test(t.value) : t.value === 'AddDbContext').length, 0) === result.filter(other => project(other.file) === project(r.file)).length &&
    result.filter(other => project(other.file) === project(r.file) && other.type === r.type).length === 1);
}

function simpleInMemoryContext(type, tokens) {
  const properties = [];
  const from = tokens.findIndex(t => t.start >= type.column);
  const opening = tokens.findIndex((t, i) => i >= from && t.value === '{');
  if (opening < 0) return false;
  for (let i = opening + 1; i < tokens.length && tokens[i].value !== '}';) {
    let end = i;
    while (end < tokens.length && ![';', '{', '}'].includes(tokens[end].value)) end++;
    if (tokens[end]?.value === ';') {
      const arrow = tokens.findIndex((t, k) => k >= i && k < end && t.value === '=>');
      const member = tokens.slice(i, arrow), header = member.map(t => t.value).join('');
      if (arrow < 0 || !/^publicDbSet<[\w.]+>\w+$/.test(header) ||
          member[0]?.value !== 'public' || member[1]?.value !== 'DbSet' ||
          type.methods?.some(m => m.name === 'Set')) return false;
      // Compare tokens, not resolved/short names: only the exact Set<T>()
      // expression for the declared DbSet<T> is a bounded stock getter.
      const expected = ['Set', '<', ...member.slice(3, -2).map(t => t.value), '>', '(', ')'];
      const expression = tokens.slice(arrow + 1, end);
      if (expression.length !== expected.length || expression.some((t, k) => t.value !== expected[k])) return false;
      properties.push(member.at(-1).value);
      i = end + 1;
      continue;
    }
    if (tokens[end]?.value !== '{') return false; // fields/initializers are opaque
    let depth = 1, after = end + 1;
    while (after < tokens.length && depth) {
      if (tokens[after].value === '{') depth++;
      if (tokens[after].value === '}') depth--;
      after++;
    }
    if (depth) return false;
    const header = tokens.slice(i, end).map(t => t.value).join('');
    const body = tokens.slice(end + 1, after - 1).map(t => t.value).join('');
    if (header.includes('(')) {
      if (/[=\[~]/.test(header) || header.includes('OnConfiguring') ||
          header.split('(')[0].endsWith(type.name) && (!header.startsWith('public' + type.name + '(') || body !== '')) return false;
    } else {
      if (!/^publicDbSet<[\w.]+>\w+$/.test(header) || body !== 'get;set;') return false;
      properties.push(tokens[end - 1].value);
    }
    if (tokens[after]?.value === '=') {
      // Only inert, null-forgiving auto-property initializers are supported.
      if (header.includes('(') || !['null', 'default'].includes(tokens[after + 1]?.value) ||
          tokens[after + 2]?.value !== '!' || tokens[after + 3]?.value !== ';') return false;
      after += 4;
    }
    i = after;
  }
  return properties;
}

// Missing EF metadata also prevents Roslyn from certifying DbSet<T> fields.
// Recognize only a constructor that stores the registered context and its Set<T>;
// every instance field and initializer must belong to that finite recipe.
export function sourceRepositoryConstructions(catalog, parsed, project, hasAliases, contexts) {
  const proven = new Set();
  if (hasAliases || catalog.types.some(t => ['DbSet', 'DbContext'].includes(t.name) || t.methods?.some(m => m.name === 'Set'))) return proven;
  const text = tokens => tokens.map(t => t.value).join('');
  const endBrace = (tokens, from) => {
    let depth = 0;
    for (let i = from; i < tokens.length; i++) {
      if (tokens[i].value === '{') depth++;
      if (tokens[i].value === '}' && --depth === 0) return i;
    }
    return -1;
  };
  for (const type of catalog.types) {
    if (type.typeParameters?.length !== 1 || type.diConstructors?.length !== 1 || type.diPrimaryParameters ||
        !type.diConstructors[0].public || !type.diConstructors[0].simple || type.diConstructors[0].parameters.length !== 1) continue;
    // An implicit/custom base constructor is outside the EF field recipe.
    if (!type.bases?.length || type.bases.some(base => catalog.types.filter(t =>
      project(t.file) === project(type.file) && t.kind === 'InterfaceDeclaration' &&
      [t.name, t.qualifiedName.replace(/<.*>$/, '')].includes(base.replace(/<.*>$/, ''))).length !== 1)) continue;
    const parameter = type.diConstructors[0].declarations[0];
    const matches = contexts.filter(c => project(c.file) === project(type.file) &&
      (c.type.qualifiedName === parameter.type || c.type.name === parameter.type &&
        (type.usings?.includes(c.type.qualifiedName.slice(0, -c.type.name.length - 1)) ||
          type.qualifiedName.slice(0, -type.name.length) === c.type.qualifiedName.slice(0, -c.type.name.length))));
    if (matches.length !== 1) continue;
    const tokens = parsed.get(type.file) || [];
    const start = tokens.findIndex(t => t.start >= type.column);
    const opening = tokens.findIndex((t, i) => i >= start && t.value === '{');
    if (opening < 0) continue;
    const ending = endBrace(tokens, opening);
    if (ending < 0) continue;
    const contextFields = [], setFields = [];
    let constructorBody = null, valid = true;
    for (let i = opening + 1; i < ending;) {
      let end = i;
      while (end < ending && ![';', '{'].includes(tokens[end].value)) end++;
      const header = text(tokens.slice(i, end));
      const brace = tokens[end]?.value === '{';
      const memberEnd = brace ? endBrace(tokens, end) : end;
      if (memberEnd < 0) { valid = false; break; }
      if (header === `public${type.name}(${parameter.type}${parameter.name})` && brace) {
        constructorBody = text(tokens.slice(end + 1, memberEnd));
      } else if (header.includes('(')) {
        // Ordinary methods have no instance-initialization effect. Reject
        // constructors, destructors, attributes and field initializer calls.
        const before = header.slice(0, header.indexOf('('));
        if (/[=\[~]/.test(before) || before.endsWith(type.name) || before.includes('operator')) valid = false;
      } else {
        // Match the known type spelling before consuming the field name.
        const stripped = header.replace(/^(?:(?:public|private|protected|internal|readonly))*/, '');
        const contextMatch = new RegExp('^' + parameter.type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([_A-Za-z]\\w*)$').exec(stripped);
        const setMatch = new RegExp('^(?:Microsoft\\.EntityFrameworkCore\\.)?DbSet<' + type.typeParameters[0] + '>([_A-Za-z]\\w*)$').exec(stripped);
        if (!brace && contextMatch) contextFields.push(contextMatch[1]);
        else if (!brace && setMatch && (stripped.startsWith('Microsoft.EntityFrameworkCore.') || type.usings?.includes('Microsoft.EntityFrameworkCore'))) setFields.push(setMatch[1]);
        else valid = false;
      }
      i = memberEnd + 1;
    }
    if (!valid || contextFields.length !== 1 || setFields.length !== 1) continue;
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const assignment = new RegExp('^' + (contextFields[0] === parameter.name ? 'this\\.' : '(?:this\\.)?') + escape(contextFields[0]) + '=' + escape(parameter.name) +
      ';(?:this\\.)?' + escape(setFields[0]) + '=(?:' + escape(parameter.name) + '|(?:this\\.)?' + escape(contextFields[0]) +
      ')\\.Set<' + escape(type.typeParameters[0]) + '>\\(\\);$');
    if (assignment.test(constructorBody || '')) proven.add(type);
  }
  return proven;
}
