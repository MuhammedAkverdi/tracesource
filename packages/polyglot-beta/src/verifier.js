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
  HEX_64,
  fail,
  canonicalJson,
  sha256,
  scanForSecrets,
  assertNoHostPaths,
  assertNoSourceBody,
  safeRelativePath,
  exactKeys,
  canonicalLanguageConfiguration
} from './manifest.js';

const ALLOWED_AGGREGATE_KEYS = new Set([
  'schemaVersion',
  'repositoryRootIdentity',
  'git',
  'participatingLanguages',
  'targets',
  'childResults',
  'aggregateSha256'
]);

const ALLOWED_TARGET_SUMMARY_KEYS = new Set([
  'languageId',
  'adapterId',
  'adapterVersion',
  'verifierId',
  'verifierVersion',
  'sourceFiles',
  'configuration',
  'resultSha256',
  'irSha256',
  'counts'
]);

const ALLOWED_COUNTS_KEYS = new Set([
  'candidateCount',
  'confirmedCandidateCount',
  'nodeCount',
  'confirmedNodeCount',
  'edgeCount',
  'confirmedEdgeCount'
]);

const ALLOWED_GIT_KEYS = new Set([
  'commitHash',
  'isClean'
]);

function getFileExtension(file) {
  const lastDot = file.lastIndexOf('.');
  return lastDot === -1 ? '' : file.slice(lastDot).toLowerCase();
}

export async function verifyPolyglotBetaResult(
  result,
  { adapterRegistry, verifierRegistry, context }
) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Polyglot Beta result envelope required.');
  }

  exactKeys(result, ALLOWED_AGGREGATE_KEYS);

  if (result.schemaVersion !== POLYGLOT_BETA_FORMAT_VERSION) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.VERSION_UNSUPPORTED,
      'Unsupported Polyglot Beta format version.'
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

  const expectedRoot = safeRelativePath(context.repositoryRootIdentity || '.');
  if (result.repositoryRootIdentity !== expectedRoot) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.REPOSITORY_MISMATCH,
      'Repository identity mismatch.'
    );
  }

  if (!result.git || typeof result.git !== 'object' || Array.isArray(result.git)) {
    fail(POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH, 'Exact clean Git identity required in result.');
  }

  exactKeys(result.git, ALLOWED_GIT_KEYS);

  if (
    !HEX_40.test(result.git.commitHash || '') ||
    result.git.isClean !== true
  ) {
    fail(POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH, 'Exact clean Git identity required in result.');
  }

  if (
    result.git.commitHash !== context.git?.commitHash ||
    context.git?.isClean !== true
  ) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.GIT_MISMATCH,
      'Result Git identity does not match verification context.'
    );
  }

  // Verify aggregate checksum first
  const { aggregateSha256, ...payload } = result;
  if (!HEX_64.test(aggregateSha256 || '')) {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Valid aggregate SHA-256 required.');
  }

  const computedHash = sha256(canonicalJson(payload));
  if (computedHash !== aggregateSha256) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.HASH_MISMATCH,
      'Aggregate SHA-256 checksum does not match content.'
    );
  }

  scanForSecrets(result);
  assertNoHostPaths(result);

  // Validate participating languages
  if (
    !Array.isArray(result.participatingLanguages) ||
    result.participatingLanguages.length < 2
  ) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.LANGUAGE_COUNT,
      'Polyglot Beta result requires at least two participating languages.'
    );
  }

  const sortedLangs = [...result.participatingLanguages].sort((a, b) =>
    a.localeCompare(b, 'en')
  );
  if (canonicalJson(result.participatingLanguages) !== canonicalJson(sortedLangs)) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.INVALID,
      'Participating languages must be canonically sorted.'
    );
  }

  const seenLangs = new Set();
  for (const lang of result.participatingLanguages) {
    if (!SUPPORTED_POLYGLOT_LANGUAGES.includes(lang)) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.UNSUPPORTED_LANGUAGE,
        'Unsupported participating language.'
      );
    }
    if (seenLangs.has(lang)) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.DUPLICATE_LANGUAGE,
        'Duplicate participating language.'
      );
    }
    seenLangs.add(lang);
  }

  // Validate targets
  if (
    !Array.isArray(result.targets) ||
    result.targets.length !== result.participatingLanguages.length
  ) {
    fail(
      POLYGLOT_BETA_ERROR_CODES.INVALID,
      'Targets count must match participating languages count.'
    );
  }

  const seenSourceFiles = new Set();
  for (let i = 0; i < result.targets.length; i++) {
    const target = result.targets[i];
    exactKeys(target, ALLOWED_TARGET_SUMMARY_KEYS);

    if (target.languageId !== result.participatingLanguages[i]) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.INVALID,
        'Target language does not match participating languages order.'
      );
    }

    if (target.adapterId !== EXPECTED_ADAPTERS[target.languageId]) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH,
        'Target adapter mismatch.'
      );
    }

    if (target.verifierId !== EXPECTED_VERIFIERS[target.languageId]) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.LANGUAGE_MISMATCH,
        'Target verifier mismatch.'
      );
    }

    const expectedExts = LANGUAGE_EXTENSIONS[target.languageId];
    if (!Array.isArray(target.sourceFiles) || target.sourceFiles.length === 0) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.INVALID,
        'Target must have source files.'
      );
    }

    const sortedFiles = [...target.sourceFiles].sort((a, b) => a.localeCompare(b, 'en'));
    if (canonicalJson(target.sourceFiles) !== canonicalJson(sortedFiles)) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.INVALID,
        'Target sourceFiles must be in canonical sorted order.'
      );
    }

    const seenTargetFiles = new Set();
    for (const file of target.sourceFiles) {
      const safe = safeRelativePath(file);
      if (file !== safe) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.PATH_INVALID,
          'Source file is not a normalized repository-relative path.'
        );
      }
      if (seenTargetFiles.has(safe)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.INVALID,
          'Duplicate source file in target.'
        );
      }
      seenTargetFiles.add(safe);

      const ext = getFileExtension(safe);
      if (!expectedExts.includes(ext)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.SOURCE_OWNERSHIP,
          'Source file does not belong to target language.'
        );
      }
      if (seenSourceFiles.has(safe)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.SOURCE_OVERLAP,
          'Source file overlaps across targets.'
        );
      }
      seenSourceFiles.add(safe);
    }

    const canonicalConfiguration = canonicalLanguageConfiguration(target.languageId, target.configuration);
    if (canonicalJson(target.configuration) !== canonicalJson(canonicalConfiguration)) {
      fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Target configuration is not canonical.');
    }

    exactKeys(target.counts, ALLOWED_COUNTS_KEYS);
  }

  // Validate childResults
  if (
    !result.childResults ||
    typeof result.childResults !== 'object' ||
    Array.isArray(result.childResults)
  ) {
    fail(POLYGLOT_BETA_ERROR_CODES.INVALID, 'Child results must be an object.');
  }

  const childKeys = Object.keys(result.childResults).sort((a, b) =>
    a.localeCompare(b, 'en')
  );
  if (canonicalJson(childKeys) !== canonicalJson(sortedLangs)) {
    if (childKeys.some((k) => !seenLangs.has(k))) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.EXTRA_CHILD,
        'Child results contain unexpected extra child.'
      );
    }
    fail(
      POLYGLOT_BETA_ERROR_CODES.MISSING_CHILD,
      'Child results do not match participating languages.'
    );
  }

  // Re-verify every child result using existing SDK verification
  const allNodeIdsByLanguage = new Map();
  const collectedSourceBodies = [];
  const trackedReadSource = async (file) => {
    let bytes;
    try { bytes = await context.readSource(file); }
    catch { fail(POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED, 'Source snapshot unavailable.'); }
    collectedSourceBodies.push(bytes);
    return bytes;
  };

  // Deterministically collect all target source bytes for deep privacy oracle
  for (const target of result.targets) {
    for (const file of target.sourceFiles) {
      await trackedReadSource(file);
    }
  }

  for (const target of result.targets) {
    const child = result.childResults[target.languageId];
    if (!child) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.MISSING_CHILD,
        'Missing child result.'
      );
    }

    // Exact Child Authority Binding
    if (target.languageId !== child.descriptor?.languageId) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child descriptor language mismatch.'
      );
    }

    if (target.adapterId !== child.descriptor?.adapterId) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child adapterId mismatch.'
      );
    }

    if (target.adapterVersion !== child.descriptor?.adapterVersion) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child adapterVersion mismatch.'
      );
    }

    if (!child.verifier) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child verifier descriptor missing.'
      );
    }

    if (target.languageId !== child.verifier?.languageId) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child verifier language mismatch.'
      );
    }

    if (target.verifierId !== child.verifier?.verifierId) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child verifierId mismatch.'
      );
    }

    if (target.verifierVersion !== child.verifier?.verifierVersion) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child verifierVersion mismatch.'
      );
    }

    const adapterInstance = adapterRegistry.get(target.adapterId);
    if (!adapterInstance) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.UNKNOWN_ADAPTER,
        'Exact registered adapter not found.'
      );
    }

    if (target.adapterVersion !== adapterInstance.descriptor.adapterVersion) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Target adapterVersion does not match registered adapter.'
      );
    }

    const verifierInstance = verifierRegistry.get(target.verifierId);
    if (!verifierInstance) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.UNKNOWN_VERIFIER,
        'Exact registered verifier not found.'
      );
    }

    if (target.verifierVersion !== verifierInstance.descriptor.verifierVersion) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Target verifierVersion does not match registered verifier.'
      );
    }

    if (child.resultSha256 !== target.resultSha256) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child result hash mismatch.'
      );
    }

    if (child.ir?.irSha256 !== target.irSha256) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child IR hash mismatch.'
      );
    }

    const actualCounts = {
      candidateCount: child.candidates.length,
      confirmedCandidateCount: child.candidates.filter(
        (c) => c.verificationState === 'CONFIRMED'
      ).length,
      nodeCount: child.ir.nodes.length,
      confirmedNodeCount: child.ir.nodes.filter(
        (n) => n.verificationState === 'CONFIRMED'
      ).length,
      edgeCount: child.ir.edges.length,
      confirmedEdgeCount: child.ir.edges.filter(
        (e) => e.verificationState === 'CONFIRMED'
      ).length
    };

    if (canonicalJson(actualCounts) !== canonicalJson(target.counts)) {
      fail(
        POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED,
        'Child counts mismatch.'
      );
    }

    const childContext = createLanguageAnalysisContext({
      repositoryRootIdentity: expectedRoot,
      git: context.git,
      configuration: {
        ...(target.configuration || {}),
        sourceFiles: [...target.sourceFiles]
      },
      readSource: trackedReadSource
    });

    try {
      // Completeness/source-universe proof is separate from semantic truth.
      const reconstructed = await runLanguageAdapter({
        registry: adapterRegistry,
        adapterId: target.adapterId,
        verifierRegistry,
        verifierId: target.verifierId,
        context: childContext
      });
      if (canonicalJson(reconstructed) !== canonicalJson(child)) {
        fail(POLYGLOT_BETA_ERROR_CODES.CHILD_TAMPERED, 'Child does not match exact target analysis.');
      }
      await verifyLanguageAdapterResult(child, {
        registry: adapterRegistry,
        context: childContext,
        verifierRegistry
      });
    } catch (err) {
      throw new PolyglotBetaError(
        POLYGLOT_BETA_ERROR_CODES.CHILD_REJECTED,
        'Child reconstruction or independent SDK verification failed.'
      );
    }

    allNodeIdsByLanguage.set(
      target.languageId,
      new Set(child.ir.nodes.map((n) => n.id))
    );
  }

  // Cross-language relation verification
  for (const [lang, child] of Object.entries(result.childResults)) {
    const ownNodes = allNodeIdsByLanguage.get(lang);
    for (const edge of child.ir.edges) {
      if (!ownNodes.has(edge.from) || !ownNodes.has(edge.to)) {
        fail(
          POLYGLOT_BETA_ERROR_CODES.CROSS_LANGUAGE_EDGE,
          'Cross-language relation detected in child IR.'
        );
      }
    }
  }

  scanForSecrets(result);
  assertNoHostPaths(result);
  assertNoSourceBody(result, collectedSourceBodies);

  return Object.freeze({
    valid: true,
    aggregateSha256: result.aggregateSha256,
    participatingLanguages: [...result.participatingLanguages],
    targetCount: result.targets.length
  });
}
