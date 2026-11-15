import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { basename, delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { JvmReleaseError, verifyTraceJvmRelease } from '../../scripts/trace-jvm-release.mjs';

const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sourceFiles = [
  'distribution/jvm-artifacts.json',
  'scripts/build-trace-jvm-release.mjs',
  'scripts/trace-jvm-release.mjs',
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
  'services/spring-runtime/src/main/java/dev/trace/runtime/TraceServiceEvidence.java'
];

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
  writeFileSync(join(root, '.trace-012b-owner'), ownershipId, 'utf8');
  return { root, ownershipId, prefix };
}

function removeOwnedDirectory(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const root = realpathSync(fixture.root);
  if (
    dirname(root).toLocaleLowerCase('en-US') !== realpathSync(tmpdir()).toLocaleLowerCase('en-US')
    || !basename(root).startsWith(fixture.prefix)
    || readFileSync(join(root, '.trace-012b-owner'), 'utf8') !== fixture.ownershipId
  ) {
    throw new Error('Refusing to remove an unowned TRACE-012B fixture.');
  }
  rmSync(root, { recursive: true, force: true });
}

function createSourceFixture(label) {
  const fixture = createOwnedDirectory(`TRACE 012B İ source ${label} `);
  for (const file of sourceFiles) copyFixtureFile(fixture.root, file);
  writeFixtureFile(fixture.root, '.gitignore', '**/target/\nrelease*/\n');
  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE 012B Acceptance']);
  git(fixture.root, ['config', 'user.email', 'trace-012b@example.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'Create standalone TRACE JVM source']);
  return fixture;
}

function runBuilder(sourceRoot, output) {
  return spawnSync(process.execPath, [
    join(sourceRoot, 'scripts', 'build-trace-jvm-release.mjs'),
    '--repository-root', sourceRoot,
    '--output', output
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function readManifest(releaseRoot) {
  return JSON.parse(readFileSync(join(releaseRoot, 'trace-jvm-release-manifest.json'), 'utf8'));
}

function artifact(manifest, coordinates, artifactType) {
  const match = manifest.artifacts.find((item) => item.coordinates === coordinates && item.artifactType === artifactType);
  assert.ok(match, `Missing ${coordinates} ${artifactType}`);
  return match;
}

function mavenPath() {
  if (process.platform !== 'win32') return 'mvn';
  const result = spawnSync('where.exe', ['mvn.cmd'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split(/\r?\n/u).find(Boolean);
}

function runMaven(args, options = {}) {
  const executable = mavenPath();
  if (process.platform !== 'win32') {
    return spawnSync(executable, args, { cwd: options.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  }
  const mavenHome = resolve(dirname(executable), '..');
  const classworlds = readdirSync(join(mavenHome, 'boot')).find((name) => /^plexus-classworlds-[\d.]+\.jar$/u.test(name));
  assert.ok(classworlds);
  const java = spawnSync('where.exe', ['java.exe'], { encoding: 'utf8' });
  assert.equal(java.status, 0, java.stderr);
  return spawnSync(java.stdout.split(/\r?\n/u).find(Boolean), [
    '-classpath', join(mavenHome, 'boot', classworlds),
    `-Dclassworlds.conf=${join(mavenHome, 'bin', 'm2.conf')}`,
    `-Dmaven.home=${mavenHome}`,
    `-Dlibrary.jansi.path=${join(mavenHome, 'lib', 'jansi-native')}`,
    `-Dmaven.multiModuleProjectDirectory=${options.cwd}`,
    'org.codehaus.plexus.classworlds.launcher.Launcher',
    ...args
  ], {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function publishToFileRepository(releaseRoot, manifest, repositoryRoot) {
  for (const coordinates of ['dev.trace:java-indexer', 'dev.trace:trace-spring-runtime']) {
    const [, artifactId] = coordinates.split(':');
    const jar = artifact(manifest, coordinates, coordinates.endsWith('java-indexer') ? 'executable-jar' : 'maven-library');
    const pom = artifact(manifest, coordinates, 'maven-pom');
    const versionRoot = join(repositoryRoot, 'dev', 'trace', artifactId, jar.version);
    mkdirSync(versionRoot, { recursive: true });
    copyFileSync(join(releaseRoot, jar.artifactFilename), join(versionRoot, `${artifactId}-${jar.version}.jar`));
    copyFileSync(join(releaseRoot, pom.artifactFilename), join(versionRoot, `${artifactId}-${jar.version}.pom`));
  }
}

function consumerPom() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example.acceptance</groupId>
  <artifactId>customer-service</artifactId>
  <version>1.0.0</version>
  <properties>
    <maven.compiler.release>21</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencies>
    <dependency>
      <groupId>dev.trace</groupId><artifactId>trace-spring-runtime</artifactId><version>1.0.0</version>
    </dependency>
  </dependencies>
  <build><plugins>
    <plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-compiler-plugin</artifactId><version>3.15.0</version></plugin>
    <plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-dependency-plugin</artifactId><version>3.7.1</version></plugin>
  </plugins></build>
</project>
`;
}

function consumerSources(root) {
  writeFixtureFile(root, 'pom.xml', consumerPom());
  writeFixtureFile(root, '.gitignore', 'target/\ndeps/\ntrace-output/\n.m2/\nreleased-maven-repository/\nclasspath.txt\n');
  writeFixtureFile(root, 'src/main/java/example/acceptance/CustomerApplication.java', `package example.acceptance;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
@SpringBootApplication public class CustomerApplication {
  public static void main(String[] args) { SpringApplication.run(CustomerApplication.class, args); }
}
`);
  writeFixtureFile(root, 'src/main/java/example/acceptance/CustomerService.java', `package example.acceptance;
import org.springframework.stereotype.Service;
@Service public class CustomerService { public String getCustomer() { return "customer-42"; } }
`);
  writeFixtureFile(root, 'src/main/java/example/acceptance/CustomerController.java', `package example.acceptance;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
@RestController public class CustomerController {
  private final CustomerService service;
  public CustomerController(CustomerService service) { this.service = service; }
  @GetMapping("/api/customers/42") public String getCustomer() { return service.getCustomer(); }
}
`);
  writeFixtureFile(root, 'src/main/java/example/acceptance/RuntimeAcceptance.java', `package example.acceptance;
import dev.trace.runtime.TraceAccessGuard;
import dev.trace.runtime.TraceContextHolder;
import dev.trace.runtime.TraceEvidence;
import dev.trace.runtime.TraceEvidenceStore;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
public final class RuntimeAcceptance {
  public static void main(String[] args) {
    String token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    try (ConfigurableApplicationContext context = new SpringApplicationBuilder(CustomerApplication.class)
        .web(WebApplicationType.NONE)
        .properties("TRACE_ENABLED=true", "TRACE_ACCESS_TOKEN=" + token)
        .run()) {
      TraceAccessGuard guard = context.getBean(TraceAccessGuard.class);
      if (guard.isAuthorized(null) || guard.isAuthorized("0".repeat(64)) || !guard.isAuthorized(token)) {
        throw new IllegalStateException("Packaged TRACE access policy changed.");
      }
      TraceEvidenceStore store = context.getBean(TraceEvidenceStore.class);
      CustomerService service = context.getBean(CustomerService.class);
      TraceEvidence evidence = new TraceEvidence("GET", "/api/customers/42", "example.acceptance.CustomerController#getCustomer()", "handler", "correlation");
      store.addEvidence(evidence);
      TraceContextHolder.setCorrelationId("correlation");
      try {
        if (!"customer-42".equals(service.getCustomer())) throw new IllegalStateException("Consumer service failed.");
      } finally {
        TraceContextHolder.clear();
      }
      if (evidence.getServiceEvidences().size() != 1
          || !"example.acceptance.CustomerService#getCustomer()".equals(evidence.getServiceEvidences().get(0).getCanonicalServiceIdentity())) {
        throw new IllegalStateException("Packaged TRACE service evidence changed.");
      }
    }
  }
}
`);
}

function runIsolatedConsumer(releaseRoot, traceSourceRoot) {
  const fixture = createOwnedDirectory('TRACE 012B İ consumer project ');
  const mavenCache = createOwnedDirectory('TRACE-012B-maven-cache-');
  try {
    const manifest = readManifest(releaseRoot);
    consumerSources(fixture.root);
    git(fixture.root, ['init']);
    git(fixture.root, ['config', 'user.name', 'TRACE 012B Consumer']);
    git(fixture.root, ['config', 'user.email', 'trace-012b-consumer@example.invalid']);
    git(fixture.root, ['add', '.']);
    git(fixture.root, ['commit', '-m', 'Create independent JVM consumer']);
    const consumerHead = git(fixture.root, ['rev-parse', 'HEAD']);
    const repository = join(mavenCache.root, 'repository');
    cpSync(join(homedir(), '.m2', 'repository'), repository, { recursive: true });
    publishToFileRepository(releaseRoot, manifest, repository);
    const common = [
      '-o',
      `-Dmaven.repo.local=${repository}`,
    ];
    const compileConsumer = runMaven([
      ...common,
      '-q', '-e', '-f', join(fixture.root, 'pom.xml'), 'package', '-DskipTests'
    ], { cwd: fixture.root });
    assert.equal(compileConsumer.status, 0, `${compileConsumer.stdout}\n${compileConsumer.stderr}`);

    const copyDependencies = runMaven([
      ...common,
      '-q', '-f', join(fixture.root, 'pom.xml'),
      'dependency:copy-dependencies', '-DincludeScope=compile', `-DoutputDirectory=${join(fixture.root, 'deps')}`
    ], { cwd: fixture.root });
    assert.equal(copyDependencies.status, 0, `${copyDependencies.stdout}\n${copyDependencies.stderr}`);

    const runtimeAcceptance = spawnSync('java', [
      '-cp', `${join(fixture.root, 'target', 'classes')}${delimiter}${join(fixture.root, 'deps', '*')}`,
      'example.acceptance.RuntimeAcceptance'
    ], { cwd: fixture.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(runtimeAcceptance.status, 0, `${runtimeAcceptance.stdout}\n${runtimeAcceptance.stderr}`);

    const indexer = artifact(manifest, 'dev.trace:java-indexer', 'executable-jar');
    const output = join(fixture.root, 'trace-output', 'java-index.json');
    const indexing = spawnSync('java', [
      '-jar', join(releaseRoot, indexer.artifactFilename),
      fixture.root, fixture.root, output, join(fixture.root, 'deps')
    ], { cwd: fixture.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(indexing.status, 0, `${indexing.stdout}\n${indexing.stderr}`);
    const javaIndex = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(javaIndex.git.commitHash, consumerHead);
    assert.equal(javaIndex.git.isClean, true);
    const controller = javaIndex.records.find((record) => record.canonicalIdentity === 'example.acceptance.CustomerController#getCustomer()');
    const service = javaIndex.records.find((record) => record.canonicalIdentity === 'example.acceptance.CustomerService#getCustomer()');
    assert.ok(controller);
    assert.ok(service);
    assert.equal(controller.relativeFile, 'src/main/java/example/acceptance/CustomerController.java');
    assert.equal(service.relativeFile, 'src/main/java/example/acceptance/CustomerService.java');
    assert.equal(controller.callsites.length, 1);
    assert.equal(controller.callsites[0].targetCanonicalIdentity, service.canonicalIdentity);
    assert.notEqual(consumerHead, manifest.traceSourceCommit);
    assert.equal(git(fixture.root, ['status', '--porcelain']), '');

    const servicePath = join(fixture.root, 'src', 'main', 'java', 'example', 'acceptance', 'CustomerService.java');
    const cleanService = readFileSync(servicePath);
    appendFileSync(servicePath, '\n', 'utf8');
    rmSync(output, { force: true });
    const dirtyIndexing = spawnSync('java', [
      '-jar', join(releaseRoot, indexer.artifactFilename),
      fixture.root, fixture.root, output, join(fixture.root, 'deps')
    ], { cwd: fixture.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.notEqual(dirtyIndexing.status, 0);
    assert.equal(existsSync(output), false);
    writeFileSync(servicePath, cleanService);
    assert.equal(git(fixture.root, ['status', '--porcelain']), '');

    const installedRuntime = join(repository, 'dev', 'trace', 'trace-spring-runtime', '1.0.0', 'trace-spring-runtime-1.0.0.jar');
    assert.ok(existsSync(installedRuntime));
    assert.ok(!realpathSync(installedRuntime).toLocaleLowerCase('en-US').startsWith(realpathSync(traceSourceRoot).toLocaleLowerCase('en-US')));
    return { consumerHead, javaIndex };
  } finally {
    removeOwnedDirectory(mavenCache);
    removeOwnedDirectory(fixture);
  }
}

test('TRACE-012B standalone JVM distribution', async (t) => {
  const source = createSourceFixture('positive');
  const releases = createOwnedDirectory('TRACE 012B İ releases ');
  try {
    const first = join(releases.root, 'first release');
    const second = join(releases.root, 'second release');

    await t.test('1 standalone modules build without a TRACE root reactor', () => {
      assert.equal(existsSync(join(source.root, 'pom.xml')), false);
      const result = runBuilder(source.root, first);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.equal(readManifest(first).traceSourceCommit, git(source.root, ['rev-parse', 'HEAD']));
    });

    await t.test('2 released JAR and POM contents match audited contracts', () => {
      const manifest = verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first });
      assert.equal(manifest.artifacts.length, 4);
      for (const item of manifest.artifacts) {
        assert.match(item.sha256, /^[a-f0-9]{64}$/u);
        assert.match(item.contentSha256, /^[a-f0-9]{64}$/u);
        assert.equal(item.files.some((file) => /tests?|fixtures?|coverage|\.git/iu.test(file.path)), false);
      }
      const runtime = artifact(manifest, 'dev.trace:trace-spring-runtime', 'maven-library');
      assert.equal(runtime.files.some((file) => file.path.startsWith('dev/trace/demo/')), false);
    });

    await t.test('3 same clean TRACE source produces byte-identical JVM release artifacts', () => {
      const result = runBuilder(source.root, second);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.deepEqual(readManifest(second), readManifest(first));
      for (const item of readManifest(first).artifacts) {
        assert.deepEqual(readFileSync(join(second, item.artifactFilename)), readFileSync(join(first, item.artifactFilename)));
      }
    });

    await t.test('4 external Unicode and space-path consumer uses both released JVM artifacts', () => {
      const result = runIsolatedConsumer(first, source.root);
      assert.match(result.consumerHead, /^[a-f0-9]{40}$/u);
      assert.equal(result.javaIndex.git.isClean, true);
    });

    await t.test('5 release manifest keeps TRACE tooling and consumer identities separate', () => {
      const manifest = readManifest(first);
      assert.deepEqual(Object.keys(manifest), ['schemaVersion', 'traceVersion', 'traceSourceCommit', 'artifacts']);
      assert.equal(JSON.stringify(manifest).includes('consumerCommit'), false);
    });

    await t.test('6 missing JVM artifact fails closed', () => {
      const manifest = readManifest(first);
      const item = artifact(manifest, 'dev.trace:java-indexer', 'executable-jar');
      const path = join(first, item.artifactFilename);
      const hidden = `${path}.hidden`;
      renameSync(path, hidden);
      try {
        assert.throws(
          () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
          (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_ARTIFACT_HASH'
        );
      } finally {
        renameSync(hidden, path);
      }
    });

    await t.test('7 tampered JVM artifact fails closed', () => {
      const manifest = readManifest(first);
      const item = artifact(manifest, 'dev.trace:trace-spring-runtime', 'maven-library');
      const path = join(first, item.artifactFilename);
      const original = readFileSync(path);
      appendFileSync(path, Buffer.from('tamper', 'utf8'));
      try {
        assert.throws(
          () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
          (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_ARTIFACT_HASH'
        );
      } finally {
        writeFileSync(path, original);
      }
    });

    await t.test('8 manifest tampering fails closed', () => {
      const path = join(first, 'trace-jvm-release-manifest.json');
      const original = readFileSync(path);
      const base = () => JSON.parse(original.toString('utf8'));

      let manifest = base();
      manifest.artifacts[0].sha256 = '0'.repeat(64);
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      assert.throws(
        () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
        (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_ARTIFACT_HASH'
      );

      manifest = base();
      manifest.artifacts.pop();
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      assert.throws(
        () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
        (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_MANIFEST'
      );

      manifest = base();
      manifest.artifacts[0].artifactType = 'unknown-jar';
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      assert.throws(
        () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
        (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_MANIFEST'
      );

      manifest = base();
      const pom = manifest.artifacts.find(a => a.artifactType === 'maven-pom');
      const jarIndex = manifest.artifacts.findIndex(a => a.artifactType !== 'maven-pom' && a.coordinates === pom.coordinates);
      manifest.artifacts[jarIndex] = JSON.parse(JSON.stringify(pom));
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      assert.throws(
        () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
        (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_MANIFEST'
      );

      manifest = base();
      manifest.unexpected = true;
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      assert.throws(
        () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
        (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_MANIFEST'
      );

      manifest = base();
      manifest.artifacts[0].unexpected = true;
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      assert.throws(
        () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
        (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_MANIFEST'
      );

      manifest = base();
      manifest.traceSourceCommit = '0'.repeat(40);
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      try {
        assert.throws(
          () => verifyTraceJvmRelease({ repositoryRoot: source.root, releaseDirectory: first }),
          (error) => error instanceof JvmReleaseError && error.code === 'ERR_JVM_RELEASE_MANIFEST'
        );
      } finally {
        writeFileSync(path, original);
      }
    });
  } finally {
    removeOwnedDirectory(releases);
    removeOwnedDirectory(source);
  }

  await t.test('9 dirty TRACE source fails before JVM release generation', () => {
    const dirty = createSourceFixture('dirty');
    const output = createOwnedDirectory('TRACE 012B İ negative ');
    try {
      appendFileSync(join(dirty.root, 'services/java-indexer/pom.xml'), '\n', 'utf8');
      const result = runBuilder(dirty.root, join(output.root, 'release'));
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\[ERR_JVM_RELEASE_REPOSITORY_DIRTY\]/u);
      assert.equal(existsSync(join(output.root, 'release')), false);
    } finally {
      removeOwnedDirectory(output);
      removeOwnedDirectory(dirty);
    }
  });
});
