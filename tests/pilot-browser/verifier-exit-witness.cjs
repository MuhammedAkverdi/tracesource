// Preloaded (--require) into every verifier child the package harness runs.
// On Windows a forced termination (TerminateProcess, taskkill /F, process.abort)
// reports exit code 1 with no signal, exactly like process.exit(1). This witness
// reports on a private pipe (fd 3) that the child reached Node's normal exit path
// and with which code, so forced termination cannot pass as an integrity rejection.
// It proves only that the exit path started, never that the process ended.
'use strict';
const { writeSync } = require('node:fs');

process.on('exit', code => {
  try { writeSync(3, `TRACE_VERIFIER_EXIT_WITNESS ${code}\n`); } catch { /* no witness channel */ }
});
