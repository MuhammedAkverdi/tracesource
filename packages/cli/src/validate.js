import { resolve } from 'node:path';
import { loadConfig, ConfigError } from 'project-config';
import { CliError } from './index.js';

function fail(code, message) {
  throw new CliError(code, message);
}

export function traceValidate(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot || process.cwd());

  let config;
  try {
    config = loadConfig(repositoryRoot);
  } catch (error) {
    if (error instanceof ConfigError) {
      fail(error.code, error.message);
    }
    throw error;
  }

  if (!config.git || !config.git.isClean) {
    fail('ERR_TRACE_REPOSITORY_DIRTY', 'TRACE project configuration requires a clean repository.');
  }

  let formattedOutput = null;
  if (options.json || options.jsonBase64) {
    const payload = {
      repositoryRoot,
      frontend: config.frontend,
      backend: config.backend,
      artifacts: config.artifacts,
      git: config.git
    };
    const jsonStr = JSON.stringify(payload);
    formattedOutput = options.jsonBase64
      ? Buffer.from(jsonStr, 'utf8').toString('base64')
      : jsonStr;
  } else {
    formattedOutput = '[OK] TRACE project configuration valid.';
  }

  return {
    config,
    output: formattedOutput
  };
}
