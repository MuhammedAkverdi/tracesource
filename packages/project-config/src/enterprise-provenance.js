import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  verifyProjectTopology,
  ProjectTopologyError
} from './project-topology.js';
import {
  verifyTargetPlan,
  verifyMultiTargetEvidence,
  MultiTargetError
} from './multi-target.js';
import {
  verifyBuildVariantPlan,
  BuildVariantError
} from './build-variants.js';

export const ENTERPRISE_PROVENANCE_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_ENTERPRISE_PROVENANCE_INVALID_ARGUMENT',
  SCHEMA_INVALID: 'ERR_ENTERPRISE_PROVENANCE_SCHEMA_INVALID',
  GIT_IDENTITY: 'ERR_ENTERPRISE_PROVENANCE_GIT_IDENTITY',
  REPOSITORY_DIRTY: 'ERR_ENTERPRISE_PROVENANCE_REPOSITORY_DIRTY',
  COMMIT_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_COMMIT_MISMATCH',
  TOPOLOGY_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TOPOLOGY_MISMATCH',
  TARGET_PLAN_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TARGET_PLAN_MISMATCH',
  AGGREGATE_CHECKSUM_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_AGGREGATE_CHECKSUM_MISMATCH',
  BUILD_VARIANTS_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_BUILD_VARIANTS_MISMATCH',
  TARGET_SET_INCOMPLETE: 'ERR_ENTERPRISE_PROVENANCE_TARGET_SET_INCOMPLETE',
  TARGET_DUPLICATE_ID: 'ERR_ENTERPRISE_PROVENANCE_TARGET_DUPLICATE_ID',
  TARGET_MEMBERSHIP_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TARGET_MEMBERSHIP_MISMATCH',
  TOPOLOGY_NODE_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TOPOLOGY_NODE_MISMATCH',
  TARGET_KIND_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TARGET_KIND_MISMATCH',
  TARGET_ROOT_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TARGET_ROOT_MISMATCH',
  EVIDENCE_CHECKSUM_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_EVIDENCE_CHECKSUM_MISMATCH',
  TARGET_MANIFEST_CHECKSUM_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_TARGET_MANIFEST_CHECKSUM_MISMATCH',
  CONFIGURATION_CHECKSUM_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_CONFIGURATION_CHECKSUM_MISMATCH',
  CROSS_TARGET_INJECTION: 'ERR_ENTERPRISE_PROVENANCE_CROSS_TARGET_INJECTION',
  OWNERSHIP_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_OWNERSHIP_MISMATCH',
  CHECKSUM_MISMATCH: 'ERR_ENTERPRISE_PROVENANCE_CHECKSUM_MISMATCH',
  ABSOLUTE_PATH_FORBIDDEN: 'ERR_ENTERPRISE_PROVENANCE_ABSOLUTE_PATH_FORBIDDEN',
  PATH_ESCAPE: 'ERR_ENTERPRISE_PROVENANCE_PATH_ESCAPE',
  SOURCE_MISSING: 'ERR_ENTERPRISE_PROVENANCE_SOURCE_MISSING'
});

export class EnterpriseProvenanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EnterpriseProvenanceError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new EnterpriseProvenanceError(code, message);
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
  return value.split(sep).join('/');
}

function isMachineAbsolutePath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  if (isAbsolute(targetPath)) return true;
  if (/^[A-Za-z]:[\\/]/u.test(targetPath)) return true;
  if (targetPath.startsWith('\\\\') || targetPath.startsWith('//')) return true;
  return false;
}

function escapesRepository(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return true;
  const parts = targetPath.split(/[\\/]/u);
  if (parts.some(p => p === '..')) return true;
  return false;
}

function runGit(repositoryRoot, args, code = ENTERPRISE_PROVENANCE_ERROR_CODES.GIT_IDENTITY) {
  const result = spawnSync('git', ['-C', repositoryRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) {
    fail(code, 'Enterprise provenance Git provenance cannot be established.');
  }
  return result.stdout.trim();
}

function readGitIdentity(repositoryRoot) {
  const commitHash = runGit(repositoryRoot, ['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.GIT_IDENTITY, 'Enterprise provenance requires an exact lowercase Git commit.');
  }
  const porcelain = runGit(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']);
  if (porcelain !== '') {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.REPOSITORY_DIRTY, 'Enterprise provenance resolution requires a clean repository.');
  }
  return commitHash;
}

/**
 * Builds the canonical Enterprise Multi-Target Provenance Manifest.
 */
export function buildEnterpriseProvenance({
  repositoryRoot,
  topology,
  targetPlan,
  multiTargetEvidence,
  variantPlan,
  targetResults,
  artifactsRoot,
  git
}) {
  if (!isObject(topology) || !isObject(targetPlan)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.INVALID_ARGUMENT, 'topology and targetPlan are required objects.');
  }

  let commitHash = git?.commitHash || null;
  if (repositoryRoot) {
    const root = realpathSync(resolve(repositoryRoot));
    commitHash = readGitIdentity(root);
  } else if (!commitHash || !/^[a-f0-9]{40}$/u.test(commitHash) || git?.isClean !== true) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.GIT_IDENTITY, 'Clean Git identity is required for enterprise provenance.');
  }

  if (topology.git?.commitHash !== commitHash) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, 'Topology commit does not match repository HEAD.');
  }
  if (targetPlan.git?.commitHash !== commitHash) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, 'Target plan commit does not match repository HEAD.');
  }

  try {
    verifyProjectTopology(topology, { expectedHead: commitHash });
  } catch (error) {
    if (error instanceof ProjectTopologyError) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, `Project topology verification failed: ${error.message}`);
    }
    throw error;
  }

  try {
    verifyTargetPlan(targetPlan, {
      expectedHead: commitHash,
      expectedTopologyHash: topology.topologySha256,
      topology
    });
  } catch (error) {
    if (error instanceof MultiTargetError) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, `Target plan verification failed: ${error.message}`);
    }
    throw error;
  }

  if (!Array.isArray(targetPlan.targets) || targetPlan.targets.length === 0) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_SET_INCOMPLETE, 'Target plan contains zero targets.');
  }

  const isMultiTarget = targetPlan.targets.length > 1;

  if (isMultiTarget) {
    if (!multiTargetEvidence || !isObject(multiTargetEvidence)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Multi-target enterprise provenance requires TRACE-020 multiTargetEvidence.');
    }
  }

  if (multiTargetEvidence) {
    if (!isObject(multiTargetEvidence) || !multiTargetEvidence.aggregateSha256 || !/^[a-f0-9]{64}$/u.test(multiTargetEvidence.aggregateSha256)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Multi-target evidence missing valid aggregateSha256.');
    }
    if (multiTargetEvidence.git?.commitHash !== commitHash) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, 'Multi-target evidence commit does not match repository HEAD.');
    }
    if (multiTargetEvidence.topologySha256 !== topology.topologySha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, 'Multi-target evidence topologySha256 does not match topology.');
    }
    if (multiTargetEvidence.targetPlanSha256 !== targetPlan.targetPlanSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Multi-target evidence targetPlanSha256 does not match target plan.');
    }
    try {
      verifyMultiTargetEvidence(multiTargetEvidence, {
        expectedHead: commitHash,
        expectedTopologyHash: topology.topologySha256,
        expectedPlanHash: targetPlan.targetPlanSha256
      });
    } catch (error) {
      if (error instanceof MultiTargetError) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, `Multi-target evidence verification failed: ${error.message}`);
      }
      throw error;
    }
  }

  if (variantPlan) {
    if (variantPlan.git?.commitHash !== commitHash) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, 'Build variant plan commit does not match repository HEAD.');
    }
    if (variantPlan.topologySha256 !== topology.topologySha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, 'Build variant plan topologySha256 does not match topology.');
    }
    if (variantPlan.targetPlanSha256 !== targetPlan.targetPlanSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Build variant plan targetPlanSha256 does not match target plan.');
    }
  }

  // Index candidate results by targetId
  const resultMap = new Map();
  if (Array.isArray(targetResults)) {
    for (const res of targetResults) {
      if (res?.targetId) resultMap.set(res.targetId, res);
    }
  } else if (Array.isArray(multiTargetEvidence?.targets)) {
    for (const res of multiTargetEvidence.targets) {
      if (res?.targetId) resultMap.set(res.targetId, res);
    }
  }

  // Index variant plan targets by targetId
  const variantMap = new Map();
  if (Array.isArray(variantPlan?.targets)) {
    for (const vt of variantPlan.targets) {
      if (vt?.targetId) variantMap.set(vt.targetId, vt);
    }
  }

  const sortedPlannedTargets = [...targetPlan.targets].sort((a, b) => compareText(a.targetId, b.targetId));
  const provenanceTargets = [];

  for (const planned of sortedPlannedTargets) {
    const result = resultMap.get(planned.targetId) || null;
    const variantTarget = variantMap.get(planned.targetId) || null;

    const artifactDir = planned.artifactSubdir || result?.artifactDir || null;
    const evidenceFile = result?.evidenceFile || (planned.targetKind === 'maven_module' ? 'java-index.json' : 'manifest.json');
    let evidenceSha256 = result?.evidenceSha256 || null;
    let targetSha256 = result?.targetSha256 || null;
    let targetManifestSha256 = null;
    let configurationSha256 = null;

    if (artifactsRoot) {
      const artRoot = realpathSync(resolve(artifactsRoot));
      const targetDir = artifactDir && artifactDir !== '.' ? resolve(artRoot, artifactDir) : artRoot;

      const evidenceCandidate = resolve(targetDir, evidenceFile);
      if (existsSync(evidenceCandidate)) {
        const evBytes = readFileSync(evidenceCandidate);
        const actualSha = sha256(evBytes);
        if (evidenceSha256 && evidenceSha256 !== actualSha) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH, `Evidence SHA mismatch for target ${planned.targetId}.`);
        }
        evidenceSha256 = actualSha;
      }

      const targetManifestCandidate = resolve(targetDir, 'target-manifest.json');
      if (existsSync(targetManifestCandidate)) {
        const tmBytes = readFileSync(targetManifestCandidate);
        targetManifestSha256 = sha256(tmBytes);
        try {
          const parsedTm = JSON.parse(tmBytes.toString('utf8'));
          if (parsedTm.targetSha256) {
            targetSha256 = parsedTm.targetSha256;
          }
        } catch {}
      }

      const configCandidate = resolve(targetDir, 'resolved-configuration.json');
      if (existsSync(configCandidate)) {
        const cfgBytes = readFileSync(configCandidate);
        configurationSha256 = sha256(cfgBytes);
      }
    }

    if (!evidenceSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH, `Missing evidenceSha256 for target ${planned.targetId}.`);
    }

    if (!targetSha256) {
      targetSha256 = evidenceSha256;
    }

    let boundVariant = null;
    if (variantTarget) {
      boundVariant = {
        targetId: planned.targetId,
        topologyNodeId: planned.topologyNodeId,
        variantId: variantTarget.variantId,
        variantKind: variantTarget.variantKind,
        variantName: variantTarget.variantName,
        effectiveConfigurationSha256: variantTarget.effectiveConfigurationSha256
      };
    } else if (result?.variantId) {
      boundVariant = {
        targetId: planned.targetId,
        topologyNodeId: planned.topologyNodeId,
        variantId: result.variantId,
        variantKind: result.variantKind || 'trace-explicit',
        variantName: result.variantName || result.variantId,
        effectiveConfigurationSha256: result.effectiveConfigurationSha256
      };
    }

    const targetEntry = {
      targetId: planned.targetId,
      topologyNodeId: planned.topologyNodeId,
      targetKind: planned.targetKind,
      relativeRoot: planned.relativeRoot,
      gitCommit: commitHash,
      status: 'CONFIRMED',
      ...(artifactDir ? { artifactDir } : {}),
      evidenceFile,
      evidenceSha256,
      targetSha256,
      ...(targetManifestSha256 ? { targetManifestSha256 } : {}),
      ...(boundVariant ? {
        variant: boundVariant,
        configurationFile: 'resolved-configuration.json',
        ...(configurationSha256 ? { configurationSha256 } : {})
      } : {})
    };

    provenanceTargets.push(targetEntry);
  }

  const aggregateEvidenceSha256 = multiTargetEvidence ? multiTargetEvidence.aggregateSha256 : null;
  if (isMultiTarget && !aggregateEvidenceSha256) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Multi-target enterprise provenance requires non-null aggregateEvidenceSha256.');
  }

  const manifestWithoutDigest = {
    schemaVersion: '1.0.0',
    strategy: 'enterprise-multi-target-provenance',
    git: {
      commitHash,
      isClean: true
    },
    topologySha256: topology.topologySha256,
    targetPlanSha256: targetPlan.targetPlanSha256,
    aggregateEvidenceSha256,
    variantPlanSha256: variantPlan ? variantPlan.variantPlanSha256 : null,
    targetCount: provenanceTargets.length,
    targets: provenanceTargets
  };

  const provenanceSha256 = sha256(canonicalJson(manifestWithoutDigest));
  return {
    ...manifestWithoutDigest,
    provenanceSha256
  };
}

/**
 * Deeply verifies the Enterprise Multi-Target Provenance Manifest fail-closed.
 */
export function verifyEnterpriseProvenance(manifest, options = {}) {
  if (!isObject(manifest)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, 'Enterprise provenance manifest must be an object.');
  }
  if (manifest.schemaVersion !== '1.0.0') {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Unsupported enterprise provenance schemaVersion: ${manifest.schemaVersion}`);
  }
  if (manifest.strategy !== 'enterprise-multi-target-provenance') {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Unsupported enterprise provenance strategy: ${manifest.strategy}`);
  }

  // Git identity verification
  if (!isObject(manifest.git) || !/^[a-f0-9]{40}$/u.test(manifest.git.commitHash || '')) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.GIT_IDENTITY, 'Enterprise provenance Git identity is missing or malformed.');
  }
  if (manifest.git.isClean !== true) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.REPOSITORY_DIRTY, 'Enterprise provenance requires clean Git status.');
  }
  const commitHash = manifest.git.commitHash;

  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, `Enterprise provenance commit ${commitHash} does not match expected HEAD ${options.expectedHead}.`);
  }

  if (options.repositoryRoot) {
    const root = realpathSync(resolve(options.repositoryRoot));
    const currentHead = readGitIdentity(root);
    if (commitHash !== currentHead) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, `Repository HEAD ${currentHead} does not match manifest commit ${commitHash}.`);
    }
  }

  // Topology hash
  if (!manifest.topologySha256 || !/^[a-f0-9]{64}$/u.test(manifest.topologySha256)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, 'Enterprise provenance missing valid topologySha256.');
  }
  if (options.expectedTopologyHash && manifest.topologySha256 !== options.expectedTopologyHash) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, 'Enterprise provenance topologySha256 does not match expected hash.');
  }
  if (options.topology) {
    if (manifest.topologySha256 !== options.topology.topologySha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, 'Enterprise provenance topologySha256 does not match provided topology.');
    }
    try {
      verifyProjectTopology(options.topology, { expectedHead: commitHash });
    } catch (error) {
      if (error instanceof ProjectTopologyError) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, `Provided topology failed verification: ${error.message}`);
      }
      throw error;
    }
  }

  // Target plan hash
  if (!manifest.targetPlanSha256 || !/^[a-f0-9]{64}$/u.test(manifest.targetPlanSha256)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Enterprise provenance missing valid targetPlanSha256.');
  }
  if (options.expectedTargetPlanHash && manifest.targetPlanSha256 !== options.expectedTargetPlanHash) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Enterprise provenance targetPlanSha256 does not match expected plan hash.');
  }
  if (options.targetPlan) {
    if (manifest.targetPlanSha256 !== options.targetPlan.targetPlanSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Enterprise provenance targetPlanSha256 does not match provided target plan.');
    }
    try {
      verifyTargetPlan(options.targetPlan, {
        expectedHead: commitHash,
        expectedTopologyHash: manifest.topologySha256,
        topology: options.topology
      });
    } catch (error) {
      if (error instanceof MultiTargetError) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, `Provided target plan failed verification: ${error.message}`);
      }
      throw error;
    }
  }

  // Aggregate evidence determination
  const isTargetPlanMulti = Boolean(
    options.targetPlan &&
    Array.isArray(options.targetPlan.targets) &&
    options.targetPlan.targets.length > 1
  );
  const isManifestMulti = Boolean(
    (typeof manifest.targetCount === 'number' && manifest.targetCount > 1) ||
    (Array.isArray(manifest.targets) && manifest.targets.length > 1)
  );
  const hasExpectedAggregateHash = options.expectedAggregateHash !== undefined && options.expectedAggregateHash !== null;
  const hasMultiTargetEvidence = options.multiTargetEvidence !== undefined && options.multiTargetEvidence !== null;

  const isAggregateRequired = Boolean(
    isTargetPlanMulti ||
    isManifestMulti ||
    hasExpectedAggregateHash ||
    hasMultiTargetEvidence
  );

  if (isAggregateRequired) {
    if (manifest.aggregateEvidenceSha256 === null || manifest.aggregateEvidenceSha256 === undefined || typeof manifest.aggregateEvidenceSha256 !== 'string') {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Enterprise provenance requires valid aggregateEvidenceSha256 when multi-target aggregate evidence is required.');
    }
    if (!/^[a-f0-9]{64}$/u.test(manifest.aggregateEvidenceSha256)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Enterprise provenance aggregateEvidenceSha256 is invalid.');
    }
    if (hasExpectedAggregateHash && manifest.aggregateEvidenceSha256 !== options.expectedAggregateHash) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Enterprise provenance aggregateEvidenceSha256 does not match expected hash.');
    }
    if (hasMultiTargetEvidence && manifest.aggregateEvidenceSha256 !== options.multiTargetEvidence.aggregateSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Enterprise provenance aggregateEvidenceSha256 does not match multiTargetEvidence.');
    }
  } else {
    // Optional aggregate evidence for legitimate single-target flow
    if (manifest.aggregateEvidenceSha256 !== null && manifest.aggregateEvidenceSha256 !== undefined) {
      if (typeof manifest.aggregateEvidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(manifest.aggregateEvidenceSha256)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Enterprise provenance aggregateEvidenceSha256 is invalid.');
      }
    }
  }

  // Deepen TRACE-020 production verification when multiTargetEvidence is supplied
  if (hasMultiTargetEvidence) {
    if (!isObject(options.multiTargetEvidence)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Provided multiTargetEvidence must be an object.');
    }
    if (options.multiTargetEvidence.git?.commitHash !== commitHash) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, 'Multi-target evidence commit does not match repository HEAD.');
    }
    if (options.multiTargetEvidence.topologySha256 !== manifest.topologySha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_MISMATCH, 'Multi-target evidence topologySha256 does not match topology.');
    }
    if (options.multiTargetEvidence.targetPlanSha256 !== manifest.targetPlanSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Multi-target evidence targetPlanSha256 does not match target plan.');
    }
    try {
      verifyMultiTargetEvidence(options.multiTargetEvidence, {
        expectedHead: commitHash,
        expectedTopologyHash: manifest.topologySha256,
        expectedPlanHash: manifest.targetPlanSha256,
        expectedAggregateHash: options.expectedAggregateHash || manifest.aggregateEvidenceSha256
      });
    } catch (error) {
      if (error instanceof MultiTargetError) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, `Multi-target evidence verification failed: ${error.message}`);
      }
      throw error;
    }
  }

  // Build variants plan hash
  if (manifest.variantPlanSha256 !== null && manifest.variantPlanSha256 !== undefined) {
    if (!/^[a-f0-9]{64}$/u.test(manifest.variantPlanSha256)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.BUILD_VARIANTS_MISMATCH, 'Enterprise provenance variantPlanSha256 is invalid.');
    }
    if (options.variantPlan && manifest.variantPlanSha256 !== options.variantPlan.variantPlanSha256) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.BUILD_VARIANTS_MISMATCH, 'Enterprise provenance variantPlanSha256 does not match provided variant plan.');
    }
  } else if (options.variantPlan) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.BUILD_VARIANTS_MISMATCH, 'Enterprise provenance missing variantPlanSha256 while variant plan is present.');
  }

  // Targets array verification
  if (!Array.isArray(manifest.targets)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, 'Enterprise provenance targets must be an array.');
  }
  if (manifest.targetCount !== manifest.targets.length) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_SET_INCOMPLETE, `Enterprise provenance targetCount (${manifest.targetCount}) does not match targets.length (${manifest.targets.length}).`);
  }

  const seenTargetIds = new Set();
  let prevTargetId = null;
  const plannedMap = options.targetPlan ? new Map(options.targetPlan.targets.map(t => [t.targetId, t])) : null;
  const variantMap = options.variantPlan ? new Map(options.variantPlan.targets.map(t => [t.targetId, t])) : null;
  const aggregateMap = options.multiTargetEvidence ? new Map(options.multiTargetEvidence.targets.map(t => [t.targetId, t])) : null;

  for (const target of manifest.targets) {
    if (!isObject(target)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, 'Target entry must be an object.');
    }

    const { targetId, topologyNodeId, targetKind, relativeRoot, gitCommit, status, artifactDir, evidenceFile, evidenceSha256, targetSha256, targetManifestSha256, variant, configurationFile, configurationSha256 } = target;

    if (!targetId || typeof targetId !== 'string') {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, 'Target entry missing targetId.');
    }

    // Deterministic sorting check
    if (prevTargetId !== null) {
      const cmp = compareText(prevTargetId, targetId);
      if (cmp === 0) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate targetId in provenance: ${targetId}`);
      }
      if (cmp > 0) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, 'Provenance targets are not deterministically sorted by targetId.');
      }
    }
    prevTargetId = targetId;

    if (seenTargetIds.has(targetId)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate targetId: ${targetId}`);
    }
    seenTargetIds.add(targetId);

    if (plannedMap) {
      const planned = plannedMap.get(targetId);
      if (!planned) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_MEMBERSHIP_MISMATCH, `Target ${targetId} is not in the authoritative TRACE-020 target plan.`);
      }
      if (planned.topologyNodeId !== topologyNodeId) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_NODE_MISMATCH, `Target ${targetId} topologyNodeId mismatch: ${topologyNodeId} !== ${planned.topologyNodeId}`);
      }
      if (planned.targetKind !== targetKind) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_KIND_MISMATCH, `Target ${targetId} kind mismatch: ${targetKind} !== ${planned.targetKind}`);
      }
      if (normalizeRelativePath(planned.relativeRoot) !== normalizeRelativePath(relativeRoot || '')) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_ROOT_MISMATCH, `Target ${targetId} relativeRoot mismatch: ${relativeRoot} !== ${planned.relativeRoot}`);
      }
    }

    if (status !== 'CONFIRMED') {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Target ${targetId} status is not CONFIRMED (got ${status}).`);
    }

    if (gitCommit !== commitHash) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.COMMIT_MISMATCH, `Target ${targetId} gitCommit ${gitCommit} does not match manifest commit ${commitHash}.`);
    }

    // Path checks
    if (!relativeRoot || typeof relativeRoot !== 'string' || isMachineAbsolutePath(relativeRoot) || escapesRepository(relativeRoot)) {
      fail(isMachineAbsolutePath(relativeRoot) ? ENTERPRISE_PROVENANCE_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN : ENTERPRISE_PROVENANCE_ERROR_CODES.PATH_ESCAPE, `Target ${targetId} invalid relativeRoot.`);
    }

    if (artifactDir !== undefined && artifactDir !== null) {
      if (typeof artifactDir !== 'string' || isMachineAbsolutePath(artifactDir) || escapesRepository(artifactDir)) {
        fail(isMachineAbsolutePath(artifactDir) ? ENTERPRISE_PROVENANCE_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN : ENTERPRISE_PROVENANCE_ERROR_CODES.PATH_ESCAPE, `Target ${targetId} invalid artifactDir.`);
      }
    }

    if (!evidenceFile || typeof evidenceFile !== 'string' || isMachineAbsolutePath(evidenceFile) || escapesRepository(evidenceFile)) {
      fail(isMachineAbsolutePath(evidenceFile) ? ENTERPRISE_PROVENANCE_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN : ENTERPRISE_PROVENANCE_ERROR_CODES.PATH_ESCAPE, `Target ${targetId} invalid evidenceFile.`);
    }

    if (!evidenceSha256 || !/^[a-f0-9]{64}$/u.test(evidenceSha256)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH, `Target ${targetId} missing or invalid evidenceSha256.`);
    }

    if (!targetSha256 || !/^[a-f0-9]{64}$/u.test(targetSha256)) {
      fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} missing or invalid targetSha256.`);
    }

    if (targetManifestSha256 !== undefined && targetManifestSha256 !== null) {
      if (!/^[a-f0-9]{64}$/u.test(targetManifestSha256)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_MANIFEST_CHECKSUM_MISMATCH, `Target ${targetId} invalid targetManifestSha256.`);
      }
    }

    // Cross-check against aggregate evidence
    if (aggregateMap) {
      const aggTarget = aggregateMap.get(targetId);
      if (!aggTarget) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_MEMBERSHIP_MISMATCH, `Target ${targetId} missing from aggregate multiTargetEvidence.`);
      }
      if (aggTarget.evidenceSha256 !== evidenceSha256) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH, `Target ${targetId} evidenceSha256 mismatch against aggregate.`);
      }
      if (aggTarget.targetSha256 !== targetSha256) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} targetSha256 mismatch against aggregate.`);
      }
      if (aggTarget.topologyNodeId !== topologyNodeId) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TOPOLOGY_NODE_MISMATCH, `Target ${targetId} topologyNodeId mismatch against aggregate.`);
      }
    }

    if (variant) {
      if (variant.targetId && variant.targetId !== targetId) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CROSS_TARGET_INJECTION, `Target ${targetId} carries variant for ${variant.targetId}.`);
      }
      if (variant.topologyNodeId && variant.topologyNodeId !== topologyNodeId) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CROSS_TARGET_INJECTION, `Target ${targetId} carries variant for node ${variant.topologyNodeId}.`);
      }
      if (!variant.variantId || !variant.effectiveConfigurationSha256 || !/^[a-f0-9]{64}$/u.test(variant.effectiveConfigurationSha256)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CONFIGURATION_CHECKSUM_MISMATCH, `Target ${targetId} invalid variant binding structure.`);
      }
      if (configurationSha256 && !/^[a-f0-9]{64}$/u.test(configurationSha256)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CONFIGURATION_CHECKSUM_MISMATCH, `Target ${targetId} invalid configurationSha256.`);
      }
    }

    // Variant binding verification
    if (variantMap) {
      const plannedVariant = variantMap.get(targetId);
      if (plannedVariant) {
        if (!variant) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.BUILD_VARIANTS_MISMATCH, `Target ${targetId} is missing variant binding declared in variantPlan.`);
        }
        if (variant.variantId !== plannedVariant.variantId) {
          const isOtherTargetVariant = Array.from(variantMap.values()).some(v => v.targetId !== targetId && v.variantId === variant.variantId);
          if (isOtherTargetVariant) {
            fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CROSS_TARGET_INJECTION, `Target ${targetId} carries variant ${variant.variantId} belonging to another target.`);
          }
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.BUILD_VARIANTS_MISMATCH, `Target ${targetId} variantId mismatch: ${variant.variantId} !== ${plannedVariant.variantId}`);
        }
        if (variant.effectiveConfigurationSha256 !== plannedVariant.effectiveConfigurationSha256) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CONFIGURATION_CHECKSUM_MISMATCH, `Target ${targetId} effectiveConfigurationSha256 mismatch.`);
        }
      } else if (variant) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CROSS_TARGET_INJECTION, `Target ${targetId} carries unexpected variant binding.`);
      }
    }

    // Disk artifact verification if artifactsRoot is provided
    if (options.artifactsRoot) {
      const artRoot = realpathSync(resolve(options.artifactsRoot));
      const targetDir = artifactDir && artifactDir !== '.' ? resolve(artRoot, artifactDir) : artRoot;

      if (!existsSync(targetDir)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SOURCE_MISSING, `Target ${targetId} artifact directory does not exist: ${targetDir}`);
      }
      const canonicalTargetDir = realpathSync(targetDir);
      const relTargetDir = relative(artRoot, canonicalTargetDir);
      if (relTargetDir.startsWith('..') || isAbsolute(relTargetDir)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.PATH_ESCAPE, `Target ${targetId} artifact directory escapes artifacts root.`);
      }

      // Evidence file on disk
      const evidencePath = resolve(canonicalTargetDir, evidenceFile);
      if (!existsSync(evidencePath)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SOURCE_MISSING, `Target ${targetId} evidence file missing: ${evidencePath}`);
      }
      const canonicalEvidencePath = realpathSync(evidencePath);
      const relEvidence = relative(artRoot, canonicalEvidencePath);
      if (relEvidence.startsWith('..') || isAbsolute(relEvidence)) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.PATH_ESCAPE, `Target ${targetId} evidence file escapes artifacts root.`);
      }
      const evidenceBytes = readFileSync(canonicalEvidencePath);
      const diskEvidenceSha = sha256(evidenceBytes);
      if (diskEvidenceSha !== evidenceSha256) {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.EVIDENCE_CHECKSUM_MISMATCH, `Target ${targetId} evidence file checksum mismatch on disk.`);
      }

      // Target manifest on disk
      if (targetManifestSha256) {
        const tmPath = resolve(canonicalTargetDir, 'target-manifest.json');
        if (!existsSync(tmPath)) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SOURCE_MISSING, `Target ${targetId} target-manifest.json missing: ${tmPath}`);
        }
        const tmBytes = readFileSync(realpathSync(tmPath));
        if (sha256(tmBytes) !== targetManifestSha256) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_MANIFEST_CHECKSUM_MISMATCH, `Target ${targetId} target-manifest.json checksum mismatch on disk.`);
        }
        try {
          const parsedTm = JSON.parse(tmBytes.toString('utf8'));
          if (parsedTm.targetSha256 !== targetSha256) {
            fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} target-manifest targetSha256 mismatch.`);
          }
        } catch {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Target ${targetId} target-manifest is malformed.`);
        }
      }

      // Resolved configuration on disk
      if (configurationSha256) {
        const cfgPath = resolve(canonicalTargetDir, configurationFile || 'resolved-configuration.json');
        if (!existsSync(cfgPath)) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SOURCE_MISSING, `Target ${targetId} configuration file missing: ${cfgPath}`);
        }
        const cfgBytes = readFileSync(realpathSync(cfgPath));
        if (sha256(cfgBytes) !== configurationSha256) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CONFIGURATION_CHECKSUM_MISMATCH, `Target ${targetId} configuration checksum mismatch on disk.`);
        }
      }

      // Ownership verification on disk
      let parsedEvidence;
      try {
        parsedEvidence = JSON.parse(evidenceBytes.toString('utf8'));
      } catch {
        fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Target ${targetId} evidence file is malformed JSON.`);
      }

      if (targetKind === 'maven_module') {
        if (!Array.isArray(parsedEvidence.records)) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Target ${targetId} Java index missing records array.`);
        }
        for (const record of parsedEvidence.records) {
          if (record.moduleId !== topologyNodeId) {
            fail(ENTERPRISE_PROVENANCE_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${targetId} contains Java record with mismatched moduleId: ${record.moduleId} !== ${topologyNodeId}`);
          }
          if (record.relativeFile && !record.inheritedSynthetic) {
            const normalizedFile = normalizeRelativePath(record.relativeFile);
            if (!normalizedFile.startsWith(relativeRoot)) {
              fail(ENTERPRISE_PROVENANCE_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${targetId} contains Java record file outside module root: ${normalizedFile}`);
            }
          }
        }
      } else if (targetKind === 'frontend_package') {
        if (!Array.isArray(parsedEvidence.mappings)) {
          fail(ENTERPRISE_PROVENANCE_ERROR_CODES.SCHEMA_INVALID, `Target ${targetId} frontend manifest missing mappings array.`);
        }
        for (const mapping of parsedEvidence.mappings) {
          if (mapping.file) {
            const normalizedFile = normalizeRelativePath(mapping.file);
            if (!normalizedFile.startsWith(relativeRoot)) {
              fail(ENTERPRISE_PROVENANCE_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${targetId} contains frontend mapping file outside package root: ${normalizedFile}`);
            }
          }
        }
      }
    }
  }

  if (options.targetPlan && seenTargetIds.size < options.targetPlan.targets.length) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.TARGET_SET_INCOMPLETE, `Target set incomplete: manifest has ${seenTargetIds.size}, targetPlan has ${options.targetPlan.targets.length}.`);
  }

  // Top-level checksum verification
  const { provenanceSha256, ...withoutDigest } = manifest;
  if (!provenanceSha256 || !/^[a-f0-9]{64}$/u.test(provenanceSha256)) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH, 'Enterprise provenance missing valid provenanceSha256 digest.');
  }

  const computedHash = sha256(canonicalJson(withoutDigest));
  if (provenanceSha256 !== computedHash) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH, 'Enterprise provenance manifest SHA-256 does not match canonical content.');
  }

  if (options.expectedProvenanceHash && provenanceSha256 !== options.expectedProvenanceHash) {
    fail(ENTERPRISE_PROVENANCE_ERROR_CODES.CHECKSUM_MISMATCH, 'Enterprise provenance manifest SHA-256 does not match expected hash.');
  }

  return true;
}