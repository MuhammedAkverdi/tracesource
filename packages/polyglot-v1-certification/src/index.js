import {
  createLanguageAdapterRegistry, createLanguageVerifierRegistry,
  createLanguageAnalysisContext, LANGUAGE_ADAPTER_SDK_FORMAT_VERSION
} from '../../language-adapter-sdk/src/index.js';
import { LANGUAGE_NEUTRAL_IR_FORMAT_VERSION } from '../../evidence-model/src/index.js';
import {
  createJavaScriptAdapter, createTypeScriptAdapter,
  createJavaScriptVerifier, createTypeScriptVerifier
} from '../../javascript-typescript-adapter/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../csharp-dotnet-adapter/src/index.js';
import { createKotlinAdapter, createKotlinVerifier } from '../../kotlin-jvm-adapter/src/index.js';
import { POLYGLOT_BETA_FORMAT_VERSION } from '../../polyglot-beta/src/index.js';
import {
  CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION, runCrossLanguageContractAnalysis,
  verifyCrossLanguageContractResult
} from '../../cross-language-contracts/src/index.js';
import { assertNoSourceBody, scanForSecrets, assertNoHostPaths } from '../../cross-language-contracts/src/manifest.js';
import { assertNoSourceBody as assertNoSourceFragments } from '../../polyglot-beta/src/manifest.js';
import { verifyInstalledStack, openRepository } from './repository.js';
import {
  CERTIFICATION_FORMAT_VERSION, CERTIFICATION_SCOPE, LIMITATIONS, PolyglotCertificationError,
  normalizeManifest, snapshot, keys, canonicalJson, sha256, deepFreeze, fail
} from './manifest.js';

export { CERTIFICATION_FORMAT_VERSION, PolyglotCertificationError };

function checkPrivacy(value, bodies) {
  scanForSecrets(value);
  assertNoHostPaths(value);
  assertNoSourceBody(value, bodies);
  assertNoSourceFragments(value, bodies);
}
async function boundary(action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof PolyglotCertificationError) throw error;
    fail('CHILD_REJECTED');
  }
}
function prepare(options) {
  keys(options, ['repositoryPath', 'manifest', 'kotlinOptions']);
  const manifest = normalizeManifest(options.manifest);
  const kotlinOptions = snapshot(options.kotlinOptions);
  keys(kotlinOptions, ['kotlinHome', 'javaHome']);
  if ([kotlinOptions.kotlinHome, kotlinOptions.javaHome].some(value => typeof value !== 'string' || !value.trim())) fail('AUTHORITY');
  const release = verifyInstalledStack();
  const compatibility = {
    ir: LANGUAGE_NEUTRAL_IR_FORMAT_VERSION, sdk: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
    polyglot: POLYGLOT_BETA_FORMAT_VERSION, contracts: CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION
  };
  if (Object.values(compatibility).some(version => version !== '1.0.0')) fail('AUTHORITY');
  const adapterRegistry = createLanguageAdapterRegistry([
    createCsharpAdapter(), createJavaScriptAdapter(), createKotlinAdapter(kotlinOptions), createTypeScriptAdapter()
  ]);
  const verifierRegistry = createLanguageVerifierRegistry([
    createCsharpVerifier(), createJavaScriptVerifier(), createKotlinVerifier(kotlinOptions), createTypeScriptVerifier()
  ]);
  const authority = { adapters: adapterRegistry.list(), verifiers: verifierRegistry.list(), compatibility };
  const repository = openRepository(options.repositoryPath, manifest.expectedCommit, manifest);
  const context = createLanguageAnalysisContext({
    repositoryRootIdentity: '.', git: { commitHash: repository.identity.commitHash, isClean: true },
    configuration: {}, readSource: repository.readSource
  });
  return { manifest, release, authority, repository, environment: { adapterRegistry, verifierRegistry, context } };
}
function productionCoverage(child) {
  // Locked production adapters do not establish HTTP consumption. A v1
  // certificate cannot expand that capability through injected authority.
  const evidence = child.crossLanguageEvidence;
  if (evidence.bindings.length !== 0 || evidence.contractNodes.length !== 0 ||
      evidence.crossLanguageEdges.length !== 0) fail('UNSUPPORTED');
}
function assemble(prepared, child) {
  productionCoverage(child);
  // Receipts have already been independently reconstructed by TRACE-031/030.
  // Check correspondence explicitly; a caller-supplied count is never read.
  let wrongConfirmed = 0;
  for (const result of Object.values(child.polyglot.childResults)) {
    const verified = new Set(result.candidates
      .filter(candidate => candidate.verificationState === 'CONFIRMED' && candidate.verificationReceipt)
      .map(candidate => candidate.candidateKey));
    wrongConfirmed += result.candidates.filter(candidate => candidate.verificationState === 'CONFIRMED' && !verified.has(candidate.candidateKey)).length;
    wrongConfirmed += [...result.ir.nodes, ...result.ir.edges]
      .filter(element => element.verificationState === 'CONFIRMED' && !verified.has(element.metadata?.candidateKey)).length;
  }
  if (wrongConfirmed !== 0) fail('CHILD_REJECTED');
  const payload = {
    schemaVersion: CERTIFICATION_FORMAT_VERSION, state: 'CONFIRMED',
    scope: CERTIFICATION_SCOPE,
    manifest: prepared.manifest, release: prepared.release, authority: prepared.authority,
    repository: prepared.repository.identity, child, limitations: [...LIMITATIONS], wrongConfirmed
  };
  checkPrivacy(payload, prepared.repository.bodies);
  return deepFreeze({ ...payload, certificationSha256: sha256(canonicalJson(payload)) });
}
async function analyze(prepared) {
  const { targets, contracts } = prepared.manifest;
  return runCrossLanguageContractAnalysis({ targets, contracts, ...prepared.environment });
}

export async function certifyPolyglotV1(options) {
  return boundary(async () => {
    const prepared = prepare(options);
    const first = await analyze(prepared);
    const second = await analyze(prepared);
    if (canonicalJson(first) !== canonicalJson(second)) fail('NONDETERMINISTIC');
    await verifyCrossLanguageContractResult(first, prepared.environment);
    if (canonicalJson(verifyInstalledStack()) !== canonicalJson(prepared.release)) fail('AUTHORITY');
    await prepared.repository.recheck();
    return assemble(prepared, first);
  });
}

export async function verifyPolyglotV1Certificate(rawResult, options) {
  return boundary(async () => {
    const result = snapshot(rawResult);
    keys(result, ['schemaVersion', 'state', 'scope', 'manifest', 'release', 'authority',
      'repository', 'child', 'limitations', 'wrongConfirmed', 'certificationSha256']);
    if (result.schemaVersion !== CERTIFICATION_FORMAT_VERSION || result.state !== 'CONFIRMED' ||
        result.scope !== CERTIFICATION_SCOPE || result.wrongConfirmed !== 0 ||
        canonicalJson(result.limitations) !== canonicalJson(LIMITATIONS)) fail('MISMATCH');
    checkPrivacy(result, []);
    const { certificationSha256, ...payload } = result;
    if (typeof certificationSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(certificationSha256) ||
        sha256(canonicalJson(payload)) !== certificationSha256) fail('MISMATCH');
    const prepared = prepare(options);
    if (canonicalJson(result.manifest) !== canonicalJson(prepared.manifest) ||
        canonicalJson(result.release) !== canonicalJson(prepared.release) ||
        canonicalJson(result.authority) !== canonicalJson(prepared.authority) ||
        canonicalJson(result.repository) !== canonicalJson(prepared.repository.identity)) fail('MISMATCH');
    await verifyCrossLanguageContractResult(result.child, prepared.environment);
    const rebuiltChild = await analyze(prepared);
    if (canonicalJson(verifyInstalledStack()) !== canonicalJson(prepared.release)) fail('AUTHORITY');
    await prepared.repository.recheck();
    const rebuilt = assemble(prepared, rebuiltChild);
    checkPrivacy(result, prepared.repository.bodies);
    if (canonicalJson(result) !== canonicalJson(rebuilt)) fail('MISMATCH');
    return Object.freeze({ valid: true, state: 'CONFIRMED', wrongConfirmed: 0, certificationSha256 });
  });
}
