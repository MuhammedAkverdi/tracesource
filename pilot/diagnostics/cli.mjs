import { runFullDiscovery, verifyCsharpEngineHealth } from './discovery.mjs';
import { evaluateCompatibility } from './compatibility.mjs';
import { createPilotLogger } from './logger.mjs';
import { formatTurkishDiagnostic } from './codes.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { assertTraceOutputOutsideRepositories } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';

function parseArgs() {
  const args = process.argv.slice(2);
  const repos = [];
  let logDir = 'logs';
  let port = 8082;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--repos') {
      while (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        repos.push(args[++i]);
      }
    } else if (args[i] === '--log-dir' && i + 1 < args.length) {
      logDir = args[++i];
    } else if (args[i] === '--port' && i + 1 < args.length) {
      port = Number(args[++i]);
    } else if (args[i] === '--json') {
      jsonOutput = true;
    }
  }

  return { repos, logDir, port, jsonOutput };
}

export async function runDiagnosticsCli(options = parseArgs()) {
  assertTraceOutputOutsideRepositories(options.repos, options.logDir);
  assertTraceOutputOutsideRepositories(options.repos, tmpdir());
  const logger = createPilotLogger(options.logDir);
  logger.info('DIAGNOSTICS_START', 'Starting TRACE pilot preflight diagnostics and discovery');

  const discovery = runFullDiscovery(options.repos);
  let csharpEngineHealthy = undefined;
  let csharpBuildReason = undefined;
  const hasCsharp = discovery.repositories.some(r => r.backend && r.backend.isDotnet);
  if (hasCsharp && discovery.machine.csharpToolchain.available) {
    const health = await verifyCsharpEngineHealth();
    csharpEngineHealthy = health.healthy;
    csharpBuildReason = health.code;
    if (!health.healthy) {
      logger.error('PILOT_CSHARP_ENGINE_FAILED', 'C# engine health check failed', health);
    }
  }

  const compatibility = evaluateCompatibility(discovery, {
    port: options.port,
    ...(csharpEngineHealthy !== undefined ? { csharpEngineHealthy, csharpBuildReason } : {})
  });

  logger.writeDiagnostics({
    timestamp: new Date().toISOString(),
    discovery,
    compatibility
  });

  if (options.jsonOutput) {
    console.log(JSON.stringify(compatibility, null, 2));
    return compatibility.status === 'PILOT_READY' ? 0 : 1;
  }

  console.log('\n[TRACE Tanılama]');
  console.log(compatibility.turkishSummary);

  if (compatibility.status === 'PILOT_BLOCKED') {
    logger.error(compatibility.code, 'Pilot launch blocked', { reasons: compatibility.reasons });
    console.log('\n' + formatTurkishDiagnostic(compatibility.code));
    return 1;
  }

  logger.info('PILOT_READY', 'TRACE pilot is ready for launch');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exitCode = await runDiagnosticsCli();
  process.exit(exitCode);
}
