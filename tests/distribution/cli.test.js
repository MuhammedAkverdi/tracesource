import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildTraceJsRelease } from '../../scripts/trace-js-release.mjs';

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

function git(repositoryRoot, args) {
  return execFileSync('git', ['-C', repositoryRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function copyFixtureFile(root, relativePath) {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(traceRoot, relativePath), destination);
}

function createOwnedDirectory(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const ownershipId = randomUUID();
  writeFileSync(join(root, '.trace-012c-owner'), ownershipId, 'utf8');
  return { root, ownershipId, prefix };
}

function removeOwnedDirectory(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const canonicalRoot = realpathSync(fixture.root);
  const canonicalTemp = realpathSync(tmpdir());
  if (
    dirname(canonicalRoot).toLocaleLowerCase('en-US') !== canonicalTemp.toLocaleLowerCase('en-US')
    || !basenameMatches(canonicalRoot, fixture.prefix)
    || readFileSync(join(canonicalRoot, '.trace-012c-owner'), 'utf8') !== fixture.ownershipId
  ) {
    throw new Error('Refusing to remove an unowned TRACE-012C fixture.');
  }
  rmSync(canonicalRoot, { recursive: true, force: true });
}

function basenameMatches(path, prefix) {
  const base = path.split(/[\\/]/u).pop();
  return base.startsWith(prefix);
}

function createSourceFixture() {
  const fixture = createOwnedDirectory('TRACE 012C İ source ');
  for (const relativePath of fixtureFiles) copyFixtureFile(fixture.root, relativePath);
  writeFileSync(join(fixture.root, '.gitignore'), 'release*/\nnode_modules/\n', 'utf8');
  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE 012C Test']);
  git(fixture.root, ['config', 'user.email', 'trace-012c@example.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'Create clean TRACE JavaScript source']);
  return fixture;
}

function installPackages(consumerRoot, releaseDirectory) {
  const manifest = JSON.parse(readFileSync(join(releaseDirectory, 'trace-js-release-manifest.json'), 'utf8'));
  const archives = manifest.artifacts.map((a) => join(releaseDirectory, a.artifactFilename));

  writeFileSync(
    join(consumerRoot, 'package.json'),
    JSON.stringify({
      name: 'trace-012c-consumer',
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
const { dirname, join, relative } = require('node:path');

const [tool, ...args] = process.argv.slice(2);
const logPath = process.env.TRACE_FIXTURE_LOG;
if (logPath) {
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, JSON.stringify({ tool, cwd: process.cwd(), args }) + '\\n', 'utf8');
}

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
  const mode = process.env.TRACE_TEST_FRONTEND_MODE || 'success';
  if (mode === 'fail') process.exit(31);
  const output = join(process.env.TRACE_MANIFEST_DIR, 'manifest.json');
  if (mode === 'missing') process.exit(0);
  if (mode === 'malformed') writeJson(output, '{not-json');
  else {
    const val = mode === 'mismatch' ? manifest('0'.repeat(40)) : manifest();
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
}

if (tool === 'MVN') {
  const mode = process.env.TRACE_TEST_BACKEND_MODE || 'success';
  if (mode === 'maven-fail') process.exit(41);
}

if (tool === 'JAVA') {
  const mode = process.env.TRACE_TEST_BACKEND_MODE || 'success';
  if (mode === 'fail') process.exit(42);
  const output = args.find((arg) => arg.endsWith('.json')) || args.at(-2);
  if (mode === 'missing') process.exit(0);
  if (mode === 'malformed') writeJson(output, '{not-json');
  else if (mode === 'mismatch') writeJson(output, javaIndex('f'.repeat(40)));
  else writeJson(output, javaIndex());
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

test('TRACE-012C Minimal Packaged CLI + Vite Integration', async (t) => {
  const source = createSourceFixture();
  const releaseParent = createOwnedDirectory('TRACE 012C İ release ');
  const releaseDir = join(releaseParent.root, 'release');

  let consumerFixture;

  try {
    buildTraceJsRelease({ repositoryRoot: source.root, outputDirectory: releaseDir });

    consumerFixture = createOwnedDirectory('TRACE 012C İ isolated consumer ');
    installPackages(consumerFixture.root, releaseDir);

    // Initial git repo in consumer
    git(consumerFixture.root, ['init']);
    git(consumerFixture.root, ['config', 'user.name', 'Consumer Developer']);
    git(consumerFixture.root, ['config', 'user.email', 'consumer@example.invalid']);
    writeFileSync(
      join(consumerFixture.root, '.gitignore'),
      '.trace/\nnode_modules/\n.npm-cache/\nbuild/\ndeploy/\n**/build/\n**/dist/\ndist/\nfake-bin/\n*.jar\n*.mjs\n',
      'utf8'
    );
    git(consumerFixture.root, ['add', '.']);
    git(consumerFixture.root, ['commit', '-m', 'Initial consumer commit']);

    await t.test('1 trace --help outputs CLI usage and exits 0', () => {
      const result = runTraceCli(consumerFixture.root, ['--help']);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /Usage: trace <command>/);
      assert.match(result.stdout, /init/);
      assert.match(result.stdout, /validate/);
      assert.match(result.stdout, /generate/);
    });

    await t.test('2 unknown command prints error and exits 1', () => {
      const result = runTraceCli(consumerFixture.root, ['bogus-command']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ERR_TRACE_CLI_USAGE/);
    });

    await t.test('3 trace init creates valid trace.config.json', () => {
      mkdirSync(join(consumerFixture.root, 'Frontend İ UI'), { recursive: true });
      mkdirSync(join(consumerFixture.root, 'Backend İ API'), { recursive: true });
      writeFileSync(join(consumerFixture.root, 'Frontend İ UI', '.gitkeep'), '', 'utf8');
      writeFileSync(join(consumerFixture.root, 'Backend İ API', '.gitkeep'), '', 'utf8');
      git(consumerFixture.root, ['add', '.']);
      git(consumerFixture.root, ['commit', '-m', 'Add project directories']);

      const result = runTraceCli(consumerFixture.root, [
        'init',
        '--frontend-root', 'Frontend İ UI',
        '--frontend-strategy', 'vite',
        '--backend-root', 'Backend İ API',
        '--backend-strategy', 'maven',
        '--artifacts-output-dir', 'deploy/artifacts'
      ]);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /\[OK\] TRACE project configuration initialized/);

      const configPath = join(consumerFixture.root, 'trace.config.json');
      assert.ok(existsSync(configPath));
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      assert.equal(config.version, '1.0.0');
      assert.equal(config.frontend.root, 'Frontend İ UI');
      assert.equal(config.frontend.strategy, 'vite');
      assert.equal(config.backend.root, 'Backend İ API');
      assert.equal(config.backend.strategy, 'maven');
      assert.equal(config.artifacts.outputDir, 'deploy/artifacts');
    });

    await t.test('4 trace init fails closed if trace.config.json already exists', () => {
      const result = runTraceCli(consumerFixture.root, [
        'init',
        '--frontend-root', 'Frontend İ UI',
        '--backend-root', 'Backend İ API',
        '--artifacts-output-dir', 'deploy/artifacts'
      ]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ERR_TRACE_CONFIG_EXISTS/);
    });

    await t.test('5 trace init fails closed if git is dirty', () => {
      const dirtyDir = createOwnedDirectory('TRACE 012C İ dirty init ');
      try {
        installPackages(dirtyDir.root, releaseDir);
        mkdirSync(join(dirtyDir.root, 'frontend'), { recursive: true });
        mkdirSync(join(dirtyDir.root, 'backend'), { recursive: true });
        git(dirtyDir.root, ['init']);
        git(dirtyDir.root, ['config', 'user.name', 'Dirty']);
        git(dirtyDir.root, ['config', 'user.email', 'dirty@example.invalid']);
        git(dirtyDir.root, ['add', '.']);
        git(dirtyDir.root, ['commit', '-m', 'Initial']);
        writeFileSync(join(dirtyDir.root, 'uncommitted.txt'), 'dirty\n', 'utf8');

        const result = runTraceCli(dirtyDir.root, [
          'init',
          '--frontend-root', 'frontend',
          '--backend-root', 'backend',
          '--artifacts-output-dir', 'artifacts'
        ]);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ERR_TRACE_REPOSITORY_DIRTY/);
        assert.equal(existsSync(join(dirtyDir.root, 'trace.config.json')), false);
      } finally {
        removeOwnedDirectory(dirtyDir);
      }
    });

    await t.test('6 trace validate checks valid configuration', () => {
      git(consumerFixture.root, ['add', '.']);
      git(consumerFixture.root, ['commit', '-m', 'Commit trace.config.json']);

      const result = runTraceCli(consumerFixture.root, ['validate']);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /\[OK\] TRACE project configuration valid/);
    });

    await t.test('7 trace validate --json outputs machine readable JSON', () => {
      const result = runTraceCli(consumerFixture.root, ['validate', '--json']);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      const json = JSON.parse(result.stdout.trim());
      assert.equal(json.frontend.strategy, 'vite');
      assert.equal(json.backend.strategy, 'maven');
      assert.equal(json.git.isClean, true);
      assert.match(json.git.commitHash, /^[a-f0-9]{40}$/);
    });

    await t.test('8 trace validate --json-base64 outputs base64 encoded JSON', () => {
      const result = runTraceCli(consumerFixture.root, ['validate', '--json-base64']);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      const decoded = Buffer.from(result.stdout.trim(), 'base64').toString('utf8');
      const json = JSON.parse(decoded);
      assert.equal(json.frontend.strategy, 'vite');
      assert.equal(json.git.isClean, true);
    });

    await t.test('9 trace validate fails closed on dirty repository', () => {
      writeFileSync(join(consumerFixture.root, 'dirty.txt'), 'dirty\n', 'utf8');
      const result = runTraceCli(consumerFixture.root, ['validate']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ERR_TRACE_REPOSITORY_DIRTY/);
      rmSync(join(consumerFixture.root, 'dirty.txt'));
    });

    await t.test('10 trace generate produces CONFIRMED artifacts with consumer Git commit', () => {
      const fakeBin = setupMockTools(consumerFixture.root);
      const fakeJar = join(consumerFixture.root, 'fake-indexer.jar');
      writeFileSync(fakeJar, 'fake jar', 'utf8');
      writeFileSync(join(consumerFixture.root, 'Backend İ API', 'pom.xml'), `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example.fixture</groupId>
  <artifactId>backend</artifactId>
  <version>1.0.0</version>
</project>\n`, 'utf8');
      writeFileSync(join(consumerFixture.root, 'Frontend İ UI', 'package.json'), '{"name":"ui"}\n', 'utf8');
      git(consumerFixture.root, ['add', '.']);
      git(consumerFixture.root, ['commit', '-m', 'Setup mock project for generation']);

      const consumerHead = git(consumerFixture.root, ['rev-parse', 'HEAD']);
      const sourceHead = git(source.root, ['rev-parse', 'HEAD']);
      assert.notEqual(consumerHead, sourceHead);

      const delimiter = process.platform === 'win32' ? ';' : ':';
      const result = runTraceCli(
        consumerFixture.root,
        ['generate', '--indexer-jar', fakeJar],
        {
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          TRACE_INDEXER_JAR: fakeJar,
          TRACE_TEST_REPO_ROOT: consumerFixture.root
        }
      );
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /\[OK\] TRACE artifacts generated and verified successfully/);

      const manifestPath = join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json');
      const javaIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json');
      assert.ok(existsSync(manifestPath), 'manifest.json missing');
      assert.ok(existsSync(javaIndexPath), 'java-index.json missing');

      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const javaIndex = JSON.parse(readFileSync(javaIndexPath, 'utf8'));

      assert.equal(manifest.git.commitHash, consumerHead);
      assert.equal(manifest.git.isClean, true);
      assert.equal(manifest.git.evidenceLevel, 'CONFIRMED');
      assert.equal(javaIndex.git.commitHash, consumerHead);
      assert.equal(javaIndex.git.isClean, true);

      // Verify staging directory is cleaned up and all multi-target artifacts exist
      const artifactFiles = readdirSync(join(consumerFixture.root, 'deploy', 'artifacts'));
      assert.deepEqual(artifactFiles.sort(), ['enterprise-provenance.json', 'java-index.json', 'manifest.json', 'multi-target-evidence.json', 'multi-target-plan.json', 'project-topology.json', 'targets']);
    });


    await t.test('MVP analyze deterministic reports and fail-closed CLI', async (t) => {
      const fakeBin = setupMockTools(consumerFixture.root);
      const fakeJar = join(consumerFixture.root, 'fake-indexer.jar');
      const delimiter = process.platform === 'win32' ? ';' : ':';
      const env = { PATH: fakeBin + delimiter + process.env.PATH, TRACE_TEST_REPO_ROOT: consumerFixture.root };
      const args = ['analyze', '--repository-root', consumerFixture.root, '--indexer-jar', fakeJar];
      const reportPath = join(consumerFixture.root, '.trace', 'report.json');
      const htmlPath = join(consumerFixture.root, '.trace', 'report.html');
      const run = extra => runTraceCli(consumerFixture.root, args, { ...env, ...extra });
      const first = run();
      assert.equal(first.status, 0, first.stderr);
      assert.match(first.stdout, /TRACE analysis complete/);
      const bytes = readFileSync(reportPath);
      const report = JSON.parse(bytes);
      assert.deepEqual(report.counts, { CONFIRMED: 0, TRACE_STOPPED: 1, UNVERIFIED: 0 });
      assert.equal(run().status, 0);
      assert.deepEqual(readFileSync(reportPath), bytes);
      assert.equal(git(consumerFixture.root, ['status', '--porcelain']), '');
      for (const [variable, mode] of [['TRACE_TEST_FRONTEND_MODE', 'malformed'], ['TRACE_TEST_FRONTEND_MODE', 'mismatch'], ['TRACE_TEST_BACKEND_MODE', 'malformed'], ['TRACE_TEST_BACKEND_MODE', 'mismatch'], ['TRACE_TEST_FRONTEND_MODE', 'fail']]) {
        await t.test(variable + ':' + mode, () => {
          writeFileSync(reportPath, 'stale'); writeFileSync(htmlPath, 'stale');
          assert.equal(run({ [variable]: mode }).status, 1);
          assert.equal(existsSync(reportPath), false);
          assert.equal(existsSync(htmlPath), false);
        });
      }
      await t.test('dirty repository clears previous success', () => {
        writeFileSync(join(consumerFixture.root, 'dirty.txt'), 'dirty');
        assert.equal(run().status, 1);
        rmSync(join(consumerFixture.root, 'dirty.txt'));
      });
      const configPath = join(consumerFixture.root, 'trace.config.json');
      const configBytes = readFileSync(configPath);
      await t.test('missing and malformed config', () => {
        try {
          rmSync(configPath);
          assert.equal(run().status, 1);
          writeFileSync(configPath, '{}');
          assert.equal(run().status, 1);
        } finally { writeFileSync(configPath, configBytes); }
      });
      assert.equal(run().status, 0);
      const api = await import(pathToFileURL(join(consumerFixture.root, 'node_modules/@trace/cli/src/analyze.js')));
      const config = { artifacts: { outputDir: join(consumerFixture.root, 'deploy/artifacts') }, git: report.git };
      const manifestPath = join(config.artifacts.outputDir, 'manifest.json');
      const entryPath = join(consumerFixture.root, 'Frontend İ UI/dist/index.html');
      const originalManifest = readFileSync(manifestPath);
      const originalHtml = readFileSync(entryPath);
      const rewrite = value => {
        const text = JSON.stringify(value);
        writeFileSync(manifestPath, text);
        const identity = { version: 1, buildId: value.buildId, git: value.git, manifestSha256: createHash('sha256').update(text).digest('hex') };
        writeFileSync(entryPath, '<script id="__trace-build-identity" type="application/json">' + JSON.stringify(identity) + '</script>');
      };
      for (const [name, mutate] of [
        ['null edge', m => m.edges.push(null)],
        ['unknown edge', m => m.edges.push({ type: 'AI_GUESSED' })],
        ['malformed mapping', m => m.mappings.push({ traceId: 'f'.repeat(64) })],
        ['wrong source hash', m => m.mappings.push({ traceId: 'a'.repeat(64), file: 'Frontend İ UI/package.json', line: 1, column: 0, tag: 'div', fileSha256: '0'.repeat(64) })],
        ['outside source', m => m.mappings.push({ traceId: 'a'.repeat(64), file: '../outside.tsx', line: 1, column: 0, tag: 'div', fileSha256: '0'.repeat(64) })],
        ['duplicate mapping', m => { const mapping = { traceId: 'a'.repeat(64), file: 'Frontend İ UI/package.json', line: 1, column: 0, tag: 'div', fileSha256: createHash('sha256').update(readFileSync(join(consumerFixture.root, 'Frontend İ UI/package.json'))).digest('hex') }; m.mappings.push(mapping, mapping); }],
        ['outside path', m => m.runtime.entryHtml = '../outside.html'],
        ['provenance mismatch', m => m.provenance.javaIndexSha256 = '0'.repeat(64)]
      ]) {
        await t.test(name, () => {
          try { const m = JSON.parse(originalManifest); mutate(m); rewrite(m); assert.throws(() => api.assembleLocalReport(consumerFixture.root, config)); }
          finally { writeFileSync(manifestPath, originalManifest); writeFileSync(entryPath, originalHtml); }
        });
      }
      await t.test('HTML escapes evidence and has no active scripts', () => {
        const rendered = api.renderLocalReport({ ...report, boundary: '<script>alert(1)</script>' });
        assert.ok(!rendered.includes('<script>'));
        assert.ok(rendered.includes('&lt;script&gt;'));
        assert.ok(rendered.includes('Content-Security-Policy'));
      });
      const javaIndexPath = join(config.artifacts.outputDir, 'java-index.json');
      const originalJavaIndex = readFileSync(javaIndexPath);
      await t.test('java index record accepts valid moduleId and rejects invalid moduleId', () => {
        try {
          const ji = JSON.parse(originalJavaIndex);
          ji.records = [{
            packageName: 'example',
            className: 'Service',
            methodName: 'run',
            parameterTypes: '()',
            canonicalIdentity: 'example.Service#run()',
            relativeFile: null,
            line: null,
            column: null,
            fileSha256: null,
            methodId: 'a'.repeat(64),
            moduleId: 'maven-module:' + 'b'.repeat(64),
            inheritedSynthetic: true,
            callsites: []
          }];
          const jiText = JSON.stringify(ji);
          writeFileSync(javaIndexPath, jiText);
          const manifestObj = JSON.parse(originalManifest);
          manifestObj.provenance.javaIndexSha256 = createHash('sha256').update(jiText).digest('hex');
          rewrite(manifestObj);
          const rep = api.assembleLocalReport(consumerFixture.root, config);
          assert.ok(rep.entries.some(e => e.kind === 'JAVA_INDEX_FACT' && e.evidence.moduleId === 'maven-module:' + 'b'.repeat(64)));

          ji.records[0].moduleId = 12345;
          const badJiText = JSON.stringify(ji);
          writeFileSync(javaIndexPath, badJiText);
          manifestObj.provenance.javaIndexSha256 = createHash('sha256').update(badJiText).digest('hex');
          rewrite(manifestObj);
          assert.throws(() => api.assembleLocalReport(consumerFixture.root, config));
        } finally {
          writeFileSync(javaIndexPath, originalJavaIndex);
          writeFileSync(manifestPath, originalManifest);
          writeFileSync(entryPath, originalHtml);
        }
      });
      await t.test('manifest accepts valid workspace and rejects tampered workspace', () => {
        try {
          const manifestObj = JSON.parse(originalManifest);
          const rep = api.assembleLocalReport(consumerFixture.root, config);
          assert.ok(rep);

          manifestObj.workspace = {
            schemaVersion: '1.0.0',
            strategy: 'frontend-workspace',
            git: { commitHash: config.git.commitHash, isClean: true },
            packages: [],
            aliases: [],
            dependencies: [],
            workspaceSha256: 'a'.repeat(64)
          };
          rewrite(manifestObj);
          assert.throws(() => api.assembleLocalReport(consumerFixture.root, config));
        } finally {
          writeFileSync(manifestPath, originalManifest);
          writeFileSync(entryPath, originalHtml);
        }
      });
      await t.test('manifest accepts valid topology and rejects tampered topology', () => {
        try {
          const manifestObj = JSON.parse(originalManifest);
          const rep = api.assembleLocalReport(consumerFixture.root, config);
          assert.ok(rep);

          manifestObj.topology = {
            schemaVersion: '1.0.0',
            strategy: 'enterprise-project-topology',
            git: { commitHash: config.git.commitHash, isClean: true },
            sources: {
              buildGraphSha256: null,
              workspaceSha256: null
            },
            nodes: [
              {
                nodeId: 'repo',
                kind: 'repository',
                relativeRoot: '.',
                evidence: { source: 'git' }
              }
            ],
            edges: []
          };
          manifestObj.topology.topologySha256 = 'a'.repeat(64);
          rewrite(manifestObj);
          assert.throws(() => api.assembleLocalReport(consumerFixture.root, config));
        } finally {
          writeFileSync(manifestPath, originalManifest);
          writeFileSync(entryPath, originalHtml);
        }
      });
    });

    await t.test('11 trace generate fails closed on backend failure and removes stale artifacts', () => {
      const fakeBin = setupMockTools(consumerFixture.root);
      const fakeJar = join(consumerFixture.root, 'fake-indexer.jar');
      const delimiter = process.platform === 'win32' ? ';' : ':';

      // Ensure artifacts exist from previous run
      const manifestPath = join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json');
      const javaIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json');
      mkdirSync(dirname(manifestPath), { recursive: true });
      writeFileSync(manifestPath, '{"stale":true}\n', 'utf8');
      writeFileSync(javaIndexPath, '{"stale":true}\n', 'utf8');
      assert.ok(existsSync(manifestPath));
      assert.ok(existsSync(javaIndexPath));

      const result = runTraceCli(
        consumerFixture.root,
        ['generate', '--indexer-jar', fakeJar],
        {
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          TRACE_TEST_BACKEND_MODE: 'fail',
          TRACE_TEST_REPO_ROOT: consumerFixture.root
        }
      );
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ERR_TRACE_BACKEND_GENERATION/);
      assert.equal(existsSync(manifestPath), false);
      assert.equal(existsSync(javaIndexPath), false);
    });

    await t.test('12 trace generate fails closed on frontend failure', () => {
      const fakeBin = setupMockTools(consumerFixture.root);
      const fakeJar = join(consumerFixture.root, 'fake-indexer.jar');
      const delimiter = process.platform === 'win32' ? ';' : ':';

      const result = runTraceCli(
        consumerFixture.root,
        ['generate', '--indexer-jar', fakeJar],
        {
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          TRACE_TEST_FRONTEND_MODE: 'fail',
          TRACE_TEST_REPO_ROOT: consumerFixture.root
        }
      );
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ERR_TRACE_FRONTEND_GENERATION/);
      assert.equal(existsSync(join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json')), false);
    });

    await t.test('13 trace generate fails closed on dirty repository before generation', () => {
      const fakeJar = join(consumerFixture.root, 'fake-indexer.jar');
      writeFileSync(join(consumerFixture.root, 'dirty-untracked.txt'), 'dirty\n', 'utf8');

      const result = runTraceCli(consumerFixture.root, ['generate', '--indexer-jar', fakeJar]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ERR_TRACE_REPOSITORY_DIRTY/);
      rmSync(join(consumerFixture.root, 'dirty-untracked.txt'));
    });

    await t.test('14 trace programmatic exports work via @trace/cli package import', async () => {
      const verifyScript = join(consumerFixture.root, 'test-api.mjs');
      writeFileSync(
        verifyScript,
        `import assert from 'node:assert/strict';
import { traceInit, traceValidate, traceGenerate, CliError } from '@trace/cli';

assert.equal(typeof traceInit, 'function');
assert.equal(typeof traceValidate, 'function');
assert.equal(typeof traceGenerate, 'function');
assert.equal(typeof CliError, 'function');

const validation = traceValidate({ repositoryRoot: process.cwd() });
assert.equal(validation.config.git.isClean, true);
console.log('API_OK');
`,
        'utf8'
      );

      const res = spawnSync(process.execPath, [verifyScript], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
      assert.match(res.stdout, /API_OK/);
      rmSync(verifyScript);
    });

  } finally {
    if (consumerFixture) removeOwnedDirectory(consumerFixture);
    removeOwnedDirectory(releaseParent);
    removeOwnedDirectory(source);
  }
});
