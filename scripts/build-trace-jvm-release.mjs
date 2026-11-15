import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTraceJvmRelease, JvmReleaseError } from './trace-jvm-release.mjs';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaults = {
  repositoryRoot: resolve(scriptDirectory, '..'),
  outputDirectory: resolve(scriptDirectory, '..', 'build', 'trace-jvm-release')
};

function parseArguments(values) {
  const result = { ...defaults };
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || !['--repository-root', '--output'].includes(name)) {
      throw new JvmReleaseError('ERR_JVM_RELEASE_USAGE', 'Invalid TRACE JVM release arguments.');
    }
    if (name === '--repository-root') result.repositoryRoot = resolve(value);
    if (name === '--output') result.outputDirectory = resolve(value);
  }
  return result;
}

try {
  const manifest = buildTraceJvmRelease(parseArguments(process.argv.slice(2)));
  console.log(`[OK] TRACE JVM release generated for ${manifest.traceSourceCommit}.`);
} catch (error) {
  const code = error instanceof JvmReleaseError ? error.code : 'ERR_JVM_RELEASE_INTERNAL';
  console.error(`[${code}] TRACE JVM release generation failed closed.`);
  process.exitCode = 1;
}
