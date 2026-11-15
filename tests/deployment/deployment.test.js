import test from 'node:test';
import assert from 'node:assert';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { loadConfig } from '../../packages/project-config/src/index.js';

const execOpts = { stdio: 'inherit', cwd: process.cwd() };

function gitHead() {
    return execSync('git rev-parse HEAD', { encoding: 'utf8', cwd: process.cwd() }).trim();
}

function gitStatus() {
    return execSync('git status --porcelain', { encoding: 'utf8', cwd: process.cwd() }).trim();
}

function run(cmd, env, cwd = process.cwd()) {
    console.log(`Running: ${cmd}`);
    return execSync(cmd, { encoding: 'utf8', ...execOpts, cwd, env: { ...process.env, ...env } });
}
function runOutput(cmd, env) {
    return execSync(cmd, { encoding: 'utf8', cwd: process.cwd(), env: { ...process.env, ...env } });
}

function hasDocker() {
    try {
        execSync('docker info', { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

test('On-prem deployment lifecycle', async (t) => {
    const head = gitHead();
    const traceConfig = loadConfig(process.cwd());
    const artifactDir = traceConfig.artifacts.outputDir;
    const deploymentEnv = { TRACE_ARTIFACTS_DIR: artifactDir };
    assert.ok(!gitStatus(), 'Repository must be clean before deployment artifact generation');
    assert.match(head, /^[a-f0-9]{40}$/);

    // 2. Create external secret
    const token = runOutput('node scripts/generate-trace-token.js').trim();
    writeFileSync('deploy/.env', `TRACE_ACCESS_TOKEN=${token}\nTRACE_ALLOWED_ORIGINS=http://localhost:8080,http://127.0.0.1:8080\n`);

    // 1. Build required artifacts
    run('powershell ./scripts/generate-trace-artifacts.ps1');

    const frontendManifestPath = `${artifactDir}/manifest.json`;
    assert.ok(existsSync(frontendManifestPath), 'Frontend manifest must be generated in configured artifacts output');

    const manifest = JSON.parse(readFileSync(frontendManifestPath, 'utf8'));
    assert.strictEqual(manifest.git.commitHash, head, 'Manifest commitHash must match exact repo HEAD');
    assert.strictEqual(manifest.git.isClean, true, 'Manifest must declare a clean repository');

    const javaIndexOutput = `${artifactDir}/java-index.json`;

    assert.ok(existsSync(javaIndexOutput), 'Java index must be generated to configured artifacts output');
    const javaIndex = JSON.parse(readFileSync(javaIndexOutput, 'utf8'));
    assert.strictEqual(javaIndex.git.commitHash, head, 'Java index commitHash must match exact repo HEAD');
    assert.strictEqual(javaIndex.git.isClean, true, 'Java index must declare a clean repository');
    assert.strictEqual(manifest.git.commitHash, javaIndex.git.commitHash, 'Frontend and Java artifacts must share the same commit');
    assert.ok(!String(readFileSync(javaIndexOutput, 'utf8')).includes('package org.springframework.boot does not exist'), 'Java index generation must not emit compiler diagnostics');
    assert.ok(!gitStatus(), 'Artifact generation must not dirty the repository');
    
    if (!hasDocker()) {
        console.log('BLOCKED - DOCKER UNAVAILABLE');
        return;
    }

    try {
        // 3. Preflight check
        run('powershell ./scripts/trace-preflight.ps1', deploymentEnv);

        // 4. Docker Compose build & up
        run('docker compose -f deploy/docker-compose.yml build', deploymentEnv);
        run('docker compose -f deploy/docker-compose.yml up -d', deploymentEnv);
        
        // Wait for health
        let healthy = false;
        for (let i = 0; i < 10; i++) {
            try {
                const res = await fetch('http://localhost:8081/health');
                if (res.ok) {
                    healthy = true;
                    break;
                }
            } catch (e) {}
            await new Promise(r => setTimeout(r, 1000));
        }
        assert.ok(healthy, 'Service should become healthy');
        
        // Validate
        run('powershell ./scripts/trace-validate-deployment.ps1');

        // Docker inspect validation
        const containerId = runOutput('docker compose -f deploy/docker-compose.yml ps -q trace-server', deploymentEnv).trim();
        const inspectRaw = runOutput(`docker inspect ${containerId}`);
        const inspect = JSON.parse(inspectRaw)[0];

        assert.strictEqual(inspect.HostConfig.Privileged, false, 'Must not be privileged');
        assert.strictEqual(inspect.HostConfig.ReadonlyRootfs, true, 'Must have read-only rootfs');
        assert.ok(inspect.HostConfig.CapDrop && inspect.HostConfig.CapDrop.includes('ALL'), 'Must drop capabilities');
        assert.ok(inspect.HostConfig.NetworkMode !== 'host', 'Must not use host network');
        
        const binds = inspect.HostConfig.Binds || [];
        assert.ok(!binds.some(b => b.includes('/var/run/docker.sock')), 'Must not mount docker socket');
        const artifactMount = binds.find(b => b.includes('/opt/trace/artifacts'));
        assert.ok(artifactMount && artifactMount.endsWith(':ro'), 'Artifacts must be mounted read-only');

        assert.ok(inspect.Config.User === '1000:1000', 'Must run as non-root');
        
        // Restart works
        run('docker compose -f deploy/docker-compose.yml restart', deploymentEnv);
        await new Promise(r => setTimeout(r, 2000));
        const restartHealth = await fetch('http://localhost:8081/health');
        assert.ok(restartHealth.ok, 'Service must be healthy after restart');

        // Secret absent from logs
        const logs = runOutput('docker compose -f deploy/docker-compose.yml logs trace-server', deploymentEnv);
        assert.ok(!logs.includes(token), 'Secret must not be in logs');
        
    } finally {
        run('docker compose -f deploy/docker-compose.yml down', deploymentEnv);
    }
});
