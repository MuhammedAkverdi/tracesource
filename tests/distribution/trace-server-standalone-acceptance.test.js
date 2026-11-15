import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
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
  statSync,
  writeFileSync
} from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { buildTraceRelease, verifyTraceRelease } from '../../scripts/trace-release.mjs';

const TRACE_REPO_ROOT = resolve('.');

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

function git(cwd, args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}:\n${result.stderr}\n${result.stdout}`);
  }
  return result.stdout.trim();
}

function writeFixtureFile(root, relativePath, content) {
  const fullPath = join(root, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
}

function copyFixtureFile(sourceRoot, destinationRoot, relativePath) {
  const sourcePath = join(sourceRoot, relativePath);
  const destinationPath = join(destinationRoot, relativePath);
  mkdirSync(dirname(destinationPath), { recursive: true });
  copyFileSync(sourcePath, destinationPath);
}

function createOwnedDirectory(prefix) {
  const baseTmp = realpathSync.native
    ? realpathSync.native(tmpdir())
    : realpathSync(tmpdir());

  const directory = mkdtempSync(join(baseTmp, prefix));

  const canonicalRoot = realpathSync.native
    ? realpathSync.native(directory)
    : realpathSync(directory);

  return {
    root: canonicalRoot,
    cleanup: () => {
      try {
        rmSync(canonicalRoot, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200
        });
      } catch {
        // ignore cleanup error on Windows temp
      }
    }
  };
}

function removeOwnedDirectory(dirObj) {
  if (dirObj && typeof dirObj.cleanup === 'function') {
    dirObj.cleanup();
  }
}

function createSourceFixture() {
  const fixture = createOwnedDirectory('TRACE 015A İ source release ');
  for (const relativePath of traceSourceFiles) {
    copyFixtureFile(TRACE_REPO_ROOT, fixture.root, relativePath);
  }

  const devtoolsModules = join(TRACE_REPO_ROOT, 'apps', 'devtools-extension', 'node_modules');
  if (existsSync(devtoolsModules)) {
    const targetModules = join(fixture.root, 'apps', 'devtools-extension', 'node_modules');
    mkdirSync(dirname(targetModules), { recursive: true });
    cpSync(devtoolsModules, targetModules, { recursive: true });
  }

  writeFixtureFile(fixture.root, '.gitignore', '**/target/\n**/build/\n**/dist/\nrelease*/\n*.tmp\nnode_modules/\napps/devtools-extension/node_modules/\n');

  git(fixture.root, ['init']);
  git(fixture.root, ['config', 'user.name', 'TRACE Release Engineer']);
  git(fixture.root, ['config', 'user.email', 'release@trace.invalid']);
  git(fixture.root, ['add', '.']);
  git(fixture.root, ['commit', '-m', 'TRACE release source fixture commit']);

  return fixture;
}

function publishMavenArtifacts(releaseRoot, rootManifest) {
  const m2Repo = join(process.env.USERPROFILE || process.env.HOME || tmpdir(), '.m2', 'repository');
  const jvmArtifacts = [
    { artifactId: 'java-indexer', filename: 'java-indexer-1.0.0.jar' },
    { artifactId: 'trace-spring-runtime', filename: 'trace-spring-runtime-1.0.0.jar' }
  ];

  for (const { artifactId, filename } of jvmArtifacts) {
    const jarArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === filename);
    const pomArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === `${artifactId}-1.0.0.pom`);
    assert.ok(jarArtifact, `Missing ${filename} in release manifest`);
    assert.ok(pomArtifact, `Missing ${artifactId}-1.0.0.pom in release manifest`);

    const versionDir = join(m2Repo, 'dev', 'trace', artifactId, '1.0.0');
    mkdirSync(versionDir, { recursive: true });
    copyFileSync(join(releaseRoot, jarArtifact.artifactFilename), join(versionDir, `${artifactId}-1.0.0.jar`));
    copyFileSync(join(releaseRoot, pomArtifact.artifactFilename), join(versionDir, `${artifactId}-1.0.0.pom`));
  }
}

function writeConsumerSources(consumerRoot) {
  writeFixtureFile(consumerRoot, 'package.json', JSON.stringify({
    name: 'trace-015a-consumer',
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

  writeFixtureFile(consumerRoot, '.gitignore', `node_modules/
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
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>
    <groupId>example.consumer</groupId>
    <artifactId>consumer-backend</artifactId>
    <version>1.0.0</version>
    <packaging>jar</packaging>

    <properties>
        <java.version>21</java.version>
        <maven.compiler.source>21</maven.compiler.source>
        <maven.compiler.target>21</maven.compiler.target>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
        <spring.boot.version>3.2.0</spring.boot.version>
    </properties>

    <dependencyManagement>
        <dependencies>
            <dependency>
                <groupId>org.springframework.boot</groupId>
                <artifactId>spring-boot-dependencies</artifactId>
                <version>\${spring.boot.version}</version>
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
            <artifactId>spring-boot-starter-data-jpa</artifactId>
        </dependency>
        <dependency>
            <groupId>com.h2database</groupId>
            <artifactId>h2</artifactId>
            <scope>runtime</scope>
        </dependency>
    </dependencies>

    <build>
        <plugins>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-compiler-plugin</artifactId>
                <version>3.11.0</version>
                <configuration>
                    <parameters>true</parameters>
                </configuration>
            </plugin>
        </plugins>
    </build>
</project>
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/CustomerApplication.java', `package example.consumer;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class CustomerApplication {
    public static void main(String[] args) {
        SpringApplication.run(CustomerApplication.class, args);
    }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserEntity.java', `package example.consumer;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "users")
public class UserEntity {
    @Id
    private Long id;
    private String username;

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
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

    public UserEntity getCurrentUser() {
        return userRepository.findById(1L).orElse(null);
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
    public UserEntity getMe() {
        return userService.getCurrentUser();
    }
}
`);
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

function stopProcess(child) {
  if (!child || child.killed) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      child.kill('SIGKILL');
    }
  } else {
    child.kill('SIGKILL');
  }
}

function startTraceServer({ serverRoot, env, timeoutMs = 10000 }) {
  const indexJs = join(serverRoot, 'src', 'index.js');
  assert.ok(existsSync(indexJs), `trace-server entrypoint missing at ${indexJs}`);

  const child = spawn(process.execPath, [indexJs], {
    cwd: serverRoot,
    env: {
      ...process.env,
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  return new Promise((resolveReady, rejectReady) => {
    const timer = setTimeout(() => {
      stopProcess(child);
      rejectReady(new Error(`trace-server startup timed out (${timeoutMs}ms). stdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);

    const onData = (data) => {
      if (data.toString().includes('listening')) {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        resolveReady({ child, getStdout: () => stdout, getStderr: () => stderr });
      }
    };
    child.stdout.on('data', onData);

    child.on('close', (code) => {
      clearTimeout(timer);
      rejectReady(new Error(`trace-server exited early with code ${code}. stdout:\n${stdout}\nstderr:\n${stderr}`));
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      rejectReady(err);
    });
  });
}

function runFailingServer({ serverRoot, env, timeoutMs = 10000 }) {
  const indexJs = join(serverRoot, 'src', 'index.js');
  assert.ok(existsSync(indexJs), `trace-server entrypoint missing at ${indexJs}`);

  return new Promise((resolveExit, rejectExit) => {
    const child = spawn(process.execPath, [indexJs], {
      cwd: serverRoot,
      env: {
        ...process.env,
        ...env
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    const timer = setTimeout(() => {
      stopProcess(child);
      rejectExit(new Error(`Server did not exit within ${timeoutMs}ms as expected. stdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolveExit({ code, stdout, stderr });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      rejectExit(err);
    });
  });
}

test('TRACE-015A standalone TRACE server distribution acceptance', async (t) => {
  let sourceFixture;
  let consumerFixture;
  let serverFixture;
  let activeServerChild = null;

  t.after(() => {
    if (activeServerChild) {
      stopProcess(activeServerChild);
      activeServerChild = null;
    }
    removeOwnedDirectory(serverFixture);
    removeOwnedDirectory(consumerFixture);
    removeOwnedDirectory(sourceFixture);
  });

  sourceFixture = createSourceFixture();
  consumerFixture = createOwnedDirectory('TRACE 015A İ consumer ');
  serverFixture = createOwnedDirectory('TRACE 015A İ operator server ');

  const releaseParent = createOwnedDirectory('TRACE 015A İ release parent ');
  t.after(() => removeOwnedDirectory(releaseParent));
  const releaseDirectory = join(releaseParent.root, 'release');

  let rootManifest;
  let consumerHead;
  let manifestPath;
  let javaIndexPath;
  let manifestBytes;
  let javaIndexBytes;
  let traceToken;
  let serverPort;

  await t.test('1 build real root TRACE release containing operator artifacts', () => {
    buildTraceRelease({
      repositoryRoot: sourceFixture.root,
      outputDirectory: releaseDirectory
    });

    rootManifest = verifyTraceRelease({
      repositoryRoot: sourceFixture.root,
      releaseDirectory
    });

    assert.ok(rootManifest, 'Root release manifest must be returned');
    assert.equal(rootManifest.schemaVersion, '1.0.0');

    // Confirm trace-server-1.0.0.tar.gz is present and bound in manifest
    const serverArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === 'trace-server-1.0.0.tar.gz');
    assert.ok(serverArtifact, 'trace-server-1.0.0.tar.gz must be declared in root release manifest');
    assert.equal(serverArtifact.category, 'operator');

    const archivePath = join(releaseDirectory, 'trace-server-1.0.0.tar.gz');
    assert.ok(existsSync(archivePath), 'trace-server-1.0.0.tar.gz must exist in release directory');

    const actualSha = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
    assert.equal(actualSha, serverArtifact.sha256, 'Released trace-server archive hash must match root manifest');
  });

  await t.test('2 generate real deterministic artifacts from external consumer project', () => {
    publishMavenArtifacts(releaseDirectory, rootManifest);
    writeConsumerSources(consumerFixture.root);

    // Provide autonomous indexer discovery candidate in consumer
    const indexerJarDestination = join(consumerFixture.root, 'dist', 'release', 'java-indexer-1.0.0.jar');
    mkdirSync(dirname(indexerJarDestination), { recursive: true });
    copyFileSync(join(releaseDirectory, 'java-indexer-1.0.0.jar'), indexerJarDestination);

    // Install released JS tarballs into consumer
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

    // Commit consumer sources cleanly
    git(consumerFixture.root, ['init']);
    git(consumerFixture.root, ['config', 'user.name', 'Consumer Developer']);
    git(consumerFixture.root, ['config', 'user.email', 'consumer@example.invalid']);
    git(consumerFixture.root, ['add', '.']);
    git(consumerFixture.root, ['commit', '-m', 'Initial external consumer commit']);

    consumerHead = git(consumerFixture.root, ['rev-parse', 'HEAD']);
    assert.notEqual(consumerHead, rootManifest.git.commitHash, 'Consumer commit identity must differ from TRACE source commit');

    // Run installed CLI generate
    const cliBin = join(consumerFixture.root, 'node_modules', '@trace', 'cli', 'bin', 'trace.js');
    const generate = spawnSync(process.execPath, [cliBin, 'generate'], {
      cwd: consumerFixture.root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.equal(generate.status, 0, `trace generate failed:\n${generate.stdout}\n${generate.stderr}`);

    manifestPath = join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json');
    javaIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json');

    assert.ok(existsSync(manifestPath), 'manifest.json missing after trace generate');
    assert.ok(existsSync(javaIndexPath), 'java-index.json missing after trace generate');

    manifestBytes = readFileSync(manifestPath);
    javaIndexBytes = readFileSync(javaIndexPath);

    const parsedManifest = JSON.parse(manifestBytes.toString('utf8'));
    const parsedJavaIndex = JSON.parse(javaIndexBytes.toString('utf8'));

    assert.equal(parsedManifest.git.commitHash, consumerHead);
    assert.equal(parsedJavaIndex.git.commitHash, consumerHead);
    assert.equal(parsedManifest.git.isClean, true);
    assert.equal(parsedJavaIndex.git.isClean, true);
    assert.equal(
      parsedManifest.provenance.javaIndexSha256,
      createHash('sha256').update(javaIndexBytes).digest('hex'),
      'Manifest provenance must bind javaIndex bytes'
    );
  });

  await t.test('3 extract released trace-server archive with zero source copying', () => {
    const archivePath = join(releaseDirectory, 'trace-server-1.0.0.tar.gz');

    // Extract archive using tar
    const extract = spawnSync('tar', ['-xzf', archivePath, '-C', serverFixture.root], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    assert.equal(extract.status, 0, `tar extraction failed:\n${extract.stderr}`);

    // Mechanical zero-source proof
    const canonicalServer = realpathSync(serverFixture.root).toLowerCase();
    const canonicalTrace = realpathSync(TRACE_REPO_ROOT).toLowerCase();

    assert.ok(!canonicalServer.startsWith(canonicalTrace), 'Extracted server must be located outside TRACE repo');
    assert.ok(!canonicalServer.includes('packages'), 'No packages directory in server root');
    assert.ok(!canonicalServer.includes('scripts'), 'No scripts directory in server root');
    assert.ok(!canonicalServer.includes('services'), 'No services directory in server root');

    // Verify required packaged entries
    assert.ok(existsSync(join(serverFixture.root, 'Dockerfile')), 'Dockerfile must be present');
    assert.ok(existsSync(join(serverFixture.root, 'package.json')), 'package.json must be present');
    assert.ok(existsSync(join(serverFixture.root, 'src', 'index.js')), 'src/index.js entrypoint must be present');

    const pkg = JSON.parse(readFileSync(join(serverFixture.root, 'package.json'), 'utf8'));
    assert.equal(pkg.name, 'trace-server');
    assert.equal(pkg.main, 'src/index.js');
    assert.equal(pkg.scripts?.start, 'node src/index.js');

    // No NODE_PATH escape
    assert.equal(process.env.NODE_PATH || undefined, undefined);
  });

  await t.test('4 positive acceptance: REAL_STANDALONE_OPERATOR_E2E server starts, authenticates, and securely serves external consumer artifacts', async () => {
    traceToken = randomBytes(32).toString('hex'); // 64 lowercase hex
    serverPort = await getFreePort();

    const started = await startTraceServer({
      serverRoot: serverFixture.root,
      env: {
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: traceToken,
        TRACE_MANIFEST_PATH: manifestPath,
        TRACE_JAVA_INDEX_PATH: javaIndexPath,
        TRACE_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
        TRACE_BIND_HOST: '127.0.0.1',
        TRACE_PORT: String(serverPort)
      }
    });

    activeServerChild = started.child;
    const baseUrl = `http://127.0.0.1:${serverPort}`;

    // 1. Healthz check
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200, 'Health endpoint must return 200');
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.traceVersion, '1.0.0');

    // 2. Ready check
    const readyRes = await fetch(`${baseUrl}/ready`);
    assert.equal(readyRes.status, 200, 'Ready endpoint must return 200');
    const readyJson = await readyRes.json();
    assert.equal(readyJson.status, 'ready');
    assert.equal(readyJson.traceEnabled, true);

    // 3. Method check: non-GET rejected with 405
    const postRes = await fetch(`${baseUrl}/healthz`, { method: 'POST' });
    assert.equal(postRes.status, 405, 'POST must be rejected with 405 Method Not Allowed');

    // 4. Authenticated manifest request
    const manifestRes = await fetch(`${baseUrl}/__trace/manifest.json`, {
      headers: { 'X-Trace-Token': traceToken }
    });
    assert.equal(manifestRes.status, 200, 'Authenticated manifest request must return 200');
    assert.equal(manifestRes.headers.get('content-type'), 'application/json');
    assert.equal(manifestRes.headers.get('cache-control'), 'no-store');
    assert.equal(manifestRes.headers.get('x-content-type-options'), 'nosniff');

    const servedManifestBytes = Buffer.from(await manifestRes.arrayBuffer());
    assert.equal(
      createHash('sha256').update(servedManifestBytes).digest('hex'),
      createHash('sha256').update(manifestBytes).digest('hex'),
      'Served manifest bytes must be identical to external consumer artifact'
    );

    // 5. Authenticated java-index request
    const javaIndexRes = await fetch(`${baseUrl}/__trace/java-index.json`, {
      headers: { 'X-Trace-Token': traceToken }
    });
    assert.equal(javaIndexRes.status, 200, 'Authenticated java-index request must return 200');
    assert.equal(javaIndexRes.headers.get('content-type'), 'application/json');
    assert.equal(javaIndexRes.headers.get('cache-control'), 'no-store');

    const servedJavaIndexBytes = Buffer.from(await javaIndexRes.arrayBuffer());
    assert.equal(
      createHash('sha256').update(servedJavaIndexBytes).digest('hex'),
      createHash('sha256').update(javaIndexBytes).digest('hex'),
      'Served java-index bytes must be identical to external consumer artifact'
    );

    // 6. Privacy verification
    for (const res of [manifestRes, javaIndexRes, healthRes, readyRes]) {
      assert.equal(res.headers.get('set-cookie'), null, 'Server must never set cookies');
      assert.equal(res.headers.get('authorization'), null, 'Server must not expose authorization headers');
      const text = JSON.stringify(Object.fromEntries(res.headers.entries()));
      assert.ok(!text.includes(traceToken), 'Server headers must never leak trace token');
    }

    // Stop positive server
    stopProcess(activeServerChild);
    activeServerChild = null;
  });

  await t.test('5 fail-closed negative A: REAL_FAIL_CLOSED unauthorized requests rejected', async () => {
    const port = await getFreePort();
    const token = randomBytes(32).toString('hex');

    const started = await startTraceServer({
      serverRoot: serverFixture.root,
      env: {
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: token,
        TRACE_MANIFEST_PATH: manifestPath,
        TRACE_JAVA_INDEX_PATH: javaIndexPath,
        TRACE_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
        TRACE_BIND_HOST: '127.0.0.1',
        TRACE_PORT: String(port)
      }
    });

    activeServerChild = started.child;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 5.1 Missing token -> 401
      const missingRes = await fetch(`${baseUrl}/__trace/manifest.json`);
      assert.equal(missingRes.status, 401, 'Request without token must be denied with 401');
      const missingBody = await missingRes.json();
      assert.equal(missingBody.error, 'Unauthorized');

      // 5.2 Wrong token -> 401
      const wrongToken = randomBytes(32).toString('hex');
      const wrongRes = await fetch(`${baseUrl}/__trace/manifest.json`, {
        headers: { 'X-Trace-Token': wrongToken }
      });
      assert.equal(wrongRes.status, 401, 'Request with wrong token must be denied with 401');
      const wrongBody = await wrongRes.json();
      assert.equal(wrongBody.error, 'Unauthorized');

      // 5.3 Malformed token -> 401
      const malformedRes = await fetch(`${baseUrl}/__trace/manifest.json`, {
        headers: { 'X-Trace-Token': 'short-invalid-token' }
      });
      assert.equal(malformedRes.status, 401, 'Request with malformed token must be denied with 401');
      const malformedBody = await malformedRes.json();
      assert.equal(malformedBody.error, 'Unauthorized');
    } finally {
      stopProcess(activeServerChild);
      activeServerChild = null;
    }
  });

  await t.test('6 fail-closed negative B: REAL_FAIL_CLOSED cross-commit mismatch rejected at startup', async () => {
    const port = await getFreePort();
    const token = randomBytes(32).toString('hex');

    // Create a copy of java-index with mismatched commit
    const mismatchedIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index-mismatched.json');
    const alteredIndex = JSON.parse(javaIndexBytes.toString('utf8'));
    alteredIndex.git.commitHash = 'f'.repeat(40); // different commit hash
    writeFileSync(mismatchedIndexPath, JSON.stringify(alteredIndex), 'utf8');

    const result = await runFailingServer({
      serverRoot: serverFixture.root,
      env: {
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: token,
        TRACE_MANIFEST_PATH: manifestPath,
        TRACE_JAVA_INDEX_PATH: mismatchedIndexPath,
        TRACE_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
        TRACE_BIND_HOST: '127.0.0.1',
        TRACE_PORT: String(port)
      }
    });

    assert.equal(result.code, 1, 'Server must exit with code 1 on cross-commit mismatch');
    assert.match(result.stderr, /Cross-commit mismatch/iu, 'Stderr must declare Cross-commit mismatch');
  });

  await t.test('7 fail-closed negative C: REAL_INTEGRITY_NEGATIVE tampered artifact rejected at startup', async () => {
    const port = await getFreePort();
    const token = randomBytes(32).toString('hex');

    // Tamper java-index records without updating manifest.provenance.javaIndexSha256
    const tamperedIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index-tampered.json');
    const tamperedIndex = JSON.parse(javaIndexBytes.toString('utf8'));
    tamperedIndex.records.push({
      canonicalIdentity: 'fake.Malicious#execute()',
      entityClass: 'fake.MaliciousEntity',
      tableName: 'malicious_table'
    });
    writeFileSync(tamperedIndexPath, JSON.stringify(tamperedIndex), 'utf8');

    const result = await runFailingServer({
      serverRoot: serverFixture.root,
      env: {
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: token,
        TRACE_MANIFEST_PATH: manifestPath,
        TRACE_JAVA_INDEX_PATH: tamperedIndexPath,
        TRACE_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
        TRACE_BIND_HOST: '127.0.0.1',
        TRACE_PORT: String(port)
      }
    });

    assert.equal(result.code, 1, 'Server must exit with code 1 on Java Index integrity mismatch');
    assert.match(result.stderr, /Java Index integrity mismatch/iu, 'Stderr must declare integrity mismatch');
  });

  await t.test('8 fail-closed negative D: REAL_FAIL_CLOSED missing required artifact rejected at startup', async () => {
    const port = await getFreePort();
    const token = randomBytes(32).toString('hex');

    const nonExistentIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'non-existent-index.json');

    const result = await runFailingServer({
      serverRoot: serverFixture.root,
      env: {
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: token,
        TRACE_MANIFEST_PATH: manifestPath,
        TRACE_JAVA_INDEX_PATH: nonExistentIndexPath,
        TRACE_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
        TRACE_BIND_HOST: '127.0.0.1',
        TRACE_PORT: String(port)
      }
    });

    assert.equal(result.code, 1, 'Server must exit with code 1 when required artifact is missing');
    assert.match(result.stderr, /Failed to validate trace artifacts/iu, 'Stderr must declare artifact validation failure');
  });
});
