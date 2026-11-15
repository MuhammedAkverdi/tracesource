import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  OperatorReleaseError,
  verifyTraceOperatorRelease
} from '../../scripts/trace-operator-release.mjs';

const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const fixtureFiles = [
  'distribution/operator-artifacts.json',
  'scripts/build-trace-operator-release.mjs',
  'scripts/trace-operator-release.mjs',
  'apps/devtools-extension/package.json',
  'apps/devtools-extension/vite.config.js',
  'apps/devtools-extension/manifest.json',
  'apps/devtools-extension/background.js',
  'apps/devtools-extension/devtools.html',
  'apps/devtools-extension/devtools.js',
  'apps/devtools-extension/panel.html',
  'apps/devtools-extension/panel.js',
  'apps/devtools-extension/panel.css',
  'packages/evidence-model/package.json',
  'packages/evidence-model/src/index.js',
  'packages/evidence-model/src/language-neutral-ir.js',
  'packages/evidence-model/src/provenance.js',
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
  writeFileSync(join(root, '.trace-012d-owner'), ownershipId, 'utf8');
  return { root, ownershipId, prefix };
}

function removeOwnedDirectory(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const canonicalRoot = realpathSync(fixture.root);
  const canonicalTemp = realpathSync(tmpdir());
  if (
    dirname(canonicalRoot).toLocaleLowerCase('en-US') !== canonicalTemp.toLocaleLowerCase('en-US')
    || !basename(canonicalRoot).startsWith(fixture.prefix)
    || readFileSync(join(canonicalRoot, '.trace-012d-owner'), 'utf8') !== fixture.ownershipId
  ) {
    throw new Error('Refusing to remove an unowned TRACE-012D fixture.');
  }
  rmSync(canonicalRoot, { recursive: true, force: true });
}

function createSourceFixture(label = '') {
  const fixture = createOwnedDirectory(`TRACE 012D İ source ${label} `);
  for (const relativePath of fixtureFiles) {
    copyFixtureFile(fixture.root, relativePath);
  }

  // Copy node_modules for devtools-extension so vite build can resolve dependencies
  const sourceNodeModules = join(traceRoot, 'apps', 'devtools-extension', 'node_modules');
  if (existsSync(sourceNodeModules)) {
    const targetNodeModules = join(fixture.root, 'apps', 'devtools-extension', 'node_modules');
    mkdirSync(dirname(targetNodeModules), { recursive: true });
    cpSync(sourceNodeModules, targetNodeModules, { recursive: true });
  }

  writeFixtureFile(fixture.root, '.gitignore', 'build/\nrelease*/\nnode_modules/\ndist/\n.trace-*\n');
  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE 012D Acceptance']);
  git(fixture.root, ['config', 'user.email', 'trace-012d@example.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'Create clean TRACE operator source']);
  return fixture;
}

function runBuilder(repositoryRoot, outputDirectory) {
  return spawnSync(
    process.execPath,
    [
      join(repositoryRoot, 'scripts', 'build-trace-operator-release.mjs'),
      '--repository-root', repositoryRoot,
      '--output', outputDirectory
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

function readManifest(releaseDirectory) {
  return JSON.parse(readFileSync(join(releaseDirectory, 'trace-operator-release-manifest.json'), 'utf8'));
}

function startServer(serverIndexJs, env = {}) {
  return new Promise((resolveStart, rejectStart) => {
    const proc = spawn(process.execPath, [serverIndexJs], {
      env: {
        ...process.env,
        ...env
      }
    });

    let out = '';
    let settled = false;

    proc.stdout.on('data', (d) => {
      out += d.toString();
      if (!settled && out.includes('listening')) {
        settled = true;
        resolveStart(proc);
      }
    });
    proc.stderr.on('data', (d) => {
      out += d.toString();
    });

    proc.on('close', (code) => {
      if (!settled) {
        settled = true;
        rejectStart(new Error(`Server exited prematurely with code ${code}: ${out}`));
      }
    });
  });
}

function stopServer(proc) {
  return new Promise((resolveStop) => {
    if (!proc || proc.killed) {
      resolveStop();
      return;
    }
    proc.on('close', () => resolveStop());
    proc.kill('SIGTERM');
    setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolveStop();
    }, 1500);
  });
}

function toDockerPath(winPath) {
  if (process.platform === 'win32') {
    return winPath.replace(/^[a-zA-Z]:/u, (m) => '/mnt/' + m[0].toLowerCase()).replace(/\\/g, '/');
  }
  return winPath;
}

function getDockerRunner() {
  try {
    const res = spawnSync('docker', ['info'], { stdio: 'ignore' });
    if (res.status === 0) {
      const runner = (args) => spawnSync('docker', args, { encoding: 'utf8' });
      runner.resolveHostPath = (hostPath) => hostPath;
      return runner;
    }
  } catch {}
  if (process.platform === 'win32') {
    try {
      const res = spawnSync('wsl', ['-d', 'Ubuntu', '-u', 'root', '/usr/bin/docker', 'info'], { stdio: 'ignore' });
      if (res.status === 0) {
        const runner = (args) => spawnSync('wsl', ['-d', 'Ubuntu', '-u', 'root', '/usr/bin/docker', ...args], { encoding: 'utf8' });
        runner.resolveHostPath = toDockerPath;
        return runner;
      }
    } catch {}
  }
  return null;
}

async function fetchWhenListening(url, options) {
  const deadline = Date.now() + 10_000;
  const retryableCodes = new Set(['ECONNREFUSED', 'ECONNRESET', 'UND_ERR_SOCKET']);
  let lastError;
  do {
    try {
      return await fetch(url, options);
    } catch (error) {
      if (!retryableCodes.has(error?.cause?.code)) {
        throw error;
      }
      lastError = error;
      await new Promise((resolveRetry) => setTimeout(resolveRetry, 250));
    }
  } while (Date.now() < deadline);
  throw lastError;
}

test('TRACE-012D operator artifact assembly and verification', async (t) => {
  let sourceFixture = null;
  let releaseDir1 = null;
  let releaseDir2 = null;

  t.before(() => {
    sourceFixture = createSourceFixture('main');
  });

  t.after(() => {
    removeOwnedDirectory(sourceFixture);
    if (releaseDir1 && existsSync(releaseDir1)) rmSync(releaseDir1, { recursive: true, force: true });
    if (releaseDir2 && existsSync(releaseDir2)) rmSync(releaseDir2, { recursive: true, force: true });
  });

  await t.test('builds operator release deterministically in an isolated fixture repo with Turkish characters and spaces', () => {
    releaseDir1 = join(sourceFixture.root, 'release-output-1');
    releaseDir2 = join(sourceFixture.root, 'release-output-2');

    const run1 = runBuilder(sourceFixture.root, releaseDir1);
    assert.strictEqual(run1.status, 0, `Run 1 failed: ${run1.stderr}`);

    const run2 = runBuilder(sourceFixture.root, releaseDir2);
    assert.strictEqual(run2.status, 0, `Run 2 failed: ${run2.stderr}`);

    const manifest1 = readManifest(releaseDir1);
    const manifest2 = readManifest(releaseDir2);

    assert.strictEqual(manifest1.schemaVersion, '1.0.0');
    assert.strictEqual(manifest1.traceVersion, '1.0.0');
    assert.strictEqual(manifest1.artifacts.length, 2);
    assert.deepStrictEqual(manifest1, manifest2);

    const devtools1 = join(releaseDir1, 'trace-devtools-extension-1.0.0.zip');
    const devtools2 = join(releaseDir2, 'trace-devtools-extension-1.0.0.zip');
    assert.strictEqual(sha256(devtools1), sha256(devtools2));

    const server1 = join(releaseDir1, 'trace-server-1.0.0.tar.gz');
    const server2 = join(releaseDir2, 'trace-server-1.0.0.tar.gz');
    assert.strictEqual(sha256(server1), sha256(server2));

    const verified1 = verifyTraceOperatorRelease({
      repositoryRoot: sourceFixture.root,
      releaseDirectory: releaseDir1
    });
    assert.deepStrictEqual(verified1, manifest1);

    const verified2 = verifyTraceOperatorRelease({
      repositoryRoot: sourceFixture.root,
      releaseDirectory: releaseDir2
    });
    assert.deepStrictEqual(verified2, manifest2);
  });

  await t.test('devtools-extension archive contains all required entries and does not leak dev/private files', () => {
    const extractDir = mkdtempSync(join(tmpdir(), 'trace-012d-test-devtools-'));
    try {
      const devtoolsZip = join(releaseDir1, 'trace-devtools-extension-1.0.0.zip');
      execFileSync('tar', ['-xf', devtoolsZip, '-C', extractDir]);

      const required = ['background.js', 'devtools.html', 'devtools.js', 'manifest.json', 'panel.html', 'panel.js'];
      for (const entry of required) {
        assert.ok(existsSync(join(extractDir, entry)), `Missing required entry: ${entry}`);
      }

      const manifestContent = JSON.parse(readFileSync(join(extractDir, 'manifest.json'), 'utf8'));
      assert.strictEqual(manifestContent.manifest_version, 3);
      assert.ok(Array.isArray(manifestContent.host_permissions));

      // Assert no raw source or test files leaked
      const files = readdirSync(extractDir);
      for (const file of files) {
        assert.ok(!file.endsWith('.ts'), `Raw TypeScript file leaked: ${file}`);
        assert.ok(!file.includes('test'), `Test file leaked: ${file}`);
      }
    } finally {
      rmSync(extractDir, { recursive: true, force: true });
    }
  });

  await t.test('trace-server archive extracts and runs with authentication and healthcheck', async () => {
    const extractDir = mkdtempSync(join(tmpdir(), 'trace-012d-test-server-'));
    const artifactsDir = join(extractDir, 'artifacts');
    mkdirSync(artifactsDir, { recursive: true });

    let serverProc = null;
    const token = 'a'.repeat(64);
    const port = '8097';

    try {
      const serverTarGz = join(releaseDir1, 'trace-server-1.0.0.tar.gz');
      execFileSync('tar', ['-xzf', serverTarGz, '-C', extractDir]);

      assert.ok(existsSync(join(extractDir, 'Dockerfile')));
      assert.ok(existsSync(join(extractDir, 'package.json')));
      assert.ok(existsSync(join(extractDir, 'src', 'index.js')));

      const javaIndex = {
        git: { commitHash: 'b'.repeat(40), isClean: true },
        records: []
      };
      const javaIndexText = JSON.stringify(javaIndex);
      const javaIndexSha = createHash('sha256').update(javaIndexText, 'utf8').digest('hex');

      const manifest = {
        git: { commitHash: 'b'.repeat(40), isClean: true },
        mappings: [],
        edges: [],
        buildId: 'c'.repeat(64),
        provenance: {
          version: 1,
          javaIndexSha256: javaIndexSha
        }
      };

      writeFileSync(join(artifactsDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
      writeFileSync(join(artifactsDir, 'java-index.json'), javaIndexText, 'utf8');

      serverProc = await startServer(join(extractDir, 'src', 'index.js'), {
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: token,
        TRACE_ALLOWED_ORIGINS: 'http://localhost:8080',
        TRACE_BIND_HOST: '127.0.0.1',
        TRACE_PORT: port,
        TRACE_MANIFEST_PATH: join(artifactsDir, 'manifest.json'),
        TRACE_JAVA_INDEX_PATH: join(artifactsDir, 'java-index.json')
      });

      // 1. Health endpoint
      const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
      assert.strictEqual(healthRes.status, 200);
      const healthBody = await healthRes.json();
      assert.strictEqual(healthBody.status, 'ok');
      assert.strictEqual(healthBody.traceVersion, '1.0.0');

      // 2. Missing token
      const noTokenRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`);
      assert.strictEqual(noTokenRes.status, 401);

      // 3. Wrong token
      const wrongTokenRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`, {
        headers: { 'X-TRACE-TOKEN': 'f'.repeat(64) }
      });
      assert.strictEqual(wrongTokenRes.status, 401);

      // 4. Correct token
      const okRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`, {
        headers: { 'X-TRACE-TOKEN': token }
      });
      assert.strictEqual(okRes.status, 200);
      const okBody = await okRes.json();
      assert.strictEqual(okBody.buildId, 'c'.repeat(64));
    } finally {
      if (serverProc) await stopServer(serverProc);
      rmSync(extractDir, { recursive: true, force: true });
    }
  });

  await t.test('trace-server container builds and runs with full security smoke when docker is available', async () => {
    const dockerRunner = getDockerRunner();
    if (!dockerRunner) {
      console.log('Skipping docker container test (docker not available)');
      return;
    }

    const extractDir = mkdtempSync(join(tmpdir(), 'trace-012d-test-docker-'));
    const artifactsDir = join(extractDir, 'artifacts');
    mkdirSync(artifactsDir, { recursive: true });
    const imageTag = 'trace-server-test:' + randomUUID().slice(0, 8);
    const containerName = 'trace-server-test-' + randomUUID().slice(0, 8);
    const disabledCid = 'trace-dis-' + randomUUID().slice(0, 8);
    const token = 'd'.repeat(64);
    const port = '8099';

    try {
      const serverTarGz = join(releaseDir1, 'trace-server-1.0.0.tar.gz');
      execFileSync('tar', ['-xzf', serverTarGz, '-C', extractDir]);

      const javaIndex = {
        git: { commitHash: 'b'.repeat(40), isClean: true },
        records: []
      };
      const javaIndexText = JSON.stringify(javaIndex);
      const javaIndexSha = createHash('sha256').update(javaIndexText, 'utf8').digest('hex');

      const manifest = {
        git: { commitHash: 'b'.repeat(40), isClean: true },
        mappings: [],
        edges: [],
        buildId: 'e'.repeat(64),
        provenance: {
          version: 1,
          javaIndexSha256: javaIndexSha
        }
      };

      writeFileSync(join(artifactsDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
      writeFileSync(join(artifactsDir, 'java-index.json'), javaIndexText, 'utf8');

      // 1. Build Docker image from extracted release archive
      const buildResult = dockerRunner(['build', '-t', imageTag, dockerRunner.resolveHostPath(extractDir)]);
      assert.strictEqual(buildResult.status, 0, `Docker build failed: ${buildResult.stderr || buildResult.stdout}`);

      // 2. Inspect Docker image ID
      const inspectResult = dockerRunner(['image', 'inspect', imageTag, '--format', '{{.Id}}']);
      assert.strictEqual(inspectResult.status, 0);
      const imageId = inspectResult.stdout.trim();
      assert.match(imageId, /^sha256:[a-f0-9]{64}$/);

      // 3. Disabled container test
      const runDis = dockerRunner(['run', '-d', '--name', disabledCid, '-e', 'TRACE_BIND_HOST=0.0.0.0', '-p', `${port}:8081`, imageTag]);
      assert.strictEqual(runDis.status, 0);

      const disRes = await fetchWhenListening(`http://127.0.0.1:${port}/__trace/manifest.json`);
      assert.strictEqual(disRes.status, 404);
      const disBody = await disRes.json();
      assert.strictEqual(disBody.error, 'TRACE is disabled');

      dockerRunner(['rm', '-f', disabledCid]);

      // 4. Enabled container test with artifacts
      const runEnabled = dockerRunner([
        'run', '-d', '--name', containerName,
        '-e', 'TRACE_ENABLED=true',
        '-e', `TRACE_ACCESS_TOKEN=${token}`,
        '-e', 'TRACE_ALLOWED_ORIGINS=http://localhost:8080',
        '-e', 'TRACE_BIND_HOST=0.0.0.0',
        '-p', `${port}:8081`,
        '-v', `${dockerRunner.resolveHostPath(artifactsDir)}:/opt/trace/artifacts:ro`,
        imageTag
      ]);
      assert.strictEqual(runEnabled.status, 0, `Docker run failed: ${runEnabled.stderr || runEnabled.stdout}`);

      // Health endpoint
      const healthRes = await fetchWhenListening(`http://127.0.0.1:${port}/health`);
      assert.strictEqual(healthRes.status, 200);
      const healthBody = await healthRes.json();
      assert.strictEqual(healthBody.status, 'ok');
      assert.strictEqual(healthBody.traceVersion, '1.0.0');

      // Ready endpoint
      const readyRes = await fetch(`http://127.0.0.1:${port}/ready`);
      assert.strictEqual(readyRes.status, 200);

      // Missing token
      const noTokenRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`);
      assert.strictEqual(noTokenRes.status, 401);

      // Wrong token
      const wrongTokenRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`, {
        headers: { 'X-TRACE-TOKEN': '0'.repeat(64) }
      });
      assert.strictEqual(wrongTokenRes.status, 401);

      // Correct token for manifest
      const okRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`, {
        headers: { 'X-TRACE-TOKEN': token }
      });
      assert.strictEqual(okRes.status, 200);
      const okBody = await okRes.json();
      assert.strictEqual(okBody.buildId, 'e'.repeat(64));

      // Correct token for java-index
      const javaRes = await fetch(`http://127.0.0.1:${port}/__trace/java-index.json`, {
        headers: { 'X-TRACE-TOKEN': token }
      });
      assert.strictEqual(javaRes.status, 200);

      // POST method rejected (405)
      const postRes = await fetch(`http://127.0.0.1:${port}/__trace/manifest.json`, {
        method: 'POST',
        headers: { 'X-TRACE-TOKEN': token }
      });
      assert.strictEqual(postRes.status, 405);
    } finally {
      dockerRunner(['rm', '-f', disabledCid]);
      dockerRunner(['rm', '-f', containerName]);
      dockerRunner(['rmi', '-f', imageTag]);
      rmSync(extractDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on dirty repository', () => {
    const dirtyFixture = createSourceFixture('dirty');
    try {
      writeFixtureFile(dirtyFixture.root, 'untracked-file.txt', 'dirty state');
      const outDir = join(dirtyFixture.root, 'release-dirty');
      const res = runBuilder(dirtyFixture.root, outDir);
      assert.strictEqual(res.status, 1);
      assert.ok(res.stderr.includes('ERR_OPERATOR_RELEASE_REPOSITORY_DIRTY'));
      assert.ok(!existsSync(outDir));
    } finally {
      removeOwnedDirectory(dirtyFixture);
    }
  });

  await t.test('fails closed when output directory already exists', () => {
    const existingDir = join(sourceFixture.root, 'release-existing');
    mkdirSync(existingDir, { recursive: true });
    try {
      const res = runBuilder(sourceFixture.root, existingDir);
      assert.strictEqual(res.status, 1);
      assert.ok(res.stderr.includes('ERR_OPERATOR_RELEASE_OUTPUT_EXISTS'));
    } finally {
      rmSync(existingDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on missing artifact', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-missing');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      rmSync(join(tamperedDir, 'trace-server-1.0.0.tar.gz'));
      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_ARTIFACT_HASH'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on tampered archive content', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-archive');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      const archivePath = join(tamperedDir, 'trace-devtools-extension-1.0.0.zip');
      const bytes = readFileSync(archivePath);
      bytes[0] ^= 0xff;
      writeFileSync(archivePath, bytes);

      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_ARTIFACT_HASH'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on tampered manifest hash', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-hash');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      const manifestPath = join(tamperedDir, 'trace-operator-release-manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.artifacts[0].sha256 = '0'.repeat(64);
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_ARTIFACT_HASH'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on unknown artifact type in manifest', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-type');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      const manifestPath = join(tamperedDir, 'trace-operator-release-manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.artifacts[0].artifactType = 'unknown-type';
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_MANIFEST'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on substituted artifact record', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-substituted');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      const manifestPath = join(tamperedDir, 'trace-operator-release-manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.artifacts[0].name = 'invalid-artifact-name';
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_MANIFEST'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on unexpected manifest key', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-key');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      const manifestPath = join(tamperedDir, 'trace-operator-release-manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.consumerTarget = 'unexpected';
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_MANIFEST'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });

  await t.test('fails closed on tampered source commit in manifest', () => {
    const tamperedDir = join(sourceFixture.root, 'release-tamper-commit');
    cpSync(releaseDir1, tamperedDir, { recursive: true });
    try {
      const manifestPath = join(tamperedDir, 'trace-operator-release-manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.traceSourceCommit = '0'.repeat(40);
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      assert.throws(
        () => verifyTraceOperatorRelease({ repositoryRoot: sourceFixture.root, releaseDirectory: tamperedDir }),
        (err) => err instanceof OperatorReleaseError && err.code === 'ERR_OPERATOR_RELEASE_MANIFEST'
      );
    } finally {
      rmSync(tamperedDir, { recursive: true, force: true });
    }
  });
});
