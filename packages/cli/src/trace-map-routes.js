// Discovery inventory, not route activation proof. Hosting remains the mapper's job.
const comments = text => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\$?@?"(?:""|\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
  s => s.startsWith('/') ? s.replace(/[^\r\n]/g, ' ') : s);
const maskLiterals = text => text.replace(/\$?@?"(?:""|\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, s => ' '.repeat(s.length));
function argumentsOf(text) {
  const mask=maskLiterals(text), args=[];let depth=0,start=0;
  for(let i=0;i<mask.length;i++) {
    if('({['.includes(mask[i]))depth++;
    if(')}]'.includes(mask[i]))depth--;
    if(mask[i]===','&&!depth){args.push(text.slice(start,i).trim());start=i+1;}
  }
  args.push(text.slice(start).trim());return args;
}

export function discoverMvcRoutes(raw) {
  const text = comments(raw), routes = [];
  const mask = maskLiterals(text);
  for (const m of mask.matchAll(/\.Map(\w*ControllerRoute|Route)\s*\(/g)) {
    let end = m.index + m[0].length, depth = 1;
    for (; end < mask.length && depth; end++) { if (mask[end] === '(') depth++; if (mask[end] === ')') depth--; }
    if (depth) continue;
    const args = text.slice(m.index + m[0].length, end - 1);
    const parts=argumentsOf(args), areaRoute=m[1]==='AreaControllerRoute';
    const argument=(name,index)=>parts.find(p=>new RegExp('^'+name+'\\s*:').test(p))?.replace(new RegExp('^'+name+'\\s*:\\s*'),'')
      ?? (parts[index]&&!/^\w+\s*:/.test(parts[index])?parts[index]:undefined);
    const patternArg = /^(\$?)"([^"\\]*)"$/.exec(argument('(?:pattern|url)',areaRoute?2:1)||'');
    let pattern = patternArg?.[2];
    if (m[1] === 'DefaultControllerRoute' && !args.trim()) pattern = '{controller=Home}/{action=Index}/{id?}';
    const defaults = /^new\s*\{([^{}]*)\}$/.exec(argument('defaults',areaRoute?3:2)||'')?.[1] || '';
    const extension = !['ControllerRoute','AreaControllerRoute','DefaultControllerRoute','Route'].includes(m[1]);
    const value = key => new RegExp('(?:^|,)\\s*' + key + '\\s*=\\s*"([^"\\\\]*)"(?=\\s*(?:,|$))').exec(defaults)?.[1];
    const controller = value('controller'), action = value('action');
    const area = /^"([^"\\]*)"$/.exec(argument('areaName',areaRoute?1:-1)||'')?.[1] ?? value('area');
    if (areaRoute && area === undefined) continue;
    if (patternArg?.[1] && pattern !== undefined) {
      const escaped = pattern.replace(/\{\{/g, '\u0001').replace(/\}\}/g, '\u0002');
      pattern = /[{}]/.test(escaped) ? undefined : escaped.replace(/\u0001/g, '{').replace(/\u0002/g, '}');
    }
    if (extension && (pattern === undefined || argument('defaults',2) && !/^new\s*\{\s*(?:\w+\s*=\s*"[^"\\]*"\s*,?\s*)*\}$/.test(argument('defaults',2)))) continue;
    if (pattern !== undefined || controller && action) routes.push({pattern,controller,action,area});
  }
  return routes;
}

export function mvcPages(routes, controller, action, area) {
  const urls = []; let dynamic = false;
  for (const route of routes) {
    if (route.pattern !== undefined && (!route.controller && !/\{controller\b/i.test(route.pattern) || !route.action && !/\{action\b/i.test(route.pattern))) continue;
    if (route.controller && !/\{controller\b/i.test(route.pattern || '') && route.controller.toLowerCase() !== controller.toLowerCase() || route.action && !/\{action\b/i.test(route.pattern || '') && route.action.toLowerCase() !== action.toLowerCase()) continue;
    if (route.area !== undefined ? route.area.toLowerCase() !== area.toLowerCase() : area && !/\{area(?::exists)?\}/i.test(route.pattern || '')) continue;
    if (!area && /\{area(?::exists)?\}/i.test(route.pattern || '')) continue;
    if (route.pattern === undefined) { dynamic = true; continue; }
    const pattern = route.pattern.replace(/\{controller(?:=[^}]+)?\}/gi,controller)
      .replace(/\{action(?:=[^}]+)?\}/gi,action).replace(/\{area(?::exists)?\}/gi,area).replace(/\/?\{\w+\?\}/g,'');
    if (/[{}$@\\\r\n]/.test(pattern)) dynamic = true;
    else urls.push(pattern);
  }
  return {urls:[...new Set(urls)],dynamic};
}

export const hasViewLocationExpander = text => /\b(?:IViewLocationExpander|ViewLocationExpanders|ViewLocationFormats|AreaViewLocationFormats)\b/.test(comments(text).replace(/"(?:\\.|[^"\\])*"/g,''));

// Identity includes source file/namespace; ambiguous base names never supply an
// inherited Area. Folder names are deliberately absent from this inventory.
export function mvcClassAreas(file, raw, project) {
  const text = comments(raw), code = maskLiterals(text), records = [];
  for (const m of code.matchAll(/\bclass\s+(\w+)\b([^{}]*)\{/g)) {
    const prior = Math.max(code.lastIndexOf('}',m.index),code.lastIndexOf(';',m.index),code.lastIndexOf('{',m.index));
    const header = text.slice(prior+1,m.index);
    const area = [...header.matchAll(/\[\s*(?:\w+\.)*Area(?:Attribute)?\s*\(\s*"([^"\\]*)"\s*\)\s*\]/g)];
    const namespace = [...code.slice(0,m.index).matchAll(/\bnamespace\s+([\w.]+)/g)].at(-1)?.[1] || '';
    records.push({file,project,name:m[1],namespace,base:/:\s*([\w.]+)/.exec(m[2])?.[1],route:/\[\s*(?:\w+\.)*Route(?:Attribute)?\s*\(/.test(header),
      area:area.length===1?area[0][1]:undefined, invalid:/\[\s*(?:\w+\.)*Area(?:Attribute)?\s*\(/.test(header)&&area.length!==1});
  }
  return records;
}
