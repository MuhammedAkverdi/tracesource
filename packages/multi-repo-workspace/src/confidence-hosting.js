// Bounded source inspection for framework registration. Application code is never run.
import { posix } from 'node:path';

export function cleanCsharp(text) {
  return text.replace(/@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    token => token.startsWith('//') || token.startsWith('/*') ? token.replace(/[^\r\n]/g, ' ') : token);
}

function stringEnd(text, i) {
  const verbatim = text[i] === '@';
  const quote = verbatim ? '"' : text[i];
  for (let j = i + (verbatim ? 2 : 1); j < text.length; j++) {
    if (!verbatim && text[j] === '\\') { j++; continue; }
    if (text[j] === quote) {
      if (verbatim && text[j + 1] === '"') { j++; continue; }
      return j;
    }
  }
  return text.length;
}

export function splitArguments(text) {
  const parts = []; let start = 0, depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'" || text[i] === '@' && text[i + 1] === '"') { i = stringEnd(text, i); continue; }
    if ('([{'.includes(text[i])) depth++;
    if (')]}'.includes(text[i])) depth--;
    if (text[i] === ',' && depth === 0) { parts.push(text.slice(start, i).trim()); start = i + 1; }
  }
  if (text.slice(start).trim()) parts.push(text.slice(start).trim());
  return parts;
}

export function sourceCalls(source, names) {
  const text = cleanCsharp(source), wanted = new Set(names), result = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'" || text[i] === '@' && text[i + 1] === '"') { i = stringEnd(text, i); continue; }
    if (!/[A-Za-z_]/.test(text[i])) continue;
    const match = /^[A-Za-z_]\w*/.exec(text.slice(i)), name = match[0], at = i;
    i += name.length - 1;
    if (!wanted.has(name)) continue;
    let open = i + 1; while (/\s/.test(text[open] || '') && open < text.length) open++;
    if (text[open] !== '(') continue;
    let depth = 1, end = open + 1;
    for (; end < text.length; end++) {
      if (text[end] === '"' || text[end] === "'" || text[end] === '@' && text[end + 1] === '"') { end = stringEnd(text, end); continue; }
      if (text[end] === '(') depth++;
      if (text[end] === ')' && --depth === 0) break;
    }
    if (depth === 0) result.push({ name, at, end: end + 1, args: splitArguments(text.slice(open + 1, end)), text: text.slice(at, end + 1) });
  }
  return result;
}

export function literal(text) {
  if (!/^"(?:\\.|[^"\\])*"$/.test(text || '')) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function blockEnd(text, start) {
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'" || text[i] === '@' && text[i + 1] === '"') { i = stringEnd(text, i); continue; }
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length;
}

export function methodBody(text, name) {
  for (const call of sourceCalls(text, [name])) {
    const suffix = /^\s*\{/.exec(text.slice(call.end));
    if (suffix) {
      const start = call.end + suffix[0].length - 1;
      return text.slice(start + 1, blockEnd(text, start));
    }
  }
  return '';
}

function withoutInactiveDeclarations(text) {
  const declarations = /\b(?:(?:public|private|internal|protected|static|async)\s+)*(?:void|Task(?:<[^>]+>)?|[A-Za-z_]\w*(?:<[^>]+>)?)\s+[A-Za-z_]\w*\s*\([^;{}]*\)\s*\{|\b(?:class|record|struct)\s+[A-Za-z_]\w*[^;{}]*\{/g;
  const ranges = [];
  for (const match of text.matchAll(declarations)) {
    // Control-flow statements and lambda expressions are executed by the host.
    if (/^(?:if|else|for|foreach|while|switch|catch|using|lock)\b/.test(match[0]) || match[0].includes('=>')) continue;
    const open = match.index + match[0].length - 1;
    ranges.push([match.index, blockEnd(text, open) + 1]);
  }
  for (const [start,end] of ranges.reverse()) text = text.slice(0,start) + text.slice(start,end).replace(/[^\r\n]/g,' ') + text.slice(end);
  return text;
}

export function csharpCode(source) {
  return cleanCsharp(source).replace(/@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, s => ' '.repeat(s.length));
}

function isTerminatorStatement(stmt) {
  return /\b(?:return|throw|goto)\b/.test(stmt) ||
    /\bEnvironment\s*\.\s*(?:Exit|FailFast)\s*\(/.test(stmt) ||
    /(?<!\bTask\s*)\.\s*(?:Run|RunAsync|WaitForShutdown|WaitForShutdownAsync)\s*\((?![^;]*=>)/.test(stmt);
}

export function unreachableCall(source, at) {
  const text = csharpCode(source);
  const stack = [{ boundary:0, blocked:false }];
  let parentheses = 0;
  const control = /\b(?:if|else|switch|for|foreach|while|do|try|catch)\b/;
  for (let i = 0; i < at; i++) {
    if (text[i] === '\f') {
      stack.length = 1;
      stack[0] = { boundary: i + 1, blocked: false };
      parentheses = 0;
      continue;
    }
    const frame = stack.at(-1);
    if (text[i] === '(') parentheses++;
    if (text[i] === ')') parentheses--;
    if (text[i] === '{') {
      stack.push({ boundary: i + 1, blocked: frame.blocked || control.test(text.slice(frame.boundary, i)) });
    } else if (text[i] === '}' && stack.length > 1) {
      stack.pop();
      stack.at(-1).boundary = i + 1;
    } else if (text[i] === ';' && parentheses === 0) {
      const stmt = text.slice(frame.boundary, i);
      if (!frame.blocked && !control.test(stmt) && isTerminatorStatement(stmt)) return true;
      frame.boundary = i + 1;
    }
  }
  return false;
}

export function unconditionalCall(source, at) {
  const text = csharpCode(source);
  const stack = [{ boundary:0, blocked:false, returned:false }];
  let parentheses = 0;
  const control = /\b(?:if|else|switch|for|foreach|while|do|try|catch)\b/;
  for (let i = 0; i < at; i++) {
    if (text[i] === '\f') {
      stack.length = 1;
      stack[0] = { boundary: i + 1, blocked: false, returned: false };
      parentheses = 0;
      continue;
    }
    const frame = stack.at(-1);
    if (text[i] === '(') parentheses++;
    if (text[i] === ')') parentheses--;
    if (text[i] === '{') {
      stack.push({ boundary:i+1, blocked:control.test(text.slice(frame.boundary,i)), returned:false });
    } else if (text[i] === '}' && stack.length > 1) {
      const closed = stack.pop();
      if (closed.returned) stack.at(-1).returned = true;
      stack.at(-1).boundary = i + 1;
    } else if (text[i] === ';' && parentheses === 0) {
      if (isTerminatorStatement(text.slice(frame.boundary,i))) frame.returned = true;
      frame.boundary = i + 1;
    }
  }
  return !stack.some(f => f.blocked || f.returned) && !control.test(text.slice(stack.at(-1).boundary,at));
}

function root(sources, file) {
  return [...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname)
    .filter(p => p === '.' || file.startsWith(p + '/')).sort((a,b) => b.length - a.length)[0];
}

export function createStartupTextLookup(sources) {
  const projects = [...sources.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const grouped = new Map(), cache = new Map();
  for (const [file, source] of sources) if (/(?:^|\/)(?:Program|Startup)\.cs$/.test(file)) {
    const project = projects.filter(p => p === '.' || file.startsWith(p + '/')).sort((a,b) => b.length-a.length)[0];
    if (!grouped.has(project)) grouped.set(project, []);
    grouped.get(project).push([file, source]);
  }
  return project => {
    if (!cache.has(project)) cache.set(project, (grouped.get(project) || []).map(([file, source]) => {
      const text = cleanCsharp(source);
      const body = file.endsWith('/Startup.cs') || file === 'Startup.cs' ? methodBody(text, 'ConfigureServices') + '\n\f\n' + methodBody(text, 'Configure') :
        /\bclass\s+Program\b/.test(text) ? methodBody(text, 'Main') : text;
      return withoutInactiveDeclarations(body) || 'HOST_DECLARATION_UNVERIFIED';
    }).join('\n\f\n'));
    return cache.get(project);
  };
}

export function startupText(sources, project) {
  // Direct calls observe the current input map. A single analysis pass may
  // explicitly reuse createStartupTextLookup without a process-global cache.
  return createStartupTextLookup(sources)(project);
}

export function coreAttributeRouting(sources, project) {
  const text = startupText(sources, project);
  // An explicit host declaration must register the controller endpoint data source.
  if (!text) return true;
  const calls = sourceCalls(text, ['MapControllers', 'MapControllerRoute', 'MapDefaultControllerRoute', 'MapAreaControllerRoute', 'UseMvc', 'UseMvcWithDefaultRoute']);
  return calls.some(call => unconditionalCall(text, call.at));
}

export function hostsControllerProject(sources, host, target, types = []) {
  const text = startupText(sources, host);
  if (!text) return host === target;
  if (!sourceCalls(text, ['AddControllers','AddControllersWithViews','AddMvc']).some(call => unconditionalCall(text, call.at)) || !coreAttributeRouting(sources, host)) return false;
  const included = new Set([host]), visited = new Set();
  function references(project) {
    if (visited.has(project)) return; visited.add(project);
    for (const [file, xml] of sources) if (file.endsWith('.csproj') && root(sources, file) === project) {
      const clean = xml.replace(/<!--[\s\S]*?-->/g, '');
      for (const m of clean.matchAll(/<ProjectReference\b[^>]*>/gi)) {
        const include = /\bInclude\s*=\s*["']([^"']+)["']/i.exec(m[0]);
        const prefix = clean.slice(0,m.index), group = /<ItemGroup\b[^>]*>(?:(?!<\/ItemGroup>)[\s\S])*$/i.exec(prefix);
        if (!include || /\bCondition\s*=/i.test(m[0]) || group && /\bCondition\s*=/i.test(group[0].split('>')[0]) || /<When\b(?:(?!<\/When>)[\s\S])*$/i.test(prefix)) continue;
        const path = posix.normalize(posix.join(project, include[1].replace(/\\/g, '/')));
        if (sources.has(path)) { included.add(posix.dirname(path)); references(posix.dirname(path)); }
      }
    }
  }
  references(host);
  function assemblyProject(expression) {
    const match = /typeof\s*\(\s*([\w.]+)\s*\)\s*\.Assembly/.exec(expression || '');
    if (!match) return null;
    const candidates = types.filter(t => t.qualifiedName === match[1] || t.name === match[1]);
    const projects = [...new Set(candidates.map(t => root(sources, t.file)))];
    return projects.length === 1 ? projects[0] : null;
  }
  const mutations = sourceCalls(text, ['Clear', 'Remove', 'RemoveAt', 'RemoveAll', 'Add', 'AddApplicationPart', 'ConfigureApplicationPartManager']);
  let discoveryUnknown = false;
  for (const call of mutations) {
    const receiver = text.slice(Math.max(0, call.at - 100), call.at);
    if (call.name === 'ConfigureApplicationPartManager') {
      const body = call.args.join(',');
      const names = [...csharpCode(body).matchAll(/\b(\w+)\s*\(/g)].map(m => m[1]);
      if (/\bFeatureProviders\b/.test(csharpCode(body)) || sourceCalls(body,names).some(c => !['Clear','Remove','RemoveAt','Add','AssemblyPart','typeof'].includes(c.name))) discoveryUnknown = true;
      if (/\b(?:if|switch|for|foreach|while|return)\b/.test(body) || !/\.ApplicationParts\s*\./.test(body)) included.clear();
      continue;
    }
    if (call.name !== 'AddApplicationPart' && !/\.ApplicationParts\s*\.\s*$/.test(receiver)) continue;
    if (!unconditionalCall(text, call.at)) { included.clear(); continue; }
    if (call.name === 'Clear') { included.clear(); continue; }
    const project = assemblyProject(call.args[0]);
    if (call.name === 'AddApplicationPart' || call.name === 'Add') {
      if (project) included.add(project); else included.clear();
    } else if (call.name === 'Remove' && project) included.delete(project);
    else included.clear();
  }
  return !discoveryUnknown && included.has(target);
}
