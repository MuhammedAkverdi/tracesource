import { deriveCrossLanguageEvidence } from './derive-evidence.js';
import {
  runPolyglotBetaAnalysis,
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
  deepFreeze,
  scanForSecrets,
  assertNoSourceBody,
  assertNoHostPaths,
  safeRelativePath,
  exactKeys
} from './manifest.js';
import {
  parseOpenApiContract
} from './openapi-parser.js';

const ALLOWED_CONTRACT_SPEC_KEYS = new Set([
  'contractId',
  'contractFile',
  'contractSha256',
  'contractType'
]);

export async function runCrossLanguageContractAnalysis({
  targets,
  contracts,
  adapterRegistry,
  verifierRegistry,
  context,
  polyglotResult = null
}) {
  if (!contracts || !Array.isArray(contracts) || contracts.length === 0) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
      'At least one contract specification is required.'
    );
  }

  if (!context || typeof context !== 'object') {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID, 'Analysis context is required.');
  }

  const root = safeRelativePath(context.repositoryRootIdentity || '.');

  if (
    !context.git ||
    !HEX_40.test(context.git.commitHash || '') ||
    typeof context.git.isClean !== 'boolean'
  ) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.GIT_MISMATCH, 'Exact clean Git identity is required.');
  }

  if (context.git.isClean !== true) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.GIT_MISMATCH,
      'Dirty repositories cannot produce exact contract evidence.'
    );
  }

  if (typeof context.readSource !== 'function') {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID, 'Read-only source reader is required.');
  }

  // Validate contract specifications
  const seenContractIds = new Set();
  const seenContractFiles = new Set();
  const validatedContracts = [];

  for (const c of contracts) {
    exactKeys(c, ALLOWED_CONTRACT_SPEC_KEYS);

    if (typeof c.contractId !== 'string' || c.contractId.trim() === '') {
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID, 'Valid contractId required.');
    }
    const contractId = c.contractId.trim();
    if (seenContractIds.has(contractId)) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.DUPLICATE_CONTRACT,
        'Duplicate contractId.'
      );
    }
    seenContractIds.add(contractId);

    const safeFile = safeRelativePath(c.contractFile);
    if (seenContractFiles.has(safeFile)) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.DUPLICATE_CONTRACT,
        'Duplicate contractFile.'
      );
    }
    seenContractFiles.add(safeFile);

    const contractType = c.contractType || 'openapi';
    if (!SUPPORTED_CONTRACT_TYPES.includes(contractType)) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.INVALID,
        'Unsupported contractType.'
      );
    }

    if (c.contractSha256 !== undefined && !HEX_64.test(c.contractSha256)) {
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.HASH_MISMATCH, 'Invalid contractSha256.');
    }

    validatedContracts.push({
      contractId,
      contractFile: safeFile,
      contractSha256: c.contractSha256 || null,
      contractType
    });
  }

  // Canonical sort of contracts by contractId
  validatedContracts.sort((a, b) => a.contractId.localeCompare(b.contractId, 'en'));

  // Load and parse all contracts
  const collectedSourceBodies = [];
  const parsedContracts = [];

  for (const c of validatedContracts) {
    let rawContent;
    try {
      rawContent = await context.readSource(c.contractFile);
    } catch {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.FILE_MISSING,
        'Contract file not found.'
      );
    }

    collectedSourceBodies.push(rawContent);
    const contentSha256 = sha256(rawContent);

    if (c.contractSha256 && c.contractSha256 !== contentSha256) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.HASH_MISMATCH,
        'Contract SHA-256 mismatch.'
      );
    }

    scanForSecrets(rawContent.toString('utf8'));
    assertNoHostPaths(rawContent.toString('utf8'));

    const parsed = parseOpenApiContract(rawContent);

    parsedContracts.push({
      contractId: c.contractId,
      contractFile: c.contractFile,
      contractSha256: contentSha256,
      contractType: c.contractType,
      openapiVersion: parsed.openapiVersion,
      title: parsed.title,
      contractVersion: parsed.contractVersion,
      operations: parsed.operations
    });
  }

  // Obtain or verify polyglot analysis
  let polyglot;
  if (polyglotResult !== null) {
    // Snapshot caller-owned input before asynchronous deep verification.
    try {
      polyglot = structuredClone(polyglotResult);
      await verifyPolyglotBetaResult(polyglot, { adapterRegistry, verifierRegistry, context });
    } catch {
      fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.CHILD_REJECTED,
        'Supplied polyglot reconstruction or independent verification failed.');
    }
  } else {
    polyglot = await runPolyglotBetaAnalysis({
      targets,
      adapterRegistry,
      verifierRegistry,
      context
    });
  }

  const crossLanguageEvidence = deriveCrossLanguageEvidence({
    polyglot, parsedContracts, git: context.git
  });

  const manifestPayload = {
    schemaVersion: CROSS_LANGUAGE_CONTRACTS_FORMAT_VERSION,
    repositoryRootIdentity: root,
    git: {
      commitHash: context.git.commitHash,
      isClean: true
    },
    contracts: parsedContracts.map((c) => ({
      contractId: c.contractId,
      contractFile: c.contractFile,
      contractSha256: c.contractSha256,
      contractType: c.contractType,
      openapiVersion: c.openapiVersion,
      title: c.title,
      contractVersion: c.contractVersion,
      operationCount: c.operations.length
    })),
    polyglot: {
      schemaVersion: polyglot.schemaVersion,
      repositoryRootIdentity: polyglot.repositoryRootIdentity,
      git: {
        commitHash: polyglot.git.commitHash,
        isClean: polyglot.git.isClean
      },
      participatingLanguages: [...polyglot.participatingLanguages],
      targets: polyglot.targets,
      childResults: polyglot.childResults,
      aggregateSha256: polyglot.aggregateSha256
    },
    crossLanguageEvidence
  };

  scanForSecrets(manifestPayload);
  assertNoHostPaths(manifestPayload);
  assertNoSourceBody(manifestPayload, collectedSourceBodies);

  const aggregateSha256 = sha256(canonicalJson(manifestPayload));

  return deepFreeze({
    ...manifestPayload,
    aggregateSha256
  });
}
