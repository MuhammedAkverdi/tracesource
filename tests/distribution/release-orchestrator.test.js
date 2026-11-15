import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { buildTraceRelease, verifyTraceRelease, TraceReleaseError } from '../../scripts/trace-release.mjs';

const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const fixtureFiles = [
  'distribution/javascript-packages.json',
  'distribution/jvm-artifacts.json',
  'distribution/operator-artifacts.json',
  'scripts/build-trace-js-release.mjs',
  'scripts/trace-js-release.mjs',
  'scripts/build-trace-jvm-release.mjs',
  'scripts/trace-jvm-release.mjs',
  'scripts/build-trace-operator-release.mjs',
  'scripts/trace-operator-release.mjs',
  'scripts/build-trace-release.mjs',
  'scripts/trace-release.mjs',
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
  'packages/cli/src/pilot.js',
  'services/java-indexer/pom.xml',
  'services/java-indexer/src/main/java/dev/trace/indexer/CallsiteRecord.java',
  'services/java-indexer/src/main/java/dev/trace/indexer/IndexRecord.java',
  'services/java-indexer/src/main/java/dev/trace/indexer/JavaIndexer.java',
  'services/java-indexer/src/main/java/dev/trace/indexer/Main.java',
  'services/spring-runtime/pom.xml',
  'services/spring-runtime/src/main/resources/META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceAccessGuard.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceAccessInterceptor.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceAutoConfiguration.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceConfig.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceContextHolder.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceController.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceEvidence.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceEvidenceStore.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceInterceptor.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceRepositoryAspect.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceRepositoryConfiguration.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceRepositoryEvidence.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceServiceAspect.java',
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceServiceEvidence.java',
  'apps/devtools-extension/package.json',
  'apps/devtools-extension/vite.config.js',
  'apps/devtools-extension/manifest.json',
  'apps/devtools-extension/background.js',
  'apps/devtools-extension/devtools.html',
  'apps/devtools-extension/devtools.js',
  'apps/devtools-extension/panel.html',
  'apps/devtools-extension/panel.js',
  'apps/devtools-extension/panel.css',
  'apps/trace-server/Dockerfile',
  'apps/trace-server/package.json',
  'apps/trace-server/src/index.js'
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
  writeFileSync(join(root, '.trace-014a-owner'), ownershipId, 'utf8');
  return { root, ownershipId, prefix };
}

function removeOwnedDirectory(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const canonicalRoot = realpathSync(fixture.root);
  if (
    dirname(canonicalRoot).toLocaleLowerCase('en-US') !== realpathSync(tmpdir()).toLocaleLowerCase('en-US')
    || !basename(canonicalRoot).startsWith(fixture.prefix)
    || readFileSync(join(canonicalRoot, '.trace-014a-owner'), 'utf8') !== fixture.ownershipId
  ) {
    throw new Error('Refusing to remove an unowned TRACE-014A fixture.');
  }
  rmSync(canonicalRoot, { recursive: true, force: true });
}

function createSourceFixture(label) {
  const fixture = createOwnedDirectory(`TRACE 014A İ source ${label} `);
  for (const file of fixtureFiles) {
    copyFixtureFile(fixture.root, file);
  }

  // Copy node_modules for devtools-extension so vite build can resolve dependencies
  const sourceNodeModules = join(traceRoot, 'apps', 'devtools-extension', 'node_modules');
  if (existsSync(sourceNodeModules)) {
    const targetNodeModules = join(fixture.root, 'apps', 'devtools-extension', 'node_modules');
    mkdirSync(dirname(targetNodeModules), { recursive: true });
    cpSync(sourceNodeModules, targetNodeModules, { recursive: true });
  }

  writeFixtureFile(fixture.root, '.gitignore', '**/target/\n**/build/\n**/dist/\nrelease*/\n*.tmp\nnode_modules/\napps/devtools-extension/node_modules/\n');
  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE 014A Acceptance']);
  git(fixture.root, ['config', 'user.email', 'trace-014a@example.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'Create standalone TRACE release source']);
  return fixture;
}

function installPackages(consumerRoot, releaseDirectory) {
  const manifest = JSON.parse(readFileSync(join(releaseDirectory, 'trace-js-release-manifest.json'), 'utf8'));
  const archives = manifest.artifacts.map((a) => join(releaseDirectory, a.artifactFilename));

  writeFileSync(
    join(consumerRoot, 'package.json'),
    JSON.stringify({
      name: 'trace-014a-consumer',
      version: '1.0.0',
      private: true,
      type: 'module'
    }, null, 2) + '\n',
    'utf8'
  );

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

  const install = spawnSync(npmExecutable, commandArguments, {
    cwd: consumerRoot,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: join(consumerRoot, '.npm-cache') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  assert.equal(install.status, 0, `npm install failed:\n${install.stdout}\n${install.stderr}`);
}

function runTraceCli(consumerRoot, args, env = {}) {
  const cliScript = join(consumerRoot, 'node_modules', '@trace', 'cli', 'bin', 'trace.js');
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: consumerRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function setupMockTools(consumerRoot) {
  const fakeBin = join(consumerRoot, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });

  const fakeToolCjs = join(fakeBin, 'fake-tool.cjs');
  writeFileSync(
    fakeToolCjs,
    `const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { appendFileSync, mkdirSync, realpathSync, writeFileSync } = require('node:fs');
const { dirname, join, relative, resolve } = require('node:path');

const [tool, ...args] = process.argv.slice(2);

function head() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

function manifest(commit = head()) {
  const repoRoot = process.env.TRACE_TEST_REPO_ROOT || resolve(process.cwd(), '..');
  const entryHtml = relative(realpathSync(repoRoot), join(process.cwd(), 'dist', 'index.html')).replace(/\\\\/g, '/');
  return {
    version: 1,
    buildId: process.env.TRACE_BUILD_ID,
    git: { commitHash: commit, isClean: true, evidenceLevel: 'CONFIRMED' },
    mappings: [],
    edges: [],
    provenance: { version: 1, javaIndexSha256: process.env.TRACE_JAVA_INDEX_SHA256 },
    runtime: {
      version: 1,
      entryHtml
    }
  };
}

function javaIndex(commit = head()) {
  return { git: { commitHash: commit, isClean: true }, records: [] };
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

if (tool === 'NPM') {
  const output = join(process.env.TRACE_MANIFEST_DIR, 'manifest.json');
  const val = manifest();
  const manifestText = JSON.stringify(val);
  writeJson(output, manifestText);
  const runtimeIdentity = {
    version: 1,
    buildId: val.buildId,
    git: val.git,
    manifestSha256: createHash('sha256').update(manifestText, 'utf8').digest('hex')
  };
  writeJson(
    join(process.cwd(), 'dist', 'index.html'),
    '<!doctype html><script id="__trace-build-identity" type="application/json">'
      + JSON.stringify(runtimeIdentity)
      + '</script>'
  );
}

if (tool === 'MVN') {
  process.exit(0);
}

if (tool === 'JAVA') {
  const logPath = process.env.TRACE_JAVA_INVOCATION_LOG;
  if (logPath) {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, JSON.stringify({ cwd: process.cwd(), args }) + '\\n', 'utf8');
  }
  const output = args.find((arg) => arg.endsWith('.json')) || args.at(-2);
  writeJson(output, javaIndex());
}
`,
    'utf8'
  );

  if (process.platform === 'win32') {
    for (const tool of ['npm', 'mvn', 'java']) {
      writeFileSync(
        join(fakeBin, `${tool}.cmd`),
        `@echo off\r\nnode "%~dp0fake-tool.cjs" ${tool.toUpperCase()} %*\r\nexit /b %ERRORLEVEL%\r\n`,
        'utf8'
      );
    }
  } else {
    for (const tool of ['npm', 'mvn', 'java']) {
      const script = join(fakeBin, tool);
      writeFileSync(script, `#!/bin/sh\nexec node "$(dirname "$0")/fake-tool.cjs" ${tool.toUpperCase()} "$@"\n`, 'utf8');
      execFileSync('chmod', ['+x', script]);
    }
  }

  return fakeBin;
}

test('TRACE-014A Unified Release Orchestrator & CLI Autonomous Indexer Discovery', async (t) => {
  const sourceFixture = createSourceFixture('primary');
  const releaseParent = createOwnedDirectory('TRACE 014A İ release-parent ');
  const releaseOutput = join(releaseParent.root, 'release-1');
  const releaseOutput2 = join(releaseParent.root, 'release-2');

  try {
    let manifest1;

    await t.test('1. unified orchestrator produces all expected locked artifacts', () => {
      manifest1 = buildTraceRelease({
        repositoryRoot: sourceFixture.root,
        outputDirectory: releaseOutput
      });

      assert.equal(manifest1.schemaVersion, '1.0.0');
      assert.equal(manifest1.traceVersion, '1.0.0');
      assert.equal(manifest1.git.isClean, true);
      assert.equal(manifest1.git.commitHash, git(sourceFixture.root, ['rev-parse', 'HEAD']));
      assert.equal(manifest1.artifacts.length, 11);

      const expectedFilenames = [
        'evidence-model-1.0.0.tgz',
        'java-indexer-1.0.0.jar',
        'java-indexer-1.0.0.pom',
        'project-config-1.0.0.tgz',
        'trace-cli-1.0.0.tgz',
        'trace-devtools-extension-1.0.0.zip',
        'trace-frontend-instrumenter-1.0.0.tgz',
        'trace-language-adapter-sdk-1.0.0.tgz',
        'trace-server-1.0.0.tar.gz',
        'trace-spring-runtime-1.0.0.jar',
        'trace-spring-runtime-1.0.0.pom'
      ];

      const actualFilenames = manifest1.artifacts.map((a) => a.artifactFilename).sort();
      assert.deepEqual(actualFilenames, expectedFilenames);

      for (const item of manifest1.artifacts) {
        const filePath = join(releaseOutput, item.artifactFilename);
        assert.ok(existsSync(filePath), `File exists: ${item.artifactFilename}`);
        assert.equal(sha256(filePath), item.sha256, `SHA-256 matches for ${item.artifactFilename}`);
      }

      // Child manifests and root manifest must all exist in the unified release directory
      assert.ok(existsSync(join(releaseOutput, 'trace-js-release-manifest.json')));
      assert.ok(existsSync(join(releaseOutput, 'trace-jvm-release-manifest.json')));
      assert.ok(existsSync(join(releaseOutput, 'trace-operator-release-manifest.json')));
      assert.ok(existsSync(join(releaseOutput, 'trace-release-manifest.json')));
    });

    await t.test('2. root manifest binds every artifact with deterministic verification', () => {
      const verifiedManifest = verifyTraceRelease({
        repositoryRoot: sourceFixture.root,
        releaseDirectory: releaseOutput
      });
      assert.deepEqual(verifiedManifest, manifest1);
    });

    await t.test('3. two release builds from the same clean HEAD are deterministic', () => {
      const manifest2 = buildTraceRelease({
        repositoryRoot: sourceFixture.root,
        outputDirectory: releaseOutput2
      });

      assert.deepEqual(manifest2, manifest1);

      for (const item of manifest1.artifacts) {
        const file1 = readFileSync(join(releaseOutput, item.artifactFilename));
        const file2 = readFileSync(join(releaseOutput2, item.artifactFilename));
        assert.deepEqual(file1, file2, `Byte-identical: ${item.artifactFilename}`);
      }
    });

    await t.test('4. CLI resolves standalone indexer with no monorepo services/java-indexer path', () => {
      const consumerFixture = createOwnedDirectory('TRACE 014A İ consumer-autonomous ');
      try {
        installPackages(consumerFixture.root, releaseOutput);

        git(consumerFixture.root, ['init']);
        git(consumerFixture.root, ['config', 'user.name', 'Consumer']);
        git(consumerFixture.root, ['config', 'user.email', 'consumer@example.invalid']);

        // Place released indexer JAR in standard dist/release directory
        const distReleaseDir = join(consumerFixture.root, 'dist', 'release');
        mkdirSync(distReleaseDir, { recursive: true });
        copyFileSync(join(releaseOutput, 'java-indexer-1.0.0.jar'), join(distReleaseDir, 'java-indexer-1.0.0.jar'));

        writeFixtureFile(consumerFixture.root, '.gitignore', 'node_modules/\n.npm-cache/\nbuild/\ndeploy/\n**/dist/\ndist/\n**/build/\nfake-bin/\n*.log\n');
        writeFixtureFile(consumerFixture.root, 'trace.config.json', JSON.stringify({
          version: '1.0.0',
          frontend: { root: 'frontend', strategy: 'vite' },
          backend: { root: 'backend', strategy: 'maven' },
          artifacts: { outputDir: 'deploy/artifacts' }
        }, null, 2));

        mkdirSync(join(consumerFixture.root, 'frontend'), { recursive: true });
        mkdirSync(join(consumerFixture.root, 'backend'), { recursive: true });
        writeFixtureFile(consumerFixture.root, 'frontend/package.json', '{"name":"fe"}\n');
        writeFixtureFile(consumerFixture.root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example.fixture</groupId>
  <artifactId>backend</artifactId>
  <version>1.0.0</version>
</project>\n`);

        git(consumerFixture.root, ['add', '.']);
        git(consumerFixture.root, ['commit', '-m', 'Initial consumer project']);

        const consumerHead = git(consumerFixture.root, ['rev-parse', 'HEAD']);

        // Verify services/java-indexer is 100% absent
        assert.equal(existsSync(join(consumerFixture.root, 'services', 'java-indexer')), false);

        const fakeBin = setupMockTools(consumerFixture.root);
        const delimiter = process.platform === 'win32' ? ';' : ':';
        const javaLog = join(consumerFixture.root, 'java-invocations.log');

        // Run trace generate without --indexer-jar and without TRACE_INDEXER_JAR
        const result = runTraceCli(consumerFixture.root, ['generate'], {
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          TRACE_TEST_REPO_ROOT: consumerFixture.root,
          TRACE_JAVA_INVOCATION_LOG: javaLog
        });

        assert.equal(result.status, 0, `CLI output: ${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /\[OK\] TRACE artifacts generated/);

        // Verify exact JAR path was passed after -jar
        assert.ok(existsSync(javaLog), 'Java invocation log exists');
        const invocations = readFileSync(javaLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.ok(invocations.length >= 1, 'Java was invoked at least once');
        const javaCall = invocations[0];
        assert.equal(javaCall.args[0], '-jar');
        const expectedJar = join(distReleaseDir, 'java-indexer-1.0.0.jar');
        assert.equal(realpathSync(javaCall.args[1]).toLowerCase(), realpathSync(expectedJar).toLowerCase());

        // Verify artifacts were generated
        const genManifest = JSON.parse(readFileSync(join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json'), 'utf8'));
        const genIndex = JSON.parse(readFileSync(join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json'), 'utf8'));
        assert.equal(genManifest.git.commitHash, consumerHead);
        assert.equal(genIndex.git.commitHash, consumerHead);
      } finally {
        removeOwnedDirectory(consumerFixture);
      }
    });

    await t.test('5. CLI resolution works from an installed/distribution-style fixture', () => {
      const consumerFixture = createOwnedDirectory('TRACE 014A İ consumer-dist ');
      try {
        installPackages(consumerFixture.root, releaseOutput);

        git(consumerFixture.root, ['init']);
        git(consumerFixture.root, ['config', 'user.name', 'Consumer']);
        git(consumerFixture.root, ['config', 'user.email', 'consumer@example.invalid']);

        // Place released indexer JAR in vendor/trace directory
        const vendorDir = join(consumerFixture.root, 'vendor', 'trace');
        mkdirSync(vendorDir, { recursive: true });
        copyFileSync(join(releaseOutput, 'java-indexer-1.0.0.jar'), join(vendorDir, 'java-indexer-1.0.0.jar'));

        writeFixtureFile(consumerFixture.root, '.gitignore', 'node_modules/\n.npm-cache/\nbuild/\ndeploy/\n**/dist/\ndist/\n**/build/\nfake-bin/\n*.log\n');
        writeFixtureFile(consumerFixture.root, 'trace.config.json', JSON.stringify({
          version: '1.0.0',
          frontend: { root: 'frontend', strategy: 'vite' },
          backend: { root: 'backend', strategy: 'maven' },
          artifacts: { outputDir: 'deploy/artifacts' }
        }, null, 2));

        mkdirSync(join(consumerFixture.root, 'frontend'), { recursive: true });
        mkdirSync(join(consumerFixture.root, 'backend'), { recursive: true });
        writeFixtureFile(consumerFixture.root, 'frontend/package.json', '{"name":"fe"}\n');
        writeFixtureFile(consumerFixture.root, 'backend/pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example.fixture</groupId>
  <artifactId>backend</artifactId>
  <version>1.0.0</version>
</project>\n`);

        git(consumerFixture.root, ['add', '.']);
        git(consumerFixture.root, ['commit', '-m', 'Initial consumer project']);

        assert.equal(existsSync(join(consumerFixture.root, 'services')), false);

        const fakeBin = setupMockTools(consumerFixture.root);
        const delimiter = process.platform === 'win32' ? ';' : ':';
        const javaLog = join(consumerFixture.root, 'java-invocations.log');

        const result = runTraceCli(consumerFixture.root, ['generate'], {
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          TRACE_TEST_REPO_ROOT: consumerFixture.root,
          TRACE_JAVA_INVOCATION_LOG: javaLog
        });

        assert.equal(result.status, 0, `CLI output: ${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /\[OK\] TRACE artifacts generated/);

        // Verify exact JAR path passed to java -jar
        assert.ok(existsSync(javaLog), 'Java invocation log exists');
        const invocations = readFileSync(javaLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.ok(invocations.length >= 1, 'Java was invoked at least once');
        const javaCall = invocations[0];
        assert.equal(javaCall.args[0], '-jar');
        const expectedJar = join(vendorDir, 'java-indexer-1.0.0.jar');
        assert.equal(realpathSync(javaCall.args[1]).toLowerCase(), realpathSync(expectedJar).toLowerCase());
      } finally {
        removeOwnedDirectory(consumerFixture);
      }
    });

    await t.test('6. dirty TRACE repository fails release assembly', () => {
      const dirtyFixture = createSourceFixture('dirty');
      const dirtyOutputParent = createOwnedDirectory('TRACE 014A İ dirty-output ');
      try {
        writeFixtureFile(dirtyFixture.root, 'uncommitted.txt', 'dirty content\n');
        assert.throws(
          () => buildTraceRelease({
            repositoryRoot: dirtyFixture.root,
            outputDirectory: join(dirtyOutputParent.root, 'release')
          }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_REPOSITORY_DIRTY'
        );
      } finally {
        removeOwnedDirectory(dirtyOutputParent);
        removeOwnedDirectory(dirtyFixture);
      }
    });

    await t.test('7. missing child artifact fails integrity verification', () => {
      const tamperedDir = createOwnedDirectory('TRACE 014A İ missing-artifact ');
      try {
        cpSync(releaseOutput, tamperedDir.root, { recursive: true });
        unlinkSync(join(tamperedDir.root, 'java-indexer-1.0.0.jar'));

        assert.throws(
          () => verifyTraceRelease({
            repositoryRoot: sourceFixture.root,
            releaseDirectory: tamperedDir.root
          }),
          (error) => error instanceof TraceReleaseError
        );
      } finally {
        removeOwnedDirectory(tamperedDir);
      }
    });

    await t.test('8. tampered artifact fails integrity verification', () => {
      const tamperedDir = createOwnedDirectory('TRACE 014A İ tampered-artifact ');
      try {
        cpSync(releaseOutput, tamperedDir.root, { recursive: true });
        appendFileSync(join(tamperedDir.root, 'trace-cli-1.0.0.tgz'), Buffer.from('corrupted', 'utf8'));

        assert.throws(
          () => verifyTraceRelease({
            repositoryRoot: sourceFixture.root,
            releaseDirectory: tamperedDir.root
          }),
          (error) => error instanceof TraceReleaseError
        );
      } finally {
        removeOwnedDirectory(tamperedDir);
      }
    });

    await t.test('8a. root commit tampered to another valid 40-hex commit fails closed', () => {
      const tamperedDir = createOwnedDirectory('TRACE 014A İ tampered-root-commit ');
      try {
        cpSync(releaseOutput, tamperedDir.root, { recursive: true });
        const manifestPath = join(tamperedDir.root, 'trace-release-manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        manifest.git.commitHash = 'e'.repeat(40);
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

        assert.throws(
          () => verifyTraceRelease({
            repositoryRoot: sourceFixture.root,
            releaseDirectory: tamperedDir.root
          }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_MANIFEST'
        );
      } finally {
        removeOwnedDirectory(tamperedDir);
      }
    });

    await t.test('8b. root artifact metadata tampered (name, category, contentSha256) fails closed', () => {
      // 1. Tamper name
      const tamperedName = createOwnedDirectory('TRACE 014A İ tampered-name ');
      try {
        cpSync(releaseOutput, tamperedName.root, { recursive: true });
        const manifestPath = join(tamperedName.root, 'trace-release-manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        manifest.artifacts[0].name = 'tampered-name';
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

        assert.throws(
          () => verifyTraceRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedName.root }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_MANIFEST'
        );
      } finally {
        removeOwnedDirectory(tamperedName);
      }

      // 2. Tamper category
      const tamperedCategory = createOwnedDirectory('TRACE 014A İ tampered-category ');
      try {
        cpSync(releaseOutput, tamperedCategory.root, { recursive: true });
        const manifestPath = join(tamperedCategory.root, 'trace-release-manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        manifest.artifacts[0].category = 'operator';
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

        assert.throws(
          () => verifyTraceRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedCategory.root }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_MANIFEST'
        );
      } finally {
        removeOwnedDirectory(tamperedCategory);
      }

      // 3. Tamper contentSha256
      const tamperedContent = createOwnedDirectory('TRACE 014A İ tampered-contentsha ');
      try {
        cpSync(releaseOutput, tamperedContent.root, { recursive: true });
        const manifestPath = join(tamperedContent.root, 'trace-release-manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        manifest.artifacts[0].contentSha256 = 'f'.repeat(64);
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

        assert.throws(
          () => verifyTraceRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedContent.root }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_MANIFEST'
        );
      } finally {
        removeOwnedDirectory(tamperedContent);
      }
    });

    await t.test('8c. remove legitimate root manifest artifact entry and substitute fails closed', () => {
      const tamperedDir = createOwnedDirectory('TRACE 014A İ substituted-artifact ');
      try {
        cpSync(releaseOutput, tamperedDir.root, { recursive: true });
        const manifestPath = join(tamperedDir.root, 'trace-release-manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        manifest.artifacts[0] = { ...manifest.artifacts[1] };
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

        assert.throws(
          () => verifyTraceRelease({
            repositoryRoot: sourceFixture.root,
            releaseDirectory: tamperedDir.root
          }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_MANIFEST'
        );
      } finally {
        removeOwnedDirectory(tamperedDir);
      }
    });

    await t.test('8d. undeclared file in release directory fails closed', () => {
      const tamperedDir = createOwnedDirectory('TRACE 014A İ undeclared-file ');
      try {
        cpSync(releaseOutput, tamperedDir.root, { recursive: true });
        writeFileSync(join(tamperedDir.root, 'rogue-artifact.jar'), 'rogue bytes', 'utf8');

        assert.throws(
          () => verifyTraceRelease({
            repositoryRoot: sourceFixture.root,
            releaseDirectory: tamperedDir.root
          }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_UNEXPECTED_ENTRY'
        );
      } finally {
        removeOwnedDirectory(tamperedDir);
      }
    });

    await t.test('8e. undeclared directory in release directory fails closed', () => {
      const tamperedDir = createOwnedDirectory('TRACE 014A İ undeclared-dir ');
      try {
        cpSync(releaseOutput, tamperedDir.root, { recursive: true });
        mkdirSync(join(tamperedDir.root, 'unexpected-subdir'), { recursive: true });

        assert.throws(
          () => verifyTraceRelease({
            repositoryRoot: sourceFixture.root,
            releaseDirectory: tamperedDir.root
          }),
          (error) => error instanceof TraceReleaseError && error.code === 'ERR_RELEASE_UNEXPECTED_ENTRY'
        );
      } finally {
        removeOwnedDirectory(tamperedDir);
      }
    });

    await t.test('9. missing autonomous indexer fails closed', () => {
      const emptyConsumer = createOwnedDirectory('TRACE 014A İ empty-consumer ');
      try {
        installPackages(emptyConsumer.root, releaseOutput);

        git(emptyConsumer.root, ['init']);
        git(emptyConsumer.root, ['config', 'user.name', 'Consumer']);
        git(emptyConsumer.root, ['config', 'user.email', 'consumer@example.invalid']);
        writeFixtureFile(emptyConsumer.root, '.gitignore', 'node_modules/\n.npm-cache/\n');
        writeFixtureFile(emptyConsumer.root, 'trace.config.json', JSON.stringify({
          version: '1.0.0',
          frontend: { root: 'frontend', strategy: 'vite' },
          backend: { root: 'backend', strategy: 'maven' },
          artifacts: { outputDir: 'deploy/artifacts' }
        }));
        mkdirSync(join(emptyConsumer.root, 'frontend'), { recursive: true });
        mkdirSync(join(emptyConsumer.root, 'backend'), { recursive: true });
        writeFixtureFile(emptyConsumer.root, 'frontend/.gitkeep', '');
        writeFixtureFile(emptyConsumer.root, 'backend/.gitkeep', '');
        git(emptyConsumer.root, ['add', '.']);
        git(emptyConsumer.root, ['commit', '-m', 'Init']);

        const result = runTraceCli(emptyConsumer.root, ['generate']);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ERR_TRACE_INDEXER_JAR_MISSING/);
      } finally {
        removeOwnedDirectory(emptyConsumer);
      }
    });

    await t.test('10. multiple/ambiguous candidate indexers never choose arbitrarily', () => {
      const ambiguousConsumer = createOwnedDirectory('TRACE 014A İ ambiguous-consumer ');
      try {
        installPackages(ambiguousConsumer.root, releaseOutput);

        git(ambiguousConsumer.root, ['init']);
        git(ambiguousConsumer.root, ['config', 'user.name', 'Consumer']);
        git(ambiguousConsumer.root, ['config', 'user.email', 'consumer@example.invalid']);
        writeFixtureFile(ambiguousConsumer.root, '.gitignore', 'node_modules/\n.npm-cache/\n');
        writeFixtureFile(ambiguousConsumer.root, 'trace.config.json', JSON.stringify({
          version: '1.0.0',
          frontend: { root: 'frontend', strategy: 'vite' },
          backend: { root: 'backend', strategy: 'maven' },
          artifacts: { outputDir: 'deploy/artifacts' }
        }));
        mkdirSync(join(ambiguousConsumer.root, 'frontend'), { recursive: true });
        mkdirSync(join(ambiguousConsumer.root, 'backend'), { recursive: true });
        writeFixtureFile(ambiguousConsumer.root, 'frontend/.gitkeep', '');
        writeFixtureFile(ambiguousConsumer.root, 'backend/.gitkeep', '');

        // Place two DIFFERENT indexer JARs in candidate directories
        const distReleaseDir = join(ambiguousConsumer.root, 'dist', 'release');
        const vendorDir = join(ambiguousConsumer.root, 'vendor', 'trace');
        mkdirSync(distReleaseDir, { recursive: true });
        mkdirSync(vendorDir, { recursive: true });

        writeFileSync(join(distReleaseDir, 'java-indexer-1.0.0.jar'), 'indexer-v1-bytes', 'utf8');
        writeFileSync(join(vendorDir, 'java-indexer-2.0.0.jar'), 'indexer-v2-different-bytes', 'utf8');

        git(ambiguousConsumer.root, ['add', '.']);
        git(ambiguousConsumer.root, ['commit', '-m', 'Init']);

        const result = runTraceCli(ambiguousConsumer.root, ['generate']);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ERR_TRACE_INDEXER_JAR_AMBIGUOUS/);
      } finally {
        removeOwnedDirectory(ambiguousConsumer);
      }
    });
  } finally {
    removeOwnedDirectory(releaseParent);
    removeOwnedDirectory(sourceFixture);
  }
});
