import { deriveCrossLanguageEvidence } from './derive-evidence.js';
import {
  verifyPolyglotBetaResult
} from '../../polyglot-beta/src/index.js';
import {
  CROSS_LANGUAGE_CONTRACT_ERROR_CODES
} from './errors.js';
import {
  CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION,
  SUPPORTED_CONTRACT_TYPES,
  HEX_40,
  HEX_64,
  fail,
  canonicalJson,
  sha256,
  scanForSecrets,
  assertNoHostPaths,
  assertNoSourceBody,
  safeRelativePath,
  exactKeys
} from './manifest.js';
import {
  parseOpenApiContract
} from './openapi-parser.js';

const ALLOWED_RESULT_ENVELOPE_KEYS = new Set([
  'schemaVersion',
  'repositoryRootIdentity',
  'git',
  'contracts',
  'polyglot',
  'crossLanguageEvidence',
  'aggregateSha256'
]);

const ALLOWED_CONTRACT_SUMMARY_KEYS = new Set([
  'contractId',
  'contractFile',
  'contractSha256',
  'contractType',
  'openapiVersion',
  'title',
  'contractVersion',
  'operationCount'
]);

const ALLOWED_EVIDENCE_KEYS = new Set([
  'contractNodes',
  'crossLanguageEdges',
  'bindings',
  'counts'
]);

const ALLOWED_COUNTS_KEYS = new Set([
  'contractCount',
  'contractNodeCount',
  'crossLanguageEdgeCount',
  'confirmedBindingCount'
]);

export async function verifyCrossLanguageContractResult(
  result,
  { adapterRegistry, verifierRegistry, context }
) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
      'Cross-language contract result envelope required.'
    );
  }

  try { result = structuredClone(result); }
  catch { fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID, 'Result snapshot failed.'); }
  exactKeys(result, ALLOWED_RESULT_ENVELOPE_KEYS);

  if (result.schemaVersion !== CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.VERSION_UNSUPPORTED,
      'Unsupported Cross-Language Contracts format version.'
    );
  }

  if (!context || typeof context !== 'object') {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID, 'Analysis context is required.');
  }

  const expectedRoot = safeRelativePath(context.repositoryRootIdentity || '.');
  if (result.repositoryRootIdentity !== expectedRoot) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.REPOSITORY_MISMATCH,
      'Repository identity mismatch.'
    );
  }

  if (
    !result.git ||
    !HEX_40.test(result.git.commitHash || '') ||
    result.git.isClean !== true
  ) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.GIT_MISMATCH,
      'Exact clean Git identity required in result.'
    );
  }

  if (
    result.git.commitHash !== context.git?.commitHash ||
    context.git?.isClean !== true
  ) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.GIT_MISMATCH,
      'Result Git identity does not match verification context.'
    );
  }

  exactKeys(result.git, new Set(['commitHash', 'isClean']));

  // Verify aggregate checksum first
  const { aggregateSha256, ...payload } = result;
  if (!HEX_64.test(aggregateSha256 || '')) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID, 'Valid aggregate SHA-256 required.');
  }

  const computedHash = sha256(canonicalJson(payload));
  if (computedHash !== aggregateSha256) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED,
      'Aggregate SHA-256 checksum does not match content.'
    );
  }

  scanForSecrets(result);
  assertNoHostPaths(result);

  // Deeply verify underlying polyglot result via TRACE-030 verifier
  if (!result.polyglot || typeof result.polyglot !== 'object') {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
      'Missing polyglot result in contract envelope.'
    );
  }

  try {
    await verifyPolyglotBetaResult(result.polyglot, {
      adapterRegistry,
      verifierRegistry,
      context
    });
  } catch {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_REJECTED,
      'Underlying polyglot reconstruction or independent verification failed.');
  }

  // Validate contracts summary and re-read contract files
  if (!Array.isArray(result.contracts) || result.contracts.length === 0) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
      'Contracts must be a non-empty array.'
    );
  }

  const collectedSourceBodies = [];
  const parsedContracts = [];

  const seenIds = new Set();
  const seenFiles = new Set();
  const sortedContracts = [...result.contracts].sort((a, b) =>
    String(a.contractId).localeCompare(String(b.contractId), 'en'));
  if (canonicalJson(sortedContracts) !== canonicalJson(result.contracts)) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED, 'Noncanonical contract order.');
  }

  for (const c of result.contracts) {
    exactKeys(c, ALLOWED_CONTRACT_SUMMARY_KEYS);

    if (typeof c.contractId !== 'string' || !c.contractId.trim() ||
        c.contractId !== c.contractId.trim() || seenIds.has(c.contractId)) {
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED, 'Invalid or duplicate contract identity.');
    }
    seenIds.add(c.contractId);
    const safeFile = safeRelativePath(c.contractFile);
    if (seenFiles.has(safeFile)) {
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED, 'Duplicate contract file.');
    }
    seenFiles.add(safeFile);
    if (c.contractFile !== safeFile) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.PATH_INVALID,
        'Contract file is not a safe relative path.'
      );
    }

    if (!SUPPORTED_CONTRACT_TYPES.includes(c.contractType)) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
        'Unsupported contractType.'
      );
    }

    let rawContent;
    try {
      rawContent = await context.readSource(safeFile);
    } catch {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.FILE_MISSING,
        'Contract file unreadable.'
      );
    }

    collectedSourceBodies.push(rawContent);
    const contentSha256 = sha256(rawContent);

    if (c.contractSha256 !== contentSha256) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.HASH_MISMATCH,
        'Contract SHA-256 mismatch.'
      );
    }

    scanForSecrets(rawContent.toString('utf8'));
    assertNoHostPaths(rawContent.toString('utf8'));
    const parsed = parseOpenApiContract(rawContent);
    if (parsed.operations.length !== c.operationCount ||
        parsed.openapiVersion !== c.openapiVersion || parsed.title !== c.title ||
        parsed.contractVersion !== c.contractVersion) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED,
        'Contract parsed summary mismatch.'
      );
    }

    parsedContracts.push({
      contractId: c.contractId,
      contractFile: safeFile,
      contractSha256: contentSha256,
      contractType: c.contractType,
      operations: parsed.operations
    });
  }

  // Validate crossLanguageEvidence structure
  if (!result.crossLanguageEvidence || typeof result.crossLanguageEvidence !== 'object') {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
      'Missing crossLanguageEvidence in result.'
    );
  }

  exactKeys(result.crossLanguageEvidence, ALLOWED_EVIDENCE_KEYS);
  exactKeys(result.crossLanguageEvidence.counts, ALLOWED_COUNTS_KEYS);

  const {
    contractNodes,
    crossLanguageEdges,
    bindings
  } = result.crossLanguageEvidence;

  if (!Array.isArray(contractNodes) || !Array.isArray(crossLanguageEdges) || !Array.isArray(bindings)) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
      'Contract nodes, edges, and bindings must be arrays.'
    );
  }

  // Reconstruct every derived field from trusted child evidence and contract bytes.
  // Canonical equality includes arrays/order, IDs, payload fields and counts;
  // an attacker-recomputed aggregate hash cannot certify changed evidence.
  const expectedEvidence = deriveCrossLanguageEvidence({
    polyglot: result.polyglot, parsedContracts, git: context.git
  });
  if (canonicalJson(result.crossLanguageEvidence) !== canonicalJson(expectedEvidence)) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_TAMPERED,
      'Derived contract evidence does not match independently reconstructed evidence.');
  }

  assertNoSourceBody(result, collectedSourceBodies);

  return Object.freeze({
    valid: true,
    aggregateSha256: result.aggregateSha256,
    contractCount: result.contracts.length,
    contractNodeCount: contractNodes.length,
    crossLanguageEdgeCount: crossLanguageEdges.length,
    confirmedBindingCount: bindings.length
  });
}
