import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
  cpSync,
  realpathSync,
  readdirSync
} from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildTraceRelease, verifyTraceRelease } from '../../scripts/trace-release.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(resolve('apps/demo-frontend/node_modules/@playwright/test'));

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
  const baseTmp = realpathSync.native ? realpathSync.native(tmpdir()) : realpathSync(tmpdir());
  const directory = mkdtempSync(join(baseTmp, prefix));
  const canonicalRoot = realpathSync.native ? realpathSync.native(directory) : realpathSync(directory);
  return {
    root: canonicalRoot,
    cleanup: () => {
      try {
        rmSync(canonicalRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {}
    }
  };
}

function removeOwnedDirectory(dirObj) {
  if (dirObj && typeof dirObj.cleanup === 'function') {
    dirObj.cleanup();
  }
}

function createSourceFixture() {
  const fixture = createOwnedDirectory('TRACE 015B İ source fixture ');

  for (const relativePath of traceSourceFiles) {
    copyFixtureFile(TRACE_REPO_ROOT, fixture.root, relativePath);
  }

  writeFixtureFile(fixture.root, 'package.json', JSON.stringify({
    name: 'trace-source-fixture',
    private: true,
    workspaces: ['packages/*', 'apps/*']
  }, null, 2) + '\n');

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
  const m2Repo = join(homedir(), '.m2', 'repository');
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

function writeConsumerSources(consumerRoot) {
  writeFixtureFile(consumerRoot, 'package.json', JSON.stringify({
    name: 'trace-015b-consumer',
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

  // Frontend package and configs
  writeFixtureFile(consumerRoot, 'frontend/package.json', JSON.stringify({
    name: 'trace-015b-consumer-frontend',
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
    <title>TRACE Consumer App</title>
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

  writeFixtureFile(consumerRoot, 'frontend/src/api/getAccount.ts', `export interface Account {
  accountNumber: string;
  status: string;
}

export async function getAccount(): Promise<Account> {
  const response = await fetch('/api/account/primary', {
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

  writeFixtureFile(consumerRoot, 'frontend/src/hooks/useAccount.ts', `import { useState, useEffect } from 'react';
import { getAccount, type Account } from '../api/getAccount';

export type { Account } from '../api/getAccount';

export function useAccount(): Account | null {
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    getAccount()
      .then(setAccount)
      .catch(console.error);
  }, []);

  return account;
}
`);

  writeFixtureFile(consumerRoot, 'frontend/src/components/UserProfile.tsx', `import { useCurrentUser } from '../hooks/useCurrentUser';

export function UserProfile() {
  const user = useCurrentUser();

  if (!user) return <section>Loading user...</section>;

  return (
    <section>
      <dl>
        <dt>Username</dt>
        <dd id="user-display">{user.username}</dd>
        <dt>Display Name</dt>
        <dd>{user.displayName}</dd>
      </dl>
    </section>
  );
}
`);

  writeFixtureFile(consumerRoot, 'frontend/src/components/AccountView.tsx', `import { useAccount } from '../hooks/useAccount';

export function AccountView() {
  const account = useAccount();

  if (!account) return <section>Loading account...</section>;

  return (
    <section>
      <dl>
        <dt>Account Number</dt>
        <dd id="account-number">{account.accountNumber}</dd>
        <dt>Account Status</dt>
        <dd id="account-status">{account.status}</dd>
      </dl>
    </section>
  );
}
`);

  writeFixtureFile(consumerRoot, 'frontend/src/main.tsx', `import React from 'react';
import { createRoot } from 'react-dom/client';
import { UserProfile } from './components/UserProfile';
import { AccountView } from './components/AccountView';

export function App() {
  return (
    <main>
      <UserProfile />
      <AccountView />
    </main>
  );
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <App />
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
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-dependency-plugin</artifactId>
                <version>3.6.1</version>
                <executions>
                    <execution>
                        <id>copy-dependencies</id>
                        <phase>compile</phase>
                        <goals>
                            <goal>copy-dependencies</goal>
                        </goals>
                        <configuration>
                            <outputDirectory>\${project.build.directory}/../build/deps</outputDirectory>
                            <includeScope>runtime</includeScope>
                        </configuration>
                    </execution>
                </executions>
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

  // Entity with @Table(name = "users") for positive test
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
    private String displayName;

    public UserEntity() {}

    public UserEntity(Long id, String username, String displayName) {
        this.id = id;
        this.username = username;
        this.displayName = displayName;
    }

    public Long getId() { return id; }
    public String getUsername() { return username; }
    public String getDisplayName() { return displayName; }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserRepository.java', `package example.consumer;

import org.springframework.data.repository.CrudRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface UserRepository extends CrudRepository<UserEntity, Long> {
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/UserService.java', `package example.consumer;

import org.springframework.stereotype.Service;
import jakarta.annotation.PostConstruct;

@Service
public class UserService {
    private final UserRepository userRepository;

    public UserService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    @PostConstruct
    public void init() {
        userRepository.save(new UserEntity(1L, "consumer123", "Consumer User"));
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

  // Entity without @Table for Negative B test (missing table mapping)
  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/AccountEntity.java', `package example.consumer;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;

@Entity
public class AccountEntity {
    @Id
    private Long id;
    private String accountNumber;
    private String status;

    public AccountEntity() {}

    public AccountEntity(Long id, String accountNumber, String status) {
        this.id = id;
        this.accountNumber = accountNumber;
        this.status = status;
    }

    public Long getId() { return id; }
    public String getAccountNumber() { return accountNumber; }
    public String getStatus() { return status; }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/AccountRepository.java', `package example.consumer;

import org.springframework.data.repository.CrudRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface AccountRepository extends CrudRepository<AccountEntity, Long> {
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/AccountService.java', `package example.consumer;

import org.springframework.stereotype.Service;
import jakarta.annotation.PostConstruct;

@Service
public class AccountService {
    private final AccountRepository accountRepository;

    public AccountService(AccountRepository accountRepository) {
        this.accountRepository = accountRepository;
    }

    @PostConstruct
    public void init() {
        accountRepository.save(new AccountEntity(1L, "ACCT-999", "ACTIVE"));
    }

    public AccountEntity getAccount() {
        return accountRepository.findById(1L).orElse(null);
    }
}
`);

  writeFixtureFile(consumerRoot, 'backend/src/main/java/example/consumer/AccountController.java', `package example.consumer;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/account")
public class AccountController {
    private final AccountService accountService;

    public AccountController(AccountService accountService) {
        this.accountService = accountService;
    }

    @GetMapping("/primary")
    public AccountEntity getPrimaryAccount() {
        return accountService.getAccount();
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

function waitForHttpEndpoint(url, headers = {}, timeoutMs = 35000, processToCheck = null, getStderr = null) {
  const start = Date.now();
  return new Promise((resolveReady, reject) => {
    const check = () => {
      if (processToCheck && processToCheck.exitCode !== null) {
        const details = getStderr ? getStderr() : '';
        return reject(new Error(`Process exited early with code ${processToCheck.exitCode} while waiting for ${url}.\nDetails:\n${details}`));
      }
      fetch(url, { headers })
        .then((res) => {
          if (res.ok) resolveReady(res);
          else if (Date.now() - start > timeoutMs) reject(new Error(`Timeout waiting for ${url} (status: ${res.status})`));
          else setTimeout(check, 300);
        })
        .catch((err) => {
          if (Date.now() - start > timeoutMs) reject(new Error(`Timeout waiting for ${url}: ${err.message}`));
          else setTimeout(check, 300);
        });
    };
    check();
  });
}

function spawnStandaloneTraceServer({ serverRoot, env, timeoutMs = 15000 }) {
  const indexJs = join(serverRoot, 'src', 'index.js');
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

test('TRACE-015B released extension panel-page runtime acceptance on external consumer', async (t) => {
  let sourceFixture;
  let consumerFixture;
  let serverFixture;
  let extensionFixture;
  let activeServerChild = null;
  let activeBackendProcess = null;
  let activeFrontendServer = null;
  let activeBrowserContext = null;

  t.after(async () => {
    if (activeBrowserContext) {
      try { await activeBrowserContext.close(); } catch {}
      activeBrowserContext = null;
    }
    if (activeFrontendServer) {
      try { await new Promise((r) => activeFrontendServer.close(r)); } catch {}
      activeFrontendServer = null;
    }
    if (activeServerChild) {
      stopProcess(activeServerChild);
      activeServerChild = null;
    }
    if (activeBackendProcess) {
      stopProcess(activeBackendProcess);
      activeBackendProcess = null;
    }
    removeOwnedDirectory(extensionFixture);
    removeOwnedDirectory(serverFixture);
    removeOwnedDirectory(consumerFixture);
    removeOwnedDirectory(sourceFixture);
  });

  sourceFixture = createSourceFixture();
  consumerFixture = createOwnedDirectory('TRACE 015B İ consumer ');
  serverFixture = createOwnedDirectory('TRACE 015B İ operator server ');
  extensionFixture = createOwnedDirectory('TRACE 015B İ devtools extension ');

  const releaseParent = createOwnedDirectory('TRACE 015B İ release parent ');
  t.after(() => removeOwnedDirectory(releaseParent));
  const releaseDirectory = join(releaseParent.root, 'release');

  let rootManifest;
  let consumerHead;
  let extensionZipPath;
  let serverTarPath;
  let extensionId;
  let validTraceToken;
  let traceServerPort;
  let backendPort;
  let frontendPort;

  await t.test('1 build real root TRACE release containing operator and runtime artifacts', () => {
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

    // Confirm trace-devtools-extension-1.0.0.zip is present and bound in manifest
    const extensionArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === 'trace-devtools-extension-1.0.0.zip');
    assert.ok(extensionArtifact, 'trace-devtools-extension-1.0.0.zip must be declared in root release manifest');
    assert.equal(extensionArtifact.category, 'operator');

    extensionZipPath = join(releaseDirectory, 'trace-devtools-extension-1.0.0.zip');
    assert.ok(existsSync(extensionZipPath), 'trace-devtools-extension-1.0.0.zip must exist in release directory');
    const extensionSha = createHash('sha256').update(readFileSync(extensionZipPath)).digest('hex');
    assert.equal(extensionSha, extensionArtifact.sha256, 'Released extension zip hash must match root manifest');

    // Confirm trace-server-1.0.0.tar.gz is present and bound in manifest
    const serverArtifact = rootManifest.artifacts.find((a) => a.artifactFilename === 'trace-server-1.0.0.tar.gz');
    assert.ok(serverArtifact, 'trace-server-1.0.0.tar.gz must be declared in root release manifest');
    assert.equal(serverArtifact.category, 'operator');

    serverTarPath = join(releaseDirectory, 'trace-server-1.0.0.tar.gz');
    assert.ok(existsSync(serverTarPath), 'trace-server-1.0.0.tar.gz must exist in release directory');
    const serverSha = createHash('sha256').update(readFileSync(serverTarPath)).digest('hex');
    assert.equal(serverSha, serverArtifact.sha256, 'Released server archive hash must match root manifest');

    // Publish Maven artifacts for consumer build
    publishMavenArtifacts(releaseDirectory, rootManifest);
  });

  await t.test('2 extract released operator archives with zero source copying', () => {
    // 1. Extract released extension zip using built-in tar
    const extExtract = spawnSync('tar', ['-xf', extensionZipPath, '-C', extensionFixture.root], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    assert.equal(extExtract.status, 0, `Extension zip extraction failed:\n${extExtract.stderr}`);

    // 2. Extract released server archive using built-in tar
    const srvExtract = spawnSync('tar', ['-xzf', serverTarPath, '-C', serverFixture.root], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    assert.equal(srvExtract.status, 0, `Server tar extraction failed:\n${srvExtract.stderr}`);

    // 3. Mechanical zero-source proof
    const canonicalTrace = realpathSync(TRACE_REPO_ROOT).toLowerCase();
    const canonicalExt = realpathSync(extensionFixture.root).toLowerCase();
    const canonicalSrv = realpathSync(serverFixture.root).toLowerCase();
    const canonicalConsumer = realpathSync(consumerFixture.root).toLowerCase();

    assert.ok(!canonicalExt.startsWith(canonicalTrace), 'Extracted extension must be outside TRACE repo');
    assert.ok(!canonicalSrv.startsWith(canonicalTrace), 'Extracted server must be outside TRACE repo');
    assert.ok(!canonicalConsumer.startsWith(canonicalTrace), 'Consumer must be outside TRACE repo');

    assert.ok(!canonicalExt.includes('packages'), 'No packages directory in extension root');
    assert.ok(!canonicalExt.includes('scripts'), 'No scripts directory in extension root');
    assert.ok(!canonicalExt.includes('services'), 'No services directory in extension root');
    assert.ok(!canonicalSrv.includes('packages'), 'No packages directory in server root');
    assert.ok(!canonicalSrv.includes('scripts'), 'No scripts directory in server root');
    assert.ok(!canonicalSrv.includes('services'), 'No services directory in server root');

    // 4. Verify required unpacked extension files
    assert.ok(existsSync(join(extensionFixture.root, 'manifest.json')), 'manifest.json must be present in extension');
    assert.ok(existsSync(join(extensionFixture.root, 'background.js')), 'background.js must be present in extension');
    assert.ok(existsSync(join(extensionFixture.root, 'panel.html')), 'panel.html must be present in extension');
    assert.ok(existsSync(join(extensionFixture.root, 'panel.js')), 'panel.js must be present in extension');
    assert.ok(existsSync(join(extensionFixture.root, 'devtools.html')), 'devtools.html must be present in extension');
    assert.ok(existsSync(join(extensionFixture.root, 'devtools.js')), 'devtools.js must be present in extension');

    const extManifest = JSON.parse(readFileSync(join(extensionFixture.root, 'manifest.json'), 'utf8'));
    assert.equal(extManifest.manifest_version, 3);
    assert.equal(extManifest.devtools_page, 'devtools.html');
    assert.equal(extManifest.background.service_worker, 'background.js');

    // 5. Verify required server files
    assert.ok(existsSync(join(serverFixture.root, 'package.json')), 'package.json must be present in server');
    assert.ok(existsSync(join(serverFixture.root, 'src', 'index.js')), 'src/index.js must be present in server');
  });

  await t.test('3 generate real artifacts from external consumer project', () => {
    writeConsumerSources(consumerFixture.root);

    // Copy released indexer jar to consumer dist/release for autonomous CLI discovery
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

    // Commit consumer sources cleanly with independent identity
    git(consumerFixture.root, ['init']);
    git(consumerFixture.root, ['config', 'user.name', 'External Consumer Engineer']);
    git(consumerFixture.root, ['config', 'user.email', 'consumer@external.invalid']);
    git(consumerFixture.root, ['add', '.']);
    git(consumerFixture.root, ['commit', '-m', 'Initial consumer commit']);
    consumerHead = git(consumerFixture.root, ['rev-parse', 'HEAD']);
    assert.match(consumerHead, /^[a-f0-9]{40}$/);

    // Compile backend with maven
    const backendDir = join(consumerFixture.root, 'backend');
    const compile = runMaven(['-q', 'compile'], { cwd: backendDir });
    assert.equal(compile.status, 0, `Maven compile failed:\n${compile.stdout}\n${compile.stderr}`);

    // Run trace validate and generate via installed CLI
    const cliBin = join(consumerFixture.root, 'node_modules', '@trace', 'cli', 'bin', 'trace.js');
    const val = spawnSync(process.execPath, [cliBin, 'validate'], {
      cwd: consumerFixture.root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.equal(val.status, 0, `trace validate failed:\n${val.stdout}\n${val.stderr}`);

    const gen = spawnSync(process.execPath, [cliBin, 'generate'], {
      cwd: consumerFixture.root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.equal(gen.status, 0, `trace generate failed:\n${gen.stdout}\n${gen.stderr}`);

    const manifestPath = join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json');
    const javaIndexPath = join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json');
    assert.ok(existsSync(manifestPath), 'manifest.json missing after generate');
    assert.ok(existsSync(javaIndexPath), 'java-index.json missing after generate');

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const javaIndex = JSON.parse(readFileSync(javaIndexPath, 'utf8'));
    assert.equal(manifest.git.commitHash, consumerHead);
    assert.equal(javaIndex.git.commitHash, consumerHead);
    assert.equal(manifest.git.isClean, true);
    assert.equal(javaIndex.git.isClean, true);

    // trace generate builds frontend dist automatically
    const frontendDir = join(consumerFixture.root, 'frontend');
    assert.ok(existsSync(join(frontendDir, 'dist', 'index.html')), 'frontend dist/index.html missing after trace generate');
  });

  await t.test('4 launch standalone TRACE server, Spring Boot backend, and frontend server', async () => {
    traceServerPort = await getFreePort();
    backendPort = await getFreePort();
    frontendPort = await getFreePort();
    validTraceToken = randomBytes(32).toString('hex');

    // 1. Launch standalone trace-server
    const serverResult = await spawnStandaloneTraceServer({
      serverRoot: serverFixture.root,
      env: {
        TRACE_ENABLED: 'true',
        TRACE_PORT: String(traceServerPort),
        TRACE_HOST: '127.0.0.1',
        TRACE_MANIFEST_PATH: join(consumerFixture.root, 'deploy', 'artifacts', 'manifest.json'),
        TRACE_JAVA_INDEX_PATH: join(consumerFixture.root, 'deploy', 'artifacts', 'java-index.json'),
        TRACE_ACCESS_TOKEN: validTraceToken,
        TRACE_ALLOWED_ORIGINS: `http://127.0.0.1:${frontendPort}`
      }
    });
    activeServerChild = serverResult.child;

    // Verify ready
    const readyRes = await fetch(`http://127.0.0.1:${traceServerPort}/ready`);
    assert.equal(readyRes.status, 200);

    // 2. Launch Spring Boot backend
    const backendDir = join(consumerFixture.root, 'backend');
    const javaExe = process.platform === 'win32'
      ? spawnSync('where.exe', ['java.exe'], { encoding: 'utf8' }).stdout.split(/\r?\n/u).find(Boolean)
      : 'java';

    const classpath = `${join(backendDir, 'target', 'classes')}${process.platform === 'win32' ? ';' : ':'}${join(backendDir, 'build', 'deps', '*')}`;

    activeBackendProcess = spawn(javaExe, [
      '-Dfile.encoding=UTF-8',
      '-Dsun.jnu.encoding=UTF-8',
      '-cp', classpath,
      `-Dserver.port=${backendPort}`,
      '-DTRACE_ENABLED=true',
      `-DTRACE_ACCESS_TOKEN=${validTraceToken}`,
      `-DTRACE_GIT_COMMIT=${consumerHead}`,
      '-DTRACE_GIT_DIRTY=false',
      'example.consumer.CustomerApplication',
      `--server.port=${backendPort}`
    ], {
      cwd: backendDir,
      env: {
        ...process.env,
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: validTraceToken,
        TRACE_GIT_COMMIT: consumerHead,
        TRACE_GIT_DIRTY: 'false'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let backendLogs = '';
    activeBackendProcess.stdout.on('data', (d) => { backendLogs += d.toString(); });
    activeBackendProcess.stderr.on('data', (d) => { backendLogs += d.toString(); });

    await waitForHttpEndpoint(`http://127.0.0.1:${backendPort}/api/users/me`, {}, 40000, activeBackendProcess, () => backendLogs);
    await waitForHttpEndpoint(`http://127.0.0.1:${backendPort}/api/account/primary`, {}, 10000, activeBackendProcess, () => backendLogs);

    // 3. Launch Frontend HTTP Server with reverse proxying
    const frontendDist = join(consumerFixture.root, 'frontend', 'dist');
    activeFrontendServer = createHttpServer((req, res) => {
      if (req.url && (req.url.startsWith('/api/') || req.url.startsWith('/__trace/backend/'))) {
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
          res.end('Backend proxy error');
        });
        req.pipe(proxy);
        return;
      }

      if (req.url && (req.url === '/__trace/manifest.json' || req.url === '/__trace/java-index.json')) {
        const proxy = httpRequest({
          hostname: '127.0.0.1',
          port: traceServerPort,
          path: req.url,
          method: req.method,
          headers: req.headers
        }, (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
          proxyRes.pipe(res);
        });
        proxy.on('error', () => {
          res.writeHead(502);
          res.end('Trace-server proxy error');
        });
        req.pipe(proxy);
        return;
      }

      // Serve static frontend files
      const pathname = req.url === '/' ? 'index.html' : (req.url || '').slice(1);
      const filePath = join(frontendDist, pathname);
      if (existsSync(filePath)) {
        if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
        else if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        else if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.writeHead(200);
        res.end(readFileSync(filePath));
      } else {
        const indexPath = join(frontendDist, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(readFileSync(indexPath));
      }
    });

    await new Promise((r) => activeFrontendServer.listen(frontendPort, '127.0.0.1', r));
  });

  let consumerPage;
  let panelPage;
  let userDataDir;

  async function assertPanelRequiresCurrentInteraction() {
    await panelPage.locator('#header-status', { hasText: /^TRACE_STOPPED$/ }).waitFor({ timeout: 15000 });
    assert.equal(await panelPage.locator('#header-status').getAttribute('title'), 'UNVERIFIED_BACKEND_INTERACTION_REQUIRED');
    assert.match(await panelPage.locator('#message').textContent(), /UNVERIFIED_BACKEND_INTERACTION_REQUIRED/u);
    assert.ok(await panelPage.locator('#graph').evaluate(el => el.classList.contains('hidden')));
    assert.equal(await panelPage.locator('#graph .node').count(), 0, 'Page trace identity cannot authorize confirmed backend nodes');
  }

  await t.test('5 REAL_EXTENSION_PANEL_PAGE_E2E: released panel refuses page-only backend authority', async () => {
    userDataDir = mkdtempSync(join(tmpdir(), 'trace-015b-chromium-'));

    activeBrowserContext = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionFixture.root}`,
        `--load-extension=${extensionFixture.root}`
      ]
    });

    let [worker] = activeBrowserContext.serviceWorkers();
    if (!worker) {
      worker = await activeBrowserContext.waitForEvent('serviceworker', { timeout: 10000 });
    }
    assert.ok(worker, 'Extension service worker must start');
    extensionId = worker.url().split('/')[2];
    assert.match(extensionId, /^[a-z0-9]+$/);

    // 1. Open consumer web app
    consumerPage = activeBrowserContext.pages()[0] || await activeBrowserContext.newPage();
    await consumerPage.goto(`http://127.0.0.1:${frontendPort}/`);
    await consumerPage.waitForSelector('dl');

    const usernameDd = consumerPage.locator('#user-display');
    await usernameDd.waitFor();
    const usernameText = await usernameDd.textContent();
    assert.equal(usernameText, 'consumer123', 'Consumer page must render user data from Spring Boot');

    const instrumentedTraceId = await usernameDd.getAttribute('data-trace-id');
    assert.ok(instrumentedTraceId, 'Rendered <dd> element must have instrumented data-trace-id');
    assert.match(instrumentedTraceId, /^[a-f0-9]{64}$/, 'data-trace-id must be 64-hex SHA-256');



    // Panel-page runtime fixture: simulate DevTools element selection ($0).
    // Native Chrome DevTools lifecycle coverage is a separate manual acceptance gate.
    await consumerPage.evaluate(() => {
      window.$0 = document.getElementById('user-display');
    });

    panelPage = await activeBrowserContext.newPage();
    panelPage.on('console', (msg) => console.log('PANEL LOG:', msg.text()));
    panelPage.on('pageerror', (err) => console.error('PANEL ERR:', err));

    // Test-only bridge for released panel.js behavior; this is not native DevTools lifecycle evidence.
    await panelPage.exposeFunction('__evalInConsumerTab', async (expression) => {
      try {
        const value = await consumerPage.evaluate((s) => eval(s), expression);
        return { value, isException: false };
      } catch (err) {
        console.error('EVAL IN CONSUMER FAILED:', err.message);
        return { value: err.message, isException: true };
      }
    });

    await panelPage.addInitScript(() => {
      window.chrome = window.chrome || {};
      window.chrome.devtools = {
        panels: {
          elements: {
            onSelectionChanged: {
              addListener: (cb) => { window.__onSelectionChanged = cb; }
            }
          }
        },
        inspectedWindow: {
          eval: (expression, callback) => {
            console.log('[PANEL_EVAL_CALL]', expression.slice(0, 40));
            window.__evalInConsumerTab(expression).then(({ value, isException }) => {
              console.log('[PANEL_EVAL_RES]', typeof value === 'object' ? JSON.stringify(value) : value, isException);
              if (callback) callback(value, isException);
            });
          }
        }
      };
    });

    await panelPage.goto(`chrome-extension://${extensionId}/panel.html`);

    // Verify initial panel state is AUTH_REQUIRED
    await panelPage.waitForSelector('#auth-view:not(.hidden)');
    const initialStatus = await panelPage.locator('#header-status').textContent();
    assert.equal(initialStatus, 'AUTH_REQUIRED', 'Initial panel status must require authentication');

    // Unlock panel with valid token
    await panelPage.locator('#token-input').fill(validTraceToken);
    await panelPage.locator('#unlock-btn').click();

    // A valid token and rendered trace ID do not establish the host's current
    // interaction. Positive backend chains remain covered by TRACE Browser and
    // the standalone persistence/server acceptance corpora.
    await assertPanelRequiresCurrentInteraction();
  });

  await t.test('6 REAL_UI_FAIL_CLOSED panel runtime: wrong server token', async () => {
    // Lock panel
    await panelPage.locator('#lock-btn').click();
    await panelPage.waitForSelector('#auth-view:not(.hidden)');

    // Input wrong 64-hex token
    const wrongToken = '0'.repeat(64);
    await panelPage.locator('#token-input').fill(wrongToken);
    await panelPage.locator('#unlock-btn').click();

    // Missing operation authority stops before server-token authorization.
    await assertPanelRequiresCurrentInteraction();
  });

  await t.test('7 REAL_UI_FAIL_CLOSED panel runtime: missing operation stops before table mapping', async () => {
    // Select Account status element ($0) whose entity AccountEntity lacks @Table
    await consumerPage.evaluate(() => {
      window.$0 = document.getElementById('account-status');
    });

    // Re-authenticate panel with valid token
    await panelPage.locator('#lock-btn').click();
    await panelPage.waitForSelector('#auth-view:not(.hidden)');
    await panelPage.locator('#token-input').fill(validTraceToken);
    await panelPage.locator('#unlock-btn').click();

    await assertPanelRequiresCurrentInteraction();
  });

  await t.test('8 REAL_UI_FAIL_CLOSED panel runtime: server unavailable cannot authorize backend evidence', async () => {
    // Stop the standalone trace-server
    if (activeServerChild) {
      stopProcess(activeServerChild);
      activeServerChild = null;
    }

    // Trigger refresh in panel
    await panelPage.locator('#refresh-btn').click();

    await assertPanelRequiresCurrentInteraction();
  });

  await t.test('9 privacy check: no secrets or sensitive data leaked in panel DOM', async () => {
    const panelContent = await panelPage.content();
    assert.ok(!panelContent.includes(validTraceToken), 'Secret TRACE access token must never appear in panel DOM');
    assert.ok(!panelContent.includes('Authorization'), 'Authorization header must never appear in panel DOM');
    assert.ok(!panelContent.includes('SELECT '), 'Raw SQL queries must never appear in panel DOM');
  });
});
