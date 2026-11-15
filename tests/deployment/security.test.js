import test from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync, existsSync, readFileSync, rmSync } from 'node:fs';

const TEST_DIR = 'tests/deployment/tmp';
const TOKEN = 'a'.repeat(64);
const originalArtifacts = {
    manifest: readFileSync(`${TEST_DIR}/manifest.json`),
    javaIndex: readFileSync(`${TEST_DIR}/java-index.json`)
};

function setupArtifacts(manifestOverride = {}, javaIndexOverride = {}) {
    if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
    
    const manifest = {
        git: { commitHash: 'b'.repeat(40), isClean: true, ...manifestOverride.git },
        mappings: [],
        edges: [],
        ...manifestOverride
    };
    
    const javaIndex = {
        git: { commitHash: 'b'.repeat(40), isClean: true, ...javaIndexOverride.git },
        records: [],
        ...javaIndexOverride
    };
    
    const javaIndexText = JSON.stringify(javaIndex);
    manifest.buildId ??= 'c'.repeat(64);
    manifest.provenance ??= {
        version: 1,
        javaIndexSha256: createHash('sha256').update(javaIndexText, 'utf8').digest('hex')
    };

    writeFileSync(`${TEST_DIR}/manifest.json`, JSON.stringify(manifest));
    writeFileSync(`${TEST_DIR}/java-index.json`, javaIndexText);
}

function startServer(env = {}) {
    return new Promise((resolve, reject) => {
        const proc = spawn('node', ['apps/trace-server/src/index.js'], {
            env: { 
                ...process.env, 
                TRACE_MANIFEST_PATH: `${TEST_DIR}/manifest.json`,
                TRACE_JAVA_INDEX_PATH: `${TEST_DIR}/java-index.json`,
                TRACE_BIND_HOST: '127.0.0.1',
                TRACE_PORT: '8082',
                ...env 
            }
        });
        
        let out = '';
        proc.stdout.on('data', d => { out += d.toString(); if (out.includes('listening')) resolve(proc); });
        proc.stderr.on('data', d => out += d.toString());
        
        proc.on('close', code => {
            if (code !== 0) reject(new Error(`Server exited with ${code}: ${out}`));
        });
    });
}

function stopServer(proc) {
    if (proc) {
        proc.kill('SIGKILL');
    }
}

test('Security Checks without Docker', async (t) => {
    t.after(() => {
        mkdirSync(TEST_DIR, { recursive: true });
        writeFileSync(`${TEST_DIR}/manifest.json`, originalArtifacts.manifest);
        writeFileSync(`${TEST_DIR}/java-index.json`, originalArtifacts.javaIndex);
    });
    // Cleanup first
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true, force: true });

    await t.test('TRACE default disabled', async () => {
        setupArtifacts();
        const srv = await startServer({ TRACE_ENABLED: undefined }); // Not true
        try {
            const res = await fetch('http://localhost:8082/__trace/manifest.json');
            assert.strictEqual(res.status, 404);
            const body = await res.json();
            assert.strictEqual(body.error, 'TRACE is disabled');
        } finally {
            stopServer(srv);
        }
    });

    await t.test('Missing token fails', async () => {
        setupArtifacts();
        const srv = await startServer({ TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: TOKEN, TRACE_ALLOWED_ORIGINS: 'http://localhost:8080' });
        try {
            const res = await fetch('http://localhost:8082/__trace/manifest.json');
            assert.strictEqual(res.status, 401);
        } finally {
            stopServer(srv);
        }
    });

    await t.test('Wrong token denied', async () => {
        setupArtifacts();
        const srv = await startServer({ TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: TOKEN, TRACE_ALLOWED_ORIGINS: 'http://localhost:8080' });
        try {
            const res = await fetch('http://localhost:8082/__trace/manifest.json', { headers: { 'X-Trace-Token': 'c'.repeat(64) } });
            assert.strictEqual(res.status, 401);
        } finally {
            stopServer(srv);
        }
    });

    await t.test('Correct token accepted', async () => {
        setupArtifacts();
        const srv = await startServer({ TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: TOKEN, TRACE_ALLOWED_ORIGINS: 'http://localhost:8080' });
        try {
            const res = await fetch('http://localhost:8082/__trace/manifest.json', { headers: { 'X-Trace-Token': TOKEN } });
            assert.strictEqual(res.status, 200);
            const headers = Object.fromEntries(res.headers.entries());
            assert.strictEqual(headers['cache-control'], 'no-store');
            assert.strictEqual(headers['x-content-type-options'], 'nosniff');
            assert.ok(!headers['access-control-allow-origin'], 'No arbitrary CORS reflection');
        } finally {
            stopServer(srv);
        }
    });

    await t.test('GET only, POST denied', async () => {
        setupArtifacts();
        const srv = await startServer({ TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: TOKEN, TRACE_ALLOWED_ORIGINS: 'http://localhost:8080' });
        try {
            const res = await fetch('http://localhost:8082/__trace/manifest.json', { method: 'POST', headers: { 'X-Trace-Token': TOKEN } });
            assert.strictEqual(res.status, 405);
        } finally {
            stopServer(srv);
        }
    });

    await t.test('Cross-commit mismatch rejected', async () => {
        setupArtifacts({ git: { commitHash: 'b'.repeat(40), isClean: true } }, { git: { commitHash: 'c'.repeat(40), isClean: true } });
        let err;
        try {
            await startServer({ TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: TOKEN, TRACE_ALLOWED_ORIGINS: 'http://localhost:8080' });
        } catch (e) {
            err = e;
        }
        if (!err.message.includes('Cross-commit mismatch')) throw new Error(err.message);
    });

    await t.test('Dirty artifact rejected', async () => {
        setupArtifacts({ git: { isClean: false } });
        let err;
        try {
            await startServer({ TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: TOKEN, TRACE_ALLOWED_ORIGINS: 'http://localhost:8080' });
        } catch (e) {
            err = e;
        }
        assert.ok(err.message.includes('Manifest git identity invalid or dirty'));
    });
});


