// A compiler error is not deterministic semantic evidence. This deliberately
// barrier covers the owning compilation and its reachable source compilations,
// independently for analyzer and verifier. Unrelated compilation errors are local.
const proofs = new WeakMap();
export async function semanticClosureDecision(worker, files, plan) {
  const rejected = reasonCode => ({ proven: false, reasonCode });
  if (plan?.graph.some(project => !project.parseOptions || !Array.isArray(project.parseOptions.preprocessorSymbols) ||
      typeof project.parseOptions.languageVersion !== 'string')) return rejected('CSHARP_SEMANTIC_CLOSURE_UNVERIFIED');
  const sources = plan?.files || files;
  const cacheable = Array.isArray(sources) && Object.isFrozen(sources) && sources.every(Object.isFrozen);
  const identity = plan?.sha256 || 'LEGACY';
  if (cacheable && proofs.get(sources)?.has(identity)) return proofs.get(sources).get(identity);
  let decision = { proven: true, reasonCode: null };
  for (const project of plan ? plan.graph : [null]) {
    const reachable = new Set();
    const visit = id => {
      if (reachable.has(id)) return;
      reachable.add(id);
      const item = plan.graph.find(node => node.project === id);
      if (!item) throw Error('SEMANTIC_PROJECT_GRAPH_UNPROVEN');
      item.projectReferences.forEach(visit);
    };
    if (project) visit(project.project);
    const graph = plan?.graph.filter(item => reachable.has(item.project));
    const paths = new Set(graph?.flatMap(item => item.files));
    const payload = project ? { packageReferences: project.references.map(({ path, sha256 }) => ({ path, sha256 })),
      packageClosureSha256: plan.sha256, packageTargetFramework: plan.tfm,
      projectCompilation: { root: project.project, projects: graph.map(item => ({ ...item,
        references: item.references.map(({ path, sha256 }) => ({ path, sha256 })) })) } } : {};
    const result = await worker.send('reference_model', { files: project ? sources.filter(file => paths.has(file.path)) : sources, ...payload });
    if (!Array.isArray(result?.unsafeDecodingFiles) || result.unsafeDecodingFiles.length) {
      decision = rejected(Array.isArray(result?.unsafeDecodingFiles)
        ? 'CSHARP_SOURCE_DECODING_UNVERIFIED' : 'CSHARP_SEMANTIC_CLOSURE_UNVERIFIED');
      break;
    }
    const diagnostics = result?.sourceErrorDiagnostics;
    if (result?.status !== 'COHERENT' || !diagnostics || typeof diagnostics !== 'object' ||
        Array.isArray(diagnostics) || Object.keys(diagnostics).length !== 0) { decision = rejected('CSHARP_SEMANTIC_CLOSURE_UNVERIFIED'); break; }
  }
  Object.freeze(decision);
  if (cacheable) { if (!proofs.has(sources)) proofs.set(sources, new Map()); proofs.get(sources).set(identity, decision); }
  return decision;
}
