import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, dirname, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { decodeSource } from '../../csharp-dotnet-adapter/src/source-decoding.js';
import { parseTemplateMarkup } from '../../multi-repo-workspace/src/razor-opt-out.js';
import { loadTypeScript } from '../../javascript-typescript-adapter/src/compiler.js';
import { markupParents } from '../../frontend-instrumenter/src/server-rendered.js';
import { sourceRoot, externalOutput } from './trace-map-paths.js';
import { sourceFiles, readBoundedFile, warningCollector } from './trace-map-io.js';
import { razorPageIdentity } from '../../multi-repo-workspace/src/confidence-page-routes.js';
import { discoverMvcRoutes, mvcPages, hasViewLocationExpander, mvcClassAreas } from './trace-map-routes.js';
import { createViewLocationPolicy } from '../../multi-repo-workspace/src/confidence-view-locations.js';

const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const attr = (e, n) => e.attributes.find(a => a.name === n)?.value;
const literal = s => /^[A-Za-z_][\w-]*$/.test(s || '');
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 24);
const normalize = s => '/' + s.replace(/^~?\/+|\/+$/g, '');

// A traversal retains directory entries and compact indexes, never a repository text snapshot.
function* files(root, warnings) {
  for (const full of sourceFiles(root, warnings)) if (/\.(cs|csproj|cshtml|html?|js|ts)$/i.test(full)) yield full;
}
function textAt(root, full, warnings) {
  const bytes = readBoundedFile(full, warnings, relative(root, full).replace(/\\/g, '/'));
  return bytes === null ? '' : decodeSource(bytes, relative(root, full), null);
}

// Mask comments and literal contents for balanced C# scopes; offsets stay exact.
function maskCsharp(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    s => s.replace(/[^\r\n]/g, ' '));
}
function blockEnd(mask, start) {
  let depth = 0;
  for (let i = start; i < mask.length; i++) { if (mask[i] === '{') depth++; if (mask[i] === '}' && --depth === 0) return i; }
  return mask.length;
}
function attrs(text, name) {
  return [...text.matchAll(new RegExp('\\[\\s*(?:[\\w]+\\.)*' + name + '(?:Attribute)?\\s*(?:\\(\\s*"([^"\\\\]*)"\\s*\\))?\\s*\\]', 'g'))].map(m => m[1] ?? '');
}
function controllerViews(file, text, project, conventions, inheritedArea = () => ({area:''})) {
  text = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,s => s.startsWith('/') ? s.replace(/[^\r\n]/g,' ') : s);
  const found = [], mask = maskCsharp(text);
  const classes = /\bclass\s+(\w+)\b[^{}]*\{/g;
  for (const c of mask.matchAll(classes)) {
    if (!c[1].endsWith('Controller')) continue;
    const start = c.index + c[0].length - 1, end = blockEnd(mask, start);
    const prior = Math.max(mask.lastIndexOf('}', c.index), mask.lastIndexOf(';', c.index), mask.lastIndexOf('{', c.index));
    const header = text.slice(prior + 1, c.index), prefixes = attrs(header, 'Route'), areas = attrs(header, 'Area');
    const inherited = inheritedArea(file,c[1]);
    const invalidHeader = inherited.invalid || inherited.baseRoute || /\[\s*(?:\w+\.)*Route(?:Attribute)?\s*\(/.test(header) && !prefixes.length || /\[\s*(?:\w+\.)*Area(?:Attribute)?\s*\(/.test(header) && areas.length !== 1;
    const controller = c[1].slice(0, -10), area = areas.length === 1 ? areas[0] : inherited.area;
    const records = [];
    // Overloads outside the public action inventory can also bind a call. Do
    // not guess between them, or across partial controller declarations.
    const declared = [...mask.slice(start + 1, end).matchAll(/\b(?:public|private|protected|internal)\s+(?:(?:async|virtual|override|new|sealed|static)\s+)*[\w.<>,?\[\]]+\s+(\w+)\s*\(/g)].map(m => m[1]);
    const partial = /\bpartial\s*$/.test(mask.slice(prior + 1, c.index));
    const methods = /\bpublic\s+(?:(?:async|virtual|override|new|sealed|static)\s+)*[\w.<>,?\[\]]+\s+(\w+)\s*\([^{};]*\)\s*(\{|=>)/g;
    methods.lastIndex = start + 1;
    let lastEnd = start + 1, m;
    while ((m = methods.exec(mask)) && m.index < end) {
      const bodyStart = m.index + m[0].length - m[2].length;
      const bodyEnd = m[2] === '{' ? blockEnd(mask, bodyStart) + 1 : mask.indexOf(';', bodyStart) + 1;
      if (bodyEnd <= bodyStart) break;
      const annotations = text.slice(lastEnd, m.index), body = text.slice(bodyStart, bodyEnd);
      lastEnd = bodyEnd; methods.lastIndex = bodyEnd;
      if (/\[\s*(?:NonAction|ChildActionOnly)\b/.test(annotations) || /\bstatic\b/.test(m[0]) || invalidHeader) continue;
      const returns = [...mask.slice(bodyStart, bodyEnd).matchAll(/(?:\breturn\s+|=>\s*)View\s*\(/g)];
      // A whole-body return may delegate View() to another local action. Keep
      // the requesting action name: MVC uses that route value for View(model).
      // No branches, arbitrary receivers, argument expressions or local bodies
      // are interpreted here; the engine still verifies the resulting page.
      const expression = (m[2] === '{' ? /^\{\s*return\s+([\s\S]*);\s*\}$/.exec(body) : /^=>\s*([\s\S]*);$/.exec(body))?.[1];
      const forwarded = expression && /^(?:await\s+)?(?:(this)\s*\.\s*)?(\w+)\s*\(\s*((?:\w+\s*(?:,\s*\w+\s*)*)?)\)$/.exec(expression.trim());
      const parameters = /\(([\s\S]*)\)\s*(?:\{|=>)$/.exec(m[0])?.[1] || '';
      const shadowed = forwarded && !forwarded[1] && new RegExp('\\b' + forwarded[2] + '\\b').test(parameters);
      const delegation = !returns.length && forwarded && !shadowed && !partial ? { name: forwarded[2], arity: forwarded[3].trim() ? forwarded[3].split(',').length : 0 } : null;
      if (!returns.length && !delegation) continue;
      const names = new Set();
      for (const ret of returns) {
        const tail = body.slice(ret.index + ret[0].length);
        const named = /^\s*"([^"\\]+)"\s*[,)]/.exec(tail);
        // Nonliteral one-argument View may be a model or dynamic view name: retain only a candidate.
        names.add(named?.[1] || null);
      }
      const gets = attrs(annotations, 'HttpGet'), routes = attrs(annotations, 'Route');
      // Never turn an unparsed/nonliteral route attribute into a conventional or prefix-only URL.
      if (/\[\s*(?:\w+\.)*HttpGet(?:Attribute)?\s*\(/.test(annotations) && !gets.length || /\[\s*(?:\w+\.)*Route(?:Attribute)?\s*\(/.test(annotations) && !routes.length) continue;
      const actionNames=attrs(annotations,'ActionName');
      if(/\[\s*ActionName\s*\(/.test(annotations)&&actionNames.length!==1)continue;
      const actionName=actionNames[0]||m[1];
      const otherVerb = /\[\s*Http(?:Post|Put|Patch|Delete|Head|Options)\b/.test(annotations);
      let urls = [], dynamic = false;
      const getTemplates = /\[\s*(?:\w+\.)*HttpGet(?:Attribute)?\s*\(\s*"/.test(annotations);
      if (getTemplates || routes.length || prefixes.length && !otherVerb) {
        const tails = routes.length ? routes : getTemplates ? gets : [''];
        urls = tails.flatMap(t => /^(?:~\/|\/)/.test(t) ? [t] : (prefixes.length ? prefixes : ['']).map(p => p + '/' + t));
      } else if (!otherVerb) {
        ({urls,dynamic} = mvcPages(conventions,controller,actionName,area));
      }
      urls = urls.map(u => normalize(u.replace(/\[controller\]/gi,controller).replace(/\[action\]/gi,actionName).replace(/\[area\]/gi,area)))
        .filter(u => !/[\[\]@\\]|[\r\n]/.test(u));
      dynamic ||= urls.some(u=>/[{}]/.test(u));
      urls = urls.filter(u=>!/[{}]/.test(u));
      records.push({ name: m[1], actionName, names, delegation, urls, dynamic, get: !otherVerb,
        virtual: /\b(?:virtual|override|abstract)\b/.test(m[0]), arity: parameters.trim() ? parameters.split(',').length : 0 });
    }
    function returnedNames(record, requestedAction, seen = new Set()) {
      if (seen.has(record) || seen.size >= 12) return [];
      if (record.names.size) return [...record.names].map(name => name || requestedAction);
      const call = record.delegation;
      if (!call || declared.filter(name => name === call.name).length !== 1) return [];
      const targets = records.filter(r => r.name === call.name && r.get && !r.virtual && r.arity === call.arity);
      return targets.length === 1 ? returnedNames(targets[0], requestedAction, new Set(seen).add(record)) : [];
    }
    for (const record of records) for (const name of returnedNames(record, record.actionName)) {
      const path = name.startsWith('~/') || name.startsWith('/') ? posix.join(project, name.replace(/^~?\//,''))
        : posix.join(project, area ? 'Areas/' + area : '', 'Views', controller, name);
      const view = path.endsWith('.cshtml') ? path : path + '.cshtml';
      for (const page of record.urls.length ? record.urls : ['']) found.push({ view, page, dynamic:record.dynamic, controllerIdentity:file+':'+c.index });
    }
  }
  return found;
}

// Binding inventory only. Execution, script reachability and handler authority remain the engine's job.
export function scriptBindings(text) {
  if (!/\.(?:on|click|submit|addEventListener)\s*\(/.test(text)) return [];
  const ts = loadTypeScript(), ast = ts.createSourceFile('discovery.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const bindings = [], aliases = new Map();
  const str = n => n && ts.isStringLiteralLike(n) ? n.text : null;
  function selected(n) {
    if (!n) return null;
    if (ts.isIdentifier(n)) return aliases.get(n.text) || null;
    if (!ts.isCallExpression(n)) return null;
    if (ts.isIdentifier(n.expression) && ['$', 'jQuery'].includes(n.expression.text)) return str(n.arguments[0]);
    if (ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(ast) === 'document') {
      const val = str(n.arguments[0]);
      if (val && n.expression.name.text === 'getElementById') return '#' + val;
      if (['querySelector', 'querySelectorAll'].includes(n.expression.name.text)) return val;
    }
    return null;
  }
  function visit(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) { const s = selected(n.initializer); if (s) aliases.set(n.name.text, s); }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text, receiver = n.expression.expression;
      if(method==='forEach' && selected(receiver)) {
        const callback=n.arguments[0];
        if(callback && (ts.isArrowFunction(callback)||ts.isFunctionExpression(callback)) && callback.parameters[0] && ts.isIdentifier(callback.parameters[0].name)) aliases.set(callback.parameters[0].name.text,selected(receiver));
      }
      let selector = selected(receiver), events;
      if (method === 'on') { events = str(n.arguments[0]); if (str(n.arguments[1])) selector = str(n.arguments[1]); }
      if (['click', 'submit'].includes(method) && n.arguments.length) events = method;
      if (method === 'addEventListener') events = str(n.arguments[0]);
      if (selector && events) for (const event of events.split(/\s+/)) {
        const interaction = event.split('.')[0];
        if (/^[a-z][a-z0-9]*$/i.test(interaction)) bindings.push({ selector, interaction });
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(ast);
  return bindings;
}
function matches(e, selector) {
  if(!e || !selector)return false;
  if (!/^(?:[a-z][\w-]*)?(?:#[\w-]+)?(?:\.[\w-]+)*(?:\[[\w-]+(?:=["']?[\w-]+["']?)?\])?$/i.test(selector)) return false;
  const tag = /^[a-z][\w-]*/i.exec(selector)?.[0], id = /#([\w-]+)/.exec(selector)?.[1];
  const classes = [...selector.matchAll(/\.([\w-]+)/g)].map(m=>m[1]);
  const a = /\[([\w-]+)(?:=["']?([\w-]+)["']?)?\]/.exec(selector);
  return (!tag || e.tagLower === tag.toLowerCase()) && (!id || attr(e,'id') === id) && classes.every(c => (attr(e,'class') || '').split(/\s+/).includes(c)) && (!a || attr(e,a[1]) !== undefined && (!a[2] || attr(e,a[1]) === a[2]));
}
function selectorMatches(elements, parents, index, selector) {
  return selector.split(',').some(part => {
    const tokens=part.trim().split(/\s+/);
    if(!matches(elements[index],tokens.pop()))return false;
    let at=index;
    while(tokens.length){
      if(!parents)return false;
      const token=tokens.pop();
      if(token==='>') { const expected=tokens.pop();at=parents[at];if(at==null||!matches(elements[at],expected))return false; }
      else { do {at=parents[at];} while(at!=null&&!matches(elements[at],token));if(at==null)return false; }
    }
    return true;
  });
}

export function discoverTraceMap({ repo, out, progress = () => {}, onFile }) {
  const root = sourceRoot(repo), output = out ? externalOutput(root,out) : null, warnings = warningCollector();
  const projects = [], conventions = new Map(), bindings = new Map(), pages = new Map(), references = new Map();
  const locationEntries = [], classes = [];
  let scanned = 0, sourceCount = 0;
  const read = full => {
    scanned++;
    if (onFile) onFile(scanned);
    if (scanned % 100 === 0) progress('TRACE_MAP_DISCOVER_FILES ' + scanned);
    return textAt(root,full,warnings);
  };
  for (const full of files(root,warnings)) {
    if (/\.(?:cs|cshtml)$/i.test(full)) sourceCount++;
    if (!full.endsWith('.csproj')) continue;
    const text=read(full);if(!text)continue;
    locationEntries.push([relative(root,full).replace(/\\/g,'/'),text]);
    const project=relative(root,dirname(full)).replace(/\\/g,'/') || '.';
    projects.push(project);
    references.set(project,[...text.replace(/<!--[\s\S]*?-->/g,'').matchAll(/<ProjectReference\b[^>]*\bInclude="([^"]+)"/g)]
      .map(m=>posix.dirname(posix.normalize(posix.join(project,m[1].replace(/\\/g,'/'))))));
  }
  if (!sourceCount) throw new Error('CONF_MAP_SOURCES_EMPTY');
  projects.sort((a,b)=>b.length-a.length || cmp(a,b));
  const owner = file => projects.find(p => p === '.' || file.startsWith(p + '/')) || '.';
  for (const full of files(root,warnings)) {
    const file = relative(root,full).replace(/\\/g,'/'), project = owner(file);
    if (/\.cs$/i.test(file)) {
      const text = read(full);
      if(hasViewLocationExpander(text))locationEntries.push([file,text]);
      classes.push(...mvcClassAreas(file,text,project));
      conventions.set(project,[...(conventions.get(project)||[]),...discoverMvcRoutes(text)]);
    } else if (/\.cshtml$/i.test(file)) {
      locationEntries.push([file,'']);
    } else if (/\.(?:js|ts)$/i.test(file)) {
      const bucket = bindings.get(project) || new Map();
      for (const b of scriptBindings(read(full))) {
        if(bucket.size>=100000){warnings.add('DISCOVERY_BINDING_LIMIT');break;}
        bucket.set(b.selector+'\0'+b.interaction,b);
      }
      bindings.set(project,bucket);
    }
  }
  const closures = new Map();
  const closure = project => {
    if (!closures.has(project)) {
      const seen=new Set(), visit=p=>{if(seen.has(p))return;seen.add(p);for(const r of references.get(p)||[])visit(r);};
      visit(project);closures.set(project,seen);
    }
    return closures.get(project);
  };
  const inheritedArea = (file,name) => {
    let matches=classes.filter(c=>c.file===file&&c.name===name), seen=new Set(), area, baseRoute=false;
    while(matches.length===1) {
      const c=matches[0]; if(seen.has(c)||c.invalid)return {area:'',invalid:true};seen.add(c);
      if(seen.size>1&&c.route)baseRoute=true;
      area ??= c.area;
      if(!c.base || /^(?:Controller|ControllerBase|object)$/.test(c.base))return {area:area||'',baseRoute};
      const visible=classes.filter(b=>closure(c.project).has(b.project));
      const qualified=c.base.includes('.')?c.base:(c.namespace?c.namespace+'.':'')+c.base;
      matches=visible.filter(b=>(b.namespace?b.namespace+'.':'')+b.name===qualified);
      if(!matches.length)matches=visible.filter(b=>b.name===c.base);
      if(!matches.length)return area!==undefined?{area,baseRoute}:{area:'',invalid:true};
    }
    return {area:'',invalid:true};
  };
  const hostRoutes = new Map();
  for(const project of projects.length?projects:['.']) {
    const related=new Set(closure(project));
    for(const host of projects)if(closure(host).has(project))for(const p of closure(host))related.add(p);
    hostRoutes.set(project,[...related].flatMap(p=>conventions.get(p)||[]));
  }
  for (const full of files(root,warnings)) if (/\.cs$/i.test(full)) {
    const file = relative(root,full).replace(/\\/g,'/'), project = owner(file);
    for (const r of controllerViews(file,read(full),project,hostRoutes.get(project)||[],inheritedArea)) {
      const key = posix.normalize(r.view), bucket = pages.get(key) || {urls:new Set(),dynamic:false,controllers:new Set()};
      bucket.controllers.add(r.controllerIdentity);
      if(r.page)bucket.urls.add(r.page);bucket.dynamic ||= r.dynamic;pages.set(key,bucket);
    }
  }
  const viewLocationPolicy=createViewLocationPolicy(locationEntries);
  const candidates = new Map();
  for (const full of files(root,warnings)) if (/\.(?:cshtml|html?)$/i.test(full)) {
    const file = relative(root,full).replace(/\\/g,'/'), text = read(full), project = owner(file);
    const parsed = parseTemplateMarkup(text, /\.cshtml$/i.test(file)).parsed, elements = [...parsed.elements], parents = markupParents(text,parsed);
    const visible=text.replace(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->/g,s=>s.replace(/[^\r\n]/g,' '));
    for(const m of visible.matchAll(/\b(?:Html|Ajax)\.BeginForm\s*\(/g)) {
      const tail=visible.slice(m.index,visible.indexOf('\n',m.index)<0?visible.length:visible.indexOf('\n',m.index));
      const id=/\bid\s*=\s*"([A-Za-z_][\w-]*)"/.exec(tail)?.[1];
      elements.push({tagLower:'form',line:visible.slice(0,m.index).split('\n').length,attributes:id?[{name:'id',value:id}]:[],syntheticForm:true});
    }
    const localBindings = [...(bindings.get(project)?.values() || [])];
    for (const block of parsed.scriptBlocks) if (!block.src && block.javascript && !block.hasRazor) localBindings.push(...scriptBindings(text.slice(block.start,block.end)));
    const pageInfo = pages.get(file);
    const location=viewLocationPolicy(file), customLocations=location.custom;
    const rendered = customLocations && !location.safe ? [] : [...(pageInfo?.urls||[])].sort(cmp);
    const identity = razorPageIdentity(file,text,project);
    if (identity.page && !rendered.includes(identity.page)) rendered.push(identity.page);
    const page = rendered.length === 1 && !pageInfo?.dynamic && !(pageInfo?.controllers.size>1) ? rendered[0] : '';
    for (const [index,e] of elements.entries()) {
      const events = new Set();
      if (e.tagLower === 'button' || e.tagLower === 'a' && (attr(e,'href') !== undefined || attr(e,'asp-action') !== undefined || attr(e,'asp-page') !== undefined || attr(e,'asp-page-handler') !== undefined) || e.tagLower === 'input' && /^(?:submit|image)$/i.test(attr(e,'type')||'') || attr(e,'data-href') !== undefined) events.add('click');
      if (e.tagLower === 'form') events.add('submit');
      for (const a of e.attributes) if (/^on[a-z]+$/.test(a.name)) events.add(a.name.slice(2));
      for (const b of localBindings) if (selectorMatches(elements,parents,index,b.selector)) events.add(b.interaction);
      if (!events.size) continue;
      const id = attr(e,'id'), classes = (attr(e,'class')||'').split(/\s+/).filter(literal).sort(cmp);
      const selector = literal(id) ? '#' + id : e.tagLower + classes.map(c=>'.'+c).join('');
      const flags = [];
      if (!page) flags.push('PAGE_UNKNOWN');
      if (!page && /(?:^|\/)(?:_[^/]+\.cshtml|Shared\/)/i.test(file)) flags.push('PAGE_AMBIGUOUS');
      if (!page && identity.reason !== 'RAZOR_PAGE_DIRECTIVE_MISSING') flags.push(identity.reason);
      if ((rendered.length > 1 || rendered.length && (pageInfo?.dynamic || pageInfo?.controllers.size>1)) && !flags.includes('PAGE_AMBIGUOUS')) flags.push('PAGE_AMBIGUOUS');
      if (pageInfo?.dynamic && !page) flags.push('PAGE_DYNAMIC');
      if (customLocations) flags.push(page && location.safe ? 'VIEW_LOCATION_CUSTOMIZED' : 'PAGE_VIEW_LOCATION_UNVERIFIED');
      if (elements.filter(el=>matches(el,selector)).length !== 1) flags.push('SELECTOR_NON_UNIQUE');
      if (e.dynamicTag || e.inLoop || /@/.test(id||'') || /@/.test(attr(e,'class')||'')) flags.push('DYNAMIC_MARKUP');
      if(e.syntheticForm)flags.push('LEGACY_FORM_CANDIDATE');
      for (const interaction of events) {
        const key = JSON.stringify([file,page,selector,interaction]);
        if (!candidates.has(key)) candidates.set(key,{ id:'tm_'+hash(key), page, selector, interaction, source:{file,line:e.line}, flags, evidenceClass:'OBSERVED' });
      }
    }
  }
  const cases = [...candidates.values()].sort((a,b)=>cmp(a.source.file,b.source.file)||cmp(a.page,b.page)||cmp(a.selector,b.selector)||cmp(a.interaction,b.interaction));
  const result = { schemaVersion:'trace.discovery/1', cases, warnings:warnings.values().map(w=>w.code).sort(cmp), warningDetails:warnings.values(), scannedFiles:scanned };
  if (output) { mkdirSync(dirname(output),{recursive:true}); writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'}); }
  progress('TRACE_MAP_DISCOVER_CANDIDATES ' + cases.length);
  return result;
}
