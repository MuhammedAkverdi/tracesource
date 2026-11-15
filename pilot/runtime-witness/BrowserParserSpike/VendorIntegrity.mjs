import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const vendorManifestSha256 = '71d232bea6bfea56af06d9cc9aea458c65d723fda45e70ee1651ed661c2a0de2';
const vendorRoot = fileURLToPath(new URL('../vendor/', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');

// Pin the manifest independently; a rewritten file AND manifest cannot self-admit.
// Read-only startup validation. Package contents must remain immutable afterwards.
export function verifyVendor(root = vendorRoot) {
  const bytes = readFileSync(resolve(root, 'manifest.json'));
  if (hash(bytes) !== vendorManifestSha256) throw Error('G8_VENDOR_MANIFEST_MISMATCH');
  const manifest = JSON.parse(bytes);
  const expected = new Set();
  for (const file of manifest.files) {
    const path = resolve(root, file.path), rel = relative(root, path);
    if (isAbsolute(rel) || rel.startsWith('..') || expected.has(file.path) ||
        !/^(parse5-7\.2\.1|entities-4\.5\.0)\/[a-zA-Z0-9/_.-]+$/.test(file.path))
      throw Error('G8_VENDOR_PATH_INVALID');
    expected.add(file.path);
    if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() || hash(readFileSync(path)) !== file.sha256)
      throw Error('G8_VENDOR_FILE_MISMATCH');
  }
  const actual = [];
  function walk(path, prefix = '') {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const next = resolve(path, entry.name), name = prefix + entry.name;
      if (entry.isSymbolicLink()) throw Error('G8_VENDOR_PATH_INVALID');
      if (entry.isDirectory()) walk(next, name + '/');
      else if (entry.isFile()) actual.push(name);
      else throw Error('G8_VENDOR_PATH_INVALID');
    }
  }
  for (const name of ['parse5-7.2.1', 'entities-4.5.0']) {
    const path = resolve(root, name);
    if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink()) throw Error('G8_VENDOR_PATH_INVALID');
    walk(path, name + '/');
  }
  if (actual.length !== expected.size || actual.some(path => !expected.has(path))) throw Error('G8_VENDOR_FILE_SET_MISMATCH');
  return Object.freeze({ files: expected.size, manifestSha256: vendorManifestSha256 });
}

verifyVendor();
// Dynamic import follows verification; every transitive import is vendor-relative.
export const { parse } = await import('../vendor/parse5-7.2.1/dist/index.js');
