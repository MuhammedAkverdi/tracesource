// D-008: recompute the complete conservative template set from pinned local bytes.
// No analyzer candidates, classes, spans, IDs, counts or decisions are inputs.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolveLocalSource } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTemplateOriginServedIndex, templateOriginsResponse } from './pilot-interaction-index.mjs';

export const UI_SOURCE_VERIFIER_PATH = '/__trace/ui-source-verifier';
export function recomputeUiSourceSet(config, manifest, read = (root, path) => readFileSync(resolveLocalSource(root, path))) {
  const fail = () => { throw Object.assign(new Error('UI_SOURCE_VERIFIER_UNAVAILABLE'), { code: 'UI_SOURCE_VERIFIER_UNAVAILABLE' }); };
  if (manifest?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !/^[a-f0-9]{64}$/u.test(manifest.snapshotSha256 || '')) fail();
  const roots = new Map(config.repositories.map(r => [r.repoId, r.root]));
  const pinnedBytes = new Map();
  let total = 0;
  const indexes = manifest.repositories.map(repository => {
    if (!roots.has(repository.repositoryId)) fail();
    const sources = new Map();
    for (const file of repository.files) {
      // Full manifest closure: project imports/build inputs and other files may
      // affect Razor semantics even when they do not contain markup candidates.
      total += file.size;
      if (total > 64 * 1024 * 1024 || file.size > 8 * 1024 * 1024) fail();
      const bytes = read(roots.get(repository.repositoryId), file.relativePath);
      if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.contentSha256) fail();
      sources.set(file.relativePath, bytes);
      pinnedBytes.set(repository.repositoryId + '\0' + file.relativePath, bytes);
    }
    return buildTemplateOriginIndex({ repoId: repository.repositoryId, sources, localSnapshot: manifest });
  });
  const projection = buildTemplateOriginServedIndex({ workspace: { authority: manifest, templateOriginIndex: mergeTemplateOriginIndexes(indexes) } },
    (repoId, path) => pinnedBytes.get(repoId + '\0' + path), manifest);
  return templateOriginsResponse(projection);
}
