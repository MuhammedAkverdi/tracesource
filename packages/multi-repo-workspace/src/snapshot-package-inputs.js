// Portable A8 binding for offline package metadata. Physical cache paths never
// enter the manifest; only closure identities and pinned virtual byte keys do.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { buildPackageClosure } from '../../csharp-dotnet-adapter/src/package-closure.js';
import { canonicalJson, sha256 } from './canonical.js';

export const PACKAGE_METADATA_PREFIX = '@nuget:';
const virtualPath = ref => `${PACKAGE_METADATA_PREFIX}${sha256(`${ref.package}\0${ref.asset}`)}/${posix.basename(ref.asset)}`;

export function snapshotPackageInputs(root, projects) {
  if (!projects.size) return { closureSha256: null, authority: null, sources: new Map() };
  const closure = buildPackageClosure(root, projects), sources = new Map();
  const authority = { schemaVersion: 'trace.a3.package-metadata/1', closureSha256: closure.sha256,
    projects: closure.plans.map(plan => {
      const verified = plan.status === 'VERIFIED' && plan.metadataStatus === 'VERIFIED' && plan.generationStatus === 'VERIFIED' && plan.globalUsings?.status === 'VERIFIED' &&
        plan.globalUsings.targets.length === 1 && [null, 65001].includes(plan.globalUsings.targets[0].parseOptions.codePage ?? null);
      const references = verified ? [...(plan.references || []).filter(ref => ref.package), ...(plan.metadataReferences || [])] : [];
      const binaries = [...new Map(references.map(ref => [virtualPath(ref), ref])).values()].map(ref => {
        const path = virtualPath(ref), bytes = readFileSync(ref.path);
        if (sha256(bytes) !== ref.sha256) throw new Error('SOURCE_CHANGED_AFTER_SNAPSHOT');
        sources.set(path, bytes);
        return { path, package: ref.package, asset: ref.asset, sha256: ref.sha256,
          compile: plan.references.some(compile => compile.package === ref.package && compile.asset === ref.asset) };
      });
      return { project: plan.project, projectSha256: sha256(projects.get(plan.project)), verified,
        generationStatus: plan.generationStatus ?? 'UNVERIFIED',
        generationReason: plan.generationReason ?? null, generationFailureCode: plan.generationFailureCode ?? null,
        assemblyName: plan.assemblyName ?? null, assetsSha256: plan.assetsSha256 ?? null, binaries };
    }) };
  return { closureSha256: closure.sha256, authority, sources };
}

export function bindSnapshotPackageInputs(root, repository, projects) {
  const inputs = snapshotPackageInputs(root, projects);
  if (inputs.closureSha256 !== repository.packageClosureSha256 ||
      canonicalJson(inputs.authority) !== canonicalJson(repository.packageTagHelperAuthority ?? null)) {
    throw new Error('SOURCE_CHANGED_AFTER_SNAPSHOT');
  }
  return inputs.sources;
}
