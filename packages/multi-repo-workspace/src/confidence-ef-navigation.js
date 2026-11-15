import { knownEfPath } from './known-api-model.js';

// Effect closure applies after both the semantic EF model and the source API
// recipe. A resolved root table never proves the absence of navigation reads.
export function efNavigationEffects(target, databases, snapshot, environment) {
  const { resolve, hierarchy, catalog, efModel } = environment;
  const effects = [], included = new Map();
  let unverified = false;
  const norm = s => (s || '').replace(/^this\./, '').replace(/\s+/g, '');
  const factsFor = call => snapshot.calls.find(f => f.file === target.type.file && f.line === call.line &&
    f.column === call.column && f.spanLength === call.spanLength);
  const scalar = /^(?:(?:System\.)?(?:Boolean|Byte|SByte|Int16|UInt16|Int32|UInt32|Int64|UInt64|Single|Double|Decimal|Char|String|Guid|DateTime|DateTimeOffset|TimeSpan)|bool|byte|sbyte|short|ushort|int|uint|long|ulong|float|double|decimal|char|string)$/;
  const properties = type => hierarchy(type).flatMap(t => (t.properties || []).map(property => ({ owner: t, property })));
  function member(type, name) {
    const found = properties(type).filter(p => p.property.name === name);
    if (found.length !== 1) return null;
    const { owner, property } = found[0], raw = property.type.replace(/^global::/, '').replace(/\?$/, '');
    if (!snapshot.entityAutoProperties?.some(p => p.file === owner.file && p.type === owner.name && p.name === name && !p.notMapped)) return null;
    if (snapshot.efIgnoredProperties?.some(p => resolve(p.entity, owner).includes(owner) && p.property === name)) return null;
    if (scalar.test(raw)) return { scalar: true };
    const collection = /^(?:(?:System\.Collections\.Generic\.)?(?:List|IList|ICollection|IEnumerable|IReadOnlyList|IReadOnlyCollection|HashSet)<(.+)>|(.+)\[\])$/.exec(raw);
    const element = collection ? collection[1] || collection[2] : raw;
    // A source collection/lookalike is not an EF navigation contract.
    if (collection && catalog.types.some(t => t.name === raw.split('<')[0].split('.').at(-1))) return null;
    const matches = resolve(element, owner);
    if (matches.length !== 1 || matches[0].kind !== 'ClassDeclaration') return null;
    return { type: matches[0], collection: Boolean(collection) };
  }
  function read(db, entity) {
    const mappings = (efModel?.mappings || []).filter(m => m.context === db.context.qualifiedName &&
      m.entity === entity.qualifiedName && environment.project(m.project) === environment.project(db.context.file));
    const verified = mappings.length === 1 && mappings[0].status === 'RESOLVED' && mappings[0].confidence >= .9 && mappings[0].table;
    const sets = hierarchy(db.context).flatMap(owner => (owner.properties || []).flatMap(property => {
      const raw = /^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity)\.)?DbSet<(.+)>$/.exec(property.type.replace(/^global::/, ''));
      return raw && resolve(raw[1], owner).includes(entity) ? [{ ...db, owner, property, entity: raw[1], setCall: false, viaSet: false, cachedField: false }] : [];
    }));
    // Set<T> + explicit model enrollment may prove an entity without a DbSet.
    const candidates = sets.length ? sets : [{ ...db, entity: entity.qualifiedName, setCall: true,
      property: { name: 'Set<' + entity.qualifiedName + '>()', type: 'DbSet<' + entity.qualifiedName + '>' } }];
    const source = !verified && candidates.length === 1 && knownEfPath(target, candidates, snapshot, { ...environment, tableOnly: true });
    const evidence = verified && mappings[0].evidence?.at(-1);
    const mapping = verified ? { file: evidence?.file, line: evidence?.line,
      table: mappings[0].schema ? mappings[0].schema + '.' + mappings[0].table : mappings[0].table,
      confidence: mappings[0].confidence } : source?.mapping;
    if (!mapping) { unverified = true; return; }
    // Loaded/blocked EF metadata forbids a high source-recipe fallback. Keep a
    // literal source table candidate visible at low confidence in that case.
    const blocked = !verified && (environment.mappingBlocked || mappings.length > 0);
    if (blocked) unverified = true;
    if (!effects.some(e => e.entity === entity.qualifiedName && e.context === db.context.qualifiedName))
      effects.push({ ...mapping, confidence: blocked ? Math.min(mapping.confidence, .65) : mapping.confidence,
        entity: entity.qualifiedName, context: db.context.qualifiedName, op: 'READ' });
  }
  function walk(db, from, path, requireNavigation = false) {
    let current = from, traversed = false, collection = false;
    for (const name of path.split('.')) {
      if (collection) { unverified = true; return null; }
      const next = member(current, name);
      if (!next) { unverified = true; return null; }
      if (next.scalar) {
        if (requireNavigation) unverified = true;
        return null;
      }
      traversed = true;
      current = next.type; collection = next.collection;
      read(db, current);
    }
    if (requireNavigation && !traversed) unverified = true;
    return current;
  }
  const calls = [...target.method.calls].sort((a, b) => a.line - b.line || a.column - b.column || a.spanLength - b.spanLength);
  for (const call of calls) {
    if (!/^(?:Include|ThenInclude|Select|SelectMany|Where|OrderBy|OrderByDescending|ThenBy|ThenByDescending|ProjectTo)$/.test(call.name) || call.semantic?.target?.file) continue;
    const roots = databases.filter(db => {
      const root = norm(db.cachedField ? db.access.receiver : db.setCall ? db.access.expression : db.access.receiver + '.' + db.property.name);
      return root && (norm(call.queryRoot) === root || norm(call.receiver) === root || norm(call.receiver).startsWith(root + '.'));
    });
    if (!roots.length) {
      if (databases.length && /^(?:Include|ThenInclude)$/.test(call.name)) unverified = true;
      continue;
    }
    if (roots.length !== 1) { unverified = true; continue; }
    const db = roots[0], entities = resolve(db.entity, db.owner);
    if (entities.length !== 1) { unverified = true; continue; }
    const entity = entities[0], facts = factsFor(call)?.queryMembers;
    // Shape-changing or source-defined predecessors cannot transfer the root
    // entity's member identities to a subsequent selector.
    const predecessors = calls.filter(c => c !== call && c.expression && norm(call.receiver).includes(norm(c.expression)));
    if (predecessors.some(c => /^(?:Select|SelectMany|ProjectTo|Cast|OfType)$/.test(c.name) || c.semantic?.target?.file)) {
      unverified = true;
      continue;
    }
    if (/^(?:Include|ThenInclude)$/.test(call.name)) {
      const from = call.name === 'Include' ? entity : included.get(norm(call.receiver));
      if (!from || !facts?.direct || call.argumentCount !== 1) { unverified = true; continue; }
      const end = walk(db, from, facts.direct, true);
      if (end) included.set(norm(call.expression), end);
    } else if (call.name === 'ProjectTo') {
      const destinations = resolve(call.genericArguments?.[0], target.type);
      if (destinations.length !== 1) { unverified = true; continue; }
      // Nested convention mappings and profile member expressions need their
      // own mapping proof. Keep those reads visible and fail closed on custom
      // member configuration rather than invent an ignored DTO dependency.
      const witness = catalog.singleServiceRegistrations?.find(r => r.sourceMapperR52)?.sourceMapperR52;
      const profileFiles = catalog.types.filter(t => witness?.profiles.includes(t.qualifiedName)).map(t => t.file);
      const customPaths = snapshot.calls.filter(f => profileFiles.includes(f.file)).flatMap(f => f.queryMembers?.paths || [])
        .filter(path => member(entity, path.split('.')[0])?.type);
      const custom = customPaths.length > 0;
      for (const path of customPaths) walk(db, entity, path);
      if (custom) unverified = true;
      const seen = new Set();
      function projectionMembers(from, to) {
        const key = from.qualifiedName + ':' + to.qualifiedName;
        if (seen.has(key)) return;
        seen.add(key);
        for (const { property } of properties(to)) {
          const source = member(from, property.name);
          if (source?.type) {
            if (!witness) unverified = true;
            read(db, source.type);
            // A custom ForMember can override/ignore a convention member.
            if (profileFiles.some(file => catalog.types.some(t => t.file === file && t.methods.some(m => m.calls.some(c => c.name === 'ForMember'))))) unverified = true;
            const destination = member(to, property.name);
            if (!destination?.type) { unverified = true; continue; }
            if (destination.type !== source.type) {
              if (!witness?.pairs.some(([a, b]) => a === source.type.qualifiedName && b === destination.type.qualifiedName)) unverified = true;
              else projectionMembers(source.type, destination.type);
            }
          } else if (!source && properties(from).some(({ property: p }) => property.name.startsWith(p.name) && member(from, p.name)?.type)) {
            // Flattened convention names require another mapping witness.
            unverified = true;
          }
        }
      }
      projectionMembers(entity, destinations[0]);
    } else if (facts?.lambda) {
      // Prefixes are already present in longer paths. Traversing each complete
      // chain records every entity once, including collection Count access.
      const paths = facts.paths.filter(p => !facts.paths.some(other => other.startsWith(p + '.')));
      for (const path of paths) {
        const parts = path.split('.');
        let current = entity, collection = false;
        for (let i = 0; i < parts.length; i++) {
          if (collection) {
            if (!(i === parts.length - 1 && ['Count', 'Length'].includes(parts[i]))) unverified = true;
            break;
          }
          const next = member(current, parts[i]);
          if (!next) {
            unverified = true;
            break;
          }
          if (next.scalar) break;
          current = next.type; collection = next.collection; read(db, current);
          if (facts.opaque) unverified = true;
        }
      }
    } else if (/^(?:Select|SelectMany)$/.test(call.name)) {
      unverified = true;
    }
  }
  return { effects, unverified };
}
