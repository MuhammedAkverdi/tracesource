import {
  copyFileSync,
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
const HEX_64 = /^[a-f0-9]{64}$/u;
const FORBIDDEN_JAR_PATH = /(^|\/)(?:__tests__|tests?|fixtures?|coverage|\.git)(?:\/|$)|\.(?:tmp|bak|log)$/iu;
const PRIVATE_ABSOLUTE_PATH = /(?:[a-z]:[\\/](?:users|documents and settings)[\\/][^\\/]+|\/(?:home|users)\/[^/]+)/iu;

export class JvmReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new JvmReleaseError(code, message);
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
    fail(options.code || 'ERR_JVM_RELEASE_TOOL', `${options.label || executable} failed during TRACE JVM release generation.`);
  }
  return result.stdout.trim();
}

function mavenCommand(args, options = {}) {
  if (process.platform !== 'win32') return run('mvn', args, { ...options, label: 'Maven' });
  const located = run('where.exe', ['mvn.cmd'], { code: 'ERR_JVM_RELEASE_TOOL', label: 'Maven lookup' })
    .split(/\r?\n/u)
    .find(Boolean);
  if (!located) fail('ERR_JVM_RELEASE_TOOL', 'Maven could not be located.');
  const mavenHome = resolve(dirname(located), '..');
  const classworlds = readdirSync(join(mavenHome, 'boot'))
    .find((name) => /^plexus-classworlds-[\d.]+\.jar$/u.test(name));
  const java = run('where.exe', ['java.exe'], { code: 'ERR_JVM_RELEASE_TOOL', label: 'Java lookup' })
    .split(/\r?\n/u)
    .find(Boolean);
  if (!classworlds || !java) fail('ERR_JVM_RELEASE_TOOL', 'The Maven Java launcher is incomplete.');
  return run(java, [
    '-classpath', join(mavenHome, 'boot', classworlds),
    `-Dclassworlds.conf=${join(mavenHome, 'bin', 'm2.conf')}`,
    `-Dmaven.home=${mavenHome}`,
    `-Dlibrary.jansi.path=${join(mavenHome, 'lib', 'jansi-native')}`,
    `-Dmaven.multiModuleProjectDirectory=${options.cwd}`,
    'org.codehaus.plexus.classworlds.launcher.Launcher',
    ...args
  ], { ...options, label: 'Maven' });
}

function readJson(path, code = 'ERR_JVM_RELEASE_CONTRACT') {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(code, 'Required TRACE JVM release JSON is missing or malformed.');
  }
}

function exactJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function getGitIdentity(repositoryRoot) {
  const head = run('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
    code: 'ERR_JVM_RELEASE_GIT_IDENTITY',
    label: 'Git identity'
  });
  if (!HEX_40.test(head)) fail('ERR_JVM_RELEASE_GIT_IDENTITY', 'TRACE source commit is not exact.');
  const status = run('git', ['-C', repositoryRoot, 'status', '--porcelain', '--untracked-files=all'], {
    code: 'ERR_JVM_RELEASE_GIT_IDENTITY',
    label: 'Git status'
  });
  if (status !== '') fail('ERR_JVM_RELEASE_REPOSITORY_DIRTY', 'TRACE JVM releases require a clean source repository.');
  return head;
}

function loadContract(repositoryRoot) {
  const contract = readJson(join(repositoryRoot, 'distribution', 'jvm-artifacts.json'));
  if (
    !contract
    || contract.schemaVersion !== '1.0.0'
    || typeof contract.traceVersion !== 'string'
    || !Array.isArray(contract.modules)
    || contract.modules.length !== 2
  ) {
    fail('ERR_JVM_RELEASE_CONTRACT', 'TRACE JVM distribution contract is invalid.');
  }
  const coordinates = new Set();
  for (const module of contract.modules) {
    const coordinate = `${module.groupId}:${module.artifactId}`;
    if (
      !module
      || typeof module.directory !== 'string'
      || module.groupId !== 'dev.trace'
      || typeof module.artifactId !== 'string'
      || module.version !== contract.traceVersion
      || coordinates.has(coordinate)
      || !Array.isArray(module.runtimeDependencies)
      || !Array.isArray(module.jarFiles)
      || typeof module.jarFilename !== 'string'
      || typeof module.pomFilename !== 'string'
    ) {
      fail('ERR_JVM_RELEASE_CONTRACT', 'TRACE JVM module contract is incomplete.');
    }
    coordinates.add(coordinate);
  }
  return contract;
}

function xmlValue(xml, name) {
  const match = xml.match(new RegExp(`<${name}>([^<]+)</${name}>`, 'u'));
  return match ? match[1].trim() : null;
}

function runtimeDependencies(xml) {
  const properties = Object.fromEntries(
    [...xml.matchAll(/<([a-zA-Z0-9.-]+)>([^<]+)<\/\1>/gu)].map((match) => [match[1], match[2].trim()])
  );
  const dependencies = [];
  for (const match of xml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/gu)) {
    const block = match[1];
    const scope = xmlValue(block, 'scope') || 'compile';
    if (scope === 'test' || scope === 'provided') continue;
    const groupId = xmlValue(block, 'groupId');
    const artifactId = xmlValue(block, 'artifactId');
    let version = xmlValue(block, 'version');
    const property = version?.match(/^\$\{([^}]+)\}$/u);
    if (property) version = properties[property[1]];
    if (!groupId || !artifactId || !version) fail('ERR_JVM_RELEASE_METADATA', 'JVM runtime dependency metadata is incomplete.');
    dependencies.push(`${groupId}:${artifactId}:${version}`);
  }
  return dependencies.sort((left, right) => left.localeCompare(right, 'en'));
}

function auditPom(repositoryRoot, module) {
  const moduleDirectory = realpathSync(resolve(repositoryRoot, module.directory));
  const repositoryCanonical = realpathSync(repositoryRoot);
  const rel = relative(repositoryCanonical, moduleDirectory);
  if (rel.startsWith('..') || isAbsolute(rel)) fail('ERR_JVM_RELEASE_CONTRACT', 'JVM module escapes TRACE source.');
  const pomPath = join(moduleDirectory, 'pom.xml');
  const pomBytes = readFileSync(pomPath);
  const pom = pomBytes.toString('utf8');
  if (
    /<parent>/u.test(pom)
    || /<relativePath>/u.test(pom)
    || /<systemPath>/u.test(pom)
    || /<(?:repository|pluginRepository)>/u.test(pom)
    || /(?:workspace|link|file):/iu.test(pom)
    || PRIVATE_ABSOLUTE_PATH.test(pom)
  ) {
    fail('ERR_JVM_RELEASE_FORBIDDEN_METADATA', 'JVM POM contains a forbidden source or repository dependency.');
  }
  if (
    xmlValue(pom, 'groupId') !== module.groupId
    || xmlValue(pom, 'artifactId') !== module.artifactId
    || xmlValue(pom, 'version') !== module.version
  ) {
    fail('ERR_JVM_RELEASE_METADATA', 'JVM POM coordinates do not match the release contract.');
  }
  const actualDependencies = runtimeDependencies(pom);
  const expectedDependencies = [...module.runtimeDependencies].sort((left, right) => left.localeCompare(right, 'en'));
  if (!exactJson(actualDependencies, expectedDependencies)) {
    fail('ERR_JVM_RELEASE_DEPENDENCIES', 'JVM runtime dependency closure does not match the release contract.');
  }
  return { moduleDirectory, pomPath, pomBytes };
}

function safeJarListing(jarPath) {
  const listing = run('jar', ['--list', '--file', jarPath], { code: 'ERR_JVM_RELEASE_ARCHIVE', label: 'JAR inspection' });
  const entries = listing.split(/\r?\n/u).filter(Boolean).map((entry) => entry.replace(/\\/gu, '/'));
  for (const entry of entries) {
    if (entry.startsWith('/') || /^[a-z]:\//iu.test(entry) || entry.split('/').includes('..')) {
      fail('ERR_JVM_RELEASE_ARCHIVE', 'JVM artifact contains an unsafe path.');
    }
  }
  return entries;
}

function walkFiles(root, current = root, result = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    const archivePath = relative(root, path).split(sep).join('/');
    if (entry.isSymbolicLink()) fail('ERR_JVM_RELEASE_ARCHIVE', 'JVM artifact contains a symbolic link.');
    if (entry.isDirectory()) walkFiles(root, path, result);
    else if (entry.isFile()) result.push({ archivePath, path });
    else fail('ERR_JVM_RELEASE_ARCHIVE', 'JVM artifact contains an unsupported entry.');
  }
  return result;
}

function inventory(files) {
  const records = files
    .map((entry) => {
      const bytes = readFileSync(entry.path);
      return { path: entry.archivePath, size: bytes.length, sha256: sha256(bytes) };
    })
    .sort((left, right) => left.path.localeCompare(right.path, 'en'));
  return { files: records, contentSha256: sha256(Buffer.from(JSON.stringify(records), 'utf8')) };
}

function auditJar(jarPath, module, repositoryRoot) {
  safeJarListing(jarPath);
  const extractionRoot = mkdtempSync(join(tmpdir(), 'trace-012b-jar-audit-'));
  try {
    run('jar', ['--extract', '--file', jarPath], { cwd: extractionRoot, code: 'ERR_JVM_RELEASE_ARCHIVE', label: 'JAR extraction' });
    const entries = walkFiles(extractionRoot).sort((left, right) => left.archivePath.localeCompare(right.archivePath, 'en'));
    const actual = entries.map((entry) => entry.archivePath);
    const expected = [...module.jarFiles].sort((left, right) => left.localeCompare(right, 'en'));
    if (!exactJson(actual, expected)) fail('ERR_JVM_RELEASE_CONTENTS', 'JVM artifact contents do not match the allowlist.');
    const canonicalRoot = realpathSync(repositoryRoot);
    for (const entry of entries) {
      if (FORBIDDEN_JAR_PATH.test(entry.archivePath)) fail('ERR_JVM_RELEASE_FORBIDDEN_FILE', 'JVM artifact ships a development file.');
      const bytes = readFileSync(entry.path);
      if (
        bytes.includes(Buffer.from(canonicalRoot, 'utf8'))
        || bytes.includes(Buffer.from(canonicalRoot.replace(/\\/gu, '/'), 'utf8'))
        || (!bytes.includes(0) && PRIVATE_ABSOLUTE_PATH.test(bytes.toString('utf8')))
      ) {
        fail('ERR_JVM_RELEASE_PRIVATE_PATH', 'JVM artifact embeds a private absolute path.');
      }
    }
    if (module.mainClass) {
      const manifest = readFileSync(join(extractionRoot, 'META-INF', 'MANIFEST.MF'), 'utf8');
      if (!manifest.replace(/\r?\n /gu, '').includes(`Main-Class: ${module.mainClass}`)) {
        fail('ERR_JVM_RELEASE_ENTRYPOINT', 'Executable JVM artifact is missing its main class.');
      }
    }
    return inventory(entries);
  } finally {
    rmSync(extractionRoot, { recursive: true, force: true });
  }
}

function pomInventory(pomPath, artifactFilename) {
  return inventory([{ archivePath: artifactFilename, path: pomPath }]);
}

function buildModule(repositoryRoot, stagingDirectory, module) {
  const source = auditPom(repositoryRoot, module);
  mavenCommand(['-q', '-f', source.pomPath, 'clean', 'package', '-DskipTests'], {
    cwd: source.moduleDirectory,
    code: 'ERR_JVM_RELEASE_BUILD'
  });
  const builtJar = join(source.moduleDirectory, 'target', module.jarFilename);
  if (!existsSync(builtJar) || !statSync(builtJar).isFile()) fail('ERR_JVM_RELEASE_BUILD', 'Maven did not produce the expected JVM artifact.');

  const releasedJar = join(stagingDirectory, module.jarFilename);
  const releasedPom = join(stagingDirectory, module.pomFilename);
  copyFileSync(builtJar, releasedJar);
  copyFileSync(source.pomPath, releasedPom);
  const jarAudit = auditJar(releasedJar, module, repositoryRoot);
  const pomAudit = pomInventory(releasedPom, module.pomFilename);
  return [
    {
      coordinates: `${module.groupId}:${module.artifactId}`,
      version: module.version,
      artifactFilename: module.jarFilename,
      artifactType: module.artifactType,
      sha256: sha256(readFileSync(releasedJar)),
      contentSha256: jarAudit.contentSha256,
      files: jarAudit.files
    },
    {
      coordinates: `${module.groupId}:${module.artifactId}`,
      version: module.version,
      artifactFilename: module.pomFilename,
      artifactType: 'maven-pom',
      sha256: sha256(readFileSync(releasedPom)),
      contentSha256: pomAudit.contentSha256,
      files: pomAudit.files
    }
  ];
}

export function verifyTraceJvmRelease({ repositoryRoot, releaseDirectory }) {
  const sourceRoot = realpathSync(resolve(repositoryRoot));
  const outputRoot = realpathSync(resolve(releaseDirectory));
  const contract = loadContract(sourceRoot);
  const manifest = readJson(join(outputRoot, 'trace-jvm-release-manifest.json'), 'ERR_JVM_RELEASE_MANIFEST');
  const expectedHead = getGitIdentity(sourceRoot);
  if (
    manifest?.schemaVersion !== '1.0.0'
    || manifest.traceVersion !== contract.traceVersion
    || manifest.traceSourceCommit !== expectedHead
    || !Array.isArray(manifest.artifacts)
    || manifest.artifacts.length !== contract.modules.length * 2
    || !exactJson(Object.keys(manifest).sort(), ['artifacts', 'schemaVersion', 'traceSourceCommit', 'traceVersion'])
  ) {
    fail('ERR_JVM_RELEASE_MANIFEST', 'TRACE JVM release manifest identity is invalid.');
  }
  const seen = new Set();
  for (const artifact of manifest.artifacts) {
    const module = contract.modules.find((item) => `${item.groupId}:${item.artifactId}` === artifact.coordinates);
    const allowedTypes = new Set(module ? [module.artifactType, 'maven-pom'] : []);
    const expectedFilename = artifact.artifactType === 'maven-pom' ? module?.pomFilename : module?.jarFilename;
    const key = `${artifact.coordinates}|${artifact.artifactType}`;
    if (
      !module
      || seen.has(key)
      || !allowedTypes.has(artifact.artifactType)
      || !exactJson(
        Object.keys(artifact).sort(),
        ['artifactFilename', 'artifactType', 'contentSha256', 'coordinates', 'files', 'sha256', 'version']
      )
      || artifact.version !== module.version
      || artifact.artifactFilename !== expectedFilename
      || basename(artifact.artifactFilename) !== artifact.artifactFilename
      || !HEX_64.test(artifact.sha256 || '')
      || !HEX_64.test(artifact.contentSha256 || '')
      || !Array.isArray(artifact.files)
    ) {
      fail('ERR_JVM_RELEASE_MANIFEST', 'TRACE JVM artifact metadata is invalid.');
    }
    seen.add(key);
    const artifactPath = join(outputRoot, artifact.artifactFilename);
    if (!existsSync(artifactPath) || sha256(readFileSync(artifactPath)) !== artifact.sha256) {
      fail('ERR_JVM_RELEASE_ARTIFACT_HASH', 'TRACE JVM artifact hash mismatch.');
    }
    const audit = artifact.artifactType === 'maven-pom'
      ? pomInventory(artifactPath, artifact.artifactFilename)
      : auditJar(artifactPath, module, sourceRoot);
    if (audit.contentSha256 !== artifact.contentSha256 || !exactJson(audit.files, artifact.files)) {
      fail('ERR_JVM_RELEASE_ARTIFACT_HASH', 'TRACE JVM artifact inventory mismatch.');
    }
  }
  return manifest;
}

export function buildTraceJvmRelease({ repositoryRoot, outputDirectory }) {
  const sourceRoot = realpathSync(resolve(repositoryRoot));
  const requestedOutput = resolve(outputDirectory);
  if (existsSync(requestedOutput)) fail('ERR_JVM_RELEASE_OUTPUT_EXISTS', 'TRACE JVM release output already exists.');
  const traceSourceCommit = getGitIdentity(sourceRoot);
  const contract = loadContract(sourceRoot);
  for (const module of contract.modules) auditPom(sourceRoot, module);

  mkdirSync(dirname(requestedOutput), { recursive: true });
  const stagingDirectory = join(dirname(requestedOutput), `.trace-jvm-release-${randomUUID()}`);
  let published = false;
  try {
    mkdirSync(stagingDirectory);
    const artifacts = contract.modules
      .flatMap((module) => buildModule(sourceRoot, stagingDirectory, module))
      .sort((left, right) => `${left.coordinates}|${left.artifactType}`.localeCompare(`${right.coordinates}|${right.artifactType}`, 'en'));
    if (getGitIdentity(sourceRoot) !== traceSourceCommit) fail('ERR_JVM_RELEASE_GIT_IDENTITY', 'TRACE source identity changed during JVM release generation.');
    const manifest = { schemaVersion: '1.0.0', traceVersion: contract.traceVersion, traceSourceCommit, artifacts };
    writeFileSync(join(stagingDirectory, 'trace-jvm-release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    renameSync(stagingDirectory, requestedOutput);
    published = true;
    verifyTraceJvmRelease({ repositoryRoot: sourceRoot, releaseDirectory: requestedOutput });
    return manifest;
  } catch (error) {
    if (published && existsSync(requestedOutput)) rmSync(requestedOutput, { recursive: true, force: true });
    throw error;
  } finally {
    if (existsSync(stagingDirectory)) rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
