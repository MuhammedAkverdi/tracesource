// Enrich cached Roslyn declarations without compiling an engine. Offsets come
// from Roslyn; unsupported headers remain unverified rather than guessed.
export function declarationText(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\$*("{3,})[\s\S]*?\1|@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    value => value.replace(/[^\r\n]/g, ' '));
}

export function declarationFacts(sources, type, method) {
  const text = declarationText(sources.get(type.file) || '');
  const owner = method || type;
  if (!Number.isInteger(owner.column)) return { verified: false, parameters: [], constraints: {} };
  const header = text.slice(owner.column).split(/\{|=>/)[0];
  const escaped = owner.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = method ? new RegExp('\\b' + escaped + '\\s*(?:<([^<>]+)>)?\\s*\\(', 'g') :
    new RegExp('\\b(?:class|struct|interface|record(?:\\s+(?:class|struct))?)\\s+' + escaped + '\\b\\s*(?:<([^<>]+)>)?', 'g');
  const match = [...header.matchAll(expression)].at(-1);
  const parameters = match?.[1] ? match[1].split(',').map(p => p.trim()) : [];
  const constraints = {};
  for (const c of header.matchAll(/\bwhere\s+(\w+)\s*:\s*([\s\S]*?)(?=\bwhere\b|$)/g)) {
    // A constraint with nested generic commas is deliberately unsupported.
    constraints[c[1]] = c[2].trim().split(/,(?![^<]*>)/).map(s => s.trim());
  }
  return { verified: !!match && parameters.every(p => /^[A-Za-z_]\w*$/.test(p)) &&
    parameters.length === (method ? method.genericArity || 0 : type.typeParameters?.length || 0),
    parameters, constraints, access:/\b(public|private|protected|internal)\b/.exec(header)?.[1],
    byRefParameters:!!method && !!match && /\b(?:ref|out|in)\b/.test(header.slice(match.index + match[0].length).split(')')[0]),
    virtualDispatch:!!method && !!match && /\b(?:abstract|virtual|override)\b/.test(header.slice(0, match.index)),
    abstractMethod:!!method && !!match && /\babstract\b/.test(header.slice(0, match.index)),
    isPartial:/\bpartial\s+(?:class|struct|interface|record)\b/.test(header),
    isStaticClass: /\bstatic\s+(?:partial\s+)?class\s/.test(header) };
}

// Only directives in the declaration's lexical namespace scopes are visible.
export function scopedUsings(text, offset, masked = declarationText(text)) {
  const frames = [], directives = [];
  let fileNamespace = '';
  const scope = () => [fileNamespace, ...frames.filter(Boolean).map(f => f.name)].filter(Boolean).join('.');
  const tokens = /\bnamespace\s+([\w.]+)\s*([;{])|\b(global\s+)?using\s+(static\s+)?(?:global::)?([\w.]+)\s*;|[{}]/g;
  let m;
  while ((m = tokens.exec(masked)) && m.index < offset) {
    if (m[1]) {
      if (m[2] === ';') fileNamespace = m[1];
      else frames.push({name:m[1], id:m.index});
    } else if (m[5]) {
      directives.push({ namespace: scope(), name: m[5], global: !!m[3], static: !!m[4],
        frames:frames.filter(Boolean).map(f => f.id) });
    } else if (m[0] === '{') frames.push(null);
    else frames.pop();
  }
  const namespace = scope();
  return { namespace, directives: directives.filter(d => d.global ||
    (!d.namespace || namespace === d.namespace || namespace.startsWith(d.namespace + '.')) &&
    d.frames.every((id, i) => frames.filter(Boolean)[i]?.id === id)) };
}
