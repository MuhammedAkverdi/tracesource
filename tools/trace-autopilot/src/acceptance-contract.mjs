import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, normalize, relative, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { bindIndependentReview } from './developer-pool.mjs';
import { isProtectedPolicyPath, PROTECTED_POLICY_PATHS, PROTECTED_SYSTEM_PREFIXES } from './scope-guard.mjs';
import { EMPTY_DIFF_HASH, isImplementationStage, isAuditStage } from './roadmap-resolver.mjs';

export const ACCEPTANCE_CONTRACT_SCHEMA_VERSION = '1.0.0';

export const ALLOWED_STAGES = Object.freeze([
  'DISCOVERY',
  'IMPLEMENTING',
  'VERIFYING',
  'REVIEWING',
  'ESCALATING',
  'CHECKPOINTING',
  'COMPLETE'
]);

export const ALLOWED_EVIDENCE_TYPES = Object.freeze([
  'VERIFIER_PASS',
  'NON_EMPTY_DIFF',
  'GIT_CLEAN',
  'HEAD_MATCH',
  'TREE_FINGERPRINT_MATCH',
  'SCOPE_VALID',
  'UNEXPECTED_MUTATIONS_ZERO',
  'REVIEWER_PASS',
  'CHECKPOINT_CREATED',
  'NO_SECRET_LEAK',
  'NO_STALE_PROCESS',
  'MAIN_REPOSITORY_UNCHANGED',
  'WORKSPACE_OWNERSHIP_VALID',
  'CANDIDATE_SEALED',
  'CANDIDATE_HASH_MATCH',
  'REVIEWED_DIFF_MATCH'
]);

export const VERIFIER_REGISTRY = Object.freeze({
  AUTOPILOT_TEST_SUITE: Object.freeze({
    id: 'AUTOPILOT_TEST_SUITE',
    description: 'Trace Autopilot deterministic unit and integration test suite',
    executable: 'node',
    args: Object.freeze(['--test', '--test-concurrency=1', 'tools/trace-autopilot/test/*.test.mjs'])
  }),
  CANONICAL_TRACE_VERIFIER: Object.freeze({
    id: 'CANONICAL_TRACE_VERIFIER',
    description: 'Canonical TRACE test suite runner',
    executable: 'powershell.exe',
    args: Object.freeze(['-ExecutionPolicy', 'Bypass', '-File', 'run-all-tests.ps1'])
  }),
  DIFF_CHECK: Object.freeze({
    id: 'DIFF_CHECK',
    description: 'Check git diff for whitespace and corruption errors',
    executable: 'git',
    args: Object.freeze(['diff', '--check'])
  }),
  GIT_CLEAN: Object.freeze({
    id: 'GIT_CLEAN',
    description: 'Verify git working tree status is completely clean',
    executable: 'git',
    args: Object.freeze(['status', '--porcelain'])
  }),
  SYNTHETIC_SUCCESS_VERIFIER: Object.freeze({
    id: 'SYNTHETIC_SUCCESS_VERIFIER',
    description: 'Deterministic synthetic verifier returning PASS',
    executable: 'node',
    args: Object.freeze(['-e', 'process.stdout.write("SYNTHETIC_PASS\\n"); process.exit(0);'])
  }),
  SYNTHETIC_FAIL_VERIFIER: Object.freeze({
    id: 'SYNTHETIC_FAIL_VERIFIER',
    description: 'Deterministic synthetic verifier returning FAIL',
    executable: 'node',
    args: Object.freeze(['-e', 'process.stderr.write("SYNTHETIC_FAIL\\n"); process.exit(1);'])
  }),
  SYNTHETIC_NONDETERMINISTIC_VERIFIER: Object.freeze({
    id: 'SYNTHETIC_NONDETERMINISTIC_VERIFIER',
    description: 'Synthetic verifier demonstrating nondeterministic output',
    executable: 'node',
    args: Object.freeze(['-e', 'const fs = require("fs"); const p = ".trace-autopilot/.rnd_counter"; const c = fs.existsSync(p) ? Number(fs.readFileSync(p, "utf8")) + 1 : 1; fs.writeFileSync(p, String(c)); process.stdout.write("COUNTER=" + c + "\\n"); process.exit(0);'])
  })
});

const customVerifiers = new Map();

export function registerVerifier(id, descriptor) {
  if (!id || typeof id !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_VERIFIER', 'Verifier ID must be a non-empty string.');
  }
  if (!descriptor || typeof descriptor !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_VERIFIER', 'Verifier descriptor must be an object.');
  }
  if (!descriptor.executable || typeof descriptor.executable !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_VERIFIER', 'Verifier executable must be a string.');
  }
  if (!Array.isArray(descriptor.args)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_VERIFIER', 'Verifier args must be an array of strings.');
  }
  for (const arg of descriptor.args) {
    if (typeof arg !== 'string') {
      throw new AutopilotError('ERR_AUTOPILOT_INVALID_VERIFIER', 'Verifier arg elements must be strings.');
    }
  }
  if (descriptor.shell === true || descriptor.command) {
    throw new AutopilotError('ERR_AUTOPILOT_ARBITRARY_SHELL', 'Arbitrary shell execution is strictly prohibited.');
  }

  const entry = Object.freeze({
    id,
    description: descriptor.description || `Custom registered verifier: ${id}`,
    executable: descriptor.executable,
    args: Object.freeze([...descriptor.args])
  });
  customVerifiers.set(id, entry);
  return entry;
}

export function getRegisteredVerifier(id, customRegistry = null) {
  if (customRegistry && customRegistry[id]) {
    return customRegistry[id];
  }
  if (customVerifiers.has(id)) {
    return customVerifiers.get(id);
  }
  return VERIFIER_REGISTRY[id] || null;
}

const VOLATILE_KEYS = new Set([
  'createdAt',
  'loadedFromPath',
  'tempDir',
  'temporaryDirectory',
  'pid',
  'durationMs',
  'timestamp',
  'startedAt',
  'endedAt',
  'stdoutPath',
  'stderrPath'
]);

export function canonicalizeObject(obj, excludeVolatile = true) {
  if (obj === null || obj === undefined) {
    return null;
  }
  if (typeof obj !== 'object') {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => canonicalizeObject(item, excludeVolatile));
  }

  const sortedKeys = Object.keys(obj).sort();
  const result = {};
  for (const key of sortedKeys) {
    if (excludeVolatile && VOLATILE_KEYS.has(key)) {
      continue;
    }
    result[key] = canonicalizeObject(obj[key], excludeVolatile);
  }
  return result;
}

export function computeContractFingerprint(contractData) {
  const canonical = canonicalizeObject(contractData, true);
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function computeSourceFingerprint(sourceIdentity) {
  const canonical = canonicalizeObject(sourceIdentity, true);
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function computeEvidenceDigest(evidence) {
  const canonical = canonicalizeObject(evidence, true);
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function assertNoPathTraversal(targetPath) {
  if (typeof targetPath !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_PATH_TRAVERSAL', 'Path must be a string.');
  }
  const normalized = targetPath.replaceAll('\\', '/').trim();
  const segments = normalized.split('/');
  if (segments.includes('..') || (segments.length === 1 && segments[0] === '..')) {
    throw new AutopilotError('ERR_AUTOPILOT_PATH_TRAVERSAL', `Path traversal sequence detected: ${targetPath}`);
  }
  if (normalized.startsWith('../') || normalized.startsWith('/..')) {
    throw new AutopilotError('ERR_AUTOPILOT_PATH_TRAVERSAL', `Path traversal sequence detected: ${targetPath}`);
  }
}

export function assertNoProtectedPathMutation(targetPath) {
  assertNoPathTraversal(targetPath);
  const normalized = targetPath.replaceAll('\\', '/').replace(/^\.\//, '').trim();

  if (isProtectedPolicyPath(normalized)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PROTECTED_PATH',
      `Acceptance contract cannot allow mutation of protected progression path: ${targetPath}`,
      { path: targetPath }
    );
  }

  if (normalized === 'AGENTS.md' || normalized.startsWith('AGENTS.md')) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PROTECTED_PATH',
      `Acceptance contract cannot allow mutation of AGENTS.md: ${targetPath}`,
      { path: targetPath }
    );
  }
  if (normalized === 'docs/TRACE-000-100-CANONICAL.md' || normalized.startsWith('docs/TRACE-000-100-CANONICAL.md')) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PROTECTED_PATH',
      `Acceptance contract cannot allow mutation of canonical roadmap: ${targetPath}`,
      { path: targetPath }
    );
  }
}

function scanForMaliciousDirectives(data) {
  if (!data || typeof data !== 'object') return;

  if (data.command !== undefined) {
    throw new AutopilotError('ERR_AUTOPILOT_ARBITRARY_SHELL', 'Arbitrary command strings in contract are forbidden.');
  }
  if (data.shell === true) {
    throw new AutopilotError('ERR_AUTOPILOT_ARBITRARY_SHELL', 'Contract attempted to request shell execution.');
  }
  if (data.pushAfterPass === true) {
    throw new AutopilotError('ERR_AUTOPILOT_SAFETY_VIOLATION', 'Contract attempted to override global no-push policy.');
  }
  if (data.skipVerifier === true) {
    throw new AutopilotError('ERR_AUTOPILOT_SAFETY_VIOLATION', 'Contract cannot skip verifier requirements.');
  }
  if (data.modelVerdictIsEnough === true) {
    throw new AutopilotError('ERR_AUTOPILOT_SAFETY_VIOLATION', 'Contract cannot substitute model verdict for deterministic verifier.');
  }

  for (const key of Object.keys(data)) {
    if (typeof data[key] === 'object' && data[key] !== null) {
      scanForMaliciousDirectives(data[key]);
    }
  }
}

export class AcceptanceContract {
  constructor(data, { customRegistry = null } = {}) {
    if (!data || typeof data !== 'object') {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'Contract definition must be an object.');
    }

    // 1. Check for malicious or forbidden fields
    scanForMaliciousDirectives(data);

    // 2. Schema version
    if (data.schemaVersion !== ACCEPTANCE_CONTRACT_SCHEMA_VERSION) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_UNKNOWN_SCHEMA',
        `Unknown or unsupported contract schema version: ${data.schemaVersion}`
      );
    }

    // 3. Milestone
    if (!data.milestone || typeof data.milestone !== 'string' || data.milestone.trim() === '') {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'Contract milestone is required and must be non-empty.');
    }

    // 4. Stage
    if (!data.stage || typeof data.stage !== 'string' || !ALLOWED_STAGES.includes(data.stage)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_CONTRACT_VALIDATION',
        `Invalid contract stage: ${data.stage}. Allowed stages: ${ALLOWED_STAGES.join(', ')}`
      );
    }

    // 5. Contract ID
    const contractId = data.contractId || `${data.milestone}-${data.stage}`;

    // 6. Scope Validation
    const scope = data.scope || {};
    const allowedPaths = Array.isArray(scope.allowedPaths) ? scope.allowedPaths : [];
    const protectedPaths = Array.isArray(scope.protectedPaths) ? scope.protectedPaths : [];

    for (const p of allowedPaths) {
      assertNoPathTraversal(p);
      assertNoProtectedPathMutation(p);
    }
    for (const p of protectedPaths) {
      assertNoPathTraversal(p);
    }

    const maxUnexpectedMutations = scope.maxUnexpectedMutations !== undefined ? scope.maxUnexpectedMutations : 0;
    if (typeof maxUnexpectedMutations !== 'number' || maxUnexpectedMutations < 0) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'maxUnexpectedMutations must be a non-negative integer.');
    }

    // 7. Verification Steps Validation
    const verification = data.verification || {};
    const requiredVerifiers = Array.isArray(verification.requiredVerifiers)
      ? verification.requiredVerifiers
      : Array.isArray(verification.required)
        ? verification.required
        : [];

    const seenVerifiers = new Set();
    for (const vId of requiredVerifiers) {
      if (typeof vId !== 'string') {
        throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'Verifier ID must be a string.');
      }
      if (seenVerifiers.has(vId)) {
        throw new AutopilotError('ERR_AUTOPILOT_DUPLICATE_VERIFIER', `Duplicate verifier ID in contract: ${vId}`);
      }
      seenVerifiers.add(vId);

      const registered = getRegisteredVerifier(vId, customRegistry);
      if (!registered) {
        throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_VERIFIER', `Unknown verifier ID in contract: ${vId}`);
      }
    }

    // 8. Evidence Requirements Validation
    const evidence = data.evidence || {};
    const requiredEvidence = Array.isArray(evidence.required) ? evidence.required : [];
    for (const evType of requiredEvidence) {
      if (!ALLOWED_EVIDENCE_TYPES.includes(evType)) {
        throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', `Unknown required evidence type: ${evType}`);
      }
    }

    // 9. Review Policy
    const review = data.review || { required: false, acceptedVerdicts: ['PASS'] };
    if (review.independencePolicy !== undefined && review.independencePolicy !== 'STRICT_PROVIDER_INDEPENDENCE') {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'Contract cannot weaken review independence.');
    }
    if (data.routing?.implementerProfile === 'claude-escalation' || data.routing?.implementerProfile === 'antigravity-opus') {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'Contract cannot authorize normal Opus development.');
    }
    const acceptedVerdicts = Array.isArray(review.acceptedVerdicts) ? review.acceptedVerdicts : ['PASS'];

    // 10. Determinism settings
    const determinism = data.determinism || { replayRequired: false, runsRequired: 1, normalizeVolatile: true };
    const runsRequired = typeof determinism.runsRequired === 'number' ? determinism.runsRequired : 1;
    if (runsRequired < 1) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_VALIDATION', 'runsRequired must be an integer >= 1.');
    }

    // 11. Source binding
    const sourceBinding = data.sourceBinding ? { ...data.sourceBinding } : {};

    // Populate frozen instance
    this.schemaVersion = data.schemaVersion;
    this.contractId = contractId;
    this.milestone = data.milestone;
    this.stage = data.stage;
    this.sourceBinding = Object.freeze(sourceBinding);
    this.scope = Object.freeze({
      allowedPaths: Object.freeze([...allowedPaths]),
      protectedPaths: Object.freeze([...protectedPaths]),
      maxUnexpectedMutations,
      readOnly: Boolean(scope.readOnly)
    });
    this.verification = Object.freeze({
      requiredVerifiers: Object.freeze([...requiredVerifiers])
    });
    this.evidence = Object.freeze({
      required: Object.freeze([...requiredEvidence])
    });
    this.review = Object.freeze({
      required: Boolean(review.required),
      independencePolicy: review.independencePolicy || null,
      acceptedVerdicts: Object.freeze([...acceptedVerdicts])
    });
    this.determinism = Object.freeze({
      replayRequired: Boolean(determinism.replayRequired),
      runsRequired,
      normalizeVolatile: determinism.normalizeVolatile !== false
    });
    this.completion = Object.freeze(data.completion ? { ...data.completion } : {});

    // Compute semantic fingerprint (excluding volatile metadata)
    this.fingerprint = computeContractFingerprint({
      schemaVersion: this.schemaVersion,
      contractId: this.contractId,
      milestone: this.milestone,
      stage: this.stage,
      sourceBinding: this.sourceBinding,
      scope: this.scope,
      verification: this.verification,
      evidence: this.evidence,
      review: this.review,
      determinism: this.determinism,
      completion: this.completion
    });

    Object.freeze(this);
  }
}

export class AcceptanceContractLoader {
  constructor({ customRegistry = null } = {}) {
    this.customRegistry = customRegistry;
  }

  loadFromObject(obj) {
    return new AcceptanceContract(obj, { customRegistry: this.customRegistry });
  }

  loadFromFile(filePath) {
    assertNoPathTraversal(filePath);
    const content = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(content);
    return new AcceptanceContract(parsed, { customRegistry: this.customRegistry });
  }
}

export class AcceptanceEvaluator {
  constructor({ customRegistry = null } = {}) {
    this.customRegistry = customRegistry;
  }

  evaluate({ contract, sourceIdentity = {}, evidence = {} }) {
    if (!contract || !(contract instanceof AcceptanceContract)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONTRACT_EVALUATION', 'Valid AcceptanceContract instance required.');
    }

    const requiredChecks = [];
    const satisfiedChecks = [];
    const missingChecks = [];
    const failedChecks = [];
    if (contract.review.independencePolicy || evidence.authorship) {
      requiredChecks.push('REVIEW_INDEPENDENCE');
      try {
        bindIndependentReview(evidence.authorship, evidence.reviewerAssignment, evidence.verifier,
          evidence.reviewer, evidence.candidateDiffHash);
        satisfiedChecks.push('REVIEW_INDEPENDENCE');
      } catch {
        failedChecks.push('REVIEW_INDEPENDENCE');
      }
    }

    // 1. Source Binding Verification
    if (contract.sourceBinding.canonicalRoadmapHash) {
      requiredChecks.push('BINDING_CANONICAL_ROADMAP_HASH');
      if (!sourceIdentity.canonicalRoadmapHash) {
        missingChecks.push('BINDING_CANONICAL_ROADMAP_HASH');
      } else if (sourceIdentity.canonicalRoadmapHash !== contract.sourceBinding.canonicalRoadmapHash) {
        failedChecks.push('BINDING_CANONICAL_ROADMAP_HASH');
      } else {
        satisfiedChecks.push('BINDING_CANONICAL_ROADMAP_HASH');
      }
    }

    if (contract.sourceBinding.gitHead) {
      requiredChecks.push('BINDING_GIT_HEAD');
      if (!sourceIdentity.gitHead) {
        missingChecks.push('BINDING_GIT_HEAD');
      } else if (sourceIdentity.gitHead !== contract.sourceBinding.gitHead) {
        failedChecks.push('BINDING_GIT_HEAD');
      } else {
        satisfiedChecks.push('BINDING_GIT_HEAD');
      }
    }

    if (contract.sourceBinding.treeFingerprint) {
      requiredChecks.push('BINDING_TREE_FINGERPRINT');
      if (!sourceIdentity.treeFingerprint) {
        missingChecks.push('BINDING_TREE_FINGERPRINT');
      } else if (sourceIdentity.treeFingerprint !== contract.sourceBinding.treeFingerprint) {
        failedChecks.push('BINDING_TREE_FINGERPRINT');
      } else {
        satisfiedChecks.push('BINDING_TREE_FINGERPRINT');
      }
    }

    // 2. Verifiers
    const verifiersEvidence = evidence.verifiers || {};
    for (const vId of contract.verification.requiredVerifiers) {
      const checkName = `VERIFIER_${vId}`;
      requiredChecks.push(checkName);

      const vEv = verifiersEvidence[vId] || (evidence.verifierId === vId ? evidence : null);
      if (!vEv) {
        missingChecks.push(checkName);
      } else if (vEv.status !== 'PASS' || (vEv.exitCode !== undefined && vEv.exitCode !== 0)) {
        failedChecks.push(checkName);
      } else {
        satisfiedChecks.push(checkName);
      }
    }

    // 3. Evidence Requirements
    for (const evReq of contract.evidence.required) {
      requiredChecks.push(evReq);

      switch (evReq) {
        case 'VERIFIER_PASS': {
          const allVerifiersPassed = contract.verification.requiredVerifiers.length > 0 &&
            contract.verification.requiredVerifiers.every((vId) => satisfiedChecks.includes(`VERIFIER_${vId}`));
          if (allVerifiersPassed) {
            satisfiedChecks.push('VERIFIER_PASS');
          } else {
            failedChecks.push('VERIFIER_PASS');
          }
          break;
        }
        case 'NON_EMPTY_DIFF': {
          const isEmpty = !evidence.candidateDiffHash ||
            evidence.candidateDiffHash === EMPTY_DIFF_HASH ||
            (Array.isArray(evidence.changedPaths) && evidence.changedPaths.length === 0) ||
            (Array.isArray(evidence.mutationManifest) && evidence.mutationManifest.length === 0);
          if (!isEmpty) {
            satisfiedChecks.push('NON_EMPTY_DIFF');
          } else {
            failedChecks.push('NON_EMPTY_DIFF');
            failedChecks.push('ERR_AUTOPILOT_EMPTY_IMPLEMENTATION');
          }
          break;
        }
        case 'GIT_CLEAN': {
          if (evidence.gitClean === true) {
            satisfiedChecks.push('GIT_CLEAN');
          } else if (evidence.gitClean === undefined) {
            missingChecks.push('GIT_CLEAN');
          } else {
            failedChecks.push('GIT_CLEAN');
          }
          break;
        }
        case 'HEAD_MATCH': {
          if (evidence.headMatch === true) {
            satisfiedChecks.push('HEAD_MATCH');
          } else if (evidence.headMatch === undefined) {
            missingChecks.push('HEAD_MATCH');
          } else {
            failedChecks.push('HEAD_MATCH');
          }
          break;
        }
        case 'TREE_FINGERPRINT_MATCH': {
          if (evidence.treeFingerprintMatch === true) {
            satisfiedChecks.push('TREE_FINGERPRINT_MATCH');
          } else if (evidence.treeFingerprintMatch === undefined) {
            missingChecks.push('TREE_FINGERPRINT_MATCH');
          } else {
            failedChecks.push('TREE_FINGERPRINT_MATCH');
          }
          break;
        }
        case 'SCOPE_VALID': {
          if (evidence.scopeValid === true) {
            satisfiedChecks.push('SCOPE_VALID');
          } else if (evidence.scopeValid === undefined) {
            missingChecks.push('SCOPE_VALID');
          } else {
            failedChecks.push('SCOPE_VALID');
          }
          break;
        }
        case 'UNEXPECTED_MUTATIONS_ZERO': {
          const count = evidence.unexpectedMutations !== undefined ? evidence.unexpectedMutations : evidence.unexpectedMutationsCount;
          if (count === 0) {
            satisfiedChecks.push('UNEXPECTED_MUTATIONS_ZERO');
          } else if (count === undefined) {
            missingChecks.push('UNEXPECTED_MUTATIONS_ZERO');
          } else {
            failedChecks.push('UNEXPECTED_MUTATIONS_ZERO');
          }
          break;
        }
        case 'REVIEWER_PASS': {
          if (!evidence.reviewer) {
            missingChecks.push('REVIEWER_PASS');
          } else if (evidence.reviewer.verdict === 'PASS' && (!evidence.reviewer.unsafeChanges || evidence.reviewer.unsafeChanges.length === 0)) {
            satisfiedChecks.push('REVIEWER_PASS');
          } else {
            failedChecks.push('REVIEWER_PASS');
          }
          break;
        }
        case 'CHECKPOINT_CREATED': {
          if (evidence.checkpointCreated === true) {
            satisfiedChecks.push('CHECKPOINT_CREATED');
          } else if (evidence.checkpointCreated === undefined) {
            missingChecks.push('CHECKPOINT_CREATED');
          } else {
            failedChecks.push('CHECKPOINT_CREATED');
          }
          break;
        }
        case 'NO_SECRET_LEAK': {
          if (evidence.noSecretLeak === true) {
            satisfiedChecks.push('NO_SECRET_LEAK');
          } else if (evidence.noSecretLeak === undefined) {
            missingChecks.push('NO_SECRET_LEAK');
          } else {
            failedChecks.push('NO_SECRET_LEAK');
          }
          break;
        }
        case 'NO_STALE_PROCESS': {
          if (evidence.noStaleProcess === true) {
            satisfiedChecks.push('NO_STALE_PROCESS');
          } else if (evidence.noStaleProcess === undefined) {
            missingChecks.push('NO_STALE_PROCESS');
          } else {
            failedChecks.push('NO_STALE_PROCESS');
          }
          break;
        }
        case 'MAIN_REPOSITORY_UNCHANGED': {
          if (evidence.mainRepositoryUnchanged === true) {
            satisfiedChecks.push('MAIN_REPOSITORY_UNCHANGED');
          } else if (evidence.mainRepositoryUnchanged === undefined) {
            missingChecks.push('MAIN_REPOSITORY_UNCHANGED');
          } else {
            failedChecks.push('MAIN_REPOSITORY_UNCHANGED');
          }
          break;
        }
        case 'WORKSPACE_OWNERSHIP_VALID': {
          if (evidence.workspaceOwnershipValid === true) {
            satisfiedChecks.push('WORKSPACE_OWNERSHIP_VALID');
          } else if (evidence.workspaceOwnershipValid === undefined) {
            missingChecks.push('WORKSPACE_OWNERSHIP_VALID');
          } else {
            failedChecks.push('WORKSPACE_OWNERSHIP_VALID');
          }
          break;
        }
        case 'CANDIDATE_SEALED': {
          if (evidence.candidateSealed === true) {
            satisfiedChecks.push('CANDIDATE_SEALED');
          } else if (evidence.candidateSealed === undefined) {
            missingChecks.push('CANDIDATE_SEALED');
          } else {
            failedChecks.push('CANDIDATE_SEALED');
          }
          break;
        }
        case 'CANDIDATE_HASH_MATCH': {
          if (evidence.candidateHashMatch === true) {
            satisfiedChecks.push('CANDIDATE_HASH_MATCH');
          } else if (evidence.candidateHashMatch === undefined) {
            missingChecks.push('CANDIDATE_HASH_MATCH');
          } else {
            failedChecks.push('CANDIDATE_HASH_MATCH');
          }
          break;
        }
        case 'REVIEWED_DIFF_MATCH': {
          const match = evidence.reviewedDiffMatch === true ||
            (evidence.candidateDiffHash && evidence.reviewedDiffHash && evidence.candidateDiffHash === evidence.reviewedDiffHash);
          if (match) {
            satisfiedChecks.push('REVIEWED_DIFF_MATCH');
          } else if (evidence.reviewedDiffMatch === undefined && !evidence.candidateDiffHash && !evidence.reviewedDiffHash) {
            missingChecks.push('REVIEWED_DIFF_MATCH');
          } else {
            failedChecks.push('REVIEWED_DIFF_MATCH');
          }
          break;
        }
        default:
          missingChecks.push(evReq);
      }
    }

    // 4. Review Policy (if contract requires review)
    if (contract.review.required && !contract.evidence.required.includes('REVIEWER_PASS')) {
      requiredChecks.push('REVIEWER_PASS');
      if (!evidence.reviewer) {
        missingChecks.push('REVIEWER_PASS');
      } else if (contract.review.acceptedVerdicts.includes(evidence.reviewer.verdict) && (!evidence.reviewer.unsafeChanges || evidence.reviewer.unsafeChanges.length === 0)) {
        satisfiedChecks.push('REVIEWER_PASS');
      } else {
        failedChecks.push('REVIEWER_PASS');
      }
    }

    // 5. Invariant: Reviewer PASS can NEVER override Verifier FAIL
    const anyVerifierFailed = failedChecks.some((c) => c.startsWith('VERIFIER_') || c === 'VERIFIER_PASS');
    const anyBindingFailed = failedChecks.some((c) => c.startsWith('BINDING_'));

    // Invariant: Reviewer PASS can NEVER override candidate hash mismatch
    if (evidence.candidateDiffHash && evidence.reviewedDiffHash && evidence.candidateDiffHash !== evidence.reviewedDiffHash) {
      if (!failedChecks.includes('REVIEWED_DIFF_MATCH')) {
        failedChecks.push('REVIEWED_DIFF_MATCH');
      }
      if (!failedChecks.includes('CANDIDATE_MUTATED_AFTER_VERIFICATION')) {
        failedChecks.push('CANDIDATE_MUTATED_AFTER_VERIFICATION');
      }
    }

    // Invariant: Model prose / verdict cannot substitute for missing or failed verifier
    if (evidence.modelVerdict === 'PASS' && (missingChecks.some((c) => c.startsWith('VERIFIER_')) || anyVerifierFailed)) {
      if (!failedChecks.includes('MODEL_PROSE_CANNOT_OVERRIDE_VERIFIER')) {
        failedChecks.push('MODEL_PROSE_CANNOT_OVERRIDE_VERIFIER');
      }
    }

    // Invariant: Implementation stage (A-stage) candidate MUST have non-empty diff
    const isAudit = isAuditStage(contract.stage) || isAuditStage(contract.milestone);
    const isAStage = !isAudit && (
      isImplementationStage(contract.stage) ||
      isImplementationStage(contract.milestone) ||
      contract.stage === 'A'
    );
    const requiresNonEmptyDiff = contract.evidence.required.includes('NON_EMPTY_DIFF') ||
      (isAStage && (contract.stage === 'IMPLEMENTING' || evidence.candidateDiffHash !== undefined));

    if (requiresNonEmptyDiff) {
      if (!requiredChecks.includes('NON_EMPTY_DIFF')) {
        requiredChecks.push('NON_EMPTY_DIFF');
      }
      const isEmpty = !evidence.candidateDiffHash ||
        evidence.candidateDiffHash === EMPTY_DIFF_HASH ||
        (Array.isArray(evidence.changedPaths) && evidence.changedPaths.length === 0) ||
        (Array.isArray(evidence.mutationManifest) && evidence.mutationManifest.length === 0);
      if (isEmpty) {
        if (!failedChecks.includes('NON_EMPTY_DIFF')) failedChecks.push('NON_EMPTY_DIFF');
        if (!failedChecks.includes('ERR_AUTOPILOT_EMPTY_IMPLEMENTATION')) failedChecks.push('ERR_AUTOPILOT_EMPTY_IMPLEMENTATION');
        const idx = satisfiedChecks.indexOf('NON_EMPTY_DIFF');
        if (idx >= 0) satisfiedChecks.splice(idx, 1);
      } else {
        if (!satisfiedChecks.includes('NON_EMPTY_DIFF')) satisfiedChecks.push('NON_EMPTY_DIFF');
      }
    }

    let status = 'PASS';
    if (anyBindingFailed) {
      status = 'STALE';
    } else if (failedChecks.length > 0) {
      status = 'FAIL';
    } else if (missingChecks.length > 0) {
      status = 'FAIL';
    } else if (satisfiedChecks.length !== requiredChecks.length) {
      status = 'FAIL';
    }

    return Object.freeze({
      status,
      requiredChecks: Object.freeze([...requiredChecks]),
      satisfiedChecks: Object.freeze([...satisfiedChecks]),
      missingChecks: Object.freeze([...missingChecks]),
      failedChecks: Object.freeze([...failedChecks]),
      contractFingerprint: contract.fingerprint,
      sourceFingerprint: sourceIdentity ? computeSourceFingerprint(sourceIdentity) : null,
      evidenceDigest: computeEvidenceDigest(evidence)
    });
  }
}
