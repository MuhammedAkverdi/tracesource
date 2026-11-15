import { createIndexLinks, hasIndexLinks, indexParent, setIndexParent, setIndexContext, copyIndexLink } from './confidence-index-provenance.js';
// Source-visible candidates only: DI and EF names are syntax, never runtime proof.
import { posix } from 'node:path';
import { createEfDatabaseMapper } from './confidence-ef.js';
import { efNavigationEffects } from './confidence-ef-navigation.js';
import { buildDataSyntax } from '../../csharp-dotnet-adapter/src/confidence-data-syntax.js';
import { appendSqlData, readProcedureBody } from './confidence-sql.js';
import { createCallResolver } from './confidence-call-resolution.js';
import { knownEfPath, KNOWN_EF_MEMBERS, KNOWN_API_MODEL_VERSION, KNOWN_PLATFORM_MEMBERS, isKnownPlatformMember, isKnownControllerMember, knownPlatformInstanceMember, ENUMERABLE_COLLECTION_TYPES } from './known-api-model.js';
import {webApiBase} from './confidence-webapi.js';
import { getTypeIndexes } from './confidence-conventions.js';
import { declarationFacts, declarationText, scopedUsings } from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';
import { normalizeServiceKey } from '../../csharp-dotnet-adapter/src/confidence-di-activation.js';
import { wcfBoundary } from './confidence-external-service.js';
import { mediatorDispatchProven, registeredMediatR, recipeBody } from './confidence-recipes.js';
import { createInterpositionGuards } from './confidence-interposition.js';
import { diTokens } from '../../csharp-dotnet-adapter/src/confidence-di.js';
import { supplementReceiverFlow } from '../../csharp-dotnet-adapter/src/confidence-receiver-flow.js';

const clean = name => (name || '').replace(/^global::/, '').replace(/\?$/, '');
const generic = (name, type) => new RegExp('(?:^|\\.)' + type + '<\\s*([^>]+)\\s*>$').exec(name || '')?.[1]?.trim();
const aliases = { 'System.Int32': 'int', 'System.Int64': 'long', 'System.String': 'string', 'System.Boolean': 'bool', 'System.Decimal': 'decimal', 'System.Double': 'double', 'System.Single': 'float', 'System.Char': 'char', 'System.Object': 'object' };
const normalizedType = type => aliases[clean(type)] || clean(type);
const primitive = type => ['int', 'long', 'uint', 'ulong', 'short', 'ushort', 'byte', 'sbyte', 'string', 'char', 'bool', 'decimal', 'double', 'float'].includes(type);
const dataKinds = new Set(['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']);
const repositoryName = name => /(?:Repository|Dal)(?:<.*>)?$/.test(clean(name));
const explicitRepoName = name => /(?:Repository|Repo|Dal|Depo|Deposu|Store|Dao|Gateway)(?:<.*>)?$/i.test(clean(name));
function typeArguments(name) {
  if (!name || typeof name !== 'string') return null;
  const start = name.indexOf('<');
  if (start < 0 || !name.endsWith('>')) return null;
  const args = []; let depth = 0, from = start + 1;
  for (let i = from; i < name.length - 1; i++) {
    if (name[i] === '<') depth++;
    if (name[i] === '>') depth--;
    if (name[i] === ',' && depth === 0) { args.push(name.slice(from, i).trim()); from = i + 1; }
  }
  args.push(name.slice(from, -1).trim());
  return { name: name.slice(0, start), args };
}
export function createBackendTypeIndexes(types) {
  const exact = new Map(), partial = new Map();
  const add = (index, name, type) => { if (!index.has(name)) index.set(name, []); index.get(name).push(type); };
  for (const type of types) {
    add(exact, clean(typeArguments(type.qualifiedName)?.name || type.qualifiedName).replace(/^\./, ''), type);
    const raw = type.qualifiedName || type.name;
    if (raw && typeof raw === 'string') add(partial, clean(typeArguments(raw)?.name || raw), type);
  }
  return { exact, partial };
}

export function createBackendMapper(catalog, sources, { link, missing, efModel, onDataAnalysis, interposition = createInterpositionGuards(catalog,sources) }) {
  const { types, registrations = [] } = catalog;
  // The declaration universe is fixed for a mapper. Constructed generics stay
  // in instantiated, never in types; duplicate identities retain their order.
  const typeIndexes = createBackendTypeIndexes(types);
  const singleRegistrations = catalog.semanticProjects ? catalog.singleServiceRegistrations || registrations : registrations;
  const ef = createEfDatabaseMapper(catalog, efModel, { link, missing });
  const dataSyntax = buildDataSyntax(sources);
  const certified = links => links.length > 0 && links.every(l => l.confidence >= .9 &&
    (l.reasons.includes('EF_STATIC_DATA_PATH_RESOLVED') || l.reasons.includes('STATIC_DATA_PATH_RESOLVED')));
  const instantiated = new Map();
  const lexicalScopes = new Map();
  const projects = [...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const projectCache = new Map();
  const project = file => {
    if (!projectCache.has(file)) projectCache.set(file, projects.filter(p => p === '.' || file.startsWith(p + '/')).sort((a,b) => b.length-a.length)[0]);
    return projectCache.get(file);
  };
  const inComposition = (r, root) => project(r.file) === root || r.compositionFiles?.some(f => project(f) === root);

  const _fileAliasesCache = new Map();
  function getFileAliases(filePath) {
    if (!filePath) return {};
    if (_fileAliasesCache.has(filePath)) return _fileAliasesCache.get(filePath);
    const text = sources.get(filePath);
    const result = {};
    if (text) {
      const regex = /using\s+(?:static\s+)?([A-Za-z_]\w*)\s*=\s*([A-Za-z0-9_.]+)\s*;/g;
      let m;
      while ((m = regex.exec(text)) !== null) {
        result[m[1]] = m[2].replace(/^global::/, '');
      }
    }
    _fileAliasesCache.set(filePath, result);
    return result;
  }

  let _globalAliases = null;
  let _globalUsings = null;
  let _globalStaticUsings = null;
  const _globalNamespacesByFile = new Map();
  function initGlobalUsings() {
    if (_globalAliases && _globalUsings && _globalStaticUsings) return;
    _globalAliases = {};
    _globalUsings = new Set();
    _globalStaticUsings = new Set();
    for (const [path, text] of sources.entries()) {
      const namespaces = new Set();
      _globalNamespacesByFile.set(path, namespaces);
      if (path.endsWith('.cs')) {
        const regex = /global\s+using\s+(?:static\s+)?(?:([A-Za-z_]\w*)\s*=\s*)?([A-Za-z0-9_.]+)\s*;/g;
        let m;
        while ((m = regex.exec(text)) !== null) {
          const alias = m[1];
          const target = m[2].replace(/^global::/, '');
          if (alias) {
            _globalAliases[alias] = target;
          } else {
            _globalUsings.add(target);
            if (!/^global\s+using\s+static\b/.test(m[0])) namespaces.add(target);
          }
        }
        const staticRegex = /global\s+using\s+static\s+(?:global::)?([A-Za-z0-9_.]+)\s*;/g;
        while ((m = staticRegex.exec(text)) !== null) {
          _globalStaticUsings.add(m[1].replace(/^global::/, ''));
        }
      } else if (/\.(?:csproj|props|targets)$/i.test(path)) {
        const usingTagRegex = /<Using\b([^>]*)\/?>/gi;
        let tagMatch;
        while ((tagMatch = usingTagRegex.exec(text)) !== null) {
          const attrs = tagMatch[1];
          const includeMatch = /\bInclude\s*=\s*["']([^"']+)["']/i.exec(attrs);
          if (!includeMatch) continue;
          const includeVal = includeMatch[1].replace(/^global::/, '').trim();
          const staticMatch = /\bStatic\s*=\s*["']true["']/i.exec(attrs);
          const aliasMatch = /\bAlias\s*=\s*["']([^"']+)["']/i.exec(attrs);
          if (staticMatch) {
            _globalStaticUsings.add(includeVal);
          } else if (aliasMatch) {
            _globalAliases[aliasMatch[1].trim()] = includeVal;
          } else {
            _globalUsings.add(includeVal);
            namespaces.add(includeVal);
          }
        }
      }
    }
  }
  function getGlobalUsingAliases() {
    initGlobalUsings();
    return _globalAliases;
  }
  function getGlobalUsings(context) {
    initGlobalUsings();
    if (context?.file) return [...new Set([..._globalNamespacesByFile]
      .filter(([file]) => project(file) === project(context.file)).flatMap(([, imports]) => [...imports]))];
    return _globalUsings;
  }

  const _fileStaticUsingsCache = new Map();
  function getFileStaticUsings(filePath) {
    if (!filePath) return [];
    if (_fileStaticUsingsCache.has(filePath)) return _fileStaticUsingsCache.get(filePath);
    const text = sources.get(filePath);
    const result = [];
    if (text) {
      const regex = /(?:^|\r?\n)\s*using\s+static\s+(?:global::)?([A-Za-z0-9_.]+)\s*;/g;
      let m;
      while ((m = regex.exec(text)) !== null) {
        result.push(m[1].replace(/^global::/, ''));
      }
    }
    _fileStaticUsingsCache.set(filePath, result);
    return result;
  }

  function getGlobalStaticUsings() {
    initGlobalUsings();
    return _globalStaticUsings;
  }

  function getStaticUsings(target) {
    const file = target?.type?.file;
    const fileStatics = [
      ...(target?.type?.staticUsings || []),
      ...getFileStaticUsings(file)
    ];
    return [...new Set([...fileStatics, ...getGlobalStaticUsings()])];
  }

  function resolve(name, context) {
    name = clean(name);
    if (context) {
      const aliasTarget = (context.usingAliases?.find?.(a => a.alias === name)?.target) ||
        getFileAliases(context.file || '')?.[name] ||
        getGlobalUsingAliases()?.[name];
      if (aliasTarget) {
        return resolve(aliasTarget, context);
      }
    }
    const constructed = typeArguments(name);
    if (constructed) {
      constructed.args = constructed.args.map(arg => {
        const candidates=resolve(arg,context);
        return candidates.length===1 ? candidates[0].qualifiedName : arg;
      });
      return resolve(constructed.name, context).filter(t => t.typeParameters?.length === constructed.args.length).map(type => {
      const key = type.file + ':' + type.qualifiedName + '<' + constructed.args.join(',') + '>';
      if (!instantiated.has(key)) {
        const substitute = value => typeof value === 'string' ? value.replace(/\b[A-Za-z_]\w*\b/g, word => {
          const i = type.typeParameters.indexOf(word); return i < 0 ? word : constructed.args[i];
        }) : value;
        const result = { ...type, bases: type.bases.map(substitute), fields: Object.fromEntries(Object.entries(type.fields).map(([k,v]) => [k, substitute(v)])),
          contextSets:(type.contextSets||[]).map(s=>({...s,contextType:substitute(s.contextType),entity:substitute(s.entity)})),
          contextFieldBindings:(type.contextFieldBindings||[]).map(s=>({...s,contextType:substitute(s.contextType)})),
          constructorBindings:(type.constructorBindings||[]).map(s=>({...s,implementation:substitute(s.implementation)})),
          properties: type.properties.map(p => ({ ...p, type: substitute(p.type) })),
          methods: type.methods.map(m => ({ ...m, returnType: substitute(m.returnType), signature: substitute(m.signature), parameterTypes: m.parameterTypes.map(substitute),
            calls: m.calls.map(c => ({ ...c, receiverType: substitute(c.receiverType), argumentTypes: c.argumentTypes.map(substitute),
              genericArguments: c.genericArguments.map(substitute), constructedType: substitute(c.constructedType) })),
            accesses: m.accesses.map(a => ({ ...a, receiverType: substitute(a.receiverType) })) })) };
        result.name = type.name + '<' + constructed.args.join(', ') + '>';
        result.qualifiedName = (typeArguments(type.qualifiedName)?.name || type.qualifiedName) + '<' + constructed.args.join(', ') + '>';
        result.genericBinding = true;
        const bindingInputs = [...type.bases, ...Object.values(type.fields), ...type.properties.map(p=>p.type),
          ...(type.contextSets||[]).flatMap(s=>[s.contextType,s.entity]), ...(type.contextFieldBindings||[]).map(s=>s.contextType), ...(type.constructorBindings||[]).map(s=>s.implementation),
          ...type.methods.flatMap(m=>[m.returnType,...m.parameterTypes,...m.calls.flatMap(c=>[c.receiverType,...c.argumentTypes,...c.genericArguments,c.constructedType]),...m.accesses.map(a=>a.receiverType)])].filter(v=>typeof v==='string');
        // This syntax substitution is not a semantic type binder. A parameter
        // spelling in a namespace/alias, tuple label or value name is not proof
        // that the token denotes the generic parameter; retain the old cap.
        result.genericSubstitutionUnverified = type.typeParameters.some(p=>!/^[A-Za-z_]\w*$/.test(p)||
          bindingInputs.some(value=>new RegExp('(?:[.:]\\s*@?'+p+'\\b|\\b@?'+p+'\\s*[.:])').test(value))||
          type.methods.some(m=>m.parameterNames.includes(p)||m.parameterTypes.some(value=>value.includes('(')&&new RegExp('\\b'+p+'\\b').test(value))));
        result.closedGenericBinding = !result.genericSubstitutionUnverified && constructed.args.every(arg => resolve(arg, context).length === 1 &&
          !resolve(arg, context)[0].typeParameters?.length && resolve(arg, context)[0].kind === 'ClassDeclaration');
        const satisfiesConstraint = (param, argument) => {
          const matches = resolve(argument, context);
          if (type.semantic?.genericReferenceParameters?.includes(param) &&
              (matches.length !== 1 || matches[0].kind !== 'ClassDeclaration' || matches[0].typeParameters?.length)) return false;
          const constraints = type.genericConstraints?.[param] || [];
          if (!constraints.length) return true;
          if (matches.length !== 1 || matches[0].kind !== 'ClassDeclaration' || matches[0].isAbstract || matches[0].typeParameters?.length) return false;
          const argType = matches[0];
          for (const raw of constraints) {
            const c = clean(raw).replace(/\?$/, '');
            if (c === 'class' || c === 'notnull') continue;
            if (c === 'struct' || c === 'unmanaged' || c === 'default') return false;
            if (c === 'new()') {
              if (argType.diConstructors?.length && !argType.diConstructors.some(ctor => ctor.public && ctor.simple && ctor.parameters.length === 0)) return false;
              continue;
            }
            const cMatches = resolve(c, type);
            if (cMatches.length !== 1 || cMatches[0].typeParameters?.length) return false;
            const targetConstraint = cMatches[0];
            const implementsConstraint = hierarchy(argType).some(owner => owner === targetConstraint ||
              (owner.bases || []).some(b => resolve(b, owner).some(i => hierarchy(i).includes(targetConstraint))));
            if (!implementsConstraint) return false;
          }
          return true;
        };
        result.genericConstraintUnverified = Boolean(type.genericConstraintSyntaxUnverified) ||
          (type.typeParameters || []).some((p, idx) => !satisfiesConstraint(p, constructed.args[idx]));
        if (result.closedGenericBinding) for (const method of result.methods) method.semantic = { ...method.semantic,
          sourceIdentity: method.semantic?.sourceIdentity || method.semantic?.sourceGenericIdentity };
        instantiated.set(key, result);
      }
      return instantiated.get(key);
    });
    }
    const exact = (typeIndexes.exact.get(name) || []).slice();
    if (name.includes('.')) return exact;
    const simple = getTypeIndexes(types).byName.get(name) || [];
    const ns = (typeArguments(context?.qualifiedName || '')?.name || context?.qualifiedName)?.split('.').slice(0, -1).join('.');
    const nsParts = ns ? ns.split('.') : [];
    const enclosingNs = nsParts.map((_, i) => nsParts.slice(0, i + 1).join('.')).reverse().concat('');
    const lexicalKey = context?.file + ':' + context?.column;
    if (!lexicalScopes.has(lexicalKey)) lexicalScopes.set(lexicalKey,
      Number.isInteger(context?.column) && sources.has(context.file)
        ? scopedUsings(sources.get(context.file), context.column).directives : null);
    const lexical = lexicalScopes.get(lexicalKey);
    // C# searches enclosing namespaces from the nearest scope outwards.
    // Do not merge a nearer declaration with an outer homonym.
    for (const scope of enclosingNs) {
      const local = simple.filter(t => clean(typeArguments(t.qualifiedName)?.name || t.qualifiedName) === (scope ? scope + '.' : '') + name);
      if (local.length) return local;
      if (lexical) {
        const imports = lexical.filter(d => !d.static && !d.global && d.namespace === scope).map(d => d.name);
        if (!scope) imports.push(...getGlobalUsings(context));
        const imported = simple.filter(t => imports.includes(t.qualifiedName.split('.').slice(0, -1).join('.')));
        if (imported.length) return imported;
      }
    }
    const contextUsings = [
      ...(context?.usings || []),
      ...getPartialDeclarations(context).flatMap(p => p.usings || []),
      ...getGlobalUsings(context)
    ];
    const visible = lexical ? [] : simple.filter(t => contextUsings.includes(t.qualifiedName.split('.').slice(0, -1).join('.')));
    // Legacy syntax-only fixtures may omit the registration file's using
    // context. Keep that historical DI candidate lookup, without allowing a
    // source entity/context (or any semantic run) to borrow an invisible type.
    return visible.length ? visible : !catalog.semanticProjects && !context.qualifiedName ? simple : [];
  }
  function getPartialDeclarations(type) {
    if (!type || typeof type !== 'object') return [];
    const raw = type.qualifiedName || type.name;
    if (!raw || typeof raw !== 'string') return [];
    const baseName = clean(typeArguments(raw)?.name || raw);
    const proj = type.file ? project(type.file) : null;
    return (typeIndexes.partial.get(baseName) || []).filter(t => {
      if (t === type || (t.file && t.file === type.file && t.line === type.line)) return false;
      const tRaw = t.qualifiedName || t.name;
      if (!tRaw || typeof tRaw !== 'string') return false;
      const tBaseName = clean(typeArguments(tRaw)?.name || tRaw);
      return tBaseName === baseName && (!proj || !t.file || project(t.file) === proj);
    });
  }
  function hierarchy(type, seen = new Set()) {
    if (!type || seen.has(type)) return [];
    seen.add(type);
    const partials = getPartialDeclarations(type);
    const allSelf = [type];
    for (const p of partials) {
      if (!seen.has(p)) {
        seen.add(p);
        allSelf.push(p);
      }
    }
    const baseTypes = [];
    for (const p of allSelf) {
      for (const b of (p.bases || [])) {
        for (const resolved of resolve(b, p)) {
          if (p.kind === 'InterfaceDeclaration' || resolved.kind !== 'InterfaceDeclaration') {
            for (const h of hierarchy(resolved, seen)) {
              baseTypes.push(h);
            }
          }
        }
      }
    }
    return [...allSelf, ...baseTypes];
  }
  function openGenericDirectImplements(implDef, contractDef) {
    if (!implDef || !contractDef || implDef.kind !== 'ClassDeclaration' || implDef.isAbstract ||
        !implDef.typeParameters?.length || implDef.typeParameters.length !== contractDef.typeParameters?.length) return false;
    const classOwners = hierarchy(implDef).filter(t => t.kind === 'ClassDeclaration' && t.typeParameters?.length === implDef.typeParameters.length);
    const direct = classOwners.flatMap(owner => (owner.bases || []).map(b => ({ owner, b }))).filter(({ owner, b }) => {
      const parsed = typeArguments(clean(b));
      return parsed && resolve(parsed.name, owner).includes(contractDef);
    });
    if (direct.length !== 1) return false;
    const directArgs = typeArguments(clean(direct[0].b))?.args;
    if (!directArgs || directArgs.length !== direct[0].owner.typeParameters.length ||
        !directArgs.every((a, i) => a === direct[0].owner.typeParameters[i])) return false;
    const indirect = classOwners.flatMap(owner => (owner.bases || []).map(b => ({ owner, b }))).filter(({ owner, b }) =>
      !(owner === direct[0].owner && b === direct[0].b) &&
      resolve(typeArguments(clean(b))?.name || clean(b), owner).some(t => t.kind === 'InterfaceDeclaration' &&
        hierarchy(t).some(h => (h.bases || []).some(hb => resolve(typeArguments(clean(hb))?.name || clean(hb), h).includes(contractDef)))));
    return indirect.length === 0;
  }
  function registrationTargets(registration, receiver) {
    const contract=typeArguments(clean(registration.contract)),requested=typeArguments(clean(receiver.qualifiedName));
    if(contract && contract.args.every(a=>!a) && requested) {
      const definitions=resolve(contract.name,registration);
      const definition=resolve(requested.name,receiver);
      if(definitions.length!==1||definition.length!==1||definitions[0]!==definition[0]||definitions[0].typeParameters?.length!==requested.args.length)return [];
      const implementation=typeArguments(clean(registration.implementation));
      if(!implementation||!implementation.args.every(a=>!a)||implementation.args.length!==requested.args.length)return [];
      const implDefs=resolve(implementation.name,registration);
      const directProven=implDefs.length===1&&openGenericDirectImplements(implDefs[0],definitions[0]);
      return resolve(implementation.name+'<'+requested.args.join(',')+'>',registration).map(t => {
        if (!directProven) t.openGenericContractUnverified = true;
        return t;
      });
    }
    return resolve(registration.contract,registration).includes(receiver)?resolve(registration.implementation,registration):[];
  }
  function mediatorCandidates(call, owner, compositionProject) {
    if (call.name !== 'Send' || ![1, 2].includes(call.argumentCount)) return null;
    const mediators = resolve(call.receiverType, owner);
    const contract = mediators.flatMap(t => hierarchy(t).flatMap(t => t.methods.filter(m => m.name === 'Send' &&
      m.parameterCount === 1 && typeArguments(clean(m.parameterTypes[0]))?.name.split('.').at(-1) === 'IRequest')));
    const packageMediator = registeredMediatR(call, owner, catalog, sources, project);
    if (call.argumentCount === 2 && (!packageMediator || call.semantic?.argumentTypes?.[1] !== 'System.Threading.CancellationToken')) return null;
    if (!contract.length && !packageMediator) return null;
    const commands = resolve(call.constructedType || call.argumentTypes?.[0], owner);
    if (commands.length !== 1) return [];
    const command = commands[0];
    const requests = command.bases.map(typeArguments).filter(t => t?.name.split('.').at(-1) === 'IRequest' && t.args.length === 1);
    if (requests.length !== 1) return [];
    const handlers = types.filter(t => t.kind !== 'InterfaceDeclaration' && t.bases.some(base => {
      const request = typeArguments(clean(base));
      return request?.name.split('.').at(-1) === 'IRequestHandler' && request.args.length === 2 &&
        resolve(request.args[0], t).includes(command) && normalizedType(request.args[1]) === normalizedType(requests[0].args[0]);
    }));
    // Type shape alone cannot prove dispatch. Keep source-defined/reflection
    // mediators as candidates and require an explicit handler registration.
    return handlers.flatMap(type => {
      if (packageMediator) return type.methods.filter(m => m.name === 'Handle' &&
        resolve(m.parameterTypes[0], type).includes(command) &&
        (m.parameterCount === 1 || m.parameterCount === 2 && /^(?:System\.Threading\.)?CancellationToken$/.test(m.parameterTypes[1])))
        .map(method => ({type, method}));
      const di = registrations.filter(r => inComposition(r, compositionProject) && resolve(r.implementation,r).includes(type));
      return di.length ? methods(type, { name:'Handle', argumentCount:1, argumentTypes:[command.qualifiedName] }) : [];
    });
  }
  function methods(type, call) {
    const isExtensionInvocation = (m) => {
      if (!m.isExtension || !call.receiver) return false;
      const rawRecv = (call?.receiver || '').replace(/^this\./, '');
      const root = rawRecv.split(/[.(]/)[0];
      const isClassStaticCall = type && (type.name === root || clean(type.qualifiedName) === clean(rawRecv));
      return !isClassStaticCall;
    };
    const count = call?.semantic?.status === 'RESOLVED' ? call.semantic.target.parameterTypes.length : call?.argumentCount;
    const matchArity = (m, c) => {
      if (c === undefined) return true;
      const isExt = isExtensionInvocation(m);
      const targetCount = isExt ? c + 1 : c;
      if (m.parameterCount === targetCount) return true;
      const req = m.requiredParameterCount ?? m.parameterCount;
      if (m.hasParams) return targetCount >= req;
      return targetCount >= req && targetCount <= m.parameterCount;
    };
    const selfPartials = new Set([type, ...getPartialDeclarations(type)]);
    const hTypes = call?.receiver === 'base'
      ? hierarchy(type).filter(t => !selfPartials.has(t))
      : hierarchy(type);
    const candidates = hTypes.flatMap(t => t.methods.filter(m => m.name === call?.name && matchArity(m, count)).map(m => ({ type: t, method: m })));
    if ((call.semantic?.status === 'RESOLVED' || call.semantic?.sourceBound || call.semantic?.sourceDispatchSignatureBound) &&
        (call.semantic.target || call.semantic.observedTarget)?.file) {
      const target = call.semantic.target || call.semantic.observedTarget;
      const bound = candidates.filter(c => c.type.file === target.file && c.method.line === target.line &&
        c.method.parameterTypes.length === target.parameterTypes.length && c.method.parameterTypes.every((p,i) => normalizedType(p) === normalizedType(target.parameterTypes[i])));
      if (bound.length) return bound;
    }
    const compatible = candidates.filter(({ method }) => {
      const offset = isExtensionInvocation(method) ? 1 : 0;
      return (call.argumentTypes || []).every((argument, index) => {
        const named = call.argumentNames?.[index];
        const position = named ? method.parameterNames.indexOf(named) : index + offset;
        if (position < 0) return false;
        const actual = normalizedType(argument), expected = normalizedType(method.parameterTypes?.[position]);
        if (!actual || !expected || actual === expected || expected === 'object') return true;
        // Only reject source-certain primitive mismatches; user types may convert.
        // Numeric conversions stay candidates until a unique exact match is found.
        return !(primitive(actual) && primitive(expected) && ([actual, expected].includes('string') || [actual, expected].includes('bool')));
      });
    });
    const exact = compatible.filter(({ method }) => {
      const isExt = isExtensionInvocation(method);
      const expectedCount = isExt ? Math.max(0, method.parameterCount - 1) : method.parameterCount;
      const offset = isExt ? 1 : 0;
      return (call.argumentTypes || []).length === expectedCount &&
        (call.argumentTypes || []).every((argument, index) => {
          const position = call.argumentNames?.[index] ? method.parameterNames.indexOf(call.argumentNames[index]) : index + offset;
          return argument && normalizedType(argument) === normalizedType(method.parameterTypes?.[position]);
        });
    });
    // Without a semantic model, unknown/user conversions cannot justify ranking.
    const selected = exact.length ? exact : compatible;
    // Interface dispatch supplies a contract signature rather than the body.
    // Collapse an inherited generic slot only for a proven forwarding override.
    return selected.filter(base => !selected.some(derived => derived !== base &&
      derived.method.isOverride && derived.method.semantic?.sourceIdentity &&
      hierarchy(derived.type).includes(base.type) && hierarchy(derived.type).some(t => t.closedGenericBinding) &&
      derived.method.parameterTypes.length === base.method.parameterTypes.length &&
      derived.method.parameterTypes.every((p, i) => normalizedType(p) === normalizedType(base.method.parameterTypes[i])) &&
      plainBaseForwarder(derived.type, derived.method)));
  }
  function plainBaseForwarder(type, method) {
    const facts = declarationFacts(sources, type, method);
    if (type.syntaxErrors || !(method.semantic?.sourceIdentity || method.semantic?.sourceGenericIdentity) ||
        !facts.verified || !method.isOverride || facts.byRefParameters || method.calls.length !== 1) return false;
    const call = method.calls[0];
    if (call.receiver !== 'base' || call.name !== method.name || call.genericArguments.length ||
        call.argumentCount !== method.parameterCount) return false;
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const invocation = 'base\\s*\\.\\s*' + escape(method.name) + '\\s*\\(\\s*' +
      method.parameterNames.map(escape).join('\\s*,\\s*') + '\\s*\\)\\s*;';
    const text = declarationText(sources.get(type.file) || '').slice(method.column);
    const body = text.slice(text.search(/\{|=>/));
    return new RegExp('^(?:=>\\s*(?:await\\s+)?' + invocation + '|\\{\\s*return\\s+(?:await\\s+)?' + invocation + '\\s*\\})').test(body);
  }
  function closedGenericDispatch(call, candidate) {
    if (!(call.semantic?.sourceDispatchSignatureBound || call.semantic?.status === 'RESOLVED') || !candidate.method.semantic?.sourceIdentity) return false;
    const ancestors = hierarchy(candidate.type);
    const genericOwner = ancestors.find(t => t.closedGenericBinding);
    if (!genericOwner || candidate.method.isOverride && !plainBaseForwarder(candidate.type, candidate.method)) return false;
    if (call.receiver === 'base') return true; // Explicit base dispatch is non-virtual.
    const sameDeclaration = (a, b) => a.file === b.file && a.column === b.column;
    const inheritedSlots = ancestors.flatMap(t => t.methods.filter(m => m.name === candidate.method.name).map(m => ({type:t, method:m})));
    // Every possible source override must preserve the same operation/arguments.
    // Compare declarations too: GenericChild<T> can be closed at runtime even
    // when no GenericChild<Kart> instance appears in the source catalog.
    return types.filter(t => hierarchy(t).some(h => sameDeclaration(h, candidate.type) || sameDeclaration(h, genericOwner))).every(t =>
      t.methods.filter(m => m.name === candidate.method.name &&
        !inheritedSlots.some(s => sameDeclaration(s.type, t) && s.method.column === m.column)).every(m => plainBaseForwarder(t, m)));
  }
  function methodLink(kind, target, confidence, reasons) {
    if (target.type.metadataOnly) return link(kind, target.type.file, target.method.line,
      'DLL: ' + target.type.assembly + '!' + target.type.qualifiedName + '.' + target.method.signature, confidence,
      [...reasons, 'DLL_METADATA', 'DLL_METHOD_IDENTITY', 'DLL_BODY_UNAVAILABLE', target.method.line ? 'PDB_SEQUENCE_POINT' : 'SOURCE_LINE_UNAVAILABLE']);
    if (reasons.includes('PACKAGE_REFERENCES_PARTIAL') || catalog.semanticProjects?.some(p => p.status === 'PACKAGE_REFERENCES_PARTIAL' && project(p.file) === project(target.type.file))) {
      confidence = Math.min(confidence, .92);
      reasons = [...new Set([...reasons, 'PACKAGE_REFERENCES_PARTIAL'])];
    }
    return link(kind, target.type.file, target.method.line, target.type.name + '.' + target.method.signature,
      target.type.syntaxErrors ? Math.min(.35, confidence) : confidence,
      [...reasons, 'ROSLYN_SYNTAX', target.method.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : reasons.includes('MEDIATOR_HANDLER_UNIQUE') || target.method.semantic?.sourceIdentity && (reasons.includes('SOURCE_CALL_REFERENCE_INDEPENDENT') || reasons.includes('SOURCE_INTERFACE_CONSTRUCTION_BINDING_PROVEN')) ? 'ROSLYN_SOURCE_DECLARATION_INDEPENDENT' : 'TYPE_SEMANTICS_UNVERIFIED', ...(target.type.syntaxErrors ? ['CSHARP_SYNTAX_ERRORS'] : [])]);
  }
  function receiverTypeOf(receiver, target, declaredType) {
    if (declaredType) return declaredType;
    const raw = (receiver || '').replace(/^this\./, '');
    const root = raw.split(/[.(\[]/)[0];
    if (root) {
      const propOrField = target?.type?.fields?.[root] ||
        hierarchy(target?.type).map(t => t.fields?.[root]).find(Boolean) ||
        getPartialDeclarations(target?.type).map(t => t.fields?.[root]).find(Boolean) ||
        (target?.type?.properties || []).find(p => p.name === root)?.type ||
        getPartialDeclarations(target?.type).flatMap(t => t.properties || []).find(p => p.name === root)?.type ||
        hierarchy(target?.type).flatMap(t => t.properties || []).find(p => p.name === root)?.type ||
        ((target?.method?.parameterNames || []).indexOf(root) >= 0 ? target.method.parameterTypes[(target.method.parameterNames || []).indexOf(root)] : null);
      if (propOrField) return propOrField;

      const ctrlProp = controllerPropertyType(receiver, target);
      if (ctrlProp) return ctrlProp;

      if ((raw === 'Guard.Against' || raw === 'Ardalis.GuardClauses.Guard.Against') &&
          !isLocalOrMember('Guard', target) && !isSourceDeclaredType('Guard') && !isSourceDeclaredType('IGuardClause')) {
        return 'Ardalis.GuardClauses.IGuardClause';
      }
      if ((raw === 'UrlEncoder.Default' || raw === 'System.Text.Encodings.Web.UrlEncoder.Default') &&
          !isLocalOrMember('UrlEncoder', target) && !isSourceDeclaredType('UrlEncoder')) {
        return 'System.Text.Encodings.Web.UrlEncoder';
      }
      if ((raw === 'HtmlEncoder.Default' || raw === 'System.Text.Encodings.Web.HtmlEncoder.Default') &&
          !isLocalOrMember('HtmlEncoder', target) && !isSourceDeclaredType('HtmlEncoder')) {
        return 'System.Text.Encodings.Web.HtmlEncoder';
      }
    }

    // MED-5 / COV75: zincirleme BCL cagri veya arayuz donus tipli metot cagrisi alicisi
    if (raw.includes('(')) {
      const chained = inferChainedPlatformType(receiver, target);
      if (chained) return chained;
      if (!root) return null;
      const matchingMethod = (target?.type?.methods || []).find(m => m.name === root) ||
        hierarchy(target?.type).flatMap(t => t.methods || []).find(m => m.name === root) ||
        getPartialDeclarations(target?.type).flatMap(t => t.methods || []).find(m => m.name === root) ||
        types.flatMap(t => t.methods || []).find(m => m.name === root);
      if (matchingMethod?.returnType && matchingMethod.returnType !== 'void') {
        return matchingMethod.returnType;
      }
    }

    return null;
  }
  function resolveContexts(rType, ownerType, receiver) {
    const direct = resolve(rType, ownerType).filter(isContext);
    if (direct.length) return direct;
    if (/^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore)\.)?(?:Identity)?DbContext$/.test(clean(typeArguments(rType)?.name || rType)) &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].includes('DbContext') &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].includes('IdentityDbContext')) {
      const proj = ownerType?.file ? project(ownerType.file) : null;
      const candidates = types.filter(t => (!proj || !t.file || project(t.file) === proj) &&
        t.kind === 'ClassDeclaration' && !t.isAbstract && isContext(t));
      const field = (receiver || '').replace(/^this\./, '');
      const inputs = hierarchy(ownerType).flatMap(t => (t.contextFieldBindings || [])
        .filter(b => b.field === field).flatMap(b => resolve(b.contextType, t).filter(isContext)));
      if (candidates.length === 1 && inputs.length === 1 && inputs[0] === candidates[0]) return candidates;
    }
    return [];
  }
  function dbsets(target) {
    const declared = (target.method.accesses || []).flatMap(a => {
      const rType = receiverTypeOf(a.receiver, target, a.receiverType);
      return rType ? resolve(rType, target.type).flatMap(context =>
        hierarchy(context).flatMap(owner => (owner.properties || []).filter(p => p.name === a.name && generic(p.type, 'DbSet')).map(property => ({ context, owner, property, entity: generic(property.type, 'DbSet'), access: a })))) : [];
    });
    // Set<T>() is an EF entity access even without a declared DbSet property.
    const sets = target.method.calls.filter(c => c.name === 'Set' && c.argumentCount === 0 && c.genericArguments?.length === 1)
      .flatMap(c => {
        const rType = receiverTypeOf(c.receiver, target, c.receiverType);
        return rType ? resolveContexts(rType, target.type, c.receiver).map(context => ({ context, owner: context,
          property: { name: 'Set<' + c.genericArguments[0] + '>()', type: 'DbSet<' + c.genericArguments[0] + '>', line: c.line },
          entity: c.genericArguments[0], access: c, setCall: true })) : [];
      });
    const contextEntities = target.method.calls.filter(c => /^(?:Add|Update|Remove|Attach)(?:Async|Range|RangeAsync)?$/.test(c.name))
      .flatMap(c => {
        const rType = receiverTypeOf(c.receiver, target, c.receiverType);
        const isRange = /Range(?:Async)?$/.test(c.name);
        return rType ? resolveContexts(rType, target.type, c.receiver).flatMap(context => (c.argumentTypes || []).filter(Boolean).flatMap(rawEntity => {
          const entity = isRange ? (typeArguments(clean(rawEntity))?.args?.[0] || (rawEntity.endsWith('[]') ? rawEntity.slice(0, -2) : rawEntity)) : rawEntity;
          return hierarchy(context).flatMap(owner => (owner.properties || []).filter(p => generic(p.type, 'DbSet') &&
            resolve(generic(p.type, 'DbSet'), owner).some(t => resolve(entity, target.type).includes(t))).map(property => ({ context, owner, property, entity: generic(property.type, 'DbSet'), access: c })));
        })) : [];
      });
    const contextFinds=target.method.calls.filter(c=>/^(?:Find|FindAsync)$/.test(c.name)&&c.genericArguments?.length===1)
      .flatMap(c=>{
        const rType = receiverTypeOf(c.receiver, target, c.receiverType);
        return rType ? resolveContexts(rType,target.type,c.receiver).flatMap(context=>hierarchy(context).flatMap(owner=>(owner.properties||[])
          .filter(p=>generic(p.type,'DbSet')&&resolve(generic(p.type,'DbSet'),owner).some(t=>resolve(c.genericArguments[0],target.type).includes(t)))
          .map(property=>({context,owner,property,entity:generic(property.type,'DbSet'),access:c})))) : [];
      });
    const allContextSets = [...(target.type.contextSets||[]), ...hierarchy(target.type).flatMap(t=>t.contextSets||[])];
    const cached=allContextSets.flatMap(binding=>target.method.calls.filter(c=>(c.receiver.replace(/^this\./,'')===binding.field||(c.queryRoot||'').replace(/^this\./,'')===binding.field)&&(generic(c.receiverType,'DbSet')||!c.receiverType))
      .flatMap(call=>resolveContexts(binding.contextType,target.type,binding.contextField).map(context=>({context,owner:context,
        property:{name:'Set<'+binding.entity+'>()',type:'DbSet<'+binding.entity+'>',line:binding.line},entity:binding.entity,access:call,setCall:true,cachedField:true,contextField:binding.contextField}))));
    const result = [...declared, ...sets, ...contextEntities,...contextFinds,...cached].flatMap(db => {
      if (!db.setCall) return [db];
      const entities = resolve(db.entity, target.type);
      const properties = hierarchy(db.context).flatMap(owner => (owner.properties || []).filter(p => generic(p.type, 'DbSet') &&
        resolve(generic(p.type, 'DbSet'), owner).some(e => entities.includes(e))).map(property => ({ ...db, owner, property, entity: generic(property.type, 'DbSet'), setCall: false, viaSet: true })));
      return properties.length ? properties : [{ ...db, entity: entities.length === 1 ? entities[0].qualifiedName : db.entity }];
    });
    return result.filter((db, i) => result.findIndex(other => other.context === db.context && other.owner === db.owner &&
      other.property.name === db.property.name && other.entity === db.entity) === i);
  }
  function isContext(type) {
    return hierarchy(type).some(t => (t.properties || []).some(p => generic(p.type, 'DbSet')) ||
      (t.bases || []).some(b => ['DbContext', 'Microsoft.EntityFrameworkCore.DbContext', 'System.Data.Entity.DbContext', 'IdentityDbContext', 'Microsoft.AspNetCore.Identity.EntityFrameworkCore.IdentityDbContext'].includes(clean(typeArguments(b)?.name || b))));
  }
  function isDbContextFieldType(fieldType, ownerType) {
    const cleaned = clean(typeArguments(fieldType)?.name || fieldType);
    if (!cleaned) return false;
    const contextBase = /^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore)\.)?(?:Identity)?DbContext$/;
    const resolved = resolve(fieldType, ownerType);
    if (resolved.length) return resolved.length === 1 && hierarchy(resolved[0]).some(t =>
      (t.bases || []).some(base => contextBase.test(clean(typeArguments(base)?.name || base))));
    if (contextBase.test(cleaned) &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].includes('DbContext') &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].includes('IdentityDbContext')) return true;
    return false;
  }
  function isDbFieldType(fieldType, ownerType) {
    const cleaned = clean(fieldType);
    if (!cleaned) return false;
    if (resolve(cleaned, ownerType).some(isContext)) return true;
    if (/^(?:Microsoft\.EntityFrameworkCore\.)?DbContext$/.test(cleaned) &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].includes('DbContext')) return true;
    if (/^(?:(?:System\.Data\.)?IDbConnection|(?:System\.Data\.Common\.)?DbConnection|(?:(?:System|Microsoft)\.Data\.SqlClient\.)?SqlConnection)$/.test(cleaned) &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].some(n => ['IDbConnection', 'DbConnection', 'SqlConnection', 'System', 'Microsoft'].includes(n))) return true;
    return false;
  }
  function unitOfWorkContract(type) {
    if (!type) return false;
    return hierarchy(type).some(owner => /UnitOfWork(?:<.*>)?$/i.test(clean(owner.name)) ||
      (owner.bases || []).some(base => /UnitOfWork(?:<.*>)?$/i.test(clean(typeArguments(base)?.name || base))));
  }
  function persistenceMethodBody(target) {
    if (!Number.isInteger(target?.method?.column)) return null;
    const text = declarationText(sources.get(target.type.file) || '').slice(target.method.column);
    const openParen = text.indexOf('(');
    if (openParen < 0) return null;
    let pDepth = 0, afterParams = -1;
    for (let i = openParen; i < text.length; i++) {
      if (text[i] === '(') pDepth++;
      else if (text[i] === ')' && --pDepth === 0) { afterParams = i + 1; break; }
    }
    if (afterParams < 0) return null;
    const rest = text.slice(afterParams);
    const braceIdx = rest.indexOf('{');
    const arrowIdx = rest.indexOf('=>');
    const semiIdx = rest.indexOf(';');
    if (arrowIdx >= 0 && (braceIdx < 0 || arrowIdx < braceIdx) && (semiIdx < 0 || arrowIdx < semiIdx)) {
      return semiIdx > arrowIdx ? rest.slice(arrowIdx + 2, semiIdx).trim() : null;
    }
    if (braceIdx < 0 || (semiIdx >= 0 && semiIdx < braceIdx)) return null;
    let depth = 1, end = braceIdx + 1;
    for (; end < rest.length && depth; end++) {
      if (rest[end] === '{') depth++;
      else if (rest[end] === '}') depth--;
    }
    return depth === 0 ? rest.slice(braceIdx + 1, end - 1).trim() : null;
  }
  function dbContextPersistenceMethod(target, implementation) {
    const owners = [...hierarchy(target.type), ...getPartialDeclarations(target.type),
      ...(implementation ? [...hierarchy(implementation), ...getPartialDeclarations(implementation)] : [])];
    const isDbHolderType = (fType, owner) =>
      isDbContextFieldType(fType, owner) ||
      isDbContextFieldType(fType, target.type) ||
      (implementation && isDbContextFieldType(fType, implementation)) ||
      Boolean(generic(clean(fType), 'DbSet'));
    const fields = Object.assign({}, ...owners.map(t => t.fields || {}));
    const dbHolders = new Set(Object.entries(fields)
      .filter(([, fType]) => isDbHolderType(fType, target.type))
      .map(([name]) => name));
    for (const owner of owners) {
      for (const b of owner.contextFieldBindings || []) {
        if (b.field && isDbHolderType(b.contextType, owner)) dbHolders.add(b.field);
      }
      for (const ctor of owner.diConstructors || []) {
        for (const decl of ctor.declarations || []) {
          if (decl.name && isDbHolderType(decl.type, owner)) dbHolders.add(decl.name);
        }
      }
    }
    if (!dbHolders.size) return false;
    const isUnitOfWork = unitOfWorkContract(target.type) || unitOfWorkContract(implementation);
    const allFieldEntries = Object.entries(fields);
    const allCtorDecls = owners.flatMap(o => (o.diConstructors || []).flatMap(c => c.declarations || []));
    const onlyDbFields = (allFieldEntries.length > 0 || allCtorDecls.length > 0) &&
      allFieldEntries.every(([, fType]) => isDbHolderType(fType, target.type)) &&
      allCtorDecls.every(decl => !decl.type || isDbHolderType(decl.type, target.type));
    if (!isUnitOfWork && (serviceRole(target.type) || (implementation && serviceRole(implementation)) || !onlyDbFields)) return false;
    if (!onlyDbFields) return false;
    const root = receiver => (receiver || '').replace(/^this\./, '').split(/[.(\[]/)[0];
    const held = receiver => dbHolders.has(root(receiver));
    if ([...dataSyntax.declaredTypes, ...dataSyntax.aliases].some(n => ['DbContext', 'IdentityDbContext', 'DbSet'].includes(n))) return false;
    const bodyText = persistenceMethodBody(target);
    if (!bodyText || /\b(?:if|else|switch|case|for|foreach|while|do|try|catch|finally|throw|goto|yield)\b|\?/.test(bodyText)) return false;
    const calls = target.method.calls || [];
    if (!calls.length || (target.method.unreachableCalls || []).length) return false;
    const efCallNames = new Set([
      ...KNOWN_EF_MEMBERS.DbContext,
      ...KNOWN_EF_MEMBERS.DbSet,
      'Set', 'Entry', 'ExecuteUpdate', 'ExecuteUpdateAsync', 'ExecuteDelete', 'ExecuteDeleteAsync',
      'FromSql', 'FromSqlRaw', 'FromSqlInterpolated',
      'Where', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending',
      'AsNoTracking', 'AsTracking', 'AsQueryable', 'Skip', 'Take', 'Select', 'SelectMany',
      'Include', 'ThenInclude', 'Distinct', 'GroupBy', 'AsEnumerable', 'OfType', 'Cast', 'DefaultIfEmpty',
      'ToList', 'ToListAsync', 'ToArray', 'ToArrayAsync',
      'First', 'FirstAsync', 'FirstOrDefault', 'FirstOrDefaultAsync',
      'Single', 'SingleAsync', 'SingleOrDefault', 'SingleOrDefaultAsync',
      'Any', 'AnyAsync', 'Count', 'CountAsync', 'LongCount', 'LongCountAsync'
    ]);
    const allCallsEfOnHeldDb = calls.every(c =>
      !c.semantic?.target?.file &&
      !c.semantic?.observedTarget?.file &&
      !dataSyntax.declaredExtensions.includes(c.name) &&
      efCallNames.has(c.name) &&
      (held(c.receiver) || held(c.queryRoot)));
    if (!allCallsEfOnHeldDb) return false;
    const hasDbSetAccess = dbsets(target).some(db => held(db.contextField || db.access?.receiver));
    if (calls.some(c => held(c.receiver) && (/^SaveChanges(?:Async)?$/.test(c.name) || (c.name === 'Set' && c.argumentCount === 0 && c.genericArguments?.length === 1)))) {
      if (!hasDbSetAccess && !/^(?:return\s+)?(?:await\s+)?(?:this\.)?[A-Za-z_]\w*\.SaveChanges(?:Async)?\s*\([^;{}]*\)\s*(?:\.ConfigureAwait\s*\(\s*(?:true|false)\s*\)\s*)?;?$/.test(bodyText)) return false;
      return 'CONTEXT_CALL';
    }
    // A DbSet-shaped access is a role candidate until its data path is proven.
    return hasDbSetAccess ? 'DBSET' : null;
  }
  function hasClassDbField(target, implementation) {
    const owners = [...hierarchy(target.type), ...getPartialDeclarations(target.type),
      ...(implementation ? [...hierarchy(implementation), ...getPartialDeclarations(implementation)] : [])];
    const fields = Object.assign({}, ...owners.map(t => t.fields || {}));
    return Object.values(fields).some(fType => isDbFieldType(fType, target.type) || (implementation && isDbFieldType(fType, implementation)));
  }
  function usesClassDbField(target, implementation) {
    if (!target.method.calls?.length) return false;
    const owners = [...hierarchy(target.type), ...getPartialDeclarations(target.type),
      ...(implementation ? [...hierarchy(implementation), ...getPartialDeclarations(implementation)] : [])];
    const fields = Object.assign({}, ...owners.map(t => t.fields || {}));
    const dbFields = Object.entries(fields)
      .filter(([, fType]) => isDbFieldType(fType, target.type) || (implementation && isDbFieldType(fType, implementation)))
      .map(([name]) => name);
    if (!dbFields.length) return false;
    const root = receiver => (receiver || '').replace(/^this\./, '').split(/[.(\[]/)[0];
    return target.method.calls.some(c => dbFields.includes(root(c.receiver)) ||
        dbFields.some(f => new RegExp('\\b' + f + '\\b').test(c.expression || ''))) ||
      (target.method.accesses || []).some(a => dbFields.includes(root(a.receiver))) ||
      dbsets(target).some(db => dbFields.includes(root(db.contextField || db.access?.receiver)));
  }
  // Behavioral evidence only upgrades the historical role. Inspect the invoked
  // method, never unrelated methods on a mixed service/data class.
  function serviceRole(type) {
    const name = clean(type?.name || '').replace(/<.*>$/, '');
    if (/(?:Service|Servis)/i.test(name) && !/(?:Repository|Repo|Dal|Depo)/i.test(name)) return true;
    return hierarchy(type).some(owner => (owner.bases || []).some(base =>
      resolve(base, owner).filter(t => t.kind === 'InterfaceDeclaration').some(contract =>
        hierarchy(contract).some(t => {
          const cName = clean(t.name).replace(/<.*>$/, '');
          return /^I.*(?:Service|Servis)/i.test(cName) && !/(?:Repository|Repo|Dal|Depo)/i.test(cName);
        }))));
  }
  function isPureHttpClientWrapper(candidate, implementation, hasContinuation) {
    if (!hasContinuation || candidate.type.metadataOnly || candidate.type.syntaxErrors) return false;
    if (repositoryName(candidate.type.name) || isControllerBase(candidate.type)) return false;
    if (serviceRole(candidate.type) || serviceRole(implementation)) return false;
    const calls = candidate.method.calls || [];
    const httpCalls = calls.filter(c => c.http);
    if (httpCalls.length !== 1) return false;
    const httpCall = httpCalls[0];
    const onlyHttpAndSetup = calls.every(c => c === httpCall ||
      (httpCall.http.factory && c.name === 'CreateClient' && c.line === httpCall.http.setupLine && c.column === httpCall.http.setupColumn && c.spanLength === httpCall.http.setupSpanLength) ||
      ['EnsureSuccessStatusCode', 'ReadFromJsonAsync', 'ReadAsStringAsync', 'ReadAsByteArrayAsync'].includes(c.name));
    if (!onlyHttpAndSetup) return false;
    const rawFile = sources.get(candidate.type.file) || '';
    if (!Number.isInteger(candidate.method.column)) return false;
    const noComments = rawFile.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, m => m.replace(/[^\r\n]/g, ' '));
    const fromMethod = noComments.slice(candidate.method.column);
    const bodyIdx = fromMethod.search(/\{|=>/);
    if (bodyIdx < 0) return false;
    const body = fromMethod.slice(bodyIdx);
    const expr = (httpCall.expression || '').trim();
    if (!expr) return false;
    for (const interp of expr.matchAll(/\{([^}]+)\}/g)) {
      if (!/^\s*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*$/.test(interp[1])) return false;
    }
    const maskedExpr = declarationText(expr);
    if (/[+\-*/%?]|\b(?:if|switch|for|foreach|while)\b/.test(maskedExpr)) return false;
    const escExpr = expr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    const setupPrefix = httpCall.http.factory
      ? '(?:(?:var|[A-Za-z_][\\w.<>?]*)\\s+[A-Za-z_]\\w*\\s*=\\s*[A-Za-z_][\\w.]*\\.CreateClient\\s*\\([^;{}]*\\)\\s*;\\s*)?'
      : '';
    const directBody = new RegExp('^(?:=>\\s*(?:await\\s+)?' + escExpr + '\\s*;|\\{\\s*' + setupPrefix + '(?:return\\s+)?(?:await\\s+)?' + escExpr + '\\s*;\\s*\\}|\\{\\s*' + setupPrefix + '(?:var|[A-Za-z_][\\w.<>?]*)\\s+([A-Za-z_]\\w*)\\s*=\\s*(?:await\\s+)?' + escExpr + '\\s*;\\s*(?:\\1\\.EnsureSuccessStatusCode\\s*\\(\\s*\\)\\s*;\\s*)?(?:return\\s+(?:\\1(?:\\.IsSuccessStatusCode)?|(?:await\\s+)?\\1\\.Content\\.(?:ReadFromJsonAsync\\s*<[^>]+>|ReadAsStringAsync|ReadAsByteArrayAsync)\\s*\\([^;{}]*\\))\\s*;\\s*)?\\})');
    return directBody.test(body);
  }
  function repositoryMethod(target, seen = new Set()) {
    const key = target.type.file + ':' + target.type.qualifiedName + ':' + target.method.line + ':' + target.method.signature;
    if (seen.has(key) || seen.size > 12) return false;
    const next = new Set(seen).add(key);
    const fields = Object.assign({}, ...hierarchy(target.type).map(t => t.fields || {}));
    const root = receiver => (receiver || '').replace(/^this\./, '').split(/[.(\[]/)[0];
    const held = receiver => Object.hasOwn(fields, root(receiver));
    const efNames = new Set([...KNOWN_EF_MEMBERS.DbContext, ...KNOWN_EF_MEMBERS.DbSet]);
    const dataCalls = target.method.calls.filter(c => efNames.has(c.name) &&
      !c.semantic?.target?.file && !dataSyntax.declaredExtensions.includes(c.name));
    const efVisible = target.type.usings.includes('Microsoft.EntityFrameworkCore') || target.type.usings.includes('System.Data.Entity') || target.type.usings.includes('Microsoft.AspNetCore.Identity.EntityFrameworkCore') || Object.values(fields).some(t => t.startsWith('Microsoft.EntityFrameworkCore.') || t.startsWith('System.Data.Entity.'));
    if (efVisible && ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].some(n => ['DbContext', 'IdentityDbContext', 'DbSet'].includes(n)) && (
      dbsets(target).some(db => held(db.contextField || db.access.receiver) &&
        hierarchy(db.context).some(t => t.bases.some(b => /^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore)\.)?(?:Identity)?DbContext$/.test(clean(typeArguments(b)?.name || b)))) &&
        dataCalls.some(c => held(c.receiver) && root(c.receiver) === root(db.contextField || db.access.receiver))) ||
      dataCalls.some(c => held(c.receiver) && generic(fields[root(c.receiver)], 'DbSet')))) return true;
    const sql = appendSqlData(target, dataSyntax, {link, missing, hasDapperBinary:catalog.hasDapperBinary, projectAllowed:false});
    // The SQL recognizer already checks the receiver/command identity. A local
    // connection needs no field or constructor parameter; role evidence does
    // not raise the confidence of any SQL/table link.
    if (sql.handled.size) return true;
    const commandTypes = /^(?:(?:System\.Data\.)?IDbCommand|(?:System\.Data\.Common\.)?DbCommand|(?:(?:System|Microsoft)\.Data\.SqlClient\.)?SqlCommand)$/;
    const commandVisible = type => commandTypes.test(type || '') && (type.includes('.') ||
      (type === 'IDbCommand' ? ['System.Data'] : type === 'DbCommand' ? ['System.Data.Common'] : ['System.Data.SqlClient','Microsoft.Data.SqlClient'])
        .some(ns => target.type.usings.includes(ns)));
    if (target.method.calls.some(c => /^Execute(?:Reader|NonQuery|Scalar)(?:Async)?$/.test(c.name) &&
        commandVisible(c.receiverType) && !c.semantic?.target?.file &&
        ![...dataSyntax.declaredTypes, ...dataSyntax.aliases].some(n => ['System','Microsoft','IDbCommand','DbCommand','SqlCommand'].includes(n)))) return true;
    // Follow only unique source-visible static helpers and explicit base calls.
    // An ordinary service delegation or an unknown helper proves no data role.
    return target.method.calls.some(call => {
      if (call.semantic?.status === 'AMBIGUOUS') return false;
      const baseCall = call.receiver === 'base';
      const owners = baseCall ? [target.type] : resolve(call.receiver, target.type);
      const candidates = owners.flatMap(owner => methods(owner, call)).filter(c => !c.type.metadataOnly &&
        !c.type.syntaxErrors && (baseCall || c.method.isStatic && !c.method.isExtension) &&
        (!call.semantic?.target?.file || call.semantic.target.file === c.type.file && call.semantic.target.line === c.method.line) &&
        (baseCall || !call.receiverType || resolve(call.receiverType, target.type).includes(c.type)));
      const unique = candidates.filter((c, i) => candidates.findIndex(other => other.type === c.type && other.method === c.method) === i);
      return unique.length === 1 && repositoryMethod(unique[0], next);
    });
  }
  function appendDatabase(target, links) {
    const caller = indexParent(links);
    const seen = new Set();
    for (const db of dbsets(target)) {
      setIndexParent(links, caller);
      const dataStart = links.length;
      try {
      const key = db.owner.file + ':' + db.property.line + ':' + db.property.name;
      if (seen.has(key)) continue;
      seen.add(key);
      const contextAmbiguous = resolve(db.access.receiverType, target.type).length > 1;
      const dllProofs = (efModel?.contexts || []).filter(c => c.name === db.context.qualifiedName);
      const dllProof = dllProofs.length === 1 && dllProofs[0].status === 'RESOLVED' && dllProofs[0].dllBase?.present && dllProofs[0].dllBase.modelSafe ? dllProofs[0].dllBase : null;
      const metadataContext = hierarchy(db.context).some(t => t.metadataOnly) && !dllProof;
      const unresolvedBaseContext = hierarchy(db.context).some(t => (t.bases || []).some(b => /DbContext(?:<.*>)?$/.test(clean(b)) &&
        !['DbContext', 'Microsoft.EntityFrameworkCore.DbContext', 'System.Data.Entity.DbContext', 'IdentityDbContext', 'Microsoft.AspNetCore.Identity.EntityFrameworkCore.IdentityDbContext'].includes(clean(typeArguments(b)?.name || b)) && !resolve(b, t).length));
      links.push(link('DBSET', db.setCall ? target.type.file : db.owner.file, db.property.line, (db.owner.metadataOnly ? 'DLL: ' + db.owner.assembly + '!' : '') + db.owner.name + '.' + db.property.name + ': ' + db.property.type,
        db.owner.syntaxErrors ? .35 : contextAmbiguous ? .55 : metadataContext || unresolvedBaseContext ? .65 : .94,
        ['DECLARED_CONTEXT_TYPE', db.setCall ? 'CONTEXT_SET_ENTITY_SYNTAX' : 'DBSET_ENTITY_SYNTAX', ...(db.setCall ? ['DBSET_PROPERTY_NOT_DECLARED'] : db.viaSet ? ['CONTEXT_SET_DECLARED_PROPERTY'] : []), 'CALL_SITE_LINE_' + db.access.line, db.access.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : 'TYPE_SEMANTICS_UNVERIFIED', ...(contextAmbiguous ? ['CONTEXT_TYPE_AMBIGUOUS'] : []), ...(metadataContext ? ['DLL_BASE_CONTEXT_EFFECT_UNAVAILABLE'] : dllProof ? dllProof.reasons.filter(r => r !== 'DLL_BASE_SAVECHANGES_SIDE_EFFECT') : []), ...(unresolvedBaseContext ? ['BASE_CONTEXT_TYPE_UNRESOLVED'] : [])]));
      const dataRoot = indexParent(links);
      const entities = resolve(db.entity, db.owner);
      const configs = types.filter(t => (t.bases || []).some(b => {
        const entity = generic(b, 'IEntityTypeConfiguration');
        return entity && entities.some(e => resolve(entity, t).includes(e));
      }));
      const applied = hierarchy(db.context).flatMap(t => t.methods.flatMap(m => m.calls.filter(c => c.name === 'ApplyConfiguration' && c.constructedType).flatMap(c => resolve(c.constructedType, t))));
      const bound = configs.filter(c => applied.includes(c));
      const callModelEntity = (method, call) => call.modelEntity ||
        (call.name === 'ToTable' ? method.calls.find(ec => ec.name === 'Entity' && ec.argumentCount === 1 && ec.genericArguments?.length === 1 && ec.expression?.includes(call.expression))?.genericArguments[0] : null);
      const hasInline = hierarchy(db.context).some(owner => owner.methods.some(m => m.name === 'OnModelCreating' &&
        m.calls.some(c => { const me = callModelEntity(m, c); return me && entities.some(e => resolve(me, owner).includes(e)); })));
      const candidates = bound.length ? bound : hasInline ? [] : configs;
      if (!candidates.length) {
        const inline=hierarchy(db.context).flatMap(owner=>owner.methods.filter(m=>m.name==='OnModelCreating').flatMap(method=>method.calls.filter(c=>{const me=callModelEntity(method,c);return me&&entities.some(e=>resolve(me,owner).includes(e));}).map(call=>({owner,method,call}))));
        if(inline.length){
          for(const {owner,method,call}of inline){
            links.push(link('ENTITY_CONFIG',owner.file,method.line,owner.name+'.'+method.signature,.65,['CONTEXT_INLINE_ENTITY_MAPPING_CANDIDATE']));
            links.push(!call.argumentCount||call.arguments[0]===null||call.argumentCount>1&&call.arguments[1]===null?missing('TABLE','TABLE_NAME_DYNAMIC'):
              link('TABLE',owner.file,call.line,call.argumentCount>1?call.arguments[1]+'.'+call.arguments[0]:call.arguments[0],.65,['CONTEXT_INLINE_ENTITY_MAPPING_CANDIDATE','LITERAL_TO_TABLE']));
          }
        } else {
          // Attribute evidence is a source candidate until EF validates its
          // application to this context; Fluent overrides always take priority.
          const attributes = entities.flatMap(entity => dataSyntax.tables.filter(t => t.file === entity.file && t.qualifiedType === clean(entity.qualifiedName).replace(/^\./,'')));
          if (attributes.length) for (const table of attributes) {
            links.push(link('ENTITY_CONFIG', table.file, table.line, '[Table] ' + table.type, .65, ['DATA_ANNOTATION_TABLE_CANDIDATE']));
            links.push(!table.table || table.schemaDynamic ? missing('TABLE', 'TABLE_NAME_DYNAMIC') :
              link('TABLE', table.file, table.line, table.schema ? table.schema + '.' + table.table : table.table, .65, ['DATA_ANNOTATION_TABLE_CANDIDATE']));
          } else links.push(missing('ENTITY_CONFIG', 'ENTITY_CONFIG_UNRESOLVED'), missing('TABLE', 'TABLE_UNRESOLVED'));
        }
        continue;
      }
      for (const config of candidates) {
        setIndexParent(links, dataRoot);
        const reasons = [bound.length ? 'CONTEXT_APPLY_CONFIGURATION' : 'CONFIG_APPLICATION_UNVERIFIED', 'ENTITY_CONFIGURATION_TYPE', config.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : 'TYPE_SEMANTICS_UNVERIFIED'];
        const confidence = config.syntaxErrors ? .35 : config.metadataOnly ? .65 : entities.length !== 1 || candidates.length > 1 ? .55 : bound.length ? .94 : .55;
        if (config.metadataOnly) reasons.push('DLL_METADATA', 'DLL_BODY_UNAVAILABLE', 'SOURCE_LINE_UNAVAILABLE');
        if (candidates.length > 1) reasons.push('ENTITY_CONFIG_AMBIGUOUS');
        if (entities.length !== 1) reasons.push('ENTITY_TYPE_AMBIGUOUS');
        const configure = config.methods.filter(m => m.name === 'Configure' && m.parameterTypes?.some(p => generic(p, 'EntityTypeBuilder') && resolve(generic(p, 'EntityTypeBuilder'), config).some(e => entities.includes(e))));
        if (!configure.length) { links.push(missing('ENTITY_CONFIG', 'CONFIGURE_METHOD_UNRESOLVED'), missing('TABLE', 'TABLE_UNRESOLVED')); continue; }
        for (const method of configure) links.push(link('ENTITY_CONFIG', config.file, method.line, (config.metadataOnly ? 'DLL: ' + config.assembly + '!' : '') + config.name + '.' + method.signature,
          configure.length > 1 ? Math.min(.55, confidence) : confidence, [...reasons, 'CONFIGURE_SIGNATURE', ...(configure.length > 1 ? ['CONFIGURE_METHOD_AMBIGUOUS'] : [])]));
        const tables = configure.flatMap(m => m.calls.filter(c => c.name === 'ToTable' && generic(c.receiverType, 'EntityTypeBuilder')));
        if (!tables.length) links.push(missing('TABLE', 'TABLE_UNRESOLVED'));
        for (const table of tables) links.push(table.arguments[0] === null || (table.argumentCount > 1 && table.arguments[1] === null)
          ? missing('TABLE', 'TABLE_NAME_DYNAMIC')
          : link('TABLE', config.file, table.line, table.argumentCount > 1 ? table.arguments[1] + '.' + table.arguments[0] : table.arguments[0],
            Math.min(confidence, tables.length > 1 ? .55 : .9), ['LITERAL_TO_TABLE', ...(tables.length > 1 ? ['TABLE_MAPPING_AMBIGUOUS'] : []), table.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : 'TYPE_SEMANTICS_UNVERIFIED']));
      }
      } finally {
        if (hasIndexLinks(links)) for (const l of links.slice(dataStart)) setIndexContext(l, db.context.qualifiedName);
      }
    }
  }
  const CONTROLLER_BASE_NAMES = new Set([
    'Controller', 'ControllerBase', 'ApiController',
    'System.Web.Mvc.Controller', 'Microsoft.AspNetCore.Mvc.Controller',
    'Microsoft.AspNetCore.Mvc.ControllerBase', 'System.Web.Http.ApiController'
  ]);
  const knownControllerCall = (target,call) => isKnownControllerMember(call.name) ||
    hierarchy(target?.type).some(type=>webApiBase(type,types,sources)) && knownPlatformInstanceMember('System.Web.Http.ApiController',call)===true;

  const PRIMITIVE_TO_BCL = {
    string: 'System.String',
    int: 'System.Int32',
    long: 'System.Int64',
    bool: 'System.Boolean',
    decimal: 'System.Decimal',
    double: 'System.Double',
    float: 'System.Single',
    char: 'System.Char',
    byte: 'System.Byte',
    sbyte: 'System.SByte',
    short: 'System.Int16',
    ushort: 'System.UInt16',
    uint: 'System.UInt32',
    ulong: 'System.UInt64',
    object: 'System.Object'
  };

  const BCL_TO_PRIMITIVE = Object.freeze(
    Object.fromEntries(Object.entries(PRIMITIVE_TO_BCL).map(([k, v]) => [v, k]))
  );

  function isSourceDeclaredType(typeName) {
    if (!typeName) return false;
    const cleanType = clean(typeArguments(typeName)?.name || typeName).replace(/^global::/, '').replace(/^@/, '');
    const simple = cleanType.split('.').at(-1).replace(/^@/, '');
    const qualified = cleanType.replace(/^\./, '');
    const primitiveAlias = BCL_TO_PRIMITIVE[qualified] || BCL_TO_PRIMITIVE['System.' + simple] || null;
    const bclEquivalent = PRIMITIVE_TO_BCL[simple] || null;
    return types.some(t => {
      if (!t.file) return false;
      const tName = (t.name || '').replace(/^@/, '');
      const tQual = clean(t.qualifiedName).replace(/^\./, '').replace(/^@/, '');
      if (tName === simple || tQual === qualified) return true;
      if (primitiveAlias && tName === primitiveAlias) return true;
      if (bclEquivalent && (tQual === bclEquivalent || tName === bclEquivalent.split('.').at(-1) && tQual.startsWith('System.'))) return true;
      return false;
    });
  }

  function hasExternalSideEffect(call) {
    const name = call.name || '';
    const receiver = call.receiver || '';
    const rType = call.receiverType || '';

    // HTTP calls: client.GetAsync, PostAsync, SendAsync, WebRequest, etc.
    if (/^(?:Get|GetString|GetFromJson|Post|PostAsJson|Put|PutAsJson|Delete|DeleteFromJson|Patch|Send)(?:Async)?$/.test(name)) {
      if (/HttpClient|HttpMessageInvoker|WebRequest|HttpWebRequest|WebClient|RestClient/.test(rType) ||
          /^(?:client|httpClient|webClient|restClient|_client|_httpClient)$/i.test(receiver) ||
          rType.startsWith('System.Net.')) {
        return true;
      }
    }
    if (/^(?:GetResponse|GetRequestStream)(?:Async)?$/.test(name)) return true;

    // Database execution / ORM changes (not handled by static SQL)
    if (/^(?:ExecuteNonQuery|ExecuteReader|ExecuteScalar|SaveChanges|SaveChangesAsync|ExecuteUpdate|ExecuteDelete)(?:Async)?$/.test(name)) {
      return true;
    }

    // Process / OS
    if (receiver === 'Process' || /System\.Diagnostics\.Process/.test(rType)) return true;

    // File I/O mutation
    if ((receiver === 'File' || receiver === 'Directory' || /System\.IO\.(?:File|Directory)/.test(rType)) &&
        /^(?:Write|Create|Delete|Append|Move|Copy)/.test(name)) {
      return true;
    }

    // Message queue / broker
    if (/^(?:Publish|Send)(?:Async)?$/.test(name) && /bus|queue|broker/i.test(receiver + rType)) {
      return true;
    }

    // WCF / SOAP proxy / RPC
    if (/(?:Proxy|Client)$/.test(rType) && !rType.includes('Http') && /MutabakatBildir|Process|Submit|Transfer/.test(name)) {
      return true;
    }

    return false;
  }

  function isOpaqueOrDynamicReceiver(call) {
    if (call.receiverType === 'dynamic' || call.receiver === 'dynamic') return true;
    if (call.name === 'Invoke' && /MethodInfo|Delegate|DynamicInvoke/.test(call.receiverType || call.receiver || '')) return true;
    return false;
  }

  const KNOWN_DISPOSABLE_TYPES = new Set([
    'DbContext', 'DbConnection', 'SqlConnection', 'DbCommand', 'SqlCommand',
    'DbTransaction', 'SqlTransaction', 'Stream', 'MemoryStream', 'FileStream',
    'HttpClient', 'IDbContextTransaction', 'CancellationTokenSource', 'HttpResponseMessage',
    'IDisposable', 'System.IDisposable'
  ]);

  function isMethodArityApplicable(m, call) {
    if (!call || typeof call.argumentCount !== 'number') return true;
    const total = m.parameterCount ?? (m.parameterTypes?.length ?? 0);
    const required = typeof m.requiredParameterCount === 'number'
      ? m.requiredParameterCount
      : (m.parameters ? m.parameters.filter(p => !p.hasDefault).length : total);
    if (m.hasParams) {
      return call.argumentCount >= required;
    }
    return call.argumentCount >= required && call.argumentCount <= total;
  }

  function isControllerBase(type) {
    return hierarchy(type).some(t =>
      (t.bases || []).some(b => CONTROLLER_BASE_NAMES.has(clean(b)))
    );
  }

  function isPageModel(type) {
    return hierarchy(type).some(t =>
      (t.bases || []).some(b => ['PageModel', 'Microsoft.AspNetCore.Mvc.RazorPages.PageModel'].includes(clean(b)))
    );
  }

  function isLocalOrMember(token, target) {
    if (!token) return false;
    return Boolean(
      target?.method?.localVariables?.includes(token) ||
      target?.method?.parameterNames?.includes(token) ||
      (target?.type?.fields && Object.prototype.hasOwnProperty.call(target.type.fields, token)) ||
      getPartialDeclarations(target?.type).some(t => t.fields && Object.prototype.hasOwnProperty.call(t.fields, token)) ||
      hierarchy(target?.type).some(t => t.fields && Object.prototype.hasOwnProperty.call(t.fields, token)) ||
      (target?.type?.properties || []).some(p => p.name === token) ||
      getPartialDeclarations(target?.type).some(t => (t.properties || []).some(p => p.name === token)) ||
      hierarchy(target?.type).some(t => (t.properties || []).some(p => p.name === token))
    );
  }

  function controllerPropertyType(rawReceiver, target) {
    const stripped = (rawReceiver || '').replace(/^(?:this|base)\./, '');
    if (!['ModelState', 'Url', 'HttpContext'].includes(stripped)) return null;
    if (!isControllerBase(target?.type) && !isPageModel(target?.type)) return null;
    if (isLocalOrMember(stripped, target)) return null;
    const fileAliases = getFileAliases(target?.type?.file);
    const globalAliases = getGlobalUsingAliases();
    if (fileAliases?.[stripped] || globalAliases?.[stripped]) return null;
    if (stripped === 'ModelState') {
      if (isSourceDeclaredType('ModelState') || isSourceDeclaredType('ModelStateDictionary')) return null;
      return 'Microsoft.AspNetCore.Mvc.ModelBinding.ModelStateDictionary';
    }
    if (stripped === 'Url') {
      if (isSourceDeclaredType('Url') || isSourceDeclaredType('IUrlHelper') || isSourceDeclaredType('UrlHelper')) return null;
      return 'Microsoft.AspNetCore.Mvc.IUrlHelper';
    }
    if (stripped === 'HttpContext') {
      if (isSourceDeclaredType('HttpContext')) return null;
      return 'Microsoft.AspNetCore.Http.HttpContext';
    }
    return null;
  }

  function inferChainedPlatformType(receiverExpr, target, depth = 0) {
    if (!receiverExpr || depth > 8) return null;
    const trimmed = receiverExpr.trim();
    if (/^new\s+(?:global::)?(?:System\.Text\.)?StringBuilder\s*\(/.test(trimmed)) {
      if (!isSourceDeclaredType('StringBuilder') && !isSourceDeclaredType('System.Text.StringBuilder')) {
        return 'System.Text.StringBuilder';
      }
      return null;
    }
    const innerCall = (target?.method?.calls || []).find(c => c.expression === trimmed);
    if (!innerCall) return null;
    if (hasSourceDeclaredMethod(innerCall, target)) return null;
    const innerInfo = resolveReceiverPlatformIdentity(innerCall, target, depth + 1);
    if (!innerInfo?.isPlatform) return null;
    if (innerInfo.qualifiedType === 'System.Text.StringBuilder' &&
        ['Append', 'AppendLine', 'AppendFormat', 'Clear', 'Insert', 'Remove', 'Replace'].includes(innerCall.name)) {
      return 'System.Text.StringBuilder';
    }
    if (innerInfo.qualifiedType === 'System.String' &&
        ['Format', 'Concat', 'Join', 'Substring', 'Trim', 'TrimStart', 'TrimEnd', 'ToLower', 'ToUpper', 'ToLowerInvariant', 'ToUpperInvariant', 'Replace', 'PadLeft', 'PadRight'].includes(innerCall.name)) {
      return 'System.String';
    }
    if (innerCall.name === 'ToString' && isKnownPlatformMember(innerInfo.qualifiedType, 'ToString')) {
      return 'System.String';
    }
    return null;
  }

  function resolveExternalFrameworkCall(target, call) {
    if (!call?.name || call.executionUnreachable || !navigationFlowSafe(target, call) || hasSourceDeclaredMethod(call, target)) return null;
    const rawRecv = (call.receiver || '').replace(/^(?:this|base)\./, '');
    const root = rawRecv.split(/[.(\[]/)[0];
    if (!root) return null;
    const fileAliases = getFileAliases(target?.type?.file);
    const globalAliases = getGlobalUsingAliases();
    if (fileAliases?.[root] || globalAliases?.[root]) return null;

    const rType = receiverTypeOf(call.receiver, target, call.receiverType) || call.receiverType || '';
    const cleanRType = clean(typeArguments(rType)?.name || rType);
    const simpleRType = cleanRType.split('.').at(-1);

    if ((rawRecv === 'HttpContext' && controllerPropertyType(call.receiver, target) === 'Microsoft.AspNetCore.Http.HttpContext' ||
         /^(?:Microsoft\.AspNetCore\.Http\.)?HttpContext$/.test(cleanRType)) &&
        !isSourceDeclaredType('HttpContext') &&
        /^(?:SignOutAsync|SignInAsync|ChallengeAsync|ForbidAsync|AuthenticateAsync)$/.test(call.name)) {
      return { symbol: 'HttpContext.' + call.name, nonDataEffect: true };
    }

    if (/^(?:Microsoft\.AspNetCore\.Identity\.)?(?:UserManager|SignInManager|RoleManager)$/.test(cleanRType) &&
        !isSourceDeclaredType(simpleRType) && !isSourceDeclaredType(cleanRType) &&
        !resolve(rType, target?.type).length) {
      return { symbol: simpleRType + '.' + call.name, nonDataEffect: false };
    }

    if ((rawRecv === 'Guard.Against' || rawRecv === 'Ardalis.GuardClauses.Guard.Against' ||
         /^(?:Ardalis\.GuardClauses\.)?IGuardClause$/.test(cleanRType)) &&
        !isLocalOrMember('Guard', target) &&
        !isSourceDeclaredType('Guard') && !isSourceDeclaredType('IGuardClause')) {
      return { symbol: 'Guard.' + call.name, nonDataEffect: false };
    }

    return null;
  }

  const KNOWN_BCL_ANCESTORS = Object.freeze({
    List: ['IList', 'ICollection', 'IEnumerable', 'IReadOnlyList', 'IReadOnlyCollection', 'System.Collections.Generic.List', 'System.Collections.Generic.IList', 'System.Collections.Generic.ICollection', 'System.Collections.Generic.IEnumerable', 'System.Collections.Generic.IReadOnlyList', 'System.Collections.Generic.IReadOnlyCollection', 'System.Collections.IEnumerable', 'System.Collections.ICollection', 'System.Collections.IList'],
    Dictionary: ['IDictionary', 'ICollection', 'IEnumerable', 'IReadOnlyDictionary', 'IReadOnlyCollection', 'System.Collections.Generic.Dictionary', 'System.Collections.Generic.IDictionary', 'System.Collections.Generic.ICollection', 'System.Collections.Generic.IEnumerable', 'System.Collections.Generic.IReadOnlyDictionary', 'System.Collections.Generic.IReadOnlyCollection', 'System.Collections.IEnumerable', 'System.Collections.ICollection', 'System.Collections.IDictionary'],
    HashSet: ['ISet', 'ICollection', 'IEnumerable', 'IReadOnlyCollection', 'IReadOnlySet', 'System.Collections.Generic.HashSet', 'System.Collections.Generic.ISet', 'System.Collections.Generic.ICollection', 'System.Collections.Generic.IEnumerable', 'System.Collections.Generic.IReadOnlyCollection', 'System.Collections.Generic.IReadOnlySet', 'System.Collections.IEnumerable', 'System.Collections.ICollection'],
    Queue: ['IEnumerable', 'ICollection', 'IReadOnlyCollection', 'System.Collections.Generic.Queue', 'System.Collections.Generic.IEnumerable', 'System.Collections.Generic.ICollection', 'System.Collections.Generic.IReadOnlyCollection', 'System.Collections.IEnumerable', 'System.Collections.ICollection'],
    Stack: ['IEnumerable', 'ICollection', 'IReadOnlyCollection', 'System.Collections.Generic.Stack', 'System.Collections.Generic.IEnumerable', 'System.Collections.Generic.ICollection', 'System.Collections.Generic.IReadOnlyCollection', 'System.Collections.IEnumerable', 'System.Collections.ICollection'],
    Collection: ['IList', 'ICollection', 'IEnumerable', 'IReadOnlyList', 'IReadOnlyCollection', 'System.Collections.ObjectModel.Collection', 'System.Collections.Generic.IList', 'System.Collections.Generic.ICollection', 'System.Collections.Generic.IEnumerable', 'System.Collections.Generic.IReadOnlyList', 'System.Collections.Generic.IReadOnlyCollection', 'System.Collections.IEnumerable', 'System.Collections.ICollection', 'System.Collections.IList'],
    ObservableCollection: ['Collection', 'IList', 'ICollection', 'IEnumerable', 'INotifyCollectionChanged', 'INotifyPropertyChanged', 'System.Collections.ObjectModel.ObservableCollection'],
    ReadOnlyCollection: ['IList', 'ICollection', 'IEnumerable', 'IReadOnlyList', 'IReadOnlyCollection', 'System.Collections.ObjectModel.ReadOnlyCollection'],
    LinkedList: ['ICollection', 'IEnumerable', 'IReadOnlyCollection', 'System.Collections.Generic.LinkedList'],
    SortedSet: ['ISet', 'ICollection', 'IEnumerable', 'IReadOnlyCollection', 'System.Collections.Generic.SortedSet'],
    SortedList: ['IDictionary', 'ICollection', 'IEnumerable', 'System.Collections.Generic.SortedList'],
    SortedDictionary: ['IDictionary', 'ICollection', 'IEnumerable', 'System.Collections.Generic.SortedDictionary']
  });

  const resolveMemberCall = createCallResolver({ types, sources, resolve, hierarchy, methods,
    receiverTypeOf, platformIdentity: resolveReceiverPlatformIdentity, bclAncestors: KNOWN_BCL_ANCESTORS });

  function hasSourceDeclaredMethod(call, target) {
    if (!call?.name) return false;

    // Local function in caller method (YALNIZ AD)
    if (target?.method?.localFunctions?.includes(call.name)) return true;

    // 'base.' call: search starting from base classes in hierarchy (excluding target.type partials)
    if (call.receiver === 'base') {
      if (target?.type) {
        const selfPartials = new Set([target.type, ...getPartialDeclarations(target.type)]);
        const baseTypes = hierarchy(target.type).filter(t => !selfPartials.has(t));
        if (baseTypes.some(bt => (bt.methods || []).some(m => m.name === call.name))) {
          return true;
        }
      }
      return false;
    }

    // Bare call or 'this.' call
    if (!call.receiver || call.receiver === 'this') {
      // 1. Current hierarchy (instance, static, base class override/new, partial)
      const matchingMethods = hierarchy(target?.type).flatMap(t => (t.methods || []).filter(m => m.name === call.name));
      if (matchingMethods.length > 0) {
        if (knownControllerCall(target,call) && isControllerBase(target?.type)) {
          // Controller framework member: must match arity to shadow the platform member (MED 3)
          if (matchingMethods.some(m => isMethodArityApplicable(m, call))) {
            return true;
          }
        } else {
          return true;
        }
      }

      // 2. Member of type imported via using static X; where X is in source (YALNIZ AD)
      const staticUsings = getStaticUsings(target);
      for (const staticName of staticUsings) {
        const resolvedTypes = resolve(staticName, target?.type);
        for (const st of resolvedTypes) {
          if (hierarchy(st).some(h => (h.methods || []).some(m => m.name === call.name))) {
            return true;
          }
        }
      }

      // 3. Extension method declared in source (with thisType compatibility - MED 7)
      const hasExt = resolveMemberCall(target, call).kind === 'extension';
      if (hasExt) return true;

      return false;
    }

    // Call with explicit receiver (e.g. obj.Method(), Type.Method())
    const rawRecv = (call.receiver || '').replace(/^this\./, '');
    const root = rawRecv.split(/[.(\[]/)[0];

    // 1. Static call on a declared type in source (or via alias) - YALNIZ AD
    const fileAliases = getFileAliases(target?.type?.file);
    const globalAliases = getGlobalUsingAliases();
    const aliasTarget = fileAliases?.[root] || globalAliases?.[root];
    const effectiveRoot = aliasTarget ? aliasTarget.split('.').at(-1) : root;
    if (types.some(t => (t.name === root || t.name === effectiveRoot || clean(t.qualifiedName) === clean(aliasTarget || root)) &&
                        (t.methods || []).some(m => m.name === call.name))) {
      return true;
    }

    // 2. Instance call on a source-typed receiver - YALNIZ AD
    if (call.receiverType) {
      const recvTypes = resolve(call.receiverType, target?.type);
      for (const rt of recvTypes) {
        if (hierarchy(rt).some(h => (h.methods || []).some(m => m.name === call.name))) {
          return true;
        }
      }
    }

    // 3. Extension method declared in source (with thisType compatibility - MED 7)
    const hasExt = resolveMemberCall(target, call).kind === 'extension';
    if (hasExt) return true;

    return false;
  }

  const PLATFORM_SIMPLE_TYPE_MAP = Object.freeze({
    Task: 'System.Threading.Tasks.Task',
    ValueTask: 'System.Threading.Tasks.ValueTask',
    Path: 'System.IO.Path',
    JsonSerializer: 'System.Text.Json.JsonSerializer',
    StringBuilder: 'System.Text.StringBuilder',
    Regex: 'System.Text.RegularExpressions.Regex',
    Stopwatch: 'System.Diagnostics.Stopwatch',
    Random: 'System.Random',
    MemoryStream: 'System.IO.MemoryStream',
    Console: 'System.Console',
    Convert: 'System.Convert',
    Guid: 'System.Guid',
    DateTime: 'System.DateTime',
    DateTimeOffset: 'System.DateTimeOffset',
    TimeSpan: 'System.TimeSpan',
    Math: 'System.Math',
    Uri: 'System.Uri',
    List: 'System.Collections.Generic.List',
    Dictionary: 'System.Collections.Generic.Dictionary',
    HashSet: 'System.Collections.Generic.HashSet',
    Enumerable: 'System.Linq.Enumerable',
    Queryable: 'System.Linq.Queryable',
    SqlTransaction: 'System.Data.SqlClient.SqlTransaction',
    DbTransaction: 'System.Data.Common.DbTransaction',
    IDbTransaction: 'System.Data.IDbTransaction',
    SqlDataReader: 'System.Data.SqlClient.SqlDataReader',
    DbDataReader: 'System.Data.Common.DbDataReader',
    IDataReader: 'System.Data.IDataReader',
    SqlCommand: 'System.Data.SqlClient.SqlCommand',
    DbCommand: 'System.Data.Common.DbCommand',
    IDbCommand: 'System.Data.IDbCommand',
    SqlConnection: 'System.Data.SqlClient.SqlConnection',
    DbConnection: 'System.Data.Common.DbConnection',
    IDbConnection: 'System.Data.IDbConnection',
    IList: 'System.Collections.Generic.IList',
    ICollection: 'System.Collections.Generic.ICollection',
    IEnumerable: 'System.Collections.Generic.IEnumerable',
    IReadOnlyList: 'System.Collections.Generic.IReadOnlyList',
    IReadOnlyCollection: 'System.Collections.Generic.IReadOnlyCollection',
    IQueryable: 'System.Linq.IQueryable',
    TaskFactory: 'System.Threading.Tasks.TaskFactory',
    DatabaseFacade: 'Microsoft.EntityFrameworkCore.Infrastructure.DatabaseFacade',
    IDbContextTransaction: 'Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction',
    ModelStateDictionary: 'Microsoft.AspNetCore.Mvc.ModelBinding.ModelStateDictionary',
    IUrlHelper: 'Microsoft.AspNetCore.Mvc.IUrlHelper',
    UrlHelper: 'Microsoft.AspNetCore.Mvc.UrlHelper',
    UrlEncoder: 'System.Text.Encodings.Web.UrlEncoder',
    HtmlEncoder: 'System.Text.Encodings.Web.HtmlEncoder'
  });

  function resolveReceiverPlatformIdentity(call, target, depth = 0) {
    const rawReceiver = call.receiver || '';
    if (!rawReceiver || depth > 8) return { isPlatform: false };

    const receiverToken = rawReceiver.replace(/^this\./, '').split(/[.(\[]/)[0];
    let effectiveType = call.receiverType ? clean(typeArguments(call.receiverType)?.name || call.receiverType) : null;

    if (rawReceiver === 'Task.Factory' || rawReceiver.startsWith('Task.Factory.')) {
      if (!isSourceDeclaredType('Task') && !resolve('Task', target?.type).length) {
        effectiveType = 'System.Threading.Tasks.TaskFactory';
      }
    } else if (rawReceiver.endsWith('.Database') || rawReceiver.includes('.Database.')) {
      effectiveType = 'Microsoft.EntityFrameworkCore.Infrastructure.DatabaseFacade';
    }

    if (call.receiver === 'this' && !effectiveType) {
      effectiveType = target?.type?.qualifiedName || target?.type?.name;
    }

    if (!effectiveType) {
      const ctrlProp = controllerPropertyType(rawReceiver, target);
      if (ctrlProp && ctrlProp !== 'Microsoft.AspNetCore.Http.HttpContext') {
        effectiveType = ctrlProp;
      } else if ((rawReceiver === 'UrlEncoder.Default' || rawReceiver === 'System.Text.Encodings.Web.UrlEncoder.Default') &&
                 !isLocalOrMember('UrlEncoder', target) && !isSourceDeclaredType('UrlEncoder')) {
        effectiveType = 'System.Text.Encodings.Web.UrlEncoder';
      } else if ((rawReceiver === 'HtmlEncoder.Default' || rawReceiver === 'System.Text.Encodings.Web.HtmlEncoder.Default') &&
                 !isLocalOrMember('HtmlEncoder', target) && !isSourceDeclaredType('HtmlEncoder')) {
        effectiveType = 'System.Text.Encodings.Web.HtmlEncoder';
      }
    }

    if (!effectiveType && (rawReceiver.endsWith('.ToString()') || rawReceiver.includes('.ToString('))) {
      effectiveType = 'string';
    }

    if (!effectiveType && (rawReceiver.endsWith('.Parameters') || rawReceiver.includes('.Parameters.'))) {
      effectiveType = 'System.Data.SqlClient.SqlParameterCollection';
    }

    // Check file-level aliases
    const fileAliases = getFileAliases(target?.type?.file);
    if (receiverToken && fileAliases?.[receiverToken]) {
      effectiveType = fileAliases[receiverToken];
    } else if (rawReceiver && fileAliases?.[rawReceiver]) {
      effectiveType = fileAliases[rawReceiver];
    }

    // Check global using aliases
    const globalAliases = getGlobalUsingAliases();
    if (receiverToken && (!fileAliases || !fileAliases[receiverToken]) && globalAliases?.[receiverToken]) {
      effectiveType = globalAliases[receiverToken];
    }

    // P1: If no explicit static type: only static class access allowed (e.g. Path.Combine)
    if (!effectiveType) {
      if (rawReceiver.includes('(')) {
        const chainedType = inferChainedPlatformType(rawReceiver, target, depth);
        if (chainedType) {
          effectiveType = chainedType;
        } else {
          // HIGH-3: Receiver is an invocation result (e.g. Task().Run(), Get().Save()), NOT a static type!
          const invokedMethodName = receiverToken;
          const matchingMethod = invokedMethodName && (
            hierarchy(target?.type).flatMap(t => t.methods || []).find(m => m.name === invokedMethodName) ||
            getPartialDeclarations(target?.type).flatMap(t => t.methods || []).find(m => m.name === invokedMethodName) ||
            types.flatMap(t => t.methods || []).find(m => m.name === invokedMethodName)
          );
          if (matchingMethod?.returnType && matchingMethod.returnType !== 'void') {
            effectiveType = clean(matchingMethod.returnType);
            // MED-5: arayuz donus tipli metot cagrisi alicisi = o arayuz tipi; arayuz kaynakta ise uyeleri kaynak.
            const isSourceInterface = resolve(effectiveType, target?.type).some(t => t.kind === 'InterfaceDeclaration');
            if (isSourceInterface) {
              return { isPlatform: false, reason: 'SOURCE_INTERFACE_RECEIVER' };
            }
            const hasSourceImpl = types.some(t => (t.bases || []).some(b => {
              const bClean = clean(typeArguments(b)?.name || b);
              return bClean === effectiveType || bClean.split('.').at(-1) === effectiveType.split('.').at(-1);
            }) && (t.methods || []).some(m => m.name === call.name));
            if (hasSourceImpl) {
              return { isPlatform: false, reason: 'INTERFACE_IMPLEMENTED_IN_SOURCE' };
            }
          } else {
            return { isPlatform: false, reason: 'INVOCATION_RECEIVER_NOT_STATIC' };
          }
        }
      } else {
        const isLocalVar = target?.method?.localVariables?.includes(receiverToken);
        const isParam = target?.method?.parameterNames?.includes(receiverToken);
        const isField = (target?.type?.fields && Object.prototype.hasOwnProperty.call(target.type.fields, receiverToken)) ||
          getPartialDeclarations(target?.type).some(t => t.fields && Object.prototype.hasOwnProperty.call(t.fields, receiverToken)) ||
          hierarchy(target?.type).some(t => t.fields && Object.prototype.hasOwnProperty.call(t.fields, receiverToken)) ||
          (target?.type?.properties || []).some(p => p.name === receiverToken) ||
          getPartialDeclarations(target?.type).some(t => (t.properties || []).some(p => p.name === receiverToken)) ||
          hierarchy(target?.type).some(t => (t.properties || []).some(p => p.name === receiverToken));

        if (isLocalVar || isParam || isField) {
          return { isPlatform: false, reason: 'UNRESOLVED_RECEIVER_VARIABLE' };
        }

        if (PRIMITIVE_TO_BCL[receiverToken] || PLATFORM_SIMPLE_TYPE_MAP[receiverToken] || KNOWN_PLATFORM_MEMBERS[receiverToken] || KNOWN_PLATFORM_MEMBERS['System.' + receiverToken]) {
          effectiveType = receiverToken;
        } else if (/^(?:System|Microsoft)(?:\.|$)/.test(rawReceiver)) {
          effectiveType = rawReceiver;
        }
      }
    }

    if (!effectiveType) return { isPlatform: false };

    // Array types
    if (effectiveType.endsWith('[]')) {
      return { isPlatform: true, qualifiedType: 'System.Array' };
    }

    // Check shadow types declared in application source code
    if (isSourceDeclaredType(effectiveType)) {
      return { isPlatform: false, reason: 'SHADOW_TYPE' };
    }

    // Check if any declared type in sources shadows this qualified name
    if (types.some(t => t.file && clean(t.qualifiedName).replace(/^\./, '') === clean(effectiveType).replace(/^\./, ''))) {
      return { isPlatform: false, reason: 'SHADOW_TYPE' };
    }

    // Primitive types
    if (PRIMITIVE_TO_BCL[effectiveType]) {
      return { isPlatform: true, qualifiedType: PRIMITIVE_TO_BCL[effectiveType] };
    }

    // Direct platform namespace
    if (/^(?:System|Microsoft|System\.Web)(?:\.|$)/.test(effectiveType)) {
      return { isPlatform: true, qualifiedType: effectiveType };
    }

    // Check ADO.NET parameter collection receiver
    if (rawReceiver.endsWith('.Parameters')) {
      return { isPlatform: true, qualifiedType: 'System.Data.SqlClient.SqlParameterCollection' };
    }

    // Resolve simple type name using file usings and global usings
    const usings = [...(target?.type?.usings || []), ...getGlobalUsings()];
    for (const ns of usings) {
      const candidate = ns + '.' + effectiveType;
      if (KNOWN_PLATFORM_MEMBERS[candidate] || ENUMERABLE_COLLECTION_TYPES.has(candidate)) {
        return { isPlatform: true, qualifiedType: candidate };
      }
    }

    // Known root types under System
    if (KNOWN_PLATFORM_MEMBERS['System.' + effectiveType] || ENUMERABLE_COLLECTION_TYPES.has('System.' + effectiveType)) {
      return { isPlatform: true, qualifiedType: 'System.' + effectiveType };
    }

    // Known framework types available via implicit usings
    if (PLATFORM_SIMPLE_TYPE_MAP[effectiveType]) {
      const mapped = PLATFORM_SIMPLE_TYPE_MAP[effectiveType];
      if (KNOWN_PLATFORM_MEMBERS[mapped] || ENUMERABLE_COLLECTION_TYPES.has(mapped)) {
        return { isPlatform: true, qualifiedType: mapped };
      }
    }

    return { isPlatform: false };
  }

  function navigationFlowSafe(target, call) {
    const pageModel = hierarchy(target.type).some(t => (t.bases || []).some(b =>
      ['PageModel','Microsoft.AspNetCore.Mvc.RazorPages.PageModel'].includes(clean(b))));
    const newNavigation = pageModel && ['Page','RedirectToPage','RedirectToAction','Redirect','LocalRedirect'].includes(call.name) ||
      isControllerBase(target.type) && ['RedirectToPage','LocalRedirect'].includes(call.name);
    // Symbol resolution does not prove activation. Both source-contract and
    // fully resolved framework calls must pass the same control-flow guard.
    const navigation = newNavigation && resolveMemberCall(target, call.receiver ? call :
      { ...call, receiver:'this', receiverType:target.type.qualifiedName });
    return !newNavigation || navigation.kind === 'platform' && call.navigationFlowSafe === true && !target.method.calls.some(c =>
      (c.line < call.line || c.line === call.line && c.column <= call.column) && c.semantic?.activationUncertain);
  }

  function isPlatformCall(target, call) {
    if (hasExternalSideEffect(call)) return false;
    if (isOpaqueOrDynamicReceiver(call)) return false;
    if (!navigationFlowSafe(target, call)) return false;

    const pageModel = hierarchy(target.type).some(t => (t.bases || []).some(b =>
      ['PageModel','Microsoft.AspNetCore.Mvc.RazorPages.PageModel'].includes(clean(b))));

    const selected = resolveMemberCall(target, call);
    if (selected.kind === 'platform') return true;
    if (['source', 'extension', 'unresolved'].includes(selected.kind)) return false;

    // Condition (a): Hedef metot kaynakta bildirilmis ise platform cagrisi DEGILDIR
    if (hasSourceDeclaredMethod(call, target)) return false;

    // Bare PageModel navigation returns have no receiver in the syntax catalog.
    // Resolve through `this` to retain the normal source/base/alias checks.
    // A redirect closes this request only; never traverse its destination page.
    if (!call.receiver && call.returnsResult &&
        (['Page','RedirectToPage','LocalRedirect'].includes(call.name) ||
         ['RedirectToAction','Redirect'].includes(call.name) && pageModel)) {
      const navigation = resolveMemberCall(target, { ...call, receiver:'this', receiverType:target.type.qualifiedName });
      if (navigation.kind === 'platform' && getStaticUsings(target).every(name => {
        const imported = resolve(name, target.type);
        // Unknown static imports may introduce a competing navigation member.
        return imported.length > 0 && imported.every(t => hierarchy(t).every(owner =>
          !(owner.methods || []).some(m => m.name === call.name) &&
          !(owner.properties || []).some(p => p.name === call.name)));
      })) return true;
    }

    // 'base.' call:
    if (call.receiver === 'base') {
      if (isControllerBase(target.type) && knownControllerCall(target,call)) {
        return true;
      }
      return false;
    }

    // Bare call M() (!call.receiver):
    if (!call.receiver) {
      if (isControllerBase(target.type) && knownControllerCall(target,call)) {
        // MED-3: ilgisiz bir sinifta ayni adli ORNEK metot ciplak cagriyi etkilemez;
        // ciplak cagri yalniz kendi sinifi + base zinciri + statik importlar + extension adaylariyla cozulur.

        // P2: All static usings in scope:
        // Tip kaynakta ise uyeleri bilinir (ad yoksa engel degil).
        // Cozulemeyen statik import -> yalniz o ADI tasiyabilecegi icin belirsiz: tip bilinmiyorsa (paket) -> engel.
        const staticUsings = getStaticUsings(target);
        let allStaticImportsPlatform = true;
        for (const staticName of staticUsings) {
          const resolvedTypes = resolve(staticName, target.type);
          if (resolvedTypes.length > 0) {
            const hasSameName = resolvedTypes.some(st =>
              hierarchy(st).some(h => (h.methods || []).some(m => m.name === call.name) ||
                                      (h.properties || []).some(p => p.name === call.name))
            );
            if (hasSameName) {
              allStaticImportsPlatform = false;
              break;
            }
            continue;
          }
          const platformType = PLATFORM_SIMPLE_TYPE_MAP[staticName] ||
            (KNOWN_PLATFORM_MEMBERS[staticName] ? staticName :
             KNOWN_PLATFORM_MEMBERS['System.' + staticName] ? 'System.' + staticName : null);
          if (!platformType || isKnownPlatformMember(platformType, call.name)) {
            allStaticImportsPlatform = false;
            break;
          }
        }
        if (allStaticImportsPlatform) {
          return true;
        }
      }

      // using static platform calls (MED 6, e.g. Max(10, 20))
      for (const staticType of getStaticUsings(target)) {
        const resolvedStatic = PLATFORM_SIMPLE_TYPE_MAP[staticType] ||
          (KNOWN_PLATFORM_MEMBERS[staticType] ? staticType :
           KNOWN_PLATFORM_MEMBERS['System.' + staticType] ? 'System.' + staticType : null);
        if (resolvedStatic && isKnownPlatformMember(resolvedStatic, call.name)) {
          return true;
        }
      }
      return false;
    }

    // 'this.' call:
    if (call.receiver === 'this') {
      if (isControllerBase(target.type) && knownControllerCall(target,call)) {
        return true;
      }
      return false;
    }

    // Minimal API Results / TypedResults
    if ((call.receiver === 'Results' || call.receiver === 'TypedResults') && !isSourceDeclaredType('Results')) {
      return isKnownPlatformMember('Microsoft.AspNetCore.Http.Results', call.name);
    }

    // EF DbSet query check for LINQ terminals (MED 4):
    if (/^(?:ToList|ToArray|First|FirstOrDefault|Single|SingleOrDefault|Any|Count|LongCount)(?:Async)?$/.test(call.name)) {
      const isEfDbSet = (target && dbsets(target).some(db => !db.setCall && call.queryRoot === db.access.receiver + '.' + db.property.name)) ||
                        /^(?:Microsoft\.EntityFrameworkCore\.)?DbSet(?:<.*>)?$/.test(call.receiverType || '') ||
                        (target && dbsets(target).some(db => call.receiver === db.access.receiver + '.' + db.property.name));
      if (isEfDbSet) return false;
    }

    // Condition (b): Alici/statik tip kimligi platform ad alanina gidiyor mu ve golge tip yok mu?
    const receiverInfo = resolveReceiverPlatformIdentity(call, target);
    if (!receiverInfo.isPlatform) return false;

    // Condition (c): Metot o platform tipinin BILINEN uyesi mi (known-api-model)?
    return isKnownPlatformMember(receiverInfo.qualifiedType, call.name);
  }

  function isDbContextName(name, ownerType) {
    const c = clean(typeArguments(name)?.name || name);
    if (!c) return false;
    if (resolve(name, ownerType).some(isContext)) return true;
    return /^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore)\.)?(?:Identity)?DbContext$/.test(c) ||
      /(?:^|\.)\w*DbContext$/.test(c);
  }
  function isDbConnectionName(name) {
    const c = clean(name);
    return /^(?:(?:System\.Data\.)?IDbConnection|(?:System\.Data\.Common\.)?DbConnection|(?:(?:System|Microsoft)\.Data\.SqlClient\.)?SqlConnection)$/.test(c);
  }
  function isDbCommandName(name) {
    const c = clean(name);
    return /^(?:(?:System\.Data\.)?IDbCommand|(?:System\.Data\.Common\.)?DbCommand|(?:(?:System|Microsoft)\.Data\.SqlClient\.)?SqlCommand)$/.test(c);
  }
  function isPrimaryDbAccessCall(target, call) {
    if (!call || call.executionUnreachable) return false;
    const name = call.name || '';
    const recv = call.receiver || '';
    const rType = receiverTypeOf(recv, target, call.receiverType) || call.receiverType || '';
    const root = recv.replace(/^this\./, '').split(/[.(\[]/)[0];
    const rootType = root ? receiverTypeOf(root, target) : null;
    if (/^ExecuteSql(?:Raw|Interpolated)?(?:Async)?$/i.test(name) ||
        /^Execute/i.test(name) && (recv.endsWith('.Database') || recv.includes('.Database.') || /DatabaseFacade$/.test(rType) || recv === 'RelationalDatabaseFacadeExtensions')) return true;
    if (/^FromSql(?:Raw|Interpolated)?$/i.test(name)) return true;
    if (/^SaveChanges(?:Async)?$/.test(name) && (!recv || recv === 'this' && isContext(target.type) || isDbContextName(rType, target.type) || isDbContextName(rootType, target.type))) return true;
    if (name === 'Set' && call.genericArguments?.length === 1 && call.argumentCount === 0 &&
        (!recv || recv === 'this' && isContext(target.type) || isDbContextName(rType, target.type) || isDbContextName(rootType, target.type))) return true;
    if (/^(?:Add|AddAsync|AddRange|AddRangeAsync|Update|UpdateRange|Remove|RemoveRange|Attach|AttachRange|Find|FindAsync|Entry|ExecuteUpdate|ExecuteUpdateAsync|ExecuteDelete|ExecuteDeleteAsync)$/.test(name) &&
        (generic(rType, 'DbSet') || generic(rootType, 'DbSet') || isDbContextName(rType, target.type) || isDbContextName(rootType, target.type) || recv.includes('.Set<'))) return true;
    if (/^(?:Execute(?:Scalar|Reader)?|Query(?:First|FirstOrDefault|Single|SingleOrDefault|Multiple)?)(?:Async)?$/.test(name) &&
        (isDbConnectionName(rType) || isDbConnectionName(rootType) || call.semantic?.target?.type === 'Dapper.SqlMapper' ||
         recv.endsWith('.Connection') || recv.includes('GetDbConnection()'))) return true;
    if (/^Execute(?:NonQuery|Reader|Scalar)(?:Async)?$/.test(name) &&
        (isDbCommandName(rType) || isDbCommandName(rootType) || recv.includes('CreateCommand()') ||
         !rType && !rootType && (target.method.calls || []).some(c => c.name === 'CreateCommand'))) return true;
    return false;
  }
  function isSecondaryDbAccessCall(target, call) {
    if (!call || call.executionUnreachable) return false;
    const name = call.name || '';
    const recv = call.receiver || '';
    const rType = receiverTypeOf(recv, target, call.receiverType) || call.receiverType || '';
    const root = recv.replace(/^this\./, '').split(/[.(\[]/)[0];
    const rootType = root ? receiverTypeOf(root, target) : null;
    if ((isDbConnectionName(rType) || isDbConnectionName(rootType)) && !isSourceDeclaredType(rType || rootType) &&
        !/^(?:Dispose|DisposeAsync|Close|CloseAsync|ToString|GetType|Equals|GetHashCode)$/.test(name)) return true;
    if ((isDbContextName(rType, target.type) || isDbContextName(rootType, target.type) || generic(rType, 'DbSet') || generic(rootType, 'DbSet')) &&
        !isSourceDeclaredType(name) && !/^(?:Dispose|DisposeAsync|ToString|GetType|Equals|GetHashCode)$/.test(name)) return true;
    return false;
  }
  function unresolvedDataAccessLine(target) {
    if (!target?.type || !target?.method) return null;
    const calls = target.method.calls || [];
    const primary = calls.find(c => isPrimaryDbAccessCall(target, c));
    if (primary) return primary.line;
    const secondary = calls.find(c => isSecondaryDbAccessCall(target, c));
    if (secondary) return secondary.line;
    const dbAccess = (target.method.accesses || []).find(a => {
      const rType = receiverTypeOf(a.receiver, target, a.receiverType) || a.receiverType || '';
      const root = (a.receiver || '').replace(/^this\./, '').split(/[.(\[]/)[0];
      const rootType = root ? receiverTypeOf(root, target) : null;
      return (isDbContextName(rType, target.type) || isDbContextName(rootType, target.type)) &&
        !/^(?:ChangeTracker|Model|ContextId)$/.test(a.name || '');
    });
    if (dbAccess) return dbAccess.line;
    const fileText = sources.get(target.type.file) || '';
    if (Number.isInteger(target.method.column)) {
      const slice = fileText.slice(target.method.column, target.method.column + 4000);
      const m = /\bnew\s+(?:(?:System|Microsoft)\.Data\.SqlClient\.)?SqlCommand\s*\(/.exec(slice);
      if (m) return fileText.slice(0, target.method.column + m.index).split('\n').length;
    }
    return null;
  }

  const defaultNoop = () => new Set();
  return function appendBackend(action, links, { skipCalls = new Set(), controller = false, onContinuation = defaultNoop } = {}) {
    // The API composition root owns DI registrations even when implementations
    // live in a separate Core project. Never borrow another application's DI.
    const compositionProject = project(action.type.file);
    const backendStart = links.length;
    const defaultActivation = new Set(!catalog.customControllerActivation && action.type.mvc5DefaultActivation ? [action.type] : []);
    const r27RoleOnly = new WeakSet();
    const visitedTargets = new Map();
    const completedVisits = new Map();
    const stoppedTargets = new Set();
    const dataExports = [];
    const deferredCommits = new Set(), commitMethods = new Set();
    const methodKey = t => t.type.file+':'+t.type.qualifiedName+':'+t.method.column;
    function pairCommit(caller, candidate, call) {
      if (!candidate.type.closedGenericBinding || call.name!=='AddAsync' || !call.sourceModeledArguments || call.receiverFlow?.status!=='DI') return false;
      const contextFields = Object.entries(candidate.type.fields || {}).filter(([,type])=>resolve(type,candidate.type).some(isContext));
      if(contextFields.length!==1)return false;
      const contexts=resolve(contextFields[0][1],candidate.type);
      if(contexts.length!==1 || !(catalog.sourceScopedContexts||[]).some(r=>r.type===contexts[0].qualifiedName&&inComposition(r,compositionProject)))return false;
      const saves=caller.method.calls.filter(c=>c.name==='SaveAsync'&&c.line>call.line&&c.receiverFlow?.status==='DI'&&c.semantic?.sourceInterfaceBound);
      if(saves.length!==1)return false;
      const save=saves[0], contracts=resolve(save.receiverType,caller.type);
      if(contracts.length!==1)return false;
      const di=singleRegistrations.filter(r=>inComposition(r,compositionProject)&&resolve(r.contract,r).includes(contracts[0]));
      if(di.length!==1||di[0].uncertain||di[0].bindingUnverified||di[0].mutationUnverified||di[0].activationStatus!=='RESOLVED')return false;
      const impl=resolve(di[0].implementation,di[0]);
      const targets=impl.flatMap(type=>methods(type,save));
      if(impl.length!==1||targets.length!==1)return false;
      const commit=targets[0], fields=Object.entries(commit.type.fields||{}).filter(([,type])=>resolve(type,commit.type).some(isContext));
      if(fields.length!==1||!resolve(fields[0][1],commit.type).includes(contexts[0]))return false;
      const body=recipeBody(sources,commit).replace(/\s+/g,'');
      if(body!==`returnawait${fields[0][0]}.SaveChangesAsync(${commit.method.parameterNames[0]});` ||
          commit.method.calls.length!==1 || commit.method.calls[0].receiverFlow?.status!=='DI' || commit.method.isOverride)return false;
      // Both repository operations execute in the same unconditional handler
      // body, sharing one scoped context; a missing/conditional save never pairs.
      const between=caller.method.calls.filter(c=>c.line>=call.line&&c.line<=save.line);
      if(between.length!==2||between.some(c=>!navigationFlowSafe(caller,c)||c.semantic?.activationUncertain))return false;
      deferredCommits.add(methodKey(candidate)); commitMethods.add(methodKey(commit)); return true;
    }
    function r52Registration() {
      const rows = singleRegistrations.filter(r => inComposition(r, compositionProject) && /^(?:AutoMapper\.)?IMapper$/.test(r.contract));
      return rows.length === 1 && rows[0].sourceMapperR52 && rows[0].activationStatus === 'RESOLVED' &&
        !rows[0].mutationUnverified && !rows[0].bindingUnverified && !rows[0].uncertain ? rows[0] : null;
    }
    function r52Pair(target, input, output) {
      const r = r52Registration();
      if (!r) return false;
      const element = s => /^(?:(?:System\.Collections\.Generic\.)?List)<(.+)>$/.exec(clean(s))?.[1] || clean(s);
      if ((element(input) !== clean(input)) !== (element(output) !== clean(output))) return false;
      const from = resolve(element(input), target.type), to = resolve(element(output), target.type);
      return from.length === 1 && to.length === 1 && r.sourceMapperR52.pairs.filter(([a,b]) => a === from[0].qualifiedName && b === to[0].qualifiedName).length === 1;
    }
    function r52MapResult(target, call) {
      if (call.name === 'Map' && declarationFacts(sources, target.type).isPartial) return null;
      const selected = call.semantic?.target || call.semantic?.observedTarget;
      const boundMapper = selected?.name === 'Map' &&
        selected.type === 'AutoMapper.IMapper' && selected.assembly === 'AutoMapper' && !selected.file;
      if (call.name !== 'Map' || call.receiverFlow?.status !== 'DI' || call.receiverFlow?.keyedUnverified || call.receiverFlow?.serviceKey != null ||
          !/^(?:AutoMapper\.)?IMapper$/.test(call.receiverType || '') || selected && !boundMapper ||
          call.semantic?.candidateCount || call.semantic?.argumentErrors || call.semantic?.errorCodes?.length || call.argumentNames.some(Boolean) ||
          catalog.types.some(t => t.methods?.some(m => m.name === 'Map' && m.isExtension))) return null;
      const args = call.semantic?.argumentTypes || call.argumentTypes;
      const generics = call.genericArguments;
      const output = generics.length === 1 && call.argumentCount === 1 ? generics[0] :
        generics.length === 2 && call.argumentCount === 1 && resolve(generics[0], target.type).some(t => resolve(args[0], target.type).includes(t)) ? generics[1] :
        generics.length === 0 && call.argumentCount === 2 ? args[1] : null;
      return output && r52Pair(target, args[0], output) ? output : null;
    }
    function r52Projection(target, call, entity) {
      if (declarationFacts(sources, target.type).isPartial) return false;
      if (call.name !== 'ProjectTo' || call.argumentCount !== 1 || call.genericArguments.length !== 1 || !r52Registration() ||
          call.semantic?.target || call.semantic?.observedTarget || call.semantic?.candidateCount || call.semantic?.argumentErrors ||
          call.semantic?.errorCodes?.length || call.argumentNames.some(Boolean) ||
          ![...target.type.usings, ...getGlobalUsings(target.type)].includes('AutoMapper.QueryableExtensions')) return false;
      // The recipe preserves an IQueryable of this entity. Materialization,
      // shape-changing Select/Cast and opaque query aliases need another proof.
      const root = (call.queryRoot || '').replace(/\s+/g, ''), receiver = call.receiver.replace(/\s+/g, '');
      if (!root || receiver !== root && !receiver.startsWith(root + '.') ||
          [...diTokens(call.receiver).map(t => t.value).join('').matchAll(/\.([A-Za-z_]\w*)(?:<[^<>]+>)?\(/g)].some(m =>
            !['Set', 'Where', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending', 'AsNoTracking', 'AsNoTrackingWithIdentityResolution', 'AsTracking', 'AsQueryable', 'Skip', 'Take', 'Distinct', 'Include', 'ThenInclude'].includes(m[1]))) return false;
      const config = /\(\s*((?:this\.)?[A-Za-z_]\w*)\.ConfigurationProvider\s*\)$/.exec(call.expression || '');
      if (!config || !/^(?:AutoMapper\.)?IMapper$/.test(target.type.fields?.[config[1].replace(/^this\./, '')] || '')) return false;
      const synthetic = { ...call, receiver: config[1], receiverType: 'IMapper' };
      supplementReceiverFlow({ ...catalog, types: [{ ...target.type, methods: [{ ...target.method, calls: [synthetic] }] }] },
        new Map([[target.type.file, diTokens(sources.get(target.type.file))]]), sources);
      return synthetic.receiverFlow?.status === 'DI' && !synthetic.receiverFlow.keyedUnverified && synthetic.receiverFlow.serviceKey == null &&
        r52Pair(target, entity.qualifiedName, call.genericArguments[0]);
    }
    function mapperResult(target, call) {
      const r52 = r52MapResult(target, call);
      if (r52) return r52;
      if (call.name !== 'Map' || call.argumentCount !== 1 || call.genericArguments.length !== 1 || call.receiverFlow?.status !== 'DI' ||
          !/^(?:AutoMapper\.)?IMapper$/.test(call.receiverType || '') || call.semantic?.candidateCount || call.semantic?.argumentErrors ||
          call.semantic?.observedTarget || call.semantic?.target ||
          call.semantic?.errorCodes?.length || catalog.types.some(t => ['IMapper','MapperConfiguration','Profile','List'].includes(t.name))) return null;
      const registrations = singleRegistrations.filter(r => inComposition(r,compositionProject) && r.contract==='AutoMapper.IMapper');
      if (registrations.length!==1 || registrations[0].activationStatus!=='RESOLVED' || registrations[0].mutationUnverified || !registrations[0].sourceMapperPairs) return null;
      const element = type => /^(?:(?:System\.Collections\.Generic\.)?List)<(.+)>$/.exec(type || '')?.[1] || type;
      if ((element(call.semantic?.argumentTypes?.[0])!==call.semantic?.argumentTypes?.[0]) !== (element(call.genericArguments[0])!==call.genericArguments[0])) return null;
      const input = resolve(element(call.semantic?.argumentTypes?.[0]),target.type), output=resolve(element(call.genericArguments[0]),target.type);
      if(input.length!==1||output.length!==1||![...input,...output].every(t=>t.sourceMapperData&&!t.syntaxErrors&&!t.preprocessorUncertain))return null;
      const profiles=resolve(registrations[0].sourceMapperProfile,target.type);
      if(profiles.length!==1)return null;
      const pairs=registrations[0].sourceMapperPairs.filter(([from,to])=>resolve(from,profiles[0]).includes(input[0])&&resolve(to,profiles[0]).includes(output[0]));
      return pairs.length===1 ? call.genericArguments[0] : null;
    }
    function unresolved(target, call) {
      const ext = resolveExternalFrameworkCall(target, call);
      if (ext) {
        const data = repositoryName(target.type.name);
        links.push({
          ...link('SERVICE', target.type.file, call.line, ext.symbol, .65, ['EXTERNAL_FRAMEWORK_CALL', 'CALL_SITE_LINE_' + call.line]),
          segment: data ? 'DATA' : 'CORE'
        });
        if (!data && !ext.nonDataEffect) links.push(missing('TABLE', 'DATA_CONTINUATION_UNKNOWN'));
        return;
      }
      const data = repositoryName(target.type.name);
      const mapperAmbiguous = (call.name === 'Map' && /^(?:AutoMapper\.)?IMapper$/.test(call.receiverType || '') || call.name === 'ProjectTo') &&
        catalog.mapperPairAmbiguousProjects?.includes(compositionProject);
      const base = missing('UNRESOLVED', 'APPLICATION_CONTINUATION_UNRESOLVED');
      const reasons = mapperAmbiguous ? [...base.reasons, 'MAPPER_PAIR_AMBIGUOUS'] : base.reasons;
      links.push({ ...base, reasons, file: target.type.file, line: call.line, symbol: call.name, segment: data ? 'DATA' : 'CORE' });
      if (!data) links.push(missing('TABLE', 'DATA_CONTINUATION_UNKNOWN'));
    }
    function stopContinuation(target, reason) {
      stoppedTargets.add((target.type.file || '') + ':' + target.method.line);
      const boundary = links.findLast(l => l.file === target.type.file && l.line === target.method.line &&
        ['WEB_ACTION','API_ACTION','SERVICE','REPOSITORY'].includes(l.kind));
      if (boundary) {
        boundary.confidence = Math.min(boundary.confidence, .65);
        boundary.reasons = [...new Set([...boundary.reasons, reason])];
      }
    }
    function capData(start, reasons, end = links.length) {
      for (const l of links.slice(start, end).filter(l => dataKinds.has(l.kind))) {
        // The selected source extension declaration is independent of its
        // unverified SQL effects. Its TABLE links still receive every cap.
        if (l.kind === 'REPOSITORY' && (l.reasons.includes('SOURCE_EXTENSION_SIGNATURE_PROVEN') || r27RoleOnly.has(l))) continue;
        l.confidence = Math.min(l.confidence, .65);
        l.reasons = [...new Set([...l.reasons, ...reasons])];
      }
    }
    function visit(target, depth, stack) {
      const parent = indexParent(links);
      try { return visitBody(target, depth, stack); }
      finally { setIndexParent(links, parent); }
    }
    function visitBody(target, depth, stack) {
      const caller = indexParent(links);
      if (target.type.metadataOnly) {
        // A declared signature cannot establish a method's complete effects.
        links.push(missing('TABLE', 'DLL_BODY_UNAVAILABLE'));
        return;
      }
      const key = target.type.file + ':' + target.type.qualifiedName + ':' + target.method.column + ':' + target.method.signature;
      if (stack.has(key) || depth > 12) { links.push(missing('SERVICE', 'BACKEND_CALL_CYCLE_OR_DEPTH')); return; }
      visitedTargets.set((target.type.file || '') + ':' + target.method.line, target);
      const next = new Set([...stack, key]);
      const start = links.length;
      const unreachable = target.method.calls.find(c => c.executionUnreachable || !navigationFlowSafe(target, c));
      if (unreachable) {
        // Stop before database/model expansion, which also consumes the method's
        // syntax. A resolved symbol does not prove that its call can execute.
        unresolved(target, unreachable);
        return;
      }
      if (commitMethods.has(methodKey(target))) return [];
      const continuationCalls=onContinuation(target);
      setIndexParent(links, caller);
      const ownDataStart = links.length;
      const database = dbsets(target);
      const syntaxDatabase = createIndexLinks(hasIndexLinks(links));
      setIndexParent(syntaxDatabase, caller);
      appendDatabase(target, syntaxDatabase);
      let databaseResult = ef.append(target, syntaxDatabase, caller);
      const semanticProject=catalog.semanticProjects?.find(p=>project(p.file)===project(target.type.file));
      const projectAllowed=['AVAILABLE','TARGET_FRAMEWORK_UNAVAILABLE','TARGET_FRAMEWORK_SUBSTITUTED','PACKAGE_REFERENCES_PARTIAL'].includes(semanticProject?.status);
      const partialEfAllowed = Boolean(catalog.hasEfBinary && !catalog.efApiBlocked && semanticProject?.errors > 0 && !databaseResult.resolved &&
        !databaseResult.links.some(l => l.reasons.some(r => ['SOURCE_EF_MAPPING_CONFLICT', 'EF_MAPPING_CONFLICT', 'EF_CONDITIONAL_MODEL', 'EF_CONDITIONAL_CONFIGURATION', 'EF_CUSTOM_CONVENTIONS_UNEVALUATED', 'EF_NAMING_CONVENTION_UNEVALUATED', 'EF_EXTERNAL_MODEL_OR_CONVENTION', 'EF_CONFIGURATION_DISCOVERY_UNEVALUATED', 'EF_CUSTOM_MODEL_HELPER_UNEVALUATED', 'EF_MODEL_SHAPE_UNEVALUATED', 'EF_LOCAL_FLOW_UNRESOLVED', 'EF_TABLE_UNRESOLVED', 'EF_METHOD_UNRESOLVED'].includes(r))));
      const modeled = knownEfPath(target, database, dataSyntax, {catalog,sources,project,resolve,hierarchy,isPlatformCall,hasExternalSideEffect,getGlobalUsings,mapperProjection:r52Projection,partialEfAllowed,deferredCommit:deferredCommits.has(methodKey(target)),projectAllowed:projectAllowed &&
        !catalog.apiModelBlockedProjects?.some(p=>p.api==='EF'&&project(p.file)===project(target.type.file))});
      if (modeled) {
        const reasons=['KNOWN_API_MODEL',KNOWN_API_MODEL_VERSION,'EF_API_RECIPE_PACKAGE_REFERENCE','STATIC_DATA_PATH_RESOLVED',
          ...(target.type.closedGenericBinding ? ['CLOSED_GENERIC_SOURCE_BINDING'] : [])];
        const tableConfidence = modeled.mapping.confidence ?? .92;
        databaseResult={resolved:true,links:[
          ...syntaxDatabase.filter(l=>l.symbol&&l.kind!=='TABLE').map(l=>copyIndexLink(l,{...l,confidence:.92,reasons})),
          ...modeled.effects.map(e=>link('TABLE',modeled.mapping.file,modeled.mapping.line,modeled.mapping.table,tableConfidence,reasons,{op:e.op}))
        ]};
      }
      const navigation = efNavigationEffects(target, database, dataSyntax, { catalog, sources, project, resolve, hierarchy, getGlobalUsings, efModel, projectAllowed,
        mappingBlocked: catalog.efApiBlocked || catalog.apiModelBlockedProjects?.some(p => p.api === 'EF' && project(p.file) === project(target.type.file)) });
      for (const effect of navigation.effects) if (!databaseResult.links.some(l => l.kind === 'TABLE' && l.symbol === effect.table && l.op === 'READ')) {
        databaseResult.links.push(link('TABLE', effect.file, effect.line, effect.table, effect.confidence,
          ['EF_NAVIGATION_READ', 'KNOWN_API_MODEL', KNOWN_API_MODEL_VERSION], { op: 'READ', entity: effect.entity, context: effect.context }));
      }
      if (navigation.unverified) {
        databaseResult.resolved = false;
        for (const l of databaseResult.links) {
          l.confidence = Math.min(l.confidence, .65);
          l.reasons = [...new Set([...l.reasons, 'EF_INCLUDE_TARGET_UNVERIFIED'])];
        }
        if (!databaseResult.links.length) databaseResult.links.push(missing('TABLE', 'EF_INCLUDE_TARGET_UNVERIFIED'));
      }
      const interceptorReasons = [...new Set(database.flatMap(db => interposition.efReasons(db.context)))];
      if (interceptorReasons.length) for (const l of databaseResult.links) if (['DBSET','TABLE'].includes(l.kind)) {
        l.confidence = Math.min(l.confidence,.65);
        l.reasons = [...new Set([...l.reasons,...interceptorReasons])];
      }
      let dataParent = caller, dataLeaf = false;
      for (const dataLink of databaseResult.links) {
        if (dataLeaf && ['DBSET','ENTITY_CONFIG'].includes(dataLink.kind)) { dataParent = caller; dataLeaf = false; }
        setIndexParent(links, dataParent);
        links.push(dataLink);
        // A table is a leaf; another effect cannot descend from it.
        if (dataLink.kind !== 'TABLE') dataParent = dataLink;
        else dataLeaf = true;
      }
      const dapperPackages = [...sources].filter(([f]) => f.endsWith('.csproj') && project(f) === project(target.type.file));
      const dapperPackage = dapperPackages.length === 1 && (() => {
        const xml = dapperPackages[0][1].replace(/<!--[\s\S]*?-->/g, '');
        return !/\bCondition\s*=/.test(xml) && /<PackageReference\b[^>]*\bInclude\s*=\s*["']Dapper["']/.test(xml);
      })();
      // A source DbContext can expose the relational connection even when EF
      // metadata is absent. This proves a SQL candidate, never Dapper binding.
      const efConnectionCalls = new Set(target.method.calls.filter(call => {
        const match = /^(?:this\.)?([A-Za-z_]\w*)\.Database\.GetDbConnection\(\)$/.exec(call.receiver || '');
        if (!match || dataSyntax?.declaredExtensions?.includes('GetDbConnection')) return false;
        const facts = dataSyntax?.calls?.find(f => f.file === target.type.file && f.line === call.line && f.column === call.column);
        if (!facts?.efImport || dataSyntax.declaredTypes?.some(n => ['DbContext','DatabaseFacade','DbConnection'].includes(n))) return false;
        const contexts = resolve(receiverTypeOf(match[1], target), target.type);
        return contexts.length === 1 && isContext(contexts[0]) && !hierarchy(contexts[0]).some(t =>
          Object.hasOwn(t.fields || {}, 'Database') || t.properties?.some(p => p.name === 'Database') || t.methods?.some(m => m.name === 'GetDbConnection'));
      }));
      const sql = appendSqlData(target, dataSyntax, { link, missing, dapperPackage, efConnectionCalls, hasDapperBinary: catalog.hasDapperBinary ||
        catalog.apiModelBlockedProjects?.some(p=>p.api==='Dapper'&&project(p.file)===project(target.type.file)),projectAllowed:projectAllowed&&target.method.semantic?.sourceIdentity, sources, transportCalls:continuationCalls });
      for (const sqlLink of sql.links) { setIndexParent(links, caller); links.push(sqlLink); }
      if (onDataAnalysis) dataExports.push({ target, database, modeled, databaseResult, sql, interceptorReasons });
      let repositoryCalls = 0;
      const contextCalls = target.method.calls.filter(c => c.receiverType && resolve(c.receiverType, target.type).some(isContext));
      const writes = target.method.calls.some(c => /^(?:SaveChanges(?:Async)?|Add(?:Async|Range|RangeAsync)?|Update(?:Range)?|Remove(?:Range)?|Attach(?:Range)?|Execute(?:Update|Delete)(?:Async)?)$/.test(c.name) &&
        (generic(c.receiverType, 'DbSet') || resolve(c.receiverType, target.type).some(isContext) || database.some(db => c.receiver === db.access.receiver + '.' + db.property.name)));
      if (contextCalls.some(c => /^(?:Add|Update|Remove|Attach|Find)(?:Async|Range|RangeAsync)?$/.test(c.name)) && !database.length) {
        links.push(missing('DBSET', 'CONTEXT_ENTITY_UNRESOLVED'), missing('TABLE', 'TABLE_UNRESOLVED'));
      }
      const ownDataLinks = links.slice(ownDataStart);
      const mappedLocals = new Map(target.method.calls.filter(c=>c.resultLocal).flatMap(c=>{
        const result=mapperResult(target,c), body=recipeBody(sources,target), name=c.resultLocal;
        return result && [...body.matchAll(new RegExp('\\b'+name+'\\s*=(?!=)','g'))].length===1 && !new RegExp('\\b(?:ref|out)\\s+'+name+'\\b').test(body) ? [[name,result]] : [];
      }));
      for (let call of target.method.calls) {
        setIndexParent(links, caller);
        if (skipCalls.has(call)||continuationCalls.has(call)||sql.handled.has(call)||modeled?.handled.has(call)) continue;
        if (call.semantic?.materializedLinqPure) continue;
        if (mapperResult(target,call)) continue;
        if (mappedLocals.has(call.firstIdentifier)) call={...call,sourceModeledArguments:true,argumentTypes:[mappedLocals.get(call.firstIdentifier),...call.argumentTypes.slice(1)]};
        // Mapping an argument does not consume its enclosing application call.
        // Only an exact, sole argument may borrow this proven destination type.
        if (call.argumentCount === 1 && r52Registration()) {
          const spelling = text => diTokens(text || '').map(t => t.value).join('');
          const nested = target.method.calls.filter(c => c !== call && r52MapResult(target, c) &&
            spelling(call.expression).endsWith('(' + spelling(c.expression) + ')'));
          if (nested.length === 1) call = { ...call, sourceModeledArguments: true, argumentTypes: [r52MapResult(target, nested[0])] };
        }
        const parameterFact = dataSyntax.calls?.find(f => f.file === target.type.file && f.column === call.column && f.line === call.line && f.spanLength === call.spanLength);
        if (projectAllowed && dapperPackage && parameterFact?.dapperParameters && !call.semantic?.target?.file &&
            !catalog.apiModelBlockedProjects?.some(p => p.api === 'Dapper' && project(p.file) === project(target.type.file))) continue;
        // A partial member's type belongs to its declaration's lexical scope.
        // Importing namespaces from the calling part can lose or replace it.
        const field = /^(?:this\.)?([A-Za-z_]\w*)$/.exec(call.receiver || '')?.[1];
        if (field && !Object.hasOwn(target.type.declaredFields || {}, field) && call.semantic?.status !== 'RESOLVED' &&
            (call.receiver.startsWith('this.') || !target.method.localVariables?.includes(field) && !target.method.parameterNames?.includes(field))) {
          const parts = [target.type, ...getPartialDeclarations(target.type)];
          const partial = parts.length > 1 && parts.every(t => {
            const facts = declarationFacts(sources, t);
            return facts.verified && facts.isPartial && !t.typeParameters?.length && !t.syntaxErrors && !t.preprocessorUncertain &&
              JSON.stringify(t.typeParameters) === JSON.stringify(target.type.typeParameters);
          });
          const owners = parts.filter(t => Object.hasOwn(t.declaredFields || {}, field));
          if (partial && owners.length === 1 && owners[0] !== target.type) {
            const declared = resolve(owners[0].declaredFields[field], owners[0]);
            if (declared.length !== 1) { unresolved(target, call); continue; }
            call = { ...call, receiverType: declared[0].qualifiedName };
          }
        }
        if (wcfBoundary(target, call, { types, sources, resolve, hierarchy, project })) {
          links.push(link('EXTERNAL_SERVICE', target.type.file, call.line, target.type.name + '.' + call.name,
            .94, ['WCF_CLIENTBASE_CHANNEL_BOUNDARY_PROVEN', 'EXTERNAL_SERVICE_SOURCE_UNAVAILABLE']));
          continue;
        }
        if (call.adoReaderArgumentUnsafe || !call.adoReaderArgumentSafe && (call.argumentTypes || []).some(t => /(?:^|\.)(?:SqlDataReader|DbDataReader|IDataReader|IDataRecord)$/.test(t || '')) && !isSourceDeclaredType('SqlDataReader')) {
          unresolved(target, call);
          continue;
        }
        let memberSelection = resolveMemberCall(target, call);
        let forwardingBaseProof = false;
        if (call.receiver === 'base' && call.semantic?.status === 'RESOLVED' && plainBaseForwarder(target.type, target.method)) {
          // The call resolver starts at the declared base receiver. Resolve from
          // the current owner here so `base` removes exactly one hierarchy level.
          const candidates = methods(target.type, call);
          if (candidates.length === 1 && candidates[0].type.closedGenericBinding && candidates[0].method.semantic?.sourceIdentity &&
              call.semantic.target?.file === candidates[0].type.file && call.semantic.target?.column === candidates[0].method.column) {
            forwardingBaseProof = true;
            memberSelection = { kind: 'source', receivers: [target.type], candidates };
          }
        }
        if (call.semantic?.sourceDispatchSignatureBound || call.semantic?.status === 'RESOLVED') {
          const receiverTypes = call.receiver === 'base' ? [target.type] : resolve(call.receiverType ||
            call.semantic.observedReceiver?.type || receiverTypeOf(call.receiver, target), target.type);
          const candidates = receiverTypes.flatMap(t => methods(t, call));
          if (receiverTypes.length === 1 && candidates.length === 1 &&
              hierarchy(candidates[0].type).some(t => t.closedGenericBinding) &&
              declarationFacts(sources, candidates[0].type, candidates[0].method).virtualDispatch) {
            memberSelection = closedGenericDispatch(call, candidates[0]) &&
              (call.receiver !== 'base' || plainBaseForwarder(target.type, target.method))
              ? { kind: 'source', receivers: receiverTypes, candidates } : { kind: 'unresolved' };
          }
        }
        if (isPlatformCall(target, call)) continue;
        if (call.semantic?.status !== 'RESOLVED' && dataSyntax.declaredExtensions.includes(call.name) &&
            database.some(db=>call.queryRoot===db.access.receiver+'.'+db.property.name)) { unresolved(target,call);continue; }
        // Recognize a bounded EF query chain only on a visible DbSet root.
        // User-defined terminals/extensions must continue through source code.
        if (/^(?:FromSql|FromSqlRaw|FromSqlInterpolated|Where|OrderBy|OrderByDescending|ThenBy|ThenByDescending|AsNoTracking|AsTracking|AsQueryable|Skip|Take|Select|SelectMany|Include|ThenInclude|Distinct|GroupBy|AsEnumerable|OfType|Cast|DefaultIfEmpty|ToList|ToArray|First|FirstOrDefault|Single|SingleOrDefault|Any|Count|LongCount)(?:Async)?$/.test(call.name) &&
            !call.semantic?.target?.file &&
            !dataSyntax.declaredTypes.some(n=>['DbSet','DbContext','EntityFrameworkQueryableExtensions','RelationalQueryableExtensions'].includes(n)) &&
            !dataSyntax.aliases.some(n=>['Microsoft','System','DbSet','DbContext'].includes(n)) && !dataSyntax.declaredExtensions.includes(call.name) &&
            (database.some(db => !db.setCall && (call.queryRoot === db.access.receiver + '.' + db.property.name || (call.receiver || '').startsWith(db.access.receiver + '.' + db.property.name + '.'))) ||
             /\.(?:FromSql(?:Raw|Interpolated)?|Set\s*<[^>]+>)\s*\(/.test(call.receiver || ''))) continue;
        const handlers = mediatorCandidates(call, target.type, compositionProject);
        if (handlers !== null) {
          const dispatchProven = mediatorDispatchProven({call, target, handlers, catalog, sources, resolve, project});
          if (handlers.length > 1 && !dispatchProven) {
            stopContinuation(target, 'MEDIATOR_HANDLER_AMBIGUOUS');
            continue;
          }
          if (!handlers.length) {
            links.push(missing('SERVICE','MEDIATOR_HANDLER_UNRESOLVED'));
            unresolved(target,call);
          }
          for (const handler of handlers) {
            setIndexParent(links, caller);
            const branchStart = links.length;
            links.push(methodLink('SERVICE',handler,dispatchProven ? .92 : .65,['MEDIATOR_REQUEST_HANDLER_CANDIDATE',
              dispatchProven ? 'MEDIATOR_HANDLER_UNIQUE' : handlers.length === 1 ? 'MEDIATOR_DISPATCH_UNVERIFIED' : 'MEDIATOR_HANDLER_AMBIGUOUS']));
            visit(handler,depth+1,next);
            if (!dispatchProven) capData(branchStart,['MEDIATOR_DISPATCH_UNVERIFIED',...(handlers.length>1?['MEDIATOR_HANDLER_AMBIGUOUS']:[])]);
          }
          continue;
        }
        if (memberSelection.kind === 'unresolved') { unresolved(target, call); continue; }
        if (call.semantic?.status === 'RESOLVED' && call.semantic.framework && !call.semantic.target.file) {
          if (!navigationFlowSafe(target, call)) unresolved(target, call);
          continue;
        }
        // Framework logging is ancillary to the application/data trace. Resolve
        // actual source-defined types normally; never skip by method name alone.
        const logger = /^(?:Microsoft\.Extensions\.Logging\.)?ILogger(?:<.*>)?$/.test(call.receiverType || '') &&
          (call.receiverType.startsWith('Microsoft.Extensions.Logging.') || target.type.usings?.includes('Microsoft.Extensions.Logging') ||
            [...sources].some(([f, text]) => f.endsWith('.csproj') && project(f) === project(target.type.file) && /Sdk="Microsoft\.NET\.Sdk\.Web"/.test(text) && /<ImplicitUsings>\s*enable\s*<\/ImplicitUsings>/.test(text)));
        if (logger && !resolve(call.receiverType, target.type).length && /^Log(?:Trace|Debug|Information|Warning|Error|Critical)$/.test(call.name)) continue;
        const extension = call.semantic?.status === 'RESOLVED' && call.semantic.target?.extension && call.semantic.target.file;
        let receivers = extension ? resolve(call.semantic.target.type, target.type) : (!call.receiver || call.receiver === 'this' || call.receiver === 'base') ? [target.type] : call.receiverType ? resolve(call.receiverType, target.type) : [];
        if (!call.receiver || call.receiver === 'this' || call.receiver === 'base') {
          const staticTypes = !call.receiver ? getStaticUsings(target).flatMap(s => resolve(s, target.type)) : [];
          receivers = [...new Set([...receivers, ...staticTypes])];
        }
        if (!receivers.length && call.receiver) {
          const root = call.receiver.replace(/^this\./, '').split(/[.(\[]/)[0];
          const recType = receiverTypeOf(call.receiver, target, call.receiverType);
          if (recType) {
            receivers = resolve(recType, target.type);
          }
          if (!receivers.length) {
            const alias = getFileAliases(target.type?.file)?.[root] || getGlobalUsingAliases()?.[root];
            if (alias) {
              receivers = resolve(alias, target.type);
            }
          }
          if (!receivers.length) {
            receivers = resolve(call.receiver, target.type);
          }
          if (!receivers.length && root) {
            receivers = resolve(root, target.type);
          }
        }
        if (['source', 'extension'].includes(memberSelection.kind) && call.receiver !== 'base') {
          receivers = memberSelection.receivers || [...new Set(memberSelection.candidates.map(c => c.type))];
        }
        if (!receivers.length && call.receiver) {
          const effType = call.receiverType || receiverTypeOf(call.receiver, target);
          if (effType) {
            const cleanEff = clean(effType);
            const impls = types.filter(t => (t.bases || []).some(b => {
              const bClean = clean(typeArguments(b)?.name || b);
              return bClean === cleanEff || bClean.split('.').at(-1) === cleanEff.split('.').at(-1);
            }));
            if (impls.length > 0) {
              receivers = impls;
            }
          }
        }
        if (receivers.length > 1) {
          const uniqueReceivers = [];
          const seenQualified = new Set();
          for (const r of receivers) {
            const qName = clean(r.qualifiedName || r.name);
            if (!seenQualified.has(qName)) {
              seenQualified.add(qName);
              uniqueReceivers.push(r);
            }
          }
          receivers = uniqueReceivers;
        }
        if (!receivers.length) {
          if (repositoryName(call.receiverType)) links.push(missing('REPOSITORY', call.receiverType.includes('<') ? 'GENERIC_REPOSITORY_BINDING_UNRESOLVED' : 'REPOSITORY_TYPE_UNRESOLVED'));
          else if (call.receiverType && registrations.some(r => inComposition(r, compositionProject) && clean(r.contract) === clean(call.receiverType))) {
            // A source-visible DI contract proves this is an expected backend
            // dependency even when its source assembly was omitted. Do not
            // silently end the chain at the API action in that case.
            links.push(missing('SERVICE', 'BACKEND_TYPE_UNRESOLVED'));
          }
          const root = (call.receiver || '').replace(/^this\./, '').split(/[.(\[]/)[0];
          const dependency = Object.hasOwn(target.type.fields || {}, root) || target.method.parameterNames?.includes(root);
          // An omitted interface/source/DI file cannot prove a terminal action.
          // EF accesses already represented by DBSET links are handled separately.
          const represented = database.some(db => call.receiver === db.access.receiver + '.' + db.property.name || (db.setCall || db.viaSet) && call.receiver.startsWith(db.access.receiver + '.Set<'));
          const externalApplicationType = call.receiverType && !/^(?:System\.|Task(?:<|$)|(?:List|IEnumerable|IQueryable|ICollection)<)/.test(call.receiverType);
          const opaqueConstruction = /^new\s/.test(call.receiver || '');
          const opaqueStaticType = /(?:^|[.:])[A-Z_]\w*(?:<[^>]+>)?$/.test(call.receiver || '');
          const dbCall = (isPrimaryDbAccessCall(target, call) || isSecondaryDbAccessCall(target, call)) &&
            !hasSourceDeclaredMethod(call, target) && !isSourceDeclaredType(call.receiverType);
          if (!isPlatformCall(target, call) && !represented && !generic(call.receiverType, 'DbSet') && !dbCall) {
            unresolved(target, call);
          }
          continue;
        }
        const kind = repositoryName(call.receiverType) ? 'REPOSITORY' : 'SERVICE';
        let repositoryCall = false;
        for (const receiver of receivers) {
          // EF persistence methods live in framework assemblies, not a missing
          // application service. DbSet/ToTable links already describe the data path.
          if (isContext(receiver) && !methods(receiver, call).length) continue;
          let implementations = [receiver], reasons = ['DECLARED_RECEIVER_TYPE', 'CALL_SITE_LINE_' + call.line,
            ...(semanticProject?.status === 'PACKAGE_REFERENCES_PARTIAL' ? ['PACKAGE_REFERENCES_PARTIAL'] : []),
            ...(call.semantic?.sourceBound?['SOURCE_CALL_REFERENCE_INDEPENDENT']:[]),
            ...(call.semantic ? [call.semantic.status === 'RESOLVED' ? 'SEMANTIC_CALL_TARGET' : 'SEMANTIC_CALL_' + call.semantic.status] : [])], confidence = .94;
          if (call.semantic && call.semantic.status !== 'RESOLVED' && !receiver.metadataOnly) {
            confidence = .88;
            reasons.push('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');
          }
          if (memberSelection.uncertain) {
            confidence = Math.min(confidence,.65);
            reasons.push('INSTANCE_APPLICABILITY_UNVERIFIED');
          }
          let constructionProof = null;
          const receiverFlow = receiver.kind === 'InterfaceDeclaration' ? call.receiverFlow : null;
          const serviceKey = normalizeServiceKey(receiverFlow?.serviceKey);
          const matchesKey = r => normalizeServiceKey(r.serviceKey) === serviceKey || (r.registrationKind === 'RemoveAll' && r.serviceKey === null);
          const isOpenContract = r => Boolean(typeArguments(clean(r.contract))?.args.every(a => !a));
          const allMatchingDi = singleRegistrations.filter(r => inComposition(r, compositionProject) &&
            matchesKey(r) && (resolve(r.contract, r).includes(receiver) || registrationTargets(r, receiver).length));
          const closedMatchingDi = allMatchingDi.filter(r => !isOpenContract(r));
          const openMatchingDi = allMatchingDi.filter(r => isOpenContract(r));
          const closedOverridesOpen = closedMatchingDi.length === 1 && openMatchingDi.length > 0 &&
            !closedMatchingDi[0].uncertain && !closedMatchingDi[0].bindingUnverified && !closedMatchingDi[0].mutationUnverified &&
            !closedMatchingDi[0].replacementSourceOnly && closedMatchingDi[0].registrationKind !== 'RemoveAll' &&
            openMatchingDi.every(r => !r.mutationUnverified && !r.replacementSourceOnly && !r.bindingUnverified && r.registrationKind !== 'RemoveAll');
          const enumerableFlow = receiverFlow?.status === 'DI_ENUMERABLE';
          const enumerable = enumerableFlow ? catalog.enumerableServiceRegistrations?.find(r =>
            r.contract === receiverFlow.contract && inComposition(r, compositionProject)) : null;
          const enumerableSafe = enumerable?.descriptors.length > 0 && enumerable.descriptors.every(r =>
            r.activationStatus === 'RESOLVED' && !r.mutationUnverified && !r.bindingUnverified && !r.uncertain);
          const orderedDi = enumerableSafe ? [receiverFlow.selection.startsWith('First') ? enumerable.descriptors[0] : enumerable.descriptors.at(-1)] : [];
          const effectiveDi = enumerableSafe ? orderedDi : closedOverridesOpen ? closedMatchingDi : allMatchingDi;
          const diBlocked = enumerableFlow && !enumerableSafe || ['CONSTRUCTION', 'UNVERIFIED'].includes(receiverFlow?.status) || receiverFlow?.keyedUnverified || catalog.customControllerActivation || catalog.diUnverifiedProjects?.includes(compositionProject) || target.type.diActivationUnverified || receiver.genericConstraintUnverified || effectiveDi.some(r =>
            r.mutationUnverified || r.replacementSourceOnly && !enumerableSafe || r.registrationKind === 'RemoveAll' || registrationTargets(r,receiver).some(t => t.genericConstraintUnverified || t.openGenericContractUnverified));
          // R38: source-bound self registration proves concrete dispatch even
          // when an unrelated missing package makes applicability incomplete.
          const self = effectiveDi.length === 1 && effectiveDi[0];
          const selfTarget = methods(receiver, call);
          const selfRegistered = receiver.kind === 'ClassDeclaration' && !diBlocked && self &&
            /^(?:AddScoped|AddTransient|AddSingleton|AddHttpClient)$/.test(self.registrationKind) &&
            !self.uncertain && !self.bindingUnverified && !self.mutationUnverified && !self.replacementSourceOnly &&
            !self.lastRegistrationWins && clean(self.contract) === clean(self.implementation) &&
            registrations.filter(r => inComposition(r, compositionProject) && resolve(r.contract, r).includes(receiver)).length === 1 &&
            receiver.diConstructors?.length === 1 && receiver.diConstructors[0].public && self.activationStatus === 'RESOLVED' &&
            call.receiverFlow?.status === 'DI' && call.semantic?.sourceTargetBound && call.semantic?.sourceSignatureBound &&
            !call.semantic.argumentErrors && receivers.length === 1 && selfTarget.length === 1 &&
            selfTarget[0].method.semantic?.sourceTargetIdentity &&
            call.semantic.observedTarget?.file === selfTarget[0].type.file &&
            call.semantic.observedTarget?.column === selfTarget[0].method.column &&
            declarationFacts(sources, selfTarget[0].type, selfTarget[0].method).verified &&
            !declarationFacts(sources, selfTarget[0].type, selfTarget[0].method).virtualDispatch;
          if (selfRegistered) {
            memberSelection = { ...memberSelection, uncertain: false };
            confidence = Math.max(confidence, .92);
            reasons = reasons.filter(r => !['INSTANCE_APPLICABILITY_UNVERIFIED', 'SEMANTIC_CALL_UNAVAILABLE', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'].includes(r));
            reasons.push('DI_SOURCE_BINDING_INDEPENDENT', 'ROSLYN_SOURCE_CALL_TARGET_PROVEN');
          }
          if(diBlocked){confidence=.65;reasons.push(receiverFlow?.status === 'CONSTRUCTION' ? 'RECEIVER_INITIALIZER_SEMANTICS_UNAVAILABLE' : receiverFlow?.status === 'UNVERIFIED' ? 'RECEIVER_ASSIGNMENT_UNVERIFIED' : 'DI_REGISTRATION_MUTATION_UNVERIFIED');}
          if (receiver.kind === 'InterfaceDeclaration') {
            const localConstruction = call.receiverFlow?.status === 'CONSTRUCTION';
            const sourceConstruction = call.receiverFlow?.status === 'SOURCE';
            const di = localConstruction || sourceConstruction ? [] : effectiveDi.filter(r => registrationTargets(r,receiver).length);
            implementations = [...new Set(di.flatMap(r => registrationTargets(r,receiver)))];
            if (localConstruction) {
              implementations = resolve(call.receiverFlow.implementation, target.type).filter(t =>
                hierarchy(t).some(owner => owner.bases.some(base => resolve(base, owner).includes(receiver))));
              // The cached semantic catalog binds the interface call, but does
              // not expose the initializer symbol for this lexical supplement.
              // Retain the type candidate without certifying dispatch or data.
              confidence = .65;
              reasons.push('RECEIVER_SINGLE_ASSIGNMENT_TYPE_CANDIDATE');
            }
            if (!localConstruction) reasons.push('DI_REGISTRATION_SYNTAX');
            if(di.some(r=>r.bindingUnverified)){
              // PE identity is independently proven; its unavailable body
              // already stops continuation. Source paths still need DI proof.
              if(!implementations.every(t=>t.metadataOnly))confidence=.88;
              reasons.push('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');
            }
            if(di.some(r=>r.uncertain)){confidence=.65;reasons.push('DI_REGISTRATION_ACTIVATION_UNVERIFIED');}
            if (di.length > 1) { confidence = .55; reasons.push('DI_MULTIPLE_REGISTRATIONS'); }
            if (enumerableSafe && !diBlocked) { confidence = Math.min(confidence, .92); reasons.push('DI_ENUMERABLE_ORDER_SELECTED'); }
            if (!enumerableFlow && di.some(r => r.lastRegistrationWins)) reasons.push('DI_LAST_REGISTRATION_WINS');
            if (!enumerableFlow && di.some(r => r.replacementSourceOnly)) {
              reasons.push('DI_MULTIPLE_REGISTRATIONS');
              if (new Set(registrations.filter(r => !r.serviceKey && inComposition(r, compositionProject) && resolve(r.contract,r).includes(receiver)).map(r => r.implementation)).size > 1)
                reasons.push('DI_MULTIPLE_IMPLEMENTATIONS');
            }
            if (!implementations.length) {
              const field=call.receiverFlow?.field||call.receiver.replace(/^this\./,'');
              const proofs = (target.type.constructionProofs || []).filter(b => b.field === field &&
                (!b.needsDefault || defaultActivation.has(target.type)));
              const allBindings = [
                ...(target.type.constructorBindings || []),
                ...hierarchy(target.type).flatMap(t => t.constructorBindings || []), ...proofs
              ].filter(b => b.field === field);
              let defaultBindings = allBindings.filter(b => b.isDefault || b.singleConcrete);
              if (!defaultBindings.length) defaultBindings = allBindings;
              implementations = [...new Set(defaultBindings.flatMap(b => resolve(b.implementation, target.type)))]
                .filter(t => hierarchy(t).some(owner => owner.bases.some(base => resolve(base, owner).includes(receiver))));
              if (!implementations.length) {
                if (serviceKey !== null) { links.push(missing(kind, 'DI_IMPLEMENTATION_UNRESOLVED')); unresolved(target, call); continue; }
                const concreteImpls = types.filter(t => t.kind !== 'InterfaceDeclaration' && hierarchy(t).some(owner => (owner.bases || []).some(base => resolve(base, owner).includes(receiver) || clean(typeArguments(base)?.name || base) === receiver.name)));
                if (concreteImpls.length === 1) {
                  implementations = concreteImpls;
                  confidence = .65;
                  reasons.push('SINGLE_CONCRETE_IMPLEMENTATION_INFERRED');
                } else {
                  stopContinuation(target, 'DI_IMPLEMENTATION_UNRESOLVED');
                  continue;
                }
              } else {
                confidence = .65;
                reasons.push('FIELD_CONSTRUCTION_CANDIDATE', 'FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED');
              }
              const isSingleConcrete = allBindings.length > 0 && allBindings.every(b => b.singleConcrete) && implementations.length === 1;
              if (isSingleConcrete) {
                reasons.push('POOR_MANS_DI_RESOLVED', 'CONSTRUCTOR_CHAIN_DELEGATION');
              } else if (allBindings.some(b => b.conditional)) {
                reasons.push('FACTORY_SELECTION_CONDITIONAL');
              }
              const selected = proofs.filter(b => resolve(b.implementation, target.type).length === 1 &&
                implementations.includes(resolve(b.implementation, target.type)[0]));
              const hasDiConflict = registrations.some(r => inComposition(r, compositionProject) &&
                (resolve(r.contract, r).includes(receiver) || selected.some(s => s.needsDefault) && (resolve(r.contract, r).includes(target.type) || resolve(r.implementation, r).includes(target.type))));
              const externalContainer = catalog.customControllerActivation || [...sources].some(([file,text]) => /\.(?:config|cs)$/.test(file) && /\b(?:Unity(?:Container)?|Autofac|Ninject|Windsor(?:Container)?|StructureMap|SimpleInjector|DryIoc|Lamar|LightInject|Grace|Castle\.MicroKernel)\b/.test(text));
              if (selected.length === 1 && implementations.length === 1 && !implementations[0].isAbstract &&
                  !implementations[0].syntaxErrors && !target.type.preprocessorUncertain && !externalContainer && !diBlocked && !hasDiConflict &&
                  (!call.semantic?.activationUncertain || call.semantic?.fieldConstructionActivationSafe)) {
                constructionProof = selected[0];
                confidence = call.semantic?.status === 'RESOLVED' || call.semantic?.sourceBound ? .94 : .88;
                reasons = reasons.filter(r => r !== 'FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED');
                reasons.push('SOURCE_FIELD_CONSTRUCTION_PROVEN', constructionProof.factory ? 'SINGLE_RETURN_FACTORY_PROVEN' : 'SINGLE_ASSIGNMENT_CONSTRUCTION_PROVEN');
              }
            }
            if (implementations.length > 1) { confidence = .55; reasons.push('DI_MULTIPLE_IMPLEMENTATIONS'); }
          }
          if (receivers.length > 1) { confidence = .55; reasons.push('RECEIVER_TYPE_AMBIGUOUS'); }
          for (const implementation of implementations) {
            const contracts = receiver.kind === 'InterfaceDeclaration' ? methods(receiver, call) : [];
            // Bind against the declared interface first: an implementation-only
            // overload is invisible at this call site, and parameter names may differ.
            const targets = receiver.kind === 'InterfaceDeclaration'
              ? contracts.flatMap(contract => methods(implementation, { name: call.name, argumentCount: contract.method.parameterCount }).filter(t =>
                t.method.parameterCount === contract.method.parameterCount && t.method.parameterTypes?.every((p, i) => normalizedType(p) === normalizedType(contract.method.parameterTypes[i]))))
              : methods(implementation, call).filter(c => !['source','extension'].includes(memberSelection.kind) ||
                memberSelection.candidates.some(selected => selected.type === c.type && selected.method === c.method));
            if (!targets.length) {
              const isController = controller || isControllerBase(target.type) || isControllerBase(implementation);
              const frameworkAction = isController && (!call.receiver || call.receiver === 'this' || call.receiver === 'base') && knownControllerCall(target,call) && !hasExternalSideEffect(call) && !hasSourceDeclaredMethod(call, target) && isPlatformCall(target, call);
              if (!frameworkAction && !isPlatformCall(target, call)) {
                if (call.receiverType) links.push(missing(kind, 'BACKEND_METHOD_UNRESOLVED'));
                unresolved(target, call);
              }
              continue;
            }
            for (const candidate of targets) {
              setIndexParent(links, caller);
              const r45Evidence = dbContextPersistenceMethod(candidate, implementation);
              const r45Direct = r45Evidence === 'CONTEXT_CALL';
              let actualKind = repositoryName(candidate.type.name) || kind === 'REPOSITORY' || r45Direct ||
                (!serviceRole(implementation) && !serviceRole(candidate.type) && repositoryMethod(candidate)) ? 'REPOSITORY' : kind;
              if (constructionProof && call.semantic?.sourceInterfaceBound && contracts.length === 1 && targets.length === 1 &&
                  candidate.method.semantic?.sourceIdentity && !candidate.type.genericBinding) {
                confidence = .92;
                reasons = reasons.filter(r => r !== 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');
                reasons.push('SOURCE_INTERFACE_CONSTRUCTION_BINDING_PROVEN');
              }
              if (actualKind === 'REPOSITORY') repositoryCall = true;
              const branchStart = links.length;
              // Exact source target proof is independent of implementation-body
              // effects. Body/data links retain their own fail-closed gates.
              const observed = call.semantic?.observedTarget;
              const exactDirectTarget = receiver.kind !== 'InterfaceDeclaration' &&
                receiver.diConstructors?.length===1 && receiver.diConstructors[0].public && receiver.diConstructors[0].simple &&
                registrations.filter(r=>matchesKey(r)&&inComposition(r,compositionProject)&&resolve(r.contract,r).includes(receiver)).length===1 &&
                call.receiverFlow?.status === 'DI' &&
                singleRegistrations.filter(r => matchesKey(r) && inComposition(r, compositionProject) && resolve(r.contract,r).includes(receiver)).length === 1 &&
                singleRegistrations.some(r => matchesKey(r) && inComposition(r, compositionProject) && !r.uncertain && !r.bindingUnverified &&
                  !r.mutationUnverified && !r.replacementSourceOnly && resolve(r.contract,r).includes(receiver) && registrationTargets(r,receiver).includes(implementation)) &&
                observed?.file === candidate.type.file && observed?.column === candidate.method.column;
              const exactInterfaceTarget = receiver.kind === 'InterfaceDeclaration' && contracts.length === 1 &&
                candidate.method.semantic?.implementedInterfaces?.some(m => m.file === observed?.file && m.column === observed?.column) &&
                ['DI', 'SOURCE'].includes(receiverFlow?.status) &&
                (constructionProof || effectiveDi.filter(r => registrationTargets(r, receiver).length).length === 1 &&
                  effectiveDi.some(r => !r.uncertain && !r.bindingUnverified &&
                    !r.mutationUnverified && !r.replacementSourceOnly && registrationTargets(r, receiver).includes(implementation)));
              const enumerableTarget = enumerableSafe && !diBlocked && receiver.kind === 'InterfaceDeclaration' &&
                contracts.length === 1 && candidate.method.semantic?.implementedInterfaces?.some(m => m.file === observed?.file && m.column === observed?.column) &&
                (call.semantic?.status === 'RESOLVED' || call.semantic?.sourceInterfaceBound);
              const sourceTargetBinding = confidence >= .88 && call.semantic?.sourceTargetBound && (call.semantic?.receiverFieldReadonly || enumerableTarget) && candidate.method.semantic?.sourceTargetIdentity &&
                !memberSelection.uncertain && !diBlocked && receivers.length === 1 && implementations.length === 1 && targets.length === 1 &&
                (!candidate.type.genericBinding || candidate.type.closedGenericBinding && !candidate.type.genericSubstitutionUnverified && !candidate.type.genericConstraintUnverified && !candidate.type.openGenericContractUnverified) &&
                (exactDirectTarget || exactInterfaceTarget || enumerableTarget);
              if (isPureHttpClientWrapper(candidate, implementation, onContinuation !== defaultNoop)) {
                let wrapperConf = targets.length > 1 || call.semantic?.status === 'AMBIGUOUS' ? .55 : confidence;
                if (candidate.type.syntaxErrors) wrapperConf = Math.min(.35, wrapperConf);
                if (sourceTargetBinding) wrapperConf = Math.max(wrapperConf, .92);
                else if (catalog.semanticProjects && candidate.method.semantic?.status !== 'RESOLVED' &&
                         !(candidate.method.semantic?.sourceIdentity && (reasons.includes('SOURCE_CALL_REFERENCE_INDEPENDENT') || reasons.includes('SOURCE_INTERFACE_CONSTRUCTION_BINDING_PROVEN'))) &&
                         wrapperConf >= .9) {
                  wrapperConf = .88;
                }
                const hadDefaultActivation = defaultActivation.has(candidate.type);
                if (constructionProof?.createdWithDefault) defaultActivation.add(candidate.type);
                visit(candidate, depth + 1, next);
                if (!hadDefaultActivation) defaultActivation.delete(candidate.type);
                if (wrapperConf < .9) {
                  const capReasons = reasons.filter(r => !r.startsWith('CALL_SITE_LINE_') && r !== 'DECLARED_RECEIVER_TYPE' && r !== 'DI_REGISTRATION_SYNTAX');
                  for (const l of links.slice(branchStart)) {
                    if (l.confidence > wrapperConf) {
                      l.confidence = wrapperConf;
                      l.reasons = [...new Set([...(l.reasons || []), ...capReasons])];
                    }
                  }
                }
                continue;
              }
              const vKey = candidate.type.file + ':' + candidate.type.qualifiedName + ':' + candidate.method.column + ':' + candidate.method.signature;
              const callSiteConf = targets.length > 1 || call.semantic?.status === 'AMBIGUOUS' ? .55 : confidence;
              if (!candidate.type.metadataOnly && !next.has(vKey) && depth + 1 <= 12 && completedVisits.has(vKey)) {
                const prev = completedVisits.get(vKey);
                prev.entry.visitCount = (prev.entry.visitCount || 1) + 1;
                prev.entry.callLines = [...new Set([...(prev.entry.callLines || [prev.firstCallLine].filter(Boolean)), call.line])];
                if (!prev.entry.reasons.includes('CALL_SITE_LINE_' + call.line)) {
                  prev.entry.reasons = [...prev.entry.reasons, 'CALL_SITE_LINE_' + call.line];
                }
                if (callSiteConf < prev.entry.confidence) {
                  prev.entry.confidence = Math.min(prev.entry.confidence, callSiteConf);
                }
                if (targets.length > 1 || implementations.length > 1 || receivers.length > 1) capData(prev.branchStart, ['DATA_CALL_TARGET_AMBIGUOUS'], prev.branchEnd);
                if (memberSelection.uncertain) capData(prev.branchStart, ['INSTANCE_APPLICABILITY_UNVERIFIED'], prev.branchEnd);
                if (reasons.includes('DI_REGISTRATION_ACTIVATION_UNVERIFIED')) capData(prev.branchStart, ['DI_REGISTRATION_ACTIVATION_UNVERIFIED'], prev.branchEnd);
                if (reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')) capData(prev.branchStart, ['DI_REGISTRATION_MUTATION_UNVERIFIED'], prev.branchEnd);
                if (reasons.includes('RECEIVER_INITIALIZER_SEMANTICS_UNAVAILABLE')) capData(prev.branchStart, ['RECEIVER_INITIALIZER_SEMANTICS_UNAVAILABLE'], prev.branchEnd);
                if (reasons.includes('RECEIVER_ASSIGNMENT_UNVERIFIED')) capData(prev.branchStart, ['RECEIVER_ASSIGNMENT_UNVERIFIED'], prev.branchEnd);
                if (reasons.includes('DI_MULTIPLE_REGISTRATIONS')) capData(prev.branchStart, ['DI_MULTIPLE_REGISTRATIONS'], prev.branchEnd);
                if (reasons.includes('FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED')) capData(prev.branchStart, ['FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED'], prev.branchEnd);
                if (reasons.includes('FACTORY_SELECTION_CONDITIONAL')) capData(prev.branchStart, ['FACTORY_SELECTION_CONDITIONAL'], prev.branchEnd);
                if (reasons.includes('SINGLE_CONCRETE_IMPLEMENTATION_INFERRED')) capData(prev.branchStart, ['SINGLE_CONCRETE_IMPLEMENTATION_INFERRED'], prev.branchEnd);
                continue;
              }
              const openGenericDiProven = Boolean(catalog.semanticProjects) && receiver.kind === 'InterfaceDeclaration' && !constructionProof &&
                !diBlocked && receivers.length === 1 && implementations.length === 1 && contracts.length === 1 && targets.length === 1 &&
                effectiveDi.filter(r => registrationTargets(r, receiver).length).length === 1 &&
                effectiveDi.some(r => isOpenContract(r) && !r.uncertain && !r.bindingUnverified && !r.mutationUnverified && !r.replacementSourceOnly && registrationTargets(r, receiver).includes(implementation)) &&
                implementation.genericBinding && implementation.closedGenericBinding && !implementation.genericSubstitutionUnverified && !implementation.genericConstraintUnverified && !implementation.openGenericContractUnverified;
              links.push(methodLink(actualKind, candidate, callSiteConf,
                [...reasons, ...(targets.length > 1 ? ['BACKEND_OVERLOAD_AMBIGUOUS'] : ['METHOD_SIGNATURE_MATCH']), ...(contracts.length === 1 ? ['INTERFACE_METHOD_SIGNATURE_MATCH'] : []), ...(call.argumentTypes?.every(Boolean) ? [call.semantic?.status === 'RESOLVED' ? 'CALL_ARGUMENT_TYPES_SEMANTIC' : 'CALL_ARGUMENT_TYPES_SYNTAX'] : []),
                  ...(receiver.kind === 'InterfaceDeclaration' && registrations.some(r => inComposition(r, compositionProject) && r.semantic?.status === 'RESOLVED' && resolve(r.implementation, r).includes(implementation)) ? ['DI_REGISTRATION_SEMANTIC'] : []),
                  ...(openGenericDiProven && (call.semantic?.status === 'RESOLVED' || call.semantic?.sourceInterfaceBound) ? ['DI_OPEN_GENERIC_BINDING_PROVEN'] : [])]));
              if (actualKind === 'REPOSITORY' && confidence >= .9 && memberSelection.kind === 'extension' &&
                  memberSelection.candidates.length === 1 && receivers.length === 1 && targets.length === 1 &&
                  project(target.type.file) !== undefined && project(candidate.type.file) === project(target.type.file) && !candidate.type.syntaxErrors &&
                  declarationFacts(sources, candidate.type, candidate.method).verified) {
                links[branchStart].reasons.push('SOURCE_EXTENSION_SIGNATURE_PROVEN');
              }
              const hadDefaultActivation = defaultActivation.has(candidate.type);
              if (constructionProof?.createdWithDefault) defaultActivation.add(candidate.type);
              pairCommit(target,candidate,call);
              const candidateOwnData = visit(candidate, depth + 1, next) || [];
              if (!hadDefaultActivation) defaultActivation.delete(candidate.type);
              const branchData = links.slice(branchStart + 1).filter(l => (dataKinds.has(l.kind) || l.segment === 'DATA') && !r27RoleOnly.has(l));
              const modeledArguments = call.sourceModeledArguments && contracts.length===1 && contracts[0].method.semantic?.sourceTargetIdentity && contracts[0].method.parameterTypes.every((p,i)=>normalizedType(p)===normalizedType(call.argumentTypes[i]) ||
                p==='CancellationToken'&&call.semantic?.argumentTypes?.[i]==='System.Threading.CancellationToken'&&!resolve(p,contracts[0].type).length ||
                resolve(p,contracts[0].type).length===1&&resolve(p,contracts[0].type).some(t=>resolve(call.argumentTypes[i],target.type).includes(t)));
              const diProof = !reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED') && !reasons.includes('DI_MULTIPLE_REGISTRATIONS') && receiver.kind === 'InterfaceDeclaration' && (call.semantic?.sourceInterfaceBound || modeledArguments) && contracts.length === 1 && implementations.length === 1 &&
                (constructionProof || effectiveDi.filter(r => registrationTargets(r, receiver).length).length === 1 &&
                effectiveDi.some(r => !r.uncertain && !r.bindingUnverified && registrationTargets(r, receiver).includes(implementation)));
              const directProof = receiver.kind !== 'InterfaceDeclaration' && (call.semantic?.sourceSignatureBound || closedGenericDispatch(call, candidate) || forwardingBaseProof) &&
                call.semantic.observedTarget?.file === candidate.type.file && call.semantic.observedTarget?.column === candidate.method.column;
              const modelBound=!memberSelection.uncertain&&!diBlocked&&receivers.length===1&&targets.length===1&&(directProof || diProof)&&(candidate.method.semantic?.sourceIdentity||candidate.type.closedGenericBinding&&candidate.method.semantic?.sourceGenericIdentity)&&
                (!candidate.type.genericBinding || !candidate.type.openGenericContractUnverified) &&
                branchData.length>0&&branchData.every(l=>l.confidence>=.9&&l.reasons.includes('KNOWN_API_MODEL')&&l.reasons.includes('STATIC_DATA_PATH_RESOLVED'));
              if(modelBound){
                const entry=links[branchStart];entry.confidence=.92;
                entry.reasons=[...new Set([...entry.reasons.filter(r=>!['TYPE_SEMANTICS_UNVERIFIED','SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'].includes(r)),
                  'KNOWN_API_MODEL',KNOWN_API_MODEL_VERSION,'ROSLYN_SOURCE_DECLARATION_INDEPENDENT','SOURCE_CALL_WITH_MODELED_DATA','STATIC_DATA_PATH_RESOLVED',
                  ...(diProof ? ['DI_SOURCE_BINDING_INDEPENDENT', ...(openGenericDiProven ? ['DI_OPEN_GENERIC_BINDING_PROVEN'] : [])] : [])])];
              }
              const r45DbSetProven = r45Evidence === 'DBSET' && modelBound &&
                !serviceRole(implementation) && !serviceRole(candidate.type) &&
                !reasons.some(r => ['DI_REGISTRATION_MUTATION_UNVERIFIED', 'DI_REGISTRATION_ACTIVATION_UNVERIFIED', 'DI_MULTIPLE_REGISTRATIONS'].includes(r));
              if (r45DbSetProven) {
                actualKind = 'REPOSITORY';
                links[branchStart].kind = actualKind;
                repositoryCall = true;
              }
              const pairedCommitCertified = commitMethods.has(methodKey(candidate)) &&
                certified(links.slice(start, branchStart).filter(l => (dataKinds.has(l.kind) || l.segment === 'DATA') && !r27RoleOnly.has(l)));
              const sourceTargetProven = !modelBound && sourceTargetBinding &&
                (links[branchStart].confidence < .9 || links[branchStart].reasons.includes('TYPE_SEMANTICS_UNVERIFIED'));
              if (sourceTargetProven) {
                const entry = links[branchStart];
                entry.confidence = Math.max(entry.confidence, .92);
                reasons = reasons.filter(r => !['SEMANTIC_CALL_UNAVAILABLE', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'].includes(r));
                entry.reasons = [...new Set([...entry.reasons.filter(r => !['SEMANTIC_CALL_UNAVAILABLE', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE', 'TYPE_SEMANTICS_UNVERIFIED'].includes(r)),
                  'ROSLYN_SOURCE_CALL_TARGET_PROVEN', 'SOURCE_CALL_REFERENCE_INDEPENDENT', 'ROSLYN_SOURCE_DECLARATION_INDEPENDENT',
                  ...(pairedCommitCertified ? ['KNOWN_API_MODEL', KNOWN_API_MODEL_VERSION, 'SOURCE_CALL_WITH_MODELED_DATA', 'STATIC_DATA_PATH_RESOLVED'] : []),
                  ...(openGenericDiProven ? ['DI_OPEN_GENERIC_BINDING_PROVEN'] : [])])];
              } else if (pairedCommitCertified && links[branchStart].confidence >= .9) {
                links[branchStart].reasons = [...new Set([...links[branchStart].reasons, 'STATIC_DATA_PATH_RESOLVED'])];
              }
              const explicitRepo = explicitRepoName(candidate.type.name) || explicitRepoName(implementation.name) || explicitRepoName(call.receiverType) ||
                r45Direct || r45DbSetProven;
              const heuristicRepoRole = actualKind === 'REPOSITORY' && !repositoryName(candidate.type.name) && kind !== 'REPOSITORY' && !explicitRepo;
              if (heuristicRepoRole) {
                // A unique source extension proves the callable signature, not
                // a repository role inferred from unverified SQL in its body.
                // Keep that source hop generic; all body/data caps still apply.
                if (links[branchStart].reasons.includes('SOURCE_EXTENSION_SIGNATURE_PROVEN')) links[branchStart].kind = 'SERVICE';
                else links[branchStart].confidence = Math.min(links[branchStart].confidence, .65);
                links[branchStart].reasons = [...new Set([...links[branchStart].reasons, 'ROLE_CLASSIFICATION_UNVERIFIED'])];
              }
              if (actualKind === 'REPOSITORY' && call.semantic?.status === 'RESOLVED' && candidate.method.semantic?.status === 'RESOLVED' && certified(branchData)) {
                links[branchStart].reasons.push(branchData.every(l=>l.reasons.includes('EF_STATIC_DATA_PATH_RESOLVED')) ? 'EF_STATIC_DATA_PATH_RESOLVED' : 'STATIC_DATA_PATH_RESOLVED');
              }
              // A resolved table inside one overload/DI branch does not resolve
              // which branch was selected at the caller.
              if (targets.length > 1 || implementations.length > 1 || receivers.length > 1) capData(branchStart, ['DATA_CALL_TARGET_AMBIGUOUS']);
              if (memberSelection.uncertain) capData(branchStart, ['INSTANCE_APPLICABILITY_UNVERIFIED']);
              if(reasons.includes('DI_REGISTRATION_ACTIVATION_UNVERIFIED'))capData(branchStart,['DI_REGISTRATION_ACTIVATION_UNVERIFIED']);
              if(reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'))capData(branchStart,['DI_REGISTRATION_MUTATION_UNVERIFIED']);
              if(reasons.includes('RECEIVER_INITIALIZER_SEMANTICS_UNAVAILABLE'))capData(branchStart,['RECEIVER_INITIALIZER_SEMANTICS_UNAVAILABLE']);
              if(reasons.includes('RECEIVER_ASSIGNMENT_UNVERIFIED'))capData(branchStart,['RECEIVER_ASSIGNMENT_UNVERIFIED']);
              if(reasons.includes('DI_MULTIPLE_REGISTRATIONS'))capData(branchStart,['DI_MULTIPLE_REGISTRATIONS']);
              if(reasons.includes('FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED'))capData(branchStart,['FIELD_CONSTRUCTION_ACTIVATION_UNVERIFIED']);
              if(reasons.includes('FACTORY_SELECTION_CONDITIONAL'))capData(branchStart,['FACTORY_SELECTION_CONDITIONAL']);
              if(reasons.includes('SINGLE_CONCRETE_IMPLEMENTATION_INFERRED'))capData(branchStart,['SINGLE_CONCRETE_IMPLEMENTATION_INFERRED']);
              if(!modelBound&&reasons.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'))capData(branchStart,[receiver.kind==='InterfaceDeclaration'?'DI_REGISTRATION_BINDING_UNVERIFIED':'SEMANTIC_CALL_BINDING_UNVERIFIED']);
              if (candidate.type.genericBinding && !(call.semantic?.status === 'RESOLVED' && candidate.method.semantic?.status === 'RESOLVED') &&
                  !(modelBound && candidate.type.closedGenericBinding)) capData(sourceTargetProven ? branchStart + 1 : branchStart, ['GENERIC_REPOSITORY_SEMANTICS_UNVERIFIED',
                    ...(candidate.type.genericSubstitutionUnverified ? ['GENERIC_TYPE_SUBSTITUTION_UNVERIFIED'] : [])]);
              if (links[branchStart].kind !== 'REPOSITORY' && explicitRepo && !serviceRole(implementation) && !serviceRole(candidate.type) &&
                  (candidate.method.calls?.length > 0 &&
                   (candidateOwnData.some(l => l.kind === 'DBSET' || l.kind === 'TABLE') ||
                    hasClassDbField(candidate, implementation) && branchData.some(l => (l.kind === 'DBSET' || l.kind === 'TABLE') && l.symbol && !l.symbol.startsWith('null'))) ||
                   usesClassDbField(candidate, implementation))) {
                links[branchStart].kind = 'REPOSITORY';
                r27RoleOnly.add(links[branchStart]);
              }
              const ownHierarchyNames = new Set([...hierarchy(candidate.type), ...(implementation ? hierarchy(implementation) : [])]
                .flatMap(t => [t.name, clean(t.name).replace(/<.*>$/, '')]).filter(Boolean));
              if (links[branchStart].kind === 'REPOSITORY' &&
                  links.slice(branchStart + 1).some(l => l.kind === 'REPOSITORY' && l.symbol &&
                    !ownHierarchyNames.has(l.symbol.split('.')[0].replace(/<.*>$/, '')))) {
                actualKind = 'SERVICE';
                links[branchStart].kind = 'SERVICE';
              }
              if (!candidate.type.metadataOnly && !next.has(vKey) && depth + 1 <= 12 && links[branchStart]) {
                completedVisits.set(vKey, { entry: links[branchStart], branchStart, branchEnd: links.length, firstCallLine: call.line });
              }
            }
          }
        }
        if (repositoryCall) repositoryCalls++;
      }
      const dataResolved = certified(links.slice(start).filter(l => (dataKinds.has(l.kind) || l.segment === 'DATA') && !r27RoleOnly.has(l)));
      if (sql.links.length && !dataResolved) capData(start, ['SQL_METHOD_EFFECTS_UNVERIFIED']);
      if (links.length===start && target.method.unreachableCalls?.length) {
        links.push({...missing('UNRESOLVED','ONLY_UNREACHABLE_CONTINUATION'),file:target.type.file,line:target.method.unreachableCalls[0].line,segment:'CORE'});
      }
      if (repositoryCalls > 1 && !dataResolved) capData(start, ['MULTIPLE_REPOSITORY_CALLS', 'DATA_EXECUTION_PATH_UNVERIFIED']);
      if (writes && !dataResolved) capData(start, ['DATA_WRITE_EFFECTS_UNVERIFIED']);
      if (database.length && !repositoryName(target.type.name) && !dataResolved) capData(start, ['DIRECT_CONTEXT_ACCESS', 'DATA_EXECUTION_PATH_UNVERIFIED']);
      if (repositoryName(target.type.name) && !links.slice(start).some(l => l.kind === 'DBSET' || l.kind === 'TABLE') &&
          (links.slice(start).some(l => l.kind === 'UNRESOLVED') || unresolvedDataAccessLine(target) === null)) {
        links.push(missing('DBSET', 'REPOSITORY_DATA_ACCESS_UNRESOLVED'), missing('TABLE', 'TABLE_UNRESOLVED'));
      }
      return ownDataLinks;
    }
    visit({ ...action, type: action.owner || action.type }, 0, new Set());
    const hasProvenTable = links.some(l => l.kind === 'TABLE' && l.symbol && !l.symbol.startsWith('null') && l.confidence >= 0.7);
    const unknownTableReasons = [];
    for (let i = links.length - 1; i >= backendStart; i--) {
      if (links[i].kind === 'TABLE' && (links[i].symbol === 'null:null' || !links[i].symbol || links[i].symbol.startsWith('null')) &&
          links[i].reasons?.includes('DATA_CONTINUATION_UNKNOWN')) {
        for (const r of links[i].reasons) {
          if (!unknownTableReasons.includes(r)) unknownTableReasons.push(r);
        }
        links.splice(i, 1);
      }
    }
    if (!hasProvenTable && unknownTableReasons.length > 0) {
      const baseUnknown = missing('TABLE', 'DATA_CONTINUATION_UNKNOWN');
      links.push({ ...baseUnknown, reasons: [...new Set([...baseUnknown.reasons, ...unknownTableReasons])] });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(action.verb) &&
        (action.uncertain || !certified(links.slice(backendStart).filter(l => (dataKinds.has(l.kind) || l.segment === 'DATA') && !r27RoleOnly.has(l))))) capData(backendStart, ['HTTP_WRITE_TARGET_UNVERIFIED']);
    const lastCore = links.at(-1);
    if (lastCore && ['WEB_ACTION', 'API_ACTION', 'SERVICE', 'REPOSITORY'].includes(lastCore.kind) &&
        !stoppedTargets.has((lastCore.file || '') + ':' + lastCore.line) &&
        !links.some(l => ['DBSET', 'ENTITY_CONFIG', 'TABLE', 'UNRESOLVED'].includes(l.kind))) {
      const lastTarget = visitedTargets.get((lastCore.file || '') + ':' + lastCore.line);
      const dataLine = lastTarget ? unresolvedDataAccessLine(lastTarget) : null;
      if (dataLine !== null) links.push(link('TABLE', lastCore.file, dataLine, null, .65, ['DATA_EFFECT_UNRESOLVED']));
    }
    if (onDataAnalysis) for (const entry of dataExports) onDataAnalysis(exportDataResolution(entry, {
      efModel, catalog, dataSyntax, links, compositionProject, project, inComposition, sources, resolve
    }));
  };
}

// Read-only projection of already computed resolver state. No score or SQL text
// crosses this boundary; copies are frozen before invoking an external reader.
export function exportDataResolution(entry, env) {
  const { target, database, modeled, databaseResult, sql, interceptorReasons } = entry;
  const { efModel, catalog, dataSyntax, links, compositionProject, project, inComposition } = env;
  const anchor = l => ({ kind:l.kind, file:l.file ?? null, line:l.line ?? null, symbol:l.symbol ?? null,
    op:l.op ?? null, targetKind:l.targetKind ?? null, reasons:[...(l.reasons || [])] });
  const method = (efModel?.methods || []).filter(m => m.file === target.type.file && m.column === target.method.column &&
    m.type === target.type.qualifiedName && m.method === target.method.name &&
    m.parameterTypes?.length === target.method.parameterTypes.length && m.parameterTypes.every((p,i) =>
      p.replace(/^global::/,'') === target.method.parameterTypes[i].replace(/^global::/,'')));
  const positions = rows => (rows || []).map(e => ({file:e.file ?? null,line:e.line ?? null}));
  const modelEffect = e => ({project:e.project ?? null,context:e.context ?? null,entity:e.entity ?? null,
    table:e.table ?? null,schema:e.schema ?? null,op:e.op ?? null,status:e.status ?? null,
    reasons:[...(e.reasons || [])],evidence:positions(e.evidence)});
  const dataLinks = [...databaseResult.links, ...sql.links];
  const row = {
    projectId:project(target.type.file) || 'data.default', file:target.type.file, line:target.method.line,
    symbol:target.type.name + '.' + target.method.signature, methodId:target.type.qualifiedName + '::' + target.method.signature,
    semanticResolved:target.method.semantic?.status === 'RESOLVED', efResolved:databaseResult.resolved === true,
    efMethod:method.length === 1 ? {status:method[0].status,reasons:[...method[0].reasons],effects:method[0].effects.map(modelEffect)} : null,
    modeled:modeled ? { mapping:{file:modeled.mapping.file ?? null,line:modeled.mapping.line ?? null,
      table:modeled.mapping.table,defaultTable:modeled.mapping.defaultTable === true},
      effects:modeled.effects.map(e=>({op:e.op ?? null,method:e.call?.name ?? null,line:e.call?.line ?? null})) } : null,
    contexts:database.map(db => ({ name:db.context.qualifiedName, file:db.context.file ?? null, line:db.context.line ?? null,
      entity:env.resolve(db.entity,db.owner).length===1 ? env.resolve(db.entity,db.owner)[0].qualifiedName : db.entity ?? null,
      property:db.property.name ?? null, setCall:!!db.setCall, viaSet:!!db.viaSet,
      accessLine:db.access.line ?? null, semanticResolved:db.access.semantic?.status === 'RESOLVED',
      registered:(catalog.sourceScopedContexts || []).some(r => r.type === db.context.qualifiedName && inComposition(r,compositionProject)) })),
    mappings:(efModel?.mappings || []).filter(m => method.length===1 && method[0].effects.some(e =>
      m.project===e.project && m.context===e.context && m.entity===e.entity && m.table===e.table && m.schema===e.schema)).map(modelEffect),
    bindings:dataLinks.map(anchor),
    // Later method-wide caps/reasons are retained as obligations, never scores.
    reasons:[...new Set(links.filter(l => dataLinks.some(d => d.kind === l.kind && d.file === l.file && d.line === l.line && d.symbol === l.symbol))
      .flatMap(l => l.reasons || []))].sort(),
    interceptorReasons:[...interceptorReasons],
    calls:target.method.calls.map(c => ({ name:c.name, line:c.line, receiverType:c.receiverType ?? null })),
    sql:sql.links.map(l => {
      const call = [...sql.handled].find(c => c.line === l.line || dataSyntax.calls?.some(f => f.file === target.type.file && f.column === c.column &&
        [f.sqlLine,f.ado?.constructorLine,f.ado?.sqlLine].includes(l.line)));
      const raw = call && dataSyntax.calls?.find(f => f.file === target.type.file && f.column === call.column && f.line === call.line);
      return { ...anchor(l), api:raw?.ado || call?.adoAdapter ? 'ADO' : 'DAPPER',
        grammarAccepted:l.reasons.includes('STATIC_SQL_SINGLE_TABLE'),
        bindingResolved:l.reasons.includes('STATIC_DATA_PATH_RESOLVED'),
        dynamic:typeof (raw?.ado?.sql ?? raw?.sql ?? call?.adoAdapter?.sql) !== 'string',
        procedure:l.targetKind === 'STORED_PROCEDURE' ? l.symbol : null,
        body:l.targetKind === 'STORED_PROCEDURE' ? readProcedureBody(env.sources,l.symbol,project(target.type.file)) : null };
    })
  };
  const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
  return freeze(row);
}
