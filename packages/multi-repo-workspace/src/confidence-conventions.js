// Offline MVC/HttpClient syntax candidates. Never execute application code.
import { posix } from 'node:path';
import { cleanCsharp, sourceCalls, splitArguments, literal, csharpCode, methodBody, startupText, createStartupTextLookup, unconditionalCall, unreachableCall } from './confidence-hosting.js';
import { appliedCorsPolicy } from './confidence-cors.js';
import {declarationText,scopedUsings} from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';

function mvcAcceptedVerbs(type,method,catalog,sources) {
  if(method.attributes.filter(a=>a.name==='AcceptVerbs').length!==1||
    catalog.types.some(t=>!t.metadataOnly&&['AcceptVerbs','AcceptVerbsAttribute','HttpVerbs','System'].includes(t.name)||t.aliases?.some(a=>['AcceptVerbs','HttpVerbs','System'].includes(a)))||
    [...sources].some(([file,text])=>file.endsWith('.cs')&&/\benum\s+(?:HttpVerbs|AcceptVerbs)\b/.test(declarationText(text))))return null;
  const source=sources.get(type.file)||'',header=declarationText(source).slice(method.column).split(/\{|=>/)[0];
  const calls=[...header.matchAll(/\b((?:System\.Web\.Mvc\.)?AcceptVerbs(?:Attribute)?)\s*\(([^()]*)\)/g)];
  if(calls.length!==1)return null;
  const call=calls[0],imports=scopedUsings(source,method.column).directives.filter(d=>!d.static).map(d=>d.name);
  if(!call[1].startsWith('System.Web.Mvc.')&&(!imports.includes('System.Web.Mvc')||imports.includes('System.Web.Http')))return null;
  const offset=method.column+call.index+call[0].indexOf('(')+1,args=source.slice(offset,offset+call[2].length).trim();
  if(/^"(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)"(?:\s*,\s*"(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)")*$/i.test(args))return [...args.matchAll(/"(\w+)"/g)].map(m=>m[1].toUpperCase());
  const flags=args.split('|').map(s=>s.trim()),verbs=[];
  for(const flag of flags){
    const m=/^(System\.Web\.Mvc\.)?HttpVerbs\.(Get|Post|Put|Delete|Patch|Head|Options)$/.exec(flag);
    if(!m||!m[1]&&!imports.includes('System.Web.Mvc')||[...(method.localVariables||[]),...(method.parameterNames||[]),...Object.keys(type.fields||{})].includes('HttpVerbs'))return null;
    verbs.push(m[2].toUpperCase());
  }
  return verbs;
}

export function createProjectRootLookup(sources) {
  const projects = [...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const roots = new Map();
  return file => {
    if (!roots.has(file)) roots.set(file, projects
      .filter(p => p === '.' || file.startsWith(p + '/')).sort((a,b) => b.length - a.length)[0]);
    return roots.get(file);
  };
}

export function projectRoot(sources, file) {
  return createProjectRootLookup(sources)(file);
}

const typeIndexCache = new WeakMap();

export function getTypeIndexes(types) {
  if (!types || !Array.isArray(types)) {
    return { byQualifiedName: new Map(), byName: new Map(), byEither: new Map(), length: 0, controllerAreaMemo: new Map() };
  }
  let cached = types._typeIndexes;
  if (!cached) {
    cached = typeIndexCache.get(types);
  }
  if (cached && cached.length === types.length) {
    return cached;
  }
  const byQualifiedName = new Map();
  const byName = new Map();
  const byEither = new Map();
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if (t) {
      if (t.qualifiedName) {
        let q = byQualifiedName.get(t.qualifiedName);
        if (!q) { q = []; byQualifiedName.set(t.qualifiedName, q); }
        q.push(t);
        let e = byEither.get(t.qualifiedName);
        if (!e) { e = []; byEither.set(t.qualifiedName, e); }
        e.push(t);
      }
      if (t.name) {
        let n = byName.get(t.name);
        if (!n) { n = []; byName.set(t.name, n); }
        n.push(t);
        if (t.name !== t.qualifiedName) {
          let e = byEither.get(t.name);
          if (!e) { e = []; byEither.set(t.name, e); }
          e.push(t);
        }
      }
    }
  }
  cached = { byQualifiedName, byName, byEither, length: types.length, controllerAreaMemo: new Map() };
  typeIndexCache.set(types, cached);
  try {
    types._typeIndexes = cached;
  } catch {}
  return cached;
}

export function controllerArea(type, types, seen = new Set()) {
  const idx = getTypeIndexes(types);
  if (seen.size === 0 && idx.controllerAreaMemo.has(type)) {
    return idx.controllerAreaMemo.get(type);
  }
  const result = _controllerAreaInner(type, types, seen, idx);
  if (seen.size <= 1) {
    idx.controllerAreaMemo.set(type, result);
  }
  return result;
}

function _controllerAreaInner(type, types, seen, idx) {
  if (seen.has(type)) return null;
  seen.add(type);
  const own = type.attributes.filter(a => a.name === 'Area');
  if (own.length && (
    (idx.byName.get('Area') || []).some(t => t.qualifiedName !== 'Microsoft.AspNetCore.Mvc.AreaAttribute') ||
    (idx.byName.get('AreaAttribute') || []).some(t => t.qualifiedName !== 'Microsoft.AspNetCore.Mvc.AreaAttribute')
  )) return null;
  if (own.length) return own.length === 1 && typeof own[0].value === 'string' ? own[0].value : null;
  const areaFolder = /(?:^|\/)Areas\/([^/]+)\/Controllers\//i.exec(type.file)?.[1];
  if (areaFolder) return areaFolder;
  for (const base of type.bases || []) {
    const name = base.replace(/^global::/, '').split('<')[0];
    const exact = idx.byQualifiedName.get(name) || [];
    const candidates = exact.length ? exact : (idx.byName.get(name) || []);
    const classes = candidates.filter(t => t.kind !== 'InterfaceDeclaration');
    if (classes.length > 1) return null;
    if (classes.length === 1) return _controllerAreaInner(classes[0], types, seen, idx);
    if (candidates.length) continue;
    if (['Controller','ControllerBase','ApiController','System.Web.Mvc.Controller','System.Web.Http.ApiController','Microsoft.AspNetCore.Mvc.Controller','Microsoft.AspNetCore.Mvc.ControllerBase','object','System.Object'].includes(name)) return '';
    return null;
  }
  return '';
}

export function inheritsFromMvcController(type, types, seen = new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  const idx = getTypeIndexes(types);
  for (const base of type.bases || []) {
    const name = base.replace(/^global::/, '').split('<')[0];
    if (['Controller', 'System.Web.Mvc.Controller'].includes(name)) return true;
    const candidates = idx.byEither.get(name) || [];
    for (const cand of candidates) {
      if (inheritsFromMvcController(cand, types, seen)) return true;
    }
  }
  return false;
}

function extractMethodBody(text, methodName) {
  return methodBody(cleanCsharp(text), methodName) || null;
}

export function verifyMvc5Routing(project, sources, catalog, getRoot = createProjectRootLookup(sources)) {
  const projectFiles = [...sources.keys()].filter(f => getRoot(f) === project);
  const isMvc5 = projectFiles.some(f => f.endsWith('.cs') && sources.get(f)?.includes('using System.Web.Mvc;'));
  if (!isMvc5) return { proven: false };

  const globalFile = projectFiles.find(f => /(?:^|\/)Global\.asax\.cs$/i.test(f)) ||
    projectFiles.find(f => /(?:^|\/)Global\.asax$/i.test(f) && sources.get(f)?.includes('Application_Start'));
  if (!globalFile) return { proven: false };
  const globalText = sources.get(globalFile) || '';
  const appStartBody = extractMethodBody(globalText, 'Application_Start');
  if (!appStartBody) return { proven: false };

  const cleanAppStart = cleanCsharp(appStartBody);
  const registerRoutesCall = /\b(?:[A-Za-z0-9_]+\.)?RegisterRoutes\s*\(\s*(?:RouteTable\.)?Routes\s*\)/.exec(cleanAppStart);
  if (!registerRoutesCall) return { proven: false };
  const outsideRegistration = cleanAppStart.slice(0,registerRoutesCall.index) + cleanAppStart.slice(registerRoutesCall.index + registerRoutesCall[0].length);
  if (/\b(?:RouteTable\s*\.\s*)?Routes\b/.test(csharpCode(outsideRegistration))) return { proven:false };

  const precedingAppStart = cleanAppStart.slice(0, registerRoutesCall.index);
  if (/\b(?:if|switch|while|for|foreach|try|return)\b/.test(precedingAppStart)) return { proven: false };
  if (/\b(?:RouteTable\.)?Routes\s*(?:\[|\.(?:Clear|Add|Insert|Remove|RemoveAt|MapRoute|IgnoreRoute|MapMvcAttributeRoutes)\s*\()/.test(cleanAppStart)) return { proven: false };

  const hasAreaRegistration = /\bAreaRegistration\.RegisterAllAreas\s*\(\s*\)/.test(cleanAppStart);

  const routeConfigFile = projectFiles.find(f => /(?:^|\/)RouteConfig\.cs$/i.test(f)) ||
    projectFiles.find(f => f.endsWith('.cs') && sources.get(f)?.includes('RegisterRoutes(RouteCollection'));
  if (!routeConfigFile) return { proven: false };

  const routeText = sources.get(routeConfigFile) || '';
  const registerRoutesBody = extractMethodBody(routeText, 'RegisterRoutes');
  if (!registerRoutesBody) return { proven: false };

  const routeParamMatch = /\bRegisterRoutes\s*\(\s*(?:System\.Web\.Routing\.)?RouteCollection\s+([A-Za-z0-9_]+)\s*\)/.exec(cleanCsharp(routeText));
  const routeParam = routeParamMatch ? routeParamMatch[1] : 'routes';

  const cleanRouteBody = cleanCsharp(registerRoutesBody);
  if (/\b(if|switch|for|foreach|while|do|try|catch|goto|return|throw)\b|\?.*:/.test(csharpCode(cleanRouteBody))) return { proven: false };
  if (/\b(Type|Assembly|Activator|MethodInfo|PropertyInfo)\b|\.GetMethod\(|\.GetType\(/.test(cleanRouteBody)) return { proven: false };
  if (/[+$]/.test(csharpCode(cleanRouteBody))) return { proven: false };
  if (new RegExp('\\b' + routeParam + '\\.Add\\s*\\(|new\\s+[A-Za-z0-9_]*RouteHandler\\b').test(cleanRouteBody)) return { proven: false };

  // MED-1: Check helper methods called from RegisterRoutes (must be in source and unconditional)
  function checkMethodUnconditional(methodName, visited = new Set()) {
    if (visited.has(methodName)) return false;
    visited.add(methodName);
    let found = false;
    for (const file of projectFiles) {
      if (!file.endsWith('.cs')) continue;
      const fileText = sources.get(file);
      if (!fileText) continue;
      const body = extractMethodBody(fileText, methodName);
      if (body) {
        found = true;
        const clean = cleanCsharp(body);
        if (/\b(if|switch|for|foreach|while|do|try|catch|goto|return|throw)\b|\?.*:/.test(csharpCode(clean))) return false;
        if (/\b(Type|Assembly|Activator|MethodInfo|PropertyInfo)\b|\.GetMethod\(|\.GetType\(/.test(clean)) return false;
        if (/[+$]/.test(csharpCode(clean))) return false;
        if (new RegExp('\\b' + routeParam + '\\.Add\\s*\\(|new\\s+[A-Za-z0-9_]*RouteHandler\\b').test(clean)) return false;
        const nestedCalls = [...clean.matchAll(/\b([A-Za-z0-9_]+)\s*\(/g)].map(m => m[1]);
        for (const nested of nestedCalls) {
          if (['MapRoute', 'IgnoreRoute', 'MapMvcAttributeRoutes', 'EnableFriendlyUrls'].includes(nested)) continue;
          if (!checkMethodUnconditional(nested, visited)) return false;
        }
      }
    }
    return found;
  }

  const rawCalls = [...cleanRouteBody.matchAll(/(?:([A-Za-z0-9_]+)\.)?([A-Za-z0-9_]+)\s*\(/g)];
  for (const m of rawCalls) {
    const receiver = m[1];
    const methodName = m[2];
    if (receiver === routeParam) {
      if (!['IgnoreRoute', 'MapRoute', 'MapMvcAttributeRoutes', 'EnableFriendlyUrls'].includes(methodName)) {
        if (!checkMethodUnconditional(methodName)) return { proven: false };
      }
    } else if (receiver) {
      if (!checkMethodUnconditional(methodName)) return { proven: false };
    } else {
      if (!['IgnoreRoute', 'MapRoute', 'MapMvcAttributeRoutes'].includes(methodName)) {
        if (!checkMethodUnconditional(methodName)) return { proven: false };
      }
    }
  }

  const ignorePatterns = [];
  function collectIgnorePatterns(file, body, paramName) {
    const clean = cleanCsharp(body);
    const regex = new RegExp(`\\b${paramName}\\.IgnoreRoute\\s*\\(\\s*"([^"]+)"(?:\\s*,\\s*([^)]+))?\\s*\\)`, 'g');
    for (const m of clean.matchAll(regex)) {
      const pattern = m[1];
      const constraintsArg = m[2];
      if (constraintsArg && /\bnew\s+(?![{])\w+/.test(constraintsArg)) return false;
      ignorePatterns.push(pattern);
    }
    const mapRegex = new RegExp(`\\b${paramName}\\.MapRoute\\s*\\(\\s*([^;]+)\\)`, 'g');
    for (const m of clean.matchAll(mapRegex)) {
      const args = m[1];
      if (/\bconstraints\s*:\s*new\s+(?![{])\w+/.test(args) || /,\s*new\s+(?![{])\w+\s*\([^)]*\)\s*(?:,\s*new|\))/.test(args)) {
        return false;
      }
    }
    const names = [...csharpCode(body).matchAll(/\b(\w+)\s*\(/g)].map(m => m[1]);
    for (const call of sourceCalls(body, names)) {
      if (['MapRoute', 'IgnoreRoute', 'MapMvcAttributeRoutes', 'EnableFriendlyUrls'].includes(call.name)) continue;
      const helpers = projectFiles.filter(f => f.endsWith('.cs')).map(f => {
        const fText = sources.get(f) || '';
        const hBody = extractMethodBody(fText, call.name);
        if (!hBody) return null;
        const pMatch = new RegExp(`\\b${call.name}\\s*\\(\\s*(?:System\\.Web\\.Routing\\.)?RouteCollection\\s+([A-Za-z0-9_]+)\\s*\\)`).exec(cleanCsharp(fText));
        if (!pMatch) return null;
        return { file: f, body: hBody, param: pMatch[1] };
      }).filter(Boolean);
      if (helpers.length === 1) {
        if (!collectIgnorePatterns(helpers[0].file, helpers[0].body, helpers[0].param)) return false;
      }
    }
    return true;
  }
  if (!collectIgnorePatterns(routeConfigFile, registerRoutesBody, routeParam)) return { proven: false };


  // MED-4: AreaRegistration verification
  const areaRegistrations = [];
  if (hasAreaRegistration) {
    for (const file of projectFiles) {
      if (!file.endsWith('.cs')) continue;
      const text = sources.get(file) || '';
      const aliasMatch = /\busing\s+([A-Za-z0-9_]+)\s*=\s*(?:[A-Za-z0-9_.]+\.)?AreaRegistration\b/.exec(text);
      if (aliasMatch && new RegExp('\\bclass\\s+\\w+\\s*:\\s*' + aliasMatch[1] + '\\b').test(text)) {
        return { proven: false };
      }
      if (!/\bclass\s+\w+\s*:\s*(?:[A-Za-z0-9_.]+\.)?AreaRegistration\b/.test(text)) continue;

      const areaNameMatch = /\bstring\s+AreaName\s*=>\s*"([^"]+)"/.exec(text) ||
        /\bstring\s+AreaName\s*\{\s*get\s*\{\s*return\s*"([^"]+)"/.exec(text) ||
        /\bstring\s+AreaName\s*\{\s*get\s*=>\s*"([^"]+)"/.exec(text);
      if (!areaNameMatch) return { proven: false };
      const areaName = areaNameMatch[1];

      const registerAreaBody = extractMethodBody(text, 'RegisterArea');
      if (!registerAreaBody) return { proven: false };

      const cleanAreaBody = cleanCsharp(registerAreaBody);
      if (/\b(if|switch|for|foreach|while|do|try|catch|goto|return|throw)\b|\?.*:/.test(csharpCode(cleanAreaBody))) return { proven: false };
      if (/\b(Type|Assembly|Activator|MethodInfo|PropertyInfo)\b|\.GetMethod\(|\.GetType\(/.test(cleanAreaBody)) return { proven: false };
      if (/[+$]/.test(csharpCode(cleanAreaBody))) return { proven: false };

      areaRegistrations.push({ file, areaName });
    }
  }

  // Expand verified helper calls in execution order, rather than sorting unrelated files by line.
  function registrationSites(file, body, paramName = 'routes', active = new Set()) {
    const text = cleanCsharp(sources.get(file) || ''), offset = text.indexOf(body);
    if (offset < 0 || active.has(body)) return null;
    const next = new Set(active).add(body), sites = [];
    const names = [...csharpCode(body).matchAll(/\b(\w+)\s*\(/g)].map(m => m[1]);
    for (const call of sourceCalls(body, names)) {
      if (['MapRoute','IgnoreRoute','MapMvcAttributeRoutes'].includes(call.name)) {
        const fullReceiver = /\b\w+\s*\.\s*$/.exec(body.slice(0,call.at))?.[0] || '';
        const receiver = fullReceiver.replace(/\s*\.\s*$/, '').trim();
        if (receiver !== paramName) return null;
        if (call.name === 'IgnoreRoute' && call.args[1] && /\bnew\s+(?![{])\w+/.test(call.args[1])) return null;
        if (call.name === 'MapRoute' && call.args.some(a => /\bconstraints\s*:\s*new\s+(?![{])\w+/.test(a) || /,\s*new\s+(?![{])\w+\s*\([^)]*\)\s*(?:,\s*new|\))/.test(a))) return null;
        const at = offset + call.at - fullReceiver.length;
        sites.push({ file, kind:call.name, line:text.slice(0,at).split('\n').length, column:at - (text.lastIndexOf('\n',at) + 1) });
      } else if (call.name !== 'EnableFriendlyUrls') {
        if (!call.args.includes(paramName)) return null;
        const helpers = projectFiles.filter(f => f.endsWith('.cs')).map(f => {
          const fText = sources.get(f) || '';
          const helperBody = extractMethodBody(fText, call.name);
          if (!helperBody) return null;
          const paramMatch = new RegExp(`\\b${call.name}\\s*\\(\\s*(?:System\\.Web\\.Routing\\.)?RouteCollection\\s+([A-Za-z0-9_]+)\\s*\\)`).exec(cleanCsharp(fText));
          if (!paramMatch) return null;
          return { file: f, body: helperBody, param: paramMatch[1] };
        }).filter(Boolean);
        if (helpers.length !== 1) return null;
        const expanded = registrationSites(helpers[0].file, helpers[0].body, helpers[0].param, next);
        if (!expanded) return null;
        sites.push(...expanded);
      }
    }
    return sites;
  }
  const mainSites = registrationSites(routeConfigFile, registerRoutesBody, routeParam);
  if (!mainSites || areaRegistrations.length > 1) return { proven:false };
  const areaSites = areaRegistrations.flatMap(a => {
    const aText = sources.get(a.file) || '';
    const aBody = extractMethodBody(aText, 'RegisterArea');
    if (!aBody) return [];
    const pMatch = /\bRegisterArea\s*\(\s*(?:System\.Web\.Mvc\.)?AreaRegistrationContext\s+([A-Za-z0-9_]+)\s*\)/.exec(cleanCsharp(aText));
    const pName = pMatch ? pMatch[1] : 'context';
    return registrationSites(a.file, aBody, pName) || [];
  });
  const areasFirst = cleanAppStart.indexOf('RegisterAllAreas') < registerRoutesCall.index;
  const routingSites = areasFirst ? [...areaSites,...mainSites] : [...mainSites,...areaSites];
  // The attribute collection must precede conventional routes for the existing attribute resolver.
  const attributeOrder = routingSites.findIndex(s => s.kind === 'MapMvcAttributeRoutes');
  if (attributeOrder >= 0 && routingSites.slice(0,attributeOrder).some(s => s.kind === 'MapRoute')) return { proven:false };
  const attributeIgnoreRoutes = [];
  for (const site of routingSites.slice(0, Math.max(0, attributeOrder)).filter(s => s.kind === 'IgnoreRoute')) {
    const matches = (catalog.conventionalRoutes || []).filter(r => r.kind === site.kind && r.file === site.file && r.line === site.line && (r.column === undefined || r.column === site.column));
    if (matches.length !== 1 || !matches[0].pattern || matches[0].extraConstraints) return { proven:false };
    attributeIgnoreRoutes.push({ pattern: matches[0].pattern, constraints: matches[0].constraints });
  }
  return {
    proven: true,
    hasAreaRegistration,
    hasAttributeRoutes: routingSites.some(s => s.kind === 'MapMvcAttributeRoutes'),
    ignorePatterns,
    attributeIgnoreRoutes,
    areaRegistrations,
    routingSites
  };
}

export function conventionalActions(catalog, sources) {
  const result = [];
  const projectVerifications = new Map();
  const getStartup = createStartupTextLookup(sources);
  const getRoot = createProjectRootLookup(sources);

  for (const registration of catalog.conventionalRoutes || []) {
    const project = getRoot(registration.file);
    if (!projectVerifications.has(project)) {
      projectVerifications.set(project, verifyMvc5Routing(project, sources, catalog, getRoot));
    }
    const verif = projectVerifications.get(project);
    // Revalidate source control flow even when the installed catalog predates this guard.
    if (['MapControllerRoute', 'MapDefaultControllerRoute', 'MapAreaControllerRoute'].includes(registration.kind)) {
      const text = getStartup(project);
      const calls = sourceCalls(text, [registration.kind]).filter(call => !unreachableCall(text, call.at));
      const coreCalls = sourceCalls(text, ['MapControllerRoute','MapDefaultControllerRoute','MapAreaControllerRoute']).filter(call => !unreachableCall(text, call.at));
      registration.orderUnverified = coreCalls.some(call => !unconditionalCall(text, call.at));
      // Unknown relative Order matters when endpoints compete; it does not make
      // an independently live registration inactive for a uniquely matched URL.
      if (!calls.length || calls.some(call => !unconditionalCall(text, call.at))) registration.uncertain = true;
      // Roslyn validates the exact call, its literal pattern and the startup
      // receiver. In particular, UseEndpoints' synchronous lambda is supported;
      // arbitrary lambdas and variable patterns cannot set this proof bit.
      // A requested semantic binding can veto the syntax estimate (e.g. an
      // unresolved extension import); never overwrite that contrary evidence.
      const bindingProven=!registration.semantic||registration.semantic.status==='RESOLVED'&&registration.semantic.framework;
      registration.proven = !!registration.coreActivationProven && bindingProven && !registration.extraConstraints && calls.length>0 && calls.every(call=>unconditionalCall(text,call.at));
      registration.uncertain = !registration.proven;
    }
    registration.mvc5 = ['MapRoute', 'IgnoreRoute'].includes(registration.kind) && !!sources.get(registration.file)?.includes('using System.Web.Mvc;');
    registration.attributesActive = !registration.mvc5 || verif.proven && verif.hasAttributeRoutes;
    if (registration.mvc5 && verif.proven) {
      const index = verif.routingSites.findIndex(s => s.file === registration.file && s.kind === registration.kind && (registration.line === undefined || s.line === registration.line) && (registration.column === undefined || s.column === registration.column));
      registration.inactive = index < 0;
      registration.registrationOrder = index;
    }
    // Older catalog binaries misclassify the supported five-argument namespace overload.
    // Recover only literal, fully inspected constraints and namespace arguments.
    if (registration.mvc5 && registration.extraConstraints && registration.namespaces?.length) {
      const text = sources.get(registration.file) || '';
      const calls = sourceCalls(text, ['MapRoute']).filter(c => text.slice(0,c.at).split('\n').length === registration.line);
      const call = calls.length === 1 ? calls[0] : calls.find(c => {
        const receiver = /\b\w+\s*\.\s*$/.exec(text.slice(0,c.at))?.[0] || '';
        return c.at - receiver.length - (text.lastIndexOf('\n',c.at) + 1) === registration.column;
      });
      if (call && call.args.length <= 5) {
        const arg = call.args.find(a => /^constraints\s*:/.test(a))?.replace(/^constraints\s*:\s*/, '') ?? (call.args.length === 5 ? call.args[3] : 'null');
        const fields = /^new\s*\{([\s\S]*)\}$/.exec(arg || '')?.[1];
        const ns = call.args.find(a => /^namespaces\s*:/.test(a))?.replace(/^namespaces\s*:\s*/, '') ?? call.args.at(-1);
        const nsFields = /^new\s*(?:string\s*)?\[\s*\]\s*\{([\s\S]*)\}$/.exec(ns || '')?.[1];
        if (!(call.args.length === 4 && call.args.some(a => /^constraints\s*:/.test(a))) && nsFields !== undefined && splitArguments(nsFields).every(v => literal(v) !== null) &&
          (arg === 'null' || fields !== undefined && splitArguments(fields).every(f => /^\w+\s*=\s*"(?:\\.|[^"\\])*"$/.test(f)))) registration.extraConstraints = false;
      }
    }
    if (verif.proven) {
      registration.proven = true;
      registration.uncertain = false;
      // Do NOT clear extraConstraints - extraConstraints must be preserved even if proven
      registration.ignorePatterns = verif.ignorePatterns;
    }
    const areaReg = verif.areaRegistrations?.find(a => a.file === registration.file);
    if (areaReg) {
      registration.area = areaReg.areaName;
      registration.defaults = { ...registration.defaults, area: areaReg.areaName };
      registration.isAreaRegistration = true;
    }
  }

  const routesToProcess = [...(catalog.conventionalRoutes || [])].sort((a, b) => {
    if (a.mvc5 && b.mvc5 && a.registrationOrder !== undefined && b.registrationOrder !== undefined) return a.registrationOrder - b.registrationOrder;
    if (a.isAreaRegistration && !b.isAreaRegistration) return -1;
    if (!a.isAreaRegistration && b.isAreaRegistration) return 1;
    return (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0);
  });

  const projectPrecedingIgnores = new Map(), projectPrecedingRoutes = new Map();
  for (const [index, reg] of routesToProcess.entries()) {
    reg.registrationOrder ??= index;
    if (reg.inactive) continue;
    const project = getRoot(reg.file);
    if (!projectPrecedingIgnores.has(project)) projectPrecedingIgnores.set(project, []);
    if (!projectPrecedingRoutes.has(project)) projectPrecedingRoutes.set(project, []);
    const ignores = projectPrecedingIgnores.get(project);
    if (reg.kind === 'IgnoreRoute') {
      if (reg.pattern) ignores.push({ pattern: reg.pattern, constraints: reg.constraints });
    } else {
      reg.precedingIgnoreRoutes = [...ignores];
      reg.precedingConventionalRoutes = [...projectPrecedingRoutes.get(project)];
      if (reg.mvc5 && (!/\bRegisterArea\s*\(/.test(sources.get(reg.file) || '') || reg.isAreaRegistration)) projectPrecedingRoutes.get(project).push(reg);
    }
  }

  for (const registration of routesToProcess) {
    if (registration.inactive) continue;
    if (registration.kind === 'MapRazorPages' || registration.kind === 'IgnoreRoute') continue;
    if (!registration.pattern || registration.semantic?.status === 'RESOLVED' && !registration.semantic.framework) continue;
    if (catalog.types.some(t => t.methods.some(m => m.name === registration.kind))) continue;
    const project = getRoot(registration.file);
    if (project === undefined) continue;
    if (/\bRegisterArea\s*\(/.test(sources.get(registration.file) || '') && !registration.isAreaRegistration) continue;
    for (const type of catalog.types) {
      if (type.isAbstract || type.metadataOnly || !/Controller$/.test(type.name) || type.attributes.some(a => a.name === 'NonController' || registration.attributesActive && ['Route','RoutePrefix'].includes(a.name)) || getRoot(type.file) !== project) continue;
      if (registration.kind === 'MapRoute' && (!inheritsFromMvcController(type, catalog.types) || !sources.get(registration.file)?.includes('using System.Web.Mvc;'))) continue;

      // MED-2: MapRoute namespaces parameter restricts candidate controllers
      if (registration.namespaces?.length) {
        const typeNs = type['@namespace'] || type.namespace || type.qualifiedName?.split('.').slice(0, -1).join('.');
        const matchesNs = registration.namespaces.some(ns => {
          if (ns.endsWith('.*')) return typeNs?.startsWith(ns.slice(0, -2));
          return typeNs === ns;
        });
        if (!matchesNs) continue;
      }

      const area = controllerArea(type, catalog.types);
      if (area === null) continue;
      if (registration.kind === 'MapAreaControllerRoute' && registration.area !== area) continue;
      if (registration.isAreaRegistration && registration.area !== area) continue;
      if (area && registration.kind !== 'MapAreaControllerRoute' && !registration.isAreaRegistration && !registration.pattern.includes('{area') && registration.defaults?.area?.toLowerCase() !== area.toLowerCase()) continue;
      if (!area && registration.pattern.includes('{area:exists}')) continue;
      for (const method of type.methods) {
        if (!method.publicAction || method.genericArity > 0 || method.attributes.some(a => ['NonAction', 'ChildActionOnly'].includes(a.name) || registration.attributesActive && (a.name === 'Route' || /^Http/.test(a.name) && a.value !== null))) continue;
        const names = method.attributes.filter(a => a.name === 'ActionName');
        if (names.length > 1 || names.some(a => !a.value)) continue;
        const action = names[0]?.value || method.name;

        // HIGH-4: Check static constraints on action/controller if defined
        if (registration.constraints?.action) {
          const actPat = registration.constraints.action;
          const actRegex = new RegExp(actPat.startsWith('^') ? actPat : '^(' + actPat + ')$');
          if (!actRegex.test(action)) continue;
        }
        if (registration.constraints?.controller) {
          const ctrlPat = registration.constraints.controller;
          const ctrlRegex = new RegExp(ctrlPat.startsWith('^') ? ctrlPat : '^(' + ctrlPat + ')$');
          if (!ctrlRegex.test(type.name.replace(/Controller$/, ''))) continue;
        }

        const values = { ...registration.defaults, controller: type.name.replace(/Controller$/, ''), action, area: area || '' };
        if (['controller', 'action', 'area'].some(k => registration.defaults?.[k] && !registration.pattern.includes('{' + k) && registration.defaults[k].toLowerCase() !== values[k]?.toLowerCase())) continue;
        const pattern = registration.pattern.replace(/\{(\w+)\}/g, (token, name) => registration.optionalParameters?.includes(name) ? '{' + name + '?}' : token);
        const segments = pattern.replace(/^~?\/+|\/+$/g, '').split('/');
        let variants = [''];
        let unsupported = registration.uncertain || registration.extraConstraints || (!registration.proven && registration.semantic?.status !== 'RESOLVED');
        for (const segment of segments) {
          const token = /^\{(controller|action|area)(?::(exists))?(?:=([^}]+))?\}$/.exec(segment);
          if (token) {
            const [, key, , inlineFallback] = token, value = values[key], fallback = inlineFallback ?? registration.defaults?.[key];
            if (!value) { variants = []; break; }
            variants = variants.flatMap(prefix => [prefix + '/' + value,
              ...(fallback?.toLowerCase() === value.toLowerCase() ? [prefix + '/{omit}'] : [])]);
          } else if (/^\{[\w]+(?::(?:int|long|guid))?\?\}$/.test(segment)) {
            variants = variants.flatMap(prefix => [prefix + '/' + segment.replace('?}', '}'), prefix + '/{omit}']);
          } else {
            if (segment.includes('{') && !/^\{\w+(?::(?:int|long|guid))?\}$/.test(segment)) unsupported = true;
            variants = variants.map(prefix => prefix + '/' + segment);
          }
        }
        let verbs = method.attributes.filter(a => /^Http(Get|Post|Put|Delete|Patch|Head|Options)$/.test(a.name)).map(a => a.name.slice(4).toUpperCase());
        if(method.attributes.some(a=>a.name==='AcceptVerbs')){
          const accepted=registration.kind==='MapRoute'?mvcAcceptedVerbs(type,method,catalog,sources):null;
          if(!accepted)continue;
          verbs=verbs.length?verbs.filter(v=>accepted.includes(v)):accepted;
          if(!verbs.length)continue;
        }
        for (const route of new Set(variants.filter(v => !v.replace(/(?:\/\{omit\})+$/,'').includes('{omit}')).map(v => v.replace(/(?:\/\{omit\})+$/,'') || '/'))) {
          for (const verb of verbs.length ? verbs : ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) result.push({
            type, owner: type, method, verb, route,
            conventional: true, area, registration, mvc5: registration.mvc5, registrationOrder: registration.registrationOrder, order: registration.endpointOrder, orderUnverified: registration.orderUnverified,
            uncertain: unsupported,
            fallback: registration.proven && !registration.extraConstraints ? false : (registration.semantic?.status !== 'RESOLVED'),
            proven: !!registration.proven && !registration.extraConstraints,
            constraints: registration.constraints,
            precedingIgnoreRoutes: registration.precedingIgnoreRoutes || [],
            precedingConventionalRoutes: registration.precedingConventionalRoutes || [],
            namespaces: registration.namespaces,
            ignorePatterns: registration.ignorePatterns
          });
        }
      }
    }
  }
  return result.filter((a, i) => result.findIndex(b => b.type === a.type && b.method === a.method && b.verb === a.verb && b.route.toLowerCase() === a.route.toLowerCase()) === i);
}

function resolveSourceHttpClientBase(action, descriptor, project, sources) {
  const typeText = cleanCsharp(sources.get(action.type.file) || '');
  const consts = new Map();
  for (const [file, raw] of sources) if (file.endsWith('.cs') && projectRoot(sources, file) === project) {
    const code = cleanCsharp(raw);
    for (const m of code.matchAll(/\b(?:const|static\s+readonly)\s+string\s+([A-Za-z_]\w*)\s*=\s*"([^"\\]*(?:\\.[^"\\]*)*)"\s*;/g)) {
      if (!consts.has(m[1])) consts.set(m[1], m[2]); else if (consts.get(m[1]) !== m[2]) consts.set(m[1], null);
    }
  }
  const extractUris = code => {
    const found = [];
    for (const m of code.matchAll(/\bBaseAddress\s*=\s*new\s+(?:System\.)?Uri\s*\(\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?))\s*(?:,[^)]*)?\)/g)) {
      const lit = m[1] ?? consts.get((m[2] || '').split('.').at(-1)) ?? null;
      const before = code.slice(Math.max(0, m.index - 160), m.index);
      const conditional = /\b(?:if|else|switch|case)\b|\?/.test(before);
      found.push({ uri: lit, conditional });
    }
    return found;
  };
  const localUris = extractUris(typeText);
  if (localUris.length > 1 || localUris.some(u => u.conditional || !u.uri)) {
    if (localUris.length > 0) return { ambiguous: true };
  } else if (localUris.length === 1) {
    return { address: localUris[0].uri };
  }
  if (descriptor.typedOwner || !descriptor.factory) {
    const startup = startupText(sources, project);
    const diMatches = [];
    for (const m of startup.matchAll(/\bAdd(?:Scoped|Transient|Singleton)\s*(?:<\s*(?:System\.Net\.Http\.)?HttpClient\s*>)?\s*\(([^;]*?\bBaseAddress\s*=\s*new\s+(?:System\.)?Uri\s*\([^;]*?)\)\s*;/g)) {
      if (!unconditionalCall(startup, m.index)) return { ambiguous: true };
      const uris = extractUris(m[1]);
      if (uris.length !== 1 || uris[0].conditional || !uris[0].uri) return { ambiguous: true };
      diMatches.push(uris[0].uri);
    }
    if (diMatches.length > 1 && new Set(diMatches).size > 1) return { ambiguous: true };
    if (diMatches.length >= 1) return { address: diMatches[0] };
  }
  return null;
}

export function httpDestination(call, action, catalog, sources) {
  const descriptor = call.http;
  if (!descriptor) return null;
  const shortType = (call.receiverType || descriptor.receiverType || '').split('.').at(-1);
  if (catalog.types.some(t => t.name === shortType) || call.semantic?.status === 'RESOLVED' && !call.semantic.framework) return { reason:'HTTPCLIENT_RECEIVER_UNVERIFIED' };
  if (descriptor.factory && catalog.types.some(t=>t.name==='IHttpClientFactory')) return {reason:'HTTPCLIENT_RECEIVER_UNVERIFIED'};
  if (!descriptor.verb || !descriptor.path) return { reason:'HTTPCLIENT_DESTINATION_UNRESOLVED' };
  if (descriptor.clientNameUncertain) return { reason:'HTTPCLIENT_NAME_UNRESOLVED' };
  const project = projectRoot(sources, action.type.file);
  const clients = (catalog.httpClients || []).filter(c => projectRoot(sources,c.file) === project &&
    (descriptor.factory ? (c.name || null) === (descriptor.clientName || null) : descriptor.typedOwner && c.type && [action.type.name,action.type.qualifiedName].includes(c.type)));
  if (clients.length > 1 || clients.some(c => c.uncertain)) return { reason:'HTTPCLIENT_BASEADDRESS_AMBIGUOUS' };
  if (descriptor.baseAddressUncertain) return {reason:'HTTPCLIENT_BASEADDRESS_AMBIGUOUS'};
  const typedRegistrations = descriptor.typedOwner
    ? (catalog.registrations || []).filter(r => projectRoot(sources, r.file) === project &&
        ([action.type.name, action.type.qualifiedName].includes(r.implementation) || [action.type.name, action.type.qualifiedName].includes(r.contract)))
    : [];
  const typedRegistrationUncertain = descriptor.typedOwner && (typedRegistrations.length > 1 || typedRegistrations.some(r => r.uncertain || r.mutationUnverified || r.bindingUnverified));
  if (typedRegistrations.length > 1) return { reason:'HTTPCLIENT_BASEADDRESS_AMBIGUOUS' };
  let base = descriptor.baseAddress || clients[0]?.address;
  if (!base && !clients[0]?.configKey) {
    const fallbackBase = resolveSourceHttpClientBase(action, descriptor, project, sources);
    if (fallbackBase?.ambiguous) return { reason:'HTTPCLIENT_BASEADDRESS_AMBIGUOUS' };
    if (fallbackBase?.address) base = fallbackBase.address;
  }
  if (!base && clients[0]?.configKey) {
    for (const [file, text] of sources) if (file.endsWith('.cs') && projectRoot(sources, file) === project) {
      const code = cleanCsharp(text);
      if (/\.\s*GetSection\s*\([^;]*?\)\s*(?:\[[^\]]+\]|\.\s*Value)\s*=/.test(code)) return { reason:'HTTPCLIENT_CONFIGURATION_AMBIGUOUS' };
      const sectionAliases = [...code.matchAll(/\b([A-Za-z_]\w*)\s*=\s*[^;=]*\.\s*GetSection\s*\([^;]*;/g)].map(m => m[1]);
      if (sectionAliases.some(name => new RegExp('\\b' + name + '\\s*(?:\\[[^\\]]+\\]|\\.\\s*Value)\\s*=').test(code))) return { reason:'HTTPCLIENT_CONFIGURATION_AMBIGUOUS' };
      if (/\bnew\s+(?:Microsoft\.Extensions\.Configuration\.)?ConfigurationBuilder\b|\.\s*(?:AddJsonFile|AddEnvironmentVariables|AddUserSecrets|AddInMemoryCollection|AddConfiguration|AddKeyPerFile|AddAzureKeyVault|AddAzureAppConfiguration)\s*(?:<[^>]*>)?\s*\(|\b(?:Configuration|configuration|config|cfg)\s*\[[^\]\r\n]+\]\s*=|\b(?:Configuration|configuration|config|cfg)\s*\.\s*Sources\s*\.\s*(?:Add|Insert|Clear|Remove)\s*\(/.test(code)) return { reason:'HTTPCLIENT_CONFIGURATION_AMBIGUOUS' };
    }
    const values = []; let hasBaseConfig = false;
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
    for (const [file,text] of sources) if (/\/appsettings(?:\.[^/]+)?\.json$/i.test('/' + file) && projectRoot(sources,file) === project) {
      try { const parsed = JSON.parse(stripJsonComments(text)), val = readKey(parsed, clients[0].configKey); if (val !== undefined) { if (typeof val !== 'string') return { reason:'HTTPCLIENT_CONFIGURATION_AMBIGUOUS' }; values.push(val); if (/\/appsettings\.json$/i.test('/' + file) && val.trim() && !/\$\{[^}]+\}|%[^%]+%/.test(val)) hasBaseConfig = true; } } catch { return { reason:'HTTPCLIENT_CONFIGURATION_INVALID' }; }
    }
    // R38/R21: an unknown origin does not obscure a literal root-relative
    // request path. Keep the origin unknown; only a unique workspace route may
    // consume this recipe. Conflicting/invalid configuration stays closed.
    if (!values.length && descriptor.typedOwner && clients.length === 1 && !typedRegistrationUncertain &&
        !descriptor.activationUncertain && /^\/(?!\/)/.test(descriptor.path) &&
        !descriptor.path.includes('{') && !/%2f|%5c|\\/i.test(descriptor.path)) {
      try {
        const path = new URL(descriptor.path, 'http://source.invalid');
        return { verb: descriptor.verb, origin: null, route: decodeURI(path.pathname), versionQuery: numericVersionQuery(path),
          uriParameterNames: [...path.searchParams.keys()].map(k => k.toLowerCase()), dynamic: false,
          parameterInterpolated: true, sourceConfigurationPathOnly: true,
          fallback: call.semantic?.status !== 'RESOLVED', reason: 'HTTPCLIENT_CONFIG_BASEADDRESS' };
      } catch { return { reason: 'HTTPCLIENT_URI_UNVERIFIED' }; }
    }
    if (!hasBaseConfig || new Set(values).size !== 1) return { reason:'HTTPCLIENT_CONFIGURATION_AMBIGUOUS' };
    base = values[0];
  }
  try {
    // An absolute URL never inherits a configured base. URI resolution obeys
    // trailing slash/root-relative behavior; query/body/host are never emitted.
    const raw = descriptor.path;
    const absolute = /^https?:\/\//i.test(raw);
    if (!absolute && !base) return { reason:'HTTPCLIENT_BASEADDRESS_UNRESOLVED' };
    const uri = absolute ? new URL(raw) : new URL(raw,base);
    if (!['http:','https:'].includes(uri.protocol) || uri.username || uri.password || /%2f|%5c/i.test(uri.pathname)) return { reason:'HTTPCLIENT_URI_UNVERIFIED' };
    const baseUri = !absolute && base ? new URL(base) : null;
    const basePathPrefix = baseUri ? decodeURI(baseUri.pathname).replace(/\/+$/, '') : '';
    const basePathMismatch = Boolean(basePathPrefix && raw.startsWith('/'));
    const reason = absolute ? 'HTTPCLIENT_ABSOLUTE_URI' : clients[0]?.configKey ? 'HTTPCLIENT_CONFIG_BASEADDRESS' : 'HTTPCLIENT_LITERAL_BASEADDRESS';
    const hasUniqueSourceBaseAddress = Boolean(!absolute && base && !descriptor.baseAddressUncertain && !typedRegistrationUncertain && !basePathMismatch &&
      (reason === 'HTTPCLIENT_LITERAL_BASEADDRESS' || reason === 'HTTPCLIENT_CONFIG_BASEADDRESS'));
    return { verb:descriptor.verb, origin:uri.origin, route:decodeURI(uri.pathname), versionQuery:numericVersionQuery(uri), uriParameterNames:[...uri.searchParams.keys()].map(k=>k.toLowerCase()), dynamic:raw.split('#')[0].includes('{'), pathTypes:descriptor.pathTypes || [], parameterInterpolated:descriptor.parameterInterpolated !== false, activationUncertain:descriptor.activationUncertain,
      hasUniqueSourceBaseAddress, basePathMismatch, typedRegistrationUncertain,
      fallback:call.semantic?.status !== 'RESOLVED', reason };
  } catch { return { reason:'HTTPCLIENT_URI_UNVERIFIED' }; }
}

// Internal selection input only. Arbitrary query values are never retained or emitted.
function numericVersionQuery(uri) {
  const query = new URLSearchParams();
  for (const [name,value] of uri.searchParams) if (/^[A-Za-z_][\w-]*$/.test(name)) query.append(name, /^\d+(?:\.\d+)?$/.test(value) ? value : '');
  return uri.search ? '?' + query : '';
}

export function httpOriginStatus(origin,target,sources){
  if(!origin)return 'UNVERIFIED';
  const project=projectRoot(sources,target.type.file);
  const resolution = resolveOriginProject(sources, origin);
  if (resolution.ambiguous) return 'UNVERIFIED';
  // A known listener elsewhere cannot exclude a competing host with unknown bindings.
  const listeners=getProjectListeningOrigins(sources, project);
  if (!listeners.length) return 'UNVERIFIED';
  // Typed clients require the actual origin, including host and port. Browser
  // loopback aliases and wildcard listeners are insufficient destination proof.
  const actual=parseNormalizedOrigin(origin);
  if (!actual || !listeners.some(o=>!o.wildcard && o.browserKey===actual.browserKey)) return 'MISMATCH';
  if (resolution.targetProject) return resolution.targetProject === project ? 'MATCH' : 'MISMATCH';
  return getProjectListeningOrigins(sources, project).length ? 'MISMATCH' : 'UNVERIFIED';
}

export function typedHttpPath(destination,target) {
  if (!destination.dynamic) return true;
  const source=destination.route.split('/'),route=target.route.split('/');
  if(source.length!==route.length) return false;
  let binding=0;
  return source.every((part,index)=>{
    if(!part.includes('{')) return part.toLowerCase()===route[index].toLowerCase();
    if(part!=='{dynamic}') return false;
    const parameter=/^\{\w+(?::(int|long|guid))?\}$/.exec(route[index]),type=destination.pathTypes[binding++];
    if(!parameter) return false;
    const isInt=['int','System.Int32'].includes(type),isLong=['long','System.Int64'].includes(type),isGuid=['Guid','System.Guid'].includes(type);
    return parameter[1]==='int'?isInt:parameter[1]==='long'?isInt||isLong:parameter[1]==='guid'?isGuid:isInt||isLong||isGuid;
  });
}

export function parseNormalizedOrigin(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  const m = /^(https?):\/\/(\[[0-9a-f:.]+\]|[^/ :?#@]+)(?::(\d+))?(?:[/?#]|$)/i.exec(urlStr.trim());
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  let host = m[2].toLowerCase();
  if (host === '127.0.0.1' || host === '[::1]') host = 'localhost';
  const port = m[3] ? parseInt(m[3], 10) : (scheme === 'https' ? 443 : 80);
  if (port < 1 || port > 65535) return null;
  try { new URL(urlStr.trim().replace('://*', '://0.0.0.0').replace('://+', '://0.0.0.0')); } catch { return null; }
  const isDefaultPort = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
  const browserHost = m[2].toLowerCase();
  const browserKey = `${scheme}://${browserHost}${isDefaultPort ? '' : `:${port}`}`;
  return { scheme, host, port, key: `${scheme}://${host}:${port}`, browserKey };
}

function parseListeningOrigin(value) {
  const origin = parseNormalizedOrigin(value);
  return origin && ['0.0.0.0', '[::]', '*', '+'].includes(origin.host) ? { ...origin, wildcard: true } : origin;
}

export function stripJsonComments(str) {
  if (!str || typeof str !== 'string') return '';
  str = str.replace(/^\uFEFF/, '');
  let inString = false;
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        i++;
        if (i < str.length) out += str[i];
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
      } else if (ch === '/' && str[i + 1] === '/') {
        while (i < str.length && str[i] !== '\n') i++;
        if (i < str.length) out += str[i];
      } else if (ch === '/' && str[i + 1] === '*') {
        i += 2;
        while (i < str.length - 1 && !(str[i] === '*' && str[i + 1] === '/')) i++;
        i++;
      } else {
        out += ch;
      }
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

// Resolve one hosting configuration, rather than unioning mutually exclusive ports.
// Kestrel endpoints supersede URL bindings; code/config Kestrel endpoints are additive.
export function getProjectListeningOrigins(sources, project) {
  return projectListeningEvidence(sources, project).origins;
}

function projectListeningEvidence(sources, project) {
  let reason = 'ADDRESS_UNVERIFIED', candidates = [];
  const read = value => {
    if (typeof value !== 'string' || !value.trim()) throw Error('ADDRESS_UNVERIFIED');
    return value.split(';').map(raw => {
      const origin = parseListeningOrigin(raw.trim());
      if (!origin || !/^https?:\/\/[^/?#]+\/?$/i.test(raw.trim())) throw Error('ADDRESS_UNVERIFIED');
      return origin;
    });
  };
  const key = origins => JSON.stringify([...new Set(origins.map(o => o.browserKey || o.key))].sort());
  const consensus = sets => {
    if (!sets.length) return [];
    if (new Set(sets.map(key)).size !== 1) {
      candidates = sets.flat();
      throw Error('ADDRESS_AMBIGUOUS');
    }
    return sets[0];
  };
  const evaluate = () => { try {
    const files = [...sources].filter(([file]) => projectRoot(sources, file) === project);
    const text = startupText(sources, project);
    const codeUrls = [], codeEndpoints = [];
    let hasCodeUrls = false;
    const calls = sourceCalls(text, ['UseUrls','Add','Clear','Run','RunAsync','Listen','ListenLocalhost','ListenAnyIP','ConfigureKestrel','UseKestrel']);
    for (const call of calls) {
      const receiver = text.slice(Math.max(0, call.at - 25), call.at);
      const urlsMutation = /\bUrls\s*\.\s*$/.test(receiver);
      if (call.name === 'Add' || call.name === 'Clear') {
        if (!urlsMutation) continue;
      }
      if (/^(?:Run|RunAsync)$/.test(call.name) && (!call.args.length || call.args[0].includes('=>'))) continue;
      if (!unconditionalCall(text, call.at)) return [];
      if (call.name === 'ConfigureKestrel' || call.name === 'UseKestrel') {
        // Only explicit, bounded Listen calls below are supported.
        if (!sourceCalls(call.text, ['Listen','ListenLocalhost','ListenAnyIP']).length ||
            /\b(?:Configure|Endpoint|ListenUnixSocket|ListenNamedPipe)\s*\(/.test(call.text)) return [];
        continue;
      }
      if (call.name === 'UseUrls') {
        if (!call.args.length) return [];
        hasCodeUrls = true;
        codeUrls.length = 0;
        for (const arg of call.args) codeUrls.push(...read(literal(arg)));
      } else if (urlsMutation || /^(?:Run|RunAsync)$/.test(call.name)) {
        if (!hasCodeUrls || call.name === 'Clear' || /^(?:Run|RunAsync)$/.test(call.name)) codeUrls.length = 0;
        hasCodeUrls = true;
        if (call.name !== 'Clear') codeUrls.push(...read(literal(call.args[0])));
      } else if (call.name.startsWith('Listen')) {
        let host, port;
        if (call.name === 'ListenLocalhost' || call.name === 'ListenAnyIP') {
          host = call.name === 'ListenLocalhost' ? 'localhost' : '[::]'; port = call.args[0];
        } else {
          host = ({'IPAddress.Loopback':'localhost','IPAddress.IPv6Loopback':'[::1]','IPAddress.Any':'0.0.0.0','IPAddress.IPv6Any':'[::]'})[call.args[0]];
          port = call.args[1];
        }
        if (!host || !/^\d+$/.test(port || '') || call.args.some(a => a.includes('=>'))) return [];
        codeEndpoints.push(...read('http://' + host + ':' + port));
      }
    }
    // Unknown address mutations must not fall back to stale development ports.
    if (/\b(?:ASPNETCORE_URLS|ListenUnixSocket|ListenNamedPipe|PreferHostingUrls)\b|\bUrls\s*\[/.test(text)) return [];
    const configs = [];
    for (const [file, raw] of files) if (/(?:^|\/)appsettings(?:\.[^/]+)?\.json$/i.test(file)) {
      const json = JSON.parse(stripJsonComments(raw));
      // IConfiguration paths are case insensitive, including colon-delimited keys.
      const flattened = new Map(), sections = new Set();
      const flatten = (object, prefix = '') => {
        for (const [name, value] of Object.entries(object)) {
          const path = (prefix ? prefix + ':' + name : name).toLowerCase();
          if (value && typeof value === 'object') { sections.add(path); flatten(value, path); }
          else {
            if (flattened.has(path)) throw Error('ADDRESS_CONFIG_INVALID');
            flattened.set(path, value);
          }
        }
      };
      flatten(json);
      const urls = flattened.get('urls');
      if (flattened.has('kestrel:endpoints')) throw Error('ADDRESS_CONFIG_INVALID');
      const endpoints = [...new Set([...flattened.keys(), ...sections].map(path => /^kestrel:endpoints:([^:]+)(?::|$)/.exec(path)?.[1]).filter(Boolean))];
      configs.push({base: /(?:^|\/)appsettings\.json$/i.test(file), urls: urls == null ? null : read(urls),
        endpoints: endpoints.length ? endpoints.flatMap(name => read(flattened.get('kestrel:endpoints:' + name + ':url'))) : null});
    }
    const effective = field => {
      const base = configs.find(c => c.base)?.[field] ?? [];
      // Without a proven environment, conflicting overlays cannot select a port.
      return consensus([base, ...configs.filter(c => !c.base && c[field] != null).map(c => c[field])]);
    };
    const configEndpoints = effective('endpoints');
    if (configEndpoints.length || codeEndpoints.length) return [...configEndpoints, ...codeEndpoints];
    if (hasCodeUrls) return codeUrls;
    const configUrls = effective('urls');
    const profiles = [];
    for (const [file, raw] of files) if (/(?:^|\/)launchSettings\.json$/i.test(file)) {
      const json = JSON.parse(stripJsonComments(raw));
      for (const profile of Object.values(json.profiles || {})) {
        if (profile.commandName && !['Project','IISExpress'].includes(profile.commandName)) continue;
        if (profile.commandName === 'IISExpress') {
          const iis = json.iisSettings?.iisExpress;
          profiles.push([...(iis?.applicationUrl ? read(iis.applicationUrl) : []),
            ...(iis?.sslPort ? read('https://localhost:' + iis.sslPort) : [])]);
        } else {
          profiles.push(profile.applicationUrl ? read(profile.applicationUrl) : []);
        }
      }
    }
    // launchSettings is development-only evidence; never add inactive iisSettings.
    // Launch profiles are local tooling inputs, not deployment evidence. Without
    // a selected execution environment, conflicting address sources cannot prove
    // a binding. Do not union ports from mutually exclusive profiles/configs.
    return consensus([...(configUrls.length ? [configUrls] : []), ...profiles]);
  } catch (error) { reason = error.message; return []; } };
  const origins = evaluate();
  return { origins, candidates, reason: origins.length ? 'ADDRESS_PROVEN' : reason };
}

export function resolveOriginProject(sources, originStr) {
  const parsed = parseNormalizedOrigin(originStr);
  if (!parsed) return { matchingProjects: [], external: true };

  const allProjects = [...new Set([...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname))];
  const matchingProjects = [];
  const ambiguousProjects = [];
  const matches = o => o.key === parsed.key || o.wildcard && o.scheme === parsed.scheme && o.port === parsed.port;

  for (const proj of allProjects) {
    const evidence = projectListeningEvidence(sources, proj);
    if (evidence.reason === 'ADDRESS_AMBIGUOUS' && evidence.candidates.some(matches)) ambiguousProjects.push(proj);
    if (evidence.origins.some(matches)) {
      matchingProjects.push(proj);
    }
  }

  return {
    matchingProjects,
    parsedOrigin: parsed,
    targetProject: matchingProjects.length === 1 && !ambiguousProjects.length ? matchingProjects[0] : null,
    ambiguous: matchingProjects.length > 1 || ambiguousProjects.length > 0,
    ambiguousProjects,
    external: matchingProjects.length === 0 && ambiguousProjects.length === 0
  };
}

const KNOWN_THIRD_PARTY_DOMAINS = [
  'googleapis.com', 'google.com', 'gstatic.com',
  'amazonaws.com', 'amazon.com',
  'azure.com', 'azurewebsites.net', 'windows.net', 'azure-api.net',
  'microsoft.com', 'microsoftonline.com', 'office.com', 'live.com',
  'github.com', 'githubusercontent.com', 'gitlab.com', 'bitbucket.org',
  'stripe.com', 'paypal.com', 'braintreegateway.com',
  'twilio.com', 'sendgrid.net', 'sendgrid.com', 'mailgun.net',
  'slack.com', 'discord.com', 'telegram.org',
  'cloudflare.com', 'fastly.net', 'akamaihd.net',
  'auth0.com', 'okta.com', 'firebaseio.com', 'appspot.com', 'herokuapp.com', 'vercel.app', 'netlify.app'
];

export function isKnownThirdPartyHost(originOrUrl) {
  const parsed = parseNormalizedOrigin(originOrUrl);
  if (!parsed?.host) return false;
  const host = parsed.host.toLowerCase();
  if (KNOWN_THIRD_PARTY_DOMAINS.some(d => host === d || host.endsWith('.' + d))) return true;
  if (/(?:^|\.)(?:external(?:-[a-z0-9]+)*|outside)(?:\.|$)/i.test(host)) return true;
  return false;
}

export function hasOnlyLaunchSettingsOrigin(sources, project) {
  if (!project) return false;
  const origins = getProjectListeningOrigins(sources, project);
  if (!origins.length) return false;
  const text = startupText(sources, project);
  if (sourceCalls(text, ['UseUrls', 'Listen', 'ListenLocalhost', 'ListenAnyIP', 'ConfigureKestrel', 'UseKestrel']).length) return false;
  for (const [file, raw] of sources) {
    if (projectRoot(sources, file) === project && /(?:^|\/)appsettings(?:\.[^/]+)?\.json$/i.test(file)) {
      if (/"(?:urls|kestrel)"\s*:/i.test(stripJsonComments(raw))) return false;
    }
  }
  return true;
}

export function getWebProjectOrigins(sources, webProject) {
  if (webProject === undefined || webProject === null) return [];
  // Browser and API binding evidence must use the same precedence and profile consensus.
  return getProjectListeningOrigins(sources, webProject);
}

export function checkTargetProjectCors(sources, targetProject, webOrigins, requestInfo = {}) {
  const webProject = requestInfo.webProject;
  const webInWorkspace = typeof webProject === 'string' && [...sources.keys()].some(f => f.endsWith('.csproj') && projectRoot(sources, f) === webProject);
  const originConfigured = webInWorkspace && [...sources].some(([f, text]) => projectRoot(sources, f) === webProject &&
    (/launchSettings\.json$/i.test(f) || /\b(?:UseUrls|Urls|Kestrel|Listen(?:AnyIP|Localhost)?)\b/i.test(text)));
  requestInfo = {...requestInfo, originDeploymentAssumable:webInWorkspace && !originConfigured};
  const verb = (requestInfo.verb || 'GET').toUpperCase();
  const requiresPreflight = !['GET','HEAD','POST'].includes(verb) || requestInfo.hasJson || requestInfo.customHeaders;

  if (!requiresPreflight) {
    // A blocked response does not undo an already sent simple request/action.
    const response = appliedCorsPolicy(sources, targetProject, webOrigins, { ...requestInfo, verb, responseOnly: true }, parseNormalizedOrigin);
    if (response.reason === 'CORS_POLICY_INVALID') return { ...response, requiresPreflight: false, responseReadable: false };
    const denied = ['CORS_DISABLED', 'CORS_ORIGIN_FORBIDDEN', 'CORS_CREDENTIALS_WILDCARD_ORIGIN', 'CORS_CREDENTIALS_NOT_ALLOWED'].includes(response.reason);
    return { allowed: false, blocked: false, requiresPreflight: false, responseReadable: response.allowed ? true : denied ? false : null,
      responseReason: response.reason, reason: 'SIMPLE_REQUEST_NO_PREFLIGHT' };
  }
  return appliedCorsPolicy(sources, targetProject, webOrigins, { ...requestInfo, verb }, parseNormalizedOrigin);
}
