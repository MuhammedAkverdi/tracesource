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
  utimesSync,
  writeFileSync
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';

const HEX_40 = /^[a-f0-9]{40}$/u;
const HEX_64 = /^[a-f0-9]{64}$/u;
const FORBIDDEN_ENTRY_PATH = /(^|\/)(?:__tests__|tests?|fixtures?|coverage|\.git)(?:\/|$)|\.(?:tmp|bak|log|ts|tsx)$/iu;
const PRIVATE_ABSOLUTE_PATH = /(?:[a-z]:[\\/](?:users|documents and settings)[\\/][^\\/]+|\/(?:home|users)\/[^/]+)/iu;

export class OperatorReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new OperatorReleaseError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: options.env || process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  if (result.error || result.status !== 0) {
    fail(
      options.code || 'ERR_OPERATOR_RELEASE_TOOL',
      `${options.label || executable} failed during TRACE Operator release generation.`
    );
  }
  return result.stdout.trim();
}

function readJson(path, code = 'ERR_OPERATOR_RELEASE_CONTRACT') {
  try {
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
    return JSON.parse(raw);
  } catch {
    fail(code, 'Required TRACE release JSON is missing or malformed.');
  }
}

function exactJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function getGitIdentity(repositoryRoot) {
  const head = run('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
    code: 'ERR_OPERATOR_RELEASE_GIT_IDENTITY',
    label: 'Git identity'
  });
  if (!HEX_40.test(head)) {
    fail('ERR_OPERATOR_RELEASE_GIT_IDENTITY', 'TRACE source commit is not exact.');
  }
  const status = run(
    'git',
    ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'],
    {
      code: 'ERR_OPERATOR_RELEASE_GIT_IDENTITY',
      label: 'Git status'
    }
  );
  if (status !== '') {
    fail('ERR_OPERATOR_RELEASE_REPOSITORY_DIRTY', 'TRACE operator releases require a clean source repository.');
  }
  return head;
}

function loadContract(repositoryRoot) {
  const contract = readJson(join(repositoryRoot, 'distribution', 'operator-artifacts.json'));
  if (
    !contract
    || contract.schemaVersion !== '1.0.0'
    || typeof contract.traceVersion !== 'string'
    || !Array.isArray(contract.artifacts)
    || contract.artifacts.length !== 2
    || !exactJson(Object.keys(contract).sort(), ['artifacts', 'schemaVersion', 'traceVersion'])
  ) {
    fail('ERR_OPERATOR_RELEASE_CONTRACT', 'TRACE operator distribution contract is invalid.');
  }

  const names = new Set();
  for (const artifact of contract.artifacts) {
    if (!artifact || typeof artifact.name !== 'string' || names.has(artifact.name)) {
      fail('ERR_OPERATOR_RELEASE_CONTRACT', 'TRACE operator artifact item is invalid.');
    }
    names.add(artifact.name);

    if (artifact.name === 'devtools-extension') {
      if (
        artifact.directory !== 'apps/devtools-extension'
        || artifact.artifactFilename !== `trace-devtools-extension-${contract.traceVersion}.zip`
        || artifact.artifactType !== 'devtools-extension'
        || !Array.isArray(artifact.requiredEntries)
        || artifact.requiredEntries.length === 0
        || !exactJson(Object.keys(artifact).sort(), ['artifactFilename', 'artifactType', 'directory', 'name', 'requiredEntries'])
      ) {
        fail('ERR_OPERATOR_RELEASE_CONTRACT', 'TRACE devtools-extension contract specification is invalid.');
      }
    } else if (artifact.name === 'trace-server') {
      if (
        artifact.directory !== 'apps/trace-server'
        || artifact.artifactFilename !== `trace-server-${contract.traceVersion}.tar.gz`
        || artifact.artifactType !== 'trace-server'
        || artifact.imageTag !== `trace-server:${contract.traceVersion}`
        || !Array.isArray(artifact.requiredEntries)
        || artifact.requiredEntries.length === 0
        || !exactJson(Object.keys(artifact).sort(), ['artifactFilename', 'artifactType', 'directory', 'imageTag', 'name', 'requiredEntries'])
      ) {
        fail('ERR_OPERATOR_RELEASE_CONTRACT', 'TRACE trace-server contract specification is invalid.');
      }
    } else {
      fail('ERR_OPERATOR_RELEASE_CONTRACT', `Unknown operator artifact: ${artifact.name}`);
    }
  }

  return contract;
}

function safeArchiveListing(archivePath, isGzip = false) {
  const flags = isGzip ? ['-tzf', archivePath] : ['-tf', archivePath];
  const listing = run('tar', flags, { code: 'ERR_OPERATOR_RELEASE_ARCHIVE', label: 'Archive listing' });
  const entries = listing.split(/\r?\n/u).filter(Boolean).map((entry) => entry.replace(/\\/gu, '/'));
  for (const entry of entries) {
    if (entry.startsWith('/') || /^[a-z]:\//iu.test(entry) || entry.split('/').includes('..')) {
      fail('ERR_OPERATOR_RELEASE_ARCHIVE', 'Operator release artifact contains an unsafe path.');
    }
  }
  return entries;
}

function walkFiles(root, current = root, result = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    const archivePath = relative(root, path).split(sep).join('/');
    if (entry.isSymbolicLink()) {
      fail('ERR_OPERATOR_RELEASE_ARCHIVE', `Operator release artifact contains a symbolic link: ${archivePath}`);
    }
    if (entry.isDirectory()) {
      walkFiles(root, path, result);
    } else if (entry.isFile()) {
      result.push({ archivePath, path });
    } else {
      fail('ERR_OPERATOR_RELEASE_ARCHIVE', `Operator release artifact contains an unsupported entry: ${archivePath}`);
    }
  }
  return result;
}

function auditExtractedExtension({ archivePath, contractItem, repositoryRoot }) {
  safeArchiveListing(archivePath, false);
  const auditRoot = mkdtempSync(join(tmpdir(), 'trace-012d-devtools-audit-'));
  try {
    run('tar', ['-xf', archivePath, '-C', auditRoot], { code: 'ERR_OPERATOR_RELEASE_ARCHIVE', label: 'Extension extraction' });
    const entries = walkFiles(auditRoot).sort((a, b) => a.archivePath.localeCompare(b.archivePath, 'en'));
    const actualPaths = entries.map((entry) => entry.archivePath);

    for (const required of contractItem.requiredEntries) {
      if (!actualPaths.includes(required)) {
        fail('ERR_OPERATOR_RELEASE_ENTRYPOINT_MISSING', `DevTools extension archive is missing required entry: ${required}`);
      }
    }

    const canonicalRoot = realpathSync(repositoryRoot);
    for (const entry of entries) {
      if (FORBIDDEN_ENTRY_PATH.test(entry.archivePath)) {
        fail('ERR_OPERATOR_RELEASE_FORBIDDEN_FILE', `DevTools extension ships a forbidden file: ${entry.archivePath}`);
      }
      const bytes = readFileSync(entry.path);
      if (!bytes.includes(0)) {
        const text = bytes.toString('utf8');
        if (
          text.includes(canonicalRoot)
          || text.includes(canonicalRoot.replace(/\\/gu, '/'))
          || PRIVATE_ABSOLUTE_PATH.test(text)
        ) {
          fail('ERR_OPERATOR_RELEASE_PRIVATE_PATH', `DevTools extension embeds a private absolute path: ${entry.archivePath}`);
        }
      }
    }

    const manifestPath = join(auditRoot, 'manifest.json');
    if (!existsSync(manifestPath)) {
      fail('ERR_OPERATOR_RELEASE_ENTRYPOINT_MISSING', 'DevTools extension is missing manifest.json.');
    }
    const manifest = readJson(manifestPath, 'ERR_OPERATOR_RELEASE_CONTENTS');
    if (manifest.manifest_version !== 3) {
      fail('ERR_OPERATOR_RELEASE_CONTENTS', 'DevTools extension manifest must be manifest_version 3.');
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

function auditExtractedServer({ archivePath, contractItem, repositoryRoot }) {
  safeArchiveListing(archivePath, true);
  const auditRoot = mkdtempSync(join(tmpdir(), 'trace-012d-server-audit-'));
  try {
    run('tar', ['-xzf', archivePath, '-C', auditRoot], { code: 'ERR_OPERATOR_RELEASE_ARCHIVE', label: 'Server extraction' });
    const entries = walkFiles(auditRoot).sort((a, b) => a.archivePath.localeCompare(b.archivePath, 'en'));
    const actualPaths = entries.map((entry) => entry.archivePath);

    for (const required of contractItem.requiredEntries) {
      if (!actualPaths.includes(required)) {
        fail('ERR_OPERATOR_RELEASE_ENTRYPOINT_MISSING', `TRACE server archive is missing required entry: ${required}`);
      }
    }

    const canonicalRoot = realpathSync(repositoryRoot);
    for (const entry of entries) {
      if (FORBIDDEN_ENTRY_PATH.test(entry.archivePath)) {
        fail('ERR_OPERATOR_RELEASE_FORBIDDEN_FILE', `TRACE server ships a forbidden file: ${entry.archivePath}`);
      }
      const bytes = readFileSync(entry.path);
      if (!bytes.includes(0)) {
        const text = bytes.toString('utf8');
        if (
          text.includes(canonicalRoot)
          || text.includes(canonicalRoot.replace(/\\/gu, '/'))
          || PRIVATE_ABSOLUTE_PATH.test(text)
        ) {
          fail('ERR_OPERATOR_RELEASE_PRIVATE_PATH', `TRACE server embeds a private absolute path: ${entry.archivePath}`);
        }
      }
    }

    const packageJsonPath = join(auditRoot, 'package.json');
    const packageJson = readJson(packageJsonPath, 'ERR_OPERATOR_RELEASE_CONTENTS');
    if (packageJson.name !== 'trace-server' || packageJson.main !== 'src/index.js') {
      fail('ERR_OPERATOR_RELEASE_CONTENTS', 'TRACE server packed package.json metadata is invalid.');
    }

    const dockerfilePath = join(auditRoot, 'Dockerfile');
    const dockerfile = readFileSync(dockerfilePath, 'utf8');
    if (!dockerfile.includes('src/index.js')) {
      fail('ERR_OPERATOR_RELEASE_CONTENTS', 'TRACE server Dockerfile entrypoint is invalid.');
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

function resolveViteExecutable(devtoolsDirectory, repositoryRoot) {
  const localVite = resolve(devtoolsDirectory, 'node_modules', 'vite', 'bin', 'vite.js');
  if (existsSync(localVite)) return localVite;
  const repoVite = resolve(repositoryRoot, 'apps', 'devtools-extension', 'node_modules', 'vite', 'bin', 'vite.js');
  if (existsSync(repoVite)) return repoVite;
  return null;
}

function normalizeZipExtraFields(zipBuffer) {
  const buf = Buffer.from(zipBuffer);
  let pos = 0;
  while (pos < buf.length - 4) {
    if (buf[pos] === 0x50 && buf[pos + 1] === 0x4b && buf[pos + 2] === 0x03 && buf[pos + 3] === 0x04) {
      const fileNameLen = buf.readUInt16LE(pos + 26);
      const extraFieldLen = buf.readUInt16LE(pos + 28);
      const extraStart = pos + 30 + fileNameLen;
      const extraEnd = extraStart + extraFieldLen;
      let ePos = extraStart;
      while (ePos < extraEnd - 4 && ePos < buf.length - 4) {
        const headerId = buf.readUInt16LE(ePos);
        const dataSize = buf.readUInt16LE(ePos + 2);
        if (headerId === 0x5455) {
          for (let i = ePos + 5; i < ePos + 4 + dataSize && i < extraEnd && i < buf.length; i++) {
            buf[i] = 0;
          }
        }
        ePos += 4 + dataSize;
      }
      pos = extraEnd;
      continue;
    }
    if (buf[pos] === 0x50 && buf[pos + 1] === 0x4b && buf[pos + 2] === 0x01 && buf[pos + 3] === 0x02) {
      const fileNameLen = buf.readUInt16LE(pos + 28);
      const extraFieldLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const extraStart = pos + 46 + fileNameLen;
      const extraEnd = extraStart + extraFieldLen;
      let ePos = extraStart;
      while (ePos < extraEnd - 4 && ePos < buf.length - 4) {
        const headerId = buf.readUInt16LE(ePos);
        const dataSize = buf.readUInt16LE(ePos + 2);
        if (headerId === 0x5455) {
          for (let i = ePos + 5; i < ePos + 4 + dataSize && i < extraEnd && i < buf.length; i++) {
            buf[i] = 0;
          }
        }
        ePos += 4 + dataSize;
      }
      pos = extraEnd + commentLen;
      continue;
    }
    pos++;
  }
  return buf;
}

function buildDevtoolsExtension(repositoryRoot, stagingDirectory, contractItem) {
  const devtoolsDirectory = resolve(repositoryRoot, contractItem.directory);
  const rel = relative(realpathSync(repositoryRoot), realpathSync(devtoolsDirectory));
  if (rel.startsWith('..') || isAbsolute(rel)) {
    fail('ERR_OPERATOR_RELEASE_CONTRACT', 'DevTools extension directory escapes TRACE source.');
  }

  const distDirectory = join(devtoolsDirectory, 'dist');
  if (existsSync(distDirectory)) {
    rmSync(distDirectory, { recursive: true, force: true });
  }

  const viteExecutable = resolveViteExecutable(devtoolsDirectory, repositoryRoot);
  if (viteExecutable) {
    run(process.execPath, [viteExecutable, 'build'], {
      cwd: devtoolsDirectory,
      code: 'ERR_OPERATOR_RELEASE_BUILD',
      label: 'DevTools extension build'
    });
  } else {
    const npxExecutable = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    run(npxExecutable, ['vite', 'build'], {
      cwd: devtoolsDirectory,
      code: 'ERR_OPERATOR_RELEASE_BUILD',
      label: 'DevTools extension build (npx)'
    });
  }

  if (!existsSync(distDirectory) || !statSync(distDirectory).isDirectory()) {
    fail('ERR_OPERATOR_RELEASE_BUILD', 'DevTools extension build did not produce dist directory.');
  }

  const filesInDist = walkFiles(distDirectory)
    .map((e) => e.archivePath)
    .sort((a, b) => a.localeCompare(b, 'en'));

  if (filesInDist.length === 0) {
    fail('ERR_OPERATOR_RELEASE_BUILD', 'DevTools extension dist directory is empty.');
  }

  for (const required of contractItem.requiredEntries) {
    if (!filesInDist.includes(required)) {
      fail('ERR_OPERATOR_RELEASE_ENTRYPOINT_MISSING', `DevTools extension build is missing required entry: ${required}`);
    }
  }

  for (const file of filesInDist) {
    utimesSync(join(distDirectory, file), new Date(0), new Date(0));
  }

  const archivePath = join(stagingDirectory, contractItem.artifactFilename);
  run('tar', ['-a', '-c', '--mtime=@0', '-f', archivePath, '-C', distDirectory, ...filesInDist], {
    code: 'ERR_OPERATOR_RELEASE_BUILD',
    label: 'DevTools extension zip archive creation'
  });

  const zipBytes = readFileSync(archivePath);
  const normalizedZip = normalizeZipExtraFields(zipBytes);
  writeFileSync(archivePath, normalizedZip);

  const audit = auditExtractedExtension({ archivePath, contractItem, repositoryRoot });
  const archiveBytes = readFileSync(archivePath);

  return {
    name: contractItem.name,
    artifactFilename: contractItem.artifactFilename,
    artifactType: contractItem.artifactType,
    sha256: sha256(archiveBytes),
    contentSha256: audit.contentSha256,
    files: audit.files
  };
}

function buildTraceServer(repositoryRoot, stagingDirectory, contractItem) {
  const serverDirectory = resolve(repositoryRoot, contractItem.directory);
  const rel = relative(realpathSync(repositoryRoot), realpathSync(serverDirectory));
  if (rel.startsWith('..') || isAbsolute(rel)) {
    fail('ERR_OPERATOR_RELEASE_CONTRACT', 'TRACE server directory escapes TRACE source.');
  }

  const requiredFiles = [...contractItem.requiredEntries].sort((a, b) => a.localeCompare(b, 'en'));
  for (const required of requiredFiles) {
    const filePath = join(serverDirectory, required);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      fail('ERR_OPERATOR_RELEASE_ENTRYPOINT_MISSING', `TRACE server source is missing required entry: ${required}`);
    }
    utimesSync(filePath, new Date(0), new Date(0));
  }

  const archivePath = join(stagingDirectory, contractItem.artifactFilename);
  const tempTar = join(stagingDirectory, `temp-server-${randomUUID()}.tar`);
  run('tar', ['-c', '--mtime=@0', '-f', tempTar, '-C', serverDirectory, ...requiredFiles], {
    code: 'ERR_OPERATOR_RELEASE_BUILD',
    label: 'TRACE server tar creation'
  });

  const tarBytes = readFileSync(tempTar);
  rmSync(tempTar, { force: true });
  const compressedGzip = gzipSync(tarBytes, { mtime: 0 });
  writeFileSync(archivePath, compressedGzip);

  const audit = auditExtractedServer({ archivePath, contractItem, repositoryRoot });
  const archiveBytes = readFileSync(archivePath);

  return {
    name: contractItem.name,
    artifactFilename: contractItem.artifactFilename,
    artifactType: contractItem.artifactType,
    imageTag: contractItem.imageTag,
    sha256: sha256(archiveBytes),
    contentSha256: audit.contentSha256,
    files: audit.files
  };
}

export function verifyTraceOperatorRelease({ repositoryRoot, releaseDirectory }) {
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const canonicalReleaseDirectory = realpathSync(resolve(releaseDirectory));
  const manifestPath = join(canonicalReleaseDirectory, 'trace-operator-release-manifest.json');
  const manifest = readJson(manifestPath, 'ERR_OPERATOR_RELEASE_MANIFEST');
  const contract = loadContract(canonicalRepositoryRoot);
  const expectedHead = getGitIdentity(canonicalRepositoryRoot);

  if (
    !manifest
    || manifest.schemaVersion !== '1.0.0'
    || manifest.traceVersion !== contract.traceVersion
    || manifest.traceSourceCommit !== expectedHead
    || !Array.isArray(manifest.artifacts)
    || manifest.artifacts.length !== contract.artifacts.length
    || !exactJson(Object.keys(manifest).sort(), ['artifacts', 'schemaVersion', 'traceSourceCommit', 'traceVersion'])
    || Object.keys(manifest).some((key) => /consumer/iu.test(key))
  ) {
    fail('ERR_OPERATOR_RELEASE_MANIFEST', 'TRACE operator release manifest identity is invalid.');
  }

  const expectedNames = contract.artifacts.map((a) => a.name).sort((a, b) => a.localeCompare(b, 'en'));
  const actualNames = manifest.artifacts.map((a) => a.name).sort((a, b) => a.localeCompare(b, 'en'));
  if (!exactJson(actualNames, expectedNames)) {
    fail('ERR_OPERATOR_RELEASE_MANIFEST', 'TRACE operator release manifest artifact set is invalid.');
  }

  const seen = new Set();
  for (const artifact of manifest.artifacts) {
    const contractItem = contract.artifacts.find((a) => a.name === artifact.name);
    if (!contractItem || seen.has(artifact.name)) {
      fail('ERR_OPERATOR_RELEASE_MANIFEST', 'TRACE operator release manifest artifact item is invalid.');
    }
    seen.add(artifact.name);

    const expectedKeys = contractItem.imageTag
      ? ['artifactFilename', 'artifactType', 'contentSha256', 'files', 'imageTag', 'name', 'sha256']
      : ['artifactFilename', 'artifactType', 'contentSha256', 'files', 'name', 'sha256'];

    if (
      !exactJson(Object.keys(artifact).sort(), expectedKeys)
      || artifact.artifactType !== contractItem.artifactType
      || artifact.artifactFilename !== contractItem.artifactFilename
      || basename(artifact.artifactFilename) !== artifact.artifactFilename
      || (contractItem.imageTag && artifact.imageTag !== contractItem.imageTag)
      || !HEX_64.test(artifact.sha256 || '')
      || !HEX_64.test(artifact.contentSha256 || '')
      || !Array.isArray(artifact.files)
    ) {
      fail('ERR_OPERATOR_RELEASE_MANIFEST', `TRACE operator artifact metadata for ${artifact.name} is invalid.`);
    }

    const archivePath = join(canonicalReleaseDirectory, artifact.artifactFilename);
    if (!existsSync(archivePath) || sha256(readFileSync(archivePath)) !== artifact.sha256) {
      fail('ERR_OPERATOR_RELEASE_ARTIFACT_HASH', `TRACE operator artifact hash mismatch for ${artifact.name}.`);
    }

    let audit;
    if (artifact.artifactType === 'devtools-extension') {
      audit = auditExtractedExtension({ archivePath, contractItem, repositoryRoot: canonicalRepositoryRoot });
    } else if (artifact.artifactType === 'trace-server') {
      audit = auditExtractedServer({ archivePath, contractItem, repositoryRoot: canonicalRepositoryRoot });
    } else {
      fail('ERR_OPERATOR_RELEASE_MANIFEST', `Unknown operator artifact type: ${artifact.artifactType}`);
    }

    if (audit.contentSha256 !== artifact.contentSha256 || !exactJson(audit.files, artifact.files)) {
      fail('ERR_OPERATOR_RELEASE_ARTIFACT_HASH', `TRACE operator artifact content inventory mismatch for ${artifact.name}.`);
    }
  }

  return manifest;
}

export function buildTraceOperatorRelease({ repositoryRoot, outputDirectory }) {
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const requestedOutput = resolve(outputDirectory);
  if (existsSync(requestedOutput)) {
    fail('ERR_OPERATOR_RELEASE_OUTPUT_EXISTS', 'TRACE Operator release output already exists.');
  }

  const traceSourceCommit = getGitIdentity(canonicalRepositoryRoot);
  const contract = loadContract(canonicalRepositoryRoot);

  const devtoolsContract = contract.artifacts.find((a) => a.name === 'devtools-extension');
  const serverContract = contract.artifacts.find((a) => a.name === 'trace-server');
  if (!devtoolsContract || !serverContract) {
    fail('ERR_OPERATOR_RELEASE_CONTRACT', 'TRACE operator release requires devtools-extension and trace-server.');
  }

  mkdirSync(dirname(requestedOutput), { recursive: true });
  const stagingDirectory = join(dirname(requestedOutput), `.trace-operator-release-${randomUUID()}`);
  let published = false;

  try {
    mkdirSync(stagingDirectory, { recursive: false });
    const devtoolsArtifact = buildDevtoolsExtension(canonicalRepositoryRoot, stagingDirectory, devtoolsContract);
    const serverArtifact = buildTraceServer(canonicalRepositoryRoot, stagingDirectory, serverContract);

    if (getGitIdentity(canonicalRepositoryRoot) !== traceSourceCommit) {
      fail('ERR_OPERATOR_RELEASE_GIT_IDENTITY', 'TRACE source identity changed during operator release generation.');
    }

    const manifest = {
      schemaVersion: '1.0.0',
      traceVersion: contract.traceVersion,
      traceSourceCommit,
      artifacts: [devtoolsArtifact, serverArtifact].sort((a, b) => a.name.localeCompare(b.name, 'en'))
    };

    writeFileSync(
      join(stagingDirectory, 'trace-operator-release-manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8'
    );

    renameSync(stagingDirectory, requestedOutput);
    published = true;

    verifyTraceOperatorRelease({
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
