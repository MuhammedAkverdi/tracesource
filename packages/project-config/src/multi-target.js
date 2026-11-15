import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  verifyProjectTopology,
  ProjectTopologyError,
  PROJECT_TOPOLOGY_ERROR_CODES
} from './project-topology.js';

export const MULTI_TARGET_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_MULTI_TARGET_INVALID_ARGUMENT',
  PLAN_INVALID: 'ERR_MULTI_TARGET_PLAN_INVALID',
  GIT_IDENTITY: 'ERR_MULTI_TARGET_GIT_IDENTITY',
  REPOSITORY_DIRTY: 'ERR_MULTI_TARGET_REPOSITORY_DIRTY',
  HEAD_CHANGED: 'ERR_MULTI_TARGET_HEAD_CHANGED',
  COMMIT_MISMATCH: 'ERR_MULTI_TARGET_COMMIT_MISMATCH',
  TARGET_DUPLICATE_ID: 'ERR_MULTI_TARGET_DUPLICATE_ID',
  TARGET_MALFORMED: 'ERR_MULTI_TARGET_MALFORMED',
  TARGET_PATH_ESCAPE: 'ERR_MULTI_TARGET_PATH_ESCAPE',
  TARGET_ARTIFACT_COLLISION: 'ERR_MULTI_TARGET_ARTIFACT_COLLISION',
  TARGET_DANGLING_NODE: 'ERR_MULTI_TARGET_DANGLING_NODE',
  UNSUPPORTED_TARGET_KIND: 'ERR_MULTI_TARGET_UNSUPPORTED_KIND',
  ABSOLUTE_PATH_FORBIDDEN: 'ERR_MULTI_TARGET_ABSOLUTE_PATH_FORBIDDEN',
  TOPOLOGY_MISMATCH: 'ERR_MULTI_TARGET_TOPOLOGY_MISMATCH',
  CHECKSUM_MISMATCH: 'ERR_MULTI_TARGET_CHECKSUM_MISMATCH',
  EVIDENCE_MALFORMED: 'ERR_MULTI_TARGET_EVIDENCE_MALFORMED',
  OWNERSHIP_MISMATCH: 'ERR_MULTI_TARGET_OWNERSHIP_MISMATCH',
  TARGET_EXECUTION_FAILED: 'ERR_MULTI_TARGET_EXECUTION_FAILED',
  AGGREGATE_CHECKSUM_MISMATCH: 'ERR_MULTI_TARGET_AGGREGATE_CHECKSUM_MISMATCH'
});

export class MultiTargetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MultiTargetError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new MultiTargetError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeRelativePath(value) {
  return value.split(sep).join('/');
}

function isMachineAbsolutePath(val) {
  if (typeof val !== 'string') return false;
  return isAbsolute(val) || /^[a-zA-Z]:[\\/]/u.test(val) || /^\\\\[^\\/]/u.test(val) || val.startsWith('/') || val.startsWith('\\');
}

function escapesRepository(relPath) {
  if (typeof relPath !== 'string') return true;
  const normalized = normalizeRelativePath(relPath);
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../') || normalized.endsWith('/..')) {
    return true;
  }
  return false;
}

function slugify(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[^a-zA-Z0-9._-]+/gu, '_')
    .replace(/^_+|_+$/gu, '') || 'target';
}

function readGitIdentity(repositoryRoot) {
  const run = args => {
    const result = spawnSync('git', ['-C', repositoryRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (result.error || result.status !== 0) {
      fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Multi-target Git identity cannot be established.');
    }
    return result.stdout.trim();
  };
  const commitHash = run(['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Multi-target requires an exact lowercase Git commit identity.');
  }
  if (run(['status', '--porcelain', '--untracked-files=all']) !== '') {
    fail(MULTI_TARGET_ERROR_CODES.REPOSITORY_DIRTY, 'Confirmed multi-target operations require a clean repository.');
  }
  return commitHash;
}

export const ALLOWED_TARGET_KINDS = new Set([
  'maven_module',
  'frontend_package'
]);

/**
 * Deterministically plans analysis/build targets from verified TRACE-019 topology.
 */
export function planTargets({ topology, repositoryRoot, config = null } = {}) {
  if (!topology || typeof topology !== 'object' || Array.isArray(topology)) {
    fail(MULTI_TARGET_ERROR_CODES.INVALID_ARGUMENT, 'A valid topology object is required.');
  }
  if (!repositoryRoot || typeof repositoryRoot !== 'string') {
    fail(MULTI_TARGET_ERROR_CODES.INVALID_ARGUMENT, 'repositoryRoot is required.');
  }

  const canonicalRepoRoot = realpathSync(resolve(repositoryRoot));

  let currentHead;
  try {
    currentHead = readGitIdentity(canonicalRepoRoot);
  } catch (err) {
    if (topology.git?.commitHash && /^[a-f0-9]{40}$/u.test(topology.git.commitHash) && topology.git.isClean === true) {
      currentHead = topology.git.commitHash;
    } else {
      throw err;
    }
  }

  if (topology.git?.commitHash && topology.git.commitHash !== currentHead) {
    fail(MULTI_TARGET_ERROR_CODES.COMMIT_MISMATCH, `Topology commit ${topology.git.commitHash} does not match repository HEAD ${currentHead}.`);
  }

  try {
    verifyProjectTopology(topology, { expectedHead: currentHead });
  } catch (err) {
    if (err instanceof ProjectTopologyError) {
      fail(MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH, `Topology verification failed: ${err.message}`);
    }
    throw err;
  }

  const targets = [];
  const seenTargetIds = new Set();
  const seenArtifactSubdirs = new Set();

  for (const node of topology.nodes || []) {
    if (!node || typeof node !== 'object') continue;

    if (node.kind === 'maven_module') {
      const coords = node.coordinates;
      if (!coords || !coords.groupId || !coords.artifactId) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Maven module node ${node.nodeId} missing valid coordinates.`);
      }

      const targetId = `target:maven-module:${coords.groupId}:${coords.artifactId}`;
      if (seenTargetIds.has(targetId)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate target ID planned: ${targetId}`);
      }
      seenTargetIds.add(targetId);

      const safeDir = `targets/maven-module-${slugify(coords.groupId)}-${slugify(coords.artifactId)}`;
      if (seenArtifactSubdirs.has(safeDir)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_ARTIFACT_COLLISION, `Artifact directory collision: ${safeDir}`);
      }
      seenArtifactSubdirs.add(safeDir);

      if (isMachineAbsolutePath(node.relativeRoot) || escapesRepository(node.relativeRoot)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target relativeRoot escapes repository: ${node.relativeRoot}`);
      }
      if (node.sourceRoot && (isMachineAbsolutePath(node.sourceRoot) || escapesRepository(node.sourceRoot))) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target sourceRoot escapes repository: ${node.sourceRoot}`);
      }

      targets.push({
        targetId,
        targetKind: 'maven_module',
        relativeRoot: normalizeRelativePath(node.relativeRoot),
        sourceRoot: node.sourceRoot ? normalizeRelativePath(node.sourceRoot) : null,
        topologyNodeId: node.nodeId,
        gitCommit: currentHead,
        topologySha256: topology.topologySha256,
        subsystemIdentity: {
          buildGraphSha256: topology.sources?.buildGraphSha256 || null,
          coordinates: {
            groupId: coords.groupId,
            artifactId: coords.artifactId,
            version: coords.version || '1.0.0'
          }
        },
        analyzerKind: 'java-indexer',
        artifactSubdir: safeDir
      });
    } else if (node.kind === 'frontend_package') {
      const pkgName = node.name;
      if (!pkgName || typeof pkgName !== 'string') {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Frontend package node ${node.nodeId} missing package name.`);
      }

      const targetId = `target:frontend-package:${pkgName}`;
      if (seenTargetIds.has(targetId)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate target ID planned: ${targetId}`);
      }
      seenTargetIds.add(targetId);

      const safeDir = `targets/frontend-package-${slugify(pkgName)}`;
      if (seenArtifactSubdirs.has(safeDir)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_ARTIFACT_COLLISION, `Artifact directory collision: ${safeDir}`);
      }
      seenArtifactSubdirs.add(safeDir);

      if (isMachineAbsolutePath(node.relativeRoot) || escapesRepository(node.relativeRoot)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target relativeRoot escapes repository: ${node.relativeRoot}`);
      }
      if (node.sourceRoot && (isMachineAbsolutePath(node.sourceRoot) || escapesRepository(node.sourceRoot))) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target sourceRoot escapes repository: ${node.sourceRoot}`);
      }

      targets.push({
        targetId,
        targetKind: 'frontend_package',
        relativeRoot: normalizeRelativePath(node.relativeRoot),
        sourceRoot: node.sourceRoot ? normalizeRelativePath(node.sourceRoot) : null,
        topologyNodeId: node.nodeId,
        gitCommit: currentHead,
        topologySha256: topology.topologySha256,
        subsystemIdentity: {
          workspaceSha256: topology.sources?.workspaceSha256 || null,
          packageName: pkgName,
          packageVersion: node.version || '0.0.0'
        },
        analyzerKind: 'frontend-instrumenter',
        artifactSubdir: safeDir
      });
    }
  }

  // Canonical deterministic sorting by targetId
  targets.sort((a, b) => a.targetId.localeCompare(b.targetId));

  const planWithoutDigest = {
    schemaVersion: '1.0.0',
    strategy: 'multi-target-plan',
    git: {
      commitHash: currentHead,
      isClean: true
    },
    topologySha256: topology.topologySha256,
    targetCount: targets.length,
    targets
  };

  const targetPlanSha256 = sha256(canonicalJson(planWithoutDigest));
  const plan = {
    ...planWithoutDigest,
    targetPlanSha256
  };

  verifyTargetPlan(plan, {
    expectedHead: currentHead,
    expectedTopologyHash: topology.topologySha256,
    topology
  });

  return plan;
}

/**
 * Validates a multi-target plan fail-closed.
 */
export function verifyTargetPlan(plan, options = {}) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Target plan must be a non-null object.');
  }
  if (plan.schemaVersion !== '1.0.0') {
    fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Unsupported target plan schemaVersion.');
  }
  if (plan.strategy !== 'multi-target-plan') {
    fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Unsupported target plan strategy.');
  }

  // Git identity
  if (!plan.git || typeof plan.git !== 'object' || Array.isArray(plan.git)) {
    fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Target plan missing Git identity.');
  }
  const commitHash = plan.git.commitHash;
  if (!commitHash || typeof commitHash !== 'string' || !/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Target plan commitHash must be a 40-character lowercase hex string.');
  }
  if (plan.git.isClean !== true) {
    fail(MULTI_TARGET_ERROR_CODES.REPOSITORY_DIRTY, 'Target plan requires clean repository provenance.');
  }
  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(MULTI_TARGET_ERROR_CODES.COMMIT_MISMATCH, `Target plan commit ${commitHash} does not match expected HEAD ${options.expectedHead}.`);
  }

  // Topology binding
  if (!plan.topologySha256 || typeof plan.topologySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(plan.topologySha256)) {
    fail(MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH, 'Target plan missing valid topologySha256.');
  }
  if (options.expectedTopologyHash && plan.topologySha256 !== options.expectedTopologyHash) {
    fail(MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH, 'Target plan topologySha256 does not match expected topology hash.');
  }

  // Target array
  if (!Array.isArray(plan.targets)) {
    fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Target plan targets must be an array.');
  }
  if (plan.targetCount !== plan.targets.length) {
    fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Target plan targetCount does not match targets array length.');
  }

  // Checksum verification
  const { targetPlanSha256, ...modelWithoutDigest } = plan;
  if (!targetPlanSha256 || typeof targetPlanSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(targetPlanSha256)) {
    fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, 'Target plan missing valid targetPlanSha256 digest.');
  }
  const expectedHash = sha256(canonicalJson(modelWithoutDigest));
  if (targetPlanSha256 !== expectedHash) {
    fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, 'Target plan checksum does not match canonical content.');
  }
  if (options.expectedPlanHash && targetPlanSha256 !== options.expectedPlanHash) {
    fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, 'Target plan checksum does not match expected hash.');
  }

  // Topology node index if topology provided
  const topologyNodeMap = options.topology
    ? new Map((options.topology.nodes || []).map(n => [n.nodeId, n]))
    : null;

  const seenTargetIds = new Set();
  const seenArtifactSubdirs = new Set();
  let prevTargetId = null;

  for (const target of plan.targets) {
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, 'Malformed target in plan.');
    }
    const { targetId, targetKind, relativeRoot, topologyNodeId, artifactSubdir, gitCommit, topologySha256 } = target;

    if (!targetId || typeof targetId !== 'string' || !targetId.trim()) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, 'Target must have a non-empty targetId.');
    }

    if (prevTargetId !== null) {
      const cmp = targetId.localeCompare(prevTargetId);
      if (cmp === 0) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate targetId detected: ${targetId}`);
      }
      if (cmp < 0) {
        fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Target plan targets are not deterministically sorted by targetId.');
      }
    }
    prevTargetId = targetId;

    if (seenTargetIds.has(targetId)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate targetId: ${targetId}`);
    }
    seenTargetIds.add(targetId);

    if (!ALLOWED_TARGET_KINDS.has(targetKind)) {
      fail(MULTI_TARGET_ERROR_CODES.UNSUPPORTED_TARGET_KIND, `Unsupported target kind: ${targetKind}`);
    }

    if (gitCommit !== commitHash) {
      fail(MULTI_TARGET_ERROR_CODES.COMMIT_MISMATCH, `Target ${targetId} gitCommit does not match plan commit.`);
    }
    if (topologySha256 !== plan.topologySha256) {
      fail(MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH, `Target ${targetId} topologySha256 does not match plan topology hash.`);
    }

    if (typeof relativeRoot !== 'string') {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Target ${targetId} missing relativeRoot string.`);
    }
    if (isMachineAbsolutePath(relativeRoot)) {
      fail(MULTI_TARGET_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Target ${targetId} relativeRoot cannot be absolute.`);
    }
    if (escapesRepository(relativeRoot)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target ${targetId} relativeRoot escapes repository.`);
    }

    if (target.sourceRoot !== undefined && target.sourceRoot !== null) {
      if (typeof target.sourceRoot !== 'string') {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Target ${targetId} sourceRoot must be a string.`);
      }
      if (isMachineAbsolutePath(target.sourceRoot)) {
        fail(MULTI_TARGET_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Target ${targetId} sourceRoot cannot be absolute.`);
      }
      if (escapesRepository(target.sourceRoot)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target ${targetId} sourceRoot escapes repository.`);
      }
    }

    if (typeof artifactSubdir !== 'string' || !artifactSubdir.startsWith('targets/')) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Target ${targetId} artifactSubdir must start with 'targets/'.`);
    }
    if (isMachineAbsolutePath(artifactSubdir)) {
      fail(MULTI_TARGET_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Target ${targetId} artifactSubdir cannot be absolute.`);
    }
    if (escapesRepository(artifactSubdir)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target ${targetId} artifactSubdir escapes repository.`);
    }

    if (seenArtifactSubdirs.has(artifactSubdir)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_ARTIFACT_COLLISION, `Duplicate artifactSubdir detected: ${artifactSubdir}`);
    }
    seenArtifactSubdirs.add(artifactSubdir);

    if (!topologyNodeId || typeof topologyNodeId !== 'string') {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Target ${targetId} missing topologyNodeId.`);
    }

    if (topologyNodeMap) {
      const referencedNode = topologyNodeMap.get(topologyNodeId);
      if (!referencedNode) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_DANGLING_NODE, `Target ${targetId} references nonexistent topology node: ${topologyNodeId}`);
      }
      if (referencedNode.kind !== targetKind) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Target ${targetId} kind '${targetKind}' does not match topology node kind '${referencedNode.kind}'.`);
      }
      if (normalizeRelativePath(referencedNode.relativeRoot) !== normalizeRelativePath(relativeRoot)) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_MALFORMED, `Target ${targetId} relativeRoot does not match topology node root.`);
      }
    }
  }

  return true;
}

/**
 * Builds canonical aggregate multi-target evidence manifest.
 */
export function buildMultiTargetEvidence({ plan, targetResults, git, topologySha256 }) {
  if (!plan || !Array.isArray(plan.targets)) {
    fail(MULTI_TARGET_ERROR_CODES.INVALID_ARGUMENT, 'Valid target plan is required.');
  }
  if (!Array.isArray(targetResults)) {
    fail(MULTI_TARGET_ERROR_CODES.INVALID_ARGUMENT, 'targetResults must be an array.');
  }
  if (!git || !git.commitHash || git.isClean !== true) {
    fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Clean Git identity is required.');
  }

  const resultsCopy = [...targetResults];
  resultsCopy.sort((a, b) => a.targetId.localeCompare(b.targetId));

  const aggregateWithoutDigest = {
    schemaVersion: '1.0.0',
    strategy: 'multi-target-evidence',
    git: {
      commitHash: git.commitHash,
      isClean: true
    },
    topologySha256,
    targetPlanSha256: plan.targetPlanSha256,
    targetCount: resultsCopy.length,
    targets: resultsCopy
  };

  const aggregateSha256 = sha256(canonicalJson(aggregateWithoutDigest));
  const aggregate = {
    ...aggregateWithoutDigest,
    aggregateSha256
  };

  return aggregate;
}

/**
 * Validates aggregate multi-target evidence manifest fail-closed.
 */
export function verifyMultiTargetEvidence(aggregate, options = {}) {
  if (!aggregate || typeof aggregate !== 'object' || Array.isArray(aggregate)) {
    fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Multi-target evidence must be a non-null object.');
  }
  if (aggregate.schemaVersion !== '1.0.0') {
    fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Unsupported multi-target evidence schemaVersion.');
  }
  if (aggregate.strategy !== 'multi-target-evidence') {
    fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Unsupported multi-target evidence strategy.');
  }

  // Git identity
  if (!aggregate.git || typeof aggregate.git !== 'object' || Array.isArray(aggregate.git)) {
    fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Multi-target evidence missing Git identity.');
  }
  const commitHash = aggregate.git.commitHash;
  if (!commitHash || typeof commitHash !== 'string' || !/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(MULTI_TARGET_ERROR_CODES.GIT_IDENTITY, 'Multi-target evidence commitHash must be 40-character lowercase hex.');
  }
  if (aggregate.git.isClean !== true) {
    fail(MULTI_TARGET_ERROR_CODES.REPOSITORY_DIRTY, 'Multi-target evidence requires clean repository provenance.');
  }
  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(MULTI_TARGET_ERROR_CODES.COMMIT_MISMATCH, `Multi-target evidence commit ${commitHash} does not match expected HEAD ${options.expectedHead}.`);
  }

  // Topology hash
  if (!aggregate.topologySha256 || typeof aggregate.topologySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(aggregate.topologySha256)) {
    fail(MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH, 'Multi-target evidence missing valid topologySha256.');
  }
  if (options.expectedTopologyHash && aggregate.topologySha256 !== options.expectedTopologyHash) {
    fail(MULTI_TARGET_ERROR_CODES.TOPOLOGY_MISMATCH, 'Multi-target evidence topologySha256 does not match expected hash.');
  }

  // Plan hash
  if (!aggregate.targetPlanSha256 || typeof aggregate.targetPlanSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(aggregate.targetPlanSha256)) {
    fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, 'Multi-target evidence missing valid targetPlanSha256.');
  }
  if (options.expectedPlanHash && aggregate.targetPlanSha256 !== options.expectedPlanHash) {
    fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, 'Multi-target evidence targetPlanSha256 does not match expected plan hash.');
  }

  // Targets array
  if (!Array.isArray(aggregate.targets)) {
    fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Multi-target evidence targets must be an array.');
  }
  if (aggregate.targetCount !== aggregate.targets.length) {
    fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Multi-target evidence targetCount does not match targets length.');
  }

  // Checksum verification
  const { aggregateSha256, ...modelWithoutDigest } = aggregate;
  if (!aggregateSha256 || typeof aggregateSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(aggregateSha256)) {
    fail(MULTI_TARGET_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Multi-target evidence missing valid aggregateSha256 digest.');
  }
  const expectedHash = sha256(canonicalJson(modelWithoutDigest));
  if (aggregateSha256 !== expectedHash) {
    fail(MULTI_TARGET_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Multi-target aggregate checksum does not match canonical content.');
  }
  if (options.expectedAggregateHash && aggregateSha256 !== options.expectedAggregateHash) {
    fail(MULTI_TARGET_ERROR_CODES.AGGREGATE_CHECKSUM_MISMATCH, 'Multi-target aggregate checksum does not match expected hash.');
  }

  const seenTargetIds = new Set();
  const seenArtifactDirs = new Set();
  let prevTargetId = null;

  for (const targetResult of aggregate.targets) {
    if (!targetResult || typeof targetResult !== 'object' || Array.isArray(targetResult)) {
      fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Malformed target result in aggregate.');
    }
    const { targetId, targetKind, status, topologyNodeId, relativeRoot, artifactDir, evidenceFile, evidenceSha256, targetSha256 } = targetResult;

    if (!targetId || typeof targetId !== 'string') {
      fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Target result missing targetId.');
    }

    if (prevTargetId !== null) {
      const cmp = targetId.localeCompare(prevTargetId);
      if (cmp === 0) {
        fail(MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate targetId in aggregate: ${targetId}`);
      }
      if (cmp < 0) {
        fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, 'Target results in aggregate are not deterministically sorted.');
      }
    }
    prevTargetId = targetId;

    if (seenTargetIds.has(targetId)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_DUPLICATE_ID, `Duplicate targetId: ${targetId}`);
    }
    seenTargetIds.add(targetId);

    if (status !== 'CONFIRMED') {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_EXECUTION_FAILED, `Target ${targetId} execution did not yield CONFIRMED status (got ${status}).`);
    }

    if (!ALLOWED_TARGET_KINDS.has(targetKind)) {
      fail(MULTI_TARGET_ERROR_CODES.UNSUPPORTED_TARGET_KIND, `Unsupported target kind in aggregate: ${targetKind}`);
    }

    if (!topologyNodeId || typeof topologyNodeId !== 'string') {
      fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} missing topologyNodeId.`);
    }

    if (typeof relativeRoot !== 'string' || isMachineAbsolutePath(relativeRoot) || escapesRepository(relativeRoot)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target ${targetId} relativeRoot escapes repository.`);
    }

    if (typeof artifactDir !== 'string' || !artifactDir.startsWith('targets/') || isMachineAbsolutePath(artifactDir) || escapesRepository(artifactDir)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target ${targetId} artifactDir escapes repository.`);
    }
    if (seenArtifactDirs.has(artifactDir)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_ARTIFACT_COLLISION, `Duplicate artifactDir in aggregate: ${artifactDir}`);
    }
    seenArtifactDirs.add(artifactDir);

    if (!evidenceFile || typeof evidenceFile !== 'string' || isMachineAbsolutePath(evidenceFile) || escapesRepository(evidenceFile)) {
      fail(MULTI_TARGET_ERROR_CODES.TARGET_PATH_ESCAPE, `Target ${targetId} evidenceFile invalid.`);
    }

    if (!evidenceSha256 || typeof evidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(evidenceSha256)) {
      fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} missing valid evidenceSha256.`);
    }

    if (!targetSha256 || typeof targetSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(targetSha256)) {
      fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} missing valid targetSha256.`);
    }

    // If artifacts root provided, verify disk integrity and ownership
    if (options.artifactsRoot) {
      const targetManifestPath = join(options.artifactsRoot, artifactDir, 'target-manifest.json');
      if (!existsSync(targetManifestPath)) {
        fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} missing target-manifest.json at ${targetManifestPath}`);
      }
      const rawTargetManifest = readFileSync(targetManifestPath, 'utf8');
      let parsedTargetManifest;
      try {
        parsedTargetManifest = JSON.parse(rawTargetManifest);
      } catch {
        fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} target-manifest.json is malformed JSON.`);
      }

      const { targetSha256: diskTargetSha, ...targetManifestWithoutDigest } = parsedTargetManifest;
      const expectedTargetHash = sha256(canonicalJson(targetManifestWithoutDigest));
      if (diskTargetSha !== expectedTargetHash || targetSha256 !== expectedTargetHash) {
        fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} target-manifest checksum mismatch.`);
      }

      const evidenceFilePath = join(options.artifactsRoot, artifactDir, evidenceFile);
      if (!existsSync(evidenceFilePath)) {
        fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} missing evidence file at ${evidenceFilePath}`);
      }
      const evidenceBytes = readFileSync(evidenceFilePath);
      const actualEvidenceSha = sha256(evidenceBytes);
      if (actualEvidenceSha !== evidenceSha256 || actualEvidenceSha !== parsedTargetManifest.evidenceSha256) {
        fail(MULTI_TARGET_ERROR_CODES.CHECKSUM_MISMATCH, `Target ${targetId} evidenceSha256 digest mismatch on disk.`);
      }

      // Exact ownership verification
      let parsedEvidence;
      try {
        parsedEvidence = JSON.parse(evidenceBytes.toString('utf8'));
      } catch {
        fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} evidence file is malformed JSON.`);
      }

      if (targetKind === 'maven_module') {
        if (!Array.isArray(parsedEvidence.records)) {
          fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} Java index missing records array.`);
        }
        for (const record of parsedEvidence.records) {
          if (record.moduleId !== topologyNodeId) {
            fail(MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${targetId} contains Java record with mismatched moduleId: ${record.moduleId} !== ${topologyNodeId}`);
          }
          if (record.relativeFile && !record.inheritedSynthetic) {
            const normalizedFile = normalizeRelativePath(record.relativeFile);
            if (!normalizedFile.startsWith(relativeRoot)) {
              fail(MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${targetId} contains Java record file outside module root: ${normalizedFile}`);
            }
          }
        }
      } else if (targetKind === 'frontend_package') {
        if (!Array.isArray(parsedEvidence.mappings)) {
          fail(MULTI_TARGET_ERROR_CODES.EVIDENCE_MALFORMED, `Target ${targetId} frontend manifest missing mappings array.`);
        }
        for (const mapping of parsedEvidence.mappings) {
          if (mapping.file) {
            const normalizedFile = normalizeRelativePath(mapping.file);
            if (!normalizedFile.startsWith(relativeRoot)) {
              fail(MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${targetId} contains frontend mapping file outside package root: ${normalizedFile}`);
            }
          }
        }
      }
    }
  }

  return true;
}
