import { posix } from 'node:path';
import { declarationFacts, scopedUsings } from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';
import { KNOWN_PLATFORM_MEMBERS, ENUMERABLE_COLLECTION_TYPES, knownPlatformInstanceMember } from './known-api-model.js';

const aliases = { string:'System.String', object:'System.Object', int:'System.Int32', long:'System.Int64',
  bool:'System.Boolean', char:'System.Char', decimal:'System.Decimal', double:'System.Double', float:'System.Single',
  byte:'System.Byte', short:'System.Int16', uint:'System.UInt32', ulong:'System.UInt64', ushort:'System.UInt16', sbyte:'System.SByte' };
const clean = value => (value || '').replace(/^global::/, '').replace(/\?$/, '').trim();
const numericConversions = {
  'System.SByte':['System.Int16','System.Int32','System.Int64','System.Single','System.Double','System.Decimal'],
  'System.Byte':['System.Int16','System.UInt16','System.Int32','System.UInt32','System.Int64','System.UInt64','System.Single','System.Double','System.Decimal'],
  'System.Int16':['System.Int32','System.Int64','System.Single','System.Double','System.Decimal'],
  'System.UInt16':['System.Int32','System.UInt32','System.Int64','System.UInt64','System.Single','System.Double','System.Decimal'],
  'System.Int32':['System.Int64','System.Single','System.Double','System.Decimal'],
  'System.UInt32':['System.Int64','System.UInt64','System.Single','System.Double','System.Decimal'],
  'System.Int64':['System.Single','System.Double','System.Decimal'], 'System.UInt64':['System.Single','System.Double','System.Decimal'],
  'System.Char':['System.UInt16','System.Int32','System.UInt32','System.Int64','System.UInt64','System.Single','System.Double','System.Decimal'],
  'System.Single':['System.Double']
};
function constructed(value) {
  value = clean(value);
  const at = value.indexOf('<');
  if (at < 0) return { name:value, args:[] };
  if (!value.endsWith('>')) return { name:'', args:[] };
  const args = []; let depth = 0, start = at + 1;
  for (let i = start; i < value.length - 1; i++) {
    if (value[i] === '<') depth++;
    if (value[i] === '>') depth--;
    if (value[i] === ',' && !depth) { args.push(value.slice(start, i).trim()); start = i + 1; }
  }
  args.push(value.slice(start, -1).trim());
  return { name:value.slice(0, at), args };
}

export function createCallResolver({ types, sources, resolve, hierarchy, methods, receiverTypeOf, platformIdentity, bclAncestors }) {
  const factCache = new WeakMap(), scopeCache = new WeakMap();
  const frameworkTypes = new Set([...Object.keys(KNOWN_PLATFORM_MEMBERS), ...Object.values(aliases),
    ...[...ENUMERABLE_COLLECTION_TYPES].filter(n => n.includes('.')), ...Object.values(bclAncestors).flat().filter(n => n.includes('.')),
    'System.Exception','System.IO.Stream','System.IDisposable','System.IAsyncDisposable','System.ValueType','System.Enum','System.Threading.CancellationToken',
    'Ardalis.GuardClauses.IGuardClause']);
  function frameworkArity(name, count) {
    if (!count) return true; // definition names are also used during unification
    if (['System.Threading.Tasks.Task','System.Threading.Tasks.ValueTask'].includes(name)) return count === 1;
    if (!/^System\.Collections\.(?:Generic|ObjectModel)\.|^System\.Linq\.I/.test(name)) return false;
    return count === (/\.(?:Dictionary|IDictionary|IReadOnlyDictionary|SortedDictionary|SortedList)$/.test(name) ? 2 : 1);
  }
  const extensionOwners = new Map();
  for (const type of types) for (const method of type.methods || []) if (method.isExtension && method.isStatic) {
    if (!extensionOwners.has(method.name)) extensionOwners.set(method.name, new Set());
    extensionOwners.get(method.name).add(type);
  }
  const facts = (type, method) => {
    const key = method || type;
    if (!factCache.has(key)) factCache.set(key, declarationFacts(sources, type, method));
    return factCache.get(key);
  };
  const project = file => [...sources.keys()].filter(f => f.endsWith('.csproj'))
    .map(posix.dirname).filter(p => p === '.' || file.startsWith(p + '/')).sort((a,b) => b.length-a.length)[0];
  function scope(type) {
    if (scopeCache.has(type)) return scopeCache.get(type);
    const own = scopedUsings(sources.get(type.file) || '', type.column);
    const namespaces = new Set(own.directives.filter(d => !d.static).map(d => d.name));
    const statics = new Set(own.directives.filter(d => d.static).map(d => d.name));
    for (const [file, text] of sources) {
      if (project(file) !== project(type.file)) continue;
      if (file.endsWith('.cs')) {
        for (const d of scopedUsings(text, text.length).directives.filter(d => d.global)) (d.static ? statics : namespaces).add(d.name);
      } else if (/\.(?:csproj|props|targets)$/.test(file)) {
        if (file.endsWith('.csproj') && /<ImplicitUsings>\s*enable\s*<\/ImplicitUsings>/.test(text))
          for (const ns of ['System','System.Collections.Generic','System.Linq','System.Threading','System.Threading.Tasks','System.Net.Http']) namespaces.add(ns);
        for (const tag of text.matchAll(/<Using\b([^>]+)>/g)) {
          if (/\b(?:Condition|Alias)\s*=/.test(tag[1])) continue;
          const name = /\bInclude\s*=\s*["']([\w.]+)["']/.exec(tag[1])?.[1];
          if (name) (/\bStatic\s*=\s*["']true["']/i.test(tag[1]) ? statics : namespaces).add(name);
        }
      }
    }
    const result = { ...own, namespaces, statics }; scopeCache.set(type, result); return result;
  }
  function identity(value, context) {
    if (clean(value).endsWith('[]')) {
      const element = identity(clean(value).slice(0,-2),context);
      return element ? element + '[]' : null;
    }
    const p = constructed(value);
    if (!p.name) return null;
    const found = resolve(p.name, context);
    let name;
    if (found.length === 1) name = found[0].qualifiedName || found[0].name;
    else if (found.length > 1) {
      const first = found[0];
      if (!found.every(t => t.qualifiedName === first.qualifiedName && project(t.file) === project(first.file) &&
        facts(t).verified && facts(t).isPartial && JSON.stringify(t.typeParameters) === JSON.stringify(first.typeParameters))) return null;
      name = first.qualifiedName;
    }
    else {
      const platform = aliases[p.name] || platformIdentity({receiver:'value', receiverType:p.name}, {type:context})?.qualifiedType;
      const candidates = [platform, p.name, 'System.'+p.name, ...(context.usings || []).map(ns => ns+'.'+p.name),
        ...[...scope(context).namespaces].map(ns => ns+'.'+p.name)].filter(Boolean);
      name = candidates.find(n => frameworkTypes.has(n));
      if (name && !frameworkArity(name,p.args.length)) return null;
    }
    if (!name) return null;
    if (found.length && p.args.length && found.some(t => t.typeParameters?.length !== p.args.length)) return null;
    const args = p.args.map(a => identity(a, context));
    return args.every(Boolean) ? name + (args.length ? '<' + args.join(',') + '>' : '') : null;
  }
  function ancestry(value, target, seen = new Set()) {
    const key = project(target.type.file) + ':' + target.type.qualifiedName + ':' + value;
    if (!value || seen.has(key) || seen.size > 40) return [];
    seen.add(key);
    const methodFacts = facts(target.type, target.method), typeFacts = facts(target.type);
    if ([...methodFacts.parameters, ...typeFacts.parameters].includes(value)) {
      const constraints = methodFacts.constraints[value] || typeFacts.constraints[value] || [];
      return constraints.filter(c => !/^(?:class\??|struct|unmanaged|notnull|new\s*\(\s*\))$/.test(c)).flatMap(c => ancestry(c, target, seen));
    }
    const id = identity(value, target.type);
    if (!id) return [];
    const result = [id];
    const owners = resolve(value, target.type);
    for (const owner of owners) {
      for (const h of hierarchy(owner)) {
        const hi = identity(h.qualifiedName || h.name, h);
        if (hi) result.push(hi);
        for (const base of h.bases || []) result.push(...ancestry(base, {type:h, method:{name:'', column:0}}, seen));
      }
    }
    const p = constructed(id), simple = p.name.split('.').at(-1);
    for (const base of bclAncestors[simple] || []) {
      // Preserve generic arguments; do not infer Dictionary<K,V> -> IEnumerable<K>.
      if (base.startsWith('System.Collections.') && !base.startsWith('System.Collections.Generic.') && !base.startsWith('System.Collections.ObjectModel.')) {
        result.push(base);
      } else if (p.args.length === 1) {
        const baseName = base.includes('.') ? base : 'System.Collections.Generic.' + base;
        result.push(baseName + '<' + p.args[0] + '>');
      }
    }
    if (p.name === 'System.String') result.push('System.Collections.Generic.IEnumerable<System.Char>');
    if (value.endsWith('[]')) {
      result.push('System.Array');
      const element = identity(value.slice(0,-2), target.type);
      if (element) result.push('System.Collections.Generic.IEnumerable<' + element + '>');
    }
    result.push('System.Object'); // identity/reference/boxing conversion for a proven static type
    return [...new Set(result)];
  }
  function unify(expected, actual, parameters, bindings, context) {
    if (parameters.includes(expected)) {
      if (bindings.has(expected)) return bindings.get(expected) === actual;
      bindings.set(expected, actual); return true;
    }
    const ep = constructed(expected), ap = constructed(actual);
    const ei = identity(ep.name, context);
    if (!ei || ei !== ap.name || ep.args.length !== ap.args.length) return false;
    return ep.args.every((e,i) => unify(e, ap.args[i], parameters, bindings, context));
  }
  function applicable(type, method, receiver, target, call) {
    const f = facts(type, method);
    if (!f.verified || f.byRefParameters) return null;
    const adjusted = { ...call, argumentCount:call.argumentCount + 1 };
    const required = method.requiredParameterCount ?? method.parameterCount;
    if (adjusted.argumentCount < required || !method.hasParams && adjusted.argumentCount > method.parameterCount) return false;
    if (call.genericArguments?.length && call.genericArguments.length !== f.parameters.length) return false;
    const ancestors = ancestry(receiver, target);
    if (!ancestors.length) return null;
    let uncertain = false, missingArgType = false;
    const matches = new Set();
    const receiverCandidates = f.parameters.includes(method.thisType) ? ancestors.slice(0,1) : ancestors;
    for (const ancestor of receiverCandidates) {
      const bindings = new Map();
      for (let i=0; i<(call.genericArguments?.length || 0); i++) {
        const id = identity(call.genericArguments[i], target.type);
        if (id) bindings.set(f.parameters[i], id); else uncertain = true;
      }
      if (!unify(method.thisType, ancestor, f.parameters, bindings, type)) continue;
      let valid = true, hadMissingArg = false;
      for (let i=0; i<call.argumentCount; i++) {
        const named = call.argumentNames?.[i];
        const position = named ? method.parameterNames.indexOf(named) : i+1;
        const expected = method.parameterTypes[position];
        const actual = identity(call.argumentTypes?.[i], target.type);
        if (!expected) { uncertain = true; valid = false; break; }
        if (!actual) {
          if (f.parameters.length === 0) { hadMissingArg = true; continue; }
          uncertain = true; valid = false; break;
        }
        if (!unify(expected, actual, f.parameters, bindings, type)) {
          const expectedId = identity(expected,type);
          if (expectedId && (ancestry(actual,target).includes(expectedId) || numericConversions[actual]?.includes(expectedId))) continue;
          // Unknown implicit/user-defined conversions cannot justify choosing
          // either an instance member or its competing extension.
          const primitiveIds = new Set(Object.values(aliases));
          if (!expectedId || !primitiveIds.has(actual) || !primitiveIds.has(expectedId)) uncertain = true;
          valid = false; break;
        }
      }
      if (!valid) continue;
      for (const parameter of f.parameters) {
        const bound = bindings.get(parameter);
        if (!bound) { uncertain = true; valid = false; break; }
        for (const constraint of f.constraints[parameter] || []) {
          if (/^(?:class\??|struct|unmanaged|notnull|new\s*\(\s*\))$/.test(constraint)) {
            // Special constraints need proof beyond a spelling convention.
            const resolved = resolve(bound, type);
            const value = Object.values(aliases).includes(bound) && bound !== 'System.String' && bound !== 'System.Object' || resolved.some(t => t.kind === 'StructDeclaration');
            const reference = bound === 'System.String' || bound === 'System.Object' || resolved.some(t => t.kind === 'ClassDeclaration');
            if (constraint === 'struct' && value || constraint === 'class' && reference) continue;
            uncertain = true; valid = false; break;
          }
          const expected = constraint.replace(/\b[A-Za-z_]\w*\b/g, word => bindings.get(word) || word);
          const expectedId = identity(expected, type);
          if (!expectedId) { uncertain = true; valid = false; break; }
          if (!ancestry(bound, {type,method}, new Set()).includes(expectedId)) { valid = false; break; }
        }
      }
      if (valid) {
        if (hadMissingArg) missingArgType = true;
        matches.add(JSON.stringify([...bindings].sort()));
      }
    }
    if (uncertain || matches.size > 1) return null;
    if (matches.size === 1) return missingArgType ? 'missing-arg-type' : true;
    return false;
  }
  function resolveCall(target, call) {
    if (!call.receiver) return {kind:'none'};
    const receiver = call.receiver === 'base' ? target.type.bases?.[0] :
      call.receiverType || (call.receiver === 'this' ? target.type.qualifiedName : receiverTypeOf(call.receiver, target));
    const root = call.receiver.replace(/^this\./, '').split(/[.(\[]/)[0];
    const variable = target.method.localVariables?.includes(root) || target.method.parameterNames?.includes(root) ||
      hierarchy(target.type).some(t => t.fields?.[root] || t.properties?.some(p => p.name === root));
    if (!variable && !['this','base'].includes(call.receiver) && identity(call.receiver,target.type)) return {kind:'none'};
    let receiverTypes = receiver ? resolve(receiver, target.type) : [];
    if (!receiverTypes.length && receiver) receiverTypes = ancestry(receiver,target).flatMap(a => resolve(a,target.type));
    const potential = receiverTypes.flatMap(t => methods(t, call)).filter(c => !c.method.isStatic && !c.method.isExtension &&
      (!call.genericArguments?.length || c.method.genericArity === call.genericArguments.length));
    let uncertainInstance = false;
    const instance = potential.filter(c => {
      const method = c.method;
      // PE member identity is already independently established by the catalog;
      // its unavailable body is stopped by the existing metadata continuation.
      if (c.type.metadataOnly) return true;
      if (call.semantic?.status === 'RESOLVED' && call.semantic.target?.file === c.type.file && call.semantic.target?.line === method.line) return true;
      if (call.semantic?.sourceTargetBound && call.semantic.observedTarget?.file === c.type.file &&
          call.semantic.observedTarget?.column === method.column && !call.semantic.argumentErrors && !call.semantic.candidateCount) return true;
      const match = applicable(c.type, { ...method, thisType:c.type.qualifiedName || c.type.name,
        parameterCount:method.parameterCount+1, requiredParameterCount:(method.requiredParameterCount ?? method.parameterCount)+1,
        parameterNames:['__receiver',...method.parameterNames], parameterTypes:[c.type.qualifiedName || c.type.name,...method.parameterTypes] },
        receiver, target, call);
      if (match === null || match === 'missing-arg-type') uncertainInstance = true;
      return match === true;
    });
    if (uncertainInstance) return {kind:'source', candidates:potential, receivers:receiverTypes, uncertain:true};
    // A static base signature does not identify a virtual dispatch body.
    // base.M() is explicitly non-virtual; ordinary receivers must stop when
    // source overrides can replace the selected implementation.
    if (call.receiver !== 'base' && instance.some(c => {
      const declaration = facts(c.type, c.method);
      return declaration.abstractMethod || declaration.virtualDispatch && types.some(t =>
        t !== c.type && hierarchy(t).includes(c.type) && (t.methods || []).some(m =>
          m.name === call.name && facts(t,m).virtualDispatch));
    })) return {kind:'unresolved'};
    if (instance.length) return {kind:'source', candidates:instance, receivers:receiverTypes};
    const platforms = []; let unknownBase = false;
    const receiverIdentity = identity(receiver,target.type);
    if (receiverIdentity) {
      platforms.push('System.Object');
      const definition = constructed(receiverIdentity).name;
      if (!receiverTypes.length && frameworkTypes.has(definition)) platforms.push(definition);
    }
    const pi = platformIdentity(call.receiver === 'base' ? { ...call, receiver:'value', receiverType:receiver } : call, target);
    if (pi.isPlatform) platforms.push(pi.qualifiedType);
    for (const type of receiverTypes) for (const owner of hierarchy(type)) for (const base of owner.bases || []) {
      const id = identity(base, owner);
      if (id && !resolve(base,owner).length) platforms.push(constructed(id).name);
      if (!id && !resolve(base,owner).length) unknownBase = true;
    }
    let uncertainPlatform = unknownBase, modeledPlatform = false;
    for (const platform of new Set(platforms)) {
      if (!KNOWN_PLATFORM_MEMBERS[platform]) uncertainPlatform = true;
      modeledPlatform ||= !!KNOWN_PLATFORM_MEMBERS[platform]?.includes(call.name);
      const member = knownPlatformInstanceMember(platform, call);
      if (member === true) return {kind:'platform'};
      if (member === null) uncertainPlatform = true;
    }
    if (call.receiver === 'base') return {kind:'unresolved'};
    const visible = scope(target.type), candidates = [], argUncertainCandidates = []; let uncertain = false, hasExtensions = false;
    for (const type of extensionOwners.get(call.name) || []) {
      if (!facts(type).isStaticClass || (type.typeParameters?.length || 0)) continue;
      if (project(type.file) !== project(target.type.file) && facts(type).access !== 'public') continue;
      const ns = scope(type).namespace;
      if (!(ns === '' || ns === visible.namespace || visible.namespace.startsWith(ns + '.') ||
        visible.namespaces.has(ns) || visible.statics.has(type.qualifiedName))) continue;
      // C# extension declarations must be in a top-level static class.
      if (types.some(t => t !== type && type.qualifiedName === t.qualifiedName + '.' + type.name)) continue;
      for (const method of type.methods || []) {
        if (method.name !== call.name || !method.isStatic || !method.isExtension) continue;
        const access = facts(type,method).access;
        if (access !== 'public' && !(access === 'internal' && project(type.file) === project(target.type.file)) && type !== target.type) continue;
        hasExtensions = true;
        const match = applicable(type, method, receiver, target, call);
        if (match === null) uncertain = true;
        if (match === 'missing-arg-type') argUncertainCandidates.push({type, method});
        if (match === true) candidates.push({type, method});
      }
    }
    if (hasExtensions && uncertainPlatform || uncertain || candidates.length + argUncertainCandidates.length > 1) return {kind:'unresolved'};
    if (candidates.length === 1) return {kind:'extension', candidates};
    if (argUncertainCandidates.length === 1 && !potential.length) return {kind:'extension', candidates:argUncertainCandidates, uncertain:true};
    // No applicable source extension may be resurrected by a name-only fallback.
    const staticOnly = receiverTypes.some(t => methods(t,call).some(c => c.method.isStatic && !c.method.isExtension));
    return {kind:modeledPlatform && !uncertainPlatform || staticOnly || potential.length ? 'unresolved' : 'none'};
  }
  const cache = new WeakMap();
  return (target, call) => {
    if (!cache.has(call)) cache.set(call, new WeakMap());
    const callers = cache.get(call), owner = target.method || target.type;
    if (!callers.has(owner)) callers.set(owner, resolveCall(target,call));
    return callers.get(owner);
  };
}
