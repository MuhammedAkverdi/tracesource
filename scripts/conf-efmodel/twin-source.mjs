import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverConfMapMetadata } from '../../packages/cli/src/conf-map-metadata.js';
import { buildEfModel } from './index.mjs';

// Allowlisted source directories only; GT/corpus/expected are never opened.
export function buildTwinExample() {
  const root = fileURLToPath(new URL('../../tests/bank-twin-v3/', import.meta.url));
  const sources = new Map();
  function readSources(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.isSymbolicLink()) throw new Error('EF_MODEL_SOURCE_ESCAPE');
      if (['bin','obj','node_modules','.git'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) readSources(path);
      else if (entry.isFile() && /\.(?:cs|csproj)$/.test(entry.name)) sources.set(relative(root,path).replaceAll('\\','/'),readFileSync(path,'utf8'));
    }
  }
  readSources(join(root,'src'));
  readSources(join(root,'src-external'));
  const metadata = discoverConfMapMetadata(root,sources);
  return buildEfModel(sources,{binaries:metadata.semanticBinaries});
}
