import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildA6NetworkCausalityFixture, a6ServedBytes } from './generate-a6-network-causality.mjs';
const directory = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'v127-a1-select');
const body = buildA6NetworkCausalityFixture(new Map([['Web/wwwroot/js/select.js', a6ServedBytes(readFileSync(join(directory, 'select.js'), 'utf8'))]]));
const output = join(directory, 'select-network.json');
if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8').replace(/\r\n?/gu, '\n') !== body) throw new Error('A1_SELECT_FIXTURE_STALE');
  console.log('A1_SELECT_FIXTURE_CURRENT');
} else writeFileSync(output, body);
