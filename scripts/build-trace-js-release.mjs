import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTraceJsRelease, ReleaseError } from './trace-js-release.mjs';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaults = {
  repositoryRoot: resolve(scriptDirectory, '..'),
  outputDirectory: resolve(scriptDirectory, '..', 'build', 'trace-js-release')
};

function parseArguments(values) {
  const result = { ...defaults };
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || !['--repository-root', '--output'].includes(name)) {
      throw new ReleaseError('ERR_RELEASE_USAGE', 'Invalid TRACE JavaScript release arguments.');
    }
    if (name === '--repository-root') result.repositoryRoot = resolve(value);
    if (name === '--output') result.outputDirectory = resolve(value);
  }
  return result;
}

try {
  const options = parseArguments(process.argv.slice(2));
  const manifest = buildTraceJsRelease(options);
  console.log(`[OK] TRACE JavaScript release generated for ${manifest.traceSourceCommit}.`);
} catch (error) {
  const code = error instanceof ReleaseError ? error.code : 'ERR_RELEASE_INTERNAL';
  console.error(`[${code}] TRACE JavaScript release generation failed closed.`);
  process.exitCode = 1;
}
