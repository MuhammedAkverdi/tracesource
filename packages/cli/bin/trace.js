#!/usr/bin/env node
import { traceInit, traceValidate, traceGenerate, traceAnalyze, tracePilot, CliError } from '../src/index.js';
import { ConfigError } from 'project-config';

function printHelp() {
  console.log(`
Usage: trace <command> [options]

Commands:
  init        Initialize a new trace.config.json file
  validate    Validate an existing trace.config.json file
  generate    Generate TRACE artifacts for the configured project
  analyze     Validate, generate, and write local static evidence reports
  pilot       Evaluate a local repository offline through the enterprise pilot gate

Options for "init":
  --frontend-root <path>        Path to frontend root directory
  --frontend-strategy <name>    Frontend build strategy (default: vite)
  --backend-root <path>         Path to backend root directory
  --backend-strategy <name>     Backend build strategy (default: maven)
  --artifacts-output-dir <path> Path to artifacts output directory
  --repository-root <path>      Path to repository root (default: current directory)

Options for "validate":
  --repository-root <path>      Path to repository root (default: current directory)
  --json                        Output validation result as JSON
  --json-base64                 Output validation result as base64-encoded JSON

Options for "generate", "analyze", and "pilot":
  --repository-root <path>      Path to repository root (default: current directory)
  --indexer-jar <path>          Path to standalone Java indexer JAR override
  --multi-target                Force multi-target evidence generation mode
  --json                        Output result as JSON (pilot)
  --json-base64                 Output result as base64-encoded JSON (pilot)

General Options:
  --help, -h                    Show help
`.trim());
}

function parseArgs(args) {
  const options = {};
  let command = null;
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (!command && !arg.startsWith('-')) {
      command = arg;
      i++;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      i++;
    } else if (arg === '--json') {
      options.json = true;
      i++;
    } else if (arg === '--json-base64') {
      options.jsonBase64 = true;
      i++;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        options[key] = next;
        i += 2;
      } else {
        options[key] = true;
        i++;
      }
    } else {
      i++;
    }
  }
  return { command, options };
}

function normalizeOptions(options) {
  return {
    frontendRoot: options['frontend-root'] || options.frontendRoot,
    frontendStrategy: options['frontend-strategy'] || options.frontendStrategy,
    backendRoot: options['backend-root'] || options.backendRoot,
    backendStrategy: options['backend-strategy'] || options.backendStrategy,
    artifactsOutputDir: options['artifacts-output-dir'] || options.artifactsOutputDir,
    repositoryRoot: options['repository-root'] || options.repositoryRoot,
    indexerJar: options['indexer-jar'] || options.indexerJar,
    multiTarget: Boolean(options['multi-target'] || options.multiTarget),
    expectedCommit: options['expected-commit'] || options.expectedCommit || options.commit,
    checkToolchain: options['check-toolchain'] !== undefined
      ? (options['check-toolchain'] !== 'false' && Boolean(options['check-toolchain']))
      : (options.checkToolchain !== undefined ? Boolean(options.checkToolchain) : true),
    skipGenerate: Boolean(options['skip-generate'] || options.skipGenerate),
    json: Boolean(options.json),
    jsonBase64: Boolean(options.jsonBase64 || options['json-base64'])
  };
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes('--help') || rawArgs.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  const { command, options: rawOptions } = parseArgs(rawArgs);
  if (rawOptions.help) {
    printHelp();
    process.exit(0);
  }

  const options = normalizeOptions(rawOptions);

  try {
    switch (command) {
      case 'analyze': {
        console.log(traceAnalyze(options).output);
        process.exit(0);
      }
      case 'init': {
        traceInit(options);
        console.log('[OK] TRACE project configuration initialized.');
        process.exit(0);
      }
      case 'validate': {
        const result = traceValidate(options);
        if (result.output) {
          console.log(result.output);
        }
        process.exit(0);
      }
      case 'generate': {
        traceGenerate(options);
        console.log('[OK] TRACE artifacts generated and verified successfully.');
        process.exit(0);
      }
      case 'pilot': {
        const result = tracePilot(options);
        if (result.output) {
          console.log(result.output);
        }
        process.exit(0);
      }
      default: {
        console.error(`[ERR_TRACE_CLI_USAGE] Unknown command: "${command}". Run "trace --help" for usage.`);
        process.exit(1);
      }
    }
  } catch (error) {
    const code = error?.code || 'ERR_TRACE_CLI_ERROR';
    console.error(`[${code}] ${error.message || 'TRACE command failed closed.'}`);
    process.exit(1);
  }
}

main();
