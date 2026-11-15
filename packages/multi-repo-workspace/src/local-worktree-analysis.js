import { readFileSync } from 'node:fs';
import { canonicalJson, deepFreeze, sha256, scanPortableEvidence } from './canonical.js';
import { assertLocalWorktreeSnapshot, resolveLocalSource, snapshotSourceAnchor } from './local-worktree-snapshot.js';
import { analyzeDotnetPilotEvidence } from './dotnet-evidence.js';
import { analyzeJavaScriptHttpEvidence } from './javascript-http-evidence.js';
import { mergeStaticLocatorSets } from './static-interaction-locators.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from './template-origin-index.js';
import { bindSnapshotPackageInputs } from './snapshot-package-inputs.js';
import { buildAttributeOriginIndex, mergeAttributeOriginIndexes } from './attribute-origin-index.js';
import { buildDynamicDomOriginIndex, mergeDynamicDomOriginIndexes } from './dynamic-dom-origin-index.js';
import { buildNetworkCausalityIndex, mergeNetworkCausalityIndexes } from './network-causality-index.js';
import { PILOT_ERROR_CODES, fail } from './errors.js';
import { CHILD_FAILURE_CODES, normalizeChildFailure } from './child-failure.js';
import { notifyProgress } from './progress.js';
import { getWorkerFailureSequence, getWorkerFailureSince } from '../../csharp-dotnet-adapter/src/worker.js';

const PROGRESS_EVERY = 250;

// V12.7-A3: the template origin index must be a pure function of the snapshot.
function analyzeTemplateOrigins(input) {
  const first = buildTemplateOriginIndex(input);
  if (canonicalJson(first) !== canonicalJson(buildTemplateOriginIndex(input))) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Template origin index is not deterministic.');
  }
  return first;
}

// V12.7-A4: the attribute origin index is a pure function of the snapshot and the A3 index.
function analyzeAttributeOrigins(input) {
  const first = buildAttributeOriginIndex(input);
  if (canonicalJson(first) !== canonicalJson(buildAttributeOriginIndex(input))) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Attribute origin index is not deterministic.');
  }
  return first;
}

// V12.7-A5: the dynamic DOM callsite index is a pure function of the snapshot.
function analyzeDynamicDomOrigins(input) {
  const first = buildDynamicDomOriginIndex(input);
  if (canonicalJson(first) !== canonicalJson(buildDynamicDomOriginIndex(input))) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Dynamic DOM origin index is not deterministic.');
  }
  return first;
}

function analyzeNetworkCausality(input) {
  const first = buildNetworkCausalityIndex(input);
  if (canonicalJson(first) !== canonicalJson(buildNetworkCausalityIndex(input))) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Network causality index is not deterministic.');
  }
  return first;
}

function rejected(message, innerCode, phase, extra = {}) {
  fail('PILOT_CHILD_REJECTED', message, { innerCode, phase, ...extra });
}

// BANK HOTFIX 006: failure scope. An ordinary candidate the independent verifier
// cannot prove is excluded from the CONFIRMED graph and recorded as UNVERIFIED;
// indexing continues. Infrastructure/integrity failures (engine transport, protocol,
// nondeterminism, source changed after snapshot, forged authority) still abort.
export const CANDIDATE_REJECTION_CODES = Object.freeze([
  CHILD_FAILURE_CODES.UNSUPPORTED_KIND,
  CHILD_FAILURE_CODES.RELATION_ENDPOINT_UNVERIFIED,
  CHILD_FAILURE_CODES.VERIFICATION_REJECTED
]);

const ENDPOINT_SELECTOR_METHOD = /^(?:GET|POST|PUT|DELETE|PATCH|\*)$/u;

function endpointSignature(candidate) {
  const method = candidate?.metadata?.httpMethod;
  const route = candidate?.metadata?.route;
  return candidate?.nodeKind === 'endpoint' && typeof method === 'string' && typeof route === 'string' ? { httpMethod: method, route } : null;
}

// Local evidence record only (same identities the CONFIRMED graph already carries);
// operator output and run diagnostics use counts and reason codes only.
function unverifiedRecord(bound, type, kind, reasonCode, byKey) {
  const record = { candidateKey: bound.candidateKey, candidateType: type, kind: kind || null, reasonCode, verificationState: 'UNVERIFIED' };
  if (type === 'RELATION') Object.assign(record, { from: bound.from, to: bound.to });
  const signature = type === 'NODE' ? endpointSignature(bound) : kind === 'routes_to' ? endpointSignature(byKey.get(bound.from)) : null;
  if (signature) record.endpointSignature = signature;
  return record;
}

// This is a pilot semantic projection, not a clean-commit SDK/IR result.
// The frozen Roslyn producer and independent verifier are reused without
// asserting a clean repository or assigning current bytes to a HEAD commit.
async function csharpProjection(repository, sourceFiles, projectFiles, manifest, adapters, verifiers, progress) {
  const adapter = adapters.get('trace.csharp-adapter');
  const verifier = verifiers.get('trace.csharp-semantic-verifier');
  const infrastructureMark = getWorkerFailureSequence();
  if (!adapter || !verifier) rejected('C# semantic authority unavailable.', CHILD_FAILURE_CODES.AUTHORITY_UNAVAILABLE, 'CSHARP_ANALYSIS');
  // The verifier converts any read error into { verified: false }. Integrity
  // failures are captured here so they abort instead of looking like a candidate
  // rejection.
  let integrityFailure = null;
  const compilationAuthority = new Map([...sourceFiles, ...projectFiles]);
  const context = Object.freeze({ repositoryRootIdentity: repository.repoId,
    git: Object.freeze({ commitHash: null, isClean: false }),
    configuration: Object.freeze({ sourceFiles: [...sourceFiles.keys()], projectFiles: [...projectFiles.keys()], repositoryRoot: repository.root }),
    readSource: async file => {
      try {
        if (!compilationAuthority.has(file)) fail('PILOT_FORGED_AUTHORITY', 'Semantic reader requested unknown source.');
        const current = readFileSync(resolveLocalSource(repository.root, file));
        if (sha256(current) !== sha256(compilationAuthority.get(file))) fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Semantic source changed.');
      } catch (error) {
        integrityFailure = integrityFailure || error;
        throw error;
      }
      return Buffer.from(compilationAuthority.get(file));
    } });
  notifyProgress(progress, { type: 'phase', phase: 'CSHARP_ANALYSIS', counters: { csharpFiles: sourceFiles.size } });
  const raw = await adapter.analyze(context);
  if (canonicalJson(raw) !== canonicalJson(await adapter.analyze(context))) fail('PILOT_NONDETERMINISTIC', 'Roslyn claims differ.');
  const candidates = [];
  const unverified = [];
  const verifiedByKey = new Map();
  const byKey = new Map();
  for (const candidate of raw.candidates) {
    if (byKey.has(candidate.candidateKey) || candidate.languageId !== 'csharp') {
      rejected('Invalid semantic candidate.', CHILD_FAILURE_CODES.INVALID_CANDIDATE, 'CSHARP_ANALYSIS',
        { candidateType: candidate.candidateType || null, kind: candidate.nodeKind || candidate.relationKind || null });
    }
    const bound = { ...candidate,
      ...(candidate.sourceAnchor ? { sourceAnchor: snapshotSourceAnchor(manifest, repository.repoId, candidate.sourceAnchor) } : {}),
      evidence: candidate.evidence.map(item => ({ ...item, sourceAnchor: snapshotSourceAnchor(manifest, repository.repoId, item.sourceAnchor) })) };
    byKey.set(bound.candidateKey, bound);
  }
  for (const rejection of raw.metadata?.rejections || []) {
    // BANK HOTFIX-015: an endpoint rejection must name the selector's HTTP method ("*" for
    // a verb-less [Route]); otherwise its competitor scope is unknown and analysis aborts.
    const unresolvedEndpoint = rejection?.candidateType === 'NODE' && rejection?.kind === 'endpoint';
    if (typeof rejection?.rejectionKey !== 'string' || typeof rejection?.reasonCode !== 'string' ||
        !/^[A-Z][A-Z0-9_]{2,63}$/u.test(rejection.reasonCode) ||
        !['NODE', 'RELATION'].includes(rejection.candidateType) ||
        (unresolvedEndpoint && !ENDPOINT_SELECTOR_METHOD.test(rejection.httpMethod ?? ''))) {
      rejected('Invalid semantic rejection diagnostic.', CHILD_FAILURE_CODES.INVALID_CANDIDATE, 'CSHARP_ANALYSIS');
    }
    unverified.push({
      candidateKey: rejection.rejectionKey,
      candidateType: rejection.candidateType,
      kind: rejection.kind || null,
      reasonCode: rejection.reasonCode,
      verificationState: 'UNVERIFIED',
      ...(rejection.from ? { from: rejection.from } : {}),
      ...(unresolvedEndpoint ? { unresolvedEndpoint: { httpMethod: rejection.httpMethod } } : {})
    });
  }
  const nodes = [];
  const edges = [];
  const id = key => `pilot:${repository.repoId}:csharp:${key}`;
  const total = [...byKey.values()].filter(item => item.verificationState === 'CONFIRMED').length + unverified.length;
  let done = 0;
  const counters = () => ({ verifiedClaims: done, unverifiedClaims: unverified.length, totalClaims: total });
  const excluded = (bound, type, kind, reasonCode) => {
    if (!CANDIDATE_REJECTION_CODES.includes(reasonCode)) rejected('Independent Roslyn proof failed closed.', reasonCode, 'CSHARP_VERIFICATION', { candidateType: type, kind, ...counters() });
    unverified.push(unverifiedRecord(bound, type, kind, reasonCode, byKey));
    const processed = done + unverified.length;
    if (processed % PROGRESS_EVERY === 0 || processed === total) notifyProgress(progress, { type: 'counter', phase: 'CSHARP_VERIFICATION', counters: counters() });
  };
  notifyProgress(progress, { type: 'phase', phase: 'CSHARP_VERIFICATION', counters: counters() });
  for (const type of ['NODE', 'RELATION']) for (const bound of byKey.values()) {
    if (bound.candidateType !== type) continue;
    if (bound.verificationState !== 'CONFIRMED') continue;
    const kind = type === 'NODE' ? bound.nodeKind : bound.relationKind;
    const claimShape = { candidateType: type, kind, ...counters() };
    if (!(type === 'NODE' ? verifier.descriptor.nodeKinds : verifier.descriptor.relationKinds).includes(kind)) {
      excluded(bound, type, kind, CHILD_FAILURE_CODES.UNSUPPORTED_KIND);
      continue;
    }
    let endpoints = null;
    if (type === 'RELATION') {
      // Same semantics as scanning the verified list: only already verified endpoints qualify.
      const from = verifiedByKey.get(bound.from);
      const to = verifiedByKey.get(bound.to);
      if (!from || !to) {
        excluded(bound, type, kind, CHILD_FAILURE_CODES.RELATION_ENDPOINT_UNVERIFIED);
        continue;
      }
      endpoints = { from, to };
    }
    const claim = { ...bound, ...(endpoints ? { endpoints } : {}) };
    const request = deepFreeze({ claim, adapter: adapter.descriptor, verifier: verifier.descriptor, git: context.git,
      sourceAuthority: { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: manifest.snapshotSha256 } });
    const failureMark = infrastructureMark;
    const first = await verifier.verifyClaim(request, context);
    // Preserve the first infrastructure cause before a second request can replace
    // it with a secondary closed-pipe failure. Infrastructure never needs a retest.
    const firstTransport = getWorkerFailureSince(failureMark);
    if (integrityFailure) throw integrityFailure;
    if (firstTransport) {
      const cause = normalizeChildFailure(firstTransport);
      rejected('Independent Roslyn proof failed closed.', cause.innerCode, 'CSHARP_VERIFICATION', { ...claimShape, child: cause });
    }
    const second = await verifier.verifyClaim(request, context);
    if (integrityFailure) throw integrityFailure;
    if (!first?.verified || !first.evidence || canonicalJson(first) !== canonicalJson(second)) {
      // The verifier fails closed with { verified: false }. A transport failure seen
      // during this claim is infrastructure and aborts precisely; two differing
      // verdicts are nondeterminism and abort; only a repeated, deterministic
      // "not proven" verdict is a candidate-level rejection.
      const transport = getWorkerFailureSince(failureMark);
      if (transport) {
        const cause = normalizeChildFailure(transport);
        rejected('Independent Roslyn proof failed closed.', cause.innerCode, 'CSHARP_VERIFICATION', { ...claimShape, child: cause });
      }
      if (canonicalJson(first) !== canonicalJson(second)) {
        rejected('Independent Roslyn proof failed closed.', CHILD_FAILURE_CODES.VERIFICATION_NONDETERMINISTIC, 'CSHARP_VERIFICATION', claimShape);
      }
      excluded(bound, type, kind, CHILD_FAILURE_CODES.VERIFICATION_REJECTED);
      continue;
    }
    const receipt = { schemaVersion: 'trace.pilot.snapshot-semantic-receipt/1', verifierId: verifier.descriptor.verifierId,
      candidateKey: bound.candidateKey, snapshotSha256: manifest.snapshotSha256, claimSha256: sha256(canonicalJson(claim)), evidence: first.evidence };
    const verificationReceipt = { ...receipt, receiptSha256: sha256(canonicalJson(receipt)) };
    const verified = { ...bound, verificationReceipt };
    candidates.push(verified);
    verifiedByKey.set(verified.candidateKey, verified);
    done += 1;
    if ((done + unverified.length) % PROGRESS_EVERY === 0 || done + unverified.length === total) notifyProgress(progress, { type: 'counter', phase: 'CSHARP_VERIFICATION', counters: counters() });
    if (type === 'NODE') nodes.push({ id: id(bound.candidateKey), kind: bound.nodeKind, name: bound.name,
      verificationState: 'CONFIRMED', sourceAnchor: bound.sourceAnchor, metadata: { ...bound.metadata, candidateKey: bound.candidateKey } });
    else edges.push({ id: id(bound.candidateKey), kind: bound.relationKind, from: id(bound.from), to: id(bound.to),
      verificationState: 'CONFIRMED', metadata: { candidateKey: bound.candidateKey }, evidence: { ...bound.evidence[0], verificationReceipt } });
  }
  const ir = { schemaVersion: 'trace.pilot.snapshot-semantic-projection/1', nodes, edges };
  unverified.sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en'));
  const rejectionCounts = Object.fromEntries([...unverified.reduce((counts, item) => {
    counts.set(item.reasonCode, (counts.get(item.reasonCode) || 0) + 1);
    return counts;
  }, new Map())].sort(([left], [right]) => left.localeCompare(right, 'en')));
  const coverage = { totalCandidates: total, confirmed: done, unverified: unverified.length, infrastructureFailures: 0,
    unverifiedByReason: rejectionCounts };
  notifyProgress(progress, { type: 'complete', phase: 'CSHARP_VERIFICATION', counters: counters() });
  return { repoId: repository.repoId, repoCommit: null, languageId: 'csharp', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT',
    snapshotSha256: manifest.snapshotSha256, result: { descriptor: adapter.descriptor, verifier: verifier.descriptor, candidates,
      analysisMetadata: { rejectionsByReason: rejectionCounts }, unverifiedCandidates: unverified, coverage,
      ir: { ...ir, irSha256: sha256(canonicalJson(ir)) } } };
}

export async function analyzeLocalWorktreeWorkspace({ config, localSnapshot, adapterRegistry, verifierRegistry, progress }) {
  assertLocalWorktreeSnapshot(config, localSnapshot);
  const children = [], httpConsumers = [], persistenceMappings = [], unverifiedEvidence = [], staticLocatorSets = [], templateOriginIndexes = [], attributeOriginIndexes = [],
    dynamicDomOriginIndexes = [], networkCausalityIndexes = [];
  for (const repository of config.repositories) {
    const baseline = localSnapshot.repositories.find(item => item.repositoryId === repository.repoId);
    const sources = new Map(baseline.files.map(file => {
      const bytes = readFileSync(resolveLocalSource(repository.root, file.relativePath));
      if (bytes.length !== file.size || sha256(bytes) !== file.contentSha256) fail('SOURCE_CHANGED_AFTER_SNAPSHOT', 'Source changed while loading initial analysis bytes.');
      return [file.relativePath, bytes];
    }));
    const csharp = new Map([...sources].filter(([file]) => /\.cs$/iu.test(file)));
    const csharpProjects = new Map([...sources].filter(([file]) => /\.csproj$/iu.test(file)));
    for (const [path, bytes] of bindSnapshotPackageInputs(repository.root, baseline, csharpProjects)) sources.set(path, bytes);
    // BANK HOTFIX 010: server-rendered views are UI source for the same analysis.
    const frontend = new Map([...sources].filter(([file]) => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(file)));
    if (csharp.size && repository.languages.includes('csharp')) {
      children.push(await csharpProjection(repository, csharp, csharpProjects, localSnapshot, adapterRegistry, verifierRegistry, progress));
      const dotnet = await analyzeDotnetPilotEvidence({ repoId: repository.repoId, commitHash: null, sourceFiles: csharp, localSnapshot, progress });
      httpConsumers.push(...dotnet.evidence.filter(item => item.kind === 'HTTP_CONSUMER'));
      persistenceMappings.push(...dotnet.evidence.filter(item => item.kind === 'EFCORE_TABLE_MAPPING'));
      unverifiedEvidence.push(...(dotnet.unverified || []));
    }
    if (frontend.size) notifyProgress(progress, { type: 'phase', phase: 'FRONTEND_EVIDENCE', counters: { frontendFiles: frontend.size } });
    let staticLocatorIds = new Set();
    if (frontend.size) {
      const javascriptHttp = analyzeJavaScriptHttpEvidence({ repoId: repository.repoId, commitHash: null, sourceFiles: frontend, localSnapshot });
      httpConsumers.push(...javascriptHttp.evidence);
      staticLocatorSets.push(javascriptHttp.staticLocators);
      staticLocatorIds = new Set(javascriptHttp.staticLocators.locators.map(item => item.locatorId));
      // BANK HOTFIX 010: counts-only coverage diagnostics; not evidence.
      notifyProgress(progress, { type: 'frontend-coverage', phase: 'FRONTEND_EVIDENCE', coverage: javascriptHttp.coverage });
    }
    // V12.7-A3: every snapshot file (views, C# and project files for the guards).
    const templateIndex = analyzeTemplateOrigins({ repoId: repository.repoId, sources, localSnapshot, staticLocatorIds });
    templateOriginIndexes.push(templateIndex);
    // V12.7-A4: attribute definitions of exactly those candidates, from the same bytes.
    attributeOriginIndexes.push(analyzeAttributeOrigins({ repoId: repository.repoId, sources, templateIndex }));
    // V12.7-A5: DOM-operation callsites of the snapshot's scripts, from the same bytes.
    dynamicDomOriginIndexes.push(analyzeDynamicDomOrigins({ repoId: repository.repoId, sources, localSnapshot }));
    networkCausalityIndexes.push(analyzeNetworkCausality({ repoId: repository.repoId, sources, localSnapshot }));
  }
  assertLocalWorktreeSnapshot(config, localSnapshot);
  const payload = { schemaVersion: 'trace.pilot.local-worktree-analysis/1',
    authority: { schemaVersion: 'trace.pilot.local-worktree-authority/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT',
      snapshotSha256: localSnapshot.snapshotSha256, repositories: localSnapshot.repositories },
    children, httpConsumers: httpConsumers.sort((a, b) => a.evidenceKey.localeCompare(b.evidenceKey, 'en')),
    persistenceMappings, unverifiedEvidence: unverifiedEvidence.sort((a, b) => a.evidenceKey.localeCompare(b.evidenceKey, 'en')), compatibilityGaps: [],
    // BANK V12.6: structural locators of server-rendered views (not source-chain evidence).
    staticInteractionLocators: mergeStaticLocatorSets(staticLocatorSets),
    // V12.7-A3: template origin candidates of the snapshot (not source-chain evidence).
    templateOriginIndex: mergeTemplateOriginIndexes(templateOriginIndexes),
    // V12.7-A4: source attribute definitions of those candidates (not source-chain evidence).
    attributeOriginIndex: mergeAttributeOriginIndexes(attributeOriginIndexes),
    // V12.7-A5: JavaScript DOM-operation callsites of the snapshot (not source-chain evidence).
    dynamicDomOriginIndex: mergeDynamicDomOriginIndexes(dynamicDomOriginIndexes),
    networkCausalityIndex: mergeNetworkCausalityIndexes(networkCausalityIndexes) };
  scanPortableEvidence(payload);
  return deepFreeze({ ...payload, aggregateSha256: sha256(canonicalJson(payload)) });
}
