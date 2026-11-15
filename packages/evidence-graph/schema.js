import {
  EVIDENCE_GRAPH_ERROR_CODES,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';

export const NODE_KINDS = Object.freeze([
  'UI_ELEMENT',
  'JS_HANDLER',
  'LOCAL_EFFECT',
  'SYMBOL',
  'METHOD',
  'HTTP_REQUEST',
  'ROUTE',
  'ACTION',
  'VIEW',
  'LAYOUT',
  'PARTIAL',
  'VIEW_COMPONENT',
  'TAG_HELPER',
  'DI_REGISTRATION',
  'DI_CONTRACT',
  'DI_IMPLEMENTATION',
  'HTTP_CLIENT',
  'REFIT_METHOD',
  'EF_CONTEXT',
  'DBSET',
  'ENTITY_CONFIG',
  'ENTITY',
  'TABLE',
  'STORED_PROCEDURE',
  'EXTERNAL_SERVICE',
  'TERMINAL',
  'UNRESOLVED_EFFECT'
]);

export const EDGE_KINDS = Object.freeze([
  'BINDS_HANDLER',
  'CALLS',
  'HTTP_DISPATCH',
  'MATCHES_ROUTE',
  'ROUTE_TO_ACTION',
  'RENDERS',
  'INVOKES_COMPONENT',
  'INCLUDES_PARTIAL',
  'USES_LAYOUT',
  'DI_REGISTERS',
  'DI_RESOLVES',
  'ACTIVATES',
  'USES_CLIENT',
  'REFIT_DISPATCH',
  'HANDLES_REQUEST',
  'QUERIES_DBSET',
  'MAPS_ENTITY',
  'MAPS_TABLE',
  'EXECUTES_SQL',
  'CALLS_PROCEDURE',
  'EXTERNAL_BOUNDARY',
  'RETURNS',
  'HAS_LOCAL_EFFECT',
  'MAY_AFFECT',
  'BLOCKS_PROOF'
]);

export const PROOF_STATUSES = Object.freeze([
  'PROVEN_STATIC',
  'INCOMPLETE',
  'CONTRADICTED',
  'OBSERVED_ONLY'
]);

export const EDGE_STATUSES = Object.freeze([
  'CANDIDATE',
  'SUPPORTED',
  'AMBIGUOUS',
  'BLOCKED',
  'REJECTED'
]);

export const COMPLETIONS = Object.freeze([
  'COMPLETE',
  'INCOMPLETE',
  'NOT_APPLICABLE'
]);

export const EVIDENCE_KINDS = Object.freeze([
  'ROSLYN_SYMBOL',
  'ROSLYN_OPERATION',
  'SOURCE_TARGET_IDENTITY',
  'SYNTAX_UNIQUE',
  'PACKAGE_RECIPE',
  'KNOWN_API_MODEL',
  'CONVENTION',
  'METADATA',
  'SOURCE_FLOW',
  'ROUTE_REGISTRATION',
  'DI_HISTORY',
  'ACTIVATION_PROOF',
  'RAZOR_RENDER_PROOF',
  'STATIC_SQL_GRAMMAR',
  'EF_MODEL_EFFECT',
  'CLOSED_WORLD',
  'EXPLICIT_TERMINAL',
  'EXCLUSIVITY_PROOF',
  'RUNTIME_OBSERVATION',
  'LEGACY_MAPPER'
]);

export const EXCLUSIVITY_GUARD_KINDS = Object.freeze([
  'PARAMETER',
  'LITERAL_SWITCH',
  'FEATURE_FLAG_CONST',
  'ROUTE_DISTINCT'
]);

export const CONTRADICTION_KINDS = Object.freeze([
  'HARD_CONFLICT',
  'UNKNOWN_EFFECT',
  'MISSING_DEPENDENCY',
  'AMBIGUOUS_TARGET',
  'UNREACHABLE',
  'UNCOVERED_BRANCH'
]);

export const CONTRADICTION_IMPACTS = Object.freeze([
  'VETO',
  'CAP_065',
  'CAP_045'
]);

export const TERMINAL_KINDS = Object.freeze([
  'TABLE',
  'VERIFIED_EXTERNAL',
  'LOCAL_UI_EFFECT',
  'PURE_RETURN',
  'STORED_PROCEDURE_BOUNDARY'
]);

export const GRAPH_FACT_TYPES = Object.freeze([
  'NODE',
  'EDGE',
  'EVIDENCE',
  'CONTRADICTION',
  'OBLIGATION',
  'TERMINAL'
]);

export const NodeKind = NODE_KINDS;
export const EdgeKind = EDGE_KINDS;
export const ProofStatus = PROOF_STATUSES;
export const EdgeStatus = EDGE_STATUSES;
export const Completion = COMPLETIONS;
export const EvidenceKind = EVIDENCE_KINDS;
export const ExclusivityGuardKind = EXCLUSIVITY_GUARD_KINDS;
export const ContradictionKind = CONTRADICTION_KINDS;
export const ContradictionImpact = CONTRADICTION_IMPACTS;
export const TerminalKind = TERMINAL_KINDS;
export const GraphFactType = GRAPH_FACT_TYPES;

export const EVIDENCE_GRAPH_ENUMS = Object.freeze({
  NodeKind: NODE_KINDS,
  EdgeKind: EDGE_KINDS,
  ProofStatus: PROOF_STATUSES,
  EdgeStatus: EDGE_STATUSES,
  Completion: COMPLETIONS,
  EvidenceKind: EVIDENCE_KINDS,
  ExclusivityGuardKind: EXCLUSIVITY_GUARD_KINDS,
  ContradictionKind: CONTRADICTION_KINDS,
  ContradictionImpact: CONTRADICTION_IMPACTS,
  TerminalKind: TERMINAL_KINDS,
  GraphFactType: GRAPH_FACT_TYPES
});

const NODE_KIND_SET = new Set(NODE_KINDS);
const EDGE_KIND_SET = new Set(EDGE_KINDS);
const PROOF_STATUS_SET = new Set(PROOF_STATUSES);
const EDGE_STATUS_SET = new Set(EDGE_STATUSES);
const COMPLETION_SET = new Set(COMPLETIONS);
const EVIDENCE_KIND_SET = new Set(EVIDENCE_KINDS);
const EXCLUSIVITY_GUARD_KIND_SET = new Set(EXCLUSIVITY_GUARD_KINDS);
const CONTRADICTION_KIND_SET = new Set(CONTRADICTION_KINDS);
const CONTRADICTION_IMPACT_SET = new Set(CONTRADICTION_IMPACTS);
const TERMINAL_KIND_SET = new Set(TERMINAL_KINDS);
const GRAPH_FACT_TYPE_SET = new Set(GRAPH_FACT_TYPES);

export const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/u;

export const FORBIDDEN_PROVIDER_AUTHORITY_KEYS = Object.freeze([
  'score',
  'confidence',
  'priority',
  'proofStatus',
  'coreConfidence',
  'dataConfidence',
  'chainConfidence',
  'PROVEN_STATIC',
  'generatedAt'
]);

const FORBIDDEN_PROVIDER_KEY_SET = new Set(
  FORBIDDEN_PROVIDER_AUTHORITY_KEYS.map((k) => k.toLowerCase())
);

function schemaFail(message, fieldPath) {
  failEvidenceGraph(EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID, message, fieldPath);
}

function assertPlainObject(value, fieldPath) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    schemaFail('Expected a plain object.', fieldPath);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    schemaFail('Expected a plain object prototype.', fieldPath);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    schemaFail('Symbol properties are forbidden.', fieldPath);
  }
}

function assertClosedKeys(obj, requiredKeys, optionalKeys, fieldPath) {
  assertPlainObject(obj, fieldPath);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of Object.keys(obj)) {
    const keyPath = fieldPath ? `${fieldPath}.${key}` : key;
    if (FORBIDDEN_PROVIDER_KEY_SET.has(key.toLowerCase()) && !allowed.has(key)) {
      schemaFail(`Forbidden provider authority field "${key}" is not allowed.`, keyPath);
    }
    if (!allowed.has(key)) {
      schemaFail(`Unknown field "${key}" is not allowed.`, keyPath);
    }
    if (obj[key] === undefined) {
      schemaFail(`Field "${key}" cannot be undefined.`, keyPath);
    }
  }
  for (const reqKey of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, reqKey)) {
      const reqPath = fieldPath ? `${fieldPath}.${reqKey}` : reqKey;
      schemaFail(`Missing required field "${reqKey}".`, reqPath);
    }
  }
}

function assertNonEmptyTrimmedString(value, fieldPath) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    schemaFail('Expected a non-empty trimmed string.', fieldPath);
  }
  if (/[\x00-\x1f\x7f]/u.test(value)) {
    schemaFail('Control characters are forbidden in string fields.', fieldPath);
  }
  return value;
}

export function validateSha256Hex(value, fieldPath = 'id') {
  if (typeof value !== 'string' || !SHA256_HEX_PATTERN.test(value)) {
    schemaFail('Expected a 64-character lowercase hexadecimal SHA-256 digest.', fieldPath);
  }
  return value;
}

export function validateRepoRelativePosixPath(value, fieldPath = 'file') {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    schemaFail('Repository-relative POSIX path must be a non-empty trimmed string.', fieldPath);
  }
  if (/[\x00-\x1f\x7f]/u.test(value)) {
    schemaFail('Control characters are forbidden in file paths.', fieldPath);
  }
  if (value.includes('\\')) {
    schemaFail('Backslashes are forbidden; path must use POSIX forward slashes.', fieldPath);
  }
  if (value.startsWith('/')) {
    schemaFail('Absolute POSIX or UNC paths starting with "/" are forbidden.', fieldPath);
  }
  if (/^[a-zA-Z]:/u.test(value) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(value)) {
    schemaFail('Drive-letter or URI-prefixed paths are forbidden.', fieldPath);
  }
  const segments = value.split('/');
  for (const segment of segments) {
    if (segment.length === 0) {
      schemaFail('Empty path segments ("//", leading or trailing "/") are forbidden.', fieldPath);
    }
    if (segment === '.' || segment === '..') {
      schemaFail('Relative path traversal segments ("." or "..") are forbidden.', fieldPath);
    }
    if (segment.includes(':')) {
      schemaFail('Colon characters in path segments are forbidden.', fieldPath);
    }
  }
  return value;
}

const BARE_SYMBOL_PATTERN = /^[\p{L}\p{N}_$]+(?:<[^<>]+>)?(?:\([^()]*\))?$/u;
const QUALIFIER_SEPARATOR_PATTERN = /(?:->|::|[.:/#@|])/u;

export function validateCanonicalIdentity(value, kind = null, fieldPath = 'canonicalIdentity') {
  assertNonEmptyTrimmedString(value, fieldPath);
  if (kind !== null && kind !== undefined) {
    validateNodeKind(kind, `${fieldPath}.kind`);
  }
  if (value === 'PROVEN_STATIC') {
    schemaFail('Forbidden value "PROVEN_STATIC" in canonicalIdentity.', fieldPath);
  }
  if (BARE_SYMBOL_PATTERN.test(value)) {
    schemaFail(
      'Short symbol name alone is forbidden as canonicalIdentity; full qualified identity is required.',
      fieldPath
    );
  }
  const hasHttpRouteStructure = /^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|ANY)\s+\/\S*/u.test(value);
  if (!hasHttpRouteStructure && !QUALIFIER_SEPARATOR_PATTERN.test(value)) {
    schemaFail(
      'canonicalIdentity must contain a qualifying namespace, container, route, or path separator.',
      fieldPath
    );
  }
  if (/^(?:\.|::|\/|:|#|\||@|->)|(?:\.|::|\/|:|#|\||@|->)$/u.test(value)) {
    schemaFail('canonicalIdentity cannot start or end with a bare separator.', fieldPath);
  }
  const parts = value
    .split(/(?:->|::|[.:/#@|\s]+)/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length < 2) {
    schemaFail('canonicalIdentity must contain at least two qualified segments.', fieldPath);
  }
  return value;
}

function validateEnumValue(value, allowedSet, enumName, fieldPath) {
  if (typeof value !== 'string' || !allowedSet.has(value)) {
    schemaFail(`Invalid ${enumName} enum value "${String(value)}".`, fieldPath);
  }
  return value;
}

export function validateNodeKind(value, fieldPath = 'nodeKind') {
  return validateEnumValue(value, NODE_KIND_SET, 'NodeKind', fieldPath);
}

export function validateEdgeKind(value, fieldPath = 'edgeKind') {
  return validateEnumValue(value, EDGE_KIND_SET, 'EdgeKind', fieldPath);
}

export function validateProofStatus(value, fieldPath = 'proofStatus') {
  return validateEnumValue(value, PROOF_STATUS_SET, 'ProofStatus', fieldPath);
}

export function validateEdgeStatus(value, fieldPath = 'edgeStatus') {
  return validateEnumValue(value, EDGE_STATUS_SET, 'EdgeStatus', fieldPath);
}

export function validateCompletion(value, fieldPath = 'completion') {
  return validateEnumValue(value, COMPLETION_SET, 'Completion', fieldPath);
}

export function validateEvidenceKind(value, fieldPath = 'evidenceKind') {
  return validateEnumValue(value, EVIDENCE_KIND_SET, 'EvidenceKind', fieldPath);
}

export function validateExclusivityGuardKind(value, fieldPath = 'guardKind') {
  return validateEnumValue(
    value,
    EXCLUSIVITY_GUARD_KIND_SET,
    'ExclusivityGuardKind',
    fieldPath
  );
}

export function validateContradictionKind(value, fieldPath = 'contradictionKind') {
  return validateEnumValue(value, CONTRADICTION_KIND_SET, 'ContradictionKind', fieldPath);
}

export function validateContradictionImpact(value, fieldPath = 'contradictionImpact') {
  return validateEnumValue(value, CONTRADICTION_IMPACT_SET, 'ContradictionImpact', fieldPath);
}

export function validateTerminalKind(value, fieldPath = 'terminalKind') {
  return validateEnumValue(value, TERMINAL_KIND_SET, 'TerminalKind', fieldPath);
}

export function validateGraphFactType(value, fieldPath = 'type') {
  return validateEnumValue(value, GRAPH_FACT_TYPE_SET, 'GraphFactType', fieldPath);
}

const SOURCE_LOCATION_REQUIRED = Object.freeze(['file', 'line', 'column', 'sourceSha256']);
const SOURCE_LOCATION_OPTIONAL = Object.freeze(['utf16Start', 'utf16Length']);

export function validateSourceLocation(value, fieldPath = 'sourceLocation') {
  assertClosedKeys(value, SOURCE_LOCATION_REQUIRED, SOURCE_LOCATION_OPTIONAL, fieldPath);
  validateRepoRelativePosixPath(value.file, `${fieldPath}.file`);

  if (!Number.isSafeInteger(value.line) || value.line < 1) {
    schemaFail('line must be a 1-based positive safe integer.', `${fieldPath}.line`);
  }
  if (!Number.isSafeInteger(value.column) || value.column < 1) {
    schemaFail('column must be a 1-based positive safe integer.', `${fieldPath}.column`);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'utf16Start')) {
    if (!Number.isSafeInteger(value.utf16Start) || value.utf16Start < 0) {
      schemaFail('utf16Start must be a non-negative safe integer.', `${fieldPath}.utf16Start`);
    }
  }
  if (Object.prototype.hasOwnProperty.call(value, 'utf16Length')) {
    if (!Number.isSafeInteger(value.utf16Length) || value.utf16Length < 0) {
      schemaFail('utf16Length must be a non-negative safe integer.', `${fieldPath}.utf16Length`);
    }
  }
  validateSha256Hex(value.sourceSha256, `${fieldPath}.sourceSha256`);
  return value;
}

function validateNullableSourceLocation(value, fieldPath) {
  if (value === null) {
    return null;
  }
  return validateSourceLocation(value, fieldPath);
}

function validatePrimitiveRecord(record, fieldPath) {
  assertPlainObject(record, fieldPath);
  for (const key of Object.keys(record)) {
    const keyPath = `${fieldPath}.${key}`;
    if (key.length === 0 || key.trim() !== key) {
      schemaFail('Record key must be a non-empty trimmed string.', keyPath);
    }
    if (FORBIDDEN_PROVIDER_KEY_SET.has(key.toLowerCase())) {
      schemaFail(`Forbidden provider authority key "${key}" in record.`, keyPath);
    }
    const val = record[key];
    if (val === null || typeof val === 'boolean') {
      continue;
    }
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        schemaFail('Record number value must be finite.', keyPath);
      }
      continue;
    }
    if (typeof val === 'string') {
      if (/[\x00-\x1f\x7f]/u.test(val)) {
        schemaFail('Control characters are forbidden in record string values.', keyPath);
      }
      if (val === 'PROVEN_STATIC') {
        schemaFail('Forbidden value "PROVEN_STATIC" in provider record.', keyPath);
      }
      continue;
    }
    schemaFail(
      'Record values must be string, finite number, boolean, or null.',
      keyPath
    );
  }
  return record;
}

function validateStringArray(value, fieldPath, itemValidator = assertNonEmptyTrimmedString) {
  if (!Array.isArray(value)) {
    schemaFail('Expected an array.', fieldPath);
  }
  for (let i = 0; i < value.length; i++) {
    itemValidator(value[i], `${fieldPath}[${i}]`);
  }
  return value;
}

function validateReasonCodeItem(value, fieldPath) {
  assertNonEmptyTrimmedString(value, fieldPath);
  if (value === 'PROVEN_STATIC') {
    schemaFail('Forbidden status "PROVEN_STATIC" in reasonCodes.', fieldPath);
  }
  return value;
}

const NODE_REQUIRED = Object.freeze([
  'id',
  'kind',
  'projectId',
  'canonicalIdentity',
  'location',
  'attributes'
]);

export function validateNode(value, fieldPath = 'node') {
  assertClosedKeys(value, NODE_REQUIRED, [], fieldPath);
  validateSha256Hex(value.id, `${fieldPath}.id`);
  validateNodeKind(value.kind, `${fieldPath}.kind`);
  assertNonEmptyTrimmedString(value.projectId, `${fieldPath}.projectId`);
  validateCanonicalIdentity(value.canonicalIdentity, value.kind, `${fieldPath}.canonicalIdentity`);
  validateNullableSourceLocation(value.location, `${fieldPath}.location`);
  validatePrimitiveRecord(value.attributes, `${fieldPath}.attributes`);
  return value;
}

const SCOPE_REQUIRED = Object.freeze(['projectId']);
const SCOPE_OPTIONAL = Object.freeze([
  'compositionRootId',
  'contractId',
  'serviceKey',
  'consumerSymbolId',
  'requestVerb',
  'routeId',
  'methodId',
  'viewId',
  'renderBranchId',
  'dbContextId',
  'connectionId',
  'operationId'
]);

export function validateScope(value, fieldPath = 'scope') {
  assertClosedKeys(value, SCOPE_REQUIRED, SCOPE_OPTIONAL, fieldPath);
  assertNonEmptyTrimmedString(value.projectId, `${fieldPath}.projectId`);
  for (const key of SCOPE_OPTIONAL) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      continue;
    }
    const keyPath = `${fieldPath}.${key}`;
    if (key === 'serviceKey' && value[key] === null) {
      continue;
    }
    assertNonEmptyTrimmedString(value[key], keyPath);
  }
  return value;
}

const EVIDENCE_REQUIRED = Object.freeze([
  'id',
  'kind',
  'providerId',
  'ruleIds',
  'subjectId',
  'location',
  'snapshotHash',
  'scope',
  'facts',
  'dependencies',
  'reasonCodes'
]);
const EVIDENCE_OPTIONAL = Object.freeze(['modelVersion']);

const TWO_DECIMAL_CAP_PATTERN = /^(?:0(?:\.\d{1,2})?|1(?:\.0{1,2})?)$/u;

export function validateTwoDecimalCap(value, fieldPath = 'cap') {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    value < 0 ||
    value > 1 ||
    !TWO_DECIMAL_CAP_PATTERN.test(String(value))
  ) {
    schemaFail('Cap must be a finite number in [0, 1] with at most two decimal places.', fieldPath);
  }
  return value;
}

export function validateLegacyCap(value, fieldPath = 'evidence.facts.legacyCap', { lossless = false } = {}) {
  // Preserve the original strict API; K6 source caps explicitly opt into
  // lossless transport. Policy caps still use validateTwoDecimalCap.
  if (!lossless) return validateTwoDecimalCap(value, fieldPath);
  if (typeof value !== 'number' || !Number.isFinite(value) || Object.is(value, -0) || value < 0 || value > 1) {
    schemaFail('Lossless legacy cap must be a finite number in [0, 1].', fieldPath);
  }
  return value;
}

export function validateEvidence(value, fieldPath = 'evidence') {
  assertClosedKeys(value, EVIDENCE_REQUIRED, EVIDENCE_OPTIONAL, fieldPath);
  validateSha256Hex(value.id, `${fieldPath}.id`);
  validateEvidenceKind(value.kind, `${fieldPath}.kind`);
  assertNonEmptyTrimmedString(value.providerId, `${fieldPath}.providerId`);
  validateStringArray(value.ruleIds, `${fieldPath}.ruleIds`, assertNonEmptyTrimmedString);
  validateSha256Hex(value.subjectId, `${fieldPath}.subjectId`);
  validateNullableSourceLocation(value.location, `${fieldPath}.location`);
  validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
  validateScope(value.scope, `${fieldPath}.scope`);
  validatePrimitiveRecord(value.facts, `${fieldPath}.facts`);
  if (value.kind === 'LEGACY_MAPPER') {
    if (!Object.prototype.hasOwnProperty.call(value.facts, 'legacyCap')) {
      schemaFail(
        'LEGACY_MAPPER evidence requires facts.legacyCap in [0, 1].',
        `${fieldPath}.facts.legacyCap`
      );
    }
    if (Object.hasOwn(value.facts, 'legacyPrecision') && value.facts.legacyPrecision !== 'SOURCE') {
      schemaFail('Unknown legacy cap precision mode.', `${fieldPath}.facts.legacyPrecision`);
    }
    validateLegacyCap(value.facts.legacyCap, `${fieldPath}.facts.legacyCap`,
      { lossless: value.facts.legacyPrecision === 'SOURCE' });
  } else if (Object.prototype.hasOwnProperty.call(value.facts, 'legacyCap')) {
    schemaFail(
      'facts.legacyCap is only allowed on LEGACY_MAPPER evidence.',
      `${fieldPath}.facts.legacyCap`
    );
  }
  if (value.kind === 'EXCLUSIVITY_PROOF') {
    if (!Object.prototype.hasOwnProperty.call(value.facts, 'groupId')) {
      schemaFail(
        'EXCLUSIVITY_PROOF evidence requires facts.groupId.',
        `${fieldPath}.facts.groupId`
      );
    }
    assertNonEmptyTrimmedString(value.facts.groupId, `${fieldPath}.facts.groupId`);
    if (!Object.prototype.hasOwnProperty.call(value.facts, 'guardKind')) {
      schemaFail(
        'EXCLUSIVITY_PROOF evidence requires facts.guardKind.',
        `${fieldPath}.facts.guardKind`
      );
    }
    validateExclusivityGuardKind(value.facts.guardKind, `${fieldPath}.facts.guardKind`);
    if (!Object.prototype.hasOwnProperty.call(value.facts, 'chosenEdgeId')) {
      schemaFail(
        'EXCLUSIVITY_PROOF evidence requires facts.chosenEdgeId.',
        `${fieldPath}.facts.chosenEdgeId`
      );
    }
    validateSha256Hex(value.facts.chosenEdgeId, `${fieldPath}.facts.chosenEdgeId`);
  } else if (Object.prototype.hasOwnProperty.call(value.facts, 'guardKind')) {
    validateExclusivityGuardKind(value.facts.guardKind, `${fieldPath}.facts.guardKind`);
  }
  validateStringArray(value.dependencies, `${fieldPath}.dependencies`, validateSha256Hex);
  if (Object.prototype.hasOwnProperty.call(value, 'modelVersion')) {
    assertNonEmptyTrimmedString(value.modelVersion, `${fieldPath}.modelVersion`);
  }
  validateStringArray(value.reasonCodes, `${fieldPath}.reasonCodes`, validateReasonCodeItem);
  if (value.location === null && value.kind === 'METADATA' && value.reasonCodes.length === 0) {
    schemaFail(
      'DLL-only METADATA evidence with location=null requires at least one explicit reasonCode.',
      `${fieldPath}.reasonCodes`
    );
  }
  return value;
}

const CONTRADICTION_REQUIRED = Object.freeze([
  'id',
  'kind',
  'scope',
  'witnessIds',
  'location',
  'reasonCode',
  'impact'
]);

export function validateContradiction(value, fieldPath = 'contradiction') {
  assertClosedKeys(value, CONTRADICTION_REQUIRED, [], fieldPath);
  validateSha256Hex(value.id, `${fieldPath}.id`);
  validateContradictionKind(value.kind, `${fieldPath}.kind`);
  validateScope(value.scope, `${fieldPath}.scope`);
  validateStringArray(value.witnessIds, `${fieldPath}.witnessIds`, validateSha256Hex);
  validateNullableSourceLocation(value.location, `${fieldPath}.location`);
  validateReasonCodeItem(value.reasonCode, `${fieldPath}.reasonCode`);
  validateContradictionImpact(value.impact, `${fieldPath}.impact`);
  return value;
}

const EDGE_REQUIRED = Object.freeze([
  'id',
  'from',
  'to',
  'kind',
  'location',
  'evidence',
  'contradictions',
  'status',
  'scope',
  'obligations',
  'reasonCodes'
]);

export function validateEdge(value, fieldPath = 'edge') {
  assertClosedKeys(value, EDGE_REQUIRED, [], fieldPath);
  validateSha256Hex(value.id, `${fieldPath}.id`);
  validateSha256Hex(value.from, `${fieldPath}.from`);
  validateSha256Hex(value.to, `${fieldPath}.to`);
  validateEdgeKind(value.kind, `${fieldPath}.kind`);
  validateNullableSourceLocation(value.location, `${fieldPath}.location`);
  validateStringArray(value.evidence, `${fieldPath}.evidence`, validateSha256Hex);
  validateStringArray(value.contradictions, `${fieldPath}.contradictions`, validateSha256Hex);
  validateEdgeStatus(value.status, `${fieldPath}.status`);
  validateScope(value.scope, `${fieldPath}.scope`);
  validateStringArray(value.obligations, `${fieldPath}.obligations`, validateReasonCodeItem);
  validateStringArray(value.reasonCodes, `${fieldPath}.reasonCodes`, validateReasonCodeItem);
  return value;
}

const TRACE_CLAIM_REQUIRED = Object.freeze([
  'interactionId',
  'rootNodeId',
  'requiredEffectIds',
  'chosenEdgeIds',
  'terminalIds',
  'proofStatus',
  'completeness',
  'coreConfidence',
  'dataConfidence',
  'dataApplicable',
  'chainConfidence',
  'reviewRequired'
]);

function validateConfidenceNumber(value, fieldPath) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    schemaFail('Confidence value must be a finite number in [0, 1].', fieldPath);
  }
  return value;
}

export function validateTraceClaim(value, fieldPath = 'traceClaim') {
  assertClosedKeys(value, TRACE_CLAIM_REQUIRED, [], fieldPath);
  assertNonEmptyTrimmedString(value.interactionId, `${fieldPath}.interactionId`);
  validateSha256Hex(value.rootNodeId, `${fieldPath}.rootNodeId`);
  validateStringArray(value.requiredEffectIds, `${fieldPath}.requiredEffectIds`, validateSha256Hex);
  validateStringArray(value.chosenEdgeIds, `${fieldPath}.chosenEdgeIds`, validateSha256Hex);
  validateStringArray(value.terminalIds, `${fieldPath}.terminalIds`, validateSha256Hex);
  validateProofStatus(value.proofStatus, `${fieldPath}.proofStatus`);
  validateCompletion(value.completeness, `${fieldPath}.completeness`);
  validateConfidenceNumber(value.coreConfidence, `${fieldPath}.coreConfidence`);
  validateConfidenceNumber(value.dataConfidence, `${fieldPath}.dataConfidence`);
  if (typeof value.dataApplicable !== 'boolean') {
    schemaFail('dataApplicable must be a boolean.', `${fieldPath}.dataApplicable`);
  }
  validateConfidenceNumber(value.chainConfidence, `${fieldPath}.chainConfidence`);
  if (typeof value.reviewRequired !== 'boolean') {
    schemaFail('reviewRequired must be a boolean.', `${fieldPath}.reviewRequired`);
  }
  return value;
}

const INTERACTION_REQUIRED = Object.freeze(['id', 'page', 'selector', 'interaction']);

export function validateInteraction(value, fieldPath = 'interaction') {
  assertClosedKeys(value, INTERACTION_REQUIRED, [], fieldPath);
  assertNonEmptyTrimmedString(value.id, `${fieldPath}.id`);
  validateRepoRelativePosixPath(value.page, `${fieldPath}.page`);
  assertNonEmptyTrimmedString(value.selector, `${fieldPath}.selector`);
  assertNonEmptyTrimmedString(value.interaction, `${fieldPath}.interaction`);
  return value;
}

const ANALYSIS_SNAPSHOT_REQUIRED = Object.freeze([
  'snapshotHash',
  'repoRoot',
  'files',
  'projectIds',
  'catalogVersion'
]);

export function validateAnalysisSnapshot(value, fieldPath = 'analysisSnapshot') {
  assertClosedKeys(value, ANALYSIS_SNAPSHOT_REQUIRED, [], fieldPath);
  validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
  assertNonEmptyTrimmedString(value.repoRoot, `${fieldPath}.repoRoot`);
  if (!(value.files instanceof Map)) {
    schemaFail('files must be a Map<string, { sha256, bytes }>.', `${fieldPath}.files`);
  }
  for (const [filePath, entry] of value.files.entries()) {
    validateRepoRelativePosixPath(filePath, `${fieldPath}.files[${filePath}]`);
    assertClosedKeys(entry, ['sha256', 'bytes'], [], `${fieldPath}.files.${filePath}`);
    validateSha256Hex(entry.sha256, `${fieldPath}.files.${filePath}.sha256`);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
      schemaFail('bytes must be a non-negative safe integer.', `${fieldPath}.files.${filePath}.bytes`);
    }
  }
  validateStringArray(value.projectIds, `${fieldPath}.projectIds`, assertNonEmptyTrimmedString);
  assertNonEmptyTrimmedString(value.catalogVersion, `${fieldPath}.catalogVersion`);
  return value;
}

export function validateGraphFact(value, fieldPath = 'graphFact') {
  assertPlainObject(value, fieldPath);
  if (!Object.prototype.hasOwnProperty.call(value, 'type')) {
    schemaFail('Missing required field "type".', `${fieldPath}.type`);
  }
  validateGraphFactType(value.type, `${fieldPath}.type`);

  switch (value.type) {
    case 'NODE': {
      assertClosedKeys(value, ['type', 'snapshotHash', 'node'], [], fieldPath);
      validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
      validateNode(value.node, `${fieldPath}.node`);
      return value;
    }
    case 'EDGE': {
      assertClosedKeys(value, ['type', 'snapshotHash', 'edge'], [], fieldPath);
      validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
      validateEdge(value.edge, `${fieldPath}.edge`);
      return value;
    }
    case 'EVIDENCE': {
      assertClosedKeys(value, ['type', 'snapshotHash', 'evidence'], [], fieldPath);
      validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
      validateEvidence(value.evidence, `${fieldPath}.evidence`);
      if (value.snapshotHash !== value.evidence.snapshotHash) {
        schemaFail(
          'GraphFact.snapshotHash does not match evidence.snapshotHash.',
          `${fieldPath}.snapshotHash`
        );
      }
      return value;
    }
    case 'CONTRADICTION': {
      assertClosedKeys(value, ['type', 'snapshotHash', 'contradiction'], [], fieldPath);
      validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
      validateContradiction(value.contradiction, `${fieldPath}.contradiction`);
      return value;
    }
    case 'OBLIGATION': {
      assertClosedKeys(
        value,
        ['type', 'snapshotHash', 'subjectId', 'code', 'scope'],
        ['location'],
        fieldPath
      );
      validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
      if (Object.prototype.hasOwnProperty.call(value, 'location')) {
        validateNullableSourceLocation(value.location, `${fieldPath}.location`);
      }
      validateSha256Hex(value.subjectId, `${fieldPath}.subjectId`);
      validateReasonCodeItem(value.code, `${fieldPath}.code`);
      validateScope(value.scope, `${fieldPath}.scope`);
      return value;
    }
    case 'TERMINAL': {
      assertClosedKeys(
        value,
        ['type', 'snapshotHash', 'nodeId', 'kind', 'proofIds'],
        ['location'],
        fieldPath
      );
      validateSha256Hex(value.snapshotHash, `${fieldPath}.snapshotHash`);
      if (Object.prototype.hasOwnProperty.call(value, 'location')) {
        validateNullableSourceLocation(value.location, `${fieldPath}.location`);
      }
      validateSha256Hex(value.nodeId, `${fieldPath}.nodeId`);
      validateTerminalKind(value.kind, `${fieldPath}.kind`);
      validateStringArray(value.proofIds, `${fieldPath}.proofIds`, validateSha256Hex);
      return value;
    }
    default:
      schemaFail(`Unsupported GraphFact type "${String(value.type)}".`, `${fieldPath}.type`);
  }
}

export const SCHEMA_VALIDATORS = Object.freeze({
  SourceLocation: validateSourceLocation,
  Node: validateNode,
  NodeKind: validateNodeKind,
  EdgeKind: validateEdgeKind,
  EdgeStatus: validateEdgeStatus,
  ProofStatus: validateProofStatus,
  Completion: validateCompletion,
  EvidenceKind: validateEvidenceKind,
  ExclusivityGuardKind: validateExclusivityGuardKind,
  ContradictionKind: validateContradictionKind,
  ContradictionImpact: validateContradictionImpact,
  Scope: validateScope,
  Evidence: validateEvidence,
  Contradiction: validateContradiction,
  Edge: validateEdge,
  TerminalKind: validateTerminalKind,
  TraceClaim: validateTraceClaim,
  GraphFact: validateGraphFact,
  Interaction: validateInteraction,
  AnalysisSnapshot: validateAnalysisSnapshot
});

export function validateSchemaType(typeName, value, fieldPath = typeName) {
  if (typeof typeName !== 'string' || !Object.prototype.hasOwnProperty.call(SCHEMA_VALIDATORS, typeName)) {
    schemaFail(`Unknown schema type "${String(typeName)}".`, 'typeName');
  }
  return SCHEMA_VALIDATORS[typeName](value, fieldPath);
}

export function canonicalizeStringArray(items) {
  return Object.freeze(Array.from(new Set(items)).sort(compareCanonicalStrings));
}

export function canonicalizeRecord(record) {
  const keys = Object.keys(record).sort(compareCanonicalStrings);
  const out = {};
  for (const key of keys) {
    out[key] = record[key];
  }
  return Object.freeze(out);
}

export function canonicalizeSourceLocation(location) {
  if (location === null) return null;
  const out = {
    file: location.file,
    line: location.line,
    column: location.column,
    ...(Object.prototype.hasOwnProperty.call(location, 'utf16Start')
      ? { utf16Start: location.utf16Start }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(location, 'utf16Length')
      ? { utf16Length: location.utf16Length }
      : {}),
    sourceSha256: location.sourceSha256
  };
  return Object.freeze(out);
}

export function canonicalizeScope(scope) {
  const keys = Object.keys(scope).sort(compareCanonicalStrings);
  const out = {};
  for (const key of keys) {
    out[key] = scope[key];
  }
  return Object.freeze(out);
}
