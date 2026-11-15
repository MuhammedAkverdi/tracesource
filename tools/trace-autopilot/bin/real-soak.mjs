#!/usr/bin/env node
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RealSoakRunner, inspectRealSoakStatus } from '../src/real-soak-runner.mjs';

const toolRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(toolRoot, '..', '..');

function output(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || 'status';

  if (command === 'status') {
    output(inspectRealSoakStatus());
    return;
  }

  if (command === 'start' || command === 'resume') {
    const runner = new RealSoakRunner({ repositoryRoot });

    process.on('SIGINT', () => {
      process.stdout.write('\nReceived SIGINT. Pausing soak runner...\n');
      runner.stop();
      process.exit(0);
    });

    process.on('SIGTERM', () => {
      process.stdout.write('\nReceived SIGTERM. Pausing soak runner...\n');
      runner.stop();
      process.exit(0);
    });

    output({
      message: 'Starting REAL 24-HOUR WALL-CLOCK SOAK RUNNER',
      pid: process.pid,
      certificationRunId: runner.certifier.certState.certificationRunId,
      evidenceDirectory: runner.evidenceDirectory
    });

    await runner.run();
    output(runner.certifier.getSummary());
    return;
  }

  process.stdout.write('Usage: real-soak <start|status|resume>\n');
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message}\n${err.stack}\n`);
  process.exit(1);
});
