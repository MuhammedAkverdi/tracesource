import { UI_SOURCE_VERIFIER_PATH, recomputeUiSourceSet } from './ui-source-verifier.mjs';
import { ARM_INPUTS_PATH, armInputsResponse } from './arm-inputs-response.mjs';
import { createServer } from 'node:http';
import { packagedClickSummary, handleClickSummary } from './trace-click-summary.mjs';
import { createTraceMapLookup, handleTraceMapRequest } from './trace-map-interaction.mjs';
import { startRuntimeWitnessBroker } from './runtime-witness-session.mjs';
import { a3RuntimeConsumerStatus } from './a3-runtime-consumer.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadLocalWorkspaceConfig, assertLocalWorktreeSnapshot } from '../../packages/multi-repo-workspace/src/index.js';
import { resolveLocalSource } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { bindSnapshotPackageInputs, PACKAGE_METADATA_PREFIX } from '../../packages/multi-repo-workspace/src/snapshot-package-inputs.js';
import { buildLocalLiveSourceAuthority, liveSourceAuthorityResponse, liveSourceAuthorityStatus, LIVE_SOURCE_LIMITS } from '../../packages/multi-repo-workspace/src/live-source-authority.js';
import { createStartupStatus, createInteractionDiagnostics, safeCode, SERVER_HOST } from './server-startup.mjs';
import { BACKEND_INTERACTION_PATH, BACKEND_INTERACTION_MAX_BYTES, buildBackendInteractionIndex, backendInteractionResponse,
  parseBackendInteractionQuery } from './backend-interaction-index.mjs';
import {
  attributeOriginStatus, attributeOriginsResponse, buildAttributeOriginServedIndex, ATTRIBUTE_ORIGINS_MAX_BYTES, ATTRIBUTE_ORIGINS_PATH,
  buildDynamicDomOriginServedIndex, dynamicDomOriginStatus, dynamicDomOriginsResponse, DYNAMIC_DOM_ORIGINS_MAX_BYTES, DYNAMIC_DOM_ORIGINS_PATH,
  buildNetworkCausalityServedIndex, networkCausalityStatus, networkCausalityResponse, NETWORK_CAUSALITY_MAX_BYTES, NETWORK_CAUSALITY_PATH,
  EMPTY_NETWORK_CAUSALITY,
  EMPTY_DYNAMIC_DOM_ORIGIN_INDEX,
  EMPTY_ATTRIBUTE_ORIGIN_INDEX, buildInteractionIndex, buildStaticLocatorIndex, buildTemplateOriginServedIndex, buildUiBindingIndex, interactionResponse, parseInteractionQuery,
  runtimeLocatorStatus, templateOriginStatus, templateOriginsResponse, uiBindingsResponse, validationCode, EMPTY_STATIC_INDEX,
  EMPTY_TEMPLATE_ORIGIN_INDEX, INTERACTION_LIMITS, INTERACTION_PATH, TEMPLATE_ORIGINS_MAX_BYTES, TEMPLATE_ORIGINS_PATH, UI_BINDINGS_MAX_BYTES,
  UI_BINDINGS_MAX_TOTAL_BYTES, UI_BINDINGS_PATH
} from './pilot-interaction-index.mjs';

import { buildLocalParseInertPolicy, PARSE_INERT_PATH } from '../../packages/multi-repo-workspace/src/parse-inert-policy.js';
import { canonicalJson as canonicalM2Json } from '../../packages/multi-repo-workspace/src/canonical.js';
const LIVE_SOURCE_AUTHORITY_PATH = '/__trace/live-source-authority';
const evidencePath = process.env.TRACE_PILOT_EVIDENCE_PATH;
const token = process.env.TRACE_ACCESS_TOKEN;
const port = Number(process.env.TRACE_PORT || '8082');
// BANK HOTFIX 008: phase status for the launcher's readiness waiter (codes/timings only).
const status = createStartupStatus(evidencePath ? dirname(evidencePath) : null, { host: SERVER_HOST, port: Number.isInteger(port) ? port : null });
process.on('exit', code => status.exited(code));
function stop(code, fields) {
  status.fail(code, fields);
  console.error(`TRACE_STOPPED / ${code}`);
  process.exit(1);
}
if (!evidencePath || !/^[a-f0-9]{64}$/u.test(token || '') || !Number.isInteger(port) || port < 1 || port > 65535) {
  stop('PILOT_SERVER_CONFIGURATION_INVALID');
}
const elapsed = start => Number((process.hrtime.bigint() - start) / 1000000n);

// Evidence is read and parsed once. BANK HOTFIX 009: it is never served whole;
// the parsed object is validated and reduced to a compact exact-traceId index,
// then both the bytes and the parsed object are released before listening.
let bytes;
let started = process.hrtime.bigint();
status.phase('EVIDENCE_READ');
try { bytes = readFileSync(evidencePath); }
catch (error) { stop(error?.code === 'ENOENT' ? 'PILOT_EVIDENCE_MISSING' : 'PILOT_EVIDENCE_UNREADABLE'); }
status.timing('evidenceReadMs', elapsed(started));
status.phase('EVIDENCE_PARSE', { evidenceBytes: bytes.length });
started = process.hrtime.bigint();
let evidence;
let evidenceSnapshotSha256;
try {
  evidence = JSON.parse(bytes);
  evidenceSnapshotSha256 = evidence?.workspace?.authority?.snapshotSha256;
} catch { stop('PILOT_EVIDENCE_INVALID'); }
if (typeof evidenceSnapshotSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(evidenceSnapshotSha256)) stop('PILOT_EVIDENCE_INVALID');
const evidenceSha256 = createHash('sha256').update(bytes).digest('hex');
bytes = null;
status.timing('evidenceParseMs', elapsed(started));

status.phase('AUTHORITY');
started = process.hrtime.bigint();
let config;
let snapshot;
try {
  config = loadLocalWorkspaceConfig(join(dirname(evidencePath), 'trace-pilot.workspace.json'));
  snapshot = JSON.parse(readFileSync(join(dirname(evidencePath), 'local-worktree-snapshot.json'), 'utf8'));
} catch (error) { stop(safeCode(error?.code, 'PILOT_FORGED_AUTHORITY')); }
if (snapshot?.snapshotSha256 !== evidenceSnapshotSha256) stop('PILOT_FORGED_AUTHORITY');
// READY is only reported once the pinned snapshot authority holds for the current worktree.
try { assertLocalWorktreeSnapshot(config, snapshot); }
catch (error) { stop(safeCode(error?.code, 'PILOT_FORGED_AUTHORITY')); }
status.timing('authorityMs', elapsed(started));
// V12.7-A8: the served-source contract of the pinned snapshot's JavaScript. Built from
// the manifest and its exact bytes (never from an analysis projection); every request
// re-proves the manifest first, so a drifted session answers 409, never this set.
let liveSource;
try { liveSource = buildLocalLiveSourceAuthority(config, snapshot); }
catch (error) { liveSource = { state: 'REJECTED', reason: safeCode(error?.code, 'LIVE_SOURCE_AUTHORITY_REJECTED'), set: null }; }
let parseInert;
try { parseInert = buildLocalParseInertPolicy(config, snapshot); }
catch (error) { parseInert = { state: 'UNAVAILABLE', reason: safeCode(error?.code, 'M2_POLICY_UNAVAILABLE') }; }

// BANK HOTFIX 009: the whole-evidence checks the V8 extension ran on every click
// run once here. A rejection does not stop the server (V8 also reached READY and
// rejected at click time); every NEXT INTERACTION query then fails closed with
// PILOT_EVIDENCE_REJECTED and the exact validation code is in the status file.
status.phase('INTERACTION_INDEX');
started = process.hrtime.bigint();
let index = null;
let evidenceRejected = null;
let uiIndex = { bindings: [], rejected: 0 };
try { index = buildInteractionIndex(evidence); }
catch (error) { evidenceRejected = validationCode(error); }
// BANK HOTFIX 010: runtime locators of server-rendered UI, only for indexed traceIds.
if (index) uiIndex = buildUiBindingIndex(evidence, index);
// BANK V12.6: static structural locators of server-rendered views. Built once from the
// validated evidence; served only while the evidence index itself is valid.
let staticIndex = EMPTY_STATIC_INDEX;
if (index) {
  staticIndex = buildStaticLocatorIndex(evidence);
  if (Buffer.byteLength(staticIndex.setJson, 'utf8') > UI_BINDINGS_MAX_TOTAL_BYTES - UI_BINDINGS_MAX_BYTES) {
    staticIndex = { ...EMPTY_STATIC_INDEX, state: 'REJECTED', rejected: staticIndex.rejected + staticIndex.count,
      rejectedByReason: { ...staticIndex.rejectedByReason, RUNTIME_LOCATOR_SET_TOO_LARGE: staticIndex.count } };
  }
}
// V12.7-A3: template origin candidates, validated whole against the snapshot authority.
const templatePackageSources = new Map(index ? config.repositories.map(repository => {
  const baseline = snapshot.repositories.find(r => r.repositoryId === repository.repoId);
  const projects = new Map(baseline.files.filter(f => /\.csproj$/iu.test(f.relativePath)).map(f =>
    [f.relativePath, readFileSync(resolveLocalSource(repository.root, f.relativePath))]));
  return [repository.repoId, bindSnapshotPackageInputs(repository.root, baseline, projects)];
}) : []);
const templateOrigins = index ? buildTemplateOriginServedIndex(evidence, (repoId,file) => {
  const repository=config.repositories.find(r=>r.repoId===repoId);
  if (!repository) throw new Error('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
  if (file.startsWith(PACKAGE_METADATA_PREFIX)) return templatePackageSources.get(repoId)?.get(file);
  return readFileSync(resolveLocalSource(repository.root,file));
}, snapshot) : EMPTY_TEMPLATE_ORIGIN_INDEX;
// V12.7-A4: attribute definitions of exactly that A3 set, bound to its receipt.
const attributeOrigins = index ? buildAttributeOriginServedIndex(evidence, templateOrigins) : EMPTY_ATTRIBUTE_ORIGIN_INDEX;
// V12.7-A5: DOM-operation callsites, validated whole against the snapshot authority.
const dynamicDomOrigins = index ? buildDynamicDomOriginServedIndex(evidence) : EMPTY_DYNAMIC_DOM_ORIGIN_INDEX;
const networkCausality = index ? buildNetworkCausalityServedIndex(evidence) : EMPTY_NETWORK_CAUSALITY;
// Separate composition authority. A refusal here never changes an A1-A8 set.
let backendIndex = null;
try { if (index) backendIndex = buildBackendInteractionIndex(evidence, config, snapshot); }
catch { /* Backend retrieval remains unavailable; no repaired static projection is trusted. */ }
evidence = null;
status.timing('interactionIndexMs', elapsed(started));
status.phase('INTERACTION_INDEX', { nextInteraction: index
  ? { state: 'READY', code: null, graphMode: index.graphMode, indexedItems: index.indexedItems, indexedTraceIds: index.indexedTraceIds }
  : { state: 'PILOT_EVIDENCE_REJECTED', code: evidenceRejected },
  // BANK HOTFIX 010 / V12.6: HTTP-proven runtime locators plus static structural
  // locators (counts, reason codes and the set SHA-256 only).
  runtimeLocators: runtimeLocatorStatus(uiIndex, staticIndex),
  // V12.7-A3: counts, state and the set SHA-256 only.
  templateOrigins: templateOriginStatus(templateOrigins),
  // V12.7-A4: counts, state and the set SHA-256 only.
  attributeOrigins: attributeOriginStatus(attributeOrigins),
  // V12.7-A5: counts, state and the set SHA-256 only.
  dynamicDomOrigins: dynamicDomOriginStatus(dynamicDomOrigins),
  networkCausality: networkCausalityStatus(networkCausality),
  liveSourceAuthority: liveSourceAuthorityStatus(liveSource) });

const interactions = createInteractionDiagnostics(dirname(evidencePath));
// Optional S1 channel has its own authority and cannot change any A1-A8 claim/set.
const runtimeWitness = await startRuntimeWitnessBroker({
  manifestPath: process.env.TRACE_RW_MANIFEST,
  offlinePin: process.env.TRACE_RW_PACKAGE_PIN,
  s2LaunchProfile: process.env.TRACE_RW_S2_LAUNCH_PROFILE || process.env.TRACE_RW_S2_LAUNCH_PIN ? {
    path: process.env.TRACE_RW_S2_LAUNCH_PROFILE, offlinePin: process.env.TRACE_RW_S2_LAUNCH_PIN
  } : undefined,
  locatorPath: process.env.TRACE_RW_LOCATOR || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'TRACE', 'runtime-witness', 'current.json') : undefined)
});
process.once('exit', () => { void runtimeWitness.close(); });
const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
let stopped = null;
const traceMapLookup = createTraceMapLookup({ expectedRoots: config.repositories.map(r => r.root) });
const clickSummary = await packagedClickSummary();
const server = createServer(async (request, response) => {
  if (await handleClickSummary(request, response, {token,record:clickSummary})) return;
  if (await handleTraceMapRequest(request, response, { token, lookup: traceMapLookup })) return;
  if (request.method !== 'GET') {
    response.writeHead(405).end();
    return;
  }
  const isInteraction = typeof request.url === 'string' && request.url.startsWith(INTERACTION_PATH);
  const isBackend = typeof request.url === 'string' && request.url.startsWith(BACKEND_INTERACTION_PATH);
  if (request.headers['x-trace-token'] !== token) {
    if (isInteraction) interactions.unauthorized();
    response.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }).end('Unauthorized');
    return;
  }
  if (request.url === '/runtime-witness/counts') {
    response.writeHead(200, jsonHeaders).end(JSON.stringify(runtimeWitness.counts()));
    return;
  }
  if (request.url === '/runtime-witness/browser-launch') {
    response.writeHead(200, jsonHeaders).end(JSON.stringify({ launch: runtimeWitness.browserLaunch?.() ?? null }));
    return;
  }
  if (request.url === '/runtime-witness/a3-capability') {
    response.writeHead(200, jsonHeaders).end(JSON.stringify(a3RuntimeConsumerStatus()));
    return;
  }
  let traceId = null;
  const callsiteId = isBackend ? parseBackendInteractionQuery(request.url) : null;
  if (isBackend && (!callsiteId || request.headers['transfer-encoding'] !== undefined ||
      (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0'))) {
    response.writeHead(400, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'BACKEND_INTERACTION_QUERY_INVALID' }));
    return;
  }
  if (isInteraction) {
    // Bounded query: exact grammar, no request body.
    traceId = parseInteractionQuery(request.url);
    const hasBody = request.headers['transfer-encoding'] !== undefined ||
      (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0');
    if (!traceId || hasBody) {
      interactions.record({ queryValidation: 'FAIL', outcome: 'TRACE_STOPPED', reason: 'PILOT_INTERACTION_QUERY_INVALID' });
      response.writeHead(400, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_INTERACTION_QUERY_INVALID' }));
      return;
    }
  }
  // Interaction evidence is never answered without re-proving the pinned in-memory
  // manifest. Never refresh authority from changed source. Readiness reports the
  // known state only: authority was proven at startup and every query re-proves it.
  let authorityMs = null;
  if (isInteraction || isBackend) {
    const authorityStarted = process.hrtime.bigint();
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    authorityMs = elapsed(authorityStarted);
  }
  if (stopped) {
    if (isInteraction) interactions.record({ queryValidation: 'PASS', outcome: 'TRACE_STOPPED', reason: stopped, authorityMs });
    response.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped }));
    return;
  }
  if (isBackend) {
    if (!backendIndex) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'UNVERIFIED_BACKEND_STATIC_AUTHORITY_REQUIRED' }));
      return;
    }
    const body = backendInteractionResponse(backendIndex, callsiteId);
    const bytes = Buffer.byteLength(body, 'utf8');
    if (bytes > BACKEND_INTERACTION_MAX_BYTES) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'BACKEND_INTERACTION_RESPONSE_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) }).end(body);
    return;
  }
  if (request.url === '/__trace/ready' || request.url === '/__trace/health') {
    response.writeHead(200, jsonHeaders);
    response.end(JSON.stringify({ status: 'ok', ready: true }));
    return;
  }
  // BANK HOTFIX 010: same token, same authority re-proof as interactions (below the
  // `stopped` latch: a changed source answers 409, never a stale locator list).
  if (request.url === ARM_INPUTS_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    try {
      const { body, bytes } = armInputsResponse(uiIndex, evidenceSnapshotSha256, staticIndex, templateOrigins, attributeOrigins);
      response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) }).end(body);
    } catch {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_ARM_INPUTS_TOO_LARGE' }));
    }
    return;
  }
  if (request.url === UI_BINDINGS_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      const reason = stopped || 'PILOT_EVIDENCE_REJECTED';
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason }));
      return;
    }
    const { body, bytes } = uiBindingsResponse(uiIndex, evidenceSnapshotSha256, staticIndex);
    if (bytes - Buffer.byteLength(staticIndex.setJson, 'utf8') > UI_BINDINGS_MAX_BYTES || bytes > UI_BINDINGS_MAX_TOTAL_BYTES) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_UI_BINDINGS_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) });
    response.end(body);
    return;
  }
  // V12.7-A3: the same token and the same pinned-authority re-proof. The state is
  // always explicit (READY / ABSENT / REJECTED); the browser decides nothing from
  // an absent or rejected set.
  if (request.url === UI_SOURCE_VERIFIER_PATH) {
    try {
      if (stopped || !index) throw Object.assign(new Error('UI_SOURCE_VERIFIER_UNAVAILABLE'), { code: 'UI_SOURCE_VERIFIER_UNAVAILABLE' });
      assertLocalWorktreeSnapshot(config, snapshot);
      const { body, bytes } = recomputeUiSourceSet(config, snapshot);
      assertLocalWorktreeSnapshot(config, snapshot);
      if (bytes > TEMPLATE_ORIGINS_MAX_BYTES) throw new Error('UI_SOURCE_VERIFIER_UNAVAILABLE');
      response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) }).end(body);
    } catch (error) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: safeCode(error?.code, 'UI_SOURCE_VERIFIER_UNAVAILABLE') }));
    }
    return;
  }
  if (request.url === TEMPLATE_ORIGINS_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const { body, bytes } = templateOriginsResponse(templateOrigins);
    if (bytes > TEMPLATE_ORIGINS_MAX_BYTES) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_TEMPLATE_ORIGINS_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) });
    response.end(body);
    return;
  }
  // V12.7-A4: same token, same pinned-authority re-proof, explicit state.
  if (request.url === ATTRIBUTE_ORIGINS_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const { body, bytes } = attributeOriginsResponse(attributeOrigins);
    if (bytes > ATTRIBUTE_ORIGINS_MAX_BYTES) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_ATTRIBUTE_ORIGINS_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) });
    response.end(body);
    return;
  }
  // V12.7-A5: same token, same pinned-authority re-proof, explicit state.
  if (request.url === DYNAMIC_DOM_ORIGINS_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const { body, bytes } = dynamicDomOriginsResponse(dynamicDomOrigins);
    if (bytes > DYNAMIC_DOM_ORIGINS_MAX_BYTES) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_DYNAMIC_DOM_ORIGINS_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) });
    response.end(body);
    return;
  }
  if (request.url === NETWORK_CAUSALITY_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const { body, bytes } = networkCausalityResponse(networkCausality);
    if (bytes > NETWORK_CAUSALITY_MAX_BYTES) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_NETWORK_CAUSALITY_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) });
    response.end(body);
    return;
  }
  // M2 source AST policy uses the same authenticated pinned-authority boundary.
  if (request.url === PARSE_INERT_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const body = canonicalM2Json(parseInert);
    const bytes = Buffer.byteLength(body, 'utf8');
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) }).end(body);
    return;
  }
  // V12.7-A8: same token, same pinned-authority re-proof, explicit state.
  if (request.url === LIVE_SOURCE_AUTHORITY_PATH) {
    try { if (!stopped) assertLocalWorktreeSnapshot(config, snapshot); }
    catch (error) { stopped = error.code || 'PILOT_FORGED_AUTHORITY'; }
    if (stopped || !index) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: stopped || 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const { body, bytes } = liveSourceAuthorityResponse(liveSource);
    if (bytes > LIVE_SOURCE_LIMITS.setBytes + 1024) {
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_LIVE_SOURCE_AUTHORITY_TOO_LARGE' }));
      return;
    }
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(bytes) });
    response.end(body);
    return;
  }
  if (isInteraction) {
    if (!index) {
      interactions.record({ queryValidation: 'PASS', outcome: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED', authorityMs });
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_EVIDENCE_REJECTED' }));
      return;
    }
    const lookupStarted = process.hrtime.bigint();
    const { body, matchCount } = interactionResponse(index, traceId, evidenceSha256);
    const lookupMs = elapsed(lookupStarted);
    const responseBytes = Buffer.byteLength(body, 'utf8');
    if (responseBytes > INTERACTION_LIMITS.MAX_RESPONSE_BYTES) {
      interactions.record({ queryValidation: 'PASS', outcome: 'TRACE_STOPPED', reason: 'PILOT_INTERACTION_RESPONSE_TOO_LARGE', lookup: 'COMPLETED', matchCount, responseBytes, authorityMs, lookupMs });
      response.writeHead(409, jsonHeaders).end(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'PILOT_INTERACTION_RESPONSE_TOO_LARGE' }));
      return;
    }
    interactions.record({ queryValidation: 'PASS', outcome: 'SLICE_RETURNED', reason: null, lookup: 'COMPLETED', matchCount, responseBytes, authorityMs, lookupMs });
    response.writeHead(200, { ...jsonHeaders, 'content-length': String(responseBytes) });
    response.end(body);
    return;
  }
  response.writeHead(404).end();
});

server.on('error', (error) => {
  const errno = typeof error?.code === 'string' && /^E[A-Z]{2,20}$/u.test(error.code) ? error.code : 'UNKNOWN';
  stop(status.state.listenReached ? 'PILOT_SERVER_ERROR' : 'PILOT_SERVER_BIND_FAILED', { bindError: status.state.listenReached ? null : errno });
});

status.phase('LISTEN');
started = process.hrtime.bigint();
server.listen(port, SERVER_HOST, () => {
  status.timing('listenMs', elapsed(started));
  // BANK HOTFIX 009: memory after the evidence was released, and the process peak.
  const memory = process.memoryUsage();
  status.phase('READY', { listenReached: true, ready: true, memory: { rssMiB: Math.round(memory.rss / 1048576),
    heapUsedMiB: Math.round(memory.heapUsed / 1048576), peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) } });
  console.log(`TRACE pilot server listening on ${SERVER_HOST}:${port}`);
});
