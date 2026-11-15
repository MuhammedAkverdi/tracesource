const unique = values => [...new Set(values)];
const esc = value => value.replace(/[.*+?^${}()|[]\]/g, '\\$&');

export function extractEnvironmentSpans(markup, parsed, prefix = '') {
  const envTag = ((prefix || '').toLowerCase() + 'environment');
  const parseNames = v => v ? unique(v.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)).sort() : [];
  const classify = (e, start, end, nested) => {
    const dynamic = e.dynamicTag || e.attributes.some(a => a.dynamic || a.value?.includes('@'));
    const hasInc = e.attributes.some(a => a.name === 'include' || a.name === 'names');
    const hasExc = e.attributes.some(a => a.name === 'exclude');
    if (nested || e.inLoop || dynamic || (hasInc && hasExc) || (!hasInc && !hasExc)) return { start, end, kind: 'other', names: [] };
    if (hasInc) {
      const names = unique(e.attributes.filter(a => a.name === 'include' || a.name === 'names').flatMap(a => parseNames(a.value))).sort();
      return names.length ? { start, end, kind: 'include', names } : { start, end, kind: 'other', names: [] };
    }
    const names = unique(e.attributes.filter(a => a.name === 'exclude').flatMap(a => parseNames(a.value))).sort();
    return names.length ? { start, end, kind: 'exclude', names } : { start, end, kind: 'other', names: [] };
  };
  const events = [];
  for (const e of parsed.elements) {
    if (!e.optOut && e.tagLower === envTag) events.push({ open: true, offset: e.offset, tagEnd: e.tagEnd, element: e, selfClosing: e.selfClosing });
  }
  const closeRe = new RegExp('<\\/' + esc(envTag) + '\\s*>', 'giu');
  for (const m of markup.matchAll(closeRe)) {
    if (!parsed.rawRegions.some(([a, b]) => m.index >= a && m.index < b)) events.push({ open: false, offset: m.index });
  }
  events.sort((a, b) => a.offset - b.offset);
  const stack = [], spans = [];
  for (const ev of events) {
    if (ev.open) {
      if (!ev.selfClosing) stack.push({ element: ev.element, start: ev.tagEnd, depth: stack.length });
    } else if (stack.length) {
      const top = stack.pop();
      spans.push(classify(top.element, top.start, ev.offset, top.depth > 0));
    }
  }
  for (const top of stack) spans.push({ start: top.start, end: markup.length, kind: 'other', names: [] });
  return spans;
}

export function environmentConditionAt(view, start) {
  const envs = (view.environments || []).filter(env => start >= env.start && start <= env.end);
  if (!envs.length) return { conditional: false, kind: 'none', names: [] };
  if (envs.length > 1) return { conditional: true, kind: 'other', names: [] };
  return { conditional: true, kind: envs[0].kind, names: envs[0].names };
}

export function isEnvironmentConditional(occurrences) {
  if (!occurrences?.length) return false;
  if (occurrences.some(o => !o.conditional)) return false;
  if (occurrences.some(o => o.kind !== 'include' && o.kind !== 'exclude')) return true;
  const incBranches = occurrences.filter(o => o.kind === 'include');
  const excBranches = occurrences.filter(o => o.kind === 'exclude');
  // Preserve cov2int's supported deployment pair and cov4's arbitrary
  // include/exclude complements through the same occurrence check.
  if (!excBranches.length) return !['development', 'production'].every(name => incBranches.some(branch => branch.names.includes(name)));
  if (!incBranches.length || excBranches.length !== 1) return true;
  const allInc = incBranches.flatMap(o => o.names);
  const included = new Set(allInc);
  if (!included.size || allInc.length !== included.size || excBranches[0].names.length !== included.size) return true;
  return !excBranches[0].names.every(n => included.has(n));
}
