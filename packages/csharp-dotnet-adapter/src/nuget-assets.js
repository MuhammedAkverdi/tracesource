// Bounded offline model of NuGet LibraryIncludeFlagUtils/MSBuildStringUtility
// and Commands.IncludeFlagUtils.FlattenDependencyTypesUnified. Unknown tokens
// stop even though NuGet itself silently ignores them. No restore/network.
export const ALL_ASSETS = 127;
export const COMPILE_ASSET = 2;
export const DEFAULT_PRIVATE_ASSETS = 52; // Build | ContentFiles | Analyzers
const names = { runtime: 1, compile: 2, build: 4, native: 8, contentfiles: 16,
  analyzers: 32, buildtransitive: 68, all: ALL_ASSETS, none: 0 };
export function assetFlags(value, syntax = 'nuspec', fallback = ALL_ASSETS) {
  if (value === undefined || value.trim() === '') return fallback;
  if (!['nuspec', 'project', 'assets'].includes(syntax)) throw Error('NUGET_ASSET_MASK_UNSUPPORTED');
  const tokens = value.split(syntax === 'project' ? ';' : ',').map(token => token.trim().toLowerCase());
  if (tokens.some(token => !Object.hasOwn(names, token))) throw Error('NUGET_ASSET_MASK_UNSUPPORTED');
  return tokens.reduce((flags, token) => flags | names[token], 0);
}
export function assetMask(attributes, syntax = 'nuspec') {
  const include = assetFlags(attributes[syntax === 'nuspec' ? 'include' : 'IncludeAssets'], syntax);
  const exclude = assetFlags(attributes[syntax === 'nuspec' ? 'exclude' : 'ExcludeAssets'], syntax, 0);
  const privateAssets = syntax === 'nuspec' ? 0 : assetFlags(attributes.PrivateAssets, syntax, DEFAULT_PRIVATE_ASSETS);
  return { includeFlags: include & ~exclude, privateFlags: privateAssets };
}
// Each node carries source/archive-authoritative edges. The finite flag lattice
// converges on diamonds; cycles are rejected by the caller's graph authority.
export function flattenAssetFlow(root, nodes) {
  const direct = nodes.get(root)?.dependencies;
  if (!direct) throw Error('NUGET_ASSET_GRAPH_UNSUPPORTED');
  const visiting = new Set(), visited = new Set();
  const visit = id => {
    if (visiting.has(id)) throw Error('NUGET_ASSET_GRAPH_CYCLE');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const edge of nodes.get(id)?.dependencies || []) if (edge.privateFlags !== ALL_ASSETS) visit(edge.id);
    visiting.delete(id); visited.add(id);
  };
  visit(root);
  const result = new Map(), pending = direct.map(edge => [edge.id, edge.includeFlags]);
  for (let index = 0; index < pending.length; index++) {
    const [id, flags] = pending[index], previous = result.get(id);
    if (previous !== undefined && (previous & flags) === flags) continue;
    result.set(id, (previous || 0) | flags);
    const node = nodes.get(id);
    if (!node) { if (flags) throw Error('NUGET_ASSET_GRAPH_UNSUPPORTED'); continue; }
    for (const edge of node.dependencies) {
      if (edge.privateFlags === ALL_ASSETS) continue;
      pending.push([edge.id, flags & edge.includeFlags & ~edge.privateFlags]);
    }
  }
  // Official FlattenDependencyTypes overrides unified flags for root direct
  // dependencies: a transitive route cannot undo a direct ExcludeAssets.
  for (const edge of direct) result.set(edge.id, edge.includeFlags);
  return result;
}
