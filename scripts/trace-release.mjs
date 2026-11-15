import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { buildTraceJsRelease, verifyTraceJsRelease, ReleaseError } from './trace-js-release.mjs';
import { buildTraceJvmRelease, verifyTraceJvmRelease, JvmReleaseError } from './trace-jvm-release.mjs';
import { buildTraceOperatorRelease, verifyTraceOperatorRelease, OperatorReleaseError } from './trace-operator-release.mjs';

const HEX_40 = /^[a-f0-9]{40}$/u;
const HEX_64 = /^[a-f0-9]{64}$/u;

export class TraceReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TraceReleaseError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new TraceReleaseError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function exactJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function getGitIdentity(repositoryRoot) {
  const headResult = spawnSync('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (headResult.status !== 0 || !HEX_40.test(headResult.stdout.trim())) {
    fail('ERR_RELEASE_GIT_IDENTITY', 'Repository HEAD is not a valid 40-character Git commit hash.');
  }
  const head = headResult.stdout.trim();

  const statusResult = spawnSync('git', ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (statusResult.status !== 0) {
    fail('ERR_RELEASE_GIT_IDENTITY', 'git status failed.');
  }
  if (statusResult.stdout.trim().length > 0) {
    fail('ERR_RELEASE_REPOSITORY_DIRTY', 'Repository contains uncommitted changes.');
  }
  return head;
}

export function verifyTraceRelease({ repositoryRoot, releaseDirectory }) {
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const canonicalReleaseDirectory = realpathSync(resolve(releaseDirectory));

  const manifestPath = join(canonicalReleaseDirectory, 'trace-release-manifest.json');
  if (!existsSync(manifestPath)) {
    fail('ERR_RELEASE_MANIFEST', 'TRACE root release manifest does not exist.');
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    fail('ERR_RELEASE_MANIFEST', 'TRACE root release manifest is not valid JSON.');
  }

  const expectedHead = getGitIdentity(canonicalRepositoryRoot);

  if (
    !manifest
    || manifest.schemaVersion !== '1.0.0'
    || manifest.traceVersion !== '1.0.0'
    || !manifest.git
    || manifest.git.commitHash !== expectedHead
    || manifest.git.isClean !== true
    || !Array.isArray(manifest.artifacts)
    || !exactJson(Object.keys(manifest).sort(), ['artifacts', 'git', 'schemaVersion', 'traceVersion'])
    || !exactJson(Object.keys(manifest.git).sort(), ['commitHash', 'isClean'])
  ) {
    fail('ERR_RELEASE_MANIFEST', 'TRACE root release manifest format or git identity is invalid.');
  }

  // Child manifests must verify against repository contract
  let jsManifest;
  try {
    jsManifest = verifyTraceJsRelease({ repositoryRoot: canonicalRepositoryRoot, releaseDirectory: canonicalReleaseDirectory });
  } catch (error) {
    fail(error.code || 'ERR_RELEASE_CHILD_INTEGRITY', `JavaScript release verification failed: ${error.message}`);
  }

  let jvmManifest;
  try {
    jvmManifest = verifyTraceJvmRelease({ repositoryRoot: canonicalRepositoryRoot, releaseDirectory: canonicalReleaseDirectory });
  } catch (error) {
    fail(error.code || 'ERR_RELEASE_CHILD_INTEGRITY', `JVM release verification failed: ${error.message}`);
  }

  let operatorManifest;
  try {
    operatorManifest = verifyTraceOperatorRelease({ repositoryRoot: canonicalRepositoryRoot, releaseDirectory: canonicalReleaseDirectory });
  } catch (error) {
    fail(error.code || 'ERR_RELEASE_CHILD_INTEGRITY', `Operator release verification failed: ${error.message}`);
  }

  // Ensure child manifests agree with root git commit
  if (
    jsManifest.traceSourceCommit !== expectedHead
    || jvmManifest.traceSourceCommit !== expectedHead
    || operatorManifest.traceSourceCommit !== expectedHead
  ) {
    fail('ERR_RELEASE_GIT_IDENTITY', 'Child release manifests TRACE source commit does not match repository HEAD.');
  }

  // Construct the canonical expected root artifact array exclusively from verified child manifests
  const expectedArtifacts = [];

  for (const item of jsManifest.artifacts) {
    expectedArtifacts.push({
      name: item.packageName,
      category: 'javascript',
      artifactFilename: item.artifactFilename,
      sha256: item.sha256,
      contentSha256: item.contentSha256
    });
  }

  for (const item of jvmManifest.artifacts) {
    expectedArtifacts.push({
      name: item.coordinates,
      category: 'jvm',
      artifactFilename: item.artifactFilename,
      sha256: item.sha256,
      contentSha256: item.contentSha256
    });
  }

  for (const item of operatorManifest.artifacts) {
    expectedArtifacts.push({
      name: item.name,
      category: 'operator',
      artifactFilename: item.artifactFilename,
      sha256: item.sha256,
      contentSha256: item.contentSha256
    });
  }

  expectedArtifacts.sort((left, right) => left.artifactFilename.localeCompare(right.artifactFilename, 'en'));

  if (manifest.artifacts.length !== expectedArtifacts.length) {
    fail('ERR_RELEASE_MANIFEST', `Root manifest artifact count mismatch: expected ${expectedArtifacts.length}, got ${manifest.artifacts.length}`);
  }

  for (let i = 0; i < expectedArtifacts.length; i++) {
    const actual = manifest.artifacts[i];
    const expected = expectedArtifacts[i];

    if (
      !actual
      || actual.name !== expected.name
      || actual.category !== expected.category
      || actual.artifactFilename !== expected.artifactFilename
      || actual.sha256 !== expected.sha256
      || actual.contentSha256 !== expected.contentSha256
      || !exactJson(Object.keys(actual).sort(), ['artifactFilename', 'category', 'contentSha256', 'name', 'sha256'])
    ) {
      fail('ERR_RELEASE_MANIFEST', `Root manifest artifact entry mismatch at index ${i}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }

    const artifactPath = join(canonicalReleaseDirectory, expected.artifactFilename);
    if (!existsSync(artifactPath)) {
      fail('ERR_RELEASE_ARTIFACT_MISSING', `TRACE release artifact missing from disk: ${expected.artifactFilename}`);
    }

    const actualHash = sha256(readFileSync(artifactPath));
    if (actualHash !== expected.sha256) {
      fail('ERR_RELEASE_ARTIFACT_HASH', `SHA-256 mismatch for ${expected.artifactFilename}: expected ${expected.sha256}, got ${actualHash}`);
    }
  }

  // Verify exact release directory inventory (no undeclared files, no directories)
  const expectedEntries = new Set([
    ...expectedArtifacts.map((a) => a.artifactFilename),
    'trace-js-release-manifest.json',
    'trace-jvm-release-manifest.json',
    'trace-operator-release-manifest.json',
    'trace-release-manifest.json'
  ]);

  const actualEntries = readdirSync(canonicalReleaseDirectory, { withFileTypes: true });

  for (const entry of actualEntries) {
    if (entry.isDirectory()) {
      fail('ERR_RELEASE_UNEXPECTED_ENTRY', `Unexpected directory in release directory: ${entry.name}`);
    }
    if (!expectedEntries.has(entry.name)) {
      fail('ERR_RELEASE_UNEXPECTED_ENTRY', `Unexpected undeclared file in release directory: ${entry.name}`);
    }
  }

  if (actualEntries.length !== expectedEntries.size) {
    fail('ERR_RELEASE_INVENTORY_MISMATCH', `Release directory entry count mismatch: expected ${expectedEntries.size}, found ${actualEntries.length}`);
  }

  return manifest;
}

export function buildTraceRelease({ repositoryRoot, outputDirectory }) {
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const requestedOutput = resolve(outputDirectory);
  if (existsSync(requestedOutput)) {
    fail('ERR_RELEASE_OUTPUT_EXISTS', 'TRACE release output already exists.');
  }

  const traceSourceCommit = getGitIdentity(canonicalRepositoryRoot);

  mkdirSync(dirname(requestedOutput), { recursive: true });
  const stagingDirectory = join(dirname(requestedOutput), `.trace-release-${randomUUID()}`);
  let published = false;

  try {
    mkdirSync(stagingDirectory, { recursive: false });

    const jsStaging = join(stagingDirectory, '.js-stage');
    const jvmStaging = join(stagingDirectory, '.jvm-stage');
    const opStaging = join(stagingDirectory, '.op-stage');

    // 1. Build JS artifacts
    const jsManifest = buildTraceJsRelease({
      repositoryRoot: canonicalRepositoryRoot,
      outputDirectory: jsStaging
    });

    // 2. Build JVM artifacts
    const jvmManifest = buildTraceJvmRelease({
      repositoryRoot: canonicalRepositoryRoot,
      outputDirectory: jvmStaging
    });

    // 3. Build Operator artifacts
    const operatorManifest = buildTraceOperatorRelease({
      repositoryRoot: canonicalRepositoryRoot,
      outputDirectory: opStaging
    });

    // Move all artifacts and child manifests from sub-stages into stagingDirectory
    const jsFiles = readdirSync(jsStaging);
    for (const file of jsFiles) {
      renameSync(join(jsStaging, file), join(stagingDirectory, file));
    }
    rmSync(jsStaging, { recursive: true, force: true });

    const jvmFiles = readdirSync(jvmStaging);
    for (const file of jvmFiles) {
      renameSync(join(jvmStaging, file), join(stagingDirectory, file));
    }
    rmSync(jvmStaging, { recursive: true, force: true });

    const opFiles = readdirSync(opStaging);
    for (const file of opFiles) {
      renameSync(join(opStaging, file), join(stagingDirectory, file));
    }
    rmSync(opStaging, { recursive: true, force: true });

    // Check that Git identity remained intact
    if (getGitIdentity(canonicalRepositoryRoot) !== traceSourceCommit) {
      fail('ERR_RELEASE_GIT_IDENTITY', 'TRACE source identity changed during release generation.');
    }

    // Collect and map all artifacts
    const allArtifacts = [];

    for (const item of jsManifest.artifacts) {
      allArtifacts.push({
        name: item.packageName,
        category: 'javascript',
        artifactFilename: item.artifactFilename,
        sha256: item.sha256,
        contentSha256: item.contentSha256
      });
    }

    for (const item of jvmManifest.artifacts) {
      allArtifacts.push({
        name: item.coordinates,
        category: 'jvm',
        artifactFilename: item.artifactFilename,
        sha256: item.sha256,
        contentSha256: item.contentSha256
      });
    }

    for (const item of operatorManifest.artifacts) {
      allArtifacts.push({
        name: item.name,
        category: 'operator',
        artifactFilename: item.artifactFilename,
        sha256: item.sha256,
        contentSha256: item.contentSha256
      });
    }

    // Sort deterministically by artifactFilename
    allArtifacts.sort((left, right) => left.artifactFilename.localeCompare(right.artifactFilename, 'en'));

    const rootManifest = {
      schemaVersion: '1.0.0',
      traceVersion: '1.0.0',
      git: {
        commitHash: traceSourceCommit,
        isClean: true
      },
      artifacts: allArtifacts
    };

    writeFileSync(
      join(stagingDirectory, 'trace-release-manifest.json'),
      `${JSON.stringify(rootManifest, null, 2)}\n`,
      'utf8'
    );

    // Atomic move
    renameSync(stagingDirectory, requestedOutput);
    published = true;

    // Verify root release
    verifyTraceRelease({
      repositoryRoot: canonicalRepositoryRoot,
      releaseDirectory: requestedOutput
    });

    return rootManifest;
  } catch (error) {
    if (published && existsSync(requestedOutput)) {
      rmSync(requestedOutput, { recursive: true, force: true });
    }
    throw error;
  } finally {
    if (existsSync(stagingDirectory)) {
      rmSync(stagingDirectory, { recursive: true, force: true });
    }
  }
}