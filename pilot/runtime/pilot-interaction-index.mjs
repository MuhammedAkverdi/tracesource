import { createHash } from 'node:crypto';
import { verifyRazorRawClosure } from '../../packages/multi-repo-workspace/src/razor-raw-verifier.js';

// BANK HOTFIX 009: NEXT INTERACTION at real-bank evidence scale (~255 MB).
// The full pilot evidence stays on the local TRACE server. It is validated ONCE at
// startup with the exact whole-evidence checks the V8 DevTools background performed
// on every click, then reduced to a compact exact-traceId index. The extension asks
// for one traceId and receives only the slice its unchanged buildPilotTraceResult
// needs. No new matcher: selection is exact traceId equality, as in V8.

export const INTERACTION_PATH = '/__trace/pilot-interaction';
export const INTERACTION_SLICE_SCHEMA = 'trace.pilot.interaction-slice/1';
export const INTERACTION_LIMITS = Object.freeze({
  // V8 background.js LIMITS used by the relocated whole-evidence validation.
  MAX_MAPPINGS: 50000,
  MAX_EDGES: 50000,
  // A query is `GET /__trace/pilot-interaction?traceId=<64 hex>` with no body.
  MAX_QUERY_URL_LENGTH: INTERACTION_PATH.length + '?traceId='.length + 64,
  // Far below the extension's 5 MiB ingestion cap; a single graph has <= 21 nodes.
  MAX_RESPONSE_BYTES: 1024 * 1024,
  // buildPilotTraceResult only distinguishes 0 / 1 / >1 matches, so at most two
  // matched items are ever needed to reproduce its result exactly.
  MAX_RETURNED_MATCHES: 2
});

const QUERY = /^\/__trace\/pilot-interaction\?traceId=([a-f0-9]{64})$/u;

// Fixed codes for the V8 validation messages; never evidence contents.
const VALIDATION_CODES = new Map([
  ['Malformed pilot evidence', 'MALFORMED_PILOT_EVIDENCE'],
  ['Malformed pilot binding', 'MALFORMED_PILOT_BINDING'],
  ['Malformed pilot trace element', 'MALFORMED_PILOT_TRACE_ELEMENT'],
  ['Malformed pilot graphs', 'MALFORMED_PILOT_GRAPHS'],
  ['Malformed pilot graph', 'MALFORMED_PILOT_GRAPH'],
  ['Unauthenticated pilot graph', 'UNAUTHENTICATED_PILOT_GRAPH'],
  ['Forged HTTP graph', 'FORGED_HTTP_GRAPH'],
  ['Fabricated contract', 'FABRICATED_CONTRACT'],
  ['Unproven controller graph', 'UNPROVEN_CONTROLLER_GRAPH'],
  ['Forged contract graph', 'FORGED_CONTRACT_GRAPH'],
  ['Unproven route graph', 'UNPROVEN_ROUTE_GRAPH'],
  ['Unproven downstream graph', 'UNPROVEN_DOWNSTREAM_GRAPH'],
  ['Malformed graph node', 'MALFORMED_GRAPH_NODE'],
  ['Malformed graph edge', 'MALFORMED_GRAPH_EDGE'],
  ['EVIDENCE_TOO_LARGE', 'EVIDENCE_TOO_LARGE']
]);

export function validationCode(error) {
  return VALIDATION_CODES.get(error?.message) || 'PILOT_EVIDENCE_VALIDATION_ERROR';
}

// Relocated verbatim from V8 apps/devtools-extension/background.js (pilot branch,
// after the response was parsed). Throws exactly where V8 threw; any throw rejects
// the whole evidence, as the V8 extension rejected it on every click.
function validatePilotEvidenceV8(pilotEvidence) {
  const LIMITS = INTERACTION_LIMITS;
          if (!pilotEvidence || pilotEvidence.schemaVersion !== 'trace.real-bank-pilot/1' ||
              !pilotEvidence.workspace || !pilotEvidence.bridge ||
              !Array.isArray(pilotEvidence.bridge.bindings) ||
              pilotEvidence.bridge.bindings.length > LIMITS.MAX_EDGES) {
            throw new Error('Malformed pilot evidence');
          }
          let traceElementCount = 0;
          const snapshotAuthority = pilotEvidence.workspace.authority;
          const snapshotBound = (repoId, anchor) => {
            if (snapshotAuthority?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !/^[a-f0-9]{64}$/.test(snapshotAuthority.snapshotSha256 || '') ||
                anchor?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || anchor.commitHash !== null || anchor.snapshotSha256 !== snapshotAuthority.snapshotSha256) return false;
            const repository = snapshotAuthority.repositories?.find(item => item.repositoryId === repoId);
            const file = repository?.files?.find(item => item.relativePath === anchor.file);
            return !!file && file.contentSha256 === anchor.sourceSha256 && file.gitStatus === anchor.gitStatus &&
              anchor.baselineCommitHash === repository.headCommit && anchor.headBlobSha === file.headBlobSha;
          };
          for (const binding of pilotEvidence.bridge.bindings) {
            const directRoute = binding.contract === undefined && binding.proof?.kind === 'SAME_REPO_VERIFIED_SOURCE_ROUTE' &&
              binding.consumer?.repoId === binding.provider?.repoId &&
              binding.proof.endpointId === binding.provider?.endpointId && binding.proof.handlerId === binding.provider?.handlerId;
            if (binding.verificationState !== 'CONFIRMED' || !binding.consumer || !binding.provider ||
                (!binding.contract && !directRoute) || !Array.isArray(binding.consumer.traceElements) ||
                typeof binding.consumer.repoId !== 'string' ||
                !(/^[a-f0-9]{40}$/.test(binding.consumer.repoCommit || '') || (binding.consumer.repoCommit === null && snapshotBound(binding.consumer.repoId, binding.consumer.sourceAnchor))) ||
                typeof binding.provider.repoId !== 'string' ||
                !(/^[a-f0-9]{40}$/.test(binding.provider.repoCommit || '') || (binding.provider.repoCommit === null && snapshotBound(binding.provider.repoId, binding.provider.sourceAnchor))) ||
                typeof binding.provider.handlerId !== 'string' ||
                (!directRoute && (typeof binding.contract.contractId !== 'string' ||
                !/^[A-Z]+ \/\S*$/.test(binding.contract.operationSignature || '')))) {
              throw new Error('Malformed pilot binding');
            }
            traceElementCount += binding.consumer.traceElements.length;
            for (const element of binding.consumer.traceElements) {
              const anchor = element?.sourceAnchor;
              if (!/^[a-f0-9]{64}$/.test(element?.traceId || '') || !anchor ||
                  typeof anchor.file !== 'string' || typeof anchor.tag !== 'string' ||
                  !Number.isInteger(anchor.line) || anchor.line < 1 ||
                  !Number.isInteger(anchor.column) || anchor.column < 0 ||
                  !/^[a-f0-9]{64}$/.test(element?.buildIdentity || '') ||
                  !/^[a-f0-9]{64}$/.test(anchor?.sourceSha256 || '')) {
                throw new Error('Malformed pilot trace element');
              }
            }
          }
          if (pilotEvidence.bridge.interactionGraphs !== undefined) {
            const graphs = pilotEvidence.bridge.interactionGraphs;
            if (!Array.isArray(graphs) || graphs.length > LIMITS.MAX_MAPPINGS) throw new Error('Malformed pilot graphs');
            for (const graph of graphs) {
              if (!/^[a-f0-9]{64}$/.test(graph?.traceId || '') || !/^[a-f0-9]{64}$/.test(graph?.buildIdentity || '') ||
                  graph.level !== 'TRACE_STOPPED' || typeof graph.stopReason !== 'string' ||
                  !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || graph.nodes.length < 3 || graph.nodes.length > 21 || graph.edges.length !== graph.nodes.length - 1 ||
                  graph.nodes[0].type !== 'UI_ELEMENT' || graph.nodes[1].type !== 'UI_SOURCE' || graph.nodes[2].type !== 'HTTP') throw new Error('Malformed pilot graph');
              const consumer = pilotEvidence.workspace.httpConsumers?.find(item => item.evidenceKey === graph.nodes[2].evidenceKey &&
                item.verificationState === 'CONFIRMED' && item.verificationReceipt &&
                item.traceElements?.some(element => element.traceId === graph.traceId && element.buildIdentity === graph.buildIdentity));
              if (!consumer) throw new Error('Unauthenticated pilot graph');
              if (graph.nodes[2].method !== consumer.httpMethod || graph.nodes[2].pathname !== consumer.path ||
                  JSON.stringify(graph.edges[1].verificationReceipt) !== JSON.stringify(consumer.verificationReceipt)) throw new Error('Forged HTTP graph');
              if (pilotEvidence.bridge.contracts?.length === 0 && graph.nodes.some(node => node.type === 'CONTRACT')) throw new Error('Fabricated contract');
              const controllerIndex = graph.nodes[3]?.type === 'CONTRACT' ? 4 : 3;
              if (graph.nodes.length > 3) {
                const bindings = pilotEvidence.bridge.bindings.filter(binding => binding.consumer.evidenceKey === consumer.evidenceKey &&
                  binding.consumer.traceElements.some(element => element.traceId === graph.traceId));
                if (bindings.length !== 1 || graph.nodes[controllerIndex]?.type !== 'CONTROLLER' ||
                    graph.nodes[controllerIndex].identity !== bindings[0].provider.handlerId ||
                    Boolean(bindings[0].contract) !== (controllerIndex === 4)) throw new Error('Unproven controller graph');
                const binding = bindings[0];
                if (binding.contract && (graph.nodes[3].contractSha256 !== binding.contract.contractSha256 ||
                    graph.nodes[3].operationSignature !== binding.contract.operationSignature)) throw new Error('Forged contract graph');
                const child = pilotEvidence.workspace.children?.find(item => item.repoId === binding.provider.repoId && item.languageId === binding.provider.languageId);
                const route = child?.result?.ir?.edges?.find(edge => edge.kind === 'routes_to' && edge.from === binding.provider.endpointId && edge.to === binding.provider.handlerId && edge.verificationState === 'CONFIRMED');
                if (!route || JSON.stringify(graph.edges[controllerIndex - 1].verificationReceipt) !== JSON.stringify(route.evidence.verificationReceipt)) throw new Error('Unproven route graph');
                for (let index = controllerIndex + 1; index < graph.nodes.length; index++) {
                  const edge = graph.edges[index - 1];
                  const call = child.result.ir.edges.find(item => item.kind === 'calls' && item.from === graph.nodes[index - 1].identity && item.to === graph.nodes[index].identity && item.verificationState === 'CONFIRMED');
                  const key = call?.metadata?.candidateKey || call?.evidence?.verificationReceipt?.candidateKey;
                  const claim = child.result.candidates.find(item => item.candidateKey === key && item.verificationState === 'CONFIRMED');
                  if (graph.nodes[index].type !== 'CALLABLE' || !claim?.verificationReceipt ||
                      JSON.stringify(edge.verificationReceipt) !== JSON.stringify(claim.verificationReceipt)) throw new Error('Unproven downstream graph');
                }
              }
              for (const node of graph.nodes) if (node.verificationState !== 'CONFIRMED') throw new Error('Malformed graph node');
              for (const edge of graph.edges) if (edge.verificationState !== 'CONFIRMED') throw new Error('Malformed graph edge');
            }
          }
          if (traceElementCount > LIMITS.MAX_MAPPINGS) throw new Error('EVIDENCE_TOO_LARGE');
}

function validatePilotEvidenceHotfix011(pilotEvidence) {
  const LIMITS = INTERACTION_LIMITS;
          if (!pilotEvidence || pilotEvidence.schemaVersion !== 'trace.real-bank-pilot/1' ||
              !pilotEvidence.workspace || !pilotEvidence.bridge ||
              !Array.isArray(pilotEvidence.bridge.bindings) ||
              pilotEvidence.bridge.bindings.length > LIMITS.MAX_EDGES) {
            throw new Error('Malformed pilot evidence');
          }
          let traceElementCount = 0;
          const snapshotAuthority = pilotEvidence.workspace.authority;
          const snapshotBound = (repoId, anchor) => {
            if (snapshotAuthority?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !/^[a-f0-9]{64}$/.test(snapshotAuthority.snapshotSha256 || '') ||
                anchor?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || anchor.commitHash !== null || anchor.snapshotSha256 !== snapshotAuthority.snapshotSha256) return false;
            const repository = snapshotAuthority.repositories?.find(item => item.repositoryId === repoId);
            const file = repository?.files?.find(item => item.relativePath === anchor.file);
            return !!file && file.contentSha256 === anchor.sourceSha256 && file.gitStatus === anchor.gitStatus &&
              anchor.baselineCommitHash === repository.headCommit && anchor.headBlobSha === file.headBlobSha;
          };
          for (const binding of pilotEvidence.bridge.bindings) {
            const directRoute = binding.contract === undefined && binding.proof?.kind === 'SAME_REPO_VERIFIED_SOURCE_ROUTE' &&
              binding.consumer?.repoId === binding.provider?.repoId &&
              binding.proof.endpointId === binding.provider?.endpointId && binding.proof.handlerId === binding.provider?.handlerId;
            if (binding.verificationState !== 'CONFIRMED' || !binding.consumer || !binding.provider ||
                (!binding.contract && !directRoute) || !Array.isArray(binding.consumer.traceElements) ||
                typeof binding.consumer.repoId !== 'string' ||
                !(/^[a-f0-9]{40}$/.test(binding.consumer.repoCommit || '') || (binding.consumer.repoCommit === null && snapshotBound(binding.consumer.repoId, binding.consumer.sourceAnchor))) ||
                typeof binding.provider.repoId !== 'string' ||
                !(/^[a-f0-9]{40}$/.test(binding.provider.repoCommit || '') || (binding.provider.repoCommit === null && snapshotBound(binding.provider.repoId, binding.provider.sourceAnchor))) ||
                typeof binding.provider.handlerId !== 'string' ||
                (!directRoute && (typeof binding.contract.contractId !== 'string' ||
                !/^[A-Z]+ \/\S*$/.test(binding.contract.operationSignature || '')))) {
              throw new Error('Malformed pilot binding');
            }
            traceElementCount += binding.consumer.traceElements.length;
            for (const element of binding.consumer.traceElements) {
              const anchor = element?.sourceAnchor;
              if (!/^[a-f0-9]{64}$/.test(element?.traceId || '') || !anchor ||
                  typeof anchor.file !== 'string' || typeof anchor.tag !== 'string' ||
                  !Number.isInteger(anchor.line) || anchor.line < 1 ||
                  !Number.isInteger(anchor.column) || anchor.column < 0 ||
                  !/^[a-f0-9]{64}$/.test(element?.buildIdentity || '') ||
                  !/^[a-f0-9]{64}$/.test(anchor?.sourceSha256 || '')) {
                throw new Error('Malformed pilot trace element');
              }
            }
          }
          if (pilotEvidence.bridge.interactionGraphs !== undefined) {
            const graphs = pilotEvidence.bridge.interactionGraphs;
            if (!Array.isArray(graphs) || graphs.length > LIMITS.MAX_MAPPINGS) throw new Error('Malformed pilot graphs');
            for (const graph of graphs) {
              const validOutcome = (graph?.level === 'TRACE_STOPPED' && typeof graph.stopReason === 'string' && graph.stopReason.length > 0) ||
                (graph?.level === 'TABLE' && graph.stopReason === null);
              if (!/^[a-f0-9]{64}$/.test(graph?.traceId || '') || !/^[a-f0-9]{64}$/.test(graph?.buildIdentity || '') ||
                  !validOutcome ||
                  !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || graph.nodes.length < 3 || graph.nodes.length > 21 || graph.edges.length !== graph.nodes.length - 1 ||
                  graph.nodes[0].type !== 'UI_ELEMENT' || graph.nodes[1].type !== 'UI_SOURCE' || graph.nodes[2].type !== 'HTTP') throw new Error('Malformed pilot graph');
              const consumer = pilotEvidence.workspace.httpConsumers?.find(item => item.evidenceKey === graph.nodes[2].evidenceKey &&
                item.verificationState === 'CONFIRMED' && item.verificationReceipt &&
                item.traceElements?.some(element => element.traceId === graph.traceId && element.buildIdentity === graph.buildIdentity));
              if (!consumer) throw new Error('Unauthenticated pilot graph');
              if (graph.nodes[2].method !== consumer.httpMethod || graph.nodes[2].pathname !== consumer.path ||
                  JSON.stringify(graph.edges[1].verificationReceipt) !== JSON.stringify(consumer.verificationReceipt)) throw new Error('Forged HTTP graph');
              if (pilotEvidence.bridge.contracts?.length === 0 && graph.nodes.some(node => node.type === 'CONTRACT')) throw new Error('Fabricated contract');
              const controllerIndex = graph.nodes[3]?.type === 'CONTRACT' ? 4 : 3;
              if (graph.nodes.length > 3) {
                const bindings = pilotEvidence.bridge.bindings.filter(binding => binding.consumer.evidenceKey === consumer.evidenceKey &&
                  binding.consumer.traceElements.some(element => element.traceId === graph.traceId));
                if (bindings.length !== 1 || graph.nodes[controllerIndex]?.type !== 'CONTROLLER' ||
                    graph.nodes[controllerIndex].identity !== bindings[0].provider.handlerId ||
                    Boolean(bindings[0].contract) !== (controllerIndex === 4)) throw new Error('Unproven controller graph');
                const binding = bindings[0];
                if (binding.contract && (graph.nodes[3].contractSha256 !== binding.contract.contractSha256 ||
                    graph.nodes[3].operationSignature !== binding.contract.operationSignature)) throw new Error('Forged contract graph');
                const child = pilotEvidence.workspace.children?.find(item => item.repoId === binding.provider.repoId && item.languageId === binding.provider.languageId);
                const route = child?.result?.ir?.edges?.find(edge => edge.kind === 'routes_to' && edge.from === binding.provider.endpointId && edge.to === binding.provider.handlerId && edge.verificationState === 'CONFIRMED');
                if (!route || JSON.stringify(graph.edges[controllerIndex - 1].verificationReceipt) !== JSON.stringify(route.evidence.verificationReceipt)) throw new Error('Unproven route graph');
                for (let index = controllerIndex + 1; index < graph.nodes.length; index++) {
                  const edge = graph.edges[index - 1];
                  const relationKind = edge.type === 'CALLS' ? 'calls' : edge.type === 'READS' ? 'reads' : edge.type === 'MAPS_TO' ? 'maps_to' : null;
                  const relation = child.result.ir.edges.find(item => item.kind === relationKind && item.from === graph.nodes[index - 1].identity && item.to === graph.nodes[index].identity && item.verificationState === 'CONFIRMED');
                  const key = relation?.metadata?.candidateKey || relation?.evidence?.verificationReceipt?.candidateKey;
                  const claim = child.result.candidates.find(item => item.candidateKey === key && item.verificationState === 'CONFIRMED');
                  const expectedTypes = edge.type === 'CALLS' ? new Set(['CALLABLE', 'SERVICE', 'REPOSITORY']) :
                    edge.type === 'READS' ? new Set(['ENTITY', 'TABLE']) : edge.type === 'MAPS_TO' ? new Set(['TABLE']) : new Set();
                  if (!expectedTypes.has(graph.nodes[index].type) || !claim?.verificationReceipt ||
                      JSON.stringify(edge.verificationReceipt) !== JSON.stringify(claim.verificationReceipt)) throw new Error('Unproven downstream graph');
                }
              }
              for (const node of graph.nodes) if (node.verificationState !== 'CONFIRMED') throw new Error('Malformed graph node');
              for (const edge of graph.edges) if (edge.verificationState !== 'CONFIRMED') throw new Error('Malformed graph edge');
            }
          }
          if (traceElementCount > LIMITS.MAX_MAPPINGS) throw new Error('EVIDENCE_TOO_LARGE');
}

// HOTFIX-011 extends the graph vocabulary without changing the V8 validation
// contract for legacy CALLABLE/TRACE_STOPPED evidence.
export function validatePilotEvidence(pilotEvidence) {
  const graphs = pilotEvidence?.bridge?.interactionGraphs;
  const extended = Array.isArray(graphs) && graphs.some(graph =>
    graph?.level === 'TABLE' || graph?.nodes?.some(node => ['SERVICE', 'REPOSITORY', 'ENTITY', 'TABLE'].includes(node?.type)) ||
    graph?.edges?.some(edge => edge?.type === 'READS' || edge?.type === 'MAPS_TO'));
  return extended ? validatePilotEvidenceHotfix011(pilotEvidence) : validatePilotEvidenceV8(pilotEvidence);
}

// One linear pass. Keeps, per exact traceId, the total match count and at most
// MAX_RETURNED_MATCHES serialized items in evidence order. The items are exactly
// the ones V8 buildPilotTraceResult would select from the full evidence:
// - interactionGraphs present: graphs with graph.traceId === traceId;
// - otherwise: CONFIRMED bindings whose consumer.traceElements contain traceId.
// The parsed evidence is not retained.
export function buildInteractionIndex(pilotEvidence) {
  validatePilotEvidence(pilotEvidence);
  const graphMode = Array.isArray(pilotEvidence.bridge.interactionGraphs);
  const byTraceId = new Map();
  // Each item is serialized once; every traceId entry shares that one string.
  const add = (traceId, serialized) => {
    let entry = byTraceId.get(traceId);
    if (!entry) byTraceId.set(traceId, entry = { count: 0, items: [] });
    entry.count += 1;
    if (entry.items.length < INTERACTION_LIMITS.MAX_RETURNED_MATCHES) entry.items.push(serialized);
  };
  let indexedItems = 0;
  if (graphMode) {
    for (const graph of pilotEvidence.bridge.interactionGraphs) { add(graph.traceId, JSON.stringify(graph)); indexedItems += 1; }
  } else {
    for (const binding of pilotEvidence.bridge.bindings) {
      if (binding.verificationState !== 'CONFIRMED' || !Array.isArray(binding.consumer?.traceElements)) continue;
      const serialized = JSON.stringify(binding);
      const seen = new Set();
      for (const element of binding.consumer.traceElements) {
        if (seen.has(element.traceId)) continue;
        seen.add(element.traceId);
        add(element.traceId, serialized);
      }
      indexedItems += 1;
    }
  }
  return { graphMode, byTraceId, indexedItems, indexedTraceIds: byTraceId.size };
}

// ------------------------------------------------------------------ BANK HOTFIX 010
// Server-rendered UI (Razor / static HTML) carries no build-time data-trace-id. Its
// indexed trace elements carry a runtime locator instead: the exact source-authored
// id (or tag + onclick attribute), the verbatim static attributes, and the scripts
// (URL path + SHA-256, or inline block SHA-256) the live page must be running. The
// TRACE Browser resolves a click to a traceId only when all of that holds uniquely
// in the live page. The locator is never evidence by itself: the traceId still has
// to hit the validated exact-traceId index above.
export const UI_BINDINGS_PATH = '/__trace/ui-bindings';
export const UI_BINDINGS_SCHEMA = 'trace.pilot.ui-bindings/1';
export const UI_BINDINGS_MAX_BYTES = 1024 * 1024;
const LOCATOR_SCHEMA = 'trace.pilot.runtime-locator/1';
const LOCATOR_ATTRIBUTE_NAMES = new Set(['id', 'type', 'name', 'onclick']);
const SAFE_VALUE = /^[^\u0000-\u001f\u007f]{0,512}$/u;

export function validRuntimeLocator(locator) {
  if (!locator || typeof locator !== 'object' || Array.isArray(locator) || locator.schemaVersion !== LOCATOR_SCHEMA) return false;
  const keys = Object.keys(locator).sort().join(',');
  if (!['ELEMENT_ID', 'ONCLICK_ATTRIBUTE'].includes(locator.kind) || typeof locator.tag !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/u.test(locator.tag)) return false;
  if (locator.kind === 'ELEMENT_ID' ? keys !== 'attributes,id,kind,schemaVersion,scripts,tag' : keys !== 'attributes,kind,schemaVersion,scripts,tag') return false;
  const attributes = locator.attributes;
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return false;
  for (const [name, value] of Object.entries(attributes)) if (!LOCATOR_ATTRIBUTE_NAMES.has(name) || typeof value !== 'string' || !SAFE_VALUE.test(value)) return false;
  if (locator.kind === 'ELEMENT_ID' && (typeof locator.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_:.-]{0,127}$/u.test(locator.id) || attributes.id !== locator.id)) return false;
  if (locator.kind === 'ONCLICK_ATTRIBUTE' && (typeof attributes.onclick !== 'string' || attributes.onclick.length === 0 || attributes.id !== undefined)) return false;
  if (!Array.isArray(locator.scripts) || locator.scripts.length > 32) return false;
  return locator.scripts.every(script => script && typeof script === 'object' && /^[a-f0-9]{64}$/u.test(script.sha256 || '') &&
    ((script.kind === 'SCRIPT' && Object.keys(script).sort().join(',') === 'kind,path,sha256' && typeof script.path === 'string' &&
      /^[A-Za-z0-9_.~-]+(?:\/[A-Za-z0-9_.~-]+){0,15}$/u.test(script.path) && !script.path.split('/').some(part => part === '.' || part === '..')) ||
     (script.kind === 'INLINE_SCRIPT' && Object.keys(script).sort().join(',') === 'kind,sha256')));
}

// Locators only for traceIds the interaction index serves; a traceId with more than
// one distinct locator (or an invalid one) is left out, so it can never be resolved.
export function buildUiBindingIndex(pilotEvidence, index) {
  const byTraceId = new Map();
  for (const consumer of pilotEvidence?.workspace?.httpConsumers || []) {
    if (consumer?.verificationState !== 'CONFIRMED') continue;
    for (const element of consumer.traceElements || []) {
      if (element?.runtimeLocator === undefined || !index.byTraceId.has(element.traceId)) continue;
      const serialized = validRuntimeLocator(element.runtimeLocator) ? JSON.stringify(element.runtimeLocator) : null;
      const entry = byTraceId.get(element.traceId) || new Set();
      entry.add(serialized);
      byTraceId.set(element.traceId, entry);
    }
  }
  const bindings = [];
  let rejected = 0;
  for (const traceId of [...byTraceId.keys()].sort()) {
    const locators = [...byTraceId.get(traceId)];
    if (locators.length !== 1 || locators[0] === null) { rejected += 1; continue; }
    bindings.push(`{"locator":${locators[0]},"traceId":"${traceId}"}`);
  }
  return { bindings, rejected };
}

// BANK V12.6: the static structural locator set rides on the same authenticated
// response. It is the server's set, byte for byte: the browser recomputes the
// SHA-256 of the exact array it received and refuses a mismatch.
export function uiBindingsResponse(uiIndex, snapshotSha256, staticIndex = EMPTY_STATIC_INDEX) {
  const body = `{"bindings":[${uiIndex.bindings.join(',')}],"schemaVersion":"${UI_BINDINGS_SCHEMA}","snapshotSha256":${JSON.stringify(snapshotSha256)},` +
    `"staticLocatorSetSha256":"${staticIndex.setSha256}","staticLocators":${staticIndex.setJson}}`;
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}

// ------------------------------------------------------------------- BANK V12.6
// Static interaction locators of server-rendered views (Razor / static HTML). Each
// evidence record carries the internal source anchor; only the structural locator
// and its opaque locatorId are served. A structural match is never a traceId and
// never reaches the evidence slice: source-chain confirmation stays UNVERIFIED
// without deployed-build authority.
export const STATIC_LOCATOR_SET_SCHEMA = 'trace.pilot.static-locator-set/1';
// Aligned with the TRACE Browser's bound for this endpoint.
export const UI_BINDINGS_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const STATIC_LOCATOR_MAX = 60000;
const STATIC_ACTIONS = new Set(['BUTTON', 'SUBMIT_INPUT', 'BUTTON_INPUT', 'LINK', 'BOUND_ELEMENT']);
const STATIC_BINDINGS = new Set(['INLINE_ONCLICK', 'JQUERY_DIRECT', 'JQUERY_DELEGATED', 'DOM_DIRECT']);
const STATIC_ID = /^[A-Za-z][A-Za-z0-9_:.-]{0,127}$/u;
const STATIC_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/u;
const STATIC_TYPE = /^[A-Za-z]{1,16}$/u;
const STATIC_TAG = /^[a-z][a-z0-9-]{0,31}$/u;
const HEX64 = /^[a-f0-9]{64}$/u;
const EMPTY_SET_JSON = '[]';
const sha256Hex = text => createHash('sha256').update(text, 'utf8').digest('hex');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const EMPTY_STATIC_INDEX = Object.freeze({ state: 'ABSENT', setJson: EMPTY_SET_JSON, setSha256: sha256Hex(EMPTY_SET_JSON),
  count: 0, rejected: 0, rejectedByReason: {}, breakdown: {} });

const sortedKeys = value => Object.keys(value).sort().join(',');

export function validStaticLocator(locator) {
  if (!locator || typeof locator !== 'object' || Array.isArray(locator) ||
      sortedKeys(locator) !== 'action,ancestry,attributes,binding,href,onclickSha256,tag') return false;
  if (!STATIC_ACTIONS.has(locator.action) || !STATIC_TAG.test(locator.tag || '') || typeof locator.href !== 'boolean') return false;
  if (locator.binding !== null && !STATIC_BINDINGS.has(locator.binding)) return false;
  if (locator.onclickSha256 !== null && !HEX64.test(locator.onclickSha256 || '')) return false;
  if ((locator.binding === 'INLINE_ONCLICK') !== (locator.onclickSha256 !== null)) return false;
  if (locator.action === 'BOUND_ELEMENT' && locator.binding === null) return false;
  if ((locator.action === 'LINK') !== locator.href || (locator.action === 'LINK' && locator.tag !== 'a')) return false;
  if (locator.action === 'BUTTON' && locator.tag !== 'button') return false;
  if ((locator.action === 'SUBMIT_INPUT' || locator.action === 'BUTTON_INPUT') && locator.tag !== 'input') return false;
  const attributes = locator.attributes;
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return false;
  for (const [name, value] of Object.entries(attributes)) {
    const grammar = name === 'id' ? STATIC_ID : name === 'name' ? STATIC_NAME : name === 'type' ? STATIC_TYPE : null;
    if (!grammar || typeof value !== 'string' || !grammar.test(value)) return false;
  }
  if (['JQUERY_DIRECT', 'JQUERY_DELEGATED', 'DOM_DIRECT'].includes(locator.binding) && attributes.id === undefined) return false;
  const ancestry = locator.ancestry;
  if (ancestry !== null) {
    if (!ancestry || typeof ancestry !== 'object' || Array.isArray(ancestry) || sortedKeys(ancestry) !== 'anchorId,anchorTag,tags' ||
        !STATIC_ID.test(ancestry.anchorId || '') || !STATIC_TAG.test(ancestry.anchorTag || '') ||
        !Array.isArray(ancestry.tags) || ancestry.tags.length > 6 || !ancestry.tags.every(tag => typeof tag === 'string' && STATIC_TAG.test(tag))) return false;
    if (attributes.id !== undefined || attributes.name !== undefined || locator.onclickSha256 !== null) return false;
  } else if (attributes.id === undefined && attributes.name === undefined && locator.onclickSha256 === null) {
    // Nothing discriminating: never served.
    return false;
  }
  return true;
}

// Evidence record: exact authority binding to the pinned snapshot the server proved.
function staticRecordAuthorityValid(record, authority) {
  const anchor = record?.sourceAnchor;
  if (authority?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !HEX64.test(authority.snapshotSha256 || '') ||
      anchor?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || anchor.snapshotSha256 !== authority.snapshotSha256 || anchor.commitHash !== null) return false;
  const repository = authority.repositories?.find(item => item.repositoryId === record.repoId);
  const file = repository?.files?.find(item => item.relativePath === anchor.file);
  return !!file && file.contentSha256 === anchor.sourceSha256 && /\.(?:cshtml|html?)$/iu.test(anchor.file) &&
    Number.isInteger(anchor.line) && anchor.line >= 1 && Number.isInteger(anchor.column) && anchor.column >= 0;
}

export function buildStaticLocatorIndex(pilotEvidence) {
  const set = pilotEvidence?.workspace?.staticInteractionLocators;
  if (set === undefined) return EMPTY_STATIC_INDEX;
  const rejectedByReason = {};
  const reject = (reason, count = 1) => { if (count > 0) rejectedByReason[reason] = (rejectedByReason[reason] || 0) + count; };
  const total = () => Object.values(rejectedByReason).reduce((a, b) => a + b, 0);
  const sortedReasons = () => Object.fromEntries(Object.entries(rejectedByReason).sort(([a], [b]) => byText(a, b)));
  if (!set || typeof set !== 'object' || set.schemaVersion !== STATIC_LOCATOR_SET_SCHEMA || !Array.isArray(set.locators) ||
      !set.rejected || typeof set.rejected !== 'object' || Array.isArray(set.rejected)) {
    reject('RUNTIME_LOCATOR_SET_MALFORMED');
    return { ...EMPTY_STATIC_INDEX, state: 'REJECTED', rejected: total(), rejectedByReason: sortedReasons() };
  }
  // Analysis-time rejections (exact reason codes, counts only).
  for (const [reason, count] of Object.entries(set.rejected)) {
    if (/^RUNTIME_LOCATOR_[A-Z_]{1,64}$/u.test(reason) && Number.isInteger(count) && count >= 0) reject(reason, count);
    else reject('RUNTIME_LOCATOR_SET_MALFORMED');
  }
  const authority = pilotEvidence.workspace.authority;
  const byId = new Map();
  for (const record of set.locators) {
    if (!record || typeof record !== 'object' || !HEX64.test(record.locatorId || '') || typeof record.repoId !== 'string' ||
        !validStaticLocator(record.locator) || !['RAZOR', 'HTML'].includes(record.viewKind) || typeof record.mvcTagHelper !== 'boolean') {
      reject('RUNTIME_LOCATOR_MALFORMED');
      continue;
    }
    if (!staticRecordAuthorityValid(record, authority)) { reject('RUNTIME_LOCATOR_SOURCE_AUTHORITY_UNVERIFIED'); continue; }
    byId.set(record.locatorId, [...(byId.get(record.locatorId) || []), record]);
  }
  const accepted = [];
  for (const [locatorId, records] of [...byId].sort(([a], [b]) => byText(a, b))) {
    // Two records claiming one identity cannot both be authoritative.
    if (records.length !== 1) { reject('RUNTIME_LOCATOR_IDENTITY_CONFLICT', records.length); continue; }
    accepted.push({ locatorId, record: records[0] });
  }
  if (accepted.length > STATIC_LOCATOR_MAX) {
    reject('RUNTIME_LOCATOR_SET_TOO_LARGE', accepted.length);
    return { ...EMPTY_STATIC_INDEX, state: 'REJECTED', rejected: total(), rejectedByReason: sortedReasons() };
  }
  const key = value => JSON.stringify(value);
  // Fixed key order; exactly the fields the browser validator allows.
  const serialize = ({ locatorId, record }) => {
    const l = record.locator;
    const attributes = Object.keys(l.attributes).sort().map(name => `${key(name)}:${key(l.attributes[name])}`).join(',');
    const ancestry = l.ancestry === null ? 'null'
      : `{"anchorId":${key(l.ancestry.anchorId)},"anchorTag":${key(l.ancestry.anchorTag)},"tags":[${l.ancestry.tags.map(key).join(',')}]}`;
    return `{"locator":{"action":${key(l.action)},"ancestry":${ancestry},"attributes":{${attributes}},"binding":${key(l.binding)},` +
      `"href":${l.href},"onclickSha256":${key(l.onclickSha256)},"tag":${key(l.tag)}},"locatorId":${key(locatorId)}}`;
  };
  const setJson = `[${accepted.map(serialize).join(',')}]`;
  const count = predicate => accepted.filter(({ record }) => predicate(record)).length;
  const breakdown = {
    razor: count(r => r.viewKind === 'RAZOR'), html: count(r => r.viewKind === 'HTML'), mvc: count(r => r.mvcTagHelper),
    button: count(r => r.locator.action === 'BUTTON'), submitInput: count(r => r.locator.action === 'SUBMIT_INPUT'),
    buttonInput: count(r => r.locator.action === 'BUTTON_INPUT'), link: count(r => r.locator.action === 'LINK'),
    boundElement: count(r => r.locator.action === 'BOUND_ELEMENT'),
    inlineOnclick: count(r => r.locator.binding === 'INLINE_ONCLICK'), jqueryDirect: count(r => r.locator.binding === 'JQUERY_DIRECT'),
    jqueryDelegated: count(r => r.locator.binding === 'JQUERY_DELEGATED'), domDirect: count(r => r.locator.binding === 'DOM_DIRECT'),
    ancestry: count(r => r.locator.ancestry !== null)
  };
  return { state: 'READY', setJson, setSha256: sha256Hex(setJson), count: accepted.length,
    rejected: total(), rejectedByReason: sortedReasons(), breakdown };
}

// Counts only (no ids, names, paths or URLs): startup status and diagnostics.
export function runtimeLocatorStatus(uiIndex, staticIndex) {
  return { count: uiIndex.bindings.length + staticIndex.count, rejected: uiIndex.rejected + staticIndex.rejected,
    httpProven: uiIndex.bindings.length, httpRejected: uiIndex.rejected,
    static: { state: staticIndex.state, count: staticIndex.count, rejected: staticIndex.rejected, setSha256: staticIndex.setSha256,
      ...staticIndex.breakdown, rejectedByReason: staticIndex.rejectedByReason } };
}

// Exact query grammar; anything else (extra parameters, encoding tricks, other
// lengths) is rejected before any lookup.
export function parseInteractionQuery(url) {
  if (typeof url !== 'string' || url.length > INTERACTION_LIMITS.MAX_QUERY_URL_LENGTH) return null;
  const match = QUERY.exec(url);
  return match ? match[1] : null;
}

// Deterministic bounded response body for one traceId. The embedded pilotEvidence
// is a bridge-only slice with the same shape V8 buildPilotTraceResult reads.
export function interactionResponse(index, traceId, evidenceSha256) {
  const entry = index.byTraceId.get(traceId);
  const matchCount = entry ? entry.count : 0;
  const list = `[${entry ? entry.items.join(',') : ''}]`;
  const bridge = index.graphMode ? `{"bindings":[],"interactionGraphs":${list}}` : `{"bindings":${list}}`;
  const body = `{"evidenceSha256":${JSON.stringify(evidenceSha256)},"matchCount":${matchCount},` +
    `"pilotEvidence":{"bridge":${bridge},"schemaVersion":"trace.real-bank-pilot/1"},` +
    `"schemaVersion":${JSON.stringify(INTERACTION_SLICE_SCHEMA)},"traceId":${JSON.stringify(traceId)}}`;
  return { body, matchCount, returned: entry ? entry.items.length : 0 };
}

// ------------------------------------------------------------------- V12.7-A3
// Template origin candidates of the analyzed snapshot (workspace.templateOriginIndex).
// The TRACE Browser decides TEMPLATE BINDING itself from this set and from the
// document-start closure's authenticated runtime facts; nothing the page reports
// names a source path, span or candidate. Uniqueness is only meaningful over the
// COMPLETE set, so one malformed or unauthoritative record rejects the whole index:
// dropping a record could make another candidate falsely unique.
export const TEMPLATE_ORIGINS_PATH = '/__trace/template-origins';
export const TEMPLATE_ORIGINS_SCHEMA = 'trace.pilot.template-origins/1';
export const TEMPLATE_ORIGINS_MAX_CANDIDATES = 250000;
export const TEMPLATE_ORIGINS_MAX_BYTES = 64 * 1024 * 1024;
const TEMPLATE_ORIGIN_INDEX_SCHEMA = 'trace.pilot.template-origin-index/1';
const TEMPLATE_EMISSION_MODEL = 'trace.a3.emission-model/1';
const A3_CLASS_REASON = new Map([['LITERAL', null], ['IDENTITY_TRANSFORM',null], ['DYNAMIC_ATTRIBUTE', 'UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4'],
  ['TRANSFORM', 'UNVERIFIED_TEMPLATE_TRANSFORM'], ['PARSER_REPAIR', 'UNVERIFIED_PARSER_REPAIR']]);
const A3_ATTRIBUTE_NAME = /^[a-z_:][a-z0-9_:.-]{0,127}$/u;
const A3_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;
const A3_EMITTER_TAG = /^(?:\*|[a-z][a-z0-9-]{0,31})$/u;
const A3_MARKUP = /\.(?:cshtml|html?)$/iu;
export const EMPTY_TEMPLATE_ORIGIN_INDEX = Object.freeze({ state: 'ABSENT', reason: 'TEMPLATE_ORIGIN_INDEX_ABSENT', setJson: null, setSha256: null,
  counts: {} });

const isPosition = value => value && typeof value === 'object' && !Array.isArray(value) && sortedKeys(value) === 'column,line' &&
  Number.isInteger(value.line) && value.line >= 1 && Number.isInteger(value.column) && value.column >= 0;

function authorityFile(authority, repoId, file) {
  const repository = authority?.repositories?.find(item => item.repositoryId === repoId);
  return repository?.files?.find(item => item.relativePath === file) || null;
}

function validTemplateCandidate(candidate, authority) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
      sortedKeys(candidate) !== 'attributes,candidateClass,candidateId,details,elementEnd,end,file,inLoop,openAttributes,reason,repoId,sourceSha256,start,staticLocatorId,tag,templateKind') return false;
  if (!HEX64.test(candidate.candidateId || '') || typeof candidate.repoId !== 'string' || typeof candidate.file !== 'string' || !A3_MARKUP.test(candidate.file)) return false;
  const file = authorityFile(authority, candidate.repoId, candidate.file);
  if (!file || file.contentSha256 !== candidate.sourceSha256) return false;
  if (candidate.templateKind !== (/\.cshtml$/iu.test(candidate.file) ? 'RAZOR' : 'HTML')) return false;
  if (!STATIC_TAG.test(candidate.tag || '') || !A3_CLASS_REASON.has(candidate.candidateClass) || candidate.reason !== A3_CLASS_REASON.get(candidate.candidateClass)) return false;
  if (!Array.isArray(candidate.details) || !candidate.details.every(item => typeof item === 'string' && A3_CODE.test(item))) return false;
  if (!isPosition(candidate.start) || !isPosition(candidate.end) || (candidate.elementEnd !== null && !isPosition(candidate.elementEnd))) return false;
  if (candidate.end.line < candidate.start.line || (candidate.end.line === candidate.start.line && candidate.end.column <= candidate.start.column)) return false;
  if (typeof candidate.openAttributes !== 'boolean' || typeof candidate.inLoop !== 'boolean') return false;
  if (candidate.staticLocatorId !== null && !HEX64.test(candidate.staticLocatorId || '')) return false;
  if (!Array.isArray(candidate.attributes) || candidate.attributes.length > 256) return false;
  if(candidate.candidateClass==='IDENTITY_TRANSFORM' && (candidate.openAttributes || !['a','form'].includes(candidate.tag) ||
      !candidate.attributes.some(([name,hash,required])=>name===(candidate.tag==='a'?'href':'action') && hash===null && required===(candidate.tag==='a'?1:0)) ||
      candidate.attributes.some(([name,hash,required])=>name!==(candidate.tag==='a'?'href':'action') && (hash===null||required!==1)))) return false;
  const names = new Set();
  for (const attribute of candidate.attributes) {
    if (!Array.isArray(attribute) || attribute.length !== 3 || typeof attribute[0] !== 'string' || names.has(attribute[0]) ||
        (attribute[1] !== null && !HEX64.test(attribute[1] || '')) || (attribute[2] !== 0 && attribute[2] !== 1)) return false;
    names.add(attribute[0]);
    // An exact candidate names only attributes the host can compare exactly.
    if (!candidate.openAttributes && !A3_ATTRIBUTE_NAME.test(attribute[0])) return false;
    if (candidate.candidateClass === 'LITERAL' && (attribute[1] === null || attribute[2] !== 1)) return false;
  }
  return true;
}

export function buildTemplateOriginServedIndex(pilotEvidence, readSource, sourceAuthority) {
  const index = pilotEvidence?.workspace?.templateOriginIndex;
  if (index === undefined) return EMPTY_TEMPLATE_ORIGIN_INDEX;
  const authority = pilotEvidence.workspace.authority;
  const rejectAll = reason => ({ ...EMPTY_TEMPLATE_ORIGIN_INDEX, state: 'REJECTED', reason });
  if (!index || typeof index !== 'object' || index.schemaVersion !== TEMPLATE_ORIGIN_INDEX_SCHEMA || index.emissionModelVersion !== TEMPLATE_EMISSION_MODEL ||
      !Array.isArray(index.candidates) || !Array.isArray(index.emitters) || !Array.isArray(index.guards) || !Array.isArray(index.templateFiles)) {
    return rejectAll('TEMPLATE_ORIGIN_INDEX_MALFORMED');
  }
  if (authority?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !HEX64.test(authority.snapshotSha256 || '')) return rejectAll('TEMPLATE_ORIGIN_AUTHORITY_UNVERIFIED');
  if (sourceAuthority && (sourceAuthority.snapshotSha256!==authority.snapshotSha256 ||
      JSON.stringify(sourceAuthority.repositories)!==JSON.stringify(authority.repositories))) return rejectAll('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  if (index.candidates.length > TEMPLATE_ORIGINS_MAX_CANDIDATES) return rejectAll('TEMPLATE_ORIGIN_INDEX_TOO_LARGE');
  // Every analyzed template file must still be exactly the pinned snapshot file.
  for (const item of index.templateFiles) {
    const file = item && typeof item === 'object' ? authorityFile(authority, item.repoId, item.file) : null;
    if (!file || file.contentSha256 !== item.sourceSha256 || !['RAZOR', 'HTML'].includes(item.templateKind) || typeof item.nestingExact !== 'boolean') {
      return rejectAll('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
    }
  }
  const ids = new Set();
  for (const candidate of index.candidates) {
    if (!validTemplateCandidate(candidate, authority)) return rejectAll('TEMPLATE_ORIGIN_CANDIDATE_MALFORMED');
    if (ids.has(candidate.candidateId)) return rejectAll('TEMPLATE_ORIGIN_IDENTITY_CONFLICT');
    ids.add(candidate.candidateId);
  }
  const emitterTags = new Map();
  for (const emitter of index.emitters) {
    if (!emitter || typeof emitter !== 'object' || sortedKeys(emitter) !== 'column,detail,file,line,reason,repoId,tags' ||
        !authorityFile(authority, emitter.repoId, emitter.file) || !Number.isInteger(emitter.line) || emitter.line < 1 ||
        !Number.isInteger(emitter.column) || emitter.column < 0 || emitter.reason !== 'UNVERIFIED_TEMPLATE_TRANSFORM' || !A3_CODE.test(emitter.detail || '') ||
        !Array.isArray(emitter.tags) || emitter.tags.length === 0 || !emitter.tags.every(tag => typeof tag === 'string' && A3_EMITTER_TAG.test(tag))) {
      return rejectAll('TEMPLATE_ORIGIN_EMITTER_MALFORMED');
    }
    for (const tag of new Set(emitter.tags)) emitterTags.set(tag, (emitterTags.get(tag) || 0) + 1);
  }
  const guards = new Map();
  for (const item of index.guards) {
    if (!item || typeof item !== 'object' || sortedKeys(item) !== 'file,reason,repoId' || !authorityFile(authority, item.repoId, item.file) || !A3_CODE.test(item.reason || '')) {
      return rejectAll('TEMPLATE_ORIGIN_GUARD_MALFORMED');
    }
    guards.set(item.reason, (guards.get(item.reason) || 0) + 1);
  }
  // D-008: independent source semantics before the projection becomes authority.
  // An omitted emitter or repaired outer receipt cannot erase this veto.
  let independentVetoCount=0;
  try {
    const independent=verifyRazorRawClosure(authority,index,readSource);
    if (independent.length && !emitterTags.has('*') && guards.size===0) {
      emitterTags.set('*',independent.length); independentVetoCount=independent.length;
    }
  } catch {
    return rejectAll('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  }
  // Browser projection: fixed key order and compact arrays. Paths are
  // repo-relative; attribute values exist only as the analyzer's SHA-256 digests.
  const key = value => JSON.stringify(value);
  const files = [...new Map(index.candidates.map(item => [`${item.repoId}\0${item.file}`, item])).values()]
    .sort((a, b) => byText(`${a.repoId}\0${a.file}`, `${b.repoId}\0${b.file}`));
  const fileIndex = new Map(files.map((item, position) => [`${item.repoId}\0${item.file}`, position]));
  const candidates = [...index.candidates].sort((a, b) => byText(a.candidateId, b.candidateId)).map(item => {
    const attributes = item.openAttributes ? [] : item.attributes;
    return `[${key(item.candidateId)},${fileIndex.get(`${item.repoId}\0${item.file}`)},${key(item.tag)},${key(item.candidateClass)},` +
      `${item.openAttributes ? 1 : 0},${item.inLoop ? 1 : 0},${item.start.line},${item.start.column},${item.end.line},${item.end.column},` +
      `${key(item.staticLocatorId)},[${attributes.map(attribute => `[${key(attribute[0])},${key(attribute[1])},${attribute[2]}]`).join(',')}]]`;
  });
  const pairs = map => [...map].sort(([a], [b]) => byText(a, b)).map(([name, count]) => `[${key(name)},${count}]`).join(',');
  const setJson = `{"candidates":[${candidates.join(',')}],"emissionModelVersion":${key(TEMPLATE_EMISSION_MODEL)},"emitterTags":[${pairs(emitterTags)}],` +
    `"files":[${files.map(item => `[${key(item.repoId)},${key(item.file)},${key(item.templateKind)},${key(item.sourceSha256)}]`).join(',')}],` +
    `"guards":[${pairs(guards)}],"snapshotSha256":${key(authority.snapshotSha256)}}`;
  if (Buffer.byteLength(setJson, 'utf8') > TEMPLATE_ORIGINS_MAX_BYTES - 512) return rejectAll('TEMPLATE_ORIGIN_INDEX_TOO_LARGE');
  const count = name => index.candidates.filter(item => item.candidateClass === name).length;
  return { state: 'READY', reason: null, setJson, setSha256: sha256Hex(setJson),
    counts: { candidates: index.candidates.length, literal: count('LITERAL')+count('IDENTITY_TRANSFORM'), dynamicAttribute: count('DYNAMIC_ATTRIBUTE'), transform: count('TRANSFORM'),
      parserRepair: count('PARSER_REPAIR'), emitters: index.emitters.length+independentVetoCount, guards: index.guards.length, templateFiles: index.templateFiles.length } };
}

// Always answered with the state: READY carries the set and its receipt; an absent
// or rejected index is an explicit state, never an empty set that looks complete.
export function templateOriginsResponse(served) {
  const body = served.state === 'READY'
    ? `{"schemaVersion":${JSON.stringify(TEMPLATE_ORIGINS_SCHEMA)},"set":${served.setJson},"setSha256":${JSON.stringify(served.setSha256)},"state":"READY"}`
    : `{"reason":${JSON.stringify(served.reason)},"schemaVersion":${JSON.stringify(TEMPLATE_ORIGINS_SCHEMA)},"state":${JSON.stringify(served.state)}}`;
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}

// Counts and state only (startup status / diagnostics).
export function templateOriginStatus(served) {
  return { state: served.state, reason: served.reason, setSha256: served.setSha256, ...served.counts };
}

// ------------------------------------------------------------------- V12.7-A4
// Source attribute definitions of every A3 candidate (workspace.attributeOriginIndex).
// The TRACE Browser decides DYNAMIC ATTRIBUTE provenance itself from this set, the
// A3 set it is bound to (templateSetSha256) and the document-start closure's
// authenticated runtime facts. The index must describe EXACTLY the A3 candidate
// set: a missing record, a changed span, a changed syntax class or a removed
// duplicate could make an unverified attribute look provable, so one bad record
// rejects the whole index.
export const ATTRIBUTE_ORIGINS_PATH = '/__trace/attribute-origins';
export const ATTRIBUTE_ORIGINS_SCHEMA = 'trace.pilot.attribute-origins/1';
export const ATTRIBUTE_ORIGINS_MAX_BYTES = 64 * 1024 * 1024;
const ATTRIBUTE_ORIGIN_INDEX_SCHEMA = 'trace.pilot.attribute-origin-index/1';
const ATTRIBUTE_GRAMMAR = 'trace.a4.attribute-grammar/1';
const A4_SYNTAX = new Set(['LITERAL', 'RAZOR_MEMBER', 'RAZOR_EXPLICIT', 'RAZOR_MIXED', 'RAZOR_OTHER']);
const A4_QUOTES = new Set(['"', '\'', 'UNQUOTED', 'NONE']);
const A4_CANDIDATE_FLAGS = 15;
const A4_ATTRIBUTE_FLAGS = 1 | 2 | 4 | 8 | 16;
const A4_MAX_ATTRIBUTES = 256;
export const EMPTY_ATTRIBUTE_ORIGIN_INDEX = Object.freeze({ state: 'ABSENT', reason: 'ATTRIBUTE_ORIGIN_INDEX_ABSENT', setJson: null, setSha256: null,
  counts: {} });

const positionBefore = (a, b) => a.line < b.line || (a.line === b.line && a.column <= b.column);

function validAttributeRecord(record, template) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      sortedKeys(record) !== 'attributes,candidateId,file,flags,repoId,sourceSha256,tag') return false;
  if (record.repoId !== template.repoId || record.file !== template.file || record.sourceSha256 !== template.sourceSha256 || record.tag !== template.tag) return false;
  if (!Number.isInteger(record.flags) || record.flags < 0 || (record.flags & ~A4_CANDIDATE_FLAGS) !== 0) return false;
  if (!Array.isArray(record.attributes) || record.attributes.length > A4_MAX_ATTRIBUTES) return false;
  const occurrences = new Map();
  for (const attribute of record.attributes) {
    if (!attribute || typeof attribute !== 'object' || Array.isArray(attribute) ||
        sortedKeys(attribute) !== 'end,flags,name,occurrences,quote,start,syntax,valueEnd,valueStart') return false;
    if (typeof attribute.name !== 'string' || !A3_ATTRIBUTE_NAME.test(attribute.name) || !A4_SYNTAX.has(attribute.syntax) || !A4_QUOTES.has(attribute.quote)) return false;
    if (!Number.isInteger(attribute.flags) || attribute.flags < 0 || (attribute.flags & ~A4_ATTRIBUTE_FLAGS) !== 0) return false;
    if (!Number.isInteger(attribute.occurrences) || attribute.occurrences < 1) return false;
    if (!isPosition(attribute.start) || !isPosition(attribute.end) || !positionBefore(attribute.start, attribute.end) ||
        attribute.start.line === attribute.end.line && attribute.start.column === attribute.end.column) return false;
    // Every definition lies inside the candidate's exact start-tag span.
    if (!positionBefore(template.start, attribute.start) || !positionBefore(attribute.end, template.end)) return false;
    const valueless = attribute.quote === 'NONE';
    if (valueless !== (attribute.valueStart === null) || valueless !== (attribute.valueEnd === null)) return false;
    if (!valueless && (!isPosition(attribute.valueStart) || !isPosition(attribute.valueEnd) || !positionBefore(attribute.start, attribute.valueStart) ||
        !positionBefore(attribute.valueStart, attribute.valueEnd) || !positionBefore(attribute.valueEnd, attribute.end))) return false;
    if (valueless && attribute.syntax !== 'LITERAL') return false;
    occurrences.set(attribute.name, (occurrences.get(attribute.name) || 0) + 1);
  }
  // The duplicate count is the count in this very list: a dropped twin is visible.
  if (!record.attributes.every(attribute => attribute.occurrences === occurrences.get(attribute.name))) return false;
  // Anchorable A3 classes describe the same attribute names. A3 reads the first
  // definition of each name (the tokenizer keeps the first): for a LITERAL
  // candidate every first definition is literal, for DYNAMIC_ATTRIBUTE one is not.
  if (template.candidateClass === 'LITERAL' || template.candidateClass === 'DYNAMIC_ATTRIBUTE') {
    const names = [...occurrences.keys()].sort(byText).join('\0');
    if (names !== template.attributes.map(item => item[0]).sort(byText).join('\0')) return false;
    const first = [...new Map([...record.attributes].reverse().map(item => [item.name, item])).values()];
    if (template.candidateClass === 'LITERAL' && first.some(item => item.syntax !== 'LITERAL')) return false;
    if (template.candidateClass === 'DYNAMIC_ATTRIBUTE' && !first.some(item => item.syntax !== 'LITERAL')) return false;
  }
  return true;
}

/**
 * Validates and projects the attribute origin index. `templateServed` is the
 * READY A3 projection of the same evidence: the A4 set carries its receipt so the
 * browser can refuse an A4 set for any other A3 set.
 */
export function buildAttributeOriginServedIndex(pilotEvidence, templateServed) {
  const index = pilotEvidence?.workspace?.attributeOriginIndex;
  if (index === undefined) return EMPTY_ATTRIBUTE_ORIGIN_INDEX;
  const rejectAll = reason => ({ ...EMPTY_ATTRIBUTE_ORIGIN_INDEX, state: 'REJECTED', reason });
  if (!index || typeof index !== 'object' || index.schemaVersion !== ATTRIBUTE_ORIGIN_INDEX_SCHEMA || index.grammarVersion !== ATTRIBUTE_GRAMMAR ||
      !Array.isArray(index.candidates) || !Array.isArray(index.guards) || !HEX64.test(index.candidateSetSha256 || '')) {
    return rejectAll('ATTRIBUTE_ORIGIN_INDEX_MALFORMED');
  }
  // Without the exact A3 set there is no template anchor to describe.
  if (templateServed?.state !== 'READY' || !HEX64.test(templateServed.setSha256 || '')) return rejectAll('ATTRIBUTE_ORIGIN_TEMPLATE_SET_UNAVAILABLE');
  const authority = pilotEvidence.workspace.authority;
  const templates = new Map(pilotEvidence.workspace.templateOriginIndex.candidates.map(item => [item.candidateId, item]));
  if (index.candidates.length !== templates.size) return rejectAll('ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
  const ids = new Set();
  let previous = null;
  for (const record of index.candidates) {
    const template = record && typeof record === 'object' ? templates.get(record.candidateId) : undefined;
    if (template === undefined || ids.has(record.candidateId) || (previous !== null && byText(previous, record.candidateId) >= 0)) {
      return rejectAll('ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
    }
    ids.add(record.candidateId);
    previous = record.candidateId;
    if (!validAttributeRecord(record, template)) return rejectAll('ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
    const file = authorityFile(authority, record.repoId, record.file);
    if (!file || file.contentSha256 !== record.sourceSha256) return rejectAll('ATTRIBUTE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  }
  if (sha256Hex(index.candidates.map(item => item.candidateId).join('\n')) !== index.candidateSetSha256) return rejectAll('ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
  const guards = new Map();
  for (const item of index.guards) {
    if (!item || typeof item !== 'object' || sortedKeys(item) !== 'file,reason,repoId' || !authorityFile(authority, item.repoId, item.file) ||
        item.reason !== 'ATTRIBUTE_DICTIONARY_PRODUCER') {
      return rejectAll('ATTRIBUTE_ORIGIN_GUARD_MALFORMED');
    }
    guards.set(item.reason, (guards.get(item.reason) || 0) + 1);
  }
  // Browser projection: fixed order and compact arrays; names, classes and spans only.
  const key = value => JSON.stringify(value);
  const at = value => (value === null ? 'null,null' : `${value.line},${value.column}`);
  const candidates = index.candidates.map(record => `[${key(record.candidateId)},${record.flags},[` + record.attributes.map(attribute =>
    `[${key(attribute.name)},${attribute.occurrences},${key(attribute.syntax)},${key(attribute.quote)},${attribute.flags},` +
    `${at(attribute.start)},${at(attribute.end)},${at(attribute.valueStart)},${at(attribute.valueEnd)}]`).join(',') + ']]');
  const pairs = [...guards].sort(([a], [b]) => byText(a, b)).map(([name, count]) => `[${key(name)},${count}]`).join(',');
  const setJson = `{"attributeGrammar":${key(ATTRIBUTE_GRAMMAR)},"candidates":[${candidates.join(',')}],"guards":[${pairs}],` +
    `"snapshotSha256":${key(authority.snapshotSha256)},"templateSetSha256":${key(templateServed.setSha256)}}`;
  if (Buffer.byteLength(setJson, 'utf8') > ATTRIBUTE_ORIGINS_MAX_BYTES - 512) return rejectAll('ATTRIBUTE_ORIGIN_INDEX_TOO_LARGE');
  return { state: 'READY', reason: null, setJson, setSha256: sha256Hex(setJson),
    counts: { candidates: index.candidates.length, attributes: index.candidates.reduce((total, item) => total + item.attributes.length, 0),
      injectionCandidates: index.candidates.filter(item => (item.flags & 1) !== 0).length, guards: index.guards.length } };
}

export function attributeOriginsResponse(served) {
  const body = served.state === 'READY'
    ? `{"schemaVersion":${JSON.stringify(ATTRIBUTE_ORIGINS_SCHEMA)},"set":${served.setJson},"setSha256":${JSON.stringify(served.setSha256)},"state":"READY"}`
    : `{"reason":${JSON.stringify(served.reason)},"schemaVersion":${JSON.stringify(ATTRIBUTE_ORIGINS_SCHEMA)},"state":${JSON.stringify(served.state)}}`;
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}

export function attributeOriginStatus(served) {
  return { state: served.state, reason: served.reason, setSha256: served.setSha256, ...served.counts };
}

// ------------------------------------------------------------------- V12.7-A5
// JavaScript DOM-operation callsites of the analyzed snapshot
// (workspace.dynamicDomOriginIndex). The TRACE Browser instruments the SUPPORTED
// ones (and names the others) with V8 conditional breakpoints bound to scripts
// whose parsed text hashes to the analyzed file, and decides DYNAMIC DOM
// provenance itself from this set and the closure's authenticated runtime facts.
// A callsite ID is recomputed here from its own record and the snapshot: a
// changed span, operation, file, receiver or support class, a dropped competitor
// or a reordered list rejects the WHOLE set.
export const DYNAMIC_DOM_ORIGINS_PATH = '/__trace/dynamic-dom-origins';
export const DYNAMIC_DOM_ORIGINS_SCHEMA = 'trace.pilot.dynamic-dom-origins/1';
export const DYNAMIC_DOM_ORIGINS_MAX_BYTES = 64 * 1024 * 1024;
const DYNAMIC_DOM_INDEX_SCHEMA = 'trace.pilot.dynamic-dom-origin-index/1';
const DYNAMIC_DOM_GRAMMAR = 'trace.a5.dynamic-dom-grammar/1';
const DYNAMIC_DOM_ANALYZER = 'trace.a5.callsite-analyzer/1';
const DYNAMIC_DOM_CALLSITE_SCHEMA = 'trace.a5.callsite/1';
const DYNAMIC_DOM_MAX_CALLSITES = 100000;
const A5_OPERATION_CODES = new Map([['CREATE_ELEMENT', 1], ['CREATE_ELEMENT_NS', 2], ['CLONE_NODE', 3], ['TEMPLATE_CLONE', 4], ['IMPORT_NODE', 5],
  ['ADOPT_NODE', 6], ['INNER_HTML', 7], ['INSERT_ADJACENT_HTML', 8], ['APPEND_CHILD', 9], ['APPEND', 10], ['PREPEND', 11], ['BEFORE', 12], ['AFTER', 13],
  ['INSERT_BEFORE', 14], ['REPLACE_CHILD', 15], ['REPLACE_WITH', 16], ['REPLACE_CHILDREN', 17], ['INSERT_ADJACENT_ELEMENT', 18]]);
const A5_UNSUPPORTED_OPERATIONS = new Set(['OUTER_HTML', 'DOCUMENT_WRITE', 'CREATE_CONTEXTUAL_FRAGMENT', 'PARSE_FROM_STRING', 'SET_HTML_UNSAFE',
  'RANGE_INSERT_NODE', 'RANGE_SURROUND_CONTENTS', 'MOVE_BEFORE']);
const A5_SUPPORT = new Set(['SUPPORTED', 'UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT', 'UNVERIFIED_DYNAMIC_DOM_OPERATION_UNSUPPORTED',
  'UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER', 'UNVERIFIED_DYNAMIC_DOM_AMBIGUOUS']);
const A5_FORMS = new Set(['CALL', 'DOCUMENT_CALL', 'DOCUMENT_CALL_TEMPLATE_CONTENT', 'IDENT_CALL', 'TEMPLATE_CONTENT_CALL', 'STATEMENT', 'ASSIGNMENT', 'REFERENCE']);
const A5_FILE_FLAGS = new Set(['FILE_NOT_UTF8', 'FILE_TOO_LARGE', 'LINE_TERMINATOR_UNMODELED', 'LIBRARY_FILE', 'FILE_NOT_PARSED', 'FILE_WITH_STATEMENT',
  'FILE_DIRECT_EVAL', 'FILE_RESERVED_BINDING', 'FILE_SYNTAX_ERROR']);
const A5_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/u;
const A5_TAG = /^[a-zA-Z][a-zA-Z0-9-]{0,31}$/u;
const A5_URL_PATH = /^[A-Za-z0-9._~!$&()*+,;=:@%-]+(?:\/[A-Za-z0-9._~!$&()*+,;=:@%-]+)*$/u;
const A5_POSITIONS = new Set(['beforebegin', 'afterbegin', 'beforeend', 'afterend']);
export const EMPTY_DYNAMIC_DOM_ORIGIN_INDEX = Object.freeze({ state: 'ABSENT', reason: 'DYNAMIC_DOM_ORIGIN_INDEX_ABSENT', setJson: null, setSha256: null,
  counts: {} });

// Deterministic JSON with sorted keys, identical to the analyzer's canonicalJson.
function a5Canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(a5Canonical).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map(item => `${JSON.stringify(item)}:${a5Canonical(value[item])}`).join(',')}}`;
}

// Static semantics of a SUPPORTED callsite, exactly as the grammar defines them.
function validA5Target(operation, form, receiver, target) {
  const keys = target && typeof target === 'object' && !Array.isArray(target) ? sortedKeys(target) : null;
  const ident = value => typeof value === 'string' && A5_IDENTIFIER.test(value);
  const deep = value => typeof value === 'boolean';
  switch (operation) {
    case 'CREATE_ELEMENT': return form === 'DOCUMENT_CALL' && receiver === null && keys === 'tag' && A5_TAG.test(target.tag) && target.tag === target.tag.toLowerCase();
    case 'CREATE_ELEMENT_NS': return form === 'DOCUMENT_CALL' && receiver === null && keys === 'namespace,tag' && ['HTML', 'SVG', 'MATHML'].includes(target.namespace) &&
      A5_TAG.test(target.tag);
    case 'CLONE_NODE': return form === 'IDENT_CALL' && ident(receiver) && keys === 'deep' && deep(target.deep);
    case 'TEMPLATE_CLONE': return form === 'TEMPLATE_CONTENT_CALL' && ident(receiver) && keys === 'deep' && deep(target.deep);
    case 'IMPORT_NODE': return ['DOCUMENT_CALL', 'DOCUMENT_CALL_TEMPLATE_CONTENT'].includes(form) && receiver === null && keys === 'deep,source' &&
      deep(target.deep) && ident(target.source);
    case 'ADOPT_NODE': return form === 'DOCUMENT_CALL' && receiver === null && keys === 'source' && ident(target.source);
    case 'INNER_HTML': return form === 'STATEMENT' && ident(receiver) && keys === 'html' && ['LITERAL', 'IDENTIFIER'].includes(target.html);
    case 'INSERT_ADJACENT_HTML': return form === 'IDENT_CALL' && ident(receiver) && keys === 'html,position' && A5_POSITIONS.has(target.position) &&
      ['LITERAL', 'IDENTIFIER'].includes(target.html);
    case 'INSERT_ADJACENT_ELEMENT': return form === 'IDENT_CALL' && ident(receiver) && keys === 'position' && A5_POSITIONS.has(target.position);
    default:
      return A5_OPERATION_CODES.has(operation) && keys === 'arguments' && Number.isInteger(target.arguments) && target.arguments >= 1 && target.arguments <= 8 &&
        ((form === 'IDENT_CALL' && ident(receiver)) || (form === 'DOCUMENT_CALL' && receiver === null));
  }
}

export function buildDynamicDomOriginServedIndex(pilotEvidence) {
  const index = pilotEvidence?.workspace?.dynamicDomOriginIndex;
  if (index === undefined) return EMPTY_DYNAMIC_DOM_ORIGIN_INDEX;
  const authority = pilotEvidence.workspace.authority;
  const rejectAll = reason => ({ ...EMPTY_DYNAMIC_DOM_ORIGIN_INDEX, state: 'REJECTED', reason });
  if (!index || typeof index !== 'object' || index.schemaVersion !== DYNAMIC_DOM_INDEX_SCHEMA || index.grammarVersion !== DYNAMIC_DOM_GRAMMAR ||
      index.analyzerVersion !== DYNAMIC_DOM_ANALYZER || !Array.isArray(index.files) || !Array.isArray(index.callsites)) {
    return rejectAll('DYNAMIC_DOM_ORIGIN_INDEX_MALFORMED');
  }
  // An analyzer limit is explicit: never a partial set that looks complete.
  if (index.state !== 'COMPLETE') return rejectAll(A3_CODE.test(index.reason || '') ? index.reason : 'DYNAMIC_DOM_ORIGIN_INDEX_LIMIT');
  if (authority?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !HEX64.test(authority.snapshotSha256 || '')) return rejectAll('DYNAMIC_DOM_ORIGIN_AUTHORITY_UNVERIFIED');
  if (index.callsites.length > DYNAMIC_DOM_MAX_CALLSITES) return rejectAll('DYNAMIC_DOM_ORIGIN_INDEX_TOO_LARGE');
  const files = new Map();
  let previousFile = null;
  for (const item of index.files) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || sortedKeys(item) !== 'file,fileSha256,flags,repoId,servedSha256,urlPath') {
      return rejectAll('DYNAMIC_DOM_ORIGIN_FILE_MALFORMED');
    }
    const fileKey = `${item.repoId}\0${item.file}`;
    if (typeof item.repoId !== 'string' || typeof item.file !== 'string' || !/\.js$/iu.test(item.file) || files.has(fileKey) ||
        (previousFile !== null && byText(previousFile, fileKey) >= 0)) return rejectAll('DYNAMIC_DOM_ORIGIN_FILE_MALFORMED');
    previousFile = fileKey;
    // Every analyzed script is still exactly the pinned snapshot file.
    const file = authorityFile(authority, item.repoId, item.file);
    if (!file || file.contentSha256 !== item.fileSha256) return rejectAll('DYNAMIC_DOM_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
    if (!HEX64.test(item.servedSha256 || '') || (item.urlPath !== null && (typeof item.urlPath !== 'string' || !A5_URL_PATH.test(item.urlPath))) ||
        !Array.isArray(item.flags) || !item.flags.every(flag => A5_FILE_FLAGS.has(flag)) || new Set(item.flags).size !== item.flags.length ||
        item.flags.join('\0') !== [...item.flags].sort(byText).join('\0')) {
      return rejectAll('DYNAMIC_DOM_ORIGIN_FILE_MALFORMED');
    }
    files.set(fileKey, item);
  }
  let previous = null;
  for (const callsite of index.callsites) {
    if (!callsite || typeof callsite !== 'object' || Array.isArray(callsite) ||
        sortedKeys(callsite) !== 'breakAt,callsiteId,conditionKind,detail,end,file,fileSha256,form,operation,receiver,repoId,start,support,target') {
      return rejectAll('DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
    }
    if (!HEX64.test(callsite.callsiteId || '') || (previous !== null && byText(previous, callsite.callsiteId) >= 0)) return rejectAll('DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
    previous = callsite.callsiteId;
    const file = files.get(`${callsite.repoId}\0${callsite.file}`);
    if (!file || file.fileSha256 !== callsite.fileSha256) return rejectAll('DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
    const { callsiteId, ...record } = callsite;
    const identity = a5Canonical({ schemaVersion: DYNAMIC_DOM_CALLSITE_SCHEMA, analyzerVersion: DYNAMIC_DOM_ANALYZER, snapshotSha256: authority.snapshotSha256, ...record });
    if (sha256Hex(identity) !== callsiteId) return rejectAll('DYNAMIC_DOM_ORIGIN_IDENTITY_CONFLICT');
    const operation = callsite.operation;
    if (!(A5_OPERATION_CODES.has(operation) || A5_UNSUPPORTED_OPERATIONS.has(operation)) || !A5_FORMS.has(callsite.form) || !A5_SUPPORT.has(callsite.support) ||
        (callsite.detail !== null && !A3_CODE.test(callsite.detail || '')) || !isPosition(callsite.start) || !isPosition(callsite.end) ||
        !positionBefore(callsite.start, callsite.end) || (callsite.start.line === callsite.end.line && callsite.start.column === callsite.end.column) ||
        (callsite.breakAt !== null && (!isPosition(callsite.breakAt) || !positionBefore(callsite.start, callsite.breakAt) || !positionBefore(callsite.breakAt, callsite.end)))) {
      return rejectAll('DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
    }
    if (callsite.support === 'SUPPORTED') {
      // Only a clean, non-library file can hold a supported callsite.
      if (callsite.detail !== null || callsite.breakAt === null || callsite.conditionKind !== A5_OPERATION_CODES.get(operation) ||
          !validA5Target(operation, callsite.form, callsite.receiver, callsite.target) || file.flags.length !== 0) {
        return rejectAll('DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
      }
    } else if (callsite.receiver !== null || callsite.target !== null || callsite.detail === null ||
        callsite.conditionKind !== (callsite.breakAt === null ? null : 0)) {
      return rejectAll('DYNAMIC_DOM_ORIGIN_CALLSITE_MALFORMED');
    }
  }
  // Browser projection: fixed order and compact arrays. Paths are repo-relative;
  // receiver names, literal tags/positions, spans, codes and hashes only.
  const key = value => JSON.stringify(value);
  const fileList = [...files.values()];
  const fileIndex = new Map(fileList.map((item, position) => [`${item.repoId}\0${item.file}`, position]));
  const at = value => (value === null ? 'null,null' : `${value.line},${value.column}`);
  const callsites = index.callsites.map(item => `[${key(item.callsiteId)},${fileIndex.get(`${item.repoId}\0${item.file}`)},${key(item.operation)},` +
    `${key(item.form)},${key(item.support)},${key(item.detail)},${key(item.receiver)},${item.target === null ? 'null' : a5Canonical(item.target)},` +
    `${at(item.start)},${at(item.end)},${at(item.breakAt)},${item.conditionKind === null ? 'null' : item.conditionKind}]`);
  const setJson = `{"analyzerVersion":${key(DYNAMIC_DOM_ANALYZER)},"callsites":[${callsites.join(',')}],` +
    `"files":[${fileList.map(item => `[${key(item.repoId)},${key(item.file)},${key(item.fileSha256)},${key(item.servedSha256)},${key(item.urlPath)},` +
      `[${item.flags.map(key).join(',')}]]`).join(',')}],"grammarVersion":${key(DYNAMIC_DOM_GRAMMAR)},"snapshotSha256":${key(authority.snapshotSha256)}}`;
  if (Buffer.byteLength(setJson, 'utf8') > DYNAMIC_DOM_ORIGINS_MAX_BYTES - 512) return rejectAll('DYNAMIC_DOM_ORIGIN_INDEX_TOO_LARGE');
  const count = support => index.callsites.filter(item => item.support === support).length;
  return { state: 'READY', reason: null, setJson, setSha256: sha256Hex(setJson),
    counts: { files: fileList.length, callsites: index.callsites.length, supported: count('SUPPORTED'),
      framework: count('UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER'), sourceArgument: count('UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT'),
      unsupported: count('UNVERIFIED_DYNAMIC_DOM_OPERATION_UNSUPPORTED') } };
}

// Always answered with the state: READY carries the set and its receipt.
export function dynamicDomOriginsResponse(served) {
  const body = served.state === 'READY'
    ? `{"schemaVersion":${JSON.stringify(DYNAMIC_DOM_ORIGINS_SCHEMA)},"set":${served.setJson},"setSha256":${JSON.stringify(served.setSha256)},"state":"READY"}`
    : `{"reason":${JSON.stringify(served.reason)},"schemaVersion":${JSON.stringify(DYNAMIC_DOM_ORIGINS_SCHEMA)},"state":${JSON.stringify(served.state)}}`;
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}

// Counts and state only (startup status / diagnostics).
export function dynamicDomOriginStatus(served) {
  return { state: served.state, reason: served.reason, setSha256: served.setSha256, ...served.counts };
}

// V12.7-A6: a separate whole-set receipt for direct fetch callsites. It is
// structural source authority only; interaction causality is decided by the
// TRACE Browser from its own authenticated runtime stream.
export const NETWORK_CAUSALITY_PATH = '/__trace/network-causality';
export const NETWORK_CAUSALITY_SCHEMA = 'trace.pilot.network-causality/1';
export const NETWORK_CAUSALITY_MAX_BYTES = 64 * 1024 * 1024;
export const EMPTY_NETWORK_CAUSALITY = Object.freeze({ state: 'ABSENT', reason: 'NETWORK_CAUSALITY_INDEX_ABSENT', setJson: null, setSha256: null,
  counts: {} });
const A6_INDEX_SCHEMA = 'trace.pilot.network-causality-index/1';
const A6_GRAMMAR = 'trace.a6.direct-fetch-grammar/1';
const A6_ANALYZER = 'trace.a6.fetch-callsite-analyzer/1';
const A6_SITE_SCHEMA = 'trace.a6.network-callsite/1';
const A6_PATH = /^\/(?:[A-Za-z][A-Za-z_-]{0,63})(?:\/[A-Za-z][A-Za-z_-]{0,63})*$/u;
const A6_FLAGS = new Set(['FILE_NOT_UTF8', 'FILE_TOO_LARGE', 'LIBRARY_FILE', 'FILE_URL_UNMODELED', 'FILE_SYNTAX_ERROR',
  'LINE_TERMINATOR_UNMODELED', 'FILE_WITH_STATEMENT', 'FILE_DIRECT_EVAL', 'FILE_RESERVED_BINDING']);

export function buildNetworkCausalityServedIndex(pilotEvidence) {
  const index = pilotEvidence?.workspace?.networkCausalityIndex;
  if (index === undefined) return EMPTY_NETWORK_CAUSALITY;
  const reject = reason => ({ ...EMPTY_NETWORK_CAUSALITY, state: 'REJECTED', reason });
  const authority = pilotEvidence.workspace.authority;
  if (!index || sortedKeys(index) !== 'analyzerVersion,callsites,files,grammarVersion,reason,schemaVersion,state' ||
      index.schemaVersion !== A6_INDEX_SCHEMA || index.grammarVersion !== A6_GRAMMAR || index.analyzerVersion !== A6_ANALYZER ||
      !Array.isArray(index.files) || !Array.isArray(index.callsites)) return reject('NETWORK_CAUSALITY_INDEX_MALFORMED');
  if (index.state !== 'COMPLETE') return reject(A3_CODE.test(index.reason || '') ? index.reason : 'NETWORK_CAUSALITY_INDEX_LIMIT');
  if (authority?.authorityKind !== 'LOCAL_WORKTREE_SNAPSHOT' || !HEX64.test(authority.snapshotSha256 || '') ||
      index.files.length > 20000 || index.callsites.length > 100000) return reject('NETWORK_CAUSALITY_AUTHORITY_UNVERIFIED');
  const files = new Map();
  let previousFile = null;
  for (const file of index.files) {
    if (!file || sortedKeys(file) !== 'file,fileSha256,flags,repoId,servedSha256,urlPath' ||
        typeof file.repoId !== 'string' || typeof file.file !== 'string' || !/\.js$/iu.test(file.file) ||
        !HEX64.test(file.fileSha256 || '') || !HEX64.test(file.servedSha256 || '') ||
        (file.urlPath !== null && (typeof file.urlPath !== 'string' || !A5_URL_PATH.test(file.urlPath))) ||
        !Array.isArray(file.flags) || file.flags.some(flag => !A6_FLAGS.has(flag)) ||
        file.flags.join('\0') !== [...new Set(file.flags)].sort(byText).join('\0')) return reject('NETWORK_CAUSALITY_FILE_MALFORMED');
    const key = `${file.repoId}\0${file.file}`;
    if (files.has(key) || (previousFile !== null && byText(previousFile, key) >= 0) ||
        authorityFile(authority, file.repoId, file.file)?.contentSha256 !== file.fileSha256) return reject('NETWORK_CAUSALITY_SOURCE_AUTHORITY_UNVERIFIED');
    files.set(key, file);
    previousFile = key;
  }
  let previousSite = null;
  for (const site of index.callsites) {
    if (!site || sortedKeys(site) !== 'api,breakAt,callsiteId,detail,end,file,fileSha256,method,path,repoId,start,support' ||
        !HEX64.test(site.callsiteId || '') || (previousSite !== null && byText(previousSite, site.callsiteId) >= 0) ||
        site.api !== 'FETCH' || !isPosition(site.start) || !isPosition(site.end) || !isPosition(site.breakAt) ||
        !positionBefore(site.start, site.breakAt) || !positionBefore(site.breakAt, site.end) ||
        !files.has(`${site.repoId}\0${site.file}`) || files.get(`${site.repoId}\0${site.file}`).fileSha256 !== site.fileSha256)
      return reject('NETWORK_CAUSALITY_CALLSITE_MALFORMED');
    const { callsiteId, ...record } = site;
    if (sha256Hex(a5Canonical({ schemaVersion: A6_SITE_SCHEMA, analyzerVersion: A6_ANALYZER,
      snapshotSha256: authority.snapshotSha256, ...record })) !== callsiteId) return reject('NETWORK_CAUSALITY_IDENTITY_CONFLICT');
    if (site.support === 'SUPPORTED') {
      if (site.detail !== null || !['GET', 'POST'].includes(site.method) || !A6_PATH.test(site.path || '') ||
          files.get(`${site.repoId}\0${site.file}`).flags.length !== 0) return reject('NETWORK_CAUSALITY_CALLSITE_MALFORMED');
    } else if (!['UNVERIFIED_NETWORK_ROUTE_DYNAMIC', 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED'].includes(site.support) ||
        !A3_CODE.test(site.detail || '') || site.method !== null || site.path !== null)
      return reject('NETWORK_CAUSALITY_CALLSITE_MALFORMED');
    previousSite = site.callsiteId;
  }
  const setJson = a5Canonical({ analyzerVersion: A6_ANALYZER, grammarVersion: A6_GRAMMAR,
    snapshotSha256: authority.snapshotSha256, files: index.files, callsites: index.callsites });
  if (Buffer.byteLength(setJson, 'utf8') > NETWORK_CAUSALITY_MAX_BYTES - 512) return reject('NETWORK_CAUSALITY_INDEX_TOO_LARGE');
  return { state: 'READY', reason: null, setJson, setSha256: sha256Hex(setJson),
    counts: { files: index.files.length, callsites: index.callsites.length, supported: index.callsites.filter(site => site.support === 'SUPPORTED').length } };
}

export function networkCausalityResponse(served) {
  const body = served.state === 'READY'
    ? `{"schemaVersion":${JSON.stringify(NETWORK_CAUSALITY_SCHEMA)},"set":${served.setJson},"setSha256":${JSON.stringify(served.setSha256)},"state":"READY"}`
    : `{"reason":${JSON.stringify(served.reason)},"schemaVersion":${JSON.stringify(NETWORK_CAUSALITY_SCHEMA)},"state":${JSON.stringify(served.state)}}`;
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}

export function networkCausalityStatus(served) {
  return { state: served.state, reason: served.reason, setSha256: served.setSha256, ...served.counts };
}
