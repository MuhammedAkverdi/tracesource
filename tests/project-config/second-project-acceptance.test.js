import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
    appendFileSync,
    copyFileSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const traceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const configuredPaths = {
    frontend: 'web-client',
    backend: 'customer-service',
    artifacts: 'trace-output'
};
const controlledDirtyFile = 'customer-service/src/main/java/org/example/customer/service/CustomerService.java';

function sha256(value) {
    return createHash('sha256').update(value).digest('hex');
}

function fileSha256(path) {
    return sha256(readFileSync(path));
}

function git(repositoryRoot, args) {
    return execFileSync('git', ['-C', repositoryRoot, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
    }).trimEnd();
}

function writeFixtureFile(repositoryRoot, relativePath, content) {
    const destination = join(repositoryRoot, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content, 'utf8');
}

function copyTraceFile(repositoryRoot, relativePath) {
    const destination = join(repositoryRoot, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(traceRoot, relativePath), destination);
}

function createIndependentProject() {
    const ownershipId = randomUUID();
    const repositoryRoot = mkdtempSync(join(tmpdir(), 'TRACE İkinci Proje '));
    writeFixtureFile(repositoryRoot, '.trace-009f-owner', ownershipId);

    for (const relativePath of [
        'scripts/trace-init.mjs',
        'scripts/validate-project-config.mjs',
        'scripts/trace-project-config.ps1',
        'scripts/generate-trace-artifacts.ps1',
        'scripts/generate-java-index.ps1',
        'scripts/verify-runtime-provenance.mjs',
        'packages/project-config/package.json',
        'packages/project-config/src/index.js',
        'packages/project-config/src/maven-build-graph.js',
        'packages/project-config/src/frontend-workspace.js',
        'packages/project-config/src/project-topology.js',
        'packages/project-config/src/multi-target.js',
        'packages/project-config/src/build-variants.js',
        'packages/project-config/src/enterprise-provenance.js',
        'packages/project-config/src/enterprise-pilot-acceptance.js',
        'packages/project-config/src/enterprise-pilot-evaluation.js',
        'packages/evidence-model/package.json',
        'packages/evidence-model/src/index.js',
        'packages/evidence-model/src/language-neutral-ir.js',
        'packages/evidence-model/src/provenance.js',
        'packages/frontend-instrumenter/package.json',
        'packages/frontend-instrumenter/src/index.js',
        'packages/frontend-instrumenter/src/vite-plugin.js',
        'services/java-indexer/pom.xml'
    ]) {
        copyTraceFile(repositoryRoot, relativePath);
    }

    cpSync(
        join(traceRoot, 'services', 'java-indexer', 'src', 'main'),
        join(repositoryRoot, 'services', 'java-indexer', 'src', 'main'),
        { recursive: true }
    );

    writeFixtureFile(repositoryRoot, '.gitignore', `**/node_modules/
web-client/dist/
customer-service/build/
services/java-indexer/target/
trace-output/
`);

    writeFixtureFile(repositoryRoot, 'pom.xml', `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>dev.trace</groupId>
  <artifactId>trace-parent</artifactId>
  <version>1.0.0</version>
  <packaging>pom</packaging>
  <properties>
    <maven.compiler.source>21</maven.compiler.source>
    <maven.compiler.target>21</maven.compiler.target>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <modules>
    <module>services/java-indexer</module>
  </modules>
</project>
`);

    writeFixtureFile(repositoryRoot, 'web-client/package.json', `{
  "name": "trace-second-customer-web",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": { "build": "vite build" },
  "dependencies": {
    "react": "^19.1.0",
    "react-dom": "^19.1.0"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "^4.5.2",
    "typescript": "^5.8.3",
    "vite": "^6.3.5"
  }
}
`);

    writeFixtureFile(repositoryRoot, 'web-client/tsconfig.json', `{
  "compilerOptions": {
    "target": "ES2020",
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true
  },
  "include": ["src"]
}
`);

    writeFixtureFile(repositoryRoot, 'web-client/vite.config.js', `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { traceInstrumenterPlugin } from '../packages/frontend-instrumenter/src/vite-plugin.js';

export default defineConfig({
  plugins: [
    traceInstrumenterPlugin({ projectRoot: resolve(__dirname, '..') }),
    react()
  ]
});
`);

    writeFixtureFile(
        repositoryRoot,
        'web-client/index.html',
        '<div id="root"></div><script type="module" src="/src/main.tsx"></script>\n'
    );

    writeFixtureFile(repositoryRoot, 'web-client/src/customer-api.ts', `export interface CustomerSummary {
  displayName: string;
}

export async function loadCustomer(): Promise<CustomerSummary> {
  const response = await fetch('/api/customers/42', {
    method: 'GET'
  });
  return response.json();
}
`);

    writeFixtureFile(repositoryRoot, 'web-client/src/CustomerCard.tsx', `import type { CustomerSummary } from './customer-api';

export function CustomerCard({ customer }: { customer: CustomerSummary }) {
  return (
    <article>
      <h2>{customer.displayName}</h2>
    </article>
  );
}
`);

    writeFixtureFile(repositoryRoot, 'web-client/src/main.tsx', `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CustomerCard } from './CustomerCard';
import { loadCustomer } from './customer-api';

async function start() {
  const customer = await loadCustomer();
  createRoot(document.getElementById('root')!).render(
    <React.StrictMode><CustomerCard customer={customer} /></React.StrictMode>
  );
}

void start();
`);

    writeFixtureFile(repositoryRoot, 'customer-service/pom.xml', `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.customer</groupId>
  <artifactId>customer-service</artifactId>
  <version>1.0.0</version>
  <properties>
    <maven.compiler.release>21</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencies>
    <dependency>
      <groupId>org.springframework</groupId>
      <artifactId>spring-web</artifactId>
      <version>6.1.1</version>
    </dependency>
    <dependency>
      <groupId>org.springframework</groupId>
      <artifactId>spring-context</artifactId>
      <version>6.1.1</version>
    </dependency>
  </dependencies>
</project>
`);

    writeFixtureFile(
        repositoryRoot,
        'customer-service/src/main/java/org/example/customer/model/CustomerView.java',
        `package org.example.customer.model;

public record CustomerView(String displayName) {}
`
    );

    writeFixtureFile(
        repositoryRoot,
        'customer-service/src/main/java/org/example/customer/service/CustomerService.java',
        `package org.example.customer.service;

import org.example.customer.model.CustomerView;
import org.springframework.stereotype.Service;

@Service
public class CustomerService {
    public CustomerView findCustomer(String id) {
        return new CustomerView("Fixture customer " + id);
    }
}
`
    );

    writeFixtureFile(
        repositoryRoot,
        'customer-service/src/main/java/org/example/customer/api/CustomerController.java',
        `package org.example.customer.api;

import org.example.customer.model.CustomerView;
import org.example.customer.service.CustomerService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/customers")
public class CustomerController {
    private final CustomerService customerService;

    public CustomerController(CustomerService customerService) {
        this.customerService = customerService;
    }

    @GetMapping("/{id}")
    public CustomerView getCustomer(@PathVariable String id) {
        return customerService.findCustomer(id);
    }
}
`
    );

    const frontendDependencies = join(traceRoot, 'apps', 'demo-frontend', 'node_modules');
    const instrumenterDependencies = join(traceRoot, 'packages', 'frontend-instrumenter', 'node_modules');
    assert.ok(existsSync(frontendDependencies), 'TRACE frontend dependencies must already be installed');
    assert.ok(existsSync(instrumenterDependencies), 'TRACE instrumenter dependencies must already be installed');
    symlinkSync(frontendDependencies, join(repositoryRoot, 'web-client', 'node_modules'), 'junction');
    symlinkSync(
        instrumenterDependencies,
        join(repositoryRoot, 'packages', 'frontend-instrumenter', 'node_modules'),
        'junction'
    );

    git(repositoryRoot, ['init']);
    git(repositoryRoot, ['config', 'user.name', 'TRACE 009F Acceptance']);
    git(repositoryRoot, ['config', 'user.email', 'trace-009f@example.invalid']);
    git(repositoryRoot, ['add', '.']);
    git(repositoryRoot, ['commit', '-m', 'Create independent customer project']);

    return { ownershipId, repositoryRoot };
}

function removeOwnedProject(fixture) {
    if (!fixture || !existsSync(fixture.repositoryRoot)) return;
    const canonicalTemp = realpathSync(tmpdir());
    const canonicalRoot = realpathSync(fixture.repositoryRoot);
    if (
        dirname(canonicalRoot).toLocaleLowerCase('en-US') !== canonicalTemp.toLocaleLowerCase('en-US')
        || !basename(canonicalRoot).startsWith('TRACE İkinci Proje ')
        || readFileSync(join(canonicalRoot, '.trace-009f-owner'), 'utf8') !== fixture.ownershipId
    ) {
        throw new Error('Refusing to remove an unowned TRACE-009F fixture.');
    }

    for (const junction of [
        join(canonicalRoot, 'web-client', 'node_modules'),
        join(canonicalRoot, 'packages', 'frontend-instrumenter', 'node_modules')
    ]) {
        if (existsSync(junction) && lstatSync(junction).isSymbolicLink()) unlinkSync(junction);
    }
    rmSync(canonicalRoot, { recursive: true, force: true });
}

function runInit(repositoryRoot) {
    return spawnSync(
        process.execPath,
        [
            join(repositoryRoot, 'scripts', 'trace-init.mjs'),
            '--frontend-root', configuredPaths.frontend,
            '--frontend-strategy', 'vite',
            '--backend-root', configuredPaths.backend,
            '--backend-strategy', 'maven',
            '--artifacts-output-dir', configuredPaths.artifacts
        ],
        { cwd: traceRoot, encoding: 'utf8' }
    );
}

function runValidation(repositoryRoot) {
    return spawnSync(
        process.execPath,
        [join(repositoryRoot, 'scripts', 'validate-project-config.mjs'), '--json-base64'],
        { cwd: traceRoot, encoding: 'utf8' }
    );
}

function decodeValidation(result) {
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return JSON.parse(Buffer.from(result.stdout.trim(), 'base64').toString('utf8'));
}

function runGeneration(repositoryRoot) {
    return spawnSync(
        'powershell',
        [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(repositoryRoot, 'scripts', 'generate-trace-artifacts.ps1')
        ],
        { cwd: traceRoot, encoding: 'utf8', timeout: 180_000 }
    );
}

function readArtifacts(repositoryRoot) {
    const output = join(repositoryRoot, configuredPaths.artifacts);
    return {
        output,
        manifest: JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8')),
        javaIndex: JSON.parse(readFileSync(join(output, 'java-index.json'), 'utf8'))
    };
}

function stableEvidence(artifacts) {
    return {
        manifestCommit: artifacts.manifest.git.commitHash,
        javaCommit: artifacts.javaIndex.git.commitHash,
        mappings: sha256(JSON.stringify(artifacts.manifest.mappings)),
        edges: sha256(JSON.stringify(artifacts.manifest.edges)),
        records: sha256(JSON.stringify(artifacts.javaIndex.records))
    };
}

function findSecurityViolations(artifacts) {
    const violations = [];
    const forbiddenKey = /authorization|cookie|credential|password|secret|token|requestbody|responsebody/iu;
    const forbiddenValue = /authorization|cookie|credential|password|secret|x-trace-token/iu;
    const allowedHashKeys = new Set([
        'traceId', 'fileSha256', 'id', 'methodId', 'callsiteId',
        'buildId', 'manifestSha256', 'javaIndexSha256'
    ]);

    function walk(value, path = []) {
        if (Array.isArray(value)) {
            value.forEach((entry, index) => walk(entry, [...path, String(index)]));
            return;
        }
        if (value && typeof value === 'object') {
            for (const [key, entry] of Object.entries(value)) {
                if (forbiddenKey.test(key)) violations.push(`key:${[...path, key].join('.')}`);
                walk(entry, [...path, key]);
            }
            return;
        }
        if (typeof value === 'string') {
            if (forbiddenValue.test(value)) violations.push(`value:${path.join('.')}`);
            if (/^[a-f0-9]{64}$/u.test(value) && !allowedHashKeys.has(path.at(-1))) {
                violations.push(`unexpected-secret-shaped-value:${path.join('.')}`);
            }
        }
    }

    walk(artifacts.manifest, ['manifest']);
    walk(artifacts.javaIndex, ['javaIndex']);
    return violations;
}

test('TRACE-009F independent second-project acceptance', { timeout: 300_000 }, async (t) => {
    const traceHeadBefore = git(traceRoot, ['rev-parse', 'HEAD']);
    const traceStatusBefore = git(traceRoot, ['status', '--porcelain', '--untracked-files=all']);
    const traceConfigHashBefore = fileSha256(join(traceRoot, 'trace.config.json'));
    let fixture = createIndependentProject();
    t.after(() => removeOwnedProject(fixture));

    const repositoryRoot = fixture.repositoryRoot;
    const baselineHead = git(repositoryRoot, ['rev-parse', 'HEAD']);

    await t.test('1 second project lives outside the TRACE repository', () => {
        const rel = relative(realpathSync(traceRoot), realpathSync(repositoryRoot));
        assert.ok(rel.startsWith(`..${sep}`) || rel === '..');
    });

    await t.test('2 second project uses a different frontend root', () => {
        assert.equal(configuredPaths.frontend, 'web-client');
        assert.notEqual(configuredPaths.frontend, 'apps/demo-frontend');
    });

    await t.test('3 second project uses a different backend root', () => {
        assert.equal(configuredPaths.backend, 'customer-service');
        assert.notEqual(configuredPaths.backend, 'apps/demo-backend');
    });

    await t.test('4 second project uses a different artifact output root', () => {
        assert.equal(configuredPaths.artifacts, 'trace-output');
        assert.notEqual(configuredPaths.artifacts, 'deploy/artifacts');
    });

    await t.test('5 independent repository path contains spaces', () => {
        assert.ok(realpathSync(repositoryRoot).includes(' '));
    });

    await t.test('6 independent repository path contains Turkish İ', () => {
        assert.ok(realpathSync(repositoryRoot).includes('İ'));
    });

    await t.test('7 independent clean Git identity is established', () => {
        assert.match(baselineHead, /^[a-f0-9]{40}$/u);
        assert.equal(git(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']), '');
        assert.notEqual(baselineHead, traceHeadBefore);
    });

    const init = runInit(repositoryRoot);
    await t.test('8 real TRACE-009E explicit init succeeds', () => {
        assert.equal(init.status, 0, `${init.stdout}\n${init.stderr}`);
        assert.match(init.stdout, /TRACE project configuration created and validated/u);
    });

    const config = JSON.parse(readFileSync(join(repositoryRoot, 'trace.config.json'), 'utf8'));
    await t.test('9 generated config contains the exact explicit values', () => {
        assert.deepEqual(config, {
            version: '1.0.0',
            frontend: { root: 'web-client', strategy: 'vite' },
            backend: { root: 'customer-service', strategy: 'maven' },
            artifacts: { outputDir: 'trace-output' }
        });
        assert.doesNotMatch(JSON.stringify(config), /apps\/demo-|deploy\/artifacts/u);
    });

    await t.test('10 init produces the expected dirty Git state', () => {
        assert.equal(
            git(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']),
            '?? trace.config.json'
        );
    });

    git(repositoryRoot, ['add', 'trace.config.json']);
    git(repositoryRoot, ['commit', '-m', 'Add explicit TRACE configuration']);
    const consumerHead = git(repositoryRoot, ['rev-parse', 'HEAD']);
    const canonical = decodeValidation(runValidation(repositoryRoot));

    await t.test('11 committing config restores exact clean canonical identity', () => {
        assert.equal(git(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']), '');
        assert.equal(canonical.git.isClean, true);
        assert.equal(canonical.git.commitHash, consumerHead);
        assert.equal(canonical.repositoryRoot, resolve(repositoryRoot));
    });

    const firstGeneration = runGeneration(repositoryRoot);
    await t.test('12 real TRACE-009D generic generation succeeds', () => {
        assert.equal(firstGeneration.status, 0, `${firstGeneration.stdout}\n${firstGeneration.stderr}`);
        assert.match(firstGeneration.stdout, /TRACE artifacts generated and verified successfully/u);
    });

    const first = readArtifacts(repositoryRoot);
    await t.test('13 manifest exists with no stale staging directory', () => {
        assert.ok(existsSync(join(first.output, 'manifest.json')));
        assert.equal(readdirSync(first.output).some((name) => name.startsWith('.trace-generation-')), false);
    });

    await t.test('14 Java index exists and the final pair is complete', () => {
        assert.ok(existsSync(join(first.output, 'java-index.json')));
        assert.deepEqual(readdirSync(first.output).sort(), ['java-index.json', 'manifest.json']);
    });

    await t.test('15 manifest HEAD equals the independent consumer HEAD', () => {
        assert.equal(first.manifest.git.commitHash, consumerHead);
    });

    await t.test('16 Java index HEAD equals the independent consumer HEAD', () => {
        assert.equal(first.javaIndex.git.commitHash, consumerHead);
    });

    await t.test('17 both artifacts report clean evidence', () => {
        assert.equal(first.manifest.git.isClean, true);
        assert.equal(first.javaIndex.git.isClean, true);
    });

    await t.test('18 manifest evidence level is CONFIRMED', () => {
        assert.equal(first.manifest.git.evidenceLevel, 'CONFIRMED');
    });

    await t.test('19 unique CustomerCard UI mapping and expression evidence exist', () => {
        assert.ok(first.manifest.mappings.some((mapping) => (
            mapping.file === 'web-client/src/CustomerCard.tsx'
            && mapping.tag === 'h2'
        )));
        assert.ok(first.manifest.edges.some((edge) => (
            edge.type === 'JSX_TO_EXPRESSION'
            && edge.to?.name === 'customer.displayName'
        )));
    });

    await t.test('20 expected supported direct-fetch HTTP edge exists', () => {
        assert.ok(first.manifest.edges.some((edge) => (
            edge.type === 'HTTP_CALL_TARGETS_ENDPOINT'
            && edge.to?.name === 'GET /api/customers/42'
            && edge.evidence?.level === 'CONFIRMED'
            && edge.evidence?.file === 'web-client/src/customer-api.ts'
        )));
    });

    const controller = first.javaIndex.records.find((record) => (
        record.canonicalIdentity === 'org.example.customer.api.CustomerController#getCustomer(java.lang.String)'
    ));
    const service = first.javaIndex.records.find((record) => (
        record.canonicalIdentity === 'org.example.customer.service.CustomerService#findCustomer(java.lang.String)'
    ));

    await t.test('21 second-project controller exists in Java evidence', () => {
        assert.equal(
            controller?.relativeFile,
            'customer-service/src/main/java/org/example/customer/api/CustomerController.java'
        );
    });

    await t.test('22 second-project service exists in Java evidence', () => {
        assert.equal(
            service?.relativeFile,
            'customer-service/src/main/java/org/example/customer/service/CustomerService.java'
        );
    });

    await t.test('23 controller to service callsite is deterministically represented', () => {
        assert.ok(controller?.callsites.some((callsite) => (
            callsite.targetCanonicalIdentity === service?.canonicalIdentity
            && /^[a-f0-9]{64}$/u.test(callsite.callsiteId)
        )));
    });

    await t.test('24 manifest has no demo frontend contamination', () => {
        assert.doesNotMatch(JSON.stringify(first.manifest), /UserProfile|\/api\/users|apps\/demo-frontend/u);
    });

    await t.test('25 Java index has no demo backend contamination', () => {
        assert.doesNotMatch(JSON.stringify(first.javaIndex), /UserController|UserService|dev\.trace\.demo|apps\/demo-backend/u);
    });

    const firstStable = stableEvidence(first);
    const secondGeneration = runGeneration(repositoryRoot);
    const second = readArtifacts(repositoryRoot);

    await t.test('26 second generation preserves deterministic evidence subsets', () => {
        assert.equal(secondGeneration.status, 0, `${secondGeneration.stdout}\n${secondGeneration.stderr}`);
        assert.deepEqual(stableEvidence(second), firstStable);
        assert.deepEqual(readdirSync(second.output).sort(), ['java-index.json', 'manifest.json']);
    });

    appendFileSync(
        join(repositoryRoot, controlledDirtyFile),
        '\n// Controlled TRACE-009F dirty-worktree acceptance modification.\n',
        'utf8'
    );
    const dirtyStatus = git(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']);
    const dirtyGeneration = runGeneration(repositoryRoot);

    await t.test('27 dirty consumer repository fails closed', () => {
        assert.equal(dirtyStatus, ` M ${controlledDirtyFile}`);
        assert.notEqual(dirtyGeneration.status, 0);
        assert.match(dirtyGeneration.stderr, /ERR_TRACE_REPOSITORY_DIRTY/u);
    });

    await t.test('28 failed dirty generation leaves no misleading final pair', () => {
        assert.equal(existsSync(join(second.output, 'manifest.json')), false);
        assert.equal(existsSync(join(second.output, 'java-index.json')), false);
        assert.equal(readdirSync(second.output).some((name) => name.startsWith('.trace-generation-')), false);
    });

    assert.equal(git(repositoryRoot, ['diff', '--name-only']), controlledDirtyFile);
    git(repositoryRoot, ['restore', '--', controlledDirtyFile]);

    await t.test('29 targeted restore returns the consumer repository clean', () => {
        assert.equal(git(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']), '');
        assert.equal(git(repositoryRoot, ['rev-parse', 'HEAD']), consumerHead);
    });

    await t.test('30 original TRACE config SHA-256 remains unchanged', () => {
        assert.equal(fileSha256(join(traceRoot, 'trace.config.json')), traceConfigHashBefore);
    });

    await t.test('31 acceptance execution does not modify the original TRACE repository', () => {
        assert.equal(git(traceRoot, ['rev-parse', 'HEAD']), traceHeadBefore);
        assert.equal(
            git(traceRoot, ['status', '--porcelain', '--untracked-files=all']),
            traceStatusBefore
        );
    });

    await t.test('32 TRACE tooling and consumer Git identities remain distinct', () => {
        assert.notEqual(consumerHead, traceHeadBefore);
        assert.equal(first.manifest.git.commitHash, consumerHead);
        assert.notEqual(first.manifest.git.commitHash, traceHeadBefore);
    });

    await t.test('33 generated evidence contains no token or secret field/value', () => {
        assert.deepEqual(findSecurityViolations(first), []);
        assert.deepEqual(findSecurityViolations(second), []);
    });

    const removedPath = repositoryRoot;
    removeOwnedProject(fixture);
    fixture = null;

    await t.test('34 owned fixture is removed and no persistent service/container was launched', () => {
        assert.equal(existsSync(removedPath), false);
        assert.equal(firstGeneration.signal, null);
        assert.equal(secondGeneration.signal, null);
        assert.equal(dirtyGeneration.signal, null);
    });
});
