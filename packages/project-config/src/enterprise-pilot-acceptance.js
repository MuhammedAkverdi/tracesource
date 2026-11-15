import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
import {
  verifyEnterpriseProvenance,
  EnterpriseProvenanceError
} from './enterprise-provenance.js';

export const ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_PILOT_ACCEPTANCE_INVALID_ARGUMENT',
  SCHEMA_INVALID: 'ERR_PILOT_ACCEPTANCE_SCHEMA_INVALID',
  GIT_IDENTITY_FAILED: 'ERR_PILOT_ACCEPTANCE_GIT_IDENTITY_FAILED',
  REPOSITORY_DIRTY: 'ERR_PILOT_ACCEPTANCE_REPOSITORY_DIRTY',
  COMMIT_MISMATCH: 'ERR_PILOT_ACCEPTANCE_COMMIT_MISMATCH',
  TOPOLOGY_VERIFICATION_FAILED: 'ERR_PILOT_ACCEPTANCE_TOPOLOGY_VERIFICATION_FAILED',
  TARGET_PLAN_VERIFICATION_FAILED: 'ERR_PILOT_ACCEPTANCE_TARGET_PLAN_VERIFICATION_FAILED',
  MULTI_TARGET_EVIDENCE_REQUIRED: 'ERR_PILOT_ACCEPTANCE_MULTI_TARGET_EVIDENCE_REQUIRED',
  MULTI_TARGET_EVIDENCE_FAILED: 'ERR_PILOT_ACCEPTANCE_MULTI_TARGET_EVIDENCE_FAILED',
  BUILD_VARIANT_VERIFICATION_FAILED: 'ERR_PILOT_ACCEPTANCE_BUILD_VARIANT_VERIFICATION_FAILED',
  ENTERPRISE_PROVENANCE_FAILED: 'ERR_PILOT_ACCEPTANCE_ENTERPRISE_PROVENANCE_FAILED',
  TARGET_ARTIFACTS_INCOMPLETE: 'ERR_PILOT_ACCEPTANCE_TARGET_ARTIFACTS_INCOMPLETE',
  TARGET_STATUS_NOT_CONFIRMED: 'ERR_PILOT_ACCEPTANCE_TARGET_STATUS_NOT_CONFIRMED',
  TARGET_INTEGRITY_MISMATCH: 'ERR_PILOT_ACCEPTANCE_TARGET_INTEGRITY_MISMATCH',
  TAMPERING_DETECTED: 'ERR_PILOT_ACCEPTANCE_TAMPERING_DETECTED',
  ACCEPTANCE_HASH_MISMATCH: 'ERR_PILOT_ACCEPTANCE_HASH_MISMATCH',
  ABSOLUTE_PATH_FORBIDDEN: 'ERR_PILOT_ACCEPTANCE_ABSOLUTE_PATH_FORBIDDEN',
  PATH_ESCAPE: 'ERR_PILOT_ACCEPTANCE_PATH_ESCAPE',
  ARTIFACT_MISSING: 'ERR_PILOT_ACCEPTANCE_ARTIFACT_MISSING',
  ACCEPTANCE_REJECTED: 'ERR_PILOT_ACCEPTANCE_REJECTED'
});

export class EnterprisePilotAcceptanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EnterprisePilotAcceptanceError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new EnterprisePilotAcceptanceError(code, message);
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
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.GIT_IDENTITY_FAILED, 'Git HEAD identity cannot be established.');
  }
  const commitHash = result.stdout.trim();
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.GIT_IDENTITY_FAILED, 'HEAD is not a valid 40-lowercase-hex commit identity.');
  }
  const statusResult = spawnSync('git', ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (statusResult.error || statusResult.status !== 0) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.GIT_IDENTITY_FAILED, 'Git status cannot be determined.');
  }
  const isClean = statusResult.stdout.trim() === '';
  return { commitHash, isClean };
}

/**
 * Runs the deterministic Enterprise Pilot Acceptance Harness.
 */
export function runEnterprisePilotAcceptance(options = {}) {
  if (!isObject(options)) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.INVALID_ARGUMENT, 'runEnterprisePilotAcceptance requires an options object.');
  }

  const {
    repositoryRoot,
    artifactsRoot,
    expectedHead,
    config,
    writeArtifact = false,
    throwOnReject = false
  } = options;

  let topology = options.topology || null;
  let targetPlan = options.targetPlan || null;
  let multiTargetEvidence = options.multiTargetEvidence || null;
  let variantPlan = options.variantPlan || null;
  let enterpriseProvenance = options.enterpriseProvenance || null;

  if (artifactsRoot) {
    const artRoot = resolve(artifactsRoot);
    if (!topology) {
      const p = join(artRoot, 'project-topology.json');
      if (existsSync(p)) {
        try { topology = JSON.parse(readFileSync(p, 'utf8')); } catch { topology = null; }
      }
    }
    if (!targetPlan) {
      const p = join(artRoot, 'multi-target-plan.json');
      if (existsSync(p)) {
        try { targetPlan = JSON.parse(readFileSync(p, 'utf8')); } catch { targetPlan = null; }
      }
    }
    if (!multiTargetEvidence) {
      const p = join(artRoot, 'multi-target-evidence.json');
      if (existsSync(p)) {
        try { multiTargetEvidence = JSON.parse(readFileSync(p, 'utf8')); } catch { multiTargetEvidence = null; }
      }
    }
    if (!variantPlan) {
      const p = join(artRoot, 'build-variants.json');
      if (existsSync(p)) {
        try { variantPlan = JSON.parse(readFileSync(p, 'utf8')); } catch { variantPlan = null; }
      }
    }
    if (!enterpriseProvenance) {
      const p = join(artRoot, 'enterprise-provenance.json');
      if (existsSync(p)) {
        try { enterpriseProvenance = JSON.parse(readFileSync(p, 'utf8')); } catch { enterpriseProvenance = null; }
      }
    }
  }

  const gateResults = {
    gitTrust: { gateId: 'GATE_GIT_TRUST', status: 'PASS', reasonCodes: [] },
    topology: { gateId: 'GATE_TOPOLOGY', status: 'PASS', reasonCodes: [] },
    targetPlan: { gateId: 'GATE_TARGET_PLAN', status: 'PASS', reasonCodes: [] },
    multiTargetEvidence: { gateId: 'GATE_MULTI_TARGET_EVIDENCE', status: 'PASS', reasonCodes: [] },
    buildVariants: { gateId: 'GATE_BUILD_VARIANTS', status: 'PASS', reasonCodes: [] },
    enterpriseProvenance: { gateId: 'GATE_ENTERPRISE_PROVENANCE', status: 'PASS', reasonCodes: [] },
    targetArtifacts: { gateId: 'GATE_TARGET_ARTIFACTS', status: 'PASS', reasonCodes: [] },
    invariants: { gateId: 'GATE_INVARIANTS', status: 'PASS', reasonCodes: [] }
  };

  function recordGateFailure(gateKey, reasonCode) {
    const gate = gateResults[gateKey];
    if (gate) {
      gate.status = 'FAIL';
      if (!gate.reasonCodes.includes(reasonCode)) {
        gate.reasonCodes.push(reasonCode);
        gate.reasonCodes.sort(compareText);
      }
    }
  }

  // --- GATE 1: GIT TRUST ---
  let commitHash = options.git?.commitHash || null;
  let isClean = options.git ? options.git.isClean === true : false;

  if (repositoryRoot) {
    try {
      const gitState = readGitIdentity(repositoryRoot);
      commitHash = gitState.commitHash;
      isClean = gitState.isClean;
      if (!isClean) {
        recordGateFailure('gitTrust', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.REPOSITORY_DIRTY);
      }
    } catch (e) {
      if (e instanceof EnterprisePilotAcceptanceError) {
        recordGateFailure('gitTrust', e.code);
      } else {
        recordGateFailure('gitTrust', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.GIT_IDENTITY_FAILED);
      }
    }
  } else if (!commitHash || !/^[a-f0-9]{40}$/u.test(commitHash)) {
    recordGateFailure('gitTrust', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.GIT_IDENTITY_FAILED);
  } else if (!isClean) {
    recordGateFailure('gitTrust', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.REPOSITORY_DIRTY);
  }

  if (expectedHead && commitHash && commitHash !== expectedHead) {
    recordGateFailure('gitTrust', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.COMMIT_MISMATCH);
  }

  // Check commit match on loaded artifacts
  const artifactEntries = [
    ['topology', topology],
    ['targetPlan', targetPlan],
    ['multiTargetEvidence', multiTargetEvidence],
    ['variantPlan', variantPlan],
    ['enterpriseProvenance', enterpriseProvenance]
  ];
  for (const [, art] of artifactEntries) {
    if (art && art.git?.commitHash && commitHash && art.git.commitHash !== commitHash) {
      recordGateFailure('gitTrust', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.COMMIT_MISMATCH);
    }
  }

  // --- GATE 2: TOPOLOGY ---
  if (!topology || !isObject(topology)) {
    recordGateFailure('topology', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ARTIFACT_MISSING);
  } else {
    try {
      verifyProjectTopology(topology, {
        expectedHead: commitHash || expectedHead,
        repositoryRoot
      });
    } catch {
      recordGateFailure('topology', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TOPOLOGY_VERIFICATION_FAILED);
    }
    if (!topology.topologySha256 || !/^[a-f0-9]{64}$/u.test(topology.topologySha256)) {
      recordGateFailure('topology', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TOPOLOGY_VERIFICATION_FAILED);
    }
  }

  // --- GATE 3: TARGET PLAN ---
  if (!targetPlan || !isObject(targetPlan)) {
    recordGateFailure('targetPlan', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ARTIFACT_MISSING);
  } else {
    try {
      verifyTargetPlan(targetPlan, {
        expectedHead: commitHash || expectedHead,
        expectedTopologyHash: topology?.topologySha256,
        topology
      });
    } catch {
      recordGateFailure('targetPlan', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_PLAN_VERIFICATION_FAILED);
    }
    if (!targetPlan.targetPlanSha256 || !/^[a-f0-9]{64}$/u.test(targetPlan.targetPlanSha256)) {
      recordGateFailure('targetPlan', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_PLAN_VERIFICATION_FAILED);
    }
    if (!Array.isArray(targetPlan.targets) || targetPlan.targets.length === 0) {
      recordGateFailure('targetPlan', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_PLAN_VERIFICATION_FAILED);
    }
  }

  // --- GATE 4: MULTI-TARGET EVIDENCE ---
  const isMultiTarget = Boolean(targetPlan && Array.isArray(targetPlan.targets) && targetPlan.targets.length > 1);

  if (isMultiTarget) {
    if (!multiTargetEvidence || !isObject(multiTargetEvidence)) {
      recordGateFailure('multiTargetEvidence', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.MULTI_TARGET_EVIDENCE_REQUIRED);
    } else {
      try {
        verifyMultiTargetEvidence(multiTargetEvidence, {
          expectedHead: commitHash || expectedHead,
          expectedTopologyHash: topology?.topologySha256,
          expectedPlanHash: targetPlan?.targetPlanSha256,
          artifactsRoot
        });
      } catch {
        recordGateFailure('multiTargetEvidence', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.MULTI_TARGET_EVIDENCE_FAILED);
      }
      if (!multiTargetEvidence.aggregateSha256 || !/^[a-f0-9]{64}$/u.test(multiTargetEvidence.aggregateSha256)) {
        recordGateFailure('multiTargetEvidence', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.MULTI_TARGET_EVIDENCE_FAILED);
      }
    }
  } else {
    if (multiTargetEvidence) {
      try {
        verifyMultiTargetEvidence(multiTargetEvidence, {
          expectedHead: commitHash || expectedHead,
          expectedTopologyHash: topology?.topologySha256,
          expectedPlanHash: targetPlan?.targetPlanSha256,
          artifactsRoot
        });
      } catch {
        recordGateFailure('multiTargetEvidence', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.MULTI_TARGET_EVIDENCE_FAILED);
      }
    }
  }

  // --- GATE 5: BUILD VARIANTS ---
  const hasVariantsConfigured = Boolean(
    config?.buildVariants ||
    variantPlan ||
    (artifactsRoot && existsSync(join(resolve(artifactsRoot), 'build-variants.json')))
  );

  if (hasVariantsConfigured) {
    if (!variantPlan || !isObject(variantPlan)) {
      recordGateFailure('buildVariants', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ARTIFACT_MISSING);
    } else {
      try {
        verifyBuildVariantPlan(variantPlan, {
          repositoryRoot,
          topology,
          targetPlan,
          expectedHead: commitHash || expectedHead,
          expectedTopologyHash: topology?.topologySha256,
          expectedTargetPlanHash: targetPlan?.targetPlanSha256,
          artifactsRoot
        });
      } catch {
        recordGateFailure('buildVariants', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.BUILD_VARIANT_VERIFICATION_FAILED);
      }
      if (!variantPlan.variantPlanSha256 || !/^[a-f0-9]{64}$/u.test(variantPlan.variantPlanSha256)) {
        recordGateFailure('buildVariants', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.BUILD_VARIANT_VERIFICATION_FAILED);
      }
    }
  }

  // --- GATE 6: ENTERPRISE PROVENANCE ---
  if (!enterpriseProvenance || !isObject(enterpriseProvenance)) {
    recordGateFailure('enterpriseProvenance', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ARTIFACT_MISSING);
  } else {
    try {
      verifyEnterpriseProvenance(enterpriseProvenance, {
        repositoryRoot,
        topology,
        targetPlan,
        variantPlan,
        multiTargetEvidence,
        expectedHead: commitHash || expectedHead,
        expectedTopologyHash: topology?.topologySha256,
        expectedTargetPlanHash: targetPlan?.targetPlanSha256,
        expectedAggregateHash: multiTargetEvidence?.aggregateSha256,
        artifactsRoot
      });
    } catch {
      recordGateFailure('enterpriseProvenance', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ENTERPRISE_PROVENANCE_FAILED);
    }
    if (!enterpriseProvenance.provenanceSha256 || !/^[a-f0-9]{64}$/u.test(enterpriseProvenance.provenanceSha256)) {
      recordGateFailure('enterpriseProvenance', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ENTERPRISE_PROVENANCE_FAILED);
    }
  }

  // --- GATE 7: TARGET ARTIFACTS INTEGRITY ---
  if (targetPlan && Array.isArray(targetPlan.targets)) {
    const provTargetsMap = new Map();
    if (enterpriseProvenance && Array.isArray(enterpriseProvenance.targets)) {
      for (const pt of enterpriseProvenance.targets) {
        if (pt?.targetId) provTargetsMap.set(pt.targetId, pt);
      }
    }

    for (const planned of targetPlan.targets) {
      const pt = provTargetsMap.get(planned.targetId);
      if (!pt) {
        recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_ARTIFACTS_INCOMPLETE);
        continue;
      }
      if (pt.status !== 'CONFIRMED') {
        recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_STATUS_NOT_CONFIRMED);
      }
      if (pt.topologyNodeId !== planned.topologyNodeId || pt.targetKind !== planned.targetKind) {
        recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_INTEGRITY_MISMATCH);
      }

      if (artifactsRoot) {
        try {
          const artRoot = realpathSync(resolve(artifactsRoot));
          const targetSubdir = pt.artifactDir && pt.artifactDir !== '.' ? resolve(artRoot, pt.artifactDir) : artRoot;
          if (!existsSync(targetSubdir)) {
            recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_ARTIFACTS_INCOMPLETE);
          } else {
            const evidenceFilePath = resolve(targetSubdir, pt.evidenceFile);
            if (!existsSync(evidenceFilePath)) {
              recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_ARTIFACTS_INCOMPLETE);
            } else {
              const diskSha = sha256(readFileSync(evidenceFilePath));
              if (diskSha !== pt.evidenceSha256) {
                recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_INTEGRITY_MISMATCH);
              }
            }
          }
        } catch {
          recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_ARTIFACTS_INCOMPLETE);
        }
      }
    }
  } else {
    recordGateFailure('targetArtifacts', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TARGET_ARTIFACTS_INCOMPLETE);
  }

  // --- GATE 8: INVARIANTS ---
  if (enterpriseProvenance) {
    if ('edges' in enterpriseProvenance) {
      recordGateFailure('invariants', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TAMPERING_DETECTED);
    }
  }
  if (targetPlan && enterpriseProvenance) {
    if (targetPlan.targets?.length !== enterpriseProvenance.targetCount) {
      recordGateFailure('invariants', ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TAMPERING_DETECTED);
    }
  }

  // --- OVERALL STATUS ---
  const allReasons = [];
  for (const gate of Object.values(gateResults)) {
    for (const code of gate.reasonCodes) {
      if (!allReasons.includes(code)) allReasons.push(code);
    }
  }
  allReasons.sort(compareText);

  const isAccepted = allReasons.length === 0 && Object.values(gateResults).every(g => g.status === 'PASS');
  const status = isAccepted ? 'ACCEPTED' : 'REJECTED';

  if (throwOnReject && !isAccepted) {
    const primaryCode = allReasons[0] || ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_REJECTED;
    fail(primaryCode, `Enterprise pilot acceptance rejected: ${allReasons.join(', ')}`);
  }

  let relativeArtifactsDir = '.';
  if (artifactsRoot) {
    if (repositoryRoot) {
      try {
        const canonicalRepo = realpathSync(resolve(repositoryRoot));
        const canonicalArt = realpathSync(resolve(artifactsRoot));
        const rel = relative(canonicalRepo, canonicalArt);
        relativeArtifactsDir = rel && !rel.startsWith('..') && !isAbsolute(rel) ? normalizeRelativePath(rel) : 'artifacts';
      } catch {
        relativeArtifactsDir = 'artifacts';
      }
    } else {
      relativeArtifactsDir = 'artifacts';
    }
  }

  const sortedTargets = [];
  if (enterpriseProvenance && Array.isArray(enterpriseProvenance.targets)) {
    const list = [...enterpriseProvenance.targets].sort((a, b) => compareText(a.targetId, b.targetId));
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
        ...(t.variant ? {
          variantId: t.variant.variantId,
          effectiveConfigurationSha256: t.variant.effectiveConfigurationSha256
        } : {})
      });
    }
  }

  const manifestWithoutDigest = {
    schemaVersion: '1.0.0',
    strategy: 'enterprise-pilot-acceptance',
    status,
    git: {
      commitHash: commitHash || '',
      isClean
    },
    repositoryIdentity: {
      commitHash: commitHash || '',
      relativeArtifactsDir
    },
    prerequisites: {
      topologySha256: topology?.topologySha256 || null,
      targetPlanSha256: targetPlan?.targetPlanSha256 || null,
      aggregateEvidenceSha256: multiTargetEvidence ? multiTargetEvidence.aggregateSha256 : null,
      variantPlanSha256: variantPlan ? variantPlan.variantPlanSha256 : null,
      provenanceSha256: enterpriseProvenance?.provenanceSha256 || null
    },
    targetCount: sortedTargets.length,
    targets: sortedTargets,
    gates: gateResults,
    reasons: allReasons
  };

  const acceptanceSha256 = sha256(canonicalJson(manifestWithoutDigest));
  const acceptanceResult = {
    ...manifestWithoutDigest,
    acceptanceSha256
  };

  if (writeArtifact && artifactsRoot) {
    try {
      const outPath = join(resolve(artifactsRoot), 'enterprise-pilot-acceptance.json');
      writeFileSync(outPath, `${JSON.stringify(acceptanceResult, null, 2)}\n`, 'utf8');
    } catch {
      // ignore write failure
    }
  }

  return acceptanceResult;
}

/**
 * Deeply verifies the Enterprise Pilot Acceptance manifest fail-closed.
 */
export function verifyEnterprisePilotAcceptance(manifest, options = {}) {
  if (!isObject(manifest)) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.SCHEMA_INVALID, 'Enterprise pilot acceptance manifest must be an object.');
  }
  if (manifest.schemaVersion !== '1.0.0') {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.SCHEMA_INVALID, `Unsupported schemaVersion: ${manifest.schemaVersion}`);
  }
  if (manifest.strategy !== 'enterprise-pilot-acceptance') {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.SCHEMA_INVALID, `Unsupported strategy: ${manifest.strategy}`);
  }

  // Top-level checksum verification
  const { acceptanceSha256, ...withoutDigest } = manifest;
  if (!acceptanceSha256 || !/^[a-f0-9]{64}$/u.test(acceptanceSha256)) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_HASH_MISMATCH, 'Acceptance manifest missing valid acceptanceSha256 digest.');
  }

  const computedHash = sha256(canonicalJson(withoutDigest));
  if (acceptanceSha256 !== computedHash) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_HASH_MISMATCH, 'Acceptance manifest SHA-256 does not match canonical content.');
  }

  if (options.expectedAcceptanceHash && acceptanceSha256 !== options.expectedAcceptanceHash) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_HASH_MISMATCH, 'Acceptance manifest SHA-256 does not match expected hash.');
  }

  // Git identity
  if (!isObject(manifest.git) || !/^[a-f0-9]{40}$/u.test(manifest.git.commitHash || '')) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.GIT_IDENTITY_FAILED, 'Acceptance manifest Git identity is missing or malformed.');
  }
  if (manifest.git.isClean !== true) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.REPOSITORY_DIRTY, 'Acceptance manifest requires clean Git status.');
  }
  const commitHash = manifest.git.commitHash;

  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.COMMIT_MISMATCH, `Acceptance commit ${commitHash} does not match expected HEAD ${options.expectedHead}.`);
  }

  if (options.repositoryRoot) {
    const root = realpathSync(resolve(options.repositoryRoot));
    const currentHead = readGitIdentity(root).commitHash;
    if (commitHash !== currentHead) {
      fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.COMMIT_MISMATCH, `Repository HEAD ${currentHead} does not match manifest commit ${commitHash}.`);
    }
  }

  // Gates integrity
  if (!isObject(manifest.gates)) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.SCHEMA_INVALID, 'Acceptance manifest gates must be an object.');
  }
  const requiredGates = ['gitTrust', 'topology', 'targetPlan', 'multiTargetEvidence', 'buildVariants', 'enterpriseProvenance', 'targetArtifacts', 'invariants'];
  for (const g of requiredGates) {
    if (!manifest.gates[g] || !isObject(manifest.gates[g])) {
      fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.SCHEMA_INVALID, `Missing gate result for ${g}.`);
    }
  }

  // Status check
  if (options.expectedStatus && manifest.status !== options.expectedStatus) {
    fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_REJECTED, `Acceptance status is ${manifest.status}, expected ${options.expectedStatus}.`);
  }

  const isAccepted = manifest.status === 'ACCEPTED';
  if (!isAccepted && !options.allowRejected) {
    const reason = (manifest.reasons && manifest.reasons[0]) || ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ACCEPTANCE_REJECTED;
    fail(reason, `Enterprise pilot acceptance was not accepted (status: ${manifest.status}).`);
  }

  if (isAccepted) {
    for (const g of requiredGates) {
      if (manifest.gates[g].status !== 'PASS') {
        fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TAMPERING_DETECTED, `ACCEPTED manifest contains non-PASS gate ${g}.`);
      }
    }
    if (!Array.isArray(manifest.reasons) || manifest.reasons.length > 0) {
      fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TAMPERING_DETECTED, 'ACCEPTED manifest must have empty reasons array.');
    }
  }

  // Deep disk verification if artifactsRoot is supplied
  if (options.artifactsRoot) {
    const artRoot = realpathSync(resolve(options.artifactsRoot));
    const provPath = join(artRoot, 'enterprise-provenance.json');
    if (!existsSync(provPath)) {
      fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ARTIFACT_MISSING, 'enterprise-provenance.json missing in artifactsRoot.');
    }
    const provBytes = readFileSync(provPath, 'utf8');
    const diskProv = JSON.parse(provBytes);
    if (diskProv.provenanceSha256 !== manifest.prerequisites.provenanceSha256) {
      fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.TAMPERING_DETECTED, 'Disk enterprise provenance hash does not match acceptance prerequisites.');
    }

    try {
      verifyEnterpriseProvenance(diskProv, {
        repositoryRoot: options.repositoryRoot,
        expectedHead: commitHash,
        expectedTopologyHash: manifest.prerequisites.topologySha256,
        expectedTargetPlanHash: manifest.prerequisites.targetPlanSha256,
        expectedAggregateHash: manifest.prerequisites.aggregateEvidenceSha256,
        artifactsRoot: artRoot
      });
    } catch (e) {
      fail(ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES.ENTERPRISE_PROVENANCE_FAILED, `Enterprise provenance verification failed: ${e.message}`);
    }
  }

  return true;
}
