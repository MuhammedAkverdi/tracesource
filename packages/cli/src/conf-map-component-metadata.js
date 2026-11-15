import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk } from '../../csharp-dotnet-adapter/src/dotnet-sdk-backend.js';

const key = type => type.file + ':' + type.qualifiedName;
const unknownView = () => ({ unavailable:{ complete:false, calls:[], strings:[] } });
const component = (type, bodies = {}) => ({ ...type, componentIl:bodies,
  methods:type.methods.map(method => ({ ...method, il:bodies[method.name] || null })) });

// R55 is an optional evidence tier. Its metadata inputs, process failures and
// IL bodies never become failures of the existing metadata inventory.
export function inspectComponentMetadata(legacy, binaries, tool, references, run, readCatalog, limits) {
  const fallback = { ...legacy, types:legacy.types.map(t => t.componentCandidate ? component(t) : t) };
  try {
    const extra = readCatalog(tool, { binaries, references, componentInspection:true }, run);
    const additive = new Set(binaries.filter(b => b.expectedName).map(b => b.file));
    const types = new Map(fallback.types.map(t => [key(t), t]));
    for (const type of extra.types) if (type.componentCandidate || additive.has(type.file)) {
      types.set(key(type), type.componentCandidate ? component(type) : type);
    }
    const files = new Set([...types.values()].filter(t => t.componentCandidate || additive.has(t.file)).map(t => t.file));
    const assemblies = new Map(legacy.assemblies.map(a => [a.file, a]));
    for (const a of extra.assemblies) if (files.has(a.file)) {
      assemblies.set(a.file, { ...(assemblies.get(a.file) || a),
        componentViews:(a.componentViews || []).map(v => ({ ...v, bodies:unknownView() })) });
    }
    const unavailable = new Set(extra.failedFiles || []);
    const inputs = binaries.filter(b => files.has(b.file) && !unavailable.has(b.file)).map(b => ({ file:b.file, image:b.image,
      componentTypes:[...types.values()].filter(t => t.file === b.file && t.componentCandidate).map(t => t.qualifiedName),
      viewTypes:(assemblies.get(b.file)?.componentViews || []).map(v => v.type) })).filter(b => b.componentTypes.length);
    if (inputs.length) {
      // Compile separately: a reader build/runtime failure leaves all declarations
      // present with absent (UNKNOWN) bodies. No legacy executable depends on it.
      try {
        const ilTool = compileWithDotnetSdk(fileURLToPath(new URL('../../csharp-dotnet-adapter/src/ConfidenceComponentIl.cs', import.meta.url)));
        const inspected = JSON.parse(run(ilTool.executable, [], { input:JSON.stringify({ binaries:inputs, componentBodies:true }),
          encoding:'utf8', windowsHide:true, ...limits, stdio:['pipe','pipe','pipe'] }));
        if (!Array.isArray(inspected.files)) throw new Error('COMPILED_COMPONENT_IL_UNAVAILABLE');
        for (const file of inspected.files) {
          if (!Array.isArray(file.types)) continue;
          const bodies = new Map(file.types.map(t => [t.name, t.methods]));
          for (const [id, type] of types) if (type.file === file.file && type.componentCandidate) types.set(id, component(type, bodies.get(type.qualifiedName) || {}));
          const assembly = assemblies.get(file.file);
          if (assembly) assemblies.set(file.file, { ...assembly, componentViews:(assembly.componentViews || []).map(v => {
            const body = bodies.get(v.type);
            return { ...v, bodies:body && Object.keys(body).length ? body : unknownView() };
          }) });
        }
      } catch { /* Optional bodies remain UNKNOWN; the legacy catalog survives. */ }
    }
    return { ...legacy, types:[...types.values()], assemblies:[...assemblies.values()],
      // Only additive files may be rejected here. A semantic-only inspection
      // failure must neither remove a legacy semantic reference nor stop a project.
      rejectedFiles:[...new Set([...(legacy.rejectedFiles || []), ...(extra.rejectedFiles || []).filter(f => additive.has(f)),
        ...(extra.failedFiles || []).filter(f => additive.has(f))])],
      warnings:[...legacy.warnings, ...extra.warnings.filter(w => additive.has(w.file))] };
  } catch { return fallback; }
}
