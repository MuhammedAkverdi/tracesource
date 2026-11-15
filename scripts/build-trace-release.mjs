import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTraceRelease, TraceReleaseError } from './trace-release.mjs';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaults = {
  repositoryRoot: resolve(scriptDirectory, '..'),
  outputDirectory: resolve(scriptDirectory, '..', 'dist', 'release')
};

function parseArguments(values) {
  const result = { ...defaults };
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || !['--repository-root', '--output'].includes(name)) {
      throw new TraceReleaseError('ERR_RELEASE_USAGE', 'Invalid TRACE unified release arguments.');
    }
    if (name === '--repository-root') result.repositoryRoot = resolve(value);
    if (name === '--output') result.outputDirectory = resolve(value);
  }
  return result;
}

try {
  const options = parseArguments(process.argv.slice(2));
  const manifest = buildTraceRelease(options);
  console.log(`[OK] TRACE unified release generated for ${manifest.git.commitHash} (${manifest.artifacts.length} artifacts).`);
} catch (error) {
  const code = error instanceof TraceReleaseError ? error.code : (error.code || 'ERR_RELEASE_INTERNAL');
  console.error(`[${code}] TRACE unified release generation failed closed: ${error.message}`);
  process.exitCode = 1;
}