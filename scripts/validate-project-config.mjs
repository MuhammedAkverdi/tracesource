import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '../packages/project-config/src/index.js';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, '..');
const argumentsList = process.argv.slice(2);
const outputMode = argumentsList[0];

if (
    argumentsList.length > 1
    || (argumentsList.length === 1 && !['--json', '--json-base64'].includes(outputMode))
) {
    console.error('[ERR_CONFIG_CLI_USAGE] TRACE project configuration command failed.');
    process.exit(1);
}

try {
    const config = loadConfig(repositoryRoot);
    if (outputMode === '--json' || outputMode === '--json-base64') {
        const json = JSON.stringify({
            repositoryRoot,
            frontend: config.frontend,
            backend: config.backend,
            artifacts: config.artifacts,
            git: config.git
        });
        console.log(outputMode === '--json-base64'
            ? Buffer.from(json, 'utf8').toString('base64')
            : json);
    } else {
        console.log('[OK] TRACE project configuration valid.');
    }
} catch (error) {
    const code = error instanceof ConfigError
        ? error.code
        : 'ERR_CONFIG_VALIDATION_INTERNAL';
    console.error(`[${code}] TRACE project configuration invalid.`);
    process.exitCode = 1;
}
