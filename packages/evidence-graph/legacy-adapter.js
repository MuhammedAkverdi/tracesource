import {
  EVIDENCE_GRAPH_ERROR_CODES,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import {
  computeEdgeId,
  computeEvidenceId,
  computeNodeId,
  computeSnapshotHash,
  sha256Hex
} from './identity.js';
import {
  validateGraphFact,
  validateRepoRelativePosixPath,
  validateSha256Hex
} from './schema.js';
import { replaceLegacyDiFacts } from './providers/di-legacy-bridge.js';
import { replaceLegacyHttpFacts } from './providers/http-legacy-bridge.js';
import { replaceLegacyDataFacts } from './providers/data-legacy-bridge.js';
import { replaceLegacyRenderFacts } from './providers/render-legacy-bridge.js';
import { replaceLegacyUijsFacts } from './providers/uijs-legacy-bridge.js';

export const LEGACY_MAPPER_PROVIDER_ID = 'legacy.conf-map';
export const LEGACY_MAPPER_MODEL_VERSION = 'trace.conf-map/1';

/**
 * RFC-001 §4.1 & M3-05 Legacy link.kind -> EvidenceGraph NodeKind mapping table.
 * Note: Legacy `ACTION` maps to `LOCAL_EFFECT` when it represents a client-side local UI
 * mutation (`endpoint === 'YEREL_UI'` or local UI effect reasons), and to `ACTION` when it
 * represents an HTTP/navigation trigger or unresolved action step.
 */
export const LEGACY_LINK_KIND_TO_NODE_KIND = Object.freeze({
  UI: 'UI_ELEMENT',
  FORM: 'UI_ELEMENT',
  HANDLER: 'JS_HANDLER',
  ACTION: 'LOCAL_EFFECT',
  ENDPOINT: 'HTTP_REQUEST',
  WEB_ACTION: 'ACTION',
  API_ACTION: 'ACTION',
  REFIT: 'REFIT_METHOD',
  HTTP_CLIENT: 'HTTP_CLIENT',
  SERVICE: 'METHOD',
  REPOSITORY: 'METHOD',
  DBSET: 'DBSET',
  ENTITY_CONFIG: 'ENTITY_CONFIG',
  TABLE: 'TABLE',
  VIEW_COMPONENT: 'VIEW_COMPONENT',
  TAG_HELPER: 'TAG_HELPER',
  EXTERNAL_SERVICE: 'EXTERNAL_SERVICE',
  UNRESOLVED: 'UNRESOLVED_EFFECT'
});

const LOCAL_UI_ACTION_REASONS = new Set([
  'LOCAL_UI_EFFECT',
  'DOM_LOCAL_PROPERTY_ASSIGNMENT',
  'LOCAL_FORM_RESET',
  'CLIENT_ALERT_CALL'
]);

const HTTP_OR_NAVIGATION_ACTION_REASONS = new Set([
  'HTTP_CALL_EXPRESSION',
  'LOCATION_ASSIGNMENT',
  'SCRIPT_FORM_SUBMIT',
  'ANCHOR_NAVIGATION',
  'NATIVE_FORM_SUBMIT',
  'ACTION_EFFECT_UNRESOLVED',
  'INTERACTION_EFFECT_UNRESOLVED',
  'UI_RENDER_UNVERIFIED'
]);

const BACKEND_OR_TRANSPORT_LINK_KINDS = new Set([
  'ENDPOINT',
  'WEB_ACTION',
  'API_ACTION',
  'REFIT',
  'HTTP_CLIENT',
  'SERVICE',
  'REPOSITORY',
  'DBSET',
  'ENTITY_CONFIG',
  'TABLE',
  'EXTERNAL_SERVICE'
]);

const UNRESOLVED_REASON_PATTERN =
  /(?:_UNRESOLVED$|_UNVERIFIED$|_AMBIGUOUS$|_DYNAMIC$|_UNREACHABLE$|_CONFLICT$|_FAILED$|_CYCLE$|^TRACE_MAP_CANDIDATE_FAILED$|^CONF_MAP_)/u;

function sanitizeToken(raw, fallback = 'item') {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return fallback;
  }
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/gu, '_')
    .replace(/^_+|_+$/gu, '');
  if (cleaned.length === 0 || cleaned === 'PROVEN_STATIC') {
    return fallback;
  }
  return cleaned.slice(0, 96);
}

export function resolveLegacyActionNodeKind(link, linkIndex = 0, allLinks = [], legacyCase = {}) {
  const reasons = Array.isArray(link?.reasons) ? link.reasons : [];
  if (reasons.some((r) => LOCAL_UI_ACTION_REASONS.has(r))) {
    return 'LOCAL_EFFECT';
  }
  if (legacyCase?.endpoint === 'YEREL_UI') {
    return 'LOCAL_EFFECT';
  }
  if (reasons.some((r) => HTTP_OR_NAVIGATION_ACTION_REASONS.has(r))) {
    return 'ACTION';
  }
  const hasBackendLinks =
    Array.isArray(allLinks) &&
    allLinks.some((l) => l && BACKEND_OR_TRANSPORT_LINK_KINDS.has(l.kind));
  if (!hasBackendLinks && typeof link?.confidence === 'number' && link.confidence > 0) {
    return 'LOCAL_EFFECT';
  }
  return 'ACTION';
}

export function mapLegacyLinkKindToNodeKind(
  linkOrKind,
  legacyCase = {},
  linkIndex = 0,
  allLinks = []
) {
  const linkObj =
    typeof linkOrKind === 'string' ? { kind: linkOrKind, reasons: [] } : linkOrKind;
  const kind = linkObj?.kind;
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(LEGACY_LINK_KIND_TO_NODE_KIND, kind)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      `Unsupported legacy link kind "${String(kind)}".`,
      `links[${linkIndex}].kind`
    );
  }
  if (kind === 'ACTION') {
    return resolveLegacyActionNodeKind(linkObj, linkIndex, allLinks, legacyCase);
  }
  return LEGACY_LINK_KIND_TO_NODE_KIND[kind];
}

function normalizeSnapshotContext(snapshotInput) {
  if (typeof snapshotInput === 'string') {
    const snapHash = validateSha256Hex(snapshotInput, 'snapshot');
    return {
      snapshotHash: snapHash,
      fileHashes: new Map(),
      projectIds: ['legacy.default']
    };
  }
  if (snapshotInput === null || typeof snapshotInput !== 'object' || Array.isArray(snapshotInput)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'snapshot must be a valid AnalysisSnapshot object or 64-hex snapshotHash.',
      'snapshot'
    );
  }

  const fileHashes = new Map();
  const rawFiles = snapshotInput.files ?? snapshotInput.sourceFiles ?? null;
  if (rawFiles instanceof Map) {
    for (const [file, desc] of rawFiles.entries()) {
      const sha = typeof desc === 'string' ? desc : desc?.sha256;
      if (typeof file === 'string' && typeof sha === 'string' && /^[a-f0-9]{64}$/u.test(sha)) {
        fileHashes.set(file, sha);
      }
    }
  } else if (Array.isArray(rawFiles)) {
    for (const item of rawFiles) {
      if (Array.isArray(item) && item.length >= 2) {
        const [file, desc] = item;
        const sha = typeof desc === 'string' ? desc : desc?.sha256;
        if (typeof file === 'string' && typeof sha === 'string' && /^[a-f0-9]{64}$/u.test(sha)) {
          fileHashes.set(file, sha);
        }
      } else if (item && typeof item === 'object') {
        const file = item.file;
        const sha = item.sha256;
        if (typeof file === 'string' && typeof sha === 'string' && /^[a-f0-9]{64}$/u.test(sha)) {
          fileHashes.set(file, sha);
        }
      }
    }
  } else if (rawFiles && typeof rawFiles === 'object') {
    for (const key of Object.keys(rawFiles)) {
      const desc = rawFiles[key];
      const sha = typeof desc === 'string' ? desc : desc?.sha256;
      if (typeof sha === 'string' && /^[a-f0-9]{64}$/u.test(sha)) {
        fileHashes.set(key, sha);
      }
    }
  }

  let snapHash = null;
  if (typeof snapshotInput.snapshotHash === 'string') {
    snapHash = validateSha256Hex(snapshotInput.snapshotHash, 'snapshot.snapshotHash');
  } else if (typeof snapshotInput.sourceSha256 === 'string') {
    snapHash = validateSha256Hex(snapshotInput.sourceSha256, 'snapshot.sourceSha256');
  } else if (
    (typeof snapshotInput.repoRoot === 'string' ||
      typeof snapshotInput.repoRootRealpath === 'string') &&
    rawFiles !== null
  ) {
    snapHash = computeSnapshotHash({
      repoRoot: snapshotInput.repoRoot ?? snapshotInput.repoRootRealpath,
      files: rawFiles,
      projectIds:
        Array.isArray(snapshotInput.projectIds) && snapshotInput.projectIds.length > 0
          ? snapshotInput.projectIds
          : ['legacy.default'],
      catalogVersion:
        typeof snapshotInput.catalogVersion === 'string' && snapshotInput.catalogVersion.trim()
          ? snapshotInput.catalogVersion.trim()
          : 'conf-map/1'
    });
  } else {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'snapshot must provide snapshotHash, sourceSha256, or AnalysisSnapshot fields.',
      'snapshot.snapshotHash'
    );
  }

  const projectIds =
    Array.isArray(snapshotInput.projectIds) && snapshotInput.projectIds.length > 0
      ? snapshotInput.projectIds.filter((p) => typeof p === 'string' && p.trim().length > 0)
      : [];

  return {
    snapshotHash: snapHash,
    fileHashes,
    projectIds: projectIds.length > 0 ? projectIds : ['legacy.default']
  };
}

function resolveProjectIdForFile(file, snapshotCtx) {
  const defaultProject = sanitizeToken(snapshotCtx.projectIds[0] || 'legacy.default', 'legacy.default');
  if (typeof file !== 'string' || file.trim().length === 0) {
    return defaultProject;
  }
  const normalized = file.replace(/\\+/gu, '/');
  for (const pid of snapshotCtx.projectIds) {
    if (normalized === pid || normalized.startsWith(`${pid}/`)) {
      return sanitizeToken(pid, defaultProject);
    }
  }
  const segments = normalized.split('/').filter((s) => s.length > 0);
  if (segments.length >= 2 && (segments[0] === 'src' || segments[0] === 'src-external' || segments[0] === 'apps' || segments[0] === 'libraries')) {
    return sanitizeToken(segments[1], defaultProject);
  }
  if (segments.length >= 2) {
    return sanitizeToken(segments[0], defaultProject);
  }
  return defaultProject;
}

function tryBuildSourceLocation(file, line, snapshotCtx) {
  if (typeof file !== 'string' || !Number.isSafeInteger(line) || line < 1) {
    return null;
  }
  try {
    validateRepoRelativePosixPath(file, 'location.file');
  } catch {
    return null;
  }
  const sourceSha256 =
    snapshotCtx.fileHashes.get(file) ??
    sha256Hex(`legacy-source:${snapshotCtx.snapshotHash}:${file}`);
  return {
    file,
    line,
    column: 1,
    sourceSha256
  };
}

function isStoredProcedureLink(link) {
  if (!link || link.kind !== 'TABLE') return false;
  if (link.targetKind === 'STORED_PROCEDURE') return true;
  if (Array.isArray(link.reasons) && link.reasons.includes('STORED_PROCEDURE_TARGET')) {
    return true;
  }
  if (typeof link.symbol === 'string' && /^sp_/iu.test(link.symbol.trim())) {
    return true;
  }
  return false;
}

function parseTableSchemaAndName(symbol) {
  if (typeof symbol !== 'string') return { schema: null, table: null };
  const trimmed = symbol.trim();
  if (
    trimmed.length === 0 ||
    trimmed === 'null' ||
    trimmed === 'null:null' ||
    trimmed.startsWith('null:')
  ) {
    return { schema: null, table: null };
  }
  const parts = trimmed.split('.').map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length >= 2) {
    return {
      schema: sanitizeToken(parts[parts.length - 2], 'dbo'),
      table: sanitizeToken(parts[parts.length - 1], 'table')
    };
  }
  return {
    schema: 'dbo',
    table: sanitizeToken(parts[0], 'table')
  };
}

function buildCanonicalIdentity(nodeKind, link, projectId, safeCaseId, stepTag) {
  if (nodeKind === 'TABLE') {
    if (isStoredProcedureLink(link)) {
      const spName = sanitizeToken(link.symbol || 'sp_proc', 'sp_proc');
      return `${projectId}::${safeCaseId}::${stepTag}::dbo.${spName}`;
    }
    const { schema, table } = parseTableSchemaAndName(link.symbol);
    if (schema && table && typeof link.confidence === 'number' && link.confidence > 0) {
      return `${projectId}::${safeCaseId}::${stepTag}::${schema}.${table}`;
    }
    return `${projectId}::${safeCaseId}::${stepTag}::unresolved.table`;
  }
  const kindToken = sanitizeToken(link.kind || nodeKind, 'NODE');
  const symToken = sanitizeToken(link.symbol || link.file || nodeKind, 'item');
  return `${projectId}::${safeCaseId}::${stepTag}::${kindToken}.${symToken}`;
}

function populateStructuredLinkAttributes(attributes, link, nodeKind) {
  const fieldNames = Object.keys(link).filter((key) => link[key] !== undefined);
  attributes.linkFieldCount = fieldNames.length;
  fieldNames.forEach((key, index) => { attributes[`linkField_${index}`] = key; });
  const hasSymbol =
    Object.prototype.hasOwnProperty.call(link, 'symbol') && link.symbol !== undefined;
  attributes.file = link.file ?? null;
  attributes.line = typeof link.line === 'number' ? link.line : null;
  attributes.hasSymbol = hasSymbol;
  if (hasSymbol) {
    attributes.symbol = link.symbol ?? null;
  }

  if (typeof link.candidateCount === 'number' && Number.isFinite(link.candidateCount)) {
    attributes.candidateCount = link.candidateCount;
  }
  if (link.formOwner && typeof link.formOwner === 'object' && !Array.isArray(link.formOwner)) {
    attributes.hasFormOwner = true;
    attributes.formOwnerFile = link.formOwner.file ?? null;
    attributes.formOwnerLine =
      typeof link.formOwner.line === 'number' ? link.formOwner.line : null;
  }
  if (link.binding && typeof link.binding === 'object' && !Array.isArray(link.binding)) {
    attributes.hasBinding = true;
    attributes.bindingFile = link.binding.file ?? null;
    attributes.bindingLine = typeof link.binding.line === 'number' ? link.binding.line : null;
    attributes.bindingSymbol = link.binding.symbol ?? null;
  }
  if (typeof link.scriptSource === 'string') {
    attributes.scriptSource = link.scriptSource;
  }
  if (typeof link.method === 'string') {
    attributes.method = link.method;
  }
  if (typeof link.route === 'string') {
    attributes.route = link.route;
  }
  if (typeof link.op === 'string') {
    attributes.op = link.op;
  }
  if (Object.prototype.hasOwnProperty.call(link, 'entity') && link.entity !== undefined) {
    attributes.entity = link.entity;
  }
  if (Object.prototype.hasOwnProperty.call(link, 'context') && link.context !== undefined) {
    attributes.context = link.context;
  }
  if (Object.prototype.hasOwnProperty.call(link, 'schema') && link.schema !== undefined) {
    attributes.hasLinkSchema = true;
    attributes.linkSchema = link.schema;
  }
  if (typeof link.targetKind === 'string') {
    attributes.targetKind = link.targetKind;
  }
  if (typeof link.segment === 'string' && link.segment.trim().length > 0) {
    attributes.legacySegment = link.segment.trim();
  }
  if (typeof link.role === 'string' && link.role.trim().length > 0) {
    attributes.role = link.role.trim();
  }

  if (nodeKind === 'TABLE' && !isStoredProcedureLink(link) && link.confidence > 0) {
    const { schema, table } = parseTableSchemaAndName(link.symbol);
    if (schema && table) {
      attributes.schema = schema;
      attributes.table = table;
    }
  }
}

function populateStructuredEvidenceFacts(evFacts, link) {
  const reasons = Array.isArray(link?.reasons) ? link.reasons : [];
  evFacts.reasonCount = reasons.length;
  for (let rIdx = 0; rIdx < reasons.length; rIdx++) {
    evFacts[`reason_${rIdx}`] = reasons[rIdx];
  }
}

function selectEdgeKind(fromLink, toLink, toNodeKind) {
  if (toNodeKind === 'UNRESOLVED_EFFECT' || toLink.kind === 'UNRESOLVED') {
    return 'BLOCKS_PROOF';
  }
  switch (toLink.kind) {
    case 'HANDLER':
      return 'BINDS_HANDLER';
    case 'ACTION':
      return toNodeKind === 'LOCAL_EFFECT' ? 'HAS_LOCAL_EFFECT' : 'CALLS';
    case 'ENDPOINT':
      return 'HTTP_DISPATCH';
    case 'WEB_ACTION':
    case 'API_ACTION':
      if (fromLink?.kind === 'REFIT' || fromLink?.kind === 'HTTP_CLIENT') {
        return 'HANDLES_REQUEST';
      }
      return 'ROUTE_TO_ACTION';
    case 'REFIT':
      return 'REFIT_DISPATCH';
    case 'HTTP_CLIENT':
      return 'USES_CLIENT';
    case 'VIEW_COMPONENT':
      return 'INVOKES_COMPONENT';
    case 'TAG_HELPER':
      return 'RENDERS';
    case 'DBSET':
      return 'QUERIES_DBSET';
    case 'ENTITY_CONFIG':
      return 'MAPS_ENTITY';
    case 'TABLE':
      if (isStoredProcedureLink(toLink)) {
        return 'CALLS_PROCEDURE';
      }
      if (Array.isArray(toLink.reasons) && toLink.reasons.includes('STATIC_SQL_SINGLE_TABLE')) {
        return 'EXECUTES_SQL';
      }
      return 'MAPS_TABLE';
    case 'EXTERNAL_SERVICE':
      return 'EXTERNAL_BOUNDARY';
    default:
      return 'CALLS';
  }
}

/**
 * Determines the parent link index in `links[0..i-1]` for `links[i]`.
 * Consecutive links (`i - 1 -> i`) are used along a linear path, while
 * branches (`VIEW_COMPONENT`, multiple `TABLE`s, multiple `REPOSITORY`s,
 * multiple `ENDPOINT`s, multiple `HANDLER`s, `BASE_TYPE` additions)
 * attach to their logical parent node in the trace.
 */
function findParentLinkIndex(links, i) {
  if (i <= 0) return -1;
  const cur = links[i];
  const prev = links[i - 1];

  const findLastIndexWhere = (predicate, beforeIdx = i - 1) => {
    for (let j = beforeIdx; j >= 0; j--) {
      if (predicate(links[j], j)) {
        return j;
      }
    }
    return -1;
  };

  // 1. BASE_TYPE additions appended at the end of finishMapped()
  if (cur.role === 'BASE_TYPE') {
    const matchIdx = findLastIndexWhere((l) => l.role !== 'BASE_TYPE' && l.kind === cur.kind);
    return matchIdx >= 0 ? matchIdx : 0;
  }

  // 2. If previous link was a BASE_TYPE addition, skip back to non-BASE_TYPE
  if (prev.role === 'BASE_TYPE') {
    const nonBaseIdx = findLastIndexWhere((l) => l.role !== 'BASE_TYPE');
    if (nonBaseIdx >= 0) {
      return nonBaseIdx;
    }
  }

  // 3. VIEW_COMPONENT / TAG_HELPER right after UI (or another UI-level component/helper)
  if (cur.kind === 'VIEW_COMPONENT' || cur.kind === 'TAG_HELPER') {
    if (prev.kind === 'UI') {
      return i - 1;
    }
    if (
      (prev.kind === 'VIEW_COMPONENT' || prev.kind === 'TAG_HELPER') &&
      !links.slice(0, i).some((l) => l.kind === 'WEB_ACTION' || l.kind === 'API_ACTION')
    ) {
      const uiIdx = findLastIndexWhere((l) => l.kind === 'UI');
      return uiIdx >= 0 ? uiIdx : 0;
    }
    // Action-rendered VIEW_COMPONENT branch (appendViewRender in confidence-map.js)
    const webActionIdx = findLastIndexWhere(
      (l) => l.kind === 'WEB_ACTION' || l.kind === 'API_ACTION'
    );
    if (webActionIdx >= 0) {
      return webActionIdx;
    }
    return 0;
  }

  // 4. Frontend link (HANDLER, ACTION, FORM, ENDPOINT) following a UI-level VIEW_COMPONENT / TAG_HELPER
  if (
    (cur.kind === 'HANDLER' ||
      cur.kind === 'ACTION' ||
      cur.kind === 'FORM' ||
      cur.kind === 'ENDPOINT') &&
    (prev.kind === 'VIEW_COMPONENT' || prev.kind === 'TAG_HELPER') &&
    !links.slice(0, i).some((l) => l.kind === 'WEB_ACTION' || l.kind === 'API_ACTION')
  ) {
    const uiIdx = findLastIndexWhere((l) => l.kind === 'UI');
    return uiIdx >= 0 ? uiIdx : 0;
  }

  // 5. Multiple HANDLERs on the same UI element
  if (cur.kind === 'HANDLER' && prev.kind !== 'UI') {
    const uiIdx = findLastIndexWhere((l) => l.kind === 'UI');
    return uiIdx >= 0 ? uiIdx : 0;
  }

  // 6. Multiple client-side ACTIONs in the same HANDLER
  if (cur.kind === 'ACTION' && prev.kind === 'ACTION') {
    const handlerIdx = findLastIndexWhere((l) => l.kind === 'HANDLER' || l.kind === 'UI');
    return handlerIdx >= 0 ? handlerIdx : 0;
  }

  // 7. After a terminal leaf (TABLE, EXTERNAL_SERVICE, UNRESOLVED), attach sibling branch to its caller
  if (
    prev.kind === 'TABLE' ||
    prev.kind === 'EXTERNAL_SERVICE' ||
    prev.kind === 'UNRESOLVED'
  ) {
    if (cur.kind === 'TABLE') {
      const dataParentIdx = findLastIndexWhere((l) =>
        ['ENTITY_CONFIG', 'DBSET', 'REPOSITORY', 'SERVICE', 'API_ACTION', 'WEB_ACTION'].includes(
          l.kind
        )
      );
      return dataParentIdx >= 0 ? dataParentIdx : i - 1;
    }
    if (cur.kind === 'ENTITY_CONFIG') {
      const dbsetIdx = findLastIndexWhere((l) =>
        ['DBSET', 'REPOSITORY', 'SERVICE', 'API_ACTION', 'WEB_ACTION'].includes(l.kind)
      );
      return dbsetIdx >= 0 ? dbsetIdx : i - 1;
    }
    if (cur.kind === 'DBSET') {
      const repoIdx = findLastIndexWhere((l) =>
        ['REPOSITORY', 'SERVICE', 'API_ACTION', 'WEB_ACTION'].includes(l.kind)
      );
      return repoIdx >= 0 ? repoIdx : i - 1;
    }
    if (cur.kind === 'REPOSITORY') {
      const svcIdx = findLastIndexWhere((l) =>
        ['SERVICE', 'API_ACTION', 'WEB_ACTION', 'VIEW_COMPONENT'].includes(l.kind)
      );
      return svcIdx >= 0 ? svcIdx : i - 1;
    }
    if (cur.kind === 'SERVICE') {
      const callerIdx = findLastIndexWhere((l) =>
        ['SERVICE', 'API_ACTION', 'WEB_ACTION', 'VIEW_COMPONENT'].includes(l.kind)
      );
      return callerIdx >= 0 ? callerIdx : i - 1;
    }
    if (cur.kind === 'REFIT' || cur.kind === 'HTTP_CLIENT') {
      const callerIdx = findLastIndexWhere((l) =>
        ['SERVICE', 'WEB_ACTION', 'API_ACTION', 'VIEW_COMPONENT'].includes(l.kind)
      );
      return callerIdx >= 0 ? callerIdx : i - 1;
    }
    if (cur.kind === 'ENDPOINT') {
      const frontIdx = findLastIndexWhere((l) =>
        ['ACTION', 'FORM', 'HANDLER', 'UI'].includes(l.kind)
      );
      return frontIdx >= 0 ? frontIdx : 0;
    }
    if (cur.kind === 'UNRESOLVED') {
      const nonLeafIdx = findLastIndexWhere(
        (l) => !['TABLE', 'EXTERNAL_SERVICE', 'UNRESOLVED'].includes(l.kind)
      );
      return nonLeafIdx >= 0 ? nonLeafIdx : 0;
    }
  }

  return i - 1;
}

function determineLeafTerminalKind(node, link, legacyCase) {
  if (!node || !link) return null;
  if (node.kind === 'UNRESOLVED_EFFECT' || link.kind === 'UNRESOLVED') {
    return null;
  }
  if (typeof link.confidence !== 'number' || link.confidence <= 0) {
    return null;
  }
  const reasons = Array.isArray(link.reasons) ? link.reasons : [];
  const hasHardUnresolvedReason = reasons.some((r) => UNRESOLVED_REASON_PATTERN.test(r));
  if (hasHardUnresolvedReason && link.confidence < 0.7) {
    return null;
  }

  if (node.kind === 'TABLE') {
    if (isStoredProcedureLink(link)) {
      return 'STORED_PROCEDURE_BOUNDARY';
    }
    const { schema, table } = parseTableSchemaAndName(link.symbol);
    if (schema && table) {
      return 'TABLE';
    }
    return null;
  }

  if (node.kind === 'EXTERNAL_SERVICE') {
    if (reasons.includes('API_IN_WORKSPACE_ROUTE_UNRESOLVED')) {
      return null;
    }
    return 'VERIFIED_EXTERNAL';
  }

  if (node.kind === 'LOCAL_EFFECT') {
    return 'LOCAL_UI_EFFECT';
  }

  if (node.location !== null && !reasons.includes('DLL_METADATA')) {
    return 'PURE_RETURN';
  }

  return null;
}

function validateLegacyCaseInput(legacyCase) {
  if (legacyCase === null || typeof legacyCase !== 'object' || Array.isArray(legacyCase)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'legacyCase must be a plain object.',
      'legacyCase'
    );
  }
  if (typeof legacyCase.id !== 'string' || legacyCase.id.trim().length === 0) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'legacyCase.id must be a non-empty string.',
      'legacyCase.id'
    );
  }
  if (!Array.isArray(legacyCase.links) || legacyCase.links.length === 0) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'legacyCase.links must be a non-empty array.',
      'legacyCase.links'
    );
  }
  for (const numField of ['coreConfidence', 'dataConfidence', 'chainConfidence']) {
    const val = legacyCase[numField];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        `legacyCase.${numField} must be a finite number in [0, 1].`,
        `legacyCase.${numField}`
      );
    }
  }
  if (typeof legacyCase.dataApplicable !== 'boolean') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'legacyCase.dataApplicable must be a boolean.',
      'legacyCase.dataApplicable'
    );
  }
  if (typeof legacyCase.reviewRequired !== 'boolean') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
      'legacyCase.reviewRequired must be a boolean.',
      'legacyCase.reviewRequired'
    );
  }
}

/**
 * Converts a legacy `trace.conf-map/1` case output into a deterministic array of `GraphFact`s.
 *
 * @param {object|string} snapshot - AnalysisSnapshot or snapshotHash
 * @param {object} legacyCase - Legacy mapper output case (`ConfMapV1Case`)
 * @returns {readonly object[]} Frozen array of validated `GraphFact` records
 */
export function legacyCaseToFacts(snapshot, legacyCase, options = {}) {
  const snapshotCtx = normalizeSnapshotContext(snapshot);
  validateLegacyCaseInput(legacyCase);

  const snapHash = snapshotCtx.snapshotHash;
  const safeCaseId = sanitizeToken(legacyCase.id, 'case');
  const links = legacyCase.links;

  // Use a consistent project scope across the interaction graph so edge/witness scopes
  // and dependency chains remain compatible across multi-project mapped calls,
  // while preserving each link's exact source project in `attributes.legacyProjectId`.
  const primaryProjectId = resolveProjectIdForFile(
    links.find((l) => typeof l?.file === 'string')?.file ?? null,
    snapshotCtx
  );
  const sharedScope = Object.freeze({ projectId: primaryProjectId });

  const facts = [];
  const nodesByIndex = [];
  const evidencesByIndex = [];
  const outgoingCountByNodeId = new Map();

  const topKeys = Object.keys(legacyCase).filter((k) => legacyCase[k] !== undefined);
  const hasExplicitBranches =
    Array.isArray(legacyCase.branches) && legacyCase.branches.length > 0;

  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    const linkPath = `legacyCase.links[${i}]`;
    if (link === null || typeof link !== 'object' || Array.isArray(link)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'Each link in legacyCase.links must be a plain object.',
        linkPath
      );
    }
    if (
      typeof link.confidence !== 'number' ||
      !Number.isFinite(link.confidence) ||
      link.confidence < 0 ||
      link.confidence > 1
    ) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'link.confidence must be a finite number in [0, 1].',
        `${linkPath}.confidence`
      );
    }
    if (
      !Array.isArray(link.reasons) ||
      link.reasons.some((r) => typeof r !== 'string' || r.trim().length === 0)
    ) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID,
        'link.reasons must be an array of non-empty strings.',
        `${linkPath}.reasons`
      );
    }

    const nodeKind = mapLegacyLinkKindToNodeKind(link, legacyCase, i, links);
    const linkProjectId = resolveProjectIdForFile(link.file, snapshotCtx);
    const location = tryBuildSourceLocation(link.file, link.line, snapshotCtx);
    const canonicalIdentity = buildCanonicalIdentity(
      nodeKind,
      link,
      primaryProjectId,
      safeCaseId,
      `link${i}`
    );

    const attributes = {
      legacyLinkIndex: i,
      legacyLinkKind: link.kind,
      legacyProjectId: linkProjectId
    };
    populateStructuredLinkAttributes(attributes, link, nodeKind);

    if (i === 0) {
      attributes.caseId = legacyCase.id;
      attributes.evidenceClass =
        typeof legacyCase.evidenceClass === 'string'
          ? legacyCase.evidenceClass
          : 'STATIC_ESTIMATE';
      attributes.endpoint =
        typeof legacyCase.endpoint === 'string' ? legacyCase.endpoint : null;
      attributes.hasEndpoint = topKeys.includes('endpoint');
      attributes.caseFieldCount = topKeys.length;
      topKeys.forEach((key, index) => { attributes[`caseField_${index}`] = key; });
    }

    const nodeId = computeNodeId({
      snapshotHash: snapHash,
      projectId: primaryProjectId,
      kind: nodeKind,
      canonicalIdentity,
      location
    });

    const node = {
      id: nodeId,
      kind: nodeKind,
      projectId: primaryProjectId,
      canonicalIdentity,
      location,
      attributes
    };

    nodesByIndex.push(node);
    outgoingCountByNodeId.set(nodeId, 0);

    const nodeFact = {
      type: 'NODE',
      snapshotHash: snapHash,
      node
    };
    validateGraphFact(nodeFact, `facts[node:${i}]`);
    facts.push(nodeFact);
  }

  // Determine parent index for each link i >= 1
  const parentIndexByLink = new Array(links.length).fill(-1);
  for (let i = 1; i < links.length; i++) {
    parentIndexByLink[i] = findParentLinkIndex(links, i);
  }

  // Build LEGACY_MAPPER Evidence for each link i
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    const node = nodesByIndex[i];
    const reasonCodes =
      link.reasons.length > 0 ? [...link.reasons] : ['LEGACY_REASON_UNSPECIFIED'];
    const legacyCap = link.confidence;
    const dependencies = [];

    const evFacts = {
      legacyCap,
      legacyPrecision: 'SOURCE',
      legacyLinkIndex: i,
      legacyLinkKind: link.kind
    };
    populateStructuredEvidenceFacts(evFacts, link);

    const evId = computeEvidenceId({
      snapshotHash: snapHash,
      kind: 'LEGACY_MAPPER',
      providerId: LEGACY_MAPPER_PROVIDER_ID,
      ruleIds: ['LEGACY_MAPPER'],
      subjectId: node.id,
      location: node.location,
      scope: sharedScope,
      facts: evFacts,
      dependencies,
      modelVersion: LEGACY_MAPPER_MODEL_VERSION,
      reasonCodes
    });

    // Note: `reasonCodes` on the emitted Evidence fact preserves `link.reasons`
    // in its exact original order ("reasonCodes = eski reasons AYNEN ve SIRASIYLA").
    const evidence = {
      id: evId,
      kind: 'LEGACY_MAPPER',
      providerId: LEGACY_MAPPER_PROVIDER_ID,
      ruleIds: ['LEGACY_MAPPER'],
      subjectId: node.id,
      location: node.location,
      snapshotHash: snapHash,
      scope: sharedScope,
      facts: evFacts,
      dependencies,
      modelVersion: LEGACY_MAPPER_MODEL_VERSION,
      reasonCodes: Object.freeze([...reasonCodes])
    };

    evidencesByIndex.push(evidence);

    const evFact = {
      type: 'EVIDENCE',
      snapshotHash: snapHash,
      evidence
    };
    validateGraphFact(evFact, `facts[evidence:${i}]`);
    facts.push(evFact);
  }

  // Build Edges between parent and child links
  for (let i = 1; i < links.length; i++) {
    const parentIdx = parentIndexByLink[i];
    const fromNode = nodesByIndex[parentIdx];
    const toNode = nodesByIndex[i];
    const fromLink = links[parentIdx];
    const toLink = links[i];
    const toEvidence = evidencesByIndex[i];

    const edgeKind = selectEdgeKind(fromLink, toLink, toNode.kind);
    const edgeStatus =
      edgeKind === 'BLOCKS_PROOF' || toLink.confidence === 0 ? 'BLOCKED' : 'SUPPORTED';
    const edgeReasonCodes =
      toLink.reasons.length > 0 ? [...toLink.reasons] : ['LEGACY_EDGE'];

    const edgeId = computeEdgeId({
      snapshotHash: snapHash,
      from: fromNode.id,
      to: toNode.id,
      kind: edgeKind,
      location: toNode.location,
      scope: sharedScope,
      status: edgeStatus,
      evidence: [toEvidence.id],
      contradictions: [],
      obligations: [],
      reasonCodes: edgeReasonCodes
    });

    const edge = {
      id: edgeId,
      from: fromNode.id,
      to: toNode.id,
      kind: edgeKind,
      location: toNode.location,
      evidence: [toEvidence.id],
      contradictions: [],
      status: edgeStatus,
      scope: sharedScope,
      obligations: [],
      reasonCodes: Object.freeze([...edgeReasonCodes])
    };

    outgoingCountByNodeId.set(fromNode.id, (outgoingCountByNodeId.get(fromNode.id) ?? 0) + 1);

    const edgeFact = {
      type: 'EDGE',
      snapshotHash: snapHash,
      edge
    };
    validateGraphFact(edgeFact, `facts[edge:${i}]`);
    facts.push(edgeFact);
  }

  // Support explicit `legacyCase.branches` if provided (each branch attached as a separate branch)
  const branchLeafNodes = [];
  if (hasExplicitBranches) {
    const defaultBranchAnchorIdx = (() => {
      for (let i = links.length - 1; i >= 0; i--) {
        if (links[i].kind === 'WEB_ACTION' || links[i].kind === 'API_ACTION') {
          return i;
        }
      }
      return 0;
    })();

    for (let bIdx = 0; bIdx < legacyCase.branches.length; bIdx++) {
      const rawBranch = legacyCase.branches[bIdx];
      const isArrayBranch = Array.isArray(rawBranch);
      const branchLinks = isArrayBranch
        ? rawBranch
        : Array.isArray(rawBranch?.links)
          ? rawBranch.links
          : [];
      if (branchLinks.length === 0) continue;

      const anchorIdx =
        typeof rawBranch?.fromIndex === 'number' &&
        rawBranch.fromIndex >= 0 &&
        rawBranch.fromIndex < nodesByIndex.length
          ? rawBranch.fromIndex
          : defaultBranchAnchorIdx;

      let prevBranchNode = nodesByIndex[anchorIdx];
      let prevBranchLink = links[anchorIdx];

      for (let j = 0; j < branchLinks.length; j++) {
        const bLink = branchLinks[j];
        const bNodeKind = mapLegacyLinkKindToNodeKind(
          bLink,
          legacyCase,
          j,
          branchLinks
        );
        const bLocation = tryBuildSourceLocation(bLink.file, bLink.line, snapshotCtx);
        const bIdentity = buildCanonicalIdentity(
          bNodeKind,
          bLink,
          primaryProjectId,
          safeCaseId,
          `branch${bIdx}_step${j}`
        );
        const bAttrs = {
          legacyBranchIndex: bIdx,
          legacyBranchStepIndex: j,
          legacyBranchFromIndex: anchorIdx,
          legacyLinkKind: bLink.kind
        };
        if (isArrayBranch) {
          bAttrs.legacyBranchArrayOnly = true;
        }
        populateStructuredLinkAttributes(bAttrs, bLink, bNodeKind);

        const bNodeId = computeNodeId({
          snapshotHash: snapHash,
          projectId: primaryProjectId,
          kind: bNodeKind,
          canonicalIdentity: bIdentity,
          location: bLocation
        });
        const bNode = {
          id: bNodeId,
          kind: bNodeKind,
          projectId: primaryProjectId,
          canonicalIdentity: bIdentity,
          location: bLocation,
          attributes: bAttrs
        };
        outgoingCountByNodeId.set(bNodeId, 0);
        const bNodeFact = { type: 'NODE', snapshotHash: snapHash, node: bNode };
        validateGraphFact(bNodeFact, `facts[branch:${bIdx}:${j}:node]`);
        facts.push(bNodeFact);

        const bReasonCodes =
          Array.isArray(bLink.reasons) && bLink.reasons.length > 0
            ? [...bLink.reasons]
            : ['LEGACY_BRANCH_REASON'];
        const bEvFacts = {
          legacyCap: bLink.confidence ?? 0,
          legacyPrecision: 'SOURCE',
          legacyBranchIndex: bIdx,
          legacyBranchStepIndex: j,
          legacyLinkKind: bLink.kind
        };
        populateStructuredEvidenceFacts(bEvFacts, bLink);

        const bEvId = computeEvidenceId({
          snapshotHash: snapHash,
          kind: 'LEGACY_MAPPER',
          providerId: LEGACY_MAPPER_PROVIDER_ID,
          ruleIds: ['LEGACY_MAPPER'],
          subjectId: bNode.id,
          location: bLocation,
          scope: sharedScope,
          facts: bEvFacts,
          dependencies: [],
          modelVersion: LEGACY_MAPPER_MODEL_VERSION,
          reasonCodes: bReasonCodes
        });
        const bEvidence = {
          id: bEvId,
          kind: 'LEGACY_MAPPER',
          providerId: LEGACY_MAPPER_PROVIDER_ID,
          ruleIds: ['LEGACY_MAPPER'],
          subjectId: bNode.id,
          location: bLocation,
          snapshotHash: snapHash,
          scope: sharedScope,
          facts: bEvFacts,
          dependencies: [],
          modelVersion: LEGACY_MAPPER_MODEL_VERSION,
          reasonCodes: Object.freeze([...bReasonCodes])
        };
        const bEvFact = { type: 'EVIDENCE', snapshotHash: snapHash, evidence: bEvidence };
        validateGraphFact(bEvFact, `facts[branch:${bIdx}:${j}:evidence]`);
        facts.push(bEvFact);

        const bEdgeKind = selectEdgeKind(prevBranchLink, bLink, bNodeKind);
        const bEdgeStatus =
          bEdgeKind === 'BLOCKS_PROOF' || (bLink.confidence ?? 0) === 0
            ? 'BLOCKED'
            : 'SUPPORTED';
        const bEdgeId = computeEdgeId({
          snapshotHash: snapHash,
          from: prevBranchNode.id,
          to: bNode.id,
          kind: bEdgeKind,
          location: bLocation,
          scope: sharedScope,
          status: bEdgeStatus,
          evidence: [bEvId],
          contradictions: [],
          obligations: [],
          reasonCodes: bReasonCodes
        });
        const bEdge = {
          id: bEdgeId,
          from: prevBranchNode.id,
          to: bNode.id,
          kind: bEdgeKind,
          location: bLocation,
          evidence: [bEvId],
          contradictions: [],
          status: bEdgeStatus,
          scope: sharedScope,
          obligations: [],
          reasonCodes: Object.freeze([...bReasonCodes])
        };
        outgoingCountByNodeId.set(
          prevBranchNode.id,
          (outgoingCountByNodeId.get(prevBranchNode.id) ?? 0) + 1
        );
        const bEdgeFact = { type: 'EDGE', snapshotHash: snapHash, edge: bEdge };
        validateGraphFact(bEdgeFact, `facts[branch:${bIdx}:${j}:edge]`);
        facts.push(bEdgeFact);

        prevBranchNode = bNode;
        prevBranchLink = bLink;
        if (j === branchLinks.length - 1) {
          branchLeafNodes.push({ node: bNode, link: bLink, evidence: bEvidence });
        }
      }
    }
  }

  // Emit TERMINAL facts for leaf nodes (nodes with 0 outgoing edges when links.length > 1)
  if (links.length > 1) {
    for (let i = 1; i < links.length; i++) {
      const node = nodesByIndex[i];
      if ((outgoingCountByNodeId.get(node.id) ?? 0) > 0) {
        continue;
      }
      const link = links[i];
      const ev = evidencesByIndex[i];
      const terminalKind = determineLeafTerminalKind(node, link, legacyCase);
      if (terminalKind) {
        const termFact = {
          type: 'TERMINAL',
          snapshotHash: snapHash,
          nodeId: node.id,
          kind: terminalKind,
          proofIds: [ev.id]
        };
        validateGraphFact(termFact, `facts[terminal:${i}]`);
        facts.push(termFact);
      }
    }
  }

  for (let k = 0; k < branchLeafNodes.length; k++) {
    const { node, link, evidence } = branchLeafNodes[k];
    if ((outgoingCountByNodeId.get(node.id) ?? 0) > 0) continue;
    const terminalKind = determineLeafTerminalKind(node, link, legacyCase);
    if (terminalKind) {
      const termFact = {
        type: 'TERMINAL',
        snapshotHash: snapHash,
        nodeId: node.id,
        kind: terminalKind,
        proofIds: [evidence.id]
      };
      validateGraphFact(termFact, `facts[branchTerminal:${k}]`);
      facts.push(termFact);
    }
  }

  const uiFacts = options.nativeUijs ? replaceLegacyUijsFacts(snapshot, facts, options.uijsAnalysis) : facts;
  const transportFacts = options.nativeHttp ? replaceLegacyHttpFacts(snapshot, uiFacts, options.httpAnalysis) : uiFacts;
  const diFacts = options.nativeDi ? replaceLegacyDiFacts(snapshot, transportFacts, options.diAnalysis) : transportFacts;
  const dataFacts = options.nativeData ? replaceLegacyDataFacts(snapshot, diFacts, options.dataAnalysis) : diFacts;
  return options.nativeRender ? replaceLegacyRenderFacts(snapshot, dataFacts, options.renderAnalysis) : Object.freeze(dataFacts);
}

export class LegacyFactAdapter {
  toFacts(snapshot, legacyCase, options) {
    return legacyCaseToFacts(snapshot, legacyCase, options);
  }

  legacyCaseToFacts(snapshot, legacyCase, options) {
    return legacyCaseToFacts(snapshot, legacyCase, options);
  }

  static toFacts(snapshot, legacyCase, options) {
    return legacyCaseToFacts(snapshot, legacyCase, options);
  }

  static legacyCaseToFacts(snapshot, legacyCase, options) {
    return legacyCaseToFacts(snapshot, legacyCase, options);
  }
}
