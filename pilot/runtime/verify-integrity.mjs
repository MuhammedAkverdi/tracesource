import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function filesUnder(directory) {
  const result = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) result.push(full);
    }
  };
  visit(directory);
  return result.sort((a, b) => relative(directory, a).localeCompare(relative(directory, b), 'en'));
}

export function verifyPackageIntegrity(packageRoot) {
  const versionFile = join(packageRoot, 'VERSION.json');
  if (!existsSync(versionFile)) {
    console.error('TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Missing VERSION.json');
    return false;
  }
  let version;
  try {
    version = JSON.parse(readFileSync(versionFile, 'utf8'));
  } catch {
    console.error('TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Malformed VERSION.json');
    return false;
  }
  if (!Array.isArray(version.components) || version.components.length === 0) {
    console.error('TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Empty component list in VERSION.json');
    return false;
  }
  for (const component of version.components) {
    const absolute = join(packageRoot, component.path);
    if (!existsSync(absolute)) {
      console.error(`TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Missing component ${component.path}`);
      return false;
    }
    const entries = statSync(absolute).isDirectory() ? filesUnder(absolute) : [absolute];
    const digest = sha256(canonicalJson(entries.map(file => ({
      file: relative(packageRoot, file).replace(/\\/gu, '/'),
      sha256: sha256(readFileSync(file))
    }))));
    if (digest !== component.sha256) {
      console.error(`TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Component digest mismatch for ${component.path}`);
      return false;
    }
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(__filename), '..', '..');
  const ok = verifyPackageIntegrity(root);
  process.exitCode = ok ? 0 : 1;
}
