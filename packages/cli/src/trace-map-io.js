import { readdirSync, lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { join, relative } from 'node:path';
import { inside } from './trace-map-paths.js';

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
const ignored = new Set(['.git', 'node_modules', 'bin', 'obj', 'packages', '.trace', 'dist', 'build', 'archive', 'kesin_bilgiler']);

export function warningCollector() {
  const entries = new Map();
  return { add(code, file = '') { entries.set(code + '\0' + file, { code, file }); },
    values() { return [...entries.values()]; } };
}

// All source/metadata walkers share exclusions. Links are recorded, never followed.
export function* sourceFiles(root, warnings, dir = root) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const full = join(dir, e.name), file = relative(root, full).replace(/\\/g, '/');
    if (ignored.has(e.name.toLowerCase()) || /^(?:gen2|gen5)(?:[-_.]|$)/i.test(e.name) || /(?:^|\/)wwwroot\/lib$/i.test(file)) continue;
    if (e.isSymbolicLink() || !inside(root, realpathSync(full))) { warnings.add('CONF_MAP_SOURCE_LINK_SKIPPED', file); continue; }
    if (e.isDirectory()) yield* sourceFiles(root, warnings, full);
    else if (e.isFile()) yield full;
  }
}

// Bounded descriptor reads also cover growth after stat; no unbounded readFileSync.
export function readBoundedFile(full, warnings, file = full, maxBytes = MAX_FILE_BYTES) {
  if (lstatSync(full).isSymbolicLink()) { warnings.add('CONF_MAP_SOURCE_LINK_SKIPPED', file); return null; }
  const fd = openSync(full, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) { warnings.add('CONF_MAP_FILE_LIMIT', file); return null; }
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let size = 0, count;
    while (size < bytes.length && (count = readSync(fd, bytes, size, bytes.length - size, null))) size += count;
    if (size > stat.size || fstatSync(fd).size !== stat.size) { warnings.add('CONF_MAP_FILE_LIMIT', file); return null; }
    return bytes.subarray(0, size);
  } finally { closeSync(fd); }
}

export function requiredBoundedText(full) {
  const bytes = readBoundedFile(full, warningCollector());
  if (bytes === null) throw new Error('CONF_MAP_FILE_LIMIT');
  return bytes.toString('utf8');
}
