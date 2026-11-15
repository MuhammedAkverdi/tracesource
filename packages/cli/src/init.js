import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateConfig, ConfigError } from 'project-config';
import { CliError } from './index.js';

function fail(code, message) {
  throw new CliError(code, message);
}

export function traceInit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot || process.cwd());
  const configPath = join(repositoryRoot, 'trace.config.json');

  if (existsSync(configPath)) {
    fail('ERR_TRACE_CONFIG_EXISTS', 'trace.config.json already exists in repository root.');
  }

  const frontendRoot = options.frontendRoot;
  const frontendStrategy = options.frontendStrategy || 'vite';
  const backendRoot = options.backendRoot;
  const backendStrategy = options.backendStrategy || 'maven';
  const artifactsOutputDir = options.artifactsOutputDir;

  if (!frontendRoot) {
    fail('ERR_CONFIG_MISSING_FIELD', 'Missing required option: --frontend-root');
  }
  if (!backendRoot) {
    fail('ERR_CONFIG_MISSING_FIELD', 'Missing required option: --backend-root');
  }
  if (!artifactsOutputDir) {
    fail('ERR_CONFIG_MISSING_FIELD', 'Missing required option: --artifacts-output-dir');
  }

  const rawConfig = {
    version: '1.0.0',
    frontend: {
      root: frontendRoot,
      strategy: frontendStrategy
    },
    backend: {
      root: backendRoot,
      strategy: backendStrategy
    },
    artifacts: {
      outputDir: artifactsOutputDir
    }
  };

  let validatedConfig;
  try {
    validatedConfig = validateConfig(repositoryRoot, rawConfig);
  } catch (error) {
    if (error instanceof ConfigError) {
      fail(error.code, error.message);
    }
    throw error;
  }

  if (!validatedConfig.git || !validatedConfig.git.isClean) {
    fail('ERR_TRACE_REPOSITORY_DIRTY', 'Initializing TRACE configuration requires a clean repository.');
  }

  const tempPath = join(repositoryRoot, `.trace.config.json.tmp-${randomUUID()}`);
  try {
    writeFileSync(tempPath, `${JSON.stringify(rawConfig, null, 2)}\n`, 'utf8');
    renameSync(tempPath, configPath);
  } catch (error) {
    fail('ERR_TRACE_CONFIG_WRITE', `Failed to write trace.config.json: ${error.message}`);
  }

  return validatedConfig;
}
