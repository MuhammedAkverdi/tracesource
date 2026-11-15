import { createHash } from 'node:crypto';
import {
  LANGUAGE_NEUTRAL_IR_NODE_KINDS,
  LANGUAGE_NEUTRAL_IR_RELATION_KINDS,
  LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES,
  buildLanguageNeutralIR,
  createCanonicalNodeId,
  verifyLanguageNeutralIR
} from 'evidence-model';

export const LANGUAGE_ADAPTER_SDK_FORMAT_VERSION = '1.0.0';

export const LANGUAGE_ADAPTER_CAPABILITIES = Object.freeze([
  'SOURCE_UNITS',
  'SYMBOLS',
  'TYPES',
  'CALLABLES',
  'CALL_RELATIONS',
  'ROUTES',
  'DATA_ACCESS',
  'RUNTIME_CORRELATION'
]);

export const LANGUAGE_ADAPTER_ERROR_CODES = Object.freeze({
  INVALID: 'ERR_ADAPTER_INVALID',
  VERSION_UNSUPPORTED: 'ERR_ADAPTER_VERSION_UNSUPPORTED',
  DUPLICATE: 'ERR_ADAPTER_DUPLICATE',
  UNKNOWN: 'ERR_ADAPTER_UNKNOWN',
  AMBIGUOUS: 'ERR_ADAPTER_AMBIGUOUS',
  LANGUAGE_MISMATCH: 'ERR_ADAPTER_LANGUAGE_MISMATCH',
  CAPABILITY_VIOLATION: 'ERR_ADAPTER_CAPABILITY_VIOLATION',
  EVIDENCE_REQUIRED: 'ERR_ADAPTER_EVIDENCE_REQUIRED',
  GIT_MISMATCH: 'ERR_ADAPTER_GIT_MISMATCH',
  PATH_INVALID: 'ERR_ADAPTER_PATH_INVALID',
  SOURCE_HASH_MISMATCH: 'ERR_ADAPTER_SOURCE_HASH_MISMATCH',
  NONDETERMINISTIC: 'ERR_ADAPTER_NONDETERMINISTIC',
  CROSS_LANGUAGE_EDGE: 'ERR_ADAPTER_CROSS_LANGUAGE_EDGE',
  SECRET_DETECTED: 'ERR_ADAPTER_SECRET_DETECTED',
  DUPLICATE_CANDIDATE: 'ERR_ADAPTER_DUPLICATE_CANDIDATE',
  DANGLING_RELATION: 'ERR_ADAPTER_DANGLING_RELATION',
  HASH_MISMATCH: 'ERR_ADAPTER_HASH_MISMATCH',
  BYPASS_ATTEMPT: 'ERR_ADAPTER_BYPASS_ATTEMPT',
  VERIFIER_REQUIRED: 'ERR_ADAPTER_VERIFIER_REQUIRED',
  VERIFIER_DUPLICATE: 'ERR_ADAPTER_VERIFIER_DUPLICATE',
  VERIFIER_UNKNOWN: 'ERR_ADAPTER_VERIFIER_UNKNOWN',
  VERIFIER_MISMATCH: 'ERR_ADAPTER_VERIFIER_MISMATCH',
  VERIFIER_REJECTED: 'ERR_ADAPTER_VERIFIER_REJECTED',
  VERIFIER_NONDETERMINISTIC: 'ERR_ADAPTER_VERIFIER_NONDETERMINISTIC'
});

const SENSITIVE_KEYS = /authorization|cookies?|credentials?|password|passwd|secrets?|tokens?|api[_-]?key|private[_-]?key|client[_-]?secret|connection[_-]?string|database[_-]?url|db[_-]?password|source[_-]?body|request[_-]?body|response[_-]?body|environment/iu;
const SENSITIVE_VALUES = /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{12,}|ghp_[a-z0-9]{36}(?![a-z0-9])/iu;
const HOST_PATH_PATTERN = /(?:(?<![a-zA-Z0-9_])[a-zA-Z]:[\\/]|(?<![a-zA-Z0-9_.])[\\/](?:users|home)[\\/]|\\\\)/iu;

function sanitizeErrorMessage(message) {
  if (typeof message !== 'string') return '';
  if (SENSITIVE_VALUES.test(message) || HOST_PATH_PATTERN.test(message)) {
    return 'Adapter operation rejected due to invalid or sensitive content.';
  }
  return message;
}

export class LanguageAdapterError extends Error {
  constructor(code, message) {
    super(sanitizeErrorMessage(message));
    this.name = 'LanguageAdapterError';
    this.code = code;
  }
}

const HEX_40 = /^[a-f0-9]{40}$/u;
const HEX_64 = /^[a-f0-9]{64}$/u;
const ADAPTER_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u;
const LANGUAGE_ID = /^[a-z][a-z0-9_+-]*$/u;
const CANDIDATE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._:/#-]{0,255}$/u;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u;
const ALLOWED_RESULT_KEYS = new Set(['candidates', 'metadata']);
const ALLOWED_CANDIDATE_KEYS = new Set([
  'candidateKey', 'candidateType', 'languageId', 'nodeKind', 'relationKind', 'name',
  'canonicalSymbol', 'sourceAnchor', 'verificationState', 'evidence', 'from', 'to', 'metadata'
]);
const ALLOWED_VERIFIER_DECISION_KEYS = new Set(['verified', 'evidence']);
const ALLOWED_RESULT_ENVELOPE_KEYS = new Set([
  'sdkFormatVersion', 'descriptor', 'verifier', 'repository', 'git', 'candidates',
  'analysisMetadata', 'ir', 'resultSha256'
]);
const ALLOWED_NORMALIZED_CANDIDATE_KEYS = new Set([
  'candidateKey', 'candidateType', 'languageId', 'nodeKind', 'relationKind', 'name',
  'canonicalSymbol', 'sourceAnchor', 'assertedVerificationState', 'verificationState',
  'evidence', 'from', 'to', 'metadata', 'verificationReceipt'
]);
const CONTEXT_STATE = Symbol('TRACE_LANGUAGE_ADAPTER_CONTEXT_STATE');

const NODE_CAPABILITIES = Object.freeze({
  module: ['SOURCE_UNITS'],
  type: ['TYPES', 'SYMBOLS'],
  callable: ['CALLABLES'],
  member: ['SYMBOLS'],
  endpoint: ['ROUTES'],
  data_access: ['DATA_ACCESS'],
  data_entity: ['DATA_ACCESS'],
  data_table: ['DATA_ACCESS'],
  ui_element: ['SYMBOLS']
});

const RELATION_CAPABILITIES = Object.freeze({
  contains: ['SYMBOLS', 'SOURCE_UNITS'],
  declares: ['SYMBOLS'],
  calls: ['CALL_RELATIONS'],
  implements: ['TYPES'],
  extends: ['TYPES'],
  routes_to: ['ROUTES'],
  maps_to: ['DATA_ACCESS'],
  reads: ['DATA_ACCESS'],
  writes: ['DATA_ACCESS'],
  references: ['SYMBOLS', 'RUNTIME_CORRELATION']
});

function fail(code, message) {
  throw new LanguageAdapterError(code, message);
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

export function assertNoHostPaths(value) {
  const visit = (item) => {
    if (typeof item === 'string') {
      if (HOST_PATH_PATTERN.test(item)) {
        fail(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID, 'Host absolute or user path leaked into adapter output.');
      }
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        visit(key);
        visit(child);
      }
    }
  };
  visit(value);
}

function scanForSecrets(value) {
  if (typeof value === 'string') {
    if (SENSITIVE_VALUES.test(value)) fail(LANGUAGE_ADAPTER_ERROR_CODES.SECRET_DETECTED, 'Sensitive value forbidden in adapter output.');
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    scanForSecrets(key);
    if (SENSITIVE_KEYS.test(key) && child !== null && child !== '' && child !== 'OMITTED_SENSITIVE_VALUE') {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.SECRET_DETECTED, 'Sensitive field forbidden in adapter output.');
    }
    scanForSecrets(child);
  }
}

function canonicalData(value, fieldName, { requireObject = false } = {}) {
  if (requireObject && (!value || typeof value !== 'object' || Array.isArray(value))) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, `${fieldName} must be a plain object.`);
  }
  const visit = (item) => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (typeof item !== 'object' || (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null)) {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, `${fieldName} must contain canonical JSON data only.`);
    }
    for (const child of Object.values(item)) visit(child);
  };
  visit(value);
  scanForSecrets(value);
  if (fieldName !== 'configuration') {
    assertNoHostPaths(value);
  }
  return JSON.parse(canonicalJson(value));
}

function assertNoSourceBody(value, context) {
  const sourceBodies = [...(context[CONTEXT_STATE]?.sourceBodies || [])]
    .map((bytes) => bytes.toString('utf8'))
    .filter((body) => body.length >= 8);
  const visit = (item) => {
    if (typeof item === 'string' && sourceBodies.some((body) => item === body || item.includes(body))) {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.SECRET_DETECTED, 'Source body persistence is forbidden.');
    }
    if (Array.isArray(item)) for (const child of item) visit(child);
    else if (item && typeof item === 'object') for (const child of Object.values(item)) visit(child);
  };
  visit(value);
}

function safeRelativePath(file) {
  if (file === '.') return '.';
  if (typeof file !== 'string' || file.trim() === '' || /^file:/iu.test(file)) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID, 'Repository-relative source path required.');
  }
  const normalized = file.replace(/\\+/gu, '/');
  if (/^[a-z]:\//iu.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//')) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID, 'Absolute and UNC source paths are forbidden.');
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..' || segment === '' || segment === '.')) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID, 'Source path traversal is forbidden.');
  }
  return normalized;
}

function exactKeys(value, allowed, code = LANGUAGE_ADAPTER_ERROR_CODES.INVALID) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(code, 'Expected a contract object.');
  if (Object.keys(value).some((key) => !allowed.has(key))) fail(code, 'Unexpected contract field.');
}

export function validateLanguageAdapterDescriptor(descriptor) {
  const allowed = new Set(['sdkFormatVersion', 'adapterId', 'adapterVersion', 'languageId', 'capabilities', 'sourceExtensions', 'contractMetadata']);
  exactKeys(descriptor, allowed);
  if (descriptor.sdkFormatVersion !== LANGUAGE_ADAPTER_SDK_FORMAT_VERSION) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.VERSION_UNSUPPORTED, 'Unsupported language adapter SDK format version.');
  }
  if (!ADAPTER_ID.test(descriptor.adapterId || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed adapter identifier.');
  if (!SEMVER.test(descriptor.adapterVersion || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed adapter version.');
  if (!LANGUAGE_ID.test(descriptor.languageId || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed language identifier.');
  if (!Array.isArray(descriptor.capabilities) || new Set(descriptor.capabilities).size !== descriptor.capabilities.length) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Adapter capabilities must be a unique array.');
  }
  for (const capability of descriptor.capabilities) {
    if (!LANGUAGE_ADAPTER_CAPABILITIES.includes(capability)) fail(LANGUAGE_ADAPTER_ERROR_CODES.CAPABILITY_VIOLATION, 'Unknown adapter capability.');
  }
  const capabilities = [...descriptor.capabilities].sort((a, b) => a.localeCompare(b, 'en'));
  const extensions = descriptor.sourceExtensions ?? [];
  if (!Array.isArray(extensions) || new Set(extensions).size !== extensions.length || extensions.some((item) => !/^\.[a-z0-9]+$/u.test(item))) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed source extension declaration.');
  }
  const contractMetadata = descriptor.contractMetadata === undefined || descriptor.contractMetadata === null
    ? null
    : canonicalData(descriptor.contractMetadata, 'contractMetadata', { requireObject: true });
  return deepFreeze({
    sdkFormatVersion: descriptor.sdkFormatVersion,
    adapterId: descriptor.adapterId,
    adapterVersion: descriptor.adapterVersion,
    languageId: descriptor.languageId,
    capabilities,
    sourceExtensions: [...extensions].sort((a, b) => a.localeCompare(b, 'en')),
    contractMetadata
  });
}

export function validateLanguageVerifierDescriptor(descriptor) {
  const allowed = new Set([
    'sdkFormatVersion', 'verifierId', 'verifierVersion', 'languageId', 'capabilities',
    'nodeKinds', 'relationKinds', 'contractMetadata'
  ]);
  exactKeys(descriptor, allowed);
  if (descriptor.sdkFormatVersion !== LANGUAGE_ADAPTER_SDK_FORMAT_VERSION) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.VERSION_UNSUPPORTED, 'Unsupported language verifier SDK format version.');
  }
  if (!ADAPTER_ID.test(descriptor.verifierId || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed verifier identifier.');
  if (!SEMVER.test(descriptor.verifierVersion || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed verifier version.');
  if (!LANGUAGE_ID.test(descriptor.languageId || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Malformed verifier language identifier.');
  if (!Array.isArray(descriptor.capabilities) || new Set(descriptor.capabilities).size !== descriptor.capabilities.length) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Verifier capabilities must be a unique array.');
  }
  for (const capability of descriptor.capabilities) {
    if (!LANGUAGE_ADAPTER_CAPABILITIES.includes(capability)) fail(LANGUAGE_ADAPTER_ERROR_CODES.CAPABILITY_VIOLATION, 'Unknown verifier capability.');
  }
  const nodeKinds = descriptor.nodeKinds ?? [];
  const relationKinds = descriptor.relationKinds ?? [];
  if (!Array.isArray(nodeKinds) || new Set(nodeKinds).size !== nodeKinds.length
      || nodeKinds.some((kind) => !LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes(kind))) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Verifier node kinds must be a unique array of neutral node kinds.');
  }
  if (!Array.isArray(relationKinds) || new Set(relationKinds).size !== relationKinds.length
      || relationKinds.some((kind) => !LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes(kind))) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Verifier relation kinds must be a unique array of neutral relation kinds.');
  }
  for (const kind of nodeKinds) requireCapability({ capabilities: descriptor.capabilities }, NODE_CAPABILITIES[kind]);
  for (const kind of relationKinds) requireCapability({ capabilities: descriptor.capabilities }, RELATION_CAPABILITIES[kind]);
  const contractMetadata = descriptor.contractMetadata === undefined || descriptor.contractMetadata === null
    ? null
    : canonicalData(descriptor.contractMetadata, 'verifier contractMetadata', { requireObject: true });
  return deepFreeze({
    sdkFormatVersion: descriptor.sdkFormatVersion,
    verifierId: descriptor.verifierId,
    verifierVersion: descriptor.verifierVersion,
    languageId: descriptor.languageId,
    capabilities: [...descriptor.capabilities].sort((a, b) => a.localeCompare(b, 'en')),
    nodeKinds: [...nodeKinds].sort((a, b) => a.localeCompare(b, 'en')),
    relationKinds: [...relationKinds].sort((a, b) => a.localeCompare(b, 'en')),
    contractMetadata
  });
}

export function createLanguageAdapterRegistry(adapters = []) {
  const registered = new Map();
  const register = (adapter) => {
    if (!adapter || typeof adapter.analyze !== 'function') fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Adapter analyze function is required.');
    const descriptor = validateLanguageAdapterDescriptor(adapter.descriptor);
    if (registered.has(descriptor.adapterId)) fail(LANGUAGE_ADAPTER_ERROR_CODES.DUPLICATE, 'Duplicate adapter identifier.');
    registered.set(descriptor.adapterId, Object.freeze({ descriptor, analyze: adapter.analyze }));
    return descriptor;
  };
  for (const adapter of adapters) register(adapter);
  return Object.freeze({
    register,
    get(adapterId) { return registered.get(adapterId) || null; },
    list() { return [...registered.values()].map((item) => item.descriptor).sort((a, b) => a.adapterId.localeCompare(b.adapterId, 'en')); },
    findByLanguage(languageId) {
      const matches = [...registered.values()].filter((item) => item.descriptor.languageId === languageId);
      if (matches.length > 1) fail(LANGUAGE_ADAPTER_ERROR_CODES.AMBIGUOUS, 'Exact language selection is ambiguous; adapterId is required.');
      return matches[0] || null;
    }
  });
}

export function createLanguageVerifierRegistry(verifiers = []) {
  const registered = new Map();
  const register = (verifier) => {
    if (!verifier || typeof verifier.verifyClaim !== 'function') fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Verifier verifyClaim function is required.');
    const descriptor = validateLanguageVerifierDescriptor(verifier.descriptor);
    if (registered.has(descriptor.verifierId)) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_DUPLICATE, 'Duplicate verifier identifier.');
    registered.set(descriptor.verifierId, Object.freeze({ descriptor, verifyClaim: verifier.verifyClaim }));
    return descriptor;
  };
  for (const verifier of verifiers) register(verifier);
  return Object.freeze({
    register,
    get(verifierId) { return registered.get(verifierId) || null; },
    list() { return [...registered.values()].map((item) => item.descriptor).sort((a, b) => a.verifierId.localeCompare(b.verifierId, 'en')); },
    findByLanguage(languageId) {
      const matches = [...registered.values()].filter((item) => item.descriptor.languageId === languageId);
      if (matches.length > 1) fail(LANGUAGE_ADAPTER_ERROR_CODES.AMBIGUOUS, 'Exact verifier selection is ambiguous; verifierId is required.');
      return matches[0] || null;
    }
  });
}

function getDeclaredSourceFiles(context) {
  const cfg = context?.configuration;
  const files = cfg?.sourceFiles || cfg?.files;
  if (Array.isArray(files)) {
    return new Set(files.map((file) => safeRelativePath(file)));
  }
  return null;
}

export function createLanguageAnalysisContext({ repositoryRootIdentity = '.', git, configuration = {}, readSource }) {
  const root = safeRelativePath(repositoryRootIdentity);
  if (!git || !HEX_40.test(git.commitHash || '') || typeof git.isClean !== 'boolean') {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH, 'Exact Git identity is required.');
  }
  if (git.isClean !== true) fail(LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH, 'Dirty repositories cannot produce exact adapter evidence.');
  if (typeof readSource !== 'function') fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Read-only source reader is required.');
  const canonicalConfiguration = canonicalData(configuration, 'configuration', { requireObject: true });
  const state = { sourceBodies: new Set() };
  const context = {
    repositoryRootIdentity: root,
    git: deepFreeze({ commitHash: git.commitHash, isClean: true }),
    configuration: deepFreeze(canonicalConfiguration),
    async readSource(file) {
      const safeFile = safeRelativePath(file);
      let bytes;
      try {
        bytes = await readSource(safeFile);
      } catch (err) {
        if (err instanceof LanguageAdapterError) throw err;
        fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Source reader failed to read source file.');
      }
      if (!(typeof bytes === 'string' || Buffer.isBuffer(bytes) || bytes instanceof Uint8Array)) {
        fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Source reader returned unsupported data.');
      }
      const copy = Buffer.from(bytes);
      state.sourceBodies.add(copy);
      return Buffer.from(copy);
    }
  };
  Object.defineProperty(context, CONTEXT_STATE, { value: state, enumerable: false });
  return Object.freeze(context);
}

function requireCapability(descriptor, required) {
  if (!required.some((item) => descriptor.capabilities.includes(item))) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.CAPABILITY_VIOLATION, 'Candidate exceeds declared adapter capabilities.');
  }
}

function resolveVerifier(verifierRegistry, verifierId, adapterDescriptor) {
  if (verifierId === undefined || verifierId === null) return null;
  if (typeof verifierId !== 'string' || verifierId === '') fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_UNKNOWN, 'Exact verifier identifier is required.');
  const verifier = verifierRegistry?.get?.(verifierId);
  if (!verifier) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_UNKNOWN, 'Exact registered verifier not found.');
  if (verifier.descriptor.languageId !== adapterDescriptor.languageId) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_MISMATCH, 'Verifier language differs from adapter authority.');
  }
  return verifier;
}

function normalizeVerifierDecision(decision) {
  exactKeys(decision, ALLOWED_VERIFIER_DECISION_KEYS, LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED);
  if (typeof decision.verified !== 'boolean') fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED, 'Verifier decision must be boolean.');
  const evidence = decision.evidence === undefined || decision.evidence === null
    ? null
    : canonicalData(decision.evidence, 'verifier evidence', { requireObject: true });
  return { verified: decision.verified, evidence };
}

async function independentlyVerifyClaim({ verifier, adapterDescriptor, candidate, endpoints = null, context }) {
  if (!verifier) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REQUIRED, 'Independent semantic verifier required for CONFIRMED assertion.');
  if (verifier.descriptor.languageId !== candidate.languageId || verifier.descriptor.languageId !== adapterDescriptor.languageId) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_MISMATCH, 'Verifier language does not own this claim.');
  }
  const requiredCapabilities = candidate.candidateType === 'NODE'
    ? NODE_CAPABILITIES[candidate.nodeKind]
    : RELATION_CAPABILITIES[candidate.relationKind];
  requireCapability(verifier.descriptor, requiredCapabilities);
  const supportedKinds = candidate.candidateType === 'NODE' ? verifier.descriptor.nodeKinds : verifier.descriptor.relationKinds;
  const claimKind = candidate.candidateType === 'NODE' ? candidate.nodeKind : candidate.relationKind;
  if (!supportedKinds.includes(claimKind)) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED, 'Verifier does not establish this claim kind.');

  const claim = canonicalData({
    ...candidate,
    ...(endpoints ? { endpoints } : {})
  }, 'semantic verification claim', { requireObject: true });
  const request = deepFreeze({
    sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
    adapter: adapterDescriptor,
    verifier: verifier.descriptor,
    repository: { root: context.repositoryRootIdentity },
    git: context.git,
    claim
  });
  const first = normalizeVerifierDecision(await verifier.verifyClaim(request, context));
  const second = normalizeVerifierDecision(await verifier.verifyClaim(request, context));
  assertNoSourceBody(first, context);
  assertNoSourceBody(second, context);
  if (canonicalJson(first) !== canonicalJson(second)) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_NONDETERMINISTIC, 'Repeated semantic verifier decision is not byte-identical.');
  }
  if (!first.verified) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED, 'Independent semantic verifier did not establish the asserted claim.');
  if (first.evidence === null) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_REJECTED, 'Verified semantic claim requires deterministic verifier evidence.');

  const receiptPayload = {
    sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
    verifierId: verifier.descriptor.verifierId,
    verifierVersion: verifier.descriptor.verifierVersion,
    adapterId: adapterDescriptor.adapterId,
    adapterVersion: adapterDescriptor.adapterVersion,
    languageId: candidate.languageId,
    candidateKey: candidate.candidateKey,
    candidateType: candidate.candidateType,
    claimSha256: sha256(canonicalJson(claim)),
    evidenceSha256: sha256(canonicalJson(first.evidence)),
    evidence: first.evidence
  };
  return deepFreeze({ ...receiptPayload, receiptSha256: sha256(canonicalJson(receiptPayload)) });
}

function validateSourceAnchor(anchor, context) {
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Exact source anchor required.');
  const allowed = new Set(['file', 'line', 'column', 'sourceSha256', 'commitHash']);
  exactKeys(anchor, allowed, LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED);
  const file = safeRelativePath(anchor.file);
  const declaredFiles = getDeclaredSourceFiles(context);
  if (declaredFiles && !declaredFiles.has(file)) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID, 'Source file outside declared configuration files.');
  }
  if (!Number.isInteger(anchor.line) || anchor.line < 0 || !Number.isInteger(anchor.column) || anchor.column < 0) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Source coordinates must be non-negative integers.');
  }
  if (!HEX_64.test(anchor.sourceSha256 || '')) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Valid source SHA-256 required.');
  if (!HEX_40.test(anchor.commitHash || '') || anchor.commitHash !== context.git.commitHash) {
    fail(LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH, 'Candidate Git identity does not match analysis context.');
  }
  return { file, line: anchor.line, column: anchor.column, sourceSha256: anchor.sourceSha256, commitHash: anchor.commitHash };
}

async function verifySource(anchor, context) {
  const bytes = await context.readSource(anchor.file);
  if (sha256(bytes) !== anchor.sourceSha256) fail(LANGUAGE_ADAPTER_ERROR_CODES.SOURCE_HASH_MISMATCH, 'Source SHA-256 does not match repository content.');
}

function normalizeEvidence(evidence, sourceAnchor, context, confirmed, relation = false) {
  if (!Array.isArray(evidence)) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Evidence references must be an array.');
  const normalized = evidence.map((item) => {
    const allowed = new Set(['type', 'verificationState', 'sourceAnchor', 'proof']);
    exactKeys(item, allowed, LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED);
    if (!['SOURCE_FILE_SHA256', 'EXACT_RELATION'].includes(item.type)) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Unsupported evidence type.');
    if (relation ? item.type !== 'EXACT_RELATION' : item.type !== 'SOURCE_FILE_SHA256') {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Evidence type is invalid for candidate kind.');
    }
    if (!LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes(item.verificationState)) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Invalid evidence verification state.');
    const anchor = validateSourceAnchor(item.sourceAnchor, context);
    if (sourceAnchor && canonicalJson(anchor) !== canonicalJson(sourceAnchor)) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Evidence source does not match candidate source.');
    if (relation && (typeof item.proof !== 'string' || !/^[A-Z][A-Z0-9_]{2,63}$/u.test(item.proof))) {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'Deterministic relation proof type required.');
    }
    if (confirmed && item.verificationState !== 'CONFIRMED') fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'CONFIRMED candidate requires CONFIRMED evidence.');
    return { type: item.type, verificationState: item.verificationState, sourceAnchor: anchor, ...(relation ? { proof: item.proof } : {}) };
  });
  if (confirmed && normalized.length === 0) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'CONFIRMED candidate requires authoritative evidence.');
  return normalized.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b), 'en'));
}

async function normalizeCandidates(raw, descriptor, context, verifier) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Adapter analysis result must be an object.');
  if (Object.keys(raw).some((key) => !ALLOWED_RESULT_KEYS.has(key))) fail(LANGUAGE_ADAPTER_ERROR_CODES.BYPASS_ATTEMPT, 'Adapter attempted to bypass candidate normalization.');
  if (!Array.isArray(raw.candidates)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Adapter candidates must be an array.');
  scanForSecrets(raw);
  assertNoHostPaths(raw);
  const seen = new Set();
  const nodes = [];
  const relations = [];
  for (const candidate of raw.candidates) {
    exactKeys(candidate, ALLOWED_CANDIDATE_KEYS);
    if (!CANDIDATE_KEY.test(candidate.candidateKey || '') || seen.has(candidate.candidateKey)) {
      fail(seen.has(candidate.candidateKey) ? LANGUAGE_ADAPTER_ERROR_CODES.DUPLICATE_CANDIDATE : LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Candidate identity is invalid or duplicated.');
    }
    seen.add(candidate.candidateKey);
    if (candidate.languageId !== descriptor.languageId) fail(LANGUAGE_ADAPTER_ERROR_CODES.LANGUAGE_MISMATCH, 'Candidate language differs from adapter authority.');
    if (!LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes(candidate.verificationState)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Invalid candidate verification state.');
    if (candidate.candidateType === 'NODE') {
      if (candidate.relationKind !== undefined || candidate.from !== undefined || candidate.to !== undefined) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Node candidate contains relation fields.');
      nodes.push(candidate);
    } else {
      if (candidate.candidateType !== 'RELATION' || candidate.nodeKind !== undefined || candidate.name !== undefined || candidate.canonicalSymbol !== undefined || candidate.sourceAnchor !== undefined) {
        fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Relation candidate shape is invalid.');
      }
      relations.push(candidate);
    }
  }

  const normalizedCandidates = [];
  const nodeByKey = new Map();
  for (const candidate of nodes) {
    if (!LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes(candidate.nodeKind)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Invalid neutral node kind.');
    requireCapability(descriptor, NODE_CAPABILITIES[candidate.nodeKind]);
    if (typeof candidate.name !== 'string' || candidate.name.trim() === '') fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Node candidate name required.');
    const confirmed = candidate.verificationState === 'CONFIRMED';
    const sourceAnchor = candidate.sourceAnchor ? validateSourceAnchor(candidate.sourceAnchor, context) : null;
    if (confirmed && !sourceAnchor) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'CONFIRMED node requires an exact source anchor.');
    const evidence = normalizeEvidence(candidate.evidence ?? [], sourceAnchor, context, confirmed, false);
    for (const item of evidence) await verifySource(item.sourceAnchor, context);
    const assertion = {
      candidateKey: candidate.candidateKey,
      candidateType: 'NODE',
      languageId: descriptor.languageId,
      nodeKind: candidate.nodeKind,
      name: candidate.name,
      canonicalSymbol: typeof candidate.canonicalSymbol === 'string' ? candidate.canonicalSymbol : null,
      sourceAnchor,
      assertedVerificationState: candidate.verificationState,
      evidence,
      metadata: candidate.metadata === undefined || candidate.metadata === null ? null : canonicalData(candidate.metadata, 'candidate.metadata', { requireObject: true })
    };
    const verificationReceipt = confirmed
      ? await independentlyVerifyClaim({ verifier, adapterDescriptor: descriptor, candidate: assertion, context })
      : null;
    const normalized = {
      ...assertion,
      verificationState: confirmed ? 'CONFIRMED' : candidate.verificationState,
      verificationReceipt
    };
    normalizedCandidates.push(normalized);
    nodeByKey.set(candidate.candidateKey, normalized);
  }

  for (const candidate of relations) {
    if (!LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes(candidate.relationKind)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Invalid neutral relation kind.');
    requireCapability(descriptor, RELATION_CAPABILITIES[candidate.relationKind]);
    const from = nodeByKey.get(candidate.from);
    const to = nodeByKey.get(candidate.to);
    if (!from || !to) fail(LANGUAGE_ADAPTER_ERROR_CODES.DANGLING_RELATION, 'Relation endpoint is missing.');
    if (from.languageId !== to.languageId || from.languageId !== descriptor.languageId) fail(LANGUAGE_ADAPTER_ERROR_CODES.CROSS_LANGUAGE_EDGE, 'Cross-language relations are forbidden in SDK 1.x.');
    const confirmed = candidate.verificationState === 'CONFIRMED';
    if (confirmed && (from.verificationState !== 'CONFIRMED' || to.verificationState !== 'CONFIRMED')) {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'CONFIRMED relation requires CONFIRMED endpoints.');
    }
    const evidence = normalizeEvidence(candidate.evidence ?? [], null, context, confirmed, true);
    for (const item of evidence) await verifySource(item.sourceAnchor, context);
    const assertion = {
      candidateKey: candidate.candidateKey,
      candidateType: 'RELATION',
      languageId: descriptor.languageId,
      relationKind: candidate.relationKind,
      from: candidate.from,
      to: candidate.to,
      assertedVerificationState: candidate.verificationState,
      evidence,
      metadata: candidate.metadata === undefined || candidate.metadata === null ? null : canonicalData(candidate.metadata, 'candidate.metadata', { requireObject: true })
    };
    const endpointIdentity = (item) => ({
      candidateKey: item.candidateKey,
      languageId: item.languageId,
      nodeKind: item.nodeKind,
      name: item.name,
      canonicalSymbol: item.canonicalSymbol,
      sourceAnchor: item.sourceAnchor
    });
    const verificationReceipt = confirmed
      ? await independentlyVerifyClaim({
        verifier,
        adapterDescriptor: descriptor,
        candidate: assertion,
        endpoints: { from: endpointIdentity(from), to: endpointIdentity(to) },
        context
      })
      : null;
    normalizedCandidates.push({
      ...assertion,
      verificationState: confirmed ? 'CONFIRMED' : candidate.verificationState,
      verificationReceipt
    });
  }
  return normalizedCandidates.sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en'));
}

function candidatesToIR(candidates, descriptor, context) {
  const nodes = candidates.filter((item) => item.candidateType === 'NODE');
  const nodeIds = new Map(nodes.map((item) => [item.candidateKey, createCanonicalNodeId({
    kind: item.nodeKind,
    languageId: item.languageId,
    file: item.sourceAnchor?.file || '',
    canonicalSymbol: item.canonicalSymbol || '',
    name: item.name,
    line: item.sourceAnchor?.line ?? 0,
    column: item.sourceAnchor?.column ?? 0
  })]));
  const ir = buildLanguageNeutralIR({
    repositoryRoot: context.repositoryRootIdentity,
    git: context.git,
    nodes: nodes.map((item) => ({
      kind: item.nodeKind,
      languageId: item.languageId,
      name: item.name,
      canonicalSymbol: item.canonicalSymbol,
      sourceAnchor: item.sourceAnchor,
      verificationState: item.verificationState,
      metadata: {
        adapterId: descriptor.adapterId,
        adapterVersion: descriptor.adapterVersion,
        candidateKey: item.candidateKey,
        assertedVerificationState: item.assertedVerificationState,
        evidenceReferences: item.evidence,
        verificationReceipt: item.verificationReceipt
      }
    })),
    edges: candidates.filter((item) => item.candidateType === 'RELATION').map((item) => ({
      kind: item.relationKind,
      from: nodeIds.get(item.from),
      to: nodeIds.get(item.to),
      verificationState: item.verificationState,
      evidence: item.evidence.length > 0 ? {
        adapterId: descriptor.adapterId,
        adapterVersion: descriptor.adapterVersion,
        assertedVerificationState: item.assertedVerificationState,
        evidenceReferences: item.evidence,
        verificationReceipt: item.verificationReceipt
      } : null,
      metadata: { candidateKey: item.candidateKey }
    })),
    evidence: { adapterId: descriptor.adapterId, adapterVersion: descriptor.adapterVersion, sdkFormatVersion: descriptor.sdkFormatVersion },
    metadata: { languageId: descriptor.languageId }
  });
  verifyLanguageNeutralIR(ir, { expectedCommit: context.git.commitHash, requireClean: true });
  return ir;
}

async function buildResult(adapter, context, rawResult = null, verifier = null) {
  const descriptor = validateLanguageAdapterDescriptor(adapter.descriptor);
  const raw = rawResult ?? await adapter.analyze(context);
  const candidates = await normalizeCandidates(raw, descriptor, context, verifier);
  assertNoSourceBody(raw, context);
  const ir = candidatesToIR(candidates, descriptor, context);
  const payload = {
    sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
    descriptor,
    verifier: verifier?.descriptor ?? null,
    repository: { root: context.repositoryRootIdentity },
    git: context.git,
    candidates,
    analysisMetadata: raw.metadata === undefined || raw.metadata === null ? null : canonicalData(raw.metadata, 'analysis metadata', { requireObject: true }),
    ir
  };
  scanForSecrets(payload);
  assertNoHostPaths(payload);
  return { ...payload, resultSha256: sha256(canonicalJson(payload)) };
}

function assertionFromNormalizedCandidate(candidate) {
  exactKeys(candidate, ALLOWED_NORMALIZED_CANDIDATE_KEYS);
  const common = {
    candidateKey: candidate.candidateKey,
    candidateType: candidate.candidateType,
    languageId: candidate.languageId,
    verificationState: candidate.assertedVerificationState,
    evidence: candidate.evidence,
    metadata: candidate.metadata
  };
  if (candidate.candidateType === 'NODE') {
    return {
      ...common,
      nodeKind: candidate.nodeKind,
      name: candidate.name,
      canonicalSymbol: candidate.canonicalSymbol,
      sourceAnchor: candidate.sourceAnchor
    };
  }
  return {
    ...common,
    relationKind: candidate.relationKind,
    from: candidate.from,
    to: candidate.to
  };
}

export async function runLanguageAdapter({ registry, adapterId, context, verifierRegistry = null, verifierId = null }) {
  const adapter = registry?.get?.(adapterId);
  if (!adapter) fail(LANGUAGE_ADAPTER_ERROR_CODES.UNKNOWN, 'Exact registered adapter not found.');
  const verifier = resolveVerifier(verifierRegistry, verifierId, adapter.descriptor);
  return buildResult(adapter, context, null, verifier);
}

export async function verifyLanguageAdapterResult(result, { registry, context, verifierRegistry = null }) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Adapter result envelope required.');
  exactKeys(result, ALLOWED_RESULT_ENVELOPE_KEYS);
  scanForSecrets(result);
  assertNoHostPaths(result);
  if (result.sdkFormatVersion !== LANGUAGE_ADAPTER_SDK_FORMAT_VERSION) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERSION_UNSUPPORTED, 'Unsupported result SDK format.');
  const adapter = registry?.get?.(result.descriptor?.adapterId);
  if (!adapter) fail(LANGUAGE_ADAPTER_ERROR_CODES.UNKNOWN, 'Result adapter is not registered.');
  const descriptor = validateLanguageAdapterDescriptor(result.descriptor);
  if (canonicalJson(descriptor) !== canonicalJson(adapter.descriptor)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Result descriptor does not match registry.');
  let verifier = null;
  if (result.verifier !== null) {
    const verifierDescriptor = validateLanguageVerifierDescriptor(result.verifier);
    verifier = verifierRegistry?.get?.(verifierDescriptor.verifierId);
    if (!verifier) fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_UNKNOWN, 'Result verifier is not registered.');
    if (canonicalJson(verifierDescriptor) !== canonicalJson(verifier.descriptor)) {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_MISMATCH, 'Result verifier descriptor does not match registry.');
    }
    if (verifierDescriptor.languageId !== descriptor.languageId) {
      fail(LANGUAGE_ADAPTER_ERROR_CODES.VERIFIER_MISMATCH, 'Result verifier language differs from adapter authority.');
    }
  }
  if (result.git?.commitHash !== context.git.commitHash || result.git?.isClean !== context.git.isClean) fail(LANGUAGE_ADAPTER_ERROR_CODES.GIT_MISMATCH, 'Result Git identity mismatch.');
  if (result.repository?.root !== context.repositoryRootIdentity) fail(LANGUAGE_ADAPTER_ERROR_CODES.PATH_INVALID, 'Result repository identity mismatch.');
  if (!Array.isArray(result.candidates)) fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Result candidates must be an array.');
  const raw = { candidates: result.candidates.map(assertionFromNormalizedCandidate), metadata: result.analysisMetadata };
  const rebuilt = await buildResult(adapter, context, raw, verifier);
  if (canonicalJson(rebuilt) !== canonicalJson(result)) {
    const { resultSha256, ...payload } = result;
    if (sha256(canonicalJson(payload)) !== resultSha256) fail(LANGUAGE_ADAPTER_ERROR_CODES.HASH_MISMATCH, 'Adapter result checksum mismatch.');
    fail(LANGUAGE_ADAPTER_ERROR_CODES.INVALID, 'Adapter result inner structure is not canonical.');
  }
  return { valid: true, resultSha256: result.resultSha256, irSha256: result.ir.irSha256, candidateCount: result.candidates.length };
}

export async function runLanguageAdapterContract({ registry, adapterId, context, verifierRegistry = null, verifierId = null }) {
  const first = await runLanguageAdapter({ registry, adapterId, context, verifierRegistry, verifierId });
  const second = await runLanguageAdapter({ registry, adapterId, context, verifierRegistry, verifierId });
  if (canonicalJson(first) !== canonicalJson(second)) fail(LANGUAGE_ADAPTER_ERROR_CODES.NONDETERMINISTIC, 'Repeated adapter output is not byte-identical.');
  await verifyLanguageAdapterResult(first, { registry, context, verifierRegistry });
  const independentlyVerified = new Set(first.candidates
    .filter((candidate) => candidate.verificationState === 'CONFIRMED' && candidate.verificationReceipt)
    .map((candidate) => candidate.candidateKey));
  const wrongConfirmed = first.candidates.filter((candidate) => candidate.verificationState === 'CONFIRMED' && !candidate.verificationReceipt).length
    + first.ir.nodes.filter((node) => node.verificationState === 'CONFIRMED' && !independentlyVerified.has(node.metadata?.candidateKey)).length
    + first.ir.edges.filter((edge) => edge.verificationState === 'CONFIRMED' && !independentlyVerified.has(edge.metadata?.candidateKey)).length;
  if (wrongConfirmed !== 0) fail(LANGUAGE_ADAPTER_ERROR_CODES.EVIDENCE_REQUIRED, 'WRONG CONFIRMED invariant failed.');
  return Object.freeze({ pass: true, deterministic: true, readOnlyContext: true, wrongConfirmed: 0, resultSha256: first.resultSha256, irSha256: first.ir.irSha256 });
}
