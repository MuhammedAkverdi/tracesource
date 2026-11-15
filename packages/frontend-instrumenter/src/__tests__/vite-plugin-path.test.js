import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { traceInstrumenterPlugin } from '../vite-plugin.js';

const validToken = 'a'.repeat(64);

function createServer() {
    const handlers = new Map();
    return {
        handlers,
        server: {
            middlewares: {
                use(path, handler) {
                    handlers.set(path, handler);
                }
            }
        }
    };
}

function invokeJavaIndex(handler) {
    let statusCode = 200;
    let body = '';
    handler(
        { method: 'GET', url: '/', headers: { 'x-trace-token': validToken } },
        {
            setHeader() {},
            set statusCode(value) { statusCode = value; },
            end(value = '') { body = value; }
        },
        () => {}
    );
    return { statusCode, body };
}

test('Vite Java index route uses configured path without build fallback', () => {
    const projectRoot = mkdtempSync(join(tmpdir(), 'trace-009c-vite path-'));
    const configuredDir = join(projectRoot, 'trace outputs');
    const staleDir = join(projectRoot, 'build');
    const configuredPath = join(configuredDir, 'java-index.json');
    mkdirSync(configuredDir, { recursive: true });
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(configuredPath, JSON.stringify({ source: 'configured' }));
    writeFileSync(join(staleDir, 'java-index.json'), JSON.stringify({ source: 'stale' }));

    const previous = {
        enabled: process.env.TRACE_ENABLED,
        token: process.env.TRACE_ACCESS_TOKEN,
        javaIndexPath: process.env.TRACE_JAVA_INDEX_PATH
    };

    try {
        process.env.TRACE_ENABLED = 'true';
        process.env.TRACE_ACCESS_TOKEN = validToken;
        process.env.TRACE_JAVA_INDEX_PATH = configuredPath;

        const configuredPlugin = traceInstrumenterPlugin({ projectRoot });
        configuredPlugin.configResolved({ root: projectRoot });
        const configuredServer = createServer();
        configuredPlugin.configureServer(configuredServer.server);
        const configuredResult = invokeJavaIndex(configuredServer.handlers.get('/__trace/java-index.json'));
        assert.equal(configuredResult.statusCode, 200);
        assert.equal(JSON.parse(configuredResult.body).source, 'configured');

        delete process.env.TRACE_JAVA_INDEX_PATH;
        const noPathPlugin = traceInstrumenterPlugin({ projectRoot });
        noPathPlugin.configResolved({ root: projectRoot });
        const noPathServer = createServer();
        noPathPlugin.configureServer(noPathServer.server);
        const noPathResult = invokeJavaIndex(noPathServer.handlers.get('/__trace/java-index.json'));
        assert.equal(noPathResult.statusCode, 404);
        assert.deepEqual(JSON.parse(noPathResult.body), []);
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            const environmentName = {
                enabled: 'TRACE_ENABLED',
                token: 'TRACE_ACCESS_TOKEN',
                javaIndexPath: 'TRACE_JAVA_INDEX_PATH'
            }[key];
            if (value === undefined) {
                delete process.env[environmentName];
            } else {
                process.env[environmentName] = value;
            }
        }
        rmSync(projectRoot, { recursive: true, force: true });
    }
});
