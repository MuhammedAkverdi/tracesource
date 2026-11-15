// Source component name candidates only. Callers retain project, inheritance,
// activation, abstract/NonViewComponent and ambiguity guards independently.
export function createComponentTypeLookup(types) {
  const effectiveNames = new Map(), rawNames = new Map();
  for (const [order, type] of types.entries()) {
    if (type.metadataOnly) continue;
    const attribute = type.attributes.find(a => a.name === 'ViewComponent' && (a.value || a.named?.Name));
    const raw = attribute ? attribute.value || attribute.named?.Name : type.name.endsWith('ViewComponent') ? type.name.slice(0, -13) : type.name;
    const effective = raw.replace(/^.*\./, ''), row = { type, order };
    for (const [index, name] of [[effectiveNames, effective], [rawNames, raw]]) {
      if (!index.has(name)) index.set(name, []);
      index.get(name).push(row);
    }
  }
  return (effective, raw) => {
    const matches = effectiveNames.get(effective) || [];
    if (raw === undefined) return matches.map(row => row.type);
    const rows = new Map(matches.map(row => [row.order, row]));
    for (const row of rawNames.get(raw) || []) rows.set(row.order, row);
    return [...rows.values()].sort((a, b) => a.order - b.order).map(row => row.type);
  };
}
