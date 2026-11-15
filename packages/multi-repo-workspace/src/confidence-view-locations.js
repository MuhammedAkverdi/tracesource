import { posix } from 'node:path';

// Keep literal offsets: comments cannot configure MVC, string contents cannot
// masquerade as calls. Unsupported transformations keep the old closed gate.
const clean = text => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\$?@?"(?:""|\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
  s => s.startsWith('/') ? s.replace(/[^\r\n]/g, ' ') : s);
const mask = text => text.replace(/\$?@?"(?:""|\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, s => ' '.repeat(s.length));
const marker = /\b(?:IViewLocationExpander|ViewLocationExpanders|ViewLocationFormats|AreaViewLocationFormats)\b/;
function endOf(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length;
}

export function inspectViewLocations(raw) {
  const text = clean(raw), code = mask(text);
  if (!marker.test(code)) return null;
  let blocked = /\b(?:AreaViewLocationFormats|ViewLocationFormats)\s*(?:=(?!=)|\.\s*(?:Clear|Remove|RemoveAt|Insert)\s*\()/.test(code);
  const templates = [...text.matchAll(/(?<![$@])"([^"\r\n]*\.cshtml)"/g)].map(m => m[1]);
  let dynamic = false, methods = 0;
  for (const m of code.matchAll(/\bExpandViewLocations\s*\([^)]*\bIEnumerable\s*<\s*string\s*>\s+(\w+)\s*\)\s*(\{|=>)/g)) {
    methods++;
    const start = m.index + m[0].length - m[2].length;
    const end = m[2] === '{' ? endOf(code, start) + 1 : code.indexOf(';', start) + 1;
    const body = code.slice(start, end), original = m[1];
    const preserved = expression => {
      expression = expression.trim();
      if (expression === original) return true;
      const call = new RegExp('\\.\\s*(?:Concat|Union)\\s*\\(').exec(expression);
      if (!call) return false;
      const open = call.index + call[0].length - 1;
      let depth = 0, close = -1;
      for (let i = open; i < expression.length; i++) {
        if (expression[i] === '(') depth++;
        if (expression[i] === ')' && --depth === 0) { close = i; break; }
      }
      if (close !== expression.length - 1) return false;
      const receiver = expression.slice(0,call.index).trim(), argument = expression.slice(open+1,close).trim();
      // The call must be the whole expression, not the tail of a conditional.
      // A comparer overload can discard original locations even with Union.
      let nesting = 0;
      for (const char of receiver) {
        if ('({['.includes(char)) nesting++;
        if (')}]'.includes(char)) nesting--;
        if (!nesting && /[?:=;]/.test(char)) return false;
      }
      nesting = 0;
      for (const char of argument) {
        if ('({['.includes(char)) nesting++;
        if (')}]'.includes(char)) nesting--;
        if (!nesting && char === ',') return false;
      }
      const mentionsOriginal = value => new RegExp('\\b' + original + '\\b').test(value);
      return receiver === original && (argument === original || !mentionsOriginal(argument)) ||
        argument === original && !mentionsOriginal(receiver);
    };
    // Assignment to the incoming sequence is safe only when it retains it.
    for (const a of body.matchAll(new RegExp('\\b' + original + '\\s*=(?!=)([^;]+);', 'g'))) if (!preserved(a[1])) blocked = true;
    if (new RegExp('\\b' + original + '\\s*\\.\\s*(?:Clear|Remove|RemoveAt|Insert)\\s*\\(').test(body)) blocked = true;
    const returns = [...body.matchAll(/(?<!yield\s)\breturn\s+([^;]+);/g)];
    const yields = /\byield\s+return\b/.test(body);
    if (yields) {
      // A foreach of the original sequence must yield each unchanged item as
      // the final unconditional statement; transformed additions may precede it.
      const loop = new RegExp('foreach\\s*\\(\\s*(?:var|string)\\s+(\\w+)\\s+in\\s+' + original + '\\s*\\)\\s*\\{', 'g');
      const match = loop.exec(body);
      const loopStart = match ? match.index + match[0].length - 1 : -1;
      const loopBody = match ? body.slice(loopStart, endOf(body, loopStart) + 1) : '';
      const depthBeforeLoop = match ? [...body.slice(0,match.index)].reduce((d,c)=>d+(c==='{'?1:c==='}'?-1:0),0) : 0;
      if (!match || depthBeforeLoop !== 1 || !new RegExp('(?:[;}]|^)\\s*yield\\s+return\\s+' + match[1] + '\\s*;\\s*}$').test(loopBody) || /\b(?:break|continue|yield\s+break)\b/.test(body)) blocked = true;
      dynamic = true;
    } else if (!returns.length && m[2] !== '=>') blocked = true;
    for (const r of returns) if (!preserved(r[1])) blocked = true;
    if (m[2] === '=>' && !preserved(body.slice(2).replace(/;$/, ''))) blocked = true;
    // Account for every read of the incoming sequence. Passing it to opaque
    // code, capturing an alias, or a ref/out replacement is not preservation
    // proof, even when the final statement returns the same variable name.
    let unaccounted = body;
    const erase = value => { unaccounted = unaccounted.replace(value, ' '.repeat(value.length)); };
    for (const r of returns) if (preserved(r[1])) erase(r[0]);
    for (const a of body.matchAll(new RegExp('\\b' + original + '\\s*=(?!=)([^;]+);', 'g'))) if (preserved(a[1])) erase(a[0]);
    unaccounted = unaccounted.replace(new RegExp('foreach\\s*\\(\\s*(?:var|string)\\s+\\w+\\s+in\\s+' + original + '\\s*\\)', 'g'), '');
    if (m[2] === '=>' && preserved(body.slice(2).replace(/;$/, ''))) unaccounted = '';
    if (new RegExp('\\b' + original + '\\b').test(unaccounted)) blocked = true;
    // Only direct constant arrays and the incoming sequence are statically
    // enumerated. Variables, interpolation and context make collision checking
    // fall back to controller/file-name matching across the repository.
    const literalBody = text.slice(start, end);
    if (/\b[A-Za-z_]\w*\b/.test(body.replace(new RegExp('\\b' + original + '\\b','g'),'')
      .replace(/\b(?:return|new|string|Concat|Union)\b/g,''))) dynamic = true;
    if (/\$"|\bcontext\b|\bstring\s*\.|\b(?:Select|Replace|Format)\s*\(/.test(literalBody) ||
        /\b(?!new\b|return\b)\w+\s*\.\s*(?:Concat|Union)\s*\(/.test(body.replace(new RegExp('\\b' + original + '\\s*\\.', 'g'), ''))) dynamic = true;
  }
  if (/\bIViewLocationExpander\b/.test(code) && !methods) blocked = true;
  // An opaque registration may live in another assembly: no preservation proof.
  if (!methods && /\bViewLocationExpanders\b/.test(code)) dynamic = true;
  if (/\b(?:AreaViewLocationFormats|ViewLocationFormats)\b/.test(code)) {
    const uses = [...code.matchAll(/\b(?:AreaViewLocationFormats|ViewLocationFormats)\b([^;]*);/g)];
    if (uses.some(m => !/^\s*\.\s*Add(?:Range)?\s*\(/.test(m[1]))) blocked = true;
    if (uses.some(m => !/^\s*\.\s*Add\s*\(\s*\)\s*$/.test(m[1]) && !/\.\s*AddRange\s*\(\s*new\s*\[\s*\]\s*\{[\s,]*\}\s*\)\s*$/.test(m[1]))) dynamic = true;
  }
  return { blocked, dynamic, templates };
}

export function createViewLocationPolicy(entries) {
  const projects = [], references = new Map(), configs = new Map(), views = [];
  for (const [file, raw] of entries) {
    if (file.endsWith('.csproj')) {
      const project = posix.dirname(file); projects.push(project);
      references.set(project, [...raw.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<ProjectReference\b[^>]*\bInclude="([^"]+)"/g)]
        .map(m => posix.dirname(posix.normalize(posix.join(project, m[1].replace(/\\/g, '/'))))));
    } else if (file.endsWith('.cs')) {
      const config = inspectViewLocations(raw); if (config) configs.set(file, config);
    } else if (/\.cshtml$/i.test(file)) views.push(file);
  }
  projects.sort((a, b) => b.length - a.length);
  const owner = file => projects.find(p => p === '.' || file.startsWith(p + '/')) || '.';
  const closureCache = new Map();
  const closure = project => {
    if (!closureCache.has(project)) {
      const seen = new Set(), visit = p => { if (seen.has(p)) return; seen.add(p); for (const r of references.get(p) || []) visit(r); };
      visit(project); closureCache.set(project, seen);
    }
    return closureCache.get(project);
  };
  const byProject = new Map();
  for (const [file, config] of configs) { const p = owner(file); if (!byProject.has(p)) byProject.set(p, []); byProject.get(p).push(config); }
  const activeCache = new Map();
  const activeFor = project => {
    if (!activeCache.has(project)) {
      const related = new Set(closure(project));
      for (const host of projects) if (closure(host).has(project)) for (const p of closure(host)) related.add(p);
      activeCache.set(project, [...related].flatMap(p => byProject.get(p) || []));
    }
    return activeCache.get(project);
  };
  const cache = new Map();
  return file => {
    if (cache.has(file)) return cache.get(file);
    const project = owner(file), active = activeFor(project);
    const custom = active.length > 0;
    let safe = custom && !active.some(c => c.blocked);
    const local = posix.relative(project, file), match = /(?:^|\/)(?:Areas\/([^/]+)\/)?Views\/([^/]+)\/([^/]+)\.cshtml$/i.exec(local);
    if (!match) safe = false;
    if (safe) {
      const [, area = '', controller, view] = match;
      // RCL/application overrides have identical project-relative paths.
      if (views.some(v => v !== file && posix.relative(owner(v), v).toLowerCase() === local.toLowerCase())) safe = false;
      if (active.some(c => c.dynamic)) {
        const tail = ('/' + controller + '/' + view + '.cshtml').toLowerCase();
        if (views.some(v => v !== file && ('/' + v).toLowerCase().endsWith(tail))) safe = false;
      } else for (const c of active) for (const template of c.templates) {
        const path = template.replace(/\{0\}/g, view).replace(/\{1\}/g, controller).replace(/\{2\}/g, area).replace(/^~?\//, '');
        if (/[{}$\\]/.test(path)) { safe = false; continue; }
        if (views.some(v => v !== file && posix.relative(owner(v), v).toLowerCase() === path.toLowerCase())) safe = false;
      }
    }
    const result = { custom, safe }; cache.set(file, result); return result;
  };
}
