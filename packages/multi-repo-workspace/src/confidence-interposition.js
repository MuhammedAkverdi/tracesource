// Source-visible middleware effects are negative evidence only. These guards
// never certify activation or infer the replacement request/entity/action.
import { diTokens, literalHandlerConfiguration } from '../../csharp-dotnet-adapter/src/confidence-di.js';
import { declarationText, scopedUsings } from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';
import { createProjectRootLookup } from './confidence-conventions.js';
import { sourceProjectClosure } from './confidence-projects.js';
import { createSourceTypeResolver } from './confidence-source-types.js';

const HTTP_REWRITE = 'HTTP_MESSAGE_HANDLER_REWRITES_REQUEST';
const HTTP_UNKNOWN = 'HTTP_MESSAGE_HANDLER_ACTIVATION_UNVERIFIED';
const EF_UNKNOWN = 'EF_INTERCEPTOR_EFFECT_UNVERIFIED';
const FILTER_STOP = 'ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE';
const compact = ts => ts.map(t => t.value).join('');
const simple = n => n.replace(/^global::/, '').split('.').at(-1);
function endOf(ts, from, left = ts[from]?.value, right = {'(':')','<':'>','{':'}','[':']'}[left]) {
  let depth = 0;
  for (let i = from; i < ts.length; i++) {
    if (ts[i].value === left) depth++;
    if (ts[i].value === right && --depth === 0) return i;
  }
  return ts.length - 1;
}
function invocation(ts, i) {
  let at = i + 1, generic = [];
  if (ts[at]?.value === '<') { const end = endOf(ts, at); generic = ts.slice(at + 1, end); at = end + 1; }
  if (ts[at]?.value !== '(') return null;
  const end = endOf(ts, at);
  return { start:i, end, generic:compact(generic).split(',').filter(Boolean), args:ts.slice(at + 1, end) };
}
function tokensFrom(tokens, offset) {
  if (!tokens.length || !(tokens[tokens.length - 1].start >= offset)) return [];
  let low = 0, high = tokens.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (tokens[mid].start < offset) low = mid + 1;
    else high = mid;
  }
  return tokens.slice(low);
}
function body(sources, type, method, tokens) {
  const ts = tokensFrom(tokens, method.column);
  const name = ts.findIndex((t, i) => t.value === method.name && ['(', '<'].includes(ts[i + 1]?.value));
  const call = invocation(ts, name);
  if (!call) return '';
  let at = call.end + 1;
  while (at < ts.length && !['{', '=>', ';'].includes(ts[at].value)) at++;
  const end = ts[at]?.value === '{' ? endOf(ts, at) : ts.findIndex((t, i) => i > at && t.value === ';');
  return declarationText((sources.get(type.file) || '').slice(ts[at]?.start, ts[end]?.end));
}
function attributePrefix(sources, type, method, tokens) {
  const text = sources.get(type.file) || '', at = (method || type).column;
  const ts = tokensFrom(tokens, at);
  const end = method ? ts.findIndex((t,i) => t.value === method.name && ['(', '<'].includes(ts[i + 1]?.value)) :
    ts.findIndex(t => ['class','record','struct','interface'].includes(t.value));
  return end >= 0 ? declarationText(text.slice(at,ts[end].start)) : '';
}

export function createInterpositionGuards(catalog, sources) {
  const types = catalog.types, dependencies = sourceProjectClosure(sources);
  // One guard observes an immutable source/catalog universe. Keep lexical work
  // within that universe; a fresh guard always reads the current source Map.
  const files = new Map(), prefixes = new WeakMap();
  const fileFacts = file => {
    if (!files.has(file)) {
      const text = sources.get(file) || '';
      files.set(file, {text, tokens:diTokens(text), masked:declarationText(text),
        aliases:[...text.matchAll(/\busing\s+(\w+)\s*=/g)].map(m => m[1]), contexts:new Map()});
    }
    return files.get(file);
  };
  const root = createProjectRootLookup(sources), scopes = new Map();
  const visible = file => {
    const p = root(file);
    if (!scopes.has(p)) {
      const projects = new Set([p, ...dependencies(p)]);
      scopes.set(p, createSourceTypeResolver(types.filter(t => projects.has(root(t.file)))));
    }
    return scopes.get(p);
  };
  const context = (file, offset) => {
    const facts = fileFacts(file);
    if (!facts.contexts.has(offset)) {
      const scope = scopedUsings(facts.text, offset, facts.masked);
      facts.contexts.set(offset, {namespace:scope.namespace, usings:scope.directives.map(d => d.name), aliases:facts.aliases});
    }
    return facts.contexts.get(offset);
  };
  const resolve = (name, file, offset) => visible(file)(name, context(file, offset));
  function hierarchy(type, seen = new Set()) {
    if (!type || seen.has(type)) return [];
    seen.add(type);
    return [type, ...(type.bases || []).flatMap(b => hierarchy(visible(type.file)(b, type), seen))];
  }
  const derives = (type, names) => hierarchy(type).some(t => t.bases?.some(b => names.includes(simple(b))));
  const bodies = new Map();
  const methodBody = (t, m) => { if (!bodies.has(m)) bodies.set(m, body(sources, t, m, fileFacts(t.file).tokens)); return bodies.get(m); };
  const prefixFor = (t, m) => {
    const owner = m || t;
    if (!prefixes.has(owner)) prefixes.set(owner, attributePrefix(sources, t, m, fileFacts(t.file).tokens));
    return prefixes.get(owner);
  };
  function httpEffect(type) {
    if (!type || type.metadataOnly) return HTTP_UNKNOWN;
    if (!derives(type, ['DelegatingHandler', 'HttpMessageHandler', 'HttpClientHandler', 'SocketsHttpHandler'])) return HTTP_UNKNOWN;
    const methods = hierarchy(type).flatMap(t => t.methods.filter(m => ['Send', 'SendAsync'].includes(m.name)).map(m => ({t,m})));
    if (!methods.length) {
      // A source class can inherit the framework DelegatingHandler forwarder.
      // DI activation remains independently checked by the R39 client proof.
      return hierarchy(type).some(t => (t.bases || []).some(b => simple(b) === 'DelegatingHandler')) ? null : HTTP_UNKNOWN;
    }
    for (const {t,m} of methods) {
      const b = methodBody(t,m);
      const sent = [...b.matchAll(/\b(\w+)\s*=(?!=|>)\s*([^;]*\bbase\s*\.\s*Send(?:Async)?\s*\([^;]*);/g)].map(m => m[1]);
      const unforwardedReturn = [...b.matchAll(/\breturn\s+([^;]+);/g)].some(([,expression]) =>
        !/\bbase\s*\.\s*Send(?:Async)?\s*\(/.test(expression) &&
        !sent.some(name => new RegExp('^(?:await\\s+)?'+name+'(?:\\s*\\.\\s*ConfigureAwait\\s*\\([^)]*\\))?\\s*$').test(expression.trim())));
      if (/\.\s*(?:RequestUri|Method)\s*=(?!=|>)/.test(b) ||
          unforwardedReturn ||
          /(?:\breturn\b|=>)\s*(?:Task\s*\.\s*FromResult\s*\(\s*)?new\s+(?:System\s*\.\s*Net\s*\.\s*Http\s*\.\s*)?HttpResponseMessage\b/.test(b) ||
          /\breturn\b|=>/.test(b) && !/\bbase\s*\.\s*Send(?:Async)?\s*\(/.test(b)) return HTTP_REWRITE;
    }
    return null;
  }
  function efEffect(type) {
    if (!type || type.metadataOnly) return true;
    if (!derives(type, ['SaveChangesInterceptor', 'ISaveChangesInterceptor'])) return false;
    return hierarchy(type).some(t => t.methods.some(m => /^(?:SavingChanges|SavedChanges)(?:Async)?$/.test(m.name) &&
      /\.\s*State\s*=(?!=|>)|\.\s*(?:Set\s*<[^>]+>\s*\(|Add(?:Async|Range|RangeAsync)?\s*\()/.test(methodBody(t,m))));
  }
  const filterEffect = type => hierarchy(type).some(t => t.methods.some(m =>
    /^(?:OnActionExecuting(?:Async)?|OnActionExecutionAsync)$/.test(m.name) && /\.\s*Result\s*=(?!=|>)/.test(methodBody(t,m))));
  const handlers = [], interceptors = [], globalFilters = [];
  const handlerChains = [];
  function createdTypes(ts, file, offset) {
    const names = [];
    const re = /\bnew\s+(?:global\s*::\s*)?([\w.\s]+?)\s*(?:\(|\{)|\btypeof\s*\(\s*((?:global\s*::\s*)?[\w.\s]+)\s*\)|\bGet(?:Required)?Service\s*<\s*((?:global\s*::\s*)?[\w.\s]+)\s*>/g;
    for (const m of ts.map(t => t.value).join(' ').matchAll(re)) names.push((m[1] || m[2] || m[3]).replace(/\s/g,''));
    return names.map(n => resolve(n,file,offset));
  }
  for (const [file, text] of sources) {
    if (!file.endsWith('.cs')) continue;
    const ts = fileFacts(file).tokens;
    for (let i = 0; i < ts.length; i++) {
      const name = ts[i].value;
      if (['AddRefitClient','AddHttpClient'].includes(name)) {
        const registration = invocation(ts,i); if (!registration) continue;
        const clients = registration.generic;
        const named = !clients.length ? registration.args.find(t => /^"/.test(t.value))?.value : null;
        let next = registration.end + 1;
        while (ts[next]?.value === '.') {
          const config = invocation(ts,next + 1); if (!config) break;
          if (['AddHttpMessageHandler','ConfigurePrimaryHttpMessageHandler'].includes(ts[next + 1].value)) {
            const primary = ts[next + 1].value === 'ConfigurePrimaryHttpMessageHandler';
            const candidates = config.generic.length ? config.generic.map(n => resolve(n,file,ts[next].start)) : createdTypes(config.args,file,ts[next].start);
            // Read-only native transport export; the existing guard decisions
            // below are deliberately unchanged, including harmless handlers.
            handlerChains.push({file,clients:[...clients],named,builderOffset:ts[i].start,
              handlerOffset:ts[next].start,kind:ts[next+1].value,
              types:candidates.map(c=>c?.qualifiedName ?? null)});
            // Literal stock primary handlers retain the existing bounded model.
            const stock = primary &&
              literalHandlerConfiguration(config.args, catalog) &&
              !candidates.some(Boolean);
            const reasons = candidates.length ? candidates.map(c => {
              const effect = httpEffect(c);
              if (effect) return effect;
              if (primary && !stock) {
                return c && hierarchy(c).some(t => t.methods.some(m => ['Send', 'SendAsync'].includes(m.name))) ? HTTP_REWRITE : HTTP_UNKNOWN;
              }
              return null;
            }).filter(Boolean) : [HTTP_UNKNOWN];
            if (!stock && reasons.length) handlers.push({file,clients,named,reasons});
          }
          next = config.end + 1;
        }
      }
      if (name === 'AddDbContext' || name === 'AddDbContextPool' || name === 'AddDbContextFactory') {
        const registration = invocation(ts,i); if (!registration) continue;
        for (let j = i + 1; j < registration.end; j++) if (ts[j].value === 'AddInterceptors') {
          const call = invocation(ts,j); if (!call) continue;
          const candidates = createdTypes(call.args,file,ts[j].start);
          if (!candidates.length || candidates.some(efEffect)) interceptors.push({file,context:registration.generic[0],registered:resolve(registration.generic[0] || '',file,ts[i].start)});
        }
      }
      if (name === 'Add' && ts[i - 2]?.value === 'Filters') {
        const call = invocation(ts,i); if (!call) continue;
        const candidates = call.generic.map(n => resolve(n,file,ts[i].start)).concat(createdTypes(call.args,file,ts[i].start));
        if (candidates.some(filterEffect)) globalFilters.push(file);
      }
    }
  }
  for (const type of types.filter(t => !t.metadataOnly)) for (const method of type.methods.filter(m => m.name === 'OnConfiguring')) {
    const ts = diTokens(methodBody(type,method));
    for (let i = 0; i < ts.length; i++) if (ts[i].value === 'AddInterceptors') {
      const call = invocation(ts,i); if (!call) continue;
      const candidates = createdTypes(call.args,type.file,method.column);
      if (!candidates.length || candidates.some(efEffect)) interceptors.push({file:type.file,context:type.qualifiedName,registered:type});
    }
  }
  return {
      readHttpHandlers(typeNames, hostFile, clientName) {
        const p = root(hostFile);
        return handlerChains.filter(h=>root(h.file)===p &&
          (h.clients.some(c=>typeNames.some(n=>n&&simple(n)===simple(c))) || clientName&&h.named===JSON.stringify(clientName)))
          .map(h=>({...h,clients:[...h.clients],types:[...h.types]}));
      },
    httpReasons(typeNames, hostFile, clientName) {
      const p = root(hostFile);
      return [...new Set(handlers.filter(h => root(h.file) === p &&
        (h.clients.some(c => typeNames.some(n => n && simple(n) === simple(c))) || clientName && h.named === JSON.stringify(clientName)))
        .flatMap(h => h.reasons))];
    },
    efReasons(contextType) {
      return interceptors.some(r => {
        const registered = r.registered;
        return registered ? hierarchy(contextType).includes(registered) : root(r.file) === root(contextType.file) && simple(r.context || '') === contextType.name;
      }) ? [EF_UNKNOWN] : [];
    },
    filterReasons(action) {
      if (globalFilters.some(f => root(f) === root(action.type.file))) return [FILTER_STOP];
      const owners = hierarchy(action.type);
      const attrs = owners.map(t => ({t,at:t.column}))
        .concat([{t:action.owner || action.type,at:action.method.column,method:action.method}]);
      for (const a of attrs) {
        const prefix = prefixFor(a.t,a.method);
        const names = [...prefix.matchAll(/(?:\[|,)\s*((?:global::)?[\w.]+)\b|\btypeof\s*\(\s*((?:global::)?[\w.]+)\s*\)/g)].map(m => m[2] || m[1]);
        if (names.some(n => filterEffect(resolve(n,a.t.file,a.at)) || filterEffect(resolve(n+'Attribute',a.t.file,a.at)))) return [FILTER_STOP];
      }
      return [];
    }
  };
}
