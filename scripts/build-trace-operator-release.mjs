import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTraceOperatorRelease, OperatorReleaseError } from './trace-operator-release.mjs';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaults = {
  repositoryRoot: resolve(scriptDirectory, '..'),
  outputDirectory: resolve(scriptDirectory, '..', 'build', 'trace-operator-release')
};

function parseArguments(values) {
  const result = { ...defaults };
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || !['--repository-root', '--output'].includes(name)) {
      throw new OperatorReleaseError('ERR_OPERATOR_RELEASE_USAGE', 'Invalid TRACE Operator release arguments.');
    }
    if (name === '--repository-root') result.repositoryRoot = resolve(value);
    if (name === '--output') result.outputDirectory = resolve(value);
  }
  return result;
}

try {
  const options = parseArguments(process.argv.slice(2));
  const manifest = buildTraceOperatorRelease(options);
  console.log(`[OK] TRACE Operator release generated for ${manifest.traceSourceCommit}.`);
} catch (error) {
  const code = error instanceof OperatorReleaseError ? error.code : 'ERR_OPERATOR_RELEASE_INTERNAL';
  console.error(`[${code}] TRACE Operator release generation failed closed: ${error.message}`);
  process.exitCode = 1;
}
