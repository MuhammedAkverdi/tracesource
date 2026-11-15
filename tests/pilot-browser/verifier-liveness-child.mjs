// Audit-only stand-in for verify-integrity.mjs used by the browser-package
// harness self-tests. Each mode reproduces one completion shape; the dangerous
// ones print the real compromise line and then do not complete normally.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const [mode, markerPath] = process.argv.slice(2);
const self = fileURLToPath(import.meta.url);

function compromise() {
  process.stderr.write('TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Component digest mismatch for synthetic\n');
}

switch (mode) {
  case 'reject':
    compromise();
    process.exit(1);
    break;
  case 'accept':
    process.exit(0);
    break;
  case 'reject-exit-2':
    compromise();
    process.exit(2);
    break;
  case 'silent-exit-1':
    process.exit(1);
    break;
  case 'reject-then-hang':
    // Correct compromise text, then the process simply stays alive.
    compromise();
    setInterval(() => {}, 1000);
    break;
  case 'reject-then-exit-hang': {
    // Correct compromise text and process.exit(1), but exit waits forever to join
    // a worker thread blocked in a synchronous wait on a grandchild process.
    new Worker(`require('node:child_process').execFileSync(process.execPath,
      [${JSON.stringify(self)}, 'grandchild', ${JSON.stringify(markerPath)}], { stdio: 'ignore' });`, { eval: true });
    const ready = () => {
      if (!existsSync(markerPath) || readFileSync(markerPath, 'utf8') === '') return setTimeout(ready, 20);
      compromise();
      process.exit(1);
    };
    ready();
    break;
  }
  case 'grandchild':
    writeFileSync(markerPath, String(process.pid));
    setInterval(() => {}, 1000);
    break;
  case 'reject-then-kill':
    // Forced termination after the compromise line (Windows reports exit code 1).
    compromise();
    process.kill(process.pid, 'SIGKILL');
    break;
  case 'reject-then-abort':
    compromise();
    process.abort();
    break;
  default:
    process.stderr.write(`unknown mode ${mode}\n`);
    process.exit(64);
}
