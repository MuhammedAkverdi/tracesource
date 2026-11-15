import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EVIDENCE_GRAPH_ERROR_CODES,
  canonicalJson,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import {
  canonicalizeRecord,
  canonicalizeScope,
  canonicalizeSourceLocation,
  canonicalizeStringArray,
  validateCanonicalIdentity,
  validateContradictionImpact,
  validateContradictionKind,
  validateEdgeKind,
  validateEdgeStatus,
  validateEvidenceKind,
  validateNodeKind,
  validateRepoRelativePosixPath,
  validateScope,
  validateSha256Hex,
  validateSourceLocation
} from './schema.js';

export function sha256Hex(input) {
  if (typeof input !== 'string') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'sha256Hex input must be a string.',
      'sha256Hex'
    );
  }
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function normalizeRepoRelativePosixPath(filePath, fieldPath = 'file') {
  return validateRepoRelativePosixPath(filePath, fieldPath);
}

function assertIdentityObject(input, allowedKeys, requiredKeys, fieldPath) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected an object.',
      fieldPath
    );
  }
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `Unknown field "${key}" is not allowed.`,
        `${fieldPath}.${key}`
      );
    }
    if (input[key] === undefined) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `Field "${key}" cannot be undefined.`,
        `${fieldPath}.${key}`
      );
    }
  }
  for (const req of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(input, req)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `Missing required field "${req}".`,
        `${fieldPath}.${req}`
      );
    }
  }
}

function assertNonEmptyTrimmed(value, fieldPath) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Expected a non-empty trimmed string.',
      fieldPath
    );
  }
  if (/[\x00-\x1f\x7f]/u.test(value)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Control characters are forbidden.',
      fieldPath
    );
  }
  return value;
}

function resolveCanonicalRepoRoot(rawRepoRoot, fieldPath = 'snapshot.repoRoot') {
  assertNonEmptyTrimmed(rawRepoRoot, fieldPath);
  const slashNormalized = rawRepoRoot.replace(/\\+/gu, '/');
  if (slashNormalized.split('/').some((seg) => seg === '..')) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Path traversal ("..") is forbidden in repoRoot.',
      fieldPath
    );
  }
  try {
    if (existsSync(rawRepoRoot)) {
      return realpathSync.native(resolve(rawRepoRoot)).replace(/\\+/gu, '/');
    }
  } catch {
    // Fall back to normalized physical path representation when path is synthetic in unit tests.
  }
  return slashNormalized.replace(/\/+$/u, '') || '/';
}

function normalizeSnapshotFiles(filesInput, fieldPath = 'snapshot.files') {
  if (filesInput === null || typeof filesInput !== 'object') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'files must be a Map, Array, or plain object.',
      fieldPath
    );
  }

  const rawEntries = [];
  if (filesInput instanceof Map) {
    for (const [file, descriptor] of filesInput.entries()) {
      rawEntries.push([file, descriptor]);
    }
  } else if (Array.isArray(filesInput)) {
    for (let i = 0; i < filesInput.length; i++) {
      const item = filesInput[i];
      if (Array.isArray(item) && item.length === 2) {
        rawEntries.push([item[0], item[1]]);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        assertIdentityObject(item, ['file', 'sha256', 'bytes'], ['file', 'sha256'], `${fieldPath}[${i}]`);
        rawEntries.push([
          item.file,
          Object.prototype.hasOwnProperty.call(item, 'bytes')
            ? { sha256: item.sha256, bytes: item.bytes }
            : { sha256: item.sha256 }
        ]);
      } else {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
          'Invalid file entry in files array.',
          `${fieldPath}[${i}]`
        );
      }
    }
  } else {
    const proto = Object.getPrototypeOf(filesInput);
    if (proto !== Object.prototype && proto !== null) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'files must be a Map, Array, or plain object.',
        fieldPath
      );
    }
    for (const key of Object.keys(filesInput)) {
      rawEntries.push([key, filesInput[key]]);
    }
  }

  const byFile = new Map();
  for (let i = 0; i < rawEntries.length; i++) {
    const [rawFile, rawDescriptor] = rawEntries[i];
    const entryPath = `${fieldPath}[${String(rawFile)}]`;
    const file = validateRepoRelativePosixPath(rawFile, `${entryPath}.file`);

    let sha256;
    let bytes = null;
    if (typeof rawDescriptor === 'string') {
      sha256 = validateSha256Hex(rawDescriptor, `${entryPath}.sha256`);
    } else if (rawDescriptor && typeof rawDescriptor === 'object' && !Array.isArray(rawDescriptor)) {
      assertIdentityObject(rawDescriptor, ['sha256', 'bytes'], ['sha256'], entryPath);
      sha256 = validateSha256Hex(rawDescriptor.sha256, `${entryPath}.sha256`);
      if (Object.prototype.hasOwnProperty.call(rawDescriptor, 'bytes')) {
        if (!Number.isSafeInteger(rawDescriptor.bytes) || rawDescriptor.bytes < 0) {
          failEvidenceGraph(
            EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
            'bytes must be a non-negative safe integer.',
            `${entryPath}.bytes`
          );
        }
        bytes = rawDescriptor.bytes;
      }
    } else {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'File descriptor must be a SHA-256 hex string or { sha256, bytes? }.',
        entryPath
      );
    }

    const normalizedEntry = bytes === null ? { file, sha256 } : { file, sha256, bytes };
    const existing = byFile.get(file);
    if (existing) {
      if (canonicalJson(existing) !== canonicalJson(normalizedEntry)) {
        failEvidenceGraph(
          EVIDENCE_GRAPH_ERROR_CODES.ID_CONFLICT,
          `Conflicting file digest entry for "${file}".`,
          entryPath
        );
      }
    } else {
      byFile.set(file, normalizedEntry);
    }
  }

  const sortedFiles = Array.from(byFile.keys())
    .sort(compareCanonicalStrings)
    .map((key) => byFile.get(key));
  return sortedFiles;
}

export function computeSnapshotHash(input) {
  assertIdentityObject(
    input,
    ['repoRoot', 'repoRootRealpath', 'files', 'projectIds', 'catalogVersion', 'policyVersion'],
    ['files', 'projectIds', 'catalogVersion'],
    'snapshot'
  );

  const hasRepoRoot = Object.prototype.hasOwnProperty.call(input, 'repoRoot');
  const hasRepoRootRealpath = Object.prototype.hasOwnProperty.call(input, 'repoRootRealpath');
  if (!hasRepoRoot && !hasRepoRootRealpath) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Missing required field "repoRoot" (or "repoRootRealpath").',
      'snapshot.repoRoot'
    );
  }
  if (hasRepoRoot && hasRepoRootRealpath && input.repoRoot !== input.repoRootRealpath) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'repoRoot and repoRootRealpath must match when both are provided.',
      'snapshot.repoRootRealpath'
    );
  }

  const rawRoot = hasRepoRoot ? input.repoRoot : input.repoRootRealpath;
  const repoRootRealpath = resolveCanonicalRepoRoot(rawRoot, 'snapshot.repoRoot');
  const files = normalizeSnapshotFiles(input.files, 'snapshot.files');

  if (!Array.isArray(input.projectIds)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'projectIds must be an array of strings.',
      'snapshot.projectIds'
    );
  }
  const projectIds = input.projectIds.map((pid, idx) =>
    assertNonEmptyTrimmed(pid, `snapshot.projectIds[${idx}]`)
  );
  const sortedProjectIds = Array.from(new Set(projectIds)).sort(compareCanonicalStrings);

  const catalogVersion = assertNonEmptyTrimmed(input.catalogVersion, 'snapshot.catalogVersion');
  const payload = {
    type: 'SNAPSHOT_IDENTITY',
    repoRootRealpath,
    files,
    projectIds: sortedProjectIds,
    catalogVersion,
    ...(Object.prototype.hasOwnProperty.call(input, 'policyVersion')
      ? { policyVersion: assertNonEmptyTrimmed(input.policyVersion, 'snapshot.policyVersion') }
      : {})
  };

  return sha256Hex(canonicalJson(payload));
}

export const snapshotHash = computeSnapshotHash;
export const createSnapshotHash = computeSnapshotHash;

function normalizeSourceSpan(input, fieldPath) {
  const hasLocation = Object.prototype.hasOwnProperty.call(input, 'location');
  const hasSourceSpan = Object.prototype.hasOwnProperty.call(input, 'sourceSpan');

  if (!hasLocation && !hasSourceSpan) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Missing required field "location" (or "sourceSpan").',
      `${fieldPath}.location`
    );
  }

  const normalizeSingle = (spanValue, spanPath) => {
    if (spanValue === null) {
      return null;
    }
    if (typeof spanValue === 'string') {
      assertNonEmptyTrimmed(spanValue, spanPath);
      const colonIdx = spanValue.indexOf(':');
      const filePart = colonIdx === -1 ? spanValue : spanValue.slice(0, colonIdx);
      validateRepoRelativePosixPath(filePart, `${spanPath}.file`);
      return spanValue;
    }
    validateSourceLocation(spanValue, spanPath);
    return canonicalizeSourceLocation(spanValue);
  };

  if (hasLocation && hasSourceSpan) {
    const normLoc = normalizeSingle(input.location, `${fieldPath}.location`);
    const normSpan = normalizeSingle(input.sourceSpan, `${fieldPath}.sourceSpan`);
    if (canonicalJson(normLoc) !== canonicalJson(normSpan)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'location and sourceSpan must match when both are provided.',
        `${fieldPath}.sourceSpan`
      );
    }
    return normLoc;
  }

  return hasLocation
    ? normalizeSingle(input.location, `${fieldPath}.location`)
    : normalizeSingle(input.sourceSpan, `${fieldPath}.sourceSpan`);
}

export function computeNodeId(input) {
  assertIdentityObject(
    input,
    [
      'snapshotHash',
      'projectId',
      'kind',
      'canonicalIdentity',
      'location',
      'sourceSpan',
      'id',
      'attributes'
    ],
    ['snapshotHash', 'projectId', 'kind', 'canonicalIdentity'],
    'node'
  );

  const snap = validateSha256Hex(input.snapshotHash, 'node.snapshotHash');
  const projectId = assertNonEmptyTrimmed(input.projectId, 'node.projectId');
  const kind = validateNodeKind(input.kind, 'node.kind');
  const canonicalIdentity = validateCanonicalIdentity(
    input.canonicalIdentity,
    kind,
    'node.canonicalIdentity'
  );
  const sourceSpan = normalizeSourceSpan(input, 'node');

  return sha256Hex(
    canonicalJson({
      type: 'NODE_IDENTITY',
      snapshotHash: snap,
      projectId,
      kind,
      canonicalIdentity,
      sourceSpan
    })
  );
}

export const nodeId = computeNodeId;
export const createNodeId = computeNodeId;

export function computeEdgeId(input) {
  assertIdentityObject(
    input,
    [
      'snapshotHash',
      'from',
      'to',
      'kind',
      'location',
      'sourceSpan',
      'scope',
      'status',
      'evidence',
      'contradictions',
      'obligations',
      'reasonCodes',
      'id'
    ],
    ['from', 'to', 'kind', 'scope'],
    'edge'
  );

  const snap = Object.prototype.hasOwnProperty.call(input, 'snapshotHash')
    ? validateSha256Hex(input.snapshotHash, 'edge.snapshotHash')
    : null;
  const from = validateSha256Hex(input.from, 'edge.from');
  const to = validateSha256Hex(input.to, 'edge.to');
  const kind = validateEdgeKind(input.kind, 'edge.kind');
  const sourceSpan =
    Object.prototype.hasOwnProperty.call(input, 'location') ||
    Object.prototype.hasOwnProperty.call(input, 'sourceSpan')
      ? normalizeSourceSpan(input, 'edge')
      : null;
  validateScope(input.scope, 'edge.scope');
  const scope = canonicalizeScope(input.scope);

  const status = Object.prototype.hasOwnProperty.call(input, 'status')
    ? validateEdgeStatus(input.status, 'edge.status')
    : null;
  const evidence = Object.prototype.hasOwnProperty.call(input, 'evidence')
    ? canonicalizeStringArray(
        input.evidence.map((id, i) => validateSha256Hex(id, `edge.evidence[${i}]`))
      )
    : [];
  const contradictions = Object.prototype.hasOwnProperty.call(input, 'contradictions')
    ? canonicalizeStringArray(
        input.contradictions.map((id, i) => validateSha256Hex(id, `edge.contradictions[${i}]`))
      )
    : [];
  const obligations = Object.prototype.hasOwnProperty.call(input, 'obligations')
    ? canonicalizeStringArray(
        input.obligations.map((c, i) => assertNonEmptyTrimmed(c, `edge.obligations[${i}]`))
      )
    : [];
  const reasonCodes = Object.prototype.hasOwnProperty.call(input, 'reasonCodes')
    ? canonicalizeStringArray(
        input.reasonCodes.map((c, i) => assertNonEmptyTrimmed(c, `edge.reasonCodes[${i}]`))
      )
    : [];

  return sha256Hex(
    canonicalJson({
      type: 'EDGE_IDENTITY',
      snapshotHash: snap,
      from,
      to,
      kind,
      sourceSpan,
      scope,
      status,
      evidence,
      contradictions,
      obligations,
      reasonCodes
    })
  );
}

export const edgeId = computeEdgeId;
export const createEdgeId = computeEdgeId;

export function computeEvidenceId(input) {
  assertIdentityObject(
    input,
    [
      'snapshotHash',
      'kind',
      'providerId',
      'ruleIds',
      'subjectId',
      'location',
      'sourceSpan',
      'scope',
      'facts',
      'dependencies',
      'modelVersion',
      'reasonCodes',
      'id'
    ],
    [
      'snapshotHash',
      'kind',
      'providerId',
      'ruleIds',
      'subjectId',
      'scope',
      'facts',
      'dependencies',
      'reasonCodes'
    ],
    'evidence'
  );

  const snap = validateSha256Hex(input.snapshotHash, 'evidence.snapshotHash');
  const kind = validateEvidenceKind(input.kind, 'evidence.kind');
  const providerId = assertNonEmptyTrimmed(input.providerId, 'evidence.providerId');
  if (!Array.isArray(input.ruleIds)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'ruleIds must be an array.',
      'evidence.ruleIds'
    );
  }
  const ruleIds = canonicalizeStringArray(
    input.ruleIds.map((r, i) => assertNonEmptyTrimmed(r, `evidence.ruleIds[${i}]`))
  );
  const subjectId = validateSha256Hex(input.subjectId, 'evidence.subjectId');
  const sourceSpan = normalizeSourceSpan(input, 'evidence');
  validateScope(input.scope, 'evidence.scope');
  const scope = canonicalizeScope(input.scope);

  if (input.facts === null || typeof input.facts !== 'object' || Array.isArray(input.facts)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'facts must be a plain object.',
      'evidence.facts'
    );
  }
  const facts = canonicalizeRecord(input.facts);

  if (!Array.isArray(input.dependencies)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'dependencies must be an array.',
      'evidence.dependencies'
    );
  }
  const dependencies = canonicalizeStringArray(
    input.dependencies.map((d, i) => validateSha256Hex(d, `evidence.dependencies[${i}]`))
  );
  const modelVersion = Object.prototype.hasOwnProperty.call(input, 'modelVersion')
    ? assertNonEmptyTrimmed(input.modelVersion, 'evidence.modelVersion')
    : null;
  if (!Array.isArray(input.reasonCodes)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'reasonCodes must be an array.',
      'evidence.reasonCodes'
    );
  }
  const reasonCodes = canonicalizeStringArray(
    input.reasonCodes.map((r, i) => assertNonEmptyTrimmed(r, `evidence.reasonCodes[${i}]`))
  );

  return sha256Hex(
    canonicalJson({
      type: 'EVIDENCE_IDENTITY',
      snapshotHash: snap,
      kind,
      providerId,
      ruleIds,
      subjectId,
      sourceSpan,
      scope,
      facts,
      dependencies,
      modelVersion,
      reasonCodes
    })
  );
}

export const evidenceId = computeEvidenceId;
export const createEvidenceId = computeEvidenceId;

export function computeContradictionId(input) {
  assertIdentityObject(
    input,
    [
      'snapshotHash',
      'kind',
      'scope',
      'witnessIds',
      'location',
      'sourceSpan',
      'reasonCode',
      'impact',
      'id'
    ],
    ['kind', 'scope', 'witnessIds', 'reasonCode', 'impact'],
    'contradiction'
  );

  const snap = Object.prototype.hasOwnProperty.call(input, 'snapshotHash')
    ? validateSha256Hex(input.snapshotHash, 'contradiction.snapshotHash')
    : null;
  const kind = validateContradictionKind(input.kind, 'contradiction.kind');
  validateScope(input.scope, 'contradiction.scope');
  const scope = canonicalizeScope(input.scope);

  if (!Array.isArray(input.witnessIds)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'witnessIds must be an array.',
      'contradiction.witnessIds'
    );
  }
  const witnessIds = canonicalizeStringArray(
    input.witnessIds.map((w, i) => validateSha256Hex(w, `contradiction.witnessIds[${i}]`))
  );
  const sourceSpan = normalizeSourceSpan(input, 'contradiction');
  const reasonCode = assertNonEmptyTrimmed(input.reasonCode, 'contradiction.reasonCode');
  const impact = validateContradictionImpact(input.impact, 'contradiction.impact');

  return sha256Hex(
    canonicalJson({
      type: 'CONTRADICTION_IDENTITY',
      snapshotHash: snap,
      kind,
      scope,
      witnessIds,
      sourceSpan,
      reasonCode,
      impact
    })
  );
}

export const contradictionId = computeContradictionId;
export const createContradictionId = computeContradictionId;

export function computeObligationId(input, codeArg = undefined, scopeArg = undefined) {
  let normalizedInput = input;
  if (typeof input === 'string' && codeArg !== undefined && scopeArg !== undefined) {
    normalizedInput = {
      subjectId: input,
      code: codeArg,
      scope: scopeArg
    };
  }

  assertIdentityObject(
    normalizedInput,
    ['type', 'snapshotHash', 'subjectId', 'code', 'scope', 'location'],
    ['subjectId', 'code', 'scope'],
    'obligation'
  );

  const subjectId = validateSha256Hex(normalizedInput.subjectId, 'obligation.subjectId');
  const code = assertNonEmptyTrimmed(normalizedInput.code, 'obligation.code');
  if (code === 'PROVEN_STATIC') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'Forbidden status "PROVEN_STATIC" in obligation.code.',
      'obligation.code'
    );
  }
  validateScope(normalizedInput.scope, 'obligation.scope');
  const scope = canonicalizeScope(normalizedInput.scope);

  return sha256Hex(
    canonicalJson({
      type: 'OBLIGATION_IDENTITY',
      subjectId,
      code,
      scope
    })
  );
}

export const obligationId = computeObligationId;
export const createObligationId = computeObligationId;
