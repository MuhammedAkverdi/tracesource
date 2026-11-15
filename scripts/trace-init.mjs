import {
    existsSync,
    linkSync,
    statSync,
    unlinkSync,
    writeFileSync
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ConfigError,
    loadConfig,
    validateConfig
} from '../packages/project-config/src/index.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = join(repositoryRoot, 'trace.config.json');
const optionNames = [
    '--frontend-root',
    '--frontend-strategy',
    '--backend-root',
    '--backend-strategy',
    '--artifacts-output-dir'
];

class InitError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

function parseArguments(argumentsList) {
    if (argumentsList.length !== optionNames.length * 2) {
        throw new InitError('ERR_INIT_USAGE');
    }

    const options = new Map();
    for (let index = 0; index < argumentsList.length; index += 2) {
        const name = argumentsList[index];
        const value = argumentsList[index + 1];
        if (
            !optionNames.includes(name)
            || options.has(name)
            || typeof value !== 'string'
            || value.length === 0
            || value.startsWith('--')
        ) {
            throw new InitError('ERR_INIT_USAGE');
        }
        options.set(name, value);
    }

    if (optionNames.some((name) => !options.has(name))) {
        throw new InitError('ERR_INIT_USAGE');
    }
    return options;
}

function assertRequestedValues(normalized, requested) {
    const expectedFrontend = resolve(repositoryRoot, requested.frontend.root);
    const expectedBackend = resolve(repositoryRoot, requested.backend.root);
    const expectedArtifacts = resolve(repositoryRoot, requested.artifacts.outputDir);
    if (
        normalized.version !== '1.0.0'
        || normalized.frontend.root !== expectedFrontend
        || normalized.frontend.strategy !== requested.frontend.strategy
        || normalized.backend.root !== expectedBackend
        || normalized.backend.strategy !== requested.backend.strategy
        || normalized.artifacts.outputDir !== expectedArtifacts
    ) {
        throw new InitError('ERR_INIT_VALIDATION');
    }
}

function isSameFile(firstPath, secondPath) {
    try {
        const first = statSync(firstPath, { bigint: true });
        const second = statSync(secondPath, { bigint: true });
        return first.dev === second.dev && first.ino === second.ino;
    } catch {
        return false;
    }
}

function safeUnlink(path) {
    try {
        if (existsSync(path)) unlinkSync(path);
        return true;
    } catch {
        return false;
    }
}

let temporaryPath;
let published = false;
let phase = 'arguments';

try {
    const options = parseArguments(process.argv.slice(2));

    if (existsSync(configPath)) {
        throw new InitError('ERR_INIT_CONFIG_EXISTS');
    }

    const requestedConfig = {
        version: '1.0.0',
        frontend: {
            root: options.get('--frontend-root'),
            strategy: options.get('--frontend-strategy')
        },
        backend: {
            root: options.get('--backend-root'),
            strategy: options.get('--backend-strategy')
        },
        artifacts: {
            outputDir: options.get('--artifacts-output-dir')
        }
    };

    phase = 'pre-validation';
    const prevalidated = validateConfig(repositoryRoot, requestedConfig);
    assertRequestedValues(prevalidated, requestedConfig);

    const serializedConfig = `${JSON.stringify(requestedConfig, null, 2)}\n`;
    temporaryPath = join(
        repositoryRoot,
        `.trace.config.${process.pid}.${randomUUID()}.tmp`
    );

    phase = 'write';
    writeFileSync(temporaryPath, serializedConfig, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600
    });
    try {
        linkSync(temporaryPath, configPath);
    } catch (error) {
        if (error?.code === 'EEXIST') {
            throw new InitError('ERR_INIT_CONFIG_EXISTS');
        }
        throw error;
    }
    published = true;

    phase = 'post-validation';
    const loaded = loadConfig(repositoryRoot);
    assertRequestedValues(loaded, requestedConfig);

    phase = 'cleanup';
    if (!safeUnlink(temporaryPath)) {
        throw new InitError('ERR_INIT_WRITE');
    }
    temporaryPath = undefined;
    published = false;

    console.log('[OK] TRACE project configuration created and validated.');
} catch (error) {
    if (
        published
        && temporaryPath
        && isSameFile(temporaryPath, configPath)
    ) {
        safeUnlink(configPath);
    }
    if (temporaryPath) safeUnlink(temporaryPath);

    let code;
    if (error instanceof ConfigError || error instanceof InitError) {
        code = error.code;
    } else if (phase === 'write' || phase === 'cleanup') {
        code = 'ERR_INIT_WRITE';
    } else if (phase === 'post-validation') {
        code = 'ERR_INIT_VALIDATION';
    } else {
        code = 'ERR_INIT_INTERNAL';
    }
    console.error(`[${code}] TRACE project initialization failed.`);
    process.exitCode = 1;
}
