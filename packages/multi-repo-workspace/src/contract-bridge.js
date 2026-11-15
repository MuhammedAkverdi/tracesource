import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { parseOpenApiContract } from '../../cross-language-contracts/src/openapi-parser.js';
import { canonicalJson, deepFreeze, safeRelativePath, scanPortableEvidence, sha256, HEX_64 } from './canonical.js';
import { proveRepositoryAuthority, assertRepositoryUnchanged, assertAllRepositoriesUnchanged } from './git-authority.js';
import { validateWorkspaceConfig, verifyMultiRepoWorkspaceResult, analyzeMultiRepoWorkspace } from './workspace.js';
import { verifyTraceIdProvenance } from './javascript-http-evidence.js';
import { PILOT_ERROR_CODES, fail } from './errors.js';
import { assertLocalWorktreeSnapshot, resolveLocalSource, snapshotSourceAnchor } from './local-worktree-snapshot.js';
import { validateLocalWorkspaceConfig } from './local-worktree-config.js';

function endpointSignature(node) {
  if (node?.kind !== 'endpoint' || node.verificationState !== 'CONFIRMED') return null;
  let httpMethod = node.metadata?.httpMethod;
  let path = node.metadata?.route;
  if (httpMethod === undefined && path === undefined && typeof node.name === 'string') {
    const match = /^([A-Z]+) (\/\S*)$/u.exec(node.name);
    if (match) [, httpMethod, path] = match;
  }
  if (typeof httpMethod !== 'string' || !/^[A-Z]+$/u.test(httpMethod) ||
      typeof path !== 'string' || !path.startsWith('/') || path !== path.trim()) return null;
  return `${httpMethod} ${path}`;
}

function verifiedCandidates(child) {
  return new Set(child.result.candidates
    .filter(candidate => candidate.verificationState === 'CONFIRMED' && candidate.verificationReceipt)
    .map(candidate => candidate.candidateKey));
}

function collectProviders(workspace) {
  const providers = new Map();
  for (const child of workspace.children) {
    const verified = verifiedCandidates(child);
    const nodes = new Map(child.result.ir.nodes.map(node => [node.id, node]));
    for (const endpoint of child.result.ir.nodes) {
      const signature = endpointSignature(endpoint);
      if (!signature || !verified.has(endpoint.metadata?.candidateKey)) continue;
      const routeEdges = child.result.ir.edges.filter(edge => {
        const candidateKey = edge.metadata?.candidateKey || edge.evidence?.metadata?.candidateKey ||
          edge.evidence?.verificationReceipt?.candidateKey;
        return edge.kind === 'routes_to' && edge.from === endpoint.id &&
          edge.verificationState === 'CONFIRMED' && verified.has(candidateKey);
      });
      for (const edge of routeEdges) {
        const handler = nodes.get(edge.to);
        if (!handler || handler.kind !== 'callable' || handler.verificationState !== 'CONFIRMED' ||
            !verified.has(handler.metadata?.candidateKey)) continue;
        const list = providers.get(signature) || [];
        list.push({
          repoId: child.repoId,
          repoCommit: child.repoCommit,
          languageId: child.languageId,
          endpointId: endpoint.id,
          handlerId: handler.id,
          sourceAnchor: endpoint.sourceAnchor
        });
        providers.set(signature, list);
      }
    }
  }
  return providers;
}

// BANK HOTFIX 006: candidates the independent verifier could not prove are absent
// from the CONFIRMED graph, but they still exist in source. An unverified endpoint
// or route may therefore never be treated as "no competitor": it blocks binding,
// and an unverified outgoing call stops the downstream chain at that exact node.
function unverifiedCandidates(child) {
  return Array.isArray(child?.result?.unverifiedCandidates) ? child.result.unverifiedCandidates : [];
}

// BANK HOTFIX-015: an endpoint selector whose route TRACE cannot prove (for example a
// conventionally routed [HttpPost] action) is still a possible provider. It carries no
// route at all (route: null, never "/") and competes with every path of its HTTP method;
// a missing or malformed method competes with every method. Local-snapshot children carry
// it as `unresolvedEndpoint`; clean-commit SDK children keep the adapter rejection itself.
function unresolvedEndpointMethods(child) {
  const local = unverifiedCandidates(child).filter(item => item.unresolvedEndpoint)
    .map(item => item.unresolvedEndpoint.httpMethod);
  const rejections = Array.isArray(child?.result?.analysisMetadata?.rejections) ? child.result.analysisMetadata.rejections : [];
  const sdk = rejections.filter(item => item?.candidateType === 'NODE' && item?.kind === 'endpoint').map(item => item.httpMethod);
  return [...local, ...sdk].map(method => (typeof method === 'string' && /^[A-Z]+$/u.test(method) ? method : '*'));
}

function unverifiedProviderSignatures(workspace) {
  return workspace.children.flatMap(child => [
    ...unverifiedCandidates(child)
      .filter(item => item.endpointSignature && typeof item.endpointSignature.httpMethod === 'string' && typeof item.endpointSignature.route === 'string')
      .map(item => ({ repoId: child.repoId, httpMethod: item.endpointSignature.httpMethod, route: item.endpointSignature.route })),
    ...unresolvedEndpointMethods(child).map(httpMethod => ({ repoId: child.repoId, httpMethod, route: null }))
  ]);
}

function unverifiedCompetitor(signatures, httpMethod, path, exact, repositoryScope = null) {
  return signatures.some(item => {
    // HOTFIX015-B1-F01: only a proven different repository can be excluded from
    // direct same-repo competition. Missing/unrecognized identities fail closed.
    // OpenAPI supplies no scope and retains its existing workspace-wide guard.
    if (repositoryScope && repositoryScope.repoIds.has(repositoryScope.repoId) &&
        repositoryScope.repoIds.has(item.repoId) && item.repoId !== repositoryScope.repoId) return false;
    return (item.httpMethod === httpMethod || item.httpMethod === '*') && (item.route === null ||
      item.route.includes('\uFFFD') || (exact ? item.route === path
      : item.route === path || literalRouteMatches(item.route, path) ||
        item.route.split('/').some(segment => /[{}]/u.test(segment) && !/^\{[a-zA-Z][a-zA-Z0-9_]*\}$/u.test(segment))));
  });
}

function collectConsumers(workspace) {
  const consumers = new Map();
  for (const evidence of workspace.httpConsumers) {
    if (evidence.verificationState !== 'CONFIRMED' || !evidence.verificationReceipt ||
        evidence.verificationReceipt.evidenceKey !== evidence.evidenceKey) continue;
    const signature = `${evidence.httpMethod} ${evidence.path}`;
    const list = consumers.get(signature) || [];
    list.push(evidence);
    consumers.set(signature, list);
  }
  return consumers;
}

// Deliberately bounded source route correspondence: no constraints, optional
// segments, catch-alls, encoded paths, remote origins or precedence guesses.
function literalRouteMatches(template, path) {
  if (!template.startsWith('/') || !path.startsWith('/') || path.startsWith('//') || /[%?#\\]/u.test(path)) return false;
  const pattern = template.split('/');
  const actual = path.split('/');
  if (pattern.length !== actual.length) return false;
  return pattern.every((segment, index) => {
    if (/^\{[a-zA-Z][a-zA-Z0-9_]*\}$/u.test(segment)) return actual[index].length > 0 && !/[{}]/u.test(actual[index]);
    return !/[{}]/u.test(segment) && segment === actual[index];
  });
}

function verifiedChildGraph(workspace, provider) {
  const child = workspace.children.find(item => item.repoId === provider.repoId && item.languageId === provider.languageId);
  const verified = verifiedCandidates(child);
  const nodes = new Map(child.result.ir.nodes.filter(node => node.verificationState === 'CONFIRMED' && verified.has(node.metadata?.candidateKey)).map(node => [node.id, node]));
  const calls = child.result.ir.edges.filter(edge => edge.kind === 'calls' && edge.verificationState === 'CONFIRMED' &&
    verified.has(edge.metadata?.candidateKey || edge.evidence?.metadata?.candidateKey || edge.evidence?.verificationReceipt?.candidateKey) && nodes.has(edge.from) && nodes.has(edge.to));
  const relations = kind => child.result.ir.edges.filter(edge => edge.kind === kind && edge.verificationState === 'CONFIRMED' &&
    verified.has(edge.metadata?.candidateKey || edge.evidence?.metadata?.candidateKey || edge.evidence?.verificationReceipt?.candidateKey) && nodes.has(edge.from) && nodes.has(edge.to));
  const unverifiedByFrom = new Map();
  for (const item of unverifiedCandidates(child).filter(item => item.candidateType === 'RELATION' && item.from)) {
    const list = unverifiedByFrom.get(item.from) || [];
    list.push(item);
    unverifiedByFrom.set(item.from, list);
  }
  return { child, nodes, calls, reads: relations('reads'), maps: relations('maps_to'), unverifiedByFrom };
}

function reachesPersistence(start, calls, reads, seen = new Set()) {
  if (seen.has(start)) return false;
  seen.add(start);
  if (reads.some(edge => edge.from === start)) return true;
  return calls.filter(edge => edge.from === start).some(edge => reachesPersistence(edge.to, calls, reads, seen));
}

function interactionGraph(workspace, consumer, element, provider = null, contract = null) {
  verifyTraceIdProvenance({ traceId: element.traceId, buildIdentity: element.buildIdentity, traceElements: [element], repoId: consumer.repoId, commitHash: consumer.repoCommit });
  const graph = {
    traceId: element.traceId,
    buildIdentity: element.buildIdentity,
    level: 'TRACE_STOPPED',
    stopReason: 'HTTP_CONTROLLER_LINK_UNVERIFIED',
    nodes: [
      { type: 'UI_ELEMENT', traceId: element.traceId, verificationState: 'CONFIRMED', sourceAnchor: element.sourceAnchor },
      { type: 'UI_SOURCE', ...element.sourceAnchor, verificationState: 'CONFIRMED', buildIdentity: element.buildIdentity },
      { type: 'HTTP', method: consumer.httpMethod, pathname: consumer.path, repoId: consumer.repoId, verificationState: 'CONFIRMED', sourceAnchor: consumer.sourceAnchor, evidenceKey: consumer.evidenceKey }
    ],
    edges: [
      { type: 'MAPS_TO', verificationState: 'CONFIRMED', buildIdentity: element.buildIdentity },
      { type: 'CALLS', verificationState: 'CONFIRMED', evidenceKey: consumer.evidenceKey, verificationReceipt: consumer.verificationReceipt }
    ],
    commitLabel: consumer.repoCommit === null ? `LOCAL_WORKTREE_SNAPSHOT:${workspace.authority.snapshotSha256.slice(0, 12)}` : `${consumer.repoId}:${consumer.repoCommit.slice(0, 8)}`
  };
  if (contract) {
    graph.nodes.push({ type: 'CONTRACT', ...contract, verificationState: 'CONFIRMED' });
    graph.edges.push({ type: 'BINDS_EXACT_CONTRACT', verificationState: 'CONFIRMED', contractSha256: contract.contractSha256 });
  }
  if (!provider) return graph;
  const { child, nodes, calls, reads, maps, unverifiedByFrom } = verifiedChildGraph(workspace, provider);
  const handler = nodes.get(provider.handlerId);
  const routeEdge = child.result.ir.edges.find(edge => edge.kind === 'routes_to' && edge.from === provider.endpointId && edge.to === provider.handlerId);
  graph.nodes.push({ type: 'CONTROLLER', ...handler.sourceAnchor, identity: handler.id, name: handler.name, repoId: provider.repoId, verificationState: 'CONFIRMED' });
  graph.edges.push({ type: contract ? 'ROUTES_TO' : 'BINDS_SOURCE_ROUTE', verificationState: 'CONFIRMED', endpointId: provider.endpointId, handlerId: provider.handlerId,
    routeTemplate: provider.routeTemplate || contract.operationSignature.slice(contract.operationSignature.indexOf(' ') + 1),
    httpMethod: consumer.httpMethod, sourceAnchor: provider.sourceAnchor, verificationReceipt: routeEdge.evidence.verificationReceipt });
  graph.stopReason = 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED';
  const visited = new Set([provider.handlerId]);
  let current = provider.handlerId;
  let callTraversalStopped = false;
  for (let depth = 0; depth < 16; depth++) {
    // A call from here that could not be proven: stop exactly here, never skip over it.
    const currentCandidateKey = nodes.get(current)?.metadata?.candidateKey;
    const rejectedCalls = (unverifiedByFrom.get(currentCandidateKey) || []).filter(item => item.kind === 'calls');
    if (rejectedCalls.length > 0) {
      // Keep the public trace outcome compact and stable.  The exact Roslyn
      // reason (for example DI_REGISTRATION_AMBIGUOUS or
      // INTERFACE_IMPLEMENTATION_NOT_UNIQUE) remains in the child diagnostic
      // counts; it must not become a user-facing confirmed/stop taxonomy.
      graph.stopReason = 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED';
      callTraversalStopped = true;
      break;
    }
    const outgoing = calls.filter(edge => edge.from === current);
    if (outgoing.length === 0) break;
    if (outgoing.length !== 1 || visited.has(outgoing[0].to)) { graph.stopReason = 'DOWNSTREAM_CALL_BRANCH_OR_CYCLE_UNSUPPORTED'; callTraversalStopped = true; break; }
    const edge = outgoing[0];
    const target = nodes.get(edge.to);
    if (target.kind !== 'callable') { callTraversalStopped = true; break; }
    const claim = child.result.candidates.find(candidate => candidate.candidateKey === (edge.metadata?.candidateKey || edge.evidence?.metadata?.candidateKey || edge.evidence?.verificationReceipt?.candidateKey));
    const targetType = reads.some(read => read.from === target.id)
      ? 'REPOSITORY'
      : (reachesPersistence(target.id, calls, reads) ? 'SERVICE' : 'CALLABLE');
    graph.nodes.push({ type: targetType, ...target.sourceAnchor, identity: target.id, name: child.result.candidates.find(candidate => candidate.candidateKey === target.metadata?.candidateKey)?.canonicalSymbol || target.name,
      repoId: provider.repoId, verificationState: 'CONFIRMED' });
    graph.edges.push({ type: 'CALLS', from: edge.from, to: edge.to, verificationState: 'CONFIRMED', sourceAnchor: claim.evidence[0].sourceAnchor, verificationReceipt: claim.verificationReceipt });
    visited.add(target.id);
    current = target.id;
    if (depth === 15) graph.stopReason = 'DOWNSTREAM_DEPTH_LIMIT';
  }
  if (callTraversalStopped) return graph;

  const currentCandidateKey = nodes.get(current)?.metadata?.candidateKey;
  const rejectedReads = (unverifiedByFrom.get(currentCandidateKey) || []).filter(item => item.kind === 'reads');
  if (rejectedReads.length > 0) {
    graph.stopReason = new Set(rejectedReads.map(item => item.reasonCode)).size === 1
      ? rejectedReads[0].reasonCode : 'REPOSITORY_ENTITY_AMBIGUOUS';
    return graph;
  }
  const entityEdges = reads.filter(edge => edge.from === current);
  if (entityEdges.length === 0) return graph;
  if (entityEdges.length !== 1 || visited.has(entityEdges[0].to)) { graph.stopReason = 'REPOSITORY_ENTITY_AMBIGUOUS'; return graph; }
  const entityEdge = entityEdges[0];
  const entity = nodes.get(entityEdge.to);
  if (entity?.kind === 'data_table') {
    const tableClaim = child.result.candidates.find(candidate => candidate.candidateKey === entity.metadata?.candidateKey);
    const readClaim = child.result.candidates.find(candidate => candidate.candidateKey === entityEdge.metadata?.candidateKey);
    graph.nodes.push({ type: 'TABLE', ...entity.sourceAnchor, identity: entity.id, name: tableClaim?.canonicalSymbol || entity.name,
      repoId: provider.repoId, verificationState: 'CONFIRMED' });
    graph.edges.push({ type: 'READS', from: entityEdge.from, to: entityEdge.to, verificationState: 'CONFIRMED',
      sourceAnchor: readClaim.evidence[0].sourceAnchor, verificationReceipt: readClaim.verificationReceipt });
    graph.level = 'TABLE';
    graph.stopReason = null;
    return graph;
  }
  if (entity?.kind !== 'data_entity') { graph.stopReason = 'REPOSITORY_ENTITY_UNRESOLVED'; return graph; }
  const entityClaim = child.result.candidates.find(candidate => candidate.candidateKey === entity.metadata?.candidateKey);
  const readClaim = child.result.candidates.find(candidate => candidate.candidateKey === entityEdge.metadata?.candidateKey);
  graph.nodes.push({ type: 'ENTITY', ...entity.sourceAnchor, identity: entity.id, name: entityClaim?.canonicalSymbol || entity.name,
    repoId: provider.repoId, verificationState: 'CONFIRMED' });
  graph.edges.push({ type: 'READS', from: entityEdge.from, to: entityEdge.to, verificationState: 'CONFIRMED',
    sourceAnchor: readClaim.evidence[0].sourceAnchor, verificationReceipt: readClaim.verificationReceipt });

  const tableEdges = maps.filter(edge => edge.from === entity.id);
  if (tableEdges.length === 0) { graph.stopReason = 'ENTITY_TABLE_MAPPING_UNRESOLVED'; return graph; }
  if (tableEdges.length !== 1) { graph.stopReason = 'ENTITY_TABLE_MAPPING_AMBIGUOUS'; return graph; }
  const tableEdge = tableEdges[0];
  const table = nodes.get(tableEdge.to);
  if (table?.kind !== 'data_table') { graph.stopReason = 'ENTITY_TABLE_MAPPING_UNRESOLVED'; return graph; }
  const tableClaim = child.result.candidates.find(candidate => candidate.candidateKey === table.metadata?.candidateKey);
  const mapClaim = child.result.candidates.find(candidate => candidate.candidateKey === tableEdge.metadata?.candidateKey);
  graph.nodes.push({ type: 'TABLE', ...table.sourceAnchor, identity: table.id, name: tableClaim?.canonicalSymbol || table.name,
    repoId: provider.repoId, verificationState: 'CONFIRMED' });
  graph.edges.push({ type: 'MAPS_TO', from: tableEdge.from, to: tableEdge.to, verificationState: 'CONFIRMED',
    sourceAnchor: mapClaim.evidence[0].sourceAnchor, verificationReceipt: mapClaim.verificationReceipt });
  graph.level = 'TABLE';
  graph.stopReason = null;
  return graph;
}

function directSourceBridge(workspace, config) {
  const providers = [...collectProviders(workspace).entries()].flatMap(([signature, items]) => items.map(item => ({ ...item, routeTemplate: signature.slice(signature.indexOf(' ') + 1), httpMethod: signature.split(' ')[0] })));
  // The frozen adapter exposes one route per action. Do not treat that as an
  // exhaustive endpoint set when a source file contains additional selectors.
  // This guard can only reject; source text never creates endpoint authority.
  for (const provider of providers) {
    const repository = config.repositories.find(item => item.repoId === provider.repoId);
    const file = safeRelativePath(provider.sourceAnchor.file);
    const source = readFileSync(resolveLocalSource(repository.root, file), 'utf8');
    provider.unambiguousSource = sha256(source) === provider.sourceAnchor.sourceSha256 &&
      (source.match(/\bHttp(?:Get|Post|Put|Delete|Patch|Head|Options)\b/gu) || []).length === 1 &&
      (source.match(/\bRoute\s*\(/gu) || []).length <= 1 && !/\bAcceptVerbs\b/u.test(source);
  }
  const consumers = [...collectConsumers(workspace).values()].flat();
  const unverifiedSignatures = unverifiedProviderSignatures(workspace);
  const repoIds = new Set(config.repositories.map(repository => repository.repoId));
  const bindings = [];
  const edges = [];
  const gaps = [];
  const interactionGraphs = [];
  for (const consumer of consumers) {
    const eligible = ['javascript', 'typescript'].includes(consumer.languageId) && consumer.path.startsWith('/') && !consumer.path.startsWith('//');
    const matching = providers.filter(provider => provider.httpMethod === consumer.httpMethod && literalRouteMatches(provider.routeTemplate, consumer.path));
    const unsupportedCompetitor = providers.some(provider => provider.repoId === consumer.repoId && provider.httpMethod === consumer.httpMethod &&
      provider.routeTemplate.split('/').some(segment => /[{}]/u.test(segment) && !/^\{[a-zA-Z][a-zA-Z0-9_]*\}$/u.test(segment)));
    // Without contract/service topology authority, only one same-repo target may bind.
    const unprovenCompetitor = unverifiedCompetitor(unverifiedSignatures, consumer.httpMethod, consumer.path, false,
      { repoId: consumer.repoId, repoIds });
    const provider = eligible && !unsupportedCompetitor && !unprovenCompetitor && matching.length === 1 && matching[0].unambiguousSource && matching[0].repoId === consumer.repoId ? matching[0] : null;
    if (provider) {
      const bindingId = sha256(canonicalJson({ consumer: consumer.evidenceKey, provider: provider.handlerId, endpoint: provider.endpointId, route: provider.routeTemplate }));
      bindings.push({ bindingId, verificationState: 'CONFIRMED', consumer, provider,
        proof: { kind: 'SAME_REPO_VERIFIED_SOURCE_ROUTE', httpMethod: consumer.httpMethod, literalPath: consumer.path, routeTemplate: provider.routeTemplate, endpointId: provider.endpointId, handlerId: provider.handlerId } });
      edges.push({ id: `edge:source-route:${bindingId}`, kind: 'calls', from: consumer.callableIdentity, to: provider.handlerId, verificationState: 'CONFIRMED', bindingId });
    } else {
      gaps.push({ repoId: consumer.repoId, evidenceKey: consumer.evidenceKey, state: 'TRACE_STOPPED', reason: 'HTTP_CONTROLLER_LINK_UNVERIFIED' });
    }
    for (const element of consumer.traceElements || []) interactionGraphs.push(interactionGraph(workspace, consumer, element, provider));
  }
  const payload = { schemaVersion: 'trace.pilot.cross-repo-openapi/1', state: bindings.length > 0 ? 'CONFIRMED' : 'TRACE_STOPPED',
    reason: bindings.length > 0 ? null : 'HTTP_CONTROLLER_LINK_UNVERIFIED', contracts: [], bindings, edges, gaps, interactionGraphs };
  scanPortableEvidence(payload);
  return deepFreeze({ ...payload, aggregateSha256: sha256(canonicalJson(payload)) });
}

function loadContracts(config, localSnapshot) {
  const repositories = new Map(config.repositories.map(repository => [repository.repoId, repository]));
  const parsed = [];
  for (const contract of config.contracts) {
    const repository = repositories.get(contract.repoId);
    const authority = localSnapshot ? { root: repository.root, commitHash: null } : proveRepositoryAuthority(repository);
    const file = safeRelativePath(contract.file);
    if (!localSnapshot && !authority.tracked.includes(file)) fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, 'OpenAPI contract must be tracked by its repository.');
    const absolute = resolve(authority.root, ...file.split('/'));
    const prefix = authority.root.endsWith(sep) ? authority.root : `${authority.root}${sep}`;
    if (!absolute.startsWith(prefix)) fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, 'OpenAPI contract escaped repository root.');
    const bytes = readFileSync(localSnapshot ? resolveLocalSource(repository.root, file) : absolute);
    const contractSha256 = sha256(bytes);
    if (localSnapshot) snapshotSourceAnchor(localSnapshot, repository.repoId, { file, sourceSha256: contractSha256 });
    if (contract.sha256 !== undefined && (!HEX_64.test(contract.sha256) || contract.sha256 !== contractSha256)) {
      fail(PILOT_ERROR_CODES.CONTRACT_MISMATCH, 'OpenAPI contract hash mismatch.');
    }
    const document = parseOpenApiContract(bytes);

    let docJson = null;
    try { docJson = JSON.parse(bytes.toString('utf8')); } catch {}
    const serverUrls = [];
    if (docJson && Array.isArray(docJson.servers)) {
      for (const s of docJson.servers) {
        if (s && typeof s.url === 'string') {
          try {
            const u = new URL(s.url);
            serverUrls.push(u.origin);
          } catch {
            serverUrls.push(s.url.trim().replace(/\/+$/u, ''));
          }
        }
      }
    }
    if (typeof contract.baseAddress === 'string') {
      serverUrls.push(contract.baseAddress.trim().replace(/\/+$/u, ''));
    }

    parsed.push({
      contractId: contract.contractId,
      repoId: contract.repoId,
      repoCommit: authority.commitHash,
      file,
      contractSha256,
      openapiVersion: document.openapiVersion,
      serverUrls,
      operations: document.operations.map(operation => ({
        signature: operation.signature,
        httpMethod: operation.httpMethod,
        path: operation.path,
        operationId: operation.operationId
      }))
    });
    if (localSnapshot) assertLocalWorktreeSnapshot(config, localSnapshot);
    else assertRepositoryUnchanged(repository, authority);
  }
  return parsed;
}

export async function runCrossRepoOpenApiBridge({ workspaceResult, config: configInput, adapterRegistry, verifierRegistry, localSnapshot }) {
  const config = localSnapshot ? validateLocalWorkspaceConfig(configInput) : validateWorkspaceConfig(configInput);

  // PILOT-OWNER-003 Barrier Step 1: Revalidate ALL repositories before deriving bridge
  const authorities = new Map();
  const barrier = () => localSnapshot ? assertLocalWorktreeSnapshot(config, localSnapshot) : assertAllRepositoriesUnchanged(config.repositories, authorities);
  if (!localSnapshot) for (const repository of config.repositories) {
    authorities.set(repository.repoId, proveRepositoryAuthority(repository));
  }
  barrier();
  await verifyMultiRepoWorkspaceResult(workspaceResult, { config, adapterRegistry, verifierRegistry, localSnapshot });

  if (config.contracts.length === 0) {
    const bridge = directSourceBridge(workspaceResult, config);
    barrier();
    return bridge;
  }

  const contracts = loadContracts(config, localSnapshot);
  const providers = collectProviders(workspaceResult);
  const consumers = collectConsumers(workspaceResult);
  const unverifiedSignatures = unverifiedProviderSignatures(workspaceResult);
  const bindings = [];
  const edges = [];
  const gaps = [];
  const contractOperationCounts = new Map();

  for (const contract of contracts) {
    for (const operation of contract.operations) {
      contractOperationCounts.set(operation.signature, (contractOperationCounts.get(operation.signature) || 0) + 1);
    }
  }

  for (const contract of contracts) {
    for (const operation of contract.operations) {
      const providerList = providers.get(operation.signature) || [];
      const allCandidateConsumers = consumers.get(operation.signature) || [];

      // PILOT-OWNER-004: Validate C# consumer BaseAddress / service authority
      const validConsumerList = [];
      for (const consumer of allCandidateConsumers) {
        if (consumer.client === 'System.Net.Http.HttpClient') {
          if (consumer.serviceAuthority !== 'PROVEN' || !consumer.baseAddress) {
            gaps.push({
              contractId: contract.contractId,
              operationSignature: operation.signature,
              state: 'TRACE_STOPPED',
              reason: 'UNPROVEN_HTTP_SERVICE_AUTHORITY'
            });
            continue;
          }
          if (contract.serverUrls.length > 0 && !contract.serverUrls.includes(consumer.baseAddress)) {
            gaps.push({
              contractId: contract.contractId,
              operationSignature: operation.signature,
              state: 'TRACE_STOPPED',
              reason: 'SERVICE_BASE_ADDRESS_MISMATCH'
            });
            continue;
          }
        }
        validConsumerList.push(consumer);
      }

      if (contractOperationCounts.get(operation.signature) > 1 && providerList.length > 0 && validConsumerList.length > 0) {
        fail(PILOT_ERROR_CODES.AMBIGUOUS_CONTRACT, 'Exact HTTP operation appears in multiple pilot contracts.');
      }
      if (providerList.length > 1) fail(PILOT_ERROR_CODES.AMBIGUOUS_PROVIDER, 'Exact OpenAPI operation has multiple verified providers.');
      if (unverifiedCompetitor(unverifiedSignatures, operation.httpMethod, operation.path, true)) {
        gaps.push({ contractId: contract.contractId, operationSignature: operation.signature, state: 'TRACE_STOPPED', reason: 'PROVIDER_CANDIDATE_UNVERIFIED' });
        continue;
      }
      if (validConsumerList.length > 1) fail(PILOT_ERROR_CODES.AMBIGUOUS_CONSUMER, 'Exact OpenAPI operation has multiple verified consumers.');
      if (providerList.length !== 1 || validConsumerList.length !== 1) {
        gaps.push({ contractId: contract.contractId, operationSignature: operation.signature, state: 'TRACE_STOPPED', reason: 'NO_EXACT_CONTRACT_BINDING' });
        continue;
      }

      const provider = providerList[0];
      const consumer = validConsumerList[0];

      const bindingId = sha256(canonicalJson({
        contract: contract.contractSha256,
        operation: operation.signature,
        consumer: consumer.evidenceKey,
        provider: provider.handlerId
      }));
      const contractNodeId = `contract:${contract.contractId}:${operation.signature}`;
      bindings.push({
        bindingId,
        verificationState: 'CONFIRMED',
        contract: {
          contractId: contract.contractId,
          repoId: contract.repoId,
          repoCommit: contract.repoCommit,
          file: contract.file,
          contractSha256: contract.contractSha256,
          operationSignature: operation.signature,
          operationId: operation.operationId
        },
        consumer: {
          repoId: consumer.repoId,
          repoCommit: consumer.repoCommit,
          languageId: consumer.languageId || 'csharp',
          callableIdentity: consumer.callableIdentity,
          evidenceKey: consumer.evidenceKey,
          traceElements: consumer.traceElements || [],
          sourceAnchor: consumer.sourceAnchor
        },
        provider
      });
      edges.push(
        { id: `edge:consumer-contract:${bindingId}`, kind: 'calls', from: consumer.callableIdentity, to: contractNodeId, verificationState: 'CONFIRMED', bindingId },
        { id: `edge:provider-contract:${bindingId}`, kind: 'implements', from: provider.endpointId, to: contractNodeId, verificationState: 'CONFIRMED', bindingId },
        { id: `edge:cross-repo:${bindingId}`, kind: 'calls', from: consumer.callableIdentity, to: provider.handlerId, verificationState: 'CONFIRMED', bindingId }
      );
    }
  }

  // PILOT-OWNER-003 Barrier Step 2: Revalidate ALL repositories AGAIN after deriving bridge before publication
  barrier();

  bindings.sort((a, b) => a.bindingId.localeCompare(b.bindingId, 'en'));
  edges.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  gaps.sort((a, b) => `${a.contractId}:${a.operationSignature}`.localeCompare(`${b.contractId}:${b.operationSignature}`, 'en'));
  const payload = {
    schemaVersion: 'trace.pilot.cross-repo-openapi/1',
    state: bindings.length > 0 ? 'CONFIRMED' : 'TRACE_STOPPED',
    reason: bindings.length > 0 ? null : 'NO_EXACT_CONTRACT_BINDING',
    contracts: contracts.map(contract => ({
      contractId: contract.contractId,
      repoId: contract.repoId,
      repoCommit: contract.repoCommit,
      file: contract.file,
      contractSha256: contract.contractSha256,
      openapiVersion: contract.openapiVersion,
      operationCount: contract.operations.length
    })),
    bindings,
    edges,
    gaps
  };
  payload.interactionGraphs = bindings.flatMap(binding => {
    const consumer = workspaceResult.httpConsumers.find(item => item.evidenceKey === binding.consumer.evidenceKey);
    return (consumer.traceElements || []).map(element => interactionGraph(workspaceResult, consumer, element, binding.provider, binding.contract));
  });
  scanPortableEvidence(payload);
  return deepFreeze({ ...payload, aggregateSha256: sha256(canonicalJson(payload)) });
}

export async function verifyCompletePilotEnvelope(pilotEnvelope, { config: configInput, adapterRegistry, verifierRegistry, localSnapshot }) {
  if (!pilotEnvelope || typeof pilotEnvelope !== 'object') {
    fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Pilot evidence envelope is not an object.');
  }
  const config = localSnapshot ? validateLocalWorkspaceConfig(configInput) : validateWorkspaceConfig(configInput);

  // 1. Verify workspace reconstruction
  await verifyMultiRepoWorkspaceResult(pilotEnvelope.workspace, { config, adapterRegistry, verifierRegistry, localSnapshot });
  const { aggregateSha256, ...workspacePayload } = pilotEnvelope.workspace || {};
  if (!aggregateSha256 || aggregateSha256 !== sha256(canonicalJson(workspacePayload))) {
    fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Workspace aggregate hash mismatch.');
  }

  // 2. Verify cross-repo bridge reconstruction
  const expectedBridge = await runCrossRepoOpenApiBridge({
    workspaceResult: pilotEnvelope.workspace,
    config,
    adapterRegistry,
    verifierRegistry,
    localSnapshot
  });
  if (canonicalJson(expectedBridge) !== canonicalJson(pilotEnvelope.bridge)) {
    fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Cross-repo bridge reconstruction mismatch.');
  }

  // 3. Verify each binding's consumer trace elements have authenticated provenance
  for (const binding of pilotEnvelope.bridge.bindings || []) {
    if (binding.verificationState !== 'CONFIRMED') {
      fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Binding verification state is not CONFIRMED.');
    }
    for (const el of binding.consumer?.traceElements || []) {
      verifyTraceIdProvenance({
        traceId: el.traceId,
        buildIdentity: el.buildIdentity,
        traceElements: [el],
        repoId: binding.consumer.repoId,
        commitHash: binding.consumer.repoCommit
      });
    }
  }

  return true;
}
