import { createIndexLinks, indexParent, setIndexParent } from './confidence-index-provenance.js';
// Confidence estimates are a separate static product, never CONFIRMED evidence.
import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import { parseTemplateMarkup } from './razor-opt-out.js';
import { markupParents } from '../../frontend-instrumenter/src/server-rendered.js';
import { buildTagHelperScope, possibleTagHelpers } from './tag-helper-scope.js';
import { buildConfidenceCatalog } from '../../csharp-dotnet-adapter/src/confidence-catalog.js';
import { loadTypeScript } from '../../javascript-typescript-adapter/src/compiler.js';
import { parseSource } from '../../javascript-typescript-adapter/src/ast-utils.js';
import { createBackendMapper } from './confidence-backend.js';
import { buildEfModel } from '../../../scripts/conf-efmodel/index.mjs';
import { conventionalActions, verifyMvc5Routing, controllerArea, getTypeIndexes, httpDestination, httpOriginStatus, typedHttpPath, projectRoot, createProjectRootLookup, parseNormalizedOrigin, getProjectListeningOrigins, resolveOriginProject, getWebProjectOrigins, checkTargetProjectCors, stripJsonComments, isKnownThirdPartyHost, hasOnlyLaunchSettingsOrigin } from './confidence-conventions.js';
import { coreAttributeRouting, hostsControllerProject, startupText, sourceCalls, literal, unconditionalCall, csharpCode } from './confidence-hosting.js';
import { corsHeaderSafelisted } from './confidence-cors.js';
import { razorPageActions, pageElementEndpoint, razorPageModelContext } from './confidence-pages.js';
import { minimalActions } from './confidence-minimal.js';
import { minimalBodyRecipe } from './confidence-recipes.js';
import { razorProjectClosure, componentTagReferences, componentResultCalls, sourceComponentActivation, sourceProjectClosure } from './confidence-projects.js';
import { bundleScripts, includedScripts, scriptActive, sectionActive, prepareRazorScript, layoutSelection, inspectLayout } from './confidence-scripts.js';
import { legacyForms, urlActionEndpoint, helperCall, helperUnshadowed, helperContext, legacyMvcProject, actionLinks } from './confidence-legacy.js';
import { childActionCalls, childSelectorMatches } from './confidence-child-actions.js';
import { inferAdoReaderTypes } from './confidence-ado-reader.js';
import { inferAdoAdapterFacts } from './confidence-ado-adapter.js';
import { compiledComponentCandidates } from './confidence-compiled-component.js';
import { jqueryLoaded, jqueryLibrary, dataAttribute, dataAttributeStable } from './confidence-jquery.js';
import { knownExternalLibrary, externalScriptUrl } from './confidence-known-libraries.js';
import { domReadyConsumer, renderPosition, comparePositions, markupUnreachable, unconditionalMarkup } from './confidence-render-order.js';
import { razorSections, razorScriptMarkup } from './confidence-razor-conditions.js';
import { webApiBase, webApiRegistrations, conventionalWebApiActions, webApiVerbs, bindWebApiParameters, selectWebApiActions } from './confidence-webapi.js';
import { modelDependencies } from './confidence-razor-flow.js';
import { bindGeneratedRoute, ambientRouteValues } from './confidence-route-generation.js';
import { razorForeachBindings, maskRazorCodeLiterals } from './confidence-razor-bindings.js';
import { resolveSourceType, createSourceTypeResolver } from './confidence-source-types.js';
import { refitPackageRecipe } from './confidence-refit-recipe.js';
import { extractEnvironmentSpans, environmentConditionAt, isEnvironmentConditional } from './confidence-environment.js';
import { apiVersionModel, apiVersionRoute, apiVersionRequestVerified, hasUrlApiVersion } from './confidence-api-version.js';
import { queryVersionPolicy } from './confidence-api-query.js';
import { inlineConstraints, inlineValueMatches } from './confidence-route-constraints.js';
import { createInterpositionGuards } from './confidence-interposition.js';
import { createComponentTypeLookup } from './confidence-component-index.js';
import { createScriptSyntaxLookup } from './confidence-script-index.js';
import { createViewLocationPolicy } from './confidence-view-locations.js';

const unique = xs => [...new Set(xs)];
const PLATFORM_GLOBALS = new Set([
  'alert', 'confirm', 'prompt', 'print', 'close', 'focus', 'blur', 'open', 'fetch',
  'scroll', 'scrollTo', 'scrollBy', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'postMessage', 'getComputedStyle', 'matchMedia',
  'atob', 'btoa', 'structuredClone', 'queueMicrotask', 'eval',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'escape', 'unescape', 'String', 'Number', 'Boolean', 'Array', 'Object',
  'Symbol', 'BigInt', 'Date', 'JSON', 'Math'
]);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const attr = (e, name) => e.attributes.find(a => a.name === name)?.value;
const lineAt = (text, at) => text.slice(0, at).split('\n').length;
const viewProject = file => file.includes('/Views/') ? file.split('/Views/')[0] : '.';
const razorSharedDirectories = (file,project) => {
  const page=file.includes('/Pages/'),folder=page?'Pages':'Views';
  const area=new RegExp('^((?:.*\\/)?Areas\\/[^/]+)\\/'+folder+'\\/').exec(file)?.[1];
  return [...(area?[posix.join(area,folder,'Shared')]:[]),...(page?[posix.join(project,'Pages/Shared')]:[]),posix.join(project,'Views/Shared')];
};
const round = n => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;
const normalizeRoute = r => '/' + r.replace(/^~?\/+|\/+$/g, '');
const routePath = r => {
  let depth=0;
  for(let i=0;i<r.length;i++){if(r[i]==='{'||r[i]==='(')depth++;if(r[i]==='}'||r[i]===')')depth--;if(!depth&&['?','#'].includes(r[i]))return r.slice(0,i);}
  return r;
};
const routeShape = r => normalizeRoute(routePath(r)).replace(/\{[^}]+\}/g, '{}').toLowerCase();
const pageHandler = route => {
  const values=[...new URL(route,'http://source.invalid').searchParams].filter(([key])=>key.toLowerCase()==='handler');
  return values.length>1||values.some(([key])=>key!=='handler')?null:values[0]?.[1]||'';
};
const ambiguousRazorHandler = targets => targets.length>1&&targets.every(a=>a.razorPage)&&
  new Set(targets.map(a=>a.pageFile+'\0'+a.verb+'\0'+a.handler.toLowerCase())).size===1;
const matchesPageHandler = (action,handler) => !action.razorPage || handler!==null&&action.handler.toLowerCase()===handler.toLowerCase();
const razorPattern = s => s.replace(/@\([^)]+\)|@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g, '{dynamic}');
// Only whole path segments backed by simple Razor member access qualify.
// JS concatenation, method calls and arbitrary dynamic paths stay uncertain.
const razorSegments = s => {
  const path = routePath(s);
  const segments = path.split('/').filter(Boolean);
  return segments.length > 1 && !segments[0].includes('@') && segments.some(p => p.includes('@')) &&
    segments.every(p => !p.includes('@') || /^@(?:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+|\([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+\)|\(\s*[A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*)+\s*\?\?\s*[+-]?\d+\s*\))$/.test(p));
};
const missing = (kind, reason) => ({ kind, file: null, line: null, symbol: null, confidence: 0, reasons: [reason] });
function link(kind, file, line, symbol, confidence, reasons, extra = {}) {
  return { kind, file, line, symbol, confidence: round(confidence), reasons: unique(reasons), ...extra };
}

export function routes(types, sources, catalog) {
  const rootOf = createProjectRootLookup(sources);
  const actions = [], refits = [];
  const activation = new Map();
  const attributeIgnores = new Map();
  const queryPolicies = new Map();
  const typeIndex = getTypeIndexes(types);
  const hierarchyMemo = new Map();
  const hierarchyStack = new Set();
  function getUnseenHierarchy(type) {
    let list = hierarchyMemo.get(type);
    if (list) return list;
    if (hierarchyStack.has(type)) return [];
    hierarchyStack.add(type);
    const seen = new Set([type]);
    list = [type];
    for (const base of type.bases || []) {
      const exact = typeIndex.byQualifiedName.get(base);
      const candidates = (exact && exact.length) ? exact : (typeIndex.byName.get(base) || []);
      for (const t of candidates) {
        if (t.kind !== 'InterfaceDeclaration') {
          for (const ancestor of getUnseenHierarchy(t)) {
            if (!seen.has(ancestor)) {
              seen.add(ancestor);
              list.push(ancestor);
            }
          }
        }
      }
    }
    hierarchyStack.delete(type);
    hierarchyMemo.set(type, list);
    return list;
  }
  function hierarchy(type, seen = new Set()) {
    if (seen.has(type)) return [];
    if (seen.size === 0) {
      const list = getUnseenHierarchy(type);
      for (let i = 0; i < list.length; i++) seen.add(list[i]);
      return [...list];
    }
    seen.add(type);
    const result = [type];
    for (const base of type.bases || []) {
      const exact = typeIndex.byQualifiedName.get(base);
      const candidates = (exact && exact.length) ? exact : (typeIndex.byName.get(base) || []);
      for (const t of candidates) {
        if (t.kind !== 'InterfaceDeclaration') {
          const sub = hierarchy(t, seen);
          for (let i = 0; i < sub.length; i++) result.push(sub[i]);
        }
      }
    }
    return result;
  }
  function attributesActive(type) {
    const project = rootOf(type.file);
    if (!activation.has(project)) {
      const mvc5 = [...sources].some(([f,text]) => rootOf(f) === project && f.endsWith('.cs') && /using System\.Web\.Mvc;/.test(text));
      const verified = mvc5 ? verifyMvc5Routing(project, sources, catalog) : null;
      attributeIgnores.set(project, verified?.attributeIgnoreRoutes || []);
      activation.set(project, mvc5 ? verified.proven && verified.hasAttributeRoutes : coreAttributeRouting(sources, project));
    }
    return activation.get(project);
  }
  const hasCustomPrefixOrApi = ['RoutePrefix', 'RoutePrefixAttribute', 'ApiController'].some(n => (typeIndex.byName.get(n) || []).some(t => !t.metadataOnly));
  let customApiVersionType = null;
  const hasCustomApiVersionType = () => {
    if (customApiVersionType === null) {
      customApiVersionType = types.some(t => !t.metadataOnly && /^(?:ApiVersion|MapToApiVersion|ApiVersionNeutral)(?:Attribute)?$/.test(t.name));
    }
    return customApiVersionType;
  };
  for (const type of types) {
    if (type.isAbstract) continue;
    const owners = hierarchy(type);
    if (owners.some(t => t.attributes.some(a => a.name === 'NonController'))) continue;
    const routeOwner = owners.find(t => t.attributes.some(a => ['Route','RoutePrefix'].includes(a.name)));
    const legacyApi=owners.some(t=>(t.bases||[]).some(b=>['ApiController','System.Web.Http.ApiController'].includes(b)));
    // Web API registration is verified separately; MVC/Core activation cannot prove it.
    if (type.kind !== 'InterfaceDeclaration' && !legacyApi && !attributesActive(type)) continue;
    if(routeOwner?.attributes.some(a=>a.name==='RoutePrefix')&&(!legacyApi||hasCustomPrefixOrApi))continue;
    const visibleMethods = owners.flatMap(owner => owner.methods.map(method => ({ owner, method }))).filter(({ owner, method }, i, all) =>
      all.findIndex(c => c.method.name === method.name && c.method.signature === method.signature) === i &&
      (owner === type || /Controller$/.test(type.name)));
    const area = controllerArea(type, types);
    const controllerName = type.name.replace(/Controller$/, '');
    for (const { owner, method } of visibleMethods) {
      if(method.attributes.some(a=>['NonAction','ChildActionOnly'].includes(a.name))||method.genericArity>0)continue;
      const prefixes = (routeOwner?.attributes || []).filter(a => ['Route','RoutePrefix'].includes(a.name));
      const http = legacyApi ? webApiVerbs(owner,method,sources).map(verb=>({name:'Http'+verb,value:null,hasArguments:false})) : method.attributes.filter(a => /^(Http)?(Get|Post|Put|Delete|Patch|Head|Options)$/i.test(a.name));
      if(!http.length&&legacyApi&&method.publicAction&&method.attributes.some(a=>a.name==='Route')){
        const verb=/^(Get|Post|Put|Delete|Patch|Head|Options)/i.exec(method.name)?.[1];
        if(verb&&!method.attributes.some(a=>a.name==='AcceptVerbs'))http.push({name:'Http'+verb,value:null,hasArguments:false});
      } else if (!http.length && !legacyApi && method.publicAction && (method.attributes.some(a => a.name === 'Route') || prefixes.some(p => p.name === 'Route' && /\[action\]/i.test(p.value || '')) && !method.attributes.some(a => a.name === 'AcceptVerbs'))) {
        http.push(...['Get','Post','Put','Delete','Patch','Head','Options'].map(name => ({ name, value: null })));
      }
      for (const a of http) {
        if (a.hasArguments && a.value === null) continue;
        if (prefixes.some(p => p.value === null)) continue;
        if (a.value === null && method.attributes.some(x => x.name === 'Route' && x.value === null)) continue;
        if (type.kind !== 'InterfaceDeclaration' && a.value === null && !prefixes.length && !method.attributes.some(x=>x.name==='Route')) continue;
        const templates = a.value !== null ? [a] : method.attributes.filter(x => x.name === 'Route');
        if (!templates.length) templates.push({ value: '' });
        for (const templateAttribute of templates.filter(x => x.value !== null)) {
          const template = templateAttribute.value;
          const isAbsolute = template.startsWith('/') || template.startsWith('~/');
          const candidatePrefixes = isAbsolute || !prefixes.length ? [{ value: '' }] : prefixes;
          for (const prefixAttribute of candidatePrefixes) {
            const prefix = prefixAttribute.value;
            // An absolute action template discards the controller model, including Order.
            const attrOrder = templateAttribute.order ?? prefixAttribute.order ?? 0;
            const rawRoute=normalizeRoute([prefix, template].filter(Boolean).join('/'));
            const project=rootOf(type.file);
            const transforms=(catalog.routeTransformers||[]).filter(t=>rootOf(t.file)===project);
            const hasTransform=transforms.length>0 || [...sources].some(([file,text])=>file.endsWith('.cs') && rootOf(file)===project && /\bRouteTokenTransformerConvention\b/.test(text));
            const actionName=method.attributes.find(x=>x.name==='ActionName')?.value||method.name;
            const tokens=[area||'',controllerName,actionName];
            const slug=hasTransform && transforms.length===1 && transforms[0].proven && tokens.every(t=>/^[A-Za-z0-9_]*$/.test(t));
            const transform=value=>slug?value.replace(/([a-z])([A-Z])/g,'$1-$2').toLowerCase():value;
            const route=rawRoute.replace(/\[area\]/gi,transform(area||'')).replace(/\[controller\]/gi,transform(controllerName)).replace(/\[action\]/gi,transform(actionName));
            const item = { precedingIgnoreRoutes: attributeIgnores.get(project) || [], type, owner, method, verb: a.name.replace(/^Http/, '').toUpperCase(), route, area, order: attrOrder, legacyApi,
              apiVersion: apiVersionModel(owners.flatMap(t => t.attributes), method.attributes),
              uncertain:/\[(?:area|controller|action)\]/i.test(rawRoute)&&hasTransform&&!slug };
            if (item.apiVersion.active && !hasUrlApiVersion(route)) {
              if (!queryPolicies.has(project)) queryPolicies.set(project, queryVersionPolicy(sources, project, types));
              item.queryVersionPolicy = queryPolicies.get(project);
            }
            if (item.apiVersion.active && hasCustomApiVersionType()) item.apiVersion.invalid = true;
            (type.kind === 'InterfaceDeclaration' ? refits : actions).push(item);
          }
        }
      }
    }
  }
  return { actions, refits };
}

export function routeMatches(template, path) {
  template = normalizeRoute(routePath(template));
  path = normalizeRoute(routePath(path));

  const pathStr = path.replace(/^\/|\/$/g, '');
  const segments = template.replace(/^~?\/+|\/+$/g, '').split('/').filter(Boolean);

  if (segments.length === 0) {
    return pathStr === '';
  }

  // Find where trailing optional or catch-all segments begin.
  // In ASP.NET routing, catch-all {*x} (and {**x}) captures 0 or more segments,
  // and optional parameters {x?} or {x:int?} can be omitted along with preceding '/'.
  let firstOpt = segments.length;
  while (firstOpt > 0) {
    const s = segments[firstOpt - 1];
    if (s.startsWith('{*') || s.startsWith('{**') || s.endsWith('?}') || s.includes('=')) {
      firstOpt--;
    } else {
      break;
    }
  }

  const parameters = [];
  function segmentToRegex(seg) {
    if (seg.startsWith('{*') || seg.startsWith('{**')) {
      parameters.push(seg);
      return '(.*)';
    }
    const parts = seg.split(/(\{[^}]+\})/g).map(p => {
      if (!p.startsWith('{')) return esc(p);
      parameters.push(p);
      if (p.startsWith('{*') || p.startsWith('{**')) return '(.*)';
      if (/:int\??\}$|:long\??\}$/.test(p)) return '([+-]?[0-9]+|\\{[^}]+\\})';
      if (/:guid\??\}$/.test(p)) return '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|\\{[^}]+\\})';
      if (p.includes(':') && !inlineConstraints(p)) return '((?!))';
      return '([^/]+)';
    });
    return parts.join('');
  }

  const requiredSegments = segments.slice(0, firstOpt);
  const optionalSegments = segments.slice(firstOpt);

  const reqRegexParts = requiredSegments.map(segmentToRegex);
  const optRegexParts = optionalSegments.map(segmentToRegex);

  let fullPattern = '';
  if (optRegexParts.length === 0) {
    fullPattern = '^' + reqRegexParts.join('\\/') + '$';
  } else if (reqRegexParts.length > 0) {
    const reqStr = reqRegexParts.join('\\/');
    let tail = '';
    for (let i = optRegexParts.length - 1; i >= 0; i--) {
      tail = '(?:\\/' + optRegexParts[i] + tail + ')?';
    }
    fullPattern = '^' + reqStr + tail + '$';
  } else {
    let tail = '';
    for (let i = optRegexParts.length - 1; i >= 1; i--) {
      tail = '(?:\\/' + optRegexParts[i] + tail + ')?';
    }
    fullPattern = '^(?:' + optRegexParts[0] + tail + ')?$';
  }

  const match = new RegExp(fullPattern, 'i').exec(pathStr);
  return !!match && parameters.every((parameter, i) => {
    const value = match[i + 1];
    return !parameter.includes(':') || inlineValueMatches(parameter, value);
  });
}

function routePrecedenceScore(template, targetRoute) {
  const segments = normalizeRoute(routePath(template)).split('/').filter(Boolean);
  const targetSegments = targetRoute ? normalizeRoute(routePath(targetRoute)).split('/').filter(Boolean) : [];
  return segments.map((seg, i) => {
    if (seg.startsWith('{*')) return seg.includes(':') ? 2 : 1;
    if (/^\{[^}]+\}$/.test(seg)) {
      const isDynamicTarget = targetSegments[i] && (targetSegments[i].startsWith('{') || targetSegments[i] === '{dynamic}');
      if (seg.includes(':')) {
        // MED-3: In dynamic segments, if constraint cannot be verified,
        // it cannot claim precedence over unconstrained parameters.
        if (isDynamicTarget) return 3;
        return 4;
      }
      return 3;
    }
    // Complex segments have the same precedence as constrained parameters.
    return seg.includes('{') ? 4 : 5;
  });
}

function compareRoutePrecedence(routeA, routeB, targetRoute) {
  const scoresA = routePrecedenceScore(routeA, targetRoute);
  const scoresB = routePrecedenceScore(routeB, targetRoute);
  const len = Math.max(scoresA.length, scoresB.length);
  for (let i = 0; i < len; i++) {
    // A complete route precedes the same route with an empty optional/catch-all tail.
    const a = scoresA[i] ?? 6;
    const b = scoresB[i] ?? 6;
    if (a !== b) return b - a;
  }
  return 0;
}

export function disambiguateByPrecedence(candidates, targetRoute) {
  if (candidates.length <= 1) return candidates;
  // MVC5 registers the attribute route collection separately. Core endpoints share
  // one matcher: effective Order is compared before inbound pattern precedence.
  const nonConventional = candidates.filter(c => !c.conventional);
  let pool = candidates.some(c => c.mvc5) && nonConventional.length ? nonConventional : candidates;
  if (pool.length <= 1) return pool;

  // MVC5 conventional routes are a RouteCollection: registration order wins.
  if (pool.every(c => c.mvc5 && c.conventional)) {
    const first = Math.min(...pool.map(c => c.registrationOrder ?? Infinity));
    return pool.filter(c => (c.registrationOrder ?? Infinity) === first);
  }

  if (pool.some(c => c.orderUnverified)) return pool;
  // Registration sequence alone cannot prove priority between Core endpoints.
  const effectiveOrder = c => c.order ?? 0;
  const minOrder = Math.min(...pool.map(effectiveOrder));
  pool = pool.filter(c => effectiveOrder(c) === minOrder);
  if (pool.length <= 1) return pool;

  const sorted = [...pool].sort((a, b) => compareRoutePrecedence(a.route, b.route, targetRoute));
  const best = sorted[0];
  return sorted.filter(c => compareRoutePrecedence(best.route, c.route, targetRoute) === 0);
}

function selectRequestActions(candidates, route, request = {route}) {
  // Resolve Web API URI parameters before choosing among route candidates.
  return disambiguateByPrecedence(selectWebApiActions(candidates, request), route);
}

function matchesIgnorePattern(ignorePattern, url) {
  const normPattern = normalizeRoute(routePath(ignorePattern));
  const normUrl = normalizeRoute(routePath(url));
  if (/^~?\/\{(?:\*|\*\*)/.test(ignorePattern) || /^\{(?:\*|\*\*)/.test(normPattern)) return true;
  return routeMatches(normPattern, normUrl);
}

function verifyConstraints(routePattern, constraints, url) {
  const routeSegments = normalizeRoute(routePath(routePattern)).split('/').filter(Boolean);
  const urlSegments = normalizeRoute(routePath(url)).split('/').filter(Boolean);
  for (let i = 0; i < routeSegments.length; i++) {
    const rSeg = routeSegments[i];
    const uSeg = urlSegments[i];
    if (!rSeg || !uSeg) continue;
    if (rSeg.startsWith('{') && rSeg.endsWith('}')) {
      const paramName = rSeg.slice(1, -1).replace(/\?$/, '').split(':')[0];
      if (constraints[paramName]) {
        if (!uSeg.includes('{') && !uSeg.includes('@')) {
          const pat = constraints[paramName];
          try {
            const regex = new RegExp(pat.startsWith('^') ? pat : '^' + pat + '$');
            if (!regex.test(uSeg)) return false;
          } catch {
            return false;
          }
        }
      }
    }
  }
  return true;
}

export function actionMatches(action, url) {
  if (action.routeConstraintOverride && /\{[^}]+:/.test(action.route)) return false;
  const route = apiVersionRoute(action, url);
  if (!route || !routeMatches(route, url)) return false;
  // A matched MVC5 RouteBase consumes the request even if controller/action lookup fails.
  for (const earlier of action.precedingConventionalRoutes || []) {
    if (!earlier.pattern) return false;
    const pattern = earlier.pattern.replace(/\{(\w+)\}/g, (token, key) => earlier.optionalParameters?.includes(key) || earlier.defaults?.[key] != null ? '{'+key+'?}' : token);
    if (routeMatches(pattern, url) && (!earlier.constraints || verifyConstraints(pattern, earlier.constraints, url))) return false;
  }

  // HIGH-3: routes.IgnoreRoute patterns check
  if (action.precedingIgnoreRoutes?.length) {
    for (const ignore of action.precedingIgnoreRoutes) {
      if (matchesIgnorePattern(ignore.pattern, url)) {
        if (ignore.constraints && !verifyConstraints(ignore.pattern, ignore.constraints, url)) {
          continue;
        }
        return false;
      }
    }
  }

  // HIGH-4: MapRoute regex string constraints check
  if (action.constraints && Object.keys(action.constraints).length > 0) {
    if (!verifyConstraints(action.route, action.constraints, url)) {
      return false;
    }
  }

  return true;
}

export function isCrossProjectProven(sourceProject, targetProject, endpoint, sources, types) {
  if (!sourceProject || !targetProject) return false;
  if (sourceProject === targetProject) return hostsControllerProject(sources, sourceProject, targetProject, types);

  // Project references seed discovery; explicit ApplicationPart changes then determine hosting.
  if (hostsControllerProject(sources, sourceProject, targetProject, types)) return true;

  // (b) mutlak URL / JS'de literal API kok sabiti, Api dinleme adresi ile eslesiyor;
  if (endpoint.targetProject && endpoint.targetProject === targetProject) return true;
  const urlToCheck = endpoint.baseUrl || endpoint.origin || (endpoint.rawRoute?.startsWith('http') ? endpoint.rawRoute : null);
  if (urlToCheck) {
    const originRes = resolveOriginProject(sources, urlToCheck);
    if (originRes.matchingProjects.length === 1 && originRes.matchingProjects[0] === targetProject) {
      return true;
    }
  }

  // (c) Web'de reverse proxy kaniti:
  // SADECE: YARP (AddReverseProxy + MapReverseProxy + config rotasi/cluster hedefi hedef projeye esit),
  // MapForwarder / IHttpForwarder literal hedefi hedef projeye esit,
  // veya Ocelot yapilandirmasi hedefi hedef projeye esit.
  const sourceCs = [...sources.keys()].filter(k => projectRoot(sources, k) === sourceProject && k.endsWith('.cs'));
  const sourceCsText = startupText(sources, sourceProject);

  // 1. YARP ReverseProxy
  const hasYarp = ['AddReverseProxy','MapReverseProxy'].every(name => sourceCalls(sourceCsText, [name]).some(c => unconditionalCall(sourceCsText, c.at)));
  if (hasYarp) {
    const sourceConfigs = [...sources.keys()].filter(k => (projectRoot(sources, k) === sourceProject || k.startsWith(sourceProject + '/')) &&
      /\bappsettings(?:\.[A-Za-z0-9_]+)?\.json$/i.test(k));
    for (const cfg of sourceConfigs) {
      const text = stripJsonComments(sources.get(cfg) || '');
      if (/"ReverseProxy"\s*:/i.test(text)) {
        try {
          const json = JSON.parse(text);
          const rp = json.ReverseProxy || json.reverseProxy;
          const routes = rp?.Routes || rp?.routes;
          const clusters = rp?.Clusters || rp?.clusters;
          if (routes && typeof routes === 'object') {
            for (const routeObj of Object.values(routes)) {
              const pathMatch = routeObj.Match?.Path || routeObj.match?.path;
              if (pathMatch) {
                if (endpoint.route && routeMatches(pathMatch, endpoint.route)) {
                  const clusterId = routeObj.ClusterId || routeObj.clusterId;
                  const cluster = clusters?.[clusterId];
                  const destinations = cluster?.Destinations || cluster?.destinations;
                  if (!routeObj.Transforms && !routeObj.transforms && destinations && Object.values(destinations).length &&
                      Object.values(destinations).every(dest => resolveOriginProject(sources, dest?.Address || dest?.address).targetProject === targetProject)) {
                    return true;
                  }
                }
              }
            }
          }
        } catch {}
      }
    }
  }

  // 2. MapForwarder / IHttpForwarder
  {
    const text = sourceCsText;
    for (const call of sourceCalls(text, ['MapForwarder'])) {
      const routePat = literal(call.args[0]), destUrl = literal(call.args[1]);
      if (call.args.length === 2 && routePat && destUrl && unconditionalCall(text, call.at) && endpoint.route && routeMatches(routePat, endpoint.route)) {
        const originRes = resolveOriginProject(sources, destUrl);
        if (originRes.matchingProjects.length === 1 && originRes.matchingProjects[0] === targetProject) {
          return true;
        }
      }
    }
    // Only a forwarder enclosed by a proven endpoint can establish a route.
    // Map(string, ...) also denotes prefix middleware: leave that overload unverified.
    for (const map of sourceCalls(text, ['MapGet','MapPost','MapPut','MapDelete','MapPatch'])) {
      const pattern = literal(map.args[0]);
      if (!pattern || map.name.slice(3).toUpperCase() !== endpoint.verb || !endpoint.route ||
          !routeMatches(pattern, endpoint.route) || !unconditionalCall(text, map.at)) continue;
      const handler = map.args[1] || '';
      if (!handler.includes('=>')) continue;
      const body = handler.slice(handler.indexOf('=>') + 2);
      const receiver = /\bIHttpForwarder\s+(\w+)\b/.exec(handler.slice(0, handler.indexOf('=>')))?.[1];
      const sends = sourceCalls(body, ['SendAsync']);
      if (sends.length !== 1 || !unconditionalCall(body, sends[0].at)) continue;
      if (!receiver || !body.slice(0, sends[0].at).trimEnd().endsWith(receiver + '.')) continue;
      const destUrl = literal(sends[0].args[1]);
      if (destUrl && /\bIHttpForwarder\b/.test(sourceCs.map(f => sources.get(f) || '').join('\n'))) {
        const originRes = resolveOriginProject(sources, destUrl);
        if (originRes.targetProject === targetProject) {
          return true;
        }
      }
    }
  }

  // 3. Ocelot configuration
  const ocelotFiles = [...sources.keys()].filter(k => (projectRoot(sources, k) === sourceProject || k.startsWith(sourceProject + '/')) &&
    /\bocelot(?:\.[A-Za-z0-9_]+)?\.json$/i.test(k));
  for (const cfg of ocelotFiles) {
    try {
      const text = stripJsonComments(sources.get(cfg) || '');
      const json = JSON.parse(text);
      const routes = json.Routes || json.ReRoutes || [];
      for (const r of routes) {
        const upstream = r.UpstreamPathTemplate;
        if (upstream) {
          if (endpoint.route && routeMatches(upstream, endpoint.route)) {
            const scheme = r.DownstreamScheme || 'http';
            const destinations = r.DownstreamHostAndPorts;
            if ((!r.UpstreamHttpMethod?.length || r.UpstreamHttpMethod.includes(endpoint.verb)) &&
                (!r.DownstreamPathTemplate || r.DownstreamPathTemplate === upstream) && destinations?.length &&
                destinations.every(d => d.Host && d.Port && resolveOriginProject(sources, `${scheme}://${d.Host}:${d.Port}`).targetProject === targetProject)) {
              return true;
            }
          }
        }
      }
    } catch {}
  }

  return false;
}


// CSS subset: tag, #id, .class, [attribute[=value]], descendant and child.
// Unsupported syntax is rejected rather than silently broadened.
function selectorParts(selector) {
  const tokens = selector.match(/(?:\[(?:"[^"]*"|'[^']*'|[^\]"'])*\]|[^\s>\[])+|>/g) || [];
  // Consume the entire input: malformed brackets/combinators must not broaden it.
  if (tokens.join('').replace(/\s/g,'') !== selector.replace(/\s/g,'')) return [];
  return tokens;
}
function simpleMatch(e, selector) {
  let rest = selector, dynamic = false;
  const tag = /^[a-zA-Z][\w-]*|^\*/.exec(rest);
  if (tag) { if (tag[0] !== '*' && e.tagLower !== tag[0].toLowerCase()) return null; rest = rest.slice(tag[0].length); }
  let count = tag ? 1 : 0;
  while (rest) {
    // Literal CSS id/class names may contain non-ASCII UTF-16 units. Keep
    // punctuation/escapes unsupported and apply the same alphabet in guards.
    const token = /^(?:([#.])([\w\u0080-\uFFFF-]+)|\[([\w-]+)(?:\s*(\^=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\])/.exec(rest);
    if (!token) return null;
    const name = token[1] === '#' ? 'id' : token[1] === '.' ? 'class' : token[3];
    const expected = token[1] ? token[2] : token[5] ?? token[6] ?? token[7];
    const value = attr(e, name);
    if (value === undefined) return null;
    if (expected !== undefined) {
      if (token[4] === '^=') { if (!expected || !value.startsWith(expected) || value.slice(0, expected.length).includes('@')) return null; }
      else if (token[1] === '.') { if (!value.split(/\s+/).includes(expected)) return null; }
      else if (value !== expected) {
        if (!value.includes('@')) return null;
        const pattern = razorPattern(value).split('{dynamic}').map(esc).join('[^\\s/]+');
        if (!new RegExp('^' + pattern + '$').test(expected)) return null;
        dynamic = true;
      }
    }
    rest = rest.slice(token[0].length); count++;
  }
  return count ? { dynamic } : null;
}
function matchElement(view, index, selector) {
  const pieces = selectorParts(selector);
  if (!pieces.length || pieces[0] === '>' || pieces.at(-1) === '>' || pieces.some((p,i)=>p==='>'&&pieces[i-1]==='>')) return null;
  function match(current,p) {
    const result=simpleMatch(view.elements[current],pieces[p]);
    if(!result||p===0)return result;
    if(!view.parents)return null;
    p--;
    const child = pieces[p] === '>';
    if (child) p--;
    let parent = view.parents[current];
    while (parent !== null && parent !== undefined) {
      const found=match(parent,p);
      if(found)return {dynamic:result.dynamic||found.dynamic};
      if(child)break;
      parent = view.parents[parent];
    }
    return null;
  }
  return match(index,pieces.length-1);
}

function skipBalancedText(text, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const stack = [pairs[text[open]]];
  let i = open + 1;
  while (i < text.length && stack.length) {
    const ch = text[i];
    if (ch === '"' || ch === '\'' || ch === '`') {
      i++;
      while (i < text.length && text[i] !== ch) i += text[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack.at(-1)) stack.pop();
    i++;
  }
  return stack.length === 0 ? i : -1;
}

// One immutable prepareViews pass shares project ownership and type filtering.
// Every caller receives its own array, preserving declaration order/duplicates.
export function createViewModelTypeLookup(sources, types) {
  const projects = [...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const owners = new Map(), cache = new Map(), dependencies = sourceProjectClosure(sources);
  let native;
  return root => {
    if (!native) native = types.filter(t => !t.metadataOnly).map(type => {
      if (!owners.has(type.file)) owners.set(type.file, projects.filter(p => p === '.' || type.file.startsWith(p + '/')).sort((a,b) => b.length-a.length)[0]);
      return { type, root: owners.get(type.file) };
    });
    if (!cache.has(root)) {
      const roots = new Set(root === undefined ? [] : [root, ...dependencies(root)]);
      cache.set(root, native.filter(t => roots.has(t.root)).map(t => t.type));
    }
    return cache.get(root).slice();
  };
}

function prepareViews(sources, types, semanticProjects = []) {
  const rootOf = createProjectRootLookup(sources);
  const views = new Map();
  const scope = buildTagHelperScope(new Map([...sources].map(([f, t]) => [f, Buffer.from(t)])));
  const dependencies = sourceProjectClosure(sources);
  const modelTypesForProject = createViewModelTypeLookup(sources, types);
  const modelResolvers = new Map();
  const componentLookups = new Map();
  const viewImports = [...sources].filter(([f]) => posix.basename(f) === '_ViewImports.cshtml');
  const projectSources = [...sources].filter(([f]) => f.endsWith('.csproj'));
  const isKnownNonTagHelper = d => {
    if (!d.unknown || !d.file) return false;
    const t = types.find(x => x.file === d.file && x.qualifiedName === d.type);
    if (!t || t.name.endsWith('TagHelper') || (t.attributes || []).some(a => a.name === 'HtmlTargetElement') || (t.bases || []).some(b => /TagHelper/.test(b))) return false;
    if (t.semantic?.sourceNonTagHelper === true) return true;
    return (t.bases || []).length > 0 && (t.bases || []).every(b => /(?:^|\.)(?:DbContext|Controller|ControllerBase|PageModel|ViewComponent|IEntityTypeConfiguration<.*>|I[A-Z]\w*)$/.test(b) || /(?:DbContext|Controller)$/.test(b));
  };
  const hasCustomTagHelperActivation = [...sources].some(([f, t]) => f.endsWith('.cs') && /\b(?:ITagHelperActivator|AddTagHelpersAsServices)\b/.test(t));
  const ambiguousViewImports = [...sources.keys()].some(p => posix.basename(p).toLowerCase() === '_viewimports.cshtml' && posix.basename(p) !== '_ViewImports.cshtml');
  for (const [file, text] of sources) if (/\.(?:cshtml|html?)$/i.test(file) && !/_View(?:Imports|Start)\.cshtml$/.test(file)) {
    // Generic C# types in Razor header directives are not HTML tags. Mask only
    // recognized line directives, preserving every offset and line number.
    const markup = file.endsWith('.cshtml') ? maskRazorCodeLiterals(text).replace(/^[ \t]*@(?:using(?![ \t]*\()|page|model|inject|inherits|namespace|addTagHelper|removeTagHelper|tagHelperPrefix)\b[^\r\n]*/gm, s => s.replace(/[^\r\n]/g, ' ')) : text;
    const parsed = parseTemplateMarkup(markup, file.endsWith('.cshtml')).parsed;
    const view = { file, text, elements: parsed.elements, parents: markupParents(markup, parsed), parsed, references: [], scripts: [], metadataReferences: [], conditionals: [], renderBodyOffsets: [] };
    const root = rootOf(file);
    view.modelTypes = modelTypesForProject(root);
    if (!modelResolvers.has(root)) modelResolvers.set(root, createSourceTypeResolver(view.modelTypes));
    view.resolveModelType = modelResolvers.get(root);
    if (!componentLookups.has(root)) componentLookups.set(root, createComponentTypeLookup(view.modelTypes));
    view.componentTypes = componentLookups.get(root);
    const importTexts=viewImports.filter(([f])=>posix.dirname(f)==='.'||file.startsWith(posix.dirname(f)+'/')).map(([,s])=>s).concat(text)
      .map(s=>s.replace(/@\*[\s\S]*?\*@/g,m=>m.replace(/[^\r\n]/g,' ')));
    view.modelContext={usings:importTexts.flatMap(s=>[...s.matchAll(/^\s*@using\s+([\w.]+)\s*;?\s*$/gm)].map(m=>m[1])),
      aliases:importTexts.flatMap(s=>[...s.matchAll(/^\s*@using\s+(\w+)\s*=/gm)].map(m=>m[1])),
      namespace:importTexts.flatMap(s=>[...s.matchAll(/^\s*@namespace\s+([\w.]+)/gm)].map(m=>m[1])).at(-1)||''};
    if(/^[ \t]*@page\b/m.test(text)) view.modelContext=razorPageModelContext(file,sources)||view.modelContext;
    const projectXml = projectSources.filter(([f])=>posix.dirname(f)===root);
    const coreMvc = projectXml.length===1&&scope.frameworkReady&&/\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/.test(projectXml[0][1].replace(/<!--[\s\S]*?-->/g,''));
    if (view.parents) {
      const closeEvents = parsed.elements.map((el, idx) => ({ offset: el.offset, index: idx, name: null }));
      const inRaw = off => (parsed.rawRegions || []).some(([s, e]) => off > s && off < e);
      for (const m of markup.matchAll(/<\/([A-Za-z][A-Za-z0-9:_.-]*)\s*>/gu)) {
        if (!inRaw(m.index)) closeEvents.push({ offset: m.index, index: -1, name: m[1].toLowerCase() });
      }
      closeEvents.sort((a, b) => a.offset - b.offset);
      const stack = [];
      const voids = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
      for (const ev of closeEvents) {
        if (ev.index >= 0) {
          const el = parsed.elements[ev.index];
          if (!voids.has(el.tagLower) && !el.selfClosing) stack.push(ev.index);
        } else if (stack.length) {
          parsed.elements[stack.pop()].closeOffset = ev.offset;
        }
      }
    }
    const enclosingElementIndex = at => {
      if (!view.parents) return null;
      let best = null;
      for (let idx = 0; idx < parsed.elements.length; idx++) {
        const el = parsed.elements[idx];
        if (el.offset < at && el.closeOffset !== undefined && el.closeOffset > at) best = idx;
      }
      return best;
    };
    let directiveInvalid = ambiguousViewImports, tagHelperPrefix = '';
    const directiveList = [];
    if (file.endsWith('.cshtml')) {
      const dirs = ['.']; let dir = posix.dirname(file);
      while (dir !== '.') { dirs.push(dir); dir = posix.dirname(dir); }
      const inherited = [...new Set(dirs)].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0))
        .map(d => d === '.' ? '_ViewImports.cshtml' : `${d}/_ViewImports.cshtml`).filter(p => p !== file && sources.has(p));
      for (const p of [...inherited, file]) {
        const raw = (sources.get(p) || '').replace(/@\*[\s\S]*?\*@/gu, m => m.replace(/[^\r\n]/gu, ' '));
        let headerEnd = 0;
        for (const line of raw.split(/(?<=\n)/u)) {
          if (!/^\s*(?:$|@(using\s+[\w.]+|model\s|inherits\s|inject\s|namespace\s|page(?:\s|$)|attribute\s|implements\s|addTagHelper\b|removeTagHelper\b|tagHelperPrefix\b))/u.test(line)) break;
          headerEnd += line.length;
        }
        for (const match of raw.matchAll(/@(addTagHelper|removeTagHelper|tagHelperPrefix)\b([^\r\n]*)/gu)) {
          const isPrefix = match[1] === 'tagHelperPrefix';
          const val = match[2].trim().replace(/^"([^"]*)"$/u, '$1').replace(/^'([^']*)'$/u, '$1');
          const pair = /^([A-Za-z_][\w.]*\*?|\*)\s*,\s*([A-Za-z_][\w.-]*)$/u.exec(val);
          const validLine = match.index < headerEnd && /^\s*$/u.test(raw.slice(raw.lastIndexOf('\n', match.index) + 1, match.index));
          if (isPrefix) {
            if (!validLine || !/^[A-Za-z][\w:-]*$/u.test(val)) directiveInvalid = true;
            else tagHelperPrefix = val;
          } else if (!validLine || !pair) {
            directiveInvalid = true;
          } else {
            const [, pattern, assembly] = pair;
            directiveList.push({ kind: match[1], pattern, assembly });
          }
        }
      }
    }
    const matchesPattern = (type, pattern) => pattern === '*' || (pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : type === pattern);
    const isTypeEnabled = (assembly, type) => {
      let enabled = false;
      for (const d of directiveList) {
        if (d.assembly.toLowerCase() === assembly.toLowerCase() && matchesPattern(type, d.pattern)) enabled = d.kind === 'addTagHelper';
      }
      return enabled;
    };
    let hasUnresolvedTagHelperImport = false;
    const importedAssemblies = [...new Set(directiveList.filter(d => d.kind === 'addTagHelper').map(d => d.assembly))];
    for (const assembly of importedAssemblies) {
      if (assembly.toLowerCase() === 'microsoft.aspnetcore.mvc.taghelpers') {
        const project = semanticProjects.find(p => posix.dirname(p.file) === root);
        if (!['TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(project?.status) || project.references.includes('Microsoft.AspNetCore.Mvc.TagHelpers')) continue;
        hasUnresolvedTagHelperImport = true;
        continue;
      }
      const matchingAssemblies = [...scope.assemblies].filter(([name])=>name.toLowerCase()===assembly.toLowerCase());
      const asm = matchingAssemblies.length===1?matchingAssemblies[0][1]:null;
      if (asm?.project) {
        if (!(asm.descriptors || []).some(d => isTypeEnabled(assembly, d.type) && d.unknown && !isKnownNonTagHelper(d))) continue;
      } else if (asm?.external && !asm.unknown) {
        if (!(asm.descriptors || []).some(d => isTypeEnabled(assembly, d.type) && d.unknown)) continue;
      } else if (types.some(t => t.metadataOnly && t.assembly === assembly)) {
        continue;
      } else {
        const activePatterns = new Set();
        for (const d of directiveList) {
          if (d.assembly.toLowerCase() !== assembly.toLowerCase()) continue;
          if (d.kind === 'addTagHelper') activePatterns.add(d.pattern);
          else for (const p of [...activePatterns]) if (d.pattern === '*' || d.pattern === p || (d.pattern.endsWith('*') && p.startsWith(d.pattern.slice(0, -1)))) activePatterns.delete(p);
        }
        if (activePatterns.size === 0) continue;
      }
      hasUnresolvedTagHelperImport = true;
    }
    view.directiveInvalid = directiveInvalid;
    view.tagHelperPrefix = tagHelperPrefix;
    view.hasUnresolvedTagHelperImport = hasUnresolvedTagHelperImport;
    view.hasUnavailableDllHelpers = types.some(t => t.metadataOnly && isTypeEnabled(t.assembly, t.qualifiedName) &&
      (t.isTagHelper || t.attributes.some(a => a.name === 'HtmlTargetElement') || !t.compiledComponent && (t.isViewComponent || t.attributes.some(a => a.name === 'ViewComponent'))));
    view.unsupportedHelperBlocks = [];
    if (file.endsWith('.cshtml') && !legacyMvcProject(sources, file)) {
      for (const m of text.matchAll(/@using\s*\(\s*(Html|Ajax)\.BeginForm\s*\(/g)) {
        if(m[1]==='Html'&&coreMvc)continue;
        if (parsed.rawRegions.some(([a,b]) => m.index >= a && m.index < b)) continue;
        const close = skipBalancedText(text, text.indexOf('(', m.index));
        let brace = close;
        while (brace >= 0 && /\s/.test(text[brace] || '')) brace++;
        const end = text[brace] === '{' ? skipBalancedText(text, brace) : -1;
        view.unsupportedHelperBlocks.push([m.index, end < 0 ? text.length : end]);
      }
    }
    if(file.endsWith('.cshtml'))for(const form of legacyForms(text,parsed.rawRegions,types,helperContext(file,text,sources),{mvc5:legacyMvcProject(sources,file),coreMvc})){
      const index=view.elements.length;
      let parent=null;
      // Use the original HTML ancestry; the Razor using block supplies just the missing form node.
      for(let i=0;i<index;i++)if(view.elements[i].offset>form.offset&&view.elements[i].offset<form.end){
        const owner=view.parents?.[i];
        if(owner===null||owner===undefined||view.elements[owner].offset<form.offset){parent=owner??parent;if(view.parents)view.parents[i]=index;}
      }
      view.elements.push(form);if(view.parents)view.parents.push(parent);
    }
    if (file.endsWith('.cshtml') && legacyMvcProject(sources, file)) {
      for (const anchor of actionLinks(text, parsed.rawRegions, types, helperContext(file, text, sources))) {
        view.elements.push(anchor);
        if (view.parents) view.parents.push(enclosingElementIndex(anchor.offset));
      }
    }
    const active = scope.forView(file);
    view.environments = file.endsWith('.cshtml') ? extractEnvironmentSpans(markup, parsed, active.prefix) : [];
    const cleanActive = { ...active, descriptors: active.descriptors.filter(d => !isKnownNonTagHelper(d)) };
    // Generated component tags are bound to source declarations/imports. They
    // do not consume the versioned built-in HTML TagHelper descriptor table.
    const componentRecipe = sourceComponentActivation(sources, file);
    const componentActive = { ...active, defaultActivation: active.defaultActivation || componentRecipe,
      unknown: directiveInvalid || hasCustomTagHelperActivation || active.generationEvaluationFailed || hasUnresolvedTagHelperImport };
    const componentTags = file.endsWith('.cshtml') ? componentTagReferences(sources, types, file, componentActive, dependencies) : [];
    const generated = [];
    for (const [i, e] of parsed.elements.entries()) {
      e.originalTagLower = e.tagLower;
      const candidates = possibleTagHelpers(cleanActive, e, view.parents ? parsed.elements[view.parents[i]]?.tagLower : null, !!view.parents);
      e.nonBuiltinCandidates = candidates.filter(h => !h.builtin);
      e.builtinCandidates = candidates.filter(h => h.builtin);
      const helperEnvOk = !view.directiveInvalid && !view.hasUnresolvedTagHelperImport && !hasCustomTagHelperActivation && !active.generationEvaluationFailed && !candidates.some(h => !h.builtin);
      e.anchorHelperVerified = Boolean(e.legacyActionLink) || helperEnvOk && candidates.some(h => h.builtin && h.type.endsWith('.AnchorTagHelper'));
      e.formHelperVerified = Boolean(e.legacyForm) || (helperEnvOk && candidates.some(h => h.builtin && h.type.endsWith('.FormTagHelper')));
      e.formActionHelperVerified = helperEnvOk && candidates.some(h => h.builtin && h.type.endsWith('.FormActionTagHelper'));
      // Missing DLL bodies cannot prove emitted HTML, but the imported built-in
      // still identifies a source route candidate. ACTION carries that uncertainty.
      const sourceHelperEnv = view.hasUnavailableDllHelpers && !view.directiveInvalid && !hasCustomTagHelperActivation && !active.generationEvaluationFailed;
      e.anchorHelperSourceCandidate = sourceHelperEnv && candidates.some(h => h.builtin && h.type.endsWith('.AnchorTagHelper'));
      e.formHelperSourceCandidate = sourceHelperEnv && candidates.some(h => h.builtin && h.type.endsWith('.FormTagHelper'));
      e.formActionHelperSourceCandidate = sourceHelperEnv && candidates.some(h => h.builtin && h.type.endsWith('.FormActionTagHelper'));
      for (const helper of candidates) {
        const type = types.find(t => t.file === helper.file && t.qualifiedName === helper.type);
        if (!type) continue;
        for (const m of type.mappings) if (attr(e, m.input) !== undefined && attr(e, m.output) === undefined) {
          e.attributes.push({ name: m.output, value: attr(e, m.input), dynamic: attr(e, m.input).includes('@') });
          e.helperMapping = true;
          e.helperMappingResolved = (e.helperMappingResolved ?? true) && m.visibilityOnly === true && candidates.length === 1;
        }
        for (const fragment of type.fragments) {
          const nodes = parseTemplateMarkup(fragment.text, false).parsed.elements;
          for (const node of nodes) generated.push({ ...node, generated: { file: type.file, line: fragment.line,
            typeLine: type.declarationLine, symbol: type.qualifiedName,
            visibilityOnly: fragment.visibilityOnly === true && candidates.length === 1 && (!e.helperMapping || e.helperMappingResolved) }, parent: i, line: e.line });
        }
      }
      if (candidates.length === 1) {
        const type = types.find(t => t.file === candidates[0].file && t.qualifiedName === candidates[0].type);
        if (type?.outputTagName) {
          e.tagLower = type.outputTagName.toLowerCase(); e.helperMapping = true;
          e.helperMappingResolved = (e.helperMappingResolved ?? true) && type.outputTagNameResolved === true;
        }
      }
      // A metadata target establishes possible activation, never emitted HTML.
      // Apply imports/removals in Razor scope order; no name-only activation.
      for (const type of types.filter(t => t.metadataOnly && (t.isTagHelper || t.attributes.some(a => a.name === 'HtmlTargetElement')))) {
        if (view.directiveInvalid || !isTypeEnabled(type.assembly, type.qualifiedName)) continue;
        const prefix = view.tagHelperPrefix;
        const attributes = type.attributes.filter(a => a.name === 'HtmlTargetElement');
        const descriptor = { type: type.qualifiedName, rules: attributes.length ? attributes.map(a => ({ tag: a.value || '*', attributes: a.named?.Attributes, parentTag: a.named?.ParentTag }))
          : [{ tag: type.name.replace(/TagHelper$/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase() }] };
        if (possibleTagHelpers({ prefix, descriptors: [descriptor] }, e, view.parents ? parsed.elements[view.parents[i]]?.tagLower : null, !!view.parents).length) {
          e.metadataHelpers = [...(e.metadataHelpers || []), type];
        }
      }
      const pfx = (view.tagHelperPrefix || '').toLowerCase();
      const unprefixedTag = pfx ? (e.originalTagLower.startsWith(pfx) ? e.originalTagLower.slice(pfx.length) : null) : e.originalTagLower;
      if (pfx && unprefixedTag && e.builtinCandidates.length > 0 && !['partial', 'environment', 'cache', 'distributed-cache', 'component', 'persist-component-state'].includes(unprefixedTag)) {
        e.tagLower = unprefixedTag;
      }
      if (unprefixedTag === 'partial' && !e.optOut) {
        const partialActive = e.builtinCandidates.some(h => h.type.endsWith('.PartialTagHelper'));
        const pName = attr(e, 'name');
        // Without an enabled helper this is literal HTML, not a deferred
        // template invocation. Unavailable/custom helper scopes stay uncertain.
        const inert = !partialActive && helperEnvOk && !e.metadataHelpers?.length;
        if (!inert) view.references.push({ name: pName || '', dynamic: !partialActive || !pName || pName.includes('@'), component: false, elementIndex: i, offset: e.offset });
      }
      const components = componentTags.filter(c => c.tag === e.originalTagLower);
      if (components.length === 1 && !candidates.length) {
        e.componentReplacesBody = true;
        view.references.push({ name: components[0].name, dynamic: !components[0].selectionVerified, component: true, elementIndex: i, offset: e.offset });
      }
      if (!components.length && !candidates.length && !componentActive.unknown && /^vc:/.test(unprefixedTag || '')) {
        const componentName = unprefixedTag.slice(3).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        const compiled = compiledComponentCandidates(types, componentName, root).filter(t => isTypeEnabled(t.assembly, t.qualifiedName));
        if (compiled.length) {
          view.references.push({ name:componentName, dynamic:compiled.length !== 1, component:true, elementIndex:i, offset:e.offset });
          view.metadataReferences.push(...compiled);
        }
      }
    }
    for (const e of generated) { view.elements.push(e); if (view.parents) view.parents.push(e.parent); }
    for (const m of text.matchAll(/(?:@|\b)(?:await\s+)?(?:Html\.(?:PartialAsync|Partial|RenderPartialAsync|RenderPartial)|Component\.InvokeAsync)\s*(?:<([^>]+)>\s*)?\(\s*(?:"([^"@]+)"(?=\s*[,)])|typeof\s*\(\s*([A-Za-z_][\w.]*)\s*\)(?=\s*[,)])|([^)]*))/g)) {
      if (!parsed.rawRegions.some(([a,b]) => m.index >= a && m.index < b) && !parsed.elements.some(el => m.index >= el.offset && m.index < el.tagEnd)) {
        const component = m[0].includes('Component.');
        const typeComponent = component && (m[1] || m[3]) ? (m[1] || m[3]).trim().split('.').pop().replace(/ViewComponent$/, '') : null;
        const nameofSource = component ? /^nameof\s*\(\s*((?:[A-Za-z_]\w*\s*\.\s*)*[A-Za-z_]\w*)\s*\)\s*(?=[,)])/.exec(text.slice(m.index + m[0].indexOf('(') + 1).trim())?.[1]?.replace(/\s/g, '') : undefined;
        const nameofName = nameofSource?.split('.').at(-1);
        let literalName = m[2] || typeComponent || nameofName;
        const sourceType = component && (m[1] || m[3] || nameofSource);
        const compiledByType = sourceType ? types.filter(t => t.metadataOnly && t.compiledComponent && [t.name,t.qualifiedName].includes(sourceType.trim()) && t.metadataProjects?.some(p => posix.dirname(p) === root)) : [];
        if (compiledByType.length === 1) literalName = compiledByType[0].attributes?.find(a => a.name === 'ViewComponent')?.named?.Name || compiledByType[0].name.replace(/ViewComponent$/, '');
        const sourceBound = !sourceType || Boolean(view.resolveModelType(sourceType, view.modelContext)) ||
          compiledByType.length === 1;
        view.references.push({ name: literalName || '', dynamic: !literalName || !sourceBound, component, elementIndex: enclosingElementIndex(m.index), offset: m.index });
        if (component && literalName) view.metadataReferences.push(...types.filter(t => t.metadataOnly && (t.compiledComponent ? compiledComponentCandidates(types, literalName, root).includes(t) :
          (t.isViewComponent || t.attributes.some(a => a.name === 'ViewComponent')) && (t.name.replace(/ViewComponent$/, '') === literalName || t.attributes.some(a => a.name === 'ViewComponent' && (a.value === literalName || a.named?.Name === literalName))))));
      }
    }
    if (file.endsWith('.cshtml')) {
      view.renderBodyOffsets = [...text.matchAll(/@RenderBody\s*\(\s*\)/g)]
        .filter(m => !parsed.rawRegions.some(([a, b]) => m.index >= a && m.index < b))
        .map(m => ({ offset: m.index, elementIndex: enclosingElementIndex(m.index) }));
      const rawModel = /^\s*@model\s+([^\s\r\n]+)/m.exec(importTexts.at(-1))?.[1]?.replace(/^global::/, '').replace(/\?$/, '');
      let modelCore = rawModel;
      while (modelCore) {
        const inner = /^(?:(?:System\.(?:Collections\.(?:Generic|ObjectModel)\.|Linq\.))?(?:IEnumerable|IQueryable|IReadOnlyList|IReadOnlyCollection|IReadOnlySet|ICollection|IList|ISet|List|HashSet|Queue|Stack|LinkedList|ObservableCollection|ReadOnlyCollection))<([^<>]+)>$/.exec(modelCore)?.[1] || (modelCore.endsWith('[]') ? modelCore.slice(0, -2) : null);
        if (!inner) break;
        modelCore = inner.replace(/^global::/, '').replace(/\?$/, '').trim();
      }
      if (modelCore === 'dynamic') {
        view.modelUnresolved = true;
      } else if (!modelCore) {
        view.modelUnresolved = /\bModel\b/.test(text);
      } else if (!['object', 'string', 'bool', 'int', 'long', 'short', 'byte', 'sbyte', 'uint', 'ulong', 'ushort', 'char', 'nint', 'nuint', 'decimal', 'double', 'float', 'Guid', 'DateTime', 'DateTimeOffset', 'DateOnly', 'TimeOnly', 'TimeSpan', 'Uri', 'Version', 'Half', 'Int128', 'UInt128', 'dynamic',
        'System.Object', 'System.String', 'System.Boolean', 'System.Int32', 'System.Int64', 'System.Int16', 'System.Byte', 'System.SByte', 'System.UInt32', 'System.UInt64', 'System.UInt16', 'System.Char', 'System.IntPtr', 'System.UIntPtr', 'System.Decimal', 'System.Double', 'System.Single', 'System.Guid', 'System.DateTime', 'System.DateTimeOffset', 'System.DateOnly', 'System.TimeOnly', 'System.TimeSpan', 'System.Uri', 'System.Version', 'System.Half', 'System.Int128', 'System.UInt128'].includes(modelCore)) {
        const resolved=view.resolveModelType(modelCore,view.modelContext);
        const matched=resolved?[resolved]:[];
        const basesResolved = matched.length === 1 && (matched[0].bases || []).every(b => {
          const cleanBase = b.replace(/^global::/, '').split('<')[0];
          return ['object', 'System.Object', 'PageModel', 'Microsoft.AspNetCore.Mvc.RazorPages.PageModel'].includes(cleanBase) || /^I[A-Z]\w*$/.test(cleanBase) ||
            view.modelTypes.some(t => !t.syntaxErrors&&!t.preprocessorUncertain&&(t.qualifiedName === cleanBase || t.name === cleanBase || t.qualifiedName.endsWith('.' + cleanBase)));
        });
        if (!basesResolved) { view.modelUnresolved = true; view.modelTypeUnresolved = true; }
      }
      const modelFlow = modelDependencies(text);
      for (const m of text.matchAll(/(?:@|\b)do\s*\{/g)) {
        if (parsed.rawRegions.some(([a,b]) => m.index >= a && m.index < b)) continue;
        const start = text.indexOf('{', m.index), end = skipBalancedText(text, start);
        if (end < 0) continue;
        const trailing = /^\s*while\s*\(/.exec(text.slice(end));
        if (!trailing) continue;
        const open = end + trailing[0].length - 1, close = skipBalancedText(text, open);
        const mentionsModel = close < 0 || modelFlow.dependsOnModel(text.slice(open + 1, close - 1));
        view.conditionals.push({kind:'do',start:m.index,end,branches:[[start,end]],mentionsModel,modelIndependent:close>=0&&modelFlow.provenIndependent(text.slice(open+1,close-1)),isTypePattern:false});
      }
      for (const m of text.matchAll(/(?:@|\b)(if|switch|foreach|for|while)\s*\(/g)) {
        if (parsed.rawRegions.some(([a, b]) => m.index >= a && m.index < b) || parsed.elements.some(el => m.index >= el.offset && m.index < el.tagEnd)) continue;
        const openParen = text.indexOf('(', m.index);
        const closeParen = openParen >= 0 ? skipBalancedText(text, openParen) : -1;
        if (closeParen < 0) continue;
        const conditions = [text.slice(openParen + 1, closeParen - 1)];
        let cur = closeParen;
        while (cur < text.length && /\s/.test(text[cur])) cur++;
        // Unsupported single-statement Razor bodies have no proven end boundary.
        // Retain the predicate and conservatively include the remaining template.
        let endBrace = text[cur] === '{' ? skipBalancedText(text, cur) : text.length;
        if (endBrace < 0) endBrace = text.length;
        const branches = [[cur, endBrace]];
        if (m[1] === 'if') {
          while (endBrace < text.length) {
            const rest = text.slice(endBrace);
            const elseMatch = /^\s*else\b/.exec(rest);
            if (!elseMatch) break;
            let afterElse = endBrace + elseMatch[0].length;
            while (afterElse < text.length && /\s/.test(text[afterElse])) afterElse++;
            if (text.startsWith('if', afterElse) && /[\s(]/.test(text[afterElse + 2] || '')) {
              const pOpen = text.indexOf('(', afterElse + 2);
              const pClose = pOpen >= 0 ? skipBalancedText(text, pOpen) : -1;
              if (pClose < 0) break;
              conditions.push(text.slice(pOpen + 1, pClose - 1));
              afterElse = pClose;
              while (afterElse < text.length && /\s/.test(text[afterElse])) afterElse++;
            }
            if (text[afterElse] !== '{') { endBrace = text.length; branches.push([afterElse, endBrace]); break; }
            const nextEnd = skipBalancedText(text, afterElse);
            endBrace = nextEnd < 0 ? text.length : nextEnd;
            branches.push([afterElse, endBrace]);
          }
        }
        const fullCond = conditions.join(' || ');
        const mentionsModel = modelFlow.dependsOnModel(fullCond);
        const isTypePattern = /\bis\b/.test(fullCond) || m[1] === 'switch' && mentionsModel;
        const literalPredicates = conditions.every(c => /^(?:true|false)$/.test(c.trim()));
        const firstTrue = conditions.findIndex(c => c.trim() === 'true');
        const staticBranch = m[1] === 'if' && literalPredicates
          ? firstTrue >= 0 ? firstTrue : branches.length > conditions.length ? branches.length - 1 : -1
          : null;
        view.conditionals.push({ kind: m[1], start: m.index, end: endBrace, branches, mentionsModel, modelIndependent: modelFlow.provenIndependent(fullCond), isTypePattern, staticBranch });
      }
      // Inside an explicit Razor control block, the first C# statement does
      // not repeat '@'. Accept only a direct, simple foreach declaration;
      // markup before it, malformed braces and wider scopes remain unproved.
      view.razorBindings=razorForeachBindings(text,file);
    }
    for (const b of parsed.scriptBlocks) if (b.javascript) view.scripts.push(b);
    views.set(file, view);
  }
  return views;
}

function viewsForAction(views, action, actions, warnings, seen = new Set(), requestedAction = action.method.attributes.find(a=>a.name==='ActionName')?.value || action.method.name) {
  if(action.razorPage)return views.has(action.pageFile)?[views.get(action.pageFile)]:[];
  if(action.area===null){warnings.push('AREA_SCOPE_UNRESOLVED');return [];}
  const key = action.type.file + ':' + action.method.line;
  if (seen.has(key)) return [];
  seen.add(key);
  const calls = action.method.calls.filter(c => ['View','PartialView'].includes(c.name) && c.returnsResult && (!c.receiver || c.receiver === 'this'));
  const controller = action.type.name.replace(/Controller$/, '');
  const projects = [...views.sourceTexts.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const project = projects.filter(p => p === '.' || action.type.file.startsWith(p + '/')).sort((a,b) => b.length - a.length)[0];
  const result = [];
  for (const c of calls) {
    const viewNameIdx = c.argumentNames?.indexOf('viewName') ?? -1;
    const nameofMatch = /^(?:this\s*\.\s*)?(?:Partial)?View\s*\(\s*(?:viewName\s*:\s*)?nameof\s*\(\s*(?:[A-Za-z_]\w*\s*\.\s*)*([A-Za-z_]\w*)\s*\)\s*(?:,|\))/.exec(c.expression || '');
    const explicitViewArg = viewNameIdx >= 0 ? c.arguments[viewNameIdx] : c.argumentNames?.[0] === 'model' ? undefined : (c.arguments[0] ?? (nameofMatch ? nameofMatch[1] : null));
    const firstArgType = c.argumentTypes?.[0]?.replace(/\?$/, '');
    if (viewNameIdx >= 0 ? !explicitViewArg : (c.argumentNames?.[0] !== 'model' && explicitViewArg === null && (['string', 'System.String'].includes(firstArgType) || c.argumentNames?.[0] === 'viewName' || c.argumentCount > 1))) {
      warnings.push('VIEW_NAME_DYNAMIC'); continue;
    }
    if (c.argumentCount > 0 && explicitViewArg === null && !firstArgType && c.argumentNames?.[0] !== 'model') warnings.push('VIEW_ARGUMENT_TYPE_UNRESOLVED');
    // View() uses the request's action route value even through a direct call
    // to another controller method. Explicit View("name") overrides it.
    const name = explicitViewArg || requestedAction;
    if (project === undefined) { warnings.push('VIEW_PROJECT_UNRESOLVED'); continue; }
    const path = name.replace(/^~?\//, '').replace(/\.cshtml$/, '') + '.cshtml';
    const area = action.area;
    const paths = name.startsWith('/') || name.startsWith('~/') ? [posix.join(project, path)]
      : [...(area ? [posix.join(project,'Areas',area,'Views',controller,path),posix.join(project,'Areas',area,'Views/Shared',path)]
        : [posix.join(project, 'Views', controller, path)]),posix.join(project, 'Views/Shared', path)];
    const candidate = paths.map(p => views.get(posix.normalize(p))).find(Boolean);
    if (candidate) result.push(c.name==='PartialView'?{...candidate,partialResult:true}:candidate); else warnings.push('VIEW_SOURCE_UNRESOLVED');
  }
  // A direct action delegation can return another action's View().
  for (const c of action.method.calls.filter(c => c.returnsResult && (!c.receiver || c.receiver === 'this'))) {
    const targets = unique(actions.filter(a => a.type === action.type && a.method.name === c.name && a.method.parameterCount === c.argumentCount && a.verb === 'GET').map(a => a.method));
    if (targets.length > 1) warnings.push('VIEW_DELEGATION_AMBIGUOUS');
    for (const method of targets) result.push(...viewsForAction(views, actions.find(a => a.type === action.type && a.method === method), actions, warnings, seen, requestedAction));
  }
  return result.filter((v, i) => result.findIndex(x => x.file === v.file && Boolean(x.partialResult) === Boolean(v.partialResult)) === i);
}

function componentViewName(c) {
  if (c.name !== 'View' || (c.receiver && c.receiver !== 'this')) return null;
  const viewIdx = c.argumentNames?.indexOf('viewName') ?? -1;
  if (viewIdx >= 0) return c.arguments[viewIdx] || null;
  if (c.argumentCount === 0 || c.argumentNames?.[0] === 'model') return 'Default';
  if (c.argumentCount === 1 && c.arguments[0] === null && c.argumentTypes?.[0] && !['string', 'System.String', 'dynamic'].includes(c.argumentTypes[0].replace(/\?$/, ''))) return 'Default';
  return c.arguments[0] || null;
}

function renderScope(views, roots, resolveChildren = () => [], { actionData = false } = {}) {
  const rootOf = views.rootOf || createProjectRootLookup(views.sourceTexts);
  const sourceProjects = views.sourceProjects || sourceProjectClosure(views.sourceTexts);
  const reachable = new Map(), warnings = [], layoutEdges = [], childCalls=[], renderEdges=[], layoutDecisions=[];
  function visit(view, depth, stack = [], envCond = { conditional: false, kind: 'none', names: [] }, path = []) {
    if (stack.includes(view.file) || depth > 12) { warnings.push('COMPOSITION_CYCLE_OR_DEPTH'); return; }
    if (reachable.has(view.file) && reachable.get(view.file).depth <= depth) { warnings.push('COMPOSITION_REUSED'); return; }
    reachable.set(view.file, { view, depth, envCond, path });
    for(const call of resolveChildren(view)) {
      childCalls.push({...call,view});
      if(!call.proven)warnings.push('RAZOR_CHILD_ACTION_UNRESOLVED');
      for(const child of call.views){
        if(call.proven)renderEdges.push({parent:view.file,child:child.file,offset:call.at,component:false});
        visit(child,depth+1,[...stack,view.file],envCond,path);
      }
    }
    for (const reference of view.references) {
      if (reference.dynamic) { warnings.push('COMPOSITION_UNRESOLVED'); continue; }
      const project = rootOf(view.file) ?? viewProject(view.file);
      const name = reference.name.replace(/\.cshtml$/, '') + '.cshtml';
      let candidates;
      if (reference.component) {
        const folder = posix.dirname(view.file);
        const area = /^((?:.*\/)?Areas\/[^/]+)\/Views\//.exec(view.file)?.[1];
        const dependencies = views.razorProjects ? views.razorProjects(project) : new Set([project]);
        const allowedRoots = views.sourceTexts ? new Set([project, ...dependencies, ...sourceProjects(project)]) : new Set([project]);
        const vcTypes = view.componentTypes(reference.name).filter(t => {
          if (t.metadataOnly) return false;
          const tProj = rootOf(t.file) ?? viewProject(t.file);
          if (!allowedRoots.has(tProj)) return false;
          const attrName = t.attributes.find(a => a.name === 'ViewComponent' && (a.value || a.named?.Name));
          const effectiveName = (attrName ? (attrName.value || attrName.named?.Name) : (t.name.endsWith('ViewComponent') ? t.name.slice(0, -13) : t.name)).replace(/^.*\./, '');
          return effectiveName === reference.name;
        });
        let vcViewName = 'Default';
        if (vcTypes.length === 1) {
          const invokes = vcTypes[0].methods.filter(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
          const returns = invokes.length === 1 ? componentResultCalls(invokes[0]) : [];
          const vcNames = unique(returns.map(componentViewName));
          if (returns.length > 0 && vcNames.length === 1 && vcNames[0]) vcViewName = vcNames[0];
        }
        const vcFile = vcViewName.replace(/^~?\//, '').replace(/\.cshtml$/, '') + '.cshtml';
        const paths = vcViewName.startsWith('/') || vcViewName.startsWith('~/')
          ? [posix.join(project, vcFile)]
          : [posix.join(folder,'Components',reference.name,vcFile),
            ...(area?[posix.join(area,'Views/Shared/Components',reference.name,vcFile)]:[]),
            posix.join(project,'Views/Shared/Components',reference.name,vcFile),
            ...(vcViewName !== 'Default' ? [posix.join(folder, vcFile), ...razorSharedDirectories(view.file, project).map(d => posix.join(d, vcFile))] : [])];
        const candidate = paths.map(p => views.get(posix.normalize(p))).find(Boolean);
        // Preserve source RCL lookup after the application's MVC override paths.
        // Multiple external templates remain ambiguous, as before DEVAM 14.
        candidates = candidate ? [candidate] : [...dependencies].map(root=>views.get(posix.join(root,'Views/Shared/Components',reference.name,vcFile))).filter(Boolean);
      } else {
        const paths = reference.name.startsWith('/') || reference.name.startsWith('~/')
          ? [posix.join(project, name.replace(/^~?\//, ''))]
          : [posix.join(posix.dirname(view.file), name),
            ...razorSharedDirectories(view.file,project).map(d=>posix.join(d,name))];
        const candidate = paths.map(p => views.get(posix.normalize(p))).find(Boolean);
        candidates = candidate ? [candidate] : [];
      }
      // Data dispatch is proven at Invoke/InvokeAsync, before the component's
      // result template is rendered. Its missing markup cannot erase that call.
      const compiled = reference.component ? compiledComponentCandidates(views.types || [], reference.name, project) : [];
      const compiledTerminal = compiled.length === 1 && compiled[0].compiledComponent.effect === 'LOCAL_RENDER';
      if (candidates.length !== 1 && !compiledTerminal && !(actionData && reference.component && !candidates.length)) warnings.push(candidates.length ? 'COMPOSITION_AMBIGUOUS' : 'COMPOSITION_UNRESOLVED');
      const refEnv = reference.offset !== undefined ? environmentConditionAt(view, reference.offset) : { conditional: false, kind: 'none', names: [] };
      const childEnv = envCond.conditional && refEnv.conditional ? { conditional: true, kind: 'other', names: [] } : envCond.conditional ? envCond : refEnv;
      for (const candidate of candidates) { renderEdges.push({parent:view.file,child:candidate.file,offset:reference.offset,component:reference.component});visit(candidate, depth + 1, [...stack, view.file], childEnv, [...path, { view, elementIndex: reference.elementIndex, offset: reference.offset, component: reference.component, name: reference.name }]); }
    }
  }
  const layoutQueue = roots.map(view => ({ view, chain: [] }));
  const processedLayouts = new Set();
  for (const { view: root, chain } of layoutQueue) {
    if (chain.includes(root.file) || chain.length > 12) { warnings.push('LAYOUT_UNRESOLVED'); continue; }
    if (processedLayouts.has(root.file)) continue;
    processedLayouts.add(root.file);
    if (!chain.length) visit(root, 0);
    // Layout chrome is outside the clicked action's own data path (R40a').
    if (actionData) continue;
    const project = rootOf(root.file) ?? viewProject(root.file);
    const candidateFolders = [];
    let curFolder = posix.dirname(root.file);
    while (true) {
      candidateFolders.push(curFolder);
      if (curFolder === '.' || curFolder === '' || curFolder === project) break;
      const parent = posix.dirname(curFolder);
      if (parent === curFolder) break;
      curFolder = parent;
    }
    const hierarchyFolders = [...candidateFolders].reverse();
    const starts = [];
    if (!root.partialResult && !chain.length) {
      for (const folder of hierarchyFolders) {
        const startPath = folder === '.' ? '_ViewStart.cshtml' : posix.join(folder, '_ViewStart.cshtml');
        if (views.sourceTexts.has(startPath) && rootOf(startPath) === project) {
          starts.push([startPath, views.sourceTexts.get(startPath)]);
        }
      }
    }
    const layoutInfo = inspectLayout([...starts.map(([, t]) => t), root.text]);
    layoutDecisions.push({file:root.file,starts:starts.map(([file])=>file),...layoutInfo});
    let layout = null;
    if (layoutInfo.type === 'static') {
      layout = layoutInfo.name;
    } else if (layoutInfo.type === 'dynamic') {
      warnings.push('LAYOUT_DYNAMIC');
    }
    if (layout) {
      const name = layout;
      const layoutFile = name.endsWith('.cshtml') ? name : name + '.cshtml';
      let paths = [];
      if (name.startsWith('/') || name.startsWith('~/')) {
        paths = [posix.join(project, name.replace(/^~?\//, '').replace(/\.cshtml$/, '') + '.cshtml')];
      } else {
        const areaMatch = /^((?:.*\/)?Areas\/([^/]+))\/Views\/([^/]+)/.exec(root.file);
        const viewMatch = /^((?:.*\/)?Views)\/([^/]+)/.exec(root.file);
        const pageMatch = root.file.includes('/Pages/');
        if (areaMatch) {
          const areaPath = areaMatch[1];
          const controller = areaMatch[3];
          paths = [
            posix.join(areaPath, 'Views', controller, layoutFile),
            posix.join(areaPath, 'Views/Shared', layoutFile),
            posix.join(project, 'Views', controller, layoutFile),
            posix.join(project, 'Views/Shared', layoutFile),
          ];
        } else if (viewMatch) {
          const controller = viewMatch[2];
          paths = [
            posix.join(project, 'Views', controller, layoutFile),
            posix.join(project, 'Views/Shared', layoutFile),
          ];
        } else if (pageMatch) {
          const pageDirs = candidateFolders.filter(d => d.includes('/Pages') || d.endsWith('/Pages') || d === 'Pages');
          paths = [
            ...pageDirs.map(d => posix.join(d, layoutFile)),
            posix.join(project, 'Pages/Shared', layoutFile),
            posix.join(project, 'Views/Shared', layoutFile),
          ];
        } else {
          paths = [
            ...candidateFolders.map(d => d === '.' ? layoutFile : posix.join(d, layoutFile)),
            ...razorSharedDirectories(root.file, project).map(d => posix.join(d, layoutFile)),
          ];
        }
      }
      paths = unique(paths.map(posix.normalize));
      const selected = paths.map(p => views.get(p)).find(Boolean), candidates = selected && rootOf(selected.file) === project ? [selected] : [];
      if (candidates.length !== 1) warnings.push('LAYOUT_UNRESOLVED');
      for (const candidate of candidates) {
        layoutEdges.push({ root: root.file, layout: candidate.file, layoutView: candidate });
        visit(candidate, chain.length + 1);
        layoutQueue.push({ view: candidate, chain: [...chain, root.file] });
      }
    }
  }
  return { reachable: [...reachable.values()], warnings: unique(warnings), layoutEdges, childCalls, renderEdges, layoutDecisions, roots:roots.map(r=>r.file) };
}

function scriptIndex(sources, scope, ts, types, syntax, analysis = {rootOf:createProjectRootLookup(sources)}, site = 'interaction') {
  const rootOf = analysis.rootOf;
  const scripts = [];
  let unverifiedExternalScripts = false;
  for (const { view, envCond: viewEnv } of scope.reachable) for (const b of view.scripts) {
    if(!scriptActive(view,b.start,scope))continue;
    const blockEnv = environmentConditionAt(view, b.start);
    const envCond = {...(viewEnv?.conditional && blockEnv.conditional ? { conditional: true, kind: 'other', names: [] } : viewEnv?.conditional ? viewEnv : blockEnv),
      renderFile:view.file, markupStart:b.start};
    if (b.src) {
      if (externalScriptUrl(b.src.value)) {
        // The markup parser marks npm's literal @version as Razor-dynamic.
        // Only the complete bounded URL model can exempt that spelling.
        if (!knownExternalLibrary(b.src.value)) unverifiedExternalScripts = true;
        continue;
      }
      const suffix = b.src.value.replace(/^~?\//, '');
      if(suffix.split('/').includes('..')||/[?#\\]/.test(suffix))continue;
      const project = rootOf(view.file) ?? viewProject(view.file);
      const candidates = [posix.join(project, 'wwwroot', suffix), ...(suffix.startsWith('Scripts/') ? [posix.join(project, suffix)] : [])];
      const files = [...sources.keys()].filter(f => candidates.includes(f)&&rootOf(f)===project);
      if(files.length!==1)continue;
      for (const file of files) {
        const existing = scripts.find(s => !s.inlineBlock && s.file === file);
        if (existing) {
          existing.envOccurrences.push(envCond);
          if (existing.renderFile === view.file) existing.markupStart = Math.min(existing.markupStart, b.start);
        } else {
          scripts.push({ file, text: sources.get(file), baseLine: 1, renderFile:view.file, markupStart:b.start, envOccurrences: [envCond] });
        }
      }
    } else {
      const rawSlice = view.text.slice(b.start, b.end);
      const prepared=b.hasRazor?prepareRazorScript(rawSlice):{text:rawSlice};
      if(!prepared)continue;
      const position=renderPosition(scope,view.file,b.start);
      const element=view.elements.find(e=>e.tagLower==='script'&&e.tagEnd===b.start);
      const closeEnd=view.text.indexOf('>',b.end);
      const inlineMarkup=element&&closeEnd>=0&&view.text.slice(element.offset,closeEnd+1);

      if (envCond.conditional) {
        const inlineKey = view.file + ':' + rawSlice.trim().replace(/\s+/g, ' ');
        const existing = scripts.find(s => s.inlineBlock && s.inlineKey === inlineKey && s.inlineMarkup === inlineMarkup);
        if (existing) {
          existing.envOccurrences.push(envCond);
          existing.markupStart = Math.min(existing.markupStart, b.start);
          continue;
        }
        scripts.push({file:view.file,...prepared,baseLine:b.line,renderFile:view.file,markupStart:b.start,inlineBlock:true,inlineMarkup,inlineKey,envOccurrences:[envCond]});
      } else {
        // Preserve gen4's render-position and execution-attribute identity.
        if(position&&inlineMarkup&&scripts.some(s=>s.file===view.file&&s.text===prepared.text&&s.inlineMarkup===inlineMarkup&&
          JSON.stringify(renderPosition(scope,s.renderFile,s.markupStart))===JSON.stringify(position)))continue;
        scripts.push({file:view.file,...prepared,baseLine:b.line,renderFile:view.file,markupStart:b.start,inlineBlock:true,inlineMarkup,envOccurrences:[envCond]});
      }
    }
  }
  scripts.push(...includedScripts(sources,scope,types,analysis),...bundleScripts(sources,scope,types,analysis));
  // Environment coverage is checked above. Check the remaining render structure
  // independently, retaining Razor exits/deferred bodies, templates and layout
  // guards. jQuery loading/order still uses the original unconditional scope.
  const environmentStructure = {...scope, reachable:scope.reachable.map(entry=>({...entry,view:{...entry.view,
    elements:entry.view.elements.filter(e=>!(entry.view.environments||[]).some(env=>env.start===e.tagEnd))}}))};
  const syntaxOccurrences = new Map();
  for (const script of scripts) {
    script.unverifiedExternalScripts = unverifiedExternalScripts;
    // Repeated identical script blocks are distinct declarations. Preserve
    // their AST identity within a render collection and when alternative
    // collections are appended, while reusing the same instance next input.
    // External file syntax is independent of the document that includes it.
    // The occurrence ordinal keeps duplicate includes distinct in this list;
    // inline blocks additionally retain their physical source coordinates.
    const position = JSON.stringify([site, script.file, Boolean(script.inlineBlock),
      ...(script.inlineBlock ? [script.renderFile, script.markupStart, script.baseLine] : [])]);
    const ordinal = syntaxOccurrences.get(position) || 0;
    syntaxOccurrences.set(position, ordinal + 1);
    script.ast = syntax ? syntax.parse(script.file + '.js', script.text, position + ':' + ordinal) : parseSource(script.file + '.js', script.text, ts);
    const emitted = script.envOccurrences?.filter(o=>renderPosition(o.conditional?environmentStructure:scope,o.renderFile,o.markupStart)!==null);
    script.markupVerified=emitted ? emitted.length>0 : renderPosition(scope,script.renderFile,script.markupStart)!==null;
    // A branch that may not render cannot complete environment coverage.
    script.renderUnverified=isEnvironmentConditional(emitted?.length?emitted:script.envOccurrences);
  }
  scripts.jqueryLoaded = jqueryLoaded(scope,scripts);
  const loaded=new Map();
  scripts.jqueryAvailable=(consumer,domReady=consumer.jqueryDomReady||false)=>{const key=[consumer.file,consumer.renderFile,consumer.markupStart,consumer.inline,domReady].join(':');if(!loaded.has(key))loaded.set(key,jqueryLoaded(scope,scripts,consumer,domReady));return loaded.get(key);};
  return scripts;
}

// A cached receiver is a binding proof, not a name-based alias across functions.
function cachedDomReceiver(node, receiver, scripts, ts) {
  if (!ts.isIdentifier(receiver)) return null;
  let declaration = null;
  for (let parent=node.parent; parent; parent=parent.parent) {
    if (ts.isFunctionLike(parent)) break;
    if (ts.isBlock(parent)||ts.isSourceFile(parent)) {
      const declarations=parent.statements.filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations])
        .filter(d=>ts.isIdentifier(d.name)&&d.name.text===receiver.text);
      if (declarations.length) { declaration=declarations.length===1?declarations[0]:null; break; }
    }
  }
  if (!declaration?.initializer || declaration.end>=node.pos || registrationActivation(declaration,ts)!=='JQUERY_REGISTRATION_ACTIVE') return null;
  const init=declaration.initializer;
  if (!ts.isCallExpression(init)||init.arguments.length!==1||!ts.isStringLiteral(init.arguments[0])) return null;
  const jquery=ts.isIdentifier(init.expression)&&['$','jQuery'].includes(init.expression.text);
  const dom=ts.isPropertyAccessExpression(init.expression)&&init.expression.expression.getText()==='document'&&
    ['getElementById','querySelector'].includes(init.expression.name.text);
  if (!jquery&&!dom) return null;
  const selector=init.arguments[0].text;
  if (!(dom&&init.expression.name.text==='getElementById'?/^[\w\u0080-\uFFFF-]+$/:/^#[\w\u0080-\uFFFF-]+$/).test(selector)) return null;
  const builtin=jquery?init.expression.text:'document';
  let changed=false, declarations=0;
  function visit(n) {
    if(ts.isVariableDeclaration(n)&&n.name.getText()===receiver.text)declarations++;
    if (ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment ||
        (ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)) {
      const target=ts.isBinaryExpression(n)?n.left:n.operand;
      const text=target.getText();
      // A property of a returned DOM element does not mutate document itself.
      // Stop at calls: only an access chain rooted in the binding can replace it.
      let root=target;
      while(ts.isPropertyAccessExpression(root)||ts.isElementAccessExpression(root))root=root.expression;
      const rootedIn=name=>ts.isIdentifier(root)&&root.text===name;
      const globalReceiver=['window','globalThis','self'].includes(root.getText())&&
        (ts.isPropertyAccessExpression(target)&&target.name.text===receiver.text||
         ts.isElementAccessExpression(target)&&(!ts.isStringLiteral(target.argumentExpression)||target.argumentExpression.text===receiver.text));
      const localProperty=!jquery&&new RegExp('^'+esc(receiver.text)+'\\.(?:value|textContent|innerText|style\\.[A-Za-z_$][\\w$]*)$').test(text);
      if (globalReceiver||rootedIn(builtin)||!localProperty&&(text===receiver.text||text.startsWith(receiver.text+'.')||text.startsWith(receiver.text+'['))||
        !ts.isIdentifier(target)&&!ts.isPropertyAccessExpression(target)&&new RegExp('\\b'+esc(receiver.text)+'\\b').test(text)) changed=true;
    }
    if((ts.isForOfStatement(n)||ts.isForInStatement(n))&&n.initializer.getText()===receiver.text)changed=true;
    if (ts.isCallExpression(n)&&n.expression.getText()==='eval') changed=true;
    if ((ts.isVariableDeclaration(n)||ts.isParameter(n)||ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n))&&n.name?.getText()===builtin) changed=true;
    ts.forEachChild(n,visit);
  }
  for (const script of scripts) visit(script.ast);
  return changed||declarations!==1?null:{initializer:init,declaration,name:receiver.text,jquery};
}

function handlersFor(ui, interaction, scripts, ts, scope, repoDeclaredScriptFunctions = () => new Set(), syntax = createScriptSyntaxLookup(ts)) {
  const handlers = [], event = interaction === 'enter-submit' ? 'keydown' : interaction;
  const section = razorSections(ui.view).find(s => s.open < ui.e.offset && ui.e.offset < s.end);
  const anchor = renderPosition(scope, ui.view.file, section ? section.open + 1 : 0);
  // The observed UI proves its conditional presence. Its body/section anchor
  // still needs a proven layout position before binding a later DOM lookup.
  const uiPosition = renderPosition(scope, ui.view.file, ui.e.offset) ||
    (anchor && [...anchor.slice(0, -1), ui.e.offset]);
  const inline = attr(ui.e, 'on' + event);
  const inlineAttr = ui.e.attributes.find(a => a.name === 'on' + event);
  if (inline) { const prep = /@(?:\(\s*)?(?:Html\.Raw\s*\(\s*)?Url\.Action\b/.test(inline) ? (prepareRazorScript(inline) || { text: inline }) : { text: inline }; handlers.push({ file: ui.e.generated?.file || ui.view.file, text: inline, baseLine: ui.e.generated?.line || lineAt(ui.view.text, inlineAttr.valueStart), registrationLine: ui.e.generated?.line || lineAt(ui.view.text, inlineAttr.nameStart), ast: parseSource('inline.js', prep.text, ts), razorUrls: prep.razorUrls, inline: true }); }




  const string = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;
  function callbackFor(node, callback) {
    if (!callback||!ts.isIdentifier(callback)) return callback;
    const name=callback.text;
    let changed=false;
    function mutations(n) {
      if (ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment){
        const target=n.left;
        if(target.getText()===name||ts.isPropertyAccessExpression(target)&&['window','globalThis','self'].includes(target.expression.getText())&&target.name.text===name||
          ts.isElementAccessExpression(target)&&['window','globalThis','self'].includes(target.expression.getText())&&(!string(target.argumentExpression)||string(target.argumentExpression)===name))changed=true;
      }
      ts.forEachChild(n,mutations);
    }
    for (const script of scripts) mutations(script.ast);
    if (changed) return null;
    for(let parent=node.parent;parent;parent=parent.parent) {
      if(ts.isFunctionLike(parent)&&parent.parameters?.some(p=>p.name.getText()===name))return null;
      if(ts.isBlock(parent)||ts.isSourceFile(parent)) {
        const found=parent.statements.flatMap(s=>ts.isFunctionDeclaration(s)&&s.name?.text===name?[s]:ts.isVariableStatement(s)?
          [...s.declarationList.declarations].filter(d=>d.name.getText()===name).map(d=>d.end<node.pos?d.initializer:null):[]);
        if(found.length){
          // A deferred registration sees global bindings from every loaded
          // script. A declaration in this script alone cannot prove identity.
          if(ts.isSourceFile(parent)&&scripts.some(s=>s.ast!==parent&&s.ast.statements.some(statement=>
            (ts.isFunctionDeclaration(statement)||ts.isClassDeclaration(statement))&&statement.name?.text===name||
            ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(d=>d.name.getText()===name))))return null;
          return found.length===1&&found[0]&&ts.isFunctionLike(found[0])?found[0]:null;
        }
      }
    }
    return null;
  }
  function localDeclaration(node,name){
    for(let parent=node.parent;parent;parent=parent.parent){
      if(ts.isFunctionLike(parent))return null;
      if(ts.isBlock(parent)||ts.isSourceFile(parent)){
      const found=parent.statements.filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations]).filter(d=>ts.isIdentifier(d.name)&&d.name.text===name);
      if(found.length)return found.length===1&&found[0].pos<node.pos?found[0]:null;
      }
    }
    return null;
  }
  for (const script of scripts) {
    function visit(n) {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const access = n.expression, name = access.name.text, args = n.arguments;
        const receiver = access.expression;
        const cached=cachedDomReceiver(n,receiver,scripts,ts);
        const jqueryTarget=cached?.jquery?cached.initializer:receiver;
        const jqueryReceiver = ts.isCallExpression(jqueryTarget) && ts.isIdentifier(jqueryTarget.expression) && ['$', 'jQuery'].includes(jqueryTarget.expression.text);
        if (name === 'on' && jqueryReceiver && string(args[0])?.split(/\s+/).includes(event)) {
          const delegated = string(args[1]), callback = callbackFor(n,delegated === null ? args[1] : args[2]);
          const selector = delegated ?? string(jqueryTarget.arguments[0]);
          if (selector && callback && ts.isFunctionLike(callback) && callback.body && selector.split(',').some(s => matchElement(ui.view, ui.index, s.trim()))) {
            let rootVerified = delegated === null;
            if (delegated !== null) {
              const root = jqueryTarget.arguments[0];
              rootVerified = ts.isIdentifier(root) && root.text === 'document';
              const rootSelector = string(root);
              // Delegation requires a strict ancestor, not the target itself.
              // Cross-template ancestry cannot be inferred from file reachability.
              if (rootSelector && ui.view.parents) {
                let parent = ui.view.parents[ui.index];
                while (parent !== null && parent !== undefined) {
                  if (rootSelector.split(',').some(s => matchElement(ui.view, parent, s.trim()))) { rootVerified = true; break; }
                  parent = ui.view.parents[parent];
                }
              }
            }
            handlers.push({ ...script, ast: callback, registrationLine: script.baseLine + script.ast.getLineAndCharacterOfPosition(n.getStart()).line,
              cachedReceiver:cached,receiverUnverified:cached&&(script.unverifiedExternalScripts||!domReadyConsumer(script,n,ts)&&
                (!uiPosition||comparePositions(uiPosition,renderPosition(scope,script.renderFile,script.markupStart))!==-1)),
              jquery: true, jqueryDomReady:domReadyConsumer(script,n,ts), jqueryLoaded:scripts.jqueryAvailable(script,domReadyConsumer(script,n,ts)), selector, rootSelector: delegated === null ? null : string(jqueryTarget.arguments[0]), rootVerified, activation: registrationActivation(n, ts,cached?.name) });
          }
        }
        if (name === 'addEventListener' && string(args[0]) === event) {
          let target = receiver, collectionCallback=null, collectionIdentity=null;
          if (ts.isIdentifier(target)) {
            target = cached&&!cached.jquery?cached.initializer:target;
            if(ts.isIdentifier(target))for(let parent=n.parent;parent;parent=parent.parent){
              if(ts.isFunctionLike(parent)&&parent.parameters[0]?.name.getText()===target.text){
                const call=parent.parent;
                if(ts.isCallExpression(call)&&call.arguments[0]===parent&&ts.isPropertyAccessExpression(call.expression)&&call.expression.name.text==='forEach'){
                  const collection=call.expression.expression;
                  const initializer=ts.isIdentifier(collection)?localDeclaration(call,collection.text)?.initializer:collection;
                  if(initializer&&ts.isCallExpression(initializer)&&ts.isPropertyAccessExpression(initializer.expression)&&initializer.expression.expression.getText()==='document'&&initializer.expression.name.text==='querySelectorAll'){
                    target=initializer;collectionCallback=parent;collectionIdentity=ts.isIdentifier(collection)?collection.text:null;
                  }
                }
                break;
              }
            }
          }
          let selector = null;
          if (ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) && target.expression.expression.getText() === 'document') {
            const method=target.expression.name.text, value=string(target.arguments[0]);
            const uniqueSelector=selector=>scope.reachable.reduce((count,{view})=>count+view.elements.filter((_,i)=>matchElement(view,i,selector)).length,0)===1;
            if (method==='getElementById' && value && /^[\w\u0080-\uFFFF-]+$/.test(value) && uniqueSelector('#'+value)) selector='#'+value;
            if (method==='querySelector' && value && (!ts.isIdentifier(receiver)||cached) && uniqueSelector(value)) selector=value;
            if(method==='querySelectorAll'&&collectionCallback&&value)selector=value;
          }
          const callback=callbackFor(n,args[1]);
          const assignments=[];
          function assigned(node){if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken) assignments.push(node.left.getText());ts.forEachChild(node,assigned);}
          assigned(script.ast);
          let ready=false;
          for(let parent=n.parent;parent;parent=parent.parent) if(ts.isFunctionLike(parent)&&ts.isCallExpression(parent.parent)) {
            const outer=parent.parent;
            if (ts.isPropertyAccessExpression(outer.expression)&&outer.expression.name.text==='addEventListener'&&outer.expression.expression.getText()==='document'&&string(outer.arguments[0])==='DOMContentLoaded' ||
              ts.isIdentifier(outer.expression)&&['$','jQuery'].includes(outer.expression.text) || ts.isPropertyAccessExpression(outer.expression)&&outer.expression.name.text==='ready') ready=true;
          }
          if (selector && matchElement(ui.view,ui.index,selector) && callback && ts.isFunctionLike(callback) && callback.body) handlers.push({
            ...script,ast:callback,cachedReceiver:cached,registrationLine:script.baseLine+script.ast.getLineAndCharacterOfPosition(n.getStart()).line,
            vanilla:true,selector,collectionElement:collectionCallback?.parameters[0]?.name.getText(),activation:registrationActivation(n,ts,cached?.name||(ready&&ts.isIdentifier(receiver)?receiver.text:null),collectionCallback),
            receiverUnverified:script.unverifiedExternalScripts || assignments.includes(receiver.getText()) || collectionIdentity&&assignments.some(a=>a===collectionIdentity||a.startsWith(collectionIdentity+'.')) || scripts.some(s=>s.ast.statements.some(statement=>
              ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='document') ||
              ts.isFunctionDeclaration(statement)&&statement.name?.text==='document')) ||
              !ready && (!uiPosition || comparePositions(uiPosition, renderPosition(scope, script.renderFile, script.markupStart)) !== -1) });
        }
      }
    }
    for (const node of syntax.registrations(script.ast)) visit(node);
  }
  // An inline forwarding call binds the event in Razor, but its handler body
  // lives in the referenced script. Preserve both locations without reporting
  // the Razor binding as the resolved external handler implementation.
  for (const handler of handlers.filter(h => h.inline)) {
    const statements = handler.ast.statements;
    if (statements.length !== 1) continue;
    const statement = statements[0];
    const call = ts.isExpressionStatement(statement) || ts.isReturnStatement(statement) ? statement.expression : null;
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue;
    const name = call.expression.text;
    const declarations = scripts.flatMap(script => script.ast.statements
      .filter(node => ts.isFunctionDeclaration(node) && node.body && node.name?.text === name)
      .map(node => ({ script, node })));
    if (declarations.length > 1) handler.namedAmbiguous = true;
    // A forwarding call proves its body only when the declaration lives in a
    // script the page provably loads. A known platform global the application
    // never redeclares needs no page script: the attribute then already
    // contains the whole executable implementation and keeps its own proof.
    if (declarations.length === 0 && (!PLATFORM_GLOBALS.has(name) || (repoDeclaredScriptFunctions ? repoDeclaredScriptFunctions().has(name) : false))) handler.targetUnresolved = true;
    if (declarations.length !== 1) continue;
    const { script, node } = declarations[0];
    handler.targetMarkupUnverified=script.markupVerified===false;
    handler.target = { file: script.file, line: script.baseLine + script.ast.getLineAndCharacterOfPosition(node.getStart()).line, symbol: name + '(...)' };
    handler.targetSyntaxError = script.ast.parseDiagnostics.length > 0;
    handler.renderUnverified = Boolean(script.renderUnverified);
  }
  return handlers;
}

// Registration activation is distinct from matching its selector/root.
function registrationActivation(node, ts, existingReceiver = null, collectionCallback=null) {
  let status = 'JQUERY_REGISTRATION_ACTIVE';
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent)) {
      if(existingReceiver && (ts.isIdentifier(parent.expression) && parent.expression.text===existingReceiver ||
        ts.isBinaryExpression(parent.expression)&&parent.expression.operatorToken.kind===ts.SyntaxKind.ExclamationEqualsEqualsToken&&
          ts.isIdentifier(parent.expression.left)&&parent.expression.left.text===existingReceiver&&parent.expression.right.kind===ts.SyntaxKind.NullKeyword ||
        ts.isPropertyAccessExpression(parent.expression)&&parent.expression.expression.getText()===existingReceiver&&parent.expression.name.text==='length') && child===parent.thenStatement)continue;
      const condition = parent.expression.kind;
      if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(condition)) {
        const active = condition === ts.SyntaxKind.TrueKeyword ? parent.thenStatement : parent.elseStatement;
        if (child !== active) return 'JQUERY_REGISTRATION_UNREACHABLE';
      } else status = 'JQUERY_REGISTRATION_CONDITIONAL';
    } else if (ts.isFunctionLike(parent)) {
      const call = parent.parent;
      const directReady = ts.isCallExpression(call) && call.arguments[0] === parent &&
        (ts.isIdentifier(call.expression) && ['$', 'jQuery'].includes(call.expression.text) ||
         ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'ready' &&
         ts.isCallExpression(call.expression.expression) && ts.isIdentifier(call.expression.expression.expression) &&
         ['$', 'jQuery'].includes(call.expression.expression.expression.text) && call.expression.expression.arguments[0]?.getText() === 'document');
      const domReady = ts.isCallExpression(call) && call.arguments[1] === parent && ts.isPropertyAccessExpression(call.expression) &&
        call.expression.expression.getText() === 'document' && call.expression.name.text === 'addEventListener' &&
        ts.isStringLiteral(call.arguments[0]) && call.arguments[0].text === 'DOMContentLoaded';
      if (!directReady && !domReady && parent!==collectionCallback) status = 'JQUERY_REGISTRATION_ACTIVATION_UNRESOLVED';
    } else if (ts.isIterationStatement(parent, false) || ts.isClassLike(parent) || ts.isSwitchStatement(parent) || ts.isTryStatement(parent) || ts.isConditionalExpression(parent) ||
      ts.isBinaryExpression(parent) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(parent.operatorToken.kind)) {
      status = 'JQUERY_REGISTRATION_CONDITIONAL';
    }
    if ((ts.isBlock(parent) || ts.isSourceFile(parent)) && parent.statements.some(s => s.end <= child.pos && (ts.isReturnStatement(s) || ts.isThrowStatement(s)))) return 'JQUERY_REGISTRATION_UNREACHABLE';
  }
  return status;
}

const LOCAL_CALLS = new Set(['$', 'jQuery', 'data', 'val', 'text', 'html', 'toggleClass', 'hide', 'show', 'toggle', 'slideToggle', 'slideUp', 'slideDown', 'fadeOut', 'fadeIn', 'css',
  'removeClass', 'addClass', 'closest', 'each', 'toLowerCase', 'indexOf', 'stopPropagation', 'alert', 'parseFloat', 'setTimeout', 'writeText', 'preventDefault', 'modal', 'reset', 'trigger']);
function sourceCall(call, scripts, ts) {
  const callable = node => node && ts.isFunctionLike(node) && node.body;
  if (ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression)) {
    const objName = call.expression.expression.text, propName = call.expression.name.text;
    if (['$', 'jQuery', 'document', 'window', 'location', 'console', 'JSON', 'navigator', 'axios', 'Math', 'Object', 'Array', 'String', 'Number', 'Promise'].includes(objName)) return null;
    for (let scope = call.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
      if (ts.isFunctionLike(scope) && scope.parameters.some(p => ts.isIdentifier(p.name) && p.name.text === objName)) return null;
    }
    let mutated = false;
    function checkMut(n) {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        const left = n.left.getText();
        if (left === objName || left.startsWith(objName + '.') || left.startsWith(objName + '[')) mutated = true;
      }
      ts.forEachChild(n, checkMut);
    }
    for (const s of scripts) if (s.ast) checkMut(s.ast);
    if (mutated) return [];
    const objDecls = scripts.flatMap(script => (script.ast?.statements || []).flatMap(d =>
      ts.isVariableStatement(d) ? d.declarationList.declarations.filter(v => ts.isIdentifier(v.name) && v.name.text === objName).map(v => ({ script, init: v.initializer })) : []));
    if (!objDecls.length) return null;
    if (objDecls.length !== 1 || !objDecls[0].init || !ts.isObjectLiteralExpression(objDecls[0].init) || objDecls[0].script.markupVerified === false) return [];
    const props = objDecls[0].init.properties.filter(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === propName);
    if (props.length !== 1) return [];
    const prop = props[0];
    const fn = ts.isPropertyAssignment(prop) ? prop.initializer : ts.isMethodDeclaration(prop) ? prop : null;
    return callable(fn) ? [{ script: objDecls[0].script, node: fn }] : [];
  }
  if (!ts.isIdentifier(call.expression)) return null;
  const name = call.expression.text;
  function declarations(scope) {
    return (scope.statements || []).flatMap(d => ts.isFunctionDeclaration(d) && d.name?.text === name ? [d]
      : ts.isVariableStatement(d) ? d.declarationList.declarations.filter(v => ts.isIdentifier(v.name) && v.name.text === name).map(v => v.initializer) : []);
  }
  for (let scope = call.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some(p => ts.isIdentifier(p.name) && p.name.text === name)) return [];
    if (ts.isBlock(scope)) {
      const found = declarations(scope);
      if (found.length) return found.every(callable) ? found.map(node => ({ node, script: scripts.find(s => s.ast === call.getSourceFile()) })) : [];
    }
  }
  const found = scripts.flatMap(script => declarations(script.ast).map(node => ({ script, node })));
  return found.length ? found.every(({ node,script }) => callable(node)&&script.markupVerified!==false) ? found : [] : null;
}
const indexEffectParents = new WeakMap();
function effects(handler, ui, scripts, ts, interaction = 'click', captureIndex = false) {
  const endpoints = [], actions = [], unknown = [], vars = new Map(), seen = new Set();
  if (captureIndex) Object.defineProperty(endpoints, 'push', {value: function(...items) {
    for (const item of items) indexEffectParents.set(item, actions.at(-1));
    return Array.prototype.push.apply(this, items);
  }});
  // R51 yalniz-eklenen kabul ile eski yolda kabul gorup olay tetikleyen (.trigger) cagri ayni handler'da birlesirse zincir kabul edilmez.
  let r51Used = false, sawTrigger = false;
  if (handler.collectionElement && !handler.receiverUnverified) {
    let shadowed = false;
    function check(node) {
      if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
          node.name?.getText() === handler.collectionElement) shadowed = true;
      ts.forEachChild(node, check);
    }
    check(handler.ast);
    if (!shadowed) vars.set(handler.collectionElement, { dom: true, element: true });
  }
  if(handler.cachedReceiver) {
    let shadowed=false, binding=null;
    function localBinding(n) {
      if((ts.isParameter(n)||ts.isVariableDeclaration(n)||ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n))&&n.name?.getText()===handler.cachedReceiver.name)shadowed=true;
      ts.forEachChild(n,localBinding);
    }
    localBinding(handler.ast);
    for(let parent=handler.ast.parent;parent;parent=parent.parent){
      if(ts.isFunctionLike(parent)&&parent.parameters.some(p=>p.name.getText()===handler.cachedReceiver.name))break;
      if(ts.isBlock(parent)||ts.isSourceFile(parent)){
        const declarations=parent.statements.filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations])
          .filter(d=>d.name.getText()===handler.cachedReceiver.name);
        if(declarations.length){binding=declarations.length===1?declarations[0]:null;break;}
      }
    }
    if(!shadowed&&binding===handler.cachedReceiver.declaration)vars.set(handler.cachedReceiver.name,handler.cachedReceiver.jquery?{jquery:true}:{dom:true,element:true});
  }
  const stableData = new Map();
  const dataValue = (key, element = ui.e) => {
    if(!stableData.has(key))stableData.set(key,dataAttributeStable(handler.inline?[...scripts,handler]:scripts,key,ts));
    if(!stableData.get(key)){unknown.push('DATA_ATTRIBUTE_MUTATED');return undefined;}
    return attr(element,key);
  };
  const builtinMutations=new Map();
  let origin = handler, thisBound = !ts.isArrowFunction(handler.ast), localCallbackDepth=0;
  const record = (node, reason, extra = {}) => {
    const line = origin.baseLine + node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line;
    // Build symbol identity from AST names only. Never copy receiver arguments,
    // computed properties, source trivia or string literals into output.
    const name = n => ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? name(n.expression) + '.' + n.name.text
      : ts.isCallExpression(n) ? name(n.expression) + '()' : ts.isElementAccessExpression(n) ? name(n.expression) + '[' + (ts.isNumericLiteral(n.argumentExpression) ? n.argumentExpression.text : '') + ']' : 'expression';
    actions.push({ file: origin.file, line, symbol: ts.isCallExpression(node) ? name(node.expression) + '(...)' : name(node.left) + ' = ...', reason,
      ...(origin.renderUnverified ? { confidence: .65, conditionalScript: true } : {}), ...extra });
  };
  const string = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;
  const declaredLiterals = new Map();
  const disqualified = new Set();
  let currentDeclScript = null;
  function collectDecls(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const rawStr = string(node.initializer) ?? (ts.isNumericLiteral(node.initializer) ? node.initializer.text : null);
      const str = rawStr !== null ? (currentDeclScript?.razorUrls?.get(rawStr) ?? origin.razorUrls?.get(rawStr) ?? rawStr) : null;
      const varName = node.name.text;
      if (str !== null && !disqualified.has(varName) && !declaredLiterals.has(varName)) {
        declaredLiterals.set(varName, { text: str, razor: (currentDeclScript?.file || origin.file).endsWith('.cshtml'), razorFile: (currentDeclScript?.file || origin.file).endsWith('.cshtml') ? (currentDeclScript?.file || origin.file) : null });
      } else {
        disqualified.add(varName);
        declaredLiterals.delete(varName);
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(node.left)) {
      disqualified.add(node.left.text);
      declaredLiterals.delete(node.left.text);
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand)) {
      disqualified.add(node.operand.text);
      declaredLiterals.delete(node.operand.text);
    }
    ts.forEachChild(node, collectDecls);
  }
  const seenDeclAsts = new Set();
  for (const s of (handler.inline ? [...scripts, handler] : scripts)) {
    if (s.renderUnverified && s !== handler) continue;
    const ast = s.ast?.getSourceFile?.() || s.ast;
    if (ast && !seenDeclAsts.has(ast)) { seenDeclAsts.add(ast); currentDeclScript = s; collectDecls(ast); }
  }
  const handlerAstSource = handler.ast?.getSourceFile?.() || handler.ast;
  if (handlerAstSource && !seenDeclAsts.has(handlerAstSource)) { seenDeclAsts.add(handlerAstSource); currentDeclScript = handler; collectDecls(handlerAstSource); }
  for (const [k, v] of declaredLiterals) {
    vars.set(k, typeof v === 'object' && v ? v : { text: v, razor: origin.file.endsWith('.cshtml') });
  }
  const jqueryTarget = n => {
    if (!n) return false;
    if (n.kind === ts.SyntaxKind.ThisKeyword || n.getText() === 'document' && unshadowed('document', n)) return true;
    // The handler's own event parameter target is a DOM node, but not necessarily
    // the selected UI element; accept it only as a jQuery wrapping target.
    if (eventTarget(n)) return true;
    const v = value(n);
    return !!(v && (typeof v.text === 'string' && !v.text.includes('{dynamic}') || v.element || v.dom || v.jquery));
  };
  const jquery = n => n && (ts.isCallExpression(n) && (ts.isIdentifier(n.expression) && ['$', 'jQuery'].includes(n.expression.text) && sourceCall(n,handler.inline?[...scripts,handler]:scripts,ts)===null && n.arguments.length===1 && jqueryTarget(n.arguments[0]) ||
    ts.isPropertyAccessExpression(n.expression) && jquery(n.expression.expression) &&
    (['closest','find','parent','children','filter','not','addClass','removeClass','toggleClass','hide','show','toggle','slideToggle','slideUp','fadeOut','fadeIn','modal','removeAttr'].includes(n.expression.name.text)||['slideDown'].includes(n.expression.name.text)&&(n.arguments.length===0||n.arguments.length===1&&(ts.isNumericLiteral(n.arguments[0])||string(n.arguments[0])!==null||[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(n.arguments[0].kind)))||['text','val','html'].includes(n.expression.name.text)&&n.arguments.length>0||['prop','attr'].includes(n.expression.name.text)&&n.arguments.length>1||n.expression.name.text==='css'&&(n.arguments.length>1||n.arguments.length===1&&ts.isObjectLiteralExpression(n.arguments[0])))) || ts.isIdentifier(n) && vars.get(n.text)?.jquery);
  const transport = n => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
    ts.isIdentifier(n.expression.expression) && ['$', 'jQuery'].includes(n.expression.expression.text) &&
    ['ajax','get','post','getJSON'].includes(n.expression.name.text) && unshadowed(n.expression.expression.text,n);
  // Settings and prefilters can override even an explicit per-call URL/method.
  // Inspect the rendered script set, including inline handlers, once per effect scan.
  let globalAjaxSetup;
  function hasGlobalAjaxSetup() {
    if (globalAjaxSetup !== undefined) return globalAjaxSetup;
    globalAjaxSetup = false;
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) && ['$', 'jQuery'].includes(node.expression.expression.text) &&
          ['ajaxSetup', 'ajaxPrefilter', 'ajaxTransport'].includes(node.expression.name.text)) globalAjaxSetup = true;
      ts.forEachChild(node, visit);
    }
    for (const script of handler.inline ? [...scripts, handler] : scripts) visit(script.ast);
    return globalAjaxSetup;
  }
  // jQuery's JSON prefilter promotes these placeholders to JSONP/script.
  const jsonpPlaceholder = text => typeof text === 'string' && /(?:=\?(?=&|$)|\?\?)/.test(text);
  const methodOverrideKey = key => ['_method', 'x-http-method-override', 'x-http-method', 'x-method-override'].includes(key.toLowerCase());
  // Transport verbs cannot prove the server action when middleware may tunnel
  // another method. Prove the absence of override keys; never inspect values.
  function requestKeysVerified(data, headers = false) {
    if (!data) return true;
    if (ts.isParenthesizedExpression(data)) return requestKeysVerified(data.expression, headers);
    if (!headers && ts.isNewExpression(data) && ts.isIdentifier(data.expression) &&
        data.expression.text === 'URLSearchParams' && unshadowed('URLSearchParams', data) &&
        data.arguments?.length === 1 && ts.isObjectLiteralExpression(data.arguments[0]))
      return requestKeysVerified(data.arguments[0]) && data.arguments[0].properties.every(p => {
        const v = value(ts.isPropertyAssignment(p) ? p.initializer : p.name);
        return v?.primitive || typeof v?.text === 'string';
      });
    if (!headers && (ts.isNumericLiteral(data) || [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(data.kind))) return true;
    if (ts.isObjectLiteralExpression(data)) return data.properties.every(p =>
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text !== '__proto__' && !methodOverrideKey(p.name.text));
    if (!headers && ts.isCallExpression(data) && ts.isPropertyAccessExpression(data.expression) &&
        data.expression.expression.getText() === 'JSON' && data.expression.name.text === 'stringify' &&
        unshadowed('JSON', data) && data.arguments.length === 1) return requestKeysVerified(data.arguments[0]);
    const resolved = value(data);
    if (resolved?.requestKeysVerified !== undefined) return resolved.requestKeysVerified && (!headers || resolved.plainData === true);
    if (headers || typeof resolved?.text !== 'string') return false;
    const text = resolved.text.trim();
    if (/^(?:\{|\[)/.test(text)) {
      try {
        const json = JSON.parse(text);
        return json !== null && !Array.isArray(json) && typeof json === 'object' && Object.keys(json).every(key => !methodOverrideKey(key));
      } catch { return false; }
    }
    return !/[@{}]/.test(text) && [...new URLSearchParams(text).keys()].every(key => !methodOverrideKey(key));
  }
  function requestOptionsVerified(options, bodyKey) {
    if (!options) return true;
    if (!ts.isObjectLiteralExpression(options)) return false;
    return options.properties.every(p => {
      if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) ||
          !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return false;
      return !['headers', bodyKey].includes(p.name.text) ||
        requestKeysVerified(ts.isPropertyAssignment(p) ? p.initializer : p.name, p.name.text === 'headers');
    });
  }
  function queryDataVerified(data) {
    if (!data) return true;
    // GET data becomes query parameters; an unseen handler key can select a
    // different Razor Page action. Do not infer query keys from plainData alone.
    if (ts.isObjectLiteralExpression(data)) return data.properties.every(p =>
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text.toLowerCase() !== 'handler');
    const text = value(data)?.text;
    return typeof text === 'string' && !/[@{}]/.test(text) &&
      ![...new URLSearchParams(text).keys()].some(key => key.toLowerCase() === 'handler');
  }
  const jqueryForm = n => {
    if(!jquery(n)||!ts.isCallExpression(n)||!ts.isIdentifier(n.expression))return false;
    const selector=string(n.arguments[0]), rendered=ui.routeContext?.renderedViews;
    if(!selector||!rendered)return false;
    const matches=rendered.flatMap(view=>view.elements.filter((e,i)=>matchElement(view,i,selector)));
    return matches.length===1&&matches[0].tagLower==='form';
  };
  function eventTarget(n){
    const fn=handler.ast,param=fn&&ts.isFunctionLike(fn)?fn.parameters?.[0]?.name:null;
    if(origin!==handler||!param||!ts.isIdentifier(param)||!ts.isPropertyAccessExpression(n)||!['target','currentTarget'].includes(n.name.text)||!ts.isIdentifier(n.expression)||n.expression.text!==param.text)return false;
    const name=param.text;let reassigned=false;
    (function visit(x){if(ts.isBinaryExpression(x)&&x.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&x.operatorToken.kind<=ts.SyntaxKind.LastAssignment&&ts.isIdentifier(x.left)&&x.left.text===name)reassigned=true;ts.forEachChild(x,visit);})(fn.body??fn);
    if(reassigned)return false;
    const declares=s=>ts.isVariableStatement(s)&&s.declarationList.declarations.some(d=>d.name.getText()===name)||(ts.isFunctionDeclaration(s)||ts.isClassDeclaration(s))&&s.name?.text===name;
    for(let scope=n.parent;scope;scope=scope.parent){
      if(scope===fn)return true;
      if(ts.isFunctionLike(scope)&&scope.parameters?.some(p=>p.name.getText()===name))return false;
      if(ts.isBlock(scope)&&scope.statements.some(declares))return false;
    }
    return false;
  }
  function unshadowed(name,node){
    const identName = name.includes('.') ? name.split('.')[0] : name;
    const allScripts = handler.inline ? [...scripts, handler] : scripts;
    if(!builtinMutations.has(name)){
      let changed=false;
      function visit(n){
        if(ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment){
          const left=n.left.getText();
          if(left===name||left==='window.'+name||left==='globalThis.'+name||left==='self.'+name||left==='document.'+name||['JSON','FormData','URLSearchParams','$','jQuery','console','Date','XMLHttpRequest'].includes(name)&&(left.startsWith(name+'.')||left.startsWith(name+'[')))changed=true;
          if(['XMLHttpRequest','URLSearchParams'].includes(name)&&['window.','globalThis.','self.'].some(prefix=>left===prefix+name||left.startsWith(prefix+name+'.')||left.startsWith(prefix+name+'[')))changed=true;
          if(ts.isElementAccessExpression(n.left)&&['window','globalThis','self','document'].includes(n.left.expression.getText())){
            const key=string(n.left.argumentExpression);
            if(key===null||key===name)changed=true;
          }
        }
        ts.forEachChild(n,visit);
      }
      for(const script of allScripts)if(script.ast)visit(script.ast);
      builtinMutations.set(name,changed);
    }
    if(builtinMutations.get(name))return false;
    const declares=s=>ts.isVariableStatement(s)&&s.declarationList.declarations.some(d=>d.name.getText()===identName)||
      (ts.isFunctionDeclaration(s)||ts.isClassDeclaration(s))&&s.name?.text===identName||
      ts.isImportDeclaration(s)&&(s.importClause?.name?.text===identName||s.importClause?.namedBindings&&
        (ts.isNamespaceImport(s.importClause.namedBindings)?s.importClause.namedBindings.name.text===identName:s.importClause.namedBindings.elements.some(e=>e.name.text===identName)));
    for(let scope=node;scope;scope=scope.parent){
      if(ts.isFunctionLike(scope)&&scope.parameters?.some(p=>p.name.getText()===identName))return false;
      if((ts.isBlock(scope)||ts.isSourceFile(scope))&&scope.statements.some(declares))return false;
    }
    return !allScripts.some(s=>(s.ast?.statements||[]).some(declares));
  }
  function browserBuiltinKind(n){
    if(!ts.isCallExpression(n))return null;
    if(ts.isIdentifier(n.expression)){
      if(!['alert','confirm','prompt'].includes(n.expression.text)||!unshadowed(n.expression.text,n))return null;
      return n.expression.text==='alert'?'void':'input';
    }
    if(!ts.isPropertyAccessExpression(n.expression))return null;
    const method=n.expression.name.text,recv=n.expression.expression;
    if(['alert','confirm','prompt'].includes(method)&&recv.getText()==='window'&&unshadowed('window',n)&&unshadowed(method,n))return method==='alert'?'void':'input';
    if(['log','info','warn','error','debug','trace'].includes(method)){
      const isConsole=(ts.isIdentifier(recv)&&recv.text==='console'||
        ts.isPropertyAccessExpression(recv)&&recv.name.text==='console'&&recv.expression.getText()==='window'&&unshadowed('window',n))&&
        unshadowed('console',n);
      if(isConsole)return 'void';
    }
    if(method==='reload'&&n.arguments.length<=1&&n.arguments.every(a=>[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(a.kind))){
      const isLocation=(ts.isIdentifier(recv)&&recv.text==='location'||
        ts.isPropertyAccessExpression(recv)&&recv.name.text==='location'&&
        (recv.expression.getText()==='window'&&unshadowed('window',n)||recv.expression.getText()==='document'&&unshadowed('document',n)))&&
        unshadowed('location.reload',n);
      if(isLocation)return 'reload';
    }
    return null;
  }
  function safeBrowserBuiltin(n){
    return browserBuiltinKind(n)!==null&&ts.isExpressionStatement(n.parent);
  }
  function isVoidBuiltinCondition(expr){
    while(expr&&ts.isParenthesizedExpression(expr))expr=expr.expression;
    return !!expr&&ts.isCallExpression(expr)&&browserBuiltinKind(expr)==='void';
  }
  const verifiedFormSelector = (selector, method = 'querySelector') => {
    const rendered = ui.routeContext?.renderedViews?.length ? ui.routeContext.renderedViews : [ui.view];
    if (!selector || typeof selector !== 'string' || selector.includes('{')) return false;
    const matched = [];
    for (const view of rendered) {
      for (let i = 0; i < view.elements.length; i++) {
        const e = view.elements[i];
        if (method === 'getElementById') {
          if (attr(e, 'id') === selector) matched.push({ e, dynamic: false });
        } else {
          const m = matchElement(view, i, selector);
          if (m) matched.push({ e, dynamic: Boolean(m.dynamic) });
        }
      }
    }
    if (matched.length !== 1 || matched[0].dynamic || matched[0].e.tagLower !== 'form') return false;
    if (rendered.some(view => view.elements.some(e => attr(e, 'name') === 'reset' || attr(e, 'id') === 'reset'))) return false;
    return true;
  };
  function value(n) {
    if (!n) return null;
    const literal = string(n); if (literal !== null) { const rUrl = origin.razorUrls?.get(literal) ?? handler.razorUrls?.get(literal); return { text: rUrl ?? literal, razor: origin.file.endsWith('.cshtml') || !!rUrl }; }
    if (ts.isIdentifier(n)) return vars.get(n.text) ?? null;
    if (ts.isNumericLiteral(n)) return {text:n.text};
    if([ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(n.kind))return {primitive:true};
    const scalar=v=>v&&(v.primitive||typeof v.text==='string');
    if(ts.isObjectLiteralExpression(n)&&n.properties.every(p=>(ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p))&&!ts.isComputedPropertyName(p.name)&&(scalar(value(ts.isPropertyAssignment(p)?p.initializer:p.name))||value(ts.isPropertyAssignment(p)?p.initializer:p.name)?.plainData)))return {plainData:true,requestKeysVerified:requestKeysVerified(n)};
    if(ts.isArrayLiteralExpression(n)&&n.elements.every(e=>scalar(value(e))||value(e)?.plainData))return {plainData:true};
    if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='FormData'&&unshadowed('FormData',n)&&!n.arguments?.length)return {formData:true,requestKeysVerified:true};
    if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='XMLHttpRequest'&&!n.arguments?.length&&unshadowed('XMLHttpRequest',n))return {xhr:true,xhrSource:n};
    if(ts.isParenthesizedExpression(n)||ts.isAwaitExpression(n))return value(n.expression);
    if(ts.isPropertyAccessExpression(n)&&['value','innerText','textContent'].includes(n.name.text)&&value(n.expression)?.dom)return {primitive:true};
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&['parseFloat','parseInt'].includes(n.expression.text)&&unshadowed(n.expression.text,n)&&scalar(value(n.arguments[0])))return {primitive:true,numeric:true};
    if(ts.isCallExpression(n)&&browserBuiltinKind(n)==='input'&&n.arguments.every(a=>scalar(value(a))))return {primitive:true,browserInput:true};
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='fetch'&&unshadowed('fetch',n))return {promiseRequest:true,jqueryRequest:true};
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&(n.expression.text==='axios'||unshadowed('axios',n))&&n.expression.text==='axios')return {promiseRequest:true,jqueryRequest:true};
    if (ts.isCallExpression(n)) {
      if (ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText() === 'JSON' &&
          n.expression.name.text === 'stringify' && unshadowed('JSON', n) && n.arguments.length === 1)
        return { requestKeysVerified: requestKeysVerified(n.arguments[0]) };
      const decls = sourceCall(n, handler.inline ? [...scripts, handler] : scripts, ts);
      if (decls && decls.length === 1 && decls[0].node?.body && !seen.has(decls[0].node)) {
        const body = decls[0].node.body;
        const retExpr = !ts.isBlock(body) ? body : body.statements.filter(ts.isReturnStatement).length === 1 ? body.statements.find(ts.isReturnStatement).expression : null;
        if (retExpr) {
          seen.add(decls[0].node);
          const retVal = value(retExpr);
          seen.delete(decls[0].node);
          if (retVal?.promiseRequest || retVal?.jqueryRequest) return { promiseRequest: true, jqueryRequest: true };
        }
      }
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ['$', 'jQuery'].includes(n.expression.text) && jquery(n)) {
      const sel = n.arguments.length === 1 ? string(n.arguments[0]) : null;
      const rendered = ui.routeContext?.renderedViews?.length ? ui.routeContext.renderedViews : [ui.view];
      const thisForm = n.arguments.length === 1 && n.arguments[0].kind === ts.SyntaxKind.ThisKeyword && thisBound &&
        ui.e.tagLower === 'form' && !ui.e.inLoop && !rendered.some(view => view.elements.some(e => attr(e, 'name') === 'reset' || attr(e, 'id') === 'reset'));
      return { jquery: true, jqueryFormReset: Boolean((sel && verifiedFormSelector(sel, 'querySelector')) || thisForm) };
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
      const name=n.expression.name.text,receiver=n.expression.expression;
      if(transport(n))return {jqueryRequest:true,promiseRequest:true};
      if(['get','post','delete','put','patch','head','options'].includes(name.toLowerCase())&&(receiver.getText()==='axios'||unshadowed('axios',n)&&receiver.getText()==='axios'))return {promiseRequest:true,jqueryRequest:true};
      if(['done','fail','always','then','catch','finally'].includes(name)&&(value(receiver)?.jqueryRequest||value(receiver)?.promiseRequest))return {jqueryRequest:true,promiseRequest:true};
      if(['json','text'].includes(name)&&!n.arguments.length&&value(receiver)?.fetchResponseObj)return {promiseRequest:true,jqueryRequest:true};
      if(name==='serialize'&&!n.arguments.length&&jqueryForm(receiver))return {primitive:true};
      if(name==='text'&&!n.arguments.length&&jquery(receiver)||name==='toLowerCase'&&(value(receiver)?.stringValue||typeof value(receiver)?.text==='string'))return {stringValue:true};
      if(name==='val'&&!n.arguments.length&&jquery(receiver))return {primitive:true};
      if(jquery(n))return {jquery:true};
      if(name==='toFixed'&&value(receiver)?.numeric)return {primitive:true};
      if(name==='now'&&!n.arguments.length&&receiver.getText()==='Date'&&unshadowed('Date',n))return {primitive:true,numeric:true};
    }
    if(ts.isElementAccessExpression(n)&&(value(n.expression)?.jquery||jquery(n.expression))){
      const isZero=ts.isNumericLiteral(n.argumentExpression)&&n.argumentExpression.text==='0';
      return {dom:true,formReset:Boolean(isZero&&value(n.expression)?.jqueryFormReset),element:true};
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.getText()==='document'&&unshadowed('document',n)){
      const method=n.expression.name.text,selector=string(n.arguments[0]);
      const matches=selector?ui.view.elements.filter((e,i)=>method==='getElementById'?attr(e,'id')===selector:['querySelector','querySelectorAll'].includes(method)&&matchElement(ui.view,i,selector)):[];
      if(method==='querySelectorAll'&&matches.length)return {domCollection:true};
      if(matches.length===1){
        return {dom:true,formReset:['getElementById','querySelector'].includes(method)&&verifiedFormSelector(selector,method)};
      }
    }
    if (n.kind===ts.SyntaxKind.ThisKeyword && thisBound) {
      const rendered = ui.routeContext?.renderedViews?.length ? ui.routeContext.renderedViews : [ui.view];
      const thisForm = ui.e.tagLower === 'form' && !ui.e.inLoop && !rendered.some(view => view.elements.some(e => attr(e, 'name') === 'reset' || attr(e, 'id') === 'reset'));
      return {element:true,dom:true,formReset:thisForm};
    }
    if (handler.vanilla && origin===handler && ts.isPropertyAccessExpression(n) && n.name.text==='currentTarget' && n.expression.getText()===handler.ast.parameters?.[0]?.name.getText()) return {element:true};
    if ((ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n)) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text==='dataset') {
      if (value(n.expression.expression)?.element) {
        const key=ts.isPropertyAccessExpression(n)?n.name.text:value(n.argumentExpression)?.text;
        if(key===null||key===undefined)return null;
        const text=dataValue(dataAttribute(key));
        return text===undefined?null:{text,razor:ui.view.file.endsWith('.cshtml')};
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text==='getAttribute' && value(n.expression.expression)?.element) {
      const name=string(n.arguments[0]),text=name?(name.startsWith('data-')?dataValue(name):attr(ui.e,name)):undefined;
      return text===undefined?null:{text,razor:ui.view.file.endsWith('.cshtml')};
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = value(n.left),right=value(n.right); return typeof left?.text!=='string' ? left?.primitive&&scalar(right)?{primitive:true}:null : { text: left.text + (right?.text ?? '{dynamic}'), razor: (typeof right?.text==='string' || left.razor && left.text.includes('?')) && (left.razor || right?.razor), razorFile: left.razorFile || right?.razorFile };
    }
    if(ts.isBinaryExpression(n)&&[ts.SyntaxKind.BarBarToken,ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)){
      const left=value(n.left),right=value(n.right);
      if(typeof left?.text==='string'&&left.text.length>0&&!left.text.includes('@')&&!left.text.includes('{')&&(n.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken||!['0','false','null','undefined','NaN'].includes(left.text)))return left;
      if(left?.primitive&&right)return {primitive:true,numeric:left.numeric&&right.numeric||left.numeric&&/^\d+(?:\.\d+)?$/.test(right.text||'')};
    }
    if(ts.isBinaryExpression(n)&&[ts.SyntaxKind.AsteriskToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.SlashToken,ts.SyntaxKind.PercentToken].includes(n.operatorToken.kind)){
      const left=value(n.left),right=value(n.right);if(scalar(left)&&scalar(right))return {primitive:true,numeric:true};
    }
    if(ts.isTemplateExpression(n)) {
      let text=n.head.text,razor=false,razorFile=null;
      for(const span of n.templateSpans){const part=value(span.expression);text+=(part?.text??'{dynamic}')+span.literal.text;razor ||= !!part?.razor;razorFile ||= part?.razorFile;}
      return {text,razor:razor&&!text.includes('{dynamic}'),razorFile};
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['data','attr'].includes(n.expression.name.text) && n.arguments.length===1) {
      const receiver = n.expression.expression;
      if (ts.isCallExpression(receiver) && jquery(receiver) && typeof string(receiver.arguments[0]) === 'string') {
        const selector = string(receiver.arguments[0]);
        const rendered = ui.routeContext?.renderedViews?.length ? ui.routeContext.renderedViews : [ui.view];
        const matches = rendered.flatMap(view => view.elements.filter((e, i) => matchElement(view, i, selector)));
        const name = string(n.arguments[0]), key = name && (n.expression.name.text === 'data' ? dataAttribute(name) : name);
        if (key?.startsWith('data-')) {
          const attribute = matches.length === 1 ? matches[0].attributes?.find(a => a.name === key) : null;
          const text = matches.length === 1 && !matches[0].inLoop && !attribute?.dynamic && !/[@{}]/.test(attribute?.value || '') ? dataValue(key, matches[0]) : undefined;
          return text === undefined ? null : { text, razor: false, dataAttributeSource: {
            file: rendered.find(view => view.elements.includes(matches[0])).file,
            line: matches[0].line, attribute: key
          } };
        }
      }
      if (ts.isCallExpression(receiver) && jquery(receiver) && value(receiver.arguments[0])?.element) {
        const name = string(n.arguments[0]), key=name&&(n.expression.name.text==='data'?dataAttribute(name):name);
        const text = key?.startsWith('data-') ? dataValue(key) : undefined;
        return text === undefined ? null : { text, razor: ui.view.file.endsWith('.cshtml') };
      }
    }
    return null;
  }
  function add(verb, destination, callInfo = {}) {
    if (callInfo.credentials === null) unknown.push('HTTP_CREDENTIALS_UNVERIFIED');
    if ('headerNames' in callInfo) callInfo.customHeaders ||= callInfo.headerNames === null || callInfo.headerNames.length > 0;
    const route = destination?.text;
    // K14: an unknown path component cannot select even a low-confidence API.
    // Razor/typed route parameters retain their independently checked recipes.
    if (!route || route.split(/[?#]/)[0].includes('{dynamic}') && !destination.razor) {
      unknown.push('HTTP_DYNAMIC');
      return;
    }
    if(route?.startsWith('@')&&!destination.razor){unknown.push('RAZOR_SCRIPT_CONTEXT_UNVERIFIED');return;}
    const helperFile = destination?.razorFile || (origin.file.endsWith('.cshtml') ? origin.file : ui.view.file);
    const helperUi=helperFile.endsWith('.cshtml')?{...ui,view:{...ui.view,file:helperFile,text:ui.routeContext.sources.get(helperFile)}}:ui;
    const [routeBase, ...routeQuery] = (route || '').split('?');
    const helper=urlActionEndpoint(route,verb,helperUi,ui.routeContext.actions,ui.routeContext.sources,ui.routeContext.ambient) || (routeQuery.length ? urlActionEndpoint(routeBase,verb,helperUi,ui.routeContext.actions,ui.routeContext.sources,ui.routeContext.ambient) : null);
    if (helper && routeQuery.length && helper.route && !urlActionEndpoint(route,verb,helperUi,ui.routeContext.actions,ui.routeContext.sources,ui.routeContext.ambient)) { helper.route += (helper.route.includes('?') ? '&' : '?') + routeQuery.join('?'); helper.queryOnlyDynamic = routeQuery.join('?').includes('{') && !helper.route.split(/[?#]/)[0].includes('{'); } //cov8-helper

    if(helper){if(!helper.route)unknown.push(helper.reason);else endpoints.push(helper);return;}
    if (!route) { unknown.push('DYNAMIC_DESTINATION_UNRESOLVED'); return; }

    const isAbsolute = /^https?:\/\//i.test(route);
    if (isAbsolute) {
      const m = /^(https?:\/\/[^\/?#]+)(?:\/([^?#]*))?(?:[?#].*)?$/i.exec(route);
      if (!m || m[1].includes('{')) {
        unknown.push('DYNAMIC_DESTINATION_UNRESOLVED');
        return;
      }
      const originStr = m[1];
      const pathStr = '/' + (m[2] || '');
      const originRes = resolveOriginProject(ui.routeContext.sources, originStr);
      const normalized = razorPattern(pathStr);
      const dynamic = normalized.split(/[?#]/)[0].includes('{');

      if (originRes.matchingProjects.length === 1 && !originRes.ambiguous) {
        const targetProj = originRes.matchingProjects[0];
        const webProj = ui.routeContext?.ambient?.project ?? (ui.view?.file ? projectRoot(ui.routeContext.sources, ui.view.file) : null);
        const webOrigins = getWebProjectOrigins(ui.routeContext.sources, webProj);
        const cors = checkTargetProjectCors(ui.routeContext.sources, targetProj, webOrigins, { verb, ...callInfo });
        endpoints.push({
          verb,
          route: normalized,
          dynamic,
          razorSegments: destination.razor && razorSegments(pathStr),
          rawRoute: destination.razor ? pathStr : null,
          origin: originRes.parsedOrigin.key,
          targetProject: targetProj,
          corsAllowed: cors.allowed,
          corsBlocked: cors.blocked,
          corsReason: cors.reason,
          corsRequest: { verb, ...callInfo, webProject:webProj, targetOrigin: originRes.parsedOrigin.browserKey },
          webOrigins,
          reason: 'HTTP_CALL_EXPRESSION',
          queryOnlyDynamic: normalized.includes('{') && !normalized.split(/[?#]/)[0].includes('{')
        });
        return;
      } else if (originRes.ambiguous) {
        endpoints.push({
          verb,
          route: normalized,
          dynamic,
          rawRoute: route,
          origin: originRes.parsedOrigin.key,
          ambiguousOrigin: true,
          candidateProjects: [...originRes.matchingProjects, ...(originRes.ambiguousProjects || [])],
          reason: 'HTTP_CALL_EXPRESSION',
          queryOnlyDynamic: normalized.includes('{') && !normalized.split(/[?#]/)[0].includes('{')
        });
        return;
      } else {
        endpoints.push({
          verb,
          route: normalized,
          dynamic,
          rawRoute: route,
          origin: originRes.parsedOrigin ? originRes.parsedOrigin.key : originStr,
          external: true,
          reason: 'HTTP_CALL_EXPRESSION',
          queryOnlyDynamic: normalized.includes('{') && !normalized.split(/[?#]/)[0].includes('{')
        });
        return;
      }
    }

    if (!/^\/(?!\/)/.test(route)) { unknown.push('DYNAMIC_DESTINATION_UNRESOLVED'); return; }
    const normalized = razorPattern(route);
    endpoints.push({ verb, route: normalized, dynamic: normalized.split(/[?#]/)[0].includes('{'),
      ...(destination.dataAttributeSource ? { dataAttributeSource: destination.dataAttributeSource } : {}),
      razorSegments: destination.razor && razorSegments(route), rawRoute: destination.razor ? route : null,
      queryOnlyDynamic: normalized.includes('{') && !normalized.split(/[?#]/)[0].includes('{') });
  }
  function corsHeaderNames(options) {
    if (!options) return [];
    if (!ts.isObjectLiteralExpression(options)) return null;
    const keys = options.properties.map(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null);
    if (keys.includes(null) || new Set(keys).size !== keys.length) return null;
    const prop = options.properties.find(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'headers');
    if (!prop) return [];
    const propInit = ts.isPropertyAssignment(prop) ? prop.initializer : null;
    if (!propInit || !ts.isObjectLiteralExpression(propInit)) return null;
    const names = [];
    for (const header of propInit.properties) {
      if (!ts.isPropertyAssignment(header) || !(ts.isIdentifier(header.name) || ts.isStringLiteral(header.name))) return null;
      const name = header.name.text.toLowerCase();
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) return null;
      if (!corsHeaderSafelisted(name, string(header.initializer))) names.push(name);
    }
    return [...new Set(names)];
  }
  function requestCredentials(options, transport = 'fetch') {
    if (!options) return 'same-origin';
    if (!ts.isObjectLiteralExpression(options)) return null;
    const properties = options.properties;
    const keys = properties.map(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null);
    if (keys.includes(null) || new Set(keys).size !== keys.length) return null;
    const property = name => {
      const p = properties.find((_, index) => keys[index] === name);
      return p ? (ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null) : undefined;
    };
    const booleanMode = node => !node || node.kind === ts.SyntaxKind.FalseKeyword ? 'same-origin' : node.kind === ts.SyntaxKind.TrueKeyword ? 'include' : null;
    if (transport === 'jquery') {
      const fields = property('xhrFields');
      if (!fields) return 'same-origin';
      if (!ts.isObjectLiteralExpression(fields) || fields.properties.length !== 1) return null;
      const field = fields.properties[0];
      if (!ts.isPropertyAssignment(field) || !(ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)) || field.name.text !== 'withCredentials') return null;
      return booleanMode(field.initializer);
    }
    if (transport === 'axios') return booleanMode(property('withCredentials'));
    const credentials = property('credentials');
    if (!credentials) return 'same-origin';
    const mode = string(credentials);
    return ['include', 'omit', 'same-origin'].includes(mode) ? mode : null;
  }
  function xhrRequestInfo(receiver) {
    // Keep the existing conservative XHR effect checks; carry CORS facts from
    // this source-bound instance rather than treating open() as credential-free.
    const info = { credentials: 'same-origin', hasJson: false, customHeaders: false, headerNames: [] };
    const instance = value(receiver);
    if (!instance?.xhr) return { ...info, credentials: null, customHeaders: true, headerNames: null };
    function visit(node) {
      if (ts.isFunctionLike(node) && node !== handler.ast) return;
      if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && value(node.left.expression) === instance && node.left.name.text === 'withCredentials') {
        info.credentials = node.right.kind === ts.SyntaxKind.FalseKeyword ? 'same-origin' : node.right.kind === ts.SyntaxKind.TrueKeyword ? 'include' : null;
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && value(node.expression.expression) === instance && node.expression.name.text === 'setRequestHeader') {
        const name = string(node.arguments[0])?.toLowerCase(), safe = name && corsHeaderSafelisted(name, string(node.arguments[1]));
        if (!safe) {
          if (name === 'content-type') info.hasJson = true;
          else info.customHeaders = true;
          if (name && info.headerNames) info.headerNames.push(name); else info.headerNames = null;
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(handler.ast);
    return info;
  }
  function modeledXhrReceiver(receiver) {
    if (!receiver || !ts.isIdentifier(receiver) || !value(receiver)?.xhrSource || origin !== handler) return false;
    const body = ts.isSourceFile(handler.ast) ? handler.ast : handler.ast.body, statements = body?.statements;
    if (!statements || statements.length < 3 || !ts.isVariableStatement(statements[0])) return false;
    const declarations = statements[0].declarationList.declarations;
    if (declarations.length !== 1 || declarations[0].name.getText() !== receiver.text || declarations[0].initializer !== value(receiver).xhrSource) return false;
    let opened = false, sent = false;
    for (const [index, statement] of [...statements].entries()) {
      if (!index) continue;
      if (!ts.isExpressionStatement(statement)) return false;
      const expression = statement.expression;
      if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(expression.left) && expression.left.expression.getText() === receiver.text && expression.left.name.text === 'withCredentials' && opened && !sent &&
          [ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(expression.right.kind)) continue;
      if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression) || expression.expression.expression.getText() !== receiver.text) return false;
      const name = expression.expression.name.text;
      if (name === 'open' && !opened && index === 1 && expression.arguments.length === 2 && ['GET','POST','PUT','DELETE','PATCH','HEAD','OPTIONS'].includes(string(expression.arguments[0])?.toUpperCase()) && string(expression.arguments[1]) !== null) opened = true;
      else if (name === 'setRequestHeader' && opened && !sent && expression.arguments.length === 2 && expression.arguments.every(a=>string(a)!==null)) continue;
      else if (name === 'send' && opened && !sent && !expression.arguments.length && index === statements.length - 1) sent = true;
      else return false;
    }
    return sent;
  }
  const unwrapParens = expr => {
    while (expr && ts.isParenthesizedExpression(expr)) expr = expr.expression;
    return expr;
  };
  function isConfirmLiteralArg(expr) {
    expr = unwrapParens(expr);
    if (!expr) return false;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) || ts.isNumericLiteral(expr)) return true;
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return isConfirmLiteralArg(expr.left) && isConfirmLiteralArg(expr.right);
    }
    if (ts.isTemplateExpression(expr)) {
      return expr.templateSpans.every(span => isConfirmLiteralArg(span.expression));
    }
    return false;
  }
  function isLocalConfirmCall(call) {
    call = unwrapParens(call);
    if (!call || !ts.isCallExpression(call) || call.arguments.length !== 1 || !isConfirmLiteralArg(call.arguments[0])) return false;
    if (sourceCall(call, handler.inline ? [...scripts, handler] : scripts, ts) !== null) return false;
    if (ts.isIdentifier(call.expression)) {
      return call.expression.text === 'confirm' && unshadowed('confirm', call);
    }
    if (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'confirm' &&
        ts.isIdentifier(call.expression.expression) && call.expression.expression.text === 'window') {
      return unshadowed('window', call) && unshadowed('confirm', call);
    }
    return false;
  }
  function findSingleConfirmMainFlow(rootNode) {
    if (!['click', 'submit', 'enter-submit'].includes(interaction)) return null;
    const bodyNode = ts.isFunctionLike(rootNode) ? rootNode.body : rootNode;
    if (!bodyNode || !(ts.isBlock(bodyNode) || ts.isSourceFile(bodyNode))) return null;
    let confirmCalls = 0, otherInputBuiltins = 0;
    function countBuiltins(node) {
      if (ts.isCallExpression(node)) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : null;
        if (callee === 'confirm') confirmCalls++;
        else if (callee === 'prompt' || browserBuiltinKind(node) === 'input') otherInputBuiltins++;
      }
      ts.forEachChild(node, countBuiltins);
    }
    countBuiltins(bodyNode);
    if (confirmCalls !== 1 || otherInputBuiltins > 0) return null;
    const ifStmts = [];
    let otherBranching = false;
    function checkControlFlow(node) {
      if (node !== bodyNode && ts.isFunctionLike(node)) return;
      if (ts.isIfStatement(node)) ifStmts.push(node);
      else if (ts.isSwitchStatement(node) || ts.isConditionalExpression(node) ||
               ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) ||
               ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isTryStatement(node)) {
        otherBranching = true;
      } else if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
        if (ts.isExpressionStatement(node.parent)) otherBranching = true;
      }
      ts.forEachChild(node, checkControlFlow);
    }
    checkControlFlow(bodyNode);
    if (otherBranching || ifStmts.length !== 1) return null;
    const ifStmt = ifStmts[0];
    if (ifStmt.parent !== bodyNode || ifStmt.elseStatement) return null;
    const cond = unwrapParens(ifStmt.expression);
    if (isLocalConfirmCall(cond)) {
      return { kind: 'then', ifStmt };
    }
    if (ts.isPrefixUnaryExpression(cond) && cond.operator === ts.SyntaxKind.ExclamationToken && isLocalConfirmCall(cond.operand)) {
      const isReturn = s => ts.isReturnStatement(s) && (!s.expression || s.expression.kind === ts.SyntaxKind.FalseKeyword);
      const earlyReturn = isReturn(ifStmt.thenStatement) || (ts.isBlock(ifStmt.thenStatement) && ifStmt.thenStatement.statements.length === 1 && isReturn(ifStmt.thenStatement.statements[0]));
      if (earlyReturn) return { kind: 'early-return', ifStmt };
    }
    return null;
  }
  // R19b: one prompt binding and one direct acceptance guard. Keep every
  // other branch, binding mutation and destination choice on the old path.
  function findSinglePromptMainFlow(rootNode) {
    if (!['click', 'submit', 'enter-submit'].includes(interaction)) return null;
    const body = ts.isFunctionLike(rootNode) ? rootNode.body : rootNode;
    if (!body || !(ts.isBlock(body) || ts.isSourceFile(body))) return null;
    const prompts = [], guards = [];
    let branching = false;
    function collect(node) {
      if (node !== body && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && browserBuiltinKind(node) === 'input') prompts.push(node);
      if (ts.isIfStatement(node)) guards.push(node);
      if (ts.isSwitchStatement(node) || ts.isConditionalExpression(node) || ts.isIterationStatement(node, false) ||
          ts.isTryStatement(node) || ts.isReturnStatement(node) || ts.isThrowStatement(node)) branching = true;
      ts.forEachChild(node, collect);
    }
    collect(body);
    if (branching || prompts.length !== 1 || guards.length !== 1) return null;
    const call = prompts[0], declaration = call.parent, guard = guards[0];
    const name = ts.isIdentifier(call.expression) ? call.expression.text : call.expression.name?.text;
    if (name !== 'prompt' || !ts.isVariableDeclaration(declaration) || declaration.initializer !== call ||
        !ts.isIdentifier(declaration.name) || declaration.parent.parent.parent !== body ||
        guard.parent !== body || guard.elseStatement || declaration.end >= guard.pos ||
        sourceCall(call, handler.inline ? [...scripts, handler] : scripts, ts) !== null ||
        !call.arguments.every(isConfirmLiteralArg)) return null;
    const binding = declaration.name.text, condition = unwrapParens(guard.expression);
    const same = node => ts.isIdentifier(unwrapParens(node)) && unwrapParens(node).text === binding;
    const direct = same(condition) || ts.isBinaryExpression(condition) && (
      condition.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && same(condition.left) && condition.right.kind === ts.SyntaxKind.NullKeyword ||
      condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && same(condition.left) &&
      ts.isCallExpression(condition.right) && !condition.right.arguments.length &&
      ts.isPropertyAccessExpression(condition.right.expression) && condition.right.expression.name.text === 'trim' && same(condition.right.expression.expression));
    if (!direct) return null;
    let mutated = false;
    function containsBinding(node) {
      return same(node) || Boolean(ts.forEachChild(node, child => containsBinding(child) || undefined));
    }
    function checkBinding(node) {
      if (ts.isVariableDeclaration(node) && node !== declaration && containsBinding(node.name) ||
          ts.isParameter(node) && containsBinding(node.name) ||
          ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && containsBinding(node.left) ||
          (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator) && same(node.operand)) mutated = true;
      ts.forEachChild(node, checkBinding);
    }
    checkBinding(body);
    return mutated ? null : { call, guard };
  }
  let effectiveRoot = handler.ast;
  if (handler.inline && handler.target && handler.ast.statements?.length === 1) {
    const stmt = handler.ast.statements[0];
    const call = ts.isExpressionStatement(stmt) || ts.isReturnStatement(stmt) ? stmt.expression : null;
    const decls = call && ts.isCallExpression(call) ? sourceCall(call, [...scripts, handler], ts) : null;
    if (decls?.length === 1 && decls[0].node?.body) effectiveRoot = decls[0].node;
  }
  const confirmFlow = findSingleConfirmMainFlow(effectiveRoot);
  const promptFlow = findSinglePromptMainFlow(effectiveRoot);
  let promptBranch = null;
  let confirmFlowMatched = false, confirmFlowValid = false;
  let builtinReturnUsed = false;
  // R38: local setters need a literal, unique rendered target. This proves a
  // local effect only; transport calls in the same handler are still scanned.
  function localElement(node) {
    if (!node || !ts.isCallExpression(node) || node.arguments.length !== 1) return null;
    let selector = string(node.arguments[0]);
    if (selector === null) return null;
    if (ts.isIdentifier(node.expression) && ['$', 'jQuery'].includes(node.expression.text) &&
        unshadowed(node.expression.text, node) && sourceCall(node, handler.inline ? [...scripts, handler] : scripts, ts) === null) {
      // The same selector rules as event binding; dynamic values are excluded.
    } else if (ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText() === 'document' &&
        unshadowed('document', node) && ['getElementById', 'querySelector'].includes(node.expression.name.text)) {
      if (node.expression.name.text === 'getElementById') {
        if (!/^[\w\u0080-\uFFFF-]+$/.test(selector)) return null;
        selector = '#' + selector;
      }
    } else return null;
    const rendered = ui.routeContext?.renderedViews?.length ? ui.routeContext.renderedViews : [ui.view];
    const matches = rendered.flatMap(view => view.elements.flatMap((e, i) => {
      const match = matchElement(view, i, selector);
      return match ? [{ e, dynamic: match.dynamic, view }] : [];
    }));
    return matches.length === 1 && !matches[0].dynamic && !matches[0].e.inLoop &&
      renderPosition(ui.routeContext.renderedScope, matches[0].view.file, matches[0].e.offset) !== null ? matches[0].e : null;
  }
  const safeLocalAttrName = name => typeof name === 'string' &&
    /^(?!on)[A-Za-z_][\w:-]*$/i.test(name) &&
    !/^(?:href|src|srcdoc|action|formaction|location|data|poster|ping|manifest|codebase)$/i.test(name);
  const scalarLocalLiteral = node => Boolean(node && (string(node) !== null || ts.isNumericLiteral(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)));
  const LEGACY_JQ_NAMES = ['hide', 'show', 'toggle', 'slideToggle', 'slideUp', 'fadeOut', 'fadeIn', 'css', 'removeClass', 'addClass', 'toggleClass', 'html', 'val', 'text', 'data', 'closest', 'modal'];
  // Eski (b917c5a8) yerel etki yolu: R51 bu yolun kabul ettigi hicbir ifadeyi reddedemez.
  const legacyCallUnresolved = (name, n) => name === 'slideDown' || !LOCAL_CALLS.has(name) || ts.isIdentifier(n.expression) && !['$', 'jQuery', 'parseFloat', 'setTimeout'].includes(name) ||
    ['$', 'jQuery'].includes(name) && ts.isIdentifier(n.expression) && !jquery(n) ||
    LEGACY_JQ_NAMES.includes(name) && (!ts.isPropertyAccessExpression(n.expression) || !jquery(n.expression.expression) && name !== 'data');
  // R51 yalniz eski yolun cozumleyemedigi ifadeler icin ek kisit/izin uygular.
  const R51_NAMES = ['prop', 'attr', 'removeAttr', 'val', 'text', 'html', 'addClass', 'removeClass', 'toggleClass', 'show', 'hide', 'toggle', 'fadeIn', 'fadeOut', 'slideUp', 'slideDown', 'slideToggle', 'css'];
  const r51Extra = (name, n) => {
    if (!R51_NAMES.includes(name) || !ts.isPropertyAccessExpression(n.expression) || !ts.isCallExpression(n.expression.expression)) return false;
    const recv = n.expression.expression;
    if (!ts.isIdentifier(recv.expression) || !['$', 'jQuery'].includes(recv.expression.text) || recv.arguments.length !== 1) return false;
    const a = recv.arguments[0];
    return ts.isBinaryExpression(a) || ts.isTemplateExpression(a) || ts.isIdentifier(a) && !value(a)?.element && !value(a)?.dom && !value(a)?.jquery;
  };
  const r51CallUnresolved = (name, n) => !LOCAL_CALLS.has(name) || name === 'trigger' || ts.isIdentifier(n.expression) && !['$', 'jQuery', 'parseFloat', 'setTimeout'].includes(name) ||
    ['$', 'jQuery'].includes(name) && ts.isIdentifier(n.expression) && !jquery(n) ||
    [...LEGACY_JQ_NAMES, 'slideDown'].includes(name) && (!ts.isPropertyAccessExpression(n.expression) || !jquery(n.expression.expression) && name !== 'data') ||
    ['hide', 'show', 'toggle', 'slideToggle', 'slideUp', 'slideDown', 'fadeOut', 'fadeIn'].includes(name) && !(n.arguments.length === 0 || n.arguments.length === 1 && scalarLocalLiteral(n.arguments[0])) ||
    name === 'html' && n.arguments.length > 0 && (n.arguments.length !== 1 || !pureLocalValue(n.arguments[0]));
  function localJqueryTarget(node) {
    if (!node || !ts.isCallExpression(node) || !scripts.jqueryAvailable(origin)) return false;
    if (ts.isIdentifier(node.expression) && ['$', 'jQuery'].includes(node.expression.text) &&
        unshadowed(node.expression.text, node) &&
        sourceCall(node, handler.inline ? [...scripts, handler] : scripts, ts) === null &&
        node.arguments.length === 1) {
      const arg = node.arguments[0];
      if (localElement(node)) return true;
      if (arg.kind === ts.SyntaxKind.ThisKeyword) {
        return Boolean(thisBound && !ui.dynamic && !ui.e.inLoop &&
          renderPosition(ui.routeContext.renderedScope, ui.view.file, ui.e.offset) !== null);
      }
      const sel = string(arg)?.trim()?.toLowerCase();
      if (sel === 'body' || sel === 'html') {
        const rendered = ui.routeContext?.renderedViews?.length ? ui.routeContext.renderedViews : [ui.view];
        const matches = rendered.flatMap(view => view.elements.filter((e, i) => matchElement(view, i, sel)));
        return matches.length === 0;
      }
      return false;
    }
    return ts.isPropertyAccessExpression(node.expression) && localJqueryTarget(node.expression.expression) && localSetter(node);
  }
  function localGetter(node) {
    if (!node || !ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
    const name = node.expression.name.text, receiver = node.expression.expression;
    if (!localJqueryTarget(receiver)) return false;
    if (['prop', 'attr'].includes(name)) return node.arguments.length === 1 && safeLocalAttrName(string(node.arguments[0]));
    if (['text', 'html', 'val'].includes(name)) return node.arguments.length === 0;
    if (name === 'css') return node.arguments.length === 1 && /^[A-Za-z-][\w-]*$/.test(string(node.arguments[0]) || '');
    if (['hasClass', 'is'].includes(name)) return node.arguments.length === 1 && string(node.arguments[0]) !== null;
    return false;
  }
  function pureLocalValue(node, parameters = new Set()) {
    if (!node) return false;
    if (ts.isParenthesizedExpression(node)) return pureLocalValue(node.expression, parameters);
    if (ts.isIdentifier(node)) return parameters.has(node.text);
    if (string(node) !== null || ts.isNumericLiteral(node) ||
        [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
    if (ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.ExclamationToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(node.operator)) return pureLocalValue(node.operand, parameters);
    if (localGetter(node)) return true;
    if (ts.isBinaryExpression(node) && [
      ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken
    ].includes(node.operatorToken.kind)) {
      return (pureLocalValue(node.left, parameters) && scalarLocalLiteral(node.right)) ||
             (scalarLocalLiteral(node.left) && pureLocalValue(node.right, parameters));
    }
    if (ts.isConditionalExpression(node)) {
      return pureLocalValue(node.condition, parameters) && scalarLocalLiteral(node.whenTrue) && scalarLocalLiteral(node.whenFalse);
    }
    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
      if (node.modifiers?.length || node.asteriskToken || node.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false;
      const body = ts.isBlock(node.body) ? node.body.statements.length === 1 && ts.isReturnStatement(node.body.statements[0]) && node.body.statements[0].expression : node.body;
      return pureLocalValue(body, new Set(node.parameters.map(p => p.name.text)));
    }
    return false;
  }
  function localSetter(node) {
    if (!ts.isPropertyAccessExpression(node.expression)) return false;
    const name = node.expression.name.text, receiver = node.expression.expression;
    const target = localElement(receiver);
    const jqueryReceiver = ts.isCallExpression(receiver) && ts.isIdentifier(receiver.expression) && ['$', 'jQuery'].includes(receiver.expression.text);




    if (localJqueryTarget(receiver)) {

      if (['prop', 'attr'].includes(name)) return node.arguments.length === 2 &&
        safeLocalAttrName(string(node.arguments[0])) && pureLocalValue(node.arguments[1]);
      if (name === 'removeAttr') return node.arguments.length === 1 && safeLocalAttrName(string(node.arguments[0]));
      if (['addClass', 'removeClass'].includes(name)) return node.arguments.length === 1 && string(node.arguments[0]) !== null;
      if (name === 'toggleClass') return (node.arguments.length === 1 || node.arguments.length === 2 && pureLocalValue(node.arguments[1])) &&
        string(node.arguments[0]) !== null;
      if (['show', 'hide', 'toggle', 'fadeIn', 'fadeOut', 'slideUp', 'slideDown', 'slideToggle'].includes(name)) {
        return node.arguments.length === 0 || node.arguments.length === 1 && (ts.isNumericLiteral(node.arguments[0]) || string(node.arguments[0]) !== null);
      }
      if (name === 'css') {
        if (node.arguments.length === 2) {
          const prop = string(node.arguments[0]), val = string(node.arguments[1]);
          return /^[A-Za-z-][\w-]*$/.test(prop || '') &&
            (ts.isNumericLiteral(node.arguments[1]) || val !== null && !/url\s*\(|expression\s*\(|javascript:/i.test(val));
        }
        if (node.arguments.length === 1 && ts.isObjectLiteralExpression(node.arguments[0]) && node.arguments[0].properties.length > 0) {
          return node.arguments[0].properties.every(p => ts.isPropertyAssignment(p) &&
            (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && /^[A-Za-z-][\w-]*$/.test(p.name.text) &&
            (ts.isNumericLiteral(p.initializer) || string(p.initializer) !== null && !/url\s*\(|expression\s*\(|javascript:/i.test(string(p.initializer))));
        }
        return false;
      }
      if (['val', 'text'].includes(name)) return node.arguments.length === 1 && pureLocalValue(node.arguments[0]);
      if (name === 'html') {
        if (node.arguments.length !== 1 || !pureLocalValue(node.arguments[0])) return false;
        const lit = string(node.arguments[0]);
        return lit === null || !/<\s*(?:script|iframe|object|embed|form|link|meta)\b|\bon\w+\s*=|javascript:/i.test(lit);
      }

    }
    if (target && !jqueryReceiver && ['showModal', 'close'].includes(name)) return target.tagLower === 'dialog' && node.arguments.length === 0;
    if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'classList' && localElement(receiver.expression) &&
        ['add', 'remove', 'toggle', 'replace'].includes(name)) return node.arguments.length > 0 && node.arguments.every(a => pureLocalValue(a));
    return false;
  }
  function scan(n) {
    if (ts.isFunctionLike(n) && n !== handler.ast) return;
    if (ts.isSwitchStatement(n) && seen.size > 0 && localCallbackDepth === 0) {
      unknown.push('CALL_EFFECT_UNRESOLVED');
      return;
    }
    if (ts.isIfStatement(n)) {
      if (promptFlow && n === promptFlow.guard && localCallbackDepth === 0 && seen.size === 0) {
        const beforeEp = endpoints.length, beforeAct = actions.length, beforeUnknown = unknown.length;
        scan(n.thenStatement);
        promptBranch = { beforeEp, beforeAct, beforeUnknown, endpoints: endpoints.length, actions: actions.length };
        return;
      }
      if (confirmFlow && n === confirmFlow.ifStmt && localCallbackDepth === 0 && seen.size === (effectiveRoot === handler.ast ? 0 : 1)) {
        const cleanBefore = endpoints.length === 0 && !actions.some(a => ['HTTP_CALL_EXPRESSION', 'LOCATION_ASSIGNMENT', 'SCRIPT_FORM_SUBMIT'].includes(a.reason));
        confirmFlowMatched = true;
        if (confirmFlow.kind === 'then') {
          const beforeEp = endpoints.length, beforeAct = actions.length;
          scan(n.thenStatement);
          const addedEp = endpoints.slice(beforeEp);
          const addedHttpAct = actions.slice(beforeAct).filter(a => ['HTTP_CALL_EXPRESSION', 'LOCATION_ASSIGNMENT'].includes(a.reason));
          if (cleanBefore && addedEp.length > 0 && addedHttpAct.length > 0) {
            confirmFlowValid = true;
            for (const e of addedEp) e.confirmMainFlow = true;
            for (const a of addedHttpAct) a.confirmMainFlow = true;
          } else {
            builtinReturnUsed = true;
            if (addedEp.length > 0 && actions.slice(beforeAct).some(a => a.reason === 'HTTP_CALL_EXPRESSION')) unknown.push('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
          }
          return;
        }
        if (confirmFlow.kind === 'early-return') {
          if (cleanBefore) confirmFlowValid = true;
          else builtinReturnUsed = true;
          return;
        }
      }
      if (isVoidBuiltinCondition(n.expression)) {
        scan(n.expression);
        if (n.elseStatement) scan(n.elseStatement);
        return;
      }
      if (ts.isPrefixUnaryExpression(n.expression) && n.expression.operator === ts.SyntaxKind.ExclamationToken && isVoidBuiltinCondition(n.expression.operand)) {
        scan(n.expression);
        scan(n.thenStatement);
        return;
      }
      if (seen.size > 0 && localCallbackDepth === 0) {
        const provenTruthy = ts.isIdentifier(n.expression) && Boolean(value(n.expression)?.text);
        const negatedTruthy = ts.isPrefixUnaryExpression(n.expression) && n.expression.operator === ts.SyntaxKind.ExclamationToken &&
          ts.isIdentifier(n.expression.operand) && Boolean(value(n.expression.operand)?.text);
        const isEarlyReturn = stmt => ts.isReturnStatement(stmt) && !stmt.expression || ts.isBlock(stmt) && stmt.statements.length === 1 && ts.isReturnStatement(stmt.statements[0]) && !stmt.statements[0].expression;
        if (negatedTruthy && isEarlyReturn(n.thenStatement)) {
          if (n.elseStatement) scan(n.elseStatement);
          return;
        }
        if (provenTruthy && !n.elseStatement) {
          scan(n.thenStatement);
          return;
        }
        const beforeEndpoints = endpoints.length;
        scan(n.expression);
        scan(n.thenStatement);
        if (n.elseStatement) scan(n.elseStatement);
        if (endpoints.length !== beforeEndpoints || isEarlyReturn(n.thenStatement)) unknown.push('CALL_EFFECT_UNRESOLVED');
        return;
      }
    }
    if (ts.isConditionalExpression(n)) {
      if (isVoidBuiltinCondition(n.condition)) {
        scan(n.condition);
        scan(n.whenFalse);
        return;
      }
      if (ts.isPrefixUnaryExpression(n.condition) && n.condition.operator === ts.SyntaxKind.ExclamationToken && isVoidBuiltinCondition(n.condition.operand)) {
        scan(n.condition);
        scan(n.whenTrue);
        return;
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && isVoidBuiltinCondition(n.left)) {
      scan(n.left);
      return;
    }
    // A literal destination does not prove that a conditional request executes.
    // Keep condition evaluation separate: only destinations in the branch gain
    // this uncertainty (e.g. a response.ok guard around a local alert is safe).
    if (ts.isIfStatement(n) || ts.isConditionalExpression(n)) {
      const condition = ts.isIfStatement(n) ? n.expression : n.condition;
      scan(condition);
      if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(condition.kind)) {
        const active = condition.kind === ts.SyntaxKind.TrueKeyword
          ? (ts.isIfStatement(n) ? n.thenStatement : n.whenTrue)
          : (ts.isIfStatement(n) ? n.elseStatement : n.whenFalse);
        if (active) scan(active);
        return;
      }
      const before = endpoints.length, beforeActions = actions.length;
      const inputCondition = value(condition)?.browserInput === true;
      if (ts.isIfStatement(n)) {
        scan(n.thenStatement);
        if (n.elseStatement) scan(n.elseStatement);
      } else { scan(n.whenTrue); scan(n.whenFalse); }
      if (endpoints.length > before && actions.slice(beforeActions).some(a => a.reason === 'HTTP_CALL_EXPRESSION') &&
          !inputCondition) unknown.push('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
      return;
    }
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)) {
      scan(n.left);
      const before = endpoints.length, beforeActions = actions.length;
      scan(n.right);
      if (endpoints.length > before && actions.slice(beforeActions).some(a => a.reason === 'HTTP_CALL_EXPRESSION')) unknown.push('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
      return;
    }
    if(localCallbackDepth&&(ts.isNewExpression(n)||ts.isTaggedTemplateExpression(n)))unknown.push('CALLBACK_CONSTRUCTION_UNVERIFIED');
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) vars.set(n.name.text, value(n.initializer));
    if(ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment&&ts.isIdentifier(n.left)){
      vars.set(n.left.text,null);unknown.push('VARIABLE_ASSIGNMENT_EFFECT_UNVERIFIED');
    }
    if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)&&ts.isIdentifier(n.operand)){
      vars.set(n.operand.text,null);unknown.push('VARIABLE_ASSIGNMENT_EFFECT_UNVERIFIED');
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^(?:window\.)?location(?:\.href)?$/.test(n.left.getText())) { record(n, 'LOCATION_ASSIGNMENT'); add('GET', value(n.right)); }
    else if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isPropertyAccessExpression(n.left)){
      const left=n.left,style=ts.isPropertyAccessExpression(left.expression)&&left.expression.name.text==='style';
      if(left.name.text==='withCredentials'&&modeledXhrReceiver(left.expression)) { /* accounted for by the finite XHR recipe and CORS facts */ }
      else if(left.name.text === 'hidden' && localElement(left.expression) && pureLocalValue(n.right))record(n,'DOM_LOCAL_PROPERTY_ASSIGNMENT', {localUi:true});
      else if((style&&value(left.expression.expression)?.dom||['value','textContent','innerText'].includes(left.name.text)&&value(left.expression)?.dom)&&value(n.right))record(n,'DOM_LOCAL_PROPERTY_ASSIGNMENT');
      else unknown.push('ASSIGNMENT_EFFECT_UNRESOLVED');
    }
    if (ts.isCallExpression(n)) {
      if(!scripts.jqueryAvailable(origin)&&(ts.isIdentifier(n.expression)&&['$','jQuery'].includes(n.expression.text)||
        ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&['$','jQuery'].includes(n.expression.expression.text)))unknown.push('JQUERY_LIBRARY_UNVERIFIED');
      const name = ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.getText();
      if (name === 'trigger' && !(n.arguments.length === 1 && string(n.arguments[0]) === 'reset')) sawTrigger = true;
      // DEVAM 3: olay tetikleyen / callback alan / literal olmayan argumanli jQuery cagrilari yerel etki degildir (eski yol dahil).
      if (ts.isPropertyAccessExpression(n.expression) && (jquery(n.expression.expression) || value(n.expression.expression)?.jquery)) {
        const fires = ['triggerHandler', 'simulate'].includes(name) ||
          name === 'trigger' && !(n.arguments.length === 1 && string(n.arguments[0]) === 'reset') ||
          ['click', 'change', 'focus', 'blur', 'select', 'input', 'keyup', 'keydown', 'scroll'].includes(name) && n.arguments.length === 0;
        const anim = ['show', 'hide', 'toggle', 'fadeIn', 'fadeOut', 'fadeToggle', 'slideUp', 'slideDown', 'slideToggle', 'animate'].includes(name);
        const badArg = a => ts.isFunctionLike(a) || ts.isIdentifier(a) || ts.isObjectLiteralExpression(a) ||
          ts.isCallExpression(a) && !localGetter(a);
        if (fires || anim && (name === 'animate' || n.arguments.some(badArg)) ||
            name === 'css' && n.arguments.some(a => ts.isCallExpression(a) && !localGetter(a))) {
          unknown.push('CALL_EFFECT_UNRESOLVED');
        }
      }
      if (localSetter(n)) {
        if (legacyCallUnresolved(name, n)) r51Used = true;
        record(n, ['toggleClass', 'html'].includes(name) && !localElement(n.expression.expression) ? 'LOCAL_UI_EFFECT' : 'LOCAL_EFFECT_EXPRESSION', { localUi: true });
        scan(n.expression.expression);
        return;
      }
      if (['append', 'set'].includes(name) && ts.isPropertyAccessExpression(n.expression)) {
        const body = value(n.expression.expression);
        if (body?.formData) {
          const key = value(n.arguments[0])?.text;
          body.requestKeysVerified &&= typeof key === 'string' && !methodOverrideKey(key);
        }
      }
      // A source-proven cached DOM/jQuery binding is a library receiver, not
      // an object-literal helper. The lexical binding check above rejects
      // shadows, reassignment and borrowing a caller's local receiver.
      const receiver = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : null;
      const cachedLibraryReceiver = receiver && ts.isIdentifier(receiver) && receiver.text === handler.cachedReceiver?.name &&
        (value(receiver)?.jquery || value(receiver)?.dom);
      const declarations = cachedLibraryReceiver || modeledXhrReceiver(receiver) ? null : sourceCall(n, handler.inline ? [...scripts, handler] : scripts, ts);
      const callbackParamTarget = ts.isIdentifier(n.expression) ? vars.get(n.expression.text)?.callbackNode : null;
      if(localCallbackDepth && declarations===null && !callbackParamTarget && ts.isPropertyAccessExpression(n.expression)){
        const receiver=n.expression.expression;
        const localReceiver=safeBrowserBuiltin(n)||jquery(receiver)||['done','fail','always','then','catch','finally'].includes(name)&&(value(receiver)?.jqueryRequest||value(receiver)?.promiseRequest)||['json','text'].includes(name)&&!n.arguments.length&&value(receiver)?.fetchResponseObj||['toLowerCase','indexOf'].includes(name)&&(value(receiver)?.stringValue||typeof value(receiver)?.text==='string')||['toFixed'].includes(name)&&value(receiver)?.numeric;
        if(!localReceiver)unknown.push('CALLBACK_RECEIVER_UNVERIFIED');
      }
      // Resolve application functions before interpreting builtin/library names.
      if (callbackParamTarget && ts.isFunctionLike(callbackParamTarget) && callbackParamTarget.body) {
        const beforeEndpoints=endpoints.length,beforeUnknown=unknown.length,beforeThis=thisBound,previousVars=new Map(vars);
        for(const parameter of callbackParamTarget.parameters)if(ts.isIdentifier(parameter.name))vars.set(parameter.name.text,null);
        thisBound=false;localCallbackDepth++;scan(callbackParamTarget.body);localCallbackDepth--;thisBound=beforeThis;
        vars.clear();for(const [key,v]of previousVars)vars.set(key,v);
        if(endpoints.length!==beforeEndpoints||unknown.length!==beforeUnknown){endpoints.length=beforeEndpoints;unknown.push('CALLBACK_EFFECT_UNRESOLVED');}
      }
      else if (declarations !== null) {
        if (declarations.length === 1 && declarations[0].script && !seen.has(declarations[0].node)) {
          const declaration = declarations[0], args=n.arguments.map(a => ts.isFunctionLike(a) ? { callbackNode: a, plainData: true } : value(a)), previousVars=new Map(vars);
          if (declaration.script.renderUnverified) unknown.push('SCRIPT_MARKUP_CONDITIONAL');
          seen.add(declaration.node); const previous = origin, previousThis = thisBound; origin = declaration.script; thisBound=false;
          vars.clear();
          for (const [k, v] of declaredLiterals) vars.set(k, typeof v === 'object' && v ? v : { text: v, razor: origin.file.endsWith('.cshtml') });
          for(const [index,parameter]of declaration.node.parameters.entries()) if(ts.isIdentifier(parameter.name)) {
            const boundArg = index < n.arguments.length ? args[index] : (parameter.initializer ? value(parameter.initializer) : null);
            vars.set(parameter.name.text, boundArg ?? null);
          }
          const beforeEndpoints = endpoints.length;
          scan(declaration.node.body); vars.clear();for(const [key,v]of previousVars)vars.set(key,v);
          if (!(handler.inline && handler.target && seen.size === 1) && endpoints.length === beforeEndpoints) unknown.push('CALL_EFFECT_UNRESOLVED');
          origin = previous; thisBound=previousThis; seen.delete(declaration.node);
        } else unknown.push('CALL_EFFECT_UNRESOLVED');
      }
      else if (name === 'fetch') {
        record(n, 'HTTP_CALL_EXPRESSION');
        const options = n.arguments[1];
        const propInit = p => p ? (ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null) : null;
        const method = options && ts.isObjectLiteralExpression(options) ? options.properties.find(p => p.name?.text === 'method') : null;
        const methodVal = method ? (string(propInit(method)) ?? value(propInit(method))?.text ?? null) : null;
        let hasJson = false, customHeaders = false, formContentType = null, duplicateHeaders = false;
        if (options && ts.isObjectLiteralExpression(options)) {
          const headersProp = options.properties.find(p => p.name?.text === 'headers');
          const headersInit = propInit(headersProp);
          if (headersInit && ts.isObjectLiteralExpression(headersInit)) {
            const seenHeaders = new Set();
            for (const hp of headersInit.properties) {
              const hname = hp.name?.getText()?.replace(/['"]/g, '')?.toLowerCase();
              const hval = ts.isPropertyAssignment(hp) ? (string(hp.initializer) ?? value(hp.initializer)?.text)?.toLowerCase() : null;
              duplicateHeaders ||= seenHeaders.has(hname);
              seenHeaders.add(hname);
              if (hname === 'content-type') { hasJson ||= !corsHeaderSafelisted(hname,hval); formContentType = hval ?? ''; }
              else customHeaders ||= !corsHeaderSafelisted(hname,hval);
            }
          }
          if (headersProp && !ts.isObjectLiteralExpression(headersInit)) customHeaders = true;
        }
        if (!requestOptionsVerified(options, 'body')) unknown.push('JQUERY_AJAX_OPTIONS_UNVERIFIED');
        else if (options && (!ts.isObjectLiteralExpression(options)||options.properties.some(p=>!(ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p))||ts.isComputedPropertyName(p.name))||options.properties.filter(p=>p.name?.text==='method').length>1) || method && methodVal === null) unknown.push('HTTP_METHOD_UNRESOLVED');
        else {
          const body = options && ts.isObjectLiteralExpression(options) ? unwrapParens(propInit(options.properties.find(p => p.name?.text === 'body'))) : null;
          // R33: carry only key names, never request values. The receiving action
          // must prove the same scalar form bindings before confidence rises.
          const formBodyKeys = body && ts.isNewExpression(body) && ts.isIdentifier(body.expression) && body.expression.text === 'URLSearchParams'
            ? body.arguments[0].properties.map(p => p.name.text) : undefined;
          if (formBodyKeys && method && string(propInit(method)) === null) unknown.push('HTTP_METHOD_UNRESOLVED');
          if (formBodyKeys && (duplicateHeaders || formContentType !== null && !/^application\/x-www-form-urlencoded(?:\s*;.*)?$/.test(formContentType))) unknown.push('FETCH_FORM_ENCODING_UNVERIFIED');
          if (formBodyKeys && new Set(options.properties.map(p => p.name.text)).size !== options.properties.length) unknown.push('FETCH_FORM_BINDING_UNVERIFIED');
          const before = endpoints.length;
          add(method ? methodVal.toUpperCase() : 'GET', value(n.arguments[0]), { hasJson, customHeaders, headerNames: corsHeaderNames(options), credentials: requestCredentials(options) });
          if (formBodyKeys) for (const endpoint of endpoints.slice(before)) endpoint.formBodyKeys = formBodyKeys;
        }
      }
      else if(name==='ajax'&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&['$','jQuery'].includes(n.expression.expression.text)&&unshadowed(n.expression.expression.text,n)){
        record(n,'HTTP_CALL_EXPRESSION');
        const twoArguments=n.arguments.length===2;
        const options=n.arguments.length===1?n.arguments[0]:twoArguments?n.arguments[1]:null;
        const allowed=new Set(['url','method','type','data','contentType','dataType','headers','success','error','complete','cache','async','traditional','xhrFields']);
        const properties=options&&ts.isObjectLiteralExpression(options)?options.properties:[];
        const key=p=>p.name&&(ts.isIdentifier(p.name)||ts.isStringLiteral(p.name))?p.name.text:null;
        const keys=properties.map(key);
        const property=name=>{const p=properties.find(p=>key(p)===name);return p?(ts.isPropertyAssignment(p)?p.initializer:ts.isShorthandPropertyAssignment(p)?p.name:null):undefined;};
        const method=property('method')||property('type');
        // A variable verb is not a literal transport contract.
        const methodVal=method?string(method):null;
        const url=twoArguments?n.arguments[0]:property('url');
        const dataType=property('dataType');
        const dataTypeVal=dataType?(string(dataType)??value(dataType)?.text??null):null;
        const jsonp=dataTypeVal==='json'&&(jsonpPlaceholder(value(url)?.text)||jsonpPlaceholder(value(property('data'))?.text));
        const queryUnverified=twoArguments&&['GET','HEAD'].includes(methodVal?.toUpperCase()||'GET')&&!queryDataVerified(property('data'));
        if(!options||!ts.isObjectLiteralExpression(options)||!url||twoArguments&&property('url')||properties.some(p=>!(ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p))||!allowed.has(key(p)))||new Set(keys).size!==keys.length||property('method')&&property('type')||method&&methodVal===null||dataType&&!['json','text','html'].includes(dataTypeVal)||jsonp||queryUnverified||hasGlobalAjaxSetup()||!requestOptionsVerified(options,'data'))unknown.push('JQUERY_AJAX_OPTIONS_UNVERIFIED');
        else {
          let hasJson = false, customHeaders = false;
          const contentType = property('contentType');
          const contentTypeVal = contentType ? (string(contentType) ?? value(contentType)?.text ?? null) : null;
          if (contentType && contentType.kind !== ts.SyntaxKind.FalseKeyword) hasJson = !corsHeaderSafelisted('content-type',contentTypeVal);
          const headers = property('headers');
          if (headers && ts.isObjectLiteralExpression(headers)) {
            for (const hp of headers.properties) {
              const hname = hp.name?.getText()?.replace(/['"]/g, '')?.toLowerCase();
              const hval = ts.isPropertyAssignment(hp) ? (string(hp.initializer) ?? value(hp.initializer)?.text) : null;
              if (hname === 'content-type') hasJson ||= !corsHeaderSafelisted(hname,hval);
              else customHeaders ||= !corsHeaderSafelisted(hname,hval);
            }
          }
          if (headers && !ts.isObjectLiteralExpression(headers)) customHeaders = true;
          add(method?methodVal.toUpperCase():'GET',value(url), { hasJson, customHeaders, headerNames: corsHeaderNames(options), credentials: requestCredentials(options, 'jquery') });
          for(const name of ['success','error','complete']){
            const rawCb=property(name);if(!rawCb)continue;
            const callback=ts.isIdentifier(rawCb)&&vars.get(rawCb.text)?.callbackNode?vars.get(rawCb.text).callbackNode:rawCb;
            if(ts.isIdentifier(rawCb)&&(vars.get(rawCb.text)===null||vars.get(rawCb.text)===undefined))continue;
            if(!ts.isFunctionLike(callback)||!callback.body){unknown.push('CALLBACK_EFFECT_UNRESOLVED');continue;}
            const beforeEndpoints=endpoints.length,beforeUnknown=unknown.length,beforeThis=thisBound,previousVars=new Map(vars);
            for(const parameter of callback.parameters)if(ts.isIdentifier(parameter.name))vars.set(parameter.name.text,null);
            thisBound=false;localCallbackDepth++;scan(callback.body);localCallbackDepth--;thisBound=beforeThis;
            vars.clear();for(const [key,v]of previousVars)vars.set(key,v);
            if(endpoints.length!==beforeEndpoints||unknown.length!==beforeUnknown){endpoints.length=beforeEndpoints;unknown.push('CALLBACK_EFFECT_UNRESOLVED');}
          }
        }
      }
      else if(['post','get','getJSON'].includes(name)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&['$','jQuery'].includes(n.expression.expression.text)&&unshadowed(n.expression.expression.text,n)){
        record(n,'HTTP_CALL_EXPRESSION');
        const jsonp=name==='getJSON'&&(jsonpPlaceholder(value(n.arguments[0])?.text)||jsonpPlaceholder(value(n.arguments[1])?.text));
        const data=n.arguments[1];
        const callback=data&&(ts.isFunctionLike(data)||ts.isIdentifier(data)&&vars.get(data.text)?.callbackNode);
        if(!callback&&!requestKeysVerified(data)||name==='getJSON'&&(hasGlobalAjaxSetup()||jsonp||!callback&&!queryDataVerified(data)||n.arguments.length<1||n.arguments.length>3))unknown.push('JQUERY_AJAX_OPTIONS_UNVERIFIED');
        else add(name==='getJSON'?'GET':name.toUpperCase(),value(n.arguments[0]), { hasJson: false });
        for (const arg of n.arguments.slice(1)) {
          const cb = ts.isIdentifier(arg) ? vars.get(arg.text)?.callbackNode : null;
          if (cb && ts.isFunctionLike(cb) && cb.body) {
            const beforeEndpoints=endpoints.length,beforeUnknown=unknown.length,beforeThis=thisBound,previousVars=new Map(vars);
            for(const parameter of cb.parameters)if(ts.isIdentifier(parameter.name))vars.set(parameter.name.text,null);
            thisBound=false;localCallbackDepth++;scan(cb.body);localCallbackDepth--;thisBound=beforeThis;
            vars.clear();for(const [key,v]of previousVars)vars.set(key,v);
            if(endpoints.length!==beforeEndpoints||unknown.length!==beforeUnknown){endpoints.length=beforeEndpoints;unknown.push('CALLBACK_EFFECT_UNRESOLVED');}
          }
        }
      }
      else if (ts.isPropertyAccessExpression(n.expression) &&
               ['get', 'post', 'delete', 'put', 'patch', 'head', 'options'].includes(n.expression.name.text.toLowerCase()) &&
               (n.expression.expression.getText() === 'axios' || unshadowed('axios', n))) {
        record(n, 'HTTP_CALL_EXPRESSION');
        const m = n.expression.name.text.toUpperCase();
        const isPayloadMethod = ['POST', 'PUT', 'PATCH'].includes(m);
        const urlArg = n.arguments[0];
        const dataArg = isPayloadMethod ? n.arguments[1] : null;
        const optionsArg = isPayloadMethod ? n.arguments[2] : n.arguments[1];
        let hasJson = isPayloadMethod && !!dataArg;
        let customHeaders = false;
        if (optionsArg && ts.isObjectLiteralExpression(optionsArg)) {
          const headersProp = optionsArg.properties.find(p => p.name?.getText() === 'headers');
          if (headersProp && ts.isPropertyAssignment(headersProp) && ts.isObjectLiteralExpression(headersProp.initializer)) {
            for (const hp of headersProp.initializer.properties) {
              const hname = hp.name?.getText()?.replace(/['"]/g, '')?.toLowerCase();
              const hval = ts.isPropertyAssignment(hp) ? string(hp.initializer) : null;
              if (hname === 'content-type') hasJson ||= !corsHeaderSafelisted(hname,hval);
              else customHeaders ||= !corsHeaderSafelisted(hname,hval);
            }
          }
          if (headersProp && !ts.isObjectLiteralExpression(headersProp.initializer)) customHeaders = true;
        }
        add(m, value(urlArg), { hasJson, customHeaders, headerNames: corsHeaderNames(optionsArg), credentials: requestCredentials(optionsArg, 'axios'), isAxios: true });
      }
      else if (name === 'axios' && ts.isIdentifier(n.expression) && (n.expression.text === 'axios' || unshadowed('axios', n))) {
        record(n, 'HTTP_CALL_EXPRESSION');
        if (n.arguments.length === 1 && ts.isObjectLiteralExpression(n.arguments[0])) {
          const config = n.arguments[0];
          const urlProp = config.properties.find(p => p.name?.getText() === 'url');
          const methodProp = config.properties.find(p => p.name?.getText() === 'method');
          const dataProp = config.properties.find(p => p.name?.getText() === 'data');
          const methodInit = methodProp ? (ts.isPropertyAssignment(methodProp) ? methodProp.initializer : ts.isShorthandPropertyAssignment(methodProp) ? methodProp.name : null) : null;
          const method = methodInit ? (string(methodInit) ?? value(methodInit)?.text)?.toUpperCase() : 'GET';
          let hasJson = !!dataProp;
          let customHeaders = false;
          const headersProp = config.properties.find(p => p.name?.getText() === 'headers');
          if (headersProp && ts.isPropertyAssignment(headersProp) && ts.isObjectLiteralExpression(headersProp.initializer)) {
            for (const hp of headersProp.initializer.properties) {
              const hname = hp.name?.getText()?.replace(/['"]/g, '')?.toLowerCase();
              const hval = ts.isPropertyAssignment(hp) ? string(hp.initializer) : null;
              if (hname === 'content-type') hasJson ||= !corsHeaderSafelisted(hname,hval);
              else customHeaders ||= !corsHeaderSafelisted(hname,hval);
            }
          }
          if (headersProp && !ts.isObjectLiteralExpression(headersProp.initializer)) customHeaders = true;
          const urlInit = urlProp ? (ts.isPropertyAssignment(urlProp) ? urlProp.initializer : ts.isShorthandPropertyAssignment(urlProp) ? urlProp.name : null) : null;
          if (urlInit) {
            add(method || 'GET', value(urlInit), { hasJson, customHeaders, headerNames: corsHeaderNames(config), credentials: requestCredentials(config, 'axios'), isAxios: true });
          }
        } else if (n.arguments.length >= 1) {
          const urlArg = n.arguments[0];
          const optionsArg = n.arguments[1];
          let method = 'GET';
          let hasJson = false;
          let customHeaders = false;
          if (optionsArg && ts.isObjectLiteralExpression(optionsArg)) {
            const methodProp = optionsArg.properties.find(p => p.name?.getText() === 'method');
            if (methodProp && ts.isPropertyAssignment(methodProp)) method = (string(methodProp.initializer) ?? value(methodProp.initializer)?.text)?.toUpperCase() || 'GET';
            const dataProp = optionsArg.properties.find(p => p.name?.getText() === 'data');
            if (dataProp) hasJson = true;
            const headersProp = optionsArg.properties.find(p => p.name?.getText() === 'headers');
            if (headersProp && ts.isPropertyAssignment(headersProp) && ts.isObjectLiteralExpression(headersProp.initializer)) {
              for (const hp of headersProp.initializer.properties) {
                const hname = hp.name?.getText()?.replace(/['"]/g, '')?.toLowerCase();
                if (!['accept', 'accept-language', 'content-language', 'content-type'].includes(hname)) customHeaders = true;
              }
            }
          }
          add(method, value(urlArg), { hasJson, customHeaders, headerNames: corsHeaderNames(optionsArg), credentials: requestCredentials(optionsArg, 'axios'), isAxios: true });
        }
      }
      else if (name === 'setRequestHeader' && ts.isPropertyAccessExpression(n.expression) && modeledXhrReceiver(n.expression.expression)) { /* literal header facts are collected by xhrRequestInfo */ }
      else if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'open' && n.arguments.length >= 2) {
        const methodStr = (string(n.arguments[0]) ?? value(n.arguments[0])?.text)?.toUpperCase();
        if (methodStr && ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'].includes(methodStr)) {
          record(n, 'HTTP_CALL_EXPRESSION');
          add(methodStr, value(n.arguments[1]), { isXhr: true, ...xhrRequestInfo(n.expression.expression) });
        }
      }
      else if (name === 'send' && ts.isPropertyAccessExpression(n.expression)) {
        // XMLHttpRequest.send
        record(n, 'HTTP_CALL_EXPRESSION');
      }
      else if(name==='serialize'&&ts.isPropertyAccessExpression(n.expression)&&!n.arguments.length&&jqueryForm(n.expression.expression)) { /* source-bound form body; never emitted */ }
      else if(name==='attr'&&value(n)!==null) { /* selected element data attribute */ }
      else if(['done','fail','always','then','catch','finally'].includes(name)&&ts.isPropertyAccessExpression(n.expression)&&(value(n.expression.expression)?.jqueryRequest||value(n.expression.expression)?.promiseRequest)) { /* checked callback below */ }
      else if(['json','text'].includes(name)&&ts.isPropertyAccessExpression(n.expression)&&!n.arguments.length&&value(n.expression.expression)?.fetchResponseObj) { /* response body read */ }
      else if (name === 'getAttribute' && value(n)!==null) { /* source-bound attribute read */ }
      else if(['getElementById','querySelector','querySelectorAll'].includes(name)&&(value(n)?.dom||value(n)?.domCollection||ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.getText()==='document'&&unshadowed('document',n)&&n.arguments.length===1&&string(n.arguments[0])!==null)) { /* source-bound DOM lookup */ }
      else if(ts.isPropertyAccessExpression(n.expression)&&ts.isPropertyAccessExpression(n.expression.expression)&&n.expression.expression.name.text==='classList'&&
        ['add','remove','toggle','replace'].includes(name)&&value(n.expression.expression.expression)?.dom&&n.arguments.length>0&&n.arguments.every(a=>value(a))) record(n,'LOCAL_UI_EFFECT');
      else if(name==='setAttribute'&&ts.isPropertyAccessExpression(n.expression)&&value(n.expression.expression)?.dom&&n.arguments.length===2&&
        /^(?:class|title|hidden|disabled|aria-[\w-]+|data-[\w-]+)$/.test(string(n.arguments[0])||'')&&value(n.arguments[1])) record(n,'LOCAL_UI_EFFECT');
      else if(name==='stringify'&&ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.getText()==='JSON'&&unshadowed('JSON',n)&&n.arguments.length===1&&(value(n.arguments[0])?.plainData||value(n.arguments[0])?.primitive||typeof value(n.arguments[0])?.text==='string')) { /* body is never emitted */ }
      else if(name==='append'&&ts.isPropertyAccessExpression(n.expression)&&value(n.expression.expression)?.formData) {
        if (!n.arguments.every(a=>value(a)?.primitive||typeof value(a)?.text==='string')) unknown.push('JQUERY_AJAX_OPTIONS_UNVERIFIED');
      }
      else if(name==='toFixed'&&ts.isPropertyAccessExpression(n.expression)&&value(n.expression.expression)?.numeric) { /* numeric formatting */ }
      else if(name==='now'&&ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.getText()==='Date'&&unshadowed('Date',n)&&!n.arguments.length) { /* numeric timestamp */ }
      else if(name==='parseInt'&&ts.isIdentifier(n.expression)&&unshadowed(name,n)) { /* primitive conversion */ }
      else if(browserBuiltinKind(n)) {
        if (promptFlow?.call === n) { /* accepted prompt binding, checked after scanning its request */ }
        else if (!safeBrowserBuiltin(n)) {
          builtinReturnUsed = true;
          if (browserBuiltinKind(n) !== 'input' || !n.arguments.every(a => value(a)?.primitive || typeof value(a)?.text === 'string')) {
            unknown.push('CALL_EFFECT_UNRESOLVED');
          }
        } else if (['log','info','warn','error','debug','trace'].includes(name)) {
          record(n, 'CONSOLE_LOCAL_EFFECT');
        } else if (['alert', 'reload'].includes(ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.text)) {
          record(n, 'LOCAL_EFFECT_EXPRESSION');
        }
      }
      else if(name==='forEach'&&ts.isPropertyAccessExpression(n.expression)&&value(n.expression.expression)?.domCollection) { /* scan source-bound collection callback below */ }
      else if(name==='then'&&ts.isPropertyAccessExpression(n.expression)&&ts.isCallExpression(n.expression.expression)&&n.expression.expression.expression.getText()==='fetch'&&unshadowed('fetch',n)) { /* response callback is checked below */ }
      else if(name==='print'&&ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.getText()==='window'&&unshadowed('window',n))record(n,'WINDOW_PRINT_LOCAL_EFFECT');
      else if(name==='reset'&&ts.isPropertyAccessExpression(n.expression)&&!n.arguments.length){
        const verified = Boolean(value(n.expression.expression)?.formReset);
        record(n, verified ? 'LOCAL_FORM_RESET' : 'LOCAL_EFFECT_EXPRESSION', verified ? { localUi: true } : { confidence: .85 });
      }
      else if(name==='trigger'&&ts.isPropertyAccessExpression(n.expression)&&n.arguments.length===1&&string(n.arguments[0])==='reset'&&(value(n.expression.expression)?.jquery||jquery(n.expression.expression))){
        const verified = Boolean(value(n.expression.expression)?.jqueryFormReset);
        record(n, verified ? 'LOCAL_FORM_RESET' : 'LOCAL_EFFECT_EXPRESSION', verified ? { localUi: true } : { confidence: .85 });
      }
      else if (name === 'submit' || name === 'requestSubmit') { record(n, 'SCRIPT_FORM_SUBMIT'); unknown.push('SCRIPT_FORM_SUBMIT_UNRESOLVED'); }
      else if (r51Extra(name, n) && legacyCallUnresolved(name, n)) {
        unknown.push('CALL_EFFECT_UNRESOLVED');
      }
      else if (['prop', 'attr', 'val', 'text', 'html', 'addClass', 'removeClass', 'toggleClass', 'show', 'hide', 'toggle'].includes(name) &&
        ts.isPropertyAccessExpression(n.expression) && ts.isCallExpression(n.expression.expression) &&
        ts.isIdentifier(n.expression.expression.expression) && ['$', 'jQuery'].includes(n.expression.expression.expression.text) &&
        n.expression.expression.arguments.length === 1 && ts.isBinaryExpression(n.expression.expression.arguments[0])) {
        unknown.push('CALL_EFFECT_UNRESOLVED');
      }
      else if (legacyCallUnresolved(name, n) && (r51CallUnresolved(name, n) || (r51Used = true, false))) {
        unknown.push('CALL_EFFECT_UNRESOLVED');
      }
      else if (['hide', 'show', 'toggle', 'slideToggle', 'slideUp', 'slideDown', 'fadeOut', 'fadeIn', 'css', 'removeClass', 'addClass', 'toggleClass', 'alert', 'writeText', 'modal'].includes(name) || ['val', 'text', 'html'].includes(name) && n.arguments.length) record(n, ['toggleClass','html'].includes(name)?'LOCAL_UI_EFFECT':'LOCAL_EFFECT_EXPRESSION',
        {localUi:!['alert','writeText','modal'].includes(name)});
      // Skipping an uninvoked function body must not silently erase a possible
      // continuation passed to a local library callback (e.g. an empty each).
      if ((name==='setTimeout'||name==='each') && !n.arguments.some(a=>ts.isFunctionLike(a))) unknown.push('CALLBACK_EFFECT_UNRESOLVED');
      if (n.arguments.some(a => ts.isFunctionLike(a))) {
        const resolvedHelper = declarations !== null && declarations.length === 1 && Boolean(declarations[0].script);
        const domEach=name==='forEach'&&ts.isPropertyAccessExpression(n.expression)&&value(n.expression.expression)?.domCollection;
        const jqueryTransport=['post','get','getJSON'].includes(name)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&['$','jQuery'].includes(n.expression.expression.text)&&unshadowed(n.expression.expression.text,n);
        const jqueryCompletion=['done','fail','always','then','catch','finally'].includes(name)&&ts.isPropertyAccessExpression(n.expression)&&(value(n.expression.expression)?.jqueryRequest||value(n.expression.expression)?.promiseRequest);
        const fetchResponse=name==='then'&&ts.isPropertyAccessExpression(n.expression)&&ts.isCallExpression(n.expression.expression)&&n.expression.expression.expression.getText()==='fetch'&&unshadowed('fetch',n);
        const localLibrary = resolvedHelper || domEach || jqueryTransport || jqueryCompletion || fetchResponse || name === 'each' && ts.isPropertyAccessExpression(n.expression) && jquery(n.expression.expression) ||
          name === 'setTimeout' && ts.isIdentifier(n.expression) && declarations === null;
        const callbacks=n.arguments.filter(a=>ts.isFunctionLike(a));
        if (!localLibrary || callbacks.length!==1 || !callbacks[0].body) unknown.push('CALLBACK_EFFECT_UNRESOLVED');
        else if (!resolvedHelper) {
          const beforeEndpoints=endpoints.length,beforeUnknown=unknown.length,beforeThis=thisBound,previousVars=new Map(vars);
          // A collection/timer callback has a different receiver. Its body can
          // prove local effects, but cannot certify an HTTP continuation.
          thisBound=false;
          if(domEach&&callbacks[0].parameters[0]&&ts.isIdentifier(callbacks[0].parameters[0].name))vars.set(callbacks[0].parameters[0].name.text,{dom:true});
          else if((fetchResponse||jqueryCompletion)&&callbacks[0].parameters[0]&&ts.isIdentifier(callbacks[0].parameters[0].name))vars.set(callbacks[0].parameters[0].name.text,{fetchResponseObj:true});
          for(const parameter of callbacks[0].parameters)if(ts.isIdentifier(parameter.name)&&!((domEach||fetchResponse||jqueryCompletion)&&parameter===callbacks[0].parameters[0]))vars.set(parameter.name.text,null);
          localCallbackDepth++;scan(callbacks[0].body);localCallbackDepth--;thisBound=beforeThis;
          vars.clear();for(const [key,v]of previousVars)vars.set(key,v);
          if(endpoints.length!==beforeEndpoints||unknown.length!==beforeUnknown){endpoints.length=beforeEndpoints;unknown.push('CALLBACK_EFFECT_UNRESOLVED');}
        }
      }
    }
    ts.forEachChild(n, scan);
  }
  scan(handler.ast);
  if (sawTrigger && r51Used) unknown.push('CALL_EFFECT_UNRESOLVED');
  if (promptFlow) {
    const branch = promptBranch;
    const valid = branch && branch.beforeEp === 0 && endpoints.length === 1 && branch.endpoints === endpoints.length &&
      !endpoints[0].dynamic && unknown.length === branch.beforeUnknown &&
      actions.slice(branch.beforeAct, branch.actions).filter(a => a.reason === 'HTTP_CALL_EXPRESSION').length === 1 &&
      !actions.slice(0, branch.beforeAct).concat(actions.slice(branch.actions)).some(a => ['HTTP_CALL_EXPRESSION', 'LOCATION_ASSIGNMENT', 'SCRIPT_FORM_SUBMIT'].includes(a.reason));
    if (!valid) {
      builtinReturnUsed = true;
      if (branch && endpoints.length > branch.beforeEp && !ts.isIdentifier(unwrapParens(promptFlow.guard.expression))) unknown.push('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
    }
  }
  if (confirmFlowMatched) {
    const httpActions = actions.filter(a => ['HTTP_CALL_EXPRESSION', 'LOCATION_ASSIGNMENT'].includes(a.reason));
    const hasUnresolvedBranch = unknown.includes('CALL_EFFECT_UNRESOLVED') || unknown.includes('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
    if (confirmFlow.kind === 'early-return') {
      if (confirmFlowValid && endpoints.length > 0 && httpActions.length > 0 && !hasUnresolvedBranch) {
        for (const e of endpoints) e.confirmMainFlow = true;
        for (const a of httpActions) a.confirmMainFlow = true;
      } else {
        builtinReturnUsed = true;
        if (endpoints.length > 0 && actions.some(a => a.reason === 'HTTP_CALL_EXPRESSION')) unknown.push('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
      }
    } else if (confirmFlow.kind === 'then') {
      const leakedOutside = endpoints.some(e => !e.confirmMainFlow) || actions.some(a => ['HTTP_CALL_EXPRESSION', 'LOCATION_ASSIGNMENT', 'SCRIPT_FORM_SUBMIT'].includes(a.reason) && !a.confirmMainFlow);
      if (!confirmFlowValid || leakedOutside || hasUnresolvedBranch) {
        for (const e of endpoints) delete e.confirmMainFlow;
        for (const a of actions) delete a.confirmMainFlow;
        builtinReturnUsed = true;
        if (endpoints.length > 0 && actions.some(a => a.reason === 'HTTP_CALL_EXPRESSION')) unknown.push('CONDITIONAL_HTTP_EFFECT_UNVERIFIED');
      }
    }
  }
  if (builtinReturnUsed) {
    for (const a of actions) { a.confidence = Math.min(a.confidence ?? .65, .65); a.builtinConditional = true; }
    for (const e of endpoints) e.builtinConditional = true;
  }
  return { endpoints, actions, unknown: unique(unknown) };
}

function formFor(ui) {
  const explicit = attr(ui.e, 'form');
  if (explicit) {
    const owners = ui.view.elements.filter(e => e.tagLower === 'form' && attr(e, 'id') === explicit);
    return owners.length === 1 ? owners[0] : null;
  }
  let index = ui.index;
  while (index !== null && index !== undefined) {
    if (ui.view.elements[index].tagLower === 'form') return ui.view.elements[index];
    index = ui.view.parents?.[index];
  }
  return null;
}

function isSubmitInteraction(e, interaction) {
  const type = (attr(e, 'type') || (e.tagLower === 'button' ? 'submit' : '')).toLowerCase();
  return interaction === 'enter-submit' || interaction === 'submit' || interaction === 'click' &&
    (e.tagLower === 'button' && type === 'submit' || e.tagLower === 'input' && ['submit', 'image'].includes(type));
}

function isAspRouteAttr(name) {
  return ['asp-action', 'asp-controller', 'asp-page', 'asp-page-handler', 'asp-route', 'asp-area', 'asp-all-route-data'].includes(name) || name.startsWith('asp-route-');
}

function endpointForElement(ui, interaction, actions, page, sources,ambient) {
  let e = ui.e, verb = 'GET', reason = 'ANCHOR_NAVIGATION';
  if (isSubmitInteraction(e, interaction)) {
    e = formFor(ui); if (!e) return null;
    const overrides=element=>element.attributes.some(a=>['formaction','formmethod'].includes(a.name)||isAspRouteAttr(a.name));
    if(interaction!=='click'&&ui.view.elements.some((element,index)=>element!==e&&isSubmitInteraction(element,'click')&&overrides(element)&&formFor({...ui,e:element,index})===e))return {verb:'GET',route:null,reason:'IMPLICIT_SUBMITTER_UNVERIFIED'};
    const submitter=interaction==='click'&&ui.e!==e?ui.e:null;
    verb = (submitter&&attr(submitter,'formmethod') || attr(e, 'method') || 'GET').toUpperCase(); reason = 'NATIVE_FORM_SUBMIT';
    const explicit=submitter&&attr(submitter,'formaction');
    const helper=submitter&&submitter.attributes.some(a=>isAspRouteAttr(a.name));
    if(helper&&!submitter.formActionHelperVerified&&!submitter.formActionHelperSourceCandidate)return {verb,route:null,reason:'FORM_SUBMIT_TAGHELPER_UNVERIFIED'};
    if(explicit!==null&&explicit!==undefined&&explicit!==false){
      if(helper||!/^\/(?!\/)/.test(explicit))return {verb,route:null,reason:'FORM_SUBMIT_OVERRIDE_UNVERIFIED'};
      return {verb,route:razorPattern(explicit),rawRoute:explicit,dynamic:explicit.includes('@'),razorSegments:razorSegments(explicit),reason};
    }
    if(helper)e={...submitter,attributes:submitter.attributes.filter(a=>!['href','action'].includes(a.name)),tagHelperActive:true};
    else e={...e,tagHelperActive:!!(e.formHelperVerified||e.formHelperSourceCandidate)};
  } else if (interaction !== 'click' || e.tagLower !== 'a') {
    return null;
  } else {
    e={...e,tagHelperActive:!!(e.anchorHelperVerified||e.anchorHelperSourceCandidate)};
  }
  const hasRouteHelper=e.attributes.some(a=>isAspRouteAttr(a.name));
  if (hasRouteHelper && e.tagHelperActive) {
    if(attr(e,'asp-route')!==undefined||attr(e,'asp-all-route-data')!==undefined)return {verb,route:null,reason:'NAMED_ROUTE_UNVERIFIED'};
    if(attr(e,e.tagLower==='form'?'action':'href')!==undefined)return {verb,route:null,reason:'URL_SOURCE_CONFLICT'};
    if((attr(e,'asp-page')!==undefined||attr(e,'asp-page-handler')!==undefined)&&(attr(e,'asp-action')!==undefined||attr(e,'asp-controller')!==undefined))return {verb,route:null,reason:'FORM_HELPER_TARGET_CONFLICT'};
    const pageEndpoint=pageElementEndpoint(e,ui,actions,verb,reason,attr,sources,ambient);
    if(pageEndpoint)return pageEndpoint;
    const controller = attr(e, 'asp-controller')??ambient.controller, action = attr(e, 'asp-action')??ambient.action;
    if (controller && action) {
      const area=attr(e,'asp-area')??ambient.area;
      if(area===null)return {verb,route:null,reason:'AMBIENT_AREA_UNRESOLVED'};
      let targets = actions.filter(a => a.type.name === controller + 'Controller' && (a.method.attributes.find(x=>x.name==='ActionName')?.value || a.method.name) === action && a.verb === verb &&
        projectRoot(sources,a.type.file)===ambient.project&&a.area!==null&&(a.area||'').toLowerCase()===area.toLowerCase());
      const values=Object.fromEntries(e.attributes.filter(a=>a.name.startsWith('asp-route-')).map(a=>[a.name.slice(10),a.value]));
      if (targets.length>1 && targets.every(t=>t.type===targets[0].type&&t.method===targets[0].method)) {
        const suitable=targets.filter(t=>bindGeneratedRoute(t,values,ambient));
        if(suitable.length) targets=[suitable.sort((a,b)=>{
          const count=t=>[...t.route.matchAll(/\{[^}]+\}/g)].length;
          return count(b)-count(a)||a.route.length-b.route.length;
        })[0]];
      }
      if (targets.length === 1) {
        const generated=bindGeneratedRoute(targets[0],values,ambient);
        if(!generated)return {verb,route:null,reason:'ROUTE_GENERATION_UNVERIFIED'};
        return { verb, route: targets[0].route, target: targets[0], ...generated,
          reason: reason + (e.legacyForm ? '_HTML_BEGIN_FORM' : e.legacyActionLink ? '_HTML_ACTION_LINK' : '_TAG_HELPER') };
      }
      return { verb, route: null, reason: 'ACTION_ROUTE_AMBIGUOUS' };
    }
    return { verb, route: null, reason: 'ACTION_ROUTE_AMBIGUOUS' };
  }
  if (hasRouteHelper && !e.tagHelperActive) {
    const literalAttr = attr(e, reason === 'NATIVE_FORM_SUBMIT' ? 'action' : 'href');
    if (literalAttr === undefined) {
      return reason === 'NATIVE_FORM_SUBMIT' ? { verb, route: null, reason: 'FORM_TAGHELPER_UNVERIFIED' } : null;
    }
  }
  const raw = attr(e, reason === 'NATIVE_FORM_SUBMIT' ? 'action' : 'href');
  const helper=urlActionEndpoint(raw,verb,ui,actions,sources,ambient);
  if(helper)return helper;
  if (raw === undefined && reason === 'NATIVE_FORM_SUBMIT') return { verb, route: page ? page.split('?')[0] : null, ...(page&&verb!=='GET'?{rawRoute:page}:{}), reason:page?reason:'AMBIENT_ACTION_UNRESOLVED' };
  if (!raw || raw.startsWith('#') || !/^\/(?!\/)/.test(raw)) return null;
  return { verb, route: razorPattern(raw), dynamic: raw.includes('@'), rawRoute: raw, razorSegments: ui.view.file.endsWith('.cshtml') && razorSegments(raw), reason };
}

function controllerAntiforgeryAttributes(target,types,sources) {
  const root=projectRoot(sources,target.type.file),roots=new Set([root,...sourceProjectClosure(sources)(root)]),seen=new Set();
  const visible=types.filter(t=>!t.metadataOnly&&roots.has(projectRoot(sources,t.file))), result=[],typeAttributes=new Set(),methodAttributes=new Set();
  function visit(type,depth=0){
    if(seen.has(type))return;
    seen.add(type);
    for(const a of type.attributes)if(!typeAttributes.has(a.name)){typeAttributes.add(a.name);result.push({...a,scope:100-depth});}
    for(const base of type.bases||[]){const parent=resolveSourceType(base,type,visible);if(parent)visit(parent,depth+1);}
  }
  visit(target.type);
  let method=target.method, owner=target.owner||target.type,depth=0;
  while(method&&depth<visible.length+1){
    for(const a of method.attributes)if(!methodAttributes.has(a.name)){methodAttributes.add(a.name);result.push({...a,scope:200-depth});}
    if(!method.isOverride)break;
    const exact=method.semantic?.overriddenMethod;
    const parents=[];const visited=new Set();
    function ancestors(type){for(const base of type.bases||[]){const parent=resolveSourceType(base,type,visible);if(parent&&!visited.has(parent)){visited.add(parent);parents.push(parent);ancestors(parent);}}}
    ancestors(owner);
    const matches=parents.flatMap(type=>type.methods.filter(m=>exact?
      type.file===exact.file&&m.column===exact.column:
      m.name===method.name&&JSON.stringify(m.parameterTypes)===JSON.stringify(method.parameterTypes)).map(method=>({type,method})));
    if(matches.length!==1){result.push({name:'AntiforgeryPolicyUnresolved',scope:190-depth});break;}
    owner=matches[0].type;method=matches[0].method;depth++;
  }
  return result;
}

function requiresAntiforgery(target,types,sources){
  const policies=controllerAntiforgeryAttributes(target,types,sources)
    .filter(a=>['IgnoreAntiforgeryToken','ValidateAntiForgeryToken','AutoValidateAntiforgeryToken','AntiforgeryPolicyUnresolved'].includes(a.name))
    .sort((a,b)=>Number(a.order??1000)-Number(b.order??1000)||a.scope-b.scope);
  return policies.length>0&&policies.at(-1).name!=='IgnoreAntiforgeryToken';
}

function routeConstraintsVerified(endpoint, target, ui, types, bindings = []) {
  if (!apiVersionRequestVerified(target, endpoint.route)) return false;
  const versionRoute = apiVersionRoute(target, endpoint.route);
  if (!versionRoute) return false;
  target = { ...target, route: versionRoute };
  const parameters = [...target.route.matchAll(/\{(\w+)(?::([^}=?]+))?(?:=[^}?]+)?(\?)?\}/g)]
    .filter(m=>(m[2]||endpoint.dynamic)&&!(m[3]&&endpoint.routeBindings&&!Object.hasOwn(endpoint.routeBindings,m[1])));
  if (!parameters.length) return true;
  const modelName = /^\s*@model\s+([^\s\r\n]+)/m.exec(ui.view.text)?.[1];
  function expressionType(expression) {
    const coalesce = /^@\(\s*([A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*)+)\s*\?\?\s*([+-]?\d+)\s*\)$/.exec(expression || '');
    if (coalesce) {
      const leftType = expressionType('@(' + coalesce[1].replace(/\?\./g, '.') + ')')?.replace(/^global::/, '').replace(/\?$/, '');
      if (['int', 'System.Int32'].includes(leftType) && routeMatches('/{x:int}', '/' + coalesce[2])) return leftType;
      if (['int', 'long', 'System.Int32', 'System.Int64'].includes(leftType) && routeMatches('/{x:long}', '/' + coalesce[2])) return 'long';
      return null;
    }
    const path = /^@(?:\((\w+(?:\.\w+)*)\)|(\w+(?:\.\w+)*))$/.exec(expression || '');
    if (!path || !modelName || ui.view.modelUnresolved) return null;
    const parts=(path[1] || path[2]).split('.');
    let name = modelName, context=ui.view.modelContext;
    if(parts[0]==='Model'&&/\b(?:var|[A-Za-z_]\w*(?:[.<>?][\w.<>?]*)?)\s+Model\s*(?:=|in\b|;)/.test(ui.view.text))return null;
    const candidates=[...bindings,...(ui.view.razorBindings||[])].filter(b=>b.file===ui.view.file&&b.name===parts[0]&&b.start<=ui.e.offset&&b.end>ui.e.offset);
    if(parts[0]!=='Model') {
      if(candidates.length!==1)return null;
      // Unsupported nested Razor declarations must not inherit an outer
      // variable's type merely because its spelling matches.
      const declarations=[...ui.view.text.matchAll(new RegExp('\\b(?:var|[A-Za-z_]\\w*(?:[.<>?][\\w.<>?]*)?)\\s+'+esc(parts[0])+'\\s*(?:=|in\\b|;)','g'))];
      if(declarations.length!==1)return null;
      const binding=candidates[0];
      if(binding.collection) {
        // Only the direct body is supported. Any intervening nested/closing
        // brace (including ambiguous markup text) stops the binding.
        const collectionType=expressionType('@'+binding.collection);
        name=/^(?:(?:System\.Collections\.Generic\.)?(?:List|IEnumerable|IReadOnlyList|IReadOnlyCollection|ICollection|IList))<([^<>]+)>$/.exec(collectionType || '')?.[1]||collectionType?.match(/^(.+)\[\]$/)?.[1];
      } else name=binding.type;
      if(!name)return null;
    }
    for (const member of parts.slice(1)) {
      const owner=ui.view.resolveModelType(name,context);
      if(!owner)return null;
      const properties = owner.properties.filter(p => p.name === member);
      if (properties.length !== 1) return null;
      name = properties[0].type;
      context=properties[0].usings?properties[0]:owner;
      if((context.aliases||[]).includes(name?.split(/[.<]/)[0]))return null;
    }
    const source=ui.view.resolveModelType(name,context);
    if(source)return source.qualifiedName;
    const collection=/^(.*<)([^<>]+)>$/.exec(name||''),array=/^(.+)\[\]$/.exec(name||'');
    if(collection||array){const inner=ui.view.resolveModelType((collection||array)[collection?2:1],context);if(inner)return collection?collection[1]+inner.qualifiedName+'>':inner.qualifiedName+'[]';}
    return name;
  }
  return parameters.every(([token, name, constraint, optional]) => {
    const index = normalizeRoute(target.route).split('/').indexOf(token);
    const sourceRoute=(endpoint.rawRoute||(!endpoint.dynamic?endpoint.route:null))?.replace(/^https?:\/\/[^/?#]+/i,'');
    const value = endpoint.routeBindings?.[name] ?? (sourceRoute ? normalizeRoute(routePath(sourceRoute)).split('/')[index] : undefined);
    if (value === undefined) return !!optional && !!sourceRoute && routeMatches(target.route,sourceRoute);
    if (!value.includes('@') && !value.includes('{')) return !constraint||routeMatches('/{' + name + ':' + constraint + '}', '/' + value);
    // R19c: a whole unconstrained parameter accepts a single Razor member.
    // Shape equality also proves every literal prefix/suffix segment.
    if (!constraint && !optional && token === '{' + name + '}' && endpoint.razorSegments &&
        routeShape(endpoint.route) === routeShape(target.route) && /^@(?:Model|item)\.[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(value)) return true;
    const type = expressionType(value)?.replace(/^global::/, '');
    const sourceType=ui.view.modelTypes.find(t=>t.qualifiedName===type);
    if(sourceType)return !constraint&&sourceType.kind==='EnumDeclaration'&&!sourceType.syntaxErrors&&!sourceType.preprocessorUncertain;
    if (!constraint) return ['bool','byte','sbyte','short','ushort','int','uint','long','ulong','decimal','double','float',
      'System.Boolean','System.Byte','System.SByte','System.Int16','System.UInt16','System.Int32','System.UInt32','System.Int64','System.UInt64','System.Decimal','System.Double','System.Single'].includes(type)||
      type==='System.Guid'||type==='Guid'&&!types.some(t=>t.name==='Guid')&&!/@using\s+(?:Guid|System)\s*=/.test(ui.view.text)||
      ui.view.modelTypes.some(t=>t.qualifiedName===type&&t.kind==='EnumDeclaration'&&!t.syntaxErrors&&!t.preprocessorUncertain);
    if (constraint === 'int') return ['int', 'System.Int32'].includes(type);
    if (constraint === 'long') return ['int', 'long', 'System.Int32', 'System.Int64'].includes(type);
    if (constraint === 'guid') return !/@using\s+(?:Guid|System)\s*=/.test(ui.view.text)&&(type==='System.Guid'||type==='Guid'&&!types.some(t=>t.name==='Guid'));
    if (constraint === 'bool') return ['bool', 'System.Boolean'].includes(type);
    return false;
  });
}

function actionLink(kind, a, confidence, reasons) {
  if (a.interpositionReasons?.length && ['WEB_ACTION','API_ACTION'].includes(kind)) {
    confidence = Math.min(confidence,.65);
    reasons = [...reasons,...a.interpositionReasons];
  }
  const owner = a.owner || a.type;
  if (a.type.minimalApi) {
    const delegated=a.singleDiDelegationProven || a.minimalRecipe;
    confidence=Math.min(confidence,delegated?.92:.65);
    reasons=reasons.filter(r=>r!=='ATTRIBUTE_ROUTE_UNIQUE').concat(a.minimalRecipe?'MINIMAL_API_RECIPE':delegated?'MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN':'MINIMAL_API_BINDING_UNVERIFIED');
  }
  const registration = a.minimalRegistration;
  // RequestDelegate/HttpContext handlers are outside R54. Unbound method groups
  // retain the pre-R54 ceiling even when their literal route is proven.
  if (a.minimal && (registration?.methodGroup && !a.minimalMethodGroup || registration?.httpContextHandler ||
      registration?.semantic?.target?.parameterTypes?.includes('Microsoft.AspNetCore.Http.RequestDelegate') ||
      [...(a.method.parameterTypes || []), ...(registration?.handlerTarget?.parameterTypes || [])]
        .some(t => ['HttpContext', 'Microsoft.AspNetCore.Http.HttpContext'].includes(t)))) {
    confidence = Math.min(confidence, .65);
    reasons = reasons.filter(r => r !== 'MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN').concat('MINIMAL_API_BINDING_UNVERIFIED');
  }
  if(a.minimal&&!a.minimalMethodGroup)return link(kind,owner.file,a.method.line,a.method.signature,
    owner.syntaxErrors?Math.min(confidence,.35):confidence,
    [...reasons,'MINIMAL_API_LAMBDA_SOURCE',a.method.semantic?.status==='RESOLVED'?'ROSLYN_SEMANTIC_MODEL':a.singleDiDelegationProven||a.minimalRecipe?'ROSLYN_SOURCE_DECLARATION_INDEPENDENT':'TYPE_SEMANTICS_UNVERIFIED'],{method:a.verb,route:routePath(a.route)});
  if (owner !== a.type) reasons = [...reasons, 'INHERITED_ACTION', 'CONTROLLER_TYPE_' + a.type.name];
  if (owner.metadataOnly) return link(kind, owner.file, a.method.line,
    'DLL: ' + owner.assembly + '!' + owner.qualifiedName + '.' + a.method.signature, confidence,
    [...reasons, 'DLL_METADATA', 'DLL_METHOD_IDENTITY', 'DLL_BODY_UNAVAILABLE', a.method.line ? 'PDB_SEQUENCE_POINT' : 'SOURCE_LINE_UNAVAILABLE'], { method: a.verb, route: a.route&&routePath(a.route) });
  return link(kind, owner.file, a.method.line, owner.name + '.' + a.method.signature,
    a.type.syntaxErrors || owner.syntaxErrors ? Math.min(confidence, 0.35) : confidence,
    [...reasons, 'ROSLYN_SYNTAX', a.method.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : a.method.semantic?.sourceIdentity || a.method.sourceActionServicesProven ? 'ROSLYN_SOURCE_DECLARATION_INDEPENDENT' : 'TYPE_SEMANTICS_UNVERIFIED', ...(a.method.sourceActionServicesProven ? ['ACTION_FROM_SERVICES_SOURCE_REGISTERED'] : []), ...(a.type.syntaxErrors ? ['CSHARP_SYNTAX_ERRORS'] : [])],
    { method: a.verb, route: a.route&&routePath(a.route) });
}

// R53 changes only the action label. Incomplete source ancestry retains the
// caller's existing classification and evidence tier.
function sourceControllerActionKind(type, types, sources) {
  const root = projectRoot(sources, type.file);
  const roots = new Set([root, ...sourceProjectClosure(sources)(root)]);
  const visible = types.filter(t => !t.metadataOnly && roots.has(projectRoot(sources, t.file)));
  const owners = [], seen = new Set();
  let frameworkKind = null;
  function visit(owner) {
    if (seen.has(owner) || owner.syntaxErrors || owner.preprocessorUncertain) return false;
    seen.add(owner);
    owners.push(owner);
    for (const raw of owner.bases || []) {
      const parent = resolveSourceType(raw, owner, visible);
      if (parent) {
        if (parent.kind !== 'InterfaceDeclaration' && !visit(parent)) return false;
        continue;
      }
      const base = raw.replace(/^global::/, '');
      if (owner.aliases?.includes(base.split('.')[0]) || visible.some(t => t.name === base || t.qualifiedName === base)) return false;
      if (['ControllerBase', 'Microsoft.AspNetCore.Mvc.ControllerBase', 'ApiController', 'System.Web.Http.ApiController'].includes(base)) frameworkKind = 'API_ACTION';
      else if (['Controller', 'Microsoft.AspNetCore.Mvc.Controller', 'System.Web.Mvc.Controller'].includes(base)) frameworkKind ||= 'WEB_ACTION';
      else return false;
    }
    return true;
  }
  if (!visit(type)) return null;
  if (owners.some(t => t.attributes?.some(a => a.name === 'ApiController'))) return 'API_ACTION';
  return frameworkKind;
}

function httpEntryEvidenceKind(action, types) {
  if (action.minimal || action.legacyApi) return 'API_ACTION';
  if (action.razorPage) return 'WEB_ACTION';
  // The selector proves a transport entry, not the controller's role. A valid
  // source header can retain its bound framework base when unrelated EF calls
  // make the complete project unavailable.
  if (action.method.semantic?.status !== 'RESOLVED' && !action.method.semantic?.sourceIdentity && !action.method.sourceActionServicesProven) return null;
  const base = action.type.semantic?.partialControllerFrameworkBase || action.type.semantic?.bases?.[0];
  if (['Microsoft.AspNetCore.Mvc.ControllerBase', 'System.Web.Http.ApiController'].includes(base)) return 'API_ACTION';
  if (!['Microsoft.AspNetCore.Mvc.Controller', 'System.Web.Mvc.Controller'].includes(base)) return null;
  if (!action.type.attributes.some(a => a.name === 'ApiController')) return 'WEB_ACTION';
  if (base !== 'Microsoft.AspNetCore.Mvc.Controller' ||
      action.type.aliases?.some(a => ['ApiController', 'ApiControllerAttribute', 'Microsoft'].includes(a)) ||
      types.some(t => ['ApiController', 'ApiControllerAttribute'].includes(t.name) && t.qualifiedName !== 'Microsoft.AspNetCore.Mvc.ApiControllerAttribute')) return null;
  return 'API_ACTION';
}

function minimalSingleDiDelegatedCall(candidate, sources, catalog) {
  if (candidate.method.delegatedService && candidate.method.calls.length === 1) return candidate.method.calls[0];
  const fileText = sources.get(candidate.type.file) || '';
  if (catalog.types.some(t => ['Results', 'TypedResults'].includes(t.name) || t.aliases?.some(a => ['Results', 'TypedResults', 'Microsoft'].includes(a))) ||
      /\busing\s+(?:Results|TypedResults|Microsoft)\s*=/.test(fileText)) return null;
  const serviceCalls = (candidate.method.calls || []).filter(c => !['Results', 'TypedResults'].includes(c.receiver));
  if (serviceCalls.length !== 1) return null;
  if (!candidate.method.calls.every(c => c === serviceCalls[0] || ['Results', 'TypedResults'].includes(c.receiver) && /^(?:Ok|NotFound|BadRequest|NoContent|Created|Accepted|Json|StatusCode)$/.test(c.name))) return null;
  const call = serviceCalls[0];
  if (!(candidate.method.accesses || []).every(a => a.receiver === call.receiver && a.name === call.name || ['Results', 'TypedResults'].includes(a.receiver))) return null;
  const params = candidate.method.parameterNames || [], fields = candidate.type.fields || {};
  if (!params.includes(call.receiver) || !Object.hasOwn(fields, call.receiver)) return null;
  if (new RegExp('\\{[*]*' + esc(call.receiver) + '(?:[:?=}]|$)', 'i').test(candidate.route || '')) return null;
  for (const p of params) {
    if (p === call.receiver) continue;
    const rMatch = new RegExp('\\{(' + esc(p) + ')(?::([^}=?]+))?(?:=[^}?]+)?\\??\\}', 'i').exec(candidate.route || '');
    if (!rMatch) return null;
    const pType = (fields[p] || '').replace(/^global::/, '');
    if (rMatch[2] === 'int' && !['int', 'System.Int32'].includes(pType)) return null;
    if (rMatch[2] === 'long' && !['int', 'long', 'System.Int32', 'System.Int64'].includes(pType)) return null;
    if (rMatch[2] === 'guid' && !['Guid', 'System.Guid'].includes(pType)) return null;
    if (rMatch[2] && !['int', 'long', 'guid'].includes(rMatch[2])) return null;
  }
  const exprMatch = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\(([^()]*)\)$/.exec((call.expression || '').trim());
  if (!exprMatch || exprMatch[1] !== call.receiver || exprMatch[2] !== call.name) return null;
  const args = exprMatch[3].trim() ? exprMatch[3].split(',').map(a => a.trim()) : [];
  if (args.length !== call.argumentCount || !args.every(a => params.includes(a) || /^(?:[+-]?\d+(?:\.\d+)?|true|false|null|"(?:\\.|[^"\\])*")$/.test(a))) return null;
  const lambdaSource = (sources.get(candidate.type.file) || '').slice(candidate.type.column);
  const header = /^(?:async\s+)?\(([^)]*)\)\s*=>\s*/.exec(lambdaSource);
  if (!header || header[1].includes('[')) return null;
  const rest = lambdaSource.slice(header[0].length);
  const normCall = call.expression.replace(/\s+/g, '');
  const direct = /^(?:\{\s*return\s+)?(?:await\s+)?(?:Results|TypedResults)\.(?:Ok|Created|Accepted|Json)\s*\(\s*(?:await\s+)?([A-Za-z_]\w*\.[A-Za-z_]\w*\s*\([^()]*\))\s*\)\s*(?:;\s*\})?/.exec(rest);
  if (direct && direct[1].replace(/\s+/g, '') === normCall) return call;
  const twoStmt = /^\{\s*(?:var|[A-Za-z_][\w.?]*)\s+([A-Za-z_]\w*)\s*=\s*(?:await\s+)?([A-Za-z_]\w*\.[A-Za-z_]\w*\s*\([^()]*\))\s*;\s*return\s+([^;{}]+);\s*\}/.exec(rest);
  if (!twoStmt || twoStmt[2].replace(/\s+/g, '') !== normCall || params.includes(twoStmt[1])) return null;
  const v = esc(twoStmt[1]), ret = twoStmt[3].trim();
  const validRet = new RegExp('^(?:(?:Results|TypedResults)\\.\\w+\\s*\\(\\s*' + v + '\\s*\\)|' +
    v + '\\s*(?:!=\\s*null|is\\s+not\\s+null)\\s*\\?\\s*(?:Results|TypedResults)\\.\\w+\\s*\\(\\s*' + v + '\\s*\\)\\s*:\\s*(?:Results|TypedResults)\\.\\w+\\s*\\(\\s*\\)|' +
    v + '\\s*(?:==\\s*null|is\\s+null)\\s*\\?\\s*(?:Results|TypedResults)\\.\\w+\\s*\\(\\s*\\)\\s*:\\s*(?:Results|TypedResults)\\.\\w+\\s*\\(\\s*' + v + '\\s*\\))$');
  return validRet.test(ret) ? call : null;
}

function externalHttpReceiverProven(call, action, sources, catalog) {
  const project = projectRoot(sources, action.type.file);
  if (call.http.typedOwner && (catalog.httpClients || []).some(c => projectRoot(sources,c.file) === project &&
      [action.type.name,action.type.qualifiedName].includes(c.type) && !c.uncertain)) return true;
  // A declared HttpClient field alone can still be null. Only a direct, stable
  // local construction or an activated typed registration establishes a boundary.
  if (!/^[A-Za-z_]\w*$/.test(call.receiver || '') || catalog.types.some(t => t.name === 'HttpClient')) return false;
  const source = sources.get(action.type.file) || '';
  const callAt = source.split('\n').slice(0,call.line - 1).reduce((n,s)=>n+s.length+1,0)+call.column;
  const prefix = csharpCode(source.slice(action.method.column,callAt));
  const receiver = esc(call.receiver);
  const declarations = [...prefix.matchAll(new RegExp('\\b(?:var|(?:System\\.Net\\.Http\\.)?HttpClient)\\s+'+receiver+'\\s*=\\s*new\\s+(?:System\\.Net\\.Http\\.)?HttpClient\\s*\\(\\s*\\)\\s*;', 'g'))];
  if (declarations.length !== 1) return false;
  const declaration = declarations[0];
  return unconditionalCall(prefix,declaration.index) && !new RegExp('\\b'+receiver+'\\b').test(prefix.slice(declaration.index+declaration[0].length));
}

function refitConfiguredOrigin(refit, action, sources, catalog) {
  if (catalog.types.some(t => ['Uri', 'HttpClient'].includes(t.name) || t.methods?.some(m => ['AddRefitClient', 'ConfigureHttpClient'].includes(m.name)))) return null;
  const proj = projectRoot(sources, action.type.file);
  const text = startupText(sources, proj);
  const pattern = /AddRefitClient<\s*([\w.]+)\s*>\s*\(\s*\)\s*\.\s*ConfigureHttpClient\s*\(/g;
  const matched = [];
  let m;
  while ((m = pattern.exec(text)) !== null) {
    const contract = m[1].split('.').at(-1);
    if (contract !== refit.type.name && m[1] !== refit.type.qualifiedName) continue;
    if (!unconditionalCall(text, m.index)) return null;
    const sub = text.slice(m.index);
    const call = sourceCalls(sub, ['ConfigureHttpClient'])[0];
    if (!call || call.args.length !== 1) return null;
    const arg = call.args[0];
    if (/\bif\s*\(|\?/.test(arg)) return null;
    const uris = [...arg.matchAll(/\bBaseAddress\s*=\s*new\s+(?:System\.)?Uri\s*\(\s*"([^"\\]+)"\s*\)/g)];
    if (uris.length !== 1) return null;
    matched.push(uris[0][1]);
  }
  return matched.length === 1 ? matched[0] : null;
}

function resolveProjectConfigOriginValue(sources, proj, configKey) {
  if (!configKey) return null;
  for (const [file, text] of sources) if (file.endsWith('.cs') && projectRoot(sources, file) === proj) {
    const code = csharpCode(text);
    if (/\.\s*GetSection\s*\([^;]*?\)\s*(?:\[[^\]]+\]|\.\s*Value)\s*=/.test(code)) return null;
    const sectionAliases = [...code.matchAll(/\b([A-Za-z_]\w*)\s*=\s*[^;=]*\.\s*GetSection\s*\([^;]*;/g)].map(m => m[1]);
    if (sectionAliases.some(name => new RegExp('\\b' + name + '\\s*(?:\\[[^\\]]+\\]|\\.\\s*Value)\\s*=').test(code))) return null;
    if (/\bnew\s+(?:Microsoft\.Extensions\.Configuration\.)?ConfigurationBuilder\b|\.\s*(?:AddJsonFile|AddEnvironmentVariables|AddUserSecrets|AddInMemoryCollection|AddConfiguration|AddKeyPerFile|AddAzureKeyVault|AddAzureAppConfiguration)\s*(?:<[^>]*>)?\s*\(|\b(?:Configuration|configuration|config|cfg)\s*\[[^\]\r\n]+\]\s*=|\b(?:Configuration|configuration|config|cfg)\s*\.\s*Sources\s*\.\s*(?:Add|Insert|Clear|Remove)\s*\(/.test(code)) return null;
  }
  const values = [];
  let hasBaseConfig = false;
  const readKey = (obj, key) => {
    const entries = new Map();
    const visit = (value, prefix = '') => {
      if (prefix) {
        const normalized = prefix.toLowerCase();
        if (entries.has(normalized)) throw new Error('HTTPCLIENT_CONFIGURATION_INVALID');
        entries.set(normalized, value);
      }
      if (value && typeof value === 'object') {
        for (const [name, child] of Object.entries(value)) visit(child, prefix ? prefix + ':' + name : name);
      }
    };
    visit(obj);
    return entries.get(key.toLowerCase());
  };
  for (const [file, text] of sources) if (/\/appsettings(?:\.[^/]+)?\.json$/i.test('/' + file) && projectRoot(sources, file) === proj) {
    try {
      const parsed = JSON.parse(stripJsonComments(text)), val = readKey(parsed, configKey);
      if (val !== undefined) {
        if (typeof val !== 'string' || !val.trim() || /\$\{[^}]+\}|%[^%]+%/.test(val)) return null;
        values.push(val.trim());
        if (/\/appsettings\.json$/i.test('/' + file)) hasBaseConfig = true;
      }
    } catch {
      return null;
    }
  }
  if (!hasBaseConfig || new Set(values).size !== 1) return null;
  return values[0];
}

function resolveRefitShadowOrigin(refit, action, root, api, constraintsVerified, sources, catalog) {
  const unverified = (typedRegistrationUncertain = false) => ({
    origin: null,
    hasUniqueSourceBaseAddress: false,
    typedRegistrationUncertain,
    origins: api.map(a => ({ action: a, status: 'UNVERIFIED' }))
  });
  if (catalog.types.some(t => ['Uri', 'HttpClient'].includes(t.name) || t.methods?.some(m => ['AddRefitClient', 'ConfigureHttpClient'].includes(m.name)))) return unverified();
  const proj = projectRoot(sources, action.type.file);
  const matchesContract = raw => {
    if (!raw) return false;
    const clean = raw.replace(/^global::/, '').trim();
    return clean === refit.type.qualifiedName || clean.split('.').at(-1) === refit.type.name;
  };
  const projectCode = [...sources].filter(([f]) => f.endsWith('.cs') && projectRoot(sources, f) === proj).map(([, s]) => csharpCode(s)).join('\n');
  const refitCalls = [...projectCode.matchAll(/\bAddRefitClient\s*<\s*([\w.:]+)\s*>\s*\(/g)].filter(m => matchesContract(m[1]));
  const otherHttpClients = (catalog.httpClients || []).filter(c => projectRoot(sources, c.file) === proj && (matchesContract(c.type) || matchesContract(c.contract)));
  const otherRegs = (catalog.registrations || []).filter(r => projectRoot(sources, r.file) === proj && (matchesContract(r.contract) || matchesContract(r.implementation)));
  const totalRegistrations = refitCalls.length + otherHttpClients.length + otherRegs.length;
  if (refitCalls.length !== 1 || otherHttpClients.length > 0 || otherRegs.length > 0) {
    return unverified(totalRegistrations > 1);
  }
  const text = startupText(sources, proj);
  const pattern = /AddRefitClient<\s*([\w.:]+)\s*>\s*\(\s*\)\s*\.\s*ConfigureHttpClient\s*\(/g;
  const matched = [];
  let m;
  while ((m = pattern.exec(text)) !== null) {
    if (!matchesContract(m[1])) continue;
    if (!unconditionalCall(text, m.index)) return unverified();
    const sub = text.slice(m.index);
    const call = sourceCalls(sub, ['ConfigureHttpClient'])[0];
    if (!call || call.args.length !== 1) return unverified();
    const arg = call.args[0];
    if (/\bif\s*\(|\b(?:switch|case)\b|(?<!\?)\?(?![?.])/.test(arg)) return unverified();
    const uris = [...arg.matchAll(/\bBaseAddress\s*=\s*new\s+(?:global::)?(?:System\.)?Uri\s*\(\s*([^)]+?)\s*\)/g)];
    if (uris.length !== 1) return unverified(uris.length > 1);
    const uriArg = uris[0][1].trim();
    const litMatch = /^"([^"\\]+)"$/.exec(uriArg);
    if (litMatch) {
      matched.push(litMatch[1]);
      continue;
    }
    let cfgExpr = uriArg;
    const varId = uriArg.replace(/!$/, '').trim();
    if (/^[A-Za-z_]\w*$/.test(varId)) {
      const decls = [...arg.matchAll(new RegExp('\\b(?:const\\s+string|string\\??|var)\\s+' + esc(varId) + '\\s*=\\s*([^;]+);', 'g'))];
      if (decls.length !== 1) return unverified();
      const afterDecl = arg.slice(decls[0].index + decls[0][0].length);
      if (new RegExp('\\b' + esc(varId) + '\\s*=').test(afterDecl)) return unverified();
      cfgExpr = decls[0][1].trim();
    }
    const idxMatch = /(?:^|[.\s])(?:Configuration|config|cfg|configuration)\s*\[\s*"([^"\\]+)"\s*\]\s*!?(?:\s*\?\?\s*"([^"\\]+)")?$/.exec(cfgExpr);
    const valMatch = /(?:^|[.\s])(?:Configuration|config|cfg|configuration)\s*\.\s*GetValue\s*<\s*(?:string|System\.String)\s*>\s*\(\s*"([^"\\]+)"\s*\)\s*!?(?:\s*\?\?\s*"([^"\\]+)")?$/.exec(cfgExpr);
    const secMatch = /(?:^|[.\s])(?:Configuration|config|cfg|configuration)\s*\.\s*(?:GetSection|GetRequiredSection)\s*\(\s*"([^"\\]+)"\s*\)\s*(?:\[\s*"([^"\\]+)"\s*\]|\.\s*Value\b|\.\s*GetValue\s*<\s*(?:string|System\.String)\s*>\s*\(\s*"([^"\\]+)"\s*\))\s*!?(?:\s*\?\?\s*"([^"\\]+)")?$/.exec(cfgExpr);
    const configKey = idxMatch ? idxMatch[1] : valMatch ? valMatch[1] : secMatch ? ((secMatch[2] || secMatch[3]) ? `${secMatch[1]}:${secMatch[2] || secMatch[3]}` : secMatch[1]) : null;
    const resolvedCfg = resolveProjectConfigOriginValue(sources, proj, configKey);
    if (!resolvedCfg) return unverified();
    matched.push(resolvedCfg);
  }
  if (matched.length !== 1) return unverified(matched.length > 1);
  const origin = matched[0];
  const rawOrigins = api.map(a => ({ action: a, status: httpOriginStatus(origin, a, sources) }));
  const singleCandidate = api.length === 1 ? api[0] : null;
  const callerProject = projectRoot(sources, action.type.file);
  const rootProject = projectRoot(sources, root.type.file);
  const targetProject = singleCandidate ? projectRoot(sources, singleCandidate.type.file) : null;
  const originRes = resolveOriginProject(sources, origin);
  const rawStatus = rawOrigins[0]?.status;
  const workspaceOriginCompatible = Boolean(singleCandidate && (
    rawStatus === 'MATCH' ||
    (rawStatus === 'UNVERIFIED' && originRes && !originRes.matchingProjects.length && !originRes.ambiguous) ||
    (rawStatus === 'MISMATCH' && !originRes?.ambiguous && !originRes?.targetProject && hasOnlyLaunchSettingsOrigin(sources, targetProject))
  ));
  const workspaceRouteUnique = Boolean(
    singleCandidate &&
    constraintsVerified &&
    !singleCandidate.uncertain &&
    !singleCandidate.razorPage &&
    (singleCandidate.minimal || singleCandidate.legacyApi || !singleCandidate.conventional) &&
    callerProject && targetProject && callerProject !== targetProject && rootProject !== targetProject &&
    !isKnownThirdPartyHost(origin) &&
    workspaceOriginCompatible
  );
  return {
    origin,
    hasUniqueSourceBaseAddress: true,
    typedRegistrationUncertain: false,
    origins: workspaceRouteUnique ? [{ action: singleCandidate, status: 'MATCH' }] : rawOrigins
  };
}

function workspaceApiRouteUnresolved(targetRoute, origin, types, sources, actions) {
  if (!targetRoute || typeof targetRoute !== 'string') return false;
  // A configured host alone cannot prove that a matching source API is external.
  // R41 closes unresolved workspace routes using source prefixes/controller names.
  const rawUrl = origin || (/^\/?https?:\/\//i.test(targetRoute) ? targetRoute.replace(/^\/+/, '') : null);
  const originResolution = rawUrl ? resolveOriginProject(sources, rawUrl) : null;
  const explicitExternalOrigin = Boolean(originResolution?.external && originResolution.parsedOrigin && originResolution.parsedOrigin.host !== 'localhost');
  const unresolvedTypeIndex = getTypeIndexes(types);
  function typeHierarchy(type, seen = new Set()) {
    if (!type || seen.has(type)) return [];
    seen.add(type);
    return [type, ...(type.bases || []).flatMap(base => {
      const exact = unresolvedTypeIndex.byQualifiedName.get(base);
      const candidates = (exact && exact.length) ? exact : (unresolvedTypeIndex.byName.get(base) || []);
      return candidates.filter(t => t.kind !== 'InterfaceDeclaration').flatMap(t => typeHierarchy(t, seen));
    })];
  }
  const apiControllers = types.filter(type => {
    if (type.kind !== 'ClassDeclaration' || type.isAbstract || type.metadataOnly) return false;
    const owners = typeHierarchy(type);
    if (owners.some(t => t.attributes?.some(a => a.name === 'NonController'))) return false;
    const isApi = owners.some(t =>
      t.attributes?.some(a => a.name === 'ApiController') ||
      (t.bases || []).some(b => /(?:^|\.)(?:ControllerBase|ApiController)$/.test(b))
    );
    if (!isApi) return false;
    return owners.some(t =>
      (t.attributes || []).some(a => ['Route', 'RoutePrefix'].includes(a.name)) ||
      (t.methods || []).some(m => (m.attributes || []).some(a =>
        a.name === 'Route' || (/^(?:Http)?(?:Get|Post|Put|Delete|Patch|Head|Options)$/i.test(a.name) && a.hasArguments)
      ))
    );
  });
  if (!apiControllers.length) return false;
  const cleanTarget = routePath(targetRoute.replace(/^\/?https?:\/\/[^/?#]+/i, ''));
  const targetSegs = normalizeRoute(cleanTarget).split('/').filter(Boolean).map(s => s.toLowerCase());
  if (!targetSegs.length) return false;

  const constStrings = new Map();
  const pendingConsts = [];
  for (const [file, text] of sources) {
    if (!file.endsWith('.cs')) continue;
    const code = csharpCode(text);
    const classBlocks = [...code.matchAll(/\bclass\s+([A-Za-z_]\w*)[^{]*\{/g)];
    for (const m of code.matchAll(/\bconst\s+string\s+([A-Za-z_]\w*)\s*=\s*([^;]+);/g)) {
      const name = m[1], expr = m[2].trim();
      const enclosingClass = classBlocks.filter(c => c.index < m.index).at(-1)?.[1];
      const lit = /^"([^"\\]*)"$/.exec(expr);
      if (lit) {
        constStrings.set(name, lit[1]);
        if (enclosingClass) constStrings.set(enclosingClass + '.' + name, lit[1]);
      } else {
        pendingConsts.push({ name, enclosingClass, expr });
      }
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const item of pendingConsts) {
      const parts = item.expr.split('+').map(p => p.trim());
      const resolvedParts = parts.map(p => {
        const lit = /^"([^"\\]*)"$/.exec(p);
        if (lit) return lit[1];
        return constStrings.get(p) ?? (item.enclosingClass ? constStrings.get(item.enclosingClass + '.' + p) : undefined);
      });
      if (resolvedParts.every(v => typeof v === 'string')) {
        const val = resolvedParts.join('');
        constStrings.set(item.name, val);
        if (item.enclosingClass) constStrings.set(item.enclosingClass + '.' + item.name, val);
      }
    }
  }
  function resolveRouteAttrExpr(owner, attr) {
    if (typeof attr.value === 'string') return attr.value;
    const lineText = (sources.get(owner.file) || '').split('\n')[attr.line - 1] || '';
    const m = /\bRoute(?:Prefix)?\s*\(\s*([^)]+?)\s*\)/.exec(lineText);
    if (!m) return null;
    const parts = m[1].split('+').map(p => p.trim());
    const resolved = parts.map(p => {
      const lit = /^"([^"\\]*)"$/.exec(p);
      if (lit) return lit[1];
      return constStrings.get(p) ?? constStrings.get(owner.name + '.' + p);
    });
    return resolved.every(v => typeof v === 'string') ? resolved.join('') : null;
  }

  const kebab = s => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  const stripVer = s => s.replace(/[-_]?v\d+(?:\.\d+)?$/i, '');
  const isVerSeg = s => /^v\d+(?:\.\d+)?$/i.test(s) || /apiversion|\{version/i.test(s);

  for (const ctrl of apiControllers) {
    const owners = typeHierarchy(ctrl);
    const raw1 = ctrl.name.replace(/(?:Api)?Controller$/i, '');
    const raw2 = ctrl.name.replace(/Controller$/i, '');
    const ctrlNames = new Set([raw1, raw2, kebab(raw1), kebab(raw2)].map(s => s.toLowerCase()).filter(Boolean));
    const controllerNameMatch = targetSegs.some(seg => ctrlNames.has(seg) || ctrlNames.has(stripVer(seg)));

    const area = (controllerArea(ctrl, types) || '').toLowerCase();
    const templates = [];
    let hasUnresolvedAttr = false;
    for (const owner of owners) {
      for (const a of owner.attributes || []) {
        if (!['Route', 'RoutePrefix'].includes(a.name)) continue;
        const val = resolveRouteAttrExpr(owner, a);
        if (typeof val === 'string') templates.push(val);
        else hasUnresolvedAttr = true;
      }
    }
    for (const a of actions.filter(x => x.type === ctrl && x.route)) templates.push(a.route);
    if (hasUnresolvedAttr && targetSegs[0] === 'api') return true;
    // A proven external origin with a known incompatible literal prefix stays external.
    if (controllerNameMatch && (!explicitExternalOrigin || hasUnresolvedAttr || !templates.length)) return true;

    for (const tmpl of templates) {
      const expanded = tmpl.replace(/\[area\]/gi, area).replace(/\[controller\]/gi, raw2.toLowerCase());
      const tmplSegs = normalizeRoute(routePath(expanded)).split('/').filter(Boolean).map(s => s.toLowerCase());
      if (!tmplSegs.length) continue;
      if (targetSegs.length >= 2 && tmplSegs.length >= 2 && targetSegs[0] === tmplSegs[0]) {
        const t1 = targetSegs[1], c1 = tmplSegs[1];
        if (t1 === c1 || stripVer(t1) === stripVer(c1) || (isVerSeg(t1) && isVerSeg(c1))) return true;
      } else if (tmplSegs.length === 1 && (targetSegs[0] === tmplSegs[0] || stripVer(targetSegs[0]) === stripVer(tmplSegs[0]))) {
        return true;
      }
    }
  }
  return false;
}

function resolveRefitBaseRoutes(refit, action, sources, catalog) {
  if (catalog.types.some(t => ['Uri', 'HttpClient'].includes(t.name) || t.methods?.some(m => ['AddRefitClient', 'ConfigureHttpClient'].includes(m.name)))) return [];
  const proj = projectRoot(sources, action.type.file);
  const text = startupText(sources, proj);
  const pattern = /AddRefitClient<\s*([\w.]+)\s*>\s*\(\s*\)\s*\.\s*ConfigureHttpClient\s*\(/g;
  const matched = [];
  let m;
  while ((m = pattern.exec(text)) !== null) {
    const contract = m[1].split('.').at(-1);
    if (contract !== refit.type.name && m[1] !== refit.type.qualifiedName) continue;
    if (!unconditionalCall(text, m.index)) return [];
    const sub = text.slice(m.index);
    const call = sourceCalls(sub, ['ConfigureHttpClient'])[0];
    if (!call || call.args.length !== 1) return [];
    const arg = call.args[0];
    if (/\bif\s*\(|\?/.test(arg)) return [];
    const uris = [...arg.matchAll(/\bBaseAddress\s*=\s*new\s+(?:System\.)?Uri\s*\(\s*"([^"\\]+)"\s*\)/g)];
    if (uris.length !== 1) return [];
    matched.push(uris[0][1]);
  }
  if (matched.length !== 1) return [];
  const parsed = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?$/i.exec(matched[0]);
  if (!parsed || !parsed[2] || parsed[2].replace(/\/+$/, '') === '') return [];
  const originRes = resolveOriginProject(sources, parsed[1]);
  if (originRes.ambiguous || originRes.external || originRes.matchingProjects.length > 1) return [];
  const combinedRoute = normalizeRoute(parsed[2].replace(/\/+$/, '') + '/' + refit.route.replace(/^~?\/+/, ''));
  return [{ combinedRoute, targetProject: originRes.matchingProjects[0] || null }];
}

// Read-only shadow export. Copies only transport analysis fields; no scores,
// source bodies, configuration payloads or resolver objects escape the mapper.
export function exportHttpResolution(sources, input) {
  const action = a => ({ projectId: projectRoot(sources, a.type.file), file: (a.owner || a.type).file,
    line: a.method.line, symbol: (a.owner || a.type).name + '.' + a.method.signature,
    verb: a.verb, template: a.route, order: a.order ?? null,
    registrationOrder: a.registrationOrder ?? null, orderUnverified: !!a.orderUnverified,
    registrationKind: a.minimal ? 'MINIMAL_API' : a.conventional ? 'CONVENTIONAL' : 'ATTRIBUTE',
    registrationSource: { file: (a.registration || a.minimalRegistration)?.file ?? (a.owner || a.type).file,
      line: (a.registration || a.minimalRegistration)?.line ?? a.method.line },
    constraints: JSON.parse(JSON.stringify(a.constraints || {})),
    version: a.apiVersion ? { ...a.apiVersion, versions: [...(a.apiVersion.versions || [])] } : null,
    uncertain: !!a.uncertain, syntaxOnly: !!(a.fallback && !a.proven),
    interposition: [...(a.interpositionReasons || [])] });
  const request = input.request || {};
  const row = { family: input.family, projectId: projectRoot(sources, input.file || '') ?? null,
    file: input.file ?? null, line: input.line ?? null, clientKey: input.clientKey ?? null,
    request: { verb: request.verb ?? null, template: request.route ? routePath(request.route) : null,
      origin: parseNormalizedOrigin(request.origin)?.browserKey ?? null, dynamic: !!request.dynamic,
      activationUncertain: !!request.activationUncertain, basePathMismatch: !!request.basePathMismatch,
      typedRegistrationUncertain: !!request.typedRegistrationUncertain,
      sourceBaseAddress: !!request.hasUniqueSourceBaseAddress, pathTypes: [...(request.pathTypes || [])] },
    semanticUnverified: input.semanticUnverified === true,
    candidates: (input.candidates || []).map(action), selected: (input.selected || []).map(action),
    origins: (input.origins || []).map(o => ({ target: action(o.action), status: o.status })),
    constraintsVerified: input.constraintsVerified === true,
    corsRequired: !!request.corsRequest, corsAllowed: request.corsAllowed === true,
    corsBlocked: request.corsBlocked === true, corsReason: request.corsReason ?? null,
    corsResponseReason: request.corsResponseReason ?? null,
    corsResponseReadable: input.corsAnalysis?.responseReadable ?? null,
    handlerReasons: [...(input.handlerReasons || [])],
    handlerChain: (input.handlerChain || []).map(h=>({...h,clients:[...h.clients],types:[...h.types]})),
    refit: input.refit ? action(input.refit) : null,
    bindings: (input.bindings || []).map(l => ({ kind: l.kind, file: l.file ?? null,
      line: l.line ?? null, symbol: l.symbol ?? null })) };
  const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
  return freeze(row);
}

/** Read-only render resolver projection. No source text, scores or customer values escape. */
export function exportRenderResolution(context, links = []) {
  const {scope, roots = [], pageActions = [], ui, components = [], action, uncertain = false} = context;
  const target = a => ({file:a.type.file,line:a.method.line,symbol:a.type.name+'.'+a.method.signature,
    pageModel:a.razorPage===true,handler:a.handler ?? null,renderViewFile:a.renderViewFile ?? null,renderName:a.renderName ?? null,
    sourceBound:a.method.semantic?.status==='RESOLVED'||a.method.semantic?.sourceIdentity===true,
    calls:a.method.calls.map(c=>({name:c.name,line:c.line,returnsResult:c.returnsResult===true,
      frameworkViewResult:c.returnsResult===true&&['View','PartialView'].includes(c.name)&&(!c.receiver||c.receiver==='this'),
      unreachable:c.executionUnreachable===true})),metadataOnly:a.type.metadataOnly===true});
  const row={mode:action?'ACTION':'UI',projectId:context.projectId ?? null,roots:roots.map(v=>v.file),actions:pageActions.map(target),
    action:action?target(action):null,uncertain,
    ownDownstream:context.ownDownstream===true,
    directComponentCall:context.directComponentCall===true,
    warnings:unique([...(context.filteredScopeWarnings ?? scope.warnings),...(context.warnings||[])]),
    views:scope.reachable.map(({view,depth,path})=>({file:view.file,line:1,depth,
      path:(path||[]).map(p=>({file:p.view.file,offset:p.offset ?? null,component:p.component===true})),
      references:view.references.map(r=>({name:r.name ?? null,component:r.component===true,dynamic:r.dynamic===true,offset:r.offset ?? null})),
      metadataCount:view.metadataReferences.length})),
    layoutDecisions:(scope.layoutDecisions||[]).map(d=>({file:d.file,starts:[...d.starts],type:d.type,name:d.name ?? null})),
    layoutEdges:scope.layoutEdges.map(e=>({parent:e.root,child:e.layout})),
    renderEdges:scope.renderEdges.map(e=>({parent:e.parent,child:e.child,component:e.component===true,offset:e.offset ?? null,
      mainPath:e.mainPath!==false,mainPathReason:e.mainPathReason ?? null})),
    selected:ui?{file:ui.view.file,line:ui.e.line,unique:true}:null,
    candidateViews:[...(context.candidateViews||[])],
    uninspectedViews:[...(context.uninspectedViews||[])],
    helpers:(context.helpers||[]).map(h=>({...h})),
    components:components.map(c=>({...target(c),mainPath:c.mainPath!==false,mainPathReason:c.mainPathReason ?? null})),
    compositionUncertain:context.compositionUncertain!==false,
    sideBranchCompositionUncertain:context.sideBranchCompositionUncertain===true,
    unresolvedComponentRefs:(context.renderRead?.unresolvedComponentRefs||[]).map(c=>({...c})),
    compositionComponents:(context.compositionComponents||[]).map(c=>({
      ...target(c),renderOffset:c.renderOffset,selectionVerified:true,
      mainPath:c.mainPath!==false,mainPathReason:c.mainPathReason ?? null,viewUncertain:c.viewUncertain===true})),
    bindings:links.filter(l=>['UI','VIEW_COMPONENT','TAG_HELPER','WEB_ACTION','API_ACTION'].includes(l.kind)).map(l=>({
      kind:l.kind,file:l.file ?? null,line:l.line ?? null,symbol:l.symbol ?? null}))};
  const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
  return freeze(row);
}

/** Read-only projection of already computed UI/JS resolution; never reparses or scores. */
export function exportUijsResolution(context, links = []) {
  const c = context || {}, ui = c.ui;
  const form=ui&&c.submit ? formFor(ui) : null;
  const binding = l => ({kind:l.kind,file:l.file ?? null,line:l.line ?? null,symbol:l.symbol ?? null});
  const request = e => ({verb:e.verb ?? null,template:e.route ? routePath(e.route) : null,
    origin:parseNormalizedOrigin(e.origin)?.browserKey ?? null,dynamic:!!e.dynamic,
    parameterBinding:!!e.parameterBinding,razorSegments:!!e.razorSegments,external:!!e.external,
    ambiguousOrigin:!!e.ambiguousOrigin});
  const row = {projectId:c.projectId ?? null,candidateCount:c.candidateCount ?? 0,
    selected:ui ? {file:ui.view.file,line:ui.e.line,tag:ui.e.tagLower,dynamic:!!ui.dynamic,
      templateSourceUnique:c.candidateCount===1&&(c.selectionReasons||[]).includes('SELECTOR_TEMPLATE_SOURCE_UNIQUE')&&
        !(c.selectionReasons||[]).includes('SELECTOR_LOOP_REPLICATED')} : null,
    selectionReasons:[...(c.selectionReasons || [])],
    pageResolved:c.pageResolved===true,warnings:[...(c.scope?.warnings || [])],
    form:form?{file:ui.view.file,line:form.line,emptyAction:attr(form,'action')===''}:null,
    handlers:(c.handlers || []).map(({handler:h,binding:b,result})=>({binding:binding(b),
      registration:{file:h.file,line:h.registrationLine},inline:!!h.inline,jquery:!!h.jquery,vanilla:!!h.vanilla,
      rootVerified:h.rootVerified!==false,libraryVerified:!h.jquery||!!h.jqueryLoaded,
      active:!h.activation||h.activation==='JQUERY_REGISTRATION_ACTIVE',
      sourceVerified:!h.targetUnresolved&&!h.namedAmbiguous&&!h.targetSyntaxError&&!h.targetMarkupUnverified&&
        h.markupVerified!==false&&!h.renderUnverified&&!h.receiverUnverified&&h.ast.getSourceFile().parseDiagnostics.length===0,
      inspected:!!result,unknown:[...(result?.unknown || [])],
      actions:(result?.actions || []).map(a=>({...binding({...a,kind:'ACTION'}),model:a.reason,local:!!a.localUi,
        conditional:!!a.conditionalScript})),requests:(result?.endpoints || []).map(request)})),
    defaultRequest:c.native ? request(c.native) : null,
    requests:(c.endpoints || []).map(request),unknown:[...(c.uncertainty || [])],
    bindings:links.filter(l=>['UI','HANDLER','FORM','ACTION','ENDPOINT'].includes(l.kind)).map(binding)};
  const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
  return freeze(row);
}

export function createConfidenceMapper(sources, options = {}) {
  const rootOf = createProjectRootLookup(sources);
  const viewLocationPolicy = createViewLocationPolicy(sources);
  if (!options._r56Pass && options.semantic && options.metadata?.targetFrameworkReferencePacksRoot) {
    // R56 is additive, like R47/R49: exact contracts may refine an existing
    // source anchor, but incompatible legacy package binaries cannot erase an
    // already supported result or discover a new branch through this rule.
    const shared = { ...options, _r56Pass:true };
    const exactRoots = new Set();
    const candidate = createConfidenceMapper(sources, { ...shared, onCatalog: c => {
      for (const p of c.semanticProjects || []) if (p.referenceSource === 'TARGET_FRAMEWORK_REFERENCE_PACK') exactRoots.add(rootOf(p.file));
      options.onCatalog?.(c);
    } });
    if (!exactRoots.size) return candidate;
    const baseline = createConfidenceMapper(sources, { ...shared, _r56Baseline:true, onCatalog:undefined, onEfModel:undefined });
    const shape = l => JSON.stringify(Object.keys(l).filter(k=>!['confidence','reasons'].includes(k)).sort().map(k=>[k,l[k]]));
    return input => {
      const old = baseline(input), next = candidate(input), candidates = new Map();
      for (const l of next.links) { const key = shape(l); candidates.set(key,candidates.has(key)?null:l); }
      let upgraded = false;
      for (const l of old.links) {
        const c = candidates.get(shape(l));
        if (c && c.confidence > l.confidence) {
          l.confidence = c.confidence; l.reasons = [...c.reasons]; upgraded = true;
        } else if (l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED') && l.file && exactRoots.has(rootOf(l.file))) {
          // The exact TFM inventory is proven independently of package symbol
          // resolution. Keep the old score and all its other evidence limits.
          l.reasons = unique([...l.reasons.filter(r=>r!=='TARGET_FRAMEWORK_SUBSTITUTED'), 'TARGET_FRAMEWORK_REFERENCE_PACK']);
        }
      }
      return upgraded ? finish(old.id,old.links,old.endpoint) : old;
    };
  }
  if (!options._r49Pass && options.semantic && (options.metadata?.r49Baseline || options.metadata?.semanticBinaries?.some(b => b.evidence === 'PACKAGE_VERSION_SUBSTITUTED' && b.substitutions?.length))) {
    const shared = { ...options, _r49Pass: true };
    const candidate = createConfidenceMapper(sources, shared);
    const original = createConfidenceMapper(sources, { ...shared, onCatalog: undefined, onEfModel: undefined,
      metadata: options.metadata.r49Baseline || { ...options.metadata, semanticBinaries: options.metadata.semanticBinaries.filter(b => b.evidence !== 'PACKAGE_VERSION_SUBSTITUTED'),
        warnings: [...(options.metadata.warnings || []).filter(w => w.code !== 'PACKAGE_VERSION_SUBSTITUTED' && w.code !== 'PACKAGE_REFERENCE_PACK'),
          ...(options.metadata.warnings || []).filter(w => w.code === 'PACKAGE_VERSION_SUBSTITUTED').map(w => ({code:'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE',file:w.file,reference:w.reference}))] } });
    // Metadata may qualify a DbSet's type or add a proven CRUD op. These
    // are evidence refinements of the same unique source anchor; the baseline
    // still owns every public field, including its original symbol/op display.
    const shape = l => JSON.stringify([l.kind,l.file,l.line,
      l.kind === 'DBSET' ? l.symbol?.replace(/\b(?:[A-Za-z_]\w*\.)+([A-Za-z_]\w*)/g,'$1') : l.symbol,l.role || null]);
    return input => {
      const old = original(input), next = candidate(input), byShape = new Map();
      // A refinement cannot certify the parent while dropping a newly inspected
      // component/effect branch. Exact R55 inputs are present in both universes.
      const oldShapes = new Set(old.links.map(shape));
      if (next.links.some(l => l.kind === 'VIEW_COMPONENT' && l.reasons.some(r => r.startsWith('COMPILED_COMPONENT_')) && !oldShapes.has(shape(l)))) return old;
      for (const l of next.links) { const key = shape(l); byShape.set(key, byShape.has(key) ? null : l); }
      let changed = false;
      for (const l of old.links) {
        const c = byShape.get(shape(l));
        if (c && c.confidence > l.confidence) {
          l.confidence = c.confidence; l.reasons = unique([...c.reasons]); changed = true;
        } else if (c && c.confidence === l.confidence && c.reasons.includes('PACKAGE_VERSION_SUBSTITUTED')) {
          // A separately unresolved DI/provider contract can retain the same
          // low score after the source symbol is proven. Do not keep a stale
          // symbol-chain rejection from the baseline in that case. Existing
          // high evidence retains its original reasons and public fields.
          l.reasons = l.confidence < .9 && c.reasons.includes('ROSLYN_SEMANTIC_MODEL') ? unique([...c.reasons]) :
            unique([...l.reasons, ...c.reasons.filter(r => r === 'PACKAGE_VERSION_SUBSTITUTED' || r === 'PACKAGE_MAJOR_SUBSTITUTED' || r === 'PACKAGE_REFERENCE_PACK')]);
        }
      }
      return changed ? finish(old.id, old.links, old.endpoint) : old;
    };
  }
  const catalogOptions = { semantic: !!options.semantic, binaries: options.metadata?.semanticBinaries || [], knownApiBlocked:options.metadata?.knownApiBlocked || [],
    referencePacksRoot: options._r56Baseline ? null : options.metadata?.targetFrameworkReferencePacksRoot,
    // Use discovery's package closure, including dependencies and metapackages
    // with no DLL of their own. Direct catalog callers retain asset inference.
    missingPackageProjects: options.metadata?.warnings?.filter(w => w.code === 'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE').map(w => w.file),
    disablePartialBindings: options._r47Baseline === true, progress: options.progress };
  const catalog = options._catalog || (options.catalogBuilder || buildConfidenceCatalog)(sources, catalogOptions), { types } = catalog;
  options.onCatalog?.(catalog);
  let efModel = options.efModel;
  if (options.semantic && efModel === undefined) {
    try { efModel = buildEfModel(sources, { binaries: options.metadata?.semanticBinaries || [], progress: options.progress }); }
    catch { efModel = { version: 'trace-efmodel/1', status: 'UNAVAILABLE', projects: [], contexts: [], mappings: [], methods: [] }; }
  }
  options.onEfModel?.(efModel);
  if (!options._r47Pass && catalog.semanticProjects?.some(p => p.status === 'PACKAGE_REFERENCES_PARTIAL')) {
    // The pre-R47 evidence universe owns topology and every existing high
    // claim. Local partial bindings can only improve an identical existing
    // link; they cannot discover a new branch or replace source coordinates.
    const originalCatalog = buildConfidenceCatalog(sources, { ...catalogOptions, disablePartialBindings: true });
    const shared = { ...options, efModel, onCatalog: undefined, onEfModel: undefined, _r47Pass: true };
    const originalMapper = createConfidenceMapper(sources, { ...shared, _r47Baseline: true, _catalog: originalCatalog });
    let partialMapper;
    const shape = l => JSON.stringify(Object.keys(l).filter(k => !['confidence', 'reasons'].includes(k)).sort().map(k => [k, l[k]]));
    const partialRoots = new Set(catalog.semanticProjects.filter(p => p.status === 'PACKAGE_REFERENCES_PARTIAL').map(p => rootOf(p.file)));
    const rejectionFor = (l, candidate) => {
      let owners = types.filter(t => t.file === l.file);
      if (l.kind === 'UI') {
        const view = /\/Views\/([^/]+)\/([^/.]+)\.cshtml$/.exec(l.file || '');
        if (view) owners = (getTypeIndexes(types).byName.get(view[1] + 'Controller') || []).filter(t =>
          rootOf(t.file) === rootOf(l.file));
        const methods = owners.flatMap(t => t.methods.filter(m => m.name === view?.[2]).map(m => ({ file: t.file, column: m.column })));
        const codes = (catalog.partialRejections || []).filter(r => methods.some(m => m.file === r.file && m.column === r.column)).map(r => r.reason);
        if (codes.length) return unique(codes);
      }
      const methods = owners.flatMap(t => t.methods.filter(m => m.line === l.line || l.symbol?.startsWith(t.name + '.' + m.name + '(')));
      const callLines = l.reasons.filter(r => /^CALL_SITE_LINE_\d+$/.test(r)).map(r => Number(r.slice('CALL_SITE_LINE_'.length)));
      const callName = /\.([^.()]+)\(/.exec(l.symbol || '')?.[1];
      const calls = owners.flatMap(t => t.methods.flatMap(m => m.calls.filter(c => c.name === callName && callLines.includes(c.line))));
      const codes = (catalog.partialRejections || []).filter(r => r.file === l.file &&
        (methods.some(m => m.column === r.column) || calls.some(c => c.line === r.line && c.column === r.character))).map(r => r.reason);
      if (codes.length) return unique(codes);
      if (candidate?.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')) return ['PACKAGE_PARTIAL_REJECTED_DI_REGISTRATION_UNVERIFIED'];
      return [candidate ? 'PACKAGE_PARTIAL_REJECTED_EVIDENCE_GUARD' : 'PACKAGE_PARTIAL_REJECTED_NOT_EVALUATED_PATH'];
    };
    return input => {
      const original = originalMapper(input);
      const eligible = l => l.confidence > 0 && l.confidence <= .88 &&
        !['REFIT', 'DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind) &&
        // Source symbol binding does not certify a container's TagHelper
        // activation/output contract. Preserve that independent review cap.
        !l.reasons.includes('TAG_HELPER_CONTAINER_UNVERIFIED') &&
        l.reasons.some(r => ['SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE', 'TYPE_SEMANTICS_UNVERIFIED', 'HTTP_ENTRY_ACTION_KIND_UNVERIFIED'].includes(r));
      if (!original.links.some(eligible)) return original;
      partialMapper ??= createConfidenceMapper(sources, { ...shared, _catalog: catalog });
      const partial = partialMapper(input), candidates = new Map();
      for (const l of partial.links) {
        const key = shape(l);
        candidates.set(key, candidates.has(key) ? null : l);
      }
      let upgraded = false;
      for (const l of original.links) {
        const candidate = eligible(l) && candidates.get(shape(l));
        if (candidate?.confidence >= .92 && candidate.reasons.includes('PACKAGE_REFERENCES_PARTIAL')) {
          l.confidence = .92;
          l.reasons = unique([...candidate.reasons]);
          upgraded = true;
        } else if (eligible(l) && l.file && partialRoots.has(rootOf(l.file))) {
          l.reasons = unique([...l.reasons, ...rejectionFor(l, candidate)]);
        }
      }
      return upgraded ? finish(original.id, original.links, original.endpoint) : original;
    };
  }
  inferAdoReaderTypes(catalog, sources);
  const conflictFiles = new Set();
  const routeAttributes = attributes => JSON.stringify(attributes.filter(a => /^(Route|Http(Get|Post|Put|Delete|Patch|Head|Options))$/.test(a.name)).map(a => [a.name, a.value]).sort());
  for (const source of types) for (const binary of options.metadata?.types || []) if (source.qualifiedName === binary.qualifiedName) {
    if (routeAttributes(source.attributes) !== routeAttributes(binary.attributes)) conflictFiles.add(source.file);
    for (const method of source.methods) {
      const matches = binary.methods.filter(m => m.name === method.name && m.parameterCount === method.parameterCount);
      if (matches.length === 1 && routeAttributes(method.attributes) !== routeAttributes(matches[0].attributes)) conflictFiles.add(source.file);
    }
  }
  for (const assembly of options.metadata?.assemblies || []) for (const item of assembly.razorItems || []) for (const checksum of item.checksums || []) {
    const algorithm = /^(SHA1|SHA256)$/i.test(checksum.algorithm) ? checksum.algorithm.toLowerCase() : null;
    const path = checksum.path?.replace(/^~?\//, '');
    const files = [...sources.keys()].filter(f => path && (f === path || f.endsWith('/' + path)));
    for (const file of files) if (algorithm && createHash(algorithm).update(sources.get(file)).digest('hex').toLowerCase() !== checksum.checksum?.toLowerCase()) conflictFiles.add(file);
  }
  types.push(...(options.metadata?.types || []).filter(t => !types.some(s => !s.metadataOnly && s.qualifiedName === t.qualifiedName)));
  const interposition = createInterpositionGuards(catalog,sources);
  const appendBackend = createBackendMapper(catalog, sources, { link, missing, efModel, onDataAnalysis: options.onDataAnalysis, interposition });
  inferAdoAdapterFacts(catalog,sources);
  const { actions, refits } = routes(types,sources,catalog);
  for(const action of actions.filter(a=>a.legacyApi)){
    bindWebApiParameters(action,sources,catalog);
    const registrations=webApiRegistrations(catalog,sources,action.type);
    action.uncertain=!webApiBase(action.type,types,sources)||registrations.length!==1||!registrations[0].attributes;
  }
  actions.push(...conventionalWebApiActions(catalog,sources));
  actions.push(...conventionalActions(catalog,sources));
  const razorPageIssues=new Map();
  actions.push(...razorPageActions(catalog,sources,razorPageIssues));
  const minimal = minimalActions(catalog);
  // Keep proven route identity; enrich only when the lambda body contains a continuation beyond Results/TypedResults.
  for (const candidate of catalog.minimalEndpoints || []) {
    if (!candidate.method.parameterCount) continue;
    const hasContinuation = candidate.method.calls.some(c => c.receiver && !['Results', 'TypedResults'].includes(c.receiver)) ||
      candidate.method.accesses.some(a => a.receiver && !['Results', 'TypedResults'].includes(a.receiver));
    if (!hasContinuation) continue;
    const index = minimal.findIndex(a => a.type.file === candidate.type.file && a.method.column === candidate.method.column && a.route === candidate.route && a.verb === candidate.verb);
    if (index >= 0) {
      const route=minimal[index], call=minimalSingleDiDelegatedCall(candidate, sources, catalog);
      const receiver=call ? (getTypeIndexes(catalog.types).byEither.get(call.receiverType) || []) : [];
      const registrations=receiver.length===1 ? catalog.registrations.filter(r=>rootOf(r.file)===rootOf(candidate.type.file) &&
        [receiver[0].name,receiver[0].qualifiedName].includes(r.contract)) : [];
      const singleDiDelegationProven=!!call && !route.uncertain && !route.fallback &&
        (call.semantic?.status==='RESOLVED'||call.semantic?.sourceInterfaceBound||call.semantic?.sourceSignatureBound) && registrations.length===1 &&
        !registrations[0].uncertain && !registrations[0].bindingUnverified;
      const aliases = [...(sources.get(candidate.type.file) || '').matchAll(/^\s*(?:global\s+)?using\s+([A-Za-z_]\w*)\s*=/gm)].map(m => m[1]);
      const minimalRecipe = minimalBodyRecipe(candidate, route, catalog, sources, appendBackend);
      minimal[index] = {...candidate, apiVersion:route.apiVersion, minimalRegistration:route.minimalRegistration, type:{aliases, ...candidate.type}, uncertain:route.uncertain, fallback:route.fallback, proven:minimalRecipe, singleDiDelegationProven, minimalRecipe};
    }
  }
  actions.push(...minimal);
  const constraintOverrides = new Map();
  const projectClosure = sourceProjectClosure(sources);
  for (const action of actions) {
    if (!/\{[^}]+:/.test(action.route)) continue;
    const project = rootOf(action.type.file);
    if (!constraintOverrides.has(project)) {
      const roots = new Set([project, ...projectClosure(project)]);
      constraintOverrides.set(project, [...sources].some(([file,text]) => file.endsWith('.cs') && roots.has(rootOf(file)) && /\bConstraintMap\b/.test(csharpCode(text))));
    }
    action.routeConstraintOverride = constraintOverrides.get(project);
  }
  for (const action of actions) action.interpositionReasons = interposition.filterReasons(action);
  const componentTypes = createComponentTypeLookup(types);
  const views = prepareViews(sources, types, catalog.semanticProjects); views.sourceTexts = sources;views.types=types;views.razorProjects=razorProjectClosure(sources);
  views.rootOf = rootOf; views.sourceProjects = projectClosure;
  const ts = loadTypeScript();
  const scriptSyntax = createScriptSyntaxLookup(ts);
  const scriptFacts = {rootOf, helpers:new WeakMap()};
  const probeViews = new WeakMap(), probeDocuments = new WeakMap();
  function viewsForProbe(action) {
    if (!probeViews.has(action)) probeViews.set(action, viewsForAction(views, action, actions, [], new Set()));
    return probeViews.get(action);
  }
  function documentForProbe(view) {
    if (!probeDocuments.has(view)) {
      const scope = renderScope(views, [view]), ids = new Map();
      for (const {view: reachable} of scope.reachable) for (const [index, element] of reachable.elements.entries()) {
        const id = attr(element, 'id');
        if (!ids.has(id)) ids.set(id, []);
        ids.get(id).push({view:reachable,e:element,index});
      }
      probeDocuments.set(view, {scope, ids});
    }
    return probeDocuments.get(view);
  }
  function scriptsForProbe(probe) {
    if (!probe.scripts) {
      probe.scripts = scriptIndex(sources, probe.scope, ts, types, scriptSyntax, scriptFacts, 'layout-probe');
      probe.scriptSourcesVerified = probe.scope.reachable.every(({view}) => view.scripts.every(b =>
        probe.scripts.some(s => s.renderFile === view.file && s.markupStart === b.start)));
    }
    return probe.scripts;
  }
  // Top-level function declarations across every repo script and every view's
  // inline script blocks, regardless of load reachability. Inline forwarding
  // uses this to tell an application function from a platform global; it is
  // built lazily because only unresolved forwarding cases need it.
  let declaredScriptFunctions;
  function repoDeclaredScriptFunctions() {
    if (declaredScriptFunctions !== undefined) return declaredScriptFunctions;
    declaredScriptFunctions = new Set();
    const collect = ast => {
      try {
        for (const statement of ast.statements) {
          if (ts.isFunctionDeclaration(statement) && statement.body && statement.name) declaredScriptFunctions.add(statement.name.text);
          if (ts.isVariableStatement(statement)) {
            for (const decl of statement.declarationList.declarations) {
              if (ts.isIdentifier(decl.name) && decl.initializer && ts.isFunctionLike(decl.initializer)) {
                declaredScriptFunctions.add(decl.name.text);
              }
            }
          }
        }
      } catch {}
    };
    for (const [file, text] of sources) if (/\.(?:[cm]?[jt]sx?)$/.test(file)) collect(parseSource(file, text, ts));
    for (const view of views.values()) for (const block of view.scripts) {
      if (block.src) continue;
      const prepared = block.hasRazor ? prepareRazorScript(view.text.slice(block.start, block.end)) : { text: view.text.slice(block.start, block.end) };
      if (prepared) collect(parseSource(view.file + '.js', prepared.text, ts));
    }
    return declaredScriptFunctions;
  }
  const projectFiles = [...sources.keys()].filter(f => f.endsWith('.csproj'));
  const projectOf = file => file ? projectFiles.filter(p => posix.dirname(p) === '.' || file.startsWith(posix.dirname(p) + '/')).sort((a,b) => posix.dirname(b).length-posix.dirname(a).length)[0] : undefined;
  const substitutedProjects = new Set((catalog.semanticProjects || []).filter(p => (p.status === 'TARGET_FRAMEWORK_SUBSTITUTED' || p.frameworkSubstituted === true)).map(p => p.file));
  const partialProjects = new Set((catalog.semanticProjects || []).filter(p => p.status === 'PACKAGE_REFERENCES_PARTIAL').map(p => p.file));
  const uncertainProjects = new Set((catalog.preprocessorUncertainFiles || []).map(projectOf).filter(Boolean));
  const unavailableProjects = new Set((catalog.semanticProjects || []).filter(p => p.status === 'UNAVAILABLE' || p.status === 'PROJECT_UNAVAILABLE' || p.status === 'PROJECT_INVALID' || p.errors < 0 || p.reason === 'PROJECT_ANALYSIS_FAILED').map(p => p.file));
  if (options.metadata?.warnings) {
    for (const p of unavailableProjects) {
      if (!options.metadata.warnings.some(w => w.code === 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE' && w.file === p)) {
        options.metadata.warnings.push({ code: 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE', file: p });
      }
    }
  }
  const hasPartialNugetSemantics = Boolean(options.semantic && !options._disablePartialUpgrade && !options.catalogBuilder &&
    !options.metadata?.knownApiBlocked?.length &&
    (options.metadata?.semanticBinaries || []).some(b => b.file?.startsWith('NUGET:')) &&
    ((options.metadata?.warnings || []).some(w => w.code === 'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE') ||
      (catalog.semanticProjects || []).some(p => p.errors > 0 || p.status !== 'AVAILABLE')));
  let unrestoredMapper = null;
  let renderContexts = [];
  let uijsContext;
  function finalizeRenderContext(context) {
    if (context.finalized) return;
    context.finalized = true;
    const read = context.renderRead, scope = context.scope;
    const subtreeViews = (parentFile, offset) => {
      const out = new Set();
      const startEdges = (scope.renderEdges || []).filter(e => e.component && e.parent === parentFile && (offset === undefined || e.offset === offset));
      const queue = startEdges.map(e => e.child);
      while (queue.length) {
        const cur = queue.shift();
        if (out.has(cur)) continue;
        out.add(cur);
        for (const edge of scope.renderEdges || []) if (edge.parent === cur && !out.has(edge.child)) queue.push(edge.child);
      }
      return out;
    };
    const handlerLiterals = new Set(), handlerDataAttrs = new Set();
    if (context.handlers?.length) {
      const visitAst = node => {
        if (!node) return;
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          if (node.text) handlerLiterals.add(node.text);
          if (node.text?.startsWith('data-')) handlerDataAttrs.add(node.text.toLowerCase());
        }
        if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'dataset') {
          handlerDataAttrs.add(dataAttribute(node.name.text).toLowerCase());
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'data' &&
            node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
          handlerDataAttrs.add(dataAttribute(node.arguments[0].text).toLowerCase());
        }
        ts.forEachChild(node, visitAst);
      };
      for (const h of context.handlers) if (h.ast) visitAst(h.ast);
      for (const s of context.scripts || []) if (s.ast) {
        ts.forEachChild(s.ast, stmt => {
          if (ts.isFunctionDeclaration(stmt) && stmt.name?.text) {
            const fnName = stmt.name.text;
            if (context.handlers.some(h => h.target?.symbol === fnName || h.ast?.getSourceFile?.()?.text?.includes(fnName))) visitAst(stmt);
          }
        });
      }
    }
    const classifyComponentSite = (renderViewFile, renderOffset, renderName) => {
      const subViews = subtreeViews(renderViewFile, renderOffset);
      const compNameLower = (renderName || '').toLowerCase();
      if (context.directComponentCall || read?.directComponentCall ||
          (context.action && (!context.ownDownstream || context.action.method.calls.some(c => c.executionUnreachable)))) {
        return { mainPath: true, mainPathReason: 'ACTION_CALLS_COMPONENT', subViews, inputDependency: false };
      }
      if (context.action && context.ownDownstream) {
        return { mainPath: false, mainPathReason: null, subViews, inputDependency: false };
      }
      const ui = context.ui;
      if (!ui) return { mainPath: true, mainPathReason: 'UI_INSIDE_COMPONENT', subViews, inputDependency: false };
      const vcMatch = /(?:^|\/)(?:Views|Pages)\/(?:Shared|[^/]+)\/Components\/([^/]+)\/([^/]+)\.cshtml$/i.exec(ui.view.file);
      const inSubViews = subViews.has(ui.view.file) ||
        (ui.path || []).some(step => step.component && step.view.file === renderViewFile &&
          (renderOffset === undefined || step.offset === renderOffset) && step.name?.toLowerCase() === compNameLower) ||
        Boolean(vcMatch && vcMatch[1].toLowerCase() === compNameLower && (!renderViewFile || subViews.size === 0));
      if (inSubViews) {
        const readsUiData = [...handlerDataAttrs].some(da => attr(ui.e, da) !== undefined);
        return { mainPath: true, mainPathReason: readsUiData ? 'HANDLER_INPUT_FROM_COMPONENT' : 'UI_INSIDE_COMPONENT', subViews, inputDependency: readsUiData };
      }
      const compViewObjs = [...subViews].map(f => views.get(f)).filter(Boolean);
      if (compViewObjs.length > 0) {
        const uiFormAttr = attr(ui.e, 'form');
        const formInComp = Boolean(uiFormAttr && compViewObjs.some(cv => cv.elements.some(el => el.tagLower === 'form' && attr(el, 'id') === uiFormAttr)));
        const scriptInComp = (context.handlers || []).some(h => subViews.has(h.renderFile) || subViews.has(h.file) || (h.target && subViews.has(h.target.file)));
        let domReadFromComp = false;
        for (const lit of handlerLiterals) {
          if (!lit || lit.startsWith('/')) continue;
          if (compViewObjs.some(cv => cv.elements.some((el, idx) => attr(el, 'id') === lit || (/[#.\[\]:]/.test(lit) && matchElement(cv, idx, lit))))) {
            domReadFromComp = true;
            break;
          }
        }
        if (!domReadFromComp && handlerDataAttrs.size > 0) {
          for (const da of handlerDataAttrs) {
            if (attr(ui.e, da) === undefined && compViewObjs.some(cv => cv.elements.some(el => attr(el, da) !== undefined))) {
              domReadFromComp = true;
              break;
            }
          }
        }
        if (formInComp || scriptInComp || domReadFromComp) {
          return { mainPath: true, mainPathReason: 'HANDLER_INPUT_FROM_COMPONENT', subViews, inputDependency: true };
        }
      }
      return { mainPath: false, mainPathReason: null, subViews, inputDependency: false };
    };
    const sideBranchSubtreeViews = new Set();
    for (const c of context.compositionComponents || []) {
      const cls = classifyComponentSite(c.renderViewFile, c.renderOffset, c.renderName || c.type?.name?.replace(/ViewComponent$/, ''));
      c.mainPath = cls.mainPath;
      c.mainPathReason = cls.mainPathReason;
      c.viewUncertain = Boolean(c.conditional || cls.inputDependency || cls.subViews.size === 0 || [...cls.subViews].some(vf => read?.uncertainViews?.has(vf)) ||
        (read?.unresolvedComponentRefs || []).some(u => cls.subViews.has(u.renderViewFile)));
      if (!cls.mainPath) for (const vf of cls.subViews) sideBranchSubtreeViews.add(vf);
    }
    for (const c of context.components || []) {
      const cls = classifyComponentSite(c.renderViewFile, c.renderOffset, c.renderName || c.type?.name?.replace(/ViewComponent$/, ''));
      c.mainPath = cls.mainPath;
      c.mainPathReason = cls.mainPathReason;
    }
    for (const u of read?.unresolvedComponentRefs || []) {
      const cls = classifyComponentSite(u.renderViewFile, u.renderOffset, u.renderName);
      u.mainPath = cls.mainPath;
      u.mainPathReason = cls.mainPathReason;
      if (!cls.mainPath) for (const vf of cls.subViews) sideBranchSubtreeViews.add(vf);
    }
    for (const edge of scope.renderEdges || []) if (edge.component) {
      const ref = views.get(edge.parent)?.references?.find(r => r.component && r.offset === edge.offset);
      const cls = classifyComponentSite(edge.parent, edge.offset, ref?.name);
      edge.mainPath = cls.mainPath;
      edge.mainPathReason = cls.mainPathReason;
      if (!cls.mainPath) for (const vf of cls.subViews) sideBranchSubtreeViews.add(vf);
    }
    if (!read) {
      context.compositionUncertain = true;
    } else if (context.directComponentCall || read.directComponentCall) {
      context.compositionUncertain = true;
    } else if (context.action) {
      if (!context.ownDownstream || context.action.method.calls.some(c => c.executionUnreachable)) {
        context.compositionUncertain = read.uncertain !== false;
      } else {
        context.compositionUncertain = false;
        context.sideBranchCompositionUncertain = read.uncertain !== false;
      }
    } else {
      const ui = context.ui;
      const vcMatch = ui ? /(?:^|\/)(?:Views|Pages)\/(?:Shared|[^/]+)\/Components\/([^/]+)\/([^/]+)\.cshtml$/i.exec(ui.view.file) : null;
      const uiInComponent = Boolean(vcMatch || (ui?.path || []).some(s => s.component));
      const mainPathUnresolvedComponent = (uiInComponent && !(context.compositionComponents || []).some(c => c.mainPath)) ||
        (read.unresolvedComponentRefs || []).some(u => u.mainPath);
      const mainPathComponentUncertain = (context.compositionComponents || []).some(c => c.mainPath && (c.viewUncertain || c.conditional));
      const mainPathViewUncertain = scope.reachable.some(entry => !sideBranchSubtreeViews.has(entry.view.file) && read.uncertainViews?.has(entry.view.file));
      const mainPathActionUncertain = context.roots.length !== 1 || read.conditionalRender ||
        (context.pageActions || []).some(a => a.type.methods.some(m => ['View', 'PartialView'].includes(m.name)));
      const mainPathPartialMissing = scope.reachable.some(entry => !sideBranchSubtreeViews.has(entry.view.file) &&
        entry.view.references.some(r => !r.component && (r.dynamic || !(scope.renderEdges || []).some(e => !e.component && e.parent === entry.view.file && e.offset === r.offset))));
      const filteredWarnings = scope.warnings.filter(w => !(['COMPOSITION_UNRESOLVED', 'COMPOSITION_AMBIGUOUS'].includes(w) &&
        !mainPathPartialMissing && !mainPathUnresolvedComponent && !mainPathComponentUncertain));
      context.filteredScopeWarnings = filteredWarnings;
      const mainPathWarningUncertain = filteredWarnings.some(w => w !== 'COMPOSITION_REUSED');
      context.compositionUncertain = Boolean(mainPathUnresolvedComponent || mainPathComponentUncertain || mainPathViewUncertain || mainPathActionUncertain || mainPathWarningUncertain);
      context.sideBranchCompositionUncertain = Boolean(!context.compositionUncertain && (read.uncertain !== false ||
        (context.compositionComponents || []).some(c => !c.mainPath && (c.viewUncertain || c.conditional))));
    }
  }
  function finishMapped(id, links, endpoint, interactionInput = null) {
    const render = links.find(l => l.kind === 'UI' && l.reasons.includes('MODEL_TYPE_UNRESOLVED'));
    if (render) for (const l of links) if (['HANDLER', 'ACTION'].includes(l.kind) && l.confidence > render.confidence) {
      l.confidence = render.confidence;
      l.reasons = unique([...l.reasons, 'MODEL_TYPE_UNRESOLVED']);
    }
    // Preserve the old evidence tier for the internal pre-R49 snapshot.
    for (const l of links) if ((options.metadata?.semanticBinaries || []).some(b => b.evidence === 'PACKAGE_VERSION_SUBSTITUTED' && !b.substitutions && b.projects.includes(projectOf(l.file)))) {
      l.confidence = Math.max(0, l.confidence - .02); l.reasons.push('PACKAGE_VERSION_SUBSTITUTED');
    }
    const packageBindings = (catalog.semanticProjects || []).flatMap(p => p.packageBindings || []);
    const referencePackProjects = new Set([
      ...(options.metadata?.warnings || []).filter(w => w.code === 'PACKAGE_REFERENCE_PACK').map(w => w.file),
      ...(options.metadata?.semanticBinaries || []).filter(b => b.substitutions?.some(s => s.source === 'reference-packs')).flatMap(b => b.projects || [])
    ]);
    const tiers = links.map(l => packageBindings.filter(b => b.file === l.file && b.line <= l.line && b.endLine >= l.line));
    for (let i=0; i<links.length; i++) {
      const l = links[i];
      // Source forwarding/DI proof also consumes its selected implementation's
      // construction contract. Propagate only within this returned trace.
      const bindings = ['SERVICE','REPOSITORY'].includes(l.kind) ? tiers.slice(i).flat() : tiers[i];
      if (!bindings.length) continue;
      const fromRefPack = referencePackProjects.has(projectOf(l.file)) || bindings.some(b => referencePackProjects.has(projectOf(b.file)));
      l.confidence = Math.min(l.confidence, bindings.some(b => b.major) ? .88 : .92);
      l.reasons = unique([...l.reasons, 'PACKAGE_VERSION_SUBSTITUTED', ...(bindings.some(b => b.major) ? ['PACKAGE_MAJOR_SUBSTITUTED'] : []), ...(fromRefPack ? ['PACKAGE_REFERENCE_PACK'] : [])]);
    }
    // Missing references allow a unique syntax candidate, never a high claim.
    if (options.semantic) for (const l of links) if (l.reasons.includes('TYPE_SEMANTICS_UNVERIFIED') && l.confidence >= .9 && !l.reasons.includes('DLL_METADATA') && !l.reasons.includes('REFIT_PACKAGE_RECIPE')) {
      l.confidence = .88; l.reasons.push('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');
    }
    // Substitution is explicit provenance, never project-wide RESOLVED. All
    // existing local binding/recipe/ambiguity guards run before this ceiling.
    for (const l of links) if (substitutedProjects.has(projectOf(l.file))) {
      l.confidence = Math.min(l.confidence, .92);
      l.reasons = unique([...l.reasons, 'TARGET_FRAMEWORK_SUBSTITUTED']);
    }
    for (const l of links) if (partialProjects.has(projectOf(l.file))) {
      // R47(b): the independent Refit/EF recipe or source-shim path retains
      // its existing ceiling; partial source binding cannot alter that proof.
      if (!['REFIT', 'DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind)) l.confidence = Math.min(l.confidence, .92);
      l.reasons = unique([...l.reasons, 'PACKAGE_REFERENCES_PARTIAL']);
    }
    for (const l of links) if (conflictFiles.has(l.file)) { l.confidence = Math.min(l.confidence, .65); l.reasons.push('SOURCE_DLL_CONFLICT'); }
    for (const l of links) if (uncertainProjects.has(projectOf(l.file)) || types.some(t => t.file === l.file && t.preprocessorUncertain)) {
      l.confidence = Math.min(l.confidence, .65); l.reasons.push('PREPROCESSOR_SYMBOLS_UNRESOLVED');
    }
    for (const l of links) if (unavailableProjects.has(projectOf(l.file))) {
      l.confidence = Math.min(l.confidence, .65);
      l.confidenceReason = 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE';
      l.reasons = unique([...l.reasons, 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE']);
    }
    const additions = createIndexLinks(options.captureIndex);
    for (const l of links) for (const owner of types.filter(t => !t.metadataOnly && t.file === l.file && l.symbol?.startsWith(t.name + '.'))) {
      setIndexParent(additions, l);
      const seen = new Set();
      function bases(type) {
        for (const rawBase of type.bases || []) {
          const base = rawBase.replace(/^global::/, '');
          const candidates = getTypeIndexes(types).byEither.get(base) || [];
          if (!candidates.length && /(?:Controller|DbContext)$/.test(base) && !['Controller', 'ControllerBase', 'DbContext', 'Microsoft.AspNetCore.Mvc.Controller', 'Microsoft.AspNetCore.Mvc.ControllerBase', 'Microsoft.EntityFrameworkCore.DbContext'].includes(base) && !(['ApiController','System.Web.Http.ApiController'].includes(base)&&webApiBase(type,types,sources))) {
            additions.push(link(l.kind, type.file, type.line, base, .45, ['BASE_TYPE_UNRESOLVED'], { role: 'BASE_TYPE' }));
          }
          for (const candidate of candidates) {
            const key = candidate.file + ':' + candidate.qualifiedName;
            if (seen.has(key)) continue;
            seen.add(key);
            if (candidate.metadataOnly) additions.push(link(l.kind, candidate.file, null, 'DLL: ' + candidate.assembly + '!' + candidate.qualifiedName, candidates.length === 1 ? .94 : .55,
              ['DLL_METADATA', 'DLL_BASE_TYPE', 'DLL_TYPE_IDENTITY', 'SOURCE_LINE_UNAVAILABLE', ...(candidates.length > 1 ? ['BASE_TYPE_AMBIGUOUS'] : [])], { role: 'BASE_TYPE' }));
            bases(candidate);
          }
        }
      }
      bases(owner);
    }
    const finalLinks = [...links, ...additions.filter((l,i) => additions.findIndex(a => a.kind === l.kind && a.symbol === l.symbol && a.file === l.file) === i)];
    if(options.onUijsAnalysis) options.onUijsAnalysis(exportUijsResolution(uijsContext,finalLinks));
    if(options.onRenderAnalysis) for(const context of renderContexts) { finalizeRenderContext(context); options.onRenderAnalysis(exportRenderResolution(context,finalLinks)); }
    const out = finish(id, finalLinks, endpoint);
    if (hasPartialNugetSemantics && interactionInput && out.links.some(l => l.confidence > 0 && (l.confidence < .92 || l.kind === 'UI' && l.confidence < .98 || l.kind === 'WEB_ACTION' && l.confidence < .94)) &&
        !out.links.some(l => l.kind === 'UNRESOLVED' || l.confidence === 0 || l.reasons.some(r => /AMBIGUOUS|CONFLICT|MULTIPLE|PACKAGE_VERSION_SUBSTITUTED|BACKEND_METHOD_UNRESOLVED|APPLICATION_CONTINUATION_UNRESOLVED|EXTERNAL_FRAMEWORK_CALL|EF_METHOD_UNRESOLVED|EF_TABLE_UNRESOLVED|EF_CONDITIONAL|EF_CUSTOM|EF_NAMING|EF_EXTERNAL|EF_CONFIGURATION_DISCOVERY|EF_MODEL_SHAPE|EF_LOCAL_FLOW|CAPTIVE|DLL_METADATA/.test(r)))) {
      unrestoredMapper ??= createConfidenceMapper(sources, {
        ...options, _catalog: undefined, _disablePartialUpgrade: true, onCatalog: undefined, onEfModel: undefined, efModel: undefined,
        metadata: { ...options.metadata, semanticBinaries: (options.metadata?.semanticBinaries || []).filter(b => !b.file?.startsWith('NUGET:')) }
      });
      const baseOut = unrestoredMapper(interactionInput);
      if (baseOut.links.length === out.links.length && !baseOut.links.some(l => l.kind === 'UNRESOLVED' || l.confidence === 0) &&
          out.links.every((l, idx) => {
            const b = baseOut.links[idx];
            return l.file === b.file && l.line === b.line && l.symbol === b.symbol &&
              (l.kind === b.kind || l.kind === 'API_ACTION' && b.kind === 'WEB_ACTION' && l.reasons.includes('HTTP_ENTRY_ACTION_KIND_UNVERIFIED'));
          })) {
        let upgraded = false;
        for (let idx = 0; idx < out.links.length; idx++) {
          const l = out.links[idx], b = baseOut.links[idx];
          if (b.confidence > l.confidence) {
            l.confidence = Math.max(l.confidence, b.confidence);
            if (l.kind === 'API_ACTION' && b.kind === 'WEB_ACTION' && l.reasons.includes('HTTP_ENTRY_ACTION_KIND_UNVERIFIED')) {
              l.kind = 'WEB_ACTION';
              l.reasons = unique([...l.reasons.filter(r => r !== 'HTTP_ENTRY_ACTION_KIND_UNVERIFIED'), ...b.reasons]);
            } else {
              l.reasons = unique([...l.reasons.filter(r => r !== 'UNCERTAIN_LAYER_REVIEW_CAP'), ...b.reasons.filter(r => r !== 'UNCERTAIN_LAYER_REVIEW_CAP')]);
            }
            upgraded = true;
          }
        }
        if (upgraded) return finish(id, out.links, endpoint);
      }
    }
    return out;
  }
  return function mapInteraction({ id, page, selector, interaction, source }) {
    if(options.onUijsAnalysis) uijsContext = undefined;
    if(options.onRenderAnalysis) renderContexts = [];
    const interactionInput = { id, page, selector, interaction, ...(source?{source}:{}) };
    const requestedHandler=pageHandler(page);
    const sourceOnly = !!source && !page;
    const links = createIndexLinks(options.captureIndex), pageActions = sourceOnly ? [] : selectRequestActions(actions.filter(a => a.verb === 'GET' && matchesPageHandler(a,requestedHandler) && actionMatches(a, page)), page);
    const httpEntry=/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS) (\/[^\s#]*)$/.exec(selector);
    // A source-only input proves markup, never a transport entry at the root URL.
    if(httpEntry && !sourceOnly){
      const targets=selectRequestActions(actions.filter(a=>!a.implicitRazorGet&&a.verb===httpEntry[1]&&routeShape(a.route)===routeShape(httpEntry[2])&&actionMatches(a,page)&&matchesPageHandler(a,requestedHandler)), page);
      if (options.onHttpAnalysis) options.onHttpAnalysis(exportHttpResolution(sources, {
        family: 'ENTRY', file: targets[0]?.type.file, line: targets[0]?.method.line,
        request: { verb: httpEntry[1], route: page }, candidates: targets, selected: targets,
        constraintsVerified: targets.length === 1,
        bindings: targets.length === 1 ? [
          { kind: 'ENDPOINT', file: targets[0].type.file, line: targets[0].method.line, symbol: targets[0].verb+' '+targets[0].route },
          { kind: targets[0].minimal||targets[0].legacyApi?'API_ACTION':targets[0].razorPage?'WEB_ACTION':sourceControllerActionKind(targets[0].type,types,sources)||httpEntryEvidenceKind(targets[0],types)||'API_ACTION', file: (targets[0].owner||targets[0].type).file,
            line: targets[0].method.line, symbol: (targets[0].owner||targets[0].type).name+'.'+targets[0].method.signature }
        ] : [{ kind: 'ENDPOINT' }]
      }));
      if(targets.length!==1){const unresolved=missing('ENDPOINT',targets.length?'ROUTE_AMBIGUOUS':'ROUTE_UNRESOLVED');if(ambiguousRazorHandler(targets))unresolved.reasons.push('HANDLER_AMBIGUOUS');if(targets.some(t=>t.routeReasons?.includes('PAGE_ROUTE_AMBIGUOUS')))unresolved.reasons.push('PAGE_ROUTE_AMBIGUOUS');return finishMapped(id,[unresolved],undefined,interactionInput);}
      const target=targets[0],confidence=target.uncertain ? .65 : target.fallback && !target.proven ? .88 : .94;
      links.push(link('ENDPOINT',target.type.file,target.method.line,target.verb+' '+target.route,confidence,['HTTP_ENTRY_INPUT',...(target.routeReasons||[]),...(target.fallback && !target.proven?['SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE']:[]),...(target.uncertain?['ROUTE_REGISTRATION_UNVERIFIED']:[])],{method:target.verb,route:target.route}));
      const evidenceKind=httpEntryEvidenceKind(target,types);
      const actionKind=target.minimal||target.legacyApi?'API_ACTION':target.razorPage?'WEB_ACTION':sourceControllerActionKind(target.type,types,sources)||evidenceKind||'API_ACTION';
      links.push(actionLink(actionKind,target,evidenceKind?confidence:Math.min(confidence,.65),
        ['HTTP_ENTRY_ROUTE_UNIQUE',evidenceKind?'HTTP_ENTRY_'+evidenceKind+'_SOURCE_BOUND':'HTTP_ENTRY_ACTION_KIND_UNVERIFIED',...(target.fallback && !target.proven?['SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE']:[])]));
      appendRefit(target,new Set());return finishMapped(id,links,undefined,interactionInput);
    }
    const pageWarnings = [];
    pageWarnings.push(...pageActions.flatMap(a=>a.routeReasons||[]));
    if (pageActions.some(a => a.uncertain && !a.proven)) pageWarnings.push('CONVENTIONAL_ROUTE_REGISTRATION_UNVERIFIED');
    if (pageActions.some(a => a.type.preprocessorUncertain || a.owner?.preprocessorUncertain)) pageWarnings.push('PREPROCESSOR_SYMBOLS_UNRESOLVED');
    const roots = unique(pageActions.flatMap(a => viewsForAction(views, a, actions, pageWarnings)));
    if (roots.length > 1) pageWarnings.push('PAGE_VIEW_AMBIGUOUS');
    const ambientAreas=unique(pageActions.map(a=>a.razorPage?a.pageArea:a.area===undefined?'':a.area));
    const ambientProjects=unique(pageActions.map(a=>rootOf(a.type.file)));
    const ambientControllers=unique(pageActions.filter(a=>!a.razorPage).map(a=>a.type.name.replace(/Controller$/,'')));
    const ambientActions=unique(pageActions.filter(a=>!a.razorPage).map(a=>a.method.attributes.find(x=>x.name==='ActionName')?.value||a.method.name));
    const ambient={area:ambientAreas.length===1?ambientAreas[0]:null,project:ambientProjects.length===1?ambientProjects[0]:undefined,controller:ambientControllers.length===1?ambientControllers[0]:undefined,action:ambientActions.length===1?ambientActions[0]:undefined};
    if(pageActions.length===1){ambient.route=pageActions[0].route;ambient.values=ambientRouteValues(ambient.route,page);}
    const childContexts=new Map();
    const resolveChildren=view=>childActionCalls(view,childContexts.get(view.file)||ambient,types,sources,catalog).map(call=>{
      if(!call.target)return call;
      const warnings=[];call.views=viewsForAction(views,call.target,actions,warnings);
      call.proven &&= warnings.length===0;
      if(call.target.area)call.proven &&= pageActions.length===1&&pageActions[0].registration?.mvc5AreasActivated;
      for(const child of call.views){
        const context={...ambient,controller:call.target.type.name.replace(/Controller$/,''),area:call.target.area};
        if(childContexts.has(child.file)&&JSON.stringify(childContexts.get(child.file))!==JSON.stringify(context))call.proven=false;
        childContexts.set(child.file,context);
      }
      return call;
    });
    const scope = renderScope(views, roots,resolveChildren);
    scope.warnings = unique([...scope.warnings, ...pageWarnings]);
    const renderRead = options.onRenderAnalysis&&pageActions.length===1?appendViewRender(pageActions[0],new Set(),false,scope):null;
    const renderContext = options.onRenderAnalysis ? {scope,roots,pageActions,renderRead,
      compositionComponents:renderRead?.components||[],compositionUncertain:renderRead?.uncertain!==false,
      directComponentCall:renderRead?.directComponentCall===true,
      projectId:pageActions.length===1?rootOf(pageActions[0].type.file):null,
      candidateViews:pageWarnings.includes('VIEW_NAME_DYNAMIC')?[...views.values()].filter(v=>pageActions.some(a=>rootOf(v.file)===rootOf(a.type.file))).map(v=>v.file):[]} : null;
    if(renderContext) renderContexts.push(renderContext);
    if(interaction==='render'&&/^@?(?:Html\.(?:Action|RenderAction))\s*\(/.test(selector)){
      const occurrences=scope.childCalls.filter(c=>childSelectorMatches(c,selector,ambient));
      if(occurrences.length!==1||!occurrences[0].target)return finishMapped(id,[missing('UI','RAZOR_CHILD_ACTION_UNRESOLVED')]);
      const {view,at,target,proven}=occurrences[0];
      const rootProven=pageActions.length===1&&pageActions[0].registration?.mvc5ActivationProven&&!pageActions[0].registration.extraConstraints&&
        !(pageActions[0].registration.mvc5WebApiActivated&&/^\/api(?:\/|$)/i.test(page));
      const warnings=scope.warnings.filter(w=>!(rootProven&&w==='CONVENTIONAL_ROUTE_REGISTRATION_UNVERIFIED'));
      // General route verification cannot replace the child-action startup proof.
      const certain=proven&&warnings.length===0&&rootProven;
      links.push(link('UI',view.file,lineAt(view.text,at),selector,certain?.94:.65,[certain?'MVC5_CHILD_ACTION_ROUTE_VALUES_PROVEN':'RAZOR_CHILD_ACTIVATION_UNVERIFIED',...warnings]));
      links.push(certain?link('WEB_ACTION',target.type.file,target.method.line,target.type.name+'.'+target.method.signature,.94,
        ['ROSLYN_SYNTAX','KNOWN_API_MODEL','MVC5_CHILD_ACTION_SOURCE_BINDING_PROVEN']):actionLink('WEB_ACTION',target,.88,['RAZOR_CHILD_ACTION_SOURCE_UNIQUE']));
      appendRefit(target,new Set());return finishMapped(id,links,undefined,interactionInput);
    }
    const metadataComponents = unique(scope.reachable.flatMap(({ view }) => view.metadataReferences));
    if (metadataComponents.some(t => t.compiledComponent?.effect !== 'LOCAL_RENDER')) scope.warnings.push('DLL_COMPONENT_BODY_UNAVAILABLE');
    function metadataUi(type, method, role) {
      const m = type.methods.find(m => method.includes(m.name));
      if (role === 'VIEW_COMPONENT' && type.compiledComponent) {
        const candidates = compiledComponentCandidates(types, type.attributes?.find(a => a.name === 'ViewComponent')?.named?.Name || type.name.replace(/ViewComponent$/, ''), ambient.project);
        const unique = candidates.length === 1;
        const proof = type.compiledComponent;
        return link('VIEW_COMPONENT', type.file, null, 'DLL: ' + type.assembly + '!' + type.qualifiedName + '.' + (m?.signature || method[0]), unique && proof.effect === 'LOCAL_RENDER'?proof.confidence:.45,
          ['DLL_METADATA', unique?proof.code:'VIEW_COMPONENT_AMBIGUOUS', ...(unique && proof.effect === 'LOCAL_RENDER'?['LOCAL_RENDER']:[])], { role });
      }
      return link(role === 'TAG_HELPER' ? 'TAG_HELPER' : 'UNRESOLVED', type.file, m?.line ?? null, 'DLL: ' + type.assembly + '!' + type.qualifiedName + '.' + (m?.signature || method[0]), .45,
        ['DLL_METADATA', 'DLL_BODY_UNAVAILABLE', ...(m?.line ? ['PDB_SEQUENCE_POINT'] : ['SOURCE_LINE_UNAVAILABLE'])], { role });
    }
    let candidates = scope.reachable.flatMap(({ view, depth, path }) => view.elements.flatMap((e, index) => {
      const match = matchElement(view, index, selector); return match ? [{ view, e, index, depth, path: path || [], ...match }] : [];
    }));
    const pageUnresolved = !roots.length;
    if (pageUnresolved) candidates = (source ? [views.get(source.file)].filter(Boolean) : [...views.values()]).flatMap(view => view.elements.flatMap((e, index) => {
      const match = (!source || e.line === source.line) && matchElement(view, index, selector); return match ? [{ view, e, index, depth: 0, path: [], ...match }] : [];
    }));
    // A source hint cannot make duplicate browser selectors unique on a known page.
    if (source && !pageUnresolved && candidates.length === 1 &&
        (candidates[0].view.file !== source.file || candidates[0].e.line !== source.line)) candidates=[];
    if(options.onUijsAnalysis) uijsContext={scope,candidateCount:candidates.length,projectId:ambient.project,
      pageResolved:!pageUnresolved&&pageActions.length===1&&roots.length===1,handlers:[]};
    if (candidates.length !== 1) {
      links.push(missing('UI', candidates.length ? 'UI_AMBIGUOUS' : 'UI_UNRESOLVED')); if (candidates.length > 1) { if (pageActions.length > 1) links[0].reasons.push('PAGE_ACTION_AMBIGUOUS'); for (const w of scope.warnings) if ((w === 'PAGE_ROUTE_AMBIGUOUS' || w === 'PAGE_VIEW_AMBIGUOUS') && !links[0].reasons.includes(w)) links[0].reasons.push(w); }
      links[0].candidateCount = candidates.length;
      links.push(...metadataComponents.map(t => metadataUi(t, ['Invoke', 'InvokeAsync'], 'VIEW_COMPONENT')));
      return finishMapped(id, links);
    }
    const ui = candidates[0];
    scope.warnings=unique([...scope.warnings,...(razorPageIssues.get(ui.view.file)||[])]);
    if(options.onUijsAnalysis) { uijsContext.ui=ui;uijsContext.submit=isSubmitInteraction(ui.e,interaction); }
    if(renderContext) renderContext.ui = ui;
    if(markupUnreachable(scope,ui.view.file,ui.e.offset)) {
      links.push(missing('UI','RAZOR_MARKUP_UNREACHABLE'));
      return finishMapped(id,links);
    }
    if (pageUnresolved) {
      const fallbackScope = renderScope(views, [ui.view],resolveChildren);
      Object.assign(scope, fallbackScope, {warnings:unique([...scope.warnings, ...fallbackScope.warnings])});
      ambient.project ??= rootOf(ui.view.file);
      // A source location proves markup, not the action that rendered a shared view.
      if (!sourceOnly) {
        ambient.area ??= /(?:^|\/)Areas\/([^/]+)\/Views\//i.exec(ui.view.file)?.[1] ?? '';
        ambient.controller ??= /(?:^|\/)Views\/([^/]+)\/[^/]+\.cshtml$/i.exec(ui.view.file)?.[1];
      }
    }
    const pageScopeAmbiguous = roots.length > 1 || pageActions.length > 1 || pageWarnings.some(w => ['VIEW_NAME_DYNAMIC', 'VIEW_SOURCE_UNRESOLVED', 'VIEW_ARGUMENT_TYPE_UNRESOLVED', 'VIEW_DELEGATION_AMBIGUOUS', 'AREA_SCOPE_UNRESOLVED'].includes(w));
    const uiReasons = ['SELECTOR_UNIQUE', ...(!pageUnresolved && !pageScopeAmbiguous ? ['PAGE_ROUTE_MATCH'] : []), ...scope.warnings];
    ui.routeContext={actions,sources,ambient,types,renderedViews:scope.reachable.map(({view})=>view),renderedScope:scope};
    let uiConfidence = 0.98;
    const viewLocation = viewLocationPolicy(ui.view.file);
    if (viewLocation.custom) {
      uiConfidence = Math.min(uiConfidence, viewLocation.safe ? .88 : .45);
      uiReasons.push(viewLocation.safe ? 'VIEW_LOCATION_CUSTOMIZED' : 'VIEW_LOCATION_SHADOW_POSSIBLE');
    }
    if (metadataComponents.some(t => t.compiledComponent?.effect === 'LOCAL_RENDER')) {
      uiConfidence = Math.min(uiConfidence, .90); uiReasons.push('COMPILED_COMPONENT_PROVEN');
    }
    if (pageUnresolved) { if(!sourceOnly)uiConfidence = 0.45; uiReasons.push('PAGE_SCOPE_UNRESOLVED', ...(sourceOnly?['PAGE_UNKNOWN']:[])); }
    if (pageActions.length > 1) { uiConfidence = Math.min(uiConfidence, 0.65); uiReasons.push('PAGE_ACTION_AMBIGUOUS'); }
    if (scope.warnings.length) uiConfidence = Math.min(uiConfidence, 0.65);
    if (pageActions.some(a => a.fallback && !a.proven)) { uiConfidence = Math.min(uiConfidence,.88); uiReasons.push('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'); }
    if (options.semantic && pageActions.some(a=>!a.proven && a.method.semantic?.status!=='RESOLVED'&&!a.method.semantic?.sourceIdentity&&!a.type.metadataOnly)) {uiConfidence=Math.min(uiConfidence,.88);uiReasons.push('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');}
    else if(options.semantic && pageActions.some(a=>a.method.semantic?.sourceIdentity&&a.method.semantic.status!=='RESOLVED')) uiReasons.push('ROSLYN_SOURCE_DECLARATION_INDEPENDENT');
    const simple = ui.e.attributes.filter(a => a.value?.includes('@')).every(a => !a.value.replace(/@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g, '').includes('@'));
    if (ui.dynamic || ui.e.inLoop) {
      uiConfidence = Math.min(uiConfidence, simple ? 0.94 : 0.65);
      uiReasons.push('DYNAMIC_SELECTOR_OR_LOOP', simple ? 'SELECTOR_TEMPLATE_SOURCE_UNIQUE' : 'SELECTOR_TEMPLATE_UNRESOLVED');
    }
    if (ui.depth) { uiConfidence -= Math.min(0.08, ui.depth * 0.015); uiReasons.push('COMPOSITION_DEPTH_' + ui.depth); }
    const helperResolved = (!ui.e.helperMapping || ui.e.helperMappingResolved) && (!ui.e.generated || ui.e.generated.visibilityOnly);
    if(renderContext && ui.e.generated) renderContext.helpers=[{file:ui.e.generated.file,line:ui.e.generated.typeLine,
      symbol:ui.e.generated.symbol,sourceBound:helperResolved,viewFile:ui.view.file}];
    if (ui.e.helperMapping || ui.e.generated) { uiConfidence = Math.min(uiConfidence, helperResolved ? .94 : .65); uiReasons.push(helperResolved ? 'TAG_HELPER_FIXED_TEMPLATE_ORIGIN' : 'TAG_HELPER_STATIC_EFFECT'); }
    if (ui.e.metadataHelpers?.length) { uiConfidence = Math.min(uiConfidence, .45); uiReasons.push('DLL_TAG_HELPER_EFFECT_UNAVAILABLE'); }
    let tagHelperOutputMayRewrite = false, tagHelperActionAttributeBound = false;
    const checkDllOutput = (view, node) => {
      if (node.optOut) return;
      const prefix = (view.tagHelperPrefix || '').toLowerCase();
      if (prefix && !(node.originalTagLower || node.tagLower).startsWith(prefix)) return;
      if (view.hasUnavailableDllHelpers || node.metadataHelpers?.length) tagHelperOutputMayRewrite = true;
      const visited = new Set();
      const checkType = type => {
        if (visited.has(type)) return;
        visited.add(type);
        for (const property of type.properties || []) {
          const attributes = property.attributes || [];
          if (attributes.some(a => a.name === 'HtmlAttributeNotBound')) continue;
          const binding = attributes.find(a => a.name === 'HtmlAttributeName');
          const name = (binding?.value || property.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2')).toLowerCase();
          const dictionaryPrefix = binding?.named?.DictionaryAttributePrefix?.toLowerCase();
          if (node.attributes.some(a => (a.name === name || dictionaryPrefix && a.name.startsWith(dictionaryPrefix)) &&
            (isAspRouteAttr(a.name) || /^(?:href|action|formaction|method|formmethod|form|type|id|class|on[\w-]+|data-[\w-]+)$/.test(a.name)))) tagHelperActionAttributeBound = true;
        }
        for (const base of type.bases || []) for (const parent of (getTypeIndexes(types).byQualifiedName.get(base) || []).filter(t => t.metadataOnly)) checkType(parent);
      };
      for (const type of node.metadataHelpers || []) checkType(type);
    };
    const checkSite = (targetView, targetIndex, targetOffset, isCallSite = false) => {
      // An observed element proves its presence, but an unavailable explicit
      // model type still prevents the containing Razor view from compiling.
      if (targetView.modelTypeUnresolved) {
        uiConfidence = Math.min(uiConfidence, .65);
        uiReasons.push('MODEL_TYPE_UNRESOLVED');
      }
      if (targetView.directiveInvalid) {
        uiConfidence = Math.min(uiConfidence, .88);
        uiReasons.push('UI_TAG_HELPER_REFERENCE_UNAVAILABLE', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');
      }
      const chainNodes = [];
      if (targetView.parents === null) {
        const limit = targetIndex !== null && targetIndex !== undefined ? targetIndex + 1 : targetView.elements.length;
        for (let k = 0; k < limit; k++) if (targetView.elements[k]) chainNodes.push(targetView.elements[k]);
      } else {
        const starts = [];
        if (targetIndex !== null && targetIndex !== undefined) starts.push(targetIndex);
        if (targetView === ui.view && isSubmitInteraction(ui.e, interaction)) {
          const f = formFor(ui);
          const fIdx = f ? targetView.elements.indexOf(f) : -1;
          if (fIdx >= 0 && !starts.includes(fIdx)) starts.push(fIdx);
        }
        const seenIdx = new Set();
        for (let cur of starts) {
          while (cur !== null && cur !== undefined && !seenIdx.has(cur)) {
            seenIdx.add(cur);
            if (targetView.elements[cur]) chainNodes.push(targetView.elements[cur]);
            cur = targetView.parents[cur];
          }
        }
      }
      if (targetView.hasUnresolvedTagHelperImport) {
        const pfx = (targetView.tagHelperPrefix || '').toLowerCase();
        const affected = !pfx
          ? (chainNodes.length ? chainNodes.some(n => !n.optOut) : targetView.elements.some(n => !n.optOut))
          : chainNodes.some(n => !n.optOut && (n.originalTagLower || n.tagLower).startsWith(pfx));
        if (affected) {
          uiConfidence = Math.min(uiConfidence, .88);
          uiReasons.push('UI_TAG_HELPER_REFERENCE_UNAVAILABLE', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');
        }
      }
      for (const node of chainNodes) {
        if (node.optOut) continue;
        checkDllOutput(targetView, node);
        const origTag = node.originalTagLower || node.tagLower;
        const pfx = (targetView.tagHelperPrefix || '').toLowerCase();
        const unprefixed = pfx ? (origTag.startsWith(pfx) ? origTag.slice(pfx.length) : null) : origTag;
        // A component call renders its selected view, never the call's child HTML.
        // Its output view is checked through ui.path, whose call site is allowed.
        if (node.componentReplacesBody && !(isCallSite && node === targetView.elements[targetIndex])) {
          uiConfidence = 0;
          uiReasons.push('VIEW_COMPONENT_BODY_SUPPRESSED');
        }
        const hasAspRoute = node.attributes?.some(a => ['asp-action', 'asp-controller', 'asp-page', 'asp-page-handler', 'asp-route', 'asp-area', 'asp-all-route-data'].includes(a.name) || a.name.startsWith('asp-route-'));
        if (hasAspRoute) {
          if ((node.tagLower === 'a' && !node.anchorHelperVerified && !attr(node, 'href')) ||
              (node.tagLower === 'form' && !node.formHelperVerified && !attr(node, 'action')) ||
              (['button', 'input'].includes(node.tagLower) && !node.formActionHelperVerified && !attr(node, 'formaction'))) {
            uiConfidence = Math.min(uiConfidence, .65);
            uiReasons.push('UI_TAG_HELPER_UNVERIFIED');
          }
        }
        if (['cache', 'distributed-cache', 'component', 'persist-component-state'].includes(unprefixed) ||
            (node.builtinCandidates || []).some(h => /\.(?:Cache|DistributedCache|Component|PersistComponentState)TagHelper$/.test(h.type))) {
          uiConfidence = Math.min(uiConfidence, .65);
          uiReasons.push('CONDITIONAL_TAG_HELPER_CONTAINER');
        }
        if (node.metadataHelpers?.length) {
          uiConfidence = Math.min(uiConfidence, .45);
          uiReasons.push('DLL_TAG_HELPER_EFFECT_UNAVAILABLE');
        }
        for (const helper of node.nonBuiltinCandidates || []) {
          const hType = (getTypeIndexes(types).byQualifiedName.get(helper.type) || []).find(t => t.file === helper.file);
          const selfMapped = node === ui.e && (node.helperMapping || node.generated);
          if (helper.unknown || !hType || hType.syntaxErrors || hType.preprocessorUncertain || (!hType.containerSafe && !selfMapped)) {
            uiConfidence = Math.min(uiConfidence, .65);
            uiReasons.push('TAG_HELPER_CONTAINER_UNVERIFIED');
          }
        }
      }
      if (targetOffset !== null && targetOffset !== undefined) {
        if ((targetView.unsupportedHelperBlocks || []).some(([start, end]) => targetOffset > start && targetOffset < end)) {
          uiConfidence = 0;
          uiReasons.push('UNSUPPORTED_FRAMEWORK_HELPER');
        }
      }
    };
    checkSite(ui.view, ui.index, ui.e.offset, false);
    if (!sectionActive(ui.view, ui.e.offset, scope)) { uiConfidence = Math.min(uiConfidence, .65); uiReasons.push('SCRIPT_MARKUP_CONDITIONAL'); }
    const vcViewMatch = /(?:^|\/)(?:Views|Pages)\/(?:Shared|[^/]+)\/Components\/([^/]+)\/([^/]+)\.cshtml$/i.exec(ui.view.file);
    let vcResolvedTarget = null, vcAmbiguousTargets = [], vcSelectionUnverified = false;
    if (vcViewMatch) {
      const vcTargetName = (ui.path?.at(-1)?.component && ui.path.at(-1).name) || vcViewMatch[1];
      const vcShortName = vcTargetName.replace(/^.*\./, '');
      const baseViewFile = ui.path?.find(s => s.component)?.view?.file || ui.view.file;
      const stepProj = ambient.project ?? rootOf(baseViewFile) ?? viewProject(baseViewFile);
      const uiProj = rootOf(ui.view.file) ?? viewProject(ui.view.file);
      const allowedRoots = new Set([stepProj, uiProj, ...(stepProj ? views.razorProjects(stepProj) : []), ...(stepProj ? projectClosure(stepProj) : [])].filter(Boolean));
      const vcTypes = componentTypes(vcShortName, vcTargetName).filter(t => {
        if (t.metadataOnly || t.isAbstract || t.attributes?.some(a => a.name === 'NonViewComponent')) return false;
        const tProj = rootOf(t.file) ?? viewProject(t.file);
        if (!allowedRoots.has(tProj)) return false;
        const attrName = t.attributes.find(a => a.name === 'ViewComponent' && (a.value || a.named?.Name));
        const rawName = attrName ? (attrName.value || attrName.named?.Name) : (t.name.endsWith('ViewComponent') ? t.name.slice(0, -13) : t.name);
        const effectiveName = rawName.replace(/^.*\./, '');
        return rawName === vcTargetName || effectiveName === vcShortName;
      });
      if (vcTypes.length !== 1) {
        vcSelectionUnverified = true;
        uiConfidence = Math.min(uiConfidence, .65);
        uiReasons.push('VIEW_COMPONENT_SELECTION_UNVERIFIED');
        vcAmbiguousTargets = vcTypes;
      } else {
        const vc = vcTypes[0];
        const baseOk = (vc.bases || []).some(b => /(?:^|\.)ViewComponent$/.test(b));
        const invokes = vc.methods.filter(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
        const returns = invokes.length === 1 ? componentResultCalls(invokes[0]) : [];
        const vcNames = unique(returns.map(componentViewName));
        const viewOk = returns.length > 0 && vcNames.length === 1 && vcNames[0] !== null;
        if (!baseOk || !viewOk || invokes.length !== 1 || vc.syntaxErrors || vc.preprocessorUncertain) {
          vcSelectionUnverified = true;
          uiConfidence = Math.min(uiConfidence, .65);
          uiReasons.push('VIEW_COMPONENT_SELECTION_UNVERIFIED');
          vcAmbiguousTargets = [vc];
        } else {
          vcResolvedTarget = { type: vc, method: invokes[0] };
        }
      }
    }
    for (const step of ui.path || []) {
      checkSite(step.view, step.elementIndex, step.offset, true);
      if (step.component && step.name) {
        const stepProj = rootOf(step.view.file) ?? viewProject(step.view.file);
        const allowedRoots = new Set([stepProj, ...views.razorProjects(stepProj), ...projectClosure(stepProj)]);
        const vcTypes = componentTypes(step.name).filter(t => {
          if (t.metadataOnly) return false;
          const tProj = rootOf(t.file) ?? viewProject(t.file);
          if (!allowedRoots.has(tProj)) return false;
          const attrName = t.attributes.find(a => a.name === 'ViewComponent' && (a.value || a.named?.Name));
          const effectiveName = (attrName ? (attrName.value || attrName.named?.Name) : (t.name.endsWith('ViewComponent') ? t.name.slice(0, -13) : t.name)).replace(/^.*\./, '');
          return effectiveName === step.name;
        });
        if (vcTypes.length !== 1) {
          vcSelectionUnverified = true;
          uiConfidence = Math.min(uiConfidence, .65);
          uiReasons.push('VIEW_COMPONENT_SELECTION_UNVERIFIED');
        }
        for (const vc of vcTypes) {
          const baseOk = (vc.bases || []).some(b => /(?:^|\.)ViewComponent$/.test(b));
          const invokes = vc.methods.filter(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
          const returns = invokes.length === 1 ? componentResultCalls(invokes[0]) : [];
          const vcNames = unique(returns.map(componentViewName));
          const viewOk = returns.length > 0 && vcNames.length === 1 && vcNames[0] !== null;
          if (!baseOk || !viewOk) {
            vcSelectionUnverified = true;
            uiConfidence = Math.min(uiConfidence, .65);
            uiReasons.push('VIEW_COMPONENT_SELECTION_UNVERIFIED');
          }
        }
      }
    }
    const rootViewFile = ui.path?.[0]?.view?.file || ui.view.file;
    for (const edge of scope.layoutEdges || []) if (edge.root === rootViewFile && edge.layoutView) {
      for (const rb of edge.layoutView.renderBodyOffsets || []) checkSite(edge.layoutView, rb.elementIndex, rb.offset, true);
    }
    const scripts = scriptIndex(sources, scope, ts, types, scriptSyntax, scriptFacts), handlers = handlersFor(ui, interaction, scripts, ts, scope, repoDeclaredScriptFunctions, scriptSyntax);
    // A dynamically selected parent view can still expose one common source
    // handler. It remains a candidate; parent attributes never become evidence.
    if (!handlers.length && pageWarnings.includes('VIEW_NAME_DYNAMIC')) {
      const alternatives = [];
      for (const view of views.values()) {
        if (view === ui.view || rootOf(view.file) !== ambient.project) continue;
        const tree = renderScope(views, [view], resolveChildren);
        if (!tree.reachable.some(r => r.view === ui.view)) continue;
        const indexed = scriptIndex(sources, tree, ts, types, scriptSyntax, scriptFacts, 'alternative');
        alternatives.push({ indexed, found: handlersFor(ui, interaction, indexed, ts, tree, repoDeclaredScriptFunctions, scriptSyntax) });
      }
      const identity = h => h.file + ':' + h.registrationLine + ':' + h.ast.pos;
      if (alternatives.length && alternatives.every(a => a.found.length === 1 && identity(a.found[0]) === identity(alternatives[0].found[0]))) {
        const candidate = alternatives[0];
        scripts.push(...candidate.indexed);
        handlers.push({ ...candidate.found[0], renderUnverified: true });
      }
    }
    if(renderContext){renderContext.handlers=handlers;renderContext.scripts=scripts;}
    const selectorIds=unique([attr(ui.e,'id'),...handlers.filter(h=>h.jquery&&!h.inline).flatMap(h=>[...((h.rootSelector||'')+' '+(h.selector||'')).matchAll(/#([\w\u0080-\uFFFF-]+)/g)].map(m=>m[1]))].filter(Boolean));
    for (const elemId of selectorIds) {
      let currentTreeCount = 0;
      for (const { view: rv } of scope.reachable) {
        for (const el of rv.elements) if (attr(el, 'id') === elemId) currentTreeCount++;
      }
      if (currentTreeCount > 1) {
        uiConfidence = Math.min(uiConfidence, .65);
        uiReasons.push('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS');
      } else if (handlers.some(h => h.jquery && !h.inline && new RegExp('#' + esc(elemId) + '(?![\\w\\u0080-\\uFFFF-])').test((h.selector || '')+' '+(h.rootSelector || '')))) {
        const templateFilesWithId = new Set();
        const selectorHandlerFiles = new Set(handlers.filter(h => h.jquery && !h.inline).map(h => h.file));
        // A single binding emitted by the common layout belongs to each
        // document independently. Equal IDs in distinct documents do not
        // introduce another handler or another element in the current tree.
        const layoutBinding = (tree, bindings, indexed) => {
          if (bindings.length !== 1) return null;
          const h = bindings[0];
          if (!h.jquery || h.inline || h.selector !== '#' + elemId || !h.rootVerified || !h.jqueryLoaded ||
              h.activation !== 'JQUERY_REGISTRATION_ACTIVE' || !h.markupVerified || h.renderUnverified || h.receiverUnverified ||
              h.ast.getSourceFile().parseDiagnostics.length || !tree.layoutEdges.some(e => e.layout === h.renderFile)) return null;
          const complete = tree.reachable.every(({view}) => view.scripts.every(b =>
            b.src && !b.src.dynamic && jqueryLibrary(b.src.value) || indexed.some(s => s.renderFile === view.file && s.markupStart === b.start)));
          return complete ? h : null;
        };
        const commonBinding = layoutBinding(scope, handlers, scripts);
        let commonLayoutProven = !!commonBinding;
        let duplicateInAnyTree = false;
        for (const a of actions) {
          const returnsView = a.razorPage || a.method.calls?.some(c => ['View', 'PartialView'].includes(c.name) && c.returnsResult && (!c.receiver || c.receiver === 'this'));
          if (returnsView && (ambient.project === undefined || rootOf(a.type.file) === ambient.project)) {
            for (const v of viewsForProbe(a)) {
              const probe = documentForProbe(v), matches = probe.ids.get(elemId);
              // A document without this exact ID cannot affect any of the
              // duplicate-ID decisions below. Keep every matching witness.
              if (!matches?.length) continue;
              const vScope = probe.scope;
              // Separate page scripts prove that an equal ID in another document
              // cannot receive this binding. Shared or unresolved scripts stay capped.
              const pageScripts = scriptsForProbe(probe), scriptSourcesVerified = probe.scriptSourcesVerified;
              const sharesBinding = !pageScripts.length || !scriptSourcesVerified || vScope.warnings.length > 0 || pageScripts.some(s => selectorHandlerFiles.has(s.file));
              const vCount = matches.length;
              if (sharesBinding) for (const {view} of matches) templateFilesWithId.add(view.file);
              if (sharesBinding && vCount > 0 && commonBinding) {
                const candidate = matches.length === 1 && layoutBinding(vScope,
                  handlersFor(matches[0], interaction, pageScripts, ts, vScope, repoDeclaredScriptFunctions, scriptSyntax), pageScripts);
                if (vScope.warnings.length || !candidate || candidate.file !== commonBinding.file ||
                    candidate.renderFile !== commonBinding.renderFile || candidate.registrationLine !== commonBinding.registrationLine) commonLayoutProven = false;
              }
              if (sharesBinding && vCount > 1) duplicateInAnyTree = true;
            }
          }
        }
        if (templateFilesWithId.size > 1 && !commonLayoutProven || duplicateInAnyTree) {
          uiConfidence = Math.min(uiConfidence, .65);
          uiReasons.push('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS');
        }
      }
    }
    const nativePreview = endpointForElement(ui, interaction, actions, page, sources, ambient);
    if(options.onUijsAnalysis) uijsContext.native=nativePreview;
    if (ui.e.inLoop && !/^#[\w\u0080-\uFFFF-]+$/.test(selector)) {
      const enclosingLoops = (ui.view.parsed?.loops || []).filter(([start, end]) => ui.e.offset > start && ui.e.offset < end);
      const inForeachOnly = enclosingLoops.length > 0 && enclosingLoops.every(([start]) =>
        /^(?:@|\b)foreach\s*\(/u.test(ui.view.text.slice(start)) &&
        !(ui.view.conditionals || []).some(c => c.start > start && ui.e.offset > c.start && ui.e.offset < c.end));
      const submitForm = isSubmitInteraction(ui.e, interaction) ? formFor(ui) : null;
      const formSimple = !submitForm || submitForm.attributes.filter(a => a.value?.includes('@')).every(a => !a.value.replace(/@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g, '').includes('@'));
      const hasSimpleItemAttr = simple && formSimple && (ui.e.attributes.some(a => a.value?.includes('@')) || Boolean(submitForm?.attributes.some(a => a.value?.includes('@'))));
      const handlerPreview = handlers.length === 1 && !handlers[0].targetUnresolved && !handlers[0].namedAmbiguous && !(handlers[0].jquery && !handlers[0].jqueryLoaded) && handlers[0].activation !== 'JQUERY_REGISTRATION_UNREACHABLE'
        ? effects(handlers[0], ui, scripts, ts, interaction) : null;
      const handlerEffectUnique = !handlerPreview || (!handlerPreview.unknown.length && (handlerPreview.endpoints.length === 1 && Boolean(handlerPreview.endpoints[0]?.route) || (!handlerPreview.endpoints.length && handlerPreview.actions.length > 0)));
      const uniqueLoopHandler = (handlers.length === 1 && !handlers[0].namedAmbiguous && !handlers[0].targetUnresolved &&
        (handlers[0].rootSelector || handlers[0].vanilla || handlers[0].inline || hasSimpleItemAttr)) ||
        (handlers.length === 0 && Boolean(nativePreview?.route));
      const foreachTemplateUnique = inForeachOnly && simple && formSimple && !/@/.test(attr(ui.e, 'class') || '') &&
        (hasSimpleItemAttr || (handlers.length === 1 && (handlers[0].rootSelector || handlers[0].vanilla) && selectorParts(selector).length === 1)) &&
        uniqueLoopHandler && handlerEffectUnique &&
        (handlers.length === 0 || handlers[0].inline || handlers[0].jquery || Boolean(handlers[0].collectionElement));
      if (!foreachTemplateUnique) {
        uiConfidence = Math.min(uiConfidence, Math.max(0, 0.65 - (ui.depth ? Math.min(0.08, ui.depth * 0.015) : 0)));
        uiReasons.push('SELECTOR_LOOP_REPLICATED');
      }
    }
    if(nativePreview?.reason==='ROUTE_GENERATION_UNVERIFIED'){
      uiConfidence=Math.min(uiConfidence,.65);
      uiReasons.push('ROUTE_GENERATION_UNVERIFIED');
    }
    if (nativePreview?.reason === 'RAZOR_PAGE_HANDLER_AMBIGUOUS') {
      uiConfidence = Math.min(uiConfidence, .65);
      uiReasons.push('RAZOR_PAGE_HANDLER_AMBIGUOUS');
    }
    const sourceConfidence=uiConfidence;
    if(sourceOnly)uiConfidence=Math.min(uiConfidence,.45);
    links.push(link('UI', ui.view.file, ui.e.line, ui.e.tagLower + ' ' + selector, uiConfidence, uiReasons, { candidateCount: 1 }));
    if(options.onUijsAnalysis) uijsContext.selectionReasons=uiReasons;
    if (uiConfidence === 0 && uiReasons.some(r => ['VIEW_COMPONENT_BODY_SUPPRESSED', 'UNSUPPORTED_FRAMEWORK_HELPER'].includes(r))) {
      links.push(missing('ACTION', 'UI_RENDER_UNVERIFIED'));
      return finishMapped(id, links);
    }
    // The generated node inherits the Razor invocation line. Its C# producer
    // is a separate link, never another candidate for the user's UI location.
    if (ui.e.generated) links.push(link('TAG_HELPER', ui.e.generated.file, ui.e.generated.typeLine, ui.e.generated.symbol, helperResolved ? .94 : .65,
      [helperResolved ? 'TAG_HELPER_VISIBILITY_ONLY' : 'TAG_HELPER_CONDITIONAL_FRAGMENT'], { role: 'GENERATED' }));
    if (vcResolvedTarget && !vcSelectionUnverified) {
      if(renderContext) renderContext.components = [vcResolvedTarget];
      const { type: vc, method: inv } = vcResolvedTarget;
      const semReason = inv.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : inv.semantic?.sourceIdentity ? 'ROSLYN_SOURCE_DECLARATION_INDEPENDENT' : 'TYPE_SEMANTICS_UNVERIFIED';
      const vcConf = uiConfidence < .9 ? Math.min(uiConfidence, .65) : .94;
      links.push(link('VIEW_COMPONENT', vc.file, inv.line, vc.name + '.' + inv.signature, vcConf,
        ['VIEW_COMPONENT_INVOKE_UNIQUE', 'ROSLYN_SYNTAX', semReason]));
    } else if (vcSelectionUnverified && !metadataComponents.length) {
      if (vcAmbiguousTargets.length > 0) {
        for (const vc of vcAmbiguousTargets) {
          setIndexParent(links, links.find(l => l.kind === 'UI'));
          const inv = vc.methods.find(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
          links.push(link('VIEW_COMPONENT', vc.file, inv?.line ?? vc.line ?? null, inv ? vc.name + '.' + inv.signature : vc.name,
            vcAmbiguousTargets.length > 1 ? .55 : (vc.syntaxErrors ? .35 : .65),
            [...(vcAmbiguousTargets.length > 1 ? ['VIEW_COMPONENT_AMBIGUOUS'] : []), 'VIEW_COMPONENT_SELECTION_UNVERIFIED', 'ROSLYN_SYNTAX']));
        }
      } else {
        links.push(link('VIEW_COMPONENT', null, null, null, .65, ['VIEW_COMPONENT_SELECTION_UNVERIFIED']));
      }
    }
    for (const component of metadataComponents.map(t => metadataUi(t, ['Invoke', 'InvokeAsync'], 'VIEW_COMPONENT'))) {
      setIndexParent(links, links.find(l => l.kind === 'UI')); links.push(component);
    }
    for (const helper of (ui.e.metadataHelpers || []).map(t => metadataUi(t, ['Process', 'ProcessAsync'], 'TAG_HELPER'))) {
      setIndexParent(links, links.find(l => l.kind === 'UI')); links.push(helper);
    }
    let endpoints = [], uncertainty = [];
    const uiIndexParent = links.find(l => l.kind === 'UI') || null;
    const endpointParents = new WeakMap();
    for (const handler of handlers) {
      setIndexParent(links, uiIndexParent);
      const syntaxError = handler.ast.getSourceFile().parseDiagnostics.length > 0 || handler.targetSyntaxError;
      const markupUnverified=handler.targetMarkupUnverified||handler.markupVerified===false;
        const binding = { file: handler.file, line: handler.registrationLine, symbol: handler.inline ? 'on' + interaction : handler.vanilla ? 'addEventListener' : 'jQuery.on' };
      const location = handler.target || binding;
      const inactive = markupUnverified || handler.jquery&&!handler.jqueryLoaded || handler.renderUnverified || handler.receiverUnverified || handler.activation && handler.activation !== 'JQUERY_REGISTRATION_ACTIVE';
      const handlerLink = link('HANDLER', location.file, location.line, location.symbol,
        syntaxError ? 0.2 : inactive || handlers.length > 1 || handler.namedAmbiguous || handler.targetUnresolved || handler.rootVerified === false ? 0.65 : 0.96,
        [handler.target ? 'INLINE_EVENT_FORWARD' : handler.inline ? 'INLINE_EVENT' : handler.vanilla ? 'VANILLA_EVENT_BINDING' : 'JQUERY_SELECTOR_BINDING',
          ...(handler.receiverUnverified?['DOM_RECEIVER_REASSIGNED']:[]),
          ...(markupUnverified||handler.renderUnverified?['SCRIPT_MARKUP_CONDITIONAL']:[]),
          ...(handler.target ? ['NAMED_HANDLER_UNIQUE'] : []), ...(handler.namedAmbiguous ? ['NAMED_HANDLER_AMBIGUOUS'] : []),
          ...(handler.targetUnresolved ? ['NAMED_HANDLER_SCRIPT_UNVERIFIED'] : []),
          ...(handler.jquery ? [handler.rootVerified ? 'JQUERY_ROOT_VERIFIED' : 'JQUERY_ROOT_UNRESOLVED'] : []),
          ...(handler.jquery&&!handler.jqueryLoaded ? ['JQUERY_LIBRARY_UNVERIFIED'] : []),
          ...(handler.activation ? [handler.activation] : []), ...(handler.bundle?['MVC5_BUNDLE_SOURCE_CHAIN']:[]),
          ...(syntaxError ? ['JAVASCRIPT_SYNTAX_ERRORS'] : []), ...(handlers.length > 1 ? ['MULTIPLE_HANDLERS'] : [])],
        {...(handler.target ? {binding} : {}),...(handler.bundle?{scriptSource:handler.bundle}:{})});
      links.push(handlerLink);
      const uijsHandler = options.onUijsAnalysis ? {handler,binding:handlerLink} : null;
      if(uijsHandler) uijsContext.handlers.push(uijsHandler);
      if (syntaxError) { uncertainty.push('JAVASCRIPT_SYNTAX_ERRORS'); continue; }
      if(markupUnverified){uncertainty.push('SCRIPT_MARKUP_CONDITIONAL');continue;}
      if (inactive) uncertainty.push(handler.renderUnverified?'SCRIPT_MARKUP_CONDITIONAL':handler.jquery&&!handler.jqueryLoaded?'JQUERY_LIBRARY_UNVERIFIED':handler.receiverUnverified?'DOM_RECEIVER_REASSIGNED':handler.activation);
      if(handler.jquery&&!handler.jqueryLoaded)continue;
      if (handler.targetUnresolved) uncertainty.push('NAMED_HANDLER_SCRIPT_UNVERIFIED');
      if (handler.activation === 'JQUERY_REGISTRATION_UNREACHABLE') continue;
      const result = effects(handler, ui, scripts, ts, interaction, options.captureIndex);
      if(uijsHandler) uijsHandler.result=result;
      if (result.unknown.includes('HTTP_DYNAMIC')) {
        handlerLink.confidence = Math.min(handlerLink.confidence, .65);
        handlerLink.reasons = unique([...handlerLink.reasons, 'HTTP_DYNAMIC']);
        uncertainty.push(...result.unknown);
        continue;
      }
      const conditionalHandler = handler.renderUnverified || result.unknown.includes('SCRIPT_MARKUP_CONDITIONAL');
      if (conditionalHandler && handlerLink.confidence > 0.65) {
        handlerLink.confidence = 0.65;
        handlerLink.reasons = unique([...handlerLink.reasons, 'SCRIPT_MARKUP_CONDITIONAL']);
      }
      const selectedActions = result.endpoints.length ? result.actions.filter(a => ['HTTP_CALL_EXPRESSION', 'LOCATION_ASSIGNMENT', 'SCRIPT_FORM_SUBMIT'].includes(a.reason)) : result.actions;
      const localOnly=!result.endpoints.length&&!result.unknown.length&&selectedActions.length>0&&selectedActions.every(a=>a.localUi||['LOCAL_UI_EFFECT','DOM_LOCAL_PROPERTY_ASSIGNMENT','LOCAL_FORM_RESET'].includes(a.reason));
      const actionParents = [];
      for (const action of selectedActions) {
        setIndexParent(links, handlerLink);
        const condAction = conditionalHandler || Boolean(action.conditionalScript);
        const baseConf = action.confidence ?? (handlers.length > 1 ? .65 : .92);
        links.push(link('ACTION', action.file, action.line, action.symbol, condAction ? Math.min(baseConf, .65) : baseConf,
          unique([action.reason, ...(localOnly?['LOCAL_UI_EFFECT']:[]), ...(action.confirmMainFlow ? ['CONFIRM_DIALOG_MAIN_FLOW'] : []), ...(action.builtinConditional ? ['CLIENT_BUILTIN_RETURN_CONDITIONAL'] : []), ...(condAction ? ['SCRIPT_MARKUP_CONDITIONAL'] : []), ...(handlers.length > 1 ? ['MULTIPLE_HANDLERS'] : [])])));
        actionParents.push({action, link: links.at(-1)});
      }
      endpoints.push(...result.endpoints.map(e => {
        const endpoint = { ...e, reason: 'JAVASCRIPT_DESTINATION' };
        const bindings = actionParents.filter(a => a.action === indexEffectParents.get(e));
        endpointParents.set(endpoint, bindings.length === 1 ? bindings[0].link : handlerLink);
        return endpoint;
      }));
      uncertainty.push(...result.unknown);
    }
    setIndexParent(links, uiIndexParent);
    const native = nativePreview;
    if (isSubmitInteraction(ui.e, interaction) && formFor(ui)) {
      const form = formFor(ui);
      links[links.findIndex(l=>l.kind==='UI')].formOwner={file:ui.view.file,line:form.line};
      // A clicked submitter and its owner are distinct source elements. A
      // submission on the form itself already has that source in the UI ring.
      // BeginForm has a Razor invocation source, not a literal HTML form tag.
      // The FORM ring shares the submitter's view-scope evidence chain; it
      // must never out-confidence the ring that located the button itself.
      const formConfidence=sourceOnly?sourceConfidence:uiConfidence;
      if (form !== ui.e && !form.legacyForm) links.push(link('FORM', ui.view.file, form.line, 'form', Math.min(.94, formConfidence),
        formConfidence < .94 ? ['FORM_OWNER_SYNTAX', 'FORM_OWNER_CONFIDENCE_CAPPED'] : ['FORM_OWNER_SYNTAX']));
    } else if (isSubmitInteraction(ui.e, interaction) && (attr(ui.e, 'form') !== undefined || ['submit', 'enter-submit'].includes(interaction))) links.push(missing('FORM', 'FORM_OWNER_UNRESOLVED'));
    if (!sectionActive(ui.view, ui.e.offset, scope)) uncertainty.push('SCRIPT_MARKUP_CONDITIONAL');
    if (native) {
      // Local handler effects do not cancel a browser's default action.
      // Cancellation is kept uncertain without a control-flow proof.
      const cancellation = handlers.some(h => /\bpreventDefault\s*\(|\breturn\s+false\b/.test(h.ast.getText()));
      if (cancellation) uncertainty.push('DEFAULT_ACTION_CANCELLATION_UNVERIFIED');
      endpoints.push(native);
      const nativeRouteVerified=native.route&&(!(native.dynamic&&native.parameterBinding)||native.target&&routeConstraintsVerified(native,native.target,ui,types,catalog.razorBindings));
      if (!isSubmitInteraction(ui.e,interaction) || tagHelperOutputMayRewrite) links.push(link('ACTION', ui.view.file, ui.e.line, isSubmitInteraction(ui.e,interaction) ? 'form submission' : 'anchor navigation', cancellation ? .45 : nativeRouteVerified ? .94 : .65, [native.reason,...(native.route&&!nativeRouteVerified?['ROUTE_CONSTRAINT_UNVERIFIED']:[])]));
      endpointParents.set(native, indexParent(links));
    } else if (!handlers.length) {
      if (scope.reachable.some(({view:rv}) => razorSections(rv).some(sec => !sectionActive(rv, sec.open + 1, scope) && rv.parsed.scriptBlocks.some(b => b.start > sec.open && b.start < sec.end && !b.src)))) uncertainty.push('SCRIPT_MARKUP_CONDITIONAL');
      uncertainty.push('INTERACTION_EFFECT_UNRESOLVED');
    }
    if (tagHelperOutputMayRewrite) for (const action of links.filter(l => l.kind === 'ACTION')) {
      action.confidence = Math.min(action.confidence, tagHelperActionAttributeBound ? 0 : .65);
      action.reasons = unique([...action.reasons, 'TAG_HELPER_OUTPUT_MAY_REWRITE', ...(tagHelperActionAttributeBound ? ['TAG_HELPER_ACTION_ATTRIBUTE_BOUND'] : [])]);
    }
    if(options.onUijsAnalysis) { uijsContext.endpoints=endpoints;uijsContext.uncertainty=uncertainty; }
    // Exact source binding retains independent downstream evidence. The UI
    // ring still caps the complete chain when the browser page is unknown.
    const pageScopeCapReason = pageUnresolved && !sourceOnly ? 'PAGE_SCOPE_UNRESOLVED'
      : pageActions.length > 1 ? 'PAGE_ACTION_AMBIGUOUS'
      : roots.length > 1 ? 'PAGE_VIEW_AMBIGUOUS'
      : pageWarnings.find(w => ['VIEW_NAME_DYNAMIC', 'VIEW_SOURCE_UNRESOLVED', 'VIEW_ARGUMENT_TYPE_UNRESOLVED', 'VIEW_DELEGATION_AMBIGUOUS', 'AREA_SCOPE_UNRESOLVED'].includes(w))
      || (vcSelectionUnverified ? 'VIEW_COMPONENT_SELECTION_UNVERIFIED' : null);
    if (!endpoints.length) {
      if (uncertainty.includes('HTTP_DYNAMIC') && links.at(-1)?.kind === 'HANDLER') return finishMapped(id, links, undefined, interactionInput);
      if (!links.some(l => l.kind === 'ACTION')) links.push(missing('ACTION', 'ACTION_EFFECT_UNRESOLVED'));
      if (uncertainty.length) links.push(missing('ACTION', unique(uncertainty)[0]));
      if (pageScopeCapReason) for (const l of links) if (l.confidence >= .9) { l.confidence = .65; l.reasons = unique([...l.reasons, pageScopeCapReason]); }
      return finishMapped(id, links, uncertainty.length ? undefined : 'YEREL_UI', interactionInput);
    }
    for (const endpoint of endpoints) {
      setIndexParent(links, endpointParents.get(endpoint) || uiIndexParent);
      if (!/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(endpoint.verb)) { links.push(missing('ENDPOINT', 'HTTP_METHOD_UNRESOLVED')); continue; }
      if (!endpoint.route) { const unresolved=missing('ENDPOINT', endpoint.reason);if(endpoint.handlerAmbiguous)unresolved.reasons.push('HANDLER_AMBIGUOUS');links.push(unresolved); continue; }
      if(/&(?:#|[A-Za-z][A-Za-z0-9]*;)/.test(endpoint.rawRoute||'')){links.push(missing('ENDPOINT','URL_ENTITY_DECODING_UNVERIFIED'));continue;}
      const endpointHandler=pageHandler(endpoint.rawRoute||endpoint.route);
      if(endpointHandler===null){links.push(missing('ENDPOINT','RAZOR_PAGE_HANDLER_QUERY_UNVERIFIED'));continue;}
      const endpointUncertainty = [...uncertainty];
      if (endpoint.ambiguousOrigin) endpointUncertainty.push('ORIGIN_LISTENING_AMBIGUOUS');
      if (endpoint.external) endpointUncertainty.push('EXTERNAL_DESTINATION_UNRESOLVED');
      let targets = endpoint.target ? [endpoint.target] : [];
      if (!targets.length) {
        if (endpoint.targetProject !== undefined && endpoint.targetProject !== null) {
          targets = selectRequestActions(actions.filter(a => rootOf(a.type.file) === endpoint.targetProject && a.verb === endpoint.verb && matchesPageHandler(a,endpointHandler) && actionMatches(a, endpoint.route) && (a.mvc5 || a.razorPage || a.minimal || a.legacyApi || hostsControllerProject(sources, endpoint.targetProject, endpoint.targetProject, types))), endpoint.route, endpoint);
        } else if (endpoint.origin) {
          targets = [];
        } else if (ambient.project !== undefined) {
          targets = selectRequestActions(actions.filter(a => rootOf(a.type.file) === ambient.project && a.verb === endpoint.verb && matchesPageHandler(a,endpointHandler) && actionMatches(a, endpoint.route) && (a.mvc5 || a.razorPage || a.minimal || a.legacyApi || hostsControllerProject(sources, ambient.project, ambient.project, types))), endpoint.route, endpoint);
        }
        if (!targets.length && !endpoint.origin && endpoint.reason !== 'ANCHOR_NAVIGATION' && endpoint.reason !== 'NATIVE_FORM_SUBMIT') {
          const cross = actions.filter(a => {
            if (a.verb !== endpoint.verb || !matchesPageHandler(a,endpointHandler) || !actionMatches(a, endpoint.route)) return false;
            const targetProj = rootOf(a.type.file);
            return isCrossProjectProven(ambient.project, targetProj, endpoint, sources, types);
          });
          const crossProjects = unique(cross.map(a => rootOf(a.type.file)));
          if (crossProjects.length === 1) {
            targets = selectRequestActions(cross, endpoint.route, endpoint);
          } else if (crossProjects.length > 1) {
            targets = cross;
          }
        }
      }
      let httpCorsAnalysis;
      if (endpoint.corsRequest) {
        const cors = checkTargetProjectCors(sources, endpoint.targetProject, endpoint.webOrigins, { ...endpoint.corsRequest, action: targets.length === 1 ? targets[0] : null });
        httpCorsAnalysis = cors;
        endpoint.corsAllowed = cors.allowed; endpoint.corsBlocked = cors.blocked; endpoint.corsReason = cors.reason;
        if (['CORS_DISABLED', 'CORS_ORIGIN_FORBIDDEN', 'CORS_CREDENTIALS_WILDCARD_ORIGIN', 'CORS_CREDENTIALS_NOT_ALLOWED'].includes(cors.responseReason)) endpoint.corsResponseReason = cors.responseReason;
      }
      if (endpoint.corsBlocked) endpointUncertainty.push(endpoint.corsReason || 'CORS_PREFLIGHT_BLOCKED');
      const constraintsVerified = targets.length === 1 && routeConstraintsVerified(endpoint, targets[0], ui, types, catalog.razorBindings);
      if (endpoint.formBodyKeys && targets.length === 1) {
        const method = targets[0].method, keys = endpoint.formBodyKeys.map(k => k.toLowerCase());
        const names = (method.parameterNames || []).map(k => k.toLowerCase());
        const scalarTypes = /^(?:int|string|decimal|bool|byte|sbyte|short|ushort|uint|long|ulong|float|double|char)$/;
        const header = csharpCode(sources.get(targets[0].type.file) || '').slice(method.column).split(/\{|=>/)[0];
        const parameters = new RegExp('\\b' + method.name + '\\s*\\(([^()]*)\\)').exec(header)?.[1]?.split(',').map(p => p.trim());
        const plainParameters = parameters?.length === names.length && parameters.every((p, i) =>
          new RegExp('^' + method.parameterTypes[i] + '\\s+' + method.parameterNames[i] + '$').test(p));
        if (new Set(keys).size !== keys.length || keys.length !== names.length || !names.every(n => keys.includes(n)) ||
            !plainParameters || !(method.parameterTypes || []).every(t => scalarTypes.test(t))) endpointUncertainty.push('FETCH_FORM_BINDING_UNVERIFIED');
      }
      const razorBound = (endpoint.razorSegments||endpoint.parameterBinding&&endpoint.dynamic) && constraintsVerified && targets.length === 1 && routeShape(targets[0].route) === routeShape(endpoint.route);
      const form=isSubmitInteraction(ui.e,interaction)?formFor(ui):null;
      const antiforgeryUnverified=endpoint===native&&endpoint.verb!=='GET'&&form&&attr(form,'asp-antiforgery')?.toLowerCase()==='false'&&targets.length===1&&
        requiresAntiforgery(targets[0],types,sources);
      const corsLimit = endpoint.corsReason === 'CORS_ORIGIN_DEPLOYMENT_ASSUMED' ? .90 : 1;
      const corsReasons = endpoint.corsAllowed ? ['CORS_PREFLIGHT_ALLOWED', endpoint.corsReason].filter(Boolean) : [];
      const confidence = Math.min(corsLimit, endpointUncertainty.length ? 0.45 : endpoints.length > 1 ? 0.6 : endpoint.builtinConditional || antiforgeryUnverified || !constraintsVerified || endpoint.dynamic && !razorBound ? 0.65 : 0.96);
      const outputRoute = targets.length === 1 ? routePath(apiVersionRoute(targets[0], endpoint.route) || targets[0].route) : '/{unresolved}';
      links.push(link('ENDPOINT', ui.view.file, ui.e.line, endpoint.verb + ' ' + outputRoute, confidence,
        [endpoint.reason, ...(endpoint.dataAttributeSource ? ['DATA_ATTRIBUTE_LITERAL_UNIQUE'] : []), ...(endpoint.confirmMainFlow ? ['CONFIRM_DIALOG_MAIN_FLOW'] : []), ...(antiforgeryUnverified?['ANTIFORGERY_TOKEN_UNVERIFIED']:[]), ...(!constraintsVerified ? ['ROUTE_CONSTRAINT_UNVERIFIED'] : []), ...(razorBound ? ['RAZOR_ROUTE_TEMPLATE_UNIQUE'] : endpoint.dynamic ? ['DYNAMIC_ROUTE_EXPRESSION'] : endpoint.parameterBinding ? ['ROUTE_PARAMETER_BINDING_UNIQUE'] : ['LITERAL_ROUTE']), ...(endpoint.queryOnlyDynamic ? ['STATIC_ROUTE_DYNAMIC_QUERY'] : []), ...(endpoints.length > 1 ? ['MULTIPLE_HTTP_DESTINATIONS'] : []), ...(endpoint.builtinConditional ? ['CLIENT_BUILTIN_RETURN_CONDITIONAL'] : []), ...endpointUncertainty, ...corsReasons], { method: endpoint.verb, route: outputRoute, ...(endpoint.dataAttributeSource ? { dataAttributeSource: endpoint.dataAttributeSource } : {}) }));
      const sourceKind = targets.length === 1 && !targets[0].razorPage && sourceControllerActionKind(targets[0].type, types, sources);
      const isApi = targets.length === 1 && (targets[0].legacyApi || targets[0].minimal || (sourceKind ? sourceKind === 'API_ACTION' : targets[0].type.attributes?.some(a => a.name === 'ApiController') || targets[0].type.bases?.some(b => ['ControllerBase', 'ApiController'].includes(b))));
      const isApiCall = isApi || /^\/api(?:\/|$)/i.test(endpoint.route || endpoint.rawRoute || '') || !!endpoint.origin;
      if (options.onHttpAnalysis) options.onHttpAnalysis(exportHttpResolution(sources, {
        family: 'BROWSER', file: ui.view.file, line: ui.e.line, request: endpoint,
        candidates: actions.filter(a => a.verb === endpoint.verb && actionMatches(a, endpoint.route)), selected: targets,
        constraintsVerified, corsAnalysis: httpCorsAnalysis, bindings: [links.at(-1), targets.length === 1 ? {
          kind: isApi ? 'API_ACTION' : 'WEB_ACTION', file: (targets[0].owner||targets[0].type).file,
          line: targets[0].method.line, symbol: (targets[0].owner||targets[0].type).name+'.'+targets[0].method.signature
        } : { kind: isApiCall ? 'API_ACTION' : 'WEB_ACTION' }]
      }));
      if (targets.length !== 1) {
        const unresolved=missing(isApiCall ? 'API_ACTION' : 'WEB_ACTION', endpoint.ambiguousOrigin || targets.length ? 'ROUTE_AMBIGUOUS' : 'ROUTE_UNRESOLVED');
        if(ambiguousRazorHandler(targets))unresolved.reasons.push('HANDLER_AMBIGUOUS');if(targets.some(t=>t.routeReasons?.includes('PAGE_ROUTE_AMBIGUOUS')))unresolved.reasons.push('PAGE_ROUTE_AMBIGUOUS');
        links.push(unresolved);continue;
      }
      const target = targets[0];
      const actionConfidence = Math.min(corsLimit, endpointUncertainty.length ? 0.45 : !endpoint.builtinConditional && constraintsVerified&&!antiforgeryUnverified ? 0.94 : .65);
      links.push(actionLink(isApi ? 'API_ACTION' : 'WEB_ACTION', target, actionConfidence,
        [target.minimal?'MINIMAL_API_ROUTE_UNIQUE':target.razorPage?'RAZOR_PAGE_HANDLER_UNIQUE':target.conventional ? 'CONVENTIONAL_ROUTE_UNIQUE' : 'ATTRIBUTE_ROUTE_UNIQUE', ...(antiforgeryUnverified?['ANTIFORGERY_TOKEN_UNVERIFIED']:[]), ...(!constraintsVerified ? ['ROUTE_CONSTRAINT_UNVERIFIED'] : []), ...(endpoint.builtinConditional ? ['CLIENT_BUILTIN_RETURN_CONDITIONAL'] : []), ...corsReasons, ...(endpoint.corsBlocked ? [endpoint.corsReason || 'CORS_PREFLIGHT_BLOCKED'] : []), ...(endpoint.corsReason === 'SIMPLE_REQUEST_NO_PREFLIGHT' ? ['CORS_SIMPLE_REQUEST_SERVER_REACHABLE_RESPONSE_UNVERIFIED', ...(endpoint.corsResponseReason ? [endpoint.corsResponseReason] : [])] : [])]));
      if ((target.conventional||target.razorPage||target.minimal||target.legacyApi) && (target.uncertain || (target.fallback && !target.proven))) { const last=links.at(-1);last.confidence=Math.min(last.confidence,target.uncertain ? .65 : .88);last.reasons.push(target.uncertain?target.conventional?'CONVENTIONAL_ROUTE_REGISTRATION_UNVERIFIED':'ROUTE_REGISTRATION_UNVERIFIED':'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE');if(target.razorPage&&target.routeReasons?.length)for(const r of target.routeReasons)if(!last.reasons.includes(r))last.reasons.push(r); }
      const refitStart = links.length;
      appendRefit(target, new Set());
      if (endpoint.builtinConditional) {
        for (const l of links.slice(refitStart)) {
          if (l.confidence >= .9) {
            l.confidence = .65;
            l.reasons = unique([...(l.reasons || []), 'CLIENT_BUILTIN_RETURN_CONDITIONAL']);
          }
        }
      }
    }
    if (pageScopeCapReason) for (const l of links) if (l.confidence >= .9) { l.confidence = .65; l.reasons = unique([...l.reasons, pageScopeCapReason]); }
    return finishMapped(id, links, undefined, interactionInput);

    function appendRefit(action, visited) {
      const parent = indexParent(links);
      try { return appendRefitBody(action, visited); }
      finally { setIndexParent(links, parent); }
    }
    function appendRefitBody(action, visited) {
      const indexParentForAction = indexParent(links);
      if(action.minimal&&!action.type.minimalApi&&!action.minimalMethodGroup){links.push({...missing('TABLE','MINIMAL_HANDLER_CONTINUATION_UNRESOLVED'),file:action.type.file,line:action.method.line});return;}
      const key = action.type.file + ':' + action.type.qualifiedName + ':' + action.method.column + ':' + action.method.signature;
      if (visited.has(key)) { links.push(missing('REFIT', 'ACTION_CALL_CYCLE')); return; }
      visited.add(key);
      const root=action;
      const transportCaps = new Map();
      const continuation = action => {
      const caller = indexParent(links);
      const refitCalls = new Set();
      if (root.viewRenderComponent && action.method === root.method) for (const call of componentResultCalls(action.method)) {
        if (componentViewName(call) !== null) refitCalls.add(call);
      }
      const httpCalls = action.method.calls.filter(c => c.http);
      for (const call of httpCalls) {
        refitCalls.add(call);
        for(const setup of action.method.calls) if(call.http.factory&&setup.name==='CreateClient'&&setup.line===call.http.setupLine&&setup.column===call.http.setupColumn&&setup.spanLength===call.http.setupSpanLength) refitCalls.add(setup);
      }
      for (const call of action.method.calls) if (refits.some(r => (r.type.name === call.receiverType || r.type.qualifiedName === call.receiverType) && r.method.name === call.name)) refitCalls.add(call);
      for (const call of action.method.calls) if ((!call.receiver || call.receiver === 'this') && actions.some(a => a.type === action.type && a.method.name === call.name && a.verb === action.verb)) refitCalls.add(call);
      // Transport calls may live in a service reached through a source-bound
      // controller call. The backend walker retains the composition root/DI
      // context and asks this hook for only the represented transport calls.
      for (const call of httpCalls) {
        setIndexParent(links, caller);
        const destination = httpDestination(call,action,catalog,sources);
        const versionRequest = destination?.route ? destination.route + (destination.versionQuery || '') : null;
        const handlerReasons = interposition.httpReasons([action.type.name,action.type.qualifiedName,call.receiverType],root.type.file,call.http?.clientName);
        const handlerStart = links.length;
        try {
        const routeCandidates=destination?.route ? selectWebApiActions(actions.filter(a => a.verb === destination.verb && actionMatches(a,versionRequest)),destination) : [];
        const origins=routeCandidates.map(a=>({action:a,status:httpOriginStatus(destination.origin,a,sources)}));
        const unverifiedOrigin=origins.some(o=>o.status==='UNVERIFIED');
        const matching = origins.filter(o=>o.status==='MATCH').map(o=>o.action);
        const originRes = destination?.origin ? resolveOriginProject(sources, destination.origin) : null;
        const callerProject = rootOf(action.type.file);
        const rootProject = rootOf(root.type.file);
        const singleCandidate = routeCandidates.length === 1 ? routeCandidates[0] : null;
        const targetProject = singleCandidate ? rootOf(singleCandidate.type.file) : null;
        const candidateTyped = Boolean(singleCandidate && typedHttpPath(destination, singleCandidate));
        const portMatched = Boolean(singleCandidate && !unverifiedOrigin && matching.length === 1 && matching[0] === singleCandidate);
        const devOnlyMismatch = Boolean(singleCandidate && origins[0]?.status === 'MISMATCH' &&
          !originRes?.ambiguous && !originRes?.targetProject &&
          hasOnlyLaunchSettingsOrigin(sources, targetProject));
        const workspaceOriginCompatible = Boolean(singleCandidate && (
          portMatched ||
          (unverifiedOrigin && origins.every(o => o.status === 'UNVERIFIED') && originRes && !originRes.matchingProjects.length && !originRes.ambiguous) ||
          devOnlyMismatch
        ));
        const workspaceRouteUnique = Boolean(
          destination?.route &&
          destination.verb &&
          destination.parameterInterpolated !== false &&
          !destination.activationUncertain &&
          (destination.hasUniqueSourceBaseAddress || destination.sourceConfigurationPathOnly) &&
          !destination.basePathMismatch &&
          singleCandidate &&
          !singleCandidate.uncertain &&
          !singleCandidate.razorPage &&
          (singleCandidate.minimal || singleCandidate.legacyApi || !singleCandidate.conventional) &&
          candidateTyped &&
          callerProject && targetProject && callerProject !== targetProject && rootProject !== targetProject &&
          !isKnownThirdPartyHost(destination.origin) &&
          (workspaceOriginCompatible || destination.sourceConfigurationPathOnly)
        );
        const loopbackCandidate = !matching.length && unverifiedOrigin && origins.every(o => o.status === 'UNVERIFIED') &&
          originRes && !originRes.matchingProjects.length && !originRes.ambiguous &&
          /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(destination.origin)
          ? disambiguateByPrecedence(routeCandidates, destination.route) : [];
        const api = workspaceRouteUnique ? [singleCandidate] : (!unverifiedOrigin && matching.length ? disambiguateByPrecedence(matching, destination.route) : (loopbackCandidate.length === 1 ? loopbackCandidate : []));
        const externalOrigin = !!(destination?.origin && originRes?.external && !api.length);
        const originReason = workspaceRouteUnique ? null : (routeCandidates.length&&(!matching.length||unverifiedOrigin)?(unverifiedOrigin?'HTTPCLIENT_ORIGIN_UNVERIFIED':'HTTPCLIENT_ORIGIN_MISMATCH'):externalOrigin?'EXTERNAL_ENDPOINT':null);
        const typed=api.length===1&&apiVersionRequestVerified(api[0],versionRequest)&&typedHttpPath(destination,{...api[0],route:apiVersionRoute(api[0],versionRequest)||api[0].route});
        const externalBoundary = !!destination?.route && !destination.sourceConfigurationPathOnly && !routeCandidates.length && !destination.dynamic && !destination.activationUncertain && externalHttpReceiverProven(call,action,sources,catalog);
        const semanticUnavail = Boolean(destination?.fallback && !api[0]?.proven && !(workspaceRouteUnique && api[0]?.method?.semantic?.sourceIdentity));
        if (options.onHttpAnalysis) options.onHttpAnalysis(exportHttpResolution(sources, {
          family: 'HTTP_CLIENT', file: action.type.file, line: call.line,
          clientKey: call.http?.clientName || call.receiverType || action.type.qualifiedName,
          request: workspaceRouteUnique && !destination?.origin ? { ...destination, origin: 'http://127.0.0.1', hasUniqueSourceBaseAddress: true } : destination,
          candidates: routeCandidates, selected: api,
          origins: workspaceRouteUnique && singleCandidate ? origins.map(o => o.action === singleCandidate ? { ...o, status: 'MATCH' } : o) : origins,
          constraintsVerified: typed,
          semanticUnverified: semanticUnavail,
          handlerReasons, handlerChain: interposition.readHttpHandlers([action.type.name,action.type.qualifiedName,call.receiverType],root.type.file,call.http?.clientName), bindings: [
            { kind: 'HTTP_CLIENT', file: action.type.file, line: call.line, symbol: call.name+'(...)' },
            { kind: 'SERVICE', file: (action.owner||action.type).file, line: action.method.line, symbol: (action.owner||action.type).name+'.'+action.method.signature },
            ...(api.length === 1 ? [{kind:'API_ACTION',file:(api[0].owner||api[0].type).file,line:api[0].method.line,symbol:(api[0].owner||api[0].type).name+'.'+api[0].method.signature}] : [{kind:'API_ACTION'}]),
            {kind:'EXTERNAL_SERVICE',file:action.type.file,line:call.line,symbol:destination?.verb+' '+destination?.route}
          ]
        }));
        const confidence = handlerReasons.length ? .65 : externalBoundary ? .92 : !destination?.route || !typed || originReason || destination.activationUncertain ? .65 : semanticUnavail ? .88 : (workspaceRouteUnique && !portMatched ? .92 : .94);
        const transportReasons = [destination?.reason || 'HTTPCLIENT_DESTINATION_UNRESOLVED',...(workspaceRouteUnique?['HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE',...(portMatched?['HTTPCLIENT_ORIGIN_PORT_MATCH']:[])]:[]),...(originReason?[originReason]:[]),...(externalOrigin&&originReason!=='EXTERNAL_ENDPOINT'?['EXTERNAL_ENDPOINT']:[]),...(destination?.activationUncertain?['HTTPCLIENT_CALL_ACTIVATION_UNVERIFIED']:[]),...(destination?.dynamic?[typed?'HTTPCLIENT_TYPED_PATH_PARAMETER':'HTTPCLIENT_DYNAMIC_PATH_UNVERIFIED']:[]),...(semanticUnavail?['SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE']:[])];
        const methodOwner = action.owner || action.type;
        transportReasons.push(...handlerReasons);
        const methodSymbol = methodOwner.name + '.' + action.method.signature;
        const sourceClassWrapper = methodOwner.kind === 'ClassDeclaration' && !methodOwner.metadataOnly;
        const representedMethod = links.find(l => ['WEB_ACTION', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'VIEW_COMPONENT', 'TAG_HELPER'].includes(l.kind) &&
          l.file === methodOwner.file && l.line === action.method.line && l.symbol === methodSymbol);
        // R32: a source class wrapper is a method ring, located at its declaration.
        // Reuse an existing service ring, retaining every transport confidence cap.
        // Controller actions and interface declarations keep their transport ring.
        if (sourceClassWrapper && representedMethod?.kind === 'SERVICE') {
          representedMethod.reasons = unique([...representedMethod.reasons, ...transportReasons]);
          const previous = transportCaps.get(representedMethod);
          transportCaps.set(representedMethod, {
            confidence: Math.min(previous?.confidence ?? 1, confidence),
            reasons: unique([...(previous?.reasons || []), ...transportReasons])
          });
        } else if (sourceClassWrapper && !representedMethod) {
          const wrapper = link('SERVICE', methodOwner.file, action.method.line, methodSymbol, confidence, transportReasons);
          links.push(wrapper);
          transportCaps.set(wrapper, { confidence, reasons: transportReasons });
        } else {
          links.push(link('HTTP_CLIENT', action.type.file, call.line, call.name + '(...)', confidence, transportReasons));
        }
        if (!destination?.route) { links.push(missing('API_ACTION',destination?.reason || 'HTTPCLIENT_DESTINATION_UNRESOLVED'));continue; }
        if (externalBoundary) {
          const unresolvedApi = workspaceApiRouteUnresolved(destination.route, destination.origin, types, sources, actions);
          links.push(link('EXTERNAL_SERVICE', action.type.file, call.line, destination.verb + ' ' + destination.route, unresolvedApi ? .65 : .92, ['EXTERNAL_SERVICE_SOURCE_UNAVAILABLE', 'API_ROUTE_ZERO_CANDIDATES', ...(unresolvedApi ? ['API_IN_WORKSPACE_ROUTE_UNRESOLVED'] : [])]));
        }
        else if (api.length !== 1) links.push({ ...missing('API_ACTION',originReason|| (api.length?'API_ROUTE_AMBIGUOUS':'API_ROUTE_UNRESOLVED')), ...(externalOrigin&&originReason&&originReason!=='EXTERNAL_ENDPOINT'?{reasons:[originReason,'EXTERNAL_ENDPOINT']}:{}) });
        else {
          const unverifiedLoopback = Boolean(originReason);
          const apiStart = links.length;
          links.push(actionLink('API_ACTION',api[0],confidence,['HTTPCLIENT_API_ROUTE_UNIQUE',...(workspaceRouteUnique?['HTTPCLIENT_ORIGIN_WORKSPACE_ROUTE_UNIQUE',...(portMatched?['HTTPCLIENT_API_ORIGIN_UNIQUE','HTTPCLIENT_ORIGIN_PORT_MATCH']:[])]:[unverifiedLoopback?originReason:'HTTPCLIENT_API_ORIGIN_UNIQUE']),...(semanticUnavail?['SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE']:[])]));
          appendRefit(api[0],new Set(visited));
          if (unverifiedLoopback) {
            for (const l of links.slice(apiStart)) {
              if (l.confidence > .65) {
                l.confidence = .65;
                l.reasons = unique([...(l.reasons || []), originReason]);
              }
            }
          }
        }
        } finally {
          if (handlerReasons.length) for (const l of links.slice(handlerStart)) {
            l.confidence = Math.min(l.confidence,.65);
            l.reasons = unique([...l.reasons,...handlerReasons]);
          }
        }
      }
      for (const call of action.method.calls) {
        setIndexParent(links, caller);
        if (!call.receiver || call.receiver === 'this') {
          const delegates = unique(actions.filter(a => a.type === action.type && a.method.name === call.name && a.verb === action.verb).map(a => a.method)).map(m => actions.find(a => a.type === action.type && a.method === m));
          if (delegates.length === 1) appendRefit(delegates[0], new Set(visited));
          continue;
        }
        if (!call.receiverType) continue;
        const matches = refits.filter(r => (r.type.name === call.receiverType || r.type.qualifiedName === call.receiverType) && r.method.name === call.name &&
          (call.argumentCount === undefined || call.argumentCount >= (r.method.requiredParameterCount ?? r.method.parameterCount) && call.argumentCount <= r.method.parameterCount));
        if (!matches.length) continue;
        if (matches.length !== 1) { links.push(missing('REFIT', 'REFIT_OVERLOAD_AMBIGUOUS')); continue; }
        const refit = matches[0];
        const multiple = action.method.calls.filter(c => c.receiverType && refits.some(r => (r.type.name === c.receiverType || r.type.qualifiedName === c.receiverType) && r.method.name === c.name)).length > 1;
        const handlerReasons = interposition.httpReasons([refit.type.name,refit.type.qualifiedName],root.type.file);
        const handlerStart = links.length;
        const recipe = Boolean(options.semantic && refit.method.semantic?.status !== 'RESOLVED' && refitPackageRecipe(refit, action, sources, catalog));
        const refitLink = actionLink('REFIT', refit, recipe && !refit.method.semantic?.sourceIdentity ? .92 : .94, ['DECLARED_RECEIVER_TYPE', 'REFIT_ATTRIBUTE', 'REFIT_METHOD_UNIQUE', ...(recipe ? ['REFIT_PACKAGE_RECIPE'] : []), 'CALL_SITE_LINE_' + call.line, ...(multiple ? ['MULTIPLE_API_CALLS', 'API_BRANCH_TARGET_UNIQUE', 'API_CALL_' + call.name] : [])]);
        if (recipe) refitLink.reasons = refitLink.reasons.filter(r => !['TYPE_SEMANTICS_UNVERIFIED', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'].includes(r));
        if (catalog.diUnverifiedClientContracts?.includes(rootOf(action.type.file) + ':' + refit.type.qualifiedName)) {
          refitLink.confidence = Math.min(refitLink.confidence, .65);
          refitLink.reasons = unique([...refitLink.reasons, 'HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED']);
        }
        links.push(refitLink);
        const matchesRefit = (a, route) => {
          const resolved = apiVersionRoute(a, route);
          if (a.verb !== refit.verb || !resolved || !actionMatches(a,route) || routeShape(resolved) !== routeShape(route)) return false;
          if (!(hasUrlApiVersion(a.route) || a.apiVersion?.active && !a.apiVersion.neutral) || !routePath(route).includes('{')) return true;
          const parameters = [...routePath(route).matchAll(/\{(\w+)\}/g)];
          const pathTypes = parameters.map(([,name]) => refit.method.parameterTypes[refit.method.parameterNames.indexOf(name)]);
          return typedHttpPath({route:routePath(route).replace(/\{\w+\}/g,'{dynamic}'),dynamic:true,pathTypes},{...a,route:resolved});
        };
        let api = actions.filter(a => matchesRefit(a, refit.route));
        let refitRoutes = [];
        if (!api.length) {
          refitRoutes = resolveRefitBaseRoutes(refit, action, sources, catalog);
          if (refitRoutes.length === 1) {
            const { combinedRoute, targetProject } = refitRoutes[0];
            api = actions.filter(a => matchesRefit(a, combinedRoute) && (!targetProject || rootOf(a.type.file) === targetProject));
          }
        }
        if (options.onHttpAnalysis) {
          const route = refitRoutes.length === 1 ? refitRoutes[0].combinedRoute : refit.route;
          const constraintsVerified = api.length === 1 && (!refit.route.includes('{') || typedHttpPath({route:refit.route.replace(/\{\w+\}/g,'{dynamic}'),dynamic:true,pathTypes:[...refit.route.matchAll(/\{(\w+)\}/g)].map(([,name])=>refit.method.parameterTypes[refit.method.parameterNames.indexOf(name)])},{...api[0],route:apiVersionRoute(api[0],route)||api[0].route}));
          const refitOrigin = resolveRefitShadowOrigin(refit, action, root, api, constraintsVerified, sources, catalog);
          options.onHttpAnalysis(exportHttpResolution(sources, {
            family: 'REFIT', file: action.type.file, line: call.line, clientKey: refit.type.qualifiedName,
            request: { verb: refit.verb, route, origin: refitOrigin.origin, hasUniqueSourceBaseAddress: refitOrigin.hasUniqueSourceBaseAddress, typedRegistrationUncertain: refitOrigin.typedRegistrationUncertain }, candidates: api, selected: api,
            origins: refitOrigin.origins,
            constraintsVerified,
            handlerReasons, handlerChain: interposition.readHttpHandlers([refit.type.name,refit.type.qualifiedName],root.type.file), refit, bindings: [refitLink,
              ...(api.length === 1 ? [{kind:'API_ACTION',file:(api[0].owner||api[0].type).file,line:api[0].method.line,symbol:(api[0].owner||api[0].type).name+'.'+api[0].method.signature}] : [{kind:'API_ACTION'}]),
              {kind:'EXTERNAL_SERVICE',file:action.type.file,line:call.line,symbol:refit.verb+' '+refit.route}]
          }));
        }
        if (!api.length) {
          const configuredOrigin = refitConfiguredOrigin(refit, action, sources, catalog);
          const candidateRoute = refitRoutes.length === 1 ? refitRoutes[0].combinedRoute : refit.route;
          const unresolvedApi = workspaceApiRouteUnresolved(candidateRoute, configuredOrigin, types, sources, actions);
          links.push(link('EXTERNAL_SERVICE', action.type.file, call.line, refit.verb + ' ' + refit.route, unresolvedApi ? .65 : .92, ['EXTERNAL_SERVICE_SOURCE_UNAVAILABLE', 'API_ROUTE_ZERO_CANDIDATES', ...(unresolvedApi ? ['API_IN_WORKSPACE_ROUTE_UNRESOLVED'] : [])]));
        }
        else if (api.length !== 1) links.push(missing('API_ACTION', 'API_ROUTE_AMBIGUOUS'));
        else {
          const versionVerified = apiVersionRequestVerified(api[0], refitRoutes.length === 1 ? refitRoutes[0].combinedRoute : refit.route);
          const sourceVersionProven = hasUrlApiVersion(api[0].route) || api[0].apiVersion?.active && !api[0].apiVersion.neutral && versionVerified;
          links.push(actionLink('API_ACTION', api[0], !versionVerified ? .65 : sourceVersionProven || substitutedProjects.has(projectOf((api[0].owner || api[0].type).file)) && api[0].method.semantic?.sourceIdentity ? .92 : .9, ['REFIT_API_ROUTE_UNIQUE', 'REFIT_CALL_' + call.name, ...(!versionVerified ? ['API_VERSION_UNVERIFIED'] : [])]));
          appendRefit(api[0], new Set(visited));
        }
        if (handlerReasons.length) for (const l of links.slice(handlerStart)) {
          l.confidence = Math.min(l.confidence,.65);
          l.reasons = unique([...l.reasons,...handlerReasons]);
        }
      }
      setIndexParent(links, caller);
      return refitCalls;
      };
      const downstreamStart = links.length;
      appendBackend(root,links,{controller:true,onContinuation:continuation});
      if (root.interpositionReasons?.length) for (const l of links.slice(downstreamStart)) {
        l.confidence = Math.min(l.confidence,.65);
        l.reasons = unique([...l.reasons,...root.interpositionReasons]);
      }
      // Declaration/DI proofs may raise a service ring during backend traversal.
      // They cannot raise the confidence of its removed transport ring.
      for (const [method, cap] of transportCaps) {
        method.confidence = Math.min(method.confidence, cap.confidence);
        method.reasons = unique([...method.reasons, ...cap.reasons]);
      }
      const ownDownstream = links.slice(downstreamStart).some(l => ['REFIT', 'HTTP_CLIENT', 'SERVICE', 'REPOSITORY', 'DBSET', 'TABLE', 'UNRESOLVED'].includes(l.kind));
      setIndexParent(links, indexParentForAction);
      appendViewRender(root, visited, ownDownstream);
    }

    // R40: reaching an MVC action is not completion of its rendered data flow.
    // Use the same lookup/composition rules as UI discovery, then enter only a
    // single unconditional, source-bound component. Unsupported rendering caps
    // the represented action rather than inventing a missing data destination.
    function appendViewRender(action, visited, ownDownstream, readOnlyScope = null) {
      if (action.viewRenderComponent) return;
      const viewCalls = action.method.calls.filter(c => c.returnsResult && ['View', 'PartialView'].includes(c.name) && (!c.receiver || c.receiver === 'this'));
      const vcCalls = action.method.calls.filter(c => c.name === 'ViewComponent' && (!c.receiver || c.receiver === 'this'));
      if (!action.razorPage && !viewCalls.length) {
        if (vcCalls.length && (readOnlyScope || options.onRenderAnalysis)) {
          const project = projectRoot(sources, action.type.file);
          const allowed = new Set([project, ...views.razorProjects(project), ...sourceProjectClosure(sources)(project)]);
          const vcComponents = vcCalls.flatMap(vcCall => {
            const rawArg = vcCall.arguments?.[0] || (/nameof\s*\(\s*(?:[A-Za-z_]\w*\s*\.\s*)*([A-Za-z_]\w*)\s*\)/.exec(vcCall.expression || '')?.[1]) ||
              (/typeof\s*\(\s*([A-Za-z_][\w.]*)\s*\)/.exec(vcCall.expression || '')?.[1]?.split('.').pop());
            if (!rawArg) return [];
            const targetName = rawArg.replace(/ViewComponent$/, '');
            const candidates = types.filter(t => {
              if (t.metadataOnly || t.isAbstract || t.attributes.some(a => a.name === 'NonViewComponent') || !allowed.has(projectRoot(sources, t.file))) return false;
              if (!t.name.endsWith('ViewComponent') && !t.bases.some(b => /(?:^|\.)ViewComponent$/.test(b)) && !t.attributes.some(a => a.name === 'ViewComponent')) return false;
              const attribute = t.attributes.find(a => a.name === 'ViewComponent');
              const name = attribute?.named?.Name || attribute?.value || t.name.replace(/ViewComponent$/, '');
              return name.toLowerCase() === targetName.toLowerCase();
            });
            if (candidates.length !== 1) return [];
            const type = candidates[0], invokes = type.methods.filter(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
            if (invokes.length !== 1) return [];
            return [{ type, method: invokes[0], verb: action.verb, renderViewFile: null, renderName: targetName, renderOffset: vcCall.line, mainPath: true, mainPathReason: 'ACTION_CALLS_COMPONENT', viewUncertain: true }];
          });
          if (readOnlyScope) return { components: vcComponents, uncertain: true, directComponentCall: true, uncertainViews: new Set(), unresolvedComponentRefs: [], conditionalRender: false };
          const emptyScope = renderScope(views, []);
          renderContexts.push({ scope: emptyScope, roots: [], action, components: vcComponents, uncertain: true, warnings: ['VIEW_COMPONENT_ACTION_RETURN'],
            projectId: project, compositionComponents: vcComponents, compositionUncertain: true, ownDownstream: ownDownstream === true, directComponentCall: true,
            uninspectedViews: [], candidateViews: [], pageActions: [action] });
        }
        return;
      }
      const warnings = [];
      const roots = viewsForAction(views, action, actions, warnings);
      const tree = readOnlyScope || renderScope(views, roots, undefined, { actionData: true });
      const conditionalRender = viewCalls.some(c => c.navigationFlowSafe === false || c.executionUnreachable);
      let uncertain = roots.length !== 1 || warnings.length > 0 || tree.warnings.some(w => w !== 'COMPOSITION_REUSED') ||
        action.type.methods.some(m => ['View', 'PartialView'].includes(m.name)) || vcCalls.length > 0;
      if (action.razorPage && !action.implicitRazorGet && !['void', 'Task', 'System.Threading.Tasks.Task'].includes(action.method.returnType) &&
          !componentResultCalls(action.method).some(c => c.name === 'Page' && (!c.receiver || c.receiver === 'this'))) uncertain = true;
      const components = [], uncertainViews = new Set(), unresolvedComponentRefs = [];
      // Component result templates have no renderPosition: their render edge
      // crosses an invocation. Data dispatch needs unconditional execution,
      // not emitted-markup coordinates, including partials in that template.
      const unconditionalSite = (v, off) => Number.isInteger(off) && unconditionalMarkup(v, off) &&
        sectionActive(v, off, tree) && (tree.renderEdges || []).filter(e => e.child === v.file).length <= 1;
      const inspect = (view, inheritedConditional = false) => {
        const text = view.text.replace(/@\*[\s\S]*?\*@/g, m => m.replace(/[^\r\n]/g, ' '));
        const imports = [...sources].filter(([f]) => posix.basename(f) === '_ViewImports.cshtml' && view.file.startsWith(posix.dirname(f) + '/')).map(([, t]) => t);
        // Injected calls and child actions need their own source/activation
        // proof. They must not disappear behind an otherwise static template.
        const injected = [...[...imports, text].join('\n').matchAll(/^\s*@inject\s+\S+\s+(\w+)/gm)].map(m => m[1]);
        const hasInjectedCall = injected.some(name => new RegExp('\\b' + esc(name) + '\\s*[.?!]\\s*\\w+').test(text));
        const hasChildActionCall = /\bHtml\s*\.\s*(?:Action|RenderAction)\s*\(/.test(text);
        if (hasInjectedCall || hasChildActionCall ||
            /@(?:await\s+)?(?!Component\b|Html\b|RenderBody\b|RenderSection(?:Async)?\b|if\b|foreach\b|for\b|while\b|switch\b|nameof\b|typeof\b)[\w.]+\s*\(/.test(text)) uncertain = true;
        const inlineCalls = [...text.matchAll(/@(?:await\s+)?(?!Component\b|Html\b|RenderBody\b|RenderSection(?:Async)?\b|if\b|foreach\b|for\b|while\b|switch\b|nameof\b|typeof\b)([\w.]+)\(/g)];
        const hasUncertainInlineCall = inlineCalls.some(m => view.modelUnresolved || view.modelTypeUnresolved ||
          !/^Model(?:\.[A-Za-z_]\w*)+\.(?:ToString|FirstOrDefault|First|SingleOrDefault|LastOrDefault|Count|Any)$/.test(m[1]));
        let hasCodeBlockCall = false;
        for (const block of text.matchAll(/@\s*\{|@(?:functions|code)\s*\{/g)) {
          if (view.parsed.rawRegions.some(([a, b]) => block.index >= a && block.index < b)) continue;
          const open = text.indexOf('{', block.index), end = skipBalancedText(text, open);
          if (end < 0 || /\b\w+\s*(?:<[^<>]+>)?\s*\(/.test(csharpCode(text.slice(open + 1, end - 1)))) { uncertain = true; hasCodeBlockCall = true; }
        }
        let hasUnboundVcTag = false;
        // An unbound vc tag may be missing imports, ambiguous or unsupported.
        for (const element of view.elements) if (/(?:^|:)vc:/.test(element.originalTagLower || element.tagLower) &&
          !view.references.some(r => r.component && r.offset === element.offset)) { uncertain = true; hasUnboundVcTag = true; }
        if (hasInjectedCall || hasChildActionCall || hasUncertainInlineCall || hasCodeBlockCall || hasUnboundVcTag || view.references.some(r => r.dynamic)) uncertainViews.add(view.file);
        for (const reference of view.references) {
          const conditional = inheritedConditional || view.conditionals.some(c => reference.offset >= c.start && reference.offset < c.end) ||
            environmentConditionAt(view, reference.offset).conditional || !unconditionalSite(view, reference.offset);
          if (reference.dynamic || conditional) uncertain = true;
          if (!reference.component) continue;
          const project = rootOf(view.file);
          const allowed = new Set([project, ...views.razorProjects(project), ...sourceProjectClosure(sources)(project)]);
          const candidates = types.filter(t => {
            if (t.metadataOnly || t.isAbstract || t.attributes.some(a => a.name === 'NonViewComponent') || !allowed.has(rootOf(t.file))) return false;
            if (!t.name.endsWith('ViewComponent') && !t.bases.some(b => /(?:^|\.)ViewComponent$/.test(b)) && !t.attributes.some(a => a.name === 'ViewComponent')) return false;
            const attribute = t.attributes.find(a => a.name === 'ViewComponent');
            const name = attribute?.named?.Name || attribute?.value || t.name.replace(/ViewComponent$/, '');
            return name.toLowerCase() === reference.name.toLowerCase();
          });
          if (candidates.length && compiledComponentCandidates(types, reference.name, project).length) {
            uncertain = true; links.push(link('VIEW_COMPONENT',null,null,null,.65,['VIEW_COMPONENT_AMBIGUOUS']));
            unresolvedComponentRefs.push({ renderViewFile: view.file, renderName: reference.name, renderOffset: reference.offset });
            continue;
          }
          if (!candidates.length) {
            const compiled = compiledComponentCandidates(types, reference.name, project);
            if (compiled.length === 1 && !reference.dynamic && !conditional) {
              components.push({ type:compiled[0], compiled:true, verb:action.verb, renderViewFile:view.file, renderName:reference.name,
                ...(readOnlyScope?{renderOffset:reference.offset,conditional:Boolean(conditional)}:{}) });
              continue;
            }
            if (compiled.length > 1) links.push(link('VIEW_COMPONENT', null, null, null, .65, ['VIEW_COMPONENT_AMBIGUOUS']));
          }
          if (candidates.length !== 1) { uncertain = true; unresolvedComponentRefs.push({ renderViewFile: view.file, renderName: reference.name, renderOffset: reference.offset }); continue; }
          const type = candidates[0], invokes = type.methods.filter(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
          const returns = invokes.length === 1 ? componentResultCalls(invokes[0]) : [];
          const names = unique(returns.map(componentViewName));
          if (type.syntaxErrors || type.preprocessorUncertain || type.methods.some(m => m.name === 'View') ||
              !type.bases.some(b => /(?:^|\.)ViewComponent$/.test(b)) || invokes.length !== 1 || !returns.length || names.length !== 1 || names[0] === null) {
            uncertain = true; unresolvedComponentRefs.push({ renderViewFile: view.file, renderName: reference.name, renderOffset: reference.offset }); continue;
          }
          components.push({ type, method: invokes[0], verb: action.verb, renderViewFile:view.file, renderName:reference.name,
            ...(readOnlyScope?{renderOffset:reference.offset,conditional:Boolean(conditional)}:{}) });
        }
      };
      for (const entry of tree.reachable) {
        const conditional = entry.path.some(step => step.view.conditionals.some(c => step.offset >= c.start && step.offset < c.end) ||
          environmentConditionAt(step.view, step.offset).conditional || !unconditionalSite(step.view, step.offset));
        inspect(entry.view, conditional);
      }
      // Export the existing inspector's selections over the complete scope.
      // Return before callbacks, legacy links, scoring or backend traversal.
      if(readOnlyScope)return {components,uncertain:uncertain||conditionalRender,uncertainViews,unresolvedComponentRefs,conditionalRender,directComponentCall:vcCalls.length>0};
      if (components.length > 1 || components.length && (conditionalRender || tree.warnings.includes('COMPOSITION_REUSED'))) uncertain = true;
      if(options.onRenderAnalysis) {
        // Read the complete render result through the existing resolver. The
        // legacy actionData tree and its scoring/continuation stay untouched.
        const completeScope=renderScope(views,roots);
        const completeRead=appendViewRender(action,visited,ownDownstream,completeScope);
        renderContexts.push({scope:completeScope,roots,action,components,uncertain,warnings,projectId:rootOf(action.type.file),
          renderRead:completeRead,ownDownstream:ownDownstream===true,directComponentCall:vcCalls.length>0,
          compositionComponents:completeRead?.components||[],compositionUncertain:completeRead?.uncertain!==false,
          uninspectedViews:completeScope.reachable.filter(e=>!tree.reachable.some(t=>t.view.file===e.view.file)).map(e=>e.view.file),
          candidateViews:warnings.includes('VIEW_NAME_DYNAMIC')?[...views.values()].filter(v=>rootOf(v.file)===rootOf(action.type.file)).map(v=>v.file):[],
          pageActions:[action]});
      }
      if (uncertain) {
        if (ownDownstream) return;
        const represented = links.find(l => ['WEB_ACTION', 'API_ACTION'].includes(l.kind) && l.file === (action.owner || action.type).file && l.line === action.method.line);
        if (represented) {
          represented.confidence = Math.min(represented.confidence, .65);
          represented.reasons = unique([...represented.reasons, 'VIEW_RENDER_CONTINUATION_UNVERIFIED']);
        } else links.push(link('VIEW_COMPONENT', action.type.file, action.method.line, null, .65, ['VIEW_RENDER_CONTINUATION_UNVERIFIED']));
        return;
      }
      const renderParent = indexParent(links);
      for (const component of components) {
        setIndexParent(links, renderParent);
        const branchStart = links.length;
        const { type, method } = component;
        if (component.compiled) {
          const proof = type.compiledComponent;
          links.push(link('VIEW_COMPONENT', type.file, null, 'DLL: ' + type.assembly + '!' + type.qualifiedName, proof.confidence,
            ['DLL_METADATA', proof.code, ...(proof.effect === 'LOCAL_RENDER'?['LOCAL_RENDER']:[])]));
          for (const effect of proof.effects) {
            links.push(link(effect.kind, type.file, null, effect.owner ? effect.owner + '.' + effect.method : null, .65,
              ['DLL_IL_CALL_TARGET', effect.code || 'COMPILED_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED']));
            if (effect.kind === 'SERVICE') {
              // A metadata activation may remain unverified. Show its declaration
              // at low confidence; only validated registrations enter source traversal.
              const registrations = (catalog.singleServiceRegistrations || []).filter(r =>
                (r.contract === effect.owner || r.semantic?.contract === effect.owner) &&
                !r.uncertain && !r.bindingUnverified && !r.factory && !r.factoryAlias && r.serviceKey == null &&
                rootOf(r.file) === rootOf(action.type.file));
              const targets = registrations.length === 1 ? (getTypeIndexes(types).byEither.get(registrations[0].implementation) || []) : [];
              if (targets.length === 1) {
                const methods = targets[0].methods.filter(m => m.name === effect.method);
                if (methods.length === 1) {
                  if (targets[0].metadataOnly) {
                    links.push(link('SERVICE',targets[0].file,methods[0].line ?? null,
                      'DLL: '+targets[0].assembly+'!'+targets[0].qualifiedName.replace(/^<global namespace>\./,'')+'.'+methods[0].signature,.45,
                      ['DLL_METHOD_IDENTITY','DLL_BODY_UNAVAILABLE','COMPILED_COMPONENT_DI_METADATA_CONTINUATION',
                        ...(registrations[0].mutationUnverified?['DI_REGISTRATION_MUTATION_UNVERIFIED']:[])]));
                    continue;
                  }
                  if (registrations[0].mutationUnverified) continue;
                  const start = links.length;
                  links.push(link('SERVICE',targets[0].file,methods[0].line,targets[0].name+'.'+methods[0].signature,.65,
                    ['DLL_IL_CALL_TARGET','COMPILED_COMPONENT_DI_SOURCE_CONTINUATION','COMPILED_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED']));
                  appendRefit({type:targets[0],method:methods[0],verb:action.verb,viewRenderComponent:true},new Set(visited));
                  for (const l of links.slice(start)) { l.confidence = Math.min(l.confidence,.65); l.reasons=unique([...l.reasons,'COMPILED_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED']); }
                }
              }
            }
          }
          if (ownDownstream && links.slice(branchStart).some(l => l.confidence < .9)) links.splice(branchStart);
          continue;
        }
        const semantic = method.semantic?.status === 'RESOLVED' ? 'ROSLYN_SEMANTIC_MODEL' : method.semantic?.sourceIdentity ? 'ROSLYN_SOURCE_DECLARATION_INDEPENDENT' : 'TYPE_SEMANTICS_UNVERIFIED';
        links.push(link('VIEW_COMPONENT', type.file, method.line, type.name + '.' + method.signature, .94, ['VIEW_COMPONENT_INVOKE_UNIQUE', 'ROSLYN_SYNTAX', semantic]));
        // This root is a component method, not a second MVC rendering action.
        appendRefit({ ...component, viewRenderComponent: true }, new Set(visited));
        // An optional render branch must not lower an already proven action
        // data path. Keep only a fully traced additional component branch.
        if (ownDownstream && links.slice(branchStart).some(l => l.confidence < .9)) links.splice(branchStart);
      }
    }
  };
}

function finish(id, links, endpoint) {
  // Scores between .70 and .90 are candidates requiring an uncertain-layer cap.
  // Apply the cap to the link itself so chainConfidence stays the exact minimum.
  for (const l of links) if (l.confidence >= .7 && l.confidence < .9 && !l.reasons.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE') &&
      !(l.confidence === .88 && l.reasons.includes('PACKAGE_MAJOR_SUBSTITUTED'))) {
    l.confidence = .65;
    l.reasons = unique([...l.reasons, 'UNCERTAIN_LAYER_REVIEW_CAP']);
  }
  const dataKinds = new Set(['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']);
  const minimum = selected => selected.length ? Math.min(...selected.map(l => l.confidence)) : 1;
  const coreConfidence = minimum(links.filter(l => !dataKinds.has(l.kind) && l.segment !== 'DATA'));
  const dataLinks = links.filter(l => dataKinds.has(l.kind) || l.segment === 'DATA');
  // The empty data segment is the neutral minimum, not a discovered table.
  const dataConfidence = minimum(dataLinks);
  const chainConfidence = Math.min(coreConfidence, dataConfidence);
  return { id, ...(endpoint ? { endpoint } : {}), links, coreConfidence, dataConfidence, dataApplicable: dataLinks.length > 0,
    chainConfidence, reviewRequired: chainConfidence < 0.9, evidenceClass: 'STATIC_ESTIMATE' };
}
