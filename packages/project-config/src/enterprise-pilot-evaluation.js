import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  verifyEnterprisePilotAcceptance,
  EnterprisePilotAcceptanceError
} from './enterprise-pilot-acceptance.js';

export const ENTERPRISE_PILOT_EVALUATION_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_PILOT_EVALUATION_INVALID_ARGUMENT',
  SCHEMA_INVALID: 'ERR_PILOT_EVALUATION_SCHEMA_INVALID',
  GIT_IDENTITY_FAILED: 'ERR_PILOT_EVALUATION_GIT_IDENTITY_FAILED',
  REPOSITORY_DIRTY: 'ERR_PILOT_EVALUATION_REPOSITORY_DIRTY',
  COMMIT_MISMATCH: 'ERR_PILOT_EVALUATION_COMMIT_MISMATCH',
  PREFLIGHT_FAILED: 'ERR_PILOT_EVALUATION_PREFLIGHT_FAILED',
  CONFIG_INVALID: 'ERR_PILOT_EVALUATION_CONFIG_INVALID',
  TOOLCHAIN_MISSING: 'ERR_PILOT_EVALUATION_TOOLCHAIN_MISSING',
  SOURCE_MODIFIED: 'ERR_PILOT_EVALUATION_SOURCE_MODIFIED',
  GENERATION_FAILED: 'ERR_PILOT_EVALUATION_GENERATION_FAILED',
  ANALYSIS_FAILED: 'ERR_PILOT_EVALUATION_ANALYSIS_FAILED',
  ACCEPTANCE_FAILED: 'ERR_PILOT_EVALUATION_ACCEPTANCE_FAILED',
  EVALUATION_HASH_MISMATCH: 'ERR_PILOT_EVALUATION_HASH_MISMATCH',
  TAMPERING_DETECTED: 'ERR_PILOT_EVALUATION_TAMPERING_DETECTED',
  PATH_ESCAPE: 'ERR_PILOT_EVALUATION_PATH_ESCAPE',
  ABSOLUTE_PATH_FORBIDDEN: 'ERR_PILOT_EVALUATION_ABSOLUTE_PATH_FORBIDDEN',
  ARTIFACT_MISSING: 'ERR_PILOT_EVALUATION_ARTIFACT_MISSING',
  NETWORK_FORBIDDEN: 'ERR_PILOT_EVALUATION_NETWORK_FORBIDDEN',
  EVALUATION_REJECTED: 'ERR_PILOT_EVALUATION_REJECTED'
});

export class EnterprisePilotEvaluationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EnterprisePilotEvaluationError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new EnterprisePilotEvaluationError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort(compareText).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRelativePath(value) {
  if (typeof value !== 'string') return '';
  return value.split(sep).join('/');
}

function readGitIdentity(repositoryRoot) {
  const result = spawnSync('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Git HEAD identity cannot be established.');
  }
  const commitHash = result.stdout.trim();
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'HEAD is not a valid 40-lowercase-hex commit identity.');
  }
  const statusResult = spawnSync('git', ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (statusResult.error || statusResult.status !== 0) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Git status cannot be determined.');
  }
  const isClean = statusResult.stdout.trim() === '';
  return { commitHash, isClean };
}

/**
 * Builds the deterministic Enterprise Pilot Evaluation manifest.
 */
export function buildEnterprisePilotEvaluation(options = {}) {
  if (!isObject(options)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.INVALID_ARGUMENT, 'buildEnterprisePilotEvaluation requires an options object.');
  }

  const {
    git = {},
    repositoryIdentity = {},
    preflight = {},
    prerequisites = {},
    targets = [],
    gates = {},
    reasons = [],
    status = 'PILOT_READY'
  } = options;

  const sortedTargets = [];
  if (Array.isArray(targets)) {
    const list = [...targets].sort((a, b) => compareText(a.targetId || '', b.targetId || ''));
    for (const t of list) {
      sortedTargets.push({
        targetId: t.targetId,
        topologyNodeId: t.topologyNodeId,
        targetKind: t.targetKind,
        relativeRoot: normalizeRelativePath(t.relativeRoot),
        status: t.status,
        evidenceFile: t.evidenceFile,
        evidenceSha256: t.evidenceSha256,
        targetSha256: t.targetSha256,
        ...(t.targetManifestSha256 ? { targetManifestSha256: t.targetManifestSha256 } : {}),
        ...(t.variantId ? {
          variantId: t.variantId,
          effectiveConfigurationSha256: t.effectiveConfigurationSha256
        } : {})
      });
    }
  }

  const isOfflinePass = preflight.offlineBoundary === 'PASS';
  const isPreflightPass = preflight.git === 'PASS'
    && preflight.config === 'PASS'
    && preflight.toolchain === 'PASS'
    && preflight.pathSafety === 'PASS'
    && isOfflinePass;

  const allReasons = Array.isArray(reasons) ? [...reasons] : [];
  if (!isOfflinePass && !allReasons.includes(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN)) {
    allReasons.push(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
  }
  const sortedReasons = [...new Set(allReasons)].sort(compareText);

  const requiredGateKeys = ['preflight', 'generation', 'analysis', 'acceptance', 'invariants'];
  const formattedGates = {};
  for (const k of requiredGateKeys) {
    const g = gates[k] || {};
    let gateStatus = g.status === 'PASS' ? 'PASS' : 'FAIL';
    if (k === 'preflight' && !isPreflightPass) {
      gateStatus = 'FAIL';
    }
    const gateReasons = Array.isArray(g.reasonCodes) ? [...g.reasonCodes] : [];
    if (k === 'preflight' && !isOfflinePass && !gateReasons.includes(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN)) {
      gateReasons.push(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN);
    }
    formattedGates[k] = {
      gateId: g.gateId || `GATE_${k.toUpperCase()}`,
      status: gateStatus,
      reasonCodes: [...new Set(gateReasons)].sort(compareText)
    };
  }

  const manifestWithoutDigest = {
    schemaVersion: '1.0.0',
    strategy: 'offline-enterprise-local-runner',
    status: status === 'PILOT_READY' && sortedReasons.length === 0 && Object.values(formattedGates).every(g => g.status === 'PASS')
      ? 'PILOT_READY'
      : 'NOT_READY',
    git: {
      commitHash: git.commitHash || '',
      isClean: git.isClean === true
    },
    repositoryIdentity: {
      commitHash: repositoryIdentity.commitHash || git.commitHash || '',
      relativeArtifactsDir: normalizeRelativePath(repositoryIdentity.relativeArtifactsDir || 'deploy/artifacts')
    },
    preflight: {
      git: preflight.git === 'PASS' ? 'PASS' : 'FAIL',
      config: preflight.config === 'PASS' ? 'PASS' : 'FAIL',
      toolchain: preflight.toolchain === 'PASS' ? 'PASS' : 'FAIL',
      pathSafety: preflight.pathSafety === 'PASS' ? 'PASS' : 'FAIL',
      offlineBoundary: isOfflinePass ? 'PASS' : 'FAIL'
    },
    prerequisites: {
      topologySha256: prerequisites.topologySha256 || null,
      targetPlanSha256: prerequisites.targetPlanSha256 || null,
      aggregateEvidenceSha256: prerequisites.aggregateEvidenceSha256 || null,
      variantPlanSha256: prerequisites.variantPlanSha256 || null,
      provenanceSha256: prerequisites.provenanceSha256 || null,
      acceptanceSha256: prerequisites.acceptanceSha256 || null
    },
    targetCount: sortedTargets.length,
    targets: sortedTargets,
    gates: formattedGates,
    reasons: sortedReasons
  };

  const evaluationSha256 = sha256(canonicalJson(manifestWithoutDigest));
  return {
    ...manifestWithoutDigest,
    evaluationSha256
  };
}

/**
 * Deeply verifies the Enterprise Pilot Evaluation manifest fail-closed.
 */
export function verifyEnterprisePilotEvaluation(manifest, options = {}) {
  if (!isObject(manifest)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.SCHEMA_INVALID, 'Enterprise pilot evaluation manifest must be an object.');
  }
  if (manifest.schemaVersion !== '1.0.0') {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.SCHEMA_INVALID, `Unsupported schemaVersion: ${manifest.schemaVersion}`);
  }
  if (manifest.strategy !== 'offline-enterprise-local-runner') {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.SCHEMA_INVALID, `Unsupported strategy: ${manifest.strategy}`);
  }

  // Top-level checksum verification
  const { evaluationSha256, ...withoutDigest } = manifest;
  if (!evaluationSha256 || !/^[a-f0-9]{64}$/u.test(evaluationSha256)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.EVALUATION_HASH_MISMATCH, 'Evaluation manifest missing valid evaluationSha256 digest.');
  }

  const computedHash = sha256(canonicalJson(withoutDigest));
  if (evaluationSha256 !== computedHash) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.EVALUATION_HASH_MISMATCH, 'Evaluation manifest SHA-256 does not match canonical content.');
  }

  if (options.expectedEvaluationHash && evaluationSha256 !== options.expectedEvaluationHash) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.EVALUATION_HASH_MISMATCH, 'Evaluation manifest SHA-256 does not match expected hash.');
  }

  // Git identity
  if (!isObject(manifest.git) || !/^[a-f0-9]{40}$/u.test(manifest.git.commitHash || '')) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Evaluation manifest Git identity is missing or malformed.');
  }
  if (manifest.git.isClean !== true) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.REPOSITORY_DIRTY, 'Evaluation manifest requires clean Git status.');
  }
  const commitHash = manifest.git.commitHash;

  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.COMMIT_MISMATCH, `Evaluation commit ${commitHash} does not match expected HEAD ${options.expectedHead}.`);
  }

  if (options.repositoryRoot) {
    const root = realpathSync(resolve(options.repositoryRoot));
    const currentHead = readGitIdentity(root).commitHash;
    if (commitHash !== currentHead) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.COMMIT_MISMATCH, `Repository HEAD ${currentHead} does not match manifest commit ${commitHash}.`);
    }
  }

  // Gates integrity
  if (!isObject(manifest.gates)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.SCHEMA_INVALID, 'Evaluation manifest gates must be an object.');
  }
  const requiredGates = ['preflight', 'generation', 'analysis', 'acceptance', 'invariants'];
  for (const g of requiredGates) {
    if (!manifest.gates[g] || !isObject(manifest.gates[g])) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.SCHEMA_INVALID, `Missing gate result for ${g}.`);
    }
  }

  // Preflight offline boundary integrity
  if (manifest.preflight?.offlineBoundary !== 'PASS') {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN, 'Evaluation manifest preflight offlineBoundary is not PASS.');
  }

  // Status verification
  if (options.expectedStatus && manifest.status !== options.expectedStatus) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.EVALUATION_REJECTED, `Evaluation status is ${manifest.status}, expected ${options.expectedStatus}.`);
  }

  const isPilotReady = manifest.status === 'PILOT_READY';
  if (!isPilotReady && !options.allowRejected) {
    const reason = (manifest.reasons && manifest.reasons[0]) || ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.EVALUATION_REJECTED;
    fail(reason, `Enterprise pilot evaluation was not ready (status: ${manifest.status}).`);
  }

  if (isPilotReady) {
    for (const g of requiredGates) {
      if (manifest.gates[g].status !== 'PASS') {
        fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TAMPERING_DETECTED, `PILOT_READY manifest contains non-PASS gate ${g}.`);
      }
    }
    if (!Array.isArray(manifest.reasons) || manifest.reasons.length > 0) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TAMPERING_DETECTED, 'PILOT_READY manifest must have empty reasons array.');
    }
    if ('edges' in manifest || (manifest.prerequisites && 'edges' in manifest.prerequisites)) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TAMPERING_DETECTED, 'Evaluation manifest must not contain application edges.');
    }
  }

  // Deep disk verification if artifactsRoot is supplied
  if (options.artifactsRoot) {
    const artRoot = realpathSync(resolve(options.artifactsRoot));
    const acceptancePath = join(artRoot, 'enterprise-pilot-acceptance.json');
    if (!existsSync(acceptancePath)) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.ARTIFACT_MISSING, 'enterprise-pilot-acceptance.json missing in artifactsRoot.');
    }
    const acceptanceBytes = readFileSync(acceptancePath, 'utf8');
    let diskAcceptance;
    try {
      diskAcceptance = JSON.parse(acceptanceBytes);
    } catch {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TAMPERING_DETECTED, 'enterprise-pilot-acceptance.json is malformed JSON.');
    }
    if (diskAcceptance.acceptanceSha256 !== manifest.prerequisites.acceptanceSha256) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TAMPERING_DETECTED, 'Disk acceptance hash does not match evaluation prerequisites.');
    }

    try {
      verifyEnterprisePilotAcceptance(diskAcceptance, {
        repositoryRoot: options.repositoryRoot,
        artifactsRoot: artRoot,
        expectedHead: commitHash
      });
    } catch (e) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.ACCEPTANCE_FAILED, `Underlying pilot acceptance verification failed: ${e.message}`);
    }
  }

  return true;
}
