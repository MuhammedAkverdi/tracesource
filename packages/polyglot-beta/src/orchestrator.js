import {
  createLanguageAnalysisContext,
  runLanguageAdapter,
  verifyLanguageAdapterResult
} from '../../language-adapter-sdk/src/index.js';
import {
  POLYGLOT_BETA_ERROR_CODES,
  PolyglotBetaError
} from './errors.js';
import {
  POLYGLOT_BETA_FORMAT_VERSION,
  SUPPORTED_POLYGLOT_LANGUAGES,
  LANGUAGE_EXTENSIONS,
  EXPECTED_ADAPTERS,
  EXPECTED_VERIFIERS,
  HEX_40,
  fail,
  canonicalJson,
  sha256,
  deepFreeze,
  scanForSecrets,
  assertNoSourceBody,
  assertNoHostPaths,
  safeRelativePath,
  exactKeys,
  canonicalLanguageConfiguration
} from './manifest.js';

const ALLOWED_TARGET_KEYS = new Set([
  'languageId',
  'adapterId',
  'verifierId',
  'sourceFiles',
  'configuration'
]);

function getFileExtension(file) {
  const lastDot = file.lastIndexOf('.');
  return lastDot === -1 ? '' : file.slice(lastDot).toLowerCase();
}

export async function runPolyglotBetaAnalysis({
  targets,
  adapterRegistry,
  verifierRegistry,
  context
}) {
  if (!targets || !Array.isArray(targets)) {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Targets must be an array.');
  }

  if (targets.length < 2) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.LANGUAGE_COUNT,
      'Polyglot Beta requires at least two distinct supported languages.'
    );
  }

  if (!adapterRegistry || typeof adapterRegistry.get !== 'function') {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Adapter registry is required.');
  }

  if (!verifierRegistry || typeof verifierRegistry.get !== 'function') {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Verifier registry is required.');
  }

  if (!context || typeof context !== 'object') {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Analysis context is required.');
  }

  const root = safeRelativePath(context.repositoryRootIdentity || '.');

  if (
    !context.git ||
    !HEX_40.test(context.git.commitHash || '') ||
    typeof context.git.isClean !== 'boolean'
  ) {
    fail(POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH, 'Exact Git identity is required.');
  }

  if (context.git.isClean !== true) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH,
      'Dirty repositories cannot produce exact polyglot evidence.'
    );
  }

  if (typeof context.readSource !== 'function') {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Read-only source reader is required.');
  }

  const seenLanguages = new Set();
  const seenSourceFiles = new Set();
  const validatedTargets = [];

  for (const target of targets) {
    exactKeys(target, ALLOWED_TARGET_KEYS);

    if (!SUPPORTED_POLYGLOT_LANGUAGES.includes(target.languageId)) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.UNSUPPORTED_LANGUAGE,
        'Unsupported polyglot language.'
      );
    }

    if (seenLanguages.has(target.languageId)) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.DUPLICATE_LANGUAGE,
        'Duplicate language target.'
      );
    }
    seenLanguages.add(target.languageId);

    const expectedAdapter = EXPECTED_ADAPTERS[target.languageId];
    if (target.adapterId !== expectedAdapter) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH,
        'Target adapter ID mismatch.'
      );
    }

    const adapterInstance = adapterRegistry.get(target.adapterId);
    if (!adapterInstance) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.UNKNOWN_ADAPTER,
        'Exact registered adapter not found.'
      );
    }

    const expectedVerifier = EXPECTED_VERIFIERS[target.languageId];
    if (target.verifierId !== expectedVerifier) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH,
        'Target verifier ID mismatch.'
      );
    }

    const verifierInstance = verifierRegistry.get(target.verifierId);
    if (!verifierInstance) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.UNKNOWN_VERIFIER,
        'Exact registered verifier not found.'
      );
    }

    if (!Array.isArray(target.sourceFiles) || target.sourceFiles.length === 0) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.INVALID,
        'Target must specify at least one source file.'
      );
    }

    const targetExtensions = LANGUAGE_EXTENSIONS[target.languageId];
    const normalizedFiles = [];

    for (const rawFile of target.sourceFiles) {
      const file = safeRelativePath(rawFile);
      const ext = getFileExtension(file);

      if (!targetExtensions.includes(ext)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.SOURCE_OWNERSHIP,
          'Source extension does not belong to target language.'
        );
      }

      if (seenSourceFiles.has(file)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.SOURCE_OVERLAP,
          'Source file overlaps across language targets.'
        );
      }
      seenSourceFiles.add(file);
      normalizedFiles.push(file);
    }

    scanForSecrets(target.configuration);
    const configuration = canonicalLanguageConfiguration(target.languageId, target.configuration);

    validatedTargets.push({
      languageId: target.languageId,
      adapterId: target.adapterId,
      verifierId: target.verifierId,
      sourceFiles: normalizedFiles.sort((a, b) => a.localeCompare(b, 'en')),
      configuration
    });
  }

  if (seenLanguages.size < 2) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.LANGUAGE_COUNT,
      'Polyglot Beta requires at least two distinct supported languages.'
    );
  }

  // Canonical ordering: sort targets alphabetically by languageId
  const sortedTargets = [...validatedTargets].sort((a, b) =>
    a.languageId.localeCompare(b.languageId, 'en')
  );

  const collectedSourceBodies = [];
  const trackedReadSource = async (file) => {
    const bytes = await context.readSource(file);
    collectedSourceBodies.push(bytes);
    return bytes;
  };

  const childResults = {};
  const targetSummaries = [];

  for (const target of sortedTargets) {
    const childContext = createLanguageAnalysisContext({
      repositoryRootIdentity: root,
      git: { commitHash: context.git.commitHash, isClean: true },
      configuration: {
        ...(target.configuration || {}),
        sourceFiles: [...target.sourceFiles]
      },
      readSource: trackedReadSource
    });

    let childResult;
    try {
      childResult = await runLanguageAdapter({
        registry: adapterRegistry,
        adapterId: target.adapterId,
        context: childContext,
        verifierRegistry,
        verifierId: target.verifierId
      });
    } catch (err) {
      throw new PolyglotBetaError(
        POLYGLOT_BETA_ERROR_CODES.CHILD_FAILURE,
        'Child analysis failed.'
      );
    }

    try {
      await verifyLanguageAdapterResult(childResult, {
        registry: adapterRegistry,
        context: childContext,
        verifierRegistry
      });
    } catch (err) {
      throw new PolyglotBetaError(
        POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED,
        'Child verification rejected.'
      );
    }

    // Invariant: each child result must belong strictly to target.languageId
    if (childResult.descriptor.languageId !== target.languageId) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED,
        'Child result language mismatch.'
      );
    }

    for (const node of childResult.ir.nodes) {
      if (node.languageId !== target.languageId) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.CROSS_LANGUAGE_EDGE,
          'Child IR node language mismatch.'
        );
      }
    }

    const candidateCount = childResult.candidates.length;
    const confirmedCandidateCount = childResult.candidates.filter(
      (c) => c.verificationState === 'CONFIRMED'
    ).length;
    const nodeCount = childResult.ir.nodes.length;
    const confirmedNodeCount = childResult.ir.nodes.filter(
      (n) => n.verificationState === 'CONFIRMED'
    ).length;
    const edgeCount = childResult.ir.edges.length;
    const confirmedEdgeCount = childResult.ir.edges.filter(
      (e) => e.verificationState === 'CONFIRMED'
    ).length;

    targetSummaries.push({
      languageId: target.languageId,
      adapterId: target.adapterId,
      adapterVersion: childResult.descriptor.adapterVersion,
      verifierId: target.verifierId,
      verifierVersion: childResult.verifier.verifierVersion,
      sourceFiles: [...target.sourceFiles],
      configuration: target.configuration && Object.keys(target.configuration).length > 0
        ? { ...target.configuration }
        : null,
      resultSha256: childResult.resultSha256,
      irSha256: childResult.ir.irSha256,
      counts: {
        candidateCount,
        confirmedCandidateCount,
        nodeCount,
        confirmedNodeCount,
        edgeCount,
        confirmedEdgeCount
      }
    });

    childResults[target.languageId] = childResult;
  }

  // Cross-language edge safety check across all child IRs
  const allNodeIdsByLanguage = new Map();
  for (const [lang, child] of Object.entries(childResults)) {
    allNodeIdsByLanguage.set(lang, new Set(child.ir.nodes.map((n) => n.id)));
  }

  for (const [lang, child] of Object.entries(childResults)) {
    const ownNodeIds = allNodeIdsByLanguage.get(lang);
    for (const edge of child.ir.edges) {
      if (!ownNodeIds.has(edge.from) || !ownNodeIds.has(edge.to)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.CROSS_LANGUAGE_EDGE,
          'Cross-language relation detected in child IR.'
        );
      }
    }
  }

  const participatingLanguages = sortedTargets.map((t) => t.languageId);

  const manifestPayload = {
    schemaVersion: POLYGLOT_BETA_FORMAT_VERSION,
    repositoryRootIdentity: root,
    git: {
      commitHash: context.git.commitHash,
      isClean: true
    },
    participatingLanguages,
    targets: targetSummaries,
    childResults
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
