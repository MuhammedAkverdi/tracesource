import { fileURLToPath } from 'node:url';
import { exactCatalogIndex } from './confidence-catalog-index.js';
import { createSyntaxResultCache } from './confidence-syntax-cache.js';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCachedEngineSync as execFileSync, compileWithDotnetSdk, locateDotnetSdk } from './dotnet-sdk-backend.js';
import { runConfidenceWorkerSync } from './confidence-engine-worker.js';
import { confidenceReferenceSets } from './confidence-references.js';
import { PARTIAL_IMPORT_INVENTORY } from './confidence-import-inventory.js';
import { DI_PACKAGE_RECIPES } from './confidence-di-package-recipes.js';
import { supplementDi, bindSourceDiSetups } from './confidence-di.js';

let cachedCatalogTools = null;
const syntaxCatalog = createSyntaxResultCache();
function getCatalogTools() {
  const envKey = `${process.env.TRACE_CSHARP_CACHE_BASE || ''}:${process.env.TRACE_CSHARP_CACHE_ONLY || ''}`;
  if (cachedCatalogTools?.envKey === envKey && ! process.env.TRACE_CSHARP_CACHE_ONLY) return cachedCatalogTools;
  const toolchain = locateDotnetSdk();
  const tool = compileWithDotnetSdk(fileURLToPath(new URL('./ConfidenceCatalog.cs', import.meta.url)), { toolchain,
    additionalSources: ['ConfigurationConstruction.cs','Mvc5ChildAction.cs'].map(f=>fileURLToPath(new URL(f, import.meta.url))) });
  let semanticTool = null, references = null, aspNetReferences = null;
  const ensureSemantic = () => {
    if (!semanticTool) {
      semanticTool = compileWithDotnetSdk(fileURLToPath(new URL('./ConfidenceSemantics.cs', import.meta.url)), { toolchain });
      references = readdirSync(toolchain.facadeDir).filter(f => f.endsWith('.dll')).map(f => join(toolchain.facadeDir, f));
      aspNetReferences = toolchain.aspNetCoreReferenceDir ? readdirSync(toolchain.aspNetCoreReferenceDir).filter(f => f.endsWith('.dll')).map(f => join(toolchain.aspNetCoreReferenceDir, f)) : [];
    }
    return { semanticTool, references, aspNetReferences };
  };
  cachedCatalogTools = { envKey, toolchain, tool, ensureSemantic };
  return cachedCatalogTools;
}

export function resolveConfidenceTimeoutMs(sourcesCount = 0, options = {}) {
  for (const candidate of [
    options.timeoutMs,
    options.timeout,
    process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS,
    process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS,
    process.env.TRACE_CONF_MAP_TIMEOUT_MS
  ]) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const value = Number(candidate);
    if (Number.isInteger(value) && value > 0 && value <= 20 * 60 * 1000) return value;
  }
  const base = 300000;
  const scaled = base + Math.min(600000, sourcesCount * 200);
  return Math.min(20 * 60 * 1000, Math.max(300000, scaled));
}

export function resolveConfidenceMaxBuffer(sourcesCount = 0) {
  for (const candidate of [process.env.TRACE_CONF_MAP_MAX_BUFFER, process.env.TRACE_ENGINE_WORKER_MAX_BUFFER]) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const value = Number(candidate);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return Math.max(128 * 1024 * 1024, sourcesCount * 64 * 1024);
}

export function buildConfidenceCatalog(sources, options = {}) {
  const { toolchain, tool, ensureSemantic } = getCatalogTools();
  const timeout = resolveConfidenceTimeoutMs(sources.size, options);
  const maxBuffer = resolveConfidenceMaxBuffer(sources.size);
  options.progress?.('sözdizim analizi', 0, sources.size);
  const catalogInput = JSON.stringify({ sources: [...sources].filter(([p]) => p.endsWith('.cs')).map(([path, text]) => ({ path, text })),
    projects: [...sources].filter(([p]) => p.endsWith('.csproj')).map(([path, text]) => ({ path, text })),
    razorViews: [...sources].filter(([p]) => p.endsWith('.cshtml')).map(([path,text]) => ({path,text})),
    applicationFiles: [...sources].filter(([p]) => /(?:^|\/)Global\.asax$/i.test(p)).map(([path,text]) => ({path,text})),
    configurationSources: [...sources].filter(([p]) => /\.(?:config|json|xml|pubxml|yml|yaml|env)$/i.test(p)).map(([path,text]) => ({path,text})),
    configurationFiles: [...sources.keys()].filter(p => /(?:^|\/)Directory\.(?:Build\.(?:props|targets)|Packages\.props)$/.test(p)) });
  const catalog = syntaxCatalog(sources, tool.executable, catalogInput, () => runConfidenceWorkerSync('catalog', tool, catalogInput, {
    encoding: 'utf8', windowsHide: true, timeout, maxBuffer,
    stdio: ['pipe', 'pipe', 'pipe']
  }, execFileSync));
  if (!options.semantic) {for(const r of catalog.registrations){if(r.activationMethod)r.uncertain=true;if(r.registrationKind==='AddHttpClient')r.bindingUnverified=true;}for(const c of catalog.httpClients||[])if(c.activationMethod)c.uncertain=true;return supplementDi(catalog,sources);}
  const { semanticTool, references, aspNetReferences } = ensureSemantic();
  const refSets = confidenceReferenceSets(toolchain, undefined, options.referencePacksRoot);
  const allSources = [...sources].filter(([p]) => p.endsWith('.cs')).map(([path, text]) => ({ path, text }));
  const allProjects = [...sources].filter(([p]) => p.endsWith('.csproj')).map(([path, text]) => ({ path, text }));
  const folder = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
  const ownerProject = file => allProjects.filter(p => file.startsWith(folder(p.path)))
    .sort((a, b) => folder(b.path).length - folder(a.path).length)[0]?.path || '';
  const normPath = p => {
    const out = [];
    for (const seg of p.replaceAll('\\', '/').split('/')) {
      if (seg === '..') out.pop();
      else if (seg && seg !== '.') out.push(seg);
    }
    return out.join('/');
  };
  const assemblyName = p => /<AssemblyName>\s*([^<\s]+)\s*<\/AssemblyName>/.exec(p.text)?.[1] || p.path.split('/').at(-1).replace(/\.csproj$/i, '');
  const adj = new Map(allProjects.map(p => [p.path, new Set()]));
  for (const p of allProjects) {
    for (const m of p.text.matchAll(/<ProjectReference\s+[^>]*Include="([^"]+)"/g)) {
      const target = normPath(folder(p.path) + m[1]);
      if (adj.has(target)) adj.get(p.path).add(target);
    }
    for (const m of p.text.matchAll(/<Reference\s+[^>]*Include="([^",]+)(?:,[^"]*)?"/g)) {
      const name = m[1].trim();
      for (const other of allProjects) if (other !== p && assemblyName(other) === name) {
        adj.get(p.path).add(other.path);
      }
    }
  }
  const closures = allProjects.map(p => {
    const visited = new Set([p.path]), queue = [p.path];
    while (queue.length) {
      const cur = queue.shift();
      for (const next of adj.get(cur) || []) if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
    return allProjects.filter(x => visited.has(x.path));
  });
  const maximalClosures = closures.filter((c, i) => !closures.some((other, j) => i !== j &&
    c.every(p => other.includes(p)) && (other.length > c.length || j < i)));
  const hasCrossComponentCollision = maximalClosures.length > 1 && (() => {
    const byName = new Map();
    for (const t of catalog.types || []) {
      const proj = ownerProject(t.file);
      if (!proj) continue;
      if (!byName.has(t.name)) byName.set(t.name, new Set());
      byName.get(t.name).add(proj);
    }
    for (const projs of byName.values()) if (projs.size > 1) {
      const list = [...projs];
      if (!maximalClosures.some(c => list.every(proj => c.some(p => p.path === proj)))) return true;
    }
    return false;
  })();
  const configFiles = [...sources.keys()].filter(p => /(?:^|\/)Directory\.(?:Build\.(?:props|targets)|Packages\.props)$/.test(p));
  const runSemantics = (subSources, subProjects) => {
    const semanticInput = JSON.stringify({ sources: subSources, projects: subProjects,
      binaries: options.binaries || [], references, aspNetReferences, framework: toolchain.targetFramework, referenceSets: refSets,
      missingPackageProjects: options.missingPackageProjects,
      disablePartialBindings: options.disablePartialBindings === true,
      partialImportInventory: PARTIAL_IMPORT_INVENTORY,
      diFactoryImportNamespaces: DI_PACKAGE_RECIPES.factoryImportNamespaces,
      configurationFiles: configFiles });
    const result = JSON.parse(runConfidenceWorkerSync('semantics', semanticTool, semanticInput, {
      encoding: 'utf8', windowsHide: true, timeout, maxBuffer, stdio: ['pipe', 'pipe', 'pipe']
    }, execFileSync));
    // Keep complete/legacy catalogs byte-identical. This witness exists only
    // when it proves a missing-type factory's bounded registration surface.
    for (const call of result.calls || []) if (!call.frameworkMissingFactoryScope) delete call.frameworkMissingFactoryScope;
    const rejections = result.projects.flatMap(p => p.partialRejections || []);
    for (const project of result.projects) delete project.partialRejections;
    if (rejections.length) result.partialRejections = rejections;
    return result;
  };
  const dedup = (arr, keyFn) => {
    const seen = new Set();
    return arr.filter(x => { const k = keyFn(x); if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const semantics = hasCrossComponentCollision
    ? (() => {
        let doneClosures = 0;
        const merged = maximalClosures.map(comp => {
          doneClosures++;
          options.progress?.(`anlambilim analizi (${doneClosures}/${maximalClosures.length})`, doneClosures, maximalClosures.length);
          try {
            return runSemantics(allSources.filter(s => comp.some(p => p.path === ownerProject(s.path))), comp);
          } catch {
            return {
              projects: comp.map(p => ({ file: p.path, status: 'UNAVAILABLE', errors: -1, reason: 'PROJECT_ANALYSIS_FAILED' })),
              types: [], methods: [], calls: [], accesses: [], registrations: [], constructions: [], routeTransformers: []
            };
          }
        }).reduce((acc, cur) => ({
          projects: [...acc.projects, ...(cur.projects || [])],
          types: [...acc.types, ...(cur.types || [])],
          methods: [...acc.methods, ...(cur.methods || [])],
          calls: [...acc.calls, ...(cur.calls || [])],
          accesses: [...acc.accesses, ...(cur.accesses || [])],
          registrations: [...acc.registrations, ...(cur.registrations || [])],
          constructions: [...acc.constructions, ...(cur.constructions || [])],
          routeTransformers: [...acc.routeTransformers, ...(cur.routeTransformers || [])],
          partialRejections: [...(acc.partialRejections || []), ...(cur.partialRejections || [])]
        }), { projects: [], types: [], methods: [], calls: [], accesses: [], registrations: [], constructions: [], routeTransformers: [] });
        return {
          projects: dedup(merged.projects, x => x.file),
          types: dedup(merged.types, x => x.file + ':' + x.column),
          methods: dedup(merged.methods, x => x.file + ':' + x.column),
          calls: dedup(merged.calls, x => x.file + ':' + x.line + ':' + x.column + ':' + x.spanLength),
          accesses: dedup(merged.accesses, x => x.file + ':' + x.line + ':' + x.column + ':' + x.spanLength),
          registrations: dedup(merged.registrations, x => x.file + ':' + x.column + ':' + x.spanLength),
          constructions: dedup(merged.constructions, x => x.file + ':' + x.column),
          routeTransformers: dedup(merged.routeTransformers, x => x.file + ':' + x.kind),
          partialRejections: dedup(merged.partialRejections || [], x => x.file + ':' + x.column + ':' + x.reason)
        };
      })()
    : (() => {
        options.progress?.('anlambilim analizi', allProjects.length, allProjects.length);
        try {
          return runSemantics(allSources, allProjects);
        } catch {
          return {
            projects: allProjects.map(p => ({ file: p.path, status: 'UNAVAILABLE', errors: -1, reason: 'PROJECT_ANALYSIS_FAILED' })),
            types: [], methods: [], calls: [], accesses: [], registrations: [], constructions: [], routeTransformers: []
          };
        }
      })();
  // Exact source coordinates are immutable for this request. Keep all
  // witnesses in original order; consumers retain their existing ambiguity rules.
  const semanticTypes = exactCatalogIndex(semantics.types, ['file', 'column']);
  const semanticMethods = exactCatalogIndex(semantics.methods, ['file', 'column']);
  const semanticCalls = exactCatalogIndex(semantics.calls, ['file', 'line', 'column', 'spanLength']);
  const semanticAccesses = exactCatalogIndex(semantics.accesses, ['file', 'line', 'column', 'spanLength']);
  const semanticRegistrations = exactCatalogIndex(semantics.registrations, ['file', 'column']);
  const semanticConstructions = exactCatalogIndex(semantics.constructions, ['file', 'column']);
  catalog.semanticProjects = semantics.projects;
  for (const project of catalog.semanticProjects) {
    if (refSets.some(r => r.framework === project.targetFramework && r.source === 'TARGET_FRAMEWORK_REFERENCE_PACK')) {
      project.referenceSource = 'TARGET_FRAMEWORK_REFERENCE_PACK';
    }
  }
  if (semantics.partialRejections?.length) catalog.partialRejections = semantics.partialRejections;
  catalog.routeTransformers=semantics.routeTransformers;
  catalog.hasDapperBinary = options.knownApiBlocked?.includes('dapper') || semantics.projects.some(p=>p.references?.includes('Dapper'));
  catalog.efApiBlocked = Boolean(options.knownApiBlocked?.some(n=>n.startsWith('microsoft.entityframeworkcore')));
  catalog.hasEfBinary = catalog.efApiBlocked || semantics.projects.some(p=>p.references?.some(n=>n==='Microsoft.EntityFrameworkCore'||n.startsWith('Microsoft.EntityFrameworkCore.')));
  options.progress?.('bağımlılık ve rota analizi', 0, sources.size);
  bindSourceDiSetups(catalog, sources, semantics);
  const activeMethods=new Set();
  for(const call of semantics.calls)if(call.activationRoot&&(call.status==='RESOLVED'||call.sourceServiceSetupBound||call.sourceMinimalSetupBound)&&call.target?.file)activeMethods.add(call.target.file+':'+call.target.column);
  // Follow only exact, unconditionally invoked source setup methods. Merely
  // declaring an extension method never activates its contained registrations.
  let advanced=true;
  while(advanced){advanced=false;for(const type of catalog.types)for(const method of type.methods)if(activeMethods.has(type.file+':'+method.column))for(const call of method.calls){
    const bound=semanticCalls({ ...call, file: type.file })[0];
    if((bound?.status==='RESOLVED'||bound?.sourceServiceSetupBound||bound?.sourceMinimalSetupBound)&&!bound.activationUncertain&&bound.target?.file){const key=bound.target.file+':'+bound.target.column;if(!activeMethods.has(key)){activeMethods.add(key);advanced=true;}}
  }}
  for (const route of catalog.conventionalRoutes || []) route.semantic = semanticCalls(route)[0];
  // A setup called twice also duplicates registrations in a nested setup.
  // Require a single invocation path all the way back to a startup root.
  const singleMinimalActivation=(key,seen=new Set())=>{
    if(seen.has(key))return false;
    seen.add(key);
    const sites=semantics.calls.filter(c=>c.target?.file+':'+c.target?.column===key);
    if(sites.length!==1)return false;
    const site=sites[0];
    if(site.activationRoot)return true;
    if(site.activationUncertain)return false;
    const owners=catalog.types.filter(t=>t.file===site.file).flatMap(t=>t.methods.filter(m=>m.calls.some(c=>c.line===site.line&&c.column===site.column&&c.spanLength===site.spanLength)).map(m=>t.file+':'+m.column));
    return owners.length===1&&singleMinimalActivation(owners[0],seen);
  };
  for(const route of catalog.minimalRoutes||[]){
    const binding=anchor=>semanticCalls({ ...anchor, file: route.file })[0];
    route.semantic=binding(route);route.groupSemantics=route.groups.map(binding);
    if(route.activationMethod){
      const key=route.activationMethod.file+':'+route.activationMethod.column;
      route.uncertain ||= !activeMethods.has(key)||!singleMinimalActivation(key);
    }
    if(route.methodGroup)route.handlerTarget=route.semantic?.minimalHandlerTarget;
  }
  for (const registration of catalog.registrations) {
    if(registration.activationMethod)registration.uncertain ||= !activeMethods.has(registration.activationMethod.file+':'+registration.activationMethod.column);
    registration.semantic = semantics.registrations.find(r => r.file === registration.file && r.column === registration.column && r.spanLength === registration.spanLength);
    registration.bindingUnverified = registration.semantic?.status !== 'RESOLVED' && !registration.semantic?.sourceBound;
    if (!registration.bindingUnverified) {
      registration.contract = registration.semantic.contract;
      registration.implementation = registration.semantic.implementation;
    }
  }
  for (const client of catalog.httpClients || []) {
    if (client.activationMethod) client.uncertain ||= !activeMethods.has(client.activationMethod.file + ':' + client.activationMethod.column);
    if (client.configKey) {
      const binding = semanticRegistrations(client)[0];
      client.uncertain ||= binding?.configurationVerified !== true;
    }
  }
  for (const type of [...catalog.types,...(catalog.minimalEndpoints || []).map(e=>e.type)]) {
    type.semantic = semanticTypes(type)[0];
    if (!type.semantic?.constructionSafe) type.constructionProofs = [];
    type.constructionProofs = (type.constructionProofs || []).filter(p => !p.factory || semanticConstructions(p).some(c => c.bound || p.configuration && c.configurationBound));
    if (type.semantic?.status === 'RESOLVED') {
      type.qualifiedName = type.semantic.name;
      type.bases = type.semantic.bases;
      type.fields = { ...type.fields, ...type.semantic.fields };
      for (const property of type.properties) property.type = type.semantic.properties.find(p => p.name === property.name)?.type || property.type;
    }
    for (const method of type.methods) {
      method.semantic = semanticMethods({ ...method, file: type.file })[0] || { status: 'UNAVAILABLE' };
      if (method.semantic.status === 'RESOLVED') method.parameterTypes = method.semantic.target.parameterTypes;
      for (const call of method.calls) {
        call.semantic = semanticCalls({ ...call, file: type.file })[0] || { status: 'UNAVAILABLE' };
        if (call.semantic.argumentTypes) call.argumentTypes = call.semantic.argumentTypes.map((t,i) => t || call.argumentTypes[i]);
        if (call.semantic.status === 'RESOLVED' || call.semantic.sourceBound || call.semantic.sourceInterfaceBound) {
          call.receiverType = call.semantic.receiverType || call.semantic.observedReceiver?.type || call.receiverType;
          call.argumentTypes = call.semantic.argumentTypes;
          if (call.constructedType) call.constructedType = call.argumentTypes[0] || call.constructedType;
          if (call.genericArguments.length && call.semantic.genericArguments) call.genericArguments = call.semantic.genericArguments;
        }
      }
      for (const access of method.accesses) {
        access.semantic = semanticAccesses({ ...access, file: type.file })[0];
        if (access.semantic?.status === 'RESOLVED') access.receiverType = access.semantic.receiverType;
      }
    }
  }
  // JSON contains separate copies of the lambda method. Keep its continuation
  // on the enriched copy used for call/argument/DI semantics.
  for (const endpoint of catalog.minimalEndpoints || []) endpoint.method=endpoint.type.methods[0];
  return supplementDi(catalog, sources, semantics);
}
