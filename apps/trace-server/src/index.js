const http = require('http');
const fs = require('fs');
const crypto = require('crypto');

const config = {
    enabled: process.env.TRACE_ENABLED === 'true',
    token: process.env.TRACE_ACCESS_TOKEN,
    manifestPath: process.env.TRACE_MANIFEST_PATH || '/opt/trace/artifacts/manifest.json',
    javaIndexPath: process.env.TRACE_JAVA_INDEX_PATH || '/opt/trace/artifacts/java-index.json',
    allowedOrigins: (process.env.TRACE_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
    bindHost: process.env.TRACE_BIND_HOST || '127.0.0.1',
    port: parseInt(process.env.TRACE_PORT || '8081', 10),
    traceVersion: process.env.TRACE_VERSION || '1.0.0',
    maxArtifactSize: 5 * 1024 * 1024 // 5 MiB to align with extension limits
};

let manifestData = null;
let javaIndexData = null;
let expectedTokenBuffer = null;

// Startup Validation
if (config.enabled) {
    if (!config.token || !/^[a-f0-9]{64}$/.test(config.token)) {
        console.error('FATAL: TRACE_ACCESS_TOKEN must be exactly 64 lowercase hex characters.');
        process.exit(1);
    }
    expectedTokenBuffer = Buffer.from(config.token, 'utf8');

    if (config.allowedOrigins.length === 0) {
        console.error('FATAL: TRACE_ALLOWED_ORIGINS must be configured when TRACE is enabled.');
        process.exit(1);
    }
    for (const origin of config.allowedOrigins) {
        try {
            const u = new URL(origin);
            if (u.origin !== origin || origin.includes('*') || (u.protocol !== 'http:' && u.protocol !== 'https:')) throw new Error('Invalid origin format');
        } catch (e) {
            console.error(`FATAL: Invalid origin in TRACE_ALLOWED_ORIGINS: ${origin}`);
            process.exit(1);
        }
    }
    
    try {
        const manifestStat = fs.statSync(config.manifestPath);
        const javaIndexStat = fs.statSync(config.javaIndexPath);
        
        if (manifestStat.size > config.maxArtifactSize || javaIndexStat.size > config.maxArtifactSize) {
            console.error('FATAL: Artifact exceeds size limit.');
            process.exit(1);
        }
        
        manifestData = fs.readFileSync(config.manifestPath);
        javaIndexData = fs.readFileSync(config.javaIndexPath);
        
        const manifest = JSON.parse(manifestData.toString('utf8'));
        const javaIndex = JSON.parse(javaIndexData.toString('utf8'));
        
        if (!manifest.git || !manifest.git.commitHash || !/^[a-f0-9]{40}$/.test(manifest.git.commitHash) || manifest.git.isClean !== true) {
            console.error('FATAL: Manifest git identity invalid or dirty.');
            process.exit(1);
        }
        if (!Array.isArray(manifest.mappings) || !Array.isArray(manifest.edges)) {
            console.error('FATAL: Manifest missing arrays.');
            process.exit(1);
        }
        if (!/^[a-f0-9]{64}$/.test(manifest.buildId || '')
            || manifest.provenance?.version !== 1
            || !/^[a-f0-9]{64}$/.test(manifest.provenance.javaIndexSha256 || '')) {
            console.error('FATAL: Manifest provenance invalid.');
            process.exit(1);
        }
        
        if (!javaIndex.git || !javaIndex.git.commitHash || !/^[a-f0-9]{40}$/.test(javaIndex.git.commitHash) || javaIndex.git.isClean !== true) {
            console.error('FATAL: Java Index git identity invalid or dirty.');
            process.exit(1);
        }
        if (!Array.isArray(javaIndex.records)) {
            console.error('FATAL: Java Index missing records array.');
            process.exit(1);
        }
        
        if (manifest.git.commitHash !== javaIndex.git.commitHash) {
            console.error(`FATAL: Cross-commit mismatch! Manifest: ${manifest.git.commitHash}, JavaIndex: ${javaIndex.git.commitHash}`);
            process.exit(1);
        }
        if (manifest.provenance.javaIndexSha256 !== crypto.createHash('sha256').update(javaIndexData).digest('hex')) {
            console.error('FATAL: Java Index integrity mismatch.');
            process.exit(1);
        }
    } catch (e) {
        console.error('FATAL: Failed to validate trace artifacts:', e.message);
        process.exit(1);
    }
}

const server = http.createServer((req, res) => {
    // No arbitrary CORS reflection.
    // The extension service worker has explicit host_permissions and fetches this directly.
    const defaultHeaders = {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
    };
    
    if (req.method !== 'GET') {
        res.writeHead(405, defaultHeaders);
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;

    if (pathname === '/health' || pathname === '/healthz') {
        res.writeHead(200, defaultHeaders);
        res.end(JSON.stringify({ status: 'ok', traceVersion: config.traceVersion }));
        return;
    }

    if (pathname === '/ready') {
        if (config.enabled && manifestData && javaIndexData) {
            res.writeHead(200, defaultHeaders);
            res.end(JSON.stringify({ status: 'ready', traceEnabled: true }));
        } else if (!config.enabled) {
            res.writeHead(200, defaultHeaders);
            res.end(JSON.stringify({ status: 'ready', traceEnabled: false }));
        } else {
            res.writeHead(503, defaultHeaders);
            res.end(JSON.stringify({ status: 'unready', traceEnabled: true }));
        }
        return;
    }

    if (!config.enabled) {
        res.writeHead(404, defaultHeaders);
        res.end(JSON.stringify({ error: 'TRACE is disabled' }));
        return;
    }

    if (pathname === '/__trace/manifest.json' || pathname === '/__trace/java-index.json') {
        const token = req.headers['x-trace-token'];
        
        // Canonical format check before checking length or crypto operations
        if (!token || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
            res.writeHead(401, defaultHeaders);
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
        }

        const actualTokenBuffer = Buffer.from(token, 'utf8');
        
        // Constant-time compare
        if (actualTokenBuffer.length !== expectedTokenBuffer.length || !crypto.timingSafeEqual(expectedTokenBuffer, actualTokenBuffer)) {
            res.writeHead(401, defaultHeaders);
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
        }

        const data = pathname === '/__trace/manifest.json' ? manifestData : javaIndexData;
        res.writeHead(200, defaultHeaders);
        res.end(data);
        return;
    }

    res.writeHead(404, defaultHeaders);
    res.end(JSON.stringify({ error: 'Not found' }));
});

const cleanup = () => {
    server.close(() => {
        process.exit(0);
    });
};

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

server.listen(config.port, config.bindHost, () => {
    console.log(`TRACE server listening on ${config.bindHost}:${config.port}`);
});
