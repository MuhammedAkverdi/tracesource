import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';

const stable = v => /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(v) &&
  v.split('.').every(n => Number.isSafeInteger(Number(n)) && Number(n) <= 2147483647);
const parts = v => v.split('.').map(Number);
const compare = (a, b) => { const x = parts(a), y = parts(b); return x[0]-y[0] || x[1]-y[1] || x[2]-y[2]; };
const inside = (root, file) => { const r = relative(root, file); return !isAbsolute(r) && r !== '..' && !r.startsWith('..'+sep); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function resolveReferencePacksRoot(dir) {
  if (!dir) return null;
  const resolved = resolve(dir);
  if (!existsSync(join(resolved, 'MANIFEST.json')) && existsSync(join(resolved, 'reference-packs', 'MANIFEST.json'))) {
    return join(resolved, 'reference-packs');
  }
  return resolved;
}

export function verifyReferencePackPackage(authority, id, readBytes = null, requireManifest = false) {
  const manifestPath = join(authority, 'MANIFEST.json');
  if (!existsSync(manifestPath)) return !requireManifest;
  if (lstatSync(manifestPath).isSymbolicLink() || !inside(authority, realpathSync(manifestPath))) {
    throw new Error('CONF_MAP_SOURCE_ESCAPE');
  }
  let manifest;
  try {
    const raw = readBytes ? readBytes(manifestPath) : readFileSync(manifestPath);
    if (!raw) return false;
    manifest = JSON.parse(raw.toString('utf8'));
  } catch {
    return false;
  }
  if (manifest?.schemaVersion !== 'trace.reference-packs/1' || !Array.isArray(manifest.packages)) return false;
  const lowerId = id.toLowerCase();
  const entries = manifest.packages.filter(p => typeof p?.id === 'string' && p.id.toLowerCase() === lowerId);
  if (!entries.length) return false;
  const parent = join(authority, lowerId);
  if (!existsSync(parent)) return false;
  if (lstatSync(parent).isSymbolicLink() || !inside(authority, realpathSync(parent))) {
    throw new Error('CONF_MAP_SOURCE_ESCAPE');
  }
  const diskVersions = readdirSync(parent, { withFileTypes: true });
  if (diskVersions.some(d => d.isSymbolicLink() || !d.isDirectory() || !stable(d.name))) return false;
  const expectedVersions = entries.map(e => e?.version).filter(stable).sort();
  const actualVersions = diskVersions.map(d => d.name).sort();
  if (expectedVersions.length !== entries.length || actualVersions.length !== expectedVersions.length ||
      actualVersions.some((v, i) => v !== expectedVersions[i])) {
    return false;
  }
  for (const entry of entries) {
    if (!Array.isArray(entry.files) || !entry.files.length) return false;
    const prefix = lowerId + '/' + entry.version + '/';
    const expectedFiles = new Map();
    for (const f of entry.files) {
      if (!f || typeof f.path !== 'string' || !f.path.startsWith(prefix) || typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(f.sha256)) {
        return false;
      }
      expectedFiles.set(f.path, f);
    }
    if (expectedFiles.size !== entry.files.length) return false;
    const actualFiles = [];
    const walk = dir => {
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, item.name);
        if (lstatSync(full).isSymbolicLink() || !inside(authority, realpathSync(full))) {
          throw new Error('CONF_MAP_SOURCE_ESCAPE');
        }
        if (item.isDirectory()) walk(full);
        else if (item.isFile()) actualFiles.push(full);
        else return false;
      }
      return true;
    };
    if (!walk(join(parent, entry.version))) return false;
    if (actualFiles.length !== expectedFiles.size) return false;
    for (const full of actualFiles) {
      const rel = relative(authority, full).replace(/\\/g, '/');
      const exp = expectedFiles.get(rel);
      if (!exp) return false;
      let bytes;
      try { bytes = readBytes ? readBytes(full) : readFileSync(full); } catch { return false; }
      if (!bytes || (typeof exp.bytes === 'number' && bytes.length !== exp.bytes)) return false;
      if (sha256(bytes) !== exp.sha256.toLowerCase()) return false;
    }
  }
  return true;
}

export function isReferencePackCorrupt(rawRoot, id, readBytes = null, requireManifest = false) {
  const root = resolveReferencePacksRoot(rawRoot);
  if (!root || !existsSync(root)) return false;
  const authority = realpathSync(root);
  const manifestPath = join(authority, 'MANIFEST.json');
  const parent = join(authority, id.toLowerCase());
  if (!existsSync(manifestPath)) return requireManifest && existsSync(parent);
  let manifest;
  try {
    const raw = readBytes ? readBytes(manifestPath) : readFileSync(manifestPath);
    if (!raw) return true;
    manifest = JSON.parse(raw.toString('utf8'));
  } catch {
    return true;
  }
  if (manifest?.schemaVersion !== 'trace.reference-packs/1' || !Array.isArray(manifest.packages)) return true;
  const lowerId = id.toLowerCase();
  const inManifest = manifest.packages.some(p => typeof p?.id === 'string' && p.id.toLowerCase() === lowerId);
  if (!inManifest && !existsSync(parent)) return false;
  return !verifyReferencePackPackage(authority, id, readBytes, true);
}

// Local, stable compile contracts only. No network, restore, package execution,
// or inference from a differently named package. Root order breaks equal ties.
export function localPackageVersions(roots, id, requested, read) {
  if (!/^[a-z0-9_.-]+$/i.test(id) || !stable(requested)) return [];
  const found = new Map();
  for (const item of roots) {
    if (!item) continue;
    const isDescriptor = typeof item === 'object';
    const rawRoot = isDescriptor ? item.path : item;
    const source = isDescriptor ? item.source : undefined;
    const root = source === 'reference-packs' ? resolveReferencePacksRoot(rawRoot) : rawRoot;
    if (!root || !existsSync(root)) continue;
    const parent = join(root, id.toLowerCase());
    if (!existsSync(parent)) continue;
    const authority = realpathSync(root);
    if (!inside(authority, realpathSync(parent))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
    const hasManifest = existsSync(join(authority, 'MANIFEST.json'));
    if ((source === 'reference-packs' || hasManifest) &&
        !verifyReferencePackPackage(authority, id, isDescriptor ? item.readBytes : null, Boolean(isDescriptor && item.requireManifest))) {
      continue;
    }
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || !stable(entry.name)) continue;
      const folder = join(parent, entry.name), spec = join(folder, id.toLowerCase()+'.nuspec');
      if (!inside(authority, realpathSync(folder))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
      if (!existsSync(spec)) continue;
      if (!inside(authority, realpathSync(spec))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
      const stamp = join(folder, '.nupkg.metadata');
      if (existsSync(stamp)) {
        if (!inside(authority, realpathSync(stamp))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
        try { if (JSON.parse(read(stamp)).source !== 'https://api.nuget.org/v3/index.json') continue; } catch { continue; }
      }
      const xml = read(spec).replace(/<!--[\s\S]*?-->/g, '');
      const identity = /<id>\s*([^<>]+?)\s*<\/id>/i.exec(xml)?.[1];
      const version = /<version>\s*([^<>]+?)\s*<\/version>/i.exec(xml)?.[1];
      if (identity?.toLowerCase() !== id.toLowerCase() || version !== entry.name) continue;
      if (!['ref', 'lib'].some(k => existsSync(join(folder, k))) && !/<dependency\b/.test(xml)) continue;
      if (!found.has(version)) {
        found.set(version, {
          version,
          folder,
          authority,
          ...(source === 'reference-packs' || hasManifest ? { source: 'reference-packs' } : {})
        });
      }
    }
  }
  const major = parts(requested)[0];
  return [...found.values()].sort((a,b) => {
    const x = parts(a.version)[0], y = parts(b.version)[0];
    return Number(y===major)-Number(x===major) || Math.abs(x-major)-Math.abs(y-major) || y-x ||
      Number(compare(b.version,requested)>=0)-Number(compare(a.version,requested)>=0) ||
      (compare(a.version,requested)>=0 ? compare(a.version,b.version) : compare(b.version,a.version));
  });
}
