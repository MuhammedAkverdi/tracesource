import { createHash } from 'node:crypto';

export const LANGUAGE_NEUTRAL_IR_FORMAT_VERSION = '1.0.0';

export const LANGUAGE_NEUTRAL_IR_NODE_KINDS = Object.freeze([
  'module',
  'type',
  'callable',
  'member',
  'endpoint',
  'data_access',
  'data_entity',
  'data_table',
  'ui_element'
]);

export const LANGUAGE_NEUTRAL_IR_RELATION_KINDS = Object.freeze([
  'contains',
  'declares',
  'calls',
  'implements',
  'extends',
  'routes_to',
  'maps_to',
  'reads',
  'writes',
  'references'
]);

export const LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES = Object.freeze([
  'CONFIRMED',
  'UNVERIFIED',
  'UNKNOWN',
  'TRACE_STOPPED'
]);

export const LANGUAGE_NEUTRAL_IR_LANGUAGES = Object.freeze([
  'csharp',
  'egl',
  'java',
  'javascript',
  'kotlin',
  'typescript'
]);

export const LANGUAGE_NEUTRAL_IR_ERROR_CODES = Object.freeze({
  SCHEMA_INVALID: 'ERR_IR_SCHEMA_INVALID',
  NODE_INVALID: 'ERR_IR_NODE_INVALID',
  EDGE_INVALID: 'ERR_IR_EDGE_INVALID',
  DUPLICATE_NODE: 'ERR_IR_DUPLICATE_NODE',
  DUPLICATE_EDGE: 'ERR_IR_DUPLICATE_EDGE',
  DANGLING_EDGE: 'ERR_IR_DANGLING_EDGE',
  HASH_MISMATCH: 'ERR_IR_HASH_MISMATCH',
  GIT_INVALID: 'ERR_IR_GIT_INVALID',
  PATH_ESCAPE: 'ERR_IR_PATH_ESCAPE',
  TAMPERED: 'ERR_IR_TAMPERED',
  UNCONFIRMED_EVIDENCE_MISSING: 'ERR_IR_UNCONFIRMED_EVIDENCE_MISSING',
  SECRET_DETECTED: 'ERR_IR_SECRET_DETECTED',
  LANGUAGE_INVALID: 'ERR_IR_LANGUAGE_INVALID',
  KIND_INVALID: 'ERR_IR_KIND_INVALID',
  VERIFICATION_STATE_INVALID: 'ERR_IR_VERIFICATION_STATE_INVALID'
});

export class LanguageNeutralIRError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LanguageNeutralIRError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new LanguageNeutralIRError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function normalizeRelativePath(filePath) {
  return String(filePath).replace(/\\+/gu, '/');
}

const HEX_40 = /^[a-f0-9]{40}$/u;
const HEX_64 = /^[a-f0-9]{64}$/u;
const VALID_LANGUAGE_ID = /^[a-z0-9_+-]+$/u;

const SENSITIVE_KEYWORDS = Object.freeze([
  'authorization',
  'cookie',
  'cookies',
  'credential',
  'credentials',
  'password',
  'passwd',
  'secret',
  'secrets',
  'token',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'privatekey',
  'clientsecret',
  'connectionstring',
  'databasepassword',
  'databaseurl',
  'dbpassword'
]);

const SENSITIVE_PATTERNS = [
  /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----/iu,
  /bearer\s+[a-z0-9_.-]{16,}/iu
];

function isSensitiveKey(key) {
  const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/gu, '');
  return SENSITIVE_KEYWORDS.some((kw) => normalized === kw || normalized.endsWith(kw));
}

function scanForSecrets(value, currentPath = '') {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    for (const pattern of SENSITIVE_PATTERNS) {
      if (pattern.test(value)) {
        fail(
          LANGUAGE_NEUTRAL_IR_ERROR_CODES.SECRET_DETECTED,
          `Sensitive secret pattern detected in IR field: ${currentPath || 'value'}`
        );
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanForSecrets(value[i], `${currentPath}[${i}]`);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const fieldPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKey(k)) {
        if (v !== null && v !== undefined && v !== '' && v !== 'OMITTED_SENSITIVE_VALUE' && v?.protection !== 'OMITTED_SENSITIVE_VALUE') {
          fail(
            LANGUAGE_NEUTRAL_IR_ERROR_CODES.SECRET_DETECTED,
            `Sensitive credential key detected in IR data: ${fieldPath}`
          );
        }
      }
      scanForSecrets(v, fieldPath);
    }
  }
}

function assertSafeRelativePath(filePath, fieldName = 'file') {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.PATH_ESCAPE, `Invalid ${fieldName}: path must be a non-empty string.`);
  }
  const normalized = normalizeRelativePath(filePath);
  if (
    /^[a-zA-Z]:[\\/]/u.test(filePath)
    || filePath.startsWith('/')
    || filePath.startsWith('\\')
    || filePath.startsWith('//')
    || filePath.startsWith('\\\\')
  ) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.PATH_ESCAPE, `Absolute path forbidden for ${fieldName}: ${filePath}`);
  }
  if (
    normalized === '..'
    || normalized.startsWith('../')
    || normalized.includes('/../')
    || normalized.endsWith('/..')
    || normalized.includes('..\\')
  ) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.PATH_ESCAPE, `Path traversal forbidden for ${fieldName}: ${filePath}`);
  }
  return normalized;
}

export function createCanonicalNodeId({
  kind,
  languageId,
  file = '',
  canonicalSymbol = '',
  name = '',
  line = 0,
  column = 0
}) {
  if (!LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes(kind)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.KIND_INVALID, `Invalid IR node kind: ${kind}`);
  }
  if (typeof languageId !== 'string' || !VALID_LANGUAGE_ID.test(languageId)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.LANGUAGE_INVALID, `Invalid IR language identifier: ${languageId}`);
  }
  const normalizedFile = file ? normalizeRelativePath(file) : '';
  const lineNum = Number.isInteger(line) && line >= 0 ? line : 0;
  const colNum = Number.isInteger(column) && column >= 0 ? column : 0;
  const seed = `${kind}:${languageId}:${normalizedFile}:${name || ''}:${canonicalSymbol || ''}:${lineNum}:${colNum}`;
  const digest = sha256(seed);
  return `ir:node:${kind}:${languageId}:${digest}`;
}

export function createCanonicalEdgeId({
  kind,
  from,
  to,
  evidenceHash = ''
}) {
  if (!LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes(kind)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.KIND_INVALID, `Invalid IR edge relation kind: ${kind}`);
  }
  if (typeof from !== 'string' || !from.startsWith('ir:node:')) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID, `Invalid IR edge 'from' node ID: ${from}`);
  }
  if (typeof to !== 'string' || !to.startsWith('ir:node:')) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID, `Invalid IR edge 'to' node ID: ${to}`);
  }
  let digest;
  if (typeof evidenceHash === 'string' && HEX_64.test(evidenceHash)) {
    digest = evidenceHash;
  } else if (typeof evidenceHash === 'string' && evidenceHash.length > 0) {
    digest = sha256(evidenceHash);
  } else if (evidenceHash && typeof evidenceHash === 'object') {
    digest = sha256(canonicalJson(evidenceHash));
  } else {
    digest = sha256(`${kind}:${from}:${to}`);
  }
  return `ir:edge:${kind}:${from}:${to}:${digest}`;
}

function normalizeAndValidateNode(node, { expectedCommit = null, strict = true } = {}) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'IR node must be an object.');
  }
  const {
    kind,
    languageId,
    name,
    canonicalSymbol = null,
    sourceAnchor = null,
    verificationState,
    metadata = null
  } = node;

  if (!LANGUAGE_NEUTRAL_IR_NODE_KINDS.includes(kind)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.KIND_INVALID, `Invalid node kind: ${kind}`);
  }
  if (typeof languageId !== 'string' || !VALID_LANGUAGE_ID.test(languageId)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.LANGUAGE_INVALID, `Invalid node languageId: ${languageId}`);
  }
  if (typeof name !== 'string' || name.trim() === '') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, `Node name must be a non-empty string for kind ${kind}.`);
  }
  if (canonicalSymbol !== null && canonicalSymbol !== undefined && typeof canonicalSymbol !== 'string') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'Node canonicalSymbol must be a string or null.');
  }
  if (!LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes(verificationState)) {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.VERIFICATION_STATE_INVALID,
      `Invalid verificationState: ${verificationState}`
    );
  }

  let normalizedAnchor = null;
  if (sourceAnchor !== null && sourceAnchor !== undefined) {
    if (typeof sourceAnchor !== 'object' || Array.isArray(sourceAnchor)) {
      fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'Node sourceAnchor must be an object.');
    }
    const safeFile = assertSafeRelativePath(sourceAnchor.file, 'sourceAnchor.file');
    const line = sourceAnchor.line ?? 0;
    const column = sourceAnchor.column ?? 0;
    if (!Number.isInteger(line) || line < 0) {
      fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'sourceAnchor.line must be a non-negative integer.');
    }
    if (!Number.isInteger(column) || column < 0) {
      fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'sourceAnchor.column must be a non-negative integer.');
    }
    const commitHash = sourceAnchor.commitHash;
    const sourceSha256 = sourceAnchor.sourceSha256;

    if (verificationState === 'CONFIRMED') {
      if (!commitHash || !HEX_40.test(commitHash)) {
        fail(
          LANGUAGE_NEUTRAL_IR_ERROR_CODES.UNCONFIRMED_EVIDENCE_MISSING,
          'CONFIRMED node requires valid 40-character commitHash in sourceAnchor.'
        );
      }
      if (!sourceSha256 || !HEX_64.test(sourceSha256)) {
        fail(
          LANGUAGE_NEUTRAL_IR_ERROR_CODES.UNCONFIRMED_EVIDENCE_MISSING,
          'CONFIRMED node requires valid 64-character sourceSha256 in sourceAnchor.'
        );
      }
      if (expectedCommit && commitHash !== expectedCommit) {
        fail(
          LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID,
          `Node commitHash ${commitHash} does not match expected manifest commit ${expectedCommit}.`
        );
      }
    } else {
      if (commitHash && !HEX_40.test(commitHash)) {
        fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'sourceAnchor.commitHash must be a 40-character hex string.');
      }
      if (sourceSha256 && !HEX_64.test(sourceSha256)) {
        fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'sourceAnchor.sourceSha256 must be a 64-character hex string.');
      }
    }

    normalizedAnchor = {
      file: safeFile,
      line,
      column,
      commitHash: commitHash || null,
      sourceSha256: sourceSha256 || null
    };
  } else if (verificationState === 'CONFIRMED') {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.UNCONFIRMED_EVIDENCE_MISSING,
      `CONFIRMED node '${name}' missing required sourceAnchor.`
    );
  }

  const expectedId = createCanonicalNodeId({
    kind,
    languageId,
    file: normalizedAnchor?.file || '',
    canonicalSymbol: canonicalSymbol || '',
    name,
    line: normalizedAnchor?.line ?? 0,
    column: normalizedAnchor?.column ?? 0
  });

  if (node.id && node.id !== expectedId) {
    fail(
      strict ? LANGUAGE_NEUTRAL_IR_ERROR_CODES.TAMPERED : LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID,
      `Node ID mismatch: expected ${expectedId}, received ${node.id}`
    );
  }

  return {
    id: expectedId,
    kind,
    languageId,
    name,
    canonicalSymbol: canonicalSymbol || null,
    sourceAnchor: normalizedAnchor,
    verificationState,
    metadata: metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null
  };
}

function normalizeAndValidateEdge(edge, nodeSet, { strict = true } = {}) {
  if (!edge || typeof edge !== 'object' || Array.isArray(edge)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID, 'IR edge must be an object.');
  }
  const {
    kind,
    from,
    to,
    verificationState,
    evidence = null,
    metadata = null
  } = edge;

  if (!LANGUAGE_NEUTRAL_IR_RELATION_KINDS.includes(kind)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.KIND_INVALID, `Invalid edge relation kind: ${kind}`);
  }
  if (typeof from !== 'string' || !from.startsWith('ir:node:')) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID, `Invalid edge from identifier: ${from}`);
  }
  if (typeof to !== 'string' || !to.startsWith('ir:node:')) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID, `Invalid edge to identifier: ${to}`);
  }
  if (!nodeSet.has(from)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.DANGLING_EDGE, `Edge references non-existent 'from' node: ${from}`);
  }
  if (!nodeSet.has(to)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.DANGLING_EDGE, `Edge references non-existent 'to' node: ${to}`);
  }
  if (!LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES.includes(verificationState)) {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.VERIFICATION_STATE_INVALID,
      `Invalid edge verificationState: ${verificationState}`
    );
  }

  if (verificationState === 'CONFIRMED') {
    if (!evidence || typeof evidence !== 'object' || Object.keys(evidence).length === 0) {
      fail(
        LANGUAGE_NEUTRAL_IR_ERROR_CODES.UNCONFIRMED_EVIDENCE_MISSING,
        `CONFIRMED edge ${from} -> ${to} (${kind}) requires deterministic evidence.`
      );
    }
  }

  const expectedId = createCanonicalEdgeId({
    kind,
    from,
    to,
    evidenceHash: evidence ? (typeof evidence === 'string' ? evidence : canonicalJson(evidence)) : ''
  });

  if (edge.id && edge.id !== expectedId) {
    fail(
      strict ? LANGUAGE_NEUTRAL_IR_ERROR_CODES.TAMPERED : LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID,
      `Edge ID mismatch: expected ${expectedId}, received ${edge.id}`
    );
  }

  return {
    id: expectedId,
    kind,
    from,
    to,
    verificationState,
    evidence: evidence && typeof evidence === 'object' && !Array.isArray(evidence) ? evidence : (evidence || null),
    metadata: metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null
  };
}

export function buildLanguageNeutralIR({
  repositoryRoot = '.',
  git,
  nodes = [],
  edges = [],
  evidence = null,
  metadata = null
}) {
  if (!git || typeof git !== 'object' || Array.isArray(git)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Git metadata is required for Language-Neutral IR.');
  }
  if (!git.commitHash || !HEX_40.test(git.commitHash)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Git commitHash must be a 40-character hex string.');
  }
  if (typeof git.isClean !== 'boolean') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Git isClean status must be a boolean.');
  }

  const safeRoot = assertSafeRelativePath(repositoryRoot, 'repository.root');

  scanForSecrets({ nodes, edges, evidence, metadata }, 'buildLanguageNeutralIR');

  const normalizedNodes = [];
  const nodeIds = new Set();
  for (const rawNode of nodes) {
    const node = normalizeAndValidateNode(rawNode, { expectedCommit: git.commitHash, strict: false });
    if (nodeIds.has(node.id)) {
      fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.DUPLICATE_NODE, `Duplicate node ID detected: ${node.id}`);
    }
    nodeIds.add(node.id);
    normalizedNodes.push(node);
  }
  normalizedNodes.sort((a, b) => a.id.localeCompare(b.id, 'en'));

  const normalizedEdges = [];
  const edgeIds = new Set();
  for (const rawEdge of edges) {
    const edge = normalizeAndValidateEdge(rawEdge, nodeIds, { strict: false });
    if (edgeIds.has(edge.id)) {
      fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.DUPLICATE_EDGE, `Duplicate edge ID detected: ${edge.id}`);
    }
    edgeIds.add(edge.id);
    normalizedEdges.push(edge);
  }
  normalizedEdges.sort((a, b) => a.id.localeCompare(b.id, 'en'));

  const manifestWithoutHash = {
    formatVersion: LANGUAGE_NEUTRAL_IR_FORMAT_VERSION,
    repository: { root: safeRoot },
    git: {
      commitHash: git.commitHash,
      isClean: git.isClean
    },
    nodes: normalizedNodes,
    edges: normalizedEdges,
    evidence: evidence && typeof evidence === 'object' ? evidence : null,
    metadata: metadata && typeof metadata === 'object' ? metadata : null
  };

  const irSha256 = sha256(canonicalJson(manifestWithoutHash));
  return {
    ...manifestWithoutHash,
    irSha256
  };
}

export function verifyLanguageNeutralIR(manifest, options = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Language-neutral IR manifest must be an object.');
  }
  if (manifest.formatVersion !== LANGUAGE_NEUTRAL_IR_FORMAT_VERSION) {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID,
      `Unsupported formatVersion: expected ${LANGUAGE_NEUTRAL_IR_FORMAT_VERSION}, got ${manifest.formatVersion}`
    );
  }
  if (!manifest.git || typeof manifest.git !== 'object') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Manifest missing git block.');
  }
  if (!manifest.git.commitHash || !HEX_40.test(manifest.git.commitHash)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Manifest git.commitHash is invalid.');
  }
  if (typeof manifest.git.isClean !== 'boolean') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Manifest git.isClean must be a boolean.');
  }
  if (options.requireClean !== false && manifest.git.isClean !== true) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Repository working tree is dirty; fail closed.');
  }
  if (options.expectedCommit && manifest.git.commitHash !== options.expectedCommit) {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID,
      `Commit mismatch: expected ${options.expectedCommit}, manifest has ${manifest.git.commitHash}`
    );
  }
  if (!manifest.repository || typeof manifest.repository.root !== 'string') {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Manifest missing repository.root.');
  }
  assertSafeRelativePath(manifest.repository.root, 'repository.root');

  if (!manifest.irSha256 || !HEX_64.test(manifest.irSha256)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Manifest missing valid irSha256 checksum.');
  }

  const { irSha256, ...payload } = manifest;
  const computedHash = sha256(canonicalJson(payload));
  if (computedHash !== irSha256) {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.HASH_MISMATCH,
      `Manifest checksum mismatch: recorded ${irSha256}, computed ${computedHash}`
    );
  }

  scanForSecrets(manifest, 'verifyLanguageNeutralIR');

  if (!Array.isArray(manifest.nodes)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Manifest nodes must be an array.');
  }
  if (!Array.isArray(manifest.edges)) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Manifest edges must be an array.');
  }

  const nodeSet = new Set();
  for (let i = 0; i < manifest.nodes.length; i++) {
    const node = manifest.nodes[i];
    if (i > 0) {
      const cmp = manifest.nodes[i - 1].id.localeCompare(node.id, 'en');
      if (cmp === 0) {
        fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.DUPLICATE_NODE, `Duplicate node ID in manifest: ${node.id}`);
      }
      if (cmp > 0) {
        fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.NODE_INVALID, 'Manifest nodes must be sorted ascending by id.');
      }
    }
    const validated = normalizeAndValidateNode(node, {
      expectedCommit: manifest.git.commitHash,
      strict: true
    });
    nodeSet.add(validated.id);
  }

  const edgeSet = new Set();
  for (let i = 0; i < manifest.edges.length; i++) {
    const edge = manifest.edges[i];
    if (i > 0) {
      const cmp = manifest.edges[i - 1].id.localeCompare(edge.id, 'en');
      if (cmp === 0) {
        fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.DUPLICATE_EDGE, `Duplicate edge ID in manifest: ${edge.id}`);
      }
      if (cmp > 0) {
        fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.EDGE_INVALID, 'Manifest edges must be sorted ascending by id.');
      }
    }
    const validated = normalizeAndValidateEdge(edge, nodeSet, { strict: true });
    edgeSet.add(validated.id);
  }

  const languages = [...new Set(manifest.nodes.map((n) => n.languageId))].sort();
  const kinds = [...new Set(manifest.nodes.map((n) => n.kind))].sort();

  return {
    valid: true,
    formatVersion: manifest.formatVersion,
    irSha256: manifest.irSha256,
    nodeCount: manifest.nodes.length,
    edgeCount: manifest.edges.length,
    languages,
    kinds,
    verificationSummary: {
      confirmedNodes: manifest.nodes.filter((n) => n.verificationState === 'CONFIRMED').length,
      unverifiedNodes: manifest.nodes.filter((n) => n.verificationState === 'UNVERIFIED').length,
      unknownNodes: manifest.nodes.filter((n) => n.verificationState === 'UNKNOWN').length,
      stoppedNodes: manifest.nodes.filter((n) => n.verificationState === 'TRACE_STOPPED').length,
      confirmedEdges: manifest.edges.filter((e) => e.verificationState === 'CONFIRMED').length,
      unverifiedEdges: manifest.edges.filter((e) => e.verificationState === 'UNVERIFIED').length
    }
  };
}

export function bridgeJavaIndexToIR({ javaIndex, git = null, repositoryRoot = '.' }) {
  if (!javaIndex) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Missing javaIndex for IR bridging.');
  }
  const effectiveGit = git || javaIndex.git;
  if (!effectiveGit || !effectiveGit.commitHash) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Git metadata required for Java index IR bridging.');
  }

  const records = Array.isArray(javaIndex) ? javaIndex : (javaIndex.records || []);
  const nodeMap = new Map();
  const edgeMap = new Map();

  function registerNode(nodeSpec) {
    const expectedId = createCanonicalNodeId({
      kind: nodeSpec.kind,
      languageId: nodeSpec.languageId || 'java',
      file: nodeSpec.sourceAnchor?.file || '',
      canonicalSymbol: nodeSpec.canonicalSymbol || '',
      name: nodeSpec.name,
      line: nodeSpec.sourceAnchor?.line ?? 0,
      column: nodeSpec.sourceAnchor?.column ?? 0
    });
    if (!nodeMap.has(expectedId)) {
      nodeMap.set(expectedId, { ...nodeSpec, id: expectedId });
    }
    return nodeMap.get(expectedId);
  }

  function registerEdge(edgeSpec) {
    const expectedId = createCanonicalEdgeId({
      kind: edgeSpec.kind,
      from: edgeSpec.from,
      to: edgeSpec.to,
      evidenceHash: edgeSpec.evidence ? (typeof edgeSpec.evidence === 'string' ? edgeSpec.evidence : canonicalJson(edgeSpec.evidence)) : ''
    });
    if (!edgeMap.has(expectedId)) {
      edgeMap.set(expectedId, { ...edgeSpec, id: expectedId });
    }
    return edgeMap.get(expectedId);
  }

  // Pass 1: Register all nodes from all records
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;

    const isPersistence = ('entityClass' in record) || ('inheritedFrom' in record) || ('tableName' in record);
    const hasSource = Boolean(record.relativeFile && record.fileSha256);

    if (isPersistence) {
      const repoName = record.className ? record.className.split('.').pop() : (record.canonicalIdentity || 'Repository');
      registerNode({
        kind: 'data_access',
        languageId: 'java',
        name: repoName,
        canonicalSymbol: record.canonicalIdentity || record.className || repoName,
        sourceAnchor: hasSource ? {
          file: record.relativeFile,
          line: record.line ?? 0,
          column: record.column ?? 0,
          commitHash: effectiveGit.commitHash,
          sourceSha256: record.fileSha256
        } : null,
        verificationState: hasSource ? 'CONFIRMED' : 'UNVERIFIED',
        metadata: {
          inheritedSynthetic: Boolean(record.inheritedSynthetic),
          inheritedFrom: record.inheritedFrom || null
        }
      });

      if (record.entityClass) {
        const entityName = record.entityClass.split('.').pop();
        const entityHasSource = Boolean(record.entityFile && record.entityFileSha256);
        registerNode({
          kind: 'data_entity',
          languageId: 'java',
          name: entityName,
          canonicalSymbol: record.entityClass,
          sourceAnchor: entityHasSource ? {
            file: record.entityFile,
            line: record.entityLine ?? 0,
            column: record.entityColumn ?? 0,
            commitHash: effectiveGit.commitHash,
            sourceSha256: record.entityFileSha256
          } : null,
          verificationState: entityHasSource ? 'CONFIRMED' : 'UNVERIFIED',
          metadata: {
            className: record.entityClass
          }
        });

        if (record.tableName) {
          registerNode({
            kind: 'data_table',
            languageId: 'java',
            name: record.tableName,
            canonicalSymbol: `table:${record.tableName}`,
            sourceAnchor: entityHasSource ? {
              file: record.entityFile,
              line: record.entityLine ?? 0,
              column: record.entityColumn ?? 0,
              commitHash: effectiveGit.commitHash,
              sourceSha256: record.entityFileSha256
            } : null,
            verificationState: entityHasSource ? 'CONFIRMED' : 'UNVERIFIED',
            metadata: {
              schema: record.tableSchema || null,
              catalog: record.tableCatalog || null
            }
          });
        }
      }
      continue;
    }

    if (record.className) {
      const typeSimpleName = record.className.split('.').pop();
      registerNode({
        kind: 'type',
        languageId: 'java',
        name: typeSimpleName,
        canonicalSymbol: record.className,
        sourceAnchor: hasSource ? {
          file: record.relativeFile,
          line: record.line ?? 0,
          column: record.column ?? 0,
          commitHash: effectiveGit.commitHash,
          sourceSha256: record.fileSha256
        } : null,
        verificationState: hasSource ? 'CONFIRMED' : 'UNVERIFIED',
        metadata: {
          packageName: record.packageName || null
        }
      });

      if (record.canonicalIdentity) {
        registerNode({
          kind: 'callable',
          languageId: 'java',
          name: record.methodName || record.canonicalIdentity,
          canonicalSymbol: record.canonicalIdentity,
          sourceAnchor: hasSource ? {
            file: record.relativeFile,
            line: record.line ?? 0,
            column: record.column ?? 0,
            commitHash: effectiveGit.commitHash,
            sourceSha256: record.fileSha256
          } : null,
          verificationState: hasSource ? 'CONFIRMED' : 'UNVERIFIED',
          metadata: {
            parameterTypes: record.parameterTypes || null,
            methodId: record.methodId || null
          }
        });
      }
    }
  }

  // Pass 2: Register all edges
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;

    const isPersistence = ('entityClass' in record) || ('inheritedFrom' in record) || ('tableName' in record);
    const hasSource = Boolean(record.relativeFile && record.fileSha256);

    if (isPersistence) {
      const repoName = record.className ? record.className.split('.').pop() : (record.canonicalIdentity || 'Repository');
      const repoSymbol = record.canonicalIdentity || record.className || repoName;
      const repoNode = Array.from(nodeMap.values()).find(n => n.canonicalSymbol === repoSymbol);

      if (record.entityClass && repoNode) {
        const entityNode = Array.from(nodeMap.values()).find(n => n.canonicalSymbol === record.entityClass);
        if (entityNode) {
          registerEdge({
            kind: 'maps_to',
            from: repoNode.id,
            to: entityNode.id,
            verificationState: 'CONFIRMED',
            evidence: {
              relation: 'repository_manages_entity',
              repository: repoNode.canonicalSymbol,
              entity: record.entityClass
            }
          });

          if (record.tableName) {
            const tableNode = Array.from(nodeMap.values()).find(n => n.canonicalSymbol === `table:${record.tableName}`);
            if (tableNode) {
              registerEdge({
                kind: 'maps_to',
                from: entityNode.id,
                to: tableNode.id,
                verificationState: 'CONFIRMED',
                evidence: {
                  relation: 'entity_maps_to_table',
                  tableName: record.tableName,
                  tableSchema: record.tableSchema || null
                }
              });
            }
          }
        }
      }
      continue;
    }

    if (record.className && record.canonicalIdentity) {
      const typeNode = Array.from(nodeMap.values()).find(n => n.canonicalSymbol === record.className);
      const callableNode = Array.from(nodeMap.values()).find(n => n.canonicalSymbol === record.canonicalIdentity);

      if (typeNode && callableNode) {
        registerEdge({
          kind: 'declares',
          from: typeNode.id,
          to: callableNode.id,
          verificationState: hasSource ? 'CONFIRMED' : 'UNVERIFIED',
          evidence: {
            relation: 'type_declares_method',
            methodId: record.methodId || record.canonicalIdentity
          }
        });
      }

      if (callableNode && Array.isArray(record.callsites)) {
        for (const callsite of record.callsites) {
          if (!callsite || !callsite.targetCanonicalIdentity) continue;
          let targetNode = Array.from(nodeMap.values()).find(
            (n) => n.canonicalSymbol === callsite.targetCanonicalIdentity ||
                   n.canonicalSymbol === callsite.targetCanonicalIdentity.split('#')[0]
          );
          if (!targetNode) {
            const targetSimple = callsite.targetCanonicalIdentity.split('#')[1] || callsite.targetCanonicalIdentity;
            targetNode = registerNode({
              kind: 'callable',
              languageId: 'java',
              name: targetSimple,
              canonicalSymbol: callsite.targetCanonicalIdentity,
              sourceAnchor: null,
              verificationState: 'UNVERIFIED',
              metadata: {
                targetIdentity: callsite.targetCanonicalIdentity
              }
            });
          }

          registerEdge({
            kind: 'calls',
            from: callableNode.id,
            to: targetNode.id,
            verificationState: callsite.callsiteId ? 'CONFIRMED' : 'UNVERIFIED',
            evidence: {
              callsiteId: callsite.callsiteId || null,
              line: callsite.line ?? null,
              column: callsite.column ?? null,
              target: callsite.targetCanonicalIdentity
            }
          });
        }
      }
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges: Array.from(edgeMap.values())
  };
}

export function bridgeFrontendManifestToIR({ frontendManifest, git = null, repositoryRoot = '.' }) {
  if (!frontendManifest) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.SCHEMA_INVALID, 'Missing frontendManifest for IR bridging.');
  }
  const effectiveGit = git || frontendManifest.git;
  if (!effectiveGit || !effectiveGit.commitHash) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Git metadata required for Frontend manifest IR bridging.');
  }

  const nodeMap = new Map();
  const edgeMap = new Map();

  function registerNode(nodeSpec) {
    const expectedId = createCanonicalNodeId({
      kind: nodeSpec.kind,
      languageId: nodeSpec.languageId || 'javascript',
      file: nodeSpec.sourceAnchor?.file || '',
      canonicalSymbol: nodeSpec.canonicalSymbol || '',
      name: nodeSpec.name,
      line: nodeSpec.sourceAnchor?.line ?? 0,
      column: nodeSpec.sourceAnchor?.column ?? 0
    });
    if (!nodeMap.has(expectedId)) {
      nodeMap.set(expectedId, { ...nodeSpec, id: expectedId });
    }
    return nodeMap.get(expectedId);
  }

  function registerEdge(edgeSpec) {
    const expectedId = createCanonicalEdgeId({
      kind: edgeSpec.kind,
      from: edgeSpec.from,
      to: edgeSpec.to,
      evidenceHash: edgeSpec.evidence ? (typeof edgeSpec.evidence === 'string' ? edgeSpec.evidence : canonicalJson(edgeSpec.evidence)) : ''
    });
    if (!edgeMap.has(expectedId)) {
      edgeMap.set(expectedId, { ...edgeSpec, id: expectedId });
    }
    return edgeMap.get(expectedId);
  }

  const mappings = Array.isArray(frontendManifest.mappings) ? frontendManifest.mappings : [];
  const traceNodeByTraceId = new Map();

  for (const mapping of mappings) {
    if (!mapping || !mapping.traceId) continue;
    const hasSource = Boolean(mapping.file && mapping.fileSha256);
    const uiNode = registerNode({
      kind: 'ui_element',
      languageId: 'javascript',
      name: `ui:${mapping.traceId.slice(0, 8)}`,
      canonicalSymbol: mapping.traceId,
      sourceAnchor: hasSource ? {
        file: mapping.file,
        line: mapping.line ?? 0,
        column: mapping.column ?? 0,
        commitHash: effectiveGit.commitHash,
        sourceSha256: mapping.fileSha256
      } : null,
      verificationState: hasSource ? 'CONFIRMED' : 'UNVERIFIED',
      metadata: {
        traceId: mapping.traceId
      }
    });
    traceNodeByTraceId.set(mapping.traceId, uiNode);
  }

  const edges = Array.isArray(frontendManifest.edges) ? frontendManifest.edges : [];
  const entityNodeById = new Map();

  for (const edge of edges) {
    if (!edge || !edge.type) continue;
    if (edge.type === 'JSX_TO_EXPRESSION' && edge.from?.traceId && edge.to?.id) {
      const uiNode = traceNodeByTraceId.get(edge.from.traceId);
      if (uiNode) {
        const exprNode = registerNode({
          kind: 'member',
          languageId: 'javascript',
          name: edge.to.name || edge.to.id,
          canonicalSymbol: edge.to.id,
          sourceAnchor: null,
          verificationState: 'UNVERIFIED',
          metadata: {
            expressionId: edge.to.id
          }
        });
        entityNodeById.set(edge.to.id, exprNode);

        registerEdge({
          kind: 'maps_to',
          from: uiNode.id,
          to: exprNode.id,
          verificationState: 'CONFIRMED',
          evidence: {
            relation: 'jsx_to_expression',
            traceId: edge.from.traceId,
            expressionId: edge.to.id
          }
        });
      }
    } else if (edge.type === 'CALL_TO_DECLARATION' && edge.from?.id && edge.to?.id) {
      const hookNode = registerNode({
        kind: 'callable',
        languageId: 'javascript',
        name: edge.to.name || edge.to.id,
        canonicalSymbol: edge.to.id,
        sourceAnchor: null,
        verificationState: 'UNVERIFIED',
        metadata: {
          declarationId: edge.to.id
        }
      });
      entityNodeById.set(edge.to.id, hookNode);

      const callerNode = entityNodeById.get(edge.from.id);
      if (callerNode) {
        registerEdge({
          kind: 'calls',
          from: callerNode.id,
          to: hookNode.id,
          verificationState: 'CONFIRMED',
          evidence: {
            relation: 'call_to_declaration',
            caller: edge.from.id,
            target: edge.to.id
          }
        });
      }
    } else if (edge.type === 'HTTP_CALL_TARGETS_ENDPOINT' && edge.from?.id && edge.to?.name) {
      const endpointNode = registerNode({
        kind: 'endpoint',
        languageId: 'javascript',
        name: edge.to.name,
        canonicalSymbol: edge.to.name,
        sourceAnchor: null,
        verificationState: 'UNVERIFIED',
        metadata: {
          endpoint: edge.to.name
        }
      });

      const callerNode = entityNodeById.get(edge.from.id);
      if (callerNode) {
        registerEdge({
          kind: 'routes_to',
          from: callerNode.id,
          to: endpointNode.id,
          verificationState: 'CONFIRMED',
          evidence: {
            relation: 'http_call_targets_endpoint',
            callsiteId: edge.from.id,
            endpoint: edge.to.name
          }
        });
      }
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges: Array.from(edgeMap.values())
  };
}

export function bridgeTraceEvidenceToIR({
  javaIndex = null,
  frontendManifest = null,
  topology = null,
  git = null,
  repositoryRoot = '.'
}) {
  const javaGit = javaIndex?.git;
  const frontendGit = frontendManifest?.git;
  const effectiveGit = git || javaGit || frontendGit;

  if (!effectiveGit || !effectiveGit.commitHash) {
    fail(LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID, 'Git metadata required for unified IR bridging.');
  }

  if (javaGit && frontendGit && javaGit.commitHash !== frontendGit.commitHash) {
    fail(
      LANGUAGE_NEUTRAL_IR_ERROR_CODES.GIT_INVALID,
      `Cross-commit mismatch between frontend (${frontendGit.commitHash}) and backend (${javaGit.commitHash}).`
    );
  }

  const allNodes = [];
  const allEdges = [];

  if (javaIndex) {
    const javaIR = bridgeJavaIndexToIR({ javaIndex, git: effectiveGit, repositoryRoot });
    allNodes.push(...javaIR.nodes);
    allEdges.push(...javaIR.edges);
  }

  if (frontendManifest) {
    const frontendIR = bridgeFrontendManifestToIR({ frontendManifest, git: effectiveGit, repositoryRoot });
    allNodes.push(...frontendIR.nodes);
    allEdges.push(...frontendIR.edges);
  }

  // TRACE-025 combines existing evidence; it does not discover relationships.
  // This input contract supplies no authoritative cross-boundary mapping.
  // Names, paths, and confirmed endpoints cannot establish a new edge.

  const manifest = buildLanguageNeutralIR({
    repositoryRoot,
    git: effectiveGit,
    nodes: allNodes,
    edges: allEdges,
    evidence: {
      hasJavaIndex: Boolean(javaIndex),
      hasFrontendManifest: Boolean(frontendManifest),
      hasTopology: Boolean(topology)
    }
  });

  verifyLanguageNeutralIR(manifest, { requireClean: effectiveGit.isClean });
  return manifest;
}

export function findNodes(manifest, predicate) {
  if (!manifest || !Array.isArray(manifest.nodes)) return [];
  return manifest.nodes.filter(predicate);
}

export function findEdges(manifest, predicate) {
  if (!manifest || !Array.isArray(manifest.edges)) return [];
  return manifest.edges.filter(predicate);
}

export function tracePathInIR(manifest, startNodeId, endNodeId, options = {}) {
  if (!manifest || !Array.isArray(manifest.nodes) || !Array.isArray(manifest.edges)) {
    return { found: false, nodes: [], edges: [], reason: 'INVALID_MANIFEST' };
  }

  const nodeMap = new Map(manifest.nodes.map((n) => [n.id, n]));
  if (!nodeMap.has(startNodeId)) {
    return { found: false, nodes: [], edges: [], reason: 'START_NODE_NOT_FOUND' };
  }
  if (!nodeMap.has(endNodeId)) {
    return { found: false, nodes: [], edges: [], reason: 'END_NODE_NOT_FOUND' };
  }
  if (startNodeId === endNodeId) {
    return { found: true, nodes: [nodeMap.get(startNodeId)], edges: [] };
  }

  const direction = options.direction || 'forward'; // 'forward' | 'backward' | 'both'
  const adjacency = new Map();
  for (const n of manifest.nodes) {
    adjacency.set(n.id, []);
  }

  for (const edge of manifest.edges) {
    if (direction === 'forward' || direction === 'both') {
      adjacency.get(edge.from)?.push({ neighbor: edge.to, edge });
    }
    if (direction === 'backward' || direction === 'both') {
      adjacency.get(edge.to)?.push({ neighbor: edge.from, edge });
    }
  }

  // Deterministic BFS (sort neighbors by neighbor ID)
  for (const [_, list] of adjacency) {
    list.sort((a, b) => a.neighbor.localeCompare(b.neighbor, 'en'));
  }

  const queue = [startNodeId];
  const visited = new Set([startNodeId]);
  const parentEdge = new Map();
  const parentNode = new Map();

  let reached = false;
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === endNodeId) {
      reached = true;
      break;
    }
    for (const { neighbor, edge } of (adjacency.get(current) || [])) {
      if (!visited.has(neighbor)) {
        visited.add(neighbor);
        parentNode.set(neighbor, current);
        parentEdge.set(neighbor, edge);
        queue.push(neighbor);
      }
    }
  }

  if (!reached) {
    return { found: false, nodes: [], edges: [], reason: 'NO_PATH' };
  }

  const pathNodes = [];
  const pathEdges = [];
  let curr = endNodeId;

  while (curr !== startNodeId) {
    pathNodes.unshift(nodeMap.get(curr));
    const edge = parentEdge.get(curr);
    pathEdges.unshift(edge);
    curr = parentNode.get(curr);
  }
  pathNodes.unshift(nodeMap.get(startNodeId));

  return {
    found: true,
    nodes: pathNodes,
    edges: pathEdges
  };
}
