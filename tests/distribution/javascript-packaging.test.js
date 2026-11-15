import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { verifyTraceJsRelease, ReleaseError } from '../../scripts/trace-js-release.mjs';

const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixtureFiles = [
  'distribution/javascript-packages.json',
  'scripts/build-trace-js-release.mjs',
  'scripts/trace-js-release.mjs',
  'packages/project-config/package.json',
  'packages/project-config/README.md',
  'packages/project-config/src/index.js',
  'packages/project-config/src/maven-build-graph.js',
  'packages/project-config/src/frontend-workspace.js',
  'packages/project-config/src/project-topology.js',
  'packages/project-config/src/multi-target.js',
  'packages/project-config/src/build-variants.js',
  'packages/project-config/src/enterprise-provenance.js',
  'packages/project-config/src/enterprise-pilot-acceptance.js',
  'packages/project-config/src/enterprise-pilot-evaluation.js',
  'packages/frontend-instrumenter/package.json',
  'packages/frontend-instrumenter/src/index.js',
  'packages/frontend-instrumenter/src/public.js',
  'packages/frontend-instrumenter/src/vite-plugin.js',
  'packages/evidence-model/package.json',
  'packages/evidence-model/src/index.js',
  'packages/evidence-model/src/language-neutral-ir.js',
  'packages/evidence-model/src/provenance.js',
  'packages/language-adapter-sdk/package.json',
  'packages/language-adapter-sdk/README.md',
  'packages/language-adapter-sdk/src/index.js',
  'packages/cli/package.json',
  'packages/cli/bin/trace.js',
  'packages/cli/src/index.js',
  'packages/cli/src/init.js',
  'packages/cli/src/validate.js',
  'packages/cli/src/analyze.js',
  'packages/cli/src/generate.js',
  'packages/cli/src/pilot.js'
];

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function git(repositoryRoot, args) {
  return execFileSync('git', ['-C', repositoryRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function writeFixtureFile(root, relativePath, contents) {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, contents, 'utf8');
}

function copyFixtureFile(root, relativePath) {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(traceRoot, relativePath), destination);
}

function createOwnedDirectory(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const ownershipId = randomUUID();
  writeFileSync(join(root, '.trace-012a-owner'), ownershipId, 'utf8');
  return { root, ownershipId, prefix };
}

function removeOwnedDirectory(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const canonicalRoot = realpathSync(fixture.root);
  const canonicalTemp = realpathSync(tmpdir());
  if (
    dirname(canonicalRoot).toLocaleLowerCase('en-US') !== canonicalTemp.toLocaleLowerCase('en-US')
    || !basename(canonicalRoot).startsWith(fixture.prefix)
    || readFileSync(join(canonicalRoot, '.trace-012a-owner'), 'utf8') !== fixture.ownershipId
  ) {
    throw new Error('Refusing to remove an unowned TRACE-012A fixture.');
  }
  rmSync(canonicalRoot, { recursive: true, force: true });
}

function createSourceFixture(label = '') {
  const fixture = createOwnedDirectory(`TRACE 012A İ source ${label} `);
  for (const relativePath of fixtureFiles) copyFixtureFile(fixture.root, relativePath);
  writeFixtureFile(fixture.root, '.gitignore', 'release*/\nnode_modules/\n');
  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE 012A Acceptance']);
  git(fixture.root, ['config', 'user.email', 'trace-012a@example.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'Create clean TRACE JavaScript package source']);
  return fixture;
}

function commitMutation(fixture, message) {
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', message]);
}

function runBuilder(repositoryRoot, outputDirectory) {
  return spawnSync(
    process.execPath,
    [
      join(repositoryRoot, 'scripts', 'build-trace-js-release.mjs'),
      '--repository-root', repositoryRoot,
      '--output', outputDirectory
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

function readManifest(releaseDirectory) {
  return JSON.parse(readFileSync(join(releaseDirectory, 'trace-js-release-manifest.json'), 'utf8'));
}

function packageArtifact(manifest, name) {
  const artifact = manifest.artifacts.find((item) => item.packageName === name);
  assert.ok(artifact, `Missing release artifact for ${name}`);
  return artifact;
}

function updateJson(path, update) {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  update(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function assertReleaseFailure(result, code) {
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, new RegExp(`\\[${code}\\]`, 'u'));
}

function assertNoLinksRecursively(root) {
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    const stat = lstatSync(current);
    assert.equal(stat.isSymbolicLink(), false, `Unexpected installed link: ${current}`);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(current)) pending.push(join(current, entry));
    }
  }
}

function runIsolatedInstall(releaseDirectory, traceSourceCommit) {
  const consumer = createOwnedDirectory('TRACE 012A İ consumer ');
  try {
    const manifest = readManifest(releaseDirectory);
    const archives = manifest.artifacts.map((artifact) => join(releaseDirectory, artifact.artifactFilename));
    writeFixtureFile(consumer.root, 'package.json', JSON.stringify({
      name: 'trace-012a-isolated-consumer',
      version: '1.0.0',
      private: true,
      type: 'module'
    }, null, 2) + '\n');
    writeFixtureFile(consumer.root, '.gitignore', 'node_modules/\n.npm-cache/\n');

    const npmArguments = [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--legacy-peer-deps',
        '--prefer-offline',
        ...archives
      ];
    const npmExecutable = process.platform === 'win32' ? process.execPath : 'npm';
    const commandArguments = process.platform === 'win32'
      ? [resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), ...npmArguments]
      : npmArguments;
    const install = spawnSync(
      npmExecutable,
      commandArguments,
      {
        cwd: consumer.root,
        encoding: 'utf8',
        env: { ...process.env, npm_config_cache: join(consumer.root, '.npm-cache') },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);

    for (const path of ['frontend', 'backend']) mkdirSync(join(consumer.root, path));
    writeFixtureFile(consumer.root, 'trace.config.json', `${JSON.stringify({
      version: '1.0.0',
      frontend: { root: 'frontend', strategy: 'vite' },
      backend: { root: 'backend', strategy: 'maven' },
      artifacts: { outputDir: 'trace-output' }
    }, null, 2)}\n`);
    writeFixtureFile(consumer.root, 'verify.mjs', `
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as projectConfig from 'project-config';
import * as frontendInstrumenter from '@trace/frontend-instrumenter';
import * as evidenceModel from 'evidence-model';
import * as cli from '@trace/cli';

const { loadConfig } = projectConfig;
const { traceInstrumenterPlugin } = frontendInstrumenter;
const { resolveTrace, verifyRuntimeProvenance } = evidenceModel;
const { traceInit, traceValidate, traceGenerate, CliError } = cli;
assert.deepEqual(Object.keys(projectConfig).sort(), [
  'ConfigError',
  'BUILD_VARIANT_ERROR_CODES',
  'BuildVariantError',
  'ERROR_CODES',
  'FRONTEND_WORKSPACE_ERROR_CODES',
  'FrontendWorkspaceError',
  'MAVEN_GRAPH_ERROR_CODES',
  'MULTI_TARGET_ERROR_CODES',
  'MavenBuildGraphError',
  'MultiTargetError',
  'PROJECT_TOPOLOGY_ERROR_CODES',
  'ProjectTopologyError',
  'buildMultiTargetEvidence',
  'buildProjectTopology',
  'discoverFrontendWorkspace',
  'discoverMavenBuildGraph',
  'discoverProjectTopology',
  'loadConfig',
  'planTargets',
  'resolveFrontendAlias',
  'resolveFrontendImport',
  'resolveBuildVariants',
  'validateConfig',
  'verifyFrontendWorkspace',
  'verifyMavenBuildGraph',
  'verifyMultiTargetEvidence',
  'verifyProjectTopology',
  'verifyTargetPlan',
  'verifyBuildVariantPlan',
  'verifyEnterpriseProvenance',
  'buildEnterpriseProvenance',
  'EnterpriseProvenanceError',
  'ENTERPRISE_PROVENANCE_ERROR_CODES',
  'runEnterprisePilotAcceptance',
  'verifyEnterprisePilotAcceptance',
  'EnterprisePilotAcceptanceError',
  'ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES',
  'buildEnterprisePilotEvaluation',
  'verifyEnterprisePilotEvaluation',
  'EnterprisePilotEvaluationError',
  'ENTERPRISE_PILOT_EVALUATION_ERROR_CODES',
].sort());
assert.deepEqual(Object.keys(frontendInstrumenter).sort(), ['computeFileSha256', 'detectCollisions', 'generateTraceId', 'instrumentSource', 'isDomElement', 'normalizeRelativePath', 'traceInstrumenterPlugin'].sort());
assert.deepEqual(Object.keys(evidenceModel).sort(), [
  'LANGUAGE_NEUTRAL_IR_ERROR_CODES',
  'LANGUAGE_NEUTRAL_IR_FORMAT_VERSION',
  'LANGUAGE_NEUTRAL_IR_LANGUAGES',
  'LANGUAGE_NEUTRAL_IR_NODE_KINDS',
  'LANGUAGE_NEUTRAL_IR_RELATION_KINDS',
  'LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES',
  'LanguageNeutralIRError',
  'bridgeFrontendManifestToIR',
  'bridgeJavaIndexToIR',
  'bridgeTraceEvidenceToIR',
  'buildLanguageNeutralIR',
  'createCanonicalEdgeId',
  'createCanonicalNodeId',
  'findEdges',
  'findNodes',
  'resolveTrace',
  'tracePathInIR',
  'verifyLanguageNeutralIR',
  'verifyRuntimeProvenance'
].sort());
assert.deepEqual(Object.keys(cli).sort(), [
  'CliError',
  'ENTERPRISE_PILOT_EVALUATION_ERROR_CODES',
  'EnterprisePilotEvaluationError',
  'buildEnterprisePilotEvaluation',
  'runOfflinePreflight',
  'traceAnalyze',
  'traceGenerate',
  'traceInit',
  'tracePilot',
  'traceValidate',
  'verifyEnterprisePilotEvaluation'
].sort());

const packageNames = ['project-config', '@trace/frontend-instrumenter', 'evidence-model', '@trace/cli'];
const resolutions = Object.fromEntries(packageNames.map((name) => [name, fileURLToPath(import.meta.resolve(name))]));
const config = loadConfig(process.cwd());
assert.equal(config.git.isClean, true);
assert.equal(traceInstrumenterPlugin().name, 'trace-instrumenter');
assert.deepEqual(verifyRuntimeProvenance({}), { level: 'TRACE_STOPPED', stopReason: 'MISSING_RUNTIME_BUILD_IDENTITY' });
assert.equal(resolveTrace({ selectedTraceId: null }).level, 'TRACE_STOPPED');
console.log(JSON.stringify({ resolutions, consumerCommit: config.git.commitHash }));
`);

    git(consumer.root, ['init']);
    git(consumer.root, ['config', 'user.name', 'TRACE 012A Consumer']);
    git(consumer.root, ['config', 'user.email', 'consumer@example.invalid']);
    git(consumer.root, ['add', '.']);
    git(consumer.root, ['commit', '-m', 'Create isolated package consumer']);

    const environment = { ...process.env };
    delete environment.NODE_PATH;
    const verification = spawnSync(process.execPath, ['verify.mjs'], {
      cwd: consumer.root,
      encoding: 'utf8',
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.equal(verification.status, 0, `${verification.stdout}\n${verification.stderr}`);
    const result = JSON.parse(verification.stdout.trim());
    const installedRoot = realpathSync(join(consumer.root, 'node_modules'));
    for (const [name, resolvedPath] of Object.entries(result.resolutions)) {
      const canonicalResolved = realpathSync(resolvedPath);
      const rel = relative(installedRoot, canonicalResolved);
      assert.ok(!rel.startsWith('..') && !rel.split(sep).includes('..'), `${name} escaped isolated node_modules`);
      assert.ok(!canonicalResolved.toLocaleLowerCase('en-US').startsWith(realpathSync(traceRoot).toLocaleLowerCase('en-US')));
    }
    assert.notEqual(result.consumerCommit, traceSourceCommit, 'TRACE distribution and consumer Git identities were conflated');
    for (const packageRoot of [
      join(consumer.root, 'node_modules', 'project-config'),
      join(consumer.root, 'node_modules', '@trace', 'frontend-instrumenter'),
      join(consumer.root, 'node_modules', 'evidence-model'),
      join(consumer.root, 'node_modules', '@trace', 'cli')
    ]) {
      assertNoLinksRecursively(packageRoot);
    }

    const installedEvidence = join(consumer.root, 'node_modules', 'evidence-model');
    const hiddenEvidence = join(consumer.root, 'node_modules', 'evidence-model.hidden');
    renameSync(installedEvidence, hiddenEvidence);
    const missingImport = spawnSync(process.execPath, ['verify.mjs'], {
      cwd: consumer.root,
      encoding: 'utf8',
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    renameSync(hiddenEvidence, installedEvidence);
    assert.notEqual(missingImport.status, 0, 'Missing installed package unexpectedly imported successfully');

    return { result, consumerRoot: consumer.root };
  } finally {
    removeOwnedDirectory(consumer);
  }
}

test('TRACE-012A JavaScript distribution contract', async (t) => {
  const source = createSourceFixture('positive');
  const releaseParent = createOwnedDirectory('TRACE 012A İ releases ');
  try {
    const firstRelease = join(releaseParent.root, 'first release');
    const secondRelease = join(releaseParent.root, 'second release');

    await t.test('1 packages build from one exact clean TRACE source identity', () => {
      const first = runBuilder(source.root, firstRelease);
      assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
      const manifest = readManifest(firstRelease);
      assert.equal(manifest.traceSourceCommit, git(source.root, ['rev-parse', 'HEAD']));
      assert.equal(manifest.traceVersion, '1.0.0');
      assert.deepEqual(
        manifest.artifacts.map((item) => item.packageName).sort(),
        ['@trace/cli', '@trace/frontend-instrumenter', '@trace/language-adapter-sdk', 'evidence-model', 'project-config'].sort()
      );
    });

    await t.test('2 actual tarball contents match exact allowlists and hashes', () => {
      const manifest = verifyTraceJsRelease({ repositoryRoot: source.root, releaseDirectory: firstRelease });
      for (const artifact of manifest.artifacts) {
        assert.equal(sha256(join(firstRelease, artifact.artifactFilename)), artifact.sha256);
        assert.match(artifact.contentSha256, /^[a-f0-9]{64}$/u);
        assert.ok(artifact.files.length >= 3);
        assert.equal(artifact.files.some((file) => /__tests__|fixtures?|coverage|\.git/iu.test(file.path)), false);
      }
    });

    await t.test('3 same clean commit produces byte-identical packages and manifest', () => {
      const second = runBuilder(source.root, secondRelease);
      assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
      const firstManifest = readManifest(firstRelease);
      const secondManifest = readManifest(secondRelease);
      assert.deepEqual(secondManifest, firstManifest);
      for (const firstArtifact of firstManifest.artifacts) {
        const secondArtifact = packageArtifact(secondManifest, firstArtifact.packageName);
        assert.equal(firstArtifact.sha256, secondArtifact.sha256);
        assert.equal(firstArtifact.contentSha256, secondArtifact.contentSha256);
        assert.deepEqual(firstArtifact.files, secondArtifact.files);
      }
      assert.equal(
        sha256(join(firstRelease, 'trace-js-release-manifest.json')),
        sha256(join(secondRelease, 'trace-js-release-manifest.json'))
      );
    });

    await t.test('4 isolated non-workspace consumer imports real public APIs by package name', () => {
      const manifest = readManifest(firstRelease);
      const isolation = runIsolatedInstall(firstRelease, manifest.traceSourceCommit);
      assert.notEqual(isolation.result.consumerCommit, manifest.traceSourceCommit);
    });

    await t.test('5 release manifest contains distribution identity only', () => {
      const manifest = readManifest(firstRelease);
      assert.deepEqual(Object.keys(manifest), ['schemaVersion', 'traceVersion', 'traceSourceCommit', 'artifacts']);
      assert.equal(JSON.stringify(manifest).includes('consumerCommit'), false);
      assert.match(manifest.traceSourceCommit, /^[a-f0-9]{40}$/u);
    });
  } finally {
    removeOwnedDirectory(releaseParent);
    removeOwnedDirectory(source);
  }

  await t.test('6 missing exported entrypoint fails closed', () => {
    const fixture = createSourceFixture('missing entrypoint');
    const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
    try {
      rmSync(join(fixture.root, 'packages/frontend-instrumenter/src/public.js'));
      commitMutation(fixture, 'Remove required entrypoint');
      assertReleaseFailure(runBuilder(fixture.root, join(outputParent.root, 'release')), 'ERR_RELEASE_ENTRYPOINT_MISSING');
    } finally {
      removeOwnedDirectory(outputParent);
      removeOwnedDirectory(fixture);
    }
  });

  for (const [number, protocol] of [[7, 'workspace:*'], [8, 'link:../other'], [9, 'file:../source-tree']]) {
    await t.test(`${number} forbidden ${protocol.split(':')[0]} dependency fails closed`, () => {
      const fixture = createSourceFixture(`dependency ${number}`);
      const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
      try {
        const packagePath = join(fixture.root, 'packages/project-config/package.json');
        updateJson(packagePath, (value) => { value.dependencies = { forbidden: protocol }; });
        commitMutation(fixture, 'Add forbidden dependency form');
        assertReleaseFailure(runBuilder(fixture.root, join(outputParent.root, 'release')), 'ERR_RELEASE_FORBIDDEN_DEPENDENCY');
      } finally {
        removeOwnedDirectory(outputParent);
        removeOwnedDirectory(fixture);
      }
    });
  }

  await t.test('10 unexpected shipped test file fails closed after archive creation', () => {
    const fixture = createSourceFixture('shipped test');
    const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
    try {
      writeFixtureFile(fixture.root, 'packages/project-config/src/__tests__/leak.test.js', 'throw new Error("must not ship");\n');
      updateJson(join(fixture.root, 'packages/project-config/package.json'), (value) => {
        value.files.push('src/__tests__/leak.test.js');
      });
      updateJson(join(fixture.root, 'distribution/javascript-packages.json'), (value) => {
        const item = value.packages.find((entry) => entry.name === 'project-config');
        item.files.push('src/__tests__/leak.test.js');
        item.archiveFiles.push('package/src/__tests__/leak.test.js');
      });
      commitMutation(fixture, 'Attempt to ship development test');
      assertReleaseFailure(runBuilder(fixture.root, join(outputParent.root, 'release')), 'ERR_RELEASE_FORBIDDEN_FILE');
    } finally {
      removeOwnedDirectory(outputParent);
      removeOwnedDirectory(fixture);
    }
  });

  await t.test('11 missing TypeScript runtime dependency fails closed', () => {
    const fixture = createSourceFixture('missing dependency');
    const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
    try {
      updateJson(join(fixture.root, 'packages/frontend-instrumenter/package.json'), (value) => {
        delete value.dependencies.typescript;
      });
      commitMutation(fixture, 'Remove required runtime dependency');
      assertReleaseFailure(runBuilder(fixture.root, join(outputParent.root, 'release')), 'ERR_RELEASE_METADATA');
    } finally {
      removeOwnedDirectory(outputParent);
      removeOwnedDirectory(fixture);
    }
  });

  await t.test('12 dirty TRACE source repository fails closed before packaging', () => {
    const fixture = createSourceFixture('dirty');
    const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
    try {
      appendFileSync(join(fixture.root, 'packages/evidence-model/package.json'), '\n', 'utf8');
      assertReleaseFailure(runBuilder(fixture.root, join(outputParent.root, 'release')), 'ERR_RELEASE_REPOSITORY_DIRTY');
      assert.equal(existsSync(join(outputParent.root, 'release')), false);
    } finally {
      removeOwnedDirectory(outputParent);
      removeOwnedDirectory(fixture);
    }
  });

  await t.test('13 release manifest artifact hash tampering fails closed', () => {
    const fixture = createSourceFixture('hash tamper');
    const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
    try {
      const release = join(outputParent.root, 'release');
      assert.equal(runBuilder(fixture.root, release).status, 0);
      updateJson(join(release, 'trace-js-release-manifest.json'), (value) => {
        value.artifacts[0].sha256 = '0'.repeat(64);
      });
      assert.throws(
        () => verifyTraceJsRelease({ repositoryRoot: fixture.root, releaseDirectory: release }),
        (error) => error instanceof ReleaseError && error.code === 'ERR_RELEASE_ARTIFACT_HASH'
      );
    } finally {
      removeOwnedDirectory(outputParent);
      removeOwnedDirectory(fixture);
    }
  });

  await t.test('14 TRACE source commit mismatch fails closed', () => {
    const fixture = createSourceFixture('commit tamper');
    const outputParent = createOwnedDirectory('TRACE 012A İ negative ');
    try {
      const release = join(outputParent.root, 'release');
      assert.equal(runBuilder(fixture.root, release).status, 0);
      updateJson(join(release, 'trace-js-release-manifest.json'), (value) => {
        value.traceSourceCommit = '0'.repeat(40);
      });
      assert.throws(
        () => verifyTraceJsRelease({ repositoryRoot: fixture.root, releaseDirectory: release }),
        (error) => error instanceof ReleaseError && error.code === 'ERR_RELEASE_MANIFEST'
      );
    } finally {
      removeOwnedDirectory(outputParent);
      removeOwnedDirectory(fixture);
    }
  });
});
