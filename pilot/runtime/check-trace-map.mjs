// Read-only readiness check shared with the Pilot interaction endpoint.
import { readTraceMapScan } from './trace-map-interaction.mjs';
const expectedRoots = process.argv.slice(2);
const { reason } = readTraceMapScan({ expectedRoots });
if (!expectedRoots.length || reason) {
  console.log(reason || 'TRACE_MAP_NOT_READY');
  process.exitCode = 1;
} else console.log('TRACE_MAP_READY');
