import { posix } from 'node:path';
import { canonicalJson } from '../canonical-json.js';
import { computeNodeId, computeEdgeId, computeEvidenceId, computeContradictionId } from '../identity.js';
import { validateGraphFact } from '../schema.js';
import { frameworkFamilyMatches } from '../../csharp-dotnet-adapter/src/confidence-di-framework-catalog.js';
import { normalizeServiceKey, readDiActivationProof } from '../../csharp-dotnet-adapter/src/confidence-di-activation.js';

export const DI_PROVIDER_ID = 'native.di';
export const DI_PROVIDER_VERSION = 'trace-di-facts/1';

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}

/** Read-only projection of the existing DI analysis. No source parsing or scoring. */
export function diFacts(snapshot, diAnalysis) {
  const hash = snapshot.snapshotHash;
  const rows = snapshot.files ?? snapshot.sourceFiles ?? [];
  const hashes = rows instanceof Map ? new Map([...rows].map(([f, v]) => [f, typeof v === 'string' ? v : v.sha256])) :
    new Map((Array.isArray(rows) ? rows : Object.entries(rows)).map(r => Array.isArray(r) ? [r[0], typeof r[1] === 'string' ? r[1] : r[1].sha256] : [r.file, r.sha256]));
  const projects = [...hashes.keys()].filter(f => f.endsWith('.csproj')).map(posix.dirname);
  const project = file => projects.filter(p => p === '.' || file?.startsWith(p + '/')).sort((a, b) => b.length - a.length)[0] ?? snapshot.projectIds?.[0] ?? 'di.default';
  const catalog = diAnalysis ?? {};
  const types = catalog.types ?? [];
  const registrations = catalog.registrations ?? [];
  const singles = catalog.singleServiceRegistrations ?? [];
  const singleSet = new Set(singles);
  const shortName = name => {
    const opening = name.indexOf('<'), head = opening < 0 ? name : name.slice(0, opening);
    return head.slice(head.lastIndexOf('.') + 1) + (opening < 0 ? '' : name.slice(opening));
  };
  const indexRows = (rows, nameOf) => {
    const exact = new Map(), short = new Map();
    for (const row of rows) {
      const name = nameOf(row); if (!name) continue;
      for (const [index, key] of [[exact, name], [short, shortName(name)]]) {
        const id = `${project(row.file)}::${key}`;
        if (!index.has(id)) index.set(id, []);
        index.get(id).push(row);
      }
    }
    return (pid, name) => [...new Set([...(exact.get(`${pid}::${name}`) ?? []), ...(short.get(`${pid}::${name}`) ?? [])])];
  };
  const findTypes = indexRows(types, t => t.qualifiedName);
  const findRegistrations = indexRows(registrations, r => r.contract);
  const findSingles = indexRows(singles, r => r.contract);
  const facts = new Map();
  const add = fact => { validateGraphFact(fact); facts.set(canonicalJson(fact), freeze(fact)); return fact; };
  const location = row => hashes.has(row?.file) && Number.isSafeInteger(row.line) && row.line > 0 ?
    { file: row.file, line: row.line, column: 1, sourceSha256: hashes.get(row.file) } : null;
  const node = (kind, pid, identity, row, attributes = {}) => {
    const loc = location(row);
    const canonicalIdentity = `di::${identity}`;
    const n = { id: computeNodeId({ snapshotHash: hash, projectId: pid, kind, canonicalIdentity, location: loc }),
      kind, projectId: pid, canonicalIdentity, location: loc, attributes };
    add({ type: 'NODE', snapshotHash: hash, node: n }); return n;
  };
  const evidence = (kind, subject, scope, data, dependencies = []) => {
    const e = { kind, providerId: DI_PROVIDER_ID, ruleIds: ['DI'], subjectId: subject.id, location: subject.location,
      snapshotHash: hash, scope, facts: data, dependencies, modelVersion: DI_PROVIDER_VERSION, reasonCodes: ['DI_NATIVE_ANALYSIS'] };
    e.id = computeEvidenceId(e); add({ type: 'EVIDENCE', snapshotHash: hash, evidence: e }); return e;
  };
  const edge = (kind, from, to, scope, witnesses, codes = []) => {
    const e = { from: from.id, to: to.id, kind, location: to.location, evidence: witnesses.map(w => w.id),
      contradictions: [], obligations: [], status: codes.length ? 'AMBIGUOUS' : 'SUPPORTED', scope, reasonCodes: codes.length ? codes : ['DI_NATIVE_ANALYSIS'] };
    // Structural edge identities let activation witnesses depend on parameter
    // resolution edges without a recursive hash through their witnesses.
    e.id = computeEdgeId({ snapshotHash: hash, from: e.from, to: e.to, kind, location: e.location, scope });
    add({ type: 'EDGE', snapshotHash: hash, edge: e }); return e;
  };
  const unknown = (subject, scope, code) => {
    add({ type: 'OBLIGATION', snapshotHash: hash, subjectId: subject.id, code, scope });
    const c = { kind: 'UNKNOWN_EFFECT', scope, witnessIds: [subject.id], location: subject.location, reasonCode: code, impact: 'CAP_065' };
    c.id = computeContradictionId({ snapshotHash: hash, ...c }); add({ type: 'CONTRADICTION', snapshotHash: hash, contradiction: c });
  };
  const rootFor = pid => `${pid}::composition`;
  const keyOf = value => typeof value === 'string' && value.startsWith('__DYNAMIC__:') ? null : normalizeServiceKey(value);
  const contractNode = (pid, name) => node('DI_CONTRACT', pid, `${pid}::contract::${name}`, null, { contract: name, locationReason: 'CONTRACT_IDENTITY' });
  const proofs = new Map();
  const ownersByImplementation = new Map();
  const activationDependencies = new Map();
  for (const r of registrations) {
    const pid = project(r.file), root = rootFor(pid), contract = contractNode(pid, r.contract || 'unknown.contract');
    const scope = { projectId: pid, compositionRootId: root, contractId: contract.id,
      serviceKey: keyOf(r.serviceKey) };
    const reg = node('DI_REGISTRATION', pid, `${root}::${r.file}:${r.column ?? r.line ?? 0}::${r.contract}::${r.implementation ?? 'unknown'}`, r,
      { contract: r.contract ?? null, implementation: r.implementation ?? null, registrationKind: r.registrationKind ?? null });
    const history = evidence('DI_HISTORY', reg, scope, {
      order: r.column ?? r.line ?? 0, lifetime: r.lifetime ?? r.registrationKind ?? null, serviceKey: r.serviceKey ?? null,
      operation: r.registrationKind ?? null, conditional: !!r.uncertain, lastRegistrationWins: !!r.lastRegistrationWins,
      selected: singleSet.has(r), factory: !!r.factory, factoryAlias: r.factoryAlias ?? null,
      receiver: r.receiver ?? null, enclosingScope: r.enclosingScope ?? null,
      activationMethod: r.activationMethod ? `${r.activationMethod.file}:${r.activationMethod.column}` : null,
      replacementSourceOnly: !!r.replacementSourceOnly
    });
    const codes = [];
    if (!reg.location) codes.push('DI_SOURCE_PROVENANCE_MISSING');
    if (r.uncertain) codes.push('DI_CONDITIONAL_REGISTRATION');
    if (r.bindingUnverified) codes.push('DI_BINDING_UNVERIFIED');
    if (typeof r.serviceKey === 'string' && r.serviceKey.startsWith('__DYNAMIC__:')) codes.push('DI_KEY_UNVERIFIED');
    if (r.mutationUnverified) codes.push('DI_MUTATION_UNVERIFIED');
    if (r.activationStatus !== 'RESOLVED') codes.push('DI_ACTIVATION_UNVERIFIED');
    const targets = findTypes(pid, r.implementation ?? 'unknown');
    const ctors = targets.length === 1 ? (targets[0].diConstructors ?? []).filter(c => c.public) : [];
    // The legacy aggregate status does not expose the selected constructor.
    // Never invent selection among multiple candidates (even if legacy accepts it).
    if (!r.factory && ctors.length > 1) codes.push('DI_CONSTRUCTOR_SELECTION_UNVERIFIED');
    if (!r.implementation) codes.push('DI_IMPLEMENTATION_UNRESOLVED');
    let activation;
    const impl = node('DI_IMPLEMENTATION', pid, `${pid}::implementation::${r.implementation ?? 'unknown'}::${reg.id}`, targets[0],
      { implementation: r.implementation ?? null, locationReason: targets[0] ? 'SOURCE_TYPE' : 'NO_SOURCE_TYPE' });
    const parameters = r.factory ? (r.factoryDependencies ?? []) : (ctors[0]?.parameters ?? []);
    const parameterFacts = Object.fromEntries(parameters.map((p, i) => [`parameter_${i}`, typeof p === 'string' ? p : p.type ?? null]));
    if (codes.length === 0) activation = evidence('ACTIVATION_PROOF', reg, scope, {
      implementation: r.implementation, constructor: r.factory ? 'BOUNDED_FACTORY_NEW' : ctors.length ? 'UNIQUE_PUBLIC_CONSTRUCTOR' : 'IMPLICIT_DEFAULT',
      parameterResolution: r.activationStatus, parameterCount: r.factory ? (r.factoryDependencies ?? []).length : (ctors[0]?.parameters ?? []).length,
      factoryArgCount: r.factoryArgCount ?? null, ...parameterFacts
    });
    const witnesses = activation ? [history, activation] : [history];
    edge('DI_REGISTERS', reg, contract, scope, witnesses, codes);
    if (singleSet.has(r)) edge('ACTIVATES', contract, impl, scope, witnesses, codes);
    for (const code of codes) unknown(reg, scope, code);
    proofs.set(r, { reg, contract, impl, scope, witnesses, codes });
    const ownerKey = `${pid}::${r.implementation}`;
    if (!ownersByImplementation.has(ownerKey)) ownersByImplementation.set(ownerKey, []);
    ownersByImplementation.get(ownerKey).push([r, proofs.get(r)]);
    if (activation) activationDependencies.set(activation.id, []);
  }
  // Bounded package recipes affect only their declared family; unknown APIs
  // are already escalated by the legacy analyzer to the whole composition root.
  for (const pid of catalog.diUnverifiedProjects ?? []) {
    const root = node('DI_REGISTRATION', pid, `${rootFor(pid)}::unknown`, null, { locationReason: 'OPAQUE_COMPOSITION' });
    unknown(root, { projectId: pid, compositionRootId: rootFor(pid) }, 'DI_UNKNOWN_COMPOSITION_EFFECT');
  }
  for (const call of catalog.diFrameworkRegistrations ?? []) {
    const pid = project(call.file);
    const names = new Set([...registrations.map(r => r.contract), ...types.map(t => t.qualifiedName),
      ...(call.exactFamilies ?? []), ...(call.families ?? []).filter(f => !f.includes('*') && !f.startsWith('$'))]);
    for (const name of names) if (name && ((call.exactFamilies ?? []).includes(name) || (call.families ?? []).some(f => frameworkFamilyMatches(name, f)))) {
      const contract = contractNode(pid, name);
      unknown(contract, { projectId: pid, compositionRootId: rootFor(pid), contractId: contract.id }, 'DI_PACKAGE_RECIPE_UNKNOWN_EFFECT');
    }
  }
  // Project only successful terminal recipes actually visited by the legacy
  // activation traversal. This is not a second DI resolver: missing reads,
  // descriptor ambiguity, keyed inputs and unsupported recipes stay unknown.
  const recipeKinds = new Set(['SOURCE_CONTEXT', 'FRAMEWORK_CONTEXT', 'SOURCE_REFIT', 'FRAMEWORK_PROVIDED']);
  const recipeProof = (read, owner, scope, identity) => {
    if (!read || read.state !== 'RESOLVED' || read.serviceKey !== null) return null;
    const pid = scope.projectId;
    if (read.kind === 'DESCRIPTOR') {
      const selected = findSingles(pid, read.name).filter(r => keyOf(r.serviceKey) === null);
      const proof = selected.length === 1 ? proofs.get(selected[0]) : null;
      return proof && !proof.codes.length ? proof.witnesses : null;
    }
    const rootLocation = { file: read.rootFile, line: read.rootLine };
    const ownerLocation = { file: read.ownerFile, line: read.ownerLine };
    if (!recipeKinds.has(read.kind) || project(read.rootFile) !== pid || !location(rootLocation) || !location(ownerLocation)) return null;
    const targets = findTypes(pid, read.name);
    if (['SOURCE_CONTEXT', 'FRAMEWORK_CONTEXT'].includes(read.kind) &&
        (targets.length !== 1 || (targets[0].diConstructors ?? []).filter(c => c.public).length > 1)) return null;
    const dependencies = [];
    for (const [i, child] of read.children.entries()) {
      const contract = contractNode(pid, child.name);
      // Repeated parameter types are separate consumption occurrences. Their
      // structural edge IDs must not collapse distinct recipe witnesses.
      const consumer = node('SYMBOL', pid, `${identity}::dependency:${i}`,
        { file: child.ownerFile, line: child.ownerLine }, { parameterOrdinal: child.input?.parameterOrdinal ?? null });
      const childScope = { ...scope, contractId: contract.id, consumerSymbolId: consumer.id };
      const witnesses = recipeProof(child, owner, childScope, `${identity}::${i}`);
      if (!witnesses) return null;
      dependencies.push(edge('DI_RESOLVES', consumer, contract, childScope, witnesses).id);
    }
    const root = node('DI_REGISTRATION', pid, `${identity}::recipe-root`, rootLocation, { resolutionKind: read.kind });
    const input = node('DI_IMPLEMENTATION', pid, `${identity}::recipe-input`, ownerLocation, { contract: read.name, resolutionKind: read.kind });
    const history = evidence('DI_HISTORY', root, scope, {
      contract: read.name, resolutionKind: read.kind, consumer: read.ownerType,
      serviceKey: read.serviceKey, parameterOrdinal: read.input?.parameterOrdinal ?? null
    });
    const activation = evidence('ACTIVATION_PROOF', input, scope, {
      contract: read.name, resolutionKind: read.kind, parameterResolution: read.state
    }, dependencies);
    return [history, activation];
  };
  const observedRecipe = (r, owner, scope, matches, identity) => {
    const read = readDiActivationProof(r);
    if (read?.state !== 'RESOLVED' || owner.codes.length || r.activationStatus !== 'RESOLVED' ||
        r.uncertain || r.bindingUnverified || r.mutationUnverified) return null;
    const candidates = read.resolutions.filter(matches);
    return candidates.length === 1 && recipeKinds.has(candidates[0].kind) ?
      recipeProof(candidates[0], owner, scope, identity) : null;
  };
  // Constructor consumption is distinct from single-service reduction.
  // IEnumerable<T> preserves all descriptors and cannot claim a unique receiver.
  for (const type of types) for (const ctor of type.diConstructors ?? []) for (let i = 0; i < (ctor.parameters ?? []).length; i++) {
    const raw = ctor.parameters[i], name = typeof raw === 'string' ? raw : raw.type;
    if (!name) continue;
    const enumerable = /(?:^|\.)IEnumerable<(.+)>$/.exec(name);
    const pid = project(type.file), target = enumerable?.[1] ?? name;
    const candidates = findRegistrations(pid, target);
    const sourceContracts = findTypes(pid, target);
    const contractName = candidates[0]?.contract ?? (sourceContracts.length === 1 ? sourceContracts[0].qualifiedName : target);
    const signature = ctor.parameters.map(p => typeof p === 'string' ? p : p.type).join(',');
    const consumer = node('SYMBOL', pid, `${pid}::consumer::${type.qualifiedName}::.ctor(${signature})::parameter:${i}`, type, { consumer: type.qualifiedName, parameterOrdinal: i });
    const contract = contractNode(pid, contractName);
    const key = keyOf(ctor.declarations?.[i]?.serviceKey);
    const scope = { projectId: pid, compositionRootId: rootFor(pid), contractId: contract.id, serviceKey: key, consumerSymbolId: consumer.id };
    const selected = candidates.filter(r => singleSet.has(r) && keyOf(r.serviceKey) === key);
    const proof = selected.length === 1 ? proofs.get(selected[0]) : null;
    let recipeWitnesses = null;
    // A recipe belongs to an exact activated owner, not every same-name input
    // in the project. Do not use it for IEnumerable or keyed consumers.
    const owners = ownersByImplementation.get(`${pid}::${type.qualifiedName}`) ?? [];
    if (!proof && !enumerable && key === null && !ctor.declarations?.[i]?.keyedUnverified && owners.length === 1) {
      const [r, owner] = owners[0];
      if (!r.factory) recipeWitnesses = observedRecipe(r, owner, scope,
        read => read.ownerType === type.qualifiedName && read.ownerFile === type.file &&
          read.input?.parameterOrdinal === i && read.input?.constructor === signature,
        `${consumer.canonicalIdentity}::${owner.reg.id}`);
    }
    const codes = enumerable && candidates.length > 1 ? ['DI_ENUMERABLE_MULTIPLE_RECEIVERS'] :
      ctor.declarations?.[i]?.keyedUnverified ? ['DI_KEY_UNVERIFIED'] : !proof ? ['DI_RESOLUTION_UNVERIFIED'] : proof.codes;
    const resolutionCodes = recipeWitnesses ? [] : codes;
    const resolution = edge('DI_RESOLVES', consumer, contract, scope, recipeWitnesses ?? proof?.witnesses ?? [], resolutionCodes);
    for (const code of resolutionCodes) unknown(consumer, scope, code);
    for (const [r, owner] of ownersByImplementation.get(`${pid}::${type.qualifiedName}`) ?? []) {
      if (r.factory || r.implementation !== type.qualifiedName || project(r.file) !== pid ||
          r.registrationKind === 'AddHttpClient' && /(?:^|\.)HttpClient$/.test(target)) continue;
      const activation = owner.witnesses.find(w => w.kind === 'ACTIVATION_PROOF');
      if (activation) {
        activationDependencies.get(activation.id).push(resolution.id);
        if (resolutionCodes.length) unknown(owner.reg, owner.scope, 'DI_DEPENDENCY_PROOF_INCOMPLETE');
      }
    }
  }
  // R35 exposes source-bound [FromServices] inputs separately from ctor DI.
  for (const type of types) for (const method of type.methods ?? []) {
    const parameters = method.semantic?.sourceActionServiceParameters ?? [];
    for (const [index, name] of parameters.entries()) {
      const pid = project(type.file), ordinal = method.semantic.sourceActionServiceParameterOrdinals?.[index] ?? index;
      const signature = method.signature ?? `${method.name}(${(method.parameterTypes ?? []).join(',')})`;
      const consumer = node('METHOD', pid, `${pid}::action::${type.qualifiedName}::${signature}::service:${ordinal}`,
        { file: type.file, line: method.line }, { actionSymbol: `${type.name}.${signature}`, actionParameterOrdinal: ordinal });
      const selected = findSingles(pid, name).filter(r => keyOf(r.serviceKey) === null);
      const proof = selected.length === 1 ? proofs.get(selected[0]) : null;
      const contract = proof?.contract ?? contractNode(pid, name);
      const scope = { projectId: pid, compositionRootId: rootFor(pid), contractId: contract.id,
        serviceKey: null, consumerSymbolId: consumer.id };
      const codes = !method.sourceActionServicesProven ? ['DI_ACTION_SERVICE_UNVERIFIED'] :
        proof?.codes ?? ['DI_ACTION_SERVICE_RESOLUTION_UNVERIFIED'];
      edge('DI_RESOLVES', consumer, contract, scope, proof?.witnesses ?? [], codes);
      for (const code of codes) unknown(consumer, scope, code);
    }
  }
  // Factory dependencies are the analyzer's bounded GetRequiredService inputs,
  // not arbitrary calls or the constructor's syntactic parameter list.
  for (const [r, owner] of proofs) if (r.factory) {
    const activation = owner.witnesses.find(w => w.kind === 'ACTIVATION_PROOF');
    if (!activation) continue;
    for (const name of r.factoryDependencies ?? []) {
      const pid = project(r.file);
      const selected = findSingles(pid, name).filter(d => keyOf(d.serviceKey) === null);
      const dependency = selected.length === 1 ? proofs.get(selected[0]) : null;
      const contract = dependency?.contract ?? contractNode(pid, name);
      const scope = { projectId: pid, compositionRootId: rootFor(pid), contractId: contract.id,
        serviceKey: null, consumerSymbolId: owner.impl.id };
      const recipeWitnesses = !dependency ? observedRecipe(r, owner, scope,
        read => read.input?.factoryDependency === name, `${owner.impl.canonicalIdentity}::factory::${name}`) : null;
      const codes = recipeWitnesses ? [] : dependency?.codes ?? ['DI_FACTORY_DEPENDENCY_UNVERIFIED'];
      const resolution = edge('DI_RESOLVES', owner.impl, contract, scope, recipeWitnesses ?? dependency?.witnesses ?? [], codes);
      activationDependencies.get(activation.id).push(resolution.id);
      if (codes.length) unknown(owner.reg, owner.scope, 'DI_DEPENDENCY_PROOF_INCOMPLETE');
    }
  }
  const replacedIds = new Map();
  const output = [...facts.values()].map(f => {
    if (f.type !== 'EVIDENCE' || !activationDependencies.has(f.evidence.id)) return f;
    const e = { ...f.evidence, dependencies: [...new Set(activationDependencies.get(f.evidence.id))].sort() };
    e.id = computeEvidenceId(e); replacedIds.set(f.evidence.id, e.id);
    return { ...f, evidence: e };
  }).map(f => f.type === 'EDGE' ? { ...f, edge: { ...f.edge,
    evidence: f.edge.evidence.map(id => replacedIds.get(id) ?? id) } } : f);
  output.forEach(f => validateGraphFact(f));
  return Object.freeze(output.sort((a, b) => {
    const aa = canonicalJson(a), bb = canonicalJson(b); return aa < bb ? -1 : aa > bb ? 1 : 0;
  }).map(freeze));
}
