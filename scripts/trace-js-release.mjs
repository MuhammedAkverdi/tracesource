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
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';

const HEX_40 = /^[a-f0-9]{40}$/u;
const NODE_ENGINE = '>=18.0.0';
const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies'
];
const FORBIDDEN_ARCHIVE_PATH = /(^|\/)(?:__tests__|test|tests|fixtures?|coverage|\.git)(?:\/|$)|(?:\.tmp|\.bak|\.log)$/iu;
const PRIVATE_ABSOLUTE_PATH = /(?:[a-z]:[\\/](?:users|documents and settings)[\\/][^\\/]+|\/(?:home|users)\/[^/]+)/iu;

export class ReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new ReleaseError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function run(name, args, options = {}) {
  let executable = name;
  let commandArguments = args;
  if (process.platform === 'win32' && name === 'npm') {
    const npmCli = resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (!existsSync(npmCli)) {
      fail('ERR_RELEASE_TOOL', 'The npm CLI could not be located beside Node.js.');
    }
    executable = process.execPath;
    commandArguments = [npmCli, ...args];
  }
  const result = spawnSync(executable, commandArguments, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: options.env || process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) {
    fail(
      options.code || 'ERR_RELEASE_TOOL',
      `${name} failed during TRACE JavaScript release generation.`
    );
  }
  return result.stdout.trim();
}

function readJson(path, code = 'ERR_RELEASE_METADATA') {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(code, 'Required TRACE release JSON is missing or malformed.');
  }
}

function exactJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assertExactObject(value, expected, description) {
  const normalized = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
  if (!exactJson(normalized, expected)) {
    fail('ERR_RELEASE_METADATA', `${description} does not match the TRACE distribution contract.`);
  }
}

function assertNoForbiddenDependencies(packageJson) {
  for (const section of DEPENDENCY_SECTIONS) {
    const dependencies = packageJson[section] || {};
    if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
      fail('ERR_RELEASE_METADATA', `${section} must be an object when present.`);
    }
    for (const [name, specification] of Object.entries(dependencies)) {
      if (
        typeof specification !== 'string'
        || /^(?:workspace|link|file):/iu.test(specification)
        || isAbsolute(specification)
        || /^[a-z]:[\\/]/iu.test(specification)
      ) {
        fail(
          'ERR_RELEASE_FORBIDDEN_DEPENDENCY',
          `Package dependency ${name} uses a forbidden distribution source.`
        );
      }
    }
  }
}

function getGitIdentity(repositoryRoot) {
  const head = run('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
    code: 'ERR_RELEASE_GIT_IDENTITY'
  });
  if (!HEX_40.test(head)) {
    fail('ERR_RELEASE_GIT_IDENTITY', 'TRACE source commit is not an exact lowercase Git identity.');
  }
  const status = run(
    'git',
    ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'],
    { code: 'ERR_RELEASE_GIT_IDENTITY' }
  );
  if (status !== '') {
    fail('ERR_RELEASE_REPOSITORY_DIRTY', 'TRACE JavaScript releases require a clean source repository.');
  }
  return head;
}

function loadContract(repositoryRoot) {
  const contract = readJson(join(repositoryRoot, 'distribution', 'javascript-packages.json'));
  if (
    !contract
    || contract.schemaVersion !== '1.0.0'
    || typeof contract.traceVersion !== 'string'
    || !Array.isArray(contract.packages)
    || contract.packages.length === 0
  ) {
    fail('ERR_RELEASE_CONTRACT', 'TRACE JavaScript distribution contract is invalid.');
  }
  const names = new Set();
  for (const item of contract.packages) {
    if (
      !item
      || typeof item.directory !== 'string'
      || typeof item.name !== 'string'
      || item.version !== contract.traceVersion
      || names.has(item.name)
      || !Array.isArray(item.files)
      || !Array.isArray(item.archiveFiles)
      || !Array.isArray(item.publicSymbols)
    ) {
      fail('ERR_RELEASE_CONTRACT', 'TRACE JavaScript package contract is incomplete or inconsistent.');
    }
    names.add(item.name);
  }
  return contract;
}

function auditSourceMetadata(repositoryRoot, contract) {
  for (const item of contract.packages) {
    const packageDirectory = resolve(repositoryRoot, item.directory);
    const rel = relative(realpathSync(repositoryRoot), realpathSync(packageDirectory));
    if (rel.startsWith('..') || isAbsolute(rel)) {
      fail('ERR_RELEASE_CONTRACT', 'A package directory escapes the TRACE repository.');
    }
    const packageJson = readJson(join(packageDirectory, 'package.json'));
    assertNoForbiddenDependencies(packageJson);
    if (
      packageJson.name !== item.name
      || packageJson.version !== item.version
      || packageJson.type !== 'module'
      || packageJson.main !== item.main
      || packageJson.private === true
      || packageJson.engines?.node !== NODE_ENGINE
    ) {
      fail('ERR_RELEASE_METADATA', `Package metadata for ${item.name} does not match its public contract.`);
    }
    assertExactObject(packageJson.exports, item.exports, `${item.name} exports`);
    if (item.bin) {
      assertExactObject(packageJson.bin, item.bin, `${item.name} bin`);
      for (const target of Object.values(item.bin)) {
        if (typeof target !== 'string' || !existsSync(join(packageDirectory, target))) {
          fail('ERR_RELEASE_ENTRYPOINT_MISSING', `${item.name} has a missing bin entrypoint.`);
        }
      }
    } else if (packageJson.bin) {
      fail('ERR_RELEASE_METADATA', `${item.name} contains unexpected bin definition.`);
    }
    if (!exactJson(packageJson.files, item.files)) {
      fail('ERR_RELEASE_METADATA', `${item.name} shipped-file allowlist is invalid.`);
    }
    assertExactObject(packageJson.dependencies, item.dependencies, `${item.name} runtime dependencies`);
    assertExactObject(packageJson.peerDependencies, item.peerDependencies, `${item.name} peer dependencies`);
    for (const target of Object.values(item.exports)) {
      if (typeof target !== 'string' || !existsSync(join(packageDirectory, target))) {
        fail('ERR_RELEASE_ENTRYPOINT_MISSING', `${item.name} has a missing exported entrypoint.`);
      }
    }
  }
}

function safeArchivePaths(archivePath) {
  const listing = run('tar', ['-tzf', archivePath], { code: 'ERR_RELEASE_ARCHIVE' });
  const paths = listing.split(/\r?\n/u).filter(Boolean).map((entry) => entry.replace(/\\/gu, '/'));
  for (const path of paths) {
    if (
      path.startsWith('/')
      || /^[a-z]:\//iu.test(path)
      || path.split('/').includes('..')
      || (path !== 'package' && !path.startsWith('package/'))
    ) {
      fail('ERR_RELEASE_ARCHIVE', 'Package archive contains an unsafe path.');
    }
  }
  return paths;
}

function walkFiles(root, current = root, result = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    const archivePath = relative(root, path).split(sep).join('/');
    if (entry.isSymbolicLink()) {
      fail('ERR_RELEASE_ARCHIVE', `Package archive contains a symbolic link: ${archivePath}`);
    }
    if (entry.isDirectory()) walkFiles(root, path, result);
    else if (entry.isFile()) result.push({ archivePath, path });
    else fail('ERR_RELEASE_ARCHIVE', `Package archive contains an unsupported entry: ${archivePath}`);
  }
  return result;
}

function auditExtractedPackage({ archivePath, contractItem, repositoryRoot }) {
  safeArchivePaths(archivePath);
  const auditRoot = mkdtempSync(join(tmpdir(), 'trace-012a-package-audit-'));
  try {
    run('tar', ['-xzf', archivePath, '-C', auditRoot], { code: 'ERR_RELEASE_ARCHIVE' });
    const entries = walkFiles(auditRoot).sort((left, right) => left.archivePath.localeCompare(right.archivePath, 'en'));
    const actualPaths = entries.map((entry) => entry.archivePath);
    const expectedPaths = [...contractItem.archiveFiles].sort((left, right) => left.localeCompare(right, 'en'));
    if (!exactJson(actualPaths, expectedPaths)) {
      fail('ERR_RELEASE_CONTENTS', `${contractItem.name} archive contents do not match the allowlist.`);
    }
    for (const entry of entries) {
      if (FORBIDDEN_ARCHIVE_PATH.test(entry.archivePath)) {
        fail('ERR_RELEASE_FORBIDDEN_FILE', `${contractItem.name} ships a forbidden development file.`);
      }
      const bytes = readFileSync(entry.path);
      if (!bytes.includes(0)) {
        const text = bytes.toString('utf8');
        const canonicalRoot = realpathSync(repositoryRoot);
        if (
          text.includes(canonicalRoot)
          || text.includes(canonicalRoot.replace(/\\/gu, '/'))
          || PRIVATE_ABSOLUTE_PATH.test(text)
        ) {
          fail('ERR_RELEASE_PRIVATE_PATH', `${contractItem.name} embeds a private absolute path.`);
        }
      }
    }
    const packedPackageJson = readJson(join(auditRoot, 'package', 'package.json'));
    assertNoForbiddenDependencies(packedPackageJson);
    if (
      packedPackageJson.name !== contractItem.name
      || packedPackageJson.version !== contractItem.version
      || packedPackageJson.main !== contractItem.main
      || packedPackageJson.engines?.node !== NODE_ENGINE
    ) {
      fail('ERR_RELEASE_METADATA', `${contractItem.name} packed metadata does not match its contract.`);
    }
    assertExactObject(packedPackageJson.exports, contractItem.exports, `${contractItem.name} packed exports`);
    if (contractItem.bin) {
      assertExactObject(packedPackageJson.bin, contractItem.bin, `${contractItem.name} packed bin`);
      for (const target of Object.values(contractItem.bin)) {
        const archiveTarget = `package/${target.replace(/^\.\//u, '')}`;
        if (!actualPaths.includes(archiveTarget)) {
          fail('ERR_RELEASE_ENTRYPOINT_MISSING', `${contractItem.name} packed bin entrypoint is missing.`);
        }
      }
    } else if (packedPackageJson.bin) {
      fail('ERR_RELEASE_METADATA', `${contractItem.name} packed archive contains unexpected bin definition.`);
    }
    assertExactObject(packedPackageJson.dependencies, contractItem.dependencies, `${contractItem.name} packed runtime dependencies`);
    assertExactObject(packedPackageJson.peerDependencies, contractItem.peerDependencies, `${contractItem.name} packed peer dependencies`);
    for (const target of Object.values(contractItem.exports)) {
      const archiveTarget = `package/${target.replace(/^\.\//u, '')}`;
      if (!actualPaths.includes(archiveTarget)) {
        fail('ERR_RELEASE_ENTRYPOINT_MISSING', `${contractItem.name} packed entrypoint is missing.`);
      }
    }
    const files = entries.map((entry) => {
      const bytes = readFileSync(entry.path);
      return {
        path: entry.archivePath,
        size: bytes.length,
        sha256: sha256(bytes)
      };
    });
    return { files, contentSha256: sha256(Buffer.from(JSON.stringify(files), 'utf8')) };
  } finally {
    rmSync(auditRoot, { recursive: true, force: true });
  }
}

function packPackage(repositoryRoot, stagingDirectory, contractItem) {
  const packageDirectory = resolve(repositoryRoot, contractItem.directory);
  const npmCache = mkdtempSync(join(tmpdir(), 'trace-012a-npm-cache-'));
  let stdout;
  try {
    stdout = run(
      'npm',
      ['pack', '--json', '--pack-destination', stagingDirectory],
      {
        cwd: packageDirectory,
        code: 'ERR_RELEASE_PACKAGE_GENERATION',
        env: { ...process.env, npm_config_cache: npmCache }
      }
    );
  } finally {
    rmSync(npmCache, { recursive: true, force: true });
  }
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    fail('ERR_RELEASE_PACKAGE_GENERATION', 'npm pack returned malformed machine output.');
  }
  if (!Array.isArray(result) || result.length !== 1 || typeof result[0].filename !== 'string') {
    fail('ERR_RELEASE_PACKAGE_GENERATION', 'npm pack did not produce exactly one package artifact.');
  }
  if (
    basename(result[0].filename) !== result[0].filename
    || !/^[a-z0-9][a-z0-9._-]*\.tgz$/u.test(result[0].filename)
  ) {
    fail('ERR_RELEASE_PACKAGE_GENERATION', 'npm pack returned an unsafe artifact filename.');
  }
  const archivePath = join(stagingDirectory, result[0].filename);
  if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
    fail('ERR_RELEASE_PACKAGE_GENERATION', 'npm pack did not create the expected artifact.');
  }
  const audit = auditExtractedPackage({ archivePath, contractItem, repositoryRoot });
  const archiveBytes = readFileSync(archivePath);
  return {
    packageName: contractItem.name,
    packageVersion: contractItem.version,
    artifactFilename: result[0].filename,
    artifactType: 'npm-tarball',
    sha256: sha256(archiveBytes),
    contentSha256: audit.contentSha256,
    files: audit.files
  };
}

export function verifyTraceJsRelease({ repositoryRoot, releaseDirectory }) {
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const canonicalReleaseDirectory = realpathSync(resolve(releaseDirectory));
  const manifestPath = join(canonicalReleaseDirectory, 'trace-js-release-manifest.json');
  const manifest = readJson(manifestPath, 'ERR_RELEASE_MANIFEST');
  const contract = loadContract(canonicalRepositoryRoot);
  const expectedHead = getGitIdentity(canonicalRepositoryRoot);
  if (
    !manifest
    || manifest.schemaVersion !== '1.0.0'
    || manifest.traceVersion !== contract.traceVersion
    || manifest.traceSourceCommit !== expectedHead
    || !Array.isArray(manifest.artifacts)
    || manifest.artifacts.length !== contract.packages.length
    || Object.keys(manifest).some((key) => /consumer/iu.test(key))
  ) {
    fail('ERR_RELEASE_MANIFEST', 'TRACE JavaScript release manifest identity is invalid.');
  }
  const expectedNames = [...contract.packages].map((item) => item.name).sort((a, b) => a.localeCompare(b, 'en'));
  const actualNames = manifest.artifacts.map((item) => item.packageName).sort((a, b) => a.localeCompare(b, 'en'));
  if (!exactJson(actualNames, expectedNames)) {
    fail('ERR_RELEASE_MANIFEST', 'TRACE JavaScript release manifest package set is invalid.');
  }
  for (const artifact of manifest.artifacts) {
    const contractItem = contract.packages.find((item) => item.name === artifact.packageName);
    if (
      !contractItem
      || artifact.packageVersion !== contractItem.version
      || artifact.artifactType !== 'npm-tarball'
      || typeof artifact.artifactFilename !== 'string'
      || basename(artifact.artifactFilename) !== artifact.artifactFilename
      || !/^[a-z0-9][a-z0-9._-]*\.tgz$/u.test(artifact.artifactFilename)
      || !/^[a-f0-9]{64}$/u.test(artifact.sha256 || '')
      || !/^[a-f0-9]{64}$/u.test(artifact.contentSha256 || '')
      || !Array.isArray(artifact.files)
    ) {
      fail('ERR_RELEASE_MANIFEST', 'TRACE JavaScript release artifact metadata is invalid.');
    }
    const archivePath = join(canonicalReleaseDirectory, artifact.artifactFilename);
    if (!existsSync(archivePath) || sha256(readFileSync(archivePath)) !== artifact.sha256) {
      fail('ERR_RELEASE_ARTIFACT_HASH', 'TRACE JavaScript release artifact hash mismatch.');
    }
    const audit = auditExtractedPackage({ archivePath, contractItem, repositoryRoot: canonicalRepositoryRoot });
    if (audit.contentSha256 !== artifact.contentSha256 || !exactJson(audit.files, artifact.files)) {
      fail('ERR_RELEASE_ARTIFACT_HASH', 'TRACE JavaScript release content inventory mismatch.');
    }
  }
  return manifest;
}

export function buildTraceJsRelease({ repositoryRoot, outputDirectory }) {
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const requestedOutput = resolve(outputDirectory);
  if (existsSync(requestedOutput)) {
    fail('ERR_RELEASE_OUTPUT_EXISTS', 'TRACE JavaScript release output already exists.');
  }
  const traceSourceCommit = getGitIdentity(canonicalRepositoryRoot);
  const contract = loadContract(canonicalRepositoryRoot);
  auditSourceMetadata(canonicalRepositoryRoot, contract);

  mkdirSync(dirname(requestedOutput), { recursive: true });
  const stagingDirectory = join(dirname(requestedOutput), `.trace-js-release-${randomUUID()}`);
  let published = false;
  try {
    mkdirSync(stagingDirectory, { recursive: false });
    const artifacts = contract.packages
      .map((item) => packPackage(canonicalRepositoryRoot, stagingDirectory, item))
      .sort((left, right) => left.packageName.localeCompare(right.packageName, 'en'));
    if (getGitIdentity(canonicalRepositoryRoot) !== traceSourceCommit) {
      fail('ERR_RELEASE_GIT_IDENTITY', 'TRACE source identity changed during release generation.');
    }
    const manifest = {
      schemaVersion: '1.0.0',
      traceVersion: contract.traceVersion,
      traceSourceCommit,
      artifacts
    };
    writeFileSync(
      join(stagingDirectory, 'trace-js-release-manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8'
    );
    renameSync(stagingDirectory, requestedOutput);
    published = true;
    verifyTraceJsRelease({
      repositoryRoot: canonicalRepositoryRoot,
      releaseDirectory: requestedOutput
    });
    return manifest;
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
