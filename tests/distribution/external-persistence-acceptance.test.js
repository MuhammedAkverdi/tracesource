import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  buildTraceRelease,
  verifyTraceRelease,
  TraceReleaseError
} from '../../scripts/trace-release.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('../../apps/demo-frontend/node_modules/playwright');

const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const traceSourceFiles = [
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

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function writeFixtureFile(root, relativePath, contents) {
  const destination = join(root, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, contents, 'utf8');
}

function copyFixtureFile(destinationRoot, relativePath) {
  const destination = join(destinationRoot, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(traceRoot, relativePath), destination);
}

function createOwnedDirectory(prefix) {
  const baseTmp = realpathSync.native ? realpathSync.native(tmpdir()) : realpathSync(tmpdir());
  const root = mkdtempSync(join(baseTmp, prefix));
  const ownershipId = randomUUID();
  writeFileSync(join(root, '.trace-014b-owner'), ownershipId, 'utf8');
  return { root, ownershipId, prefix };
}

function removeOwnedDirectory(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const root = realpathSync.native ? realpathSync.native(fixture.root) : realpathSync(fixture.root);
  if (
    !existsSync(join(root, '.trace-014b-owner'))
    || readFileSync(join(root, '.trace-014b-owner'), 'utf8') !== fixture.ownershipId
  ) {
    throw new Error('Refusing to remove an unowned TRACE-014B fixture.');
  }
  rmSync(root, { recursive: true, force: true });
}

function createSourceFixture(label) {
  const fixture = createOwnedDirectory(`TRACE 014B İ source ${label} `);
  for (const file of traceSourceFiles) {
    copyFixtureFile(fixture.root, file);
  }

  const devtoolsModules = join(traceRoot, 'apps', 'devtools-extension', 'node_modules');
  if (existsSync(devtoolsModules)) {
    const targetModules = join(fixture.root, 'apps', 'devtools-extension', 'node_modules');
    mkdirSync(dirname(targetModules), { recursive: true });
    cpSync(devtoolsModules, targetModules, { recursive: true });
  }

  writeFixtureFile(fixture.root, '.gitignore', '**/target/\n**/build/\n**/dist/\nrelease*/\n*.tmp\nnode_modules/\napps/devtools-extension/node_modules/\n');
  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE 014B Acceptance']);
  git(fixture.root, ['config', 'user.email', 'trace-014b@example.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'Create standalone TRACE clean source fixture']);
  return fixture;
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
  assert.ok(classworlds, 'plexus-classworlds jar not found');
  const java = spawnSync('where.exe', ['java.exe'], { encoding: 'utf8' });
  assert.equal(java.status, 0, java.stderr);
  return spawnSync(java.stdout.split(/\r?\n/u).find(Boolean), [
    '-Dfile.encoding=UTF-8',
    '-Dsun.jnu.encoding=UTF-8',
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

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((err) => {
        if (err) reject(err);
        else resolvePort(port);
      });
    });
    server.on('error', reject);
  });
}

function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      proc.kill('SIGKILL');
    } catch {
      // Process already terminated
    }
  }
}

async function waitForBackend(port, maxWaitMs = 35000, backendProc = null) {
  let output = '';
  if (backendProc) {
    backendProc.stdout?.on('data', (d) => { output += d.toString(); });
    backendProc.stderr?.on('data', (d) => { output += d.toString(); });
  }
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/users/me`);
      if (res.ok) return;
    } catch {
      // Backend not yet accepting requests
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Backend on port ${port} failed to start within ${maxWaitMs}ms. Output:\n${output}`);
}

function publishMavenArtifacts(releaseRoot, rootManifest) {
  const userM2Repo = join(homedir(), '.m2', 'repository');
  for (const coords of ['dev.trace:java-indexer', 'dev.trace:trace-spring-runtime']) {
    const [, artifactId] = coords.split(':');
    const jarArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === `${artifactId}-1.0.0.jar`);
    assert.ok(jarArtifact, `Missing JAR artifact in release manifest for ${artifactId}`);
    const pomArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === `${artifactId}-1.0.0.pom`);
    assert.ok(pomArtifact, `Missing POM artifact in release manifest for ${artifactId}`);

    const versionDir = join(userM2Repo, 'dev', 'trace', artifactId, '1.0.0');
    mkdirSync(versionDir, { recursive: true });
    copyFileSync(join(releaseRoot, jarArtifact.artifactFilename), join(versionDir, `${artifactId}-1.0.0.jar`));
    copyFileSync(join(releaseRoot, pomArtifact.artifactFilename), join(versionDir, `${artifactId}-1.0.0.pom`));
  }
}

function writeConsumerSources(consumerRoot, options = {}) {
  const withExplicitTable = options.explicitTable !== false;

  writeFixtureFile(consumerRoot, 'package.json', JSON.stringify({
    name: 'trace-014b-consumer',
    version: '1.0.0',
    private: true,
    type: 'module',
    dependencies: {
      react: '^18.2.0',
      'react-dom': '^18.2.0'
    },
    devDependencies: {
      '@vitejs/plugin-react': '^4.0.0',
      typescript: '^5.0.0',
      vite: '^6.0.0'
    }
  }, null, 2) + '\n');

  writeFixtureFile(consumerRoot, '.gitignore', `.trace/
node_modules/
.npm-cache/
deploy/
dist/
build/
target/
**/build/
**/dist/
**/target/
*.tmp
*.log
`);

  writeFixtureFile(consumerRoot, 'trace.config.json', JSON.stringify({
    version: '1.0.0',
    frontend: {
      root: 'frontend',
      strategy: 'vite'
    },
    backend: {
      root: 'backend',
      strategy: 'maven'
    },
    artifacts: {
      outputDir: 'deploy/artifacts'
    }
  }, null, 2) + '\n');

  // Frontend files
  writeFixtureFile(consumerRoot, 'frontend/package.json', JSON.stringify({
    name: 'consumer-frontend',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: {
      build: 'vite build'
    }
  }, null, 2) + '\n');

  writeFixtureFile(consumerRoot, 'frontend/tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: 'ES2020',
      lib: ['ES2020', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      isolatedModules: true,
      noEmit: true,
      jsx: 'react-jsx',
      strict: true
    },
    include: ['src']
  }, null, 2) + '\n');

  writeFixtureFile(consumerRoot, 'frontend/vite.config.js', `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { traceInstrumenterPlugin } from '@trace/frontend-instrumenter/vite';

export default defineConfig({
  plugins: [
    traceInstrumenterPlugin({ projectRoot: resolve(__dirname, '..') }),
    react()
  ]
});
`);

  writeFixtureFile(consumerRoot, 'frontend/index.html', `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>TRACE Consumer</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`);

  writeFixtureFile(consumerRoot, 'frontend/src/api/getCurrentUser.ts', `export interface User {
  username: string;
  displayName: string;
}

export async function getCurrentUser(): Promise<User> {
  const response = await fetch('/api/users/me', {
    method: 'GET'
  });
  return response.json();
}
`);

  writeFixtureFile(consumerRoot, 'frontend/src/hooks/useCurrentUser.ts', `import { useState, useEffect } from 'react';
import { getCurrentUser, type User } from '../api/getCurrentUser';

export type { User } from '../api/getCurrentUser';

export function useCurrentUser(): User | null {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    getCurrentUser()
      .then(setUser)
      .catch(console.error);
  }, []);

  return user;
}
`);

  writeFixtureFile(consumerRoot, 'frontend/src/components/UserProfile.tsx', `import { useCurrentUser } from '../hooks/useCurrentUser';

export function UserProfile() {
  const user = useCurrentUser();

  if (!user) return <section>Loading...</section>;

  return (
    <section>
      <dl>
        <dt>Kullanıcı adı</dt>
        <dd>{user.username}</dd>
        <dt>Ad</dt>
        <dd>{user.displayName}</dd>
      </dl>
    </section>
  );
}
`);

  writeFixtureFile(consumerRoot, 'frontend/src/main.tsx', `import React from 'react';
import { createRoot } from 'react-dom/client';
import { UserProfile } from './components/UserProfile';

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <UserProfile />
    </React.StrictMode>
  );
}
`);

  // Backend files
  writeFixtureFile(consumerRoot, 'backend/pom.xml', `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>
    <groupId>example.consumer</groupId>
    <artifactId>consumer-backend</artifactId>
    <version>1.0.0</version>
    <properties>
        <maven.compiler.release>21</maven.compiler.release>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
        <spring-boot.version>3.2.0</spring-boot.version>
    </properties>
    <dependencyManagement>
        <dependencies>
            <dependency>
                <groupId>org.springframework.boot</groupId>
                <artifactId>spring-boot-dependencies</artifactId>
                <version>\${spring-boot.version}</version>
                <type>pom</type>
                <scope>import</scope>
            </dependency>
        </dependencies>
    </dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>dev.trace</groupId>
            <artifactId>trace-spring-runtime</artifactId>
            <version>1.0.0</version>
        </dependency>
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-web</artifactId>
        </dependency>
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-aop</artifactId>
        </dependency>
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-data-jpa</artifactId>
        </dependency>
        <dependency>
            <groupId>org.jboss.logging</groupId>
            <artifactId>jboss-logging</artifactId>
        </dependency>
        <dependency>
            <groupId>org.hibernate.common</groupId>
            <artifactId>hibernate-commons-annotations</artifactId>
            <version>6.0.6.Final</version>
        </dependency>
        <dependency>
            <groupId>io.smallrye</groupId>
            <artifactId>jandex</artifactId>
            <version>3.1.2</version>
        </dependency>
        <dependency>
            <groupId>com.fasterxml</groupId>
            <artifactId>classmate</artifactId>
        </dependency>
        <dependency>
            <groupId>net.bytebuddy</groupId>
            <artifactId>byte-buddy</artifactId>
        </dependency>
        <dependency>
            <groupId>jakarta.xml.bind</groupId>
            <artifactId>jakarta.xml.bind-api</artifactId>
        </dependency>
        <dependency>
            <groupId>org.glassfish.jaxb</groupId>
            <artifactId>jaxb-runtime</artifactId>
        </dependency>
        <dependency>
            <groupId>com.h2database</groupId>
            <artifactId>h2</artifactId>
        </dependency>
    </dependencies>
    <build>
        <plugins>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-compiler-plugin</artifactId>
                <version>3.15.0</version>
            </plugin>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-dependency-plugin</artifactId>
                <version>3.7.1</version>
            </plugin>
        </plugins>
    </build>
</project>
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/CustomerApplication.java', `package example.consumer;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.domain.EntityScan;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;

@SpringBootApplication
@EntityScan("example.consumer")
@EnableJpaRepositories("example.consumer")
public class CustomerApplication {
    public static void main(String[] args) {
        SpringApplication.run(CustomerApplication.class, args);
    }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserResponse.java', `package example.consumer;

public class UserResponse {
    private String username;
    private String displayName;

    public UserResponse() {}
    public UserResponse(String username, String displayName) {
        this.username = username;
        this.displayName = displayName;
    }

    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getDisplayName() { return displayName; }
    public void setDisplayName(String displayName) { this.displayName = displayName; }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserEntity.java', `package example.consumer;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
${withExplicitTable ? 'import jakarta.persistence.Table;\n' : ''}
@Entity
${withExplicitTable ? '@Table(name = "users")\n' : ''}public class UserEntity {
    @Id
    private Long id;
    private String username;
    private String name;

    public UserEntity() {}
    public UserEntity(Long id, String username, String name) {
        this.id = id;
        this.username = username;
        this.name = name;
    }

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserRepository.java', `package example.consumer;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface UserRepository extends JpaRepository<UserEntity, Long> {
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserService.java', `package example.consumer;

import org.springframework.stereotype.Service;

@Service
public class UserService {
    private final UserRepository userRepository;

    public UserService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    public UserResponse getCurrentUser() {
        userRepository.findById(1L);
        return new UserResponse("consumer123", "Consumer User");
    }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserController.java', `package example.consumer;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/users")
public class UserController {
    private final UserService userService;

    public UserController(UserService userService) {
        this.userService = userService;
    }

    @GetMapping("/me")
    public UserResponse getCurrentUser() {
        return userService.getCurrentUser();
    }
}
`);

  // Consumer resolver runner script (imports installed evidence-model from consumer node_modules)
  writeFixtureFile(consumerRoot, 'run-resolver.mjs', `import { resolveTrace } from 'evidence-model';
import { readFileSync, writeFileSync } from 'node:fs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const result = resolveTrace(input);
writeFileSync(process.argv[3], JSON.stringify(result, null, 2), 'utf8');
`);
}

test('TRACE-014B unmocked external consumer persistence acceptance', async (t) => {
  const sourceFixture = createSourceFixture('trace-source');
  const releaseParent = createOwnedDirectory('TRACE 014B İ release parent ');
  const releaseDirectory = join(releaseParent.root, 'release');
  const consumerFixture = createOwnedDirectory('TRACE 014B İ consumer project ');
  let rootManifest;
  let consumerHead;

  try {
    await t.test('1 build and verify real root TRACE release', () => {
      buildTraceRelease({
        repositoryRoot: sourceFixture.root,
        outputDirectory: releaseDirectory
      });

      rootManifest = verifyTraceRelease({
        repositoryRoot: sourceFixture.root,
        releaseDirectory
      });

      assert.equal(rootManifest.traceVersion, '1.0.0');
      assert.equal(rootManifest.git.commitHash, git(sourceFixture.root, ['rev-parse', 'HEAD']));
      assert.equal(rootManifest.artifacts.length, 11);
    });

    await t.test('2 install released artifacts into external consumer with zero source copying', () => {
      publishMavenArtifacts(releaseDirectory, rootManifest);
      writeConsumerSources(consumerFixture.root, { explicitTable: true });

      // Autonomous indexer discovery candidate: consumerRoot/dist/release/java-indexer-1.0.0.jar
      const indexerJarDestination = join(consumerFixture.root, 'dist', 'release', 'java-indexer-1.0.0.jar');
      mkdirSync(dirname(indexerJarDestination), { recursive: true });
      copyFileSync(join(releaseDirectory, 'java-indexer-1.0.0.jar'), indexerJarDestination);

      // Install released JS tarballs into consumer node_modules
      const archives = [
        join(releaseDirectory, 'project-config-1.0.0.tgz'),
        join(releaseDirectory, 'trace-frontend-instrumenter-1.0.0.tgz'),
        join(releaseDirectory, 'evidence-model-1.0.0.tgz'),
        join(releaseDirectory, 'trace-cli-1.0.0.tgz')
      ];

      const npmExecutable = process.platform === 'win32' ? process.execPath : 'npm';
      const npmCli = resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      const npmArgs = process.platform === 'win32' && existsSync(npmCli)
        ? [npmCli, 'install', '--prefer-offline', '--no-audit', '--no-fund', '--legacy-peer-deps', ...archives]
        : ['install', '--prefer-offline', '--no-audit', '--no-fund', '--legacy-peer-deps', ...archives];

      const install = spawnSync(npmExecutable, npmArgs, {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(install.status, 0, `npm install failed:\n${install.stdout}\n${install.stderr}`);

      // Initialize clean Git repo in consumer
      git(consumerFixture.root, ['init']);
      git(consumerFixture.root, ['config', 'user.name', 'Consumer Developer']);
      git(consumerFixture.root, ['config', 'user.email', 'consumer@example.invalid']);
      git(consumerFixture.root, ['add', '.']);
      git(consumerFixture.root, ['commit', '-m', 'Initial external consumer commit']);

      consumerHead = git(consumerFixture.root, ['rev-parse', 'HEAD']);
      assert.notEqual(consumerHead, rootManifest.git.commitHash, 'Consumer commit identity must differ from TRACE source commit');
      assert.equal(git(consumerFixture.root, ['status', '--porcelain']), '', 'Consumer working tree must be clean');
    });

    await t.test('3 zero-source mechanical proof', () => {
      const canonicalConsumer = realpathSync(consumerFixture.root).toLowerCase();
      const canonicalTrace = realpathSync(traceRoot).toLowerCase();

      // 1. Consumer is outside TRACE repo
      assert.ok(!canonicalConsumer.startsWith(canonicalTrace), 'Consumer must not be inside TRACE repo');

      // 2. No services/java-indexer source exists in consumer
      assert.equal(existsSync(join(consumerFixture.root, 'services', 'java-indexer')), false);

      // 3. No copied TRACE scripts directory exists in consumer
      assert.equal(existsSync(join(consumerFixture.root, 'scripts')), false);

      // 4. Installed CLI is under consumer node_modules
      const installedCli = join(consumerFixture.root, 'node_modules', '@trace', 'cli');
      assert.ok(existsSync(installedCli), 'Installed CLI missing in consumer node_modules');
      assert.ok(realpathSync(installedCli).toLowerCase().startsWith(canonicalConsumer));

      // 5. Installed evidence-model is under consumer node_modules
      const installedEvidenceModel = join(consumerFixture.root, 'node_modules', 'evidence-model');
      assert.ok(existsSync(installedEvidenceModel), 'Installed evidence-model missing in consumer node_modules');
      assert.ok(realpathSync(installedEvidenceModel).toLowerCase().startsWith(canonicalConsumer));

      // 6. Installed frontend-instrumenter is under consumer node_modules
      const installedInstrumenter = join(consumerFixture.root, 'node_modules', '@trace', 'frontend-instrumenter');
      assert.ok(existsSync(installedInstrumenter), 'Installed frontend-instrumenter missing in consumer node_modules');
      assert.ok(realpathSync(installedInstrumenter).toLowerCase().startsWith(canonicalConsumer));

      // 7. Selected indexer JAR is released artifact
      const placedJar = join(consumerFixture.root, 'dist', 'release', 'java-indexer-1.0.0.jar');
      assert.ok(existsSync(placedJar));
      assert.equal(
        createHash('sha256').update(readFileSync(placedJar)).digest('hex'),
        createHash('sha256').update(readFileSync(join(releaseDirectory, 'java-indexer-1.0.0.jar'))).digest('hex')
      );

      // 8. No NODE_PATH escape to TRACE monorepo
      assert.equal(process.env.NODE_PATH || undefined, undefined);
    });

    let backendEvidence;
    let frontendRuntimeEvidence;
    let runtimeIdentity;
    let finalManifest;
    let finalJavaIndex;

    await t.test('4 trace validate and generate via installed CLI autonomous discovery', () => {
      const cliBin = join(consumerFixture.root, 'node_modules', '@trace', 'cli', 'bin', 'trace.js');

      // trace validate
      const validate = spawnSync(process.execPath, [cliBin, 'validate'], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(validate.status, 0, `trace validate failed:\n${validate.stdout}\n${validate.stderr}`);

      // trace generate (autonomous discovery must find dist/release/java-indexer-1.0.0.jar)
      const generate = spawnSync(process.execPath, [cliBin, 'generate'], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(generate.status, 0, `trace generate failed:\n${generate.stdout}\n${generate.stderr}`);

      const analyze = spawnSync(process.execPath, [cliBin, 'analyze', '--repository-root', consumerFixture.root], {
        cwd: consumerFixture.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(analyze.status, 0, analyze.stdout + '\n' + analyze.stderr);
      const report = JSON.parse(readFileSync(join(consumerFixture.root, '.trace/report.json')));
      assert.equal(report.git.commitHash, consumerHead);
      assert.ok(report.counts.CONFIRMED > 0);
      assert.ok(report.entries.some(e => e.kind === 'JAVA_INDEX_FACT' && e.evidence.tableName === 'users' && e.state === 'UNVERIFIED'));
      assert.ok(report.stops.every(s => s.level === 'TRACE_STOPPED' && s.nodes.length === 0));
      assert.ok(existsSync(join(consumerFixture.root, '.trace/report.html')));
      const reportBytes = readFileSync(join(consumerFixture.root, '.trace/report.json'));
      const rerun = spawnSync(process.execPath, [cliBin, 'analyze'], { cwd: consumerFixture.root, encoding: 'utf8' });
      assert.equal(rerun.status, 0, rerun.stderr);
      assert.deepEqual(readFileSync(join(consumerFixture.root, '.trace/report.json')), reportBytes);

      const manifestPath = join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json');
      const javaIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json');
      assert.ok(existsSync(manifestPath), 'manifest.json missing after trace generate');
      assert.ok(existsSync(javaIndexPath), 'java-index.json missing after trace generate');

      finalManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      finalJavaIndex = JSON.parse(readFileSync(javaIndexPath, 'utf8'));

      assert.equal(finalManifest.git.commitHash, consumerHead);
      assert.equal(finalJavaIndex.git.commitHash, consumerHead);
      assert.equal(finalManifest.git.isClean, true);
      assert.equal(finalJavaIndex.git.isClean, true);
      assert.notEqual(finalManifest.git.commitHash, rootManifest.git.commitHash);

      // Verify static persistence records in javaIndex
      const repoRecord = finalJavaIndex.records.find((r) => r.canonicalIdentity === 'example.consumer.UserRepository#findById(java.lang.Long)');
      assert.ok(repoRecord, 'Missing static repository record for UserRepository#findById');
      assert.equal(repoRecord.entityClass, 'example.consumer.UserEntity');
      assert.equal(repoRecord.tableName, 'users');
    });

    await t.test('5 real unmocked runtime execution with Spring Boot and Playwright', async () => {
      const backendRoot = join(consumerFixture.root, 'backend');
      const compile = runMaven(['-q', 'compile'], { cwd: backendRoot });
      assert.equal(compile.status, 0, `Maven compile failed:\n${compile.stdout}\n${compile.stderr}`);

      // Mechanically prove resolved runtime JAR matches released artifact identity
      const resolvedRuntimeJar = join(backendRoot, 'build', 'deps', 'trace-spring-runtime-1.0.0.jar');
      assert.ok(existsSync(resolvedRuntimeJar), 'trace-spring-runtime-1.0.0.jar missing from backend build/deps');
      const expectedRuntimeArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === 'trace-spring-runtime-1.0.0.jar');
      assert.ok(expectedRuntimeArtifact, 'Missing trace-spring-runtime-1.0.0.jar in release manifest');
      assert.equal(
        createHash('sha256').update(readFileSync(resolvedRuntimeJar)).digest('hex'),
        expectedRuntimeArtifact.sha256,
        'Resolved trace-spring-runtime artifact hash must match the release manifest artifact'
      );

      const backendPort = await getFreePort();
      const frontendPort = await getFreePort();
      const traceToken = randomBytes(32).toString('hex');

      const javaExe = process.platform === 'win32'
        ? spawnSync('where.exe', ['java.exe'], { encoding: 'utf8' }).stdout.split(/\r?\n/u).find(Boolean)
        : 'java';

      const backendProcess = spawn(javaExe, [
        '-Dfile.encoding=UTF-8',
        '-Dsun.jnu.encoding=UTF-8',
        '-cp', `${join(backendRoot, 'target', 'classes')}${delimiter}${join(backendRoot, 'build', 'deps', '*')}`,
        `-Djdk.net.unixdomain.tmpdir=${join(backendRoot, 'target', 'trace-unavailable-unix-domain')}`,
        `-Dserver.port=${backendPort}`,
        '-DTRACE_ENABLED=true',
        `-DTRACE_ACCESS_TOKEN=${traceToken}`,
        `-DTRACE_GIT_COMMIT=${consumerHead}`,
        '-DTRACE_GIT_DIRTY=false',
        'example.consumer.CustomerApplication',
        `--server.port=${backendPort}`
      ], {
        cwd: backendRoot,
        env: {
          ...process.env,
          TRACE_ENABLED: 'true',
          TRACE_ACCESS_TOKEN: traceToken,
          TRACE_GIT_COMMIT: consumerHead,
          TRACE_GIT_DIRTY: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let frontendServer;
      try {
        await waitForBackend(backendPort, 35000, backendProcess);

        // Serve built frontend and proxy /api/* to Spring Boot backend
        frontendServer = createHttpServer((req, res) => {
          if (req.url && req.url.startsWith('/api/')) {
            const proxy = httpRequest({
              hostname: '127.0.0.1',
              port: backendPort,
              path: req.url,
              method: req.method,
              headers: req.headers
            }, (proxyRes) => {
              res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
              proxyRes.pipe(res);
            });
            proxy.on('error', () => {
              res.writeHead(502);
              res.end('Proxy error');
            });
            req.pipe(proxy);
            return;
          }

          const distDir = join(consumerFixture.root, 'frontend', 'dist');
          const pathname = req.url === '/' ? 'index.html' : (req.url || '').slice(1);
          const filePath = join(distDir, pathname);
          if (existsSync(filePath)) {
            if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
            else if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            else if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=utf-8');
            res.writeHead(200);
            res.end(readFileSync(filePath));
          } else {
            const indexPath = join(distDir, 'index.html');
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(readFileSync(indexPath));
          }
        });

        await new Promise((r) => frontendServer.listen(frontendPort, '127.0.0.1', r));

        // Real browser flow via Playwright Chromium
        const browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${frontendPort}/`);
        await page.waitForSelector('dl');
        const usernameText = await page.textContent('dd');
        assert.equal(usernameText, 'consumer123');

        runtimeIdentity = await page.evaluate(() => {
          const el = document.getElementById('__trace-build-identity');
          return el ? JSON.parse(el.textContent) : null;
        });

        frontendRuntimeEvidence = await page.evaluate(() => window.__traceRuntimeEvidence);
        await browser.close();

        // Retrieve real backend runtime evidence from spring-runtime
        const backendRes = await fetch(`http://127.0.0.1:${backendPort}/__trace/backend/evidence`, {
          headers: { 'x-trace-token': traceToken }
        });
        assert.ok(backendRes.ok, `Backend evidence endpoint returned status ${backendRes.status}`);
        backendEvidence = await backendRes.json();
      } finally {
        if (frontendServer) {
          await new Promise((r) => frontendServer.close(r));
        }
        killProcessTree(backendProcess);
      }

      assert.ok(runtimeIdentity, 'Missing runtime build identity from frontend DOM');
      assert.ok(Array.isArray(frontendRuntimeEvidence), 'Missing frontend runtime evidence');
      assert.ok(frontendRuntimeEvidence.length > 0, 'Frontend runtime evidence array is empty');
      assert.ok(backendEvidence && Array.isArray(backendEvidence.evidence), 'Missing backend runtime evidence');
      assert.ok(backendEvidence.evidence.length > 0, 'Backend runtime evidence array is empty');

      const meEvidence = backendEvidence.evidence.find((e) => e.pathname === '/api/users/me' && e.httpMethod === 'GET');
      assert.ok(meEvidence, 'Missing backend evidence for GET /api/users/me');
      assert.equal(meEvidence.canonicalHandlerIdentity, 'example.consumer.UserController#getCurrentUser()');
      assert.equal(meEvidence.serviceEvidences.length, 1);
      assert.equal(meEvidence.serviceEvidences[0].canonicalServiceIdentity, 'example.consumer.UserService#getCurrentUser()');
      assert.equal(meEvidence.repositoryEvidences.length, 1);
      assert.equal(meEvidence.repositoryEvidences[0].canonicalRepositoryIdentity, 'example.consumer.UserRepository#findById(java.lang.Long)');
    });

    await t.test('6 production resolver execution via consumer-installed package proves 11-node chain', () => {
      const manifestBytes = readFileSync(join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json'));
      const javaIndexBytes = readFileSync(join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json'));

      const mapping = finalManifest.mappings.find((m) =>
        finalManifest.edges.some((e) => e.type === 'JSX_TO_EXPRESSION' && e.from.traceId === m.traceId)
      );
      assert.ok(mapping, 'Could not find traceable JSX element in manifest mappings');
      const selectedTraceId = mapping.traceId;

      const artifactIntegrity = {
        manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
        javaIndexSha256: createHash('sha256').update(javaIndexBytes).digest('hex')
      };

      const resolverInput = {
        selectedTraceId,
        frontendManifest: finalManifest,
        frontendRuntimeIdentity: runtimeIdentity,
        frontendRuntimeEvidence,
        backendRuntimeEvidence: backendEvidence,
        javaIndex: finalJavaIndex,
        artifactIntegrity
      };

      const inputFile = join(consumerFixture.root, 'resolver-input.json');
      const outputFile = join(consumerFixture.root, 'resolver-output.json');
      writeFileSync(inputFile, JSON.stringify(resolverInput, null, 2), 'utf8');

      const resolveRun = spawnSync(process.execPath, ['run-resolver.mjs', 'resolver-input.json', 'resolver-output.json'], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(resolveRun.status, 0, `Resolver runner failed:\n${resolveRun.stdout}\n${resolveRun.stderr}`);

      const resolved = JSON.parse(readFileSync(outputFile, 'utf8'));

      assert.equal(resolved.level, 'CONFIRMED');
      assert.equal(resolved.stopReason, null);
      assert.equal(resolved.nodes.length, 11);

      const nodeTypes = resolved.nodes.map((n) => n.type);
      assert.deepEqual(nodeTypes, [
        'UI_ELEMENT',
        'UI_SOURCE',
        'EXPRESSION',
        'HOOK',
        'NETWORK_WRAPPER',
        'HTTP',
        'CONTROLLER',
        'SERVICE',
        'REPOSITORY',
        'ENTITY',
        'TABLE'
      ]);

      const controllerNode = resolved.nodes.find((n) => n.type === 'CONTROLLER');
      assert.equal(controllerNode.identity, 'example.consumer.UserController#getCurrentUser()');

      const serviceNode = resolved.nodes.find((n) => n.type === 'SERVICE');
      assert.equal(serviceNode.identity, 'example.consumer.UserService#getCurrentUser()');

      const repositoryNode = resolved.nodes.find((n) => n.type === 'REPOSITORY');
      assert.equal(repositoryNode.identity, 'example.consumer.UserRepository#findById(java.lang.Long)');

      const entityNode = resolved.nodes.find((n) => n.type === 'ENTITY');
      assert.equal(entityNode.className, 'example.consumer.UserEntity');

      const tableNode = resolved.nodes.find((n) => n.type === 'TABLE');
      assert.equal(tableNode.tableName, 'users');
    });

    await t.test('7 fail-closed negative A: dirty consumer fails trace generate', () => {
      const cliBin = join(consumerFixture.root, 'node_modules', '@trace', 'cli', 'bin', 'trace.js');
      const dirtyFile = join(consumerFixture.root, 'uncommitted-dirty-change.txt');
      writeFileSync(dirtyFile, 'dirty untracked change\n', 'utf8');

      const dirtyRun = spawnSync(process.execPath, [cliBin, 'generate'], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });

      rmSync(dirtyFile, { force: true });
      assert.notEqual(dirtyRun.status, 0, 'trace generate must fail on dirty repository');
      assert.match(dirtyRun.stderr, /ERR_TRACE_REPOSITORY_DIRTY/u);
    });

    await t.test('8 fail-closed negative B: missing explicit @Table stops trace with UNRESOLVED_TABLE_MAPPING and zero TABLE nodes', () => {
      // Modify UserEntity to omit @Table(name = "users")
      const entityPath = join(consumerFixture.root, 'backend', 'src', 'main', 'java', 'example', 'consumer', 'UserEntity.java');
      const cleanEntity = readFileSync(entityPath, 'utf8');

      const noTableEntity = `package example.consumer;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;

@Entity
public class UserEntity {
    @Id
    private Long id;
    private String username;
    private String name;

    public UserEntity() {}
    public UserEntity(Long id, String username, String name) {
        this.id = id;
        this.username = username;
        this.name = name;
    }

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
}
`;
      writeFileSync(entityPath, noTableEntity, 'utf8');
      git(consumerFixture.root, ['add', '.']);
      git(consumerFixture.root, ['commit', '-m', 'Negative: remove @Table']);

      const newHead = git(consumerFixture.root, ['rev-parse', 'HEAD']);
      const cliBin = join(consumerFixture.root, 'node_modules', '@trace', 'cli', 'bin', 'trace.js');

      const genNoTable = spawnSync(process.execPath, [cliBin, 'generate'], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(genNoTable.status, 0, `trace generate failed:\n${genNoTable.stdout}\n${genNoTable.stderr}`);

      const manifestBytes = readFileSync(join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json'));
      const javaIndexBytes = readFileSync(join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json'));
      const manifestNoTable = JSON.parse(manifestBytes.toString('utf8'));
      const javaIndexNoTable = JSON.parse(javaIndexBytes.toString('utf8'));

      // Verify static java index has tableName = null
      const repoRecord = javaIndexNoTable.records.find((r) => r.canonicalIdentity === 'example.consumer.UserRepository#findById(java.lang.Long)');
      assert.ok(repoRecord);
      assert.equal(repoRecord.tableName, null);

      const mapping = manifestNoTable.mappings.find((m) =>
        manifestNoTable.edges.some((e) => e.type === 'JSX_TO_EXPRESSION' && e.from.traceId === m.traceId)
      );
      assert.ok(mapping);

      const adaptedRuntimeIdentity = {
        ...runtimeIdentity,
        buildId: manifestNoTable.buildId,
        git: { ...runtimeIdentity.git, commitHash: newHead },
        manifestSha256: createHash('sha256').update(manifestBytes).digest('hex')
      };

      const adaptedBackendEvidence = {
        ...backendEvidence,
        git: { ...backendEvidence.git, commitHash: newHead }
      };

      const resolverInput = {
        selectedTraceId: mapping.traceId,
        frontendManifest: manifestNoTable,
        frontendRuntimeIdentity: adaptedRuntimeIdentity,
        frontendRuntimeEvidence,
        backendRuntimeEvidence: adaptedBackendEvidence,
        javaIndex: javaIndexNoTable,
        artifactIntegrity: {
          manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
          javaIndexSha256: createHash('sha256').update(javaIndexBytes).digest('hex')
        }
      };

      const inputFile = join(consumerFixture.root, 'resolver-input-notable.json');
      const outputFile = join(consumerFixture.root, 'resolver-output-notable.json');
      writeFileSync(inputFile, JSON.stringify(resolverInput, null, 2), 'utf8');

      const resolveRun = spawnSync(process.execPath, ['run-resolver.mjs', 'resolver-input-notable.json', 'resolver-output-notable.json'], {
        cwd: consumerFixture.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(resolveRun.status, 0, `Resolver runner failed:\n${resolveRun.stdout}\n${resolveRun.stderr}`);

      const resolved = JSON.parse(readFileSync(outputFile, 'utf8'));

      assert.equal(resolved.level, 'TRACE_STOPPED');
      assert.equal(resolved.stopReason, 'UNRESOLVED_TABLE_MAPPING');
      const tableNodes = resolved.nodes.filter((n) => n.type === 'TABLE');
      assert.equal(tableNodes.length, 0, 'No TABLE nodes may be present when table mapping is unresolved');

      // Restore clean entity
      writeFileSync(entityPath, cleanEntity, 'utf8');
      git(consumerFixture.root, ['add', '.']);
      git(consumerFixture.root, ['commit', '-m', 'Restore @Table']);
    });

    await t.test('9 fail-closed negative C: tampered release artifact fails release verification', () => {
      const tamperedDirectory = join(releaseParent.root, 'tampered-release');
      mkdirSync(tamperedDirectory, { recursive: true });

      for (const file of readdirSync(releaseDirectory)) {
        copyFileSync(join(releaseDirectory, file), join(tamperedDirectory, file));
      }

      // Tamper with released artifact
      const jarToTamper = join(tamperedDirectory, 'trace-spring-runtime-1.0.0.jar');
      const content = readFileSync(jarToTamper);
      writeFileSync(jarToTamper, Buffer.concat([content, Buffer.from('TAMPERED_PAYLOAD')]));

      assert.throws(
        () => verifyTraceRelease({
          repositoryRoot: sourceFixture.root,
          releaseDirectory: tamperedDirectory
        }),
        (err) => {
          assert.ok(err instanceof TraceReleaseError);
          assert.match(err.code, /^ERR_(?:RELEASE|JVM_RELEASE)_ARTIFACT_/u);
          return true;
        }
      );
    });
  } finally {
    removeOwnedDirectory(consumerFixture);
    removeOwnedDirectory(releaseParent);
    removeOwnedDirectory(sourceFixture);
  }
});
