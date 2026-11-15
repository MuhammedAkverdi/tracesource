// Current-runtime authority belongs to the host. This is only a bounded static
// retrieval index, reconstructed from the pinned source, never from a trace ID.
import { readFileSync } from 'node:fs';
import { analyzeJavaScriptHttpEvidence } from '../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { buildNetworkCausalityIndex } from '../../packages/multi-repo-workspace/src/network-causality-index.js';
import { assertLocalWorktreeSnapshot, resolveLocalSource } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { canonicalJson, sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';

export const BACKEND_INTERACTION_PATH = '/__trace/backend-interaction';
export const BACKEND_INTERACTION_SCHEMA = 'trace.pilot.backend-interaction/1';
export const BACKEND_INTERACTION_MAX_BYTES = 1024 * 1024;
const query = /^\/__trace\/backend-interaction\?callsiteId=([a-f0-9]{64})$/u;
export const parseBackendInteractionQuery = url => typeof url === 'string' ? query.exec(url)?.[1] ?? null : null;

// The equivalence seam: tests and benchmarks run the frozen reference analyzers
// (the pre-optimization "old path") against the production analyzers ("new path")
// and require byte-identical indexes and identical failures. Production callers
// always take the default.
export const DEFAULT_BACKEND_IMPL = Object.freeze({
  analyzeJavaScriptHttpEvidence,
  buildNetworkCausalityIndex
});

export function buildBackendInteractionIndex(evidence, config, snapshot) {
  return buildBackendInteractionIndexWith(DEFAULT_BACKEND_IMPL, evidence, config, snapshot);
}

export function buildBackendInteractionIndexWith(impl, evidence, config, snapshot) {
  assertLocalWorktreeSnapshot(config, snapshot);
  if (evidence.workspace.authority.snapshotSha256 !== snapshot.snapshotSha256) throw new Error('BACKEND_SNAPSHOT_MISMATCH');
  const rebuilt = [], sites = [];
  for (const repository of config.repositories) {
    const baseline = snapshot.repositories.find(item => item.repositoryId === repository.repoId);
    const sources = new Map(baseline.files.filter(item => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(item.relativePath)).map(item => {
      const bytes = readFileSync(resolveLocalSource(repository.root, item.relativePath));
      if (bytes.length !== item.size || sha256(bytes) !== item.contentSha256) throw new Error('BACKEND_SOURCE_CHANGED');
      return [item.relativePath, bytes];
    }));
    if (!sources.size) continue;
    rebuilt.push(...impl.analyzeJavaScriptHttpEvidence({ repoId: repository.repoId, commitHash: null, sourceFiles: sources, localSnapshot: snapshot }).evidence);
    const network = impl.buildNetworkCausalityIndex({ repoId: repository.repoId, sources, localSnapshot: snapshot });
    if (network.state !== 'COMPLETE') throw new Error('BACKEND_CALLSITE_SET_REQUIRED');
    sites.push(...network.callsites.filter(item => item.support === 'SUPPORTED'));
  }
  const byCallsite = new Map();
  for (const site of sites) {
    const candidates = [];
    for (const consumer of evidence.workspace.httpConsumers ?? []) {
      const anchor = consumer.sourceAnchor;
      if (consumer.repoId !== site.repoId || anchor?.file !== site.file || anchor.sourceSha256 !== site.fileSha256 ||
          anchor.line !== site.breakAt.line || anchor.column !== site.breakAt.column || consumer.httpMethod !== site.method || consumer.path !== site.path) continue;
      // A repaired outer hash/receipt cannot manufacture an original HTTP claim.
      const originals = rebuilt.filter(item => item.evidenceKey === consumer.evidenceKey);
      if (originals.length !== 1 || canonicalJson(originals[0]) !== canonicalJson(consumer)) throw new Error('BACKEND_HTTP_SOURCE_FORGERY');
      const tails = new Map();
      for (const graph of evidence.bridge.interactionGraphs ?? []) {
        if (graph.nodes[2]?.evidenceKey !== consumer.evidenceKey) continue;
        const http = graph.nodes[2];
        if (http.repoId !== consumer.repoId || http.method !== consumer.httpMethod || http.pathname !== consumer.path ||
            canonicalJson(http.sourceAnchor) !== canonicalJson(anchor)) throw new Error('BACKEND_GRAPH_SOURCE_FORGERY');
        // UI evidence is not part of a current backend result. Identical tails
        // for several static UI locators are one static consumer, not executions.
        const tail = { level: graph.level, stopReason: graph.stopReason, nodes: graph.nodes.slice(2), edges: graph.edges.slice(2), commitLabel: graph.commitLabel };
        tails.set(canonicalJson(tail), tail);
      }
      for (const graph of tails.values()) candidates.push({ consumer: { repoId: consumer.repoId, evidenceKey: consumer.evidenceKey,
        sourceAnchor: anchor, httpMethod: consumer.httpMethod, path: consumer.path }, graph });
    }
    if (byCallsite.has(site.callsiteId)) throw new Error('BACKEND_CALLSITE_AMBIGUOUS');
    byCallsite.set(site.callsiteId, { count: candidates.length, candidates: candidates.slice(0, 2) });
  }
  return { snapshotSha256: snapshot.snapshotSha256, byCallsite };
}

export function backendInteractionResponse(index, callsiteId) {
  const entry = index.byCallsite.get(callsiteId);
  return JSON.stringify({ schemaVersion: BACKEND_INTERACTION_SCHEMA, snapshotSha256: index.snapshotSha256, callsiteId,
    matchCount: entry?.count ?? 0, candidates: entry?.candidates ?? [] });
}
