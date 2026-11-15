// Resolve names in their declaration/import scope, never in a repo-wide short
// name pool. The caller supplies the current project's source closure.
const core=value=>{
    let depth=0,result='';
    for(const ch of value){if(ch==='<')depth++;else if(ch==='>')depth--;else if(!depth)result+=ch;}
    return result;
};

// Explicitly scoped to one immutable catalog view. Keep every declaration,
// including generic-name collisions, in the original source order.
export function createSourceTypeResolver(types) {
  const byName = new Map();
  for (const type of types) {
    const name = core(type.qualifiedName);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(type);
  }
  return (name, context) => resolveWithFinder(name, context, value => byName.get(core(value)) || []);
}

export function resolveSourceType(name, context, types) {
  return resolveWithFinder(name, context, value => types.filter(t => core(t.qualifiedName) === core(value)));
}

function resolveWithFinder(name, context, find) {
  if(!name||name.endsWith('?'))return null;
  const absolute=name.startsWith('global::');
  name=name.replace(/^global::/,'');
  const unique=matches=>matches.length===1&&!matches[0].syntaxErrors&&!matches[0].preprocessorUncertain?matches[0]:null;
  const first=name.split(/[.<]/)[0];
  if((context.aliases||[]).includes(first))return null;
  if(absolute)return unique(find(name));
  let ns=context.namespace||'';
  while(ns) {
    const scoped=find(ns+'.'+name);if(scoped.length)return unique(scoped);
    ns=ns.includes('.')?ns.slice(0,ns.lastIndexOf('.')):'';
  }
  const exact=find(name);if(exact.length)return unique(exact);
  const matches=[...new Set((context.usings||[]).flatMap(ns=>find(ns+'.'+name)))];
  return unique(matches);
}
