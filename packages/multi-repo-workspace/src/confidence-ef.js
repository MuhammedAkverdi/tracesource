import { createIndexLinks, hasIndexLinks, setIndexParent, indexLinkParent, indexContext, setIndexContext, copyIndexLink } from './confidence-index-provenance.js';
// Join the immutable EF snapshot to exact source method identities. Never rank
// overloads by name, discard uncertain effects, or promote one effect of a method.
export function createEfDatabaseMapper(catalog, efModel, { link, missing }) {
  const normalize = value => (value || '').replace(/^global::/, '');
  const certified = links => links.length > 0 && links.every(l => l.confidence >= .9 && l.reasons.includes('EF_STATIC_DATA_PATH_RESOLVED'));
  function methodFor(target) {
    const matches = (efModel?.methods || []).filter(m => m.file === target.type.file && m.column === target.method.column &&
      m.type === target.type.qualifiedName && m.method === target.method.name &&
      m.parameterTypes.length === target.method.parameterTypes.length &&
      m.parameterTypes.every((p, i) => normalize(p) === normalize(target.method.parameterTypes[i])));
    return matches.length === 1 ? matches[0] : null;
  }
  return { certified, append(target, syntax, caller = null) {
    if (!efModel) return { links: syntax, resolved: false };
    const method = methodFor(target);
    if (!method) return { resolved: false, links: syntax.map(l => copyIndexLink(l,{ ...l, confidence: Math.min(l.confidence, .65), reasons: [...new Set([...l.reasons, 'EF_METHOD_UNRESOLVED'])] })) };
    const bindings = method.effects.map(effect => ({ effect, mappings: efModel.mappings.filter(m =>
      m.project === effect.project && m.context === effect.context && m.entity === effect.entity && m.table === effect.table && m.schema === effect.schema) }));
    const signature = target.method.semantic?.status === 'RESOLVED';
    const tableName = e => e.schema ? e.schema + '.' + e.table : e.table;
    // A one-argument ToTable declaration leaves the schema to the model; it
    // does not contradict a semantically bound HasDefaultSchema declaration.
    const agrees = (source, effect) => source.symbol === tableName(effect) || source.symbol === effect.table;
    const syntaxTables = syntax.filter(l => l.kind === 'TABLE' && l.symbol);
    const conflict = syntaxTables.some(l => !method.effects.some(e => agrees(l, e)));
    const resolved = signature && method.status === 'RESOLVED' && bindings.length > 0 && !conflict && bindings.every(({effect, mappings}) =>
      effect.status === 'RESOLVED' && effect.confidence >= .9 && effect.table && mappings.length === 1 && mappings[0].status === 'RESOLVED' && mappings[0].confidence >= .9);
    const methodReasons = [...method.reasons, ...(!signature ? ['EF_METHOD_SEMANTICS_UNAVAILABLE'] : []),
      ...(conflict ? ['SOURCE_EF_MAPPING_CONFLICT'] : []), resolved ? 'EF_STATIC_DATA_PATH_RESOLVED' : 'EF_METHOD_EFFECTS_UNVERIFIED'];
    const prefix = syntax.filter(l => l.kind !== 'TABLE' && l.symbol &&
      !(resolved && (l.reasons.includes('CONTEXT_INLINE_ENTITY_MAPPING_CANDIDATE') || l.reasons.includes('DATA_ANNOTATION_TABLE_CANDIDATE')))).map(l => copyIndexLink(l,{ ...l,
      confidence: resolved ? l.confidence : Math.min(l.confidence, conflict ? .45 : .65), reasons: [...new Set([...l.reasons, ...methodReasons])] }));
    const output = createIndexLinks(hasIndexLinks(syntax));
    output.push(...prefix);
    for (const { effect, mappings } of bindings) {
      const indexSource = syntaxTables.find(l => agrees(l,effect) && indexContext(l) === effect.context);
      setIndexParent(output, indexSource ? indexLinkParent(indexSource) : caller);
      const reasons = [...new Set(['EF_MODEL_CRUD_EFFECT', ...effect.reasons, ...mappings.flatMap(m => m.reasons), ...methodReasons])];
      const context = efModel.contexts.find(c => c.project === effect.project && c.name === effect.context);
      for (const mapping of mappings) {
        const configs = catalog.types.flatMap(type => type.methods.filter(m => ['Configure', 'OnModelCreating'].includes(m.name) &&
          m.calls.some(c => c.name === 'ToTable' && mapping.evidence.some(e => e.file === type.file && e.line === c.line))).map(method => ({ type, method })));
        for (const config of configs) if (!output.some(l => l.kind === 'ENTITY_CONFIG' && l.file === config.type.file && l.line === config.method.line)) {
          output.push(link('ENTITY_CONFIG', config.type.file, config.method.line, config.type.name + '.' + config.method.signature,
            resolved && configs.length === 1 ? .94 : .65, reasons));
        }
      }
      for (const set of context?.dbSets.filter(s => s.entity === effect.entity) || []) {
        const evidence = set.evidence;
        if (evidence && !output.some(l => l.kind === 'DBSET' && l.file === evidence.file && l.line === evidence.line)) {
          output.push(link('DBSET', evidence.file, evidence.line, effect.context.split('.').at(-1) + '.' + set.property + ': DbSet<' + effect.entity + '>', resolved ? .94 : .65, reasons));
        }
      }
      if (!effect.table) { output.push({ ...missing('TABLE', 'EF_TABLE_UNRESOLVED'), op: effect.op }); continue; }
      const source = syntaxTables.find(l => agrees(l, effect));
      const evidence = source || mappings[0]?.evidence.at(-1) || effect.evidence[0];
      const tableStart = output.length;
      output.push(link('TABLE', evidence?.file ?? null, evidence?.line ?? null, tableName(effect),
        resolved ? Math.min(effect.confidence, mappings[0].confidence) : Math.min(conflict ? .45 : .65, effect.confidence), reasons,
        { op: effect.op, entity: effect.entity, context: effect.context, schema: effect.schema }));
      if (hasIndexLinks(output)) for (const l of output.slice(tableStart)) setIndexContext(l, effect.context);
    }
    // A contradictory source candidate remains visible; neither side wins.
    if (conflict) output.push(...syntaxTables.filter(l => !method.effects.some(e => agrees(l, e))).map(l => ({ ...l,
      confidence: Math.min(.45, l.confidence), reasons: [...new Set([...l.reasons, 'SOURCE_EF_MAPPING_CONFLICT'])] })));
    if (!bindings.length || !resolved && method.reasons.length) output.push({ ...missing('UNRESOLVED', 'EF_METHOD_EFFECTS_UNVERIFIED'),
      file: target.type.file, line: target.method.line, symbol: target.type.name + '.' + target.method.signature, segment: 'DATA',
      confidence: .45, reasons: [...new Set(['EF_METHOD_EFFECTS_UNVERIFIED', ...method.reasons])] });
    return { links: output, resolved };
  } };
}
